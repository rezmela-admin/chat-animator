(function exposeAudioAnalyzer(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else Object.assign(root.ChatAnimatorModules ||= {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function createAudioAnalyzerModule() {
  'use strict';

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const LOOPBACK_GATE = 0.0005;
  const MIN_DB = -52;
  const MAX_DB = -12;

  function normalizeAudioLevel(rms, noiseFloor, sensitivity) {
    const gatedRms = Math.max(0, Number(rms) - Number(noiseFloor));
    if (gatedRms <= 0) return 0;
    const gain = clamp(Number(sensitivity) || 1, 0.25, 6);
    const decibels = 20 * Math.log10(Math.max(1e-6, gatedRms * gain));
    return clamp((decibels - MIN_DB) / (MAX_DB - MIN_DB), 0, 1);
  }

  class AudioAnalyzer {
    constructor(AudioContextClass) {
      this.AudioContextClass = AudioContextClass;
      this.reset();
    }

    reset() {
      this.context = null;
      this.analyser = null;
      this.sourceNode = null;
      this.timeData = null;
      this.frequencyData = null;
      this.level = 0;
      this.noiseFloor = 0;
      this.calibrationSamples = [];
      this.calibrationComplete = false;
      this.signalDetected = false;
      this.mode = 'loopback';
    }

    async start(stream, { mode = 'loopback' } = {}) {
      await this.stop();
      if (!this.AudioContextClass) throw new Error('Web Audio is not available on this system.');
      this.mode = mode === 'input' ? 'input' : 'loopback';
      this.noiseFloor = this.mode === 'loopback' ? LOOPBACK_GATE : 0;
      this.calibrationComplete = this.mode === 'loopback';
      this.context = new this.AudioContextClass();
      if (this.context.state === 'suspended') await this.context.resume();
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.72;
      this.sourceNode = this.context.createMediaStreamSource(stream);
      this.sourceNode.connect(this.analyser);
      this.timeData = new Uint8Array(this.analyser.fftSize);
      this.frequencyData = new Uint8Array(this.analyser.frequencyBinCount);
    }

    readRms() {
      let sum = 0;
      for (const value of this.timeData) {
        const normalized = (value - 128) / 128;
        sum += normalized * normalized;
      }
      return Math.sqrt(sum / this.timeData.length);
    }

    finishCalibration() {
      const sorted = [...this.calibrationSamples].sort((a, b) => a - b);
      const quietSample = sorted[Math.floor(sorted.length * 0.1)] || 0;
      this.noiseFloor = clamp(quietSample * 1.2 + 0.002, 0.003, 0.045);
      this.calibrationComplete = true;
    }

    bandEnergy(from, to) {
      const nyquist = this.context.sampleRate / 2;
      const length = this.frequencyData.length;
      const start = clamp(Math.floor(from / nyquist * length), 0, length - 1);
      const end = clamp(Math.max(start + 1, Math.floor(to / nyquist * length)), start + 1, length);
      let total = 0;
      for (let index = start; index < end; index += 1) total += this.frequencyData[index];
      return total / ((end - start) * 255);
    }

    sample(sensitivity, smoothing) {
      if (!this.analyser) return null;
      this.analyser.getByteTimeDomainData(this.timeData);
      this.analyser.getByteFrequencyData(this.frequencyData);
      const rms = this.readRms();
      const hadSignal = this.signalDetected;
      if (this.mode === 'input' && !this.calibrationComplete) {
        this.calibrationSamples.push(rms);
        if (this.calibrationSamples.length >= 48) this.finishCalibration();
      }

      const raw = this.calibrationComplete
        ? normalizeAudioLevel(rms, this.noiseFloor, sensitivity)
        : 0;
      if (!this.signalDetected && raw > 0.025) this.signalDetected = true;

      // Preserve consonant attack even at high smoothing, while applying a
      // longer release that keeps the mouth from chattering between syllables.
      const smoothingAmount = clamp(Number(smoothing) || 0, 0, 0.98);
      const retention = raw > this.level
        ? smoothingAmount * 0.45
        : 0.55 + smoothingAmount * 0.44;
      this.level = this.level * retention + raw * (1 - retention);

      const low = this.bandEnergy(80, 300);
      const mid = this.bandEnergy(300, 1500);
      const high = this.bandEnergy(1500, 4500);
      const speechEnergy = Math.max(0.001, low + mid + high);
      return {
        level: this.level,
        low,
        mid,
        high,
        spectralCentroid: (low * 190 + mid * 900 + high * 2800) / speechEnergy,
        bright: high / speechEnergy,
        warm: low / speechEnergy,
        articulation: clamp((this.level - 0.025) / 0.58, 0, 1),
        calibrationComplete: this.calibrationComplete,
        signalDetected: this.signalDetected,
        signalChanged: hadSignal !== this.signalDetected
      };
    }

    async stop() {
      const context = this.context;
      try { this.sourceNode?.disconnect(); } catch {}
      this.reset();
      if (context && context.state !== 'closed') {
        try { await context.close(); } catch {}
      }
    }
  }

  return { AudioAnalyzer, normalizeAudioLevel };
});
