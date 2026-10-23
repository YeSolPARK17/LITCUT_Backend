// No DB access. TMDB gives no per-title OTT deep links, so links come from config/ottProviderLinks.json.
const path = require('path');
const { logWarning } = require('../utils/logger');

const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w500';
const FALLBACK_HOSTS = new Set(['www.themoviedb.org', 'themoviedb.org']);
const PROVIDER_LINKS_PATH = path.join(__dirname, '..', 'config', 'ottProviderLinks.json');
const TITLE_PLACEHOLDER = '{title}';

const isSafeHttpsUrl = (value) => {
  if (typeof value !== 'string' || !value || value !== value.trim()
    || /[\\\s\u0000-\u001f\u007f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password
      && (!url.port || url.port === '443');
  } catch {
    return false;
  }
};

const validateTmdbFallbackUrl = (value) => {
  if (!isSafeHttpsUrl(value) || !FALLBACK_HOSTS.has(new URL(value).hostname)) return null;
  // Keep the supplied TMDB watch-information (JustWatch) URL as is.
  return value;
};

const validSearchTemplate = (value) => typeof value === 'string'
  && value.split(TITLE_PLACEHOLDER).length === 2
  && isSafeHttpsUrl(value.replace(TITLE_PLACEHOLDER, 'title'));

// Entries with providerId null (not confirmed yet) or unsafe URLs are skipped, never thrown,
// so a bad config line cannot stop the server.
const loadProviderLinks = (config) => {
  const links = new Map();

  for (const entry of config?.providers || []) {
    if (entry?.providerId === null || entry?.providerId === undefined) continue;
    if (!Number.isSafeInteger(entry.providerId) || entry.providerId <= 0
      || (entry.homeUrl != null && !isSafeHttpsUrl(entry.homeUrl))
      || (entry.logoUrl != null && !isSafeHttpsUrl(entry.logoUrl))
      || (entry.searchUrlTemplate != null && !validSearchTemplate(entry.searchUrlTemplate))
      || (entry.mergeIntoProviderId != null
        && (!Number.isSafeInteger(entry.mergeIntoProviderId) || entry.mergeIntoProviderId <= 0
          || entry.mergeIntoProviderId === entry.providerId))) {
      logWarning('ott_provider_link_skipped', { providerId: entry.providerId ?? null, name: entry.name ?? null });
      continue;
    }
    links.set(entry.providerId, {
      providerId: entry.providerId,
      name: entry.name || null,
      logoUrl: entry.logoUrl || null,
      homeUrl: entry.homeUrl || null,
      searchUrlTemplate: entry.searchUrlTemplate || null,
      appScheme: entry.appScheme || null,
      // Another plan of the same OTT (e.g. Netflix with Ads -> Netflix): hidden when that provider is listed too.
      mergeIntoProviderId: entry.mergeIntoProviderId ?? null,
    });
  }

  return links;
};

// Loaded once at startup.
const providerLinks = loadProviderLinks(require(PROVIDER_LINKS_PATH));

// Priority: title search URL -> OTT home -> TMDB/JustWatch link -> null.
const resolveLinkUrl = ({ link, title, fallbackUrl }) => {
  const trimmedTitle = typeof title === 'string' ? title.trim() : '';
  if (link?.searchUrlTemplate && trimmedTitle) {
    return link.searchUrlTemplate.replace(TITLE_PLACEHOLDER, encodeURIComponent(trimmedTitle));
  }
  return link?.homeUrl || fallbackUrl || null;
};

// KR flatrate (subscription) only; rent/buy stay in watchProviders.
const toOttProviders = (data, { title = null, links = providerLinks } = {}) => {
  const kr = data.results?.KR;
  const seen = new Set();
  const fallbackUrl = validateTmdbFallbackUrl(kr?.link);
  const flatrate = kr?.flatrate || [];
  const listedIds = new Set(flatrate.map((provider) => provider?.provider_id));
  return flatrate.flatMap((provider) => {
    const providerId = provider?.provider_id;
    if (!Number.isSafeInteger(providerId) || providerId <= 0 || seen.has(providerId)) return [];
    seen.add(providerId);
    const link = links.get(providerId);
    if (link?.mergeIntoProviderId && listedIds.has(link.mergeIntoProviderId)) return [];
    const linkUrl = resolveLinkUrl({ link, title, fallbackUrl });
    return [{
      providerId,
      name: provider.provider_name,
      logoUrl: provider.logo_path ? `${TMDB_IMAGE_BASE_URL}${provider.logo_path}` : (link?.logoUrl || null),
      availabilityType: 'flatrate',
      type: 'flatrate',
      linkUrl,
      // Same value as linkUrl so existing clients (watchUrl ?: fallbackUrl) work unchanged.
      watchUrl: linkUrl,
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

// The main provider of another plan of the same OTT (Netflix with Ads 1796 -> Netflix 8), else itself.
const canonicalProviderId = (providerId, links = providerLinks) => links.get(providerId)?.mergeIntoProviderId ?? providerId;

module.exports = {
  canonicalProviderId,
  loadProviderLinks,
  resolveLinkUrl,
  toOttProviders,
  validateProviderResponse,
  validateTmdbFallbackUrl,
};
