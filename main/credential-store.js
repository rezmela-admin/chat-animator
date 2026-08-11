'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const MAXIMUM_KEY_BYTES = 1024;

function normalizeApiKey(input) {
  if (typeof input !== 'string') throw new Error('Enter an OpenAI API key.');
  const key = input.trim();
  if (key.length < 20 || key.length > 512 || /\s/.test(key)) {
    throw new Error('The OpenAI API key does not look valid.');
  }
  return key;
}

class CredentialStore {
  constructor({ filePath, safeStorage, environment = process.env }) {
    this.filePath = filePath;
    this.safeStorage = safeStorage;
    this.environment = environment;
    this.sessionKey = null;
  }

  environmentKey() {
    const value = this.environment.OPENAI_API_KEY;
    if (typeof value !== 'string' || !value.trim()) return null;
    try { return normalizeApiKey(value); } catch { return null; }
  }

  encryptionAvailable() {
    try { return Boolean(this.safeStorage?.isEncryptionAvailable?.()); }
    catch { return false; }
  }

  async status() {
    if (this.environmentKey()) return { configured: true, remembered: true, source: 'environment' };
    if (this.sessionKey) return { configured: true, remembered: false, source: 'session' };
    try {
      const stat = await fs.stat(this.filePath);
      return { configured: stat.size > 0, remembered: stat.size > 0, source: 'secure-storage' };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { configured: false, remembered: false, source: null };
    }
  }

  async save(input, { remember = true } = {}) {
    const key = normalizeApiKey(input);
    this.sessionKey = key;
    if (!remember) return this.status();
    if (!this.encryptionAvailable()) {
      return { configured: true, remembered: false, source: 'session' };
    }
    const encrypted = this.safeStorage.encryptString(key);
    const payload = Buffer.from(encrypted).toString('base64');
    const temporaryPath = `${this.filePath}.${process.pid}.tmp`;
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(temporaryPath, payload, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temporaryPath, this.filePath);
    this.sessionKey = null;
    return this.status();
  }

  async get() {
    const environmentKey = this.environmentKey();
    if (environmentKey) return environmentKey;
    if (this.sessionKey) return this.sessionKey;
    let encoded;
    try {
      encoded = await fs.readFile(this.filePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Add an OpenAI API key in Settings first.');
      throw error;
    }
    if (Buffer.byteLength(encoded, 'utf8') > MAXIMUM_KEY_BYTES || !this.encryptionAvailable()) {
      throw new Error('The saved OpenAI API key cannot be read securely. Remove it and save it again.');
    }
    try {
      const key = this.safeStorage.decryptString(Buffer.from(encoded, 'base64'));
      return normalizeApiKey(key);
    } catch {
      throw new Error('The saved OpenAI API key cannot be decrypted. Remove it and save it again.');
    }
  }

  async remove() {
    this.sessionKey = null;
    try { await fs.rm(this.filePath, { force: true }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return this.status();
  }
}

module.exports = { CredentialStore, normalizeApiKey };
