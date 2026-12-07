import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { callFeatureAPI } from '@/lib/ai/feature-router';
import { PromptBundleSetSchema } from '@/lib/story-planning/contracts';
import { buildStructuredSystemPrompt, callStructured, EmptyObjectSchema } from '@/lib/story-planning/structured-call';

vi.mock('@/lib/ai/feature-router', () => ({
  callFeatureAPI: vi.fn(),
}));

const metadata = {
  schemaVersion: 'moyin.story-planning.v1' as const,
  artifactId: 'art_expected',
  artifactType: 'scene-understanding' as const,
  runId: 'run_1',
  taskId: 'task_1',
  projectId: 'project_1',
  parentArtifactIds: [],
  sourceHash: 'hash_expected',
  skillRefs: [{ id: 'scene_understanding', version: '1.0.0', contentHash: 'skill_hash' }],
  model: { feature: 'script_analysis' as const, providerId: 'provider_1', modelId: 'model_1' },
  createdAt: 1,
};

const promptMetadata = { ...metadata, artifactType: 'prompt-bundle' as const };
const promptBundle = {
  plannedShotId: 'shot_1',
  imagePromptZh: '人物站在门边。',
  imagePrompt: 'A person stands by the door.',
  videoPromptZh: '人物缓慢推开门。',
  videoPrompt: 'The person slowly opens the door.',
  promptSections: {
    actionTimeline: [{ range: '0-3s', action: '人物推开门。' }],
    characterPerformance: '动作克制。',
    objectChanges: '门由关闭变为打开。',
    camera: '镜头缓慢推进。',
    audio: '门轴轻响。',
  },
  promptQuality: {
    dynamicVerbCount: 2,
    hasCameraMotion: true,
    hasStateTransition: true,
    hasAudio: true,
  },
};

beforeEach(() => {
  vi.mocked(callFeatureAPI).mockReset();
});

describe('structured call prompts', () => {
  it('includes the required scene-understanding data fields', () => {
    const prompt = buildStructuredSystemPrompt('base prompt', 'scene-understanding');

    expect(prompt).toContain('objective');
    expect(prompt).toContain('settingFacts');
    expect(prompt).toContain('keyEvents');
    expect(prompt).toContain('continuityNotes');
    expect(prompt).toContain('sourceText');
  });

  it('constrains shot screen-side values to the frozen protocol enum', () => {
    const prompt = buildStructuredSystemPrompt('base prompt', 'shot-plan');

    expect(prompt).toContain('"screenSide":{"subject":"left|center|right|foreground|background"}');
    expect(prompt).not.toContain('"screenSide":{}');
  });

  it('requires overlong actions to be split at the model-declared budget, capped at 15s', () => {
    const prompt = buildStructuredSystemPrompt('base prompt', 'shot-plan');

    expect(prompt).toContain('1-15 硬上限');
    expect(prompt).toContain('maxShotDuration');
    expect(prompt).toContain('不得超过 15 秒');
    expect(prompt).toContain('拆分');
  });

  it('uses the shot-merge-plan contract, not the shot-plan one, for the self-merge pass', () => {
    const prompt = buildStructuredSystemPrompt('base prompt', 'shot-merge-plan');

    expect(prompt).toContain('mergeActions');
    expect(prompt).toContain('keepShotId');
    expect(prompt).toContain('dropShotIds');
    // 不得混入 shot-plan 的镜头表契约，否则模型会被矛盾的指令搞乱
    expect(prompt).not.toContain('"totalDuration":number,"shots"');
  });

  it('normalizes model metadata to the local source hash instead of failing the call', async () => {
    vi.mocked(callFeatureAPI).mockResolvedValue(JSON.stringify({
      meta: { ...metadata, sourceHash: 'hash_changed_by_model' },
      status: 'validated',
      data: {},
      warnings: [],
    }));

    const result = await callStructured({
      systemPrompt: 'base prompt',
      userPrompt: '{}',
      schema: EmptyObjectSchema,
      metadata,
    });

    expect(result.artifact.meta.sourceHash).toBe(metadata.sourceHash);
    expect(result.artifact.warnings).toEqual([
      expect.objectContaining({ code: 'MODEL_METADATA_NORMALIZED' }),
    ]);
  });

  it('uses the expanded structured-output budget without relying on a retry', async () => {
    vi.mocked(callFeatureAPI).mockResolvedValue(JSON.stringify({
      meta: metadata,
      status: 'validated',
      data: {},
      warnings: [],
    }));

    await callStructured({
      systemPrompt: 'base prompt',
      userPrompt: '{}',
      schema: EmptyObjectSchema,
      metadata,
    });

    expect(vi.mocked(callFeatureAPI)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(callFeatureAPI).mock.calls[0]?.[3]).toEqual(expect.objectContaining({
      maxTokens: 10000,
      disableThinking: true,
      jsonMode: true,
    }));
  });

  it('repairs malformed JSON locally before requesting an AI repair', async () => {
    const valid = JSON.stringify({
      meta: metadata,
      status: 'validated',
      data: { value: '孔雨绵低声说: "别过来。"' },
      warnings: [],
    });
    const malformed = valid.replace('\\"别过来。\\"', '"别过来。"');
    vi.mocked(callFeatureAPI).mockResolvedValue(malformed);

    const result = await callStructured({
      systemPrompt: 'base prompt',
      userPrompt: '{}',
      schema: z.object({ value: z.string() }),
      metadata,
    });

    expect(result.data.value).toBe('孔雨绵低声说: "别过来。"');
    expect(result.repaired).toBe(false);
    expect(vi.mocked(callFeatureAPI)).toHaveBeenCalledTimes(1);
  });

  it('repairs data that fails the requested schema', async () => {
    const initialResponse = JSON.stringify({
      meta: metadata,
      status: 'validated',
      data: { invalid: true },
      warnings: [],
    });
    const repairedResponse = JSON.stringify({
      meta: metadata,
      status: 'validated',
      data: { value: 'repaired' },
      warnings: [],
    });
    vi.mocked(callFeatureAPI)
      .mockResolvedValueOnce(initialResponse)
      .mockResolvedValueOnce(repairedResponse);

    const result = await callStructured({
      systemPrompt: 'base prompt',
      userPrompt: '{}',
      schema: z.object({ value: z.string() }),
      metadata,
    });

    expect(result.data).toEqual({ value: 'repaired' });
    expect(result.repaired).toBe(true);
    expect(result.rawResponse).toBe(repairedResponse);
    expect(vi.mocked(callFeatureAPI)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(callFeatureAPI).mock.calls[0]?.[3]).toEqual(expect.objectContaining({ jsonMode: true }));
    expect(vi.mocked(callFeatureAPI).mock.calls[1]?.[3]).toEqual(expect.objectContaining({ jsonMode: true }));
  });

  it('tells the repair model the indexed prompt field that has the wrong type', async () => {
    vi.mocked(callFeatureAPI)
      .mockResolvedValueOnce(JSON.stringify({
        meta: promptMetadata,
        status: 'validated',
        data: { bundles: [{ ...promptBundle, videoPromptZh: { text: '人物缓慢推开门。' } }] },
        warnings: [],
      }))
      .mockResolvedValueOnce(JSON.stringify({
        meta: promptMetadata,
        status: 'validated',
        data: { bundles: [promptBundle] },
        warnings: [],
      }));

    await expect(callStructured({
      systemPrompt: 'base prompt',
      userPrompt: '{}',
      schema: PromptBundleSetSchema,
      metadata: promptMetadata,
    })).resolves.toMatchObject({ data: { bundles: [{ videoPromptZh: '人物缓慢推开门。' }] } });

    expect(String(vi.mocked(callFeatureAPI).mock.calls[1]?.[2]))
      .toContain('data.bundles[0].videoPromptZh');
  });

  it('raises a structured error instead of a raw Zod error after an invalid repair', async () => {
    const invalidResponse = JSON.stringify({
      meta: promptMetadata,
      status: 'validated',
      data: { bundles: [{ ...promptBundle, videoPromptZh: { text: '人物缓慢推开门。' } }] },
      warnings: [],
    });
    vi.mocked(callFeatureAPI)
      .mockResolvedValueOnce(invalidResponse)
      .mockResolvedValueOnce(invalidResponse);

    await expect(callStructured({
      systemPrompt: 'base prompt',
      userPrompt: '{}',
      schema: PromptBundleSetSchema,
      metadata: promptMetadata,
    })).rejects.toMatchObject({
      name: 'StructuredOutputError',
      artifactType: 'prompt-bundle',
      message: expect.stringContaining('第 1 个提示词包的 videoPromptZh 必须为文本'),
    });
  });
});
