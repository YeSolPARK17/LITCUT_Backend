/*
 * Read-only report of review_text_sentiment (services/reviewSentiment.js). Writes nothing.
 *
 * Usage (repository root; DB settings from .env): node scripts/check_review_sentiment.cjs
 *
 * Prints one JSON line, counts only (no text, user or record IDs):
 *   current        per record type and label: results that match the record's current text
 *                  (record not deleted, text_hash = SHA-256 of the text); lowConfidence = below
 *                  REVIEW_SENTIMENT_MIN_CONFIDENCE (the seed rules treat those as NONE)
 *   stale          results whose record was deleted or whose text changed since (ignored by readers)
 *   iconVsText     overall reviews and episode records WITH an emotion icon and a current text
 *                  result at or above the threshold: icon kind (services/seedEligibility.js
 *                  classifyRecord) against the text label. opposite = icon POS vs text NEG, or icon
 *                  NEG vs text POS; oppositeRatio = opposite / compared.
 *   agreement      records whose icon kind is POS or NEG and whose text label is POS/NEG/MIXED at or
 *                  above the threshold: agree = text label equals the icon kind;
 *                  agreementPct = agree / compared x 100 (one decimal), per type and in total.
 *   textOnlyRecords overall/episode records without an icon whose current result is POS/NEG/MIXED at
 *                  or above the threshold: the records the seed rules use when
 *                  REVIEW_SENTIMENT_USE_IN_RECO=true.
 *   iconOverride   records the icon override rule changes when REVIEW_SENTIMENT_OVERRIDE_ICON=true
 *                  (shown whether the flag is on or not): icon kind POS and current text NEG at or above
 *                  REVIEW_SENTIMENT_OVERRIDE_MIN_CONFIDENCE -> MIXED. records per type and in total,
 *                  contents = distinct contents with at least one such record.
 */
'use strict';

require('../config/env').loadEnv();

const { SOURCES, RECORD_TYPES, readConfig } = require('../services/reviewSentiment');
const { classifyRecord, effectiveLabel, RECORD_KIND } = require('../services/seedEligibility');
const { errorCode } = require('../utils/redact');

const EMOTION_TABLES = Object.freeze({
  OVERALL: { table: 'overall_review_emotion', id: 'overall_review_id' },
  EPISODE: { table: 'episode_record_emotion', id: 'episode_record_id' },
});

const currentJoin = (type) => {
  const s = SOURCES[type];
  return `FROM review_text_sentiment rts
    INNER JOIN ${s.table} r ON r.${s.id} = rts.record_id AND r.user_id = rts.user_id AND r.deleted_at IS NULL
      AND rts.text_hash = SHA2(COALESCE(r.${s.text}, ''), 256)
    WHERE rts.record_type = '${type}'`;
};

// db / env injectable for tests; the CLI uses config/db and process.env.
const main = async ({ db = require('../config/db'), env = process.env } = {}) => {
  const { minConfidence, overrideIcon, overrideMinConfidence } = readConfig(env);
  try {
    const [[exists]] = await db.query(
      "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'review_text_sentiment'",
    );
    if (!Number(exists.n)) {
      console.log(JSON.stringify({ tableExists: false }));
      return;
    }
    const report = { tableExists: true, minConfidence, current: {}, stale: 0, iconVsText: {}, textOnlyRecords: {} };
    let currentTotal = 0;
    for (const type of RECORD_TYPES) {
      const [rows] = await db.query(
        `SELECT rts.label, COUNT(*) AS n, SUM(rts.confidence IS NULL OR rts.confidence < ?) AS low
         ${currentJoin(type)} GROUP BY rts.label`,
        [minConfidence],
      );
      report.current[type] = Object.fromEntries(rows.map((row) => [row.label, { count: Number(row.n), lowConfidence: Number(row.low) }]));
      currentTotal += rows.reduce((sum, row) => sum + Number(row.n), 0);
    }
    const [[all]] = await db.query('SELECT COUNT(*) AS n FROM review_text_sentiment');
    report.stale = Number(all.n) - currentTotal;

    report.iconOverride = { enabled: overrideIcon, overrideMinConfidence };
    const overrideContents = new Set();
    let overrideTotal = 0;
    const agreementTotal = { compared: 0, agree: 0 };
    const pct = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);
    report.agreement = {};
    for (const type of Object.keys(EMOTION_TABLES)) {
      const e = EMOTION_TABLES[type];
      let rows;
      try {
        [rows] = await db.query(
          `SELECT r.content_id, rts.label, rts.confidence,
             (SELECT GROUP_CONCAT(x.emotion_id) FROM ${e.table} x WHERE x.${e.id} = rts.record_id) AS emotion_ids
           ${currentJoin(type)}`,
        );
      } catch (error) {
        if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
        rows = [];
      }
      const icon = { compared: 0, same: 0, opposite: 0, other: 0 };
      const agreement = { iconPos: { compared: 0, agree: 0 }, iconNeg: { compared: 0, agree: 0 } };
      const textOnly = { POS: 0, NEG: 0, MIXED: 0 };
      let overridden = 0;
      for (const row of rows) {
        const label = effectiveLabel(row.label, row.confidence, minConfidence);
        const emotionIds = row.emotion_ids ? String(row.emotion_ids).split(',').map(Number) : [];
        if (!emotionIds.length) {
          if (label !== 'NONE') textOnly[label] += 1;
          continue;
        }
        const kind = classifyRecord(emotionIds);
        if (kind === RECORD_KIND.POS && effectiveLabel(row.label, row.confidence, overrideMinConfidence) === 'NEG') {
          overridden += 1;
          overrideContents.add(String(row.content_id));
        }
        if (label === 'NONE') continue;
        if (kind === RECORD_KIND.POS || kind === RECORD_KIND.NEG) {
          const bucket = agreement[kind === RECORD_KIND.POS ? 'iconPos' : 'iconNeg'];
          bucket.compared += 1;
          if (label === kind) bucket.agree += 1;
        }
        icon.compared += 1;
        if ((kind === RECORD_KIND.POS && label === 'NEG') || (kind === RECORD_KIND.NEG && label === 'POS')) icon.opposite += 1;
        else if (kind === label) icon.same += 1;
        else icon.other += 1;
      }
      report.iconVsText[type] = { ...icon, oppositeRatio: icon.compared ? Math.round((icon.opposite / icon.compared) * 1000) / 1000 : null };
      report.textOnlyRecords[type] = textOnly;
      report.iconOverride[type] = overridden;
      overrideTotal += overridden;
      const compared = agreement.iconPos.compared + agreement.iconNeg.compared;
      const agree = agreement.iconPos.agree + agreement.iconNeg.agree;
      agreementTotal.compared += compared;
      agreementTotal.agree += agree;
      report.agreement[type] = {
        iconPos: { ...agreement.iconPos, agreementPct: pct(agreement.iconPos.agree, agreement.iconPos.compared) },
        iconNeg: { ...agreement.iconNeg, agreementPct: pct(agreement.iconNeg.agree, agreement.iconNeg.compared) },
        compared,
        agree,
        agreementPct: pct(agree, compared),
      };
    }
    report.agreement.total = { ...agreementTotal, agreementPct: pct(agreementTotal.agree, agreementTotal.compared) };
    report.iconOverride.records = overrideTotal;
    report.iconOverride.contents = overrideContents.size;
    console.log(JSON.stringify(report));
  } catch (error) {
    console.log(JSON.stringify({ error: errorCode(error) }));
    process.exitCode = 1;
  } finally {
    await db.end().catch(() => {});
  }
};

if (require.main === module) main();

module.exports = { main };
