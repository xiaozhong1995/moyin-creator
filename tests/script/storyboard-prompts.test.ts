import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STORYBOARD_COMPACT_CAPS,
  STORYBOARD_DETAIL_CAPS,
  buildCompactShotExpansionPrompt,
  buildContinuityReviewPrompt,
  buildShotExpansionPrompt,
  buildStoryboardPlanPrompt,
  getStoryboardBatchSize,
} from '../../src/lib/script/storyboard-prompts.ts';
import type { ContinuityState, StoryboardPlan } from '../../src/lib/script/storyboard-contracts.ts';
import type { ScriptData } from '../../src/types/script.ts';

const initialState: ContinuityState = {
  sceneId: 'scene_1',
  activeCharacters: [],
  props: [],
  environment: {},
  unresolvedInformation: [],
  completedBeatIds: [],
  previousShot: null,
};

const plan: StoryboardPlan = {
  episodeId: 'ep_1',
  episodeIntent: 'establish danger',
  initialState,
  beats: [{ id: 'beat_1', sequence: 1, sceneId: 'scene_1', purpose: 'introduce threat', plannedShotIds: ['plan-shot-1'] }],
  plannedShots: [{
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
  }],
};

const scriptData: ScriptData = {
  title: '测试剧本',
  genre: '悬疑',
  logline: '测试',
  language: '中文',
  characters: [{ id: 'char_1', name: '林舟' }],
  scenes: [{ id: 'scene_1', name: '茶馆', location: '老城茶馆', time: 'day', atmosphere: '紧张' }],
  episodes: [{ id: 'ep_1', index: 1, title: '第1集', sceneIds: ['scene_1'] }],
  storyParagraphs: [{ id: 1, text: '林舟走进茶馆。', sceneRefId: 'scene_1' }],
};

test('getStoryboardBatchSize derives bounded batch size from model output limit', () => {
  const cases: Array<[number, number]> = [
    [4096, 2],   // 默认/未知模型：约 2 镜头/批
    [7000, 4],
    [8192, 4],
    [16384, 6],  // 上限 6
    [65536, 6],  // 上限 6
    [0, 1],
    [NaN, 1],
  ];
  for (const [maxOutput, expected] of cases) {
    assert.equal(getStoryboardBatchSize(maxOutput), expected, `maxOutput=${maxOutput}`);
  }
});

test('expansion prompt contains every required JSON key and the 180-char / 40-word caps', () => {
  const { system } = buildShotExpansionPrompt({
    plan,
    plannedShots: plan.plannedShots,
    state: initialState,
    nextShot: null,
    language: '中文',
  });
  for (const key of [
    'visualDescription',
    'actionSummary',
    'cameraMovement',
    'dialogue',
    'ambientSound',
    'soundEffect',
    'characters',
    'visualPrompt',
    'videoPrompt',
    'videoPromptZh',
    'videoPromptSimple',
    'videoPromptSimpleZh',
    'endState',
  ]) {
    assert.ok(system.includes(key), `prompt 缺少 key: ${key}`);
  }
  assert.match(system, /不超过180字/);
  assert.match(system, /40词以内/);
  assert.match(system, /4-15 秒/);
  // 两版视频动作提示词 + 时段分段要求
  assert.match(system, /简化版/);
  assert.match(system, /详细版/);
  assert.match(system, /4-6秒=2段、7-9秒=3段、10-15秒=4段/);
});

test('compact expansion prompt keeps every key but reduces prose caps by 25%', () => {
  const normal = buildShotExpansionPrompt({
    plan,
    plannedShots: plan.plannedShots,
    state: initialState,
    nextShot: null,
    language: '中文',
  });
  const compact = buildCompactShotExpansionPrompt({
    plan,
    plannedShots: plan.plannedShots,
    state: initialState,
    nextShot: null,
    language: '中文',
  });
  assert.notEqual(compact.system, normal.system);
  assert.equal(STORYBOARD_COMPACT_CAPS.visualDescription, Math.round(STORYBOARD_DETAIL_CAPS.visualDescription * 0.75));
  assert.equal(STORYBOARD_COMPACT_CAPS.visualPromptWords, Math.round(STORYBOARD_DETAIL_CAPS.visualPromptWords * 0.75));
  assert.match(compact.system, /不超过135字/);
  assert.match(compact.system, /30词以内/);
  assert.match(compact.system, /输出预算紧张/);
  for (const key of ['visualDescription', 'actionSummary', 'dialogue', 'ambientSound', 'soundEffect', 'visualPrompt']) {
    assert.ok(compact.system.includes(key), `compact prompt 缺少 key: ${key}`);
  }
});

test('expansion user prompt carries compact continuity state and next-shot entry condition', () => {
  const { user } = buildShotExpansionPrompt({
    plan,
    plannedShots: plan.plannedShots,
    state: {
      ...initialState,
      activeCharacters: [{ name: '林舟', position: '茶馆门口' }],
      props: [{ name: '信物', holderOrLocation: '林舟手中' }],
    },
    nextShot: plan.plannedShots[0],
    language: '中文',
  });
  assert.match(user, /林舟/);
  assert.match(user, /茶馆门口/);
  assert.match(user, /信物/);
  assert.match(user, /下一个镜头的入场条件/);
});

test('plan prompt is bounded and identifies the episode', () => {
  const { system, user } = buildStoryboardPlanPrompt({
    scriptData,
    episode: { id: 'ep_1', index: 1, title: '第1集', sceneIds: ['scene_1'] },
    episodeScenes: scriptData.scenes,
    language: '中文',
  });
  assert.match(system, /plannedShots/);
  assert.match(system, /episodeIntent/);
  assert.match(user, /第 1 集/);
  assert.match(user, /老城茶馆/);
});

test('review prompt lists only the seven allowed issue types', () => {
  const { system } = buildContinuityReviewPrompt(plan, [{ plannedShotId: 'plan-shot-1', actionSummary: '开门', visualDescription: '门打开' }], '中文');
  for (const type of [
    'action_jump',
    'character_position_conflict',
    'prop_state_conflict',
    'time_or_lighting_conflict',
    'premature_or_missing_information',
    'emotional_discontinuity',
    'scene_transition_gap',
  ]) {
    assert.ok(system.includes(type), `review prompt 缺少问题类型: ${type}`);
  }
  assert.match(system, /issues/);
});
