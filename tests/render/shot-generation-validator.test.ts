import assert from 'node:assert/strict';
import test from 'node:test';
import { buildShotValidationFeedback, validateAIGeneratedShots } from '../../src/lib/script/shot-generation-validator.ts';

const validShot = (duration: number) => ({
  duration,
  actionSummary: '孔雨绵抬头看向棺材',
  visualDescription: '灵堂中孔雨绵抬头看向棺材，香火在冷空气中摇曳。',
  characters: ['孔雨绵'],
});

test('accepts AI-selected durations from 4 to 15 seconds without rewriting them', () => {
  const result = validateAIGeneratedShots([validShot(4), validShot(8), validShot(15)], { requireVisualDescription: true });
  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, []);
});

test('rejects out-of-range or incomplete AI shots', () => {
  const result = validateAIGeneratedShots([
    validShot(3),
    validShot(16),
    { duration: 8, characters: [] },
  ], { requireVisualDescription: true });
  assert.equal(result.valid, false);
  assert.match(result.errors.join('\n'), /必须在 4-15 秒内/);
  assert.match(result.errors.join('\n'), /缺少 actionSummary/);
  assert.match(buildShotValidationFeedback(result.errors), /重新输出整集全部最终分镜/);
});

test('rejects a complex scene when the AI omits screenplay beats or collapses it into one shot', () => {
  const coverage = {
    beatsByScene: {
      scene_1: [
        { id: 's1b1', type: 'action' as const, text: '父亲来电' },
        { id: 's1b2', type: 'dialogue' as const, text: '孔雨绵：爸' },
        { id: 's1b3', type: 'action' as const, text: '孔雨绵情绪崩溃' },
      ],
    },
    minShotsByScene: { scene_1: 2 },
  };
  const result = validateAIGeneratedShots([
    {
      sceneId: 'scene_1',
      beatIds: ['s1b1'],
      duration: 15,
      actionSummary: '电话场景',
      visualDescription: '室内中景',
      characters: ['孔雨绵'],
    },
  ], { requireVisualDescription: true, coverage });
  assert.equal(result.valid, false);
  assert.match(result.errors.join('\n'), /镜头数量不足/);
  assert.match(result.errors.join('\n'), /遗漏原剧情节拍/);
});

test('accepts multiple AI-organized shots that cover all beats', () => {
  const coverage = {
    beatsByScene: {
      scene_1: [
        { id: 's1b1', type: 'action' as const, text: '建立' },
        { id: 's1b2', type: 'dialogue' as const, text: '对白' },
      ],
    },
    minShotsByScene: { scene_1: 2 },
  };
  const result = validateAIGeneratedShots([
    { sceneId: 'scene_1', beatIds: ['s1b1'], duration: 8, actionSummary: '建立', visualDescription: '画面', characters: [] },
    { sceneId: 'scene_1', beatIds: ['s1b2'], duration: 8, actionSummary: '对白', visualDescription: '画面', characters: ['孔雨绵'] },
  ], { requireVisualDescription: true, coverage });
  assert.equal(result.valid, true);
});

test('rejects minimal frame prompts even when the shot structure is valid', () => {
  const result = validateAIGeneratedShots([{
    duration: 8,
    actionSummary: '孔雨绵坐在床边查看手机来电',
    visualDescription: '逼仄出租屋内，孔雨绵坐在床边查看手机。',
    characters: ['孔雨绵'],
    needsEndFrame: true,
    imagePromptZh: '出租屋内，孔雨绵坐在床边看手机。',
    endFramePromptZh: '孔雨绵拿起手机接听。',
    videoPromptZh: '她看着手机，犹豫片刻后拿起手机接听。',
  }], {
    requireVisualDescription: true,
    promptQuality: { requireDetailedPrompts: true },
  });
  assert.equal(result.valid, false);
  assert.match(result.errors.join('\n'), /imagePromptZh 过短/);
  assert.match(result.errors.join('\n'), /endFramePromptZh 过短/);
  assert.match(result.errors.join('\n'), /videoPromptZh 过短/);
});

test('accepts a complete first and end frame description', () => {
  const prompt = '电影感写实中景，夜晚的逼仄出租屋内，墙边堆着打开的行李箱和散落衣物，窗外没有月光，冷白手机光与昏黄顶灯交错，光线柔和但带有压抑阴影。青年女性孔雨绵穿深色外套和旧牛仔裤，黑色长发略显凌乱，坐在床沿，神情紧张犹豫，双手捧着亮起的手机；手机屏幕显示来电，床铺和杂物构成狭窄前景。固定中景，人物位于画面中央偏右，手机是视觉焦点，冷暖混合色调，保持真实电影画面质感。';
  const result = validateAIGeneratedShots([{
    duration: 8,
    actionSummary: '孔雨绵坐在床边查看手机来电',
    visualDescription: '逼仄出租屋内，孔雨绵坐在床边查看手机。',
    characters: ['孔雨绵'],
    needsEndFrame: true,
    imagePromptZh: prompt,
    endFramePromptZh: prompt.replace('坐在床沿', '坐在床沿并将手机贴近耳边').replace('神情紧张犹豫', '神情紧张，嘴唇微张准备回应'),
    videoPromptZh: '镜头保持出租屋中景，孔雨绵坐在床边盯着亮起的手机屏幕，先犹豫不接，铃声停下后再次响起，她深吸一口气，缓慢抬手拿起手机贴到耳边，情绪从迟疑变为紧张，最后停在准备说话的姿态。',
  }], {
    requireVisualDescription: true,
    promptQuality: { requireDetailedPrompts: true },
  });
  assert.equal(result.valid, true);
});

test('accepts two-version video prompts with valid time segments', () => {
  const shot = {
    duration: 10,
    actionSummary: '林舟追进小巷',
    visualDescription: '雨夜小巷，林舟追入。',
    characters: ['林舟'],
    videoPromptSimple: '林舟追进小巷抓住信物',
    videoPromptSimpleZh: '林舟追进小巷抓住信物',
    videoPrompt: '0-3s: Lin Zhou runs into the alley; 3-5s: he grabs the token; 5-10s: he stops and examines it',
    videoPromptZh: '0-3秒：林舟冲进雨夜小巷；3-5秒：探身抓住信物；5-10秒：停下查看信物',
  };
  const result = validateAIGeneratedShots([shot], { requireVideoPromptVersions: true });
  assert.equal(result.valid, true, result.errors.join('; '));
});

test('rejects detailed video prompt without time segments', () => {
  const result = validateAIGeneratedShots([{
    duration: 10,
    actionSummary: '林舟追进小巷',
    visualDescription: '雨夜小巷，林舟追入。',
    characters: ['林舟'],
    videoPromptSimpleZh: '林舟追进小巷抓住信物',
    videoPromptZh: '林舟冲进小巷，抓住信物，停下查看，全程镜头跟随。',
  }], { requireVideoPromptVersions: true });
  assert.equal(result.valid, false);
  assert.match(result.errors.join('\n'), /缺少时间段分段/);
});

test('rejects detailed video prompt with overlapping or misaligned segments', () => {
  const result = validateAIGeneratedShots([{
    duration: 10,
    actionSummary: '林舟追进小巷',
    visualDescription: '雨夜小巷，林舟追入。',
    characters: ['林舟'],
    videoPromptSimpleZh: '林舟追进小巷抓住信物',
    videoPromptZh: '2-3秒：林舟跑动；3-8秒：抓住信物；8-10秒：停下查看',
  }], { requireVideoPromptVersions: true });
  assert.equal(result.valid, false);
  assert.match(result.errors.join('\n'), /首段应始于 0 秒/);
});

test('rejects missing simplified video prompt', () => {
  const result = validateAIGeneratedShots([{
    duration: 8,
    actionSummary: '林舟进门',
    visualDescription: '茶馆门口，林舟推门。',
    characters: ['林舟'],
    videoPromptZh: '0-2.67秒：林舟进门环顾四周；2.67-5.33秒：落座抬手示意；5.33-8秒：掌柜应声端茶',
  }], { requireVideoPromptVersions: true });
  assert.equal(result.valid, false);
  assert.match(result.errors.join('\n'), /缺少简化版视频动作提示词/);
});

test('rejects simplified video prompt that duplicates the detailed one', () => {
  const result = validateAIGeneratedShots([{
    duration: 8,
    actionSummary: '林舟进门',
    visualDescription: '茶馆门口，林舟推门。',
    characters: ['林舟'],
    videoPromptSimpleZh: '林舟进门环顾四周，落座抬手示意，掌柜应声端茶，全程镜头跟随，人物服装道具保持一致，光线不变，动作连贯不跳切，避免多余人物和肢体变形，保持写实电影风格。'.repeat(5),
    videoPromptZh: '0-2.67秒：林舟进门环顾四周；2.67-5.33秒：落座抬手示意；5.33-8秒：掌柜应声端茶',
  }], { requireVideoPromptVersions: true });
  assert.equal(result.valid, false);
  assert.match(result.errors.join('\n'), /简化版视频动作提示词过长/);
});
