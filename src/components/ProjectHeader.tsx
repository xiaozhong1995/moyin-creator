// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * ProjectHeader - 统一工作流顶栏
 *
 * 左侧：项目名 + 全局分集切换器
 * 中间：交互式 4 步 Pipeline Stepper（剧本 → 资产 → 制作 → 导出），带实时进度徽标
 * 右侧：智能「下一步」快捷推进 + 任务中心 + 自动保存状态
 */

import { useEffect, useRef, useState } from "react";
import { useProjectStore } from "@/stores/project-store";
import { useScriptStore } from "@/stores/script-store";
import { useMediaPanelStore } from "@/stores/media-panel-store";
import { useProjectPipeline } from "@/hooks/use-project-pipeline";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CloudOff,
  Clock,
  Loader2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TaskCenterDialog } from "@/components/TaskCenterDialog";
import { useTaskCenterStore } from "@/stores/task-center-store";
import type { PipelineStepId, PipelineStepState } from "@/lib/workflow/pipeline-status";

export type SaveStatus = "saved" | "saving" | "unsaved";

function getActiveStepId(activeTab: string): PipelineStepId | null {
  switch (activeTab) {
    case "script":
      return "script";
    case "characters":
    case "scenes":
    case "assets":
      return "assets";
    case "director":
    case "sclass":
    case "h3studio":
    case "canvas":
      return "production";
    case "export":
      return "export";
    default:
      return null;
  }
}

function StepStateDot({ state, isActive }: { state: PipelineStepState; isActive: boolean }) {
  if (state === "completed") {
    return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />;
  }
  if (state === "in_progress") {
    return <Clock className={cn("h-3.5 w-3.5 shrink-0", isActive ? "text-primary" : "text-amber-500")} />;
  }
  return <Circle className={cn("h-3 w-3 shrink-0", isActive ? "text-primary" : "text-muted-foreground/50")} />;
}

export function ProjectHeader() {
  const { activeProject } = useProjectStore();
  const { activeTab, activeEpisodeIndex, selectEpisode, setActiveTab } = useMediaPanelStore();
  const scriptStore = useScriptStore();
  const recoverInterrupted = useTaskCenterStore((state) => state.recoverInterrupted);
  const pipeline = useProjectPipeline();

  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastUpdateRef = useRef<number>(0);

  // Get current project data for change detection
  const projectId = activeProject?.id;
  const scriptProject = projectId ? scriptStore.projects[projectId] : null;
  const currentUpdatedAt = scriptProject?.updatedAt || 0;
  const episodes = scriptProject?.episodeRawScripts || [];
  const scriptEpisodes = scriptProject?.scriptData?.episodes || [];
  const episodeOptions =
    episodes.length > 0
      ? episodes.map((ep) => ({ index: ep.episodeIndex, title: ep.title }))
      : scriptEpisodes.map((ep) => ({ index: ep.index, title: ep.title }));

  // Auto-save effect with 1s debounce
  useEffect(() => {
    if (!projectId || currentUpdatedAt === 0) return;

    if (lastUpdateRef.current === currentUpdatedAt) return;

    setSaveStatus("unsaved");

    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }

    saveTimeoutRef.current = setTimeout(() => {
      setSaveStatus("saving");

      setTimeout(() => {
        setSaveStatus("saved");
        lastUpdateRef.current = currentUpdatedAt;
      }, 300);
    }, 1000);

    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
    };
  }, [projectId, currentUpdatedAt]);

  useEffect(() => {
    recoverInterrupted();
  }, [recoverInterrupted]);

  const activeStepId = getActiveStepId(activeTab);
  const showNextAction =
    pipeline.nextAction &&
    pipeline.nextAction.targetTab !== activeTab &&
    !(activeStepId === pipeline.nextAction.stepId && activeTab !== "overview");

  return (
    <div className="h-11 bg-panel border-b border-border px-3 flex items-center justify-between gap-2 shrink-0">
      {/* Left: Project Name + Global Episode Selector */}
      <div className="flex items-center gap-1.5 min-w-0 shrink-0">
        <button
          onClick={() => setActiveTab("overview")}
          className="text-sm font-medium text-foreground hover:text-primary transition-colors truncate max-w-[160px]"
          title="返回项目概览"
        >
          {activeProject?.name || "未命名项目"}
        </button>

        {episodeOptions.length > 0 && (
          <>
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/50 shrink-0" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-muted/60 hover:bg-muted text-foreground transition-colors"
                  title="切换当前工作集上下文"
                >
                  <span>{activeEpisodeIndex != null ? `第${activeEpisodeIndex}集` : "全剧"}</span>
                  <ChevronDown className="h-3 w-3 text-muted-foreground" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-48">
                <DropdownMenuItem
                  onClick={() => selectEpisode(null, projectId)}
                  className={cn(activeEpisodeIndex == null && "bg-primary/10 text-primary font-medium")}
                >
                  全剧视图（全部 {episodeOptions.length} 集）
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {episodeOptions.map((ep) => (
                  <DropdownMenuItem
                    key={ep.index}
                    onClick={() => selectEpisode(ep.index, projectId)}
                    className={cn(
                      "truncate",
                      activeEpisodeIndex === ep.index && "bg-primary/10 text-primary font-medium"
                    )}
                  >
                    第{ep.index}集 · {ep.title.replace(/^第\d+集[：:]?\s*/, "") || "未命名"}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
      </div>

      {/* Center: Interactive 4-Step Pipeline Stepper */}
      <TooltipProvider delayDuration={200}>
        <div className="hidden lg:flex items-center gap-1 min-w-0">
          {pipeline.steps.map((step, idx) => {
            const isActive = activeStepId === step.id;
            return (
              <div key={step.id} className="flex items-center">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      onClick={() => setActiveTab(step.targetTab)}
                      className={cn(
                        "flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs transition-all",
                        isActive
                          ? "bg-primary/15 text-primary font-medium ring-1 ring-primary/30"
                          : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                      )}
                    >
                      <StepStateDot state={step.state} isActive={isActive} />
                      <span>{step.shortLabel}</span>
                      <span
                        className={cn(
                          "px-1.5 py-0.2 rounded text-[10px] font-mono",
                          isActive
                            ? "bg-primary/20 text-primary"
                            : step.state === "completed"
                              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                              : "bg-muted text-muted-foreground"
                        )}
                      >
                        {step.badge}
                      </span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="max-w-xs">
                    <p className="font-medium text-xs">
                      {step.stepNumber} · {step.label}
                    </p>
                    <p className="text-[11px] text-muted-foreground mt-0.5">{step.detail}</p>
                  </TooltipContent>
                </Tooltip>
                {idx < pipeline.steps.length - 1 && (
                  <ChevronRight className="h-3 w-3 text-muted-foreground/40 mx-0.5 shrink-0" />
                )}
              </div>
            );
          })}
        </div>
      </TooltipProvider>

      {/* Right: Recommended Next Action + Task Center + Save Status */}
      <div className="flex items-center gap-2 shrink-0">
        {showNextAction && (
          <TooltipProvider delayDuration={200}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="sm"
                  variant="default"
                  className="h-7 px-2.5 text-xs gap-1 hidden sm:inline-flex"
                  onClick={() => setActiveTab(pipeline.nextAction.targetTab)}
                >
                  <span>{pipeline.nextAction.label}</span>
                  <ArrowRight className="h-3 w-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {pipeline.nextAction.description}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
        <TaskCenterDialog />
        <SaveStatusIndicator status={saveStatus} />
      </div>
    </div>
  );
}

function SaveStatusIndicator({ status }: { status: SaveStatus }) {
  return (
    <div
      className={cn(
        "flex items-center gap-1.5 px-2 py-1 rounded text-[10px] font-mono uppercase tracking-wider transition-colors",
        status === "saved" && "text-green-500/70 bg-green-500/5",
        status === "saving" && "text-yellow-500/70 bg-yellow-500/5",
        status === "unsaved" && "text-zinc-500 bg-zinc-800/50"
      )}
    >
      {status === "saved" && (
        <>
          <Check className="w-3 h-3" />
          <span>Saved</span>
        </>
      )}
      {status === "saving" && (
        <>
          <Loader2 className="w-3 h-3 animate-spin" />
          <span>Saving...</span>
        </>
      )}
      {status === "unsaved" && (
        <>
          <CloudOff className="w-3 h-3" />
          <span>Unsaved</span>
        </>
      )}
    </div>
  );
}
