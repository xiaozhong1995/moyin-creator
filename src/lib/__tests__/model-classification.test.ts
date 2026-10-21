import { describe, expect, it } from 'vitest';
import { classifyModelByName } from '@/lib/api-key-manager';

describe('classifyModelByName — image generation capability', () => {
  it('classifies the Nano Banana family as image_generation (names have no "image")', () => {
    expect(classifyModelByName('gemini-nano-banana-2.1')).toContain('image_generation');
    expect(classifyModelByName('gemini-nano-banana-2.2')).toContain('image_generation');
    expect(classifyModelByName('nano-banana-2')).toContain('image_generation');
    expect(classifyModelByName('nano-banana-pro')).toContain('image_generation');
    expect(classifyModelByName('fal-ai/nano-banana')).toContain('image_generation');
  });

  it('keeps classic Gemini image models classified as image_generation', () => {
    expect(classifyModelByName('gemini-3-pro-image-preview')).toContain('image_generation');
    expect(classifyModelByName('gemini-imagen')).toContain('image_generation');
  });

  it('does not regress text/chat model classification', () => {
    expect(classifyModelByName('gemini-3-pro-preview')).toEqual(['text']);
    expect(classifyModelByName('deepseek-v3.2')).toEqual(['text']);
    expect(classifyModelByName('glm-4.7')).toEqual(['text']);
  });

  it('does not misclassify video models as image_generation', () => {
    expect(classifyModelByName('veo3.1')).toEqual(['video_generation']);
    expect(classifyModelByName('sora-2-all')).toEqual(['video_generation']);
    expect(classifyModelByName('doubao-seedance-1-5-pro-251215')).toEqual(['video_generation']);
  });
});
