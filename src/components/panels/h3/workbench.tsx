// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * H3 工作台 — 工作台页
 * 镜头网格 + 工具栏（新建 / 导入 / 批量改写 / 批量生成 / 停止）。
 */

import { useEffect, useState } from "react";
import { Download, Loader2, Plus, Shell, Square, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useH3Store, useH3Shots, getModeAdjustedFields, type H3Mode, type H3SeriesAnchor, type H3Shot } from "@/stores/h3-store";
import { useH3Generation } from "./use-h3-generation";
import { ShotCard } from "./shot-card";
import { ShotEditDrawer } from "./shot-edit-drawer";
import { ImportDialog } from "./import-dialog";
import { extractH3SeriesAnchor } from "@/lib/h3/prompt-rewriter";

function genId(): string {
  return `h3_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function Workbench() {
  const shots = useH3Shots();
  const addShot = useH3Store((s) => s.addShot);
  const removeShot = useH3Store((s) => s.removeShot);
  const updateShot = useH3Store((s) => s.updateShot);
  const setEditingShotId = useH3Store((s) => s.setEditingShotId);
  const getProjectData = useH3Store((s) => s.getProjectData);
  const updateAnchor = useH3Store((s) => s.updateAnchor);
  const activeProjectId = useH3Store((s) => s.activeProjectId);

  const { generateShot, generateAll, stopAll, rewriteShotPrompt, resumeShotTask, cancelShotTask, resumeStuckTasks, isGeneratingAll } = useH3Generation();

  // 重启/切页后：自动重新检测上次遗留的"生成中"任务（完成→收尾入库，失败/丢失→标错），
  // 避免任务永远卡在生成中
  useEffect(() => {
    resumeStuckTasks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId]);

  const [importOpen, setImportOpen] = useState(false);
  const [rewritingAll, setRewritingAll] = useState(false);

  // 并行生成：只有「批量生成/全部改写」这类批量动作才锁工具栏；单镜头生成不再阻塞其他镜头
  const batchBusy = isGeneratingAll || rewritingAll;
  /** 任一镜头正在生成/改写 → 显示「停止」按钮 */
  const anyGenerating = shots.some((s) => s.videoStatus === 'generating' || s.promptStatus === 'generating');
  const config = activeProjectId ? getProjectData(activeProjectId).config : null;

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
  };

  /** 卡片上的模式快捷切换：只改这一个镜头（时长/分辨率随之校正到新模式范围） */
  const handleShotModeChange = (shot: H3Shot, mode: H3Mode) => {
    updateShot(shot.id, getModeAdjustedFields(shot, mode));
  };

  const rewriteAll = async () => {
    const pending = shots.filter((s) => s.sourcePrompt?.trim());
    if (pending.length === 0) {
      toast.info('没有可改写的镜头（需先填写原始提示词）');
      return;
    }
    setRewritingAll(true);
    try {
      // 链式连续性：配置开启时先提取一次全局锚（风格/角色/说话人），
      // 再串行改写并把上一镜结果喂给下一镜（rewriteShotPrompt 内部按叙事顺序取上一镜）
      const chainRewrite = config?.continuity?.chainRewrite !== false;
      let anchor: H3SeriesAnchor | null | undefined; // undefined = 未提取，用项目存储的锚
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
          console.log('[H3] Series anchor extracted:', anchor);
        } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          console.warn('[H3] Series anchor extraction failed, fallback to stored/per-shot rewrite:', msg);
          toast.warning('全局连续性锚提取失败，已回退为逐镜改写（单镜仍会携带上一镜尾帧状态）');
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
    <div className="flex flex-col items-center justify-center h-[60vh] gap-4 text-center">
      <Shell className="h-12 w-12 text-muted-foreground/30" />
      <div>
        <h3 className="font-medium text-sm mb-1">MiniMax 海螺 H3 云端视频生成</h3>
        <p className="text-xs text-muted-foreground max-w-[320px]">
          新建镜头并选择生成模式（首尾帧 / 全能参考 9图+3音频），或从导演台导入分镜；
          支持 AI 按 MiniMax 官方 H3 提示词规范二次生成分镜提示词。
        </p>
      </div>
      <div className="flex gap-2">
        <Button size="sm" className="h-7 text-xs" onClick={createShot}>
          <Plus className="h-3 w-3 mr-1" />新建镜头
        </Button>
        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setImportOpen(true)}>
          <Download className="h-3 w-3 mr-1" />从导演台导入
        </Button>
      </div>
    </div>
  );

  return (
    <div className="p-3">
      {/* 工具栏 */}
      <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={batchBusy} onClick={createShot}>
            <Plus className="h-3 w-3 mr-1" />新建镜头
          </Button>
          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={batchBusy} onClick={() => setImportOpen(true)}>
            <Download className="h-3 w-3 mr-1" />从导演台导入
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            disabled={batchBusy || shots.length === 0}
            onClick={rewriteAll}
          >
            {rewritingAll ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Wand2 className="h-3 w-3 mr-1" />}
            全部改写提示词
          </Button>
          {anyGenerating || batchBusy ? (
            <Button size="sm" variant="destructive" className="h-7 text-xs" onClick={stopAll}>
              <Square className="h-3 w-3 mr-1" />停止生成
            </Button>
          ) : (
            <Button size="sm" className="h-7 text-xs" disabled={shots.length === 0} onClick={() => generateAll(shots)}>
              全部生成
            </Button>
          )}
        </div>
      </div>

      {/* 镜头网格 */}
      {shots.length === 0 ? (
        renderEmptyState()
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3">
          {shots.map((shot) => (
            <ShotCard
              key={shot.id}
              shot={shot}
              busy={shot.videoStatus === 'generating' || shot.promptStatus === 'generating' || rewritingAll}
              onGenerate={(s) => generateShot(s)}
              onRewrite={(s) => rewriteShotPrompt(s)}
              onResume={(s) => { void resumeShotTask(s); }}
              onCancelTask={(s) => cancelShotTask(s)}
              onEdit={(s) => setEditingShotId(s.id)}
              onModeChange={handleShotModeChange}
              onRemove={(s) => {
                if (window.confirm(`确定删除镜头「${s.name}」？`)) removeShot(s.id);
              }}
            />
          ))}
        </div>
      )}

      {/* 编辑抽屉 + 导入对话框 */}
      <ShotEditDrawer />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
    </div>
  );
}
