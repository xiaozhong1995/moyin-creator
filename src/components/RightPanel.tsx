// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
import { useMediaPanelStore } from "@/stores/media-panel-store";
import { DirectorContextPanel } from "@/components/panels/director/context-panel";

export function RightPanel() {
  const { activeTab } = useMediaPanelStore();

  // 根据当前Tab显示不同内容
  const renderContent = () => {
    switch (activeTab) {
      case "director":
      case "sclass":
        return (
          <div className="flex-1 min-w-0 overflow-hidden">
            <DirectorContextPanel />
          </div>
        );
      default:
        return (
          <div className="flex-1 min-w-0 flex flex-col items-center justify-center p-4 text-center text-muted-foreground text-xs gap-1.5">
            <p className="font-medium text-foreground/80">素材操作提示</p>
            <p>点击左侧素材即可在中间预览，或拖拽视频素材至下方时间轴编排成片。</p>
          </div>
        );
    }
  };

  return (
    <div className="h-full min-w-0 flex flex-col overflow-hidden bg-panel">
      <div className="p-3 border-b border-border">
        <h3 className="font-medium text-sm">属性</h3>
      </div>
      {renderContent()}
    </div>
  );
}
