import { describe, expect, it, vi } from 'vitest';
import { callStructured } from '@/lib/story-planning/structured-call';

vi.mock('@/lib/story-planning/structured-call', () => ({ callStructured: vi.fn() }));
vi.mock('@/lib/story-planning/metadata', () => ({
  createArtifactMeta: (meta: Record<string, unknown>) => ({
    schemaVersion: 'moyin.story-planning.v1', artifactId: 'art_generated', artifactType: 'shot-plan',
    runId: 'run_1', taskId: 'task_1', projectId: 'project_1', parentArtifactIds: [], sourceHash: 'hash',
    skillRefs: [], model: { feature: 'script_analysis', providerId: 'provider', modelId: 'model' }, createdAt: 1,
    ...meta,
  }),
}));
vi.mock('@/lib/skills/builtin', () => ({
  getPlanningSkill: vi.fn().mockResolvedValue({ id: 'shot_planning', version: '1.0.0', contentHash: 'hash', content: 'planning rules' }),
}));
import { resolveSceneShotBudget, resolveMaxShotDuration, planSceneShots, splitStoryBeatsForShotPlanning } from '@/lib/story-planning/shot-planner';
import * as promptPlanner from '@/lib/story-planning/prompt-planner';

const promptBundle = {
  plannedShotId: 'shot_1',
  imagePromptZh: '人物站在门边。',
  imagePrompt: 'A person stands by the door.',
  videoPromptZh: '人物推开门。',
  videoPrompt: 'The person opens the door.',
  promptSections: {
    actionTimeline: [{ range: '0-3s', action: '人物推开门。' }],
    characterPerformance: '动作克制。',
    objectChanges: '门由关闭变为打开。',
    camera: '镜头推进。',
    audio: '门轴轻响。',
  },
  promptQuality: {
    dynamicVerbCount: 2,
    hasCameraMotion: true,
    hasStateTransition: true,
    hasAudio: true,
  },
};

describe('shot planning batches', () => {
  it('prefers the model-declared scene budget, falling back to a formula', () => {
    // 模型自定的 shotCountTarget 优先
    expect(resolveSceneShotBudget({ sceneBudget: { shotCountTarget: 4 }, beats: Array(10).fill(0) })).toBe(4);
    // 模型未输出预算 → 兜底公式
    expect(resolveSceneShotBudget({ beats: [1] })).toBe(4);
    expect(resolveSceneShotBudget({ beats: [1, 2, 3, 4, 5] })).toBe(7);
    expect(resolveSceneShotBudget({ beats: Array(12).fill(0) })).toBe(8);
    // 模型给了非法值（0/负数）→ 视为缺失，走兜底
    expect(resolveSceneShotBudget({ sceneBudget: { shotCountTarget: 0 }, beats: [1, 2, 3, 4, 5] })).toBe(7);
    // 单镜时长上限：模型自定优先，缺省/越界回退 15（schema 硬上限）
    expect(resolveMaxShotDuration({ sceneBudget: { maxShotDuration: 8 } })).toBe(8);
    expect(resolveMaxShotDuration({ sceneBudget: {} })).toBe(15);
    expect(resolveMaxShotDuration({ sceneBudget: { maxShotDuration: 30 } })).toBe(15);
  });

  it('passes cumulative scene-budget usage into each batch request', async () => {
    const beats = Array.from({ length: 4 }, (_, index) => ({
      id: `beat_${index + 1}`,
      order: index + 1,
      title: `节拍${index + 1}`,
      sourceText: '甲走进屋。',
      narrativeFunction: 'development' as const,
      action: '甲走进屋。',
      emotionalChange: '无变化',
      mustShow: ['甲进屋'],
      optionalShow: [],
      durationEstimate: 3,
      durationReason: '短动作',
      shotCountEstimate: { min: 1, max: 1 },
    }));
    const makeShot = (order: number) => ({
      beatId: `beat_${order}`, sourceText: '甲走进屋。', narrativeFunction: 'development' as const,
      shotPurpose: '展示动作', action: `动作${order}`, visualDescription: '中景', shotSize: 'MS',
      cameraAngle: 'eye', cameraPosition: '正面', cameraMovement: 'static', movementSpeed: 'static' as const,
      characterBlocking: '甲在中央', visualFocus: '甲', rhythm: '正常', duration: 3,
      durationReason: '动作简短', durationSource: 'ai' as const, startState: '屋外', endState: '屋内',
      needsEndFrame: false, continuity: { axis: '行动轴', screenSide: { 甲: 'center' as const } },
    });
    vi.mocked(callStructured)
      .mockImplementationOnce(async (input) => ({
        data: { totalDuration: 9, shots: [makeShot(1), makeShot(2), makeShot(3)] } as never,
        artifact: { meta: input.metadata } as never,
        rawResponse: 'batch 1',
        repaired: false,
      }))
      .mockImplementationOnce(async (input) => ({
        data: { totalDuration: 3, shots: [makeShot(4)] } as never,
        artifact: { meta: input.metadata } as never,
        rawResponse: 'batch 2',
        repaired: false,
      }));

    const result = await planSceneShots(
      { projectId: 'project_1', scene: { id: 'scene_1' }, rawScene: { content: '甲走进屋。' }, characters: [], memory: { text: '' } } as never,
      { meta: { artifactId: 'art_understanding' }, data: {} } as never,
      { meta: { artifactId: 'art_beats' }, data: { totalDurationEstimate: 12, beats } } as never,
      'run_1', 'task_1',
    );

    const firstPayload = JSON.parse(String(vi.mocked(callStructured).mock.calls[0]?.[0].userPrompt));
    const secondPayload = JSON.parse(String(vi.mocked(callStructured).mock.calls[1]?.[0].userPrompt));
    expect(firstPayload.payload.shotBudget).toEqual({ targetTotal: 6, alreadyPlanned: 0, remaining: 6, maxShotDuration: 15, mergePolicy: null });
    expect(secondPayload.payload.shotBudget).toEqual({ targetTotal: 6, alreadyPlanned: 3, remaining: 3, maxShotDuration: 15, mergePolicy: null });
    expect(secondPayload.payload.previousShots[0].action).toBe('动作2');
    expect(result.data.shots.map(shot => shot.order)).toEqual([1, 2, 3, 4]);
  });

  it('accepts an empty batch when the model budget is already exhausted', async () => {
    const beats = Array.from({ length: 4 }, (_, index) => ({
      id: `beat_${index + 1}`,
      order: index + 1,
      title: `节拍${index + 1}`,
      sourceText: '甲继续动作。',
      narrativeFunction: 'development' as const,
      action: '甲继续动作。',
      emotionalChange: '无变化',
      mustShow: [],
      optionalShow: [],
      durationEstimate: 3,
      durationReason: '短动作',
      shotCountEstimate: { min: 1, max: 1 },
    }));
    const makeShot = (order: number) => ({
      beatId: `beat_${order}`, sourceText: '甲继续动作。', narrativeFunction: 'development' as const,
      shotPurpose: '展示动作', action: `动作${order}`, visualDescription: '中景', shotSize: 'MS',
      cameraAngle: 'eye', cameraPosition: '正面', cameraMovement: 'static', movementSpeed: 'static' as const,
      characterBlocking: '甲在中央', visualFocus: '甲', rhythm: '正常', duration: 3,
      durationReason: '动作简短', durationSource: 'ai' as const, startState: '开始', endState: '结束',
      needsEndFrame: false, continuity: { axis: '行动轴', screenSide: { 甲: 'center' as const } },
    });
    vi.mocked(callStructured)
      .mockImplementationOnce(async (input) => ({
        data: { totalDuration: 9, shots: [makeShot(1), makeShot(2), makeShot(3)] } as never,
        artifact: { meta: input.metadata } as never,
        rawResponse: 'batch 1',
        repaired: false,
      }))
      // 第 2 批：模型自定预算（shotCountTarget=3）已被前批用尽 → 返回空 shots
      .mockImplementationOnce(async (input) => ({
        data: { totalDuration: 0, shots: [] } as never,
        artifact: { meta: input.metadata } as never,
        rawResponse: 'batch 2 empty',
        repaired: false,
      }));

    const result = await planSceneShots(
      { projectId: 'project_1', scene: { id: 'scene_1' }, rawScene: { content: '甲继续动作。' }, characters: [], memory: { text: '' } } as never,
      { meta: { artifactId: 'art_understanding' }, data: {} } as never,
      { meta: { artifactId: 'art_beats' }, data: { totalDurationEstimate: 12, sceneBudget: { shotCountTarget: 3 }, beats } } as never,
      'run_1', 'task_1',
    );

    expect(result.data.shots).toHaveLength(3);
    expect(result.data.shots.map(shot => shot.order)).toEqual([1, 2, 3]);
    // 空批不触发 "shots 格式不正确"，也不抛错
  });

  it('rejects an empty batch while budget remains', async () => {
    const beats = [{
      id: 'beat_1', order: 1, title: '节拍1', sourceText: '甲动作。', narrativeFunction: 'development' as const,
      action: '甲动作。', emotionalChange: '无变化', mustShow: [], optionalShow: [],
      durationEstimate: 3, durationReason: '短动作', shotCountEstimate: { min: 1, max: 1 },
    }];
    vi.mocked(callStructured).mockResolvedValueOnce({
      data: { totalDuration: 0, shots: [] } as never,
      artifact: { meta: { artifactId: 'x' } } as never,
      rawResponse: 'empty',
      repaired: false,
    });

    await expect(planSceneShots(
      { projectId: 'project_1', scene: { id: 'scene_1' }, rawScene: { content: '甲动作。' }, characters: [], memory: { text: '' } } as never,
      { meta: { artifactId: 'art_understanding' }, data: {} } as never,
      { meta: { artifactId: 'art_beats' }, data: { totalDurationEstimate: 3, beats } } as never,
      'run_1', 'task_1',
    )).rejects.toThrow('SHOT_PLAN_EMPTY');
  });

  it('splits a scene beat plan into bounded batches', () => {
    const beats: Array<{ id: string; order: number }> = Array.from({ length: 7 }, (_, index) => ({
      id: `beat_${index + 1}`,
      order: index + 1,
    }));

    expect(splitStoryBeatsForShotPlanning(beats, 3).map(batch => batch.length)).toEqual([3, 3, 1]);
    expect(splitStoryBeatsForShotPlanning(beats, 3).flat().map(beat => beat.id)).toEqual(
      beats.map(beat => beat.id),
    );
  });

  it('rejects an empty beat plan before it can request invented shots', async () => {
    await expect(planSceneShots(
      {} as never,
      {} as never,
      { meta: { artifactId: 'art_beats' }, data: { totalDurationEstimate: 0, beats: [] } } as never,
      'run_1',
      'task_1',
    )).rejects.toThrow('STORY_BEAT_PLAN_EMPTY');
  });
});

describe('prompt planning batches', () => {
  it('splits prompt generation into batches of at most two shots', () => {
    const shots = Array.from({ length: 5 }, (_, index) => ({ id: `shot_${index + 1}` }));

    expect(promptPlanner.splitShotsForPromptPlanning(shots).map(batch => batch.length)).toEqual([2, 2, 1]);
    expect(promptPlanner.splitShotsForPromptPlanning(shots).flat().map(shot => shot.id)).toEqual(
      shots.map(shot => shot.id),
    );
  });

  it('rejects duplicate prompt bundles for a requested shot', () => {
    expect(() => (promptPlanner as typeof promptPlanner & {
      assertPromptBundleCoverage: (expectedIds: string[], bundles: typeof promptBundle[], batchIndex: number) => void;
    }).assertPromptBundleCoverage(['shot_1'], [promptBundle, { ...promptBundle }], 1))
      .toThrow('PROMPT_BUNDLE_SHOT_DUPLICATE');
  });
});
