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
import type { DirectorReferenceMedia } from './director-render-input';
import { H3_FIXED_REF2VA_PICTURE_LIMIT } from './minimax-h3-reference';
import type { H3ReferenceManifest } from './minimax-h3-reference';

// ─────────────────────────────────────────────
// Build input
// ─────────────────────────────────────────────

export interface ComfyWorkflowBuildInput {
  /** ComfyUI filename returned from /upload/image — for each bound image slot */
  mainImageFilename?: string;
  startFrameFilename?: string;
  endFrameFilename?: string;
  characterReferenceFilenames?: Array<string | undefined>;
  sceneReferenceFilenames?: Array<string | undefined>;
  locationReferenceFilenames?: Array<string | undefined>;
  referenceMedia?: DirectorReferenceMedia[];
  referenceMediaFiles?: Array<string | undefined>;
  h3ReferenceManifest?: H3ReferenceManifest;
  h3FinalPrompt?: string;
  /** Seed value (positive integer) */
  seed?: number;
  motionPrompt?: string;
  positivePrompt?: string;
  negativePrompt?: string;
  /** Duration in seconds (will be rounded to integer) */
  durationSeconds?: number;
  width?: number;
  height?: number;
  frameLength?: number;
  frameRate?: number;
  subtitle?: string;
  /** The director's actual inputs. Unsupported provided inputs must fail. */
  strictImageCapabilities?: boolean;
  requiredImageRoles?: Array<'main' | 'startFrame' | 'endFrame'>;
}

/**
 * Return Comfy-friendly dimensions for a video resolution preset. Dimensions
 * are rounded up to a multiple of 16 because video latent nodes commonly
 * require aligned spatial sizes.
 */
export function getVideoDimensions(
  aspectRatio = '16:9',
  resolution = '480p',
): { width: number; height: number } {
  const match = aspectRatio.match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
  const ratio = match ? Number(match[1]) / Number(match[2]) : 16 / 9;
  const shortEdge = Number.parseInt(resolution, 10) || 480;
  const align = (value: number) => Math.max(16, Math.ceil(value / 16) * 16);

  if (ratio >= 1) {
    return { width: align(shortEdge * ratio), height: align(shortEdge) };
  }
  return { width: align(shortEdge), height: align(shortEdge / ratio) };
}

export interface ComfyWorkflowBuildResult {
  /** Ready-to-submit deep copy of the workflow JSON with parameters injected */
  workflowJson: Record<string, unknown>;
  validation: WorkflowValidationResult;
  /** Fields that were requested but not injected (missing binding or filename) */
  skipped: string[];
  report: WorkflowInputReport;
}

/**
 * The XGPU LTX image does not include Comfyroll's CR Float To Integer node,
 * but it does include the equivalent LTX node. Apply this compatibility fix
 * only to the cloned submission graph; imported and built-in templates stay
 * unchanged so they can still be edited or exported as authored.
 */
export function normalizeComfyWorkflowCompatibility(workflow: Record<string, unknown>): Record<string, unknown> {
  for (const node of Object.values(workflow)) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    const candidate = node as { class_type?: unknown; inputs?: Record<string, unknown> };
    if (!candidate.inputs) continue;

    if (candidate.class_type === 'CR Float To Integer') {
      candidate.class_type = 'LTXFloatToInt';
      if (candidate.inputs._float !== undefined && candidate.inputs.a === undefined) {
        candidate.inputs.a = candidate.inputs._float;
      }
      delete candidate.inputs._float;
    }

    // ComfyUI 0.28+ exposes LTXVAddGuideMulti's dynamic inputs under the
    // num_guides namespace. Older API workflows used flat input names.
    if (candidate.class_type === 'LTXVAddGuideMulti') {
      // COMFY_DYNAMICCOMBO_V3 option keys are strings. A numeric value does
      // not select an option, so the dynamic fields are never expanded before
      // the node's execute() method is called.
      if (typeof candidate.inputs.num_guides === 'number' && Number.isFinite(candidate.inputs.num_guides)) {
        candidate.inputs.num_guides = String(candidate.inputs.num_guides);
      }
      for (const prefix of ['image', 'frame_idx', 'strength']) {
        for (let index = 1; index <= 5; index++) {
          const legacyKey = `${prefix}_${index}`;
          const namespacedKey = `num_guides.${legacyKey}`;
          if (candidate.inputs[legacyKey] !== undefined && candidate.inputs[namespacedKey] === undefined) {
            candidate.inputs[namespacedKey] = candidate.inputs[legacyKey];
          }
          delete candidate.inputs[legacyKey];
        }
      }
    }
  }
  return workflow;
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

function allocateNodeId(workflow: Record<string, unknown>): string {
  const ids = Object.keys(workflow).map(Number).filter(Number.isFinite);
  let next = Math.max(0, ...ids) + 1;
  while (workflow[String(next)]) next += 1;
  return String(next);
}

function buildMiniMaxH3ReferencePrompt(prompt: string, imageCount: number): string {
  const count = Math.max(0, Math.min(H3_FIXED_REF2VA_PICTURE_LIMIT, imageCount));
  const subjectLines = Array.from({ length: count }, (_, index) => {
    const picture = `<Picture ${index + 1}>`;
    const role = index === 0 ? 'the primary subject and visual anchor' : 'a supporting character, object, scene, or location reference';
    return `<Subject ${index + 1}> is ${role} defined by ${picture}; preserve its identity, geometry, materials, and distinctive visual attributes when relevant.`;
  }).join('\n');
  const retentionLines = Array.from({ length: count }, (_, index) =>
    `<Subject ${index + 1}> (reference image ${index + 1}): fully_preserved - retain identity, appearance, and relevant visual attributes.`
  ).join('\n');
  return [
    'subject_definitions:',
    subjectLines || '<Subject 1> is the primary subject defined by the supplied reference media.',
    '',
    'summary:',
    '[reference generation] Generate the target video from the supplied reference images while preserving the referenced subjects and environment.',
    '',
    'retention_analysis:',
    retentionLines || '<Subject 1>: fully_preserved - retain the supplied visual identity and structure.',
    '',
    'detailed_description:',
    prompt.trim(),
    '',
    'overall_soundscape:',
    'Natural synchronized environmental sound and physically plausible action sounds matching the described scene.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
}

function injectImageInput(
  workflow: Record<string, unknown>,
  binding: { nodeId: string; inputKey: string; valueType?: 'filename' | 'image' } | undefined,
  filename: string | undefined,
  field: string,
  report: WorkflowInputReport,
  skipped: string[],
): void {
  if (!binding) { skipped.push(field); report.skipped.push({ field, reason: 'workflow binding missing' }); return; }
  if (!filename) { skipped.push(field); report.skipped.push({ field, reason: 'no input provided' }); return; }
  if (binding.valueType !== 'image') {
    if (!setNodeInput(workflow, binding.nodeId, binding.inputKey, filename)) {
      skipped.push(field);
      report.errors.push(`${field} binding points to an unavailable node input`);
      report.skipped.push({ field, reason: 'node input unavailable' });
      return;
    }
  } else {
    const loadId = allocateNodeId(workflow);
    workflow[loadId] = { class_type: 'LoadImage', inputs: { image: filename } };
    if (!setNodeInput(workflow, binding.nodeId, binding.inputKey, [loadId, 0])) {
      delete workflow[loadId];
      skipped.push(field);
      report.errors.push(`${field} binding points to an unavailable node input`);
      report.skipped.push({ field, reason: 'node input unavailable' });
      return;
    }
  }
  report.injected.push({ field, nodeId: binding.nodeId, filename });
}

function injectMediaManifest(
  workflow: Record<string, unknown>,
  binding: { nodeId: string; inputKey: string } | undefined,
  media: DirectorReferenceMedia[],
  files: Array<string | undefined>,
  report: WorkflowInputReport,
  skipped: string[],
): void {
  if (!binding) return;
  const uploaded = media.map((item, index) => ({ item, file: files[index] })).filter((entry): entry is { item: DirectorReferenceMedia; file: string } => Boolean(entry.file));
  const pictures = uploaded.filter(({ item }) => item.kind === 'picture').length;
  const videos = uploaded.filter(({ item }) => item.kind === 'video').length;
  const videoAudios = uploaded.filter(({ item }) => item.kind === 'video' && item.audioMode === 'paired').length;
  const standaloneAudios = uploaded.filter(({ item }) => item.kind === 'audio').length
    + uploaded.filter(({ item }) => item.kind === 'video' && item.audioMode === 'standalone').length;
  if (pictures > 9 || videos > 3 || videoAudios > 3 || standaloneAudios > 3) {
    report.errors.push(`H3 reference media limits exceeded (pictures ${pictures}/9, videos ${videos}/3, paired audio ${videoAudios}/3, standalone audio ${standaloneAudios}/3)`);
    skipped.push('referenceMedia');
    return;
  }
  const manifest = uploaded.map(({ item, file }, index) => ({
    kind: item.kind,
    file: `${file} [input]`,
    name: item.name ?? `reference-${index + 1}`,
    duration: null,
    has_audio: item.kind === 'video' && item.hasAudio === true,
    audio_mode: item.audioMode ?? (item.kind === 'video' ? 'paired' : 'off'),
    enabled: true,
  }));
  if (!setNodeInput(workflow, binding.nodeId, binding.inputKey, JSON.stringify(manifest))) {
    skipped.push('referenceMedia');
    report.errors.push('referenceMedia binding points to an unavailable node input');
    return;
  }
  report.injected.push({ field: 'referenceMedia', nodeId: binding.nodeId, filename: `${manifest.length} media items` });
}

/**
 * The dynamic H3 workflow accepts arbitrary reference media, so its prompt
 * builder must use the full-reference gate. Imported canvas JSON can retain a
 * stale L2VA/FL2VA builder_state even when the application supplies a full
 * media manifest.
 */
function forceH3ReferenceMode(
  workflow: Record<string, unknown>,
  report: WorkflowInputReport,
): void {
  for (const [nodeId, rawNode] of Object.entries(workflow)) {
    if (!rawNode || typeof rawNode !== 'object' || Array.isArray(rawNode)) continue;
    const node = rawNode as { class_type?: unknown; inputs?: Record<string, unknown> };
    if (node.class_type !== 'MiniMaxH3PromptBuilder' || !node.inputs) continue;

    const rawState = node.inputs.builder_state;
    let state: Record<string, unknown> = {};
    if (typeof rawState === 'string' && rawState.trim()) {
      try {
        const parsed = JSON.parse(rawState) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          state = { ...(parsed as Record<string, unknown>) };
        }
      } catch {
        // A malformed saved state is replaced with a valid minimal state.
      }
    }
    state.mode = 'REF';
    node.inputs.builder_state = JSON.stringify(state);
    report.injected.push({ field: 'h3ReferenceMode', nodeId, filename: 'REF' });
  }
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
  const referenceMedia = input.referenceMedia ?? [];
  const h3Manifest = input.h3ReferenceManifest;
  const manifestPictureCount = h3Manifest?.mode === 'ref2va' ? h3Manifest.items.length : 0;
  const mediaPictureCount = h3Manifest ? 0 : referenceMedia.filter((item) => item.kind === 'picture').length;
  if (h3Manifest?.mode === 'ref2va' && manifestPictureCount > H3_FIXED_REF2VA_PICTURE_LIMIT) {
    report.errors.push(`H3 固定 Ref2VA workflow 最多绑定 ${H3_FIXED_REF2VA_PICTURE_LIMIT} 张图片，当前 ${manifestPictureCount} 张`);
    skipped.push('referenceMedia');
  } else if (manifestPictureCount + mediaPictureCount > 9) {
    report.errors.push(`H3 reference media limits exceeded (pictures ${manifestPictureCount + mediaPictureCount}/9)`);
    skipped.push('referenceMedia');
  } else {
    injectMediaManifest(workflow, b.mediaLoader, referenceMedia, input.referenceMediaFiles ?? [], report, skipped);
  }
  if (h3Manifest?.mode === 'dynamic-media') forceH3ReferenceMode(workflow, report);
  const h3PromptBuilderImageCount = h3Manifest?.mode === 'ref2va' && Object.values(workflow).some((node) => (
    node && typeof node === 'object' && !Array.isArray(node)
      && (node as { class_type?: unknown }).class_type === 'MiniMaxH3PromptBuilder'
  ))
    ? referenceMedia.filter((item, index) => item.kind === 'picture' && Boolean(input.referenceMediaFiles?.[index])).length
    : 0;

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

  if (h3Manifest?.mode === 'ref2va') {
    const h3PictureBindings = [
      b.mainImage,
      ...(b.characterReferences ?? []),
      ...(b.sceneReferences ?? []),
      ...(b.locationReferences ?? []),
    ];
    for (const [index, item] of h3Manifest.items.entries()) {
      injectImageInput(workflow, h3PictureBindings[index], item.comfyFilename, `h3Picture[${item.pictureIndex}]`, report, skipped);
    }
    if (h3Manifest.items.length > h3PictureBindings.length) {
      report.errors.push(`当前 workflow 仅绑定 ${h3PictureBindings.length} 个图片槽位，无法承载 ${h3Manifest.items.length} 个多模态图片槽位`);
    }
  } else {
    injectImageInput(workflow, b.mainImage, input.mainImageFilename, 'mainImage', report, skipped);
    injectImageInput(workflow, b.startFrame, input.startFrameFilename, 'startFrame', report, skipped);
    injectImageInput(workflow, b.endFrame, input.endFrameFilename, 'endFrame', report, skipped);
  }
  inject(b.seed, input.seed, 'seed');
  for (const [index, seed] of (b.seedBindings ?? []).entries()) inject(seed, input.seed, `seed[${index}]`);
  if (b.imageBypass) inject(b.imageBypass, !input.mainImageFilename, 'imageBypass');
  for (const [index, bypass] of (b.imageBypassBindings ?? []).entries()) inject(bypass, !input.mainImageFilename, `imageBypass[${index}]`);
  if (b.positivePrompt) {
    const rawPrompt = input.positivePrompt ?? input.motionPrompt;
    const prompt = input.h3FinalPrompt ?? (h3PromptBuilderImageCount > 0
      ? buildMiniMaxH3ReferencePrompt(rawPrompt ?? '', h3PromptBuilderImageCount)
      : rawPrompt);
    inject(b.positivePrompt, prompt, 'positivePrompt');
  } else {
    inject(b.motionPrompt, input.motionPrompt ?? input.positivePrompt, 'motionPrompt');
  }
  inject(b.negativePrompt, input.negativePrompt, 'negativePrompt');
  inject(b.duration, input.durationSeconds !== undefined ? Math.round(input.durationSeconds) : undefined, 'duration');
  inject(b.width, input.width, 'width');
  inject(b.height, input.height, 'height');
  // ComfyUI receives only the user-selected media, the final prompt, and the
  // shot duration. Model, seed, dimensions, sampler, and other workflow
  // controls remain exactly as authored in the selected JSON.
  const frameLength = input.frameLength ?? (input.durationSeconds !== undefined ? Math.round(input.durationSeconds * (input.frameRate ?? 24)) + 1 : undefined);
  inject(b.frameLength, frameLength, 'frameLength');
  inject(b.frameRate, input.frameRate, 'frameRate');
  inject(b.subtitle, input.subtitle, 'subtitle');

  // LTXVAddGuideMulti stores temporal positions as widget inputs. The
  // workflow length is duration * 24 + 1, so the final valid frame index is
  // duration * 24.
  if (input.durationSeconds !== undefined && Number.isFinite(input.durationSeconds)) {
    const lastFrameIndex = Math.max(0, Math.round(input.durationSeconds) * 24);
    for (const [index, guide] of (b.temporalGuides ?? []).entries()) {
      if (guide.startFrameInputKey) {
        inject({ nodeId: guide.nodeId, inputKey: guide.startFrameInputKey }, 0, `temporalGuide[${index}].startFrame`);
      }
      if (guide.endFrameInputKey) {
        inject({ nodeId: guide.nodeId, inputKey: guide.endFrameInputKey }, lastFrameIndex, `temporalGuide[${index}].endFrame`);
      }
    }
  }

  if (!h3Manifest) {
    // Character references: fill in order, skip extras
    const charRefs = b.characterReferences ?? [];
    const charFiles = input.characterReferenceFilenames ?? [];
    for (let i = 0; i < charRefs.length; i++) {
      const filename = charFiles[i];
      if (filename) {
        injectImageInput(workflow, charRefs[i], filename, `characterReference[${i}]`, report, skipped);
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
        injectImageInput(workflow, sceneRefs[i], filename, `sceneReference[${i}]`, report, skipped);
      }
    }

    // Location references
    const locRefs = b.locationReferences ?? [];
    const locFiles = input.locationReferenceFilenames ?? [];
    for (let i = 0; i < locRefs.length; i++) {
      const filename = locFiles[i];
      if (filename) {
        injectImageInput(workflow, locRefs[i], filename, `locationReference[${i}]`, report, skipped);
      }
    }
  }

  if ((input.characterReferenceFilenames?.length ?? 0) > (b.characterReferences?.length ?? 0)) {
    report.warnings.push(`角色参考超过 workflow 槽位，已截断为 ${b.characterReferences?.length ?? 0} 张`);
  }
  if ((input.sceneReferenceFilenames?.length ?? 0) > (b.sceneReferences?.length ?? 0)) {
    report.warnings.push(`场景参考超过 workflow 槽位，已截断为 ${b.sceneReferences?.length ?? 0} 张`);
  }
  if ((input.locationReferenceFilenames?.length ?? 0) > (b.locationReferences?.length ?? 0)) {
    report.warnings.push(`位置参考超过 workflow 槽位，已截断为 ${b.locationReferences?.length ?? 0} 张`);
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

  const requiredRoles = new Set(input.requiredImageRoles ?? (template.capabilities.mainImageRequired === false ? [] : ['main']));
  const unsupported = (provided: boolean, supported: boolean, label: string) => {
    if (provided && !supported) warnings.push(`${label} input is present but the selected workflow does not support it; it will be ignored`);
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
