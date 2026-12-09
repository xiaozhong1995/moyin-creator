import { jsonrepair } from 'jsonrepair';
import { z } from 'zod';
import { callFeatureAPI, getFeatureConfig } from '@/lib/ai/feature-router';
import { runWithConcurrency } from '@/lib/story-planning/profile';
import type { EpisodeRawScript, ProjectBackground, SceneRawContent } from '@/types/script';

const AI_CHUNK_MAX_CHARS = 4000;

const AISceneChunkSchema = z.object({
  sceneHeader: z.string().min(1),
  location: z.string().optional(),
  timeOfDay: z.string().optional(),
  characters: z.array(z.string()).default([]),
  content: z.string().min(1),
});

const AIEpisodeChunkSchema = z.object({
  episodeIndex: z.number().int().positive().optional(),
  title: z.string().min(1),
  synopsis: z.string().optional(),
  scenes: z.array(AISceneChunkSchema).min(1),
});

const AIScriptChunkResultSchema = z.object({
  title: z.string().optional(),
  genre: z.string().optional(),
  era: z.string().optional(),
  outline: z.string().optional(),
  worldSetting: z.string().optional(),
  themes: z.array(z.string()).optional(),
  episodes: z.array(AIEpisodeChunkSchema).min(1),
});

/**
 * Splits a long raw text into paragraph-aligned chunks (<= maxChars each) so multiple chunks
 * can be parsed concurrently without truncation.
 */
export function splitScriptTextIntoChunks(rawText: string, maxChars = AI_CHUNK_MAX_CHARS): string[] {
  const text = rawText.trim();
  if (!text) return [];
  if (text.length <= maxChars) return [text];

  const paragraphs = text.split(/\n{2,}|\r?\n/);
  const chunks: string[] = [];
  let current = '';

  for (const para of paragraphs) {
    if (!para.trim()) continue;
    if (current && current.length + para.length + 1 > maxChars) {
      chunks.push(current.trim());
      current = para;
    } else {
      current = current ? `${current}\n${para}` : para;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

/**
 * Determines whether regex parsing failed or collapsed a long non-standard novel/prose text
 * into a single giant scene, in which case concurrent LLM structured splitting should take over.
 */
export function shouldUseAIStructuredSplit(
  episodes: EpisodeRawScript[],
  rawText: string,
): boolean {
  if (episodes.length === 0) return true;
  const trimmedLen = rawText.trim().length;
  if (trimmedLen < 800) return false;
  const totalScenes = episodes.reduce((sum, ep) => sum + (ep.scenes?.length || 0), 0);
  if (totalScenes === 0) return true;
  // Collapsed: >1200 chars of prose with only 1 scene and no standard scene numbering (e.g., 1-1 / 1-2)
  const hasStandardSceneHeader = /(?:^|\n)\s*\d+-\d+[\s\u4e00-\u9fa5]/.test(rawText);
  if (!hasStandardSceneHeader && totalScenes <= 1 && trimmedLen > 1200) {
    return true;
  }
  return false;
}

function parseLenientJson(raw: string): unknown {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    return JSON.parse(jsonrepair(trimmed));
  }
}

export interface SmartScriptParseResult {
  background: ProjectBackground;
  episodes: EpisodeRawScript[];
  usedConcurrentChunks: number;
}

/**
 * Concurrent LLM-based structured parser for non-standard scripts, novels, and prose outlines.
 * Produces standard ProjectBackground + EpisodeRawScript[] directly consumable by convertToScriptData().
 */
export async function parseNonStandardScriptWithAI(
  rawText: string,
  options?: { concurrency?: number },
): Promise<SmartScriptParseResult | null> {
  if (!getFeatureConfig('script_analysis')) return null;

  const chunks = splitScriptTextIntoChunks(rawText, AI_CHUNK_MAX_CHARS);
  if (chunks.length === 0) return null;

  const systemPrompt = [
    '你是专业影视剧本拆解编辑。请把非标准剧本/小说/大纲文本忠实拆分为结构化的集（episodes）与场景（scenes）。',
    '核心要求：',
    '1. 严禁虚构原文不存在的情节、角色或台词；每个 scene.content 必须完整保留对应原文段落，不得过度概括删减。',
    '2. 每当时间、地点或核心戏份切换时划分新场景；单场 content 尽量控制在 200–800 字，便于后续分镜。',
    '3. sceneHeader 统一写成「集号-场号 时段 地点」格式（如「1-1 夜 内 茶馆二楼」），characters 列出该场实际出场人物名。',
    '4. 直接返回纯 JSON 对象（不要输出 Markdown）：',
    '{"title":"剧名","genre":"题材","era":"时代","outline":"简短大纲","worldSetting":"世界观","themes":["主题"],"episodes":[{"episodeIndex":1,"title":"集标题","synopsis":"本集简介","scenes":[{"sceneHeader":"1-1 夜 内 地点","location":"地点","timeOfDay":"夜","characters":["角色A"],"content":"保留原文内容"}]}]}',
  ].join('\n');

  const parsedChunks = await runWithConcurrency(
    chunks,
    Math.min(3, options?.concurrency ?? 3),
    async (chunk, idx) => {
      const userPrompt = chunks.length > 1
        ? `这是完整文本的第 ${idx + 1}/${chunks.length} 段，请仅拆解本段内容：\n\n${chunk}`
        : chunk;
      const raw = await callFeatureAPI('script_analysis', systemPrompt, userPrompt, {
        maxTokens: 8000,
        disableThinking: true,
        jsonMode: true,
      });
      return AIScriptChunkResultSchema.parse(parseLenientJson(raw));
    },
  );

  const first = parsedChunks[0];
  const episodes: EpisodeRawScript[] = [];
  let epCounter = 1;

  for (const chunkRes of parsedChunks) {
    for (const ep of chunkRes.episodes) {
      const epIndex = epCounter;
      epCounter += 1;
      const scenes: SceneRawContent[] = ep.scenes.map((sc, sIdx) => ({
        sceneHeader: sc.sceneHeader || `${epIndex}-${sIdx + 1} ${sc.timeOfDay || '日'} ${sc.location || '场景'}`,
        characters: sc.characters || [],
        content: sc.content,
        dialogues: [],
        actions: [],
        subtitles: [],
        timeOfDay: sc.timeOfDay || '日',
      }));
      episodes.push({
        episodeIndex: epIndex,
        title: ep.title || `第 ${epIndex} 集`,
        synopsis: ep.synopsis || '',
        rawContent: scenes.map(s => `${s.sceneHeader}\n${s.content}`).join('\n\n'),
        scenes,
        shotGenerationStatus: 'idle',
      });
    }
  }

  const background: ProjectBackground = {
    title: first.title || '未命名剧本',
    genre: first.genre || '',
    era: first.era || '',
    outline: first.outline || '',
    worldSetting: first.worldSetting || '',
    themes: first.themes || [],
    characterBios: '',
  };

  return {
    background,
    episodes,
    usedConcurrentChunks: chunks.length,
  };
}
