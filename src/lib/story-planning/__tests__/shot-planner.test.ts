import { describe, expect, it } from 'vitest';
import { splitStoryBeatsForShotPlanning } from '@/lib/story-planning/shot-planner';
import { splitShotsForPromptPlanning } from '@/lib/story-planning/prompt-planner';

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
});

describe('prompt planning batches', () => {
  it('splits prompt generation into batches of at most two shots', () => {
    const shots = Array.from({ length: 5 }, (_, index) => ({ id: `shot_${index + 1}` }));

    expect(splitShotsForPromptPlanning(shots).map(batch => batch.length)).toEqual([2, 2, 1]);
    expect(splitShotsForPromptPlanning(shots).flat().map(shot => shot.id)).toEqual(
      shots.map(shot => shot.id),
    );
  });
});
