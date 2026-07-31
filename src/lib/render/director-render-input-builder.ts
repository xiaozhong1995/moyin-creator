// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

import { useCharacterLibraryStore, type Character } from '@/stores/character-library-store';
import { useSceneStore, type Scene } from '@/stores/scene-store';
import { useRenderJobStore } from '@/stores/render-job-store';
import { isActiveStatus } from './types';
import type { SplitScene } from '@/stores/director-store';
import {
  allDirectorImageInputs,
  stableRenderFingerprint,
  type DirectorImageInput,
  type DirectorInputResolutionReport,
  type DirectorRenderInputs,
  type InputResolutionNote,
} from './director-render-input';

export interface DirectorRenderInputBuildOptions {
  previousScenes?: SplitScene[];
  characters?: Character[];
  scenes?: Scene[];
  continuityMode?: 'independent' | 'shared_boundary';
  manualStartFrameUri?: string;
  prompt?: string;
  workflowId?: string;
  instanceUrl?: string;
  aspectRatio?: string;
  videoResolution?: string;
  seed?: number;
}

export interface DirectorRenderInputBuildResult {
  inputs: DirectorRenderInputs;
  report: DirectorInputResolutionReport;
  fingerprint: string;
}

export const DEFAULT_DIRECTOR_NEGATIVE_PROMPT =
  '画面闪烁，人物变形，额外肢体，错误手指，角色身份变化，服装变化，场景结构变化，构图漂移，错误透视，镜头抖动，模糊，低清晰度，过曝，欠曝，明显运动拖影，口型错位，字幕，水印，错误文字，新增角色，错误动作，非预期转场。';

export function buildDirectorNegativePrompt(scene: SplitScene): string {
  return scene.negativePrompt?.trim() || DEFAULT_DIRECTOR_NEGATIVE_PROMPT;
}

/**
 * Keep the render prompt aligned with the director's complete shot brief.
 * The video prompt describes motion, while the other fields carry the visual
 * and cinematography decisions that must also reach a workflow renderer.
 */
export function buildDirectorRenderPrompt(scene: SplitScene): string {
  const sections: Array<[string, string | undefined]> = [
    ['画面设定', scene.imagePrompt || scene.imagePromptZh],
    ['动作与视频', scene.videoPrompt || scene.videoPromptZh],
    ['画面描述', scene.visualDescription],
    ['动作摘要', scene.actionSummary],
    ['镜头运动', scene.cameraMovement],
    ['景别', scene.shotSize ?? undefined],
    ['机位', scene.cameraPosition],
    ['人物调度', scene.characterBlocking],
    ['灯光', [scene.lightingStyle, scene.lightingDirection, scene.lightingNotes].filter(Boolean).join('，') || undefined],
    ['景深与焦点', [scene.depthOfField, scene.focusTarget, scene.focusTransition].filter(Boolean).join('，') || undefined],
    ['摄影器材', [scene.cameraRig, scene.movementSpeed].filter(Boolean).join('，') || undefined],
    ['拍摄参数', [scene.cameraAngle, scene.focalLength, scene.photographyTechnique, scene.specialTechnique].filter(Boolean).join('，') || undefined],
    ['环境声', scene.ambientSound],
    ['音效', scene.soundEffectText || scene.soundEffects?.join('，')],
    ['对白', scene.dialogue],
    ['尾帧状态', scene.needsEndFrame ? (scene.endFramePrompt || scene.endFramePromptZh) : undefined],
    ['参考图说明', '主图=基础画面与整体构图；首帧=镜头开始状态；尾帧=镜头结束状态；场景参考图=环境外观与空间结构；位置参考图=机位、位置关系与环境布局；角色参考图=角色身份、外观与服装。角色参考图可能是带角色名称标注的参考图网格。'],
  ];
  return sections
    .filter(([, value]) => Boolean(value?.trim()))
    .map(([label, value]) => `${label}：${value!.trim()}`)
    .join('\n');
}

export function getDirectorRenderGovernanceErrors(
  scene: SplitScene,
  selectedWorkflowId?: string,
  previousScenes: SplitScene[] = [],
  currentFingerprint?: string,
  requireWorkflowSelection = false,
): string[] {
  const errors: string[] = [];
  const renderJobs = useRenderJobStore.getState();
  const activeJob = scene.activeRenderJobId ? renderJobs.getJob(scene.activeRenderJobId) : undefined;
  if (activeJob && isActiveStatus(activeJob.status)) {
    errors.push('当前分镜已有活动渲染任务，请等待任务结束或取消后再提交');
  }
  if (scene.isStale) errors.push('当前分镜输入已过期，请重新确认后再提交');
  if (scene.continuityStaleAfterActiveJob) errors.push('上游连续性已变化，当前任务完成后需要重新确认首帧');
  const continuity = scene.continuitySuggestion;
  if (continuity && continuity.confidence < 0.8 && !['manually_confirmed', 'manually_overridden'].includes(scene.continuityReviewStatus ?? '')) {
    errors.push('连续性建议置信度不足，请先人工确认或修改');
  }
  const characterSelection = scene.characterReferenceSelection;
  if (characterSelection && characterSelection.confidence < 0.8 && !['manually_confirmed', 'manually_overridden'].includes(characterSelection.reviewStatus)) {
    errors.push('角色参考选择置信度不足，请先人工确认或修改');
  }
  if (scene.workflowSelection?.status === 'stale') {
    errors.push('当前 workflow 选择已失效，请根据最新输入重新确认');
  }
  if (requireWorkflowSelection && selectedWorkflowId && !scene.workflowSelection) {
    errors.push('当前分镜尚未确认 workflow 选择');
  }
  if (requireWorkflowSelection && selectedWorkflowId && scene.workflowSelection && scene.workflowSelection.selectedWorkflowId !== selectedWorkflowId) {
    errors.push('当前分镜尚未确认所选 workflow');
  }
  if (currentFingerprint && scene.workflowSelection?.inputFingerprint && scene.workflowSelection.inputFingerprint !== currentFingerprint) {
    errors.push('输入或参数已变化，当前 workflow 选择已过期，请重新确认');
  }
  if (selectedWorkflowId && scene.workflowSelection?.manuallyOverridden && scene.workflowSelection.selectedWorkflowId !== selectedWorkflowId) {
    errors.push('当前手动选择的 workflow 与分镜审核结果不一致');
  }
  if (scene.continuityMode === 'shared_boundary') {
    const previous = [...previousScenes].filter((candidate) => candidate.id < scene.id).sort((a, b) => b.id - a.id)[0];
    const job = previous?.activeRenderJobId ? renderJobs.getJob(previous.activeRenderJobId) : undefined;
    const upstreamIsActive = Boolean(job && isActiveStatus(job.status));
    if (upstreamIsActive) errors.push('上一镜正在重新生成，连续镜头暂时不可提交');
  }
  return errors;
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

function characterUri(character: Character, variationId?: string): string | undefined {
  const variation = variationId ? character.variations?.find((item) => item.id === variationId) : undefined;
  return imageUri(
    variation?.referenceImage,
    character.thumbnailUrl,
    character.referenceImages?.[0],
    character.views?.[0]?.imageBase64,
    character.views?.[0]?.imageUrl,
  );
}

function selectedScene(scene: SplitScene, scenes: Scene[]): Scene | undefined {
  return scenes.find((item) => item.id === scene.sceneLibraryId);
}

function buildSceneReferences(
  scene: SplitScene,
  scenes: Scene[],
  report: DirectorInputResolutionReport,
): { sceneReferences: DirectorImageInput[]; locationReferences: DirectorImageInput[] } {
  const selected = selectedScene(scene, scenes);
  const sceneReferences: DirectorImageInput[] = [];
  const locationReferences: DirectorImageInput[] = [];
  if (!selected) {
    if (scene.sceneReferenceImage && !scene.viewpointId && !scene.subViewId) {
      const uri = imageUri(scene.sceneReferenceImage);
      if (uri) {
        sceneReferences.push({ role: 'scene', uri, source: 'explicit', sourceId: scene.sceneLibraryId });
        note(report, 'scene', 'explicit', '使用当前分镜关联的父场景参考图', scene.sceneLibraryId);
      }
    }
    return { sceneReferences, locationReferences };
  }

  if (selected.isViewpointVariant || selected.parentSceneId || scene.viewpointId || scene.subViewId) {
    const parent = selected.parentSceneId ? scenes.find((item) => item.id === selected.parentSceneId) : undefined;
    const parentUri = imageUri(parent?.referenceImage);
    const locationUri = imageUri(scene.sceneReferenceImage, selected.referenceImage, selected.referenceImageBase64);
    if (parentUri) {
      sceneReferences.push({ role: 'scene', uri: parentUri, source: 'explicit', sourceId: parent?.id });
      note(report, 'scene', 'explicit', '使用视角变体的父场景参考图', parent?.id);
    }
    if (locationUri) {
      locationReferences.push({ role: 'location', uri: locationUri, source: 'explicit', sourceId: selected.id });
      note(report, 'location', 'explicit', '使用已明确匹配的视角/位置参考图', selected.id);
    } else {
      note(report, 'location', 'missing', '位置参考缺失，不注入位置槽位', selected.id);
    }
    return { sceneReferences, locationReferences };
  }

  const uri = imageUri(scene.sceneReferenceImage, selected.referenceImage, selected.referenceImageBase64);
  if (uri) {
    sceneReferences.push({ role: 'scene', uri, source: 'explicit', sourceId: selected.id });
    note(report, 'scene', 'explicit', '使用父场景普通参考图', selected.id);
  }
  return { sceneReferences, locationReferences };
}

export function buildDirectorRenderInputs(
  scene: SplitScene,
  options: DirectorRenderInputBuildOptions = {},
): DirectorRenderInputBuildResult {
  const report: DirectorInputResolutionReport = { notes: [], warnings: [], errors: [] };
  const previousScenes = (options.previousScenes ?? []).filter((item) => item.id < scene.id).sort((a, b) => b.id - a.id);
  const characters = options.characters ?? useCharacterLibraryStore.getState().characters;
  const scenes = options.scenes ?? useSceneStore.getState().scenes;
  const continuityMode = options.continuityMode ?? scene.continuityMode ?? 'independent';

  const mainUri = imageUri(scene.imageDataUrl, scene.imageHttpUrl);
  const main = makeInput('main', mainUri, 'explicit', { required: true, sourceId: String(scene.id) });
  if (main) note(report, 'main', 'explicit', '使用当前分镜主图', String(scene.id));
  else {
    note(report, 'main', 'missing', '主图缺失');
    report.errors.push('主图缺失，无法提交渲染');
  }

  let startFrame: DirectorImageInput | undefined;
  if (continuityMode === 'shared_boundary') {
    const previous = previousScenes.find((item) => {
      const uri = imageUri(item.endFrameImageUrl, item.endFrameHttpUrl);
      const hasArchivedVideo = Boolean(item.videoMediaId);
      const hasCompletedFrame = item.endFrameStatus === 'completed';
      return Boolean(uri && !/^data:/i.test(uri)) && (hasArchivedVideo || hasCompletedFrame);
    });
    const previousUri = previous && imageUri(previous.endFrameImageUrl, previous.endFrameHttpUrl);
    const manualUri = imageUri(options.manualStartFrameUri, scene.startFrameOverrideUri);
    if (manualUri) {
      startFrame = makeInput('start_frame', manualUri, 'manual', { sourceId: String(scene.id), sourceVersion: scene.startFrameSourceVersion });
      note(report, 'start_frame', 'manual', '使用人工替代首帧并解除上游尾帧依赖', String(scene.id), scene.startFrameSourceVersion);
    } else if (previous && previousUri) {
      startFrame = makeInput('start_frame', previousUri, 'previous_shot', {
        sourceId: String(previous.id),
        sourceVersion: previous.videoMediaId ?? previous.endFrameHttpUrl ?? previous.endFrameImageUrl ?? undefined,
      });
      note(report, 'start_frame', 'previous_shot', '使用上一镜最近一次可用尾帧', String(previous.id), startFrame?.sourceVersion);
    } else {
      note(report, 'start_frame', 'missing', '连续镜头没有可用上游尾帧或人工首帧');
      report.errors.push('连续镜头缺少首帧，等待上游尾帧或提供人工替代首帧');
    }
  } else if (main) {
    startFrame = makeInput('start_frame', main.uri, 'fallback', { sourceId: String(scene.id), fallback: true });
    note(report, 'start_frame', 'fallback', '独立镜头首帧回退到当前主图', String(scene.id));
  }

  let endFrame: DirectorImageInput | undefined;
  if (scene.needsEndFrame) {
    const uri = imageUri(scene.endFrameImageUrl, scene.endFrameHttpUrl);
    endFrame = makeInput('end_frame', uri, 'explicit', { required: true, sourceId: String(scene.id) });
    if (endFrame) note(report, 'end_frame', 'explicit', '使用当前分镜尾帧', String(scene.id));
    else {
      note(report, 'end_frame', 'missing', '分镜要求尾帧但尾帧缺失', String(scene.id));
      report.errors.push('当前分镜要求尾帧，但尾帧图片缺失');
    }
  }

  const references = buildSceneReferences(scene, scenes, report);
  const excluded = new Set(scene.excludedCharacterReferenceIds ?? []);
  const characterReferences: DirectorImageInput[] = [];
  for (const characterId of (scene.characterReferenceSelection?.selectedCharacterIds ?? scene.characterIds ?? [])) {
    if (excluded.has(characterId)) continue;
    const character = characters.find((item) => item.id === characterId);
    const uri = character && characterUri(character, scene.characterVariationMap?.[characterId]);
    if (!uri) {
      report.warnings.push(`角色 ${characterId} 缺少可用参考图`);
      continue;
    }
    characterReferences.push({
      role: 'character_reference',
      uri,
      source: 'explicit',
      sourceId: characterId,
      label: character?.name,
    });
  }
  if (characterReferences.length > 4) {
    report.errors.push('角色参考超过 4 个，必须先完成 AI/人工角色筛选后再提交');
  }

  const inputs: DirectorRenderInputs = {
    main,
    startFrame,
    endFrame,
    sceneReferences: references.sceneReferences.slice(0, 1),
    locationReferences: references.locationReferences.slice(0, 1),
    characterReferences: characterReferences.slice(0, 4),
  };
  const fingerprint = stableRenderFingerprint({
    sceneId: scene.id,
    continuityMode,
    prompt: options.prompt ?? buildDirectorRenderPrompt(scene),
    negativePrompt: buildDirectorNegativePrompt(scene),
    duration: scene.duration,
    aspectRatio: options.aspectRatio ?? (scene.width && scene.height ? `${scene.width}:${scene.height}` : undefined),
    workflowId: options.workflowId,
    instanceUrl: options.instanceUrl,
    videoResolution: options.videoResolution,
    seed: options.seed,
    inputs: allDirectorImageInputs(inputs),
  });
  return { inputs, report, fingerprint };
}
