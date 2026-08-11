(function exposeFitSchema(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ChatAnimatorFit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createFitSchema() {
  'use strict';

  const SCHEMA_VERSION = 2;
  const FEATURE_KINDS = ['eyes', 'mouth', 'brows'];
  const DEFAULT_SETTINGS = {
    sensitivity: '1',
    smoothing: '0.45',
    articulation: '1',
    blinkRate: '5.4',
    source: 'loopback',
    scaleTarget: 'eyes',
    dragTarget: 'eyes'
  };
  const ALLOWED = {
    source: new Set(['loopback', 'input']),
    scaleTarget: new Set([...FEATURE_KINDS, 'all']),
    dragTarget: new Set([...FEATURE_KINDS, 'all'])
  };

  const finiteNumber = (value, fallback, min, max) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
  };

  const normalizePointMap = (source, fallback, min, max) => Object.fromEntries(
    FEATURE_KINDS.map(kind => {
      const value = source && typeof source === 'object' ? source[kind] : null;
      return [kind, {
        x: finiteNumber(value?.x, fallback, min, max),
        y: finiteNumber(value?.y, fallback, min, max)
      }];
    })
  );

  function normalizeFit(input, options = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const legacyOffsetSource = source.offsets || source;
    const legacyScaleX = finiteNumber(source.scaleX, 1, 0.45, 3);
    const legacyScaleY = finiteNumber(source.scaleY, 1, 0.45, 3);
    const scaleSource = source.featureScales || source.scales || Object.fromEntries(
      FEATURE_KINDS.map(kind => [kind, { x: legacyScaleX, y: legacyScaleY }])
    );
    const settings = source.settings && typeof source.settings === 'object' ? source.settings : {};
    const usesLegacyAudioCurve = Number(source.version || 0) < SCHEMA_VERSION;
    const avatarId = typeof source.avatarId === 'string' && source.avatarId.length <= 128
      ? source.avatarId
      : (typeof options.avatarId === 'string' ? options.avatarId : null);

    return {
      version: SCHEMA_VERSION,
      avatarId,
      offsets: normalizePointMap(legacyOffsetSource, 0, -3, 3),
      featureScales: normalizePointMap(scaleSource, 1, 0.45, 3),
      avatarView: {
        x: finiteNumber(source.avatarView?.x, 0, -2, 2),
        y: finiteNumber(source.avatarView?.y, 0, -2, 2),
        scale: finiteNumber(source.avatarView?.scale, 1, 0.5, 3)
      },
      settings: {
        sensitivity: String(usesLegacyAudioCurve
          ? Number(DEFAULT_SETTINGS.sensitivity)
          : finiteNumber(settings.sensitivity, Number(DEFAULT_SETTINGS.sensitivity), 0.25, 6)),
        smoothing: String(usesLegacyAudioCurve
          ? Number(DEFAULT_SETTINGS.smoothing)
          : finiteNumber(settings.smoothing, Number(DEFAULT_SETTINGS.smoothing), 0, 0.98)),
        articulation: String(usesLegacyAudioCurve
          ? Number(DEFAULT_SETTINGS.articulation)
          : finiteNumber(settings.articulation, Number(DEFAULT_SETTINGS.articulation), 0.5, 2.5)),
        blinkRate: String(finiteNumber(settings.blinkRate, Number(DEFAULT_SETTINGS.blinkRate), 2, 12)),
        source: ALLOWED.source.has(settings.source) ? settings.source : DEFAULT_SETTINGS.source,
        scaleTarget: ALLOWED.scaleTarget.has(settings.scaleTarget) ? settings.scaleTarget : DEFAULT_SETTINGS.scaleTarget,
        dragTarget: ALLOWED.dragTarget.has(settings.dragTarget) ? settings.dragTarget : DEFAULT_SETTINGS.dragTarget
      }
    };
  }

  return {
    SCHEMA_VERSION,
    FEATURE_KINDS,
    DEFAULT_SETTINGS,
    normalizeFit
  };
});
