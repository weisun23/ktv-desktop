'use strict';

const SEARCH_TIMEOUT_MS = 6000;
const LYRIC_TIMEOUT_MS = 8000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function getFetch(fetchImpl) {
  const fn = fetchImpl || globalThis.fetch;
  if (typeof fn !== 'function') throw new Error('当前环境不支持网络请求');
  return fn;
}

async function fetchLimited(fetchImpl, url, init = {}, options = {}) {
  const fn = getFetch(fetchImpl);
  const timeoutMs = Number(options.timeoutMs) || SEARCH_TIMEOUT_MS;
  const maxBytes = Number(options.maxBytes) || MAX_RESPONSE_BYTES;
  let res;
  try {
    res = await fn(url, {
      ...init,
      signal: init.signal || AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new Error('请求超时');
    throw new Error('网络请求失败: ' + (error?.message || error));
  }
  let text;
  try {
    text = await res.text();
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new Error('请求超时');
    throw new Error('读取响应失败: ' + (error?.message || error));
  }
  if (Buffer.byteLength(String(text || ''), 'utf8') > maxBytes) throw new Error('响应过大');
  return { ok: !!res.ok, status: Number(res.status) || 0, headers: res.headers, text: String(text || '') };
}

function parseJsonResponse(res, label) {
  try {
    return JSON.parse(res.text);
  } catch {
    throw new Error(`${label} 返回无效 JSON`);
  }
}

function normalizeArtists(value) {
  const raw = Array.isArray(value) ? value : [value];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (item === null || item === undefined) continue;
    const parts = Array.isArray(item) ? item : String(item).split(/[/、,，﹑;；&＆]/);
    for (const part of parts) {
      const name = String(part ?? '').trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

function joinArtists(artists) {
  return normalizeArtists(artists).join('/');
}

module.exports = {
  SEARCH_TIMEOUT_MS,
  LYRIC_TIMEOUT_MS,
  MAX_RESPONSE_BYTES,
  getFetch,
  fetchLimited,
  parseJsonResponse,
  normalizeArtists,
  joinArtists,
};
