// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * QuickAssetDrawer — 就地资产生成抽屉（零跳页）
 *
 * 在剧本或制作台页面中发现缺少角色/场景参考图时，直接从右侧滑出完整生成控制台，
 * 复用 characters/generation-panel 与 scenes/generation-panel 的全部能力，
 * 保存后自动留在本页继续推进，彻底消除跨 Tab 跳转割裂感。
 */

import { ExternalLink, MapPin, Users, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useMediaPanelStore } from "@/stores/media-panel-store";
import { useCharacterLibraryStore } from "@/stores/character-library-store";
import { useSceneStore } from "@/stores/scene-store";
import { GenerationPanel as CharacterGenerationPanel } from "@/components/panels/characters/generation-panel";
import { GenerationPanel as SceneGenerationPanel } from "@/components/panels/scenes/generation-panel";

export function QuickAssetDrawer() {
  const { quickAssetDrawer, closeQuickAssetDrawer, setActiveTab } = useMediaPanelStore();
  const selectCharacter = useCharacterLibraryStore((s) => s.selectCharacter);
  const selectScene = useSceneStore((s) => s.selectScene);

  if (!quickAssetDrawer) return null;

  const isCharacter = quickAssetDrawer.type === "character";

  const handleOpenFullLibrary = () => {
    closeQuickAssetDrawer();
    setActiveTab(isCharacter ? "characters" : "scenes");
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        className="flex-1 bg-black/40 backdrop-blur-[1px] transition-opacity"
        onClick={closeQuickAssetDrawer}
      />

      {/* Right Slide-over Panel */}
      <div className="w-[460px] max-w-[92vw] h-full bg-background border-l border-border shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-right duration-200">
        {/* Drawer Header */}
        <div className="h-11 px-4 bg-panel border-b border-border flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {isCharacter ? (
              <Users className="h-4 w-4 text-primary shrink-0" />
            ) : (
              <MapPin className="h-4 w-4 text-primary shrink-0" />
            )}
            <span className="text-xs font-semibold truncate">
              就地生成{isCharacter ? "角色" : "场景"} · {quickAssetDrawer.title}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground gap-1"
              onClick={handleOpenFullLibrary}
              title={isCharacter ? "切换到完整角色库" : "切换到完整场景库"}
            >
              <ExternalLink className="h-3 w-3" />
              完整库
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              onClick={closeQuickAssetDrawer}
              title="关闭抽屉"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Drawer Body — reuses the full character/scene generation panel */}
        <div className="flex-1 min-h-0 overflow-hidden">
          {isCharacter ? (
            <CharacterGenerationPanel
              selectedCharacter={null}
              onCharacterCreated={(id) => {
                selectCharacter(id);
                toast.success("角色已保存到角色库，可关闭抽屉继续当前工作");
              }}
            />
          ) : (
            <SceneGenerationPanel
              selectedScene={null}
              onSceneCreated={(id) => {
                selectScene(id);
                toast.success("场景已保存到场景库，可关闭抽屉继续当前工作");
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
