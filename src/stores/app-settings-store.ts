// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { fileStorage } from "@/lib/indexed-db-storage";

export interface ResourceSharingSettings {
  shareCharacters: boolean;
  shareScenes: boolean;
  shareMedia: boolean;
}

export interface StoragePathSettings {
  basePath: string;
}

export interface CacheSettings {
  autoCleanEnabled: boolean;
  autoCleanDays: number;
}
export interface UpdateSettings {
  autoCheckEnabled: boolean;
  ignoredVersion: string;
}

export type ImageGenerationBackend = 'provider_api' | 'comfyui';

export interface ImageGenerationSettings {
  backend: ImageGenerationBackend;
  workflowId?: string;
  referenceWorkflowId?: string;
  useWorkstationPool: boolean;
  autoBoot: boolean;
  manualInstanceUrl?: string;
}

interface AppSettingsState {
  resourceSharing: ResourceSharingSettings;
  storagePaths: StoragePathSettings;
  cacheSettings: CacheSettings;
  updateSettings: UpdateSettings;
  imageGeneration: ImageGenerationSettings;
}

interface AppSettingsActions {
  setResourceSharing: (settings: Partial<ResourceSharingSettings>) => void;
  setStoragePaths: (paths: Partial<StoragePathSettings>) => void;
  setCacheSettings: (settings: Partial<CacheSettings>) => void;
  setUpdateSettings: (settings: Partial<UpdateSettings>) => void;
  setImageGeneration: (settings: Partial<ImageGenerationSettings>) => void;
}

const defaultState: AppSettingsState = {
  resourceSharing: {
    shareCharacters: true,
    shareScenes: true,
    shareMedia: true,
  },
  storagePaths: {
    basePath: "",
  },
  cacheSettings: {
    autoCleanEnabled: false,
    autoCleanDays: 30,
  },
  updateSettings: {
    autoCheckEnabled: true,
    ignoredVersion: "",
  },
  imageGeneration: {
    backend: 'provider_api',
    useWorkstationPool: true,
    autoBoot: false,
    manualInstanceUrl: '',
  },
};

export const useAppSettingsStore = create<AppSettingsState & AppSettingsActions>()(
  persist(
    (set) => ({
      ...defaultState,
      setResourceSharing: (settings) =>
        set((state) => ({
          resourceSharing: { ...state.resourceSharing, ...settings },
        })),
      setStoragePaths: (paths) =>
        set((state) => ({
          storagePaths: { ...state.storagePaths, ...paths },
        })),
      setCacheSettings: (settings) =>
        set((state) => ({
          cacheSettings: { ...state.cacheSettings, ...settings },
        })),
      setUpdateSettings: (settings) =>
        set((state) => ({
          updateSettings: { ...state.updateSettings, ...settings },
        })),
      setImageGeneration: (settings) =>
        set((state) => ({
          imageGeneration: { ...state.imageGeneration, ...settings },
        })),
    }),
    {
      name: "moyin-app-settings",
      storage: createJSONStorage(() => fileStorage),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<AppSettingsState>;
        return {
          ...current,
          ...saved,
          resourceSharing: { ...current.resourceSharing, ...(saved.resourceSharing ?? {}) },
          storagePaths: { ...current.storagePaths, ...(saved.storagePaths ?? {}) },
          cacheSettings: { ...current.cacheSettings, ...(saved.cacheSettings ?? {}) },
          updateSettings: { ...current.updateSettings, ...(saved.updateSettings ?? {}) },
          imageGeneration: { ...current.imageGeneration, ...(saved.imageGeneration ?? {}) },
        };
      },
    }
  )
);
