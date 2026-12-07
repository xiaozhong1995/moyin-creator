// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * 角色服饰/阶段造型自动匹配器
 *
 * 在剧本分镜同步到制作台（导演台 / S级 / H3）时，按优先级为每个出场角色自动推导变体：
 * 1. 分镜与场景描述显式命中服饰/状态变体名称或同义关键词（如「战斗装」「受伤状态」「睡衣」「雨天装扮」）
 * 2. 当前分镜所属集数落在角色的阶段/年龄变体 episodeRange 内（如第 1-10 集青年版、第 11-20 集中年版）
 * 3. 均未命中时保持默认基础形象（不写入 map）
 */

import type { Character, CharacterVariation } from '@/stores/character-library-store';
import type { ScriptScene, Shot } from '@/types/script';

export interface VariationMatchContext {
  shot?: Partial<Pick<Shot, 'visualDescription' | 'actionSummary' | 'imagePromptZh' | 'imagePrompt' | 'videoPromptZh' | 'dialogue'>>;
  scene?: Partial<Pick<ScriptScene, 'name' | 'location' | 'time' | 'atmosphere' | 'visualPrompt'>>;
  episodeIndex?: number | null;
}

/** 常见服饰/状态变体的扩展同义词（中英文） */
const OUTFIT_SYNONYM_GROUPS: Array<{
  variationKeywords: string[];
  contextKeywords: string[];
}> = [
  {
    variationKeywords: ['受伤', '战损', '负伤', 'injured', 'wounded'],
    contextKeywords: ['受伤', '负伤', '流血', '鲜血', '绷带', '包扎', '伤痕', '擦伤', '血迹', '战损', 'wounded', 'injured', 'bandage', 'bleeding'],
  },
  {
    variationKeywords: ['睡衣', '居家', 'sleepwear', 'pajama'],
    contextKeywords: ['睡衣', '睡袍', '就寝', '熟睡', '刚醒', '被窝', 'pajama', 'sleepwear', 'nightgown'],
  },
  {
    variationKeywords: ['雨天', '雨衣', 'rain'],
    contextKeywords: ['雨衣', '雨伞', '打伞', '撑伞', '淋雨', '暴雨', '大雨', '雨夜', '冒雨', 'raincoat', 'umbrella', 'heavy rain'],
  },
  {
    variationKeywords: ['正装', '礼服', '西装', '晚装', 'formal', 'suit'],
    contextKeywords: ['正装', '西装', '西服', '晚礼服', '礼服', '宴会', '酒会', '晚宴', '颁奖', '面试', 'formal attire', 'tuxedo', 'evening gown'],
  },
  {
    variationKeywords: ['战斗', '战甲', '铠甲', '作战', '战术', 'combat', 'armor', 'tactical'],
    contextKeywords: ['战斗装', '作战服', '战甲', '铠甲', '盔甲', '披甲', '全副武装', '战术装备', 'tactical gear', 'battle armor'],
  },
  {
    variationKeywords: ['冬装', '棉袄', '大衣', '羽绒', 'winter'],
    contextKeywords: ['冬装', '棉袄', '棉服', '羽绒服', '厚大衣', '围巾', '风雪', '暴雪', '大雪', '寒冬', 'winter coat', 'snowstorm'],
  },
  {
    variationKeywords: ['运动', '球衣', '健身', 'sport'],
    contextKeywords: ['运动装', '运动服', '球衣', '训练服', '健身房', '晨跑', '跑步', 'sportswear', 'jersey', 'workout'],
  },
];

function normalizeText(value?: string | null): string {
  return (value || '').trim().toLowerCase();
}

function buildContextText(ctx: VariationMatchContext): string {
  const parts = [
    ctx.shot?.visualDescription,
    ctx.shot?.actionSummary,
    ctx.shot?.imagePromptZh,
    ctx.shot?.imagePrompt,
    ctx.shot?.videoPromptZh,
    ctx.scene?.name,
    ctx.scene?.location,
    ctx.scene?.atmosphere,
    ctx.scene?.visualPrompt,
  ];
  return parts.filter(Boolean).join(' ').toLowerCase();
}

/**
 * 计算某个非阶段服饰变体与当前分镜上下文的匹配分（>0 表示命中）
 */
function scoreOutfitVariation(variation: CharacterVariation, contextText: string): number {
  if (!contextText) return 0;

  const varName = normalizeText(variation.name);
  const varPromptZh = normalizeText(variation.visualPromptZh);
  let score = 0;

  // 1. 直接命中变体名称（如「红礼服」「战斗装」「民国长衫」），长度 >= 2 防止单字误命中
  if (varName.length >= 2 && contextText.includes(varName)) {
    score += 100 + varName.length;
  }

  // 2. 去掉「装 / 服 / 版 / 状态 / 造型」后缀后的核心词命中（如「战斗装」→「战斗」不单用，要求 >=2 且非泛词）
  const strippedName = varName.replace(/(装扮|状态|造型|套装|服饰|版本|装|服|版)$/g, '').trim();
  const genericWords = new Set(['日常', '基础', '默认', '普通', '常规', '标准']);
  if (strippedName.length >= 2 && !genericWords.has(strippedName) && contextText.includes(strippedName)) {
    score += 60 + strippedName.length;
  }

  // 3. 命中内置服饰/状态同义词组
  const varCombined = `${varName} ${varPromptZh} ${normalizeText(variation.visualPrompt)}`;
  for (const group of OUTFIT_SYNONYM_GROUPS) {
    const varMatchesGroup = group.variationKeywords.some((k) => varCombined.includes(k));
    if (!varMatchesGroup) continue;
    const matchedContextCount = group.contextKeywords.filter((k) => contextText.includes(k)).length;
    if (matchedContextCount > 0) {
      score += 45 + matchedContextCount * 5;
    }
  }

  // 有已生成参考图的变体在同分情况下微幅优先
  if (score > 0 && variation.referenceImage) {
    score += 5;
  }

  return score;
}

/**
 * 为单个角色推导当前镜头最合适的变体 ID（未命中返回 undefined，即使用基础形象）
 */
export function matchCharacterVariation(
  character: Character,
  ctx: VariationMatchContext
): string | undefined {
  const variations = character.variations || [];
  if (variations.length === 0) return undefined;

  const contextText = buildContextText(ctx);

  // 优先级 1：显式服饰/状态变体匹配
  const outfitVariations = variations.filter((v) => !v.isStageVariation);
  let bestOutfit: { id: string; score: number } | null = null;
  for (const v of outfitVariations) {
    const score = scoreOutfitVariation(v, contextText);
    if (score > 0 && (!bestOutfit || score > bestOutfit.score)) {
      bestOutfit = { id: v.id, score };
    }
  }
  if (bestOutfit) {
    return bestOutfit.id;
  }

  // 优先级 2：按当前集数自动匹配阶段/年龄变体（episodeRange）
  if (ctx.episodeIndex != null && ctx.episodeIndex > 0) {
    const stageMatches = variations.filter(
      (v) =>
        v.isStageVariation &&
        Array.isArray(v.episodeRange) &&
        v.episodeRange.length === 2 &&
        ctx.episodeIndex! >= v.episodeRange[0] &&
        ctx.episodeIndex! <= v.episodeRange[1]
    );
    if (stageMatches.length > 0) {
      // 优先有参考图的，其次区间更精确的
      stageMatches.sort((a, b) => {
        const imgDiff = Number(Boolean(b.referenceImage)) - Number(Boolean(a.referenceImage));
        if (imgDiff !== 0) return imgDiff;
        const spanA = (a.episodeRange?.[1] ?? 999) - (a.episodeRange?.[0] ?? 0);
        const spanB = (b.episodeRange?.[1] ?? 999) - (b.episodeRange?.[0] ?? 0);
        return spanA - spanB;
      });
      return stageMatches[0].id;
    }
  }

  return undefined;
}

/**
 * 为一组出场角色批量推导 characterVariationMap
 */
export function resolveCharacterVariationMap(
  characterIds: string[],
  libraryCharacters: Character[],
  ctx: VariationMatchContext
): Record<string, string> | undefined {
  if (!characterIds || characterIds.length === 0) return undefined;

  const map: Record<string, string> = {};
  for (const charId of characterIds) {
    const char = libraryCharacters.find((c) => c.id === charId);
    if (!char) continue;
    const matchedVarId = matchCharacterVariation(char, ctx);
    if (matchedVarId) {
      map[charId] = matchedVarId;
    }
  }

  return Object.keys(map).length > 0 ? map : undefined;
}
