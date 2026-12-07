// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
import {
  ClapperboardIcon,
  UsersIcon,
  VideoIcon,
  SettingsIcon,
  MapPinIcon,
  FileTextIcon,
  FilmIcon,
  SparklesIcon,
  PaletteIcon,
  LayoutDashboardIcon,
  FolderOpenIcon,
  NetworkIcon,
  ShellIcon,
  LucideIcon,
} from "lucide-react";
import { create } from "zustand";
import type { CharacterIdentityAnchors, CharacterNegativePrompt } from "@/types/script";

// Tab-based navigation (simpler flat structure)
export type Tab = "dashboard" | "overview" | "script" | "characters" | "scenes" | "freedom" | "director" | "sclass" | "h3studio" | "canvas" | "assets" | "media" | "export" | "settings";

export interface NavItem {
  id: Tab;
  label: string;
  icon: LucideIcon;
  phase?: string; // Optional phase indicator
}

// Main navigation items (top section - kept for backward compatibility)
export const mainNavItems: NavItem[] = [
  { id: "overview", label: "概览", icon: LayoutDashboardIcon },
  { id: "script", label: "剧本", icon: FileTextIcon, phase: "01" },
  { id: "characters", label: "角色", icon: UsersIcon, phase: "02" },
  { id: "scenes", label: "场景", icon: MapPinIcon, phase: "02" },
  { id: "director", label: "导演", icon: ClapperboardIcon, phase: "03" },
  { id: "sclass", label: "S级", icon: SparklesIcon, phase: "03" },
  { id: "h3studio", label: "H3工作台", icon: ShellIcon, phase: "03" },
  { id: "assets", label: "资产", icon: FolderOpenIcon },
  { id: "media", label: "素材", icon: VideoIcon },
  { id: "export", label: "导出", icon: FilmIcon, phase: "04" },
  { id: "freedom", label: "自由", icon: PaletteIcon, phase: "02" },
];

// Grouped navigation for streamlined sidebar (main pipeline vs utility tools)
export type ProductionEngineTab = "director" | "sclass" | "h3studio";

export interface ReturnContext {
  fromTab: Tab;
  label: string;
  hint?: string;
}

export interface QuickAssetDrawerState {
  type: "character" | "scene";
  title: string;
}

export const primaryWorkflowNavItems: Array<{
  id: Tab | "production";
  label: string;
  icon: LucideIcon;
  phase?: string;
  tooltip: string;
  matchTabs: Tab[];
}> = [
  { id: "overview", label: "概览", icon: LayoutDashboardIcon, tooltip: "项目总览与进度驾驶舱", matchTabs: ["overview"] },
  { id: "script", label: "剧本", icon: FileTextIcon, phase: "01", tooltip: "01 · 剧本导入、拆解与 AI 校准", matchTabs: ["script"] },
  { id: "characters", label: "资产", icon: UsersIcon, phase: "02", tooltip: "02 · 角色、场景、风格与道具库", matchTabs: ["characters", "scenes", "assets"] },
  { id: "production", label: "制作", icon: ClapperboardIcon, phase: "03", tooltip: "03 · 分镜出片工作台（导演台 / S级 / H3 / 关系画布）", matchTabs: ["director", "sclass", "h3studio", "canvas"] },
  { id: "export", label: "导出", icon: FilmIcon, phase: "04", tooltip: "04 · 全引擎成片汇总与导出", matchTabs: ["export"] },
];

export const utilityNavItems: Array<{
  id: Tab;
  label: string;
  icon: LucideIcon;
  tooltip: string;
}> = [
  { id: "freedom", label: "自由", icon: PaletteIcon, tooltip: "自由创作画布（独立工具）" },
  { id: "media", label: "素材", icon: VideoIcon, tooltip: "项目媒体素材库" },
];

// Bottom navigation items
export const bottomNavItems: NavItem[] = [
  { id: "settings", label: "设置", icon: SettingsIcon },
];

// Legacy exports for compatibility
export type Stage = "script" | "assets" | "director" | "export";
export interface StageConfig {
  id: Stage;
  label: string;
  phase: string;
  icon: LucideIcon;
  tabs: Tab[];
}
export const stages: StageConfig[] = [
  { id: "script", label: "剧本", phase: "Phase 01", icon: FileTextIcon, tabs: ["script"] },
  { id: "assets", label: "角色与场景", phase: "Phase 02", icon: UsersIcon, tabs: ["characters", "scenes"] },
  { id: "director", label: "导演工作台", phase: "Phase 03", icon: ClapperboardIcon, tabs: ["director"] },
  { id: "export", label: "成片与导出", phase: "Phase 04", icon: FilmIcon, tabs: ["export"] },
];

export const tabs: { [key in Tab]: { icon: LucideIcon; label: string; stage?: Stage } } = {
  dashboard: { icon: FileTextIcon, label: "项目" },
  overview: { icon: LayoutDashboardIcon, label: "概览" },
  script: { icon: FileTextIcon, label: "剧本", stage: "script" },
  characters: { icon: UsersIcon, label: "角色", stage: "assets" },
  scenes: { icon: MapPinIcon, label: "场景", stage: "assets" },
  freedom: { icon: PaletteIcon, label: "自由" },
  director: { icon: ClapperboardIcon, label: "导演", stage: "director" },
  sclass: { icon: SparklesIcon, label: "S级", stage: "director" },
  h3studio: { icon: ShellIcon, label: "H3工作台" },
  canvas: { icon: NetworkIcon, label: "关系画布", stage: "director" },
  assets: { icon: FolderOpenIcon, label: "资产" },
  media: { icon: VideoIcon, label: "素材" },
  export: { icon: FilmIcon, label: "导出", stage: "export" },
  settings: { icon: SettingsIcon, label: "设置" },
};

// Data passed from script panel to director
export interface PendingDirectorData {
  storyPrompt: string; // Combined action + dialogue
  characterNames?: string[];
  sceneLocation?: string;
  sceneTime?: string;
  shotId?: string; // Source shot ID for reference
  // Auto-fill parameters
  sceneCount?: number; // 1 for single shot, N for scene with N shots
  styleId?: string; // Visual style from script
  sourceType?: 'shot' | 'scene' | 'episode'; // What triggered this jump
  // 集作用域透传
  sourceEpisodeIndex?: number;
  sourceEpisodeId?: string;
}

// Data passed from script panel to character library
export interface PendingCharacterData {
  name: string;
  gender?: string;
  age?: string;
  personality?: string;
  role?: string;
  traits?: string;
  skills?: string;
  keyActions?: string;
  appearance?: string;
  relationships?: string;
  tags?: string[];    // 角色标签
  notes?: string;     // 角色备注
  styleId?: string;
  // 集作用域透传
  sourceEpisodeIndex?: number;
  sourceEpisodeId?: string;
  // === 年代信息（从剧本元数据传递）===
  storyYear?: number;  // 故事年份，如 2002
  era?: string;        // 时代背景描述
  // === 提示词语言偏好（从剧本面板透传）===
  promptLanguage?: import('@/types/script').PromptLanguage;  // 'zh' | 'en' | 'zh+en'
  // === 专业角色设计字段（世界级大师生成） ===
  visualPromptEn?: string;  // 英文视觉提示词
  visualPromptZh?: string;  // 中文视觉提示词
  // === 6层身份锚点（角色一致性） ===
  identityAnchors?: CharacterIdentityAnchors;  // 身份锚点 - 6层特征锁定
  negativePrompt?: CharacterNegativePrompt;    // 负面提示词
  // === 多阶段角色支持 ===
  stageInfo?: {
    stageName: string;
    episodeRange: [number, number];
    ageDescription?: string;
  };
  consistencyElements?: {
    facialFeatures?: string;
    bodyType?: string;
    uniqueMarks?: string;
  };
}

// Data passed from script panel to scene library
export interface PendingSceneData {
  // === 基础信息 ===
  name: string;
  location: string;
  time?: string;
  atmosphere?: string;
  styleId?: string;
  tags?: string[];        // 场景标签
  notes?: string;         // 场景备注
  // 来源剧本场景 ID（用于场景库反向关联与重新生成）
  sourceScriptSceneId?: string;
  // 指定复用的场景库父场景 ID（画廊「重新生成联合图」时指向已存在的场景，不新建）
  targetParentSceneId?: string;
  // 集作用域透传
  sourceEpisodeIndex?: number;
  sourceEpisodeId?: string;
  // 提示词语言偏好
  promptLanguage?: import('@/types/script').PromptLanguage;
  
  // === 专业场景设计（完整传递）===
  visualPrompt?: string;       // 中文视觉描述
  visualPromptEn?: string;     // 英文视觉描述
  architectureStyle?: string;  // 建筑风格
  lightingDesign?: string;     // 光影设计
  colorPalette?: string;       // 色彩基调
  eraDetails?: string;         // 时代特征
  keyProps?: string[];         // 关键道具
  spatialLayout?: string;      // 空间布局
  
  // === 多视角联合图数据 ===
  viewpoints?: PendingViewpointData[];           // 视角列表
  contactSheetPrompts?: ContactSheetPromptSet[]; // 联合图提示词（可能多张）
}

// 待生成的视角数据
export interface PendingViewpointData {
  id: string;           // 视角ID
  name: string;         // 中文名：餐桌区、沙发区
  nameEn: string;       // 英文名
  shotIds: string[];    // 关联的分镜ID
  shotIndexes: number[]; // 关联的分镜序号（用于展示）
  keyProps: string[];   // 道具（中文）
  keyPropsEn: string[]; // 道具（英文）
  gridIndex: number;    // 在联合图中的位置
  pageIndex: number;    // 属于第几张联合图（从0开始）
}

// 联合图提示词集合（支持多张）
export interface ContactSheetPromptSet {
  pageIndex: number;          // 第几张联合图（从0开始）
  prompt: string;             // 英文提示词
  promptZh: string;           // 中文提示词
  viewpointIds: string[];     // 包含哪些视角ID
  gridLayout: { rows: number; cols: number };
}

interface MediaPanelStore {
  activeTab: Tab;
  activeStage: Stage;
  inProject: boolean; // Whether viewing a project or dashboard
  setActiveTab: (tab: Tab) => void;
  setActiveStage: (stage: Stage) => void;
  setInProject: (inProject: boolean) => void;
  // Episode scope (子项目作用域)
  activeEpisodeIndex: number | null;
  activeEpisodeScopeKey: string | null; // `${projectId}::ep-${episodeIndex}`
  enterEpisode: (index: number, projectId?: string) => void;
  selectEpisode: (index: number | null, projectId?: string) => void;
  backToSeries: () => void;
  // Production engine preference & cross-step return context
  preferredProductionTab: ProductionEngineTab;
  setPreferredProductionTab: (tab: ProductionEngineTab) => void;
  returnContext: ReturnContext | null;
  setReturnContext: (ctx: ReturnContext | null) => void;
  returnToOrigin: () => void;
  // In-place asset generation drawer (zero page-jump)
  quickAssetDrawer: QuickAssetDrawerState | null;
  openQuickCharacterDrawer: (data: PendingCharacterData) => void;
  openQuickSceneDrawer: (data: PendingSceneData) => void;
  closeQuickAssetDrawer: () => void;
  highlightMediaId: string | null;
  requestRevealMedia: (mediaId: string) => void;
  clearHighlight: () => void;
  // Cross-panel data passing
  pendingDirectorData: PendingDirectorData | null;
  setPendingDirectorData: (data: PendingDirectorData | null) => void;
  goToDirectorWithData: (data: PendingDirectorData) => void;
  // Character library data passing
  pendingCharacterData: PendingCharacterData | null;
  setPendingCharacterData: (data: PendingCharacterData | null) => void;
  goToCharacterWithData: (data: PendingCharacterData) => void;
  // Scene library data passing
  pendingSceneData: PendingSceneData | null;
  setPendingSceneData: (data: PendingSceneData | null) => void;
  goToSceneWithData: (data: PendingSceneData) => void;
  // 场景批量生成队列（非持久化：按集批量/单场景重生成共用）
  pendingSceneQueue: PendingSceneData[];
  enqueuePendingScenes: (items: PendingSceneData[]) => void;
  shiftPendingSceneQueue: () => PendingSceneData | null;
}

export const useMediaPanelStore = create<MediaPanelStore>((set, get) => ({
  activeTab: "dashboard",
  activeStage: "script",
  inProject: false,
  setActiveTab: (tab) => {
    // Auto-update stage & preferred production engine based on tab
    const tabConfig = tabs[tab];
    const isProductionTab = tab === "director" || tab === "sclass" || tab === "h3studio";
    const productionPatch = isProductionTab ? { preferredProductionTab: tab as ProductionEngineTab } : {};
    const currentReturn = get().returnContext;
    const clearReturnPatch = currentReturn && currentReturn.fromTab === tab ? { returnContext: null } : {};

    if (tabConfig?.stage) {
      set({ activeTab: tab, activeStage: tabConfig.stage, inProject: true, ...productionPatch, ...clearReturnPatch });
    } else if (tab === "dashboard") {
      set({ activeTab: tab, inProject: false, activeEpisodeIndex: null, activeEpisodeScopeKey: null, returnContext: null });
    } else if (tab === "overview" || tab === "freedom" || tab === "h3studio" || tab === "assets" || tab === "media") {
      // 项目级 tab（无 stage 但属于项目内）
      set({
        activeTab: tab,
        activeStage: tab === "h3studio" ? "director" : tab === "assets" ? "assets" : get().activeStage,
        inProject: true,
        ...productionPatch,
        ...clearReturnPatch,
      });
    } else {
      set({ activeTab: tab, ...productionPatch, ...clearReturnPatch });
    }
  },
  setActiveStage: (stage) => {
    // Switch to first tab of the stage
    const stageConfig = stages.find(s => s.id === stage);
    if (stageConfig && stageConfig.tabs.length > 0) {
      set({ activeStage: stage, activeTab: stageConfig.tabs[0], inProject: true });
    }
  },
  setInProject: (inProject) => {
    if (!inProject) {
      set({ inProject: false, activeTab: "dashboard", activeEpisodeIndex: null, activeEpisodeScopeKey: null });
    } else {
      set({ inProject: true });
    }
  },
  // Episode scope
  activeEpisodeIndex: null,
  activeEpisodeScopeKey: null,
  enterEpisode: (index, projectId) => set({
    activeEpisodeIndex: index,
    activeEpisodeScopeKey: projectId ? `${projectId}::ep-${index}` : `default::ep-${index}`,
    activeTab: "script",
    activeStage: "script",
    inProject: true,
  }),
  selectEpisode: (index, projectId) => set({
    activeEpisodeIndex: index,
    activeEpisodeScopeKey: index == null ? null : (projectId ? `${projectId}::ep-${index}` : `default::ep-${index}`),
  }),
  backToSeries: () => set({
    activeEpisodeIndex: null,
    activeEpisodeScopeKey: null,
    activeTab: "overview",
  }),
  preferredProductionTab: "director",
  setPreferredProductionTab: (tab) => set({ preferredProductionTab: tab }),
  returnContext: null,
  setReturnContext: (ctx) => set({ returnContext: ctx }),
  returnToOrigin: () => {
    const ctx = get().returnContext;
    if (!ctx) return;
    set({ returnContext: null });
    get().setActiveTab(ctx.fromTab);
  },
  quickAssetDrawer: null,
  openQuickCharacterDrawer: (data) => set({
    pendingCharacterData: data,
    quickAssetDrawer: {
      type: "character",
      title: data.name || "新建角色",
    },
  }),
  openQuickSceneDrawer: (data) => set({
    pendingSceneData: data,
    quickAssetDrawer: {
      type: "scene",
      title: data.name || data.location || "新建场景",
    },
  }),
  closeQuickAssetDrawer: () => set({ quickAssetDrawer: null }),
  highlightMediaId: null,
  requestRevealMedia: (mediaId) =>
    set({ activeTab: "media", highlightMediaId: mediaId }),
  clearHighlight: () => set({ highlightMediaId: null }),
  // Cross-panel data passing
  pendingDirectorData: null,
  setPendingDirectorData: (data) => set({ pendingDirectorData: data }),
  goToDirectorWithData: (data) => set({
    pendingDirectorData: data,
    activeTab: "director",
    activeStage: "director",
    inProject: true,
  }),
  // Character library data passing
  pendingCharacterData: null,
  setPendingCharacterData: (data) => set({ pendingCharacterData: data }),
  goToCharacterWithData: (data) => {
    const prevTab = get().activeTab;
    set({
      pendingCharacterData: data,
      activeTab: "characters",
      activeStage: "assets",
      inProject: true,
      returnContext: prevTab !== "characters"
        ? {
            fromTab: prevTab,
            label: `返回${tabs[prevTab]?.label || '上一步'}`,
            hint: `正在为「${data.name}」生成角色设定图，保存后可一键返回`,
          }
        : get().returnContext,
    });
  },
  // Scene library data passing
  pendingSceneData: null,
  setPendingSceneData: (data) => set({ pendingSceneData: data }),
  goToSceneWithData: (data) => {
    const prevTab = get().activeTab;
    set({
      pendingSceneData: data,
      activeTab: "scenes",
      activeStage: "assets",
      inProject: true,
      returnContext: prevTab !== "scenes"
        ? {
            fromTab: prevTab,
            label: `返回${tabs[prevTab]?.label || '上一步'}`,
            hint: `正在为「${data.name || data.location}」生成场景参考图，保存后可一键返回`,
          }
        : get().returnContext,
    });
  },
  pendingSceneQueue: [],
  enqueuePendingScenes: (items) => set((state) => ({
    pendingSceneQueue: [...state.pendingSceneQueue, ...items],
  })),
  shiftPendingSceneQueue: () => {
    const queue = get().pendingSceneQueue;
    if (queue.length === 0) return null;
    const [first, ...rest] = queue;
    set({ pendingSceneQueue: rest });
    return first;
  },
}));
