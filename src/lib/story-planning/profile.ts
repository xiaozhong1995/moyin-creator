import type { PromptLanguage } from '@/types/script';

export type PlanningSpeedPreset = 'fast' | 'balanced' | 'thorough';

export type PlanningPromptLanguagePreference = 'auto' | PromptLanguage;

export interface PlanningProfile {
  /** 速度/质量档位：fast=极速单步, balanced=标准并发(默认), thorough=精修全阶段并发 */
  preset: PlanningSpeedPreset;
  /** 场景级与提示词批级最大并发数（1–6，默认 4，复用多 API Key 轮询） */
  concurrency: number;
  /** 两段式开关：开启后先极速产出分镜骨架供人工审阅微调，再批量扩写提示词 */
  twoStage: boolean;
  /** 提示词语言策略：auto 表示跟随项目 promptLanguage，不再硬编码双语 */
  promptLanguage: PlanningPromptLanguagePreference;
  /** 本次规划附加的导演指令（直接注入到规划与提示词 Prompt） */
  directorNote: string;
}

export interface ResolvedPlanningStrategy {
  preset: PlanningSpeedPreset;
  concurrency: number;
  twoStage: boolean;
  /** true 时单场 1 次 LLM 调用直接出 understanding+beats+shots（超长场自动回退分批） */
  singlePassStoryboard: boolean;
  /** 是否执行独立的镜头自审合并调用 */
  runShotMerge: boolean;
  /** 每批提示词扩写包含的镜头数 */
  promptBatchSize: number;
  /** true 时仅对 error 级硬校验问题触发修复，不被 warning 正则误触发重写 */
  repairOnlyErrors: boolean;
  /** 是否执行额外的独立 LLM 语义质检 */
  runSemanticReview: boolean;
  /** 是否启用免 meta 回显的精简 JSON 输出模式 */
  directJsonMode: boolean;
  /** 触发单场自动退回分步模式的原文字符阈值 */
  singlePassMaxChars: number;
  directorNote: string;
}

export const DEFAULT_PLANNING_PROFILE: PlanningProfile = {
  preset: 'balanced',
  concurrency: 4,
  twoStage: false,
  promptLanguage: 'auto',
  directorNote: '',
};

export const PLANNING_PRESET_LABELS: Record<PlanningSpeedPreset, { label: string; description: string }> = {
  fast: {
    label: '极速',
    description: '单场一次成镜 + 高并发 + 仅硬校验，1 集约 1 分钟',
  },
  balanced: {
    label: '标准',
    description: '单场一次成镜 + 并发 + 仅修阻断错，1 集约 1.5–2.5 分钟',
  },
  thorough: {
    label: '精修',
    description: '完整 5 阶段 + 自审合并 + 语义质检（全并发加速），1 集约 3–5 分钟',
  },
};

export function resolvePlanningStrategy(
  profile?: Partial<PlanningProfile> | null,
): ResolvedPlanningStrategy {
  const merged: PlanningProfile = {
    ...DEFAULT_PLANNING_PROFILE,
    ...(profile || {}),
  };
  const concurrency = Math.max(1, Math.min(6, Math.round(merged.concurrency || 4)));
  const directorNote = (merged.directorNote || '').trim();

  if (merged.preset === 'fast') {
    return {
      preset: 'fast',
      concurrency,
      twoStage: Boolean(merged.twoStage),
      singlePassStoryboard: true,
      runShotMerge: false,
      promptBatchSize: 6,
      repairOnlyErrors: true,
      runSemanticReview: false,
      directJsonMode: true,
      singlePassMaxChars: 2200,
      directorNote,
    };
  }

  if (merged.preset === 'thorough') {
    return {
      preset: 'thorough',
      concurrency,
      twoStage: Boolean(merged.twoStage),
      singlePassStoryboard: false,
      runShotMerge: true,
      promptBatchSize: 4,
      repairOnlyErrors: false,
      runSemanticReview: true,
      directJsonMode: true,
      singlePassMaxChars: 1500,
      directorNote,
    };
  }

  return {
    preset: 'balanced',
    concurrency,
    twoStage: Boolean(merged.twoStage),
    singlePassStoryboard: true,
    runShotMerge: false,
    promptBatchSize: 5,
    repairOnlyErrors: true,
    runSemanticReview: false,
    directJsonMode: true,
    singlePassMaxChars: 1600,
    directorNote,
  };
}

export function resolveEffectivePromptLanguage(
  profileLang?: PlanningPromptLanguagePreference,
  projectLang?: PromptLanguage,
): PromptLanguage {
  if (profileLang && profileLang !== 'auto') return profileLang;
  return projectLang || 'zh+en';
}

/**
 * Concurrency-bounded parallel map that preserves input order and honors AbortSignal.
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(items.length, Math.floor(concurrency || 1)));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runners = Array.from({ length: limit }, async () => {
    while (nextIndex < items.length) {
      if (signal?.aborted) {
        throw new DOMException('任务已取消', 'AbortError');
      }
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current], current);
    }
  });

  await Promise.all(runners);
  return results;
}
