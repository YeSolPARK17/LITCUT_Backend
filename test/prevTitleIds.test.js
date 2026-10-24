const test = require('node:test');
const assert = require('node:assert/strict');
const { MAX_PREV_TITLE_IDS, parsePrevTitleIds } = require('../utils/prevTitleIds');

test('prevTitleIds: comma separated, trimmed, malformed entries ignored, never throws', () => {
  assert.deepEqual(parsePrevTitleIds('home.popular.1, explore.recordStory.2'), ['home.popular.1', 'explore.recordStory.2']);
  assert.deepEqual(parsePrevTitleIds(['home.popular.1', 'home.onAir.1,home.popular.1']), ['home.popular.1', 'home.onAir.1'], 'repeated parameter, duplicates once');
  assert.deepEqual(parsePrevTitleIds('home popular,<b>,,' + 'a'.repeat(65)), []);
  for (const value of [undefined, null, '', 7, { a: 1 }]) assert.deepEqual(parsePrevTitleIds(value), []);
  assert.equal(parsePrevTitleIds(Array.from({ length: 50 }, (_, i) => `t.${i}`).join(',')).length, MAX_PREV_TITLE_IDS);
});
