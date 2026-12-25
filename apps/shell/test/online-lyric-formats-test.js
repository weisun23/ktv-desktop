'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extractQrcContent,
  parseQrcRows,
  parseKrcRows,
  mergeLrcTranslation,
} = require('../src/online-lyric-formats');

function qrcXml(content) {
  const escaped = String(content)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="utf-8"?>\n<QrcInfos><LyricInfo LyricCount="1"><Lyric_1 LyricType="1" LyricContent="${escaped}"/></LyricInfo></QrcInfos>`;
}

test('QRC XML extraction decodes the LyricContent attribute and preserves lines', () => {
  const content = '[ti:Fixture & Test]\n[0,1000]你(0,200)好(200,300) (500,100)\n[1000,1500]世(1000,400)界(1400,500)';
  const xml = qrcXml(content);
  assert.equal(extractQrcContent(xml), content);
  const rows = parseQrcRows(xml);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].time, 0);
  assert.equal(rows[0].end, 1000);
  assert.equal(rows[0].text, '你好 ');
  assert.deepEqual(rows[0].words, [
    { t: 0, end: 200, text: '你' },
    { t: 200, end: 500, text: '好' },
    { t: 500, end: 600, text: ' ' },
  ]);
  assert.equal(rows[1].time, 1000);
  assert.equal(rows[1].end, 2500);
  assert.equal(rows[1].text, '世界');
  assert.deepEqual(rows[1].words, [
    { t: 1000, end: 1400, text: '世' },
    { t: 1400, end: 1900, text: '界' },
  ]);
});

test('QRC supports trailing text style and translation by line start time', () => {
  const main = qrcXml('[0,1000](0,200)你(200,300)好');
  const translation = qrcXml('[0,1000]Hello');
  const rows = parseQrcRows(main, { translation });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].words, [
    { t: 0, end: 200, text: '你' },
    { t: 200, end: 500, text: '好' },
  ]);
  assert.equal(rows[0].text, '你好');
  assert.equal(rows[0].translation, 'Hello');
});

test('QRC plain text rows are preserved without fabricated word timing', () => {
  const rows = parseQrcRows('[0,1000]Plain line');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].time, 0);
  assert.equal(rows[0].end, 1000);
  assert.equal(rows[0].text, 'Plain line');
  assert.equal(rows[0].words, undefined);
});

test('QRC rows with only invalid word tags do not leak raw tags as lyric text', () => {
  const rows = parseQrcRows('[0,1000](5000,100,0)bad');
  assert.equal(rows.length, 0);
});

test('KRC parses relative word offsets and embedded type 1 translations', () => {
  const language = Buffer.from(JSON.stringify({
    content: [{ type: 1, lyricContent: [['译', '文'], ['第二行']] }],
  })).toString('base64');
  const krc = `[language:${language}]\n[1000,2000]<0,400,0>你<400,600,0>好<1000,0,0>\n[3000,1000]<0,200,0>世<200,300,0>界`;
  const rows = parseKrcRows(krc);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].time, 1000);
  assert.equal(rows[0].end, 3000);
  assert.equal(rows[0].text, '你好');
  assert.deepEqual(rows[0].words, [
    { t: 1000, end: 1400, text: '你' },
    { t: 1400, end: 2000, text: '好' },
  ]);
  assert.equal(rows[0].translation, '译文');
  assert.equal(rows[1].time, 3000);
  assert.equal(rows[1].end, 4000);
  assert.equal(rows[1].text, '世界');
  assert.equal(rows[1].translation, '第二行');
});

test('KRC translations follow original line order across unsorted and skipped lines', () => {
  const language = Buffer.from(JSON.stringify({
    content: [{ type: 1, lyricContent: ['译A', '译B', '译C', '译D'] }],
  })).toString('base64');
  const krc = `[language:${language}]\n[3000,1000]<0,200,0>二\n[1000,2000]<0,400,0>一\n[0,0]<0,1,0>空\n[5000,1000]<0,200,0>三`;
  const rows = parseKrcRows(krc);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].time, 1000);
  assert.equal(rows[0].text, '一');
  assert.equal(rows[0].translation, '译B');
  assert.equal(rows[1].time, 3000);
  assert.equal(rows[1].text, '二');
  assert.equal(rows[1].translation, '译A');
  assert.equal(rows[2].time, 5000);
  assert.equal(rows[2].text, '三');
  assert.equal(rows[2].translation, '译D');
});

test('KRC plain lines are kept without words and malformed input is ignored', () => {
  const rows = parseKrcRows('[1000,2000]Plain KRC line');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, 'Plain KRC line');
  assert.equal(rows[0].words, undefined);
  assert.deepEqual(parseKrcRows('not a lyric'), []);
  assert.deepEqual(parseQrcRows('<broken'), []);
  assert.equal(extractQrcContent('<not-xml'), null);
  assert.equal(extractQrcContent(qrcXml('[0,1000]x').replace('LyricContent=', 'Other=')), null);
});

test('mergeLrcTranslation attaches synchronized translations only', () => {
  const lines = [{ time: 0 }, { time: 1000 }, { time: 5000, translation: 'keep' }];
  mergeLrcTranslation(lines, '[00:00.00]译文\n[00:01.00]第二句\n[00:05.00]不要覆盖');
  assert.equal(lines[0].translation, '译文');
  assert.equal(lines[1].translation, '第二句');
  assert.equal(lines[2].translation, 'keep');
});

test('parsers enforce size and row caps', () => {
  const huge = 'x'.repeat(2 * 1024 * 1024 + 1);
  assert.deepEqual(parseQrcRows(huge), []);
  assert.equal(extractQrcContent(huge), null);
  const many = Array.from({ length: 2100 }, (_, i) => `[${i * 1000},500]Line ${i}`).join('\n');
  assert.equal(parseQrcRows(many).length, 2000);
});
