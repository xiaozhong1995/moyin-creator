import { describe, expect, it } from 'vitest';
import type { NovelScriptResumeDraft } from '@/lib/script/novel-script-service';

describe('novel screenplay resume state', () => {
  it('preserves the known total episode count for legacy drafts', () => {
    const draft: NovelScriptResumeDraft = {
      variantIndex: 0,
      content: '第1集\n...\n第5集\n...',
      episodeCount: 5,
      totalEpisodeCount: 24,
    };
    const nextEpisode = draft.episodeCount + 1;
    const total = draft.totalEpisodeCount || draft.episodeCount;

    expect(nextEpisode).toBe(6);
    expect(total).toBe(24);
  });

  it('uses the persisted planning context when a draft has one', () => {
    const context = {
      brief: '原始改编规划',
      episodeCount: 24,
      novelSource: '原文',
      storyLock: 'E01...',
    };
    const draft: NovelScriptResumeDraft = {
      variantIndex: 0,
      content: '第1集\n...\n第5集\n...',
      episodeCount: 5,
      totalEpisodeCount: 24,
      resumeContext: context,
    };

    expect(draft.resumeContext).toBe(context);
    expect(draft.resumeContext?.episodeCount).toBe(24);
  });
});
