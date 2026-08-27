import type { PlanApproval, ShotPlanningRun } from './types';

export interface PlanApprovalValidation {
  valid: boolean;
  reason?: string;
}

export function validatePlanApproval(run: ShotPlanningRun, approval: PlanApproval): PlanApprovalValidation {
  if (!run.canApply || !run.review?.passed) return { valid: false, reason: '规划尚未通过质量检查' };
  if (run.application) return { valid: false, reason: '该规划已应用，不能重复写入' };
  if (run.stage !== 'preview') return { valid: false, reason: '规划不在可审批状态' };
  if (approval.approvedBy !== 'user') return { valid: false, reason: '只有用户可以批准规划' };
  if (approval.runId !== run.runId) return { valid: false, reason: '审批记录与规划不匹配' };
  if (approval.projectVersion !== run.projectVersion) return { valid: false, reason: '审批记录的项目版本已过期' };
  if (approval.sourceHash !== run.sourceHash) return { valid: false, reason: '审批记录的源内容已过期' };
  return { valid: true };
}
