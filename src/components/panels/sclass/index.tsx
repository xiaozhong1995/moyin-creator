// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * S级面板 — Seedance 2.0 多模态创作板块
 * 
 * 复用 director-store 的分镜数据（SplitScene[]），
 * 以「分组」为核心进行多镜头合并叙事视频生成。
 * 
 * 两种模式：
 * - 分镜模式：从剧本流水线导入的分镜，按组生成视频
 * - 自由模式：纯素材上传 + 提示词（后续实现）
 */

import { useEffect } from "react";
import { useDirectorStore, useActiveDirectorProject } from "@/stores/director-store";
import { useProjectStore } from "@/stores/project-store";
import { useMediaPanelStore } from "@/stores/media-panel-store";
import { useSClassStore } from "@/stores/sclass-store";
import { SClassScenes } from "./sclass-scenes";
import { Button } from "@/components/ui/button";
import { Download, Settings, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { useProjectPipeline } from "@/hooks/use-project-pipeline";
import { syncScriptToDirectorStore } from "@/lib/workflow/script-sync";

export function SClassView() {
  // Sync active project ID from project-store
  const { activeProjectId } = useProjectStore();
  const { setActiveProjectId, ensureProject } = useDirectorStore();
  const { setActiveProjectId: setSClassProjectId, ensureProject: ensureSClassProject } = useSClassStore();
  
  useEffect(() => {
    if (activeProjectId) {
      setActiveProjectId(activeProjectId);
      ensureProject(activeProjectId);
      // Sync sclass-store project as well
      setSClassProjectId(activeProjectId);
      ensureSClassProject(activeProjectId);
    }
  }, [activeProjectId, setActiveProjectId, ensureProject, setSClassProjectId, ensureSClassProject]);
  
  // Get current project data
  const projectData = useActiveDirectorProject();
  const splitScenes = projectData?.splitScenes || [];
  const storyboardStatus = projectData?.storyboardStatus || 'idle';
  
  const { setActiveTab, activeEpisodeIndex } = useMediaPanelStore();
  const pipeline = useProjectPipeline();

  const handleOneClickSync = () => {
    if (!activeProjectId) return;
    const result = syncScriptToDirectorStore(activeProjectId, activeEpisodeIndex);
    if (result.addedCount === 0) {
      toast.info("当前剧本暂无可同步的分镜，请先前往剧本面板解析");
      return;
    }
    toast.success(`已一键同步 ${result.addedCount} 个分镜到 S级工作台`);
  };

  // 判断是否有分镜数据可用
  const hasSplitScenes = splitScenes.length > 0;
  
  // Render empty state when no split scenes available
  const renderEmptyState = () => (
    <div className="flex flex-col items-center justify-center h-full gap-4 p-6 text-center">
      <Sparkles className="h-12 w-12 text-muted-foreground/30" />
      <div>
        <h3 className="font-medium text-sm mb-1">S级 · Seedance 2.0 多模态创作</h3>
        <p className="text-xs text-muted-foreground max-w-[300px]">
          {pipeline.scriptShotCount > 0
            ? `检测到当前剧本已有 ${pipeline.scriptShotCount} 个分镜，可一键导入并自动分组进行多镜头叙事视频生成。`
            : "请先在「剧本」面板导入并解析剧本，或在右侧「剧本结构」栏点击 + 添加分镜。"}
        </p>
      </div>
      <div className="flex gap-2">
        {pipeline.scriptShotCount > 0 && (
          <Button
            variant="default"
            size="sm"
            onClick={handleOneClickSync}
          >
            <Download className="h-3.5 w-3.5 mr-1.5" />
            一键导入剧本分镜 ({pipeline.scriptShotCount})
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          onClick={() => setActiveTab('script')}
        >
          前往剧本面板
        </Button>
      </div>
    </div>
  );

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="p-3 pb-2 bg-panel">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <h2 className="font-semibold text-sm">S级</h2>
            <span className="text-xs text-muted-foreground">Seedance 2.0</span>
          </div>
          <div className="flex items-center gap-2">
            {hasSplitScenes && (
              <span className="text-xs text-muted-foreground">
                {splitScenes.length} 个分镜
              </span>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => setActiveTab('settings')}
            >
              <Settings className="h-3 w-3 mr-1" />
              API
            </Button>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-3 pt-1 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
        {hasSplitScenes || storyboardStatus === 'editing' ? (
          <SClassScenes />
        ) : (
          renderEmptyState()
        )}
      </div>
    </div>
  );
}
