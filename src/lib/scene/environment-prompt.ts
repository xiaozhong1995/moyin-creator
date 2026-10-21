// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * 场景提示词净化 — 纯环境空镜保障
 *
 * 场景库定位是"可复用的环境参考"，但剧本生成的场景视觉提示词
 * 可能包含人物（如"前景是孔雨绵拖着行李箱"），导致场景图中人物被画死。
 *
 * 本助手在场景生图前检测提示词中是否出现本项目角色名；
 * 命中时用文本模型把人物描写剥离（人物动作转写为环境痕迹），
 * 其余内容逐字保留。LLM 不可用时回退到按句剔除的朴素策略。
 */

import { callFeatureAPI } from '@/lib/ai/feature-router';
import { useCharacterLibraryStore } from '@/stores/character-library-store';
import { useAppSettingsStore } from '@/stores/app-settings-store';
import { useProjectStore } from '@/stores/project-store';
import { extractJson } from '@/lib/utils/json-cleaner';

export interface EnvironmentPromptResult {
  prompt: string;
  /** 是否发生了净化 */
  cleaned: boolean;
  /** 命中的角色名 */
  matchedNames: string[];
}

/** 当前项目的角色名列表（与角色库选择器的项目过滤规则一致） */
function getProjectCharacterNames(): string[] {
  try {
    const { characters } = useCharacterLibraryStore.getState();
    const { resourceSharing } = useAppSettingsStore.getState();
    const { activeProjectId } = useProjectStore.getState();
    const list = resourceSharing.shareCharacters
      ? characters
      : activeProjectId
        ? characters.filter((c) => c.projectId === activeProjectId)
        : [];
    const names = new Set<string>();
    for (const c of list) {
      const name = c.name?.trim();
      // 过滤过短名称，避免误伤（如单字"张"）
      if (name && name.length >= 2) names.add(name);
    }
    return [...names];
  } catch {
    return [];
  }
}

const SYSTEM_PROMPT = `你负责净化影视场景概念图提示词，使其成为"纯环境空镜"。
规则：
1. 删除提示词中所有人物描写：角色名、人物外貌、服装、年龄、动作、姿态、表情。
2. 人物动作可以转写为环境痕迹（如"孔雨绵拖着行李箱走过"→"路口放着一只被遗落的行李箱，地面有拖行痕迹"）。
3. 其余所有内容必须逐字保留：空间结构、材质、光线、氛围、构图、风格词、标记符号（如 <instruction>）、负面提示词（Negative constraints）与整体格式结构。
4. 不要新增场景元素，不要改写无关内容。
只返回 JSON：{"prompt": "<净化后的完整提示词>"}`;

function naiveStrip(text: string, names: string[]): string {
  // 按句剔除包含角色名的句子，其余保留
  const parts = text.split(/(?<=[。！？；;\n])/).filter((seg) => !names.some((n) => seg.includes(n)));
  const base = (parts.join('') || text).trim();
  const suffix = '画面为纯环境空镜，空无一人，no people in frame';
  return base.includes('空无一人') ? base : `${base}。${suffix}`;
}

/**
 * 场景生图前调用：若提示词包含本项目角色名，净化为纯环境描述。
 * 未命中角色名时原样返回（零开销）。
 */
export async function ensureEnvironmentOnlyPrompt(prompt: string): Promise<EnvironmentPromptResult> {
  const original = (prompt || '').trim();
  if (!original) return { prompt, cleaned: false, matchedNames: [] };

  const matchedNames = getProjectCharacterNames().filter((n) => original.includes(n));
  if (matchedNames.length === 0) return { prompt, cleaned: false, matchedNames: [] };

  console.log('[EnvironmentPrompt] 检测到场景提示词包含角色，开始净化:', matchedNames);

  try {
    const raw = await callFeatureAPI(
      'script_analysis',
      SYSTEM_PROMPT,
      `【角色名】${matchedNames.join('、')}\n\n【原始提示词】\n${original}`,
      { jsonMode: true, temperature: 0.1, maxTokens: 4096, disableThinking: true }
    );
    const parsed = JSON.parse(extractJson(raw) || raw);
    const cleaned = typeof parsed?.prompt === 'string' ? parsed.prompt.trim() : '';
    if (cleaned && !matchedNames.some((n) => cleaned.includes(n))) {
      return { prompt: cleaned, cleaned: true, matchedNames };
    }
    throw new Error('净化结果仍包含角色名');
  } catch (e) {
    console.warn('[EnvironmentPrompt] LLM 净化失败，使用按句剔除兜底:', e);
    const fallback = naiveStrip(original, matchedNames);
    return { prompt: fallback, cleaned: fallback !== original, matchedNames };
  }
}
