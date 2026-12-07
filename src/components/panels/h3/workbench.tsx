// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * H3 工作台 — 影视精修三区工作台 + 网格总览双视图
 *
 * - 顶栏：服务状态灯（点击弹窗配置）+ 连续性快捷开关 + 批量动作 + 精修台/网格双视图切换
 * - 精修台（默认）：左侧镜头轨 + 中央电影感大屏舞台 + 右侧 3-Tab 精简检视器
 * - 网格总览：响应式画廊卡片，点击任意镜头秒进精修台
 */

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Columns3,
  Download,
  LayoutGrid,
  Loader2,
  Play,
  Plus,
  Settings2,
  Shell,
  Square,
  Video,
  Wand2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { cn } from "@/lib/utils";
import {
  useH3Store,
  useH3Shots,
  defaultContinuityConfig,
  getModeAdjustedFields,
  type H3ContinuityConfig,
  type H3Mode,
  type H3SeriesAnchor,
  type H3Shot,
} from "@/stores/h3-store";
import { useActiveScriptProject } from "@/stores/script-store";
import { getFeatureConfig } from "@/lib/ai/feature-router";
import { isImageHostConfigured } from "@/lib/image-host";
import { extractH3SeriesAnchor } from "@/lib/h3/prompt-rewriter";
import { getH3ShotReadiness, type H3InspectorTab } from "@/lib/h3/shot-readiness";
import { useH3Generation } from "./use-h3-generation";
import { useH3ShotActions, type H3PickerTarget } from "./use-h3-shot-actions";
import { ShotCard } from "./shot-card";
import { ShotStage } from "./shot-stage";
import { ShotInspector } from "./shot-inspector";
import { ImportDialog } from "./import-dialog";
import { H3ConfigPage } from "./config-page";
import { H3LibraryPicker } from "./library-picker";
import { PrevisStudioModal } from "./previs-studio-modal";

function genId(): string {
  return `h3_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

type ViewMode = 'studio' | 'grid';
type RailFilter = 'all' | 'pending' | 'done';

export function Workbench() {
  const shots = useH3Shots();
  const addShot = useH3Store((s) => s.addShot);
  const removeShot = useH3Store((s) => s.removeShot);
  const updateShot = useH3Store((s) => s.updateShot);
  const editingShotId = useH3Store((s) => s.editingShotId);
  const setEditingShotId = useH3Store((s) => s.setEditingShotId);
  const activePage = useH3Store((s) => s.activePage);
  const setActivePage = useH3Store((s) => s.setActivePage);
  const updateConfig = useH3Store((s) => s.updateConfig);
  const updateAnchor = useH3Store((s) => s.updateAnchor);
  const activeProjectId = useH3Store((s) => s.activeProjectId);
  const config = useH3Store((s) => (s.activeProjectId ? s.projects[s.activeProjectId]?.config : undefined));
  const scriptProject = useActiveScriptProject();

  const {
    generateShot,
    generateAll,
    stopAll,
    rewriteShotPrompt,
    generateFrame,
    resumeShotTask,
    cancelShotTask,
    resumeStuckTasks,
    isGeneratingAll,
  } = useH3Generation();

  const [viewMode, setViewMode] = useState<ViewMode>('studio');
  const [railFilter, setRailFilter] = useState<RailFilter>('all');
  const [inspectorTab, setInspectorTab] = useState<H3InspectorTab>('assets');
  const [importOpen, setImportOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [pickerTarget, setPickerTarget] = useState<H3PickerTarget | null>(null);
  const [previsOpen, setPrevisOpen] = useState(false);
  const [rewritingAll, setRewritingAll] = useState(false);

  // 兼容旧的 activePage === 'config' 状态：自动打开配置弹窗
  useEffect(() => {
    if (activePage === 'config') {
      setConfigOpen(true);
      setActivePage('workbench');
    }
  }, [activePage, setActivePage]);

  // 重启/切页后自动恢复遗留任务
  useEffect(() => {
    resumeStuckTasks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId]);

  // 自动选中第一镜（确保精修台打开即有内容，不会出现空白舞台）
  useEffect(() => {
    if (shots.length === 0) {
      if (editingShotId !== null) setEditingShotId(null);
      return;
    }
    if (!editingShotId || !shots.some((s) => s.id === editingShotId)) {
      setEditingShotId(shots[0].id);
    }
  }, [shots, editingShotId, setEditingShotId]);

  const selectedIndex = useMemo(
    () => (editingShotId ? shots.findIndex((s) => s.id === editingShotId) : -1),
    [shots, editingShotId]
  );
  const selectedShot = selectedIndex >= 0 ? shots[selectedIndex] : null;

  // 当前选中镜头的共享动作 Hook（驱动弹窗选图与一键补齐）
  const selectedActions = useH3ShotActions(selectedShot);

  const batchBusy = isGeneratingAll || rewritingAll;
  const anyGenerating = shots.some((s) => s.videoStatus === 'generating' || s.promptStatus === 'generating');
  const completedCount = shots.filter((s) => s.videoStatus === 'completed' && s.videoUrl).length;
  const readyCount = shots.filter((s) => getH3ShotReadiness(s).canGenerate && s.videoStatus !== 'completed').length;
  const scriptShotCount = scriptProject?.shots?.length || 0;

  // 服务与图床配置状态灯
  const h3ServiceReady = Boolean(getFeatureConfig('h3_video')?.apiKey);
  const imageHostReady = isImageHostConfigured();
  const serviceStatusReady = h3ServiceReady && imageHostReady;

  const continuity = config?.continuity || defaultContinuityConfig();
  const patchContinuity = (updates: Partial<H3ContinuityConfig>) => {
    updateConfig({ continuity: { ...continuity, ...updates } });
  };

  const filteredShots = useMemo(() => {
    if (railFilter === 'done') return shots.filter((s) => s.videoStatus === 'completed' && Boolean(s.videoUrl));
    if (railFilter === 'pending') return shots.filter((s) => !(s.videoStatus === 'completed' && Boolean(s.videoUrl)));
    return shots;
  }, [shots, railFilter]);

  const createShot = () => {
    if (!activeProjectId) return;
    const shot: H3Shot = {
      id: genId(),
      name: `镜头 ${shots.length + 1}`,
      mode: config?.defaultMode || 'frames',
      firstFrameUrl: null,
      firstFrameHttpUrl: null,
      lastFrameUrl: null,
      lastFrameHttpUrl: null,
      refImages: [],
      refAudios: [],
      sourcePrompt: '',
      h3Prompt: '',
      promptStatus: 'idle',
      promptError: null,
      duration: config?.defaultDuration || 5,
      resolution: config?.defaultResolution || '768p竖',
      seed: config?.defaultSeed ?? null,
      videoStatus: 'idle',
      videoProgress: 0,
      videoUrl: null,
      videoError: null,
      videoMediaId: null,
      taskId: null,
      source: 'manual',
      createdAt: Date.now(),
    };
    addShot(shot);
    setEditingShotId(shot.id);
    setViewMode('studio');
    setInspectorTab('assets');
  };

  const handleShotModeChange = (shot: H3Shot, mode: H3Mode) => {
    updateShot(shot.id, getModeAdjustedFields(shot, mode));
  };

  const handleRemoveShot = (shot: H3Shot) => {
    if (!window.confirm(`确定删除镜头「${shot.name}」？`)) return;
    const idx = shots.findIndex((s) => s.id === shot.id);
    removeShot(shot.id);
    if (editingShotId === shot.id) {
      const nextShot = shots[idx + 1] || shots[idx - 1] || null;
      setEditingShotId(nextShot ? nextShot.id : null);
    }
  };

  const rewriteAll = async () => {
    const pending = shots.filter((s) => s.sourcePrompt?.trim());
    if (pending.length === 0) {
      toast.info('没有可改写的镜头（需先填写原始提示词）');
      return;
    }
    setRewritingAll(true);
    try {
      const chainRewrite = continuity.chainRewrite !== false;
      let anchor: H3SeriesAnchor | null | undefined;
      if (chainRewrite && pending.length > 0) {
        try {
          anchor = await extractH3SeriesAnchor({
            shots: pending.map((s) => ({
              name: s.name,
              sourcePrompt: s.sourcePrompt,
              firstFrameDescription: s.firstFrameDescription,
              lastFrameDescription: s.lastFrameDescription,
              dialogue: s.dialogue,
            })),
          });
          updateAnchor(anchor);
        } catch (e: unknown) {
          console.warn('[H3] Series anchor extraction failed:', e);
          toast.warning('全局连续性锚提取失败，已回退为逐镜改写');
        }
      }
      for (const shot of pending) {
        await rewriteShotPrompt(shot, { anchor });
      }
    } finally {
      setRewritingAll(false);
    }
  };

  const renderEmptyState = () => (
    <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
      <div className="max-w-md rounded-2xl border bg-card p-8 shadow-sm space-y-5">
        <div className="mx-auto h-12 w-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
          <Shell className="h-6 w-6" />
        </div>
        <div className="space-y-1.5">
          <h3 className="text-base font-semibold">MiniMax 海螺 H3 精修工作台</h3>
          <p className="text-xs text-muted-foreground leading-relaxed">
            支持「首尾帧」与「全能参考（9 图 + 3 音/视频 + 3D 白模预演）」双模式，内置官方提示词规范改写、跨镜尾帧承接与出片问题反馈闭环。
          </p>
        </div>

        {!serviceStatusReady && (
          <button
            onClick={() => setConfigOpen(true)}
            className="w-full rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400 flex items-center justify-center gap-1.5 hover:bg-amber-500/15 transition-colors"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>
              {!h3ServiceReady ? '尚未绑定 H3 视频服务' : '尚未配置图床'} · 点击立即配置
            </span>
          </button>
        )}

        <div className="flex items-center justify-center gap-2.5 pt-1">
          <Button size="sm" className="h-8 px-4 text-xs gap-1.5" onClick={() => setImportOpen(true)}>
            <Download className="h-3.5 w-3.5" />
            导入分镜{scriptShotCount > 0 ? ` (${scriptShotCount}镜可用)` : ''}
          </Button>
          <Button size="sm" variant="outline" className="h-8 px-4 text-xs gap-1.5" onClick={createShot}>
            <Plus className="h-3.5 w-3.5" />
            新建空白镜头
          </Button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="h-full flex flex-col bg-background overflow-hidden">
      {/* 统一单层工作台顶栏 */}
      <div className="h-11 px-3 border-b border-border bg-panel flex items-center justify-between gap-2 shrink-0 overflow-x-auto">
        {/* Left: Primary Actions + Stats */}
        <div className="flex items-center gap-1.5 shrink-0">
          <Button size="sm" variant="default" className="h-7 px-2.5 text-xs gap-1" disabled={batchBusy} onClick={() => setImportOpen(true)}>
            <Download className="h-3.5 w-3.5" />导入分镜
          </Button>
          <Button size="sm" variant="outline" className="h-7 px-2.5 text-xs gap-1" disabled={batchBusy} onClick={createShot}>
            <Plus className="h-3.5 w-3.5" />新建
          </Button>

          {shots.length > 0 && (
            <div className="hidden md:flex items-center gap-1.5 ml-1.5 pl-2 border-l border-border text-[11px] text-muted-foreground">
              <span>共 <strong className="text-foreground font-mono">{shots.length}</strong> 镜</span>
              <span>·</span>
              <span className="text-emerald-600 dark:text-emerald-400">出片 <strong className="font-mono">{completedCount}</strong></span>
              {readyCount > 0 && (
                <>
                  <span>·</span>
                  <span>可生成 <strong className="text-foreground font-mono">{readyCount}</strong></span>
                </>
              )}
            </div>
          )}
        </div>

        {/* Center: Service Status Pill + Continuity Quick Toggles */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => setConfigOpen(true)}
            className={cn(
              "inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border text-[11px] font-medium transition-colors",
              serviceStatusReady
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/15"
                : "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20"
            )}
            title="点击打开 H3 服务与默认参数配置"
          >
            {serviceStatusReady ? (
              <CheckCircle2 className="h-3.5 w-3.5" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5" />
            )}
            <span>{serviceStatusReady ? 'H3 已就绪' : '待配置 H3'}</span>
            <Settings2 className="h-3 w-3 opacity-70" />
          </button>

          {/* 高频连续性快捷开关（无需切去配置页） */}
          <div className="hidden xl:flex items-center gap-1 pl-1.5 border-l border-border">
            <button
              onClick={() => patchContinuity({ chainRewrite: continuity.chainRewrite === false })}
              className={cn(
                "h-6 px-2 rounded-full border text-[10px] transition-colors",
                continuity.chainRewrite !== false
                  ? "border-primary/40 bg-primary/10 text-primary font-medium"
                  : "border-border text-muted-foreground hover:text-foreground"
              )}
              title="批量改写时自动携带上一镜尾帧状态与全局连续性锚"
            >
              链式改写
            </button>
            <button
              onClick={() => patchContinuity({ shareSeed: !continuity.shareSeed })}
              className={cn(
                "h-6 px-2 rounded-full border text-[10px] transition-colors",
                continuity.shareSeed
                  ? "border-primary/40 bg-primary/10 text-primary font-medium"
                  : "border-border text-muted-foreground hover:text-foreground"
              )}
              title="批量生成时所有镜头共享同一随机 Seed，稳定全片影调"
            >
              共享Seed
            </button>
            <button
              onClick={() => patchContinuity({ includePrevFrame: continuity.includePrevFrame === false })}
              className={cn(
                "h-6 px-2 rounded-full border text-[10px] transition-colors",
                continuity.includePrevFrame !== false
                  ? "border-primary/40 bg-primary/10 text-primary font-medium"
                  : "border-border text-muted-foreground hover:text-foreground"
              )}
              title="全能参考一键补齐时自动带入上一镜尾帧作为承接锚"
            >
              带尾帧锚
            </button>
          </div>
        </div>

        {/* Right: Batch Actions + Studio/Grid View Toggle */}
        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2.5 text-xs gap-1"
            disabled={batchBusy || shots.length === 0}
            onClick={rewriteAll}
          >
            {rewritingAll ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">全部改写</span>
          </Button>

          {anyGenerating || batchBusy ? (
            <Button size="sm" variant="destructive" className="h-7 px-2.5 text-xs gap-1" onClick={stopAll}>
              <Square className="h-3 w-3" />停止
            </Button>
          ) : (
            <Button size="sm" variant="secondary" className="h-7 px-2.5 text-xs gap-1" disabled={shots.length === 0} onClick={() => generateAll(shots)}>
              <Play className="h-3 w-3" />
              <span className="hidden sm:inline">全部生成</span>
            </Button>
          )}

          {/* 精修台 / 网格总览切换 */}
          <div className="inline-flex items-center rounded-md border border-border bg-muted/50 p-0.5 ml-1">
            <button
              onClick={() => setViewMode('studio')}
              className={cn(
                "flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium transition-colors",
                viewMode === 'studio' ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
              )}
              title="三区影视精修工作台（推荐）"
            >
              <Columns3 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">精修台</span>
            </button>
            <button
              onClick={() => setViewMode('grid')}
              className={cn(
                "flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium transition-colors",
                viewMode === 'grid' ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
              )}
              title="全部镜头网格总览"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">网格</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Content */}
      {shots.length === 0 ? (
        renderEmptyState()
      ) : viewMode === 'studio' ? (
        /* ==================== 精修台三区布局 ==================== */
        <ResizablePanelGroup direction="horizontal" className="flex-1 min-h-0">
          {/* 左侧：镜头轨（Shot Rail） */}
          <ResizablePanel defaultSize={21} minSize={15} maxSize={32} className="min-w-0">
            <div className="h-full flex flex-col border-r border-border bg-panel/40">
              {/* 镜头轨过滤栏 */}
              <div className="p-2 border-b border-border flex items-center gap-1 shrink-0">
                {([
                  { id: 'all' as RailFilter, label: `全部 (${shots.length})` },
                  { id: 'pending' as RailFilter, label: `待出片 (${shots.length - completedCount})` },
                  { id: 'done' as RailFilter, label: `已出片 (${completedCount})` },
                ]).map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setRailFilter(f.id)}
                    className={cn(
                      "flex-1 py-1 px-1.5 rounded text-[10px] font-medium transition-colors truncate",
                      railFilter === f.id
                        ? "bg-primary/15 text-primary"
                        : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <ScrollArea className="flex-1 min-h-0">
                <div className="p-2 space-y-1.5">
                  {filteredShots.map((shot) => {
                    const realIdx = shots.findIndex((s) => s.id === shot.id);
                    const isSelected = shot.id === selectedShot?.id;
                    const thumb = shot.firstFrameUrl || shot.firstFrameHttpUrl || shot.refImages[0]?.dataUrl || null;
                    const readiness = getH3ShotReadiness(shot);

                    const dotColor =
                      readiness.state === 'completed'
                        ? 'bg-emerald-500'
                        : readiness.state === 'generating'
                          ? 'bg-primary animate-pulse'
                          : readiness.state === 'error'
                            ? 'bg-rose-500'
                            : readiness.state === 'ready'
                              ? 'bg-sky-500'
                              : 'bg-amber-500';

                    return (
                      <button
                        key={shot.id}
                        onClick={() => setEditingShotId(shot.id)}
                        className={cn(
                          "relative w-full flex items-center gap-2.5 p-1.5 rounded-lg border text-left transition-all",
                          isSelected
                            ? "border-primary/60 bg-primary/10 shadow-sm"
                            : "border-transparent hover:border-border hover:bg-muted/50"
                        )}
                      >
                        {isSelected && (
                          <span className="absolute left-0 top-2 bottom-2 w-0.5 bg-primary rounded-r" />
                        )}
                        {/* 紧凑缩略图 */}
                        <div className="relative w-16 aspect-video rounded overflow-hidden bg-zinc-900 shrink-0 border border-border/60 flex items-center justify-center">
                          {thumb ? (
                            <img src={thumb} alt={shot.name} className="w-full h-full object-cover" />
                          ) : (
                            <Video className="h-3.5 w-3.5 text-zinc-600" />
                          )}
                          <span className="absolute bottom-0.5 left-0.5 px-1 rounded bg-black/75 text-[9px] font-mono text-white leading-tight">
                            {String(realIdx + 1).padStart(2, '0')}
                          </span>
                        </div>

                        {/* 镜头摘要 */}
                        <div className="flex-1 min-w-0 space-y-1">
                          <div className="flex items-center justify-between gap-1">
                            <span className={cn("text-xs truncate", isSelected ? "font-semibold text-foreground" : "font-medium text-foreground/90")}>
                              {shot.name}
                            </span>
                            <span className={cn("h-2 w-2 rounded-full shrink-0", dotColor)} title={readiness.badgeLabel} />
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                            <span className={cn(
                              "px-1 rounded",
                              shot.mode === 'frames' ? "bg-blue-500/15 text-blue-600 dark:text-blue-400" : "bg-purple-500/15 text-purple-600 dark:text-purple-400"
                            )}>
                              {shot.mode === 'frames' ? '首尾帧' : '全能'}
                            </span>
                            <span className="truncate">{readiness.badgeLabel}</span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                  {filteredShots.length === 0 && (
                    <p className="text-[11px] text-muted-foreground text-center py-8">当前筛选下暂无镜头</p>
                  )}
                </div>
              </ScrollArea>
            </div>
          </ResizablePanel>

          <ResizableHandle />

          {/* 中央：电影级大屏舞台（ShotStage） */}
          <ResizablePanel defaultSize={47} minSize={30} className="min-w-0">
            <ShotStage
              shot={selectedShot}
              shotIndex={selectedIndex}
              totalShots={shots.length}
              prevShot={selectedActions.prevShot}
              busy={Boolean(
                selectedShot &&
                  (selectedShot.videoStatus === 'generating' ||
                    selectedShot.promptStatus === 'generating' ||
                    rewritingAll)
              )}
              onPrev={() => {
                if (selectedIndex > 0) setEditingShotId(shots[selectedIndex - 1].id);
              }}
              onNext={() => {
                if (selectedIndex >= 0 && selectedIndex < shots.length - 1) {
                  setEditingShotId(shots[selectedIndex + 1].id);
                }
              }}
              onRename={(name) => {
                if (selectedShot) updateShot(selectedShot.id, { name });
              }}
              onModeChange={(mode) => {
                if (selectedShot) handleShotModeChange(selectedShot, mode);
              }}
              onGenerateVideo={(s) => generateShot(s)}
              onRewrite={(s) => rewriteShotPrompt(s)}
              onGenerateFrame={(s, target) => generateFrame(s, target)}
              onOpenLibraryPicker={(target) => setPickerTarget(target)}
              onAutoFillRefs={() => void selectedActions.handleAutoFillRefImages()}
              onResumeTask={(s) => { void resumeShotTask(s); }}
              onCancelTask={(s) => cancelShotTask(s)}
              onRemove={handleRemoveShot}
              onFocusInspectorTab={setInspectorTab}
            />
          </ResizablePanel>

          <ResizableHandle />

          {/* 右侧：3-Tab 精简检视器（ShotInspector） */}
          <ResizablePanel defaultSize={32} minSize={24} maxSize={45} className="min-w-0">
            <ShotInspector
              shot={selectedShot}
              activeTab={inspectorTab}
              onTabChange={setInspectorTab}
              busy={Boolean(
                selectedShot &&
                  (selectedShot.videoStatus === 'generating' ||
                    selectedShot.promptStatus === 'generating' ||
                    rewritingAll)
              )}
              onGenerateFrame={(s, target) => generateFrame(s, target)}
              onRewrite={(s, opts) => rewriteShotPrompt(s, opts)}
              onGenerateVideo={(s) => generateShot(s)}
              onOpenLibraryPicker={(target) => setPickerTarget(target)}
              onOpenPrevis={() => setPrevisOpen(true)}
            />
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : (
        /* ==================== 网格总览视图 ==================== */
        <ScrollArea className="flex-1 min-h-0">
          <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
            {shots.map((shot, idx) => (
              <ShotCard
                key={shot.id}
                shot={shot}
                index={idx}
                selected={shot.id === selectedShot?.id}
                busy={shot.videoStatus === 'generating' || shot.promptStatus === 'generating' || rewritingAll}
                onGenerate={(s) => generateShot(s)}
                onRewrite={(s) => rewriteShotPrompt(s)}
                onResume={(s) => { void resumeShotTask(s); }}
                onCancelTask={(s) => cancelShotTask(s)}
                onEdit={(s) => {
                  setEditingShotId(s.id);
                  setViewMode('studio');
                }}
                onModeChange={handleShotModeChange}
                onRemove={handleRemoveShot}
              />
            ))}
          </div>
        </ScrollArea>
      )}

      {/* 共享弹窗：导入分镜 */}
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />

      {/* 共享弹窗：H3 服务与参数配置（替代原独立大 Tab，不打断创作上下文） */}
      <Dialog open={configOpen} onOpenChange={setConfigOpen}>
        <DialogContent className="max-w-3xl max-h-[85vh] flex flex-col p-0 overflow-hidden">
          <DialogHeader className="px-5 pt-4 pb-3 border-b shrink-0">
            <DialogTitle className="text-sm flex items-center gap-2">
              <Settings2 className="h-4 w-4 text-primary" />
              H3 云端服务与默认参数配置
            </DialogTitle>
            <DialogDescription className="text-xs">
              绑定 AutoDL / MiniMax H3 视频服务、检查改写模型与图床状态、配置新镜头默认参数。
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 min-h-0 overflow-y-auto">
            <H3ConfigPage />
          </div>
        </DialogContent>
      </Dialog>

      {/* 共享弹窗：素材库选择器 */}
      <H3LibraryPicker
        open={Boolean(pickerTarget)}
        onOpenChange={(o) => { if (!o) setPickerTarget(null); }}
        multiple={pickerTarget === 'refImages' || pickerTarget === 'keyframeRefs'}
        title={
          pickerTarget === 'first'
            ? '选择首帧图片'
            : pickerTarget === 'last'
              ? '选择尾帧图片'
              : pickerTarget === 'keyframeRefs'
                ? '选择首尾帧生图参考（可多选）'
                : '选择参考图（可多选）'
        }
        context={selectedActions.pickerContext}
        onPick={(items) => selectedActions.handleLibraryPick(pickerTarget, items)}
      />

      {/* 共享弹窗：3D 白模预演（MONOFORM） */}
      {selectedShot && (
        <PrevisStudioModal
          shot={selectedShot}
          open={previsOpen}
          onOpenChange={setPrevisOpen}
        />
      )}
    </div>
  );
}
