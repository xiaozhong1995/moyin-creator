import { describe, expect, it } from 'vitest';
import { reviewScenePlan } from '@/lib/story-planning/quality-reviewer';

const shot = {
  id: 'shot_1', order: 1, beatId: 'beat_1', sourceText: '甲抬头。', narrativeFunction: 'turn' as const,
  shotPurpose: '发现', action: '甲抬头看门。', visualDescription: '中景', shotSize: 'MS',
  cameraAngle: 'eye', cameraPosition: '侧前方', cameraMovement: 'slow push', movementSpeed: 'slow' as const,
  characterBlocking: '甲左门右', visualFocus: '甲和门', rhythm: '停顿', duration: 5,
  durationReason: '动作和停顿', durationSource: 'ai' as const, startState: '低头', endState: '抬头', needsEndFrame: true,
  continuity: { axis: '视线轴', screenSide: { 甲: 'left' as const } },
};

describe('quality review', () => {
  it('blocks plans that need an end frame but do not include its prompts', () => {
    const review = reviewScenePlan({ totalDuration: 5, shots: [shot] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: 'start', imagePromptZh: '首帧',
        videoPrompt: '0-5s he looks up', videoPromptZh: '0-5 秒他抬头',
        promptSections: { actionTimeline: [{ range: '0-5s', action: 'look up' }], characterPerformance: '', objectChanges: '', camera: '', audio: '' },
        promptQuality: { dynamicVerbCount: 1, hasCameraMotion: true, hasStateTransition: true, hasAudio: false },
      }],
    });
    expect(review.passed).toBe(false);
    expect(review.issues.map(issue => issue.code)).toContain('END_FRAME_PROMPT_MISSING');
  });

  it('blocks a plan whose duration total or continuity reference is internally inconsistent', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, continuity: { ...shot.continuity, previousShotId: 'missing' } }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: 'start', imagePromptZh: '首帧', endFramePrompt: 'end', endFramePromptZh: '尾帧',
        videoPrompt: '0-5s he looks up', videoPromptZh: '0-5 秒他抬头',
        promptSections: { actionTimeline: [{ range: '0-5s', action: 'look up' }], characterPerformance: '', objectChanges: '', camera: '', audio: '' },
        promptQuality: { dynamicVerbCount: 1, hasCameraMotion: true, hasStateTransition: true, hasAudio: false },
      }],
    });
    expect(review.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['TOTAL_DURATION_MISMATCH', 'CONTINUITY_REFERENCE_INVALID']));
    expect(review.passed).toBe(false);
  });
});
