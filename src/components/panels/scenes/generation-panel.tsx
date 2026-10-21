// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * Scene Generation Panel - Left column
 * Scene creation controls: name, location, time, atmosphere, style, generate
 */

import { useState, useEffect, useMemo, useRef } from "react";
import {
  useSceneStore,
  type Scene,
  TIME_PRESETS,
  ATMOSPHERE_PRESETS,
} from "@/stores/scene-store";
import { useMediaPanelStore } from "@/stores/media-panel-store";
import { useScriptStore, useActiveScriptProject } from "@/stores/script-store";
import type { PromptLanguage } from "@/types/script";
import { useProjectStore } from "@/stores/project-store";
import { useMediaStore } from "@/stores/media-store";
import { getSceneImageFeatureConfig, getSceneImageNotConfiguredMessage } from "@/lib/ai/feature-router";
import { generateSceneImage as generateSceneImageAPI, submitGridImageRequest, checkResolutionSupport } from "@/lib/ai/image-generator";
import { generateContactSheetPrompt, generateMultiPageContactSheetData, type SceneViewpoint } from "@/lib/script/scene-viewpoint-generator";
import type { PendingViewpointData, ContactSheetPromptSet } from "@/stores/media-panel-store";
import { splitStoryboardImage } from "@/lib/storyboard/image-splitter";
import { ensureEnvironmentOnlyPrompt } from "@/lib/scene/environment-prompt";
import { saveImageToLocal, readImageAsBase64 } from "@/lib/image-storage";
import { regenerateImageHd } from "@/lib/scene/hd-regeneration";
import { generateViewpointImages, buildViewpointPromptForViewpoint, type ViewpointLike, type ViewpointSceneLike } from "@/lib/scene/viewpoint-image-generator";
import { retryFailedViewpoints, regenerateViewpoints } from "@/lib/scene/retry-failed-viewpoints";
import { findShotsForLibraryScene } from "@/lib/scene/script-scene-link";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SelectSeparator,
  SelectGroup,
  SelectLabel,
} from "@/components/ui/select";
import { 
  Loader2,
  MapPin,
  Plus,
  Check,
  RotateCcw,
  Grid3X3,
  Upload,
  Scissors,
  Copy,
  Image as ImageIcon,
  Box,
  LayoutGrid,
  ImagePlus,
  X,
  Wand2,
  CheckSquare,
  Square,
  FileText,
} from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { toast } from "sonner";
import { StylePicker } from "@/components/ui/style-picker";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { 
  VISUAL_STYLE_PRESETS, 
  STYLE_CATEGORIES,
  getStyleById, 
  getStylePrompt, 
  DEFAULT_STYLE_ID,
  type VisualStyleId 
} from "@/lib/constants/visual-styles";

interface GenerationPanelProps {
  selectedScene: Scene | null;
  onSceneCreated?: (id: string) => void;
}

/**
 * 逐视角独立生图的**默认**分辨率。
 * 实测（2026-09-25）该中转站的 gpt-image-2 会如实返回 2048x1152（真 2K），
 * 所以默认给 2K；嫌慢可在面板上切到 1K。
 */
const VIEWPOINT_HD_RESOLUTION_DEFAULT: '1K' | '2K' = '2K';

export function GenerationPanel({ selectedScene, onSceneCreated }: GenerationPanelProps) {
  const {
    addScene,
    updateScene,
    selectScene,
    generationStatus,
    generatingSceneId,
    setGenerationStatus,
    setGeneratingScene,
    generationPrefs,
    setGenerationPrefs,
    currentFolderId,
    setContactSheetTask,
  } = useSceneStore();

  const { pendingSceneData, setPendingSceneData } = useMediaPanelStore();
  const { addMediaFromUrl, getOrCreateCategoryFolder } = useMediaStore();
  
  // 获取当前项目的分镜数据，用于提取场景道具
  const { activeProjectId: scriptProjectId, projects } = useScriptStore();
  const { activeProjectId: resourceProjectId } = useProjectStore();
  const scriptProject = useActiveScriptProject();
  const currentProject = scriptProjectId ? projects[scriptProjectId] : null;
  const allShots = currentProject?.shots || [];

  // 提示词语言偏好（从剧本设置同步）
  const [promptLanguage, setPromptLanguage] = useState<PromptLanguage>('zh');

  // Form state
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [time, setTime] = useState("day");
  const [atmosphere, setAtmosphere] = useState("peaceful");
  const [visualPrompt, setVisualPrompt] = useState(""); // 场景视觉描述
  const [tags, setTags] = useState<string[]>([]);       // 场景标签
  const [notes, setNotes] = useState("");               // 场景备注
  const [styleId, setStyleId] = useState<string>(DEFAULT_STYLE_ID);
  const [referenceImages, setReferenceImages] = useState<string[]>([]);

  // Preview state
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewSceneId, setPreviewSceneId] = useState<string | null>(null);

  // Generation mode: single (单图), contact-sheet (联合图/多视角), orthographic (四视图)
  type GenerationMode = 'single' | 'contact-sheet' | 'orthographic';
  const [generationMode, setGenerationMode] = useState<GenerationMode>(generationPrefs.generationMode);

  // Contact sheet state
  const [contactSheetPrompt, setContactSheetPrompt] = useState<string | null>(null);
  const [contactSheetPromptZh, setContactSheetPromptZh] = useState<string | null>(null);
  const [extractedViewpoints, setExtractedViewpoints] = useState<SceneViewpoint[]>([]);
  const [contactSheetImage, setContactSheetImage] = useState<string | null>(null);
  const [splitViewpointImages, setSplitViewpointImages] = useState<Record<string, { imageUrl: string; gridIndex: number }>>({});
  const [isSplitting, setIsSplitting] = useState(false);
  const [isGeneratingContactSheet, setIsGeneratingContactSheet] = useState(false);
  const [contactSheetProgress, setContactSheetProgress] = useState(0);
  // 联合图布局选项: 2x2(4格), 3x3(9格)
  type ContactSheetLayout = '2x2' | '3x3';
  const [contactSheetLayout, setContactSheetLayout] = useState<ContactSheetLayout>(generationPrefs.contactSheetLayout);

  // Orthographic (四视图) state
  const [orthographicPrompt, setOrthographicPrompt] = useState<string | null>(null);
  const [orthographicPromptZh, setOrthographicPromptZh] = useState<string | null>(null);
  const [orthographicImage, setOrthographicImage] = useState<string | null>(null);
  const [isGeneratingOrthographic, setIsGeneratingOrthographic] = useState(false);
  const [orthographicProgress, setOrthographicProgress] = useState(0);
  // 四视图宽高比选择
  const [orthographicAspectRatio, setOrthographicAspectRatio] = useState<'16:9' | '9:16'>(generationPrefs.orthographicAspectRatio);
  // 四视图切割结果
  const [orthographicViews, setOrthographicViews] = useState<{
    front: string | null;
    back: string | null;
    left: string | null;
    right: string | null;
  }>({ front: null, back: null, left: null, right: null });
  
  // 从剧本传递过来的多视角数据
  const [pendingViewpoints, setPendingViewpoints] = useState<PendingViewpointData[]>([]);
  const [pendingContactSheetPrompts, setPendingContactSheetPrompts] = useState<ContactSheetPromptSet[]>([]);
  const [currentPageIndex, setCurrentPageIndex] = useState(0);
  const [contactSheetAspectRatio, setContactSheetAspectRatio] = useState<'16:9' | '9:16'>(generationPrefs.contactSheetAspectRatio);
  // 视角产出方式：逐视角独立 2K（默认，清晰）/ 联合图切割（1 次调用，但每格会被格子数除分辨率）
  const [viewpointHdMode, setViewpointHdMode] = useState<'split' | 'per-viewpoint'>(
    generationPrefs.viewpointHdMode ?? 'per-viewpoint',
  );
  // 批量四视图状态
  const [savedChildSceneIds, setSavedChildSceneIds] = useState<string[]>([]); // 刚保存的子场景 ID

  // 切割结果 2K 高清重生成状态
  const [selectedSplitIds, setSelectedSplitIds] = useState<Set<string>>(new Set());
  const [splitRegenStatus, setSplitRegenStatus] = useState<Record<string, 'generating' | 'done' | 'error'>>({});
  const [regeneratedSplitIds, setRegeneratedSplitIds] = useState<Set<string>>(new Set());
  const [splitRegenProgress, setSplitRegenProgress] = useState<{ current: number; total: number } | null>(null);

  // 单视角提示词查看/编辑 + 单独重生成（某一张不合要求时只重出这一张）
  const [promptDialogViewpointId, setPromptDialogViewpointId] = useState<string | null>(null);
  const [promptDialogText, setPromptDialogText] = useState('');
  const [isRegeneratingViewpoint, setIsRegeneratingViewpoint] = useState(false);

  // 补跑「逐视角 2K」里失败的那几张（只补失败的，不重跑联合图）
  const [isRetryingViewpoints, setIsRetryingViewpoints] = useState(false);
  const [viewpointRetryMessage, setViewpointRetryMessage] = useState<string | null>(null);
  /** 上一次逐视角生成的并发体检结论（端点串行 vs 模型慢，解法完全不同） */
  const [lastParallelismVerdict, setLastParallelismVerdict] = useState<string | null>(null);

  const [viewpointConcurrency, setViewpointConcurrency] = useState<number>(
    generationPrefs.viewpointConcurrency ?? 2,
  );
  /** 逐视角单张分辨率：2K 清晰但单张约 65 秒，1K 快（约 27 秒） */
  const [viewpointResolution, setViewpointResolution] = useState<'1K' | '2K'>(
    generationPrefs.viewpointResolution ?? VIEWPOINT_HD_RESOLUTION_DEFAULT,
  );
  /** 逐视角是否附带构图参考图（关掉更快，但构图只靠文字描述） */
  const [viewpointUseFramingRefs, setViewpointUseFramingRefs] = useState<boolean>(
    generationPrefs.viewpointUseFramingRefs ?? true,
  );

  const isGenerating = generationStatus === 'generating';

  /**
   * 当前绑定的图片模型能否满足逐视角 2K。
   * 提前暴露「模型根本给不了 2K」这件事，避免用户点了生成、花了额度、拿到一张 1280x720。
   */
  const viewportModelResolutionWarning = useMemo(() => {
    if (viewpointHdMode !== 'per-viewpoint') return null;
    const boundModel = getSceneImageFeatureConfig()?.models?.[0];
    return checkResolutionSupport(boundModel, viewpointResolution);
  }, [viewpointHdMode, viewpointResolution]);

  /** 已经跑过逐视角、且有视角停留在切割小图的父场景 */
  const hdFailedViewpointCount = selectedScene?.hdGeneration?.failedViewpointIds?.length ?? 0;
  const hdNeedsRetry = selectedScene?.hdGeneration?.status === 'partial'
    || selectedScene?.hdGeneration?.status === 'failed';
  /** 是「有视角子场景的父场景」——只有它才有失败视角可补 */
  const isViewpointParentScene = Boolean(selectedScene?.contactSheetImage && (selectedScene?.viewpoints?.length ?? 0) > 0);

  /**
   * 补跑失败的逐视角图。
   *
   * 单张失败（中转站排队/限流）时那张会退回切割小图（联合图切 3x3 只剩 426x240），
   * 而重跑整张联合图 + 全部视角要再花约 19 分钟和 7 张图额度，代价完全不成比例。
   */
  const handleRetryFailedViewpoints = async () => {
    if (!selectedScene) {
      toast.error('请先选择一个场景');
      return;
    }
    setIsRetryingViewpoints(true);
    setViewpointRetryMessage('正在检查需要补跑的视角...');
    try {
      const result = await retryFailedViewpoints({
        parentSceneId: selectedScene.id,
        resolution: viewpointResolution,
        aspectRatio: contactSheetAspectRatio,
        concurrency: viewpointConcurrency,
        onProgress: (m) => setViewpointRetryMessage(m),
      });
      if (result.requested === 0) {
        toast.success(result.message);
      } else if (result.failed.length === 0) {
        toast.success(result.message, { duration: 8000 });
      } else {
        // 仍然失败：把原因写进 message，用户能直接看到为什么
        toast.warning(result.message, { duration: 15000 });
      }
      if (result.skipped.length > 0) {
        toast.warning(`有 ${result.skipped.length} 个视角没有对应子场景，未能回写：${result.skipped.join('、')}`, { duration: 10000 });
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error('[ViewpointRetry] 补跑失败视角出错:', error);
      toast.error(`补跑失败视角出错：${msg}`, { duration: 15000 });
    } finally {
      setIsRetryingViewpoints(false);
      setViewpointRetryMessage(null);
    }
  };

  /**
   * 「补跑失败的视角」这一块 UI。
   *
   * 之前它只写在「多视角联合图」子模式里，而那个模式要先点「生成多视角联合图」
   * 才会出现 —— 于是真正需要它的人（看到一个父场景里某几张糊了）根本找不到按钮。
   * 现在抽成函数，在**普通模式和联合图模式都渲染**（两个模式都可能被选中场景触发）。
   */
  const renderViewpointRetryBlock = () => {
    if (!isViewpointParentScene) return null;
    return (
      <div className="space-y-1.5">
        <Button
          variant={hdNeedsRetry ? 'default' : 'outline'}
          size="sm"
          className="w-full"
          disabled={isRetryingViewpoints || isGeneratingContactSheet}
          onClick={() => { void handleRetryFailedViewpoints(); }}
          title="只为停留在切割小图的视角重新出图；沿用原锚图，保证与已成功的视角一致"
        >
          {isRetryingViewpoints ? (
            <>
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              补跑中...
            </>
          ) : (
            <>
              <RotateCcw className="h-4 w-4 mr-2" />
              {hdFailedViewpointCount > 0
                ? `重试失败的 ${hdFailedViewpointCount} 个视角`
                : '检查并补跑模糊的视角'}
            </>
          )}
        </Button>
        {isRetryingViewpoints && viewpointRetryMessage && (
          <p className="text-[11px] leading-snug text-muted-foreground">{viewpointRetryMessage}</p>
        )}
        {!isRetryingViewpoints && hdNeedsRetry && selectedScene?.hdGeneration?.message && (
          <p className="text-[11px] leading-snug text-amber-600">
            {selectedScene.hdGeneration.message}
          </p>
        )}
        {!isRetryingViewpoints && !hdNeedsRetry && (
          <p className="text-[11px] leading-snug text-muted-foreground">
            若某个视角明显比同场景其他视角糊（仍是从联合图切下来的小图），点这里单独补跑那几张，不会重跑联合图。
          </p>
        )}
      </div>
    );
  };

  // Keep local UI state in sync with persisted preferences (project switch / rehydrate)
  useEffect(() => {
    setGenerationMode(generationPrefs.generationMode);
    setContactSheetLayout(generationPrefs.contactSheetLayout);
    setContactSheetAspectRatio(generationPrefs.contactSheetAspectRatio);
    setOrthographicAspectRatio(generationPrefs.orthographicAspectRatio);
    setViewpointHdMode(generationPrefs.viewpointHdMode ?? 'per-viewpoint');
    setViewpointConcurrency(generationPrefs.viewpointConcurrency ?? 2);
    setViewpointUseFramingRefs(generationPrefs.viewpointUseFramingRefs ?? true);
    setViewpointResolution(generationPrefs.viewpointResolution ?? VIEWPOINT_HD_RESOLUTION_DEFAULT);
  }, [
    generationPrefs.generationMode,
    generationPrefs.contactSheetLayout,
    generationPrefs.contactSheetAspectRatio,
    generationPrefs.orthographicAspectRatio,
    generationPrefs.viewpointHdMode,
    generationPrefs.viewpointConcurrency,
    generationPrefs.viewpointUseFramingRefs,
    generationPrefs.viewpointResolution,
  ]);

  // Persist key mode/layout/aspect preferences to avoid panel-switch state loss
  useEffect(() => {
    setGenerationPrefs({
      generationMode,
      contactSheetLayout,
      contactSheetAspectRatio,
      orthographicAspectRatio,
      viewpointHdMode,
      viewpointConcurrency,
      viewpointUseFramingRefs,
      viewpointResolution,
    });
  }, [
    generationMode,
    contactSheetLayout,
    contactSheetAspectRatio,
    orthographicAspectRatio,
    viewpointHdMode,
    viewpointConcurrency,
    viewpointUseFramingRefs,
    viewpointResolution,
    setGenerationPrefs,
  ]);

  // Reference image handlers
  const handleRefImageChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;

    const newImages: string[] = [];
    for (const file of Array.from(files)) {
      if (referenceImages.length + newImages.length >= 3) break;
      try {
        const base64 = await fileToBase64(file);
        newImages.push(base64);
      } catch (err) {
        console.error("Failed to convert image:", err);
      }
    }

    if (newImages.length > 0) {
      setReferenceImages([...referenceImages, ...newImages].slice(0, 3));
    }
    e.target.value = "";
  };

  const removeRefImage = (index: number) => {
    setReferenceImages(referenceImages.filter((_, i) => i !== index));
  };

  // Fill form when scene selected
  useEffect(() => {
    if (selectedScene) {
      setName(selectedScene.name);
      setLocation(selectedScene.location);
      setTime(selectedScene.time || "day");
      setAtmosphere(selectedScene.atmosphere || "peaceful");
      setVisualPrompt(selectedScene.visualPrompt || "");
      setTags(selectedScene.tags || []);
      setNotes(selectedScene.notes || "");
      setStyleId(selectedScene.styleId || DEFAULT_STYLE_ID);
    }
  }, [selectedScene]);

  // Handle pending data from script panel
  // 当从剧本跳转过来时，自动创建场景并进入联合图生成模式
  useEffect(() => {
    if (!pendingSceneData) return;
    
    // 立即捕获数据并清除，防止 React 严格模式下重复执行
    const data = pendingSceneData;
    setPendingSceneData(null);
    
    // 同步提示词语言偏好
    if (data.promptLanguage) {
      setPromptLanguage(data.promptLanguage);
    } else if (scriptProject?.promptLanguage) {
      setPromptLanguage(scriptProject.promptLanguage);
    }
    
    // 如果有名称和地点，自动创建新场景
    if (data.name && data.location) {
      // 解析时间和氛围
      let timeId = "day";
      if (data.time) {
        const timePreset = TIME_PRESETS.find(
          t => t.label === data.time || t.id === data.time
        );
        timeId = timePreset?.id || "day";
      }

      let atmosphereId = "peaceful";
      if (data.atmosphere) {
        const atmospherePreset = ATMOSPHERE_PRESETS.find(
          a => a.label === data.atmosphere || a.id === data.atmosphere
        );
        atmosphereId = atmospherePreset?.id || "peaceful";
      }

      let parsedStyleId = DEFAULT_STYLE_ID;
      if (data.styleId) {
        const validStyle = getStyleById(data.styleId);
        if (validStyle) {
          parsedStyleId = validStyle.id;
        }
      }
      
      // 同步表单状态，确保 UI 显示正确的风格
      setStyleId(parsedStyleId);

      // 自动创建场景（包含专业设计字段）
      const newId = addScene({
        name: data.name.trim(),
        location: data.location.trim(),
        time: timeId,
        atmosphere: atmosphereId,
        visualPrompt: data.visualPrompt?.trim() || undefined,
        tags: data.tags?.length ? data.tags : undefined,
        notes: data.notes?.trim() || undefined,
        styleId: parsedStyleId,
        folderId: currentFolderId,
        projectId: resourceProjectId || undefined,
      // 专业场景设计字段
        architectureStyle: data.architectureStyle,
        lightingDesign: data.lightingDesign,
        colorPalette: data.colorPalette,
        eraDetails: data.eraDetails,
        keyProps: data.keyProps,
        spatialLayout: data.spatialLayout,
        // 集作用域
        linkedEpisodeId: data.sourceEpisodeId,
      } as any);

      // 选中新创建的场景
      selectScene(newId);
      onSceneCreated?.(newId);
      
      // 如果有多视角数据，直接进入联合图生成模式
      if (data.viewpoints && data.viewpoints.length > 0 &&
          data.contactSheetPrompts && data.contactSheetPrompts.length > 0) {
        setPendingViewpoints(data.viewpoints);
        setPendingContactSheetPrompts(data.contactSheetPrompts);
        setCurrentPageIndex(0);
        
        // 设置第一页的提示词
        const firstPage = data.contactSheetPrompts[0];
        setContactSheetPrompt(firstPage.prompt);
        setContactSheetPromptZh(firstPage.promptZh);
        
        // 同步布局设置，确保切割时使用正确的行列数
        if (firstPage.gridLayout) {
          const { rows, cols } = firstPage.gridLayout;
          const totalCells = rows * cols;
          
          // 根据总格数判断是 2x2 还是 3x3
          if (totalCells <= 4) {
            setContactSheetLayout('2x2');
          } else {
            setContactSheetLayout('3x3');
          }
          
          // 根据宽高比设置方向：正方形网格（3x3, 2x2）默认横屏
          if (cols >= rows) {
             setContactSheetAspectRatio('16:9');
          } else {
             setContactSheetAspectRatio('9:16');
          }
        }
        
        // 转换视角数据格式
        const firstPageViewpoints = data.viewpoints
          .filter(v => v.pageIndex === 0)
          .map(v => ({
            id: v.id,
            name: v.name,
            nameEn: v.nameEn,
            shotIds: v.shotIds,
            keyProps: v.keyProps,
            keyPropsEn: v.keyPropsEn,
            description: '',
            descriptionEn: '',
            gridIndex: v.gridIndex,
          }));
        setExtractedViewpoints(firstPageViewpoints);
        
        const pageCount = data.contactSheetPrompts.length;
        toast.success(
          `场景「${data.name}」已创建\n` +
          `✔ ${data.viewpoints.length} 个视角已加载${pageCount > 1 ? `（${pageCount}张联合图）` : ''}`
        );
      } else {
        toast.success(`场景「${data.name}」已自动创建`);
      }
    } else {
      // 只有部分数据，仅填充表单
      setName(data.name || "");
      setLocation(data.location || "");
      
      if (data.time) {
        const timePreset = TIME_PRESETS.find(
          t => t.label === data.time || t.id === data.time
        );
        setTime(timePreset?.id || "day");
      }

      if (data.atmosphere) {
        const atmospherePreset = ATMOSPHERE_PRESETS.find(
          a => a.label === data.atmosphere || a.id === data.atmosphere
        );
        setAtmosphere(atmospherePreset?.id || "peaceful");
      }

      if (data.styleId) {
        const validStyle = getStyleById(data.styleId);
        if (validStyle) {
          setStyleId(validStyle.id);
        }
      }

      if (data.visualPrompt) {
        setVisualPrompt(data.visualPrompt);
      }
      if (data.tags) {
        setTags(data.tags);
      }
      if (data.notes) {
        setNotes(data.notes);
      }
    }
  }, [pendingSceneData, setPendingSceneData, addScene, selectScene, onSceneCreated, currentFolderId]);

  // 当用户更改宽高比时，根据视角数量重新计算最优布局
  // 注意：不重新提取视角，只更新布局和提示词
  useEffect(() => {
    // 只在有 pendingViewpoints 时处理
    if (pendingViewpoints.length === 0) return;
    // 避免首次加载时重复处理
    if (pendingContactSheetPrompts.length === 0) return;
    
    const vpCount = pendingViewpoints.length;
    const isLandscape = contactSheetAspectRatio === '16:9';
    
    // 根据视角数量和宽高比计算最优布局
    // 强制使用 N x N 布局以保证宽高比一致性
    let newLayout: { rows: number; cols: number };
    
    // 如果视角数量 <= 4，使用 2x2
    // 如果视角数量 > 4，使用 3x3
    if (vpCount <= 4) {
      newLayout = { rows: 2, cols: 2 };
    } else {
      newLayout = { rows: 3, cols: 3 };
    }
    
    // 更新布局选择器
    const layoutKey = `${newLayout.rows}x${newLayout.cols}` as ContactSheetLayout;
    // 更新 UI 状态
    if (['2x2', '3x3'].includes(layoutKey)) {
      setContactSheetLayout(layoutKey);
    }
    
    // 更新 pendingContactSheetPrompts 中的 gridLayout
    const updatedPrompts = pendingContactSheetPrompts.map(p => ({
      ...p,
      gridLayout: newLayout,
    }));
    setPendingContactSheetPrompts(updatedPrompts);
    
    // 重新生成当前页的提示词（替换行列数）
    const currentPage = updatedPrompts[currentPageIndex] || updatedPrompts[0];
    if (currentPage && contactSheetPrompt) {
      const totalCells = newLayout.rows * newLayout.cols;
      const paddedCount = totalCells;
      const sceneName = selectedScene?.name || selectedScene?.location || 'scene';
      
      // 获取风格信息
      const stylePreset = getStyleById(styleId);
      const styleStr = stylePreset?.prompt || 'anime style, soft colors';
      
      // 获取视角描述
      const currentPageVps = pendingViewpoints.filter(v => v.pageIndex === currentPageIndex);
      const actualCount = currentPageVps.length;
      
      // 构建增强版提示词 (Structured Prompt)
      const promptParts: string[] = [];
      
      // 1. 核心指令区 (Instruction Block)
      promptParts.push('<instruction>');
      promptParts.push(`Generate a clean ${newLayout.rows}x${newLayout.cols} architectural concept grid with exactly ${paddedCount} equal-sized panels.`);
      promptParts.push(`Overall Image Aspect Ratio: ${isLandscape ? '16:9' : '9:16'}.`);
      
      // 明确指定单个格子的宽高比，防止 AI 混淆
      const panelAspect = isLandscape ? '16:9 (horizontal landscape)' : '9:16 (vertical portrait)';
      promptParts.push(`Each individual panel must have a ${panelAspect} aspect ratio.`);
      
      promptParts.push('Structure: No borders between panels, no text, no watermarks.');
      promptParts.push('Consistency: Maintain consistent perspective, lighting, and style across all panels.');
      promptParts.push('Subject: Interior design and architectural details only, NO people.');
      promptParts.push('</instruction>');
      
      // 2. 布局描述
      promptParts.push(`Layout: ${newLayout.rows} rows, ${newLayout.cols} columns, reading order left-to-right, top-to-bottom.`);
      
      // 2.5 从原始英文提示词中提取 Scene Context 和 Visual Description
      const originalPromptEn = currentPage.prompt || '';
      const sceneContextMatch = originalPromptEn.match(/Scene Context: ([^\n]+)/);
      if (sceneContextMatch && sceneContextMatch[1]) {
        promptParts.push(`Scene Context: ${sceneContextMatch[1]}`);
      }
      const visualDescMatch = originalPromptEn.match(/Visual Description: ([^\n]+)/);
      if (visualDescMatch && visualDescMatch[1]) {
        promptParts.push(`Visual Description: ${visualDescMatch[1]}`);
      }
      
      // 3. 每个格子的内容描述
      currentPageVps.forEach((vp, idx) => {
        const row = Math.floor(idx / newLayout.cols) + 1;
        const col = (idx % newLayout.cols) + 1;
        
        const content = vp.keyPropsEn && vp.keyPropsEn.length > 0 
          ? `showing ${vp.keyPropsEn.join(', ')}` 
          : (vp.nameEn === 'Overview' ? 'wide shot showing the entire room layout' : `${vp.nameEn || vp.name} angle of the room`);
          
        promptParts.push(`Panel [row ${row}, col ${col}] (no people): ${content}`);
      });
      
      // 4. 空白占位格描述
      for (let i = actualCount; i < paddedCount; i++) {
        const row = Math.floor(i / newLayout.cols) + 1;
        const col = (i % newLayout.cols) + 1;
        promptParts.push(`Panel [row ${row}, col ${col}]: empty placeholder, solid gray background`);
      }
      
      // 5. 风格与负面提示
      promptParts.push(`Style: ${styleStr}`);
      promptParts.push('Negative constraints: text, watermark, split screen borders, speech bubbles, blur, distortion, bad anatomy, people, characters.');
      
      const newPrompt = promptParts.join('\n');
      
      // 重新生成中文提示词
      const gridItemsZh = currentPageVps.map((vp, idx) => {
        const content = vp.keyProps && vp.keyProps.length > 0 
          ? `展示${vp.keyProps.join('、')}` 
          : (vp.name === '全景' ? '展示整个房间布局的宽角度全景' : `${vp.name}视角`);
        return `[${idx + 1}] ${vp.name}：${content}`;
      }).join('\n');
      
      // 从原始中文提示词中提取场景描述（建筑风格、色彩基调、时代特征、光影设计）
      // 这样即使 selectedScene 还没更新，也能保留正确的场景描述
      let sceneDescZh = '';
      let visualPromptZh = '';
      const originalPromptZh = currentPage.promptZh || '';
      
      // 场景描述在第一行和"场景氛围"或"X 个格子分别展示"之间
      const sceneDescMatch = originalPromptZh.match(/不同视角。\n([^\n]*(?:建筑风格|色彩基调|时代特征|光影设计)[^\n]*)/);
      if (sceneDescMatch && sceneDescMatch[1]) {
        sceneDescZh = sceneDescMatch[1].trim();
      } else {
        // 回退到从 selectedScene 构建（用于非跳转场景）
        const sceneDescParts: string[] = [];
        if (selectedScene?.architectureStyle) {
          sceneDescParts.push(`建筑风格：${selectedScene.architectureStyle}`);
        }
        if (selectedScene?.colorPalette) {
          sceneDescParts.push(`色彩基调：${selectedScene.colorPalette}`);
        }
        if (selectedScene?.eraDetails) {
          sceneDescParts.push(`时代特征：${selectedScene.eraDetails}`);
        }
        if (selectedScene?.lightingDesign) {
          sceneDescParts.push(`光影设计：${selectedScene.lightingDesign}`);
        }
        sceneDescZh = sceneDescParts.length > 0 ? sceneDescParts.join('，') : '';
      }
      
      // 提取视觉提示词（场景氛围）
      const visualPromptMatch = originalPromptZh.match(/场景氛围：([^\n]+)/);
      if (visualPromptMatch && visualPromptMatch[1]) {
        visualPromptZh = visualPromptMatch[1].trim();
      } else if (selectedScene?.visualPrompt) {
        visualPromptZh = selectedScene.visualPrompt;
      }
      
      const newPromptZh = `一张精确的 ${newLayout.rows}行${newLayout.cols}列 网格图（共 ${totalCells} 个格子），展示同一个「${sceneName}」场景的不同视角。
${sceneDescZh}${visualPromptZh ? `\n场景氛围：${visualPromptZh}` : ''}

${totalCells} 个格子分别展示：
${gridItemsZh}

重要：
- 必须精确生成 ${newLayout.rows} 行 ${newLayout.cols} 列，不能多也不能少。
- 这是一张干净的参考图，图片上不要添加任何文字覆盖。
- 不要添加标签、标题、说明文字、水印或任何类型的文字。

风格：${stylePreset?.name || '动画风格'}，所有格子光照一致，格子之间用细白边框分隔，只有背景，没有人物。`;
      
      setContactSheetPrompt(newPrompt);
      setContactSheetPromptZh(newPromptZh);
    }
    
    console.log('[ContactSheet] 宽高比变化，更新布局:', {
      aspectRatio: contactSheetAspectRatio,
      vpCount,
      newLayout,
      sceneDescExtracted: currentPage ? (currentPage.promptZh?.includes('建筑风格') || currentPage.promptZh?.includes('光影设计')) : false,
      selectedSceneId: selectedScene?.id,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contactSheetAspectRatio]); // 只监听宽高比变化

  const handleCreateScene = () => {
    if (!name.trim()) {
      toast.error("请输入场景名称");
      return;
    }
    if (!location.trim()) {
      toast.error("请输入地点描述");
      return;
    }

    // 获取当前集作用域
    const { activeEpisodeIndex } = useMediaPanelStore.getState();
    const scriptState = useScriptStore.getState();
    const activeScriptProject = scriptState.activeProjectId ? scriptState.projects[scriptState.activeProjectId] : null;
    const manualEpisodeId = activeEpisodeIndex != null
      ? activeScriptProject?.scriptData?.episodes.find(ep => ep.index === activeEpisodeIndex)?.id
      : undefined;

    const id = addScene({
      name: name.trim(),
      location: location.trim(),
      time,
      atmosphere,
      visualPrompt: visualPrompt.trim() || undefined,
      tags: tags.length > 0 ? tags : undefined,
      notes: notes.trim() || undefined,
      styleId,
      folderId: currentFolderId,
      projectId: resourceProjectId || undefined,
      linkedEpisodeId: manualEpisodeId,
    });

    toast.success("场景已创建");
    selectScene(id);
    onSceneCreated?.(id);
  };

  const handleGenerate = async () => {
    const targetId = selectedScene?.id;
    if (!targetId) {
      toast.error("请先选择或创建场景");
      return;
    }
    if (!location.trim()) {
      toast.error("请输入地点描述");
      return;
    }

    const featureConfig = getSceneImageFeatureConfig();
    if (!featureConfig) {
      toast.error(getSceneImageNotConfiguredMessage());
      return;
    }

    // Update scene if changed
    if (location.trim() !== selectedScene.location || 
        time !== selectedScene.time ||
        atmosphere !== selectedScene.atmosphere ||
        visualPrompt.trim() !== (selectedScene.visualPrompt || '') ||
        notes.trim() !== (selectedScene.notes || '')) {
      updateScene(targetId, { 
        location: location.trim(),
        time,
        atmosphere,
        visualPrompt: visualPrompt.trim() || undefined,
        tags: tags.length > 0 ? tags : undefined,
        notes: notes.trim() || undefined,
      });
    }

    setGenerationStatus('generating');
    setGeneratingScene(targetId);

    try {
      // 获取该场景下所有分镜的动作描写，提取关键道具
      // 注意：场景库 id 与剧本场景 id 不是同一空间，必须经 script-scene-link 解析
      const sceneShots = findShotsForLibraryScene(
        selectedScene,
        currentProject?.scriptData?.scenes,
        allShots,
      );
      const actionDescriptions = sceneShots
        .map(shot => shot.actionSummary)
        .filter(Boolean)
        .slice(0, 10); // 最多取 10 个分镜
      
      console.log('[SceneGeneration] 找到', sceneShots.length, '个分镜用于场景:', selectedScene?.name);
      console.log('[SceneGeneration] 动作描写:', actionDescriptions);
      
      const rawScenePrompt = buildScenePrompt({ ...selectedScene, location, time, atmosphere, styleId }, actionDescriptions);
      // 纯环境空镜保障：提示词含角色名时自动剥离人物描写
      const { prompt: scenePromptClean, cleaned: scenePromptCleaned, matchedNames: cleanedNames } = await ensureEnvironmentOnlyPrompt(rawScenePrompt);
      if (scenePromptCleaned) {
        console.log('[SceneGeneration] 已从场景提示词移除人物描写:', cleanedNames);
        toast.info(`场景提示词包含角色（${cleanedNames.join('、')}），已自动移除人物，保持纯环境参考`);
      }
      const prompt = scenePromptClean;
      const stylePreset = styleId ? getStyleById(styleId) : null;
      const isRealistic = stylePreset?.category === 'real';
      const negativePrompt = isRealistic
        ? 'blurry, low quality, watermark, text, people, characters, anime, cartoon'
        : 'blurry, low quality, watermark, text, people, characters';

      const result = await generateSceneImageAPI({
        prompt,
        negativePrompt,
        aspectRatio: '16:9',
        referenceImages: referenceImages.length > 0 ? referenceImages : undefined,
        styleId,
      });

      setPreviewUrl(result.imageUrl);
      setPreviewSceneId(targetId);
      // 记录这张图实际发送的提示词：右侧详情面板展示 + 单独重新生成的编辑起点
      updateScene(targetId, { lastImagePrompt: prompt } as any);
      setGenerationStatus('completed');
      toast.success("场景概念图生成完成，请预览确认");
    } catch (error) {
      const err = error as Error;
      setGenerationStatus('error', err.message);
      toast.error(`生成失败: ${err.message}`);
    } finally {
      setGeneratingScene(null);
    }
  };

  const handleSavePreview = async () => {
    if (!previewUrl || !previewSceneId) return;

    toast.loading("正在保存图片到本地...", { id: 'saving-scene-preview' });

    try {
      const sceneName = (name || selectedScene?.name || 'scene').replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_');
      const localPath = await saveImageToLocal(
        previewUrl,
        'scenes',
        `${sceneName}_${Date.now()}.png`
      );

      updateScene(previewSceneId, {
        referenceImage: localPath,
        visualPrompt: buildScenePrompt({ 
          ...selectedScene!, 
          location, 
          time, 
          atmosphere, 
          styleId 
        }),
      });

      // 同步归档到素材库 AI图片 文件夹
      const aiFolderId = getOrCreateCategoryFolder('ai-image');
      addMediaFromUrl({
        url: localPath,
        name: `场景-${name || selectedScene?.name || '未命名'}`,
        type: 'image',
        source: 'ai-image',
        folderId: aiFolderId,
        projectId: resourceProjectId || undefined,
      });

      setPreviewUrl(null);
      setPreviewSceneId(null);
      toast.success("场景概念图已保存到本地！", { id: 'saving-scene-preview' });
    } catch (error) {
      console.error('Failed to save scene preview:', error);
      toast.error("保存失败", { id: 'saving-scene-preview' });
    }
  };

  const handleDiscardPreview = () => {
    setPreviewUrl(null);
    setPreviewSceneId(null);
    setGenerationStatus('idle');
  };

  // ========== 多视角联合图功能 ==========

  /**
   * 生成多视角联合图提示词
   */
  const handleGenerateContactSheetPrompt = () => {
    if (!selectedScene) {
      toast.error("请先选择场景");
      return;
    }

    // 获取该场景的分镜（场景库 id ≠ 剧本场景 id，需经解析函数关联）
    const sceneShots = findShotsForLibraryScene(
      selectedScene,
      currentProject?.scriptData?.scenes,
      allShots,
    );

    if (sceneShots.length === 0) {
      toast.warning("该场景没有关联的分镜，将使用默认视角");
    }

    // 获取当前选中的风格
    const stylePreset = getStyleById(styleId);
    const styleTokens = stylePreset?.prompt ? [stylePreset.prompt] : ['anime style', 'soft colors'];

    // 构建场景数据（合并当前表单内容）
    const sceneData = {
      ...selectedScene,
      name: name || selectedScene.name,
      location: location || selectedScene.location,
    };

    // 生成提示词
    const result = generateContactSheetPrompt({
      scene: sceneData as any,
      shots: sceneShots,
      styleTokens,
      aspectRatio: '16:9',
    });

    setContactSheetPrompt(result.prompt);
    setContactSheetPromptZh(result.promptZh);
    setExtractedViewpoints(result.viewpoints);

    // 检查是否使用了 AI 分析的视角
    // viewpoints 属性可能来自剧本的 scriptData.scenes，通过 pendingSceneData 传递
    const sceneViewpoints = (selectedScene as any)?.viewpoints || (sceneData as any)?.viewpoints;
    const hasAIViewpoints = sceneViewpoints && sceneViewpoints.length > 0;
    const sourceText = hasAIViewpoints ? 'AI 分析' : '关键词提取';
    toast.success(`${sourceText} ${result.viewpoints.length} 个视角，提示词已生成`);
  };

  /**
   * 复制提示词（包含视觉风格和宽高比信息）
   */
  const handleCopyPrompt = (isEnglish: boolean) => {
    const prompt = isEnglish ? contactSheetPrompt : contactSheetPromptZh;
    if (!prompt) return;
    
    // 获取视觉风格信息
    const stylePreset = getStyleById(styleId);
    const styleName = stylePreset?.name || styleId;
    const styleTokens = stylePreset?.prompt || '';
    
    // 根据宽高比确定布局描述
    const isLandscape = contactSheetAspectRatio === '16:9';
      const layoutDesc = `${contactSheetLayout} (${contactSheetLayout === '2x2' ? '4格' : '9格'})`;
    const layoutDescEn = `${contactSheetLayout === '2x2' ? '2 rows x 2 cols' : '3 rows x 3 cols'} (${contactSheetLayout})`;
    
    // 组合完整提示词
    let fullPrompt: string;
    if (isEnglish) {
      fullPrompt = [
        `=== Contact Sheet Settings ===${`\n`}`,
        `Style: ${styleName}`,
        `Style Tokens: ${styleTokens}`,
        `Aspect Ratio: ${contactSheetAspectRatio}`,
        `Grid Layout: ${layoutDescEn}`,
        ``,
        `=== Prompt ===${`\n`}`,
        prompt,
      ].join('\n');
    } else {
      fullPrompt = [
        `=== 联合图设置 ===${`\n`}`,
        `视觉风格: ${styleName}`,
        `风格关键词: ${styleTokens}`,
        `宽高比: ${contactSheetAspectRatio}`,
        `网格布局: ${layoutDesc}`,
        ``,
        `=== 提示词 ===${`\n`}`,
        prompt,
      ].join('\n');
    }
    
    navigator.clipboard.writeText(fullPrompt);
    toast.success(isEnglish ? "英文提示词已复制（含风格和宽高比）" : "中文提示词已复制（含风格和宽高比）");
  };

  /**
   * 直接生成联合图（调用内部 AI 图片生成 API）
   * 使用 submitGridImageRequest 对齐导演面板，确保网格格式正确
   */
  const handleGenerateContactSheetImage = async () => {
    if (!contactSheetPrompt) {
      toast.error("请先生成提示词");
      return;
    }

    const featureConfig = getSceneImageFeatureConfig();
    if (!featureConfig) {
      toast.error(getSceneImageNotConfiguredMessage());
      return;
    }

    const apiKey = featureConfig.apiKey;
    const baseUrl = featureConfig.baseUrl?.replace(/\/+$/, '') || '';
    const model = featureConfig.models?.[0] || '';
    const keyManager = featureConfig.keyManager;

    if (!apiKey || !baseUrl || !model) {
      toast.error('图片生成 API 未配置');
      return;
    }

    setIsGeneratingContactSheet(true);
    setContactSheetProgress(0);

    try {
      const stylePreset = getStyleById(styleId);
      const isRealistic = stylePreset?.category === 'real';
      const negativePrompt = isRealistic
        ? 'blurry, low quality, watermark, text, labels, titles, captions, words, letters, numbers, annotations, subtitles, typography, font, writing, people, characters, anime, cartoon, distorted grid, uneven panels'
        : 'blurry, low quality, watermark, text, labels, titles, captions, words, letters, numbers, annotations, subtitles, typography, font, writing, people, characters, distorted grid, uneven panels';

      // 增强提示词：如果用户编辑的是中文提示词，在前面包裹英文结构化网格指令
      let finalPrompt = contactSheetPrompt;
      const isChinese = /[\u4e00-\u9fa5]/.test(finalPrompt) && !finalPrompt.includes('<instruction>');
      if (isChinese) {
        const layoutDims = (() => {
          switch (contactSheetLayout) {
            case '2x2': return { rows: 2, cols: 2 };
            case '3x3': return { rows: 3, cols: 3 };
            default: return { rows: 3, cols: 3 };
          }
        })();
        const totalCells = layoutDims.rows * layoutDims.cols;
        const panelAspect = contactSheetAspectRatio === '16:9' ? '16:9 (horizontal landscape)' : '9:16 (vertical portrait)';
        const styleTokens = stylePreset?.prompt || '';
        
        finalPrompt = [
          '<instruction>',
          `Generate a clean ${layoutDims.rows}x${layoutDims.cols} storyboard grid with exactly ${totalCells} equal-sized panels.`,
          `Overall Image Aspect Ratio: ${contactSheetAspectRatio}.`,
          `Each individual panel must have a ${panelAspect} aspect ratio.`,
          styleTokens ? `MANDATORY Visual Style for ALL panels: ${styleTokens}` : '',
          'Structure: No borders between panels, no text, no watermarks, no speech bubbles.',
          'Consistency: Maintain consistent perspective, lighting, color grading, and visual style across ALL panels.',
          '</instruction>',
          '',
          contactSheetPrompt,
          '',
          `Negative constraints: ${negativePrompt}`,
        ].filter(Boolean).join('\n');
      } else if (!finalPrompt.includes('Negative constraints:')) {
        finalPrompt += `\nNegative constraints: ${negativePrompt}`;
      }

      // 纯环境空镜保障
      const envCheckedSheet = await ensureEnvironmentOnlyPrompt(finalPrompt);
      finalPrompt = envCheckedSheet.prompt;

      setContactSheetProgress(20);

      const result = await submitGridImageRequest({
        model,
        prompt: finalPrompt,
        apiKey,
        baseUrl,
        aspectRatio: contactSheetAspectRatio,
        resolution: '2K',
        keyManager,
      });

      setContactSheetProgress(100);
      if (!result.imageUrl) {
        throw new Error('图片生成失败：未返回图片 URL');
      }
      
      // 如果返回的是 HTTP URL，转为 base64 — 避免后续切割时 CORS 问题
      let finalImageUrl = result.imageUrl;
      if (finalImageUrl.startsWith('http://') || finalImageUrl.startsWith('https://')) {
        try {
          const resp = await fetch(finalImageUrl);
          const blob = await resp.blob();
          finalImageUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
          console.log('[ContactSheet] HTTP→base64 转换成功');
        } catch (e) {
          console.warn('[ContactSheet] HTTP→base64 转换失败，使用原URL');
        }
      }
      
      setContactSheetImage(finalImageUrl);
      toast.success("联合图生成成功，可以进行切割");
    } catch (error) {
      const err = error as Error;
      console.error('[ContactSheet] 生成失败:', err);
      toast.error(`生成失败: ${err.message}`);
    } finally {
      setIsGeneratingContactSheet(false);
      setContactSheetProgress(0);
    }
  };

  /**
   * 根据布局获取行列数
   * - 3x3: 固定 3行3列
   * - 2x2: 固定 2行2列
   */
  const getLayoutDimensions = (layout: ContactSheetLayout, aspectRatio: '16:9' | '9:16') => {
    switch (layout) {
      case '2x2':
        return { rows: 2, cols: 2 };
      case '3x3':
        return { rows: 3, cols: 3 };
      default:
        // 后备：默认 3x3
        return { rows: 3, cols: 3 };
    }
  };

  /**
   * 上传联合图（备用，用于手动上传外部生成的图片）
   */
  const handleUploadContactSheet = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      setContactSheetImage(dataUrl);
      toast.success("联合图已上传，可以进行切割");
    };
    reader.readAsDataURL(file);
  };

  /**
   * 独立上传联合图入口（不需要先生成提示词）
   * 根据用户选择的网格布局自动创建默认视角
   * 重要：取消当前选中的场景，确保保存时创建新场景
   */
  const handleDirectUploadContactSheet = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // 重要：取消当前选中的场景，确保保存时会创建新场景
    selectScene(null);
    
    // 清空表单，准备自动命名
    const timestamp = new Date().toLocaleString('zh-CN', { 
      month: '2-digit', 
      day: '2-digit', 
      hour: '2-digit', 
      minute: '2-digit' 
    }).replace(/[\/:]/g, '-');
    const autoSceneName = `联合图场景-${timestamp}`;
    setName(autoSceneName);
    setLocation(autoSceneName);

    // 获取用户选择的布局
    const dims = getLayoutDimensions(contactSheetLayout, contactSheetAspectRatio);
    const totalCells = dims.rows * dims.cols;

    // 自动创建默认视角（视角1, 视角2, ..., 视角N）
    const defaultViewpoints: SceneViewpoint[] = [];
    for (let i = 0; i < totalCells; i++) {
      defaultViewpoints.push({
        id: `viewpoint-${i + 1}`,
        name: `视角${i + 1}`,
        nameEn: `Viewpoint ${i + 1}`,
        shotIds: [],
        keyProps: [],
        keyPropsEn: [],
        description: '',
        descriptionEn: '',
        gridIndex: i,
      });
    }

    // 设置视角数据
    setExtractedViewpoints(defaultViewpoints);
    
    // 创建默认的提示词页面数据（用于切割时获取布局信息）
    const defaultPromptPage: ContactSheetPromptSet = {
      pageIndex: 0,
      prompt: '',
      promptZh: '',
      viewpointIds: defaultViewpoints.map(v => v.id),
      gridLayout: { rows: dims.rows, cols: dims.cols },
    };
    setPendingContactSheetPrompts([defaultPromptPage]);
    setPendingViewpoints(defaultViewpoints.map((vp) => ({
      ...vp,
      pageIndex: 0,
      shotIndexes: [],
    })));
    setCurrentPageIndex(0);
    
    // 设置一个占位提示词，触发进入联合图界面
    setContactSheetPrompt('[直接上传 - 无提示词]');
    setContactSheetPromptZh('[直接上传 - 无提示词]');

    // 读取并显示上传的图片
    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      setContactSheetImage(dataUrl);
      toast.success(`联合图已上传（${dims.rows}×${dims.cols} = ${totalCells}格），切割后将自动创建新场景`);
    };
    reader.readAsDataURL(file);
  };

  /**
   * 在联合图界面中处理布局变化（仅对直接上传模式生效）
   * 更新视角数量以匹配新布局
   */
  const handleContactSheetLayoutChange = (newLayout: ContactSheetLayout) => {
    setContactSheetLayout(newLayout);
    
    // 如果是直接上传模式（没有真正的提示词），需要更新视角数据
    if (contactSheetPrompt === '[直接上传 - 无提示词]') {
      const dims = getLayoutDimensions(newLayout, contactSheetAspectRatio);
      const totalCells = dims.rows * dims.cols;
      
      // 重新创建默认视角
      const newDefaultViewpoints: SceneViewpoint[] = [];
      for (let i = 0; i < totalCells; i++) {
        newDefaultViewpoints.push({
          id: `viewpoint-${i + 1}`,
          name: `视角${i + 1}`,
          nameEn: `Viewpoint ${i + 1}`,
          shotIds: [],
          keyProps: [],
          keyPropsEn: [],
          description: '',
          descriptionEn: '',
          gridIndex: i,
        });
      }
      
      setExtractedViewpoints(newDefaultViewpoints);
      setPendingViewpoints(newDefaultViewpoints.map((vp) => ({
        ...vp,
        pageIndex: 0,
        shotIndexes: [],
      })));
      
      // 更新布局信息
      const updatedPromptPage: ContactSheetPromptSet = {
        pageIndex: 0,
        prompt: '',
        promptZh: '',
        viewpointIds: newDefaultViewpoints.map(v => v.id),
        gridLayout: { rows: dims.rows, cols: dims.cols },
      };
      setPendingContactSheetPrompts([updatedPromptPage]);
      
      // 清除已有的切割结果
      setSplitViewpointImages({});
    }
  };

  /**
   * 切割联合图
   */
  const handleSplitContactSheet = async () => {
    // 优先使用 pendingViewpoints（从剧本传来的），否则用 extractedViewpoints
    const currentPageVps = pendingViewpoints.filter(v => v.pageIndex === currentPageIndex);
    const viewpointsToUse = currentPageVps.length > 0 ? currentPageVps : extractedViewpoints;
    
    if (!contactSheetImage || viewpointsToUse.length === 0) {
      toast.error("请先上传联合图并生成提示词");
      return;
    }

    setIsSplitting(true);
    try {
      // 优先从 pendingContactSheetPrompts 获取布局（这是生成提示词时确定的真实布局）
      // 如果没有，才使用用户选择的 contactSheetLayout
      let expectedRows: number;
      let expectedCols: number;
      
      const currentPagePrompt = pendingContactSheetPrompts[currentPageIndex];
      if (currentPagePrompt?.gridLayout) {
        // 使用生成提示词时确定的布局
        expectedRows = currentPagePrompt.gridLayout.rows;
        expectedCols = currentPagePrompt.gridLayout.cols;
        console.log('[Split] 使用 pendingContactSheetPrompts 中的布局:', { expectedRows, expectedCols });
      } else {
        // 后备：使用用户选择的布局
        const dims = getLayoutDimensions(contactSheetLayout, contactSheetAspectRatio);
        expectedRows = dims.rows;
        expectedCols = dims.cols;
        console.log('[Split] 使用用户选择的布局:', { expectedRows, expectedCols, contactSheetLayout });
      }
      
      const expectedCount = expectedRows * expectedCols;
      
      // 如果图片是 HTTP URL，先转为 base64 避免 CORS 导致 canvas 被污染
      let imageForSplit = contactSheetImage;
      if (contactSheetImage.startsWith('http://') || contactSheetImage.startsWith('https://')) {
        console.log('[Split] HTTP URL 检测到，转换为 base64...');
        try {
          const resp = await fetch(contactSheetImage);
          const blob = await resp.blob();
          imageForSplit = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
          console.log('[Split] HTTP→base64 转换成功');
        } catch (convertErr) {
          console.warn('[Split] HTTP→base64 转换失败，使用原URL:', convertErr);
        }
      }
      
      const splitResults = await splitStoryboardImage(imageForSplit, {
        aspectRatio: contactSheetAspectRatio,
        resolution: '2K',
        sceneCount: expectedCount,
        options: {
          expectedRows,
          expectedCols,
          filterEmpty: false, // 保留所有格子
          edgeMarginPercent: 0.02, // 2% 边缘裁剪
        },
      });
      
      // 将切割结果映射到视角
      const viewpointImagesMap: Record<string, { imageUrl: string; gridIndex: number }> = {};
      
      for (const vp of viewpointsToUse) {
        const gridIndex = vp.gridIndex;
        // 根据宽高比计算行列
        const row = Math.floor(gridIndex / expectedCols);
        const col = gridIndex % expectedCols;
        
        // splitResults 按 row/col 匹配
        const splitResult = splitResults.find(sr => sr.row === row && sr.col === col);
        
        if (splitResult) {
          viewpointImagesMap[vp.id] = {
            imageUrl: splitResult.dataUrl,
            gridIndex: gridIndex,
          };
        }
      }
      
      // 同步更新 extractedViewpoints，确保保存时有数据
      if (currentPageVps.length > 0 && extractedViewpoints.length === 0) {
        setExtractedViewpoints(currentPageVps.map(vp => ({
          id: vp.id,
          name: vp.name,
          nameEn: vp.nameEn,
          shotIds: vp.shotIds,
          keyProps: vp.keyProps,
          keyPropsEn: vp.keyPropsEn,
          description: '',
          descriptionEn: '',
          gridIndex: vp.gridIndex,
        })));
      }
      
      setSplitViewpointImages(viewpointImagesMap);
      setSelectedSplitIds(new Set());
      setSplitRegenStatus({});
      setRegeneratedSplitIds(new Set());
      toast.success(`已切割为 ${Object.keys(viewpointImagesMap).length} 个视角图片`);
    } catch (error) {
      console.error('[ContactSheet] 切割失败:', error);
      toast.error("切割失败，请检查图片格式");
    } finally {
      setIsSplitting(false);
    }
  };

  /** 切割结果勾选切换 */
  const toggleSplitSelection = (vpId: string) => {
    setSelectedSplitIds(prev => {
      const next = new Set(prev);
      if (next.has(vpId)) next.delete(vpId);
      else next.add(vpId);
      return next;
    });
  };

  /**
   * 重新生成切割结果为 2K 高清图（以切割小图为参考，保持构图）
   * 支持单个或批量，串行执行避免限流
   */
  const handleRegenerateSplit = async (viewpointIds: string[]) => {
    const ids = viewpointIds.filter(id => splitViewpointImages[id]?.imageUrl);
    if (ids.length === 0) return;

    const sceneName = name || selectedScene?.name || '';
    const sceneLocation = location || selectedScene?.location || '';
    const sceneDescription = visualPrompt || selectedScene?.visualPrompt || selectedScene?.notes || '';
    const sceneTime = time || selectedScene?.time;
    const sceneAtmosphere = atmosphere || selectedScene?.atmosphere;

    const currentPageVps = pendingViewpoints.filter(v => v.pageIndex === currentPageIndex);
    const viewpointsToUse = currentPageVps.length > 0 ? currentPageVps : extractedViewpoints;
    const vpInfoById = new Map<string, SceneViewpoint | PendingViewpointData>();
    for (const vp of viewpointsToUse) {
      vpInfoById.set(vp.id, vp);
    }

    let successCount = 0;
    let failCount = 0;
    setSplitRegenProgress({ current: 0, total: ids.length });

    for (let i = 0; i < ids.length; i++) {
      const vpId = ids[i];
      const vp = vpInfoById.get(vpId);
      const vpDescription = vp && 'description' in vp ? (vp.description || vp.descriptionEn || '') : '';
      setSplitRegenProgress({ current: i + 1, total: ids.length });
      setSplitRegenStatus(prev => ({ ...prev, [vpId]: 'generating' }));
      try {
        const newImage = await regenerateImageHd(splitViewpointImages[vpId].imageUrl, {
          sceneName,
          location: sceneLocation,
          sceneDescription,
          viewpointName: vp?.name,
          viewpointDescription: vpDescription,
          keyProps: vp?.keyProps,
          time: sceneTime,
          atmosphere: sceneAtmosphere,
          colorPalette: selectedScene?.colorPalette,
          lightingDesign: selectedScene?.lightingDesign,
          styleId,
          aspectRatio: contactSheetAspectRatio,
        });
        setSplitViewpointImages(prev => ({ ...prev, [vpId]: { ...prev[vpId], imageUrl: newImage } }));
        setRegeneratedSplitIds(prev => new Set(prev).add(vpId));
        setSplitRegenStatus(prev => ({ ...prev, [vpId]: 'done' }));
        successCount++;
      } catch (error) {
        console.error('[HdRegen] 2K重生成失败:', vpId, error);
        setSplitRegenStatus(prev => ({ ...prev, [vpId]: 'error' }));
        failCount++;
      }
      // 串行限速：多项之间稍作间隔
      if (i < ids.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

    if (failCount === 0) {
      toast.success(`已重新生成 ${successCount} 张 2K 高清图`);
    } else {
      toast.warning(`重生成完成：成功 ${successCount} 张，失败 ${failCount} 张`);
    }
    setSplitRegenProgress(null);
  };

  /** 当前页的视角列表（提示词构建/展示用，与逐视角生图同源） */
  const getCurrentPageViewpoints = (): Array<SceneViewpoint | PendingViewpointData> => {
    const currentPageVps = pendingViewpoints.filter(v => v.pageIndex === currentPageIndex);
    return currentPageVps.length > 0 ? currentPageVps : extractedViewpoints;
  };

  /** 场景/表单快照 → ViewpointSceneLike（与 generateViewpointImages 接收的字段一致） */
  const toViewpointSceneLike = (sceneLike: Partial<Scene> | null | undefined): ViewpointSceneLike => ({
    name: sceneLike?.name || name,
    location: sceneLike?.location || location,
    visualPrompt: sceneLike?.visualPrompt || visualPrompt,
    notes: sceneLike?.notes || notes,
    time: sceneLike?.time || time,
    atmosphere: sceneLike?.atmosphere || atmosphere,
    architectureStyle: sceneLike?.architectureStyle,
    colorPalette: sceneLike?.colorPalette,
    eraDetails: sceneLike?.eraDetails,
    lightingDesign: sceneLike?.lightingDesign,
    spatialLayout: sceneLike?.spatialLayout,
    keyProps: sceneLike?.keyProps,
    tags: sceneLike?.tags,
  });

  /**
   * 取某个视角当前应展示的提示词：
   * 优先用已落盘/单独重生成时保存的那份，否则按与生图完全相同的规则现场推导。
   */
  const getViewpointPrompt = (vpId: string): string => {
    const saved = selectedScene?.viewpointPrompts?.[vpId];
    if (saved) return saved;
    const vpList = getCurrentPageViewpoints();
    const vp = vpList.find(v => v.id === vpId);
    if (!vp) return '';
    return buildViewpointPromptForViewpoint(
      toViewpointSceneLike(selectedScene),
      vpList as ViewpointLike[],
      vp as ViewpointLike,
      { aspectRatio: contactSheetAspectRatio, styleId, withAnchorRef: true, withFramingRef: false },
    );
  };

  /** 打开某张视角图的提示词查看/编辑弹窗 */
  const handleOpenViewpointPrompt = (vp: SceneViewpoint | PendingViewpointData) => {
    setPromptDialogViewpointId(vp.id);
    setPromptDialogText(getViewpointPrompt(vp.id));
  };

  /**
   * 单独重新生成一张视角图（只重出这一张，不影响其他视角/不重跑联合图）。
   * 使用用户编辑后的提示词；锚图沿用父场景封面，构图参考沿用当前这一格。
   */
  const handleRegenerateSingleViewpoint = async () => {
    if (!selectedScene) {
      toast.error('请先选择父场景');
      return;
    }
    if (!promptDialogViewpointId) return;
    const promptText = promptDialogText.trim();
    if (!promptText) {
      toast.error('提示词不能为空');
      return;
    }
    // 覆盖前确认：若该视角已保存过，原图会先归档到「历史图片」，可随时恢复
    if (!confirm('重新生成将覆盖当前这张视角图（如已保存，原图会自动归档到历史图片，可恢复）。是否继续？')) {
      return;
    }
    setIsRegeneratingViewpoint(true);
    try {
      const result = await regenerateViewpoints({
        parentSceneId: selectedScene.id,
        viewpointIds: [promptDialogViewpointId],
        aspectRatio: contactSheetAspectRatio,
        resolution: viewpointResolution,
        concurrency: 1,
        promptOverrides: { [promptDialogViewpointId]: promptText },
        framingRefs: splitViewpointImages[promptDialogViewpointId]
          ? { [promptDialogViewpointId]: splitViewpointImages[promptDialogViewpointId].imageUrl }
          : undefined,
      });
      // 更新切割预览里的这一格（子场景尚未保存时 regenerateViewpoints 不会回写 store）
      const newUrl = result.images[promptDialogViewpointId];
      if (newUrl) {
        setSplitViewpointImages(prev => {
          if (!prev[promptDialogViewpointId]) return prev;
          return {
            ...prev,
            [promptDialogViewpointId]: { ...prev[promptDialogViewpointId], imageUrl: newUrl },
          };
        });
      }
      if (result.failed.length === 0) {
        toast.success('已单独重新生成这张视角图');
      } else {
        toast.warning(`单独重生成失败：${result.failed.map(f => f.error).join('；')}`, { duration: 10000 });
      }
      setPromptDialogViewpointId(null);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error('[ViewpointRegen] 单独重生成失败:', error);
      toast.error(`单独重生成出错：${msg}`, { duration: 10000 });
    } finally {
      setIsRegeneratingViewpoint(false);
    }
  };

  /**
   * 保存视角图片 - 为每个视角创建独立的子场景
   * 例如：“张家客厅” → 创建文件夹“张家客厅-视角” → 保存子场景到文件夹
   * 如果没有选中场景，会自动创建一个父场景
   */
  const handleSaveViewpointImages = async () => {
    if (Object.keys(splitViewpointImages).length === 0) {
      toast.error("没有可保存的视角图片");
      return;
    }
    
    // 如果没有选中场景，先自动创建一个父场景
    let parentScene = selectedScene;
    if (!parentScene) {
      // 检查表单数据
      const sceneName = name.trim() || '未命名场景';
      const sceneLocation = location.trim() || sceneName;
      
      // 创建父场景
      const newParentId = addScene({
        name: sceneName,
        location: sceneLocation,
        time: time || 'day',
        atmosphere: atmosphere || 'peaceful',
        styleId: styleId || DEFAULT_STYLE_ID,
        folderId: currentFolderId,
        projectId: resourceProjectId ?? undefined,
      });
      
      // 获取刚创建的场景
      const { scenes } = useSceneStore.getState();
      parentScene = scenes.find(s => s.id === newParentId) || null;
      
      if (!parentScene) {
        toast.error("创建父场景失败");
        return;
      }
      
      // 选中新创建的场景
      selectScene(newParentId);
      toast.success(`已自动创建场景「${sceneName}」`);
    }

    // 优先使用 pendingViewpoints（从剧本传来的），否则用 extractedViewpoints
    const currentPageVps = pendingViewpoints.filter(v => v.pageIndex === currentPageIndex);
    let viewpointsToUse = currentPageVps.length > 0 ? currentPageVps : extractedViewpoints;
    
    if (viewpointsToUse.length === 0) {
      toast.error("没有视角数据");
      return;
    }
    
    // === 补全未分配的分镜 shotIds ===
    // 找到当前场景的所有分镜（统一走 script-scene-link，避免 id 空间错配）
    const sceneShots = findShotsForLibraryScene(
      { name: parentScene.name, location: parentScene.location, scriptSceneId: parentScene.scriptSceneId },
      currentProject?.scriptData?.scenes,
      allShots,
    );
    
    if (sceneShots.length > 0) {
      // 收集已分配的分镜 ID
      const assignedShotIds = new Set(viewpointsToUse.flatMap(vp => vp.shotIds || []));
      
      // 找出未分配的分镜
      const unassignedShots = sceneShots.filter(shot => !assignedShotIds.has(shot.id));
      
      if (unassignedShots.length > 0) {
        console.log(`[ContactSheet] 发现 ${unassignedShots.length} 个未分配的分镜，按序号分配到视角`);
        
        // 按分镜序号分配到视角（分镜1->视角1，分镜2->视角2，...）
        // 复制 viewpointsToUse 以便修改
        viewpointsToUse = viewpointsToUse.map((vp) => ({
          ...vp,
          shotIds: [...(vp.shotIds || [])],
        })) as typeof viewpointsToUse;
        
        // 将未分配的分镜按序号分配
        for (const shot of unassignedShots) {
          // 根据分镜在场景内的序号确定对应的视角
          const shotIndexInScene = sceneShots.findIndex(s => s.id === shot.id);
          const vpIndex = shotIndexInScene % viewpointsToUse.length;
          viewpointsToUse[vpIndex].shotIds.push(shot.id);
          console.log(`  - 分镜 ${shot.id} (序号${shotIndexInScene + 1}) -> 视角 ${vpIndex + 1}: ${viewpointsToUse[vpIndex].name}`);
        }
      }
    }

    const parentSceneName = parentScene.name || parentScene.location;
    const createdVariantIds: string[] = [];
    
    // 子场景保存在和父场景相同的文件夹中，通过 parentSceneId 关联
    const targetFolderId = parentScene.folderId;

    // 每个视角的提示词台账：优先用户编辑/单独重生成时落盘的，否则按生成规则现场推导。
    // 保存后每个子场景都会带上自己的提示词（右侧详情可看/可再单独重生成）。
    const latestParent = useSceneStore.getState().scenes.find(s => s.id === parentScene.id);
    const savedPromptMap = latestParent?.viewpointPrompts || parentScene.viewpointPrompts || {};
    const promptMap: Record<string, string> = {};
    const vpListForPrompts = viewpointsToUse as unknown as ViewpointLike[];
    for (const vp of vpListForPrompts) {
      promptMap[vp.id] = savedPromptMap[vp.id] || buildViewpointPromptForViewpoint(
        toViewpointSceneLike(parentScene),
        vpListForPrompts,
        vp,
        { aspectRatio: contactSheetAspectRatio, styleId: parentScene.styleId || styleId, withAnchorRef: true, withFramingRef: false },
      );
    }
    
    console.log('[ContactSheet] 保存视角图片（始终新建）:', {
      parentSceneId: parentScene.id,
      parentSceneName,
      viewpointsToSave: viewpointsToUse.map(v => v.name),
    });
    
    // 为每个视角始终创建新子场景（图片先存本地）
    for (const vp of viewpointsToUse) {
      const imgData = splitViewpointImages[vp.id];
      if (!imgData) continue;
      
      const variantName = `${parentSceneName}-${vp.name}`;
      // 将 data URL 保存到本地文件
      const safeName = variantName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_');
      const localPath = await saveImageToLocal(
        imgData.imageUrl,
        'scenes',
        `${safeName}_${Date.now()}.png`
      );
      // 验证本地保存是否成功（失败时 saveImageToLocal 返回原始 data: URL）
      if (!localPath.startsWith('local-image://')) {
        console.warn(`[ContactSheet] 视角图片本地保存失败: ${vp.name}, 将使用原始 URL`);
      }
      const variantId = addScene({
        name: variantName,
        location: parentScene.location,
        time: parentScene.time || 'day',
        atmosphere: parentScene.atmosphere || 'peaceful',
        visualPrompt: parentScene.visualPrompt,
        referenceImage: localPath,
        styleId: parentScene.styleId || styleId,
        folderId: targetFolderId,
        projectId: parentScene.projectId ?? resourceProjectId ?? undefined,
        tags: parentScene.tags,
        // 视角变体特有字段
        parentSceneId: parentScene.id,
        viewpointId: vp.id,
        viewpointName: vp.name,
        shotIds: vp.shotIds,
        isViewpointVariant: true,
        // 这张图实际用的提示词（右侧详情面板展示 + 单独重生成的编辑起点）
        viewpointPrompt: promptMap[vp.id],
      } as any);
      createdVariantIds.push(variantId);

      // 同步归档到素材库 AI图片 文件夹
      const aiFolder = getOrCreateCategoryFolder('ai-image');
      addMediaFromUrl({
        url: localPath,
        name: `场景-${variantName}`,
        type: 'image',
        source: 'ai-image',
        folderId: aiFolder,
        projectId: parentScene.projectId ?? resourceProjectId ?? undefined,
      });
    }

    // 更新父场景：仅记录本次联合图（不覆盖其它子场景）
    const viewpointsData = viewpointsToUse.map(vp => ({
      id: vp.id,
      name: vp.name,
      nameEn: vp.nameEn,
      shotIds: vp.shotIds,
      keyProps: vp.keyProps,
      gridIndex: vp.gridIndex,
    }));
    // 联合图也保存到本地（避免 base64 持久化膨胀）
    let localContactSheet: string | null = contactSheetImage;
    if (contactSheetImage && contactSheetImage.startsWith('data:')) {
      const csPath = await saveImageToLocal(
        contactSheetImage,
        'scenes',
        `contact-sheet-${parentScene.id}_${Date.now()}.png`
      );
      if (csPath.startsWith('local-image://')) {
        localContactSheet = csPath;
        // 联合图同步归档到素材库
        const csAiFolder = getOrCreateCategoryFolder('ai-image');
        addMediaFromUrl({
          url: csPath,
          name: `联合图-${parentSceneName}`,
          type: 'image',
          source: 'ai-image',
          folderId: csAiFolder,
          projectId: parentScene.projectId ?? resourceProjectId ?? undefined,
        });
      }
    }
    updateScene(parentScene.id, {
      contactSheetImage: localContactSheet,
      viewpoints: viewpointsData,
      viewpointPrompts: { ...(parentScene.viewpointPrompts || {}), ...promptMap },
    } as any);

    console.log('[ContactSheet] 保存完成（始终新建）:', {
      parentSceneId: parentScene.id,
      created: createdVariantIds.length,
    });

    // 仅保存新创建的子场景 ID，用于批量四视图
    setSavedChildSceneIds(createdVariantIds);
    
    toast.success(`已创建 ${createdVariantIds.length} 个视角变体场景`);
    
    // 清空临时状态（保留 savedChildSceneIds）
    setContactSheetPrompt(null);
    setContactSheetPromptZh(null);
    setContactSheetImage(null);
    setSplitViewpointImages({});
    setExtractedViewpoints([]);
    setPendingViewpoints([]);
    setPendingContactSheetPrompts([]);
  };

  /**
   * 取消多视角操作
   */
  const handleCancelContactSheet = () => {
    setContactSheetPrompt(null);
    setContactSheetPromptZh(null);
    setContactSheetImage(null);
    setSplitViewpointImages({});
    setExtractedViewpoints([]);
  };

  /**
   * 一键自动流水线：生成联合图 → 切割 → 保存子场景
   * 任务在后台运行，用户可以继续设置下一个生成任务
   * @param opts.parentSceneId 批量/重生成时强制复用的父场景 ID（不传则按 selectedScene/新建逻辑）
   * @param opts.scriptSceneId 新建父场景时写入的来源剧本场景 ID
   * @returns 流水线完成后 resolve（成功 true / 失败 false），供批量队列串行推进
   */
  const handleAutoGenerateContactSheet = async (opts?: { parentSceneId?: string; scriptSceneId?: string }): Promise<boolean> => {
    if (!contactSheetPrompt) {
      toast.error("请先生成提示词");
      return false;
    }

    const featureConfig = getSceneImageFeatureConfig();
    if (!featureConfig) {
      toast.error(getSceneImageNotConfiguredMessage());
      return false;
    }

    // 批量/重生成：解析强制复用的父场景（其字段优先于表单快照）
    const overrideScene = opts?.parentSceneId
      ? useSceneStore.getState().scenes.find(s => s.id === opts.parentSceneId)
      : undefined;
    if (opts?.parentSceneId && !overrideScene) {
      toast.error('目标场景不存在，可能已被删除');
      return false;
    }

    // 快照当前所有必要的状态（确保后台运行时不受 UI 状态变化影响）
    const snapshotPrompt = contactSheetPrompt;
    const snapshotStyleId = overrideScene?.styleId || styleId;
    const snapshotAspectRatio = contactSheetAspectRatio;
    const snapshotLayout = contactSheetLayout;
    const snapshotViewpoints = [...(pendingViewpoints.length > 0 ? pendingViewpoints.filter(v => v.pageIndex === currentPageIndex) : extractedViewpoints)];
    const snapshotAllPendingViewpoints = [...pendingViewpoints];
    const snapshotCurrentPageIndex = currentPageIndex;
    const snapshotPendingPrompts = [...pendingContactSheetPrompts];

    console.log('[AutoContactSheet] 快照状态:', {
      promptLength: contactSheetPrompt?.length,
      aspectRatio: snapshotAspectRatio,
      layout: snapshotLayout,
      viewpointsCount: snapshotViewpoints.length,
      pendingViewpointsTotal: pendingViewpoints.length,
      extractedViewpointsCount: extractedViewpoints.length,
      currentPageIndex,
    });

    const snapshotName = overrideScene?.name || name.trim() || selectedScene?.name || '未命名场景';
    const snapshotLocation = overrideScene?.location || location.trim() || selectedScene?.location || snapshotName;
    const snapshotTime = overrideScene?.time || time || selectedScene?.time || 'day';
    const snapshotAtmosphere = overrideScene?.atmosphere || atmosphere || selectedScene?.atmosphere || 'peaceful';
    const snapshotVisualPrompt = overrideScene?.visualPrompt || visualPrompt || selectedScene?.visualPrompt;
    const snapshotTags = overrideScene?.tags || [...tags];
    const snapshotNotes = overrideScene?.notes ?? notes;
    const snapshotFolderId = overrideScene?.folderId ?? currentFolderId;
    const snapshotProjectId = overrideScene?.projectId ?? resourceProjectId;

    // 立即创建或复用父场景
    let parentSceneId: string;
    if (overrideScene) {
      parentSceneId = overrideScene.id;
    } else if (selectedScene) {
      parentSceneId = selectedScene.id;
    } else {
      parentSceneId = addScene({
        name: snapshotName,
        location: snapshotLocation,
        time: snapshotTime,
        atmosphere: snapshotAtmosphere,
        styleId: snapshotStyleId || DEFAULT_STYLE_ID,
        folderId: snapshotFolderId,
        projectId: snapshotProjectId ?? undefined,
        visualPrompt: snapshotVisualPrompt,
        tags: snapshotTags.length > 0 ? snapshotTags : undefined,
        notes: snapshotNotes?.trim() || undefined,
        scriptSceneId: opts?.scriptSceneId,
      });
      selectScene(parentSceneId);
      onSceneCreated?.(parentSceneId);
    }

    // 设置生成中状态 — 中间栏会显示 spinner
    setContactSheetTask(parentSceneId, { status: 'generating', progress: 10, message: '正在生成联合图...' });
    toast.info(`场景「${snapshotName}」联合图开始生成...`);

    // 立即清空左栏状态，允许用户设置下一个任务
    setContactSheetPrompt(null);
    setContactSheetPromptZh(null);
    setContactSheetImage(null);
    setSplitViewpointImages({});
    setIsGeneratingContactSheet(false);

    // 后台异步执行整个流水线（包装为 Promise，供批量队列串行等待）
    return new Promise<boolean>((resolve) => {
    (async () => {
      try {
        // ==================== 阶段 1: 生成联合图 ====================
        // 获取 API 配置 — 与导演面板一致使用 submitGridImageRequest
        const autoFeatureConfig = getSceneImageFeatureConfig();
        if (!autoFeatureConfig) {
          throw new Error(getSceneImageNotConfiguredMessage());
        }
        const apiKey = autoFeatureConfig.apiKey;
        const baseUrl = autoFeatureConfig.baseUrl?.replace(/\/+$/, '') || '';
        const model = autoFeatureConfig.models?.[0] || '';
        const keyManager = autoFeatureConfig.keyManager;

        if (!apiKey || !baseUrl || !model) {
          throw new Error('图片生成 API 未配置');
        }

        // 负面提示词 — 增加 distorted grid / uneven panels
        const stylePreset = getStyleById(snapshotStyleId);
        const isRealistic = stylePreset?.category === 'real';
        const negativePrompt = isRealistic
          ? 'blurry, low quality, watermark, text, labels, titles, captions, words, letters, numbers, annotations, subtitles, typography, font, writing, people, characters, anime, cartoon, distorted grid, uneven panels'
          : 'blurry, low quality, watermark, text, labels, titles, captions, words, letters, numbers, annotations, subtitles, typography, font, writing, people, characters, distorted grid, uneven panels';

        // 增强提示词：如果用户编辑的是中文提示词，在前面包裹英文结构化网格指令
        let finalPrompt = snapshotPrompt;
        const isChinese = /[\u4e00-\u9fa5]/.test(finalPrompt) && !finalPrompt.includes('<instruction>');
        if (isChinese) {
          // 用户提供了中文提示词但没有结构化指令 → 包裹英文 grid 指令
          const currentPagePromptForLayout = snapshotPendingPrompts[snapshotCurrentPageIndex];
          const layoutForPrompt = currentPagePromptForLayout?.gridLayout || 
            (() => {
              switch (snapshotLayout) {
                case '2x2': return { rows: 2, cols: 2 };
                case '3x3': return { rows: 3, cols: 3 };
                default: return { rows: 3, cols: 3 };
              }
            })();
          const totalCells = layoutForPrompt.rows * layoutForPrompt.cols;
          const panelAspect = snapshotAspectRatio === '16:9' ? '16:9 (horizontal landscape)' : '9:16 (vertical portrait)';
          const styleTokens = stylePreset?.prompt || '';
          
          finalPrompt = [
            '<instruction>',
            `Generate a clean ${layoutForPrompt.rows}x${layoutForPrompt.cols} storyboard grid with exactly ${totalCells} equal-sized panels.`,
            `Overall Image Aspect Ratio: ${snapshotAspectRatio}.`,
            `Each individual panel must have a ${panelAspect} aspect ratio.`,
            styleTokens ? `MANDATORY Visual Style for ALL panels: ${styleTokens}` : '',
            'Structure: No borders between panels, no text, no watermarks, no speech bubbles.',
            'Consistency: Maintain consistent perspective, lighting, color grading, and visual style across ALL panels.',
            '</instruction>',
            '',
            snapshotPrompt,
            '',
            `Negative constraints: ${negativePrompt}`,
          ].filter(Boolean).join('\n');
        } else {
          // 已有英文结构化提示词，追加负面提示词
          if (!finalPrompt.includes('Negative constraints:')) {
            finalPrompt += `\nNegative constraints: ${negativePrompt}`;
          }
        }

        // 纯环境空镜保障
        finalPrompt = (await ensureEnvironmentOnlyPrompt(finalPrompt)).prompt;

        setContactSheetTask(parentSceneId, { status: 'generating', progress: 30, message: '正在调用 AI 生成...' });

        // 使用 submitGridImageRequest — 与导演面板保持一致
        const result = await submitGridImageRequest({
          model,
          prompt: finalPrompt,
          apiKey,
          baseUrl,
          aspectRatio: snapshotAspectRatio,
          resolution: '2K',
          keyManager,
        });

        const generatedImageUrl = result.imageUrl;
        if (!generatedImageUrl) {
          throw new Error('图片生成失败：未返回图片 URL');
        }

        console.log('[AutoContactSheet] 阶段1完成，图片URL类型:', 
          generatedImageUrl.startsWith('data:') ? 'base64' : 'HTTP URL',
          '长度:', generatedImageUrl.length
        );

        // ==================== 阶段 2: 切割 ====================
        setContactSheetTask(parentSceneId, { status: 'splitting', progress: 60, message: '正在切割视角...' });

        const currentPagePrompt = snapshotPendingPrompts[snapshotCurrentPageIndex];
        let expectedRows: number, expectedCols: number;
        if (currentPagePrompt?.gridLayout) {
          expectedRows = currentPagePrompt.gridLayout.rows;
          expectedCols = currentPagePrompt.gridLayout.cols;
        } else {
          const layoutDims = (() => {
            switch (snapshotLayout) {
              case '2x2': return { rows: 2, cols: 2 };
              case '3x3': return { rows: 3, cols: 3 };
              default: return { rows: 3, cols: 3 };
            }
          })();
          expectedRows = layoutDims.rows;
          expectedCols = layoutDims.cols;
        }
        const expectedCount = expectedRows * expectedCols;

        // 如果图片是 HTTP URL，先转为 base64 避免 CORS 导致 canvas 被污染
        let imageForSplit = generatedImageUrl;
        if (generatedImageUrl.startsWith('http://') || generatedImageUrl.startsWith('https://')) {
          console.log('[AutoContactSheet] HTTP URL 检测到，转换为 base64...');
          try {
            const resp = await fetch(generatedImageUrl);
            const blob = await resp.blob();
            imageForSplit = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onloadend = () => resolve(reader.result as string);
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });
            console.log('[AutoContactSheet] HTTP→base64 转换成功，长度:', imageForSplit.length);
          } catch (convertErr) {
            console.warn('[AutoContactSheet] HTTP→base64 转换失败，使用原URL:', convertErr);
          }
        }

        console.log('[AutoContactSheet] 切割参数:', { expectedRows, expectedCols, expectedCount, aspectRatio: snapshotAspectRatio });

        const splitResults = await splitStoryboardImage(imageForSplit, {
          aspectRatio: snapshotAspectRatio,
          resolution: '2K',
          sceneCount: expectedCount,
          options: {
            expectedRows,
            expectedCols,
            filterEmpty: false,
            edgeMarginPercent: 0.02,
          },
        });

        console.log('[AutoContactSheet] 切割完成，结果数量:', splitResults.length);

        // 如果 snapshotViewpoints 为空（用户手动编辑提示词，未走视角生成流程），
        // 自动生成 fallback 视角以匹配切割结果
        let effectiveViewpoints = snapshotViewpoints;
        if (effectiveViewpoints.length === 0 && splitResults.length > 0) {
          console.log('[AutoContactSheet] 视角为空，自动生成 fallback 视角，数量:', splitResults.length);
          effectiveViewpoints = splitResults.map((sr, idx) => ({
            id: `auto-vp-${idx}-${Date.now()}`,
            name: `视角-${idx + 1}`,
            nameEn: `Viewpoint-${idx + 1}`,
            shotIds: [] as string[],
            shotIndexes: [] as number[],
            keyProps: [] as string[],
            keyPropsEn: [] as string[],
            gridIndex: idx,
            pageIndex: 0,
          }));
        }

        console.log('[AutoContactSheet] 有效视角数量:', effectiveViewpoints.length);
        // 调试：输出每个视角的 gridIndex
        effectiveViewpoints.forEach((vp, i) => {
          console.log(`[AutoContactSheet] 视角[${i}]: id=${vp.id}, name=${vp.name}, gridIndex=${vp.gridIndex}`);
        });

        // 将切割结果映射到视角 — 双重映射策略：优先直接索引，回退到 row/col 查找
        const viewpointImagesMap: Record<string, { imageUrl: string; gridIndex: number }> = {};
        for (const vp of effectiveViewpoints) {
          const gridIdx = vp.gridIndex;
          // 策略 1: 直接索引 — splitResults 按行优先排列，gridIndex 直接对应
          let splitResult = (gridIdx >= 0 && gridIdx < splitResults.length) ? splitResults[gridIdx] : undefined;
          // 验证：直接索引的 row/col 应该 = gridIndex 整除和取模
          if (splitResult) {
            const expectRow = Math.floor(gridIdx / expectedCols);
            const expectCol = gridIdx % expectedCols;
            if (splitResult.row !== expectRow || splitResult.col !== expectCol) {
              console.warn(`[AutoContactSheet] 直接索引不匹配: gridIndex=${gridIdx}, split[row=${splitResult.row},col=${splitResult.col}] vs expected[row=${expectRow},col=${expectCol}]`);
              splitResult = undefined; // 不匹配，回退到查找
            }
          }
          // 策略 2: row/col 查找
          if (!splitResult) {
            const row = Math.floor(gridIdx / expectedCols);
            const col = gridIdx % expectedCols;
            splitResult = splitResults.find(sr => sr.row === row && sr.col === col);
          }
          if (splitResult) {
            viewpointImagesMap[vp.id] = { imageUrl: splitResult.dataUrl, gridIndex: vp.gridIndex };
          } else {
            console.warn(`[AutoContactSheet] 视角 ${vp.name}(gridIndex=${gridIdx}) 未找到对应切割结果`);
          }
        }

        const mappedCount = Object.keys(viewpointImagesMap).length;
        console.log('[AutoContactSheet] 映射结果数量:', mappedCount, '/', effectiveViewpoints.length);

        // ===== 安全回退：如果映射全部失败但切割有结果，直接使用切割结果创建子场景 =====
        if (mappedCount === 0 && splitResults.length > 0) {
          console.warn('[AutoContactSheet] ⚠ 映射全部失败！启用安全回退：直接使用切割结果创建子场景');
          // 重建 effectiveViewpoints 和 viewpointImagesMap
          effectiveViewpoints = splitResults.map((sr, idx) => ({
            id: `fallback-vp-${idx}-${Date.now()}`,
            name: `视角-${idx + 1}`,
            nameEn: `Viewpoint-${idx + 1}`,
            shotIds: [] as string[],
            shotIndexes: [] as number[],
            keyProps: [] as string[],
            keyPropsEn: [] as string[],
            gridIndex: idx,
            pageIndex: 0,
          }));
          effectiveViewpoints.forEach((vp, idx) => {
            viewpointImagesMap[vp.id] = { imageUrl: splitResults[idx].dataUrl, gridIndex: idx };
          });
          console.log('[AutoContactSheet] 回退后映射数量:', Object.keys(viewpointImagesMap).length);
        }

        // ==================== 阶段 2.5: 逐视角独立 2K 生成（可选，默认开启）====================
        // 联合图切割每格分辨率 = 总分辨率 / 格子数（九宫格下只剩 1/9 面积），且生图端点常把
        // 2K 请求静默降级成 1K。改为每个视角单独出图：先做一张锚图，再用它锁住其余视角的
        // 空间/物件/材质/光照/风格，分辨率不再被格子数除。
        const { scenes: currentScenes } = useSceneStore.getState();
        const parentScene = currentScenes.find(s => s.id === parentSceneId);
        if (!parentScene) {
          throw new Error('父场景已被删除');
        }
        const parentSceneName = parentScene.name || parentScene.location;

        // 锚图相关：本次新生成的锚图数据（专用锚图才需要单独存盘），以及它挂在哪张视角上
        let hdAnchorDataUrl: string | null = null;
        let hdAnchorViewpointId: string | null = null;
        // 逐视角生成的结果，用于写回父场景并在卡片上持久显示（成功/失败/未启用）
        let hdGenerationFailure: string | null = null;
        let hdGenerationSucceeded = 0;
        let hdGenerationElapsedMs = 0;
        let hdGenerationFailures: Array<{ viewpointId: string; name: string; error: string }> = [];
        let hdGenerationRecovered = 0;
        /** 视角 id → 本次实际使用的提示词（保存子场景 + 父场景台账；切割模式回退现场推导） */
        let promptsByVpId: Record<string, string> = {};
        /** 锚图提示词：父场景封面（锚图）用的就是它，落盘后右侧详情也能看/改 */
        let hdAnchorPrompt: string | null = null;
        /** 并发体检的紧凑结论，写进 hdGeneration.message 供事后复盘 */
        let hdGenerationSpeedNote = '';
        /** 体检明细：配置并发 / 实测峰值在飞 / 单张耗时，落盘后可直接复盘 */
        let hdGenerationDiagnostics: {
          concurrency?: number;
          peakInFlight?: number;
          avgMs?: number;
          anchorMs?: number;
          timings?: Array<{ name: string; ms: number; refs: number }>;
        } = {};

        if (viewpointHdMode === 'per-viewpoint') {
          const vpList = effectiveViewpoints.map(vp => ({
            id: vp.id,
            name: vp.name,
            nameEn: vp.nameEn,
            keyProps: vp.keyProps,
            keyPropsEn: vp.keyPropsEn,
            gridIndex: vp.gridIndex,
          }));
          // 切割格作为「构图参考图」——只提供机位构图，不提供像素细节
          const framingRefs: Record<string, string> = {};
          for (const [vpId, data] of Object.entries(viewpointImagesMap)) {
            framingRefs[vpId] = data.imageUrl;
          }

          setContactSheetTask(parentSceneId, {
            status: 'splitting',
            progress: 70,
            message: `正在逐视角生成 2K 高清图（共 ${vpList.length} 个视角）...`,
          });

          const previousRef = parentScene.referenceImage;
          let vpGen: Awaited<ReturnType<typeof generateViewpointImages>> | null = null;
          // 面板侧也计一次时：抛错时 vpGen 为 null，拿不到模块内统计的耗时
          const hdStartedAt = Date.now();
          try {
            vpGen = await generateViewpointImages({
              scene: {
                name: parentSceneName,
                location: parentScene.location,
                visualPrompt: parentScene.visualPrompt,
                notes: parentScene.notes,
                time: parentScene.time,
                atmosphere: parentScene.atmosphere,
                architectureStyle: parentScene.architectureStyle,
                colorPalette: parentScene.colorPalette,
                eraDetails: parentScene.eraDetails,
                lightingDesign: parentScene.lightingDesign,
                spatialLayout: parentScene.spatialLayout,
                keyProps: parentScene.keyProps,
                tags: parentScene.tags,
              },
              viewpoints: vpList,
              aspectRatio: snapshotAspectRatio,
              resolution: viewpointResolution,
              styleId: parentScene.styleId || snapshotStyleId,
              anchorImage: previousRef,
              // 关掉构图参考图时传空对象：少一张参考图，单张能快多少由并发体检给出数字
              framingRefs: viewpointUseFramingRefs ? framingRefs : {},
              concurrency: viewpointConcurrency,
              onProgress: (p) => {
                setContactSheetTask(parentSceneId, {
                  status: 'splitting',
                  progress: Math.min(78, 70 + Math.round((p.completed / Math.max(1, p.total)) * 8)),
                  message: p.message,
                });
              },
            });
          } catch (hdError) {
            // 逐视角生成整体失败（例如锚图超时）时降级为切割结果，不让整条流水线前功尽弃。
            // 但这必须**醒目且持久**：整个功能的意义就是"别再糊"，若只弹一条 4 秒的 warning，
            // 用户只会看到"依旧很模糊"，完全不知道它根本没生效（实测就是这么发生的）。
            const msg = hdError instanceof Error ? hdError.message : String(hdError);
            console.error('[AutoContactSheet] 逐视角 2K 生成失败，降级为切割结果:', hdError);
            hdGenerationElapsedMs = Date.now() - hdStartedAt;
            hdGenerationFailure = `${msg}（逐视角链路已耗时 ${Math.round(hdGenerationElapsedMs / 1000)} 秒）`;
            toast.error(`逐视角 2K 生成失败，已退回联合图切割结果：${msg}`, { duration: 15000 });
          }

          if (vpGen) {
            const hdIds = Object.keys(vpGen.images);
            hdGenerationSucceeded = hdIds.length;
            hdGenerationElapsedMs = vpGen.elapsedMs || (Date.now() - hdStartedAt);
            hdGenerationFailures = vpGen.failures.map(f => ({
              viewpointId: f.viewpointId,
              name: f.name,
              error: f.error,
            }));
            hdGenerationRecovered = vpGen.recoveredViewpointIds.length;
            // 每张视角图实际用的提示词（含锚图顶替成片的视角）→ 落盘给子场景/父场景台账
            promptsByVpId = { ...vpGen.prompts };
            // 锚图提示词 → 作为父场景封面的「概念图生成提示词」
            hdAnchorPrompt = vpGen.anchorPrompt ?? null;
            console.log('[AutoContactSheet] 逐视角 2K 生成完成:', {
              requested: vpList.length,
              succeeded: hdIds.length,
              failed: vpGen.failures.length,
              parallelism: vpGen.parallelism,
              warnings: vpGen.warnings,
            });
            // 并发体检结论要持久留在界面上：它决定了「下次该不该调并发」
            if (vpGen.parallelism) {
              // 结论与明细都要留下：结论给人看，明细给复盘用
              setLastParallelismVerdict(
                [vpGen.parallelism.verdict, vpGen.costComparison].filter(Boolean).join(' '),
              );
              const p = vpGen.parallelism;
              hdGenerationSpeedNote = ` · 配置并发 ${p.concurrentCount}，实测峰值 ${p.peakInFlight} 条在飞`
                + `，单张约 ${Math.round(p.avgMs / 1000)} 秒`;
              hdGenerationDiagnostics = {
                concurrency: p.concurrentCount,
                peakInFlight: p.peakInFlight,
                avgMs: p.avgMs,
                anchorMs: vpGen.anchorMs,
                timings: (vpGen.timings ?? []).map((t) => ({
                  name: t.name,
                  ms: Math.max(0, t.endedAt - t.startedAt),
                  refs: t.refCount ?? 0,
                })),
              };
            }

            // 成功的高清图覆盖切割小图；失败的视角保留切割结果兜底
            for (const vpId of hdIds) {
              viewpointImagesMap[vpId] = {
                ...viewpointImagesMap[vpId],
                imageUrl: vpGen.images[vpId],
                gridIndex: viewpointImagesMap[vpId]?.gridIndex ?? 0,
              };
            }

            // 锚图不一定属于任何视角（没有合适宽景视角时会另生成一张专用锚图），
            // 它是整个场景最好的「建立镜头」，要留作父场景封面，否则就白白丢掉了。
            if (vpGen.anchorGenerated && vpGen.anchorImage) {
              if (vpGen.anchorViewpointId) {
                // 锚图同时是某个视角的成片：复用它，阶段 3 不再重复存盘
                hdAnchorViewpointId = vpGen.anchorViewpointId;
              } else {
                // 专用锚图：不挂任何视角，需要单独存一份
                hdAnchorDataUrl = vpGen.anchorImage;
              }
            }

            if (vpGen.failures.length > 0) {
              toast.warning(
                `${vpGen.failures.length} 个视角 2K 重生成失败，已保留切割小图：`
                + vpGen.failures.map(f => f.name).join('、'),
              );
            }
            if (vpGen.warnings.length > 0) {
              toast.warning(vpGen.warnings[0], { duration: 8000 });
            }
          }
        }

        // ==================== 阶段 3: 保存子场景 ====================
        setContactSheetTask(parentSceneId, { status: 'saving', progress: 80, message: '正在保存视角...' });

        const targetFolderId = parentScene.folderId;
        const createdVariantIds: string[] = [];

        // 补全分镜 shotIds — 使用 effectiveViewpoints（含 fallback）
        let viewpointsToSave = effectiveViewpoints.map((vp) => ({
          ...vp,
          shotIds: [...(vp.shotIds || [])],
        }));

        const sceneShots = findShotsForLibraryScene(
          { name: parentSceneName, location: parentScene.location, scriptSceneId: parentScene.scriptSceneId },
          currentProject?.scriptData?.scenes,
          allShots,
        );

        if (sceneShots.length > 0) {
          const assignedShotIds = new Set(viewpointsToSave.flatMap(vp => vp.shotIds || []));
          const unassignedShots = sceneShots.filter(shot => !assignedShotIds.has(shot.id));
          for (const shot of unassignedShots) {
            const shotIndexInScene = sceneShots.findIndex(s => s.id === shot.id);
            const vpIndex = shotIndexInScene % viewpointsToSave.length;
            viewpointsToSave[vpIndex].shotIds.push(shot.id);
          }
        }

        console.log('[AutoContactSheet] 阶段3: 准备保存子场景, viewpointsToSave:', viewpointsToSave.length, 'viewpointImagesMap条目:', Object.keys(viewpointImagesMap).length);

        // 补齐提示词台账：逐视角拿到了就用逐视角的；切割模式/降级时按同一规则现场推导
        const vpListForPrompts = viewpointsToSave.map(vp => ({
          id: vp.id,
          name: vp.name,
          nameEn: vp.nameEn,
          keyProps: vp.keyProps,
          keyPropsEn: vp.keyPropsEn,
          gridIndex: vp.gridIndex,
        }));
        for (const vp of vpListForPrompts) {
          if (!promptsByVpId[vp.id]) {
            promptsByVpId[vp.id] = buildViewpointPromptForViewpoint(
              {
                name: parentSceneName,
                location: parentScene.location,
                visualPrompt: parentScene.visualPrompt,
                notes: parentScene.notes,
                time: parentScene.time,
                atmosphere: parentScene.atmosphere,
                architectureStyle: parentScene.architectureStyle,
                colorPalette: parentScene.colorPalette,
                eraDetails: parentScene.eraDetails,
                lightingDesign: parentScene.lightingDesign,
                spatialLayout: parentScene.spatialLayout,
                keyProps: parentScene.keyProps,
                tags: parentScene.tags,
              },
              vpListForPrompts,
              vp,
              { aspectRatio: snapshotAspectRatio, styleId: parentScene.styleId || snapshotStyleId, withAnchorRef: true, withFramingRef: false },
            );
          }
        }

        // 视角 id → 子场景图在本地的落盘路径（锚图命中视角时复用它当父场景封面，避免重复存盘）
        const childImagePathByViewpointId: Record<string, string> = {};

        for (const vp of viewpointsToSave) {
          const imgData = viewpointImagesMap[vp.id];
          if (!imgData) {
            console.warn(`[AutoContactSheet] 跳过视角 ${vp.name}: viewpointImagesMap 中无对应数据 (id=${vp.id})`);
            continue;
          }

          const variantName = `${parentSceneName}-${vp.name}`;
          const safeName = variantName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_');
          const localPath = await saveImageToLocal(
            imgData.imageUrl,
            'scenes',
            `${safeName}_${Date.now()}.png`
          );
          if (localPath.startsWith('local-image://')) {
            childImagePathByViewpointId[vp.id] = localPath;
          }

          const variantId = addScene({
            name: variantName,
            location: parentScene.location,
            time: parentScene.time || 'day',
            atmosphere: parentScene.atmosphere || 'peaceful',
            visualPrompt: parentScene.visualPrompt,
            referenceImage: localPath,
            styleId: parentScene.styleId || snapshotStyleId,
            folderId: targetFolderId,
            projectId: parentScene.projectId ?? snapshotProjectId ?? undefined,
            tags: parentScene.tags,
            parentSceneId: parentScene.id,
            viewpointId: vp.id,
            viewpointName: vp.name,
            shotIds: vp.shotIds,
            isViewpointVariant: true,
            // 这张图实际用的提示词（右侧详情面板展示 + 单独重生成的编辑起点）
            viewpointPrompt: promptsByVpId[vp.id],
          } as any);
          createdVariantIds.push(variantId);

          const aiFolder = getOrCreateCategoryFolder('ai-image');
          addMediaFromUrl({
            url: localPath,
            name: `场景-${variantName}`,
            type: 'image',
            source: 'ai-image',
            folderId: aiFolder,
            projectId: parentScene.projectId ?? snapshotProjectId ?? undefined,
          });
        }

        // 保存联合图到父场景（同时兼容 base64 和 imageForSplit 已转换过的）
        let localContactSheet: string | null = imageForSplit || generatedImageUrl;
        const imageToSave = imageForSplit || generatedImageUrl;
        if (imageToSave && (imageToSave.startsWith('data:') || imageToSave.startsWith('http'))) {
          const csPath = await saveImageToLocal(
            imageToSave,
            'scenes',
            `contact-sheet-${parentScene.id}_${Date.now()}.png`
          );
          if (csPath.startsWith('local-image://')) {
            localContactSheet = csPath;
            const csAiFolder = getOrCreateCategoryFolder('ai-image');
            addMediaFromUrl({
              url: csPath,
              name: `联合图-${parentSceneName}`,
              type: 'image',
              source: 'ai-image',
              folderId: csAiFolder,
              projectId: parentScene.projectId ?? snapshotProjectId ?? undefined,
            });
          }
        }

        // 锚图作为父场景封面：
        // - 锚图命中了某个宽景视角 → 直接复用那张子场景图，不重复存盘
        // - 否则是「专用锚图」→ 单独存一份并归档到素材库
        let localAnchorPath: string | null = null;
        if (hdAnchorViewpointId && childImagePathByViewpointId[hdAnchorViewpointId]) {
          localAnchorPath = childImagePathByViewpointId[hdAnchorViewpointId];
          console.log('[AutoContactSheet] 父场景封面复用锚图所在的视角图:', hdAnchorViewpointId);
        } else if (hdAnchorDataUrl) {
          const anchorPath = await saveImageToLocal(
            hdAnchorDataUrl,
            'scenes',
            `anchor-${parentScene.id}_${Date.now()}.png`,
          );
          if (anchorPath.startsWith('local-image://')) {
            localAnchorPath = anchorPath;
            const anchorAiFolder = getOrCreateCategoryFolder('ai-image');
            addMediaFromUrl({
              url: anchorPath,
              name: `场景锚图-${parentSceneName}`,
              type: 'image',
              source: 'ai-image',
              folderId: anchorAiFolder,
              projectId: parentScene.projectId ?? snapshotProjectId ?? undefined,
            });
          }
        }

        const viewpointsData = viewpointsToSave.map(vp => ({
          id: vp.id,
          name: vp.name,
          nameEn: vp.nameEn,
          shotIds: vp.shotIds,
          keyProps: vp.keyProps,
          // 英文道具也要落盘：补跑失败视角时物件台账要靠它逐字还原
          keyPropsEn: vp.keyPropsEn,
          gridIndex: vp.gridIndex,
        }));
        updateScene(parentScene.id, {
          contactSheetImage: localContactSheet,
          viewpoints: viewpointsData,
          // 每张视角图实际用的提示词台账（右侧详情面板展示 + 单独重生成的编辑起点）
          viewpointPrompts: { ...(parentScene.viewpointPrompts || {}), ...promptsByVpId },
          // 锚图提示词作为父场景封面（概念图）的生成提示词
          ...(hdAnchorPrompt ? { lastImagePrompt: hdAnchorPrompt } : {}),
          // 逐视角生图的结局写进场景，卡片上会持久显示 —— 避免"糊了但不知道原因"
          hdGeneration: viewpointHdMode === 'per-viewpoint'
            ? (hdGenerationFailure
                ? {
                    status: 'failed' as const,
                    message: hdGenerationFailure,
                    at: Date.now(),
                    // 整条链路挂了 = 所有视角都还是切割小图，都可补跑
                    failedViewpointIds: viewpointsToSave.map(v => v.id),
                    ...hdGenerationDiagnostics,
                  }
                : hdGenerationFailures.length > 0
                  // 部分成功：可用，但必须让用户知道哪几张还是切割小图、以及为什么
                  ? {
                      status: 'partial' as const,
                      message: `逐视角 ${viewpointResolution}：${hdGenerationSucceeded}/${viewpointsToSave.length} 张 · ${Math.round(hdGenerationElapsedMs / 1000)} 秒`
                        + ` · 未成功：${hdGenerationFailures.map(f => `${f.name}（${f.error}）`).join('；')}`
                        + hdGenerationSpeedNote,
                      at: Date.now(),
                      // 记住失败的是哪几个视角，好让「重试失败视角」只补跑这些
                      failedViewpointIds: hdGenerationFailures.map(f => f.viewpointId),
                      ...hdGenerationDiagnostics,
                    }
                  : {
                      status: 'ok' as const,
                      message: `逐视角 ${viewpointResolution}：${hdGenerationSucceeded}/${viewpointsToSave.length} 张 · ${Math.round(hdGenerationElapsedMs / 1000)} 秒`
                        + (hdGenerationRecovered > 0 ? `（其中 ${hdGenerationRecovered} 张重试后成功）` : '')
                        + hdGenerationSpeedNote,
                      at: Date.now(),
                      ...hdGenerationDiagnostics,
                    })
            : { status: 'skipped' as const, message: '当前为联合图切割模式', at: Date.now() },
          ...(localAnchorPath ? { referenceImage: localAnchorPath } : {}),
        } as any);

        // ==================== 完成 ====================
        console.log('[AutoContactSheet] ✅ 流水线完成:', {
          parentSceneId,
          childScenesCreated: createdVariantIds.length,
          splitResultsCount: splitResults.length,
          viewpointsMapped: Object.keys(viewpointImagesMap).length,
        });
        setContactSheetTask(parentSceneId, { status: 'done', progress: 100, message: `完成，已创建 ${createdVariantIds.length} 个子场景` });
        if (createdVariantIds.length > 0) {
          toast.success(`场景「${parentSceneName}」联合图已切割保存，共 ${createdVariantIds.length} 个视角子场景（点击展开查看）`);
        } else {
          toast.warning(`场景「${parentSceneName}」联合图已保存，但未能创建子场景（切割结果: ${splitResults.length} 个）`);
        }

        // 3秒后清除完成状态
        setTimeout(() => {
          setContactSheetTask(parentSceneId, null);
        }, 3000);

        resolve(true);
      } catch (error) {
        const err = error as Error;
        console.error('[AutoContactSheet] 自动流水线失败:', err);
        setContactSheetTask(parentSceneId, { status: 'error', progress: 0, message: err.message });
        toast.error(`场景联合图自动生成失败: ${err.message}`);
        // 10秒后清除错误状态
        setTimeout(() => {
          setContactSheetTask(parentSceneId, null);
        }, 10000);
        resolve(false);
      }
    })();
    });
  };

  // ===== 场景批量生成队列消费（剧本「生成本集场景背景」/ 画廊「重新生成联合图」共用）=====
  const autoGenerateRef = useRef(handleAutoGenerateContactSheet);
  autoGenerateRef.current = handleAutoGenerateContactSheet;
  const pendingSceneQueueLength = useMediaPanelStore((s) => s.pendingSceneQueue.length);
  const sceneQueueRunningRef = useRef(false);
  useEffect(() => {
    const runSceneQueueIfNeeded = async () => {
      if (sceneQueueRunningRef.current) return;
      if (useMediaPanelStore.getState().pendingSceneQueue.length === 0) return;
      sceneQueueRunningRef.current = true;
      let done = 0;
      let failed = 0;
      let handled = 0;
      try {
        for (;;) {
          const item = useMediaPanelStore.getState().shiftPendingSceneQueue();
          if (!item) break;
          handled++;
          try {
            // 填充左栏状态（流水线快照依赖这些状态）
            setName(item.name || '');
            setLocation(item.location || '');
            if (item.time) setTime(item.time);
            if (item.atmosphere) setAtmosphere(item.atmosphere);
            if (item.visualPrompt) setVisualPrompt(item.visualPrompt);
            if (item.tags) setTags(item.tags);
            if (item.notes) setNotes(item.notes);
            if (item.styleId) setStyleId(item.styleId);
            setPendingContactSheetPrompts(item.contactSheetPrompts || []);
            setPendingViewpoints(item.viewpoints || []);
            setExtractedViewpoints([]);
            setSplitViewpointImages({});
            setContactSheetImage(null);

            const pages = item.contactSheetPrompts?.length ?? 0;
            if (pages === 0) {
              console.warn('[SceneQueue] 队列项缺少联合图提示词，跳过:', item.name);
              failed++;
              continue;
            }

            let sceneOk = false;
            for (let page = 0; page < pages; page++) {
              const pagePrompt = item.contactSheetPrompts![page];
              setCurrentPageIndex(page);
              setContactSheetPrompt(pagePrompt.prompt);
              setContactSheetPromptZh(pagePrompt.promptZh || null);
              if (pagePrompt.gridLayout?.rows === 2 && pagePrompt.gridLayout?.cols === 2) {
                setContactSheetLayout('2x2');
              } else {
                setContactSheetLayout('3x3');
              }
              const callOpts = item.targetParentSceneId
                ? { parentSceneId: item.targetParentSceneId }
                : (page === 0 && item.sourceScriptSceneId ? { scriptSceneId: item.sourceScriptSceneId } : {});
              const ok = await autoGenerateRef.current(callOpts);
              if (!ok) break;
              sceneOk = true;
            }
            if (sceneOk) done++; else failed++;
          } catch (err) {
            console.error('[SceneQueue] 场景处理异常:', item.name, err);
            failed++;
          }
        }
        if (handled > 0) {
          if (failed === 0) toast.success(`批量场景生成完成：${done} 个场景已保存`);
          else toast.warning(`批量场景生成完成：成功 ${done} 个，失败 ${failed} 个`);
        }
      } finally {
        sceneQueueRunningRef.current = false;
      }
      // 执行期间可能又有新任务入队（如用户又点了批量按钮），继续处理
      if (useMediaPanelStore.getState().pendingSceneQueue.length > 0) {
        await runSceneQueueIfNeeded();
      }
    };
    void runSceneQueueIfNeeded();
  }, [pendingSceneQueueLength]);

  /**
   * 清除批量四视图状态
   */
  const handleClearBatchOrthographic = () => {
    setSavedChildSceneIds([]);
  };

  /**
   * 批量生成四视图（为所有子场景）
   */
  const handleBatchGenerateOrthographic = async () => {
    if (savedChildSceneIds.length === 0) {
      toast.error("没有可处理的子场景");
      return;
    }

    const featureConfig = getSceneImageFeatureConfig();
    if (!featureConfig) {
      toast.error(getSceneImageNotConfiguredMessage());
      return;
    }

    const { scenes, getSceneById } = useSceneStore.getState();
    const childScenes = savedChildSceneIds
      .map(id => scenes.find(s => s.id === id))
      .filter(Boolean) as Scene[];

    if (childScenes.length === 0) {
      toast.error("找不到子场景");
      return;
    }

    toast.info(`开始为 ${childScenes.length} 个子场景生成四视图...`);

    let successCount = 0;
    let failCount = 0;

    for (const childScene of childScenes) {
      try {
        // 生成四视图提示词
        const { anchor, walls } = extractSpatialAssets(childScene);
        const sceneName = childScene.name || childScene.location || 'the scene';
        const stylePreset = getStyleById(childScene.styleId || styleId);
        const styleTokens = stylePreset?.prompt || 'anime style';

        const promptEn = `A professional orthographic concept sheet arranged in a precise 2x2 grid, depicting ${sceneName} from four cardinal angles with perfect spatial continuity. ${styleTokens}, detailed environment concept art.

**Top-Left (Front View):** A direct front-facing shot of ${anchor}. Background: ${walls.south}.
**Top-Right (Back View):** A direct back-facing shot of ${anchor}. Background: ${walls.north}.
**Bottom-Left (Left Profile):** Side profile shot from the left. Background: ${walls.east}.
**Bottom-Right (Right Profile):** Side profile shot from the right. Background: ${walls.west}.

No characters, empty environment.`;

        const isRealistic = stylePreset?.category === 'real';
        const negativePrompt = isRealistic
          ? 'blurry, low quality, watermark, text, people, characters, anime, cartoon, distorted grid'
          : 'blurry, low quality, watermark, text, people, characters, distorted grid';

        // 收集参考图：优先用「全景」子场景 + 当前子场景图片
        const rawReferenceImages: string[] = [];
        
        // 1. 获取同一父场景下的「全景」子场景
        let overviewImage: string | null = null;
        if (childScene.parentSceneId) {
          const overviewScene = scenes.find(s => 
            s.parentSceneId === childScene.parentSceneId && 
            (s as any).viewpointId === 'overview'
          );
          if (overviewScene?.referenceImage) {
            overviewImage = overviewScene.referenceImage;
          }
          if (!overviewImage) {
            const overviewByName = scenes.find(s => 
              s.parentSceneId === childScene.parentSceneId && 
              (s.name?.includes('全景') || (s as any).viewpointName === '全景')
            );
            if (overviewByName?.referenceImage) {
              overviewImage = overviewByName.referenceImage;
            }
          }
        }
        
        if (overviewImage) {
          rawReferenceImages.push(overviewImage);
          console.log(`[批量四视图] ${childScene.name} 使用全景子场景作为参考`);
        }
        
        // 2. 添加子场景自身的图片
        if (childScene.referenceImage && childScene.referenceImage !== overviewImage) {
          rawReferenceImages.push(childScene.referenceImage);
        }

        // 将 local-image:// 转换为 base64 以传给 API
        const referenceImages: string[] = [];
        for (const ref of rawReferenceImages) {
          if (ref.startsWith('local-image://')) {
            const base64 = await readImageAsBase64(ref);
            if (base64) referenceImages.push(base64);
          } else {
            referenceImages.push(ref);
          }
        }

        // 生成图片（纯环境空镜保障）
        const result = await generateSceneImageAPI({
          prompt: (await ensureEnvironmentOnlyPrompt(promptEn)).prompt,
          negativePrompt,
          aspectRatio: orthographicAspectRatio,
          styleId: childScene.styleId || styleId,
          referenceImages: referenceImages.length > 0 ? referenceImages : undefined,
        });

        // 切割
        const splitResults = await splitStoryboardImage(result.imageUrl, {
          aspectRatio: orthographicAspectRatio,
          resolution: '2K',
          sceneCount: 4,
          options: { expectedRows: 2, expectedCols: 2, filterEmpty: false, edgeMarginPercent: 0.02 },
        });

        // 保存 4 个视角子场景
        const viewLabels = [
          { key: 'front', name: '正面', row: 0, col: 0 },
          { key: 'back', name: '背面', row: 0, col: 1 },
          { key: 'left', name: '左侧', row: 1, col: 0 },
          { key: 'right', name: '右侧', row: 1, col: 1 },
        ];

        for (const view of viewLabels) {
          const sr = splitResults.find(r => r.row === view.row && r.col === view.col);
          if (sr) {
            const safeName = `${childScene.name}-${view.name}`.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_');
            const localPath = await saveImageToLocal(
              sr.dataUrl,
              'scenes',
              `${safeName}_${Date.now()}.png`
            );
            addScene({
              name: `${childScene.name}-${view.name}`,
              location: childScene.location,
              time: childScene.time || 'day',
              atmosphere: childScene.atmosphere || 'peaceful',
              referenceImage: localPath,
              styleId: childScene.styleId || styleId,
              folderId: childScene.folderId,
              projectId: childScene.projectId ?? resourceProjectId ?? undefined,
              parentSceneId: childScene.id,
              viewpointId: view.key,
              viewpointName: view.name,
              isViewpointVariant: true,
            } as any);

            // 同步归档到素材库
            const batchAiFolder = getOrCreateCategoryFolder('ai-image');
            addMediaFromUrl({
              url: localPath,
              name: `场景-${childScene.name}-${view.name}`,
              type: 'image',
              source: 'ai-image',
              folderId: batchAiFolder,
              projectId: childScene.projectId ?? resourceProjectId ?? undefined,
            });
          }
        }

        successCount++;
        console.log(`[批量四视图] ${childScene.name} 完成`);
      } catch (err) {
        failCount++;
        console.error(`[批量四视图] ${childScene.name} 失败:`, err);
      }
    }

    setSavedChildSceneIds([]);
    toast.success(`批量四视图完成！成功 ${successCount} 个，失败 ${failCount} 个`);
  };

  // ========== 四视图（正交视图）功能 ==========

  /**
   * 从场景描述中提取空间资产
   */
  const extractSpatialAssets = (scene: Scene) => {
    const locationParts = (scene.location || '').split(/[,，、。；;\n]/).filter(Boolean);
    const visualParts = (scene.visualPrompt || '').split(/[,，、。；;\n]/).filter(Boolean);
    
    // 尝试识别场景中的主要物体作为 ANCHOR
    const commonAnchors = ['桌', '椅', '床', '沙发', '柜', '台', '架', '灯', '门', '窗'];
    let anchor = locationParts[0] || scene.name || 'the central object';
    for (const part of [...locationParts, ...visualParts]) {
      for (const keyword of commonAnchors) {
        if (part.includes(keyword)) {
          anchor = part.trim();
          break;
        }
      }
    }

    // 生成四面墙的描述
    const wallDescriptions = {
      north: '窗户和自然光',
      south: '入口门',
      west: '装饰墙或书架',
      east: '家具或陈设',
    };

    // 从视觉描述中尝试提取墙面信息
    const wallKeywords = {
      window: ['窗', 'window', '阳光', 'sunlight'],
      door: ['门', 'door', '入口', 'entrance'],
      shelf: ['架', 'shelf', '柜', 'cabinet', '书'],
      decoration: ['画', '装饰', 'decoration', 'art'],
    };

    for (const part of [...locationParts, ...visualParts]) {
      if (wallKeywords.window.some(k => part.includes(k))) {
        wallDescriptions.north = part.trim();
      } else if (wallKeywords.door.some(k => part.includes(k))) {
        wallDescriptions.south = part.trim();
      } else if (wallKeywords.shelf.some(k => part.includes(k))) {
        wallDescriptions.west = part.trim();
      } else if (wallKeywords.decoration.some(k => part.includes(k))) {
        wallDescriptions.east = part.trim();
      }
    }

    return { anchor, walls: wallDescriptions };
  };

  /**
   * 生成四视图（正交视图）提示词
   */
  const handleGenerateOrthographicPrompt = () => {
    if (!selectedScene) {
      toast.error("请先选择场景");
      return;
    }

    const { anchor, walls } = extractSpatialAssets(selectedScene);
    const sceneName = selectedScene.name || selectedScene.location || 'the scene';
    
    // 获取风格 tokens
    const stylePreset = getStyleById(styleId);
    const styleTokens = stylePreset?.prompt || 'anime style';

    // 英文提示词
    const promptEn = `A professional orthographic concept sheet arranged in a precise 2x2 grid, depicting ${sceneName} from four cardinal angles with perfect spatial continuity. ${styleTokens}, detailed environment concept art.

**Top-Left (Front View):**
A direct front-facing shot of ${anchor}. We see the front details clearly. The background is the wall behind it, featuring ${walls.south}.

**Top-Right (Back View):**
A direct back-facing shot of ${anchor}. We see the rear structure. The background is the wall the object is facing, featuring ${walls.north}.

**Bottom-Left (Left Profile):**
A side profile shot of ${anchor} from the left. The background is the opposite wall, strictly featuring ${walls.east}.

**Bottom-Right (Right Profile):**
A side profile shot of ${anchor} from the right. The background is the opposite wall, strictly featuring ${walls.west}.

Unified by flat, neutral cinematic lighting to ensure texture visibility. No characters, empty environment.`;

    // 中文提示词
    const promptZh = `专业正交概念图，精确的 2x2 网格排列，展示「${sceneName}」的四个基本视角，保持完美的空间连续性。${stylePreset?.name || '动画风格'}，详细的环境概念艺术。

**左上（正面视图）：**
${anchor} 的正面直视镜头。清晰展示正面细节。背景是其后方的墙壁，包含 ${walls.south}。

**右上（背面视图）：**
${anchor} 的背面直视镜头。展示后部结构。背景是物体面向的墙壁，包含 ${walls.north}。

**左下（左侧视图）：**
从左侧拍摄的 ${anchor} 侧面镜头。背景是对面的墙壁，严格包含 ${walls.east}。

**右下（右侧视图）：**
从右侧拍摄的 ${anchor} 侧面镜头。背景是对面的墙壁，严格包含 ${walls.west}。

使用平坦、中性的电影光照以确保纹理可见。无角色，空场景。`;

    setOrthographicPrompt(promptEn);
    setOrthographicPromptZh(promptZh);
    toast.success("四视图提示词已生成");
  };

  /**
   * 生成四视图图片
   */
  const handleGenerateOrthographicImage = async () => {
    if (!orthographicPrompt) {
      toast.error("请先生成提示词");
      return;
    }

    const featureConfig = getSceneImageFeatureConfig();
    if (!featureConfig) {
      toast.error(getSceneImageNotConfiguredMessage());
      return;
    }

    setIsGeneratingOrthographic(true);
    setOrthographicProgress(0);

    try {
      const stylePreset = getStyleById(styleId);
      const isRealistic = stylePreset?.category === 'real';
      const negativePrompt = isRealistic
        ? 'blurry, low quality, watermark, text, people, characters, anime, cartoon, distorted grid, uneven panels, asymmetric'
        : 'blurry, low quality, watermark, text, people, characters, distorted grid, uneven panels, asymmetric';

      setOrthographicProgress(20);

      // 收集参考图：优先使用「全景」子场景，而不是整张联合图
      const rawRefs: string[] = [];
      
      // 1. 尝试获取「全景」子场景的图片（最高优先级）
      let overviewImage: string | null = null;
      
      if (selectedScene?.parentSceneId) {
        const { scenes } = useSceneStore.getState();
        const overviewScene = scenes.find(s => 
          s.parentSceneId === selectedScene.parentSceneId && 
          (s as any).viewpointId === 'overview'
        );
        if (overviewScene?.referenceImage) {
          overviewImage = overviewScene.referenceImage;
          console.log('[Orthographic] 找到全景子场景作为参考');
        }
        
        if (!overviewImage) {
          const overviewByName = scenes.find(s => 
            s.parentSceneId === selectedScene.parentSceneId && 
            (s.name?.includes('全景') || (s as any).viewpointName === '全景')
          );
          if (overviewByName?.referenceImage) {
            overviewImage = overviewByName.referenceImage;
            console.log('[Orthographic] 按名称找到全景子场景');
          }
        }
      }
      
      if (overviewImage) {
        rawRefs.push(overviewImage);
        console.log('[Orthographic] 使用全景子场景作为主参考');
      }
      
      // 2. 添加当前选中场景的参考图
      if (selectedScene?.referenceImage && selectedScene.referenceImage !== overviewImage) {
        rawRefs.push(selectedScene.referenceImage);
        console.log('[Orthographic] 添加子场景图片作为辅助参考');
      }

      // 将 local-image:// 转换为 base64 以传给 API
      const referenceImages: string[] = [];
      for (const ref of rawRefs) {
        if (ref.startsWith('local-image://')) {
          const base64 = await readImageAsBase64(ref);
          if (base64) referenceImages.push(base64);
        } else {
          referenceImages.push(ref);
        }
      }

      const result = await generateSceneImageAPI({
        prompt: orthographicPrompt,
        negativePrompt,
        aspectRatio: orthographicAspectRatio,
        styleId,
        referenceImages: referenceImages.length > 0 ? referenceImages : undefined,
      });

      setOrthographicProgress(100);
      setOrthographicImage(result.imageUrl);
      toast.success("四视图生成成功，可以进行切割");
    } catch (error) {
      const err = error as Error;
      console.error('[Orthographic] 生成失败:', err);
      toast.error(`生成失败: ${err.message}`);
    } finally {
      setIsGeneratingOrthographic(false);
      setOrthographicProgress(0);
    }
  };

  /**
   * 上传四视图（备用）
   */
  const handleUploadOrthographic = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      setOrthographicImage(dataUrl);
      toast.success("四视图已上传，可以进行切割");
    };
    reader.readAsDataURL(file);
  };

  /**
   * 切割四视图 (2x2)
   */
  const handleSplitOrthographic = async () => {
    if (!orthographicImage) {
      toast.error("请先生成或上传四视图");
      return;
    }

    setIsSplitting(true);
    try {
      // 2x2 切割，支持 16:9 或 9:16
      const splitResults = await splitStoryboardImage(orthographicImage, {
        aspectRatio: orthographicAspectRatio, // 使用用户选择的宽高比
        resolution: '2K',
        sceneCount: 4,
        options: {
          expectedRows: 2,
          expectedCols: 2,
          filterEmpty: false,
          edgeMarginPercent: 0.02,
        },
      });

      // 映射到四个视角: 左上=正面, 右上=背面, 左下=左侧, 右下=右侧
      const viewMap: { front: string | null; back: string | null; left: string | null; right: string | null } = {
        front: null,
        back: null,
        left: null,
        right: null,
      };

      for (const sr of splitResults) {
        if (sr.row === 0 && sr.col === 0) viewMap.front = sr.dataUrl;
        if (sr.row === 0 && sr.col === 1) viewMap.back = sr.dataUrl;
        if (sr.row === 1 && sr.col === 0) viewMap.left = sr.dataUrl;
        if (sr.row === 1 && sr.col === 1) viewMap.right = sr.dataUrl;
      }

      setOrthographicViews(viewMap);
      toast.success("已切割为 4 个视角图片");
    } catch (error) {
      console.error('[Orthographic] 切割失败:', error);
      toast.error("切割失败，请检查图片格式");
    } finally {
      setIsSplitting(false);
    }
  };

  /**
   * 保存四视图到场景
   */
  const handleSaveOrthographicViews = async () => {
    if (!selectedScene) {
      toast.error("请先选择场景");
      return;
    }

    const { front, back, left, right } = orthographicViews;
    if (!front && !back && !left && !right) {
      toast.error("没有可保存的视角图片");
      return;
    }

    const parentSceneName = selectedScene.name || selectedScene.location;
    const createdIds: string[] = [];
    const viewLabels = [
      { key: 'front', name: '正面', nameEn: 'Front View', image: front },
      { key: 'back', name: '背面', nameEn: 'Back View', image: back },
      { key: 'left', name: '左侧', nameEn: 'Left View', image: left },
      { key: 'right', name: '右侧', nameEn: 'Right View', image: right },
    ];

    for (const view of viewLabels) {
      if (!view.image) continue;
      
      const variantName = `${parentSceneName}-${view.name}`;
      const safeName = variantName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_');
      const localPath = await saveImageToLocal(
        view.image,
        'scenes',
        `${safeName}_${Date.now()}.png`
      );
      const variantId = addScene({
        name: variantName,
        location: selectedScene.location,
        time: selectedScene.time || 'day',
        atmosphere: selectedScene.atmosphere || 'peaceful',
        visualPrompt: selectedScene.visualPrompt,
        referenceImage: localPath,
        styleId: selectedScene.styleId || styleId,
        folderId: selectedScene.folderId,
        projectId: selectedScene.projectId ?? resourceProjectId ?? undefined,
        tags: selectedScene.tags,
        parentSceneId: selectedScene.id,
        viewpointId: view.key,
        viewpointName: view.name,
        isViewpointVariant: true,
      } as any);
      
      // 同步归档到素材库
      const orthoAiFolder = getOrCreateCategoryFolder('ai-image');
      addMediaFromUrl({
        url: localPath,
        name: `场景-${variantName}`,
        type: 'image',
        source: 'ai-image',
        folderId: orthoAiFolder,
        projectId: selectedScene.projectId ?? resourceProjectId ?? undefined,
      });

      createdIds.push(variantId);
    }

    // 保存四视图原图到父场景
    updateScene(selectedScene.id, {
      orthographicImage,
    } as any);

    toast.success(`已创建 ${createdIds.length} 个正交视角场景`);
    
    // 清空状态
    setOrthographicPrompt(null);
    setOrthographicPromptZh(null);
    setOrthographicImage(null);
    setOrthographicViews({ front: null, back: null, left: null, right: null });
  };

  /**
   * 取消四视图操作
   */
  const handleCancelOrthographic = () => {
    setOrthographicPrompt(null);
    setOrthographicPromptZh(null);
    setOrthographicImage(null);
    setOrthographicViews({ front: null, back: null, left: null, right: null });
  };

  /**
   * 复制四视图提示词
   */
  const handleCopyOrthographicPrompt = (isEnglish: boolean) => {
    const prompt = isEnglish ? orthographicPrompt : orthographicPromptZh;
    if (!prompt) return;
    
    const stylePreset = getStyleById(styleId);
    const styleName = stylePreset?.name || styleId;
    
    const fullPrompt = isEnglish
      ? `=== Orthographic View Settings ===\nStyle: ${styleName}\nAspect Ratio: ${orthographicAspectRatio}\nGrid Layout: 2x2\n\n=== Prompt ===\n${prompt}`
      : `=== 四视图设置 ===\n视觉风格: ${styleName}\n宽高比: ${orthographicAspectRatio}\n网格布局: 2x2\n\n=== 提示词 ===\n${prompt}`;
    
    navigator.clipboard.writeText(fullPrompt);
    toast.success(isEnglish ? "英文提示词已复制" : "中文提示词已复制");
  };

  // ========== 四视图 UI ==========
  if (orthographicPrompt) {
    return (
      <div className="h-full flex flex-col">
        <div className="p-3 pb-2 border-b flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Box className="h-4 w-4" />
            <h3 className="font-medium text-sm">四视图（正交视图）</h3>
          </div>
          <Button variant="ghost" size="sm" onClick={handleCancelOrthographic}>
            取消
          </Button>
        </div>
        
        <ScrollArea className="flex-1 p-3">
          <div className="space-y-4">
            {/* 视觉风格 + 宽高比 */}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-2">
                <Label className="text-xs">视觉风格</Label>
                <StylePicker
                  value={styleId}
                  onChange={(id) => setStyleId(id)}
                  disabled={isGeneratingOrthographic}
                />
              </div>
              <div className="space-y-2">
                <Label className="text-xs">宽高比</Label>
                <Select value={orthographicAspectRatio} onValueChange={(v) => setOrthographicAspectRatio(v as '16:9' | '9:16')} disabled={isGeneratingOrthographic}>
                  <SelectTrigger className="h-8">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="16:9">16:9 横屏</SelectItem>
                    <SelectItem value="9:16">9:16 竖屏</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* 视角说明 */}
            <div className="space-y-2">
              <Label className="text-xs">视角布局 (2x2)</Label>
              <div className="grid grid-cols-2 gap-1.5 text-xs">
                <div className="p-2 rounded border bg-muted/50 text-center">
                  <span className="font-medium">正面</span>
                  <span className="text-muted-foreground block">Front View</span>
                </div>
                <div className="p-2 rounded border bg-muted/50 text-center">
                  <span className="font-medium">背面</span>
                  <span className="text-muted-foreground block">Back View</span>
                </div>
                <div className="p-2 rounded border bg-muted/50 text-center">
                  <span className="font-medium">左侧</span>
                  <span className="text-muted-foreground block">Left Profile</span>
                </div>
                <div className="p-2 rounded border bg-muted/50 text-center">
                  <span className="font-medium">右侧</span>
                  <span className="text-muted-foreground block">Right Profile</span>
                </div>
              </div>
            </div>

            {/* 参考图预览（自动获取） */}
            {(() => {
              // 计算参考图：优先用「全景」子场景
              const referenceImages: { label: string; src: string }[] = [];
              
              // 1. 查找「全景」子场景（最高优先级）
              let overviewImage: string | null = null;
              if (selectedScene?.parentSceneId) {
                const { scenes } = useSceneStore.getState();
                // 查找同一父场景的所有子场景，找 viewpointId='overview' 的那个
                const overviewScene = scenes.find(s => 
                  s.parentSceneId === selectedScene.parentSceneId && 
                  (s as any).viewpointId === 'overview'
                );
                if (overviewScene?.referenceImage) {
                  overviewImage = overviewScene.referenceImage;
                } else if (overviewScene?.referenceImageBase64) {
                  overviewImage = overviewScene.referenceImageBase64;
                }
                // 如果找不到，尝试按名称匹配
                if (!overviewImage) {
                  const overviewByName = scenes.find(s => 
                    s.parentSceneId === selectedScene.parentSceneId && 
                    (s.name?.includes('全景') || (s as any).viewpointName === '全景')
                  );
                  if (overviewByName?.referenceImage) {
                    overviewImage = overviewByName.referenceImage;
                  }
                }
              }
              if (overviewImage) {
                referenceImages.push({ label: '全景参考', src: overviewImage });
              }
              
              // 2. 当前子场景图片
              if (selectedScene?.referenceImage && selectedScene.referenceImage !== overviewImage) {
                referenceImages.push({ label: '当前视角', src: selectedScene.referenceImage });
              } else if (selectedScene?.referenceImageBase64 && selectedScene.referenceImageBase64 !== overviewImage) {
                referenceImages.push({ label: '当前视角', src: selectedScene.referenceImageBase64 });
              }
              
              if (referenceImages.length === 0) return null;
              
              return (
                <div className="space-y-2">
                  <Label className="text-xs">参考图（自动获取）</Label>
                  <div className="grid grid-cols-2 gap-2">
                    {referenceImages.map((ref, idx) => (
                      <div key={idx} className="space-y-1">
                        <div className="relative rounded overflow-hidden border bg-muted aspect-video">
                          <img 
                            src={ref.src} 
                            alt={ref.label}
                            className="w-full h-full object-cover"
                          />
                          <div className="absolute bottom-0 left-0 right-0 bg-black/60 text-white text-[10px] px-1.5 py-0.5 text-center">
                            {ref.label}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className="text-[10px] text-muted-foreground">
                    💡 使用「全景」子场景作为主参考，确保四视图风格一致
                  </p>
                </div>
              );
            })()}

            {/* 生成按钮 */}
            {!orthographicImage && (
              <div className="space-y-2">
                <Button 
                  onClick={handleGenerateOrthographicImage} 
                  className="w-full"
                  disabled={isGeneratingOrthographic}
                >
                  {isGeneratingOrthographic ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      生成中... {orthographicProgress}%
                    </>
                  ) : (
                    <>
                      <Box className="h-4 w-4 mr-2" />
                      生成四视图
                    </>
                  )}
                </Button>
                <div className="flex items-center gap-2">
                  <div className="flex-1 h-px bg-border" />
                  <span className="text-xs text-muted-foreground">或</span>
                  <div className="flex-1 h-px bg-border" />
                </div>
                <label className="block">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleUploadOrthographic}
                    className="hidden"
                    disabled={isGeneratingOrthographic}
                  />
                  <div className="flex items-center justify-center gap-2 p-2 border border-dashed rounded-lg cursor-pointer hover:border-primary hover:bg-muted/50 transition-colors">
                    <Upload className="h-3 w-3 text-muted-foreground" />
                    <span className="text-xs text-muted-foreground">上传已有图片</span>
                  </div>
                </label>
              </div>
            )}

            {/* 提示词（默认展开，可编辑，根据语言偏好只显示一种） */}
            <details className="group" open>
              <summary className="flex items-center gap-1 text-xs text-muted-foreground cursor-pointer hover:text-foreground">
                <span className="group-open:rotate-90 transition-transform">▶</span>
                四视图提示词（可编辑，修改后直接用于生成）
              </summary>
              <div className="mt-2 space-y-2">
                {(() => {
                  const effectiveLang = promptLanguage || scriptProject?.promptLanguage || 'zh';
                  const isZh = effectiveLang === 'zh' || effectiveLang === 'zh+en';
                  const langLabel = isZh ? '中文' : 'English';
                  const currentValue = isZh
                    ? (orthographicPromptZh || orthographicPrompt || '')
                    : (orthographicPrompt || orthographicPromptZh || '');
                  return (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <Label className="text-xs">生成提示词（{langLabel}，修改后直接用于生成）</Label>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-5 px-2 text-xs"
                          onClick={() => handleCopyOrthographicPrompt(isZh ? false : true)}
                        >
                          <Copy className="h-3 w-3 mr-1" />复制
                        </Button>
                      </div>
                      <Textarea
                        value={currentValue}
                        onChange={(e) => {
                          if (isZh) {
                            setOrthographicPromptZh(e.target.value);
                            // 同步更新实际发送的提示词
                            setOrthographicPrompt(e.target.value);
                          } else {
                            setOrthographicPrompt(e.target.value);
                          }
                        }}
                        className="min-h-[200px] text-xs resize-y"
                      />
                    </div>
                  );
                })()}
              </div>
            </details>

            {/* 四视图预览 */}
            {orthographicImage && (
              <div className="space-y-2">
                <Label className="text-xs">四视图预览 ({orthographicAspectRatio})</Label>
                <div className={`relative rounded-lg overflow-hidden border bg-muted ${orthographicAspectRatio === '16:9' ? 'aspect-video' : 'aspect-[9/16]'}`}>
                  <img 
                    src={orthographicImage} 
                    alt="四视图预览"
                    className="w-full h-full object-contain"
                  />
                </div>
                <Button 
                  onClick={handleSplitOrthographic} 
                  className="w-full" 
                  disabled={isSplitting}
                >
                  {isSplitting ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      切割中...
                    </>
                  ) : (
                    <>
                      <Scissors className="h-4 w-4 mr-2" />
                      切割为 4 个视角
                    </>
                  )}
                </Button>
              </div>
            )}

            {/* 切割结果预览 */}
            {(orthographicViews.front || orthographicViews.back || orthographicViews.left || orthographicViews.right) && (
              <div className="space-y-2">
                <Label className="text-xs">切割结果</Label>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { key: 'front', name: '正面', image: orthographicViews.front },
                    { key: 'back', name: '背面', image: orthographicViews.back },
                    { key: 'left', name: '左侧', image: orthographicViews.left },
                    { key: 'right', name: '右侧', image: orthographicViews.right },
                  ].map((view) => (
                    <div key={view.key} className="space-y-1">
                      <div className={`relative rounded overflow-hidden border bg-muted ${orthographicAspectRatio === '16:9' ? 'aspect-video' : 'aspect-[9/16]'}`}>
                        {view.image ? (
                          <img 
                            src={view.image} 
                            alt={view.name}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center">
                            <ImageIcon className="h-4 w-4 text-muted-foreground" />
                          </div>
                        )}
                      </div>
                      <div className="text-[10px] text-center text-muted-foreground">
                        {view.name}
                      </div>
                    </div>
                  ))}
                </div>
                <Button onClick={handleSaveOrthographicViews} className="w-full">
                  <Check className="h-4 w-4 mr-2" />
                  保存视角图片到场景
                </Button>
              </div>
            )}
          </div>
        </ScrollArea>

        <div className="p-3 border-t">
          <p className="text-xs text-muted-foreground text-center">
            💡 四视图可保证场景在不同机位下的空间一致性
          </p>
        </div>
      </div>
    );
  }

  // If showing contact sheet mode
  if (contactSheetPrompt) {
    const totalPages = pendingContactSheetPrompts.length;
    const hasMultiplePages = totalPages > 1;
    
    // 获取当前页的视角数据（带分镜序号）
    const currentPageViewpointsWithIndexes = pendingViewpoints
      .filter(v => v.pageIndex === currentPageIndex)
      .sort((a, b) => a.gridIndex - b.gridIndex);

    // 当前页要展示的视角（切割结果/提示词弹窗共用）
    const currentPageVpsAll = pendingViewpoints.filter(v => v.pageIndex === currentPageIndex);
    const viewpointsToDisplay = currentPageVpsAll.length > 0 ? currentPageVpsAll : extractedViewpoints;
    const dialogVp = viewpointsToDisplay.find(v => v.id === promptDialogViewpointId);
    
    return (
      <div className="h-full flex flex-col">
        <div className="p-3 pb-2 border-b flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h3 className="font-medium text-sm">多视角联合图</h3>
            {hasMultiplePages && (
              <span className="text-xs text-muted-foreground">
                ({currentPageIndex + 1}/{totalPages})
              </span>
            )}
          </div>
          <Button variant="ghost" size="sm" onClick={handleCancelContactSheet}>
            取消
          </Button>
        </div>
        
        <ScrollArea className="flex-1 p-3">
          <div className="space-y-4">
            {/* 分页控制 */}
            {hasMultiplePages && (
              <div className="flex items-center justify-between p-2 rounded bg-muted/50">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={currentPageIndex === 0}
                  onClick={() => {
                    const newIndex = currentPageIndex - 1;
                    setCurrentPageIndex(newIndex);
                    const page = pendingContactSheetPrompts[newIndex];
                    setContactSheetPrompt(page.prompt);
                    setContactSheetPromptZh(page.promptZh);
                    setContactSheetImage(null);
                    setSplitViewpointImages({});
                  }}
                >
                  上一页
                </Button>
                <span className="text-xs">
                  联合图 {currentPageIndex + 1} / {totalPages}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={currentPageIndex >= totalPages - 1}
                  onClick={() => {
                    const newIndex = currentPageIndex + 1;
                    setCurrentPageIndex(newIndex);
                    const page = pendingContactSheetPrompts[newIndex];
                    setContactSheetPrompt(page.prompt);
                    setContactSheetPromptZh(page.promptZh);
                    setContactSheetImage(null);
                    setSplitViewpointImages({});
                  }}
                >
                  下一页
                </Button>
              </div>
            )}
            
            {/* 视觉风格 + 宽高比 + 布局选择 */}
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-2">
                  <Label className="text-xs">视觉风格</Label>
                  <StylePicker
                    value={styleId}
                    onChange={(id) => setStyleId(id)}
                    disabled={isGeneratingContactSheet}
                  />
                </div>
                <div className="space-y-2">
                  <Label className="text-xs">宽高比</Label>
                  <Select value={contactSheetAspectRatio} onValueChange={(v) => setContactSheetAspectRatio(v as '16:9' | '9:16')} disabled={isGeneratingContactSheet}>
                    <SelectTrigger className="h-8">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="16:9">16:9 横屏</SelectItem>
                      <SelectItem value="9:16">9:16 竖屏</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {/* 布局选择 */}
              <div className="space-y-2">
                <Label className="text-xs">网格布局</Label>
                <Select value={contactSheetLayout} onValueChange={(v) => handleContactSheetLayoutChange(v as ContactSheetLayout)} disabled={isGeneratingContactSheet}>
                  <SelectTrigger className="h-8">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="2x2">2×2 (4格)</SelectItem>
                    <SelectItem value="3x3">3×3 (9格)</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-[10px] text-muted-foreground">
                  {(() => {
                    const dims = getLayoutDimensions(contactSheetLayout, contactSheetAspectRatio);
                    return `${dims.rows}行${dims.cols}列 = ${dims.rows * dims.cols}格`;
                  })()}
                </p>
              </div>
            </div>
            
            {/* 视角列表（显示关联分镜序号） */}
            <div className="space-y-2">
              <Label className="text-xs">
                当前页视角 ({currentPageViewpointsWithIndexes.length > 0 ? currentPageViewpointsWithIndexes.length : extractedViewpoints.length})
              </Label>
              <div className="space-y-1.5">
                {(currentPageViewpointsWithIndexes.length > 0 ? currentPageViewpointsWithIndexes : extractedViewpoints).map((vp, idx) => {
                  const vpWithIndexes = vp as PendingViewpointData;
                  const shotIndexes = vpWithIndexes.shotIndexes || [];
                  
                  return (
                    <div 
                      key={vp.id} 
                      className="flex items-center gap-2 p-2 rounded border bg-muted/50 text-xs"
                    >
                      <span className="w-6 h-6 rounded bg-primary/10 text-primary flex items-center justify-center font-medium shrink-0">
                        {('gridIndex' in vp ? vp.gridIndex : idx) + 1}
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="font-medium">{vp.name}</div>
                        <div className="text-muted-foreground truncate">
                          {vp.keyProps.join('、') || '默认视角'}
                        </div>
                      </div>
                      {shotIndexes.length > 0 && (
                        <div className="text-muted-foreground text-right shrink-0">
                          <div className="text-[10px]">分镜</div>
                          <div>#{shotIndexes.map(i => String(i).padStart(2, '0')).join(',#')}</div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 视角产出方式 — 决定切割后每格的分辨率 */}
            <div className="space-y-1.5">
              <Label className="text-xs">视角图产出方式</Label>
              <ToggleGroup
                type="single"
                value={viewpointHdMode}
                onValueChange={(v) => {
                  if (v === 'split' || v === 'per-viewpoint') setViewpointHdMode(v);
                }}
                className="justify-start"
              >
                <ToggleGroupItem value="per-viewpoint" className="text-xs px-2.5 h-7 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
                  逐视角 2K（清晰）
                </ToggleGroupItem>
                <ToggleGroupItem value="split" className="text-xs px-2.5 h-7 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
                  联合图切割（省额度）
                </ToggleGroupItem>
              </ToggleGroup>
              <p className="text-[11px] leading-snug text-muted-foreground">
                {viewpointHdMode === 'per-viewpoint'
                  ? (() => {
                      const n = Math.max(1, (pendingViewpoints.filter(v => v.pageIndex === currentPageIndex).length || extractedViewpoints.length) || 6);
                      // 锚图若命中一个宽景视角就直接算作它的成片（n 次）；否则需要额外生成一张专用锚图（n+1 次）
                      return `每个视角单独出图，先做一张锚图锁住空间/物件/光照/风格，分辨率不被格子数除；消耗 ${n}~${n + 1} 次生图 API，锚图会作为父场景封面展示。`;
                    })()
                  : '只切联合图，消耗 1 次生图 API；但每格分辨率 = 总分辨率 ÷ 格子数，九宫格下会明显模糊。'}
              </p>
              {viewportModelResolutionWarning && (
                <p className="text-[11px] leading-snug text-amber-600">
                  ⚠ {viewportModelResolutionWarning}
                </p>
              )}
            </div>

            {/* 逐视角单张分辨率：真 2K 会慢 2.4 倍，取舍交给用户 */}
            {viewpointHdMode === 'per-viewpoint' && (
              <div className="space-y-1.5">
                <Label className="text-xs">逐视角分辨率</Label>
                <ToggleGroup
                  type="single"
                  value={viewpointResolution}
                  onValueChange={(v) => {
                    if (v !== '1K' && v !== '2K') return;
                    setViewpointResolution(v);
                    setGenerationPrefs({ viewpointResolution: v });
                  }}
                  className="justify-start"
                >
                  <ToggleGroupItem value="2K" className="text-xs px-2.5 h-7 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
                    2K 清晰（2048×1152）
                  </ToggleGroupItem>
                  <ToggleGroupItem value="1K" className="text-xs px-2.5 h-7 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
                    1K 快（1280×720）
                  </ToggleGroupItem>
                </ToggleGroup>
                <p className="text-[11px] leading-snug text-muted-foreground">
                  {viewpointResolution === '2K'
                    ? '实测单张约 65 秒（真 2048×1152）。嫌慢可切 1K 先试构图。'
                    : '实测单张约 27 秒（1280×720），约为 2K 的一半时间。'}
                </p>
              </div>
            )}

            {/* 逐视角并发数：调大不一定更快，所以附上上一次的实测并行度 */}
            {viewpointHdMode === 'per-viewpoint' && (
              <div className="space-y-1.5">
                <Label className="text-xs">逐视角并发</Label>
                <ToggleGroup
                  type="single"
                  value={String(viewpointConcurrency)}
                  onValueChange={(v) => {
                    const n = Number(v);
                    if (!n) return;
                    setViewpointConcurrency(n);
                    setGenerationPrefs({ viewpointConcurrency: n });
                  }}
                  className="justify-start"
                >
                  {[1, 2, 3, 4].map((n) => (
                    <ToggleGroupItem
                      key={n}
                      value={String(n)}
                      className="text-xs px-3 h-7 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                    >
                      {n}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                <p className="text-[11px] leading-snug text-muted-foreground">
                  锚图始终先单独出一张（后面每个视角都拿它当参考锁一致性），其余视角按这个数量并发。
                </p>
                <button
                  type="button"
                  onClick={() => {
                    const next = !viewpointUseFramingRefs;
                    setViewpointUseFramingRefs(next);
                    setGenerationPrefs({ viewpointUseFramingRefs: next });
                  }}
                  className="flex items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  {viewpointUseFramingRefs ? <CheckSquare className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
                  带构图参考图（联合图对应格）——更贴合原构图，但每张多一张参考图
                </button>
                {lastParallelismVerdict ? (
                  <p className="text-[11px] leading-snug text-amber-600">📊 上次实测：{lastParallelismVerdict}</p>
                ) : (
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    跑一批就会做一次并发体检：若实测并行度 ≈1，说明端点在排队串行处理，调大并发只会更慢、更容易超时。
                  </p>
                )}
              </div>
            )}

            {renderViewpointRetryBlock()}

            {/* 一键生成联合图（自动生成→切割→保存） */}
            {!contactSheetImage && (
              <div className="space-y-2">
                <Button
                  onClick={() => { void handleAutoGenerateContactSheet(); }}
                  className="w-full"
                  disabled={isGeneratingContactSheet}
                >
                  {isGeneratingContactSheet ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      生成中... {contactSheetProgress}%
                    </>
                  ) : (
                    <>
                      <Grid3X3 className="h-4 w-4 mr-2" />
                      生成联合图（自动切割并保存）
                    </>
                  )}
                </Button>
                <div className="flex items-center gap-2">
                  <div className="flex-1 h-px bg-border" />
                  <span className="text-xs text-muted-foreground">或</span>
                  <div className="flex-1 h-px bg-border" />
                </div>
                <label className="block">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleUploadContactSheet}
                    className="hidden"
                    disabled={isGeneratingContactSheet}
                  />
                  <div className="flex items-center justify-center gap-2 p-2 border border-dashed rounded-lg cursor-pointer hover:border-primary hover:bg-muted/50 transition-colors">
                    <Upload className="h-3 w-3 text-muted-foreground" />
                    <span className="text-xs text-muted-foreground">上传已有图片</span>
                  </div>
                </label>
              </div>
            )}

            {/* 提示词（默认展开，可编辑，根据语言偏好只显示一种） */}
            <details className="group" open>
              <summary className="flex items-center gap-1 text-xs text-muted-foreground cursor-pointer hover:text-foreground">
                <span className="group-open:rotate-90 transition-transform">▶</span>
                联合图提示词（可编辑，修改后直接用于生成）
              </summary>
              <div className="mt-2 space-y-2">
                {(() => {
                  const effectiveLang = promptLanguage || scriptProject?.promptLanguage || 'zh';
                  const isZh = effectiveLang === 'zh' || effectiveLang === 'zh+en';
                  const langLabel = isZh ? '中文' : 'English';
                  const currentValue = isZh
                    ? (contactSheetPromptZh || contactSheetPrompt || '')
                    : (contactSheetPrompt || contactSheetPromptZh || '');
                  return (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <Label className="text-xs">生成提示词（{langLabel}，修改后直接用于生成）</Label>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-5 px-2 text-xs"
                          onClick={() => handleCopyPrompt(isZh ? false : true)}
                        >
                          <Copy className="h-3 w-3 mr-1" />复制
                        </Button>
                      </div>
                      <Textarea
                        value={currentValue}
                        onChange={(e) => {
                          if (isZh) {
                            setContactSheetPromptZh(e.target.value);
                            // 同步更新实际发送的提示词
                            setContactSheetPrompt(e.target.value);
                          } else {
                            setContactSheetPrompt(e.target.value);
                          }
                        }}
                        className="min-h-[200px] text-xs resize-y"
                      />
                    </div>
                  );
                })()}
              </div>
            </details>

            {/* 联合图预览 */}
            {contactSheetImage && (
              <div className="space-y-2">
                <Label className="text-xs">联合图预览</Label>
                <div className="relative rounded-lg overflow-hidden border bg-muted">
                  <img 
                    src={contactSheetImage} 
                    alt="联合图预览"
                    className="w-full h-auto"
                  />
                </div>
                <Button 
                  onClick={handleSplitContactSheet} 
                  className="w-full" 
                  disabled={isSplitting}
                >
                  {isSplitting ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      切割中...
                    </>
                  ) : (
                    <>
                      <Scissors className="h-4 w-4 mr-2" />
                      切割为 {(() => {
                        const currentPageVps = pendingViewpoints.filter(v => v.pageIndex === currentPageIndex);
                        return currentPageVps.length > 0 ? currentPageVps.length : extractedViewpoints.length || 6;
                      })()} 个视角
                    </>
                  )}
                </Button>
              </div>
            )}

            {/* 切割结果预览 */}
            {Object.keys(splitViewpointImages).length > 0 && (() => {
              // 优先使用 pendingViewpoints，否则用 extractedViewpoints
              const currentPageVps = pendingViewpoints.filter(v => v.pageIndex === currentPageIndex);
              const viewpointsToDisplay = currentPageVps.length > 0 ? currentPageVps : extractedViewpoints;

              // 根据宽高比决定切割结果的显示比例
              const aspectClass = contactSheetAspectRatio === '9:16' ? 'aspect-[9/16]' : 'aspect-video';
              // 9:16 竖屏时用 2 列，16:9 横屏时用 3 列
              const gridCols = contactSheetAspectRatio === '9:16' ? 'grid-cols-2' : 'grid-cols-3';

              // 2K 高清重生成相关
              const regenerableViewpointIds = viewpointsToDisplay.filter(vp => splitViewpointImages[vp.id]?.imageUrl).map(vp => vp.id);
              const selectedRegenerableIds = regenerableViewpointIds.filter(id => selectedSplitIds.has(id));
              const allSelected = regenerableViewpointIds.length > 0 && selectedRegenerableIds.length === regenerableViewpointIds.length;
              const anyGenerating = Object.values(splitRegenStatus).some(s => s === 'generating');

              return (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs">切割结果 ({contactSheetAspectRatio})</Label>
                    <button
                      className="text-[10px] text-muted-foreground hover:text-foreground flex items-center gap-1"
                      onClick={() => setSelectedSplitIds(allSelected ? new Set() : new Set(regenerableViewpointIds))}
                    >
                      {allSelected ? <CheckSquare className="h-3 w-3" /> : <Square className="h-3 w-3" />}
                      {allSelected ? '取消全选' : '全选'}
                    </button>
                  </div>
                  <div className={`grid ${gridCols} gap-2`}>
                    {viewpointsToDisplay.map((vp) => {
                      const imgData = splitViewpointImages[vp.id];
                      const regenStatus = splitRegenStatus[vp.id];
                      const isSelected = selectedSplitIds.has(vp.id);
                      return (
                        <div key={vp.id} className="space-y-1">
                          <div className={`relative ${aspectClass} rounded overflow-hidden border bg-muted ${isSelected ? 'border-primary ring-1 ring-primary' : ''}`}>
                            {imgData ? (
                              <img
                                src={imgData.imageUrl}
                                alt={vp.name}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center">
                                <ImageIcon className="h-4 w-4 text-muted-foreground" />
                              </div>
                            )}
                            {/* 勾选框 */}
                            {imgData && (
                              <button
                                className={cn(
                                  "absolute top-1 right-1 rounded p-0.5 bg-black/50 text-white transition-colors hover:bg-black/70",
                                  isSelected && "bg-primary text-primary-foreground"
                                )}
                                title={isSelected ? "取消选择" : "选择进行 2K 重生成"}
                                onClick={() => toggleSplitSelection(vp.id)}
                              >
                                {isSelected ? <CheckSquare className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
                              </button>
                            )}
                            {/* 2K 重生成状态角标 */}
                            {imgData && regenStatus === 'done' && regeneratedSplitIds.has(vp.id) && (
                              <div className="absolute top-1 left-1 bg-green-500 text-white text-[8px] px-1 py-0.5 rounded font-medium">
                                2K
                              </div>
                            )}
                            {imgData && regenStatus === 'error' && (
                              <button
                                className="absolute top-1 left-1 bg-red-500 hover:bg-red-600 text-white text-[8px] px-1 py-0.5 rounded font-medium"
                                title="重生成失败，点击重试"
                                onClick={() => handleRegenerateSplit([vp.id])}
                              >
                                失败·重试
                              </button>
                            )}
                            {/* 单个 2K 重生成按钮 */}
                            {imgData && (
                              <button
                                className="absolute bottom-1 right-1 bg-black/60 hover:bg-black/80 text-white rounded p-1 transition-colors disabled:opacity-60"
                                title="重新生成为 2K 高清"
                                disabled={regenStatus === 'generating' || anyGenerating}
                                onClick={() => handleRegenerateSplit([vp.id])}
                              >
                                {regenStatus === 'generating' ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Wand2 className="h-3 w-3" />
                                )}
                              </button>
                            )}
                            {/* 查看/编辑这张图的提示词 + 单独重新生成 */}
                            {imgData && (
                              <button
                                className="absolute bottom-1 left-1 bg-black/60 hover:bg-black/80 text-white rounded p-1 transition-colors disabled:opacity-60"
                                title="查看/编辑这张图的提示词，只重新生成这一张"
                                disabled={isRegeneratingViewpoint}
                                onClick={(e) => { e.stopPropagation(); handleOpenViewpointPrompt(vp); }}
                              >
                                <FileText className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                          <div className="text-[10px] text-center text-muted-foreground truncate">
                            {vp.name}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <Button
                    onClick={() => handleRegenerateSplit(selectedRegenerableIds)}
                    className="w-full"
                    variant="outline"
                    disabled={selectedRegenerableIds.length === 0 || anyGenerating}
                  >
                    {anyGenerating ? (
                      <>
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        重生成中{splitRegenProgress ? ` (${splitRegenProgress.current}/${splitRegenProgress.total})` : ''}...
                      </>
                    ) : (
                      <>
                        <Wand2 className="h-4 w-4 mr-2" />
                        重生成选中 ({selectedRegenerableIds.length}) 为 2K
                      </>
                    )}
                  </Button>
                  <Button onClick={handleSaveViewpointImages} className="w-full" disabled={anyGenerating}>
                    <Check className="h-4 w-4 mr-2" />
                    保存视角图片到场景
                  </Button>
                </div>
              );
            })()}
          </div>
        </ScrollArea>

        <div className="p-3 border-t">
          <p className="text-xs text-muted-foreground text-center">
            💡 点击「生成联合图」后自动完成切割和保存，可连续发起多个任务
          </p>
        </div>

        {/* 单视角提示词查看/编辑 + 单独重新生成 */}
        <Dialog
          open={!!promptDialogViewpointId}
          onOpenChange={(open) => {
            if (!open && !isRegeneratingViewpoint) setPromptDialogViewpointId(null);
          }}
        >
          <DialogContent className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>
                视角「{dialogVp?.name || ''}」生成提示词
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-2">
              <Textarea
                value={promptDialogText}
                onChange={(e) => setPromptDialogText(e.target.value)}
                className="min-h-[260px] text-xs resize-y font-mono"
                placeholder="编辑此提示词后点「单独重新生成此图」，只重出这一张，不影响其他视角（锚图沿用父场景封面保证一致）"
                disabled={isRegeneratingViewpoint}
              />
              <p className="text-[11px] leading-snug text-muted-foreground">
                💡 提示词为英文（生图请求实际发送的内容）。修改后重新生成会按新文本出图，
                并自动补上「锚图锁定」指令 —— 锚图沿用父场景封面，构图沿用当前这一格；
                若已保存过，原图会先归档到历史图片（可恢复）。
              </p>
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                size="sm"
                disabled={!promptDialogText.trim()}
                onClick={() => {
                  navigator.clipboard.writeText(promptDialogText);
                  toast.success('提示词已复制');
                }}
              >
                <Copy className="h-3 w-3 mr-1" />复制
              </Button>
              <Button
                size="sm"
                disabled={isRegeneratingViewpoint || !promptDialogText.trim()}
                onClick={() => { void handleRegenerateSingleViewpoint(); }}
              >
                {isRegeneratingViewpoint ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                    重新生成中...（单张约 1-3 分钟）
                  </>
                ) : (
                  <>
                    <Wand2 className="h-4 w-4 mr-1" />
                    单独重新生成此图
                  </>
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  // If showing preview
  if (previewUrl) {
    return (
      <div className="h-full flex flex-col p-3">
        <h3 className="font-medium text-sm mb-3">预览场景概念图</h3>
        <ScrollArea className="flex-1">
          <div className="space-y-4">
            <div className="relative rounded-lg overflow-hidden border-2 border-amber-500/50 bg-muted">
              <img 
                src={previewUrl} 
                alt="场景概念图预览"
                className="w-full h-auto"
              />
              <div className="absolute top-2 left-2 bg-amber-500 text-white text-xs px-2 py-1 rounded">
                预览
              </div>
            </div>
            <Button onClick={handleSavePreview} className="w-full">
              <Check className="h-4 w-4 mr-2" />
              保存概念图
            </Button>
            <Button onClick={handleGenerate} variant="outline" className="w-full" disabled={isGenerating}>
              <RotateCcw className="h-4 w-4 mr-2" />
              重新生成
            </Button>
            <Button onClick={handleDiscardPreview} variant="ghost" className="w-full text-muted-foreground" size="sm">
              放弃并返回
            </Button>
          </div>
        </ScrollArea>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      <div className="p-3 pb-2 border-b space-y-2">
        <h3 className="font-medium text-sm">生成控制台</h3>
        {/* 生成模式切换 */}
        <ToggleGroup 
          type="single" 
          value={generationMode} 
          onValueChange={(v) => v && setGenerationMode(v as GenerationMode)}
          className="justify-start"
        >
          <ToggleGroupItem value="single" aria-label="单图" className="text-xs px-2.5 h-7 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
            <ImageIcon className="h-3 w-3 mr-1" />
            单图
          </ToggleGroupItem>
          <ToggleGroupItem value="contact-sheet" aria-label="联合图" className="text-xs px-2.5 h-7 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
            <Grid3X3 className="h-3 w-3 mr-1" />
            联合图
          </ToggleGroupItem>
          <ToggleGroupItem value="orthographic" aria-label="四视图" className="text-xs px-2.5 h-7 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
            <Box className="h-3 w-3 mr-1" />
            四视图
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      <ScrollArea className="flex-1 p-3">
        <div className="space-y-4">
          {/* Scene name */}
          <div className="space-y-2">
            <Label className="text-xs">场景名称</Label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：城市街道、森林小屋"
              disabled={isGenerating}
            />
          </div>

          {/* Location */}
          <div className="space-y-2">
            <Label className="text-xs">地点描述</Label>
            <Textarea
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="详细描述场景的环境，例如：繁华的东京涩谷十字路口，霓虹灯闪烁..."
              className="min-h-[100px] text-sm resize-none"
              disabled={isGenerating}
            />
          </div>

          {/* Time and Atmosphere */}
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-2">
              <Label className="text-xs">时间</Label>
              <Select value={time} onValueChange={setTime} disabled={isGenerating}>
                <SelectTrigger>
                  <SelectValue placeholder="选择" />
                </SelectTrigger>
                <SelectContent>
                  {TIME_PRESETS.map((t) => (
                    <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs">氛围</Label>
              <Select value={atmosphere} onValueChange={setAtmosphere} disabled={isGenerating}>
                <SelectTrigger>
                  <SelectValue placeholder="选择" />
                </SelectTrigger>
                <SelectContent>
                  {ATMOSPHERE_PRESETS.map((a) => (
                    <SelectItem key={a.id} value={a.id}>{a.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Style */}
          <div className="space-y-2">
            <Label className="text-xs">视觉风格</Label>
            <StylePicker
              value={styleId}
              onChange={(id) => setStyleId(id)}
              disabled={isGenerating}
            />
          </div>

          {/* Reference images */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs">参考图片</Label>
              <span className="text-xs text-muted-foreground">{referenceImages.length}/3</span>
            </div>
            <div className="flex gap-2 flex-wrap">
              {referenceImages.map((img, i) => (
                <div key={i} className="relative group">
                  <img
                    src={img}
                    alt={`参考图 ${i + 1}`}
                    className="w-14 h-14 object-cover rounded-md border"
                  />
                  <button
                    type="button"
                    onClick={() => removeRefImage(i)}
                    className="absolute -top-1 -right-1 bg-destructive text-destructive-foreground rounded-full p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
              {referenceImages.length < 3 && (
                <>
                  <input
                    id="scene-gen-ref-image"
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={handleRefImageChange}
                  />
                  <div
                    className="w-14 h-14 border-2 border-dashed rounded-md flex flex-col items-center justify-center text-muted-foreground hover:text-foreground hover:border-foreground/50 transition-colors gap-1 cursor-pointer"
                    onClick={() => document.getElementById('scene-gen-ref-image')?.click()}
                  >
                    <ImagePlus className="h-4 w-4" />
                    <span className="text-[10px]">上传</span>
                  </div>
                </>
              )}
            </div>
            <p className="text-[10px] text-muted-foreground">
              AI 将参考这些图片生成场景概念图
            </p>
          </div>
        </div>
      </ScrollArea>

      {/* Action buttons */}
      <div className="p-3 border-t space-y-2">
        {/* 批量四视图按钮（在保存联合图视角后显示） */}
        {/* 父场景：某些视角还是切割小图时，就地补跑（不需要先进联合图模式） */}
        {renderViewpointRetryBlock()}

        {savedChildSceneIds.length > 0 && (
          <div className="p-3 rounded-lg border-2 border-dashed border-primary/50 bg-primary/5 space-y-2">
            <div className="text-xs text-center">
              <span className="font-medium">已保存 {savedChildSceneIds.length} 个子场景</span>
              <p className="text-muted-foreground">可为每个子场景生成四视图（共 {savedChildSceneIds.length * 4} 张）</p>
            </div>
            <div className="flex gap-2">
              <Button 
                onClick={handleBatchGenerateOrthographic} 
                className="flex-1"
                size="sm"
              >
                <Box className="h-3 w-3 mr-1" />
                批量生成四视图
              </Button>
              <Button 
                onClick={handleClearBatchOrthographic} 
                variant="ghost"
                size="sm"
              >
                跳过
              </Button>
            </div>
          </div>
        )}
        
        {/* 单图模式 */}
        {generationMode === 'single' && (
          !selectedScene ? (
            <Button onClick={handleCreateScene} className="w-full" disabled={!name.trim() || !location.trim()}>
              <Plus className="h-4 w-4 mr-2" />
              创建场景
            </Button>
          ) : (
            <Button 
              onClick={handleGenerate} 
              className="w-full"
              disabled={isGenerating || !location.trim()}
            >
              {isGenerating ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  生成中...
                </>
              ) : (
                <>
                  <MapPin className="h-4 w-4 mr-2" />
                  {selectedScene.referenceImage ? '重新生成概念图' : '生成场景概念图'}
                </>
              )}
            </Button>
          )
        )}
        
        {/* 联合图模式 - 无论是否选中场景都显示上传选项 */}
        {generationMode === 'contact-sheet' && (
          <div className="space-y-2">
            {/* 布局选择器 */}
            <div className="flex items-center gap-2">
              <Label className="text-xs shrink-0">网格布局</Label>
              <Select value={contactSheetLayout} onValueChange={(v) => setContactSheetLayout(v as ContactSheetLayout)} disabled={isGenerating}>
                <SelectTrigger className="h-8 flex-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="2x2">2×2 (4格)</SelectItem>
                  <SelectItem value="3x3">3×3 (9格)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {selectedScene ? (
              <Button 
                onClick={handleGenerateContactSheetPrompt} 
                className="w-full"
                disabled={isGenerating}
              >
                <Grid3X3 className="h-4 w-4 mr-2" />
                生成多视角联合图
              </Button>
            ) : (
              <Button onClick={handleCreateScene} className="w-full" disabled={!name.trim() || !location.trim()}>
                <Plus className="h-4 w-4 mr-2" />
                创建场景
              </Button>
            )}
            {/* 或直接上传 */}
            <div className="flex items-center gap-2">
              <div className="flex-1 h-px bg-border" />
              <span className="text-xs text-muted-foreground">或</span>
              <div className="flex-1 h-px bg-border" />
            </div>
            <label className="block">
              <input
                type="file"
                accept="image/*"
                onChange={handleDirectUploadContactSheet}
                className="hidden"
                disabled={isGenerating}
              />
              <div className="flex items-center justify-center gap-2 p-2 border border-dashed rounded-lg cursor-pointer hover:border-primary hover:bg-muted/50 transition-colors">
                <Upload className="h-3 w-3 text-muted-foreground" />
                <span className="text-xs text-muted-foreground">直接上传联合图切割</span>
              </div>
            </label>
          </div>
        )}
        
        {/* 四视图模式 */}
        {generationMode === 'orthographic' && (
          !selectedScene ? (
            <Button onClick={handleCreateScene} className="w-full" disabled={!name.trim() || !location.trim()}>
              <Plus className="h-4 w-4 mr-2" />
              创建场景
            </Button>
          ) : (
            <Button 
              onClick={handleGenerateOrthographicPrompt} 
              className="w-full"
              disabled={isGenerating}
            >
              <Box className="h-4 w-4 mr-2" />
              生成四视图
            </Button>
          )
        )}
        <p className="text-xs text-muted-foreground text-center">
          {generationMode === 'single' && '💡 单图模式：生成单一视角的场景概念图'}
          {generationMode === 'contact-sheet' && '💡 联合图模式：生成 2x3 多视角场景网格'}
          {generationMode === 'orthographic' && '💡 四视图模式：生成前/后/左/右正交视角'}
        </p>
      </div>
    </div>
  );
}

// Helper functions
function buildScenePrompt(
  scene: Partial<Scene> & { styleId?: string },
  actionDescriptions?: string[]
): string {
  const stylePreset = scene.styleId ? getStyleById(scene.styleId) : null;
  const styleTokens = stylePreset?.prompt || 'anime style';

  const timePreset = TIME_PRESETS.find(t => t.id === scene.time);
  const timePrompt = timePreset?.prompt || 'daytime';

  const atmospherePreset = ATMOSPHERE_PRESETS.find(a => a.id === scene.atmosphere);
  const atmospherePrompt = atmospherePreset?.prompt || '';

  // 从分镜动作描写中提取关键道具
  let propsPrompt = '';
  if (actionDescriptions && actionDescriptions.length > 0) {
    // 合并所有动作描写，提取关键元素
    const allActions = actionDescriptions.join(' ');
    const extractedProps = extractPropsFromActions(allActions);
    if (extractedProps.length > 0) {
      propsPrompt = `, with ${extractedProps.join(', ')}`;
      console.log('[buildScenePrompt] 提取的道具:', extractedProps);
    }
  }

  return `${scene.location}${propsPrompt}, ${timePrompt}, ${atmospherePrompt}, ${styleTokens}, detailed background, environment concept art, establishing shot, cinematic composition, no characters`;
}

/**
 * 从动作描写中提取关键道具
 */
function extractPropsFromActions(actions: string): string[] {
  const props: string[] = [];
  
  // 常见道具关键词映射（中文 -> 英文）
  const propMappings: Record<string, string> = {
    // 家具/用具
    '饭桌': 'dining table',
    '餐桌': 'dining table',
    '碗筷': 'bowls and chopsticks',
    '菜肴': 'dishes of food',
    '吃饭': 'dining table with food',
    '沙发': 'sofa',
    '茶几': 'coffee table',
    '电视': 'television',
    '电视柜': 'TV cabinet',
    '书桌': 'desk',
    '书柜': 'bookshelf',
    '床': 'bed',
    '衣柜': 'wardrobe',
    '窗户': 'window',
    '窗': 'window',
    '门': 'door',
    // 物品
    '毕业证': 'graduation certificate',
    '证书': 'certificate',
    '照片': 'photo frame',
    '全家福': 'family photo',
    '手机': 'smartphone',
    '电脑': 'computer',
    '文件': 'documents',
    '信': 'letter',
    // 植物
    '栀子花': 'gardenia flowers',
    '花': 'flowers',
    '盆栽': 'potted plant',
    '绿植': 'green plants',
    // 食物
    '酒': 'wine/alcohol',
    '酒杯': 'wine glasses',
    '咖啡': 'coffee',
    '茶': 'tea',
    // 场景元素
    '阳台': 'balcony',
    '窗外': 'view outside window',
    '灯': 'lamp',
    '台灯': 'table lamp',
    '吹风機': 'electric fan',
    '空调': 'air conditioner',
  };
  
  // 检查每个关键词是否出现在动作描写中
  for (const [chinese, english] of Object.entries(propMappings)) {
    if (actions.includes(chinese) && !props.includes(english)) {
      props.push(english);
    }
  }
  
  return props.slice(0, 8); // 最多返回 8 个道具
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

// Note: generateSceneImage is now imported from @/lib/ai/image-generator
