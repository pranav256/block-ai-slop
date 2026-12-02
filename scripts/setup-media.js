/** Install pinned optional inference assets; never fetch executable code at runtime. */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const runtimeVersion = '1.31.1';
const modelRevision = 'ac6ee457bea904a373065754107451793b56db00';
const modelHash = '968f113f1107d58bfc73444b6e87020e2d541780ad43b7a1ac3e3b18b86c2bbd';

async function download(url, destination, limit, algorithm, expected) {
  if (fs.existsSync(destination)) {
    const digest = crypto.createHash(algorithm).update(fs.readFileSync(destination)).digest(algorithm === 'sha512' ? 'base64' : 'hex');
    if (digest === expected) return;
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}): ${new URL(url).hostname}`);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > limit) throw new Error('Download size budget exceeded');
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks);
  const digest = crypto.createHash(algorithm).update(buffer).digest(algorithm === 'sha512' ? 'base64' : 'hex');
  if (digest !== expected) throw new Error('Asset checksum mismatch');
  fs.writeFileSync(destination, buffer);
}

(async () => {
  const tempRoot = process.platform === 'win32' ? path.join(os.homedir(), 'AppData/Local/Temp/opencode') : os.tmpdir();
  fs.mkdirSync(tempRoot, { recursive: true });
  const temp = fs.mkdtempSync(path.join(tempRoot, 'noslop-ort-'));
  try {
    const manifestResponse = await fetch(`https://registry.npmjs.org/onnxruntime-web/${runtimeVersion}`, { signal: AbortSignal.timeout(30000) });
    if (!manifestResponse.ok) throw new Error('Pinned runtime manifest unavailable');
    const manifest = await manifestResponse.json();
    const integrity = manifest.dist.integrity;
    if (!integrity.startsWith('sha512-')) throw new Error('Runtime SHA-512 integrity missing');
    const archive = path.join(tempRoot, `noslop-onnxruntime-web-${runtimeVersion}.tgz`);
    await download(manifest.dist.tarball, archive, 160000000, 'sha512', integrity.slice(7));
    const assets = ['dist/ort.wasm.min.js', 'dist/ort-wasm-simd-threaded.mjs', 'dist/ort-wasm-simd-threaded.wasm'];
    execFileSync('tar', ['-xzf', archive, '-C', temp, ...assets.map(file => `package/${file}`)], { windowsHide: true });
    const vendor = path.join(root, 'vendor/onnxruntime');
    fs.mkdirSync(vendor, { recursive: true });
    for (const file of assets) fs.copyFileSync(path.join(temp, 'package', file), path.join(vendor, path.basename(file)));
    const runtimeLicense = await fetch(`https://raw.githubusercontent.com/microsoft/onnxruntime/v${runtimeVersion}/LICENSE`, { signal: AbortSignal.timeout(30000) });
    if (!runtimeLicense.ok) throw new Error('Runtime license unavailable');
    fs.writeFileSync(path.join(vendor, 'LICENSE'), await runtimeLicense.text(), 'utf8');
    const runtimeNotices = await fetch(`https://raw.githubusercontent.com/microsoft/onnxruntime/v${runtimeVersion}/ThirdPartyNotices.txt`, { signal: AbortSignal.timeout(30000) });
    if (!runtimeNotices.ok) throw new Error('Runtime third-party notices unavailable');
    fs.writeFileSync(path.join(vendor, 'ThirdPartyNotices.txt'), await runtimeNotices.text(), 'utf8');
    fs.writeFileSync(path.join(vendor, 'source.json'), JSON.stringify({ package: manifest.name, version: runtimeVersion, integrity }, null, 2) + '\n');
    const models = path.join(root, 'models');
    fs.mkdirSync(models, { recursive: true });
    const modelPath = path.join(models, 'community-forensics-int8.onnx');
    await download(`https://huggingface.co/buildborderless/CommunityForensics-DeepfakeDet-ViT/resolve/${modelRevision}/onnx/model_int8.onnx`, modelPath, 23028026, 'sha256', modelHash);
    const licenseResponse = await fetch(`https://huggingface.co/buildborderless/CommunityForensics-DeepfakeDet-ViT/raw/${modelRevision}/LICENSE`, { signal: AbortSignal.timeout(30000) });
    if (!licenseResponse.ok) throw new Error('Model license unavailable');
    fs.writeFileSync(path.join(models, 'LICENSE'), await licenseResponse.text(), 'utf8');
    fs.writeFileSync(path.join(models, 'source.json'), JSON.stringify({ repo: 'buildborderless/CommunityForensics-DeepfakeDet-ViT', revision: modelRevision, sha256: modelHash, license: 'MIT', scope: 'Image classifier; preview-frame scores are advisory, not validated video authorship.' }, null, 2) + '\n');
    console.log(`Installed ONNX Runtime Web ${runtimeVersion} and optional local frame model (${fs.statSync(modelPath).size} bytes). Reload the extension and refresh YouTube. No remote inference or automatic frame-based blocking.`);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
