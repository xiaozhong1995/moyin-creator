import { z } from 'zod';
import { useScriptStore } from '@/stores/script-store';
import { buildEpisodePlanningContext } from '@/lib/story-planning/context-builder';
import { understandScene } from '@/lib/story-planning/scene-understanding-service';
import { planSceneBeats } from '@/lib/story-planning/beat-planner';
import { planSceneShots } from '@/lib/story-planning/shot-planner';
import { planScenePrompts } from '@/lib/story-planning/prompt-planner';
import { storyArtifactRepository } from '@/lib/story-planning/orchestration';
import type { ArtifactEnvelope, SceneUnderstanding, StoryBeatPlan, ShotPlan } from '@/lib/story-planning/contracts';
import type { AgentTool } from '../agent-tool-registry';

const sceneScope = z.object({ episodeIndex: z.number().int().positive(), sceneId: z.string().min(1) });

function resolveSceneContext(projectId: string, episodeIndex: number, sceneId: string) {
  const project = useScriptStore.getState().projects[projectId];
  if (!project) throw new Error('PROJECT_NOT_FOUND');
  const context = buildEpisodePlanningContext(projectId, project, episodeIndex).find(item => item.scene.id === sceneId);
  if (!context) throw new Error('SCENE_NOT_FOUND');
  return context;
}

function assertAgentScope(input: z.infer<typeof sceneScope>, context: Parameters<AgentTool<unknown, unknown>['execute']>[1]) {
  if (context.scope.episodeIndex !== undefined && context.scope.episodeIndex !== input.episodeIndex) throw new Error('AGENT_SCOPE_EPISODE_DENIED');
  if (context.scope.sceneId && context.scope.sceneId !== input.sceneId) throw new Error('AGENT_SCOPE_SCENE_DENIED');
}

async function artifact(projectId: string, value: { meta: ArtifactEnvelope['meta']; data: unknown; rawResponse: string }) {
  const envelope: ArtifactEnvelope = { meta: value.meta, status: 'validated', data: value.data as Record<string, unknown>, warnings: [] };
  await storyArtifactRepository.save(projectId, envelope, value.rawResponse);
  return envelope;
}

export const planSceneBeatsTool: AgentTool<z.infer<typeof sceneScope>, { understandingArtifactId: string; beatArtifactId: string; beatCount: number }> = {
  name: 'plan_scene_beats', description: 'Create scene-understanding and beat artifacts for one authorized scene.', sideEffect: 'draft',
  inputSchema: sceneScope,
  outputSchema: z.object({ understandingArtifactId: z.string(), beatArtifactId: z.string(), beatCount: z.number().int().nonnegative() }),
  async execute(input, context) {
    assertAgentScope(input, context);
    const scene = resolveSceneContext(context.projectId, input.episodeIndex, input.sceneId);
    const understanding = await understandScene(scene, context.runId, context.taskId, context.signal);
    const beats = await planSceneBeats(scene, understanding, context.runId, context.taskId, context.signal);
    await artifact(context.projectId, understanding);
    await artifact(context.projectId, beats);
    return { understandingArtifactId: understanding.meta.artifactId, beatArtifactId: beats.meta.artifactId, beatCount: beats.data.beats.length };
  },
};

export const planSceneShotsTool: AgentTool<z.infer<typeof sceneScope> & { understandingArtifactId: string; beatArtifactId: string }, { shotArtifactId: string; shotCount: number }> = {
  name: 'plan_scene_shots', description: 'Create a shot-plan artifact from approved stage artifacts for one authorized scene.', sideEffect: 'draft',
  inputSchema: sceneScope.extend({ understandingArtifactId: z.string().min(1), beatArtifactId: z.string().min(1) }),
  outputSchema: z.object({ shotArtifactId: z.string(), shotCount: z.number().int().nonnegative() }),
  async execute(input, context) {
    assertAgentScope(input, context);
    const scene = resolveSceneContext(context.projectId, input.episodeIndex, input.sceneId);
    const [understanding, beats] = await Promise.all([
      storyArtifactRepository.get(context.projectId, input.understandingArtifactId),
      storyArtifactRepository.get(context.projectId, input.beatArtifactId),
    ]);
    if (!understanding || !beats || understanding.meta.artifactType !== 'scene-understanding' || beats.meta.artifactType !== 'story-beat-plan') throw new Error('AGENT_STAGE_ARTIFACT_NOT_FOUND');
    const shots = await planSceneShots(scene, { meta: understanding.meta, data: understanding.data as SceneUnderstanding }, { meta: beats.meta, data: beats.data as StoryBeatPlan }, context.runId, context.taskId, context.signal);
    await artifact(context.projectId, shots);
    return { shotArtifactId: shots.meta.artifactId, shotCount: shots.data.shots.length };
  },
};

export const writePromptBundlesTool: AgentTool<z.infer<typeof sceneScope> & { shotArtifactId: string }, { promptArtifactId: string; promptCount: number }> = {
  name: 'write_prompt_bundles', description: 'Write image, video and end-frame prompt bundles from a scene shot plan.', sideEffect: 'draft',
  inputSchema: sceneScope.extend({ shotArtifactId: z.string().min(1) }),
  outputSchema: z.object({ promptArtifactId: z.string(), promptCount: z.number().int().nonnegative() }),
  async execute(input, context) {
    assertAgentScope(input, context);
    const scene = resolveSceneContext(context.projectId, input.episodeIndex, input.sceneId);
    const shots = await storyArtifactRepository.get(context.projectId, input.shotArtifactId);
    if (!shots || shots.meta.artifactType !== 'shot-plan') throw new Error('AGENT_STAGE_ARTIFACT_NOT_FOUND');
    const prompts = await planScenePrompts(scene, { meta: shots.meta, data: shots.data as ShotPlan }, context.runId, context.taskId, context.signal);
    await artifact(context.projectId, prompts);
    return { promptArtifactId: prompts.meta.artifactId, promptCount: prompts.data.bundles.length };
  },
};
