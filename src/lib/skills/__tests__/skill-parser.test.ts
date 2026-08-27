import { describe, expect, it } from 'vitest';
import { parseSkill, validateSkillExamples } from '@/lib/skills/skill-parser';

describe('skill parser', () => {
  it('parses valid frontmatter and computes a content hash', async () => {
    const result = await parseSkill([
      '---',
      'id: shot_planning',
      'version: 1.0.0',
      'artifactTypes: shot-plan',
      'language: zh-CN',
      'updatedAt: 2026-08-26',
      '---',
      '# Rules',
      'Return JSON only.',
    ].join('\n'), 'builtin');
    expect(result.valid).toBe(true);
    expect(result.skill?.contentHash).toHaveLength(64);
  });

  it('rejects unknown metadata and invalid versions', async () => {
    const result = await parseSkill('---\nid: x\nversion: latest\nartifactTypes: shot-plan\nlanguage: zh\nupdatedAt: now\nextra: bad\n---\nbody', 'user');
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('semver');
  });

  it('rejects embedded secrets because Skills are shared prompt configuration', async () => {
    const result = await parseSkill('---\nid: x\nversion: 1.0.0\nartifactTypes: shot-plan\nlanguage: zh\nupdatedAt: 2026-08-26\n---\nAuthorization: Bearer sk-secret-value', 'user');
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('sensitive');
  });

  it('validates fenced examples against the declared frozen artifact schema', async () => {
    const result = await validateSkillExamples([
      '---',
      'id: shot_planning',
      'version: 1.0.0',
      'artifactTypes: shot-plan',
      'language: zh-CN',
      'updatedAt: 2026-08-26',
      '---',
      '# Examples',
      '```json',
      '{"totalDuration": 0, "shots": []}',
      '```',
    ].join('\n'));

    expect(result.valid).toBe(true);
    expect(result.exampleResults).toEqual([{ artifactType: 'shot-plan', valid: true }]);
  });

  it('rejects a declared Skill example that does not match its artifact type', async () => {
    const result = await validateSkillExamples([
      '---',
      'id: shot_planning',
      'version: 1.0.0',
      'artifactTypes: shot-plan',
      'language: zh-CN',
      'updatedAt: 2026-08-26',
      '---',
      '# Examples',
      '```json',
      '{"bundles": []}',
      '```',
    ].join('\n'));

    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('shot-plan');
  });
});
