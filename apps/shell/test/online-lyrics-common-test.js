'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  fetchLimited,
  parseJsonResponse,
  normalizeArtists,
  joinArtists,
} = require('../src/online-lyrics/common');

test('fetchLimited converts timeout, abort and network failures into readable errors', async () => {
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' });
  await assert.rejects(fetchLimited(async () => { throw timeout; }, 'https://example.test'), /请求超时/);
  await assert.rejects(fetchLimited(async () => { throw aborted; }, 'https://example.test'), /请求超时/);
  await assert.rejects(fetchLimited(async () => { throw new Error('fetch failed'); }, 'https://example.test'), /网络请求失败: fetch failed/);
});

test('fetchLimited rejects oversized responses', async () => {
  const response = {
    ok: true,
    status: 200,
    headers: new Headers(),
    text: async () => 'x'.repeat(11),
  };
  await assert.rejects(fetchLimited(async () => response, 'https://example.test', {}, { maxBytes: 10 }), /响应过大/);
});

test('parseJsonResponse reports malformed or truncated JSON with the label', () => {
  assert.throws(() => parseJsonResponse({ text: '{bad' }, '测试接口'), /测试接口 返回无效 JSON/);
  assert.throws(() => parseJsonResponse({ text: '{"items":[' }, '测试接口'), /测试接口 返回无效 JSON/);
  assert.deepEqual(parseJsonResponse({ text: '{"ok":true}' }, '测试接口'), { ok: true });
});

test('artist normalization splits, trims and deduplicates names', () => {
  assert.deepEqual(normalizeArtists('甲/乙、甲'), ['甲', '乙']);
  assert.deepEqual(normalizeArtists(['甲', '乙']), ['甲', '乙']);
  assert.equal(joinArtists(['甲', '乙']), '甲/乙');
});
