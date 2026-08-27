import { describe, expect, it } from 'vitest';
import {
  buildSceneCalibrationItem,
  resolveSceneAtmosphere,
} from '@/lib/script/scene-calibrator';
import { analyzeSceneSemantics } from '@/lib/script/scene-semantics';

describe('scene calibration contract', () => {
  it('passes source content and semantic anchors to the AI batch item', () => {
    const item = buildSceneCalibrationItem({
      id: 'scene_1',
      name: '1-3 灵堂',
      location: '灵堂',
      time: 'day',
      atmosphere: '肃穆、哀伤、压抑',
      sourceHeader: '1-3 日 内 灵堂',
      sourceContent: '白幡低垂，遗像前燃着长明灯，家人肃立守灵。',
      semanticTags: ['mourning', '灵堂'],
    });

    expect(item.sourceHeader).toBe('1-3 日 内 灵堂');
    expect(item.sourceContent).toContain('白幡低垂');
    expect(item.semanticTags).toEqual(expect.arrayContaining(['mourning', '灵堂']));
  });

  it('does not allow AI to downgrade a protected mourning atmosphere', () => {
    const atmosphere = resolveSceneAtmosphere(
      {
        location: '灵堂',
        sourceHeader: '1-3 日 内 灵堂',
        sourceContent: '家人守灵，遗像前燃着长明灯。',
      },
      '温馨、亲密、柔和',
    );

    expect(atmosphere).toContain('肃穆');
    expect(atmosphere).not.toContain('温馨');
  });

  it('provides a detailed protected visual design contract for mourning scenes', () => {
    const item = buildSceneCalibrationItem({
      id: 'scene_1',
      name: '1-3 灵堂',
      location: '灵堂',
      time: 'day',
      atmosphere: '肃穆、哀伤、压抑',
      sourceHeader: '1-3 日 内 灵堂',
      sourceContent: '白幡低垂，遗像前燃着长明灯，家人肃立守灵。',
      semanticTags: ['mourning', '灵堂'],
    });
    const profile = analyzeSceneSemantics(item);

    expect(profile.protected).toBe(true);
    expect(item.sourceContent.length).toBeGreaterThan(10);
    expect(item.forbiddenAtmospheres).toEqual(expect.arrayContaining(['温馨']));
  });
});
