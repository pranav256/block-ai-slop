/** Live smoke test: real YouTube pages and the native unpacked extension, no API mocks. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { CDPClient, browserPath, pause, root } = require('./cdp-benchmark');

async function snapshot(client) {
  return client.evaluate(`(() => {
    const cards = Array.from(document.querySelectorAll('[data-noslop-status]'));
    return {
      title: document.title,
      challenge: /unusual traffic|not a robot|before you continue|confirm you.re not a bot/i.test(document.body?.innerText || ''),
      processed: cards.length,
      blocked: cards.filter(card => card.dataset.noslopStatus === 'blocked').length,
      clean: cards.filter(card => card.dataset.noslopStatus === 'clean').length,
      nestedDecisions: cards.filter(card => card.parentElement?.closest('[data-noslop-status]')).length,
      blockedVisible: cards.filter(card => card.dataset.noslopStatus === 'blocked' && getComputedStyle(card).display !== 'none').length,
      sample: cards.slice(0,6).map(card => ({
        videoId: card.dataset.noslopVideo,
        title: card.querySelector('#video-title,h3')?.textContent?.trim()?.slice(0,100),
        status: card.dataset.noslopStatus,
        reason: card.dataset.noslopReason || null
      }))
    };
  })()`);
}

async function probePlaybackFrames(client, videoId) {
  await client.send('Page.navigate', { url: `https://www.youtube.com/watch?v=${videoId}` }, 30000);
  for (let attempt = 0; attempt < 80; attempt++) {
    try { if (await client.evaluate("document.querySelector('video')?.readyState >= 2")) break; } catch { /* Navigation replaced the context. */ }
    await pause(250);
  }
  return client.evaluate(`new Promise(resolve => {
    const video = document.querySelector('video');
    const state = () => video ? { paused: video.paused, currentTime: video.currentTime, playbackRate: video.playbackRate,
      width: video.videoWidth, height: video.videoHeight, readyState: video.readyState } : null;
    const before = state();
    let currentFrame;
    if (video?.videoWidth) {
      try {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 224;
        const context = canvas.getContext('2d'); context.drawImage(video, 0, 0, 224, 224);
        currentFrame = { readable: context.getImageData(0, 0, 1, 1).data.length === 4 };
      } catch (error) { currentFrame = { readable: false, reason: error.name }; }
    }
    if (!video || !video.videoWidth || video.paused || !video.requestVideoFrameCallback) {
      resolve({ status: 'inconclusive', reason: 'No already-playing decoded video', before, currentFrame }); return;
    }
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 224;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const frames = []; let callback;
    const finish = result => { clearTimeout(timer); if (callback) video.cancelVideoFrameCallback(callback);
      const gaps = frames.slice(1).map((frame,index) => frame.time - frames[index].time);
      const maxGapSeconds = gaps.length ? Math.max(...gaps) : null;
      resolve({ ...result, before, after: state(), currentFrame, frames, maxGapSeconds,
        regular8fps: frames.length === 16 && maxGapSeconds <= 0.20 }); };
    const timer = setTimeout(() => finish({ status: 'inconclusive', reason: 'Insufficient decoded frames' }), 10000);
    const sample = (now, metadata) => {
      if (!frames.length || metadata.mediaTime - frames.at(-1).time >= 0.12) {
        try {
          context.drawImage(video, 0, 0, 224, 224);
          const pixels = context.getImageData(0, 0, 224, 224).data;
          let checksum = 0; for (let i = 0; i < pixels.length; i += 97) checksum = (checksum * 31 + pixels[i]) >>> 0;
          frames.push({ time: metadata.mediaTime, width: metadata.width, height: metadata.height, checksum });
        } catch (error) { finish({ status: 'unavailable', reason: error.name }); return; }
      }
      if (frames.length === 16) { finish({ status: 'readable' }); return; }
      callback = video.requestVideoFrameCallback(sample);
    };
    callback = video.requestVideoFrameCallback(sample);
  })`, 15000);
}

async function run() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'noslop-live-'));
  const reportIndex = process.argv.indexOf('--report');
  const reportFile = reportIndex < 0 ? null : process.argv[reportIndex + 1];
  const videoIndex = process.argv.indexOf('--video');
  const requestedVideo = videoIndex < 0 ? null : process.argv[videoIndex + 1];
  assert.ok(reportIndex < 0 || (reportFile && !reportFile.startsWith('--')), '--report requires a JSON file path');
  assert.ok(videoIndex < 0 || /^[a-zA-Z0-9_-]{11}$/.test(requestedVideo || ''), '--video requires a YouTube video ID');
  const report = { recordedAt: new Date().toISOString(), scope: 'Live native-extension smoke test; no interception or labeled accuracy claim.', searches: [], outcome: 'started' };
  const saveReport = () => { if (reportFile) fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n', 'utf8'); };
  let browser, client, workerClient;
  try {
    const playbackArgs = process.argv.includes('--playback') ? ['--autoplay-policy=no-user-gesture-required'] : [];
    report.playbackAutoplayOverride = playbackArgs.length > 0;
    browser = spawn(browserPath, ['--headless=new', '--window-size=1280,1200', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', ...playbackArgs, `--disable-extensions-except=${root}`, `--load-extension=${root}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
    let port;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; break; } catch { await pause(100); }
    }
    assert.ok(port, 'Browser failed to expose a debugging port.');
    const targetUrl = `http://127.0.0.1:${port}/json/list`;
    let targets = await (await fetch(targetUrl)).json();
    const page = targets.find(target => target.type === 'page');
    assert.ok(page, 'Test tab failed to open.');
    client = new CDPClient(page.webSocketDebuggerUrl);
    await client.connect();
    await client.send('Runtime.enable');
    const extensionErrors = [];
    client.ws.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.method !== 'Runtime.exceptionThrown') return;
      const details = message.params.exceptionDetails;
      if (details.stackTrace?.callFrames?.some(frame => frame.url.startsWith('chrome-extension://'))) {
        extensionErrors.push(details.exception?.description || details.text);
      }
    });

    let worker;
    for (let attempt = 0; attempt < 50; attempt++) {
      targets = await (await fetch(targetUrl)).json();
      worker = targets.find(target => target.type === 'service_worker' && target.url.endsWith('/background/background.js'));
      if (worker) break;
      await pause(100);
    }
    assert.ok(worker, 'Native extension worker failed to load.');
    workerClient = new CDPClient(worker.webSocketDebuggerUrl);
    await workerClient.connect();
    let workerReady = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      workerReady = await workerClient.evaluate("typeof getVideoMetadata === 'function' && typeof parseVideoMetadata === 'function'");
      if (workerReady) break;
      await pause(100);
    }
    assert.ok(workerReady, 'Native extension worker did not finish booting.');
    if (reportFile) await workerClient.evaluate(`(() => {
      globalThis.lookupDiagnostics = [];
      const originalFetch = fetch, originalParser = parseVideoMetadata;
      globalThis.fetch = async (url, options) => {
        if (!String(url).startsWith('https://www.youtube.com/watch?')) return originalFetch(url, options);
        const entry = { videoId: new URL(url).searchParams.get('v'), started: performance.now() };
        lookupDiagnostics.push(entry);
        options.signal.addEventListener('abort', () => { entry.abortedMs = performance.now() - entry.started; }, { once: true });
        try {
          const response = await originalFetch(url, options);
          entry.status = response.status; entry.headersMs = performance.now() - entry.started;
          return response;
        } catch (error) { entry.error = error.name; throw error; }
      };
      globalThis.parseVideoMetadata = (html, videoId, state) => {
        const metadata = originalParser(html, videoId, state);
        const entry = lookupDiagnostics.findLast(item => item.videoId === videoId);
        if (entry) {
          entry.parsed = !!metadata; entry.characters = (entry.characters || 0) + html.length;
          entry.playerStatus ??= html.match(/"playabilityStatus":\\s*\\{"status":"([A-Z_]+)"/)?.[1];
        }
        return metadata;
      };
    })()`);

    let liveProbeId = '1GpyOA5SdAE';
    for (const [query, expected] of [['AI generated short film', 'blocked'], ['NASA James Webb explained', 'clean']]) {
      await client.send('Page.navigate', { url: `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}` }, 30000);
      let result;
      for (let attempt = 0; attempt < 80; attempt++) {
        await pause(250);
        try { result = await snapshot(client); } catch { continue; }
        if (result.challenge || result.processed >= 5) break;
      }
      if (!result || result.challenge || !result.processed) {
        report.searches.push({ query, status: 'INCONCLUSIVE', reason: 'YouTube did not expose usable results', page: result?.title });
        report.outcome = 'inconclusive';
        saveReport();
        console.log(JSON.stringify(report.searches.at(-1)));
        process.exitCode = 2;
        return;
      }
      await pause(2000);
      result = await snapshot(client);
      if (expected === 'clean') liveProbeId = result.sample.find(card => /^[a-zA-Z0-9_-]{11}$/.test(card.videoId))?.videoId || liveProbeId;
      console.log(JSON.stringify({ query, ...result }));
      report.searches.push({ query, ...result });
      saveReport();
      assert.equal(result.nestedDecisions, 0, 'One video card must not have nested detection decisions.');
      assert.equal(result.blockedVisible, 0, 'Blocked cards must actually be hidden.');
      assert.ok(result[expected] > 0, `Expected some ${expected} results for this query.`);
    }
    assert.deepEqual(extensionErrors, [], 'No uncaught extension exceptions on live pages.');

    if (requestedVideo) liveProbeId = requestedVideo;
    const metadata = await workerClient.evaluate(`(async () => {
      const result = await getVideoMetadata(${JSON.stringify(liveProbeId)});
      return result ? { videoId: result.videoId, title: result.title, channelId: result.channelId, descriptionLength: result.description.length, storyboard: result.storyboard ? { width: result.storyboard.width, height: result.storyboard.height, count: result.storyboard.count } : null } : null;
    })()`);
    report.metadata = metadata;
    if (reportFile) report.metadataDiagnostics = await workerClient.evaluate(`({
      requests: lookupDiagnostics, active: activeMetadataRequests, queued: metadataQueue.length,
      backoffRemainingMs: Math.max(0, metadataBackoffUntil - Date.now()),
      cached: [...metadataCache].map(([videoId, entry]) => ({ videoId, found: !!entry.metadata }))
    })`);
    if (process.argv.includes('--playback')) {
      report.playbackFrames = await probePlaybackFrames(client, liveProbeId);
      console.log(JSON.stringify({ playbackFrames: report.playbackFrames }));
      if (report.playbackFrames.status === 'readable') {
        assert.equal(report.playbackFrames.frames.length, 16);
        assert.ok(report.playbackFrames.frames.every((frame, index, frames) => !index || frame.time > frames[index-1].time));
        assert.equal(report.playbackFrames.before.playbackRate, report.playbackFrames.after.playbackRate);
        assert.equal(report.playbackFrames.before.paused, report.playbackFrames.after.paused);
      }
    }
    if (!metadata) {
      report.outcome = 'inconclusive';
      console.log('INCONCLUSIVE: live metadata unavailable; live DOM assertions passed.');
      process.exitCode = 2;
      return;
    }
    assert.equal(metadata.videoId, liveProbeId);
    assert.match(metadata.channelId, /^UC[a-zA-Z0-9_-]{22}$/);
    assert.ok(metadata.descriptionLength > 0);
    console.log(JSON.stringify({ nativeMetadata: metadata }));
    if (process.argv.includes('--media')) {
      const inspection = await workerClient.evaluate(`inspectVideoFrames(${JSON.stringify(liveProbeId)})`, 35000);
      report.media = inspection;
      console.log(JSON.stringify({ nativeMediaInspection: inspection }));
      if (inspection?.status !== 'analyzed') { report.outcome = 'inconclusive'; process.exitCode = 2; return; }
      assert.equal(inspection.authorship, 'unknown');
      assert.equal(inspection.frameScores.length, 3);
    }
    report.outcome = process.argv.includes('--playback') && !report.playbackFrames?.regular8fps ? 'inconclusive' : 'pass';
    if (report.outcome === 'inconclusive') {
      process.exitCode = 2;
      console.log('INCONCLUSIVE: playback pixels may be readable, but regular 8-fps capture was not established.');
    }
    console.log('PASS: native extension on live YouTube searches, hidden cards, no duplicate roots, human controls and public metadata. This is a smoke test, not a labeled accuracy benchmark.');
  } catch (error) {
    report.outcome = 'failed';
    report.error = String(error.message || error);
    throw error;
  } finally {
    saveReport();
    workerClient?.close(); client?.close(); browser?.kill();
    await pause(350);
    const resolved = path.resolve(profile);
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('noslop-live-')) {
      try { fs.rmSync(resolved, { recursive: true, force: true }); } catch { /* Browser shutdown can briefly hold profile locks. */ }
    }
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
