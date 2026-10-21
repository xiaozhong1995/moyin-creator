// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * Viewpoint Image Generator — 逐视角独立生成 2K 场景图
 *
 * 背景：联合图（contact sheet）把 N 个视角画在一张画布上，切割后每格只剩
 * 「总分辨率 / N」。实测 2K 请求被端点降级成 1376x768，3x3 切完每格仅 455x256，
 * 糊到不可用。
 *
 * 本模块改成「一视角一图」，并用五层锁定保证同一场景不同视角的一致性：
 *   ① 锚图（establishing shot）作为参考图 1 —— 靠图锁物件/材质/色调/光照方向
 *   ② 场景身份块（逐字相同的不变量）—— 靠字锁空间/时代/风格
 *   ③ 全局物件台账（Prop Ledger）—— 防止各视角各自造道具
 *   ④ 联合图对应格作为参考图 2 —— 锁该机位的构图
 *   ⑤ 统一 model / aspectRatio / resolution / styleId / negative prompt
 *
 * 执行顺序：先出锚图 → 再并发生成其余视角（每个都带锚图做参考）。
 */

import { generateSceneImage, getExpectedImageDimensions } from '@/lib/ai/image-generator';
import { peekSceneImageModel } from '@/lib/ai/feature-router';
import { readImageAsBase64 } from '@/lib/image-storage';
import { getStyleById } from '@/lib/constants/visual-styles';
import { TIME_PRESETS, ATMOSPHERE_PRESETS } from '@/stores/scene-store';
import { verifyImageSize, type ImageSize } from '@/lib/scene/image-size';
import {
  analyzeParallelism,
  compareAnchorCost,
  type ParallelismReport,
  type RequestTiming,
} from '@/lib/scene/generation-parallelism';

// ==================== 类型定义 ====================

/** 生成逐视角图所需的最小场景字段集（Scene / ScriptScene / 表单快照均可满足） */
export interface ViewpointSceneLike {
  name?: string;
  location?: string;
  visualPrompt?: string;
  notes?: string;
  time?: string;
  atmosphere?: string;
  architectureStyle?: string;
  colorPalette?: string;
  eraDetails?: string;
  lightingDesign?: string;
  spatialLayout?: string;
  keyProps?: string[];
  tags?: string[];
}

/** 视角定义（SceneViewpoint / PendingViewpointData 均可满足） */
export interface ViewpointLike {
  id: string;
  name?: string;
  nameEn?: string;
  description?: string;
  descriptionEn?: string;
  keyProps?: string[];
  keyPropsEn?: string[];
  gridIndex?: number;
}

export interface ViewpointGenProgress {
  phase: 'anchor' | 'viewpoints' | 'done';
  completed: number;
  total: number;
  message: string;
}

export interface ViewpointImageGenInput {
  scene: ViewpointSceneLike;
  viewpoints: ViewpointLike[];
  aspectRatio: '16:9' | '9:16';
  resolution?: '1K' | '2K' | '4K';
  styleId?: string;
  /**
   * 已存在的场景参考图（如父场景之前生成的背景）。
   * 传了就直接当锚图复用，省一次 API 调用；不传则先生成锚图。
   */
  anchorImage?: string;
  /** 视角 id → 联合图对应格的图源，作为构图参考（参考图 2） */
  framingRefs?: Record<string, string>;
  /** 并发数，默认 2（避免限流；锚图始终先单独完成） */
  concurrency?: number;
  /** 首轮失败的视角是否再串行重试一次（默认 true） */
  retryFailed?: boolean;
  /**
   * 只生成这些视角 id（补跑/单独重生成用）。
   *
   * 用途：一次跑下来往往只挂 1 张（中转站排队/限流），而那张会退回切割小图
   * （联合图 1280x720 切 3x3 = 426x240，糊到不可用）。为了补这一张而重跑
   * 「联合图 + 全部视角」要再花约 19 分钟和 7 张图额度，代价完全不成比例。
   * 传了这个字段就只跑指定视角，锚图一律复用传入的 anchorImage。
   */
  onlyViewpointIds?: string[];
  /**
   * 视角 id → 覆盖提示词（单独重生成时用户编辑过的**完整**提示词）。
   *
   * 传入后该视角不再走内置模板，直接用用户文本作为 prompt 发送；
   * 其余视角仍走模板。锚图 / 身份块 / 参考图 / 负面提示词逻辑不变，
   * 因此只有明确编辑过的视角会偏离「逐字相同的身份块」。
   */
  promptOverrides?: Record<string, string>;
  onProgress?: (p: ViewpointGenProgress) => void;
  signal?: AbortSignal;
}

export interface ViewpointImageGenResult {
  /** 视角 id → 生成的图（base64 data URL） */
  images: Record<string, string>;
  /**
   * 视角 id → 该视角实际发送的提示词（含锚图顶替成片的视角）。
   * 供 UI 展示「每一张图到底用了什么提示词」，以及单独重生成时复用。
   */
  prompts: Record<string, string>;
  /** 锚图提示词（本次生成锚图时使用；复用了父场景旧图时为 undefined） */
  anchorPrompt?: string;
  anchorImage: string | null;
  /** 锚图对应哪个视角；null 表示是「专用锚图」，不挂任何视角 */
  anchorViewpointId: string | null;
  /** 锚图是否是本次新生成的（false = 复用了父场景已有参考图） */
  anchorGenerated: boolean;
  /** 尺寸体检告警（可直接 toast） */
  warnings: string[];
  /** 本次逐视角生成的总耗时（毫秒），用于让用户看清"慢"到底慢在哪 */
  elapsedMs: number;
  /** 首轮失败但重试成功的视角 id */
  recoveredViewpointIds: string[];
  failures: Array<{ viewpointId: string; name: string; error: string }>;
  /**
   * 并发体检结果（只看视角请求，不含锚图）。
   * 用来区分「端点串行排队」和「模型本身就慢」——两者的解法完全不同。
   */
  parallelism?: ParallelismReport;
  /** 锚图（不带参考图）这一张的耗时，作为对照基准 */
  anchorMs?: number;
  /** 逐张耗时明细（含每张的参考图张数），供持久化与事后复盘 */
  timings?: RequestTiming[];
  /** 锚图 vs 视角单张的成本对比结论（带参考图是否明显更慢） */
  costComparison?: string;
}

// ==================== 提示词构建 ====================

/**
 * 审核规避：tense / horror 等词会触发 Azure 系图片审核拦截（moderation_blocked）。
 * 与 hd-regeneration.ts 保持一致（实测 2026-08）。
 */
const ATMOSPHERE_PROMPT_OVERRIDES: Record<string, string> = {
  tense: 'gloomy, somber mood, oppressive silence',
  horror: 'dark, ominous mood',
};

/** 宽景/建立镜头类关键词 —— 只有这类视角才适合当锚图（它定义了整个空间） */
const WIDE_SHOT_KEYWORDS = [
  '远景', '全景', '纵深', '俯视', '鸟瞰', '广角', '全景图', '大全景', '环境', '氛围', '空间',
  'wide', 'establishing', 'vista', 'aerial', 'panorama', 'overview', 'long shot', 'full shot',
];

export interface AnchorSelection {
  /** 用作锚图的视角 id；为 null 表示需要一个「专用锚图」（不属于任何视角，只做参考） */
  viewpointId: string | null;
  /** 锚图提示词里的机位描述 */
  cameraHint: string;
  reason: 'overview' | 'wide-shot' | 'dedicated';
}

/**
 * 选择锚图。
 *
 * 为什么不能简单地「取第一个视角」：锚图定义整个空间，必须是宽景/建立镜头。
 * 如果 AI 分析出的视角里第一个就是「面部微表情特写」，用它当锚图会有两个后果：
 * ① 空间信息不足，后续视角无从参考；② 这张宽景图会被当成该特写视角的子场景保存，
 * 出现「卡片叫特写、图却是大全景」的错配。
 * 因此没有合适的宽景视角时，宁可为锚图单独生成一张、且不挂到任何视角上。
 */
export function selectAnchor(viewpoints: ViewpointLike[]): AnchorSelection {
  const overviewIdx = viewpoints.findIndex((vp) => {
    const id = (vp.id || '').toLowerCase();
    const name = vp.name || '';
    const nameEn = (vp.nameEn || '').toLowerCase();
    return id === 'overview' || id.includes('overview') || name.includes('全景') || nameEn.includes('overview');
  });
  if (overviewIdx >= 0) {
    const vp = viewpoints[overviewIdx];
    const name = (vp.nameEn || vp.name || '').trim();
    return {
      viewpointId: vp.id,
      cameraHint: `Wide establishing shot of the location, framing the whole space (${name}).`,
      reason: 'overview',
    };
  }

  const wideIdx = viewpoints.findIndex((vp) => {
    const haystack = `${vp.id || ''} ${vp.name || ''} ${vp.nameEn || ''}`.toLowerCase();
    return WIDE_SHOT_KEYWORDS.some((kw) => haystack.includes(kw.toLowerCase()));
  });
  if (wideIdx >= 0) {
    const vp = viewpoints[wideIdx];
    const name = (vp.nameEn || vp.name || '').trim();
    return {
      viewpointId: vp.id,
      cameraHint: `Wide establishing shot of the location, framing the whole space (${name}).`,
      reason: 'wide-shot',
    };
  }

  return {
    viewpointId: null,
    cameraHint:
      'Wide establishing shot of the location, framing the complete space from a neutral eye-level viewpoint, '
      + 'showing the full layout and every fixed prop so it can serve as the master reference for all other camera angles.',
    reason: 'dedicated',
  };
}

/**
 * 全局物件台账 —— ③ 层锁定。
 * 合并场景级 keyProps 与所有视角的 keyPropsEn，去重保序，
 * 让每个视角都拿到同一份「这个场景里到底有哪些东西」的完整清单。
 */
/**
 * 台账里不该出现的「非道具」条目。
 *
 * 这些是从场景 tags 里混进来的元数据（重要度、出场次数），对画图毫无意义，
 * 只会白占提示词长度。
 */
const NON_PROP_ENTRIES = /^(main|secondary|transition)$|^出场\s*\d*\s*次$/i;

/**
 * 人形/面孔类条目：台账里出现它们会与同一条提示词末尾的
 * 「A pure background environment plate: NO people, NO humans, NO figures, NO silhouettes」
 * 直接冲突 —— 一边要求画人，一边禁止画人。
 * 实测（2026-09-25）真实场景的台账里就有「村民剪影」「父亲僵住面孔」「孔雨绵侧脸轮廓」，
 * 既拖长提示词，也很可能是上游内容审核拒绝的诱因。
 */
const PERSON_LIKE_ENTRY = /剪影|人形|人影|面孔|面部|侧脸|背影|轮廓|特写脸|手臂|手掌|手部|坐姿|站姿|姿势|表情|神情/;

/** 去重用的归一化键：去掉括号注释、空白、全角/半角差异，让「黑漆棺材（钉死状态）」与「黑漆棺材」算同一件 */
export function normalizePropKey(raw: string): string {
  return raw
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\s+/g, '')
    .replace(/[，,。.、;；]/g, '')
    .toLowerCase();
}

/** 物件台账的去重与过滤（导出以便单测） */
export function cleanPropLedger(rawEntries: string[]): { entries: string[]; dropped: number } {
  const seen = new Set<string>();
  const entries: string[] = [];
  let dropped = 0;
  for (const raw of rawEntries) {
    const v = (raw || '').trim();
    if (!v) continue;
    if (NON_PROP_ENTRIES.test(v) || PERSON_LIKE_ENTRY.test(v)) { dropped += 1; continue; }
    const key = normalizePropKey(v);
    if (!key) { dropped += 1; continue; }
    if (seen.has(key)) { dropped += 1; continue; }
    seen.add(key);
    entries.push(v);
  }
  return { entries, dropped };
}

function buildPropLedger(scene: ViewpointSceneLike, viewpoints: ViewpointLike[]): string {
  const raw: string[] = [];
  const collect = (arr?: string[]) => (arr || []).forEach((v) => raw.push(v));

  collect(scene.keyProps);
  collect(scene.tags);
  // 优先英文（提示词主体为英文），缺失时退回中文原词
  viewpoints.forEach((vp) => {
    collect(vp.keyPropsEn);
    collect(vp.keyProps);
  });

  const { entries, dropped } = cleanPropLedger(raw);
  if (dropped > 0) {
    console.log(`[ViewpointGen] 物件台账: 原始 ${raw.length} 项 → 保留 ${entries.length} 项`
      + `（去重/剔除标签与人形项 ${dropped} 项）: ${entries.join('、')}`);
  }
  return entries.join(', ');
}

/**
 * 场景身份块 —— ② 层锁定。
 * 每个视角的 prompt 里逐字复用同一份文本，只允许 [CAMERA] 段落变化。
 */
/**
 * 场景身份块 —— ② 层锁定。
 *
 * 实测（2026-10-08，同一时间窗内对照）：**提示词长度直接换算成时间**
 * ——gpt-image-2 用 2925 字要 203.5 秒，同样参考图下 343 字只要 30.1 秒（6.8 倍）。
 * 所以这里只保留有信息量的内容：
 *  - 字段标签从长句压成短词（"Location name:" → "Place:"）
 *  - `Overall description` 与空间布局/建筑/光影/色调字段高度重复，只在缺少结构化字段时才带上
 *  - 台账已在 buildPropLedger 里去重并剔除非道具项
 */
function buildSceneIdentityBlock(
  scene: ViewpointSceneLike,
  styleTokens: string,
  timePrompt: string,
  atmospherePrompt: string,
  propLedger: string,
): string {
  // 结构化视觉字段是否足够：够的话，整体描述（往往就是它们的合集）就不必再重复一遍
  const structuredVisualFields = [
    scene.spatialLayout,
    scene.architectureStyle,
    scene.lightingDesign,
    scene.colorPalette,
  ].filter(Boolean).length;
  const includeOverall = Boolean(scene.visualPrompt) && structuredVisualFields < 2;
  if (scene.visualPrompt && !includeOverall) {
    console.log('[ViewpointGen] 身份块: 省略「整体描述」（空间布局/建筑/光影/色调已覆盖，避免重复占长度）');
  }

  return [
    '[SCENE IDENTITY — identical in every shot, never alter]',
    scene.name ? `Place: ${scene.name}` : (scene.location ? `Place: ${scene.location}` : ''),
    scene.spatialLayout ? `Layout: ${scene.spatialLayout}` : '',
    scene.architectureStyle ? `Architecture/materials: ${scene.architectureStyle}` : '',
    scene.eraDetails ? `Era: ${scene.eraDetails}` : '',
    scene.colorPalette ? `Palette: ${scene.colorPalette}` : '',
    scene.lightingDesign ? `Lighting: ${scene.lightingDesign}` : '',
    includeOverall ? `Overview: ${scene.visualPrompt}` : '',
    timePrompt ? `Time/light: ${timePrompt}` : '',
    atmospherePrompt ? `Mood: ${atmospherePrompt}` : '',
    propLedger ? `Fixed props (exact set, nothing added/removed/substituted): ${propLedger}` : '',
    styleTokens ? `Style (identical in all shots): ${styleTokens}` : '',
    '[END SCENE IDENTITY]',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 锚图（establishing shot）提示词 —— 之后所有视角都拿它当参考图 1 */
function buildAnchorPrompt(
  identityBlock: string,
  aspectRatio: string,
  cameraHint: string,
): string {
  return [
    '[TASK]',
    `Generate ONE single clean environment plate of the location described below, at ${aspectRatio} aspect ratio.`,
    '',
    identityBlock,
    '',
    '[CAMERA — ESTABLISHING SHOT]',
    cameraHint || 'Wide establishing shot that reveals the complete spatial layout of the location.',
    'Use a normal-perspective lens with deep focus so that the whole space and every fixed prop in it is readable.',
    '',
    '[OUTPUT REQUIREMENTS]',
    'A pure background environment plate — no people, figures, silhouettes or animals.',
    'One continuous photographic frame — no text, watermark, labels, border, split screen, collage or panels.',
    'Sharp focus, crisp high-frequency texture detail, plausible materials, high dynamic range.',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * 单视角提示词 —— ①③④ 层锁定在此注入。
 * referenceImages 顺序约定：image 1 = 锚图（世界真相），image 2 = 构图参考格。
 *
 * 顺序说明（2026-10-11 调整）：把「机位段」放到身份块**之前**（锁定指令之后）。
 * 此前身份块（场景字段 + 大段风格词）在最前，所有视角的提示词开头几乎逐字相同，
 * 用户在详情面板看到的就是「每一张图的提示词都一样」（差异只在末尾一行机位名）。
 * 机位段提前后，每张图的提示词一眼可见地不同，且不影响生成内容（同一份文本，顺序不同）。
 */
function buildViewpointPrompt(
  vp: ViewpointLike,
  identityBlock: string,
  aspectRatio: string,
  hasAnchor: boolean,
  hasFramingRef: boolean,
): string {
  const nameEn = (vp.nameEn || vp.name || 'Viewpoint').trim();
  const props = (vp.keyPropsEn || []).length > 0
    ? (vp.keyPropsEn || []).join(', ')
    : (vp.keyProps || []).join('、');

  const framingLine = vp.descriptionEn && vp.descriptionEn.trim().length > nameEn.length
    ? vp.descriptionEn.trim()
    : `${nameEn} angle of the location`;

  return [
    hasAnchor ? '[REFERENCE LOCK — HIGHEST PRIORITY]' : '[TASK]',
    hasAnchor
      ? [
          'Image 1 = the SAME location from another angle, and the ground truth for it: copy its layout, object inventory, materials, colours, proportions, lighting direction, colour temperature, time of day and art style exactly.',
          'Do not add, remove, restyle or re-time anything.',
        ].join(' ')
      : `Generate ONE single clean environment plate of the location described below, at ${aspectRatio} aspect ratio.`,
    hasFramingRef
      ? 'Image 2 = the required framing: match its composition and camera angle, but take all visual detail from image 1 and never copy image 2\'s resolution or softness.'
      : '',
    '',
    // 机位段（每张图不同的部分）放在最前，让每张图的提示词差异一眼可见
    '[CAMERA — THIS SHOT ONLY]',
    `Shot name: ${nameEn}`,
    `Framing intent: ${framingLine}`,
    props ? `Objects that must appear in this frame (from the fixed inventory above): ${props}` : '',
    'Everything outside this frame stays exactly as it is in the reference image; only the camera changes.',
    '',
    identityBlock,
    '',
    '[OUTPUT]',
    'A pure background environment plate — no people, figures, silhouettes or animals.',
    'One continuous photographic frame — no text, watermark, labels, border, split grid, collage or panels.',
    `Correct ${aspectRatio} aspect ratio. Sharp focus, crisp high-frequency texture detail, plausible materials, rich micro-detail.`,
  ]
    .filter(Boolean)
    .join('\n');
}

function buildNegativePrompt(scene: ViewpointSceneLike): string {
  const darkTimeIds = ['night', 'storm', 'overcast', 'dusk'];
  const isDarkMood = scene.time ? darkTimeIds.includes(scene.time) : false;
  return [
    'blurry, out of focus, low resolution, jpeg artifacts, oversmoothed, plastic, watermark, text, labels, captions, signature',
    'people, humans, characters, figures, silhouettes, animals, distorted layout',
    'split screen, grid, panel borders, collage, multiple frames, storyboard',
    'changed lighting, changed time of day, changed colour palette, changed art style, inconsistent object placement',
    isDarkMood
      ? 'bright daylight, blue sky, sunny, cheerful lighting, warm golden light'
      : 'dark night, moonlight, gloomy overcast sky',
  ].join(', ');
}

/**
 * 生成逐视角提示词所需的全部共享上下文。
 * 主流程与 UI 展示/单独重生成共用同一套构建规则，保证「看到的提示词 = 实际发送的提示词」。
 */
export interface ViewpointPromptContext {
  styleTokens: string;
  timePrompt: string;
  atmospherePrompt: string;
  propLedger: string;
  identityBlock: string;
  negativePrompt: string;
}

export function prepareViewpointPromptContext(
  scene: ViewpointSceneLike,
  viewpoints: ViewpointLike[],
  styleId?: string,
): ViewpointPromptContext {
  // ⑤ 层锁定：统一风格 / 时间 / 氛围
  const stylePreset = styleId ? getStyleById(styleId) : undefined;
  const styleTokens = stylePreset?.prompt || '';
  const timePrompt = TIME_PRESETS.find((t) => t.id === scene.time)?.prompt || '';
  const atmospherePrompt =
    ATMOSPHERE_PROMPT_OVERRIDES[scene.atmosphere ?? ''] ??
    ATMOSPHERE_PRESETS.find((a) => a.id === scene.atmosphere)?.prompt ??
    '';
  // ③ 层锁定：全局物件台账
  const propLedger = buildPropLedger(scene, viewpoints);
  // ② 层锁定：逐字相同的场景身份块
  const identityBlock = buildSceneIdentityBlock(scene, styleTokens, timePrompt, atmospherePrompt, propLedger);
  const negativePrompt = buildNegativePrompt(scene);
  return { styleTokens, timePrompt, atmospherePrompt, propLedger, identityBlock, negativePrompt };
}

export interface BuildViewpointPromptOptions {
  aspectRatio: '16:9' | '9:16';
  styleId?: string;
  /** 该视角的提示词是否声明「Image 1 = 锚图参考」；默认 true（常规成片都带锚图） */
  withAnchorRef?: boolean;
  /** 是否声明「Image 2 = 构图参考格」 */
  withFramingRef?: boolean;
}

/**
 * 按生成时的同一套规则，为**单个视角**构建提示词。
 * 用于 UI 展示「这张图用的什么提示词」，以及单独重生成前的编辑起点。
 */
export function buildViewpointPromptForViewpoint(
  scene: ViewpointSceneLike,
  viewpoints: ViewpointLike[],
  vp: ViewpointLike,
  opts: BuildViewpointPromptOptions,
): string {
  const ctx = prepareViewpointPromptContext(scene, viewpoints, opts.styleId);
  return buildViewpointPrompt(
    vp,
    ctx.identityBlock,
    opts.aspectRatio,
    opts.withAnchorRef ?? true,
    opts.withFramingRef ?? false,
  );
}

// ==================== 工具 ====================

/** 把任意图源规范化成 base64 data URL，供参考图使用 */
async function toReferenceBase64(src: string): Promise<string | null> {
  try {
    const base64 = await readImageAsBase64(src);
    return base64 || null;
  } catch (error) {
    console.warn('[ViewpointGen] 参考图读取失败，已跳过:', src, error);
    return null;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 上游的「内容政策」拒绝是**确定性**的：同样的提示词再发一遍还是会被拒。
 * 实测（2026-09-25）单个视角因此白等 68 / 122 / 244 / 351 秒，
 * 四个全拒的视角串行重试一遍就是 20 分钟起步。这类失败必须跳过重试。
 *
 * 只认**明确**提到内容政策的错误；像「无法完成请求。」这种笼统的上游错误
 * 仍可能是瞬时故障，保留一次重试机会。
 */
export function isContentPolicyRefusal(status?: number, message?: string): boolean {
  if (status && status !== 400 && status !== 403) return false;
  const m = (message || '').toLowerCase();
  if (!m) return false;
  return m.includes('内容政策') || m.includes('content policy') || m.includes('produced no asset')
    || m.includes('violat') || m.includes('safety') || m.includes('blocked');
}

/** 简单并发池：按 concurrency 并发执行，保持结果顺序与失败隔离 */
async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<Array<{ ok: true; value: R } | { ok: false; error: string }>> {
  const results: Array<{ ok: true; value: R } | { ok: false; error: string }> = new Array(items.length);
  let cursor = 0;

  const runners = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        results[index] = { ok: true, value: await worker(items[index], index) };
      } catch (error) {
        results[index] = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      // 串行间隔限速，避免中转站限流
      if (index < items.length - 1) await sleep(800);
    }
  });

  await Promise.all(runners);
  return results;
}

// ==================== 主流程 ====================

/**
 * 逐视角生成 2K 场景图（一致性由锚图 + 身份块 + 物件台账共同保证）。
 *
 * 与「联合图切割」的关键区别：每张图都是被单独请求的 2K 画面，
 * 分辨率不再被格子数除，因此不会因为视角多而变糊。
 */
export async function generateViewpointImages(
  input: ViewpointImageGenInput,
): Promise<ViewpointImageGenResult> {
  const {
    scene,
    viewpoints,
    aspectRatio,
    resolution = '2K',
    styleId,
    anchorImage: providedAnchor,
    framingRefs = {},
    concurrency = 2,
    retryFailed = true,
    onlyViewpointIds,
    promptOverrides,
    onProgress,
    signal,
  } = input;

  const result: ViewpointImageGenResult = {
    images: {},
    prompts: {},
    anchorImage: null,
    anchorViewpointId: null,
    anchorGenerated: false,
    warnings: [],
    elapsedMs: 0,
    recoveredViewpointIds: [],
    failures: [],
  };

  if (viewpoints.length === 0) {
    return result;
  }

  // 补跑模式：只生成请求的那几个视角，其余已经成片的视角一律不碰（不重复烧额度）。
  // 注意 propLedger / identityBlock / 锚图选择仍然基于**完整**视角列表 ——
  // 身份块是「逐字相同」的锁，只有用同一份文本，补出来的图和原来的兄弟图才一致。
  const targetViewpoints = onlyViewpointIds
    ? viewpoints.filter((vp) => onlyViewpointIds.includes(vp.id))
    : viewpoints;
  if (targetViewpoints.length === 0) {
    return result;
  }

  // ②③⑤ 层锁定：统一风格/时间/氛围/物件台账/身份块，构建一次，所有视角复用
  const startedAt = Date.now();
  const ctx = prepareViewpointPromptContext(scene, viewpoints, styleId);
  const identityBlock = ctx.identityBlock;
  const negativePrompt = ctx.negativePrompt;
  // 期望尺寸要按「当前绑定的模型实际能拿到多少」来算，而不是标称的 2K：
  // gpt-image 系请求体里发的是 1280x720，若拿 2560x1440 去验收，
  // 每一张都会被误判为「分辨率不达标」，还会连带让「复用父场景锚图」永远过不了关，
  // 每次重跑都白烧一张锚图（实测 100~180 秒）。
  const boundImageModel = peekSceneImageModel();
  const expectedSize: ImageSize | undefined = getExpectedImageDimensions(aspectRatio, resolution, boundImageModel);
  console.log('[ViewpointGen] 尺寸体检基准:', {
    model: boundImageModel,
    request: `${aspectRatio} ${resolution}`,
    expected: expectedSize ? `${expectedSize.width}x${expectedSize.height}` : '未知',
  });

  const anchor = selectAnchor(viewpoints);
  const total = targetViewpoints.length;

  const report = (p: ViewpointGenProgress) => {
    onProgress?.(p);
    console.log(`[ViewpointGen] ${p.phase} ${p.completed}/${p.total} ${p.message}`);
  };

  // ---------- 阶段 1：锚图（关键路径，必须最先完成） ----------
  const anchorLabel = anchor.viewpointId
    ? viewpoints.find((v) => v.id === anchor.viewpointId)?.name || anchor.viewpointId
    : '专用全景锚图';
  report({
    phase: 'anchor',
    completed: 0,
    total,
    message: `正在生成锚图「${anchorLabel}」...`,
  });
  console.log(`[ViewpointGen] 锚图选择: ${anchor.reason} → ${anchorLabel}`);

  // 是否复用了父场景已有的参考图（复用时不代表任何视角的成片，只能当参考图）
  let anchorReused = false;

  if (providedAnchor) {
    const anchorBase64 = await toReferenceBase64(providedAnchor);
    if (anchorBase64) {
      // 只有达到目标尺寸的旧图才配当锚图 —— 否则会把新图锚死在一张模糊图上，
      // 正是本模块要修的那个问题。
      const sizeCheck = await verifyImageSize(anchorBase64, expectedSize, '复用锚图');
      if (sizeCheck.ok || !expectedSize) {
        result.anchorImage = anchorBase64;
        anchorReused = true;
        console.log('[ViewpointGen] 复用已有场景参考图作为锚图，跳过锚图生成');
      } else if (onlyViewpointIds) {
        // 补跑模式：这张锚图是第一批兄弟图的「① 层锁定」来源，必须原样复用。
        // 若因为它不达标而重新生成一张新锚图，补出来的图就和旁边的兄弟图不是一个世界了
        // ——那比"锚图不够清晰"严重得多（兄弟图本来也只是 1280x720）。
        result.anchorImage = anchorBase64;
        anchorReused = true;
        if (sizeCheck.warning) result.warnings.push(sizeCheck.warning);
        console.log('[ViewpointGen] 补跑模式：原样复用已有锚图以保证与兄弟图一致（不重新生成）');
      } else {
        console.log('[ViewpointGen] 已有场景参考图分辨率不达标，改为重新生成锚图');
      }
    }
  }

  if (!result.anchorImage) {
    if (signal?.aborted) throw new Error('用户已取消');

    // 顺手把锚图耗时记下来：它是同模型/同分辨率下**不带参考图**的基准，
    // 与后面「带 2 张参考图」的视角单张耗时一比，就能免费判断慢在模型还是慢在参考图。
    const anchorStartedAt = Date.now();
    const anchorPrompt = buildAnchorPrompt(identityBlock, aspectRatio, anchor.cameraHint);
    result.anchorPrompt = anchorPrompt;
    const anchorResult = await generateSceneImage({
      prompt: anchorPrompt,
      negativePrompt,
      aspectRatio,
      resolution,
      styleId,
    });
    result.anchorMs = Date.now() - anchorStartedAt;
    console.log(`[ViewpointGen] 锚图（0 张参考图）耗时 ${(result.anchorMs / 1000).toFixed(0)} 秒`);
    if (!anchorResult.imageUrl) {
      throw new Error('锚图生成失败：未返回图片 URL');
    }
    const anchorBase64 = await toReferenceBase64(anchorResult.imageUrl);
    if (!anchorBase64) {
      throw new Error('锚图读取失败');
    }
    result.anchorImage = anchorBase64;
    result.anchorGenerated = true;

    const anchorCheck = await verifyImageSize(anchorBase64, expectedSize, `锚图「${anchorLabel}」`);
    if (anchorCheck.warning) result.warnings.push(anchorCheck.warning);
  }

  // 锚图是后续每个视角的参考图 1，此时必定已就绪
  const anchorRef: string = result.anchorImage;

  // 只有当锚图是「专门为某个宽景视角生成」时，它才算该视角的成片；
  // 复用父场景旧图时它只是一张参考图，该视角仍需自己生成，否则会出现
  // 「卡片叫特写、图却是大全景」的错配。
  // 补跑模式下同样不让锚图顶替成片：用户要求补的是那几张特定视角，
  // 就得用它们自己的视角提示词重新生成，而不是塞一张建立镜头。
  const anchorServesViewpoint = !onlyViewpointIds && !anchorReused && anchor.viewpointId !== null;
  if (anchorServesViewpoint) {
    result.anchorViewpointId = anchor.viewpointId;
    result.images[anchor.viewpointId as string] = anchorRef;
    // 锚图顶替成片时，该视角的「提示词」就是锚图提示词（UI 展示时按此还原）
    if (result.anchorPrompt) {
      result.prompts[anchor.viewpointId as string] = result.anchorPrompt;
    }
  }

  // ---------- 阶段 2：其余视角（并发，全部带锚图） ----------
  const rest = anchorServesViewpoint
    ? targetViewpoints.filter((vp) => vp.id !== anchor.viewpointId)
    : targetViewpoints;

  report({
    phase: 'viewpoints',
    completed: Object.keys(result.images).length,
    total,
    message: `锚图就绪，开始生成 ${rest.length} 个视角...`,
  });

  const checks: Array<{ src: string; label: string }> = [];
  /** 每个视角这一趟的真实耗时，用来回答「为什么 6 张要 1100 秒」 */
  const timings: RequestTiming[] = [];

  const generateOneViewpoint = async (vp: ViewpointLike) => {
    if (signal?.aborted) throw new Error('用户已取消');

    const framingRef = framingRefs[vp.id];
    const refs: string[] = [anchorRef];
    if (framingRef) {
      const framingBase64 = await toReferenceBase64(framingRef);
      if (framingBase64) refs.push(framingBase64);
    }

    // 单独重生成时用户可传编辑过的提示词：用户文本替换「内容」，但锚图锁定指令必须保留。
    // 实测问题：用户编辑（通常是精简）提示词后，原文里的
    // 「Image 1 = the SAME location ... copy exactly」被删掉，参考图虽仍发送，
    // 模型却没有照抄锚图的指令 —— 表现就是「重新生成的图不像同一场景/没有使用锚图」。
    // 因此：覆盖文本里若已含锁定指令（说明用户保留了完整模板）就原样用；
    // 否则自动补上锁定指令 + 输出要求，保证锚图始终被当作「世界真相」。
    const override = promptOverrides?.[vp.id]?.trim();
    // 用户文本里是否已自带构图参考（Image 2）指令；没有且有构图参考图时补一条
    const overrideHasFraming = override ? override.includes('Image 2') : false;
    const shouldAddFraming = refs.length > 1 && !overrideHasFraming;
    let prompt: string;
    if (override) {
      if (override.includes('[REFERENCE LOCK')) {
        prompt = override;
      } else {
        prompt = [
          '[REFERENCE LOCK — HIGHEST PRIORITY]',
          'Image 1 = the SAME location from another angle, and the ground truth for it: copy its layout, object inventory, materials, colours, proportions, lighting direction, colour temperature, time of day and art style exactly. Do not add, remove, restyle or re-time anything.',
          shouldAddFraming
            ? 'Image 2 = the required framing: match its composition and camera angle, but take all visual detail from image 1 and never copy image 2\'s resolution or softness.'
            : '',
          '',
          override,
          '',
          '[OUTPUT]',
          'A pure background environment plate — no people, figures, silhouettes or animals.',
          'One continuous photographic frame — no text, watermark, labels, border, split grid, collage or panels.',
          `Correct ${aspectRatio} aspect ratio. Sharp focus, crisp high-frequency texture detail, plausible materials, rich micro-detail.`,
        ].filter(Boolean).join('\n');
      }
    } else {
      prompt = buildViewpointPrompt(vp, identityBlock, aspectRatio, true, refs.length > 1);
    }
    result.prompts[vp.id] = prompt;
    console.log(`[ViewpointGen] 「${vp.name || vp.id}」提示词 ${prompt.length} 字`
      + `（身份块 ${identityBlock.length} 字，参考图 ${refs.length} 张${promptOverrides?.[vp.id] ? '，用户覆盖' : ''}）`);

    const requestStartedAt = Date.now();
    const vpLabel = vp.name || vp.nameEn || vp.id;
    // 失败也要记耗时：实测里"慢"往往是失败重试吃掉的，只统计成功那张会看不出真相
    const recordTiming = (ok: boolean, error?: string, status?: number) => {
      const endedAt = Date.now();
      timings.push({
        viewpointId: vp.id,
        name: vpLabel,
        startedAt: requestStartedAt,
        endedAt,
        refCount: refs.length,
        ok,
        error,
        status,
      });
      const secs = ((endedAt - requestStartedAt) / 1000).toFixed(0);
      if (ok) {
        console.log(`[ViewpointGen] 「${vpLabel}」单张耗时 ${secs} 秒（参考图 ${refs.length} 张）`);
      } else {
        console.error(`[ViewpointGen] 「${vpLabel}」请求失败，耗时 ${secs} 秒`
          + `（参考图 ${refs.length} 张）${status ? ` HTTP ${status}` : ''}：${error}`);
      }
      return endedAt;
    };

    let gen: Awaited<ReturnType<typeof generateSceneImage>>;
    try {
      gen = await generateSceneImage({
        prompt,
        negativePrompt,
        aspectRatio,
        resolution,
        referenceImages: refs,
        styleId,
      });
    } catch (error) {
      const e = error as Error & { status?: number };
      recordTiming(false, e?.message || String(error), e?.status);
      throw error;
    }
    recordTiming(true);

    if (!gen.imageUrl) {
      throw new Error('图片生成失败：未返回图片 URL');
    }
    const base64 = await toReferenceBase64(gen.imageUrl);
    if (!base64) {
      throw new Error('生成图读取失败');
    }

    report({
      phase: 'viewpoints',
      completed: Object.keys(result.images).length + 1,
      total,
      message: `已生成 ${Object.keys(result.images).length + 1}/${total} 个视角`,
    });

    return { vpId: vp.id, name: vp.name || vp.nameEn || vp.id, base64 };
  };

  const collectOutcomes = (
    target: ViewpointLike[],
    outcomes: Array<{ ok: true; value: Awaited<ReturnType<typeof generateOneViewpoint>> } | { ok: false; error: string }>,
  ) => {
    outcomes.forEach((outcome, i) => {
      const vp = target[i];
      if (outcome.ok) {
        result.images[outcome.value.vpId] = outcome.value.base64;
        checks.push({ src: outcome.value.base64, label: `视角「${outcome.value.name}」` });
      } else {
        const name = vp.name || vp.nameEn || vp.id;
        // 把 HTTP 状态码一并带上：光看"无法完成请求。"分不出是 4xx 拒绝还是 5xx 上游故障
        const lastFail = [...timings].reverse().find((t) => t.viewpointId === vp.id && t.ok === false);
        result.failures.push({
          viewpointId: vp.id,
          name,
          error: lastFail?.status ? `${outcome.error}（HTTP ${lastFail.status}）` : outcome.error,
        });
        console.error(`[ViewpointGen] 视角「${vp.name || vp.id}」生成失败:`, outcome.error);
      }
    });
  };

  collectOutcomes(rest, await runPool(rest, concurrency, generateOneViewpoint));

  // ---------- 失败重试：单张失败往往只是中转站限流/排队，第二遍串行重试一次 ----------
  const allFailed = rest.filter(vp => !result.images[vp.id]);
  // 内容政策拒绝直接放过：重试必然还是被拒，却要为此白等几分钟
  const refusedIds = new Set(
    result.failures
      .filter((f) => isContentPolicyRefusal(
        [...timings].reverse().find((t) => t.viewpointId === f.viewpointId && t.ok === false)?.status,
        f.error,
      ))
      .map((f) => f.viewpointId),
  );
  const failedViewpoints = allFailed.filter(vp => !refusedIds.has(vp.id));
  if (refusedIds.size > 0) {
    console.warn(`[ViewpointGen] ${refusedIds.size} 个视角被上游内容政策拒绝，跳过重试（重试必然同样被拒）`);
  }
  if (retryFailed && failedViewpoints.length > 0) {
    console.warn(`[ViewpointGen] ${failedViewpoints.length} 个视角失败，冷却后串行重试一次`);
    report({
      phase: 'viewpoints',
      completed: Object.keys(result.images).length,
      total,
      message: `重试 ${failedViewpoints.length} 个失败视角...`,
    });
    await sleep(8000);
    // 只把「即将重试的那些」的失败记录清掉；被政策拒绝的保留，最终 failures 才完整
    const retryIds = new Set(failedViewpoints.map(vp => vp.id));
    const refusedFailures = result.failures.filter(f => !retryIds.has(f.viewpointId));
    result.failures = [...refusedFailures];
    collectOutcomes(failedViewpoints, await runPool(failedViewpoints, 1, generateOneViewpoint));
    const recovered = failedViewpoints.map(vp => vp.id).filter(id => Boolean(result.images[id]));
    result.recoveredViewpointIds = recovered;
  }

  // ---------- 尺寸体检：把"静默降级"变成显式告警 ----------
  for (const item of checks) {
    const check = await verifyImageSize(item.src, expectedSize, item.label);
    if (check.warning) result.warnings.push(check.warning);
  }
  result.warnings = [...new Set(result.warnings)];

  result.elapsedMs = Date.now() - startedAt;

  // ---------- 并发体检：搞清「为什么这么慢」到底是端点串行还是模型慢 ----------
  // 只看视角请求（锚图是必须串行先跑的，混进来会把并行度算低）。
  // 这批视角的墙钟区间取它们各自起止的最小/最大值。
  if (timings.length > 0) {
    const first = Math.min(...timings.map((t) => t.startedAt));
    const last = Math.max(...timings.map((t) => t.endedAt));
    result.parallelism = analyzeParallelism(timings, first, last, concurrency);
    console.log('[ViewpointGen] 并发体检:', result.parallelism.verdict);
    result.timings = timings.map((t) => ({
      ...t,
      refCount: t.refCount ?? 0,
    }));
    result.costComparison = compareAnchorCost({
      anchorMs: result.anchorMs,
      avgViewpointMs: result.parallelism.avgMs,
      viewpointRefCount: 1 + (Object.keys(framingRefs).length > 0 ? 1 : 0),
    }) ?? undefined;
    if (result.costComparison) console.log('[ViewpointGen] 单张成本对比:', result.costComparison);
    // 「客户端同一时刻只发了 1 条」是真正需要用户知道并修掉的异常
    // （说明并发设置没生效）；至于「端点排队还是模型慢」，
    // 只能靠并发 1 与并发 N 的对照，不能凭 parallelism 直接下结论。
    if (timings.length > 1 && result.parallelism.peakInFlight <= 1) {
      result.warnings.push(result.parallelism.verdict);
    }
  }

  report({
    phase: 'done',
    completed: total,
    total,
    message: `完成：成功 ${Object.keys(result.images).length} 张，失败 ${result.failures.length} 张，用时 ${(result.elapsedMs / 1000).toFixed(0)} 秒`
      + (result.parallelism ? `（${result.parallelism.verdict}）` : ''),
  });

  return result;
}
