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
}

export interface WorkflowCapabilities {
  mainImage: boolean;
  startFrame: boolean;
  endFrame: boolean;
  characterReference: boolean;
  sceneReference: boolean;
  locationReference: boolean;
  seed: boolean;
  motionPrompt: boolean;
  duration: boolean;
  subtitle: boolean;
}

export interface WorkflowBinding {
  mainImage?: NodeBinding;
  startFrame?: NodeBinding;
  endFrame?: NodeBinding;
  characterReferences?: NodeBinding[];
  sceneReferences?: NodeBinding[];
  locationReferences?: NodeBinding[];
  seed?: NodeBinding;
  motionPrompt?: NodeBinding;
  duration?: NodeBinding;
  subtitle?: NodeBinding;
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
  createdAt: number;
  updatedAt: number;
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

function validateBinding(
  nodes: Record<string, unknown>,
  binding: NodeBinding | undefined,
  field: string,
  required: boolean,
  errors: WorkflowValidationError[],
  warnings: WorkflowValidationWarning[],
): void {
  if (!binding) {
    if (required) {
      errors.push({ field, message: `Required binding "${field}" is not configured` });
    }
    return;
  }
  if (!nodeExists(nodes, binding.nodeId)) {
    (required ? errors : warnings).push({
      field,
      nodeId: binding.nodeId,
      message: `Node "${binding.nodeId}" does not exist in workflow`,
    });
    return;
  }
  if (!inputKeyExists(nodes, binding.nodeId, binding.inputKey)) {
    (required ? errors : warnings).push({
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

  validateBinding(nodes, template.binding.mainImage, 'mainImage', template.capabilities.mainImage, errors, warnings);
  validateBinding(nodes, template.binding.startFrame, 'startFrame', false, errors, warnings);
  validateBinding(nodes, template.binding.endFrame, 'endFrame', false, errors, warnings);
  validateBinding(nodes, template.binding.seed, 'seed', false, errors, warnings);
  validateBinding(nodes, template.binding.motionPrompt, 'motionPrompt', false, errors, warnings);
  validateBinding(nodes, template.binding.duration, 'duration', false, errors, warnings);
  validateBinding(nodes, template.binding.subtitle, 'subtitle', false, errors, warnings);

  for (const ref of template.binding.characterReferences ?? []) {
    validateBinding(nodes, ref, `characterReference[${ref.nodeId}]`, false, errors, warnings);
  }
  for (const ref of template.binding.sceneReferences ?? []) {
    validateBinding(nodes, ref, `sceneReference[${ref.nodeId}]`, false, errors, warnings);
  }
  for (const ref of template.binding.locationReferences ?? []) {
    validateBinding(nodes, ref, `locationReference[${ref.nodeId}]`, false, errors, warnings);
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
    startFrameNodeId?: string;
    startFrameInputKey?: string;
    endFrameNodeId?: string;
    endFrameInputKey?: string;
    seedNodeId?: string;
    seedInputKey?: string;
    motionNodeId?: string;
    motionInputKey?: string;
    durationNodeId?: string;
    durationInputKey?: string;
    subtitleNodeId?: string;
    subtitleInputKey?: string;
    referenceImageBindingsJson?: string;
  };
  imageSlots?: Array<{
    nodeId: string;
    inputKey: string;
    role: string;
    required?: boolean;
  }>;
}

/**
 * Parses an AniFlow binding.json into our WorkflowBinding format.
 */
export function parseAniflowBindingJson(raw: AniflowBindingJson): WorkflowBinding {
  const b = raw.bindings ?? {};
  const binding: WorkflowBinding = {};

  if (b.imageNodeId && b.imageInputKey) {
    binding.mainImage = { nodeId: b.imageNodeId, inputKey: b.imageInputKey, required: true };
  }
  if (b.startFrameNodeId && b.startFrameInputKey) {
    binding.startFrame = { nodeId: b.startFrameNodeId, inputKey: b.startFrameInputKey };
  }
  if (b.endFrameNodeId && b.endFrameInputKey) {
    binding.endFrame = { nodeId: b.endFrameNodeId, inputKey: b.endFrameInputKey };
  }
  if (b.seedNodeId && b.seedInputKey) {
    binding.seed = { nodeId: b.seedNodeId, inputKey: b.seedInputKey };
  }
  if (b.motionNodeId && b.motionInputKey) {
    binding.motionPrompt = { nodeId: b.motionNodeId, inputKey: b.motionInputKey };
  }
  if (b.durationNodeId && b.durationInputKey) {
    binding.duration = { nodeId: b.durationNodeId, inputKey: b.durationInputKey };
  }
  if (b.subtitleNodeId && b.subtitleInputKey) {
    binding.subtitle = { nodeId: b.subtitleNodeId, inputKey: b.subtitleInputKey };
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
      if (slot.role === 'character_reference' && !characters.some(c => c.nodeId === slot.nodeId)) {
        characters.push({ nodeId: slot.nodeId, inputKey: slot.inputKey, role: slot.role, required: slot.required });
      } else if (slot.role === 'scene' && !scenes.some(s => s.nodeId === slot.nodeId)) {
        scenes.push({ nodeId: slot.nodeId, inputKey: slot.inputKey, role: slot.role });
      } else if (slot.role === 'location' && !locations.some(l => l.nodeId === slot.nodeId)) {
        locations.push({ nodeId: slot.nodeId, inputKey: slot.inputKey, role: slot.role });
      }
    }
    if (characters.length) binding.characterReferences = characters;
    if (scenes.length) binding.sceneReferences = scenes;
    if (locations.length) binding.locationReferences = locations;
  }

  return binding;
}

/**
 * Infers capabilities from a binding.
 */
export function capabilitiesFromBinding(binding: WorkflowBinding): WorkflowCapabilities {
  return {
    mainImage: !!binding.mainImage,
    startFrame: !!binding.startFrame,
    endFrame: !!binding.endFrame,
    characterReference: !!(binding.characterReferences?.length),
    sceneReference: !!(binding.sceneReferences?.length),
    locationReference: !!(binding.locationReferences?.length),
    seed: !!binding.seed,
    motionPrompt: !!binding.motionPrompt,
    duration: !!binding.duration,
    subtitle: !!binding.subtitle,
  };
}
