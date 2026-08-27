import { describe, expect, it } from 'vitest';
import { parseSynopsisBatchResponse } from '@/lib/script/full-script-service';

const batch = [
  { index: 1, title: '第一集', contentSummary: '主角发现线索。' },
  { index: 2, title: '第二集', contentSummary: '主角追查线索。' },
];

describe('synopsis batch response parsing', () => {
  it('parses fenced JSON with numeric synopsis keys', () => {
    const result = parseSynopsisBatchResponse(`说明文字\n\`\`\`json
{"synopses":{"1":{"synopsis":"发现线索并决定追查。","keyEvents":["发现线索"]},"2":{"synopsis":"沿线索追查。","keyEvents":["追查"]}}}
\`\`\`` , batch);

    expect(result.get('1')?.synopsis).toBe('发现线索并决定追查。');
    expect(result.get('2')?.keyEvents).toEqual(['追查']);
  });

  it('accepts the common episode array response shape', () => {
    const result = parseSynopsisBatchResponse(JSON.stringify({ episodes: [
      { episodeIndex: 1, synopsis: '发现线索。', keyEvents: ['发现'] },
      { index: 2, synopsis: '继续追查。', keyEvents: ['追查'] },
    ] }), batch);

    expect([...result.keys()]).toEqual(['1', '2']);
  });

  it('normalizes Chinese episode labels returned by the model', () => {
    const result = parseSynopsisBatchResponse(JSON.stringify({ synopses: {
      '第1集': { synopsis: '发现线索。', keyEvents: ['发现'] },
    } }), batch);

    expect(result.get('1')?.synopsis).toBe('发现线索。');
  });

  it('returns no result for an unrelated or empty response', () => {
    expect(parseSynopsisBatchResponse('{"synopses":{"9":{"synopsis":"错误集数"}}}', batch).size).toBe(0);
    expect(parseSynopsisBatchResponse('模型没有返回 JSON', batch).size).toBe(0);
  });
});
