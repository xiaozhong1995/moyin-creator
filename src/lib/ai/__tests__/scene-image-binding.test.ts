import { beforeEach, describe, expect, it } from 'vitest';
import { useAPIConfigStore, type IProvider } from '@/stores/api-config-store';
import { getSceneImageFeatureConfig } from '@/lib/ai/feature-router';

/**
 * 回归护栏：「场景生成」这个绑定曾经完全没被读取。
 *
 * 设置面板一直提供「场景生成」入口，但场景生图代码一律直接读
 * `getFeatureConfig('character_generation')`，于是这个绑定改了也毫无效果 ——
 * 用户想把场景换成真 2K 的 gemini-3-pro-image-preview，实际发出去的仍是
 * 角色生成绑定的 gpt-image-2，怎么改都拿不到 2K。
 */
const teamorouter: IProvider = {
  id: 'provider-teamo',
  name: 'teamorouter-gpt',
  platform: 'custom',
  baseUrl: 'https://api.floatai.cn/v1',
  apiKey: 'sk-test',
  model: ['gpt-image-2', 'gemini-3-pro-image-preview'],
} as IProvider;

function setProviders(providers: IProvider[], bindings: Record<string, string[] | null>) {
  useAPIConfigStore.setState({
    providers,
    featureBindings: bindings as never,
  });
}

describe('scene image feature binding', () => {
  beforeEach(() => {
    setProviders([teamorouter], {});
  });

  it('uses 场景生成 when it is bound (so the 2K model can be chosen independently)', () => {
    setProviders([teamorouter], {
      scene_generation: ['provider-teamo:gemini-3-pro-image-preview'],
      character_generation: ['provider-teamo:gpt-image-2'],
    });
    const config = getSceneImageFeatureConfig();
    expect(config?.model).toBe('gemini-3-pro-image-preview');
    expect(config?.feature).toBe('scene_generation');
  });

  it('falls back to 角色生成 when 场景生成 is unbound (keeps old behaviour working)', () => {
    setProviders([teamorouter], {
      character_generation: ['provider-teamo:gpt-image-2'],
    });
    const config = getSceneImageFeatureConfig();
    expect(config?.model).toBe('gpt-image-2');
    expect(config?.feature).toBe('character_generation');
  });

  it('falls back when 场景生成 points at a provider that no longer exists (dangling binding)', () => {
    setProviders([teamorouter], {
      scene_generation: ['1ff7ac47-dead-provider:gemini-3-pro-image-preview'],
      character_generation: ['provider-teamo:gpt-image-2'],
    });
    expect(getSceneImageFeatureConfig()?.model).toBe('gpt-image-2');
  });

  it('returns null when neither feature is bound', () => {
    setProviders([teamorouter], { scene_generation: null, character_generation: null });
    expect(getSceneImageFeatureConfig()).toBeNull();
  });
});
