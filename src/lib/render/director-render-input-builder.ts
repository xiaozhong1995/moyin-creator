// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

import type { SplitScene } from '@/stores/director-store';
import { useScriptStore } from '@/stores/script-store';
import type { PromptLanguage } from '@/types/script';
import {
  CAMERA_ANGLE_PRESETS,
  CAMERA_MOVEMENT_PRESETS,
  CAMERA_RIG_PRESETS,
  COLOR_TEMPERATURE_PRESETS,
  DEPTH_OF_FIELD_PRESETS,
  FOCUS_TRANSITION_PRESETS,
  FOCAL_LENGTH_PRESETS,
  LIGHTING_DIRECTION_PRESETS,
  LIGHTING_STYLE_PRESETS,
  MOVEMENT_SPEED_PRESETS,
  PHOTOGRAPHY_TECHNIQUE_PRESETS,
  SHOT_SIZE_PRESETS,
  SPECIAL_TECHNIQUE_PRESETS,
} from '@/stores/director-presets';
import {
  allDirectorImageInputs,
  stableRenderFingerprint,
  type DirectorImageInput,
  type DirectorInputResolutionReport,
  type DirectorReferenceMedia,
  type DirectorRenderInputs,
  type InputResolutionNote,
  type IgnoredRenderInput,
} from './director-render-input';
import { effectiveReferenceMode, normalizeRenderReferences, RENDER_MEDIA_SLOT_LIMITS } from './minimax-h3-reference';
import type { RenderMediaKind, ReferenceDescription, RenderReferenceMode } from './director-render-input';
import { stripGlobalNarrativeContext } from '@/lib/generation/prompt-scope';

const DIRECTOR_PROMPT_CONTRACT_VERSION = 2;

export interface DirectorRenderInputBuildOptions {
  prompt?: string;
  workflowId?: string;
  instanceUrl?: string;
  aspectRatio?: string;
  videoResolution?: string;
  seed?: number;
}

function slotDescription(slot: { description?: ReferenceDescription; upstreamDescription?: string }): ReferenceDescription | undefined {
  if (slot.description?.text?.trim()) return slot.description;
  if (slot.upstreamDescription?.trim()) return {
    text: slot.upstreamDescription.trim(), source: 'upstream', status: 'ready', updatedAt: Date.now(),
  };
  return undefined;
}

function mediaFromSlot(slot: { uri?: string; kind: RenderMediaKind; slotIndex: number; name?: string; description?: ReferenceDescription; upstreamDescription?: string; descriptionSource?: ReferenceDescription['source']; mimeType?: string; size?: number }) {
  if (!slot.uri?.trim()) return undefined;
  return {
    uri: slot.uri.trim(), kind: slot.kind, slotIndex: slot.slotIndex, name: slot.name,
    source: slot.descriptionSource === 'upstream' ? 'upstream' as const : 'explicit' as const,
    description: slotDescription(slot), upstreamDescription: slot.upstreamDescription,
    descriptionSource: slot.descriptionSource ?? slot.description?.source,
    mimeType: slot.mimeType, size: slot.size,
  };
}

export function buildUpstreamPictureDescription(scene: SplitScene): ReferenceDescription {
  const imageDescription = scene.imagePromptZh?.trim() || scene.imagePrompt?.trim();
  const text = [imageDescription, scene.visualDescription, scene.actionSummary]
    .map((value) => value?.trim())
    .filter(Boolean)
    .join('. ')
    .slice(0, 1600);
  return {
    text: text || 'Generated storyboard image for the shot subject, environment, composition, and visual style.',
    source: 'upstream',
    status: 'ready',
    updatedAt: Date.now(),
  };
}

function compactMedia<T>(items: Array<T | undefined>): T[] {
  return items.filter((item): item is T => Boolean(item));
}

function validateMultimodalMedia(
  media: Array<{ kind: RenderMediaKind; slotIndex?: number; description?: ReferenceDescription; name?: string }>,
  report: DirectorInputResolutionReport,
): void {
  const pictures = media.filter((item) => item.kind === 'picture').length;
  const videos = media.filter((item) => item.kind === 'video').length;
  const audios = media.filter((item) => item.kind === 'audio').length;
  if (pictures + videos === 0) report.errors.push('多模态模式至少需要 1 张图片或 1 个参考视频');
  if (pictures + videos === 0 && audios > 0) report.errors.push('音频不能作为唯一多模态参考输入');
  if (pictures > RENDER_MEDIA_SLOT_LIMITS.picture) report.errors.push(`图片参考超过 ${RENDER_MEDIA_SLOT_LIMITS.picture} 个槽位`);
  if (videos > RENDER_MEDIA_SLOT_LIMITS.video) report.errors.push(`参考视频超过 ${RENDER_MEDIA_SLOT_LIMITS.video} 个槽位`);
  if (audios > RENDER_MEDIA_SLOT_LIMITS.audio) report.errors.push(`音频参考超过 ${RENDER_MEDIA_SLOT_LIMITS.audio} 个槽位`);
  for (const item of media) {
    const description = item.description;
    if (!description?.text?.trim()) report.errors.push(`${item.name ?? `${item.kind} 槽位 ${Number(item.slotIndex ?? 0) + 1}`} 缺少参考说明`);
    else if (description.text.trim().length < 12) report.errors.push(`${item.name ?? `${item.kind} 槽位 ${Number(item.slotIndex ?? 0) + 1}`} 的参考说明过短`);
    else if (description.status === 'missing' || description.status === 'needs_review') report.errors.push(`${item.name ?? `${item.kind} 槽位 ${Number(item.slotIndex ?? 0) + 1}`} 的参考说明尚未确认`);
  }
}

function hasH3Sections(prompt: string): boolean {
  return ['subject_definitions:', 'summary:', 'retention_analysis:', 'detailed_description:', 'overall_soundscape:', 'non_diegetic_music:']
    .every((section) => prompt.includes(section));
}

export interface DirectorRenderInputBuildResult {
  inputs: DirectorRenderInputs;
  report: DirectorInputResolutionReport;
  fingerprint: string;
  ignoredInputs: IgnoredRenderInput[];
}

export type DirectorPromptLanguage = 'zh' | 'en';

export function getDirectorPromptLanguage(language?: PromptLanguage): DirectorPromptLanguage {
  if (language) return language === 'en' ? 'en' : 'zh';
  try {
    return useScriptStore.getState().projects[useScriptStore.getState().activeProjectId ?? '']?.promptLanguage === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

function hasChinese(value: string): boolean {
  return /[\u3400-\u9fff]/.test(value);
}

function compatibleText(value: string | undefined, language: DirectorPromptLanguage): string | undefined {
  const text = value?.trim();
  if (!text || (language === 'en' && hasChinese(text)) || (language === 'zh' && /[A-Za-z]/.test(text))) return undefined;
  return text;
}

function presetLabel<T extends { id: string; label: string; labelEn: string }>(presets: readonly T[], value: string | undefined, language: DirectorPromptLanguage): string | undefined {
  if (!value) return undefined;
  const preset = presets.find((item) => item.id === value);
  return preset ? (language === 'en' ? preset.labelEn : preset.label) : compatibleText(value, language);
}

function selectPromptLanguage(scene: SplitScene, requested: DirectorPromptLanguage): DirectorPromptLanguage {
  const hasZh = Boolean(scene.imagePromptZh?.trim() || scene.videoPromptZh?.trim() || scene.endFramePromptZh?.trim());
  const hasEn = Boolean(scene.imagePrompt?.trim() || scene.videoPrompt?.trim() || scene.endFramePrompt?.trim());
  if (requested === 'zh' && !hasZh && hasEn) return 'en';
  if (requested === 'en' && !hasEn && hasZh) return 'zh';
  return requested;
}

function localizedPrompt(scene: SplitScene, language: DirectorPromptLanguage): { image: string | undefined; video: string | undefined; endFrame: string | undefined } {
  return language === 'en'
    ? { image: scene.imagePrompt?.trim(), video: stripGlobalNarrativeContext(scene.videoPrompt), endFrame: scene.endFramePrompt?.trim() }
    : { image: scene.imagePromptZh?.trim(), video: stripGlobalNarrativeContext(scene.videoPromptZh), endFrame: scene.endFramePromptZh?.trim() };
}

/**
 * Keep the render prompt aligned with the director's complete shot brief.
 * The video prompt describes motion, while the other fields carry the visual
 * and cinematography decisions that must also reach a workflow renderer.
 */
export function buildDirectorRenderPrompt(scene: SplitScene, language?: PromptLanguage): string {
  const selected = selectPromptLanguage(scene, getDirectorPromptLanguage(language));
  const prompts = localizedPrompt(scene, selected);
  const label = (zh: string, en: string) => selected === 'en' ? en : zh;
  const sections: Array<[string, string | undefined]> = [
    [label('画面设定', 'Visual setup'), prompts.image],
    [label('动作与视频', 'Motion'), prompts.video],
    [label('尾帧设定', 'End frame'), prompts.endFrame],
    [label('画面描述', 'Visual description'), compatibleText(scene.visualDescription, selected)],
    [label('动作摘要', 'Action summary'), compatibleText(scene.actionSummary, selected)],
    [label('镜头运动', 'Camera movement'), presetLabel(CAMERA_MOVEMENT_PRESETS, scene.cameraMovement, selected)],
    [label('景别', 'Shot size'), presetLabel(SHOT_SIZE_PRESETS, scene.shotSize ?? undefined, selected)],
    [label('机位', 'Camera position'), compatibleText(scene.cameraPosition, selected)],
    [label('人物调度', 'Character blocking'), compatibleText(scene.characterBlocking, selected)],
    [label('灯光', 'Lighting'), [presetLabel(LIGHTING_STYLE_PRESETS, scene.lightingStyle, selected), presetLabel(LIGHTING_DIRECTION_PRESETS, scene.lightingDirection, selected), presetLabel(COLOR_TEMPERATURE_PRESETS, scene.colorTemperature, selected), compatibleText(scene.lightingNotes, selected)].filter(Boolean).join(selected === 'en' ? ', ' : '，') || undefined],
    [label('景深与焦点', 'Depth and focus'), [presetLabel(DEPTH_OF_FIELD_PRESETS, scene.depthOfField, selected), compatibleText(scene.focusTarget, selected), presetLabel(FOCUS_TRANSITION_PRESETS, scene.focusTransition, selected)].filter(Boolean).join(selected === 'en' ? ', ' : '，') || undefined],
    [label('摄影器材', 'Camera rig'), [presetLabel(CAMERA_RIG_PRESETS, scene.cameraRig, selected), presetLabel(MOVEMENT_SPEED_PRESETS, scene.movementSpeed, selected)].filter(Boolean).join(selected === 'en' ? ', ' : '，') || undefined],
    [label('拍摄参数', 'Camera settings'), [presetLabel(CAMERA_ANGLE_PRESETS, scene.cameraAngle, selected), presetLabel(FOCAL_LENGTH_PRESETS, scene.focalLength, selected), presetLabel(PHOTOGRAPHY_TECHNIQUE_PRESETS, scene.photographyTechnique, selected), presetLabel(SPECIAL_TECHNIQUE_PRESETS, scene.specialTechnique, selected)].filter(Boolean).join(selected === 'en' ? ', ' : '，') || undefined],
    [label('环境声', 'Ambient sound'), compatibleText(scene.ambientSound, selected)],
    [label('音效', 'Sound effects'), compatibleText(scene.soundEffectText, selected) || (scene.soundEffects?.length ? scene.soundEffects.join(selected === 'en' ? ', ' : '，') : undefined)],
    [label('对白', 'Dialogue'), compatibleText(scene.dialogue, selected)],
  ];
  return sections
    .filter(([, value]) => Boolean(value?.trim()))
    .map(([sectionLabel, value]) => `${sectionLabel}${selected === 'en' ? ': ' : '：'}${value!.trim()}`)
    .join('\n');
}

function imageUri(...values: Array<string | null | undefined>): string | undefined {
  const candidates = values.map((value) => value?.trim()).filter((value): value is string => Boolean(value));
  const rank = (value: string) => {
    if (/^(local-image|file):\/\//i.test(value) || value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) return 0;
    if (/^data:/i.test(value)) return 2;
    return 1;
  };
  return [...candidates].sort((a, b) => rank(a) - rank(b))[0];
}

function note(
  report: DirectorInputResolutionReport,
  role: InputResolutionNote['role'],
  source: InputResolutionNote['source'],
  message: string,
  sourceId?: string,
  sourceVersion?: string,
): void {
  report.notes.push({ role, source, message, sourceId, sourceVersion });
}

function makeInput(
  role: DirectorImageInput['role'],
  uri: string | undefined,
  source: DirectorImageInput['source'],
  options: Omit<DirectorImageInput, 'role' | 'uri' | 'source'> = {},
): DirectorImageInput | undefined {
  if (!uri) return undefined;
  return { role, uri, source, ...options };
}

export function buildDirectorRenderInputs(
  scene: SplitScene,
  options: DirectorRenderInputBuildOptions = {},
): DirectorRenderInputBuildResult {
  const report: DirectorInputResolutionReport = { notes: [], warnings: [], errors: [] };
  const mode: RenderReferenceMode = effectiveReferenceMode(scene);
  const renderReferences = normalizeRenderReferences(scene);
  const continuityStartUri = imageUri(
    renderReferences.continuity.startFrame?.uri,
    scene.imageDataUrl,
    scene.imageHttpUrl,
  );
  const continuityEndUri = imageUri(renderReferences.continuity.endFrame?.uri);
  const continuityStart = makeInput('main', continuityStartUri, renderReferences.continuity.startFrame ? 'explicit' : 'fallback', {
    sourceId: String(scene.id),
    fallback: !renderReferences.continuity.startFrame,
  });
  const continuityEnd = makeInput('end_frame', continuityEndUri, 'explicit', { sourceId: String(scene.id) });
  const multimodalSlots = compactMedia([
    ...renderReferences.multimodal.pictures.map((slot, slotIndex) => slot ? mediaFromSlot({ ...slot, kind: 'picture', slotIndex }) : undefined),
    ...renderReferences.multimodal.videos.map((slot, slotIndex) => slot ? mediaFromSlot({ ...slot, kind: 'video', slotIndex }) : undefined),
    ...renderReferences.multimodal.audios.map((slot, slotIndex) => slot ? mediaFromSlot({ ...slot, kind: 'audio', slotIndex }) : undefined),
  ]);

  const legacyMedia = ((scene as SplitScene & { referenceMedia?: DirectorReferenceMedia[] }).referenceMedia ?? [])
    .filter((item) => item && typeof item.uri === 'string' && item.uri.trim())
    .map((item, index) => ({ ...item, uri: item.uri.trim(), slotIndex: item.slotIndex ?? index }));
  const multimodalMedia = (multimodalSlots.length ? multimodalSlots : (scene.renderReferences ? [] : legacyMedia)).filter((item): item is NonNullable<typeof item> => Boolean(item));
  if (mode === 'multimodal') validateMultimodalMedia(multimodalMedia, report);
  if (mode === 'continuity' && !continuityStart) report.errors.push('连续性模式需要首帧图片');
  if (mode === 'multimodal' && scene.renderPrompt?.adjustedPromptStatus === 'ready' && scene.renderPrompt.adjustedPrompt?.trim() && !hasH3Sections(scene.renderPrompt.adjustedPrompt)) {
    report.errors.push('AI 调整提示词缺少 MiniMax H3 六段式结构，请重新调整或编辑完整');
  }
  const originalPrompt = options.prompt?.trim() || buildDirectorRenderPrompt(scene, 'zh');
  const rawInputs: DirectorRenderInputs = {
    mode,
    main: mode === 'continuity' ? continuityStart : undefined,
    startFrame: mode === 'continuity' ? continuityStart : undefined,
    endFrame: mode === 'continuity' ? continuityEnd : undefined,
    sceneReferences: [],
    locationReferences: [],
    characterReferences: [],
    referenceMedia: mode === 'multimodal' ? multimodalMedia : [],
    multimodal: mode === 'multimodal' ? {
      pictures: multimodalMedia.filter((item) => item.kind === 'picture').map((item) => ({ ...item, slotIndex: item.slotIndex ?? 0 })),
      videos: multimodalMedia.filter((item) => item.kind === 'video').map((item) => ({ ...item, slotIndex: item.slotIndex ?? 0 })),
      audios: multimodalMedia.filter((item) => item.kind === 'audio').map((item) => ({ ...item, slotIndex: item.slotIndex ?? 0 })),
    } : undefined,
    originalPrompt,
    adjustedPrompt: scene.renderPrompt?.adjustedPrompt,
    adjustedPromptStatus: scene.renderPrompt?.adjustedPromptStatus,
  };
  const resolution = { inputs: rawInputs, ignoredInputs: [] as IgnoredRenderInput[] };
  const inputs = resolution.inputs;
  const ignoredInputs = resolution.ignoredInputs;
  if (ignoredInputs.length) report.ignoredInputs = ignoredInputs;
  const fingerprint = stableRenderFingerprint({
    promptContractVersion: DIRECTOR_PROMPT_CONTRACT_VERSION,
    sceneId: scene.id,
    mode,
    prompt: originalPrompt,
    duration: scene.duration,
    aspectRatio: options.aspectRatio ?? (scene.width && scene.height ? `${scene.width}:${scene.height}` : undefined),
    workflowId: options.workflowId,
    instanceUrl: options.instanceUrl,
    videoResolution: options.videoResolution,
    seed: options.seed,
    referenceMedia: inputs.referenceMedia ?? [],
    multimodal: inputs.multimodal,
    originalPrompt: inputs.originalPrompt,
    continuity: mode === 'continuity' ? { start: continuityStart?.uri, end: continuityEnd?.uri } : undefined,
  });
  return { inputs, report, fingerprint, ignoredInputs };
}
