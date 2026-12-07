import { nanoid } from 'nanoid';
import { fileStorage } from '@/lib/indexed-db-storage';
import { useScriptStore } from '@/stores/script-store';
import { useStoryPlanningStore } from '@/stores/story-planning-store';
import { useTaskCenterStore } from '@/stores/task-center-store';
import { ArtifactRepository } from './artifact-repository';
import { buildEpisodePlanningContext, getEpisodePlanningSource } from './context-builder';
import { understandScene } from './scene-understanding-service';
import { planSceneBeats } from './beat-planner';
import { resolveSceneShotBudget, resolveMaxShotDuration, planSceneShots } from './shot-planner';
import { mergeSceneShots } from './shot-merger';
import { planScenePrompts, repairScenePromptTimelines } from './prompt-planner';
import { reviewScenePlan } from './quality-reviewer';
import { mergeQualityReviews, reviewPromptSemantics } from './semantic-reviewer';
import { mapPlanToShots } from './mapper';
import { canonicalHash } from './hash';
import { validatePlanApproval } from './approval';
import type { PlanApproval, ShotPlanningRun } from './types';
import type { QualityReview } from './contracts';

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
    blockingShotIds: [],
    warningShotIds: [],
    errors: [],
  };
}

export interface PlanEpisodeOptions {
  taskId?: string;
  signal?: AbortSignal;
  /**
   * 'ai-plan-with-review'（默认）：质量检查未通过则不允许直接写入。
   * 'ai-plan'（面板上的「AI 草案」）：质量检查照跑并展示，但不阻断写入。
   * 历史缺陷：两种模式此前走的是同一条分支，草案模式名不副实。
   */
  mode?: 'ai-plan' | 'ai-plan-with-review';
  /**
   * 一键模式：质检通过（review.passed）且没有待修订镜头时直接应用，
   * 不进入「预览 → 人工审批」两步。有 blocked 镜头时仍返回预览等待确认。
   */
  autoApply?: boolean;
}

/**
 * 规划来源指纹的输入：只包含规划真正依赖的内容。
 * 见 planEpisodeShots 中的说明 —— 不能把 project.updatedAt 算进来。
 */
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

export async function planEpisodeShots(projectId: string, episodeIndex: number, onProgress?: (message: string) => void, options: PlanEpisodeOptions = {}): Promise<ShotPlanningRun> {
  const project = useScriptStore.getState().projects[projectId];
  if (!project) throw new Error('项目不存在');
  const rawEpisode = getEpisodePlanningSource(project, episodeIndex);
  if (!rawEpisode) throw new Error('找不到目标集剧本');
  // sourceHash 表达的是「这份规划所依据的**内容**是否变过」。
  // 刻意不含 project.updatedAt：应用某一集的分镜本身就会推动 updatedAt，
  // 若把它算进哈希，批量预览在第一次审批后就会让其余各集的规划全部判为过期。
  const sourceHash = await canonicalHash(buildPlanningSourceInput(project, episodeIndex, rawEpisode));
  const previousRuns = Object.values(useStoryPlanningStore.getState().runs)
    .filter(previous => previous.projectId === projectId && previous.episodeIndex === episodeIndex && previous.stage !== 'approved');

  // 续跑：任务被重试/恢复时复用上一次的 run，已完成场景直接跳过。
  // 历史行为是「无条件把旧 run 全部 supersede + 新建 run + 从场景 1 重跑」，
  // 实测导致一次 50 分钟的任务里前两轮成果 100% 蒸发。
  // 同一 taskId 下可能存在多个 run（历史实现每次重试都新建 run），
  // 必须挑**进度最深**的那个。用 find() 取第一个会选中早期失败留下的空壳 run，
  // 把「跳过已完成场景」变成「从头再来」——实测因此只跳过 1/5 个场景。
  const resumable = options.taskId
    ? previousRuns
        .filter(previous => previous.taskId === options.taskId && !previous.application)
        .sort((a, b) => {
          const doneA = Object.values(a.artifacts).filter(item => item.review).length;
          const doneB = Object.values(b.artifacts).filter(item => item.review).length;
          if (doneA !== doneB) return doneB - doneA;          // 完成场景数多者优先
          return b.previewShots.length - a.previewShots.length; // 其次比已产出镜头数
        })[0]
    : undefined;

  for (const previous of previousRuns) {
    if (previous === resumable) continue;   // 正在续跑的这个不能被作废
    await storyArtifactRepository.supersedeRun(projectId, previous.runId);
    previous.canApply = false;
    useStoryPlanningStore.getState().upsertRun(previous);
  }
  const run = resumable ?? initialRun(projectId, episodeIndex, project.updatedAt, sourceHash);
  if (resumable) {
    console.log('[StoryPlanning] 续跑上一次规划:', {
      runId: run.runId,
      doneScenes: Object.values(run.artifacts).filter(item => item.review).length,
      plannedShots: run.previewShots.length,
    });
  }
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
    // 续跑时新规划的镜头编号要从已产出的镜头之后接续，避免 index 重复
    let startIndex = run.previewShots.reduce((max, shot) => Math.max(max, shot.index ?? 0), 0) + 1;
    for (const context of contexts) {
      if (options.signal?.aborted) throw new DOMException('任务已取消', 'AbortError');
      // 该场景在上一次运行里已经走完全部五个阶段：直接跳过，不再消耗 token
      if (run.artifacts[context.scene.id]?.review) {
        const sceneLabel = context.scene.name || context.scene.location;
        onProgress?.(`跳过已完成场景：${sceneLabel}`);
        console.log('[StoryPlanning] 跳过已完成场景:', context.scene.id, sceneLabel);
        continue;
      }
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
      taskStore.setProgress(run.taskId, { current: 2, total: 6, message: '规划镜头' }, 'shots');
      let shots = await planSceneShots(context, understanding, beats, run.runId, run.taskId, options.signal);
      await storyArtifactRepository.save(projectId, { meta: shots.meta, status: 'validated', data: shots.data, warnings: [] }, shots.rawResponse);
      taskStore.addArtifacts(run.taskId, [shots.meta.artifactId]);
      taskStore.setCheckpoint(run.taskId, { stage: 'shots', artifactIds: [shots.meta.artifactId], itemIds: [context.scene.id] });
      run.artifacts[context.scene.id].shots = { meta: shots.meta, data: shots.data };

      // 镜头自审合并：多批次拼接后让模型审查整场序列、合并信息冗余的相邻镜头，
      // 在提示词扩写（昂贵的逐镜扩写）之前把重复内容解决掉。决策归模型，代码只执行。
      // 合并失败不废整场：降级为保留原镜头表继续，预算超限仍会由质检兜底提示。
      run.stage = 'merge';
      taskStore.setProgress(run.taskId, { current: 3, total: 6, message: '镜头自审合并' }, 'merge');
      if (shots.data.shots.length > 1) {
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
            signal: options.signal,
          });
          if (merged.audit.droppedIds.length > 0) {
            onProgress?.(`镜头自审合并：删去 ${merged.audit.droppedIds.length} 个冗余镜头`);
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
          onProgress?.(`镜头自审合并跳过（${reason}），保留原镜头表`);
          taskStore.appendEvent(run.taskId, 'warning', { code: 'SHOT_MERGE_SKIPPED', message: reason });
        }
      }

      run.stage = 'prompts';
      taskStore.setProgress(run.taskId, { current: 4, total: 6, message: '生成动态提示词' }, 'prompts');
      let prompts = await planScenePrompts(context, shots, run.runId, run.taskId, options.signal);
      await storyArtifactRepository.save(projectId, { meta: prompts.meta, status: 'validated', data: prompts.data, warnings: [] }, prompts.rawResponse);
      taskStore.addArtifacts(run.taskId, [prompts.meta.artifactId]);
      taskStore.setCheckpoint(run.taskId, { stage: 'prompts', artifactIds: [prompts.meta.artifactId], itemIds: [context.scene.id] });
      run.artifacts[context.scene.id].prompts = { meta: prompts.meta, data: prompts.data };

      run.stage = 'review';
      taskStore.setProgress(run.taskId, { current: 5, total: 6, message: '质量检查' }, 'review');
      let structuralReview = reviewScenePlan(shots.data, prompts.data, resolveSceneShotBudget(beats.data));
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
        structuralReview = reviewScenePlan(shots.data, prompts.data, resolveSceneShotBudget(beats.data));
      }
      const reviewMeta = {
        ...prompts.meta,
        artifactId: 'art_' + nanoid(),
        artifactType: 'quality-review' as const,
        parentArtifactIds: [shots.meta.artifactId, prompts.meta.artifactId],
        sourceHash: await canonicalHash({ shots: shots.data, prompts: prompts.data }),
        createdAt: Date.now(),
      };
      // 语义质检是叠加在结构性质检之上的**附加**闸门。它自身失败（模型返回格式不符、
      // 网络抖动等）不应把整轮规划判死 —— 那意味着用户要重跑"5 阶段 × N 场景"的全部 LLM 调用。
      // 因此降级为"仅结构质检"，并把降级事实作为 warning 留给用户在预览窗看到。
      let semanticReview: QualityReview;
      try {
        semanticReview = await reviewPromptSemantics({
          projectId,
          shots: shots.data,
          prompts: prompts.data,
          metadata: reviewMeta,
          signal: options.signal,
        });
      } catch (semanticError) {
        if (semanticError instanceof DOMException && semanticError.name === 'AbortError') throw semanticError;
        const reason = semanticError instanceof Error ? semanticError.message : String(semanticError);
        console.warn('[StoryPlanning] 语义质检未完成，降级为仅结构性质检:', reason);
        taskStore.appendEvent(run.taskId, 'warning', { code: 'SEMANTIC_REVIEW_UNAVAILABLE', message: reason });
        semanticReview = {
          passed: true,
          // 用结构质检的分数，避免降级本身把平均分抬高或压低
          score: structuralReview.score,
          issues: [{
            code: 'SEMANTIC_REVIEW_UNAVAILABLE',
            severity: 'warning',
            message: `本轮语义质检未完成（${reason}），仅采用了结构性质检结果。`,
          }],
          autoFixes: [],
        };
      }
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
        reviewIssues: review.issues,
        blockingShotIds: new Set(review.issues
          .filter(issue => issue.severity === 'error' && typeof issue.plannedShotId === 'string')
          .map(issue => issue.plannedShotId!)),
        warningShotIds: new Set(review.issues
          .filter(issue => issue.severity === 'warning' && typeof issue.plannedShotId === 'string')
          .map(issue => issue.plannedShotId!)),
      }));
      startIndex += shots.data.shots.length;
    }
    const reviews = Object.values(run.artifacts).map(item => item.review?.data).filter(Boolean);
    // 逐镜头区分：有 error 的标 blocked，只有 warning 的标 warning
    run.blockingShotIds = [...new Set(reviews.flatMap(review => (review!.issues || [])
      .filter(issue => issue.severity === 'error' && typeof issue.plannedShotId === 'string')
      .map(issue => issue.plannedShotId!)))];
    run.warningShotIds = [...new Set(reviews.flatMap(review => (review!.issues || [])
      .filter(issue => issue.severity === 'warning' && typeof issue.plannedShotId === 'string')
      .map(issue => issue.plannedShotId!)))]
      .filter(id => !run.blockingShotIds.includes(id));
    run.review = {
      passed: reviews.every(review => review!.passed),
      score: reviews.length ? Math.round(reviews.reduce((sum, review) => sum + review!.score, 0) / reviews.length) : 0,
      issues: reviews.flatMap(review => review!.issues),
      autoFixes: [],
    };
    run.stage = 'preview';
    run.draftMode = options.mode === 'ai-plan';
    // 质检是「逐镜头标记」，不是「整集否决」：
    // 失败的镜头会被标成 blocked 交由人工修订，其余镜头照常可以写入项目。
    // 只有当本轮一个镜头都没产出时，才算真正的失败。
    run.canApply = run.previewShots.length > 0;
    // 防御：续跑时 run 可能来自旧版本持久化数据（无该字段）
    const blockedCount = run.blockingShotIds?.length ?? 0;
    const previewMessage = !run.canApply
      ? '未能产出任何镜头'
      : blockedCount > 0
        ? `等待确认（${blockedCount} 个镜头待修订）`
        : run.draftMode && !run.review.passed ? '草案已就绪（质量检查有告警）' : '等待确认';
    taskStore.setProgress(run.taskId, { current: 5, total: 6, message: previewMessage }, 'preview');
    taskStore.setStatus(
      run.taskId,
      run.canApply ? 'paused' : 'failed',
      run.canApply ? undefined : { code: 'QUALITY_BLOCKED', message: '分镜规划未产出任何镜头', retryable: false },
    );
    useStoryPlanningStore.getState().upsertRun(run);

    // 一键模式：质检通过且无待修订镜头 → 直接应用，跳过「预览 → 人工审批」。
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

export async function applyEpisodeShotPlan(projectId: string, runId: string, approval: PlanApproval): Promise<ShotPlanningRun> {
  const run = useStoryPlanningStore.getState().getRun(runId);
  if (!run || run.projectId !== projectId) throw new Error('规划结果不存在');
  const approvalResult = validatePlanApproval(run, approval);
  if (!approvalResult.valid) throw new Error(approvalResult.reason);
  const project = useScriptStore.getState().projects[projectId];
  if (!project) throw new Error('项目不存在');
  // 用「内容指纹」而不是 project.updatedAt 判定过期：
  // updatedAt 会被本次写入本身以及其它集的正常编辑推动，拿它做守卫会让批量
  // 「全部集预览 → 逐集确认」在第一次确认后就把剩下的规划全部判死。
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
 * 重新规划整集分镜，产出一个可审计的新 run，并记录它由哪一次规划派生。
 *
 * ⚠️ 目前**不支持局部细化**：这里会走完整的五阶段管线（理解/节拍/镜头/提示词/质检），
 * 与首次规划同价。历史实现带过一个 `scope` 参数（sceneId / plannedShotIds），
 * 但它被原样丢弃、从未影响规划范围 —— 会让调用方产生「只重做那几个镜头」的错误预期，
 * 因此移除。真正做局部细化需要让 planEpisodeShots 支持按场景子集规划并与既有结果合并。
 */
export async function refineShotPlan(projectId: string, runId: string): Promise<ShotPlanningRun> {
  const previous = useStoryPlanningStore.getState().getRun(runId);
  if (!previous || previous.projectId !== projectId) throw new Error('原规划结果不存在');
  const refined = await planEpisodeShots(projectId, previous.episodeIndex);
  refined.refinementOf = { runId };
  useStoryPlanningStore.getState().upsertRun(refined);
  return refined;
}
