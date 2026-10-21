import { nanoid } from 'nanoid';
import type { CameraAngle, MovementSpeed, Shot, ShotPlanningIssue } from '@/types/script';
import type { PromptBundleSet, ShotPlan } from './contracts';

/**
 * 规划产物里的 cameraAngle 是自由文本（模型常写 'eye' / 'eye level' / '过肩'），
 * Shot.cameraAngle 是固定枚举。这里只做**确定性**归一：能对上就写，对不上就不写，
 * 绝不猜一个角度出来（错误的角度比缺失的角度更糟，会污染后续生图）。
 */
const CAMERA_ANGLE_ALIASES: Record<string, CameraAngle> = {
  'eye': 'eye-level',
  'eye-level': 'eye-level',
  'eye level': 'eye-level',
  '平视': 'eye-level',
  'high': 'high-angle',
  'high-angle': 'high-angle',
  'high angle': 'high-angle',
  '俯拍': 'high-angle',
  'low': 'low-angle',
  'low-angle': 'low-angle',
  'low angle': 'low-angle',
  '仰拍': 'low-angle',
  'birds-eye': 'birds-eye',
  "bird's-eye": 'birds-eye',
  'birds eye': 'birds-eye',
  '鸟瞰': 'birds-eye',
  'worms-eye': 'worms-eye',
  "worm's-eye": 'worms-eye',
  'worms eye': 'worms-eye',
  '虫视': 'worms-eye',
  'over-shoulder': 'over-shoulder',
  'over the shoulder': 'over-shoulder',
  '过肩': 'over-shoulder',
  'side': 'side-angle',
  'side-angle': 'side-angle',
  '侧拍': 'side-angle',
  'dutch': 'dutch-angle',
  'dutch-angle': 'dutch-angle',
  '荷兰角': 'dutch-angle',
  'third-person': 'third-person',
  '第三人称': 'third-person',
};

export function normalizeCameraAngle(raw?: string): CameraAngle | undefined {
  if (!raw) return undefined;
  return CAMERA_ANGLE_ALIASES[raw.trim().toLowerCase()];
}

/**
 * 规划产物的 movementSpeed 枚举是 ['static','slow','normal','fast','whip']，
 * Shot 的 MovementSpeed 是 ['very-slow','slow','normal','fast','very-fast']。
 * 'static' 不映射：镜头静止已经由 cameraMovement 表达，这里再写一个近似值会自相矛盾。
 */
export function normalizeMovementSpeed(raw?: string): MovementSpeed | undefined {
  const value = raw?.trim().toLowerCase();
  if (!value) return undefined;
  if (value === 'whip') return 'very-fast';
  if (value === 'slow' || value === 'normal' || value === 'fast' || value === 'very-slow' || value === 'very-fast') {
    return value;
  }
  return undefined;
}

function toPlanningIssues(issues: ReadonlyArray<{
  code: string;
  severity: 'info' | 'warning' | 'error';
  message: string;
  field?: string;
  suggestedFix?: string;
}> | undefined): ShotPlanningIssue[] | undefined {
  if (!issues?.length) return undefined;
  return issues.map(issue => ({
    code: issue.code,
    severity: issue.severity,
    message: issue.message,
    field: issue.field,
    suggestedFix: issue.suggestedFix,
  }));
}

export function mapPlanToShots(input: {
  projectId: string;
  episodeId: string;
  sceneId: string;
  sceneName?: string;
  sceneLocation: string;
  episodeIndex: number;
  shotPlan: ShotPlan;
  prompts: PromptBundleSet;
  runId: string;
  promptArtifactId: string;
  reviewArtifactId: string;
  sourceHash: string;
  startIndex: number;
  characters?: Array<{ id: string; name: string }>;
  /**
   * 质检判定为 error 的镜头 id。这些镜头照常写入项目，只是标记为待修订 ——
   * 整集否决会让"55 个镜头里坏 5 个"变成"55 个全废"，实测代价极高。
   */
  blockingShotIds?: ReadonlySet<string>;
  /** 质检有 warning（但没有 error）的镜头 id */
  warningShotIds?: ReadonlySet<string>;
  /**
   * 全部质检条目。逐镜头挂到 Shot.planning.reviewIssues 上，
   * 这样分镜列表/属性面板能直接显示「为什么这个镜头待修订」。
   */
  reviewIssues?: ReadonlyArray<{
    code: string;
    severity: 'info' | 'warning' | 'error';
    message: string;
    plannedShotId?: string;
    field?: string;
    suggestedFix?: string;
  }>;
}): Shot[] {
  const promptMap = new Map(input.prompts.bundles.map(bundle => [bundle.plannedShotId, bundle]));
  const characterIdByName = new Map((input.characters || []).map(character => [character.name.trim(), character.id]));
  return input.shotPlan.shots.map((planned, index) => {
    const prompt = promptMap.get(planned.id);
    const characters = Object.keys(planned.continuity.screenSide).filter(name => name !== 'doorway');
    return {
      id: 'shot_' + nanoid(),
      index: input.startIndex + index,
      episodeId: input.episodeId,
      sceneRefId: input.sceneId,
      actionSummary: planned.action,
      visualDescription: planned.visualDescription,
      cameraMovement: planned.cameraMovement,
      cameraAngle: normalizeCameraAngle(planned.cameraAngle),
      movementSpeed: normalizeMovementSpeed(planned.movementSpeed),
      shotSize: planned.shotSize,
      duration: planned.duration,
      durationReason: planned.durationReason,
      durationSource: planned.durationSource,
      startState: planned.startState,
      endState: planned.endState,
      imagePrompt: prompt?.imagePrompt,
      imagePromptZh: prompt?.imagePromptZh,
      videoPrompt: prompt?.videoPrompt,
      videoPromptZh: prompt?.videoPromptZh,
      promptTimeline: prompt?.promptSections.actionTimeline,
      endFramePrompt: prompt?.endFramePrompt,
      endFramePromptZh: prompt?.endFramePromptZh,
      needsEndFrame: planned.needsEndFrame,
      dialogue: planned.dialogue,
      ambientSound: planned.ambientSound,
      soundEffect: planned.soundEffect,
      characterNames: characters,
      characterIds: characters
        .map(name => characterIdByName.get(name.trim()))
        .filter((id): id is string => Boolean(id)),
      characterVariations: {},
      narrativeFunction: planned.narrativeFunction,
      shotPurpose: planned.shotPurpose,
      visualFocus: planned.visualFocus,
      cameraPosition: planned.cameraPosition,
      characterBlocking: planned.characterBlocking,
      rhythm: planned.rhythm,
      continuityRef: {
        prevShotId: planned.continuity.previousShotId || null,
        nextShotId: null,
        prevEndFrameUrl: null,
        characterStates: {},
        lightingContinuity: planned.continuity.axis,
        flaggedIssues: [],
      },
      imageStatus: 'idle',
      imageProgress: 0,
      videoStatus: 'idle',
      videoProgress: 0,
      planning: {
        runId: input.runId,
        plannedShotId: planned.id,
        promptArtifactId: input.promptArtifactId,
        reviewArtifactId: input.reviewArtifactId,
        sourceHash: input.sourceHash,
        generationMode: 'ai-plan',
        // 逐镜头记录质检结论：blocked 的镜头需要在 UI 上突出显示以便人工修订
        reviewStatus: input.blockingShotIds?.has(planned.id)
          ? 'blocked'
          : input.warningShotIds?.has(planned.id) ? 'warning' : 'passed',
        reviewIssues: toPlanningIssues(
          input.reviewIssues?.filter(issue => issue.plannedShotId === planned.id),
        ),
        appliedAt: Date.now(),
      },
    };
  });
}
