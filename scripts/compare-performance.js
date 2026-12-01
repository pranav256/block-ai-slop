/** Run identical uncached scorer workloads in isolated, sequential processes. */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const os = require('node:os');

const baseline = process.argv[2];
if (!baseline || !fs.existsSync(path.join(baseline, 'manifest.json'))) throw new Error('Usage: node scripts/compare-performance.js <frozen-baseline-directory> [result.json]');
const script = path.join(__dirname, 'benchmark-performance.js');
const candidate = path.resolve(__dirname, '..');
const runs = { baseline: [], candidate: [] };
for (let round = 0; round < 3; round++) {
  for (const name of round % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
    runs[name].push(JSON.parse(execFileSync(process.execPath, ['--expose-gc', script, '--json'], {
      cwd: name === 'baseline' ? path.resolve(baseline) : candidate, encoding: 'utf8', timeout: 60000,
    })));
  }
}
const median = values => [...values].sort((a,b) => a-b)[Math.floor(values.length / 2)];
const metrics = ['meanMs', 'batchCpuMs', 'steadyHeapMB', 'steadyArrayBuffersMB', 'steadyHeapAndBuffersMB', 'rssDeltaMB'];
const summary = Object.fromEntries(metrics.map(metric => {
  const a = median(runs.baseline.map(run => run[metric])), b = median(runs.candidate.map(run => run[metric]));
  return [metric, { baseline: a, candidate: b, ratio: a / b, reductionPercent: (1 - b / a) * 100 }];
}));
const report = { capturedAt: new Date().toISOString(), platform: process.platform, arch: process.arch,
  cpu: os.cpus()[0]?.model, runtime: process.version, scope: 'Node scorer only, 5,000 unique titles, same 46,884-entry corpus and 125 seeds; all heap and ArrayBuffer deltas included. Not browser process/GPU/network measurements.', summary, runs };
if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(report, null, 2));
