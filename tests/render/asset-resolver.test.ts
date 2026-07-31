import assert from 'node:assert/strict';
import test from 'node:test';
import { assetDedupKey, classifyUri, toLocalUri } from '../../src/lib/render/asset-resolver.ts';

test('classifies and canonicalizes supported image URI forms', () => {
  assert.equal(classifyUri('local-image://shots/a.png'), 'local-image');
  assert.equal(classifyUri('file:///tmp/a.png'), 'local-file');
  assert.equal(classifyUri('/tmp/a.png'), 'local-file');
  assert.equal(classifyUri('https://example.com/a.png'), 'remote');
  assert.equal(classifyUri('data:image/png;base64,AA=='), 'data-url');
  assert.equal(toLocalUri('file:///tmp/a%20b.png'), 'local-image:///tmp/a b.png');
  assert.equal(toLocalUri('/tmp/../secret.png'), undefined);
  assert.equal(assetDedupKey('HTTPS://EXAMPLE.COM/A.PNG'), 'https://example.com/a.png');
});
