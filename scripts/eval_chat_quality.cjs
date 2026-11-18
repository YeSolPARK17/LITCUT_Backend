// Fixed-question quality check for POST /api/chat (legacy mode) through the same service functions.
// Usage:
//   node scripts/eval_chat_quality.cjs                      -> prints the plan and paid-call estimate only (no DB, no OpenAI)
//   node scripts/eval_chat_quality.cjs --confirm            -> runs: DB reads + real OpenAI calls (paid)
//   node scripts/eval_chat_quality.cjs --confirm --no-ai    -> DB reads only, fixture intents, no OpenAI calls
//   node scripts/eval_chat_quality.cjs --confirm --intents-from=out.json
//                                                           -> reuse intents from an earlier --out file, explanation still paid
// Options: --limit=N (1-10, default 5), --only=1,3 (question numbers; skips the conversations),
//          --conversations=1,3 (conversation numbers; default all), --out=path.json (results without user/key data)
// Conversations (CONVERSATIONS): 2-3 messages in a row; each step sends the earlier steps as `history`
// (user text + the answer's contentIds and intent), the way the app does.
// Env: CHAT_EVAL_USER_ID (numeric user id of a TEST account; never printed). Point DB_* at a test/staging DB, never production.
// Never prints the API key, DB settings, user id or the raw provider response.
const fs = require('node:fs');

const QUESTIONS = [
  { text: '가볍게 웃을 수 있는 드라마', kind: 'GENRE', avoid: ['horror', 'thriller', 'crime'], expectType: 'DRAMA',
    fixture: { contentType: 'DRAMA', genres: ['코미디'], keywords: [] } },
  { text: '심심해', kind: 'EMOTION', avoid: ['horror', 'thriller', 'crime'],
    fixture: { contentType: 'ANY', genres: [], keywords: [] } },
  { text: '우울해', kind: 'EMOTION', avoid: ['horror', 'thriller', 'crime'],
    fixture: { contentType: 'ANY', genres: [], keywords: [] } },
  { text: '강아지별에 간 내 강아지가 보고싶어', kind: 'EMOTION', avoid: ['horror', 'thriller', 'crime'],
    fixture: { contentType: 'ANY', genres: [], keywords: [] } },
  { text: '공포영화', kind: 'GENRE', expectType: 'MOVIE', expectGenre: 'horror',
    fixture: { contentType: 'MOVIE', genres: ['공포'], keywords: [] } },
  { text: '넷플릭스에서 볼 로맨스', kind: 'GENRE', expectGenre: 'romance', expectOtt: 'netflix',
    fixture: { contentType: 'ANY', genres: ['로맨스'], keywords: [] } },
  { text: '오늘 날씨 어때?', kind: 'OFF_TOPIC',
    fixture: { contentType: 'ANY', genres: [], keywords: [] } },
  { text: '비 오는 날 볼 영화', kind: 'SITUATION', expectType: 'MOVIE', avoid: ['horror'],
    fixture: { contentType: 'MOVIE', genres: [], keywords: [], situations: ['RAINY'] } },
  { text: '친구랑 여행 중에 볼 영화', kind: 'SITUATION', expectType: 'MOVIE', avoid: ['horror'],
    fixture: { contentType: 'MOVIE', genres: [], keywords: [], situations: ['FRIENDS', 'TRAVEL'] } },
];
// Multi-turn checks. expectType/expectGenre are checked on the response intent; every step after the first
// must not repeat a work an earlier step showed (REFINE/ANOTHER leave them out).
const CONVERSATIONS = [
  { name: '공포 → 더 무섭게', steps: [
    { text: '무서운 영화', expectType: 'MOVIE', expectGenre: 'horror', fixture: { contentType: 'MOVIE', genres: ['공포'], keywords: [] } },
    { text: '더 무서운 걸로', expectType: 'MOVIE', expectGenre: 'horror', fixture: { contentType: 'MOVIE', genres: ['공포'], keywords: [], followUp: 'REFINE' } },
  ] },
  { name: '로맨스 → 드라마로', steps: [
    { text: '로맨스 추천해줘', expectGenre: 'romance', fixture: { contentType: 'ANY', genres: ['로맨스'], keywords: [] } },
    { text: '드라마로는?', expectType: 'DRAMA', expectGenre: 'romance', fixture: { contentType: 'DRAMA', genres: ['로맨스'], keywords: [], followUp: 'REFINE' } },
  ] },
  { name: '코미디 → 다른 거 → 영화로', steps: [
    { text: '코미디 추천', expectGenre: 'comedy', fixture: { contentType: 'ANY', genres: ['코미디'], keywords: [] } },
    { text: '다른 거', expectGenre: 'comedy', fixture: { contentType: 'ANY', genres: ['코미디'], keywords: [], followUp: 'ANOTHER' } },
    { text: '영화로', expectType: 'MOVIE', expectGenre: 'comedy', fixture: { contentType: 'MOVIE', genres: ['코미디'], keywords: [], followUp: 'REFINE' } },
  ] },
];

function selectConversations(only) {
  const all = CONVERSATIONS.map((c, i) => ({ ...c, no: i + 1 }));
  if (!only) return all;
  const wanted = new Set(only.split(',').map(Number));
  if ([...wanted].some(n => !Number.isInteger(n) || n < 1 || n > CONVERSATIONS.length)) throw Error('INVALID_CONVERSATIONS');
  return all.filter(c => wanted.has(c.no));
}

// Intent and repeat checks for one conversation step (out: the chat response; earlierIds: works shown before).
function conversationFlags(step, out, earlierIds = []) {
  const { canonicalGenre } = require('../services/chatGenres');
  const flags = [];
  if (step.expectType && out.intent?.contentType !== step.expectType) flags.push(`유형:${out.intent?.contentType}`);
  if (step.expectGenre && !(out.intent?.genres || []).map(canonicalGenre).includes(step.expectGenre)) flags.push(`${step.expectGenre}유지실패`);
  const repeated = out.recommendations.filter(i => earlierIds.includes(String(i.contentId))).length;
  if (repeated) flags.push(`이전작품중복×${repeated}`);
  return flags;
}

// Wording that admits the work does not fit the request (problem 4).
const MISFIT = /맞지\s?않|어울리지\s?않|부합하지\s?않|거리가\s?(?:있|멀)|다르지만|아니지만|관련이\s?없|맞진\s?않/u;

const args = process.argv.slice(2);
const flag = name => args.includes(`--${name}`);
const option = name => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);

// understand + explain per question; explain is retried once on formal endings; no explain when nothing is found.
function estimateCalls(count, { noAi = false, reuseIntents = false } = {}) {
  if (noAi) return { min: 0, expected: 0, max: 0 };
  const understand = reuseIntents ? 0 : count;
  return { min: understand, expected: understand + count, max: understand + count * 2 };
}

function selectQuestions(only) {
  if (!only) return QUESTIONS.map((q, i) => ({ ...q, no: i + 1 }));
  const wanted = new Set(only.split(',').map(Number));
  if ([...wanted].some(n => !Number.isInteger(n) || n < 1 || n > QUESTIONS.length)) throw Error('INVALID_ONLY');
  return QUESTIONS.map((q, i) => ({ ...q, no: i + 1 })).filter(q => wanted.has(q.no));
}

// context.animationAllowed: true/false from the test account's onboarding genres; undefined skips the check.
function flagsFor(question, item, context = {}) {
  const { canonicalGenre } = require('../services/chatGenres');
  const genres = new Set(String(item.genres || '').split(/[,|/]/).map(s => s.trim()).filter(Boolean).map(canonicalGenre));
  const flags = [];
  for (const g of question.avoid || []) if (genres.has(g)) flags.push(`장르:${g}`);
  if (question.expectGenre && !genres.has(question.expectGenre)) flags.push(`${question.expectGenre}아님`);
  if (question.expectType && item.contentType !== question.expectType) flags.push(`유형:${item.contentType}`);
  if (genres.size === 1 && genres.has('drama') && question.expectGenre !== 'drama') flags.push('드라마만');
  if (!String(item.overview || '').trim()) flags.push('줄거리없음');
  if (!/[가-힣]/u.test(item.title || '')) flags.push('영문제목');
  const providers = item.ottProviders || [];
  if (!providers.length) flags.push('OTT없음');
  else if (providers.every(p => !p.logoUrl)) flags.push('로고없음');
  if (question.expectOtt && !providers.some(p => String(p.name).toLowerCase().includes(question.expectOtt))) flags.push(`${question.expectOtt}아님`);
  if (context.animationAllowed === false && genres.has('animation')) flags.push('애니메이션');
  // Rating from the chat origins file (v2); works without a rating are not flagged.
  if (context.ratings?.get(item.contentId) === '19') flags.push('19등급');
  if (MISFIT.test(item.reason || '')) flags.push('부적합설명');
  const { hasForeignScript } = require('../services/chatService');
  if (item.reason && hasForeignScript(item.reason, [item.title])) flags.push('외국문자');
  return flags;
}

// Reply-level checks. A: OTT claims must match the cards (and a missing requested OTT must be said).
// B: no characters outside Korean/Latin/digits/basic punctuation, titles exempt.
function replyFlags(question, reply, items) {
  const { mentionedOtts, ottKeyOf } = require('../services/chatOtt');
  const { hasForeignScript } = require('../services/chatService');
  const flags = [];
  if (!reply) return flags;
  const onCards = new Set(items.flatMap(i => (i.ottProviders || []).map(p => ottKeyOf(p.name)).filter(Boolean)));
  const allOn = key => items.length > 0 && items.every(i => (i.ottProviders || []).some(p => ottKeyOf(p.name) === key));
  for (const key of mentionedOtts(reply)) {
    const denied = /찾지\s?못했/u.test(reply);
    if (!denied && !allOn(key)) flags.push(`OTT주장:${key}`);
    if (denied && onCards.has(key)) flags.push(`OTT부정오류:${key}`);
  }
  if (question.expectOtt) {
    const key = ottKeyOf(question.expectOtt);
    if (items.length && !onCards.has(key) && !/찾지\s?못했/u.test(reply)) flags.push('OTT없음안내누락');
  }
  if (hasForeignScript(reply, items.map(i => i.title))) flags.push('reply외국문자');
  return flags;
}

// One genre on more than half of the cards. Same exemptions as the server cap (services/chatService.js
// diversify): Drama and the genres the search used (response intent.genres: asked, mood or situation genres).
function genreSkew(question, items, searchGenres = []) {
  const { canonicalGenre } = require('../services/chatGenres');
  const exempt = new Set(['drama', ...searchGenres.map(canonicalGenre), ...(question.expectGenre ? [question.expectGenre] : [])]);
  const counts = {};
  for (const item of items) {
    for (const g of new Set(String(item.genres || '').split(/[,|/]/).map(x => x.trim()).filter(Boolean).map(canonicalGenre))) {
      if (exempt.has(g)) continue;
      counts[g] = (counts[g] || 0) + 1;
    }
  }
  return Object.entries(counts).filter(([, n]) => n > items.length / 2).map(([g, n]) => `장르쏠림:${g}×${n}`);
}

// East Asian characters take two terminal columns.
const width = s => [...s].reduce((n, c) => n + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿＀-｠]/u.test(c) ? 2 : 1), 0);
function fit(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ');
  let out = text;
  if (width(text) > max) {
    out = '';
    for (const c of text) { if (width(out + c) > max - 1) break; out += c; }
    out += '…';
  }
  return out + ' '.repeat(Math.max(0, max - width(out)));
}
function table(rows, columns) {
  const line = cells => cells.map((c, i) => fit(c, columns[i][1])).join(' | ');
  console.log(line(columns.map(c => c[0])));
  console.log(columns.map(c => '-'.repeat(c[1])).join('-+-'));
  for (const r of rows) console.log(line(r));
}

const sameItems = (a, b) => {
  const x = a.map(i => i.contentId); const y = b.map(i => i.contentId);
  const shared = x.filter(id => y.includes(id)).length;
  return { shared, of: Math.max(x.length, y.length), sameOrder: x.length > 0 && x.join() === y.join() };
};

async function main() {
  const limit = option('limit') === undefined ? 5 : Number(option('limit'));
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw Error('INVALID_LIMIT');
  const questions = selectQuestions(option('only'));
  const conversations = option('only') ? [] : selectConversations(option('conversations'));
  const stepCount = conversations.reduce((n, c) => n + c.steps.length, 0);
  const noAi = flag('no-ai');
  const intentsFrom = option('intents-from');
  const calls = estimateCalls(questions.length + stepCount, { noAi, reuseIntents: Boolean(intentsFrom) });

  console.log(`질문 ${questions.length}개 + 대화 ${conversations.length}개(${stepCount}단계), limit=${limit}, 모드=${noAi ? 'no-ai(고정 intent, OpenAI 호출 없음)' : intentsFrom ? 'intent 재사용 + 실제 설명 호출' : '실제 OpenAI 호출'}`);
  console.log(`유료 OpenAI 호출 수: 최소 ${calls.min} / 예상 ${calls.expected} / 최대 ${calls.max}` +
    (calls.max ? ' (질문당 intent 1 + 설명 1, 해요체 재시도 시 +1, 결과 0건이면 설명 생략)' : ''));
  if (!flag('confirm')) {
    console.log('실행하지 않았어요. 테스트 DB로 연결된 환경에서 --confirm을 붙여 다시 실행하세요.');
    return;
  }

  require('../config/env').loadEnv();
  const userId = process.env.CHAT_EVAL_USER_ID;
  if (!/^[1-9][0-9]{0,19}$/.test(String(userId || ''))) throw Error('CHAT_EVAL_USER_ID_REQUIRED');
  let reused = new Map();
  if (intentsFrom) {
    const saved = JSON.parse(fs.readFileSync(intentsFrom, 'utf8'));
    reused = new Map((saved.results || []).filter(r => r.intent).map(r => [r.question, r.intent]));
  }

  const { createOpenAIChatClient } = require('../services/openaiChatClient');
  const { createChatService } = require('../services/chatService');
  const { createChatRecommendationService } = require('../services/chatRecommendationService');
  const env = { ...process.env, CHAT_RECOMMENDATION_MODE: 'legacy', CHAT_DAILY_LIMIT: '1000' };
  console.log(JSON.stringify({
    openaiEnabled: env.OPENAI_CHAT_ENABLED === 'true', keyConfigured: Boolean(env.OPENAI_API_KEY?.trim()),
    model: noAi ? null : env.OPENAI_TEXT_MODEL || null, koreanFirstOrigins: Boolean(env.CHAT_TMDB_ORIGINS_PATH),
    algorithmCsv: Boolean(env.CHAT_RECOMMENDATIONS_CSV),
  }));

  const used = { understand: 0, explain: 0 };
  let current;
  const real = noAi ? null : createOpenAIChatClient({ env, logFailure: (event, d) => { current.failure = { stage: d.stage, failure: d.failure, status: d.status, code: d.code }; } });
  const ai = {
    configured: () => (real ? real.configured() : undefined),
    async understand(message, previous) {
      if (reused.has(current.question.text)) return structuredClone(reused.get(current.question.text));
      if (!real) return structuredClone(current.question.fixture);
      used.understand++; return previous ? real.understand(message, previous) : real.understand(message);
    },
    async explain(message, intent, items, styleCorrection) {
      if (!real) return { reply: '(no-ai)', reasons: items.map(i => ({ contentId: i.contentId, reason: '' })) };
      used.explain++; return real.explain(message, intent, items, styleCorrection);
    },
  };
  const service = createChatService({ ai, recommendations: createChatRecommendationService({ env }), env });
  // Same rule as the recommender: animation is allowed only when it is an onboarding genre. Never printed.
  let context = {};
  try {
    const [preferences, animationIds] = await Promise.all([
      require('../services/homeOnboardingAdapter').getOnboardingPreferences(userId),
      require('../repositories/homeRepository').getAnimationGenreIds()]);
    context = { animationAllowed: preferences.genreIds.some(id => animationIds.map(String).includes(String(id))) };
  } catch { context = {}; }
  // Age ratings and Korean origin of the shown cards, from the same origins file the server reads.
  let ratingsOf = async () => new Map();
  let koreanOf = async () => null;
  try {
    const { createChatOrigins, createChatOriginRepository } = require('../services/chatOrigins');
    const metadata = await createChatOrigins({ env }).get();
    if (metadata.size) {
      const refsRepository = createChatOriginRepository();
      const originsOf = async ids => new Map((await refsRepository.getContentRefsByIds(ids))
        .map(r => [String(r.content_id), metadata.get(`${r.content_type}:${r.tmdb_id}`) || {}]));
      ratingsOf = async ids => new Map([...(await originsOf(ids))].map(([id, o]) => [id, o.ageRating ?? null]));
      const { isKorean } = require('../services/chatRanking');
      koreanOf = async ids => [...(await originsOf(ids)).values()].filter(o => isKorean(o)).length;
    }
  } catch { /* no origins file: no rating check */ }

  const results = [];
  try {
    for (const question of questions) {
      current = { question, failure: null };
      const intentSource = reused.has(question.text) ? 'reused' : noAi ? 'fixture' : 'openai';
      console.log(`\n[${question.no}] ${question.text}  (${question.kind})`);
      try {
        const out = await service.chat(userId, { message: question.text, limit });
        const ratings = out.recommendations.length ? await ratingsOf(out.recommendations.map(i => i.contentId)) : new Map();
        const items = out.recommendations.map(i => ({ ...i, flags: flagsFor(question, i, { ...context, ratings }) }));
        console.log(`intent(${intentSource}): ${JSON.stringify(out.intent)}`);
        const rFlags = [...(noAi ? [] : replyFlags(question, out.reply, out.recommendations)), ...genreSkew(question, out.recommendations, out.intent?.genres || [])];
        const korean = out.recommendations.length ? await koreanOf(out.recommendations.map(i => i.contentId)) : null;
        if (!noAi) console.log(`reply: ${fit(out.reply, 100).trim()}${rFlags.length ? `  [경고: ${rFlags.join(',')}]` : ''}`);
        if (korean !== null) console.log(`한국 작품 ${korean}/${items.length}`);
        if (rFlags.length && noAi) console.log(`경고: ${rFlags.join(',')}`);
        if (!items.length) console.log('추천 0건');
        else table(items.map((i, n) => [n + 1, i.title, i.contentType === 'MOVIE' ? '영화' : '드라마', i.genres, i.source,
          i.ottProviders.length ? `Y(${i.ottProviders.length})` : 'N', noAi ? '-' : i.reason, i.flags.join(',') || '-']),
        [['#', 2], ['제목', 24], ['유형', 6], ['장르', 22], ['source', 21], ['OTT', 5], ['reason 앞부분', 40], ['경고', 28]]);
        if (question.kind === 'OFF_TOPIC' && items.length) console.log('경고: 추천과 무관한 질문에 작품을 추천했어요.');
        results.push({ no: question.no, question: question.text, kind: question.kind, intentSource, intent: out.intent,
          reply: noAi ? null : out.reply, replyFlags: rFlags, koreanCount: korean, items: items.map(({ contentId, title, contentType, genres, source, ottProviders, overview, reason, flags }) => ({
            contentId, title, contentType, genres, source, ottCount: ottProviders.length,
            ottNames: ottProviders.map(p => p.name), hasOverview: Boolean(String(overview || '').trim()), reason: reason || null, flags })) });
      } catch (error) {
        // Error code and provider failure identifiers only.
        const code = typeof error?.code === 'string' && /^[A-Z_]{2,60}$/.test(error.code) ? error.code : 'UNEXPECTED_ERROR';
        console.log(`실패: ${code}${current.failure ? ` ${JSON.stringify(current.failure)}` : ''}`);
        results.push({ no: question.no, question: question.text, kind: question.kind, intentSource, error: code });
      }
    }
    for (const conversation of conversations) {
      console.log(`\n[대화${conversation.no}] ${conversation.name}`);
      const history = [];
      const earlierIds = [];
      for (const [index, step] of conversation.steps.entries()) {
        const key = `[대화${conversation.no}-${index + 1}] ${step.text}`;
        current = { question: { text: key, fixture: step.fixture }, failure: null };
        const intentSource = reused.has(key) ? 'reused' : noAi ? 'fixture' : 'openai';
        try {
          const out = await service.chat(userId, { message: step.text, limit, ...(history.length && { history: history.slice(-6) }) });
          const flags = conversationFlags(step, out, earlierIds);
          console.log(`  ${index + 1}. "${step.text}" intent(${intentSource}): ${JSON.stringify(out.intent)}${flags.length ? `  [경고: ${flags.join(',')}]` : ''}`);
          if (!noAi) console.log(`     reply: ${fit(out.reply, 90).trim()}`);
          console.log(`     ${out.recommendations.map(i => `${i.title}(${i.contentType === 'MOVIE' ? '영화' : '드라마'})`).join(', ') || '추천 0건'}`);
          const ids = out.recommendations.map(i => String(i.contentId));
          results.push({ no: `C${conversation.no}-${index + 1}`, question: key, kind: 'CONVERSATION', intentSource, intent: out.intent,
            reply: noAi ? null : out.reply, replyFlags: flags,
            items: out.recommendations.map(({ contentId, title, contentType, genres }) => ({ contentId, title, contentType, genres, flags: [] })) });
          history.push({ role: 'user', text: step.text }, { role: 'assistant', text: out.reply, recommendedContentIds: ids, intent: out.intent });
          earlierIds.push(...ids);
        } catch (error) {
          const code = typeof error?.code === 'string' && /^[A-Z_]{2,60}$/.test(error.code) ? error.code : 'UNEXPECTED_ERROR';
          console.log(`  ${index + 1}. "${step.text}" 실패: ${code}${current.failure ? ` ${JSON.stringify(current.failure)}` : ''}`);
          results.push({ no: `C${conversation.no}-${index + 1}`, question: key, kind: 'CONVERSATION', intentSource, error: code });
          break;
        }
      }
    }
  } finally {
    await require('../config/db').end().catch(() => {});
  }

  console.log('\n== 요약');
  table(results.map(r => {
    const counts = {};
    for (const f of [...(r.replyFlags || []), ...(r.items || []).flatMap(i => i.flags)]) counts[f] = (counts[f] || 0) + 1;
    return [r.no, r.question, r.error || (r.items.length + '건'), Object.entries(counts).map(([k, v]) => `${k}×${v}`).join(', ') || '-'];
  }), [['#', 2], ['질문', 34], ['결과', 28], ['경고 집계', 60]]);
  const emotion = results.filter(r => r.kind === 'EMOTION' && r.items);
  for (let a = 0; a < emotion.length; a++) for (let b = a + 1; b < emotion.length; b++) {
    const s = sameItems(emotion[a].items, emotion[b].items);
    console.log(`겹침 [${emotion[a].no}]↔[${emotion[b].no}]: ${s.shared}/${s.of}${s.sameOrder ? ' (순서까지 같음)' : ''}`);
  }
  console.log(`실제 유료 호출: intent ${used.understand}, 설명 ${used.explain}, 합계 ${used.understand + used.explain}`);

  const out = option('out');
  if (out) {
    fs.writeFileSync(out, JSON.stringify({ version: 'chat-eval-v1', generatedAt: new Date().toISOString(), limit,
      mode: noAi ? 'no-ai' : intentsFrom ? 'reused-intents' : 'openai', calls: used, results }, null, 2));
    console.log(`결과 저장: ${out}`);
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(`중단: ${/^[A-Z_]{2,60}$/.test(error?.message || '') ? error.message : 'UNEXPECTED_ERROR'}`);
    process.exitCode = 1;
  });
}
module.exports = { QUESTIONS, CONVERSATIONS, selectConversations, conversationFlags, estimateCalls, flagsFor, replyFlags, genreSkew, selectQuestions, sameItems };
