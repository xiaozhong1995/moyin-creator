import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultDataStorySpec, normalizeDataStory } from '../../src/lib/data-story.ts';

test('normalizes data-story JSON and clamps the highlighted point', () => {
  const result = normalizeDataStory({
    headline: '价格',
    chartType: 'line',
    labels: ['一', '二'],
    values: ['12', 26, 'invalid'],
    highlightIndex: 99,
  });
  assert.equal(result.chartType, 'line');
  assert.deepEqual(result.values, [12, 26]);
  assert.equal(result.highlightIndex, 1);
  assert.equal(result.disclaimer, defaultDataStorySpec().disclaimer);
});

test('rejects unsupported chart behavior by falling back to bar', () => {
  const result = normalizeDataStory({ chartType: 'pie', layoutAnchor: 'center', animationPreset: 'bounce' });
  assert.equal(result.chartType, 'bar');
  assert.equal(result.layoutAnchor, 'bottom_right');
  assert.equal(result.animationPreset, 'rise_then_highlight');
});
