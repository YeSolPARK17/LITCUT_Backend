// Review text sentiment (services/reviewSentiment.js): classifier, storage, scheduling, record API
// hooks and the seed rules. OpenAI and the DB are fakes; no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  createSentimentClassifier, createReviewSentimentService, prepareText, textHash, readConfig, INSTRUCTIONS,
} = require('../services/reviewSentiment');
const {
  classifyRecord, contentImpression, isSeedEligible, buildSeedPolicy, effectiveLabel, RECORD_KIND, IMPRESSION, SECTION,
} = require('../services/seedEligibility');
const { createExploreRepository } = require('../repositories/exploreRepository');

const ON = { REVIEW_SENTIMENT_ANALYZE_ENABLED: 'true', OPENAI_API_KEY: 'sk-test-key', OPENAI_TEXT_MODEL: 'gpt-5.4-mini' };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 10; i += 1) await tick(); };

// ── text preparation ──
test('prepareText: 2 characters or fewer -> null (no call); e-mail and phone masked; long text capped', () => {
  for (const text of ['', '  ', '굿', '최고', ' 좋아 ', null, undefined, 3]) assert.equal(prepareText(text), null, String(text));
  assert.equal(prepareText('좋아요'), '좋아요');
  const masked = prepareText('재밌었다 a.b@example.com 010-1234-5678 로 연락');
  assert.doesNotMatch(masked, /example\.com|1234-5678/);
  assert.match(masked, /\[EMAIL\]/);
  assert.equal(Array.from(prepareText('가'.repeat(5000))).length, 2000);
});

test('textHash: SHA-256 hex of the stored text, NULL as "" (same as MySQL SHA2(COALESCE(text, ""), 256))', () => {
  assert.equal(textHash('좋았다'), crypto.createHash('sha256').update('좋았다', 'utf8').digest('hex'));
  assert.equal(textHash(null), textHash(''));
  assert.match(textHash('x'), /^[0-9a-f]{64}$/);
});

test('flags: both default false; min confidence default 0.7; model = the chatbot model', () => {
  const config = readConfig({});
  assert.equal(config.analyzeEnabled, false);
  assert.equal(config.useInReco, false);
  assert.equal(config.minConfidence, 0.7);
  assert.equal(readConfig({ REVIEW_SENTIMENT_ANALYZE_ENABLED: '1' }).analyzeEnabled, false, 'only "true" turns it on');
  assert.equal(readConfig({ REVIEW_SENTIMENT_MIN_CONFIDENCE: '0.8' }).minConfidence, 0.8);
  assert.equal(readConfig({ REVIEW_SENTIMENT_MIN_CONFIDENCE: '7' }).minConfidence, 0.7);
  assert.equal(readConfig({ OPENAI_TEXT_MODEL: 'gpt-5.4-mini' }).model, 'gpt-5.4-mini');
});

// ── classifier ──
const fakeOpenAI = (replies) => {
  const requests = [];
  const options = [];
  const factory = (opts) => {
    options.push(opts);
    return {
      responses: {
        async create(body) {
          requests.push(body);
          const reply = replies.shift();
          if (reply instanceof Error) throw reply;
          return reply;
        },
      },
    };
  };
  return { factory, requests, options };
};
const ok = (label, confidence) => ({ status: 'completed', output_text: JSON.stringify({ label, confidence }) });

test('classifier: sends only the text, structured output, store false, chatbot model, timeout, no SDK retries', async () => {
  const openai = fakeOpenAI([ok('POS', 0.93)]);
  const classifier = createSentimentClassifier({ env: { ...ON, REVIEW_SENTIMENT_TIMEOUT_MS: '8000' }, clientFactory: openai.factory });
  assert.deepEqual(await classifier.classify('연기가 미쳤다 인생작'), { label: 'POS', confidence: 0.93, model: 'gpt-5.4-mini' });
  const [body] = openai.requests;
  assert.deepEqual(JSON.parse(body.input), { review: '연기가 미쳤다 인생작' }, 'only the text: no user, nickname or content');
  assert.equal(body.model, 'gpt-5.4-mini');
  assert.equal(body.store, false);
  assert.equal(body.text.format.type, 'json_schema');
  assert.equal(body.text.format.strict, true);
  assert.deepEqual(body.text.format.schema.properties.label.enum, ['POS', 'NEG', 'MIXED', 'NONE']);
  assert.equal(body.instructions, INSTRUCTIONS);
  assert.match(INSTRUCTIONS, /plot description is not/i);
  assert.match(INSTRUCTIONS, /negation/i);
  assert.match(INSTRUCTIONS, /sarcasm/i);
  assert.equal(openai.options[0].timeout, 8000);
  assert.equal(openai.options[0].maxRetries, 0);
});

test('classifier: one retry for 429/5xx/timeout/invalid output, none for other 4xx', async () => {
  let openai = fakeOpenAI([Object.assign(new Error('x'), { status: 500 }), ok('NEG', 0.8)]);
  assert.equal((await createSentimentClassifier({ env: ON, clientFactory: openai.factory }).classify('지루했다')).label, 'NEG');
  assert.equal(openai.requests.length, 2);

  openai = fakeOpenAI([Object.assign(new Error('timeout'), { name: 'APIConnectionTimeoutError' }), Object.assign(new Error('x'), { status: 429 }), ok('POS', 1)]);
  await assert.rejects(createSentimentClassifier({ env: ON, clientFactory: openai.factory }).classify('좋다좋아'), { code: 'REVIEW_SENTIMENT_PROVIDER_ERROR' });
  assert.equal(openai.requests.length, 2, 'only one retry');

  openai = fakeOpenAI([Object.assign(new Error('bad key'), { status: 401 }), ok('POS', 1)]);
  await assert.rejects(createSentimentClassifier({ env: ON, clientFactory: openai.factory }).classify('좋다좋아'), { status: 401 });
  assert.equal(openai.requests.length, 1);

  openai = fakeOpenAI([{ status: 'completed', output_text: '{"label":"GOOD","confidence":2}' }, { status: 'incomplete', output_text: '' }]);
  await assert.rejects(createSentimentClassifier({ env: ON, clientFactory: openai.factory }).classify('좋다좋아'), { code: 'REVIEW_SENTIMENT_INCOMPLETE' });
  assert.equal(openai.requests.length, 2);

  await assert.rejects(createSentimentClassifier({ env: { REVIEW_SENTIMENT_ANALYZE_ENABLED: 'true' }, clientFactory: openai.factory }).classify('좋다좋아'),
    { code: 'REVIEW_SENTIMENT_NOT_CONFIGURED' });
});

test('classifier errors carry no provider message or text', async () => {
  const openai = fakeOpenAI([Object.assign(new Error('secret prompt 좋다좋아'), { status: 400, code: 'bad request with spaces' })]);
  const error = await createSentimentClassifier({ env: ON, clientFactory: openai.factory }).classify('좋다좋아').catch((e) => e);
  assert.equal(error.message, 'REVIEW_SENTIMENT_PROVIDER_ERROR');
  assert.equal(error.providerCode, null);
  assert.doesNotMatch(JSON.stringify(error), /좋다좋아|secret/);
});

// ── storage / analyzeRecord ──
// records: 'TYPE:id' -> { userId, text, deleted }; sentiments: 'TYPE:id' -> row.
const fakeDb = ({ records = {}, sentiments = {}, missingTable = false, onRead = null } = {}) => {
  const calls = [];
  const db = {
    async execute(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('review_text_sentiment') && missingTable) throw Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
      if (sql.startsWith('SELECT text_hash')) {
        const row = sentiments[`${params[0]}:${params[1]}`];
        return [row ? [{ text_hash: row.text_hash }] : []];
      }
      if (sql.includes('INSERT INTO review_text_sentiment')) {
        const [type, id, userId, hash, label, confidence, model] = params;
        sentiments[`${type}:${id}`] = { user_id: userId, text_hash: hash, label, confidence, model };
        return [{ affectedRows: 1 }];
      }
      const type = sql.includes('overall_review') ? 'OVERALL' : sql.includes('episode_record') ? 'EPISODE' : 'SCENE';
      const key = `${type}:${params[0]}`;
      onRead?.(key);
      const record = records[key];
      return [record && !record.deleted && String(record.userId) === String(params[1]) ? [{ text: record.text }] : []];
    },
  };
  return { db, calls, sentiments, records };
};
const fakeClassifier = (result = { label: 'POS', confidence: 0.9, model: 'gpt-5.4-mini' }) => {
  const texts = [];
  return {
    texts,
    configured: () => true,
    async classify(text) {
      texts.push(text);
      if (result instanceof Error) throw result;
      if (typeof result === 'function') return result(text);
      return result;
    },
  };
};

test('analyzeRecord: stores label/confidence/model/hash; the same text is never sent again; a changed text is', async () => {
  const world = fakeDb({ records: { 'EPISODE:5': { userId: 7, text: '긴장감 최고였다' } } });
  const classifier = fakeClassifier();
  const service = createReviewSentimentService({ db: world.db, classifier, env: ON, warn: () => {} });

  assert.deepEqual(await service.analyzeRecord({ recordType: 'EPISODE', recordId: 5, userId: 7 }), { outcome: 'ANALYZED', label: 'POS' });
  assert.deepEqual(world.sentiments['EPISODE:5'], { user_id: '7', text_hash: textHash('긴장감 최고였다'), label: 'POS', confidence: 0.9, model: 'gpt-5.4-mini' });
  assert.equal((await service.analyzeRecord({ recordType: 'EPISODE', recordId: 5, userId: 7 })).outcome, 'SKIPPED_UNCHANGED');
  assert.equal(classifier.texts.length, 1, 'unchanged text: no second call');

  world.records['EPISODE:5'].text = '뒤로 갈수록 지루했다';
  assert.equal((await service.analyzeRecord({ recordType: 'EPISODE', recordId: 5, userId: 7 })).outcome, 'ANALYZED');
  assert.equal(classifier.texts.length, 2);
  assert.equal(world.sentiments['EPISODE:5'].text_hash, textHash('뒤로 갈수록 지루했다'));
});

test('analyzeRecord: short text -> NONE without a call; deleted or foreign record -> nothing; text changed during the call -> not stored', async () => {
  const world = fakeDb({ records: { 'OVERALL:1': { userId: 7, text: '굿' }, 'EPISODE:2': { userId: 7, text: '좋은 회차', deleted: true }, 'OVERALL:3': { userId: 8, text: '남의 기록입니다' } } });
  const classifier = fakeClassifier();
  const service = createReviewSentimentService({ db: world.db, classifier, env: ON, warn: () => {} });
  assert.deepEqual(await service.analyzeRecord({ recordType: 'OVERALL', recordId: 1, userId: 7 }), { outcome: 'SHORT', label: 'NONE' });
  assert.equal(world.sentiments['OVERALL:1'].label, 'NONE');
  assert.equal(world.sentiments['OVERALL:1'].confidence, null);
  assert.equal(world.sentiments['OVERALL:1'].model, 'rule:short-text');
  assert.equal((await service.analyzeRecord({ recordType: 'EPISODE', recordId: 2, userId: 7 })).outcome, 'SKIPPED_DELETED');
  await assert.rejects(service.analyzeRecord({ recordType: 'SCENE', recordId: 2, userId: 7 }), { code: 'REVIEW_SENTIMENT_INVALID_RECORD_TYPE' });
  assert.equal(service.scheduleAnalysis({ recordType: 'SCENE', recordId: 2, userId: 7 }), false, 'scene one-line reviews are never sent');
  assert.equal((await service.analyzeRecord({ recordType: 'OVERALL', recordId: 3, userId: 7 })).outcome, 'SKIPPED_DELETED');
  assert.equal(classifier.texts.length, 0);

  const racing = fakeDb({ records: { 'EPISODE:9': { userId: 7, text: '처음 쓴 감상' } } });
  const slow = fakeClassifier(() => { racing.records['EPISODE:9'].text = '고쳐 쓴 감상'; return { label: 'POS', confidence: 1, model: 'm' }; });
  const result = await createReviewSentimentService({ db: racing.db, classifier: slow, env: ON }).analyzeRecord({ recordType: 'EPISODE', recordId: 9, userId: 7 });
  assert.equal(result.outcome, 'SKIPPED_CHANGED');
  assert.equal(racing.sentiments['EPISODE:9'], undefined);
});

// ── scheduling ──
test('scheduleAnalysis: flag off -> nothing at all (no DB, no OpenAI)', async () => {
  const world = fakeDb({ records: { 'EPISODE:5': { userId: 7, text: '재밌었다' } } });
  const classifier = fakeClassifier();
  for (const env of [{}, { ...ON, REVIEW_SENTIMENT_ANALYZE_ENABLED: 'false' }]) {
    const service = createReviewSentimentService({ db: world.db, classifier, env });
    assert.equal(service.scheduleAnalysis({ recordType: 'EPISODE', recordId: 5, userId: 7 }), false);
  }
  await settle();
  assert.equal(world.calls.length, 0);
  assert.equal(classifier.texts.length, 0);
});

test('scheduleAnalysis: returns at once; failures are logged as codes only (no text); missing table logged once', async () => {
  const world = fakeDb({ records: { 'EPISODE:5': { userId: 7, text: '비밀스러운 감상평 본문' } } });
  const warnings = [];
  const failing = fakeClassifier(Object.assign(new Error('provider said 비밀스러운'), { code: 'REVIEW_SENTIMENT_PROVIDER_ERROR', status: 503 }));
  const service = createReviewSentimentService({ db: world.db, classifier: failing, env: ON, warn: (event, details) => warnings.push([event, details]) });
  assert.equal(service.scheduleAnalysis({ recordType: 'EPISODE', recordId: 5, userId: 7 }), true);
  assert.equal(world.calls.length, 0, 'nothing runs before the caller returns');
  await settle();
  assert.deepEqual(warnings, [['review_sentiment_failed', { code: 'REVIEW_SENTIMENT_PROVIDER_ERROR', status: 503, errorClass: null, recordType: 'EPISODE' }]]);
  assert.doesNotMatch(JSON.stringify(warnings), /비밀/);
  assert.equal(world.sentiments['EPISODE:5'], undefined, 'failure = no result = the behavior before the feature');

  const missing = fakeDb({ records: { 'EPISODE:5': { userId: 7, text: '재밌었다' } }, missingTable: true });
  const missingWarnings = [];
  const noTable = createReviewSentimentService({ db: missing.db, classifier: fakeClassifier(), env: ON, warn: (event) => missingWarnings.push(event) });
  noTable.scheduleAnalysis({ recordType: 'EPISODE', recordId: 5, userId: 7 });
  noTable.scheduleAnalysis({ recordType: 'EPISODE', recordId: 5, userId: 7 });
  await settle();
  assert.deepEqual(missingWarnings, ['review_sentiment_table_missing']);
});

test('scheduleAnalysis: key or model missing -> one warning, no work; never throws', async () => {
  const warnings = [];
  const service = createReviewSentimentService({
    db: fakeDb().db, classifier: createSentimentClassifier({ env: { REVIEW_SENTIMENT_ANALYZE_ENABLED: 'true' } }),
    env: { REVIEW_SENTIMENT_ANALYZE_ENABLED: 'true' }, warn: (event) => warnings.push(event),
  });
  assert.equal(service.scheduleAnalysis({ recordType: 'EPISODE', recordId: 1, userId: 7 }), false);
  assert.equal(service.scheduleAnalysis({ recordType: 'EPISODE', recordId: 2, userId: 7 }), false);
  assert.deepEqual(warnings, ['review_sentiment_not_configured']);
  const broken = createReviewSentimentService({ db: fakeDb().db, classifier: { configured() { throw new Error('boom'); } }, env: ON, warn: () => {} });
  assert.equal(broken.scheduleAnalysis({ recordType: 'EPISODE', recordId: 1, userId: 7 }), false);
});

// ── record API hooks ──
const controllerPath = require.resolve('../controllers/recordController');
const dbPath = require.resolve('../config/db');
const sentimentPath = require.resolve('../services/reviewSentiment');

const loadController = (scheduleAnalysis) => {
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('FOR UPDATE')) return [[{ review_text: '기존', emotion_count: 1 }]];
      if (sql.includes('FROM emotion')) return [params.map((id) => ({ emotion_id: id }))];
      return [{ insertId: 10, affectedRows: 1 }];
    },
    query: async () => [{ affectedRows: 1 }],
    commit: async () => {}, rollback: async () => {}, release: () => {},
  };
  const realSentiment = require.cache[sentimentPath];
  delete require.cache[controllerPath];
  const realDb = require.cache[dbPath];
  require.cache[dbPath] = { exports: { getConnection: async () => connection, execute: connection.execute, query: async () => [[]] } };
  require.cache[sentimentPath] = { exports: { ...require('../services/reviewSentiment'), scheduleAnalysis } };
  const controller = require('../controllers/recordController');
  delete require.cache[controllerPath];
  if (realDb) require.cache[dbPath] = realDb; else delete require.cache[dbPath];
  require.cache[sentimentPath] = realSentiment;
  return controller;
};
const response = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

test('record API: saves with text schedule an analysis after the save; emotion-only, text-less and scene saves do not', async () => {
  const scheduled = [];
  const controller = loadController((job) => { scheduled.push(job); return true; });
  const cases = [
    ['createOverallReview', { params: { contentId: '1' }, body: { reviewText: '정말 좋았다', emotionIds: [1] } }, 201, { recordType: 'OVERALL', recordId: 10, userId: '7' }],
    ['createOverallReview', { params: { contentId: '1' }, body: { emotionIds: [1] } }, 201, null],
    ['updateOverallReview', { params: { overallReviewId: '3' }, body: { reviewText: '다시 보니 별로' } }, 200, { recordType: 'OVERALL', recordId: 3, userId: '7' }],
    ['updateOverallReview', { params: { overallReviewId: '3' }, body: { emotionIds: [2] } }, 200, null],
    ['createEpisodeRecord', { params: { contentId: '1' }, body: { episodeNumber: 2, reviewText: '긴장감 대박' } }, 201, { recordType: 'EPISODE', recordId: 10, userId: '7' }],
    ['createEpisodeRecord', { params: { contentId: '1' }, body: { episodeNumber: 2, emotionIds: [5] } }, 201, null],
    ['updateEpisodeRecord', { params: { episodeRecordId: '4' }, body: { reviewText: '' } }, 200, { recordType: 'EPISODE', recordId: 4, userId: '7' }],
    ['updateEpisodeRecord', { params: { episodeRecordId: '4' }, body: { episodeNumber: 3 } }, 200, null],
    ['createSceneRecord', { params: { contentId: '1' }, body: { sceneTitle: '옥상', sceneTime: 60, oneLineReview: '여운이 길다' } }, 201, null],
    ['createSceneRecord', { params: { contentId: '1' }, body: { sceneTitle: '옥상', sceneTime: 60 } }, 201, null],
    ['updateSceneRecord', { params: { sceneRecordId: '6' }, body: { oneLineReview: '다시 봐도 좋음' } }, 200, null],
    ['updateSceneRecord', { params: { sceneRecordId: '6' }, body: { displayOrder: 1 } }, 200, null],
  ];
  for (const [fn, req, status, expected] of cases) {
    scheduled.length = 0;
    const res = response();
    await controller[fn]({ user: { id: '7' }, ...req }, res);
    assert.equal(res.statusCode, status, `${fn} ${JSON.stringify(req.body)}`);
    assert.deepEqual(scheduled, expected ? [expected] : [], `${fn} ${JSON.stringify(req.body)}`);
  }
});

test('record API: an analysis that hangs or fails never delays or changes the response', async () => {
  const world = fakeDb({ records: { 'EPISODE:10': { userId: 7, text: '긴장감 대박' } } });
  const hanging = { configured: () => true, classify: () => new Promise(() => {}) };
  const failing = fakeClassifier(Object.assign(new Error('down'), { code: 'REVIEW_SENTIMENT_PROVIDER_ERROR', status: 500 }));
  for (const classifier of [hanging, failing]) {
    const service = createReviewSentimentService({ db: world.db, classifier, env: ON, warn: () => {} });
    const controller = loadController(service.scheduleAnalysis);
    const res = response();
    const started = Date.now();
    await controller.createEpisodeRecord({ user: { id: '7' }, params: { contentId: '1' }, body: { episodeNumber: 2, reviewText: '긴장감 대박' } }, res);
    assert.equal(res.statusCode, 201);
    assert.deepEqual(res.body, { success: true, episodeRecordId: 10 });
    assert.ok(Date.now() - started < 1000);
    await settle();
  }
});

test('record API: a throwing scheduler would still not break the save (scheduleAnalysis never throws by contract)', async () => {
  const service = createReviewSentimentService({ db: fakeDb().db, classifier: { configured() { throw new Error('x'); } }, env: ON, warn: () => {} });
  const controller = loadController(service.scheduleAnalysis);
  const res = response();
  await controller.createOverallReview({ user: { id: '7' }, params: { contentId: '1' }, body: { reviewText: '좋았다요' } }, res);
  assert.equal(res.statusCode, 201);
});

// ── seed rules ──
let nextId = 1000;
const episode = (episodeNumber, emotionIds, textLabel = undefined) => ({
  id: nextId++, emotionIds, episodeNumber, createdAt: `2026-11-${String(episodeNumber).padStart(2, '0')}T00:00:00Z`, ...(textLabel ? { textLabel } : {}),
});
const overall = (emotionIds, textLabel = undefined, recordedAt = '2026-11-25T00:00:00Z') => ({
  id: nextId++, emotionIds, recordedAt, createdAt: recordedAt, ...(textLabel ? { textLabel } : {}),
});

test('classifyRecord: icons first; the text label counts only without an icon', () => {
  assert.equal(classifyRecord([], 'POS'), RECORD_KIND.POS);
  assert.equal(classifyRecord([], 'NEG'), RECORD_KIND.NEG);
  assert.equal(classifyRecord([], 'MIXED'), RECORD_KIND.MIXED);
  assert.equal(classifyRecord([], 'NONE'), RECORD_KIND.NONE);
  assert.equal(classifyRecord([], null), RECORD_KIND.NONE);
  assert.equal(classifyRecord([1], 'NEG'), RECORD_KIND.POS, 'icon POS wins over text NEG');
  assert.equal(classifyRecord([3], 'POS'), RECORD_KIND.NEG, 'icon NEG wins over text POS');
  assert.equal(classifyRecord([5], 'NEG'), RECORD_KIND.INTENSE, 'an intense icon is still INTENSE');
  assert.equal(classifyRecord([99], 'POS'), RECORD_KIND.POS, 'an unknown icon counts as none');
});

test('effectiveLabel: below the threshold or without confidence -> NONE', () => {
  assert.equal(effectiveLabel('POS', 0.9, 0.7), 'POS');
  assert.equal(effectiveLabel('POS', '0.700', 0.7), 'POS');
  assert.equal(effectiveLabel('NEG', 0.69, 0.7), 'NONE');
  assert.equal(effectiveLabel('POS', null, 0.7), 'NONE');
  assert.equal(effectiveLabel('NONE', 1, 0.7), 'NONE');
  assert.equal(effectiveLabel('WHAT', 1, 0.7), 'NONE');
});

test('content impression: text-only POS -> anchor for record sections; text-only NEG -> excluded', () => {
  const pos = contentImpression({ episodes: [episode(1, [], 'POS'), episode(2, [], 'POS')] });
  assert.equal(pos.impression, IMPRESSION.POSITIVE);
  assert.equal(pos.emotionId, null, 'no title emotion from text');
  assert.equal(isSeedEligible({ impression: pos.impression, section: SECTION.OTHER }), true);
  assert.equal(isSeedEligible({ impression: pos.impression, section: SECTION.EMOTION }), true);

  const neg = contentImpression({ episodes: [episode(1, [], 'NEG')] });
  assert.equal(neg.impression, IMPRESSION.UNDECIDED);
  assert.equal(isSeedEligible({ impression: neg.impression, section: SECTION.OTHER }), false);

  const before = contentImpression({ episodes: [episode(1, [])] });
  assert.equal(before.impression, IMPRESSION.NONE);
  assert.equal(isSeedEligible({ impression: before.impression, section: SECTION.OTHER }), true, 'without a label: as before');
});

test('content impression: records with an icon ignore their text label (results unchanged)', () => {
  const plain = contentImpression({ episodes: [episode(1, [1]), episode(2, [3]), episode(3, [2])] });
  const labelled = contentImpression({ episodes: [episode(1, [1], 'NEG'), episode(2, [3], 'POS'), episode(3, [2], 'NEG')] });
  assert.deepEqual(labelled, plain);
  assert.deepEqual(contentImpression({ overall: [overall([3], 'POS')] }), contentImpression({ overall: [overall([3])] }));
});

test('content impression: an overall review with an icon still decides alone over a text-only one; a text-only overall decides over episodes and keeps an icon title', () => {
  const iconOverall = contentImpression({ overall: [overall([1], undefined, '2026-11-01T00:00:00Z'), overall([], 'NEG', '2026-11-30T00:00:00Z')] });
  assert.equal(iconOverall.impression, IMPRESSION.POSITIVE);
  assert.equal(iconOverall.emotionId, 1);

  const textOverall = contentImpression({ overall: [overall([], 'POS')], episodes: [episode(1, [2]), episode(2, [3])] });
  assert.equal(textOverall.impression, IMPRESSION.POSITIVE);
  assert.equal(textOverall.emotionId, 2, 'title emotion from the newest positive icon of the content');

  const textOverallNeg = contentImpression({ overall: [overall([], 'NEG')], episodes: [episode(1, [1])] });
  assert.equal(textOverallNeg.impression, IMPRESSION.UNDECIDED);
});

test('buildSeedPolicy: text rows below the threshold count as nothing; no text rows = exactly the icon rules', () => {
  const emotionRows = [{ content_id: 1, emotion_id: 1, source: 'EPISODE', record_id: 11, episode_number: 1, title: 'A', content_type: 'DRAMA', tmdb_id: 1 }];
  const statusRows = [{ content_id: 2, watch_status: 'WATCHED' }];
  const textRow = (contentId, recordId, label, confidence) => ({ content_id: contentId, label, confidence, source: 'EPISODE', record_id: recordId, episode_number: 1, title: `T${contentId}`, content_type: 'DRAMA', tmdb_id: contentId });

  const plain = buildSeedPolicy({ emotionRows, statusRows });
  const withNothing = buildSeedPolicy({ emotionRows, statusRows, textRows: [], minConfidence: 0.7 });
  assert.deepEqual(withNothing.blockedAnchorIds, plain.blockedAnchorIds);
  assert.deepEqual(withNothing.emotionSeeds, plain.emotionSeeds);

  const policy = buildSeedPolicy({
    emotionRows,
    statusRows,
    textRows: [textRow(2, 21, 'NEG', 0.9), textRow(3, 31, 'NEG', 0.5), textRow(4, 41, 'POS', 0.95), textRow(1, 11, 'NEG', 0.99)],
    minConfidence: 0.7,
  });
  assert.deepEqual(policy.blockedAnchorIds, ['2'], 'NEG at 0.9 blocks; NEG at 0.5 is below the threshold; icon record 11 ignores its label');
  assert.equal(policy.isAnchorAllowed(4), true);
  assert.equal(policy.isAnchorAllowed(3), true);
  assert.deepEqual(policy.emotionSeeds.map((s) => [s.content_id, s.emotion_id]), [[1, 1]], 'text gives no emotion-section anchor of its own');
});

// ── repository ──
test('getTextSentimentRecords: current text only (hash), not deleted, records without an icon; missing table -> []', async () => {
  const calls = [];
  const repo = createExploreRepository({ query: async (sql, params) => { calls.push({ sql, params }); return [[{ content_id: 1, label: 'POS' }]]; } });
  assert.deepEqual(await repo.getTextSentimentRecords('7', 2000), [{ content_id: 1, label: 'POS' }]);
  const { sql, params } = calls[0];
  assert.deepEqual(params, ['7', '7', 2000]);
  assert.match(sql, /SHA2\(COALESCE\(er\.review_text, ''\), 256\)/);
  assert.match(sql, /SHA2\(COALESCE\(r\.review_text, ''\), 256\)/);
  assert.match(sql, /er\.deleted_at IS NULL/);
  assert.match(sql, /r\.deleted_at IS NULL/);
  assert.match(sql, /NOT EXISTS \(SELECT 1 FROM episode_record_emotion/);
  assert.match(sql, /NOT EXISTS \(SELECT 1 FROM overall_review_emotion/);
  assert.doesNotMatch(sql, /scene_record/);

  const missing = createExploreRepository({ query: async () => { throw Object.assign(new Error('x'), { code: 'ER_NO_SUCH_TABLE' }); } });
  assert.deepEqual(await missing.getTextSentimentRecords('7'), []);
  const down = createExploreRepository({ query: async () => { throw Object.assign(new Error('x'), { code: 'ECONNRESET' }); } });
  await assert.rejects(down.getTextSentimentRecords('7'), { code: 'ECONNRESET' });
});

// ── scripts ──
test('backfill script: --check or --confirm (exactly one), bounded concurrency and rate', () => {
  const { parseArgs, targetFrom } = require('../scripts/backfill_review_sentiment.cjs');
  assert.deepEqual(parseArgs(['--check']), { check: true, confirm: false, types: ['OVERALL', 'EPISODE'], concurrency: 2, rpm: 60 });
  assert.throws(() => parseArgs(['--confirm', '--types', 'SCENE']), /--types/, 'scene texts are not analyzed');
  assert.equal(parseArgs(['--confirm', '--concurrency', '3', '--rpm=30', '--types', 'episode']).concurrency, 3);
  assert.throws(() => parseArgs([]), /exactly one/);
  assert.throws(() => parseArgs(['--check', '--confirm']), /exactly one/);
  assert.throws(() => parseArgs(['--confirm', '--concurrency', '9']), /between 1 and 4/);
  assert.throws(() => parseArgs(['--confirm', '--types', 'USER']), /--types/);
  const sql = targetFrom('EPISODE');
  assert.match(sql, /episode_record r/);
  assert.match(sql, /rts\.text_hash <> SHA2\(COALESCE\(r\.review_text, ''\), 256\)/);
  assert.match(sql, /r\.deleted_at IS NULL/);
});

test('backfill --check: counts and estimates only; works before the migration (every record is a target)', async () => {
  const { check } = require('../scripts/backfill_review_sentiment.cjs');
  const run = async (exists) => {
    const sqls = [];
    const db = {
      async query(sql) {
        sqls.push(sql);
        if (sql.includes('information_schema')) return [[{ n: exists ? 1 : 0 }]];
        return [[{ targets: 10, short_texts: 4, chars: 600 }]];
      },
    };
    const lines = [];
    const log = console.log;
    console.log = (line) => lines.push(line);
    try { await check(db, { types: ['OVERALL', 'EPISODE', 'EPISODE'], rpm: 60 }); } finally { console.log = log; }
    return { sqls, out: JSON.parse(lines[0]) };
  };
  const before = await run(false);
  assert.equal(before.out.tableExists, false);
  assert.ok(before.sqls.slice(1).every((sql) => !sql.includes('review_text_sentiment')), 'no join on the missing table');
  assert.deepEqual(before.out.perType.EPISODE, { targets: 10, noCallNone: 4, apiCalls: 6 });
  assert.equal(before.out.apiCalls, 18);
  assert.ok(before.out.estimatedInputTokens > 1800);
  const after = await run(true);
  assert.equal(after.out.tableExists, true);
  assert.ok(after.sqls.slice(1).every((sql) => sql.includes('LEFT JOIN review_text_sentiment')));
  assert.deepEqual(Object.keys(after.out).sort(), ['apiCalls', 'at', 'costNote', 'estimatedCostUsd', 'estimatedInputTokens', 'estimatedMinutesAtRpm', 'estimatedOutputTokens', 'event', 'perType', 'tableExists']);
});

test('check script: icon POS/NEG vs text agreement (counts and %), threshold applied, no text or IDs in the output', async () => {
  const { main } = require('../scripts/check_review_sentiment.cjs');
  // OVERALL rows: label, confidence, emotion_ids (GROUP_CONCAT). EPISODE: none.
  const overallRows = [
    { label: 'POS', confidence: 0.9, emotion_ids: '1' }, // icon POS, agree
    { label: 'NEG', confidence: 0.9, emotion_ids: '2' }, // icon POS, opposite
    { label: 'MIXED', confidence: 0.9, emotion_ids: '1' }, // icon POS, disagree
    { label: 'NEG', confidence: 0.95, emotion_ids: '3' }, // icon NEG, agree
    { label: 'POS', confidence: 0.5, emotion_ids: '3' }, // below threshold: not compared
    { label: 'POS', confidence: 0.9, emotion_ids: '5' }, // icon INTENSE: not in the POS/NEG agreement
    { label: 'NEG', confidence: 0.9, emotion_ids: null }, // text only
  ];
  const db = {
    async query(sql) {
      if (sql.includes('information_schema')) return [[{ n: 1 }]];
      if (sql.includes('GROUP BY rts.label')) return [[{ label: 'POS', n: 3, low: 1 }]];
      if (sql.startsWith('SELECT COUNT(*) AS n FROM review_text_sentiment')) return [[{ n: 8 }]];
      if (sql.includes('GROUP_CONCAT')) return [sql.includes('overall_review_emotion') ? overallRows : []];
      throw new Error(`unexpected ${sql}`);
    },
    async end() {},
  };
  const lines = [];
  const log = console.log;
  console.log = (line) => lines.push(line);
  try { await main({ db, env: { REVIEW_SENTIMENT_MIN_CONFIDENCE: '0.7' } }); } finally { console.log = log; }
  const report = JSON.parse(lines[0]);
  assert.deepEqual(report.agreement.OVERALL, {
    iconPos: { compared: 3, agree: 1, agreementPct: 33.3 },
    iconNeg: { compared: 1, agree: 1, agreementPct: 100 },
    compared: 4,
    agree: 2,
    agreementPct: 50,
  });
  assert.deepEqual(report.agreement.EPISODE, { iconPos: { compared: 0, agree: 0, agreementPct: null }, iconNeg: { compared: 0, agree: 0, agreementPct: null }, compared: 0, agree: 0, agreementPct: null });
  assert.deepEqual(report.agreement.total, { compared: 4, agree: 2, agreementPct: 50 });
  assert.equal(report.iconVsText.OVERALL.opposite, 1);
  assert.deepEqual(report.textOnlyRecords.OVERALL, { POS: 0, NEG: 1, MIXED: 0 });
  assert.equal(report.stale, 2);
  assert.deepEqual(Object.keys(report.current), ['OVERALL', 'EPISODE'], 'no SCENE');
});

// ── icon override (REVIEW_SENTIMENT_OVERRIDE_ICON): POS icon + confident NEG text -> MIXED ──
const neg = (record) => ({ ...record, textNegOverride: true });

test('override: a POS icon record with a NEG text counts as MIXED; INTENSE, 애매해요 and MIXED icons are never changed; no POS-text reversal', () => {
  const alone = (record) => contentImpression({ overall: [record] });
  assert.deepEqual(alone(overall([1])), { impression: IMPRESSION.POSITIVE, emotionId: 1 });
  assert.deepEqual(alone(neg(overall([1]))), { impression: IMPRESSION.UNDECIDED, emotionId: null }, '설레요 + NEG text -> MIXED alone -> not an anchor');
  assert.deepEqual(alone(neg(overall([2]))), { impression: IMPRESSION.UNDECIDED, emotionId: null }, '놀랐어요 too');
  assert.deepEqual(alone(neg(overall([1, 5]))), { impression: IMPRESSION.UNDECIDED, emotionId: null }, 'a POS icon next to an intense one is still a POS icon');
  for (const ids of [[4], [5], [4, 5], [3], [3, 4], [1, 3]]) {
    assert.deepEqual(alone(neg(overall(ids))), alone(overall(ids)), `icons ${ids} are not changed`);
  }
  assert.deepEqual(alone(overall([3], 'POS')), alone(overall([3])), 'a POS text never turns a NEG icon around');
});

test('override in the overall-first rule: an overridden overall review still decides alone (excluded even when episodes are positive)', () => {
  const episodes = [episode(1, [1]), episode(2, [1]), episode(3, [2])];
  assert.equal(contentImpression({ overall: [overall([1])], episodes }).impression, IMPRESSION.POSITIVE);
  assert.equal(contentImpression({ overall: [neg(overall([1]))], episodes }).impression, IMPRESSION.UNDECIDED);
  // An overridden EPISODE does not matter while a (not overridden) overall review with an icon decides.
  assert.equal(contentImpression({ overall: [overall([1])], episodes: [episode(1, [1]), neg(episode(2, [1]))] }).impression, IMPRESSION.POSITIVE);
});

test('override in the episode weights (1, 2, 3... in episode order): MIXED adds its weight to the total, not to POS; never a title emotion', () => {
  // POS POS MIXED(last): 3/6 = 0.5 < 0.6 -> UNDECIDED.
  assert.equal(contentImpression({ episodes: [episode(1, [1]), episode(2, [1]), neg(episode(3, [1]))] }).impression, IMPRESSION.UNDECIDED);
  // MIXED(first) POS POS: 5/6 = 0.83 -> POSITIVE.
  assert.equal(contentImpression({ episodes: [neg(episode(1, [1])), episode(2, [1]), episode(3, [1])] }).impression, IMPRESSION.POSITIVE);
  // POS POS POS MIXED(놀랐어요, last): 6/10 = 0.6 -> POSITIVE, and the title skips the overridden record.
  assert.deepEqual(contentImpression({ episodes: [episode(1, [1]), episode(2, [1]), episode(3, [1]), neg(episode(4, [2]))] }),
    { impression: IMPRESSION.POSITIVE, emotionId: 1 });
  // Without the override the same records give 놀랐어요 (newest) as the title.
  assert.deepEqual(contentImpression({ episodes: [episode(1, [1]), episode(2, [1]), episode(3, [1]), episode(4, [2])] }),
    { impression: IMPRESSION.POSITIVE, emotionId: 2 });
});

test('buildSeedPolicy iconTextRows: NEG at or above overrideMinConfidence marks the icon record; below, intense icons, unknown records and POS text change nothing', () => {
  const emotionRows = [
    { content_id: 1, emotion_id: 1, source: 'OVERALL', record_id: 11, title: 'A', content_type: 'DRAMA', tmdb_id: 1 },
    { content_id: 2, emotion_id: 1, source: 'EPISODE', record_id: 21, episode_number: 1, title: 'B', content_type: 'DRAMA', tmdb_id: 2 },
    { content_id: 3, emotion_id: 4, source: 'OVERALL', record_id: 31, title: 'C', content_type: 'DRAMA', tmdb_id: 3 },
  ];
  const statusRows = [{ content_id: 3, watch_status: 'WATCHED' }];
  const row = (contentId, source, recordId, label, confidence) => ({ content_id: contentId, source, record_id: recordId, label, confidence, has_icon: 1 });
  const plain = buildSeedPolicy({ emotionRows, statusRows });
  assert.deepEqual(plain.blockedAnchorIds, []);
  const empty = buildSeedPolicy({ emotionRows, statusRows, iconTextRows: [], overrideMinConfidence: 0.85 });
  assert.deepEqual([empty.blockedAnchorIds, empty.emotionSeeds], [plain.blockedAnchorIds, plain.emotionSeeds]);

  const policy = buildSeedPolicy({
    emotionRows,
    statusRows,
    iconTextRows: [
      row(1, 'OVERALL', 11, 'NEG', 0.9), // overridden -> content 1 excluded
      row(2, 'EPISODE', 21, 'NEG', 0.8), // below 0.85 -> unchanged
      row(3, 'OVERALL', 31, 'NEG', 0.99), // 화나요 icon -> unchanged
      row(4, 'EPISODE', 41, 'NEG', 0.99), // not among the emotion rows -> ignored
      row(2, 'OVERALL', 99, 'POS', 0.99),
    ],
    overrideMinConfidence: 0.85,
  });
  assert.deepEqual(policy.blockedAnchorIds, ['1']);
  assert.deepEqual(policy.emotionSeeds.map((s) => s.content_id), [2, 3]);
});

test('getTextSentimentRecords includeIconRecords: icon records too, with has_icon; default SQL unchanged', async () => {
  const calls = [];
  const repo = createExploreRepository({ query: async (sql, params) => { calls.push({ sql, params }); return [[]]; } });
  await repo.getTextSentimentRecords('7', 2000);
  await repo.getTextSentimentRecords('7', 2000, { includeIconRecords: true });
  const [plain, withIcons] = calls.map((c) => c.sql);
  assert.match(plain, /NOT EXISTS \(SELECT 1 FROM episode_record_emotion/);
  assert.doesNotMatch(plain, /has_icon/);
  assert.doesNotMatch(withIcons, /NOT EXISTS/);
  assert.match(withIcons, /EXISTS \(SELECT 1 FROM episode_record_emotion ere WHERE ere\.episode_record_id = er\.episode_record_id\) AS has_icon/);
  assert.match(withIcons, /EXISTS \(SELECT 1 FROM overall_review_emotion ore WHERE ore\.overall_review_id = r\.overall_review_id\) AS has_icon/);
  assert.match(withIcons, /SHA2\(COALESCE\(er\.review_text, ''\), 256\)/);
  assert.match(withIcons, /er\.deleted_at IS NULL/);
});

test('override settings: flag default false, threshold default 0.85', () => {
  assert.equal(readConfig({}).overrideIcon, false);
  assert.equal(readConfig({}).overrideMinConfidence, 0.85);
  assert.equal(readConfig({ REVIEW_SENTIMENT_OVERRIDE_ICON: 'true' }).overrideIcon, true);
  assert.equal(readConfig({ REVIEW_SENTIMENT_OVERRIDE_MIN_CONFIDENCE: '0.9' }).overrideMinConfidence, 0.9);
  assert.equal(readConfig({ REVIEW_SENTIMENT_OVERRIDE_MIN_CONFIDENCE: 'x' }).overrideMinConfidence, 0.85);
});

test('check script: records (and contents) the icon override would change, counts only, also while the flag is off', async () => {
  const { main } = require('../scripts/check_review_sentiment.cjs');
  const overallRows = [
    { content_id: 1, label: 'NEG', confidence: 0.9, emotion_ids: '1' }, // counts
    { content_id: 1, label: 'NEG', confidence: 0.95, emotion_ids: '2' }, // counts (same content)
    { content_id: 2, label: 'NEG', confidence: 0.8, emotion_ids: '1' }, // below 0.85
    { content_id: 3, label: 'NEG', confidence: 0.99, emotion_ids: '5' }, // intense icon
    { content_id: 4, label: 'NEG', confidence: 0.99, emotion_ids: '1,3' }, // MIXED icons
    { content_id: 5, label: 'NEG', confidence: 0.99, emotion_ids: null }, // no icon
  ];
  const episodeRows = [{ content_id: 6, label: 'NEG', confidence: 0.86, emotion_ids: '1,4' }]; // counts
  const db = {
    async query(sql) {
      if (sql.includes('information_schema')) return [[{ n: 1 }]];
      if (sql.includes('GROUP BY rts.label')) return [[]];
      if (sql.startsWith('SELECT COUNT(*) AS n FROM review_text_sentiment')) return [[{ n: 0 }]];
      if (sql.includes('GROUP_CONCAT')) return [sql.includes('overall_review_emotion') ? overallRows : episodeRows];
      throw new Error('unexpected');
    },
    async end() {},
  };
  const lines = [];
  const log = console.log;
  console.log = (line) => lines.push(line);
  try { await main({ db, env: {} }); } finally { console.log = log; }
  const report = JSON.parse(lines[0]);
  assert.deepEqual(report.iconOverride, { enabled: false, overrideMinConfidence: 0.85, OVERALL: 2, EPISODE: 1, records: 3, contents: 2 });
});
