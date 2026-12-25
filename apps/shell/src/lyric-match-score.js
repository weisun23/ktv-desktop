'use strict';

function normalizeMatchText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stringSimilarity(left, right) {
  const a = normalizeMatchText(left);
  const b = normalizeMatchText(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return Math.min(a.length, b.length) / Math.max(a.length, b.length);
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const char of setA) if (setB.has(char)) intersection++;
  const union = new Set([...setA, ...setB]).size;
  return union ? intersection / union : 0;
}

function splitArtists(value) {
  const raw = Array.isArray(value) ? value.join('/') : String(value ?? '');
  return raw
    .split(/[/、,，&＆;；]|\s+(?:feat\.?|ft\.?|featuring)\s+/i)
    .map((name) => normalizeMatchText(name))
    .filter(Boolean);
}

function artistSimilarity(target, candidate) {
  const left = splitArtists(target);
  const right = splitArtists(candidate);
  if (!left.length || !right.length) return stringSimilarity(target, candidate);
  let matched = 0;
  for (const a of left) {
    if (right.some((b) => a === b || (a.length >= 3 && b.includes(a)) || (b.length >= 3 && a.includes(b)))) matched++;
  }
  const tokenSimilarity = matched / Math.max(left.length, right.length);
  const mainMatched = left[0] && right[0] && (
    left[0] === right[0] ||
    (left[0].length >= 3 && right[0].includes(left[0])) ||
    (right[0].length >= 3 && left[0].includes(right[0]))
  );
  const mainBonus = mainMatched ? Math.max(tokenSimilarity, 0.7) : tokenSimilarity;
  return Math.max(mainBonus, stringSimilarity(target, candidate));
}

function candidateArtist(candidate) {
  if (candidate?.artist) return candidate.artist;
  if (Array.isArray(candidate?.artists)) return candidate.artists.join('/');
  return '';
}

function durationScore(targetMs, candidateMs) {
  const target = Number(targetMs) || 0;
  const candidate = Number(candidateMs) || 0;
  if (target <= 0 || candidate <= 0) return { multiplier: 0.9, matched: null };
  const diff = Math.abs(target - candidate);
  if (diff <= 1000) return { multiplier: 1, matched: true };
  if (diff <= 3000) return { multiplier: 0.95, matched: true };
  if (diff <= 5000) return { multiplier: 0.75, matched: false };
  if (diff <= 10000) return { multiplier: 0.35, matched: false };
  return { multiplier: 0.1, matched: false };
}

function scoreCandidate(target, candidate) {
  const title = String(target?.title || '');
  const artist = String(target?.artist || '');
  const album = String(target?.album || '').trim();
  const searchTitle = String(candidate?.title || candidate?.name || '');
  const searchArtist = candidateArtist(candidate);
  const searchAlbum = String(candidate?.album || '').trim();

  const titleSimilarity = stringSimilarity(title, searchTitle);
  const artistSimilarityValue = artist ? artistSimilarity(artist, searchArtist) : 1;
  const albumSimilarity = album && searchAlbum ? stringSimilarity(album, searchAlbum) : null;
  const albumScore = !album ? 30 : (searchAlbum ? (albumSimilarity || 0) * 30 : 0);

  const titleMatched = titleSimilarity >= 0.65;
  const artistMatched = !artist || artistSimilarityValue >= 0.5;
  const albumMatched = !album ? null : (searchAlbum ? (albumSimilarity || 0) >= 0.65 : false);
  const reliableIdentity = artistMatched || albumMatched === true;

  let identityScore = titleSimilarity * 45 + artistSimilarityValue * 25 + albumScore;
  if (!titleMatched || !reliableIdentity) identityScore = Math.min(identityScore, 74);

  const duration = durationScore(target?.durationMs, candidate?.durationMs);
  const score = Math.min(100, Math.max(0, Math.round(identityScore * duration.multiplier)));
  return {
    score,
    titleSimilarity,
    artistSimilarity: artistSimilarityValue,
    albumSimilarity,
    durationMatched: duration.matched,
  };
}

module.exports = { normalizeMatchText, scoreCandidate };
