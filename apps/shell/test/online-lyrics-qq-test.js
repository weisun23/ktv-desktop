'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { encryptQrc } = require('qrc-decoder');
const qq = require('../src/online-lyrics/qq');

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  };
}

const searchBody = {
  code: 0,
  request: {
    code: 0,
    data: {
      body: {
        item_song: [{
          id: 97773,
          mid: '0039MnYb0qxYhV',
          title: '晴天',
          singer: [{ name: '周杰伦' }],
          album: { name: '叶惠美' },
          interval: 269,
          mv: { vid: 'mv1' },
        }],
      },
    },
  },
};

const query = {
  query: '晴天 - 周杰伦',
  title: '晴天',
  artist: '周杰伦',
  artists: ['周杰伦'],
  album: '叶惠美',
  durationMs: 269000,
  limit: 20,
};

test('QQ search sends the Lite search request and maps the candidate', async () => {
  const calls = [];
  const mock = async (url, init) => {
    calls.push({ url: String(url), init });
    return jsonResponse(searchBody);
  };
  const songs = await qq.search({ ...query, fetch: mock });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://u.y.qq.com/cgi-bin/musicu.fcg');
  assert.equal(calls[0].init.method, 'POST');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.request.method, 'DoSearchForQQMusicLite');
  assert.equal(body.request.module, 'music.search.SearchCgiService');
  assert.equal(body.request.param.search_type, 7);
  assert.equal(body.request.param.num_per_page, 20);
  assert.equal(body.request.param.query, '晴天 - 周杰伦');
  assert.ok(!Object.keys(calls[0].init.headers).some((name) => name.toLowerCase() === 'cookie'));
  assert.equal(songs.length, 1);
  assert.deepEqual(songs[0], {
    providerId: 'qq',
    lookupId: '97773',
    title: '晴天',
    artists: ['周杰伦'],
    album: '叶惠美',
    durationMs: 269000,
    mvId: 'mv1',
    platform: 'qq',
    platformId: '0039MnYb0qxYhV',
    lookup: {
      qqId: '97773',
      mid: '0039MnYb0qxYhV',
      title: '晴天',
      artists: ['周杰伦'],
      album: '叶惠美',
      durationMs: 269000,
    },
  });
});

test('QQ QRC fetch decrypts lyric and translation XML', async () => {
  const xml = '<?xml version="1.0"?><QrcInfos><Lyric_1 LyricContent="[0,1000]Fixture"/></QrcInfos>';
  const transXml = '<?xml version="1.0"?><QrcInfos><Lyric_1 LyricContent="[0,1000]Translation"/></QrcInfos>';
  const candidate = (await qq.search({ ...query, fetch: async () => jsonResponse(searchBody) }))[0];
  const calls = [];
  const mock = async (url, init) => {
    calls.push({ url: String(url), init });
    return jsonResponse({
      code: 0,
      request: { code: 0, data: { lyric: encryptQrc(xml), trans: encryptQrc(transXml) } },
    });
  };
  const raw = await qq.fetch(candidate, { fetch: mock });
  assert.equal(calls.length, 1);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.request.method, 'GetPlayLyricInfo');
  assert.equal(body.request.param.songID, 97773);
  assert.equal(body.request.param.qrc, 1);
  assert.equal(body.request.param.crypt, 1);
  assert.ok(!Object.keys(calls[0].init.headers).some((name) => name.toLowerCase() === 'cookie'));
  assert.deepEqual(raw, { format: 'qrc', text: xml, translation: transXml });
});

test('QQ fetch falls back to plain LRC when QRC is absent or undecryptable', async () => {
  const candidate = (await qq.search({ ...query, fetch: async () => jsonResponse(searchBody) }))[0];
  const lrc = '[00:01.00]Fixture';
  for (const primaryData of [{ lyric: '' }, { lyric: 'not-hex' }]) {
    const calls = [];
    const mock = async (url, init) => {
      calls.push(JSON.parse(init.body));
      if (calls.length === 1) return jsonResponse({ code: 0, request: { code: 0, data: primaryData } });
      return jsonResponse({
        code: 0,
        request: { code: 0, data: { lyric: Buffer.from(lrc, 'utf8').toString('base64') } },
      });
    };
    const raw = await qq.fetch(candidate, { fetch: mock });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].request.param.qrc, 1);
    assert.equal(calls[1].request.param.qrc, 0);
    assert.equal(calls[1].request.param.crypt, 0);
    assert.deepEqual(raw, { format: 'lrc', text: lrc });
  }
});

test('QQ search and lyric failures are readable Chinese errors', async () => {
  await assert.rejects(
    qq.search({ ...query, fetch: async () => jsonResponse({}, 500) }),
    /QQ音乐搜索失败: HTTP 500/,
  );
  await assert.rejects(
    qq.search({ ...query, fetch: async () => jsonResponse({ code: 2001, request: { code: 2001 } }) }),
    /QQ音乐搜索失败: code/,
  );
  const candidate = (await qq.search({ ...query, fetch: async () => jsonResponse(searchBody) }))[0];
  await assert.rejects(
    qq.fetch(candidate, { fetch: async () => jsonResponse({}, 502) }),
    /QQ音乐歌词请求失败: HTTP 502/,
  );
});

test('QQ malformed JSON and timeout responses are readable errors', async () => {
  const malformed = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    text: async () => '{bad',
  });
  const timeout = async () => {
    const error = new Error('timed out');
    error.name = 'TimeoutError';
    throw error;
  };
  await assert.rejects(qq.search({ ...query, fetch: malformed }), /无效 JSON/);
  await assert.rejects(qq.search({ ...query, fetch: timeout }), /请求超时/);
  const candidate = (await qq.search({ ...query, fetch: async () => jsonResponse(searchBody) }))[0];
  await assert.rejects(qq.fetch(candidate, { fetch: malformed }), /无效 JSON/);
});
