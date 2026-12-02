const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
let decoded = 0;
const sandbox = { console, URL, Blob, Uint8Array, AbortController, setTimeout, clearTimeout,
  importScripts() {}, ort: {env:{wasm:{}}}, self:{location:{href:'https://local.test/media/worker.js'}},
  fetch: async () => new Response(new Uint8Array([0xff,0xd8,0xff,0xc0,0,11,8,0,180,1,64,1,1,0,0])),
  createImageBitmap: async () => {decoded++;return {width:320,height:180,close(){}};},
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync('media/worker.js','utf8'),sandbox);
const jpeg = (width,height)=>new Uint8Array([0xff,0xd8,0xff,0xc0,0,11,8,height>>8,height&255,width>>8,width&255,1,1,0,0]);
const webp = (width,height,kind='VP8 ') => {
  const payload = Buffer.alloc(kind === 'VP8L' ? 6 : 10);
  if (kind === 'VP8 ') {
    payload.set([0,0,0,0x9d,1,0x2a]); payload.writeUInt16LE(width,6); payload.writeUInt16LE(height,8);
  } else if (kind === 'VP8L') {
    payload[0]=0x2f; payload.writeUInt32LE((width-1)|((height-1)<<14),1);
  } else {
    payload.writeUIntLE(width-1,4,3); payload.writeUIntLE(height-1,7,3);
  }
  const bytes=Buffer.alloc(20+payload.length);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length-8,4); bytes.write('WEBP'+kind,8);
  bytes.writeUInt32LE(payload.length,16); payload.copy(bytes,20);
  return new Uint8Array(bytes);
};
assert.equal(sandbox.previewDimensions(jpeg(320,180)).width,320);
for (const kind of ['VP8 ','VP8L','VP8X']) {
  assert.equal(sandbox.previewDimensions(webp(800,450,kind)).width,800);
  assert.equal(sandbox.previewDimensions(webp(800,450,kind)).height,450);
  assert.throws(()=>sandbox.previewDimensions(webp(6000,4000,kind)),/pixel budget/);
  assert.throws(()=>sandbox.previewDimensions(webp(320,180,kind).slice(0,24)),/Invalid|dimensions/);
}
const animated=webp(320,180,'VP8X'); animated[20]=2;
assert.throws(()=>sandbox.previewDimensions(animated),/animated/i);
assert.throws(()=>sandbox.previewDimensions(jpeg(6000,4000)),/pixel budget/);
assert.throws(()=>sandbox.previewDimensions(new Uint8Array([1,2,3])),/format/);
(async()=>{
  await assert.rejects(sandbox.readImage('https://i.ytimg.com.attacker.test/image.jpg',new AbortController().signal),/host/);
  const image=await sandbox.readImage('https://i.ytimg.com/sb/abcdefghijk/M0.jpg',new AbortController().signal);
  assert.equal(image.bitmap.width,320);
  assert.equal(decoded,1);
  sandbox.fetch=async()=>new Response(webp(320,180));
  const webpImage=await sandbox.readImage('https://i.ytimg.com/sb/abcdefghijk/M0.jpg',new AbortController().signal);
  assert.equal(webpImage.bitmap.width,320,'Accept WebP magic even at a .jpg URL');
  assert.equal(decoded,2);
  sandbox.fetch=async()=>new Response(jpeg(6000,4000));
  await assert.rejects(sandbox.readImage('https://i.ytimg.com/sb/abcdefghijk/M0.jpg',new AbortController().signal),/pixel budget/);
  assert.equal(decoded,2,'Reject oversized dimensions before decoding');
  sandbox.fetch=async()=>new Response(webp(6000,4000));
  await assert.rejects(sandbox.readImage('https://i.ytimg.com/sb/abcdefghijk/M0.jpg',new AbortController().signal),/pixel budget/);
  assert.equal(decoded,2,'Reject oversized WebP before decoding');
  sandbox.fetch=async()=>new Response(new Uint8Array(1500001));
  await assert.rejects(sandbox.readImage('https://i.ytimg.com/sb/abcdefghijk/M0.jpg',new AbortController().signal),/byte budget/);
  assert.equal(decoded,2);
  console.log('PASS: preview host, byte and predecode pixel budgets; JPEG and still WebP dimensions.');
})().catch(error=>{console.error(error);process.exitCode=1;});
