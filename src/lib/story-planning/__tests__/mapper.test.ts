import { describe, expect, it } from 'vitest';
import { mapPlanToShots } from '@/lib/story-planning/mapper';

describe('plan mapper', () => {
  it('preserves approved duration and prompt bundle provenance in Moyin shots', () => {
    const shots = mapPlanToShots({
      projectId: 'p1', episodeId: 'ep_1', sceneId: 'scene_1', sceneLocation: '客厅', episodeIndex: 1,
      runId: 'run_1', promptArtifactId: 'art_prompt', reviewArtifactId: 'art_review', sourceHash: 'hash', startIndex: 1,
      shotPlan: {
        totalDuration: 14,
        shots: [{
          id: 'planned_1', order: 1, beatId: 'beat_1', sourceText: '甲沉默。', narrativeFunction: 'aftermath',
          shotPurpose: '保留余韵', action: '甲缓慢放下信件。', visualDescription: '中近景', shotSize: 'MCU',
          cameraAngle: 'eye', cameraPosition: '正前方', cameraMovement: 'static', movementSpeed: 'static',
          characterBlocking: '甲居中', visualFocus: '手中的信件', rhythm: '克制停顿', duration: 14,
          durationReason: '需要留出读信和情绪反应', durationSource: 'ai', startState: '拿着信', endState: '放下信', needsEndFrame: false,
          continuity: { axis: '正面轴线', screenSide: { 甲: 'center' } },
        }],
      },
      prompts: {
        bundles: [{
          plannedShotId: 'planned_1', imagePrompt: 'start', imagePromptZh: '首帧',
          videoPrompt: '0-14s he slowly lowers the letter', videoPromptZh: '0-14 秒他缓慢放下信件',
          promptSections: { actionTimeline: [{ range: '0-14s', action: 'lower letter' }], characterPerformance: 'silent', objectChanges: 'letter lowers', camera: 'static', audio: 'room tone' },
          promptQuality: { dynamicVerbCount: 2, hasCameraMotion: false, hasStateTransition: true, hasAudio: true },
        }],
      },
    });
    expect(shots[0].duration).toBe(14);
    expect(shots[0].videoPromptZh).toContain('0-14');
    expect(shots[0].promptTimeline).toEqual([{ range: '0-14s', action: 'lower letter' }]);
    expect(shots[0].planning?.plannedShotId).toBe('planned_1');
  });

  it('resolves planned character names to existing script character ids', () => {
    const shots = mapPlanToShots({
      projectId: 'p1', episodeId: 'ep_1', sceneId: 'scene_1', sceneLocation: '客厅', episodeIndex: 1,
      runId: 'run_1', promptArtifactId: 'art_prompt', reviewArtifactId: 'art_review', sourceHash: 'hash', startIndex: 1,
      characters: [{ id: 'character_lin', name: '林舟' }],
      shotPlan: {
        totalDuration: 6,
        shots: [{
          id: 'planned_2', order: 1, beatId: 'beat_1', sourceText: '林舟转身。', narrativeFunction: 'turn',
          shotPurpose: '表现人物决定', action: '林舟转身离开。', visualDescription: '中景', shotSize: 'MS',
          cameraAngle: 'eye', cameraPosition: '正前方', cameraMovement: 'static', movementSpeed: 'static',
          characterBlocking: '林舟居中', visualFocus: '林舟的背影', rhythm: '果断', duration: 6,
          durationReason: '完成转身动作', durationSource: 'ai', startState: '面对镜头', endState: '背对镜头', needsEndFrame: false,
          continuity: { axis: '正面轴线', screenSide: { 林舟: 'center' } },
        }],
      },
      prompts: { bundles: [] },
    });

    expect(shots[0].characterNames).toEqual(['林舟']);
    expect(shots[0].characterIds).toEqual(['character_lin']);
  });
});
