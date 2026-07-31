import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGenericAnglePrompt } from '../../src/lib/ai/angle-switch-service.ts';

test('builds an edit prompt that preserves the reference and changes the selected angle', () => {
  const prompt = buildGenericAnglePrompt('left-side', 'high-angle', 'close-up');

  assert.match(prompt, /preserving the exact character identity/);
  assert.match(prompt, /left side view high-angle shot close-up/);
  assert.match(prompt, /Do not add or remove characters or objects/);
});
