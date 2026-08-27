export type AgentEventType = 'started' | 'tool-called' | 'tool-result' | 'progress' | 'approval-required' | 'completed' | 'failed' | 'cancelled';

export interface AgentEvent {
  type: AgentEventType;
  runId: string;
  taskId: string;
  at: number;
  payload: Record<string, unknown>;
}
