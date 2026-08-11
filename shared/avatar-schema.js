'use strict';

const AVATAR_SCHEMA_VERSION = 1;
const BASE_SIZE = Object.freeze({ width: 2752, height: 1536 });
const SHEET_SIZE = Object.freeze({ width: 1536, height: 2752 });

const AVATAR_STATES = Object.freeze({
  eyes: Object.freeze([
    'neutralOpen',
    'softHalfBlink',
    'fullyClosedBlink',
    'slightlyNarrowed',
    'slightlyWidened'
  ]),
  brows: Object.freeze([
    'neutral',
    'slightLift',
    'strongLift',
    'slightInwardTension',
    'asymmetricalLeftLift',
    'asymmetricalRightLift'
  ]),
  mouth: Object.freeze([
    'neutralClosed',
    'slightOpen',
    'mediumSpeakingOpen',
    'wideEmphasisOpen',
    'rounded',
    'smileBiased',
    'narrowTense'
  ])
});

const DEFAULT_LAYOUT = Object.freeze({
  eyes: Object.freeze({ x: 0.425, y: 0.29, width: 0.15, height: 0.082 }),
  brows: Object.freeze({ x: 0.397, y: 0.245, width: 0.206, height: 0.066 }),
  mouth: Object.freeze({ x: 0.442, y: 0.43, width: 0.116, height: 0.105 })
});

const safeId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{2,79}$/.test(value);
const positiveInteger = value => Number.isInteger(value) && value > 0;

function assertRelativeAssetPath(value) {
  if (typeof value !== 'string' || !value.startsWith('assets/') || value.includes('\\')
    || value.includes('..') || value.startsWith('/') || value.length > 160) {
    throw new Error('Avatar manifest contains an unsafe asset path.');
  }
  return value;
}

function assertCrop(crop, width, height, label) {
  if (!crop || ![crop.x, crop.y, crop.width, crop.height].every(Number.isInteger)
    || crop.x < 0 || crop.y < 0 || crop.width <= 0 || crop.height <= 0
    || crop.x + crop.width > width || crop.y + crop.height > height) {
    throw new Error(`Avatar manifest has an invalid ${label} crop.`);
  }
}

function assertLayout(layout, label) {
  if (!layout || ![layout.x, layout.y, layout.width, layout.height].every(Number.isFinite)
    || layout.x < 0 || layout.y < 0 || layout.width <= 0 || layout.height <= 0
    || layout.x + layout.width > 1 || layout.y + layout.height > 1) {
    throw new Error(`Avatar manifest has an invalid ${label} layout.`);
  }
}

function avatarDefinition(manifest) {
  return manifest?.avatar?.published?.definition
    || manifest?.avatar?.published
    || manifest?.avatar;
}

function validateAvatarManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') throw new Error('Avatar manifest is missing.');
  const definition = avatarDefinition(manifest);
  if (!definition || !safeId(definition.id)) throw new Error('Avatar manifest has an invalid avatar ID.');
  const assets = definition.assetPack || manifest.avatar?.assetPack;
  if (!assets || typeof assets !== 'object') throw new Error('Avatar manifest is missing its asset pack.');

  const base = assets.basePortrait;
  assertRelativeAssetPath(base?.src);
  if (!positiveInteger(base?.width) || !positiveInteger(base?.height)) {
    throw new Error('Avatar manifest has invalid base dimensions.');
  }

  for (const [kind, states] of Object.entries(AVATAR_STATES)) {
    const asset = assets[kind];
    assertRelativeAssetPath(asset?.src);
    if (!positiveInteger(asset?.width) || !positiveInteger(asset?.height)) {
      throw new Error(`Avatar manifest has invalid ${kind} sheet dimensions.`);
    }
    const baseLayout = definition.layout?.[kind] || manifest.avatar?.layout?.[kind];
    assertLayout(baseLayout, kind);
    const tunedLayout = definition.tuning?.layout?.[kind];
    if (tunedLayout?.default !== undefined) assertLayout(tunedLayout.default, `${kind}.default`);
    if (tunedLayout?.states !== undefined && (!tunedLayout.states || typeof tunedLayout.states !== 'object')) {
      throw new Error(`Avatar manifest has invalid ${kind} state layouts.`);
    }
    if (tunedLayout?.scales !== undefined && (!tunedLayout.scales || typeof tunedLayout.scales !== 'object')) {
      throw new Error(`Avatar manifest has invalid ${kind} state scales.`);
    }
    for (const state of states) {
      assertCrop(asset.sprites?.[state], asset.width, asset.height, `${kind}.${state}`);
      if (tunedLayout?.states?.[state] !== undefined) {
        assertLayout(tunedLayout.states[state], `${kind}.${state}`);
      }
      const scale = tunedLayout?.scales?.[state];
      if (scale !== undefined && (!Number.isFinite(scale) || scale < 0.4 || scale > 2.5)) {
        throw new Error(`Avatar manifest has an invalid ${kind}.${state} scale.`);
      }
    }
  }
  return manifest;
}

function createGeneratedManifest({ id, name, createdAt, revision, sprites }) {
  if (!safeId(id)) throw new Error('Cannot create an avatar with an invalid ID.');
  const displayName = typeof name === 'string' && name.trim()
    ? name.trim().slice(0, 80)
    : 'Generated avatar';
  const timestamp = createdAt || new Date().toISOString();
  const assetPack = {
    id: `${id}-assets`,
    basePortrait: { src: 'assets/base.jpg', ...BASE_SIZE },
    layerStyles: {
      eyes: { blendMode: 'normal' },
      brows: { blendMode: 'normal' },
      mouth: { blendMode: 'normal' }
    }
  };
  for (const kind of Object.keys(AVATAR_STATES)) {
    assetPack[kind] = {
      src: `assets/${kind}.png`,
      ...SHEET_SIZE,
      sprites: sprites[kind]
    };
  }

  const manifest = {
    schemaVersion: AVATAR_SCHEMA_VERSION,
    exportedAt: timestamp,
    localAssetRevision: revision,
    avatar: {
      published: {
        definition: {
          id,
          name: displayName,
          description: 'Generated locally from temporary reference inputs using OpenAI image generation.',
          assetPack,
          layout: DEFAULT_LAYOUT,
          tuning: { opacity: { eyes: 1, brows: 1, mouth: 1 } }
        }
      },
      revision: 1,
      description: 'Generated Chat Animator avatar'
    }
  };
  return validateAvatarManifest(manifest);
}

module.exports = {
  AVATAR_SCHEMA_VERSION,
  AVATAR_STATES,
  BASE_SIZE,
  SHEET_SIZE,
  DEFAULT_LAYOUT,
  avatarDefinition,
  createGeneratedManifest,
  validateAvatarManifest
};
