const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { AVATAR_STATES, createGeneratedManifest } = require('../shared/avatar-schema');
const {
  applyEraseStrokes,
  applyCleanupStrokes,
  analyzeStateCrops,
  chromaToRgba,
  createCompositePreview,
  stateCrops
} = require('../main/avatar-image-processor');

test('chroma processing removes edge-connected green while preserving isolated features', () => {
  const width = 100;
  const height = 140;
  const data = Buffer.alloc(width * height * 3);
  for (let index = 0; index < width * height; index += 1) {
    data[index * 3] = 0;
    data[(index * 3) + 1] = 255;
    data[(index * 3) + 2] = 0;
  }
  for (let state = 0; state < 7; state += 1) {
    for (let y = (state * 20) + 6; y < (state * 20) + 14; y += 1) {
      for (let x = 35; x < 65; x += 1) {
        const offset = ((y * width) + x) * 3;
        data[offset] = 230;
        data[offset + 1] = 70;
        data[offset + 2] = 90;
      }
    }
  }

  const rgba = chromaToRgba(data, width, height, 3);
  assert.equal(rgba[3], 0);
  assert.equal(rgba[(((10 * width) + 50) * 4) + 3], 255);
  const states = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const crops = stateCrops(rgba, width, height, states);
  for (const state of states) {
    assert.ok(crops[state].width >= 30);
    assert.ok(crops[state].height >= 8);
  }
});

test('chroma processing removes green spill from anti-aliased feature edges', () => {
  const width = 80;
  const height = 80;
  const data = Buffer.alloc(width * height * 3);
  const paint = (x, y, r, g, b) => {
    const offset = ((y * width) + x) * 3;
    data[offset] = r;
    data[offset + 1] = g;
    data[offset + 2] = b;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) paint(x, y, 0, 255, 0);
  }
  for (let y = 30; y < 50; y += 1) {
    paint(29, y, 0, 128, 0);
    paint(50, y, 0, 128, 0);
    for (let x = 30; x < 50; x += 1) paint(x, y, 0, 0, 0);
  }
  const rgba = chromaToRgba(data, width, height, 3);
  const haloOffset = (((40 * width) + 29) * 4);
  assert.ok(rgba[haloOffset + 3] > 80 && rgba[haloOffset + 3] < 190);
  assert.ok(rgba[haloOffset + 1] < 35);
  assert.equal(rgba[(((40 * width) + 35) * 4) + 3], 255);
});

test('chroma processing keeps non-green edge color while suppressing green matte', () => {
  const width = 80;
  const height = 80;
  const data = Buffer.alloc(width * height * 3);
  const paint = (x, y, r, g, b) => {
    const offset = ((y * width) + x) * 3;
    data[offset] = r;
    data[offset + 1] = g;
    data[offset + 2] = b;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) paint(x, y, 0, 255, 0);
  }
  for (let y = 30; y < 50; y += 1) {
    paint(29, y, 90, 202, 45);
    for (let x = 30; x < 50; x += 1) paint(x, y, 180, 150, 90);
  }
  const rgba = chromaToRgba(data, width, height, 3);
  const edgeOffset = (((40 * width) + 29) * 4);
  assert.ok(rgba[edgeOffset + 3] > 40 && rgba[edgeOffset + 3] < 220);
  assert.ok(rgba[edgeOffset] > 130);
  assert.ok(rgba[edgeOffset + 2] > 60);
  assert.ok(rgba[edgeOffset + 1] < rgba[edgeOffset]);
});

test('manual mapping mode preserves a bordered sheet and proposes an inner crop', () => {
  const width = 100;
  const height = 100;
  const rgba = Buffer.alloc(width * height * 4);
  const mark = (x, y) => { rgba[(((y * width) + x) * 4) + 3] = 255; };
  for (let x = 0; x < width; x += 1) {
    mark(x, 0);
    mark(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    mark(0, y);
    mark(width - 1, y);
  }
  for (let y = 42; y < 58; y += 1) {
    for (let x = 35; x < 65; x += 1) mark(x, y);
  }

  assert.throws(() => stateCrops(rgba, width, height, ['neutral']), /borders or labels/);
  const analysis = analyzeStateCrops(
    rgba,
    width,
    height,
    ['neutral'],
    { allowManualMapping: true }
  );
  assert.equal(analysis.warnings[0].code, 'extra-content');
  assert.ok(analysis.crops.neutral.x > 0);
  assert.ok(analysis.crops.neutral.width < width * 0.8);
});

test('soft erase cleanup removes the center and feathers the sprite edge', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-animator-erase-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const assets = path.join(directory, 'assets');
  await fs.mkdir(assets);
  const sheetPath = path.join(assets, 'eyes.png');
  await sharp({ create: { width: 1536, height: 2752, channels: 4, background: '#ff5078ff' } })
    .png()
    .toFile(sheetPath);
  await applyEraseStrokes({
    directory,
    edits: {
      eyes: [{ radius: 40, softness: 0.6, points: [{ x: 100, y: 100 }] }]
    }
  });
  const { data, info } = await sharp(sheetPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alphaAt = (x, y) => data[(((y * info.width) + x) * 4) + 3];
  assert.equal(alphaAt(100, 100), 0);
  assert.ok(alphaAt(136, 100) > 0 && alphaAt(136, 100) < 255);
  assert.equal(alphaAt(150, 100), 255);
});

test('reveal cleanup restores pixels from a retained source sheet and keeps the baked final', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-animator-reveal-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const assets = path.join(directory, 'assets');
  await fs.mkdir(assets);
  const sheetPath = path.join(assets, 'eyes.png');
  await sharp({ create: { width: 1536, height: 2752, channels: 4, background: '#ff5078ff' } })
    .png()
    .toFile(sheetPath);
  const erase = { radius: 40, softness: 0.6, points: [{ x: 100, y: 100 }], mode: 'erase' };
  await applyCleanupStrokes({ directory, edits: { eyes: [erase] } });
  assert.equal((await sharp(sheetPath).ensureAlpha().raw().toBuffer())[(((100 * 1536) + 100) * 4) + 3], 0);
  await applyCleanupStrokes({
    directory,
    edits: { eyes: [{ ...erase, mode: 'reveal' }] }
  });
  const restored = await sharp(sheetPath).ensureAlpha().raw().toBuffer();
  assert.equal(restored[(((100 * 1536) + 100) * 4) + 3], 255);
  await fs.access(path.join(assets, 'eyes-source.png'));
});

test('composite preview renders generated neutral sprites over the featureless base', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-animator-preview-'));
  const assets = path.join(directory, 'assets');
  await fs.mkdir(assets);
  try {
    await sharp({ create: { width: 2752, height: 1536, channels: 3, background: '#d8a184' } })
      .jpeg()
      .toFile(path.join(assets, 'base.jpg'));
    const sprites = {};
    for (const kind of Object.keys(AVATAR_STATES)) {
      await sharp({ create: { width: 1536, height: 2752, channels: 4, background: '#00000000' } })
        .composite([{
          input: Buffer.from('<svg width="180" height="80"><rect width="180" height="80" rx="30" fill="#35243b"/></svg>'),
          left: 20,
          top: 20
        }])
        .png()
        .toFile(path.join(assets, `${kind}.png`));
      sprites[kind] = Object.fromEntries(AVATAR_STATES[kind].map(state => [state, {
        x: 20,
        y: 20,
        width: 180,
        height: 80
      }]));
    }
    const manifest = createGeneratedManifest({
      id: 'avatar-previewtest',
      name: 'Preview Test',
      revision: 'previewrevision',
      sprites
    });
    const destination = path.join(directory, 'preview.jpg');
    await createCompositePreview({ directory, manifest, destination });
    const metadata = await sharp(destination).metadata();
    assert.equal(metadata.width, 2752);
    assert.equal(metadata.height, 1536);
    assert.equal(metadata.format, 'jpeg');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
