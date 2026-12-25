'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { LyricsSources } = require('../src/lyrics-sources');

async function setup(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ktv-online-registry-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'sources.json');
  return { root, file, source: new LyricsSources(file, options) };
}

const ONLINE_IDS = ['online-qq', 'online-netease', 'online-kugou', 'online-amll'];

test('four built-in online sources are listed enabled by default in fixed order', async (t) => {
  const f = await setup(t);
  const providers = f.source.list().providers;
  assert.deepEqual(providers.map((item) => item.id), ONLINE_IDS);
  for (const [index, provider] of providers.entries()) {
    assert.equal(provider.type, 'online');
    assert.equal(provider.builtin, true);
    assert.equal(provider.enabled, true);
    assert.equal(provider.providerId, ['qq', 'netease', 'kugou', 'amll'][index]);
  }
  assert.deepEqual(providers.map((item) => item.name), [
    'QQ音乐在线歌词',
    '网易云在线歌词',
    '酷狗在线歌词',
    'AMLL 歌词库',
  ]);
});

test('catalog stays first and the online sources follow it', async (t) => {
  const f = await setup(t, { catalog: () => ({ ready: true }) });
  const providers = f.source.list().providers;
  assert.equal(providers[0].id, 'ktv-catalog');
  assert.deepEqual(providers.slice(1).map((item) => item.id), ONLINE_IDS);
});

test('online toggles persist, unknown keys are ignored and preferred accepts online ids', async (t) => {
  const f = await setup(t);
  const listed = f.source.configure({ online: { qq: false, kugou: false, unknown: false } });
  const byId = Object.fromEntries(listed.providers.map((item) => [item.id, item]));
  assert.equal(byId['online-qq'].enabled, false);
  assert.equal(byId['online-kugou'].enabled, false);
  assert.equal(byId['online-netease'].enabled, true);
  assert.equal(byId['online-amll'].enabled, true);

  const reopened = new LyricsSources(f.file).list();
  const reopenedById = Object.fromEntries(reopened.providers.map((item) => [item.id, item]));
  assert.equal(reopenedById['online-qq'].enabled, false);
  assert.equal(reopenedById['online-kugou'].enabled, false);
  const raw = JSON.parse(await fs.readFile(f.file, 'utf8'));
  assert.deepEqual(raw.online, { qq: false, kugou: false });

  const preferred = f.source.configure({ preferred: 'online-kugou' });
  assert.equal(preferred.preferred, 'online-kugou');
  assert.equal(new LyricsSources(f.file).list().preferred, 'online-kugou');
});

test('online built-ins cannot be removed and a config without online enables all four', async (t) => {
  const f = await setup(t);
  assert.throws(() => f.source.remove('online-qq'), /内置在线歌词源不能移除/);
  await fs.writeFile(f.file, JSON.stringify({
    version: 1,
    providers: [],
    preferred: null,
    automatic: false,
    offsets: {},
  }));
  const providers = new LyricsSources(f.file).list().providers;
  assert.deepEqual(providers.map((item) => item.id), ONLINE_IDS);
  assert.ok(providers.every((item) => item.enabled === true));
});
