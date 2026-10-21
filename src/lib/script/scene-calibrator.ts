// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * AI Scene Calibrator
 * 
 * 使用 AI 智能校准从剧本中提取的场景列表
 * 
 * 功能：
 * 1. 统计每个场景的出场次数、出现集数
 * 2. AI 分析识别重要场景 vs 过渡场景
 * 3. AI 合并相同地点的变体（张家客厅 = 张明家客厅）
 * 4. AI 补充场景信息（建筑风格、光影、道具等）
 * 5. 大师级场景视觉设计（专业提示词生成）
 */

import type { ScriptScene, ProjectBackground, EpisodeRawScript, SceneRawContent, PromptLanguage } from '@/types/script';
import { processBatched } from '@/lib/ai/batch-processor';
import { estimateTokens, safeTruncate } from '@/lib/ai/model-registry';
import { useScriptStore } from '@/stores/script-store';
import { buildSeriesContextSummary } from './series-meta-sync';
import { analyzeSceneSemantics, isAtmosphereConflict } from './scene-semantics';

// ==================== 类型定义 ====================

export interface SceneCalibrationResult {
  /** 校准后的场景列表 */
  scenes: CalibratedScene[];
  /** 被合并的场景记录 */
  mergeRecords: SceneMergeRecord[];
  /** AI 分析说明 */
  analysisNotes: string;
}

export interface CalibratedScene {
  id: string;
  name: string;
  location: string;
  time: string;
  atmosphere: string;
  /** 场景重要性 */
  importance: 'main' | 'secondary' | 'transition';
  /** 出现的集数 */
  episodeNumbers: number[];
  /** 出场次数 */
  appearanceCount: number;
  /** 建筑风格 */
  architectureStyle?: string;
  /** 光影设计 */
  lightingDesign?: string;
  /** 色彩基调 */
  colorPalette?: string;
  /** 关键道具 */
  keyProps?: string[];
  /** 空间布局 */
  spatialLayout?: string;
  /** 时代特征 */
  eraDetails?: string;
  /** 英文视觉提示词 */
  visualPromptEn?: string;
  /** 中文视觉描述 */
  visualPromptZh?: string;
  /** 原始名称变体 */
  nameVariants: string[];
}

export interface SceneMergeRecord {
  /** 最终使用的名称 */
  finalName: string;
  /** 被合并的变体 */
  variants: string[];
  /** 合并原因 */
  reason: string;
}

export interface SceneStats {
  name: string;
  location: string;
  /** 出场次数 */
  appearanceCount: number;
  /** 出现的集数 */
  episodeNumbers: number[];
  /** 场景内容样本 */
  contentSamples: string[];
  /** 出场角色 */
  characters: string[];
  /** 时间设定 */
  times: string[];
  /** 动作描写样本（用于推断场景道具/布局） */
  actionSamples: string[];
  /** 对白样本（用于理解场景用途） */
  dialogueSamples: string[];
}

/** @deprecated 不再需要手动传递，自动从服务映射获取 */
export interface CalibrationOptions {
  apiKey?: string;
  provider?: string;
  baseUrl?: string;
  promptLanguage?: PromptLanguage;
  onProgress?: (current: number, total: number, message: string) => void;
}

export interface SceneCalibrationItem {
  sceneId: string;
  name: string;
  location: string;
  sourceHeader: string;
  sourceContent: string;
  semanticTags: string[];
  semanticEvidence: string[];
  forbiddenAtmospheres: string[];
  characters: string;
  appearCount: number;
  episodes: string;
  actionSamples: string[];
  dialogueSamples: string[];
}

export function buildSceneCalibrationItem(
  scene: ScriptScene,
  sceneStat?: SceneStats,
): SceneCalibrationItem {
  const profile = analyzeSceneSemantics({
    header: scene.sourceHeader,
    location: scene.location,
    content: scene.sourceContent || sceneStat?.contentSamples.join('\n'),
  });
  return {
    sceneId: scene.id,
    name: scene.name || scene.location,
    location: scene.location,
    sourceHeader: scene.sourceHeader || sceneStat?.name || scene.location,
    sourceContent: (scene.sourceContent || sceneStat?.contentSamples.join('\n') || '').slice(0, 3000),
    semanticTags: [...new Set([...(scene.semanticTags || []), ...profile.tags])],
    semanticEvidence: profile.evidence,
    forbiddenAtmospheres: profile.forbiddenAtmospheres,
    characters: sceneStat?.characters?.slice(0, 5).join(', ') || '未知',
    appearCount: sceneStat?.appearanceCount || scene.appearanceCount || 1,
    episodes: sceneStat?.episodeNumbers?.join(',') || scene.episodeNumbers?.join(',') || '1',
    actionSamples: sceneStat?.actionSamples?.slice(0, 5) || [],
    dialogueSamples: sceneStat?.dialogueSamples?.slice(0, 3) || [],
  };
}

export function resolveSceneAtmosphere(
  source: Pick<ScriptScene, 'location' | 'sourceHeader' | 'sourceContent'>,
  aiAtmosphere?: string,
  fallbackAtmosphere?: string,
): string {
  const profile = analyzeSceneSemantics({
    header: source.sourceHeader,
    location: source.location,
    content: source.sourceContent,
  });
  if (isAtmosphereConflict(aiAtmosphere, profile)) return profile.atmosphere;
  if (profile.protected) return aiAtmosphere?.trim() || profile.atmosphere;
  return aiAtmosphere?.trim() || fallbackAtmosphere || profile.atmosphere;
}

// ==================== 统计函数 ====================

/**
 * 从分集剧本中统计所有场景的出场数据
 */
export function collectSceneStats(
  episodeScripts: EpisodeRawScript[]
): Map<string, SceneStats> {
  const stats = new Map<string, SceneStats>();
  
  if (!episodeScripts || !Array.isArray(episodeScripts)) {
    console.warn('[collectSceneStats] episodeScripts 无效');
    return stats;
  }
  
  for (const ep of episodeScripts) {
    if (!ep || !ep.scenes) continue;
    const epIndex = ep.episodeIndex ?? 0;
    
    for (const scene of ep.scenes) {
      if (!scene || !scene.sceneHeader) continue;
      
      // 解析场景头获取地点
      const location = extractLocationFromHeader(scene.sceneHeader);
      const key = normalizeLocation(location);
      
      let stat = stats.get(key);
      if (!stat) {
        stat = {
          name: location,
          location: location,
          appearanceCount: 0,
          episodeNumbers: [],
          contentSamples: [],
          characters: [],
          times: [],
          actionSamples: [],
          dialogueSamples: [],
        };
        stats.set(key, stat);
      }
      
      stat.appearanceCount++;
      if (!stat.episodeNumbers.includes(epIndex)) {
        stat.episodeNumbers.push(epIndex);
      }
      
      // 收集内容样本
      if (stat.contentSamples.length < 5) {
        const sample = scene.content?.slice(0, 800) || scene.sceneHeader;
        stat.contentSamples.push(`第${epIndex}集: ${sample}`);
      }
      
      // 收集动作描写（用于推断道具和场景布局）
      if (scene.actions && scene.actions.length > 0 && stat.actionSamples.length < 8) {
        // 使用解析出的动作描写（△开头）
        for (const action of scene.actions.slice(0, 3)) {
          if (action && stat.actionSamples.length < 8) {
            stat.actionSamples.push(`第${epIndex}集: ${action.slice(0, 300)}`);
          }
        }
      } else if (scene.content && stat.actionSamples.length < 8) {
        // 如果没有△动作，使用场景内容的前200字作为动作样本
        const contentSample = scene.content.slice(0, 500).replace(/\n/g, ' ');
        stat.actionSamples.push(`第${epIndex}集: ${contentSample}`);
      }
      
      // 收集对白样本（用于理解场景中发生了什么）
      if (scene.dialogues && stat.dialogueSamples.length < 5) {
        for (const d of scene.dialogues.slice(0, 2)) {
          if (d && stat.dialogueSamples.length < 5) {
            stat.dialogueSamples.push(`${d.character}: ${d.line.slice(0, 50)}`);
          }
        }
      }
      
      // 收集角色
      for (const char of (scene.characters || [])) {
        if (!stat.characters.includes(char)) {
          stat.characters.push(char);
        }
      }
      
      // 收集时间
      const time = extractTimeFromHeader(scene.sceneHeader);
      if (time && !stat.times.includes(time)) {
        stat.times.push(time);
      }
    }
  }
  
  return stats;
}

/**
 * 从场景头提取地点
 * 如 "1-1 日 内 沪上 张家" → "沪上 张家"
 */
function extractLocationFromHeader(header: string): string {
  // 去除场景编号和时间/内外标记
  const parts = header.split(/\s+/);
  // 跳过 "1-1", "日/夜", "内/外"
  const locationParts = parts.filter(p => 
    !p.match(/^\d+-\d+$/) && 
    !p.match(/^(日|夜|晨|暮|黄昏|黎明)$/) &&
    !p.match(/^(内|外|内\/外)$/)
  );
  return locationParts.join(' ') || header;
}

/**
 * 从场景头提取时间
 */
function extractTimeFromHeader(header: string): string {
  const timeMatch = header.match(/(日|夜|晨|暮|黄昏|黎明|清晨|傍晚)/);
  return timeMatch ? timeMatch[1] : '日';
}

/**
 * 标准化地点名称用于匹配
 */
function normalizeLocation(location: string): string {
  return cleanLocationString(location)
    .replace(/\s+/g, '')
    .replace(/[\uff08\uff09()]/g, '')
    .toLowerCase();
}

/**
 * 清理场景地点字符串，移除人物信息等无关内容
 */
function cleanLocationString(location: string): string {
  if (!location) return '';
  // 移除 "人物：XXX" 部分
  let cleaned = location.replace(/\s*人物[\uff1a:].*/g, '');
  // 移除 "角色：XXX" 部分
  cleaned = cleaned.replace(/\s*角色[\uff1a:].*/g, '');
  // 移除 "时间：XXX" 部分
  cleaned = cleaned.replace(/\s*时间[\uff1a:].*/g, '');
  // 去除首尾空白
  return cleaned.trim();
}

// ==================== 核心校准函数 ====================

/**
 * AI 校准所有场景（轻量级模式）
 * 
 * 【重要】此函数只补充现有场景的美术设计信息，不改变：
 * - 场景列表（不新增、不删除、不合并）
 * - 场景顺序
 * - viewpoints（多视角联合图数据）
 * - sceneIds、shotIds 等关联数据
 */
export async function calibrateScenes(
  currentScenes: ScriptScene[],
  background: ProjectBackground,
  episodeScripts: EpisodeRawScript[],
  _options?: CalibrationOptions // 不再需要，保留以兼容
): Promise<SceneCalibrationResult> {
  
  // 【轻量级模式】直接使用 currentScenes，不重新统计
  if (!currentScenes || currentScenes.length === 0) {
    console.warn('[calibrateScenes] currentScenes 为空，无法校准');
    return {
      scenes: [],
      mergeRecords: [],
      analysisNotes: '场景列表为空',
    };
  }
  
  console.log('[calibrateScenes] 轻量级模式：为', currentScenes.length, '个现有场景补充美术设计');
  
  // 1. 收集场景的动作描写样本（用于推断道具）
  const stats = collectSceneStats(episodeScripts);
  
  // 2. 准备场景批处理 items（每个场景带上统计信息）
  const batchItems: SceneCalibrationItem[] = currentScenes.map((scene) => {
    const normalizedLoc = scene.location?.replace(/\s+/g, '').toLowerCase() || '';
    let sceneStat: SceneStats | undefined;
    for (const [key, stat] of stats) {
      if (key.includes(normalizedLoc) || normalizedLoc.includes(key) || 
          stat.name === scene.name || stat.location === scene.location) {
        sceneStat = stat;
        break;
      }
    }
    return buildSceneCalibrationItem(scene, sceneStat);
  });
  
  // 2.5 注入剧级上下文
  const store = useScriptStore.getState();
  const activeProjectId = store.activeProjectId;
  const seriesMeta = activeProjectId ? store.projects[activeProjectId]?.seriesMeta : null;
  const seriesCtx = buildSeriesContextSummary(seriesMeta || null);
  const seriesCtxBlock = seriesCtx ? `\n\n${seriesCtx}\n` : '';

  // 3. 构建共享的 system prompt
  const systemPrompt = `你是专业的影视美术指导和场景设计师，擅长为现有场景补充专业的视觉设计方案。${seriesCtxBlock}

【核心任务】
为以下场景补充美术设计信息，用于生成场景概念图。

【重要约束】
1. **不新增场景** - 只处理列表中的场景
2. **不删除场景** - 即使是过渡场景也保留
3. **不合并场景** - 只记录“合并建议”，不自行合并
4. **保持原始 sceneId** - 必须原样返回

【场景设计要素 - 必须基于原始场景内容和语义锚点生成】
为每个场景补充：
- 具体地点、建筑风格、光影设计、色彩基调
- **关键道具**：必须根据「原始场景内容」和动作描写提取
- 空间布局、时代特征、importance 分类
- 中文详细视觉描述和英文视觉提示词

【语义一致性硬约束】
- semanticTags 和 semanticEvidence 是原文证据，不得忽略。
- forbiddenAtmospheres 中的词禁止出现在最终 atmosphere 中。
- 例如灵堂、葬礼、守灵、遗像、棺材必须保持肃穆/哀伤/压抑，不得写成温馨、欢乐或喜庆。
- 不得因为对白中出现“笑容”等 incidental 词，改变场景的主要语义。

【纯环境空镜硬约束（极重要）】
场景概念图是“可复用的环境参考”，将与其他角色参考图分开使用，因此视觉提示词中**绝不允许出现人物**：
- 禁止出现任何角色名（如剧本中的主角/配角名字）、任何人物描写（外貌、服装、年龄、动作、姿态）。
- 原始场景内容中的“某某拖着行李箱走进来”等人物动作，只能转写为环境痕迹（如“路口放着一枚被遗忘的行李箱”“地上有新鲜脚印”），不得写出人物本身。
- 允许保留有人类活动痕迹的道具与氛围（烛光、白布、餐桌摆设），但画面中必须空无一人。
- visualPromptZh 和 visualPromptEn 都必须遵守此约束。

请以JSON格式返回分析结果。`;

  // 共享的背景上下文
  const outlineContext = safeTruncate(background.outline || '', 1500);

  try {
    // 闭包收集跨批次的聚合字段
    const allMergeRecords: SceneMergeRecord[] = [];
    const allAnalysisNotes: string[] = [];
    
    const { results: sceneResults, failedBatches } = await processBatched<
      typeof batchItems[number],
      any
    >({
      items: batchItems,
      feature: 'script_analysis',
      buildPrompts: (batch) => {
      const sceneList = batch.map((s, i) => {
          const actionInfo = s.actionSamples.length
            ? `\n   动作描写: ${s.actionSamples.join('; ')}`
            : '';
          const dialogueInfo = s.dialogueSamples.length
            ? `\n   对白样本: ${s.dialogueSamples.join('; ')}`
            : '';
          const semanticInfo = s.semanticTags.length
            ? `\n   语义锚点: ${s.semanticTags.join('、')}\n   原文证据: ${s.semanticEvidence.join('、') || '无'}\n   禁止氛围: ${s.forbiddenAtmospheres.join('、') || '无'}`
            : '';
          return `${i + 1}. [sceneId: ${s.sceneId}] ${s.name}\n   地点: ${s.location} [出场${s.appearCount}次, 集数${s.episodes}]\n   场景头: ${s.sourceHeader}\n   原始场景内容: ${s.sourceContent || '无'}\n   角色: ${s.characters}${semanticInfo}${actionInfo}${dialogueInfo}`;
        }).join('\n\n');
        
        const user = `【剧本信息】
剧名：《${background.title}》
${background.genre ? `类型：${background.genre}` : ''}
${background.era ? `时代：${background.era}` : ''}
${background.storyStartYear ? `故事年份：${background.storyStartYear}年${background.storyEndYear && background.storyEndYear !== background.storyStartYear ? ` - ${background.storyEndYear}年` : ''}` : ''}
${background.timelineSetting ? `时间线：${background.timelineSetting}` : ''}
${background.worldSetting ? `世界观：${safeTruncate(background.worldSetting, 200)}` : ''}
总集数：${episodeScripts.length}集

【故事大纲】
${outlineContext || '无'}

【现有场景列表 - 请为每个场景补充美术设计】（共${batch.length}个）
${sceneList}

【输出规则】
1. 必须返回每个场景的 sceneId（与输入完全一致）
2. 必须返回 name、location、atmosphere、architectureStyle、lightingDesign、colorPalette、keyProps、spatialLayout、eraDetails、visualPromptZh、visualPromptEn
3. atmosphere 必须服从语义锚点和禁止氛围约束
4. keyProps 必须从原始场景内容和动作描写中提取
5. visualPromptZh 必须是100-180字的空间化中文视觉描述；visualPromptEn 必须是50-80词的英文生图提示词。两者都必须是纯环境空镜：不得包含任何人物、角色名、人物外貌或人物动作；原文中的人物动作只能转写为环境痕迹（遗留物品、脚印、摆设等）
6. 合并建议放在 mergeRecords

请返回JSON格式：
{
  "scenes": [
    {
      "sceneId": "原始场景ID",
      "name": "场景名称",
      "location": "具体地点",
      "importance": "main/secondary/transition",
      "architectureStyle": "建筑风格",
      "lightingDesign": "光影设计",
      "colorPalette": "色彩基调",
      "keyProps": ["道具1", "道具2"],
      "spatialLayout": "空间布局",
      "eraDetails": "时代特征",
      "atmosphere": "氛围",
      "visualPromptZh": "包含空间结构、材质、光线、色彩和构图的详细中文视觉描述，纯环境空镜，不出现任何人物",
      "visualPromptEn": "Detailed English scene prompt with setting, architecture, lighting, props, mood and composition. Environment only — no people, no characters"
    }
  ],
  "mergeRecords": [],
  "analysisNotes": "分析说明"
}`;
        return { system: systemPrompt, user };
      },
      parseResult: (raw) => {
        // 增强容错的 JSON 解析
        let cleaned = raw.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
        const jsonStart = cleaned.indexOf('{');
        const jsonEnd = cleaned.lastIndexOf('}');
        if (jsonStart !== -1 && jsonEnd !== -1) {
          cleaned = cleaned.slice(jsonStart, jsonEnd + 1);
        }
        
        let batchParsed: { scenes?: any[]; mergeRecords?: any[]; analysisNotes?: string } = { scenes: [] };
        try {
          batchParsed = JSON.parse(cleaned);
        } catch (parseErr) {
          console.warn('[calibrateScenes] 批次JSON解析失败，尝试部分解析...');
          const partialScenes: any[] = [];
          const scenePattern = /\{\s*"sceneId"\s*:\s*"([^"]+)"[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g;
          let match;
          while ((match = scenePattern.exec(raw)) !== null) {
            try {
              const sceneObj = JSON.parse(match[0]);
              if (sceneObj.sceneId) partialScenes.push(sceneObj);
            } catch { /* skip */ }
          }
          if (partialScenes.length > 0) {
            batchParsed = { scenes: partialScenes, mergeRecords: [], analysisNotes: '部分解析' };
          } else {
            throw parseErr;
          }
        }
        
        // 收集聚合字段
        allMergeRecords.push(...(batchParsed.mergeRecords || []));
        if (batchParsed.analysisNotes) allAnalysisNotes.push(batchParsed.analysisNotes);
        
        // 返回 Map<sceneId, 场景数据>
        const map = new Map<string, any>();
        for (const s of (batchParsed.scenes || [])) {
          if (s.sceneId) {
            map.set(s.sceneId, s);
          }
          // 备用：用 location/name 映射
          if (s.location) map.set('loc:' + normalizeLocation(s.location), s);
          if (s.name) map.set('loc:' + normalizeLocation(s.name), s);
        }
        return map;
      },
      estimateItemTokens: (item) => estimateTokens(
        `${item.name} ${item.location} ${item.sourceHeader} ${item.sourceContent} ` +
        `${item.semanticTags.join(' ')} ${item.semanticEvidence.join(' ')} ${item.characters} ` +
        item.actionSamples.join(' ') + ' ' + item.dialogueSamples.join(' ')
      ),
      estimateItemOutputTokens: () => 700,
      maxItemsPerBatch: 4,
      apiOptions: {
        temperature: 0.2,
        maxTokens: 8192,
        disableThinking: true,
      },
      onBatchError: diagnostic => {
        console.warn('[SceneCalibrator] 批次诊断:', diagnostic);
      },
      onProgress: (completed, total, message) => {
        _options?.onProgress?.(completed, total, `[场景校准] ${message}`);
      },
      staggerMs: 1000,
    });
    
    if (failedBatches > 0) {
      console.warn(`[SceneCalibrator] ${failedBatches} 批次失败，使用部分结果`);
    }
    
    console.log('[calibrateScenes] AI 返回', sceneResults.size, '个场景结果');
    
    // 【关键】按原始顺序遍历 currentScenes，只更新美术字段
    const scenes: CalibratedScene[] = currentScenes.map((orig, i) => {
      let aiData = sceneResults.get(orig.id);
      if (!aiData) aiData = sceneResults.get('loc:' + normalizeLocation(orig.location || ''));
      if (!aiData) aiData = sceneResults.get('loc:' + normalizeLocation(orig.name || ''));
      
      const matched = !!aiData;
      console.log(`[calibrateScenes] 场景 #${i + 1} "${orig.name || orig.location}" (${orig.id}) -> AI 匹配: ${matched ? '✓' : '✗'}`);
      
      return {
        id: orig.id,
        name: orig.name || orig.location,
        location: orig.location,
        time: orig.time || 'day',
        atmosphere: resolveSceneAtmosphere(
          orig,
          aiData?.atmosphere,
          orig.atmosphere,
        ),
        importance: aiData?.importance || (orig as any).importance || 'secondary',
        episodeNumbers: (orig as any).episodeNumbers || [],
        appearanceCount: (orig as any).appearanceCount || 1,
        architectureStyle: aiData?.architectureStyle || (orig as any).architectureStyle,
        lightingDesign: aiData?.lightingDesign || (orig as any).lightingDesign,
        colorPalette: aiData?.colorPalette || (orig as any).colorPalette,
        keyProps: aiData?.keyProps || (orig as any).keyProps,
        spatialLayout: aiData?.spatialLayout || (orig as any).spatialLayout,
        eraDetails: aiData?.eraDetails || (orig as any).eraDetails,
        visualPromptZh: aiData?.visualPromptZh || orig.visualPrompt,
        visualPromptEn: aiData?.visualPromptEn || orig.visualPromptEn,
        nameVariants: [orig.name || orig.location],
      };
    });
    
    return {
      scenes,
      mergeRecords: allMergeRecords,
      analysisNotes: allAnalysisNotes.join('; ') || '',
    };
  } catch (error) {
    console.error('[SceneCalibrator] AI校准失败:', error);
    const fallbackScenes: CalibratedScene[] = Array.from(stats.values())
      .sort((a, b) => b.appearanceCount - a.appearanceCount)
      .map((s, i) => ({
        id: `scene_${i + 1}`,
        name: s.name,
        location: s.location,
        time: s.times[0] || 'day',
        atmosphere: analyzeSceneSemantics({ location: s.location }).atmosphere,
        importance: (s.appearanceCount >= 5 ? 'main' : 
                    s.appearanceCount >= 2 ? 'secondary' : 'transition') as any,
        episodeNumbers: s.episodeNumbers,
        appearanceCount: s.appearanceCount,
        nameVariants: [s.name],
      }));
    
    return {
      scenes: fallbackScenes,
      mergeRecords: [],
      analysisNotes: 'AI校准失败，返回基于统计的结果',
    };
  }
}

/**
 * AI 校准单集场景
 */
export async function calibrateEpisodeScenes(
  episodeIndex: number,
  currentScenes: ScriptScene[],
  background: ProjectBackground,
  episodeScripts: EpisodeRawScript[],
  options: CalibrationOptions
): Promise<SceneCalibrationResult> {
  // 找到该集的剧本
  const episodeScript = episodeScripts.find(ep => ep.episodeIndex === episodeIndex);
  if (!episodeScript) {
    throw new Error(`找不到第 ${episodeIndex} 集的剧本`);
  }
  
  // 只校准该集的场景。初始解析时场景名称带有“集号-场景号”前缀，优先用它精确筛选。
  const episodePrefix = new RegExp(`^${episodeIndex}-\\d+\\b`);
  const scopedScenes = currentScenes.filter(scene => episodePrefix.test(scene.name || ''));
  const scenesToCalibrate = scopedScenes.length > 0 ? scopedScenes : currentScenes;
  const singleEpisodeScripts = [episodeScript];

  // 复用全局校准逻辑，但只传入单集数据
  return calibrateScenes(scenesToCalibrate, background, singleEpisodeScripts, options);
}

// ==================== 转换函数 ====================

/**
 * 将校准结果转换回 ScriptScene 格式
 */
export function convertToScriptScenes(
  calibrated: CalibratedScene[],
  originalScenes?: ScriptScene[],
  promptLanguage: PromptLanguage = 'zh+en',
): ScriptScene[] {
  return calibrated.map(c => {
    // 查找原始场景数据
    const original = originalScenes?.find(orig =>
      orig.id === c.id ||
      orig.name === c.name || 
      orig.location === c.location ||
      normalizeLocation(orig.location) === normalizeLocation(c.location)
    );
    
    // 清理地点字符串
    const cleanedLocation = cleanLocationString(c.location);
    const nextVisualPromptZh = c.visualPromptZh || original?.visualPrompt;
    const nextVisualPromptEn = c.visualPromptEn || original?.visualPromptEn;
    
    return {
      // 保留原始字段
      ...original,
      // 更新/补充 AI 校准的字段
      id: original?.id || c.id,
      name: c.name,
      location: cleanedLocation,
      time: c.time,
      atmosphere: c.atmosphere,
      // 专业场景设计字段
      visualPrompt: promptLanguage === 'en' ? undefined : nextVisualPromptZh,
      visualPromptEn: promptLanguage === 'zh' ? undefined : nextVisualPromptEn,
      architectureStyle: c.architectureStyle,
      lightingDesign: c.lightingDesign,
      colorPalette: c.colorPalette,
      keyProps: c.keyProps,
      spatialLayout: c.spatialLayout,
      eraDetails: c.eraDetails,
      // 出场统计
      episodeNumbers: c.episodeNumbers,
      appearanceCount: c.appearanceCount,
      importance: c.importance,
      // 标签
      tags: [
        c.importance,
        `出场${c.appearanceCount}次`,
        ...(c.keyProps || []).slice(0, 3),
      ],
      // 【修复】保留原始场景的 viewpoints 数据（AI视角分析结果）
      viewpoints: original?.viewpoints,
    };
  });
}

/**
 * 按重要性排序场景
 */
export function sortByImportance(scenes: CalibratedScene[]): CalibratedScene[] {
  const order = { main: 0, secondary: 1, transition: 2 };
  return [...scenes].sort((a, b) => {
    // 先按重要性
    const importanceOrder = order[a.importance] - order[b.importance];
    if (importanceOrder !== 0) return importanceOrder;
    // 再按出场次数
    return b.appearanceCount - a.appearanceCount;
  });
}
