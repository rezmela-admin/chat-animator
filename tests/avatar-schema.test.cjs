const test = require('node:test');
const assert = require('node:assert/strict');
const {
  AVATAR_STATES,
  createGeneratedManifest,
  validateAvatarManifest
} = require('../shared/avatar-schema');

const sprites = Object.fromEntries(Object.entries(AVATAR_STATES).map(([kind, states]) => [
  kind,
  Object.fromEntries(states.map((state, index) => [state, {
    x: 20,
    y: 20 + (index * 100),
    width: 120,
    height: 60
  }]))
]));

test('createGeneratedManifest creates the complete renderer state contract', () => {
  const manifest = createGeneratedManifest({
    id: 'avatar-test123',
    name: 'Test avatar',
    createdAt: '2026-08-09T00:00:00.000Z',
    revision: 'revision123',
    sprites
  });
  const definition = manifest.avatar.published.definition;
  assert.equal(definition.id, 'avatar-test123');
  assert.equal(definition.name, 'Test avatar');
  for (const [kind, states] of Object.entries(AVATAR_STATES)) {
    assert.deepEqual(Object.keys(definition.assetPack[kind].sprites), [...states]);
  }
  assert.equal(validateAvatarManifest(manifest), manifest);
});

test('validateAvatarManifest rejects unsafe generated asset paths', () => {
  const manifest = createGeneratedManifest({
    id: 'avatar-test456',
    name: 'Unsafe avatar',
    revision: 'revision456',
    sprites
  });
  manifest.avatar.published.definition.assetPack.eyes.src = '../secret.png';
  assert.throws(() => validateAvatarManifest(manifest), /unsafe asset path/);
});
