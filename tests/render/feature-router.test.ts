import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveTextGenerationFeature } from '../../src/lib/ai/feature-router.ts';

test('uses script analysis for text generation when chat is not configured', () => {
  assert.equal(resolveTextGenerationFeature('chat', { chat: false, scriptAnalysis: true }), 'script_analysis');
});

test('keeps chat as the preferred text generation feature when configured', () => {
  assert.equal(resolveTextGenerationFeature('chat', { chat: true, scriptAnalysis: true }), 'chat');
});

test('does not replace unrelated feature routing', () => {
  assert.equal(resolveTextGenerationFeature('image_understanding', { chat: false, scriptAnalysis: true }), 'image_understanding');
});
