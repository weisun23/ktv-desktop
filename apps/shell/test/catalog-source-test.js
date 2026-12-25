'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  UserState, emptyState, CATALOG_MANIFEST_URL, LEGACY_CATALOG_MANIFEST_URL,
} = require('../src/state');
const { resolveSource } = require('../../../services/catalog/src/manifest');

function tempState(t, settings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ktv-catalog-source-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'user-state.json');
  fs.writeFileSync(file, JSON.stringify({ version: 3, queue: [], settings }), 'utf8');
  return file;
}

test('default catalog source is the token-free GitHub mirror and resolves sibling shards', () => {
  assert.equal(emptyState().settings.catalogSource, CATALOG_MANIFEST_URL);
  assert.equal(emptyState().settings.catalogToken, '');
  assert.equal(
    resolveSource(CATALOG_MANIFEST_URL, 'muse.db.gz.000'),
    'https://raw.githubusercontent.com/xiaodong97/maidong-ktv/master/database_publish/database/muse.db.gz.000',
  );
});

test('legacy Gitee default source migrates to GitHub mirror and drops its old token', (t) => {
  const file = tempState(t, { catalogSource: LEGACY_CATALOG_MANIFEST_URL, catalogToken: 'gitee-secret' });
  const settings = new UserState(file).load().getSettings();
  assert.equal(settings.catalogSource, CATALOG_MANIFEST_URL);
  assert.equal(settings.catalogToken, '');
});

test('custom Gitee fork source and its token are preserved', (t) => {
  const custom = 'https://gitee.com/lga0108/maidong-ktv/raw/master/database_publish/database/manifest.json';
  const file = tempState(t, { catalogSource: custom, catalogToken: 'fork-secret' });
  const settings = new UserState(file).load().getSettings();
  assert.equal(settings.catalogSource, custom);
  assert.equal(settings.catalogToken, 'fork-secret');
});
