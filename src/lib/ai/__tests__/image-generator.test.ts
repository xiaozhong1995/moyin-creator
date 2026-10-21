import { describe, expect, it } from 'vitest';
import { extractImageResponseValue } from '@/lib/ai/image-response';
import {
  checkResolutionSupport,
  getImageSizeValue,
  resolveImageSizeRequest,
} from '@/lib/ai/image-generator';

describe('scene image response compatibility', () => {
  it('converts GPT Image aspect ratios into API pixel sizes', () => {
    // 不传分辨率时保持旧行为：按宽高比取 1K 基准像素
    expect(getImageSizeValue('gpt-image-1.5', '16:9')).toBe('1280x720');
  });

  it('extracts base64 images returned by compatible image gateways', () => {
    const encoded = 'A'.repeat(40);
    expect(extractImageResponseValue({ data: [{ b64_json: encoded }] }))
      .toBe(`data:image/png;base64,${encoded}`);
  });
});

describe('resolution-aware size request', () => {
  it('sends the "2K"/"4K" shorthand for models that support it', () => {
    expect(resolveImageSizeRequest('doubao-seedream-4-0-250828', '16:9', '2K')).toMatchObject({
      size: '2K',
      resolution: '2K',
      honored: true,
    });
    expect(resolveImageSizeRequest('doubao-seedream-4-0-250828', '16:9', '4K')).toMatchObject({
      size: '4K',
      honored: true,
    });
  });

  it('scales explicit pixel sizes by the requested resolution', () => {
    // cogview 走明确像素：2K 的 16:9 = 2560x1440
    expect(resolveImageSizeRequest('cogview-4', '16:9', '2K').size).toBe('2560x1440');
    // 1K 保持基准像素
    expect(resolveImageSizeRequest('cogview-4', '16:9', '1K').size).toBe('1280x720');
  });

  it('clamps oversized pixel requests to the safe edge limit', () => {
    // 4K 的 16:9 理论值 5120x2880 超过 4096 上限，必须夹住
    const size = resolveImageSizeRequest('cogview-4', '16:9', '4K').size;
    const [width, height] = size.split('x').map(Number);
    expect(Math.max(width, height)).toBeLessThanOrEqual(4096);
    expect(width / height).toBeCloseTo(16 / 9, 1);
  });

  it('honours 2K for gpt-image-2 by asking for exactly 2048x1152', () => {
    // 实测（2026-09-25，中转站 api.floatai.cn）：请求 size=2048x1152 会如实
    // 返回 2048x1152。旧实现在这里照抄 gpt-image-1 的官方规格把 gpt-image 系
    // 封顶在 1K，于是请求体里永远只写 1280x720 —— 用户"选了 2K 还是很糊"的根因。
    const req = resolveImageSizeRequest('gpt-image-2', '16:9', '2K');
    expect(req.size).toBe('2048x1152');
    expect(req.honored).toBe(true);
    expect(req.note).toBeUndefined();
    expect(checkResolutionSupport('gpt-image-2', '2K')).toBeNull();
    // 4K 仍然超出该模型能力，必须如实告警而不是假装成功
    const fourK = resolveImageSizeRequest('gpt-image-2', '16:9', '4K');
    expect(fourK.honored).toBe(false);
    expect(fourK.size).toBe('2048x1152');
    expect(checkResolutionSupport('gpt-image-2', '4K')).toContain('gpt-image');
  });

  it('keeps 1K byte-identical to the old behaviour', () => {
    // 放开 2K 不能顺手改掉 1K 的既有行为
    expect(resolveImageSizeRequest('gpt-image-2', '16:9', '1K').size).toBe('1280x720');
    expect(resolveImageSizeRequest('gpt-image-2', '16:9').size).toBe('1280x720');
    expect(resolveImageSizeRequest('gpt-image-2', '9:16', '2K').size).toBe('1152x2048');
    expect(checkResolutionSupport('doubao-seedream-4-0-250828', '2K')).toBeNull();
  });

  it('leaves non-pixel-size models on the aspect_ratio path', () => {
    const req = resolveImageSizeRequest('flux-1.1-pro', '16:9', '2K');
    expect(req.size).toBe('16:9');
    expect(req.resolution).toBe('2K');
  });
});
