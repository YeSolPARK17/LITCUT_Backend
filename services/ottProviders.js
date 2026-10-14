// No DB access: official provider mapping and verified links are not available yet.
const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w500';
const FALLBACK_HOSTS = new Set(['www.themoviedb.org', 'themoviedb.org']);

const validateTmdbFallbackUrl = (value) => {
  if (typeof value !== 'string' || !value || value !== value.trim()
    || /[\\\s\u0000-\u001f\u007f]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !FALLBACK_HOSTS.has(url.hostname)
      || url.username || url.password || (url.port && url.port !== '443')) return null;
    // Keep the supplied TMDB watch-information URL; never construct an OTT title URL.
    return value;
  } catch {
    return null;
  }
};

const resolveOfficialWatchUrl = ({ providerId, contentId, contentType }) => {
  // Extension point only. Internal ott_id is NOT a TMDB provider_id.
  // Enable a read-only lookup only after explicit mapping and official URL validation exist.
  return null;
};

const toOttProviders = (data, { contentId, contentType } = {}) => {
  const kr = data.results?.KR;
  const seen = new Set();
  const fallbackUrl = validateTmdbFallbackUrl(kr?.link);
  return (kr?.flatrate || []).flatMap((provider) => {
    const providerId = provider?.provider_id;
    if (!Number.isSafeInteger(providerId) || providerId <= 0 || seen.has(providerId)) return [];
    seen.add(providerId);
    return [{
      providerId,
      name: provider.provider_name,
      logoUrl: provider.logo_path ? `${TMDB_IMAGE_BASE_URL}${provider.logo_path}` : null,
      availabilityType: 'flatrate',
      watchUrl: resolveOfficialWatchUrl({ providerId, contentId, contentType }),
      fallbackUrl,
    }];
  });
};

const validateProviderResponse = (data) => {
  if (!data || typeof data.results !== 'object' || data.results === null
    || Array.isArray(data.results)) throw new Error('Invalid watch provider response');
  for (const region of Object.values(data.results)) {
    if (!region || typeof region !== 'object' || Array.isArray(region)) {
      throw new Error('Invalid watch provider region');
    }
    for (const type of ['flatrate', 'rent', 'buy']) {
      if (region[type] === undefined) continue;
      if (!Array.isArray(region[type]) || region[type].some((provider) =>
        !provider || !Number.isSafeInteger(provider.provider_id) || provider.provider_id <= 0
        || typeof provider.provider_name !== 'string'
        || (provider.logo_path != null && typeof provider.logo_path !== 'string'))) {
        throw new Error('Invalid watch provider list');
      }
    }
  }
  return data;
};

module.exports = { toOttProviders, validateTmdbFallbackUrl, resolveOfficialWatchUrl, validateProviderResponse };
