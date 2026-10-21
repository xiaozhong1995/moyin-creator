import { describe, expect, it } from 'vitest';
import { resolveImageApiFormat } from '@/lib/api-key-manager';

describe('image API format routing by model name', () => {
  it('routes Nano Banana series to chat completions (they have no "image" in the name)', () => {
    expect(resolveImageApiFormat(undefined, 'gemini-nano-banana-2.1')).toBe('openai_chat');
    expect(resolveImageApiFormat(undefined, 'gemini-nano-banana-2.2')).toBe('openai_chat');
  });

  it('routes Gemini image models to chat completions', () => {
    expect(resolveImageApiFormat(undefined, 'gemini-3.1-flash-image')).toBe('openai_chat');
    expect(resolveImageApiFormat(undefined, 'gemini-3-pro-image-preview')).toBe('openai_chat');
  });

  it('routes gpt-image family (incl. 2.5 variants) to images/generations', () => {
    expect(resolveImageApiFormat(undefined, 'gpt-image-2')).toBe('openai_images');
    expect(resolveImageApiFormat(undefined, 'gpt-image-2.5-flare')).toBe('openai_images');
    expect(resolveImageApiFormat(undefined, 'gpt-image-2.5-sunburst')).toBe('openai_images');
    expect(resolveImageApiFormat(undefined, 'dall-e-3')).toBe('openai_images');
  });

  it('prefers explicit endpoint metadata when present', () => {
    // 如果中转站给了端点类型，优先用元数据而不是名字猜
    expect(resolveImageApiFormat(['image-generation'], 'gemini-nano-banana-2.1')).toBe('openai_images');
    expect(resolveImageApiFormat(['openai'], 'gemini-nano-banana-2.1')).toBe('openai_chat');
    expect(resolveImageApiFormat(['gemini', 'openai'], 'gemini-nano-banana-2.1')).toBe('openai_chat');
    // 只有 'gemini'（不在映射表里的键）→ 沿用既有行为 unsupported
    expect(resolveImageApiFormat(['gemini'], 'gemini-nano-banana-2.1')).toBe('unsupported');
  });
});
