import { describe, expect, it } from 'vitest';
import { planSceneShots, splitStoryBeatsForShotPlanning } from '@/lib/story-planning/shot-planner';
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
