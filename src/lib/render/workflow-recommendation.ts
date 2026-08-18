// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

import type { DirectorRenderInputs } from './director-render-input';
import type { WorkflowTemplate } from './workflow-template';
import { DEFAULT_WORKFLOW_ID } from '@/stores/workflow-store';

export interface WorkflowRecommendation {
  workflowId?: string;
  reason: string;
  unsupported: string[];
}

/**
 * Selects the smallest workflow that can represent the director's actual
 * inputs. A hand-selected workflow is still validated separately at submit
 * time; this function only supplies a deterministic recommendation.
 */
export function recommendDirectorWorkflow(
  templates: WorkflowTemplate[],
  inputs: DirectorRenderInputs,
): WorkflowRecommendation {
  const desiredMode = inputs.mode;
  const modeCandidates = templates.filter((template) => !template.capabilities.referenceMode || template.capabilities.referenceMode === desiredMode);
  const required = desiredMode === 'continuity'
    ? [{ label: 'MiniMax H3 连续性首帧', supported: (template: WorkflowTemplate) => template.capabilities.mainImage === true }]
    : [{ label: 'MiniMax H3 素材输入', supported: (template: WorkflowTemplate) => template.capabilities.referenceMedia === true }];

  const candidates = modeCandidates.map((template) => {
    const unsupported = required.filter((item) => !item.supported(template)).map((item) => item.label);
    const matched = required.length - unsupported.length;
    const optionalCapabilityCount = Number(desiredMode === 'multimodal' ? template.capabilities.referenceMedia === true : template.capabilities.endFrame === true);
    return { template, unsupported, matched, optionalCapabilityCount };
  });

  candidates.sort((a, b) =>
    a.unsupported.length - b.unsupported.length ||
    b.matched - a.matched ||
    b.optionalCapabilityCount - a.optionalCapabilityCount ||
    Number(b.template.id === DEFAULT_WORKFLOW_ID) - Number(a.template.id === DEFAULT_WORKFLOW_ID) ||
    a.template.id.localeCompare(b.template.id),
  );
  const best = candidates[0];
  if (!best) return { reason: '没有已加载的 MiniMax H3 workflow 模板', unsupported: required.map((item) => item.label) };
  if (best.unsupported.length > 0) {
    return {
      workflowId: best.template.id,
      reason: `没有 workflow 同时支持：${best.unsupported.join('、')}`,
      unsupported: best.unsupported,
    };
  }
  return {
    workflowId: best.template.id,
    reason: desiredMode === 'continuity' ? '按当前连续性模式选择 MiniMax H3 workflow' : '按当前多素材参考选择 MiniMax H3 workflow',
    unsupported: [],
  };
}
