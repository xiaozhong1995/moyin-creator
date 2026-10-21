import { z } from 'zod';
import { getPlanningSkill } from '@/lib/skills/builtin';
import { type ArtifactMeta, type PromptBundleSet, type QualityReview, type ShotPlan } from './contracts';
import { callStructured } from './structured-call';

const DELIVERED_PROMPT_REVIEW_INSTRUCTIONS = `
逐镜审核实际交付的提示词。这里有**三类**成片输入，各自独立判定；同时必须把本次输入中的 shots 作为一场连续序列检查跨镜头重复：相邻镜头若剧情信息、动作阶段、视角和情绪均无实质新增，报告一个可定位到后镜 plannedShotId 的 error，问题码使用 VIDEO_PROMPT_DELIVERED_REDUNDANT_SHOT，field 使用 videoPromptZh。不要仅因同场景/同角色而判重复；关键反应、揭示或转折应保留。

A. 首帧：imagePromptZh 与 imagePrompt 会被直接交给文生图/图生图模型。逐条检查是否写全七类要素——① 景别与机位 ② 主体定格（外观锚定 + 该瞬间姿态表情）③ 光线（方向/硬柔/光源/明暗对比）④ 构图与景深 ⑤ 环境与道具 ⑥ 色彩与影调 ⑦ 风格锚定。检查是否只描述一个瞬间（出现动作推进即为缺陷）、是否用"电影感/高清/专业摄影"等空泛词替代具体画面、中文与英文是否同等完整、是否与同镜的 shotSize/cameraAngle/startState 冲突。问题码以 IMAGE_PROMPT_DELIVERED_ 开头，field 写 imagePrompt 或 imagePromptZh。

B. 视频：videoPromptZh 和 videoPrompt 是唯一成片输入。
审核每个镜头是否保持同一连续时刻和同一动作，不新增剧情或跳切；时间线的段数由创作需要决定，持续动作可只用一个完整时间段，不能强制均分。检查实际提示词是否清楚写出与镜头时长相称的动作发展、可见的主体/环境/镜头动态和与画面同步的声音。允许无人物、静态环境或无可辨识声音，但必须在实际提示词中清楚说明且符合镜头计划。
只有能指出具体 videoPromptZh 或 videoPrompt 缺陷时才能报告 error；以 VIDEO_PROMPT_DELIVERED_ 开头命名提示词问题。

C. 尾帧：needsEndFrame 为 true 的镜头，endFramePromptZh 与 endFramePrompt 会被交给图像模型生成尾帧图，下游视频模型的首尾帧模式正是拿这张图当尾帧输入。逐条检查：① 是否与同镜的 endState **一致** —— 必须先逐字引用 endState 原文，再判断尾帧是否呈现了动作走完之后的那一刻（姿态、位置、朝向、表情、手持道具、环境变化）；② 是否只是首帧的同义改写（换几个形容词复述首帧、状态没有变化即为缺陷）；③ 是否写成了过程或中间态（"正在走过去""刚刚转身"）；④ 是否同样写全七类要素、中英双语是否同等完整；⑤ 是否与首帧保持连续性（同一角色可见外观、同一场景空间与道具、同一光线方向与色温）。问题码以 END_FRAME_PROMPT_DELIVERED_ 开头，field 写 endFramePrompt 或 endFramePromptZh。若某镜 needsEndFrame 为 false，它就不应该有尾帧提示词——存在即为缺陷。

D. 全段通用（A、B、C 都必须遵守）：
- 判定"提示词与镜头计划是否一致"时，必须**先逐字引用计划字段的完整原文**（尤其 ambientSound / soundEffect / dialogue / startState / endState），再与提示词比对；严禁截断或概括字段值后再判定。例如计划里写的是 "Silence, distant wind or crackling candle."，提示词写"无可辨识的环境声，只有远处风声与烛火噼啪"就是**一致**，不得判为冲突。
- 这是逐镜审核：**每一条 issue 都必须写入 plannedShotId**，且该 id 必须是本次输入中真实存在的镜头 id；同时写入对应 field。无法定位到具体镜头的问题不要输出。
- 问题码必须与 field 所属语言面一致：首帧问题用 IMAGE_PROMPT_DELIVERED_ 前缀，视频问题用 VIDEO_PROMPT_DELIVERED_ 前缀，尾帧问题用 END_FRAME_PROMPT_DELIVERED_ 前缀。
- 尾帧与 endState 不一致、写成首帧同义改写、写成过程，都属于 error；措辞偏好类意见用 warning。
- issues 为空时必须返回 passed:true；有 error 时必须返回 passed:false。autoFixes 必须为空数组。不要改写候选提示词，不要基于输入之外的事实推断缺陷。`;

function createDeliveredPromptPayload(shots: ShotPlan, prompts: PromptBundleSet) {
  return {
    shots: shots.shots.map(shot => ({
      id: shot.id,
      order: shot.order,
      beatId: shot.beatId,
      duration: shot.duration,
      shotPurpose: shot.shotPurpose,
      narrativeFunction: shot.narrativeFunction,
      sourceText: shot.sourceText,
      action: shot.action,
      visualDescription: shot.visualDescription,
      cameraMovement: shot.cameraMovement,
      startState: shot.startState,
      endState: shot.endState,
      needsEndFrame: shot.needsEndFrame,
      dialogue: shot.dialogue,
      ambientSound: shot.ambientSound,
      soundEffect: shot.soundEffect,
    })),
    prompts: prompts.bundles.map(prompt => {
      const planned = shots.shots.find(shot => shot.id === prompt.plannedShotId);
      return {
        plannedShotId: prompt.plannedShotId,
        imagePromptZh: prompt.imagePromptZh,
        imagePrompt: prompt.imagePrompt,
        videoPromptZh: prompt.videoPromptZh,
        videoPrompt: prompt.videoPrompt,
        // 尾帧提示词此前**根本没有进入质检输入**：模型看不到它，自然也就无从判它是否
        // 体现了 endState。这里把两个字段一并交给质检，并在 needsEndFrame 为 false 时
        // 明确给出标记，让"多写了尾帧"也能被判出来。
        needsEndFrame: planned?.needsEndFrame ?? false,
        endFramePromptZh: prompt.endFramePromptZh ?? null,
        endFramePrompt: prompt.endFramePrompt ?? null,
      };
    }),
  };
}

function createSemanticPromptReviewSchema(shots: ShotPlan) {
  const knownShotIds = new Set(shots.shots.map(shot => shot.id));
  return z.object({
    passed: z.boolean(),
    score: z.number().min(0).max(100),
    issues: z.array(z.object({
      code: z.string().regex(/^(VIDEO|IMAGE|END_FRAME)_PROMPT_DELIVERED_/),
      severity: z.enum(['info', 'warning', 'error']),
      // 与共享契约 QualityReviewSchema 保持一致：允许"整轮级"问题不带 plannedShotId。
      // 之前这里强制必填，模型一旦输出一条无法定位到镜头的观察，整轮规划就会被判失败。
      plannedShotId: z.string().refine(id => knownShotIds.has(id), '未知的 plannedShotId').optional(),
      field: z.enum(['videoPrompt', 'videoPromptZh', 'imagePrompt', 'imagePromptZh', 'endFramePrompt', 'endFramePromptZh']).optional(),
      message: z.string(),
    })),
    autoFixes: z.array(z.never()).max(0),
  }).refine(
    review => review.passed === !review.issues.some(issue => issue.severity === 'error'),
    'passed 必须与 error 审核项一致',
  );
}

export async function reviewPromptSemantics(input: {
  projectId: string;
  shots: ShotPlan;
  prompts: PromptBundleSet;
  metadata: ArtifactMeta;
  signal?: AbortSignal;
}): Promise<QualityReview> {
  const skill = await getPlanningSkill('quality_review', input.projectId);
  const semanticSystemPrompt = `${skill.content}\n${DELIVERED_PROMPT_REVIEW_INSTRUCTIONS}\nReturn an ArtifactEnvelope with data matching quality-review.`;
  const reviewInput = JSON.stringify({
    meta: input.metadata,
    payload: createDeliveredPromptPayload(input.shots, input.prompts),
    reviewScope: {
      issueCodePrefixes: ['VIDEO_PROMPT_DELIVERED_', 'IMAGE_PROMPT_DELIVERED_', 'END_FRAME_PROMPT_DELIVERED_'],
      sequenceReview: 'Compare all shots in order and report materially redundant adjacent shots against the later shot id.',
    },
  });
  const result = await callStructured({
    systemPrompt: semanticSystemPrompt,
    userPrompt: reviewInput,
    repairContext: reviewInput,
    repairSystemPrompt: semanticSystemPrompt,
    schema: createSemanticPromptReviewSchema(input.shots),
    metadata: input.metadata,
    options: { maxTokens: 5000 },
    signal: input.signal,
  });
  return result.data;
}

export function mergeQualityReviews(...reviews: QualityReview[]): QualityReview {
  const issues = reviews.flatMap(review => review.issues);
  return {
    passed: !issues.some(issue => issue.severity === 'error'),
    score: reviews.length ? Math.round(reviews.reduce((sum, review) => sum + review.score, 0) / reviews.length) : 0,
    issues,
    autoFixes: reviews.flatMap(review => review.autoFixes),
  };
}
