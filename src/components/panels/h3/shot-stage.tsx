// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * H3 工作台 — 中央大屏舞台（ShotStage）
 *
 * 将「预览视频 / 查看对比首尾帧 / 一键补齐素材 / AI改写 / 生成视频 / 切换上下镜」
 * 汇聚在同一块居中舞台中，彻底终结“反复开关抽屉与弹窗”的割裂操作。
 */

import { useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Film,
  ImagePlus,
  Images,
  Link2,
  Loader2,
  Music,
  Play,
  RefreshCw,
  Shell,
  Sparkles,
  Trash2,
  Video,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import type { H3Mode, H3Shot } from "@/stores/h3-store";
import { getH3ShotReadiness, type H3InspectorTab } from "@/lib/h3/shot-readiness";
import type { H3PickerTarget } from "./use-h3-shot-actions";

export interface ShotStageProps {
  shot: H3Shot | null;
  shotIndex: number;
  totalShots: number;
  prevShot: H3Shot | null;
  busy: boolean;
  onPrev: () => void;
  onNext: () => void;
  onRename: (name: string) => void;
  onModeChange: (mode: H3Mode) => void;
  onGenerateVideo: (shot: H3Shot) => void;
  onRewrite: (shot: H3Shot) => void;
  onGenerateFrame: (shot: H3Shot, target: 'first' | 'last') => void;
  onOpenLibraryPicker: (target: H3PickerTarget) => void;
  onAutoFillRefs: () => void;
  onResumeTask?: (shot: H3Shot) => void;
  onCancelTask?: (shot: H3Shot) => void;
  onRemove: (shot: H3Shot) => void;
  onFocusInspectorTab: (tab: H3InspectorTab) => void;
}

export function ShotStage({
  shot,
  shotIndex,
  totalShots,
  prevShot,
  busy,
  onPrev,
  onNext,
  onRename,
  onModeChange,
  onGenerateVideo,
  onRewrite,
  onGenerateFrame,
  onOpenLibraryPicker,
  onAutoFillRefs,
  onResumeTask,
  onCancelTask,
  onRemove,
  onFocusInspectorTab,
}: ShotStageProps) {
  const [stageMode, setStageMode] = useState<'video' | 'inputs'>('video');

  // 切换镜头或新视频出片时自动优先展示视频
  useEffect(() => {
    if (shot?.videoStatus === 'completed' && shot.videoUrl) {
      setStageMode('video');
    } else {
      setStageMode('inputs');
    }
  }, [shot?.id, shot?.videoStatus, shot?.videoUrl]);

  if (!shot) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center bg-background/50">
        <Shell className="h-12 w-12 text-muted-foreground/20 mb-3" />
        <h3 className="text-sm font-medium text-foreground/80">选择一个镜头开始精修</h3>
        <p className="text-xs text-muted-foreground mt-1 max-w-xs">
          在左侧点击任意镜头，或点击上方「导入分镜 / 新建镜头」开启 H3 创作。
        </p>
      </div>
    );
  }

  const readiness = getH3ShotReadiness(shot);
  const hasVideo = shot.videoStatus === 'completed' && Boolean(shot.videoUrl);
  const showingVideo = hasVideo && stageMode === 'video';
  const frameGenBusy = shot.firstFrameGenStatus === 'generating' || shot.lastFrameGenStatus === 'generating';

  const handleGenerateClick = () => {
    if (!readiness.canGenerate) {
      toast.error(`「${shot.name}」尚不能生成：${readiness.missingReasons.join('、')}`);
      onFocusInspectorTab(readiness.primaryTabHint);
      return;
    }
    onGenerateVideo(shot);
  };

  return (
    <div className="h-full flex flex-col bg-background min-w-0 overflow-hidden">
      {/* Top Bar: Shot Identity + Mode Switch + Delete */}
      <div className="h-11 px-4 border-b border-border bg-panel/50 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="text-[11px] font-mono text-muted-foreground bg-muted px-1.5 py-0.5 rounded shrink-0">
            #{String(shotIndex + 1).padStart(2, '0')} / {String(totalShots).padStart(2, '0')}
          </span>
          <input
            value={shot.name}
            onChange={(e) => onRename(e.target.value)}
            className="text-sm font-semibold bg-transparent border border-transparent hover:border-border focus:border-primary focus:bg-background rounded px-1.5 py-0.5 outline-none min-w-0 flex-1 max-w-[240px] truncate transition-colors"
            placeholder="输入镜头名称..."
          />
          {prevShot && (
            <span
              className="hidden xl:inline-flex items-center gap-1 text-[11px] text-muted-foreground bg-muted/50 px-2 py-0.5 rounded-full truncate max-w-[160px]"
              title={`紧接上一镜：${prevShot.name}`}
            >
              <Link2 className="h-3 w-3 shrink-0" />
              承接 {prevShot.name}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Segmented Mode Switch */}
          <div className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5">
            {([
              { id: 'frames' as H3Mode, label: '首尾帧', activeClass: 'bg-blue-500/20 text-blue-600 dark:text-blue-400' },
              { id: 'omni' as H3Mode, label: '全能参考', activeClass: 'bg-purple-500/20 text-purple-600 dark:text-purple-400' },
            ]).map((item) => (
              <button
                key={item.id}
                disabled={busy}
                onClick={() => { if (shot.mode !== item.id) onModeChange(item.id); }}
                className={cn(
                  "px-2.5 py-0.5 rounded text-[11px] font-medium transition-colors",
                  shot.mode === item.id
                    ? item.activeClass
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {item.label}
              </button>
            ))}
          </div>

          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7 text-muted-foreground hover:text-destructive"
            disabled={busy}
            title="删除当前镜头"
            onClick={() => onRemove(shot)}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Main Cinema Stage */}
      <div className="flex-1 min-h-0 relative bg-zinc-950/90 flex flex-col items-center justify-center p-4 overflow-hidden">
        {/* Top-Right View Toggle (Video vs Inputs) */}
        {hasVideo && (
          <div className="absolute top-3 right-3 z-20 inline-flex items-center rounded-full bg-black/70 border border-white/10 p-0.5 backdrop-blur-md">
            <button
              onClick={() => setStageMode('video')}
              className={cn(
                "px-3 py-1 rounded-full text-[11px] font-medium transition-colors flex items-center gap-1",
                stageMode === 'video' ? "bg-white text-black" : "text-zinc-300 hover:text-white"
              )}
            >
              <Play className="h-3 w-3" />成片视频
            </button>
            <button
              onClick={() => setStageMode('inputs')}
              className={cn(
                "px-3 py-1 rounded-full text-[11px] font-medium transition-colors flex items-center gap-1",
                stageMode === 'inputs' ? "bg-white text-black" : "text-zinc-300 hover:text-white"
              )}
            >
              <Images className="h-3 w-3" />输入素材
            </button>
          </div>
        )}

        {/* Stage Content */}
        {showingVideo && shot.videoUrl ? (
          <div className="w-full h-full flex items-center justify-center">
            <video
              key={shot.videoUrl}
              src={shot.videoUrl}
              controls
              playsInline
              className="max-w-full max-h-full rounded-lg shadow-2xl border border-white/10 bg-black"
            />
          </div>
        ) : shot.mode === 'frames' ? (
          /* 首尾帧大屏对比舞台 */
          <div className="w-full max-w-3xl flex flex-col gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] items-center gap-3">
              {(['first', 'last'] as const).map((target, idx) => {
                const url = target === 'first' ? (shot.firstFrameUrl || shot.firstFrameHttpUrl) : (shot.lastFrameUrl || shot.lastFrameHttpUrl);
                const label = target === 'first' ? '首帧 · Start Frame' : '尾帧 · End Frame';
                const genStatus = target === 'first' ? shot.firstFrameGenStatus : shot.lastFrameGenStatus;

                return (
                  <div key={target} className="contents">
                    {idx === 1 && (
                      <div className="hidden sm:flex flex-col items-center gap-1 text-zinc-500">
                        <ArrowRight className="h-5 w-5" />
                        <span className="text-[10px] font-mono">{shot.duration}s</span>
                      </div>
                    )}
                    <div className="rounded-xl border border-white/10 bg-zinc-900/90 overflow-hidden shadow-xl flex flex-col">
                      <div className="px-3 py-1.5 border-b border-white/5 flex items-center justify-between text-[11px]">
                        <span className="text-zinc-300 font-medium">{label}</span>
                        {url ? (
                          <span className="text-emerald-400 text-[10px]">● 已就绪</span>
                        ) : (
                          <span className="text-amber-400 text-[10px]">○ 待补充</span>
                        )}
                      </div>
                      <div className="relative aspect-video bg-black/50 flex items-center justify-center group">
                        {url ? (
                          <>
                            <img src={url} alt={label} className="w-full h-full object-contain" />
                            <div className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                              <Button size="sm" variant="secondary" className="h-7 text-xs" onClick={() => onOpenLibraryPicker(target)}>
                                换图
                              </Button>
                              <Button size="sm" variant="secondary" className="h-7 text-xs" disabled={frameGenBusy} onClick={() => onGenerateFrame(shot, target)}>
                                AI 重生
                              </Button>
                            </div>
                          </>
                        ) : (
                          <div className="flex flex-col items-center justify-center gap-2.5 p-4 text-center">
                            <ImagePlus className="h-7 w-7 text-zinc-600" />
                            <div className="flex items-center gap-1.5">
                              <Button
                                size="sm"
                                variant="secondary"
                                className="h-7 text-[11px] gap-1"
                                disabled={frameGenBusy}
                                onClick={() => onGenerateFrame(shot, target)}
                              >
                                {genStatus === 'generating' ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Sparkles className="h-3 w-3 text-primary" />
                                )}
                                AI 生成
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-[11px] border-zinc-700 bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700"
                                onClick={() => onOpenLibraryPicker(target)}
                              >
                                素材库
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 提示词速览胶囊 */}
            <button
              onClick={() => onFocusInspectorTab('prompt')}
              className="mx-auto max-w-2xl w-full rounded-lg border border-white/10 bg-zinc-900/70 hover:bg-zinc-900 px-3.5 py-2 text-left transition-colors"
            >
              <div className="flex items-center justify-between text-[10px] text-zinc-400 mb-0.5">
                <span>{shot.h3Prompt?.trim() ? 'H3 英文提示词（点击精修）' : '原始分镜提示词（尚未 AI 改写）'}</span>
                <span className="text-zinc-500">{shot.resolution}</span>
              </div>
              <p className="text-xs text-zinc-200 line-clamp-2">
                {shot.h3Prompt?.trim() || shot.sourcePrompt?.trim() || '暂无提示词，点击右侧「提示词」标签填写或 AI 改写'}
              </p>
            </button>
          </div>
        ) : (
          /* 全能参考素材墙舞台 */
          <div className="w-full max-w-3xl flex flex-col gap-3">
            {shot.refImages.length > 0 ? (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5">
                {shot.refImages.map((img, i) => (
                  <div
                    key={img.id}
                    onClick={() => onFocusInspectorTab('assets')}
                    className="relative aspect-square rounded-lg overflow-hidden border border-white/10 bg-zinc-900 cursor-pointer group"
                  >
                    <img src={img.dataUrl} alt={img.fileName || ''} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent p-1.5">
                      <span className="text-[10px] font-medium text-white block truncate">
                        图{i + 1} {img.role === 'character' ? '· 角色' : img.role === 'scene' ? '· 场景' : img.role === 'prev-frame' ? '· 上镜尾帧' : ''}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-zinc-700 bg-zinc-900/60 py-10 px-6 text-center space-y-3">
                <Video className="h-9 w-9 text-zinc-600 mx-auto" />
                <div>
                  <h4 className="text-sm font-medium text-zinc-200">全能参考模式 · 等待参考图</h4>
                  <p className="text-xs text-zinc-400 mt-1">
                    可自动按分镜关联抓取角色、场景与上一镜尾帧，或从素材库挑选（最多 9 图 + 3 音/视频）。
                  </p>
                </div>
                <div className="flex items-center justify-center gap-2">
                  <Button size="sm" variant="default" className="h-8 text-xs gap-1.5" onClick={onAutoFillRefs}>
                    <Link2 className="h-3.5 w-3.5" />按关联一键补齐
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs border-zinc-700 bg-zinc-800 text-zinc-200 hover:bg-zinc-700"
                    onClick={() => onOpenLibraryPicker('refImages')}
                  >
                    <Images className="h-3.5 w-3.5 mr-1" />从素材库选图
                  </Button>
                </div>
              </div>
            )}

            {/* 音视频参考芯片 */}
            {shot.refAudios.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 justify-center">
                {shot.refAudios.map((a, idx) => (
                  <Badge key={a.id} variant="secondary" className="text-[11px] gap-1 bg-zinc-800 text-zinc-200 border-zinc-700">
                    {a.kind === 'video' ? <Film className="h-3 w-3 text-primary" /> : <Music className="h-3 w-3 text-emerald-400" />}
                    {a.kind === 'video' ? `视频${idx + 1}` : `音频${idx + 1}`} · {a.fileName || '参考'}
                  </Badge>
                ))}
              </div>
            )}

            {/* 提示词速览 */}
            <button
              onClick={() => onFocusInspectorTab('prompt')}
              className="mx-auto max-w-2xl w-full rounded-lg border border-white/10 bg-zinc-900/70 hover:bg-zinc-900 px-3.5 py-2 text-left transition-colors"
            >
              <div className="flex items-center justify-between text-[10px] text-zinc-400 mb-0.5">
                <span>{shot.h3Prompt?.trim() ? 'H3 英文提示词（点击精修）' : '原始分镜提示词（尚未 AI 改写）'}</span>
                <span className="text-zinc-500">{shot.refImages.length} 图 · {shot.refAudios.length} 音视</span>
              </div>
              <p className="text-xs text-zinc-200 line-clamp-2">
                {shot.h3Prompt?.trim() || shot.sourcePrompt?.trim() || '暂无提示词，点击右侧「提示词」标签填写'}
              </p>
            </button>
          </div>
        )}

        {/* Generating Overlay */}
        {shot.videoStatus === 'generating' && (
          <div className="absolute inset-0 z-30 bg-black/70 backdrop-blur-sm flex items-center justify-center p-6">
            <div className="w-full max-w-sm rounded-xl border border-white/10 bg-zinc-900/95 p-5 space-y-3.5 text-center shadow-2xl">
              <Loader2 className="h-8 w-8 text-primary animate-spin mx-auto" />
              <div>
                <p className="text-sm font-medium text-white">海螺 H3 云端渲染中 · {shot.videoProgress}%</p>
                <p className="text-[11px] text-zinc-400 mt-0.5">每 3 秒自动同步进度，可切换到其他镜头并行操作</p>
              </div>
              <Progress value={shot.videoProgress} className="h-1.5" />
              {(onResumeTask || onCancelTask) && (
                <div className="flex items-center justify-center gap-2 pt-1">
                  {onResumeTask && (
                    <Button size="sm" variant="outline" className="h-7 text-xs border-zinc-700 bg-zinc-800 text-zinc-200" onClick={() => onResumeTask(shot)}>
                      <RefreshCw className="h-3 w-3 mr-1" />立即查询进度
                    </Button>
                  )}
                  {onCancelTask && (
                    <Button size="sm" variant="ghost" className="h-7 text-xs text-rose-400 hover:text-rose-300" onClick={() => onCancelTask(shot)}>
                      <X className="h-3 w-3 mr-1" />本地结束
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Error Toast Bar inside Stage */}
        {(shot.videoStatus === 'error' && shot.videoError) && (
          <div className="absolute bottom-3 left-4 right-4 z-20 rounded-lg border border-rose-500/40 bg-rose-950/90 px-3 py-2 flex items-center gap-2 text-xs text-rose-200 backdrop-blur-md">
            <AlertCircle className="h-4 w-4 text-rose-400 shrink-0" />
            <span className="truncate flex-1" title={shot.videoError}>{shot.videoError}</span>
          </div>
        )}
      </div>

      {/* Bottom Fixed Action Dock */}
      <div className="h-13 px-4 py-2 border-t border-border bg-panel flex items-center justify-between gap-3 shrink-0">
        {/* Prev / Next Navigation */}
        <div className="flex items-center gap-1 shrink-0">
          <Button
            size="sm"
            variant="outline"
            className="h-8 px-2.5 text-xs gap-1"
            disabled={shotIndex <= 0}
            onClick={onPrev}
            title="上一镜"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">上一镜</span>
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-8 px-2.5 text-xs gap-1"
            disabled={shotIndex >= totalShots - 1}
            onClick={onNext}
            title="下一镜"
          >
            <span className="hidden sm:inline">下一镜</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>

        {/* Readiness Status / Missing Prompt Shortcut */}
        <div className="flex items-center gap-2 min-w-0">
          {!readiness.canGenerate && readiness.missingReasons.length > 0 ? (
            <button
              onClick={() => onFocusInspectorTab(readiness.primaryTabHint)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-600 dark:text-amber-400 text-xs hover:bg-amber-500/25 transition-colors truncate"
              title="点击前往右侧补齐缺失项"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">待补：{readiness.missingReasons.join(' · ')}</span>
            </button>
          ) : (
            <button
              onClick={() => onFocusInspectorTab('review')}
              className="hidden md:inline-flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground transition-colors"
              title="点击调整时长/分辨率/Seed"
            >
              <span className="font-mono">{shot.duration}s</span>
              <span>·</span>
              <span>{shot.resolution}</span>
              {shot.seed != null && (
                <>
                  <span>·</span>
                  <span className="font-mono">Seed {shot.seed}</span>
                </>
              )}
            </button>
          )}
        </div>

        {/* Primary CTA Buttons */}
        <div className="flex items-center gap-2 shrink-0">
          <Button
            size="sm"
            variant="outline"
            className="h-8 px-3 text-xs gap-1.5"
            disabled={busy || shot.promptStatus === 'generating'}
            onClick={() => onRewrite(shot)}
            title="按 MiniMax H3 官方规范 AI 改写提示词"
          >
            {shot.promptStatus === 'generating' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className={cn("h-3.5 w-3.5", shot.h3Prompt?.trim() && "text-amber-500")} />
            )}
            AI 改写
          </Button>

          <Button
            size="sm"
            variant="default"
            className="h-8 px-4 text-xs font-medium gap-1.5 shadow-sm"
            disabled={busy || shot.videoStatus === 'generating'}
            onClick={handleGenerateClick}
          >
            {shot.videoStatus === 'generating' ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                生成中 {shot.videoProgress}%
              </>
            ) : hasVideo ? (
              <>
                <RefreshCw className="h-3.5 w-3.5" />
                重新生成
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" />
                生成视频
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
