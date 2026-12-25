'use strict';

const {
  fetchLimited,
  parseJsonResponse,
  normalizeArtists,
  SEARCH_TIMEOUT_MS,
  LYRIC_TIMEOUT_MS,
} = require('./common');

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Referer: 'https://music.163.com',
};

async function search(options = {}) {
  const query = String(options.query || '').trim();
  if (!query) return [];
  const limit = Math.min(50, Math.max(1, Number(options.limit) || 20));
  const params = new URLSearchParams({
    s: query,
    type: '1',
    limit: String(limit),
    offset: '0',
  });
  const res = await fetchLimited(
    options.fetch,
    'https://music.163.com/api/cloudsearch/pc?' + params.toString(),
    { headers: HEADERS },
    { timeoutMs: SEARCH_TIMEOUT_MS },
  );
  if (!res.ok) throw new Error(`网易云搜索失败: HTTP ${res.status}`);
  const json = parseJsonResponse(res, '网易云搜索');
  if (json.code !== undefined && json.code !== 200) throw new Error(`网易云搜索失败: code ${json.code}`);
  const songs = Array.isArray(json?.result?.songs) ? json.result.songs : [];
  return songs.slice(0, limit).flatMap((song) => {
    const id = song?.id;
    const title = String(song?.name || '').trim();
    if (!id || !title) return [];
    const artists = normalizeArtists((Array.isArray(song.ar) ? song.ar : []).map((item) => item?.name).filter(Boolean));
    const album = String(song.al?.name || '').trim();
    const durationMs = Math.max(0, Number(song.dt) || 0);
    const mvId = Number(song.mv) > 0 ? String(song.mv) : null;
    return [{
      providerId: 'netease',
      lookupId: String(id),
      title,
      artists,
      album,
      durationMs,
      mvId,
      platform: 'netease',
      platformId: String(id),
      lookup: { id: String(id) },
    }];
  });
}

async function fetchLyrics(candidate, options = {}) {
  const id = String(candidate.lookup?.id || candidate.lookupId || '');
  if (!id) throw new Error('缺少网易云曲目 ID');
  const params = new URLSearchParams({
    id,
    cp: '1',
    lv: '0',
    kv: '0',
    tv: '0',
    yv: '1',
    ytv: '1',
    yrv: '1',
  });
  const res = await fetchLimited(
    options.fetch,
    'https://music.163.com/api/song/lyric/v1?' + params.toString(),
    { headers: HEADERS },
    { timeoutMs: LYRIC_TIMEOUT_MS },
  );
  if (!res.ok) throw new Error(`网易云歌词请求失败: HTTP ${res.status}`);
  const json = parseJsonResponse(res, '网易云歌词请求');
  if (json.code !== undefined && json.code !== 200) throw new Error(`网易云歌词请求失败: code ${json.code}`);
  if (json.nolyric || json.uncollected) return null;

  const yrc = String(json?.yrc?.lyric || '').trim();
  const lrc = String(json?.lrc?.lyric || '').trim();
  const format = yrc ? 'yrc' : 'lrc';
  const text = yrc || lrc;
  if (!text) return null;
  const translation = String((format === 'yrc' ? json?.ytlrc?.lyric : json?.tlyric?.lyric) || '').trim();
  return { format, text, ...(translation ? { translation } : {}) };
}

module.exports = {
  id: 'netease',
  label: '网易云',
  search,
  fetch: fetchLyrics,
};
