(function exposeFitStore(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else Object.assign(root.ChatAnimatorModules ||= {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function createFitStoreModule() {
  'use strict';

  class FitStore {
    constructor(bridge, schema) {
      this.bridge = bridge;
      this.schema = schema;
      this.writeQueue = Promise.resolve();
    }

    async load(avatarId) {
      const input = await this.bridge?.loadFacialFit?.(avatarId);
      const fit = this.schema.normalizeFit(input, { avatarId });
      if (fit.avatarId && avatarId && fit.avatarId !== avatarId) {
        return this.schema.normalizeFit({
          version: this.schema.SCHEMA_VERSION,
          settings: fit.settings
        }, { avatarId });
      }
      fit.avatarId = avatarId || fit.avatarId;
      return fit;
    }

    save(input, avatarId) {
      const fit = this.schema.normalizeFit(input, { avatarId });
      this.writeQueue = this.writeQueue
        .catch(() => undefined)
        .then(async () => {
          const saved = await this.bridge?.saveFacialFit?.(fit);
          return this.schema.normalizeFit(saved || fit, { avatarId });
        });
      return this.writeQueue;
    }
  }

  return { FitStore };
});
