import { z } from 'zod';
import { planEpisodeShots, applyEpisodeShotPlan } from '@/lib/story-planning/orchestration';
import type { AgentTool } from '../agent-tool-registry';

export const planEpisodeShotsTool: AgentTool<{ episodeIndex: number }, { runId: string; canApply: boolean; shotCount: number }> = {
  name: 'plan_episode_shots',
  description: 'Create a structured scene, beat, shot and prompt plan.',
  sideEffect: 'draft',
  inputSchema: z.object({ episodeIndex: z.number().int().positive() }),
  outputSchema: z.object({ runId: z.string(), canApply: z.boolean(), shotCount: z.number() }),
  async execute(input, context) {
    const run = await planEpisodeShots(context.projectId, input.episodeIndex);
    return { runId: run.runId, canApply: run.canApply, shotCount: run.previewShots.length };
  },
};

export const applyShotPlanTool: AgentTool<{ runId: string; approval: { approvedAt: number; projectVersion: number; sourceHash: string; note?: string } }, { runId: string; applied: boolean }> = {
  name: 'apply_shot_plan',
  description: 'Apply an approved structured plan atomically to its episode.',
  sideEffect: 'write',
  inputSchema: z.object({
    runId: z.string().min(1),
    approval: z.object({
      approvedAt: z.number().int().positive(),
      projectVersion: z.number().int().nonnegative(),
      sourceHash: z.string().min(1),
      note: z.string().max(500).optional(),
    }),
  }),
  outputSchema: z.object({ runId: z.string(), applied: z.boolean() }),
  async execute(input, context) {
    const run = await applyEpisodeShotPlan(context.projectId, input.runId, {
      runId: input.runId,
      approvedBy: 'user',
      ...input.approval,
    });
    return { runId: run.runId, applied: true };
  },
};
