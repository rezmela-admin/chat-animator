const test = require('node:test');
const assert = require('node:assert/strict');
const { AudioAnalyzer, normalizeAudioLevel } = require('../src/audio-analyzer');

test('audio sampling reuses buffers and reports a signal found during calibration', () => {
  const analyzer = new AudioAnalyzer();
  analyzer.context = { sampleRate: 48000 };
  analyzer.mode = 'input';
  analyzer.timeData = new Uint8Array(512);
  analyzer.frequencyData = new Uint8Array(256);
  analyzer.analyser = {
    getByteTimeDomainData: data => data.fill(154),
    getByteFrequencyData: data => data.fill(32)
  };
  const originalTimeData = analyzer.timeData;
  const originalFrequencyData = analyzer.frequencyData;
  let result;
  for (let index = 0; index < 48; index += 1) result = analyzer.sample(1.4, 0.78);
  assert.equal(result.calibrationComplete, true);
  assert.equal(result.signalDetected, true);
  assert.equal(result.signalChanged, true);
  assert.equal(analyzer.timeData, originalTimeData);
  assert.equal(analyzer.frequencyData, originalFrequencyData);
});

test('loopback level curve makes normal digital voice useful without maximum gain', () => {
  const ordinaryVoice = normalizeAudioLevel(0.02, 0.0005, 1);
  const boostedVoice = normalizeAudioLevel(0.02, 0.0005, 6);
  assert.ok(ordinaryVoice > 0.35 && ordinaryVoice < 0.6);
  assert.ok(boostedVoice > ordinaryVoice);
  assert.equal(normalizeAudioLevel(0, 0.0005, 1), 0);
});

test('high smoothing preserves a fast attack for loopback speech', () => {
  const analyzer = new AudioAnalyzer();
  analyzer.context = { sampleRate: 48000 };
  analyzer.mode = 'loopback';
  analyzer.noiseFloor = 0.0005;
  analyzer.calibrationComplete = true;
  analyzer.timeData = new Uint8Array(512);
  analyzer.frequencyData = new Uint8Array(256);
  analyzer.analyser = {
    getByteTimeDomainData: data => data.fill(141),
    getByteFrequencyData: data => data.fill(32)
  };
  const result = analyzer.sample(1, 0.98);
  assert.ok(result.level > 0.25);
});
