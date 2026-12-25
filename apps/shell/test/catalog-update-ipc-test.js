'use strict';
// Run the actual registered IPC callbacks with an isolated state, not a live user's media directory.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { gzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { loadManifest } = require('../../../services/catalog/src/manifest');
const catalogInstaller = require('../../../services/catalog/src/install');
test('check/install both follow the migrated catalog path and never write to the former path', async t => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ktv-ipc-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'offline'), old = path.join(root, 'default'), current = path.join(root, 'migrated');
  for (const dir of [source, old, current]) await fs.promises.mkdir(dir);
  const bytes = Buffer.from('metadata fixture'), zip = gzipSync(bytes), hash = (a,b) => createHash(a).update(b).digest('hex');
  const manifest = { version: 'v2', compressed_size: zip.length, original_size: bytes.length, sha256: hash('sha256', bytes),
    files: [{ file: 'data.gz', size: zip.length, md5: hash('md5', zip) }] };
  await fs.promises.writeFile(path.join(source, 'manifest.json'), JSON.stringify(manifest));
  await fs.promises.writeFile(path.join(source, 'data.gz'), zip);
  await fs.promises.writeFile(path.join(old, 'db_version.txt'), 'stale');
  await fs.promises.writeFile(path.join(current, 'db_version.txt'), 'v1');
  const cfg = { catalogSource: source, catalogDir: current };
  const handlers = new Map();
  let openedUrl = '';
  const content = fs.readFileSync(path.resolve(__dirname, '../src/main.js'),'utf8').replace(/\r\n/g, '\n');
  const fn = content.match(/function registerIpc\(\) \{[\s\S]*?\n\}/)[0];
  vm.runInNewContext(fn + '\nregisterIpc()', {
    fs, path, loadManifest, catalogInstaller, AbortSignal, CATALOG_DIR: old, CATALOG_MANIFEST_URL: '',
    CATALOG_MANUAL_DOWNLOAD_URL: 'https://example.test/catalog-mirror',
    shell: { openExternal: async (url) => { openedUrl = url; } },
    paths: { catalogDir: () => old }, state: { getSettings: () => cfg }, notify() {}, win: null, catalogUpdating: false,
    ipcMain: { handle(k, cb) { handlers.set(k, cb); }, on() {} },
  });
  const get = () => handlers.get('catalog:checkUpdate')();
  assert.equal((await get()).localVersion, 'v1');
  const installed = await handlers.get('catalog:update')();
  assert.equal(installed.ok, true, installed.error);
  assert.equal((await get()).hasUpdate, false);
  assert.deepEqual(await fs.promises.readFile(path.join(current,'muse.db')), bytes);
  assert.equal(await fs.promises.readFile(path.join(old,'db_version.txt'),'utf8'), 'stale');
  assert.equal(fs.existsSync(path.join(old,'muse.db')), false);
  assert.equal((await handlers.get('catalog:openMirror')()).ok, true);
  assert.equal(openedUrl, 'https://example.test/catalog-mirror');
});
