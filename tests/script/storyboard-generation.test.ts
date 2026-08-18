import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyShotEndState,
  generateDetailedStoryboard,
  parseStoryboardPlan,
  type StoryboardRequestFn,
  type StoryboardRequestOptions,
} from '../../src/lib/script/storyboard-generation.ts';
import { AIOutputTruncatedError, type ExpandedStoryboardShot, type StoryboardPlan } from '../../src/lib/script/storyboard-contracts.ts';
import { injectDiscoveryCache } from '../../src/lib/ai/model-registry.ts';
import type { ScriptData } from '../../src/types/script.ts';

// ==================== fixtures ====================

const scriptData: ScriptData = {
  title: '测试剧本',
  genre: '悬疑',
  logline: '测试',
  language: '中文',
  characters: [{ id: 'char_1', name: '林舟', personality: '冷静果断' }],
  scenes: [{ id: 'scene_1', name: '茶馆', location: '老城茶馆', time: 'day', atmosphere: '紧张' }],
  episodes: [{ id: 'ep_1', index: 1, title: '第1集', sceneIds: ['scene_1'] }],
  storyParagraphs: [{ id: 1, text: '林舟走进茶馆。', sceneRefId: 'scene_1' }],
};

const planJson = JSON.stringify({
  episodeId: 'ep_1',
  episodeIntent: 'establish danger',
  initialState: {
    sceneId: 'scene_1',
    activeCharacters: [],
    props: [],
    environment: {},
    unresolvedInformation: [],
    completedBeatIds: [],
    previousShot: null,
  },
  beats: [
    {
      id: 'beat_1',
      sequence: 1,
      sceneId: 'scene_1',
      purpose: 'introduce threat',
      plannedShotIds: ['plan-shot-1', 'plan-shot-2'],
    },
  ],
  plannedShots: [
    {
      id: 'plan-shot-1',
      sequence: 1,
      sceneId: 'scene_1',
      beatId: 'beat_1',
      purpose: 'introduce the threat',
      requiredInformation: ['threat'],
      startState: 'door closed',
      expectedEndState: 'door opens',
      targetDuration: 8,
      shotSize: 'MS',
    },
    {
      id: 'plan-shot-2',
      sequence: 2,
      sceneId: 'scene_1',
      beatId: 'beat_1',
      purpose: 'reaction shot',
      requiredInformation: ['reaction'],
      startState: 'door opens',
      expectedEndState: 'shock',
      targetDuration: 8,
      shotSize: 'CU',
    },
  ],
});

/** 展开响应：以 planned shot id 为 key 的 JSON 对象。 */
function detailJson(id: string, sequence: number, endState?: unknown): string {
  return JSON.stringify({
    [id]: {
      visualDescription: `细雨中的青石板路，林舟撑伞而立，神情凝重（镜头${sequence}）`,
      actionSummary: `林舟走进茶馆（镜头${sequence}）`,
      cameraMovement: 'Dolly In',
      dialogue: '林舟（低沉）：来一壶茶。',
      ambientSound: '雨声与茶馆人声',
      soundEffect: '木门吱呀声',
      characters: ['林舟'],
      visualPrompt: 'Ancient teahouse entrance, rain, man with umbrella, tense mood, medium shot, cinematic',
      duration: 8,
      // 两版视频动作提示词：简化版一句话 + 详细版按时段分段（8s → 3 段）
      videoPromptSimple: 'Lin Zhou enters the teahouse and orders tea',
      videoPromptSimpleZh: '林舟进茶馆落座点茶',
      videoPrompt: '0-2.67s: Lin Zhou enters and looks around; 2.67-5.33s: he sits and raises a hand; 5.33-8s: the shopkeeper serves tea',
      videoPromptZh: '0-2.67秒：林舟进门环顾四周；2.67-5.33秒：落座抬手示意；5.33-8秒：掌柜应声端茶',
      ...(endState !== undefined ? { endState } : {}),
    },
  });
}

// 'small-model' 模拟输出上限 2000 的模型 → 批大小 1（用于单镜头阶梯测试）。
injectDiscoveryCache(
  (model) => (model === 'small-model' ? { maxOutput: 2000, discoveredAt: Date.now() } : undefined),
  () => {},
);

/** 合并多个单镜头展开 JSON 为一批的响应（批大小 >1 时使用）。 */
function detailsJson(...jsons: string[]): string {
  const merged: Record<string, unknown> = {};
  for (const json of jsons) Object.assign(merged, JSON.parse(json));
  return JSON.stringify(merged);
}

const truncationError = new AIOutputTruncatedError({
  message: 'AI 输出被截断且未返回正文（max_tokens=7000）',
  stage: 'chat',
  requestedMaxTokens: 8192,
  effectiveMaxTokens: 7000,
  model: 'capped-model',
  hasVisibleContent: false,
});

interface RequestStep {
  match: (label: string) => boolean;
  respond: () => string | Error;
}

function createScriptedRequest(steps: RequestStep[]) {
  const calls: Array<{ system: string; user: string; options: StoryboardRequestOptions }> = [];
  const request: StoryboardRequestFn = async (system, user, options) => {
    calls.push({ system, user, options });
    const step = steps.shift();
    if (!step) throw new Error(`unexpected extra request: ${options.requestLabel}`);
    if (!step.match(options.requestLabel || '')) {
      throw new Error(`request label mismatch: ${options.requestLabel}`);
    }
    const value = step.respond();
    if (value instanceof Error) throw value;
    return value;
  };
  return { request, calls };
}

const isPlan = (label: string) => label.startsWith('storyboard-plan');
const isReview = (label: string) => label.startsWith('storyboard-review');
const isRepair = (label: string) => label.startsWith('storyboard-repair');
const isExpand = (label: string) => label.startsWith('storyboard-expand');

const optionsFor = (model: string) => ({
  apiKey: 'k',
  provider: 'openai',
  baseUrl: 'https://example.com',
  model,
});

// ==================== tests ====================

test('happy path: plan then bounded expansion then clean review returns ordered detailed shots', async () => {
  const streamed: Array<Array<{ id: string }>> = [];
  const { request, calls } = createScriptedRequest([
    { match: isPlan, respond: () => planJson },
    // 'test-model' 未注册 → _default maxOutput 4096 → 批大小 2，两个镜头一次展开
    { match: isExpand, respond: () => detailsJson(detailJson('plan-shot-1', 1), detailJson('plan-shot-2', 2)) },
    { match: isReview, respond: () => '{"issues":[]}' },
  ]);

  const result = await generateDetailedStoryboard(scriptData, { ...optionsFor('test-model'), request }, {
    onShotsGenerated: (shots) => streamed.push(shots),
  });

  assert.equal(result.length, 2);
  assert.equal(result[0].sceneRefId, 'scene_1');
  assert.equal(result[1].sceneRefId, 'scene_1');
  assert.ok(result[0].visualDescription && result[0].visualDescription.length > 0, 'visualDescription 非空');
  assert.ok(result[0].actionSummary.length > 0, 'actionSummary 非空');
  assert.ok(result[0].characterNames?.includes('林舟'));
  assert.ok(Number.isInteger(result[0].duration) && result[0].duration! >= 4 && result[0].duration! <= 15);
  // 顺序与规划一致
  assert.equal(result[0].sourceShotIds?.[0], 'plan-shot-1');
  assert.equal(result[1].sourceShotIds?.[0], 'plan-shot-2');
  // 整批校验通过后流式回调一次
  assert.equal(streamed.length, 1);
  assert.equal(streamed[0][0].sourceShotIds?.[0], 'plan-shot-1');
  assert.equal(streamed[0][1].sourceShotIds?.[0], 'plan-shot-2');
  // 展开请求携带了确定性输出预算
  const expandCall = calls.find((call) => isExpand(call.options.requestLabel || ''));
  assert.ok(expandCall);
  assert.equal(expandCall.options.maxTokens, 4096);
});

test('state progression: second expansion receives carried facts, not raw first-shot prose', async () => {
  const { request, calls } = createScriptedRequest([
    { match: isPlan, respond: () => planJson },
    { match: isExpand, respond: () => detailJson('plan-shot-1', 1, {
      activeCharacters: [{ name: '林舟', position: '茶馆门口' }],
      props: [{ name: '信物', holderOrLocation: '林舟手中' }],
    }) },
    { match: isExpand, respond: () => detailJson('plan-shot-2', 2) },
    { match: isReview, respond: () => '{"issues":[]}' },
  ]);

  await generateDetailedStoryboard(scriptData, { ...optionsFor('small-model'), request }, {});

  const secondExpand = calls.find((call) => isExpand(call.options.requestLabel || '') && (call.options.requestLabel || '').includes('plan-shot-2'));
  assert.ok(secondExpand, '存在第二个展开请求');
  assert.match(secondExpand.user, /林舟/);
  assert.match(secondExpand.user, /茶馆门口/);
  assert.match(secondExpand.user, /信物/);
  // 不把上一镜头原文追加进下一个请求
  assert.ok(!secondExpand.user.includes('细雨中的青石板路'), '原始画面描述不应被追加');
});

test('empty-length recovery: disable reasoning, then split a two-shot batch into single-shot requests', async () => {
  const progressEvents: Array<{ stage: string }> = [];
  const { request, calls } = createScriptedRequest([
    { match: isPlan, respond: () => planJson },
    // deepseek-v3 → maxOutput 8192 → 批大小 4（2 镜头计划仍为单批）；前两次返回空正文截断
    { match: (label) => label.startsWith('storyboard-expand plan-shot-1,plan-shot-2'), respond: () => truncationError },
    { match: (label) => label.startsWith('storyboard-expand plan-shot-1,plan-shot-2 no-reasoning'), respond: () => truncationError },
    { match: (label) => label === 'storyboard-expand plan-shot-1', respond: () => detailJson('plan-shot-1', 1) },
    { match: (label) => label === 'storyboard-expand plan-shot-2', respond: () => detailJson('plan-shot-2', 2) },
    { match: isReview, respond: () => '{"issues":[]}' },
  ]);

  const result = await generateDetailedStoryboard(scriptData, {
    ...optionsFor('deepseek-v3'),
    request,
  }, {
    onProgress: (progress) => progressEvents.push(progress),
  });

  assert.equal(result.length, 2);
  assert.ok(result[0].visualDescription && result[1].visualDescription);
  const labels = calls.map((call) => call.options.requestLabel || '');
  assert.deepEqual(labels, [
    'storyboard-plan',
    'storyboard-expand plan-shot-1,plan-shot-2',
    'storyboard-expand plan-shot-1,plan-shot-2 no-reasoning',
    'storyboard-expand plan-shot-1',
    'storyboard-expand plan-shot-2',
    'storyboard-review',
  ]);
  // 恢复阶梯第二步确实关闭了推理
  assert.equal(calls[2].options.disableThinking, true);
  // 首两次展开未流式交付任何镜头
  assert.ok(progressEvents.some((event) => event.stage === 'expand'));
});

test('single-shot compact recovery: a truncated one-shot batch is retried with the compact prompt', async () => {
  const { request, calls } = createScriptedRequest([
    { match: isPlan, respond: () => planJson },
    { match: (label) => label === 'storyboard-expand plan-shot-1', respond: () => truncationError },
    { match: (label) => label === 'storyboard-expand plan-shot-1 no-reasoning', respond: () => truncationError },
    { match: (label) => label === 'storyboard-expand plan-shot-1 compact no-reasoning', respond: () => detailJson('plan-shot-1', 1) },
    { match: (label) => label === 'storyboard-expand plan-shot-2', respond: () => detailJson('plan-shot-2', 2) },
    { match: isReview, respond: () => '{"issues":[]}' },
  ]);

  const result = await generateDetailedStoryboard(scriptData, { ...optionsFor('small-model'), request }, {});

  assert.equal(result.length, 2);
  const compactCall = calls.find((call) => (call.options.requestLabel || '').includes('compact'));
  assert.ok(compactCall, '存在紧凑重试请求');
  assert.match(compactCall.system, /输出预算紧张/);
});

test('minimal-field fallback: compact still truncated → minimal prompt saves the shot', async () => {
  const { request, calls } = createScriptedRequest([
    { match: isPlan, respond: () => planJson },
    // 'small-model'（maxOutput 2000 → 批大小 1）：正常/关推理/紧凑 全部空正文截断，最小字段兜底成功
    { match: (label) => label === 'storyboard-expand plan-shot-1', respond: () => truncationError },
    { match: (label) => label === 'storyboard-expand plan-shot-1 no-reasoning', respond: () => truncationError },
    { match: (label) => label === 'storyboard-expand plan-shot-1 compact no-reasoning', respond: () => truncationError },
    { match: (label) => label === 'storyboard-expand plan-shot-1 compact minimal no-reasoning', respond: () => detailJson('plan-shot-1', 1) },
    { match: (label) => label === 'storyboard-expand plan-shot-2', respond: () => detailJson('plan-shot-2', 2) },
    { match: isReview, respond: () => '{"issues":[]}' },
  ]);

  const result = await generateDetailedStoryboard(scriptData, { ...optionsFor('small-model'), request }, {});

  assert.equal(result.length, 2);
  assert.ok(result[0].visualDescription, '最小字段兜底产出的镜头仍有画面描述');
  assert.equal(result[0].promptDetailStatus, 'degraded');
  const minimalCall = calls.find((call) => (call.options.requestLabel || '').includes('minimal'));
  assert.ok(minimalCall, '存在最小字段重试请求');
  assert.match(minimalCall.system, /输出预算严重不足/);
});

test('continuity review targets only named shots and repair prompt carries correction', async () => {
  const { request, calls } = createScriptedRequest([
    { match: isPlan, respond: () => planJson },
    { match: isExpand, respond: () => detailsJson(detailJson('plan-shot-1', 1), detailJson('plan-shot-2', 2)) },
    { match: isReview, respond: () => JSON.stringify({
      issues: [{ type: 'prop_state_conflict', shotIds: ['plan-shot-2'], correction: 'keep the letter in Lin Zhou hand' }],
    }) },
    { match: isRepair, respond: () => detailJson('plan-shot-2', 2) },
  ]);

  const result = await generateDetailedStoryboard(scriptData, { ...optionsFor('test-model'), request }, {});

  assert.equal(result.length, 2);
  const repairCall = calls.find((call) => isRepair(call.options.requestLabel || ''));
  assert.ok(repairCall, '存在修复请求');
  assert.equal(repairCall.options.requestLabel, 'storyboard-repair plan-shot-2');
  assert.match(repairCall.user, /keep the letter in Lin Zhou hand/);
  // 只修复被点名的镜头：修复请求不是 plan-shot-1
  assert.ok(!calls.some((call) => (call.options.requestLabel || '').includes('repair plan-shot-1')));
  // 修复后的镜头仍然完整
  assert.ok(result[1].visualDescription);
});

test('review failure degrades to review_warning and keeps valid shots', async () => {
  const progressEvents: Array<{ stage: string; message: string }> = [];
  const { request } = createScriptedRequest([
    { match: isPlan, respond: () => planJson },
    { match: isExpand, respond: () => detailsJson(detailJson('plan-shot-1', 1), detailJson('plan-shot-2', 2)) },
    { match: isReview, respond: () => new Error('provider down') },
  ]);

  const result = await generateDetailedStoryboard(scriptData, { ...optionsFor('test-model'), request }, {
    onProgress: (progress) => progressEvents.push(progress),
  });

  assert.equal(result.length, 2);
  const warning = progressEvents.find((event) => event.stage === 'review_warning');
  assert.ok(warning, '发出 review_warning 进度事件');
  assert.match(warning.message, /provider down/);
});

test('parseStoryboardPlan rejects duplicate or unknown planned shot ids', () => {
  const good = parseStoryboardPlan(planJson, 'ep_1', ['scene_1']);
  assert.equal(good.plannedShots.length, 2);
  assert.equal(good.plannedShots[0].id, 'plan-shot-1');

  const duplicated = JSON.parse(planJson) as StoryboardPlan;
  duplicated.plannedShots.push({ ...duplicated.plannedShots[0], sequence: 99 });
  assert.throws(() => parseStoryboardPlan(JSON.stringify(duplicated), 'ep_1', ['scene_1']), /重复/);

  const unknownScene = JSON.parse(planJson) as StoryboardPlan;
  unknownScene.plannedShots[0].sceneId = 'scene_999';
  assert.throws(() => parseStoryboardPlan(JSON.stringify(unknownScene), 'ep_1', ['scene_1']), /未知 sceneId/);
});

test('applyShotEndState carries endState facts and updates previousShot deterministically', () => {
  const plan = parseStoryboardPlan(planJson, 'ep_1', ['scene_1']);
  const expanded: ExpandedStoryboardShot = {
    plannedShotId: 'plan-shot-1',
    shot: { id: 'plan-shot-1', index: 1, sceneRefId: 'scene_1', actionSummary: '开门', characterIds: [], characterVariations: {}, imageStatus: 'idle', imageProgress: 0, videoStatus: 'idle', videoProgress: 0 },
    endState: {
      activeCharacters: [{ name: '林舟', position: '茶馆门口' }],
      props: [{ name: '信物', holderOrLocation: '林舟手中' }],
    },
  };
  const state = applyShotEndState(plan.initialState, expanded, plan.plannedShots[0]);
  assert.equal(state.previousShot?.id, 'plan-shot-1');
  assert.deepEqual(state.completedBeatIds, ['beat_1']);
  assert.equal(state.activeCharacters[0].position, '茶馆门口');
  assert.equal(state.props[0].holderOrLocation, '林舟手中');
});
