// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

const H3_HEADINGS = [
  'subject_definitions:',
  'summary:',
  'retention_analysis:',
  'detailed_description:',
  'overall_soundscape:',
  'non_diegetic_music:',
] as const;

const SOURCE_SECTION_SIGNALS: Array<{ source: RegExp; translated: RegExp; label: string }> = [
  { source: /画面设定|画面描述/, translated: /visual|scene|setting|cinematic/, label: '画面设定/画面描述' },
  { source: /动作与视频|动作摘要/, translated: /action|motion|movement|continuous|take/, label: '动作与视频' },
  { source: /叙事语境|场景原文|人物：/, translated: /narrative|context|story|character|dialogue/, label: '叙事语境' },
  { source: /场景时间/, translated: /night|day|dawn|dusk|time/, label: '场景时间' },
  { source: /场景氛围/, translated: /atmosphere|mood|warm|heavy|tense|quiet/, label: '场景氛围' },
  { source: /初始站位|人物调度/, translated: /position|blocking|standing|door|spatial|relation/, label: '初始站位与空间关系' },
  { source: /视觉焦点|焦点|转焦/, translated: /focus|rack focus|focal/, label: '视觉焦点' },
  { source: /节奏/, translated: /pace|rhythm|slow|pause/, label: '节奏' },
  { source: /镜头连续性|机位|景别|器材|速度/, translated: /camera|shot|lens|stabilizer|wide|medium|speed/, label: '镜头连续性' },
  { source: /对白/, translated: /dialogue|speech|spoken|speak/, label: '对白' },
  { source: /环境声/, translated: /soundscape|ambient|environmental|wind|insect/, label: '环境声' },
  { source: /音效/, translated: /sound effect|effect|creak|crackle|wheel/, label: '音效' },
  { source: /灯光|色温|景深/, translated: /light|lighting|color temperature|depth of field/, label: '灯光与景深' },
  { source: /避免/, translated: /avoid|without|must not|do not|no sudden/i, label: '避免项' },
];

function extractQuotedDialogue(source: string): string[] {
  return Array.from(source.matchAll(/[“"]([^”"]+)[”"]/g))
    .map((match) => match[1].trim())
    .filter((value) => /[\u3400-\u9fff]/.test(value) && value.length >= 4);
}

function upsertDetailedDescription(prompt: string, content: string): string {
  const lines = prompt.trim().split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim().toLowerCase() === 'detailed_description:');
  if (start < 0) return `${prompt.trim()}\n\ndetailed_description:\n${content}`.trim();

  const end = lines.findIndex((line, index) => index > start && /^(overall_soundscape|non_diegetic_music):$/i.test(line.trim()));
  const insertAt = end < 0 ? lines.length : end;
  lines.splice(insertAt, 0, '', content);
  return lines.join('\n').trim();
}

/**
 * H3 requires dialogue in its original language. Models occasionally omit a
 * quoted line while otherwise returning a valid English translation, so make
 * that required source material explicit before validating or persisting it.
 */
export function preserveH3SourceDialogue(source: string, translated: string): string {
  const missingDialogue = extractQuotedDialogue(source)
    .filter((dialogue) => !translated.includes(dialogue));
  if (!missingDialogue.length) return translated.trim();

  const dialogueBlock = [
    'Preserve the following original dialogue exactly in clear, standard Mandarin Chinese; do not translate, paraphrase, omit, or add words:',
    ...missingDialogue.map((dialogue) => `"${dialogue}"`),
  ].join('\n');
  return upsertDetailedDescription(translated, dialogueBlock);
}

function extractImportantNumbers(source: string): string[] {
  return Array.from(source.matchAll(/\b\d+(?:\.\d+)?/g), (match) => match[0])
    .filter((value, index, values) => values.indexOf(value) === index);
}

/**
 * Rejects an AI result that has structurally valid H3 headings but silently
 * turns the source brief into a short summary.
 */
export function validateH3TranslationFidelity(source: string, translated: string): { valid: boolean; issues: string[] } {
  const value = translated.trim();
  const issues: string[] = [];
  const sourceText = source.trim();

  for (const heading of H3_HEADINGS) {
    if (!value.toLowerCase().includes(heading)) issues.push(`缺少 ${heading} 段落`);
  }

  const sourceLength = sourceText.replace(/\s/g, '').length;
  const translatedLength = value.replace(/\s/g, '').length;
  if (sourceLength >= 900 && translatedLength < sourceLength * 0.28) {
    issues.push('英文结果明显短于中文原文，疑似发生摘要化');
  }

  for (const signal of SOURCE_SECTION_SIGNALS) {
    if (signal.source.test(sourceText) && !signal.translated.test(value.toLowerCase())) {
      issues.push(`未覆盖${signal.label}`);
    }
  }

  for (const dialogue of extractQuotedDialogue(sourceText)) {
    if (!value.includes(dialogue)) issues.push('对白未按原文保留');
  }

  for (const number of extractImportantNumbers(sourceText)) {
    if (!value.includes(number)) issues.push(`时间或参数 ${number} 未保留`);
  }

  return { valid: issues.length === 0, issues };
}
