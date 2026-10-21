// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * HD Regeneration for split scene images
 *
 * Re-generates a low-resolution cell image (from contact sheet splitting) at 2K,
 * using the original image as a reference so composition/camera/colors are preserved.
 */

import { getSceneImageFeatureConfig, getSceneImageNotConfiguredMessage } from "@/lib/ai/feature-router";
import { generateSceneImage } from "@/lib/ai/image-generator";
import { readImageAsBase64 } from "@/lib/image-storage";
import { getStyleById } from "@/lib/constants/visual-styles";
import { TIME_PRESETS, ATMOSPHERE_PRESETS } from "@/stores/scene-store";

export interface HdRegenContext {
  sceneName?: string;
  location?: string;
  /** 场景整体描述 / 视觉提示词（参考图丢失时保证内容接近的关键） */
  sceneDescription?: string;
  viewpointName?: string;
  viewpointDescription?: string;
  /** 视角关键道具 */
  keyProps?: string[];
  /** 场景时间设定（TIME_PRESETS 的 id，如 'night'） */
  time?: string;
  /** 场景氛围（ATMOSPHERE_PRESETS 的 id，如 'tense'） */
  atmosphere?: string;
  /** 色彩基调（专业场景字段） */
  colorPalette?: string;
  /** 光影设计（专业场景字段） */
  lightingDesign?: string;
  styleId?: string;
  /** 不传时根据参考图宽高自动推断 */
  aspectRatio?: '16:9' | '9:16';
}

/** 根据图片实际宽高推断宽高比 */
function detectAspectRatio(dataUrl: string): Promise<'16:9' | '9:16'> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalHeight > img.naturalWidth ? '9:16' : '16:9');
    img.onerror = () => resolve('16:9');
    img.src = dataUrl;
  });
}

/**
 * Normalize any image source (dataUrl / http(s) URL / local-image://) into a
 * base64 data URL so it can be sent as a reference image and stored safely.
 */
export async function toBase64DataUrl(imageUrl: string): Promise<string> {
  const base64 = await readImageAsBase64(imageUrl);
  if (!base64) throw new Error('图片读取失败');
  return base64;
}

/**
 * Re-generate one image at 2K with itself as the reference (img2img).
 * Returns the new image as a base64 data URL.
 */
export async function regenerateImageHd(
  imageUrl: string,
  ctx: HdRegenContext
): Promise<string> {
  // 场景图的高清重生成同样要尊重「场景生成」绑定（回落「角色生成」）
  const featureConfig = getSceneImageFeatureConfig();
  if (!featureConfig) {
    throw new Error(getSceneImageNotConfiguredMessage());
  }
  if (!featureConfig.apiKey || !featureConfig.baseUrl || !featureConfig.models?.[0]) {
    throw new Error('图片生成 API 未配置');
  }

  const referenceImage = await toBase64DataUrl(imageUrl);
  const aspectRatio = ctx.aspectRatio ?? await detectAspectRatio(referenceImage);

  const stylePreset = ctx.styleId ? getStyleById(ctx.styleId) : undefined;
  const styleTokens = stylePreset?.prompt || '';

  // 时间与氛围：TIME_PRESETS / ATMOSPHERE_PRESETS 自带英文 prompt 片段。
  // 这是参考图被端点丢弃时保住画面情绪的最后防线，必须显式写入。
  // 注意：tense/horror 等词会触发 Azure 系图片审核拦截（moderation_blocked），
  // 需改用审核友好的同义表达（实测 2026-08，gpt-image-2 中转）。
  const ATMOSPHERE_PROMPT_OVERRIDES: Record<string, string> = {
    tense: 'gloomy, somber mood, oppressive silence',
    horror: 'dark, ominous mood',
  };
  const timePrompt = TIME_PRESETS.find(t => t.id === ctx.time)?.prompt;
  const atmospherePrompt =
    ATMOSPHERE_PROMPT_OVERRIDES[ctx.atmosphere ?? ''] ??
    ATMOSPHERE_PRESETS.find(a => a.id === ctx.atmosphere)?.prompt;
  const darkTimeIds = ['night', 'storm', 'overcast', 'dusk'];
  const isDarkMood = ctx.time ? darkTimeIds.includes(ctx.time) : false;

  // 提示词采用「编辑增强式 + 自包含」结构：
  // 1) 首要指令锚定参考图（img2img 生效时严格保持原画面）；
  // 2) 同时完整描述场景内容、时间氛围与风格——即使端点忽略参考图，
  //    退化成纯文生图时，模型也能依据文字尽量贴近原内容与风格。
  const sceneContext = [
    ctx.location || ctx.sceneName,
    ctx.sceneDescription,
  ].filter(Boolean).join('; ');

  const prompt = [
    'The attached image is the reference of the scene to re-render. Treat it as the SAME image, only enhanced.',
    // 场景图必须是空环境：下游视频生成把角色参考图与场景图一起送入模型，
    // 场景里出现凭空人物会导致角色一致性崩坏。negativePrompt 在 chat 通路不会被发送，
    // 因此该约束必须写进正向提示词。
    'This is a pure background environment plate: it must contain NO people, NO humans, NO characters, NO figures, NO silhouettes, NO animals — characters are composited in a separate step.',
    'STRICT: keep the identical composition, camera angle, framing and layout; keep every object in the same position; keep the same color palette, lighting direction, color temperature and art style as the reference image.',
    'Do NOT add, remove or move any objects (except removing any human figures if present). Do NOT invent new content. Do NOT change the style, the mood or the weather. Only increase detail, sharpness and texture quality.',
    sceneContext ? `Scene context: ${sceneContext}.` : '',
    timePrompt ? `Time of day and lighting (MUST match exactly): ${timePrompt}.` : '',
    atmospherePrompt ? `Emotional atmosphere (MUST match exactly): ${atmospherePrompt}.` : '',
    ctx.viewpointName ? `Camera view: ${ctx.viewpointName}.` : '',
    ctx.viewpointDescription ? `View details: ${ctx.viewpointDescription}.` : '',
    ctx.keyProps && ctx.keyProps.length > 0 ? `Visible props: ${ctx.keyProps.join(', ')}.` : '',
    ctx.colorPalette ? `Color palette: ${ctx.colorPalette}.` : '',
    ctx.lightingDesign ? `Lighting design: ${ctx.lightingDesign}.` : '',
    styleTokens ? `Art style (do not let it alter the mood or lighting): ${styleTokens}.` : '',
    'Highly detailed environment concept art, crisp textures, no text, no watermark.',
  ].filter(Boolean).join(' ');

  const negativePrompt = [
    'blurry, low quality, watermark, text, labels, captions, people, characters, distorted layout',
    'drastically changed lighting, changed time of day, changed color palette, changed mood, changed style',
    isDarkMood
      ? 'bright daylight, blue sky, sunny, cheerful lighting, warm golden light'
      : 'dark night, moonlight, gloomy overcast sky',
  ].join(', ');

  const result = await generateSceneImage({
    prompt,
    negativePrompt,
    aspectRatio,
    resolution: '2K',
    referenceImages: [referenceImage],
    styleId: ctx.styleId,
  });

  if (!result.imageUrl) {
    throw new Error('图片生成失败：未返回图片 URL');
  }

  return toBase64DataUrl(result.imageUrl);
}
