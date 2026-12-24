/**
 * 曲库安装管线
 * ============
 * 分片下载 -> 逐片校验(size+md5) -> 拼接 -> gunzip -> 整库校验(sha256)
 * -> 原子替换 -> 记录版本
 *
 * 设计要点（对齐 maidong 的分发方案）：
 *   - 全程流式处理，1GB 的库不会整体读进内存
 *   - 每个分片独立重试；任一步失败都清理临时文件，绝不动到现有曲库
 *   - 安装用"先备份再改名"，中途断电也不会留下半个 muse.db
 *   - 安装前检查可用空间（解压后大小 + 所有未就绪分片 + 余量）
 */
'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { fileURLToPath } = require('node:url');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const { loadManifest, isHttpUrl, isFileUrl } = require('./manifest');

const DOWNLOAD_RETRIES = 3;
const MIN_FREE_MARGIN = 256 * 1024 * 1024; // 留 256MB 余量

/** 把 http(s)/file:///本地路径 统一成可读流。 */
async function openReadStream(source, headers) {
  if (isHttpUrl(source)) {
    const res = await fetch(source, { redirect: 'follow', headers });
    if (!res.ok) {
      await res.body?.cancel();
      const error = new Error(`HTTP ${res.status}` + ([401, 403].includes(res.status) ? '：请检查曲库源访问权限或令牌，亦可使用发布者提供的完整本地分片目录。' : ''));
      error.noRetry = [400, 401, 403, 404, 410].includes(res.status);
      throw error;
    }
    if (!res.body) throw new Error('响应没有 body');
    return Readable.fromWeb(res.body);
  }
  const filePath = isFileUrl(source)
    ? fileURLToPath(source)
    : source;
  return fs.createReadStream(filePath);
}

/** 计算文件摘要。 */
function digestFile(filePath, algorithm) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    fs.createReadStream(filePath)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

/** 可用空间（字节）。statfs 不可用时返回 null，跳过检查而不是误报失败。 */
async function freeSpace(dir) {
  try {
    const st = await fsp.statfs(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

/**
 * 顺序拼接多个文件为一个字节流。
 * 注意：不能用 Readable.from([stream1, stream2])——那会把"流对象"当成数据块发出，
 * 必须用 async generator 逐块 yield。
 */
async function* concatFiles(paths) {
  for (const p of paths) {
    for await (const chunk of fs.createReadStream(p)) yield chunk;
  }
}

function human(bytes) {
  if (!bytes && bytes !== 0) return '未知';
  const gb = bytes / 1024 / 1024 / 1024;
  return gb >= 1 ? `${gb.toFixed(2)} GB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 这个分片是不是已经下好了（断点续传用）。
 * 大小对上 + md5 对上才算 —— 中途断电留下的半截文件必须重下。
 */
async function shardLooksComplete(partPath, shard) {
  try {
    const st = await fsp.stat(partPath);
    if (!st.isFile() || st.size === 0) return false;
    if (shard.size >= 0 && st.size !== shard.size) return false;
    if (shard.md5) return (await digestFile(partPath, 'md5')) === shard.md5;
    return true;
  } catch { return false; }
}
// Windows 防毒扫描/索引可能短暂持有分片；失败时提示实际路径，而不是误报为 MD5。
async function withFileRetry(action, partPath) {
  for (let attempt = 1; ; attempt++) {
    try { return await action(); } catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      if (attempt >= 4) throw Object.assign(new Error(`无法写入或替换分片（${error.code}）：${partPath}。请检查目录权限或是否被其他程序占用后重试。`), { noRetry: true, cause: error });
      await new Promise(r => setTimeout(r, 150 * attempt));
    }
  }
}
/** 下载（或复制）单个分片并校验，只有已验证的数据才能成为续传缓存。 */
async function fetchShard(shard, destPath, onBytes, headers) {
  let lastError = null;
  let lastBadDigest = null;
  const staging = destPath + '.partial';
  let attempt = 0;
  while (++attempt <= DOWNLOAD_RETRIES) {
    try {
      // 先取得有效响应再打开文件，避免 HTTP 失败时留下无主的可写流。
      const src = await openReadStream(shard.source, headers);
      let written = 0;
      const md5 = shard.md5 ? crypto.createHash('md5') : null;
      await pipeline(src, async function* (input) {
        for await (const chunk of input) {
          written += chunk.length;
          md5?.update(chunk);
          onBytes?.(written);
          yield chunk;
        }
      }, fs.createWriteStream(staging));
      if (shard.size >= 0 && written !== shard.size) {
        throw new Error(`分片大小不符: ${written} != ${shard.size}`);
      }
      if (md5) {
        const actual = md5.digest('hex');
        if (actual !== shard.md5) {
          const msg = `分片 MD5 不符：实际 ${actual}，清单 ${shard.md5}。`;
          if (actual === lastBadDigest) throw Object.assign(new Error(msg + '重复下载得到相同内容。请核对清单与分片是否为同一版本，或选择发布者提供的完整本地目录。'), { noRetry: true });
          lastBadDigest = actual;
          throw new Error(msg);
        }
      }
      await withFileRetry(() => fsp.rename(staging, destPath), destPath);
      return written;
    } catch (err) {
      lastError = err;
      await withFileRetry(() => fsp.rm(staging, { force: true }), staging);
      if (err.noRetry || attempt === DOWNLOAD_RETRIES) break;
      if (attempt < DOWNLOAD_RETRIES) await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  throw new Error(`分片 ${shard.file} 获取失败（尝试 ${attempt} 次）: ${lastError?.message}`);
}

/**
 * 安装曲库。
 * @param {object} opts
 * @param {string} opts.manifestSource  清单来源（http(s) / file:// / 本地路径）
 * @param {string} opts.targetDir       安装目录
 * @param {(p:{phase:string,percent:number,detail?:string})=>void} [opts.onProgress]
 * @param {boolean} [opts.force]        版本相同也强制重装
 * @returns {Promise<{dbPath:string, version:string, bytes:number}>}
 */
async function installCatalog(opts) {
  const { manifestSource, targetDir } = opts;
  const onProgress = opts.onProgress || (() => {});
  if (!targetDir) throw new Error('未指定安装目录');

  await fsp.mkdir(targetDir, { recursive: true });

  const manifest = await loadManifest(manifestSource, opts.headers);
  onProgress({ phase: 'manifest', percent: 0, detail: `版本 ${manifest.version}` });

  const dbPath = path.join(targetDir, 'muse.db');
  const versionPath = path.join(targetDir, 'db_version.txt');
  const tempDb = `${dbPath}.download`;
  const partsDir = `${dbPath}.parts`;
  const backupDb = `${dbPath}.backup`;

  // 版本一致则跳过（除非 force）
  if (!opts.force) {
    try {
      const current = (await fsp.readFile(versionPath, 'utf8')).trim();
      if (current === manifest.version && fs.existsSync(dbPath)) {
        const st = await fsp.stat(dbPath);
        onProgress({ phase: 'done', percent: 100, detail: `已是版本 ${current}，跳过` });
        return { dbPath, version: current, bytes: st.size, skipped: true };
      }
    } catch { /* 没有版本文件，继续安装 */ }
  }

  // 解压完成前不会删除任何分片。空间紧张时才预验续传缓存，避免普通安装多读一次。
  // 崩溃留下的解压临时库不会复用，不应占用下一次预检预算。
  await fsp.rm(tempDb, { force: true });
  const partFile = f => path.join(partsDir, `part-${String(f.index).padStart(5, '0')}`);
  const verified = new Set();
  let need = manifest.originalSize + manifest.files.reduce((n, f) => n + f.size, 0) + MIN_FREE_MARGIN;
  const free = await freeSpace(targetDir);
  if (free !== null && free < need) {
    for (const f of manifest.files) {
      if (await shardLooksComplete(partFile(f), f)) {
        verified.add(f.index);
        need -= f.size;
      }
    }
    if (free < need) throw new Error(`磁盘空间不足：需要 ${human(need)}，可用 ${human(free)}`);
  }

  /**
   * 清理临时文件。
   * ⚠️ keepParts=true 时**保留已完成的分片** —— 这是断点续传的关键：
   * 以前失败时会把整个 parts 目录删掉，439MB 的分片白下，下次从零开始。
   * 曲库是「一个 gzip 流切成若干片」，改一个字节后面全变，所以**没法只下差异**；
   * 但「已经下完的片不重下」是能做的，而且对断网/断电场景是实打实的省事。
   */
  const cleanup = async ({ keepParts = false } = {}) => {
    await fsp.rm(tempDb, { force: true });
    if (!keepParts) await fsp.rm(partsDir, { recursive: true, force: true });
  };

  try {
    await fsp.mkdir(partsDir, { recursive: true });

    // ── 1. 逐片获取 ──
    const partPaths = [];
    let doneBytes = 0;
    let resumed = 0;
    for (const shard of manifest.files) {
      const partPath = partFile(shard);
      // 断点续传：这片已经下完且 md5 对得上就直接用
      if (verified.has(shard.index) || await shardLooksComplete(partPath, shard)) {
        resumed++;
        doneBytes += shard.size > 0 ? shard.size : (await fsp.stat(partPath)).size;
        onProgress({
          phase: 'download',
          percent: Math.min(70, Math.floor((doneBytes / Math.max(1, manifest.compressedSize)) * 70)),
          detail: `${shard.file}（已下载，跳过）`,
        });
        partPaths.push(partPath);
        continue;
      }
      await fetchShard(shard, partPath, (written) => {
        const pct = Math.floor(((doneBytes + written) / Math.max(1, manifest.compressedSize)) * 70);
        onProgress({ phase: 'download', percent: Math.min(70, pct), detail: shard.file });
      }, opts.headers);
      doneBytes += shard.size > 0 ? shard.size : (await fsp.stat(partPath)).size;
      partPaths.push(partPath);
    }
    if (resumed) onProgress({ phase: 'download', percent: 70, detail: `续传：${resumed}/${manifest.files.length} 片已存在` });

    // ── 2. 拼接 + 解压（流式） ──
    onProgress({ phase: 'extract', percent: 72, detail: '合并分片并解压' });
    const gunzip = zlib.createGunzip();
    const out = fs.createWriteStream(tempDb);
    await pipeline(Readable.from(concatFiles(partPaths)), gunzip, out);

    // ── 3. 整库校验 ──
    onProgress({ phase: 'verify', percent: 90, detail: '校验 sha256' });
    const st = await fsp.stat(tempDb);
    if (manifest.originalSize && st.size !== manifest.originalSize) {
      throw new Error(`解压后大小不符: ${st.size} != ${manifest.originalSize}`);
    }
    if (manifest.sha256) {
      const actual = await digestFile(tempDb, 'sha256');
      if (actual !== manifest.sha256) throw new Error(`整库 sha256 不符: ${actual}`);
    }

    // ── 4. 原子替换 ──
    onProgress({ phase: 'install', percent: 96, detail: '原子替换' });
    await fsp.rm(backupDb, { force: true });
    if (fs.existsSync(dbPath)) await fsp.rename(dbPath, backupDb);
    try {
      await fsp.rename(tempDb, dbPath);
    } catch (err) {
      if (fs.existsSync(backupDb)) await fsp.rename(backupDb, dbPath);
      throw err;
    }
    await fsp.rm(backupDb, { force: true });
    await fsp.writeFile(versionPath, manifest.version, 'utf8');

    await cleanup();
    onProgress({ phase: 'done', percent: 100, detail: `版本 ${manifest.version}` });
    return { dbPath, version: manifest.version, bytes: st.size };
  } catch (err) {
    // ⚠️ 失败时**保留已下完的分片**，下次点「下载曲库」能接着下
    await cleanup({ keepParts: true });
    throw err;
  }
}

module.exports = { installCatalog, fetchShard, digestFile, freeSpace, human };
