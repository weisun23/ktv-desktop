'use strict';

const { decryptQrc } = require('qrc-decoder');
const {
  fetchLimited,
  parseJsonResponse,
  normalizeArtists,
  joinArtists,
  SEARCH_TIMEOUT_MS,
  LYRIC_TIMEOUT_MS,
} = require('./common');

const API_HOST = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const UA = 'okhttp/3.14.9';
const COMM = {
  ct: 11,
  cv: '1003006',
  v: '1003006',
  os_ver: '15',
  phonetype: '24122RKC7C',
  rom: 'Redmi/miro/miro:15/AE3A.240806.005/OS2.0.102.0.VOMCNXM:user/release-keys',
  tmeAppID: 'qqmusiclight',
  nettype: 'NETWORK_WIFI',
  udid: '0',
  uid: '0',
};

function base64(value) {
  return Buffer.from(String(value ?? ''), 'utf8').toString('base64');
}

async function request(method, module, param, fetchImpl, timeoutMs, label) {
  const body = JSON.stringify({
    comm: COMM,
    request: { method, module, param },
  });
  const res = await fetchLimited(fetchImpl, API_HOST, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: 'tmeLoginType=-1;',
      'User-Agent': UA,
    },
    body,
  }, { timeoutMs });
  if (!res.ok) throw new Error(`${label}失败: HTTP ${res.status}`);
  const json = parseJsonResponse(res, label);
  if (json.code !== 0 || json.request?.code !== 0) {
    throw new Error(`${label}失败: code ${json.code ?? json.request?.code}`);
  }
  return json.request?.data || {};
}

async function search(options = {}) {
  const query = String(options.query || '').trim();
  if (!query) return [];
  const limit = Math.min(20, Math.max(1, Number(options.limit) || 20));
  const param = {
    search_id: String(Math.floor(Math.random() * 100000000000000 + Date.now() % 86400000)),
    remoteplace: 'search.android.keyboard',
    query: query.length > 60 ? query.slice(0, 60) : query,
    search_type: 7,
    num_per_page: limit,
    page_num: 1,
    highlight: 0,
    nqc_flag: 0,
    page_id: 1,
    grp: 1,
  };
  const data = await request(
    'DoSearchForQQMusicLite',
    'music.search.SearchCgiService',
    param,
    options.fetch,
    SEARCH_TIMEOUT_MS,
    'QQ音乐搜索',
  );
  const items = Array.isArray(data?.body?.item_song) ? data.body.item_song : [];
  return items.slice(0, limit).flatMap((item) => {
    const qqId = item?.id;
    const mid = item?.mid;
    const title = String(item?.title || '').trim();
    if (!qqId || !mid || !title) return [];
    const artists = normalizeArtists((Array.isArray(item.singer) ? item.singer : []).map((singer) => singer?.name).filter(Boolean));
    const album = String(item.album?.name || '').trim();
    const durationMs = Math.max(0, Number(item.interval) || 0) * 1000;
    const mvId = item.mv?.vid ? String(item.mv.vid) : null;
    return [{
      providerId: 'qq',
      lookupId: String(qqId),
      title,
      artists,
      album,
      durationMs,
      mvId,
      platform: 'qq',
      platformId: String(mid),
      lookup: {
        qqId: String(qqId),
        mid: String(mid),
        title,
        artists,
        album,
        durationMs,
      },
    }];
  });
}

function lyricParams(candidate, variant) {
  const lookup = candidate.lookup || {};
  const qrc = variant !== 'fallback';
  return {
    albumName: base64(lookup.album || candidate.album || ''),
    crypt: qrc ? 1 : 0,
    ct: 19,
    cv: 2111,
    interval: Math.floor(Number(lookup.durationMs ?? candidate.durationMs ?? 0) / 1000),
    lrc_t: 0,
    qrc: qrc ? 1 : 0,
    qrc_t: 0,
    roma: 0,
    roma_t: 0,
    singerName: base64(joinArtists(lookup.artists || candidate.artists || [])),
    songID: Number(lookup.qqId || candidate.lookupId),
    songName: base64(lookup.title || candidate.title || ''),
    trans: qrc ? 1 : 0,
    trans_t: 0,
    type: 0,
  };
}

function decodePlainLyric(data) {
  const encoded = String(data?.lyric || '');
  if (!encoded) return null;
  const text = Buffer.from(encoded, 'base64').toString('utf8');
  return text ? { format: 'lrc', text } : null;
}

async function fetchLyrics(candidate, options = {}) {
  const variant = options.variant === 'fallback' ? 'fallback' : 'primary';
  const data = await request(
    'GetPlayLyricInfo',
    'music.musichallSong.PlayLyricInfo',
    lyricParams(candidate, variant),
    options.fetch,
    LYRIC_TIMEOUT_MS,
    'QQ音乐歌词请求',
  );
  if (variant === 'fallback') return decodePlainLyric(data);

  const encrypted = String(data?.lyric || '');
  if (!encrypted) {
    const plain = await request(
      'GetPlayLyricInfo',
      'music.musichallSong.PlayLyricInfo',
      lyricParams(candidate, 'fallback'),
      options.fetch,
      LYRIC_TIMEOUT_MS,
      'QQ音乐歌词请求',
    );
    return decodePlainLyric(plain);
  }

  try {
    const xml = decryptQrc(encrypted);
    let translation;
    if (data?.trans) {
      try {
        translation = decryptQrc(String(data.trans));
      } catch {
        translation = undefined;
      }
    }
    return {
      format: 'qrc',
      text: xml,
      ...(translation ? { translation } : {}),
    };
  } catch {
    const plain = await request(
      'GetPlayLyricInfo',
      'music.musichallSong.PlayLyricInfo',
      lyricParams(candidate, 'fallback'),
      options.fetch,
      LYRIC_TIMEOUT_MS,
      'QQ音乐歌词请求',
    );
    return decodePlainLyric(plain);
  }
}

module.exports = {
  id: 'qq',
  label: 'QQ音乐',
  search,
  fetch: fetchLyrics,
};
