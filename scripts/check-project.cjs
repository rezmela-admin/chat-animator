const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const codeFiles = [
  'main.js',
  'main/avatar-generation-service.js',
  'main/avatar-image-processor.js',
  'main/avatar-library.js',
  'main/credential-store.js',
  'preload.js',
  'avatar/avatar-data.js',
  'shared/fit-schema.js',
  'shared/avatar-schema.js',
  'src/fit-store.js',
  'src/avatar-renderer.js',
  'src/sprite-mapper.js',
  'src/avatar-generator-view.js',
  'src/avatar-studio-app.js',
  'src/audio-analyzer.js',
  'src/expression-controller.js',
  'src/app.js',
  'scripts/capture-avatar.cjs',
  'scripts/smoke-main.cjs',
  'scripts/check-project.cjs'
];

const failures = [];
const fail = message => failures.push(message);
const readJson = relativePath => JSON.parse(fs.readFileSync(path.join(root, relativePath), 'utf8'));

for (const relativePath of codeFiles) {
  const result = spawnSync(process.execPath, ['--check', relativePath], { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) fail(`${relativePath}: ${result.stderr.trim() || 'syntax check failed'}`);
}

for (const jsonPath of ['package.json', 'facial-fit.json', 'avatar/avatar.json', 'avatar/avatar-source.json']) {
  try { readJson(jsonPath); } catch (error) { fail(`${jsonPath}: ${error.message}`); }
}

try {
  const manifest = readJson('avatar/avatar.json');
  const browserManifestPath = path.join(root, 'avatar', 'avatar-data.js');
  const browserManifestSource = fs.readFileSync(browserManifestPath, 'utf8').replace(/\r\n/g, '\n');
  const browserManifestPrefix = "'use strict';\nwindow.ChatAnimatorAvatarManifest = ";
  if (!browserManifestSource.startsWith(browserManifestPrefix) || !browserManifestSource.endsWith(';\n')) {
    fail('avatar/avatar-data.js has an invalid generated wrapper');
  } else {
    const browserManifest = JSON.parse(browserManifestSource.slice(browserManifestPrefix.length, -2));
    if (JSON.stringify(browserManifest) !== JSON.stringify(manifest)) {
      fail('avatar/avatar-data.js is out of sync with avatar/avatar.json');
    }
  }
  const definition = manifest.avatar.published?.definition || manifest.avatar.published || manifest.avatar;
  const assets = definition.assetPack || manifest.avatar.assetPack;
  const optimization = manifest.avatar.edgeOptimization;
  if (optimization) {
    const sourcePath = path.join(root, 'avatar', optimization.sourceManifest);
    if (!fs.existsSync(sourcePath)) {
      fail(`Missing optimization source manifest: avatar/${optimization.sourceManifest}`);
    } else {
      const sourceBytes = fs.readFileSync(sourcePath);
      const sourceHash = createHash('sha256').update(sourceBytes).digest('hex');
      const sourceManifest = JSON.parse(sourceBytes.toString('utf8'));
      const sourceDefinition = sourceManifest.avatar.published?.definition || sourceManifest.avatar.published || sourceManifest.avatar;
      const sourceAssets = sourceDefinition.assetPack || sourceManifest.avatar.assetPack;
      const sourceId = sourceDefinition.id || sourceAssets.id;
      if (optimization.sourceManifestSha256 !== sourceHash) fail('Avatar source-manifest hash does not match optimization metadata');
      if (optimization.sourceAvatarId !== sourceId) fail('Avatar source identity does not match optimization metadata');
    }
  }
  for (const kind of ['basePortrait', 'eyes', 'brows', 'mouth']) {
    const asset = assets[kind];
    if (!asset?.src) {
      fail(`avatar/avatar.json: missing ${kind}.src`);
      continue;
    }
    const assetPath = path.join(root, 'avatar', asset.src);
    if (!fs.existsSync(assetPath)) fail(`Missing avatar asset: avatar/${asset.src}`);
    if (!(Number(asset.width) > 0) || !(Number(asset.height) > 0)) fail(`Invalid dimensions for ${kind}`);
    for (const [state, crop] of Object.entries(asset.sprites || {})) {
      const withinSheet = crop.x >= 0 && crop.y >= 0 && crop.width > 0 && crop.height > 0
        && crop.x + crop.width <= asset.width && crop.y + crop.height <= asset.height;
      if (!withinSheet) fail(`${kind}.${state}: crop is outside its sprite sheet`);
    }
  }
} catch (error) {
  fail(`Avatar validation failed: ${error.message}`);
}

try {
  for (const htmlFile of ['index.html', 'creator.html']) {
    const html = fs.readFileSync(path.join(root, htmlFile), 'utf8');
    for (const match of html.matchAll(/<(?:script|link)\s+[^>]*(?:src|href)="([^"]+)"/g)) {
      if (!fs.existsSync(path.join(root, match[1]))) fail(`Missing file referenced by ${htmlFile}: ${match[1]}`);
    }
  }
} catch (error) {
  fail(`index.html validation failed: ${error.message}`);
}

if (failures.length) {
  console.error(failures.map(message => `- ${message}`).join('\n'));
  process.exit(1);
}

console.log(`Project checks passed (${codeFiles.length} scripts and avatar assets validated).`);
