import { describe, expect, it } from 'vitest';
import { getEpisodePlanningSource } from '@/lib/story-planning/context-builder';
import type { ScriptProjectData } from '@/stores/script-store';

describe('getEpisodePlanningSource', () => {
  it('builds a planning source when AI parsing only populated scriptData', () => {
    const project = {
      scriptData: {
        title: '灵堂',
        language: '中文',
        characters: [],
        episodes: [{ id: 'ep_2', index: 2, title: '第二集', description: '守灵夜', sceneIds: ['scene_2_1'] }],
        scenes: [{
          id: 'scene_2_1',
          episodeIndex: 2,
          name: '2-1 灵堂',
          location: '祖宅灵堂',
          time: 'night',
          atmosphere: '肃穆、哀伤、压抑',
          visualPrompt: 'An ancestral mourning hall at night',
          notes: '众人守灵',
        }],
        storyParagraphs: [{ id: 1, text: '众人在灵堂守灵，烛火摇曳。', sceneRefId: 'scene_2_1' }],
      },
      episodeRawScripts: [],
    } as unknown as ScriptProjectData;

    const source = getEpisodePlanningSource(project, 2);

    expect(source).toMatchObject({
      episodeIndex: 2,
      title: '第二集',
      synopsis: '守灵夜',
      scenes: [{
        sceneHeader: '2-1 灵堂',
        content: '众人在灵堂守灵，烛火摇曳。',
      }],
    });
  });
});
