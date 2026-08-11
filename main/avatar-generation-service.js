'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const OpenAI = require('openai');
const { toFile } = require('openai');
const {
  AVATAR_STATES,
  createGeneratedManifest,
  validateAvatarManifest
} = require('../shared/avatar-schema');
const defaultImageProcessor = require('./avatar-image-processor');

const IMAGE_MODEL = 'gpt-image-2';
const PROMPT_VERSION = 3;
const ALLOWED_QUALITY = new Set(['low', 'medium', 'high']);
const DEFAULT_RETRY_LIMIT = 1;
const MAX_RETRY_LIMIT = 2;
const MAX_TRANSIENT_API_RETRIES = 2;
const GENERATION_SIZES = Object.freeze({
  base: '2560x1440',
  sheet: '1440x2560'
});
const GROUP_LABELS = Object.freeze({
  base: 'Base portrait',
  eyes: 'Eyes',
  brows: 'Eyebrows',
  mouth: 'Mouth',
  package: 'Final package'
});

const BASE_PROMPT = `
TASK
Create one completely new production-ready OVERLAY-READY BASE PORTRAIT for a layered
talking avatar. This is not a blank or featureless face: THE NOSE MUST BE PRESENT.

INPUT ROLE
Image 1 is visual influence only. Use it to guide character identity, recognizable design,
clothing, palette, materials, and rendering style. Do not copy, extract, or retain Image
1's background. Do not turn Image 1 into a cutout.

CANVAS AND COMPOSITION
- 16:9 landscape, chest-up virtual presenter, eye-level camera.
- Head upright, centered, front-facing, and looking directly toward the camera.
- Symmetrical soft lighting; comfortable space above the hair.
- Create a new, uncluttered background appropriate to the character's visual style.

PERMANENT BASE FEATURES
- Render the complete nose normally and prominently: bridge, tip, nostrils, natural contour,
  shading, highlight, and any character-specific nose design all belong in this base image.
- Also render the face shape, cheeks, hair, ears, neck, clothing, and background normally.
- The nose is NEVER a separate sprite and must never be erased, faded, flattened, covered,
  omitted, or included in an eye, eyebrow, or mouth blank region.

ONLY THREE OVERLAY REGIONS
Only the eyes, eyebrows, and mouth are absent from this base. Where those three features
would be, render uninterrupted natural skin or the character's equivalent face surface.
Keep each blank region compact so it stops well clear of the fully rendered nose.

HARD CONSTRAINTS
- A clearly visible, fully modeled nose is mandatory. An otherwise blank face is incorrect.
- Absolutely no eyes, irises, pupils, eyelashes, eyelids, eyebrows, lips, teeth, tongue,
  mouth opening, smile line, or painted facial marks in those regions.
- No text, letters, numbers, captions, labels, logos, watermarks, borders, frames, panels,
  guides, grids, contact sheet, or transparency checkerboard.
- Return one finished portrait only.

FINAL CHECK
Before returning, explicitly verify: (1) the complete nose is visible and naturally shaded,
(2) only eyebrows, eyes, and mouth are absent, (3) the three compact overlay regions do not
touch or erase the nose, and (4) there are no presentation graphics or reference-background remnants.
`;

const FEATURE_SPECS = Object.freeze({
  eyes: {
    count: 5,
    states: 'neutral open eyes; soft half-blink; fully closed blink; slightly narrowed eyes; slightly widened eyes',
    content: 'one matching pair of eyes, lashes, and only the minimal natural eyelid surface required to cover the blank base',
    exclusions: 'head, forehead, nose, eyebrows, mouth, or large skin patches',
    consistency: 'pair spacing, scale, angle, iris color, lighting, and rendering style'
  },
  brows: {
    count: 6,
    states: 'neutral; slight lift; strong lift; slight inward tension; left eyebrow lifted; right eyebrow lifted',
    content: 'one matching pair of isolated eyebrow hairs or painted eyebrow shapes',
    exclusions: 'eyes, forehead, head, nose, mouth, or skin-colored rectangles',
    consistency: 'pair spacing, scale, color, texture, lighting, and rendering style'
  },
  mouth: {
    count: 7,
    states: 'neutral closed; slightly open; medium speaking open; wide emphasis open; rounded O sound; smile-biased speaking; narrow tense speaking',
    content: 'one isolated mouth: lips plus only the natural teeth, tongue, and mouth interior visible for that expression',
    exclusions: 'chin, nose, head, facial outline, or skin-colored rectangles',
    consistency: 'position, scale, lip color, lighting, proportions, and rendering style'
  }
});

function createFeaturePrompt(kind) {
  const spec = FEATURE_SPECS[kind];
  return `
TASK
Create one raw compositing asset atlas for the ${kind} layer of a talking avatar. This is
not a diagram, contact-sheet presentation, annotated example, or UI mockup.

INPUT ROLES
- Image 1: visual influence for the character's identity, colors, materials, and style.
- Image 2: the newly generated overlay-ready base with a complete permanent nose. Match its
  face proportions, nose-relative placement, lighting, camera angle, and rendering exactly.
Generate entirely new facial assets. Do not paste pixels from either input.

CANVAS
- One uninterrupted, perfectly flat, opaque pure chroma-green background: #00FF00.
- Treat the tall canvas as ${spec.count} equal invisible horizontal rows. INVISIBLE means
  do not draw row dividers, boxes, frames, guides, ticks, captions, or numbers.
- Put exactly one centered sprite in each invisible row.
- Keep each sprite inside the central 72% of canvas width and the central 60% of its row:
  at least 14% untouched green at both left and right, and generous green above and below.
- Never let a sprite touch the canvas edge or cross into an adjacent row.

TOP-TO-BOTTOM STATE ORDER
${spec.states}.

SPRITE CONTENT
Each row contains only ${spec.content}. Exclude ${spec.exclusions}. Keep
${spec.consistency} consistent across every state.

HARD CONSTRAINTS
- Exactly ${spec.count} sprites total, no additional examples or decorative marks.
- No text, letters, numbers, labels, legends, logos, watermarks, borders, frames, panels,
  grid lines, separator lines, drop shadows on the green, or transparency checkerboard.
- No green holes inside solid facial artwork unless naturally required by the shape.
- Do not draw a green outline, neon-green keyline, green glow, or green-tinted shadow around
  the facial artwork. Edge pixels should transition naturally from the feature into the flat
  green matte without an intentional green stroke.
- All four outer canvas edges and all space between rows must remain plain #00FF00.

FINAL CHECK
Before returning, count exactly ${spec.count} isolated sprites in the specified order.
Confirm that every reserved margin is empty green and that there are no labels or lines.
`;
}

const FEATURE_PROMPTS = Object.freeze(Object.fromEntries(
  Object.keys(FEATURE_SPECS).map(kind => [kind, createFeaturePrompt(kind)])
));

function createClient(apiKey) {
  return new OpenAI({ apiKey, maxRetries: 0, timeout: 180000 });
}

function cleanName(input) {
  const value = typeof input === 'string' ? input.trim().replace(/[\u0000-\u001f]/g, '') : '';
  return value.slice(0, 80) || `Avatar ${new Date().toLocaleDateString()}`;
}

function normalizeRetryLimit(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= MAX_RETRY_LIMIT
    ? parsed
    : DEFAULT_RETRY_LIMIT;
}

function validationCorrection(error) {
  const message = String(error?.message || '');
  if (/uniform chroma background|requested green background/i.test(message)) {
    return 'The background was not uniformly #00FF00. Use one flat green color across every empty pixel, including all edges and gaps.';
  }
  if (/too much non-background content|borders or labels/i.test(message)) {
    return 'Artwork entered the reserved margins, usually because of a border, label, divider, or oversized sprite. Remove every presentation mark and keep every sprite compact and centered.';
  }
  if (/missing the .* state/i.test(message)) {
    return 'At least one invisible row had no usable sprite. Include exactly one clearly visible sprite in every row while keeping the row order unchanged.';
  }
  return 'The atlas could not be separated into clean sprites. Simplify the output and obey the green margins and exact row count.';
}

function featureRetryPrompt(kind, attempt, maximumAttempts, error) {
  return `${FEATURE_PROMPTS[kind]}

CORRECTION ATTEMPT ${attempt} OF ${maximumAttempts}
The preceding result was rejected by automated compositing checks:
${validationCorrection(error)}

Regenerate the entire atlas from scratch. Do not imitate the rejected layout. The most
important acceptance requirement is a raw, unannotated asset canvas: exactly
${FEATURE_SPECS[kind].count} compact sprites, plain #00FF00 everywhere else, and no
non-green pixels in the reserved outer margins or between invisible rows.
`;
}

function isRetryableValidationError(error) {
  return /generated sprite sheet|sprite contains unexpected|missing the .* state/i
    .test(String(error?.message || ''));
}

function isTransientApiError(error) {
  if ([408, 409, 429].includes(Number(error?.status)) || Number(error?.status) >= 500) return true;
  return ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH', 'APIConnectionError']
    .includes(error?.code) || error?.name === 'APIConnectionError';
}

function retryDelayMilliseconds(error, retryNumber) {
  const headerValue = error?.headers?.get?.('retry-after') || error?.headers?.['retry-after'];
  const retryAfterSeconds = Number(headerValue);
  if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0) {
    return Math.min(60000, Math.max(1000, retryAfterSeconds * 1000));
  }
  return Math.min(15000, 1500 * (2 ** (retryNumber - 1)));
}

function abortableDelay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const error = new Error('Avatar generation was cancelled.');
      error.name = 'AbortError';
      reject(error);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      const error = new Error('Avatar generation was cancelled.');
      error.name = 'AbortError';
      reject(error);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function friendlyApiError(error) {
  if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') return new Error('Avatar generation was cancelled.');
  if (error?.status === 401) return new Error('The OpenAI API key was rejected. Check the key in Settings.');
  if (error?.status === 403) return new Error('This API key does not have access to GPT Image 2. Check its project permissions and organization verification.');
  if (error?.status === 429) return new Error('OpenAI rate or spending limits were reached. Check the API project and try again later.');
  if (error?.code === 'moderation_blocked' || error?.code === 'image_generation_user_error') {
    return new Error('OpenAI could not generate from this reference. Try a different, clear reference image.');
  }
  if (error?.status >= 500) return new Error('OpenAI image generation is temporarily unavailable. Try again later.');
  return error instanceof Error ? error : new Error('Avatar generation failed.');
}

async function writeJson(filePath, value) {
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temporaryPath, filePath);
}

async function fileRevision(filePaths) {
  const hash = createHash('sha256');
  for (const filePath of filePaths) hash.update(await fs.readFile(filePath));
  return hash.digest('hex').slice(0, 20);
}

class AvatarGenerationService {
  constructor({
    credentialStore,
    library,
    onProgress = () => {},
    clientFactory = createClient,
    imageProcessor = defaultImageProcessor
  }) {
    this.credentialStore = credentialStore;
    this.library = library;
    this.onProgress = onProgress;
    this.clientFactory = clientFactory;
    this.imageProcessor = imageProcessor;
    this.reference = null;
    this.currentJob = null;
  }

  progress(job, update) {
    if (this.currentJob !== job) return;
    this.onProgress({
      jobId: job.id,
      total: 5,
      completed: job.completed || 0,
      elapsedMilliseconds: Date.now() - job.startedAt,
      ...update
    });
  }

  async selectReference(filePath) {
    if (this.currentJob) throw new Error('Wait for the current avatar generation to finish.');
    const input = await fs.readFile(filePath);
    const normalized = await this.imageProcessor.normalizeReference(input);
    this.reference = {
      name: path.basename(filePath).slice(0, 160),
      buffer: normalized.buffer,
      width: normalized.width,
      height: normalized.height
    };
    return {
      name: this.reference.name,
      width: normalized.width,
      height: normalized.height,
      previewDataUrl: normalized.previewDataUrl
    };
  }

  clearReference() {
    this.reference = null;
  }

  async testConnection() {
    const apiKey = await this.credentialStore.get();
    try {
      const client = this.clientFactory(apiKey);
      const model = await client.models.retrieve(IMAGE_MODEL);
      return { ok: true, model: model.id || IMAGE_MODEL };
    } catch (error) {
      throw friendlyApiError(error);
    }
  }

  cancel() {
    if (!this.currentJob) return false;
    this.currentJob.controller.abort();
    return true;
  }

  async editImage(client, images, prompt, size, quality, signal) {
    const files = await Promise.all(images.map((image, index) => toFile(
      image.buffer,
      image.name || `reference-${index + 1}.png`,
      { type: image.type || 'image/png' }
    )));
    const response = await client.images.edit({
      model: IMAGE_MODEL,
      image: files,
      prompt,
      size,
      quality,
      output_format: 'png',
      background: 'opaque',
      moderation: 'auto'
    }, { signal });
    const encoded = response.data?.[0]?.b64_json;
    if (!encoded) throw new Error('OpenAI returned no generated image.');
    return { buffer: Buffer.from(encoded, 'base64'), usage: response.usage || null };
  }

  async requestImage({ job, group, client, images, prompt, size, quality }) {
    for (let apiAttempt = 1; apiAttempt <= MAX_TRANSIENT_API_RETRIES + 1; apiAttempt += 1) {
      try {
        if (apiAttempt > 1) {
          this.progress(job, {
            stage: 'api-retry',
            group,
            status: 'working',
            apiAttempt,
            message: `${GROUP_LABELS[group]}: resubmitting the interrupted OpenAI request (${apiAttempt}/${MAX_TRANSIENT_API_RETRIES + 1}).`
          });
        }
        return await this.editImage(
          client,
          images,
          prompt,
          size,
          quality,
          job.controller.signal
        );
      } catch (error) {
        const canRetry = isTransientApiError(error)
          && apiAttempt <= MAX_TRANSIENT_API_RETRIES
          && !job.controller.signal.aborted;
        if (!canRetry) throw error;
        const delay = retryDelayMilliseconds(error, apiAttempt);
        this.progress(job, {
          stage: 'api-retry',
          group,
          status: 'waiting',
          apiAttempt,
          message: `${GROUP_LABELS[group]}: OpenAI is temporarily busy or rate-limited. Retrying the request in ${Math.ceil(delay / 1000)} seconds (${apiAttempt}/${MAX_TRANSIENT_API_RETRIES}).`
        });
        await abortableDelay(delay, job.controller.signal);
      }
    }
    throw new Error('OpenAI image request exhausted its retries.');
  }

  async generateFeatureGroup({
    job,
    client,
    kind,
    images,
    quality,
    outputPath,
    retryLimit,
    usage,
    attempts,
    mappingWarnings
  }) {
    const maximumAttempts = retryLimit + 1;
    let lastValidationError = null;
    for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
      const prompt = attempt === 1
        ? FEATURE_PROMPTS[kind]
        : featureRetryPrompt(kind, attempt, maximumAttempts, lastValidationError);
      this.progress(job, {
        stage: 'features',
        group: kind,
        status: 'working',
        attempt,
        maximumAttempts,
        message: `${GROUP_LABELS[kind]}: OpenAI is rendering attempt ${attempt} of ${maximumAttempts}. Successful assets are kept while this runs.`
      });
      const result = await this.requestImage({
        job,
        group: kind,
        client,
        images,
        prompt,
        size: GENERATION_SIZES.sheet,
        quality
      });
      attempts[kind] = attempt;
      if (result.usage) usage.push({ group: kind, attempt, ...result.usage });
      this.progress(job, {
        stage: 'processing',
        group: kind,
        status: 'validating',
        attempt,
        maximumAttempts,
        message: `${GROUP_LABELS[kind]}: removing the green background, anti-aliasing edges, and checking every state.`
      });
      try {
        const processed = await this.imageProcessor.processSpriteSheet(
          result.buffer,
          outputPath,
          kind,
          { allowManualMapping: true }
        );
        const warnings = (processed.warnings || []).map(warning => ({ kind, ...warning }));
        mappingWarnings.push(...warnings);
        job.completed += 1;
        this.progress(job, {
          stage: 'processing',
          group: kind,
          status: warnings.length ? 'review' : 'ready',
          attempt,
          maximumAttempts,
          message: warnings.length
            ? `${GROUP_LABELS[kind]} was preserved with ${warnings.length} mapping suggestion${warnings.length === 1 ? '' : 's'} to review manually.`
            : `${GROUP_LABELS[kind]} passed all sprite checks on attempt ${attempt}.`
        });
        return [kind, processed];
      } catch (error) {
        lastValidationError = error;
        const reason = validationCorrection(error);
        const canRetry = isRetryableValidationError(error) && attempt < maximumAttempts;
        if (canRetry) {
          this.progress(job, {
            stage: 'retrying',
            group: kind,
            status: 'retrying',
            attempt,
            maximumAttempts,
            message: `${GROUP_LABELS[kind]} attempt ${attempt} was rejected: ${reason} Retrying only ${GROUP_LABELS[kind].toLowerCase()}.`
          });
          continue;
        }
        this.progress(job, {
          stage: 'failed',
          group: kind,
          status: 'failed',
          attempt,
          maximumAttempts,
          message: `${GROUP_LABELS[kind]} did not pass after ${attempt} attempt${attempt === 1 ? '' : 's'}: ${reason}`
        });
        throw new Error(`${GROUP_LABELS[kind]} could not pass the sprite checks after ${attempt} attempt${attempt === 1 ? '' : 's'}. Last issue: ${reason} Your current avatar is unchanged.`);
      }
    }
    throw new Error(`${GROUP_LABELS[kind]} generation failed.`);
  }

  async generate(input = {}) {
    if (this.currentJob) throw new Error('An avatar is already being generated.');
    if (!this.reference) throw new Error('Choose a reference image first.');
    const quality = ALLOWED_QUALITY.has(input.quality) ? input.quality : 'medium';
    const retryLimit = normalizeRetryLimit(input.retryLimit);
    const name = cleanName(input.name);
    const id = `avatar-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const controller = new AbortController();
    const job = {
      id: randomUUID(),
      avatarId: id,
      controller,
      startedAt: Date.now(),
      completed: 0
    };
    const stagingDirectory = this.library.stagingDirectory(id);
    const assetsDirectory = path.join(stagingDirectory, 'assets');
    this.currentJob = job;
    const reference = this.reference;
    const usage = [];
    const attempts = { base: 0, eyes: 0, brows: 0, mouth: 0 };
    const mappingWarnings = [];

    try {
      const apiKey = await this.credentialStore.get();
      const client = this.clientFactory(apiKey);
      await this.library.ensure();
      await fs.mkdir(assetsDirectory, { recursive: true });

      this.progress(job, {
        stage: 'base',
        group: 'base',
        status: 'working',
        attempt: 1,
        maximumAttempts: 1,
        message: 'Base portrait: OpenAI is creating an overlay-ready character with a complete permanent nose. The reference is visual influence only.'
      });
      const baseResult = await this.requestImage({
        job,
        group: 'base',
        client,
        images: [{ buffer: reference.buffer, name: 'image-1-visual-influence.png' }],
        prompt: BASE_PROMPT,
        size: GENERATION_SIZES.base,
        quality
      });
      attempts.base = 1;
      if (baseResult.usage) usage.push({ group: 'base', attempt: 1, ...baseResult.usage });
      const basePath = path.join(assetsDirectory, 'base.jpg');
      this.progress(job, {
        stage: 'processing',
        group: 'base',
        status: 'validating',
        message: 'Base portrait: normalizing the image and preparing the facial overlay regions.'
      });
      await this.imageProcessor.writeBasePortrait(baseResult.buffer, basePath);
      const baseBuffer = await fs.readFile(basePath);
      job.completed += 1;
      this.progress(job, {
        stage: 'processing',
        group: 'base',
        status: 'ready',
        message: 'Base portrait is ready. Starting the three facial asset groups.'
      });

      const featureImages = [
        { buffer: reference.buffer, name: 'image-1-visual-influence.png' },
        { buffer: baseBuffer, name: 'image-2-overlay-ready-base-with-nose.jpg', type: 'image/jpeg' }
      ];
      const settledSheets = await Promise.allSettled(Object.keys(AVATAR_STATES).map(kind => (
        this.generateFeatureGroup({
          job,
          client,
          kind,
          images: featureImages,
          quality,
          outputPath: path.join(assetsDirectory, `${kind}.png`),
          retryLimit,
          usage,
          attempts,
          mappingWarnings
        })
      )));
      const failedSheet = settledSheets.find(result => result.status === 'rejected');
      if (failedSheet) throw failedSheet.reason;
      const sheetResults = settledSheets.map(result => result.value);
      const sprites = Object.fromEntries(sheetResults.map(([kind, result]) => [kind, result.sprites]));

      this.progress(job, {
        stage: 'packaging',
        group: 'package',
        status: 'validating',
        message: 'Final package: verifying every crop, building the preview, and checking safe asset paths.'
      });
      const revision = await fileRevision([
        basePath,
        path.join(assetsDirectory, 'eyes.png'),
        path.join(assetsDirectory, 'brows.png'),
        path.join(assetsDirectory, 'mouth.png')
      ]);
      const createdAt = new Date().toISOString();
      const manifest = createGeneratedManifest({ id, name, createdAt, revision, sprites });
      validateAvatarManifest(manifest);
      await writeJson(path.join(stagingDirectory, 'avatar.json'), manifest);
      await writeJson(path.join(stagingDirectory, 'metadata.json'), {
        id,
        name,
        createdAt,
        model: IMAGE_MODEL,
        promptVersion: PROMPT_VERSION,
        quality,
        retryLimit,
        attempts,
        mappingStatus: 'needs-review',
        mappingWarnings,
        referencePersisted: false,
        usage
      });
      await this.imageProcessor.createCompositePreview({
        directory: stagingDirectory,
        manifest,
        destination: path.join(stagingDirectory, 'preview.jpg')
      });

      this.progress(job, {
        stage: 'installing',
        group: 'package',
        status: 'working',
        message: 'Final package: all checks passed. Installing the generated avatar without changing the active one.'
      });
      const descriptor = await this.library.install(id);
      job.completed = 5;
      this.progress(job, {
        stage: 'complete',
        group: 'package',
        status: 'ready',
        message: 'Avatar ready to preview. It will not replace the current avatar until you choose Use this avatar.'
      });
      return descriptor;
    } catch (error) {
      try { await fs.rm(stagingDirectory, { recursive: true, force: true }); } catch {}
      const friendlyError = friendlyApiError(error);
      this.progress(job, {
        stage: 'failed',
        group: 'package',
        status: 'failed',
        message: friendlyError.message
      });
      throw friendlyError;
    } finally {
      this.reference = null;
      if (this.currentJob === job) this.currentJob = null;
    }
  }
}

module.exports = {
  ALLOWED_QUALITY,
  AvatarGenerationService,
  BASE_PROMPT,
  DEFAULT_RETRY_LIMIT,
  FEATURE_PROMPTS,
  GENERATION_SIZES,
  IMAGE_MODEL,
  MAX_RETRY_LIMIT,
  PROMPT_VERSION,
  cleanName,
  createClient,
  featureRetryPrompt,
  friendlyApiError
};
