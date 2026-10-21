import { describe, expect, it, beforeEach } from 'vitest';
import { useDirectorStore } from '@/stores/director-store';

/**
 * 回归：分镜规划里的动作时间片段（promptTimeline）必须能随「分镜 → 场景编辑列表」
 * 的转换带进 SplitScene。历史缺陷是 SplitScene 根本没有这个字段，
 * 于是「0-4s / 4-8s / 8-12s」的分段结构在导入后整段消失，只剩自由文本提示词。
 */
describe('director store scene import', () => {
  beforeEach(() => {
    const store = useDirectorStore.getState();
    store.setActiveProjectId('project_timeline');
    store.ensureProject('project_timeline');
  });

  const baseScene = {
    promptZh: '场景提示词',
    imagePrompt: 'start frame',
    imagePromptZh: '首帧',
    videoPrompt: '0-4s he enters',
    videoPromptZh: '0-4s 他进入',
    needsEndFrame: false,
  };

  it('keeps the prompt timeline when importing a shot into the scene editing list', () => {
    const phases = [
      { range: '0-4s', action: '推近' },
      { range: '4-8s', action: '转身' },
    ];

    useDirectorStore.getState().addScenesFromScript([{ ...baseScene, promptTimeline: phases }]);

    const scenes = useDirectorStore.getState().projects['project_timeline'].splitScenes;
    const added = scenes[scenes.length - 1];
    expect(added.promptTimeline).toEqual(phases);
    // 提示词本身照旧保留
    expect(added.videoPromptZh).toBe('0-4s 他进入');
  });

  it('omits the field when the source shot has no timeline', () => {
    useDirectorStore.getState().addScenesFromScript([{ ...baseScene }]);

    const scenes = useDirectorStore.getState().projects['project_timeline'].splitScenes;
    const added = scenes[scenes.length - 1];
    expect(added.promptTimeline).toBeUndefined();
  });
});
