import { describe, expect, it } from 'vitest';
import { splitDraftForPreview } from '@/components/panels/script/novel-script-dialog';

describe('novel screenplay preview', () => {
  it('uses the complete screenplay when a planning summary has the same episode number', () => {
    const content = `
第13集：秦婶受到怨魂影响，矿泉水瓶里渗出血水。

第13集
1-1 夜 内 七婆老宅
人物：孔雨绵、秦婶
△孔雨绵后退，秦婶从破窗爬入。
孔雨绵：你是谁？
1-2 夜 内 偏房
人物：孔雨绵、广泽
△广泽推门而入。
广泽：快走。
`;

    const episodes = splitDraftForPreview(content);
    expect(episodes.filter((episode) => episode.index === 13)).toHaveLength(1);
    expect(episodes.find((episode) => episode.index === 13)?.content).toContain('1-1 夜 内 七婆老宅');
  });
});
