import { describe, expect, it } from 'vitest';
import { reviewScenePlan } from '@/lib/story-planning/quality-reviewer';

const VALID_IMAGE_PROMPT_ZH = '中近景，机位平视略仰，主体位于画面左侧三分之一处。室内一盏顶灯自上而下提供暖黄柔光，右侧墙面落入阴影，明暗对比明确。前景是虚焦的木桌边缘，中景为人物半身，背景墙面形成纵深层次。整体色调冷灰偏暖，低饱和，手绘动画质感，笔触边缘清晰。';
const VALID_IMAGE_PROMPT_EN = "Medium close-up, eye-level slightly tilted up, subject placed on the left third. A single warm ceiling lamp casts soft top light while the right wall falls into shadow, giving clear contrast. Foreground is a defocused table edge, midground the subject's torso, background wall adds depth. Cool grey palette with warm accents, low saturation, hand-drawn animation look with crisp brush edges.";

const shot = {
  id: 'shot_1', order: 1, beatId: 'beat_1', sourceText: '甲抬头。', narrativeFunction: 'turn' as const,
  shotPurpose: '发现', action: '甲抬头看门。', visualDescription: '中景', shotSize: 'MS',
  cameraAngle: 'eye', cameraPosition: '侧前方', cameraMovement: 'slow push', movementSpeed: 'slow' as const,
  characterBlocking: '甲左门右', visualFocus: '甲和门', rhythm: '停顿', duration: 5,
  durationReason: '动作和停顿', durationSource: 'ai' as const, startState: '低头', endState: '抬头', needsEndFrame: true,
  continuity: { axis: '视线轴', screenSide: { 甲: 'left' as const } },
};

describe('first-frame prompt review', () => {
  it('fails the scene when it exceeds the model-declared shot budget', () => {
    const overBudgetPlan = { totalDuration: 10, shots: [
      { ...shot, id: 'shot_1', order: 1, duration: 5, needsEndFrame: false },
      { ...shot, id: 'shot_2', order: 2, duration: 5, needsEndFrame: false, continuity: { ...shot.continuity, previousShotId: 'shot_1' } },
    ] };
    const bundles = [
      { ...makeBundle(VALID_IMAGE_PROMPT_ZH, VALID_IMAGE_PROMPT_EN).bundles[0], plannedShotId: 'shot_1' },
      { ...makeBundle(VALID_IMAGE_PROMPT_ZH, VALID_IMAGE_PROMPT_EN).bundles[0], plannedShotId: 'shot_2' },
    ];
    const review = reviewScenePlan(overBudgetPlan, { bundles } as never, 1);
    const issue = review.issues.find(issue => issue.code === 'SCENE_SHOT_BUDGET_EXCEEDED');
    expect(issue?.severity).toBe('error');
    expect(review.passed).toBe(false);
  });

  const plan = { totalDuration: 5, shots: [{ ...shot, needsEndFrame: false }] };
  const makeBundle = (imagePromptZh: string, imagePrompt: string) => ({
    bundles: [{
      plannedShotId: 'shot_1', imagePrompt: imagePrompt, imagePromptZh,
      videoPrompt: '0-5s he looks up', videoPromptZh: '0-5 秒他抬头',
      promptSections: { actionTimeline: [{ range: '0-5s', action: 'look up' }], characterPerformance: '', objectChanges: '', camera: '', audio: '' },
      promptQuality: { dynamicVerbCount: 1, hasCameraMotion: true, hasStateTransition: true, hasAudio: false },
    }],
  });

  it('accepts a first-frame prompt that covers the required elements', () => {
    const review = reviewScenePlan(plan, makeBundle(VALID_IMAGE_PROMPT_ZH, VALID_IMAGE_PROMPT_EN) as never);
    expect(review.issues.map(issue => issue.code)).toEqual([]);
    expect(review.passed).toBe(true);
  });

  it('blocks a one-line atmospheric first frame', () => {
    // 修的就是这条：首帧曾只被要求是"一个字符串"，于是退化成一句氛围描述也能过门禁
    const review = reviewScenePlan(plan, makeBundle('昏暗灵堂，气氛压抑，老道长冲出阻拦。', 'A dim hall.') as never);
    const codes = review.issues.map(issue => issue.code);
    expect(codes).toContain('IMAGE_PROMPT_TOO_SHORT');
    expect(codes).toContain('IMAGE_PROMPT_LACKS_ELEMENTS');
    expect(review.passed).toBe(false);
  });

  it('blocks vague filler words standing in for concrete description', () => {
    const vague = '电影感大片，高清8K，专业摄影，画面极具氛围感与冲击力，整体非常精致。'
      + '人物站在房间中央，是电影级的杰作，光影绝佳，构图完美，值得收藏。';
    const review = reviewScenePlan(plan, makeBundle(vague, VALID_IMAGE_PROMPT_EN) as never);
    expect(review.issues.map(issue => issue.code)).toContain('IMAGE_PROMPT_VAGUE');
  });

  it('does not flag ordinary English words that merely contain a short vague token', () => {
    // 真实事故：裸子串匹配让 "wit·hdr·awing" 命中 hdr，把一条 400+ 字的优质首帧提示词判成空泛词
    const en = 'Medium close-up. Foreground: a pale hand withdrawing from the coffin lid. '
      + 'Midground: her profile. Background: the hall in shadow. Warm candlelight from the left, '
      + 'cool moonlight from the window. Low saturation, cool grey palette with warm accents, crisp brush edges.';
    const review = reviewScenePlan(plan, makeBundle(VALID_IMAGE_PROMPT_ZH, en) as never);
    expect(review.issues.map(issue => issue.code)).not.toContain('IMAGE_PROMPT_VAGUE');
  });

  it('still flags genuine vague filler, but only as a warning', () => {
    const vagueWithStyleAnchor = `${VALID_IMAGE_PROMPT_ZH} 整体呈电影感，达到 4K 水准。`;
    const review = reviewScenePlan(plan, makeBundle(vagueWithStyleAnchor, VALID_IMAGE_PROMPT_EN) as never);
    const issue = review.issues.find(item => item.code === 'IMAGE_PROMPT_VAGUE');
    expect(issue?.severity).toBe('warning');
    expect(review.passed).toBe(true);
  });

  it('warns when the first frame describes motion instead of a single instant', () => {
    const moving = VALID_IMAGE_PROMPT_ZH.replace('主体位于画面左侧三分之一处', '主体逐渐走向画面左侧三分之一处');
    const review = reviewScenePlan(plan, makeBundle(moving, VALID_IMAGE_PROMPT_EN) as never);
    const issue = review.issues.find(item => item.code === 'IMAGE_PROMPT_NOT_STATIC');
    expect(issue?.severity).toBe('warning');
    // warning 不应阻断写入
    expect(review.passed).toBe(true);
  });
});

describe('rendered timeline parsing', () => {
  // 真实事故：提示词结尾用散文补了台词时间（"台词落在0s-8s"），
  // 旧实现把全部时间范围当成阶段序列，破坏了首尾相接判定，
  // 把一条完整覆盖 0→13s 的时间线误判成"未覆盖到镜头结束"。
  const proseShot = { ...shot, needsEndFrame: false, duration: 13, dialogue: '' };
  const proseBundle = (videoPromptZh: string, videoPrompt: string) => ({
    bundles: [{
      plannedShotId: 'shot_1',
      imagePromptZh: VALID_IMAGE_PROMPT_ZH,
      imagePrompt: VALID_IMAGE_PROMPT_EN,
      videoPromptZh,
      videoPrompt,
      promptSections: {
        actionTimeline: [
          { range: '0-5s', action: 'a' },
          { range: '5-8s', action: 'b' },
          { range: '8-13s', action: 'c' },
        ],
        characterPerformance: '', objectChanges: '', camera: '', audio: '',
      },
      promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
    }],
  });

  it('accepts a complete timeline even when the prose mentions extra time ranges', () => {
    const zh = '0s-5s：她站定开口。5s-8s：她抬眼逼问。8s-13s：父亲的身影压过来。'
      + '声音：香灰细响、衣料摩擦。孔雨绵的台词落在0s-8s，父亲的台词落在10s-12s。';
    const en = '0s-5s: she speaks. 5s-8s: she looks up. 8s-13s: the father looms. '
      + 'Audio: ash and fabric. Dialogue sits at 0s-8s and 10s-12s.';
    const review = reviewScenePlan({ totalDuration: 13, shots: [proseShot] }, proseBundle(zh, en) as never);
    expect(review.issues.map(issue => issue.code)).not.toContain('VIDEO_PROMPT_RENDERED_TIMELINE_INCOMPLETE');
    expect(review.passed).toBe(true);
  });

  it('still reports an incomplete timeline as a non-blocking warning', () => {
    const zh = '0s-3s：她站定。3s-6s：她开口。6s-8s：她抬眼。';
    const review = reviewScenePlan({ totalDuration: 13, shots: [proseShot] }, proseBundle(zh, zh) as never);
    const issue = review.issues.find(item => item.code === 'VIDEO_PROMPT_RENDERED_TIMELINE_INCOMPLETE');
    expect(issue?.severity).toBe('warning');
    // 自由文本上的正则不该阻断：权威约束是结构化 actionTimeline
    expect(review.issues.some(item => item.code === 'VIDEO_PROMPT_TIMELINE_INCOMPLETE')).toBe(false);
  });

  it('does not treat first-frame element coverage as a blocker', () => {
    const thin = '昏暗灵堂，老道长站在棺前。';
    const review = reviewScenePlan(
      { totalDuration: 13, shots: [proseShot] },
      { bundles: [{ ...proseBundle('', '').bundles[0], imagePromptZh: thin, imagePrompt: 'A dim hall.' }] } as never,
    );
    const issue = review.issues.find(item => item.code === 'IMAGE_PROMPT_LACKS_ELEMENTS');
    expect(issue?.severity).toBe('warning');
  });
});

describe('quality review', () => {
  it('blocks plans that need an end frame but do not include its prompts', () => {
    const review = reviewScenePlan({ totalDuration: 5, shots: [shot] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: VALID_IMAGE_PROMPT_EN, imagePromptZh: VALID_IMAGE_PROMPT_ZH,
        videoPrompt: '0-5s he looks up', videoPromptZh: '0-5 秒他抬头',
        promptSections: { actionTimeline: [{ range: '0-5s', action: 'look up' }], characterPerformance: '', objectChanges: '', camera: '', audio: '' },
        promptQuality: { dynamicVerbCount: 1, hasCameraMotion: true, hasStateTransition: true, hasAudio: false },
      }],
    });
    expect(review.passed).toBe(false);
    expect(review.issues.map(issue => issue.code)).toContain('END_FRAME_PROMPT_MISSING');
  });

  it('blocks a plan whose duration total or continuity reference is internally inconsistent', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, continuity: { ...shot.continuity, previousShotId: 'missing' } }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: VALID_IMAGE_PROMPT_EN, imagePromptZh: VALID_IMAGE_PROMPT_ZH, endFramePrompt: 'end', endFramePromptZh: '尾帧',
        videoPrompt: '0-5s he looks up', videoPromptZh: '0-5 秒他抬头',
        promptSections: { actionTimeline: [{ range: '0-5s', action: 'look up' }], characterPerformance: '', objectChanges: '', camera: '', audio: '' },
        promptQuality: { dynamicVerbCount: 1, hasCameraMotion: true, hasStateTransition: true, hasAudio: false },
      }],
    });
    expect(review.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['TOTAL_DURATION_MISMATCH', 'CONTINUITY_REFERENCE_INVALID']));
    expect(review.passed).toBe(false);
  });

  it('requires a 15-second shot to use multiple action phases', () => {
    const review = reviewScenePlan({ totalDuration: 15, shots: [{ ...shot, duration: 15, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: VALID_IMAGE_PROMPT_EN, imagePromptZh: VALID_IMAGE_PROMPT_ZH,
        videoPrompt: '0-15s she walks toward the doorway as the camera follows.',
        videoPromptZh: '0-15 秒，她朝门口走去，镜头跟随。',
        promptSections: {
          actionTimeline: [{ range: '0-15s', action: '她迟疑地朝门口走去。' }],
          characterPerformance: '她握紧衣角，脚步放慢。',
          objectChanges: '门帘被风吹动。',
          camera: '镜头持续跟随。',
          audio: '风声与脚步声。',
        },
        promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
      }],
    });

    expect(review.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      'VIDEO_PROMPT_TIMELINE_TOO_COARSE',
      'VIDEO_PROMPT_RENDERED_TIMELINE_TOO_COARSE',
    ]));
  });

  it('accepts complete Chinese and English natural-language time ranges', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, duration: 12, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: VALID_IMAGE_PROMPT_EN, imagePromptZh: VALID_IMAGE_PROMPT_ZH,
        videoPrompt: 'From 0s to 12s, she walks toward the doorway as the camera follows.',
        videoPromptZh: '从 0 秒到 12 秒，她朝门口走去，镜头跟随。',
        promptSections: {
          actionTimeline: [{ range: '从0秒到12秒', action: '她朝门口走去。' }],
          characterPerformance: '她迟疑迈步。', objectChanges: '门帘被风吹动。', camera: '镜头持续跟随。', audio: '风声与脚步声。',
        },
        promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
      }],
    });

    expect(review.passed).toBe(true);
  });

  it('keeps mixed timeline formats in the order they appear in the delivered prompt', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, duration: 12, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: VALID_IMAGE_PROMPT_EN, imagePromptZh: VALID_IMAGE_PROMPT_ZH,
        videoPrompt: '0-4s she approaches; From 4s to 8s she reaches the doorway; 8-12s she pauses as the camera settles.',
        videoPromptZh: '0-4 秒她走近；从 4 秒到 8 秒她抵达门口；8-12 秒她停下，镜头随之稳定。',
        promptSections: {
          actionTimeline: [{ range: '0-12s', action: '她走近门口后停下。' }],
          characterPerformance: '她走近后停下。', objectChanges: '门帘微动。', camera: '镜头持续跟随。', audio: '脚步与风声。',
        },
        promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
      }],
    });

    expect(review.passed).toBe(true);
  });

  it('accepts ranges that repeat the time unit at both endpoints', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, duration: 12, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: VALID_IMAGE_PROMPT_EN, imagePromptZh: VALID_IMAGE_PROMPT_ZH,
        videoPrompt: '0s-4s she approaches; 4s-8s she reaches the doorway; 8s-12s she pauses.',
        videoPromptZh: '0秒-4秒她走近；4秒-8秒她抵达门口；8秒-12秒她停下。',
        promptSections: {
          actionTimeline: [
            { range: '0s-4s', action: '她走近。' },
            { range: '4s-8s', action: '她抵达门口。' },
            { range: '8s-12s', action: '她停下。' },
          ],
          characterPerformance: '她走近后停下。', objectChanges: '门帘微动。', camera: '镜头持续跟随。', audio: '脚步与风声。',
        },
        promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
      }],
    });

    expect(review.passed).toBe(true);
  });

  it('blocks delivered prompts whose displayed time ranges do not continuously cover the shot', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, duration: 12, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: VALID_IMAGE_PROMPT_EN, imagePromptZh: VALID_IMAGE_PROMPT_ZH,
        videoPrompt: '1-4s she hesitates. 4-8s the curtain sways. 8-12s the camera settles on the doorway.',
        videoPromptZh: '1-4 秒，她迟疑。4-8 秒，门帘摆动。8-12 秒，镜头停在门口。',
        promptSections: {
          actionTimeline: [
            { range: '0-4s', action: '她迟疑迈步。' },
            { range: '4-8s', action: '门帘摆动。' },
            { range: '8-12s', action: '镜头落在门口。' },
          ],
          characterPerformance: '她迟疑迈步。',
          objectChanges: '门帘在风中摆动。',
          camera: '镜头跟随并停在门口。',
          audio: '低沉风声与脚步声。',
        },
        promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
      }],
    });

    expect(review.issues.map(issue => issue.code)).toContain('VIDEO_PROMPT_RENDERED_TIMELINE_INCOMPLETE');
  });

  it('leaves visual-motion adequacy to the semantic model review', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, duration: 12, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: VALID_IMAGE_PROMPT_EN, imagePromptZh: VALID_IMAGE_PROMPT_ZH,
        videoPrompt: '0-4s slow dolly in. 4-8s hold the dolly. 8-12s settle on the doorway.',
        videoPromptZh: '0-4 秒缓慢推进。4-8 秒保持推进。8-12 秒停在门口。',
        promptSections: {
          actionTimeline: [
            { range: '0-4s', action: '镜头开始缓慢推进。' },
            { range: '4-8s', action: '镜头持续推进。' },
            { range: '8-12s', action: '镜头停在门口。' },
          ],
          characterPerformance: '',
          objectChanges: '',
          camera: '镜头从中景缓慢推进到门口。',
          audio: '低沉风声。',
        },
        promptQuality: { dynamicVerbCount: 3, hasCameraMotion: true, hasStateTransition: true, hasAudio: true },
      }],
    });

    expect(review.issues.map(issue => issue.code)).not.toContain('VIDEO_PROMPT_MOTION_INSUFFICIENT');
    expect(review.issues.map(issue => issue.code)).not.toContain('VIDEO_PROMPT_AUDIO_MISSING');
  });

  it('accepts a long prompt whose three continuous phases render two visual motion tracks', () => {
    const review = reviewScenePlan({ totalDuration: 12, shots: [{ ...shot, duration: 12, needsEndFrame: false }] }, {
      bundles: [{
        plannedShotId: 'shot_1', imagePrompt: VALID_IMAGE_PROMPT_EN, imagePromptZh: VALID_IMAGE_PROMPT_ZH,
        videoPrompt: '0-4s she hesitates and takes a step as the camera tracks behind her. 4-8s her grip tightens while the curtain sways and focus shifts toward the doorway. 8-12s she slows to a stop as the camera settles on the doorway.',
        videoPromptZh: '0-4 秒，她迟疑迈步，镜头从身后跟随。4-8 秒，她攥紧衣角，门帘随风摆动，焦点移向门口。8-12 秒，她放慢脚步停住，镜头落在门口。',
        promptSections: {
          actionTimeline: [
            { range: '0-4s', action: '她迟疑地迈出一步。' },
            { range: '4-8s', action: '她攥紧衣角，视线移向门口。' },
            { range: '8-12s', action: '她放慢脚步，在门前停住。' },
          ],
          characterPerformance: '她先迟疑迈步，中段攥紧衣角，最后在门前停住。',
          objectChanges: '门帘在风中摆动，门口逐渐成为视觉落点。',
          camera: '镜头从身后跟随，跟焦移向门口，最后稳定停住。',
          audio: '低沉风声、衣料摩擦和脚步压过碎石的声音。',
        },
        promptQuality: { dynamicVerbCount: 0, hasCameraMotion: false, hasStateTransition: false, hasAudio: false },
      }],
    });

    expect(review.passed).toBe(true);
  });
});

/**
 * 尾帧质检维度。
 * 背景：整条链路此前只有首帧有写作规则与检查，尾帧只查"存在与否"，
 * 于是尾帧经常退化成首帧的同义改写或过程截帧，而下游视频模型的首尾帧模式
 * 正是把这张图当尾帧输入。
 */
describe('end-frame prompt review', () => {
  const VALID_END_FRAME_ZH = '中近景，平视，机位与首帧同。甲已抬头看向门口，双手仍垂在身侧。室内顶灯自上而下的暖黄柔光保持与首帧一致，右侧墙面落入阴影。前景是虚焦的木桌边缘，中景为甲的上半身，背景墙面形成纵深层次。整体色调冷灰偏暖，低饱和，手绘动画质感，笔触边缘清晰。';
  const VALID_END_FRAME_EN = 'Medium close-up at eye level, same camera position as the first frame. Jia has raised his head toward the doorway with hands still at his sides. The warm ceiling light keeps the same top-down soft quality, the right wall stays in shadow. Foreground is a defocused table edge, midground his torso, background wall adds depth. Cool grey palette with warm accents, low saturation, hand-drawn animation look with crisp brush edges.';

  const endFrameBundle = (endFramePromptZh: string, endFramePrompt: string) => ({
    bundles: [{
      plannedShotId: 'shot_1', imagePrompt: VALID_IMAGE_PROMPT_EN, imagePromptZh: VALID_IMAGE_PROMPT_ZH,
      videoPrompt: '0-5s he looks up', videoPromptZh: '0-5 秒他抬头',
      endFramePrompt, endFramePromptZh,
      promptSections: { actionTimeline: [{ range: '0-5s', action: 'look up' }], characterPerformance: '', objectChanges: '', camera: '', audio: '' },
      promptQuality: { dynamicVerbCount: 1, hasCameraMotion: true, hasStateTransition: true, hasAudio: false },
    }],
  }) as never;

  it('accepts an end frame that matches the shot endState with all elements', () => {
    // shot.endState = '抬头'：尾帧必须体现出这个状态，且七类要素齐备
    const review = reviewScenePlan({ totalDuration: 5, shots: [shot] }, endFrameBundle(VALID_END_FRAME_ZH, VALID_END_FRAME_EN));
    expect(review.issues.map(issue => issue.code)).toEqual([]);
  });

  it('blocks a one-line end frame even though it exists', () => {
    const review = reviewScenePlan({ totalDuration: 5, shots: [shot] }, endFrameBundle('尾帧，安静。', 'The end frame.'));
    const codes = review.issues.map(issue => issue.code);
    expect(codes).toContain('END_FRAME_PROMPT_TOO_SHORT');
    expect(codes).toContain('END_FRAME_LACKS_ELEMENTS');
    expect(review.passed).toBe(false);
  });

  it('flags an end frame written as a continuous process', () => {
    const process = `甲逐渐抬起头，然后转身走向门口，随后停下。${VALID_END_FRAME_ZH}`;
    const review = reviewScenePlan({ totalDuration: 5, shots: [shot] }, endFrameBundle(process, VALID_END_FRAME_EN));
    expect(review.issues.map(issue => issue.code)).toContain('END_FRAME_NOT_STATIC');
  });

  it('leaves endState consistency to the semantic review instead of a lexical guess', () => {
    // 词面启发式无法判断"尾帧是否体现了 endState"（共用"双手"这类通用词就会漏判），
    // 一致性判定统一交给 semantic-reviewer，结构质检只负责形状类缺陷。
    const longEndStateShot = { ...shot, endState: '甲已抬头看向门口，双手垂在身侧' };
    const unrelated = VALID_END_FRAME_ZH.replace('甲已抬头看向门口，双手仍垂在身侧', '甲仍低头伏在桌面上，双手握着杯子');
    const review = reviewScenePlan({ totalDuration: 5, shots: [longEndStateShot] }, endFrameBundle(unrelated, VALID_END_FRAME_EN));
    expect(review.issues.map(item => item.code)).not.toContain('END_FRAME_STATE_MISMATCH');
  });

  it('notices an end frame written for a shot that does not need one', () => {
    const review = reviewScenePlan(
      { totalDuration: 5, shots: [{ ...shot, needsEndFrame: false }] },
      endFrameBundle(VALID_END_FRAME_ZH, VALID_END_FRAME_EN),
    );
    const issue = review.issues.find(item => item.code === 'END_FRAME_PROMPT_UNEXPECTED');
    expect(issue?.severity).toBe('info');
    // info 不参与评分与门禁
    expect(review.passed).toBe(true);
  });
});
