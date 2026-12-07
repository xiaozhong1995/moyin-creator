// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * H3 工作台 — 从导演台分镜导入
 * 复制导演台 SplitScene 的提示词与首尾帧数据（不共享引用，互不影响）。
 */

import { useCallback, useMemo, useState } from "react";
import { CheckSquare, Square, Download } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { useActiveDirectorProject, useDirectorStore, type SplitScene } from "@/stores/director-store";
import { useH3Store, type H3Shot } from "@/stores/h3-store";
import { useCharacterLibraryStore } from "@/stores/character-library-store";
import { useSceneStore } from "@/stores/scene-store";
import { useAppSettingsStore } from "@/stores/app-settings-store";
import { useProjectStore } from "@/stores/project-store";
import { useMediaPanelStore } from "@/stores/media-panel-store";
import { useActiveScriptProject } from "@/stores/script-store";
import { syncScriptToDirectorStore } from "@/lib/workflow/script-sync";
import { toast } from "sonner";
import { buildAutoRefCandidates } from "@/lib/h3/ref-asset-candidates";
import { getStylePrompt } from "@/lib/constants/visual-styles";

interface ImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function buildH3ShotFromScene(
  scene: SplitScene,
  config: { defaultMode: H3Shot['mode']; defaultDuration: number; defaultResolution: string; defaultSeed: number | null },
  storyboardConfig: { aspectRatio?: '16:9' | '9:16'; visualStyleId?: string; styleTokens?: string[] } | undefined,
  index: number
): H3Shot {
  const hasBothFrames = !!(scene.imageDataUrl || scene.imageHttpUrl) && !!(scene.endFrameImageUrl || scene.endFrameHttpUrl);
  return {
    id: `h3_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    name: `分镜 ${scene.id + 1}${scene.sceneName ? `·${scene.sceneName}` : ''}`,
    mode: hasBothFrames ? 'frames' : config.defaultMode,
    firstFrameUrl: scene.imageDataUrl || scene.imageHttpUrl || null,
    firstFrameHttpUrl: scene.imageHttpUrl || null,
    lastFrameUrl: scene.endFrameImageUrl || scene.endFrameHttpUrl || null,
    lastFrameHttpUrl: scene.endFrameHttpUrl || null,
    refImages: [],
    refAudios: [],
    sourcePrompt: scene.videoPromptZh || scene.videoPrompt || scene.actionSummary || '',
    h3Prompt: '',
    promptStatus: 'idle',
    promptError: null,
    firstFrameDescription: scene.imagePromptZh || scene.imagePrompt || null,
    lastFrameDescription: scene.endFramePromptZh || scene.endFramePrompt || null,
    dialogue: scene.dialogue || null,
    cameraMovement: scene.cameraMovement || null,
    ambientSound: scene.ambientSound || null,
    duration: scene.duration || config.defaultDuration,
    resolution: config.defaultResolution,
    aspectRatio: scene.width && scene.height
      ? (scene.width > scene.height ? '16:9' : '9:16')
      : storyboardConfig?.aspectRatio || '9:16',
    stylePrompt: getStylePrompt(storyboardConfig?.visualStyleId) || storyboardConfig?.styleTokens?.join(', ') || '',
    seed: config.defaultSeed,
    // 角色/场景关联（导演台同款，导入后 H3 内可直接用于首尾帧 AI 生成与参考图补齐）
    characterIds: scene.characterIds || [],
    characterVariationMap: scene.characterVariationMap,
    sceneLibraryId: scene.sceneLibraryId,
    viewpointId: scene.viewpointId,
    subViewId: scene.subViewId,
    endFrameSceneLibraryId: scene.endFrameSceneLibraryId,
    endFrameViewpointId: scene.endFrameViewpointId,
    endFrameSubViewId: scene.endFrameSubViewId,
    sceneName: scene.sceneName || null,
    sceneLocation: scene.sceneLocation || null,
    videoStatus: 'idle',
    videoProgress: 0,
    videoUrl: null,
    videoError: null,
    videoMediaId: null,
    taskId: null,
    source: 'director',
    sourceSceneId: scene.id,
    createdAt: Date.now() + index,
  };
}

export function ImportDialog({ open, onOpenChange }: ImportDialogProps) {
  const projectData = useActiveDirectorProject();
  const splitScenes = useMemo(
    () => (projectData?.splitScenes || []).slice().sort((a, b) => a.id - b.id),
    [projectData?.splitScenes]
  );
  const { characters } = useCharacterLibraryStore();
  const { scenes: libraryScenes } = useSceneStore();
  const { resourceSharing } = useAppSettingsStore();
  const activeProjectId = useProjectStore((state) => state.activeProjectId);
  const storyboardConfig = projectData?.storyboardConfig
    || useDirectorStore((s) => s.activeProjectId ? s.projects[s.activeProjectId]?.storyboardConfig : undefined);
  const config = useH3Store((s) => {
    const pid = s.activeProjectId;
    return pid ? s.projects[pid]?.config : undefined;
  });

  /**
   * 全能参考模式的镜头在导入时就把参考素材带上。
   * 历史行为是 refImages 恒为 []：导入进来的 omni 镜头没有任何素材，
   * 点生成才被拦下（"至少需要一张参考图"），全能参考这条线等于不可用。
   * 首尾帧模式不需要参考图，保持原样不动。
   *
   * 跨镜连续性：同时把上一镜（按分镜 id 顺序）的尾帧作为 prev-frame 承接锚点带进来，
   * 让 Ref2VA 知道本镜必须从上一镜停下的状态接起（配置 continuity.includePrevFrame 可关）。
   */
  const enrichImportedShot = useCallback((shot: H3Shot, scene: SplitScene, index: number, prevScene: SplitScene | null): H3Shot => {
    if (shot.mode !== 'omni') return shot;
    const includePrevFrame = config?.continuity?.includePrevFrame !== false;
    const prevFrame =
      includePrevFrame
      && prevScene
      && (prevScene.endFrameImageUrl || prevScene.endFrameHttpUrl)
        ? {
            dataUrl: prevScene.endFrameImageUrl || prevScene.endFrameHttpUrl,
            httpUrl: prevScene.endFrameHttpUrl,
          }
        : null;
    const projectCharacters = resourceSharing.shareCharacters
      ? characters
      : characters.filter((character) => character.projectId === activeProjectId);
    const projectScenes = resourceSharing.shareScenes
      ? libraryScenes
      : libraryScenes.filter((item) => item.projectId === activeProjectId);
    const { candidates } = buildAutoRefCandidates({
      characterIds: scene.characterIds || [],
      variationMap: scene.characterVariationMap,
      characters: projectCharacters,
      sceneIds: [scene.sceneLibraryId, scene.viewpointId, scene.subViewId]
        .filter((id): id is string => Boolean(id)),
      scenes: projectScenes,
      firstFrame: { dataUrl: scene.imageDataUrl, httpUrl: scene.imageHttpUrl },
      firstFrameDescription: scene.imagePromptZh || scene.imagePrompt,
      lastFrame: { dataUrl: scene.endFrameImageUrl, httpUrl: scene.endFrameHttpUrl },
      lastFrameDescription: scene.endFramePromptZh || scene.endFramePrompt,
      prevShotLastFrame: prevFrame,
      prevShotLastFrameDescription: prevScene ? (prevScene.endFramePromptZh || prevScene.endFramePrompt) : null,
      prevShotName: prevScene?.sceneName ? `分镜 ${prevScene.id + 1}·${prevScene.sceneName}` : null,
    });
    if (candidates.length === 0) return shot;
    return {
      ...shot,
      refImages: candidates.map((candidate, candidateIndex) => ({
        id: `ref_${Date.now()}_${index}_${candidateIndex}`,
        kind: 'image' as const,
        dataUrl: candidate.dataUrl,
        httpUrl: candidate.httpUrl,
        fileName: candidate.fileName,
        description: candidate.description,
        role: candidate.role,
      })),
    };
  }, [characters, libraryScenes, resourceSharing, activeProjectId, config?.continuity?.includePrevFrame]);
  const addShots = useH3Store((s) => s.addShots);
  const addShot = useH3Store((s) => s.addShot);
  const scriptProject = useActiveScriptProject();
  const activeEpisodeIndex = useMediaPanelStore((s) => s.activeEpisodeIndex);
  const scriptShotCount = scriptProject?.shots?.length || 0;

  const handleSyncFromScript = () => {
    if (!activeProjectId) return;
    const result = syncScriptToDirectorStore(activeProjectId, activeEpisodeIndex);
    if (result.addedCount === 0) {
      toast.info('当前剧本暂无可同步的分镜');
      return;
    }
    toast.success(`已从剧本同步 ${result.addedCount} 个分镜，现在可直接勾选导入 H3`);
  };

  const [selected, setSelected] = useState<Set<number>>(new Set());

  const effectiveConfig = config || { defaultMode: 'frames' as const, defaultDuration: 5, defaultResolution: '768p竖', defaultSeed: null };

  const toggle = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    setSelected((prev) => (prev.size === splitScenes.length ? new Set() : new Set(splitScenes.map((s) => s.id))));
  };

  const handleImport = () => {
    const scenes = splitScenes.filter((s) => selected.has(s.id));
    if (scenes.length === 0) return;
    // 按分镜 id 顺序组装镜头链：每个镜头的「上一镜」是它前面的那个分镜（提供尾帧承接锚）
    const shots = scenes.map((s, i) =>
      enrichImportedShot(buildH3ShotFromScene(s, effectiveConfig, storyboardConfig, i), s, i, i > 0 ? scenes[i - 1] : null)
    );
    if (shots.length === 1) {
      addShot(shots[0]);
    } else {
      addShots(shots);
    }
    onOpenChange(false);
    setSelected(new Set());
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[80vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="text-sm flex items-center gap-2">
            <Download className="h-4 w-4" />
            从导演台导入分镜
          </DialogTitle>
        </DialogHeader>

        {splitScenes.length === 0 ? (
          <div className="py-6 text-center space-y-3">
            <p className="text-xs text-muted-foreground">
              {scriptShotCount > 0
                ? `导演台尚未同步分镜，但当前剧本已有 ${scriptShotCount} 个分镜，可直接一键同步。`
                : '导演台暂无分镜数据。请先在「剧本」面板解析剧本，或直接新建空镜头。'}
            </p>
            {scriptShotCount > 0 && (
              <Button size="sm" className="h-7 text-xs" onClick={handleSyncFromScript}>
                <Download className="h-3 w-3 mr-1" />
                从剧本一键同步 ({scriptShotCount} 个分镜)
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>已选 {selected.size} / {splitScenes.length} 个分镜</span>
              <button className="flex items-center gap-1 hover:text-foreground" onClick={toggleAll}>
                {selected.size === splitScenes.length ? <CheckSquare className="h-3 w-3" /> : <Square className="h-3 w-3" />}
                全选
              </button>
            </div>
            <p className="text-[10px] text-muted-foreground">
              导入规则：同时有首帧+尾帧的镜头默认「首尾帧」模式，其余使用配置页的默认模式。全能参考模式的镜头会自动带上该分镜关联的角色库形象、场景库视角与首尾帧作为参考图（也可在编辑抽屉里用「按关联补齐」重来一次）。所有镜头都会保留分镜的角色/场景关联，导入后可直接在编辑抽屉里 AI 生成首尾帧。导入后可在每张镜头卡片上单独切换。
            </p>
            <ScrollArea className="flex-1 min-h-0 -mx-2 px-2">
              <div className="space-y-1.5 py-1">
                {splitScenes.map((scene) => {
                  const isSelected = selected.has(scene.id);
                  const thumb = scene.imageDataUrl || scene.imageHttpUrl;
                  const hasEndFrame = !!(scene.endFrameImageUrl || scene.endFrameHttpUrl);
                  return (
                    <button
                      key={scene.id}
                      className={cn(
                        "w-full flex items-center gap-2.5 rounded-md border p-2 text-left transition-colors",
                        isSelected ? "border-primary bg-primary/5" : "hover:bg-muted/40"
                      )}
                      onClick={() => toggle(scene.id)}
                    >
                      {isSelected ? <CheckSquare className="h-4 w-4 text-primary shrink-0" /> : <Square className="h-4 w-4 text-muted-foreground shrink-0" />}
                      <div className="w-14 h-9 rounded bg-muted/50 overflow-hidden shrink-0">
                        {thumb && <img src={thumb} alt="" className="w-full h-full object-cover" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-medium truncate">{scene.sceneName || `分镜 ${scene.id + 1}`}</span>
                          {hasEndFrame && (
                            <Badge variant="outline" className="text-[9px] px-1 h-3.5">有尾帧</Badge>
                          )}
                        </div>
                        <p className="text-[10px] text-muted-foreground line-clamp-1">
                          {scene.videoPromptZh || scene.videoPrompt || scene.actionSummary || '（无视频提示词）'}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </ScrollArea>
          </>
        )}

        <DialogFooter>
          <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button size="sm" className="h-7 text-xs" disabled={selected.size === 0} onClick={handleImport}>
            导入 {selected.size > 0 ? `(${selected.size})` : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
