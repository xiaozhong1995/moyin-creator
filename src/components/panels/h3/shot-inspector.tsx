// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * H3 工作台 — 3-Tab 右侧精简检视器（ShotInspector）
 *
 * 将原本 15 屏长的单列抽屉收拢为 3 个清晰聚焦的工作标签：
 * 1. 素材与帧：首尾帧/AI生图/承接上一镜 OR 全能参考图/音视频/白模预演 + 角色场景关联
 * 2. 提示词：原始分镜词 + H3 英文规范词 + AI 改写 + 氛围/视觉重音/台词上下文
 * 3. 复盘与参数：出片问题一键勾选重写 & 立即重生成 + 版本历史回滚 + 时长/分辨率/Seed
 */

import { useEffect, useRef, useState } from "react";
import {
  Boxes,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  Film,
  History,
  ImagePlus,
  Images,
  Link2,
  Loader2,
  MapPin,
  Music,
  Play,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  User,
  Wand2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LocalImage } from "@/components/ui/local-image";
import { cn } from "@/lib/utils";
import type { Character } from "@/stores/character-library-store";
import type { Scene } from "@/stores/scene-store";
import {
  useH3Store,
  H3_FRAMES_RESOLUTIONS,
  H3_LIMITS,
  H3_OMNI_RESOLUTIONS,
  type H3RefAsset,
  type H3Shot,
} from "@/stores/h3-store";
import { H3_FEEDBACK_ISSUES } from "@/lib/h3/prompt-rewriter";
import { getH3ShotReadiness, type H3InspectorTab } from "@/lib/h3/shot-readiness";
import type { H3PickerTarget } from "./use-h3-shot-actions";
import { useH3ShotActions } from "./use-h3-shot-actions";

const ATMOSPHERE_PRESETS: Array<{ label: string; value: string }> = [
  { label: '繁忙杂乱', value: 'busy and cluttered: dense props and debris, dust in the light, answering work chants, bustling slow-moving background figures' },
  { label: '宁静悠远', value: 'quiet and serene: soft diffused light, gentle water sounds, distant birds, unhurried movement' },
  { label: '紧张压迫', value: 'tense and oppressive: urgent rhythm, low angles, heavy shadows, muffled and sharp sounds' },
  { label: '温馨日常', value: 'warm and domestic: cozy warm light, everyday household sounds, relaxed body language' },
  { label: '阴郁沉重', value: 'somber and heavy: grey desaturated tones, still air, low overcast light, muted sounds' },
];

const VISUAL_ACCENT_PRESETS: Array<{ label: string; value: string }> = [
  { label: '黑白冲击帧', value: 'at the instant of contact, a brief black-and-white comic silhouette for about 0.1 seconds with the striking limb and contact point readable and a few radial speed lines from the contact point, then instantly back to the original colors and exposure' },
  { label: '闪白', value: 'at the instant of contact, a short brightness flash for about 0.1 seconds that keeps the outlines and contact point readable, then instantly back to the original exposure and colors' },
  { label: '反相', value: 'at the instant of contact, a brief inversion (negative look) of light and dark for about 0.1 seconds, keeping the figures and contact point readable, then instantly back to the original colors' },
  { label: '闪黑', value: 'first show the contact clearly, then a very short black frame, then resume with the hit reaction and rebalanced footing' },
];

function getCharacterBaseImage(char: Character): string | null {
  return (
    char.thumbnailUrl ||
    char.views?.[0]?.imageBase64 ||
    char.views?.[0]?.imageUrl ||
    char.referenceImages?.[0] ||
    null
  );
}

function getCharacterEffectiveImage(char: Character, variationId?: string): string | null {
  if (variationId && variationId !== 'base') {
    const variation = char.variations?.find((v) => v.id === variationId);
    if (variation?.referenceImage) return variation.referenceImage;
  }
  return getCharacterBaseImage(char);
}

function getScenePreviewImage(scene?: Scene | null): string | null {
  if (!scene) return null;
  return scene.referenceImage || scene.referenceImageBase64 || scene.contactSheetImage || null;
}

export interface ShotInspectorProps {
  shot: H3Shot | null;
  activeTab: H3InspectorTab;
  onTabChange: (tab: H3InspectorTab) => void;
  busy: boolean;
  onGenerateFrame: (shot: H3Shot, target: 'first' | 'last') => void;
  onRewrite: (shot: H3Shot, options?: { issues?: string[] }) => Promise<boolean | void> | void;
  onGenerateVideo: (shot: H3Shot) => void;
  onOpenLibraryPicker: (target: H3PickerTarget) => void;
  onOpenPrevis: () => void;
}

export function ShotInspector({
  shot,
  activeTab,
  onTabChange,
  busy,
  onGenerateFrame,
  onRewrite,
  onGenerateVideo,
  onOpenLibraryPicker,
  onOpenPrevis,
}: ShotInspectorProps) {
  const actions = useH3ShotActions(shot);
  const {
    prevShot,
    projectCharacters,
    baseScenes,
    viewpointOptions,
    props,
    framePromptPreview,
    patch,
    toggleCharacter,
    setCharacterVariation,
    setScene,
    setViewpoint,
    pickFrameFile,
    pickRefImages,
    pickRefAudios,
    handleAutoFillRefImages,
    usePrevTailAsFirstFrame,
    addPrevFrameAsRef,
    addPrevVideoAsRef,
  } = actions;

  const firstFrameInputRef = useRef<HTMLInputElement>(null);
  const lastFrameInputRef = useRef<HTMLInputElement>(null);
  const refImagesInputRef = useRef<HTMLInputElement>(null);
  const refAudiosInputRef = useRef<HTMLInputElement>(null);

  const [showAssoc, setShowAssoc] = useState(false);
  const [showFramePrompt, setShowFramePrompt] = useState(false);
  const [showContext, setShowContext] = useState(true);
  const [feedback, setFeedback] = useState<string[]>([]);
  const [previewAsset, setPreviewAsset] = useState<{ title: string; url: string } | null>(null);

  useEffect(() => {
    setFeedback([]);
  }, [shot?.id]);

  if (!shot) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-6 text-center text-muted-foreground bg-panel/40">
        <SlidersHorizontal className="h-8 w-8 mb-2 opacity-25" />
        <p className="text-xs">在左侧选择一个镜头，即可在此精修素材、提示词与出片参数</p>
      </div>
    );
  }

  const readiness = getH3ShotReadiness(shot);
  const frameGenBusy = shot.firstFrameGenStatus === 'generating' || shot.lastFrameGenStatus === 'generating';
  const resolutions = shot.mode === 'frames' ? H3_FRAMES_RESOLUTIONS : H3_OMNI_RESOLUTIONS;
  const durationRange = shot.mode === 'frames' ? H3_LIMITS.framesDuration : H3_LIMITS.omniDuration;
  const omni15Used = shot.mode === 'omni' && (shot.duration ?? 5) > 10;

  const assetsAlert =
    (shot.mode === 'frames' && (!readiness.hasFirstFrame || !readiness.hasLastFrame)) ||
    (shot.mode === 'omni' && (shot.refImages.length === 0 || readiness.overLimit));
  const promptAlert = !readiness.hasPrompt;
  const reviewBadge = shot.promptVersions?.length || 0;

  const tabs: Array<{ id: H3InspectorTab; label: string; icon: typeof Images; alert?: boolean; count?: number }> = [
    { id: 'assets', label: '素材与帧', icon: Images, alert: assetsAlert },
    { id: 'prompt', label: '提示词', icon: Wand2, alert: promptAlert },
    { id: 'review', label: '复盘与参数', icon: SlidersHorizontal, count: reviewBadge || undefined },
  ];

  const handleFeedbackRewriteAndGenerate = async () => {
    if (feedback.length === 0) return;
    const ok = await onRewrite(shot, { issues: feedback });
    if (ok === false) return;
    const h3State = useH3Store.getState();
    const fresh = h3State.activeProjectId
      ? h3State.getProjectData(h3State.activeProjectId).shots.find((s) => s.id === shot.id)
      : null;
    if (fresh && fresh.promptStatus !== 'error') {
      onGenerateVideo(fresh);
    }
  };

  return (
    <div className="h-full flex flex-col bg-panel/30 min-w-0">
      {/* Segmented 3-Tab Header */}
      <div className="p-2 border-b border-border bg-panel/80 shrink-0">
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted/60 p-1">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => onTabChange(tab.id)}
                className={cn(
                  "relative flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-xs font-medium transition-all",
                  active
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{tab.label}</span>
                {tab.alert && (
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0" title="此项有待补全内容" />
                )}
                {!tab.alert && tab.count ? (
                  <span className="text-[10px] font-mono text-muted-foreground">({tab.count})</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab Body */}
      <ScrollArea className="flex-1 min-h-0">
        <div className="p-3.5 space-y-4 pb-8">
          {/* ==================== TAB 1: 素材与帧 ==================== */}
          {activeTab === 'assets' && (
            <>
              {shot.mode === 'frames' ? (
                <div className="space-y-3.5">
                  {/* 首尾帧卡片 */}
                  <div className="grid grid-cols-2 gap-2.5">
                    {(['first', 'last'] as const).map((target) => {
                      const url = target === 'first' ? shot.firstFrameUrl : shot.lastFrameUrl;
                      const label = target === 'first' ? '首帧' : '尾帧';
                      const inputRef = target === 'first' ? firstFrameInputRef : lastFrameInputRef;
                      const genStatus = target === 'first' ? shot.firstFrameGenStatus : shot.lastFrameGenStatus;
                      const genError = target === 'first' ? shot.firstFrameGenError : shot.lastFrameGenError;
                      return (
                        <div key={target} className="rounded-lg border bg-card p-2 space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-medium">{label}</span>
                            {url ? (
                              <span className="text-[10px] text-emerald-500">已就绪</span>
                            ) : (
                              <span className="text-[10px] text-amber-500">必填</span>
                            )}
                          </div>
                          <div className="relative aspect-video rounded-md border bg-muted/30 overflow-hidden group">
                            {url ? (
                              <>
                                <img src={url} alt={label} className="w-full h-full object-cover" />
                                <button
                                  className="absolute top-1 right-1 p-1 rounded bg-background/85 hover:bg-background opacity-0 group-hover:opacity-100 transition-opacity"
                                  title="清除"
                                  onClick={() =>
                                    target === 'first'
                                      ? patch({ firstFrameUrl: null, firstFrameHttpUrl: null })
                                      : patch({ lastFrameUrl: null, lastFrameHttpUrl: null })
                                  }
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </>
                            ) : (
                              <div className="w-full h-full flex flex-col items-center justify-center text-muted-foreground/40 gap-1">
                                <ImagePlus className="h-5 w-5" />
                                <span className="text-[10px]">空槽位</span>
                              </div>
                            )}
                          </div>
                          <div className="grid grid-cols-2 gap-1">
                            <Button variant="outline" size="sm" className="h-6 px-1 text-[10px]" onClick={() => inputRef.current?.click()}>
                              上传
                            </Button>
                            <Button variant="outline" size="sm" className="h-6 px-1 text-[10px]" onClick={() => onOpenLibraryPicker(target)}>
                              素材库
                            </Button>
                          </div>
                          <Button
                            variant="secondary"
                            size="sm"
                            className="h-7 w-full text-[11px] gap-1"
                            disabled={frameGenBusy}
                            onClick={() => onGenerateFrame(shot, target)}
                          >
                            {genStatus === 'generating' ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Sparkles className="h-3 w-3 text-primary" />
                            )}
                            {genStatus === 'generating' ? '生成中…' : `AI 生成${label}`}
                          </Button>
                          {genStatus === 'error' && genError && (
                            <p className="text-[10px] text-destructive line-clamp-2" title={genError}>{genError}</p>
                          )}
                          <input
                            ref={inputRef}
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            className="hidden"
                            onChange={(e) => { pickFrameFile(e.target.files?.[0], target); e.target.value = ''; }}
                          />
                        </div>
                      );
                    })}
                  </div>

                  {/* 一键承接上一镜尾帧 */}
                  {prevShot && (prevShot.lastFrameUrl || prevShot.lastFrameHttpUrl || prevShot.videoUrl) && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 w-full text-xs gap-1.5 border-primary/30 bg-primary/5 hover:bg-primary/10"
                      onClick={() => void usePrevTailAsFirstFrame()}
                    >
                      <Link2 className="h-3.5 w-3.5 text-primary" />
                      用上一镜「{prevShot.name}」尾帧作本镜首帧
                    </Button>
                  )}

                  {/* 首尾帧画面描述 */}
                  <div className="space-y-2.5 rounded-lg border bg-card p-3">
                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">首帧画面描述（AI 生图用）</Label>
                      <Textarea
                        className="min-h-[58px] text-xs"
                        placeholder="留空则自动沿用原始分镜提示词"
                        value={shot.firstFrameDescription || ''}
                        onChange={(e) => patch({ firstFrameDescription: e.target.value })}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">尾帧画面描述（AI 生图用）</Label>
                      <Textarea
                        className="min-h-[58px] text-xs"
                        placeholder="描述镜头结束时的位置、姿态与画面变化"
                        value={shot.lastFrameDescription || ''}
                        onChange={(e) => patch({ lastFrameDescription: e.target.value })}
                      />
                    </div>
                  </div>

                  {/* 首尾帧 AI 生图参考图 */}
                  <div className="rounded-lg border bg-card p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium">AI 生图参考图</span>
                      <Button variant="outline" size="sm" className="h-6 px-2 text-[11px]" onClick={() => onOpenLibraryPicker('keyframeRefs')}>
                        <Images className="h-3 w-3 mr-1" />选图
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {(shot.keyframeReferenceImages || []).map((ref) => (
                        <div key={ref.id} className="relative h-12 w-12 rounded-md border overflow-hidden group" title={ref.fileName || ref.description || '参考图'}>
                          <img src={ref.dataUrl} alt="" className="h-full w-full object-cover" />
                          <button
                            type="button"
                            className="absolute right-0 top-0 rounded-bl bg-background/90 p-0.5 opacity-0 group-hover:opacity-100"
                            onClick={() => patch({ keyframeReferenceImages: (shot.keyframeReferenceImages || []).filter((item) => item.id !== ref.id) })}
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      ))}
                      {(shot.keyframeReferenceImages || []).length < H3_LIMITS.maxRefImages && (
                        <button
                          type="button"
                          className="h-12 w-12 rounded-md border border-dashed flex items-center justify-center text-muted-foreground hover:text-foreground hover:border-primary/50 transition-colors"
                          onClick={() => onOpenLibraryPicker('keyframeRefs')}
                        >
                          <ImagePlus className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 生图提示词预览（可折叠） */}
                  <div className="rounded-lg border bg-card">
                    <button
                      className="w-full flex items-center justify-between px-3 py-2 text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => setShowFramePrompt((v) => !v)}
                    >
                      <span>查看 AI 首尾帧实际生图提示词</span>
                      {showFramePrompt ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    </button>
                    {showFramePrompt && (
                      <div className="px-3 pb-3 space-y-2 border-t pt-2">
                        <div className="space-y-1">
                          <Label className="text-[10px] text-muted-foreground">首帧提示词</Label>
                          <pre className="whitespace-pre-wrap text-[10px] font-mono rounded bg-muted/40 p-2 max-h-32 overflow-y-auto">
                            {framePromptPreview.first || '请先填写首帧画面描述或原始提示词'}
                          </pre>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-[10px] text-muted-foreground">尾帧提示词</Label>
                          <pre className="whitespace-pre-wrap text-[10px] font-mono rounded bg-muted/40 p-2 max-h-32 overflow-y-auto">
                            {framePromptPreview.last || '请先填写尾帧画面描述或原始提示词'}
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                /* 全能参考模式 */
                <div className="space-y-3.5">
                  {/* 参考图区 */}
                  <div className="rounded-lg border bg-card p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium">
                        参考图 ({shot.refImages.length}/{H3_LIMITS.maxRefImages})
                      </span>
                      <div className="flex gap-1">
                        <Button variant="secondary" size="sm" className="h-6 px-2 text-[11px] gap-1" onClick={() => void handleAutoFillRefImages()}>
                          <Link2 className="h-3 w-3" />一键补齐
                        </Button>
                        <Button variant="outline" size="sm" className="h-6 px-2 text-[11px]" onClick={() => onOpenLibraryPicker('refImages')}>
                          素材库
                        </Button>
                        <Button variant="outline" size="sm" className="h-6 px-2 text-[11px]" onClick={() => refImagesInputRef.current?.click()}>
                          上传
                        </Button>
                      </div>
                    </div>

                    <div className="space-y-2">
                      {shot.refImages.map((asset, index) => (
                        <div key={asset.id} className="flex gap-2 rounded-md border bg-background/60 p-1.5">
                          <div className="relative w-14 h-14 rounded overflow-hidden bg-muted/30 shrink-0 group">
                            <img src={asset.dataUrl} alt={asset.fileName} className="w-full h-full object-cover" />
                            <button
                              className="absolute top-0.5 right-0.5 p-0.5 rounded bg-background/85 opacity-0 group-hover:opacity-100"
                              onClick={() => patch({ refImages: shot.refImages.filter((a) => a.id !== asset.id) })}
                            >
                              <X className="h-2.5 w-2.5" />
                            </button>
                            <span className="absolute bottom-0 left-0 right-0 text-center text-[9px] bg-black/60 text-white">
                              图{index + 1}
                            </span>
                          </div>
                          <div className="flex-1 min-w-0 space-y-1">
                            <div className="flex items-center gap-1.5">
                              <Select
                                value={asset.role || 'unset'}
                                onValueChange={(v) =>
                                  patch({
                                    refImages: shot.refImages.map((a) =>
                                      a.id === asset.id ? { ...a, role: v === 'unset' ? undefined : (v as H3RefAsset['role']) } : a
                                    ),
                                  })
                                }
                              >
                                <SelectTrigger className="h-6 w-[92px] text-[10px] px-1.5 shrink-0">
                                  <SelectValue placeholder="用途" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="unset" className="text-[11px]">自动识别</SelectItem>
                                  <SelectItem value="prev-frame" className="text-[11px]">上一镜尾帧</SelectItem>
                                  <SelectItem value="character" className="text-[11px]">角色参考</SelectItem>
                                  <SelectItem value="scene" className="text-[11px]">场景参考</SelectItem>
                                  <SelectItem value="frame" className="text-[11px]">帧参考</SelectItem>
                                  <SelectItem value="prop" className="text-[11px]">道具参考</SelectItem>
                                </SelectContent>
                              </Select>
                              <span className="text-[10px] text-muted-foreground truncate flex-1">{asset.fileName}</span>
                            </div>
                            <Input
                              className="h-6 text-[11px]"
                              placeholder="作用描述（留空则改写时自动识图）"
                              value={asset.description || ''}
                              onChange={(e) =>
                                patch({
                                  refImages: shot.refImages.map((a) =>
                                    a.id === asset.id ? { ...a, description: e.target.value } : a
                                  ),
                                })
                              }
                            />
                          </div>
                        </div>
                      ))}
                      {shot.refImages.length === 0 && (
                        <div className="rounded-md border border-dashed py-5 text-center space-y-2">
                          <p className="text-xs text-muted-foreground">暂无参考图（至少需要 1 张）</p>
                          <Button size="sm" variant="secondary" className="h-7 text-xs gap-1" onClick={() => void handleAutoFillRefImages()}>
                            <Link2 className="h-3 w-3" />按分镜关联一键补齐
                          </Button>
                        </div>
                      )}
                    </div>
                    <input
                      ref={refImagesInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      multiple
                      className="hidden"
                      onChange={(e) => { pickRefImages(e.target.files); e.target.value = ''; }}
                    />
                  </div>

                  {/* 白模预演（MONOFORM） */}
                  <div className="rounded-lg border border-primary/25 bg-primary/5 p-3 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <Boxes className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span className="text-xs font-medium">3D 白模预演</span>
                        {shot.refAudios.some((a) => a.kind === 'video' && a.description?.includes('白模预演')) && (
                          <span className="rounded-full bg-emerald-500/15 text-emerald-500 text-[10px] px-1.5">已回传</span>
                        )}
                      </div>
                      <p className="text-[10px] text-muted-foreground mt-0.5">
                        摆好走位与运镜导出 MP4，自动作为动作参考
                      </p>
                    </div>
                    <Button variant="outline" size="sm" className="h-7 px-2.5 text-xs shrink-0" onClick={onOpenPrevis}>
                      打开白模
                    </Button>
                  </div>

                  {/* 参考音频/视频 */}
                  <div className="rounded-lg border bg-card p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium">
                        音视频参考 ({shot.refAudios.length}/{H3_LIMITS.maxRefAudios})
                      </span>
                      <Button variant="outline" size="sm" className="h-6 px-2 text-[11px]" onClick={() => refAudiosInputRef.current?.click()}>
                        <Music className="h-3 w-3 mr-1" />添加
                      </Button>
                    </div>
                    <div className="space-y-1.5">
                      {shot.refAudios.map((asset, index) => (
                        <div key={asset.id} className="rounded-md border bg-background/60 p-2 space-y-1.5">
                          <div className="flex items-center gap-2">
                            {asset.kind === 'video' ? (
                              <Film className="h-3.5 w-3.5 text-primary shrink-0" />
                            ) : (
                              <Music className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            )}
                            <span className="text-[11px] truncate flex-1">
                              {`${asset.kind === 'video' ? '视频' : '音频'}${index + 1} · ${asset.fileName || ''}`}
                            </span>
                            <button
                              className="p-0.5 rounded hover:bg-muted"
                              onClick={() => patch({ refAudios: shot.refAudios.filter((a) => a.id !== asset.id) })}
                            >
                              <Trash2 className="h-3 w-3 text-destructive" />
                            </button>
                          </div>
                          <Input
                            className="h-6 text-[11px]"
                            placeholder={asset.kind === 'video' ? '视频用途（续拍/运镜参考）' : '音频用途（音色/配音参考）'}
                            value={asset.description || ''}
                            onChange={(e) =>
                              patch({
                                refAudios: shot.refAudios.map((a) =>
                                  a.id === asset.id ? { ...a, description: e.target.value } : a
                                ),
                              })
                            }
                          />
                        </div>
                      ))}
                      {shot.refAudios.length === 0 && (
                        <p className="text-[11px] text-muted-foreground/60 text-center py-2">
                          可选：MP3/WAV 音色或 MP4 动作参考
                        </p>
                      )}
                    </div>
                    <input
                      ref={refAudiosInputRef}
                      type="file"
                      accept="audio/mpeg,audio/mp3,audio/wav,audio/x-wav,audio/flac,audio/x-flac,video/mp4"
                      multiple
                      className="hidden"
                      onChange={(e) => { pickRefAudios(e.target.files); e.target.value = ''; }}
                    />
                  </div>

                  {/* 跨镜续拍参考 */}
                  {prevShot && (prevShot.lastFrameUrl || prevShot.lastFrameHttpUrl || prevShot.videoUrl) && (
                    <div className="rounded-lg border bg-card p-3 space-y-2">
                      <span className="text-xs font-medium text-muted-foreground">
                        跨镜承接（上一镜：{prevShot.name}）
                      </span>
                      <div className="grid grid-cols-2 gap-1.5">
                        <Button variant="outline" size="sm" className="h-7 text-[11px] gap-1" onClick={() => void addPrevFrameAsRef()}>
                          <ImagePlus className="h-3 w-3" />尾帧图续拍
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-[11px] gap-1"
                          disabled={!prevShot.videoUrl}
                          onClick={addPrevVideoAsRef}
                        >
                          <Film className="h-3 w-3" />视频续拍
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 角色/场景/道具关联（两模式共用，全可视化带图选择） */}
              <div className="rounded-lg border bg-card">
                <button
                  className="w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium hover:bg-muted/30 transition-colors"
                  onClick={() => setShowAssoc((v) => !v)}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="shrink-0">角色与场景关联</span>
                    {/* 折叠时也直接展示已选角色/场景微缩图 */}
                    <div className="flex items-center -space-x-1.5 overflow-hidden">
                      {(shot.characterIds || []).slice(0, 4).map((cid) => {
                        const c = projectCharacters.find((x) => x.id === cid);
                        if (!c) return null;
                        const img = getCharacterEffectiveImage(c, shot.characterVariationMap?.[c.id]);
                        return img ? (
                          <LocalImage
                            key={cid}
                            src={img}
                            alt={c.name}
                            className="h-5 w-5 rounded-full object-cover ring-1 ring-background"
                          />
                        ) : null;
                      })}
                    </div>
                    <span className="text-[11px] font-normal text-muted-foreground truncate">
                      {shot.characterIds?.length || 0} 角色{shot.sceneLibraryId ? ' · 已绑场景' : ''}
                    </span>
                  </div>
                  {showAssoc ? <ChevronUp className="h-3.5 w-3.5 shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 shrink-0" />}
                </button>
                {showAssoc && (
                  <div className="px-3 pb-3 pt-2 border-t space-y-3">
                    {/* 明确职责提示：消除“是否与参考图冲突”的困惑 */}
                    <div className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5 text-[10px] text-muted-foreground">
                      <span>
                        {shot.mode === 'frames'
                          ? '用于 AI 生成首/尾帧时自动锁脸与带入背景（与上方手动参考图叠加生效）'
                          : '作为资产绑定来源，点击「一键补齐」即可自动填充到上方参考图列表'}
                      </span>
                      {shot.mode === 'omni' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-5 px-1.5 text-[10px] text-primary shrink-0"
                          onClick={() => void handleAutoFillRefImages()}
                        >
                          同步到参考图
                        </Button>
                      )}
                    </div>

                    {/* 出场角色（带头像缩略图 + 带图造型下拉） */}
                    <div className="space-y-1.5">
                      <Label className="text-[11px] text-muted-foreground">出场角色（点头像可放大确认）</Label>
                      {projectCharacters.length === 0 ? (
                        <p className="text-[11px] text-muted-foreground/60">角色库暂无角色</p>
                      ) : (
                        <div className="max-h-52 overflow-y-auto space-y-1.5">
                          {projectCharacters.map((c) => {
                            const checked = Boolean(shot.characterIds?.includes(c.id));
                            const activeVarId = shot.characterVariationMap?.[c.id] || 'base';
                            const effectiveImg = getCharacterEffectiveImage(c, activeVarId);
                            const baseImg = getCharacterBaseImage(c);
                            return (
                              <div
                                key={c.id}
                                className={cn(
                                  "flex items-center gap-2 rounded-md border p-1.5 transition-colors",
                                  checked ? "border-primary/60 bg-primary/5" : "hover:bg-muted/30"
                                )}
                              >
                                {/* 缩略图（点击查看大图） */}
                                <button
                                  type="button"
                                  className="relative h-9 w-9 rounded-md overflow-hidden bg-muted shrink-0 border border-border/60 flex items-center justify-center group"
                                  title={effectiveImg ? `查看大图：${c.name}` : '暂无参考图'}
                                  onClick={() => {
                                    if (effectiveImg) {
                                      setPreviewAsset({ title: `${c.name}${activeVarId !== 'base' ? ` · ${c.variations.find((v) => v.id === activeVarId)?.name || ''}` : ' · 基础形象'}`, url: effectiveImg });
                                    } else {
                                      toggleCharacter(c.id);
                                    }
                                  }}
                                >
                                  {effectiveImg ? (
                                    <>
                                      <LocalImage src={effectiveImg} alt={c.name} className="h-full w-full object-cover" />
                                      <span className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                                        <Eye className="h-3.5 w-3.5 text-white" />
                                      </span>
                                    </>
                                  ) : (
                                    <User className="h-4 w-4 text-muted-foreground/50" />
                                  )}
                                </button>

                                {/* 角色名勾选按钮 */}
                                <button
                                  type="button"
                                  className="flex-1 min-w-0 text-left"
                                  onClick={() => toggleCharacter(c.id)}
                                >
                                  <div className="flex items-center gap-1">
                                    <span className={cn("text-xs truncate", checked ? "text-primary font-semibold" : "font-medium")}>
                                      {c.name}
                                    </span>
                                    {checked && <Check className="h-3 w-3 text-primary shrink-0" />}
                                  </div>
                                  <span className="text-[10px] text-muted-foreground block truncate">
                                    {effectiveImg ? '已有定妆图' : '未生成图片'}
                                  </span>
                                </button>

                                {/* 带缩略图的造型下拉框 */}
                                {c.variations?.length ? (
                                  <Select
                                    value={activeVarId}
                                    onValueChange={(v) => setCharacterVariation(c.id, v)}
                                  >
                                    <SelectTrigger className="h-7 w-[108px] text-[10px] px-1.5 shrink-0">
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="base" className="text-[11px]">
                                        <span className="flex items-center gap-1.5">
                                          {baseImg ? (
                                            <LocalImage src={baseImg} alt="" className="h-5 w-5 rounded object-cover shrink-0" />
                                          ) : (
                                            <User className="h-4 w-4 text-muted-foreground shrink-0" />
                                          )}
                                          <span>基础形象</span>
                                        </span>
                                      </SelectItem>
                                      {c.variations.map((v) => (
                                        <SelectItem key={v.id} value={v.id} className="text-[11px]">
                                          <span className="flex items-center gap-1.5">
                                            {v.referenceImage ? (
                                              <LocalImage src={v.referenceImage} alt={v.name} className="h-5 w-5 rounded object-cover shrink-0" />
                                            ) : (
                                              <User className="h-4 w-4 text-muted-foreground shrink-0" />
                                            )}
                                            <span className="truncate max-w-[120px]">{v.name}</span>
                                          </span>
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {props.some((p) => Boolean(p.imageUrl)) && (
                      <div className="space-y-1.5">
                        <Label className="text-[11px] text-muted-foreground">出场道具</Label>
                        <div className="flex flex-wrap gap-1.5">
                          {props
                            .filter((p) => Boolean(p.imageUrl))
                            .map((prop) => {
                              const checked = Boolean(shot.propIds?.includes(prop.id));
                              return (
                                <button
                                  key={prop.id}
                                  type="button"
                                  className={cn(
                                    "flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors",
                                    checked ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted/40"
                                  )}
                                  onClick={() => {
                                    const cur = shot.propIds || [];
                                    patch({ propIds: checked ? cur.filter((id) => id !== prop.id) : [...cur, prop.id] });
                                  }}
                                >
                                  <LocalImage src={prop.imageUrl!} alt="" className="h-5 w-5 rounded object-cover" />
                                  <span>{prop.name}</span>
                                </button>
                              );
                            })}
                        </div>
                      </div>
                    )}

                    {/* 关联场景（带缩略图下拉 + 可视化视角图网格） */}
                    {(() => {
                      const selectedParentScene = baseScenes.find((s) => s.id === shot.sceneLibraryId) || null;
                      const selectedViewpointScene =
                        viewpointOptions.find((v) => (v.viewpointId || v.id) === shot.viewpointId) || null;
                      const activeSceneImg =
                        getScenePreviewImage(selectedViewpointScene) || getScenePreviewImage(selectedParentScene);
                      const activeSceneLabel = selectedViewpointScene
                        ? `${selectedParentScene?.name || ''} · ${selectedViewpointScene.viewpointName || selectedViewpointScene.name}`
                        : selectedParentScene?.name || '';

                      return (
                        <div className="space-y-2.5">
                          <div className="space-y-1">
                            <Label className="text-[11px] text-muted-foreground">关联场景</Label>
                            <Select value={shot.sceneLibraryId || 'none'} onValueChange={setScene}>
                              <SelectTrigger className="h-9 text-xs">
                                <SelectValue placeholder="未关联" />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="none" className="text-xs">未关联场景</SelectItem>
                                {baseScenes.map((s) => {
                                  const sImg = getScenePreviewImage(s);
                                  return (
                                    <SelectItem key={s.id} value={s.id} className="text-xs">
                                      <span className="flex items-center gap-2">
                                        {sImg ? (
                                          <LocalImage src={sImg} alt={s.name} className="h-5 w-8 rounded object-cover shrink-0 border border-border/50" />
                                        ) : (
                                          <MapPin className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                        )}
                                        <span className="truncate max-w-[180px]">{s.name}</span>
                                      </span>
                                    </SelectItem>
                                  );
                                })}
                              </SelectContent>
                            </Select>
                          </div>

                          {/* 当前生效场景预览（无视角分支时显示主场景大图） */}
                          {selectedParentScene && viewpointOptions.length === 0 && activeSceneImg && (
                            <button
                              type="button"
                              onClick={() => setPreviewAsset({ title: activeSceneLabel, url: activeSceneImg })}
                              className="relative w-full aspect-video rounded-md overflow-hidden border border-border/70 group bg-muted/30"
                              title="点击放大查看场景图"
                            >
                              <LocalImage src={activeSceneImg} alt={activeSceneLabel} className="w-full h-full object-cover" />
                              <span className="absolute bottom-1 left-1.5 px-1.5 py-0.5 rounded bg-black/65 text-white text-[10px]">
                                {activeSceneLabel}
                              </span>
                              <span className="absolute top-1.5 right-1.5 p-1 rounded bg-black/60 text-white opacity-0 group-hover:opacity-100 transition-opacity">
                                <Eye className="h-3 w-3" />
                              </span>
                            </button>
                          )}

                          {/* 多视角场景：可视化 2 列缩略图卡片网格，一眼确认角度 */}
                          {selectedParentScene && viewpointOptions.length > 0 && (
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between">
                                <Label className="text-[11px] text-muted-foreground">
                                  选择场景视角（共 {viewpointOptions.length} 个）
                                </Label>
                                {activeSceneImg && (
                                  <button
                                    type="button"
                                    className="text-[10px] text-primary hover:underline flex items-center gap-0.5"
                                    onClick={() => setPreviewAsset({ title: activeSceneLabel, url: activeSceneImg })}
                                  >
                                    <Eye className="h-3 w-3" />查看大图
                                  </button>
                                )}
                              </div>
                              <div className="grid grid-cols-2 gap-1.5 max-h-56 overflow-y-auto pr-0.5">
                                {/* 默认主场景卡片 */}
                                {(() => {
                                  const isDefault = !shot.viewpointId;
                                  const parentImg = getScenePreviewImage(selectedParentScene);
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => setViewpoint('none')}
                                      className={cn(
                                        "rounded-md border overflow-hidden text-left transition-all",
                                        isDefault
                                          ? "border-primary ring-1 ring-primary/40 bg-primary/5"
                                          : "border-border hover:border-primary/40"
                                      )}
                                    >
                                      <div className="relative aspect-video bg-muted/40 flex items-center justify-center overflow-hidden">
                                        {parentImg ? (
                                          <LocalImage src={parentImg} alt="默认主视角" className="w-full h-full object-cover" />
                                        ) : (
                                          <MapPin className="h-4 w-4 text-muted-foreground/40" />
                                        )}
                                        {isDefault && (
                                          <span className="absolute top-1 right-1 h-4 w-4 rounded-full bg-primary text-primary-foreground flex items-center justify-center">
                                            <Check className="h-2.5 w-2.5" />
                                          </span>
                                        )}
                                      </div>
                                      <div className="px-1.5 py-1 text-[10px] font-medium truncate">
                                        默认主场景
                                      </div>
                                    </button>
                                  );
                                })()}

                                {/* 全部视角子图卡片 */}
                                {viewpointOptions.map((v) => {
                                  const vpKey = v.viewpointId || v.id;
                                  const isSelected = shot.viewpointId === vpKey;
                                  const vpImg = getScenePreviewImage(v);
                                  const vpLabel = v.viewpointName || v.viewpointId || v.name;
                                  return (
                                    <button
                                      key={v.id}
                                      type="button"
                                      onClick={() => setViewpoint(vpKey)}
                                      className={cn(
                                        "rounded-md border overflow-hidden text-left transition-all",
                                        isSelected
                                          ? "border-primary ring-1 ring-primary/40 bg-primary/5"
                                          : "border-border hover:border-primary/40"
                                      )}
                                    >
                                      <div className="relative aspect-video bg-muted/40 flex items-center justify-center overflow-hidden">
                                        {vpImg ? (
                                          <LocalImage src={vpImg} alt={vpLabel} className="w-full h-full object-cover" />
                                        ) : (
                                          <MapPin className="h-4 w-4 text-muted-foreground/40" />
                                        )}
                                        {isSelected && (
                                          <span className="absolute top-1 right-1 h-4 w-4 rounded-full bg-primary text-primary-foreground flex items-center justify-center">
                                            <Check className="h-2.5 w-2.5" />
                                          </span>
                                        )}
                                      </div>
                                      <div className="px-1.5 py-1 text-[10px] font-medium truncate" title={vpLabel}>
                                        {vpLabel}
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            </>
          )}

          {/* ==================== TAB 2: 提示词 ==================== */}
          {activeTab === 'prompt' && (
            <div className="space-y-4">
              {/* 原始分镜提示词 */}
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">原始分镜描述（中文/任意语言）</Label>
                <Textarea
                  className="min-h-[82px] text-xs leading-relaxed"
                  placeholder="描述主体、动作、场景与镜头运动（导入剧本分镜时自动带出）"
                  value={shot.sourcePrompt}
                  onChange={(e) => patch({ sourcePrompt: e.target.value })}
                />
              </div>

              {/* H3 规范英文提示词 */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs font-medium flex items-center gap-1.5">
                    <span>H3 官方规范提示词</span>
                    {shot.h3Prompt?.trim() && (
                      <span className="text-[10px] font-normal text-amber-500">已改写</span>
                    )}
                  </Label>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-7 px-2.5 text-xs gap-1"
                    disabled={busy || shot.promptStatus === 'generating'}
                    onClick={() => void onRewrite(shot)}
                  >
                    {shot.promptStatus === 'generating' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                    )}
                    AI 改写
                  </Button>
                </div>
                <Textarea
                  className={cn(
                    "min-h-[140px] text-xs font-mono leading-relaxed",
                    shot.h3Prompt?.trim() && "border-amber-500/40 bg-amber-500/[0.03]"
                  )}
                  placeholder="点击右上角「AI 改写」自动按 MiniMax H3 规范生成英文提示词，内置防穿模与防消失规则"
                  value={shot.h3Prompt}
                  onChange={(e) => patch({ h3Prompt: e.target.value })}
                />
                {shot.promptStatus === 'error' && shot.promptError && (
                  <p className="text-[11px] text-destructive">{shot.promptError}</p>
                )}
              </div>

              {/* 导演意图与改写上下文 */}
              <div className="rounded-lg border bg-card">
                <button
                  className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium hover:bg-muted/30"
                  onClick={() => setShowContext((v) => !v)}
                >
                  <span>导演意图与声音上下文</span>
                  {showContext ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
                {showContext && (
                  <div className="px-3 pb-3 pt-2 border-t space-y-3">
                    <div className="space-y-1.5">
                      <Label className="text-[11px] text-muted-foreground">氛围预设</Label>
                      <div className="flex flex-wrap gap-1.5">
                        {ATMOSPHERE_PRESETS.map((p) => (
                          <button
                            key={p.label}
                            type="button"
                            className={cn(
                              'h-6 px-2.5 rounded-full border text-[11px] transition-colors',
                              shot.atmosphere === p.value
                                ? 'border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-400 font-medium'
                                : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/50'
                            )}
                            onClick={() => patch({ atmosphere: shot.atmosphere === p.value ? null : p.value })}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                      <Textarea
                        className="min-h-[48px] text-[11px]"
                        placeholder="选预设或自定义氛围意图（改写时落实为光线、环境杂乱度与声音层次）"
                        value={shot.atmosphere || ''}
                        onChange={(e) => patch({ atmosphere: e.target.value })}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label className="text-[11px] text-muted-foreground">视觉重音 / 关键一击</Label>
                      <div className="flex flex-wrap gap-1.5">
                        {VISUAL_ACCENT_PRESETS.map((p) => (
                          <button
                            key={p.label}
                            type="button"
                            className={cn(
                              'h-6 px-2.5 rounded-full border text-[11px] transition-colors',
                              shot.visualAccent === p.value
                                ? 'border-sky-500 bg-sky-500/15 text-sky-600 dark:text-sky-400 font-medium'
                                : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/50'
                            )}
                            onClick={() => patch({ visualAccent: shot.visualAccent === p.value ? null : p.value })}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                      <Textarea
                        className="min-h-[44px] text-[11px]"
                        placeholder="可选：打击接触瞬间的冲击帧/闪白/反相等"
                        value={shot.visualAccent || ''}
                        onChange={(e) => patch({ visualAccent: e.target.value })}
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">台词</Label>
                        <Textarea
                          className="min-h-[52px] text-[11px]"
                          placeholder="进入声音与口型设计"
                          value={shot.dialogue || ''}
                          onChange={(e) => patch({ dialogue: e.target.value })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">镜头运动</Label>
                        <Textarea
                          className="min-h-[52px] text-[11px]"
                          placeholder="推/拉/摇/移/跟拍"
                          value={shot.cameraMovement || ''}
                          onChange={(e) => patch({ cameraMovement: e.target.value })}
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">环境音意图</Label>
                      <Input
                        className="h-7 text-xs"
                        placeholder="雨声、人群嘈杂、木船吱呀声等"
                        value={shot.ambientSound || ''}
                        onChange={(e) => patch({ ambientSound: e.target.value })}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ==================== TAB 3: 复盘与参数 ==================== */}
          {activeTab === 'review' && (
            <div className="space-y-4">
              {/* 出片问题闭环修复 */}
              <div className="rounded-lg border bg-card p-3 space-y-3">
                <div>
                  <h4 className="text-xs font-semibold">出片问题反馈闭环</h4>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    边看左侧视频边勾选问题，AI 将自动追加防伪影约束并保留上一版提示词。
                  </p>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {H3_FEEDBACK_ISSUES.map((f) => {
                    const active = feedback.includes(f.code);
                    return (
                      <button
                        key={f.code}
                        type="button"
                        className={cn(
                          'h-7 px-2.5 rounded-full border text-[11px] transition-colors',
                          active
                            ? 'border-rose-500 bg-rose-500/15 text-rose-600 dark:text-rose-400 font-medium'
                            : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/50'
                        )}
                        onClick={() =>
                          setFeedback(active ? feedback.filter((c) => c !== f.code) : [...feedback, f.code])
                        }
                      >
                        {f.label}
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs gap-1"
                    disabled={feedback.length === 0 || busy || shot.promptStatus === 'generating'}
                    onClick={() => void onRewrite(shot, { issues: feedback })}
                  >
                    {shot.promptStatus === 'generating' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    按反馈重写
                  </Button>
                  <Button
                    size="sm"
                    variant="default"
                    className="h-8 text-xs gap-1"
                    disabled={feedback.length === 0 || busy || !readiness.canGenerate}
                    onClick={() => void handleFeedbackRewriteAndGenerate()}
                  >
                    <Play className="h-3.5 w-3.5" />
                    重写并重生成
                  </Button>
                </div>
              </div>

              {/* 提示词版本历史 */}
              <div className="rounded-lg border bg-card p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold flex items-center gap-1.5">
                    <History className="h-3.5 w-3.5 text-muted-foreground" />
                    提示词历史版本
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {shot.promptVersions?.length || 0} 条记录
                  </span>
                </div>
                {shot.promptVersions && shot.promptVersions.length > 0 ? (
                  <div className="space-y-1.5 max-h-44 overflow-y-auto">
                    {shot.promptVersions.slice(-6).reverse().map((v) => (
                      <div key={v.createdAt} className="flex items-center justify-between gap-2 rounded-md border bg-background/60 px-2.5 py-1.5">
                        <div className="min-w-0">
                          <p className="text-[11px] font-medium truncate">{v.note}</p>
                          <p className="text-[10px] text-muted-foreground">
                            {new Date(v.createdAt).toLocaleTimeString()}
                          </p>
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-[11px] text-amber-600 hover:text-amber-500 shrink-0"
                          onClick={() => patch({ h3Prompt: v.prompt })}
                        >
                          恢复
                        </Button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-muted-foreground/70 py-2 text-center">
                    每次 AI 改写前会自动留档，方便随时回滚
                  </p>
                )}
              </div>

              {/* 生成参数精调 */}
              <div className="rounded-lg border bg-card p-3 space-y-3">
                <h4 className="text-xs font-semibold">生成参数</h4>
                <div className="grid grid-cols-3 gap-2">
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">时长 ({durationRange.min}-{durationRange.max}s)</Label>
                    <Input
                      type="number"
                      min={durationRange.min}
                      max={durationRange.max}
                      className="h-8 text-xs"
                      value={shot.duration}
                      onChange={(e) => {
                        const v = Math.min(
                          Math.max(parseInt(e.target.value) || durationRange.min, durationRange.min),
                          durationRange.max
                        );
                        patch({ duration: v });
                      }}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">分辨率</Label>
                    <Select value={shot.resolution} onValueChange={(v) => patch({ resolution: v })}>
                      <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {resolutions.map((r) => (
                          <SelectItem key={r} value={r} className="text-xs">{r}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Seed</Label>
                    <Input
                      type="number"
                      className="h-8 text-xs"
                      placeholder="随机"
                      value={shot.seed ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        patch({ seed: raw === '' ? null : parseInt(raw) });
                      }}
                    />
                  </div>
                </div>
                {omni15Used && (
                  <p className="text-[10px] text-muted-foreground">
                    11–15s 自动使用 `minimax_h3_image_audio_to_video_v2_15s` 工作流
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </ScrollArea>

      {/* 资产大图确认弹窗 */}
      <Dialog open={Boolean(previewAsset)} onOpenChange={(o) => { if (!o) setPreviewAsset(null); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="text-sm">{previewAsset?.title}</DialogTitle>
          </DialogHeader>
          {previewAsset && (
            <div className="flex items-center justify-center bg-black/90 rounded-lg overflow-hidden max-h-[70vh]">
              <LocalImage
                src={previewAsset.url}
                alt={previewAsset.title}
                className="max-w-full max-h-[70vh] object-contain"
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
