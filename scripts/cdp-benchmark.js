/** Real Chromium DOM regressions; Chrome APIs are mocked, engines are unmodified. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const temp = process.platform === 'win32' ? path.join(os.homedir(), 'AppData/Local/Temp/opencode') : os.tmpdir();
const browserPath = process.env.NOSLOP_BROWSER || [
  'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'
].find(file => fs.existsSync(file));
assert.ok(browserPath, 'Set NOSLOP_BROWSER to an installed Chromium browser.');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const storeAssets = process.argv.includes('--store-assets');

async function captureImage(client, filename, options = {}) {
  const shot = await client.send('Page.captureScreenshot', { format: 'png', ...options });
  fs.writeFileSync(filename, Buffer.from(shot.data, 'base64'));
}

class CDPClient {
  constructor(url) { this.ws = new WebSocket(url); this.id = 0; this.pending = new Map(); }
  async connect() {
    await new Promise((resolve, reject) => { this.ws.onopen = resolve; this.ws.onerror = reject; });
    this.ws.onmessage = event => {
      const message = JSON.parse(event.data);
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id);
      clearTimeout(request.timeout);
      if (message.error) request.reject(new Error(message.error.message)); else request.resolve(message.result);
    };
  }
  send(method, params = {}, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timeout = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timeout });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression, timeoutMs = 10000) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  close() { for (const request of this.pending.values()) clearTimeout(request.timeout); this.ws.close(); }
}

async function run() {
  const profile = fs.mkdtempSync(path.join(temp, 'noslop-cdp-'));
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html dark><head><title>NoSlop DOM regression fixture</title><style>body{background:#0f0f0f;color:#f1f1f1;font-family:Arial,sans-serif}a{color:#b8d9ff}</style></head><body><main></main></body></html>');
  });
  let browser, client;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = spawn(browserPath, ['--headless=new', '--window-size=1280,1600', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', `--disable-extensions-except=${root}`, `--load-extension=${root}`, url], { windowsHide: true, stdio: 'ignore' });
    let port;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; break; } catch { await pause(100); }
    }
    assert.ok(port, 'Browser did not expose a debugging port.');
    let targets = [];
    for (let attempt = 0; attempt < 50; attempt++) {
      targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      if (targets.some(target => target.url.startsWith(url))) break;
      await pause(100);
    }
    const target = targets.find(target => target.url.startsWith(url));
    assert.ok(target, 'Fixture tab did not open.');
    client = new CDPClient(target.webSocketDebuggerUrl);
    await client.connect();
    await client.send('Runtime.enable');
    await client.send('Performance.enable');
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await client.evaluate("Boolean(document.querySelector('main'))")) break;
      await pause(100);
    }
    const css = fs.readFileSync(path.join(root, 'content/content.css'), 'utf8');
    await client.evaluate(`(() => {
      const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.append(style);
      window.testMetadata = {}; window.metadataCalls = []; window.sentMessages = [];
      window.changeSettings = null;
      window.chrome = {
        runtime: { lastError: null, getManifest: () => ({ permissions: ['offscreen'] }), onMessage: { addListener() {} }, sendMessage(message, callback) {
          sentMessages.push(message);
          if (message.action === 'getVideoMetadata') { metadataCalls.push(message.videoId); setTimeout(() => callback(testMetadata[message.videoId] || null), 60); }
          if (message.action === 'inspectVideoFrames') setTimeout(() => callback(window.mediaInspectionResult || { status: 'unavailable', reason: 'No preview available' }), window.mediaInspectionDelay || 60);
        } },
        storage: {
          sync: { get(keys, callback) { callback({ sensitivity: 'balanced' }); }, set() {} },
          local: { get(keys, callback) { callback({ remoteChannels: ['UCabcdefghijklmnopqrstuv'] }); }, set() {} },
          onChanged: { addListener(listener) { window.changeSettings = listener; } }
        }
      };
      window.addCard = (id, title, options = {}) => {
        const card = document.createElement(options.tag || 'ytd-video-renderer'); card.id = id;
        if (options.className) card.className = options.className;
        card.style.cssText = 'display:block;min-height:70px;margin:8px';
        card.innerHTML = '<h3><a id="video-title"></a></h3><ytd-channel-name><a href="/@fixture">Fixture Human</a></ytd-channel-name><div id="description-text"></div><div id="menu"></div>';
        const link = card.querySelector('#video-title'); link.textContent = title; link.setAttribute('aria-label', title + ' by Fixture Human 10K views'); link.href = '/watch?v=' + (options.videoId || id.padEnd(11, '0').slice(0,11));
        card.querySelector('#description-text').textContent = options.snippet || '';
        if (options.verified) { const badge = document.createElement('span'); badge.setAttribute('aria-label', 'Verified'); card.append(badge); }
        if (options.badge) { const badge = document.createElement('button'); badge.setAttribute('aria-label', options.badge); card.append(badge); }
        (options.parent || document.querySelector('main')).append(card);
        return card;
      };
      window.waitFor = async (predicate, label) => {
        for (let attempt = 0; attempt < 200; attempt++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 25)); }
        throw new Error('Timed out: ' + label);
      };
      window.cardStatus = id => document.getElementById(id).dataset.noslopStatus;
      window.visible = id => getComputedStyle(document.getElementById(id)).display !== 'none';
      addCard('bad', 'An AI-generated animal adventure');
      addCard('human', 'How AI-generated scams work: a researcher explains');
      addCard('native', 'A generated city', { badge: 'AI content' });
      addCard('camera', 'A walk in the forest', { badge: 'How this content was made' });
      testMetadata.deep0000001 = { videoId: 'deep0000001', title: 'Sunset', description: 'All visuals generated using Kling.', channelName: 'Unseen Studio' };
      addCard('deep', 'Sunset', { videoId: 'deep0000001' });
      testMetadata.id000000001 = { videoId: 'id000000001', title: 'A new story', channelId: 'UCabcdefghijklmnopqrstuv', channelName: 'Unseen Handle' };
      addCard('channelid', 'A new story', { videoId: 'id000000001' });
      addCard('verified', 'An AI-generated song', { verified: true });
      const wrapper = document.createElement('ytd-rich-item-renderer'); wrapper.id = 'shelf-wrapper';
      const shelf = document.createElement('grid-shelf-view-model'); shelf.id = 'shelf'; wrapper.append(shelf); document.querySelector('main').append(wrapper);
      for (const [id, title] of [['shortbad', 'Made with AI #aivideo'], ['shortgood', 'My cat playing with a toy']]) {
        const cell = document.createElement('div'); cell.id = id; cell.className = 'ytGridShelfViewModelGridShelfItem'; shelf.append(cell);
        const short = addCard(id + '-v2', title, { tag: 'ytm-shorts-lockup-view-model-v2', parent: cell });
        short.querySelector('#video-title').href = '/shorts/' + id.padEnd(11, '0');
        const inner = document.createElement('ytm-shorts-lockup-view-model');
        while (short.firstChild) inner.append(short.firstChild);
        short.append(inner);
      }
      addCard('modern', 'Generated fantasy #aianimation', { tag: 'div', className: 'yt-lockup-view-model' });
      const nested = addCard('nested', 'Generated underwater world #aivideo', { tag: 'yt-lockup-view-model' });
      const inner = document.createElement('div'); inner.className = 'yt-lockup-view-model';
      while (nested.firstChild) inner.append(nested.firstChild);
      nested.append(inner);
      const legacy = document.createElement('ytd-reel-shelf-renderer'); legacy.id = 'legacy-shelf'; document.querySelector('main').append(legacy);
      addCard('legacy-short', 'An AI-generated animation', { tag: 'ytd-reel-item-renderer', parent: legacy });
    })()`);
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    for (const file of manifest.content_scripts[0].js) await client.evaluate(fs.readFileSync(path.join(root, file), 'utf8'));
    const initial = await client.evaluate(`(async () => {
      await waitFor(() => cardStatus('bad') === 'blocked' && cardStatus('deep') === 'blocked' && cardStatus('channelid') === 'blocked', 'initial and metadata blocks');
      await waitFor(() => cardStatus('shortgood') === 'clean' && cardStatus('camera') === 'clean' && cardStatus('nested') === 'blocked' && cardStatus('legacy-short') === 'blocked', 'human controls and nested wrappers');
      if (document.querySelector('#nested .yt-lockup-view-model').dataset.noslopStatus) throw new Error('Nested lockup was processed twice');
      for (const id of ['shortbad', 'shortgood']) {
        if (document.querySelector('#' + id + ' [data-noslop-status]')) throw new Error('Nested Shorts were processed more than once');
      }
      return Object.fromEntries(['bad','human','native','camera','deep','channelid','verified','shortbad','shortgood','modern','nested'].map(id => [id, { status: cardStatus(id), visible: visible(id) }]));
    })()`);
    for (const id of ['bad', 'native', 'deep', 'channelid', 'verified', 'shortbad', 'modern','nested']) assert.deepEqual(initial[id], { status: 'blocked', visible: false }, id);
    for (const id of ['human', 'camera', 'shortgood']) assert.deepEqual(initial[id], { status: 'clean', visible: true }, id);
    assert.equal(await client.evaluate(`visible('shelf') && visible('shelf-wrapper') && visible('legacy-shelf')`), true, 'A blocked Short must not hide its shelf.');
    console.log('PASS: desktop, modern lockups, Shorts, shelves, native labels, full descriptions and channel IDs.');

    if (storeAssets) {
      await client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await client.evaluate(`(() => {
        const intro = document.createElement('header'); intro.id = 'store-intro';
        intro.style.cssText = 'max-width:1000px;margin:40px auto 24px;font:18px/1.5 Arial';
        intro.innerHTML = '<h1>NoSlop</h1><p>Example feed: local rules hide generated-content signals and keep human controls visible.</p>';
        document.body.prepend(intro);
      })()`);
      await captureImage(client, path.join(root, 'store_assets/screenshot-1-1280x800.png'));
      await client.evaluate(`document.getElementById('store-intro').remove()`);
      await client.send('Emulation.clearDeviceMetricsOverride');
    }

    await client.evaluate(`(async () => {
      const card = document.getElementById('camera');
      await waitFor(() => card.querySelectorAll('.noslop-title-btn').length === 2, 'media inspection action');
      const check = card.querySelectorAll('.noslop-title-btn')[1];
      check.click();
      if (!check.disabled || check.textContent !== 'Checking…') throw new Error('Media check must show a busy state');
      await waitFor(() => check.textContent === 'Unavailable', 'unavailable frame evidence');
      window.mediaInspectionResult = { status: 'analyzed', frameScores: [0.99,0.98,0.99], authorship: 'unknown', reason: 'Advisory model evidence.' };
      check.click();
      await waitFor(() => check.textContent === 'High visual signal', 'advisory result');
      if (!visible('camera') || cardStatus('camera') !== 'clean' || card.dataset.noslopAuthorship !== 'unknown') throw new Error('An advisory media score must not auto-block or prove authorship');
      window.mediaInspectionResult = { status: 'analyzed', frameScores: [0.01,0.02,0.03], authorship: 'unknown', reason: 'No conclusive evidence.' };
      check.click();
      await waitFor(() => check.textContent === 'Inconclusive', 'low model output must not claim human');
      check.focus();
      if (document.activeElement !== check) throw new Error('Media action must be keyboard focusable');
      card.querySelector('#video-title').href='/watch?v=recycled001';
      await waitFor(()=>check.textContent==='Check video'&&!card.dataset.noslopMediaScores,'recycled cards must discard old media results');
    })()`);
    console.log('PASS: frame-inspection busy/unavailable/advisory states; high and low model scores preserve unknown authorship and visibility.');

    await client.evaluate(`(async () => {
      const card = document.getElementById('camera');
      await new Promise(resolve => setTimeout(resolve, 250));
      card.querySelector('#menu').replaceChildren();
      await waitFor(() => card.querySelector('[data-noslop-inspect]'), 'Check video restored after YouTube replaces its menu');
      const button = card.querySelector('[data-noslop-inspect]');
      button.click();
      await waitFor(() => button.textContent === 'Inconclusive', 'restored Check video handler');
      if (!visible('camera') || card.querySelectorAll('[data-noslop-inspect]').length !== 1) throw new Error('Restored controls must be unique and preserve the card');
      window.mediaInspectionDelay = 300;
      button.click(); card.querySelector('#menu').replaceChildren();
      await waitFor(() => card.querySelector('[data-noslop-inspect]'), 'pending Check video restored');
      const restored = card.querySelector('[data-noslop-inspect]');
      if (!restored.disabled || restored.textContent !== 'Checking…') throw Error('Menu replacement lost the pending inspection');
      await waitFor(() => restored.textContent === 'Inconclusive', 'pending result reaches the replacement button');
      window.mediaInspectionDelay = 0;
    })()`);
    console.log('PASS: Check video survives menu replacement without duplicate controls.');

    await client.evaluate(`(async () => {
      const select = document.querySelectorAll; let scans = 0;
      document.querySelectorAll = function(selector) {
        if (selector.includes('ytd-rich-item-renderer') && selector.includes('ytd-video-renderer')) scans++;
        return select.call(this, selector);
      };
      try {
        for (let i = 0; i < 20; i++) dispatchEvent(new Event('yt-page-data-updated'));
        await new Promise(resolve => setTimeout(resolve, 750));
        if (scans !== 1) throw Error('A navigation burst must trigger one feed scan; got ' + scans);
      } finally { document.querySelectorAll = select; }
    })()`);
    console.log('PASS: 20 repeated page-data events coalesce into one feed scan.');

    if (process.argv.includes('--screenshot')) {
      for (const width of [390,1440]) {
        await client.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
        const geometry = await client.evaluate(`(() => {const card = document.getElementById('camera'); card.scrollIntoView();const button=card.querySelectorAll('.noslop-title-btn')[1];const rect=button.getBoundingClientRect();return {width:innerWidth,dpr:devicePixelRatio,button:{left:rect.left,right:rect.right,width:rect.width},font:getComputedStyle(button).fontFamily,overflow:document.documentElement.scrollWidth>innerWidth};})()`);
        assert.equal(geometry.width,width);
        assert.equal(geometry.overflow,false,'Media controls must not overflow the viewport');
        const imagePath = path.join(temp, `noslop-media-controls-${width}.png`);
        await captureImage(client, imagePath);
        console.log(JSON.stringify({mediaControlsScreenshot:imagePath,geometry}));
      }
      await client.evaluate(`document.documentElement.removeAttribute('dark');document.body.style.background='#fff';document.body.style.color='#0f172a';`);
      await client.evaluate(`waitFor(()=>getComputedStyle(document.querySelector('[data-noslop-inspect]')).color==='rgb(51, 65, 85)','light-page color transition')`);
      const contrast = await client.evaluate(`getComputedStyle(document.querySelector('[data-noslop-inspect]')).color`);
      assert.equal(contrast,'rgb(51, 65, 85)','Light-page controls need readable text');
      await client.evaluate(`document.documentElement.setAttribute('dark','');document.body.style.background='#0f0f0f';document.body.style.color='#f1f1f1';`);
      await client.send('Emulation.clearDeviceMetricsOverride');
    }

    const dynamic = await client.evaluate(`(async () => {
      const human = document.getElementById('human');
      human.querySelector('#video-title').firstChild.nodeValue = 'A freshly AI-generated movie';
      await waitFor(() => cardStatus('human') === 'blocked', 'text-only hydration');
      human.querySelector('#video-title').textContent = 'My bicycle repair guide';
      human.querySelector('#video-title').href = '/watch?v=humannew001';
      await waitFor(() => cardStatus('human') === 'clean' && visible('human'), 'blocked node reused for a human video');
      if (human.style.minHeight !== '70px' || human.style.margin !== '8px') throw new Error('Native card styles were lost');
      const signature = human.dataset.noslopSig;
      changeSettings({ stats: { newValue: { totalBlocked: 123 } } }, 'local');
      await new Promise(resolve => setTimeout(resolve, 250));
      if (human.dataset.noslopSig !== signature) throw new Error('Stats updates invalidated detection');
      changeSettings({ enabled: { newValue: false } }, 'sync');
      await waitFor(() => visible('bad'), 'disabled restores cards');
      await new Promise(resolve => setTimeout(resolve, 250));
      if (!visible('bad')) throw new Error('A stale request blocked while disabled');
      changeSettings({ enabled: { newValue: true }, placeholderMode: { newValue: true } }, 'sync');
      await waitFor(() => cardStatus('bad') === 'blocked' && document.getElementById('bad').previousElementSibling?.classList.contains('noslop-placeholder'), 'real placeholder');
      document.getElementById('bad').previousElementSibling.querySelector('button').click();
      if (!visible('bad') || cardStatus('bad') !== 'revealed') throw new Error('Real Show button failed');
      const badLink = document.getElementById('bad').querySelector('#video-title');
      badLink.href = '/watch?v=newbad00001'; badLink.textContent = 'A different AI-generated movie';
      await waitFor(() => cardStatus('bad') === 'blocked', 'recycled revealed card must be checked');
      changeSettings({ allowedChannels: { newValue: ['@fixture'] } }, 'sync');
      await waitFor(() => visible('bad') && visible('native'), 'allow entry overrides every block signal');
      changeSettings({ allowedChannels: { newValue: [] }, placeholderMode: { newValue: false } }, 'sync');
      await waitFor(() => cardStatus('bad') === 'blocked', 'removing allow entry rechecks');
      testMetadata.allow000001 = { videoId: 'allow000001', title: 'An AI-generated short film', channelId: 'UCabcdefghijklmnopqrstuv', channelName: 'Trusted ID' };
      changeSettings({ allowedChannels: { newValue: ['@other', 'UCabcdefghijklmnopqrstuv'] } }, 'sync');
      addCard('idallow', 'An AI-generated short film', { videoId: 'allow000001' });
      await waitFor(() => cardStatus('idallow') === 'clean', 'resolved ID allow entry overrides title and community blocks');
      changeSettings({ allowedChannels: { newValue: [] } }, 'sync');
      await waitFor(() => cardStatus('idallow') === 'blocked', 'removing ID allow entry rechecks');
      return true;
    })()`);
    assert.equal(dynamic, true);
    console.log('PASS: hydration, recycled nodes, stats isolation, disable, real reveal and allow overrides.');

    const lazy = await client.evaluate(`(async () => {
      const spacer = document.createElement('div'); spacer.style.height = '6000px'; document.querySelector('main').append(spacer);
      const card = addCard('offscreen', 'A bicycle repair lesson');
      card.scrollIntoView(); await waitFor(() => cardStatus('offscreen') === 'clean', 'first offscreen visit');
      window.scrollTo(0, 0); await new Promise(resolve => setTimeout(resolve, 200));
      card.querySelector('#video-title').textContent = 'AI-generated horror story';
      card.querySelector('#video-title').href = '/watch?v=changed0001';
      await new Promise(resolve => setTimeout(resolve, 250));
      card.scrollIntoView(); await waitFor(() => cardStatus('offscreen') === 'blocked', 'offscreen recycled card observed again');
      return true;
    })()`);
    assert.equal(lazy, true);
    const metrics = await client.send('Performance.getMetrics');
    const heap = metrics.metrics.find(metric => metric.name === 'JSHeapUsedSize').value / 1024 / 1024;
    console.log(`PASS: lazy scrolling and re-observation. Fixture heap: ${heap.toFixed(2)} MB.`);
    console.log('Chromium DOM regressions passed. Network and Chrome APIs were mocked; this is not a live-feed accuracy measurement.');
    const nativeTargets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const worker = nativeTargets.find(item => item.type === 'service_worker' && item.url.endsWith('/background/background.js'));
    assert.ok(worker, 'The unpacked extension service worker must load.');
    const workerClient = new CDPClient(worker.webSocketDebuggerUrl);
    try {
      await workerClient.connect();
      assert.equal(await workerClient.evaluate('typeof getVideoMetadata'), 'function', 'Native service worker includes metadata lookup');
      assert.equal(await workerClient.evaluate('chrome.scripting.getRegisteredContentScripts().then(list => list.length)'), 0);
      const { post, human } = require('./test-articles');
      await client.evaluate(`(() => {
        chrome.storage.sync.get = async () => ({ enabled: true });
        chrome.storage.onChanged.removeListener = () => {};
        chrome.runtime.onMessage = { addListener(fn) { window.articleMessage = fn; }, removeListener() {} };
        document.querySelector('main').innerHTML = '<article id="article" style="display:grid!important"></article>' +
          '<div role="article" id="neighbor"></div><article><blockquote>Generated by AI.</blockquote></article>' +
          '<article contenteditable>Written by ChatGPT.</article>';
        document.getElementById('article').textContent = ${JSON.stringify(post)};
        document.getElementById('neighbor').textContent = ${JSON.stringify(human)};
      })()`);
      for (const file of await workerClient.evaluate('articleFiles')) await client.evaluate(fs.readFileSync(path.join(root, file), 'utf8'));
      await client.evaluate(`(async () => {
        const article = document.getElementById('article');
        const notices = () => document.querySelectorAll('.noslop-article');
        await waitFor(() => notices().length === 1 && !visible('article') && visible('neighbor'), 'unlabeled article');
        notices()[0].shadowRoot.querySelector('button').click();
        if (article.style.display !== 'grid' || article.style.getPropertyPriority('display') !== 'important') throw Error('Reveal lost original display');
        const next = document.createElement('article');
        next.innerHTML = '<div class="entry-content"><h2>Title</h2><p>This post was written by AI.</p></div>';
        article.after(next);
        await waitFor(() => notices().length === 1 && next.lastChild.style.display === 'none', 'new nested post');
        next.querySelector('p').firstChild.data = 'This post was not written by AI.';
        await waitFor(() => !notices().length, 'recycled text');
        article.textContent = 'Written by ChatGPT.';
        await waitFor(() => !visible('article'), 'new content after reveal');
        const feed = document.createElement('section');
        const counts = () => sentMessages.filter(m => m.action === 'tabCountSync' && m.added > 0);
        const before = counts().length;
        feed.innerHTML = '<article>Written by AI.</article>'.repeat(120);
        article.after(feed);
        await waitFor(() => notices().length === 121, 'batch of new posts');
        if (counts().length !== before + 1 || counts().at(-1).added !== 120 || counts().at(-1).count !== 121) throw Error('Expected one exact batch');
        feed.querySelector('.noslop-article').remove();
        await waitFor(() => notices().length === 121, 'removed notice repaired');
        feed.querySelector('article').textContent = 'A human update.';
        const replacement = document.createElement('article');
        replacement.textContent = 'Generated by AI.';
        feed.append(replacement);
        await waitFor(() => replacement.style.display === 'none', 'replacement blocked');
        if (counts().length !== before + 2 || counts().at(-1).added !== 1 || counts().at(-1).count !== 121) throw Error('Equal-size replacement must count once');
        feed.remove();
        await waitFor(() => sentMessages.filter(m => m.action === 'tabCountSync').at(-1).count === 1, 'removed subtree counted');
        if (replacement.style.display === 'none' || feed.querySelector('.noslop-article')) throw Error('Detached posts must be restored');
        changeSettings({ enabled: { newValue: false } }, 'sync');
        if (!visible('article') || notices().length) throw Error('Pause did not restore articles');
        changeSettings({ enabled: { newValue: true } }, 'sync');
        if (visible('article')) throw Error('Resume did not filter posts');
        articleMessage({ action: 'stopArticles', match: location.protocol + '//' + location.hostname + '/*' }, {}, () => {});
        if (!visible('article') || notices().length) throw Error('Disabling site did not restore articles');
      })()`);
      console.log('PASS: opt-in article fixture, reveal, recycled posts, pause, resume and site removal.');
      if (fs.existsSync(path.join(root, 'models/community-forensics-int8.onnx'))) {
        const nativeMedia = await workerClient.evaluate(`(async()=>{
          await chrome.offscreen.createDocument({url:'media/offscreen.html',reasons:['WORKERS'],justification:'Verify local media worker boot and input validation.'});
          try { return await chrome.runtime.sendMessage({target:'noslop-media',videoId:'invalid',frames:[]}); }
          finally { await chrome.offscreen.closeDocument(); }
        })()`,25000);
        assert.equal(nativeMedia.status,'unavailable');
        assert.equal(nativeMedia.reason,'Invalid frame request','Native offscreen worker must load bundled code and validate its boundary');
        console.log('PASS: native offscreen document, bundled WASM worker boot and invalid-request rejection.');
      }
    } finally { workerClient.close(); }
    await client.send('Page.navigate', { url: worker.url.replace('/background/background.js', '/popup/popup.html') });
    let popup;
    for (let attempt = 0; attempt < 100; attempt++) {
      popup = await client.evaluate(`(() => { const brand = document.querySelector('.brand-name'); return brand ? { brand: brand.textContent, enabled: document.querySelector('#masterToggle').checked, entries: document.querySelector('#communityCountBadge').textContent } : null; })()`);
      if (popup && popup.entries !== '0 Entries') break;
      await pause(100);
    }
    assert.equal(popup?.brand, 'NoSlop 5.2');
    assert.equal(popup?.enabled, true);
    assert.ok(/46,884 Entries/.test(popup?.entries), 'Native popup loads bundled blocklist through Chrome storage');
    const popupBehavior = await client.evaluate(`(async () => {
      const wait = async predicate => { for (let i = 0; i < 100; i++) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 25)); } throw Error('Popup state did not persist'); };
      if (document.querySelector('#toggleEngineThumbnails')) throw Error('Ineffective thumbnail setting remains');
      const master = document.querySelector('#masterToggle'); master.click();
      await wait(async () => (await chrome.storage.sync.get('enabled')).enabled === false);
      if (document.querySelector('#statusBadge').textContent !== 'Paused') throw Error('Pause status missing');
      master.click(); await wait(async () => (await chrome.storage.sync.get('enabled')).enabled === true);
      for (const [key, inputId, listId, channel] of [
        ['blockedChannels','newChannelInput','channelList','Cleanup blocked channel'],
        ['allowedChannels','newAllowedChannelInput','allowedChannelList','@CleanupTrusted']
      ]) {
        const input = document.getElementById(inputId); input.focus(); input.value = channel;
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await wait(async () => (await chrome.storage.sync.get(key))[key]?.includes(channel));
        await wait(() => document.getElementById(listId).querySelector('.channel-delete-btn'));
        if (!input.getAttribute('aria-label')) throw Error('Personal-list input needs an accessible name');
        const remove = document.getElementById(listId).querySelector('.channel-delete-btn');
        if (!remove.getAttribute('aria-label')) throw Error('Remove button needs an accessible name');
        remove.click(); await wait(async () => (await chrome.storage.sync.get(key))[key]?.length === 0);
      }
      return { enabled: true, keyboardLists: true, persistedLists: true, accessibleNames: true };
    })()`);
    assert.equal(popupBehavior.keyboardLists, true);
    console.log('PASS: native popup pause/resume, keyboard list editing, persisted preferences and accessible names.');
    if (process.argv.includes('--screenshot')) {
      for (const state of ['enabled','paused','personal-lists']) {
        await client.evaluate(`(async () => {
          const master = document.getElementById('masterToggle');
          if (master.checked !== ${state!=='paused'}) master.click();
          if (${state==='personal-lists'}) {
            for (const [id,value] of [['newChannelInput','Cleanup blocked channel'],['newAllowedChannelInput','@CleanupTrusted']]) {
              const input = document.getElementById(id); input.value = value;
              input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',bubbles:true}));
            }
            for (let i=0;i<100;i++) {if(document.querySelectorAll('.channel-delete-btn').length===2) return;await new Promise(resolve=>setTimeout(resolve,25));}
            throw Error('Personal-list screenshot state did not render');
          }
        })()`);
        for (const width of [390,1440]) {
          await client.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
          const geometry = await client.evaluate(`document.fonts.ready.then(() => ({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,bodyWidth:document.body.getBoundingClientRect().width,overflow:document.documentElement.scrollWidth>innerWidth}))`);
          assert.equal(geometry.width,width); assert.equal(geometry.overflow,false);
          const imagePath = path.join(temp, `noslop-popup-${state}-${width}.png`);
          await captureImage(client, imagePath, { captureBeyondViewport: true });
          console.log(JSON.stringify({popupScreenshot:imagePath,state,geometry}));
        }
      }
      await client.evaluate(`document.querySelectorAll('.channel-delete-btn').forEach(button=>button.click())`);
      await pause(100);
    }
    console.log('PASS: native unpacked extension service worker, popup and Chrome storage.');
    if (storeAssets) {
      await client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await captureImage(client, path.join(root, 'store_assets/screenshot-2-1280x800.png'));
      const icon = fs.readFileSync(path.join(root, 'icons/icon128.png')).toString('base64');
      for (const [name,width,height] of [['small',440,280],['large',920,680]]) {
        await client.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await client.evaluate(`(async () => {
          document.body.style.cssText = 'margin:0;box-sizing:border-box;background:#09090b;color:#fafafa;font-family:Arial;display:flex;flex-direction:column;justify-content:space-between;width:${width}px;height:${height}px;padding:${width<500?28:60}px';
          document.body.innerHTML = '<header style="display:flex;align-items:center;gap:14px;font-size:${width<500?24:40}px"><img alt="" width="${width<500?44:72}" height="${width<500?44:72}" src="data:image/png;base64,${icon}">NoSlop</header><main><h1 style="font-size:${width<500?28:60}px;line-height:1.1;margin:0 0 14px">Local filters. Your rules.</h1><p style="font-size:${width<500?14:26}px;line-height:1.5;color:#a1a1aa;margin:0">Filter YouTube with community and personal rules.<br>Inspect video previews on demand.</p></main><footer style="font-size:${width<500?12:20}px;color:#a1a1aa">Local analysis · Personal overrides · Advisory preview checks</footer>';
          await document.fonts.ready; await Promise.all(Array.from(document.images, image => image.decode()));
        })()`);
        await captureImage(client, path.join(root, `store_assets/promo-${name}-${width}x${height}.png`));
      }
      console.log('PASS: store images generated from the actual popup/fixture; no copied control-panel implementation.');
    }
  } finally {
    try { await client?.send('Browser.close', {}, 3000); } catch {}
    client?.close(); browser?.kill(); server.close();
    await pause(300);
    const resolved = path.resolve(profile);
    if (path.dirname(resolved) === path.resolve(temp) && path.basename(resolved).startsWith('noslop-cdp-')) {
      fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}
module.exports = { CDPClient, browserPath, pause, root };
if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
