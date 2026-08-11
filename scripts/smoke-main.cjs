const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');

const temporaryUserData = fsSync.mkdtempSync(path.join(os.tmpdir(), 'chat-animator-smoke-'));
fsSync.writeFileSync(path.join(temporaryUserData, 'facial-fit.json'), JSON.stringify({
  version: 1,
  avatarId: 'avatar-msm2gwtq',
  offsets: { eyes: { x: 0.01, y: 0 } },
  settings: { sensitivity: '3', smoothing: '0.1', source: 'loopback' }
}));
process.env.CHAT_ANIMATOR_USER_DATA_PATH = temporaryUserData;
process.env.CHAT_ANIMATOR_IMPORT_ONLY = '1';
const {
  createAvatarStudioWindow,
  createWindow,
  registerCaptureHandler,
  registerIpcHandlers
} = require('../main');

app.disableHardwareAcceleration();

async function waitForReady(win) {
  await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      const captureSource = document.getElementById('captureSource');
      const sourcesFinishedLoading = captureSource?.options[0]?.textContent !== 'Loading available targets…';
      if (window.chatAnimatorDebug?.ready && sourcesFinishedLoading) return resolve();
      if (Date.now() - started > 10000) return reject(new Error('Application did not become ready.'));
      setTimeout(check, 100);
    };
    check();
  })`);
}

async function waitForStudioReady(win) {
  await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (window.chatAnimatorStudioDebug?.ready) return resolve();
      if (Date.now() - started > 10000) return reject(new Error('Avatar Studio did not become ready.'));
      setTimeout(check, 100);
    };
    check();
  })`);
}

app.whenReady().then(async () => {
  registerIpcHandlers();
  registerCaptureHandler();
  const win = createWindow({ show: false, width: 1100, height: 900 });
  let studioWin;
  try {
    await new Promise((resolve, reject) => {
      win.webContents.once('did-finish-load', resolve);
      win.webContents.once('did-fail-load', (_event, code, description) => reject(new Error(`${code}: ${description}`)));
    });
    await waitForReady(win);
    await new Promise(resolve => setTimeout(resolve, 100));
    const outputDirectory = path.join(__dirname, '..', 'artifacts');
    await fs.mkdir(outputDirectory, { recursive: true });
    const screenshot = await win.webContents.capturePage();
    await fs.writeFile(path.join(outputDirectory, 'debug-app-desktop.png'), screenshot.toPNG());
    await win.webContents.executeJavaScript(`document.querySelector('.tuning').scrollIntoView({ block: 'center' })`);
    await new Promise(resolve => setTimeout(resolve, 100));
    const tuningScreenshot = await win.webContents.capturePage();
    await fs.writeFile(path.join(outputDirectory, 'debug-app-tuning.png'), tuningScreenshot.toPNG());
    studioWin = createAvatarStudioWindow({ show: false, width: 1440, height: 920 });
    await new Promise((resolve, reject) => {
      studioWin.webContents.once('did-finish-load', resolve);
      studioWin.webContents.once('did-fail-load', (_event, code, description) => reject(new Error(`${code}: ${description}`)));
    });
    await waitForStudioReady(studioWin);
    await new Promise(resolve => setTimeout(resolve, 100));
    const generatorScreenshot = await studioWin.webContents.capturePage();
    await fs.writeFile(path.join(outputDirectory, 'debug-avatar-studio-create.png'), generatorScreenshot.toPNG());
    const feedbackJobId = 'smoke-feedback-job';
    const feedbackEvents = [
      { group: 'base', status: 'ready', message: 'Base portrait is ready.', completed: 1, attempt: 1, maximumAttempts: 1 },
      { group: 'eyes', status: 'ready', message: 'Eyes passed all sprite checks.', completed: 2, attempt: 1, maximumAttempts: 2 },
      { group: 'brows', status: 'retrying', message: 'Eyebrows attempt 1 was rejected because a border entered the safe margin. Retrying only eyebrows.', completed: 2, attempt: 1, maximumAttempts: 2 },
      { group: 'mouth', status: 'working', message: 'Mouth: OpenAI is rendering attempt 1 of 2.', completed: 2, attempt: 1, maximumAttempts: 2 }
    ];
    for (const [index, event] of feedbackEvents.entries()) {
      studioWin.webContents.send('avatar-generation-progress', {
        jobId: feedbackJobId,
        total: 5,
        elapsedMilliseconds: 42000 + (index * 1000),
        ...event
      });
    }
    await studioWin.webContents.executeJavaScript(`document.getElementById('generationProgressWrap').scrollIntoView({ block: 'center' })`);
    await new Promise(resolve => setTimeout(resolve, 100));
    const feedbackScreenshot = await studioWin.webContents.capturePage();
    await fs.writeFile(path.join(outputDirectory, 'debug-avatar-studio-progress.png'), feedbackScreenshot.toPNG());
    const bundledManifest = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'avatar', 'avatar.json'), 'utf8'));
    await studioWin.webContents.executeJavaScript(`window.chatAnimatorStudioDebug.openSpriteMapper({
      id: 'smoke-mapper',
      name: 'Mapper smoke avatar',
      manifest: ${JSON.stringify(bundledManifest)},
      baseUrl: 'avatar/',
      mappingStatus: 'needs-review',
      mappingWarnings: [{
        kind: 'brows',
        state: 'neutral',
        code: 'extra-content',
        message: 'Neutral may include a border or label. Adjust its crop before using the avatar.'
      }]
    })`);
    await new Promise(resolve => setTimeout(resolve, 200));
    await studioWin.webContents.executeJavaScript(`(() => {
      const tool = document.getElementById('spriteSheetTool');
      tool.value = 'erase';
      tool.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('spriteMapper').scrollIntoView({ block: 'start' });
    })()`);
    await new Promise(resolve => setTimeout(resolve, 100));
    const mapperScreenshot = await studioWin.webContents.capturePage();
    await fs.writeFile(path.join(outputDirectory, 'debug-avatar-studio-refine.png'), mapperScreenshot.toPNG());
    win.setSize(780, 900);
    await new Promise(resolve => setTimeout(resolve, 100));
    const result = await win.webContents.executeJavaScript(`(async () => {
      const initial = await window.chatAnimator.loadFacialFit('avatar-msm2gwtq');
      const first = await window.chatAnimator.saveFacialFit({
        ...initial,
        avatarId: 'smoke-avatar',
        offsets: { ...initial.offsets, eyes: { x: 0.125, y: -0.25 } }
      });
      const second = await window.chatAnimator.saveFacialFit({
        ...first,
        settings: { ...first.settings, sensitivity: '999' }
      });
      const loaded = await window.chatAnimator.loadFacialFit();
      const originalAfterOtherSave = await window.chatAnimator.loadFacialFit('avatar-msm2gwtq');
      const horizontalOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const audioControlElements = [...document.querySelectorAll('.control-fields label, .control-actions button')]
        .filter(element => !element.hidden && element.getClientRects().length > 0);
      const audioControlRects = audioControlElements.map(element => element.getBoundingClientRect());
      const audioControlsOverlap = audioControlRects.some((first, firstIndex) => audioControlRects.some((second, secondIndex) => (
        secondIndex > firstIndex
        && first.left < second.right
        && first.right > second.left
        && first.top < second.bottom
        && first.bottom > second.top
      )));
      const audioControlsOverflow = document.querySelector('.controls').scrollWidth
        - document.querySelector('.controls').clientWidth;
      const studioLaunchVisible = !document.getElementById('openAvatarStudio').closest('section').hidden;
      const tuningControlIds = [...document.querySelectorAll('.tuning input')].map(element => element.id);
      const geometryControlsRemoved = !['blinkRate', 'scaleTarget', 'featureScaleX', 'featureScaleY', 'dragTarget', 'saveLayout', 'resetLayout']
        .some(id => document.getElementById(id));
      const sources = await window.chatAnimator.listCaptureSources();
      if (sources[0]) await window.chatAnimator.selectCaptureSource(sources[0].id);

      const sourceControl = document.getElementById('source');
      const startButton = document.getElementById('start');
      const targetField = document.getElementById('captureSourceField');
      const loopbackWithoutTargetDisabled = startButton.disabled;
      sourceControl.value = 'input';
      sourceControl.dispatchEvent(new Event('change'));
      const inputCanStart = !startButton.disabled && targetField.hidden;
      const offsetsBeforeAvatarFraming = JSON.stringify(window.chatAnimatorDebug.getState().fit.offsets);
      document.getElementById('cleanMode').click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      document.querySelector('.face-wrap').dispatchEvent(new WheelEvent('wheel', {
        deltaY: -100,
        bubbles: true,
        cancelable: true
      }));
      const framedFit = window.chatAnimatorDebug.getState().fit;
      const avatarFramingChanged = framedFit.avatarView.x > 0 && framedFit.avatarView.scale > 1;
      const featureOffsetsUnchanged = JSON.stringify(framedFit.offsets) === offsetsBeforeAvatarFraming;
      document.getElementById('exitCleanMode').click();
      return {
        initial,
        first,
        second,
        loaded,
        originalAfterOtherSave,
        horizontalOverflow,
        audioControlsOverlap,
        audioControlsOverflow,
        studioLaunchVisible,
        tuningControlIds,
        geometryControlsRemoved,
        sourceCount: sources.length,
        loopbackWithoutTargetDisabled,
        inputCanStart,
        avatarFramingChanged,
        featureOffsetsUnchanged
      };
    })()`);
    const studioResult = await studioWin.webContents.executeJavaScript(`(async () => {
      const keyStatus = await window.chatAnimator.getOpenAIKeyStatus();
      const generatedAvatars = await window.chatAnimator.listGeneratedAvatars();
      const activeAvatar = await window.chatAnimator.getActiveAvatar();
      const generationStageCount = document.querySelectorAll('[data-generation-group]').length;
      const defaultRetryLimit = document.getElementById('avatarGenerationRetries').value;
      const horizontalOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const studioState = window.chatAnimatorStudioDebug.getState();
      const mapperStateCount = document.getElementById('spriteMapperState').options.length;
      const mapperCanvasReady = document.getElementById('spriteSheetCanvas').width > 0;
      const mapperTool = document.getElementById('spriteSheetTool');
      mapperTool.value = 'erase';
      mapperTool.dispatchEvent(new Event('change', { bubbles: true }));
      const sheetCanvas = document.getElementById('spriteSheetCanvas');
      const sheetRect = sheetCanvas.getBoundingClientRect();
      sheetCanvas.dispatchEvent(new PointerEvent('pointerdown', {
        clientX: sheetRect.left + (sheetRect.width / 2),
        clientY: sheetRect.top + (sheetRect.height / 2),
        pointerId: 7,
        buttons: 1,
        bubbles: true,
        cancelable: true
      }));
      sheetCanvas.dispatchEvent(new PointerEvent('pointerup', {
        clientX: sheetRect.left + (sheetRect.width / 2),
        clientY: sheetRect.top + (sheetRect.height / 2),
        pointerId: 7,
        bubbles: true,
        cancelable: true
      }));
      const mapperAfterErase = window.chatAnimatorStudioDebug.getSpriteMapperState();
      const layerScale = document.getElementById('spriteLayerScale');
      layerScale.value = '1.2';
      layerScale.dispatchEvent(new Event('input', { bubbles: true }));
      const mapperAfterScale = window.chatAnimatorStudioDebug.getSpriteMapperState();
      const previewCanvas = document.getElementById('spriteFacePreviewCanvas');
      const previewRect = previewCanvas.getBoundingClientRect();
      const layout = mapperAfterScale.layout;
      const startX = previewRect.left + ((layout.x + (layout.width / 2)) * previewRect.width);
      const startY = previewRect.top + ((layout.y + (layout.height / 2)) * previewRect.height);
      previewCanvas.dispatchEvent(new PointerEvent('pointerdown', {
        clientX: startX,
        clientY: startY,
        pointerId: 8,
        buttons: 1,
        bubbles: true,
        cancelable: true
      }));
      previewCanvas.dispatchEvent(new PointerEvent('pointermove', {
        clientX: startX + 18,
        clientY: startY + 12,
        pointerId: 8,
        buttons: 1,
        bubbles: true,
        cancelable: true
      }));
      previewCanvas.dispatchEvent(new PointerEvent('pointerup', {
        clientX: startX + 18,
        clientY: startY + 12,
        pointerId: 8,
        bubbles: true,
        cancelable: true
      }));
      const mapperAfterDrag = window.chatAnimatorStudioDebug.getSpriteMapperState();
      const stateSelect = document.getElementById('spriteMapperState');
      const firstState = mapperAfterDrag.state;
      const secondState = [...stateSelect.options].map(option => option.value).find(value => value !== firstState);
      stateSelect.value = secondState;
      stateSelect.dispatchEvent(new Event('change', { bubbles: true }));
      const mapperOtherStateBeforeScale = window.chatAnimatorStudioDebug.getSpriteMapperState();
      layerScale.value = '0.8';
      layerScale.dispatchEvent(new Event('input', { bubbles: true }));
      const mapperOtherStateAfterScale = window.chatAnimatorStudioDebug.getSpriteMapperState();
      stateSelect.value = firstState;
      stateSelect.dispatchEvent(new Event('change', { bubbles: true }));
      const mapperFirstStateRestored = window.chatAnimatorStudioDebug.getSpriteMapperState();
      return {
        keyStatus,
        generatedAvatarCount: generatedAvatars.length,
        activeAvatar,
        generationStageCount,
        defaultRetryLimit,
        horizontalOverflow,
        studioState,
        mapperStateCount,
        mapperCanvasReady,
        mapperAfterErase,
        mapperAfterScale,
        mapperAfterDrag,
        mapperOtherStateBeforeScale,
        mapperOtherStateAfterScale,
        mapperFirstStateRestored
      };
    })()`);
    if (result.loaded.offsets.eyes.x !== 0.125 || result.loaded.offsets.eyes.y !== -0.25) {
      throw new Error('Saved facial offsets did not round-trip through the preload bridge.');
    }
    if (result.initial.version !== 2 || result.initial.settings.sensitivity !== '1'
      || result.initial.settings.smoothing !== '0.45' || result.initial.settings.articulation !== '1') {
      throw new Error('Legacy audio tuning did not migrate to the refined response defaults.');
    }
    if (result.second.settings.sensitivity !== '6') {
      throw new Error('Facial-fit validation did not clamp an invalid setting.');
    }
    if (result.originalAfterOtherSave.offsets.eyes.x !== 0.01) {
      throw new Error('Switching avatars did not preserve the original avatar-specific facial geometry.');
    }
    if (studioResult.keyStatus.configured || studioResult.generatedAvatarCount !== 0 || studioResult.activeAvatar !== null) {
      throw new Error('Avatar generation settings did not initialize to a safe empty state.');
    }
    if (studioResult.generationStageCount !== 5 || studioResult.defaultRetryLimit !== '1') {
      throw new Error('Detailed generation feedback or the safe retry default did not initialize.');
    }
    if (result.horizontalOverflow > 1 || studioResult.horizontalOverflow > 1) {
      throw new Error(`The main app or Avatar Studio caused horizontal page overflow.`);
    }
    if (result.audioControlsOverlap || result.audioControlsOverflow > 1) {
      throw new Error('The responsive audio controls overlap or overflow at a narrow supported window size.');
    }
    if (!result.studioLaunchVisible) throw new Error('The dedicated Avatar Studio launch control is unavailable.');
    if (result.tuningControlIds.join(',') !== 'sensitivity,smoothing,articulation' || !result.geometryControlsRemoved) {
      throw new Error('The main window still exposes avatar geometry controls that belong in Avatar Studio.');
    }
    if (!studioResult.studioState.mapperVisible || studioResult.studioState.activeTab !== 'refine'
      || studioResult.studioState.previewWidth < 900
      || studioResult.mapperStateCount !== 6 || !studioResult.mapperCanvasReady) {
      throw new Error('The full-sheet sprite mapping studio did not initialize correctly.');
    }
    if (studioResult.mapperAfterErase.eraseStrokeCount !== 1 || !studioResult.mapperAfterErase.dirty) {
      throw new Error('The feathered sprite cleanup brush did not record an edit.');
    }
    if (Math.abs(studioResult.mapperAfterScale.layerScale - 1.2) > 0.001
      || studioResult.mapperAfterDrag.layout.x <= studioResult.mapperAfterScale.layout.x
      || studioResult.mapperAfterDrag.layout.y <= studioResult.mapperAfterScale.layout.y) {
      throw new Error('Live preview layer scaling or direct dragging did not update the mapping.');
    }
    if (Math.abs(studioResult.mapperOtherStateBeforeScale.layerScale - 1) > 0.001
      || Math.abs(studioResult.mapperOtherStateAfterScale.layerScale - 0.8) > 0.001
      || Math.abs(studioResult.mapperFirstStateRestored.layerScale - 1.2) > 0.001
      || studioResult.mapperOtherStateAfterScale.state === studioResult.mapperFirstStateRestored.state) {
      throw new Error('Feature transforms leaked between facial states.');
    }
    if (!result.loopbackWithoutTargetDisabled || !result.inputCanStart) {
      throw new Error('Audio-source controls entered an invalid availability state.');
    }
    if (!result.avatarFramingChanged || !result.featureOffsetsUnchanged) {
      throw new Error('Avatar-only framing changed facial-feature geometry or ignored pan/zoom input.');
    }
    console.log(`Main-process smoke test passed (${result.sourceCount} capture targets discovered).`);
  } finally {
    if (studioWin && !studioWin.isDestroyed()) studioWin.destroy();
    win.destroy();
    await fs.rm(temporaryUserData, { recursive: true, force: true });
    app.quit();
  }
}).catch(async error => {
  console.error(error);
  await fs.rm(temporaryUserData, { recursive: true, force: true });
  app.exit(1);
});
