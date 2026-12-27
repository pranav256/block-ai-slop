/** Lock down the original model's decisions while its representation changes. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const baseline = process.argv[2] || 'f8a41ebe37f295d27aabdb10dc3d5f729d08bcfa';
const baselineDirectory = fs.existsSync(path.join(baseline, 'manifest.json'));
function source(file, original) {
  if (original && !baselineDirectory) return execFileSync('git', ['show', `${baseline}:${file}`], { encoding: 'utf8' });
  return fs.readFileSync(original ? path.join(baseline, file) : file, 'utf8');
}
function load(original) {
  const sandbox = { window: {}, console };
  vm.createContext(sandbox);
  for (const name of ['textNormalization', 'trainingData', 'semanticEngine', 'scoringEngine']) {
    const file = `content/engines/${name}.js`;
    vm.runInContext(source(file, original), sandbox);
  }
  sandbox.window.NoSlopSemantic.initializeDefaults();
  return sandbox.window;
}
const old = load(true), current = load(false);
const phrases = [
  ...current.NoSlopTrainingData.positive, ...current.NoSlopTrainingData.negative,
  'Every frame generated using Kling', 'A walk in the forest filmed on my phone',
  'एआई से बनाया गया एक वीडियो', 'Une œuvre créée sans intelligence artificielle',
  'АІ-generated city café #ＡＩｖｉｄｅｏ', '日本語の動画と音楽', '🎥 🌲 Nature walk',
];
let checked = 0;
for (let i = 0; i < 400; i++) {
  const text = `${phrases[i % phrases.length]} ${phrases[(i * 17 + 11) % phrases.length]} ${i}`;
  const before = old.NoSlopSemantic.vectorize(text), after = current.NoSlopSemantic.vectorize(text);
  assert.equal(after.size, before.size, 'Do not drop hashed features');
  for (const [bucket, weight] of before) assert.ok(Math.abs(after.get(bucket) - weight) < 1e-12, `Feature ${bucket}`);
  const meta = { title: text, snippet: phrases[(i * 7) % phrases.length] };
  const a = old.NoSlopSemantic.predict(meta), b = current.NoSlopSemantic.predict(meta);
  assert.ok(Math.abs(a.score - b.score) < 1e-12, 'Preserve model scores');
  assert.equal(JSON.stringify(b.evidence), JSON.stringify(a.evidence));
  for (const sensitivityThreshold of [0.35, 0.50, 0.65]) {
    assert.equal(current.NoSlopScoring.calculateScore(meta, { sensitivityThreshold }).isBlocked,
      old.NoSlopScoring.calculateScore(meta, { sensitivityThreshold }).isBlocked);
    checked++;
  }
}
function metadataExtractor(original) {
  const noop = () => {};
  const sandbox = vm.createContext({ window: { addEventListener: noop }, console,
    chrome: { runtime: { getManifest: () => ({ permissions: ['offscreen'] }), onMessage: { addListener: noop } }, storage: { onChanged: { addListener: noop } } },
    document: { body: null, addEventListener: noop }, IntersectionObserver: class {}, MutationObserver: class {},
    setTimeout: noop, clearTimeout: noop });
  const content = source('content/content.js', original);
  assert.ok(content.includes('\n  loadSettings();'));
  vm.runInContext(content.replace('\n  loadSettings();', '\n  window.extract = extractMetadata;'), sandbox);
  return sandbox.window.extract;
}
const beforeExtract = metadataExtractor(true), afterExtract = metadataExtractor(false);
const values = ['', '   ', 'Short title', 'A longer title & accessibility text'];
for (let i = 0; i < 4096; i++) {
  let digits = i >> 2;
  const next = () => { const value = values[digits & 3]; digits >>= 2; return value; };
  const text = next(), title = next(), aria = next(), linkTitle = next(), linkAria = next();
  const titleNode = { textContent: text, getAttribute: name => name === 'title' ? title : aria };
  const linkNode = { getAttribute: name => name === 'title' ? linkTitle : name === 'aria-label' ? linkAria : '/watch?v=fixture0001' };
  const card = { querySelector: selector => selector.startsWith('#video-title,') ? (i & 1 ? titleNode : null)
    : selector.startsWith('a[href*=') ? (i & 2 ? linkNode : null) : null,
    querySelectorAll: () => [], matches: () => false, closest: () => null };
  const before = beforeExtract(card), after = afterExtract(card);
  delete before.thumbnailImg;
  delete before.cardText; // Historical full-card text is no longer a filtering input.
  assert.equal(JSON.stringify(after), JSON.stringify(before), `Metadata precedence case ${i}`);
}
console.log(`PASS: identical feature weights, model evidence, ${checked} filtering decisions and 4096 metadata cases against ${baselineDirectory ? path.basename(baseline) : baseline.slice(0,7)}.`);
