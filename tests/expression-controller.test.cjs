const test = require('node:test');
const assert = require('node:assert/strict');
const {
  chooseMouthState,
  MouthExpressionController
} = require('../src/expression-controller');

function metrics(overrides = {}) {
  return {
    level: 0,
    spectralCentroid: 900,
    low: 0.3,
    mid: 0.3,
    bright: 0.2,
    warm: 0.3,
    articulation: 0,
    ...overrides
  };
}

test('quiet audio keeps the mouth closed', () => {
  assert.equal(chooseMouthState(metrics({ level: 0.02 })), 'neutralClosed');
});

test('timbre selects rounded and tense mouth shapes', () => {
  assert.equal(chooseMouthState(metrics({ level: 0.3, warm: 0.6 })), 'rounded');
  assert.equal(chooseMouthState(metrics({ level: 0.3, bright: 0.4 })), 'wideEmphasisOpen');
  assert.equal(chooseMouthState(metrics({ level: 0.07, spectralCentroid: 2200 })), 'narrowTense');
});

test('controller throttles sprite changes but still animates scale', () => {
  const controller = new MouthExpressionController();
  const first = controller.update(metrics({ level: 0.4, articulation: 0.8 }), 200);
  assert.equal(first.changed, true);
  assert.equal(first.state, 'mediumSpeakingOpen');
  const throttled = controller.update(metrics({ level: 0 }), 250);
  assert.equal(throttled.changed, false);
  assert.equal(throttled.state, 'mediumSpeakingOpen');
  assert.ok(throttled.scaleX >= 0.88 && throttled.scaleX <= 1.16);
  assert.ok(throttled.scaleY >= 0.86 && throttled.scaleY <= 1.28);
});

test('articulation control changes expression intensity independently', () => {
  const subtle = new MouthExpressionController().update(metrics({ level: 0.18, articulation: 0.3 }), 200, 0.5);
  const emphatic = new MouthExpressionController().update(metrics({ level: 0.18, articulation: 0.3 }), 200, 2.5);
  assert.notEqual(subtle.state, emphatic.state);
  assert.ok(emphatic.scaleY > subtle.scaleY);
});
