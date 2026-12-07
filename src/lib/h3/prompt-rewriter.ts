// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * H3 提示词二次生成（严格对齐 MiniMax 官方 h3-prompt-writing skill）
 *
 * - 首尾帧模式 → FL2VA：第一行精确对齐指令（首帧 0.00 秒 / 尾帧 = 总时长，两位小数）
 *   + 三个核心字段（integrated_multimodal_description / overall_soundscape / non_diegetic_music）
 * - 全能参考模式 → Ref2VA：六段式（subject_definitions / summary / retention_analysis /
 *   detailed_description / overall_soundscape / non_diegetic_music），四类标签
 *   <subject_N>/<Picture N>/<Video N>/<Audio N>，retention_analysis 使用固定关系标记。
 *
 * 输出经过 validateH3Prompt 硬校验 + assessH3PromptQuality 内容质量评估；
 * 音频段另有正向写作规则与否定式/留白/排程检查（见 audio-prompt.ts）——
 * 音频必须写成"听到什么"，不能写成"不要听到什么"，也不能排程或留白。
 * 格式不合格、存在 high 级质量风险（人群交错/缺少实体遮挡约束等），或命中
 * autoFix 标记的可自动修复 medium 风险（如搬运/卸货防消失）时，自动带
 * 违规说明与修复建议发起一次修复重写。
 * 参考图缺描述时可用识图模型（image_understanding）自动补描述。
 *
 * 跨镜连续性：支持传入 prevShot（上一镜尾帧状态，本镜必须接续）与 seriesAnchor
 * （全局风格/角色/说话人锚，跨镜不得漂移）；批量改写前可用 extractH3SeriesAnchor
 * 从全部分镜提取一次全局锚。
 */

import { callFeatureAPI, getFeatureConfig } from '@/lib/ai/feature-router';
import { extractJson } from '@/lib/utils/json-cleaner';
import { readImageAsBase64 } from '@/lib/image-storage';
import { retryOperation } from '@/lib/utils/retry';
import {
  H3_BASE_STRUCTURE_GUIDE,
  H3_REF_STRUCTURE_GUIDE,
  H3_OUTPUT_RULES,
} from './h3-skill-guide';
import {
  H3_AUDIO_DESIGN_RULES,
  assessH3Soundscape,
  extractH3Soundscape,
} from './audio-prompt';
import type { H3Mode, H3SeriesAnchor } from '@/stores/h3-store';

export interface RewriteH3PromptInput {
  mode: H3Mode;
  /** 原始分镜提示词（中文动作描述，通常来自 videoPrompt/videoPromptZh） */
  sourcePrompt: string;
  /** 首帧画面描述（仅首尾帧模式） */
  firstFrameDescription?: string | null;
  /** 尾帧画面描述（仅首尾帧模式） */
  lastFrameDescription?: string | null;
  /** 台词（保持原语言，进入声音设计） */
  dialogue?: string | null;
  /** 镜头运动意图 */
  cameraMovement?: string | null;
  /** 环境音意图 */
  ambientSound?: string | null;
  /** 氛围/导演意图（繁忙杂乱、宁静、紧张…）；改写时会落实为环境杂乱、平行活动、光线质感与声音层次 */
  atmosphere?: string | null;
  /**
   * 视觉重音/关键一击意图（打斗等关键节拍）：冲击帧、闪白、反相、闪黑等短促画面变化。
   * 改写时绑定到具体接触事件、限定约 0.1 秒、立即恢复并续写受击反应与收招。
   */
  visualAccent?: string | null;
  /**
   * 出片问题反馈（H3_FEEDBACK_ISSUES 中的 code 列表）：按反馈问题追加对应约束后重新改写。
   * 例如 ['OVERLAP', 'CLIPPING'] 表示上一版出片有重影与穿模。
   */
  feedback?: Array<string> | null;
  /** 请求时长（秒）——对齐指令与时间标记的基准 */
  duration: number;
  /** 全能参考：参考图列表，顺序与 ref_image_0..N 一致（<Picture 1..N>） */
  refImages?: Array<{ description?: string; role?: 'character' | 'scene' | 'frame' | 'prop' | 'prev-frame' }>;
  /** 全能参考：参考音频/视频描述，顺序与 ref_audio_0..N 一致（音频标 <Audio 1..N>，MP4 视频标 <Video 1..N>） */
  refAudioDescriptions?: Array<{ description?: string; kind?: 'audio' | 'video' }>;
  /**
   * 上一镜上下文（链式连续性）：本镜必须从上一镜尾帧状态接起。
   * 批量改写时由调用方把前一镜的结尾状态传进来；没有则为 undefined（不追加约束）。
   */
  prevShot?: {
    name?: string | null;
    /** 上一镜尾帧画面描述（= 上一镜的 endState / 尾帧提示词） */
    lastFrameDescription?: string | null;
    /** 上一镜尾帧作为参考图时的识图描述（Ref2VA 的 <Picture N> 内容） */
    lastFrameRefDescription?: string | null;
    /** 上一镜已定稿的 H3 提示词（取收尾段以确定它"停在哪"） */
    h3Prompt?: string | null;
    /** 上一镜原始描述（h3Prompt 缺失时的兜底） */
    sourcePrompt?: string | null;
  };
  /**
   * 全局系列锚：批量改写前提取一次，所有镜头共用。
   * 保证风格措辞、角色外观、说话人编号 (Sx) 与连续设定在整条镜头链上不漂移。
   */
  seriesAnchor?: {
    style?: string | null;
    characters?: string | null;
    speakerMap?: string | null;
    settings?: string | null;
  } | null;
}

const ROLE_LABELS: Record<string, string> = {
  character: '角色参考（身份锚点：脸/发型/服装以这张为准）',
  scene: '场景参考（提供环境/构图/光影；图中人物属于某角色参考定义的同一主体）',
  frame: '帧参考（按此图复现关键帧构图）',
  prop: '道具/其他参考',
  'prev-frame': '上一镜尾帧（承接锚点：本镜开场必须与该帧状态一致并继续推进，不得重演上一镜已完成动作）',
};

// ==================== 参考图识图描述 ====================

/**
 * 用识图模型（image_understanding 功能绑定）为参考图生成一段内容描述，
 * 供 subject_definitions 说明每张图的作用。失败时返回 null（回退到文件名）。
 */
export async function describeRefImage(dataUrl: string): Promise<string | null> {
  const config = getFeatureConfig('image_understanding');
  if (!config) return null;

  let imageData = dataUrl;
  if (dataUrl.startsWith('local-image://')) {
    const base64 = await readImageAsBase64(dataUrl);
    if (!base64) return null;
    imageData = base64;
  }
  if (imageData.startsWith('http://') || imageData.startsWith('https://')) {
    // 识图接口统一转 data URL，避免外链访问限制
    try {
      const resp = await fetch(imageData);
      const blob = await resp.blob();
      imageData = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    } catch {
      /* 保留原始 URL 尝试 */
    }
  }

  try {
    const endpoint = `${config.baseUrl.replace(/\/+$/, '').replace(/\/v\d+$/, '')}/v1/chat/completions`;
    const resp = await retryOperation(async () => {
      const currentKey = config.keyManager.getCurrentKey() || config.apiKey;
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${currentKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: 'Describe this reference image in 1-2 concise English sentences for a video prompt: the subject (person/animal/object/scene), appearance, clothing, environment, composition and visual style. No preamble.',
                },
                { type: 'image_url', image_url: { url: imageData } },
              ],
            },
          ],
          stream: false,
          temperature: 0.2,
          max_tokens: 200,
        }),
      });
      if (!r.ok) {
        const err = new Error(`vision api ${r.status}`) as Error & { status?: number };
        err.status = r.status;
        config.keyManager.handleError(r.status);
        throw err;
      }
      return r;
    }, { maxRetries: 2, baseDelay: 2000 });

    const data = await resp.json();
    const text = data?.choices?.[0]?.message?.content;
    const cleaned = typeof text === 'string' ? text.trim() : '';
    return cleaned || null;
  } catch (e) {
    console.warn('[H3] describeRefImage failed:', e);
    return null;
  }
}

// ==================== 提示词构建 ====================

function buildSystemPrompt(mode: H3Mode): string {
  const role = 'You are a senior video prompt engineer for the MiniMax H3 video model. Rewrite the user\'s shot description into a single H3-structured prompt that strictly follows the format rules below.';
  const structure = mode === 'frames' ? H3_BASE_STRUCTURE_GUIDE : H3_REF_STRUCTURE_GUIDE;
  return `${role}\n\n${structure}\n\n${H3_OUTPUT_RULES}`;
}

function buildUserPrompt(input: RewriteH3PromptInput): string {
  const parts: string[] = [];
  const d = input.duration;
  parts.push(`Requested video duration: exactly ${d} seconds (timestamps must stay within 0 - ${d}s; the FL2VA last-frame mark is the ${d.toFixed(2)}-second mark).`);

  parts.push(buildModeLine(input.mode));

  if (input.sourcePrompt?.trim()) {
    parts.push(`\n# Shot description (source storyboard prompt)\n${input.sourcePrompt.trim()}`);
  }

  if (input.mode === 'frames') {
    if (input.firstFrameDescription?.trim()) {
      parts.push(`\n# First frame content (= Picture 1, the 0.00-second mark)\n${input.firstFrameDescription.trim()}`);
    }
    if (input.lastFrameDescription?.trim()) {
      parts.push(`\n# Last frame content (= Picture 2, the ${d.toFixed(2)}-second mark)\n${input.lastFrameDescription.trim()}`);
    }
  } else {
    parts.push(...buildRefImagesBlock(input.refImages || []));
    parts.push(buildAntiArtifactReminder());
    parts.push(...buildRefAudiosBlock(input.refAudioDescriptions || []));
  }

  parts.push(...buildIntentBlocks(input));
  parts.push(...buildContinuityBlocks(input));

  // 音频规则放最后：模型对提示词末尾约束最敏感，而音频段是最容易"下指令写坏"的部分。
  parts.push(`\n${H3_AUDIO_DESIGN_RULES}`);

  parts.push('\nRespond with JSON only: {"h3_prompt": "<the rewritten H3 prompt>"}');
  return parts.join('\n');
}

// ==================== 用户提示词分块构建（导出以便内容级单测） ====================

/** Ref2VA 模式指令行 */
export function buildModeLine(mode: H3Mode): string {
  return mode === 'frames'
    ? 'Writing mode: FL2VA (first & last frame). The output MUST start with the exact FL2VA alignment instruction line (Picture 1 = first frame at the 0.00-second mark, Picture 2 = last frame at the duration mark), then the three core fields.'
    : 'Writing mode: Full-reference (Ref2VA). Output the six sections in order. Use <Picture N> for reference images (in the given order) and <Audio N> for reference audios (in the given order); define <subject_N> labels from these references. Every provided reference MUST appear in subject_definitions AND retention_analysis with the fixed markers.';
}

/** 参考图块：<Picture N> 列表 + 角色/场景/帧/上一镜尾帧用途指令 */
export function buildRefImagesBlock(refImages: NonNullable<RewriteH3PromptInput['refImages']>): string[] {
  if (refImages.length === 0) return [];
  const parts: string[] = [];
  const lines = refImages.map((ref, i) => {
    const roleLabel = ref.role && ROLE_LABELS[ref.role] ? `，${ROLE_LABELS[ref.role]}` : '';
    return `<Picture ${i + 1}> (sent as ref_image_${i}${roleLabel ? ` — ${roleLabel}` : ''}): ${ref.description || '(content unknown — ask the user or describe generically)'}`;
  });
  parts.push(`\n# Reference images — each picture's content, role and intended use\n${lines.join('\n')}`);
  parts.push('In subject_definitions, state for every picture what it shows and its role. Follow the role annotations:');
  parts.push('- Pictures marked as character references are the identity anchors — define each subject\'s face/hair/outfit FROM them.');
  parts.push('- Pictures marked as scene references provide environment, composition and lighting ONLY; if people appear inside them, they are THE SAME subjects as defined by the matching character references (see identity reconciliation rules) — never invent new subjects for them.');
  parts.push('- Pictures marked as frame references must be reproduced as keyframes at their specified shots.');
  const hasChar = refImages.some((r) => r.role === 'character');
  const hasScene = refImages.some((r) => r.role === 'scene');
  if (hasChar && hasScene) {
    parts.push('This shot mixes character references and scene references: apply the identity reconciliation rules — identity from character references, environment from scene references.');
  }
  const hasPrevFrame = refImages.some((r) => r.role === 'prev-frame');
  if (hasPrevFrame) {
    parts.push('- Pictures marked as previous-shot tail frames are continuity anchors: [Shot 1] must open in a state consistent with them (same characters/positions/outfit/lighting, same location layout), then continue forward; never replay the previous shot\'s completed action.');
  }
  return parts;
}

/** 防伪影规则提醒（Ref2VA 始终携带） */
export function buildAntiArtifactReminder(): string {
  return 'Apply the "Action, crowd and physics quality rules" section of the guide to every shot with people or moving objects: name people individually, serialize narrow paths (one person at a time), state spacing, solid objects, occlusion and anti-vanish rules, keep one primary action per shot, and convey atmosphere through clutter, slow background figures and sensory texture rather than extra crowd motion.';
}

/** 参考音频/视频块：<Audio N>/<Video N> 列表 + 用途指令 */
export function buildRefAudiosBlock(refAudioDescriptions: NonNullable<RewriteH3PromptInput['refAudioDescriptions']>): string[] {
  if (refAudioDescriptions.length === 0) return [];
  const parts: string[] = [];
  const lines = refAudioDescriptions.map((ref, i) => {
    const isVideo = ref.kind === 'video';
    const tag = isVideo ? `<Video ${i + 1}>` : `<Audio ${i + 1}>`;
    return `${tag} (sent as ref_audio_${i}): ${ref.description || '(content unknown)'}`;
  });
  parts.push(`\n# Reference audios / videos — each input's content and intended role\n${lines.join('\n')}`);
  parts.push('For every audio choose the retention marker: fully_copy / partially_copy / reference / weak_reference, and bind voice references to speakers as <subject_N> (Sx).');
  const hasVideo = refAudioDescriptions.some((r) => r.kind === 'video');
  if (hasVideo) {
    parts.push('Video references (the <Video N> inputs) are sent through the same ref_audio_N channel — use them for EDITING / CONTINUATION / temporal structure, not for audio:');
    parts.push('- If a <Video N> is the previous shot\'s generated output, this shot MUST continue from where that video ends: open on the same characters, positions, outfits, lighting and location state, then move forward; never replay the previous shot\'s completed action.');
    parts.push('- Summary task type: when any <Video N> is a previous shot, start summary with [video continuation]; otherwise [reference generation].');
    parts.push('- Do NOT copy the video\'s soundtrack into this shot unless the video is an explicit audio reference as well.');
  }
  return parts;
}

/** 导演意图块：运镜 / 环境音 / 氛围 / 出片反馈 / 台词 */
export function buildIntentBlocks(input: RewriteH3PromptInput): string[] {
  const parts: string[] = [];
  if (input.cameraMovement?.trim()) {
    parts.push(`\n# Camera movement intent (use ONLY the official camera vocabulary)\n${input.cameraMovement.trim()}`);
  }
  if (input.ambientSound?.trim()) {
    parts.push(`\n# Ambient sound intent\n${input.ambientSound.trim()}\nRender this as positive ambience only: turn it into a continuous natural ambience (source + texture + space + level) plus at most 2-3 sparse accents. Drop any negation, "no noise" clause, silence/gap/fade request or per-event schedule contained in the intent — never carry it into overall_soundscape.`);
  }
  if (input.atmosphere?.trim()) {
    parts.push(`\n# Atmosphere / directing intent\n${input.atmosphere.trim()}\nExpress this intent as concrete visible and audible detail in every shot (environmental clutter, parallel background activity, light/weather texture, one continuous ambience plus sparse sound accents) — never as abstract mood words ("cinematic", "atmospheric"). Keep it consistent across all shots in this prompt.`);
  }
  if (input.visualAccent?.trim()) {
    parts.push(`\n# Visual accent / impact frame intent\n${input.visualAccent.trim()}\nApply it with the visual-accent rules: bind the change to one concrete contact event, scope it to about 0.1 seconds, then immediately recover the original look and continue with the hit reaction and follow-through; keep the rest of the shot in the normal style.`);
  }
  const feedbackFixes = feedbackFixesFor(input.feedback);
  if (feedbackFixes.length > 0) {
    parts.push(`\n# Generation quality feedback — fix these issues in the rewrite\n${feedbackFixes.map((f) => `- [${f.code}] ${f.label} → ${f.fix}`).join('\n')}\nRewrite the whole prompt so these issues cannot occur; keep every other content, reference label and constraint intact.`);
  }
  if (input.dialogue?.trim()) {
    parts.push(`\n# Dialogue (keep original language, verbatim; bind to speakers with (Sx) IDs)\n${input.dialogue.trim()}`);
  }
  return parts;
}

/** 跨镜连续性块：全局系列锚 + 上一镜上下文 */
export function buildContinuityBlocks(input: RewriteH3PromptInput): string[] {
  const parts: string[] = [];
  if (input.seriesAnchor) {
    const anchorLines: string[] = ['# Series anchor (MUST stay identical across every shot in this series)'];
    if (input.seriesAnchor.style?.trim()) anchorLines.push(`- Visual style: ${input.seriesAnchor.style.trim()}`);
    if (input.seriesAnchor.characters?.trim()) anchorLines.push(`- Character appearances: ${input.seriesAnchor.characters.trim()}`);
    if (input.seriesAnchor.speakerMap?.trim()) anchorLines.push(`- Speaker IDs: ${input.seriesAnchor.speakerMap.trim()}`);
    if (input.seriesAnchor.settings?.trim()) anchorLines.push(`- Setting / continuity facts: ${input.seriesAnchor.settings.trim()}`);
    if (anchorLines.length > 1) {
      parts.push(`\n${anchorLines.join('\n')}`);
      parts.push('Keep the visual style wording, character appearances, subject labels and speaker IDs (Sx) EXACTLY as defined in this anchor; never re-describe them differently and never re-assign speaker IDs.');
    }
  }
  if (
    input.prevShot
    && (input.prevShot.lastFrameDescription?.trim() || input.prevShot.h3Prompt?.trim() || input.prevShot.sourcePrompt?.trim())
  ) {
    const prev = input.prevShot;
    const prevLines: string[] = ['# Previous shot (continuity — this shot must start where the previous shot ended)'];
    if (prev.name?.trim()) prevLines.push(`- Previous shot name: ${prev.name.trim()}`);
    if (prev.lastFrameDescription?.trim()) prevLines.push(`- Previous shot final state (its last-frame description): ${prev.lastFrameDescription.trim()}`);
    if (prev.lastFrameRefDescription?.trim()) prevLines.push(`- Previous shot tail frame (content of the prev-frame reference picture): ${prev.lastFrameRefDescription.trim()}`);
    if (prev.h3Prompt?.trim()) {
      // 收尾段比开头更能反映"上一镜停在哪"：取末尾 600 字符
      const tail = prev.h3Prompt.trim();
      prevLines.push(`- Previous shot finalized H3 prompt (tail — use its closing state, subject names and speaker IDs): ${tail.length > 600 ? `…${tail.slice(-600)}` : tail}`);
    } else if (prev.sourcePrompt?.trim()) {
      prevLines.push(`- Previous shot source description: ${prev.sourcePrompt.trim()}`);
    }
    parts.push(`\n${prevLines.join('\n')}`);
    parts.push('- The opening state of [Shot 1] must be consistent with the previous shot\'s final state: same characters (same position, outfit, lighting), same location layout; continue forward from that state.');
    parts.push('- Do NOT replay actions already completed in the previous shot; the previous shot ends where the new action begins.');
    parts.push('- Reuse the previous shot\'s speaker IDs (Sx) and subject names for any continuing characters; first speech of a continuing speaker keeps their established ID.');
  }
  return parts;
}

// ==================== 全局连续性锚提取 ====================

const ANCHOR_SYSTEM_PROMPT = `You are a film continuity supervisor. From the given storyboard shots, extract ONE series-wide consistency anchor that every shot's H3 video prompt must obey, so consecutive shots look like the same film and the same characters.
Rules:
- Output JSON only: {"style": string, "characters": string, "speakerMap": string, "settings": string}
- style: a compact English visual-style anchor (medium, look, color grade, lens feel), at most 40 words.
- characters: one line per named character with their consistent appearance (face/hair/outfit), so later shots never drift.
- speakerMap: one line per speaking character: "Name → (Sx)" with stable IDs; use "" if there is no dialogue.
- settings: locations, time of day, and lighting/weather facts that stay constant across shots.
- Use ONLY facts present in the shots; do not invent. Keep every field a single concise string (use "\\n" inside a field for multiple lines).`;

/**
 * 从全部分镜提取一次「跨镜连续性锚」：风格 / 角色外观表 / 说话人编号映射 / 连续设定。
 * 走全局 script_analysis 功能绑定（文本模型）。解析失败时返回空锚（调用方回退逐镜改写）。
 */
export async function extractH3SeriesAnchor(context: {
  shots: Array<{
    name?: string;
    sourcePrompt?: string;
    firstFrameDescription?: string | null;
    lastFrameDescription?: string | null;
    dialogue?: string | null;
  }>;
}): Promise<H3SeriesAnchor> {
  const lines: string[] = [];
  context.shots.forEach((shot, index) => {
    lines.push(`## Shot ${index + 1}${shot.name ? ` (${shot.name})` : ''}`);
    if (shot.sourcePrompt?.trim()) lines.push(`action: ${shot.sourcePrompt.trim()}`);
    if (shot.firstFrameDescription?.trim()) lines.push(`first frame: ${shot.firstFrameDescription.trim()}`);
    if (shot.lastFrameDescription?.trim()) lines.push(`last frame: ${shot.lastFrameDescription.trim()}`);
    if (shot.dialogue?.trim()) lines.push(`dialogue: ${shot.dialogue.trim()}`);
  });
  if (lines.length === 0) return {};

  const raw = await callFeatureAPI(
    'script_analysis',
    ANCHOR_SYSTEM_PROMPT,
    `# Storyboard shots\n${lines.join('\n')}\n\nExtract the series anchor as JSON.`,
    { temperature: 0.2, maxTokens: 1500, jsonMode: true, disableThinking: true }
  );

  try {
    const jsonText = extractJson(raw) || raw;
    const parsed = JSON.parse(jsonText);
    const pick = (key: string): string | null => {
      const v = parsed?.[key];
      return typeof v === 'string' && v.trim() ? v.trim() : null;
    };
    return {
      style: pick('style'),
      characters: pick('characters'),
      speakerMap: pick('speakerMap'),
      settings: pick('settings'),
    };
  } catch (e) {
    console.warn('[H3] extractH3SeriesAnchor parse failed:', e);
    return {};
  }
}

// ==================== 格式硬校验 ====================

/**
 * 校验改写结果是否符合 H3 硬性格式。返回违规列表（空 = 通过）。
 * refAudioDescriptions 携带 kind 以区分音频（<Audio N>）与视频（<Video N>）。
 */
export function validateH3Prompt(
  prompt: string,
  mode: H3Mode,
  duration: number,
  refImageCount = 0,
  refAudioDescriptions: Array<{ description?: string; kind?: 'audio' | 'video' }> = [],
): string[] {
  const violations: string[] = [];
  const text = (prompt || '').trim();
  if (!text) return ['改写结果为空'];
  const audioCount = refAudioDescriptions.filter((r) => r.kind !== 'video').length;
  const videoCount = refAudioDescriptions.filter((r) => r.kind === 'video').length;

  if (mode === 'frames') {
    const firstLine = text.split(/\n/).map((l) => l.trim()).find((l) => l.length > 0) || '';
    if (!/align/i.test(firstLine) || !/picture\s*1/i.test(firstLine) || !/0\.00/i.test(firstLine)) {
      violations.push('首行缺少 FL2VA 对齐指令（必须以 "How the reference pictures align with the target video — Picture 1 ... 0.00-second mark" 开头）');
    }
    if (duration > 0 && !new RegExp(`${Number(duration).toFixed(2)}-second mark`).test(firstLine)) {
      violations.push(`对齐指令缺少尾帧时间标记（应包含 "${Number(duration).toFixed(2)}-second mark"）`);
    }
    for (const field of ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music']) {
      if (!text.includes(field)) violations.push(`缺少核心字段 ${field}`);
    }
  } else {
    const sections = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'];
    let lastIndex = -1;
    for (const section of sections) {
      const idx = text.indexOf(section);
      if (idx === -1) {
        violations.push(`缺少段落 ${section}`);
      } else if (idx < lastIndex) {
        violations.push(`段落顺序错误：${section} 出现在前一段落之前`);
      } else {
        lastIndex = idx;
      }
    }
    for (let i = 1; i <= refImageCount; i++) {
      if (!text.includes(`<Picture ${i}>`)) violations.push(`参考图 ${i} 的标签 <Picture ${i}> 未在提示词中出现`);
    }
    for (let i = 1; i <= audioCount; i++) {
      if (!text.includes(`<Audio ${i}>`)) violations.push(`参考音频 ${i} 的标签 <Audio ${i}> 未在提示词中出现`);
    }
    for (let i = 1; i <= videoCount; i++) {
      if (!text.includes(`<Video ${i}>`)) violations.push(`参考视频 ${i} 的标签 <Video ${i}> 未在提示词中出现`);
    }
    const extraPicture = text.match(/<Picture (\d+)>/g)?.some((m) => parseInt(m.match(/\d+/)![0], 10) > refImageCount);
    if (extraPicture) violations.push('存在未提供的参考图标签（<Picture N> 超出参考图数量）');
    const extraAudio = text.match(/<Audio (\d+)>/g)?.some((m) => parseInt(m.match(/\d+/)![0], 10) > audioCount);
    if (extraAudio) violations.push('存在未提供的参考音频标签（<Audio N> 超出参考音频数量）');
    const extraVideo = text.match(/<Video (\d+)>/g)?.some((m) => parseInt(m.match(/\d+/)![0], 10) > videoCount);
    if (extraVideo) violations.push('存在未提供的参考视频标签（<Video N> 超出参考视频数量）');
    if (refImageCount > 0 && !text.includes('<subject_')) {
      violations.push('未定义 <subject_N> 主体标签（需在 subject_definitions 中说明每个参考图的作用）');
    }
    if (refImageCount > 0 || audioCount > 0 || videoCount > 0) {
      const summaryMatch = text.match(/summary:?\s*\n?\s*\[([^\]]+)\]/);
      if (!summaryMatch) {
        violations.push('summary 未以任务类型前缀开头（如 [reference generation] / [keyframe completion + audio reference]）');
      }
    }
  }
  return violations;
}

// ==================== 内容质量评估 ====================

export interface H3QualityIssue {
  severity: 'high' | 'medium' | 'low';
  code: string;
  message: string;
  /** 建议注入到提示词中的约束文本（供修复重写使用） */
  fix: string;
  /**
   * 可自动修复：fix 是可直接追加进提示词的单一、明确的约束（如防消失续写），
   * 命中时改写会自动带修复建议发起一次修复重写，而不是只弹一条永不消失的警告。
   * 与用户手动勾选的出片反馈（H3_FEEDBACK_ISSUES）同源，自动应用不改变语义。
   */
  autoFix?: boolean;
}

/** 出片问题反馈类型：用户在生成结果上勾选的问题 → 重新改写时追加的约束 */
export interface H3FeedbackIssue {
  code: string;
  label: string;
  fix: string;
}

export const H3_FEEDBACK_ISSUES: H3FeedbackIssue[] = [
  {
    code: 'OVERLAP',
    label: '人影重叠 / 身体融合',
    fix: '限制人数并强制分离：只保留少量明确命名的个体（如 Porter A/B/C），单列行进、间距至少一个身位，身体永不接触/重叠/融合；禁止两股人流在狭窄通道交错、擦身或穿插，改为同一路线顺序通行、一次一人。',
  },
  {
    code: 'CLIPPING',
    label: '穿模（人物/物体穿过实体）',
    fix: '强制实体与遮挡：船体/跳板/货堆/墙体都是实心物体；跳板等窄通道是唯一可行走连接且同一时刻只允许一人通行；脚始终踩在表面、绝不陷入或穿过任何实体；近处物体遮挡远处物体；任何人或物体不得穿过船体、跳板、货堆。',
  },
  {
    code: 'VANISH',
    label: '人物/道具动作后消失',
    fix: '防消失：任何人完成动作（如卸货）后立即转身并继续可见动作（走回、整理等），全程保持可见、绝不消失；镜头切点避开动作完成的静止瞬间；不要让角色在增长中的物体（如货堆）旁静止收尾。',
  },
  {
    code: 'NO_ATMOSPHERE',
    label: '缺乏氛围（流水账感）',
    fix: '强化氛围：增加环境杂乱（散落的绳索/木箱/泥泞/漂浮杂物）、背景中缓慢或静止的人物做小事（休息/盘绳/记数）、光线与气候质感（热浪/光柱中的尘埃/汗光/雾/雨）；声音按"一条连续自然底噪 + 1-2 个稀疏点缀"写（水拍船帮、一声远处汽笛），不要堆叠多层音效。',
  },
  {
    code: 'DENSITY',
    label: '画面太空旷 / 缺少繁忙感',
    fix: '在保持防伪影的前提下增加画面密度：前景/中景/背景三层都安排内容，运动集中在少数前景人物，背景用静止或极慢的群像与道具堆叠填充，避免空荡的单人构图。',
  },
  {
    code: 'CROWD_DRIFT',
    label: '人群杂乱 / 凭空增殖',
    fix: '固定人数与身份：全片只出现明确数量的命名个体，背景人物全部静止或极慢且数量固定，禁止新人物凭空出现，禁止"一队人/更多人/远处剪影"这类开放式人群描述。',
  },
  {
    code: 'AUDIO_NOISE',
    label: '音频有杂音 / 恒定嗡鸣',
    fix: '按"描述听到的声音"重写 overall_soundscape：一句话写连续自然的环境底噪（来源 + 质感 + 空间 + 强度，如 soft, continuous wash of river water / natural open-air room tone, low intensity），再加 1-2 个不带时间的稀疏点缀（a single soft knock / one distant horn）。删除所有"不要听到…"式否定句、删除近静音 / 间隙 / 淡出 / 渐弱 / then gone，删除时间码与逐声起止 / 交替 / 循环等排程；用正向词写远近、音量与立体声场（close and soft / far and faint / wide stereo / clean and warm）。',
  },
  {
    code: 'IMPACT_WEAK',
    label: '打击没有分量 / 视觉重音没立住',
    fix: '先把动作本身写扎实：明确接触事件（"拳头接触腹部的瞬间"而非"高潮时/打斗时"），受击反应（身体收拢/退步失衡/武器弹开）与收招（回防/站稳）连贯；动作立住之前不要叠加特效。',
  },
  {
    code: 'STYLE_LEAK',
    label: '整段变成黑白/漫画风（风格蔓延）',
    fix: '把"正常画面 → 短暂变化（冲击帧/闪白/反相/闪黑，约 0.1 秒）→ 立即恢复原色与原曝光"写成一个闭环，并写明恢复后要继续看到的动作（受击与收招）；必要时先精简动作、单独测一次接触。',
  },
  {
    code: 'POSITION_JUMP',
    label: '闪帧后人物位置/朝向突变',
    fix: '固定一个清楚的机位、简化动作，先让接触前后的姿态与运动方向接顺；写明"恢复后人物位置、朝向与运动方向连续"，再往上加画面效果。',
  },
  {
    code: 'EMPHASIS_SCATTERED',
    label: '每一下都抢眼 / 重点不突出',
    fix: '只保留一个视觉重音：普通交手保持正常画面，把明显变化集中到最关键的那一下；其余位置最多用更轻的处理，先试一种主要效果。',
  },
];

/** 按反馈 code 取修复约束文本（供 buildUserPrompt 注入与 UI 展示） */
export function feedbackFixesFor(codes: Array<string> | null | undefined): H3FeedbackIssue[] {
  if (!codes || codes.length === 0) return [];
  const set = new Set(codes);
  return H3_FEEDBACK_ISSUES.filter((f) => set.has(f.code));
}

/** 人物在场 */
const PEOPLE_PRESENT = /\b(porters?|workers?|labourers?|laborers?|people|person|crowd|man|woman|child)\b/i;
/** 搬运/装载/上板等需要物理边界的交互动词 */
const PHYSICAL_ACTION = /\b(carry|carries|carrying|load|unload|dump|step(s|ped)? onto|board|enter|pass(es|ing)?|climb|push|pull|lift|place|drop|land(s|ed)? on|slide)\b/i;
/** 实体/遮挡/间距/防消失约束语言 */
const PHYSICS_LANGUAGE = /\b(solid|occlude|occlusion|passes through|never (sink|sinks)|comes to rest|one body-width|body-width|single file|never (disappears?|vanishes?)|one (porter|person|worker) at a time|steps? off onto|turns immediately)\b/i;
const SPACING_LANGUAGE = /\b(one body-width|body-width|single file|gap of|apart|spacing|separat(e|ed|ion))\b/i;
const VANISH_LANGUAGE = /\b(never (disappears?|vanishes?)|turns immediately|follow-through|remaining (fully )?visible|walks? back|continuous(ly)? visible)\b/i;

/** 高伪影风险的群体/交错措辞（逐句匹配，否定句跳过，避免把"no one passes through"误判为违规） */
const CROWD_RISK_PATTERNS: Array<[RegExp, string]> = [
  [/\btwo (lines|flows|groups|teams|streams)\b/i, 'two crossing lines/flows'],
  [/\b(brush(ing)?|jostle|shove|elbow) past\b/i, 'brush past'],
  [/\binterweav(e|ing)\b/i, 'interweaving flows'],
  [/\b(opposing|opposite|oncoming) (lines|flows|traffic|groups)\b/i, 'opposing flows'],
  [/\bcrowd(s|ed)?\b/i, 'generic crowd wording'],
  [/\ba (long |endless |dense )?line of\b/i, 'open-ended "a line of..."'],
  [/\banother line\b/i, '"another line"'],
  [/\bmore silhouettes\b/i, '"more silhouettes"'],
  [/\bpass(es)? (through|inside) the (ship|boat|hull|wall|plank|board|barge)\b/i, 'passing through a solid object'],
];

/**
 * 内容质量评估（不查格式，只查会导致生成伪影的内容风险）。
 * high 以及带 autoFix 标记的 medium 风险（如搬运/卸货防消失）会触发修复重写；
 * 其余 medium/low 仅作警告，供 UI/日志展示。
 */
export function assessH3PromptQuality(prompt: string): H3QualityIssue[] {
  const issues: H3QualityIssue[] = [];
  const text = (prompt || '').trim();
  if (!text) return issues;

  const sentences = text.split(/(?<=[.!?])\s+|\n/).filter((s) => s.trim());
  let crowdFound = false;
  for (const sentence of sentences) {
    const negated = /\b(no|never|not|nobody|nothing|no one|without)\b/i.test(sentence);
    for (const [re, label] of CROWD_RISK_PATTERNS) {
      if (!negated && re.test(sentence)) {
        issues.push({
          severity: 'high',
          code: 'CROWD_CROSSING',
          message: `包含高伪影风险措辞（${label}）：多人群在窄通道交错极易导致身体重叠/穿模。`,
          fix: '改为明确数量的命名个体（如 Porter A/B/C）沿单一方向单列行进；狭窄通道（跳板/门/走廊）同一时刻只允许一人通行，下一位在前一位完全离开后才踏上；写明身体间距（至少一个身位）且身体永不接触/重叠/融合。',
        });
        crowdFound = true;
        break;
      }
    }
    if (crowdFound) break;
  }

  const hasPeople = PEOPLE_PRESENT.test(text);
  const hasPhysicalAction = PHYSICAL_ACTION.test(text);
  if (hasPeople && hasPhysicalAction && !PHYSICS_LANGUAGE.test(text)) {
    issues.push({
      severity: 'high',
      code: 'NO_PHYSICS_RULES',
      message: '有人物参与搬运/上板等物理交互，但缺少实体、遮挡、间距与防消失约束，容易穿模或丢人。',
      fix: '显式声明：所有实体物体（船体/跳板/货堆/墙）是实心的；跳板/通道是唯一可行走连接；脚始终踩在表面、绝不陷入或穿过；近处物体遮挡远处物体；任何人卸货后立即转身返程并全程可见、绝不消失；身体间距至少一个身位。',
    });
  } else if (hasPeople && !SPACING_LANGUAGE.test(text)) {
    issues.push({
      severity: 'medium',
      code: 'NO_SPACING',
      message: '画面含人物但未规定身体间距，人群接近时容易重叠。',
      fix: '补充"单列行进、间距至少一个身位、身体永不接触/重叠/融合"。',
    });
  }

  if (
    hasPeople
    && /\b(dump|unload|unloading|carry|carries|drop|lands? on|place|slide)\b/i.test(text)
    && !VANISH_LANGUAGE.test(text)
  ) {
    issues.push({
      severity: 'medium',
      code: 'NO_ANTI_VANISH',
      message: '有搬运/卸货动作但缺少"动作完成后的可见延续"约束，人物可能在动作闭环后消失。',
      fix: '补充"动作完成后立即转身/继续可见动作，全程可见、绝不消失；镜头切点避开动作完成的静止瞬间"。',
      // 可自动修复：fix 是一条可直接追加的续写约束，命中时改写会自动带修复建议重写一遍，
      // 否则用户每次点「改写」都只会看到同一条警告（结果被缓存、永不改善），误以为功能报错。
      autoFix: true,
    });
  }

  // 音频：否定式缺陷词 / 留白淡出 / 逐声排程 → 持续机械噪音。
  // 注意方向：连续自然的环境底噪是解药（占住噪声底），不再判为违规。
  const soundscape = extractH3Soundscape(text);
  if (soundscape) {
    issues.push(...assessH3Soundscape(soundscape));
  }

  // 视觉重音：冲击帧/闪帧类短促变化缺少"接触触发事件"或"短暂变化后立即恢复"的闭环 → 风格蔓延/位置跳变
  // 注意：\b 只对英文单词生效，中文关键词需裸匹配
  const IMPACT_PATTERN = /\b(impact frame|impact frames|black-and-white (comic )?silhouette|comic silhouette|flash|inversion|negative look|black frame|speed lines?|radial lines?)\b|冲击帧|闪白|反相|负片|黑场|黑白|剪影|慢动作/i;
  const TRIGGER_PATTERN = /\b(contact|touches|touch|hit|strike|land(s|ed)? on|instant)\b|命中|接触|碰撞|相撞|交会|瞬间/i;
  const RECOVERY_PATTERN = /\b(back to|return(s)? to|then (instantly|immediately|quickly)|recover(s|ed)?)\b|恢复|随后/i;
  if (IMPACT_PATTERN.test(text) && (!TRIGGER_PATTERN.test(text) || !RECOVERY_PATTERN.test(text))) {
    issues.push({
      severity: 'medium',
      code: 'IMPACT_NO_RECOVERY',
      message: '包含冲击帧/闪帧类短促画面变化，但缺少明确的接触触发事件或"短暂变化后立即恢复"的闭环，容易整段变成该风格或出现位置跳变。',
      fix: '把变化绑定到具体接触事件（"拳头接触腹部的瞬间"而非"高潮时"）；写成"正常画面 → 短暂变化（约 0.1 秒）→ 立即恢复原色"闭环；恢复后写明受击反应与收招，保持人物位置/朝向/运动方向连续。',
    });
  }

  // ① 环境道具存在性：固定道具未声明"开场即存在" → 模型会让它凭空出现
  // 逐句判定并跳过否定句（"never pops in" 是正确表述，不算违规）
  // 注意：\b 只对英文生效，中文关键词一律裸匹配
  const SET_PROP = /\b(flagpole|flag pole|banner|signboard|sign board|gate|archway|stall|cart|lantern)\b|旗杆|牌楼|招牌|灯笼|摊位|旗子/i;
  const PRESENCE_LANG = /\b(present (from|in) the (first|opening|initial) frame|already (stands|hangs|sits)|from the first frame|in the opening frame|present from frame one)\b|开场(帧)?(即|就)存在|自.*存在|固定(不动|在位)/i;
  const SPAWN_WORDS = /\b(pops? in|materiali[sz]e(s|d)?|appears? (suddenly|out of nowhere|from nowhere))\b|凭空出现|忽然出现|突然出现|凭空冒出|凭空长出/i;
  const hasPresence = PRESENCE_LANG.test(text);
  let propIssue = false;
  for (const sentence of text.split(/(?<=[.!?])\s+|\n/)) {
    if (/\b(no|never|not|without)\b/i.test(sentence)) continue;
    if (SPAWN_WORDS.test(sentence) || (SET_PROP.test(sentence) && !hasPresence)) {
      propIssue = true;
      break;
    }
  }
  if (propIssue) {
    issues.push({
      severity: 'medium',
      code: 'PROP_SET_PRESENCE',
      message: '场景中的固定道具（旗杆/招牌/牌楼等）未声明"自开场帧即存在"，或把出现写成了事件，模型会让道具凭空出现。',
      fix: '补充："the flagpole is present from the first frame and fixed; the camera movement only reveals it — it never pops in or vanishes"，不要写"the flagpole appears as the camera moves"。',
    });
  }

  // ② 人群嘈杂 = 噪音：持续人声浪会被渲染成白噪声而非人声
  const NOISE_WORDS = /\b(murmur(ing)?|hubbub|clamor|din|babble|noisy crowd)\b|人声鼎沸|嘈杂声浪|鼎沸|议论纷纷|嘈杂/i;
  const DISTINCT_SPEECH = /\b(distinct|individual voices?|one (voice|person) at a time|intelligible|short (clear )?(phrase|call|utterance|line)|people (say|call|ask|reply))\b|清晰|一条|一句|人声(说|喊|问|答)/i;
  if (NOISE_WORDS.test(text) && !DISTINCT_SPEECH.test(text)) {
    issues.push({
      severity: 'medium',
      code: 'CROWD_NOISE',
      message: '把人群说话写成"嘈杂声浪/人声鼎沸"这类持续人声层，模型会渲染成白噪声而不是人声。',
      fix: '改成一条接一条的清晰短句人声（一声吆喝、一个问题、一句回答），句间留自然停顿；正向写明 "each voice is a short intelligible phrase, one at a time"，不要写 "no murmur / no white noise" 这类否定词。',
    });
  }

  // ③ 人群后的命名角色：未声明"清晰可见/与人群分离" → 被遮挡丢失
  const BEHIND_CROWD = /\bbehind the (crowd|group|people)\b|人群(后|之后|后侧|后面)|位于人群|立于人群/i;
  const PERSON_HINT = /\b(he|she|him|her|the (young )?(man|woman))\b|傅觉民|人物|青年/i;
  const OCCLUSION_SAFE = /\b(visible (above|through|in)|above the (crowd|shoulders)|separated? (from|out of) the crowd|never (occlud|hidden|merged|disappear)|clearly (visible|reads))\b|清晰可见|清晰可辨|可见于人群|高于人群|露出|看得见/i;
  if (BEHIND_CROWD.test(text) && PERSON_HINT.test(text) && !OCCLUSION_SAFE.test(text)) {
    issues.push({
      severity: 'medium',
      code: 'NAMED_OCCLUDED',
      message: '命名角色"立于人群后/中"但未声明与人群分离、清晰可见，模型容易把他并进人群或直接丢弃。',
      fix: '补充："他清晰可见于人群之上/空隙之间，与人群分离，绝不消失、绝不与人群融合"；并控制可见人群规模（约 5 人以内），保证个体可辨识。',
    });
  }

  return issues;
}

// ==================== 解析与修复 ====================

function parseRewriteResult(raw: string): string {
  const text = (raw || '').trim();
  if (!text) throw new Error('提示词改写返回为空');

  try {
    const jsonText = extractJson(text) || text;
    const parsed = JSON.parse(jsonText);
    const prompt = parsed?.h3_prompt ?? parsed?.prompt ?? parsed?.data?.h3_prompt;
    if (typeof prompt === 'string' && prompt.trim()) {
      return prompt.trim();
    }
  } catch {
    // fallthrough to raw cleanup
  }

  const cleaned = text
    .replace(/^```(?:json|text)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
  if (!cleaned) throw new Error('提示词改写结果解析失败');
  return cleaned;
}

async function callRewrite(input: RewriteH3PromptInput): Promise<string> {
  const raw = await callFeatureAPI('script_analysis', buildSystemPrompt(input.mode), buildUserPrompt(input), {
    temperature: 0.4,
    maxTokens: 8192,
    jsonMode: true,
    disableThinking: true,
  });
  return parseRewriteResult(raw);
}

// ==================== 改写结果缓存 ====================
// 输入签名与已有结果都未变化时直接返回缓存，避免同一镜头重复点击改写重复计费。
// previousPrompt 参与签名：用户手动改过 h3Prompt 后再改写会视为新输入，不走缓存。

const rewriteCache = new Map<string, { prompt: string; at: number }>();
const REWRITE_CACHE_MAX = 100;
/** 规则版本：写作规范调整后 +1，避免旧规范产出的缓存结果继续被复用 */
const REWRITE_RULES_VERSION = 2;

function cacheKeyFor(input: RewriteH3PromptInput): string {
  const base = {
    rulesVersion: REWRITE_RULES_VERSION,
    mode: input.mode,
    sourcePrompt: input.sourcePrompt?.trim() || '',
    firstFrameDescription: input.firstFrameDescription?.trim() || '',
    lastFrameDescription: input.lastFrameDescription?.trim() || '',
    dialogue: input.dialogue?.trim() || '',
    cameraMovement: input.cameraMovement?.trim() || '',
    ambientSound: input.ambientSound?.trim() || '',
    atmosphere: input.atmosphere?.trim() || '',
    duration: input.duration,
    refImages: (input.refImages || []).map((r) => `${r.role || ''}:${(r.description || '').trim()}`),
    refAudios: (input.refAudioDescriptions || []).map((r) => `${r.kind || 'audio'}:${(r.description || '').trim()}`),
    prevShot: input.prevShot
      ? [
          input.prevShot.name || '',
          input.prevShot.lastFrameDescription || '',
          input.prevShot.lastFrameRefDescription || '',
          (input.prevShot.h3Prompt || input.prevShot.sourcePrompt || '').slice(-400),
        ].join('|')
      : '',
    seriesAnchor: input.seriesAnchor
      ? [input.seriesAnchor.style || '', input.seriesAnchor.characters || '', input.seriesAnchor.speakerMap || '', input.seriesAnchor.settings || ''].join('|')
      : '',
    feedback: [...(input.feedback || [])].sort().join(','),
  };
  return JSON.stringify(base);
}

/**
 * 二次生成分镜提示词为 H3 结构化英文提示词。
 * 走全局 script_analysis 功能绑定（文本模型）。结果先做硬格式校验 + 内容质量评估
 * （格式违规、high 级质量风险，或可自动修复的 medium 风险如防消失续写缺失时，
 * 自动带违规说明与修复建议发起一次修复重写，避免同一警告每次点击都重复出现）。
 * 输入与上一版结果都未变化时直接返回缓存。
 */
export async function rewriteH3Prompt(input: RewriteH3PromptInput): Promise<string> {
  const key = cacheKeyFor(input);
  const cached = rewriteCache.get(key);
  if (cached) return cached.prompt;

  let prompt = await callRewrite(input);

  const violations = validateH3Prompt(
    prompt,
    input.mode,
    input.duration,
    input.refImages?.length || 0,
    input.refAudioDescriptions || []
  );
  const qualityIssues = assessH3PromptQuality(prompt);
  const repairable = qualityIssues.filter((i) => i.severity === 'high' || i.autoFix);
  if (violations.length === 0 && repairable.length === 0) return prompt;

  console.warn('[H3] Rewrite failed validation/quality, repairing:', violations, repairable);
  const repairUser = `${buildUserPrompt(input)}\n\n# Your previous attempt violated the format or quality rules\n<previous_output>\n${prompt}\n</previous_output>\n\nViolations:\n${violations.map((v, i) => `${i + 1}. ${v}`).join('\n')}\n\nQuality issues (fix every one):\n${repairable.map((q, i) => `${i + 1}. [${q.code}] ${q.message}\n   Fix: ${q.fix}`).join('\n')}\n\nFix ALL violations and quality issues and output the corrected prompt. Respond with JSON only: {"h3_prompt": "<corrected prompt>"}`;
  const raw = await callFeatureAPI(
    'script_analysis',
    buildSystemPrompt(input.mode),
    repairUser,
    { temperature: 0.1, maxTokens: 8192, jsonMode: true, disableThinking: true }
  );
  const repaired = parseRewriteResult(raw);
  const stillBad = validateH3Prompt(
    repaired,
    input.mode,
    input.duration,
    input.refImages?.length || 0,
    input.refAudioDescriptions || []
  );
  const stillHigh = assessH3PromptQuality(repaired).filter((i) => i.severity === 'high');
  if (stillBad.length === 0 && stillHigh.length === 0) {
    prompt = repaired;
  } else if (repaired.length > prompt.length) {
    prompt = repaired;
  }
  if (stillBad.length > 0 || stillHigh.length > 0) {
    console.warn('[H3] Prompt still has issues after repair:', stillBad, stillHigh);
  }
  rewriteCache.set(key, { prompt, at: Date.now() });
  if (rewriteCache.size > REWRITE_CACHE_MAX) {
    const oldest = [...rewriteCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) rewriteCache.delete(oldest[0]);
  }
  return prompt;
}
