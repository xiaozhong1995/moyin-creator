// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * H3 工作台 Store — MiniMax 海螺 H3 云端视频生成板块
 *
 * 数据结构与 director-store 解耦（独立的项目级持久化），
 * 支持从导演台分镜一键导入（复制数据，不共享引用）。
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { createProjectScopedStorage } from '@/lib/project-storage';

// ==================== 类型 ====================

/** H3 生成模式：首尾帧 / 全能参考 */
export type H3Mode = 'frames' | 'omni';

/**
 * 参考素材用途：改写提示词时决定该图的职责
 * - character:  角色参考（身份锚点：脸/发型/服装以这张为准）
 * - scene:      场景参考（提供环境/构图/光影；图里若有人物视为角色参考中的同一主体）
 * - frame:      帧参考（作为关键帧/首尾帧复现）
 * - prop:       道具/其他
 * - prev-frame: 上一镜尾帧（承接锚点：本镜开场必须与该帧状态一致并继续推进，不得重演）
 */
export type H3RefRole = 'character' | 'scene' | 'frame' | 'prop' | 'prev-frame';

/** 全能参考素材（图片 / 音频或 MP4 视频） */
export interface H3RefAsset {
  id: string;
  kind: 'image' | 'audio' | 'video';
  /** data: URL 或 local-image:// 或 http(s):// */
  dataUrl: string;
  /** 上传图床后的公网 URL */
  httpUrl: string | null;
  fileName?: string;
  mimeType?: string;
  /** 音频/视频时长（秒），用于前端校验展示 */
  duration?: number;
  /** 素材内容与作用描述（如"女主半身照，用作角色长相参考"），供提示词改写使用；留空时图片可由识图模型自动生成 */
  description?: string;
  /** 用途角色（素材库选图时按来源自动标记，可手动修改） */
  role?: H3RefRole;
}

export type H3ShotStatus = 'idle' | 'generating' | 'completed' | 'error';

/** H3 工作台镜头 */
export interface H3Shot {
  id: string;
  name: string;
  mode: H3Mode;

  // ========== 首尾帧模式（minimax_h3_lightx2v）==========
  firstFrameUrl: string | null;
  firstFrameHttpUrl: string | null;
  lastFrameUrl: string | null;
  lastFrameHttpUrl: string | null;
  /** 首尾帧 AI 生图时用户显式选择的参考图片 */
  keyframeReferenceImages?: H3RefAsset[];

  // ========== 角色/场景关联（导演台同款，H3 内自足） ==========
  /** 出场角色库 id（供首尾帧 AI 生成身份锁与参考图补齐使用） */
  characterIds?: string[];
  /** 角色服装/阶段变体映射：charId → variationId */
  characterVariationMap?: Record<string, string>;
  /** 出场道具库 id（供首尾帧生图参考） */
  propIds?: string[];
  /** 首帧场景库关联 */
  sceneLibraryId?: string;
  viewpointId?: string;
  subViewId?: string;
  /** 尾帧场景库关联（可能与首帧不同） */
  endFrameSceneLibraryId?: string;
  endFrameViewpointId?: string;
  endFrameSubViewId?: string;
  sceneName?: string | null;
  sceneLocation?: string | null;

  // ========== 首尾帧 AI 生成状态 ==========
  firstFrameGenStatus?: H3ShotStatus;
  firstFrameGenError?: string | null;
  lastFrameGenStatus?: H3ShotStatus;
  lastFrameGenError?: string | null;

  // ========== 全能参考模式（minimax_h3_image_audio_to_video_v2）==========
  /** 参考图 ≤ 9 */
  refImages: H3RefAsset[];
  /** 参考音频/视频 ≤ 3（MP3/WAV/MP4/FLAC） */
  refAudios: H3RefAsset[];

  // ========== 提示词 ==========
  /** 原始分镜提示词（可来自导演台或手动输入） */
  sourcePrompt: string;
  /** 按 H3 官方规范二次生成的英文提示词（可直接编辑） */
  h3Prompt: string;
  promptStatus: H3ShotStatus;
  promptError: string | null;
  /** 提示词版本历史（每次 AI 改写自动留存上一版，供对比/恢复；最多保留 10 条） */
  promptVersions?: Array<{ prompt: string; note: string; createdAt: number }>;

  // ========== 提示词改写上下文（可选，用于二次生成） ==========
  /** 首帧画面描述（导演台 imagePromptZh） */
  firstFrameDescription?: string | null;
  /** 尾帧画面描述（导演台 endFramePromptZh） */
  lastFrameDescription?: string | null;
  /** 台词（进入声音设计） */
  dialogue?: string | null;
  /** 镜头运动意图 */
  cameraMovement?: string | null;
  /** 环境音意图 */
  ambientSound?: string | null;
  /** 氛围/导演意图（繁忙杂乱、宁静、紧张…）；改写时落实为环境杂乱、平行活动、光线质感与声音层次 */
  atmosphere?: string | null;
  /** 视觉重音/关键一击意图（冲击帧/闪白/反相/闪黑等）；改写时绑定接触事件、限定时长并立即恢复 */
  visualAccent?: string | null;

  // ========== 生成参数 ==========
  duration: number;
  /** 分辨率（帧/全能模式各自的有效列表见 H3_FRAMES_RESOLUTIONS / H3_OMNI_RESOLUTIONS） */
  resolution: string;
  /** 首尾帧生图画幅，默认沿用导演台分镜画幅 */
  aspectRatio?: '16:9' | '9:16';
  /** 导演台项目风格提示，导入时快照以避免重生图时风格丢失 */
  stylePrompt?: string;
  seed: number | null;

  // ========== 视频生成状态 ==========
  videoStatus: H3ShotStatus;
  videoProgress: number;
  videoUrl: string | null;
  videoError: string | null;
  videoMediaId: string | null;
  taskId: string | null;

  // ========== 来源 ==========
  source: 'manual' | 'director';
  sourceSceneId?: number;
  createdAt: number;
}

export interface H3Config {
  defaultMode: H3Mode;
  defaultDuration: number;
  defaultResolution: string;
  defaultSeed: number | null;
  /** 跨镜连续性设置（改善「与前面分镜连续性差」的核心开关） */
  continuity: H3ContinuityConfig;
}

/** 跨镜连续性设置 */
export interface H3ContinuityConfig {
  /** 共享 seed：批量生成时所有镜头使用同一随机 seed，稳定整体影调（单镜头生成不受影响） */
  shareSeed: boolean;
  /** 链式改写：改写时携带上一镜尾帧状态与全局连续性锚，保证跨镜动作/角色外观/说话人编号一致 */
  chainRewrite: boolean;
  /** 自动补齐参考图时带上前一镜尾帧作为承接锚点（全能参考模式） */
  includePrevFrame: boolean;
}

/**
 * 跨镜连续性锚：批量改写前由模型从全部分镜提取一次，所有镜头共用，
 * 保证风格措辞、角色外观、说话人编号 (Sx) 与连续设定在整条镜头链上不漂移。
 */
export interface H3SeriesAnchor {
  /** 风格锚（英文，如 "Live-action, cinematic, teal-orange grade, 35mm"） */
  style?: string | null;
  /** 角色外观表（名字 → 外观描述，跨镜必须一致） */
  characters?: string | null;
  /** 说话人映射表（名字 → (Sx) 编号，跨镜沿用） */
  speakerMap?: string | null;
  /** 连续设定（地点/时间/光线等跨镜要素） */
  settings?: string | null;
}

export interface H3ProjectData {
  shots: H3Shot[];
  config: H3Config;
  /** 项目级连续性锚（批量改写时生成并复用；单镜改写也会读取） */
  anchor: H3SeriesAnchor | null;
}

// ==================== 常量 ====================

/**
 * 全能参考模式分辨率（对齐云端接口枚举：仅 竖/横 四档，两个全能工作流通用）
 * 基础版 minimax_h3_image_audio_to_video_v2 与 15s 版 minimax_h3_image_audio_to_video_v2_15s
 * 均为：480p竖、768p竖、480p横、768p横，默认 768p竖；1:1 已被接口证实不支持（参数值非法）。
 */
export const H3_OMNI_RESOLUTIONS = ['480p竖', '768p竖', '480p横', '768p横'] as const;
/** 首尾帧模式分辨率（最高 768p） */
export const H3_FRAMES_RESOLUTIONS = ['480p竖', '768p竖', '480p横', '768p横'] as const;

export const H3_LIMITS = {
  maxRefImages: 9,
  maxRefAudios: 3,
  /** 首尾帧模式时长范围（秒） */
  framesDuration: { min: 1, max: 15 },
  /** 全能参考模式时长范围（秒，接口 1-15） */
  omniDuration: { min: 1, max: 15 },
} as const;

/**
 * 切换镜头模式时需要一并校正的字段：
 * 时长收敛到新模式范围；分辨率不属于新模式时回落到该模式默认档。
 * 配置页的 defaultMode/defaultDuration/defaultResolution 仅作为
 * 新建/导入镜头的初始默认值，不会回写已有镜头。
 */
export function getModeAdjustedFields(
  current: Pick<H3Shot, 'duration' | 'resolution'>,
  mode: H3Mode
): Pick<H3Shot, 'mode' | 'duration' | 'resolution'> {
  const range = mode === 'frames' ? H3_LIMITS.framesDuration : H3_LIMITS.omniDuration;
  const list = mode === 'frames' ? H3_FRAMES_RESOLUTIONS : H3_OMNI_RESOLUTIONS;
  return {
    mode,
    duration: Math.min(Math.max(current.duration, range.min), range.max),
    resolution: (list as readonly string[]).includes(current.resolution) ? current.resolution : list[1],
  };
}

/** 默认跨镜连续性设置（新建项目 / 配置未持久化时的兜底值） */
export const defaultContinuityConfig = (): H3ContinuityConfig => ({
  shareSeed: true,
  chainRewrite: true,
  includePrevFrame: true,
});

const defaultConfig = (): H3Config => ({
  defaultMode: 'frames',
  defaultDuration: 5,
  defaultResolution: '768p竖',
  defaultSeed: null,
  continuity: defaultContinuityConfig(),
});

const defaultProjectData = (): H3ProjectData => ({
  shots: [],
  config: defaultConfig(),
  anchor: null,
});

const normalizeProjectData = (project: any): H3ProjectData => {
  const defaults = defaultProjectData();
  const rawShots: unknown[] = Array.isArray(project?.shots) ? (project.shots as unknown[]) : [];
  const shots = rawShots.map((raw) => {
    // 迁移：分辨率不在当前模式有效列表内的存量值（如旧版 omni 1080p）收敛到默认 768p竖
    const shot = raw as { mode?: string; resolution?: string } | null;
    const mode = shot?.mode === 'omni' ? 'omni' : 'frames';
    const list = mode === 'omni' ? H3_OMNI_RESOLUTIONS : H3_FRAMES_RESOLUTIONS;
    const current = typeof shot?.resolution === 'string' ? shot.resolution : '';
    const resolution = (list as readonly string[]).includes(current) ? current : '768p竖';
    if (current === resolution) return raw as H3Shot;
    return { ...(raw as H3Shot), resolution };
  });
  return {
    ...defaults,
    ...project,
    shots,
    config: {
      ...defaults.config,
      ...(project?.config || {}),
      continuity: {
        ...defaultContinuityConfig(),
        ...(project?.config?.continuity || {}),
      },
    },
    anchor: project?.anchor ?? null,
  };
};

// ==================== Store ====================

interface H3State {
  activeProjectId: string | null;
  projects: Record<string, H3ProjectData>;
  /** 当前编辑中的镜头 */
  editingShotId: string | null;
  /** 板块内页面：工作台 / 生成配置 */
  activePage: 'workbench' | 'config';
}

interface H3Actions {
  // 项目管理
  setActiveProjectId: (projectId: string | null) => void;
  ensureProject: (projectId: string) => void;
  getProjectData: (projectId: string) => H3ProjectData;

  // 镜头 CRUD
  addShot: (shot: H3Shot) => void;
  addShots: (shots: H3Shot[]) => void;
  updateShot: (shotId: string, updates: Partial<H3Shot>) => void;
  removeShot: (shotId: string) => void;
  setShots: (shots: H3Shot[]) => void;

  // 配置
  updateConfig: (config: Partial<H3Config>) => void;

  // 连续性锚
  updateAnchor: (anchor: H3SeriesAnchor | null) => void;

  // UI
  setEditingShotId: (shotId: string | null) => void;
  setActivePage: (page: 'workbench' | 'config') => void;

  reset: () => void;
}

type H3Store = H3State & H3Actions;

const initialState: H3State = {
  activeProjectId: null,
  projects: {},
  editingShotId: null,
  activePage: 'workbench',
};

export const useH3Store = create<H3Store>()(
  persist(
    (set, get) => ({
      ...initialState,

      // ========== 项目管理 ==========

      setActiveProjectId: (projectId) => {
        set({ activeProjectId: projectId });
        if (projectId) {
          get().ensureProject(projectId);
        }
      },

      ensureProject: (projectId) => {
        set((state) => {
          if (state.projects[projectId]) return state;
          return {
            projects: { ...state.projects, [projectId]: defaultProjectData() },
          };
        });
      },

      getProjectData: (projectId) => {
        return get().projects[projectId] || defaultProjectData();
      },

      // ========== 镜头 CRUD ==========

      addShot: (shot) => {
        set((state) => {
          if (!state.activeProjectId) return state;
          const project = state.projects[state.activeProjectId] || defaultProjectData();
          return {
            projects: {
              ...state.projects,
              [state.activeProjectId]: { ...project, shots: [...project.shots, shot] },
            },
          };
        });
      },

      addShots: (shots) => {
        set((state) => {
          if (!state.activeProjectId || shots.length === 0) return state;
          const project = state.projects[state.activeProjectId] || defaultProjectData();
          return {
            projects: {
              ...state.projects,
              [state.activeProjectId]: { ...project, shots: [...project.shots, ...shots] },
            },
          };
        });
      },

      updateShot: (shotId, updates) => {
        set((state) => {
          if (!state.activeProjectId) return state;
          const project = state.projects[state.activeProjectId];
          if (!project) return state;
          return {
            projects: {
              ...state.projects,
              [state.activeProjectId]: {
                ...project,
                shots: project.shots.map((s) => (s.id === shotId ? { ...s, ...updates } : s)),
              },
            },
          };
        });
      },

      removeShot: (shotId) => {
        set((state) => {
          if (!state.activeProjectId) return state;
          const project = state.projects[state.activeProjectId];
          if (!project) return state;
          return {
            projects: {
              ...state.projects,
              [state.activeProjectId]: {
                ...project,
                shots: project.shots.filter((s) => s.id !== shotId),
              },
            },
            editingShotId: state.editingShotId === shotId ? null : state.editingShotId,
          };
        });
      },

      setShots: (shots) => {
        set((state) => {
          if (!state.activeProjectId) return state;
          const project = state.projects[state.activeProjectId] || defaultProjectData();
          return {
            projects: {
              ...state.projects,
              [state.activeProjectId]: { ...project, shots },
            },
          };
        });
      },

      // ========== 配置 ==========

      updateConfig: (config) => {
        set((state) => {
          if (!state.activeProjectId) return state;
          const project = state.projects[state.activeProjectId] || defaultProjectData();
          return {
            projects: {
              ...state.projects,
              [state.activeProjectId]: {
                ...project,
                config: { ...project.config, ...config },
              },
            },
          };
        });
      },

      // ========== 连续性锚 ==========

      updateAnchor: (anchor) => {
        set((state) => {
          if (!state.activeProjectId) return state;
          const project = state.projects[state.activeProjectId] || defaultProjectData();
          return {
            projects: {
              ...state.projects,
              [state.activeProjectId]: { ...project, anchor },
            },
          };
        });
      },

      // ========== UI ==========

      setEditingShotId: (shotId) => set({ editingShotId: shotId }),
      setActivePage: (page) => set({ activePage: page }),

      reset: () => set(initialState),
    }),
    {
      name: 'moyin-h3-store',
      version: 1,
      storage: createJSONStorage(() => createProjectScopedStorage('h3')),
      partialize: (state) => {
        const pid = state.activeProjectId;
        let projectData = null;
        if (pid && state.projects[pid]) {
          projectData = state.projects[pid];
        }
        return {
          activeProjectId: pid,
          projectData,
          // Don't persist: editingShotId / activePage (transient UI state)
        };
      },
      merge: (persisted: any, current: any) => {
        if (!persisted) return current;
        const migrateProjectData = (pd: any) => normalizeProjectData(pd);

        // Legacy format (projects Record)
        if (persisted.projects && typeof persisted.projects === 'object') {
          const migratedProjects: any = {};
          for (const [k, v] of Object.entries(persisted.projects)) {
            migratedProjects[k] = migrateProjectData(v);
          }
          return { ...current, ...persisted, projects: migratedProjects };
        }

        // Per-project format
        const { activeProjectId: pid, projectData } = persisted;
        const updates: any = { ...current };
        if (pid) updates.activeProjectId = pid;
        if (pid && projectData) {
          updates.projects = { ...current.projects, [pid]: migrateProjectData(projectData) };
        }
        return updates;
      },
    }
  )
);

// ==================== Selectors ====================

/** 获取当前活跃项目的 H3 数据 */
export const useActiveH3Project = (): H3ProjectData | null => {
  return useH3Store((state) => {
    if (!state.activeProjectId) return null;
    return state.projects[state.activeProjectId] || null;
  });
};

/** 获取当前项目的镜头列表 */
export const useH3Shots = (): H3Shot[] => {
  return useH3Store((state) => {
    if (!state.activeProjectId) return [];
    return state.projects[state.activeProjectId]?.shots || [];
  });
};

// ==================== 连续性辅助（纯函数，可单测） ====================

/**
 * 镜头链顺序：连续性以「叙事顺序」为准而非数组插入顺序。
 * - 来自导演台的分镜按 sourceSceneId 升序（分镜 id 即叙事顺序）
 * - 手动镜头按创建时间；与导演台镜头混合时，导演台镜头排在手动镜头之前
 */
export function orderShotsForContinuity(shots: H3Shot[]): H3Shot[] {
  return [...shots].sort((a, b) => {
    const aScene = a.sourceSceneId;
    const bScene = b.sourceSceneId;
    if (aScene != null && bScene != null) return aScene - bScene;
    if (aScene != null) return -1;
    if (bScene != null) return 1;
    return a.createdAt - b.createdAt;
  });
}

/** 获取某镜头的前一镜（按镜头链顺序）；没有则返回 null */
export function getPreviousShot(shots: H3Shot[], shotId: string): H3Shot | null {
  const ordered = orderShotsForContinuity(shots);
  const index = ordered.findIndex((s) => s.id === shotId);
  if (index <= 0) return null;
  return ordered[index - 1];
}
