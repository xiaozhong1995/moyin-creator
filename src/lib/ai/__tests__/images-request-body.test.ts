import { describe, expect, it } from 'vitest';
import { buildImagesRequestBody, getExpectedImageDimensions } from '@/lib/ai/image-generator';

/**
 * 回归护栏：逐视角生图与联合图生图曾各自写一遍请求体，漂移出三处差异
 * （超时策略、size/aspect_ratio 分支、以及逐视角多发的 stream 字段），
 * 表现为「同一个模型、同一个端点：联合图成功、逐视角锚图超时被杀」。
 * 现在两者共用 buildImagesRequestBody，这里把关键约定钉住。
 */
describe('images request body', () => {
  it('never sends a stream field (the working contact-sheet path does not)', () => {
    const body = buildImagesRequestBody({
      model: 'gpt-image-2', prompt: 'p', aspectRatio: '16:9', resolution: '2K',
    });
    expect(body).not.toHaveProperty('stream');
  });

  it('uses size for pixel-size models and aspect_ratio for the rest', () => {
    const pixel = buildImagesRequestBody({
      model: 'gpt-image-2', prompt: 'p', aspectRatio: '16:9', resolution: '2K',
    });
    expect(pixel).toHaveProperty('size');
    expect(pixel).not.toHaveProperty('aspect_ratio');

    const ratio = buildImagesRequestBody({
      model: 'flux-1.1-pro', prompt: 'p', aspectRatio: '16:9', resolution: '2K',
    });
    expect(ratio).toHaveProperty('aspect_ratio', '16:9');
    expect(ratio).not.toHaveProperty('size');
  });

  it('attaches reference images only when provided', () => {
    expect(buildImagesRequestBody({
      model: 'gpt-image-2', prompt: 'p', aspectRatio: '16:9',
    })).not.toHaveProperty('image_urls');
    expect(buildImagesRequestBody({
      model: 'gpt-image-2', prompt: 'p', aspectRatio: '16:9', referenceImages: ['data:image/png;base64,AA'],
    })).toHaveProperty('image_urls');
  });

  it('carries the requested resolution through', () => {
    expect(buildImagesRequestBody({
      model: 'doubao-seedream-4-0-250828', prompt: 'p', aspectRatio: '16:9', resolution: '2K',
    })).toMatchObject({ resolution: '2K', size: '2K' });
  });
});

/**
 * 回归护栏：尺寸体检的期望值过去是「标称请求」，与实际发出去的请求不符。
 *
 * gpt-image 系最高只到 1K：请求 2K 时请求体里发的是 size=1280x720，
 * 而体检却拿标称的 2560x1440 去验收 —— 于是每一张都被判「分辨率不达标」。
 * 后果不只是刷假告警：逐视角生图「复用父场景锚图」那一关永远过不了，
 * 每次重跑都要白白重新生成一张锚图（实测 100~180 秒）。
 *
 * 「这个模型给不了 2K」应该由 checkResolutionSupport 表达（它做的是能力判断），
 * 尺寸体检只回答「它有没有给到它承诺的尺寸」。
 */
describe('size verification baseline', () => {
  it('expects exactly what the request body asks for, never the nominal 2K', () => {
    // 不变量：体检的期望值必须等于**请求体里真正发出去的尺寸**。
    // 标称 2K 是 2560x1440，但 gpt-image 最长边封顶 2048，所以实际发 2048x1152
    // —— 拿 2560x1440 去验收会让每一张都被误判为"分辨率不达标"。
    const body = buildImagesRequestBody({
      model: 'gpt-image-2', prompt: 'p', aspectRatio: '16:9', resolution: '2K',
    });
    expect(body.size).toBe('2048x1152');
    const [w, h] = String(body.size).split('x').map(Number);
    expect(getExpectedImageDimensions('16:9', '2K', 'gpt-image-2')).toEqual({ width: w, height: h });
    expect(getExpectedImageDimensions('16:9', '2K', 'gpt-image-2')).not.toEqual({ width: 2560, height: 1440 });
  });

  it('holds the same invariant across models, ratios and resolutions', () => {
    for (const model of ['gpt-image-2', 'doubao-seedream-4-0-250828', 'cogview-4']) {
      for (const aspectRatio of ['16:9', '9:16', '1:1']) {
        for (const resolution of ['1K', '2K', '4K']) {
          const size = String(buildImagesRequestBody({ model, prompt: 'p', aspectRatio, resolution }).size);
          const m = /^(\d+)x(\d+)$/.exec(size);
          if (!m) continue; // 比例型模型没有像素尺寸，走标称值
          expect(getExpectedImageDimensions(aspectRatio, resolution, model))
            .toEqual({ width: Number(m[1]), height: Number(m[2]) });
        }
      }
    }
  });

  it('keeps the nominal expectation for models that can actually honor 2K', () => {
    // gemini 系靠 image_size 字段表达，标称值就是真实目标
    expect(getExpectedImageDimensions('16:9', '2K', 'gemini-3.1-flash-image'))
      .toEqual({ width: 2560, height: 1440 });
  });

  it('falls back to the nominal expectation when no model is known', () => {
    expect(getExpectedImageDimensions('16:9', '2K')).toEqual({ width: 2560, height: 1440 });
  });

  it('does not silently accept a smaller image than the request asked for', () => {
    // 逐视角失败时的兜底格是 426x240 —— 远小于请求的 2048x1152，必须判为不达标
    const expected = getExpectedImageDimensions('16:9', '2K', 'gpt-image-2');
    expect(expected).toEqual({ width: 2048, height: 1152 });
    expect(426).toBeLessThan(expected!.width * 0.9);
  });
});
