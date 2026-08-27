import { z } from 'zod';
import { useScriptStore } from '@/stores/script-store';
import { useStoryPlanningStore } from '@/stores/story-planning-store';
import type { AgentTool } from '../agent-tool-registry';

export const reviewShotPlanTool: AgentTool<{ runId: string }, { passed: boolean; score: number; issueCount: number }> = {
  name: 'review_shot_plan',
  description: 'Read the validated quality review for a structured shot plan.',
  sideEffect: 'read',
  inputSchema: z.object({ runId: z.string().min(1) }),
  outputSchema: z.object({ passed: z.boolean(), score: z.number(), issueCount: z.number().int().nonnegative() }),
  async execute(input, context) {
    const run = useStoryPlanningStore.getState().getRun(input.runId);
    if (!run || run.projectId !== context.projectId || !run.review) throw new Error('SHOT_PLAN_REVIEW_NOT_FOUND');
    return { passed: run.review.passed, score: run.review.score, issueCount: run.review.issues.length };
  },
};

export const previewShotChangesTool: AgentTool<{ runId: string }, { added: number; replaced: number; existing: number }> = {
  name: 'preview_shot_changes',
  description: 'Summarize the episode-level change that an approved plan would make.',
  sideEffect: 'read',
  inputSchema: z.object({ runId: z.string().min(1) }),
  outputSchema: z.object({ added: z.number().int().nonnegative(), replaced: z.number().int().nonnegative(), existing: z.number().int().nonnegative() }),
  async execute(input, context) {
    const run = useStoryPlanningStore.getState().getRun(input.runId);
    const project = useScriptStore.getState().projects[context.projectId];
    if (!run || !project || run.projectId !== context.projectId) throw new Error('SHOT_PLAN_NOT_FOUND');
    const episode = project.scriptData?.episodes.find(item => item.index === run.episodeIndex);
    const existing = episode ? project.shots.filter(shot => shot.episodeId === episode.id).length : 0;
    return { added: run.previewShots.length, replaced: existing, existing };
  },
};
