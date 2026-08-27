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
});
