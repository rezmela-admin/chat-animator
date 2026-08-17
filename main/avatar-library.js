'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {
  AVATAR_STATES,
  validateAvatarManifest,
  avatarDefinition
} = require('../shared/avatar-schema');

const AVATAR_ID_PATTERN = /^[a-z0-9][a-z0-9-]{2,79}$/;
const ALLOWED_ASSETS = new Set([
  'assets/base.jpg',
  'assets/eyes.png',
  'assets/brows.png',
  'assets/mouth.png',
  'assets/eyes-source.png',
  'assets/brows-source.png',
  'assets/mouth-source.png',
  'preview.jpg'
]);

function assertAvatarId(id) {
  if (typeof id !== 'string' || !AVATAR_ID_PATTERN.test(id)) throw new Error('Invalid avatar ID.');
  return id;
}

async function writeJsonAtomic(filePath, value) {
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600
  });
  await fs.rename(temporaryPath, filePath);
}

class AvatarLibrary {
  constructor(applicationDataPath) {
    this.root = path.join(applicationDataPath, 'avatars');
    this.activePath = path.join(applicationDataPath, 'active-avatar.json');
  }

  async ensure() {
    await fs.mkdir(this.root, { recursive: true });
  }

  directory(id) {
    return path.join(this.root, assertAvatarId(id));
  }

  stagingDirectory(id) {
    return path.join(this.root, `.staging-${assertAvatarId(id)}`);
  }

  async readManifest(id) {
    const manifest = JSON.parse(await fs.readFile(path.join(this.directory(id), 'avatar.json'), 'utf8'));
    return validateAvatarManifest(manifest);
  }

  async readMetadata(id) {
    try { return JSON.parse(await fs.readFile(path.join(this.directory(id), 'metadata.json'), 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return {};
    }
  }

  descriptorFrom(id, manifest, metadata = {}) {
    const definition = avatarDefinition(manifest);
    return {
      id,
      name: definition.name || metadata.name || 'Generated avatar',
      createdAt: metadata.createdAt || manifest.exportedAt || null,
      model: metadata.model || null,
      mappingStatus: metadata.mappingStatus || 'ready',
      mappingWarnings: Array.isArray(metadata.mappingWarnings) ? metadata.mappingWarnings : [],
      manifest,
      baseUrl: `chat-avatar://${id}/`,
      previewUrl: `chat-avatar://${id}/preview.jpg`
    };
  }

  async get(id) {
    assertAvatarId(id);
    const [manifest, metadata] = await Promise.all([this.readManifest(id), this.readMetadata(id)]);
    return this.descriptorFrom(id, manifest, metadata);
  }

  async list() {
    await this.ensure();
    const entries = await fs.readdir(this.root, { withFileTypes: true });
    const avatars = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !AVATAR_ID_PATTERN.test(entry.name)) continue;
      try { avatars.push(await this.get(entry.name)); }
      catch (error) { console.warn(`Ignoring invalid generated avatar ${entry.name}:`, error.message); }
    }
    return avatars.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async install(id) {
    const staging = this.stagingDirectory(id);
    const finalDirectory = this.directory(id);
    await this.ensure();
    try { await fs.access(finalDirectory); throw new Error('An avatar with this ID already exists.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await fs.rename(staging, finalDirectory);
    return this.get(id);
  }

  async activate(id) {
    if (id === 'bundled') {
      await fs.rm(this.activePath, { force: true });
      return null;
    }
    const descriptor = await this.get(id);
    const temporaryPath = `${this.activePath}.${process.pid}.tmp`;
    await fs.mkdir(path.dirname(this.activePath), { recursive: true });
    await fs.writeFile(temporaryPath, `${JSON.stringify({ id }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temporaryPath, this.activePath);
    return descriptor;
  }

  async updateMapping(id, sprites, layout, stateLayouts, stateScales) {
    assertAvatarId(id);
    if (!sprites || typeof sprites !== 'object') throw new Error('Sprite mapping is missing.');
    const manifest = await this.readManifest(id);
    const definition = avatarDefinition(manifest);
    for (const [kind, states] of Object.entries(AVATAR_STATES)) {
      if (!sprites[kind] || typeof sprites[kind] !== 'object') {
        throw new Error(`Sprite mapping is missing ${kind}.`);
      }
      definition.assetPack[kind].sprites = Object.fromEntries(states.map(state => {
        const crop = sprites[kind][state];
        return [state, {
          x: crop?.x,
          y: crop?.y,
          width: crop?.width,
          height: crop?.height
        }];
      }));
    }
    const requestedLayout = layout === undefined ? definition.layout : layout;
    definition.layout = Object.fromEntries(Object.keys(AVATAR_STATES).map(kind => {
      const layer = requestedLayout?.[kind];
      return [kind, {
        x: layer?.x,
        y: layer?.y,
        width: layer?.width,
        height: layer?.height
      }];
    }));
    if (stateLayouts !== undefined) {
      definition.tuning ||= {};
      definition.tuning.layout = Object.fromEntries(Object.entries(AVATAR_STATES).map(([kind, states]) => {
        if (!stateLayouts?.[kind] || typeof stateLayouts[kind] !== 'object') {
          throw new Error(`State layout mapping is missing ${kind}.`);
        }
        return [kind, {
          default: { ...definition.layout[kind] },
          scales: Object.fromEntries(states.map(state => [
            state,
            Number(stateScales?.[kind]?.[state] ?? definition.tuning?.layout?.[kind]?.scales?.[state] ?? 1)
          ])),
          states: Object.fromEntries(states.map(state => {
            const layer = stateLayouts[kind][state];
            return [state, {
              x: layer?.x,
              y: layer?.y,
              width: layer?.width,
              height: layer?.height
            }];
          }))
        }];
      }));
    }
    manifest.localAssetRevision = `mapping-${Date.now().toString(36)}`;
    validateAvatarManifest(manifest);
    await writeJsonAtomic(path.join(this.directory(id), 'avatar.json'), manifest);
    const metadata = await this.readMetadata(id);
    await writeJsonAtomic(path.join(this.directory(id), 'metadata.json'), {
      ...metadata,
      mappingStatus: 'approved',
      mappingWarnings: [],
      mappingUpdatedAt: new Date().toISOString()
    });
    return this.get(id);
  }

  async active() {
    try {
      const state = JSON.parse(await fs.readFile(this.activePath, 'utf8'));
      return await this.get(state.id);
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Ignoring invalid active avatar selection:', error.message);
      return null;
    }
  }

  assetPath(id, relativePath) {
    assertAvatarId(id);
    const normalized = String(relativePath || '').replace(/^\/+/, '').replace(/\\/g, '/');
    if (!ALLOWED_ASSETS.has(normalized)) throw new Error('Unknown avatar asset.');
    const root = this.directory(id);
    const target = path.resolve(root, normalized);
    const relative = path.relative(root, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('Unsafe avatar asset path.');
    }
    return target;
  }
}

module.exports = { ALLOWED_ASSETS, AvatarLibrary, assertAvatarId };
