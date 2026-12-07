// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * WorkflowSubNav — 统一子工作区切换条 & 跨步骤回流条
 *
 * 1. AssetsSubNav: 统一「角色库 / 场景库 / 风格与道具」，消除三者割裂感
 * 2. ProductionEngineBar: 统一「标准导演台 / S级 Seedance / H3 海螺」，并内置一键同步剧本分镜与去导出入口
 * 3. ReturnContextBanner: 跨步骤跳转（如从剧本跳去补全角色/场景）后的回流引导条
 */

import { useMemo } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Clapperboard,
  Download,
  Film,
  FolderOpen,
  MapPin,
  Network,
  RefreshCw,
  Shell,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useMediaPanelStore, type Tab, type ProductionEngineTab } from "@/stores/media-panel-store";
import { useProjectStore } from "@/stores/project-store";
import { useActiveScriptProject } from "@/stores/script-store";
import { useActiveDirectorProject } from "@/stores/director-store";
import { useCharacterLibraryStore } from "@/stores/character-library-store";
import { useSceneStore } from "@/stores/scene-store";
import { useAppSettingsStore } from "@/stores/app-settings-store";
import { useProjectPipeline } from "@/hooks/use-project-pipeline";
import {
  applyIncrementalScriptSync,
  computeScriptSyncDiff,
  syncScriptToDirectorStore,
} from "@/lib/workflow/script-sync";

// ==================== 1. Return Context Banner ====================

export function ReturnContextBanner() {
  const { returnContext, returnToOrigin, setReturnContext, activeTab } = useMediaPanelStore();

  if (!returnContext || returnContext.fromTab === activeTab) {
    return null;
  }

  return (
    <div className="h-9 px-4 bg-primary/10 border-b border-primary/20 flex items-center justify-between gap-3 shrink-0">
      <div className="flex items-center gap-2 min-w-0 text-xs">
        <span className="inline-flex h-1.5 w-1.5 rounded-full bg-primary shrink-0" />
        <span className="text-foreground/90 truncate">
          {returnContext.hint || "完成当前步骤后，可一键返回上一工作区"}
        </span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <Button
          size="sm"
          variant="default"
          className="h-6 px-2.5 text-xs gap-1"
          onClick={returnToOrigin}
        >
          <ArrowLeft className="h-3 w-3" />
          完成并{returnContext.label}
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="h-6 w-6 text-muted-foreground hover:text-foreground"
          onClick={() => setReturnContext(null)}
          title="关闭提示"
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}

// ==================== 2. Assets Sub-Navigation ====================

const ASSET_TABS: Array<{
  id: Tab;
  label: string;
  icon: typeof Users;
}> = [
  { id: "characters", label: "角色库", icon: Users },
  { id: "scenes", label: "场景库", icon: MapPin },
  { id: "assets", label: "风格与道具", icon: FolderOpen },
];

export function AssetsSubNav() {
  const { activeTab, setActiveTab } = useMediaPanelStore();
  const pipeline = useProjectPipeline();

  const getBadge = (id: Tab) => {
    if (id === "characters") {
      return pipeline.scriptCharacterCount > 0
        ? `${pipeline.readyCharacterCount}/${pipeline.scriptCharacterCount}`
        : pipeline.readyCharacterCount > 0
          ? `${pipeline.readyCharacterCount}`
          : null;
    }
    if (id === "scenes") {
      return pipeline.scriptEnvironmentCount > 0
        ? `${pipeline.readySceneCount}/${pipeline.scriptEnvironmentCount}`
        : pipeline.readySceneCount > 0
          ? `${pipeline.readySceneCount}`
          : null;
    }
    return null;
  };

  return (
    <div className="h-9 px-3 bg-panel/80 border-b border-border flex items-center justify-between gap-2 shrink-0">
      <div className="flex items-center gap-1">
        <span className="text-[11px] font-medium text-muted-foreground mr-2 hidden sm:inline">
          02 · 资产准备
        </span>
        {ASSET_TABS.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          const badge = getBadge(item.id);
          return (
            <button
              key={item.id}
              onClick={() => setActiveTab(item.id)}
              className={cn(
                "flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors",
                isActive
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{item.label}</span>
              {badge && (
                <span
                  className={cn(
                    "px-1.5 py-0.2 rounded text-[10px] font-mono",
                    isActive
                      ? "bg-primary/20 text-primary"
                      : "bg-muted text-muted-foreground"
                  )}
                >
                  {badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {pipeline.hasScript && (
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground gap-1"
            onClick={() => setActiveTab("script")}
          >
            <ArrowLeft className="h-3 w-3" />
            回剧本
          </Button>
        )}
        <Button
          size="sm"
          variant={pipeline.missingCharacterCount === 0 && pipeline.missingSceneCount === 0 && pipeline.hasScript ? "default" : "outline"}
          className="h-6 px-2.5 text-xs gap-1"
          onClick={() => setActiveTab(pipeline.recommendedProductionTab)}
        >
          下一步：制作出片
          <ArrowRight className="h-3 w-3" />
        </Button>
      </div>
    </div>
  );
}

// ==================== 3. Production Engine Bar ====================

const PRODUCTION_ENGINES: Array<{
  id: ProductionEngineTab | "canvas";
  label: string;
  desc: string;
  icon: typeof Clapperboard;
}> = [
  { id: "director", label: "标准导演台", desc: "逐镜精细生图与视频", icon: Clapperboard },
  { id: "sclass", label: "S级 · Seedance", desc: "多镜头分组叙事视频", icon: Sparkles },
  { id: "h3studio", label: "H3 · 海螺工作台", desc: "首尾帧 / 全能参考出片", icon: Shell },
  { id: "canvas", label: "关系画布", desc: "资产与镜头可视化串联、拖拽绑定", icon: Network },
];

export function ProductionEngineBar() {
  const { activeTab, setActiveTab, activeEpisodeIndex } = useMediaPanelStore();
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const scriptProject = useActiveScriptProject();
  const directorProject = useActiveDirectorProject();
  const characters = useCharacterLibraryStore((s) => s.characters);
  const scenes = useSceneStore((s) => s.scenes);
  const resourceSharing = useAppSettingsStore((s) => s.resourceSharing);
  const pipeline = useProjectPipeline();

  const syncDiff = useMemo(() => {
    if (!scriptProject?.scriptData) return null;
    const existing = directorProject?.splitScenes || [];
    if (existing.length === 0) return null;
    const libraryCharacters = resourceSharing.shareCharacters
      ? characters
      : activeProjectId
        ? characters.filter((c) => c.projectId === activeProjectId)
        : [];
    const libraryScenes = resourceSharing.shareScenes
      ? scenes
      : activeProjectId
        ? scenes.filter((s) => s.projectId === activeProjectId)
        : [];
    return computeScriptSyncDiff(
      {
        scriptData: scriptProject.scriptData,
        shots: scriptProject.shots || [],
        libraryCharacters,
        libraryScenes,
        activeEpisodeIndex,
      },
      existing
    );
  }, [
    scriptProject?.scriptData,
    scriptProject?.shots,
    directorProject?.splitScenes,
    characters,
    scenes,
    resourceSharing.shareCharacters,
    resourceSharing.shareScenes,
    activeProjectId,
    activeEpisodeIndex,
  ]);

  const getCountBadge = (id: ProductionEngineTab | "canvas") => {
    if (id === "canvas") return null;
    if (id === "director") {
      if (pipeline.directorVideoCount > 0) return `${pipeline.directorVideoCount}/${pipeline.directorShotCount}视`;
      return pipeline.directorShotCount > 0 ? `${pipeline.directorShotCount}镜` : null;
    }
    if (id === "sclass") {
      if (pipeline.sclassVideoCount > 0) return `${pipeline.sclassVideoCount}/${pipeline.sclassGroupCount}视`;
      return pipeline.sclassGroupCount > 0 ? `${pipeline.sclassGroupCount}组` : null;
    }
    if (pipeline.h3VideoCount > 0) return `${pipeline.h3VideoCount}/${pipeline.h3ShotCount}视`;
    return pipeline.h3ShotCount > 0 ? `${pipeline.h3ShotCount}镜` : null;
  };

  const handleSyncScriptToDirector = () => {
    if (!activeProjectId) return;
    const result = syncScriptToDirectorStore(activeProjectId, activeEpisodeIndex);
    if (result.addedCount === 0) {
      toast.info("当前剧本暂无可导入的分镜，请先在「剧本」中解析并生成分镜");
      return;
    }
    const details = [
      `已同步 ${result.addedCount} 个分镜`,
      result.matchedSceneCount > 0 ? `自动匹配 ${result.matchedSceneCount} 个场景参考` : null,
      result.matchedCharacterShots > 0 ? `${result.matchedCharacterShots} 镜已绑定角色` : null,
      (result.matchedVariationShots || 0) > 0 ? `${result.matchedVariationShots} 镜已自动套用服饰/阶段造型` : null,
    ]
      .filter(Boolean)
      .join("，");
    toast.success(details);
  };

  const handleIncrementalSync = () => {
    if (!activeProjectId) return;
    const result = applyIncrementalScriptSync(activeProjectId, activeEpisodeIndex);
    if ((result.addedCount || 0) === 0 && (result.updatedCount || 0) === 0) {
      toast.info("制作台已是最新，无需同步");
      return;
    }
    const parts = [
      result.updatedCount ? `更新 ${result.updatedCount} 镜` : null,
      result.addedCount ? `新增 ${result.addedCount} 镜` : null,
    ].filter(Boolean);
    toast.success(`无损增量同步完成：${parts.join("，")}（已生成的图片和视频均已保留）`);
  };

  return (
    <div className="h-9 px-3 bg-panel/80 border-b border-border flex items-center justify-between gap-2 shrink-0">
      <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
        <span className="text-[11px] font-medium text-muted-foreground mr-2 shrink-0 hidden md:inline">
          03 · 制作引擎
        </span>
        {PRODUCTION_ENGINES.map((engine) => {
          const Icon = engine.icon;
          const isActive = activeTab === engine.id;
          const badge = getCountBadge(engine.id);
          return (
            <button
              key={engine.id}
              onClick={() => setActiveTab(engine.id)}
              title={engine.desc}
              className={cn(
                "flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors shrink-0",
                isActive
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{engine.label}</span>
              {badge && (
                <span
                  className={cn(
                    "px-1.5 py-0.2 rounded text-[10px] font-mono",
                    isActive
                      ? "bg-primary/20 text-primary"
                      : "bg-muted text-muted-foreground"
                  )}
                >
                  {badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {pipeline.scriptShotCount > 0 && pipeline.directorShotCount === 0 && (
          <Button
            size="sm"
            variant="secondary"
            className="h-6 px-2.5 text-xs gap-1"
            onClick={handleSyncScriptToDirector}
            title="将当前剧本分镜一键导入制作台，并自动关联已生成的角色和场景参考图"
          >
            <Download className="h-3 w-3" />
            一键同步剧本 ({pipeline.scriptShotCount}镜)
          </Button>
        )}
        {syncDiff && syncDiff.totalChanges > 0 && (
          <Button
            size="sm"
            variant="outline"
            className="h-6 px-2.5 text-xs gap-1 border-amber-500/50 bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20"
            onClick={handleIncrementalSync}
            title={`检测到上游剧本变更（${syncDiff.changedFieldsSummary.join("、")}），点击无损同步并保留已有图/视频`}
          >
            <RefreshCw className="h-3 w-3" />
            上游有 {syncDiff.totalChanges} 处更新 · 增量同步
          </Button>
        )}
        <Button
          size="sm"
          variant={pipeline.exportableVideoCount > 0 ? "default" : "outline"}
          className="h-6 px-2.5 text-xs gap-1"
          onClick={() => setActiveTab("export")}
        >
          <Film className="h-3 w-3" />
          导出成片
          {pipeline.exportableVideoCount > 0 && (
            <span className="font-mono text-[10px]">({pipeline.exportableVideoCount})</span>
          )}
        </Button>
      </div>
    </div>
  );
}
