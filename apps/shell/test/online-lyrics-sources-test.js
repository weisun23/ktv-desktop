'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { LyricsSources } = require('../src/lyrics-sources');

const song = {
  id: 'fixture:1',
  name: 'Fixture Song',
  title: 'Fixture Song',
  singer: 'Fixture Artist',
  artist: 'Fixture Artist',
  album: 'Fixture Album',
  duration: 240,
  mediaKind: 'audio',
};

const exactQq = {
  providerId: 'qq',
  lookupId: '1',
  title: 'Fixture Song',
  artists: ['Fixture Artist'],
  album: 'Fixture Album',
  durationMs: 240000,
  mvId: null,
  platform: 'qq',
  platformId: 'MID1',
  lookup: { qqId: '1', mid: 'MID1', title: 'Fixture Song', artists: ['Fixture Artist'], album: 'Fixture Album', durationMs: 240000 },
};

const exactNetease = {
  providerId: 'netease',
  lookupId: '42',
  title: 'Fixture Song',
  artists: ['Fixture Artist'],
  album: 'Fixture Album',
  durationMs: 240000,
  mvId: null,
  platform: 'netease',
  platformId: '42',
  lookup: { id: '42' },
};

function makeFake() {
  const state = {
    results: { qq: [], netease: [], kugou: [], amll: [] },
    errors: {},
    fetchImpl: null,
  };
  const calls = { search: [], fetch: [] };
  const onlineLyrics = {
    async searchLyrics(providerId, options) {
      calls.search.push({ providerId, options });
      if (state.errors[providerId]) throw new Error(state.errors[providerId]);
      const value = state.results[providerId];
      return typeof value === 'function' ? await value(options) : (value || []);
    },
    async fetchLyrics(providerId, candidate, options) {
      calls.fetch.push({ providerId, candidate, options });
      if (state.fetchImpl) return await state.fetchImpl(providerId, candidate, options);
      return { format: 'lrc', text: '[00:01.00]Fixture lyric' };
    },
  };
  return { onlineLyrics, state, calls };
}

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ktv-online-sources-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const fake = makeFake();
  const sources = new LyricsSources(path.join(root, 'sources.json'), { onlineLyrics: fake.onlineLyrics });
  return { root, fake, sources };
}

test('online search uses the default title - artist query and strict identity filtering', async (t) => {
  const f = await setup(t);
  f.fake.state.results.qq = [
    exactQq,
    { ...exactQq, lookupId: '2', platformId: 'MID2', artists: ['Wrong Artist'], lookup: { ...exactQq.lookup, qqId: '2', mid: 'MID2', artists: ['Wrong Artist'] } },
  ];
  const result = await f.sources.search(song, { sourceId: 'online-qq' });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].automatic, false);
  assert.equal(result.statuses.length, 1);
  assert.equal(result.statuses[0].ok, true);
  const call = f.fake.calls.search.find((item) => item.providerId === 'qq');
  assert.equal(call.options.query, 'Fixture Song - Fixture Artist');
  assert.deepEqual(call.options.artists, ['Fixture Artist']);
  assert.equal(call.options.title, 'Fixture Song');
  assert.equal(call.options.durationMs, 240000);
  const all = await f.sources.search(song);
  assert.equal(all.candidates.length, 1);
  assert.equal(all.candidates[0].automatic, true);

  f.fake.state.results.qq = (options) => (options.customQuery
    ? [{ ...exactQq, title: 'Other Song', artists: ['Other Artist'] }]
    : [exactQq]);
  const custom = await f.sources.search(song, { sourceId: 'online-qq', query: 'Fixture Song - Other Artist' });
  assert.equal(custom.candidates.length, 0);
  const customCall = f.fake.calls.search.at(-1);
  assert.equal(customCall.options.query, 'Fixture Song - Other Artist');
  assert.equal(customCall.options.customQuery, 'Fixture Song - Other Artist');
});

test('select fetches and binds an online candidate, and a changed song rejects its token', async (t) => {
  const f = await setup(t);
  f.fake.state.results.qq = [exactQq];
  const result = await f.sources.search(song, { sourceId: 'online-qq' });
  const got = await f.sources.select(song, result.candidates[0].token);
  assert.equal(got.ok, true);
  assert.equal(got.source, 'QQ音乐在线歌词');
  assert.equal(got.lines[0].text, 'Fixture lyric');
  assert.equal(got.lines[0].time, 1000);
  assert.equal(f.fake.calls.fetch.length, 1);
  assert.equal(f.fake.calls.fetch[0].providerId, 'qq');
  await assert.rejects(f.sources.select({ ...song, id: 'other' }, result.candidates[0].token));
});

test('online selection failures reject instead of returning empty lyrics', async (t) => {
  const f = await setup(t);
  f.fake.state.results.qq = [exactQq];
  f.fake.state.fetchImpl = async () => { throw new Error('请求超时'); };
  const result = await f.sources.search(song, { sourceId: 'online-qq' });
  await assert.rejects(f.sources.select(song, result.candidates[0].token), /请求超时/);
});

test('same-platform recording ID trust accepts aliases and rejects another platform id', async (t) => {
  const f = await setup(t);
  const target = { ...song, title: 'Fixture Song (Live)', name: 'Fixture Song (Live)', platform: 'netease', platformId: '42' };
  f.fake.state.results.netease = [{
    providerId: 'netease',
    lookupId: '42',
    title: 'Fixture Song',
    artists: ['Different Alias'],
    album: 'Fixture Album',
    durationMs: 240000,
    platform: 'netease',
    platformId: '42',
    lookup: { id: '42' },
  }];
  const trusted = await f.sources.search(target);
  assert.equal(trusted.candidates.length, 1);
  assert.equal(trusted.candidates[0].automatic, true);

  f.fake.state.results.netease = [{
    ...f.fake.state.results.netease[0],
    platformId: '43',
    lookup: { id: '43' },
  }];
  const other = await f.sources.search(target, { sourceId: 'online-netease' });
  assert.equal(other.candidates.length, 0);

  f.fake.state.results.amll = [{
    providerId: 'amll',
    lookupId: '7192686136682066',
    title: 'Fixture Song',
    artists: ['Different Alias'],
    album: 'Fixture Album',
    platform: 'qq',
    platformId: 'mid1',
    platformIds: { netease: ['42'], qq: ['mid1'] },
    lookup: { ncmMusicIds: ['42'], qqMusicIds: ['mid1'] },
  }];
  const amll = await f.sources.search(target, { sourceId: 'online-amll' });
  assert.equal(amll.candidates.length, 1);
  assert.equal(amll.candidates[0].automatic, false);
});

test('any enabled source failure disables automatic binding but leaves manual selection available', async (t) => {
  const f = await setup(t);
  f.fake.state.results.qq = [exactQq];
  f.fake.state.errors.netease = '网易云超时';
  const result = await f.sources.search(song);
  const qqCandidate = result.candidates.find((item) => item.sourceId === 'online-qq');
  assert.ok(qqCandidate);
  assert.equal(qqCandidate.automatic, false);
  const manual = await f.sources.select(song, qqCandidate.token);
  assert.equal(manual.lines[0].text, 'Fixture lyric');

  f.sources.configure({ automatic: true });
  assert.equal(await f.sources.best(song), null);
  f.fake.state.errors.netease = null;
  f.fake.state.results.netease = [];
  const recovered = await f.sources.best(song);
  assert.equal(recovered.lines[0].text, 'Fixture lyric');
});

test('two sources with exact automatic candidates are ambiguous and never auto-bind', async (t) => {
  const f = await setup(t);
  f.fake.state.results.qq = [exactQq];
  f.fake.state.results.netease = [exactNetease];
  const result = await f.sources.search(song);
  assert.equal(result.candidates.length, 2);
  assert.ok(result.candidates.every((item) => item.automatic === false));
  f.sources.configure({ automatic: true });
  assert.equal(await f.sources.best(song), null);
});

test('disabling an online source stops queries and invalidates its old token', async (t) => {
  const f = await setup(t);
  f.fake.state.results.qq = [exactQq];
  const result = await f.sources.search(song, { sourceId: 'online-qq' });
  const token = result.candidates[0].token;
  const before = f.fake.calls.search.filter((item) => item.providerId === 'qq').length;
  f.sources.configure({ online: { qq: false } });
  const disabled = await f.sources.search(song, { sourceId: 'online-qq' });
  assert.equal(disabled.candidates.length, 0);
  assert.equal(f.fake.calls.search.filter((item) => item.providerId === 'qq').length, before);
  await assert.rejects(f.sources.select(song, token), /候选已过期/);
});

test('online parse dispatch handles KRC, TTML and QQ QRC fallback', async (t) => {
  const f = await setup(t);
  f.fake.state.results.qq = [exactQq];
  f.fake.state.fetchImpl = async () => ({ format: 'krc', text: '[1000,2000]<0,400,0>你<400,600,0>好' });
  const krc = await f.sources.search(song, { sourceId: 'online-qq' });
  const krcResult = await f.sources.select(song, krc.candidates[0].token);
  assert.equal(krcResult.lines[0].text, '你好');
  assert.equal(krcResult.words[0].words[0].t, 1000);

  f.fake.state.fetchImpl = async () => ({
    format: 'ttml',
    text: '<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="00:01.000" end="00:03.000">Fixture TTML</p></div></body></tt>',
  });
  const ttml = await f.sources.search(song, { sourceId: 'online-qq' });
  const ttmlResult = await f.sources.select(song, ttml.candidates[0].token);
  assert.equal(ttmlResult.lines[0].text, 'Fixture TTML');

  let qrcAttempts = 0;
  f.fake.state.fetchImpl = async (providerId, candidate, options) => {
    qrcAttempts++;
    if (options.variant === 'fallback') return { format: 'lrc', text: '[00:01.00]Fallback lyric' };
    return { format: 'qrc', text: 'not xml' };
  };
  const qrc = await f.sources.search(song, { sourceId: 'online-qq' });
  const qrcResult = await f.sources.select(song, qrc.candidates[0].token);
  assert.equal(qrcResult.lines[0].text, 'Fallback lyric');
  assert.equal(qrcAttempts, 2);
});
