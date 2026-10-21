/**
 * P1-9 分镜表格总览 —— 纯逻辑层（骨架实现）
 *
 * 设计规格：docs/fusion-design/p1-9-shot-table-overview.md（§4–§6）
 *
 * 本文件只含无副作用的纯函数，用于承载表格总览的核心语义：
 *   - 提示词覆盖的优先级解析（行级 > 全局[已物化到行] > 既有字段）
 *   - 「应用到所选行」的追加/替换变换（不修改既有 imagePrompt* 字段）
 *   - 按审查/媒体状态的筛选与排序
 *
 * 集成点（按设计文档在正式实施时接入，本骨架不改任何既有文件）：
 *   - SplitScene 追加可选字段 promptOverrides（director-store.ts）
 *   - 生成器读取 resolveEffectivePrompt（split-scenes.tsx 的生成路径）
 *   - 表格视图组件 shot-table-view.tsx（消费本模块）
 */

// ==================== 类型（结构最小化，避免依赖既有 store） ====================

export type PromptOverrideSource = 'table-global' | 'table-row' | 'manual';

export type PromptOverrideField = 'imagePrompt' | 'imagePromptZh' | 'videoPrompt';

export interface PromptOverrides {
  imagePrompt?: string;
  imagePromptZh?: string;
  videoPrompt?: string;
  source: PromptOverrideSource;
  updatedAt: number;
}

/** 表格行的最小结构视图（正式集成时替换为 SplitScene） */
export interface ShotTableRow {
  id: number;
  imagePrompt: string;
  imagePromptZh: string;
  videoPrompt: string;
  imageStatus: ShotMediaStatus;
  videoStatus: ShotMediaStatus;
  mediaReview?: { status: 'passed' | 'warning' | 'blocked'; score?: number };
  promptOverrides?: PromptOverrides;
}

export type ShotMediaStatus = 'idle' | 'uploading' | 'generating' | 'completed' | 'failed';

// ==================== 提示词覆盖解析 ====================

/**
 * 生成器读取点的纯函数。
 * 优先级：行级覆盖 > 既有字段（全局覆盖已由「应用到所选行」物化为行级，天然生效）。
 * 返回 undefined 表示「无覆盖且无既有值」——调用方按自身语义处理（通常回退默认提示词）。
 */
export function resolveEffectivePrompt(
  overrides: PromptOverrides | undefined,
  existing: string | undefined,
  field: PromptOverrideField,
): string | undefined {
  return overrides?.[field] ?? existing;
}

// ==================== 应用到所选行 ====================

export interface OverridePatch {
  field: PromptOverrideField;
  /** append 模式：追加到有效提示词尾部的文本；replace 模式：完整替换值 */
  value: string;
}

export type ApplyMode = 'append' | 'replace';

export interface ApplyOverrideResult<T> {
  scenes: T[];
  updatedIds: number[];
  rejected: Array<{ sceneId: number; reason: string }>;
}

/**
 * 「应用到所选行」的纯变换。
 * - append：新覆盖 = 有效提示词（既有覆盖 ?? 既有字段） + 追加文本，累加语义；
 * - replace：新覆盖 = value；value 为空（含纯空白）→ 该行 rejected（P1-9 §7.2「替换模式不能为空」）。
 * 只写入 promptOverrides，绝不修改 imagePrompt* / imagePromptZh* / videoPrompt*。
 */
export function applyOverrideToShots<T extends ShotTableRow>(
  scenes: T[],
  ids: number[],
  patch: OverridePatch,
  mode: ApplyMode,
  source: PromptOverrideSource = 'table-global',
  now: () => number = Date.now,
): ApplyOverrideResult<T> {
  const idSet = new Set(ids);
  const updatedIds: number[] = [];
  const rejected: ApplyOverrideResult<T>['rejected'] = [];

  const next = scenes.map((scene) => {
    if (!idSet.has(scene.id)) return scene;

    if (mode === 'replace' && !patch.value.trim()) {
      rejected.push({ sceneId: scene.id, reason: '替换模式不能为空' });
      return scene;
    }

    const base =
      mode === 'append'
        ? (resolveEffectivePrompt(scene.promptOverrides, scene[patch.field], patch.field) ?? '')
        : '';
    const value = mode === 'append' ? base + patch.value : patch.value;

    const nextOverrides: PromptOverrides = {
      ...scene.promptOverrides,
      [patch.field]: value,
      source,
      updatedAt: now(),
    };
    updatedIds.push(scene.id);
    return { ...scene, promptOverrides: nextOverrides };
  });

  return { scenes: next, updatedIds, rejected };
}

// ==================== 筛选 ====================

export interface ShotFilter {
  review?: 'blocked' | 'warning' | 'unreviewed' | 'all';
  status?: 'no-image' | 'no-video' | 'failed' | 'all';
}

/** 审查筛选：mediaReview 未实现/未审查 → 'unreviewed'；status 缺失视为未审查 */
export function matchesReviewFilter(
  row: Pick<ShotTableRow, 'mediaReview'>,
  review: NonNullable<ShotFilter['review']>,
): boolean {
  const status = row.mediaReview?.status;
  switch (review) {
    case 'blocked':
      return status === 'blocked';
    case 'warning':
      return status === 'warning';
    case 'unreviewed':
      return status === undefined;
    case 'all':
      return true;
  }
}

export function matchesStatusFilter(
  row: Pick<ShotTableRow, 'imageStatus' | 'videoStatus'>,
  status: NonNullable<ShotFilter['status']>,
): boolean {
  switch (status) {
    case 'no-image':
      return row.imageStatus !== 'completed';
    case 'no-video':
      return row.videoStatus !== 'completed';
    case 'failed':
      return row.imageStatus === 'failed' || row.videoStatus === 'failed';
    case 'all':
      return true;
  }
}

export function filterShots<T extends ShotTableRow>(scenes: T[], filter: ShotFilter): T[] {
  return scenes.filter((scene) => {
    if (filter.review && filter.review !== 'all' && !matchesReviewFilter(scene, filter.review)) {
      return false;
    }
    if (filter.status && filter.status !== 'all' && !matchesStatusFilter(scene, filter.status)) {
      return false;
    }
    return true;
  });
}

// ==================== 排序 ====================

export interface ShotSort {
  by: 'ordinal' | 'review-score' | 'status';
  dir: 'asc' | 'desc';
}

/** 审查状态排序等级：blocked(0) < warning(1) < passed(2) < unreviewed(3) */
const REVIEW_RANK: Record<string, number> = { blocked: 0, warning: 1, passed: 2 };

function reviewRank(row: Pick<ShotTableRow, 'mediaReview'>): number {
  const status = row.mediaReview?.status;
  return status === undefined ? 3 : REVIEW_RANK[status] ?? 3;
}

export function sortShots<T extends ShotTableRow>(scenes: T[], sort: ShotSort): T[] {
  const dir = sort.dir === 'asc' ? 1 : -1;
  const list = [...scenes];
  list.sort((a, b) => {
    switch (sort.by) {
      case 'ordinal':
        return (a.id - b.id) * dir;
      case 'review-score': {
        const sa = a.mediaReview?.score ?? -1;
        const sb = b.mediaReview?.score ?? -1;
        return (sa - sb) * dir;
      }
      case 'status': {
        const ra = reviewRank(a);
        const rb = reviewRank(b);
        if (ra !== rb) return (ra - rb) * dir;
        // 同等级按镜头号稳定排序
        return (a.id - b.id) * dir;
      }
    }
  });
  return list;
}
