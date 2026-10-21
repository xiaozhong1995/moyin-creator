import type { ShotPlanningRun } from './types';

/**
 * Finds a saved, reviewable preview that can still be applied.
 *
 * 这里**刻意不要求** canApply / review.passed：质检未通过的规划同样是一份完整成果
 * （实测某集 55 个镜头里只有 5 个有问题），它必须仍然能被打开与人工确认。
 * 是否通过只决定预览窗里按钮的形态（普通确认 vs「强制应用（跳过质量检查）」），
 * 而不是"能不能进预览窗"。
 *
 * 历史缺陷：这里曾要求 `canApply && review.passed`，恰好把唯一需要它的场景
 * （质检未通过）排除掉，导致失败任务的成果彻底取不出来，只能整集重跑。
 */
export function findPendingPreviewRun(
  runs: ShotPlanningRun[],
  projectId: string,
  taskId: string,
): ShotPlanningRun | undefined {
  return runs.find(run => (
    run.projectId === projectId
    && run.taskId === taskId
    && run.stage === 'preview'
    && !run.application
  ));
}
