const assert = require('node:assert/strict');
const test = require('node:test');
const { extractAgeRating } = require('../services/ageRating');

const movie = (...countries) => ({ results: countries.map(([iso, certs]) => ({ iso_3166_1: iso, release_dates: certs.map((certification) => ({ certification })) })) });
const tv = (...countries) => ({ results: countries.map(([iso, rating]) => ({ iso_3166_1: iso, rating })) });

test('KR is preferred over US', () => {
  assert.deepEqual(extractAgeRating({ contentType: 'MOVIE', data: movie(['US', ['R']], ['KR', ['15']]) }), { code: '15', source: 'KR', raw: '15' });
  assert.deepEqual(extractAgeRating({ contentType: 'DRAMA', data: tv(['US', 'TV-MA'], ['KR', '19']) }), { code: '19', source: 'KR', raw: '19' });
});

test('movie uses the first non-empty certification among several KR entries', () => {
  assert.deepEqual(extractAgeRating({ contentType: 'MOVIE', data: movie(['KR', ['', ' ', '18', '15']]) }), { code: '19', source: 'KR', raw: '18' });
});

test('empty KR certification falls back to US', () => {
  assert.deepEqual(extractAgeRating({ contentType: 'MOVIE', data: movie(['KR', ['']], ['US', ['', 'PG-13']]) }), { code: '12', source: 'US', raw: 'PG-13' });
  assert.deepEqual(extractAgeRating({ contentType: 'DRAMA', data: tv(['KR', ''], ['US', 'TV-14']) }), { code: '15', source: 'US', raw: 'TV-14' });
});

test('no KR/US certification is null', () => {
  assert.equal(extractAgeRating({ contentType: 'MOVIE', data: movie(['JP', ['G']]) }), null);
  assert.equal(extractAgeRating({ contentType: 'DRAMA', data: tv(['KR', ''], ['US', null]) }), null);
  assert.equal(extractAgeRating({ contentType: 'MOVIE', data: { results: [] } }), null);
  assert.equal(extractAgeRating({ contentType: 'MOVIE', data: null }), null);
});

test('mapping table covers KR and US values', () => {
  const krMovie = { All: 'ALL', ALL: 'ALL', '12': '12', '15': '15', '18': '19', '19': '19', 'Restricted Screening': '19' };
  for (const [raw, code] of Object.entries(krMovie)) {
    assert.equal(extractAgeRating({ contentType: 'MOVIE', data: movie(['KR', [raw]]) }).code, code, raw);
  }
  const us = { G: 'ALL', PG: '12', 'PG-13': '12', R: '19', 'NC-17': '19', 'TV-Y': 'ALL', 'TV-Y7': 'ALL', 'TV-G': 'ALL', 'TV-PG': '12', 'TV-14': '15', 'TV-MA': '19' };
  for (const [raw, code] of Object.entries(us)) {
    assert.equal(extractAgeRating({ contentType: 'DRAMA', data: tv(['US', raw]) }).code, code, raw);
  }
});

test('unknown certification keeps raw and maps to UNKNOWN', () => {
  assert.deepEqual(extractAgeRating({ contentType: 'MOVIE', data: movie(['US', ['NR']]) }), { code: 'UNKNOWN', source: 'US', raw: 'NR' });
  assert.deepEqual(extractAgeRating({ contentType: 'DRAMA', data: tv(['KR', 'Exempt']) }), { code: 'UNKNOWN', source: 'KR', raw: 'Exempt' });
});
