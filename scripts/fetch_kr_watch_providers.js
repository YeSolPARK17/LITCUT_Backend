// Read-only: lists TMDB KR watch providers (movie + tv) and matches them to config/ottProviderLinks.json by name.
// Usage: node scripts/fetch_kr_watch_providers.js   (needs TMDB_API_KEY in .env)
// It never edits the config; copy confirmed provider_id values into the JSON by hand.
require('../config/env').loadEnv();

const config = require('../config/ottProviderLinks.json');

const fetchProviders = async (mediaPath) => {
  const url = new URL(`https://api.themoviedb.org/3/watch/providers/${mediaPath}`);
  url.searchParams.set('api_key', process.env.TMDB_API_KEY || '');
  url.searchParams.set('watch_region', 'KR');
  url.searchParams.set('language', 'ko-KR');
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`TMDB ${mediaPath} providers failed: ${response.status}`);
  return (await response.json()).results || [];
};

const normalize = (name) => String(name || '').trim().toLowerCase();

const main = async () => {
  if (!process.env.TMDB_API_KEY) throw new Error('TMDB_API_KEY is not configured.');

  const [movie, tv] = await Promise.all([fetchProviders('movie'), fetchProviders('tv')]);
  const byId = new Map();
  for (const [mediaPath, list] of [['movie', movie], ['tv', tv]]) {
    for (const item of list) {
      const entry = byId.get(item.provider_id) || {
        providerId: item.provider_id,
        name: item.provider_name,
        logoUrl: item.logo_path ? `https://image.tmdb.org/t/p/w92${item.logo_path}` : null,
        krPriority: item.display_priorities?.KR ?? null,
        media: [],
      };
      entry.media.push(mediaPath);
      byId.set(item.provider_id, entry);
    }
  }

  const all = [...byId.values()].sort((a, b) => (a.krPriority ?? 9999) - (b.krPriority ?? 9999));
  console.log(`KR providers: ${all.length} (movie ${movie.length}, tv ${tv.length})`);
  for (const p of all) console.log(`${String(p.providerId).padStart(5)}  ${p.name}  [${p.media.join('+')}]  priority=${p.krPriority}`);

  console.log('\nConfig name matches (exact, case-insensitive):');
  for (const entry of config.providers) {
    const matches = all.filter((p) => normalize(p.name) === normalize(entry.name));
    const similar = all.filter((p) => normalize(p.name).includes(normalize(entry.name).split(' ')[0]) && !matches.includes(p));
    console.log(`- ${entry.name}: ${matches.map((p) => `${p.providerId} (${p.logoUrl})`).join(', ') || 'NO EXACT MATCH'}`
      + (similar.length ? `  | similar: ${similar.map((p) => `${p.providerId} ${p.name}`).join(', ')}` : ''));
  }
};

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
