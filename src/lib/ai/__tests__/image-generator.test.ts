import { describe, expect, it } from 'vitest';
import { extractImageResponseValue } from '@/lib/ai/image-response';
import { getImageSizeValue } from '@/lib/ai/image-generator';

describe('scene image response compatibility', () => {
  it('converts GPT Image aspect ratios into API pixel sizes', () => {
    expect(getImageSizeValue('gpt-image-1.5', '16:9')).toBe('1280x720');
  });

  it('extracts base64 images returned by compatible image gateways', () => {
    const encoded = 'A'.repeat(40);
    expect(extractImageResponseValue({ data: [{ b64_json: encoded }] }))
      .toBe(`data:image/png;base64,${encoded}`);
  });
});
