import { z } from 'zod';
import { proposeMemoryCandidate } from '@/lib/memory/memory-writer';
import type { AgentTool } from '../agent-tool-registry';

const category = z.enum(['world', 'character', 'scene', 'visual', 'continuity', 'decision', 'event']);

export const proposeMemoryFactTool: AgentTool<{ category: z.infer<typeof category>; content: string; priority?: number }, { memoryId: string; status: 'candidate' }> = {
  name: 'propose_memory_fact',
  description: 'Create an AI candidate memory; it never becomes a confirmed project fact automatically.',
  sideEffect: 'draft',
  inputSchema: z.object({ category, content: z.string().min(1).max(2000), priority: z.number().int().min(0).max(10).optional() }),
  outputSchema: z.object({ memoryId: z.string(), status: z.literal('candidate') }),
  async execute(input, context) {
    const memoryId = await proposeMemoryCandidate({
      projectId: context.projectId,
      category: input.category,
      content: input.content,
      scope: { episodeIndex: context.scope.episodeIndex, sceneId: context.scope.sceneId },
      sourceRef: { type: 'agent-run', id: context.runId },
      priority: input.priority ?? 5,
    });
    return { memoryId, status: 'candidate' };
  },
};
