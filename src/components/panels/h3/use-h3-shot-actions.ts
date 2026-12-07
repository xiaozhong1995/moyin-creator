// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * useH3ShotActions — 单个 H3 镜头的素材/关联/续拍操作复用 Hook
 * 供中央舞台（ShotStage）与右侧检视器（ShotInspector）共享，保证零重复、强一致。
 */

import { useMemo, useCallback } from 'react';
import { toast } from 'sonner';
import {
  useH3Store,
  useH3Shots,
  getModeAdjustedFields,
  getPreviousShot,
  H3_LIMITS,
  type H3Mode,
  type H3RefAsset,
  type H3Shot,
} from '@/stores/h3-store';
import { useActiveDirectorProject, useDirectorStore } from '@/stores/director-store';
import { useCharacterLibraryStore } from '@/stores/character-library-store';
import { useSceneStore } from '@/stores/scene-store';
import { usePropsLibraryStore } from '@/stores/props-library-store';
import { useAppSettingsStore } from '@/stores/app-settings-store';
import { useProjectStore } from '@/stores/project-store';
import { buildAutoRefCandidates } from '@/lib/h3/ref-asset-candidates';
import { extractVideoLastFrame, isStalePrevFrame, resolvePrevTailFrame } from '@/lib/h3/video-frame-extract';
import { buildH3CharacterContexts, buildH3KeyframePrompt } from '@/lib/h3/frame-generation';
import { getStylePrompt } from '@/lib/constants/visual-styles';
import type { H3PickerContext, PickedLibraryImage } from './library-picker';

export type H3PickerTarget = 'first' | 'last' | 'refImages' | 'keyframeRefs';

const MAX_AV_FILE_SIZE = 25 * 1024 * 1024;

function makeRefId(): string {
  return `ref_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function makeRefAsset(file: File, kind: 'image' | 'audio' | 'video', dataUrl: string): H3RefAsset {
  return {
    id: makeRefId(),
    kind,
    dataUrl,
    httpUrl: null,
    fileName: file.name,
    mimeType: file.type,
  };
}

export function useH3ShotActions(shot: H3Shot | null) {
  const shots = useH3Shots();
  const updateShot = useH3Store((s) => s.updateShot);
  const directorProject = useActiveDirectorProject();
  const activeDirectorProjectId = useDirectorStore((s) => s.activeProjectId);
  const storedDirectorProject = useDirectorStore((s) =>
    activeDirectorProjectId ? s.projects[activeDirectorProjectId] : undefined
  );
  const config = useH3Store((s) => {
    const pid = s.activeProjectId;
    return pid ? s.projects[pid]?.config : undefined;
  });

  const { characters } = useCharacterLibraryStore();
  const { scenes } = useSceneStore();
  const { items: props } = usePropsLibraryStore();
  const { resourceSharing } = useAppSettingsStore();
  const { activeProjectId } = useProjectStore();

  const prevShot = useMemo(() => (shot ? getPreviousShot(shots, shot.id) : null), [shots, shot]);

  const projectCharacters = useMemo(
    () => (resourceSharing.shareCharacters ? characters : characters.filter((c) => c.projectId === activeProjectId)),
    [characters, resourceSharing, activeProjectId]
  );

  const projectScenes = useMemo(
    () => (resourceSharing.shareScenes ? scenes : scenes.filter((s) => s.projectId === activeProjectId)),
    [scenes, resourceSharing, activeProjectId]
  );

  const baseScenes = useMemo(() => projectScenes.filter((s) => !s.parentSceneId), [projectScenes]);

  const viewpointOptions = useMemo(
    () => projectScenes.filter((s) => s.parentSceneId === shot?.sceneLibraryId && s.viewpointId),
    [projectScenes, shot?.sceneLibraryId]
  );

  const pickerContext = useMemo<H3PickerContext | undefined>(() => {
    if (!shot || shot.source !== 'director' || shot.sourceSceneId == null) return undefined;
    const source = directorProject?.splitScenes.find((s) => s.id === shot.sourceSceneId);
    if (!source) return undefined;
    const sceneIds = [
      source.sceneLibraryId,
      source.viewpointId,
      source.subViewId,
      source.endFrameSceneLibraryId,
      source.endFrameViewpointId,
      source.endFrameSubViewId,
    ].filter((x): x is string => Boolean(x));
    return {
      sceneIds,
      characterIds: source.characterIds || [],
      variationMap: source.characterVariationMap,
    };
  }, [shot, directorProject?.splitScenes]);

  const framePromptPreview = useMemo<{ first: string | null; last: string | null }>(() => {
    if (!shot || shot.mode !== 'frames') return { first: null, last: null };
    const storyboardConfig = directorProject?.storyboardConfig || storedDirectorProject?.storyboardConfig;
    const stylePrompt =
      shot.stylePrompt ||
      (storyboardConfig?.visualStyleId
        ? getStylePrompt(storyboardConfig.visualStyleId)
        : storyboardConfig?.styleTokens?.join(', '));
    const characterContexts = buildH3CharacterContexts(
      projectCharacters,
      shot.characterIds,
      shot.characterVariationMap
    );
    const propContexts = props
      .filter((prop) => shot.propIds?.includes(prop.id))
      .map(({ name, prompt }) => ({ name, prompt }));
    const manualRefContexts = (shot.keyframeReferenceImages || []).map((ref) => ({
      name: ref.fileName || '参考图片',
      prompt: ref.description,
    }));
    const build = (target: 'first' | 'last'): string | null => {
      try {
        return buildH3KeyframePrompt({
          target,
          sourcePrompt: shot.sourcePrompt || undefined,
          firstFrameDescription: shot.firstFrameDescription,
          lastFrameDescription: shot.lastFrameDescription,
          stylePrompt,
          characterContexts,
          propContexts: [...propContexts, ...manualRefContexts],
        });
      } catch {
        return null;
      }
    };
    return { first: build('first'), last: build('last') };
  }, [shot, projectCharacters, props, directorProject?.storyboardConfig, storedDirectorProject?.storyboardConfig]);

  const patch = useCallback(
    (updates: Partial<H3Shot>) => {
      if (!shot) return;
      updateShot(shot.id, updates);
    },
    [shot, updateShot]
  );

  const handleModeChange = useCallback(
    (mode: H3Mode) => {
      if (!shot) return;
      patch(getModeAdjustedFields(shot, mode));
    },
    [shot, patch]
  );

  const toggleCharacter = useCallback(
    (characterId: string) => {
      if (!shot) return;
      const current = shot.characterIds || [];
      const next = current.includes(characterId)
        ? current.filter((id) => id !== characterId)
        : [...current, characterId];
      const variationMap = { ...(shot.characterVariationMap || {}) };
      if (!next.includes(characterId)) delete variationMap[characterId];
      patch({ characterIds: next, characterVariationMap: next.length > 0 ? variationMap : undefined });
    },
    [shot, patch]
  );

  const setCharacterVariation = useCallback(
    (characterId: string, variationId: string) => {
      if (!shot) return;
      const variationMap = { ...(shot.characterVariationMap || {}) };
      if (!variationId || variationId === 'base') delete variationMap[characterId];
      else variationMap[characterId] = variationId;
      patch({ characterVariationMap: variationMap });
    },
    [shot, patch]
  );

  const setScene = useCallback(
    (sceneId: string) => {
      if (!sceneId || sceneId === 'none') {
        patch({ sceneLibraryId: undefined, viewpointId: undefined, subViewId: undefined });
      } else {
        patch({ sceneLibraryId: sceneId, viewpointId: undefined, subViewId: undefined });
      }
    },
    [patch]
  );

  const setViewpoint = useCallback(
    (viewpointId: string) => {
      patch({ viewpointId: !viewpointId || viewpointId === 'none' ? undefined : viewpointId });
    },
    [patch]
  );

  const pickFrameFile = useCallback(
    async (file: File | undefined, target: 'first' | 'last') => {
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        toast.error('请选择图片文件（JPG/PNG/WebP）');
        return;
      }
      const dataUrl = await readFileAsDataUrl(file);
      if (target === 'first') {
        patch({ firstFrameUrl: dataUrl, firstFrameHttpUrl: null });
      } else {
        patch({ lastFrameUrl: dataUrl, lastFrameHttpUrl: null });
      }
    },
    [patch]
  );

  const pickRefImages = useCallback(
    async (files: FileList | null) => {
      if (!shot || !files || files.length === 0) return;
      const remaining = H3_LIMITS.maxRefImages - shot.refImages.length;
      if (remaining <= 0) {
        toast.error(`参考图最多 ${H3_LIMITS.maxRefImages} 张`);
        return;
      }
      const accepted: H3RefAsset[] = [];
      for (const file of Array.from(files).slice(0, remaining)) {
        if (!file.type.startsWith('image/')) continue;
        accepted.push(makeRefAsset(file, 'image', await readFileAsDataUrl(file)));
      }
      if (accepted.length === 0) {
        toast.error('请选择图片文件（JPG/PNG/WebP）');
        return;
      }
      patch({ refImages: [...shot.refImages, ...accepted] });
    },
    [shot, patch]
  );

  const pickRefAudios = useCallback(
    async (files: FileList | null) => {
      if (!shot || !files || files.length === 0) return;
      const remaining = H3_LIMITS.maxRefAudios - shot.refAudios.length;
      if (remaining <= 0) {
        toast.error(`参考音频/视频最多 ${H3_LIMITS.maxRefAudios} 个`);
        return;
      }
      const accepted: H3RefAsset[] = [];
      for (const file of Array.from(files).slice(0, remaining)) {
        const ok = /^(audio\/(mpeg|mp3|wav|x-wav|wave|flac|x-flac)|video\/mp4)$/.test(file.type);
        if (!ok) {
          toast.error(`「${file.name}」格式不支持（支持 MP3/WAV/MP4/FLAC）`);
          continue;
        }
        if (file.size > MAX_AV_FILE_SIZE) {
          toast.error(`「${file.name}」超过 25MB 上限`);
          continue;
        }
        const kind: 'audio' | 'video' = file.type.startsWith('video/') ? 'video' : 'audio';
        accepted.push(makeRefAsset(file, kind, await readFileAsDataUrl(file)));
      }
      if (accepted.length === 0) return;
      patch({ refAudios: [...shot.refAudios, ...accepted] });
    },
    [shot, patch]
  );

  const handleAutoFillRefImages = useCallback(async () => {
    if (!shot) return;
    const remaining = H3_LIMITS.maxRefImages - shot.refImages.length;
    if (remaining <= 0) {
      toast.error(`参考图已达上限（${H3_LIMITS.maxRefImages} 张）`);
      return;
    }

    let characterIds: string[] = shot.characterIds || [];
    let variationMap: Record<string, string> | undefined = shot.characterVariationMap;
    let sceneIds: string[] = [shot.sceneLibraryId, shot.viewpointId, shot.subViewId].filter(
      (id): id is string => Boolean(id)
    );
    let firstFrame: { dataUrl?: string | null; httpUrl?: string | null } | null = shot.firstFrameUrl
      ? { dataUrl: shot.firstFrameUrl, httpUrl: shot.firstFrameHttpUrl }
      : null;
    let firstFrameDescription: string | null = shot.firstFrameDescription || null;
    let lastFrame: { dataUrl?: string | null; httpUrl?: string | null } | null = shot.lastFrameUrl
      ? { dataUrl: shot.lastFrameUrl, httpUrl: shot.lastFrameHttpUrl }
      : null;
    let lastFrameDescription: string | null = shot.lastFrameDescription || null;

    if (shot.source === 'director' && shot.sourceSceneId != null) {
      const source = directorProject?.splitScenes.find((s) => s.id === shot.sourceSceneId);
      if (source) {
        if (characterIds.length === 0) {
          characterIds = source.characterIds || [];
          variationMap = source.characterVariationMap;
        }
        if (sceneIds.length === 0) {
          sceneIds = [source.sceneLibraryId, source.viewpointId, source.subViewId].filter(
            (id): id is string => Boolean(id)
          );
        }
        if (!firstFrame) {
          firstFrame = { dataUrl: source.imageDataUrl, httpUrl: source.imageHttpUrl };
          firstFrameDescription = source.imagePromptZh || source.imagePrompt;
        }
        if (!lastFrame) {
          lastFrame = { dataUrl: source.endFrameImageUrl, httpUrl: source.endFrameHttpUrl };
          lastFrameDescription = source.endFramePromptZh || source.endFramePrompt;
        }
      }
    }

    const includePrevFrame = config?.continuity?.includePrevFrame !== false;
    let prevFrame: { dataUrl?: string | null; httpUrl?: string | null } | null = null;
    if (includePrevFrame && prevShot) {
      if (prevShot.videoUrl?.trim()) {
        const extracted = await extractVideoLastFrame(prevShot.videoUrl);
        if (extracted) {
          prevFrame = { dataUrl: extracted, httpUrl: null };
        }
      }
      if (!prevFrame) {
        const tailUrl = prevShot.lastFrameUrl || prevShot.lastFrameHttpUrl || '';
        if (tailUrl.trim()) {
          const firstUrl = (prevShot.firstFrameUrl || prevShot.firstFrameHttpUrl || '').trim();
          if (firstUrl && isStalePrevFrame(prevShot.lastFrameUrl, prevShot.lastFrameHttpUrl, firstUrl)) {
            toast.warning(
              `「${shot.name}」上一镜「${prevShot.name}」的尾帧与首帧是同一张图，已跳过该承接锚`
            );
          } else {
            prevFrame = { dataUrl: prevShot.lastFrameUrl || undefined, httpUrl: prevShot.lastFrameHttpUrl || null };
          }
        }
      }
    }

    const { candidates, skipped } = buildAutoRefCandidates({
      characterIds,
      variationMap,
      characters: projectCharacters,
      sceneIds,
      scenes: projectScenes,
      firstFrame,
      firstFrameDescription,
      lastFrame,
      lastFrameDescription,
      prevShotLastFrame: prevFrame,
      prevShotLastFrameDescription: prevShot?.lastFrameDescription || null,
      prevShotName: prevShot?.name || null,
      maxImages: remaining,
    });

    const existing = new Set(shot.refImages.map((asset) => asset.dataUrl.trim()));
    const added: H3RefAsset[] = candidates
      .filter((candidate) => !existing.has(candidate.dataUrl.trim()))
      .map((candidate) => ({
        id: makeRefId(),
        kind: 'image' as const,
        dataUrl: candidate.dataUrl,
        httpUrl: candidate.httpUrl,
        fileName: candidate.fileName,
        description: candidate.description,
        role: candidate.role,
      }));

    if (added.length === 0) {
      toast.info(
        candidates.length > 0
          ? '这些参考图已经在列表里了'
          : '没有可自动关联的素材，请先补角色/场景库或手动上传'
      );
      return;
    }
    patch({ refImages: [...shot.refImages, ...added] });
    toast.success(
      skipped > 0
        ? `已补齐 ${added.length} 张参考图（另有 ${skipped} 张超上限已跳过）`
        : `已按关联补齐 ${added.length} 张参考图`
    );
  }, [shot, directorProject?.splitScenes, config?.continuity?.includePrevFrame, prevShot, projectCharacters, projectScenes, patch]);

  const usePrevTailAsFirstFrame = useCallback(async () => {
    if (!shot || !prevShot) return;
    const resolved = await resolvePrevTailFrame(prevShot);
    if (!resolved) {
      toast.error(`无法从上一镜「${prevShot.name}」获取尾帧`);
      return;
    }
    if (resolved.stale) {
      toast.warning(`上一镜「${prevShot.name}」尾帧与首帧同图，请先生成或上传真实尾帧`);
      return;
    }
    if (resolved.extractedFromVideo) {
      updateShot(prevShot.id, { lastFrameUrl: resolved.dataUrl, lastFrameHttpUrl: null });
    }
    patch({
      firstFrameUrl: resolved.dataUrl,
      firstFrameHttpUrl: resolved.httpUrl,
      firstFrameDescription: shot.firstFrameDescription?.trim()
        ? shot.firstFrameDescription
        : prevShot.lastFrameDescription || null,
    });
    toast.success(`已用「${prevShot.name}」尾帧作本镜首帧${resolved.extractedFromVideo ? '（视频提取）' : ''}`);
  }, [shot, prevShot, updateShot, patch]);

  const addPrevFrameAsRef = useCallback(async () => {
    if (!shot || !prevShot) return;
    if (shot.refImages.length >= H3_LIMITS.maxRefImages) {
      toast.error(`参考图最多 ${H3_LIMITS.maxRefImages} 张`);
      return;
    }
    const resolved = await resolvePrevTailFrame(prevShot);
    if (!resolved) {
      toast.error(`无法从上一镜「${prevShot.name}」获取尾帧`);
      return;
    }
    if (resolved.stale) {
      toast.warning(`上一镜「${prevShot.name}」尾帧与首帧同图，已中止`);
      return;
    }
    if (resolved.extractedFromVideo) {
      updateShot(prevShot.id, { lastFrameUrl: resolved.dataUrl, lastFrameHttpUrl: null });
    }
    if (!resolved.dataUrl) return;
    if (shot.refImages.some((a) => a.dataUrl === resolved.dataUrl || a.httpUrl === resolved.dataUrl)) {
      toast.info('上一镜尾帧已在参考图中');
      return;
    }
    patch({
      refImages: [
        ...shot.refImages,
        {
          id: makeRefId(),
          kind: 'image' as const,
          dataUrl: resolved.dataUrl,
          httpUrl: resolved.httpUrl,
          fileName: `${prevShot.name} 尾帧`,
          description: `上一镜「${prevShot.name}」尾帧（承接锚点：本镜开场须与该帧状态一致，接续动作而非重演）`,
          role: 'prev-frame' as const,
        },
      ],
    });
    toast.success(`已加入上一镜「${prevShot.name}」尾帧作续拍参考`);
  }, [shot, prevShot, updateShot, patch]);

  const addPrevVideoAsRef = useCallback(() => {
    if (!shot || !prevShot?.videoUrl) return;
    if (shot.refAudios.length >= H3_LIMITS.maxRefAudios) {
      toast.error(`参考音频/视频最多 ${H3_LIMITS.maxRefAudios} 个`);
      return;
    }
    if (shot.refAudios.some((a) => a.kind === 'video' && a.dataUrl === prevShot.videoUrl)) {
      toast.info('上一镜视频已在参考列表中');
      return;
    }
    patch({
      refAudios: [
        ...shot.refAudios,
        {
          id: makeRefId(),
          kind: 'video' as const,
          dataUrl: prevShot.videoUrl,
          httpUrl: null,
          fileName: `${prevShot.name} 视频`,
          description: `上一镜「${prevShot.name}」生成视频（动作连续性续拍：从结束状态接续未完成动作）`,
        },
      ],
    });
    toast.success(`已加入上一镜「${prevShot.name}」视频作续拍参考`);
  }, [shot, prevShot, patch]);

  const handleLibraryPick = useCallback(
    (target: H3PickerTarget | null, items: PickedLibraryImage[]) => {
      if (!shot || !target || !items || items.length === 0) return;
      if (target === 'keyframeRefs') {
        const existing = shot.keyframeReferenceImages || [];
        const remaining = H3_LIMITS.maxRefImages - existing.length;
        const accepted = items.slice(0, Math.max(0, remaining)).map((item) => ({
          id: makeRefId(),
          kind: 'image' as const,
          dataUrl: item.dataUrl,
          httpUrl: item.httpUrl || null,
          fileName: item.fileName,
          description: item.description,
          role: item.role,
        }));
        if (accepted.length === 0) {
          toast.error(`首尾帧参考图最多 ${H3_LIMITS.maxRefImages} 张`);
          return;
        }
        patch({ keyframeReferenceImages: [...existing, ...accepted] });
      } else if (target === 'refImages') {
        const remaining = H3_LIMITS.maxRefImages - shot.refImages.length;
        if (remaining <= 0) {
          toast.error(`参考图最多 ${H3_LIMITS.maxRefImages} 张`);
          return;
        }
        const accepted: H3RefAsset[] = items.slice(0, remaining).map((item) => ({
          id: makeRefId(),
          kind: 'image' as const,
          dataUrl: item.dataUrl,
          httpUrl: item.httpUrl || null,
          fileName: item.fileName,
          description: item.description,
          role: item.role,
        }));
        patch({ refImages: [...shot.refImages, ...accepted] });
      } else if (target === 'first') {
        const item = items[0];
        patch({
          firstFrameUrl: item.dataUrl,
          firstFrameHttpUrl: item.httpUrl ?? null,
          firstFrameDescription: shot.firstFrameDescription?.trim()
            ? shot.firstFrameDescription
            : item.description || null,
        });
      } else if (target === 'last') {
        const item = items[0];
        patch({
          lastFrameUrl: item.dataUrl,
          lastFrameHttpUrl: item.httpUrl ?? null,
          lastFrameDescription: shot.lastFrameDescription?.trim()
            ? shot.lastFrameDescription
            : item.description || null,
        });
      }
    },
    [shot, patch]
  );

  return {
    prevShot,
    projectCharacters,
    projectScenes,
    baseScenes,
    viewpointOptions,
    props,
    pickerContext,
    framePromptPreview,
    patch,
    handleModeChange,
    toggleCharacter,
    setCharacterVariation,
    setScene,
    setViewpoint,
    pickFrameFile,
    pickRefImages,
    pickRefAudios,
    handleAutoFillRefImages,
    usePrevTailAsFirstFrame,
    addPrevFrameAsRef,
    addPrevVideoAsRef,
    handleLibraryPick,
  };
}
