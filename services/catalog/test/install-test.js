'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const { promisify } = require('node:util');
const { gzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { installCatalog } = require('../src/install');
const hash = (alg, bytes) => createHash(alg).update(bytes).digest('hex');
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ktv-install-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const src = path.join(dir, '测试 #1'), dest = path.join(dir, 'output');
  await fs.mkdir(src);
  const data = Buffer.from('synthetic catalog, no media'), zip = gzipSync(data);
  const file = 'sample.gz.000';
  const m = { version: 'fixture', original_size: data.length, compressed_size: zip.length,
    sha256: hash('sha256', data), files: [{ file, size: zip.length, md5: hash('md5', zip) }] };
  await fs.writeFile(path.join(src, 'manifest.json'), JSON.stringify(m));
  await fs.writeFile(path.join(src, file), zip);
  return { dir, src, dest, data, zip, file, m };
}
for (const mode of ['directory', 'filename', 'file-url']) test('offline install: ' + mode, async t => {
  const f = await fixture(t);
  const file = path.join(f.src, 'manifest.json');
  const source = mode === 'directory' ? f.src : mode === 'file-url' ? pathToFileURL(file).href : file;
  const r = await installCatalog({ manifestSource: source, targetDir: f.dest });
  assert.deepEqual(await fs.readFile(r.dbPath), f.data);
});
async function httpInstall(t, f, reply) {
  const server = http.createServer((req, res) => {
    if (req.url === '/manifest.json') return res.end(JSON.stringify(f.m));
    reply(req, res);
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  t.after(() => new Promise(ok => { server.close(ok); server.closeAllConnections(); }));
  return installCatalog({ manifestSource: 'http://127.0.0.1:' + server.address().port + '/manifest.json', targetDir: f.dest });
}
test('HTTP denial is not retried and leaves no partial file', async t => {
  const f = await fixture(t); let requests = 0;
  await assert.rejects(httpInstall(t, f, (_, res) => {
    requests++; res.writeHead(403); res.end('denied');
  }), /403/);
  assert.equal(requests, 1);
  assert.deepEqual(await fs.readdir(path.join(f.dest, 'muse.db.parts')), []);
});
test('repeated identical damaged shard is rejected; installed catalog stays intact', async t => {
  const f = await fixture(t); let requests = 0;
  await fs.mkdir(f.dest); await fs.writeFile(path.join(f.dest, 'muse.db'), 'old');
  await assert.rejects(httpInstall(t, f, (_, res) => {
    requests++; res.end(Buffer.alloc(f.zip.length, 1));
  }), /重复.*相同|相同.*分片/);
  assert.equal(requests, 2);
  assert.equal(await fs.readFile(path.join(f.dest, 'muse.db'), 'utf8'), 'old');
});
test('transient shard corruption recovers and verified bytes are installed', async t => {
  const f = await fixture(t); let requests = 0;
  const r = await httpInstall(t, f, (_, res) => res.end(++requests === 1 ? Buffer.alloc(f.zip.length, 1) : f.zip));
  assert.deepEqual(await fs.readFile(r.dbPath), f.data);
  assert.equal(requests, 2);
});
test('transient Windows file lock at publish retries only the rename, not the download', async t => {
  const f = await fixture(t);
  const rename = fs.rename.bind(fs); let renames = 0, requests = 0;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (from.endsWith('.partial') && ++renames === 1)
      throw Object.assign(new Error('held by another program'), { code: 'EPERM' });
    return rename(from, to);
  });
  const r = await httpInstall(t, f, (_, res) => { requests++; res.end(f.zip); });
  assert.deepEqual(await fs.readFile(r.dbPath), f.data);
  assert.equal(requests, 1); assert.equal(renames, 2);
});
test('persistent Windows file lock reports the target and leaves the prior catalog intact', async t => {
  const f = await fixture(t); let requests = 0;
  await fs.mkdir(f.dest); await fs.writeFile(path.join(f.dest, 'muse.db'), 'old');
  const rename = fs.rename.bind(fs);
  t.mock.method(fs, 'rename', (from, to) => {
    if (from.endsWith('.partial')) throw Object.assign(new Error('locked'), { code: 'EPERM' });
    return rename(from, to);
  });
  await assert.rejects(httpInstall(t, f, (_, res) => { requests++; res.end(f.zip); }), /EPERM.*part-00000.*占用/);
  assert.equal(requests, 1);
  assert.equal(await fs.readFile(path.join(f.dest, 'muse.db'), 'utf8'), 'old');
});
test('documented installer CLI resolves local manifest URLs on Windows', async t => {
  const f = await fixture(t);
  await promisify(execFile)(process.execPath, [path.resolve(__dirname, '../src/cli.js'),
    '--manifest', pathToFileURL(path.join(f.src, 'manifest.json')).href, '--target', f.dest]);
  assert.deepEqual(await fs.readFile(path.join(f.dest, 'muse.db')), f.data);
});
for (const resume of [false, true]) test('space preflight accounts for all missing parts: resume=' + resume, async t => {
  const f = await fixture(t), first = f.zip.subarray(0, 8), second = f.zip.subarray(8);
  f.m.files = [first, second].map((b, i) => ({file: 'shard' + i, size: b.length, md5: hash('md5', b)}));
  const parts = path.join(f.dest, 'muse.db.parts');
  if (resume) { await fs.mkdir(parts, {recursive:true}); await fs.writeFile(path.join(parts, 'part-00000'), first); }
  const free = 256 * 1024 * 1024 + f.data.length + second.length;
  t.mock.method(fs, 'statfs', async () => ({ bavail: free, bsize: 1 }));
  let requests = 0;
  const downloading = httpInstall(t, f, (req, res) => { requests++; res.end(req.url === '/shard0' ? first : second); });
  if (resume) {
    assert.deepEqual(await fs.readFile((await downloading).dbPath), f.data);
    assert.equal(requests, 1);
  } else {
    await assert.rejects(downloading, /磁盘空间不足/);
    assert.equal(requests, 0);
  }
});
test('Windows: an actual exclusively locked cache file is not deleted or published', {
  skip: process.platform !== 'win32', timeout: 12000,
}, async t => {
  const f = await fixture(t), parts = path.join(f.dest, 'muse.db.parts');
  await fs.mkdir(parts, { recursive: true });
  const locked = path.join(parts, 'part-00000');
  await fs.writeFile(locked, 'previous partial');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$s=[IO.File]::Open($env:KTV_LOCK_TEST,'Open','ReadWrite','None'); try{[Console]::WriteLine('LOCKED'); [Console]::ReadLine()|Out-Null}finally{$s.Dispose()}"],
    { windowsHide: true, env: { ...process.env, KTV_LOCK_TEST: locked } });
  const closed = once(child, 'close');
  t.after(async () => { child.stdin.end('\n'); await closed; });
  const [ready] = await Promise.race([once(child.stdout, 'data'), closed.then(() => { throw Error('lock helper exited'); })]);
  assert.match(String(ready), /LOCKED/);
  await assert.rejects(installCatalog({ manifestSource: f.src, targetDir: f.dest }), /EPERM|EACCES|EBUSY/);
  child.stdin.end('\n'); await closed;
  assert.equal(await fs.readFile(locked, 'utf8'), 'previous partial');
  await assert.rejects(fs.stat(path.join(f.dest, 'muse.db')), { code: 'ENOENT' });
});
