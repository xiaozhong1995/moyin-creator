// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * H3 工作台 — MiniMax 海螺 H3 云端视频生成板块
 *
 * 与顶部统一 ProductionEngineBar 无缝衔接，直接渲染三区精修工作台与网格总览，
 * 服务配置收拢至工作台顶栏状态灯弹窗，消除多余的双层顶栏与页面割裂。
 */

import { useEffect } from "react";
import { useProjectStore } from "@/stores/project-store";
import { useH3Store } from "@/stores/h3-store";
import { Workbench } from "./workbench";

export function H3StudioView() {
  const { activeProjectId } = useProjectStore();
  const setActiveProjectId = useH3Store((s) => s.setActiveProjectId);
  const ensureProject = useH3Store((s) => s.ensureProject);

  // Sync active project ID from project-store
  useEffect(() => {
    if (activeProjectId) {
      setActiveProjectId(activeProjectId);
      ensureProject(activeProjectId);
    }
  }, [activeProjectId, setActiveProjectId, ensureProject]);

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <Workbench />
    </div>
  );
}
