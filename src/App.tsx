// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
import { useEffect, useState } from "react";
import { Layout } from "@/components/Layout";
import { Toaster } from "@/components/ui/sonner";
import { UpdateDialog } from "@/components/UpdateDialog";
import { useThemeStore } from "@/stores/theme-store";
import { useAPIConfigStore } from "@/stores/api-config-store";
import { useAppSettingsStore } from "@/stores/app-settings-store";
import { parseApiKeys } from "@/lib/api-key-manager";
import { Loader2 } from "lucide-react";
import { migrateToProjectStorage, recoverFromLegacy } from "@/lib/storage-migration";
import { loadBuiltinWorkflows } from "@/stores/workflow-store";
import { reconcileJobs } from "@/lib/render/task-reconciliation";
import { useProjectStore } from "@/stores/project-store";
import { useRenderJobStore } from "@/stores/render-job-store";
import { useDirectorStore } from "@/stores/director-store";
import { useMediaStore } from "@/stores/media-store";
import { useSceneStore } from "@/stores/scene-store";
import { useCharacterLibraryStore } from "@/stores/character-library-store";
import type { AvailableUpdateInfo } from "@/types/update";
import { useWorkstationStore } from "@/stores/workstation-store";

let hasTriggeredStartupUpdateCheck = false;

function App() {
  const { theme } = useThemeStore();
  const { updateSettings, setUpdateSettings } = useAppSettingsStore();
  const [isMigrating, setIsMigrating] = useState(true);
  const [startupUpdate, setStartupUpdate] = useState<AvailableUpdateInfo | null>(null);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);

  // 启动时运行存储迁移 + 数据恢复
  useEffect(() => {
    (async () => {
      try {
        await useAppSettingsStore.persist.rehydrate();
        await useProjectStore.persist.rehydrate();
        await migrateToProjectStorage();
        await recoverFromLegacy();
        await useRenderJobStore.persist.rehydrate();
        await useDirectorStore.persist.rehydrate();
        await useMediaStore.persist.rehydrate();
        await useSceneStore.persist.rehydrate();
        await useCharacterLibraryStore.persist.rehydrate();
        if (window.renderAPI) {
          await useWorkstationStore.getState().restore();
        }
        // Workflow JSON files are bundled under public/workflows and loaded lazily
        // so the AniFlow render center is usable immediately after startup.
        await loadBuiltinWorkflows();
        const projectIds = useProjectStore.getState().projects.map((project) => project.id);
        await Promise.all(projectIds.map((projectId) => reconcileJobs(projectId)));
      } catch (err) {
        console.error('[App] Migration/recovery error:', err);
      } finally {
        setIsMigrating(false);
      }
    })();
  }, []);

  // Keep the XGC idle policy alive even when the user leaves Settings.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.renderAPI) return;
    const timer = window.setInterval(() => {
      const state = useWorkstationStore.getState();
      if (state.busy || !state.instance || state.status !== 'ready' || state.idleAction === 'none') return;
      if (Date.now() - state.lastActivityAt < state.idleMinutes * 60_000) return;
      void state.action(state.idleAction === 'destroy' ? 'destroy' : 'release_gpu').catch((error) => {
        console.warn('[App] XGC idle policy failed:', error);
      });
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Keep the XGC instance pool fresh so queued renders start as soon as a
  // booting instance exposes its ComfyUI endpoint.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.renderAPI) return;
    const timer = window.setInterval(() => {
      const state = useWorkstationStore.getState();
      if (!state.account || state.busy) return;
      const hasPendingInstance = state.instances.some((instance) =>
        /boot|start|deploy|creating|provision|running|ready|online|active/i.test(instance.status),
      );
      if (!hasPendingInstance) return;
      void state.refresh().catch((error) => {
        console.warn('[App] XGC instance refresh failed:', error);
      });
    }, 5_000);
    return () => window.clearInterval(timer);
  }, []);

  // 启动时自动同步所有已配置 API Key 的供应商模型元数据
  useEffect(() => {
    if (isMigrating) return;
    let cancelled = false;

    const runStartupSync = async () => {
      const { providers, syncProviderModels } = useAPIConfigStore.getState();
      const configuredProviders = providers
        .filter((p) => parseApiKeys(p.apiKey).length > 0)
        .sort((a, b) => Number(b.platform === 'memefast') - Number(a.platform === 'memefast'));

      for (const p of configuredProviders) {
        if (cancelled) return;
        try {
          const result = await syncProviderModels(p.id);
          if (cancelled) return;
          if (result.success) {
            console.log(`[App] Auto-synced ${p.name}: ${result.count} models`);
          } else {
            console.warn(`[App] Auto-sync skipped for ${p.name}: ${result.error || 'unknown error'}`);
          }
        } catch (error) {
          if (!cancelled) {
            console.warn(`[App] Auto-sync failed for ${p.name}:`, error);
          }
        }
      }
    };

    void runStartupSync();

    return () => {
      cancelled = true;
    };
  }, [isMigrating]);

  // 同步主题到 html 元素
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(theme);
  }, [theme]);

  useEffect(() => {
    if (
      isMigrating ||
      hasTriggeredStartupUpdateCheck ||
      !updateSettings.autoCheckEnabled ||
      !window.appUpdater
    ) {
      return;
    }

    hasTriggeredStartupUpdateCheck = true;
    let cancelled = false;

    (async () => {
      const result = await window.appUpdater?.checkForUpdates();
      if (
        cancelled ||
        !result ||
        !result.success ||
        !result.hasUpdate ||
        !result.update ||
        result.update.latestVersion === updateSettings.ignoredVersion
      ) {
        return;
      }

      setStartupUpdate(result.update);
      setUpdateDialogOpen(true);
    })().catch((error) => {
      console.warn("[App] Auto update check failed:", error);
    });

    return () => {
      cancelled = true;
    };
  }, [isMigrating, updateSettings.autoCheckEnabled, updateSettings.ignoredVersion]);

  // 迁移中显示加载界面
  if (isMigrating) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-muted-foreground">正在初始化...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden">
      <Layout />
      <UpdateDialog
        open={updateDialogOpen}
        onOpenChange={setUpdateDialogOpen}
        updateInfo={startupUpdate}
        onIgnoreVersion={(version) => {
          setUpdateSettings({ ignoredVersion: version });
          setStartupUpdate(null);
        }}
      />
      <Toaster richColors position="top-center" />
    </div>
  );
}

export default App;
