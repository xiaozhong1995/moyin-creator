import { describe, expect, it } from 'vitest';
import {
  resolveOmniWorkflow,
  validateH3Params,
  buildDegradedOmniBody,
  isGenericParamValueError,
  H3_WORKFLOWS,
  type GenerateH3VideoParams,
} from '@/lib/h3/h3-api';

describe('resolveOmniWorkflow（全能参考工作流）', () => {
  it('所有时长都使用 minimax_h3_zm_u24', () => {
    expect(H3_WORKFLOWS.omni).toBe('minimax_h3_zm_u24');
    expect(H3_WORKFLOWS.omni15).toBe('minimax_h3_zm_u24');
    expect(resolveOmniWorkflow(5)).toBe('minimax_h3_zm_u24');
    expect(resolveOmniWorkflow(10)).toBe('minimax_h3_zm_u24');
    expect(resolveOmniWorkflow(undefined)).toBe('minimax_h3_zm_u24');
    expect(resolveOmniWorkflow(11)).toBe('minimax_h3_zm_u24');
    expect(resolveOmniWorkflow(15)).toBe('minimax_h3_zm_u24');
  });
});

describe('validateH3Params（全能参考双工作流）', () => {
  const base = (overrides: Partial<GenerateH3VideoParams> = {}): GenerateH3VideoParams => ({
    mode: 'omni',
    prompt: 'A woman walks through the hall.',
    duration: 8,
    resolution: '768p竖',
    refImageUrls: ['https://img.example/a.png'],
    ...overrides,
  });

  it('1:1 分辨率对两个工作流都被拒绝（接口参数值非法）', () => {
    expect(() => validateH3Params(base({ duration: 15, resolution: '768p(1:1)' }))).toThrow(/分辨率/);
    expect(() => validateH3Params(base({ duration: 10, resolution: '480p(1:1)' }))).toThrow(/分辨率/);
  });

  it('竖/横 分辨率可通过', () => {
    expect(() => validateH3Params(base({ duration: 15, resolution: '768p竖' }))).not.toThrow();
    expect(() => validateH3Params(base({ duration: 10, resolution: '480p横' }))).not.toThrow();
  });

  it('11-15s 允许 prompt 超过 10000（_15s 上限 20000）', () => {
    const longPrompt = 'A'.repeat(15000);
    expect(() => validateH3Params(base({ duration: 15, prompt: longPrompt }))).not.toThrow();
    expect(() => validateH3Params(base({ duration: 10, prompt: longPrompt }))).toThrow(/10000/);
  });

  it('时长 16s 超出上限被拒绝', () => {
    expect(() => validateH3Params(base({ duration: 16 }))).toThrow(/时长/);
  });

  it('缺少参考图被拒绝', () => {
    expect(() => validateH3Params(base({ refImageUrls: [] }))).toThrow(/参考图/);
  });
});

describe('buildDegradedOmniBody（参数降级）', () => {
  const full = {
    prompt: 'x',
    duration: 15,
    resolution: '768p竖',
    ref_image_0: 'https://img/0',
    ref_image_1: 'https://img/1',
    ref_audio_0: 'https://aud/0',
  };

  it('去参考音频时保留图片与核心参数', () => {
    const degraded = buildDegradedOmniBody(full, true, false);
    expect(degraded.ref_image_0).toBe(full.ref_image_0);
    expect(degraded.ref_audio_0).toBeUndefined();
    expect(degraded.duration).toBe(15);
  });

  it('去参考图片时保留音频与核心参数', () => {
    const degraded = buildDegradedOmniBody(full, false, true);
    expect(degraded.ref_image_0).toBeUndefined();
    expect(degraded.ref_audio_0).toBe(full.ref_audio_0);
  });

  it('全部去掉后仅剩提示词/时长/分辨率', () => {
    const degraded = buildDegradedOmniBody(full, true, true);
    expect(Object.keys(degraded)).toEqual(['prompt', 'duration', 'resolution']);
  });
});

describe('isGenericParamValueError', () => {
  it('笼统"参数值非法"判定为可降级', () => {
    expect(isGenericParamValueError('H3 任务提交失败: 参数值非法 (request_id: xxx)')).toBe(true);
    expect(isGenericParamValueError('invalid parameter')).toBe(true);
  });

  it('点名参数的错误（如 duration 超限）不降级', () => {
    expect(isGenericParamValueError('参数: duration 的值: 15 大于最大值 10')).toBe(false);
  });
});
