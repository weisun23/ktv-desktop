'use strict';

const { version } = require('../../package.json');
const {
  fetchLimited,
  parseJsonResponse,
  normalizeArtists,
  SEARCH_TIMEOUT_MS,
  LYRIC_TIMEOUT_MS,
} = require('./common');

const USER_AGENT = `KTV-Desktop/${version}`;
const SEARCH_URL = 'https://api.amll.dev/v1/lyrics/search';
const GET_URL = 'https://api.amll.dev/v1/lyrics/get';

function stripTitleSuffix(title) {
  const value = String(title || '').trim();
  return value.replace(/\s*[(\[（【][^)\]）】]*[)\]）】]\s*$/u, '').trim() || value;
}

function firstArtist(options) {
  if (Array.isArray(options.artists) && options.artists.length) return String(options.artists[0] || '').trim();
  return String(options.artist || '').split(/[/、,，&＆]/)[0].trim();
}

function uniqueQueries(queries) {
  const seen = new Set();
  return queries.filter((query) => {
    const key = JSON.stringify(query);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildQueries(options) {
  const custom = String(options.customQuery || '').trim();
  if (custom) {
    const parts = custom.split(/\s+-\s+/).map((part) => part.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const base = stripTitleSuffix(parts[0]);
      return uniqueQueries([
        { musicName: parts[0], artistName: parts[1] },
        ...(base !== parts[0] ? [{ musicName: base, artistName: parts[1] }] : []),
        { musicName: base },
      ]);
    }
    return uniqueQueries([{ musicName: custom }, { q: custom }]);
  }

  const title = String(options.title || '').trim();
  if (title) {
    const base = stripTitleSuffix(title);
    const artist = firstArtist(options);
    const queries = [];
    if (artist) queries.push({ musicName: title, artistName: artist });
    if (artist && base !== title) queries.push({ musicName: base, artistName: artist });
    queries.push({ musicName: base });
    return uniqueQueries(queries);
  }

  const query = String(options.query || '').trim();
  if (!query) return [];
  return buildQueries({ ...options, customQuery: query });
}

function mapItems(items, options, limit) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (out.length >= limit) break;
    const ncm = (Array.isArray(item?.ncmMusicIds) ? item.ncmMusicIds : []).map(String).filter(Boolean);
    const qq = (Array.isArray(item?.qqMusicIds) ? item.qqMusicIds : []).map(String).filter(Boolean);
    if (!ncm.length && !qq.length) continue;
    const keys = [...ncm.map((id) => `n:${id}`), ...qq.map((id) => `q:${id}`)];
    if (keys.some((key) => seen.has(key))) continue;
    keys.forEach((key) => seen.add(key));

    const title = String(item.musicNames?.[0] || '').trim();
    if (!title) continue;
    const artists = normalizeArtists(item.artistNames || []);
    const album = String(item.albumNames?.[0] || '').trim();

    let platform;
    let platformId;
    if (options.platform === 'netease' && options.platformId && ncm.includes(String(options.platformId))) {
      platform = 'netease';
      platformId = String(options.platformId);
    } else if (options.platform === 'qq' && options.platformId && qq.includes(String(options.platformId))) {
      platform = 'qq';
      platformId = String(options.platformId);
    } else if (ncm.length) {
      platform = 'netease';
      platformId = ncm[0];
    } else {
      platform = 'qq';
      platformId = qq[0];
    }

    out.push({
      providerId: 'amll',
      lookupId: String(item.id),
      title,
      artists,
      album,
      platform,
      platformId,
      platformIds: { netease: ncm, qq },
      lookup: { ncmMusicIds: ncm, qqMusicIds: qq },
    });
  }
  return out;
}

async function search(options = {}) {
  const limit = Math.min(50, Math.max(1, Number(options.limit) || 20));
  const queries = buildQueries(options);
  for (const query of queries) {
    const params = new URLSearchParams({ ...query, pageSize: String(limit) });
    let res;
    try {
      res = await fetchLimited(
        options.fetch,
        SEARCH_URL + '?' + params.toString(),
        { headers: { 'User-Agent': USER_AGENT } },
        { timeoutMs: SEARCH_TIMEOUT_MS },
      );
    } catch (error) {
      throw new Error('AMLL 搜索失败: ' + (error?.message || error));
    }
    if (res.status === 429) throw new Error('AMLL 暂时限流，请稍后重试');
    if (!res.ok) throw new Error(`AMLL 搜索失败: HTTP ${res.status}`);
    const json = parseJsonResponse(res, 'AMLL 搜索');
    if (json.status !== 200) throw new Error('AMLL 返回错误');
    const items = Array.isArray(json.data?.items) ? json.data.items : [];
    if (items.length) return mapItems(items, options, limit);
  }
  return [];
}

function buildAttempts(candidate) {
  const lookup = candidate.lookup || {};
  const ncm = (Array.isArray(lookup.ncmMusicIds) ? lookup.ncmMusicIds : []).map(String).filter(Boolean);
  const qq = (Array.isArray(lookup.qqMusicIds) ? lookup.qqMusicIds : []).map(String).filter(Boolean);
  const attempts = [];
  const push = (param, id) => {
    if (!id || attempts.some((item) => item.param === param && item.id === id)) return;
    attempts.push({ param, id });
  };
  if (candidate.platform === 'qq' && candidate.platformId) push('qqMusicId', String(candidate.platformId));
  if (candidate.platform === 'netease' && candidate.platformId) push('ncmMusicId', String(candidate.platformId));
  for (const id of ncm) push('ncmMusicId', id);
  for (const id of qq) push('qqMusicId', id);
  return attempts;
}

async function fetchLyrics(candidate, options = {}) {
  for (const attempt of buildAttempts(candidate)) {
    const params = new URLSearchParams({ [attempt.param]: attempt.id });
    let res;
    try {
      res = await fetchLimited(
        options.fetch,
        GET_URL + '?' + params.toString(),
        { headers: { 'User-Agent': USER_AGENT } },
        { timeoutMs: LYRIC_TIMEOUT_MS },
      );
    } catch (error) {
      throw new Error('AMLL 歌词请求失败: ' + (error?.message || error));
    }
    if (res.status === 404) continue;
    if (res.status === 429) throw new Error('AMLL 暂时限流，请稍后重试');
    if (!res.ok) throw new Error(`AMLL 歌词请求失败: HTTP ${res.status}`);
    const json = parseJsonResponse(res, 'AMLL 歌词请求');
    const lyrics = json?.data?.lyrics;
    if (typeof lyrics === 'string' && /<tt(?:\s|>)/i.test(lyrics)) return { format: 'ttml', text: lyrics };
  }
  return null;
}

module.exports = {
  id: 'amll',
  label: 'AMLL 歌词库',
  search,
  fetch: fetchLyrics,
};
