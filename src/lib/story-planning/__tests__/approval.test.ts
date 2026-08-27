import { describe, expect, it } from 'vitest';
import { validatePlanApproval } from '@/lib/story-planning/approval';
import type { PlanApproval, ShotPlanningRun } from '@/lib/story-planning/types';

const run = {
  runId: 'run_1',
  taskId: 'task_1',
  projectId: 'project_1',
  episodeIndex: 1,
  projectVersion: 12,
  sourceHash: 'source_hash_1',
  stage: 'preview',
  artifacts: {},
  previewShots: [],
  canApply: true,
  review: { passed: true, score: 100, issues: [], autoFixes: [] },
  errors: [],
} as ShotPlanningRun;

const approval: PlanApproval = {
  runId: 'run_1',
  approvedBy: 'user',
  approvedAt: 100,
  projectVersion: 12,
  sourceHash: 'source_hash_1',
};

describe('plan approval', () => {
  it('accepts an approval only when it binds the preview run version and source', () => {
    expect(validatePlanApproval(run, approval)).toEqual({ valid: true });
    expect(validatePlanApproval(run, { ...approval, sourceHash: 'stale' }).valid).toBe(false);
    expect(validatePlanApproval(run, { ...approval, projectVersion: 13 }).valid).toBe(false);
  });

  it('rejects an unreviewed or already applied run', () => {
    expect(validatePlanApproval({ ...run, canApply: false }, approval).valid).toBe(false);
    expect(validatePlanApproval({ ...run, application: { appliedAt: 101, appliedBy: 'user' } }, approval).valid).toBe(false);
  });
});
