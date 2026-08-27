import { z } from 'zod';
import { useScriptStore } from '@/stores/script-store';
import type { AgentTool } from '../agent-tool-registry';

export const readEpisodeContextTool: AgentTool<{ episodeIndex: number }, { title: string; sceneCount: number; rawContent: string }> = {
  name: 'read_episode_context',
  description: 'Read the selected episode without mutating project data.',
  sideEffect: 'read',
  inputSchema: z.object({ episodeIndex: z.number().int().positive() }),
  outputSchema: z.object({ title: z.string(), sceneCount: z.number(), rawContent: z.string() }),
  async execute(input, context) {
    const project = useScriptStore.getState().projects[context.projectId];
    const episode = project?.scriptData?.episodes.find(item => item.index === input.episodeIndex);
    const raw = project?.episodeRawScripts.find(item => item.episodeIndex === input.episodeIndex);
    if (!episode || !raw) throw new Error('Episode not found');
    return { title: episode.title, sceneCount: episode.sceneIds.length, rawContent: raw.rawContent };
  },
};
