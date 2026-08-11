const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { CredentialStore, normalizeApiKey } = require('../main/credential-store');

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from(`protected:${value}`, 'utf8'),
  decryptString: value => value.toString('utf8').replace(/^protected:/, '')
};

test('CredentialStore encrypts remembered keys and never returns them in status', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-animator-key-'));
  const filePath = path.join(directory, 'key.enc');
  try {
    const store = new CredentialStore({ filePath, safeStorage: fakeSafeStorage, environment: {} });
    const status = await store.save('sk-test-abcdefghijklmnopqrstuvwxyz', { remember: true });
    assert.deepEqual(status, { configured: true, remembered: true, source: 'secure-storage' });
    assert.doesNotMatch(await fs.readFile(filePath, 'utf8'), /sk-test/);

    const reloaded = new CredentialStore({ filePath, safeStorage: fakeSafeStorage, environment: {} });
    assert.equal(await reloaded.get(), 'sk-test-abcdefghijklmnopqrstuvwxyz');
    assert.deepEqual(await reloaded.remove(), { configured: false, remembered: false, source: null });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('CredentialStore falls back to session-only storage when encryption is unavailable', async () => {
  const store = new CredentialStore({
    filePath: path.join(os.tmpdir(), 'not-written-chat-animator-key'),
    safeStorage: { isEncryptionAvailable: () => false },
    environment: {}
  });
  assert.deepEqual(
    await store.save('sk-test-abcdefghijklmnopqrstuvwxyz', { remember: true }),
    { configured: true, remembered: false, source: 'session' }
  );
  assert.equal(await store.get(), 'sk-test-abcdefghijklmnopqrstuvwxyz');
});

test('normalizeApiKey rejects whitespace and implausible values', () => {
  assert.throws(() => normalizeApiKey('short'), /does not look valid/);
  assert.throws(() => normalizeApiKey('sk-test-abc defghijklmnopqrstuvwxyz'), /does not look valid/);
});
