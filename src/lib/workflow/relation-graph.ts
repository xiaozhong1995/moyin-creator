// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * 资产-分镜关系画布（Relation Graph）纯数据构建与拖拽绑定计算层
 *
 * 直接基于现有真实 Store（character-library / scene / props / director / h3）派生，
 * 不维护第二套状态，确保与导演台、S级、H3 工作台 100% 实时一致。
 */

import type { Character } from '@/stores/character-library-store';
import type { Scene } from '@/stores/scene-store';
import type { PropItem } from '@/stores/props-library-store';
import type { SplitScene } from '@/stores/director-store';
import type { H3Shot } from '@/stores/h3-store';

export type RelationSourceMode = 'director' | 'h3';
export type CanvasAssetKind = 'character' | 'character-variation' | 'scene' | 'scene-viewpoint' | 'prop';

export interface CanvasAssetNode {
  /** 唯一节点键，如 char:id | charvar:charId:varId | scene:id | scenevp:sceneId:vpId | prop:id */
  key: string;
  kind: CanvasAssetKind;
  label: string;
  subLabel?: string;
  imageUrl: string | null;
  characterId?: string;
  variationId?: string;
  sceneLibraryId?: string;
  viewpointId?: string;
  propId?: string;
  /** 被多少个镜头引用 */
  usageCount: number;
  /** 关联的子节点（角色的衣橱造型 / 场景的多视角） */
  children?: CanvasAssetNode[];
}

export interface CanvasShotBoundTag {
  assetKey: string;
  kind: CanvasAssetKind;
  label: string;
  imageUrl: string | null;
  characterId?: string;
  variationId?: string;
  sceneLibraryId?: string;
  viewpointId?: string;
  propId?: string;
}

export interface CanvasShotNode {
  /** 唯一键，如 director:0 或 h3:h3_xxx */
  key: string;
  source: RelationSourceMode;
  rawId: string | number;
  index: number;
  name: string;
  sceneGroup: string;
  promptPreview: string;
  duration: number;
  thumbnailUrl: string | null;
  tailThumbnailUrl: string | null;
  videoUrl: string | null;
  hasVideo: boolean;
  isGenerating: boolean;
  boundTags: CanvasShotBoundTag[];
}

export interface CanvasEdge {
  id: string;
  assetKey: string;
  /** 当连线指向子节点（造型/视角）时，也记录父节点键以便折叠时连线回落 */
  parentAssetKey?: string;
  shotKey: string;
  kind: 'character' | 'scene' | 'prop';
}

export interface RelationGraphData {
  characterAssets: CanvasAssetNode[];
  sceneAssets: CanvasAssetNode[];
  propAssets: CanvasAssetNode[];
  shots: CanvasShotNode[];
  edges: CanvasEdge[];
  totalBoundEdges: number;
  unlinkedShotCount: number;
}

export interface DropAssetPayload {
  kind: CanvasAssetKind;
  characterId?: string;
  variationId?: string;
  sceneLibraryId?: string;
  viewpointId?: string;
  propId?: string;
  label: string;
}

function getCharBaseImg(c: Character): string | null {
  return c.thumbnailUrl || c.views?.[0]?.imageBase64 || c.views?.[0]?.imageUrl || c.referenceImages?.[0] || null;
}

function getSceneImg(s?: Scene | null): string | null {
  if (!s) return null;
  return s.referenceImage || s.referenceImageBase64 || s.contactSheetImage || null;
}

export function buildRelationGraph(params: {
  sourceMode: RelationSourceMode;
  characters: Character[];
  scenes: Scene[];
  props: PropItem[];
  directorScenes: SplitScene[];
  h3Shots: H3Shot[];
}): RelationGraphData {
  const { sourceMode, characters, scenes, props, directorScenes, h3Shots } = params;

  const baseScenes = scenes.filter((s) => !s.parentSceneId && !s.isViewpointVariant);
  const viewpointsByParent = new Map<string, Scene[]>();
  const sceneById = new Map<string, Scene>();
  for (const s of scenes) {
    sceneById.set(s.id, s);
    if (s.parentSceneId) {
      const list = viewpointsByParent.get(s.parentSceneId) || [];
      list.push(s);
      viewpointsByParent.set(s.parentSceneId, list);
    }
  }

  const charById = new Map(characters.map((c) => [c.id, c]));
  const propById = new Map(props.map((p) => [p.id, p]));
  const usageMap = new Map<string, number>();
  const bumpUsage = (key: string) => usageMap.set(key, (usageMap.get(key) || 0) + 1);

  const edges: CanvasEdge[] = [];
  const shots: CanvasShotNode[] = [];

  const processBindings = (
    shotKey: string,
    characterIds: string[],
    variationMap: Record<string, string> | undefined,
    sceneLibraryId: string | undefined,
    viewpointId: string | undefined,
    propIds: string[]
  ): CanvasShotBoundTag[] => {
    const tags: CanvasShotBoundTag[] = [];

    // 1. Characters & Variations
    for (const cid of characterIds || []) {
      const char = charById.get(cid);
      if (!char) continue;
      const varId = variationMap?.[cid];
      const variation = varId ? char.variations?.find((v) => v.id === varId) : undefined;
      const parentKey = `char:${char.id}`;

      if (variation) {
        const assetKey = `charvar:${char.id}:${variation.id}`;
        bumpUsage(assetKey);
        bumpUsage(parentKey);
        edges.push({
          id: `${assetKey}->${shotKey}`,
          assetKey,
          parentAssetKey: parentKey,
          shotKey,
          kind: 'character',
        });
        tags.push({
          assetKey,
          kind: 'character-variation',
          label: `${char.name} · ${variation.name}`,
          imageUrl: variation.referenceImage || getCharBaseImg(char),
          characterId: char.id,
          variationId: variation.id,
        });
      } else {
        bumpUsage(parentKey);
        edges.push({
          id: `${parentKey}->${shotKey}`,
          assetKey: parentKey,
          shotKey,
          kind: 'character',
        });
        tags.push({
          assetKey: parentKey,
          kind: 'character',
          label: char.name,
          imageUrl: getCharBaseImg(char),
          characterId: char.id,
        });
      }
    }

    // 2. Scene & Viewpoint
    if (sceneLibraryId) {
      const directScene = sceneById.get(sceneLibraryId);
      // 导演台有时直接把子视角 ID 存在 sceneLibraryId 上，需兼容回溯父场景
      const parentScene =
        directScene?.parentSceneId ? sceneById.get(directScene.parentSceneId) || directScene : directScene;

      if (parentScene) {
        const parentKey = `scene:${parentScene.id}`;
        const vps = viewpointsByParent.get(parentScene.id) || [];
        const matchedVp =
          (directScene?.parentSceneId ? directScene : undefined) ||
          (viewpointId
            ? vps.find((v) => v.viewpointId === viewpointId || v.id === viewpointId)
            : undefined);

        if (matchedVp) {
          const vpKeyId = matchedVp.viewpointId || matchedVp.id;
          const assetKey = `scenevp:${parentScene.id}:${vpKeyId}`;
          bumpUsage(assetKey);
          bumpUsage(parentKey);
          edges.push({
            id: `${assetKey}->${shotKey}`,
            assetKey,
            parentAssetKey: parentKey,
            shotKey,
            kind: 'scene',
          });
          tags.push({
            assetKey,
            kind: 'scene-viewpoint',
            label: `${parentScene.name} · ${matchedVp.viewpointName || matchedVp.name}`,
            imageUrl: getSceneImg(matchedVp) || getSceneImg(parentScene),
            sceneLibraryId: parentScene.id,
            viewpointId: vpKeyId,
          });
        } else {
          bumpUsage(parentKey);
          edges.push({
            id: `${parentKey}->${shotKey}`,
            assetKey: parentKey,
            shotKey,
            kind: 'scene',
          });
          tags.push({
            assetKey: parentKey,
            kind: 'scene',
            label: parentScene.name,
            imageUrl: getSceneImg(parentScene),
            sceneLibraryId: parentScene.id,
          });
        }
      }
    }

    // 3. Props
    for (const pid of propIds || []) {
      const prop = propById.get(pid);
      if (!prop) continue;
      const assetKey = `prop:${prop.id}`;
      bumpUsage(assetKey);
      edges.push({
        id: `${assetKey}->${shotKey}`,
        assetKey,
        shotKey,
        kind: 'prop',
      });
      tags.push({
        assetKey,
        kind: 'prop',
        label: prop.name,
        imageUrl: prop.imageUrl || null,
        propId: prop.id,
      });
    }

    return tags;
  };

  if (sourceMode === 'director') {
    directorScenes.forEach((scene, idx) => {
      const shotKey = `director:${scene.id}`;
      const boundTags = processBindings(
        shotKey,
        scene.characterIds || [],
        scene.characterVariationMap,
        scene.sceneLibraryId,
        scene.viewpointId,
        []
      );
      shots.push({
        key: shotKey,
        source: 'director',
        rawId: scene.id,
        index: idx,
        name: scene.sceneName || `分镜 ${idx + 1}`,
        sceneGroup: scene.sceneLocation || scene.sceneName || '未分组场景',
        promptPreview: scene.actionSummary || scene.imagePromptZh || scene.videoPromptZh || scene.imagePrompt || '',
        duration: scene.duration || 5,
        thumbnailUrl: scene.imageDataUrl || scene.imageHttpUrl || null,
        tailThumbnailUrl: scene.endFrameImageUrl || scene.endFrameHttpUrl || null,
        videoUrl: scene.videoUrl || null,
        hasVideo: scene.videoStatus === 'completed' && Boolean(scene.videoUrl),
        isGenerating: scene.videoStatus === 'generating' || scene.imageStatus === 'generating',
        boundTags,
      });
    });
  } else {
    h3Shots.forEach((shot, idx) => {
      const shotKey = `h3:${shot.id}`;
      const boundTags = processBindings(
        shotKey,
        shot.characterIds || [],
        shot.characterVariationMap,
        shot.sceneLibraryId,
        shot.viewpointId,
        shot.propIds || []
      );
      shots.push({
        key: shotKey,
        source: 'h3',
        rawId: shot.id,
        index: idx,
        name: shot.name || `H3 镜头 ${idx + 1}`,
        sceneGroup: shot.sceneLocation || shot.sceneName || 'H3 镜头序列',
        promptPreview: shot.sourcePrompt || shot.h3Prompt || '',
        duration: shot.duration || 5,
        thumbnailUrl: shot.firstFrameUrl || shot.firstFrameHttpUrl || shot.refImages[0]?.dataUrl || null,
        tailThumbnailUrl: shot.mode === 'frames' ? (shot.lastFrameUrl || shot.lastFrameHttpUrl || null) : null,
        videoUrl: shot.videoUrl || null,
        hasVideo: shot.videoStatus === 'completed' && Boolean(shot.videoUrl),
        isGenerating: shot.videoStatus === 'generating' || shot.promptStatus === 'generating',
        boundTags,
      });
    });
  }

  // Build Asset Nodes
  const characterAssets: CanvasAssetNode[] = characters.map((c) => {
    const key = `char:${c.id}`;
    const children: CanvasAssetNode[] = (c.variations || []).map((v) => {
      const vKey = `charvar:${c.id}:${v.id}`;
      return {
        key: vKey,
        kind: 'character-variation',
        label: v.name,
        subLabel: v.isStageVariation && v.episodeRange ? `第${v.episodeRange[0]}-${v.episodeRange[1]}集` : '衣橱造型',
        imageUrl: v.referenceImage || getCharBaseImg(c),
        characterId: c.id,
        variationId: v.id,
        usageCount: usageMap.get(vKey) || 0,
      };
    });
    return {
      key,
      kind: 'character',
      label: c.name,
      subLabel: c.role || (children.length > 0 ? `${children.length} 套造型` : '基础形象'),
      imageUrl: getCharBaseImg(c),
      characterId: c.id,
      usageCount: usageMap.get(key) || 0,
      children,
    };
  });

  const sceneAssets: CanvasAssetNode[] = baseScenes.map((s) => {
    const key = `scene:${s.id}`;
    const vps = (viewpointsByParent.get(s.id) || []).sort((a, b) => a.createdAt - b.createdAt);
    const children: CanvasAssetNode[] = vps.map((vp) => {
      const vpKeyId = vp.viewpointId || vp.id;
      const vKey = `scenevp:${s.id}:${vpKeyId}`;
      return {
        key: vKey,
        kind: 'scene-viewpoint',
        label: vp.viewpointName || vp.name,
        subLabel: '视角',
        imageUrl: getSceneImg(vp) || getSceneImg(s),
        sceneLibraryId: s.id,
        viewpointId: vpKeyId,
        usageCount: usageMap.get(vKey) || 0,
      };
    });
    return {
      key,
      kind: 'scene',
      label: s.name,
      subLabel: children.length > 0 ? `${children.length} 个视角` : s.location || '主场景',
      imageUrl: getSceneImg(s),
      sceneLibraryId: s.id,
      usageCount: usageMap.get(key) || 0,
      children,
    };
  });

  const propAssets: CanvasAssetNode[] = props
    .filter((p) => Boolean(p.imageUrl))
    .map((p) => {
      const key = `prop:${p.id}`;
      return {
        key,
        kind: 'prop',
        label: p.name,
        subLabel: '道具',
        imageUrl: p.imageUrl || null,
        propId: p.id,
        usageCount: usageMap.get(key) || 0,
      };
    });

  const unlinkedShotCount = shots.filter((s) => s.boundTags.length === 0).length;

  return {
    characterAssets,
    sceneAssets,
    propAssets,
    shots,
    edges,
    totalBoundEdges: edges.length,
    unlinkedShotCount,
  };
}

/**
 * 纯函数：计算将某个资产拖拽到镜头上后的更新补丁
 */
export function computeDropBindingPatch(
  current: {
    characterIds?: string[];
    characterVariationMap?: Record<string, string>;
    sceneLibraryId?: string;
    viewpointId?: string;
    propIds?: string[];
  },
  payload: DropAssetPayload
): {
  characterIds?: string[];
  characterVariationMap?: Record<string, string>;
  sceneLibraryId?: string;
  viewpointId?: string;
  propIds?: string[];
} {
  if (payload.kind === 'character' && payload.characterId) {
    const existing = current.characterIds || [];
    const nextIds = existing.includes(payload.characterId) ? existing : [...existing, payload.characterId];
    const nextMap = { ...(current.characterVariationMap || {}) };
    delete nextMap[payload.characterId]; // 拖基础形象时切回基础
    return {
      characterIds: nextIds,
      characterVariationMap: Object.keys(nextMap).length > 0 ? nextMap : undefined,
    };
  }

  if (payload.kind === 'character-variation' && payload.characterId && payload.variationId) {
    const existing = current.characterIds || [];
    const nextIds = existing.includes(payload.characterId) ? existing : [...existing, payload.characterId];
    const nextMap = { ...(current.characterVariationMap || {}), [payload.characterId]: payload.variationId };
    return {
      characterIds: nextIds,
      characterVariationMap: nextMap,
    };
  }

  if (payload.kind === 'scene' && payload.sceneLibraryId) {
    return {
      sceneLibraryId: payload.sceneLibraryId,
      viewpointId: undefined,
    };
  }

  if (payload.kind === 'scene-viewpoint' && payload.sceneLibraryId && payload.viewpointId) {
    return {
      sceneLibraryId: payload.sceneLibraryId,
      viewpointId: payload.viewpointId,
    };
  }

  if (payload.kind === 'prop' && payload.propId) {
    const existing = current.propIds || [];
    const nextProps = existing.includes(payload.propId) ? existing : [...existing, payload.propId];
    return { propIds: nextProps };
  }

  return {};
}
