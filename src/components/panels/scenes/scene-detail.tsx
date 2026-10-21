// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * Scene Detail Panel - Right column
 * Shows selected scene's preview image, info, and actions
 */

import { useState, useMemo, useEffect } from "react";
import {
  useSceneStore,
  type Scene,
  TIME_PRESETS,
  ATMOSPHERE_PRESETS,
} from "@/stores/scene-store";
import { useResolvedImageUrl } from "@/hooks/use-resolved-image-url";
import { readImageAsBase64, saveImageToLocal } from "@/lib/image-storage";
import { useMediaStore } from "@/stores/media-store";
import { generateSceneImage } from "@/lib/ai/image-generator";
import { buildViewpointPromptForViewpoint, type ViewpointLike } from "@/lib/scene/viewpoint-image-generator";
import { regenerateViewpoints } from "@/lib/scene/retry-failed-viewpoints";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { 
  MapPin,
  Edit3,
  Check,
  X,
  Trash2,
  Download,
  Sun,
  Wind,
  GripVertical,
  Tag,
  StickyNote,
  Plus,
  Box,
  Wand2,
  Loader2,
  FileText,
  Copy,
  History,
  RotateCcw,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { ImagePreviewModal } from "@/components/panels/director/media-preview-modal";

interface SceneDetailProps {
  scene: Scene | null;
}

export function SceneDetail({ scene }: SceneDetailProps) {
  const { scenes, updateScene, deleteScene, selectScene } = useSceneStore();
  const { getOrCreateCategoryFolder, addMediaFromUrl } = useMediaStore();
  
  const [isEditingName, setIsEditingName] = useState(false);
  const [editName, setEditName] = useState("");
  const [isEditingNotes, setIsEditingNotes] = useState(false);
  const [editNotes, setEditNotes] = useState("");
  const [isEditingLocation, setIsEditingLocation] = useState(false);
  const [editLocation, setEditLocation] = useState("");
  const [isEditingVisualPrompt, setIsEditingVisualPrompt] = useState(false);
  const [editVisualPrompt, setEditVisualPrompt] = useState("");
  const [newTag, setNewTag] = useState("");
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);

  // 图片生成提示词：始终可编辑 + 可单独重新生成
  const [imagePromptText, setImagePromptText] = useState("");
  const [isRegeneratingImage, setIsRegeneratingImage] = useState(false);
  /** 重新生成前的确认弹窗（选择覆盖 / 保留原图 / 取消） */
  const [pendingRegenerate, setPendingRegenerate] = useState(false);

  // 视角子场景的提示词：优先用落盘的（viewpointPrompt），旧数据没有时按生成规则从父场景推导
  const computedViewpointPrompt = useMemo(() => {
    if (!scene?.isViewpointVariant || !scene.viewpointId || !scene.parentSceneId) return null;
    if (scene.viewpointPrompt) return scene.viewpointPrompt;
    const parent = scenes.find(s => s.id === scene.parentSceneId);
    if (!parent || !parent.viewpoints?.length) return null;
    const vp = parent.viewpoints.find(v => v.id === scene.viewpointId);
    if (!vp) return null;
    return buildViewpointPromptForViewpoint(
      {
        name: parent.name,
        location: parent.location,
        visualPrompt: parent.visualPrompt,
        notes: parent.notes,
        time: parent.time,
        atmosphere: parent.atmosphere,
        architectureStyle: parent.architectureStyle,
        colorPalette: parent.colorPalette,
        eraDetails: parent.eraDetails,
        lightingDesign: parent.lightingDesign,
        spatialLayout: parent.spatialLayout,
        keyProps: parent.keyProps,
        tags: parent.tags,
      },
      parent.viewpoints as unknown as ViewpointLike[],
      vp as unknown as ViewpointLike,
      { aspectRatio: '16:9', styleId: parent.styleId, withAnchorRef: true, withFramingRef: false },
    );
  }, [scene, scenes]);

  // 视角元信息（名称/英文名/机位描述）——用于在提示词区上方显示「这张图是哪个视角」
  const viewpointMeta = useMemo(() => {
    if (!scene?.isViewpointVariant || !scene.viewpointId || !scene.parentSceneId) return null;
    const parent = scenes.find(s => s.id === scene.parentSceneId);
    const vp = parent?.viewpoints?.find(v => v.id === scene.viewpointId);
    const vpLike = vp as unknown as ViewpointLike;
    const nameEn = vpLike?.nameEn || vpLike?.name || '';
    const framing = vpLike?.descriptionEn && vpLike.descriptionEn.trim().length > nameEn.length
      ? vpLike.descriptionEn.trim()
      : (nameEn ? `${nameEn} angle of the location` : '');
    return {
      name: vpLike?.name || scene.viewpointName || '',
      nameEn,
      framing,
    };
  }, [scene, scenes]);

  // 切换场景时同步提示词编辑框内容
  useEffect(() => {
    setImagePromptText(
      scene
        ? (scene.isViewpointVariant
            ? (scene.viewpointPrompt || computedViewpointPrompt || '')
            : (scene.lastImagePrompt || ''))
        : '',
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene?.id]);

  const resolvedImage = useResolvedImageUrl(scene?.referenceImage);

  if (!scene) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-4">
        <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mb-3">
          <MapPin className="h-6 w-6 text-muted-foreground" />
        </div>
        <p className="text-sm text-muted-foreground">
          选择一个场景查看详情
        </p>
      </div>
    );
  }

  const handleSaveName = () => {
    if (editName.trim() && editName.trim() !== scene.name) {
      updateScene(scene.id, { name: editName.trim() });
      toast.success("名称已更新");
    }
    setIsEditingName(false);
  };

  const handleDelete = () => {
    if (confirm(`确定要删除场景 "${scene.name}" 吗？`)) {
      deleteScene(scene.id);
      selectScene(null);
      toast.success("场景已删除");
    }
  };

  const handleSaveNotes = () => {
    updateScene(scene.id, { notes: editNotes.trim() || undefined });
    setIsEditingNotes(false);
    toast.success("备注已更新");
  };

  const handleSaveLocation = () => {
    if (editLocation.trim()) {
      updateScene(scene.id, { location: editLocation.trim() });
      toast.success("地点描述已更新");
    }
    setIsEditingLocation(false);
  };

  const handleSaveVisualPrompt = () => {
    updateScene(scene.id, { visualPrompt: editVisualPrompt.trim() || undefined });
    setIsEditingVisualPrompt(false);
    toast.success("视觉提示词已更新");
  };

  const handleAddTag = () => {
    if (!newTag.trim()) return;
    const tag = newTag.trim().replace(/^#/, '');
    const currentTags = scene.tags || [];
    if (!currentTags.includes(tag)) {
      updateScene(scene.id, { tags: [...currentTags, tag] });
      toast.success("标签已添加");
    }
    setNewTag("");
  };

  const handleRemoveTag = (tagToRemove: string) => {
    const currentTags = scene.tags || [];
    updateScene(scene.id, { tags: currentTags.filter(t => t !== tagToRemove) });
  };

  /** 把一张图归档进场景历史（最新在前），供恢复 */
  const archiveCurrentImage = (target: Scene, prompt?: string) => {
    if (!target.referenceImage) return;
    updateScene(target.id, {
      imageHistory: [
        { url: target.referenceImage, ...(prompt ? { prompt } : {}), at: Date.now() },
        ...(target.imageHistory || []),
      ],
    } as any);
  };

  /** 新图另存到素材库「AI 图片」文件夹（保留原图模式用） */
  const saveNewImageToLibrary = async (dataUrl: string, name: string) => {
    const localPath = await saveImageToLocal(dataUrl, 'scenes', `${name}_${Date.now()}.png`);
    const stored = localPath.startsWith('local-image://') ? localPath : dataUrl;
    const aiFolder = getOrCreateCategoryFolder('ai-image');
    addMediaFromUrl({
      url: stored,
      name: `场景-${name}`,
      type: 'image',
      source: 'ai-image',
      folderId: aiFolder,
      projectId: scene.projectId,
    });
    return stored;
  };

  /**
   * 按编辑后的提示词重新生成这张图。
   * @param mode 'overwrite'：新图替换当前图，原图自动归档到历史图片；
   *             'keep'：生成新图但不动当前图（新图存入素材库 AI 图片）。
   */
  const handleRegenerateSceneImage = async (mode: 'overwrite' | 'keep') => {
    if (!scene || !scene.referenceImage) return;
    const promptText = imagePromptText.trim();
    if (!promptText) {
      toast.error('提示词不能为空');
      return;
    }
    setIsRegeneratingImage(true);
    try {
      const safeName = (scene.name || 'scene').replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_');
      if (scene.isViewpointVariant && scene.parentSceneId && scene.viewpointId) {
        const parent = scenes.find(s => s.id === scene.parentSceneId);
        if (!parent) {
          toast.error('找不到父场景，无法重新生成');
          return;
        }
        // 逐视角链路：writeBack=true 时新图回写子场景（覆盖前自动归档原图到历史）；
        // writeBack=false 时只出图，由下方「保留原图」分支另存到素材库。
        const result = await regenerateViewpoints({
          parentSceneId: parent.id,
          viewpointIds: [scene.viewpointId],
          promptOverrides: { [scene.viewpointId]: promptText },
          aspectRatio: '16:9',
          resolution: '2K',
          concurrency: 1,
          writeBack: mode === 'overwrite',
        });
        if (result.failed.length > 0) {
          toast.warning(`重新生成失败：${result.failed.map(f => f.error).join('；')}`, { duration: 10000 });
          return;
        }
        const newUrl = result.images[scene.viewpointId];
        if (mode === 'keep' && newUrl) {
          await saveNewImageToLibrary(newUrl, `${safeName}-新图`);
          toast.success('已生成新图，原图保持不变（新图已存入素材库「AI 图片」）');
        } else if (mode === 'overwrite') {
          toast.success('已按新提示词重新生成这张图（原图已归档到历史图片，可随时恢复）');
        }
      } else {
        // 普通场景概念图
        const refs: string[] = [];
        const base64 = await readImageAsBase64(scene.referenceImage!);
        if (base64) refs.push(base64);
        const result = await generateSceneImage({
          prompt: promptText,
          negativePrompt: 'blurry, low quality, watermark, text, people, characters',
          aspectRatio: '16:9',
          referenceImages: refs.length > 0 ? refs : undefined,
          styleId: scene.styleId,
        });
        const safeRefName = safeName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_');
        if (mode === 'overwrite') {
          // 覆盖前归档当前图到历史
          archiveCurrentImage(scene, scene.lastImagePrompt);
          const localPath = await saveImageToLocal(result.imageUrl, 'scenes', `${safeRefName}_${Date.now()}.png`);
          updateScene(scene.id, {
            referenceImage: localPath.startsWith('local-image://') ? localPath : result.imageUrl,
            lastImagePrompt: promptText,
          });
          toast.success('已按新提示词重新生成概念图（原图已归档到历史图片，可随时恢复）');
        } else {
          await saveNewImageToLibrary(result.imageUrl, `${safeRefName}-新图`);
          toast.success('已生成新图，原图保持不变（新图已存入素材库「AI 图片」）');
        }
      }
    } catch (error) {
      console.error('[SceneDetail] 重新生成失败:', error);
      toast.error(`重新生成失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setIsRegeneratingImage(false);
    }
  };

  /** 从历史图片恢复某一张（当前图会先归档，避免来回切换时互相覆盖） */
  const handleRestoreHistoryImage = (item: { url: string; prompt?: string }) => {
    if (!scene || !scene.referenceImage) return;
    const currentEntry = { url: scene.referenceImage, ...(scene.lastImagePrompt ? { prompt: scene.lastImagePrompt } : {}), at: Date.now() };
    const rest = (scene.imageHistory || []).filter(h => h.url !== item.url);
    updateScene(scene.id, {
      referenceImage: item.url,
      ...(item.prompt ? { lastImagePrompt: item.prompt } : {}),
      imageHistory: [currentEntry, ...rest],
    } as any);
    toast.success('已恢复到历史图片');
  };

  const handleExportImage = async () => {
    if (!scene.referenceImage) return;
    try {
      let href = scene.referenceImage;
      // local-image:// 需要先转为 base64 才能导出
      if (href.startsWith('local-image://')) {
        const base64 = await readImageAsBase64(href);
        if (!base64) {
          toast.error("无法读取本地图片");
          return;
        }
        href = base64;
      }
      const link = document.createElement("a");
      link.href = href;
      link.download = `${scene.name}-concept.png`;
      link.click();
    } catch (error) {
      console.error('Export failed:', error);
      toast.error("导出失败");
    }
  };

  const timeLabel = TIME_PRESETS.find(t => t.id === scene.time)?.label || scene.time;
  const atmosphereLabel = ATMOSPHERE_PRESETS.find(a => a.id === scene.atmosphere)?.label || scene.atmosphere;

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Header */}
      <div className="p-3 pb-2 border-b">
        {isEditingName ? (
          <div className="flex items-center gap-1">
            <Input
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="h-8 text-sm"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSaveName();
                if (e.key === "Escape") setIsEditingName(false);
              }}
            />
            <Button size="icon" variant="ghost" className="h-8 w-8" onClick={handleSaveName}>
              <Check className="h-4 w-4" />
            </Button>
            <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setIsEditingName(false)}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-between">
            <h3 className="font-medium text-sm truncate">{scene.name}</h3>
            <Button
              size="icon"
              variant="ghost"
              className="h-6 w-6"
              onClick={() => {
                setEditName(scene.name);
                setIsEditingName(true);
              }}
            >
              <Edit3 className="h-3 w-3" />
            </Button>
          </div>
        )}
      </div>

      <ScrollArea className="flex-1">
        <div className="p-3 space-y-4 pb-32">
          {/* Main preview */}
          <div className="space-y-2">
            <div 
              className="aspect-video rounded-lg bg-muted overflow-hidden border relative cursor-zoom-in"
              title="双击查看完整图片"
              draggable={!!scene.referenceImage}
              onDoubleClick={() => {
                if (resolvedImage) setPreviewImageUrl(resolvedImage);
              }}
              onDragStart={(e) => {
                if (scene.referenceImage) {
                  e.dataTransfer.setData("application/json", JSON.stringify({
                    type: "scene",
                    sceneId: scene.id,
                    sceneName: scene.name,
                    referenceImage: scene.referenceImage,
                  }));
                  e.dataTransfer.effectAllowed = "copy";
                }
              }}
            >
            {scene.referenceImage ? (
                <img 
                  src={resolvedImage || ''} 
                  alt={scene.name}
                  className="w-full h-full object-contain"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center">
                  <MapPin className="h-12 w-12 text-muted-foreground" />
                </div>
              )}
              
              {/* Drag hint */}
              {scene.referenceImage && (
                <div className="absolute top-2 right-2 bg-black/50 text-white rounded p-1">
                  <GripVertical className="h-4 w-4" />
                </div>
              )}
            </div>
          </div>

          <Separator />

          {/* Scene info */}
          <div className="space-y-3">
            <div className="text-xs font-medium text-muted-foreground">场景信息</div>
            
            {/* Time and Atmosphere badges */}
            <div className="flex flex-wrap gap-1.5">
              <Badge variant="secondary" className="text-xs gap-1">
                <Sun className="h-3 w-3" />
                {timeLabel}
              </Badge>
              <Badge variant="secondary" className="text-xs gap-1">
                <Wind className="h-3 w-3" />
                {atmosphereLabel}
              </Badge>
            </div>

            {/* Location - 可编辑 */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label className="text-xs text-muted-foreground">地点描述</Label>
                {!isEditingLocation && (
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-5 w-5"
                    onClick={() => {
                      setEditLocation(scene.location || '');
                      setIsEditingLocation(true);
                    }}
                  >
                    <Edit3 className="h-3 w-3" />
                  </Button>
                )}
              </div>
              {isEditingLocation ? (
                <div className="space-y-2">
                  <Textarea
                    value={editLocation}
                    onChange={(e) => setEditLocation(e.target.value)}
                    placeholder="输入地点描述..."
                    className="text-xs min-h-[60px]"
                    autoFocus
                  />
                  <div className="flex gap-1">
                    <Button size="sm" className="h-6 text-xs" onClick={handleSaveLocation}>
                      保存
                    </Button>
                    <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => setIsEditingLocation(false)}>
                      取消
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="text-xs whitespace-pre-wrap bg-muted rounded p-2 max-h-[100px] overflow-y-auto">
                  {scene.location || '点击编辑添加地点描述...'}
                </p>
              )}
            </div>

            {/* Visual prompt - 可编辑 */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label className="text-xs text-muted-foreground">视觉提示词</Label>
                {!isEditingVisualPrompt && (
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-5 w-5"
                    onClick={() => {
                      setEditVisualPrompt(scene.visualPrompt || '');
                      setIsEditingVisualPrompt(true);
                    }}
                  >
                    <Edit3 className="h-3 w-3" />
                  </Button>
                )}
              </div>
              {isEditingVisualPrompt ? (
                <div className="space-y-2">
                  <Textarea
                    value={editVisualPrompt}
                    onChange={(e) => setEditVisualPrompt(e.target.value)}
                    placeholder="输入场景的视觉描述，用于 AI 生成参考图..."
                    className="text-xs min-h-[80px]"
                    autoFocus
                  />
                  <div className="flex gap-1">
                    <Button size="sm" className="h-6 text-xs" onClick={handleSaveVisualPrompt}>
                      保存
                    </Button>
                    <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => setIsEditingVisualPrompt(false)}>
                      取消
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground bg-muted rounded p-2 max-h-[80px] overflow-y-auto">
                  {scene.visualPrompt || '点击编辑添加视觉提示词...'}
                </p>
              )}
            </div>

            {/* 图片生成提示词 - 始终可编辑 + 可单独重新生成 */}
            {scene.referenceImage && (
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground flex items-center gap-1">
                  <FileText className="h-3 w-3" />
                  {scene.isViewpointVariant ? '这张图的生成提示词' : '概念图生成提示词'}
                  <span className="text-[10px] opacity-70">（可直接修改）</span>
                </Label>
                {/* 每张视角图的标识行：提示词正文大多共享场景身份块，这里直接标出「这张图是哪个视角」 */}
                {scene.isViewpointVariant && viewpointMeta && (
                  <div className="text-[11px] bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 rounded p-1.5 text-blue-800 dark:text-blue-200">
                    视角「{viewpointMeta.name}」 · {viewpointMeta.nameEn}
                    {viewpointMeta.framing ? `｜机位：${viewpointMeta.framing}` : ''}
                  </div>
                )}
                <Textarea
                  value={imagePromptText}
                  onChange={(e) => setImagePromptText(e.target.value)}
                  placeholder={scene.isViewpointVariant
                    ? '编辑提示词后点「单独重新生成此图」，只重出这一张'
                    : '编辑提示词后点「重新生成概念图」'}
                  className="text-xs min-h-[120px] font-mono"
                />
                <div className="flex gap-1 flex-wrap">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-6 text-xs"
                    disabled={!imagePromptText.trim()}
                    onClick={() => {
                      navigator.clipboard.writeText(imagePromptText);
                      toast.success('提示词已复制');
                    }}
                  >
                    <Copy className="h-3 w-3 mr-1" />复制
                  </Button>
                  <Button
                    size="sm"
                    className="h-6 text-xs"
                    disabled={isRegeneratingImage || !imagePromptText.trim()}
                    onClick={() => setPendingRegenerate(true)}
                  >
                    {isRegeneratingImage ? (
                      <>
                        <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                        重新生成中...
                      </>
                    ) : (
                      <>
                        <Wand2 className="h-3 w-3 mr-1" />
                        {scene.isViewpointVariant ? '单独重新生成此图' : '重新生成概念图'}
                      </>
                    )}
                  </Button>
                </div>
                <p className="text-[10px] text-muted-foreground">
                  {scene.isViewpointVariant
                    ? '仅重新生成这一张：锚图沿用父场景封面，构图沿用当前图，其余视角不受影响。'
                    : '提示词为英文（生图请求实际发送的内容），修改后以当前图为参考重新生成。'}
                </p>
              </div>
            )}

            {/* 父场景：此场景的视角图直达列表（点任意一张即可查看/单独重生成） */}
            {!scene.isViewpointVariant && scene.viewpoints && scene.viewpoints.length > 0 && (() => {
              const children = scenes.filter(s => s.parentSceneId === scene.id && s.isViewpointVariant && s.referenceImage);
              if (children.length === 0) return null;
              return (
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">
                    此场景的视角图（{children.length} 张，点击可单独重生成）
                  </Label>
                  <div className="space-y-1">
                    {scene.viewpoints.map((vp) => {
                      const child = children.find(c => c.viewpointId === vp.id);
                      if (!child) return null;
                      return (
                        <div
                          key={vp.id}
                          className="flex items-center gap-2 p-1.5 rounded border bg-muted/40 cursor-pointer hover:bg-muted/70 transition-colors"
                          onClick={() => selectScene(child.id)}
                          title="点击查看这张视角图，可修改提示词并单独重新生成"
                        >
                          <ViewpointThumb imageUrl={child.referenceImage || ''} />
                          <span className="text-xs flex-1 min-w-0 truncate">
                            {child.viewpointName || vp.name}
                          </span>
                          <span className="text-[10px] text-muted-foreground flex items-center gap-0.5 shrink-0">
                            <Wand2 className="h-3 w-3" />
                            重生成
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* 历史图片：重新生成覆盖前的原图都归档在这里，可随时恢复 */}
            {scene.imageHistory && scene.imageHistory.length > 0 && (
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground flex items-center gap-1">
                  <History className="h-3 w-3" />
                  历史图片（{scene.imageHistory.length} 张，点击恢复）
                </Label>
                <div className="space-y-1">
                  {scene.imageHistory.map((item, idx) => (
                    <div
                      key={`${item.at}-${idx}`}
                      className="flex items-center gap-2 p-1.5 rounded border bg-muted/40 cursor-pointer hover:bg-muted/70 transition-colors"
                      onClick={() => handleRestoreHistoryImage(item)}
                      title={`${new Date(item.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })} · 点击恢复此图`}
                    >
                      <ViewpointThumb imageUrl={item.url} />
                      <span className="text-[10px] text-muted-foreground flex-1 min-w-0 truncate">
                        {new Date(item.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                      </span>
                      <span className="text-[10px] text-muted-foreground flex items-center gap-0.5 shrink-0">
                        <RotateCcw className="h-3 w-3" />
                        恢复
                      </span>
                    </div>
                  ))}
                </div>
                <p className="text-[10px] text-muted-foreground">
                  恢复时当前图会自动归档，可来回切换比较。
                </p>
              </div>
            )}

            {/* Notes / 地点备注 */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label className="text-xs text-muted-foreground flex items-center gap-1">
                  <StickyNote className="h-3 w-3" />
                  地点备注
                </Label>
                {!isEditingNotes && (
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-5 w-5"
                    onClick={() => {
                      setEditNotes(scene.notes || '');
                      setIsEditingNotes(true);
                    }}
                  >
                    <Edit3 className="h-3 w-3" />
                  </Button>
                )}
              </div>
              {isEditingNotes ? (
                <div className="space-y-2">
                  <Textarea
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    placeholder="添加剧情相关的备注..."
                    className="text-xs min-h-[60px]"
                    autoFocus
                  />
                  <div className="flex gap-1">
                    <Button size="sm" className="h-6 text-xs" onClick={handleSaveNotes}>
                      保存
                    </Button>
                    <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => setIsEditingNotes(false)}>
                      取消
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="text-xs bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded p-2 text-amber-800 dark:text-amber-200">
                  {scene.notes || '点击编辑添加备注...'}
                </p>
              )}
            </div>

            <Separator />

            {/* Tags / 标签 */}
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground flex items-center gap-1">
                <Tag className="h-3 w-3" />
                场景标签
              </Label>
              <div className="flex flex-wrap gap-1">
                {(scene.tags || []).map((tag) => (
                  <Badge key={tag} variant="outline" className="text-xs gap-1 group">
                    #{tag}
                    <button
                      onClick={() => handleRemoveTag(tag)}
                      className="opacity-0 group-hover:opacity-100 transition-opacity"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
              </div>
              <div className="flex gap-1">
                <Input
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  placeholder="添加标签..."
                  className="h-7 text-xs"
                  onKeyDown={(e) => e.key === "Enter" && handleAddTag()}
                />
                <Button size="sm" variant="outline" className="h-7 px-2" onClick={handleAddTag}>
                  <Plus className="h-3 w-3" />
                </Button>
              </div>
            </div>

          </div>

          <Separator />

          {/* Actions */}
          <div className="space-y-2">
            {scene.referenceImage && (
              <Button
                variant="outline"
                className="w-full justify-start"
                size="sm"
                onClick={handleExportImage}
              >
                <Download className="h-4 w-4 mr-2" />
                导出概念图
              </Button>
            )}
            
            {/* 如果是子场景，显示生成四视图按钮 */}
            {scene.isViewpointVariant && scene.referenceImage && (
              <Button
                variant="outline"
                className="w-full justify-start"
                size="sm"
                onClick={() => {
                  selectScene(scene.id);
                  toast.info("请在左侧生成控制台选择「四视图」模式，然后点击生成");
                }}
              >
                <Box className="h-4 w-4 mr-2" />
                生成四视图
              </Button>
            )}

            <Button
              variant="outline"
              className="w-full justify-start text-destructive hover:text-destructive"
              size="sm"
              onClick={handleDelete}
            >
              <Trash2 className="h-4 w-4 mr-2" />
              删除场景
            </Button>
          </div>

          {/* Tips */}
          <div className="text-xs text-muted-foreground space-y-1">
            <p>💡 场景概念图可拖拽到 AI 导演面板使用</p>
            <p>💡 保持同一场景的光影一致性</p>
          </div>
        </div>
      </ScrollArea>

      {/* Image Preview Lightbox */}
      <ImagePreviewModal
        imageUrl={previewImageUrl || ''}
        isOpen={!!previewImageUrl}
        onClose={() => setPreviewImageUrl(null)}
      />

      {/* 重新生成确认：先让用户选择是否覆盖原图 */}
      <Dialog
        open={pendingRegenerate}
        onOpenChange={(open) => {
          if (!open && !isRegeneratingImage) setPendingRegenerate(false);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>重新生成这张图？</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-xs text-muted-foreground">
            <p>将按上方提示词重新生成{scene.isViewpointVariant ? '这张视角图' : '概念图'}。原图如何处理？</p>
            <ul className="list-disc pl-4 space-y-1">
              <li><b className="text-foreground">覆盖原图</b>：新图替换当前图，原图自动归档到「历史图片」，可随时恢复。</li>
              <li><b className="text-foreground">保留原图</b>：只生成新图（存入素材库「AI 图片」），当前图保持不变。</li>
            </ul>
          </div>
          <DialogFooter>
            <Button
              size="sm"
              variant="outline"
              disabled={isRegeneratingImage}
              onClick={() => setPendingRegenerate(false)}
            >
              取消
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={isRegeneratingImage}
              onClick={() => {
                setPendingRegenerate(false);
                void handleRegenerateSceneImage('keep');
              }}
            >
              <Copy className="h-3 w-3 mr-1" />
              保留原图，仅生成新图
            </Button>
            <Button
              size="sm"
              disabled={isRegeneratingImage}
              onClick={() => {
                setPendingRegenerate(false);
                void handleRegenerateSceneImage('overwrite');
              }}
            >
              <Wand2 className="h-3 w-3 mr-1" />
              覆盖原图
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// 视角图缩略图（local-image:// 等图源需经 useResolvedImageUrl 解析）
function ViewpointThumb({ imageUrl }: { imageUrl: string }) {
  const resolved = useResolvedImageUrl(imageUrl);
  return (
    <img
      src={resolved || ''}
      alt=""
      className="w-10 h-8 rounded object-cover shrink-0 border bg-muted"
    />
  );
}
