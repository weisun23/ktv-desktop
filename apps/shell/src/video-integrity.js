'use strict';
// Non-destructive, silent full software decode of existing local MP4 bytes.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const corrupted = /invalid nal|missing picture|error (?:splitting|while decoding)|corrupt(?:ed)? (?:decoded frame|input|packet)|reference picture missing|missing reference picture|invalid data found|moov atom not found/i;
const fail = (reason, message) => ({ ok: false, reason, message });
const damage = () => fail('CORRUPT_VIDEO', '本地 MV 视频码流损坏。');
const changed = () => fail('VIDEO_CHANGED', '本地 MV 在检查时发生变化，请稍后重新选择。');
function decode(command, args, timeoutMs, active) {
  return new Promise(resolve => {
    let child, timer, cancelPoll, bad = false, tail = '', done = false;
    const finish = r => { if (!done) { done = true; clearTimeout(timer); clearInterval(cancelPoll); resolve(r); } };
    if (!active()) return finish(fail('VIDEO_SUPERSEDED', '曲目已切换'));
    try { child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch { return finish(fail('VIDEO_TOOL_UNAVAILABLE', '本地视频检测工具不可用')); }
    const observe = b => {
      tail += b.toString('utf8');
      if (corrupted.test(tail)) bad = true;
      if (tail.length > 4096) tail = tail.slice(-4096);
      if (bad) try { child.kill(); } catch {}
    };
    child.stdout.on('data', observe); child.stderr.on('data', observe);
    child.once('error', () => finish(fail('VIDEO_TOOL_UNAVAILABLE', '本地视频检测工具不可用')));
    child.once('close', code => finish(bad ? damage() : code !== 0 ? fail('VIDEO_CHECK_FAILED', '本地 MV 解码检查未通过，原文件已保留。') : { ok: true }));
    timer = setTimeout(() => {
      finish(fail('VIDEO_CHECK_TIMEOUT', '本地 MV 解码检查超时，尚不能确定文件损坏。'));
      try { child.kill(); } catch {}
    }, timeoutMs);
    timer.unref?.();
    cancelPoll = setInterval(() => {
      if (!active()) { finish(fail('VIDEO_SUPERSEDED', '曲目已切换')); try { child.kill(); } catch {} }
    }, 150);
    cancelPoll.unref?.();
  });
}
function stamp(file) {
  try {
    const s = fs.statSync(file);
    return s.isFile() && s.size > 0 ? [s.size, s.mtimeMs, s.ctimeMs, s.ino].join(':') : null;
  } catch { return null; }
}
function createVideoVerifier({ ffmpeg = 'ffmpeg', mpvPath = null, timeoutMs = 15000 } = {}) {
  const entries = new Map();
  // Limit simultaneous decoding so validation cannot saturate playback.
  let lane = Promise.resolve();
  return (file, { current = () => true } = {}) => {
    if (typeof file !== 'string' || !path.isAbsolute(file)) return Promise.resolve(fail('VIDEO_NOT_LOCAL', '只接受完整的本地 MV 文件。'));
    const p = path.resolve(file), signature = stamp(p);
    if (!signature) return Promise.resolve(fail('VIDEO_NOT_LOCAL', '本地 MV 不存在或未完成。'));
    const existing = entries.get(p);
    if (!current()) return Promise.resolve(fail('VIDEO_SUPERSEDED', '曲目已切换'));
    if (existing?.signature === signature && (!existing.done || Date.now() < (existing.expiresAt ?? Infinity))) {
      if (!existing.done) existing.clients.add(current);
      return existing.job;
    }
    const entry = { signature, clients:new Set([current]), done:false };
    const active = () => [...entry.clients].some(owns => { try { return owns(); } catch { return false; } });
    const job = lane.catch(() => {}).then(async () => {
      if (!active()) return fail('VIDEO_SUPERSEDED', '曲目已切换');
      if (stamp(p) !== signature) return changed();
      let r = await decode(ffmpeg, ['-hide_banner','-nostdin','-loglevel','error','-xerror','-err_detect','explode',
        '-threads','2','-protocol_whitelist','file,pipe','-f','mov','-i',p,'-map','0:v:0','-an','-sn','-dn','-f','null','-'], timeoutMs, active);
      if (r.reason === 'VIDEO_TOOL_UNAVAILABLE' && mpvPath) {
        r = await decode(mpvPath, ['--no-config','--terminal=yes','--msg-level=all=warn','--no-audio','--sid=no',
          '--audio-file-auto=no','--sub-auto=no','--hwdec=no','--untimed','--vo=null','--ao=null','--keep-open=no','--idle=no',
          '--access-references=no','--load-scripts=no','--ytdl=no','--demuxer=lavf','--demuxer-lavf-format=mov',
          '--demuxer-lavf-o=protocol_whitelist=file','--',p], timeoutMs, active);
      }
      return stamp(p) !== signature ? changed() : { ...r, signature };
    });
    lane = job;
    entry.job = job;
    entries.set(p, entry);
    job.then(r => {
      entry.done = true;
      entry.clients.clear();
      if (videoCheckUnknown(r)) entry.expiresAt = Date.now() + 60000;
      else if (!r.ok && r.reason !== 'CORRUPT_VIDEO' && entries.get(p) === entry) entries.delete(p);
    });
    if (entries.size > 128) entries.delete(entries.keys().next().value);
    return job;
  };
}
function videoCheckUnknown(result) {
  return ['VIDEO_TOOL_UNAVAILABLE', 'VIDEO_CHECK_TIMEOUT', 'VIDEO_CHECK_FAILED'].includes(result?.reason);
}
// Only app-managed MV names plus an existing identity sidecar can be marked.
// Original bytes and original metadata remain untouched; only that file's
// fingerprint is excluded from the playable index. A replacement expires it.
function markerFor(file) {
  try {
    if (!/^online-.*-mv\.mp4$/i.test(path.basename(file)) || !fs.lstatSync(file).isFile()) return null;
    const sig = stamp(file);
    if (!sig) return null;
    const metaPath = file + '.json';
    const st = fs.lstatSync(metaPath);
    if (!st.isFile() || st.size > 8192) return null;
    const meta = JSON.parse(fs.readFileSync(metaPath,'utf8'));
    if (meta.kind !== 'mv' || !meta.songId || !meta.sourcePlatform) return null;
    const hash = createHash('sha256').update(sig).digest('hex').slice(0,24);
    return { marker: file+'.invalid-'+hash+'.json', sig };
  } catch { return null; }
}
function isInvalidCachedVideo(file) {
  const x = markerFor(file);
  if (!x) return false;
  try {
    if (!fs.lstatSync(x.marker).isFile()) return false;
    const v = JSON.parse(fs.readFileSync(x.marker,'utf8'));
    return v.version === 1 && v.reason === 'CORRUPT_VIDEO' && v.signature === x.sig;
  } catch { return false; }
}
function invalidateCachedVideo(file, expectedSignature = null) {
  const x = markerFor(file);
  if (!x || (expectedSignature && x.sig !== expectedSignature)) return false;
  if (isInvalidCachedVideo(file)) return true;
  try {
    fs.writeFileSync(x.marker, JSON.stringify({ version:1, reason:'CORRUPT_VIDEO', signature:x.sig }), { flag:'wx' });
    return true;
  } catch { return isInvalidCachedVideo(file); }
}
module.exports = { createVideoVerifier, videoCheckUnknown, isInvalidCachedVideo, invalidateCachedVideo };
