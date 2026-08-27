import { nanoid } from 'nanoid';
import { fileStorage } from '@/lib/indexed-db-storage';
import { useScriptStore } from '@/stores/script-store';
import { useStoryPlanningStore } from '@/stores/story-planning-store';
import { useTaskCenterStore } from '@/stores/task-center-store';
import { ArtifactRepository } from './artifact-repository';
import { buildEpisodePlanningContext, getEpisodePlanningSource } from './context-builder';
import { understandScene } from './scene-understanding-service';
import { planSceneBeats } from './beat-planner';
import { planSceneShots } from './shot-planner';
import { planScenePrompts, repairScenePromptTimelines } from './prompt-planner';
import { reviewScenePlan } from './quality-reviewer';
import { mergeQualityReviews, reviewPromptSemantics } from './semantic-reviewer';
import { mapPlanToShots } from './mapper';
import { canonicalHash } from './hash';
import { validatePlanApproval } from './approval';
import type { PlanApproval, ShotPlanningRun } from './types';

export const storyArtifactRepository = new ArtifactRepository({
  getItem: key => Promise.resolve(fileStorage.getItem(key)),
  setItem: async (key, value) => { await fileStorage.setItem(key, value); },
});

function initialRun(projectId: string, episodeIndex: number, projectVersion: number, sourceHash: string): ShotPlanningRun {
  return {
    runId: 'run_' + nanoid(),
    taskId: 'task_' + nanoid(),
    projectId,
    episodeIndex,
    projectVersion,
    sourceHash,
    stage: 'understanding',
    artifacts: {},
    previewShots: [],
    canApply: false,
    errors: [],
  };
}

export interface PlanEpisodeOptions {
  taskId?: string;
  signal?: AbortSignal;
}

export interface RefineShotPlanScope {
  sceneId?: string;
  plannedShotIds?: string[];
}

export async function planEpisodeShots(projectId: string, episodeIndex: number, onProgress?: (message: string) => void, options: PlanEpisodeOptions = {}): Promise<ShotPlanningRun> {
  const project = useScriptStore.getState().projects[projectId];
  if (!project) throw new Error('项目不存在');
  const rawEpisode = getEpisodePlanningSource(project, episodeIndex);
  if (!rawEpisode) throw new Error('找不到目标集剧本');
  const sourceHash = await canonicalHash({
    projectUpdatedAt: project.updatedAt,
    episode: rawEpisode,
    scenes: project.scriptData?.scenes,
    characters: project.scriptData?.characters,
  });
  const previousRuns = Object.values(useStoryPlanningStore.getState().runs)
    .filter(previous => previous.projectId === projectId && previous.episodeIndex === episodeIndex && previous.stage !== 'approved');
  for (const previous of previousRuns) {
    await storyArtifactRepository.supersedeRun(projectId, previous.runId);
    previous.canApply = false;
    useStoryPlanningStore.getState().upsertRun(previous);
  }
  const run = initialRun(projectId, episodeIndex, project.updatedAt, sourceHash);
  const taskStore = useTaskCenterStore.getState();
  if (options.taskId) {
    const task = taskStore.tasks[options.taskId];
    if (!task || task.projectId !== projectId || task.kind !== 'story-planning' || task.scope.episodeIndex !== episodeIndex) {
      throw new Error('任务与目标集不匹配');
    }
    if (task.inputHash !== sourceHash) throw new Error('剧本已变更，不能恢复旧规划任务');
    run.taskId = task.id;
  } else {
    run.taskId = taskStore.enqueue({
      projectId,
      kind: 'story-planning',
      inputHash: sourceHash,
      scope: { episodeIndex },
      stage: 'understanding',
      progress: { current: 0, total: 5, message: '准备规划' },
      maxRetries: 3,
    });
  }
  taskStore.setStatus(run.taskId, 'running');
  useStoryPlanningStore.getState().upsertRun(run);

  try {
    const contexts = buildEpisodePlanningContext(projectId, project, episodeIndex);
    let startIndex = 1;
    for (const context of contexts) {
      if (options.signal?.aborted) throw new DOMException('任务已取消', 'AbortError');
      onProgress?.('理解场景：' + (context.scene.name || context.scene.location));
      const understanding = await understandScene(context, run.runId, run.taskId, options.signal);
      await storyArtifactRepository.save(projectId, { meta: understanding.meta, status: 'validated', data: understanding.data, warnings: [] }, understanding.rawResponse);
      taskStore.addArtifacts(run.taskId, [understanding.meta.artifactId]);
      taskStore.setCheckpoint(run.taskId, { stage: 'understanding', artifactIds: [understanding.meta.artifactId], itemIds: [context.scene.id] });
      run.artifacts[context.scene.id] = { understanding: { meta: understanding.meta, data: understanding.data } };

      run.stage = 'beats';
      taskStore.setProgress(run.taskId, { current: 1, total: 5, message: '规划节拍' }, 'beats');
      const beats = await planSceneBeats(context, understanding, run.runId, run.taskId, options.signal);
      await storyArtifactRepository.save(projectId, { meta: beats.meta, status: 'validated', data: beats.data, warnings: [] }, beats.rawResponse);
      taskStore.addArtifacts(run.taskId, [beats.meta.artifactId]);
      taskStore.setCheckpoint(run.taskId, { stage: 'beats', artifactIds: [beats.meta.artifactId], itemIds: [context.scene.id] });
      run.artifacts[context.scene.id].beats = { meta: beats.meta, data: beats.data };

      run.stage = 'shots';
      taskStore.setProgress(run.taskId, { current: 2, total: 5, message: '规划镜头' }, 'shots');
      const shots = await planSceneShots(context, understanding, beats, run.runId, run.taskId, options.signal);
      await storyArtifactRepository.save(projectId, { meta: shots.meta, status: 'validated', data: shots.data, warnings: [] }, shots.rawResponse);
      taskStore.addArtifacts(run.taskId, [shots.meta.artifactId]);
      taskStore.setCheckpoint(run.taskId, { stage: 'shots', artifactIds: [shots.meta.artifactId], itemIds: [context.scene.id] });
      run.artifacts[context.scene.id].shots = { meta: shots.meta, data: shots.data };

      run.stage = 'prompts';
      taskStore.setProgress(run.taskId, { current: 3, total: 5, message: '生成动态提示词' }, 'prompts');
      let prompts = await planScenePrompts(context, shots, run.runId, run.taskId, options.signal);
      await storyArtifactRepository.save(projectId, { meta: prompts.meta, status: 'validated', data: prompts.data, warnings: [] }, prompts.rawResponse);
      taskStore.addArtifacts(run.taskId, [prompts.meta.artifactId]);
      taskStore.setCheckpoint(run.taskId, { stage: 'prompts', artifactIds: [prompts.meta.artifactId], itemIds: [context.scene.id] });
      run.artifacts[context.scene.id].prompts = { meta: prompts.meta, data: prompts.data };

      run.stage = 'review';
      taskStore.setProgress(run.taskId, { current: 4, total: 5, message: '质量检查' }, 'review');
      let structuralReview = reviewScenePlan(shots.data, prompts.data);
      const repairedPrompts = await repairScenePromptTimelines(
        context,
        shots,
        prompts,
        structuralReview,
        run.runId,
        run.taskId,
        options.signal,
      );
      if (repairedPrompts) {
        await storyArtifactRepository.save(projectId, {
          meta: repairedPrompts.meta,
          status: 'validated',
          data: repairedPrompts.data,
          warnings: [],
        }, repairedPrompts.rawResponse);
        taskStore.addArtifacts(run.taskId, [repairedPrompts.meta.artifactId]);
        prompts = repairedPrompts;
        run.artifacts[context.scene.id].prompts = { meta: prompts.meta, data: prompts.data };
        structuralReview = reviewScenePlan(shots.data, prompts.data);
      }
      const reviewMeta = {
        ...prompts.meta,
        artifactId: 'art_' + nanoid(),
        artifactType: 'quality-review' as const,
        parentArtifactIds: [shots.meta.artifactId, prompts.meta.artifactId],
        sourceHash: await canonicalHash({ shots: shots.data, prompts: prompts.data }),
        createdAt: Date.now(),
      };
      const semanticReview = await reviewPromptSemantics({
        projectId,
        shots: shots.data,
        prompts: prompts.data,
        metadata: reviewMeta,
        signal: options.signal,
      });
      const review = mergeQualityReviews(structuralReview, semanticReview);
      await storyArtifactRepository.save(projectId, { meta: reviewMeta, status: review.passed ? 'validated' : 'blocked', data: review, warnings: [] });
      taskStore.addArtifacts(run.taskId, [reviewMeta.artifactId]);
      taskStore.setCheckpoint(run.taskId, { stage: 'review', artifactIds: [reviewMeta.artifactId], itemIds: [context.scene.id] });
      run.artifacts[context.scene.id].review = { meta: reviewMeta, data: review };
      run.previewShots.push(...mapPlanToShots({
        projectId,
        episodeId: project.scriptData?.episodes.find(item => item.index === episodeIndex)?.id || 'ep_' + episodeIndex,
        sceneId: context.scene.id,
        sceneLocation: context.scene.location,
        episodeIndex,
        shotPlan: shots.data,
        prompts: prompts.data,
        runId: run.runId,
        promptArtifactId: prompts.meta.artifactId,
        reviewArtifactId: reviewMeta.artifactId,
        sourceHash: run.sourceHash,
        startIndex,
        characters: context.characters.map(character => ({ id: character.id, name: character.name })),
      }));
      startIndex += shots.data.shots.length;
    }
    const reviews = Object.values(run.artifacts).map(item => item.review?.data).filter(Boolean);
    run.review = {
      passed: reviews.every(review => review!.passed),
      score: reviews.length ? Math.round(reviews.reduce((sum, review) => sum + review!.score, 0) / reviews.length) : 0,
      issues: reviews.flatMap(review => review!.issues),
      autoFixes: [],
    };
    run.stage = 'preview';
    run.canApply = Boolean(run.review.passed);
    taskStore.setProgress(run.taskId, { current: 5, total: 5, message: run.canApply ? '等待确认' : '质量检查未通过' }, 'preview');
    taskStore.setStatus(run.taskId, run.canApply ? 'paused' : 'failed', run.canApply ? undefined : { code: 'QUALITY_BLOCKED', message: '分镜质量检查未通过', retryable: false });
    useStoryPlanningStore.getState().upsertRun(run);
    return run;
  } catch (error) {
    run.stage = 'failed';
    run.errors.push(error instanceof Error ? error.message : String(error));
    useStoryPlanningStore.getState().upsertRun(run);
    taskStore.setStatus(run.taskId, 'failed', { code: 'PLANNING_FAILED', message: run.errors[0], retryable: true });
    throw error;
  }
}

export function applyEpisodeShotPlan(projectId: string, runId: string, approval: PlanApproval): ShotPlanningRun {
  const run = useStoryPlanningStore.getState().getRun(runId);
  if (!run || run.projectId !== projectId) throw new Error('规划结果不存在');
  const approvalResult = validatePlanApproval(run, approval);
  if (!approvalResult.valid) throw new Error(approvalResult.reason);
  const project = useScriptStore.getState().projects[projectId];
  if (!project || project.updatedAt !== run.projectVersion) throw new Error('项目已变更，请重新规划');
  const episode = project.scriptData?.episodes.find(item => item.index === run.episodeIndex);
  if (!episode) throw new Error('找不到目标集');
  run.previewShots = run.previewShots.map(shot => ({
    ...shot,
    planning: shot.planning ? { ...shot.planning, appliedAt: approval.approvedAt } : shot.planning,
  }));
  const applied = useScriptStore.getState().replaceEpisodeShots(projectId, episode.id, run.projectVersion, run.previewShots);
  if (!applied) throw new Error('项目已变更，请重新规划');
  run.approval = approval;
  run.application = { appliedAt: Date.now(), appliedBy: 'user' };
  run.stage = 'approved';
  useStoryPlanningStore.getState().upsertRun(run);
  useTaskCenterStore.getState().setStatus(run.taskId, 'completed');
  return run;
}

/**
 * Starts a new, auditable refinement run. P0 keeps the episode write boundary
 * atomic, so the final preview always contains a complete episode plan.
 */
export async function refineShotPlan(projectId: string, runId: string, scope: RefineShotPlanScope): Promise<ShotPlanningRun> {
  const previous = useStoryPlanningStore.getState().getRun(runId);
  if (!previous || previous.projectId !== projectId) throw new Error('原规划结果不存在');
  const refined = await planEpisodeShots(projectId, previous.episodeIndex);
  refined.refinementOf = { runId, ...scope };
  useStoryPlanningStore.getState().upsertRun(refined);
  return refined;
}
