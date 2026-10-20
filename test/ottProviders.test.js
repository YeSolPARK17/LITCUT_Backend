const assert = require('node:assert/strict');
const test = require('node:test');
const { toOttProviders, validateTmdbFallbackUrl, loadProviderLinks, resolveLinkUrl } = require('../services/ottProviders');
const { withTmdbDetail } = require('./helpers/tmdbDetailFixture');
const providerLinksConfig = require('../config/ottProviderLinks.json');

const fallback = 'https://www.themoviedb.org/movie/101/watch?locale=KR';
const provider = (id, logo = '/logo.png') => ({ provider_id: id, provider_name: `Provider ${id}`, logo_path: logo });
const links = loadProviderLinks({
  providers: [
    { providerId: 8, name: 'Netflix', homeUrl: 'https://www.netflix.com/kr/', searchUrlTemplate: 'https://www.netflix.com/search?q={title}' },
    { providerId: 9, name: 'Home only', homeUrl: 'https://home.example/', searchUrlTemplate: null, logoUrl: 'https://img.example/9.png' },
  ],
});

test('link priority: title search URL, then OTT home, then TMDB/JustWatch link, then null', () => {
  const data = { results: { KR: { link: fallback, flatrate: [provider(8), provider(9, null), provider(10)] } } };
  const items = toOttProviders(data, { title: '오징어 게임', links });
  assert.deepEqual(items.map((p) => p.linkUrl), [
    'https://www.netflix.com/search?q=%EC%98%A4%EC%A7%95%EC%96%B4%20%EA%B2%8C%EC%9E%84',
    'https://home.example/',
    fallback,
  ]);
  for (const item of items) assert.equal(item.watchUrl, item.linkUrl);
  assert.equal(items[1].logoUrl, 'https://img.example/9.png', 'mapping logo is used when TMDB has none');
  assert.equal(toOttProviders({ results: { KR: { flatrate: [provider(10)] } } }, { title: 'x', links })[0].linkUrl, null);
});

test('missing title skips the search URL and uses home', () => {
  assert.equal(resolveLinkUrl({ link: links.get(8), title: '  ', fallbackUrl: fallback }), 'https://www.netflix.com/kr/');
});

test('item shape keeps legacy fields and adds type/linkUrl', () => {
  assert.deepEqual(toOttProviders({ results: { KR: { flatrate: [provider(77, null)] } } }, { title: 'x', links }), [{
    providerId: 77, name: 'Provider 77', logoUrl: null, availabilityType: 'flatrate', type: 'flatrate', linkUrl: null, watchUrl: null, fallbackUrl: null,
  }]);
});

test('flatrate only; rent/buy are not mixed in; duplicates keep the first occurrence', () => {
  const items = toOttProviders({ results: { KR: { flatrate: [provider(9), provider(8), provider(9)], rent: [provider(5)], buy: [provider(6)] } } }, { links });
  assert.deepEqual(items.map((p) => p.providerId), [9, 8]);
  assert.deepEqual(toOttProviders({ results: { KR: { rent: [provider(8)], buy: [provider(8)] } } }, { links }), []);
});

test('loadProviderLinks skips unconfirmed ids and unsafe entries', () => {
  const loaded = loadProviderLinks({
    providers: [
      { providerId: null, name: 'Unconfirmed', homeUrl: 'https://ok.example/' },
      { providerId: 1, homeUrl: 'http://insecure.example/' },
      { providerId: 2, homeUrl: 'https://ok.example/', searchUrlTemplate: 'https://ok.example/search' },
      { providerId: 3, homeUrl: 'https://ok.example/', searchUrlTemplate: 'https://ok.example/{title}/{title}' },
      { providerId: 4, homeUrl: 'https://user:pw@ok.example/' },
      { providerId: -5, homeUrl: 'https://ok.example/' },
      { providerId: 6, homeUrl: 'https://ok.example/', searchUrlTemplate: 'https://ok.example/search?q={title}' },
    ],
  });
  assert.deepEqual([...loaded.keys()], [6]);
});

test('every entry in config/ottProviderLinks.json is valid once it has a providerId', () => {
  const providers = providerLinksConfig.providers.map((entry, index) => ({ ...entry, providerId: entry.providerId ?? 100000 + index }));
  assert.equal(loadProviderLinks({ providers }).size, providers.length);
  const ids = providerLinksConfig.providers.map((entry) => entry.providerId).filter((id) => id !== null);
  assert.equal(new Set(ids).size, ids.length, 'providerId must be unique');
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
    const [item] = toOttProviders({ results: { KR: { link: url, flatrate: [provider(77)] } } }, { links });
    assert.equal(item.fallbackUrl, null);
    assert.equal(item.linkUrl, null);
  });
}

test('allow exact HTTPS TMDB hosts and preserve the URL', () => {
  assert.equal(validateTmdbFallbackUrl(fallback), fallback);
  assert.equal(validateTmdbFallbackUrl('https://themoviedb.org/tv/101/watch'), 'https://themoviedb.org/tv/101/watch');
});

for (const contentType of ['MOVIE', 'DRAMA']) {
  test(`${contentType}: detail returns KR flatrate ottProviders and legacy watchProviders`, async (t) => {
    const watch = { results: { KR: { link: fallback, flatrate: [provider(8), provider(9)], rent: [provider(8)], buy: [provider(10)] }, US: { flatrate: [provider(99)] } } };
    await withTmdbDetail(t, { parts: { 'watch/providers': watch } }, async (client, calls) => {
      const result = await client.getContentPageDetailFromTmdb({ contentId: 101, contentType });
      assert.equal(calls.length, 1);
      assert.deepEqual(result.ottProviders.map((p) => [p.providerId, p.type, p.availabilityType]), [[8, 'flatrate', 'flatrate'], [9, 'flatrate', 'flatrate']]);
      for (const item of result.ottProviders) {
        assert.equal(item.fallbackUrl, fallback);
        assert.equal(item.watchUrl, item.linkUrl);
      }
      assert.deepEqual(result.watchProviders.map((p) => [p.providerId, p.type]), [[8, 'flatrate'], [9, 'flatrate'], [8, 'rent'], [10, 'buy']]);
      assert.equal(result.ottProvidersStatus, 'AVAILABLE');
    });
  });
}

test('KR absent never uses US providers', async (t) => {
  await withTmdbDetail(t, { parts: { 'watch/providers': { results: { US: { flatrate: [provider(8)] } } } } }, async (client) => {
    const result = await client.getContentPageDetailFromTmdb({ contentId: 101, contentType: 'MOVIE' });
    assert.deepEqual(result.ottProviders, []);
    assert.deepEqual(result.watchProviders, []);
    assert.equal(result.ottProvidersStatus, 'EMPTY');
  });
});

test('rent/buy alone do not create subscription icons', async (t) => {
  await withTmdbDetail(t, { parts: { 'watch/providers': { results: { KR: { rent: [provider(8)], buy: [provider(8)] } } } } }, async (client) => {
    const result = await client.getContentPageDetailFromTmdb({ contentId: 101, contentType: 'MOVIE' });
    assert.deepEqual(result.ottProviders, []);
    assert.equal(result.ottProvidersStatus, 'EMPTY');
    assert.equal(result.watchProviders.length, 2);
  });
});

test('missing watch/providers part is ERROR without failing the detail', async (t) => {
  await withTmdbDetail(t, { parts: { 'watch/providers': undefined } }, async (client) => {
    const result = await client.getContentPageDetailFromTmdb({ contentId: 101, contentType: 'DRAMA' });
    assert.equal(result.ottProvidersStatus, 'ERROR');
    assert.deepEqual(result.ottProviders, []);
    assert.equal(result.content.title, 'Synthetic Drama');
  });
});

test('legacy watchRegion override does not change the KR-only ottProviders contract', async (t) => {
  await withTmdbDetail(t, { parts: { 'watch/providers': { results: { KR: { flatrate: [provider(8)] }, US: { flatrate: [provider(99)] } } } } }, async (client) => {
    const result = await client.getContentPageDetailFromTmdb({ contentId: 101, contentType: 'MOVIE', watchRegion: 'US' });
    assert.deepEqual(result.ottProviders.map((p) => p.providerId), [8]);
    assert.deepEqual(result.watchProviders.map((p) => p.providerId), [99]);
  });
});

test('Netflix with Ads (1796) is merged into Netflix (8) when both are listed, using the real config', () => {
  const both = toOttProviders({ results: { KR: { flatrate: [provider(1796), provider(8), provider(1883)] } } }, { title: '사랑의 불시착' });
  assert.deepEqual(both.map((p) => p.providerId), [8, 1883]);

  const adsOnly = toOttProviders({ results: { KR: { flatrate: [provider(1796)] } } }, { title: 'x' });
  assert.deepEqual(adsOnly.map((p) => p.providerId), [1796], 'kept when Netflix itself is not listed');
});

test('real config: Netflix (8, 1796) opens the home URL because the Android app ignores the search query', () => {
  const items = toOttProviders({ results: { KR: { flatrate: [provider(8)] } } }, { title: '사랑의 불시착' });
  assert.equal(items[0].linkUrl, 'https://www.netflix.com/kr/');
  assert.equal(items[0].watchUrl, 'https://www.netflix.com/kr/');
  assert.equal(toOttProviders({ results: { KR: { flatrate: [provider(1796)] } } }, { title: '사랑의 불시착' })[0].linkUrl, 'https://www.netflix.com/kr/');
});

test('merge only affects ottProviders; legacy watchProviders keeps both entries', async (t) => {
  await withTmdbDetail(t, { parts: { 'watch/providers': { results: { KR: { flatrate: [provider(8), provider(1796)] } } } } }, async (client) => {
    const result = await client.getContentPageDetailFromTmdb({ contentId: 101, contentType: 'DRAMA' });
    assert.deepEqual(result.ottProviders.map((p) => p.providerId), [8]);
    assert.deepEqual(result.watchProviders.map((p) => p.providerId), [8, 1796]);
  });
});

test('loadProviderLinks rejects an invalid mergeIntoProviderId', () => {
  const loaded = loadProviderLinks({
    providers: [
      { providerId: 1, homeUrl: 'https://ok.example/', mergeIntoProviderId: 1 },
      { providerId: 2, homeUrl: 'https://ok.example/', mergeIntoProviderId: 'x' },
      { providerId: 3, homeUrl: 'https://ok.example/', mergeIntoProviderId: 9 },
    ],
  });
  assert.deepEqual([...loaded.keys()], [3]);
  assert.equal(loaded.get(3).mergeIntoProviderId, 9);
});
