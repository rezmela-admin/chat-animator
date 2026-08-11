(function exposeAvatarGeneratorView(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else Object.assign(root.ChatAnimatorModules ||= {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function createAvatarGeneratorViewModule() {
  'use strict';

  const $ = id => document.getElementById(id);
  const errorMessage = error => String(error?.message || error || 'Something went wrong.')
    .replace(/^Error invoking remote method '[^']+': Error: /, '');

  class AvatarGeneratorView {
    constructor({ bridge, onActivate, onNavigate = () => {} }) {
      this.bridge = bridge;
      this.onActivate = onActivate;
      this.onNavigate = onNavigate;
      this.reference = null;
      this.keyConfigured = false;
      this.generating = false;
      this.generatedAvatar = null;
      this.activeAvatarId = 'bundled';
      this.unsubscribeProgress = null;
      this.activeJobId = null;
      this.generationStartedAt = 0;
      this.elapsedTimer = null;
      this.elements = {
        creator: $('avatarCreator'),
        key: $('openAIKey'),
        rememberKey: $('rememberOpenAIKey'),
        keyStatus: $('openAIKeyStatus'),
        keyMessage: $('openAIKeyMessage'),
        saveKey: $('saveOpenAIKey'),
        testKey: $('testOpenAIKey'),
        removeKey: $('removeOpenAIKey'),
        selectReference: $('selectAvatarReference'),
        clearReference: $('clearAvatarReference'),
        referenceWrap: $('referencePreviewWrap'),
        referenceEmpty: $('referenceEmpty'),
        referencePreview: $('referencePreview'),
        referenceName: $('referenceName'),
        referenceDimensions: $('referenceDimensions'),
        avatarName: $('generatedAvatarName'),
        quality: $('avatarGenerationQuality'),
        retries: $('avatarGenerationRetries'),
        generate: $('generateAvatar'),
        cancel: $('cancelAvatarGeneration'),
        progressWrap: $('generationProgressWrap'),
        progress: $('generationProgress'),
        generationStatus: $('generationStatus'),
        generationElapsed: $('generationElapsed'),
        stages: $('generationStages'),
        activity: $('generationActivity'),
        result: $('generatedResult'),
        refineEmpty: $('refineEmpty'),
        generatedPreview: $('generatedPreview'),
        activateGenerated: $('activateGeneratedAvatar'),
        editGeneratedMapping: $('editGeneratedMapping'),
        mapperRoot: $('spriteMapper'),
        mapperMessage: $('spriteMapperMessage'),
        mapperClose: $('closeSpriteMapper'),
        mapperGroup: $('spriteMapperGroup'),
        mapperState: $('spriteMapperState'),
        mapperPrevious: $('previousSpriteState'),
        mapperNext: $('nextSpriteState'),
        mapperSheetTool: $('spriteSheetTool'),
        mapperBrushControls: $('spriteBrushControls'),
        mapperBrushSize: $('spriteBrushSize'),
        mapperBrushSizeOut: $('spriteBrushSizeOut'),
        mapperBrushSoftness: $('spriteBrushSoftness'),
        mapperBrushSoftnessOut: $('spriteBrushSoftnessOut'),
        mapperUndoErase: $('undoSpriteErase'),
        mapperResetErase: $('resetSpriteErase'),
        mapperSheetHelp: $('spriteSheetHelp'),
        mapperSheetCanvas: $('spriteSheetCanvas'),
        mapperPreviewCanvas: $('spriteFacePreviewCanvas'),
        mapperLayerScale: $('spriteLayerScale'),
        mapperLayerScaleOut: $('spriteLayerScaleOut'),
        mapperResetLayer: $('resetSpriteLayer'),
        mapperLayerStatus: $('spriteLayerStatus'),
        cropX: $('spriteCropX'),
        cropY: $('spriteCropY'),
        cropWidth: $('spriteCropWidth'),
        cropHeight: $('spriteCropHeight'),
        cropStatus: $('spriteCropStatus'),
        resetCrop: $('resetSpriteCrop'),
        saveMapping: $('saveSpriteMapping'),
        saveAndUseMapping: $('saveAndUseMappedAvatar'),
        library: $('avatarLibrary'),
        activateLibrary: $('activateLibraryAvatar'),
        editLibraryMapping: $('editLibraryMapping'),
        libraryStatus: $('avatarLibraryStatus')
      };
      const SpriteMapper = globalThis.ChatAnimatorModules?.SpriteMapper;
      this.mapper = SpriteMapper ? new SpriteMapper({
        bridge,
        onActivate: async descriptor => {
          await this.onActivate(descriptor);
          this.activeAvatarId = descriptor?.id || 'bundled';
          this.elements.library.value = descriptor?.id || 'bundled';
          this.updateLibraryActions();
          this.showMessage(this.elements.libraryStatus, (descriptor?.name || 'Generated avatar') + ' is now active.');
        },
        onSaved: async descriptor => {
          if (this.generatedAvatar?.id === descriptor.id) {
            this.generatedAvatar = descriptor;
            this.elements.generatedPreview.src = descriptor.previewUrl + '?v='
              + encodeURIComponent(descriptor.manifest.localAssetRevision || Date.now());
          }
          if (this.activeAvatarId === descriptor.id) await this.onActivate(descriptor);
          await this.refreshLibrary();
        },
        elements: {
          root: this.elements.mapperRoot,
          message: this.elements.mapperMessage,
          close: this.elements.mapperClose,
          group: this.elements.mapperGroup,
          state: this.elements.mapperState,
          previous: this.elements.mapperPrevious,
          next: this.elements.mapperNext,
          sheetTool: this.elements.mapperSheetTool,
          brushControls: this.elements.mapperBrushControls,
          brushSize: this.elements.mapperBrushSize,
          brushSizeOut: this.elements.mapperBrushSizeOut,
          brushSoftness: this.elements.mapperBrushSoftness,
          brushSoftnessOut: this.elements.mapperBrushSoftnessOut,
          undoErase: this.elements.mapperUndoErase,
          resetErase: this.elements.mapperResetErase,
          sheetHelp: this.elements.mapperSheetHelp,
          sheetCanvas: this.elements.mapperSheetCanvas,
          previewCanvas: this.elements.mapperPreviewCanvas,
          layerScale: this.elements.mapperLayerScale,
          layerScaleOut: this.elements.mapperLayerScaleOut,
          resetLayer: this.elements.mapperResetLayer,
          layerStatus: this.elements.mapperLayerStatus,
          cropX: this.elements.cropX,
          cropY: this.elements.cropY,
          cropWidth: this.elements.cropWidth,
          cropHeight: this.elements.cropHeight,
          cropStatus: this.elements.cropStatus,
          reset: this.elements.resetCrop,
          save: this.elements.saveMapping,
          saveAndUse: this.elements.saveAndUseMapping
        }
      }) : null;
    }

    supported() {
      return Boolean(this.bridge?.getOpenAIKeyStatus && this.bridge?.generateAvatar);
    }

    showMessage(element, message, isError = false) {
      element.textContent = message;
      element.classList.toggle('error', isError);
    }

    setKeyStatus(status) {
      this.keyConfigured = Boolean(status?.configured);
      this.elements.keyStatus.textContent = this.keyConfigured
        ? (status.remembered ? 'Configured' : 'This session')
        : 'Not configured';
      this.elements.keyStatus.classList.toggle('configured', this.keyConfigured);
      this.elements.testKey.disabled = !this.keyConfigured || this.generating;
      this.elements.removeKey.disabled = !this.keyConfigured || this.generating;
      this.updateAvailability();
    }

    updateAvailability() {
      const canGenerate = this.supported() && this.keyConfigured && this.reference && !this.generating;
      this.elements.generate.disabled = !canGenerate;
      this.elements.selectReference.disabled = this.generating;
      this.elements.clearReference.disabled = this.generating;
      this.elements.saveKey.disabled = this.generating;
      this.elements.quality.disabled = this.generating;
      this.elements.retries.disabled = this.generating;
      this.elements.avatarName.disabled = this.generating;
      this.elements.cancel.hidden = !this.generating;
      this.elements.generate.hidden = this.generating;
      this.elements.activateLibrary.disabled = this.generating;
      this.updateLibraryActions();
    }

    updateLibraryActions() {
      if (!this.elements.editLibraryMapping) return;
      this.elements.editLibraryMapping.disabled = this.generating
        || !this.mapper
        || this.elements.library.value === 'bundled';
    }

    async openMapping(descriptor) {
      if (!this.mapper) throw new Error('The sprite mapping editor is unavailable.');
      try {
        this.onNavigate('refine');
        await this.mapper.open(descriptor);
        this.elements.refineEmpty?.setAttribute('hidden', '');
      } catch (error) {
        this.showMessage(this.elements.libraryStatus, errorMessage(error), true);
      }
    }

    async openSelectedLibraryMapping() {
      const id = this.elements.library.value;
      if (!id || id === 'bundled') return;
      const avatars = await this.bridge.listGeneratedAvatars();
      const descriptor = avatars.find(avatar => avatar.id === id);
      if (!descriptor) throw new Error('The selected generated avatar is no longer available.');
      await this.openMapping(descriptor);
    }

    async refreshKeyStatus() {
      try { this.setKeyStatus(await this.bridge.getOpenAIKeyStatus()); }
      catch (error) { this.showMessage(this.elements.keyMessage, errorMessage(error), true); }
    }

    async saveKey({ quiet = false } = {}) {
      const key = this.elements.key.value;
      if (!key.trim()) throw new Error('Paste an OpenAI API key first.');
      const status = await this.bridge.saveOpenAIKey({
        key,
        remember: this.elements.rememberKey.checked
      });
      this.elements.key.value = '';
      this.setKeyStatus(status);
      if (!quiet) {
        this.showMessage(
          this.elements.keyMessage,
          status.remembered ? 'API key saved securely.' : 'API key available for this session only.'
        );
      }
      return status;
    }

    async testKey() {
      try {
        this.elements.testKey.disabled = true;
        this.showMessage(this.elements.keyMessage, 'Checking GPT Image 2 access…');
        const result = await this.bridge.testOpenAIKey();
        this.showMessage(this.elements.keyMessage, `Connection ready · ${result.model}`);
      } catch (error) {
        this.showMessage(this.elements.keyMessage, errorMessage(error), true);
      } finally {
        this.updateAvailability();
      }
    }

    async removeKey() {
      try {
        const status = await this.bridge.removeOpenAIKey();
        this.setKeyStatus(status);
        this.showMessage(this.elements.keyMessage,
          status.configured ? 'The environment-provided key remains available.' : 'Saved API key removed.');
      } catch (error) {
        this.showMessage(this.elements.keyMessage, errorMessage(error), true);
      }
    }

    applyReference(reference) {
      this.reference = reference;
      this.elements.referenceWrap.hidden = !reference;
      if (this.elements.referenceEmpty) this.elements.referenceEmpty.hidden = Boolean(reference);
      this.elements.clearReference.hidden = !reference;
      if (reference) {
        this.elements.referencePreview.src = reference.previewDataUrl;
        this.elements.referenceName.textContent = reference.name;
        this.elements.referenceDimensions.textContent = `${reference.width} × ${reference.height} generation input`;
      } else {
        this.elements.referencePreview.removeAttribute('src');
        this.elements.referenceName.textContent = '';
        this.elements.referenceDimensions.textContent = '';
      }
      this.updateAvailability();
    }

    async selectReference() {
      try {
        const reference = await this.bridge.selectAvatarReference();
        if (reference) this.applyReference(reference);
      } catch (error) {
        this.showMessage(this.elements.generationStatus, errorMessage(error), true);
        this.elements.progressWrap.hidden = false;
      }
    }

    async clearReference() {
      try { await this.bridge.clearAvatarReference(); }
      finally { this.applyReference(null); }
    }

    formatElapsed(milliseconds) {
      const seconds = Math.max(0, Math.floor(milliseconds / 1000));
      return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    }

    updateElapsed(milliseconds = Date.now() - this.generationStartedAt) {
      this.elements.generationElapsed.textContent = this.formatElapsed(milliseconds);
    }

    resetGenerationFeedback() {
      this.activeJobId = null;
      this.elements.activity.replaceChildren();
      this.elements.activity.closest('details').open = false;
      for (const stage of this.elements.stages.querySelectorAll('[data-generation-group]')) {
        stage.dataset.status = 'waiting';
        stage.querySelector('strong').textContent = 'Waiting';
      }
      this.elements.progress.max = 5;
      this.elements.progress.value = 0;
      this.updateElapsed(0);
    }

    stageStatusText(progress) {
      const attempt = Number(progress.attempt || 0);
      const maximum = Number(progress.maximumAttempts || 0);
      if (progress.status === 'ready') return attempt > 1 ? `Ready · try ${attempt}` : 'Ready';
      if (progress.status === 'review') return 'Review';
      if (progress.status === 'failed') return 'Failed';
      if (progress.status === 'retrying') return maximum ? `Retrying ${attempt + 1}/${maximum}` : 'Retrying';
      if (progress.status === 'validating') return 'Checking';
      if (progress.status === 'waiting') return 'Waiting';
      if (progress.status === 'working' && maximum) return `Rendering ${attempt}/${maximum}`;
      if (progress.status === 'working') return 'Working';
      return 'Waiting';
    }

    addActivity(progress) {
      const item = document.createElement('li');
      item.dataset.status = progress.status || 'working';
      item.textContent = `[${this.formatElapsed(progress.elapsedMilliseconds || 0)}] ${progress.message || 'Working…'}`;
      this.elements.activity.append(item);
      while (this.elements.activity.children.length > 30) this.elements.activity.firstElementChild.remove();
      this.elements.activity.scrollTop = this.elements.activity.scrollHeight;
    }

    setGenerating(generating) {
      this.generating = generating;
      if (generating) this.elements.cancel.disabled = false;
      this.elements.progressWrap.hidden = false;
      if (generating) {
        this.generationStartedAt = Date.now();
        this.resetGenerationFeedback();
        clearInterval(this.elapsedTimer);
        this.elapsedTimer = setInterval(() => this.updateElapsed(), 1000);
        this.elements.result.hidden = true;
        this.showMessage(this.elements.generationStatus, 'Preparing generation…');
      } else {
        clearInterval(this.elapsedTimer);
        this.elapsedTimer = null;
        if (this.generationStartedAt) this.updateElapsed();
      }
      this.updateAvailability();
    }

    handleProgress(progress) {
      if (!progress?.jobId) return;
      if (this.activeJobId && this.activeJobId !== progress.jobId) return;
      this.activeJobId = progress.jobId;
      this.elements.progressWrap.hidden = false;
      this.elements.progress.max = progress.total || 5;
      this.elements.progress.value = progress.completed || 0;
      this.updateElapsed(progress.elapsedMilliseconds);
      this.showMessage(
        this.elements.generationStatus,
        progress.message || 'Working…',
        progress.status === 'failed'
      );
      const stage = this.elements.stages.querySelector(
        `[data-generation-group="${String(progress.group || '').replace(/[^a-z]/g, '')}"]`
      );
      if (stage) {
        stage.dataset.status = progress.status || 'working';
        stage.querySelector('strong').textContent = this.stageStatusText(progress);
      }
      this.addActivity(progress);
      if (['review', 'retrying', 'waiting', 'failed'].includes(progress.status)) {
        this.elements.activity.closest('details').open = true;
      }
    }

    async generate() {
      this.setGenerating(true);
      try {
        const descriptor = await this.bridge.generateAvatar({
          name: this.elements.avatarName.value,
          quality: this.elements.quality.value,
          retryLimit: Number(this.elements.retries.value)
        });
        this.generatedAvatar = descriptor;
        this.applyReference(null);
        this.elements.generatedPreview.src = `${descriptor.previewUrl}?v=${encodeURIComponent(descriptor.manifest.localAssetRevision || Date.now())}`;
        this.elements.result.hidden = false;
        this.elements.progress.value = this.elements.progress.max;
        this.showMessage(this.elements.generationStatus, 'Generation complete. Review the suggested sprite mapping before activating it.');
        await this.refreshLibrary();
        await this.openMapping(descriptor);
      } catch (error) {
        this.applyReference(null);
        this.showMessage(this.elements.generationStatus, errorMessage(error), true);
      } finally {
        this.setGenerating(false);
      }
    }

    async cancel() {
      this.elements.cancel.disabled = true;
      try { await this.bridge.cancelAvatarGeneration(); }
      finally { this.showMessage(this.elements.generationStatus, 'Cancelling after the current request stops…'); }
    }

    async activate(descriptor) {
      try {
        const activated = await this.bridge.activateAvatar(descriptor?.id || 'bundled');
        await this.onActivate(activated);
        this.activeAvatarId = activated?.id || 'bundled';
        this.elements.library.value = activated?.id || 'bundled';
        this.updateLibraryActions();
        this.showMessage(this.elements.libraryStatus, `${activated?.name || 'Built-in avatar'} is now active.`);
      } catch (error) {
        this.showMessage(this.elements.libraryStatus, errorMessage(error), true);
      }
    }

    async refreshLibrary() {
      if (!this.supported()) return;
      const [avatars, active] = await Promise.all([
        this.bridge.listGeneratedAvatars(),
        this.bridge.getActiveAvatar()
      ]);
      const options = [new Option('Built-in avatar', 'bundled')];
      for (const avatar of avatars) {
        const suffix = avatar.mappingStatus === 'needs-review' ? ' · mapping review' : '';
        options.push(new Option(avatar.name + suffix, avatar.id));
      }
      this.elements.library.replaceChildren(...options);
      this.activeAvatarId = active?.id || 'bundled';
      this.elements.library.value = active?.id || 'bundled';
      this.updateLibraryActions();
    }

    bindEvents() {
      this.elements.saveKey.addEventListener('click', async () => {
        try { await this.saveKey(); }
        catch (error) { this.showMessage(this.elements.keyMessage, errorMessage(error), true); }
      });
      this.elements.testKey.addEventListener('click', () => void this.testKey());
      this.elements.removeKey.addEventListener('click', () => void this.removeKey());
      this.elements.selectReference.addEventListener('click', () => void this.selectReference());
      this.elements.clearReference.addEventListener('click', () => void this.clearReference());
      this.elements.generate.addEventListener('click', () => void this.generate());
      this.elements.cancel.addEventListener('click', () => void this.cancel());
      this.elements.activateGenerated.addEventListener('click', () => {
        if (this.generatedAvatar) void this.activate(this.generatedAvatar);
      });
      this.elements.editGeneratedMapping.addEventListener('click', () => {
        if (this.generatedAvatar) void this.openMapping(this.generatedAvatar);
      });
      this.elements.library.addEventListener('change', () => this.updateLibraryActions());
      this.elements.activateLibrary.addEventListener('click', () => {
        const id = this.elements.library.value;
        if (id === 'bundled') void this.activate(null);
        else void this.bridge.listGeneratedAvatars().then(avatars => this.activate(avatars.find(avatar => avatar.id === id)));
      });
      this.elements.editLibraryMapping.addEventListener('click', () => {
        void this.openSelectedLibraryMapping().catch(error => {
          this.showMessage(this.elements.libraryStatus, errorMessage(error), true);
        });
      });
    }

    async initialize() {
      this.bindEvents();
      if (!this.supported()) {
        this.elements.creator.open = true;
        this.elements.keyStatus.textContent = 'Desktop app required';
        this.showMessage(this.elements.keyMessage, 'Avatar creation is available in the Electron desktop app.');
        for (const element of this.elements.creator.querySelectorAll('button, input, select')) element.disabled = true;
        return;
      }
      this.unsubscribeProgress = this.bridge.onAvatarGenerationProgress(progress => this.handleProgress(progress));
      await Promise.all([this.refreshKeyStatus(), this.refreshLibrary()]);
      this.updateAvailability();
    }

    dispose() {
      this.unsubscribeProgress?.();
      this.unsubscribeProgress = null;
      clearInterval(this.elapsedTimer);
      this.elapsedTimer = null;
    }
  }

  return { AvatarGeneratorView };
});
