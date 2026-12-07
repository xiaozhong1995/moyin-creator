// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * 剧本 → 制作台 一键同步工具
 *
 * 将 script-store 的场景与分镜自动转换为 director-store.SplitScene，
 * 同时完成角色库 ID 映射、场景/视角库自动匹配与视觉风格继承，
 * 避免用户在导演台/S级/H3 之间重复手工点 `+` 搬运分镜。
 */

import type { ScriptData, ScriptScene, Shot } from '@/types/script';
import type { Character } from '@/stores/character-library-store';
import type { Scene } from '@/stores/scene-store';
import type { SoundEffectTag, SplitScene } from '@/stores/director-store';
import { SHOT_SIZE_MAP } from '@/lib/script/shot-utils';
import { getStyleById } from '@/lib/constants/visual-styles';
import { useDirectorStore } from '@/stores/director-store';
import { useScriptStore } from '@/stores/script-store';
import { useCharacterLibraryStore } from '@/stores/character-library-store';
import { useSceneStore } from '@/stores/scene-store';
import { useAppSettingsStore } from '@/stores/app-settings-store';
import { resolveCharacterVariationMap } from './variation-matcher';

export interface ScriptToDirectorInput {
  scriptData: ScriptData;
  shots: Shot[];
  libraryCharacters: Character[];
  libraryScenes: Scene[];
  activeEpisodeIndex?: number | null;
}

export interface ScriptSyncResult {
  addedCount: number;
  updatedCount?: number;
  matchedSceneCount: number;
  matchedCharacterShots: number;
  matchedVariationShots?: number;
  styleSynced: boolean;
}

export interface ScriptSyncDiff {
  newCount: number;
  updatedCount: number;
  totalChanges: number;
  changedFieldsSummary: string[];
}

function mapCharacterIds(
  scriptData: ScriptData,
  libraryCharacters: Character[],
  scriptCharIds: string[],
  characterNames?: string[]
): string[] {
  const libraryIds: string[] = [];
  const added = new Set<string>();

  for (const scriptCharId of scriptCharIds || []) {
    const scriptChar = scriptData.characters.find((c) => c.id === scriptCharId);
    if (!scriptChar) continue;

    if (scriptChar.characterLibraryId && !added.has(scriptChar.characterLibraryId)) {
      const linked = libraryCharacters.find((c) => c.id === scriptChar.characterLibraryId);
      if (linked) {
        libraryIds.push(linked.id);
        added.add(linked.id);
        continue;
      }
    }

    const byName = libraryCharacters.find((c) => c.name === scriptChar.name);
    if (byName && !added.has(byName.id)) {
      libraryIds.push(byName.id);
      added.add(byName.id);
    }
  }

  for (const charName of characterNames || []) {
    if (!charName) continue;
    let found = libraryCharacters.find((c) => c.name === charName);
    if (!found) {
      found = libraryCharacters.find(
        (c) => c.name.includes(charName) || charName.includes(c.name)
      );
    }
    if (found && !added.has(found.id)) {
      libraryIds.push(found.id);
      added.add(found.id);
    }
  }

  return libraryIds;
}

function matchSceneQuick(
  shot: Shot,
  scene: ScriptScene,
  libraryScenes: Scene[],
  shotIndexInScene: number
): { sceneLibraryId: string; viewpointId?: string; sceneReferenceImage?: string; matchedSceneName: string } | null {
  const sceneName = scene.name || '';
  const sceneLocation = scene.location || '';

  const parentScene = libraryScenes.find(
    (s) =>
      !s.parentSceneId &&
      !s.isViewpointVariant &&
      ((s.scriptSceneId && s.scriptSceneId === scene.id) ||
        (!!sceneName && (s.name.includes(sceneName) || sceneName.includes(s.name))) ||
        (!!sceneLocation && (s.name.includes(sceneLocation) || sceneLocation.includes(s.name))))
  );

  if (!parentScene) return null;

  const variants = libraryScenes
    .filter((s) => s.parentSceneId === parentScene.id)
    .sort((a, b) => a.createdAt - b.createdAt);

  if (variants.length === 0) {
    return {
      sceneLibraryId: parentScene.id,
      viewpointId: undefined,
      sceneReferenceImage: parentScene.referenceImage || parentScene.referenceImageBase64,
      matchedSceneName: parentScene.name,
    };
  }

  const byShotId = variants.find((v) => v.shotIds?.includes(shot.id));
  if (byShotId) {
    return {
      sceneLibraryId: byShotId.id,
      viewpointId: byShotId.viewpointId,
      sceneReferenceImage: byShotId.referenceImage || byShotId.referenceImageBase64,
      matchedSceneName: byShotId.viewpointName || byShotId.name,
    };
  }

  if (scene.viewpoints && scene.viewpoints.length > 0) {
    const vp = scene.viewpoints.find((v) => v.shotIds?.includes(shot.id));
    if (vp) {
      const byVpName = variants.find((v) => {
        const name = v.viewpointName || v.name || '';
        return name.includes(vp.name) || vp.name.includes(name);
      });
      if (byVpName) {
        return {
          sceneLibraryId: byVpName.id,
          viewpointId: byVpName.viewpointId,
          sceneReferenceImage: byVpName.referenceImage || byVpName.referenceImageBase64,
          matchedSceneName: byVpName.viewpointName || byVpName.name,
        };
      }
    }
  }

  const fallbackVariant = variants[shotIndexInScene % variants.length];
  return {
    sceneLibraryId: fallbackVariant.id,
    viewpointId: fallbackVariant.viewpointId,
    sceneReferenceImage: fallbackVariant.referenceImage || fallbackVariant.referenceImageBase64,
    matchedSceneName: fallbackVariant.viewpointName || fallbackVariant.name,
  };
}

/**
 * 纯函数：根据当前剧本与集作用域构建待导入的 SplitScene 列表
 */
export function buildSplitScenesFromScript(input: ScriptToDirectorInput) {
  const { scriptData, shots, libraryCharacters, libraryScenes, activeEpisodeIndex } = input;

  // 过滤当前集场景（如果指定了集）
  const targetScenes = (() => {
    if (activeEpisodeIndex == null || !scriptData.episodes?.length) {
      return scriptData.scenes;
    }
    const ep = scriptData.episodes.find((e) => e.index === activeEpisodeIndex);
    if (!ep?.sceneIds?.length) return scriptData.scenes;
    const idSet = new Set(ep.sceneIds);
    const filtered = scriptData.scenes.filter((s) => idSet.has(s.id));
    return filtered.length > 0 ? filtered : scriptData.scenes;
  })();

  const shotsByScene: Record<string, Shot[]> = {};
  for (const shot of shots) {
    if (!shotsByScene[shot.sceneRefId]) shotsByScene[shot.sceneRefId] = [];
    shotsByScene[shot.sceneRefId].push(shot);
  }

  let matchedSceneCount = 0;
  let matchedCharacterShots = 0;
  let matchedVariationShots = 0;

  // 建立 sceneId → episodeIndex 映射，供阶段/年龄变体自动按集数匹配
  const sceneEpisodeIndexMap = new Map<string, number>();
  for (const ep of scriptData.episodes || []) {
    for (const sid of ep.sceneIds || []) {
      sceneEpisodeIndexMap.set(sid, ep.index);
    }
  }

  const builtScenes: Parameters<ReturnType<typeof useDirectorStore.getState>['addScenesFromScript']>[0] = [];

  for (const scene of targetScenes) {
    const sceneShots = shotsByScene[scene.id] || [];
    if (sceneShots.length === 0) {
      const fallbackPromptZh =
        scene.visualPrompt?.trim() ||
        [scene.location, scene.atmosphere].filter(Boolean).join(' - ') ||
        scene.name ||
        '场景描述';
      const fallbackPromptEn = scene.visualPromptEn?.trim() || '';
      const parentScene = libraryScenes.find(
        (s) =>
          !s.parentSceneId &&
          !s.isViewpointVariant &&
          ((s.scriptSceneId && s.scriptSceneId === scene.id) ||
            (!!scene.name && (s.name.includes(scene.name) || scene.name.includes(s.name))) ||
            (!!scene.location && (s.name.includes(scene.location) || scene.location.includes(s.name))))
      );
      if (parentScene) matchedSceneCount++;

      builtScenes.push({
        sourceShotId: `scene:${scene.id}`,
        sceneName: scene.name || scene.location || '未命名场景',
        sceneLocation: scene.location || '',
        promptZh: fallbackPromptZh,
        promptEn: fallbackPromptEn,
        imagePrompt: fallbackPromptEn,
        imagePromptZh: fallbackPromptZh,
        videoPrompt: fallbackPromptEn,
        videoPromptZh: fallbackPromptZh,
        endFramePrompt: '',
        endFramePromptZh: '',
        needsEndFrame: false,
        characterIds: [],
        emotionTags: [],
        shotSize: null,
        duration: 5,
        ambientSound: scene.atmosphere || '',
        soundEffects: [] as SoundEffectTag[],
        soundEffectText: '',
        dialogue: '',
        actionSummary: scene.atmosphere || '',
        cameraMovement: '',
        specialTechnique: '',
        sceneLibraryId: parentScene?.id,
        viewpointId: undefined,
        sceneReferenceImage: parentScene?.referenceImage || parentScene?.referenceImageBase64,
      });
      continue;
    }

    sceneShots.forEach((shot, shotIndexInScene) => {
      let promptZh = shot.visualDescription || '';
      if (!promptZh) {
        const parts: string[] = [];
        if (scene.location) parts.push(scene.location);
        if (shot.actionSummary) parts.push(shot.actionSummary);
        promptZh = parts.join(' - ');
      }

      const characterLibraryIds = mapCharacterIds(
        scriptData,
        libraryCharacters,
        shot.characterIds || [],
        shot.characterNames
      );
      if (characterLibraryIds.length > 0) matchedCharacterShots++;

      const shotEpisodeIndex =
        sceneEpisodeIndexMap.get(scene.id) ??
        (shot.episodeId
          ? scriptData.episodes?.find((e) => e.id === shot.episodeId)?.index
          : undefined) ??
        activeEpisodeIndex ??
        null;

      const characterVariationMap = resolveCharacterVariationMap(
        characterLibraryIds,
        libraryCharacters,
        { shot, scene, episodeIndex: shotEpisodeIndex }
      );
      if (characterVariationMap && Object.keys(characterVariationMap).length > 0) {
        matchedVariationShots++;
      }

      const sceneMatch = matchSceneQuick(shot, scene, libraryScenes, shotIndexInScene);
      if (sceneMatch) matchedSceneCount++;

      builtScenes.push({
        sourceShotId: shot.id,
        sceneName: sceneMatch?.matchedSceneName || scene.name || '',
        sceneLocation: scene.location || '',
        promptZh,
        promptEn: shot.visualPrompt || shot.videoPrompt || '',
        imagePrompt: shot.imagePrompt || '',
        imagePromptZh: shot.imagePromptZh || '',
        videoPrompt: shot.videoPrompt || '',
        videoPromptZh: shot.videoPromptZh || '',
        endFramePrompt: shot.endFramePrompt || '',
        endFramePromptZh: shot.endFramePromptZh || '',
        needsEndFrame: shot.needsEndFrame || false,
        promptTimeline: shot.promptTimeline,
        characterIds: characterLibraryIds,
        characterVariationMap,
        emotionTags: (shot.emotionTags || []) as any,
        shotSize: shot.shotSize ? ((SHOT_SIZE_MAP[shot.shotSize] || null) as any) : null,
        duration: shot.duration || 5,
        ambientSound: shot.ambientSound || '',
        soundEffects: [] as SoundEffectTag[],
        soundEffectText: shot.soundEffect || '',
        dialogue: shot.dialogue || '',
        actionSummary: shot.actionSummary || '',
        cameraMovement: shot.cameraMovement || '',
        specialTechnique: shot.specialTechnique || '',
        sceneLibraryId: sceneMatch?.sceneLibraryId,
        viewpointId: sceneMatch?.viewpointId,
        sceneReferenceImage: sceneMatch?.sceneReferenceImage,
        narrativeFunction: (shot as any).narrativeFunction || '',
        shotPurpose: (shot as any).shotPurpose || '',
        visualFocus: (shot as any).visualFocus || '',
        cameraPosition: (shot as any).cameraPosition || '',
        characterBlocking: (shot as any).characterBlocking || '',
        rhythm: (shot as any).rhythm || '',
        visualDescription: (shot as any).visualDescription || '',
        lightingStyle: shot.lightingStyle,
        lightingDirection: shot.lightingDirection,
        colorTemperature: shot.colorTemperature,
        lightingNotes: shot.lightingNotes,
        depthOfField: shot.depthOfField,
        focusTarget: shot.focusTarget,
        focusTransition: shot.focusTransition,
        cameraRig: shot.cameraRig,
        movementSpeed: shot.movementSpeed,
        atmosphericEffects: shot.atmosphericEffects,
        effectIntensity: shot.effectIntensity,
        playbackSpeed: shot.playbackSpeed,
        cameraAngle: shot.cameraAngle,
        focalLength: shot.focalLength,
        photographyTechnique: shot.photographyTechnique,
      });
    });
  }

  return {
    scenes: builtScenes,
    matchedSceneCount,
    matchedCharacterShots,
    matchedVariationShots,
  };
}

/**
 * 一键将当前项目（或当前集）的剧本分镜同步到 director-store
 */
export function syncScriptToDirectorStore(
  projectId: string,
  activeEpisodeIndex?: number | null
): ScriptSyncResult {
  const scriptProject = useScriptStore.getState().projects[projectId];
  if (!scriptProject?.scriptData) {
    return { addedCount: 0, matchedSceneCount: 0, matchedCharacterShots: 0, styleSynced: false };
  }

  const { resourceSharing } = useAppSettingsStore.getState();
  const allCharacters = useCharacterLibraryStore.getState().characters;
  const allScenes = useSceneStore.getState().scenes;

  const libraryCharacters = resourceSharing.shareCharacters
    ? allCharacters
    : allCharacters.filter((c) => c.projectId === projectId);
  const libraryScenes = resourceSharing.shareScenes
    ? allScenes
    : allScenes.filter((s) => s.projectId === projectId);

  const built = buildSplitScenesFromScript({
    scriptData: scriptProject.scriptData,
    shots: scriptProject.shots || [],
    libraryCharacters,
    libraryScenes,
    activeEpisodeIndex,
  });

  if (built.scenes.length === 0) {
    return { addedCount: 0, matchedSceneCount: 0, matchedCharacterShots: 0, styleSynced: false };
  }

  const directorStore = useDirectorStore.getState();
  directorStore.setActiveProjectId(projectId);
  directorStore.ensureProject(projectId);
  directorStore.addScenesFromScript(built.scenes);

  let styleSynced = false;
  const directorProject = useDirectorStore.getState().projects[projectId];
  if (!directorProject?.storyboardConfig?.visualStyleId && scriptProject.styleId) {
    const style = getStyleById(scriptProject.styleId);
    if (style) {
      useDirectorStore.getState().setStoryboardConfig({
        visualStyleId: style.id,
        styleTokens: [style.prompt],
      });
      styleSynced = true;
    }
  }

  return {
    addedCount: built.scenes.length,
    matchedSceneCount: built.matchedSceneCount,
    matchedCharacterShots: built.matchedCharacterShots,
    matchedVariationShots: built.matchedVariationShots,
    styleSynced,
  };
}

type BuiltSceneItem = ReturnType<typeof buildSplitScenesFromScript>['scenes'][number];

function sameStringArray(a?: string[], b?: string[]): boolean {
  const arrA = a || [];
  const arrB = b || [];
  if (arrA.length !== arrB.length) return false;
  return arrA.every((v, i) => v === arrB[i]);
}

function getSceneChangedFields(existing: SplitScene, incoming: BuiltSceneItem): string[] {
  const changed: string[] = [];
  const norm = (v?: string | null) => (v || '').trim();

  if (norm(existing.dialogue) !== norm(incoming.dialogue)) changed.push('台词');
  if (norm(existing.actionSummary) !== norm(incoming.actionSummary)) changed.push('动作');
  if (norm(incoming.imagePrompt) && norm(existing.imagePrompt) !== norm(incoming.imagePrompt)) changed.push('首帧提示词');
  if (norm(incoming.imagePromptZh) && norm(existing.imagePromptZh) !== norm(incoming.imagePromptZh)) changed.push('首帧中文');
  if (norm(incoming.videoPrompt) && norm(existing.videoPrompt) !== norm(incoming.videoPrompt)) changed.push('视频提示词');
  if (norm(incoming.videoPromptZh) && norm(existing.videoPromptZh) !== norm(incoming.videoPromptZh)) changed.push('视频中文');
  if (norm(incoming.endFramePrompt) && norm(existing.endFramePrompt) !== norm(incoming.endFramePrompt)) changed.push('尾帧提示词');
  if ((incoming.characterIds?.length || 0) > 0 && !sameStringArray(existing.characterIds, incoming.characterIds)) {
    changed.push('角色关联');
  }
  if (
    incoming.characterVariationMap &&
    Object.keys(incoming.characterVariationMap).length > 0 &&
    (!existing.characterVariationMap || Object.keys(existing.characterVariationMap).length === 0)
  ) {
    changed.push('角色造型');
  }
  if (incoming.sceneLibraryId && existing.sceneLibraryId !== incoming.sceneLibraryId) {
    changed.push('场景参考');
  }
  return changed;
}

function findMatchingExistingIndex(
  existingScenes: SplitScene[],
  incoming: BuiltSceneItem,
  incomingIndex: number,
  usedExistingIndices: Set<number>
): number {
  if (incoming.sourceShotId) {
    const exactIdx = existingScenes.findIndex(
      (s, idx) => !usedExistingIndices.has(idx) && s.sourceShotId === incoming.sourceShotId
    );
    if (exactIdx !== -1) return exactIdx;
  }

  if (
    incomingIndex < existingScenes.length &&
    !usedExistingIndices.has(incomingIndex) &&
    !existingScenes[incomingIndex].sourceShotId
  ) {
    return incomingIndex;
  }

  return -1;
}

/**
 * 纯函数：检测上游剧本与制作台 splitScenes 之间的新增与变更差异
 */
export function computeScriptSyncDiff(
  input: ScriptToDirectorInput,
  existingScenes: SplitScene[]
): ScriptSyncDiff {
  if (existingScenes.length === 0) {
    const built = buildSplitScenesFromScript(input);
    return {
      newCount: built.scenes.length,
      updatedCount: 0,
      totalChanges: built.scenes.length,
      changedFieldsSummary: built.scenes.length > 0 ? ['新增分镜'] : [],
    };
  }

  const built = buildSplitScenesFromScript(input);
  const usedIndices = new Set<number>();
  let newCount = 0;
  let updatedCount = 0;
  const fieldSet = new Set<string>();

  built.scenes.forEach((incoming, idx) => {
    const matchIdx = findMatchingExistingIndex(existingScenes, incoming, idx, usedIndices);
    if (matchIdx === -1) {
      newCount++;
      fieldSet.add('新增分镜');
      return;
    }
    usedIndices.add(matchIdx);
    const changedFields = getSceneChangedFields(existingScenes[matchIdx], incoming);
    if (changedFields.length > 0) {
      updatedCount++;
      changedFields.forEach((f) => fieldSet.add(f));
    }
  });

  return {
    newCount,
    updatedCount,
    totalChanges: newCount + updatedCount,
    changedFieldsSummary: Array.from(fieldSet),
  };
}

/**
 * 无损增量同步：保留制作台已生成的图片、尾帧与视频，仅更新上游变更的文本/提示词/角色场景关联并追加新增分镜
 */
export function applyIncrementalScriptSync(
  projectId: string,
  activeEpisodeIndex?: number | null
): ScriptSyncResult {
  const directorStore = useDirectorStore.getState();
  directorStore.setActiveProjectId(projectId);
  directorStore.ensureProject(projectId);
  const existingScenes = useDirectorStore.getState().projects[projectId]?.splitScenes || [];

  if (existingScenes.length === 0) {
    return syncScriptToDirectorStore(projectId, activeEpisodeIndex);
  }

  const scriptProject = useScriptStore.getState().projects[projectId];
  if (!scriptProject?.scriptData) {
    return { addedCount: 0, updatedCount: 0, matchedSceneCount: 0, matchedCharacterShots: 0, styleSynced: false };
  }

  const { resourceSharing } = useAppSettingsStore.getState();
  const allCharacters = useCharacterLibraryStore.getState().characters;
  const allScenes = useSceneStore.getState().scenes;

  const libraryCharacters = resourceSharing.shareCharacters
    ? allCharacters
    : allCharacters.filter((c) => c.projectId === projectId);
  const libraryScenes = resourceSharing.shareScenes
    ? allScenes
    : allScenes.filter((s) => s.projectId === projectId);

  const built = buildSplitScenesFromScript({
    scriptData: scriptProject.scriptData,
    shots: scriptProject.shots || [],
    libraryCharacters,
    libraryScenes,
    activeEpisodeIndex,
  });

  const nextScenes: SplitScene[] = existingScenes.map((s) => ({ ...s }));
  const usedIndices = new Set<number>();
  const toAppend: BuiltSceneItem[] = [];
  let updatedCount = 0;

  built.scenes.forEach((incoming, idx) => {
    const matchIdx = findMatchingExistingIndex(nextScenes, incoming, idx, usedIndices);
    if (matchIdx === -1) {
      toAppend.push(incoming);
      return;
    }
    usedIndices.add(matchIdx);
    const target = nextScenes[matchIdx];
    const changed = getSceneChangedFields(target, incoming);
    if (changed.length > 0 || !target.sourceShotId) {
      nextScenes[matchIdx] = {
        ...target,
        sourceShotId: incoming.sourceShotId || target.sourceShotId,
        sceneName: incoming.sceneName || target.sceneName,
        sceneLocation: incoming.sceneLocation || target.sceneLocation,
        dialogue: incoming.dialogue ?? target.dialogue,
        actionSummary: incoming.actionSummary ?? target.actionSummary,
        cameraMovement: incoming.cameraMovement || target.cameraMovement,
        imagePrompt: incoming.imagePrompt || target.imagePrompt,
        imagePromptZh: incoming.imagePromptZh || target.imagePromptZh,
        videoPrompt: incoming.videoPrompt || target.videoPrompt,
        videoPromptZh: incoming.videoPromptZh || target.videoPromptZh,
        endFramePrompt: incoming.endFramePrompt || target.endFramePrompt,
        endFramePromptZh: incoming.endFramePromptZh || target.endFramePromptZh,
        needsEndFrame: incoming.needsEndFrame ?? target.needsEndFrame,
        characterIds: incoming.characterIds?.length ? incoming.characterIds : target.characterIds,
        characterVariationMap:
          target.characterVariationMap && Object.keys(target.characterVariationMap).length > 0
            ? target.characterVariationMap
            : incoming.characterVariationMap,
        sceneLibraryId: incoming.sceneLibraryId || target.sceneLibraryId,
        viewpointId: incoming.viewpointId ?? target.viewpointId,
        sceneReferenceImage: incoming.sceneReferenceImage || target.sceneReferenceImage,
      };
      if (changed.length > 0) updatedCount++;
    }
  });

  if (updatedCount > 0) {
    useDirectorStore.getState().setSplitScenes(nextScenes);
  }
  if (toAppend.length > 0) {
    useDirectorStore.getState().addScenesFromScript(toAppend);
  }

  return {
    addedCount: toAppend.length,
    updatedCount,
    matchedSceneCount: built.matchedSceneCount,
    matchedCharacterShots: built.matchedCharacterShots,
    matchedVariationShots: built.matchedVariationShots,
    styleSynced: false,
  };
}
