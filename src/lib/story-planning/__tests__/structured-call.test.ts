import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { callFeatureAPI } from '@/lib/ai/feature-router';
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

  it('requires overlong actions to be split into shots of at most 15 seconds', () => {
    const prompt = buildStructuredSystemPrompt('base prompt', 'shot-plan');

    expect(prompt).toContain('duration":number 1-15');
    expect(prompt).toContain('超过 15 秒');
    expect(prompt).toContain('拆分');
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
    vi.mocked(callFeatureAPI)
      .mockResolvedValueOnce(JSON.stringify({
        meta: metadata,
        status: 'validated',
        data: { invalid: true },
        warnings: [],
      }))
      .mockResolvedValueOnce(JSON.stringify({
        meta: metadata,
        status: 'validated',
        data: { value: 'repaired' },
        warnings: [],
      }));

    const result = await callStructured({
      systemPrompt: 'base prompt',
      userPrompt: '{}',
      schema: z.object({ value: z.string() }),
      metadata,
    });

    expect(result.data).toEqual({ value: 'repaired' });
    expect(result.repaired).toBe(true);
    expect(vi.mocked(callFeatureAPI)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(callFeatureAPI).mock.calls[0]?.[3]).toEqual(expect.objectContaining({ jsonMode: true }));
    expect(vi.mocked(callFeatureAPI).mock.calls[1]?.[3]).toEqual(expect.objectContaining({ jsonMode: true }));
  });
});
