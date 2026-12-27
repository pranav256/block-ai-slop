const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');

const noopEvent = { addListener: () => {} };
let messageHandler, permissionRemoved;
const chrome = {
  permissions: { onRemoved: { addListener: handler => { permissionRemoved = handler; } } },
  storage: {
    local: { get: async () => ({}), set: async () => {} },
    sync: { get: (_, callback) => callback({}), set: async () => {} }
  },
  runtime: {
    getManifest: () => ({ permissions: ['offscreen'] }),
    getURL: path => 'chrome-extension://noslop/' + path,
    onInstalled: noopEvent,
    onStartup: noopEvent,
    onMessage: { addListener: handler => { messageHandler = handler; } }
  },
  alarms: { create: async () => {}, onAlarm: noopEvent },
  tabs: {},
  action: { setBadgeBackgroundColor: () => {}, setBadgeText: () => {} }
};

const sandbox = { chrome, console, fetch: async () => ({ ok: false }), AbortController, TextDecoder, URL, setTimeout, clearTimeout };
vm.createContext(sandbox);
sandbox.importScripts = (...files) => {
  for (const file of files) vm.runInContext(fs.readFileSync('background/' + file, 'utf8'), sandbox);
};
vm.runInContext(fs.readFileSync('background/background.js', 'utf8'), sandbox);

const valid = sandbox.validateBlocklist({
  version: '2.1.0',
  updatedAt: '2026-11-03T00:00:00.000Z',
  channelsCount: 2,
  channels: [' Alpha ', 'Alpha', '@Beta']
});

if (!valid || valid.channels.length !== 2) {
  throw new Error('Valid blocklist was not normalized and deduplicated');
}
const bundled = JSON.parse(fs.readFileSync('community-blocklist.json', 'utf8'));
const bundledResult = sandbox.validateBlocklist(bundled);
if (!bundledResult || bundledResult.channels.length !== bundled.channelsCount) {
  throw new Error('Bundled blocklist failed validation');
}
if (sandbox.validateBlocklist({ version: '2', updatedAt: valid.updatedAt, channels: ['x'] })) {
  throw new Error('Malformed version was accepted');
}
if (sandbox.validateBlocklist({ version: '2.1.0', updatedAt: valid.updatedAt, channelsCount: 99, channels: ['x'] })) {
  throw new Error('Mismatched channel count was accepted');
}
if (sandbox.validateBlocklist({ version: '2.1.0', updatedAt: 'invalid', channels: ['x'] })) {
  throw new Error('Malformed timestamp was accepted');
}
if (sandbox.compareVersions('2.0.0', '1.9.9') <= 0 || sandbox.compareVersions('1.0.0', '1.0.0') !== 0) {
  throw new Error('Version comparison failed');
}

let countResponse;
messageHandler(
  { action: 'tabCountSync', count: 4 },
  { tab: { id: 12 } },
  response => { countResponse = response; }
);
if (countResponse?.currentTabCount !== 4) {
  throw new Error('Tab count sync failed');
}

messageHandler(
  { action: 'tabCountSync', count: -2 },
  { tab: { id: 12 } },
  response => { countResponse = response; }
);
if (countResponse?.currentTabCount !== 0) {
  throw new Error('Negative tab count was not clamped');
}

console.log('Background blocklist validation checks passed.');

(async () => {
  const storage = { remoteChannels: ['@Test', 'Rainy day'], remoteVideos: ['abcdefghijk'], communityVersion: '2.1.0' };
  const writes = [];
  chrome.storage.local.get = async () => storage;
  chrome.storage.local.set = async patch => { writes.push(patch); Object.assign(storage, patch); };
  await sandbox.ensureLocalTrainingData();
  assert.equal(storage.communityCount, 2);
  assert.equal(storage.remoteVideos[0], 'abcdefghijk');
  sandbox.NoSlopCommunity.init([], JSON.parse(JSON.stringify(storage.remoteChannels)));
  assert.ok(sandbox.NoSlopCommunity.isChannelBlocked('', '/@test').blocked);
  assert.ok(sandbox.NoSlopCommunity.isChannelBlocked('Rainy day').blocked);
  sandbox.fetch = async () => ({ ok: true, json: async () => valid });
  assert.ok((await sandbox.syncTrainingData()).success);
  assert.ok((await sandbox.syncTrainingData()).success);
  assert.equal(writes.length, 2, 'Unchanged revisions must not rebuild the list');
  assert.equal(storage.communityVersion, '2.1.0');
  const match = 'https://books.example.org/*';
  const sender = { url: chrome.runtime.getURL('popup/popup.html') };
  let registered, injected, stopped, granted = false;
  chrome.permissions.request = async ({ origins }) => {
    assert.equal(origins.join(), match);
    return granted;
  };
  chrome.permissions.remove = async () => { granted = false; return true; };
  chrome.scripting = {
    getRegisteredContentScripts: async () => registered ? [registered] : [],
    registerContentScripts: async ([script]) => { registered = script; },
    unregisterContentScripts: async () => { registered = null; },
    executeScript: async options => { injected = options; }
  };
  chrome.tabs.query = async filter => !filter.url || filter.url === match ? [{ id: 42 }] : [];
  chrome.tabs.sendMessage = async (id, message) => { stopped = message; };
  const setSite = enabled => new Promise(resolve => messageHandler({ action: 'setArticleSite', enabled, match }, sender, resolve));
  assert.equal(messageHandler({ action: 'setArticleSite', match, enabled: true }, { url: match }, () => {}), undefined);
  assert.equal(await sandbox.setArticleSite('https://*/*', true), undefined);
  assert.equal((await setSite(true)).denied, true);
  assert.equal(registered, undefined);
  granted = true;
  assert.ok((await setSite(true)).ok);
  assert.equal(registered.matches.join(), match);
  assert.equal(injected.target.tabId, 42);
  assert.deepEqual(registered.js, injected.files);
  assert.ok((await setSite(false)).ok);
  assert.ok(!registered && !granted && stopped.match === match);
  granted = true;
  await setSite(true);
  stopped = null;
  await permissionRemoved({ origins: [match] });
  assert.ok(!registered && stopped.action === 'stopArticles');
  console.log('Article host authorization, refusal, injection, removal and revocation passed.');

  const id = 'abcdefghijk';
  const details = { videoId: id, title: 'A title ☕ with } braces; "quotes" and \\slashes', author: 'A creator', channelId: 'UCabcdefghijklmnopqrstuv', shortDescription: 'Generated with Kling. A string with { braces } and ; semicolons.' };
  const html = `<script>var ytInitialPlayerResponse = ${JSON.stringify({ playabilityStatus: { status: 'OK' }, videoDetails: details })}; otherCode();</script>`;
  assertMetadata(sandbox.parseVideoMetadata(html, id), details);
  for (const doc of [html, html.replace('var ytInitialPlayerResponse', 'window["ytInitialPlayerResponse"]' + ' '.repeat(50))]) {
    for (let width = 1; width <= 64; width++) {
      const state = {};
      let parsed;
      for (let i = 0; i < doc.length && !state.done; i += width) {
        parsed = sandbox.parseVideoMetadata(doc.slice(i, i + width), id, state);
      }
      assertMetadata(parsed, details);
    }
  }
  if (sandbox.parseVideoMetadata(html, 'other_video') !== null) throw new Error('Wrong video metadata was accepted');
  if (sandbox.parseVideoMetadata(html.replace('"OK"', '"LOGIN_REQUIRED"'), id) !== null) throw new Error('Restricted video must fail open');
  if (sandbox.parseVideoMetadata('ytInitialPlayerResponse = {broken}', id) !== null) throw new Error('Malformed JSON was accepted');
  const template = `https://i.ytimg.com/sb/${id}/storyboard3_L$L/$N.jpg?sqp=fixture`;
  const spec = `${template}|48#27#100#10#10#1000#M$M#small|320#180#100#5#5#2000#M$M#signed`;
  const storyboard = sandbox.parseStoryboard(spec, id);
  if (!storyboard || storyboard.width !== 320) throw new Error('Select useful bounded preview resolution');
  const frames = sandbox.storyboardFrames(storyboard);
  if (frames.length !== 3 || frames[0].timeSeconds !== 30 || frames[1].timeSeconds !== 100 || frames[2].timeSeconds !== 170) throw new Error('Sample the actual video timeline at three distinct positions');
  if (frames.some(frame => !frame.url.includes('sigh=signed') || frame.url.includes('$'))) throw new Error('Resolve storyboard placeholders and signature');
  for (const bad of [template.replace('i.ytimg.com', 'i.ytimg.com.attacker.example'), template.replace(id, 'other_video'), template.replace('https:', 'http:'), template.replace('i.ytimg.com', 'user:password@i.ytimg.com')]) {
    if (sandbox.parseStoryboard(spec.replace(template, bad), id)) throw new Error('Untrusted storyboard source accepted');
  }
  if (sandbox.parseStoryboard(spec.replace('320#180#100#5#5', '9999#180#100#5#5'), id)) throw new Error('Oversized storyboard accepted');
  if ((await sandbox.inspectVideoFrames('bad')).authorship !== 'unknown') throw new Error('Missing evidence must remain unknown');
  let requests = 0;
  sandbox.fetch = async (url, options) => {
    requests++;
    if (options.credentials !== 'omit') throw new Error('Metadata must not include account cookies');
    return new Response(new ReadableStream({
      start(controller) {
        for (const byte of new TextEncoder().encode(html)) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      }
    }));
  };
  const [first, second] = await Promise.all([sandbox.getVideoMetadata(id), sandbox.getVideoMetadata(id)]);
  assertMetadata(first, details);
  assertMetadata(second, details);
  await sandbox.getVideoMetadata(id);
  if (requests !== 1) throw new Error('Concurrent and cached requests were not deduplicated');
  await sandbox.getVideoMetadata('https://attacker.example/');
  if (requests !== 1) throw new Error('Untrusted video ID reached fetch');

  let active = 0, maximum = 0;
  const releases = [];
  sandbox.fetch = async () => {
    active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => releases.push(resolve));
    active--;
    return new Response('Not found', { status: 404 });
  };
  const jobs = Array.from({ length: 30 }, (_, index) => sandbox.getVideoMetadata(String(index).padStart(11, '0')));
  for (let iteration = 0; iteration < 30; iteration++) {
    releases.splice(0).forEach(resolve => resolve());
    await new Promise(resolve => setImmediate(resolve));
  }
  const results = await Promise.all(jobs);
  if (maximum !== 2 || results.some(result => result !== null)) throw new Error('Concurrency limit or fail-open behavior failed');
  sandbox.fetch = async () => new Response('x'.repeat(3000001));
  if (await sandbox.getVideoMetadata('oversized01') !== null) throw new Error('Oversized response was accepted');
  let limitedRequests = 0;
  sandbox.fetch = async () => { limitedRequests++; return new Response('Rate limited', { status: 429 }); };
  await sandbox.getVideoMetadata('limited0001');
  await sandbox.getVideoMetadata('limited0002');
  if (limitedRequests !== 1) throw new Error('Rate limiting must pause further lookups');
  console.log('Public metadata parsing, credentials, cache, concurrency and failure checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });

function assertMetadata(actual, expected) {
  if (!actual || actual.title !== expected.title || actual.description !== expected.shortDescription || actual.channelId !== expected.channelId) {
    throw new Error('Metadata extraction failed');
  }
}
