/** Native extension resource sampling; real button by default, explicit native fallback. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { CDPClient, browserPath, pause, root } = require('./cdp-benchmark');

const temp = process.platform === 'win32' ? path.join(os.homedir(), 'AppData/Local/Temp/opencode') : os.tmpdir();
const reportFile = process.argv[2];
const native = process.argv.includes('--native');
assert.ok(reportFile, 'Usage: node scripts/benchmark-media.js <fresh-report.json> [--native]');
assert.ok(!fs.existsSync(reportFile), 'Refusing to overwrite a resource report.');
const profile = fs.mkdtempSync(path.join(temp, 'noslop-check-resources-'));
const markerFile = path.join(profile, 'phase.json');
const samplesFile = path.resolve(reportFile).replace(/\.json$/, '') + '.samples.jsonl';
const report = { recordedAt: new Date().toISOString(), status: 'started', runs: [], checkpoints: [],
  browserPath, node: process.version, cpu: os.cpus()[0]?.model, logicalCores: os.cpus().length, samplesFile,
  scope: 'Native extension in a fresh Chromium profile on real YouTube; no request interception. Invocation is recorded separately. Whole task-browser tree sampled every 200 ms; RSS sums may double-count shared pages, private bytes are Windows process commit. CPU includes page/browser/renderers/GPU-process work and excludes test runner/sampler. Not isolated model CPU or accuracy qualification. GPU VRAM and power/temperature not measured.',
  invocation: native ? 'Native inspector function used by the extension message handler; button UI bypassed and unqualified.' : 'Actual card click handler',
  testControls: 'One live NASA search; existing metadata is cached before measurement. Delete only the selected in-memory media result between three noncached scans, retaining HTTP/model caches and offscreen reuse. Repeat clicks do not delete cached results. No playback/seek/autoplay overrides.' };
let browser, sampler, page, worker, browserClient, extensionOrigin;
let samplerExit;
const mark = phase => fs.writeFileSync(markerFile, JSON.stringify({ phase, timeMs: Date.now() }));
const save = () => fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n', 'utf8');

async function waitFor(predicate, label, milliseconds = 15000) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await pause(100);
  }
  throw new Error(`Timed out: ${label}`);
}

async function state() {
  return page.evaluate(`(() => {
    const buttons = Array.from(document.querySelectorAll('[data-noslop-inspect]'));
    const button = buttons.find(item => item.closest('[data-noslop-status]')?.dataset.noslopVideo === ${JSON.stringify(report.videoId || '')});
    const card = button?.closest('[data-noslop-status]') || document.querySelector('[data-noslop-resource-card]');
    return { title: document.title, videoId: card?.dataset.noslopVideo, status: card?.dataset.noslopStatus,
      visible: !!card && getComputedStyle(card).display !== 'none', media: card?.dataset.noslopMedia,
      authorship: card?.dataset.noslopAuthorship || 'unknown', scores: card?.dataset.noslopMediaScores,
      button: button?.textContent, disabled: button?.disabled, tooltip: button?.title,
      busy: button?.getAttribute('aria-busy') };
  })()`);
}

async function checkpoint(name) {
  const contexts = await worker.evaluate(`chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']}).then(items => items.map(item => ({type:item.contextType,url:item.documentUrl})))`);
  const targets = await browserClient.send('Target.getTargets');
  const nativeProcesses = await browserClient.send('SystemInfo.getProcessInfo');
  const metrics = await page.send('Performance.getMetrics');
  report.checkpoints.push({ name, timeMs: Date.now(), offscreenCount: contexts.length,
    mediaWorkers: targets.targetInfos.filter(target => target.url.startsWith(extensionOrigin) && target.url.endsWith('/media/worker.js')).length,
    nativeProcesses: nativeProcesses.processInfo, pageMetrics: Object.fromEntries(metrics.metrics.map(item => [item.name, item.value])),
    background: await worker.evaluate(`({busy:mediaBusy,results:mediaResults.size,documentPending:!!mediaDocumentPromise})`),
    ui: await state() });
  save();
  return report.checkpoints.at(-1);
}

async function clickCheck() {
  if (native) {
    const started = Date.now();
    const result = await worker.evaluate(`inspectVideoFrames(${JSON.stringify(report.videoId)})`, 35000);
    return { started, finished: Date.now(), wallMs: Date.now() - started, after: await state(), result };
  }
  await waitFor(async () => (await state()).disabled === false, 'live selected-card button');
  const before = await state();
  assert.equal(before.visible, true, 'Selected card must remain visible.');
  assert.equal(before.disabled, false);
  const started = Date.now();
  await page.evaluate(`Array.from(document.querySelectorAll('[data-noslop-inspect]')).find(item => item.closest('[data-noslop-status]')?.dataset.noslopVideo === ${JSON.stringify(report.videoId)}).click()`);
  const busy = await state();
  await waitFor(async () => {
    const value = await state();
    return !value.disabled && value.button !== 'Checking…';
  }, 'Check video result', 35000);
  const after = await state();
  const result = await worker.evaluate(`mediaResults.get(${JSON.stringify(report.videoId)}) || null`);
  return { started, finished: Date.now(), wallMs: Date.now() - started, busy, after, result };
}

async function run() {
  mark('startup'); save();
  try {
    browser = spawn(browserPath, ['--headless=new', '--window-size=1280,1200', '--remote-debugging-port=0',
      `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
      `--disable-extensions-except=${root}`, `--load-extension=${root}`, 'about:blank'],
      { windowsHide: true, stdio: 'ignore', env: process.env });
    browser.on('error', error => { report.browserLaunchError = error.message; });
    sampler = spawn('python', [path.join(__dirname, 'sample-browser-resources.py'), '--pid', String(browser.pid),
      '--marker', markerFile, '--output', samplesFile], { windowsHide: true, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let samplerError = '';
    sampler.stderr.on('data', data => { samplerError += data.toString(); });
    samplerExit = new Promise(resolve => {
      sampler.on('error', error => { samplerError += error.message; resolve({ error: error.message }); });
      sampler.on('close', (code, signal) => resolve({ code, signal, stderr: samplerError.slice(-2000) }));
    });
    await waitFor(async () => fs.existsSync(path.join(profile, 'DevToolsActivePort')), 'browser startup');
    const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
    const base = `http://127.0.0.1:${port}`;
    const version = await (await fetch(`${base}/json/version`)).json();
    browserClient = new CDPClient(version.webSocketDebuggerUrl); await browserClient.connect();
    report.browser = await browserClient.send('Browser.getVersion');
    const targets = () => fetch(`${base}/json/list`).then(response => response.json());
    let nativeWorker;
    await waitFor(async () => { nativeWorker = (await targets()).find(item => item.type === 'service_worker' && item.url.endsWith('/background/background.js')); return !!nativeWorker; }, 'extension worker');
    extensionOrigin = nativeWorker.url.slice(0, nativeWorker.url.indexOf('/background/'));
    worker = new CDPClient(nativeWorker.webSocketDebuggerUrl); await worker.connect();
    await waitFor(async () => worker.evaluate(`typeof inspectVideoFrames === 'function' && typeof mediaResults !== 'undefined'`), 'extension readiness');
    const target = (await targets()).find(item => item.type === 'page');
    page = new CDPClient(target.webSocketDebuggerUrl); await page.connect();
    await page.send('Performance.enable');
    mark('page-load');
    await page.send('Page.navigate', { url: 'https://www.youtube.com/results?search_query=NASA+James+Webb+explained' }, 30000);
    await waitFor(async () => {
      try { return page.evaluate(native ? `document.querySelectorAll('[data-noslop-status]').length > 0` : `document.querySelectorAll('[data-noslop-status] [data-noslop-inspect]').length > 0`); }
      catch { return false; }
    }, 'live Check video cards', 60000);
    report.feed = await page.evaluate(`({title:document.title,cards:document.querySelectorAll('[data-noslop-status]').length,challenge:/unusual traffic|not a robot|before you continue/i.test(document.body.innerText)})`);
    assert.equal(report.feed.challenge, false, 'YouTube challenge prevents live measurement.');
    await pause(5000);
    const candidates = native ? [{ videoId: '6VqG3Jazrfs' }] : await page.evaluate(`Array.from(document.querySelectorAll('[data-noslop-inspect]')).map(button=>button.closest('[data-noslop-status]')).filter(card=>card && getComputedStyle(card).display!=='none').map(card=>({videoId:card.dataset.noslopVideo,title:card.querySelector('#video-title,h3')?.textContent?.trim()})).filter(card=>/^[a-zA-Z0-9_-]{11}$/.test(card.videoId)).slice(0,6)`);
    candidates.sort((a, b) => Number(b.videoId === '6VqG3Jazrfs') - Number(a.videoId === '6VqG3Jazrfs'));
    report.candidateMetadata = [];
    for (const candidate of candidates) {
      const metadata = await worker.evaluate(`getVideoMetadata(${JSON.stringify(candidate.videoId)}).then(item=>item?{videoId:item.videoId,title:item.title,storyboard:item.storyboard?{width:item.storyboard.width,height:item.storyboard.height,count:item.storyboard.count}:null}:null)`, 12000);
      report.candidateMetadata.push(metadata); save();
      if (metadata?.storyboard?.width >= 160 && metadata.storyboard.height >= 90 && metadata.storyboard.count >= 3) {
        report.videoId = candidate.videoId; report.videoTitle = metadata.title; break;
      }
    }
    assert.ok(report.videoId, 'No visible live card supplied usable preview metadata.');
    if (!native) await page.evaluate(`(() => {const button=Array.from(document.querySelectorAll('[data-noslop-inspect]')).find(item=>item.closest('[data-noslop-status]')?.dataset.noslopVideo===${JSON.stringify(report.videoId)});const card=button?.closest('[data-noslop-status]');if(!card)throw Error('Selected live button was replaced');card.dataset.noslopResourceCard='true';})()`);
    await pause(2500);
    if (!native) await waitFor(async () => (await state()).disabled === false, 'stable selected-card button');
    mark('baseline'); await pause(4000); await checkpoint('before-checks');
    for (let index = 1; index <= 3; index++) {
      await worker.evaluate(`mediaResults.delete(${JSON.stringify(report.videoId)})`);
      mark(`scan-${index}`);
      const measured = await clickCheck();
      report.runs.push({ index, ...measured }); save();
      if (!native) {
        assert.equal(measured.after.media, 'analyzed', measured.after.tooltip);
        assert.equal(measured.after.visible, true, 'Advisory results must not hide the selected card.');
      }
      assert.equal(measured.result?.status, 'analyzed');
      assert.equal(measured.result.authorship, 'unknown');
      assert.equal(measured.result.frameScores.length, 3);
      assert.ok(measured.result.downloadBytes > 0);
      mark(`post-scan-${index}`);
      const post = await checkpoint(`after-scan-${index}`);
      assert.equal(post.mediaWorkers, 0, 'Inference worker must terminate on completion.');
      mark(`cache-${index}`);
      const cached = await clickCheck();
      report.runs.at(-1).cached = cached; save();
      assert.deepEqual(cached.result, measured.result, 'Repeated click must return identical cached evidence.');
      mark(`cooldown-${index}`);
      await pause(18000);
      const cooled = await checkpoint(`cooled-${index}`);
      assert.equal(cooled.offscreenCount, 0, 'Offscreen document must close after 15 idle seconds.');
      assert.equal(cooled.mediaWorkers, 0);
      assert.equal(cooled.background.busy, false);
      assert.equal(cooled.background.results, 1, 'Only the selected advisory result is cached.');
      console.log(JSON.stringify({ run: index, videoId: report.videoId, wallMs: measured.wallMs,
        inferenceMs: measured.result.inferenceMs, downloadBytes: measured.result.downloadBytes,
        cacheMs: cached.wallMs, offscreenClosed: true }));
    }
    mark('final-idle'); await pause(4000); await checkpoint('final-idle');
    report.status = 'pass';
  } catch (error) {
    report.status = 'failed'; report.error = String(error.stack || error); process.exitCode = 1;
    try {
      report.failurePage = await page?.evaluate(`({title:document.title,url:location.href,ready:document.readyState,
        challenge:/unusual traffic|not a robot|before you continue/i.test(document.body?.innerText||''),
        buttons:document.querySelectorAll('[data-noslop-inspect]').length,
        actionContainers:document.querySelectorAll('.noslop-title-actions').length,
        cards:Array.from(document.querySelectorAll('[data-noslop-status]')).slice(0,6).map(card=>({
          tag:card.tagName,classes:card.className,video:card.dataset.noslopVideo,status:card.dataset.noslopStatus,
          title:card.querySelector('#video-title,h3')?.textContent?.trim(),
          menu:!!card.querySelector('#menu,ytd-menu-renderer,#menu-container'),
          details:!!card.querySelector('#title-wrapper,#meta,#details,.yt-lockup-metadata-view-model-wiz__metadata'),
          metadataClasses:Array.from(card.querySelectorAll('[class*="metadata"]')).slice(0,8).map(el=>el.className),
          actions:card.querySelector('.noslop-title-actions')?.outerHTML
        }))})`);
    } catch (diagnosticError) { report.diagnosticError = diagnosticError.message; }
  } finally {
    save();
    worker?.close(); page?.close();
    try { await browserClient?.send('Browser.close', {}, 5000); } catch { browser?.kill(); }
    browserClient?.close();
    if (sampler) {
      fs.writeFileSync(markerFile, JSON.stringify({ phase: 'shutdown', stop: true }));
      report.samplerExit = await Promise.race([samplerExit, pause(3000).then(() => ({ timedOut: true }))]);
      if (report.samplerExit.timedOut) sampler.kill();
    }
    if (report.samplerExit?.code !== 0) { report.status = 'failed'; process.exitCode = 1; }
    save();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (error) { report.profileCleanupError = error.code; save(); }
    console.log(JSON.stringify({ status: report.status, reportFile, error: report.error, samplerExit: report.samplerExit }));
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
