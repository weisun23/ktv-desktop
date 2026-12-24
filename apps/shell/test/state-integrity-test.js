'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { UserState, QueueStatus, SCHEMA_VERSION } = require('../src/state');

const entry = (id, status = QueueStatus.Waiting) => ({ entryId: 'entry-' + id, songId: id, name: 'Fixture ' + id, status });
function fixture(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ktv-state-integrity-'));
  const file = path.join(dir, 'user-state.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(file, JSON.stringify({
    version: SCHEMA_VERSION,
    queue: [entry('q1')],
    history: [{ songId: 'h1', name: 'Fixture history', playedAt: 1 }],
    favorites: ['fav1'],
    playlists: { '我的收藏': ['fav1'], 'Fixture playlist': ['t1'] },
    searchHistory: ['fictional search'],
    onlineSaves: [{ platform: 'netease', id: 'fixture-1' }],
    settings: { volume: 63, theme: 'warm', customSetting: 'keep' },
    ...overrides,
  }), 'utf8');
  return { dir, file, state: () => new UserState(file).load() };
}

const backups = dir => fs.readdirSync(dir).filter(n => n.startsWith('user-state.json.corrupt-'));

test('null queue entry does not erase valid queue or preferences', t => {
  const f = fixture(t, { queue: [null, entry('q1', QueueStatus.Playing), entry('q2'), []] });
  const st = f.state();
  assert.deepEqual(st.getQueue(), [entry('q1'), entry('q2')]);
  assert.equal(st.getSettings().volume, 63);
  assert.deepEqual(st.getFavorites(), ['fav1']);
  assert.equal(st.getHistory()[0].songId, 'h1');
  assert.equal(st.takeNext().songId, 'q1');
  st.flush();
  assert.deepEqual(f.state().getQueue(), [entry('q1'), entry('q2')]);
});

test('null history entries are filtered before sorting and the latest duplicate survives', t => {
  const f = fixture(t, { history: [
    { songId: 'repeat', name: 'old', playedAt: 1 },
    null,
    { songId: 'another', name: 'other', playedAt: 3 },
    [],
    { songId: 'repeat', name: 'new', playedAt: 5 },
  ] });
  const st = f.state();
  assert.deepEqual(st.getHistory(), [
    { songId: 'repeat', name: 'new', playedAt: 5 },
    { songId: 'another', name: 'other', playedAt: 3 },
  ]);
  assert.equal(st.getSettings().theme, 'warm');
  assert.equal(st.getQueue()[0].songId, 'q1');
});

test('malformed playlist values cannot crash the playlist list or discard siblings', t => {
  const f = fixture(t, { playlists: {
    'valid': ['t1', 't2'], 'null entry': null, 'string entry': 'not a list', 'mixed': [null, 't3', {}],
  } });
  const st = f.state();
  assert.deepEqual(st.getPlaylists().find(p => p.name === 'valid'), { name: 'valid', count: 2 });
  assert.equal(st.getPlaylists().find(p => p.name === 'null entry').count, 0);
  assert.equal(st.getPlaylists().find(p => p.name === 'string entry').count, 0);
  assert.deepEqual(st.getPlaylistSongs('mixed'), ['t3']);
  assert.deepEqual(st.getPlaylistSongs('我的收藏'), []);
  assert.equal(st.getPlaylists().find(p => p.name === '我的收藏').count, 0);
  st.addToPlaylist('null entry', 'new1');
  st.flush();
  assert.deepEqual(f.state().getPlaylistSongs('null entry'), ['new1']);
  assert.deepEqual(f.state().getPlaylistSongs('valid'), ['t1', 't2']);
});

test('prototype-like names behave like ordinary user-created playlists', t => {
  const f = fixture(t);
  const st = f.state();
  assert.deepEqual(st.getPlaylistSongs('constructor'), []);
  st.createPlaylist('constructor');
  st.addToPlaylist('constructor', 'first');
  st.createPlaylist('__proto__');
  st.addToPlaylist('__proto__', 'second');
  st.flush();
  assert.deepEqual(f.state().getPlaylistSongs('constructor'), ['first']);
  assert.deepEqual(f.state().getPlaylistSongs('__proto__'), ['second']);
});

test('valid UTF-8 BOM file loads without settings or data loss', t => {
  const f = fixture(t);
  fs.writeFileSync(f.file, '\uFEFF' + fs.readFileSync(f.file, 'utf8'), 'utf8');
  const st = f.state();
  assert.equal(st.getSettings().customSetting, 'keep');
  assert.deepEqual(st.getFavorites(), ['fav1']);
  st.flush();
  assert.equal(backups(f.dir).length, 0);
  assert.equal(f.state().getSettings().volume, 63);
});

test('corrupt JSON is backed up byte-for-byte only before the first replacement', t => {
  const f = fixture(t);
  const broken = Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0xff]);
  fs.writeFileSync(f.file, broken);
  const st = f.state();
  assert.deepEqual(fs.readFileSync(f.file), broken);
  assert.equal(backups(f.dir).length, 0);
  assert.equal(st.getSettings().volume, 100);
  st.updateSettings({ volume: 71 });
  st.flush();
  assert.equal(backups(f.dir).length, 1);
  assert.deepEqual(fs.readFileSync(path.join(f.dir, backups(f.dir)[0])), broken);
  assert.equal(f.state().getSettings().volume, 71);
  st.updateSettings({ volume: 72 });
  st.flush();
  assert.equal(backups(f.dir).length, 1);
  assert.deepEqual(fs.readFileSync(path.join(f.dir, backups(f.dir)[0])), broken);
});

test('parsed non-object root is protected as corrupt state', t => {
  const f = fixture(t);
  fs.writeFileSync(f.file, 'null');
  f.state().flush();
  assert.equal(backups(f.dir).length, 1);
  assert.equal(fs.readFileSync(path.join(f.dir, backups(f.dir)[0]), 'utf8'), 'null');
});

test('backup write failure must leave damaged original bytes untouched; a later successful save can recover', t => {
  const f = fixture(t);
  const broken = Buffer.from('{ "missing": ');
  fs.writeFileSync(f.file, broken);
  const st = f.state();
  const restore = fs.copyFileSync;
  // Inject a single filesystem write failure only at the backup boundary.
  fs.copyFileSync = function(src, ...args) {
    if (src === f.file) throw Object.assign(new Error('fixture permission denied'), { code: 'EACCES' });
    return restore.call(this, src, ...args);
  };
  try {
    st.updateSettings({ volume: 68 });
    st.flush();
    assert.deepEqual(fs.readFileSync(f.file), broken);
    assert.equal(backups(f.dir).length, 0);
  } finally { fs.copyFileSync = restore; }
  st.flush();
  assert.equal(f.state().getSettings().volume, 68);
  assert.deepEqual(fs.readFileSync(path.join(f.dir, backups(f.dir)[0])), broken);
});

test('temporary read failure must never replace a valid original during this session', t => {
  const f = fixture(t);
  const original = fs.readFileSync(f.file);
  const restore = fs.readFileSync;
  fs.readFileSync = function(src, ...args) {
    if (src === f.file) throw Object.assign(new Error('fixture permission denied'), { code: 'EACCES' });
    return restore.call(this, src, ...args);
  };
  let st;
  try { st = f.state(); } finally { fs.readFileSync = restore; }
  st.updateSettings({ volume: 77 });
  st.flush();
  assert.deepEqual(fs.readFileSync(f.file), original);
  assert.equal(f.state().getSettings().volume, 63);
});

test('normal valid state round trip keeps settings, siblings and unknown settings fields', t => {
  const f = fixture(t);
  const st = f.state();
  st.updateSettings({ volume: 91 });
  st.flush();
  const r = f.state();
  assert.equal(r.getSettings().volume, 91);
  assert.equal(r.getSettings().theme, 'warm');
  assert.equal(r.getSettings().customSetting, 'keep');
  assert.deepEqual(r.getQueue(), [entry('q1')]);
  assert.deepEqual(r.getFavorites(), ['fav1']);
  assert.deepEqual(r.getPlaylistSongs('Fixture playlist'), ['t1']);
  assert.equal(backups(f.dir).length, 0);
});
