import { nanoid } from 'nanoid';
import type { Shot } from '@/types/script';
import type { PromptBundleSet, ShotPlan } from './contracts';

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
      shotSize: planned.shotSize,
      duration: planned.duration,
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
        reviewStatus: 'passed',
        appliedAt: Date.now(),
      },
    };
  });
}
