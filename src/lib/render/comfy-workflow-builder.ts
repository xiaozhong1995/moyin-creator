// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * ComfyUI workflow parameter injector — T03
 * Injects shot parameters into a cloned workflow before submission.
 * Never modifies the original template.
 */

import type { WorkflowTemplate, WorkflowBinding } from './workflow-template';
import { cloneWorkflowForSubmission, validateWorkflowTemplate } from './workflow-template';
import type { WorkflowValidationResult } from './workflow-template';
import type { WorkflowInputReport } from './director-render-input';

// ─────────────────────────────────────────────
// Build input
// ─────────────────────────────────────────────

export interface ComfyWorkflowBuildInput {
  /** ComfyUI filename returned from /upload/image — for each bound image slot */
  mainImageFilename?: string;
  startFrameFilename?: string;
  endFrameFilename?: string;
  characterReferenceFilenames?: string[];
  sceneReferenceFilenames?: string[];
  locationReferenceFilenames?: string[];
  /** Seed value (positive integer) */
  seed?: number;
  motionPrompt?: string;
  positivePrompt?: string;
  negativePrompt?: string;
  /** Duration in seconds (will be rounded to integer) */
  durationSeconds?: number;
  subtitle?: string;
  /** The director's actual inputs. Unsupported provided inputs must fail. */
  strictImageCapabilities?: boolean;
  requiredImageRoles?: Array<'main' | 'startFrame' | 'endFrame'>;
}

export interface ComfyWorkflowBuildResult {
  /** Ready-to-submit deep copy of the workflow JSON with parameters injected */
  workflowJson: Record<string, unknown>;
  validation: WorkflowValidationResult;
  /** Fields that were requested but not injected (missing binding or filename) */
  skipped: string[];
  report: WorkflowInputReport;
}

// ─────────────────────────────────────────────
// Injection helpers
// ─────────────────────────────────────────────

function setNodeInput(
  workflow: Record<string, unknown>,
  nodeId: string,
  inputKey: string,
  value: unknown,
): boolean {
  const node = workflow[nodeId] as Record<string, unknown> | undefined;
  if (!node) return false;
  const inputs = node.inputs as Record<string, unknown> | undefined;
  if (!inputs) return false;
  inputs[inputKey] = value;
  return true;
}

// ─────────────────────────────────────────────
// Main builder
// ─────────────────────────────────────────────

/**
 * Builds a ready-to-submit workflow by deep-copying the template and
 * injecting the provided parameters. Returns the result with a validation
 * report and a list of skipped fields.
 *
 * Call validateWorkflowTemplate() before calling this if you want to
 * surface errors to the user before building.
 */
export function buildComfyWorkflow(
  template: WorkflowTemplate,
  input: ComfyWorkflowBuildInput,
): ComfyWorkflowBuildResult {
  const validation = validateWorkflowTemplate(template);
  const skipped: string[] = [];
  const report: WorkflowInputReport = { injected: [], fallback: [], skipped: [], warnings: [], errors: [] };
  const workflow = cloneWorkflowForSubmission(template);
  const b: WorkflowBinding = template.binding;

  function inject(
    binding: { nodeId: string; inputKey: string } | undefined,
    value: unknown,
    field: string,
  ): void {
    if (!binding) { skipped.push(field); report.skipped.push({ field, reason: 'workflow binding missing' }); return; }
    if (value === undefined || value === null || value === '') { skipped.push(field); report.skipped.push({ field, reason: 'no input provided' }); return; }
    if (!setNodeInput(workflow, binding.nodeId, binding.inputKey, value)) {
      skipped.push(field);
      report.errors.push(`${field} binding points to an unavailable node input`);
      report.skipped.push({ field, reason: 'node input unavailable' });
      return;
    }
    report.injected.push({ field, nodeId: binding.nodeId, filename: String(value) });
  }

  inject(b.mainImage, input.mainImageFilename, 'mainImage');
  inject(b.startFrame, input.startFrameFilename, 'startFrame');
  inject(b.endFrame, input.endFrameFilename, 'endFrame');
  inject(b.seed, input.seed, 'seed');
  if (b.positivePrompt) {
    inject(b.positivePrompt, input.positivePrompt ?? input.motionPrompt, 'positivePrompt');
  } else {
    inject(b.motionPrompt, input.motionPrompt ?? input.positivePrompt, 'motionPrompt');
  }
  inject(b.negativePrompt, input.negativePrompt, 'negativePrompt');
  inject(b.duration, input.durationSeconds !== undefined ? Math.round(input.durationSeconds) : undefined, 'duration');
  inject(b.subtitle, input.subtitle, 'subtitle');

  // Character references: fill in order, skip extras
  const charRefs = b.characterReferences ?? [];
  const charFiles = input.characterReferenceFilenames ?? [];
  for (let i = 0; i < charRefs.length; i++) {
    const filename = charFiles[i];
    if (filename) {
      setNodeInput(workflow, charRefs[i].nodeId, charRefs[i].inputKey, filename);
      report.injected.push({ field: `characterReference[${i}]`, nodeId: charRefs[i].nodeId, filename });
    } else if (charRefs[i].required) {
      skipped.push(`characterReference[${i}]`);
      report.skipped.push({ field: `characterReference[${i}]`, reason: 'required input missing' });
    }
  }

  // Scene references
  const sceneRefs = b.sceneReferences ?? [];
  const sceneFiles = input.sceneReferenceFilenames ?? [];
  for (let i = 0; i < sceneRefs.length; i++) {
    const filename = sceneFiles[i];
    if (filename) {
      setNodeInput(workflow, sceneRefs[i].nodeId, sceneRefs[i].inputKey, filename);
      report.injected.push({ field: `sceneReference[${i}]`, nodeId: sceneRefs[i].nodeId, filename });
    }
  }

  // Location references
  const locRefs = b.locationReferences ?? [];
  const locFiles = input.locationReferenceFilenames ?? [];
  for (let i = 0; i < locRefs.length; i++) {
    const filename = locFiles[i];
    if (filename) {
      setNodeInput(workflow, locRefs[i].nodeId, locRefs[i].inputKey, filename);
      report.injected.push({ field: `locationReference[${i}]`, nodeId: locRefs[i].nodeId, filename });
    }
  }

  if ((input.characterReferenceFilenames?.length ?? 0) > charRefs.length) {
    report.warnings.push(`角色参考超过 workflow 槽位，已截断为 ${charRefs.length} 张`);
  }
  if ((input.sceneReferenceFilenames?.length ?? 0) > sceneRefs.length) {
    report.warnings.push(`场景参考超过 workflow 槽位，已截断为 ${sceneRefs.length} 张`);
  }
  if ((input.locationReferenceFilenames?.length ?? 0) > locRefs.length) {
    report.warnings.push(`位置参考超过 workflow 槽位，已截断为 ${locRefs.length} 张`);
  }
  return { workflowJson: workflow, validation, skipped, report };
}

/**
 * Pre-flight check before submission.
 * Returns errors if required bindings are missing or required filenames are absent.
 */
export function preflightWorkflow(
  template: WorkflowTemplate,
  input: ComfyWorkflowBuildInput,
): { ok: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const validation = validateWorkflowTemplate(template);

  for (const e of validation.errors) {
    errors.push(`Workflow error: ${e.message} (${e.field})`);
  }

  const strict = input.strictImageCapabilities !== false;
  const requiredRoles = new Set(input.requiredImageRoles ?? ['main']);
  const unsupported = (provided: boolean, supported: boolean, label: string) => {
    if (provided && !supported && strict) errors.push(`${label} input is present but the selected workflow does not support it`);
  };
  unsupported(Boolean(input.mainImageFilename), template.capabilities.mainImage, 'Main image');
  unsupported(Boolean(input.startFrameFilename), template.capabilities.startFrame, 'Start frame');
  unsupported(Boolean(input.endFrameFilename), template.capabilities.endFrame, 'End frame');
  unsupported(Boolean(input.sceneReferenceFilenames?.length), template.capabilities.sceneReference, 'Scene reference');
  unsupported(Boolean(input.locationReferenceFilenames?.length), template.capabilities.locationReference, 'Location reference');
  unsupported(Boolean(input.characterReferenceFilenames?.length), template.capabilities.characterReference, 'Character reference');

  if (requiredRoles.has('startFrame') && !input.startFrameFilename) errors.push('Start frame is required but no input was provided');
  if (requiredRoles.has('endFrame') && !input.endFrameFilename) errors.push('End frame is required but no input was provided');
  if (requiredRoles.has('main') && !input.mainImageFilename) errors.push('Main image is required but no input was provided');

  if (template.capabilities.startFrame && !input.startFrameFilename) warnings.push('Workflow supports start frame but no start frame was provided');
  if (template.capabilities.endFrame && !input.endFrameFilename) warnings.push('Workflow supports end frame but no end frame was provided');
  if (template.capabilities.sceneReference && !(input.sceneReferenceFilenames?.length)) warnings.push('Workflow supports scene reference but no scene input was provided');
  if (template.capabilities.locationReference && !(input.locationReferenceFilenames?.length)) warnings.push('Workflow supports location reference but no location input was provided');
  if (template.capabilities.characterReference && !(input.characterReferenceFilenames?.length)) warnings.push('Workflow supports character reference but no character input was provided');

  return { ok: errors.length === 0, errors, warnings };
}
