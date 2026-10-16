const assert = require('node:assert/strict');
const test = require('node:test');
const { toOttProviders, validateTmdbFallbackUrl, resolveOfficialWatchUrl } = require('../services/ottProviders');
const tmdbPath = require.resolve('../services/tmdbClient');
const cachePath = require.resolve('../services/memoryCache');
const fallback = 'https://www.themoviedb.org/movie/101/watch?locale=KR';
const provider = (id, logo = '/logo.png') => ({ provider_id: id, provider_name: `Provider ${id}`, logo_path: logo });

// Every fetch is synthetic. No app/controller/db module is imported or server started.
const withClient = async (t, providers, run) => {
  const oldFetch = global.fetch;
  const oldKey = process.env.TMDB_API_KEY;
  const oldTmdb = require.cache[tmdbPath];
  const oldCache = require.cache[cachePath];
  delete require.cache[tmdbPath];
  delete require.cache[cachePath];
  process.env.TMDB_API_KEY = 'synthetic-test-key';
  const calls = [];
  global.fetch = async (url, options) => {
    const path = new URL(url).pathname;
    calls.push({ path, options });
    let body;
    if (path.endsWith('/watch/providers')) {
      body = typeof providers === 'function' ? await providers(options) : providers;
      if (body?.syntheticHttpFailure) return { ok: false, status: 503, text: async () => 'synthetic unavailable' };
    } else if (path.endsWith('/credits')) body = { cast: [] };
    else if (/\/(videos|similar|release_dates|content_ratings)$/.test(path)) body = { results: [] };
    else if (/^\/3\/(movie|tv)\/101$/.test(path)) body = { id: 101, title: 'Synthetic Movie', name: 'Synthetic Drama', genres: [] };
    else throw new Error(`Unexpected synthetic request: ${path}`);
    return { ok: true, json: async () => body };
  };
  t.after(() => {
    global.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.TMDB_API_KEY; else process.env.TMDB_API_KEY = oldKey;
    if (oldTmdb) require.cache[tmdbPath] = oldTmdb; else delete require.cache[tmdbPath];
    if (oldCache) require.cache[cachePath] = oldCache; else delete require.cache[cachePath];
  });
  await run(require('../services/tmdbClient'), calls);
};

for (const contentType of ['MOVIE', 'DRAMA']) {
  test(`${contentType}: KR flatrate and legacy fields are preserved`, async (t) => {
    const data = { results: { KR: { link: fallback, flatrate: [provider(8), provider(9)], rent: [provider(8)], buy: [provider(10)] }, US: { flatrate: [provider(99)] } } };
    await withClient(t, data, async (client, calls) => {
      const result = await client.getContentPageDetailFromTmdb({ contentId: 101, contentType });
      assert.deepEqual(result.ottProviders, [8, 9].map((id) => ({ providerId: id, name: `Provider ${id}`, logoUrl: 'https://image.tmdb.org/t/p/w500/logo.png', availabilityType: 'flatrate', watchUrl: null, fallbackUrl: fallback })));
      assert.deepEqual(result.watchProviders, ['flatrate', 'flatrate', 'rent', 'buy'].map((type, i) => ({ providerId: [8,9,8,10][i], providerName: `Provider ${[8,9,8,10][i]}`, logoUrl: 'https://image.tmdb.org/t/p/w500/logo.png', type })));
      assert.equal(result.ottProvidersStatus, 'AVAILABLE');
      assert.equal(calls.length, 6);
      assert(calls.some(({path}) => path === `/3/${contentType === 'MOVIE' ? 'movie' : 'tv'}/101/watch/providers`));
      for (const key of ['content','casts','videos','similarContents','source']) assert(Object.hasOwn(result,key));
    });
  });
}

test('KR absent never uses US providers', async (t) => {
  await withClient(t, { results: { US: { flatrate: [provider(8)] } } }, async (client) => {
    const result = await client.getContentPageDetailFromTmdb({ contentId: 101, contentType: 'MOVIE' });
    assert.deepEqual(result.ottProviders, []);
    assert.deepEqual(result.watchProviders, []);
    assert.equal(result.ottProvidersStatus, 'EMPTY');
  });
});

test('deduplication keeps first occurrence and input order; legacy duplicates remain', async (t) => {
  await withClient(t, { results: { KR: { flatrate: [provider(9), provider(8), provider(9)] } } }, async (client) => {
    const result = await client.getContentPageDetailFromTmdb({ contentId: 101, contentType: 'DRAMA' });
    assert.deepEqual(result.ottProviders.map(p => p.providerId), [9, 8]);
    assert.deepEqual(result.watchProviders.map(p => p.providerId), [9, 8, 9]);
  });
});

test('missing logo and fallback have explicit null keys', () => {
  assert.deepEqual(toOttProviders({ results: { KR: { flatrate: [provider(8, null)] } } }), [{ providerId: 8, name: 'Provider 8', logoUrl: null, availabilityType: 'flatrate', watchUrl: null, fallbackUrl: null }]);
});

test('rent/buy alone do not create subscription icons', async (t) => {
  await withClient(t, { results: { KR: { rent: [provider(8)], buy: [provider(8)] } } }, async (client) => {
    const result = await client.getContentPageDetailFromTmdb({ contentId: 101, contentType: 'MOVIE' });
    assert.deepEqual(result.ottProviders, []);
    assert.equal(result.ottProvidersStatus, 'EMPTY');
    assert.equal(result.watchProviders.length, 2);
  });
});

const malicious = [
  'http://www.themoviedb.org/movie/101/watch',
  'javascript:alert(1)', 'https://evil.example/watch',
  'https://www.themoviedb.org.evil.example/watch',
  'https://evilthemoviedb.org/watch',
  'https://www.themoviedb.org@evil.example/watch',
  'https://evil.example@www.themoviedb.org/watch',
  'https://www.themoviedb.org:444/watch',
  '//www.themoviedb.org/watch', 'not-a-url',
  ' https://www.themoviedb.org/watch',
  'https://www.themoviedb.org/\nwatch',
  'https://www.themoviedb.org\\@evil.example/watch',
];
for (const url of malicious) {
  test(`reject unsafe fallback: ${JSON.stringify(url)}`, () => {
    assert.equal(validateTmdbFallbackUrl(url), null);
    const item = toOttProviders({ results: { KR: { link: url, flatrate: [provider(8)] } } })[0];
    assert.equal(item.fallbackUrl, null);
    assert.equal(item.watchUrl, null);
  });
}

test('allow exact HTTPS TMDB hosts, preserve URL, never synthesize direct links', () => {
  assert.equal(validateTmdbFallbackUrl(fallback), fallback);
  assert.equal(validateTmdbFallbackUrl('https://themoviedb.org/tv/101/watch'), 'https://themoviedb.org/tv/101/watch');
  assert.equal(resolveOfficialWatchUrl({providerId:8,contentId:101,contentType:'MOVIE'}),null);
});

for (const failure of ['network', 'http', 'malformed', 'timeout']) {
  test(`provider ${failure} failure is optional and not cached; next request recovers`, async (t) => {
    let attempts = 0;
    await withClient(t, async (options) => {
      attempts += 1;
      // Preserve the original retry policy: network errors exhaust three attempts.
      const failedAttempts = ['network', 'timeout'].includes(failure) ? 3 : 1;
      if (attempts <= failedAttempts) {
        assert(options.signal instanceof AbortSignal);
        if (failure === 'malformed') return {results:{KR:{flatrate:[null]}}};
        if (failure === 'http') return { syntheticHttpFailure: true };
        const error = new Error(failure);
        if (failure === 'timeout') error.name = 'TimeoutError';
        throw error;
      }
      return { results: { KR: { flatrate: [provider(8)], link: fallback } } };
    }, async (client, calls) => {
      const args = {contentId:101, contentType:'MOVIE'};
      const first = await client.getContentPageDetailFromTmdb(args);
      assert.equal(first.content.title,'Synthetic Movie');
      assert.equal(first.ottProvidersStatus,'ERROR');
      assert.deepEqual(first.ottProviders,[]);
      assert.deepEqual(first.watchProviders,[]);
      const second = await client.getContentPageDetailFromTmdb(args);
      assert.equal(second.ottProvidersStatus,'AVAILABLE');
      assert.equal(second.source,'TMDB');
      const third = await client.getContentPageDetailFromTmdb(args);
      assert.equal(third.source,'TMDB_CACHE');
      assert.equal(calls.length, ['network', 'timeout'].includes(failure) ? 14 : 12);
    });
  });
}

test('normal empty result is cached', async (t) => {
  await withClient(t, {results:{}}, async (client,calls) => {
    const args = {contentId:101,contentType:'DRAMA'};
    assert.equal((await client.getContentPageDetailFromTmdb(args)).ottProvidersStatus,'EMPTY');
    assert.equal((await client.getContentPageDetailFromTmdb(args)).source,'TMDB_CACHE');
    assert.equal(calls.length,6);
  });
});

test('legacy watchRegion override does not change new KR-only contract', async (t) => {
  await withClient(t, {results:{KR:{flatrate:[provider(8)]},US:{flatrate:[provider(99)]}}}, async (client) => {
    const result = await client.getContentPageDetailFromTmdb({contentId:101,contentType:'MOVIE',watchRegion:'US'});
    assert.deepEqual(result.ottProviders.map(p=>p.providerId),[8]);
    assert.deepEqual(result.watchProviders.map(p=>p.providerId),[99]);
  });
});

test('primary detail failure still rejects and is not cached', async (t) => {
  await withClient(t, {results:{}}, async (client) => {
    const mockFetch = global.fetch;
    global.fetch = async (url,options) => {
      if (new URL(url).pathname === '/3/movie/101') throw new Error('primary detail unavailable');
      return mockFetch(url,options);
    };
    await assert.rejects(client.getContentPageDetailFromTmdb({contentId:101,contentType:'MOVIE'}), /primary detail unavailable/);
    global.fetch = mockFetch;
    assert.equal((await client.getContentPageDetailFromTmdb({contentId:101,contentType:'MOVIE'})).source,'TMDB');
  });
});
