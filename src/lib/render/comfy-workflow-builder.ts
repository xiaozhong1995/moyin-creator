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
  /** Duration in seconds (will be rounded to integer) */
  durationSeconds?: number;
  subtitle?: string;
}

export interface ComfyWorkflowBuildResult {
  /** Ready-to-submit deep copy of the workflow JSON with parameters injected */
  workflowJson: Record<string, unknown>;
  validation: WorkflowValidationResult;
  /** Fields that were requested but not injected (missing binding or filename) */
  skipped: string[];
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
  const workflow = cloneWorkflowForSubmission(template);
  const b: WorkflowBinding = template.binding;

  function inject(
    binding: { nodeId: string; inputKey: string } | undefined,
    value: unknown,
    field: string,
  ): void {
    if (!binding) { skipped.push(field); return; }
    if (value === undefined || value === null || value === '') { skipped.push(field); return; }
    if (!setNodeInput(workflow, binding.nodeId, binding.inputKey, value)) {
      skipped.push(field);
    }
  }

  inject(b.mainImage, input.mainImageFilename, 'mainImage');
  inject(b.startFrame, input.startFrameFilename, 'startFrame');
  inject(b.endFrame, input.endFrameFilename, 'endFrame');
  inject(b.seed, input.seed, 'seed');
  inject(b.motionPrompt, input.motionPrompt, 'motionPrompt');
  inject(b.duration, input.durationSeconds !== undefined ? Math.round(input.durationSeconds) : undefined, 'duration');
  inject(b.subtitle, input.subtitle, 'subtitle');

  // Character references: fill in order, skip extras
  const charRefs = b.characterReferences ?? [];
  const charFiles = input.characterReferenceFilenames ?? [];
  for (let i = 0; i < charRefs.length; i++) {
    const filename = charFiles[i];
    if (filename) {
      setNodeInput(workflow, charRefs[i].nodeId, charRefs[i].inputKey, filename);
    } else if (charRefs[i].required) {
      skipped.push(`characterReference[${i}]`);
    }
  }

  // Scene references
  const sceneRefs = b.sceneReferences ?? [];
  const sceneFiles = input.sceneReferenceFilenames ?? [];
  for (let i = 0; i < sceneRefs.length; i++) {
    const filename = sceneFiles[i];
    if (filename) {
      setNodeInput(workflow, sceneRefs[i].nodeId, sceneRefs[i].inputKey, filename);
    }
  }

  // Location references
  const locRefs = b.locationReferences ?? [];
  const locFiles = input.locationReferenceFilenames ?? [];
  for (let i = 0; i < locRefs.length; i++) {
    const filename = locFiles[i];
    if (filename) {
      setNodeInput(workflow, locRefs[i].nodeId, locRefs[i].inputKey, filename);
    }
  }

  return { workflowJson: workflow, validation, skipped };
}

/**
 * Pre-flight check before submission.
 * Returns errors if required bindings are missing or required filenames are absent.
 */
export function preflightWorkflow(
  template: WorkflowTemplate,
  input: ComfyWorkflowBuildInput,
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const validation = validateWorkflowTemplate(template);

  for (const e of validation.errors) {
    errors.push(`Workflow error: ${e.message} (${e.field})`);
  }

  if (template.capabilities.mainImage && !input.mainImageFilename) {
    errors.push('Main image is required but not uploaded');
  }

  return { ok: errors.length === 0, errors };
}
