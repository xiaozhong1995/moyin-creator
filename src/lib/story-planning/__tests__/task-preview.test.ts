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
    errors: [],
    review: { passed: true, score: 100, issues: [], autoFixes: [] },
    ...overrides,
  };
}

describe('findPendingPreviewRun', () => {
  it('returns the approved preview belonging to the task and project', () => {
    expect(findPendingPreviewRun([run()], 'project-1', 'task-1')?.runId).toBe('run-1');
  });

  it('ignores stale, failed, or already applied runs', () => {
    const runs = [
      run({ runId: 'other-project', projectId: 'project-2' }),
      run({ runId: 'other-task', taskId: 'task-2' }),
      run({ runId: 'failed', stage: 'failed' }),
      run({ runId: 'blocked', canApply: false }),
      run({ runId: 'applied', application: { appliedAt: 2, appliedBy: 'user' } }),
    ];

    expect(findPendingPreviewRun(runs, 'project-1', 'task-1')).toBeUndefined();
  });
});
