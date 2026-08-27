import { createProjectScopedStorage } from '@/lib/project-storage';
import { fileStorage } from '@/lib/indexed-db-storage';
import { parseSkill, validateSkillExamples } from './skill-parser';
import type { ResolvedSkill, SkillSummary, SkillValidationResult } from '@/types/skill';

const builtinSkills = new Map<string, ResolvedSkill>();
const userStorage = fileStorage;

function key(id: string, version?: string): string {
  return 'skill:' + id + ':' + (version || 'current');
}

export async function registerBuiltinSkill(content: string): Promise<SkillValidationResult> {
  const result = await parseSkill(content, 'builtin');
  if (result.valid && result.skill) builtinSkills.set(key(result.skill.id, result.skill.version), result.skill);
  return result;
}

async function loadUserSkills(): Promise<ResolvedSkill[]> {
  const raw = await userStorage.getItem('moyin-skills-user');
  if (!raw) return [];
  const values = JSON.parse(raw) as Record<string, string>;
  const result: ResolvedSkill[] = [];
  for (const content of Object.values(values)) {
    const parsed = await parseSkill(content, 'user');
    if (parsed.valid && parsed.skill) result.push(parsed.skill);
  }
  return result;
}

async function loadProjectSkills(projectId: string): Promise<ResolvedSkill[]> {
  const storage = createProjectScopedStorage('skills-project');
  const raw = await storage.getItem('moyin-skills-' + projectId);
  if (!raw) return [];
  const values = JSON.parse(raw) as Record<string, string>;
  const skills: ResolvedSkill[] = [];
  for (const content of Object.values(values)) {
    const parsed = await parseSkill(content, 'project');
    if (parsed.valid && parsed.skill) skills.push(parsed.skill);
  }
  return skills;
}

export async function saveUserSkill(content: string): Promise<SkillValidationResult> {
  const parsed = await validateSkillExamples(content);
  if (!parsed.valid || !parsed.skill) return parsed;
  const raw = await userStorage.getItem('moyin-skills-user');
  const values = raw ? JSON.parse(raw) as Record<string, string> : {};
  values[key(parsed.skill.id, parsed.skill.version)] = content;
  await userStorage.setItem('moyin-skills-user', JSON.stringify(values));
  return parsed;
}

export async function saveProjectSkill(projectId: string, content: string): Promise<SkillValidationResult> {
  const parsed = await validateSkillExamples(content);
  if (!parsed.valid || !parsed.skill) return parsed;
  const storage = createProjectScopedStorage('skills-project');
  const storageKey = 'moyin-skills-' + projectId;
  const raw = await storage.getItem(storageKey);
  const values = raw ? JSON.parse(raw) as Record<string, string> : {};
  values[key(parsed.skill.id, parsed.skill.version)] = content;
  await storage.setItem(storageKey, JSON.stringify(values));
  return parsed;
}

export async function removeProjectSkill(projectId: string, id: string): Promise<void> {
  const storage = createProjectScopedStorage('skills-project');
  const storageKey = 'moyin-skills-' + projectId;
  const raw = await storage.getItem(storageKey);
  if (!raw) return;
  const values = JSON.parse(raw) as Record<string, string>;
  for (const entry of Object.keys(values)) if (entry.startsWith('skill:' + id + ':')) delete values[entry];
  await storage.setItem(storageKey, JSON.stringify(values));
}

export async function removeUserSkill(id: string): Promise<void> {
  const raw = await userStorage.getItem('moyin-skills-user');
  if (!raw) return;
  const values = JSON.parse(raw) as Record<string, string>;
  for (const entry of Object.keys(values)) if (entry.startsWith('skill:' + id + ':')) delete values[entry];
  await userStorage.setItem('moyin-skills-user', JSON.stringify(values));
}

export async function resolveSkill(id: string, scope: { projectId?: string }, version?: string): Promise<ResolvedSkill> {
  const project = scope.projectId ? (await loadProjectSkills(scope.projectId)).find(skill => skill.id === id && (!version || skill.version === version)) : undefined;
  if (project) return project;
  const user = (await loadUserSkills()).find(skill => skill.id === id && (!version || skill.version === version));
  if (user) return user;
  const builtin = [...builtinSkills.values()].find(skill => skill.id === id && (!version || skill.version === version));
  if (builtin) return builtin;
  throw new Error('Skill not found: ' + id + (version ? '@' + version : ''));
}

export async function listSkills(scope: { projectId?: string }): Promise<SkillSummary[]> {
  const all = [...builtinSkills.values(), ...(await loadUserSkills()), ...(scope.projectId ? await loadProjectSkills(scope.projectId) : [])];
  const seen = new Map<string, ResolvedSkill>();
  for (const skill of all) seen.set(skill.id + '@' + skill.version, skill);
  return [...seen.values()].map(skill => ({ id: skill.id, version: skill.version, source: skill.source, enabled: true, artifactTypes: skill.artifactTypes }));
}

export async function validateSkill(content: string): Promise<SkillValidationResult> {
  return validateSkillExamples(content);
}
