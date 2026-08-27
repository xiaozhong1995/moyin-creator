import { afterEach, describe, expect, it, vi } from 'vitest';
import { callFeatureAPI } from '@/lib/ai/feature-router';
import { processBatched, sanitizeBatchDiagnosticText, type BatchDiagnostic } from '@/lib/ai/batch-processor';

vi.mock('@/lib/ai/feature-router', () => ({
  callFeatureAPI: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('batch processor diagnostics', () => {
  it('redacts credentials and caps response previews', () => {
    const diagnostic: BatchDiagnostic = {
      batchIndex: 1,
      itemLabels: ['第1集', '第2集'],
      attempts: 3,
      stage: 'response-parse',
      code: 'INVALID_JSON',
      message: 'Unexpected token',
      responsePreview: 'Authorization: Bearer secret-token\n' + 'x'.repeat(5000),
    };

    const safe = sanitizeBatchDiagnosticText(diagnostic);
    expect(safe).toMatchObject({
      batchIndex: 1,
      itemLabels: ['第1集', '第2集'],
      attempts: 3,
      stage: 'response-parse',
      code: 'INVALID_JSON',
    });
    expect(safe.responsePreview).not.toContain('secret-token');
    expect(safe.responsePreview!.length).toBeLessThanOrEqual(1200);
  });

  it('keeps the diagnostic stage explicit when a batch has no usable result', () => {
    const safe = sanitizeBatchDiagnosticText({
      batchIndex: 0,
      itemLabels: ['第3集'],
      attempts: 1,
      stage: 'empty-result',
      code: 'EMPTY_BATCH_RESULT',
      message: 'AI 未返回可用结果',
    });

    expect(safe.stage).toBe('empty-result');
    expect(safe.code).toBe('EMPTY_BATCH_RESULT');
  });

  it('returns an empty-result diagnostic after the batch retries are exhausted', async () => {
    vi.useFakeTimers();
    vi.mocked(callFeatureAPI).mockResolvedValue('模型没有返回可解析的大纲');

    const promise = processBatched({
      items: [{ index: 3 }],
      feature: 'script_analysis',
      buildPrompts: () => ({ system: 'system', user: 'user' }),
      parseResult: () => new Map<string, string>(),
      describeItem: item => `第${item.index}集`,
    });

    await vi.advanceTimersByTimeAsync(9000);
    const result = await promise;

    expect(result.failedBatches).toBe(1);
    expect(result.diagnostics).toMatchObject([{
      batchIndex: 0,
      itemLabels: ['第3集'],
      attempts: 3,
      stage: 'empty-result',
      code: 'EMPTY_BATCH_RESULT',
    }]);
    expect(vi.mocked(callFeatureAPI)).toHaveBeenCalledTimes(3);
  });

  it('classifies a length-truncated provider response as a token budget failure', async () => {
    const error = Object.assign(
      new Error('Empty response from API (finish_reason: length)'),
      { code: 'OUTPUT_TRUNCATED' },
    );
    vi.mocked(callFeatureAPI).mockRejectedValue(error);

    const result = await processBatched({
      items: [{ index: 4 }],
      feature: 'script_analysis',
      buildPrompts: () => ({ system: 'system', user: 'user' }),
      parseResult: () => new Map<string, string>(),
      describeItem: item => `第${item.index}集`,
    });

    expect(result.diagnostics).toMatchObject([{
      attempts: 1,
      stage: 'token-budget',
      code: 'OUTPUT_TRUNCATED',
    }]);
    expect(vi.mocked(callFeatureAPI)).toHaveBeenCalledTimes(1);
  });
});
