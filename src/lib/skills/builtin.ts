import sceneUnderstanding from '../../../skill-templates/scene_understanding.md?raw';
import sceneBeatPlanning from '../../../skill-templates/scene_beat_planning.md?raw';
import shotPlanning from '../../../skill-templates/shot_planning.md?raw';
import videoPromptWriting from '../../../skill-templates/video_prompt_writing.md?raw';
import imagePromptWriting from '../../../skill-templates/image_prompt_writing.md?raw';
import qualityReview from '../../../skill-templates/quality_review.md?raw';
import chapterEventExtraction from '../../../skill-templates/chapter_event_extraction.md?raw';
import { registerBuiltinSkill, resolveSkill } from './skill-loader';
import type { ResolvedSkill } from '@/types/skill';
import { useStoryPlanningStore } from '@/stores/story-planning-store';

const BUILTINS = [
  sceneUnderstanding,
  sceneBeatPlanning,
  shotPlanning,
  videoPromptWriting,
  imagePromptWriting,
  qualityReview,
  chapterEventExtraction,
];

let initialized = false;

export async function ensureBuiltinSkills(): Promise<void> {
  if (initialized) return;
  for (const content of BUILTINS) await registerBuiltinSkill(content);
  initialized = true;
}

export async function getBuiltinSkill(id: string): Promise<ResolvedSkill> {
  await ensureBuiltinSkills();
  return resolveSkill(id, {});
}

/** Resolves project/user overrides while preserving the builtin fallback. */
export async function getPlanningSkill(id: string, projectId: string): Promise<ResolvedSkill> {
  await ensureBuiltinSkills();
  const binding = useStoryPlanningStore.getState().skillBindings[id];
  if (binding?.enabled === false) return resolveSkill(id, {});
  return resolveSkill(id, { projectId }, binding?.version);
}
