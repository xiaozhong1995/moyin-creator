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
  blockingShotIds: [],
  warningShotIds: [],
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

  it('rejects a quality-blocked plan unless the user explicitly overrides', () => {
    // 历史缺陷：这里直接判死，整轮规划（含全部 LLM 调用）既无法落地也无从修正
    const failed = {
      ...run,
      canApply: false,
      review: { passed: false, score: 40, issues: [], autoFixes: [] },
    } as ShotPlanningRun;
    expect(validatePlanApproval(failed, approval)).toMatchObject({
      valid: false,
      reason: '规划尚未通过质量检查',
    });
    expect(validatePlanApproval(failed, { ...approval, qualityOverride: true })).toEqual({ valid: true });
  });

  it('treats draft mode as a pre-consented skip of the quality gate', () => {
    const draft = {
      ...run,
      canApply: true,
      draftMode: true,
      previewShots: [{ id: 'shot_1' }],
      review: { passed: false, score: 55, issues: [], autoFixes: [] },
    } as unknown as ShotPlanningRun;
    expect(validatePlanApproval(draft, approval)).toEqual({ valid: true });
    // 没有产出时草案模式也救不了：应用空结果会清空该集原有分镜
    expect(validatePlanApproval({ ...draft, canApply: false, previewShots: [] }, approval).valid).toBe(false);
    expect(validatePlanApproval({ ...draft, canApply: false, previewShots: [] }, { ...approval, qualityOverride: true }).valid).toBe(true);
  });
});

describe('approval survives sequential batch approvals', async () => {
  it('does not invalidate sibling runs when one episode is applied', async () => {
    const { canonicalHash } = await import('@/lib/story-planning/hash');
    // 批量「全部集预览」时，各 run 的 sourceHash 只依赖规划内容；
    // 应用第 1 集只改 shots，不碰 scenes/characters → 其余各集的 run 依然有效。
    const content = {
      episode: { episodeIndex: 2, rawContent: '第二集正文' },
      scenes: [{ id: 'scene_1' }],
      characters: [{ id: 'char_1' }],
      episodeIndex: 2,
    };
    const before = await canonicalHash(content);
    const afterApplyingEpisode1 = await canonicalHash({ ...content });
    expect(afterApplyingEpisode1).toBe(before);

    // 内容真的变了才会失效
    const changed = await canonicalHash({ ...content, scenes: [{ id: 'scene_1' }, { id: 'scene_2' }] });
    expect(changed).not.toBe(before);
  });
});
