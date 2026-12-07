// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * H3 工作台 — 网格总览镜头卡（焕新版）
 *
 * 视觉干净利落：16:9 画面主导 + 首尾帧右下角尾帧画中画 + 清晰状态徽章 + 精简操作栏
 */

import { useState } from "react";
import { Loader2, Play, RefreshCw, SlidersHorizontal, Sparkles, Trash2, Video, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { H3Mode, H3Shot } from "@/stores/h3-store";
import { getH3ShotReadiness } from "@/lib/h3/shot-readiness";

interface ShotCardProps {
  shot: H3Shot;
  index?: number;
  selected?: boolean;
  busy: boolean;
  onGenerate: (shot: H3Shot) => void;
  onRewrite: (shot: H3Shot) => void;
  onEdit: (shot: H3Shot) => void;
  onRemove: (shot: H3Shot) => void;
  onResume?: (shot: H3Shot) => void;
  onCancelTask?: (shot: H3Shot) => void;
  onModeChange: (shot: H3Shot, mode: H3Mode) => void;
}

export function ShotCard({
  shot,
  index,
  selected,
  busy,
  onGenerate,
  onRewrite,
  onEdit,
  onRemove,
  onResume,
  onCancelTask,
  onModeChange,
}: ShotCardProps) {
  const thumbnail = shot.firstFrameUrl || shot.firstFrameHttpUrl || shot.refImages[0]?.dataUrl || null;
  const tailThumbnail = shot.mode === 'frames' ? (shot.lastFrameUrl || shot.lastFrameHttpUrl || null) : null;
  const promptPreview = shot.h3Prompt?.trim() || shot.sourcePrompt || '';
  const readiness = getH3ShotReadiness(shot);
  const [videoPreviewOpen, setVideoPreviewOpen] = useState(false);

  const badgeTone =
    readiness.state === 'completed'
      ? 'bg-emerald-500/90 text-white'
      : readiness.state === 'generating'
        ? 'bg-primary text-primary-foreground'
        : readiness.state === 'error'
          ? 'bg-rose-500/90 text-white'
          : readiness.state === 'ready'
            ? 'bg-sky-500/85 text-white'
            : 'bg-amber-500/90 text-black';

  const handleGenerateClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!readiness.canGenerate) {
      toast.error(`「${shot.name}」${readiness.missingReasons.join('、')}`);
      onEdit(shot);
      return;
    }
    onGenerate(shot);
  };

  return (
    <div
      onClick={() => onEdit(shot)}
      className={cn(
        "rounded-xl border bg-card overflow-hidden flex flex-col cursor-pointer transition-all hover:border-primary/40 hover:shadow-md",
        selected && "border-primary ring-1 ring-primary/30"
      )}
    >
      {/* 16:9 画面区 */}
      <div className="relative aspect-video bg-zinc-950/90 group overflow-hidden">
        {thumbnail ? (
          <img src={thumbnail} alt={shot.name} className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300" />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-zinc-600 gap-1">
            <Video className="h-7 w-7" />
            <span className="text-[10px]">暂无画面</span>
          </div>
        )}

        {/* 左上角：序号 + 模式切换 */}
        <div className="absolute top-2 left-2 flex items-center gap-1.5">
          {index != null && (
            <span className="px-1.5 py-0.5 rounded bg-black/70 text-white text-[10px] font-mono backdrop-blur-sm">
              #{String(index + 1).padStart(2, '0')}
            </span>
          )}
          <button
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              onModeChange(shot, shot.mode === 'frames' ? 'omni' : 'frames');
            }}
            title="点击切换首尾帧 / 全能参考模式"
            className={cn(
              "px-2 py-0.5 rounded text-[10px] font-medium backdrop-blur-sm border transition-colors",
              shot.mode === 'frames'
                ? "bg-blue-500/80 border-blue-400/40 text-white hover:bg-blue-500"
                : "bg-purple-500/80 border-purple-400/40 text-white hover:bg-purple-500"
            )}
          >
            {shot.mode === 'frames' ? '首尾帧' : `全能 · ${shot.refImages.length}图`}
          </button>
        </div>

        {/* 右上角：就绪/出片状态 */}
        <span className={cn("absolute top-2 right-2 px-2 py-0.5 rounded-full text-[10px] font-medium shadow-sm", badgeTone)}>
          {readiness.badgeLabel}
        </span>

        {/* 首尾帧模式：右下角尾帧画中画（PiP） */}
        {shot.mode === 'frames' && (
          <div
            className={cn(
              "absolute bottom-2 right-2 w-16 aspect-video rounded overflow-hidden border shadow-md bg-black/70 flex items-center justify-center",
              tailThumbnail ? "border-white/40" : "border-amber-400/70 border-dashed"
            )}
            title={tailThumbnail ? "尾帧已就绪" : "缺少尾帧"}
          >
            {tailThumbnail ? (
              <img src={tailThumbnail} alt="尾帧" className="w-full h-full object-cover" />
            ) : (
              <span className="text-[9px] text-amber-300">缺尾帧</span>
            )}
          </div>
        )}

        {/* 完成态：悬浮播放按钮 */}
        {shot.videoStatus === 'completed' && shot.videoUrl && (
          <button
            className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center"
            title="直接播放视频"
            onClick={(e) => {
              e.stopPropagation();
              setVideoPreviewOpen(true);
            }}
          >
            <div className="h-11 w-11 rounded-full bg-white/90 text-black flex items-center justify-center shadow-lg">
              <Play className="h-5 w-5 ml-0.5" />
            </div>
          </button>
        )}
      </div>

      {/* 卡片正文 */}
      <div className="p-3 flex-1 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold truncate text-foreground" title={shot.name}>
            {shot.name}
          </span>
          <span className="text-[10px] font-mono text-muted-foreground shrink-0">
            {shot.duration}s · {shot.resolution}
          </span>
        </div>

        <p className="text-[11px] text-muted-foreground line-clamp-2 min-h-[2.4em]" title={promptPreview}>
          {promptPreview || <span className="italic opacity-60">点击进入精修台填写提示词</span>}
        </p>

        {shot.videoStatus === 'generating' && (
          <div className="space-y-1">
            <Progress value={shot.videoProgress} className="h-1.5" />
            {(onResume || onCancelTask) && (
              <div className="flex gap-1.5 pt-0.5">
                {onResume && (
                  <Button size="sm" variant="outline" className="h-6 flex-1 text-[10px]" onClick={(e) => { e.stopPropagation(); onResume(shot); }}>
                    <RefreshCw className="h-3 w-3 mr-1" />查进度
                  </Button>
                )}
                {onCancelTask && (
                  <Button size="sm" variant="ghost" className="h-6 flex-1 text-[10px] text-destructive" onClick={(e) => { e.stopPropagation(); onCancelTask(shot); }}>
                    <X className="h-3 w-3 mr-1" />结束
                  </Button>
                )}
              </div>
            )}
          </div>
        )}

        {shot.videoStatus === 'error' && shot.videoError && (
          <p className="text-[10px] text-destructive line-clamp-1" title={shot.videoError}>
            {shot.videoError}
          </p>
        )}
      </div>

      {/* 卡片底部操作条 */}
      <div className="px-3 pb-3 pt-0 flex items-center gap-1.5">
        <Button
          size="sm"
          variant={shot.videoStatus === 'completed' ? 'secondary' : 'default'}
          className="h-7 px-2.5 text-[11px] flex-1 gap-1"
          disabled={busy || shot.videoStatus === 'generating'}
          onClick={handleGenerateClick}
        >
          {shot.videoStatus === 'generating' ? (
            <><Loader2 className="h-3 w-3 animate-spin" />生成中</>
          ) : shot.videoStatus === 'completed' ? (
            <><RefreshCw className="h-3 w-3" />重生成</>
          ) : (
            <><Play className="h-3 w-3" />生成视频</>
          )}
        </Button>

        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2 text-[11px] gap-1"
          disabled={busy || shot.promptStatus === 'generating'}
          title="AI 改写 H3 规范提示词"
          onClick={(e) => {
            e.stopPropagation();
            onRewrite(shot);
          }}
        >
          {shot.promptStatus === 'generating' ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Sparkles className={cn("h-3 w-3", shot.h3Prompt?.trim() && "text-amber-500")} />
          )}
          改写
        </Button>

        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 text-muted-foreground hover:text-foreground"
          title="在精修台打开"
          onClick={(e) => {
            e.stopPropagation();
            onEdit(shot);
          }}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
        </Button>

        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 text-muted-foreground hover:text-destructive"
          title="删除"
          disabled={busy}
          onClick={(e) => {
            e.stopPropagation();
            onRemove(shot);
          }}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* 网格态快捷视频预览弹窗 */}
      <Dialog open={videoPreviewOpen} onOpenChange={setVideoPreviewOpen}>
        <DialogContent className="max-w-3xl" onClick={(e) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle className="text-sm">{shot.name}</DialogTitle>
            <DialogDescription className="text-xs">
              {shot.mode === 'frames' ? '首尾帧' : '全能参考'} · {shot.duration}s · {shot.resolution}
            </DialogDescription>
          </DialogHeader>
          {shot.videoUrl && (
            <video
              key={shot.videoUrl}
              src={shot.videoUrl}
              controls
              autoPlay
              playsInline
              className="w-full max-h-[70vh] rounded-md bg-black"
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
