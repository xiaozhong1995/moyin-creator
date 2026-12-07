// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * Export View - 全引擎统一成片汇总与导出
 *
 * 自动汇总：标准导演台 / S级 Seedance / H3 海螺工作台 / 时间轴编排 / 剧本分镜
 * 彻底打通“无论从哪个引擎出片，都在同一处核验与打包导出”的最后一公里。
 */

import { useState, useCallback, useMemo } from "react";
import { useActiveScriptProject } from "@/stores/script-store";
import { useActiveDirectorProject } from "@/stores/director-store";
import { useSClassStore } from "@/stores/sclass-store";
import { useH3Store } from "@/stores/h3-store";
import { useSimpleTimelineStore } from "@/stores/simple-timeline-store";
import { useProjectStore } from "@/stores/project-store";
import { useMediaPanelStore } from "@/stores/media-panel-store";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  ArrowLeft,
  BarChart3,
  CheckCircle,
  Clapperboard,
  Copy,
  Download,
  Film,
  FolderOpen,
  Layers,
  Loader2,
  Shell,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  exportUnifiedToFolder,
  exportUnifiedFiles,
  type ExportProgress,
  type UnifiedExportItem,
  type UnifiedExportSource,
} from "@/lib/script/export-service";
import { toast } from "sonner";

type SourceFilter = "all" | UnifiedExportSource;

export function ExportView() {
  const { activeProject, activeProjectId } = useProjectStore();
  const scriptProject = useActiveScriptProject();
  const directorProject = useActiveDirectorProject();
  const sclassProjects = useSClassStore((s) => s.projects);
  const h3Projects = useH3Store((s) => s.projects);
  const timelineClips = useSimpleTimelineStore((s) => s.clips);
  const { setActiveTab, preferredProductionTab } = useMediaPanelStore();

  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);

  const scriptData = scriptProject?.scriptData;
  const targetDuration = scriptProject?.targetDuration || "60s";
  const projectName = (scriptData?.title || activeProject?.name || "未命名项目").replace(
    /[^a-zA-Z0-9\u4e00-\u9fa5_-]/g,
    "_"
  );

  // 聚合各引擎产物
  const { directorItems, sclassItems, h3Items, timelineItems, scriptItems, allItems } = useMemo(() => {
    const splitScenes = directorProject?.splitScenes || [];
    const sclassGroups = activeProjectId ? sclassProjects[activeProjectId]?.shotGroups || [] : [];
    const h3Shots = activeProjectId ? h3Projects[activeProjectId]?.shots || [] : [];
    const scriptShots = scriptProject?.shots || [];

    const dItems: UnifiedExportItem[] = splitScenes.map((scene, idx) => ({
      id: `director_${scene.id}`,
      source: "director",
      sourceLabel: "导演台",
      index: idx + 1,
      name: scene.sceneName || `分镜 ${idx + 1}`,
      duration: scene.duration || 5,
      imageUrl: scene.imageHttpUrl || scene.imageDataUrl || null,
      endFrameUrl: scene.endFrameHttpUrl || scene.endFrameImageUrl || null,
      videoUrl: scene.videoUrl || null,
      prompt: scene.videoPromptZh || scene.videoPrompt || scene.actionSummary || "",
    }));

    const sItems: UnifiedExportItem[] = sclassGroups.map((group, idx) => ({
      id: `sclass_${group.id}`,
      source: "sclass",
      sourceLabel: "S级",
      index: idx + 1,
      name: group.name || `镜头组 ${idx + 1}`,
      duration: group.totalDuration || 10,
      imageUrl: group.gridImageUrl || null,
      endFrameUrl: null,
      videoUrl: group.videoUrl || null,
      prompt: group.mergedPrompt || "",
    }));

    const hItems: UnifiedExportItem[] = h3Shots.map((shot, idx) => ({
      id: `h3_${shot.id}`,
      source: "h3",
      sourceLabel: "H3海螺",
      index: idx + 1,
      name: shot.name || `H3镜头 ${idx + 1}`,
      duration: shot.duration || 5,
      imageUrl: shot.firstFrameHttpUrl || shot.firstFrameUrl || null,
      endFrameUrl: shot.lastFrameHttpUrl || shot.lastFrameUrl || null,
      videoUrl: shot.videoUrl || null,
      prompt: shot.h3Prompt || shot.sourcePrompt || "",
    }));

    const tItems: UnifiedExportItem[] = timelineClips.map((clip, idx) => ({
      id: `timeline_${clip.id}`,
      source: "timeline",
      sourceLabel: "时间轴",
      index: idx + 1,
      name: clip.name || `片段 ${idx + 1}`,
      duration: clip.duration || 5,
      imageUrl: clip.thumbnailUrl || null,
      endFrameUrl: null,
      videoUrl: clip.url || null,
      prompt: "",
    }));

    const scItems: UnifiedExportItem[] =
      dItems.length === 0 && sItems.length === 0 && hItems.length === 0
        ? scriptShots.map((shot, idx) => ({
            id: `script_${shot.id}`,
            source: "script",
            sourceLabel: "剧本",
            index: idx + 1,
            name: shot.actionSummary?.slice(0, 20) || `镜头 ${idx + 1}`,
            duration: shot.duration || 3,
            imageUrl: shot.imageUrl || null,
            endFrameUrl: null,
            videoUrl: shot.videoUrl || null,
            prompt: shot.videoPrompt || shot.imagePrompt || shot.actionSummary || "",
          }))
        : [];

    // 全部汇总：合并所有实际制作引擎的产物（避免时间轴与引擎重复计数）
    const combined = [...dItems, ...sItems, ...hItems, ...scItems];
    return {
      directorItems: dItems,
      sclassItems: sItems,
      h3Items: hItems,
      timelineItems: tItems,
      scriptItems: scItems,
      allItems: combined,
    };
  }, [directorProject?.splitScenes, activeProjectId, sclassProjects, h3Projects, timelineClips, scriptProject?.shots]);

  const activeItems = useMemo(() => {
    switch (sourceFilter) {
      case "director":
        return directorItems;
      case "sclass":
        return sclassItems;
      case "h3":
        return h3Items;
      case "timeline":
        return timelineItems;
      case "script":
        return scriptItems;
      default:
        return allItems;
    }
  }, [sourceFilter, directorItems, sclassItems, h3Items, timelineItems, scriptItems, allItems]);

  const totalItems = activeItems.length;
  const videosReady = activeItems.filter((i) => Boolean(i.videoUrl)).length;
  const imagesReady = activeItems.filter((i) => Boolean(i.imageUrl)).length;
  const endFramesReady = activeItems.filter((i) => Boolean(i.endFrameUrl)).length;
  const progress = totalItems > 0 ? Math.round((videosReady / totalItems) * 100) : 0;
  const canExport = videosReady > 0 || imagesReady > 0 || endFramesReady > 0;
  const estimatedDuration = activeItems.reduce((sum, i) => sum + (i.duration || 5), 0);

  const sourceTabs: Array<{
    id: SourceFilter;
    label: string;
    count: number;
    videoCount: number;
  }> = [
    {
      id: "all",
      label: "全部汇总",
      count: allItems.length,
      videoCount: allItems.filter((i) => Boolean(i.videoUrl)).length,
    },
    {
      id: "director",
      label: "导演台",
      count: directorItems.length,
      videoCount: directorItems.filter((i) => Boolean(i.videoUrl)).length,
    },
    {
      id: "sclass",
      label: "S级 Seedance",
      count: sclassItems.length,
      videoCount: sclassItems.filter((i) => Boolean(i.videoUrl)).length,
    },
    {
      id: "h3",
      label: "H3 海螺",
      count: h3Items.length,
      videoCount: h3Items.filter((i) => Boolean(i.videoUrl)).length,
    },
    {
      id: "timeline",
      label: "时间轴编排",
      count: timelineItems.length,
      videoCount: timelineItems.filter((i) => Boolean(i.videoUrl)).length,
    },
  ];

  const handleExportToFolder = useCallback(async () => {
    if (isExporting || !canExport) return;
    setIsExporting(true);
    setExportProgress({ current: 0, total: 0, message: "准备导出..." });
    try {
      const success = await exportUnifiedToFolder(
        {
          projectName,
          items: activeItems,
          includeImages: true,
          includeVideos: true,
          includeEndFrames: true,
        },
        (p) => setExportProgress(p)
      );
      if (success) toast.success("导出完成！");
    } catch (error) {
      toast.error(`导出失败: ${(error as Error).message}`);
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  }, [isExporting, canExport, projectName, activeItems]);

  const handleDownloadFiles = useCallback(async () => {
    if (isExporting || !canExport) return;
    setIsExporting(true);
    setExportProgress({ current: 0, total: 0, message: "准备下载..." });
    try {
      await exportUnifiedFiles(
        {
          projectName,
          items: activeItems,
          includeImages: true,
          includeVideos: true,
          includeEndFrames: true,
        },
        (p) => setExportProgress(p)
      );
      toast.success("下载完成！");
    } catch (error) {
      toast.error(`下载失败: ${(error as Error).message}`);
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  }, [isExporting, canExport, projectName, activeItems]);

  const handleCopyManifest = useCallback(async () => {
    const summary = {
      projectName,
      sourceFilter,
      totalItems,
      videosReady,
      imagesReady,
      estimatedDurationSec: estimatedDuration,
      items: activeItems.map((i, idx) => ({
        order: idx + 1,
        source: i.sourceLabel,
        name: i.name,
        duration: i.duration,
        hasVideo: Boolean(i.videoUrl),
        hasImage: Boolean(i.imageUrl),
      })),
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(summary, null, 2));
      toast.success("已复制成片清单 JSON 到剪贴板");
    } catch {
      toast.error("复制失败");
    }
  }, [projectName, sourceFilter, totalItems, videosReady, imagesReady, estimatedDuration, activeItems]);

  return (
    <div className="flex flex-col h-full bg-background overflow-hidden">
      {/* Header */}
      <div className="h-14 border-b border-border bg-panel px-6 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3">
          <Film className="w-5 h-5 text-primary" />
          <h2 className="text-base font-bold text-foreground">成片汇总与导出</h2>
          <span className="text-[10px] text-muted-foreground font-mono uppercase tracking-wider bg-muted px-2 py-0.5 rounded hidden sm:inline">
            Unified Export
          </span>
        </div>

        {/* Source Filter Pills */}
        <div className="flex items-center gap-1 overflow-x-auto">
          {sourceTabs.map((tab) => {
            const isActive = sourceFilter === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setSourceFilter(tab.id)}
                className={cn(
                  "flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors shrink-0",
                  isActive
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                )}
              >
                <span>{tab.label}</span>
                {tab.count > 0 && (
                  <span
                    className={cn(
                      "px-1.5 rounded text-[10px] font-mono",
                      isActive ? "bg-primary/20 text-primary" : "bg-muted text-muted-foreground"
                    )}
                  >
                    {tab.videoCount > 0 ? `${tab.videoCount}视` : tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <ScrollArea className="flex-1">
        <div className="p-6 md:p-10">
          <div className="max-w-6xl mx-auto space-y-6">
            {/* Main Status Panel */}
            <div className="bg-card border border-border rounded-xl p-6 md:p-8 shadow-xl relative overflow-hidden">
              <div className="absolute top-0 right-0 p-40 bg-primary/5 blur-[120px] rounded-full pointer-events-none" />
              <div className="absolute bottom-0 left-0 p-28 bg-emerald-500/5 blur-[100px] rounded-full pointer-events-none" />

              <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 relative z-10 gap-6">
                <div>
                  <div className="flex items-center gap-2.5 mb-2">
                    <h3 className="text-2xl font-bold text-foreground tracking-tight">
                      {scriptData?.title || activeProject?.name || "未命名项目"}
                    </h3>
                    <Badge variant="outline" className="text-[10px] font-mono uppercase">
                      {sourceTabs.find((t) => t.id === sourceFilter)?.label}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-6 mt-3 flex-wrap">
                    <div className="flex flex-col">
                      <span className="text-[10px] text-muted-foreground uppercase tracking-wider font-medium mb-0.5">
                        镜头/片段
                      </span>
                      <span className="text-sm font-mono text-foreground">{totalItems}</span>
                    </div>
                    <div className="w-px h-6 bg-border" />
                    <div className="flex flex-col">
                      <span className="text-[10px] text-muted-foreground uppercase tracking-wider font-medium mb-0.5">
                        已出视频
                      </span>
                      <span className="text-sm font-mono text-emerald-500 font-semibold">{videosReady}</span>
                    </div>
                    <div className="w-px h-6 bg-border" />
                    <div className="flex flex-col">
                      <span className="text-[10px] text-muted-foreground uppercase tracking-wider font-medium mb-0.5">
                        已出画面
                      </span>
                      <span className="text-sm font-mono text-foreground">{imagesReady}</span>
                    </div>
                    <div className="w-px h-6 bg-border" />
                    <div className="flex flex-col">
                      <span className="text-[10px] text-muted-foreground uppercase tracking-wider font-medium mb-0.5">
                        预计时长
                      </span>
                      <span className="text-sm font-mono text-foreground">~{estimatedDuration}s</span>
                    </div>
                    <div className="w-px h-6 bg-border" />
                    <div className="flex flex-col">
                      <span className="text-[10px] text-muted-foreground uppercase tracking-wider font-medium mb-0.5">
                        目标时长
                      </span>
                      <span className="text-sm font-mono text-foreground">{targetDuration}</span>
                    </div>
                  </div>
                </div>

                <div className="text-right bg-muted/50 p-4 rounded-lg border border-border backdrop-blur-sm min-w-[150px]">
                  <div className="flex items-baseline justify-end gap-1 mb-1">
                    <span className="text-3xl font-mono font-bold text-primary">{progress}</span>
                    <span className="text-sm text-muted-foreground">%</span>
                  </div>
                  <div className="text-[10px] text-muted-foreground uppercase tracking-widest flex items-center justify-end gap-1.5">
                    {progress === 100 && totalItems > 0 ? (
                      <CheckCircle className="w-3 h-3 text-emerald-500" />
                    ) : (
                      <BarChart3 className="w-3 h-3" />
                    )}
                    视频完成度
                  </div>
                </div>
              </div>

              {/* Sequence Map */}
              <div className="mb-8 relative z-10">
                <div className="flex justify-between text-[10px] text-muted-foreground font-mono uppercase tracking-widest mb-2 px-1">
                  <span>Sequence Map</span>
                  <span>
                    视频 {videosReady}/{totalItems} · 图片 {imagesReady}/{totalItems}
                  </span>
                </div>
                <div className="h-20 bg-muted/30 rounded-lg border border-border flex items-center px-2 gap-1 overflow-x-auto relative shadow-inner">
                  {totalItems === 0 ? (
                    <div className="w-full flex flex-col items-center justify-center gap-2 text-muted-foreground text-xs">
                      <span>当前来源暂无成片数据</span>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs gap-1"
                        onClick={() => setActiveTab(preferredProductionTab)}
                      >
                        <ArrowLeft className="h-3 w-3" />
                        前往制作台生成画面/视频
                      </Button>
                    </div>
                  ) : (
                    activeItems.map((item, idx) => {
                      const hasVideo = Boolean(item.videoUrl);
                      const hasImage = Boolean(item.imageUrl);
                      return (
                        <div
                          key={item.id}
                          className={cn(
                            "h-14 min-w-[6px] flex-1 rounded-[2px] transition-all relative group flex flex-col justify-end overflow-hidden",
                            hasVideo
                              ? "bg-emerald-500/40 border border-emerald-500/40 hover:bg-emerald-500/55"
                              : hasImage
                                ? "bg-primary/40 border border-primary/40 hover:bg-primary/55"
                                : "bg-muted border border-border hover:bg-muted/80"
                          )}
                          title={`${item.sourceLabel} #${idx + 1} ${item.name}`}
                        >
                          <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover:block z-20 whitespace-nowrap">
                            <div className="bg-popover text-popover-foreground text-[10px] px-2 py-1 rounded border border-border shadow-xl">
                              [{item.sourceLabel}] {item.name}
                              {hasVideo ? " ✓视频" : hasImage ? " ✓图片" : " · 待生成"}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Export Progress */}
              {exportProgress && (
                <div className="mb-6 space-y-2 relative z-10">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>{exportProgress.message}</span>
                    {exportProgress.total > 0 && (
                      <span>
                        {exportProgress.current}/{exportProgress.total}
                      </span>
                    )}
                  </div>
                  <Progress
                    value={
                      exportProgress.total > 0
                        ? (exportProgress.current / exportProgress.total) * 100
                        : 0
                    }
                    className="h-1.5"
                  />
                </div>
              )}

              {/* Action Buttons */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 relative z-10">
                <Button
                  disabled={!canExport || isExporting}
                  onClick={handleExportToFolder}
                  className={cn(
                    "h-12 font-bold text-xs uppercase tracking-widest transition-all",
                    canExport && !isExporting
                      ? "bg-primary text-primary-foreground hover:bg-primary/90"
                      : "bg-muted text-muted-foreground cursor-not-allowed"
                  )}
                >
                  {isExporting ? (
                    <>
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                      导出中...
                    </>
                  ) : (
                    <>
                      <FolderOpen className="w-4 h-4 mr-2" />
                      选择文件夹导出（含 manifest + 素材）
                    </>
                  )}
                </Button>

                <Button
                  variant="outline"
                  disabled={!canExport || isExporting}
                  onClick={handleDownloadFiles}
                  className="h-12 font-bold text-xs uppercase tracking-widest"
                >
                  <Download className="w-4 h-4 mr-2" />
                  逐个下载全部素材
                </Button>
              </div>

              {canExport && (
                <div className="mt-4 text-xs text-muted-foreground relative z-10">
                  可导出：{videosReady} 个视频 · {imagesReady} 张首帧
                  {endFramesReady > 0 ? ` · ${endFramesReady} 张尾帧` : ""}
                </div>
              )}
            </div>

            {/* Quick Engine Jump & Utility Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <button
                onClick={() => setActiveTab("director")}
                className="p-4 bg-card border border-border rounded-xl hover:border-primary/50 transition-colors text-left flex flex-col justify-between gap-3"
              >
                <div className="flex items-center justify-between w-full">
                  <Clapperboard className="w-4 h-4 text-primary" />
                  <Badge variant="secondary" className="text-[10px] font-mono">
                    {directorItems.filter((i) => i.videoUrl).length}/{directorItems.length} 视频
                  </Badge>
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-foreground">标准导演台</h4>
                  <p className="text-xs text-muted-foreground mt-0.5">返回继续补齐逐镜画面或视频</p>
                </div>
              </button>

              <button
                onClick={() => setActiveTab("sclass")}
                className="p-4 bg-card border border-border rounded-xl hover:border-primary/50 transition-colors text-left flex flex-col justify-between gap-3"
              >
                <div className="flex items-center justify-between w-full">
                  <Sparkles className="w-4 h-4 text-primary" />
                  <Badge variant="secondary" className="text-[10px] font-mono">
                    {sclassItems.filter((i) => i.videoUrl).length}/{sclassItems.length} 组视频
                  </Badge>
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-foreground">S级 · Seedance</h4>
                  <p className="text-xs text-muted-foreground mt-0.5">查看或继续生成多镜头叙事组视频</p>
                </div>
              </button>

              <button
                onClick={() => setActiveTab("h3studio")}
                className="p-4 bg-card border border-border rounded-xl hover:border-primary/50 transition-colors text-left flex flex-col justify-between gap-3"
              >
                <div className="flex items-center justify-between w-full">
                  <Shell className="w-4 h-4 text-primary" />
                  <Badge variant="secondary" className="text-[10px] font-mono">
                    {h3Items.filter((i) => i.videoUrl).length}/{h3Items.length} 视频
                  </Badge>
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-foreground">H3 · 海螺工作台</h4>
                  <p className="text-xs text-muted-foreground mt-0.5">查看或继续生成首尾帧 / 全能参考视频</p>
                </div>
              </button>
            </div>

            {/* Manifest copy + quick download */}
            <div className="flex items-center justify-end gap-2">
              <Button size="sm" variant="ghost" className="text-xs gap-1.5" onClick={handleCopyManifest}>
                <Copy className="w-3.5 h-3.5" />
                复制成片清单 JSON
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-xs gap-1.5"
                disabled={!canExport || isExporting}
                onClick={handleDownloadFiles}
              >
                <Layers className="w-3.5 h-3.5" />
                仅下载当前筛选素材
              </Button>
            </div>
          </div>
        </div>
      </ScrollArea>
    </div>
  );
}
