import { describe, it, expect } from 'vitest';
import { matchCharacterVariation, resolveCharacterVariationMap } from '../variation-matcher';
import type { Character } from '@/stores/character-library-store';

function makeCharacter(): Character {
  return {
    id: 'char_linwan',
    name: '林婉',
    description: '女主',
    visualTraits: '',
    views: [],
    variations: [
      {
        id: 'var_young',
        name: '青年版',
        visualPrompt: 'young woman in 20s',
        isStageVariation: true,
        episodeRange: [1, 10],
        referenceImage: 'local-image://young.png',
      },
      {
        id: 'var_mid',
        name: '中年版',
        visualPrompt: 'mature woman in 40s',
        isStageVariation: true,
        episodeRange: [11, 25],
        referenceImage: 'local-image://mid.png',
      },
      {
        id: 'var_injured',
        name: '受伤状态',
        visualPrompt: 'bandaged arm, injured',
        referenceImage: 'local-image://injured.png',
      },
      {
        id: 'var_rain',
        name: '雨天装扮',
        visualPrompt: 'raincoat and umbrella',
      },
      {
        id: 'var_dress',
        name: '红丝绒礼服',
        visualPrompt: 'red velvet evening gown',
        referenceImage: 'local-image://dress.png',
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('variation-matcher', () => {
  const char = makeCharacter();

  it('auto-selects stage variation by episodeRange when no explicit outfit is mentioned', () => {
    expect(
      matchCharacterVariation(char, {
        shot: { actionSummary: '林婉在客厅喝茶' },
        episodeIndex: 3,
      })
    ).toBe('var_young');

    expect(
      matchCharacterVariation(char, {
        shot: { actionSummary: '林婉翻阅公司账本' },
        episodeIndex: 15,
      })
    ).toBe('var_mid');
  });

  it('prioritizes explicit outfit name match over stage variation', () => {
    expect(
      matchCharacterVariation(char, {
        shot: { visualDescription: '宴会厅内，林婉身着红丝绒礼服缓缓走下楼梯' },
        episodeIndex: 15,
      })
    ).toBe('var_dress');
  });

  it('matches outfit/state variation via semantic synonyms', () => {
    expect(
      matchCharacterVariation(char, {
        shot: { actionSummary: '林婉手臂流血，用白布草草包扎' },
        episodeIndex: 4,
      })
    ).toBe('var_injured');

    expect(
      matchCharacterVariation(char, {
        scene: { name: '码头雨夜', atmosphere: '暴雨倾盆，众人打伞奔跑' },
        shot: { actionSummary: '林婉在雨夜码头寻找船夫' },
        episodeIndex: 4,
      })
    ).toBe('var_rain');
  });

  it('returns undefined when neither outfit nor episodeRange matches', () => {
    expect(
      matchCharacterVariation(char, {
        shot: { actionSummary: '林婉走进办公室' },
        episodeIndex: 30,
      })
    ).toBeUndefined();
  });

  it('resolves characterVariationMap for a list of characters', () => {
    const map = resolveCharacterVariationMap(['char_linwan', 'unknown_id'], [char], {
      shot: { actionSummary: '林婉负伤倒地' },
      episodeIndex: 2,
    });
    expect(map).toEqual({ char_linwan: 'var_injured' });
  });
});
