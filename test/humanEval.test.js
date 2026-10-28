const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../tools/human-eval/evalCore');
const { run } = require('../tools/human-eval/aggregate');

// tools/human-eval: sample/result validation, blind assignment, precision and agreement.
const sample = () => JSON.parse(JSON.stringify(require('../tools/human-eval/sample.example.json')));
const result = (evaluator, labels, extra = {}) => ({
  kind: core.RESULT_KIND, formatVersion: 1, sampleId: 'example-story-policy', evaluator, savedAt: '2026-10-27T00:00:00.000Z',
  assignments: core.assignmentsFor(sample(), evaluator),
  ratings: Object.entries(labels).map(([k, label]) => { const [itemId, contentId] = k.split('|'); return { itemId, contentId, label, note: '' }; }),
  itemNotes: {},
  ...extra,
});

test('the shipped example sample is valid; broken samples are explained', () => {
  assert.deepEqual(core.validateSample(sample()), []);
  const broken = sample();
  broken.policies = ['B', 'B'];
  broken.items[0].candidatesByPolicy.B.push({ contentId: '11', title: 'dup' });
  delete broken.items[1].candidatesByPolicy.C;
  const errors = core.validateSample(broken).join('\n');
  assert.match(errors, /policies는 서로 다른 이름/);
  assert.match(errors, /contentId 11가 중복/);
  const missing = sample();
  delete missing.items[1].candidatesByPolicy.C;
  assert.match(core.validateSample(missing).join('\n'), /candidatesByPolicy\.C가 배열이 아닙니다/);
  const scored = sample();
  scored.items[0].candidatesByPolicy.B[0].score = 2;
  assert.match(core.validateSample(scored).join('\n'), /score는 0~1/);
});

test('blind assignment: letters map to every policy once, stable per evaluator, differs across evaluators', () => {
  const s = sample();
  const a = core.assignmentsFor(s, '평가자1');
  assert.deepEqual(core.assignmentsFor(s, '평가자1'), a);
  for (const mapping of Object.values(a)) {
    assert.deepEqual(Object.keys(mapping).sort(), ['A', 'B', 'C']);
    assert.deepEqual(Object.values(mapping).sort(), ['B', 'C', 'D']);
  }
  const many = { ...s, items: Array.from({ length: 30 }, (_, i) => ({ ...s.items[0], itemId: `q${i}` })) };
  const x = core.assignmentsFor(many, '평가자1');
  const y = core.assignmentsFor(many, '평가자2');
  assert.ok(Object.keys(x).some((id) => JSON.stringify(x[id]) !== JSON.stringify(y[id])));
  assert.ok(new Set(Object.values(x).map((m) => m.A)).size > 1, 'letter A is not always the same policy');
});

test('precision per policy counts each policy slot; a candidate shared by policies counts for each', () => {
  const s = sample();
  const report = core.aggregate(s, [result('r1', {
    'q001|11': 'RELEVANT', 'q001|12': 'NOT_RELEVANT', 'q001|13': 'RELEVANT', 'q001|14': 'UNSURE',
    'q002|21': 'RELEVANT', 'q002|22': 'NOT_RELEVANT',
  })]);
  const by = Object.fromEntries(report.policies.map((p) => [p.policy, p]));
  assert.deepEqual([by.B.RELEVANT, by.B.slots], [2, 3]); // 11, 12, 21
  assert.deepEqual([by.C.RELEVANT, by.C.slots], [2, 3]); // 11 (shared), 13, 22
  assert.deepEqual([by.D.RELEVANT, by.D.UNSURE, by.D.slots], [0, 1, 1]);
  assert.equal(by.B.precision, 2 / 3);
  assert.equal(report.agreement, null, 'one rater: no agreement');
  assert.deepEqual(report.items[0].relevantByPolicy, { B: 1, C: 2, D: 0 });
});

test('agreement: Cohen and Fleiss kappa against hand-computed values; unrated units are left out', () => {
  // Two raters, 4 units: agree on 3 (R,R,N), differ on 1 (U vs N).
  const pairs = [['RELEVANT', 'RELEVANT'], ['RELEVANT', 'RELEVANT'], ['NOT_RELEVANT', 'NOT_RELEVANT'], ['UNSURE', 'NOT_RELEVANT']];
  // po = .75; pe = .5*.5 + .25*0 + .25*.5 = .375; kappa = .375/.625 = .6
  assert.ok(Math.abs(core.cohenKappa(pairs) - 0.6) < 1e-12);
  assert.ok(Math.abs(core.fleissKappa([['RELEVANT', 'RELEVANT'], ['NOT_RELEVANT', 'NOT_RELEVANT']]) - 1) < 1e-12);
  assert.equal(core.cohenKappa([['RELEVANT', 'RELEVANT']]), null, 'one category only: undefined');

  const s = sample();
  const r1 = result('r1', { 'q001|11': 'RELEVANT', 'q001|12': 'RELEVANT', 'q001|13': 'NOT_RELEVANT', 'q001|14': 'UNSURE', 'q002|21': 'RELEVANT' });
  const r2 = result('r2', { 'q001|11': 'RELEVANT', 'q001|12': 'RELEVANT', 'q001|13': 'NOT_RELEVANT', 'q001|14': 'NOT_RELEVANT' });
  const { agreement } = core.aggregate(s, [r1, r2]);
  assert.equal(agreement.units, 4, 'q002|21 rated by r1 only');
  assert.equal(agreement.percentAgreement, 0.75);
  assert.ok(Math.abs(agreement.pairwise[0].cohenKappa - 0.6) < 1e-12);
});

test('results: wrong sample or assignments are rejected; the latest file per evaluator wins', () => {
  const s = sample();
  assert.match(core.validateResult({ ...result('r1', {}), sampleId: 'other' }, s).join(), /sampleId가 다릅니다/);
  const bad = result('r1', { 'q001|99': 'RELEVANT' });
  bad.assignments.q001 = { A: 'B', B: 'B', C: 'X' };
  const errors = core.validateResult(bad, s).join('\n');
  assert.match(errors, /assignments\.q001가 표본 정책과 맞지 않습니다/);
  assert.match(errors, /후보가 아닌 작품 99/);
  const older = result('r1', { 'q001|11': 'NOT_RELEVANT' }, { savedAt: '2026-10-26T00:00:00.000Z' });
  const newer = result('r1', { 'q001|11': 'RELEVANT' }, { savedAt: '2026-10-27T00:00:00.000Z' });
  const report = core.aggregate(s, [newer, older]);
  assert.deepEqual(report.evaluators, ['r1']);
  assert.equal(report.policies[0].RELEVANT, 1);
});

test('aggregate.js prints precision and agreement and skips invalid files', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'human-eval-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, body) => { const file = path.join(dir, name); fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body)); return file; };
  const samplePath = write('sample.json', sample());
  const a = write('a.json', result('r1', { 'q001|11': 'RELEVANT', 'q001|12': 'NOT_RELEVANT' }));
  const b = write('b.json', result('r2', { 'q001|11': 'RELEVANT', 'q001|12': 'UNSURE' }));
  const wrong = write('wrong.json', { ...result('r3', {}), sampleId: 'other' });
  const junk = write('junk.json', '{not json');
  const lines = [];
  assert.equal(run([samplePath, a, b, wrong, junk], (line) => lines.push(line), () => {}), 0);
  const text = lines.join('\n');
  assert.match(text, /평가자 2명: r1, r2/);
  assert.match(text, /제외한 파일 wrong\.json: sampleId가 다릅니다/);
  assert.match(text, /제외한 파일 junk\.json: JSON을 읽을 수 없습니다/);
  assert.match(text, /B: 50\.0% \(2\/4\)/);
  assert.match(text, /- r1: 50\.0% \(1\/2\)/);
  assert.match(text, /r1 × r2: 단위 2개, 일치 50\.0%/);

  const json = [];
  run([samplePath, a, '--json'], (line) => json.push(line), () => {});
  assert.equal(JSON.parse(json.join('')).policies.length, 3);
  assert.equal(run([samplePath], () => {}, () => {}), 2, 'usage');
});
