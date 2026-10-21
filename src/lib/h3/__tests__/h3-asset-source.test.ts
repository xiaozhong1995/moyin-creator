import { describe, expect, it, vi } from 'vitest';
import {
  isInlineDataUrl,
  isPublicHttpUrl,
  normalizeAudioDataUrl,
  resolveH3AssetSource,
  toPersistableHttpUrl,
} from '@/lib/h3/h3-asset-source';

const IMG_BASE64 = 'data:image/png;base64,AAAA';
const AUDIO_BASE64 = 'data:audio/mpeg;base64,BBBB';
const LOCAL_IMG = 'local-image://scenes/ref-1.png';
const LOCAL_AUDIO = 'local-image://videos/voice-1.mp3';

function makeDeps(overrides: Partial<{
  readLocalAsBase64: (path: string) => Promise<string | null>;
  uploadToHttpUrl: (source: string, uploadName?: string) => Promise<string>;
}> = {}) {
  return {
    readLocalAsBase64: overrides.readLocalAsBase64 ?? vi.fn(async () => IMG_BASE64),
    uploadToHttpUrl: overrides.uploadToHttpUrl ?? vi.fn(async () => 'https://img.example/uploaded.png'),
  };
}

describe('H3 素材地址判定', () => {
  it('只把 http(s) 认作公网地址', () => {
    expect(isPublicHttpUrl('https://img.example/a.png')).toBe(true);
    expect(isPublicHttpUrl('http://img.example/a.png')).toBe(true);
    expect(isPublicHttpUrl('local-image://scenes/a.png')).toBe(false);
    expect(isPublicHttpUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(isPublicHttpUrl('')).toBe(false);
    expect(isPublicHttpUrl(null)).toBe(false);
  });

  it('识别内联 data URL', () => {
    expect(isInlineDataUrl('data:image/png;base64,AAAA')).toBe(true);
    expect(isInlineDataUrl('data:audio/mpeg;base64,BBBB')).toBe(true);
    expect(isInlineDataUrl('https://img.example/a.png')).toBe(false);
  });
});

describe('resolveH3AssetSource', () => {
  it('已有公网 httpUrl 时直接复用，不做转码也不上传', async () => {
    const deps = makeDeps();
    const resolved = await resolveH3AssetSource(
      { dataUrl: IMG_BASE64, httpUrl: 'https://img.example/ref.png' },
      { kind: 'image', deps }
    );
    expect(resolved).toEqual({ value: 'https://img.example/ref.png', source: 'http' });
    expect(deps.readLocalAsBase64).not.toHaveBeenCalled();
    expect(deps.uploadToHttpUrl).not.toHaveBeenCalled();
  });

  it('local-image:// 被写进 httpUrl 时不会被当成公网地址（回归：素材库选图）', async () => {
    const deps = makeDeps();
    const resolved = await resolveH3AssetSource(
      { dataUrl: LOCAL_IMG, httpUrl: LOCAL_IMG },
      { kind: 'image', deps }
    );
    expect(resolved).toEqual({ value: IMG_BASE64, source: 'base64' });
    expect(deps.readLocalAsBase64).toHaveBeenCalledWith(LOCAL_IMG);
    expect(deps.uploadToHttpUrl).not.toHaveBeenCalled();
  });

  it('图片：data URL 直接内联，不依赖图床', async () => {
    const deps = makeDeps();
    const resolved = await resolveH3AssetSource(
      { dataUrl: IMG_BASE64, httpUrl: null },
      { kind: 'image', deps }
    );
    expect(resolved).toEqual({ value: IMG_BASE64, source: 'base64' });
    expect(deps.uploadToHttpUrl).not.toHaveBeenCalled();
  });

  it('图片：本地文件就地转 base64 内联', async () => {
    const deps = makeDeps();
    const resolved = await resolveH3AssetSource(
      { dataUrl: LOCAL_IMG, httpUrl: null },
      { kind: 'image', deps }
    );
    expect(resolved).toEqual({ value: IMG_BASE64, source: 'base64' });
  });

  it('图片：httpUrl 是非公网脏数据且无本地数据时抛出可定位错误', async () => {
    const deps = makeDeps();
    await expect(
      resolveH3AssetSource(
        { dataUrl: '', httpUrl: 'local-image://scenes/gone.png' },
        { kind: 'image', deps }
      )
    ).rejects.toThrow(/素材缺少可用数据/);
    expect(deps.uploadToHttpUrl).not.toHaveBeenCalled();
  });

  it('音频：优先上传图床', async () => {
    const deps = makeDeps({ uploadToHttpUrl: vi.fn(async () => 'https://img.example/voice.mp3') });
    const resolved = await resolveH3AssetSource(
      { dataUrl: AUDIO_BASE64, httpUrl: null },
      { kind: 'audio', deps }
    );
    expect(resolved).toEqual({ value: 'https://img.example/voice.mp3', source: 'upload' });
    expect(deps.uploadToHttpUrl).toHaveBeenCalledWith(AUDIO_BASE64, undefined);
  });

  it('音频：图床不可用时回退 base64 内联', async () => {
    const deps = makeDeps({
      uploadToHttpUrl: vi.fn(async () => {
        throw new Error('图床未配置，请在设置中配置图床 API Key');
      }),
    });
    const resolved = await resolveH3AssetSource(
      { dataUrl: AUDIO_BASE64, httpUrl: null },
      { kind: 'audio', deps }
    );
    expect(resolved).toEqual({ value: AUDIO_BASE64, source: 'base64' });
  });

  it('音频：本地文件 + 图床失败 → 本地转 base64 兜底', async () => {
    const deps = makeDeps({
      readLocalAsBase64: vi.fn(async () => AUDIO_BASE64),
      uploadToHttpUrl: vi.fn(async () => {
        throw new Error('upload failed');
      }),
    });
    const resolved = await resolveH3AssetSource(
      { dataUrl: LOCAL_AUDIO, httpUrl: null },
      { kind: 'audio', deps }
    );
    expect(resolved).toEqual({ value: AUDIO_BASE64, source: 'base64' });
  });

  it('音频：图床返回非公网地址时改用 base64', async () => {
    const deps = makeDeps({ uploadToHttpUrl: vi.fn(async () => 'local-image://videos/x.mp3') });
    const resolved = await resolveH3AssetSource(
      { dataUrl: AUDIO_BASE64, httpUrl: null },
      { kind: 'audio', deps }
    );
    expect(resolved).toEqual({ value: AUDIO_BASE64, source: 'base64' });
  });

  it('素材彻底不可用时抛出可定位的错误', async () => {
    const deps = makeDeps({
      readLocalAsBase64: vi.fn(async () => null),
      uploadToHttpUrl: vi.fn(async () => {
        throw new Error('图床未配置');
      }),
    });
    await expect(
      resolveH3AssetSource({ dataUrl: '', httpUrl: null }, { kind: 'image', deps })
    ).rejects.toThrow(/素材缺少可用数据/);
    await expect(
      resolveH3AssetSource({ dataUrl: LOCAL_IMG, httpUrl: null }, { kind: 'audio', deps })
    ).rejects.toThrow(/图床失败/);
  });

  it('显式 preferUpload 可让图片也优先走图床', async () => {
    const deps = makeDeps({ uploadToHttpUrl: vi.fn(async () => 'https://img.example/img.png') });
    const resolved = await resolveH3AssetSource(
      { dataUrl: IMG_BASE64, httpUrl: null },
      { kind: 'image', preferUpload: true, deps }
    );
    expect(resolved).toEqual({ value: 'https://img.example/img.png', source: 'upload' });
  });

  it('只有 base64 来源不落 httpUrl 字段（避免持久化膨胀）', () => {
    expect(toPersistableHttpUrl({ value: IMG_BASE64, source: 'base64' })).toBeNull();
    expect(toPersistableHttpUrl({ value: 'https://img.example/a.png', source: 'http' })).toBe(
      'https://img.example/a.png'
    );
    expect(toPersistableHttpUrl({ value: 'https://img.example/a.png', source: 'upload' })).toBe(
      'https://img.example/a.png'
    );
  });

  describe('normalizeAudioDataUrl（官方 MIME 集合 [audio/mpeg, audio/wav, audio/mp4, audio/flac]）', () => {
    it('视频 MP4 → audio/mp4（不是 video/mp4）', () => {
      expect(normalizeAudioDataUrl('data:video/mp4;base64,QUJD')).toBe('data:audio/mp4;base64,QUJD');
      expect(normalizeAudioDataUrl('data:audio/mp4;base64,QUJD')).toBe('data:audio/mp4;base64,QUJD');
    });

    it('MP3 → audio/mpeg', () => {
      expect(normalizeAudioDataUrl('data:audio/mp3;base64,QUJD')).toBe('data:audio/mpeg;base64,QUJD');
      expect(normalizeAudioDataUrl('data:audio/mpeg;base64,QUJD')).toBe('data:audio/mpeg;base64,QUJD');
    });

    it('WAV/FLAC 变体 → audio/wav / audio/flac', () => {
      expect(normalizeAudioDataUrl('data:audio/x-wav;base64,QUJD')).toBe('data:audio/wav;base64,QUJD');
      expect(normalizeAudioDataUrl('data:audio/x-flac;base64,QUJD')).toBe('data:audio/flac;base64,QUJD');
    });

    it('http URL 与已合规 MIME 原样返回', () => {
      expect(normalizeAudioDataUrl('https://cdn.example/a.mp3')).toBe('https://cdn.example/a.mp3');
      expect(normalizeAudioDataUrl('data:image/png;base64,QUJD')).toBe('data:image/png;base64,QUJD');
    });
  });

  it('音频/视频素材内联时 MIME 被规范化（video/mp4 → audio/mp4）', async () => {
    const deps = makeDeps({ readLocalAsBase64: vi.fn(async () => 'data:video/mp4;base64,QUJD') });
    const resolved = await resolveH3AssetSource(
      { dataUrl: LOCAL_IMG, httpUrl: null },
      { kind: 'video', preferUpload: false, deps }
    );
    expect(resolved).toEqual({ value: 'data:audio/mp4;base64,QUJD', source: 'base64' });
  });
});
