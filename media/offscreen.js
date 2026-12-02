/* The document exists only while the user requests local frame inspection. */
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.target !== 'noslop-media') return;
  const current = new Worker('worker.js');
  let finished = false;
  const finish = result => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    current.terminate();
    respond({ videoId: message.videoId, ...result });
  };
  const timeout = setTimeout(() => finish({ status: 'unavailable', authorship: 'unknown', reason: 'Local frame analysis exceeded its 20-second budget.' }), 20000);
  current.onmessage = event => finish(event.data);
  current.onerror = () => finish({ status: 'unavailable', authorship: 'unknown', reason: 'Optional model files are unavailable or incompatible.' });
  current.postMessage({ videoId: message.videoId, frames: message.frames });
  return true;
});
