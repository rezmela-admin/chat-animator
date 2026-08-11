(function exposeExpressionController(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else Object.assign(root.ChatAnimatorModules ||= {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function createExpressionControllerModule() {
  'use strict';

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function chooseMouthState(metrics) {
    const { level, spectralCentroid, low, mid, bright, warm } = metrics;
    if (level < 0.032) return 'neutralClosed';
    if (level < 0.10) return spectralCentroid > 1900 ? 'narrowTense' : (mid > low * 1.05 ? 'smileBiased' : 'slightOpen');
    if (level < 0.22) return warm > 0.46 ? 'rounded' : (bright > 0.34 ? 'narrowTense' : (mid > low * 0.95 ? 'smileBiased' : 'slightOpen'));
    if (level < 0.48) return warm > 0.43 ? 'rounded' : (bright > 0.31 ? 'wideEmphasisOpen' : 'mediumSpeakingOpen');
    return warm > 0.48 ? 'rounded' : 'wideEmphasisOpen';
  }

  class MouthExpressionController {
    constructor() {
      this.reset();
    }

    reset() {
      this.state = 'neutralClosed';
      this.changedAt = 0;
      this.scaleX = 1;
      this.scaleY = 1;
    }

    update(metrics, now, articulationAmount = 1) {
      const amount = clamp(Number(articulationAmount) || 1, 0.5, 2.5);
      const expressiveMetrics = {
        ...metrics,
        level: clamp(metrics.level * amount, 0, 1),
        articulation: clamp(metrics.articulation * amount, 0, 1)
      };
      const desired = chooseMouthState(expressiveMetrics);
      const previousState = this.state;
      if (desired !== this.state && now - this.changedAt > 105) {
        this.state = desired;
        this.changedAt = now;
      }
      const rounded = this.state === 'rounded';
      const tense = this.state === 'narrowTense';
      const wide = this.state === 'wideEmphasisOpen';
      const smile = this.state === 'smileBiased';
      this.scaleX = clamp(1 + expressiveMetrics.articulation * 0.10 + (wide ? 0.06 : 0) - (rounded ? 0.08 : 0) - (tense ? 0.04 : 0), 0.88, 1.16);
      this.scaleY = clamp(0.92 + expressiveMetrics.articulation * 0.27 + (rounded ? 0.07 : 0) + (tense ? 0.02 : 0) + (smile ? 0.02 : 0), 0.86, 1.28);
      return {
        state: this.state,
        changed: this.state !== previousState,
        scaleX: this.scaleX,
        scaleY: this.scaleY
      };
    }
  }

  class AmbientExpressionScheduler {
    constructor({ setEyes, setBrows, getBlinkRate, random = Math.random }) {
      this.setEyes = setEyes;
      this.setBrows = setBrows;
      this.getBlinkRate = getBlinkRate;
      this.random = random;
      this.timers = new Set();
      this.generation = 0;
    }

    later(callback, delay, generation) {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        if (generation === this.generation) callback();
      }, delay);
      this.timers.add(timer);
    }

    scheduleBlink(generation) {
      const delay = Math.max(1200, Number(this.getBlinkRate()) * 1000 * (0.52 + this.random() * 0.96));
      this.later(() => {
        this.setEyes('softHalfBlink');
        this.later(() => this.setEyes('fullyClosedBlink'), 90, generation);
        this.later(() => {
          this.setEyes('neutralOpen');
          this.scheduleBlink(generation);
        }, 210, generation);
      }, delay, generation);
    }

    scheduleBrow(generation) {
      this.later(() => {
        const states = ['slightLift', 'strongLift', 'slightInwardTension', 'asymmetricalLeftLift', 'asymmetricalRightLift'];
        this.setBrows(states[Math.floor(this.random() * states.length)]);
        this.later(() => this.setBrows('neutral'), 650 + this.random() * 900, generation);
        this.scheduleBrow(generation);
      }, 4200 + this.random() * 7000, generation);
    }

    start() {
      this.stop();
      const generation = this.generation;
      this.scheduleBlink(generation);
      this.scheduleBrow(generation);
    }

    restart() {
      this.start();
    }

    stop() {
      this.generation += 1;
      for (const timer of this.timers) clearTimeout(timer);
      this.timers.clear();
      this.setEyes('neutralOpen');
      this.setBrows('neutral');
    }
  }

  return { chooseMouthState, MouthExpressionController, AmbientExpressionScheduler };
});
