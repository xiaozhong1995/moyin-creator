import { describe, expect, it } from 'vitest';
import {
  buildAntiArtifactReminder,
  buildContinuityBlocks,
  buildIntentBlocks,
  buildModeLine,
  buildRefAudiosBlock,
  buildRefImagesBlock,
  type RewriteH3PromptInput,
} from '@/lib/h3/prompt-rewriter';

const baseInput = (overrides: Partial<RewriteH3PromptInput> = {}): RewriteH3PromptInput => ({
  mode: 'omni',
  sourcePrompt: '扛麻袋上跳板',
  duration: 15,
  ...overrides,
});

describe('buildIntentBlocks', () => {
  it('emits atmosphere with the concrete-detail instruction when provided', () => {
    const text = buildIntentBlocks(baseInput({ atmosphere: 'busy and cluttered dock' })).join('\n');
    expect(text).toContain('# Atmosphere / directing intent');
    expect(text).toContain('busy and cluttered dock');
    expect(text).toContain('never as abstract mood words');
  });

  it('emits visual-accent intent with contact-bound and recovery rules when provided', () => {
    const text = buildIntentBlocks(
      baseInput({ visualAccent: 'a brief black-and-white comic silhouette at the instant of contact' })
    ).join('\n');
    expect(text).toContain('# Visual accent / impact frame intent');
    expect(text).toContain('black-and-white comic silhouette');
    expect(text).toContain('about 0.1 seconds');
    expect(text).toContain('immediately recover the original look');
  });

  it('emits feedback fixes for selected issues and skips unknown codes', () => {
    const text = buildIntentBlocks(baseInput({ feedback: ['OVERLAP', 'NO_ATMOSPHERE', 'NOPE'] })).join('\n');
    expect(text).toContain('# Generation quality feedback');
    expect(text).toContain('[OVERLAP]');
    expect(text).toContain('[NO_ATMOSPHERE]');
    expect(text).not.toContain('[NOPE]');
  });

  it('emits camera, ambient and dialogue blocks when provided', () => {
    const text = buildIntentBlocks(
      baseInput({ cameraMovement: 'Push In', ambientSound: 'chant', dialogue: '喊号子' })
    ).join('\n');
    expect(text).toContain('# Camera movement intent');
    expect(text).toContain('# Ambient sound intent');
    expect(text).toContain('# Dialogue');
  });

  it('emits nothing when all intent fields are empty', () => {
    expect(buildIntentBlocks(baseInput())).toEqual([]);
  });
});

describe('buildRefImagesBlock', () => {
  it('lists pictures with roles and adds identity/continuity rules', () => {
    const text = buildRefImagesBlock([
      { description: '女主半身照', role: 'character' },
      { description: '码头场景', role: 'scene' },
      { role: 'prev-frame' },
    ]).join('\n');
    expect(text).toContain('<Picture 1>');
    expect(text).toContain('<Picture 3>');
    expect(text).toContain('identity anchors');
    expect(text).toContain('THE SAME subjects');
    expect(text).toContain('continuity anchors');
  });

  it('returns empty for no refs', () => {
    expect(buildRefImagesBlock([])).toEqual([]);
  });
});

describe('buildRefAudiosBlock', () => {
  it('distinguishes audio and video tags and adds video-continuation rules', () => {
    const text = buildRefAudiosBlock([
      { description: '女声', kind: 'audio' },
      { description: '上一镜成片', kind: 'video' },
    ]).join('\n');
    expect(text).toContain('<Audio 1>');
    expect(text).toContain('<Video 2>');
    expect(text).toContain('[video continuation]');
  });
});

describe('buildContinuityBlocks', () => {
  it('emits series anchor and previous-shot continuity', () => {
    const text = buildContinuityBlocks(
      baseInput({
        seriesAnchor: { style: 'hand-drawn realistic', characters: 'Porter A: grey jacket' },
        prevShot: {
          name: '镜头 1',
          lastFrameDescription: '泥泞河面，远处船影',
          h3Prompt: '... previous prompt tail ...',
        },
      })
    ).join('\n');
    expect(text).toContain('# Series anchor');
    expect(text).toContain('hand-drawn realistic');
    expect(text).toContain('# Previous shot');
    expect(text).toContain('Do NOT replay actions already completed');
  });

  it('emits nothing without anchor/prevShot', () => {
    expect(buildContinuityBlocks(baseInput())).toEqual([]);
  });
});

describe('buildAntiArtifactReminder / buildModeLine', () => {
  it('reminder names the quality rules section', () => {
    expect(buildAntiArtifactReminder()).toContain('Action, crowd and physics quality rules');
  });

  it('mode line matches the mode', () => {
    expect(buildModeLine('frames')).toContain('FL2VA');
    expect(buildModeLine('omni')).toContain('Ref2VA');
  });
});
