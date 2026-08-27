import { canonicalHash } from '@/lib/story-planning/hash';
import {
  ArtifactTypeSchema,
  PromptBundleSetExampleSchema,
  QualityReviewSchema,
  SceneUnderstandingSchema,
  ShotPlanExampleSchema,
  StoryBeatPlanExampleSchema,
} from '@/lib/story-planning/contracts';
import { ChapterEventPlanSchema } from '@/lib/novel/event-extractor';
import type { ResolvedSkill, SkillFrontmatter, SkillSource, SkillValidationResult } from '@/types/skill';

const schemaByArtifactType = {
  'scene-understanding': SceneUnderstandingSchema,
  'story-beat-plan': StoryBeatPlanExampleSchema,
  'shot-plan': ShotPlanExampleSchema,
  'prompt-bundle': PromptBundleSetExampleSchema,
  'quality-review': QualityReviewSchema,
  'chapter-event-plan': ChapterEventPlanSchema,
};

function parseHeaderValue(value: string): string {
  return value.trim().replace(/^['"]|['"]$/g, '');
}

export async function parseSkill(content: string, source: SkillSource): Promise<SkillValidationResult> {
  if (content.length > 64 * 1024) return { valid: false, errors: ['Skill body exceeds 64 KB'] };
  if (/(?:authorization\s*:\s*bearer|api[_-]?key\s*[:=]|sk-[a-z0-9_-]{8,})/i.test(content)) {
    return { valid: false, errors: ['Skill contains sensitive credential-like content'] };
  }
  const match = content.match(/^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/);
  if (!match) return { valid: false, errors: ['Skill frontmatter is missing'] };
  const values: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const separator = line.indexOf(':');
    if (separator <= 0) continue;
    values[line.slice(0, separator).trim()] = parseHeaderValue(line.slice(separator + 1));
  }
  const required = ['id', 'version', 'artifactTypes', 'language', 'updatedAt'];
  const errors = required.filter(key => !values[key]).map(key => 'Missing frontmatter: ' + key);
  if (values.version && !/^\d+\.\d+\.\d+$/.test(values.version)) errors.push('version must be semver');
  if (errors.length) return { valid: false, errors };
  const allowed = new Set(required);
  const unknown = Object.keys(values).filter(key => !allowed.has(key));
  if (unknown.length) return { valid: false, errors: ['Unknown frontmatter: ' + unknown.join(', ')] };
  const frontmatter: SkillFrontmatter = {
    id: values.id,
    version: values.version,
    artifactTypes: values.artifactTypes.split(',').map(item => item.trim()).filter(Boolean),
    language: values.language,
    updatedAt: values.updatedAt,
  };
  for (const artifactType of frontmatter.artifactTypes) {
    if (!ArtifactTypeSchema.safeParse(artifactType).success) errors.push('Unknown artifact type: ' + artifactType);
  }
  if (errors.length) return { valid: false, errors };
  const hash = await canonicalHash(content);
  const skill: ResolvedSkill = { ...frontmatter, content, contentHash: hash, source };
  return { valid: true, errors: [], skill };
}

function examplesSection(content: string): string | undefined {
  const header = /^# Examples\s*$/m.exec(content);
  if (!header || header.index === undefined) return undefined;
  const rest = content.slice(header.index + header[0].length);
  const nextHeading = /^#\s/m.exec(rest);
  return nextHeading?.index === undefined ? rest : rest.slice(0, nextHeading.index);
}

export async function validateSkillExamples(content: string): Promise<SkillValidationResult> {
  const parsed = await parseSkill(content, 'user');
  if (!parsed.valid || !parsed.skill) return parsed;
  const section = examplesSection(content);
  if (!section) return { ...parsed, exampleResults: [] };
  const blocks = [...section.matchAll(/```json\s*([\s\S]*?)\s*```/gi)].map(match => match[1]);
  if (!blocks.length) return { ...parsed, valid: false, errors: ['# Examples must contain at least one JSON code block'], exampleResults: [] };
  const errors: string[] = [];
  const exampleResults: NonNullable<SkillValidationResult['exampleResults']> = [];
  for (const block of blocks) {
    let value: unknown;
    try {
      value = JSON.parse(block);
    } catch {
      errors.push('Example is not valid JSON');
      continue;
    }
    const matchingTypes = parsed.skill.artifactTypes.filter(type => schemaByArtifactType[type as keyof typeof schemaByArtifactType].safeParse(value).success);
    if (!matchingTypes.length) {
      errors.push('Example does not match declared artifact type: ' + parsed.skill.artifactTypes.join(', '));
      for (const artifactType of parsed.skill.artifactTypes) exampleResults.push({ artifactType, valid: false });
      continue;
    }
    for (const artifactType of matchingTypes) exampleResults.push({ artifactType, valid: true });
  }
  return { ...parsed, valid: errors.length === 0, errors, exampleResults };
}
