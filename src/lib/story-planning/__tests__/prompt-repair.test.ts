import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callFeatureAPI } from '@/lib/ai/feature-router';
import { repairScenePromptTimelines } from '@/lib/story-planning/prompt-planner';

vi.mock('@/lib/ai/feature-router', () => ({
  callFeatureAPI: vi.fn(),
  getFeatureConfig: vi.fn().mockReturnValue({
    provider: { id: 'provider_1' }, model: 'model_1', models: ['model_1'],
  }),
}));
vi.mock('@/lib/skills/builtin', () => ({
  getPlanningSkill: vi.fn().mockResolvedValue({
    id: 'video_prompt_writing', version: '1.0.0', contentHash: 'skill_hash', content: 'prompt writer',
  }),
}));

const metadata = {
  schemaVersion: 'moyin.story-planning.v1' as const,
  artifactId: 'art_response', artifactType: 'prompt-bundle' as const,
  runId: 'run_1', taskId: 'task_1', projectId: 'project_1', parentArtifactIds: [], sourceHash: 'hash_1',
  skillRefs: [{ id: 'video_prompt_writing', version: '1.0.0', contentHash: 'skill_hash' }],
  model: { feature: 'script_analysis' as const, providerId: 'provider_1', modelId: 'model_1' }, createdAt: 1,
};

const shot = (id: string, order: number) => ({
  id, order, beatId: 'beat_1', sourceText: '甲走向门。', narrativeFunction: 'development' as const,
  shotPurpose: '靠近门', action: '甲走向门。', visualDescription: '雾中的院子', shotSize: 'MS',
  cameraAngle: 'eye', cameraPosition: '后方', cameraMovement: 'tracking', movementSpeed: 'slow' as const,
  characterBlocking: '甲在画面中央', visualFocus: '甲与门', rhythm: '克制', duration: 5,
  durationReason: '持续靠近', durationSource: 'ai' as const, startState: '远离门', endState: '靠近门', needsEndFrame: false,
  continuity: { axis: '行动轴', screenSide: { 甲: 'center' as const }, ...(order > 1 ? { previousShotId: 'shot_1' } : {}) },
});

const bundle = (plannedShotId: string, videoPromptZh: string, videoPrompt: string) => ({
  plannedShotId, imagePromptZh: '首帧', imagePrompt: 'start frame', videoPromptZh, videoPrompt,
  promptSections: {
    actionTimeline: [{ range: '0-5s', action: '甲走向门。' }], characterPerformance: '甲走向门。',
    objectChanges: '门帘摆动。', camera: '镜头跟随。', audio: '脚步声。',
  },
  promptQuality: { dynamicVerbCount: 2, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
});

beforeEach(() => vi.mocked(callFeatureAPI).mockReset());

describe('timeline prompt repair', () => {
  it('rewrites only bundles identified by deterministic timeline review failures', async () => {
    const invalidBundle = bundle('shot_1', '甲向门口走去。', 'She walks toward the doorway.');
    const preservedBundle = bundle('shot_2', '0-5 秒，甲停在门前。', '0-5s, she stops at the doorway.');
    const replacement = bundle('shot_1', '0-5 秒，甲向门口走去，镜头跟随。', '0-5s, she walks toward the doorway as the camera tracks.');
    vi.mocked(callFeatureAPI).mockResolvedValue(JSON.stringify({
      meta: metadata, status: 'validated', data: { bundles: [replacement] }, warnings: [],
    }));

    const result = await repairScenePromptTimelines(
      { projectId: 'project_1', scene: { id: 'scene_1' }, rawScene: { content: '甲走向门。' }, memory: { text: '' } } as never,
      { meta: { artifactId: 'art_shots' }, data: { totalDuration: 10, shots: [shot('shot_1', 1), shot('shot_2', 2)] } },
      { meta: { artifactId: 'art_prompts' }, data: { bundles: [invalidBundle, preservedBundle] } },
      {
        passed: false, score: 85,
        issues: [{ code: 'VIDEO_PROMPT_RENDERED_TIMELINE_INVALID', severity: 'error', plannedShotId: 'shot_1', field: 'videoPromptZh', message: '缺少时间线' }],
        autoFixes: [],
      },
      'run_1',
      'task_1',
    );

    expect(result?.data.bundles.map(item => item.videoPromptZh)).toEqual([
      replacement.videoPromptZh,
      preservedBundle.videoPromptZh,
    ]);
    expect(vi.mocked(callFeatureAPI)).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(callFeatureAPI).mock.calls[0]?.[2])).toContain('VIDEO_PROMPT_RENDERED_TIMELINE_INVALID');
    expect(String(vi.mocked(callFeatureAPI).mock.calls[0]?.[2])).toContain(invalidBundle.videoPromptZh);
    expect(String(vi.mocked(callFeatureAPI).mock.calls[0]?.[2])).toContain('requiredEnd":5');
  });

  it('also repairs bundles whose first-frame prompt is deficient, without touching timelines', async () => {
    const deficient = bundle('shot_1', '0-5 秒，甲走向门。', '0-5s, she walks to the door.');
    const replacement = {
      ...deficient,
      imagePromptZh: '中近景，机位平视。前景是虚焦的门框，中景为甲半身。一盏顶灯提供柔和侧光，右侧落入阴影。整体色调冷灰，低饱和。',
      imagePrompt: 'Medium close-up at eye level. Foreground is a defocused door frame, midground her torso. A soft ceiling light provides side light while the right side falls into shadow. Cool grey palette, low saturation.',
    };
    vi.mocked(callFeatureAPI).mockResolvedValue(JSON.stringify({
      meta: metadata, status: 'validated', data: { bundles: [replacement] }, warnings: [],
    }));

    const result = await repairScenePromptTimelines(
      { projectId: 'project_1', scene: { id: 'scene_1' }, rawScene: { content: '甲走向门。' }, memory: { text: '' } } as never,
      { meta: { artifactId: 'art_shots' }, data: { totalDuration: 5, shots: [shot('shot_1', 1)] } },
      { meta: { artifactId: 'art_prompts' }, data: { bundles: [deficient] } },
      {
        passed: false, score: 80,
        issues: [{ code: 'IMAGE_PROMPT_LACKS_ELEMENTS', severity: 'error', plannedShotId: 'shot_1', field: 'imagePromptZh', message: '只写到 1/4 类要素' }],
        autoFixes: [],
      },
      'run_1',
      'task_1',
    );

    expect(result?.data.bundles[0].imagePromptZh).toBe(replacement.imagePromptZh);
    expect(String(vi.mocked(callFeatureAPI).mock.calls[0]?.[2])).toContain('IMAGE_PROMPT_LACKS_ELEMENTS');
    // 焦点指令写在 systemPrompt 里：只有首帧问题时应注入首帧要求，且不注入时间线约束，
    // 否则会连带把已经合格的视频提示词改坏。
    const systemPrompt = String(vi.mocked(callFeatureAPI).mock.calls[0]?.[1]);
    expect(systemPrompt).toContain('imagePromptIssues');
    expect(systemPrompt).toContain('七类要素');
    expect(systemPrompt).not.toContain('timelineRequirements 是逐镜不可变约束');
  });

  it('also repairs deficient end-frame prompts, and only those shots', async () => {
    const endFrameShot = { ...shot('shot_1', 1), needsEndFrame: true, endState: '停在门前' };
    const deficient = { ...bundle('shot_1', '0-5 秒，甲走向门。', '0-5s, she walks to the door.'), endFramePromptZh: '尾帧，安静。', endFramePrompt: 'The end frame.' };
    const replacement = {
      ...deficient,
      endFramePromptZh: '中近景，甲停在门前，双手垂在身侧。顶灯暖黄柔光，右侧墙面落入阴影，前景虚焦的门框保持与首帧一致。整体色调冷灰，低饱和。',
      endFramePrompt: 'Medium close-up; she stops at the doorway, arms at her sides. Warm ceiling light from above, the right wall in shadow, defocused door frame in the foreground matching the first frame. Cool grey palette, low saturation.',
    };
    vi.mocked(callFeatureAPI).mockResolvedValue(JSON.stringify({
      meta: metadata, status: 'validated', data: { bundles: [replacement] }, warnings: [],
    }));

    const result = await repairScenePromptTimelines(
      { projectId: 'project_1', scene: { id: 'scene_1' }, rawScene: { content: '甲走向门。' }, memory: { text: '' } } as never,
      { meta: { artifactId: 'art_shots' }, data: { totalDuration: 5, shots: [endFrameShot] } },
      { meta: { artifactId: 'art_prompts' }, data: { bundles: [deficient] } },
      {
        passed: false, score: 75,
        issues: [
          { code: 'END_FRAME_PROMPT_TOO_SHORT', severity: 'error', plannedShotId: 'shot_1', field: 'endFramePromptZh', message: '尾帧提示词过短' },
          { code: 'END_FRAME_LACKS_ELEMENTS', severity: 'warning', plannedShotId: 'shot_1', field: 'endFramePromptZh', message: '尾帧只写到 0/4 类要素' },
        ],
        autoFixes: [],
      },
      'run_1',
      'task_1',
    );

    expect(result?.data.bundles[0].endFramePromptZh).toBe(replacement.endFramePromptZh);
    const systemPrompt = String(vi.mocked(callFeatureAPI).mock.calls[0]?.[1]);
    const userPrompt = String(vi.mocked(callFeatureAPI).mock.calls[0]?.[2]);
    // 只有尾帧问题时只注入尾帧要求，不要顺带重写首帧与视频提示词
    expect(systemPrompt).toContain('endFrameIssues');
    expect(systemPrompt).toContain('endState');
    expect(systemPrompt).not.toContain('timelineRequirements 是逐镜不可变约束');
    expect(systemPrompt).not.toContain('imagePromptIssues 指出的');
    expect(userPrompt).toContain('END_FRAME_PROMPT_TOO_SHORT');
    expect(userPrompt).toContain('停在门前');
  });
});
