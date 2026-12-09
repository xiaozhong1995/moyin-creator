import { nanoid } from 'nanoid';
import { fileStorage } from '@/lib/indexed-db-storage';
import { useScriptStore } from '@/stores/script-store';
import { useStoryPlanningStore } from '@/stores/story-planning-store';
import { useTaskCenterStore } from '@/stores/task-center-store';
import type { PromptLanguage } from '@/types/script';
import { ArtifactRepository } from './artifact-repository';
import { buildEpisodePlanningContext, getEpisodePlanningSource } from './context-builder';
import { understandScene } from './scene-understanding-service';
import { planSceneBeats } from './beat-planner';
import { resolveSceneShotBudget, resolveMaxShotDuration, planSceneShots } from './shot-planner';
import { mergeSceneShots } from './shot-merger';
import { planSceneStoryboardFast } from './fast-scene-planner';
import { planScenePrompts, repairScenePromptTimelines, rewriteSingleShotPrompt } from './prompt-planner';
import { reviewScenePlan } from './quality-reviewer';
import { mergeQualityReviews, reviewPromptSemantics } from './semantic-reviewer';
import { mapPlanToShots } from './mapper';
import { canonicalHash } from './hash';
import { validatePlanApproval } from './approval';
import {
  DEFAULT_PLANNING_PROFILE,
  resolveEffectivePromptLanguage,
  resolvePlanningStrategy,
  runWithConcurrency,
  type PlanningProfile,
  type ResolvedPlanningStrategy,
} from './profile';
import type { PlanApproval, PlanningSceneInput, ShotPlanningRun } from './types';
import type { QualityReview } from './contracts';

export const storyArtifactRepository = new ArtifactRepository({
  getItem: key => Promise.resolve(fileStorage.getItem(key)),
  setItem: async (key, value) => { await fileStorage.setItem(key, value); },
});

function initialRun(
  projectId: string,
  episodeIndex: number,
  projectVersion: number,
  sourceHash: string,
  profile: PlanningProfile,
  promptLanguage: PromptLanguage,
  sceneCount: number,
): ShotPlanningRun {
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
    blockingShotIds: [],
    warningShotIds: [],
    profileSnapshot: { ...profile },
    promptLanguage,
    metrics: {
      startedAt: Date.now(),
      sceneCount,
      preset: profile.preset,
    },
    errors: [],
  };
}

export interface PlanEpisodeOptions {
  taskId?: string;
  signal?: AbortSignal;
  mode?: 'ai-plan' | 'ai-plan-with-review';
  autoApply?: boolean;
  /** 可选覆盖 store 中的策略配置（档位/并发/两段式/语言/导演指令） */
  profile?: Partial<PlanningProfile>;
  /** 仅跑第一阶段分镜骨架（快捷覆盖 profile.twoStage） */
  twoStage?: boolean;
}

function buildPlanningSourceInput(
  project: ReturnType<typeof useScriptStore.getState>['projects'][string],
  episodeIndex: number,
  rawEpisode: unknown,
) {
  return {
    episode: rawEpisode,
    scenes: project.scriptData?.scenes,
    characters: project.scriptData?.characters,
    episodeIndex,
  };
}

/**
 * Rebuild ordered previewShots & aggregate review from run.artifacts in canonical scene order.
 */
function rebuildRunPreviewAndReview(
  project: ReturnType<typeof useScriptStore.getState>['projects'][string],
  contexts: PlanningSceneInput[],
  run: ShotPlanningRun,
): void {
  const episodeId = project.scriptData?.episodes.find(item => item.index === run.episodeIndex)?.id || 'ep_' + run.episodeIndex;
  const previewShots: ShotPlanningRun['previewShots'] = [];
  let startIndex = 1;

  for (const context of contexts) {
    const bucket = run.artifacts[context.scene.id];
    if (!bucket?.shots) continue;
    const review = bucket.review?.data;
    const promptsData = bucket.prompts?.data ?? { bundles: [] };
    const blockingIds = new Set(
      (review?.issues || [])
        .filter(issue => issue.severity === 'error' && typeof issue.plannedShotId === 'string')
        .map(issue => issue.plannedShotId!),
    );
    const warningIds = new Set(
      (review?.issues || [])
        .filter(issue => issue.severity === 'warning' && typeof issue.plannedShotId === 'string' && !blockingIds.has(issue.plannedShotId!))
        .map(issue => issue.plannedShotId!),
    );

    const mapped = mapPlanToShots({
      projectId: run.projectId,
      episodeId,
      sceneId: context.scene.id,
      sceneLocation: context.scene.location,
      episodeIndex: run.episodeIndex,
      shotPlan: bucket.shots.data,
      prompts: promptsData,
      runId: run.runId,
      promptArtifactId: bucket.prompts?.meta.artifactId || 'pending-prompts',
      reviewArtifactId: bucket.review?.meta.artifactId || 'pending-review',
      sourceHash: run.sourceHash,
      startIndex,
      characters: context.characters.map(character => ({ id: character.id, name: character.name })),
      reviewIssues: review?.issues,
      blockingShotIds: blockingIds,
      warningShotIds: warningIds,
    });
    previewShots.push(...mapped);
    startIndex += mapped.length;
  }

  run.previewShots = previewShots;
  const reviews = contexts
    .map(context => run.artifacts[context.scene.id]?.review?.data)
    .filter((item): item is QualityReview => Boolean(item));

  run.blockingShotIds = [...new Set(reviews.flatMap(review => (review.issues || [])
    .filter(issue => issue.severity === 'error' && typeof issue.plannedShotId === 'string')
    .map(issue => issue.plannedShotId!)))];
  run.warningShotIds = [...new Set(reviews.flatMap(review => (review.issues || [])
    .filter(issue => issue.severity === 'warning' && typeof issue.plannedShotId === 'string')
    .map(issue => issue.plannedShotId!)))]
    .filter(id => !run.blockingShotIds.includes(id));

  if (reviews.length > 0) {
    run.review = {
      passed: reviews.every(review => review.passed),
      score: Math.round(reviews.reduce((sum, review) => sum + review.score, 0) / reviews.length),
      issues: reviews.flatMap(review => review.issues),
      autoFixes: [],
    };
  } else {
    run.review = undefined;
  }
}

async function planSingleSceneStoryboard(input: {
  projectId: string;
  context: PlanningSceneInput;
  run: ShotPlanningRun;
  strategy: ResolvedPlanningStrategy;
  directorNote?: string;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
}) {
  const { projectId, context, run, strategy, onProgress, signal } = input;
  const taskStore = useTaskCenterStore.getState();
  const sceneLabel = context.scene.name || context.scene.location;
  const effectiveNote = input.directorNote ?? strategy.directorNote;
  const rawLen = (context.rawScene.content || '').length;
  const useSinglePass = strategy.singlePassStoryboard && rawLen <= strategy.singlePassMaxChars;

  if (useSinglePass) {
    onProgress?.(`快速拆镜（单步）：${sceneLabel}`);
    const fast = await planSceneStoryboardFast(context, run.runId, run.taskId, {
      directorNote: effectiveNote,
      signal,
    });
    await Promise.all([
      storyArtifactRepository.save(projectId, { meta: fast.understanding.meta, status: 'validated', data: fast.understanding.data, warnings: [] }, fast.understanding.rawResponse),
      storyArtifactRepository.save(projectId, { meta: fast.beats.meta, status: 'validated', data: fast.beats.data, warnings: [] }, fast.beats.rawResponse),
      storyArtifactRepository.save(projectId, { meta: fast.shots.meta, status: 'validated', data: fast.shots.data, warnings: [] }, fast.shots.rawResponse),
    ]);
    taskStore.addArtifacts(run.taskId, [fast.understanding.meta.artifactId, fast.beats.meta.artifactId, fast.shots.meta.artifactId]);
    run.artifacts[context.scene.id] = {
      understanding: { meta: fast.understanding.meta, data: fast.understanding.data },
      beats: { meta: fast.beats.meta, data: fast.beats.data },
      shots: { meta: fast.shots.meta, data: fast.shots.data },
    };
    return;
  }

  // Thorough / long-scene fallback: multi-stage pipeline
  onProgress?.(`理解场景：${sceneLabel}`);
  const understanding = await understandScene(context, run.runId, run.taskId, signal);
  await storyArtifactRepository.save(projectId, { meta: understanding.meta, status: 'validated', data: understanding.data, warnings: [] }, understanding.rawResponse);
  taskStore.addArtifacts(run.taskId, [understanding.meta.artifactId]);
  run.artifacts[context.scene.id] = { understanding: { meta: understanding.meta, data: understanding.data } };

  onProgress?.(`规划节拍：${sceneLabel}`);
  const beats = await planSceneBeats(context, understanding, run.runId, run.taskId, signal);
  await storyArtifactRepository.save(projectId, { meta: beats.meta, status: 'validated', data: beats.data, warnings: [] }, beats.rawResponse);
  taskStore.addArtifacts(run.taskId, [beats.meta.artifactId]);
  run.artifacts[context.scene.id].beats = { meta: beats.meta, data: beats.data };

  onProgress?.(`规划镜头：${sceneLabel}`);
  let shots = await planSceneShots(context, understanding, beats, run.runId, run.taskId, signal);
  await storyArtifactRepository.save(projectId, { meta: shots.meta, status: 'validated', data: shots.data, warnings: [] }, shots.rawResponse);
  taskStore.addArtifacts(run.taskId, [shots.meta.artifactId]);
  run.artifacts[context.scene.id].shots = { meta: shots.meta, data: shots.data };

  if (strategy.runShotMerge && shots.data.shots.length > 1) {
    onProgress?.(`镜头自审合并：${sceneLabel}`);
    try {
      const merged = await mergeSceneShots({
        projectId,
        sceneId: context.scene.id,
        scene: context.scene,
        rawContent: context.rawScene.content,
        understanding: understanding.data,
        beats: beats.data,
        characters: context.characters.map(character => ({ id: character.id, name: character.name })),
        memory: context.memory?.text ?? '',
        shots: shots.data.shots,
        shotBudget: {
          targetTotal: resolveSceneShotBudget(beats.data),
          maxShotDuration: resolveMaxShotDuration(beats.data),
          mergePolicy: beats.data.sceneBudget?.mergePolicy ?? null,
        },
        runId: run.runId,
        taskId: run.taskId,
        parentArtifactIds: [shots.meta.artifactId],
        signal,
      });
      if (merged.audit.droppedIds.length > 0) {
        onProgress?.(`${sceneLabel} 自审合并删去 ${merged.audit.droppedIds.length} 个冗余镜头`);
      }
      const mergedMeta = {
        ...shots.meta,
        artifactId: 'art_' + nanoid(),
        parentArtifactIds: [shots.meta.artifactId],
        sourceHash: await canonicalHash(merged.data),
        createdAt: Date.now(),
      };
      await storyArtifactRepository.save(
        projectId,
        { meta: mergedMeta, status: 'validated', data: merged.data, warnings: [] },
        merged.rawResponse,
      );
      taskStore.addArtifacts(run.taskId, [mergedMeta.artifactId]);
      shots = { meta: mergedMeta, data: merged.data, rawResponse: merged.rawResponse };
      run.artifacts[context.scene.id].shots = { meta: mergedMeta, data: merged.data };
    } catch (mergeError) {
      if (mergeError instanceof DOMException && mergeError.name === 'AbortError') throw mergeError;
      const reason = mergeError instanceof Error ? mergeError.message : String(mergeError);
      console.warn('[StoryPlanning] 镜头自审合并未完成，保留原镜头表:', reason);
      taskStore.appendEvent(run.taskId, 'warning', { code: 'SHOT_MERGE_SKIPPED', message: reason });
    }
  }
}

async function planSingleScenePromptsAndReview(input: {
  projectId: string;
  context: PlanningSceneInput;
  run: ShotPlanningRun;
  strategy: ResolvedPlanningStrategy;
  promptLanguage: PromptLanguage;
  directorNote?: string;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
}) {
  const { projectId, context, run, strategy, promptLanguage, onProgress, signal } = input;
  const taskStore = useTaskCenterStore.getState();
  const sceneLabel = context.scene.name || context.scene.location;
  const bucket = run.artifacts[context.scene.id];
  if (!bucket?.shots) {
    throw new Error(`场景 ${sceneLabel} 尚未生成分镜骨架`);
  }

  const effectiveNote = input.directorNote ?? strategy.directorNote;
  const shotBudget = bucket.beats ? resolveSceneShotBudget(bucket.beats.data) : undefined;

  onProgress?.(`生成提示词：${sceneLabel}`);
  let prompts = await planScenePrompts(context, bucket.shots, run.runId, run.taskId, signal, {
    batchSize: strategy.promptBatchSize,
    concurrency: Math.min(3, strategy.concurrency),
    promptLanguage,
    directorNote: effectiveNote,
    directMode: strategy.directJsonMode,
  });
  await storyArtifactRepository.save(projectId, { meta: prompts.meta, status: 'validated', data: prompts.data, warnings: [] }, prompts.rawResponse);
  taskStore.addArtifacts(run.taskId, [prompts.meta.artifactId]);
  bucket.prompts = { meta: prompts.meta, data: prompts.data };

  onProgress?.(`质量检查：${sceneLabel}`);
  let structuralReview = reviewScenePlan(bucket.shots.data, prompts.data, shotBudget, promptLanguage);
  const repairedPrompts = await repairScenePromptTimelines(
    context,
    bucket.shots,
    prompts,
    structuralReview,
    run.runId,
    run.taskId,
    signal,
    {
      repairOnlyErrors: strategy.repairOnlyErrors,
      batchSize: strategy.promptBatchSize,
      concurrency: Math.min(3, strategy.concurrency),
      promptLanguage,
      directorNote: effectiveNote,
      directMode: strategy.directJsonMode,
    },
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
    bucket.prompts = { meta: prompts.meta, data: prompts.data };
    structuralReview = reviewScenePlan(bucket.shots.data, prompts.data, shotBudget, promptLanguage);
  }

  const reviewMeta = {
    ...prompts.meta,
    artifactId: 'art_' + nanoid(),
    artifactType: 'quality-review' as const,
    parentArtifactIds: [bucket.shots.meta.artifactId, prompts.meta.artifactId],
    sourceHash: await canonicalHash({ shots: bucket.shots.data, prompts: prompts.data }),
    createdAt: Date.now(),
  };

  let review: QualityReview = structuralReview;
  if (strategy.runSemanticReview) {
    try {
      const semanticReview = await reviewPromptSemantics({
        projectId,
        shots: bucket.shots.data,
        prompts: prompts.data,
        metadata: reviewMeta,
        signal,
      });
      review = mergeQualityReviews(structuralReview, semanticReview);
    } catch (semanticError) {
      if (semanticError instanceof DOMException && semanticError.name === 'AbortError') throw semanticError;
      const reason = semanticError instanceof Error ? semanticError.message : String(semanticError);
      console.warn('[StoryPlanning] 语义质检未完成，降级为仅结构性质检:', reason);
      taskStore.appendEvent(run.taskId, 'warning', { code: 'SEMANTIC_REVIEW_UNAVAILABLE', message: reason });
      review = mergeQualityReviews(structuralReview, {
        passed: true,
        score: structuralReview.score,
        issues: [{
          code: 'SEMANTIC_REVIEW_UNAVAILABLE',
          severity: 'warning',
          message: `本轮语义质检未完成（${reason}），仅采用了结构性质检结果。`,
        }],
        autoFixes: [],
      });
    }
  }

  await storyArtifactRepository.save(projectId, { meta: reviewMeta, status: review.passed ? 'validated' : 'blocked', data: review, warnings: [] });
  taskStore.addArtifacts(run.taskId, [reviewMeta.artifactId]);
  bucket.review = { meta: reviewMeta, data: review };
}

export async function planEpisodeShots(
  projectId: string,
  episodeIndex: number,
  onProgress?: (message: string) => void,
  options: PlanEpisodeOptions = {},
): Promise<ShotPlanningRun> {
  const project = useScriptStore.getState().projects[projectId];
  if (!project) throw new Error('项目不存在');
  const rawEpisode = getEpisodePlanningSource(project, episodeIndex);
  if (!rawEpisode) throw new Error('找不到目标集剧本');

  const storeProfile = useStoryPlanningStore.getState().profile ?? DEFAULT_PLANNING_PROFILE;
  const effectiveProfile: PlanningProfile = {
    ...DEFAULT_PLANNING_PROFILE,
    ...storeProfile,
    ...(options.profile || {}),
    ...(options.twoStage !== undefined ? { twoStage: options.twoStage } : {}),
  };
  const strategy = resolvePlanningStrategy(effectiveProfile);
  const promptLanguage = resolveEffectivePromptLanguage(
    effectiveProfile.promptLanguage,
    project.promptLanguage,
  );

  const sourceHash = await canonicalHash(buildPlanningSourceInput(project, episodeIndex, rawEpisode));
  const previousRuns = Object.values(useStoryPlanningStore.getState().runs)
    .filter(previous => previous.projectId === projectId && previous.episodeIndex === episodeIndex && previous.stage !== 'approved');

  const resumable = options.taskId
    ? previousRuns
        .filter(previous => previous.taskId === options.taskId && !previous.application)
        .sort((a, b) => {
          const doneA = Object.values(a.artifacts).filter(item => item.review).length;
          const doneB = Object.values(b.artifacts).filter(item => item.review).length;
          if (doneA !== doneB) return doneB - doneA;
          return b.previewShots.length - a.previewShots.length;
        })[0]
    : undefined;

  for (const previous of previousRuns) {
    if (previous === resumable) continue;
    await storyArtifactRepository.supersedeRun(projectId, previous.runId);
    previous.canApply = false;
    useStoryPlanningStore.getState().upsertRun(previous);
  }

  const contexts = buildEpisodePlanningContext(projectId, project, episodeIndex);
  const startedAt = Date.now();
  const run = resumable ?? initialRun(
    projectId,
    episodeIndex,
    project.updatedAt,
    sourceHash,
    effectiveProfile,
    promptLanguage,
    contexts.length,
  );
  run.profileSnapshot = { ...effectiveProfile };
  run.promptLanguage = promptLanguage;
  run.metrics = {
    startedAt: run.metrics?.startedAt || startedAt,
    sceneCount: contexts.length,
    preset: strategy.preset,
  };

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
      progress: { current: 0, total: contexts.length || 1, message: `准备规划（${strategy.preset} · ${strategy.concurrency}路并发）` },
      maxRetries: 3,
    });
  }
  taskStore.setStatus(run.taskId, 'running');
  useStoryPlanningStore.getState().upsertRun(run);

  try {
    let completedCount = 0;

    // Parallel scene execution with bounded concurrency (major speedup: 6-10x faster!).
    await runWithConcurrency(
      contexts,
      strategy.concurrency,
      async (context) => {
        if (options.signal?.aborted) throw new DOMException('任务已取消', 'AbortError');
        const sceneLabel = context.scene.name || context.scene.location;
        const existing = run.artifacts[context.scene.id];

        if (strategy.twoStage) {
          if (!existing?.shots) {
            await planSingleSceneStoryboard({
              projectId,
              context,
              run,
              strategy,
              onProgress,
              signal: options.signal,
            });
          } else {
            onProgress?.(`跳过已有分镜骨架：${sceneLabel}`);
          }
        } else {
          if (existing?.review) {
            onProgress?.(`跳过已完成场景：${sceneLabel}`);
          } else {
            if (!existing?.shots) {
              await planSingleSceneStoryboard({
                projectId,
                context,
                run,
                strategy,
                onProgress,
                signal: options.signal,
              });
            }
            await planSingleScenePromptsAndReview({
              projectId,
              context,
              run,
              strategy,
              promptLanguage,
              onProgress,
              signal: options.signal,
            });
          }
        }

        completedCount += 1;
        taskStore.setProgress(
          run.taskId,
          { current: completedCount, total: contexts.length, message: `已完成 ${completedCount}/${contexts.length} 场：${sceneLabel}` },
          strategy.twoStage ? 'shots' : 'prompts',
        );
        // Save incremental progress so resume never loses completed scenes.
        rebuildRunPreviewAndReview(project, contexts, run);
        useStoryPlanningStore.getState().upsertRun(run);
      },
      options.signal,
    );

    rebuildRunPreviewAndReview(project, contexts, run);
    const finishedAt = Date.now();
    run.metrics = {
      startedAt: run.metrics?.startedAt || startedAt,
      finishedAt,
      elapsedMs: finishedAt - (run.metrics?.startedAt || startedAt),
      sceneCount: contexts.length,
      preset: strategy.preset,
    };

    if (strategy.twoStage) {
      run.stage = 'shots_ready';
      run.draftMode = options.mode === 'ai-plan';
      run.canApply = false;
      taskStore.setProgress(
        run.taskId,
        { current: contexts.length, total: contexts.length, message: `分镜骨架已就绪（${run.previewShots.length} 镜，耗时 ${(run.metrics.elapsedMs! / 1000).toFixed(1)}s），等待确认后扩写提示词` },
        'shots_ready',
      );
      taskStore.setStatus(run.taskId, 'paused');
      useStoryPlanningStore.getState().upsertRun(run);
      return run;
    }

    run.stage = 'preview';
    run.draftMode = options.mode === 'ai-plan';
    run.canApply = run.previewShots.length > 0;
    const blockedCount = run.blockingShotIds?.length ?? 0;
    const elapsedLabel = `${((run.metrics.elapsedMs || 0) / 1000).toFixed(1)}s`;
    const previewMessage = !run.canApply
      ? '未能产出任何镜头'
      : blockedCount > 0
        ? `等待确认（${blockedCount} 个镜头待修订 · 耗时 ${elapsedLabel}）`
        : run.draftMode && !run.review?.passed
          ? `草案已就绪（有告警 · 耗时 ${elapsedLabel}）`
          : `等待确认（耗时 ${elapsedLabel}）`;
    taskStore.setProgress(run.taskId, { current: contexts.length, total: contexts.length, message: previewMessage }, 'preview');
    taskStore.setStatus(
      run.taskId,
      run.canApply ? 'paused' : 'failed',
      run.canApply ? undefined : { code: 'QUALITY_BLOCKED', message: '分镜规划未产出任何镜头', retryable: false },
    );
    useStoryPlanningStore.getState().upsertRun(run);

    if (options.autoApply && run.review?.passed && run.previewShots.length > 0 && blockedCount === 0) {
      return applyEpisodeShotPlan(projectId, run.runId, {
        runId: run.runId,
        approvedBy: 'user',
        approvedAt: Date.now(),
        projectVersion: run.projectVersion,
        sourceHash: run.sourceHash,
      });
    }
    return run;
  } catch (error) {
    run.stage = 'failed';
    run.errors.push(error instanceof Error ? error.message : String(error));
    useStoryPlanningStore.getState().upsertRun(run);
    taskStore.setStatus(run.taskId, 'failed', { code: 'PLANNING_FAILED', message: run.errors[0], retryable: true });
    throw error;
  }
}

/**
 * Two-stage Phase B: concurrently expand prompts & run quality review for a `shots_ready` run.
 */
export async function generatePromptsForRun(
  projectId: string,
  runId: string,
  onProgress?: (message: string) => void,
  options?: { signal?: AbortSignal; profile?: Partial<PlanningProfile> },
): Promise<ShotPlanningRun> {
  const run = useStoryPlanningStore.getState().getRun(runId);
  if (!run || run.projectId !== projectId) throw new Error('规划结果不存在');
  const project = useScriptStore.getState().projects[projectId];
  if (!project) throw new Error('项目不存在');

  const contexts = buildEpisodePlanningContext(projectId, project, run.episodeIndex);
  const mergedProfile: PlanningProfile = {
    ...DEFAULT_PLANNING_PROFILE,
    ...(run.profileSnapshot || useStoryPlanningStore.getState().profile),
    ...(options?.profile || {}),
  };
  const strategy = resolvePlanningStrategy(mergedProfile);
  const promptLanguage = run.promptLanguage || resolveEffectivePromptLanguage(mergedProfile.promptLanguage, project.promptLanguage);
  const phaseBStart = Date.now();
  const taskStore = useTaskCenterStore.getState();
  taskStore.setStatus(run.taskId, 'running');

  try {
    let completed = 0;
    await runWithConcurrency(
      contexts,
      strategy.concurrency,
      async (context) => {
        if (options?.signal?.aborted) throw new DOMException('任务已取消', 'AbortError');
        const bucket = run.artifacts[context.scene.id];
        if (!bucket?.shots) return;
        if (!bucket.review) {
          await planSingleScenePromptsAndReview({
            projectId,
            context,
            run,
            strategy,
            promptLanguage,
            onProgress,
            signal: options?.signal,
          });
        }
        completed += 1;
        taskStore.setProgress(run.taskId, { current: completed, total: contexts.length, message: `提示词已生成 ${completed}/${contexts.length} 场` }, 'prompts');
        rebuildRunPreviewAndReview(project, contexts, run);
        useStoryPlanningStore.getState().upsertRun(run);
      },
      options?.signal,
    );

    rebuildRunPreviewAndReview(project, contexts, run);
    run.stage = 'preview';
    run.canApply = run.previewShots.length > 0;
    const finishedAt = Date.now();
    run.metrics = {
      startedAt: run.metrics?.startedAt || phaseBStart,
      finishedAt,
      elapsedMs: (run.metrics?.elapsedMs || 0) + (finishedAt - phaseBStart),
      sceneCount: contexts.length,
      preset: strategy.preset,
    };
    taskStore.setStatus(run.taskId, run.canApply ? 'paused' : 'failed');
    useStoryPlanningStore.getState().upsertRun(run);
    return run;
  } catch (error) {
    run.errors.push(error instanceof Error ? error.message : String(error));
    useStoryPlanningStore.getState().upsertRun(run);
    taskStore.setStatus(run.taskId, 'failed', { code: 'PROMPT_EXPAND_FAILED', message: run.errors.at(-1) || '提示词生成失败', retryable: true });
    throw error;
  }
}

/**
 * Targeted single-scene regeneration inside an existing run (replaces only that scene in seconds).
 */
export async function refineSceneInRun(
  projectId: string,
  runId: string,
  sceneId: string,
  options?: { directorNote?: string; signal?: AbortSignal; profile?: Partial<PlanningProfile> },
): Promise<ShotPlanningRun> {
  const run = useStoryPlanningStore.getState().getRun(runId);
  if (!run || run.projectId !== projectId) throw new Error('规划结果不存在');
  const project = useScriptStore.getState().projects[projectId];
  if (!project) throw new Error('项目不存在');

  const contexts = buildEpisodePlanningContext(projectId, project, run.episodeIndex);
  const targetContext = contexts.find(c => c.scene.id === sceneId);
  if (!targetContext) throw new Error(`找不到场景 ${sceneId}`);

  const mergedProfile: PlanningProfile = {
    ...DEFAULT_PLANNING_PROFILE,
    ...(run.profileSnapshot || useStoryPlanningStore.getState().profile),
    ...(options?.profile || {}),
  };
  const strategy = resolvePlanningStrategy(mergedProfile);
  const promptLanguage = run.promptLanguage || resolveEffectivePromptLanguage(mergedProfile.promptLanguage, project.promptLanguage);
  const directorNote = [strategy.directorNote, options?.directorNote].filter(Boolean).join('\n');

  await planSingleSceneStoryboard({
    projectId,
    context: targetContext,
    run,
    strategy,
    directorNote,
    signal: options?.signal,
  });

  if (run.stage !== 'shots_ready') {
    await planSingleScenePromptsAndReview({
      projectId,
      context: targetContext,
      run,
      strategy,
      promptLanguage,
      directorNote,
      signal: options?.signal,
    });
  }

  rebuildRunPreviewAndReview(project, contexts, run);
  run.canApply = run.stage !== 'shots_ready' && run.previewShots.length > 0;
  useStoryPlanningStore.getState().upsertRun(run);
  return run;
}

/**
 * Targeted single-shot prompt revision with a user instruction (replaces only that 1 shot).
 */
export async function refineShotInRun(
  projectId: string,
  runId: string,
  sceneId: string,
  plannedShotId: string,
  instruction: string,
  options?: { signal?: AbortSignal },
): Promise<ShotPlanningRun> {
  const trimmedInstruction = instruction.trim();
  if (!trimmedInstruction) throw new Error('请输入修改意见');

  const run = useStoryPlanningStore.getState().getRun(runId);
  if (!run || run.projectId !== projectId) throw new Error('规划结果不存在');
  const project = useScriptStore.getState().projects[projectId];
  if (!project) throw new Error('项目不存在');

  const contexts = buildEpisodePlanningContext(projectId, project, run.episodeIndex);
  const targetContext = contexts.find(c => c.scene.id === sceneId);
  if (!targetContext) throw new Error(`找不到场景 ${sceneId}`);

  const bucket = run.artifacts[sceneId];
  const targetShot = bucket?.shots?.data.shots.find(s => s.id === plannedShotId);
  if (!bucket?.shots || !targetShot) throw new Error(`找不到镜头 ${plannedShotId}`);

  const promptLanguage = run.promptLanguage || resolveEffectivePromptLanguage(run.profileSnapshot?.promptLanguage, project.promptLanguage);
  const currentBundle = bucket.prompts?.data.bundles.find(b => b.plannedShotId === plannedShotId);

  const rewritten = await rewriteSingleShotPrompt({
    context: targetContext,
    shot: targetShot,
    currentBundle,
    instruction: trimmedInstruction,
    promptLanguage,
    runId: run.runId,
    taskId: run.taskId,
    signal: options?.signal,
  });

  const existingBundles = bucket.prompts?.data.bundles || [];
  const nextBundles = existingBundles.some(b => b.plannedShotId === plannedShotId)
    ? existingBundles.map(b => (b.plannedShotId === plannedShotId ? rewritten.bundle : b))
    : [...existingBundles, rewritten.bundle];

  const promptMeta = {
    ...(bucket.prompts?.meta || bucket.shots.meta),
    artifactId: 'art_' + nanoid(),
    artifactType: 'prompt-bundle' as const,
    parentArtifactIds: [bucket.shots.meta.artifactId, ...(bucket.prompts ? [bucket.prompts.meta.artifactId] : [])],
    sourceHash: await canonicalHash(nextBundles),
    createdAt: Date.now(),
  };
  await storyArtifactRepository.save(projectId, { meta: promptMeta, status: 'validated', data: { bundles: nextBundles }, warnings: [] }, rewritten.rawResponse);
  bucket.prompts = { meta: promptMeta, data: { bundles: nextBundles } };

  const shotBudget = bucket.beats ? resolveSceneShotBudget(bucket.beats.data) : undefined;
  const structuralReview = reviewScenePlan(bucket.shots.data, bucket.prompts.data, shotBudget, promptLanguage);
  const reviewMeta = {
    ...promptMeta,
    artifactId: 'art_' + nanoid(),
    artifactType: 'quality-review' as const,
    parentArtifactIds: [bucket.shots.meta.artifactId, promptMeta.artifactId],
    sourceHash: await canonicalHash(structuralReview),
    createdAt: Date.now(),
  };
  await storyArtifactRepository.save(projectId, { meta: reviewMeta, status: structuralReview.passed ? 'validated' : 'blocked', data: structuralReview, warnings: [] });
  bucket.review = { meta: reviewMeta, data: structuralReview };

  rebuildRunPreviewAndReview(project, contexts, run);
  run.canApply = run.stage !== 'shots_ready' && run.previewShots.length > 0;
  useStoryPlanningStore.getState().upsertRun(run);
  return run;
}

export async function applyEpisodeShotPlan(projectId: string, runId: string, approval: PlanApproval): Promise<ShotPlanningRun> {
  const run = useStoryPlanningStore.getState().getRun(runId);
  if (!run || run.projectId !== projectId) throw new Error('规划结果不存在');
  const approvalResult = validatePlanApproval(run, approval);
  if (!approvalResult.valid) throw new Error(approvalResult.reason);
  const project = useScriptStore.getState().projects[projectId];
  if (!project) throw new Error('项目不存在');
  const rawEpisode = getEpisodePlanningSource(project, run.episodeIndex);
  const currentSourceHash = await canonicalHash(
    buildPlanningSourceInput(project, run.episodeIndex, rawEpisode),
  );
  if (currentSourceHash !== run.sourceHash) throw new Error('剧本内容已变更，请重新规划');
  const episode = project.scriptData?.episodes.find(item => item.index === run.episodeIndex);
  if (!episode) throw new Error('找不到目标集');
  run.previewShots = run.previewShots.map(shot => ({
    ...shot,
    planning: shot.planning ? { ...shot.planning, appliedAt: approval.approvedAt } : shot.planning,
  }));
  const latest = useScriptStore.getState().projects[projectId];
  if (!latest) throw new Error('项目不存在');
  const applied = useScriptStore.getState().replaceEpisodeShots(projectId, episode.id, latest.updatedAt, run.previewShots);
  if (!applied) throw new Error('项目在写入瞬间被修改，请重试');
  run.approval = approval;
  run.application = { appliedAt: Date.now(), appliedBy: 'user' };
  run.stage = 'approved';
  useStoryPlanningStore.getState().upsertRun(run);
  useTaskCenterStore.getState().setStatus(run.taskId, 'completed');
  return run;
}

/**
 * Supports both targeted refinement (`sceneId` / `plannedShotId`) and full episode re-planning.
 */
export async function refineShotPlan(
  projectId: string,
  runId: string,
  scope?: { sceneId?: string; plannedShotId?: string; instruction?: string },
): Promise<ShotPlanningRun> {
  const previous = useStoryPlanningStore.getState().getRun(runId);
  if (!previous || previous.projectId !== projectId) throw new Error('原规划结果不存在');

  if (scope?.sceneId && scope.plannedShotId && scope.instruction) {
    return refineShotInRun(projectId, runId, scope.sceneId, scope.plannedShotId, scope.instruction);
  }
  if (scope?.sceneId) {
    return refineSceneInRun(projectId, runId, scope.sceneId, { directorNote: scope.instruction });
  }

  const refined = await planEpisodeShots(projectId, previous.episodeIndex);
  refined.refinementOf = { runId };
  useStoryPlanningStore.getState().upsertRun(refined);
  return refined;
}
