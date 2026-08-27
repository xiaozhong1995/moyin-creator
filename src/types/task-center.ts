export type TaskKind = 'story-planning' | 'chapter-events' | 'agent-run' | 'image' | 'video';
export type TaskStatus = 'queued' | 'running' | 'paused' | 'interrupted' | 'completed' | 'failed' | 'cancelled';

export interface GenerationTask {
  id: string;
  projectId: string;
  kind: TaskKind;
  status: TaskStatus;
  inputHash: string;
  scope: { episodeIndex?: number; sceneId?: string; chapterId?: string };
  stage?: string;
  progress: { current: number; total: number; message: string };
  retryCount: number;
  maxRetries: number;
  checkpoint?: { stage: string; artifactIds: string[]; itemIds: string[] };
  /** Provider metadata only. Credentials and request payloads must never be persisted here. */
  providerHandle?: { providerId: string; remoteTaskId: string; submittedAt: number };
  agentApproval?: {
    runId: string;
    projectVersion: number;
    pendingCalls: Array<{ id: string; name: string; inputHash: string }>;
    createdAt: number;
  };
  artifactIds: string[];
  error?: { code: string; message: string; retryable: boolean };
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  finishedAt?: number;
}

export interface TaskEvent {
  id: string;
  taskId: string;
  type: string;
  at: number;
  payload: Record<string, unknown>;
}
