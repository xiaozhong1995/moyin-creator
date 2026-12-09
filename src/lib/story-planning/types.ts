import type { EpisodeRawScript, PromptLanguage, ScriptCharacter, ScriptScene, Shot } from '@/types/script';
import type { MemoryContext } from '@/types/project-memory';
import type { ArtifactMeta, PromptBundle, QualityReview, SceneUnderstanding, ShotPlan, StoryBeatPlan } from './contracts';
import type { PlanningProfile, PlanningSpeedPreset } from './profile';

export interface PlanningSceneInput {
  projectId: string;
  scene: ScriptScene;
  rawScene: EpisodeRawScript['scenes'][number];
  characters: ScriptCharacter[];
  episodeIndex: number;
  episodeTitle: string;
  episodeSynopsis: string;
  keyEvents: string[];
  projectBackground: {
    title: string;
    genre?: string;
    era?: string;
    outline?: string;
    worldSetting?: string;
    themes?: string[];
  };
  memory: MemoryContext;
}

export interface ScenePlanningArtifacts {
  understanding?: { meta: ArtifactMeta; data: SceneUnderstanding };
  beats?: { meta: ArtifactMeta; data: StoryBeatPlan };
  shots?: { meta: ArtifactMeta; data: ShotPlan };
  prompts?: { meta: ArtifactMeta; data: { bundles: PromptBundle[] } };
  review?: { meta: ArtifactMeta; data: QualityReview };
}

/** A user decision bound to the exact previewed source revision. */
export interface PlanApproval {
  runId: string;
  approvedBy: 'user';
  approvedAt: number;
  projectVersion: number;
  sourceHash: string;
  note?: string;
  /**
   * 人工越过质量门禁的显式标记。
   * 质量检查未通过时，只有用户在前端明确确认过风险才允许写入 ——
   * 否则整轮规划会既拿不到结果、又没有任何修正入口（历史行为）。
   */
  qualityOverride?: boolean;
}

export interface PlanApplication {
  appliedAt: number;
  appliedBy: 'user';
}

export interface ShotPlanningRun {
  runId: string;
  taskId: string;
  projectId: string;
  episodeIndex: number;
  projectVersion: number;
  sourceHash: string;
  stage: 'understanding' | 'beats' | 'shots' | 'shots_ready' | 'merge' | 'prompts' | 'review' | 'preview' | 'approved' | 'failed';
  artifacts: Record<string, ScenePlanningArtifacts>;
  previewShots: Shot[];
  review?: QualityReview;
  canApply: boolean;
  /**
   * 草案模式（用户显式选择「AI 草案」）：
   * 质量检查照跑并把问题展示出来，但不作为写入的硬门禁。
   */
  draftMode?: boolean;
  /** 质检判定为 error / warning 的镜头 id（逐镜头标记，不否决整集） */
  blockingShotIds: string[];
  warningShotIds: string[];
  /** 本次规划使用的策略快照与语言 */
  profileSnapshot?: PlanningProfile;
  promptLanguage?: PromptLanguage;
  /** 本次规划真实耗时统计 */
  metrics?: {
    startedAt: number;
    finishedAt?: number;
    elapsedMs?: number;
    sceneCount: number;
    preset: PlanningSpeedPreset;
  };
  approval?: PlanApproval;
  application?: PlanApplication;
  refinementOf?: { runId: string; sceneId?: string; plannedShotIds?: string[] };
  errors: string[];
}
