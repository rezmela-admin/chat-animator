(function startChatAnimator() {
  'use strict';

  const $ = id => document.getElementById(id);
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const schema = window.ChatAnimatorFit;
  const {
    FitStore,
    AvatarRenderer,
    AudioAnalyzer,
    MouthExpressionController,
    AmbientExpressionScheduler
  } = window.ChatAnimatorModules;

  const elements = {
    avatar: document.querySelector('.avatar'),
    faceWrap: document.querySelector('.face-wrap'),
    avatarBase: $('avatarBase'),
    featureGroup: $('featureGroup'),
    sprites: {
      brows: $('browsSprite'),
      eyes: $('eyesSprite'),
      mouth: $('mouthSprite')
    },
    status: $('status'),
    sourceLabel: $('sourceLabel'),
    source: $('source'),
    captureSourceField: $('captureSourceField'),
    captureSource: $('captureSource'),
    refreshSources: $('refreshSources'),
    start: $('start'),
    stop: $('stop'),
    levelMeter: $('levelMeter'),
    levelBar: $('levelBar'),
    levelText: $('levelText'),
    sensitivity: $('sensitivity'),
    smoothing: $('smoothing'),
    articulation: $('articulation'),
    blinkRate: $('blinkRate'),
    scaleTarget: $('scaleTarget'),
    featureScaleX: $('featureScaleX'),
    featureScaleY: $('featureScaleY'),
    dragTarget: $('dragTarget'),
    saveLayout: $('saveLayout'),
    resetLayout: $('resetLayout'),
    saveStatus: $('saveStatus'),
    openAvatarStudio: $('openAvatarStudio'),
    cleanMode: $('cleanMode'),
    exitCleanMode: $('exitCleanMode')
  };

  const renderer = new AvatarRenderer({
    avatar: elements.avatar,
    baseImage: elements.avatarBase,
    featureGroup: elements.featureGroup,
    sprites: elements.sprites
  });
  const store = new FitStore(window.chatAnimator, schema);
  const analyzer = new AudioAnalyzer(window.AudioContext || window.webkitAudioContext);
  const mouth = new MouthExpressionController();
  const ambient = new AmbientExpressionScheduler({
    setEyes: state => renderer.setState('eyes', state),
    setBrows: state => renderer.setState('brows', state),
    getBlinkRate: () => elements.blinkRate.value
  });
  let fit = schema.normalizeFit({});
  let avatarId = null;
  let lifecycleState = 'booting';
  let operationGeneration = 0;
  let stream = null;
  let animationFrame = null;
  let fitSaveTimer = null;
  let saveMessageTimer = null;
  let unsubscribeActiveAvatarChanged = null;
  let dragging = null;
  let lastMeterPercent = -1;
  let lastMeterPaint = 0;
  let captureSourcesReady = false;

  const statusLabels = {
    booting: 'LOADING',
    idle: 'READY',
    starting: 'CONNECTING',
    listening: 'LISTENING',
    stopping: 'STOPPING',
    error: 'NEEDS ATTENTION'
  };

  function setLifecycleState(next) {
    lifecycleState = next;
    elements.status.textContent = statusLabels[next];
    elements.status.className = `status ${next}`;
    updateControlAvailability();
  }

  function updateControlAvailability() {
    const busy = lifecycleState === 'booting' || lifecycleState === 'starting' || lifecycleState === 'stopping';
    const active = lifecycleState === 'listening';
    const loopbackNeedsTarget = elements.source.value === 'loopback' && !elements.captureSource.value;
    elements.start.disabled = busy || active || loopbackNeedsTarget;
    elements.stop.disabled = lifecycleState !== 'starting' && !active;
    elements.source.disabled = busy || active;
    elements.captureSource.disabled = busy || active || !captureSourcesReady;
    elements.refreshSources.disabled = busy || active || elements.source.value !== 'loopback';
  }

  function selectedSourceName() {
    if (elements.source.value === 'input') return 'Default audio input';
    return elements.captureSource.selectedOptions[0]?.textContent || 'System / shared app audio';
  }

  function showReadyMessage() {
    elements.sourceLabel.textContent = elements.source.value === 'input'
      ? 'Default audio input · ready'
      : (elements.captureSource.value
        ? `${selectedSourceName()} · ready to capture`
        : 'Choose a capture target, then start listening.');
  }

  function currentSettings() {
    return {
      sensitivity: elements.sensitivity.value,
      smoothing: elements.smoothing.value,
      articulation: elements.articulation.value,
      blinkRate: elements.blinkRate.value,
      source: elements.source.value,
      scaleTarget: elements.scaleTarget.value,
      dragTarget: elements.dragTarget.value
    };
  }

  function currentFit() {
    return {
      version: schema.SCHEMA_VERSION,
      avatarId,
      offsets: fit.offsets,
      featureScales: fit.featureScales,
      avatarView: fit.avatarView,
      settings: currentSettings()
    };
  }

  function showSaveMessage(message, isError = false) {
    clearTimeout(saveMessageTimer);
    elements.saveStatus.textContent = message;
    elements.saveStatus.classList.toggle('save-error', isError);
    saveMessageTimer = setTimeout(() => {
      elements.saveStatus.textContent = '';
      elements.saveStatus.classList.remove('save-error');
    }, 2200);
  }

  async function saveFit({ announce = false } = {}) {
    try {
      fit = await store.save(currentFit(), avatarId);
      renderer.setFit(fit);
      if (announce) showSaveMessage('Saved');
    } catch (error) {
      console.error('Could not save facial fit:', error);
      showSaveMessage('Could not save', true);
    }
  }

  function queueFitSave() {
    clearTimeout(fitSaveTimer);
    fitSaveTimer = setTimeout(() => void saveFit(), 350);
  }

  function applySettings(settings) {
    for (const key of ['sensitivity', 'smoothing', 'articulation', 'blinkRate', 'source', 'scaleTarget', 'dragTarget']) {
      elements[key].value = settings[key];
    }
    updateSettingOutputs();
    syncScaleControls();
    updateCaptureSourceVisibility();
  }

  function updateSettingOutputs() {
    $('sensitivityOut').textContent = `${Number(elements.sensitivity.value).toFixed(2)}×`;
    $('smoothingOut').textContent = Number(elements.smoothing.value).toFixed(2);
    $('articulationOut').textContent = `${Number(elements.articulation.value).toFixed(2)}×`;
    $('blinkRateOut').textContent = `${Number(elements.blinkRate.value).toFixed(1)}s`;
  }

  function selectedScaleKinds() {
    return elements.scaleTarget.value === 'all' ? schema.FEATURE_KINDS : [elements.scaleTarget.value];
  }

  function syncScaleControls() {
    const kinds = selectedScaleKinds();
    const xValues = kinds.map(kind => fit.featureScales[kind].x);
    const yValues = kinds.map(kind => fit.featureScales[kind].y);
    elements.featureScaleX.value = xValues[0];
    elements.featureScaleY.value = yValues[0];
    $('featureScaleXOut').textContent = xValues.every(value => value === xValues[0])
      ? `${Number(xValues[0]).toFixed(2)}×`
      : 'mixed';
    $('featureScaleYOut').textContent = yValues.every(value => value === yValues[0])
      ? `${Number(yValues[0]).toFixed(2)}×`
      : 'mixed';
  }

  function updateCaptureSourceVisibility() {
    const usesLoopback = elements.source.value === 'loopback';
    elements.captureSourceField.hidden = !usesLoopback;
    elements.refreshSources.hidden = !usesLoopback;
    updateControlAvailability();
    if (lifecycleState !== 'listening') showReadyMessage();
  }

  async function refreshCaptureSources() {
    const previousId = elements.captureSource.value;
    captureSourcesReady = false;
    elements.captureSource.replaceChildren(new Option('Loading available targets…', ''));
    updateControlAvailability();

    if (!window.chatAnimator?.listCaptureSources) {
      elements.captureSource.replaceChildren(new Option('Available in the desktop app', ''));
      elements.sourceLabel.textContent = 'Capture target selection is unavailable in this preview.';
      return;
    }

    try {
      const sources = await window.chatAnimator.listCaptureSources();
      const options = [new Option('Choose a screen or app window…', '')];
      for (const source of sources) options.push(new Option(source.name, source.id));
      elements.captureSource.replaceChildren(...options);
      if (sources.some(source => source.id === previousId)) elements.captureSource.value = previousId;
      captureSourcesReady = true;
      showReadyMessage();
    } catch (error) {
      console.error('Could not list capture targets:', error);
      elements.captureSource.replaceChildren(new Option('Could not load capture targets', ''));
      elements.sourceLabel.textContent = 'Could not load capture targets. Try refreshing.';
    } finally {
      updateControlAvailability();
    }
  }

  async function acquireStream() {
    if (elements.source.value === 'input') {
      return navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    }
    const sourceId = elements.captureSource.value;
    if (!sourceId) throw new Error('Choose a screen or app window first.');
    if (!window.chatAnimator?.selectCaptureSource) throw new Error('Capture selection is unavailable.');
    await window.chatAnimator.selectCaptureSource(sourceId);
    return navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  }

  function paintMeter(level, now = performance.now(), force = false) {
    const percent = Math.round(Math.min(1, Math.max(0, level)) * 100);
    if (!force && percent === lastMeterPercent && now - lastMeterPaint < 80) return;
    if (!force && now - lastMeterPaint < 80) return;
    lastMeterPercent = percent;
    lastMeterPaint = now;
    elements.levelBar.style.transform = `scaleX(${percent / 100})`;
    elements.levelText.textContent = `${percent}%`;
    elements.levelMeter.setAttribute('aria-valuenow', String(percent));
  }

  function animate(generation, now) {
    if (generation !== operationGeneration || lifecycleState !== 'listening') return;
    const metrics = analyzer.sample(elements.sensitivity.value, elements.smoothing.value);
    if (metrics) {
      const expression = mouth.update(metrics, now, elements.articulation.value);
      if (expression.changed) renderer.setState('mouth', expression.state);
      renderer.setMouthAnimation(expression.scaleX, expression.scaleY);
      paintMeter(metrics.level, now);
      if (metrics.signalChanged) {
        elements.sourceLabel.textContent = `${selectedSourceName()} · audio connected`;
      } else if (metrics.calibrationComplete && !metrics.signalDetected) {
        elements.sourceLabel.textContent = `${selectedSourceName()} · waiting for signal`;
      }
    }
    animationFrame = requestAnimationFrame(nextNow => animate(generation, nextNow));
  }

  async function startListening() {
    if (!['idle', 'error'].includes(lifecycleState)) return;
    const generation = ++operationGeneration;
    setLifecycleState('starting');
    elements.sourceLabel.textContent = `${selectedSourceName()} · connecting…`;

    let pendingStream;
    try {
      pendingStream = await acquireStream();
      if (generation !== operationGeneration) {
        pendingStream.getTracks().forEach(track => track.stop());
        return;
      }
      if (!pendingStream.getAudioTracks().length) {
        throw new Error('No audio was captured. Make sure the selected target is playing audio.');
      }

      stream = pendingStream;
      const activeStream = stream;
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          if (stream === activeStream && lifecycleState === 'listening') {
            void stopListening('Capture ended. Choose a target and start again.', true);
          }
        }, { once: true });
      }

      await analyzer.start(stream, { mode: elements.source.value });
      if (generation !== operationGeneration) {
        stream = null;
        pendingStream.getTracks().forEach(track => track.stop());
        await analyzer.stop();
        return;
      }

      mouth.reset();
      renderer.resetExpressions();
      ambient.start();
      setLifecycleState('listening');
      elements.sourceLabel.textContent = elements.source.value === 'input'
        ? `${selectedSourceName()} · calibrating background level…`
        : `${selectedSourceName()} · waiting for audio…`;
      animationFrame = requestAnimationFrame(now => animate(generation, now));
    } catch (error) {
      pendingStream?.getTracks().forEach(track => track.stop());
      if (generation !== operationGeneration) return;
      stream = null;
      await analyzer.stop();
      renderer.resetExpressions();
      paintMeter(0, performance.now(), true);
      setLifecycleState('error');
      elements.sourceLabel.textContent = error?.message || 'Could not start audio capture.';
      console.error('Could not start audio capture:', error);
    }
  }

  async function stopListening(message, unexpected = false) {
    if (lifecycleState === 'idle' && !stream) return;
    ++operationGeneration;
    setLifecycleState('stopping');
    if (animationFrame !== null) cancelAnimationFrame(animationFrame);
    animationFrame = null;
    ambient.stop();
    const activeStream = stream;
    stream = null;
    activeStream?.getTracks().forEach(track => track.stop());
    await analyzer.stop();
    mouth.reset();
    renderer.resetExpressions();
    paintMeter(0, performance.now(), true);
    setLifecycleState(unexpected ? 'error' : 'idle');
    if (message) elements.sourceLabel.textContent = message;
    else showReadyMessage();
  }

  function updateScale(axis) {
    const control = axis === 'x' ? elements.featureScaleX : elements.featureScaleY;
    for (const kind of selectedScaleKinds()) fit.featureScales[kind][axis] = Number(control.value);
    syncScaleControls();
    renderer.setFit(fit);
    queueFitSave();
  }

  function dragKinds(target = elements.dragTarget.value) {
    return target === 'all' ? schema.FEATURE_KINDS : [target];
  }

  function isCleanMode() {
    return document.body.classList.contains('clean-mode');
  }

  function applyAvatarView() {
    const view = fit.avatarView;
    elements.avatar.style.setProperty('--avatar-pan-x', `${view.x * window.innerWidth}px`);
    elements.avatar.style.setProperty('--avatar-pan-y', `${view.y * window.innerHeight}px`);
    elements.avatar.style.setProperty('--avatar-view-scale', String(view.scale));
  }

  function setAvatarScale(scale) {
    fit.avatarView.scale = clamp(scale, 0.5, 3);
    applyAvatarView();
    queueFitSave();
  }

  function beginDrag(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    elements.featureGroup.focus({ preventScroll: true });
    dragging = isCleanMode()
      ? {
        mode: 'avatar',
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        avatarView: structuredClone(fit.avatarView)
      }
      : {
        mode: 'features',
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        target: elements.dragTarget.value,
        offsets: structuredClone(fit.offsets)
      };
    elements.faceWrap.setPointerCapture(event.pointerId);
    elements.avatar.classList.add('dragging');
  }

  function moveDrag(event) {
    if (!dragging || dragging.pointerId !== event.pointerId) return;
    if (dragging.mode === 'avatar') {
      fit.avatarView.x = clamp(dragging.avatarView.x + (event.clientX - dragging.x) / window.innerWidth, -2, 2);
      fit.avatarView.y = clamp(dragging.avatarView.y + (event.clientY - dragging.y) / window.innerHeight, -2, 2);
      applyAvatarView();
      return;
    }
    const deltaX = (event.clientX - dragging.x) / elements.avatar.clientWidth;
    const deltaY = (event.clientY - dragging.y) / elements.avatar.clientHeight;
    for (const kind of dragKinds(dragging.target)) {
      fit.offsets[kind].x = dragging.offsets[kind].x + deltaX;
      fit.offsets[kind].y = dragging.offsets[kind].y + deltaY;
    }
    renderer.setFit(fit);
  }

  function finishDrag(event) {
    if (!dragging || (event.pointerId !== undefined && dragging.pointerId !== event.pointerId)) return;
    if (elements.faceWrap.hasPointerCapture(dragging.pointerId)) {
      elements.faceWrap.releasePointerCapture(dragging.pointerId);
    }
    dragging = null;
    elements.avatar.classList.remove('dragging');
    queueFitSave();
  }

  function moveWithKeyboard(event) {
    if (isCleanMode()) return;
    const directions = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1]
    };
    const direction = directions[event.key];
    if (!direction) return;
    event.preventDefault();
    const pixels = event.shiftKey ? 10 : 1;
    for (const kind of dragKinds()) {
      fit.offsets[kind].x += direction[0] * pixels / elements.avatar.clientWidth;
      fit.offsets[kind].y += direction[1] * pixels / elements.avatar.clientHeight;
    }
    renderer.setFit(fit);
    queueFitSave();
  }

  function adjustAvatarViewWithKeyboard(event) {
    if (!isCleanMode()) return;
    const directions = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1]
    };
    const direction = directions[event.key];
    if (direction) {
      event.preventDefault();
      const pixels = event.shiftKey ? 20 : 4;
      fit.avatarView.x = clamp(fit.avatarView.x + direction[0] * pixels / window.innerWidth, -2, 2);
      fit.avatarView.y = clamp(fit.avatarView.y + direction[1] * pixels / window.innerHeight, -2, 2);
      applyAvatarView();
      queueFitSave();
      return;
    }
    if (['+', '=', 'Add'].includes(event.key)) {
      event.preventDefault();
      setAvatarScale(fit.avatarView.scale + 0.05);
    } else if (['-', '_', 'Subtract'].includes(event.key)) {
      event.preventDefault();
      setAvatarScale(fit.avatarView.scale - 0.05);
    }
  }

  function zoomAvatar(event) {
    if (!isCleanMode()) return;
    event.preventDefault();
    setAvatarScale(fit.avatarView.scale * Math.exp(-event.deltaY * 0.001));
  }

  function resetAvatarView() {
    if (!isCleanMode()) return;
    fit.avatarView = { x: 0, y: 0, scale: 1 };
    applyAvatarView();
    queueFitSave();
  }

  async function loadAvatarPackage(descriptor) {
    clearTimeout(fitSaveTimer);
    if (avatarId) await saveFit();
    const avatar = await renderer.load(descriptor || 'avatar/avatar.json');
    avatarId = avatar.avatarId;
    try {
      fit = await store.load(avatarId);
    } catch (error) {
      console.error('Could not load the fit for the selected avatar:', error);
      fit = schema.normalizeFit({ settings: currentSettings() }, { avatarId });
    }
    renderer.setFit(fit);
    renderer.resetExpressions();
    applyAvatarView();
    applySettings(fit.settings);
    try { await elements.avatarBase.decode(); } catch {}
    return avatar;
  }

  function setCleanMode(enabled) {
    document.body.classList.toggle('clean-mode', enabled);
    elements.cleanMode.textContent = enabled ? 'Show controls' : 'Avatar-only mode';
    elements.featureGroup.setAttribute('aria-label', enabled
      ? 'Avatar framing. Drag to reposition the whole avatar, use the mouse wheel or plus and minus keys to resize.'
      : 'Avatar features. Drag to reposition the selected feature, or use the arrow keys for precise movement.');
    applyAvatarView();
    if (!enabled) elements.cleanMode.focus();
  }

  function bindEvents() {
    elements.start.addEventListener('click', () => void startListening());
    elements.stop.addEventListener('click', () => void stopListening());
    elements.refreshSources.addEventListener('click', () => void refreshCaptureSources());
    elements.captureSource.addEventListener('change', () => {
      showReadyMessage();
      updateControlAvailability();
    });
    elements.source.addEventListener('change', () => {
      updateCaptureSourceVisibility();
      if (elements.source.value === 'loopback' && !captureSourcesReady) void refreshCaptureSources();
      queueFitSave();
    });

    elements.sensitivity.addEventListener('input', () => { updateSettingOutputs(); queueFitSave(); });
    elements.smoothing.addEventListener('input', () => { updateSettingOutputs(); queueFitSave(); });
    elements.articulation.addEventListener('input', () => { updateSettingOutputs(); queueFitSave(); });
    elements.blinkRate.addEventListener('input', () => {
      updateSettingOutputs();
      if (lifecycleState === 'listening') ambient.restart();
      queueFitSave();
    });
    elements.scaleTarget.addEventListener('change', () => { syncScaleControls(); queueFitSave(); });
    elements.dragTarget.addEventListener('change', queueFitSave);
    elements.featureScaleX.addEventListener('input', () => updateScale('x'));
    elements.featureScaleY.addEventListener('input', () => updateScale('y'));

    elements.faceWrap.addEventListener('pointerdown', beginDrag);
    elements.faceWrap.addEventListener('pointermove', moveDrag);
    elements.faceWrap.addEventListener('pointerup', finishDrag);
    elements.faceWrap.addEventListener('pointercancel', finishDrag);
    elements.faceWrap.addEventListener('wheel', zoomAvatar, { passive: false });
    elements.faceWrap.addEventListener('dblclick', resetAvatarView);
    elements.featureGroup.addEventListener('keydown', moveWithKeyboard);

    elements.saveLayout.addEventListener('click', () => void saveFit({ announce: true }));
    elements.resetLayout.addEventListener('click', async () => {
      const settings = currentSettings();
      fit = schema.normalizeFit({ version: schema.SCHEMA_VERSION, settings }, { avatarId });
      renderer.setFit(fit);
      applyAvatarView();
      syncScaleControls();
      await saveFit();
      showSaveMessage('Reset and saved');
    });
    elements.openAvatarStudio.addEventListener('click', () => {
      if (!window.chatAnimator?.openAvatarStudio) {
        showSaveMessage('Avatar Studio is available in the desktop app.', true);
        return;
      }
      void window.chatAnimator.openAvatarStudio().catch(error => {
        showSaveMessage(String(error?.message || error || 'Could not open Avatar Studio.'), true);
      });
    });
    if (window.chatAnimator?.onActiveAvatarChanged) {
      unsubscribeActiveAvatarChanged = window.chatAnimator.onActiveAvatarChanged(descriptor => {
        void loadAvatarPackage(descriptor).catch(error => {
          console.error('Could not apply the avatar selected in Avatar Studio:', error);
          showSaveMessage('Could not switch avatars', true);
        });
      });
    }
    elements.cleanMode.addEventListener('click', () => setCleanMode(!document.body.classList.contains('clean-mode')));
    elements.exitCleanMode.addEventListener('click', () => setCleanMode(false));
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && document.body.classList.contains('clean-mode')) setCleanMode(false);
      else adjustAvatarViewWithKeyboard(event);
    });
    window.addEventListener('resize', applyAvatarView);
    window.addEventListener('beforeunload', () => {
      ++operationGeneration;
      if (animationFrame !== null) cancelAnimationFrame(animationFrame);
      ambient.stop();
      stream?.getTracks().forEach(track => track.stop());
      unsubscribeActiveAvatarChanged?.();
      renderer.dispose();
    });
  }

  window.chatAnimatorDebug = {
    ready: false,
    setState: (kind, state) => renderer.setState(kind, state, true),
    getState: () => ({ lifecycleState, avatarId, fit: currentFit() }),
    openAvatarStudio: () => window.chatAnimator?.openAvatarStudio?.()
  };

  async function initialize() {
    bindEvents();
    setLifecycleState('booting');
    try {
      let selectedAvatar = null;
      try { selectedAvatar = await window.chatAnimator?.getActiveAvatar?.(); }
      catch (error) { console.error('Could not load the saved avatar selection:', error); }
      const avatar = await renderer.load(selectedAvatar || 'avatar/avatar.json');
      avatarId = avatar.avatarId;
      try {
        fit = await store.load(avatarId);
      } catch (error) {
        console.error('Could not load saved facial fit:', error);
        fit = schema.normalizeFit({}, { avatarId });
        showSaveMessage('Using default fit', true);
      }
      renderer.setFit(fit);
      applyAvatarView();
      applySettings(fit.settings);
      try { localStorage.removeItem('chatAnimatorFacialFit'); } catch {}
      try { await elements.avatarBase.decode(); } catch {}
      window.chatAnimatorDebug.ready = true;
      setLifecycleState('idle');
      if (elements.source.value === 'loopback') await refreshCaptureSources();
      else showReadyMessage();
    } catch (error) {
      setLifecycleState('error');
      elements.sourceLabel.textContent = 'The avatar could not be loaded. Check the avatar package.';
      console.error('Could not initialize Chat Animator:', error);
    }
  }

  void initialize();
})();
