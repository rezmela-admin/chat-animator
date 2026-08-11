(function exposeAvatarRenderer(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else Object.assign(root.ChatAnimatorModules ||= {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function createAvatarRendererModule() {
  'use strict';

  const REQUIRED_STATES = {
    eyes: ['neutralOpen', 'softHalfBlink', 'fullyClosedBlink'],
    brows: ['neutral'],
    mouth: ['neutralClosed', 'slightOpen', 'mediumSpeakingOpen', 'wideEmphasisOpen', 'rounded', 'smileBiased', 'narrowTense']
  };

  const positiveNumber = value => Number.isFinite(Number(value)) && Number(value) > 0;

  class AvatarRenderer {
    constructor({ avatar, baseImage, featureGroup, sprites }) {
      this.avatar = avatar;
      this.baseImage = baseImage;
      this.featureGroup = featureGroup;
      this.sprites = sprites;
      this.manifest = null;
      this.definition = null;
      this.assets = null;
      this.fit = null;
      this.states = { eyes: 'neutralOpen', brows: 'neutral', mouth: 'neutralClosed' };
      this.mouthAnimation = { x: 1, y: 1 };
      this.resizeQueued = false;
      this.resizeObserver = new ResizeObserver(() => this.queueResize());
      this.resizeObserver.observe(this.avatar);
    }

    assetUrl(source, cacheKey) {
      const url = new URL(source, this.manifestUrl);
      url.searchParams.set('v', cacheKey);
      return url.href;
    }

    validate() {
      const base = this.assets?.basePortrait;
      if (!base?.src || !positiveNumber(base.width) || !positiveNumber(base.height)) {
        throw new Error('Avatar manifest has an invalid base portrait.');
      }
      for (const [kind, requiredStates] of Object.entries(REQUIRED_STATES)) {
        const asset = this.assets[kind];
        if (!asset?.src || !positiveNumber(asset.width) || !positiveNumber(asset.height) || !asset.sprites) {
          throw new Error(`Avatar manifest has an invalid ${kind} asset.`);
        }
        for (const state of requiredStates) this.stateData(kind, state);
      }
    }

    async load(source = 'avatar/avatar.json') {
      const suppliedPackage = source && typeof source === 'object' && source.manifest;
      if (suppliedPackage) {
        this.manifestUrl = new URL(source.baseUrl);
        this.manifest = structuredClone(source.manifest);
      } else {
        const url = typeof source === 'string' ? source : 'avatar/avatar.json';
        this.manifestUrl = new URL(url, document.baseURI);
      }
      if (!suppliedPackage && window.ChatAnimatorAvatarManifest) {
        this.manifest = structuredClone(window.ChatAnimatorAvatarManifest);
      } else if (!suppliedPackage) {
        const response = await fetch(this.manifestUrl, { cache: 'no-store' });
        if (!response.ok) throw new Error(`Could not load avatar manifest (${response.status}).`);
        this.manifest = await response.json();
      }
      this.definition = this.manifest.avatar?.published?.definition || this.manifest.avatar?.published || this.manifest.avatar;
      this.assets = this.definition?.assetPack || this.manifest.avatar?.assetPack;
      this.validate();

      const cacheKey = [this.manifest.exportedAt, this.manifest.localAssetRevision, this.assets.id]
        .filter(Boolean)
        .join('-') || 'avatar';
      const base = this.assets.basePortrait;
      this.baseImage.src = this.assetUrl(base.src, cacheKey);
      this.avatar.style.aspectRatio = `${base.width} / ${base.height}`;
      this.avatar.style.setProperty('--avatar-aspect', String(base.width / base.height));
      for (const [kind, element] of Object.entries(this.sprites)) {
        const asset = this.assets[kind];
        element.style.backgroundImage = `url(${JSON.stringify(this.assetUrl(asset.src, cacheKey))})`;
        element.dataset.sheetWidth = asset.width;
        element.dataset.sheetHeight = asset.height;
        element.style.mixBlendMode = this.assets.layerStyles?.[kind]?.blendMode || 'normal';
      }
      this.resize(true);
      return {
        manifest: this.manifest,
        avatarId: this.definition.id || this.assets.id || null
      };
    }

    stateData(kind, state) {
      const asset = this.assets?.[kind];
      if (!asset) throw new Error(`Avatar manifest is missing the ${kind} asset.`);
      const tunedCrop = this.definition?.tuning?.sprites?.[kind]?.states?.[state];
      const crop = tunedCrop || asset.sprites?.[state] || asset.sprites?.neutral || asset.sprites?.neutralClosed || Object.values(asset.sprites || {})[0];
      const tuning = this.definition?.tuning?.layout?.[kind];
      const layout = tuning?.states?.[state] || tuning?.default || this.definition?.layout?.[kind] || this.manifest.avatar?.layout?.[kind];
      if (!crop || !layout || !positiveNumber(crop.width) || !positiveNumber(crop.height)) {
        throw new Error(`Avatar manifest is missing ${kind} state data for ${state}.`);
      }
      return { crop, layout };
    }

    setFit(fit) {
      this.fit = fit;
      for (const kind of Object.keys(this.sprites)) this.applyTransform(kind);
    }

    setMouthAnimation(scaleX, scaleY) {
      this.mouthAnimation = { x: scaleX, y: scaleY };
      this.applyTransform('mouth');
    }

    applyTransform(kind) {
      if (!this.fit) return;
      const offset = this.fit.offsets[kind];
      const scale = this.fit.featureScales[kind];
      const animation = kind === 'mouth' ? this.mouthAnimation : { x: 1, y: 1 };
      const translateX = offset.x * this.avatar.clientWidth;
      const translateY = offset.y * this.avatar.clientHeight;
      this.sprites[kind].style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale.x * animation.x}, ${scale.y * animation.y})`;
    }

    setState(kind, state, force = false) {
      if (!this.manifest || (!force && this.states[kind] === state)) return false;
      const element = this.sprites[kind];
      const { crop, layout } = this.stateData(kind, state);
      const width = this.avatar.clientWidth;
      const height = this.avatar.clientHeight;
      const targetX = layout.x * width;
      const targetY = layout.y * height;
      const targetWidth = layout.width * width;
      const targetHeight = layout.height * height;
      const spriteScale = Math.min(targetWidth / crop.width, targetHeight / crop.height);
      const spriteWidth = crop.width * spriteScale;
      const spriteHeight = crop.height * spriteScale;
      element.style.left = `${targetX + (targetWidth - spriteWidth) / 2}px`;
      element.style.top = `${targetY + (targetHeight - spriteHeight) / 2}px`;
      element.style.width = `${spriteWidth}px`;
      element.style.height = `${spriteHeight}px`;
      element.style.backgroundSize = `${Number(element.dataset.sheetWidth) * spriteScale}px ${Number(element.dataset.sheetHeight) * spriteScale}px`;
      element.style.backgroundPosition = `-${crop.x * spriteScale}px -${crop.y * spriteScale}px`;
      element.style.opacity = this.definition.tuning?.opacity?.[kind] ?? 1;
      element.dataset.state = state;
      this.states[kind] = state;
      this.applyTransform(kind);
      return true;
    }

    resize(force = false) {
      if (!this.manifest || (!force && !this.avatar.clientWidth)) return;
      for (const [kind, state] of Object.entries(this.states)) this.setState(kind, state, true);
    }

    queueResize() {
      if (this.resizeQueued) return;
      this.resizeQueued = true;
      requestAnimationFrame(() => {
        this.resizeQueued = false;
        this.resize(true);
      });
    }

    resetExpressions() {
      this.states = { eyes: 'neutralOpen', brows: 'neutral', mouth: 'neutralClosed' };
      this.mouthAnimation = { x: 1, y: 1 };
      this.resize(true);
    }

    dispose() {
      this.resizeObserver.disconnect();
    }
  }

  return { AvatarRenderer };
});
