import { describe, expect, it } from 'vitest';
import {
  H3_AUDIO_DESIGN_RULES,
  assessH3Soundscape,
  extractH3Soundscape,
} from '@/lib/h3/audio-prompt';

/**
 * 真实回归样本（浊世武尊1 · 分镜 1 码头全景）：
 * 同一视觉提示词，只换音频段。失败版出持续机械噪音，成功版音频干净。
 */
const FAILED_SOUNDSCAPE = `Short, separate water slaps against the bank and hull sides, each with a clean start and stop and real gaps of near-silence between them; occasional single timber creaks as two hulls press and release, never a continuous creak bed. At most two layers at once (near water slap, distant water slap), with clear distance and volume differences. One low dull horn from far downriver at about 00:05.000, single and brief, then gone. No hiss, no static, no steady hum, no long reverb tail; the final second fades toward near-silence. No human voices at any point.`;

const CLEAN_SOUNDSCAPE = `Calm daytime riverside ambience: a soft, continuous wash of river water, gentle lapping against stone and timber, natural open-air room tone with air and depth. Occasional single soft wooden knock as two hulls touch. One distant low boat horn far downriver, single and brief. Natural documentary location sound, wide stereo, clean and warm, low intensity throughout.`;

function codesFor(soundscape: string): string[] {
  return assessH3Soundscape(soundscape).map((i) => i.code);
}

describe('H3 audio soundscape rules (real-project regression)', () => {
  it('flags the failed soundscape for negation, absence, choreography and event density', () => {
    const codes = codesFor(FAILED_SOUNDSCAPE);
    expect(codes).toContain('AUDIO_NEGATION');
    expect(codes).toContain('AUDIO_ABSENCE');
    expect(codes).toContain('AUDIO_CHOREOGRAPHY');
    expect(codes).toContain('AUDIO_EVENT_DENSITY');
    for (const issue of assessH3Soundscape(FAILED_SOUNDSCAPE)) {
      expect(issue.fix.length).toBeGreaterThan(10);
    }
  });

  it('accepts the clean soundscape that generated artifact-free audio', () => {
    expect(codesFor(CLEAN_SOUNDSCAPE)).toEqual([]);
  });

  it('marks the fixable audio issues as auto-fixable so a repair rewrite runs', () => {
    const auto = assessH3Soundscape(FAILED_SOUNDSCAPE)
      .filter((i) => i.severity !== 'low')
      .every((i) => i.autoFix === true);
    expect(auto).toBe(true);
  });

  it('flags an over-long sound script that reads like a per-second event list', () => {
    const long = `${CLEAN_SOUNDSCAPE} ${CLEAN_SOUNDSCAPE} ${CLEAN_SOUNDSCAPE}`;
    expect(codesFor(long)).toContain('AUDIO_OVERSCRIPTED');
  });

  it('does not treat a continuous ambience or "throughout" as a defect', () => {
    expect(codesFor('A soft, continuous river ambience stays present throughout, low intensity.')).toEqual([]);
  });

  it('flags per-event scheduling with timecodes and alternating cadence', () => {
    const codes = codesFor('One soft knock at the 03.00-second mark, then the lapping returns in slow alternation.');
    expect(codes).toContain('AUDIO_CHOREOGRAPHY');
  });

  it('flags near-silence and fade-outs as absence', () => {
    expect(codesFor('Water laps, then fades toward near-silence over the last second.')).toContain('AUDIO_ABSENCE');
  });

  it('skips N/A and empty soundscapes', () => {
    expect(assessH3Soundscape('N/A')).toEqual([]);
    expect(assessH3Soundscape('')).toEqual([]);
  });
});

describe('extractH3Soundscape', () => {
  it('extracts only the soundscape section, not the music field', () => {
    const prompt = `detailed_description:
Water laps the bank.
overall_soundscape:
A soft river wash, low intensity.
non_diegetic_music:
N/A`;
    expect(extractH3Soundscape(prompt)).toBe('A soft river wash, low intensity.');
  });

  it('returns null when the section is missing or empty', () => {
    expect(extractH3Soundscape('no sections here')).toBeNull();
    expect(extractH3Soundscape('overall_soundscape:\nnon_diegetic_music:\nN/A')).toBeNull();
  });
});

describe('H3_AUDIO_DESIGN_RULES', () => {
  it('states the positive-only rule and bans negation, absence and scheduling', () => {
    expect(H3_AUDIO_DESIGN_RULES).toContain('one continuous natural ambience');
    expect(H3_AUDIO_DESIGN_RULES).toContain('NEVER write negative audio clauses');
    expect(H3_AUDIO_DESIGN_RULES).toContain('NEVER describe absence');
    expect(H3_AUDIO_DESIGN_RULES).toContain('NEVER schedule sound');
    // 不能再把"离散事件 + 近静音"当规范
    expect(H3_AUDIO_DESIGN_RULES).not.toContain('gaps of near-silence');
  });
});
