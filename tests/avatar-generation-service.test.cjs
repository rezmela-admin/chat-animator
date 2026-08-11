const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BASE_PROMPT,
  FEATURE_PROMPTS,
  GENERATION_SIZES,
  IMAGE_MODEL,
  PROMPT_VERSION,
  cleanName,
  createClient,
  featureRetryPrompt,
  friendlyApiError
} = require('../main/avatar-generation-service');

test('the OpenAI client is configured for explicit, non-retrying image calls', () => {
  const client = createClient('sk-test-abcdefghijklmnopqrstuvwxyz');
  assert.equal(typeof client.images.edit, 'function');
  assert.equal(client.maxRetries, 0);
  assert.equal(IMAGE_MODEL, 'gpt-image-2');
  assert.equal(PROMPT_VERSION, 3);
  assert.deepEqual(GENERATION_SIZES, { base: '2560x1440', sheet: '1440x2560' });
});

test('generation prompts treat inputs as influence and request newly generated assets', () => {
  assert.match(BASE_PROMPT, /visual influence only/i);
  assert.match(BASE_PROMPT, /completely new/i);
  assert.match(BASE_PROMPT, /complete nose is visible/i);
  assert.match(BASE_PROMPT, /nose is NEVER a separate sprite/i);
  assert.match(BASE_PROMPT, /absolutely no[\s\S]+eyes[\s\S]+eyebrows[\s\S]+mouth/i);
  for (const prompt of Object.values(FEATURE_PROMPTS)) {
    assert.match(prompt, /Generate entirely new/i);
    assert.match(prompt, /#00FF00/);
    assert.match(prompt, /invisible horizontal rows/i);
    assert.match(prompt, /no text, letters, numbers, labels/i);
    assert.match(prompt, /green outline/i);
  }
  const correction = featureRetryPrompt('brows', 2, 2, new Error('The neutral sprite contains unexpected borders or labels.'));
  assert.match(correction, /CORRECTION ATTEMPT 2 OF 2/);
  assert.match(correction, /Remove every presentation mark/i);
});

test('generation helpers normalize names and translate key errors', () => {
  assert.equal(cleanName('  Example avatar  '), 'Example avatar');
  assert.match(friendlyApiError({ status: 401 }).message, /API key was rejected/);
});
