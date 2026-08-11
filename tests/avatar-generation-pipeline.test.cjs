const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AVATAR_STATES, SHEET_SIZE } = require('../shared/avatar-schema');
const { AvatarLibrary } = require('../main/avatar-library');
const { AvatarGenerationService } = require('../main/avatar-generation-service');

const fakeSprites = kind => Object.fromEntries(AVATAR_STATES[kind].map((state, index) => [state, {
  x: 20,
  y: 20 + (index * 120),
  width: 180,
  height: 80
}]));

test('generation retries only a rejected asset and installs only generated outputs', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-animator-generation-'));
  const referencePath = path.join(directory, 'private-reference.jpg');
  await fs.writeFile(referencePath, 'temporary reference bytes');
  const library = new AvatarLibrary(directory);
  const calls = [];
  const progress = [];
  const processingAttempts = { eyes: 0, brows: 0, mouth: 0 };
  const fakeClient = {
    models: { retrieve: async id => ({ id }) },
    images: {
      edit: async params => {
        calls.push(params);
        return {
          data: [{ b64_json: Buffer.from('new generated image').toString('base64') }],
          usage: { total_tokens: 100 }
        };
      }
    }
  };
  const imageProcessor = {
    normalizeReference: async () => ({
      buffer: Buffer.from('normalized temporary influence'),
      width: 800,
      height: 800,
      previewDataUrl: 'data:image/jpeg;base64,cHJldmlldw=='
    }),
    writeBasePortrait: async (_input, destination) => fs.writeFile(destination, 'generated base'),
    processSpriteSheet: async (_input, destination, kind) => {
      processingAttempts[kind] += 1;
      if (kind === 'brows' && processingAttempts[kind] === 1) {
        throw new Error('The neutral sprite contains unexpected borders or labels.');
      }
      await fs.writeFile(destination, `generated ${kind}`);
      return { ...SHEET_SIZE, sprites: fakeSprites(kind) };
    },
    createCompositePreview: async ({ destination }) => fs.writeFile(destination, 'generated preview')
  };
  const service = new AvatarGenerationService({
    credentialStore: { get: async () => 'sk-test-abcdefghijklmnopqrstuvwxyz' },
    library,
    clientFactory: () => fakeClient,
    imageProcessor,
    onProgress: value => progress.push(value)
  });

  try {
    const selected = await service.selectReference(referencePath);
    assert.equal(selected.name, 'private-reference.jpg');
    const descriptor = await service.generate({ name: 'Generated Test', quality: 'medium' });
    assert.equal(calls.length, 5);
    assert.equal(calls[0].size, '2560x1440');
    assert.ok(calls.slice(1).every(call => call.size === '1440x2560'));
    assert.ok(calls.every(call => call.background === 'opaque' && call.input_fidelity === undefined));
    const browCalls = calls.filter(call => /brows layer/i.test(call.prompt));
    assert.equal(browCalls.length, 2);
    assert.match(browCalls[1].prompt, /CORRECTION ATTEMPT 2 OF 2/);
    assert.deepEqual(processingAttempts, { eyes: 1, brows: 2, mouth: 1 });
    assert.equal(descriptor.name, 'Generated Test');
    assert.equal(descriptor.mappingStatus, 'needs-review');
    assert.equal(service.reference, null);
    assert.equal(progress.at(-1).stage, 'complete');
    assert.ok(progress.some(item => item.group === 'brows' && item.status === 'retrying'));

    const avatarDirectory = library.directory(descriptor.id);
    const files = await fs.readdir(avatarDirectory, { recursive: true });
    assert.deepEqual(files.sort(), [
      'assets',
      path.join('assets', 'base.jpg'),
      path.join('assets', 'brows.png'),
      path.join('assets', 'eyes.png'),
      path.join('assets', 'mouth.png'),
      'avatar.json',
      'metadata.json',
      'preview.jpg'
    ].sort());
    assert.ok(!files.some(file => /reference/i.test(file)));
    const metadata = JSON.parse(await fs.readFile(path.join(avatarDirectory, 'metadata.json'), 'utf8'));
    assert.equal(metadata.referencePersisted, false);
    assert.equal(metadata.model, 'gpt-image-2');
    assert.equal(metadata.retryLimit, 1);
    assert.equal(metadata.mappingStatus, 'needs-review');
    assert.deepEqual(metadata.attempts, { base: 1, eyes: 1, brows: 2, mouth: 1 });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
