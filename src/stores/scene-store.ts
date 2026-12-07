// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * Scene Store
 * Manages scene/set design for consistent environment reference
 * Inspired by CineGen-AI set design concept
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { createSplitStorage } from '@/lib/project-storage';
import { saveImageToLocal, isElectron } from '@/lib/image-storage';
import type { SceneViewpointData } from '@/types/script';
import { useProjectStore } from '@/stores/project-store';

// ==================== Types ====================

// Scene folder for organization
export interface SceneFolder {
  id: string;
  name: string;
  parentId: string | null;
  projectId?: string;
  isAutoCreated?: boolean;
  createdAt: number;
}

export interface Scene {
  id: string;
  name: string;           // 场景名称
  location: string;       // 地点描述
  time: string;           // 时间设定 (白天/夜晚/黄昏等)
  atmosphere: string;     // 氛围描述 (紧张/温馨/神秘等)
  projectId?: string;     // Associated project (optional)
  visualPrompt?: string;  // 完整的视觉提示词
  referenceImage?: string; // 生成的场景概念图 URL
  referenceImageBase64?: string; // Base64 for persistence
  styleId?: string;       // Visual style preset ID
  folderId?: string | null; // Folder ID for organization
  // Enhanced fields (inspired by AniKuku)
  tags?: string[];        // 环境标签 如 #木柱 #窗棱 #古建筑
  notes?: string;         // 地点备注 (剧情说明，与location分开)
  status?: 'draft' | 'linked'; // 状态: draft=草稿, linked=已关联剧本
  linkedEpisodeId?: string;    // 关联的剧集ID
  createdAt: number;
  updatedAt: number;
  
  // === 视角变体支持 ===
  parentSceneId?: string;     // 父场景 ID（如果是视角变体）
  viewpointId?: string;       // 视角 ID（如 'dining', 'sofa' 等）
  viewpointName?: string;     // 视角名称（如 '餐桌区', '沙发区' 等）
  shotIds?: string[];         // 关联的分镜 ID 列表
  isViewpointVariant?: boolean; // 是否是视角变体
  scriptSceneId?: string;     // 来源剧本场景 ID（用于从场景库反向定位剧本场景）

  // === 专业场景设计字段 ===
  architectureStyle?: string;  // 建筑风格
  colorPalette?: string;       // 色彩基调
  eraDetails?: string;         // 时代特征
  lightingDesign?: string;     // 光影设计
  keyProps?: string[];         // 关键道具
  spatialLayout?: string;      // 空间布局

  /**
   * 联合图（多视角合在一张画布上的原图）。
   * 视角子场景就是从它切出来的，所以补跑失败视角时它也是「原图还在不在」的依据。
   */
  contactSheetImage?: string;
  /** 视角列表（父场景专用；每个视角对应一个 isViewpointVariant 子场景） */
  viewpoints?: SceneViewpointData[];

  /**
   * 单图模式（场景概念图）最后一次实际发送的英文提示词。
   * 供右侧详情面板展示「这张图是怎么生成的」，也作为单独重新生成的编辑起点。
   */
  lastImagePrompt?: string;
  /**
   * 父场景：视角 id → 该视角实际使用的英文提示词。
   * 逐视角生图/联合图保存时落盘；旧数据没有时按生成规则现场推导。
   */
  viewpointPrompts?: Record<string, string>;
  /** 视角子场景：生成这张图时实际使用的英文提示词（父场景 viewpointPrompts 的副本） */
  viewpointPrompt?: string;
  /**
   * 历史图片版本：每次重新生成覆盖前，把当前图归档到这里（可恢复）。
   * 保证「重新生成」永远不丢原图。
   */
  imageHistory?: Array<{
    url: string;
    prompt?: string;
    at: number;
  }>;

  /**
   * 逐视角 2K 生图的结局。
   * 失败时会退回联合图切割（每格只剩 426×240 这类尺寸），必须持久记下来并在卡片上显示，
   * 否则用户只会看到"依旧很模糊"，不知道逐视角根本没生效。
   */
  hdGeneration?: {
    /** partial = 部分视角成功、其余仍为切割小图（可用，但需要人工注意） */
    status: 'ok' | 'partial' | 'failed' | 'skipped';
    message: string;
    at: number;
    /**
     * 仍停留在切割小图（即逐视角生成失败）的视角 id 列表。
     * 有了它才可能「只补跑失败的那几张」，而不必重跑整张联合图 + 全部视角
     * ——那要再花约 19 分钟和 7 张图的额度。旧记录没有这个字段，视为未知。
     */
    failedViewpointIds?: string[];
    /**
     * 本批实际用的并发数，以及**实测**客户端峰值在飞请求数。
     * 只记「配置了几」是不够的：必须能看出「到底同时发出去几条」。
     * 峰值 ≤1 而配置 4，就说明并发根本没生效（曾因偏好写入被丢弃而真实发生过）。
     */
    concurrency?: number;
    peakInFlight?: number;
    /** 单张平均耗时（毫秒，含排队等待） */
    avgMs?: number;
    /** 锚图耗时（0 张参考图）——与视角图（带参考图）对照，判断慢在参考图还是模型 */
    anchorMs?: number;
    /** 逐张耗时，事后定位「慢在哪一张」 */
    timings?: Array<{ name: string; ms: number; refs: number }>;
  };
}

export type SceneGenerationStatus = 'idle' | 'generating' | 'completed' | 'error';

export interface SceneGenerationPrefs {
  generationMode: 'single' | 'contact-sheet' | 'orthographic';
  contactSheetLayout: '2x2' | '3x3';
  contactSheetAspectRatio: '16:9' | '9:16';
  orthographicAspectRatio: '16:9' | '9:16';
  /**
   * 联合图切割后如何产出视角子场景：
   * - 'per-viewpoint'（默认）：每个视角单独调一次 2K 生图，先出锚图再用它锁一致性。
   *   分辨率不再被格子数除，代价是 API 调用次数 = 视角数 + 1。
   * - 'split'：直接用联合图切割小图，仅 1 次调用；但每格分辨率 = 总分辨率 / 格子数，
   *   九宫格下每格只剩整图面积的 1/9，会明显模糊（历史默认行为）。
   */
  viewpointHdMode?: 'split' | 'per-viewpoint';
  /**
   * 逐视角生图的并发数（锚图始终先单独出，之后剩下的视角按这个数量并发）。
   *
   * 默认 2。**调大不一定更快**：实测某中转站对同一 key 是串行处理的
   * （6 张 1116 秒 ≈ 单张 186 秒 × 6），此时调大只会让排队更长、更容易撞超时。
   * 每批跑完都会做一次并发体检并记录实测并行度，据此再决定要不要动这个值。
   */
  viewpointConcurrency?: number;
  /**
   * 逐视角生图是否附带「构图参考图」（联合图对应格）。
   *
   * 默认 true：它能把每个视角的构图锁到原本规划的那一格上。
   * 但它同时也是一张额外的参考图 —— 实测**带 2 张参考图**的单张耗时约为
   * **不带参考图的锚图**的 4 倍（锚图约 45 秒 vs 视角约 186 秒），
   * 所以「关掉它换速度」是一个值得 A/B 一次的选项：跑一批看并发体检给出的单张耗时即可判断。
   */
  viewpointUseFramingRefs?: boolean;
  /**
   * 逐视角单张的分辨率。
   *
   * '2K'（默认，2048x1152）：这才是用户点「逐视角 2K」想要的清晰度。
   *   实测单张约 65 秒（同端点 1280x720 约 27 秒，像素 2.56 倍）。
   * '1K'（1280x720）：单张约 27 秒，省时间省额度，适合先试构图再定稿。
   *
   * 之所以要留这个开关：把 gpt-image 的上限从 1K 放开到 2K 之后，
   * 拿到的确实是真 2K，但每张也慢了 2.4 倍 —— 这个取舍必须由用户决定，
   * 不能替他们默默选掉。
   */
  viewpointResolution?: '1K' | '2K';
}

/**
 * 偏好对象是否完全一致 —— **逐字段**比较，不能用白名单。
 *
 * 历史 bug：这里曾经把 5 个字段逐个写死在 && 链里，于是任何**新加**的偏好
 * （逐视角并发数、是否带构图参考图）都参与不了「有没有变化」的判断：
 * 改了之后 unchanged 仍然为 true，整个写入被 `return state` 丢掉。
 * 表现就是「我把并发调成 4，UI 上高亮也变了，但设置其实没生效，
 * 而且面板一旦重新同步就悄悄退回 2」——非常难查。
 */
function generationPrefsEqual(a: SceneGenerationPrefs, b: SceneGenerationPrefs): boolean {
  const keys = new Set<string>([...Object.keys(a), ...Object.keys(b)]);
  const ra = a as unknown as Record<string, unknown>;
  const rb = b as unknown as Record<string, unknown>;
  for (const key of keys) {
    if (ra[key] !== rb[key]) return false;
  }
  return true;
}

interface SceneState {
  scenes: Scene[];
  folders: SceneFolder[];
  currentFolderId: string | null;
  selectedSceneId: string | null;
  generationStatus: SceneGenerationStatus;
  generationError: string | null;
  generatingSceneId: string | null;
  generationPrefs: SceneGenerationPrefs;
  generationPrefsByProject: Record<string, SceneGenerationPrefs>;
  // 联合图自动生成任务跟踪 (parentSceneId → 状态)
  contactSheetTasks: Record<string, { status: 'generating' | 'splitting' | 'saving' | 'done' | 'error'; progress: number; message?: string }>;
}

interface SceneActions {
  // Scene CRUD
  addScene: (scene: Omit<Scene, 'id' | 'createdAt' | 'updatedAt'>) => string;
  updateScene: (id: string, updates: Partial<Scene>) => void;
  deleteScene: (id: string) => void;
  moveToFolder: (sceneId: string, folderId: string | null) => void;
  
  // Folder CRUD
  addFolder: (name: string, parentId?: string | null, projectId?: string) => string;
  renameFolder: (id: string, name: string) => void;
  deleteFolder: (id: string) => void;
  setCurrentFolder: (id: string | null) => void;
  getOrCreateProjectFolder: (projectId: string, projectName: string) => string;
  
  // Selection
  selectScene: (id: string | null) => void;
  
  // Generation status
  setGenerationStatus: (status: SceneGenerationStatus, error?: string) => void;
  setGeneratingScene: (id: string | null) => void;
  setGenerationPrefs: (prefs: Partial<SceneGenerationPrefs>) => void;
  // 联合图任务管理
  setContactSheetTask: (parentSceneId: string, task: { status: 'generating' | 'splitting' | 'saving' | 'done' | 'error'; progress: number; message?: string } | null) => void;
  
  // Project scoping helpers
  assignProjectToUnscoped: (projectId: string) => void;
  
  // Utilities
  getSceneById: (id: string) => Scene | undefined;
  getFolderById: (id: string) => SceneFolder | undefined;
  reset: () => void;
}

type SceneStore = SceneState & SceneActions;

// ==================== Initial State ====================

const defaultGenerationPrefs: SceneGenerationPrefs = {
  generationMode: 'single',
  contactSheetLayout: '3x3',
  contactSheetAspectRatio: '16:9',
  orthographicAspectRatio: '16:9',
  viewpointHdMode: 'per-viewpoint',
};

const normalizeGenerationPrefs = (
  prefs?: Partial<SceneGenerationPrefs> | null
): SceneGenerationPrefs => ({
  ...defaultGenerationPrefs,
  ...(prefs || {}),
});

const initialState: SceneState = {
  scenes: [],
  folders: [],
  currentFolderId: null,
  selectedSceneId: null,
  generationStatus: 'idle',
  generationError: null,
  generatingSceneId: null,
  generationPrefs: { ...defaultGenerationPrefs },
  generationPrefsByProject: {},
  contactSheetTasks: {},
};

// ==================== Split/Merge for per-project storage ====================

type ScenePersistedState = {
  scenes: Scene[];
  folders: SceneFolder[];
  generationPrefs?: SceneGenerationPrefs;
  generationPrefsByProject?: Record<string, SceneGenerationPrefs>;
};

function splitSceneData(state: ScenePersistedState, pid: string) {
  const normalizedMap = Object.fromEntries(
    Object.entries(state.generationPrefsByProject || {}).map(([projectId, prefs]) => [
      projectId,
      normalizeGenerationPrefs(prefs),
    ])
  );
  const projectGenerationPrefs = normalizeGenerationPrefs(normalizedMap[pid]);

  return {
    projectData: {
      scenes: state.scenes.filter((s) => s.projectId === pid),
      folders: state.folders.filter((f) => f.projectId === pid),
      generationPrefs: projectGenerationPrefs,
    },
    sharedData: {
      scenes: state.scenes.filter((s) => !s.projectId),
      folders: state.folders.filter((f) => !f.projectId),
      generationPrefs: normalizeGenerationPrefs(state.generationPrefs),
      generationPrefsByProject: normalizedMap,
    },
  };
}

function mergeSceneData(
  projectData: ScenePersistedState | null,
  sharedData: ScenePersistedState | null,
): ScenePersistedState {
  const mergedPrefsByProject: Record<string, SceneGenerationPrefs> = {};

  for (const [projectId, prefs] of Object.entries(sharedData?.generationPrefsByProject || {})) {
    mergedPrefsByProject[projectId] = normalizeGenerationPrefs(prefs);
  }

  const inferredProjectId =
    projectData?.scenes.find((s) => !!s.projectId)?.projectId ||
    projectData?.folders.find((f) => !!f.projectId)?.projectId;
  if (inferredProjectId && projectData?.generationPrefs) {
    mergedPrefsByProject[inferredProjectId] = normalizeGenerationPrefs(projectData.generationPrefs);
  }

  return {
    scenes: [
      ...(sharedData?.scenes ?? []),
      ...(projectData?.scenes ?? []),
    ],
    folders: [
      ...(sharedData?.folders ?? []),
      ...(projectData?.folders ?? []),
    ],
    generationPrefs: normalizeGenerationPrefs(
      projectData?.generationPrefs || sharedData?.generationPrefs
    ),
    generationPrefsByProject: mergedPrefsByProject,
  };
}

// ==================== Store ====================

export const useSceneStore = create<SceneStore>()(
  persist(
    (set, get) => ({
      ...initialState,

      // Scene CRUD
      addScene: (sceneData) => {
        const id = `scene_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
        const now = Date.now();
        
        const newScene: Scene = {
          ...sceneData,
          projectId: sceneData.projectId
            ?? (sceneData.parentSceneId ? get().getSceneById(sceneData.parentSceneId)?.projectId : undefined)
            ?? (sceneData.folderId ? get().getFolderById(sceneData.folderId)?.projectId : undefined)
            ?? useProjectStore.getState().activeProjectId
            ?? undefined,
          id,
          createdAt: now,
          updatedAt: now,
        };
        
        set((state) => ({
          scenes: [...state.scenes, newScene],
        }));
        
        return id;
      },

      updateScene: (id, updates) => {
        set((state) => ({
          scenes: state.scenes.map((scene) =>
            scene.id === id
              ? { ...scene, ...updates, updatedAt: Date.now() }
              : scene
          ),
        }));
      },

      deleteScene: (id) => {
        // 级联删除：同时移除所有后代（视角子场景、四视图子场景等），
        // 避免删除父场景后留下 parentSceneId 指向空值的孤儿数据
        set((state) => {
          const toDelete = new Set<string>([id]);
          let changed = true;
          while (changed) {
            changed = false;
            for (const scene of state.scenes) {
              if (scene.parentSceneId && toDelete.has(scene.parentSceneId) && !toDelete.has(scene.id)) {
                toDelete.add(scene.id);
                changed = true;
              }
            }
          }
          return {
            scenes: state.scenes.filter((scene) => !toDelete.has(scene.id)),
            selectedSceneId: state.selectedSceneId && toDelete.has(state.selectedSceneId) ? null : state.selectedSceneId,
          };
        });
      },

      moveToFolder: (sceneId, folderId) => {
        set((state) => ({
          scenes: state.scenes.map((scene) =>
            scene.id === sceneId
              ? { ...scene, folderId, updatedAt: Date.now() }
              : scene
          ),
        }));
      },

      // Folder CRUD
      addFolder: (name, parentId = null, projectId) => {
        const id = `scenefolder_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
        const newFolder: SceneFolder = {
          id,
          name,
          parentId: parentId || null,
          projectId: projectId
            ?? (parentId ? get().getFolderById(parentId)?.projectId : undefined)
            ?? useProjectStore.getState().activeProjectId
            ?? undefined,
          isAutoCreated: !!projectId,
          createdAt: Date.now(),
        };
        set((state) => ({
          folders: [...state.folders, newFolder],
        }));
        return id;
      },

      renameFolder: (id, name) => {
        set((state) => ({
          folders: state.folders.map((f) =>
            f.id === id ? { ...f, name } : f
          ),
        }));
      },

      deleteFolder: (id) => {
        set((state) => {
          const folder = state.folders.find((f) => f.id === id);
          const parentId = folder?.parentId || null;
          return {
            folders: state.folders.filter((f) => f.id !== id),
            scenes: state.scenes.map((scene) =>
              scene.folderId === id ? { ...scene, folderId: parentId } : scene
            ),
            currentFolderId: state.currentFolderId === id ? parentId : state.currentFolderId,
          };
        });
      },

      setCurrentFolder: (id) => {
        set({ currentFolderId: id });
      },

      getOrCreateProjectFolder: (projectId, projectName) => {
        const existing = get().folders.find((f) => f.projectId === projectId);
        if (existing) return existing.id;
        return get().addFolder(projectName, null, projectId);
      },

      // Selection
      selectScene: (id) => {
        set({ selectedSceneId: id });
      },

      // Generation status
      setGenerationStatus: (status, error) => {
        set({ 
          generationStatus: status, 
          generationError: error || null,
        });
      },

      setGeneratingScene: (id) => {
        set({ generatingSceneId: id });
      },

      setContactSheetTask: (parentSceneId, task) => {
        set((state) => {
          const next = { ...state.contactSheetTasks };
          if (task === null) {
            delete next[parentSceneId];
          } else {
            next[parentSceneId] = task;
          }
          return { contactSheetTasks: next };
        });
      },

      setGenerationPrefs: (prefs) => {
        const activeProjectId = useProjectStore.getState().activeProjectId;
        set((state) => {
          const nextPrefs: SceneGenerationPrefs = {
            ...state.generationPrefs,
            ...prefs,
          };
          const currentProjectPrefs = activeProjectId
            ? state.generationPrefsByProject[activeProjectId]
            : undefined;
          const projectPrefsUnchanged = currentProjectPrefs
            ? generationPrefsEqual(currentProjectPrefs, nextPrefs)
            : false;
          const nextPrefsByProject = { ...state.generationPrefsByProject };
          if (activeProjectId) {
            nextPrefsByProject[activeProjectId] = nextPrefs;
          }
          const unchanged =
            generationPrefsEqual(nextPrefs, state.generationPrefs) && projectPrefsUnchanged;
          if (unchanged) return state;
          return { generationPrefs: nextPrefs, generationPrefsByProject: nextPrefsByProject };
        });
      },
       
      // Assign missing projectId to current project (for isolation toggle)
      assignProjectToUnscoped: (projectId) => {
        set((state) => ({
          scenes: state.scenes.map((scene) =>
            scene.projectId ? scene : { ...scene, projectId }
          ),
          folders: state.folders.map((folder) =>
            folder.projectId ? folder : { ...folder, projectId }
          ),
        }));
      },

      // Utilities
      getSceneById: (id) => {
        return get().scenes.find((scene) => scene.id === id);
      },

      getFolderById: (id) => {
        return get().folders.find((f) => f.id === id);
      },

      reset: () => set(initialState),
    }),
    {
      name: 'moyin-scene-store',
      storage: createJSONStorage(() => createSplitStorage<ScenePersistedState>(
        'scenes', splitSceneData, mergeSceneData, 'shareScenes'
      )),
      partialize: (state) => ({
        scenes: state.scenes.map((scene) => ({
          ...scene,
          // Don't persist large base64 images
          referenceImageBase64: undefined,
          // Safety net: strip data URLs that leaked into referenceImage
          referenceImage: scene.referenceImage?.startsWith('data:image/')
            ? undefined
            : scene.referenceImage,
          // Strip large contact sheet base64 data (should be saved locally via saveImageToLocal)
          contactSheetImage: (scene as any).contactSheetImage?.startsWith('data:')
            ? undefined
            : (scene as any).contactSheetImage,
          // Strip viewpointImages that contain base64 data
          viewpointImages: undefined,
        })),
        folders: state.folders,
        generationPrefs: state.generationPrefs,
        generationPrefsByProject: state.generationPrefsByProject,
      }),
      merge: (persisted: any, current: any) => {
        if (!persisted) return current;
        const activeProjectId = useProjectStore.getState().activeProjectId;
        const mergedPrefsByProject: Record<string, SceneGenerationPrefs> = {
          ...(current.generationPrefsByProject || {}),
        };
        for (const [projectId, prefs] of Object.entries(persisted.generationPrefsByProject || {})) {
          mergedPrefsByProject[projectId] = normalizeGenerationPrefs(prefs as Partial<SceneGenerationPrefs>);
        }
        const mergedPrefs = normalizeGenerationPrefs(
          persisted.generationPrefs || current.generationPrefs
        );
        if (activeProjectId) {
          mergedPrefsByProject[activeProjectId] = normalizeGenerationPrefs(
            mergedPrefsByProject[activeProjectId] || mergedPrefs
          );
        }
        return {
          ...current,
          scenes: persisted.scenes ?? current.scenes,
          folders: persisted.folders ?? current.folders,
          selectedSceneId: null,
          currentFolderId: null,
          generationPrefs: mergedPrefs,
          generationPrefsByProject: mergedPrefsByProject,
        };
      },
      // Migration: convert base64 contactSheetImage to local-image:// on rehydration
      onRehydrateStorage: () => {
        return (state, error) => {
          if (error || !state || !isElectron()) return;
          migrateBase64ToLocalImages(state);
        };
      },
    }
  )
);

/**
 * One-time migration: convert base64 data URLs to local-image:// files.
 * Runs asynchronously after store rehydration.
 */
async function migrateBase64ToLocalImages(state: SceneStore) {
  const { scenes, updateScene } = state;
  let migratedCount = 0;

  for (const scene of scenes) {
    const s = scene as any;
    // Migrate contactSheetImage base64 → local file
    if (s.contactSheetImage && s.contactSheetImage.startsWith('data:')) {
      try {
        const localPath = await saveImageToLocal(
          s.contactSheetImage,
          'scenes',
          `contact-sheet-${scene.id}.png`
        );
        if (localPath.startsWith('local-image://')) {
          updateScene(scene.id, { contactSheetImage: localPath } as any);
          migratedCount++;
        }
      } catch (err) {
        console.warn(`[Migration] Failed to migrate contactSheetImage for ${scene.id}:`, err);
      }
    }
    // Migrate referenceImage base64 → local file (if any still exist in runtime)
    if (scene.referenceImage && scene.referenceImage.startsWith('data:')) {
      try {
        const localPath = await saveImageToLocal(
          scene.referenceImage,
          'scenes',
          `ref-${scene.id}.png`
        );
        if (localPath.startsWith('local-image://')) {
          updateScene(scene.id, { referenceImage: localPath });
          migratedCount++;
        }
      } catch (err) {
        console.warn(`[Migration] Failed to migrate referenceImage for ${scene.id}:`, err);
      }
    }
  }

  if (migratedCount > 0) {
    console.log(`[Migration] Migrated ${migratedCount} scene images from base64 to local files`);
  }
}

// ==================== Selectors ====================

export const useSelectedScene = (): Scene | undefined => {
  return useSceneStore((state) => {
    if (!state.selectedSceneId) return undefined;
    return state.scenes.find((s) => s.id === state.selectedSceneId);
  });
};

export const useSceneCount = (): number => {
  return useSceneStore((state) => state.scenes.length);
};

// ==================== Preset Time Options ====================

export const TIME_PRESETS = [
  { id: 'day', label: '白天', prompt: 'daytime, bright sunlight' },
  { id: 'night', label: '夜晚', prompt: 'nighttime, moonlight, stars' },
  { id: 'dawn', label: '黎明', prompt: 'dawn, early morning light, soft orange glow' },
  { id: 'dusk', label: '黄昏', prompt: 'dusk, golden hour, sunset colors' },
  { id: 'overcast', label: '阴天', prompt: 'overcast sky, soft diffused light' },
  { id: 'storm', label: '暴风雨', prompt: 'stormy weather, dark clouds, dramatic lighting' },
] as const;

// ==================== Preset Atmosphere Options ====================

export const ATMOSPHERE_PRESETS = [
  { id: 'peaceful', label: '平静', prompt: 'peaceful, serene, calm atmosphere' },
  { id: 'tense', label: '紧张', prompt: 'tense, suspenseful, uneasy atmosphere' },
  { id: 'romantic', label: '浪漫', prompt: 'romantic, warm, intimate atmosphere' },
  { id: 'mysterious', label: '神秘', prompt: 'mysterious, enigmatic, foggy atmosphere' },
  { id: 'cheerful', label: '欢快', prompt: 'cheerful, lively, vibrant atmosphere' },
  { id: 'melancholic', label: '忧郁', prompt: 'melancholic, sad, somber atmosphere' },
  { id: 'epic', label: '史诗', prompt: 'epic, grand, majestic atmosphere' },
  { id: 'horror', label: '恐怖', prompt: 'horror, creepy, unsettling atmosphere' },
] as const;
