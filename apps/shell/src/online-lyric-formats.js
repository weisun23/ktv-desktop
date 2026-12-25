'use strict';
// Online lyric format helpers. QRC/KRC parsing is independent of any provider
// transport so it can be tested with synthetic timed text only.
const sax = require('sax');
const { parseLrc } = require('./lyrics');

const MAX_INPUT = 2 * 1024 * 1024;
const MAX_ROWS = 2000;
const MAX_WORDS = 400;

function extractQrcContent(xml) {
  if (typeof xml !== 'string' || xml.length > MAX_INPUT) return null;
  let content = null;
  try {
    const parser = sax.parser(true, {});
    parser.onopentag = (node) => {
      if (content !== null) return;
      if (/^Lyric_\d+$/.test(node.name)) {
        const value = node.attributes && node.attributes.LyricContent;
        if (typeof value === 'string' && value.trim()) content = value;
      }
    };
    parser.write(xml).close();
  } catch {
    return null;
  }
  return content;
}

function qrcText(text) {
  if (typeof text !== 'string' || text.length > MAX_INPUT) return null;
  const trimmed = text.replace(/^\uFEFF/, '');
  if (trimmed.trimStart().startsWith('<')) return extractQrcContent(trimmed);
  return trimmed;
}

function parseQrcLines(content) {
  const rows = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const lineMatch = rawLine.match(/^\[(\d+),(\d+)\](.*)$/);
    if (!lineMatch) continue;
    const start = Number(lineMatch[1]);
    const duration = Number(lineMatch[2]);
    const end = start + duration;
    if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0 || end <= start) continue;
    const rest = lineMatch[3];

    const tags = [];
    const tagRegex = /\((\d+),(\d+)(?:,\d+)?\)/g;
    let tagMatch;
    while ((tagMatch = tagRegex.exec(rest)) !== null) {
      tags.push({
        start: tagMatch.index,
        end: tagMatch.index + tagMatch[0].length,
        t: Number(tagMatch[1]),
        duration: Number(tagMatch[2]),
      });
    }

    if (!tags.length) {
      const text = rest.trim();
      if (text) rows.push({ time: start, end, text });
      if (rows.length >= MAX_ROWS) break;
      continue;
    }

    const chunks = [];
    let cursor = 0;
    for (const tag of tags) {
      chunks.push(rest.slice(cursor, tag.start));
      cursor = tag.end;
    }
    chunks.push(rest.slice(cursor));

    const first = chunks[0] || '';
    const last = chunks[chunks.length - 1] || '';
    const prefersLeading = first.trim().length > 0 && last.trim().length === 0;
    const prefersTrailing = first.trim().length === 0 && last.trim().length > 0;
    const words = [];
    let fullText = '';

    for (let i = 0; i < tags.length && words.length < MAX_WORDS; i++) {
      const tag = tags[i];
      const leadingText = chunks[i] || '';
      const trailingText = chunks[i + 1] || '';
      let text;
      if (prefersLeading) text = leadingText;
      else if (prefersTrailing) text = trailingText;
      else if (trailingText.trim().length > 0 && leadingText.trim().length === 0) text = trailingText;
      else if (leadingText.trim().length > 0 && trailingText.trim().length === 0) text = leadingText;
      else text = trailingText.length >= leadingText.length ? trailingText : leadingText;
      if (!text) continue;

      const wordStart = tag.t;
      const wordEnd = wordStart + tag.duration;
      if (!Number.isFinite(wordStart) || !Number.isFinite(wordEnd)) continue;
      if (wordStart < start - 50 || wordStart > end + 100) continue;
      if (wordEnd <= wordStart || wordEnd > end + 100) continue;
      words.push({ t: wordStart, end: wordEnd, text });
      fullText += text;
    }

    if (words.length) rows.push({ time: start, end, text: fullText, words });
    if (rows.length >= MAX_ROWS) break;
  }
  rows.sort((a, b) => a.time - b.time);
  return rows.slice(0, MAX_ROWS);
}

function attachTranslations(rows, translationText) {
  const content = qrcText(translationText);
  if (!content) return;
  const translationRows = parseQrcLines(content).filter((row) => row.text);
  if (!translationRows.length) return;
  const exact = new Map(translationRows.map((row) => [row.time, row.text]));
  for (const row of rows) {
    if (row.translation) continue;
    let text = exact.get(row.time);
    if (!text) {
      const near = translationRows.find((candidate) => Math.abs(candidate.time - row.time) <= 10);
      text = near && near.text;
    }
    if (text) row.translation = text;
  }
}

function parseQrcRows(text, options = {}) {
  const content = qrcText(text);
  if (!content) return [];
  const rows = parseQrcLines(content);
  if (rows.length && options.translation) attachTranslations(rows, options.translation);
  return rows;
}

function decodeKrcTranslations(text) {
  const match = text.match(/\[language:([^\]]*)\]/);
  if (!match) return [];
  try {
    let encoded = match[1].trim();
    while (encoded.length % 4 !== 0) encoded += '=';
    const decoded = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    const track = Array.isArray(decoded?.content)
      ? decoded.content.find((item) => item && item.type === 1)
      : null;
    if (!track || !Array.isArray(track.lyricContent)) return [];
    return track.lyricContent.map((line) => (
      Array.isArray(line) ? line.join('').trim() : String(line ?? '').trim()
    ));
  } catch {
    return [];
  }
}

function parseKrcRows(text) {
  if (typeof text !== 'string' || text.length > MAX_INPUT) return [];
  const source = text.replace(/^\uFEFF/, '');
  const translations = decodeKrcTranslations(source);
  const rows = [];
  let lineIndex = -1;

  for (const rawLine of source.split(/\r?\n/)) {
    const lineMatch = rawLine.match(/^\[(\d+),(\d+)\](.*)$/);
    if (!lineMatch) continue;
    lineIndex++;
    const start = Number(lineMatch[1]);
    const duration = Number(lineMatch[2]);
    const end = start + duration;
    if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0 || end <= start) continue;
    const rest = lineMatch[3];
    const words = [];
    let fullText = '';

    const wordRegex = /<(\d+),(\d+)(?:,\d+)?>([^<]*)/g;
    let wordMatch;
    while ((wordMatch = wordRegex.exec(rest)) !== null && words.length < MAX_WORDS) {
      const textValue = wordMatch[3];
      if (!textValue) continue;
      const t = start + Number(wordMatch[1]);
      const wordEnd = t + Number(wordMatch[2]);
      if (!Number.isFinite(t) || !Number.isFinite(wordEnd)) continue;
      if (t < start - 50 || t > end + 100) continue;
      if (wordEnd <= t || wordEnd > end + 100) continue;
      words.push({ t, end: wordEnd, text: textValue });
      fullText += textValue;
    }

    if (words.length) {
      const row = { time: start, end, text: fullText, words };
      if (translations[lineIndex]) row.translation = translations[lineIndex];
      rows.push(row);
    }
    else {
      const plain = rest.trim();
      if (plain && !plain.startsWith('[') && !plain.startsWith('<')) {
        const row = { time: start, end, text: plain };
        if (translations[lineIndex]) row.translation = translations[lineIndex];
        rows.push(row);
      }
    }
    if (rows.length >= MAX_ROWS) break;
  }

  rows.sort((a, b) => a.time - b.time);
  return rows.slice(0, MAX_ROWS);
}

function mergeLrcTranslation(lines, translationText) {
  if (!Array.isArray(lines) || typeof translationText !== 'string' || !translationText.trim()) return;
  const translations = parseLrc(translationText).filter((row) => row.text);
  if (!translations.length) return;
  const exact = new Map(translations.map((row) => [row.time, row.text]));
  for (const line of lines) {
    if (line.translation) continue;
    let text = exact.get(line.time);
    if (!text) {
      const near = translations.find((row) => Math.abs(row.time - line.time) <= 10);
      text = near && near.text;
    }
    if (text) line.translation = text;
  }
}

module.exports = {
  extractQrcContent,
  parseQrcRows,
  parseKrcRows,
  mergeLrcTranslation,
};
