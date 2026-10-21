// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * H3 工作台 — MiniMax 海螺 H3 云端视频生成板块
 *
 * 双页结构（与现有板块隔离）：
 * - 工作台：镜头管理（新建 / 导入导演台分镜）、提示词二次生成、视频生成
 * - 生成配置：H3 云端服务绑定、默认参数、图床/改写模型状态
 */

import { useEffect } from "react";
import { ShellIcon } from "lucide-react";
import { useProjectStore } from "@/stores/project-store";
import { useH3Store, useH3Shots } from "@/stores/h3-store";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Workbench } from "./workbench";
import { H3ConfigPage } from "./config-page";

export function H3StudioView() {
  const { activeProjectId } = useProjectStore();
  const {
    setActiveProjectId,
    ensureProject,
    activePage,
    setActivePage,
  } = useH3Store();
  const shots = useH3Shots();

  // Sync active project ID from project-store
  useEffect(() => {
    if (activeProjectId) {
      setActiveProjectId(activeProjectId);
      ensureProject(activeProjectId);
    }
  }, [activeProjectId, setActiveProjectId, ensureProject]);

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="p-3 pb-2 bg-panel border-b">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <ShellIcon className="h-4 w-4 text-primary" />
            <h2 className="font-semibold text-sm">H3 工作台</h2>
            <span className="text-xs text-muted-foreground">MiniMax 海螺 H3 · 云端生成</span>
            <span className="text-xs text-muted-foreground/70">
              {shots.length > 0 ? `· ${shots.length} 个镜头` : ""}
            </span>
          </div>
          <Tabs value={activePage} onValueChange={(v) => setActivePage(v as 'workbench' | 'config')}>
            <TabsList className="h-7">
              <TabsTrigger value="workbench" className="text-xs px-3 h-6">工作台</TabsTrigger>
              <TabsTrigger value="config" className="text-xs px-3 h-6">生成配置</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {activePage === "workbench" ? <Workbench /> : <H3ConfigPage />}
      </div>
    </div>
  );
}
