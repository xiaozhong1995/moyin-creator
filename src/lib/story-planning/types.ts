import type { EpisodeRawScript, ScriptCharacter, ScriptScene, Shot } from '@/types/script';
import type { MemoryContext } from '@/types/project-memory';
import type { ArtifactMeta, PromptBundle, QualityReview, SceneUnderstanding, ShotPlan, StoryBeatPlan } from './contracts';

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
  stage: 'understanding' | 'beats' | 'shots' | 'prompts' | 'review' | 'preview' | 'approved' | 'failed';
  artifacts: Record<string, ScenePlanningArtifacts>;
  previewShots: Shot[];
  review?: QualityReview;
  canApply: boolean;
  approval?: PlanApproval;
  application?: PlanApplication;
  refinementOf?: { runId: string; sceneId?: string; plannedShotIds?: string[] };
  errors: string[];
}
