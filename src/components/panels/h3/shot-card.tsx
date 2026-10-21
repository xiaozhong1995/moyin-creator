// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * H3 工作台 — 镜头卡
 */

import { useState } from "react";
import { Loader2, Pencil, Play, RefreshCw, Sparkles, Trash2, Video, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { H3Mode, H3Shot } from "@/stores/h3-store";
import { H3_LIMITS } from "@/stores/h3-store";

interface ShotCardProps {
  shot: H3Shot;
  busy: boolean;
  onGenerate: (shot: H3Shot) => void;
  onRewrite: (shot: H3Shot) => void;
  onEdit: (shot: H3Shot) => void;
  onRemove: (shot: H3Shot) => void;
  /** 重新检测生成中任务在云端的真实状态（重启/切页后恢复用） */
  onResume?: (shot: H3Shot) => void;
  /** 手动结束卡住的生成中任务（本地复位，可重新生成） */
  onCancelTask?: (shot: H3Shot) => void;
  /** 卡片上直接切换该镜头的生成模式（不影响其他镜头） */
  onModeChange: (shot: H3Shot, mode: H3Mode) => void;
}

/** 卡片上的模式快捷切换：仅作用于当前镜头 */
function ModeSwitch({ mode, disabled, onChange }: { mode: H3Mode; disabled: boolean; onChange: (mode: H3Mode) => void }) {
  const segment = (value: H3Mode, label: string) => (
    <button
      disabled={disabled}
      className={cn(
        "px-1.5 py-0.5 text-[10px] leading-4 transition-colors",
        mode === value
          ? value === 'frames'
            ? "bg-blue-500/20 text-blue-600 dark:text-blue-400 font-medium"
            : "bg-purple-500/20 text-purple-600 dark:text-purple-400 font-medium"
          : "text-muted-foreground/60 hover:text-muted-foreground"
      )}
      onClick={(e) => {
        e.stopPropagation();
        if (mode !== value) onChange(value);
      }}
    >
      {label}
    </button>
  );
  return (
    <div className="flex items-center overflow-hidden rounded border border-border/70 bg-background/80 backdrop-blur-sm">
      {segment('frames', '首尾帧')}
      <span className="w-px self-stretch bg-border/70" />
      {segment('omni', '全能参考')}
    </div>
  );
}

export function ShotCard({ shot, busy, onGenerate, onRewrite, onEdit, onRemove, onResume, onCancelTask, onModeChange }: ShotCardProps) {
  const thumbnail = shot.firstFrameUrl || shot.firstFrameHttpUrl || shot.refImages[0]?.dataUrl || null;
  const promptPreview = shot.h3Prompt?.trim() || shot.sourcePrompt || '';
  /** 视频预览弹窗：local-image:// 本地协议在 target=_blank 新窗口打不开，改用弹窗内 <video> 播放 */
  const [videoPreviewOpen, setVideoPreviewOpen] = useState(false);

  const validateBeforeGenerate = (): boolean => {
    if (shot.mode === 'frames') {
      if (!shot.firstFrameUrl && !shot.firstFrameHttpUrl) {
        toast.error(`「${shot.name}」首尾帧模式需要先提供首帧图片`);
        return false;
      }
      if (!shot.lastFrameUrl && !shot.lastFrameHttpUrl) {
        toast.error(`「${shot.name}」首尾帧模式需要先提供尾帧图片`);
        return false;
      }
    } else if (shot.refImages.length === 0) {
      toast.error(`「${shot.name}」全能参考模式至少需要 1 张参考图（接口 ref_image_0 必填），参考音频/视频可选`);
      return false;
    }
    if (!shot.h3Prompt?.trim() && !shot.sourcePrompt?.trim()) {
      toast.error(`「${shot.name}」缺少提示词`);
      return false;
    }
    return true;
  };

  return (
    <div className="rounded-lg border bg-card overflow-hidden flex flex-col">
      {/* 缩略图 + 模式：完成态点击直接预览视频，其余打开编辑抽屉 */}
      <div
        className="relative aspect-video bg-muted/40 group cursor-pointer"
        onClick={() => (shot.videoStatus === 'completed' && shot.videoUrl ? setVideoPreviewOpen(true) : onEdit(shot))}
      >
        {thumbnail ? (
          <img src={thumbnail} alt={shot.name} className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-muted-foreground/40">
            <Video className="h-8 w-8" />
          </div>
        )}
        <div className="absolute top-1.5 left-1.5 flex gap-1">
          <ModeSwitch mode={shot.mode} disabled={busy} onChange={(m) => onModeChange(shot, m)} />
          {shot.source === 'director' && (
            <Badge variant="outline" className="text-[10px] px-1.5 h-4 bg-background/80">来自导演台</Badge>
          )}
          {/* 全能参考缺素材时直接标出来：等到点生成才弹错，用户会以为功能没生效 */}
          {shot.mode === 'omni' && shot.refImages.length === 0 && (
            <Badge
              variant="outline"
              className="text-[10px] px-1.5 h-4 border-amber-500/60 bg-background/80 text-amber-600"
              title="全能参考模式至少需要 1 张参考图（ref_image_0 必填）；可在编辑抽屉里用「按分镜关联补齐」"
            >
              待补素材
            </Badge>
          )}
        </div>
        {shot.videoStatus === 'completed' && shot.videoUrl && (
          <button
            className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center"
            title="预览视频"
            onClick={(e) => { e.stopPropagation(); setVideoPreviewOpen(true); }}
          >
            <Play className="h-8 w-8 text-white" />
          </button>
        )}
      </div>

      {/* 内容 */}
      <div className="p-2.5 flex-1 flex flex-col gap-1.5 min-h-0">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium truncate" title={shot.name}>{shot.name}</span>
          <span className="text-[10px] text-muted-foreground shrink-0">
            {shot.duration}s · {shot.resolution}
            {shot.mode === 'omni' && ` · ${shot.refImages.length}图${shot.refAudios.length > 0 ? `·${shot.refAudios.length}音` : ''}`}
          </span>
        </div>

        <p className="text-[11px] text-muted-foreground line-clamp-3 min-h-[2.6em]" title={promptPreview}>
          {promptPreview || <span className="italic opacity-60">暂无提示词，点击编辑填写</span>}
        </p>

        {/* 状态 */}
        {shot.videoStatus === 'generating' && (
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              生成中 {shot.videoProgress}%（云端进度估算，每 3 秒刷新）
            </div>
            <Progress value={shot.videoProgress} className="h-1" />
          </div>
        )}
        {shot.videoStatus === 'error' && (
          <p className="text-[10px] text-destructive line-clamp-2" title={shot.videoError || ''}>
            {shot.videoError}
          </p>
        )}
        {shot.promptStatus === 'error' && (
          <p className="text-[10px] text-destructive line-clamp-2" title={shot.promptError || ''}>
            改写失败: {shot.promptError}
          </p>
        )}
        {shot.videoStatus === 'completed' && (
          <button
            className="text-[10px] text-green-600 dark:text-green-400 hover:underline truncate text-left flex items-center gap-1"
            title={shot.videoUrl || ''}
            onClick={(e) => { e.stopPropagation(); setVideoPreviewOpen(true); }}
          >
            <Play className="h-3 w-3 shrink-0" />✓ 已完成 · 点击查看视频
          </button>
        )}
      </div>

      {/* 操作 */}
      <div className="p-2 pt-0 flex items-center gap-1">
        <Button
          size="sm"
          variant="default"
          className="h-6 px-2 text-[11px] flex-1"
          disabled={busy}
          onClick={() => { if (validateBeforeGenerate()) onGenerate(shot); }}
        >
          {shot.videoStatus === 'generating' ? (
            <><Loader2 className="h-3 w-3 mr-1 animate-spin" />生成中</>
          ) : shot.videoStatus === 'completed' ? (
            <>重新生成</>
          ) : (
            <><Play className="h-3 w-3 mr-1" />生成视频</>
          )}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-6 px-2 text-[11px]"
          disabled={busy || shot.promptStatus === 'generating'}
          title="按 MiniMax H3 官方提示词规范二次生成"
          onClick={() => onRewrite(shot)}
        >
          {shot.promptStatus === 'generating' ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Sparkles className={cn("h-3 w-3", shot.h3Prompt?.trim() && "text-amber-500")} />
          )}
          改写
        </Button>
        <Button size="sm" variant="ghost" className="h-6 w-6 p-0" title="编辑" onClick={() => onEdit(shot)}>
          <Pencil className="h-3 w-3" />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-6 w-6 p-0 text-destructive hover:text-destructive"
          title="删除"
          disabled={busy}
          onClick={() => onRemove(shot)}
        >
          <Trash2 className="h-3 w-3" />
        </Button>
      </div>

      {/* 卡住的生成中任务：重新检测进度 / 手动结束（重启/切页后本地轮询已丢失时使用） */}
      {shot.videoStatus === 'generating' && (onResume || onCancelTask) && (
        <div className="px-2 pb-2 flex gap-1">
          {onResume && (
            <Button
              size="sm"
              variant="outline"
              className="h-6 flex-1 text-[10px] px-1"
              title="向云端查询该任务的真实进度（完成会自动收尾入库）"
              onClick={() => onResume(shot)}
            >
              <RefreshCw className="h-3 w-3 mr-1" />检测进度
            </Button>
          )}
          {onCancelTask && (
            <Button
              size="sm"
              variant="outline"
              className="h-6 flex-1 text-[10px] px-1 text-destructive hover:text-destructive"
              title="本地结束该任务（云端任务不受影响），可重新生成"
              onClick={() => onCancelTask(shot)}
            >
              <X className="h-3 w-3 mr-1" />结束任务
            </Button>
          )}
        </div>
      )}

      {/* 限额提示脚注（全能参考） */}
      {shot.mode === 'omni' && (shot.refImages.length > H3_LIMITS.maxRefImages || shot.refAudios.length > H3_LIMITS.maxRefAudios) && (
        <p className="px-2 pb-2 text-[10px] text-destructive">
          超出限额：最多 {H3_LIMITS.maxRefImages} 图 / {H3_LIMITS.maxRefAudios} 音频
        </p>
      )}

      {/* 视频预览弹窗（local-image:// 本地协议直接播，替代打不开的 target=_blank 链接） */}
      <Dialog open={videoPreviewOpen} onOpenChange={setVideoPreviewOpen}>
        <DialogContent className="sm:max-w-[720px]">
          <DialogHeader>
            <DialogTitle className="text-sm">{shot.name} · 生成视频</DialogTitle>
            <DialogDescription className="text-[11px]">
              H3 生成结果（已保存到素材库「AI视频」文件夹）
            </DialogDescription>
          </DialogHeader>
          {shot.videoUrl && (
            <video src={shot.videoUrl} controls autoPlay className="w-full max-h-[60vh] rounded-md bg-black" />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
