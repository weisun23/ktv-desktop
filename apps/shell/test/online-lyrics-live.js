'use strict';
// Opt-in live smoke check. Prints metadata/format lengths only, never lyric text.
const { PROVIDER_IDS, searchLyrics, fetchLyrics } = require('../src/online-lyrics');

(async () => {
  let succeeded = 0;
  for (const providerId of PROVIDER_IDS) {
    try {
      const candidates = await searchLyrics(providerId, {
        query: '晴天 - 周杰伦',
        title: '晴天',
        artist: '周杰伦',
        artists: ['周杰伦'],
        album: '叶惠美',
        durationMs: 269000,
        limit: 30,
      });
      const exact = candidates.filter((item) => (
        item.title === '晴天' && Array.isArray(item.artists) && item.artists.includes('周杰伦')
      ));
      const first = exact[0] || candidates[0];
      let fetched = null;
      if (first) {
        const raw = await fetchLyrics(providerId, first);
        if (raw) fetched = `${raw.format}/${String(raw.text || '').length}`;
      }
      succeeded++;
      console.log(
        providerId,
        'candidates=' + candidates.length,
        'exact=' + exact.length,
        first ? `first=${first.title} / ${first.artists.join('/')}` : 'first=-',
        'fetch=' + (fetched || '-'),
      );
    } catch (error) {
      console.log(providerId, 'ERROR:', error.message);
    }
  }
  process.exitCode = succeeded > 0 ? 0 : 1;
})();
