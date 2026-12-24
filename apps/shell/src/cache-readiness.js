'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { isInvalidCachedVideo } = require('./video-integrity');
const PENDING_SUFFIX = '.cache-incomplete';
const MEDIA_EXTENSIONS = new Set(['.ts', '.mp4', '.mkv', '.avi', '.mov', '.mpg', '.mpeg', '.flv', '.webm', '.mp3', '.flac', '.wav', '.m4a', '.aac']);

function pendingPath(filePath) { return filePath + PENDING_SUFFIX; }

// A failed or interrupted transaction must never appear as a playable file.
// Existing user-imported files are not required to have proprietary metadata.
function isMediaAvailable(filePath) {
  if (!MEDIA_EXTENSIONS.has(path.extname(filePath).toLowerCase())) return false;
  try {
    try { fs.lstatSync(pendingPath(filePath)); return false; } catch (error) { if (error.code !== 'ENOENT') return false; }
    const st = fs.statSync(filePath);
    return st.isFile() && st.size > 0 && !isInvalidCachedVideo(filePath);
  } catch { return false; }
}

async function markPending(filePath) {
  // Create before publishing anything. An existing marker means the previous
  // verification did not complete; do not silently adopt or overwrite it.
  await fsp.writeFile(pendingPath(filePath), 'not accepted\n', { flag: 'wx' });
}
async function markAccepted(filePath) {
  const st = await fsp.stat(filePath);
  if (!st.isFile() || st.size === 0) throw new Error('缓存文件为空或不可用');
  await fsp.unlink(pendingPath(filePath));
}
function isPending(filePath) {
  try { fs.lstatSync(pendingPath(filePath)); return true; } catch (e) { return e.code !== 'ENOENT'; }
}

module.exports = { MEDIA_EXTENSIONS, PENDING_SUFFIX, pendingPath, isPending, isMediaAvailable, markPending, markAccepted };
