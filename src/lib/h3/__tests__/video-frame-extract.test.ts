import { describe, expect, it } from 'vitest';
import { isSameImage, isStalePrevFrame, resolvePrevTailFrame } from '@/lib/h3/video-frame-extract';

describe('isSameImage', () => {
  it('treats identical non-empty URLs as the same image', () => {
    expect(isSameImage('data:image/png;base64,AAA', 'data:image/png;base64,AAA')).toBe(true);
    expect(isSameImage('https://x/1.png', 'https://x/1.png')).toBe(true);
  });

  it('treats different or empty values as not the same', () => {
    expect(isSameImage('data:image/png;base64,AAA', 'data:image/png;base64,BBB')).toBe(false);
    expect(isSameImage('', 'x')).toBe(false);
    expect(isSameImage(null, null)).toBe(false);
    expect(isSameImage(undefined, 'x')).toBe(false);
  });
});

describe('isStalePrevFrame', () => {
  it('detects a prev-frame asset that is the same image as the previous shot first frame', () => {
    // 导演台级联（prev-scene-cascade）/ next-scene 共享边界帧的典型形态：尾帧 == 首帧
    expect(isStalePrevFrame('data:image/png;base64,SHARED', null, 'data:image/png;base64,SHARED')).toBe(true);
    expect(isStalePrevFrame(null, 'https://x/shared.png', 'https://x/shared.png')).toBe(true);
  });

  it('treats a real distinct tail frame as not stale', () => {
    expect(isStalePrevFrame('data:image/png;base64,TAIL', null, 'data:image/png;base64,FIRST')).toBe(false);
    expect(isStalePrevFrame(null, null, '')).toBe(false);
  });
});

describe('resolvePrevTailFrame (field fallback, no video)', () => {
  it('falls back to the tail frame field when no video exists and it is a real distinct tail', async () => {
    const resolved = await resolvePrevTailFrame({
      name: '镜头1',
      lastFrameUrl: 'data:image/png;base64,TAIL',
      firstFrameUrl: 'data:image/png;base64,FIRST',
    });
    expect(resolved).toEqual({
      dataUrl: 'data:image/png;base64,TAIL',
      httpUrl: null,
      extractedFromVideo: false,
      stale: false,
    });
  });

  it('marks stale when the tail field equals the first frame (cascade placeholder)', async () => {
    const resolved = await resolvePrevTailFrame({
      name: '镜头1',
      lastFrameUrl: 'data:image/png;base64,SHARED',
      lastFrameHttpUrl: 'https://x/shared.png',
      firstFrameUrl: 'data:image/png;base64,SHARED',
    });
    expect(resolved?.stale).toBe(true);
    expect(resolved?.dataUrl).toBe('data:image/png;base64,SHARED');
  });

  it('returns null when there is no tail at all', async () => {
    expect(await resolvePrevTailFrame({ name: '镜头1' })).toBeNull();
    expect(await resolvePrevTailFrame(null)).toBeNull();
  });
});
