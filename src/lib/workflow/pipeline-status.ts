// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

import type { ScriptData, Shot, EpisodeRawScript } from '@/types/script';
import type { Character } from '@/stores/character-library-store';
import type { Scene } from '@/stores/scene-store';
import type { SplitScene } from '@/stores/director-store';
import type { ShotGroup } from '@/stores/sclass-store';
import type { H3Shot } from '@/stores/h3-store';
import type { TimelineClip } from '@/stores/simple-timeline-store';
import type { Tab } from '@/stores/media-panel-store';

export type PipelineStepId = 'script' | 'assets' | 'production' | 'export';
export type PipelineStepState = 'not_started' | 'in_progress' | 'completed';
export type ProductionEngineTab = 'director' | 'sclass' | 'h3studio';

export interface PipelineStepSummary {
  id: PipelineStepId;
  stepNumber: string;
  label: string;
  shortLabel: string;
  state: PipelineStepState;
  badge: string;
  detail: string;
  targetTab: Tab;
}

export interface NextWorkflowAction {
  label: string;
  description: string;
  targetTab: Tab;
  stepId: PipelineStepId;
}

export interface ProjectPipelineInput {
  scriptData: ScriptData | null;
  shots: Shot[];
  episodeRawScripts: EpisodeRawScript[];
  activeEpisodeIndex: number | null;
  libraryCharacters: Character[];
  libraryScenes: Scene[];
  directorSplitScenes: SplitScene[];
  sclassShotGroups: ShotGroup[];
  h3Shots: H3Shot[];
  timelineClips: TimelineClip[];
  preferredProductionTab?: ProductionEngineTab;
}

export interface ProjectPipelineStatus {
  // Script metrics
  hasScript: boolean;
  episodeCount: number;
  scriptSceneCount: number;
  scriptShotCount: number;
  calibratedShotCount: number;

  // Asset metrics
  scriptCharacterCount: number;
  readyCharacterCount: number;
  missingCharacterCount: number;
  scriptEnvironmentCount: number;
  readySceneCount: number;
  missingSceneCount: number;

  // Production metrics
  directorShotCount: number;
  directorImageCount: number;
  directorVideoCount: number;
  sclassGroupCount: number;
  sclassVideoCount: number;
  h3ShotCount: number;
  h3VideoCount: number;
  timelineClipCount: number;
  totalProductionVideoCount: number;
  recommendedProductionTab: ProductionEngineTab;

  // Export metrics
  exportableVideoCount: number;
  exportableImageCount: number;
  canExport: boolean;

  // Step summaries for Header Stepper & Overview
  steps: PipelineStepSummary[];
  overallProgress: number; // 0-100
  nextAction: NextWorkflowAction;
}

function hasCharacterImage(char: Character): boolean {
  if (char.thumbnailUrl) return true;
  if (char.views && char.views.some((v) => Boolean(v.imageUrl || v.imageBase64))) return true;
  if (char.referenceImages && char.referenceImages.length > 0) return true;
  return false;
}

function hasSceneImage(scene: Scene): boolean {
  return Boolean(scene.referenceImage || scene.referenceImageBase64 || scene.contactSheetImage);
}

function isShotCalibrated(shot: Shot): boolean {
  return Boolean(
    (shot.imagePrompt && shot.imagePrompt.trim()) ||
    (shot.videoPrompt && shot.videoPrompt.trim()) ||
    (shot.imagePromptZh && shot.imagePromptZh.trim()) ||
    (shot.videoPromptZh && shot.videoPromptZh.trim())
  );
}

export function computeProjectPipelineStatus(input: ProjectPipelineInput): ProjectPipelineStatus {
  const {
    scriptData,
    shots,
    episodeRawScripts,
    activeEpisodeIndex,
    libraryCharacters,
    libraryScenes,
    directorSplitScenes,
    sclassShotGroups,
    h3Shots,
    timelineClips,
    preferredProductionTab,
  } = input;

  // 1. Script scope filtering (if an episode is selected and scriptData has episodes)
  const scopedScenes = (() => {
    if (!scriptData?.scenes) return [];
    if (activeEpisodeIndex == null || !scriptData.episodes?.length) {
      return scriptData.scenes;
    }
    const ep = scriptData.episodes.find((e) => e.index === activeEpisodeIndex);
    if (!ep?.sceneIds?.length) return scriptData.scenes;
    const idSet = new Set(ep.sceneIds);
    const filtered = scriptData.scenes.filter((s) => idSet.has(s.id));
    return filtered.length > 0 ? filtered : scriptData.scenes;
  })();

  const scopedSceneIds = new Set(scopedScenes.map((s) => s.id));
  const scopedShots = (() => {
    if (activeEpisodeIndex == null || scopedSceneIds.size === 0) return shots;
    const filtered = shots.filter((sh) => scopedSceneIds.has(sh.sceneRefId));
    return filtered.length > 0 ? filtered : shots;
  })();

  const hasScript = Boolean(scriptData && (scriptData.scenes.length > 0 || shots.length > 0));
  const episodeCount = Math.max(episodeRawScripts.length, scriptData?.episodes?.length || 0);
  const scriptSceneCount = scopedScenes.length;
  const scriptShotCount = scopedShots.length;
  const calibratedShotCount = scopedShots.filter(isShotCalibrated).length;

  // 2. Asset readiness (Characters + Scenes)
  const scriptChars = scriptData?.characters || [];
  const scriptCharacterCount = scriptChars.length;

  const readyLibraryChars = libraryCharacters.filter(hasCharacterImage);
  const readyCharacterCount = scriptCharacterCount > 0
    ? scriptChars.filter((sc) =>
        readyLibraryChars.some(
          (lc) =>
            (sc.characterLibraryId && lc.id === sc.characterLibraryId) ||
            lc.name === sc.name ||
            lc.name.includes(sc.name) ||
            sc.name.includes(lc.name)
        )
      ).length
    : readyLibraryChars.length;
  const missingCharacterCount = Math.max(0, scriptCharacterCount - readyCharacterCount);

  const parentLibraryScenes = libraryScenes.filter((s) => !s.parentSceneId && !s.isViewpointVariant);
  const readyLibraryScenes = parentLibraryScenes.filter(hasSceneImage);
  const scriptEnvironmentCount = scopedScenes.length;
  const readySceneCount = scriptEnvironmentCount > 0
    ? scopedScenes.filter((sc) =>
        readyLibraryScenes.some(
          (ls) =>
            (ls.scriptSceneId && ls.scriptSceneId === sc.id) ||
            (sc.name && (ls.name.includes(sc.name) || sc.name.includes(ls.name))) ||
            (sc.location && (ls.name.includes(sc.location) || sc.location.includes(ls.name)))
        )
      ).length
    : readyLibraryScenes.length;
  const missingSceneCount = Math.max(0, scriptEnvironmentCount - readySceneCount);

  // 3. Production metrics across Director / S-Class / H3
  const directorShotCount = directorSplitScenes.length;
  const directorImageCount = directorSplitScenes.filter((s) => Boolean(s.imageDataUrl || s.imageHttpUrl)).length;
  const directorVideoCount = directorSplitScenes.filter(
    (s) => Boolean(s.videoUrl) || s.videoStatus === 'completed'
  ).length;

  const sclassGroupCount = sclassShotGroups.length;
  const sclassVideoCount = sclassShotGroups.filter(
    (g) => Boolean(g.videoUrl) || g.videoStatus === 'completed'
  ).length;

  const h3ShotCount = h3Shots.length;
  const h3VideoCount = h3Shots.filter(
    (s) => Boolean(s.videoUrl) || s.videoStatus === 'completed'
  ).length;

  const timelineClipCount = timelineClips.length;
  const totalProductionVideoCount = directorVideoCount + sclassVideoCount + h3VideoCount;

  // Determine the best default production engine tab
  const recommendedProductionTab: ProductionEngineTab = (() => {
    if (preferredProductionTab) return preferredProductionTab;
    if (h3ShotCount > 0 && directorShotCount === 0 && sclassGroupCount === 0) return 'h3studio';
    if (sclassGroupCount > 0 && directorVideoCount === 0 && sclassVideoCount >= directorVideoCount) return 'sclass';
    return 'director';
  })();

  // 4. Export readiness (unifies Director + S-Class + H3 + Script fallback)
  const exportableVideoCount =
    totalProductionVideoCount > 0
      ? totalProductionVideoCount
      : scopedShots.filter((s) => Boolean(s.videoUrl)).length;
  const exportableImageCount =
    directorImageCount +
    h3Shots.filter((s) => Boolean(s.firstFrameUrl)).length +
    sclassShotGroups.filter((g) => Boolean(g.gridImageUrl)).length;
  const canExport = exportableVideoCount > 0 || exportableImageCount > 0 || timelineClipCount > 0;

  // 5. Compute step states
  const scriptState: PipelineStepState = !hasScript
    ? 'not_started'
    : scriptShotCount > 0 && (calibratedShotCount > 0 || scriptSceneCount > 0)
      ? 'completed'
      : 'in_progress';

  const totalNeededAssets = scriptCharacterCount + scriptEnvironmentCount;
  const totalReadyAssets = readyCharacterCount + readySceneCount;
  const assetsState: PipelineStepState =
    totalReadyAssets === 0
      ? 'not_started'
      : totalNeededAssets > 0 && totalReadyAssets >= totalNeededAssets
        ? 'completed'
        : 'in_progress';

  const hasAnyProductionWork =
    directorShotCount > 0 || sclassGroupCount > 0 || h3ShotCount > 0;
  const productionTargetCount = Math.max(directorShotCount, h3ShotCount, sclassGroupCount, scriptShotCount);
  const productionState: PipelineStepState = !hasAnyProductionWork
    ? 'not_started'
    : totalProductionVideoCount > 0 &&
        ((directorShotCount > 0 && directorVideoCount >= directorShotCount) ||
          (sclassGroupCount > 0 && sclassVideoCount >= sclassGroupCount) ||
          (h3ShotCount > 0 && h3VideoCount >= h3ShotCount))
      ? 'completed'
      : 'in_progress';

  const exportState: PipelineStepState = !canExport
    ? 'not_started'
    : exportableVideoCount > 0
      ? 'completed'
      : 'in_progress';

  // Target tab for assets: jump to whichever has missing items first
  const assetsTargetTab: Tab =
    missingCharacterCount > 0
      ? 'characters'
      : missingSceneCount > 0
        ? 'scenes'
        : 'characters';

  const steps: PipelineStepSummary[] = [
    {
      id: 'script',
      stepNumber: '01',
      label: '剧本与分镜',
      shortLabel: '剧本',
      state: scriptState,
      badge: !hasScript
        ? '未导入'
        : scriptShotCount > 0
          ? `${scriptShotCount}镜`
          : `${scriptSceneCount}场`,
      detail: !hasScript
        ? '导入或使用 AI 生成剧本，自动拆解场景、角色与分镜'
        : `共 ${scriptSceneCount} 个场景 · ${scriptShotCount} 个分镜（已校准 ${calibratedShotCount} 镜）`,
      targetTab: 'script',
    },
    {
      id: 'assets',
      stepNumber: '02',
      label: '角色与场景',
      shortLabel: '资产',
      state: assetsState,
      badge:
        totalNeededAssets > 0
          ? `${totalReadyAssets}/${totalNeededAssets}`
          : totalReadyAssets > 0
            ? `${totalReadyAssets}项`
            : '待生成',
      detail:
        totalNeededAssets > 0
          ? `角色参考图 ${readyCharacterCount}/${scriptCharacterCount} · 场景参考图 ${readySceneCount}/${scriptEnvironmentCount}`
          : `已有 ${readyLibraryChars.length} 个角色图 · ${readyLibraryScenes.length} 个场景图`,
      targetTab: assetsTargetTab,
    },
    {
      id: 'production',
      stepNumber: '03',
      label: '制作出片',
      shortLabel: '制作',
      state: productionState,
      badge:
        totalProductionVideoCount > 0
          ? `${totalProductionVideoCount}视频`
          : directorImageCount > 0
            ? `${directorImageCount}图`
            : hasAnyProductionWork
              ? `${productionTargetCount}镜`
              : '待导入',
      detail: `导演台 ${directorVideoCount}/${directorShotCount} · S级 ${sclassVideoCount}/${sclassGroupCount} · H3 ${h3VideoCount}/${h3ShotCount}`,
      targetTab: recommendedProductionTab,
    },
    {
      id: 'export',
      stepNumber: '04',
      label: '成片导出',
      shortLabel: '导出',
      state: exportState,
      badge:
        exportableVideoCount > 0
          ? `${exportableVideoCount}可导`
          : exportableImageCount > 0
            ? `${exportableImageCount}图`
            : '等待成片',
      detail: canExport
        ? `已汇聚 ${exportableVideoCount} 段视频与 ${exportableImageCount} 张画面，可直接打包导出`
        : '在制作台生成画面或视频后，可在此统一汇总导出',
      targetTab: 'export',
    },
  ];

  // Overall progress (each step contributes 25%)
  const stepScore = (state: PipelineStepState) =>
    state === 'completed' ? 25 : state === 'in_progress' ? 12 : 0;
  const overallProgress = steps.reduce((sum, s) => sum + stepScore(s.state), 0);

  // Recommended next action
  const nextAction: NextWorkflowAction = (() => {
    if (!hasScript) {
      return {
        label: '导入剧本',
        description: '前往剧本板块导入或创作剧本，开启制作流程',
        targetTab: 'script',
        stepId: 'script',
      };
    }
    if (scriptShotCount === 0) {
      return {
        label: '生成分镜',
        description: '剧本已就绪，前往剧本板块拆分并校准分镜',
        targetTab: 'script',
        stepId: 'script',
      };
    }
    if (missingCharacterCount > 0) {
      return {
        label: `补全角色 (${readyCharacterCount}/${scriptCharacterCount})`,
        description: `还有 ${missingCharacterCount} 个剧本角色缺少参考图`,
        targetTab: 'characters',
        stepId: 'assets',
      };
    }
    if (missingSceneCount > 0) {
      return {
        label: `补全场景 (${readySceneCount}/${scriptEnvironmentCount})`,
        description: `还有 ${missingSceneCount} 个剧本场景缺少参考图`,
        targetTab: 'scenes',
        stepId: 'assets',
      };
    }
    if (!hasAnyProductionWork) {
      return {
        label: '进入制作台',
        description: '剧本与资产已就绪，一键导入分镜开始生图/生视频',
        targetTab: recommendedProductionTab,
        stepId: 'production',
      };
    }
    if (totalProductionVideoCount === 0) {
      return {
        label: '生成视频',
        description: '制作台分镜已就位，继续生成画面与视频',
        targetTab: recommendedProductionTab,
        stepId: 'production',
      };
    }
    return {
      label: `导出成片 (${exportableVideoCount})`,
      description: `已有 ${exportableVideoCount} 段视频就绪，前往统一导出`,
      targetTab: 'export',
      stepId: 'export',
    };
  })();

  return {
    hasScript,
    episodeCount,
    scriptSceneCount,
    scriptShotCount,
    calibratedShotCount,
    scriptCharacterCount,
    readyCharacterCount,
    missingCharacterCount,
    scriptEnvironmentCount,
    readySceneCount,
    missingSceneCount,
    directorShotCount,
    directorImageCount,
    directorVideoCount,
    sclassGroupCount,
    sclassVideoCount,
    h3ShotCount,
    h3VideoCount,
    timelineClipCount,
    totalProductionVideoCount,
    recommendedProductionTab,
    exportableVideoCount,
    exportableImageCount,
    canExport,
    steps,
    overallProgress,
    nextAction,
  };
}
