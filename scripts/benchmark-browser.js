/** Local DOM workload with API fixtures, plus an extension-disabled control. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { CDPClient, browserPath, pause } = require('./cdp-benchmark');

const baseline = process.argv[2];
if (!baseline) throw new Error('Usage: node scripts/benchmark-browser.js <baseline-directory> [results.json]');
const candidate = path.resolve(__dirname, '..');
const temp = process.env.OPENCODE_SESSION_ID && process.platform === 'win32'
  ? path.join(os.homedir(), 'AppData/Local/Temp/opencode') : os.tmpdir();
const metricsObject = response => Object.fromEntries(response.metrics.map(metric => [metric.name, metric.value]));

async function measure(source) {
  const profile = fs.mkdtempSync(path.join(temp, 'noslop-resource-'));
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>NoSlop resource fixture</title><style>ytd-video-renderer{display:block;height:90px}main{width:800px}</style><main></main><aside id="player"></aside>');
  });
  let browser, client;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = spawn(browserPath, ['--headless=new', '--window-size=1280,1000', '--disable-extensions', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', url], { windowsHide: true, stdio: 'ignore' });
    let port;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; break; } catch { await pause(100); }
    }
    assert.ok(port, 'Browser debugging port unavailable');
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const target = targets.find(item => item.type === 'page');
    client = new CDPClient(target.webSocketDebuggerUrl);
    await client.connect();
    await client.send('Performance.enable');
    await client.send('Page.navigate', { url });
    await client.evaluate(`(async()=>{for(let i=0;i<100;i++){if(document.title==='NoSlop resource fixture'&&document.querySelector('main'))return;await new Promise(r=>setTimeout(r,25));}throw Error('Resource fixture did not load');})()`);
    assert.equal(await client.evaluate('document.title'), 'NoSlop resource fixture');
    await client.evaluate(`(() => {
      window.metadataRequests = 0;
      window.fullFeedScans = 0;
      const selectAll = Document.prototype.querySelectorAll;
      Document.prototype.querySelectorAll = function(selector) {
        if (selector.includes('ytd-rich-item-renderer') && selector.includes('ytd-video-renderer')) fullFeedScans++;
        return selectAll.call(this, selector);
      };
      const main = document.querySelector('main');
      for(let i=0;i<500;i++) {
        const card=document.createElement('ytd-video-renderer');
        card.innerHTML='<h3><a id="video-title" href="/watch?v='+String(i).padStart(11,'0')+'">'+(i%5===0?'An AI-generated landscape':'My bicycle repair lesson')+' '+i+'</a></h3><ytd-channel-name><a href="/@fixture'+i+'">Fixture Human '+i+'</a></ytd-channel-name><div id="menu"></div>';
        main.append(card);
      }
    })()`);
    if (source) {
      const data = JSON.parse(fs.readFileSync(path.join(source, 'community-blocklist.json'), 'utf8'));
      await client.evaluate(`(() => {
        window.chrome={runtime:{lastError:null,getManifest:()=>({permissions:['offscreen']}),onMessage:{addListener(){}},sendMessage(message,callback){if(message.action==='getVideoMetadata'){metadataRequests++;setTimeout(()=>callback(null),0);}}},storage:{sync:{get(keys,callback){callback({sensitivity:'balanced'});},set(){}},local:{get(keys,callback){callback({remoteChannels:${JSON.stringify(data.channels)}});},set(){}},onChanged:{addListener(){}}}};
      })()`);
      const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
      for (const script of manifest.content_scripts[0].js) await client.evaluate(fs.readFileSync(path.join(source, script), 'utf8'));
      await client.evaluate(`(async()=>{for(let i=0;i<100;i++){if(document.querySelectorAll('[data-noslop-status]').length>=5)return;await new Promise(r=>setTimeout(r,25));}throw Error('Detector not ready');})()`);
    }
    await pause(1500);
    await client.send('HeapProfiler.collectGarbage');
    const ready = metricsObject(await client.send('Performance.getMetrics'));
    await client.evaluate(`new Promise(resolve=>{let n=0;const tick=()=>{const span=document.createElement('span');span.textContent='player tick '+n;document.getElementById('player').replaceChildren(span);if(++n<12)setTimeout(tick,180);else setTimeout(resolve,250);};tick();})`);
    const mutated = metricsObject(await client.send('Performance.getMetrics'));
    const navigationBurstFullScans = await client.evaluate(`(async () => {
      const before = fullFeedScans;
      for (let i = 0; i < 20; i++) dispatchEvent(new Event('yt-page-data-updated'));
      await new Promise(resolve => setTimeout(resolve, 900));
      return fullFeedScans - before;
    })()`);
    const navigated = metricsObject(await client.send('Performance.getMetrics'));
    await client.evaluate(`new Promise(resolve=>{let n=0;const tick=()=>{scrollTo(0,n*750);if(++n<20)setTimeout(tick,80);else setTimeout(resolve,500);};tick();})`);
    const scrolled = metricsObject(await client.send('Performance.getMetrics'));
    const state = await client.evaluate(`({processed:document.querySelectorAll('[data-noslop-status]').length,blocked:document.querySelectorAll('[data-noslop-status="blocked"]').length,metadataRequests,model:window.NoSlopSemantic?.getModelStats()})`);
    await client.send('HeapProfiler.collectGarbage');
    const steady = metricsObject(await client.send('Performance.getMetrics'));
    await pause(1500);
    const idle = metricsObject(await client.send('Performance.getMetrics'));
    return { startupHeapBytes: ready.JSHeapUsedSize, steadyHeapBytes: steady.JSHeapUsedSize,
      playerMutationTaskMs: (mutated.TaskDuration-ready.TaskDuration)*1000,
      navigationBurstFullScans,
      navigationBurstTaskMs: (navigated.TaskDuration-mutated.TaskDuration)*1000,
      scrollTaskMs: (scrolled.TaskDuration-navigated.TaskDuration)*1000,
      idleTaskMs: (idle.TaskDuration-steady.TaskDuration)*1000, ...state };
  } finally {
    try { await client?.send('Browser.close', {}, 3000); } catch {}
    client?.close(); browser?.kill(); server.close();
    await pause(300);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

(async () => {
  const runs = { disabled: [], baseline: [], candidate: [] };
  for (let round = 0; round < 3; round++) {
    for (const name of round%2 ? ['candidate','baseline','disabled'] : ['disabled','baseline','candidate']) {
      runs[name].push(await measure(name==='disabled'?null:name==='baseline'?path.resolve(baseline):candidate));
    }
  }
  for (let round = 0; round < 3; round++) {
    for (const key of ['processed','blocked','metadataRequests']) assert.equal(runs.candidate[round][key],runs.baseline[round][key],`Matched coverage: ${key}`);
  }
  const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
  const summary = Object.fromEntries(['startupHeapBytes','steadyHeapBytes','playerMutationTaskMs','navigationBurstFullScans','navigationBurstTaskMs','scrollTaskMs','idleTaskMs'].map(key=>{
    const control=median(runs.disabled.map(run=>run[key]));
    const a=median(runs.baseline.map(run=>run[key]))-control, b=median(runs.candidate.map(run=>run[key]))-control;
    return [key,{disabled:control,baselineAboveControl:a,candidateAboveControl:b,reductionPercent:a>0&&b>=0?(1-b/a)*100:null}];
  }));
  const report={capturedAt:new Date().toISOString(),browser:browserPath,cpu:os.cpus()[0]?.model,runtime:process.version,
    scope:'Local DOM fixture with mocked Chrome APIs/metadata. Full bundled community list. Renderer JS heap excludes native buffers, browser/worker RSS and GPU; task time is renderer main-thread CPU only. Three sequential runs per version; disabled control subtracted. Not live YouTube or a long-session memory test.',summary,runs};
  if(process.argv[3])fs.writeFileSync(process.argv[3],JSON.stringify(report,null,2)+'\n','utf8');
  console.log(JSON.stringify(report,null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
