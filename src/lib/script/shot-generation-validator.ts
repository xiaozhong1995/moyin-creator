// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

/** AI 分镜生成的服务商硬边界。镜头边界和时长由 AI 决定，代码只负责验收。 */
export const AI_SHOT_MIN_SECONDS = 4;
export const AI_SHOT_MAX_SECONDS = 15;

export interface GeneratedShotValidationResult {
  valid: boolean;
  errors: string[];
}

export interface ShotBeat {
  id: string;
  type: 'action' | 'dialogue' | 'subtitle';
  text: string;
}

export interface ShotCoverageValidationOptions {
  beatsByScene: Record<string, ShotBeat[]>;
  minShotsByScene?: Record<string, number>;
}

export interface ShotPromptQualityValidationOptions {
  requireDetailedPrompts?: boolean;
  minChinesePromptLength?: number;
}

/** 从详细视频动作提示词文本中解析时间段分段（如 "0-3秒：..."、"0.00-2.50秒：..."）。 */
export interface VideoPromptSegment {
  start: number;
  end: number;
  text: string;
}

export function parseVideoPromptSegments(text: string): VideoPromptSegment[] {
  const segments: VideoPromptSegment[] = [];
  const pattern = /(\d+(?:\.\d+)?)\s*[-~至到]\s*(\d+(?:\.\d+)?)\s*(?:秒|s)\s*[:：]?\s*([^\n；;，。]+)/g;
  for (const match of text.matchAll(pattern)) {
    segments.push({ start: Number(match[1]), end: Number(match[2]), text: match[3].trim() });
  }
  return segments;
}

/**
 * 校验详细视频动作提示词的时间段分段结构：
 * - 至少 2 段（4-15 秒镜头按节奏分段，如 10s → 0-3s / 3-5s / 5-10s）；
 * - 段与段按时间顺序、不重叠；
 * - 首段约始于 0 秒、末段约止于镜头总时长。
 * 注意：不校验每段文字长度——短段（如「落座」「进门」）是合法内容，拒绝它们会把
 * 整个场景判死；文字质量由生成提示词约束，结构校验只保证分段可用。
 */
export function validateVideoPromptSegments(text: string, duration?: number): string[] {
  const errors: string[] = [];
  const segments = parseVideoPromptSegments(text);
  if (segments.length < 2) {
    errors.push('videoPromptZh 缺少时间段分段（4-15 秒镜头至少 2 段，格式如 "0-3秒：<画面动作>；3-5秒：..."）');
    return errors;
  }
  for (let index = 1; index < segments.length; index += 1) {
    if (segments[index].start < segments[index - 1].end - 0.01) {
      errors.push('videoPromptZh 时间段重叠或顺序错乱');
      break;
    }
  }
  const first = segments[0];
  const last = segments[segments.length - 1];
  if (first.start > 1) {
    errors.push(`videoPromptZh 首段应始于 0 秒附近（实际 ${first.start} 秒）`);
  }
  if (Number.isFinite(duration) && Math.abs(last.end - duration!) > 1) {
    errors.push(`videoPromptZh 末段应止于 ${duration} 秒（实际 ${last.end} 秒）`);
  }
  return errors;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
}

export function validateAIGeneratedShots(
  shots: unknown,
  options: {
    requireVisualDescription?: boolean;
    /** 要求「简化版 + 详细版」两版视频动作提示词，且详细版按时段分段（0-3秒/3-5秒/...）。 */
    requireVideoPromptVersions?: boolean;
    coverage?: ShotCoverageValidationOptions;
    promptQuality?: ShotPromptQualityValidationOptions;
  } = {},
): GeneratedShotValidationResult {
  const errors: string[] = [];
  if (!Array.isArray(shots) || shots.length === 0) {
    return { valid: false, errors: ['必须返回至少一个最终分镜'] };
  }
  shots.forEach((shot, index) => {
    const prefix = `第${index + 1}个分镜`;
    if (!shot || typeof shot !== 'object') {
      errors.push(`${prefix}不是对象`);
      return;
    }
    const item = shot as Record<string, unknown>;
    const duration = Number(item.duration);
    if (!Number.isInteger(duration)) errors.push(`${prefix} duration 必须是整数`);
    else if (duration < AI_SHOT_MIN_SECONDS || duration > AI_SHOT_MAX_SECONDS) {
      errors.push(`${prefix} duration=${duration}，必须在 ${AI_SHOT_MIN_SECONDS}-${AI_SHOT_MAX_SECONDS} 秒内`);
    }
    if (typeof item.actionSummary !== 'string' || !item.actionSummary.trim()) errors.push(`${prefix}缺少 actionSummary`);
    if (options.requireVisualDescription && (typeof item.visualDescription !== 'string' || !item.visualDescription.trim())) errors.push(`${prefix}缺少 visualDescription`);
    if (!Array.isArray(item.characters) && !Array.isArray(item.characterNames)) errors.push(`${prefix}缺少 characters`);
    if (options.promptQuality?.requireDetailedPrompts) {
      const minLength = options.promptQuality.minChinesePromptLength || 120;
      validateDetailedPrompt(item, prefix, 'imagePromptZh', minLength, errors);
      if (item.needsEndFrame === true) validateDetailedPrompt(item, prefix, 'endFramePromptZh', minLength, errors);
      // 分段模式（requireVideoPromptVersions）用分段结构校验替代单纯的长度下限。
      if (!options.requireVideoPromptVersions && (typeof item.videoPromptZh !== 'string' || item.videoPromptZh.trim().length < 80)) {
        errors.push(`${prefix} videoPromptZh 过短，必须完整描述当前镜头的连续动作和结束状态`);
      }
    }
    if (options.requireVideoPromptVersions) {
      const simpleZh = typeof item.videoPromptSimpleZh === 'string' ? item.videoPromptSimpleZh.trim() : '';
      const simpleEn = typeof item.videoPromptSimple === 'string' ? item.videoPromptSimple.trim() : '';
      const detailedZh = typeof item.videoPromptZh === 'string' ? item.videoPromptZh.trim() : '';
      const detailedEn = typeof item.videoPrompt === 'string' ? item.videoPrompt.trim() : '';
      // 简化版：必须存在且确实“简化”（一句话动作核心，不能是详细版的复制）。
      if (!simpleZh && !simpleEn) {
        errors.push(`${prefix}缺少简化版视频动作提示词（videoPromptSimple/videoPromptSimpleZh）`);
      } else {
        const simpleText = simpleZh || simpleEn;
        if (simpleText.length > 240) {
          errors.push(`${prefix}简化版视频动作提示词过长（${simpleText.length}字），应是一句话动作核心`);
        }
      }
      // 详细版：必须按时段分段（时间+场景+画面）。
      const detailedText = detailedZh || detailedEn;
      if (!detailedText) {
        errors.push(`${prefix}缺少详细版视频动作提示词（videoPrompt/videoPromptZh）`);
      } else {
        errors.push(...validateVideoPromptSegments(detailedText, Number.isInteger(duration) ? duration : undefined).map((e) => `${prefix} ${e}`));
      }
    }
    if (options.coverage) {
      const sceneId = String(item.sceneId || '');
      const knownBeats = options.coverage.beatsByScene[sceneId] || [];
      const coveredBeatIds = stringArray(item.beatIds);
      if (knownBeats.length > 0 && coveredBeatIds.length === 0) {
        errors.push(`${prefix}缺少 beatIds，不能确认原剧情覆盖范围`);
      }
      const unknownBeatIds = coveredBeatIds.filter((id) => !knownBeats.some((beat) => beat.id === id));
      if (unknownBeatIds.length > 0) errors.push(`${prefix}包含无效 beatIds：${unknownBeatIds.join(', ')}`);
    }
  });
  if (options.coverage && Array.isArray(shots)) {
    for (const [sceneId, beats] of Object.entries(options.coverage.beatsByScene)) {
      const sceneShots = shots.filter(
        (shot) => shot && typeof shot === 'object' && String((shot as Record<string, unknown>).sceneId || '') === sceneId,
      );
      const minShots = options.coverage.minShotsByScene?.[sceneId] || 1;
      if (sceneShots.length < minShots) {
        errors.push(`${sceneId}镜头数量不足：当前 ${sceneShots.length} 个，复杂度至少需要 ${minShots} 个`);
      }
      const covered = new Set(
        sceneShots
          .flatMap((shot) => stringArray((shot as Record<string, unknown>).beatIds)),
      );
      const missing = beats.filter((beat) => !covered.has(beat.id));
      if (missing.length > 0) {
        errors.push(`${sceneId}遗漏原剧情节拍：${missing.map((beat) => beat.id).join(', ')}`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

function validateDetailedPrompt(
  item: Record<string, unknown>,
  prefix: string,
  field: 'imagePromptZh' | 'endFramePromptZh',
  minLength: number,
  errors: string[],
): void {
  const value = typeof item[field] === 'string' ? item[field].trim() : '';
  if (value.length < minLength) {
    errors.push(`${prefix} ${field} 过短（${value.length}字），必须至少 ${minLength} 字，不能退化为一句摘要`);
    return;
  }
  const groups = [
    { name: '场景环境', pattern: /场景|环境|室内|室外|房间|客厅|卧室|厨房|车内|车厢|大巴|街道|小巷|公路|山路|校园|医院|走廊|天台|森林|庭院|码头|广场|门口|窗|墙|地面|桌|床|背景|建筑|树木|天空|远处/u },
    { name: '时间光线', pattern: /白天|夜晚|傍晚|清晨|午后|深夜|黎明|黄昏|阴天|日光|月光|晨光|夕阳|暮色|夜色|天光|灯光|光线|烛光|霓虹|荧光|冷光|暖光|逆光|侧光|顶光|柔和|昏暗|明亮|阴影|高光|反射光/u },
    // 兼容模型常用的“女孩、男人、靠在、手持、目光、躺着”等完整画面表达。
    { name: '人物状态', pattern: /青年|少年|少女|中年|老年|男孩|女孩|男人|女人|男性|女性|人物|角色|穿|身着|服装|发型|头发|表情|神情|目光|眼神|姿势|状态|动作|坐|站|躺|跪|蹲|俯身|弯腰|靠在|倚|走|跑|站立|手持|握着|拿着|抱着|抬手|低头|回头|转身|凝视|注视|看向|望向/u },
    { name: '构图景别', pattern: /全景|远景|中景|近景|特写|画面左|画面右|前景|构图|视线|焦点|机位/u },
    { name: '视觉风格', pattern: /电影|写实|风格|色调|质感|色彩/u },
  ];
  const missing = groups.filter(group => !group.pattern.test(value)).map(group => group.name);
  if (missing.length > 0) errors.push(`${prefix} ${field} 缺少完整画面要素：${missing.join('、')}`);
}

export function buildShotValidationFeedback(errors: string[]): string {
  return `上一次输出未通过分镜验收：\n- ${errors.join('\n- ')}\n\n请重新输出整集全部最终分镜。必须覆盖输入中的每个 beatId，不得把未呈现的对白、动作或信息揭示省略成一句摘要；不要解释，不要沿用越界时长，仍由你按剧情节奏决定自然镜头边界。`;
}
