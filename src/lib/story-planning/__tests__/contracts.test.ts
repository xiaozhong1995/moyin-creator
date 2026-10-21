import { describe, expect, it } from 'vitest';
import {
  ArtifactEnvelopeSchema,
  PlannedShotSchema,
  PromptBundleSetSchema,
  parseArtifactResponse,
  ShotPlanSchema,
  StoryBeatPlanSchema,
  StoryBeatSchema,
  validateArtifactLineage,
} from '@/lib/story-planning/contracts';
import { canonicalHash } from '@/lib/story-planning/hash';
import validFixture from '../__fixtures__/valid-shot-plan.json';
import invalidDurationFixture from '../__fixtures__/invalid-duration.json';

const meta = {
  schemaVersion: 'moyin.story-planning.v1',
  artifactId: 'art_1',
  artifactType: 'shot-plan',
  runId: 'run_1',
  taskId: 'task_1',
  projectId: 'project_1',
  parentArtifactIds: ['art_parent'],
  sourceHash: 'hash_1',
  skillRefs: [{ id: 'shot_planning', version: '1.0.0', contentHash: 'skill_hash' }],
  model: { feature: 'script_analysis', providerId: 'provider_1', modelId: 'model_1' },
  createdAt: 1,
};

const shot = {
  id: 'plan-shot-beat_1_1',
  order: 1,
  beatId: 'beat_scene_1_1',
  sourceText: '他抬头看向门口。',
  narrativeFunction: 'turn',
  shotPurpose: '让观众发现门外的异常。',
  action: '他抬头，视线转向门口。',
  visualDescription: '中景，人物从桌前抬头看向昏暗门口。',
  shotSize: 'MS',
  cameraAngle: 'eye-level',
  cameraPosition: '人物侧前方，门口位于画面右侧。',
  cameraMovement: 'slow push in',
  movementSpeed: 'slow',
  characterBlocking: '人物居左，门口在右后景。',
  visualFocus: '先看人物，再移向门口。',
  rhythm: '先停顿后缓慢升级。',
  dialogue: '',
  ambientSound: '远处风声。',
  soundEffect: '门轴轻响。',
  duration: 6,
  durationReason: '包含抬头、转视线和观众发现异常的停顿。',
  durationSource: 'ai',
  startState: '人物低头整理信件。',
  endState: '人物抬头，门口出现异常阴影。',
  needsEndFrame: true,
  continuity: {
    axis: '人物与门口的视线轴线',
    screenSide: { protagonist: 'left', doorway: 'right' },
  },
};

const beat = {
  id: 'beat_1',
  order: 1,
  title: '人物发现异常',
  sourceText: '门外传来异响。',
  narrativeFunction: 'turn' as const,
  action: '人物停下动作，转头看向门口。',
  emotionalChange: '从平静变为警觉。',
  mustShow: ['人物转头'],
  optionalShow: [],
  durationEstimate: 3,
  durationReason: '动作与停顿共同决定时长。',
  shotCountEstimate: { min: 1, max: 2 },
};

describe('story planning contracts', () => {
  it('normalizes common model envelope variants before validation', () => {
    const { meta } = validFixture;
    const artifact = parseArtifactResponse(JSON.stringify({
      meta,
      status: 'completed',
      data: { totalDuration: 0, shots: [] },
    }));

    expect(artifact.status).toBe('validated');
    expect(artifact.warnings).toEqual([]);
  });

  it('normalizes Chinese screen-side values in planned-shot continuity', () => {
    const value = JSON.parse(JSON.stringify(validFixture));
    value.data.shots = [JSON.parse(JSON.stringify(shot))];
    value.data.shots[0].continuity.screenSide = {
      孔雨绵: '画面左侧',
      灵堂: '中间',
    };

    const artifact = parseArtifactResponse(JSON.stringify(value));

    const shotPlan = ShotPlanSchema.parse(artifact.data);
    expect(shotPlan.shots[0].continuity.screenSide).toEqual({
      孔雨绵: 'left',
      灵堂: 'center',
    });
  });

  it('normalizes model movement-speed labels to the frozen protocol enum', () => {
    const value = JSON.parse(JSON.stringify(validFixture));
    value.data.shots = [
      { ...JSON.parse(JSON.stringify(shot)), id: 'shot_static', movementSpeed: '固定' },
      { ...JSON.parse(JSON.stringify(shot)), id: 'shot_slow', order: 2, movementSpeed: '缓慢' },
      { ...JSON.parse(JSON.stringify(shot)), id: 'shot_normal', order: 3, movementSpeed: '中速' },
      { ...JSON.parse(JSON.stringify(shot)), id: 'shot_fast', order: 4, movementSpeed: '快速推进' },
      { ...JSON.parse(JSON.stringify(shot)), id: 'shot_whip', order: 5, movementSpeed: '急摇' },
    ];
    value.data.totalDuration = 30;

    const artifact = parseArtifactResponse(JSON.stringify(value));
    const shotPlan = ShotPlanSchema.parse(artifact.data);

    expect(shotPlan.shots.map(item => item.movementSpeed)).toEqual([
      'static', 'slow', 'normal', 'fast', 'whip',
    ]);
  });

  it('normalizes null values for optional shot fields before schema validation', () => {
    const value = JSON.parse(JSON.stringify(validFixture));
    value.data.shots = [{
      ...JSON.parse(JSON.stringify(shot)),
      dialogue: null,
      ambientSound: null,
      soundEffect: null,
      continuity: {
        ...JSON.parse(JSON.stringify(shot)).continuity,
        previousShotId: null,
      },
    }];
    value.data.totalDuration = 6;

    const artifact = parseArtifactResponse(JSON.stringify(value));
    const shotPlan = ShotPlanSchema.parse(artifact.data);

    expect(shotPlan.shots[0].dialogue).toBeUndefined();
    expect(shotPlan.shots[0].continuity.previousShotId).toBeUndefined();
  });

  it('derives missing duration reasons for beat and shot plans', () => {
    const beatValue = {
      meta: { ...meta, artifactType: 'story-beat-plan' },
      status: 'validated',
      data: {
        totalDurationEstimate: 8,
        beats: [{
          id: 'beat_1',
          order: 1,
          title: '异常出现',
          sourceText: '门外传来异响。',
          narrativeFunction: 'turn',
          action: '人物停下动作，转头看向门口。',
          emotionalChange: '从平静转为警觉。',
          mustShow: ['人物转头'],
          optionalShow: [],
          durationEstimate: 8,
          durationReason: null,
          shotCountEstimate: { min: 1, max: 2 },
        }],
      },
      warnings: [],
    };

    const beatArtifact = parseArtifactResponse(JSON.stringify(beatValue));
    expect((beatArtifact.data as { beats: Array<{ durationReason: string }> }).beats[0].durationReason)
      .toContain('动作');

    const shotValue = JSON.parse(JSON.stringify(validFixture));
    shotValue.data.shots = [{ ...JSON.parse(JSON.stringify(shot)), durationReason: null }];
    const shotArtifact = parseArtifactResponse(JSON.stringify(shotValue));
    expect((shotArtifact.data as { shots: Array<{ durationReason: string }> }).shots[0].durationReason)
      .toContain('动作');
  });

  it('derives shot duration provenance locally instead of trusting model labels', () => {
    const value = JSON.parse(JSON.stringify(validFixture));
    value.data.shots = [
      { ...JSON.parse(JSON.stringify(shot)), id: 'shot_missing_source', durationSource: null },
      { ...JSON.parse(JSON.stringify(shot)), id: 'shot_model_source', order: 2, durationSource: '模型生成' },
      { ...JSON.parse(JSON.stringify(shot)), id: 'shot_wrong_source', order: 3, durationSource: 'user' },
    ];
    value.data.totalDuration = 18;

    const artifact = parseArtifactResponse(JSON.stringify(value));
    const shotPlan = ShotPlanSchema.parse(artifact.data);

    expect(shotPlan.shots.map(item => item.durationSource)).toEqual(['ai', 'ai', 'ai']);
  });

  it('derives batch-local shot identity, order, and continuation references', () => {
    const value = JSON.parse(JSON.stringify(validFixture));
    value.data.shots = [
      {
        ...JSON.parse(JSON.stringify(shot)),
        id: null,
        order: 0,
        continuity: { ...JSON.parse(JSON.stringify(shot)).continuity, previousShotId: { stale: true } },
      },
      {
        ...JSON.parse(JSON.stringify(shot)),
        id: '',
        order: -2,
        continuity: { ...JSON.parse(JSON.stringify(shot)).continuity, previousShotId: 7 },
      },
    ];
    value.data.totalDuration = 12;

    const artifact = parseArtifactResponse(JSON.stringify(value));
    const shotPlan = ShotPlanSchema.parse(artifact.data);

    expect(shotPlan.shots.map(item => item.id)).toEqual(['generated-shot-1', 'generated-shot-2']);
    expect(shotPlan.shots.map(item => item.order)).toEqual([1, 2]);
    expect(shotPlan.shots.map(item => item.continuity.previousShotId)).toEqual([undefined, 'generated-shot-1']);
  });

  it('splits model-generated shot durations above 15 seconds without losing total duration', () => {
    const value = JSON.parse(JSON.stringify(validFixture));
    value.data.shots = [
      { ...JSON.parse(JSON.stringify(shot)), duration: 28 },
    ];
    value.data.totalDuration = 28;

    const artifact = parseArtifactResponse(JSON.stringify(value));
    const shotPlan = ShotPlanSchema.parse(artifact.data);

    expect(shotPlan.shots).toHaveLength(2);
    expect(shotPlan.shots.map(item => item.duration)).toEqual([15, 13]);
    expect(shotPlan.shots.reduce((total, item) => total + item.duration, 0)).toBe(28);
    expect(new Set(shotPlan.shots.map(item => item.id)).size).toBe(2);
    expect(shotPlan.shots[1].continuity.previousShotId).toBe(shotPlan.shots[0].id);
    expect(artifact.warnings).toEqual([
      expect.objectContaining({ code: 'DURATION_SPLIT' }),
    ]);
  });

  it('does not copy the full action into later split parts (no 34/35-style duplicates)', () => {
    const value = JSON.parse(JSON.stringify(validFixture));
    value.data.shots = [
      { ...JSON.parse(JSON.stringify(shot)), duration: 28, action: '傅觉民静立目送汽车远去并叹息。' },
    ];
    value.data.totalDuration = 28;

    const artifact = parseArtifactResponse(JSON.stringify(value));
    const shotPlan = ShotPlanSchema.parse(artifact.data);

    expect(shotPlan.shots).toHaveLength(2);
    // 首段保留完整动作，尾段是承接式短描述，不再整段复制
    expect(shotPlan.shots[0].action).toBe('傅觉民静立目送汽车远去并叹息。');
    expect(shotPlan.shots[1].action).not.toContain('傅觉民静立目送汽车远去并叹息。');
    expect(shotPlan.shots[1].action).toContain('第 2/2 阶段');
  });

  it('does not split a shot at the 15-second limit', () => {
    const value = JSON.parse(JSON.stringify(validFixture));
    value.data.shots = [{ ...JSON.parse(JSON.stringify(shot)), duration: 15 }];
    value.data.totalDuration = 15;

    const artifact = parseArtifactResponse(JSON.stringify(value));
    const shotPlan = ShotPlanSchema.parse(artifact.data);

    expect(shotPlan.shots).toHaveLength(1);
    expect(shotPlan.shots[0].duration).toBe(15);
    expect(artifact.warnings).toEqual([]);
  });

  it('redirects a following shot to the final part of a split shot', () => {
    const value = JSON.parse(JSON.stringify(validFixture));
    const firstShot = JSON.parse(JSON.stringify(shot));
    const followingShot = {
      ...JSON.parse(JSON.stringify(shot)),
      id: 'plan-shot-beat_1_2',
      order: 2,
      previousShotId: undefined,
      continuity: {
        ...JSON.parse(JSON.stringify(shot)).continuity,
        previousShotId: firstShot.id,
      },
    };
    value.data.shots = [{ ...firstShot, duration: 28 }, followingShot];
    value.data.totalDuration = 34;

    const artifact = parseArtifactResponse(JSON.stringify(value));
    const shotPlan = ShotPlanSchema.parse(artifact.data);

    expect(shotPlan.shots[2].continuity.previousShotId).toBe(shotPlan.shots[1].id);
  });

  it('accepts a valid planned shot', () => {
    expect(PlannedShotSchema.parse(shot).duration).toBe(6);
  });

  it('accepts the frozen valid artifact fixture and rejects its invalid duration fixture', () => {
    expect(ArtifactEnvelopeSchema.parse(validFixture).meta.artifactId).toBe('art_fixture_valid');
    expect(() => PlannedShotSchema.parse((invalidDurationFixture.data as { shots: unknown[] }).shots[0])).toThrow();
  });

  it('rejects a duration outside the protocol range', () => {
    expect(() => PlannedShotSchema.parse({ ...shot, duration: 0 })).toThrow();
    expect(() => PlannedShotSchema.parse({ ...shot, duration: 16 })).toThrow();
  });

  it('rejects empty generated beat, shot, and prompt collections', () => {
    expect(() => StoryBeatPlanSchema.parse({ totalDurationEstimate: 0, beats: [] })).toThrow();
    expect(() => ShotPlanSchema.parse({ totalDuration: 0, shots: [] })).toThrow();
    expect(() => PromptBundleSetSchema.parse({ bundles: [] })).toThrow();
  });

  it('rejects a beat whose minimum shot count exceeds its maximum', () => {
    expect(() => StoryBeatSchema.parse({
      ...beat,
      shotCountEstimate: { min: 3, max: 2 },
    })).toThrow();
  });

  it('accepts a beat plan with a model-declared scene budget', () => {
    const parsed = StoryBeatPlanSchema.parse({
      totalDurationEstimate: 30,
      sceneBudget: { shotCountTarget: 4, maxShotDuration: 8, targetDuration: 30, mergePolicy: '同目标对白合并' },
      beats: [beat],
    });
    expect(parsed.sceneBudget?.shotCountTarget).toBe(4);
    expect(parsed.sceneBudget?.maxShotDuration).toBe(8);
  });

  it('accepts a beat plan without a scene budget (fallback path)', () => {
    const parsed = StoryBeatPlanSchema.parse({ totalDurationEstimate: 30, beats: [beat] });
    expect(parsed.sceneBudget).toBeUndefined();
  });

  it('parses fenced JSON but rejects non-object payloads', () => {
    const value = parseArtifactResponse(`\`\`\`json\n${JSON.stringify({ meta, status: 'validated', data: { shots: [shot], totalDuration: 6 }, warnings: [] })}\n\`\`\``);
    expect(value.meta.artifactId).toBe('art_1');
    expect(() => parseArtifactResponse('not json')).toThrow();
  });

  it('repairs an unescaped quote in a model-generated JSON string locally', () => {
    const value = {
      meta,
      status: 'validated',
      data: {
        totalDuration: 6,
        shots: [{ ...shot, dialogue: '孔雨绵低声说: "别过来。"' }],
      },
      warnings: [],
    };
    const malformed = JSON.stringify(value).replace('\\"别过来。\\"', '"别过来。"');

    const artifact = parseArtifactResponse(malformed);

    expect(ShotPlanSchema.parse(artifact.data).shots[0].dialogue).toBe('孔雨绵低声说: "别过来。"');
  });

  it('requires parent artifacts to exist in the current run lineage', () => {
    const artifact = ArtifactEnvelopeSchema.parse({ meta, status: 'validated', data: { shots: [shot], totalDuration: 6 }, warnings: [] });
    expect(validateArtifactLineage(artifact, new Set(['art_parent']))).toEqual([]);
    expect(validateArtifactLineage(artifact, new Set())).toContain('Missing parent artifact: art_parent');
  });

  it('produces the same hash regardless of object key order', async () => {
    await expect(canonicalHash({ b: 2, a: 1 })).resolves.toBe(await canonicalHash({ a: 1, b: 2 }));
  });
});
