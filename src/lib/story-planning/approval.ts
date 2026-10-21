import type { PlanApproval, ShotPlanningRun } from './types';

export interface PlanApprovalValidation {
  valid: boolean;
  reason?: string;
}

export function validatePlanApproval(run: ShotPlanningRun, approval: PlanApproval): PlanApprovalValidation {
  // 质量检查未通过时不再直接判死：允许用户在明确确认风险后强制应用。
  // 否则整轮规划（含全部 LLM 调用）会既无法写入、也没有任何修正入口。
  const qualityPassed = Boolean(run.canApply && run.review?.passed);
  // 草案模式是用户在规划前就显式选择的（「AI 草案」），等价于已确认跳过质量门禁。
  // 但必须要求确有产出：应用一个空结果会把该集原有分镜整体清空。
  const draftUsable = run.draftMode === true && run.previewShots.length > 0;
  const overridden = approval.qualityOverride || draftUsable;
  if (!qualityPassed && !overridden) {
    return { valid: false, reason: '规划尚未通过质量检查' };
  }
  if (run.application) return { valid: false, reason: '该规划已应用，不能重复写入' };
  if (run.stage !== 'preview') return { valid: false, reason: '规划不在可审批状态' };
  if (approval.approvedBy !== 'user') return { valid: false, reason: '只有用户可以批准规划' };
  if (approval.runId !== run.runId) return { valid: false, reason: '审批记录与规划不匹配' };
  if (approval.projectVersion !== run.projectVersion) return { valid: false, reason: '审批记录的项目版本已过期' };
  if (approval.sourceHash !== run.sourceHash) return { valid: false, reason: '审批记录的源内容已过期' };
  return { valid: true };
}
