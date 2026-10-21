import { describe, it, expect } from 'vitest';
import {
  deriveReviewStatus,
  buildReviewEnvelope,
  normalizeMediaReviewEnvelope,
  toEnvelopeStatus,
  MediaReviewReportSchema,
  MediaReviewEnvelopeSchema,
  MEDIA_REVIEW_PROTOCOL_VERSION,
  type MediaReviewIssue,
  type MediaReviewMeta,
  type MediaReviewReport,
} from '../contracts';

const issue = (patch?: Partial<MediaReviewIssue>): MediaReviewIssue => ({
  code: 'C1',
  dimension: 'composition',
  severity: 'warning',
  message: '主体偏右',
  evidence: '画面主体位于右侧三分之一处',
  confidence: 0.9,
  suggestedFix: '把主体移到视觉中心偏左',
  ...patch,
});

const meta = (patch?: Partial<MediaReviewMeta>): MediaReviewMeta => ({
  schemaVersion: MEDIA_REVIEW_PROTOCOL_VERSION,
  reviewId: 'rev_1',
  projectId: 'proj_1',
  runId: 'run_1',
  taskId: 'task_1',
  sceneId: 7,
  target: 'first-frame',
  mediaSourceHash: 'mh_abc',
  promptSourceHash: 'ph_def',
  rubricRef: { id: 'artifact_quality_review', version: '1.0.0', contentHash: 'rh_1' },
  model: { feature: 'image_understanding', providerId: 'memefast', modelId: 'gemini-2.5-flash' },
  createdAt: 1000,
  ...patch,
});

const report = (patch?: Partial<MediaReviewReport>): MediaReviewReport => ({
  summary: '整体可用，构图有优化空间',
  passedChecks: ['角色一致性', '无文字水印'],
  strengths: ['光线自然'],
  issues: [],
  score: 85,
  status: 'passed',
  ...patch,
});

describe('MediaReviewReportSchema（报告合法性）', () => {
  it('合法报告通过（含通过项）', () => {
    expect(() => MediaReviewReportSchema.parse(report())).not.toThrow();
  });

  it('issues 为空且 passedChecks 为空 → 拒绝（P1-7 验收 A6）', () => {
    expect(() => MediaReviewReportSchema.parse(report({ passedChecks: [], strengths: [] }))).toThrow(/passedChecks/);
  });

  it('issue 缺 evidence → 拒绝（证据强制）', () => {
    const bad = report({ issues: [issue({ evidence: '' })] });
    expect(() => MediaReviewReportSchema.parse(bad)).toThrow(/evidence/);
  });

  it('issue 缺 suggestedFix → 拒绝', () => {
    const bad = report({ issues: [issue({ suggestedFix: '' })] });
    expect(() => MediaReviewReportSchema.parse(bad)).toThrow(/suggestedFix/);
  });

  it('非法 dimension / 越界 score → 拒绝', () => {
    const badDim = report({ issues: [issue({ dimension: 'not-a-dimension' as never })] });
    expect(() => MediaReviewReportSchema.parse(badDim)).toThrow();
    expect(() => MediaReviewReportSchema.parse(report({ score: 101 }))).toThrow();
  });
});

describe('deriveReviewStatus（状态推导，P1-7 验收 A5）', () => {
  it('含 error → blocked', () => {
    expect(deriveReviewStatus([issue({ severity: 'info' }), issue({ severity: 'error' })])).toBe('blocked');
  });

  it('含 warning（无 error）→ warning', () => {
    expect(deriveReviewStatus([issue({ severity: 'info' }), issue({ severity: 'warning' })])).toBe('warning');
  });

  it('仅 info 或空 → passed', () => {
    expect(deriveReviewStatus([issue({ severity: 'info' })])).toBe('passed');
    expect(deriveReviewStatus([])).toBe('passed');
  });
});

describe('buildReviewEnvelope（本地推导 + 覆盖模型自报）', () => {
  it('模型自报 passed 但 issues 含 error → 落库 blocked + REVIEW_STATUS_OVERRIDDEN（A5）', () => {
    const envelope = buildReviewEnvelope({
      meta: meta(),
      report: report({ status: 'passed', issues: [issue({ severity: 'error' })] }),
    });
    expect(envelope.status).toBe('blocked');
    expect(envelope.report.status).toBe('blocked');
    expect(envelope.warnings.some(w => w.code === 'REVIEW_STATUS_OVERRIDDEN')).toBe(true);
  });

  it('模型自报与推导一致 → 无覆盖 warning', () => {
    const envelope = buildReviewEnvelope({ meta: meta(), report: report({ status: 'passed' }) });
    expect(envelope.status).toBe('validated');
    expect(envelope.warnings.some(w => w.code === 'REVIEW_STATUS_OVERRIDDEN')).toBe(false);
  });

  it('envelope 通过整体 schema 校验', () => {
    const envelope = buildReviewEnvelope({ meta: meta(), report: report({ issues: [issue()] }) });
    expect(() => MediaReviewEnvelopeSchema.parse(envelope)).not.toThrow();
  });
});

describe('normalizeMediaReviewEnvelope（本地元数据覆盖回显）', () => {
  it('模型回显与本地一致 → 无 normalizedFields', () => {
    const { envelope, normalizedFields } = normalizeMediaReviewEnvelope(
      { meta: { ...meta(), reviewId: 'rev_1' }, report: report() },
      meta(),
    );
    expect(normalizedFields).toEqual([]);
    expect(envelope.warnings.some(w => w.code === 'MODEL_METADATA_NORMALIZED')).toBe(false);
  });

  it('模型回显 reviewId 与本地不一致 → 以本地为准并记录（MODEL_METADATA_NORMALIZED）', () => {
    const local = meta();
    const { envelope, normalizedFields } = normalizeMediaReviewEnvelope(
      { meta: { ...meta(), reviewId: 'rev_echoed_wrong' }, report: report() },
      local,
    );
    expect(normalizedFields).toContain('reviewId');
    expect(envelope.meta.reviewId).toBe('rev_1'); // 本地为准
    expect(envelope.warnings.some(w => w.code === 'MODEL_METADATA_NORMALIZED')).toBe(true);
  });

  it('模型回显 sceneId 类型不同（字符串 vs 数字）也判定为不一致', () => {
    const { normalizedFields } = normalizeMediaReviewEnvelope(
      { meta: { ...meta(), sceneId: '7' as never }, report: report() },
      meta(),
    );
    expect(normalizedFields).toContain('sceneId');
  });

  it('报告不合法 → 抛错，不猜字段', () => {
    expect(() => normalizeMediaReviewEnvelope(
      { meta: meta(), report: { ...report(), issues: [{ bad: true }] } },
      meta(),
    )).toThrow();
  });
});

describe('toEnvelopeStatus（报告状态 → 产物生命周期状态）', () => {
  it('映射正确', () => {
    expect(toEnvelopeStatus('blocked')).toBe('blocked');
    expect(toEnvelopeStatus('warning')).toBe('warning');
    expect(toEnvelopeStatus('passed')).toBe('validated');
  });
});
