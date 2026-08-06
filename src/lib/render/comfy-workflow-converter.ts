// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

import type { WorkflowBinding, NodeBinding, WorkflowOutputBinding, WorkflowBindingMetadata, WorkflowImageRole, TemporalGuideBinding } from './workflow-template';

export interface ComfyCanvasNode {
  id: number;
  type: string;
  title?: string;
  properties?: Record<string, unknown>;
  inputs?: Array<{ name: string; type?: string; link?: number | null; widget?: { name?: string } }>;
  widgets_values?: unknown[] | Record<string, unknown>;
}

export interface ComfyCanvasWorkflow {
  nodes: ComfyCanvasNode[];
  links?: Array<[number, number, number, number, number, string]>;
  last_node_id?: number;
  [key: string]: unknown;
}

export interface ConvertedComfyWorkflow {
  workflowJson: Record<string, unknown>;
  binding: WorkflowBinding;
  warnings: string[];
  bindingMetadata: WorkflowBindingMetadata;
}

export interface ComfyWorkflowConversionOptions {
  applyBuiltinVideoEnhancements?: boolean;
}

const IMAGE_TYPES = new Set(['LoadImage', 'LoadImageOutput', 'LoadImageMask']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function widgetValue(node: ComfyCanvasNode, name: string): unknown {
  const values = node.widgets_values;
  if (isRecord(values)) return values[name];
  if (!Array.isArray(values)) return undefined;
  const widgetInputs = (node.inputs ?? []).filter((input) => input.widget);
  const index = widgetInputs.findIndex((input) => input.widget?.name === name || input.name === name);
  return index >= 0 ? values[index] : undefined;
}

function asPromptReference(link: number | null | undefined, links: Array<[number, number, number, number, number, string]>) {
  if (link === undefined || link === null) return undefined;
  const source = links.find((candidate) => candidate[0] === link);
  return source ? [String(source[1]), source[2]] : undefined;
}

function nodeBinding(node: ComfyCanvasNode | undefined, inputKey: string): NodeBinding | undefined {
  return node ? { nodeId: String(node.id), inputKey } : undefined;
}

function findNodes(canvas: ComfyCanvasWorkflow, predicate: (node: ComfyCanvasNode) => boolean) {
  return canvas.nodes.filter(predicate);
}

function promptNode(canvas: ComfyCanvasWorkflow, links: Array<[number, number, number, number, number, string]>, negative = false): ComfyCanvasNode | undefined {
  const nodes = findNodes(canvas, (node) => node.type === 'CLIPTextEncode');
  const bySemanticTitle = (node: ComfyCanvasNode) => `${node.title ?? ''} ${String(node.properties?.['Node name for S&R'] ?? '')}`;
  if (!negative) return nodes.find((node) => /positive|正向/i.test(bySemanticTitle(node)))
    ?? nodes.find((node) => String(widgetValue(node, 'text') ?? '').includes('{MOTION_PROMPT}'))
    ?? nodes[0];
  return nodes.find((node) => /negative|负向/i.test(bySemanticTitle(node)))
    ?? nodes.find((node) => node !== promptNode(canvas, links, false))
    ?? nodes[1];
}

function imageNodes(canvas: ComfyCanvasWorkflow): ComfyCanvasNode[] {
  return findNodes(canvas, (node) => IMAGE_TYPES.has(node.type));
}

function linkSourceNode(linkId: number | null | undefined, links: Array<[number, number, number, number, number, string]>, nodes: Map<number, ComfyCanvasNode>) {
  if (linkId === undefined || linkId === null) return undefined;
  const link = links.find((candidate) => candidate[0] === linkId);
  return link ? nodes.get(link[1]) : undefined;
}

function resolveImageSources(node: ComfyCanvasNode | undefined, links: Array<[number, number, number, number, number, string]>, nodes: Map<number, ComfyCanvasNode>, visited = new Set<number>()): ComfyCanvasNode[] {
  if (!node || visited.has(node.id)) return [];
  if (IMAGE_TYPES.has(node.type)) return [node];
  visited.add(node.id);
  const sources: ComfyCanvasNode[] = [];
  for (const input of node.inputs ?? []) {
    const upstream = linkSourceNode(input.link, links, nodes);
    for (const source of resolveImageSources(upstream, links, nodes, visited)) {
      if (!sources.some((candidate) => candidate.id === source.id)) sources.push(source);
    }
  }
  return sources;
}

function textForNode(canvas: ComfyCanvasWorkflow, type: string): string {
  return findNodes(canvas, (node) => node.type === type)
    .map((node) => `${node.title ?? ''} ${String(widgetValue(node, 'text') ?? '')}`)
    .join('\n');
}

function temporalRole(node: ComfyCanvasNode, slotIndex: number, promptText: string): WorkflowImageRole | undefined {
  const values = Array.isArray(node.widgets_values) ? node.widgets_values : [];
  const frame = Number(values[1 + slotIndex * 2]);
  if (frame === 0) return 'start_frame';
  if (frame === 120) return 'end_frame';
  const description = `${node.title ?? ''} ${promptText}`;
  if (/仅?首帧|首帧/.test(description) && slotIndex === 0) return 'start_frame';
  if (/仅?尾帧|尾帧/.test(description) && slotIndex === 0) return 'end_frame';
  if (/首尾帧/.test(description)) return slotIndex === 0 ? 'start_frame' : slotIndex === 1 ? 'end_frame' : undefined;
  return undefined;
}

function semanticRole(node: ComfyCanvasNode): WorkflowImageRole | undefined {
  const text = `${node.title ?? ''} ${(node.properties?.['Node name for S&R'] ?? '')}`;
  if (/位置|构图|position|location/i.test(text)) return 'location';
  if (/场景|scene/i.test(text)) return 'scene';
  if (/主图|角色|main|character/i.test(text)) return 'main';
  return undefined;
}

function imageTitleRole(node: ComfyCanvasNode): WorkflowImageRole | undefined {
  const text = node.title ?? '';
  if (/首帧|frame\s*0|start/i.test(text)) return 'start_frame';
  if (/尾帧|frame\s*120|end/i.test(text)) return 'end_frame';
  if (/位置|构图|position|location/i.test(text)) return 'location';
  if (/场景|scene/i.test(text)) return 'scene';
  if (/主图|角色|main|character/i.test(text)) return 'main';
  return undefined;
}

function buildImageBindings(canvas: ComfyCanvasWorkflow, guideNodes: ComfyCanvasNode[], promptText: string, links: Array<[number, number, number, number, number, string]>) {
  const images = imageNodes(canvas);
  const nodes = new Map(canvas.nodes.map((node) => [node.id, node]));
  const roles = new Map<number, Array<{ role: WorkflowImageRole; evidence: string }>>();
  const addRole = (source: ComfyCanvasNode, role: WorkflowImageRole, evidence: string) => {
    const existing = roles.get(source.id) ?? [];
    const sameRole = existing.find((item) => item.role === role);
    if (sameRole) {
      if (!sameRole.evidence.includes(evidence)) sameRole.evidence = `${sameRole.evidence}；${evidence}`;
    } else {
      existing.push({ role, evidence });
    }
    roles.set(source.id, existing);
  };

  for (const guideNode of guideNodes) {
    const imageInputs = (guideNode.inputs ?? []).filter((input) => input.name.startsWith('image'));
    for (let slotIndex = 0; slotIndex < imageInputs.length; slotIndex += 1) {
      const input = imageInputs[slotIndex];
      if (!input.name.startsWith('image')) continue;
      const upstream = linkSourceNode(input.link, links, nodes);
      const sources = resolveImageSources(upstream, links, nodes);
      let role: WorkflowImageRole | undefined;
      let evidence = `${guideNode.type}.${input.name}`;
      if (guideNode.type === 'LTXVAddGuideMulti') {
        role = temporalRole(guideNode, slotIndex, promptText);
        if (role) evidence += `，帧位 ${role === 'start_frame' ? '0' : '120'}`;
      } else if (guideNode.type === 'LTXVImgToVideoConditionOnly') {
        role = 'main';
        evidence += '，单图生视频图像输入';
      } else {
        role = semanticRole(guideNode);
      }
      for (const source of sources) {
        const titledRole = imageTitleRole(source);
        // A single-purpose workflow may connect its only image to image_1
        // while the image title says "尾帧". The explicit source title is
        // stronger evidence than the guide slot's default temporal position.
        const sourceRole = titledRole ?? role;
        if (sourceRole) {
          addRole(source, sourceRole, titledRole ? `LoadImage.title：${source.title}${role && role !== titledRole ? `；${evidence}` : ''}` : evidence);
        }
      }
    }
  }

  // Canny is a semantic location/position branch even though the guide node
  // receives the preprocessed output instead of the original LoadImage node.
  for (const canny of findNodes(canvas, (node) => node.type === 'CannyEdgePreprocessor')) {
    const upstream = linkSourceNode(canny.inputs?.find((input) => input.name === 'image')?.link, links, nodes);
    for (const source of resolveImageSources(upstream, links, nodes)) addRole(source, 'location', 'CannyEdgePreprocessor.image，位置/构图分支');
  }

  const usedImages = images.filter((image) => roles.has(image.id));
  const connectedImages = images.filter((image) => {
    for (const node of canvas.nodes) {
      if (node === image) continue;
      if ((node.inputs ?? []).some((input) => resolveImageSources(linkSourceNode(input.link, links, nodes), links, nodes).some((source) => source.id === image.id))) return true;
    }
    return false;
  });
  const ordered = usedImages.length ? usedImages : connectedImages;
  const metadataSlots: WorkflowBindingMetadata['imageSlots'] = [];
  const notes: string[] = [];
  let confidence: WorkflowBindingMetadata['confidence'] = 'high';

  const bindings: WorkflowBinding = {};
  for (let index = 0; index < ordered.length; index += 1) {
    const node = ordered[index];
    const inputKey = 'image';
    const binding = nodeBinding(node, inputKey);
    if (!binding) continue;
    const inferred = roles.get(node.id) ?? [];
    const role = inferred.find((item) => item.role === 'start_frame' || item.role === 'end_frame') ?? inferred[0];
    const effectiveRole = role?.role;
    metadataSlots.push({ role: effectiveRole ?? 'unclassified', nodeId: binding.nodeId, evidence: role?.evidence ?? '未找到明确的图像语义连线' });
    if (!effectiveRole) confidence = 'needs_review';
    if (effectiveRole === 'main') bindings.mainImage = { ...binding, required: true };
    else if (effectiveRole === 'start_frame') bindings.startFrame = binding;
    else if (effectiveRole === 'end_frame') bindings.endFrame = binding;
    else if (effectiveRole === 'scene') (bindings.sceneReferences ??= []).push({ ...binding, role: effectiveRole });
    else if (effectiveRole === 'location') (bindings.locationReferences ??= []).push({ ...binding, role: effectiveRole });
    else if (effectiveRole === 'character_reference') (bindings.characterReferences ??= []).push({ ...binding, role: effectiveRole });
  }
  // The director contract always has a main image. Single-purpose canvas
  // workflows ("only first" / "only last") use that same image as the main
  // reference, so expose an explicit fallback binding without changing the graph.
  if (!bindings.mainImage && ordered[0]) {
    const fallback = bindings.startFrame ? 'start_frame' : bindings.endFrame ? 'end_frame' : undefined;
    if (fallback) bindings.mainImage = { nodeId: String(fallback === 'start_frame' ? bindings.startFrame!.nodeId : bindings.endFrame!.nodeId), inputKey: 'image', required: true, fallbackRole: fallback };
  }
  if (!usedImages.length && ordered.length) {
    confidence = 'needs_review';
    notes.push('已找到图像连线，但节点没有足够语义，图像角色待确认。');
  }
  if (!ordered.length && images.length) {
    confidence = 'needs_review';
    notes.push('LoadImage 节点均未连接到可识别的图像输入，已忽略画布占位节点。');
  }
  if (confidence === 'needs_review') notes.push('部分图像角色无法从节点语义确定，请导入后人工确认。');
  const metadata: WorkflowBindingMetadata = { method: 'canvas-inferred', confidence, notes, imageSlots: metadataSlots };
  return { bindings, metadata };
}

function imageRolesFromPrompt(prompt: string | undefined): string[] {
  const matches: Array<{ role: string; index: number }> = [];
  const terms: Array<[string, string]> = [
    ['start_frame', '首帧'], ['end_frame', '尾帧'], ['main', '主图'],
    ['scene', '场景参考'], ['location', '位置参考'], ['character_reference', '角色参考'],
  ];
  for (const [role, term] of terms) {
    const index = prompt?.indexOf(term) ?? -1;
    if (index >= 0) matches.push({ role, index });
  }
  return matches.sort((a, b) => a.index - b.index).map((match) => match.role);
}

function convertNode(node: ComfyCanvasNode, links: Array<[number, number, number, number, number, string]>): Record<string, unknown> {
  const inputs: Record<string, unknown> = {};
  for (const input of node.inputs ?? []) {
    const linked = asPromptReference(input.link, links);
    if (linked) {
      inputs[input.name] = linked;
    } else if (input.widget) {
      const value = widgetValue(node, input.name);
      if (value !== undefined && input.name !== 'upload') inputs[input.name] = value;
    } else if (input.type?.includes('IMAGE') || input.name === 'first_frame' || input.name === 'last_frame') {
      // Keep unconnected image sockets in API format so an importer can bind
      // them later by inserting a LoadImage node at submission time.
      inputs[input.name] = null;
    }
  }
  if (node.type === 'EmptyLTXVLatentVideo' && Array.isArray(node.widgets_values)) {
    const [width, height, length, batch] = node.widgets_values;
    if (typeof width === 'number') inputs.width = width;
    if (typeof height === 'number') inputs.height = height;
    if (typeof length === 'number' && inputs.length === undefined) inputs.length = length;
    if (typeof batch === 'number') inputs.batch_size = batch;
  }
  if (node.type === 'LoadImage' && Array.isArray(node.widgets_values) && typeof node.widgets_values[0] === 'string') {
    inputs.image = node.widgets_values[0];
  }
  if (node.type === 'MiniMaxH3MediaLoader' && Array.isArray(node.widgets_values)) {
    inputs.media_state = typeof node.widgets_values[0] === 'string' ? node.widgets_values[0] : '[]';
  }
  if (node.type === 'MiniMaxH3PromptBuilder' && Array.isArray(node.widgets_values)) {
    if (inputs.prompt_text === undefined) inputs.prompt_text = node.widgets_values[0] ?? '';
    if (inputs.builder_state === undefined) inputs.builder_state = node.widgets_values[1] ?? '{}';
  }
  if (node.type === 'MiniMaxH3ReferenceToVideo') {
    // Dynamic Autogrow image sockets are represented as ref_images.ref_image_N
    // in API prompts. Keep empty optional sockets so the application can
    // inject LoadImage references into the graph at submit time.
    for (let index = 0; index < 9; index += 1) {
      const key = `ref_images.ref_image_${index}`;
      const legacyKey = `ref_image_${index}`;
      if (inputs[key] === undefined && inputs[legacyKey] !== undefined) {
        inputs[key] = inputs[legacyKey];
        delete inputs[legacyKey];
      }
      if (inputs[key] === undefined) inputs[key] = null;
    }
  }
  if (node.type === 'RandomNoise' && Array.isArray(node.widgets_values) && typeof node.widgets_values[0] === 'number') {
    inputs.noise_seed = node.widgets_values[0];
  }
  if (node.type === 'CLIPTextEncode' && Array.isArray(node.widgets_values) && typeof node.widgets_values[0] === 'string') {
    inputs.text = node.widgets_values[0];
  }
  if (['PrimitiveInt', 'PrimitiveFloat', 'PrimitiveBoolean', 'PrimitiveString'].includes(node.type)) {
    const value = Array.isArray(node.widgets_values) ? node.widgets_values[0] : undefined;
    if (value !== undefined) inputs.value = value;
  }
  if (node.type === 'LTXVAddGuideMulti' && Array.isArray(node.widgets_values)) {
    const guideCount = Math.max(0, Number(node.widgets_values[0]) || 0);
    if (guideCount > 0) inputs.num_guides = guideCount;
    for (let slotIndex = 0; slotIndex < guideCount; slotIndex += 1) {
      const frame = Number(node.widgets_values[1 + slotIndex * 2]);
      const strength = Number(node.widgets_values[2 + slotIndex * 2]);
      if (Number.isFinite(frame)) inputs[`frame_idx_${slotIndex + 1}`] = frame;
      if (Number.isFinite(strength)) inputs[`strength_${slotIndex + 1}`] = strength;
    }
  }
  return { class_type: node.type, inputs };
}

function promptReference(value: unknown): [string, number] | undefined {
  return Array.isArray(value) && typeof value[0] === 'string' && typeof value[1] === 'number'
    ? [value[0], value[1]]
    : undefined;
}

/** Applies the standard built-in LTX post-processing chain. */
export function applyBuiltinVideoEnhancements(workflow: Record<string, unknown>): Record<string, unknown> {
  const enhanced = JSON.parse(JSON.stringify(workflow)) as Record<string, unknown>;
  const usedIds = new Set(Object.keys(enhanced));
  let nextId = Math.max(0, ...Object.keys(enhanced).map(Number).filter(Number.isFinite)) + 1;
  const allocateId = () => {
    while (usedIds.has(String(nextId))) nextId += 1;
    const id = String(nextId);
    usedIds.add(id);
    nextId += 1;
    return id;
  };

  for (const node of Object.values(enhanced)) {
    if (!isRecord(node) || !isRecord(node.inputs)) continue;
    if (node.class_type === 'CFGGuider') node.inputs.cfg = 2;
    if (node.class_type !== 'VHS_VideoCombine') continue;
    node.inputs.frame_rate = 48;
    const images = promptReference(node.inputs.images);
    if (!images) continue;
    const source = enhanced[images[0]];
    if (isRecord(source) && source.class_type === 'RIFE VFI') continue;
    const rifeId = allocateId();
    enhanced[rifeId] = {
      class_type: 'RIFE VFI',
      inputs: {
        ckpt_name: 'rife49.pth',
        clear_cache_after_n_frames: 20,
        multiplier: 2,
        fast_mode: true,
        ensemble: false,
        scale_factor: 1,
        frames: images,
      },
    };
    node.inputs.images = [rifeId, 0];
  }
  return enhanced;
}

function temporalGuideBinding(node: ComfyCanvasNode, promptText: string): TemporalGuideBinding | undefined {
  if (node.type !== 'LTXVAddGuideMulti' || !Array.isArray(node.widgets_values)) return undefined;
  const guideCount = Math.max(0, Number(node.widgets_values[0]) || 0);
  let startFrameInputKey: string | undefined;
  let endFrameInputKey: string | undefined;
  for (let slotIndex = 0; slotIndex < guideCount; slotIndex += 1) {
    const role = temporalRole(node, slotIndex, promptText);
    if (role === 'start_frame') startFrameInputKey = `frame_idx_${slotIndex + 1}`;
    if (role === 'end_frame') endFrameInputKey = `frame_idx_${slotIndex + 1}`;
  }
  if (!startFrameInputKey && !endFrameInputKey) return undefined;
  return { nodeId: String(node.id), startFrameInputKey, endFrameInputKey };
}

/** Converts a ComfyUI canvas export into the API Prompt format used by /prompt. */
export function convertComfyCanvasToApi(canvas: ComfyCanvasWorkflow, options: ComfyWorkflowConversionOptions = {}): ConvertedComfyWorkflow {
  if (!canvas || !Array.isArray(canvas.nodes)) throw new Error('不是有效的 ComfyUI 画布工作流：缺少 nodes');
  const links = Array.isArray(canvas.links) ? canvas.links : [];
  const workflowJson: Record<string, unknown> = {};
  for (const node of canvas.nodes) {
    if (!Number.isFinite(node.id) || !node.type || node.type === 'Note' || node.type === 'Reroute') continue;
    workflowJson[String(node.id)] = convertNode(node, links);
  }
  const normalizedWorkflow = options.applyBuiltinVideoEnhancements
    ? applyBuiltinVideoEnhancements(workflowJson)
    : workflowJson;

  const positive = promptNode(canvas, links);
  const negative = promptNode(canvas, links, true);
  const guideNodes = findNodes(canvas, (node) => node.type === 'LTXVAddGuideMulti' || node.type === 'LTXVImgToVideoConditionOnly' || node.type === 'LTXAddVideoICLoRAGuide');
  const promptText = String(widgetValue(positive ?? { id: 0, type: '' }, 'text') ?? '');
  const imageResult = buildImageBindings(canvas, guideNodes, promptText, links);
  const binding = imageResult.bindings;
  const multimodal = findNodes(canvas, (node) => node.type === 'MiniMaxH3ImageToVideo')[0];
  if (multimodal) {
    binding.mainImage = { nodeId: String(multimodal.id), inputKey: 'first_frame', valueType: 'image', required: false };
    binding.endFrame = { nodeId: String(multimodal.id), inputKey: 'last_frame', valueType: 'image', required: false };
    binding.positivePrompt = { nodeId: String(multimodal.id), inputKey: 'prompt' };
    binding.motionPrompt = { nodeId: String(multimodal.id), inputKey: 'prompt' };
    binding.width = { nodeId: String(multimodal.id), inputKey: 'width' };
    binding.height = { nodeId: String(multimodal.id), inputKey: 'height' };
    binding.frameLength = { nodeId: String(multimodal.id), inputKey: 'length' };
    imageResult.metadata.imageSlots = [
      { role: 'main', nodeId: String(multimodal.id), evidence: 'MiniMaxH3ImageToVideo.first_frame（可选 I2V 首帧）' },
      { role: 'end_frame', nodeId: String(multimodal.id), evidence: 'MiniMaxH3ImageToVideo.last_frame（可选 I2V 尾帧）' },
    ];
    imageResult.metadata.confidence = 'high';
  }
  const imageConditioners = findNodes(canvas, (node) => node.type === 'LTXVImgToVideoConditionOnly');
  if (imageConditioners.length) {
    const nodeMap = new Map(canvas.nodes.map((item) => [item.id, item] as const));
    const sourceImage = imageNodes(canvas).find((node) => imageConditioners.some((conditioner) => {
      const imageInput = conditioner.inputs?.find((input) => input.name === 'image');
      const source = linkSourceNode(imageInput?.link, links, nodeMap);
      return resolveImageSources(source, links, nodeMap).some((candidate) => candidate.id === node.id);
    }));
    if (sourceImage) binding.mainImage = { nodeId: String(sourceImage.id), inputKey: 'image', required: false };
    binding.imageBypassBindings = imageConditioners.map((conditioner) => ({ nodeId: String(conditioner.id), inputKey: 'bypass' }));
  }
  const temporalGuides = guideNodes
    .map((node) => temporalGuideBinding(node, promptText))
    .filter((guide): guide is TemporalGuideBinding => Boolean(guide));
  if (temporalGuides.length) binding.temporalGuides = temporalGuides;
  const seeds = findNodes(canvas, (node) => node.type === 'RandomNoise');
  const seed = seeds[0];
  const duration = findNodes(canvas, (node) => node.type === 'INTConstant')[0];
  const frameLength = findNodes(canvas, (node) => node.type === 'PrimitiveInt' && /frame|帧/i.test(`${node.title ?? ''} ${String(node.properties?.['Node name for S&R'] ?? '')}`))[0]
    ?? findNodes(canvas, (node) => node.type === 'PrimitiveInt' && node.inputs?.some((input) => input.name === 'value') === true)[0];
  const frameRate = findNodes(canvas, (node) => node.type === 'PrimitiveFloat' && /fps|frame.?rate/i.test(`${node.title ?? ''} ${String(node.properties?.['Node name for S&R'] ?? '')}`))[0];
  const output = findNodes(canvas, (node) => node.type === 'VHS_VideoCombine' || /VideoCombine|SaveVideo/i.test(node.type))[0];
  if (positive) binding.positivePrompt = { nodeId: String(positive.id), inputKey: 'text' };
  if (positive) binding.motionPrompt = { nodeId: String(positive.id), inputKey: 'text' };
  if (negative) binding.negativePrompt = { nodeId: String(negative.id), inputKey: 'text' };
  if (seed) binding.seed = { nodeId: String(seed.id), inputKey: 'noise_seed' };
  if (seeds.length > 1) binding.seedBindings = seeds.map((node) => ({ nodeId: String(node.id), inputKey: 'noise_seed' }));
  if (duration) binding.duration = { nodeId: String(duration.id), inputKey: 'value' };
  if (frameLength) binding.frameLength = { nodeId: String(frameLength.id), inputKey: 'value' };
  if (frameRate) binding.frameRate = { nodeId: String(frameRate.id), inputKey: 'value' };
  const emptyVideo = findNodes(canvas, (node) => node.type === 'EmptyLTXVLatentVideo')[0];
  if (emptyVideo) {
    binding.width = { nodeId: String(emptyVideo.id), inputKey: 'width' };
    binding.height = { nodeId: String(emptyVideo.id), inputKey: 'height' };
    if (!binding.frameLength && emptyVideo.inputs?.some((input) => input.name === 'length')) {
      binding.frameLength = { nodeId: String(emptyVideo.id), inputKey: 'length' };
    }
  }
  if (output) {
    const outputBinding: WorkflowOutputBinding = { nodeId: String(output.id), role: 'video_result', kind: 'video' };
    binding.outputs = [outputBinding];
  }

  const warnings: string[] = [...imageResult.metadata.notes];
  if (!binding.mainImage) warnings.push('未自动识别到主图输入，请导入后检查绑定。');
  if (!output) warnings.push('未自动识别到视频输出节点，请导入后检查输出绑定。');
  return { workflowJson: normalizedWorkflow, binding, warnings, bindingMetadata: imageResult.metadata };
}

export function isComfyCanvasWorkflow(value: unknown): value is ComfyCanvasWorkflow {
  return isRecord(value) && Array.isArray(value.nodes);
}

export function isComfyApiWorkflow(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || Array.isArray(value.nodes)) return false;
  const entries = Object.values(value);
  return entries.length > 0 && entries.every((node) => isRecord(node) && typeof node.class_type === 'string' && isRecord(node.inputs));
}

/** Best-effort bindings for API JSON that was imported without an AniFlow binding file. */
export function inferComfyApiBinding(workflow: Record<string, unknown>): WorkflowBinding {
  return inferComfyApiBindingWithMetadata(workflow).binding;
}

function apiReference(value: unknown): string | undefined {
  return Array.isArray(value) && typeof value[0] === 'string' ? value[0] : undefined;
}

function apiImageRoleFromConsumer(consumerType: string, inputKey: string): { role: WorkflowImageRole; evidence: string; confidence: WorkflowBindingMetadata['confidence'] } | undefined {
  if (consumerType === 'LTXVAddGuideMulti' && inputKey === 'image_1') return { role: 'start_frame', evidence: 'LTXVAddGuideMulti.image_1（帧位 0）', confidence: 'high' };
  if (consumerType === 'LTXVAddGuideMulti' && inputKey === 'image_2') return { role: 'end_frame', evidence: 'LTXVAddGuideMulti.image_2（帧位 120）', confidence: 'high' };
  if (consumerType === 'LTXVImgToVideoConditionOnly' && inputKey === 'image') return { role: 'main', evidence: 'LTXVImgToVideoConditionOnly.image（单图生视频）', confidence: 'high' };
  return undefined;
}

export function inferComfyApiBindingWithMetadata(workflow: Record<string, unknown>): { binding: WorkflowBinding; metadata: WorkflowBindingMetadata } {
  const nodes = Object.entries(workflow).map(([id, raw]) => ({
    id,
    node: raw as Record<string, unknown>,
    type: isRecord(raw) ? String(raw.class_type ?? '') : '',
  }));
  const inputsOf = (item: typeof nodes[number]) => isRecord(item.node.inputs) ? item.node.inputs : {};
  const find = (types: string[]) => nodes.find((item) => types.includes(item.type));
  const images = nodes.filter((item) => IMAGE_TYPES.has(item.type));
  const binding: WorkflowBinding = {};
  const temporalGuides: TemporalGuideBinding[] = [];
  for (const item of nodes.filter((entry) => entry.type === 'LTXVAddGuideMulti')) {
    const inputs = inputsOf(item);
    const startFrameInputKey = Object.prototype.hasOwnProperty.call(inputs, 'frame_idx_1') ? 'frame_idx_1' : undefined;
    const endFrameInputKey = Object.prototype.hasOwnProperty.call(inputs, 'frame_idx_2') ? 'frame_idx_2' : undefined;
    if (startFrameInputKey || endFrameInputKey) temporalGuides.push({ nodeId: item.id, startFrameInputKey, endFrameInputKey });
  }
  if (temporalGuides.length) binding.temporalGuides = temporalGuides;
  const imageRoles = new Map<string, { role: WorkflowImageRole; evidence: string; confidence: WorkflowBindingMetadata['confidence'] }>();
  for (const consumer of nodes) {
    const inputs = inputsOf(consumer);
    for (const [inputKey, value] of Object.entries(inputs)) {
      const sourceId = apiReference(value);
      if (!sourceId || !images.some((image) => image.id === sourceId)) continue;
      const evidence = apiImageRoleFromConsumer(consumer.type, inputKey);
      if (evidence && !imageRoles.has(sourceId)) imageRoles.set(sourceId, evidence);
    }
  }
  const connectedImages = images.filter((image) => imageRoles.has(image.id));
  for (const image of connectedImages) {
    const inferred = imageRoles.get(image.id);
    if (!inferred) continue;
    const imageBinding = { nodeId: image.id, inputKey: 'image' };
    if (inferred.role === 'main') binding.mainImage = { ...imageBinding, required: true };
    else if (inferred.role === 'start_frame') binding.startFrame = imageBinding;
    else if (inferred.role === 'end_frame') binding.endFrame = imageBinding;
  }
  const prompts = nodes.filter((item) => item.type === 'CLIPTextEncode');
  const positive = prompts.find((item) => String(inputsOf(item).text ?? '').includes('{MOTION_PROMPT}')) ?? prompts[0];
  const negative = prompts.find((item) => item !== positive) ?? prompts[1];
  if (positive) {
    binding.positivePrompt = { nodeId: positive.id, inputKey: 'text' };
    binding.motionPrompt = { nodeId: positive.id, inputKey: 'text' };
  }
  if (negative) binding.negativePrompt = { nodeId: negative.id, inputKey: 'text' };
  const seed = find(['RandomNoise']);
  const duration = find(['INTConstant']);
  const output = find(['VHS_VideoCombine', 'SaveVideo']);
  if (seed) binding.seed = { nodeId: seed.id, inputKey: 'noise_seed' };
  if (duration) binding.duration = { nodeId: duration.id, inputKey: 'value' };
  if (output) binding.outputs = [{ nodeId: output.id, role: 'video_result', kind: 'video' }];
  const imageSlots: WorkflowBindingMetadata['imageSlots'] = connectedImages.map((image) => {
    const inferred = imageRoles.get(image.id);
    return { nodeId: image.id, role: inferred?.role ?? 'unclassified', evidence: inferred?.evidence ?? 'API 连线未提供图像语义' };
  });
  const notes: string[] = [];
  let confidence: WorkflowBindingMetadata['confidence'] = imageSlots.length ? 'medium' : 'needs_review';
  if (images.length > connectedImages.length) notes.push('已忽略未连接的 LoadImage 节点。');
  if (images.some((image) => !imageRoles.has(image.id))) {
    notes.push('API 格式不保留画布标题，无法仅凭连线判断场景、位置或角色参考图；请导入后确认。');
    confidence = 'needs_review';
  }
  if (!imageSlots.length && images.length) notes.push('未找到 LoadImage 到已知图像输入的 API 连线。');
  const metadata: WorkflowBindingMetadata = { method: 'api-inferred', confidence, notes, imageSlots };
  return { binding, metadata };
}
