const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeFit, SCHEMA_VERSION } = require('../shared/fit-schema');
const { FitStore } = require('../src/fit-store');

test('normalizeFit supplies a complete, versioned fit', () => {
  const fit = normalizeFit({});
  assert.equal(fit.version, SCHEMA_VERSION);
  assert.deepEqual(fit.offsets.eyes, { x: 0, y: 0 });
  assert.deepEqual(fit.featureScales.mouth, { x: 1, y: 1 });
  assert.deepEqual(fit.avatarView, { x: 0, y: 0, scale: 1 });
  assert.equal(fit.settings.source, 'loopback');
});

test('normalizeFit clamps untrusted numeric and choice values', () => {
  const fit = normalizeFit({
    version: SCHEMA_VERSION,
    offsets: { eyes: { x: 99, y: -99 } },
    featureScales: { eyes: { x: 0, y: 100 } },
    avatarView: { x: 99, y: -99, scale: 10 },
    settings: {
      sensitivity: 30,
      smoothing: 'not-a-number',
      articulation: 100,
      blinkRate: -4,
      source: 'remote-url',
      scaleTarget: 'unknown'
    }
  });
  assert.deepEqual(fit.offsets.eyes, { x: 3, y: -3 });
  assert.deepEqual(fit.featureScales.eyes, { x: 0.45, y: 3 });
  assert.deepEqual(fit.avatarView, { x: 2, y: -2, scale: 3 });
  assert.equal(fit.settings.sensitivity, '6');
  assert.equal(fit.settings.smoothing, '0.45');
  assert.equal(fit.settings.articulation, '2.5');
  assert.equal(fit.settings.blinkRate, '2');
  assert.equal(fit.settings.source, 'loopback');
  assert.equal(fit.settings.scaleTarget, 'eyes');
});

test('FitStore resets geometry when the saved avatar is different', async () => {
  const store = new FitStore({
    loadFacialFit: async () => ({
      version: SCHEMA_VERSION,
      avatarId: 'old-avatar',
      offsets: { eyes: { x: 0.5, y: 0.25 } },
      settings: { sensitivity: '2.1', source: 'input' }
    })
  }, require('../shared/fit-schema'));
  const fit = await store.load('new-avatar');
  assert.equal(fit.avatarId, 'new-avatar');
  assert.deepEqual(fit.offsets.eyes, { x: 0, y: 0 });
  assert.equal(fit.settings.sensitivity, '2.1');
  assert.equal(fit.settings.source, 'input');
});

test('FitStore serializes writes and normalizes the saved result', async () => {
  const order = [];
  const store = new FitStore({
    saveFacialFit: async fit => {
      order.push(`start:${fit.settings.sensitivity}`);
      await new Promise(resolve => setTimeout(resolve, 5));
      order.push(`end:${fit.settings.sensitivity}`);
      return fit;
    }
  }, require('../shared/fit-schema'));
  await Promise.all([
    store.save({ version: SCHEMA_VERSION, settings: { sensitivity: 1 } }, 'avatar'),
    store.save({ version: SCHEMA_VERSION, settings: { sensitivity: 2 } }, 'avatar')
  ]);
  assert.deepEqual(order, ['start:1', 'end:1', 'start:2', 'end:2']);
});

test('version 1 audio workarounds migrate to the new response defaults', () => {
  const fit = normalizeFit({
    version: 1,
    settings: { sensitivity: '3', smoothing: '0.1', source: 'loopback' }
  });
  assert.equal(fit.version, SCHEMA_VERSION);
  assert.equal(fit.settings.sensitivity, '1');
  assert.equal(fit.settings.smoothing, '0.45');
  assert.equal(fit.settings.articulation, '1');
});
