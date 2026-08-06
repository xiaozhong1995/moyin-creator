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
  const required = [
    inputs.main ? { label: '主图', supported: (template: WorkflowTemplate) => template.capabilities.mainImage } : null,
    inputs.startFrame ? { label: '首帧', supported: (template: WorkflowTemplate) => template.capabilities.startFrame } : null,
    inputs.endFrame ? { label: '尾帧', supported: (template: WorkflowTemplate) => template.capabilities.endFrame } : null,
    inputs.sceneReferences.length ? { label: '场景参考', supported: (template: WorkflowTemplate) => template.capabilities.sceneReference } : null,
    inputs.locationReferences.length ? { label: '位置参考', supported: (template: WorkflowTemplate) => template.capabilities.locationReference } : null,
    inputs.characterReferences.length ? { label: '角色参考', supported: (template: WorkflowTemplate) => template.capabilities.characterReference } : null,
    inputs.referenceMedia?.length ? { label: '多模态参考媒体', supported: (template: WorkflowTemplate) => template.capabilities.referenceMedia === true } : null,
  ].filter((item): item is { label: string; supported: (template: WorkflowTemplate) => boolean } => Boolean(item));

  const candidates = templates.map((template) => {
    const unsupported = required.filter((item) => !item.supported(template)).map((item) => item.label);
    const matched = required.length - unsupported.length;
    const optionalCapabilityCount = [
      template.capabilities.startFrame,
      template.capabilities.endFrame,
      template.capabilities.sceneReference,
      template.capabilities.locationReference,
      template.capabilities.characterReference,
      template.capabilities.referenceMedia,
    ].filter(Boolean).length;
    return { template, unsupported, matched, optionalCapabilityCount };
  });

  candidates.sort((a, b) =>
    a.unsupported.length - b.unsupported.length ||
    b.matched - a.matched ||
    a.optionalCapabilityCount - b.optionalCapabilityCount ||
    Number(b.template.id === DEFAULT_WORKFLOW_ID) - Number(a.template.id === DEFAULT_WORKFLOW_ID) ||
    a.template.id.localeCompare(b.template.id),
  );
  const best = candidates[0];
  if (!best) return { reason: '没有已加载的 workflow 模板', unsupported: required.map((item) => item.label) };
  if (best.unsupported.length > 0) {
    return {
      workflowId: best.template.id,
      reason: `没有 workflow 同时支持：${best.unsupported.join('、')}`,
      unsupported: best.unsupported,
    };
  }
  const union = inputs.sceneReferences.length > 0 && inputs.locationReferences.length > 0;
  return {
    workflowId: best.template.id,
    reason: union ? '场景参考与位置参考均存在，优先选择联合能力 workflow' : '按当前实际输入选择最小匹配 workflow',
    unsupported: [],
  };
}
