// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.

/**
 * Workflow template types and validator — T03
 * Parses ComfyUI API Format JSON and validates node bindings.
 */

// ─────────────────────────────────────────────
// Workflow binding types
// ─────────────────────────────────────────────

export interface NodeBinding {
  nodeId: string;
  inputKey: string;
  role?: string;
  required?: boolean;
  fallbackRole?: string;
  /** For direct IMAGE inputs, the builder inserts a LoadImage node. */
  valueType?: 'filename' | 'image';
}

export type WorkflowMediaKind = 'picture' | 'video' | 'audio';

export interface WorkflowMediaLoaderBinding extends NodeBinding {
  /** Input accepts the MiniMax H3 loader's JSON media manifest. */
  mediaType: 'manifest';
}

export interface WorkflowOutputBinding {
  nodeId: string;
  role: string;
  kind: 'video' | 'image' | 'audio' | 'custom';
}

export interface TemporalGuideBinding {
  nodeId: string;
  startFrameInputKey?: string;
  endFrameInputKey?: string;
}

export interface WorkflowCapabilities {
  /** Explicit mode for new director render routing. Legacy templates may omit it. */
  referenceMode?: 'continuity' | 'multimodal';
  mainImage: boolean;
  /** Whether a main image must be supplied when this workflow is submitted. */
  mainImageRequired?: boolean;
  startFrame: boolean;
  endFrame: boolean;
  characterReference: boolean;
  sceneReference: boolean;
  locationReference: boolean;
  seed: boolean;
  motionPrompt: boolean;
  positivePrompt?: boolean;
  negativePrompt?: boolean;
  duration: boolean;
  subtitle: boolean;
  referenceMedia?: boolean;
}

export interface WorkflowBinding {
  mainImage?: NodeBinding;
  startFrame?: NodeBinding;
  endFrame?: NodeBinding;
  temporalGuides?: TemporalGuideBinding[];
  characterReferences?: NodeBinding[];
  sceneReferences?: NodeBinding[];
  locationReferences?: NodeBinding[];
  seed?: NodeBinding;
  seedBindings?: NodeBinding[];
  imageBypass?: NodeBinding;
  imageBypassBindings?: NodeBinding[];
  motionPrompt?: NodeBinding;
  positivePrompt?: NodeBinding;
  negativePrompt?: NodeBinding;
  duration?: NodeBinding;
  width?: NodeBinding;
  height?: NodeBinding;
  frameLength?: NodeBinding;
  frameRate?: NodeBinding;
  subtitle?: NodeBinding;
  mediaLoader?: WorkflowMediaLoaderBinding;
  outputs?: WorkflowOutputBinding[];
}

export interface WorkflowBindingMetadata {
  method: 'canvas-inferred' | 'api-inferred' | 'provided';
  confidence: 'high' | 'medium' | 'needs_review';
  notes: string[];
  imageSlots: Array<{
    role: WorkflowImageRole | 'unclassified';
    nodeId: string;
    evidence: string;
  }>;
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  version: string;
  /** Immutable original API Format JSON — never mutate this object */
  readonly workflowJson: Record<string, unknown>;
  binding: WorkflowBinding;
  capabilities: WorkflowCapabilities;
  source: 'builtin' | 'imported';
  /** For builtin templates: the original filename from AniFlow */
  sourceFile?: string;
  /** License status — 'pending' until confirmed */
  licenseStatus: 'mit' | 'pending' | 'restricted';
  /** Warnings produced while converting an imported canvas workflow. */
  conversionWarnings?: string[];
  /** Evidence used to infer imported image roles. */
  bindingMetadata?: WorkflowBindingMetadata;
  createdAt: number;
  updatedAt: number;
}

export type WorkflowImageRole = 'main' | 'start_frame' | 'end_frame' | 'scene' | 'location' | 'character_reference';

/**
 * Returns the actual unique image input slots exposed by a workflow.
 * A compatibility fallback may share a node with the real first-frame slot;
 * that fallback must not be shown as a second input in the UI.
 */
export function getWorkflowImageSlots(template: WorkflowTemplate): Array<{ role: WorkflowImageRole; nodeId: string; inputKey: string }> {
  const candidates: Array<{ role: WorkflowImageRole; binding?: NodeBinding }> = [
    { role: 'main', binding: template.binding.mainImage },
    { role: 'start_frame', binding: template.binding.startFrame },
    { role: 'end_frame', binding: template.binding.endFrame },
    ...((template.binding.sceneReferences ?? []).map((binding) => ({ role: 'scene' as const, binding }))),
    ...((template.binding.locationReferences ?? []).map((binding) => ({ role: 'location' as const, binding }))),
    ...((template.binding.characterReferences ?? []).map((binding) => ({ role: 'character_reference' as const, binding }))),
  ];
  const slots: Array<{ role: WorkflowImageRole; nodeId: string; inputKey: string }> = [];
  for (const candidate of candidates) {
    const binding = candidate.binding;
    if (!binding) continue;
    const existing = slots.find((slot) => slot.nodeId === binding.nodeId && slot.inputKey === binding.inputKey);
    if (existing) {
      // Prefer the actual semantic role over a compatibility-only main fallback.
      if (candidate.role !== 'main' && binding.fallbackRole !== candidate.role) existing.role = candidate.role;
      continue;
    }
    slots.push({ role: candidate.role, nodeId: binding.nodeId, inputKey: binding.inputKey });
  }
  return slots;
}

// ─────────────────────────────────────────────
// Validation
// ─────────────────────────────────────────────

export interface WorkflowValidationResult {
  valid: boolean;
  errors: WorkflowValidationError[];
  warnings: WorkflowValidationWarning[];
}

export interface WorkflowValidationError {
  field: string;
  nodeId?: string;
  inputKey?: string;
  message: string;
}

export interface WorkflowValidationWarning {
  field: string;
  nodeId?: string;
  inputKey?: string;
  message: string;
}

function getComfyNodes(workflowJson: Record<string, unknown>): Record<string, unknown> {
  return workflowJson as Record<string, unknown>;
}

function nodeExists(nodes: Record<string, unknown>, nodeId: string): boolean {
  return Object.prototype.hasOwnProperty.call(nodes, nodeId);
}

function inputKeyExists(nodes: Record<string, unknown>, nodeId: string, inputKey: string): boolean {
  const node = nodes[nodeId] as Record<string, unknown> | undefined;
  if (!node) return false;
  const inputs = node.inputs as Record<string, unknown> | undefined;
  return !!inputs && Object.prototype.hasOwnProperty.call(inputs, inputKey);
}

function outputNodeExists(nodes: Record<string, unknown>, nodeId: string): boolean {
  return nodeExists(nodes, nodeId);
}

function validateBinding(
  nodes: Record<string, unknown>,
  binding: NodeBinding | undefined,
  field: string,
  required: boolean,
  errors: WorkflowValidationError[],
): void {
  if (!binding) {
    if (required) {
      errors.push({ field, message: `Required binding "${field}" is not configured` });
    }
    return;
  }
  if (!nodeExists(nodes, binding.nodeId)) {
    errors.push({
      field,
      nodeId: binding.nodeId,
      message: `Node "${binding.nodeId}" does not exist in workflow`,
    });
    return;
  }
  if (!inputKeyExists(nodes, binding.nodeId, binding.inputKey)) {
    errors.push({
      field,
      nodeId: binding.nodeId,
      inputKey: binding.inputKey,
      message: `Input "${binding.inputKey}" not found on node "${binding.nodeId}"`,
    });
  }
}

/**
 * Validates a workflow template's bindings against its JSON nodes.
 * Does not call ComfyUI — purely structural.
 */
export function validateWorkflowTemplate(template: WorkflowTemplate): WorkflowValidationResult {
  const errors: WorkflowValidationError[] = [];
  const warnings: WorkflowValidationWarning[] = [];
  const nodes = getComfyNodes(template.workflowJson);

  if (!template.workflowJson || typeof template.workflowJson !== 'object') {
    errors.push({ field: 'workflowJson', message: 'Workflow JSON is missing or invalid' });
    return { valid: false, errors, warnings };
  }

  validateBinding(nodes, template.binding.mainImage, 'mainImage', template.capabilities.mainImage, errors);
  validateBinding(nodes, template.binding.startFrame, 'startFrame', false, errors);
  validateBinding(nodes, template.binding.endFrame, 'endFrame', false, errors);
  for (const guide of template.binding.temporalGuides ?? []) {
    if (!nodeExists(nodes, guide.nodeId)) {
      errors.push({ field: 'temporalGuide', nodeId: guide.nodeId, message: `Node "${guide.nodeId}" does not exist in workflow` });
      continue;
    }
    if (guide.startFrameInputKey && !inputKeyExists(nodes, guide.nodeId, guide.startFrameInputKey)) {
      errors.push({ field: 'temporalGuide.startFrame', nodeId: guide.nodeId, inputKey: guide.startFrameInputKey, message: `Input "${guide.startFrameInputKey}" not found on node "${guide.nodeId}"` });
    }
    if (guide.endFrameInputKey && !inputKeyExists(nodes, guide.nodeId, guide.endFrameInputKey)) {
      errors.push({ field: 'temporalGuide.endFrame', nodeId: guide.nodeId, inputKey: guide.endFrameInputKey, message: `Input "${guide.endFrameInputKey}" not found on node "${guide.nodeId}"` });
    }
  }
  validateBinding(nodes, template.binding.seed, 'seed', false, errors);
  for (const seed of template.binding.seedBindings ?? []) validateBinding(nodes, seed, `seed[${seed.nodeId}]`, false, errors);
  validateBinding(nodes, template.binding.imageBypass, 'imageBypass', false, errors);
  for (const bypass of template.binding.imageBypassBindings ?? []) validateBinding(nodes, bypass, `imageBypass[${bypass.nodeId}]`, false, errors);
  validateBinding(nodes, template.binding.motionPrompt, 'motionPrompt', false, errors);
  validateBinding(nodes, template.binding.positivePrompt, 'positivePrompt', false, errors);
  validateBinding(nodes, template.binding.negativePrompt, 'negativePrompt', false, errors);
  validateBinding(nodes, template.binding.duration, 'duration', false, errors);
  validateBinding(nodes, template.binding.width, 'width', false, errors);
  validateBinding(nodes, template.binding.height, 'height', false, errors);
  validateBinding(nodes, template.binding.frameLength, 'frameLength', false, errors);
  validateBinding(nodes, template.binding.frameRate, 'frameRate', false, errors);
  validateBinding(nodes, template.binding.subtitle, 'subtitle', false, errors);
  validateBinding(nodes, template.binding.mediaLoader, 'mediaLoader', false, errors);

  for (const ref of template.binding.characterReferences ?? []) {
    validateBinding(nodes, ref, `characterReference[${ref.nodeId}]`, false, errors);
  }
  for (const ref of template.binding.sceneReferences ?? []) {
    validateBinding(nodes, ref, `sceneReference[${ref.nodeId}]`, false, errors);
  }
  for (const ref of template.binding.locationReferences ?? []) {
    validateBinding(nodes, ref, `locationReference[${ref.nodeId}]`, false, errors);
  }
  for (const output of template.binding.outputs ?? []) {
    if (!outputNodeExists(nodes, output.nodeId)) {
      errors.push({ field: `output[${output.role}]`, nodeId: output.nodeId, message: `Output node "${output.nodeId}" does not exist in workflow` });
    }
  }

  const outputs = template.binding.outputs ?? [];
  const seenOutputNodes = new Set<string>();
  for (const output of outputs) {
    if (seenOutputNodes.has(output.nodeId)) {
      errors.push({ field: `output[${output.role}]`, nodeId: output.nodeId, message: `Output node "${output.nodeId}" is declared more than once` });
    }
    seenOutputNodes.add(output.nodeId);
    if (!output.role.trim()) errors.push({ field: 'outputs', nodeId: output.nodeId, message: 'Output role must not be empty' });
    if (output.kind === 'video' && output.role !== 'video_result') {
      errors.push({ field: `output[${output.role}]`, nodeId: output.nodeId, message: 'Video output must use role "video_result"' });
    }
    if (output.kind === 'audio' && output.role !== 'audio_track') {
      errors.push({ field: `output[${output.role}]`, nodeId: output.nodeId, message: 'Audio output must use role "audio_track"' });
    }
    if (output.kind === 'image' && output.role !== 'image_result') {
      errors.push({ field: `output[${output.role}]`, nodeId: output.nodeId, message: 'Image output must use role "image_result"' });
    }
    if (output.role === 'image_result' && output.kind !== 'image') {
      errors.push({ field: `output[${output.role}]`, nodeId: output.nodeId, message: 'image_result must declare kind "image"' });
    }
    if (output.role === 'video_result' && output.kind !== 'video') {
      errors.push({ field: `output[${output.role}]`, nodeId: output.nodeId, message: 'video_result must declare kind "video"' });
    }
  }
  if (outputs.some((output) => output.kind === 'video' || output.role === 'video_result') && outputs.filter((output) => output.role === 'video_result').length !== 1) {
    errors.push({ field: 'outputs', message: 'A video workflow must declare exactly one video_result output' });
  }
  if (outputs.some((output) => output.kind === 'image' || output.role === 'image_result') && outputs.filter((output) => output.role === 'image_result').length !== 1) {
    errors.push({ field: 'outputs', message: 'An image workflow must declare exactly one image_result output' });
  }

  return { valid: errors.length === 0, errors, warnings };
}

// ─────────────────────────────────────────────
// Deep copy for safe parameter injection
// ─────────────────────────────────────────────

/**
 * Returns a deep copy of the workflow JSON ready for parameter injection.
 * The original template.workflowJson is never mutated.
 */
export function cloneWorkflowForSubmission(template: WorkflowTemplate): Record<string, unknown> {
  return JSON.parse(JSON.stringify(template.workflowJson));
}

// ─────────────────────────────────────────────
// AniFlow binding.json parser
// ─────────────────────────────────────────────

interface AniflowBindingJson {
  name?: string;
  version?: string;
  workflowFile?: string;
  bindings?: {
    imageNodeId?: string;
    imageInputKey?: string;
    imageInputType?: 'filename' | 'image';
    mainImageRequired?: boolean;
    startFrameNodeId?: string;
    startFrameInputKey?: string;
    startFrameInputType?: 'filename' | 'image';
    endFrameNodeId?: string;
    endFrameInputKey?: string;
    endFrameInputType?: 'filename' | 'image';
    temporalGuideNodeId?: string;
    temporalGuideStartFrameInputKey?: string;
    temporalGuideEndFrameInputKey?: string;
    seedNodeId?: string;
    seedInputKey?: string;
    seedBindings?: Array<{ nodeId: string; inputKey: string }>;
    imageBypassNodeId?: string;
    imageBypassInputKey?: string;
    imageBypassBindings?: Array<{ nodeId: string; inputKey: string }>;
    motionNodeId?: string;
    motionInputKey?: string;
    positivePromptNodeId?: string;
    positivePromptInputKey?: string;
    negativePromptNodeId?: string;
    negativePromptInputKey?: string;
    durationNodeId?: string;
    durationInputKey?: string;
    widthNodeId?: string;
    widthInputKey?: string;
    heightNodeId?: string;
    heightInputKey?: string;
    frameLengthNodeId?: string;
    frameLengthInputKey?: string;
    frameRateNodeId?: string;
    frameRateInputKey?: string;
    subtitleNodeId?: string;
    subtitleInputKey?: string;
    referenceImageBindingsJson?: string;
    mediaLoaderNodeId?: string;
    mediaLoaderInputKey?: string;
  };
  imageSlots?: Array<{
    nodeId: string;
    inputKey: string;
    role: string;
    required?: boolean;
    imageInputType?: 'filename' | 'image';
  }>;
  outputBindings?: Array<{
    nodeId: string;
    role: string;
    kind?: 'video' | 'image' | 'audio' | 'custom';
  }>;
}

/**
 * Parses an AniFlow binding.json into our WorkflowBinding format.
 */
export function parseAniflowBindingJson(raw: AniflowBindingJson): WorkflowBinding {
  const b = raw.bindings ?? {};
  const binding: WorkflowBinding = {};

  if (b.imageNodeId && b.imageInputKey) {
    binding.mainImage = { nodeId: b.imageNodeId, inputKey: b.imageInputKey, required: b.mainImageRequired !== false, valueType: b.imageInputType };
  }
  if (b.startFrameNodeId && b.startFrameInputKey) {
    binding.startFrame = { nodeId: b.startFrameNodeId, inputKey: b.startFrameInputKey, valueType: b.startFrameInputType };
  }
  if (b.endFrameNodeId && b.endFrameInputKey) {
    binding.endFrame = { nodeId: b.endFrameNodeId, inputKey: b.endFrameInputKey, valueType: b.endFrameInputType };
  }
  if (b.temporalGuideNodeId && (b.temporalGuideStartFrameInputKey || b.temporalGuideEndFrameInputKey)) {
    binding.temporalGuides = [{
      nodeId: b.temporalGuideNodeId,
      startFrameInputKey: b.temporalGuideStartFrameInputKey,
      endFrameInputKey: b.temporalGuideEndFrameInputKey,
    }];
  }
  if (b.seedNodeId && b.seedInputKey) {
    binding.seed = { nodeId: b.seedNodeId, inputKey: b.seedInputKey };
  }
  if (b.seedBindings?.length) binding.seedBindings = b.seedBindings.map((seed) => ({ nodeId: seed.nodeId, inputKey: seed.inputKey }));
  if (b.imageBypassNodeId && b.imageBypassInputKey) binding.imageBypass = { nodeId: b.imageBypassNodeId, inputKey: b.imageBypassInputKey };
  if (b.imageBypassBindings?.length) binding.imageBypassBindings = b.imageBypassBindings.map((item) => ({ nodeId: item.nodeId, inputKey: item.inputKey }));
  if (b.motionNodeId && b.motionInputKey) {
    binding.motionPrompt = { nodeId: b.motionNodeId, inputKey: b.motionInputKey };
  }
  if (b.positivePromptNodeId && b.positivePromptInputKey) {
    binding.positivePrompt = { nodeId: b.positivePromptNodeId, inputKey: b.positivePromptInputKey };
  }
  if (b.negativePromptNodeId && b.negativePromptInputKey) {
    binding.negativePrompt = { nodeId: b.negativePromptNodeId, inputKey: b.negativePromptInputKey };
  }
  if (b.durationNodeId && b.durationInputKey) {
    binding.duration = { nodeId: b.durationNodeId, inputKey: b.durationInputKey };
  }
  if (b.widthNodeId && b.widthInputKey) binding.width = { nodeId: b.widthNodeId, inputKey: b.widthInputKey };
  if (b.heightNodeId && b.heightInputKey) binding.height = { nodeId: b.heightNodeId, inputKey: b.heightInputKey };
  if (b.frameLengthNodeId && b.frameLengthInputKey) binding.frameLength = { nodeId: b.frameLengthNodeId, inputKey: b.frameLengthInputKey };
  if (b.frameRateNodeId && b.frameRateInputKey) binding.frameRate = { nodeId: b.frameRateNodeId, inputKey: b.frameRateInputKey };
  if (b.subtitleNodeId && b.subtitleInputKey) {
    binding.subtitle = { nodeId: b.subtitleNodeId, inputKey: b.subtitleInputKey };
  }
  if (b.mediaLoaderNodeId && b.mediaLoaderInputKey) {
    binding.mediaLoader = { nodeId: b.mediaLoaderNodeId, inputKey: b.mediaLoaderInputKey, mediaType: 'manifest' };
  }

  // Parse referenceImageBindingsJson
  if (b.referenceImageBindingsJson) {
    try {
      const refs = JSON.parse(b.referenceImageBindingsJson) as Array<{
        nodeId: string;
        inputKey: string;
        role: string;
        fallbackToMain?: boolean;
      }>;
      const characters: NodeBinding[] = [];
      const scenes: NodeBinding[] = [];
      const locations: NodeBinding[] = [];
      for (const ref of refs) {
        const nb: NodeBinding = { nodeId: ref.nodeId, inputKey: ref.inputKey, role: ref.role };
        if (ref.role === 'character_reference') characters.push(nb);
        else if (ref.role === 'scene') scenes.push(nb);
        else if (ref.role === 'location') locations.push(nb);
      }
      if (characters.length) binding.characterReferences = characters;
      if (scenes.length) binding.sceneReferences = scenes;
      if (locations.length) binding.locationReferences = locations;
    } catch {
      // malformed JSON — skip references
    }
  }

  // Also parse from imageSlots if present
  if (raw.imageSlots) {
    const characters: NodeBinding[] = binding.characterReferences ?? [];
    const scenes: NodeBinding[] = binding.sceneReferences ?? [];
    const locations: NodeBinding[] = binding.locationReferences ?? [];
    for (const slot of raw.imageSlots) {
      const binding = { nodeId: slot.nodeId, inputKey: slot.inputKey, role: slot.role, required: slot.required, valueType: slot.imageInputType };
      if (slot.role === 'character_reference' && !characters.some(c => c.nodeId === slot.nodeId && c.inputKey === slot.inputKey)) {
        characters.push(binding);
      } else if (slot.role === 'scene' && !scenes.some(s => s.nodeId === slot.nodeId && s.inputKey === slot.inputKey)) {
        scenes.push(binding);
      } else if (slot.role === 'location' && !locations.some(l => l.nodeId === slot.nodeId && l.inputKey === slot.inputKey)) {
        locations.push(binding);
      }
    }
    if (characters.length) binding.characterReferences = characters;
    if (scenes.length) binding.sceneReferences = scenes;
    if (locations.length) binding.locationReferences = locations;
  }

  if (raw.outputBindings?.length) {
    binding.outputs = raw.outputBindings.map((output) => ({
      nodeId: output.nodeId,
      role: output.role,
      kind: output.kind ?? 'custom',
    }));
  }

  return binding;
}

/**
 * Infers capabilities from a binding.
 */
export function capabilitiesFromBinding(
  binding: WorkflowBinding,
  workflowJson?: Record<string, unknown>,
): WorkflowCapabilities {
  const supports = (node: NodeBinding | undefined): boolean => {
    if (!node) return false;
    if (!workflowJson) return true;
    return nodeExists(workflowJson, node.nodeId) && inputKeyExists(workflowJson, node.nodeId, node.inputKey);
  };
  const supportsAny = (nodes: NodeBinding[] | undefined): boolean => (nodes ?? []).some(supports);
  return {
    referenceMode: binding.mediaLoader ? 'multimodal' : (binding.startFrame || binding.endFrame ? 'continuity' : undefined),
    mainImage: supports(binding.mainImage),
    mainImageRequired: supports(binding.mainImage) && binding.mainImage?.required !== false,
    startFrame: supports(binding.startFrame),
    endFrame: supports(binding.endFrame),
    characterReference: supportsAny(binding.characterReferences),
    sceneReference: supportsAny(binding.sceneReferences),
    locationReference: supportsAny(binding.locationReferences),
    seed: supports(binding.seed),
    motionPrompt: supports(binding.motionPrompt),
    positivePrompt: supports(binding.positivePrompt ?? binding.motionPrompt),
    negativePrompt: supports(binding.negativePrompt),
    duration: supports(binding.duration),
    subtitle: supports(binding.subtitle),
    referenceMedia: supports(binding.mediaLoader),
  };
}
