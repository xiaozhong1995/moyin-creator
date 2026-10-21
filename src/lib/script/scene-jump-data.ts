// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. COMMERCIAL_LICENSE.md
/**
 * Scene jump data builder
 *
 * 从剧本场景（ScriptScene）构建场景面板的 PendingSceneData。
 * 三处复用：剧本侧「去场景库生成背景」单场景跳转、「生成本集场景背景」按集批量、
 * 场景画廊「重新生成联合图」。统一在此维护，避免逻辑漂移。
 */

import type { PromptLanguage, ScriptScene, Shot } from '@/types/script';
import type { PendingSceneData } from '@/stores/media-panel-store';
import { buildContactSheetDataFromViewpoints } from './scene-viewpoint-generator';

export interface BuildPendingSceneDataInput {
  scene: ScriptScene;
  shots: Shot[];
  styleId: string;
  styleTokens: string[];
  promptLanguage: PromptLanguage;
  sourceEpisodeIndex?: number;
  sourceEpisodeId?: string;
  /** 重新生成时指定复用的场景库父场景 ID（不新建） */
  targetParentSceneId?: string;
}

/**
 * 构建跳转/批量生成所需的 PendingSceneData。
 * - 有 viewpoints：走联合图完整路径（可能多张联合图）
 * - 无 viewpoints：仅基础字段（批量流程应跳过此类场景，调用方用 hasViewpoints 判断）
 * - viewpoints 存在但数据不完整：抛出错误（调用方提示重新执行 AI 分析）
 */
export function buildPendingSceneDataFromScriptScene(input: BuildPendingSceneDataInput): PendingSceneData {
  const { scene, shots, styleId, styleTokens, promptLanguage, sourceEpisodeIndex, sourceEpisodeId, targetParentSceneId } = input;

  const baseFields = {
    name: scene.name || scene.location,
    location: scene.location,
    time: scene.time,
    atmosphere: scene.atmosphere,
    styleId,
    tags: scene.tags,
    notes: scene.notes,
    sourceScriptSceneId: scene.id,
    targetParentSceneId,
    sourceEpisodeIndex,
    sourceEpisodeId,
    promptLanguage,
  };

  const hasViewpoints = !!(scene.viewpoints && scene.viewpoints.length > 0);
  if (!hasViewpoints) {
    const hasCalibrationData = !!(scene.architectureStyle || scene.keyProps?.length || scene.lightingDesign);
    return {
      ...baseFields,
      ...(hasCalibrationData && {
        visualPrompt: scene.visualPrompt,
        visualPromptEn: scene.visualPromptEn,
        architectureStyle: scene.architectureStyle,
        lightingDesign: scene.lightingDesign,
        colorPalette: scene.colorPalette,
        eraDetails: scene.eraDetails,
        keyProps: scene.keyProps,
        spatialLayout: scene.spatialLayout,
      }),
    };
  }

  const invalidViewpoints = scene.viewpoints!.filter(vp => !vp.name || !vp.id);
  if (invalidViewpoints.length > 0) {
    throw new Error(`场景「${scene.name || scene.location}」视角数据不完整，请重新执行"AI 分析场景视角"`);
  }

  const contactSheetData = buildContactSheetDataFromViewpoints(
    scene.viewpoints!,
    scene,
    shots,
    styleTokens,
    '16:9'
  );

  return {
    ...baseFields,
    visualPrompt: scene.visualPrompt,
    visualPromptEn: scene.visualPromptEn,
    architectureStyle: scene.architectureStyle,
    lightingDesign: scene.lightingDesign,
    colorPalette: scene.colorPalette,
    eraDetails: scene.eraDetails,
    keyProps: scene.keyProps,
    spatialLayout: scene.spatialLayout,
    viewpoints: contactSheetData.viewpoints,
    contactSheetPrompts: contactSheetData.contactSheetPrompts,
  };
}
