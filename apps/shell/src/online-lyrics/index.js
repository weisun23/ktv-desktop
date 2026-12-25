'use strict';

const providers = {
  qq: require('./qq'),
  netease: require('./netease'),
  kugou: require('./kugou'),
  amll: require('./amll'),
};

const PROVIDER_IDS = ['qq', 'netease', 'kugou', 'amll'];

function getProvider(providerId) {
  const provider = providers[String(providerId || '')];
  if (!provider) throw new Error('未知在线歌词来源');
  return provider;
}

async function searchLyrics(providerId, options = {}) {
  return await getProvider(providerId).search(options);
}

async function fetchLyrics(providerId, candidate, options = {}) {
  return await getProvider(providerId).fetch(candidate, options);
}

module.exports = {
  PROVIDER_IDS,
  searchLyrics,
  fetchLyrics,
};
