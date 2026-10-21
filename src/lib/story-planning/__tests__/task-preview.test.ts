import { describe, expect, it } from 'vitest';
import { findPendingPreviewRun } from '@/lib/story-planning/task-preview';
import type { ShotPlanningRun } from '@/lib/story-planning/types';

function run(overrides: Partial<ShotPlanningRun> = {}): ShotPlanningRun {
  return {
    runId: 'run-1',
    taskId: 'task-1',
    projectId: 'project-1',
    episodeIndex: 1,
    projectVersion: 1,
    sourceHash: 'source-1',
    stage: 'preview',
    artifacts: {},
    previewShots: [],
    canApply: true,
    blockingShotIds: [],
    warningShotIds: [],
    errors: [],
    review: { passed: true, score: 100, issues: [], autoFixes: [] },
    ...overrides,
  };
}

describe('findPendingPreviewRun', () => {
  it('returns the approved preview belonging to the task and project', () => {
    expect(findPendingPreviewRun([run()], 'project-1', 'task-1')?.runId).toBe('run-1');
  });

  it('ignores runs from another project/task, non-preview stages, and applied runs', () => {
    const runs = [
      run({ runId: 'other-project', projectId: 'project-2' }),
      run({ runId: 'other-task', taskId: 'task-2' }),
      run({ runId: 'failed-stage', stage: 'failed' }),
      run({ runId: 'applied', application: { appliedAt: 2, appliedBy: 'user' } }),
    ];

    expect(findPendingPreviewRun(runs, 'project-1', 'task-1')).toBeUndefined();
  });

  it('still returns a preview that failed the quality gate', () => {
    // 回归护栏：这里曾要求 canApply && review.passed，恰好把唯一需要它的场景排除掉 ——
    // 质检未通过的规划是完整成果（实测 55 镜头只有 5 个有问题），必须仍可打开与人工确认。
    const blocked = run({
      runId: 'blocked',
      canApply: false,
      review: { passed: false, score: 70, issues: [], autoFixes: [] },
    });
    expect(findPendingPreviewRun([blocked], 'project-1', 'task-1')?.runId).toBe('blocked');
  });
});
