(function exposeSpriteMapper(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else Object.assign(root.ChatAnimatorModules ||= {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function createSpriteMapperModule() {
  'use strict';

  const STATES = Object.freeze({
    eyes: ['neutralOpen', 'softHalfBlink', 'fullyClosedBlink', 'slightlyNarrowed', 'slightlyWidened'],
    brows: ['neutral', 'slightLift', 'strongLift', 'slightInwardTension', 'asymmetricalLeftLift', 'asymmetricalRightLift'],
    mouth: ['neutralClosed', 'slightOpen', 'mediumSpeakingOpen', 'wideEmphasisOpen', 'rounded', 'smileBiased', 'narrowTense']
  });
  const NEUTRAL = Object.freeze({ eyes: 'neutralOpen', brows: 'neutral', mouth: 'neutralClosed' });
  const LABELS = Object.freeze({
    neutralOpen: 'Neutral open',
    softHalfBlink: 'Soft half-blink',
    fullyClosedBlink: 'Fully closed blink',
    slightlyNarrowed: 'Slightly narrowed',
    slightlyWidened: 'Slightly widened',
    neutral: 'Neutral',
    slightLift: 'Slight lift',
    strongLift: 'Strong lift',
    slightInwardTension: 'Slight inward tension',
    asymmetricalLeftLift: 'Left eyebrow lifted',
    asymmetricalRightLift: 'Right eyebrow lifted',
    neutralClosed: 'Neutral closed',
    slightOpen: 'Slightly open',
    mediumSpeakingOpen: 'Medium speaking open',
    wideEmphasisOpen: 'Wide emphasis open',
    rounded: 'Rounded O sound',
    smileBiased: 'Smile-biased speaking',
    narrowTense: 'Narrow tense speaking'
  });
  const GROUP_COLORS = Object.freeze({
    eyes: '#66d9ff',
    brows: '#d8a4ff',
    mouth: '#ff9ab3'
  });
  const clone = value => JSON.parse(JSON.stringify(value));
  const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));
  const addFeatherStops = (gradient, softness) => {
    const exponent = 1 + (clamp(softness, 0, 1) * 2);
    for (const stop of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
      const alpha = (1 - stop) ** exponent;
      gradient.addColorStop(stop, `rgba(0, 0, 0, ${alpha})`);
    }
  };
  const definitionFrom = manifest => manifest?.avatar?.published?.definition
    || manifest?.avatar?.published
    || manifest?.avatar;

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Could not load a generated avatar asset.'));
      image.src = url;
    });
  }

  class SpriteMapper {
    constructor({ bridge, onActivate, onSaved = () => {}, elements }) {
      this.bridge = bridge;
      this.onActivate = onActivate;
      this.onSaved = onSaved;
      this.elements = elements;
      this.descriptor = null;
      this.definition = null;
      this.mapping = null;
      this.suggestions = null;
      this.layout = null;
      this.defaultLayout = null;
      this.layoutSuggestions = null;
      this.layoutScaleBase = null;
      this.layerScaleByState = null;
      this.scaleSuggestions = null;
      this.images = {};
      this.sourceImages = {};
      this.sheetCanvases = {};
      this.cleanupStrokes = { eyes: [], brows: [], mouth: [] };
      this.group = 'eyes';
      this.stateByGroup = { ...NEUTRAL };
      this.drag = null;
      this.previewDrag = null;
      this.previewBounds = null;
      this.brushHover = null;
      this.dirty = false;
      this.bindEvents();
    }

    warningFor(kind, state) {
      return (this.descriptor?.mappingWarnings || [])
        .find(warning => warning.kind === kind && warning.state === state);
    }

    currentState() {
      return this.stateByGroup[this.group] || STATES[this.group][0];
    }

    currentAsset() {
      return this.definition.assetPack[this.group];
    }

    currentCrop() {
      return this.mapping[this.group][this.currentState()];
    }

    currentLayout() {
      return this.layout[this.group][this.currentState()];
    }

    currentLayerScale() {
      return this.layerScaleByState[this.group][this.currentState()] || 1;
    }

    baseLayoutForScale(layout, scale) {
      const normalizedScale = clamp(Number(scale) || 1, 0.4, 2.5);
      const centerX = layout.x + (layout.width / 2);
      const centerY = layout.y + (layout.height / 2);
      const width = layout.width / normalizedScale;
      const height = layout.height / normalizedScale;
      return this.normalizeLayout({
        x: centerX - (width / 2),
        y: centerY - (height / 2),
        width,
        height
      });
    }

    initializeLayouts() {
      const tuning = this.definition.tuning?.layout || {};
      this.defaultLayout = Object.fromEntries(Object.keys(STATES).map(kind => [
        kind,
        clone(tuning[kind]?.default || this.definition.layout[kind])
      ]));
      this.layout = Object.fromEntries(Object.entries(STATES).map(([kind, states]) => [
        kind,
        Object.fromEntries(states.map(state => [
          state,
          clone(tuning[kind]?.states?.[state] || tuning[kind]?.default || this.definition.layout[kind])
        ]))
      ]));
      this.layoutSuggestions = clone(this.layout);
      this.layerScaleByState = Object.fromEntries(Object.entries(STATES).map(([kind, states]) => [
        kind,
        Object.fromEntries(states.map(state => [
          state,
          clamp(Number(tuning[kind]?.scales?.[state]) || 1, 0.4, 2.5)
        ]))
      ]));
      this.scaleSuggestions = clone(this.layerScaleByState);
      this.layoutScaleBase = Object.fromEntries(Object.entries(STATES).map(([kind, states]) => [
        kind,
        Object.fromEntries(states.map(state => [
          state,
          this.baseLayoutForScale(this.layout[kind][state], this.layerScaleByState[kind][state])
        ]))
      ]));
    }

    assetUrl(relativePath) {
      const revision = this.descriptor.manifest.localAssetRevision || Date.now();
      return this.descriptor.baseUrl + relativePath + '?v=' + encodeURIComponent(revision);
    }

    rebuildSheetCanvas(kind) {
      const image = this.images[kind];
      if (!image) return;
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      this.sheetCanvases[kind] = canvas;
      for (const stroke of this.cleanupStrokes[kind]) this.applyCleanupStroke(kind, stroke);
    }

    async loadAssets() {
      const assets = this.definition.assetPack;
      const [base, eyes, brows, mouth] = await Promise.all([
        loadImage(this.assetUrl(assets.basePortrait.src)),
        loadImage(this.assetUrl(assets.eyes.src)),
        loadImage(this.assetUrl(assets.brows.src)),
        loadImage(this.assetUrl(assets.mouth.src))
      ]);
      this.images = { base, eyes, brows, mouth };
      const sourceImages = await Promise.all(Object.keys(STATES).map(async kind => {
        try { return await loadImage(this.assetUrl(`assets/${kind}-source.png`)); }
        catch { return this.images[kind]; }
      }));
      this.sourceImages = Object.fromEntries(Object.keys(STATES).map((kind, index) => [kind, sourceImages[index]]));
      this.sheetCanvases = {};
      for (const kind of Object.keys(STATES)) this.rebuildSheetCanvas(kind);
    }

    async open(descriptor) {
      if (!descriptor?.id || !descriptor?.manifest || !descriptor?.baseUrl) {
        throw new Error('Choose a generated avatar to review.');
      }
      if (this.dirty && globalThis.confirm
        && !globalThis.confirm('Discard the unsaved sprite mapping changes?')) return false;
      this.descriptor = descriptor;
      this.definition = definitionFrom(descriptor.manifest);
      this.mapping = Object.fromEntries(Object.keys(STATES).map(kind => [
        kind,
        clone(this.definition.assetPack[kind].sprites)
      ]));
      this.suggestions = clone(this.mapping);
      this.initializeLayouts();
      this.cleanupStrokes = { eyes: [], brows: [], mouth: [] };
      const firstWarning = descriptor.mappingWarnings?.[0];
      this.group = firstWarning?.kind && STATES[firstWarning.kind] ? firstWarning.kind : 'eyes';
      if (firstWarning?.state && STATES[this.group].includes(firstWarning.state)) {
        this.stateByGroup[this.group] = firstWarning.state;
      }
      this.dirty = false;
      this.elements.root.hidden = false;
      this.elements.group.value = this.group;
      this.showMessage('Loading the complete generated sheets…');
      await this.loadAssets();
      this.populateStates();
      this.syncToolControls();
      this.render();
      this.showMessage(firstWarning
        ? 'Review suggested crops marked with warnings, then save the mapping.'
        : 'Automatic crops are ready. Review them and adjust anything that does not isolate one facial state.');
      this.elements.root.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return true;
    }

    close() {
      if (this.dirty && globalThis.confirm
        && !globalThis.confirm('Discard the unsaved sprite mapping changes?')) return false;
      this.elements.root.hidden = true;
      return true;
    }

    hasPendingChanges() {
      return Object.values(this.cleanupStrokes).some(strokes => strokes.length > 0)
        || JSON.stringify(this.mapping) !== JSON.stringify(this.suggestions)
        || JSON.stringify(this.layout) !== JSON.stringify(this.layoutSuggestions);
    }

    showMessage(message, isError = false) {
      this.elements.message.textContent = message;
      this.elements.message.classList.toggle('error', isError);
    }

    populateStates() {
      const options = STATES[this.group].map(state => {
        const warning = this.warningFor(this.group, state);
        return new Option((warning ? '⚠ ' : '') + (LABELS[state] || state), state);
      });
      this.elements.state.replaceChildren(...options);
      const selected = this.stateByGroup[this.group];
      this.elements.state.value = STATES[this.group].includes(selected)
        ? selected
        : STATES[this.group][0];
      this.stateByGroup[this.group] = this.elements.state.value;
    }

    syncToolControls() {
      const brushMode = this.elements.sheetTool.value !== 'crop';
      const mode = this.elements.sheetTool.value;
      const strokes = this.cleanupStrokes[this.group] || [];
      this.elements.brushControls.hidden = !brushMode;
      this.elements.sheetCanvas.classList.toggle('brush-mode', brushMode);
      this.elements.brushSizeOut.textContent = `${this.elements.brushSize.value} px`;
      this.elements.brushSoftnessOut.textContent = `${this.elements.brushSoftness.value}%`;
      this.elements.undoErase.disabled = strokes.length === 0;
      this.elements.resetErase.disabled = strokes.length === 0;
      this.elements.sheetHelp.textContent = mode === 'erase'
        ? 'Paint over unwanted labels, borders, or fragments. The soft delete brush fades pixels out on the complete sheet.'
        : mode === 'reveal'
          ? 'Paint to softly restore pixels from the saved source sheet. Save creates a final transparent PNG while retaining that source for later edits.'
        : 'Drag inside the box to move it, drag the square handle to resize it, or drag elsewhere to draw a new box. Arrow keys move; Shift + arrows resize.';
    }

    applyEraseDab(kind, x, y, radius, softness) {
      const canvas = this.sheetCanvases[kind];
      if (!canvas) return;
      const context = canvas.getContext('2d');
      const innerRadius = Math.max(0, radius * (1 - softness));
      const gradient = context.createRadialGradient(x, y, innerRadius, x, y, radius);
      addFeatherStops(gradient, softness);
      context.save();
      context.globalCompositeOperation = 'destination-out';
      context.fillStyle = gradient;
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.fill();
      context.restore();
    }

    applyEraseSegment(kind, previous, current, radius, softness) {
      if (!previous) {
        this.applyEraseDab(kind, current.x, current.y, radius, softness);
        return;
      }
      const distance = Math.hypot(current.x - previous.x, current.y - previous.y);
      const spacing = Math.max(1, radius * 0.24);
      const steps = Math.max(1, Math.ceil(distance / spacing));
      for (let step = 1; step <= steps; step += 1) {
        const progress = step / steps;
        this.applyEraseDab(
          kind,
          previous.x + ((current.x - previous.x) * progress),
          previous.y + ((current.y - previous.y) * progress),
          radius,
          softness
        );
      }
    }

    applyEraseStroke(kind, stroke) {
      let previous = null;
      for (const point of stroke.points) {
        this.applyEraseSegment(kind, previous, point, stroke.radius, stroke.softness);
        previous = point;
      }
    }

    applyRevealDab(kind, x, y, radius, softness) {
      const canvas = this.sheetCanvases[kind];
      const source = this.sourceImages[kind];
      if (!canvas || !source) return;
      const size = Math.ceil(radius * 2);
      const stamp = document.createElement('canvas');
      stamp.width = size;
      stamp.height = size;
      const stampContext = stamp.getContext('2d');
      stampContext.drawImage(source, x - radius, y - radius, size, size, 0, 0, size, size);
      const innerRadius = Math.max(0, radius * (1 - softness));
      const gradient = stampContext.createRadialGradient(radius, radius, innerRadius, radius, radius, radius);
      addFeatherStops(gradient, softness);
      stampContext.globalCompositeOperation = 'destination-in';
      stampContext.fillStyle = gradient;
      stampContext.fillRect(0, 0, size, size);
      canvas.getContext('2d').drawImage(stamp, x - radius, y - radius);
    }

    applyRevealStroke(kind, stroke) {
      let previous = null;
      for (const point of stroke.points) {
        const current = point;
        if (!previous) this.applyRevealDab(kind, current.x, current.y, stroke.radius, stroke.softness);
        else {
          const distance = Math.hypot(current.x - previous.x, current.y - previous.y);
          const steps = Math.max(1, Math.ceil(distance / Math.max(1, stroke.radius * 0.24)));
          for (let step = 1; step <= steps; step += 1) {
            const progress = step / steps;
            this.applyRevealDab(kind, previous.x + ((current.x - previous.x) * progress), previous.y + ((current.y - previous.y) * progress), stroke.radius, stroke.softness);
          }
        }
        previous = current;
      }
    }

    applyCleanupStroke(kind, stroke) {
      if (stroke.mode === 'reveal') this.applyRevealStroke(kind, stroke);
      else this.applyEraseStroke(kind, stroke);
    }

    normalizeCrop(crop) {
      const asset = this.currentAsset();
      const width = clamp(Math.round(Number(crop.width) || 1), 1, asset.width);
      const height = clamp(Math.round(Number(crop.height) || 1), 1, asset.height);
      const x = clamp(Math.round(Number(crop.x) || 0), 0, asset.width - width);
      const y = clamp(Math.round(Number(crop.y) || 0), 0, asset.height - height);
      return { x, y, width, height };
    }

    setCurrentCrop(crop, { dirty = true } = {}) {
      this.mapping[this.group][this.currentState()] = this.normalizeCrop(crop);
      if (dirty) this.dirty = this.hasPendingChanges();
      this.render();
    }

    syncCropFields() {
      const crop = this.currentCrop();
      this.elements.cropX.value = crop.x;
      this.elements.cropY.value = crop.y;
      this.elements.cropWidth.value = crop.width;
      this.elements.cropHeight.value = crop.height;
      this.elements.cropX.max = this.currentAsset().width - 1;
      this.elements.cropY.max = this.currentAsset().height - 1;
      this.elements.cropWidth.max = this.currentAsset().width - crop.x;
      this.elements.cropHeight.max = this.currentAsset().height - crop.y;
      const warning = this.warningFor(this.group, this.currentState());
      this.elements.cropStatus.textContent = warning
        ? warning.message
        : 'Suggested crop has no automatic warning. Confirm it visually before saving.';
      this.elements.cropStatus.classList.toggle('error', Boolean(warning));
    }

    normalizeLayout(layout) {
      const width = clamp(Number(layout.width) || 0.01, 0.01, 1);
      const height = clamp(Number(layout.height) || 0.01, 0.01, 1);
      return {
        x: clamp(Number(layout.x) || 0, 0, 1 - width),
        y: clamp(Number(layout.y) || 0, 0, 1 - height),
        width,
        height
      };
    }

    syncLayerControls() {
      const state = this.currentState();
      const layout = this.currentLayout();
      const scale = this.currentLayerScale();
      this.elements.layerScale.value = scale;
      this.elements.layerScaleOut.textContent = `${scale.toFixed(2)}×`;
      this.elements.layerStatus.textContent = `${LABELS[state] || state} only · Position ${Math.round(layout.x * 100)}%, ${Math.round(layout.y * 100)}% · area ${Math.round(layout.width * 100)}% × ${Math.round(layout.height * 100)}%`;
    }

    setLayerScale(requestedScale, { dirty = true } = {}) {
      const scale = clamp(Number(requestedScale) || 1, 0.4, 2.5);
      const state = this.currentState();
      const current = this.currentLayout();
      const base = this.layoutScaleBase[this.group][state];
      const centerX = current.x + (current.width / 2);
      const centerY = current.y + (current.height / 2);
      const width = clamp(base.width * scale, 0.01, 1);
      const height = clamp(base.height * scale, 0.01, 1);
      this.layout[this.group][state] = this.normalizeLayout({
        x: centerX - (width / 2),
        y: centerY - (height / 2),
        width,
        height
      });
      this.layerScaleByState[this.group][state] = scale;
      if (dirty) this.dirty = this.hasPendingChanges();
      this.syncLayerControls();
      this.renderPreview();
    }

    renderSheet() {
      const image = this.sheetCanvases[this.group];
      if (!image) return;
      const canvas = this.elements.sheetCanvas;
      const width = 600;
      const height = Math.round(width * (image.height / image.width));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const context = canvas.getContext('2d');
      context.clearRect(0, 0, width, height);
      context.drawImage(image, 0, 0, width, height);
      const scaleX = width / this.currentAsset().width;
      const scaleY = height / this.currentAsset().height;
      for (const state of STATES[this.group]) {
        const crop = this.mapping[this.group][state];
        const selected = state === this.currentState();
        const x = crop.x * scaleX;
        const y = crop.y * scaleY;
        const cropWidth = crop.width * scaleX;
        const cropHeight = crop.height * scaleY;
        context.save();
        context.strokeStyle = selected ? '#ffffff' : GROUP_COLORS[this.group];
        context.lineWidth = selected ? 4 : 2;
        context.setLineDash(selected ? [] : [6, 5]);
        context.fillStyle = selected ? 'rgba(126, 110, 255, 0.18)' : 'rgba(0, 0, 0, 0.03)';
        context.fillRect(x, y, cropWidth, cropHeight);
        context.strokeRect(x, y, cropWidth, cropHeight);
        context.setLineDash([]);
        context.fillStyle = selected ? '#ffffff' : GROUP_COLORS[this.group];
        context.font = selected ? 'bold 14px sans-serif' : '11px sans-serif';
        context.fillText(LABELS[state] || state, x + 5, Math.max(14, y + 15));
        if (selected) {
          context.fillStyle = '#ffffff';
          context.fillRect(x + cropWidth - 9, y + cropHeight - 9, 14, 14);
          context.strokeStyle = '#151b32';
          context.lineWidth = 2;
          context.strokeRect(x + cropWidth - 9, y + cropHeight - 9, 14, 14);
        }
        context.restore();
      }
      if (this.elements.sheetTool.value !== 'crop' && this.brushHover) {
        const radius = Number(this.elements.brushSize.value);
        context.save();
        context.strokeStyle = 'rgba(255, 255, 255, 0.95)';
        context.lineWidth = 2;
        context.setLineDash([5, 4]);
        context.beginPath();
        context.ellipse(
          this.brushHover.x * scaleX,
          this.brushHover.y * scaleY,
          radius * scaleX,
          radius * scaleY,
          0,
          0,
          Math.PI * 2
        );
        context.stroke();
        context.restore();
      }
    }

    renderPreview() {
      if (!this.images.base) return;
      const canvas = this.elements.previewCanvas;
      const context = canvas.getContext('2d');
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(this.images.base, 0, 0, canvas.width, canvas.height);
      for (const kind of ['brows', 'eyes', 'mouth']) {
        const state = kind === this.group ? this.currentState() : NEUTRAL[kind];
        const crop = this.mapping[kind][state];
        const layout = this.layout[kind][state];
        const targetWidth = layout.width * canvas.width;
        const targetHeight = layout.height * canvas.height;
        const scale = Math.min(targetWidth / crop.width, targetHeight / crop.height);
        const width = crop.width * scale;
        const height = crop.height * scale;
        const x = (layout.x * canvas.width) + ((targetWidth - width) / 2);
        const y = (layout.y * canvas.height) + ((targetHeight - height) / 2);
        context.drawImage(
          this.sheetCanvases[kind],
          crop.x,
          crop.y,
          crop.width,
          crop.height,
          x,
          y,
          width,
          height
        );
      }
      const selectedLayout = this.currentLayout();
      this.previewBounds = {
        x: selectedLayout.x * canvas.width,
        y: selectedLayout.y * canvas.height,
        width: selectedLayout.width * canvas.width,
        height: selectedLayout.height * canvas.height
      };
      context.save();
      context.strokeStyle = GROUP_COLORS[this.group];
      context.lineWidth = 2;
      context.setLineDash([7, 5]);
      context.strokeRect(
        this.previewBounds.x,
        this.previewBounds.y,
        this.previewBounds.width,
        this.previewBounds.height
      );
      context.restore();
    }

    render() {
      this.syncCropFields();
      this.syncLayerControls();
      this.syncToolControls();
      this.renderSheet();
      this.renderPreview();
    }

    sourcePoint(event) {
      const rect = this.elements.sheetCanvas.getBoundingClientRect();
      const asset = this.currentAsset();
      return {
        x: clamp(((event.clientX - rect.left) / rect.width) * asset.width, 0, asset.width),
        y: clamp(((event.clientY - rect.top) / rect.height) * asset.height, 0, asset.height)
      };
    }

    pointerDown(event) {
      if (!this.descriptor) return;
      const point = this.sourcePoint(event);
      if (this.elements.sheetTool.value !== 'crop') {
        if (this.cleanupStrokes[this.group].length >= 120) {
          this.showMessage('Save the current brush strokes before adding more.', true);
          return;
        }
        const snappedPoint = { x: Math.round(point.x), y: Math.round(point.y) };
        const stroke = {
          mode: this.elements.sheetTool.value,
          radius: Number(this.elements.brushSize.value),
          softness: Number(this.elements.brushSoftness.value) / 100,
          points: [snappedPoint]
        };
        this.cleanupStrokes[this.group].push(stroke);
        this.applyCleanupStroke(this.group, stroke);
        this.drag = { mode: 'brush', stroke, previous: snappedPoint };
        this.brushHover = point;
        this.dirty = this.hasPendingChanges();
        this.syncToolControls();
        this.renderSheet();
        this.renderPreview();
        try { this.elements.sheetCanvas.setPointerCapture(event.pointerId); } catch {}
        event.preventDefault();
        return;
      }
      const crop = this.currentCrop();
      const rect = this.elements.sheetCanvas.getBoundingClientRect();
      const handleX = 16 * (this.currentAsset().width / rect.width);
      const handleY = 16 * (this.currentAsset().height / rect.height);
      const onHandle = Math.abs(point.x - (crop.x + crop.width)) <= handleX
        && Math.abs(point.y - (crop.y + crop.height)) <= handleY;
      const inside = point.x >= crop.x && point.x <= crop.x + crop.width
        && point.y >= crop.y && point.y <= crop.y + crop.height;
      this.drag = onHandle
        ? { mode: 'resize' }
        : inside
          ? { mode: 'move', offsetX: point.x - crop.x, offsetY: point.y - crop.y }
          : { mode: 'draw', startX: point.x, startY: point.y };
      try { this.elements.sheetCanvas.setPointerCapture(event.pointerId); } catch {}
      event.preventDefault();
    }

    pointerMove(event) {
      const point = this.sourcePoint(event);
      if (this.elements.sheetTool.value !== 'crop') {
        this.brushHover = point;
        if (!this.drag || this.drag.mode !== 'brush') {
          this.renderSheet();
          return;
        }
        const stroke = this.drag.stroke;
        const distance = Math.hypot(point.x - this.drag.previous.x, point.y - this.drag.previous.y);
        if (distance >= Math.max(1, stroke.radius * 0.08) && stroke.points.length < 600) {
          const snappedPoint = { x: Math.round(point.x), y: Math.round(point.y) };
          if (stroke.mode === 'reveal') {
            this.applyRevealStroke(this.group, { ...stroke, points: [this.drag.previous, snappedPoint] });
          } else this.applyEraseSegment(this.group, this.drag.previous, snappedPoint, stroke.radius, stroke.softness);
          stroke.points.push(snappedPoint);
          this.drag.previous = snappedPoint;
          this.renderSheet();
          this.renderPreview();
        }
        event.preventDefault();
        return;
      }
      if (!this.drag) return;
      const crop = this.currentCrop();
      if (this.drag.mode === 'move') {
        this.setCurrentCrop({
          ...crop,
          x: point.x - this.drag.offsetX,
          y: point.y - this.drag.offsetY
        });
      } else if (this.drag.mode === 'resize') {
        this.setCurrentCrop({
          ...crop,
          width: point.x - crop.x,
          height: point.y - crop.y
        });
      } else {
        const x = Math.min(this.drag.startX, point.x);
        const y = Math.min(this.drag.startY, point.y);
        this.setCurrentCrop({
          x,
          y,
          width: Math.abs(point.x - this.drag.startX),
          height: Math.abs(point.y - this.drag.startY)
        });
      }
      event.preventDefault();
    }

    pointerUp(event) {
      if (!this.drag) return;
      this.drag = null;
      try { this.elements.sheetCanvas.releasePointerCapture(event.pointerId); } catch {}
    }

    previewPoint(event) {
      const rect = this.elements.previewCanvas.getBoundingClientRect();
      return {
        x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
        y: clamp((event.clientY - rect.top) / rect.height, 0, 1)
      };
    }

    previewPointerDown(event) {
      if (!this.previewBounds) return;
      const point = this.previewPoint(event);
      const layout = this.currentLayout();
      const inside = point.x >= layout.x && point.x <= layout.x + layout.width
        && point.y >= layout.y && point.y <= layout.y + layout.height;
      if (!inside) {
        this.elements.layerStatus.textContent = 'Drag inside the outlined feature box to reposition it.';
        return;
      }
      this.previewDrag = {
        offsetX: point.x - layout.x,
        offsetY: point.y - layout.y
      };
      try { this.elements.previewCanvas.setPointerCapture(event.pointerId); } catch {}
      event.preventDefault();
    }

    previewPointerMove(event) {
      if (!this.previewDrag) return;
      const point = this.previewPoint(event);
      const state = this.currentState();
      const layout = this.currentLayout();
      this.layout[this.group][state] = this.normalizeLayout({
        ...layout,
        x: point.x - this.previewDrag.offsetX,
        y: point.y - this.previewDrag.offsetY
      });
      this.dirty = this.hasPendingChanges();
      this.syncLayerControls();
      this.renderPreview();
      event.preventDefault();
    }

    previewPointerUp(event) {
      if (!this.previewDrag) return;
      this.previewDrag = null;
      try { this.elements.previewCanvas.releasePointerCapture(event.pointerId); } catch {}
    }

    previewWheel(event) {
      const current = this.currentLayerScale();
      const multiplier = event.deltaY < 0 ? 1.05 : 0.95;
      this.setLayerScale(current * multiplier);
      event.preventDefault();
    }

    moveState(direction) {
      const states = STATES[this.group];
      const current = states.indexOf(this.currentState());
      const next = (current + direction + states.length) % states.length;
      this.stateByGroup[this.group] = states[next];
      this.elements.state.value = states[next];
      this.render();
    }

    keyboardAdjust(event) {
      if (this.elements.sheetTool.value !== 'crop') return;
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      const step = event.ctrlKey ? 10 : 1;
      const crop = { ...this.currentCrop() };
      const horizontal = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
      const vertical = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
      if (event.shiftKey) {
        crop.width += horizontal;
        crop.height += vertical;
      } else {
        crop.x += horizontal;
        crop.y += vertical;
      }
      this.setCurrentCrop(crop);
      event.preventDefault();
    }

    getSnapshot() {
      if (!this.descriptor) return null;
      return clone({
        group: this.group,
        state: this.currentState(),
        crop: this.currentCrop(),
        layout: this.currentLayout(),
        layerScale: this.currentLayerScale(),
        brushStrokeCount: this.cleanupStrokes[this.group].length,
        eraseStrokeCount: this.cleanupStrokes[this.group].filter(stroke => stroke.mode !== 'reveal').length,
        dirty: this.dirty
      });
    }

    async save({ activate = false } = {}) {
      if (!this.descriptor) return null;
      this.elements.save.disabled = true;
      this.elements.saveAndUse.disabled = true;
      try {
        this.showMessage('Saving sprite cleanup, crop coordinates, and layer placement…');
        const descriptor = await this.bridge.saveAvatarMapping({
          id: this.descriptor.id,
          sprites: this.mapping,
          layout: this.defaultLayout,
          stateLayouts: this.layout,
          stateScales: this.layerScaleByState,
          cleanupStrokes: this.cleanupStrokes
        });
        this.descriptor = descriptor;
        this.definition = definitionFrom(descriptor.manifest);
        this.mapping = Object.fromEntries(Object.keys(STATES).map(kind => [
          kind,
          clone(this.definition.assetPack[kind].sprites)
        ]));
        this.suggestions = clone(this.mapping);
        this.initializeLayouts();
        this.cleanupStrokes = { eyes: [], brows: [], mouth: [] };
        this.dirty = false;
        await this.loadAssets();
        this.render();
        await this.onSaved(descriptor);
        this.showMessage('Mapping saved. Final transparent sprite PNGs were baked, and editable source sheets were retained for the reveal brush.');
        if (activate) {
          const active = await this.bridge.activateAvatar(descriptor.id);
          await this.onActivate(active);
          this.showMessage('Mapping saved and the avatar is now active.');
        }
        return descriptor;
      } catch (error) {
        this.showMessage(String(error?.message || error || 'Could not save the sprite mapping.')
          .replace(/^Error invoking remote method '[^']+': Error: /, ''), true);
        return null;
      } finally {
        this.elements.save.disabled = false;
        this.elements.saveAndUse.disabled = false;
      }
    }

    bindEvents() {
      this.elements.close.addEventListener('click', () => this.close());
      this.elements.group.addEventListener('change', () => {
        this.group = this.elements.group.value;
        this.brushHover = null;
        this.populateStates();
        this.render();
      });
      this.elements.state.addEventListener('change', () => {
        this.stateByGroup[this.group] = this.elements.state.value;
        this.render();
      });
      this.elements.previous.addEventListener('click', () => this.moveState(-1));
      this.elements.next.addEventListener('click', () => this.moveState(1));
      this.elements.reset.addEventListener('click', () => {
        this.setCurrentCrop(this.suggestions[this.group][this.currentState()]);
      });
      this.elements.sheetTool.addEventListener('change', () => {
        this.drag = null;
        this.brushHover = null;
        this.syncToolControls();
        this.renderSheet();
      });
      this.elements.brushSize.addEventListener('input', () => {
        this.syncToolControls();
        this.renderSheet();
      });
      this.elements.brushSoftness.addEventListener('input', () => this.syncToolControls());
      this.elements.undoErase.addEventListener('click', () => {
        this.cleanupStrokes[this.group].pop();
        this.rebuildSheetCanvas(this.group);
        this.dirty = this.hasPendingChanges();
        this.render();
      });
      this.elements.resetErase.addEventListener('click', () => {
        this.cleanupStrokes[this.group] = [];
        this.rebuildSheetCanvas(this.group);
        this.dirty = this.hasPendingChanges();
        this.render();
      });
      this.elements.layerScale.addEventListener('input', () => {
        this.setLayerScale(this.elements.layerScale.value);
      });
      this.elements.resetLayer.addEventListener('click', () => {
        const state = this.currentState();
        this.layout[this.group][state] = clone(this.layoutSuggestions[this.group][state]);
        this.layerScaleByState[this.group][state] = this.scaleSuggestions[this.group][state];
        this.layoutScaleBase[this.group][state] = this.baseLayoutForScale(
          this.layoutSuggestions[this.group][state],
          this.scaleSuggestions[this.group][state]
        );
        this.dirty = this.hasPendingChanges();
        this.render();
      });
      for (const input of [
        this.elements.cropX,
        this.elements.cropY,
        this.elements.cropWidth,
        this.elements.cropHeight
      ]) {
        input.addEventListener('change', () => this.setCurrentCrop({
          x: this.elements.cropX.value,
          y: this.elements.cropY.value,
          width: this.elements.cropWidth.value,
          height: this.elements.cropHeight.value
        }));
      }
      this.elements.sheetCanvas.addEventListener('pointerdown', event => this.pointerDown(event));
      this.elements.sheetCanvas.addEventListener('pointermove', event => this.pointerMove(event));
      this.elements.sheetCanvas.addEventListener('pointerup', event => this.pointerUp(event));
      this.elements.sheetCanvas.addEventListener('pointercancel', event => this.pointerUp(event));
      this.elements.sheetCanvas.addEventListener('pointerleave', () => {
        if (!this.drag) {
          this.brushHover = null;
          this.renderSheet();
        }
      });
      this.elements.sheetCanvas.addEventListener('keydown', event => this.keyboardAdjust(event));
      this.elements.previewCanvas.addEventListener('pointerdown', event => this.previewPointerDown(event));
      this.elements.previewCanvas.addEventListener('pointermove', event => this.previewPointerMove(event));
      this.elements.previewCanvas.addEventListener('pointerup', event => this.previewPointerUp(event));
      this.elements.previewCanvas.addEventListener('pointercancel', event => this.previewPointerUp(event));
      this.elements.previewCanvas.addEventListener('wheel', event => this.previewWheel(event), { passive: false });
      this.elements.save.addEventListener('click', () => void this.save());
      this.elements.saveAndUse.addEventListener('click', () => void this.save({ activate: true }));
    }
  }

  return { SpriteMapper, SPRITE_MAPPER_STATES: STATES };
});
