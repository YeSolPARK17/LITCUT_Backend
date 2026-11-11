// OTT names the chat intent can request. DB ott_provider.ott_name values (Netflix, TVING, Coupang Play,
// Disney+, WATCHA, Wavve, Laftel, Apple TV+, Amazon Prime Video) and Korean spellings map to one key.
// tmdbProviderId matches config/ottProviderLinks.json (logo fallback).
const OTTS = {
  NETFLIX: { tmdbProviderId: 8, label: '넷플릭스', aliases: ['netflix', '넷플릭스', 'netflixstandardwithads'] },
  TVING: { tmdbProviderId: 1883, label: '티빙', aliases: ['tving', '티빙'] },
  WAVVE: { tmdbProviderId: 356, label: '웨이브', aliases: ['wavve', '웨이브'] },
  COUPANG_PLAY: { tmdbProviderId: 1881, label: '쿠팡플레이', aliases: ['coupangplay', '쿠팡플레이', '쿠팡'] },
  DISNEY_PLUS: { tmdbProviderId: 337, label: '디즈니플러스', aliases: ['disney+', 'disneyplus', '디즈니플러스', '디즈니+'] },
  WATCHA: { tmdbProviderId: 97, label: '왓챠', aliases: ['watcha', '왓챠'] },
  APPLE_TV: { tmdbProviderId: 350, label: 'Apple TV+', aliases: ['appletv+', 'appletv', '애플tv+', '애플tv', '애플티비'] },
  PRIME_VIDEO: { tmdbProviderId: 119, label: '프라임 비디오', aliases: ['amazonprimevideo', 'primevideo', '프라임비디오', '아마존프라임'] },
  LAFTEL: { tmdbProviderId: null, label: '라프텔', aliases: ['laftel', '라프텔'] },
};
const OTT_KEYS = ['NONE', ...Object.keys(OTTS)];
const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const byAlias = new Map(Object.entries(OTTS).flatMap(([key, o]) => o.aliases.map(a => [a, key])));
const ottKeyOf = name => byAlias.get(normalize(name)) || null;
const ottLabel = key => OTTS[key]?.label || null;
const ottAliases = key => OTTS[key]?.aliases || [];
// Any OTT name in free text (model output). Longest aliases first so 'appletv+' wins over 'appletv'.
const allAliases = [...byAlias.keys()].filter(a => a.length > 1).sort((a, b) => b.length - a.length);
const mentionedOtts = text => {
  const flat = normalize(text);
  const found = new Set();
  for (const alias of allAliases) if (flat.includes(alias)) found.add(byAlias.get(alias));
  return [...found];
};
// ott_provider.ott_icon_url is empty on the servers; the app's provider config has the TMDB logos.
const { loadProviderLinks } = require('./ottProviders');
const providerLinks = loadProviderLinks(require('../config/ottProviderLinks.json'));
const ottLogoUrl = name => {
  const id = OTTS[ottKeyOf(name)]?.tmdbProviderId;
  return (id && providerLinks.get(id)?.logoUrl) || null;
};
module.exports = { OTT_KEYS, ottKeyOf, ottLabel, ottAliases, ottLogoUrl, mentionedOtts, normalizeOttName: normalize };
