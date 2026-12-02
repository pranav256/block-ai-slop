/* Pinned local model; no pixels, titles, or video IDs go to a classification service. */
importScripts('../vendor/onnxruntime/ort.wasm.min.js');
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = new URL('../vendor/onnxruntime/', self.location.href).href;

function previewDimensions(bytes) {
  const bounded = (width, height) => {
    if (!width || !height || width > 4096 || height > 4096) throw new Error('Preview pixel budget exceeded');
    return { width, height };
  };
  const tag = offset => String.fromCharCode(...bytes.subarray(offset, offset+4));
  if (bytes.length >= 12 && tag(0) === 'RIFF' && tag(8) === 'WEBP') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(4, true) + 8 !== bytes.length) throw new Error('Invalid WebP length');
    let dimensions;
    let at = 12;
    while (at + 8 <= bytes.length) {
      const kind = tag(at), length = view.getUint32(at+4, true), data = at+8;
      if (data + length > bytes.length) throw new Error('Invalid WebP chunk');
      let size;
      if (kind === 'VP8X' && length >= 10) {
        if (bytes[data] & 2) throw new Error('Animated previews are unsupported');
        const uint24 = offset => bytes[offset] + bytes[offset+1]*256 + bytes[offset+2]*65536;
        size = bounded(1+uint24(data+4), 1+uint24(data+7));
      } else if (kind === 'VP8 ' && length >= 10 && !(bytes[data] & 1) &&
          bytes[data+3] === 0x9d && bytes[data+4] === 1 && bytes[data+5] === 0x2a) {
        size = bounded(view.getUint16(data+6, true) & 0x3fff, view.getUint16(data+8, true) & 0x3fff);
      } else if (kind === 'VP8L' && length >= 5 && bytes[data] === 0x2f && !(bytes[data+4] & 0xe0)) {
        const bits = view.getUint32(data+1, true);
        size = bounded(1+(bits & 0x3fff), 1+((bits >>> 14) & 0x3fff));
      } else if (kind === 'ANIM' || kind === 'ANMF') throw new Error('Animated previews are unsupported');
      if (size) {
        if (dimensions && (size.width !== dimensions.width || size.height !== dimensions.height)) throw new Error('Invalid WebP dimensions');
        dimensions = size;
      }
      at = data + length + (length & 1);
    }
    if (dimensions && at === bytes.length) return dimensions;
    throw new Error('Preview dimensions unavailable');
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('Unsupported preview format');
  let at = 2;
  while (at + 8 < bytes.length) {
    if (bytes[at++] !== 0xff) throw new Error('Invalid preview image');
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    if (marker === 0xda || marker === 0xd9) break;
    const length = bytes[at] * 256 + bytes[at+1];
    if (length < 2 || at + length > bytes.length) break;
    if ([0xc0,0xc1,0xc2].includes(marker)) {
      const height = bytes[at+3]*256+bytes[at+4], width = bytes[at+5]*256+bytes[at+6];
      return bounded(width, height);
    }
    at += length;
  }
  throw new Error('Preview dimensions unavailable');
}

async function readImage(url, signal) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !/(^|\.)ytimg\.com$/.test(parsed.hostname) || parsed.username || parsed.password || parsed.port) throw new Error('Unsupported preview host');
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > 1500000) throw new Error('Preview unavailable');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1500000) throw new Error('Preview byte budget exceeded');
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  const blob = new Blob(chunks);
  previewDimensions(new Uint8Array(await blob.arrayBuffer()));
  const bitmap = await createImageBitmap(blob);
  if (bitmap.width > 4096 || bitmap.height > 4096) { bitmap.close(); throw new Error('Preview pixel budget exceeded'); }
  return { bitmap, bytes: size };
}

self.onmessage = async event => {
  const { videoId, frames } = event.data;
  let session;
  const images = new Map();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId) || !Array.isArray(frames) || frames.length !== 3) throw new Error('Invalid frame request');
    session = await ort.InferenceSession.create(new URL('../models/community-forensics-int8.onnx', self.location.href).href, {
      executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false,
    });
    const canvas = new OffscreenCanvas(384, 384);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const mean = [0.48145466, 0.4578275, 0.40821073];
    const std = [0.26862954, 0.26130258, 0.27577711];
    const tensorData = new Float32Array(3 * 384 * 384);
    const scores = [];
    let inferenceMs = 0, downloadBytes = 0;
    for (const frame of frames) {
      const parsed = new URL(frame.url);
      if (!parsed.pathname.startsWith(`/sb/${videoId}/`)) throw new Error('Preview does not match video');
      if (!images.has(frame.url)) {
        const image = await readImage(frame.url, controller.signal);
        images.set(frame.url, image.bitmap);
        downloadBytes += image.bytes;
      }
      const image = images.get(frame.url);
      if (![frame.x, frame.y, frame.width, frame.height].every(Number.isSafeInteger) || frame.x < 0 || frame.y < 0 ||
          frame.width < 160 || frame.height < 90 || frame.x + frame.width > image.width || frame.y + frame.height > image.height) throw new Error('Invalid preview crop');
      const scale = 440 / Math.min(frame.width, frame.height);
      const cropWidth = 384 / scale, cropHeight = 384 / scale;
      context.drawImage(image, frame.x + (frame.width-cropWidth)/2, frame.y + (frame.height-cropHeight)/2, cropWidth, cropHeight, 0, 0, 384, 384);
      const pixels = context.getImageData(0, 0, 384, 384).data;
      for (let i = 0; i < 384*384; i++) {
        for (let c = 0; c < 3; c++) tensorData[c*384*384+i] = (pixels[i*4+c]/255-mean[c])/std[c];
      }
      const input = new ort.Tensor('float32', tensorData, [1,3,384,384]);
      const start = performance.now();
      const outputs = await session.run({ pixel_values: input });
      inferenceMs += performance.now()-start;
      const logit = outputs[session.outputNames[0]].data[0];
      if (!Number.isFinite(logit)) throw new Error('Invalid model output');
      scores.push(1/(1+Math.exp(-logit)));
      input.dispose();
      for (const output of Object.values(outputs)) output.dispose();
    }
    const sorted = [...scores].sort((a,b)=>a-b);
    await session.release();
    session = null;
    self.postMessage({ status: 'analyzed', authorship: 'unknown', model: 'Community Forensics INT8',
      modelRevision: 'ac6ee457bea904a373065754107451793b56db00', frameScores: scores, medianScore: sorted[1],
      sampledTimes: frames.map(frame=>frame.timeSeconds), inferenceMs, downloadBytes,
      reason: 'Image-model evidence from three preview frames; video authorship and audio remain unverified.' });
  } catch (error) {
    self.postMessage({ status: 'unavailable', authorship: 'unknown', reason: String(error.message || 'Local frame analysis failed').slice(0,200) });
  } finally {
    clearTimeout(timeout);
    controller.abort();
    for (const image of images.values()) image.close();
    await session?.release();
  }
};
