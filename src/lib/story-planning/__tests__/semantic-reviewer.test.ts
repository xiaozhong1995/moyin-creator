import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callFeatureAPI } from '@/lib/ai/feature-router';
import { mergeQualityReviews, reviewPromptSemantics } from '@/lib/story-planning/semantic-reviewer';

vi.mock('@/lib/ai/feature-router', () => ({
  callFeatureAPI: vi.fn(),
}));

vi.mock('@/lib/skills/builtin', () => ({
  getPlanningSkill: vi.fn().mockResolvedValue({
    id: 'quality_review', version: '1.0.0', contentHash: 'skill_hash', content: 'quality review skill',
  }),
}));

const shots = {
  totalDuration: 12,
  shots: [{
    id: 'shot_1', order: 1, beatId: 'beat_1', sourceText: '甲走向门。', narrativeFunction: 'development' as const,
    shotPurpose: '靠近门', action: '甲走向门。', visualDescription: '雾中的院子', shotSize: 'MS',
    cameraAngle: 'eye', cameraPosition: '后方', cameraMovement: 'tracking', movementSpeed: 'slow' as const,
    characterBlocking: '甲在画面中央', visualFocus: '甲与门', rhythm: '克制', duration: 12,
    durationReason: '持续靠近', durationSource: 'ai' as const, startState: '远离门', endState: '靠近门', needsEndFrame: false,
    continuity: { axis: '行动轴', screenSide: { 甲: 'center' as const } },
  }],
};

const prompts = {
  bundles: [{
    plannedShotId: 'shot_1', imagePrompt: 'start frame', imagePromptZh: '首帧',
    videoPrompt: '0-12s slow dolly in toward the doorway.',
    videoPromptZh: '0-12 秒，镜头缓慢推向门口。',
    promptSections: {
      actionTimeline: [{ range: '0-12s', action: '甲迟疑地走向门。' }],
      characterPerformance: '甲迟疑地走向门，最后停住。',
      objectChanges: '门帘在风中摆动。',
      camera: '镜头跟随甲并落在门口。',
      audio: '风声和脚步声。',
    },
    promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
  }],
};

const metadata = {
  schemaVersion: 'moyin.story-planning.v1' as const,
  artifactId: 'art_review_1', artifactType: 'quality-review' as const,
  runId: 'run_1', taskId: 'task_1', projectId: 'project_1', parentArtifactIds: [], sourceHash: 'hash_1',
  skillRefs: [{ id: 'quality_review', version: '1.0.0', contentHash: 'skill_hash' }],
  model: { feature: 'script_analysis' as const, providerId: 'provider_1', modelId: 'model_1' }, createdAt: 1,
};

beforeEach(() => {
  vi.mocked(callFeatureAPI).mockReset();
});

describe('semantic prompt review', () => {
  it('evaluates the delivered video prompts instead of trusting unconsumed prompt sections', async () => {
    vi.mocked(callFeatureAPI).mockResolvedValue(JSON.stringify({
      meta: metadata, status: 'validated',
      data: {
        passed: false,
        score: 70,
        issues: [{
          code: 'VIDEO_PROMPT_DELIVERED_MOTION_INSUFFICIENT', severity: 'error', plannedShotId: 'shot_1',
          field: 'videoPromptZh', message: '实际交付提示词只有泛化运镜，未写入人物或环境动态。',
        }],
        autoFixes: [],
      },
      warnings: [],
    }));

    const review = await reviewPromptSemantics({ projectId: 'project_1', shots, prompts, metadata });

    expect(review.issues.map(issue => issue.code)).toContain('VIDEO_PROMPT_DELIVERED_MOTION_INSUFFICIENT');
    expect(review.passed).toBe(false);
    expect(String(vi.mocked(callFeatureAPI).mock.calls[0]?.[1])).toContain('实际交付给视频模型');
    expect(String(vi.mocked(callFeatureAPI).mock.calls[0]?.[2])).toContain(prompts.bundles[0].videoPromptZh);
    expect(String(vi.mocked(callFeatureAPI).mock.calls[0]?.[2])).not.toContain('promptSections');
    expect(String(vi.mocked(callFeatureAPI).mock.calls[0]?.[2])).not.toContain('promptQuality');
  });

  it('fails only after a repaired semantic response remains outside review scope', async () => {
    const invalidResponse = JSON.stringify({
      meta: metadata, status: 'validated',
      data: {
        passed: false,
        score: 70,
        issues: [{ code: 'GENERIC_ISSUE', severity: 'error', plannedShotId: 'unknown_shot', field: 'promptSections', message: '无关问题。' }],
        autoFixes: [],
      },
      warnings: [],
    });
    vi.mocked(callFeatureAPI)
      .mockResolvedValueOnce(invalidResponse)
      .mockResolvedValueOnce(invalidResponse);

    await expect(reviewPromptSemantics({ projectId: 'project_1', shots, prompts, metadata }))
      .rejects.toThrow('AI 规划结果格式无效');
    expect(vi.mocked(callFeatureAPI)).toHaveBeenCalledTimes(2);
  });

  it('re-evaluates delivered prompts with their original context during semantic repair', async () => {
    vi.mocked(callFeatureAPI)
      .mockResolvedValueOnce(JSON.stringify({
        meta: metadata, status: 'validated',
        data: {
          passed: false,
          score: 70,
          issues: [{ code: 'GENERIC_ISSUE', severity: 'error', plannedShotId: 'unknown_shot', field: 'promptSections', message: '无关问题。' }],
          autoFixes: [],
        },
        warnings: [],
      }));

    const repairedResponse = JSON.stringify({
      meta: metadata, status: 'validated',
      data: {
        passed: false,
        score: 70,
        issues: [{
          code: 'VIDEO_PROMPT_DELIVERED_MOTION_INSUFFICIENT', severity: 'error', plannedShotId: 'shot_1',
          field: 'videoPromptZh', message: '实际交付提示词只有泛化运镜，未写入人物或环境动态。',
        }],
        autoFixes: [],
      },
      warnings: [],
    });
    vi.mocked(callFeatureAPI).mockResolvedValueOnce(repairedResponse);

    await expect(reviewPromptSemantics({ projectId: 'project_1', shots, prompts, metadata }))
      .resolves.toMatchObject({ passed: false, issues: [{ plannedShotId: 'shot_1' }] });
    expect(vi.mocked(callFeatureAPI)).toHaveBeenCalledTimes(2);
    expect(String(vi.mocked(callFeatureAPI).mock.calls[1]?.[1])).toContain('实际交付给视频模型');
    expect(String(vi.mocked(callFeatureAPI).mock.calls[1]?.[2])).toContain(prompts.bundles[0].videoPromptZh);
    expect(String(vi.mocked(callFeatureAPI).mock.calls[1]?.[2])).toContain('shot_1');
  });

  it('blocks the plan when either structural or semantic review reports an error', () => {
    const review = mergeQualityReviews(
      { passed: true, score: 100, issues: [], autoFixes: [] },
      { passed: false, score: 70, issues: [{ code: 'VIDEO_PROMPT_DELIVERED_MOTION_INSUFFICIENT', severity: 'error', message: '动态不足。' }], autoFixes: [] },
    );

    expect(review.passed).toBe(false);
    expect(review.score).toBe(85);
    expect(review.issues).toHaveLength(1);
  });
});
