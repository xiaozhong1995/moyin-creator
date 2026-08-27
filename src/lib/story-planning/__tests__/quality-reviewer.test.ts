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

  it('allows the model to keep a 12-second shot as one sustained action', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, duration: 12, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: 'start', imagePromptZh: '首帧',
        videoPrompt: '0-12s she walks toward the doorway as the camera follows.',
        videoPromptZh: '0-12 秒，她朝门口走去，镜头跟随。',
        promptSections: {
          actionTimeline: [{ range: '0-12s', action: '她迟疑地朝门口走去。' }],
          characterPerformance: '她握紧衣角，脚步放慢。',
          objectChanges: '门帘被风吹动。',
          camera: '镜头持续跟随。',
          audio: '风声与脚步声。',
        },
        promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
      }],
    });

    expect(review.issues.map(issue => issue.code)).not.toEqual(expect.arrayContaining([
      'VIDEO_PROMPT_TIMELINE_TOO_COARSE',
      'VIDEO_PROMPT_TIMELINE_NOT_RENDERED',
    ]));
  });

  it('accepts complete Chinese and English natural-language time ranges', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, duration: 12, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: 'start', imagePromptZh: '首帧',
        videoPrompt: 'From 0s to 12s, she walks toward the doorway as the camera follows.',
        videoPromptZh: '从 0 秒到 12 秒，她朝门口走去，镜头跟随。',
        promptSections: {
          actionTimeline: [{ range: '从0秒到12秒', action: '她朝门口走去。' }],
          characterPerformance: '她迟疑迈步。', objectChanges: '门帘被风吹动。', camera: '镜头持续跟随。', audio: '风声与脚步声。',
        },
        promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
      }],
    });

    expect(review.passed).toBe(true);
  });

  it('keeps mixed timeline formats in the order they appear in the delivered prompt', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, duration: 12, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: 'start', imagePromptZh: '首帧',
        videoPrompt: '0-4s she approaches; From 4s to 8s she reaches the doorway; 8-12s she pauses as the camera settles.',
        videoPromptZh: '0-4 秒她走近；从 4 秒到 8 秒她抵达门口；8-12 秒她停下，镜头随之稳定。',
        promptSections: {
          actionTimeline: [{ range: '0-12s', action: '她走近门口后停下。' }],
          characterPerformance: '她走近后停下。', objectChanges: '门帘微动。', camera: '镜头持续跟随。', audio: '脚步与风声。',
        },
        promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
      }],
    });

    expect(review.passed).toBe(true);
  });

  it('accepts ranges that repeat the time unit at both endpoints', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, duration: 12, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: 'start', imagePromptZh: '首帧',
        videoPrompt: '0s-4s she approaches; 4s-8s she reaches the doorway; 8s-12s she pauses.',
        videoPromptZh: '0秒-4秒她走近；4秒-8秒她抵达门口；8秒-12秒她停下。',
        promptSections: {
          actionTimeline: [
            { range: '0s-4s', action: '她走近。' },
            { range: '4s-8s', action: '她抵达门口。' },
            { range: '8s-12s', action: '她停下。' },
          ],
          characterPerformance: '她走近后停下。', objectChanges: '门帘微动。', camera: '镜头持续跟随。', audio: '脚步与风声。',
        },
        promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
      }],
    });

    expect(review.passed).toBe(true);
  });

  it('blocks delivered prompts whose displayed time ranges do not continuously cover the shot', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, duration: 12, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: 'start', imagePromptZh: '首帧',
        videoPrompt: '1-4s she hesitates. 4-8s the curtain sways. 8-12s the camera settles on the doorway.',
        videoPromptZh: '1-4 秒，她迟疑。4-8 秒，门帘摆动。8-12 秒，镜头停在门口。',
        promptSections: {
          actionTimeline: [
            { range: '0-4s', action: '她迟疑迈步。' },
            { range: '4-8s', action: '门帘摆动。' },
            { range: '8-12s', action: '镜头落在门口。' },
          ],
          characterPerformance: '她迟疑迈步。',
          objectChanges: '门帘在风中摆动。',
          camera: '镜头跟随并停在门口。',
          audio: '低沉风声与脚步声。',
        },
        promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
      }],
    });

    expect(review.issues.map(issue => issue.code)).toContain('VIDEO_PROMPT_RENDERED_TIMELINE_INCOMPLETE');
  });

  it('leaves visual-motion adequacy to the semantic model review', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, duration: 12, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: 'start', imagePromptZh: '首帧',
        videoPrompt: '0-4s slow dolly in. 4-8s hold the dolly. 8-12s settle on the doorway.',
        videoPromptZh: '0-4 秒缓慢推进。4-8 秒保持推进。8-12 秒停在门口。',
        promptSections: {
          actionTimeline: [
            { range: '0-4s', action: '镜头开始缓慢推进。' },
            { range: '4-8s', action: '镜头持续推进。' },
            { range: '8-12s', action: '镜头停在门口。' },
          ],
          characterPerformance: '',
          objectChanges: '',
          camera: '镜头从中景缓慢推进到门口。',
          audio: '低沉风声。',
        },
        promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
      }],
    });

    expect(review.issues.map(issue => issue.code)).not.toContain('VIDEO_PROMPT_MOTION_INSUFFICIENT');
    expect(review.issues.map(issue => issue.code)).not.toContain('VIDEO_PROMPT_AUDIO_MISSING');
  });

  it('accepts a long prompt whose three continuous phases render two visual motion tracks', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, duration: 12, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: 'start', imagePromptZh: '首帧',
        videoPrompt: '0-4s she hesitates and takes a step as the camera tracks behind her. 4-8s her grip tightens while the curtain sways and focus shifts toward the doorway. 8-12s she slows to a stop as the camera settles on the doorway.',
        videoPromptZh: '0-4 秒，她迟疑迈步，镜头从身后跟随。4-8 秒，她攥紧衣角，门帘随风摆动，焦点移向门口。8-12 秒，她放慢脚步停住，镜头落在门口。',
        promptSections: {
          actionTimeline: [
            { range: '0-4s', action: '她迟疑地迈出一步。' },
            { range: '4-8s', action: '她攥紧衣角，视线移向门口。' },
            { range: '8-12s', action: '她放慢脚步，在门前停住。' },
          ],
          characterPerformance: '她先迟疑迈步，中段攥紧衣角，最后在门前停住。',
          objectChanges: '门帘在风中摆动，门口逐渐成为视觉落点。',
          camera: '镜头从身后跟随，跟焦移向门口，最后稳定停住。',
          audio: '低沉风声、衣料摩擦和脚步压过碎石的声音。',
        },
        promptQuality: { dynamicVerbCount: 0, hasCameraMotion: false, hasStateTransition: false, hasAudio: false },
      }],
    });

    expect(review.passed).toBe(true);
  });
});
