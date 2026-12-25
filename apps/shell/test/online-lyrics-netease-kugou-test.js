'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const netease = require('../src/online-lyrics/netease');
const kugou = require('../src/online-lyrics/kugou');

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  };
}

const neteaseSong = {
  code: 200,
  result: {
    songs: [{
      id: 186016,
      name: '晴天',
      ar: [{ name: '周杰伦' }],
      al: { name: '叶惠美' },
      dt: 269000,
      mv: 123,
    }],
  },
};

test('NetEase search maps a cloudsearch song', async () => {
  const calls = [];
  const mock = async (url, init) => {
    calls.push({ url: String(url), init });
    return jsonResponse(neteaseSong);
  };
  const songs = await netease.search({ query: '晴天 - 周杰伦', limit: 20, fetch: mock });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith('https://music.163.com/api/cloudsearch/pc'));
  assert.match(calls[0].url, /type=1/);
  assert.match(calls[0].url, /limit=20/);
  assert.equal(songs.length, 1);
  assert.deepEqual(songs[0], {
    providerId: 'netease',
    lookupId: '186016',
    title: '晴天',
    artists: ['周杰伦'],
    album: '叶惠美',
    durationMs: 269000,
    mvId: '123',
    platform: 'netease',
    platformId: '186016',
    lookup: { id: '186016' },
  });
});

test('NetEase fetch prefers YRC, falls back to LRC, and carries translations', async () => {
  const candidate = (await netease.search({
    query: '晴天 - 周杰伦',
    fetch: async () => jsonResponse(neteaseSong),
  }))[0];
  const yrc = await netease.fetch(candidate, {
    fetch: async () => jsonResponse({
      code: 200,
      yrc: { lyric: '[0,1000](0,200)你' },
      lrc: { lyric: '[00:01.00]Fixture' },
      ytlrc: { lyric: '[00:00.00]译文' },
      tlyric: { lyric: '[00:00.00]Translation' },
    }),
  });
  assert.deepEqual(yrc, {
    format: 'yrc',
    text: '[0,1000](0,200)你',
    translation: '[00:00.00]译文',
  });

  const lrc = await netease.fetch(candidate, {
    fetch: async () => jsonResponse({
      code: 200,
      lrc: { lyric: '[00:01.00]Fixture' },
      tlyric: { lyric: '[00:00.00]Translation' },
    }),
  });
  assert.deepEqual(lrc, {
    format: 'lrc',
    text: '[00:01.00]Fixture',
    translation: '[00:00.00]Translation',
  });

  assert.equal(await netease.fetch(candidate, {
    fetch: async () => jsonResponse({ code: 200, nolyric: true }),
  }), null);
});

test('NetEase errors are readable', async () => {
  await assert.rejects(
    netease.search({ query: '晴天 - 周杰伦', fetch: async () => jsonResponse({}, 500) }),
    /网易云搜索失败: HTTP 500/,
  );
  const candidate = (await netease.search({
    query: '晴天 - 周杰伦',
    fetch: async () => jsonResponse(neteaseSong),
  }))[0];
  await assert.rejects(
    netease.fetch(candidate, { fetch: async () => jsonResponse({}, 500) }),
    /网易云歌词请求失败: HTTP 500/,
  );
});

function encryptKrc(text) {
  const key = Buffer.from([64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105]);
  const compressed = zlib.deflateSync(Buffer.from(text, 'utf8'));
  const encrypted = Buffer.alloc(compressed.length);
  for (let i = 0; i < compressed.length; i++) encrypted[i] = compressed[i] ^ key[i % key.length];
  return Buffer.concat([Buffer.from('krc1'), encrypted]).toString('base64');
}

const kugouSearchBody = {
  data: {
    info: [{
      hash: 'ABC',
      songname: 'Fixture Song',
      singername: 'Fixture Artist',
      duration: 240,
      album_name: 'Album',
      mvhash: 'MV1',
    }],
  },
};

test('Kugou search uses the HTTPS mobile endpoint and maps the candidate', async () => {
  const calls = [];
  const mock = async (url, init) => {
    calls.push({ url: new URL(String(url)), init });
    return jsonResponse(kugouSearchBody);
  };
  const songs = await kugou.search({ query: 'Fixture Song - Fixture Artist', limit: 20, fetch: mock });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.href.startsWith('https://mobiles.kugou.com/api/v3/search/song?'));
  assert.equal(calls[0].url.searchParams.get('keyword'), 'Fixture Song - Fixture Artist');
  assert.equal(calls[0].url.searchParams.get('pagesize'), '20');
  assert.equal(songs.length, 1);
  assert.deepEqual(songs[0], {
    providerId: 'kugou',
    lookupId: 'ABC',
    title: 'Fixture Song',
    artists: ['Fixture Artist'],
    album: 'Album',
    durationMs: 240000,
    mvId: 'MV1',
    platform: 'kugou',
    platformId: 'ABC',
    lookup: {
      hash: 'ABC',
      title: 'Fixture Song',
      artists: ['Fixture Artist'],
      durationMs: 240000,
    },
  });
  await assert.rejects(
    kugou.search({ query: 'Fixture Song - Fixture Artist', fetch: async () => jsonResponse({}, 500) }),
    /酷狗搜索失败: HTTP 500/,
  );
});

test('Kugou fetch signs, validates, downloads and decrypts KRC', async () => {
  const candidate = (await kugou.search({
    query: 'Fixture Song - Fixture Artist',
    fetch: async () => jsonResponse(kugouSearchBody),
  }))[0];
  const plain = '[1000,2000]<0,400,0>你<400,600,0>好';
  const calls = [];
  const mock = async (url, init) => {
    const u = new URL(String(url));
    calls.push({ url: u, init });
    if (u.hostname === 'lyrics.kugou.com' && u.pathname === '/v1/search') {
      assert.match(u.searchParams.get('signature') || '', /^[a-f0-9]{32}$/);
      assert.match(u.searchParams.get('keyword') || '', /Fixture Artist - Fixture Song/);
      assert.equal(u.searchParams.get('hash'), 'ABC');
      assert.equal(u.searchParams.get('duration'), '240000');
      assert.equal(u.searchParams.get('lrctxt'), '1');
      return jsonResponse({
        status: 200,
        error_code: 0,
        candidates: [{ id: 'c1', accesskey: 'ak', song: 'Fixture Song', duration: 240000 }],
      });
    }
    if (u.hostname === 'lyrics.kugou.com' && u.pathname === '/download') {
      assert.match(u.searchParams.get('signature') || '', /^[a-f0-9]{32}$/);
      assert.equal(u.searchParams.get('fmt'), 'krc');
      assert.equal(u.searchParams.get('accesskey'), 'ak');
      return jsonResponse({
        status: 200,
        error_code: 0,
        content: encryptKrc(plain),
      });
    }
    throw new Error('unexpected request ' + url);
  };
  const raw = await kugou.fetch(candidate, { fetch: mock });
  assert.deepEqual(raw, { format: 'krc', text: plain });
  assert.equal(calls.length, 2);
});

test('Kugou skips mismatched lyric candidates and reports HTTP errors', async () => {
  const candidate = (await kugou.search({
    query: 'Fixture Song - Fixture Artist',
    fetch: async () => jsonResponse(kugouSearchBody),
  }))[0];
  let calls = 0;
  const mismatch = async () => {
    calls++;
    return jsonResponse({
      status: 200,
      error_code: 0,
      candidates: [{ id: 'c1', accesskey: 'ak', song: 'Other Song', duration: 240000 }],
    });
  };
  assert.equal(await kugou.fetch(candidate, { fetch: mismatch }), null);
  assert.equal(calls, 1);

  await assert.rejects(
    kugou.fetch(candidate, { fetch: async () => jsonResponse({}, 500) }),
    /酷狗歌词请求失败: HTTP 500/,
  );
});
