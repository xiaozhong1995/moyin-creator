import { beforeAll, describe, expect, it } from 'vitest';
import { getBuiltinSkill } from '@/lib/skills/builtin';

/**
 * 内建技能是以 `?raw` 直接打进包里的 markdown，一旦 frontmatter 写坏
 * （缺字段、版本非 semver、artifactTypes 拼错），整条规划管线会在运行时报错，
 * 而单测里因为到处 mock 了 getPlanningSkill，反而发现不了。这里做一次真实解析。
 */
beforeAll(() => {
  // skill-loader 会读用户自定义技能，node 环境没有 localStorage
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    },
  });
});

describe('builtin skills', () => {
  it('registers every builtin skill and parses its frontmatter', async () => {
    for (const id of [
      'scene_understanding',
      'scene_beat_planning',
      'shot_planning',
      'video_prompt_writing',
      'image_prompt_writing',
      'quality_review',
      'chapter_event_extraction',
    ]) {
      const skill = await getBuiltinSkill(id);
      expect(skill.id, id).toBe(id);
      expect(skill.version, id).toMatch(/^\d+\.\d+\.\d+$/);
      expect(skill.contentHash, id).toHaveLength(64);
      expect(skill.content.length, id).toBeGreaterThan(50);
    }
  });

  it('keeps the first-frame skill bound to the prompt-bundle artifact', async () => {
    const skill = await getBuiltinSkill('image_prompt_writing');
    expect(skill.artifactTypes).toContain('prompt-bundle');
    // 七类要素必须逐条写在技能里，否则模型收不到"要写什么"的信号
    for (const element of ['景别与机位', '主体定格', '光线', '构图与景深', '环境与道具', '色彩与影调', '风格锚定']) {
      expect(skill.content, element).toContain(element);
    }
    // 空泛词禁则与双语等价要求都必须显式写出
    expect(skill.content).toContain('电影感');
    expect(skill.content).toContain('同等完整');
  });

  it('scopes the video skill to dynamic prompts only', async () => {
    const skill = await getBuiltinSkill('video_prompt_writing');
    expect(skill.content).toContain('image_prompt_writing');
  });

  it('documents end-frame rules in the skill that owns static frames', async () => {
    // 尾帧与首帧同标准：规则、双语等价、endState 对齐、只在 needsEndFrame 时输出，
    // 缺任何一条，模型都会把尾帧写成首帧的同义改写或过程截帧。
    const skill = await getBuiltinSkill('image_prompt_writing');
    for (const marker of ['尾帧', 'endFramePromptZh', 'endState', 'needsEndFrame']) {
      expect(skill.content, marker).toContain(marker);
    }
  });

  it('tells the quality reviewer to judge end frames against endState', async () => {
    const skill = await getBuiltinSkill('quality_review');
    expect(skill.content).toContain('尾帧');
    expect(skill.content).toContain('endState');
  });
});
