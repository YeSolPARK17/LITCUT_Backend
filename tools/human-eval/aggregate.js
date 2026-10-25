#!/usr/bin/env node
// Combines human evaluation results: per-policy precision (share of RELEVANT) and inter-rater
// agreement. Usage: node tools/human-eval/aggregate.js <sample.json> <result.json>... [--json]
// Formats: docs/HUMAN_EVAL_FORMAT.md.
const fs = require('fs');
const path = require('path');
const { validateSample, validateResult, aggregate } = require('./evalCore');

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
const pct = (value) => (value === null ? '-' : `${(value * 100).toFixed(1)}%`);
const num = (value, digits = 3) => (value === null ? '-' : value.toFixed(digits));

const run = (argv, out = console.log, err = console.error) => {
  const asJson = argv.includes('--json');
  const files = argv.filter((arg) => arg !== '--json');
  if (files.length < 2) {
    err('사용법: node tools/human-eval/aggregate.js <표본.json> <결과.json>... [--json]');
    return 2;
  }
  const sample = readJson(files[0]);
  const sampleErrors = validateSample(sample);
  if (sampleErrors.length) {
    err(`표본 파일 오류(${path.basename(files[0])}):\n- ${sampleErrors.join('\n- ')}`);
    return 1;
  }
  const results = [];
  const skipped = [];
  for (const file of files.slice(1)) {
    let result;
    try {
      result = readJson(file);
    } catch {
      skipped.push({ file: path.basename(file), errors: ['JSON을 읽을 수 없습니다.'] });
      continue;
    }
    const errors = validateResult(result, sample);
    if (errors.length) skipped.push({ file: path.basename(file), errors });
    else results.push(result);
  }
  const report = { ...aggregate(sample, results), skipped };

  if (asJson) {
    out(JSON.stringify(report, null, 2));
    return results.length ? 0 : 1;
  }

  out(`표본 ${report.sampleId} | 평가자 ${report.evaluators.length}명: ${report.evaluators.join(', ') || '-'}`);
  for (const { file, errors } of skipped) out(`! 제외한 파일 ${file}: ${errors.join(' / ')}`);
  out('\n[정책별 정밀도] 관련 있음 / 평가된 칸 (애매함, 관련 없음)');
  for (const p of report.policies) {
    out(`  ${p.policy}: ${pct(p.precision)} (${p.RELEVANT}/${p.slots}) | 애매함 ${pct(p.unsureRate)} | 관련 없음 ${pct(p.notRelevantRate)} | 평가자 평균 ${pct(p.meanRaterPrecision)}`);
    for (const r of p.perRater) out(`      - ${r.evaluator}: ${pct(r.precision)} (${r.RELEVANT}/${r.slots})`);
  }
  out('\n[항목별 관련 있음 수(평가자 평균)]');
  for (const item of report.items) {
    out(`  ${item.itemId} 〈${item.anchorTitle}〉 ${Object.entries(item.relevantByPolicy).map(([p, v]) => `${p}=${v === null ? '-' : v.toFixed(1)}`).join(' ')}`);
  }
  out('\n[평가자 간 일치도]');
  if (!report.agreement) {
    out('  평가자가 2명 이상일 때 계산합니다.');
  } else {
    const a = report.agreement;
    out(`  모두 평가한 단위 ${a.units}개 | 전원 일치 ${pct(a.percentAgreement)} | Fleiss' kappa ${num(a.fleissKappa)}`);
    for (const pair of a.pairwise) out(`  ${pair.raters.join(' × ')}: 단위 ${pair.units}개, 일치 ${pct(pair.percentAgreement)}, Cohen's kappa ${num(pair.cohenKappa)}`);
  }
  return results.length ? 0 : 1;
};

if (require.main === module) process.exitCode = run(process.argv.slice(2));
module.exports = { run };
