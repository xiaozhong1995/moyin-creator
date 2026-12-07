import { describe, expect, it } from 'vitest';
import { assessH3PromptQuality, feedbackFixesFor, H3_FEEDBACK_ISSUES } from '@/lib/h3/prompt-rewriter';
import { H3_BASE_STRUCTURE_GUIDE, H3_REF_STRUCTURE_GUIDE } from '@/lib/h3/h3-skill-guide';

describe('H3_REF_STRUCTURE_GUIDE anti-artifact section', () => {
  it('contains the Action, crowd and physics quality rules section', () => {
    expect(H3_REF_STRUCTURE_GUIDE).toContain('Action, crowd and physics quality rules');
    expect(H3_REF_STRUCTURE_GUIDE).toContain('Name every visible person individually');
    expect(H3_REF_STRUCTURE_GUIDE).toContain('Serialize shared narrow paths');
    expect(H3_REF_STRUCTURE_GUIDE).toContain('nearer objects always occlude farther ones');
    expect(H3_REF_STRUCTURE_GUIDE).toContain('Set pieces exist from the first frame');
    expect(H3_REF_STRUCTURE_GUIDE).toContain('Crowd speech stays human');
    expect(H3_REF_STRUCTURE_GUIDE).toContain('Named individuals near crowds stay visible');
  });

  it('contains the Atmosphere / directing intent section', () => {
    expect(H3_REF_STRUCTURE_GUIDE).toContain('Atmosphere / directing intent');
    expect(H3_REF_STRUCTURE_GUIDE).toContain('express it as concrete visible and audible detail');
  });

  it('contains positive-only audio rules in both base and ref guides', () => {
    expect(H3_BASE_STRUCTURE_GUIDE).toContain('NEVER write negative audio clauses');
    expect(H3_BASE_STRUCTURE_GUIDE).toContain('ONE continuous natural ambience');
    expect(H3_REF_STRUCTURE_GUIDE).toContain('positive-only audio rule');
    // 旧规范把"离散事件 + 近静音"和"no hiss/no static"写死，正是机械底噪的来源
    expect(H3_BASE_STRUCTURE_GUIDE).not.toContain('state "no hiss, no static, no steady hum, no reverb tail"');
    expect(H3_REF_STRUCTURE_GUIDE).not.toContain('gaps of near-silence');
  });

  it('asks for emptiness to be stated positively instead of by negation', () => {
    expect(H3_REF_STRUCTURE_GUIDE).toContain('Express emptiness and absence positively');
    expect(H3_REF_STRUCTURE_GUIDE).not.toContain('contains NO people; ignore its people');
  });

  it('contains the Visual accent / impact frames section', () => {
    expect(H3_REF_STRUCTURE_GUIDE).toContain('Visual accent / impact frames');
    expect(H3_REF_STRUCTURE_GUIDE).toContain('Bind the change to a concrete contact event');
    expect(H3_REF_STRUCTURE_GUIDE).toContain('about 0.1 seconds');
  });
});

describe('assessH3PromptQuality', () => {
  it('passes a clean prompt with physics, spacing and anti-vanish rules', () => {
    const clean = `subject_definitions:
<subject_4> is exactly three porters — Porter A, Porter B, Porter C.
summary:
[video continuation + reference generation] Three porters carry sacks.
retention_analysis:
<subject_4>: fully_preserved - keep the three porters.
detailed_description:
The barge hull is solid; the gangplank is the only walkable connection; no person or sack passes through the barge; nearer objects always occlude farther ones. The gangplank carries exactly one porter at a time; the next porter steps on only after the previous porter has stepped onto the barge deck. Porter A carries his sack, dumps it onto the mound where it comes to rest, then turns immediately and walks back across the empty plank, remaining fully visible; no porter ever disappears after unloading; the porters walk single file with a gap of at least one body-width and their bodies never touch or overlap.
overall_soundscape:
Work chant.
non_diegetic_music:
N/A`;
    expect(assessH3PromptQuality(clean)).toEqual([]);
  });

  it('flags crossing crowd instructions as high risk', () => {
    const risky = `detailed_description:
Two lines of porters cross and brush past each other on the narrow gangplank, the line stretching unbroken, while another line files back to the barges.`;
    const issues = assessH3PromptQuality(risky);
    expect(issues.some((i) => i.code === 'CROWD_CROSSING' && i.severity === 'high')).toBe(true);
  });

  it('flags missing solid/occlusion rules when people perform physical actions', () => {
    const noPhysics = `detailed_description:
Porter A carries a hemp sack up the gangplank and dumps it onto the cargo mound, then the porters file back in a long line.`;
    const issues = assessH3PromptQuality(noPhysics);
    expect(issues.some((i) => i.code === 'NO_PHYSICS_RULES' && i.severity === 'high')).toBe(true);
  });

  it('warns about missing spacing for a simple walking person', () => {
    const noSpacing = `detailed_description:
A woman walks through the hall.`;
    const issues = assessH3PromptQuality(noSpacing);
    expect(issues.some((i) => i.code === 'NO_SPACING' && i.severity === 'medium')).toBe(true);
  });

  it('does not flag negated physics rules such as "no one passes through the hull"', () => {
    const safe = `detailed_description:
No person or sack passes through the barge hull; the gangplank is solid and every porter stays on its surface.`;
    const issues = assessH3PromptQuality(safe);
    expect(issues.some((i) => i.code === 'CROWD_CROSSING')).toBe(false);
    expect(issues.some((i) => i.code === 'NO_PHYSICS_RULES')).toBe(false);
  });

  it('warns about vanishing risk when unloading without follow-through language', () => {
    const vanishRisk = `detailed_description:
Porter A carries a sack, dumps it onto the mound and stands still behind it.`;
    const issues = assessH3PromptQuality(vanishRisk);
    const vanishIssue = issues.find((i) => i.code === 'NO_ANTI_VANISH');
    expect(vanishIssue?.severity).toBe('medium');
    // 可自动修复：改写时会把 fix 注入修复重写，而不是只弹一条永不消失的警告
    expect(vanishIssue?.autoFix).toBe(true);
  });

  it('does not flag follow-through language such as "turns immediately and walks back"', () => {
    const withFollowThrough = `detailed_description:
Porter A carries a sack, dumps it onto the mound, turns immediately and walks back across the plank, remaining fully visible.`;
    const issues = assessH3PromptQuality(withFollowThrough);
    expect(issues.some((i) => i.code === 'NO_ANTI_VANISH')).toBe(false);
  });

  it('flags a soundscape written as negative audio instructions', () => {
    const bedPrompt = `overall_soundscape:
Water slaps the bank; no hiss, no static, no steady hum, and the last second fades to near-silence.
non_diegetic_music:
N/A`;
    const issues = assessH3PromptQuality(bedPrompt);
    expect(issues.some((i) => i.code === 'AUDIO_NEGATION' && i.severity === 'medium')).toBe(true);
    expect(issues.some((i) => i.code === 'AUDIO_ABSENCE')).toBe(true);
  });

  it('passes a positive continuous ambience with sparse accents', () => {
    const sparse = `overall_soundscape:
A soft, continuous wash of river water with gentle lapping, natural open-air room tone, low intensity throughout; one distant low boat horn, single and brief.
non_diegetic_music:
N/A`;
    const audioCodes = assessH3PromptQuality(sparse)
      .filter((i) => i.code.startsWith('AUDIO_'))
      .map((i) => i.code);
    expect(audioCodes).toEqual([]);
  });

  it('flags an impact-frame change without a recovery clause', () => {
    const noRecovery = `detailed_description:
命中时画面短暂切换为黑白漫画剪影，出拳手臂与接触位置可辨认。`;
    const issues = assessH3PromptQuality(noRecovery);
    expect(issues.some((i) => i.code === 'IMPACT_NO_RECOVERY' && i.severity === 'medium')).toBe(true);
  });

  it('passes an impact-frame change bound to a contact event with recovery', () => {
    const good = `detailed_description:
At the instant the fist touches the abdomen, a brief black-and-white comic silhouette appears for about 0.1 seconds, then instantly back to the original colors; the opponent folds and steps back, and the striker returns to guard.`;
    expect(assessH3PromptQuality(good).some((i) => i.code === 'IMPACT_NO_RECOVERY')).toBe(false);
  });

  it('flags a set prop without presence-from-first-frame language', () => {
    const flagpole = `detailed_description:
The flagpole appears as the camera moves toward the pailou.`;
    const issues = assessH3PromptQuality(flagpole);
    expect(issues.some((i) => i.code === 'PROP_SET_PRESENCE' && i.severity === 'medium')).toBe(true);
  });

  it('passes a set prop declared present from the first frame (negation-aware)', () => {
    const good = `detailed_description:
The flagpole is present from the first frame and fixed; the camera movement only reveals more of it, it never pops in or vanishes.`;
    expect(assessH3PromptQuality(good).some((i) => i.code === 'PROP_SET_PRESENCE')).toBe(false);
  });

  it('flags crowd-noise phrasing without distinct speech', () => {
    const noisy = `overall_soundscape:
人声鼎沸、议论纷纷的嘈杂声浪随之涌起，夹杂风声与旗杆吱呀声。
non_diegetic_music:
N/A`;
    const issues = assessH3PromptQuality(noisy);
    expect(issues.some((i) => i.code === 'CROWD_NOISE' && i.severity === 'medium')).toBe(true);
  });

  it('passes distinct one-at-a-time crowd speech', () => {
    const good = `overall_soundscape:
A hawker's call, then a question, then a reply — each a short clear phrase with a pause between; voices stay intelligible human speech, no murmur.
non_diegetic_music:
N/A`;
    expect(assessH3PromptQuality(good).some((i) => i.code === 'CROWD_NOISE')).toBe(false);
  });

  it('flags a named character behind the crowd without separation language', () => {
    const occluded = `detailed_description:
傅觉民立于人群后侧偏右，双手插兜，头部缓慢左右转动观察。`;
    const issues = assessH3PromptQuality(occluded);
    expect(issues.some((i) => i.code === 'NAMED_OCCLUDED' && i.severity === 'medium')).toBe(true);
  });

  it('passes a named character behind the crowd when separation is stated', () => {
    const safe = `detailed_description:
傅觉民立于人群后侧偏右，清晰可见于人群之上，与人群分离，绝不消失。`;
    expect(assessH3PromptQuality(safe).some((i) => i.code === 'NAMED_OCCLUDED')).toBe(false);
  });
});

describe('H3_FEEDBACK_ISSUES / feedbackFixesFor', () => {
  it('has unique codes with fix text for every feedback type', () => {
    const codes = H3_FEEDBACK_ISSUES.map((f) => f.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const f of H3_FEEDBACK_ISSUES) {
      expect(f.label.trim().length).toBeGreaterThan(0);
      expect(f.fix.trim().length).toBeGreaterThan(10);
    }
  });

  it('resolves known codes and ignores unknown ones', () => {
    const fixes = feedbackFixesFor(['OVERLAP', 'CLIPPING', 'NOT_A_REAL_CODE']);
    expect(fixes.map((f) => f.code).sort()).toEqual(['CLIPPING', 'OVERLAP']);
  });

  it('returns [] for null/empty feedback', () => {
    expect(feedbackFixesFor(null)).toEqual([]);
    expect(feedbackFixesFor(undefined)).toEqual([]);
    expect(feedbackFixesFor([])).toEqual([]);
  });
});
