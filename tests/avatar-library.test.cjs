'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { AvatarLibrary } = require('../main/avatar-library');
const {
  AVATAR_STATES,
  DEFAULT_LAYOUT,
  SHEET_SIZE,
  createGeneratedManifest
} = require('../shared/avatar-schema');

function mockSprites() {
  return Object.fromEntries(Object.entries(AVATAR_STATES).map(([kind, states]) => {
    const rowHeight = Math.floor(SHEET_SIZE.height / states.length);
    return [kind, Object.fromEntries(states.map((state, index) => [
      state,
      {
        x: 100,
        y: (index * rowHeight) + 20,
        width: 600,
        height: Math.max(1, rowHeight - 40)
      }
    ]))];
  }));
}

test('generated avatar install, activation, and asset routing stay inside the library', async t => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-animator-library-'));
  t.after(() => fs.rm(userData, { recursive: true, force: true }));

  const library = new AvatarLibrary(userData);
  const id = 'avatar-library-test';
  const staging = library.stagingDirectory(id);
  await fs.mkdir(path.join(staging, 'assets'), { recursive: true });
  await fs.writeFile(path.join(staging, 'avatar.json'), JSON.stringify(createGeneratedManifest({
    id,
    name: 'Library test',
    createdAt: '2026-08-09T12:00:00.000Z',
    revision: 'test',
    sprites: mockSprites()
  })));
  await fs.writeFile(path.join(staging, 'metadata.json'), JSON.stringify({
    name: 'Library test',
    createdAt: '2026-08-09T12:00:00.000Z',
    model: 'gpt-image-2'
  }));

  const installed = await library.install(id);
  assert.equal(installed.baseUrl, `chat-avatar://${id}/`);
  assert.equal(installed.previewUrl, `chat-avatar://${id}/preview.jpg`);
  assert.equal((await library.list()).length, 1);

  const adjustedSprites = mockSprites();
  adjustedSprites.eyes.neutralOpen.x = 111;
  const adjustedLayout = JSON.parse(JSON.stringify(DEFAULT_LAYOUT));
  adjustedLayout.eyes.x = 0.4;
  adjustedLayout.eyes.width = 0.18;
  const stateLayouts = Object.fromEntries(Object.entries(AVATAR_STATES).map(([kind, states]) => [
    kind,
    Object.fromEntries(states.map(state => [state, { ...DEFAULT_LAYOUT[kind] }]))
  ]));
  stateLayouts.mouth.rounded = { x: 0.41, y: 0.39, width: 0.18, height: 0.16 };
  const stateScales = Object.fromEntries(Object.entries(AVATAR_STATES).map(([kind, states]) => [
    kind,
    Object.fromEntries(states.map(state => [state, 1]))
  ]));
  stateScales.mouth.rounded = 1.35;
  const mapped = await library.updateMapping(id, adjustedSprites, adjustedLayout, stateLayouts, stateScales);
  assert.equal(mapped.manifest.avatar.published.definition.assetPack.eyes.sprites.neutralOpen.x, 111);
  assert.equal(mapped.manifest.avatar.published.definition.layout.eyes.x, 0.4);
  assert.equal(mapped.manifest.avatar.published.definition.layout.eyes.width, 0.18);
  assert.deepEqual(
    mapped.manifest.avatar.published.definition.tuning.layout.mouth.states.rounded,
    stateLayouts.mouth.rounded
  );
  assert.deepEqual(
    mapped.manifest.avatar.published.definition.tuning.layout.mouth.states.smileBiased,
    stateLayouts.mouth.smileBiased
  );
  assert.equal(mapped.manifest.avatar.published.definition.tuning.layout.mouth.scales.rounded, 1.35);
  assert.equal(mapped.mappingStatus, 'approved');
  await assert.rejects(
    () => library.updateMapping(id, { ...adjustedSprites, mouth: {} }),
    /invalid mouth\.neutralClosed crop/
  );

  const active = await library.activate(id);
  assert.equal(active.id, id);
  assert.equal((await library.active()).id, id);
  assert.equal(library.assetPath(id, 'assets/base.jpg'), path.join(library.directory(id), 'assets', 'base.jpg'));
  assert.throws(() => library.assetPath(id, '../active-avatar.json'), /Unknown avatar asset/);
  assert.throws(() => library.assetPath(id, 'assets/unlisted.png'), /Unknown avatar asset/);

  await library.activate('bundled');
  assert.equal(await library.active(), null);
});
