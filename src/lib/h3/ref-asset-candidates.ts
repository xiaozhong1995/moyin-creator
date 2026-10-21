// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * H3 全能参考（Ref2VA）素材候选组装
 *
 * 背景：全能参考模式（minimax_h3_image_audio_to_video_v2）需要 1-9 张参考图 +
 * 0-3 段参考音频/视频，并把每张图写进 <subject_N>/<Picture N> 与 retention_analysis。
 * 此前导入 H3 的镜头 refImages 恒为空数组 —— 素材只能靠用户逐张从素材库手挑，
 * 于是实战中所有镜头都退化成"有首尾帧就走首尾帧模式"，全能参考这条线事实空转。
 *
 * 这里把「分镜已有的关联 → 该带哪些参考图」做成**纯函数**：输入是角色库/场景库/分镜
 * 关联 id，输出是可直接落进 H3Shot.refImages 的候选素材。不读 store、不起 React hook，
 * 便于单测；store 侧的适配留在调用方（shot-edit-drawer / import-dialog）。
 *
 * 图片字段优先级与 library-picker 保持一致（同一份素材在不同入口必须得到同一张图）：
 *   角色：显式指定变体 > 基础形象（views[0] > thumbnailUrl）
 *   场景：referenceImageBase64 > referenceImage
 *   帧：  首帧 imageDataUrl > imageHttpUrl；尾帧 endFrameImageUrl > endFrameHttpUrl
 *
 * 跨镜连续性：调用方可传入上一镜尾帧（prevShotLastFrame），它会以最高优先级排在
 * 候选最前面（成为 ref_image_0，权重最大），角色为 prev-frame —— 让 Ref2VA 知道
 * 本镜开场必须接续上一镜停下的状态，而不是各自为政。
 */

import { H3_LIMITS, type H3RefRole } from '@/stores/h3-store';

export type H3RefSource = 'character' | 'scene' | 'frame';

export interface H3RefCandidate {
  /** 稳定 key：同一素材在重复补齐时用于去重 */
  key: string;
  dataUrl: string;
  /** 公网 http(s) 地址；本地素材为 null（生成时就地转 base64 内联） */
  httpUrl: string | null;
  fileName: string;
  /** 素材内容与作用描述，直接进入提示词改写的参考图清单 */
  description: string;
  role: H3RefRole;
  source: H3RefSource;
}

export interface CharacterLike {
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
  }>;
}

export interface SceneLike {
  id: string;
  name: string;
  location?: string;
  time?: string;
  atmosphere?: string;
  referenceImage?: string;
  referenceImageBase64?: string;
}

export interface FrameLike {
  dataUrl?: string | null;
  httpUrl?: string | null;
}

function truncate(value: string | undefined, limit: number): string {
  const text = (value || '').trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

export function isPublicHttpUrl(value?: string | null): boolean {
  return /^https?:\/\//i.test((value || '').trim());
}

/** 角色基础形象图：views[0]（正面/三分之四视图优先由生成流程保证）→ 缩略图 */
export function resolveCharacterBaseImage(character: CharacterLike): string | undefined {
  return character.views?.[0]?.imageBase64
    || character.views?.[0]?.imageUrl
    || character.thumbnailUrl
    || undefined;
}

export function resolveSceneImage(scene: SceneLike): string | undefined {
  return scene.referenceImageBase64 || scene.referenceImage || undefined;
}

/** 角色的身份锚点描述：外观分项 > 英文视觉特征 > 生成描述 */
function characterAppearance(character: CharacterLike): string {
  return truncate(character.appearance || character.visualTraits || character.description, 100);
}

/**
 * 组装全能参考素材候选（按优先级排序）：
 *   ① 每个出场角色的身份图（指定变体 > 基础形象）—— 身份一致性最重要，优先占用配额
 *   ② 分镜引用的场景视角图
 *   ③ 首帧 / 尾帧（作为 keyframe 参考复现构图）
 * 超出上限的候选会被裁掉并计入 skipped，由调用方提示用户。
 */
export function buildAutoRefCandidates(input: {
  characterIds?: string[];
  /** charId → variationId（服装/阶段变体） */
  variationMap?: Record<string, string>;
  characters: CharacterLike[];
  sceneIds?: string[];
  scenes: SceneLike[];
  firstFrame?: FrameLike | null;
  firstFrameDescription?: string | null;
  lastFrame?: FrameLike | null;
  lastFrameDescription?: string | null;
  /** 上一镜尾帧（承接锚点）：以最高优先级排在候选最前，角色标记为 prev-frame */
  prevShotLastFrame?: FrameLike | null;
  /** 上一镜尾帧画面描述（endFramePromptZh），写入候选描述 */
  prevShotLastFrameDescription?: string | null;
  /** 上一镜名称（用于候选描述标注来源） */
  prevShotName?: string | null;
  /** 是否把首尾帧也作为参考帧带上（默认带） */
  includeFrames?: boolean;
  maxImages?: number;
}): { candidates: H3RefCandidate[]; skipped: number } {
  const maxImages = input.maxImages ?? H3_LIMITS.maxRefImages;
  const candidates: H3RefCandidate[] = [];

  // ⓪ 上一镜尾帧：承接锚点，权重最大（ref_image_0）；受 includeFrames 开关约束
  if (input.includeFrames !== false && input.prevShotLastFrame) {
    const prevDataUrl = (input.prevShotLastFrame.dataUrl || input.prevShotLastFrame.httpUrl || '').trim();
    if (prevDataUrl) {
      const prevDesc = input.prevShotLastFrameDescription?.trim();
      candidates.push({
        key: 'frame:prev',
        dataUrl: prevDataUrl,
        httpUrl: isPublicHttpUrl(input.prevShotLastFrame.httpUrl) ? (input.prevShotLastFrame.httpUrl || null) : null,
        fileName: `上一镜尾帧${input.prevShotName ? `·${input.prevShotName}` : ''}`,
        description: `${input.prevShotName ? `「${input.prevShotName}」` : '上一镜'}尾帧（承接锚点：本镜开场必须与该帧状态一致，接续动作而非重演）${prevDesc ? `：${truncate(prevDesc, 100)}` : ''}`,
        role: 'prev-frame',
        source: 'frame',
      });
    }
  }

  // ① 角色身份图
  const characterById = new Map(input.characters.map(character => [character.id, character]));
  for (const characterId of input.characterIds || []) {
    const character = characterById.get(characterId);
    if (!character) continue;
    const variationId = input.variationMap?.[characterId];
    const variation = variationId
      ? character.variations?.find(item => item.id === variationId)
      : undefined;
    const dataUrl = variation?.referenceImage || resolveCharacterBaseImage(character);
    if (!dataUrl) continue;
    const baseAppearance = characterAppearance(character);
    const label = variation ? `${character.name}（${variation.name}）` : `${character.name}（基础形象）`;
    candidates.push({
      key: `char:${character.id}:${variation?.id || 'base'}`,
      dataUrl,
      // 变体图与基础图都可能是本地文件；只有公网地址才写 httpUrl
      httpUrl: isPublicHttpUrl(character.views?.[0]?.imageUrl) ? character.views![0]!.imageUrl! : null,
      fileName: variation ? `${character.name}-${variation.name}` : `${character.name}-基础形象`,
      description: variation
        ? `${label}：${truncate(variation.visualPromptZh || variation.visualPrompt || baseAppearance, 100) || '角色变体形象'}`
        : `${label}：${baseAppearance || '角色基础形象'}`,
      role: 'character',
      source: 'character',
    });
  }

  // ② 场景视角图（按分镜引用顺序，天然去重）
  const sceneById = new Map(input.scenes.map(scene => [scene.id, scene]));
  const usedSceneIds = new Set<string>();
  for (const sceneId of input.sceneIds || []) {
    if (!sceneId || usedSceneIds.has(sceneId)) continue;
    usedSceneIds.add(sceneId);
    const scene = sceneById.get(sceneId);
    const dataUrl = scene ? resolveSceneImage(scene) : undefined;
    if (!scene || !dataUrl) continue;
    candidates.push({
      key: `scene:${scene.id}`,
      dataUrl,
      httpUrl: isPublicHttpUrl(scene.referenceImage) ? scene.referenceImage! : null,
      fileName: scene.name,
      description: `${scene.name}（${scene.time || '时间未定'}·${scene.atmosphere || '氛围未定'}）：${truncate(scene.location, 80)}`,
      role: 'scene',
      source: 'scene',
    });
  }

  // ③ 首尾帧：作为关键帧参考，让 Ref2VA 也能复现起止构图
  if (input.includeFrames !== false) {
    const frames: Array<{ key: string; frame: FrameLike; description: string; label: string }> = [
      { key: 'frame:first', frame: input.firstFrame || {}, description: input.firstFrameDescription || '', label: '首帧' },
      { key: 'frame:last', frame: input.lastFrame || {}, description: input.lastFrameDescription || '', label: '尾帧' },
    ];
    for (const item of frames) {
      const dataUrl = (item.frame.dataUrl || item.frame.httpUrl || '').trim();
      if (!dataUrl) continue;
      candidates.push({
        key: item.key,
        dataUrl,
        httpUrl: isPublicHttpUrl(item.frame.httpUrl) ? item.frame.httpUrl! : null,
        fileName: item.label,
        description: `${item.label}关键帧（按此图复现构图与状态）：${truncate(item.description, 100)}`,
        role: 'frame',
        source: 'frame',
      });
    }
  }

  // 去重（同一张图可能既被角色库又被帧引用）+ 截断到上限
  const seen = new Set<string>();
  const deduped = candidates.filter(candidate => {
    const identity = candidate.dataUrl.trim();
    if (!identity || seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });

  return {
    candidates: deduped.slice(0, maxImages),
    skipped: Math.max(0, deduped.length - maxImages),
  };
}
