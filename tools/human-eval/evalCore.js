// Shared by index.html (browser, window.HumanEval) and aggregate.js (Node). No dependencies.
// Formats: docs/HUMAN_EVAL_FORMAT.md.
(function factory(root, build) {
  if (typeof module === 'object' && module.exports) module.exports = build();
  else root.HumanEval = build();
}(typeof self !== 'undefined' ? self : this, () => {
  const SAMPLE_KIND = 'litcut-human-eval-sample';
  const RESULT_KIND = 'litcut-human-eval-result';
  const LABELS = ['RELEVANT', 'UNSURE', 'NOT_RELEVANT'];
  const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
  const ID_PATTERN = /^[A-Za-z0-9._-]+$/;

  const isText = (value) => typeof value === 'string' && value.trim() !== '';
  const isId = (value, max) => typeof value === 'string' && value.length <= max && ID_PATTERN.test(value);

  // Problems in a sample file, as Korean sentences ([] when valid).
  const validateSample = (sample) => {
    const errors = [];
    if (!sample || typeof sample !== 'object') return ['표본이 JSON 객체가 아닙니다.'];
    if (sample.kind !== SAMPLE_KIND) errors.push(`kind가 "${SAMPLE_KIND}"가 아닙니다.`);
    if (sample.formatVersion !== 1) errors.push('formatVersion이 1이 아닙니다.');
    if (!isId(sample.sampleId, 80)) errors.push('sampleId가 없거나 형식이 맞지 않습니다(영문·숫자·-_., 80자 이하).');
    const policies = Array.isArray(sample.policies) ? sample.policies : [];
    if (policies.length < 2 || policies.length > LETTERS.length || !policies.every((p) => isText(p))
      || new Set(policies).size !== policies.length) errors.push('policies는 서로 다른 이름 2~6개여야 합니다.');
    const topK = sample.topK === undefined ? 5 : sample.topK;
    if (!Number.isInteger(topK) || topK < 1) errors.push('topK는 1 이상의 정수여야 합니다.');
    if (!Array.isArray(sample.items) || !sample.items.length) {
      errors.push('items가 비어 있습니다.');
      return errors;
    }
    const itemIds = new Set();
    sample.items.forEach((item, index) => {
      const where = `items[${index}]`;
      if (!isId(item?.itemId, 40)) errors.push(`${where}.itemId 형식이 맞지 않습니다.`);
      else if (itemIds.has(item.itemId)) errors.push(`${where}.itemId "${item.itemId}"가 중복입니다.`);
      else itemIds.add(item.itemId);
      if (!isText(item?.anchor?.contentId) || !isText(item?.anchor?.title)) errors.push(`${where}.anchor에 contentId(문자열)·title이 필요합니다.`);
      const byPolicy = item?.candidatesByPolicy;
      for (const policy of policies) {
        const list = byPolicy?.[policy];
        if (!Array.isArray(list)) { errors.push(`${where}.candidatesByPolicy.${policy}가 배열이 아닙니다.`); continue; }
        if (Number.isInteger(topK) && list.length > topK) errors.push(`${where}.candidatesByPolicy.${policy}가 topK(${topK})개를 넘습니다.`);
        const seen = new Set();
        list.forEach((candidate, rank) => {
          if (!isText(candidate?.contentId) || !isText(candidate?.title)) errors.push(`${where}.${policy}[${rank}]에 contentId(문자열)·title이 필요합니다.`);
          else if (seen.has(candidate.contentId)) errors.push(`${where}.${policy}에 contentId ${candidate.contentId}가 중복입니다.`);
          else seen.add(candidate.contentId);
          if (candidate?.score !== undefined && (typeof candidate.score !== 'number' || candidate.score < 0 || candidate.score > 1)) {
            errors.push(`${where}.${policy}[${rank}].score는 0~1 숫자여야 합니다.`);
          }
        });
      }
      for (const key of Object.keys(byPolicy || {})) {
        if (!policies.includes(key)) errors.push(`${where}.candidatesByPolicy에 policies에 없는 "${key}"가 있습니다.`);
      }
    });
    return errors;
  };

  // FNV-1a 32 bit, then a small PRNG: the same evaluator and sample always get the same order.
  const hash = (text) => {
    let value = 0x811c9dc5;
    for (const char of String(text)) {
      value ^= char.codePointAt(0);
      value = Math.imul(value, 0x01000193) >>> 0;
    }
    return value;
  };
  const shuffled = (list, seed) => {
    const out = [...list];
    let state = hash(seed) || 1;
    for (let i = out.length - 1; i > 0; i -= 1) {
      state ^= state << 13; state >>>= 0;
      state ^= state >>> 17;
      state ^= state << 5; state >>>= 0;
      const j = state % (i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  // { itemId: { A: policy, B: policy, ... } }, shuffled per item, evaluator and sample.
  const assignmentsFor = (sample, evaluator) => Object.fromEntries(sample.items.map((item) => {
    const order = shuffled(sample.policies, `${sample.sampleId}|${evaluator}|${item.itemId}`);
    return [item.itemId, Object.fromEntries(order.map((policy, i) => [LETTERS[i], policy]))];
  }));

  // Problems in a result file against its sample ([] when usable).
  const validateResult = (result, sample) => {
    const errors = [];
    if (!result || result.kind !== RESULT_KIND || result.formatVersion !== 1) return ['결과 파일 형식(kind/formatVersion)이 맞지 않습니다.'];
    if (result.sampleId !== sample.sampleId) errors.push(`sampleId가 다릅니다(결과 ${result.sampleId}, 표본 ${sample.sampleId}).`);
    if (!isText(result.evaluator)) errors.push('evaluator가 없습니다.');
    const items = new Map(sample.items.map((item) => [item.itemId, item]));
    for (const [itemId, mapping] of Object.entries(result.assignments || {})) {
      if (!items.has(itemId)) { errors.push(`assignments에 표본에 없는 항목 ${itemId}가 있습니다.`); continue; }
      const policies = Object.values(mapping || {});
      if (policies.length !== sample.policies.length || !sample.policies.every((p) => policies.includes(p))) {
        errors.push(`assignments.${itemId}가 표본 정책과 맞지 않습니다.`);
      }
    }
    for (const rating of Array.isArray(result.ratings) ? result.ratings : []) {
      const item = items.get(rating?.itemId);
      if (!item) { errors.push(`ratings에 표본에 없는 항목 ${rating?.itemId}가 있습니다.`); continue; }
      const known = sample.policies.some((p) => item.candidatesByPolicy[p].some((c) => c.contentId === rating.contentId));
      if (!known) errors.push(`ratings에 ${rating.itemId}의 후보가 아닌 작품 ${rating.contentId}가 있습니다.`);
      if (!LABELS.includes(rating.label)) errors.push(`ratings의 label "${rating.label}"이 올바르지 않습니다.`);
    }
    return errors;
  };

  const ratingKey = (itemId, contentId) => `${itemId}|${contentId}`;
  const ratio = (part, whole) => (whole ? part / whole : null);

  const cohenKappa = (pairs) => {
    if (!pairs.length) return null;
    const agree = pairs.filter(([a, b]) => a === b).length / pairs.length;
    const expected = LABELS.reduce((sum, label) => {
      const pa = pairs.filter(([a]) => a === label).length / pairs.length;
      const pb = pairs.filter(([, b]) => b === label).length / pairs.length;
      return sum + pa * pb;
    }, 0);
    return expected === 1 ? null : (agree - expected) / (1 - expected);
  };

  // units: arrays of labels, one per rater (same rater count for every unit).
  const fleissKappa = (units) => {
    if (!units.length) return null;
    const n = units[0].length;
    if (n < 2) return null;
    const totals = Object.fromEntries(LABELS.map((label) => [label, 0]));
    let meanAgreement = 0;
    for (const unit of units) {
      const counts = LABELS.map((label) => unit.filter((value) => value === label).length);
      counts.forEach((count, i) => { totals[LABELS[i]] += count; });
      meanAgreement += (counts.reduce((sum, c) => sum + c * (c - 1), 0)) / (n * (n - 1));
    }
    meanAgreement /= units.length;
    const expected = LABELS.reduce((sum, label) => sum + (totals[label] / (units.length * n)) ** 2, 0);
    return expected === 1 ? null : (meanAgreement - expected) / (1 - expected);
  };

  // results: already validated; the latest file per evaluator name wins.
  const aggregate = (sample, results) => {
    const latest = new Map();
    for (const result of results) {
      const previous = latest.get(result.evaluator);
      if (!previous || String(result.savedAt || '') >= String(previous.savedAt || '')) latest.set(result.evaluator, result);
    }
    const raters = [...latest.values()].map((result) => ({
      evaluator: result.evaluator,
      labels: new Map((result.ratings || []).map((r) => [ratingKey(r.itemId, r.contentId), r.label])),
    }));

    const emptyCounts = () => ({ slots: 0, RELEVANT: 0, UNSURE: 0, NOT_RELEVANT: 0 });
    const policies = sample.policies.map((policy) => {
      const all = emptyCounts();
      const perRater = raters.map((rater) => {
        const counts = emptyCounts();
        for (const item of sample.items) {
          for (const candidate of item.candidatesByPolicy[policy]) {
            const label = rater.labels.get(ratingKey(item.itemId, candidate.contentId));
            if (!label) continue;
            counts.slots += 1; counts[label] += 1;
            all.slots += 1; all[label] += 1;
          }
        }
        return { evaluator: rater.evaluator, ...counts, precision: ratio(counts.RELEVANT, counts.slots) };
      });
      const precisions = perRater.map((r) => r.precision).filter((p) => p !== null);
      return {
        policy,
        ...all,
        precision: ratio(all.RELEVANT, all.slots),
        unsureRate: ratio(all.UNSURE, all.slots),
        notRelevantRate: ratio(all.NOT_RELEVANT, all.slots),
        meanRaterPrecision: precisions.length ? precisions.reduce((a, b) => a + b, 0) / precisions.length : null,
        perRater,
      };
    });

    const items = sample.items.map((item) => ({
      itemId: item.itemId,
      anchorTitle: item.anchor.title,
      relevantByPolicy: Object.fromEntries(sample.policies.map((policy) => {
        const perRater = raters.map((rater) => item.candidatesByPolicy[policy]
          .filter((c) => rater.labels.get(ratingKey(item.itemId, c.contentId)) === 'RELEVANT').length);
        return [policy, perRater.length ? perRater.reduce((a, b) => a + b, 0) / perRater.length : null];
      })),
    }));

    // Agreement over (item, content) units every rater labelled.
    const units = [];
    for (const item of sample.items) {
      const ids = new Set(sample.policies.flatMap((p) => item.candidatesByPolicy[p].map((c) => c.contentId)));
      for (const contentId of ids) {
        const labels = raters.map((rater) => rater.labels.get(ratingKey(item.itemId, contentId)));
        if (labels.every(Boolean)) units.push(labels);
      }
    }
    const pairwise = [];
    for (let a = 0; a < raters.length; a += 1) {
      for (let b = a + 1; b < raters.length; b += 1) {
        const pairs = [];
        for (const [key, label] of raters[a].labels) {
          if (raters[b].labels.has(key)) pairs.push([label, raters[b].labels.get(key)]);
        }
        pairwise.push({
          raters: [raters[a].evaluator, raters[b].evaluator],
          units: pairs.length,
          percentAgreement: ratio(pairs.filter(([x, y]) => x === y).length, pairs.length),
          cohenKappa: cohenKappa(pairs),
        });
      }
    }
    const agreement = raters.length < 2 ? null : {
      units: units.length,
      percentAgreement: ratio(units.filter((labels) => labels.every((l) => l === labels[0])).length, units.length),
      fleissKappa: fleissKappa(units),
      pairwise,
    };

    return { sampleId: sample.sampleId, evaluators: raters.map((r) => r.evaluator), policies, items, agreement };
  };

  return { SAMPLE_KIND, RESULT_KIND, LABELS, LETTERS, validateSample, validateResult, assignmentsFor, aggregate, cohenKappa, fleissKappa, hash };
}));
