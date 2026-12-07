// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * H3 音频段（overall_soundscape）写作规则与质量检查
 *
 * 结论来自实拍对比（浊世武尊 码头全景，同一视觉提示词只改音频段）：
 *
 * 失败版本（旧规范写法，出持续机械噪音）：
 *   "Short, separate water slaps ... each with a clean start and stop and real gaps of
 *    near-silence ... At most two layers ... One low dull horn ... at about 00:05.000 ...
 *    No hiss, no static, no steady hum, no long reverb tail; the final second fades toward
 *    near-silence. No human voices at any point."
 *
 * 成功版本（正向描述，音频干净）：
 *   "Calm daytime riverside ambience: a soft, continuous wash of river water, gentle lapping
 *    against stone and timber, natural open-air room tone with air and depth. Occasional
 *    single soft wooden knock as two hulls touch. One distant low boat horn far downriver,
 *    single and brief. Natural documentary location sound, wide stereo, clean and warm,
 *    low intensity throughout."
 *
 * 三个机制（按影响排序）：
 * 1. 否定式描述会把这些概念本身送进音频分支：文本条件的音频分支基本不处理否定，
 *    hiss / static / hum 是音频语料里的高频"噪声类"词，写进提示词等于给出噪声先验；
 *    "no long reverb tail" 反而暗示了 reverb。
 * 2. 要求"近乎无声/留白/淡出"会触发噪声门与底噪：模型必须在空档里填东西，最省事的
 *    填充就是低频嗡鸣或规律性咔哒；动态包络描述会被渲染成压缩器泵动。
 * 3. 逐声排程（时间码、each with a clean start and stop、in slow alternation、交替/循环）
 *    会被理解成周期性循环音效，听起来像机器在规律敲击；木料 creak / squeak 尤其容易
 *    合成出金属/机械质感。
 *
 * 因此本模块的规则是：**正向描述"听到什么"，不描述"不要听到什么"，也不排程、不留白**。
 * 一条连续的自然环境底噪是解药而非病根——它占据了噪声底，模型就不必用嗡鸣填空。
 */

/** 与 prompt-rewriter 的 H3QualityIssue 结构一致（避免循环依赖，单独定义） */
export interface H3AudioIssue {
  severity: 'high' | 'medium' | 'low';
  code: string;
  message: string;
  fix: string;
  autoFix?: boolean;
}

/**
 * 注入改写提示词的音频写作规则（两种模式共用，放在 user prompt 末尾保持高显著度）。
 */
export const H3_AUDIO_DESIGN_RULES = `# Audio writing rules (overall_soundscape — apply in every mode)
Write the diegetic soundtrack the way a location recordist would describe a clean take: say what IS heard, positively.
- Base: one continuous natural ambience stated by source + texture + space + level, e.g. "a soft, continuous wash of river water, gentle lapping against stone and timber, natural open-air room tone with air and depth, low intensity".
- Accents: at most two or three sparse accents as plain noun phrases, e.g. "a single soft wooden knock", "one distant low boat horn, single and brief". Never count, number, schedule or time them.
- Space and tone, positively: "close and soft", "far and faint", "wide stereo", "clean and warm", "low intensity throughout".
- NEVER write negative audio clauses (no X / without X / X-free / "none of"): the audio branch renders the named thing instead of removing it. If something must be excluded, omit it rather than naming it.
- NEVER describe absence — silence, gaps, near-silence, fade-out, dying away, "then gone": the audio branch fills empty time with low hum, clicks or compressor pumping. Write quiet as "low intensity", not as a lack of sound.
- NEVER schedule sound: no timecodes or "at the 05.00-second mark" inside the soundscape, no "each with a clean start and stop", no "in slow alternation", no "repeating / loop / periodic / rhythmic".
- Sound mentioned inside shot paragraphs follows the same rule: at most one short positive clause per shot ("the river laps softly against the stone bank"), never a per-shot event schedule.
- non_diegetic_music stays N/A unless the user asked for score.`;

/** 音频缺陷词的否定式描述（no hiss / without noise / 无底噪 …） */
const NEGATED_DEFECT = /\b(?:no|not|never|without|avoid|free of|zero)\b[^.;!?]{0,60}\b(?:hiss\w*|static|hum\w*|drone|buzz\w*|noise|reverb\w*|echo\w*|distortion|clipping|crackl\w*|click\w*|pop\w*|whine|rumble|murmur|chatter|voices?|music)\b/i;
const DEFECT_FREE_ADJECTIVE = /\b(?:hiss|static|hum|noise|reverb|distortion|artifact)[- ]free\b/i;
const ZH_NEGATED_DEFECT = /(?:无|没有|不含|不要|避免|禁止|杜绝)[^。；！？]{0,20}(?:杂音|底噪|噪点|噪音|电流声|嘶声|嗡鸣|回声|混响|失真|爆音|人声|音乐)/;

/** 留白 / 淡出 / 消失（会被底噪和压缩器呼吸填满） */
const ABSENCE = /\b(?:near[- ]?silence|silence|silent gaps?|gaps? of (?:near[- ]?)?silence|fade(?:s|d)?(?: out| away| off| to| toward)|fading (?:out|away)|dies? away|dying away|trails? off|trailing off|ring(?:s|ing)? out|then gone|falls? silent|fall silent)\b/i;
const ZH_ABSENCE = /(?:近乎无声|接近静音|静音间隙|无声的间隙|淡出|渐弱|渐隐|声音消失|归于寂静|安静下来)/;

/** 逐声排程（时间码、逐声起止、交替、循环、固定间隔） */
const SCHEDULE = /\b(?:\d{1,2}:\d{2}(?:\.\d{1,3})?|\d+(?:\.\d+)?[- ]second mark|each (?:with|one) (?:a )?(?:clean|sharp|hard|clear)? ?(?:start|stop|hit)|clean starts? and stops?|hard starts?|in (?:slow|quick|regular) alternation|alternat(?:e|es|ing)|at regular intervals|every \d+(?:\.\d+)? seconds|on a loop|loop(?:s|ing)?|repeating|repetitive|rhythmic|periodic(?:al)?|metronom\w*)\b/i;
const ZH_SCHEDULE = /(?:交替|每隔|循环|周期性|有节奏地|逐声|一声接一声)/;

/** 音效事件名词（用于密度检查：事件过多 → 周期性循环音效） */
const SOUND_EVENT = /\b(?:taps?|tapping|slaps?|laps?|lapping|creaks?|creaking|squeaks?|knocks?|knocking|thuds?|clanks?|bangs?|splashes?|splash|rustles?|clicks?|beeps?|horns?|whistles?|chimes?|rattles?)\b/gi;
const SOUND_EVENT_DENSITY_LIMIT = 5;
const SOUNDSCAPE_WORD_LIMIT = 80;

/**
 * 从完整 H3 提示词中取出 overall_soundscape 段内容。
 * 与改写/校验使用同一段边界：overall_soundscape → non_diegetic_music。
 */
export function extractH3Soundscape(prompt: string): string | null {
  const text = prompt || '';
  const header = /overall_soundscape\s*:/i.exec(text);
  if (!header) return null;
  let rest = text.slice(header.index + header[0].length);
  const end = /\n\s*non_diegetic_music\s*:/i.exec(rest);
  if (end) rest = rest.slice(0, end.index);
  const body = rest.trim();
  return body ? body : null;
}

/**
 * 检查音频段是否仍在"给音频模型下指令"（否定 / 留白 / 排程 / 事件过密）。
 * 这些写法会直接变成持续机械噪音，属于可自动修复的 medium 风险。
 */
export function assessH3Soundscape(soundscape: string): H3AudioIssue[] {
  const text = (soundscape || '').trim();
  if (!text || /^n\/?a\.?$/i.test(text)) return [];

  const issues: H3AudioIssue[] = [];

  if (NEGATED_DEFECT.test(text) || DEFECT_FREE_ADJECTIVE.test(text) || ZH_NEGATED_DEFECT.test(text)) {
    issues.push({
      severity: 'medium',
      code: 'AUDIO_NEGATION',
      message: '音频段写了否定式的缺陷词（no hiss / no static / no hum / no reverb…）：音频分支基本不处理否定，这些词本身会成为噪声先验，渲染成持续的机械底噪。',
      fix: '删除所有否定式音频描述，改为正向描述实际听到的声音（来源 + 质感 + 空间 + 强度）。需要排除的缺陷交给平台或后期，不要写进提示词。',
      autoFix: true,
    });
  }

  if (ABSENCE.test(text) || ZH_ABSENCE.test(text)) {
    issues.push({
      severity: 'medium',
      code: 'AUDIO_ABSENCE',
      message: '音频段写了静音 / 间隙 / 淡出 / 渐弱 / 声音消失：模型必须用底噪或压缩器泵动填满留白，听感就是机械噪音。',
      fix: '不要写留白与淡出。用一条连续的自然环境底噪 + 稀疏点缀表达安静，用 "low intensity throughout" 表达低音量，而不是用 silence / fade。',
      autoFix: true,
    });
  }

  if (SCHEDULE.test(text) || ZH_SCHEDULE.test(text)) {
    issues.push({
      severity: 'medium',
      code: 'AUDIO_CHOREOGRAPHY',
      message: '音频段在给每一声排程（时间码 / 逐声起止 / 交替 / 循环 / 固定间隔）：会被理解成周期性循环音效，听起来像机器规律敲击。',
      fix: '删除时间码与排程措辞，把点缀写成不带时间的名词短语（a single soft knock / one distant boat horn），总数不超过 2-3 个。',
      autoFix: true,
    });
  }

  const eventCount = (text.match(SOUND_EVENT) || []).length;
  if (eventCount > SOUND_EVENT_DENSITY_LIMIT) {
    issues.push({
      severity: 'low',
      code: 'AUDIO_EVENT_DENSITY',
      message: `音频段列出 ${eventCount} 个音效事件，密度过高：事件一多，模型倾向输出周期性循环音效而不是自然环境声。`,
      fix: '保留一条环境底噪 + 2-3 个稀疏点缀，删除同类音效的重复罗列（尤其 creak / squeak / tap / slap 连写）。',
    });
  }

  const wordCount = text.split(/\s+/).filter(Boolean).length;
  if (wordCount > SOUNDSCAPE_WORD_LIMIT) {
    issues.push({
      severity: 'low',
      code: 'AUDIO_OVERSCRIPTED',
      message: `音频段 ${wordCount} 词，已经是一份逐声脚本：音频分支会把长事件清单渲染成规律循环音效。`,
      fix: '压缩到 2-3 句：一句连续环境底噪（来源 + 质感 + 空间 + 强度）+ 1-2 句稀疏点缀；删除按镜头/按秒的声音安排。',
    });
  }

  return issues;
}
