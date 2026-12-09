const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const rootDir = path.join(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

console.log('Building the local Chrome Web Store package...');
const manifestPath = path.join(rootDir, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

if (manifest.manifest_version !== 3) {
  throw new Error('Manifest version must be 3 for Chrome Web Store!');
}
if (manifest.description.length > 132) {
  throw new Error(`Manifest description exceeds 132 chars (${manifest.description.length})!`);
}
const runtimePaths = [
  'manifest.json',
  'community-blocklist.json',
  'LICENSE',
  'background',
  'content',
  'popup',
  'media',
  'vendor',
  'models',
  'icons'
];

const zipName = `noslop-v${manifest.version}-chrome-web-store.zip`;
const zipPath = path.join(distDir, zipName);
const quote = value => `'${value.replace(/'/g, "''")}'`;
fs.mkdirSync(distDir, { recursive: true });
const stageDir = fs.mkdtempSync(path.join(distDir, 'stage-'));
try {
  for (const relative of runtimePaths) {
    fs.cpSync(path.join(rootDir, relative), path.join(stageDir, relative), { recursive: true });
  }
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -Path ${quote(path.join(stageDir, '*'))} -DestinationPath ${quote(zipPath)} -Force`], { windowsHide: true });
} finally {
  if (path.dirname(path.resolve(stageDir)) !== path.resolve(distDir) || !path.basename(stageDir).startsWith('stage-')) {
    throw new Error('Refusing to remove a staging directory outside dist.');
  }
  fs.rmSync(stageDir, { recursive: true, force: true });
}
const stats = fs.statSync(zipPath);
console.log(JSON.stringify({ output: zipPath, bytes: stats.size, version: manifest.version }));
