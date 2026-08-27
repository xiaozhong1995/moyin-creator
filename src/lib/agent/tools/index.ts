import { AgentToolRegistry } from '../agent-tool-registry';
import { readEpisodeContextTool } from './read-tools';
import { applyShotPlanTool, planEpisodeShotsTool } from './planning-tools';
import { previewShotChangesTool, reviewShotPlanTool } from './review-tools';
import { proposeMemoryFactTool } from './memory-tools';
import { planSceneBeatsTool, planSceneShotsTool, writePromptBundlesTool } from './planning-stage-tools';

export function createDefaultAgentToolRegistry(): AgentToolRegistry {
  const registry = new AgentToolRegistry();
  registry.register(readEpisodeContextTool);
  registry.register(planEpisodeShotsTool);
  registry.register(planSceneBeatsTool);
  registry.register(planSceneShotsTool);
  registry.register(writePromptBundlesTool);
  registry.register(reviewShotPlanTool);
  registry.register(previewShotChangesTool);
  registry.register(proposeMemoryFactTool);
  registry.register(applyShotPlanTool);
  return registry;
}
