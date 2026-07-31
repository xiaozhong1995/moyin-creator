// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

import type { WorkflowBinding, NodeBinding, WorkflowOutputBinding, WorkflowBindingMetadata, WorkflowImageRole } from './workflow-template';

export interface ComfyCanvasNode {
  id: number;
  type: string;
  title?: string;
  properties?: Record<string, unknown>;
  inputs?: Array<{ name: string; link?: number | null; widget?: { name?: string } }>;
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
  if (!negative) return nodes.find((node) => String(widgetValue(node, 'text') ?? '').includes('{MOTION_PROMPT}')) ?? nodes[0];
  return nodes.find((node) => node !== promptNode(canvas, links, false)) ?? nodes[1];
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
    }
  }
  return { class_type: node.type, inputs };
}

/** Converts a ComfyUI canvas export into the API Prompt format used by /prompt. */
export function convertComfyCanvasToApi(canvas: ComfyCanvasWorkflow): ConvertedComfyWorkflow {
  if (!canvas || !Array.isArray(canvas.nodes)) throw new Error('不是有效的 ComfyUI 画布工作流：缺少 nodes');
  const links = Array.isArray(canvas.links) ? canvas.links : [];
  const workflowJson: Record<string, unknown> = {};
  for (const node of canvas.nodes) {
    if (!Number.isFinite(node.id) || !node.type || node.type === 'Note' || node.type === 'Reroute') continue;
    workflowJson[String(node.id)] = convertNode(node, links);
  }

  const positive = promptNode(canvas, links);
  const negative = promptNode(canvas, links, true);
  const guideNodes = findNodes(canvas, (node) => node.type === 'LTXVAddGuideMulti' || node.type === 'LTXVImgToVideoConditionOnly' || node.type === 'LTXAddVideoICLoRAGuide');
  const promptText = String(widgetValue(positive ?? { id: 0, type: '' }, 'text') ?? '');
  const imageResult = buildImageBindings(canvas, guideNodes, promptText, links);
  const binding = imageResult.bindings;
  const seed = findNodes(canvas, (node) => node.type === 'RandomNoise')[0];
  const duration = findNodes(canvas, (node) => node.type === 'INTConstant')[0];
  const output = findNodes(canvas, (node) => node.type === 'VHS_VideoCombine' || /VideoCombine|SaveVideo/i.test(node.type))[0];
  if (positive) binding.positivePrompt = { nodeId: String(positive.id), inputKey: 'text' };
  if (positive) binding.motionPrompt = { nodeId: String(positive.id), inputKey: 'text' };
  if (negative) binding.negativePrompt = { nodeId: String(negative.id), inputKey: 'text' };
  if (seed) binding.seed = { nodeId: String(seed.id), inputKey: 'noise_seed' };
  if (duration) binding.duration = { nodeId: String(duration.id), inputKey: 'value' };
  if (output) {
    const outputBinding: WorkflowOutputBinding = { nodeId: String(output.id), role: 'video_result', kind: 'video' };
    binding.outputs = [outputBinding];
  }

  const warnings: string[] = [...imageResult.metadata.notes];
  if (!binding.mainImage) warnings.push('未自动识别到主图输入，请导入后检查绑定。');
  if (!output) warnings.push('未自动识别到视频输出节点，请导入后检查输出绑定。');
  return { workflowJson, binding, warnings, bindingMetadata: imageResult.metadata };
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
