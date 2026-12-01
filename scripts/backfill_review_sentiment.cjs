/*
 * Backfill of review_text_sentiment (services/reviewSentiment.js) for records saved before the
 * analysis was turned on, or whose text changed without an analysis.
 *
 * Usage (repository root; DB and OpenAI settings from .env):
 *   node scripts/backfill_review_sentiment.cjs --check
 *       Read-only. Targets per record type, API calls they need, estimated tokens and cost.
 *       Cost needs REVIEW_SENTIMENT_PRICE_INPUT_PER_1M_USD / REVIEW_SENTIMENT_PRICE_OUTPUT_PER_1M_USD
 *       (USD per 1M tokens, from the OpenAI price list); without them only tokens are printed.
 *   node scripts/backfill_review_sentiment.cjs --confirm [--concurrency 2] [--rpm 60] [--types OVERALL,EPISODE]
 *       Analyzes the targets: at most --concurrency at once (default 2, max 4) and --rpm record starts
 *       per minute (default 60). Records whose stored result matches the current text are not
 *       targets, so a stopped run continues where it left off when started again. A failed record
 *       stays a target for the next run. Stops after 10 failures in a row (e.g. provider outage).
 *       Ctrl+C / SIGTERM: in-flight records finish, then the summary is printed.
 *   Background: nohup node scripts/backfill_review_sentiment.cjs --confirm > logs/backfill_review_sentiment.log 2>&1 &
 *
 * Does not need REVIEW_SENTIMENT_ANALYZE_ENABLED; --confirm is the opt-in. Needs OPENAI_API_KEY and
 * OPENAI_TEXT_MODEL (or REVIEW_SENTIMENT_MODEL).
 * Output: one JSON line per progress step and a summary, counts only (no text, user or record IDs).
 */
'use strict';

require('../config/env').loadEnv();

const { createReviewSentimentService, createSentimentClassifier, SOURCES, RECORD_TYPES, MAX_TEXT_LENGTH, INSTRUCTIONS } = require('../services/reviewSentiment');
const { errorCode } = require('../utils/redact');

const PAGE_SIZE = 200;
const MAX_CONSECUTIVE_FAILURES = 10;
const PROGRESS_EVERY = 100;
// Estimates for --check (Korean text is about one token per character or less).
const TOKENS_PER_CHAR = 1;
const PROMPT_TOKENS_PER_CALL = Math.ceil(INSTRUCTIONS.length / 4) + 120;
const OUTPUT_TOKENS_PER_CALL = 150;

const parseArgs = (argv) => {
  const value = (name) => {
    const inline = argv.find((arg) => arg.startsWith(`${name}=`));
    if (inline) return inline.slice(name.length + 1);
    const index = argv.indexOf(name);
    return index < 0 ? null : argv[index + 1] ?? null;
  };
  const integer = (name, fallback, min, max) => {
    const raw = value(name);
    if (raw === null) return fallback;
    if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) throw new Error(`${name} must be an integer between ${min} and ${max}.`);
    return Number(raw);
  };
  const types = (value('--types') || RECORD_TYPES.join(',')).split(',').map((t) => t.trim().toUpperCase()).filter(Boolean);
  if (!types.length || types.some((t) => !RECORD_TYPES.includes(t))) throw new Error(`--types must be a list of ${RECORD_TYPES.join(', ')}.`);
  const check = argv.includes('--check');
  const confirm = argv.includes('--confirm');
  if (check === confirm) throw new Error('Pass exactly one of --check or --confirm.');
  return { check, confirm, types, concurrency: integer('--concurrency', 2, 1, 4), rpm: integer('--rpm', 60, 1, 600) };
};

// Records of one type that need an analysis: not deleted, and no result or a result of another text.
// tableExists false (--check before the migration): every record that is not deleted.
const targetFrom = (type, tableExists = true) => {
  const s = SOURCES[type];
  if (!tableExists) return `FROM ${s.table} r WHERE r.deleted_at IS NULL`;
  return `FROM ${s.table} r
    LEFT JOIN review_text_sentiment rts ON rts.record_type = '${type}' AND rts.record_id = r.${s.id}
    WHERE r.deleted_at IS NULL
      AND (rts.record_id IS NULL OR rts.text_hash <> SHA2(COALESCE(r.${s.text}, ''), 256))`;
};

const tableExists = async (db) => {
  const [[row]] = await db.query(
    "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'review_text_sentiment'",
  );
  return Number(row.n) > 0;
};

// One page of targets of one type (keyset on the record ID).
const pageQuery = (type) => {
  const s = SOURCES[type];
  return `SELECT r.${s.id} AS record_id, r.user_id ${targetFrom(type)} AND r.${s.id} > ? ORDER BY r.${s.id} LIMIT ${PAGE_SIZE}`;
};

const print = (event, details) => console.log(JSON.stringify({ event, at: new Date().toISOString(), ...details }));

const check = async (db, options) => {
  const price = {
    input: Number(process.env.REVIEW_SENTIMENT_PRICE_INPUT_PER_1M_USD),
    output: Number(process.env.REVIEW_SENTIMENT_PRICE_OUTPUT_PER_1M_USD),
  };
  const exists = await tableExists(db);
  const perType = {};
  let calls = 0;
  let chars = 0;
  for (const type of options.types) {
    const text = `r.${SOURCES[type].text}`;
    const [[row]] = await db.query(
      `SELECT COUNT(*) AS targets,
         COALESCE(SUM(CHAR_LENGTH(TRIM(COALESCE(${text}, ''))) <= 2), 0) AS short_texts,
         COALESCE(SUM(CASE WHEN CHAR_LENGTH(TRIM(COALESCE(${text}, ''))) > 2
           THEN LEAST(CHAR_LENGTH(TRIM(${text})), ${MAX_TEXT_LENGTH}) ELSE 0 END), 0) AS chars
       ${targetFrom(type, exists)}`,
    );
    const targets = Number(row.targets);
    const shortTexts = Number(row.short_texts);
    perType[type] = { targets, noCallNone: shortTexts, apiCalls: targets - shortTexts };
    calls += targets - shortTexts;
    chars += Number(row.chars);
  }
  const inputTokens = calls * PROMPT_TOKENS_PER_CALL + Math.ceil(chars * TOKENS_PER_CHAR);
  const outputTokens = calls * OUTPUT_TOKENS_PER_CALL;
  const priced = Number.isFinite(price.input) && Number.isFinite(price.output);
  print('check', {
    tableExists: exists,
    perType,
    apiCalls: calls,
    estimatedInputTokens: inputTokens,
    estimatedOutputTokens: outputTokens,
    estimatedCostUsd: priced ? Math.round(((inputTokens * price.input + outputTokens * price.output) / 1e6) * 10000) / 10000 : null,
    costNote: priced ? 'estimate; output includes an allowance for reasoning tokens' : 'set REVIEW_SENTIMENT_PRICE_INPUT_PER_1M_USD and REVIEW_SENTIMENT_PRICE_OUTPUT_PER_1M_USD for a cost',
    estimatedMinutesAtRpm: Math.ceil((Object.values(perType).reduce((sum, t) => sum + t.targets, 0)) / options.rpm),
  });
};

const run = async (db, options) => {
  if (!createSentimentClassifier().configured()) throw Object.assign(new Error('not configured'), { code: 'REVIEW_SENTIMENT_NOT_CONFIGURED' });
  if (!(await tableExists(db))) throw Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
  const service = createReviewSentimentService({ db, warn: () => {} });
  const counts = { processed: 0, analyzed: 0, noCallNone: 0, unchanged: 0, deletedOrChanged: 0, failed: 0, labels: { POS: 0, NEG: 0, MIXED: 0, NONE: 0 }, failureCodes: {} };
  let stopping = false;
  let stopReason = null;
  const stop = (reason) => { if (!stopping) { stopping = true; stopReason = reason; } };
  process.once('SIGINT', () => stop('SIGINT'));
  process.once('SIGTERM', () => stop('SIGTERM'));

  const minIntervalMs = 60000 / options.rpm;
  let nextStart = 0;
  const throttle = async () => {
    const now = Date.now();
    const wait = Math.max(0, nextStart - now);
    nextStart = Math.max(now, nextStart) + minIntervalMs;
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
  };
  let consecutiveFailures = 0;

  const handle = async (type, row) => {
    await throttle();
    if (stopping) return;
    try {
      const result = await service.analyzeRecord({ recordType: type, recordId: row.record_id, userId: row.user_id });
      consecutiveFailures = 0;
      if (result.outcome === 'ANALYZED') counts.analyzed += 1;
      if (result.outcome === 'SHORT') counts.noCallNone += 1;
      if (result.outcome === 'SKIPPED_UNCHANGED') counts.unchanged += 1;
      if (result.outcome === 'SKIPPED_DELETED' || result.outcome === 'SKIPPED_CHANGED') counts.deletedOrChanged += 1;
      if (result.label) counts.labels[result.label] += 1;
    } catch (error) {
      counts.failed += 1;
      consecutiveFailures += 1;
      const code = error?.code && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code) ? error.code : errorCode(error);
      counts.failureCodes[code] = (counts.failureCodes[code] || 0) + 1;
      if (code === 'ER_NO_SUCH_TABLE') stop('TABLE_MISSING');
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) stop('TOO_MANY_FAILURES');
    }
    counts.processed += 1;
    if (counts.processed % PROGRESS_EVERY === 0) print('progress', counts);
  };

  for (const type of options.types) {
    let lastId = 0;
    while (!stopping) {
      const [rows] = await db.query(pageQuery(type), [lastId]);
      if (!rows.length) break;
      lastId = rows[rows.length - 1].record_id;
      let index = 0;
      const worker = async () => {
        while (!stopping && index < rows.length) {
          const row = rows[index];
          index += 1;
          await handle(type, row);
        }
      };
      await Promise.all(Array.from({ length: options.concurrency }, worker));
    }
    if (stopping) break;
  }
  print('done', { ...counts, stopped: stopReason });
  if (stopReason === 'TOO_MANY_FAILURES' || stopReason === 'TABLE_MISSING') process.exitCode = 1;
};

const main = async () => {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }
  const db = require('../config/db');
  try {
    if (options.check) await check(db, options);
    else await run(db, options);
  } catch (error) {
    print('error', { code: error?.code && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code) ? error.code : errorCode(error) });
    process.exitCode = 1;
  } finally {
    await db.end().catch(() => {});
  }
};

if (require.main === module) main();

module.exports = { parseArgs, targetFrom, pageQuery, check };
