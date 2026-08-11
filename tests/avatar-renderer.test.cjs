const assert = require('node:assert/strict');
const test = require('node:test');
const { AvatarRenderer } = require('../src/avatar-renderer');

test('renderer selects the transform saved for the active facial state', () => {
  const renderer = Object.create(AvatarRenderer.prototype);
  renderer.assets = {
    mouth: {
      sprites: {
        neutralClosed: { x: 0, y: 0, width: 10, height: 10 },
        rounded: { x: 10, y: 0, width: 10, height: 10 }
      }
    }
  };
  renderer.definition = {
    layout: { mouth: { x: 0.4, y: 0.4, width: 0.2, height: 0.1 } },
    tuning: {
      layout: {
        mouth: {
          states: {
            rounded: { x: 0.35, y: 0.36, width: 0.3, height: 0.2 }
          }
        }
      }
    }
  };

  assert.deepEqual(renderer.stateData('mouth', 'neutralClosed').layout, renderer.definition.layout.mouth);
  assert.deepEqual(
    renderer.stateData('mouth', 'rounded').layout,
    renderer.definition.tuning.layout.mouth.states.rounded
  );
});
