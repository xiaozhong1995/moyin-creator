// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * Script View
 * 剧本板块 - 三栏布局
 * 左栏：剧本输入（导入/创作）
 * 中间栏：层级结构（集→场景→分镜）
 * 右栏：属性面板和跳转操作
 */

import { useState, useCallback, useEffect, useRef } from "react";
import {
  useScriptStore,
  useActiveScriptProject,
  type ScriptCalibrationStatus,
  type ScriptViewpointStatus,
  type ScriptStructureStatus,
} from "@/stores/script-store";
import { useProjectStore } from "@/stores/project-store";
import { useAPIConfigStore } from "@/stores/api-config-store";
import { getFeatureConfig, getFeatureNotConfiguredMessage } from "@/lib/ai/feature-router";
import type { BatchDiagnostic } from "@/lib/ai/batch-processor";
import { useCharacterLibraryStore } from "@/stores/character-library-store";
import { useMediaPanelStore, type PendingSceneData } from "@/stores/media-panel-store";
import { parseScript, generateShotList, generateScriptFromIdea } from "@/lib/script/script-parser";
import { 
  importFullScript, 
  importSingleEpisodeContent,
  generateEpisodeShots, 
  regenerateAllEpisodeShots,
  calibrateEpisodeTitles,
  getMissingTitleEpisodes,
  calibrateEpisodeShots,
  calibrateSingleShot,
  generateEpisodeSynopses,
  getMissingSynopsisEpisodes,
} from "@/lib/script/full-script-service";
import {
  applyEpisodeShotPlan,
  generatePromptsForRun,
  planEpisodeShots,
  refineSceneInRun,
  refineShotInRun,
} from "@/lib/story-planning/orchestration";
import type { ShotPlanningRun } from "@/lib/story-planning/types";
import { analyzeApprovedEpisodeViewpoints } from "@/lib/script/approved-shot-viewpoints";
import { repairEpisodeSceneAssignments } from "@/lib/script/scene-episode-assignment";
import {
  analyzeCharacterStages,
  convertStagesToVariations,
  detectMultiStageHints,
} from "@/lib/script/character-stage-analyzer";
import { generateMultiPageContactSheetData } from "@/lib/script/scene-viewpoint-generator";
import { buildPendingSceneDataFromScriptScene } from "@/lib/script/scene-jump-data";
import {
  calibrateCharacters,
  convertToScriptCharacters,
  sortByImportance,
  extractAllCharactersFromEpisodes,
  resolveSafeScriptCharacters,
} from "@/lib/script/character-calibrator";
import { findCharacterByDescription } from "@/lib/script/ai-character-finder";
import { findSceneByDescription } from "@/lib/script/ai-scene-finder";
import {
  calibrateScenes,
  calibrateEpisodeScenes,
  convertToScriptScenes,
  sortByImportance as sortScenesByImportance,
} from "@/lib/script/scene-calibrator";
import { syncToSeriesMeta } from "@/lib/script/series-meta-sync";
import { exportProjectMetadata } from "@/lib/script/full-script-service";
import {
  selectTrailerShots,
  convertShotsToSplitScenes,
  type TrailerGenerationOptions,
} from "@/lib/script/trailer-service";
import { useDirectorStore, useActiveDirectorProject, type TrailerDuration } from "@/stores/director-store";
import { DEFAULT_CINEMATOGRAPHY_PROFILE_ID } from "@/lib/constants/cinematography-profiles";
import { ScriptInput } from "./script-input";
import { EpisodeTree } from "./episode-tree";
import { PropertyPanel } from "./property-panel";
import { BookOpen, Brain, FileText, Sparkles } from "lucide-react";
import { NovelWorkspace } from "./novel-workspace";
import { MemoryWorkspace } from "./memory-workspace";
import { CalibrationPipelineDialog } from "./calibration-pipeline-dialog";
import { ShotPlanPreviewDialog } from "./shot-plan-preview-dialog";
import { PlanningProfileDialog } from "./planning-profile-dialog";
import { useStoryPlanningStore } from "@/stores/story-planning-store";

function formatSynopsisDiagnostics(diagnostics?: BatchDiagnostic[]): string {
  if (!diagnostics || diagnostics.length === 0) return '';

  const stageLabels: Record<BatchDiagnostic['stage'], string> = {
    'provider-call': '供应商调用失败',
    'response-parse': '响应解析失败',
    'empty-result': '模型未返回可用结果',
    'token-budget': 'Token 预算不足',
  };

  return diagnostics.slice(0, 2).map(diagnostic => {
    const items = diagnostic.itemLabels.length > 0
      ? diagnostic.itemLabels.join('、')
      : `第 ${diagnostic.batchIndex + 1} 批`;
    const preview = diagnostic.responsePreview
      ?.replace(/\s+/g, ' ')
      .slice(0, 240);
    return `${items}：${stageLabels[diagnostic.stage]}（${diagnostic.code}，重试${Math.max(0, diagnostic.attempts - 1)}次）` +
      `${diagnostic.message ? `，${diagnostic.message}` : ''}` +
      `${preview ? `；响应摘要：${preview}` : ''}`;
  }).join(' | ');
}
import { toast } from "sonner";
import { getStyleTokens, DEFAULT_STYLE_ID } from "@/lib/constants/visual-styles";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import type { CalibrationStrictness, FilteredCharacterRecord } from "@/types/script";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** 把规划/生成链路里的内部错误码转成新手能看懂的一句话。 */
function friendlyPlanningError(message: string): string {
  if (/SHOT_PLAN_EMPTY|STORY_BEAT_PLAN_EMPTY|未生成任何结果/.test(message)) {
    return '模型没有产出分镜，请检查剧本内容是否完整，或稍后重试';
  }
  if (/剧本已变更|剧本内容已变更|源内容已过期/.test(message)) {
    return '剧本在生成期间被修改，请重新生成';
  }
  if (/请先配置|未配置/.test(message)) {
    return '请先在设置中配置剧本分析 API';
  }
  if (/任务已取消|AbortError/.test(message)) {
    return '生成已取消';
  }
  if (/请稍后|稍后重试|网络|超时|timeout/i.test(message)) {
    return '生成超时或网络异常，请稍后重试';
  }
  return message;
}

export function ScriptView() {
  const { activeProjectId } = useProjectStore();
  const scriptProject = useActiveScriptProject();
  const {
    setActiveProjectId,
    ensureProject,
    setRawScript,
    setLanguage,
    setTargetDuration,
    setStyleId,
    setSceneCount,
    setShotCount,
    setScriptData,
    setParseStatus,
    setShots,
    setShotStatus,
    // CRUD operations
    addEpisode,
    updateEpisode,
    deleteEpisode,
    // Bundle 操作（同步 episodeRawScripts）
    addEpisodeBundle,
    updateEpisodeBundle,
    deleteEpisodeBundle,
    addScene,
    updateScene,
    deleteScene,
    addCharacter,
    updateCharacter,
    deleteCharacter,
    updateShot,
    deleteShot,
    // 完整剧本管理
    setProjectBackground,
    setEpisodeRawScripts,
    updateEpisodeRawScript,
    setPromptLanguage,
    setCalibrationState: setScriptCalibrationState,
    setSingleShotCalibrationStatus: setSingleShotCalibrationStatusInStore,
    setCalibrationStrictness,
    setLastFilteredCharacters,
  } = useScriptStore();

  const { getApiKey, checkChatKeys, isFeatureConfigured } = useAPIConfigStore();
  const { 
    characters: allCharacters, 
    selectCharacter: selectLibraryCharacter,
  } = useCharacterLibraryStore();
  const { setActiveTab, goToDirectorWithData, goToCharacterWithData, goToSceneWithData, openQuickCharacterDrawer, openQuickSceneDrawer, activeEpisodeIndex, enterEpisode, enqueuePendingScenes } = useMediaPanelStore();

  // 选中状态
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectedItemType, setSelectedItemType] = useState<
    "character" | "scene" | "shot" | "episode" | null
  >(null);
  const [previewRun, setPreviewRun] = useState<ShotPlanningRun | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [calibrationPipelineOpen, setCalibrationPipelineOpen] = useState(false);
  const planningMode = useStoryPlanningStore(state => state.mode);
  const setPlanningMode = useStoryPlanningStore(state => state.setMode);
  
  // 完整剧本导入状态
  const [importError, setImportError] = useState<string | undefined>();

  // AI校准状态
  const calibrationState = scriptProject?.calibrationState;
  const calibrationStatus = calibrationState?.titleCalibrationStatus || 'idle';
  const [missingTitleCount, setMissingTitleCount] = useState(0);

  // 导入/大纲生成状态持久化到 store，面板切换后可恢复
  const importStatus = calibrationState?.importStatus || 'idle';
  const setImportStatus = useCallback((status: 'idle' | 'importing' | 'ready' | 'error') => {
    if (!activeProjectId) return;
    setScriptCalibrationState(activeProjectId, { importStatus: status });
  }, [activeProjectId, setScriptCalibrationState]);

  const synopsisStatus = calibrationState?.synopsisStatus || 'idle';
  const setSynopsisStatus = useCallback((status: 'idle' | 'generating' | 'completed' | 'error') => {
    if (!activeProjectId) return;
    setScriptCalibrationState(activeProjectId, { synopsisStatus: status });
  }, [activeProjectId, setScriptCalibrationState]);

  // 大纲生成状态
  const [missingSynopsisCount, setMissingSynopsisCount] = useState(0);
  
  // 角色阶段分析状态
  const [stageAnalysisStatus, setStageAnalysisStatus] = useState<'idle' | 'analyzing' | 'completed' | 'error'>('idle');
  const [multiStageHints, setMultiStageHints] = useState<string[]>([]);
  const [suggestMultiStage, setSuggestMultiStage] = useState(false);
  
  // 角色校准状态
  const characterCalibrationStatus = calibrationState?.characterCalibrationStatus || 'idle';
  const [characterCalibrationResult, setCharacterCalibrationResult] = useState<{
    filteredCount: number;
    mergedCount: number;
    finalCount: number;
  } | null>(null);
  
  // 角色校准确认弹窗状态
  const pendingCalibrationCharacters = calibrationState?.pendingCalibrationCharacters || null;
  const pendingFilteredCharacters = calibrationState?.pendingFilteredCharacters || [];
  const calibrationDialogOpen = calibrationState?.calibrationDialogOpen || false;
  
  // 场景校准状态
  const sceneCalibrationStatus = calibrationState?.sceneCalibrationStatus || 'idle';
  // 视角分析状态（强制工作流）
  const viewpointAnalysisStatus = calibrationState?.viewpointAnalysisStatus || 'idle';
  
  // 单个分镜校准状态
  const singleShotCalibrationStatus = calibrationState?.singleShotCalibrationStatus || {};
  
  // 单集结构补全状态
  const structureCompletionStatus = calibrationState?.structureCompletionStatus || 'idle';
  const [structureOverwriteConfirmOpen, setStructureOverwriteConfirmOpen] = useState(false);
  const prevEpisodeRef = useRef<{ index: number | null; rawLen: number }>({ index: null, rawLen: 0 });

  // 二次校准追踪（中栏独立按钮触发时标记，用于进度面板区分首次/二次）
  const [secondPassTypes, setSecondPassTypes] = useState<Set<string>>(new Set());
  const addSecondPass = useCallback((type: string) => {
    setSecondPassTypes(prev => new Set(prev).add(type));
  }, []);
  const removeSecondPass = useCallback((type: string) => {
    setSecondPassTypes(prev => { const next = new Set(prev); next.delete(type); return next; });
  }, []);
  
  // 预告片状态
  const { 
    setTrailerConfig, 
    setTrailerScenes, 
    clearTrailer,
    addScenesFromScript,
  } = useDirectorStore();
  const directorProject = useActiveDirectorProject();
  const trailerConfig = directorProject?.trailerConfig || null;
  const currentSplitScenes = directorProject?.splitScenes || [];

  // Sync activeProjectId from project-store to script-store
  useEffect(() => {
    if (activeProjectId) {
      setActiveProjectId(activeProjectId);
      ensureProject(activeProjectId);
    }
  }, [activeProjectId, setActiveProjectId, ensureProject]);

  // 面板重新挂载时，将"进行中"的瞬态状态重置为 idle，避免显示虚假的 loading 状态
  useEffect(() => {
    if (!activeProjectId) return;
    const state = useScriptStore.getState().projects[activeProjectId]?.calibrationState;
    if (!state) return;
    const fixes: Record<string, string> = {};
    if (state.importStatus === 'importing') fixes.importStatus = 'idle';
    if (state.synopsisStatus === 'generating') fixes.synopsisStatus = 'idle';
    if (Object.keys(fixes).length > 0) {
      setScriptCalibrationState(activeProjectId, fixes as never);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId]);

  // Keep last stable project id during transient null windows (e.g. duplicate flow)
  // to avoid creating phantom project keys like "default".
  const stableProjectIdRef = useRef<string>("default-project");
  useEffect(() => {
    if (activeProjectId) {
      stableProjectIdRef.current = activeProjectId;
    }
  }, [activeProjectId]);

  const projectId = activeProjectId || stableProjectIdRef.current;

  const setCalibrationStatus = useCallback((status: ScriptCalibrationStatus) => {
    setScriptCalibrationState(projectId, { titleCalibrationStatus: status });
  }, [projectId, setScriptCalibrationState]);

  const setCharacterCalibrationStatus = useCallback((status: ScriptCalibrationStatus) => {
    setScriptCalibrationState(projectId, { characterCalibrationStatus: status });
  }, [projectId, setScriptCalibrationState]);

  const setSceneCalibrationStatus = useCallback((status: ScriptCalibrationStatus) => {
    setScriptCalibrationState(projectId, { sceneCalibrationStatus: status });
  }, [projectId, setScriptCalibrationState]);

  const setViewpointAnalysisStatus = useCallback((status: ScriptViewpointStatus) => {
    setScriptCalibrationState(projectId, { viewpointAnalysisStatus: status });
  }, [projectId, setScriptCalibrationState]);

  const setStructureCompletionStatus = useCallback((status: ScriptStructureStatus) => {
    setScriptCalibrationState(projectId, { structureCompletionStatus: status });
  }, [projectId, setScriptCalibrationState]);

  // Local state fallbacks
  const rawScript = scriptProject?.rawScript || "";
  const language = scriptProject?.language || "中文";
  const targetDuration = scriptProject?.targetDuration || "60s";
  const styleId = scriptProject?.styleId || DEFAULT_STYLE_ID;
  const sceneCount = scriptProject?.sceneCount;
  const shotCount = scriptProject?.shotCount;
  const scriptData = scriptProject?.scriptData || null;
  const parseStatus = scriptProject?.parseStatus || "idle";
  const parseError = scriptProject?.parseError;
  const shots = scriptProject?.shots || [];
  const promptLanguage = scriptProject?.promptLanguage || 'zh';

  // 当前集作用域：从 activeEpisodeIndex 映射到 episodeId
  const activeEpisodeId = activeEpisodeIndex != null
    ? scriptData?.episodes.find(ep => ep.index === activeEpisodeIndex)?.id ?? undefined
    : undefined;

  // 进入集时自动聚焦到对应 episode
  useEffect(() => {
    if (activeEpisodeIndex != null && scriptData?.episodes) {
      const ep = scriptData.episodes.find(e => e.index === activeEpisodeIndex);
      if (ep) {
        setSelectedItemId(`episode_${activeEpisodeIndex}`);
        setSelectedItemType("episode");
      }
    }
  }, [activeEpisodeIndex, scriptData?.episodes]);

  // 优先检查新的服务映射
  const chatConfigured = isFeatureConfigured('script_analysis') || checkChatKeys().isAllConfigured;
  const episodeRawScripts = scriptProject?.episodeRawScripts || [];

  // 集作用域下显示该集原始内容，全剧视图显示完整 rawScript
  const effectiveRawScript = activeEpisodeIndex != null
    ? episodeRawScripts.find(ep => ep.episodeIndex === activeEpisodeIndex)?.rawContent ?? ""
    : rawScript;
  
  // === 单集结构补全: rawContent 从空→非空 自动触发 ===
  const handleStructureCompletion = useCallback(async () => {
    if (activeEpisodeIndex == null || !scriptData) return;
    setStructureCompletionStatus('processing');
    try {
      const result = await importSingleEpisodeContent(
        effectiveRawScript,
        activeEpisodeIndex,
        projectId,
      );
      if (result.success) {
        setStructureCompletionStatus('completed');
        if (result.sceneCount > 0) {
          toast.success(`结构补全完成：解析出 ${result.sceneCount} 个场景`);
        }
      } else {
        setStructureCompletionStatus('error');
        toast.error(result.error || '结构补全失败');
      }
    } catch (e) {
      setStructureCompletionStatus('error');
      console.error('[handleStructureCompletion]', e);
    }
    // 3秒后重置为 idle，允许再次触发
    setTimeout(() => setStructureCompletionStatus('idle'), 3000);
  }, [activeEpisodeIndex, effectiveRawScript, projectId, scriptData]);

  useEffect(() => {
    const prev = prevEpisodeRef.current;
    const currentLen = effectiveRawScript.length;

    // 集切换 → 只更新 ref
    if (prev.index !== (activeEpisodeIndex ?? null)) {
      prevEpisodeRef.current = { index: activeEpisodeIndex ?? null, rawLen: currentLen };
      return;
    }

    prevEpisodeRef.current = { index: activeEpisodeIndex ?? null, rawLen: currentLen };

    // 只在集作用域 + idle 状态下触发
    if (activeEpisodeIndex == null) return;
    if (structureCompletionStatus !== 'idle') return;

    // 检测粘贴：从短内容跳变到大量内容
    if (prev.rawLen < 20 && currentLen > 50) {
      const ep = scriptData?.episodes?.find(e => e.index === activeEpisodeIndex);
      const hasScenes = ep && ep.sceneIds.length > 0;

      if (hasScenes) {
        setStructureOverwriteConfirmOpen(true);
      } else {
        handleStructureCompletion();
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveRawScript, activeEpisodeIndex, structureCompletionStatus]);

  // 计算各集的分镜生成状态
  const episodeGenerationStatus = episodeRawScripts.reduce((acc, ep) => {
    acc[ep.episodeIndex] = ep.shotGenerationStatus;
    return acc;
  }, {} as Record<number, 'idle' | 'generating' | 'completed' | 'error'>);

  // 处理选中
  const handleSelectItem = useCallback(
    (id: string, type: "character" | "scene" | "shot" | "episode") => {
      setSelectedItemId(id);
      setSelectedItemType(type);

      // 选中集时进入集作用域（设置 activeEpisodeIndex，激活 P4C 自动结构补全）
      if (type === "episode" && id.startsWith("episode_")) {
        const epIndex = parseInt(id.replace("episode_", ""), 10);
        if (!Number.isNaN(epIndex)) {
          enterEpisode(epIndex, projectId);
        }
      }
    },
    [enterEpisode, projectId]
  );

  // 获取选中的数据
  const selectedCharacter =
    selectedItemType === "character"
      ? scriptData?.characters.find((c) => c.id === selectedItemId)
      : undefined;
  const selectedScene =
    selectedItemType === "scene"
      ? scriptData?.scenes.find((s) => s.id === selectedItemId)
      : undefined;
  const selectedShot =
    selectedItemType === "shot"
      ? shots.find((s) => s.id === selectedItemId)
      : undefined;
  
  // 获取选中的集数据（包含大纲）
  const selectedEpisode = selectedItemType === "episode" && selectedItemId
    ? (() => {
        const epIndex = parseInt(selectedItemId.replace('episode_', ''));
        const rawScript = episodeRawScripts.find(ep => ep.episodeIndex === epIndex);
        const epData = scriptData?.episodes.find(ep => ep.index === epIndex);
        return rawScript && epData ? { ...epData, ...rawScript } : undefined;
      })()
    : undefined;
  
  // 获取选中场景的所有分镜（用于多视角分析）
  const selectedSceneShots = selectedItemType === "scene" && selectedItemId
    ? shots.filter(s => s.sceneRefId === selectedItemId || s.sceneId === selectedItemId)
    : undefined;
  
  // 获取选中集的所有分镜（分镜直接有 episodeId 字段）
  const selectedEpisodeShots = selectedItemType === "episode" && selectedEpisode
    ? shots.filter(shot => (shot as any).episodeId === selectedEpisode.id)
    : [];

  // 为单集生成分镜（需要先定义，因为 handleImportFullScript 依赖它）
  const handleGenerateEpisodeShots = useCallback(async (episodeIndex: number) => {
    // 使用 feature router 获取 API 配置
    const featureConfig = getFeatureConfig('script_analysis');
    
    console.log('[handleGenerateEpisodeShots] featureConfig:', featureConfig ? '已配置' : '未配置');
    console.log('[handleGenerateEpisodeShots] allApiKeys:', featureConfig?.allApiKeys?.length || 0);
    
    if (!featureConfig) {
      toast.warning('未配置智谱 API，AI 视角分析将跳过');
    }
    
    try {
      if (featureConfig && planningMode !== 'legacy') {
        toast.info(`正在为第 ${episodeIndex} 集生成分镜...`);
        const run = await planEpisodeShots(
          projectId,
          episodeIndex,
          message => console.log(`[StoryPlanning] ${message}`),
          {
            mode: planningMode === 'ai-plan' ? 'ai-plan' : 'ai-plan-with-review',
            // 一键：默认模式下质检通过且无待修订镜头时直接应用，不再弹「预览→审批」
            autoApply: planningMode !== 'ai-plan',
          },
        );
        // 两段式第 1 步完成：分镜骨架已就绪，立刻打开预览窗供用户确认/微调
        if (run.stage === 'shots_ready') {
          setPreviewRun({ ...run });
          setPreviewOpen(true);
          const sec = run.metrics?.elapsedMs ? `${(run.metrics.elapsedMs / 1000).toFixed(1)} 秒` : '';
          toast.success(`第 ${episodeIndex} 集分镜骨架已就绪（${run.previewShots.length} 镜${sec ? `，耗时 ${sec}` : ''}），请确认后扩写提示词`);
          return { shots: [], viewpointAnalyzed: false, viewpointSkippedReason: '两段式等待确认分镜骨架', pendingApproval: true };
        }
        // 一键模式已自动应用
        if (run.stage === 'approved') {
          setViewpointAnalysisStatus('analyzing');
          let viewpointOk = false;
          try {
            await analyzeApprovedEpisodeViewpoints(projectId, run.episodeIndex);
            setViewpointAnalysisStatus('completed');
            viewpointOk = true;
          } catch (viewpointError) {
            const message = viewpointError instanceof Error ? viewpointError.message : '场景视角分析失败';
            setViewpointAnalysisStatus('error');
            toast.warning(`分镜已应用，但场景视角分析失败：${message}`);
          }
          toast.success(`第 ${episodeIndex} 集分镜已一键生成并应用，共 ${run.previewShots.length} 个镜头`);
          return {
            shots: [],
            viewpointAnalyzed: viewpointOk,
            viewpointSkippedReason: viewpointOk ? 'AI 分镜已自动应用' : '分镜已自动应用，但场景视角分析失败',
            pendingApproval: false,
          };
        }
        const reviewSummary = run.review
          ? `质量评分 ${run.review.score}，${run.review.issues.length} 项问题。`
          : '未取得质量检查结果。';
        if (!run.canApply) {
          // 只有在"一个镜头都没产出"时才会走到这里；质检未通过不再否决整集
          toast.error('AI 分镜未能产出任何镜头，请检查剧本内容或稍后重试。');
          return { shots: [], viewpointAnalyzed: false, viewpointSkippedReason: 'AI 分镜未产出镜头', pendingApproval: false };
        }
        setPreviewRun(run);
        setPreviewOpen(true);
        const blocked = run.blockingShotIds?.length ?? 0;
        toast.info(
          blocked > 0
            ? `第 ${episodeIndex} 集 AI 分镜预览已就绪：${reviewSummary}其中 ${blocked} 个镜头标为待修订，其余可直接使用。`
            : `第 ${episodeIndex} 集 AI 分镜预览已就绪：${reviewSummary}`,
        );
        return { shots: [], viewpointAnalyzed: false, viewpointSkippedReason: '等待用户审批 AI 分镜', pendingApproval: true };
      }

      toast.info(`正在为第 ${episodeIndex} 集生成分镜...`);
      setViewpointAnalysisStatus('analyzing');
      
      const legacyFeatureConfig = getFeatureConfig('script_analysis');
      const apiKey = legacyFeatureConfig?.allApiKeys?.join(',') || '';
      // 使用配置的 provider，不再硬编码
      const provider = (legacyFeatureConfig?.platform === 'zhipu' ? 'zhipu' : 'openai') as string;
      
      console.log('[handleGenerateEpisodeShots] apiKey length:', apiKey.length);
      console.log('[handleGenerateEpisodeShots] provider:', provider, '(from config:', legacyFeatureConfig?.platform, ')');
      
      const options = {
        apiKey,
        provider,
        baseUrl: legacyFeatureConfig?.baseUrl,
        styleId,
        targetDuration,
        promptLanguage,
      };
      
      const result = await generateEpisodeShots(
        episodeIndex,
        projectId,
        options,
        (msg) => console.log(`[ScriptView] ${msg}`)
      );
      
      if (result.viewpointAnalyzed) {
        setViewpointAnalysisStatus('completed');
      } else {
        setViewpointAnalysisStatus('error');
        toast.error(`AI 视角分析未执行：${result.viewpointSkippedReason || '未知原因'}`);
      }
      
      toast.success(`第 ${episodeIndex} 集分镜生成完成！共 ${result.shots.length} 个分镜`);
      return result;
    } catch (error) {
      const err = error as Error;
      console.error("[ScriptView] Episode shot generation failed:", err);
      const friendly = friendlyPlanningError(err.message);
      toast.error(`分镜生成失败: ${friendly}`);
      setViewpointAnalysisStatus('error');
      return { shots: [], viewpointAnalyzed: false, viewpointSkippedReason: friendly, pendingApproval: false };
    }
  }, [projectId, styleId, targetDuration, promptLanguage, planningMode]);

  const handleExpandPreviewPrompts = useCallback(async () => {
    if (!previewRun) return;
    try {
      toast.info(`正在并发生成第 ${previewRun.episodeIndex} 集全部镜头提示词...`);
      const updated = await generatePromptsForRun(
        projectId,
        previewRun.runId,
        message => console.log(`[StoryPlanning] ${message}`),
      );
      setPreviewRun({ ...updated });
      const sec = updated.metrics?.elapsedMs ? `，累计耗时 ${(updated.metrics.elapsedMs / 1000).toFixed(1)}s` : '';
      toast.success(`提示词生成完成（共 ${updated.previewShots.length} 镜${sec}），请确认写入`);
    } catch (error) {
      const message = error instanceof Error ? error.message : '生成提示词失败';
      toast.error(message);
      throw error;
    }
  }, [previewRun, projectId]);

  const handleRefinePreviewScene = useCallback(async (sceneId: string, directorNote?: string) => {
    if (!previewRun) return;
    try {
      toast.info('正在重拆该场景...');
      const updated = await refineSceneInRun(projectId, previewRun.runId, sceneId, { directorNote });
      setPreviewRun({ ...updated });
      toast.success('该场景已重新拆镜并刷新预览');
    } catch (error) {
      const message = error instanceof Error ? error.message : '单场重拆失败';
      toast.error(message);
      throw error;
    }
  }, [previewRun, projectId]);

  const handleRefinePreviewShot = useCallback(async (sceneId: string, plannedShotId: string, instruction: string) => {
    if (!previewRun) return;
    try {
      toast.info(`正在按意见局部重修 ${plannedShotId}...`);
      const updated = await refineShotInRun(projectId, previewRun.runId, sceneId, plannedShotId, instruction);
      setPreviewRun({ ...updated });
      toast.success(`镜头 ${plannedShotId} 已重修完成`);
    } catch (error) {
      const message = error instanceof Error ? error.message : '单镜重修失败';
      toast.error(message);
      throw error;
    }
  }, [previewRun, projectId]);

  const handleApproveShotPlan = useCallback(async (note: string, qualityOverride = false) => {
    if (!previewRun) return;
    try {
      const applied = await applyEpisodeShotPlan(projectId, previewRun.runId, {
        runId: previewRun.runId,
        approvedBy: 'user',
        approvedAt: Date.now(),
        projectVersion: previewRun.projectVersion,
        sourceHash: previewRun.sourceHash,
        note: note || undefined,
        qualityOverride: qualityOverride || undefined,
      });
      setViewpointAnalysisStatus('analyzing');
      try {
        await analyzeApprovedEpisodeViewpoints(projectId, applied.episodeIndex);
        setViewpointAnalysisStatus('completed');
      } catch (viewpointError) {
        const message = viewpointError instanceof Error ? viewpointError.message : '场景视角分析失败';
        setViewpointAnalysisStatus('error');
        toast.warning(`分镜已应用，但场景视角分析失败：${message}`);
      }
      setPreviewOpen(false);
      setPreviewRun(applied);
      toast.success(`第 ${applied.episodeIndex} 集 AI 分镜已应用，共 ${applied.previewShots.length} 个镜头`);
    } catch (error) {
      const message = error instanceof Error ? error.message : '应用 AI 分镜失败';
      toast.error(message);
      throw error;
    }
  }, [previewRun, projectId, setViewpointAnalysisStatus]);

  // 完整剧本导入
  const handleImportFullScript = useCallback(async (text: string) => {
    if (!text.trim()) {
      toast.error("请输入剧本内容");
      return;
    }

    const featureConfig = getFeatureConfig('script_analysis');
    const hasAI = !!featureConfig;

    setImportStatus('importing');
    setImportError(undefined);

    try {
      // 1. 规则解析导入（把用户选的风格和语言一起传进去）
      const result = await importFullScript(text, projectId, { styleId, promptLanguage });
      
      if (!result.success) {
        throw new Error(result.error || "导入失败");
      }

      setImportStatus('ready');
      const rawCharacterCount = result.scriptData?.characters.length || 0;
      toast.success(
        `导入成功: ${result.episodes.length} 集, ${rawCharacterCount} 角色(待校准), ${result.scriptData?.scenes.length || 0} 场景`
      );
      
      // 2. 校准（缺标题的集）
      const missingTitles = getMissingTitleEpisodes(projectId);
      if (missingTitles.length > 0 && hasAI) {
        setMissingTitleCount(missingTitles.length);
        toast.info(`正在为 ${missingTitles.length} 集自动生成标题...`);
        setCalibrationStatus('calibrating');
        
        try {
          const calibResult = await calibrateEpisodeTitles(
            projectId,
            {
              apiKey: featureConfig.allApiKeys.join(','),
              provider: featureConfig.platform,
              baseUrl: featureConfig.baseUrl,
              model: featureConfig.models?.[0],
            },
            (current, total, msg) => console.log(`[ScriptView] 标题校准: ${msg}`)
          );
          
          if (calibResult.success) {
            setCalibrationStatus('completed');
            setMissingTitleCount(0);
            toast.success(`已为 ${calibResult.calibratedCount} 集生成标题`);
          }
        } catch (e) {
          console.error('[ScriptView] Auto calibration failed:', e);
          setCalibrationStatus('error');
        }
      }
      
      // 3. 生成（每集大纲）
      if (hasAI && result.episodes.length > 0) {
        toast.info(`正在为 ${result.episodes.length} 集生成大纲...`);
        setSynopsisStatus('generating');
        
        try {
          const synopsisResult = await generateEpisodeSynopses(
            projectId,
            {
              apiKey: featureConfig.allApiKeys.join(','),
              provider: featureConfig.platform,
              baseUrl: featureConfig.baseUrl,
              model: featureConfig.models?.[0],
            },
            (current, total, msg) => console.log(`[ScriptView] 大纲生成: ${msg}`)
          );
          
          if (synopsisResult.success) {
            setSynopsisStatus('completed');
            setMissingSynopsisCount(0);
            toast.success(`已为 ${synopsisResult.generatedCount} 集生成大纲`);
          } else {
            setSynopsisStatus('error');
            const diagnosticText = formatSynopsisDiagnostics(synopsisResult.diagnostics);
            toast.error(`大纲生成失败: ${synopsisResult.error || '未生成任何结果'}${diagnosticText ? `；${diagnosticText}` : ''}`);
          }
        } catch (e) {
          console.error('[ScriptView] Auto synopsis generation failed:', e);
          setSynopsisStatus('error');
        }
      }
      
      // 4. 生成（第1集分镜）——此时元数据与大纲已就绪
      let viewpointResult: { viewpointAnalyzed: boolean; viewpointSkippedReason?: string; pendingApproval?: boolean } | null = null;
      if (result.episodes.length > 0) {
        toast.info("正在自动生成第1集分镜...");
        await new Promise(resolve => setTimeout(resolve, 500));
        viewpointResult = await handleGenerateEpisodeShots(1);
      }
      
      // 5. 校准（角色）
      if (hasAI && rawCharacterCount > 0 && result.scriptData && result.projectBackground) {
        // 强制工作流：AI 视角分析未执行，不进入角色校准
        if (viewpointResult?.pendingApproval) {
          toast.info('第 1 集 AI 分镜正在等待审批，后续自动校准将在审批后由用户手动启动。');
          return;
        }
        if (!viewpointResult?.viewpointAnalyzed) {
          toast.error(`AI 视角分析未执行，已阻止角色校准：${viewpointResult?.viewpointSkippedReason || '未知原因'}`);
          return;
        }
        toast.info(`正在 AI 校准 ${rawCharacterCount} 个角色...`);
        setCharacterCalibrationStatus('calibrating');
        
        try {
          // 统一从服务映射获取配置，不需要手动传参
          const calibResult = await calibrateCharacters(
            result.scriptData.characters,
            result.projectBackground,
            result.episodes,
            { promptLanguage }
          );
          
          // 转换并更新角色列表
          const sortedChars = sortByImportance(calibResult.characters);
          const currentProject = useScriptStore.getState().projects[projectId];
          const currentScriptData = currentProject?.scriptData;
          const existingCharacters = currentScriptData?.characters || result.scriptData.characters;
          const resolvedCharacters = resolveSafeScriptCharacters(
            convertToScriptCharacters(sortedChars, existingCharacters, promptLanguage),
            {
              existingCharacters,
              seriesMetaCharacters: currentProject?.seriesMeta?.characters,
              rawCharacters: result.scriptData.characters,
            },
          );
          const newCharacters = resolvedCharacters.characters;
          
          // 从 store 获取最新的 scriptData（避免覆盖分镜生成的 AI 视角数据）
          if (currentScriptData) {
            setScriptData(projectId, {
              ...currentScriptData,  // 使用最新数据，保留 scenes.viewpoints
              characters: newCharacters,
            });
          }
          if (resolvedCharacters.source !== 'calibrated') {
            console.warn(`[ScriptView] AI character calibration returned empty result, recovered characters from ${resolvedCharacters.source}.`);
            toast.warning('AI 角色校准返回空结果，已保留现有角色，避免剧本主数据被清空');
          }
          
          setCharacterCalibrationStatus('completed');
          setCharacterCalibrationResult({
            filteredCount: calibResult.filteredWords.length,
            mergedCount: calibResult.mergeRecords.length,
            finalCount: newCharacters.length,
          });
          
          toast.success(
            `角色校准完成: ${newCharacters.length} 个有效角色, 过滤 ${calibResult.filteredWords.length} 个非角色词, 合并 ${calibResult.mergeRecords.length} 组重复`
          );
          
          console.log('[ScriptView] 角色校准结果:', calibResult.analysisNotes);
          if (calibResult.filteredWords.length > 0) {
            console.log('[ScriptView] 过滤的非角色词:', calibResult.filteredWords);
          }
          if (calibResult.mergeRecords.length > 0) {
            console.log('[ScriptView] 合并记录:', calibResult.mergeRecords);
          }
        } catch (e) {
          console.error('[ScriptView] 角色校准失败:', e);
          setCharacterCalibrationStatus('error');
          toast.error(`角色校准失败，使用原始角色列表`);
        }
      }
      
    } catch (error) {
      const err = error as Error;
      console.error("[ScriptView] Import failed:", err);
      setImportStatus('error');
      setImportError(err.message);
      toast.error(`导入失败: ${err.message}`);
    }
  }, [projectId, handleGenerateEpisodeShots, promptLanguage]);

  // 更新全部分镜
  const handleRegenerateAllShots = useCallback(async () => {
    const featureConfig = getFeatureConfig('script_analysis');
    
    if (episodeRawScripts.length === 0) {
      toast.error("没有可生成的集");
      return;
    }
    
    try {
      if (featureConfig) {
        // 一键：默认模式下质检通过的集直接应用，只有待修订的集留在预览里等确认
        const oneClick = planningMode !== 'ai-plan' && planningMode !== 'legacy';
        toast.info(oneClick
          ? `正在为全部 ${episodeRawScripts.length} 集一键生成分镜...`
          : `正在为全部 ${episodeRawScripts.length} 集创建 AI 分镜预览...`);
        let applied = 0;
        let needsReview: number[] = [];
        let skeletonReady: number[] = [];
        for (const episode of episodeRawScripts) {
          const run = await planEpisodeShots(projectId, episode.episodeIndex, undefined, {
            mode: planningMode === 'ai-plan' ? 'ai-plan' : 'ai-plan-with-review',
            autoApply: oneClick,
          });
          if (run.stage === 'approved') {
            applied++;
          } else if (run.stage === 'shots_ready') {
            skeletonReady.push(episode.episodeIndex);
          } else if (run.canApply) {
            needsReview.push(episode.episodeIndex);
          }
        }
        if (skeletonReady.length > 0) {
          toast.success(`已完成 ${skeletonReady.length} 集分镜骨架（第 ${skeletonReady.join('、')} 集），请到各集预览确认并扩写提示词。`);
        } else if (oneClick) {
          toast.success(
            needsReview.length > 0
              ? `一键生成完成：${applied} 集已直接应用，${needsReview.length} 集有镜头待修订（第 ${needsReview.join('、')} 集），请到对应集确认。`
              : `一键生成完成：${applied}/${episodeRawScripts.length} 集分镜已全部生成并应用。`,
          );
        } else {
          toast.success(`已完成 ${episodeRawScripts.length} 集 AI 分镜预览，其中 ${applied + needsReview.length} 集通过质量检查。请逐集确认后再写入。`);
        }
        return;
      }

      toast.info(`正在为全部 ${episodeRawScripts.length} 集生成分镜...（可能需要较长时间）`);
      const legacyFeatureConfig = getFeatureConfig('script_analysis');
      
      const options = {
        apiKey: legacyFeatureConfig?.allApiKeys.join(',') || '',
        provider: (legacyFeatureConfig?.platform === 'zhipu' ? 'zhipu' : 'openai') as string,
        styleId,
        targetDuration,
        promptLanguage,
      };
      
      await regenerateAllEpisodeShots(
        projectId,
        options,
        (current, total, msg) => {
          console.log(`[ScriptView] ${msg} (${current}/${total})`);
        }
      );
      
      toast.success(`全部 ${episodeRawScripts.length} 集分镜生成完成！`);
    } catch (error) {
      const err = error as Error;
      console.error("[ScriptView] All episodes shot generation failed:", err);
      toast.error(`分镜生成失败: ${friendlyPlanningError(err.message)}`);
    }
  }, [projectId, styleId, targetDuration, promptLanguage, episodeRawScripts, planningMode]);

  // 计算缺失标题和大纲的集数
  useEffect(() => {
    if (importStatus === 'ready' && projectId) {
      const missingTitles = getMissingTitleEpisodes(projectId);
      setMissingTitleCount(missingTitles.length);
      
      const missingSynopses = getMissingSynopsisEpisodes(projectId);
      setMissingSynopsisCount(missingSynopses.length);
    }
  }, [importStatus, projectId, episodeRawScripts]);

  // AI校准：为缺失标题的集数生成标题
  const handleCalibrate = useCallback(async () => {
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) {
      toast.error(getFeatureNotConfiguredMessage('script_analysis'));
      return;
    }
    
    const missing = getMissingTitleEpisodes(projectId);
    if (missing.length === 0) {
      toast.info("所有集数都已有标题");
      return;
    }
    
    setCalibrationStatus('calibrating');
    toast.info(`正在为 ${missing.length} 集生成标题...`);
    
    try {
      const result = await calibrateEpisodeTitles(
        projectId,
        {
          apiKey: featureConfig.allApiKeys.join(','),
          provider: featureConfig.platform,  // 直接用设置里的platform
          baseUrl: featureConfig.baseUrl,
          model: featureConfig.models?.[0],  // 使用配置的第一个模型
        },
        (current, total, msg) => {
          console.log(`[ScriptView] Calibration: ${msg}`);
        }
      );
      
      if (result.success) {
        setCalibrationStatus('completed');
        setMissingTitleCount(result.totalMissing - result.calibratedCount);
        toast.success(`校准完成！已为 ${result.calibratedCount} 集生成标题`);
      } else {
        throw new Error(result.error || '校准失败');
      }
    } catch (error) {
      const err = error as Error;
      console.error("[ScriptView] Calibration failed:", err);
      setCalibrationStatus('error');
      toast.error(`校准失败: ${err.message}`);
    }
  }, [projectId]);

  // AI校准分镜：优化中文描述、生成英文visualPrompt、优化镜头设计
  const handleCalibrateShots = useCallback(async (episodeIndex: number) => {
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) {
      toast.error(getFeatureNotConfiguredMessage('script_analysis'));
      return;
    }
    
    addSecondPass('shots');
    setViewpointAnalysisStatus('analyzing');
    toast.info(`正在校准第 ${episodeIndex} 集的分镜...`);
    
    try {
      const result = await calibrateEpisodeShots(
        episodeIndex,
        projectId,
        {
          apiKey: featureConfig.allApiKeys.join(','),
          provider: featureConfig.platform,  // 直接用设置里的platform
          baseUrl: featureConfig.baseUrl,
          model: featureConfig.models?.[0],  // 使用配置的第一个模型
          styleId,
          cinematographyProfileId: directorProject?.cinematographyProfileId || DEFAULT_CINEMATOGRAPHY_PROFILE_ID,
          promptLanguage,
        },
        (current, total, msg) => {
          console.log(`[ScriptView] Shot Calibration: ${msg}`);
        }
      );
      
      if (result.success) {
        setViewpointAnalysisStatus('completed');
        removeSecondPass('shots');
        toast.success(`分镜校准完成！已优化 ${result.calibratedCount}/${result.totalShots} 个分镜`);
        
        // P2b: 分镜校准回写 SeriesMeta
        try {
          const store = useScriptStore.getState();
          const meta = store.projects[projectId]?.seriesMeta;
          if (meta) {
            const updates = syncToSeriesMeta(meta, 'shot', {});
            if (Object.keys(updates).length > 0) {
              store.updateSeriesMeta(projectId, updates);
              console.log('[handleCalibrateShots] SeriesMeta 分镜回写完成');
            }
            const mdContent = exportProjectMetadata(projectId);
            store.setMetadataMarkdown(projectId, mdContent);
          }
        } catch (e) {
          console.warn('[handleCalibrateShots] SeriesMeta 回写失败:', e);
        }
      } else {
        throw new Error(result.error || '分镜校准失败');
      }
    } catch (error) {
      const err = error as Error;
      console.error("[ScriptView] Shot calibration failed:", err);
      setViewpointAnalysisStatus('error');
      removeSecondPass('shots');
      toast.error(`分镜校准失败: ${err.message}`);
    }
  }, [projectId, styleId, promptLanguage, directorProject?.cinematographyProfileId, addSecondPass, removeSecondPass]);

  // AI校准场景分镜：只校准指定场景下的分镜
  const handleCalibrateScenesShots = useCallback(async (sceneId: string) => {
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) {
      toast.error(getFeatureNotConfiguredMessage('script_analysis'));
      return;
    }

    // 找到场景所属的集
    const episode = scriptData?.episodes.find(ep => ep.sceneIds.includes(sceneId));
    if (!episode) {
      toast.error('找不到场景所属的集');
      return;
    }

    const scene = scriptData?.scenes.find(s => s.id === sceneId);
    const sceneName = scene?.name || scene?.location || '场景';

    addSecondPass('shots');
    setViewpointAnalysisStatus('analyzing');
    toast.info(`正在校准「${sceneName}」的分镜...`);

    try {
      const result = await calibrateEpisodeShots(
        episode.index,
        projectId,
        {
          apiKey: featureConfig.allApiKeys.join(','),
          provider: featureConfig.platform,
          baseUrl: featureConfig.baseUrl,
          model: featureConfig.models?.[0],
          styleId,
          cinematographyProfileId: directorProject?.cinematographyProfileId || DEFAULT_CINEMATOGRAPHY_PROFILE_ID,
          promptLanguage,
        },
        (current, total, msg) => {
          console.log(`[ScriptView] Scene Shot Calibration: ${msg}`);
        },
        sceneId,
      );

      if (result.success) {
        setViewpointAnalysisStatus('completed');
        removeSecondPass('shots');
        toast.success(`「${sceneName}」分镜校准完成！已优化 ${result.calibratedCount}/${result.totalShots} 个分镜`);
      } else {
        throw new Error(result.error || '分镜校准失败');
      }
    } catch (error) {
      const err = error as Error;
      console.error("[ScriptView] Scene shot calibration failed:", err);
      setViewpointAnalysisStatus('error');
      removeSecondPass('shots');
      toast.error(`分镜校准失败: ${err.message}`);
    }
  }, [projectId, scriptData, styleId, promptLanguage, directorProject?.cinematographyProfileId, addSecondPass, removeSecondPass]);

  // AI校准单个分镜（用于预告片分镜）
  const handleCalibrateSingleShot = useCallback(async (shotId: string) => {
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) {
      toast.error(getFeatureNotConfiguredMessage('script_analysis'));
      return;
    }
    
    // 设置状态为 calibrating
    setSingleShotCalibrationStatusInStore(projectId, shotId, 'calibrating');
    
    const shot = shots.find(s => s.id === shotId);
    if (!shot) {
      toast.error('找不到分镜');
      setSingleShotCalibrationStatusInStore(projectId, shotId, 'error');
      return;
    }
    
    toast.info(`正在校准分镜: ${shot.actionSummary?.slice(0, 20)}...`);
    
    try {
      const result = await calibrateSingleShot(
        shotId,
        projectId,
        {
          apiKey: featureConfig.allApiKeys.join(','),
          provider: featureConfig.platform,
          baseUrl: featureConfig.baseUrl,
          model: featureConfig.models?.[0],
          styleId,
          cinematographyProfileId: directorProject?.cinematographyProfileId || DEFAULT_CINEMATOGRAPHY_PROFILE_ID,
          promptLanguage,
        },
        (msg: string) => {
          console.log(`[ScriptView] Single Shot Calibration: ${msg}`);
        }
      );
      
      if (result.success) {
        setSingleShotCalibrationStatusInStore(projectId, shotId, 'completed');
        toast.success(`分镜校准完成！`);
      } else {
        throw new Error(result.error || '分镜校准失败');
      }
    } catch (error) {
      const err = error as Error;
      console.error("[ScriptView] Single shot calibration failed:", err);
      setSingleShotCalibrationStatusInStore(projectId, shotId, 'error');
      toast.error(`分镜校准失败: ${err.message}`);
    }
  }, [projectId, styleId, promptLanguage, shots, directorProject?.cinematographyProfileId, setSingleShotCalibrationStatusInStore]);

  // AI生成每集大纲
  const handleGenerateSynopses = useCallback(async () => {
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) {
      toast.error(getFeatureNotConfiguredMessage('script_analysis'));
      return;
    }
    
    setSynopsisStatus('generating');
    toast.info(`正在为 ${episodeRawScripts.length} 集生成大纲...`);
    
    try {
      const result = await generateEpisodeSynopses(
        projectId,
        {
          apiKey: featureConfig.allApiKeys.join(','),
          provider: featureConfig.platform,
          baseUrl: featureConfig.baseUrl,
          model: featureConfig.models?.[0],
        },
        (current, total, msg) => {
          console.log(`[ScriptView] Synopsis: ${msg}`);
        }
      );
      
      if (result.success) {
        setSynopsisStatus('completed');
        setMissingSynopsisCount(0);
        toast.success(`大纲生成完成！已为 ${result.generatedCount} 集生成大纲`);
      } else {
        setSynopsisStatus('error');
        const diagnosticText = formatSynopsisDiagnostics(result.diagnostics);
        toast.error(`大纲生成失败: ${result.error || '未生成任何结果'}${diagnosticText ? `；${diagnosticText}` : ''}`);
      }
    } catch (error) {
      const err = error as Error;
      console.error("[ScriptView] Synopsis generation failed:", err);
      setSynopsisStatus('error');
      toast.error(`大纲生成失败: ${err.message}`);
    }
  }, [projectId, episodeRawScripts.length]);

  // 手动触发 AI 角色校准（包含多阶段变体自动生成）
  // 注意：角色校准是独立步骤，不依赖视角分析，可随时根据最新数据执行
  const handleCalibrateCharacters = useCallback(async () => {
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) {
      toast.error(getFeatureNotConfiguredMessage('script_analysis'));
      return;
    }
    
    const background = scriptProject?.projectBackground;
    
    if (!background) {
      toast.error('缺少剧本背景信息');
      return;
    }
    
    // 检查 episodeRawScripts 是否存在
    if (!episodeRawScripts || episodeRawScripts.length === 0) {
      toast.error('缺少分集剧本数据，请重新导入剧本或使用新版导入功能');
      console.error('[handleCalibrateCharacters] episodeRawScripts 为空或不存在');
      return;
    }
    
    // 从分集剧本中重新提取所有角色（而不是使用当前 scriptData.characters）
    const rawCharacters = extractAllCharactersFromEpisodes(episodeRawScripts);
    
    if (rawCharacters.length === 0) {
      toast.error('未能从剧本中提取到角色');
      return;
    }
    
    console.log('[handleCalibrateCharacters] 开始校准:', {
      rawCharacterCount: rawCharacters.length,
      episodeCount: episodeRawScripts.length,
      hasBackground: !!background,
    });
    
    addSecondPass('characters');
    setScriptCalibrationState(projectId, {
      characterCalibrationStatus: 'calibrating',
      calibrationDialogOpen: false,
      pendingCalibrationCharacters: null,
      pendingFilteredCharacters: [],
    });
    toast.info(`正在 AI 校准 ${rawCharacters.length} 个原始角色...`);
    
    try {
      // === 第一步：AI 校准角色 ===
      // 保留上次校准的角色，防止 AI 每次结果不一致导致角色丢失
      const existingCalibrated = scriptData?.characters?.map(c => ({
        id: c.id,
        name: c.name,
        importance: (c.tags?.includes('protagonist') ? 'protagonist' :
                     c.tags?.includes('supporting') ? 'supporting' :
                     c.tags?.includes('minor') ? 'minor' : 'extra') as 'protagonist' | 'supporting' | 'minor' | 'extra',
        appearanceCount: 1,
        role: c.role,
        age: c.age,
        gender: c.gender,
        relationships: c.relationships,
        nameVariants: [c.name],
        visualPromptEn: c.visualPromptEn,
        visualPromptZh: c.visualPromptZh,
        identityAnchors: c.identityAnchors,
        negativePrompt: c.negativePrompt,
      })) || [];
      
      // 统一从服务映射获取配置，不需要手动传参
      const calibResult = await calibrateCharacters(
        rawCharacters,
        background,
        episodeRawScripts,
        { previousCharacters: existingCalibrated, promptLanguage, strictness: scriptProject?.calibrationStrictness || 'normal' }
      );
      
      // 转换并更新角色列表（保留原始数据）
      const sortedChars = sortByImportance(calibResult.characters);
      
      // 不再硬编码过滤，由 calibrator 根据严格度统一处理
      let newCharacters = convertToScriptCharacters(sortedChars, rawCharacters, promptLanguage);
      if (newCharacters.length === 0) {
        const currentProject = useScriptStore.getState().projects[projectId];
        const resolvedCalibrationCharacters = resolveSafeScriptCharacters([], {
          existingCharacters: currentProject?.scriptData?.characters,
          seriesMetaCharacters: currentProject?.seriesMeta?.characters,
          rawCharacters,
        });
        newCharacters = resolvedCalibrationCharacters.characters;
        console.warn(`[handleCalibrateCharacters] AI character calibration returned empty result, recovered characters from ${resolvedCalibrationCharacters.source}.`);
        toast.warning('AI 角色校准返回空结果，已回退到现有角色列表，请确认后保存');
      }
      
      console.log('[ScriptView] 角色校准结果:', calibResult.analysisNotes);
      
      // === 第二步：自动检测并生成多阶段角色 ===
      const totalEpisodes = episodeRawScripts.length;
      const multiStageHint = detectMultiStageHints(background.outline || '', totalEpisodes);
      
      console.log('[handleCalibrateCharacters] 多阶段检测结果:', multiStageHint);
      
      if (multiStageHint.suggestMultiStage) {
        toast.info('检测到多阶段角色线索，正在分析主角阶段变化...');
        setStageAnalysisStatus('analyzing');
        
        try {
          console.log('[handleCalibrateCharacters] 开始 AI 分析角色阶段...');
          // 统一从服务映射获取配置，不需要手动传参
          const analyses = await analyzeCharacterStages(
            background,
            newCharacters,
            totalEpisodes,
            promptLanguage
          );
          
          console.log('[handleCalibrateCharacters] AI 分析结果:', analyses);
          
          // 统计需要多阶段的角色
          const multiStageChars = analyses.filter(a => a.needsMultiStage);
          console.log('[handleCalibrateCharacters] 需要多阶段的角色:', multiStageChars.map(c => c.characterName));
          
          if (multiStageChars.length > 0) {
            // 为每个需要多阶段的角色创建阶段角色
            const newStageCharacters: import("@/types/script").ScriptCharacter[] = [];
            let stageCount = 0;
            
            for (const analysis of multiStageChars) {
              // 查找基础角色
              const baseCharIndex = newCharacters.findIndex(c => c.name === analysis.characterName);
              if (baseCharIndex === -1) {
                console.log(`[StageAnalysis] 找不到角色 ${analysis.characterName}，跳过`);
                continue;
              }
              const baseChar = newCharacters[baseCharIndex];
              
              // 为每个阶段创建独立的 ScriptCharacter
              const stageCharIds: string[] = [];
              for (let stageIdx = 0; stageIdx < analysis.stages.length; stageIdx++) {
                const stage = analysis.stages[stageIdx];
                // 使用索引确保 ID 唯一，避免不同角色的相同阶段名导致重复 key
                const stageCharId = `${baseChar.id}_stage_${stageIdx}_${stage.name.replace(/\s+/g, '_')}`;
                stageCharIds.push(stageCharId);
                
                // 创建阶段角色
                const stageChar: import("@/types/script").ScriptCharacter = {
                  id: stageCharId,
                  name: `${baseChar.name}（${stage.name}）`,
                  gender: baseChar.gender,
                  age: stage.ageDescription,
                  personality: baseChar.personality,
                  role: `${stage.stageDescription}\n\n原始角色背景：${baseChar.role || ''}`,
                  traits: baseChar.traits,
                  appearance: baseChar.appearance,
                  relationships: baseChar.relationships,
                  tags: [...(baseChar.tags || []), stage.name, '阶段角色'],
                  // 多阶段关联
                  baseCharacterId: baseChar.id,
                  stageInfo: {
                    stageName: stage.name,
                    episodeRange: stage.episodeRange,
                    ageDescription: stage.ageDescription,
                  },
                  consistencyElements: analysis.consistencyElements,
                  // 专业视觉提示词
                  visualPromptEn: promptLanguage === 'zh' ? undefined : [
                    analysis.consistencyElements.facialFeatures,
                    analysis.consistencyElements.bodyType,
                    analysis.consistencyElements.uniqueMarks,
                    stage.visualPromptEn,
                  ].filter(Boolean).join(', '),
                  visualPromptZh: promptLanguage === 'en' ? undefined : stage.visualPromptZh,
                  // === 继承基础角色的6层身份锚点 ===
                  identityAnchors: baseChar.identityAnchors,
                  negativePrompt: baseChar.negativePrompt,
                };
                
                newStageCharacters.push(stageChar);
                stageCount++;
              }
              
              // 更新基础角色的 stageCharacterIds，并标记为索引角色（不需要单独生成形象）
              newCharacters[baseCharIndex] = {
                ...baseChar,
                stageCharacterIds: stageCharIds,
                consistencyElements: analysis.consistencyElements,
                // 标记为父角色，不需要单独生成形象，只作为阶段角色的分组
                tags: [...(baseChar.tags || []).filter(t => t !== 'protagonist'), '父角色'],
                notes: `此角色有 ${stageCharIds.length} 个阶段版本，请分别为各阶段版本生成形象`,
              };
              
              console.log(`[StageAnalysis] 为角色 ${analysis.characterName} 创建了 ${analysis.stages.length} 个阶段角色`);
            }
            
            // 合并阶段角色到角色列表，阶段角色紧跟在其父角色后面
            const sortedCharacters: import("@/types/script").ScriptCharacter[] = [];
            for (const char of newCharacters) {
              sortedCharacters.push(char);
              // 如果这个角色有阶段角色，紧跟在后面添加
              if (char.stageCharacterIds && char.stageCharacterIds.length > 0) {
                const stageChars = newStageCharacters.filter(sc => sc.baseCharacterId === char.id);
                sortedCharacters.push(...stageChars);
              }
            }
            newCharacters = sortedCharacters;
            
            setStageAnalysisStatus('completed');
            setMultiStageHints(multiStageHint.hints);
            setSuggestMultiStage(false); // 已完成，不再提示
            
            toast.success(`多阶段角色创建完成！为 ${multiStageChars.length} 个角色创建了 ${stageCount} 个阶段角色`);
          } else {
            setStageAnalysisStatus('completed');
            console.log('[StageAnalysis] 没有角色需要多阶段形象');
          }
        } catch (stageErr) {
          console.error('[ScriptView] 多阶段分析失败:', stageErr);
          setStageAnalysisStatus('error');
          // 不阻止主流程，继续保存基础角色
        }
      }
      
      // === 第三步：保存到临时状态，打开确认弹窗 ===
      setScriptCalibrationState(projectId, {
        pendingCalibrationCharacters: newCharacters,
        pendingFilteredCharacters: calibResult.filteredCharacters || [],
        calibrationDialogOpen: true,
      });
      
      setCharacterCalibrationStatus('completed');
      removeSecondPass('characters');
      setCharacterCalibrationResult({
        filteredCount: calibResult.filteredCharacters.length,
        mergedCount: calibResult.mergeRecords.length,
        finalCount: newCharacters.length,
      });
      
      toast.info(`角色校准完成，共 ${newCharacters.length} 个角色，请确认结果`);
      
      if (calibResult.filteredWords.length > 0) {
        console.log('[ScriptView] 过滤的非角色词:', calibResult.filteredWords);
      }
      if (calibResult.mergeRecords.length > 0) {
        console.log('[ScriptView] 合并记录:', calibResult.mergeRecords);
      }
    } catch (error) {
      const err = error as Error;
      console.error('[ScriptView] 角色校准失败:', err);
      setCharacterCalibrationStatus('error');
      removeSecondPass('characters');
      toast.error(`角色校准失败: ${err.message}`);
    }
  }, [scriptData, scriptProject, episodeRawScripts, projectId, promptLanguage, setScriptData, viewpointAnalysisStatus, addSecondPass, removeSecondPass, setScriptCalibrationState]);

  // 确认角色校准结果
  const handleConfirmCalibration = useCallback((
    keptCharacters: import("@/types/script").ScriptCharacter[],
    filteredCharacters: FilteredCharacterRecord[]
  ) => {
    const currentProject = useScriptStore.getState().projects[projectId];
    const currentScriptData = currentProject?.scriptData;
    const safeCharacters = keptCharacters.length > 0
      ? keptCharacters
      : resolveSafeScriptCharacters([], {
          existingCharacters: currentProject?.scriptData?.characters,
          seriesMetaCharacters: currentProject?.seriesMeta?.characters,
        }).characters;
    if (currentScriptData) {
      setScriptData(projectId, {
        ...currentScriptData,
        characters: safeCharacters,
      });
      console.log('[handleConfirmCalibration] 已保存到 store，角色数:', safeCharacters.length);
    }
    setLastFilteredCharacters(projectId, filteredCharacters);
    setScriptCalibrationState(projectId, {
      calibrationDialogOpen: false,
      pendingCalibrationCharacters: null,
      pendingFilteredCharacters: [],
    });
    toast.success(`角色校准确认: ${safeCharacters.length} 个角色已保存`);
    
    // P2b: 校准回写 SeriesMeta
    try {
      const store = useScriptStore.getState();
      const meta = store.projects[projectId]?.seriesMeta;
      if (meta) {
        const updates = syncToSeriesMeta(meta, 'character', { characters: safeCharacters });
        if (Object.keys(updates).length > 0) {
          store.updateSeriesMeta(projectId, updates);
          console.log('[handleConfirmCalibration] SeriesMeta 角色回写完成');
        }
        // 重新生成元数据 MD
        const mdContent = exportProjectMetadata(projectId);
        store.setMetadataMarkdown(projectId, mdContent);
      }
    } catch (e) {
      console.warn('[handleConfirmCalibration] SeriesMeta 回写失败:', e);
    }
  }, [projectId, setScriptData, setLastFilteredCharacters, setScriptCalibrationState]);

  // 取消角色校准
  const handleCancelCalibration = useCallback(() => {
    setScriptCalibrationState(projectId, {
      calibrationDialogOpen: false,
      pendingCalibrationCharacters: null,
      pendingFilteredCharacters: [],
    });
    toast.info('已取消角色校准');
  }, [projectId, setScriptCalibrationState]);

  // 校准严格度变更
  const handleCalibrationStrictnessChange = useCallback((strictness: CalibrationStrictness) => {
    setCalibrationStrictness(projectId, strictness);
  }, [projectId, setCalibrationStrictness]);

  // 从被过滤列表恢复角色
  const handleRestoreFilteredCharacter = useCallback((characterName: string) => {
    const currentScriptData = useScriptStore.getState().projects[projectId]?.scriptData;
    if (!currentScriptData) return;
    
    const newChar: import("@/types/script").ScriptCharacter = {
      id: `char_restored_${Date.now()}`,
      name: characterName,
      tags: ['extra', 'restored'],
    };
    
    setScriptData(projectId, {
      ...currentScriptData,
      characters: [...currentScriptData.characters, newChar],
    });
    
    const current = useScriptStore.getState().projects[projectId]?.lastFilteredCharacters || [];
    setLastFilteredCharacters(projectId, current.filter(fc => fc.name !== characterName));
    toast.success(`已恢复角色: ${characterName}`);
  }, [projectId, setScriptData, setLastFilteredCharacters]);

  // 导入剧本后检测是否需要多阶段角色（仅用于显示提示）
  const handleAnalyzeCharacterStages = useCallback(async () => {
    // 已整合到 handleCalibrateCharacters 中，直接调用即可
    await handleCalibrateCharacters();
  }, [handleCalibrateCharacters]);

  // 导入剧本后检测是否需要多阶段角色
  useEffect(() => {
    if (importStatus === 'ready' && scriptProject?.projectBackground?.outline) {
      const result = detectMultiStageHints(
        scriptProject.projectBackground.outline,
        episodeRawScripts.length
      );
      setMultiStageHints(result.hints);
      setSuggestMultiStage(result.suggestMultiStage);
      
      if (result.suggestMultiStage) {
        console.log('[ScriptView] 检测到多阶段角色线索:', result.hints);
      }
    }
  }, [importStatus, scriptProject?.projectBackground?.outline, episodeRawScripts.length]);

  // Generate script from idea (创作模式)
  // AI分析用户输入，生成标准格式剧本，然后走导入流程
  const handleGenerateFromIdea = useCallback(async (idea: string) => {
    if (!idea.trim()) {
      toast.error("请输入故事创意");
      return;
    }

    // Use feature router to get script_analysis config
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) {
      toast.error(getFeatureNotConfiguredMessage('script_analysis'));
      return;
    }

    setParseStatus(projectId, "parsing");
    toast.info("正在根据创意生成剧本...");

    try {
      const allKeysString = featureConfig.allApiKeys.join(',');
      const provider = featureConfig.platform === 'zhipu' ? 'zhipu' : 'openai';
      const baseUrl = featureConfig.baseUrl?.replace(/\/+$/, '');
      const model = featureConfig.models?.[0];
      
      if (!baseUrl || !model) {
        toast.error('请先在设置中配置「剧本分析」的 Base URL 和模型');
        setParseStatus(projectId, "error", "缺少 Base URL 或模型配置");
        return;
      }

      console.log(`[ScriptView] Generating script from idea with ${featureConfig.allApiKeys.length} API keys`);

      // 第一步：AI 生成剧本文本（符合导入格式）
      const generatedScript = await generateScriptFromIdea(idea, {
        apiKey: allKeysString,
        provider: provider as string,
        baseUrl,
        model,
        language,
        targetDuration,
        sceneCount: sceneCount ? parseInt(sceneCount) : undefined,
        shotCount: shotCount ? parseInt(shotCount) : undefined,
        styleId,
      });

      // 保存生成的剧本到 rawScript（方便用户查看/编辑）
      setRawScript(projectId, generatedScript);
      setParseStatus(projectId, "idle");
      toast.success('剧本生成成功！正在自动导入...');

      // 第二步：自动调用导入流程（复用导入的所有后续逻辑）
      await handleImportFullScript(generatedScript);
      
    } catch (error) {
      const err = error as Error;
      console.error("[ScriptView] Script generation failed:", err);
      setParseStatus(projectId, "error", err.message);
      toast.error(`剧本生成失败: ${err.message}`);
    }
  }, [projectId, language, targetDuration, sceneCount, shotCount, styleId, setRawScript, setParseStatus, handleImportFullScript]);

  // Parse screenplay (AI解析)
  const handleParse = useCallback(async () => {
    if (!rawScript.trim()) {
      toast.error("请输入剧本内容");
      return;
    }

    // Use feature router to get script_analysis config (with multi-key support)
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) {
      toast.error(getFeatureNotConfiguredMessage('script_analysis'));
      return;
    }

    setParseStatus(projectId, "parsing");

    try {
      // Pass all API keys (comma-separated) for rotation
      const allKeysString = featureConfig.allApiKeys.join(',');
      const provider = featureConfig.platform === 'zhipu' ? 'zhipu' : 'openai';
      
      console.log(`[ScriptView] Parsing with ${featureConfig.allApiKeys.length} API keys`);

      const baseUrl = featureConfig.baseUrl?.replace(/\/+$/, '');
      const model = featureConfig.models?.[0];
      if (!baseUrl || !model) {
        toast.error('请先在设置中配置「剧本分析」的 Base URL 和模型');
        setParseStatus(projectId, "error", "缺少 Base URL 或模型配置");
        return;
      }

      const result = await parseScript(rawScript, {
        apiKey: allKeysString, // Pass all keys for rotation
        provider: provider as string,
        baseUrl,
        model,
        language,
        sceneCount: sceneCount ? parseInt(sceneCount) : undefined,
        shotCount: shotCount ? parseInt(shotCount) : undefined,
      });

      // 确保有episodes字段
      if (!result.episodes || result.episodes.length === 0) {
        result.episodes = [{
          id: "default",
          index: 1,
          title: result.title || "第1集",
          sceneIds: result.scenes.map((s) => s.id),
        }];
      }

      setScriptData(projectId, repairEpisodeSceneAssignments(result));
      setParseStatus(projectId, "ready");
      toast.success(
        `解析完成: ${result.characters.length} 角色, ${result.scenes.length} 场景`
      );

      // 自动生成分镜
      await handleGenerateShots(result);
    } catch (error) {
      const err = error as Error;
      console.error("[ScriptView] Parse failed:", err);
      setParseStatus(projectId, "error", err.message);
      toast.error(`解析失败: ${err.message}`);
    }
  }, [
    rawScript,
    language,
    sceneCount,
    shotCount,
    projectId,
    setParseStatus,
    setScriptData,
  ]);

  // Generate shot list with streaming updates
  const handleGenerateShots = useCallback(
    async (data?: typeof scriptData) => {
      const targetData = data || scriptData;
      if (!targetData) {
        return;
      }

      // Use feature router for script_analysis (shot generation uses same API)
      const featureConfig = getFeatureConfig('script_analysis');
      if (!featureConfig) {
        return;
      }

      setShotStatus(projectId, "generating");
      
      // Clear existing shots and prepare for streaming updates
      setShots(projectId, []);
      let accumulatedShots: import("@/types/script").Shot[] = [];

      try {
        // Pass all API keys for rotation
        const allKeysString = featureConfig.allApiKeys.join(',');
        const provider = featureConfig.platform === 'zhipu' ? 'zhipu' : 'openai';
        
        console.log(`[ScriptView] Generating shots with ${featureConfig.allApiKeys.length} API keys`);

        // Build character descriptions from library if available
        const characterDescriptions: Record<string, string> = {};
        targetData.characters.forEach((char) => {
          const libChar = allCharacters.find(
            (c) => c.name === char.name || c.name.includes(char.name)
          );
          if (libChar) {
            characterDescriptions[char.id] =
              libChar.visualTraits || libChar.description || "";
          }
        });

        // Streaming callback: update UI immediately when each scene completes
        const onShotsGenerated = (newShots: import("@/types/script").Shot[], sceneIndex: number) => {
          // 只补 index，**不要重写 id**。
          // 并发场景返回顺序不确定，按下标重编号会让同一个镜头在流式阶段和最终结果里
          // 拿到不同的 id —— 期间任何按 id 的记忆/写入都会串位或丢失。
          const reindexedShots = newShots.map((shot, idx) => ({
            ...shot,
            index: accumulatedShots.length + idx + 1,
          }));
          
          accumulatedShots = [...accumulatedShots, ...reindexedShots];
          
          // Update UI immediately
          setShots(projectId, [...accumulatedShots]);
          
          console.log(`[ScriptView] 场景 ${sceneIndex + 1} 完成，已生成 ${accumulatedShots.length} 个分镜`);
        };

        // Progress callback
        const onProgress = (completed: number, total: number) => {
          console.log(`[ScriptView] 进度: ${completed}/${total} 场景`);
        };

        const baseUrl = featureConfig.baseUrl?.replace(/\/+$/, '');
        const model = featureConfig.models?.[0];
        if (!baseUrl || !model) {
          toast.error('请先在设置中配置「剧本分析」的 Base URL 和模型');
          setShotStatus(projectId, "error", "缺少 Base URL 或模型配置");
          return;
        }

        const result = await generateShotList(
          targetData,
          {
            apiKey: allKeysString,
            provider: provider as string,
            baseUrl,
            model,
            targetDuration,
            styleId,
            characterDescriptions,
            shotCount: shotCount ? parseInt(shotCount) : undefined,
          },
          onProgress,
          onShotsGenerated // 流式回调
        );

        // Final update with all shots (in case streaming missed any)
        setShots(projectId, result);
        setShotStatus(projectId, "ready");
        toast.success(`生成完成: ${result.length} 个分镜`);
      } catch (error) {
        const err = error as Error;
        console.error("[ScriptView] Shot generation failed:", err);
        setShotStatus(projectId, "error", err.message);
        toast.error(`分镜生成失败: ${friendlyPlanningError(err.message)}`);
      }
    },
    [
      scriptData,
      targetDuration,
      styleId,
      shotCount,
      projectId,
      allCharacters,
      setShotStatus,
      setShots,
    ]
  );

  // 跳转到角色库（传递数据到生成控制台）
  const handleGoToCharacterLibrary = useCallback(
    (characterId: string) => {
      // 查找角色数据
      const character = scriptData?.characters.find((c) => c.id === characterId);
      if (!character) {
        setActiveTab("characters");
        toast.info("已跳转到角色库");
        return;
      }

      // 检查是否已关联角色库
      if (character.characterLibraryId) {
        // 已关联，直接跳转并选中
        selectLibraryCharacter(character.characterLibraryId);
        setActiveTab("characters");
        toast.info(`已跳转到角色库，选中「${character.name}」`);
        return;
      }

      // 传递角色数据到角色库生成控制台（包含世界级大师生成的视觉提示词）
      // 获取剧本元数据中的年代信息
      const background = scriptProject?.projectBackground;
      
      openQuickCharacterDrawer({
        name: character.name,
        gender: character.gender,
        age: character.age,
        personality: character.personality,
        role: character.role,
        traits: character.traits,
        skills: character.skills,
        keyActions: character.keyActions,
        appearance: character.appearance,
        relationships: character.relationships,
        tags: character.tags,
        notes: character.notes,
        styleId,
        // === 提示词语言偏好 ===
        promptLanguage: scriptProject?.promptLanguage || 'zh',
        // === 专业角色设计字段（世界级大师生成）===
        visualPromptEn: character.visualPromptEn,
        visualPromptZh: character.visualPromptZh,
        // === 6层身份锚点（角色一致性）===
        identityAnchors: character.identityAnchors,
        negativePrompt: character.negativePrompt,
        // === 多阶段角色支持 ===
        stageInfo: character.stageInfo,
        consistencyElements: character.consistencyElements,
        // === 年代信息（从剧本元数据传递）===
        storyYear: background?.storyStartYear,
        era: background?.era || background?.timelineSetting,
        // === 集作用域透传 ===
        sourceEpisodeIndex: activeEpisodeIndex ?? undefined,
        sourceEpisodeId: activeEpisodeId,
      });

      toast.success(`已就地打开「${character.name}」角色生成抽屉（无需离开剧本）`);
    },
    [scriptData, styleId, setActiveTab, selectLibraryCharacter, openQuickCharacterDrawer, activeEpisodeIndex, activeEpisodeId, scriptProject]
  );

  // 获取当前风格的 tokens（从统一风格库导入）
  const getStyleTokensLocal = useCallback((currentStyleId: string) => {
    return getStyleTokens(currentStyleId);
  }, []);

  // 跳转到场景库（使用 AI 分析的完整数据，或基础场景信息）
  const handleGoToSceneLibrary = useCallback(
    (sceneId: string) => {
      // 查找场景数据
      const scene = scriptData?.scenes.find((s) => s.id === sceneId);
      if (!scene) {
        setActiveTab("scenes");
        toast.info("已跳转到场景库");
        return;
      }

      const buildInput = {
        scene,
        shots,
        styleId,
        styleTokens: getStyleTokens(styleId),
        promptLanguage: scriptProject?.promptLanguage || 'zh' as const,
        sourceEpisodeIndex: activeEpisodeIndex ?? undefined,
        sourceEpisodeId: activeEpisodeId,
      };

      if (!scene.viewpoints || scene.viewpoints.length === 0) {
        // 【简单路径】无视角分析（创作模式或未校准），就地打开场景生成抽屉
        openQuickSceneDrawer(buildPendingSceneDataFromScriptScene(buildInput));
        toast.success(
          `已就地打开「${scene.name || scene.location}」场景生成抽屉（无需离开剧本）`
        );
        return;
      }

      // 【完整路径】有 AI 视角分析结果，构建联合图数据并就地打开抽屉
      try {
        const data = buildPendingSceneDataFromScriptScene(buildInput);
        console.log('[handleGoToSceneLibrary] 使用 AI 分析数据生成联合图:', {
          sceneId: scene.id,
          viewpointsCount: scene.viewpoints.length,
          pendingViewpointsCount: data.viewpoints?.length || 0,
          contactSheetPromptsCount: data.contactSheetPrompts?.length || 0,
        });
        openQuickSceneDrawer(data);
        toast.success(
          `已就地打开「${scene.name || scene.location}」场景生成抽屉\n` +
          `✔ ${scene.viewpoints.length} 个 AI 分析视角已加载`
        );
      } catch (err) {
        console.warn('[handleGoToSceneLibrary]', err);
        toast.warning((err as Error).message);
      }
    },
    [scriptData, styleId, setActiveTab, openQuickSceneDrawer, shots, activeEpisodeIndex, activeEpisodeId, scriptProject]
  );

  // 按集批量生成场景背景：将本集所有带视角数据的场景排入场景面板队列，自动串行执行
  const handleGenerateEpisodeSceneBackgrounds = useCallback(
    (episodeId: string) => {
      const episode = scriptData?.episodes.find((ep) => ep.id === episodeId);
      if (!episode) {
        toast.error('未找到该集数据');
        return;
      }

      // 场景条目缺失（如被删除）：可从原始剧本内容重新解析恢复。
      // 恢复后视角数据为空，需先「生成分镜」获得视角，再回来执行本功能。
      if ((episode.sceneIds || []).length === 0) {
        const rawEp = episodeRawScripts?.find(r => r.episodeIndex === episode.index);
        if (!rawEp?.rawContent || (rawEp.scenes || []).length === 0) {
          toast.warning('本集还没有场景。请先在右侧编辑本集剧本内容并解析场景。');
          return;
        }
        if (!confirm(
          `本集的场景条目已被删除。是否从剧本内容重新解析出 ${rawEp.scenes.length} 个场景？\n\n` +
          `注意：解析恢复的场景没有视角数据，恢复后请先点击「生成分镜」获得视角，再回来执行「生成本集场景背景」。`
        )) {
          return;
        }
        void (async () => {
          const result = await importSingleEpisodeContent(rawEp.rawContent, episode.index, projectId);
          if (result.success && result.sceneCount > 0) {
            toast.success(`已恢复 ${result.sceneCount} 个场景。下一步：点击「生成分镜」获得视角数据，再回来执行「生成本集场景背景」`);
          } else {
            toast.error(`场景恢复失败: ${result.error || '未知错误'}`);
          }
        })();
        return;
      }

      const styleTokens = getStyleTokens(styleId);
      const items: PendingSceneData[] = [];
      let skipped = 0;
      let failed = 0;

      for (const sceneId of episode.sceneIds || []) {
        const scene = scriptData?.scenes.find((s) => s.id === sceneId);
        if (!scene) continue;
        if (!scene.viewpoints || scene.viewpoints.length === 0) {
          skipped++;
          continue;
        }
        try {
          items.push(buildPendingSceneDataFromScriptScene({
            scene,
            shots,
            styleId,
            styleTokens,
            promptLanguage: scriptProject?.promptLanguage || 'zh' as const,
            sourceEpisodeIndex: episode.index,
            sourceEpisodeId: episode.id,
          }));
        } catch (err) {
          console.warn('[批量生成场景背景] 跳过场景:', err);
          failed++;
        }
      }

      if (items.length === 0) {
        toast.warning('本集没有可生成的场景（均缺少 AI 分析的视角数据）。请先在分镜流程中执行"AI 分析场景视角"。');
        return;
      }

      enqueuePendingScenes(items);
      setActiveTab('scenes');
      const parts = [`已排队 ${items.length} 个场景，将在场景面板自动串行生成`];
      if (skipped > 0) parts.push(`跳过 ${skipped} 个（缺视角数据）`);
      if (failed > 0) parts.push(`${failed} 个数据不完整`);
      toast.success(parts.join('；'));
    },
    [scriptData, styleId, shots, scriptProject, enqueuePendingScenes, setActiveTab, episodeRawScripts, projectId]
  );

  // 跳转到AI导演
  const handleGoToDirector = useCallback(
    (shotId: string) => {
      // 查找分镜数据
      const shot = shots.find((s) => s.id === shotId);
      if (!shot) {
        setActiveTab("director");
        toast.info("已跳转到AI导演");
        return;
      }

      // 查找场景信息
      const scene = scriptData?.scenes.find((s) => s.id === shot.sceneRefId);

      // 组合故事prompt: 场景 + 动作 + 对白
      const promptParts: string[] = [];
      if (scene) {
        promptParts.push(`场景：${scene.location || scene.name}`);
        if (scene.time) promptParts.push(`时间：${scene.time}`);
        if (scene.atmosphere) promptParts.push(`氛围：${scene.atmosphere}`);
      }
      if (shot.actionSummary) {
        promptParts.push(`\n动作：${shot.actionSummary}`);
      }
      if (shot.dialogue) {
        promptParts.push(`对白：「${shot.dialogue}」`);
      }

      const storyPrompt = promptParts.join("\n");

      // 传递数据并跳转 - 单个分镜 sceneCount=1
      goToDirectorWithData({
        storyPrompt,
        characterNames: shot.characterNames,
        sceneLocation: scene?.location,
        sceneTime: scene?.time,
        shotId,
        sceneCount: 1, // 单个分镜
        styleId, // 继承剧本的风格
        sourceType: 'shot',
        // === 集作用域透传 ===
        sourceEpisodeIndex: activeEpisodeIndex ?? undefined,
        sourceEpisodeId: activeEpisodeId,
      });

      toast.success("已跳转到AI导演，分镜内容已填充");
    },
    [shots, scriptData, styleId, goToDirectorWithData, setActiveTab, activeEpisodeIndex, activeEpisodeId]
  );

  // 从场景跳转到AI导演（整个场景的所有分镜）
  const handleGoToDirectorFromScene = useCallback(
    (sceneId: string) => {
      // 查找场景数据
      const scene = scriptData?.scenes.find((s) => s.id === sceneId);
      if (!scene) {
        setActiveTab("director");
        toast.info("已跳转到AI导演");
        return;
      }

      // 查找该场景下的所有分镜
      const sceneShots = shots.filter((s) => s.sceneRefId === sceneId);
      const shotCount = sceneShots.length || 1;

      // 组合故事prompt: 场景信息 + 所有分镜内容
      const promptParts: string[] = [];
      promptParts.push(`场景：${scene.location || scene.name}`);
      if (scene.time) promptParts.push(`时间：${scene.time}`);
      if (scene.atmosphere) promptParts.push(`氛围：${scene.atmosphere}`);

      if (sceneShots.length > 0) {
        promptParts.push(`\n--- 分镜列表 (${sceneShots.length}个) ---`);
        sceneShots.forEach((shot, idx) => {
          const shotDesc = [
            `\n[分镜${idx + 1}]`,
            shot.actionSummary ? `动作：${shot.actionSummary}` : null,
            shot.dialogue ? `对白：「${shot.dialogue}」` : null,
          ].filter(Boolean).join(" ");
          promptParts.push(shotDesc);
        });
      }

      const storyPrompt = promptParts.join("\n");

      // 收集所有分镜的角色
      const allCharacterNames = new Set<string>();
      sceneShots.forEach((shot) => {
        shot.characterNames?.forEach((name) => allCharacterNames.add(name));
      });

      // 传递数据并跳转 - 场景级别 sceneCount=分镜数
      goToDirectorWithData({
        storyPrompt,
        characterNames: Array.from(allCharacterNames),
        sceneLocation: scene.location,
        sceneTime: scene.time,
        sceneCount: shotCount,
        styleId,
        sourceType: 'scene',
        // === 集作用域透传 ===
        sourceEpisodeIndex: activeEpisodeIndex ?? undefined,
        sourceEpisodeId: activeEpisodeId,
      });

      toast.success(`已跳转到AI导演，场景「${scene.name || scene.location}」已填充 (${shotCount}个分镜)`);
    },
    [shots, scriptData, styleId, goToDirectorWithData, setActiveTab, activeEpisodeIndex, activeEpisodeId]
  );

  // CRUD handlers - 封装projectId
  // Episode 使用 Bundle 版本（同步 episodeRawScripts）
  const handleAddEpisodeBundle = useCallback((title: string, synopsis: string) => {
    addEpisodeBundle(projectId, title, synopsis);
  }, [projectId, addEpisodeBundle]);

  const handleUpdateEpisodeBundle = useCallback((episodeIndex: number, updates: { title?: string; synopsis?: string }) => {
    updateEpisodeBundle(projectId, episodeIndex, updates);
  }, [projectId, updateEpisodeBundle]);

  const handleDeleteEpisodeBundle = useCallback((episodeIndex: number) => {
    deleteEpisodeBundle(projectId, episodeIndex);
    // 清除选中状态（如果删除的是当前选中集）
    const ep = scriptData?.episodes?.find(e => e.index === episodeIndex);
    if (ep && selectedItemId === ep.id) {
      setSelectedItemId(null);
      setSelectedItemType(null);
    }
  }, [projectId, deleteEpisodeBundle, scriptData?.episodes, selectedItemId]);

  const handleAddScene = useCallback((scene: import("@/types/script").ScriptScene, episodeId?: string) => {
    addScene(projectId, scene, episodeId);
  }, [projectId, addScene]);

  const handleUpdateScene = useCallback((id: string, updates: Partial<import("@/types/script").ScriptScene>) => {
    updateScene(projectId, id, updates);
  }, [projectId, updateScene]);

  const handleDeleteScene = useCallback((id: string) => {
    deleteScene(projectId, id);
    if (selectedItemId === id) {
      setSelectedItemId(null);
      setSelectedItemType(null);
    }
  }, [projectId, deleteScene, selectedItemId]);

  const handleAddCharacter = useCallback((character: import("@/types/script").ScriptCharacter) => {
    addCharacter(projectId, character);
  }, [projectId, addCharacter]);

  const handleUpdateCharacter = useCallback((id: string, updates: Partial<import("@/types/script").ScriptCharacter>) => {
    updateCharacter(projectId, id, updates);
  }, [projectId, updateCharacter]);

  const handleDeleteCharacter = useCallback((id: string) => {
    deleteCharacter(projectId, id);
    if (selectedItemId === id) {
      setSelectedItemId(null);
      setSelectedItemType(null);
    }
  }, [projectId, deleteCharacter, selectedItemId]);

  const handleUpdateShot = useCallback((id: string, updates: Partial<import("@/types/script").Shot>) => {
    updateShot(projectId, id, updates);
  }, [projectId, updateShot]);

  const handleDeleteShot = useCallback((id: string) => {
    deleteShot(projectId, id);
    if (selectedItemId === id) {
      setSelectedItemId(null);
      setSelectedItemType(null);
    }
  }, [projectId, deleteShot, selectedItemId]);

  // AI 角色查找回调
  const handleAIFindCharacter = useCallback(async (query: string) => {
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) {
      return {
        found: false,
        name: '',
        message: '请先配置 AI 接口',
      };
    }
    
    const background = scriptProject?.projectBackground;
    if (!background) {
      return {
        found: false,
        name: '',
        message: '请先导入剧本',
      };
    }
    
    const existingCharacters = scriptData?.characters || [];
    
    try {
      const result = await findCharacterByDescription(
        query,
        background,
        episodeRawScripts,
        existingCharacters,
        {
          apiKey: featureConfig.allApiKeys.join(','),
          provider: featureConfig.platform as string,
          baseUrl: featureConfig.baseUrl,
        }
      );
      
      return {
        found: result.found,
        name: result.name,
        message: result.message,
        character: result.character,
      };
    } catch (error) {
      console.error('[handleAIFindCharacter] 错误:', error);
      return {
        found: false,
        name: '',
        message: '查找失败，请重试',
      };
    }
  }, [scriptProject?.projectBackground, episodeRawScripts, scriptData?.characters]);

  // AI 场景查找回调
  const handleAIFindScene = useCallback(async (query: string) => {
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) {
      return {
        found: false,
        message: '请先配置 AI 接口',
      };
    }
    
    const background = scriptProject?.projectBackground;
    if (!background) {
      return {
        found: false,
        message: '请先导入剧本',
      };
    }
    
    const existingScenes = scriptData?.scenes || [];
    
    try {
      const result = await findSceneByDescription(
        query,
        background,
        episodeRawScripts,
        existingScenes,
        {
          apiKey: featureConfig.allApiKeys.join(','),
          provider: featureConfig.platform as string,
          baseUrl: featureConfig.baseUrl,
        }
      );
      
      return {
        found: result.found,
        message: result.message,
        scene: result.scene,
      };
    } catch (error) {
      console.error('[handleAIFindScene] 错误:', error);
      return {
        found: false,
        message: '查找失败，请重试',
      };
    }
  }, [scriptProject?.projectBackground, episodeRawScripts, scriptData?.scenes]);

  // AI 场景校准（全局）
  const handleCalibrateScenes = useCallback(async () => {
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) {
      toast.error(getFeatureNotConfiguredMessage('script_analysis'));
      return;
    }
    
    const background = scriptProject?.projectBackground;
    if (!background) {
      toast.error('请先导入剧本');
      return;
    }
    
    if (!episodeRawScripts || episodeRawScripts.length === 0) {
      toast.error('缺少分集剧本数据');
      return;
    }
    
    const currentScenes = scriptData?.scenes || [];
    
    addSecondPass('scenes');
    setSceneCalibrationStatus('calibrating');
    toast.info(`正在 AI 校准 ${currentScenes.length} 个场景...`);
    
    try {
      const result = await calibrateScenes(
        currentScenes,
        background,
        episodeRawScripts,
        {
          apiKey: featureConfig.allApiKeys.join(','),
          provider: featureConfig.platform as string,
          baseUrl: featureConfig.baseUrl,
          promptLanguage,
          onProgress: (current, total, message) => {
            console.log(`[ScriptView] 场景校准 ${current}/${total}: ${message}`);
          },
        }
      );
      
      // 【轻量级模式】只更新美术设计字段
      // calibrateScenes 已经按 currentScenes 的顺序返回，只需合并美术字段
      const newScenes = currentScenes.map((orig, i) => {
        // 找到校准结果中对应的场景
        const calibrated = result.scenes.find(cs => cs.id === orig.id);
        
        if (!calibrated) {
          console.log(`[handleCalibrateScenes] 场景 #${i + 1} "${orig.name}" 未找到校准结果，保持原样`);
          return orig;
        }
        
        // 【关键】只更新美术设计字段，保留所有原有数据（包括 viewpoints）
        const nextVisualPromptZh = calibrated.visualPromptZh || orig.visualPrompt;
        const nextVisualPromptEn = calibrated.visualPromptEn || orig.visualPromptEn;
        return {
          ...orig,  // 保留所有原有字段（id, name, location, viewpoints, sceneIds 等）
          // 只更新美术设计字段
          architectureStyle: calibrated.architectureStyle || orig.architectureStyle,
          lightingDesign: calibrated.lightingDesign || orig.lightingDesign,
          colorPalette: calibrated.colorPalette || orig.colorPalette,
          keyProps: calibrated.keyProps || orig.keyProps,
          spatialLayout: calibrated.spatialLayout || orig.spatialLayout,
          eraDetails: calibrated.eraDetails || orig.eraDetails,
          atmosphere: calibrated.atmosphere || orig.atmosphere,
          importance: calibrated.importance || (orig as any).importance || 'secondary',
          // 视觉提示词
          visualPrompt: promptLanguage === 'en' ? undefined : nextVisualPromptZh,
          visualPromptEn: promptLanguage === 'zh' ? undefined : nextVisualPromptEn,
          // viewpoints 保持不变（已通过 ...orig 保留）
        };
      });
      
      console.log('[handleCalibrateScenes] 轻量级校准完成：场景数保持', newScenes.length, '，顺序不变');
      
      // 更新 scriptData（不需要更新 episodes 和 shots，因为 sceneId 不变）
      if (scriptData) {
        const repairedScriptData = repairEpisodeSceneAssignments({
          ...scriptData,
          scenes: newScenes,
        });
        setScriptData(projectId, repairedScriptData);
      }
      
      setSceneCalibrationStatus('completed');
      removeSecondPass('scenes');
      toast.success(`场景校准完成！${result.analysisNotes}`);
      
      // P2b: 场景校准回写 SeriesMeta
      try {
        const store = useScriptStore.getState();
        const meta = store.projects[projectId]?.seriesMeta;
        if (meta) {
          const updates = syncToSeriesMeta(meta, 'scene', { scenes: newScenes });
          if (Object.keys(updates).length > 0) {
            store.updateSeriesMeta(projectId, updates);
            console.log('[handleCalibrateScenes] SeriesMeta 场景回写完成');
          }
          const mdContent = exportProjectMetadata(projectId);
          store.setMetadataMarkdown(projectId, mdContent);
        }
      } catch (e) {
        console.warn('[handleCalibrateScenes] SeriesMeta 回写失败:', e);
      }
      
      // 显示合并建议（不自动执行）
      if (result.mergeRecords.length > 0) {
        console.log('[handleCalibrateScenes] 合并建议:', result.mergeRecords);
        toast.info(`发现 ${result.mergeRecords.length} 个合并建议，请在控制台查看`);
      }
    } catch (error) {
      const err = error as Error;
      console.error('[handleCalibrateScenes] 校准失败:', err);
      setSceneCalibrationStatus('error');
      removeSecondPass('scenes');
      toast.error(`场景校准失败: ${err.message}`);
    }
  }, [scriptProject?.projectBackground, episodeRawScripts, scriptData, projectId, promptLanguage, setScriptData, addSecondPass, removeSecondPass]);

  // AI 场景校准（单集）
  const handleCalibrateEpisodeScenes = useCallback(async (episodeIndex: number) => {
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) {
      toast.error(getFeatureNotConfiguredMessage('script_analysis'));
      return;
    }
    
    const background = scriptProject?.projectBackground;
    if (!background) {
      toast.error('请先导入剧本');
      return;
    }
    
    const currentScenes = scriptData?.scenes || [];
    
    addSecondPass('scenes');
    setSceneCalibrationStatus('calibrating');
    toast.info(`正在 AI 校准第 ${episodeIndex} 集的场景...`);
    
    try {
      const result = await calibrateEpisodeScenes(
        episodeIndex,
        currentScenes,
        background,
        episodeRawScripts,
        {
          apiKey: featureConfig.allApiKeys.join(','),
          provider: featureConfig.platform as string,
          baseUrl: featureConfig.baseUrl,
          promptLanguage,
          onProgress: (current, total, message) => {
            console.log(`[ScriptView] 第${episodeIndex}集场景校准 ${current}/${total}: ${message}`);
          },
        }
      );
      
      // 转换并更新场景列表
      const newCalibratedScenes = convertToScriptScenes(result.scenes, currentScenes, promptLanguage);
      
      // 合并：保留其他集的场景，替换该集的场景
      const calibratedIds = new Set(newCalibratedScenes.map(s => s.id));
      const otherScenes = currentScenes.filter(s => !calibratedIds.has(s.id));
      const mergedScenes = [...otherScenes, ...newCalibratedScenes];
      
      if (scriptData) {
        const repairedScriptData = repairEpisodeSceneAssignments({
          ...scriptData,
          scenes: mergedScenes,
        });
        setScriptData(projectId, repairedScriptData);
      }
      
      setSceneCalibrationStatus('completed');
      removeSecondPass('scenes');
      toast.success(`第 ${episodeIndex} 集场景校准完成！`);
    } catch (error) {
      const err = error as Error;
      console.error('[handleCalibrateEpisodeScenes] 校准失败:', err);
      setSceneCalibrationStatus('error');
      removeSecondPass('scenes');
      toast.error(`场景校准失败: ${err.message}`);
    }
  }, [scriptProject?.projectBackground, episodeRawScripts, scriptData, projectId, promptLanguage, setScriptData, addSecondPass, removeSecondPass]);

  // 预告片生成
  const handleGenerateTrailer = useCallback(async (duration: TrailerDuration) => {
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) {
      toast.error(getFeatureNotConfiguredMessage('script_analysis'));
      return;
    }
    
    if (shots.length === 0) {
      toast.error('请先生成分镜');
      return;
    }
    
    const background = scriptProject?.projectBackground || null;
    
    // 设置生成状态
    setTrailerConfig({
      duration,
      shotIds: [],
      status: 'generating',
      generatedAt: undefined,
      error: undefined,
    });
    
    toast.info(`正在 AI 挑选 ${duration} 秒预告片分镜...`);
    
    try {
      const result = await selectTrailerShots(
        shots,
        background,
        duration,
        {
          apiKey: featureConfig.allApiKeys.join(','),
          provider: featureConfig.platform as string,
          baseUrl: featureConfig.baseUrl,
        }
      );
      
      if (result.success) {
        // 计算新分镜的起始 ID
        // 重要：必须使用 directorProject 的最新快照，而不是 useCallback 缓存的值
        const latestSplitScenes = directorProject?.splitScenes || [];
        const startId = latestSplitScenes.length > 0 
          ? Math.max(...latestSplitScenes.map(s => s.id)) + 1 
          : 1;
        
        console.log('[handleGenerateTrailer] startId calculation:', {
          latestSplitScenesLength: latestSplitScenes.length,
          latestIds: latestSplitScenes.map(s => s.id),
          calculatedStartId: startId,
        });
        
        // 将挑选的 Shot 转换为 addScenesFromScript 需要的格式，并追加到 splitScenes
        const scenesToAdd = result.selectedShots.map((shot, idx) => ({
          promptZh: shot.visualDescription || shot.actionSummary || `预告片分镜`,
          promptEn: shot.imagePrompt || shot.visualPrompt || '',
          imagePrompt: shot.imagePrompt || shot.visualPrompt || '',
          imagePromptZh: shot.imagePromptZh || shot.visualDescription || '',
          videoPrompt: shot.videoPrompt || '',
          videoPromptZh: shot.videoPromptZh || shot.actionSummary || '',
          endFramePrompt: shot.endFramePrompt || '',
          endFramePromptZh: shot.endFramePromptZh || '',
          needsEndFrame: shot.needsEndFrame || false,
          promptTimeline: shot.promptTimeline,
          shotSize: shot.shotSize as any || null,
          duration: shot.duration || 5,
          ambientSound: shot.ambientSound || '',
          soundEffectText: shot.soundEffect || '',
          dialogue: shot.dialogue || '',
          actionSummary: shot.actionSummary || '',
          cameraMovement: shot.cameraMovement || '',
          sceneName: `预告片 #${idx + 1}`,
          sceneLocation: '',
          // 叙事驱动字段
          narrativeFunction: (shot as any).narrativeFunction || '',
          shotPurpose: (shot as any).shotPurpose || '',
          visualFocus: (shot as any).visualFocus || '',
          cameraPosition: (shot as any).cameraPosition || '',
          characterBlocking: (shot as any).characterBlocking || '',
          rhythm: (shot as any).rhythm || '',
          visualDescription: shot.visualDescription || '',
          // 拍摄控制（灯光/焦点/器材/特效/速度）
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
        }));
        
        // 追加到 splitScenes
        addScenesFromScript(scenesToAdd);
        
        // 保存原始 Shot 的 ID（用于剧本面板显示）
        const originalShotIds = result.selectedShots.map(s => s.id);
        
        console.log('[handleGenerateTrailer] originalShotIds:', originalShotIds);
        
        // 更新 trailerConfig，保存原始 Shot ID
        setTrailerConfig({
          duration,
          shotIds: originalShotIds,
          status: 'completed',
          generatedAt: Date.now(),
          error: result.error,
        });
        
        toast.success(`已挑选 ${result.selectedShots.length} 个分镜用于预告片，可在 AI 导演面板编辑`);
        if (result.error) {
          toast.warning(result.error);
        }
      } else {
        setTrailerConfig({
          duration,
          shotIds: [],
          status: 'error',
          generatedAt: undefined,
          error: result.error || '挑选失败',
        });
        toast.error(result.error || '预告片生成失败');
      }
    } catch (error) {
      const err = error as Error;
      console.error('[handleGenerateTrailer] 失败:', err);
      setTrailerConfig({
        duration,
        shotIds: [],
        status: 'error',
        generatedAt: undefined,
        error: err.message,
      });
      toast.error(`预告片生成失败: ${err.message}`);
    }
  }, [shots, scriptProject?.projectBackground, setTrailerConfig, addScenesFromScript, directorProject]);
  
  // 清除预告片
  const handleClearTrailer = useCallback(() => {
    clearTrailer();
    toast.success('预告片已清除');
  }, [clearTrailer]);
  
  // 获取预告片 API 配置
  const trailerApiOptions = useCallback((): TrailerGenerationOptions | null => {
    const featureConfig = getFeatureConfig('script_analysis');
    if (!featureConfig) return null;
    return {
      apiKey: featureConfig.allApiKeys.join(','),
      provider: featureConfig.platform as string,
      baseUrl: featureConfig.baseUrl,
    };
  }, []);

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="p-3 pb-2 bg-panel border-b">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-sm flex items-center gap-2">
            <FileText className="h-4 w-4" />
            剧本编辑
          </h2>
          <span className="text-xs text-muted-foreground">
            {parseStatus === "parsing"
              ? "解析中..."
              : scriptProject?.shotStatus === "generating"
              ? "分镜生成中..."
              : parseStatus === "ready" && scriptData
              ? `${scriptData.title}`
              : ""}
          </span>
          <button
            className="inline-flex h-7 items-center gap-1 rounded border border-primary/40 bg-primary/10 px-2.5 text-xs font-medium text-primary hover:bg-primary/20 transition-colors disabled:opacity-40"
            disabled={!scriptData}
            onClick={() => setCalibrationPipelineOpen(true)}
            title="按顺序一键串行执行：二次检查 → AI场景校准 → AI分镜校准 → AI角色校准"
          >
            <Sparkles className="h-3.5 w-3.5" />
            一键校准
          </button>
          <PlanningProfileDialog />
          <Select value={planningMode} onValueChange={value => setPlanningMode(value as typeof planningMode)}>
            <SelectTrigger className="h-7 w-28 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ai-plan-with-review">AI 规划</SelectItem>
              <SelectItem value="ai-plan">AI 草案</SelectItem>
              <SelectItem value="legacy">规则 fallback</SelectItem>
            </SelectContent>
          </Select>
          <Dialog>
            <DialogTrigger asChild>
              <button className="inline-flex h-7 items-center gap-1 border px-2 text-xs hover:bg-muted" title="小说与章节">
                <BookOpen className="h-3.5 w-3.5" />小说
              </button>
            </DialogTrigger>
            <DialogContent className="flex h-[78vh] max-w-3xl flex-col">
              <DialogHeader><DialogTitle>小说、章节与事件</DialogTitle></DialogHeader>
              <NovelWorkspace projectId={projectId} />
            </DialogContent>
          </Dialog>
          <Dialog>
            <DialogTrigger asChild>
              <button className="inline-flex h-7 items-center gap-1 border px-2 text-xs hover:bg-muted" title="项目 AI 记忆">
                <Brain className="h-3.5 w-3.5" />记忆
              </button>
            </DialogTrigger>
            <DialogContent className="flex h-[72vh] max-w-2xl flex-col">
              <DialogHeader><DialogTitle>项目结构化记忆</DialogTitle></DialogHeader>
              <MemoryWorkspace projectId={projectId} />
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* 三栏布局 */}
      <ResizablePanelGroup direction="horizontal" className="flex-1">
        {/* 左栏：剧本输入 */}
        <ResizablePanel defaultSize={30} minSize={20}>
          <ScriptInput
            rawScript={effectiveRawScript}
            language={language}
            targetDuration={targetDuration}
            styleId={styleId}
            sceneCount={sceneCount}
            shotCount={shotCount}
            parseStatus={parseStatus}
            parseError={parseError}
            chatConfigured={chatConfigured}
            onRawScriptChange={activeEpisodeIndex != null
              ? (v) => updateEpisodeRawScript(projectId, activeEpisodeIndex, { rawContent: v })
              : (v) => setRawScript(projectId, v)}
            onLanguageChange={(v) => setLanguage(projectId, v)}
            onDurationChange={(v) => setTargetDuration(projectId, v)}
            onStyleChange={(v) => setStyleId(projectId, v)}
            onSceneCountChange={(v) => setSceneCount(projectId, v === "auto" ? undefined : v)}
            onShotCountChange={(v) => setShotCount(projectId, v === "auto" ? undefined : v)}
            onParse={handleParse}
            onGenerateFromIdea={handleGenerateFromIdea}
            onImportFullScript={handleImportFullScript}
            importStatus={importStatus}
            importError={importError}
            onCalibrate={handleCalibrate}
            calibrationStatus={calibrationStatus}
            missingTitleCount={missingTitleCount}
            onGenerateSynopses={handleGenerateSynopses}
            synopsisStatus={synopsisStatus}
            missingSynopsisCount={missingSynopsisCount}
            viewpointAnalysisStatus={viewpointAnalysisStatus}
            characterCalibrationStatus={characterCalibrationStatus}
            sceneCalibrationStatus={sceneCalibrationStatus}
            secondPassTypes={secondPassTypes}
            promptLanguage={promptLanguage}
            onPromptLanguageChange={(v) => setPromptLanguage(projectId, v)}
          />
        </ResizablePanel>

        <ResizableHandle />

        {/* 中间栏：层级结构 */}
        <ResizablePanel defaultSize={40} minSize={25}>
          <EpisodeTree
            scriptData={scriptData}
            shots={shots}
            shotStatus={scriptProject?.shotStatus}
            selectedItemId={selectedItemId}
            selectedItemType={selectedItemType}
            onSelectItem={handleSelectItem}
            onAddEpisodeBundle={handleAddEpisodeBundle}
            onUpdateEpisodeBundle={handleUpdateEpisodeBundle}
            onDeleteEpisodeBundle={handleDeleteEpisodeBundle}
            onAddScene={handleAddScene}
            onUpdateScene={handleUpdateScene}
            onDeleteScene={handleDeleteScene}
            onAddCharacter={handleAddCharacter}
            onUpdateCharacter={handleUpdateCharacter}
            onDeleteCharacter={handleDeleteCharacter}
            onDeleteShot={handleDeleteShot}
            onGenerateEpisodeShots={handleGenerateEpisodeShots}
            onRegenerateAllShots={handleRegenerateAllShots}
            episodeGenerationStatus={episodeGenerationStatus}
            onCalibrateShots={handleCalibrateShots}
            onCalibrateScenesShots={handleCalibrateScenesShots}
            onCalibrateCharacters={handleCalibrateCharacters}
            characterCalibrationStatus={characterCalibrationStatus}
            // AI 角色查找相关
            projectBackground={scriptProject?.projectBackground ?? undefined}
            episodeRawScripts={episodeRawScripts}
            onAIFindCharacter={scriptProject?.projectBackground ? handleAIFindCharacter : undefined}
            // AI 场景查找相关
            onAIFindScene={scriptProject?.projectBackground ? handleAIFindScene : undefined}
            // 场景校准相关
            onCalibrateScenes={scriptProject?.projectBackground ? handleCalibrateScenes : undefined}
            onCalibrateEpisodeScenes={scriptProject?.projectBackground ? handleCalibrateEpisodeScenes : undefined}
            onGenerateEpisodeSceneBackgrounds={handleGenerateEpisodeSceneBackgrounds}
            sceneCalibrationStatus={sceneCalibrationStatus}
            // 预告片相关
            trailerConfig={trailerConfig}
            onGenerateTrailer={handleGenerateTrailer}
            onClearTrailer={handleClearTrailer}
            trailerApiOptions={trailerApiOptions()}
            // 单个分镜校准
            onCalibrateSingleShot={handleCalibrateSingleShot}
            singleShotCalibrationStatus={singleShotCalibrationStatus}
            // 校准严格度相关
            calibrationStrictness={scriptProject?.calibrationStrictness || 'normal'}
            onCalibrationStrictnessChange={handleCalibrationStrictnessChange}
            lastFilteredCharacters={scriptProject?.lastFilteredCharacters || []}
            onRestoreFilteredCharacter={handleRestoreFilteredCharacter}
            // 校准确认弹窗
            calibrationDialogOpen={calibrationDialogOpen}
            pendingCalibrationCharacters={pendingCalibrationCharacters}
            pendingFilteredCharacters={pendingFilteredCharacters}
            onConfirmCalibration={handleConfirmCalibration}
            onCancelCalibration={handleCancelCalibration}
          />
        </ResizablePanel>

        <ResizableHandle />

        {/* 右栏：属性面板 */}
        <ResizablePanel defaultSize={30} minSize={20}>
          <PropertyPanel
            selectedItemId={selectedItemId}
            selectedItemType={selectedItemType}
            character={selectedCharacter}
            scene={selectedScene}
            shot={selectedShot}
            episode={selectedEpisode}
            episodeShots={selectedEpisodeShots}
            sceneShots={selectedSceneShots}
            onGoToCharacterLibrary={handleGoToCharacterLibrary}
            onGoToSceneLibrary={handleGoToSceneLibrary}
            onGoToDirector={handleGoToDirector}
            onGoToDirectorFromScene={handleGoToDirectorFromScene}
            onGenerateEpisodeShots={handleGenerateEpisodeShots}
            onCalibrateShots={handleCalibrateShots}
            onUpdateCharacter={handleUpdateCharacter}
            onUpdateScene={handleUpdateScene}
            onUpdateShot={handleUpdateShot}
            onDeleteCharacter={handleDeleteCharacter}
            onDeleteScene={handleDeleteScene}
            onDeleteShot={handleDeleteShot}
            // 角色阶段分析
            onAnalyzeCharacterStages={handleAnalyzeCharacterStages}
            stageAnalysisStatus={stageAnalysisStatus}
            suggestMultiStage={suggestMultiStage}
            multiStageHints={multiStageHints}
          />
        </ResizablePanel>
      </ResizablePanelGroup>

      <ShotPlanPreviewDialog
        open={previewOpen}
        run={previewRun}
        existingShotCount={previewRun ? shots.filter(shot => shot.episodeId === scriptData?.episodes.find(episode => episode.index === previewRun.episodeIndex)?.id).length : 0}
        onOpenChange={setPreviewOpen}
        onApprove={handleApproveShotPlan}
        onExpandPrompts={handleExpandPreviewPrompts}
        onRefineScene={handleRefinePreviewScene}
        onRefineShot={handleRefinePreviewShot}
      />

      <CalibrationPipelineDialog
        open={calibrationPipelineOpen}
        onOpenChange={setCalibrationPipelineOpen}
        hasScript={Boolean(scriptData)}
        hasProjectBackground={Boolean(scriptProject?.projectBackground)}
        episodeIndicesWithShots={
          scriptData?.episodes
            ?.filter((ep) => {
              const epSceneIds = new Set(ep.sceneIds || []);
              return shots.some((sh) => epSceneIds.has(sh.sceneRefId) || sh.episodeId === ep.id);
            })
            .map((ep) => ep.index) || []
        }
        onRunSecondPass={handleCalibrate}
        onRunSceneCalibration={scriptProject?.projectBackground ? handleCalibrateScenes : undefined}
        onRunShotCalibration={handleCalibrateShots}
        onRunCharacterCalibration={handleCalibrateCharacters}
        onGoNextStep={() => setActiveTab("characters")}
      />

      {/* 结构补全覆盖确认弹窗 */}
      <AlertDialog open={structureOverwriteConfirmOpen} onOpenChange={setStructureOverwriteConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>覆盖现有场景结构？</AlertDialogTitle>
            <AlertDialogDescription>
              该集已有场景数据，重新解析将替换现有场景并清理对应分镜。确认继续？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => handleStructureCompletion()}>
              确认覆盖
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
