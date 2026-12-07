// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * RelationCanvasView — 资产-分镜关系画布（方案 A）
 *
 * 兼具无限画布的自由视野（拖拽平移 + 滚轮缩放）与结构化分镜墙的清晰秩序：
 * - 左翼：角色（含衣橱/阶段造型）、场景（含多视角）、道具缩略卡
 * - 右翼：导演台 / H3 镜头故事板墙（16:9 首尾帧 + 视频状态 + 已绑资产胶囊）
 * - 连线层：精准 SVG 贝塞尔连线，默认聚焦高亮（零面条图），可切全局连线
 * - 交互：直接把任意角色造型/场景视角/道具卡片拖到镜头卡片上即完成绑定，双击镜头直达精修台
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Clapperboard,
  Download,
  ExternalLink,
  Eye,
  Film,
  GripVertical,
  Layers,
  Link2,
  MapPin,
  Package,
  Play,
  RotateCcw,
  Shell,
  Users,
  Video,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LocalImage } from "@/components/ui/local-image";
import { cn } from "@/lib/utils";
import { useProjectStore } from "@/stores/project-store";
import { useAppSettingsStore } from "@/stores/app-settings-store";
import { useCharacterLibraryStore } from "@/stores/character-library-store";
import { useSceneStore } from "@/stores/scene-store";
import { usePropsLibraryStore } from "@/stores/props-library-store";
import { useActiveDirectorProject, useDirectorStore } from "@/stores/director-store";
import { useH3Shots, useH3Store } from "@/stores/h3-store";
import { useMediaPanelStore } from "@/stores/media-panel-store";
import { useActiveScriptProject } from "@/stores/script-store";
import { syncScriptToDirectorStore } from "@/lib/workflow/script-sync";
import {
  buildRelationGraph,
  computeDropBindingPatch,
  type CanvasAssetNode,
  type CanvasShotBoundTag,
  type CanvasShotNode,
  type DropAssetPayload,
  type RelationSourceMode,
} from "@/lib/workflow/relation-graph";

const DRAG_MIME = "application/x-moyin-canvas-asset";

interface EdgeCoords {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: 'character' | 'scene' | 'prop';
  highlighted: boolean;
}

function edgeColor(kind: 'character' | 'scene' | 'prop'): string {
  if (kind === 'character') return '#38bdf8'; // sky-400
  if (kind === 'scene') return '#f59e0b'; // amber-500
  return '#a855f7'; // purple-500
}

export function RelationCanvasView() {
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const resourceSharing = useAppSettingsStore((s) => s.resourceSharing);
  const allCharacters = useCharacterLibraryStore((s) => s.characters);
  const allScenes = useSceneStore((s) => s.scenes);
  const allProps = usePropsLibraryStore((s) => s.items);

  const directorProject = useActiveDirectorProject();
  const {
    setActiveProjectId: setDirectorProjectId,
    ensureProject: ensureDirectorProject,
    updateSplitSceneCharacters,
    updateSplitSceneCharacterVariationMap,
    updateSplitSceneReference,
  } = useDirectorStore();

  const h3Shots = useH3Shots();
  const {
    setActiveProjectId: setH3ProjectId,
    ensureProject: ensureH3Project,
    updateShot: updateH3Shot,
    setEditingShotId: setH3EditingShotId,
  } = useH3Store();

  const scriptProject = useActiveScriptProject();
  const { setActiveTab, activeEpisodeIndex } = useMediaPanelStore();

  // Sync project IDs to director & H3 stores
  useEffect(() => {
    if (!activeProjectId) return;
    setDirectorProjectId(activeProjectId);
    ensureDirectorProject(activeProjectId);
    setH3ProjectId(activeProjectId);
    ensureH3Project(activeProjectId);
  }, [activeProjectId, setDirectorProjectId, ensureDirectorProject, setH3ProjectId, ensureH3Project]);

  const directorScenes = directorProject?.splitScenes || [];

  // Default source mode: prefer whichever has data (H3 if director is empty)
  const [sourceMode, setSourceMode] = useState<RelationSourceMode>(() =>
    h3Shots.length > 0 && directorScenes.length === 0 ? 'h3' : 'director'
  );
  const [showAllEdges, setShowAllEdges] = useState(false);
  const [onlyUnlinked, setOnlyUnlinked] = useState(false);
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const [hoveredNodeKey, setHoveredNodeKey] = useState<string | null>(null);
  const [draggingAsset, setDraggingAsset] = useState<DropAssetPayload | null>(null);
  const [dropTargetShotKey, setDropTargetShotKey] = useState<string | null>(null);
  const [videoPreviewShot, setVideoPreviewShot] = useState<CanvasShotNode | null>(null);

  // Pan & Zoom state
  const [zoom, setZoom] = useState(0.95);
  const [pan, setPan] = useState({ x: 24, y: 24 });
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  // DOM anchor refs for exact SVG bezier curves inside the transformed canvas
  const canvasInnerRef = useRef<HTMLDivElement>(null);
  const assetRefs = useRef<Map<string, HTMLElement>>(new Map());
  const shotRefs = useRef<Map<string, HTMLElement>>(new Map());
  const [edgeCoords, setEdgeCoords] = useState<EdgeCoords[]>([]);
  const [svgSize, setSvgSize] = useState({ width: 1600, height: 1000 });

  const projectCharacters = useMemo(
    () =>
      resourceSharing.shareCharacters
        ? allCharacters
        : activeProjectId
          ? allCharacters.filter((c) => c.projectId === activeProjectId)
          : [],
    [allCharacters, resourceSharing.shareCharacters, activeProjectId]
  );

  const projectScenes = useMemo(
    () =>
      resourceSharing.shareScenes
        ? allScenes
        : activeProjectId
          ? allScenes.filter((s) => s.projectId === activeProjectId)
          : [],
    [allScenes, resourceSharing.shareScenes, activeProjectId]
  );

  const graph = useMemo(
    () =>
      buildRelationGraph({
        sourceMode,
        characters: projectCharacters,
        scenes: projectScenes,
        props: allProps,
        directorScenes,
        h3Shots,
      }),
    [sourceMode, projectCharacters, projectScenes, allProps, directorScenes, h3Shots]
  );

  const visibleShots = useMemo(
    () => (onlyUnlinked ? graph.shots.filter((s) => s.boundTags.length === 0) : graph.shots),
    [graph.shots, onlyUnlinked]
  );

  // Active focus key (hover takes live preview priority, click locks selection)
  const focusKey = hoveredNodeKey || selectedNodeKey;

  const { activeEdgeIds, connectedKeys } = useMemo(() => {
    const eIds = new Set<string>();
    const keys = new Set<string>();
    if (!focusKey) return { activeEdgeIds: eIds, connectedKeys: keys };

    keys.add(focusKey);
    for (const edge of graph.edges) {
      const matches =
        edge.assetKey === focusKey ||
        edge.parentAssetKey === focusKey ||
        edge.shotKey === focusKey;
      if (matches) {
        eIds.add(edge.id);
        keys.add(edge.assetKey);
        if (edge.parentAssetKey) keys.add(edge.parentAssetKey);
        keys.add(edge.shotKey);
      }
    }
    return { activeEdgeIds: eIds, connectedKeys: keys };
  }, [focusKey, graph.edges]);

  // Recalculate SVG edge coordinates inside canvasInnerRef (unaffected by pan/zoom drift!)
  const recomputeEdges = useCallback(() => {
    const container = canvasInnerRef.current;
    if (!container) return;
    const containerRect = container.getBoundingClientRect();
    const scale = zoom || 1;

    setSvgSize({
      width: Math.max(container.scrollWidth, 1200),
      height: Math.max(container.scrollHeight, 800),
    });

    const coords: EdgeCoords[] = [];
    for (const edge of graph.edges) {
      const highlighted = activeEdgeIds.has(edge.id);
      if (!showAllEdges && !highlighted) continue;

      const assetEl =
        assetRefs.current.get(edge.assetKey) ||
        (edge.parentAssetKey ? assetRefs.current.get(edge.parentAssetKey) : undefined);
      const shotEl = shotRefs.current.get(edge.shotKey);
      if (!assetEl || !shotEl) continue;

      const aRect = assetEl.getBoundingClientRect();
      const sRect = shotEl.getBoundingClientRect();

      const x1 = (aRect.right - containerRect.left) / scale;
      const y1 = (aRect.top + aRect.height / 2 - containerRect.top) / scale;
      const x2 = (sRect.left - containerRect.left) / scale;
      const y2 = (sRect.top + sRect.height / 2 - containerRect.top) / scale;

      coords.push({ id: edge.id, x1, y1, x2, y2, kind: edge.kind, highlighted });
    }
    setEdgeCoords(coords);
  }, [graph.edges, activeEdgeIds, showAllEdges, zoom]);

  useLayoutEffect(() => {
    const raf = requestAnimationFrame(recomputeEdges);
    return () => cancelAnimationFrame(raf);
  }, [recomputeEdges, visibleShots, projectCharacters, projectScenes]);

  useEffect(() => {
    const onResize = () => recomputeEdges();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [recomputeEdges]);

  // Apply drag-and-drop binding to real store (Director or H3)
  const handleDropAssetOnShot = useCallback(
    (shot: CanvasShotNode, payload: DropAssetPayload) => {
      if (shot.source === 'director') {
        const sceneId = Number(shot.rawId);
        const target = directorScenes.find((s) => s.id === sceneId);
        if (!target) return;

        if (payload.kind === 'prop') {
          toast.info('道具绑定目前在 H3 镜头模式下生效，可切至「H3 镜头」视图绑定');
          return;
        }

        const patch = computeDropBindingPatch(
          {
            characterIds: target.characterIds,
            characterVariationMap: target.characterVariationMap,
            sceneLibraryId: target.sceneLibraryId,
            viewpointId: target.viewpointId,
          },
          payload
        );

        if (patch.characterIds) {
          updateSplitSceneCharacters(sceneId, patch.characterIds);
          updateSplitSceneCharacterVariationMap(sceneId, patch.characterVariationMap || {});
        }
        if (payload.kind === 'scene' || payload.kind === 'scene-viewpoint') {
          const matchedScene = projectScenes.find(
            (s) =>
              (payload.viewpointId && s.parentSceneId === payload.sceneLibraryId && (s.viewpointId === payload.viewpointId || s.id === payload.viewpointId)) ||
              s.id === payload.sceneLibraryId
          );
          updateSplitSceneReference(
            sceneId,
            payload.sceneLibraryId,
            payload.viewpointId,
            matchedScene?.referenceImage || matchedScene?.referenceImageBase64
          );
        }
        toast.success(`已将「${payload.label}」绑定到 #${shot.index + 1} ${shot.name}`);
      } else {
        const shotId = String(shot.rawId);
        const target = h3Shots.find((s) => s.id === shotId);
        if (!target) return;

        const patch = computeDropBindingPatch(
          {
            characterIds: target.characterIds,
            characterVariationMap: target.characterVariationMap,
            sceneLibraryId: target.sceneLibraryId,
            viewpointId: target.viewpointId,
            propIds: target.propIds,
          },
          payload
        );
        updateH3Shot(shotId, patch);
        toast.success(`已将「${payload.label}」绑定到 H3 #${shot.index + 1} ${shot.name}`);
      }
    },
    [
      directorScenes,
      h3Shots,
      projectScenes,
      updateSplitSceneCharacters,
      updateSplitSceneCharacterVariationMap,
      updateSplitSceneReference,
      updateH3Shot,
    ]
  );

  // Unbind a tag directly from a shot card
  const handleUnbindTag = useCallback(
    (shot: CanvasShotNode, tag: CanvasShotBoundTag) => {
      if (shot.source === 'director') {
        const sceneId = Number(shot.rawId);
        const target = directorScenes.find((s) => s.id === sceneId);
        if (!target) return;
        if ((tag.kind === 'character' || tag.kind === 'character-variation') && tag.characterId) {
          const nextIds = (target.characterIds || []).filter((id) => id !== tag.characterId);
          const nextMap = { ...(target.characterVariationMap || {}) };
          delete nextMap[tag.characterId];
          updateSplitSceneCharacters(sceneId, nextIds);
          updateSplitSceneCharacterVariationMap(sceneId, nextMap);
        } else if (tag.kind === 'scene' || tag.kind === 'scene-viewpoint') {
          updateSplitSceneReference(sceneId, undefined, undefined, undefined);
        }
      } else {
        const shotId = String(shot.rawId);
        const target = h3Shots.find((s) => s.id === shotId);
        if (!target) return;
        if ((tag.kind === 'character' || tag.kind === 'character-variation') && tag.characterId) {
          const nextIds = (target.characterIds || []).filter((id) => id !== tag.characterId);
          const nextMap = { ...(target.characterVariationMap || {}) };
          delete nextMap[tag.characterId];
          updateH3Shot(shotId, {
            characterIds: nextIds,
            characterVariationMap: Object.keys(nextMap).length > 0 ? nextMap : undefined,
          });
        } else if (tag.kind === 'scene' || tag.kind === 'scene-viewpoint') {
          updateH3Shot(shotId, { sceneLibraryId: undefined, viewpointId: undefined, subViewId: undefined });
        } else if (tag.kind === 'prop' && tag.propId) {
          updateH3Shot(shotId, { propIds: (target.propIds || []).filter((id) => id !== tag.propId) });
        }
      }
      toast.info(`已解绑「${tag.label}」`);
    },
    [
      directorScenes,
      h3Shots,
      updateSplitSceneCharacters,
      updateSplitSceneCharacterVariationMap,
      updateSplitSceneReference,
      updateH3Shot,
    ]
  );

  // Double-click shot → jump directly to workbench
  const handleOpenShotInWorkbench = (shot: CanvasShotNode) => {
    if (shot.source === 'h3') {
      setH3EditingShotId(String(shot.rawId));
      setActiveTab('h3studio');
    } else {
      setActiveTab('director');
    }
  };

  // Canvas Pan & Zoom handlers
  const handleViewportMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    // Only pan when dragging background (not clicking buttons/cards)
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('[data-canvas-card="true"]')) return;
    setIsPanning(true);
    panStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
  };

  const handleViewportMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isPanning || !panStartRef.current) return;
    const dx = e.clientX - panStartRef.current.x;
    const dy = e.clientY - panStartRef.current.y;
    setPan({ x: panStartRef.current.panX + dx, y: panStartRef.current.panY + dy });
  };

  const handleViewportMouseUp = () => {
    setIsPanning(false);
    panStartRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.08 : 0.08;
      setZoom((z) => Math.min(1.4, Math.max(0.55, Number((z + delta).toFixed(2)))));
    } else {
      setPan((prev) => ({ x: prev.x - e.deltaX * 0.8, y: prev.y - e.deltaY * 0.8 }));
    }
  };

  const resetViewport = () => {
    setZoom(0.95);
    setPan({ x: 24, y: 24 });
  };

  const scriptShotCount = scriptProject?.shots?.length || 0;
  const handleQuickSyncScript = () => {
    if (!activeProjectId) return;
    const res = syncScriptToDirectorStore(activeProjectId, activeEpisodeIndex);
    if (res.addedCount > 0) {
      setSourceMode('director');
      toast.success(`已同步 ${res.addedCount} 个剧本分镜到关系画布`);
    } else {
      toast.info('当前剧本暂无分镜，请先前往「剧本」解析');
    }
  };

  const startDrag = (e: React.DragEvent, payload: DropAssetPayload) => {
    e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'copy';
    setDraggingAsset(payload);
  };

  const endDrag = () => {
    setDraggingAsset(null);
    setDropTargetShotKey(null);
  };

  const renderAssetCard = (node: CanvasAssetNode, isChild = false) => {
    const isSelected = selectedNodeKey === node.key;
    const isConnected = connectedKeys.has(node.key);
    const dimmed = Boolean(focusKey && !isConnected);
    const payload: DropAssetPayload = {
      kind: node.kind,
      characterId: node.characterId,
      variationId: node.variationId,
      sceneLibraryId: node.sceneLibraryId,
      viewpointId: node.viewpointId,
      propId: node.propId,
      label: node.label,
    };

    const dotClass =
      node.kind === 'character' || node.kind === 'character-variation'
        ? 'bg-sky-400'
        : node.kind === 'scene' || node.kind === 'scene-viewpoint'
          ? 'bg-amber-500'
          : 'bg-purple-500';

    return (
      <div
        key={node.key}
        ref={(el) => {
          if (el) assetRefs.current.set(node.key, el);
          else assetRefs.current.delete(node.key);
        }}
        data-canvas-card="true"
        draggable
        onDragStart={(e) => startDrag(e, payload)}
        onDragEnd={endDrag}
        onMouseEnter={() => setHoveredNodeKey(node.key)}
        onMouseLeave={() => setHoveredNodeKey((k) => (k === node.key ? null : k))}
        onClick={(e) => {
          e.stopPropagation();
          setSelectedNodeKey((prev) => (prev === node.key ? null : node.key));
        }}
        className={cn(
          "relative flex items-center gap-2 rounded-lg border bg-card/95 backdrop-blur-sm cursor-grab active:cursor-grabbing transition-all select-none",
          isChild ? "ml-4 p-1.5" : "p-2",
          isSelected
            ? "border-primary ring-2 ring-primary/30 shadow-md"
            : isConnected
              ? "border-primary/60 shadow-sm"
              : "border-border hover:border-primary/40",
          dimmed && "opacity-35"
        )}
        title="点击高亮关联镜头；拖拽到右侧镜头卡片上即可绑定"
      >
        <GripVertical className="h-3.5 w-3.5 text-muted-foreground/40 shrink-0" />
        <div
          className={cn(
            "rounded overflow-hidden bg-muted shrink-0 border border-border/60 flex items-center justify-center",
            node.kind === 'scene' || node.kind === 'scene-viewpoint'
              ? isChild ? "w-12 h-7" : "w-14 h-9"
              : isChild ? "w-8 h-8" : "w-10 h-10"
          )}
        >
          {node.imageUrl ? (
            <LocalImage src={node.imageUrl} alt={node.label} className="w-full h-full object-cover" />
          ) : (
            <Video className="h-3.5 w-3.5 text-muted-foreground/40" />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-xs font-medium truncate text-foreground">{node.label}</div>
          {node.subLabel && (
            <div className="text-[10px] text-muted-foreground truncate">{node.subLabel}</div>
          )}
        </div>
        <Badge
          variant={node.usageCount > 0 ? "secondary" : "outline"}
          className="text-[10px] font-mono h-4 px-1.5 shrink-0"
        >
          ×{node.usageCount}
        </Badge>
        {/* Right Connection Anchor Dot */}
        <span
          className={cn(
            "absolute -right-1.5 top-1/2 -translate-y-1/2 h-2.5 w-2.5 rounded-full ring-2 ring-background",
            dotClass
          )}
        />
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col bg-background overflow-hidden">
      {/* Top Canvas Toolbar */}
      <div className="h-11 px-3 border-b border-border bg-panel flex items-center justify-between gap-2 shrink-0 overflow-x-auto">
        {/* Left: Data Source Switch */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex items-center rounded-md border border-border bg-muted/50 p-0.5">
            <button
              onClick={() => { setSourceMode('director'); setSelectedNodeKey(null); }}
              className={cn(
                "flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium transition-colors",
                sourceMode === 'director'
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Clapperboard className="h-3.5 w-3.5" />
              <span>导演台分镜</span>
              <span className="text-[10px] font-mono text-muted-foreground">({directorScenes.length})</span>
            </button>
            <button
              onClick={() => { setSourceMode('h3'); setSelectedNodeKey(null); }}
              className={cn(
                "flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium transition-colors",
                sourceMode === 'h3'
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Shell className="h-3.5 w-3.5" />
              <span>H3 镜头</span>
              <span className="text-[10px] font-mono text-muted-foreground">({h3Shots.length})</span>
            </button>
          </div>

          <span className="hidden xl:inline text-[11px] text-muted-foreground">
            拖拽左侧资产到镜头即可绑定 · 双击镜头进精修
          </span>
        </div>

        {/* Center: Edge Mode + Filter */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => setShowAllEdges((v) => !v)}
            className={cn(
              "h-7 px-2.5 rounded-full border text-[11px] font-medium flex items-center gap-1 transition-colors",
              showAllEdges
                ? "border-primary/50 bg-primary/15 text-primary"
                : "border-border text-muted-foreground hover:text-foreground"
            )}
            title="切换显示全部连线或仅高亮当前选中/悬停项的连线"
          >
            <Link2 className="h-3 w-3" />
            {showAllEdges ? `全部连线 (${graph.totalBoundEdges})` : '聚焦连线'}
          </button>

          {graph.unlinkedShotCount > 0 && (
            <button
              onClick={() => setOnlyUnlinked((v) => !v)}
              className={cn(
                "h-7 px-2.5 rounded-full border text-[11px] font-medium transition-colors",
                onlyUnlinked
                  ? "border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-400"
                  : "border-border text-muted-foreground hover:text-foreground"
              )}
            >
              未绑定资产 ({graph.unlinkedShotCount})
            </button>
          )}

          {selectedNodeKey && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs gap-1 text-primary"
              onClick={() => setSelectedNodeKey(null)}
            >
              <X className="h-3 w-3" />取消聚焦
            </Button>
          )}
        </div>

        {/* Right: Zoom & Reset */}
        <div className="flex items-center gap-1 shrink-0">
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            onClick={() => setZoom((z) => Math.max(0.55, Number((z - 0.1).toFixed(2))))}
            title="缩小"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </Button>
          <span className="text-[11px] font-mono text-muted-foreground w-10 text-center">
            {Math.round(zoom * 100)}%
          </span>
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            onClick={() => setZoom((z) => Math.min(1.4, Number((z + 0.1).toFixed(2))))}
            title="放大"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </Button>
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={resetViewport} title="重置画布视野">
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Infinite Pan & Zoom Dot-Grid Viewport */}
      <div
        className={cn(
          "flex-1 relative overflow-hidden bg-zinc-950/[0.03] dark:bg-zinc-950/80",
          isPanning ? "cursor-grabbing" : "cursor-grab"
        )}
        style={{
          backgroundImage: 'radial-gradient(circle, rgba(148,163,184,0.22) 1px, transparent 1px)',
          backgroundSize: `${Math.round(22 * zoom)}px ${Math.round(22 * zoom)}px`,
          backgroundPosition: `${pan.x}px ${pan.y}px`,
        }}
        onMouseDown={handleViewportMouseDown}
        onMouseMove={handleViewportMouseMove}
        onMouseUp={handleViewportMouseUp}
        onMouseLeave={handleViewportMouseUp}
        onWheel={handleWheel}
        onClick={() => setSelectedNodeKey(null)}
      >
        {/* Dragging Floating Tip */}
        {draggingAsset && (
          <div className="pointer-events-none fixed bottom-5 left-1/2 -translate-x-1/2 z-40 rounded-full bg-primary text-primary-foreground px-4 py-1.5 text-xs font-medium shadow-xl flex items-center gap-2">
            <Link2 className="h-3.5 w-3.5" />
            正在拖放「{draggingAsset.label}」— 松手到任意镜头卡片上完成绑定
          </div>
        )}

        {/* Transformed Infinite Canvas Layer */}
        <div
          ref={canvasInnerRef}
          className="relative origin-top-left inline-flex items-start gap-24 p-6 pb-24"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          }}
        >
          {/* SVG Bezier Connection Layer (same coordinate space as cards!) */}
          <svg
            width={svgSize.width}
            height={svgSize.height}
            className="pointer-events-none absolute inset-0 overflow-visible z-10"
          >
            {edgeCoords.map((e) => {
              const dx = Math.max(60, Math.abs(e.x2 - e.x1) * 0.45);
              const d = `M ${e.x1} ${e.y1} C ${e.x1 + dx} ${e.y1}, ${e.x2 - dx} ${e.y2}, ${e.x2} ${e.y2}`;
              const color = edgeColor(e.kind);
              return (
                <path
                  key={e.id}
                  d={d}
                  fill="none"
                  stroke={color}
                  strokeWidth={e.highlighted ? 2.5 : 1.4}
                  strokeOpacity={e.highlighted ? 0.92 : 0.28}
                  strokeLinecap="round"
                />
              );
            })}
          </svg>

          {/* LEFT WING: Structured Asset Columns */}
          <div className="w-[300px] shrink-0 space-y-5 relative z-20">
            {/* Characters & Wardrobe Variations */}
            <div className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-semibold flex items-center gap-1.5 text-sky-600 dark:text-sky-400">
                  <Users className="h-3.5 w-3.5" />
                  角色与造型 ({graph.characterAssets.length})
                </span>
                <button
                  onClick={(e) => { e.stopPropagation(); setActiveTab('characters'); }}
                  className="text-[10px] text-muted-foreground hover:text-primary"
                >
                  管理 →
                </button>
              </div>
              {graph.characterAssets.length === 0 ? (
                <div className="rounded-lg border border-dashed p-3 text-center text-[11px] text-muted-foreground">
                  暂无角色资产
                </div>
              ) : (
                <div className="space-y-1.5">
                  {graph.characterAssets.map((charNode) => (
                    <div key={charNode.key} className="space-y-1">
                      {renderAssetCard(charNode, false)}
                      {charNode.children && charNode.children.length > 0 && (
                        <div className="space-y-1">
                          {charNode.children.map((vNode) => renderAssetCard(vNode, true))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Scenes & Viewpoints */}
            <div className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-semibold flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
                  <MapPin className="h-3.5 w-3.5" />
                  场景与视角 ({graph.sceneAssets.length})
                </span>
                <button
                  onClick={(e) => { e.stopPropagation(); setActiveTab('scenes'); }}
                  className="text-[10px] text-muted-foreground hover:text-primary"
                >
                  管理 →
                </button>
              </div>
              {graph.sceneAssets.length === 0 ? (
                <div className="rounded-lg border border-dashed p-3 text-center text-[11px] text-muted-foreground">
                  暂无场景资产
                </div>
              ) : (
                <div className="space-y-1.5">
                  {graph.sceneAssets.map((sceneNode) => (
                    <div key={sceneNode.key} className="space-y-1">
                      {renderAssetCard(sceneNode, false)}
                      {sceneNode.children && sceneNode.children.length > 0 && (
                        <div className="space-y-1">
                          {sceneNode.children.map((vpNode) => renderAssetCard(vpNode, true))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Props (when present) */}
            {graph.propAssets.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <span className="text-xs font-semibold flex items-center gap-1.5 text-purple-600 dark:text-purple-400">
                    <Package className="h-3.5 w-3.5" />
                    道具库 ({graph.propAssets.length})
                  </span>
                  <button
                    onClick={(e) => { e.stopPropagation(); setActiveTab('assets'); }}
                    className="text-[10px] text-muted-foreground hover:text-primary"
                  >
                    管理 →
                  </button>
                </div>
                <div className="space-y-1.5">
                  {graph.propAssets.map((propNode) => renderAssetCard(propNode, false))}
                </div>
              </div>
            )}
          </div>

          {/* RIGHT WING: Storyboard Shot Wall */}
          <div className="w-[920px] shrink-0 space-y-3 relative z-20">
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-semibold flex items-center gap-1.5 text-foreground">
                <Layers className="h-3.5 w-3.5 text-primary" />
                {sourceMode === 'director' ? '导演台分镜墙' : 'H3 镜头墙'} ({visibleShots.length})
              </span>
              <span className="text-[11px] text-muted-foreground">
                已建立 {graph.totalBoundEdges} 条资产关联
              </span>
            </div>

            {visibleShots.length === 0 ? (
              <div className="rounded-2xl border border-dashed bg-card/60 p-12 text-center space-y-3">
                <Film className="h-10 w-10 text-muted-foreground/30 mx-auto" />
                <p className="text-sm font-medium text-foreground/80">
                  {onlyUnlinked
                    ? '所有镜头都已绑定资产！'
                    : sourceMode === 'director'
                      ? '导演台暂无分镜'
                      : 'H3 工作台暂无镜头'}
                </p>
                {!onlyUnlinked && (
                  <div className="flex items-center justify-center gap-2 pt-1">
                    {sourceMode === 'director' && scriptShotCount > 0 && (
                      <Button size="sm" className="h-8 text-xs gap-1.5" onClick={handleQuickSyncScript}>
                        <Download className="h-3.5 w-3.5" />
                        一键同步剧本分镜 ({scriptShotCount})
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs"
                      onClick={() => setActiveTab(sourceMode === 'h3' ? 'h3studio' : 'director')}
                    >
                      前往{sourceMode === 'h3' ? 'H3 工作台' : '导演台'}
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-4">
                {visibleShots.map((shot) => {
                  const isSelected = selectedNodeKey === shot.key;
                  const isConnected = connectedKeys.has(shot.key);
                  const dimmed = Boolean(focusKey && !isConnected);
                  const isDropTarget = dropTargetShotKey === shot.key;

                  return (
                    <div
                      key={shot.key}
                      ref={(el) => {
                        if (el) shotRefs.current.set(shot.key, el);
                        else shotRefs.current.delete(shot.key);
                      }}
                      data-canvas-card="true"
                      onMouseEnter={() => setHoveredNodeKey(shot.key)}
                      onMouseLeave={() => setHoveredNodeKey((k) => (k === shot.key ? null : k))}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedNodeKey((prev) => (prev === shot.key ? null : shot.key));
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        handleOpenShotInWorkbench(shot);
                      }}
                      onDragOver={(e) => {
                        if (e.dataTransfer.types.includes(DRAG_MIME)) {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'copy';
                          if (dropTargetShotKey !== shot.key) setDropTargetShotKey(shot.key);
                        }
                      }}
                      onDragLeave={() => {
                        if (dropTargetShotKey === shot.key) setDropTargetShotKey(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDropTargetShotKey(null);
                        const raw = e.dataTransfer.getData(DRAG_MIME);
                        if (!raw) return;
                        try {
                          const payload = JSON.parse(raw) as DropAssetPayload;
                          handleDropAssetOnShot(shot, payload);
                        } catch {
                          // ignore malformed payload
                        }
                      }}
                      className={cn(
                        "relative rounded-xl border bg-card/95 backdrop-blur-sm overflow-hidden flex flex-col transition-all cursor-pointer",
                        isDropTarget
                          ? "border-primary border-dashed ring-2 ring-primary/50 scale-[1.02] shadow-xl"
                          : isSelected
                            ? "border-primary ring-2 ring-primary/30 shadow-lg"
                            : isConnected
                              ? "border-primary/60 shadow-md"
                              : "border-border hover:border-primary/40",
                        dimmed && "opacity-30"
                      )}
                    >
                      {/* Left Connection Anchor Dot */}
                      <span className="absolute -left-1.5 top-1/2 -translate-y-1/2 h-2.5 w-2.5 rounded-full bg-primary ring-2 ring-background z-10" />

                      {/* Drop Overlay */}
                      {isDropTarget && (
                        <div className="absolute inset-0 z-30 bg-primary/15 backdrop-blur-[1px] flex items-center justify-center">
                          <span className="rounded-full bg-primary text-primary-foreground px-3 py-1 text-xs font-semibold shadow-lg">
                            松手绑定到 #{shot.index + 1}
                          </span>
                        </div>
                      )}

                      {/* 16:9 Thumbnail */}
                      <div className="relative aspect-video bg-zinc-950/90 group overflow-hidden">
                        {shot.thumbnailUrl ? (
                          <LocalImage src={shot.thumbnailUrl} alt={shot.name} className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex flex-col items-center justify-center text-zinc-600 gap-1">
                            <Video className="h-6 w-6" />
                            <span className="text-[10px]">待生成首帧</span>
                          </div>
                        )}

                        <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-mono">
                          #{String(shot.index + 1).padStart(2, '0')} · {shot.duration}s
                        </span>

                        <span
                          className={cn(
                            "absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-full text-[10px] font-medium",
                            shot.hasVideo
                              ? "bg-emerald-500/90 text-white"
                              : shot.thumbnailUrl
                                ? "bg-sky-500/85 text-white"
                                : "bg-zinc-700/90 text-zinc-200"
                          )}
                        >
                          {shot.hasVideo ? '已出片' : shot.thumbnailUrl ? '有首帧' : '待生图'}
                        </span>

                        {/* Tail Frame PiP */}
                        {shot.tailThumbnailUrl && (
                          <div className="absolute bottom-1.5 right-1.5 w-12 aspect-video rounded overflow-hidden border border-white/40 shadow">
                            <LocalImage src={shot.tailThumbnailUrl} alt="尾帧" className="w-full h-full object-cover" />
                          </div>
                        )}

                        {/* Hover Actions: Play Video / Open Workbench */}
                        <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                          {shot.hasVideo && shot.videoUrl && (
                            <Button
                              size="sm"
                              variant="secondary"
                              className="h-7 px-2.5 text-[11px] gap-1"
                              onClick={(e) => {
                                e.stopPropagation();
                                setVideoPreviewShot(shot);
                              }}
                            >
                              <Play className="h-3 w-3" />播放
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="default"
                            className="h-7 px-2.5 text-[11px] gap-1"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenShotInWorkbench(shot);
                            }}
                          >
                            <ExternalLink className="h-3 w-3" />精修
                          </Button>
                        </div>
                      </div>

                      {/* Shot Meta + Bound Asset Pills */}
                      <div className="p-2.5 space-y-2 flex-1 flex flex-col">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold truncate">{shot.name}</span>
                        </div>
                        <p className="text-[11px] text-muted-foreground line-clamp-2 min-h-[2.4em]">
                          {shot.promptPreview || '暂无提示词'}
                        </p>

                        {/* Bound Asset Pills */}
                        <div className="pt-1 border-t border-border/60 flex flex-wrap gap-1 mt-auto">
                          {shot.boundTags.length === 0 ? (
                            <span className="text-[10px] text-muted-foreground/60 italic">
                              拖拽左侧角色/场景到此绑定
                            </span>
                          ) : (
                            shot.boundTags.map((tag) => (
                              <span
                                key={tag.assetKey}
                                className={cn(
                                  "group/tag inline-flex items-center gap-1 pl-1 pr-1.5 py-0.5 rounded-full text-[10px] border",
                                  tag.kind === 'character' || tag.kind === 'character-variation'
                                    ? "bg-sky-500/10 border-sky-500/30 text-sky-700 dark:text-sky-300"
                                    : tag.kind === 'scene' || tag.kind === 'scene-viewpoint'
                                      ? "bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300"
                                      : "bg-purple-500/10 border-purple-500/30 text-purple-700 dark:text-purple-300"
                                )}
                              >
                                {tag.imageUrl && (
                                  <LocalImage src={tag.imageUrl} alt="" className="h-3.5 w-3.5 rounded-full object-cover" />
                                )}
                                <span className="truncate max-w-[96px]">{tag.label}</span>
                                <button
                                  type="button"
                                  className="opacity-60 hover:opacity-100 hover:text-destructive ml-0.5"
                                  title="解除绑定"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleUnbindTag(shot, tag);
                                  }}
                                >
                                  <X className="h-2.5 w-2.5" />
                                </button>
                              </span>
                            ))
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Bottom-Right Legend & Hint */}
        <div className="pointer-events-none absolute bottom-3 right-3 z-30 rounded-lg border border-border/70 bg-panel/90 backdrop-blur-md px-3 py-1.5 flex items-center gap-3 text-[10px] text-muted-foreground shadow">
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-sky-400" />角色/造型</span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-500" />场景/视角</span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-purple-500" />道具</span>
          <span className="hidden sm:inline opacity-70">| 空白处拖拽平移 · ⌘/Ctrl+滚轮缩放</span>
        </div>
      </div>

      {/* Video Quick Preview Dialog */}
      <Dialog open={Boolean(videoPreviewShot)} onOpenChange={(o) => { if (!o) setVideoPreviewShot(null); }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle className="text-sm flex items-center gap-2">
              <Eye className="h-4 w-4 text-primary" />
              {videoPreviewShot ? `#${videoPreviewShot.index + 1} ${videoPreviewShot.name}` : ''}
            </DialogTitle>
          </DialogHeader>
          {videoPreviewShot?.videoUrl && (
            <video
              key={videoPreviewShot.videoUrl}
              src={videoPreviewShot.videoUrl}
              controls
              autoPlay
              playsInline
              className="w-full max-h-[70vh] rounded-lg bg-black"
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
