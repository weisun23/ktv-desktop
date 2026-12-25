'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const amll = require('../src/online-lyrics/amll');
const onlineLyrics = require('../src/online-lyrics');

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  };
}

const item = {
  id: 7192686136682066,
  musicNames: ['Fixture Song'],
  artistNames: ['Fixture Artist'],
  albumNames: ['Fixture Album'],
  ncmMusicIds: ['42'],
  qqMusicIds: ['mid1'],
};

const page = { status: 200, data: { items: [item] } };

test('AMLL search uses structured params and maps platform IDs', async () => {
  const calls = [];
  const mock = async (url, init) => {
    calls.push({ url: new URL(String(url)), init });
    return jsonResponse(page);
  };
  const options = {
    query: 'Fixture Song - Fixture Artist',
    title: 'Fixture Song',
    artist: 'Fixture Artist',
    artists: ['Fixture Artist'],
    limit: 20,
    platform: 'netease',
    platformId: '42',
    fetch: mock,
  };
  const songs = await amll.search(options);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.origin + calls[0].url.pathname, 'https://api.amll.dev/v1/lyrics/search');
  assert.equal(calls[0].url.searchParams.get('musicName'), 'Fixture Song');
  assert.equal(calls[0].url.searchParams.get('artistName'), 'Fixture Artist');
  assert.equal(calls[0].url.searchParams.get('pageSize'), '20');
  assert.match(calls[0].init.headers['User-Agent'], /^KTV-Desktop\//);
  assert.deepEqual(songs[0], {
    providerId: 'amll',
    lookupId: '7192686136682066',
    title: 'Fixture Song',
    artists: ['Fixture Artist'],
    album: 'Fixture Album',
    platform: 'netease',
    platformId: '42',
    platformIds: { netease: ['42'], qq: ['mid1'] },
    lookup: { ncmMusicIds: ['42'], qqMusicIds: ['mid1'] },
  });

  const qqSongs = await amll.search({ ...options, platform: 'qq', platformId: 'mid1', fetch: mock });
  assert.equal(qqSongs[0].platform, 'qq');
  assert.equal(qqSongs[0].platformId, 'mid1');
  const defaultSongs = await amll.search({ ...options, platform: undefined, platformId: undefined, fetch: mock });
  assert.equal(defaultSongs[0].platform, 'netease');
  assert.equal(defaultSongs[0].platformId, '42');
});

test('AMLL search walks structured fallback queries and stops on first non-empty page', async () => {
  const calls = [];
  const mock = async (url) => {
    const u = new URL(String(url));
    calls.push(u.searchParams.get('musicName'));
    if (calls.length === 1) return jsonResponse({ status: 200, data: { items: [] } });
    return jsonResponse(page);
  };
  const songs = await amll.search({
    query: 'Fixture Song (Live) - Fixture Artist',
    title: 'Fixture Song (Live)',
    artist: 'Fixture Artist',
    artists: ['Fixture Artist'],
    fetch: mock,
  });
  assert.equal(songs.length, 1);
  assert.deepEqual(calls, ['Fixture Song (Live)', 'Fixture Song']);
});

test('AMLL search reports rate limits and server/network failures', async () => {
  const options = { title: 'Fixture Song', artist: 'Fixture Artist', artists: ['Fixture Artist'] };
  await assert.rejects(amll.search({ ...options, fetch: async () => jsonResponse({}, 429) }), /AMLL 暂时限流/);
  await assert.rejects(amll.search({ ...options, fetch: async () => jsonResponse({}, 500) }), /AMLL/);
  await assert.rejects(amll.search({ ...options, fetch: async () => { throw new Error('fetch failed'); } }), /网络请求失败/);
});

test('AMLL fetch tries platform IDs, continues on 404 and returns TTML', async () => {
  const candidate = (await amll.search({
    title: 'Fixture Song',
    artist: 'Fixture Artist',
    artists: ['Fixture Artist'],
    platform: 'netease',
    platformId: '42',
    fetch: async () => jsonResponse(page),
  }))[0];
  const ttml = '<tt xmlns="http://www.w3.org/ns/ttml">Fixture</tt>';
  const calls = [];
  const mock = async (url) => {
    const u = new URL(String(url));
    calls.push(u);
    if (calls.length === 1) return jsonResponse({}, 404);
    return jsonResponse({ status: 200, data: { lyrics: ttml } });
  };
  const raw = await amll.fetch(candidate, { fetch: mock });
  assert.deepEqual(raw, { format: 'ttml', text: ttml });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].searchParams.get('ncmMusicId'), '42');
  assert.equal(calls[1].searchParams.get('qqMusicId'), 'mid1');
});

test('AMLL fetch stops on 429/5xx/4xx and returns null when all IDs are missing', async () => {
  const candidate = (await amll.search({
    title: 'Fixture Song',
    artist: 'Fixture Artist',
    artists: ['Fixture Artist'],
    platform: 'netease',
    platformId: '42',
    fetch: async () => jsonResponse(page),
  }))[0];
  for (const [status, pattern] of [[429, /AMLL 暂时限流/], [500, /AMLL 歌词请求失败: HTTP 500/], [400, /AMLL 歌词请求失败: HTTP 400/]]) {
    let calls = 0;
    await assert.rejects(
      amll.fetch(candidate, { fetch: async () => { calls++; return jsonResponse({}, status); } }),
      pattern,
    );
    assert.equal(calls, 1);
  }
  let calls = 0;
  const missing = await amll.fetch(candidate, { fetch: async () => { calls++; return jsonResponse({}, 404); } });
  assert.equal(missing, null);
  assert.equal(calls, 2);
});

test('online lyrics index exposes four providers and rejects unknown ids', async () => {
  assert.deepEqual(onlineLyrics.PROVIDER_IDS, ['qq', 'netease', 'kugou', 'amll']);
  await assert.rejects(onlineLyrics.searchLyrics('unknown', {}), /未知在线歌词来源/);
  await assert.rejects(onlineLyrics.fetchLyrics('unknown', {}), /未知在线歌词来源/);
  assert.deepEqual(await onlineLyrics.searchLyrics('qq', { query: '' }), []);
});
