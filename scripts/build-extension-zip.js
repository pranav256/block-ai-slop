const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const manifest = require('../manifest.json');
if (manifest.manifest_version !== 3 || manifest.description.length > 132) throw Error('Invalid store manifest');

const common = [
  'LICENSE', manifest.background.service_worker, ...Object.values(manifest.icons),
  manifest.action.default_popup, 'popup/popup.css', 'popup/popup.js',
  ...manifest.content_scripts.flatMap(script => [...script.js, ...script.css]),
  'content/articles.js', 'content/engines/articleModel.js', 'content/engines/articleEngine.js'
];
const assets = {
  'models/community-forensics-int8.onnx': '968f113f1107d58bfc73444b6e87020e2d541780ad43b7a1ac3e3b18b86c2bbd',
  'vendor/onnxruntime/ort-wasm-simd-threaded.mjs': '30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3',
  'vendor/onnxruntime/ort-wasm-simd-threaded.wasm': '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d',
  'vendor/onnxruntime/ort.wasm.min.js': 'b8a78c408c40da65fdc8ba0846f7b2948e92a4c6d6b23cc8e4165e428ad95443'
};
const media = [
  'media/offscreen.html', 'media/offscreen.js', 'media/worker.js', ...Object.keys(assets),
  'models/LICENSE', 'models/source.json', 'vendor/onnxruntime/LICENSE',
  'vendor/onnxruntime/ThirdPartyNotices.txt', 'vendor/onnxruntime/source.json'
];

fs.mkdirSync(dist, { recursive: true });
const stage = fs.mkdtempSync(path.join(dist, 'stage-'));
function copy(file) {
  const source = path.join(root, file);
  if (assets[file] && createHash('sha256').update(fs.readFileSync(source)).digest('hex') !== assets[file]) {
    throw Error('Unexpected asset checksum for ' + file);
  }
  fs.cpSync(source, path.join(stage, file));
}
function pack(name, config) {
  fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(config));
  const output = path.join(dist, 'noslop-v' + config.version + '-' + name + '.zip');
  const quote = value => "'" + value.replaceAll("'", "''") + "'";
  execFileSync('powershell.exe', ['-NoProfile', '-Command',
    "$ErrorActionPreference='Stop'; Compress-Archive -Path " + quote(path.join(stage, '*')) + ' -DestinationPath ' + quote(output) + ' -Force'
  ], { windowsHide: true });
  console.log(JSON.stringify({ output, bytes: fs.statSync(output).size }));
}
try {
  common.forEach(copy);
  const lite = structuredClone(manifest);
  lite.name += ' Lite';
  lite.permissions = lite.permissions.filter(permission => permission !== 'offscreen');
  lite.host_permissions = lite.host_permissions.filter(host => !host.includes('ytimg.com'));
  delete lite.content_security_policy;
  pack('lite', lite);
  if (!process.argv.includes('--lite')) {
    media.forEach(copy);
    fs.writeFileSync(path.join(stage, 'community-blocklist.json'), JSON.stringify(require('../community-blocklist.json')));
    pack('chrome-web-store', manifest);
  }
} finally {
  if (path.dirname(path.resolve(stage)) !== dist || !path.basename(stage).startsWith('stage-')) throw Error('Invalid stage');
  fs.rmSync(stage, { recursive: true, force: true });
}
