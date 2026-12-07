// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * H3 工作台 — 素材库选择器（分镜关联优先）
 *
 * 从 角色库 / 场景库 / 导演台分镜（首尾帧） 中选取图片。
 * 当镜头来自导演台分镜时，选择器读取该分镜的场景关联
 * （sceneLibraryId/viewpointId/subViewId 及尾帧对应字段）与角色关联
 * （characterIds/characterVariationMap），把关联素材置顶展示，
 * 其余素材放在后面的"全部"分组，避免素材变多后难以查找。
 */

import { useMemo, useState } from "react";
import { Check, ChevronRight, Clapperboard, Link2, MapPin, Users, Boxes } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { useResolvedImageUrl } from "@/hooks/use-resolved-image-url";
import { useCharacterLibraryStore } from "@/stores/character-library-store";
import { useSceneStore } from "@/stores/scene-store";
import { usePropsLibraryStore } from "@/stores/props-library-store";
import { useAppSettingsStore } from "@/stores/app-settings-store";
import { useProjectStore } from "@/stores/project-store";
import { useActiveDirectorProject, type SplitScene } from "@/stores/director-store";
import { isPublicHttpUrl } from "@/lib/h3/h3-asset-source";
import type { H3RefRole } from "@/stores/h3-store";

export interface PickedLibraryImage {
  dataUrl: string;
  /**
   * 公网 http(s) 地址（可选）。素材库里的图多为 local-image:// 本地文件，
   * 这类值不是公网地址，必须留空——生成时会就地转 base64 内联提交。
   */
  httpUrl?: string | null;
  fileName?: string;
  description?: string;
  /** 按来源自动推断的用途：角色库→character，场景库→scene，导演台帧→frame */
  role?: H3RefRole;
}

/** 分镜关联上下文：决定素材的置顶与打标 */
export interface H3PickerContext {
  /** 分镜引用的场景库条目 id（sceneLibraryId / viewpointId / subViewId，含尾帧侧） */
  sceneIds?: string[];
  /** 分镜关联的角色 id */
  characterIds?: string[];
  /** 角色 → 指定变体 id */
  variationMap?: Record<string, string>;
}

interface PickerItem {
  key: string;
  thumb: string;
  httpUrl?: string | null;
  fileName: string;
  description: string;
  label: string;
  /** 0=分镜直接引用；1=同族关联（父子视角/关联角色） */
  assoc?: 0 | 1;
  assocLabel?: string;
  /** 场景条目所属根场景（用于折叠分组） */
  rootId?: string;
  rootName?: string;
  /** 按来源推断的用途角色 */
  role?: H3RefRole;
}

interface H3LibraryPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** true=参考图多选；false=首帧/尾帧单选 */
  multiple: boolean;
  title?: string;
  /** 镜头来自导演台分镜时的关联上下文 */
  context?: H3PickerContext;
  onPick: (items: PickedLibraryImage[]) => void;
}

function truncate(text: string | undefined | null, max = 120): string {
  const t = (text || '').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function PickerThumb({
  item,
  selected,
  onToggle,
}: {
  item: PickerItem;
  selected: boolean;
  onToggle: () => void;
}) {
  const resolved = useResolvedImageUrl(item.thumb);
  return (
    <button
      className={cn(
        "group relative rounded-md border overflow-hidden text-left transition-colors",
        selected ? "border-primary ring-1 ring-primary" : item.assoc !== undefined ? "border-primary/40 hover:border-primary/70" : "border-border hover:border-primary/50"
      )}
      onClick={onToggle}
    >
      <div className="aspect-square bg-muted/40">
        {resolved ? (
          <img src={resolved} alt={item.label} className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-[10px] text-muted-foreground/40">无图</div>
        )}
      </div>
      {item.assoc !== undefined && (
        <span className="absolute top-1 left-1 flex items-center gap-0.5 rounded bg-primary/90 text-primary-foreground text-[8px] px-1 py-px leading-3">
          <Link2 className="h-2 w-2" />
          {item.assocLabel || '关联'}
        </span>
      )}
      {selected && (
        <span className="absolute top-1 right-1 p-0.5 rounded-full bg-primary text-primary-foreground">
          <Check className="h-3 w-3" />
        </span>
      )}
      <div className="px-1.5 py-1">
        <p className="text-[10px] font-medium truncate">{item.label}</p>
        <p className="text-[9px] text-muted-foreground line-clamp-2" title={item.description}>{item.description}</p>
      </div>
    </button>
  );
}

function ItemGrid({ items, selectedKeys, onToggle }: {
  items: PickerItem[];
  selectedKeys: Set<string>;
  onToggle: (item: PickerItem) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="grid grid-cols-3 md:grid-cols-4 gap-2">
      {items.map((item) => (
        <PickerThumb key={item.key} item={item} selected={selectedKeys.has(item.key)} onToggle={() => onToggle(item)} />
      ))}
    </div>
  );
}

/** 折叠式场景分组：点击头部展开该场景的全部图片 */
function CollapsibleSceneGroup({ name, count, items, selectedKeys, onToggle }: {
  name: string;
  count: number;
  items: PickerItem[];
  selectedKeys: Set<string>;
  onToggle: (item: PickerItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const resolvedThumb = useResolvedImageUrl(items[0]?.thumb);
  return (
    <div className="rounded-md border border-border/70 overflow-hidden">
      <button
        className="w-full flex items-center gap-2 px-2 py-1.5 hover:bg-muted/40 text-left"
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronRight className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform shrink-0", open && "rotate-90")} />
        {resolvedThumb ? (
          <img src={resolvedThumb} alt={name} className="w-7 h-7 rounded object-cover shrink-0" />
        ) : (
          <span className="w-7 h-7 rounded bg-muted/50 shrink-0 inline-block" />
        )}
        <span className="text-[11px] font-medium flex-1 truncate">{name}</span>
        <span className="text-[10px] text-muted-foreground shrink-0">{count} 张</span>
      </button>
      {open && (
        <div className="p-2 pt-1">
          <ItemGrid items={items} selectedKeys={selectedKeys} onToggle={onToggle} />
        </div>
      )}
    </div>
  );
}

/** 按关联分组渲染：分镜引用 → 同族关联 → 全部 */
function GroupedItems({ items, emptyText, selectedKeys, onToggle }: {
  items: PickerItem[];
  emptyText: string;
  selectedKeys: Set<string>;
  onToggle: (item: PickerItem) => void;
}) {
  if (items.length === 0) {
    return <p className="text-xs text-muted-foreground text-center py-8">{emptyText}</p>;
  }
  const exact = items.filter((i) => i.assoc === 0);
  const family = items.filter((i) => i.assoc === 1);
  const rest = items.filter((i) => i.assoc === undefined);

  if (exact.length === 0 && family.length === 0) {
    return <ItemGrid items={items} selectedKeys={selectedKeys} onToggle={onToggle} />;
  }
  return (
    <div className="space-y-3">
      {exact.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[11px] font-medium text-primary flex items-center gap-1">
            <Link2 className="h-3 w-3" />本分镜引用
          </p>
          <ItemGrid items={exact} selectedKeys={selectedKeys} onToggle={onToggle} />
        </div>
      )}
      {family.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[11px] font-medium text-muted-foreground">本场景其他图片（含全部视角）</p>
          <ItemGrid items={family} selectedKeys={selectedKeys} onToggle={onToggle} />
        </div>
      )}
      {rest.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[11px] font-medium text-muted-foreground">全部素材</p>
          <ItemGrid items={rest} selectedKeys={selectedKeys} onToggle={onToggle} />
        </div>
      )}
    </div>
  );
}

export function H3LibraryPicker({ open, onOpenChange, multiple, title, context, onPick }: H3LibraryPickerProps) {
  const [tab, setTab] = useState<'characters' | 'scenes' | 'props' | 'director'>('characters');
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  const { characters } = useCharacterLibraryStore();
  const { scenes } = useSceneStore();
  const { items: props } = usePropsLibraryStore();
  const { resourceSharing } = useAppSettingsStore();
  const { activeProjectId } = useProjectStore();
  const directorProject = useActiveDirectorProject();

  // ---- 场景树：每个条目 → 根场景（用于折叠分组） ----
  const sceneRootById = useMemo(() => {
    const byId = new Map(scenes.map((s) => [s.id, s]));
    const rootOf = (id: string): string => {
      let cur = byId.get(id);
      let hops = 0;
      while (cur?.parentSceneId && byId.has(cur.parentSceneId) && hops < 5) {
        cur = byId.get(cur.parentSceneId);
        hops++;
      }
      return cur?.id || id;
    };
    const map = new Map<string, { rootId: string; rootName: string }>();
    for (const s of scenes) {
      const rootId = rootOf(s.id);
      map.set(s.id, { rootId, rootName: byId.get(rootId)?.name || s.name });
    }
    return map;
  }, [scenes]);

  // ---- 场景关联展开：直接引用条目 + 同一母场景下的全部视角/子视图（场景族树） ----
  const sceneAssoc = useMemo(() => {
    const exact = new Set<string>();
    (context?.sceneIds || []).forEach((id) => id && exact.add(id));
    if (exact.size === 0) return { exact, family: new Set<string>() };

    // 家族 = 与引用条目同根的全部条目（含根、兄弟视角、四视图子场景），排除直接引用
    const roots = new Set([...exact].map((id) => sceneRootById.get(id)?.rootId || id));
    const family = new Set<string>();
    for (const s of scenes) {
      if (exact.has(s.id)) continue;
      const rootId = sceneRootById.get(s.id)?.rootId || s.id;
      if (roots.has(s.id) || roots.has(rootId)) family.add(s.id);
    }
    return { exact, family };
  }, [context?.sceneIds, sceneRootById]);

  // ---- 角色库：基础形象 + 服装/阶段变体 ----
  const characterItems = useMemo<PickerItem[]>(() => {
    const list = resourceSharing.shareCharacters
      ? characters
      : activeProjectId
        ? characters.filter((c) => c.projectId === activeProjectId)
        : [];
    const seen = new Set<string>();
    const linkedChars = new Set(context?.characterIds || []);
    const variationMap = context?.variationMap || {};
    const items: PickerItem[] = [];
    for (const c of list) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      const isLinked = linkedChars.has(c.id);
      const baseAppearance = truncate(c.appearance || c.visualTraits || c.description, 100);
      const baseImg = c.views?.[0]?.imageBase64 || c.views?.[0]?.imageUrl || c.thumbnailUrl;
      if (baseImg) {
        items.push({
          key: `char:${c.id}:base`,
          thumb: baseImg,
          httpUrl: isPublicHttpUrl(c.views?.[0]?.imageUrl) ? c.views![0]!.imageUrl : null,
          fileName: `${c.name}-基础形象`,
          description: `${c.name}（基础形象）：${baseAppearance}`,
          label: `${c.name} · 基础形象`,
          assoc: isLinked ? 0 : undefined,
          assocLabel: isLinked ? '分镜角色' : undefined,
          role: 'character',
        });
      }
      for (const v of c.variations || []) {
        if (!v.referenceImage) continue;
        const isAssigned = isLinked && variationMap[c.id] === v.id;
        items.push({
          key: `char:${c.id}:var:${v.id}`,
          thumb: v.referenceImage,
          httpUrl: null,
          fileName: `${c.name}-${v.name}`,
          description: `${c.name}（${v.name}）：${truncate(v.visualPromptZh || v.visualPrompt || baseAppearance, 100)}`,
          label: `${c.name} · ${v.name}`,
          assoc: isLinked ? 0 : undefined,
          assocLabel: isAssigned ? '指定变体' : isLinked ? '分镜角色' : undefined,
          role: 'character',
        });
      }
    }
    // 排序：指定变体 > 分镜角色 > 其他
    items.sort((a, b) => (a.assoc === 0 ? 0 : 1) - (b.assoc === 0 ? 0 : 1));
    return items;
  }, [characters, resourceSharing.shareCharacters, activeProjectId, context?.characterIds, context?.variationMap]);

  // ---- 场景库：含视角变体（拍平），按关联打标 ----
  const sceneItems = useMemo<PickerItem[]>(() => {
    const list = resourceSharing.shareScenes
      ? scenes
      : activeProjectId
        ? scenes.filter((s) => s.projectId === activeProjectId)
        : [];
    return list
      .map((s) => {
        const img = s.referenceImageBase64 || s.referenceImage;
        if (!img) return null;
        // 名称已含视角后缀时不重复拼接（如 "1-1 村口-全景" + viewpointName "全景"）
        const variantSuffix = s.viewpointName && !s.name.includes(s.viewpointName) ? ` · ${s.viewpointName}` : '';
        const assoc = sceneAssoc.exact.has(s.id) ? 0 : sceneAssoc.family.has(s.id) ? 1 : undefined;
        const rootInfo = sceneRootById.get(s.id);
        return {
          key: `scene:${s.id}`,
          thumb: img,
          httpUrl: isPublicHttpUrl(s.referenceImage) ? s.referenceImage! : null,
          fileName: `${s.name}`,
          description: `${s.name}${variantSuffix}（${s.time || '时间未定'}·${s.atmosphere || '氛围未定'}）：${truncate(s.location, 80)}`,
          label: `${s.name}${variantSuffix}`,
          assoc,
          assocLabel: assoc === 0 ? '分镜场景' : assoc === 1 ? '同场景' : undefined,
          rootId: rootInfo?.rootId,
          rootName: rootInfo?.rootName,
          role: 'scene',
        } as PickerItem;
      })
      .filter((x): x is PickerItem => x !== null)
      .sort((a, b) => (a.assoc ?? 9) - (b.assoc ?? 9));
  }, [scenes, resourceSharing.shareScenes, activeProjectId, sceneAssoc]);

  // ---- 导演台分镜：每镜提供 首帧 / 尾帧 两个可选项 ----
  const directorItems = useMemo<{ scene: SplitScene; frames: PickerItem[] }[]>(() => {
    const list = (directorProject?.splitScenes || []).slice().sort((a, b) => a.id - b.id);
    return list
      .map((scene) => {
        const frames: PickerItem[] = [];
        const firstImg = scene.imageDataUrl || scene.imageHttpUrl;
        if (firstImg) {
          frames.push({
            key: `dir:${scene.id}:first`,
            thumb: firstImg,
            httpUrl: isPublicHttpUrl(scene.imageHttpUrl) ? scene.imageHttpUrl : null,
            fileName: `分镜${scene.id + 1}-首帧`,
            description: truncate(scene.imagePromptZh || scene.imagePrompt, 100),
            label: `分镜 ${scene.id + 1} · 首帧`,
            role: 'frame',
          });
        }
        const endImg = scene.endFrameImageUrl || scene.endFrameHttpUrl;
        if (endImg) {
          frames.push({
            key: `dir:${scene.id}:end`,
            thumb: endImg,
            httpUrl: isPublicHttpUrl(scene.endFrameHttpUrl) ? scene.endFrameHttpUrl : null,
            fileName: `分镜${scene.id + 1}-尾帧`,
            description: truncate(scene.endFramePromptZh || scene.endFramePrompt, 100),
            label: `分镜 ${scene.id + 1} · 尾帧`,
            role: 'frame',
          });
        }
        return { scene, frames };
      })
      .filter((g) => g.frames.length > 0);
  }, [directorProject?.splitScenes]);

  const propItems = useMemo<PickerItem[]>(() => props.filter((prop) => !!prop.imageUrl).map((prop) => ({
    key: `prop:${prop.id}`,
    thumb: prop.imageUrl,
    fileName: prop.name,
    description: prop.prompt || prop.name,
    label: prop.name,
    role: 'prop',
  })), [props]);

  const allItems = useMemo(() => [...characterItems, ...sceneItems, ...propItems, ...directorItems.flatMap((g) => g.frames)], [characterItems, sceneItems, propItems, directorItems]);

  // 场景库布局：本分镜场景平铺置顶；其余按根场景折叠分组（点击展开）
  const sceneAssocItems = useMemo(
    () => sceneItems.filter((i) => i.assoc !== undefined).sort((a, b) => (a.assoc ?? 9) - (b.assoc ?? 9)),
    [sceneItems]
  );
  const sceneGroups = useMemo(() => {
    const rest = sceneItems.filter((i) => i.assoc === undefined);
    const map = new Map<string, { name: string; items: PickerItem[] }>();
    for (const item of rest) {
      const key = item.rootId || item.key;
      if (!map.has(key)) map.set(key, { name: item.rootName || item.label, items: [] });
      map.get(key)!.items.push(item);
    }
    return [...map.entries()]
      .map(([rootId, g]) => ({ rootId, ...g }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true }));
  }, [sceneItems]);

  const toggle = (item: PickerItem) => {
    if (!multiple) {
      onPick([{ dataUrl: item.thumb, httpUrl: item.httpUrl, fileName: item.fileName, description: item.description, role: item.role }]);
      onOpenChange(false);
      setSelectedKeys(new Set());
      return;
    }
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(item.key)) next.delete(item.key);
      else next.add(item.key);
      return next;
    });
  };

  const confirmMulti = () => {
    const items = allItems
      .filter((i) => selectedKeys.has(i.key))
      .map((i) => ({ dataUrl: i.thumb, httpUrl: i.httpUrl, fileName: i.fileName, description: i.description, role: i.role }));
    if (items.length === 0) return;
    onPick(items);
    onOpenChange(false);
    setSelectedKeys(new Set());
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) setSelectedKeys(new Set()); onOpenChange(o); }}>
      <DialogContent className="max-w-2xl max-h-[80vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="text-sm">{title || '从素材库选择图片'}</DialogTitle>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)} className="flex-1 min-h-0 flex flex-col">
          <TabsList className="h-7 w-fit">
            <TabsTrigger value="characters" className="text-xs px-3 h-6 gap-1"><Users className="h-3 w-3" />角色库</TabsTrigger>
            <TabsTrigger value="scenes" className="text-xs px-3 h-6 gap-1"><MapPin className="h-3 w-3" />场景库</TabsTrigger>
            <TabsTrigger value="props" className="text-xs px-3 h-6 gap-1"><Boxes className="h-3 w-3" />道具库</TabsTrigger>
            <TabsTrigger value="director" className="text-xs px-3 h-6 gap-1"><Clapperboard className="h-3 w-3" />导演台分镜</TabsTrigger>
          </TabsList>

          <ScrollArea className="flex-1 min-h-0 max-h-[52vh] pr-2">
            <TabsContent value="characters" className="mt-2">
              <GroupedItems
                items={characterItems}
                emptyText="角色库暂无可用图片，请先在「角色」面板生成角色形象"
                selectedKeys={selectedKeys}
                onToggle={toggle}
              />
            </TabsContent>

            <TabsContent value="scenes" className="mt-2 space-y-3">
              {sceneItems.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-8">场景库暂无可用图片，请先在「场景」面板生成场景概念图</p>
              ) : (
                <>
                  {sceneAssocItems.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[11px] font-medium text-primary flex items-center gap-1">
                        <Link2 className="h-3 w-3" />本分镜场景（含全部视角，并排可选）
                      </p>
                      <ItemGrid items={sceneAssocItems} selectedKeys={selectedKeys} onToggle={toggle} />
                    </div>
                  )}
                  {sceneGroups.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[11px] font-medium text-muted-foreground">
                        {sceneAssocItems.length > 0 ? '其他场景（点击展开）' : '按场景分组（点击展开选取）'}
                      </p>
                      {sceneGroups.map((g) => (
                        <CollapsibleSceneGroup
                          key={g.rootId}
                          name={g.name}
                          count={g.items.length}
                          items={g.items}
                          selectedKeys={selectedKeys}
                          onToggle={toggle}
                        />
                      ))}
                    </div>
                  )}
                </>
              )}
            </TabsContent>

            <TabsContent value="props" className="mt-2">
              <GroupedItems
                items={propItems}
                emptyText="道具库暂无可用图片，请先在「道具」库添加素材"
                selectedKeys={selectedKeys}
                onToggle={toggle}
              />
            </TabsContent>

            <TabsContent value="director" className="mt-2 space-y-3">
              {directorItems.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-8">导演台暂无分镜图片，请先在「导演」面板生成分镜图</p>
              ) : (
                directorItems.map(({ scene, frames }) => (
                  <div key={scene.id} className="space-y-1.5">
                    <p className="text-[11px] font-medium text-muted-foreground">
                      分镜 {scene.id + 1}{scene.sceneName ? ` · ${scene.sceneName}` : ''}
                    </p>
                    <ItemGrid items={frames} selectedKeys={selectedKeys} onToggle={toggle} />
                  </div>
                ))
              )}
            </TabsContent>
          </ScrollArea>
        </Tabs>

        <DialogFooter>
          {multiple && (
            <>
              <span className="text-xs text-muted-foreground mr-auto">已选 {selectedKeys.size} 张</span>
              <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => { setSelectedKeys(new Set()); onOpenChange(false); }}>
                取消
              </Button>
              <Button size="sm" className="h-7 text-xs" disabled={selectedKeys.size === 0} onClick={confirmMulti}>
                添加 {selectedKeys.size > 0 ? `(${selectedKeys.size})` : ''}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
