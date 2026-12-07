// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * H3 首尾帧 AI 生成（复用导演台同款生图链路）
 *
 * 背景：此前 H3 板块没有自己的首尾帧生成能力，分镜首/尾帧图必须先在导演台生成
 * 再导入 H3，工作流割裂。这里把「镜头上下文 → 生图提示词 → 提交/轮询 → 落盘」
 * 做成可复用模块，与导演台共用：
 *   - getSceneImageFeatureConfig（场景生成 → 角色生成回退链）
 *   - submitGridImageRequest（多厂商格式路由 / 多 key 轮换 / 参考图 / 内部轮询）
 *
 * 提示词与参考图策略对齐导演台：
 *   - 首帧：优先首帧画面描述，兜底用 sourcePrompt 描述「开场定格」
 *   - 尾帧：优先尾帧画面描述，兜底用 sourcePrompt 描述「动作结束那一刻的定格」
 *   - 角色身份锁（Exact scene cast + Character identity lock）+ 角色参考图（变体优先）
 *   - 场景背景参考图（场景库关联：子视角 > 视角变体 > 基础场景）
 *   - 尾帧生成时把首帧作为一致性参考，保证起止画面连续（跨镜连续性的图像级保证）
 *   - 可选风格锚（导演台 storyboard visualStyleId → getStylePrompt 产物）
 *
 * 纯函数（buildH3CharacterContexts / buildH3KeyframePrompt / resolveSceneReferenceImage）
 * 不读 store、不起 React hook，便于单测；store 侧适配留在调用方（use-h3-generation）。
 */

import { getSceneImageFeatureConfig } from '@/lib/ai/feature-router';
import { submitGridImageRequest } from '@/lib/ai/image-generator';
import { readImageAsBase64 } from '@/lib/image-storage';
import { persistSceneImage } from '@/lib/utils/image-persist';

/** 与导演台一致的参考图数量上限 */
const MAX_REFERENCE_IMAGES = 14;

// ==================== 类型 ====================

export interface H3KeyframeCharacter {
  id: string;
  name: string;
  appearance?: string;
  visualTraits?: string;
  description?: string;
  thumbnailUrl?: string;
  views?: Array<{ imageBase64?: string; imageUrl?: string }>;
  variations?: Array<{
    id: string;
    name: string;
    visualPrompt?: string;
    visualPromptZh?: string;
    referenceImage?: string;
    clothingReferenceImages?: string[];
  }>;
}

export interface H3KeyframeScene {
  id: string;
  name: string;
  parentSceneId?: string;
  viewpointId?: string;
  referenceImage?: string;
  referenceImageBase64?: string;
}

export interface H3KeyframeProp {
  id: string;
  name: string;
  imageUrl?: string;
  prompt?: string;
}

export interface H3CharacterContext {
  name: string;
  identityNotes: string[];
  referenceImages: string[];
}

// ==================== 纯函数 ====================

function normalizeIdentityText(value: string | null | undefined, maxLength = 96): string {
  const text = (value || '').trim().replace(/\s+/g, ' ');
  if (!text) return '';
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

/** 角色身份上下文：身份锚点注释 + 参考图（变体优先），供生图提示词与参考图入参使用 */
export function buildH3CharacterContexts(
  characters: H3KeyframeCharacter[],
  characterIds?: string[],
  variationMap?: Record<string, string>,
  maxRefs = MAX_REFERENCE_IMAGES,
): H3CharacterContext[] {
  if (!characterIds?.length) return [];
  const byId = new Map(characters.map((c) => [c.id, c]));
  const contexts: H3CharacterContext[] = [];

  for (const characterId of characterIds) {
    const character = byId.get(characterId);
    if (!character) continue;
    const variationId = variationMap?.[characterId];
    const variation = variationId
      ? character.variations?.find((v) => v.id === variationId)
      : undefined;

    const notes: string[] = [];
    const push = (value?: string | null, maxLength = 96) => {
      const normalized = normalizeIdentityText(value, maxLength);
      if (!normalized || notes.includes(normalized)) return;
      notes.push(normalized);
    };
    push(character.appearance);
    push(character.visualTraits);
    push(character.description);
    if (variation) {
      push(variation.visualPromptZh || variation.visualPrompt || variation.name, 84);
    }

    const refs: string[] = [];
    const seen = new Set<string>();
    const pushRef = (value?: string | null) => {
      if (!value || seen.has(value)) return;
      seen.add(value);
      refs.push(value);
    };
    pushRef(variation?.referenceImage);
    pushRef(character.thumbnailUrl);
    for (const view of character.views || []) pushRef(view.imageBase64 || view.imageUrl);
    for (const image of variation?.clothingReferenceImages || []) pushRef(image);

    contexts.push({
      name: character.name || 'Unnamed character',
      identityNotes: notes.slice(0, 4),
      referenceImages: refs.slice(0, maxRefs),
    });
  }
  return contexts;
}

/** 场景背景参考图解析：子视角(subViewId) > 视角变体(viewpointId) > 基础场景(sceneLibraryId) */
export function resolveSceneReferenceImage(
  scenes: H3KeyframeScene[],
  ids: { sceneLibraryId?: string; viewpointId?: string; subViewId?: string },
): string | undefined {
  if (!ids.sceneLibraryId) return undefined;
  const imageOf = (scene?: H3KeyframeScene) =>
    scene ? (scene.referenceImageBase64 || scene.referenceImage) : undefined;
  if (ids.subViewId) {
    const subImage = imageOf(scenes.find((s) => s.id === ids.subViewId));
    if (subImage) return subImage;
  }
  if (ids.viewpointId) {
    const variantImage = imageOf(
      scenes.find((s) => s.parentSceneId === ids.sceneLibraryId && s.viewpointId === ids.viewpointId),
    );
    if (variantImage) return variantImage;
  }
  return imageOf(scenes.find((s) => s.id === ids.sceneLibraryId));
}

/** 组装首尾帧生图提示词（纯函数，可单测） */
export function buildH3KeyframePrompt(input: {
  target: 'first' | 'last';
  sourcePrompt?: string;
  firstFrameDescription?: string | null;
  lastFrameDescription?: string | null;
  stylePrompt?: string;
  characterContexts: H3CharacterContext[];
  propContexts?: Array<{ name: string; prompt?: string }>;
}): string {
  const targetLabel = input.target === 'first' ? '首帧' : '尾帧';
  const base =
    input.target === 'first'
      ? input.firstFrameDescription?.trim()
        || (input.sourcePrompt?.trim() ? `The opening freeze-frame of this shot: ${input.sourcePrompt.trim()}` : '')
      : input.lastFrameDescription?.trim()
        || (input.sourcePrompt?.trim()
          ? `The ending freeze-frame at the moment the action in this shot completes: ${input.sourcePrompt.trim()}`
          : '');
  if (!base) {
    throw new Error(`缺少${targetLabel}画面描述，请先填写画面描述或原始分镜提示词`);
  }

  let prompt = base.trim();
  if (input.stylePrompt?.trim()) {
    prompt = `${prompt}. Style: ${input.stylePrompt.trim()}`;
  }

  const contexts = input.characterContexts;
  if (contexts.length > 0) {
    const names = contexts.map((c) => c.name).join(', ');
    const castLine =
      contexts.length === 1
        ? `Exact scene cast: ${names} only. Do not add any other person.`
        : `Exact scene cast: ${names}. Keep the face-name-body mapping exact for each named character and do not swap who performs or receives the action.`;
    const identityLines = ['Character identity lock:'];
    contexts.forEach((c) => {
      const summary = c.identityNotes.length > 0
        ? c.identityNotes.join('; ')
        : 'use the canonical earliest reference as the exact face/body identity anchor';
      identityLines.push(`- ${c.name}: ${summary}.`);
    });
    if (contexts.length > 1) {
      identityLines.push('Do not swap face identity, body identity, speaking ownership, or action ownership between named characters.');
    } else {
      identityLines.push('The named character must remain the exact same person in every output.');
    }
    prompt = `${prompt}\n\n${castLine}\n${identityLines.join('\n')}`;
  }

  if (input.propContexts?.length) {
    const propLines = input.propContexts.map((prop) =>
      `- ${prop.name}: ${normalizeIdentityText(prop.prompt, 120) || 'match the selected prop reference image exactly; preserve its shape, color, material, and distinctive details'}`,
    );
    prompt = `${prompt}\n\nExact prop references (include only when present in the shot description):\n${propLines.join('\n')}`;
  }

  if (/photorealistic 3d render|unreal engine 5/i.test(input.stylePrompt || '')) {
    prompt += '\n\nVisual style lock: photorealistic cinematic 3D render, physically based materials, realistic human proportions and detailed natural textures. Preserve the requested 3D realistic rendering style exactly. Do not convert the image to 2D animation, anime, illustration, painting, or comic style, even if a reference image has a different rendering style.';
  }

  return prompt;
}

// ==================== 参考图入参化 ====================

/** 参考图统一入参化：公网/内联直用，local-image:// 转 base64 */
async function processReferenceImagesForApi(referenceImages: string[]): Promise<string[]> {
  const processed: string[] = [];
  for (const url of referenceImages) {
    if (!url) continue;
    if (
      url.startsWith('http://')
      || url.startsWith('https://')
      || (url.startsWith('data:image/') && url.includes(';base64,'))
    ) {
      processed.push(url);
    } else if (url.startsWith('local-image://')) {
      try {
        const base64 = await readImageAsBase64(url);
        if (base64 && base64.startsWith('data:image/') && base64.includes(';base64,')) {
          processed.push(base64);
        }
      } catch (error) {
        console.warn('[H3] Failed to read local image for keyframe:', url, error);
      }
    }
  }
  return processed;
}

// ==================== 主流程 ====================

export interface GenerateH3KeyframeResult {
  /** local-image:// 持久化路径（未落盘时回退原始 URL） */
  localPath: string;
  /** 图床公网 URL（可选） */
  httpUrl: string | null;
  /** 生成原始 URL（远程或内联） */
  rawUrl: string;
}

export interface GenerateH3KeyframeInput {
  target: 'first' | 'last';
  shot: {
    name?: string;
    sourcePrompt?: string;
    firstFrameDescription?: string | null;
    lastFrameDescription?: string | null;
    characterIds?: string[];
    characterVariationMap?: Record<string, string>;
    propIds?: string[];
    keyframeReferenceImages?: Array<{ dataUrl: string; httpUrl?: string | null; fileName?: string; description?: string; role?: string }>;
    sceneLibraryId?: string;
    viewpointId?: string;
    subViewId?: string;
    endFrameSceneLibraryId?: string;
    endFrameViewpointId?: string;
    endFrameSubViewId?: string;
    /** 形如 '768p竖' / '1080p横'，用于推导画幅 */
    resolution: string;
    aspectRatio?: '16:9' | '9:16';
    stylePrompt?: string;
    /** 尾帧生成时作为一致性参考的首帧（data URL / local-image:// / http） */
    firstFrameUrl?: string | null;
    firstFrameHttpUrl?: string | null;
  };
  characters: H3KeyframeCharacter[];
  scenes: H3KeyframeScene[];
  props?: H3KeyframeProp[];
  /** 风格锚文本（导演台 visualStyleId → getStylePrompt 产物） */
  stylePrompt?: string;
  /** 导演台 storyboard 全局角色兜底参考图（本镜无角色关联时使用） */
  fallbackCharacterRefs?: string[];
  /** 镜头序号（用于落盘文件名） */
  shotOrdinal: number;
  /** 外部中止信号 */
  signal?: AbortSignal;
}

/**
 * 生成 H3 首帧/尾帧图片并落盘。
 * 失败抛错（含可读中文信息），由调用方更新镜头状态与 toast。
 */
export async function generateH3Keyframe(input: GenerateH3KeyframeInput): Promise<GenerateH3KeyframeResult> {
  const { target, shot } = input;

  const featureConfig = getSceneImageFeatureConfig();
  if (!featureConfig) {
    throw new Error('请先在设置中为「场景生成」绑定图片模型（未绑定时会回落到「角色生成」）');
  }
  const keyManager = featureConfig.keyManager;
  const apiKey = keyManager?.getCurrentKey?.() || featureConfig.apiKey;
  if (!apiKey) throw new Error('图片生成服务未配置 API Key');
  const model = featureConfig.models?.[0] || featureConfig.model;
  if (!model) throw new Error('图片生成服务未配置模型');
  const baseUrl = featureConfig.baseUrl?.replace(/\/+$/, '');
  if (!baseUrl) throw new Error('图片生成服务未配置 Base URL');

  // 1. 角色身份上下文 + 参考图（角色优先占用配额；无角色关联时回退导演台全局角色图）
  const characterContexts = buildH3CharacterContexts(
    input.characters,
    shot.characterIds,
    shot.characterVariationMap,
  );
  const characterRefs: string[] = [];
  for (const context of characterContexts) characterRefs.push(...context.referenceImages);
  const fallbackRefs = characterRefs.length === 0 ? (input.fallbackCharacterRefs || []) : [];

  // 2. 场景背景参考图（尾帧优先用尾帧场景关联）
  const sceneRef = resolveSceneReferenceImage(input.scenes, target === 'last'
    ? {
        sceneLibraryId: shot.endFrameSceneLibraryId || shot.sceneLibraryId,
        viewpointId: shot.endFrameViewpointId || shot.viewpointId,
        subViewId: shot.endFrameSubViewId || shot.subViewId,
      }
    : {
        sceneLibraryId: shot.sceneLibraryId,
        viewpointId: shot.viewpointId,
        subViewId: shot.subViewId,
      });

  // 3. 尾帧生成时带首帧作为一致性参考（保证起止画面连续）
  const firstFrameRef = target === 'last' ? (shot.firstFrameUrl || shot.firstFrameHttpUrl || undefined) : undefined;

  const propsById = new Map((input.props || []).map((prop) => [prop.id, prop]));
  const manualKeyframeRefs = (shot.keyframeReferenceImages || []).map((ref) => ({
    image: ref.dataUrl || ref.httpUrl || '',
    label: ref.fileName || '手动选择参考图',
    role: ref.role || 'visual reference',
    description: ref.description || '',
  }));
  const propById = new Map((input.props || []).map((prop) => [prop.id, prop]));
  const propReferences = (shot.propIds || []).flatMap((id) => {
    const prop = propById.get(id);
    return prop?.imageUrl ? [{ image: prop.imageUrl, label: prop.name, role: 'prop', description: prop.prompt || '' }] : [];
  });
  const sceneName = input.scenes.find((scene) => scene.id === (target === 'last'
    ? shot.endFrameSubViewId || shot.endFrameViewpointId || shot.endFrameSceneLibraryId || shot.sceneLibraryId
    : shot.subViewId || shot.viewpointId || shot.sceneLibraryId))?.name || '关联场景';
  const referenceEntries = [
    ...characterContexts.flatMap((context) => context.referenceImages.map((image, index) => ({ image, label: `${context.name}角色参考${index ? ` ${index + 1}` : ''}`, role: 'character identity', description: context.identityNotes.join('; ') }))),
    ...fallbackRefs.map((image, index) => ({ image, label: `全局角色参考 ${index + 1}`, role: 'character identity', description: '' })),
    ...(sceneRef ? [{ image: sceneRef, label: sceneName, role: 'scene/background', description: '' }] : []),
    ...manualKeyframeRefs,
    ...propReferences,
    ...(firstFrameRef ? [{ image: firstFrameRef, label: '本镜首帧', role: 'composition and continuity', description: 'preserve the same character identity, scene, lighting and visual style while reaching the requested ending state' }] : []),
  ].filter((entry) => Boolean(entry.image)).slice(0, MAX_REFERENCE_IMAGES);
  const referenceImages = referenceEntries.map((entry) => entry.image);

  // 4. 提示词（明确请求体图片顺序及每张参考的语义角色）
  const referenceGuide = referenceEntries.length
    ? `\n\nReference image guide (images are attached in this exact order):\n${referenceEntries.map((entry, index) => `${index + 1}. ${entry.role} — ${entry.label}${entry.description ? `: ${entry.description}` : ''}`).join('\n')}\nUse each image only for its stated purpose. Character references define identity, scene references define the environment, prop references define object appearance, and frame references define composition/state. Do not copy unrelated elements from a reference.`
    : '';
  const propContexts = (shot.propIds || [])
    .map((id) => propsById.get(id))
    .filter((prop): prop is H3KeyframeProp => Boolean(prop))
    .map(({ name, prompt: propPrompt }) => ({ name, prompt: propPrompt }));
  const prompt = buildH3KeyframePrompt({
    target,
    sourcePrompt: shot.sourcePrompt,
    firstFrameDescription: shot.firstFrameDescription,
    lastFrameDescription: shot.lastFrameDescription,
    stylePrompt: shot.stylePrompt || input.stylePrompt,
    characterContexts,
    propContexts,
  }) + referenceGuide;

  // 5. 提交（内部已处理多厂商格式路由、多 key 轮换、异步任务轮询）
  const apiRefs = await processReferenceImagesForApi(referenceImages);
  const aspectRatio = shot.aspectRatio || (/横|landscape/i.test(shot.resolution) ? '16:9' : '9:16');
  console.log(`[H3] Generate ${target} keyframe`, {
    shot: shot.name,
    model,
    prompt: prompt.substring(0, 120),
    refCount: apiRefs.length,
    aspectRatio,
    references: referenceEntries.map((entry, index) => ({ index: index + 1, role: entry.role, label: entry.label })),
    styleLocked: /photorealistic 3d render|unreal engine 5/i.test(shot.stylePrompt || input.stylePrompt || ''),
  });
  const result = await submitGridImageRequest({
    model,
    prompt,
    apiKey,
    baseUrl,
    aspectRatio,
    resolution: '2K',
    referenceImages: apiRefs.length > 0 ? apiRefs : undefined,
    keyManager,
    signal: input.signal,
  });
  if (!result.imageUrl) {
    throw new Error('生图接口未返回图片地址');
  }

  // 6. 落盘（local-image:// + 可选图床），供状态展示与 H3 API 入参使用
  const frameType = target === 'first' ? 'first' : 'end';
  const persistResult = await persistSceneImage(result.imageUrl, input.shotOrdinal, frameType, 'shots');
  return {
    localPath: persistResult.localPath || result.imageUrl,
    httpUrl: persistResult.httpUrl,
    rawUrl: result.imageUrl,
  };
}
