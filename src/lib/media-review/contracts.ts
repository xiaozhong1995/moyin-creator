/**
 * P1-7 成品质量审查 —— 协议层骨架实现（moyin.media-review.v1）
 *
 * 设计规格：docs/fusion-design/p1-7-artifact-quality-review.md（§3.2）
 *
 * 本文件定义独立协议 `moyin.media-review.v1` 的 zod schema、类型与派生函数。
 * 与 `moyin.story-planning.v1`（src/lib/story-planning/contracts.ts）完全隔离：
 * 冻结协议的 ArtifactMetaSchema.model.feature 是 z.literal('script_analysis')，
 * 成品审查必须用 'image_understanding'，因此本协议独立成族（P1-7 §3.1）。
 *
 * 派生函数：
 *   - deriveReviewStatus：由 issues 推导报告状态，禁止模型自行决定（P1-7 §3.2 / 验收 A5）
 *   - buildReviewEnvelope：组装产物信封，状态一律由本地推导，模型自报不一致记 warning
 *   - normalizeMediaReviewEnvelope：本地元数据覆盖模型回显，差异记录 MODEL_METADATA_NORMALIZED
 *
 * 集成点（按设计文档在正式实施时接入）：
 *   - src/lib/media-review/vision-call.ts / review-service.ts / rubric.ts / input-hash.ts
 *   - SplitScene.mediaReview 可选字段（director-store.ts）
 *   - skill-templates/artifact_quality_review.md（rubric Skill）
 */

import { z } from 'zod';

export const MEDIA_REVIEW_PROTOCOL_VERSION = 'moyin.media-review.v1' as const;

// ==================== 基础枚举 ====================

export const MediaReviewTargetSchema = z.enum(['first-frame', 'end-frame', 'video']);

/** 报告级状态（写入 SplitScene.mediaReview.status） */
export const MediaReviewStatusSchema = z.enum(['passed', 'warning', 'blocked']);

export const MediaReviewDimensionSchema = z.enum([
  'character-consistency',   // 角色一致性
  'frame-completeness',      // 首帧要素完整度（七类要素可见性）
  'plan-alignment',          // 与镜头计划一致（景别/机位/起始状态）
  'cross-shot-continuity',   // 与相邻镜的连续性（光向/色温/道具位置）
  'composition',             // 构图与视觉层级
  'color',                   // 色彩
  'lighting',                // 光线
  'artifact-contamination',  // 文字/水印/字幕等污染
  'other',
]);

export const MediaReviewSeveritySchema = z.enum(['info', 'warning', 'error']);

export const MediaReviewRegionSchema = z.enum([
  'top-left', 'top-center', 'top-right',
  'center-left', 'center', 'center-right',
  'bottom-left', 'bottom-center', 'bottom-right',
]);

// ==================== 元数据 ====================

export const MediaReviewMetaSchema = z.object({
  schemaVersion: z.literal(MEDIA_REVIEW_PROTOCOL_VERSION),
  reviewId: z.string().min(1),                 // rev_<uuid>
  projectId: z.string().min(1),
  runId: z.string().min(1),
  taskId: z.string().min(1),
  episodeIndex: z.number().int().positive().optional(),
  sceneId: z.number().int(),                   // SplitScene.id 是 number
  target: MediaReviewTargetSchema,
  /** 被审查媒体的内容哈希（input-hash.ts） */
  mediaSourceHash: z.string().min(1),
  /** 产出该媒体时所用提示词的哈希 */
  promptSourceHash: z.string().min(1),
  /** rubric（Skill）身份，用于幂等与过期判定 */
  rubricRef: z.object({ id: z.string().min(1), version: z.string().min(1), contentHash: z.string().min(1) }),
  model: z.object({
    feature: z.literal('image_understanding'),
    providerId: z.string().min(1),
    modelId: z.string().min(1),
  }),
  createdAt: z.number().int().nonnegative(),
});

// ==================== 报告 ====================

export const MediaReviewIssueSchema = z.object({
  code: z.string().min(1),
  dimension: MediaReviewDimensionSchema,
  severity: MediaReviewSeveritySchema,
  region: MediaReviewRegionSchema.optional(),
  /** 归一化坐标，尽力而为；缺失或非法时不渲染定位框 */
  bbox: z.object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().min(0).max(1),
    height: z.number().min(0).max(1),
  }).optional(),
  message: z.string().min(1),          // 中文，用户可读
  evidence: z.string().min(1),         // 必须引用画面中实际看到的内容
  confidence: z.number().min(0).max(1),
  suggestedFix: z.string().min(1),     // 可执行
});

export const MediaReviewReportSchema = z.object({
  summary: z.string().min(1),
  /** 明确列出通过的检查项；issues 为空时必须非空（P1-7 验收 A6） */
  passedChecks: z.array(z.string()),
  strengths: z.array(z.string()),
  issues: z.array(MediaReviewIssueSchema),
  score: z.number().min(0).max(100),
  status: MediaReviewStatusSchema,
}).superRefine((report, ctx) => {
  if (report.issues.length === 0 && report.passedChecks.length === 0) {
    ctx.addIssue({
      code: 'custom',
      message: '报告必须至少列出通过项或问题（issues 为空时 passedChecks 必须非空）',
    });
  }
});

// ==================== 产物信封 ====================

export const MediaReviewEnvelopeSchema = z.object({
  meta: MediaReviewMetaSchema,
  /** 产物生命周期状态（镜像 story-planning 的 ArtifactStatus 语义） */
  status: z.enum(['draft', 'validated', 'warning', 'blocked', 'superseded']),
  report: MediaReviewReportSchema,
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
});

// ==================== 类型导出 ====================

export type MediaReviewTarget = z.infer<typeof MediaReviewTargetSchema>;
export type MediaReviewStatus = z.infer<typeof MediaReviewStatusSchema>;
export type MediaReviewDimension = z.infer<typeof MediaReviewDimensionSchema>;
export type MediaReviewSeverity = z.infer<typeof MediaReviewSeveritySchema>;
export type MediaReviewRegion = z.infer<typeof MediaReviewRegionSchema>;
export type MediaReviewMeta = z.infer<typeof MediaReviewMetaSchema>;
export type MediaReviewIssue = z.infer<typeof MediaReviewIssueSchema>;
export type MediaReviewReport = z.infer<typeof MediaReviewReportSchema>;
export type MediaReviewEnvelope = z.infer<typeof MediaReviewEnvelopeSchema>;
export type MediaReviewEnvelopeStatus = MediaReviewEnvelope['status'];

// ==================== 派生函数 ====================

/**
 * 由 issues 推导报告状态，禁止模型自行决定。
 * 规则：存在 severity==='error' → 'blocked'；存在 'warning' → 'warning'；否则 'passed'。
 * （P1-7 §3.2；验收 A5：模型自报 passed 但含 error issue → 落库 blocked）
 */
export function deriveReviewStatus(issues: readonly MediaReviewIssue[]): MediaReviewStatus {
  if (issues.some(issue => issue.severity === 'error')) return 'blocked';
  if (issues.some(issue => issue.severity === 'warning')) return 'warning';
  return 'passed';
}

/** 报告状态 → 产物生命周期状态 */
export function toEnvelopeStatus(reviewStatus: MediaReviewStatus): MediaReviewEnvelopeStatus {
  switch (reviewStatus) {
    case 'blocked': return 'blocked';
    case 'warning': return 'warning';
    case 'passed': return 'validated';
  }
}

/**
 * 组装产物信封：状态一律由本地 deriveReviewStatus 推导。
 * 若模型自报的 report.status 与本地推导不一致，记录 REVIEW_STATUS_OVERRIDDEN，不采信模型。
 */
export function buildReviewEnvelope(input: {
  meta: MediaReviewMeta;
  report: MediaReviewReport;
  warnings?: Array<{ code: string; message: string }>;
}): MediaReviewEnvelope {
  const derived = deriveReviewStatus(input.report.issues);
  const warnings = [...(input.warnings ?? [])];
  if (input.report.status !== derived) {
    warnings.push({
      code: 'REVIEW_STATUS_OVERRIDDEN',
      message: `模型自报 ${input.report.status}，按本地规则推导为 ${derived}（issues 含更高级别问题）`,
    });
  }
  return {
    meta: input.meta,
    status: toEnvelopeStatus(derived),
    report: { ...input.report, status: derived },
    warnings,
  };
}

export interface NormalizeResult {
  envelope: MediaReviewEnvelope;
  /** 模型回显与本地不一致、被本地覆盖的元数据字段 */
  normalizedFields: string[];
}

/**
 * 解析并归一化模型返回的原始对象。
 * - 报告必须通过 MediaReviewReportSchema（不合法即抛错，不猜字段——与 story-planning 一致）；
 * - meta 一律以本地为准（模型只是回显）；差异记录 normalizedFields 并在 warnings 记 MODEL_METADATA_NORMALIZED；
 * - 状态经 buildReviewEnvelope 推导。
 */
export function normalizeMediaReviewEnvelope(raw: unknown, localMeta: MediaReviewMeta): NormalizeResult {
  if (!raw || typeof raw !== 'object' || !('report' in (raw as object))) {
    throw new Error('MEDIA_REVIEW_OUTPUT_INVALID: 模型返回缺少 report 字段');
  }
  const report = MediaReviewReportSchema.parse((raw as { report: unknown }).report);
  const normalizedFields: string[] = [];

  if (raw && typeof raw === 'object') {
    const echoed = (raw as { meta?: Record<string, unknown> }).meta;
    if (echoed) {
      for (const field of ['reviewId', 'projectId', 'runId', 'taskId', 'sceneId', 'target', 'mediaSourceHash', 'promptSourceHash'] as const) {
        if (JSON.stringify(echoed[field]) !== JSON.stringify(localMeta[field])) {
          normalizedFields.push(field);
        }
      }
    }
  }

  const warnings: Array<{ code: string; message: string }> = [];
  if (normalizedFields.length > 0) {
    warnings.push({
      code: 'MODEL_METADATA_NORMALIZED',
      message: `模型回显元数据与本地不一致，已以本地为准：${normalizedFields.join(', ')}`,
    });
  }

  return { envelope: buildReviewEnvelope({ meta: localMeta, report, warnings }), normalizedFields };
}
