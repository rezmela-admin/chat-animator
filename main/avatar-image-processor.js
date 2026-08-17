'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const {
  AVATAR_STATES,
  BASE_SIZE,
  SHEET_SIZE,
  DEFAULT_LAYOUT,
  avatarDefinition
} = require('../shared/avatar-schema');

const MAXIMUM_REFERENCE_BYTES = 30 * 1024 * 1024;
const MAXIMUM_ERASE_STROKES_PER_GROUP = 120;
const MAXIMUM_ERASE_POINTS_PER_STROKE = 600;
const MAXIMUM_ERASE_PAINT_BUDGET = 60_000_000;
const MINIMUM_ERASE_RADIUS = 2;
const MAXIMUM_ERASE_RADIUS = 320;
const GREEN_SPILL_TOLERANCE = 10;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const colorDistance = (r, g, b, background) => Math.sqrt(
  ((r - background.r) ** 2) + ((g - background.g) ** 2) + ((b - background.b) ** 2)
);

async function normalizeReference(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (!buffer.length || buffer.length > MAXIMUM_REFERENCE_BYTES) {
    throw new Error('Choose a reference image smaller than 30 MB.');
  }
  let metadata;
  try { metadata = await sharp(buffer, { failOn: 'error' }).metadata(); }
  catch { throw new Error('The selected reference is not a readable image.'); }
  if (!['jpeg', 'png', 'webp'].includes(metadata.format)) {
    throw new Error('Choose a JPEG, PNG, or WebP reference image.');
  }
  if ((metadata.width || 0) < 256 || (metadata.height || 0) < 256) {
    throw new Error('Choose a reference image that is at least 256 × 256 pixels.');
  }
  const normalized = await sharp(buffer)
    .rotate()
    .resize({ width: 1536, height: 1536, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .png()
    .toBuffer();
  const preview = await sharp(normalized)
    .resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 86 })
    .toBuffer();
  const normalizedMetadata = await sharp(normalized).metadata();
  return {
    buffer: normalized,
    width: normalizedMetadata.width,
    height: normalizedMetadata.height,
    previewDataUrl: `data:image/jpeg;base64,${preview.toString('base64')}`
  };
}

async function writeBasePortrait(input, destination) {
  await sharp(input, { failOn: 'error' })
    .rotate()
    .resize(BASE_SIZE.width, BASE_SIZE.height, { fit: 'cover', position: 'centre' })
    .flatten({ background: '#111827' })
    .jpeg({ quality: 94, chromaSubsampling: '4:4:4' })
    .toFile(destination);
  return BASE_SIZE;
}

function edgeSamples(data, width, height, channels) {
  const samples = [];
  const step = Math.max(1, Math.floor(Math.min(width, height) / 220));
  const depth = Math.min(12, Math.floor(Math.min(width, height) / 8));
  const add = (x, y) => {
    const offset = ((y * width) + x) * channels;
    samples.push([data[offset], data[offset + 1], data[offset + 2]]);
  };
  for (let inset = 0; inset < depth; inset += Math.max(1, Math.floor(depth / 3))) {
    for (let x = 0; x < width; x += step) {
      add(x, inset);
      add(x, height - 1 - inset);
    }
    for (let y = 0; y < height; y += step) {
      add(inset, y);
      add(width - 1 - inset, y);
    }
  }
  return samples;
}

function estimateBackground(data, width, height, channels) {
  const samples = edgeSamples(data, width, height, channels);
  const buckets = new Map();
  for (const [r, g, b] of samples) {
    const key = `${r >> 4}:${g >> 4}:${b >> 4}`;
    const bucket = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0 };
    bucket.count += 1;
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    buckets.set(key, bucket);
  }
  const winner = [...buckets.values()].sort((a, b) => b.count - a.count)[0];
  if (!winner || winner.count < samples.length * 0.25) {
    throw new Error('The generated sprite sheet does not have a uniform chroma background.');
  }
  const background = {
    r: winner.r / winner.count,
    g: winner.g / winner.count,
    b: winner.b / winner.count
  };
  if (background.g < background.r + 35 || background.g < background.b + 35) {
    throw new Error('The generated sprite sheet did not use the requested green background.');
  }
  return background;
}

function chromaToRgba(data, width, height, channels) {
  const background = estimateBackground(data, width, height, channels);
  const pixelCount = width * height;
  const connected = new Uint8Array(pixelCount);
  const queue = new Int32Array(pixelCount);
  let head = 0;
  let tail = 0;
  const candidateThreshold = 210;
  const isCandidate = index => {
    const offset = index * channels;
    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];
    const distance = colorDistance(r, g, b, background);
    const greenDominant = g >= Math.max(r, b) + 12;
    return distance <= 108 || (greenDominant && distance <= candidateThreshold);
  };
  const enqueue = index => {
    if (connected[index] || !isCandidate(index)) return;
    connected[index] = 1;
    queue[tail++] = index;
  };
  for (let x = 0; x < width; x += 1) {
    enqueue(x);
    enqueue(((height - 1) * width) + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    enqueue(y * width);
    enqueue((y * width) + width - 1);
  }
  while (head < tail) {
    const index = queue[head++];
    const x = index % width;
    const y = Math.floor(index / width);
    if (x > 0) enqueue(index - 1);
    if (x + 1 < width) enqueue(index + 1);
    if (y > 0) enqueue(index - width);
    if (y + 1 < height) enqueue(index + width);
  }

  const rgba = Buffer.alloc(pixelCount * 4);
  let transparentPixels = 0;
  for (let index = 0; index < pixelCount; index += 1) {
    const sourceOffset = index * channels;
    const targetOffset = index * 4;
    const r = data[sourceOffset];
    const g = data[sourceOffset + 1];
    const b = data[sourceOffset + 2];
    const distance = colorDistance(r, g, b, background);
    const greenExcess = Math.max(0, g - Math.max(r, b));
    const chromaAlpha = 1 - clamp((greenExcess - 6) / 249, 0, 1);
    const distanceAlpha = clamp((distance - 4) / (candidateThreshold - 4), 0, 1);
    let alpha = connected[index]
      ? Math.round(Math.min(chromaAlpha, distanceAlpha) * 255)
      : 255;
    if (alpha < 8) alpha = 0;
    if (alpha === 0) {
      transparentPixels += 1;
      rgba[targetOffset] = 0;
      rgba[targetOffset + 1] = 0;
      rgba[targetOffset + 2] = 0;
      rgba[targetOffset + 3] = 0;
      continue;
    }
    const normalizedAlpha = alpha / 255;
    const recover = (channel, matte) => clamp(Math.round((channel - ((1 - normalizedAlpha) * matte)) / normalizedAlpha), 0, 255);
    const recoveredR = alpha < 255 ? recover(r, background.r) : r;
    let recoveredG = alpha < 255 ? recover(g, background.g) : g;
    const recoveredB = alpha < 255 ? recover(b, background.b) : b;
    if (alpha < 250 && greenExcess > GREEN_SPILL_TOLERANCE) {
      const naturalGreenLimit = Math.max(recoveredR, recoveredB)
        + 8
        + Math.round((alpha / 255) * 12);
      recoveredG = Math.min(recoveredG, naturalGreenLimit);
    }
    rgba[targetOffset] = recoveredR;
    rgba[targetOffset + 1] = recoveredG;
    rgba[targetOffset + 2] = recoveredB;
    rgba[targetOffset + 3] = alpha;
  }
  if (transparentPixels < pixelCount * 0.45) {
    throw new Error('The generated sprite sheet contains too much non-background content.');
  }
  return rgba;
}

function alphaBounds(rgba, width, startY, endY, startX = 0, endX = width) {
  let minX = endX;
  let minY = endY;
  let maxX = -1;
  let maxY = -1;
  let foreground = 0;
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const alpha = rgba[(((y * width) + x) * 4) + 3];
      if (alpha <= 18) continue;
      foreground += 1;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return { foreground, minX, minY, maxX, maxY };
}

function fallbackCrop(width, startY, endY) {
  const rowHeight = endY - startY;
  return {
    x: Math.round(width * 0.15),
    y: startY + Math.round(rowHeight * 0.15),
    width: Math.max(1, Math.round(width * 0.7)),
    height: Math.max(1, Math.round(rowHeight * 0.7))
  };
}

function paddedCrop(bounds, width, startY, endY) {
  const padding = 10;
  const minX = Math.max(0, bounds.minX - padding);
  const minY = Math.max(startY, bounds.minY - padding);
  const maxX = Math.min(width - 1, bounds.maxX + padding);
  const maxY = Math.min(endY - 1, bounds.maxY + padding);
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1
  };
}

function analyzeStateCrops(rgba, width, height, states, { allowManualMapping = false } = {}) {
  const crops = {};
  const warnings = [];
  for (let stateIndex = 0; stateIndex < states.length; stateIndex += 1) {
    const startY = Math.floor((stateIndex * height) / states.length);
    const endY = Math.floor(((stateIndex + 1) * height) / states.length);
    const state = states[stateIndex];
    let bounds = alphaBounds(rgba, width, startY, endY);
    const slotPixels = width * (endY - startY);
    if (bounds.foreground < slotPixels * 0.001 || bounds.maxX < bounds.minX || bounds.maxY < bounds.minY) {
      if (!allowManualMapping) throw new Error(`The generated sprite sheet is missing the ${state} state.`);
      warnings.push({
        state,
        code: 'missing-state',
        message: `${state} was not detected. Draw a crop around the best available replacement.`
      });
      crops[state] = fallbackCrop(width, startY, endY);
      continue;
    }
    const rawWidth = bounds.maxX - bounds.minX + 1;
    const rawHeight = bounds.maxY - bounds.minY + 1;
    if (rawWidth > width * 0.94 || rawHeight > (endY - startY) * 0.9) {
      if (!allowManualMapping) throw new Error(`The ${state} sprite contains unexpected borders or labels.`);
      warnings.push({
        state,
        code: 'extra-content',
        message: `${state} may include a border, label, or oversized artwork. Adjust its crop before using the avatar.`
      });
      const rowHeight = endY - startY;
      const innerStartX = Math.floor(width * 0.08);
      const innerEndX = Math.ceil(width * 0.92);
      const innerStartY = startY + Math.floor(rowHeight * 0.08);
      const innerEndY = endY - Math.floor(rowHeight * 0.08);
      const innerBounds = alphaBounds(rgba, width, innerStartY, innerEndY, innerStartX, innerEndX);
      bounds = innerBounds.foreground >= slotPixels * 0.001
        ? innerBounds
        : null;
    }
    crops[state] = bounds && bounds.maxX >= bounds.minX && bounds.maxY >= bounds.minY
      ? paddedCrop(bounds, width, startY, endY)
      : fallbackCrop(width, startY, endY);
  }
  return { crops, warnings };
}

function stateCrops(rgba, width, height, states) {
  return analyzeStateCrops(rgba, width, height, states).crops;
}

function validateEraseEdits(edits) {
  if (edits === undefined || edits === null) return {};
  if (!edits || typeof edits !== 'object' || Array.isArray(edits)) {
    throw new Error('Sprite cleanup data is invalid.');
  }
  const validated = {};
  let paintBudget = 0;
  for (const kind of Object.keys(AVATAR_STATES)) {
    const strokes = edits[kind] || [];
    if (!Array.isArray(strokes) || strokes.length > MAXIMUM_ERASE_STROKES_PER_GROUP) {
      throw new Error(`Too many ${kind} cleanup strokes.`);
    }
    validated[kind] = strokes.map(stroke => {
      const radius = Number(stroke?.radius);
      const softness = Number(stroke?.softness);
      if (!Number.isFinite(radius) || radius < MINIMUM_ERASE_RADIUS || radius > MAXIMUM_ERASE_RADIUS
        || !Number.isFinite(softness) || softness < 0.1 || softness > 1
        || !Array.isArray(stroke?.points) || stroke.points.length < 1
        || stroke.points.length > MAXIMUM_ERASE_POINTS_PER_STROKE) {
        throw new Error(`A ${kind} cleanup stroke is invalid.`);
      }
      const points = stroke.points.map(point => {
        const x = Number(point?.x);
        const y = Number(point?.y);
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0
          || x > SHEET_SIZE.width || y > SHEET_SIZE.height) {
          throw new Error(`A ${kind} cleanup point is outside the sprite sheet.`);
        }
        return { x, y };
      });
      const spacing = Math.max(1, radius * 0.24);
      let dabs = 1;
      for (let index = 1; index < points.length; index += 1) {
        dabs += Math.max(1, Math.ceil(Math.hypot(
          points[index].x - points[index - 1].x,
          points[index].y - points[index - 1].y
        ) / spacing));
      }
      paintBudget += dabs * radius * radius;
      if (paintBudget > MAXIMUM_ERASE_PAINT_BUDGET) {
        throw new Error('The sprite cleanup is too large to save at once. Undo a few strokes, save, then continue.');
      }
      return {
        radius,
        softness,
        points
      };
    });
  }
  return validated;
}

function eraseDab(mask, width, height, centerX, centerY, radius, softness) {
  const minimumX = Math.max(0, Math.floor(centerX - radius));
  const maximumX = Math.min(width - 1, Math.ceil(centerX + radius));
  const minimumY = Math.max(0, Math.floor(centerY - radius));
  const maximumY = Math.min(height - 1, Math.ceil(centerY + radius));
  const innerRadius = radius * (1 - softness);
  const featherWidth = Math.max(0.001, radius - innerRadius);
  for (let y = minimumY; y <= maximumY; y += 1) {
    for (let x = minimumX; x <= maximumX; x += 1) {
      const distance = Math.hypot((x + 0.5) - centerX, (y + 0.5) - centerY);
      if (distance >= radius) continue;
      let strength = 1;
      if (distance > innerRadius) {
        const progress = clamp((radius - distance) / featherWidth, 0, 1);
        // A steeper high-softness falloff makes the feather visibly fade instead of
        // looking like a mostly solid brush with a thin transparent rim.
        strength = progress ** (1 + (softness * 2));
      }
      const index = (y * width) + x;
      // Canvas destination-out compositing accumulates when soft dabs overlap.
      // Compose the same way here so the saved PNG matches the live editor.
      mask[index] = Math.round(255 * (1 - ((1 - (mask[index] / 255)) * (1 - strength))));
    }
  }
}

function paintEraseStroke(mask, width, height, stroke) {
  const spacing = Math.max(1, stroke.radius * 0.24);
  let previous = null;
  for (const point of stroke.points) {
    const current = {
      x: clamp(point.x, 0, width),
      y: clamp(point.y, 0, height)
    };
    if (!previous) {
      eraseDab(mask, width, height, current.x, current.y, stroke.radius, stroke.softness);
    } else {
      const distance = Math.hypot(current.x - previous.x, current.y - previous.y);
      const steps = Math.max(1, Math.ceil(distance / spacing));
      for (let step = 1; step <= steps; step += 1) {
        const progress = step / steps;
        eraseDab(
          mask,
          width,
          height,
          previous.x + ((current.x - previous.x) * progress),
          previous.y + ((current.y - previous.y) * progress),
          stroke.radius,
          stroke.softness
        );
      }
    }
    previous = current;
  }
}

async function applyEraseStrokes({ directory, edits }) {
  const validated = validateEraseEdits(edits);
  const staged = [];
  try {
    for (const kind of Object.keys(AVATAR_STATES)) {
      const strokes = validated[kind];
      if (!strokes?.length) continue;
      const filePath = path.join(directory, 'assets', `${kind}.png`);
      const { data, info } = await sharp(filePath, { failOn: 'error' })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      if (info.width !== SHEET_SIZE.width || info.height !== SHEET_SIZE.height || info.channels !== 4) {
        throw new Error(`The ${kind} sprite sheet dimensions changed unexpectedly.`);
      }
      const mask = new Uint8Array(info.width * info.height);
      for (const stroke of strokes) paintEraseStroke(mask, info.width, info.height, stroke);
      for (let index = 0; index < mask.length; index += 1) {
        if (!mask[index]) continue;
        const alphaOffset = (index * 4) + 3;
        data[alphaOffset] = Math.round(data[alphaOffset] * (1 - (mask[index] / 255)));
      }
      const temporaryPath = `${filePath}.${process.pid}.cleanup.tmp`;
      await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
        .png({ compressionLevel: 9, adaptiveFiltering: true })
        .toFile(temporaryPath);
      staged.push({ filePath, temporaryPath });
    }
    for (const file of staged) await fs.rename(file.temporaryPath, file.filePath);
  } catch (error) {
    await Promise.all(staged.map(file => fs.rm(file.temporaryPath, { force: true })));
    throw error;
  }
}

async function applyCleanupStrokes({ directory, edits }) {
  const validated = validateCleanupEdits(edits);
  const staged = [];
  try {
    for (const kind of Object.keys(AVATAR_STATES)) {
      const strokes = validated[kind];
      if (!strokes?.length) continue;
      const filePath = path.join(directory, 'assets', `${kind}.png`);
      const sourcePath = path.join(directory, 'assets', `${kind}-source.png`);
      try { await fs.access(sourcePath); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await fs.copyFile(filePath, sourcePath);
      }
      const [{ data, info }, { data: source }] = await Promise.all([
        sharp(filePath, { failOn: 'error' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
        sharp(sourcePath, { failOn: 'error' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
      ]);
      if (info.width !== SHEET_SIZE.width || info.height !== SHEET_SIZE.height || info.channels !== 4
        || source.length !== data.length) throw new Error(`The ${kind} sprite sheet dimensions changed unexpectedly.`);
      for (const stroke of strokes) {
        const mask = new Uint8Array(info.width * info.height);
        paintEraseStroke(mask, info.width, info.height, stroke);
        for (let index = 0; index < mask.length; index += 1) {
          const strength = mask[index] / 255;
          if (!strength) continue;
          const offset = index * 4;
          if (stroke.mode !== 'reveal') {
            data[offset + 3] = Math.round(data[offset + 3] * (1 - strength));
            continue;
          }
          const sourceAlpha = (source[offset + 3] / 255) * strength;
          const destinationAlpha = data[offset + 3] / 255;
          const alpha = sourceAlpha + (destinationAlpha * (1 - sourceAlpha));
          if (!alpha) continue;
          for (let channel = 0; channel < 3; channel += 1) {
            data[offset + channel] = Math.round(((source[offset + channel] * sourceAlpha)
              + (data[offset + channel] * destinationAlpha * (1 - sourceAlpha))) / alpha);
          }
          data[offset + 3] = Math.round(alpha * 255);
        }
      }
      const temporaryPath = `${filePath}.${process.pid}.cleanup.tmp`;
      await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
        .png({ compressionLevel: 9, adaptiveFiltering: true })
        .toFile(temporaryPath);
      staged.push({ filePath, temporaryPath });
    }
    for (const file of staged) await fs.rename(file.temporaryPath, file.filePath);
  } catch (error) {
    await Promise.all(staged.map(file => fs.rm(file.temporaryPath, { force: true })));
    throw error;
  }
}

function validateCleanupEdits(edits) {
  if (edits === undefined || edits === null) return {};
  if (!edits || typeof edits !== 'object' || Array.isArray(edits)) throw new Error('Sprite cleanup data is invalid.');
  const validated = {};
  for (const kind of Object.keys(AVATAR_STATES)) {
    const strokes = edits[kind] || [];
    if (!Array.isArray(strokes)) throw new Error(`The ${kind} cleanup strokes are invalid.`);
    const normalized = validateEraseEdits({ [kind]: strokes })[kind];
    validated[kind] = normalized.map((stroke, index) => ({
      ...stroke,
      mode: strokes[index]?.mode === 'reveal' ? 'reveal' : 'erase'
    }));
  }
  return validated;
}

async function processSpriteSheet(input, destination, kind, { allowManualMapping = false } = {}) {
  const states = AVATAR_STATES[kind];
  if (!states) throw new Error(`Unknown avatar feature group: ${kind}`);
  const { data, info } = await sharp(input, { failOn: 'error' })
    .rotate()
    .resize(SHEET_SIZE.width, SHEET_SIZE.height, { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const rgba = chromaToRgba(data, info.width, info.height, info.channels);
  const analysis = analyzeStateCrops(
    rgba,
    info.width,
    info.height,
    states,
    { allowManualMapping }
  );
  await sharp(rgba, { raw: { width: info.width, height: info.height, channels: 4 } })
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toFile(destination);
  return {
    width: info.width,
    height: info.height,
    sprites: analysis.crops,
    warnings: analysis.warnings
  };
}

async function createCompositePreview({ directory, manifest, destination }) {
  const definition = avatarDefinition(manifest);
  const assets = definition.assetPack;
  const neutralStates = { eyes: 'neutralOpen', brows: 'neutral', mouth: 'neutralClosed' };
  const overlays = [];
  for (const [kind, state] of Object.entries(neutralStates)) {
    const asset = assets[kind];
    const crop = asset.sprites[state];
    const tunedLayout = definition.tuning?.layout?.[kind];
    const layout = tunedLayout?.states?.[state]
      || tunedLayout?.default
      || definition.layout[kind]
      || DEFAULT_LAYOUT[kind];
    const targetWidth = layout.width * BASE_SIZE.width;
    const targetHeight = layout.height * BASE_SIZE.height;
    const scale = Math.min(targetWidth / crop.width, targetHeight / crop.height);
    const width = Math.max(1, Math.round(crop.width * scale));
    const height = Math.max(1, Math.round(crop.height * scale));
    const input = await sharp(`${directory}/${asset.src}`)
      .extract({ left: crop.x, top: crop.y, width: crop.width, height: crop.height })
      .resize(width, height, { fit: 'fill', kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer();
    overlays.push({
      input,
      left: Math.round((layout.x * BASE_SIZE.width) + ((targetWidth - width) / 2)),
      top: Math.round((layout.y * BASE_SIZE.height) + ((targetHeight - height) / 2))
    });
  }
  await sharp(`${directory}/${assets.basePortrait.src}`)
    .composite(overlays)
    .jpeg({ quality: 90, chromaSubsampling: '4:4:4' })
    .toFile(destination);
}

async function imageMetadata(filePath) {
  const metadata = await sharp(filePath, { failOn: 'error' }).metadata();
  return { width: metadata.width, height: metadata.height, format: metadata.format };
}

module.exports = {
  MAXIMUM_REFERENCE_BYTES,
  applyEraseStrokes,
  applyCleanupStrokes,
  analyzeStateCrops,
  chromaToRgba,
  createCompositePreview,
  imageMetadata,
  normalizeReference,
  processSpriteSheet,
  validateCleanupEdits,
  stateCrops,
  validateEraseEdits,
  writeBasePortrait
};
