import { describe, expect, it } from 'vitest';
import { validateH3Prompt } from '@/lib/h3/prompt-rewriter';

const omniPrompt = `subject_definitions:
<subject_1> is the woman from <Picture 1>; <Audio 1> is her voice; <Video 1> is the previous shot.
summary:
[reference generation] A woman continues walking through the hall.
retention_analysis:
<subject_1>: fully_preserved - keep the face.
<Picture 1>: fully_preserved - reproduce at the start.
<Audio 1>: reference - follow the timbre.
<Video 1>: partially_preserved - continue from its ending state.
detailed_description:
The video opens with the woman from <Picture 1> mid-step.
overall_soundscape:
Soft hall ambience, bound to <Audio 1>.
non_diegetic_music:
N/A`;

describe('validateH3Prompt', () => {
  it('accepts a valid omni prompt with image + audio + video references', () => {
    const violations = validateH3Prompt(omniPrompt, 'omni', 5, 1, [
      { kind: 'audio' },
      { kind: 'video' },
    ]);
    expect(violations).toEqual([]);
  });

  it('reports a missing <Video N> label for a video reference', () => {
    const withoutVideoLabel = omniPrompt.replace(/<Video 1>/g, '');
    const violations = validateH3Prompt(withoutVideoLabel, 'omni', 5, 1, [
      { kind: 'audio' },
      { kind: 'video' },
    ]);
    expect(violations.some((v) => v.includes('<Video 1>'))).toBe(true);
  });

  it('reports a <Video N> label that exceeds the provided video count', () => {
    const withExtraVideo = `${omniPrompt}\n<Video 2> ghost label.`;
    const violations = validateH3Prompt(withExtraVideo, 'omni', 5, 1, [
      { kind: 'audio' },
      { kind: 'video' },
    ]);
    expect(violations.some((v) => v.includes('超出参考视频数量'))).toBe(true);
  });

  it('treats plain audio refs with <Audio N> labels', () => {
    const violations = validateH3Prompt(omniPrompt, 'omni', 5, 1, [
      { kind: 'audio' },
    ]);
    // Video 1 未提供 → <Video 1> 标签超出数量，但 <Audio 1> 通过
    expect(violations.some((v) => v.includes('<Audio 1> 未在提示词中出现'))).toBe(false);
  });

  it('validates the FL2VA frames-mode first line', () => {
    const good = 'How the reference pictures align with the target video — Picture 1 at the 0.00-second mark, Picture 2 at the 5.00-second mark.\nintegrated_multimodal_description:\n...\noverall_soundscape:\n...\nnon_diegetic_music:\n...';
    expect(validateH3Prompt(good, 'frames', 5)).toEqual([]);

    const bad = 'A generic description without alignment.\nintegrated_multimodal_description:\n...\noverall_soundscape:\n...\nnon_diegetic_music:\n...';
    const violations = validateH3Prompt(bad, 'frames', 5);
    expect(violations.some((v) => v.includes('对齐指令'))).toBe(true);
  });
});
