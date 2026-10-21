import { describe, expect, it } from 'vitest';
import { mapPlanToShots } from '@/lib/story-planning/mapper';

describe('plan mapper', () => {
  it('preserves approved duration and prompt bundle provenance in Moyin shots', () => {
    const shots = mapPlanToShots({
      projectId: 'p1', episodeId: 'ep_1', sceneId: 'scene_1', sceneLocation: '客厅', episodeIndex: 1,
      runId: 'run_1', promptArtifactId: 'art_prompt', reviewArtifactId: 'art_review', sourceHash: 'hash', startIndex: 1,
      shotPlan: {
        totalDuration: 14,
        shots: [{
          id: 'planned_1', order: 1, beatId: 'beat_1', sourceText: '甲沉默。', narrativeFunction: 'aftermath',
          shotPurpose: '保留余韵', action: '甲缓慢放下信件。', visualDescription: '中近景', shotSize: 'MCU',
          cameraAngle: 'eye', cameraPosition: '正前方', cameraMovement: 'static', movementSpeed: 'static',
          characterBlocking: '甲居中', visualFocus: '手中的信件', rhythm: '克制停顿', duration: 14,
          durationReason: '需要留出读信和情绪反应', durationSource: 'ai', startState: '拿着信', endState: '放下信', needsEndFrame: false,
          continuity: { axis: '正面轴线', screenSide: { 甲: 'center' } },
        }],
      },
      prompts: {
        bundles: [{
          plannedShotId: 'planned_1', imagePrompt: 'start', imagePromptZh: '首帧',
          videoPrompt: '0-14s he slowly lowers the letter', videoPromptZh: '0-14 秒他缓慢放下信件',
          promptSections: { actionTimeline: [{ range: '0-14s', action: 'lower letter' }], characterPerformance: 'silent', objectChanges: 'letter lowers', camera: 'static', audio: 'room tone' },
          promptQuality: { dynamicVerbCount: 2, hasCameraMotion: false, hasStateTransition: true, hasAudio: true },
        }],
      },
    });
    expect(shots[0].duration).toBe(14);
    expect(shots[0].videoPromptZh).toContain('0-14');
    expect(shots[0].promptTimeline).toEqual([{ range: '0-14s', action: 'lower letter' }]);
    expect(shots[0].planning?.plannedShotId).toBe('planned_1');
  });

  it('carries every field the preview shows into the applied shot', () => {
    // 历史缺陷：预览窗显示的起止状态、拍摄角度、运动速度、时长依据在写入项目时全部消失，
    // 用户看到的是「预览很详细、落下的分镜很简陋」。
    const shots = mapPlanToShots({
      projectId: 'p1', episodeId: 'ep_1', sceneId: 'scene_1', sceneLocation: '客厅', episodeIndex: 1,
      runId: 'run_1', promptArtifactId: 'art_prompt', reviewArtifactId: 'art_review', sourceHash: 'hash', startIndex: 1,
      shotPlan: {
        totalDuration: 9,
        shots: [{
          id: 'planned_1', order: 1, beatId: 'beat_1', sourceText: '她进门。', narrativeFunction: 'setup',
          shotPurpose: '交代空间', action: '她跨进侧门。', visualDescription: '中全景', shotSize: 'MLS',
          cameraAngle: 'eye', cameraPosition: '侧门内侧', cameraMovement: 'dolly-in', movementSpeed: 'slow',
          characterBlocking: '居中', visualFocus: '门框', rhythm: '沉稳', duration: 9,
          durationReason: '需要两步走位', durationSource: 'ai', startState: '门外', endState: '棺前停步', needsEndFrame: true,
          continuity: { axis: '正面轴线', screenSide: { 甲: 'center' } },
        }],
      },
      prompts: { bundles: [] },
    });

    expect(shots[0].startState).toBe('门外');
    expect(shots[0].endState).toBe('棺前停步');
    expect(shots[0].cameraAngle).toBe('eye-level');
    expect(shots[0].movementSpeed).toBe('slow');
    expect(shots[0].durationReason).toBe('需要两步走位');
    expect(shots[0].durationSource).toBe('ai');
  });

  it('does not invent an angle or speed when the plan uses unknown values', () => {
    // 归一化只做确定性映射：对不上就不写，避免污染后续生图参数
    const shots = mapPlanToShots({
      projectId: 'p1', episodeId: 'ep_1', sceneId: 'scene_1', sceneLocation: '客厅', episodeIndex: 1,
      runId: 'run_1', promptArtifactId: 'art_prompt', reviewArtifactId: 'art_review', sourceHash: 'hash', startIndex: 1,
      shotPlan: {
        totalDuration: 5,
        shots: [{
          id: 'planned_1', order: 1, beatId: 'beat_1', sourceText: '甲沉默。', narrativeFunction: 'aftermath',
          shotPurpose: '保留余韵', action: '甲放下信。', visualDescription: '中近景', shotSize: 'MCU',
          cameraAngle: '从云层俯冲而下', cameraPosition: '正前方', cameraMovement: 'static', movementSpeed: 'static',
          characterBlocking: '甲居中', visualFocus: '信', rhythm: '克制', duration: 5,
          durationReason: '留白', durationSource: 'ai', startState: '拿着信', endState: '放下信', needsEndFrame: false,
          continuity: { axis: '正面轴线', screenSide: { 甲: 'center' } },
        }],
      },
      prompts: { bundles: [] } as never,
    });

    expect(shots[0].cameraAngle).toBeUndefined();
    // 'static' 不映射成近似速度：静止已由 cameraMovement 表达
    expect(shots[0].movementSpeed).toBeUndefined();
  });

  it('attaches the per-shot quality issues so the shot list can explain 「待修订」', () => {
    const shots = mapPlanToShots({
      projectId: 'p1', episodeId: 'ep_1', sceneId: 'scene_1', sceneLocation: '堂屋', episodeIndex: 1,
      runId: 'run_1', promptArtifactId: 'a1', reviewArtifactId: 'a2', sourceHash: 'h', startIndex: 1,
      shotPlan: {
        totalDuration: 12,
        shots: [
          {
            id: 'planned_1', order: 1, beatId: 'beat_1', sourceText: '甲沉默。', narrativeFunction: 'aftermath',
            shotPurpose: '保留余韵', action: '甲放下信。', visualDescription: '中近景', shotSize: 'MCU',
            cameraAngle: 'eye', cameraPosition: '正前方', cameraMovement: 'static', movementSpeed: 'static',
            characterBlocking: '甲居中', visualFocus: '信', rhythm: '克制', duration: 6,
            durationReason: '留白', durationSource: 'ai', startState: '拿着信', endState: '放下信', needsEndFrame: false,
            continuity: { axis: '正面轴线', screenSide: { 甲: 'center' } },
          },
          {
            id: 'planned_2', order: 2, beatId: 'beat_1', sourceText: '甲起身。', narrativeFunction: 'turn',
            shotPurpose: '推进', action: '甲起身。', visualDescription: '中景', shotSize: 'MS',
            cameraAngle: 'eye', cameraPosition: '正前方', cameraMovement: 'static', movementSpeed: 'static',
            characterBlocking: '甲居中', visualFocus: '椅子', rhythm: '果断', duration: 6,
            durationReason: '完成起身', durationSource: 'ai', startState: '坐着', endState: '站起', needsEndFrame: false,
            continuity: { axis: '正面轴线', screenSide: { 甲: 'center' } },
          },
        ],
      },
      prompts: { bundles: [] } as never,
      blockingShotIds: new Set(['planned_2']),
      reviewIssues: [
        { code: 'TIMELINE_GAP', severity: 'warning', message: '动作时间线未覆盖到结尾', plannedShotId: 'planned_1' },
        { code: 'MISSING_END_FRAME', severity: 'error', message: '需要尾帧但没有尾帧提示词', plannedShotId: 'planned_2', suggestedFix: '补写尾帧提示词' },
      ],
    });

    expect(shots[0].planning?.reviewIssues).toEqual([
      { code: 'TIMELINE_GAP', severity: 'warning', message: '动作时间线未覆盖到结尾', field: undefined, suggestedFix: undefined },
    ]);
    expect(shots[1].planning?.reviewStatus).toBe('blocked');
    expect(shots[1].planning?.reviewIssues?.[0].code).toBe('MISSING_END_FRAME');
  });

  it('resolves planned character names to existing script character ids', () => {
    const shots = mapPlanToShots({
      projectId: 'p1', episodeId: 'ep_1', sceneId: 'scene_1', sceneLocation: '客厅', episodeIndex: 1,
      runId: 'run_1', promptArtifactId: 'art_prompt', reviewArtifactId: 'art_review', sourceHash: 'hash', startIndex: 1,
      characters: [{ id: 'character_lin', name: '林舟' }],
      shotPlan: {
        totalDuration: 6,
        shots: [{
          id: 'planned_2', order: 1, beatId: 'beat_1', sourceText: '林舟转身。', narrativeFunction: 'turn',
          shotPurpose: '表现人物决定', action: '林舟转身离开。', visualDescription: '中景', shotSize: 'MS',
          cameraAngle: 'eye', cameraPosition: '正前方', cameraMovement: 'static', movementSpeed: 'static',
          characterBlocking: '林舟居中', visualFocus: '林舟的背影', rhythm: '果断', duration: 6,
          durationReason: '完成转身动作', durationSource: 'ai', startState: '面对镜头', endState: '背对镜头', needsEndFrame: false,
          continuity: { axis: '正面轴线', screenSide: { 林舟: 'center' } },
        }],
      },
      prompts: { bundles: [] },
    });

    expect(shots[0].characterNames).toEqual(['林舟']);
    expect(shots[0].characterIds).toEqual(['character_lin']);
  });

  it('marks only the flagged shots as blocked, leaving the rest usable', () => {
    // 门禁是逐镜头标记而非整集否决：一个镜头有问题不该让同集 55 个镜头全部作废
    const plan = {
      totalDuration: 6,
      shots: [{
        id: 'planned-1', order: 1, beatId: 'beat_1', sourceText: '林舟转身。', narrativeFunction: 'turn',
        shotPurpose: '表现人物决定', action: '林舟转身离开。', visualDescription: '中景', shotSize: 'MS',
        cameraAngle: 'eye', cameraPosition: '正前方', cameraMovement: 'static', movementSpeed: 'static',
        characterBlocking: '林舟居中', visualFocus: '林舟的背影', rhythm: '果断', duration: 6,
        durationReason: '完成转身动作', durationSource: 'ai', startState: '面对镜头', endState: '背对镜头', needsEndFrame: false,
        continuity: { axis: '正面轴线', screenSide: { 林舟: 'center' } },
      }],
    } as never;

    const blocked = mapPlanToShots({
      projectId: 'p', episodeId: 'ep_1', sceneId: 'scene_1', sceneLocation: '堂屋', episodeIndex: 1,
      shotPlan: plan, prompts: { bundles: [] } as never, runId: 'run_1',
      promptArtifactId: 'a1', reviewArtifactId: 'a2', sourceHash: 'h', startIndex: 1,
      blockingShotIds: new Set(['planned-1']),
    });
    expect(blocked[0].planning?.reviewStatus).toBe('blocked');

    const clean = mapPlanToShots({
      projectId: 'p', episodeId: 'ep_1', sceneId: 'scene_1', sceneLocation: '堂屋', episodeIndex: 1,
      shotPlan: plan, prompts: { bundles: [] } as never, runId: 'run_1',
      promptArtifactId: 'a1', reviewArtifactId: 'a2', sourceHash: 'h', startIndex: 1,
      warningShotIds: new Set(['planned-1']),
    });
    expect(clean[0].planning?.reviewStatus).toBe('warning');
  });
});
