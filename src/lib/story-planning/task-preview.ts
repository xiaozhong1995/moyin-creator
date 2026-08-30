import type { ShotPlanningRun } from './types';

/** Finds a saved, quality-approved preview that can still be applied. */
export function findPendingPreviewRun(
  runs: ShotPlanningRun[],
  projectId: string,
  taskId: string,
): ShotPlanningRun | undefined {
  return runs.find(run => (
    run.projectId === projectId
    && run.taskId === taskId
    && run.stage === 'preview'
    && run.canApply
    && run.review?.passed === true
    && !run.application
  ));
}
