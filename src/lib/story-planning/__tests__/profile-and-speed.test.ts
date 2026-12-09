import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLANNING_PROFILE,
  resolveEffectivePromptLanguage,
  resolvePlanningStrategy,
  runWithConcurrency,
} from '../profile';
import { reviewScenePlan } from '../quality-reviewer';
import type { PromptBundleSet, ShotPlan } from '../contracts';
import { shouldUseAIStructuredSplit, splitScriptTextIntoChunks } from '@/lib/script/smart-script-parser';

describe('story-planning profile and concurrency', () => {
  it('resolves fast, balanced, and thorough presets cleanly', () => {
    const fast = resolvePlanningStrategy({ preset: 'fast', concurrency: 6 });
    expect(fast.singlePassStoryboard).toBe(true);
    expect(fast.runShotMerge).toBe(false);
    expect(fast.repairOnlyErrors).toBe(true);
    expect(fast.runSemanticReview).toBe(false);
    expect(fast.promptBatchSize).toBe(6);

    const balanced = resolvePlanningStrategy(DEFAULT_PLANNING_PROFILE);
    expect(balanced.singlePassStoryboard).toBe(true);
    expect(balanced.concurrency).toBe(4);
    expect(balanced.repairOnlyErrors).toBe(true);

    const thorough = resolvePlanningStrategy({ preset: 'thorough', concurrency: 3 });
    expect(thorough.singlePassStoryboard).toBe(false);
    expect(thorough.runShotMerge).toBe(true);
    expect(thorough.runSemanticReview).toBe(true);
    expect(thorough.repairOnlyErrors).toBe(false);
  });

  it('respects project promptLanguage when profile is auto', () => {
    expect(resolveEffectivePromptLanguage('auto', 'zh')).toBe('zh');
    expect(resolveEffectivePromptLanguage('auto', 'en')).toBe('en');
    expect(resolveEffectivePromptLanguage('zh', 'zh+en')).toBe('zh');
  });

  it('bounds concurrency and preserves output order', async () => {
    let active = 0;
    let peak = 0;
    const inputs = [1, 2, 3, 4, 5, 6];
    const results = await runWithConcurrency(inputs, 2, async (value) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, (7 - value) * 5));
      active -= 1;
      return value * 10;
    });
    expect(peak).toBeLessThanOrEqual(2);
    expect(results).toEqual([10, 20, 30, 40, 50, 60]);
  });

  it('allows zh-only prompt bundles without failing English length check', () => {
    const shots: ShotPlan = {
      totalDuration: 5,
      shots: [{
        id: 's1-shot-1',
        order: 1,
        beatId: 'b1',
        sourceText: '林渊推窗看雨。',
        narrativeFunction: 'setup',
        shotPurpose: '建立雨夜氛围',
        action: '林渊推开木窗望向雨夜',
        visualDescription: '木楼二楼靠窗，孤灯摇曳',
        shotSize: '中景',
        cameraAngle: 'eye-level',
        cameraPosition: '右侧45度',
        cameraMovement: '缓慢前推',
        movementSpeed: 'slow',
        characterBlocking: '林渊站于左侧窗边',
        visualFocus: '窗外暴雨与人物侧脸',
        rhythm: '沉稳',
        duration: 5,
        durationReason: '推窗与停顿合计 5 秒',
        durationSource: 'ai',
        startState: '林渊右手搭在窗闩上',
        endState: '木窗半敞，雨珠溅在窗台',
        needsEndFrame: false,
        continuity: { axis: '窗在左人在中', screenSide: { 林渊: 'left' } },
      }],
    };
    const prompts: PromptBundleSet = {
      bundles: [{
        plannedShotId: 's1-shot-1',
        imagePromptZh: '中景，平视视角，机位在茶桌右前方四十五度。木质茶馆二楼靠窗，玄衣男子林渊立于左侧木格窗前，右手搭在铜窗闩上。暖黄油灯侧光照亮半脸，窗外冷蓝雨夜逆光勾勒肩线，前景虚化茶杯形成纵深层次，低饱和青灰琥珀影调，手绘国风赛璐璐质感。',
        imagePrompt: 'placeholder-en',
        videoPromptZh: '0s-5s：镜头缓慢前推，林渊推开木格窗，冷雨斜吹入室，油灯火苗晃动。音频：窗外急促雨声与木窗吱呀声。',
        videoPrompt: 'placeholder-en',
        promptSections: {
          actionTimeline: [{ range: '0s-5s', action: '林渊推窗，雨丝斜扑入室' }],
          characterPerformance: '神情戒备',
          objectChanges: '木窗半敞',
          camera: '缓慢前推',
          audio: '雨声与推窗声',
        },
        promptQuality: {
          dynamicVerbCount: 2,
          hasCameraMotion: true,
          hasStateTransition: true,
          hasAudio: true,
        },
      }],
    };

    const zhReview = reviewScenePlan(shots, prompts, 3, 'zh');
    expect(zhReview.passed).toBe(true);

    const bilingualReview = reviewScenePlan(shots, prompts, 3, 'zh+en');
    expect(bilingualReview.passed).toBe(false);
    expect(bilingualReview.issues.some(i => i.code === 'IMAGE_PROMPT_TOO_SHORT')).toBe(true);
  });

  it('triggers smart AI split for long non-standard prose and skips standard scripts', () => {
    const standardScript = '第一集\n1-1 日 内 茶馆\n林渊走进茶馆。\n1-2 夜 外 长街\n雨势渐大。';
    expect(shouldUseAIStructuredSplit(
      [{ episodeIndex: 1, title: '第一集', rawContent: standardScript, shotGenerationStatus: 'idle', scenes: [{ sceneHeader: '1-1', characters: [], content: 'a', dialogues: [], actions: [], subtitles: [] }, { sceneHeader: '1-2', characters: [], content: 'b', dialogues: [], actions: [], subtitles: [] }] }],
      standardScript,
    )).toBe(false);

    const longNovel = '大雨倾盆，林渊独自走在青石巷中。'.repeat(120);
    expect(shouldUseAIStructuredSplit([], longNovel)).toBe(true);
    expect(shouldUseAIStructuredSplit(
      [{ episodeIndex: 1, title: '第1集', rawContent: longNovel, shotGenerationStatus: 'idle', scenes: [{ sceneHeader: '场景1', characters: [], content: longNovel, dialogues: [], actions: [], subtitles: [] }] }],
      longNovel,
    )).toBe(true);

    const chunks = splitScriptTextIntoChunks(`${'第一段剧情。\n'.repeat(100)}\n${'第二段剧情。\n'.repeat(100)}`, 500);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every(c => c.length <= 520)).toBe(true);
  });
});
