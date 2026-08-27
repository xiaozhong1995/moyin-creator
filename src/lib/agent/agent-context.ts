export interface AgentContext {
  projectId: string;
  runId: string;
  taskId: string;
  scope: { episodeIndex?: number; sceneId?: string };
  projectVersion: number;
  signal: AbortSignal;
}
