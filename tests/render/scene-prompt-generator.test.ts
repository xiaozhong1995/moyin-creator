import assert from 'node:assert/strict';
import test from 'node:test';
import { generatePromptFromText } from '../../src/lib/storyboard/scene-prompt-generator.ts';

test('builds a director-level timeline for a 12-second shot without inventing dialogue', () => {
  const result = generatePromptFromText({
    id: 1,
    row: 0,
    col: 0,
    sceneName: '第一集第一个镜头',
    sceneLocation: '灵堂门口',
    sceneDescription: '灵堂内部昏暗，棺材和白幡位于画面深处，门外是夜色。',
    visualDescription: '烛光与门外冷色夜光交错，白幡被夜风吹动。',
    characterBlocking: '孔雨绵站在门槛外，孔母在灵堂内，孔父站在棺材旁。',
    actionSummary: '镜头从灵堂内部缓慢推近至门口，孔雨绵站在门槛外，夜风吹乱她的头发，她喘着气，眼神急切地望向堂内，孔母快步上前，双手握住孔雨绵的手臂，神情紧张，孔父在棺材旁沉声开口，镜头微微下摇，捕捉孔雨绵疲惫又错愕的表情。',
    cameraMovement: 'dolly-in, tilt-down',
    cameraPosition: '从灵堂中轴线朝门口推进',
    visualFocus: '孔雨绵从急切到疲惫错愕的表情变化',
    rhythm: '前段压抑缓慢，后段因人物接触和声音出现而紧张',
    duration: 12,
    ambientSound: '夜风穿过门缝，白幡轻响',
    soundEffectText: '急促脚步，衣料摩擦，喘息',
    audioAmbientEnabled: true,
    audioSfxEnabled: true,
    audioDialogueEnabled: true,
  }, '悬疑家庭剧，重要信息在灵堂内揭开');

  assert.match(result.videoPromptZh, /0\.00-3\.00秒/);
  assert.match(result.videoPromptZh, /9\.00-12\.00秒/);
  assert.doesNotMatch(result.videoPromptZh, /undefined/);
  assert.match(result.videoPromptZh, /不得生成可辨识的新对白/);
  assert.match(result.videoPromptZh, /夜风穿过门缝/);
  assert.match(result.videoPromptZh, /孔雨绵站在门槛外/);
  assert.equal(result.needsEndFrame, true);
  assert.match(result.endFramePromptZh, /最终位置和姿态清晰稳定/);
});

test('preserves exact dialogue and keeps short shots concise', () => {
  const result = generatePromptFromText({
    id: 2,
    row: 0,
    col: 1,
    sceneName: '近景',
    sceneLocation: '室内',
    actionSummary: '人物抬眼看向门口，轻轻点头。',
    cameraMovement: 'static',
    dialogue: '我回来了。',
    duration: 5,
  }, '家庭重逢');

  assert.match(result.videoPromptZh, /2\.50-5\.00秒/);
  assert.match(result.videoPromptZh, /仅使用原文“我回来了。”/);
  assert.doesNotMatch(result.videoPromptZh, /不得生成可辨识的新对白/);
});

test('does not copy global story context into a shot video prompt', () => {
  const result = generatePromptFromText({
    id: 1,
    row: 0,
    col: 0,
    sceneLocation: '夜间灵堂门口',
    actionSummary: '孔雨绵拖着行李箱停在门口，抬头看向棺材。',
    duration: 8,
  }, '第一集完整剧情：孔雨绵回到灵堂，随后孔父给她披上道袍、孔母用草绳捆住她，老道长要求她镇棺三天。');

  assert.match(result.videoPromptZh, /孔雨绵拖着行李箱停在门口/);
  assert.doesNotMatch(result.videoPromptZh, /叙事语境|道袍|草绳|镇棺三天/);
});
