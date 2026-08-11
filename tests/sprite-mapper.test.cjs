'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { AVATAR_STATES } = require('../shared/avatar-schema');
const { SpriteMapper, SPRITE_MAPPER_STATES } = require('../src/sprite-mapper');

test('sprite mapper exposes every renderer state in manifest order', () => {
  assert.equal(typeof SpriteMapper, 'function');
  assert.deepEqual(SPRITE_MAPPER_STATES, AVATAR_STATES);
});

test('moving a crop against a sheet edge preserves its selected size', () => {
  const mapper = Object.create(SpriteMapper.prototype);
  mapper.group = 'eyes';
  mapper.definition = {
    assetPack: { eyes: { width: 100, height: 80 } }
  };
  assert.deepEqual(mapper.normalizeCrop({ x: 95, y: 75, width: 20, height: 10 }), {
    x: 80,
    y: 70,
    width: 20,
    height: 10
  });
});

test('preview layers stay inside the avatar while being moved or scaled', () => {
  const mapper = Object.create(SpriteMapper.prototype);
  assert.deepEqual(mapper.normalizeLayout({ x: 0.95, y: -0.2, width: 0.2, height: 0.3 }), {
    x: 0.8,
    y: 0,
    width: 0.2,
    height: 0.3
  });
});

test('feature magnification is stored independently for every facial state', () => {
  const mapper = Object.create(SpriteMapper.prototype);
  mapper.group = 'mouth';
  mapper.stateByGroup = { mouth: 'rounded' };
  mapper.layout = {
    mouth: {
      rounded: { x: 0.4, y: 0.4, width: 0.1, height: 0.1 },
      smileBiased: { x: 0.35, y: 0.4, width: 0.2, height: 0.1 }
    }
  };
  mapper.layoutScaleBase = JSON.parse(JSON.stringify(mapper.layout));
  mapper.layerScaleByState = { mouth: { rounded: 1, smileBiased: 1 } };
  mapper.syncLayerControls = () => {};
  mapper.renderPreview = () => {};

  mapper.setLayerScale(1.5, { dirty: false });
  assert.ok(Math.abs(mapper.layout.mouth.rounded.width - 0.15) < 1e-9);
  assert.equal(mapper.layout.mouth.smileBiased.width, 0.2);
  assert.equal(mapper.layerScaleByState.mouth.rounded, 1.5);
  assert.equal(mapper.layerScaleByState.mouth.smileBiased, 1);

  mapper.stateByGroup.mouth = 'smileBiased';
  mapper.setLayerScale(0.5, { dirty: false });
  assert.ok(Math.abs(mapper.layout.mouth.rounded.width - 0.15) < 1e-9);
  assert.equal(mapper.layout.mouth.smileBiased.width, 0.1);
});

test('saved per-state magnification is restored as the slider baseline', () => {
  const mapper = Object.create(SpriteMapper.prototype);
  mapper.definition = {
    layout: {
      eyes: { x: 0.4, y: 0.3, width: 0.2, height: 0.1 },
      brows: { x: 0.4, y: 0.2, width: 0.2, height: 0.1 },
      mouth: { x: 0.4, y: 0.4, width: 0.2, height: 0.1 }
    },
    tuning: {
      layout: {
        mouth: {
          scales: { rounded: 1.5 },
          states: { rounded: { x: 0.35, y: 0.375, width: 0.3, height: 0.15 } }
        }
      }
    }
  };

  mapper.initializeLayouts();
  assert.equal(mapper.layerScaleByState.mouth.rounded, 1.5);
  assert.ok(Math.abs(mapper.layoutScaleBase.mouth.rounded.width - 0.2) < 1e-9);
  assert.equal(mapper.layerScaleByState.mouth.smileBiased, 1);
});
