'use strict';

const crypto = require('node:crypto');
const zlib = require('node:zlib');
const {
  fetchLimited,
  parseJsonResponse,
  normalizeArtists,
  joinArtists,
  SEARCH_TIMEOUT_MS,
  LYRIC_TIMEOUT_MS,
} = require('./common');

const SALT = 'LnT6xpN3khm36zse0QzvmgTZ3waWdRSA';
const SEARCH_URL = 'https://mobiles.kugou.com/api/v3/search/song';
const KRC_KEY = Buffer.from([64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105]);

function md5(value) {
  return crypto.createHash('md5').update(String(value)).digest('hex');
}

function signKugou(params) {
  const keys = Object.keys(params).sort();
  let text = SALT;
  for (const key of keys) text += `${key}=${params[key]}`;
  text += SALT;
  return md5(text);
}

function normalizeForCompare(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

function candidateMatches(candidate, lookup) {
  const title = String(candidate.song || '').trim();
  if (title && normalizeForCompare(title) !== normalizeForCompare(lookup.title)) return false;
  const duration = Number(candidate.duration);
  const expectedDuration = Number(lookup.durationMs);
  if (duration > 0 && expectedDuration > 0 && Math.abs(duration - expectedDuration) > 5000) return false;

  const rawSinger = candidate.singer ?? candidate.singername ?? candidate.singerName ?? candidate.singers;
  if (rawSinger !== undefined && rawSinger !== null) {
    const names = Array.isArray(rawSinger)
      ? rawSinger.map((item) => (typeof item === 'string' ? item : item?.name || item?.singerName || ''))
      : String(rawSinger).split(/[、,，/]/);
    const got = normalizeArtists(names);
    const expected = normalizeArtists(lookup.artists || []);
    if (expected.length && (
      expected.length !== got.length ||
      expected.some((name) => !got.some((item) => normalizeForCompare(item) === normalizeForCompare(name)))
    )) return false;
  }
  return true;
}

async function lyricRequest(url, params, options = {}) {
  const clientTimeMs = Date.now();
  const mid = md5(String(clientTimeMs));
  const signedParams = { ...params, appid: '3116', clientver: '11070' };
  signedParams.signature = signKugou(signedParams);
  const target = new URL(url);
  for (const [key, value] of Object.entries(signedParams)) target.searchParams.set(key, String(value));
  const res = await fetchLimited(options.fetch, target.href, {
    method: 'GET',
    headers: {
      'User-Agent': 'Android14-1070-11070-201-0-Lyric-wifi',
      'KG-Rec': '1',
      'KG-RC': '1',
      'KG-CLIENTTIMEMS': String(clientTimeMs),
      mid,
    },
  }, { timeoutMs: LYRIC_TIMEOUT_MS });
  if (!res.ok) throw new Error(`酷狗歌词请求失败: HTTP ${res.status}`);
  const json = parseJsonResponse(res, '酷狗歌词请求');
  if (json.error_code !== undefined && json.error_code !== 0 && json.error_code !== 200) {
    throw new Error(`酷狗歌词请求失败: code ${json.error_code}`);
  }
  return json;
}

async function search(options = {}) {
  const query = String(options.query || '').trim();
  if (!query) return [];
  const limit = Math.min(30, Math.max(1, Number(options.limit) || 20));
  const params = new URLSearchParams({
    keyword: query,
    page: '1',
    pagesize: String(limit),
    showtype: '14',
    highlight: '',
    tag_aggr: '1',
    plat: '0',
    sver: '5',
    correct: '1',
    api_ver: '1',
    version: '9108',
  });
  const res = await fetchLimited(options.fetch, SEARCH_URL + '?' + params.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      Referer: 'https://www.kugou.com',
    },
  }, { timeoutMs: SEARCH_TIMEOUT_MS });
  if (!res.ok) throw new Error(`酷狗搜索失败: HTTP ${res.status}`);
  const json = parseJsonResponse(res, '酷狗搜索');
  const list = Array.isArray(json?.data?.info) ? json.data.info : [];
  return list.slice(0, limit).flatMap((song) => {
    const hash = String(song?.hash || song?.Hash || song?.filehash || '').trim();
    const title = String(song?.songname || song?.songName || song?.name || '').trim();
    if (!hash || !title) return [];
    const artists = normalizeArtists(song.singername || song.singer || '未知');
    const durationMs = Math.round(Math.max(0, Number(song.duration) || 0) * 1000);
    const album = String(song.album_name || song.albumname || '').trim();
    const mvId = song.mvhash && String(song.mvhash) !== '0' ? String(song.mvhash) : null;
    return [{
      providerId: 'kugou',
      lookupId: hash,
      title,
      artists,
      album,
      durationMs,
      mvId,
      platform: 'kugou',
      platformId: hash,
      lookup: { hash, title, artists, durationMs },
    }];
  });
}

async function fetchLyrics(candidate, options = {}) {
  const lookup = candidate.lookup || {};
  const hash = String(lookup.hash || candidate.lookupId || '');
  if (!hash) throw new Error('缺少酷狗歌曲 hash');
  const title = lookup.title || candidate.title || '';
  const artists = lookup.artists || candidate.artists || [];
  const durationMs = Number(lookup.durationMs ?? candidate.durationMs ?? 0) || 0;
  const keyword = [joinArtists(artists), title].filter(Boolean).join(' - ');

  const searchJson = await lyricRequest('https://lyrics.kugou.com/v1/search', {
    duration: Math.round(durationMs),
    hash,
    keyword,
    lrctxt: '1',
    man: 'no',
  }, options);
  const candidates = Array.isArray(searchJson.candidates) ? searchJson.candidates : [];
  const chosen = candidates.slice(0, 3).find((item) => candidateMatches(item, {
    ...lookup,
    title,
    artists,
    durationMs,
  }));
  if (!chosen) return null;

  const downloadJson = await lyricRequest('https://lyrics.kugou.com/download', {
    accesskey: chosen.accesskey,
    charset: 'utf8',
    client: 'mobi',
    fmt: 'krc',
    id: chosen.id,
    ver: '1',
  }, options);
  const content = String(downloadJson.content || '');
  if (!content) return null;
  const bytes = Buffer.from(content, 'base64');
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === 'krc1') {
    try {
      const data = bytes.subarray(4);
      const decrypted = Buffer.alloc(data.length);
      for (let i = 0; i < data.length; i++) decrypted[i] = data[i] ^ KRC_KEY[i % KRC_KEY.length];
      const text = zlib.inflateSync(decrypted).toString('utf8');
      return { format: 'krc', text };
    } catch (error) {
      throw new Error('酷狗歌词解密失败: ' + (error?.message || error));
    }
  }
  const text = bytes.toString('utf8');
  if (/\[\d{1,3}:\d{2}/.test(text) || /<\d+,\d+/.test(text)) return { format: 'lrc', text };
  return null;
}

module.exports = {
  id: 'kugou',
  label: '酷狗',
  search,
  fetch: fetchLyrics,
};
