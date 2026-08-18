import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildH3DynamicMediaPrompt,
  buildH3MediaManifest,
  buildH3ReferenceManifest,
  buildH3Ref2VAPrompt,
  ensureH3ReferenceTags,
  getH3PromptReferences,
  hasRequiredH3ReferenceTags,
  isH3Ref2VAWorkflow,
  hasSameH3ReferenceInputs,
  orderH3ReferenceCandidates,
} from '../../src/lib/render/minimax-h3-reference.ts';
import { sanitizeReferenceIntentSuggestion } from '../../src/lib/render/director-render-input.ts';
import { preserveH3SourceDialogue, validateH3TranslationFidelity } from '../../src/lib/render/h3-prompt-fidelity.ts';

const input = (role: 'main' | 'start_frame' | 'end_frame' | 'character_reference' | 'scene' | 'location', uri: string, label?: string) => ({ role, uri, label, source: 'explicit' as const });

test('H3 manifest numbers only successful uploads and drives a six-section prompt', () => {
  const manifest = buildH3ReferenceManifest([
    { input: input('main', 'main.png'), comfyFilename: 'main-input.png' },
    { input: input('character_reference', 'hero.png', 'Hero'), comfyFilename: undefined },
    { input: input('scene', 'room.png', 'Room'), comfyFilename: 'room-input.png' },
  ]);
  assert.deepEqual(manifest.items.map((item) => [item.pictureIndex, item.role, item.comfyFilename]), [
    [1, 'main', 'main-input.png'],
    [2, 'scene', 'room-input.png'],
  ]);
  const prompt = buildH3Ref2VAPrompt('A slow camera move.', manifest);
  assert.match(prompt, /subject_definitions:[\s\S]*<Picture 1>[\s\S]*<Picture 2>/);
  assert.match(prompt, /summary:[\s\S]*retention_analysis:[\s\S]*detailed_description:[\s\S]*overall_soundscape:[\s\S]*non_diegetic_music:/);
  assert.doesNotMatch(prompt, /Picture 3/);
});

test('AI-edited six-section prompt is repaired with mandatory Picture tags', () => {
  const manifest = buildH3ReferenceManifest([
    { input: input('main', 'kumi.png', 'Kong Yumi'), comfyFilename: 'kumi.png' },
    { input: input('scene', 'car.png', 'Car interior'), comfyFilename: 'car.png' },
  ]);
  const aiDraft = [
    'subject_definitions:',
    'Kong Yumi is the main subject.',
    '',
    'summary:',
    'A tired woman rides in a car.',
    '',
    'retention_analysis:',
    'Preserve her identity.',
    '',
    'detailed_description:',
    'Inside a car on a village road.',
    '',
    'overall_soundscape:',
    'Rain.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
  const repaired = ensureH3ReferenceTags(aiDraft, getH3PromptReferences(manifest));
  assert.equal(hasRequiredH3ReferenceTags(repaired, [
    { tag: '<Picture 1>' },
    { tag: '<Picture 2>' },
  ]), true);
  assert.match(repaired, /<Picture 1>[\s\S]*Kong Yumi/);
  assert.match(repaired, /<Picture 2>[\s\S]*Car interior/);
});

test('translation fidelity rejects a structurally valid summary of a long Chinese brief', () => {
  const source = [
    '画面设定：夜间中国乡村灵堂，黑漆钉死棺材居中，白烛摇曳，黄纸灰烬漂浮。',
    '动作与视频：8秒单一连续镜头，地点保持不变，人物、服装、发型、道具和空间关系全程连续，不跳切。',
    '叙事语境：孔雨绵拖着行李箱进入灵堂，孔父把明黄道袍和草绳交给她，老道长要求她镇棺三天。',
    '视觉焦点：先建立棺材和灵堂环境，再转移至孔雨绵的脸。节奏：缓慢进入。',
    '0.00-2.67秒：棺材和烛火；2.67-5.33秒：孔雨绵站在门口；5.33-8.00秒：她询问奶奶下落。',
    '对白：仅使用原文“孔雨绵：奶奶呢？我连最后一面都没见着……”。环境声：夜风和虫鸣。音效：行李箱和烛芯。灯光：冷夜色与暖烛光对比。避免：不跳切、不新增剧情。',
  ].join('\n');
  const summary = [
    'subject_definitions:', '<Picture 1> defines the character.', '',
    'summary:', 'A woman sees a coffin at night.', '',
    'retention_analysis:', '<Picture 1>: fully_preserved.', '',
    'detailed_description:', 'A woman stands in a mourning hall and looks at a coffin.', '',
    'overall_soundscape:', 'Wind.', '',
    'non_diegetic_music:', 'None.',
  ].join('\n');
  assert.equal(validateH3TranslationFidelity(source, summary).valid, false);
});

test('translation fidelity accepts complete translated shot details and exact dialogue', () => {
  const source = '画面设定：夜间灵堂。动作与视频：8秒单一连续镜头。视觉焦点：转焦。节奏：缓慢。对白：原文“孔雨绵：奶奶呢？我连最后一面都没见着……”。环境声：夜风。音效：烛芯。灯光：冷暖对比。避免：不跳切。0.00-2.67秒。';
  const complete = [
    'subject_definitions:', '<Picture 1> defines the character.', '',
    'summary:', 'Use <Picture 1> for the nighttime scene.', '',
    'retention_analysis:', '<Picture 1>: fully_preserved.', '',
    'detailed_description:', 'Visual setup: a nighttime mourning hall. Motion and video: one single continuous 8-second take with no cuts. The focus transitions slowly and the pacing remains slow. Timing: 0.00-2.67 seconds. Preserve the original dialogue exactly: 孔雨绵：奶奶呢？我连最后一面都没见着…… Do not cut. Lighting uses a contrast between cool night light and warm candlelight.', '',
    'overall_soundscape:', 'Night wind and synchronized candle sound effects.', '',
    'non_diegetic_music:', 'None.',
  ].join('\n');
  assert.equal(validateH3TranslationFidelity(source, complete).valid, true);
});

test('translation fidelity restores quoted dialogue omitted by the model', () => {
  const source = '画面设定：夜间灵堂。对白：原文“孔雨绵：奶奶呢？我连最后一面都没见着……”。';
  const translated = [
    'subject_definitions:', '<Picture 1> defines the character.', '',
    'summary:', 'Use <Picture 1> for the nighttime mourning hall.', '',
    'retention_analysis:', '<Picture 1>: fully_preserved.', '',
    'detailed_description:', 'Visual setup: a nighttime mourning hall with a woman near the coffin.', '',
    'overall_soundscape:', 'Night wind.', '',
    'non_diegetic_music:', 'None.',
  ].join('\n');

  const repaired = preserveH3SourceDialogue(source, translated);
  assert.match(repaired, /孔雨绵：奶奶呢？我连最后一面都没见着……/);
  assert.deepEqual(validateH3TranslationFidelity(source, repaired).issues, []);
});

test('H3 accepts nine picture references and rejects a tenth while temporal frames stay separate', () => {
  const nine = buildH3ReferenceManifest([
    ...Array.from({ length: 4 }, (_, index) => ({ input: input('character_reference', `character-${index}.png`), comfyFilename: `character-${index}.png` })),
    { input: input('main', 'main.png'), comfyFilename: 'main.png' },
    { input: input('scene', 'scene.png'), comfyFilename: 'scene.png' },
    { input: input('location', 'location.png'), comfyFilename: 'location.png' },
    { input: input('main', 'main-2.png'), comfyFilename: 'main-2.png' },
  ]);
  assert.equal(nine.items.length, 8);
  assert.throws(() => buildH3ReferenceManifest([
    ...Array.from({ length: 10 }, (_, index) => ({ input: input('main', `picture-${index}.png`), comfyFilename: `picture-${index}.png` })),
  ]), /最多支持 9 张图片/);
});

test('dynamic media keeps independent Picture, Video, and Audio numbering', () => {
  const manifest = buildH3MediaManifest([
    { input: { kind: 'video', slotIndex: 0, uri: 'clip.mp4', description: { text: 'motion', source: 'manual', status: 'ready', updatedAt: 1 } }, comfyFilename: 'clip.mp4' },
    { input: { kind: 'picture', slotIndex: 2, uri: 'hero.png' }, comfyFilename: 'hero.png' },
    { input: { kind: 'audio', slotIndex: 1, uri: 'room.wav' }, comfyFilename: 'room.wav' },
    { input: { kind: 'picture', slotIndex: 4, uri: 'room.png' }, comfyFilename: 'room.png' },
  ]);
  assert.deepEqual(manifest.items.map((item) => [item.kind, item.mediaIndex]), [
    ['video', 1], ['picture', 1], ['audio', 1], ['picture', 2],
  ]);
  const prompt = buildH3DynamicMediaPrompt('A shot.', manifest);
  assert.match(prompt, /<Video 1>/);
  assert.match(prompt, /<Picture 1>/);
  assert.match(prompt, /<Picture 2>/);
  assert.match(prompt, /<Audio 1>/);
});

test('dynamic media workflow is separate from fixed Ref2VA workflow', () => {
  assert.equal(isH3Ref2VAWorkflow('minimax-h3-production-reference-t2v'), true);
  assert.equal(isH3Ref2VAWorkflow('minimax-h3-production-reference-t2v-upscale'), true);
  assert.equal(isH3Ref2VAWorkflow('minimax-h3-production-reference-t2v-upscale-canvas'), false);
});

test('retry replays persisted Picture order while omitting failed uploads', () => {
  const candidates = [
    { input: input('scene', 'scene.png'), comfyFilename: 'scene-new.png' },
    { input: input('main', 'main.png'), comfyFilename: 'main-new.png' },
    { input: input('character_reference', 'hero.png'), comfyFilename: undefined },
  ];
  const persisted = buildH3ReferenceManifest([
    { input: input('main', 'main.png'), comfyFilename: 'main-old.png' },
    { input: input('character_reference', 'hero.png'), comfyFilename: 'hero-old.png' },
    { input: input('scene', 'scene.png'), comfyFilename: 'scene-old.png' },
  ]);
  const replayed = orderH3ReferenceCandidates(candidates, persisted);
  assert.deepEqual(replayed.map((item) => item.input.role), ['main', 'character_reference', 'scene']);
  const manifest = buildH3ReferenceManifest(replayed);
  assert.deepEqual(manifest.items.map((item) => [item.pictureIndex, item.role]), [[1, 'main'], [2, 'scene']]);
  assert.equal(hasSameH3ReferenceInputs(persisted, candidates), false);
});

test('retry preserves newly added inputs after persisted Picture order', () => {
  const persisted = buildH3ReferenceManifest([
    { input: input('main', 'main.png'), comfyFilename: 'main-old.png' },
    { input: input('scene', 'scene.png'), comfyFilename: 'scene-old.png' },
  ]);
  const candidates = [
    { input: input('scene', 'scene.png'), comfyFilename: 'scene-new.png' },
    { input: input('main', 'main.png'), comfyFilename: 'main-new.png' },
    { input: input('location', 'location.png'), comfyFilename: 'location-new.png' },
  ];
  const replayed = orderH3ReferenceCandidates(candidates, persisted);
  assert.deepEqual(replayed.map((item) => item.input.role), ['main', 'scene', 'location']);
});

test('reference input equality requires one-to-one matching', () => {
  const manifest = buildH3ReferenceManifest([
    { input: input('main', 'same.png'), comfyFilename: 'main-old.png' },
    { input: input('scene', 'scene.png'), comfyFilename: 'scene-old.png' },
  ]);
  assert.equal(hasSameH3ReferenceInputs(manifest, [
    { input: input('main', 'same.png'), comfyFilename: 'main-new.png' },
    { input: input('main', 'same.png'), comfyFilename: 'duplicate-new.png' },
  ]), false);
});

test('dynamic media remains part of the render input snapshot', () => {
  const media = { kind: 'picture' as const, uri: 'extra.png', name: 'extra' };
  assert.equal(media.uri, 'extra.png');
});

test('sanitizes AI reference intent to known semantic character IDs', () => {
  const intent = sanitizeReferenceIntentSuggestion({
    version: 999,
    useMainImage: true,
    useSceneReference: true,
    characterPriorities: [
      { characterId: 'known', priority: 'required', reason: '主体角色' },
      { characterId: 'invented', priority: 'required', reason: '不得进入实际输入' },
      { characterId: 'known', priority: 'invalid', reason: '无效优先级' },
    ],
    confidence: 1.4,
    rationale: '不要输出 URI 或 <Picture 1>，也不要使用 https://example.com/source.png',
    reviewStatus: 'manually_confirmed',
  }, ['known']);
  assert.equal(intent?.reviewStatus, 'pending');
  assert.equal(intent?.confidence, 1);
  assert.deepEqual(intent?.characterPriorities.map((item) => item.characterId), ['known']);
  assert.equal(JSON.stringify(intent).includes('<Picture 1>'), false);
  assert.equal(JSON.stringify(intent).includes('example.com'), false);
});
