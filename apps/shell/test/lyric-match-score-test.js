'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeMatchText, scoreCandidate } = require('../src/lyric-match-score');

const target = {
  title: 'Fixture Song',
  artist: 'Fixture Artist',
  album: 'Fixture Album',
  durationMs: 100000,
};

test('exact candidate scores 100', () => {
  const result = scoreCandidate(target, {
    title: 'Fixture Song',
    artist: 'Fixture Artist',
    album: 'Fixture Album',
    durationMs: 100000,
  });
  assert.equal(result.score, 100);
  assert.equal(result.titleSimilarity, 1);
  assert.equal(result.artistSimilarity, 1);
  assert.equal(result.durationMatched, true);
});

test('wrong title is capped at 74 even with matching artist and album', () => {
  const result = scoreCandidate(target, {
    title: 'Other Song',
    artist: 'Fixture Artist',
    album: 'Fixture Album',
    durationMs: 100000,
  });
  assert.ok(result.score <= 74);
  assert.equal(result.durationMatched, true);
});

test('missing duration uses the 0.9 multiplier and reports null', () => {
  const result = scoreCandidate(target, {
    title: 'Fixture Song',
    artist: 'Fixture Artist',
    album: 'Fixture Album',
  });
  assert.equal(result.durationMatched, null);
  assert.ok(result.score < 100);
  assert.ok(result.score > 74);
});

test('punctuation and case differences normalize to similarity 1', () => {
  assert.equal(normalizeMatchText('Fixture  Song!'), 'fixture song');
  const result = scoreCandidate(target, {
    title: 'fixture song!',
    artist: 'fixture artist',
    album: 'fixture album',
    durationMs: 100000,
  });
  assert.equal(result.titleSimilarity, 1);
  assert.equal(result.score, 100);
});

test('duration differences reduce the score progressively', () => {
  const fiveSeconds = scoreCandidate(target, {
    title: 'Fixture Song',
    artist: 'Fixture Artist',
    album: 'Fixture Album',
    durationMs: 105000,
  });
  const overTenSeconds = scoreCandidate(target, {
    title: 'Fixture Song',
    artist: 'Fixture Artist',
    album: 'Fixture Album',
    durationMs: 120000,
  });
  assert.equal(fiveSeconds.durationMatched, false);
  assert.equal(overTenSeconds.durationMatched, false);
  assert.ok(fiveSeconds.score < 100);
  assert.ok(overTenSeconds.score < fiveSeconds.score);
});

test('candidate artists arrays are supported', () => {
  const result = scoreCandidate(target, {
    title: 'Fixture Song',
    artists: ['Fixture Artist'],
    album: 'Fixture Album',
    durationMs: 100000,
  });
  assert.equal(result.artistSimilarity, 1);
  assert.equal(result.score, 100);
});
