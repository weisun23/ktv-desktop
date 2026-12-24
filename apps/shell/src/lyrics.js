'use strict';
// Pure parsers and timing helpers. Authorized sources are implemented in local-lyrics.js and lyrics-sources.js.

/** 清掉曲库歌名里常见的修饰，提高搜索命中率。 */
function cleanTitle(name) {
  return String(name || '')
    .replace(/\((HD|MV|DJ版|Live|伴奏|原版|国语|粤语|日语|英语)[^)]*\)/gi, '')
    .replace(/（[^）]*(HD|MV|DJ版|Live|伴奏|原版)[^）]*）/gi, '')
    .replace(/\[[^\]]*\]/g, '')
    .trim();
}

/** 歌手名可能是一串（"莫文蔚、李宗盛"），搜索时只取第一个。 */
function primarySinger(singer) {
  return String(singer || '').split(/[、,，/&]/)[0].trim();
}

/**
 * 歌词是否被平台做了星号替换。
 * 判据是出现连续两个及以上的 `*`——正常歌词里极少出现。
 */
function looksCensored(lrc) {
  return /\*{2,}/.test(String(lrc || ''));
}

/**
 * 解析 yrc 文本 -> [{ time, duration, words: [{ t, d, text }] }]
 *
 * yrc 是 NDJSON：元数据行是 JSON，歌词行是 YRC。两种混在一起，按首字符区分。
 * 注意字数不固定：一个 "(t,d,0)" 后面跟到下一个 "(" 之前的所有字符都属于这个字，
 * 可能包含空格（例如 "人 "）。
 */
function parseYrc(raw) {
  const out = [];
  for (const line of String(raw || '').split('\n')) {
    const s = line.trim();
    if (!s || s.startsWith('{')) continue;      // JSON 元数据行
    const head = s.match(/^\[(\d+),(\d+)\]/);
    if (!head) continue;
    const rest = s.slice(head[0].length);
    const words = [];
    const re = /\((\d+),(\d+),(\d+)\)([^()]*)/g;
    let m;
    while ((m = re.exec(rest)) !== null) {
      words.push({ t: Number(m[1]), d: Number(m[2]), text: m[4] });
    }
    if (words.length) {
      out.push({ time: Number(head[1]), duration: Number(head[2]), words });
    }
  }
  return out;
}

/**
 * 解析 LRC 文本 -> [{ time: 毫秒, duration, text }]
 *
 * 和渲染进程里那份的区别：这里是**给画面歌词用的**，所以时间统一成毫秒，
 * 并且顺手把 duration 补上（用下一行的开始时间），这样 ASS 滚动事件
 * 不需要再自己算行尾。
 *
 * 支持一行多个时间标签（`[00:10.00][01:20.00]副歌`），也忽略 [ar:]/[ti:] 这类元信息。
 */
function parseLrc(raw) {
  const rows = [];
  const re = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  for (const line of String(raw || '').split(/\r?\n/)) {
    const tags = [...line.matchAll(re)];
    if (!tags.length) continue;
    const text = line.replace(re, '').trim();
    if (!text) continue;
    for (const t of tags) {
      const frac = t[3] ? Number('0.' + t[3]) : 0;
      rows.push({ time: Math.round((Number(t[1]) * 60 + Number(t[2]) + frac) * 1000), text });
    }
  }
  rows.sort((a, b) => a.time - b.time);
  for (let i = 0; i < rows.length; i++) {
    const next = rows[i + 1];
    rows[i].duration = next && next.time > rows[i].time ? next.time - rows[i].time : 5000;
  }
  return rows;
}
function synthesizeWordsFromLrc(raw) {
  const rows = parseLrc(raw);
  const tokenize = (text) => String(text || '').match(/[\u4e00-\u9fff]|[a-zA-Z0-9]+|[^\s]/g) || [];
  const out = [];
  for (const row of rows) {
    const tokens = tokenize(row.text);
    if (!tokens.length) continue;
    const duration = Math.max(300, Number(row.duration) || 3000);
    const step = duration / tokens.length;
    out.push({
      time: row.time,
      duration,
      words: tokens.map((text, i) => ({
        t: Math.round(row.time + i * step),
        d: Math.max(80, Math.round(step)),
        text,
      })),
    });
  }
  return out;
}

/**
 * 标题归一化：去掉空格/标点/大小写差异，只留字。
 * "阴天(HD)" 和 "阴天" 归一化后都是 "阴天"。
 */
function normalizeTitle(s) {
  // 先走一遍 cleanTitle：曲库名带 (HD)/(Live) 这类后缀，候选那边也可能带，
  // 不先清掉的话「阴天」和「阴天 (Live)」会被判成不匹配。
  return cleanTitle(s).toLowerCase()
    .replace(/[\s\-_·、，,。.！!？?（）()\[\]【】「」"'’“”~～:：;；/\\]/g, '');
}

/** 两个字串的相似度（Dice 系数，按字符多重集算）。0~1。 */
function titleSimilarity(a, b) {
  if (!a || !b) return 0;
  const count = (s) => { const m = new Map(); for (const ch of s) m.set(ch, (m.get(ch) || 0) + 1); return m; };
  const ma = count(a), mb = count(b);
  let hit = 0;
  for (const [ch, n] of ma) hit += Math.min(n, mb.get(ch) || 0);
  return (2 * hit) / (a.length + b.length);
}

/**
 * 候选的标题是否算"匹配"。
 *
 * ⚠️ 网易云的搜索是**模糊**的：拿一个根本不存在的歌名去搜，它照样会返回一堆无关结果
 * （实测搜「这首歌肯定不存在zzzqqq123」返回了另一首歌）。
 * 不自己核对标题的话，用户会看到**别人的歌词** —— 而且歌词条本身没问题、
 * 时间轴也对得上，几乎不可能发现。所以这里必须卡一道。
 */
function titleMatches(query, candidate) {
  const a = normalizeTitle(query);
  const b = normalizeTitle(candidate);
  if (!a || !b) return false;
  if (a === b) return true;
  // 包含关系要**长度占比达标**才算：
  // 「这首歌肯定不存在zzzqqq123」里含「存在」，不卡占比就会匹配到《存在》——
  // 实测就是这个例子，用户会拿到完全无关的歌词。
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 2 && long.includes(short) && short.length / long.length >= 0.7) return true;
  return titleSimilarity(a, b) >= 0.7;
}

module.exports = { cleanTitle, primarySinger, looksCensored, parseYrc, parseLrc, synthesizeWordsFromLrc,
  normalizeTitle, titleSimilarity, titleMatches };
