// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * Scene Gallery - Middle column
 * Folder navigation, breadcrumb, and scene card grid
 */

import { useState, useMemo, useEffect } from "react";
import {
  useSceneStore,
  type Scene,
  type SceneFolder,
  TIME_PRESETS,
  ATMOSPHERE_PRESETS,
} from "@/stores/scene-store";
import { useAppSettingsStore } from "@/stores/app-settings-store";
import { useProjectStore } from "@/stores/project-store";
import { useMediaPanelStore } from "@/stores/media-panel-store";
import { useActiveScriptProject } from "@/stores/script-store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  FolderPlus,
  Folder,
  ChevronRight,
  ChevronDown,
  Home,
  Pencil,
  Trash2,
  FolderInput,
  MapPin,
  Sun,
  Wind,
  Grid2X2,
  List,
  Search,
  Loader2,
  Eye,
  Wand2,
  CheckSquare,
  Square,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useResolvedImageUrl } from "@/hooks/use-resolved-image-url";
import { ImagePreviewModal } from "@/components/panels/director/media-preview-modal";
import { regenerateImageHd } from "@/lib/scene/hd-regeneration";
import { findScriptSceneForLibraryScene } from "@/lib/scene/script-scene-link";
import { saveImageToLocal } from "@/lib/image-storage";
import { buildPendingSceneDataFromScriptScene } from "@/lib/script/scene-jump-data";
import { getStyleTokens, DEFAULT_STYLE_ID } from "@/lib/constants/visual-styles";

type ViewMode = "grid" | "list";

interface SceneGalleryProps {
  onSceneSelect: (scene: Scene | null) => void;
  selectedSceneId: string | null;
}

export function SceneGallery({ onSceneSelect, selectedSceneId }: SceneGalleryProps) {
  const {
    scenes,
    folders,
    currentFolderId,
    addFolder,
    renameFolder,
    deleteFolder,
    setCurrentFolder,
    deleteScene,
    moveToFolder,
    getFolderById,
    selectScene,
    updateScene,
    contactSheetTasks,
  } = useSceneStore();
  const { resourceSharing } = useAppSettingsStore();
  const { activeProjectId } = useProjectStore();
  const { activeEpisodeIndex, enqueuePendingScenes } = useMediaPanelStore();
  const scriptProject = useActiveScriptProject();

  // 集作用域过滤
  const hasEpisodeScope = activeEpisodeIndex != null;
  const activeEpisodeId = hasEpisodeScope
    ? scriptProject?.scriptData?.episodes.find(ep => ep.index === activeEpisodeIndex)?.id
    : undefined;
  const [episodeViewScope, setEpisodeViewScope] = useState<'all' | 'episode'>('episode');

  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [searchQuery, setSearchQuery] = useState("");
  const [showNewFolderDialog, setShowNewFolderDialog] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [renamingFolder, setRenamingFolder] = useState<SceneFolder | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);

  // 2K 高清化：勾选子场景批量/单个重生成
  const [hdSelectMode, setHdSelectMode] = useState(false);
  const [hdSelectedIds, setHdSelectedIds] = useState<Set<string>>(new Set());
  const [hdRegenStatus, setHdRegenStatus] = useState<Record<string, 'generating' | 'done' | 'error'>>({});
  const [hdRegeneratedIds, setHdRegeneratedIds] = useState<Set<string>>(new Set());
  const [hdRegenProgress, setHdRegenProgress] = useState<{ current: number; total: number } | null>(null);

  const visibleFolders = useMemo(() => {
    if (resourceSharing.shareScenes) return folders;
    if (!activeProjectId) return [];
    return folders.filter((f) => f.projectId === activeProjectId);
  }, [folders, resourceSharing.shareScenes, activeProjectId]);

  const visibleScenes = useMemo(() => {
    let items: Scene[];
    if (resourceSharing.shareScenes) {
      items = scenes;
    } else if (!activeProjectId) {
      items = [];
    } else {
      items = scenes.filter((s) => s.projectId === activeProjectId);
    }
    // 本集过滤：只显示本集关联的场景 + 无集绑定的全局场景
    if (hasEpisodeScope && episodeViewScope === 'episode' && activeEpisodeId) {
      items = items.filter(s => !s.linkedEpisodeId || s.linkedEpisodeId === activeEpisodeId);
    }
    return items;
  }, [scenes, resourceSharing.shareScenes, activeProjectId, hasEpisodeScope, episodeViewScope, activeEpisodeId]);

  // Current folder's subfolders
  const subFolders = useMemo(() => 
    visibleFolders.filter(f => f.parentId === currentFolderId),
    [visibleFolders, currentFolderId]
  );

  // 当前文件夹的场景（分离根场景和子场景）
  const { rootScenes, childScenesMap } = useMemo(() => {
    let items = visibleScenes.filter(s => s.folderId === currentFolderId);
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      items = items.filter(s => 
        s.name.toLowerCase().includes(query) ||
        s.location?.toLowerCase().includes(query)
      );
    }
    
    // 根场景：没有 parentSceneId 的场景
    const roots = items.filter(s => !s.parentSceneId);
    
    // 构建父子关系映射（支持多层嵌套）
    const childMap = new Map<string, Scene[]>();
    items.forEach(s => {
      if (s.parentSceneId) {
        const children = childMap.get(s.parentSceneId) || [];
        children.push(s);
        childMap.set(s.parentSceneId, children);
      }
    });
    
    return { rootScenes: roots, childScenesMap: childMap };
  }, [visibleScenes, currentFolderId, searchQuery]);
  
  // 计算每个场景的子场景数量（递归计算所有后代）
  const getDescendantCount = (sceneId: string): number => {
    const children = childScenesMap.get(sceneId) || [];
    let count = children.length;
    for (const child of children) {
      count += getDescendantCount(child.id);
    }
    return count;
  };
  
  // 展开/收起状态
  const [expandedScenes, setExpandedScenes] = useState<Set<string>>(new Set());
  
  // 联合图任务完成后自动展开父场景（让用户看到切割后的子场景）
  useEffect(() => {
    if (!contactSheetTasks) return;
    for (const [sceneId, task] of Object.entries(contactSheetTasks)) {
      if (task && task.status === 'done' && !expandedScenes.has(sceneId)) {
        const hasChildren = childScenesMap.has(sceneId);
        if (hasChildren) {
          setExpandedScenes(prev => {
            const next = new Set(prev);
            next.add(sceneId);
            return next;
          });
        }
      }
    }
  }, [contactSheetTasks, childScenesMap]);
  
  const toggleExpand = (sceneId: string) => {
    const newExpanded = new Set(expandedScenes);
    if (newExpanded.has(sceneId)) {
      newExpanded.delete(sceneId);
    } else {
      newExpanded.add(sceneId);
    }
    setExpandedScenes(newExpanded);
  };
  
  // 递归构建场景树列表（平铺但带缩进层级）
  const buildSceneTree = (parentScenes: Scene[], depth: number = 0): Array<{ scene: Scene; depth: number }> => {
    const result: Array<{ scene: Scene; depth: number }> = [];
    for (const scene of parentScenes) {
      result.push({ scene, depth });
      // 如果展开，添加子场景
      if (expandedScenes.has(scene.id)) {
        const children = childScenesMap.get(scene.id) || [];
        if (children.length > 0) {
          result.push(...buildSceneTree(children, depth + 1));
        }
      }
    }
    return result;
  };
  
  // 最终显示的场景列表（带层级）
  const currentScenes = useMemo(() => {
    return buildSceneTree(rootScenes);
  }, [rootScenes, childScenesMap, expandedScenes]);

  // Breadcrumb path
  const breadcrumbPath = useMemo(() => {
    const path: SceneFolder[] = [];
    let folderId = currentFolderId;
    while (folderId) {
      const folder = getFolderById(folderId);
      if (folder) {
        path.unshift(folder);
        folderId = folder.parentId;
      } else {
        break;
      }
    }
    return path;
  }, [currentFolderId, getFolderById]);

  useEffect(() => {
    if (resourceSharing.shareScenes) return;
    const allowedIds = new Set(visibleFolders.map((f) => f.id));
    if (currentFolderId && !allowedIds.has(currentFolderId)) {
      setCurrentFolder(null);
    }
  }, [resourceSharing.shareScenes, visibleFolders, currentFolderId, setCurrentFolder]);

  const handleCreateFolder = () => {
    if (!newFolderName.trim()) {
      toast.error("请输入文件夹名称");
      return;
    }
    const projectId = resourceSharing.shareScenes ? undefined : activeProjectId || undefined;
    addFolder(newFolderName.trim(), currentFolderId, projectId);
    setNewFolderName("");
    setShowNewFolderDialog(false);
    toast.success("文件夹已创建");
  };

  const handleRenameFolder = () => {
    if (!renamingFolder || !renameValue.trim()) return;
    renameFolder(renamingFolder.id, renameValue.trim());
    setRenamingFolder(null);
    setRenameValue("");
    toast.success("文件夹已重命名");
  };

  const handleDeleteFolder = (id: string) => {
    if (confirm("确定要删除此文件夹吗？文件夹内的场景将移动到上级目录。")) {
      deleteFolder(id);
      toast.success("文件夹已删除");
    }
  };

  const handleDeleteScene = (scene: Scene) => {
    if (confirm(`确定要删除场景 "${scene.name}" 吗？`)) {
      deleteScene(scene.id);
      if (selectedSceneId === scene.id) {
        onSceneSelect(null);
      }
      toast.success("场景已删除");
    }
  };

  // 单场景重新生成联合图：找到剧本场景 → 清理旧子场景 → 入队由场景面板自动执行
  const handleRegenerateSceneContactSheet = (scene: Scene) => {
    const scriptScenes = scriptProject?.scriptData?.scenes || [];
    // 统一走 script-scene-link（scriptSceneId → 精确名称 → 包含匹配），
    // 避免各处各写一份、匹配规则漂移
    const scriptScene = findScriptSceneForLibraryScene(scene, scriptScenes);

    if (!scriptScene || !scriptScene.viewpoints || scriptScene.viewpoints.length === 0) {
      toast.error('未找到该场景的剧本视角数据，请从剧本面板对该场景执行"去场景库生成背景"');
      return;
    }

    const children = childScenesMap.get(scene.id) || [];
    if (children.length > 0 && !confirm(`场景「${scene.name}」下有 ${children.length} 个子场景，重新生成将先删除它们。继续？`)) {
      return;
    }
    for (const child of children) {
      deleteScene(child.id);
    }

    try {
      const effStyleId = scene.styleId || DEFAULT_STYLE_ID;
      const episode = scene.linkedEpisodeId
        ? scriptProject?.scriptData?.episodes.find(ep => ep.id === scene.linkedEpisodeId)
        : undefined;
      const item = buildPendingSceneDataFromScriptScene({
        scene: scriptScene,
        shots: scriptProject?.shots || [],
        styleId: effStyleId,
        styleTokens: getStyleTokens(effStyleId),
        promptLanguage: scriptProject?.promptLanguage || 'zh',
        sourceEpisodeIndex: episode?.index,
        sourceEpisodeId: episode?.id,
        targetParentSceneId: scene.id,
      });
      enqueuePendingScenes([item]);
      toast.success(`场景「${scene.name}」已排队重新生成联合图（${scriptScene.viewpoints.length} 个视角），生成进度见卡片`);
    } catch (err) {
      console.error('[SceneGallery] 重新生成联合图失败:', err);
      toast.error((err as Error).message);
    }
  };

  // 2K 高清化：当前可见、可重生成的视角子场景
  const hdCandidates = useMemo(() =>
    currentScenes
      .map(({ scene }) => scene)
      .filter(s => s.isViewpointVariant && s.parentSceneId && s.referenceImage),
    [currentScenes]
  );
  const hdBusy = Object.values(hdRegenStatus).some(s => s === 'generating');

  const toggleHdSelect = (sceneId: string) => {
    setHdSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(sceneId)) next.delete(sceneId);
      else next.add(sceneId);
      return next;
    });
  };

  const toggleHdSelectMode = () => {
    setHdSelectMode(prev => !prev);
    setHdSelectedIds(new Set());
  };

  /**
   * 重新生成子场景图片为 2K 高清（以当前图片为参考，保持构图），直接回写子场景
   */
  const handleHdRegenerate = async (sceneIds: string[]) => {
    const targets = sceneIds
      .map(id => scenes.find(s => s.id === id))
      .filter((s): s is Scene => !!s && !!s.referenceImage);
    if (targets.length === 0) return;

    setHdRegenProgress({ current: 0, total: targets.length });
    let successCount = 0;
    let failCount = 0;

    for (let i = 0; i < targets.length; i++) {
      const scene = targets[i];
      setHdRegenProgress({ current: i + 1, total: targets.length });
      setHdRegenStatus(prev => ({ ...prev, [scene.id]: 'generating' }));
      try {
        // 子场景通常不带场景描述/道具，回退到父场景
        const parent = scene.parentSceneId ? scenes.find(s => s.id === scene.parentSceneId) : undefined;
        const newImage = await regenerateImageHd(scene.referenceImage!, {
          sceneName: scene.name,
          location: scene.location || parent?.location,
          sceneDescription: parent?.visualPrompt || parent?.notes,
          viewpointName: scene.viewpointName,
          keyProps: scene.keyProps?.length ? scene.keyProps : parent?.keyProps,
          time: scene.time || parent?.time,
          atmosphere: scene.atmosphere || parent?.atmosphere,
          colorPalette: parent?.colorPalette,
          lightingDesign: parent?.lightingDesign,
          styleId: scene.styleId || parent?.styleId,
        });
        const safeName = (scene.name || 'scene').replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_');
        const localPath = await saveImageToLocal(newImage, 'scenes', `${safeName}_2k_${Date.now()}.png`);
        // 覆盖前把当前图归档到历史图片（可恢复），重生成永远不丢原图
        const historyEntry = scene.referenceImage
          ? { url: scene.referenceImage, ...(scene.viewpointPrompt ? { prompt: scene.viewpointPrompt } : {}), at: Date.now() }
          : null;
        updateScene(scene.id, {
          ...(historyEntry ? { imageHistory: [historyEntry, ...(scene.imageHistory || [])] } : {}),
          referenceImage: localPath,
        } as any);
        setHdRegeneratedIds(prev => new Set(prev).add(scene.id));
        setHdRegenStatus(prev => ({ ...prev, [scene.id]: 'done' }));
        successCount++;
      } catch (error) {
        console.error('[HdRegen] 子场景2K重生成失败:', scene.id, error);
        setHdRegenStatus(prev => ({ ...prev, [scene.id]: 'error' }));
        failCount++;
      }
      // 串行限速：多项之间稍作间隔
      if (i < targets.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

    if (failCount === 0) {
      toast.success(`已重新生成 ${successCount} 个子场景的 2K 高清图`);
    } else {
      toast.warning(`重生成完成：成功 ${successCount} 个，失败 ${failCount} 个`);
    }
    setHdRegenProgress(null);
  };

  const handleSceneClick = (scene: Scene) => {
    // 高清化勾选模式：点击切换勾选，不进入编辑
    if (hdSelectMode) {
      if (scene.isViewpointVariant && scene.parentSceneId && scene.referenceImage) {
        toggleHdSelect(scene.id);
      }
      return;
    }
    if (selectedSceneId === scene.id) {
      selectScene(null);
      onSceneSelect(null);
    } else {
      selectScene(scene.id);
      onSceneSelect(scene);
    }
  };

  return (
    <div className="h-full flex flex-col">
      {/* Header with breadcrumb and toolbar */}
      <div className="p-3 pb-2 border-b space-y-2">
        {/* Breadcrumb */}
        <div className="flex items-center gap-1 text-sm overflow-x-auto">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 gap-1"
            onClick={() => setCurrentFolder(null)}
          >
            <Home className="h-3.5 w-3.5" />
            场景库
          </Button>
          {breadcrumbPath.map((folder) => (
            <div key={folder.id} className="flex items-center">
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2"
                onClick={() => setCurrentFolder(folder.id)}
              >
                {folder.name}
              </Button>
            </div>
          ))}
        </div>

        {/* Toolbar */}
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索场景..."
              className="h-8 pl-7 text-sm"
            />
          </div>
          {/* 全剧/本集切换（仅在进入某集时显示）*/}
          {hasEpisodeScope && (
            <div className="flex border rounded-md">
              <Button
                variant={episodeViewScope === 'episode' ? 'secondary' : 'ghost'}
                size="sm"
                className="h-8 px-2 rounded-r-none text-xs"
                onClick={() => setEpisodeViewScope('episode')}
              >
                本集
              </Button>
              <Button
                variant={episodeViewScope === 'all' ? 'secondary' : 'ghost'}
                size="sm"
                className="h-8 px-2 rounded-l-none text-xs"
                onClick={() => setEpisodeViewScope('all')}
              >
                全剧
              </Button>
            </div>
          )}
          <Button
            variant={hdSelectMode ? "secondary" : "ghost"}
            size="sm"
            className="h-8 px-2"
            title="勾选视角子场景，批量重生成 2K 高清图"
            onClick={toggleHdSelectMode}
          >
            <Wand2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-8"
            onClick={() => setShowNewFolderDialog(true)}
          >
            <FolderPlus className="h-3.5 w-3.5 mr-1" />
            新建
          </Button>
          <div className="flex border rounded-md">
            <Button
              variant={viewMode === "grid" ? "secondary" : "ghost"}
              size="sm"
              className="h-8 px-2 rounded-r-none"
              onClick={() => setViewMode("grid")}
            >
              <Grid2X2 className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant={viewMode === "list" ? "secondary" : "ghost"}
              size="sm"
              className="h-8 px-2 rounded-l-none"
              onClick={() => setViewMode("list")}
            >
              <List className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>

      {/* Content */}
      <ScrollArea className="flex-1 p-3 pb-32">
        {/* Folders */}
        {subFolders.length > 0 && (
          <div className="mb-4">
            <div className="text-xs text-muted-foreground mb-2">文件夹</div>
            <div className={cn(
              viewMode === "grid" 
                ? "grid grid-cols-3 gap-2" 
                : "space-y-1"
            )}>
              {subFolders.map((folder) => (
                <FolderContextMenu
                  key={folder.id}
                  folder={folder}
                  onRename={() => {
                    setRenamingFolder(folder);
                    setRenameValue(folder.name);
                  }}
                  onDelete={() => handleDeleteFolder(folder.id)}
                >
                  <div
                    className={cn(
                      "flex items-center gap-2 p-2 rounded-md border cursor-pointer transition-colors",
                      "hover:bg-accent",
                      viewMode === "grid" && "flex-col text-center"
                    )}
                    onDoubleClick={() => setCurrentFolder(folder.id)}
                  >
                    <Folder className={cn(
                      "text-yellow-500",
                      viewMode === "grid" ? "h-8 w-8" : "h-4 w-4"
                    )} />
                    <span className={cn(
                      "truncate",
                      viewMode === "grid" ? "text-xs w-full" : "text-sm flex-1"
                    )}>
                      {folder.name}
                    </span>
                  </div>
                </FolderContextMenu>
              ))}
            </div>
          </div>
        )}

        {/* Scenes */}
        {currentScenes.length > 0 ? (
          <div>
            <div className="text-xs text-muted-foreground mb-2">
              场景 ({rootScenes.length})
            </div>
            <div className={cn(
              viewMode === "grid" 
                ? "grid grid-cols-2 gap-2" 
                : "space-y-1"
            )}>
              {currentScenes.map(({ scene, depth }) => {
                const childCount = getDescendantCount(scene.id);
                const isExpanded = expandedScenes.has(scene.id);
                const hasChildren = childCount > 0;
                
                return (
                  <SceneContextMenu
                    key={scene.id}
                    scene={scene}
                    folders={visibleFolders}
                    onDelete={() => handleDeleteScene(scene)}
                    onMove={(folderId) => {
                      moveToFolder(scene.id, folderId);
                      toast.success("场景已移动");
                    }}
                    onRegenerateContactSheet={depth === 0 ? () => handleRegenerateSceneContactSheet(scene) : undefined}
                  >
                    <SceneCard
                      scene={scene}
                      isSelected={selectedSceneId === scene.id}
                      viewMode={viewMode}
                      onClick={() => handleSceneClick(scene)}
                      depth={depth}
                      childCount={childCount}
                      isExpanded={isExpanded}
                      hasChildren={hasChildren}
                      onToggleExpand={() => toggleExpand(scene.id)}
                      onImagePreview={(url) => setPreviewImageUrl(url)}
                      generatingTask={contactSheetTasks[scene.id]}
                      hdSelectMode={hdSelectMode}
                      hdEligible={!!(scene.isViewpointVariant && scene.parentSceneId && scene.referenceImage)}
                      hdSelected={hdSelectedIds.has(scene.id)}
                      hdRegenStatus={hdRegenStatus[scene.id]}
                      hdRegenerated={hdRegeneratedIds.has(scene.id)}
                      onHdRegenerate={() => handleHdRegenerate([scene.id])}
                    />
                  </SceneContextMenu>
                );
              })}
            </div>
          </div>
        ) : (
          subFolders.length === 0 && (
            <div className="flex flex-col items-center justify-center h-[200px] text-center">
              <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mb-3">
                <MapPin className="h-6 w-6 text-muted-foreground" />
              </div>
              <p className="text-sm text-muted-foreground">
                {searchQuery ? "没有找到匹配的场景" : "还没有场景"}
              </p>
              <p className="text-xs text-muted-foreground mt-1">
                使用左侧控制台创建场景
              </p>
            </div>
          )
        )}
      </ScrollArea>

      {/* 2K 高清化操作条 */}
      {hdSelectMode && (
        <div className="border-t p-2 flex items-center gap-2">
          <span className="text-xs text-muted-foreground flex-1 truncate">
            勾选视角子场景，以原图为参考重生成 2K 高清图（已选 {hdSelectedIds.size} 个）
          </span>
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            disabled={hdCandidates.length === 0}
            onClick={() =>
              setHdSelectedIds(
                hdSelectedIds.size === hdCandidates.length
                  ? new Set()
                  : new Set(hdCandidates.map(s => s.id))
              )
            }
          >
            {hdSelectedIds.size === hdCandidates.length && hdCandidates.length > 0 ? '取消全选' : '全选'}
          </Button>
          <Button
            size="sm"
            className="h-7 text-xs"
            disabled={hdSelectedIds.size === 0 || hdBusy}
            onClick={() => handleHdRegenerate([...hdSelectedIds])}
          >
            {hdBusy ? (
              <>
                <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                重生成中{hdRegenProgress ? ` (${hdRegenProgress.current}/${hdRegenProgress.total})` : ''}...
              </>
            ) : (
              <>
                <Wand2 className="h-3 w-3 mr-1" />
                重生成 2K ({hdSelectedIds.size})
              </>
            )}
          </Button>
          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={toggleHdSelectMode}>
            取消
          </Button>
        </div>
      )}

      {/* Image preview lightbox */}
      {previewImageUrl && (
        <ImagePreviewModal
          imageUrl={previewImageUrl}
          isOpen={true}
          onClose={() => setPreviewImageUrl(null)}
        />
      )}

      {/* New folder dialog */}
      <Dialog open={showNewFolderDialog} onOpenChange={setShowNewFolderDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>新建文件夹</DialogTitle>
          </DialogHeader>
          <Input
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="文件夹名称"
            onKeyDown={(e) => e.key === "Enter" && handleCreateFolder()}
            autoFocus
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowNewFolderDialog(false)}>
              取消
            </Button>
            <Button onClick={handleCreateFolder}>创建</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rename folder dialog */}
      <Dialog open={!!renamingFolder} onOpenChange={(open) => !open && setRenamingFolder(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重命名文件夹</DialogTitle>
          </DialogHeader>
          <Input
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            placeholder="文件夹名称"
            onKeyDown={(e) => e.key === "Enter" && handleRenameFolder()}
            autoFocus
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenamingFolder(null)}>
              取消
            </Button>
            <Button onClick={handleRenameFolder}>保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// Scene Card Component
function SceneCard({
  scene,
  isSelected,
  viewMode,
  onClick,
  depth = 0,
  childCount = 0,
  isExpanded = false,
  hasChildren = false,
  onToggleExpand,
  onImagePreview,
  generatingTask,
  hdSelectMode = false,
  hdEligible = false,
  hdSelected = false,
  hdRegenStatus,
  hdRegenerated = false,
  onHdRegenerate,
}: {
  scene: Scene;
  isSelected: boolean;
  viewMode: ViewMode;
  onClick: () => void;
  depth?: number;         // 嵌套层级
  childCount?: number;    // 子场景数量
  isExpanded?: boolean;   // 是否展开
  hasChildren?: boolean;  // 是否有子场景
  onToggleExpand?: () => void;
  onImagePreview?: (url: string) => void;
  generatingTask?: { status: string; progress: number; message?: string };
  hdSelectMode?: boolean;                           // 2K 高清化勾选模式
  hdEligible?: boolean;                             // 是否可勾选重生成（视角子场景且有图）
  hdSelected?: boolean;                             // 是否已勾选
  hdRegenStatus?: 'generating' | 'done' | 'error';  // 2K 重生成状态
  hdRegenerated?: boolean;                          // 是否已完成 2K 重生成
  onHdRegenerate?: () => void;                      // 单个 2K 重生成
}) {
  const timeLabel = TIME_PRESETS.find(t => t.id === scene.time)?.label || scene.time;
  const atmosphereLabel = ATMOSPHERE_PRESETS.find(a => a.id === scene.atmosphere)?.label || scene.atmosphere;
  const isVariant = scene.isViewpointVariant;
  // Use referenceImage first, fall back to contactSheetImage for parent scenes
  const displayImage = scene.referenceImage || (scene as any).contactSheetImage || undefined;
  const resolvedImage = useResolvedImageUrl(displayImage);
  
  // 根据层级计算缩进
  const indentStyle = { marginLeft: `${depth * 20}px` };

  if (viewMode === "grid") {
    return (
      <div
        style={indentStyle}
        className={cn(
          "rounded-md border cursor-pointer transition-all p-2",
          "hover:border-foreground/30",
          isSelected && "border-primary ring-1 ring-primary",
          hdSelectMode && hdEligible && hdSelected && "border-primary ring-1 ring-primary",
          depth > 0 && "border-dashed border-muted-foreground/50"
        )}
        onClick={onClick}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (hasChildren) {
            onToggleExpand?.();
          }
        }}
      >
        <div
          className={cn(
            "aspect-video rounded bg-muted flex items-center justify-center overflow-hidden mb-2 relative",
            hasChildren ? "cursor-pointer" : "cursor-zoom-in"
          )}
          title={hasChildren ? (isExpanded ? "双击收起子场景" : "双击展开子场景") : "双击查看大图"}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (hasChildren) {
              // 有子场景时，双击展开/收起而非打开预览
              onToggleExpand?.();
            } else {
              if (resolvedImage) onImagePreview?.(resolvedImage);
            }
          }}
        >
          {displayImage ? (
            <img 
              src={resolvedImage || ''} 
              alt={scene.name}
              className="w-full h-full object-contain"
            />
          ) : (
            <MapPin className="h-8 w-8 text-muted-foreground" />
          )}
          {/* 逐视角生图结局角标：失败时退回切割小图，必须让用户看得见 */}
          {!isVariant && scene.hdGeneration && scene.hdGeneration.status !== 'ok' && (
            <div
              className={cn(
                "absolute top-1 left-1 z-10 max-w-[calc(100%-0.5rem)] truncate rounded px-1 py-0.5 text-[8px] font-medium text-white",
                scene.hdGeneration.status === 'failed' ? "bg-red-500"
                  : scene.hdGeneration.status === 'partial' ? "bg-amber-500" : "bg-zinc-500"
              )}
              title={scene.hdGeneration.message}
            >
              {scene.hdGeneration.status === 'failed' ? '⚠ 逐视角失败'
                : scene.hdGeneration.status === 'partial' ? '⚠ 逐视角部分失败' : '切割模式'}
            </div>
          )}
          {!isVariant && scene.hdGeneration?.status === 'ok' && (
            <div
              className="absolute top-1 left-1 z-10 rounded bg-green-600 px-1 py-0.5 text-[8px] font-medium text-white"
              title={scene.hdGeneration.message}
            >
              {scene.hdGeneration.message}
            </div>
          )}
          {/* 联合图生成中遮罩 */}
          {generatingTask && generatingTask.status !== 'done' && (
            <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center gap-1 z-10">
              {generatingTask.status === 'error' ? (
                <span className="text-red-400 text-[10px]">❌ 失败</span>
              ) : (
                <>
                  <Loader2 className="h-6 w-6 text-white animate-spin" />
                  <span className="text-white text-[10px]">{generatingTask.message || '生成中...'}</span>
                  <div className="w-3/4 h-1 bg-white/30 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-primary rounded-full transition-all duration-300"
                      style={{ width: `${generatingTask.progress}%` }}
                    />
                  </div>
                </>
              )}
            </div>
          )}
          {/* 2K 重生成中遮罩 */}
          {hdRegenStatus === 'generating' && (
            <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center gap-1 z-10">
              <Loader2 className="h-6 w-6 text-white animate-spin" />
              <span className="text-white text-[10px]">2K 重生成中...</span>
            </div>
          )}
          {/* 勾选框（高清化模式，仅视角子场景） */}
          {hdSelectMode && hdEligible && (
            <button
              className={cn(
                "absolute top-1 right-1 z-10 rounded p-0.5 bg-black/50 text-white transition-colors hover:bg-black/70",
                hdSelected && "bg-primary text-primary-foreground"
              )}
              title={hdSelected ? "取消选择" : "选择进行 2K 重生成"}
              onClick={(e) => { e.stopPropagation(); onClick(); }}
            >
              {hdSelected ? <CheckSquare className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
            </button>
          )}
          {/* 2K 重生成状态角标 */}
          {hdRegenStatus === 'done' && hdRegenerated && (
            <div className="absolute bottom-1 left-1 z-10 bg-green-500 text-white text-[8px] px-1 py-0.5 rounded font-medium">
              2K
            </div>
          )}
          {hdRegenStatus === 'error' && (
            <button
              className="absolute bottom-1 left-1 z-10 bg-red-500 hover:bg-red-600 text-white text-[8px] px-1 py-0.5 rounded font-medium"
              title="重生成失败，点击重试"
              onClick={(e) => { e.stopPropagation(); onHdRegenerate?.(); }}
            >
              失败·重试
            </button>
          )}
          {/* 单个 2K 重生成按钮 */}
          {!hdSelectMode && hdEligible && depth > 0 && (
            <button
              className="absolute bottom-1 right-1 z-10 bg-black/60 hover:bg-black/80 text-white rounded p-1 transition-colors disabled:opacity-60"
              title="重新生成为 2K 高清"
              disabled={hdRegenStatus === 'generating'}
              onClick={(e) => { e.stopPropagation(); onHdRegenerate?.(); }}
            >
              {hdRegenStatus === 'generating' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Wand2 className="h-3 w-3" />
              )}
            </button>
          )}
          {/* 子场景标识 */}
          {depth > 0 && (
            <div className="absolute top-1 left-1 bg-blue-500 text-white text-[8px] px-1 py-0.5 rounded">
              {scene.viewpointName || '视角'}
            </div>
          )}
          {/* 显示子场景数量 + 展开/收起指示 */}
          {hasChildren && (
            <div
              className={cn(
                "absolute top-1 right-1 px-1.5 py-0.5 rounded text-white text-[8px] flex items-center gap-0.5 cursor-pointer",
                isExpanded ? "bg-primary" : "bg-green-500"
              )}
              onClick={(e) => {
                e.stopPropagation();
                onToggleExpand?.();
              }}
              title={isExpanded ? "收起子场景" : "展开子场景"}
            >
              {isExpanded ? (
                <ChevronDown className="h-2.5 w-2.5" />
              ) : (
                <ChevronRight className="h-2.5 w-2.5" />
              )}
              {childCount} 个
            </div>
          )}
          {/* 父场景预览按钮（有子场景时双击展开，预览通过此按钮） */}
          {hasChildren && resolvedImage && (
            <div
              className="absolute bottom-1 right-1 bg-black/60 hover:bg-black/80 text-white rounded p-0.5 cursor-pointer transition-colors"
              title="预览大图"
              onClick={(e) => {
                e.stopPropagation();
                onImagePreview?.(resolvedImage);
              }}
            >
              <Eye className="h-3 w-3" />
            </div>
          )}
        </div>
        <div>
          <p className="text-sm font-medium truncate">
            {depth > 0 ? `└ ${scene.viewpointName || scene.name}` : scene.name}
          </p>
          <div className="flex items-center gap-1 mt-1">
            {depth === 0 ? (
              <>
                <span className="text-[10px] bg-muted px-1 py-0.5 rounded flex items-center gap-0.5">
                  <Sun className="h-2.5 w-2.5" />
                  {timeLabel}
                </span>
                <span className="text-[10px] bg-muted px-1 py-0.5 rounded flex items-center gap-0.5">
                  <Wind className="h-2.5 w-2.5" />
                  {atmosphereLabel}
                </span>
              </>
            ) : (
              <span className="text-[10px] bg-blue-100 text-blue-700 px-1 py-0.5 rounded">
                {scene.viewpointName || '视角'}
              </span>
            )}
          </div>
        </div>
      </div>
    );
  }

  // List view
  return (
    <div
      style={indentStyle}
      className={cn(
        "rounded-md border cursor-pointer transition-all p-2 flex items-center gap-2",
        "hover:border-foreground/30",
        isSelected && "border-primary ring-1 ring-primary",
        hdSelectMode && hdEligible && hdSelected && "border-primary ring-1 ring-primary",
        depth > 0 && "border-dashed border-muted-foreground/50"
      )}
      onClick={onClick}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (hasChildren) {
          onToggleExpand?.();
        }
      }}
    >
      {/* 展开/收起指示器 */}
      {hasChildren ? (
        <ChevronRight className={cn(
          "h-4 w-4 transition-transform text-muted-foreground flex-shrink-0",
          isExpanded && "rotate-90"
        )} />
      ) : (
        <div className="w-4" /> // 占位
      )}

      {/* 勾选框（高清化模式） */}
      {hdSelectMode && hdEligible && (
        <button
          className={cn(
            "rounded p-0.5 text-muted-foreground flex-shrink-0 hover:text-foreground",
            hdSelected && "text-primary"
          )}
          title={hdSelected ? "取消选择" : "选择进行 2K 重生成"}
          onClick={(e) => { e.stopPropagation(); onClick(); }}
        >
          {hdSelected ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />}
        </button>
      )}
      
      <div className="w-16 h-10 rounded bg-muted flex items-center justify-center overflow-hidden flex-shrink-0 relative">
        {displayImage ? (
          <img 
            src={resolvedImage || ''} 
            alt={scene.name}
            className="w-full h-full object-cover"
          />
        ) : (
          <MapPin className="h-4 w-4 text-muted-foreground" />
        )}
        {/* 列表视图生成中遮罩 */}
        {generatingTask && generatingTask.status !== 'done' && generatingTask.status !== 'error' && (
          <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
            <Loader2 className="h-4 w-4 text-white animate-spin" />
          </div>
        )}
        {/* 2K 重生成中遮罩 */}
        {hdRegenStatus === 'generating' && (
          <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
            <Loader2 className="h-4 w-4 text-white animate-spin" />
          </div>
        )}
        {depth > 0 && (
          <div className="absolute top-0 left-0 bg-blue-500 text-white text-[6px] px-0.5 rounded-br">
            视角
          </div>
        )}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium truncate">
          {depth > 0 ? `└ ${scene.viewpointName || scene.name}` : scene.name}
        </p>
        {generatingTask && generatingTask.status !== 'done' ? (
          <p className="text-xs text-amber-500 truncate flex items-center gap-1">
            <Loader2 className="h-3 w-3 animate-spin" />
            {generatingTask.message || '生成中...'}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground truncate">
            {depth > 0 ? `🎯 ${scene.viewpointName || '视角'}` : `📍 ${scene.location}`}
          </p>
        )}
      </div>
      <div className="flex items-center gap-1 text-[10px] flex-shrink-0">
        {depth === 0 ? (
          <>
            <span className="bg-muted px-1 py-0.5 rounded">{timeLabel}</span>
            {hasChildren && (
              <span className="bg-green-100 text-green-700 px-1 py-0.5 rounded">{childCount} 个</span>
            )}
          </>
        ) : (
          <span className="bg-blue-100 text-blue-700 px-1 py-0.5 rounded">视角</span>
        )}
        {hdRegenStatus === 'done' && hdRegenerated && (
          <span className="bg-green-500 text-white px-1 py-0.5 rounded font-medium">2K</span>
        )}
        {hdRegenStatus === 'error' && (
          <button
            className="bg-red-500 hover:bg-red-600 text-white px-1 py-0.5 rounded font-medium"
            title="重生成失败，点击重试"
            onClick={(e) => { e.stopPropagation(); onHdRegenerate?.(); }}
          >
            失败·重试
          </button>
        )}
        {!hdSelectMode && hdEligible && depth > 0 && (
          <button
            className="text-muted-foreground hover:text-foreground disabled:opacity-60"
            title="重新生成为 2K 高清"
            disabled={hdRegenStatus === 'generating'}
            onClick={(e) => { e.stopPropagation(); onHdRegenerate?.(); }}
          >
            {hdRegenStatus === 'generating' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Wand2 className="h-3.5 w-3.5" />
            )}
          </button>
        )}
      </div>
    </div>
  );
}

// Folder context menu
function FolderContextMenu({
  folder,
  children,
  onRename,
  onDelete,
}: {
  folder: SceneFolder;
  children: React.ReactNode;
  onRename: () => void;
  onDelete: () => void;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={onRename}>
          <Pencil className="h-4 w-4 mr-2" />
          重命名
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem className="text-destructive" onClick={onDelete}>
          <Trash2 className="h-4 w-4 mr-2" />
          删除文件夹
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

// Scene context menu
function SceneContextMenu({
  scene,
  children,
  folders,
  onDelete,
  onMove,
  onRegenerateContactSheet,
}: {
  scene: Scene;
  children: React.ReactNode;
  folders: SceneFolder[];
  onDelete: () => void;
  onMove: (folderId: string | null) => void;
  /** 重新生成联合图（仅父场景提供） */
  onRegenerateContactSheet?: () => void;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        {onRegenerateContactSheet && (
          <ContextMenuItem onClick={onRegenerateContactSheet}>
            <Wand2 className="h-4 w-4 mr-2" />
            重新生成联合图
          </ContextMenuItem>
        )}
        {onRegenerateContactSheet && <ContextMenuSeparator />}
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <FolderInput className="h-4 w-4 mr-2" />
            移动到
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <ContextMenuItem onClick={() => onMove(null)}>
              <Home className="h-4 w-4 mr-2" />
              根目录
            </ContextMenuItem>
            {folders.map((f) => (
              <ContextMenuItem key={f.id} onClick={() => onMove(f.id)}>
                <Folder className="h-4 w-4 mr-2" />
                {f.name}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSeparator />
        <ContextMenuItem className="text-destructive" onClick={onDelete}>
          <Trash2 className="h-4 w-4 mr-2" />
          删除场景
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
