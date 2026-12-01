/** Bounded, local nearest-example classifier with positive and human controls. */
(() => {
  'use strict';

  const DIMENSIONS = 8192;
  const imul = Math.imul, sqrt = Math.sqrt, abs = Math.abs, sign = Math.sign;
  const MAX_LEARNED_EXAMPLES = 2000;
  const MAX_PROTOTYPES_PER_LABEL = 256;
  let positive = [], negative = [];
  let positiveCount = 0, negativeCount = 0;
  let sourceSignature = '';
  let basePositive = [], baseNegative = [];
  let feedback = new Map();
  const predictions = new Map();
  const featureWeights = new Float64Array(DIMENSIONS);
  const touched = new Uint16Array(DIMENSIONS);
  const seen = new Uint8Array(DIMENSIONS);
  let index = null;

  function hash(value) {
    let result = 2166136261;
    for (let i = 0; i < value.length; i++) {
      result ^= value.charCodeAt(i);
      result = imul(result, 16777619);
    }
    return result >>> 0;
  }

  function normalize(value) {
    if (window.NoSlopText?.compactText) return window.NoSlopText.compactText(value);
    return String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  }

  function featuresFor(normalized) {
    const text = ` ${normalized} `;
    let count = 0;
    const add = (hashed, weight) => {
      const bucket = hashed & (DIMENSIONS - 1);
      if (!seen[bucket]) { seen[bucket] = 1; touched[count++] = bucket; }
      featureWeights[bucket] += weight;
    };
    if (normalized.length >= 3) {
      const prefixes = [hash('3:'), hash('4:'), hash('5:')];
      const signedPrefix = hash('s:');
      for (let start = 0; start < text.length - 2; start++) {
        let signed = signedPrefix;
        let h3 = prefixes[0], h4 = prefixes[1], h5 = prefixes[2];
        const endLimit = start + 5 < text.length ? start + 5 : text.length;
        for (let end = start; end < endLimit; end++) {
          const code = text.charCodeAt(end);
          signed ^= code; // FNV's odd multiplier preserves the parity used for feature signs.
          h3 = imul(h3 ^ code, 16777619);
          h4 = imul(h4 ^ code, 16777619);
          h5 = imul(h5 ^ code, 16777619);
          const length = end - start + 1;
          if (length >= 3) add(length === 3 ? h3 : length === 4 ? h4 : h5, (signed & 1) ? -0.5 : 0.5);
        }
      }
      const words = normalized.split(' ');
      for (let i = 0; i < words.length; i++) {
        if (words[i].length > 2) add(hash(`w:${words[i]}`), 2);
        if (i) add(hash(`b:${words[i - 1]} ${words[i]}`), 1.5);
      }
    }
    const buckets = touched.slice(0, count);
    const values = new Float64Array(count);
    let norm = 0;
    for (let i = 0; i < count; i++) {
      const bucket = buckets[i], value = featureWeights[bucket];
      const weighted = sign(value) * sqrt(abs(value));
      values[i] = weighted;
      norm += weighted * weighted;
      featureWeights[bucket] = 0;
      seen[bucket] = 0;
    }
    norm = sqrt(norm) || 1;
    for (let i = 0; i < count; i++) values[i] /= norm;
    return { buckets, values };
  }

  function vectorize(value) {
    const { buckets, values } = featuresFor(normalize(value).slice(0, 6000));
    return new Map(Array.from(buckets, (bucket, i) => [bucket, values[i]]));
  }

  function train(text, label) {
    if (typeof text !== 'string') return;
    const normalized = normalize(text).slice(0, 6000);
    if (normalized.length < 3) return;
    const examples = label > 0 ? positive : negative;
    if (label > 0) positiveCount++; else negativeCount++;
    examples.push(normalized);
    if (examples.length > MAX_PROTOTYPES_PER_LABEL) examples.shift();
    index = null;
    predictions.clear();
  }

  function rebuild() {
    positive = []; negative = [];
    index = null;
    positiveCount = 0; negativeCount = 0;
    predictions.clear();
    for (const example of feedback.values()) train(example.text, example.label);
    for (const example of basePositive) train(example, 1);
    for (const example of baseNegative) train(example, -1);
  }

  function initialize(positiveExamples = [], negativeExamples = []) {
    const positives = Array.isArray(positiveExamples) ? positiveExamples.filter(value => typeof value === 'string').slice(-2000) : [];
    const negatives = Array.isArray(negativeExamples) ? negativeExamples.filter(value => typeof value === 'string').slice(-2000) : [];
    const signature = JSON.stringify([positives, negatives]);
    if (signature === sourceSignature) return;
    sourceSignature = signature;
    basePositive = positives;
    baseNegative = negatives;
    rebuild();
  }

  function initializeDefaults() {
    initialize(window.NoSlopTrainingData?.positive || [], window.NoSlopTrainingData?.negative || []);
  }

  function setExamples(examples = []) {
    const next = new Map();
    for (const example of (Array.isArray(examples) ? examples : []).slice(-MAX_LEARNED_EXAMPLES)) {
      if (!example || typeof example.text !== 'string' || ![1, -1].includes(example.label)) continue;
      const text = example.text.slice(0, 6000);
      const key = normalize(text);
      if (!key) continue;
      // The newest explicit correction replaces an older label for identical text.
      next.delete(key);
      next.set(key, { text, label: example.label });
    }
    if (JSON.stringify([...next]) === JSON.stringify([...feedback])) return;
    feedback = next;
    rebuild();
  }

  function learnExamples(examples = []) {
    setExamples([...feedback.values(), ...(Array.isArray(examples) ? examples : [])]);
  }

  function compileIndex() {
    const examples = positive.concat(negative).map(featuresFor);
    const offsets = new Uint32Array(DIMENSIONS + 1);
    for (const example of examples) for (const bucket of example.buckets) offsets[bucket + 1]++;
    for (let i = 1; i < offsets.length; i++) offsets[i] += offsets[i - 1];
    const cursors = offsets.slice();
    const ids = examples.length <= 256 ? new Uint8Array(offsets[DIMENSIONS]) : new Uint16Array(offsets[DIMENSIONS]);
    const weightIds = new Uint32Array(ids.length);
    const uniqueWeights = [], weightLookup = new Map();
    for (let id = 0; id < examples.length; id++) {
      const { buckets, values } = examples[id];
      for (let i = 0; i < buckets.length; i++) {
        const at = cursors[buckets[i]]++;
        ids[at] = id;
        if (!weightLookup.has(values[i])) {
          weightLookup.set(values[i], uniqueWeights.length);
          uniqueWeights.push(values[i]);
        }
        weightIds[at] = weightLookup.get(values[i]);
      }
    }
    index = { offsets, ids, weights: Float64Array.from(uniqueWeights),
      weightIds: uniqueWeights.length <= 65536 ? Uint16Array.from(weightIds) : weightIds,
      dots: new Float64Array(examples.length) };
  }

  function nearest(dots, start, count) {
    const top = [0, 0, 0];
    for (let i = start; i < start + count; i++) {
      const dot = Math.max(0, Math.min(1, dots[i]));
      if (dot > top[0]) { top[2] = top[1]; top[1] = top[0]; top[0] = dot; }
      else if (dot > top[1]) { top[2] = top[1]; top[1] = dot; }
      else if (dot > top[2]) top[2] = dot;
    }
    return top[0] * 0.75 + (top[0] + top[1] + top[2]) / Math.max(1, Math.min(3, count)) * 0.25;
  }

  function predict(meta = {}) {
    const text = [...new Set([meta.fullUntruncatedTitle || meta.title || '', meta.snippet || '', meta.scriptText || ''])].join(' ').slice(0, 6000);
    const key = normalize(text);
    if (predictions.has(key)) return predictions.get(key);
    const { buckets, values } = featuresFor(key.slice(0, 6000));
    if (!index) compileIndex();
    const { offsets, ids, weights, weightIds, dots } = index;
    dots.fill(0);
    for (let i = 0; i < buckets.length; i++) {
      for (let at = offsets[buckets[i]]; at < offsets[buckets[i] + 1]; at++) {
        dots[ids[at]] += values[i] * weights[weightIds[at]];
      }
    }
    const positiveSimilarity = nearest(dots, 0, positive.length);
    const negativeSimilarity = nearest(dots, positive.length, negative.length);
    const margin = positiveSimilarity - negativeSimilarity;
    const enoughEvidence = positiveCount >= 8 && negativeCount >= 1 && positiveSimilarity >= 0.38 && margin >= 0.10;
    const rawScore = Math.min(0.88, Math.max(0, 0.35 + margin * 0.85 + Math.max(0, positiveSimilarity - 0.45) * 0.35));
    const result = {
      score: enoughEvidence ? rawScore : 0,
      rawScore,
      isTrained: positiveCount >= 8 && negativeCount >= 1,
      reasons: enoughEvidence ? ['Learned video-text similarity'] : [],
      evidence: {
        positiveSimilarity: Number(positiveSimilarity.toFixed(3)),
        negativeSimilarity: Number(negativeSimilarity.toFixed(3)),
        margin: Number(margin.toFixed(3))
      }
    };
    if (predictions.size >= 256) predictions.delete(predictions.keys().next().value);
    predictions.set(key, result);
    return result;
  }

  window.NoSlopSemantic = {
    initialize, initializeDefaults, learnExamples, setExamples, train, predict, vectorize, normalize,
    getModelStats: () => ({ positiveCount, negativeCount, dimensions: DIMENSIONS, feedbackCount: feedback.size, prototypes: positive.length + negative.length })
  };
})();
