import assert from 'node:assert/strict';
import test from 'node:test';
import { parseEpisodes } from '../../src/lib/script/episode-parser.ts';

test('ignores episode terminators and scene headers disguised as episode titles', () => {
  const episodes = parseEpisodes(`
第1集：镇棺童
1-1 夜 内 灵堂
△ 女主抬头。

第2集：《鹅卵石》
2-1 日 外 村口
△ 两人对视。
第2集：完)

第3集：1-1 夜 内 灵堂
△ 这是第3集正文。
第4集：真正的标题
4-1 日 外 码头
`);

  assert.deepEqual(episodes.map((episode) => episode.episodeIndex), [1, 2, 3, 4]);
  assert.deepEqual(episodes.map((episode) => episode.title), [
    '第1集：镇棺童',
    '第2集：《鹅卵石》',
    '第3集',
    '第4集：真正的标题',
  ]);
  assert.equal(episodes[1].rawContent.includes('第2集：完)'), true);
  assert.equal(episodes[2].rawContent.includes('1-1 夜 内 灵堂'), true);
});

test('keeps ordinary episode headings with markdown formatting', () => {
  const episodes = parseEpisodes('**第十二集：自救无罪**\n12-1 夜 内 审讯室\n△ 门打开。');
  assert.equal(episodes.length, 1);
  assert.equal(episodes[0].episodeIndex, 12);
  assert.equal(episodes[0].title, '第12集：自救无罪');
});
