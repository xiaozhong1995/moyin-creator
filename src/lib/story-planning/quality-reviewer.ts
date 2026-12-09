import type { PromptLanguage } from '@/types/script';
import type { PromptBundleSet, QualityReview, ShotPlan } from './contracts';
import { buildDefaultTimelineRanges } from './timeline';

const TIME_RANGE_PATTERNS = [
  /^(\d+(?:\.\d+)?)\s*(?:s|秒)?\s*(?:-|–|—|至|到|to)\s*(\d+(?:\.\d+)?)\s*(?:s|秒)$/i,
  /^从\s*(\d+(?:\.\d+)?)\s*秒\s*(?:到|至)\s*(\d+(?:\.\d+)?)\s*秒$/,
  /^from\s*(\d+(?:\.\d+)?)\s*s\s*to\s*(\d+(?:\.\d+)?)\s*s$/i,
];
const INLINE_TIME_RANGE_PATTERNS = [
  /\d+(?:\.\d+)?\s*(?:s|秒)?\s*(?:-|–|—|至|到|to)\s*\d+(?:\.\d+)?\s*(?:s|秒)/gi,
];

/**
 * 首帧（imagePrompt）的确定性检查。
 *
 * 背景：prompt-bundle 契约曾把 imagePromptZh/imagePrompt 只声明为 "string"，
 * 技能文档的全部规则又都给了 videoPrompt，质检也从不看首帧 ——
 * 结果是首帧提示词退化成一句氛围描述（实测中位 75 字，景深/色温/焦段等术语出现率≈0），
 * 却仍能一路通过质量门禁。这里补上"有底线、不过度约束"的检查：
 * 只拦明显残缺的，具体文风交给 image_prompt_writing 技能与语义质检。
 */
const IMAGE_SHOT_SIZE_PATTERN = /(大远景|远景|全景|中远景|中景|中近景|近景|特写|大特写|过肩|主观镜头|俯拍|仰拍|平视|俯视|低角度|高角度|广角|长焦|close[- ]?up|wide shot|medium shot|long shot|extreme close|over[- ]the[- ]shoulder|low angle|high angle|eye level|point of view)/i;
const IMAGE_LIGHTING_PATTERN = /(光|照明|亮部|暗部|阴影|逆光|侧光|顺光|顶光|柔光|硬光|light|lit|illuminat|glow|shadow|silhouette|backlit)/i;
const IMAGE_COMPOSITION_PATTERN = /(前景|中景|背景|景深|虚化|虚焦|焦点|构图|三分|对称|留白|纵深|层次|foreground|midground|background|depth of field|bokeh|in focus|out of focus|composition|rule of thirds)/i;
const IMAGE_COLOR_PATTERN = /(色调|冷色|暖色|色温|色彩|配色|影调|palette|color|colour|tone|temperature|saturat)/i;
/**
 * 空泛词：用它们替代具体画面描述即视为不合格。
 * 8k/4k/hdr 这类短 token 必须用前后非字母数字的断言包住再做匹配 ——
 * 裸子串匹配会命中普通英文单词（如 with·hdr·awing），造成误判。
 */
const IMAGE_VAGUE_PATTERN = /(电影感|大片感|高清|专业摄影|杰作|大师作品|best quality|masterpiece|ultra[- ]?detailed|highly detailed|(?<![a-z0-9])(?:8k|4k|hdr)(?![a-z0-9]))/i;
/** 过程性措辞：首帧是"一个瞬间"，不该出现动作推进 */
const IMAGE_PROCESS_PATTERN = /(逐渐|然后|随后|接着|慢慢走向|走过|走进|走出|冲向|then |gradually|begins to|starts to|walks into|walks out)/i;

const IMAGE_PROMPT_MIN_ZH = 50;
const IMAGE_PROMPT_MIN_EN = 150;
/** 四类要素中至少命中几类才算合格 */
const IMAGE_PROMPT_MIN_ELEMENTS = 3;

/**
 * 尾帧（endFramePrompt）与首帧同标准：它同样是要直接交给图像模型的成片指令。
 * 历史实现只检查"存在与否"（END_FRAME_PROMPT_MISSING），内容质量无人过问，
 * 于是尾帧退化成首帧的同义改写或过程截帧，而下游 H3 首尾帧模式正是拿它当尾帧图。
 *
 * 这里只做**确定性**的形状检查（长度、要素、静态性、该不该存在）；
 * "尾帧是否真的体现了 endState、是否只是首帧的同义改写"属于语义判断，
 * 交给 semantic-reviewer（那里的输入现在包含尾帧提示词与 needsEndFrame 标记）。
 */
const END_FRAME_PROMPT_MIN_ZH = 50;
const END_FRAME_PROMPT_MIN_EN = 150;
const END_FRAME_MIN_ELEMENTS = 3;

interface TimelineRange {
  start: number;
  end: number;
}

function parseTimelineRange(range: string): TimelineRange | undefined {
  const match = TIME_RANGE_PATTERNS
    .map(pattern => range.trim().match(pattern))
    .find((candidate): candidate is RegExpMatchArray => Boolean(candidate));
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : undefined;
}

function parseInlineTimelineRanges(prompt: string): TimelineRange[] {
  return INLINE_TIME_RANGE_PATTERNS
    .flatMap(pattern => [...prompt.matchAll(pattern)].map(match => ({
      index: match.index ?? Number.MAX_SAFE_INTEGER,
      range: parseTimelineRange(match[0]),
    })))
    .filter((match): match is { index: number; range: TimelineRange } => Boolean(match.range))
    .sort((left, right) => left.index - right.index)
    .map(match => match.range);
}

/**
 * 从解析出的全部时间范围里，挑出「真正描述动作阶段的那一串」。
 *
 * 成片提示词是自由文本，正文里经常额外提到时间（实测：「孔雨绵的台词落在0s-8s，
 * 孔雨绵爸的台词落在10s-12s」）。旧实现把**全部**范围按出现顺序当成阶段序列再做
 * 首尾相接判定，这类附带提及会破坏连续性，把一条完整覆盖 0→13s 的时间线误判成
 * 「未覆盖到镜头结束」——一次运行里就这样误判了 4 条 error。
 *
 * 现在改为：从 0 秒起贪心接续出最长的一条链，只对这条链做覆盖判定。
 */
function extractTimelineChain(ranges: TimelineRange[], duration: number): TimelineRange[] {
  let best: TimelineRange[] = [];
  let bestEnd = Number.NEGATIVE_INFINITY;

  ranges.forEach((start, startIndex) => {
    if (Math.abs(start.start) >= 0.1) return;
    const chain: TimelineRange[] = [start];
    const used = new Set<number>([startIndex]);
    let cursor = start.end;

    for (;;) {
      if (cursor >= duration - 0.1) break;
      const nextIndex = ranges.findIndex((candidate, index) => (
        !used.has(index)
        && candidate.end > candidate.start
        && Math.abs(candidate.start - cursor) < 0.1
      ));
      if (nextIndex < 0) break;
      const next = ranges[nextIndex];
      used.add(nextIndex);
      chain.push(next);
      cursor = next.end;
    }

    if (cursor > bestEnd) {
      bestEnd = cursor;
      best = chain;
    }
  });

  return best;
}

function coversWholeShot(ranges: TimelineRange[], duration: number): boolean {
  return ranges.length > 0
    && Math.abs(ranges[0].start) < 0.1
    && Math.abs(ranges.at(-1)!.end - duration) < 0.1
    && ranges.every((range, rangeIndex) => (
      rangeIndex === 0 || Math.abs(range.start - ranges[rangeIndex - 1].end) < 0.1
    ));
}

export function reviewScenePlan(
  shots: ShotPlan,
  prompts: PromptBundleSet,
  shotBudget?: number,
  promptLanguage: PromptLanguage = 'zh+en',
): QualityReview {
  const checkZh = promptLanguage !== 'en';
  const checkEn = promptLanguage !== 'zh';
  const issues: QualityReview['issues'] = [];
  if (typeof shotBudget === 'number' && shots.shots.length > shotBudget) {
    issues.push({
      code: 'SCENE_SHOT_BUDGET_EXCEEDED',
      severity: 'error',
      message: `本场生成 ${shots.shots.length} 镜，超过模型自定预算 ${shotBudget} 镜；镜头自审合并未把冗余镜头减到预算内，应人工确认或重新规划。`,
    });
  }
  const orders = shots.shots.map(shot => shot.order);
  const expected = shots.shots.map((_, index) => index + 1);
  if (JSON.stringify(orders) !== JSON.stringify(expected)) {
    issues.push({ code: 'SHOT_ORDER_GAP', severity: 'error', message: '镜头 order 不连续' });
  }
  const calculatedDuration = shots.shots.reduce((total, shot) => total + shot.duration, 0);
  if (Math.abs(calculatedDuration - shots.totalDuration) > 0.1) {
    issues.push({ code: 'TOTAL_DURATION_MISMATCH', severity: 'error', message: '镜头时长之和与 ShotPlan.totalDuration 不一致' });
  }
  const promptMap = new Map(prompts.bundles.map(bundle => [bundle.plannedShotId, bundle]));
  for (const [index, shot] of shots.shots.entries()) {
    const expectedPreviousId = index === 0 ? undefined : shots.shots[index - 1].id;
    if (shot.continuity.previousShotId !== expectedPreviousId) {
      issues.push({ code: 'CONTINUITY_REFERENCE_INVALID', severity: 'error', plannedShotId: shot.id, field: 'continuity.previousShotId', message: '镜头连续性只能引用前一镜' });
    }
    const prompt = promptMap.get(shot.id);
    if (!prompt) {
      issues.push({ code: 'PROMPT_MISSING', severity: 'error', plannedShotId: shot.id, message: '缺少 PromptBundle' });
      continue;
    }

    // ===== 首帧提示词（imagePrompt）=====
    const imagePromptZh = (prompt.imagePromptZh || '').trim();
    const imagePromptEn = (prompt.imagePrompt || '').trim();
    const imageTooShort = (checkZh && imagePromptZh.length < IMAGE_PROMPT_MIN_ZH)
      || (checkEn && imagePromptEn.length < IMAGE_PROMPT_MIN_EN);
    if (imageTooShort) {
      issues.push({
        code: 'IMAGE_PROMPT_TOO_SHORT',
        severity: 'error',
        plannedShotId: shot.id,
        field: checkZh ? 'imagePromptZh' : 'imagePrompt',
        message: `首帧提示词过短（中文 ${imagePromptZh.length} 字 / 英文 ${imagePromptEn.length} 字符），`
          + `必须是包含景别、光线、构图、色彩的完整画面描述`,
      });
    }
    if ((checkZh && IMAGE_VAGUE_PATTERN.test(imagePromptZh)) || (checkEn && IMAGE_VAGUE_PATTERN.test(imagePromptEn))) {
      issues.push({
        code: 'IMAGE_PROMPT_VAGUE',
        // 关键词启发式可能误判（曾把 withdrawing 里的 hdr 当成空泛词），因此只提示不阻断
        severity: 'warning',
        plannedShotId: shot.id,
        field: checkZh ? 'imagePromptZh' : 'imagePrompt',
        message: '首帧提示词包含"电影感/高清/专业摄影"等空泛词，必须替换为具体的可见画面描述',
      });
    }
    const imageSample = checkZh ? imagePromptZh : imagePromptEn;
    const elementHits = [
      IMAGE_SHOT_SIZE_PATTERN.test(imageSample),
      IMAGE_LIGHTING_PATTERN.test(imageSample),
      IMAGE_COMPOSITION_PATTERN.test(imageSample),
      IMAGE_COLOR_PATTERN.test(imageSample),
    ].filter(Boolean).length;
    if (elementHits < IMAGE_PROMPT_MIN_ELEMENTS) {
      issues.push({
        code: 'IMAGE_PROMPT_LACKS_ELEMENTS',
        // 关键词表判「要素是否齐备」属于语义判断，可能误判，因此只提示不阻断；
        // 它仍会进入定向修复通道，由模型据此补全。
        severity: 'warning',
        plannedShotId: shot.id,
        field: checkZh ? 'imagePromptZh' : 'imagePrompt',
        message: `首帧提示词只写到 ${elementHits}/4 类要素（景别机位、光线、构图景深、色彩影调），至少需要 ${IMAGE_PROMPT_MIN_ELEMENTS} 类`,
      });
    }
    if (IMAGE_PROCESS_PATTERN.test(imageSample)) {
      issues.push({
        code: 'IMAGE_PROMPT_NOT_STATIC',
        severity: 'warning',
        plannedShotId: shot.id,
        field: checkZh ? 'imagePromptZh' : 'imagePrompt',
        message: '首帧提示词出现动作推进措辞；首帧只描述快门按下的那一瞬间，过程应写入 videoPrompt',
      });
    }
    // ===== 尾帧提示词（endFramePrompt）=====
    const endFrameZh = (prompt.endFramePromptZh || '').trim();
    const endFrameEn = (prompt.endFramePrompt || '').trim();
    const hasEndFramePrompt = Boolean(endFrameZh || endFrameEn);
    if (shot.needsEndFrame && !hasEndFramePrompt) {
      issues.push({ code: 'END_FRAME_PROMPT_MISSING', severity: 'error', plannedShotId: shot.id, message: '需要尾帧但缺少尾帧提示词' });
    }
    if (!shot.needsEndFrame && hasEndFramePrompt) {
      // 生成链路只在 needsEndFrame 为 true 时取用尾帧；多写的字段不会被使用，
      // 但会让"这个镜头到底要不要尾帧"这件事在数据里变得含糊。
      issues.push({
        code: 'END_FRAME_PROMPT_UNEXPECTED',
        severity: 'info',
        plannedShotId: shot.id,
        field: 'endFramePromptZh',
        message: '该镜头 needsEndFrame 为 false，不应输出尾帧提示词',
      });
    }
    if (shot.needsEndFrame && hasEndFramePrompt) {
      const endTooShort = (checkZh && endFrameZh.length < END_FRAME_PROMPT_MIN_ZH)
        || (checkEn && endFrameEn.length < END_FRAME_PROMPT_MIN_EN);
      if (endTooShort) {
        issues.push({
          code: 'END_FRAME_PROMPT_TOO_SHORT',
          severity: 'error',
          plannedShotId: shot.id,
          field: checkZh ? 'endFramePromptZh' : 'endFramePrompt',
          message: `尾帧提示词过短（中文 ${endFrameZh.length} 字 / 英文 ${endFrameEn.length} 字符），`
            + '尾帧与首帧同标准，必须是包含景别、光线、构图、色彩的完整画面描述',
        });
      }
      if ((checkZh && IMAGE_VAGUE_PATTERN.test(endFrameZh)) || (checkEn && IMAGE_VAGUE_PATTERN.test(endFrameEn))) {
        issues.push({
          code: 'END_FRAME_PROMPT_VAGUE',
          severity: 'warning',
          plannedShotId: shot.id,
          field: checkZh ? 'endFramePromptZh' : 'endFramePrompt',
          message: '尾帧提示词包含"电影感/高清/专业摄影"等空泛词，必须替换为具体的可见画面描述',
        });
      }
      const endSample = checkZh ? endFrameZh : endFrameEn;
      const endFrameElementHits = [
        IMAGE_SHOT_SIZE_PATTERN.test(endSample),
        IMAGE_LIGHTING_PATTERN.test(endSample),
        IMAGE_COMPOSITION_PATTERN.test(endSample),
        IMAGE_COLOR_PATTERN.test(endSample),
      ].filter(Boolean).length;
      if (endFrameElementHits < END_FRAME_MIN_ELEMENTS) {
        issues.push({
          code: 'END_FRAME_LACKS_ELEMENTS',
          severity: 'warning',
          plannedShotId: shot.id,
          field: checkZh ? 'endFramePromptZh' : 'endFramePrompt',
          message: `尾帧提示词只写到 ${endFrameElementHits}/4 类要素（景别机位、光线、构图景深、色彩影调），至少需要 ${END_FRAME_MIN_ELEMENTS} 类`,
        });
      }
      if (IMAGE_PROCESS_PATTERN.test(endSample)) {
        issues.push({
          code: 'END_FRAME_NOT_STATIC',
          severity: 'warning',
          plannedShotId: shot.id,
          field: checkZh ? 'endFramePromptZh' : 'endFramePrompt',
          message: '尾帧提示词出现动作推进措辞；尾帧描述的是动作结束那一刻的定格，过程应写入 videoPrompt',
        });
      }
    }
    const timeline = prompt.promptSections.actionTimeline;
    const ranges = timeline.map(item => parseTimelineRange(item.range));
    if (ranges.some(range => !range)) {
      issues.push({
        code: 'VIDEO_PROMPT_TIMELINE_INVALID', severity: 'error', plannedShotId: shot.id,
        field: 'promptSections.actionTimeline',
        message: '动作时间线必须使用如 0-4s 或 4-8 秒的连续时间范围',
      });
    } else if (ranges.length > 0) {
      const timelineChain = extractTimelineChain(ranges as TimelineRange[], shot.duration);
      if (!coversWholeShot(timelineChain, shot.duration)) {
        issues.push({
          code: 'VIDEO_PROMPT_TIMELINE_INCOMPLETE', severity: 'error', plannedShotId: shot.id,
          field: 'promptSections.actionTimeline',
          message: '动作时间线必须从 0 秒连续覆盖到镜头结束，不能跳段或重叠',
        });
      } else if (shot.duration > 12 && timelineChain.length < buildDefaultTimelineRanges(shot.duration).length) {
        issues.push({
          code: 'VIDEO_PROMPT_TIMELINE_TOO_COARSE', severity: 'error', plannedShotId: shot.id,
          field: 'promptSections.actionTimeline',
          message: '超过 8 秒的镜头必须按动作阶段拆分为多个连续时间段',
        });
      }
    }
    const renderedTimelines = [
      ...(checkZh ? [{ field: 'videoPromptZh', label: '中文', ranges: parseInlineTimelineRanges(prompt.videoPromptZh) }] : []),
      ...(checkEn ? [{ field: 'videoPrompt', label: '英文', ranges: parseInlineTimelineRanges(prompt.videoPrompt) }] : []),
    ];
    for (const renderedTimeline of renderedTimelines) {
      // 成片提示词是自由文本，这里只对「从 0 秒接续出的那条链」判定；
      // 且严重度降为 warning：自由文本上的正则判语义不可靠，不该具备阻断能力
      // （权威约束是上面那个结构化 actionTimeline 字段）。
      const chain = extractTimelineChain(renderedTimeline.ranges, shot.duration);
      if (renderedTimeline.ranges.length === 0) {
        issues.push({
          code: 'VIDEO_PROMPT_RENDERED_TIMELINE_INVALID', severity: 'warning', plannedShotId: shot.id,
          field: renderedTimeline.field,
          message: `${renderedTimeline.label}视频提示词必须直接写出动作时间线`,
        });
      } else if (!coversWholeShot(chain, shot.duration)) {
        issues.push({
          code: 'VIDEO_PROMPT_RENDERED_TIMELINE_INCOMPLETE', severity: 'warning', plannedShotId: shot.id,
          field: renderedTimeline.field,
          message: `${renderedTimeline.label}视频提示词的时间线必须从 0 秒连续覆盖到镜头结束，不能跳段或重叠`,
        });
      } else if (shot.duration > 12 && chain.length < buildDefaultTimelineRanges(shot.duration).length) {
        issues.push({
          code: 'VIDEO_PROMPT_RENDERED_TIMELINE_TOO_COARSE', severity: 'warning', plannedShotId: shot.id,
          field: renderedTimeline.field,
          message: `${renderedTimeline.label}视频提示词超过 8 秒时必须按动作阶段拆分`,
        });
      }
    }
    if (shot.duration < 3 && (shot.dialogue || '').length > 18) {
      issues.push({ code: 'DURATION_TOO_SHORT', severity: 'warning', plannedShotId: shot.id, field: 'duration', message: '对白长度与镜头时长可能不匹配' });
    }
  }
  const score = Math.max(0, 100 - issues.filter(issue => issue.severity === 'error').length * 15 - issues.filter(issue => issue.severity === 'warning').length * 5);
  return { passed: !issues.some(issue => issue.severity === 'error'), score, issues, autoFixes: [] };
}
