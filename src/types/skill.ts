export type SkillSource = 'project' | 'user' | 'builtin';

export interface SkillFrontmatter {
  id: string;
  version: string;
  artifactTypes: string[];
  language: string;
  updatedAt: string;
}

export interface ResolvedSkill extends SkillFrontmatter {
  content: string;
  contentHash: string;
  source: SkillSource;
}

export interface SkillSummary {
  id: string;
  version: string;
  source: SkillSource;
  enabled: boolean;
  artifactTypes: string[];
}

export interface SkillBinding {
  version: string;
  enabled: boolean;
}

export interface SkillValidationResult {
  valid: boolean;
  errors: string[];
  skill?: ResolvedSkill;
  exampleResults?: Array<{ artifactType: string; valid: boolean }>;
}
