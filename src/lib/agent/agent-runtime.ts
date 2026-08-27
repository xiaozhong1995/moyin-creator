import { nanoid } from 'nanoid';
import type { AgentContext } from './agent-context';
import type { AgentEvent } from './agent-events';
import { AgentToolRegistry } from './agent-tool-registry';
import { canonicalHash } from '@/lib/story-planning/hash';
import { useTaskCenterStore } from '@/stores/task-center-store';
import { callFeatureAPI } from '@/lib/ai/feature-router';
import { z } from 'zod';

export interface AgentToolCall {
  id?: string;
  name: string;
  input: unknown;
}

export interface AgentRunInput {
  projectId: string;
  taskId: string;
  projectVersion: number;
  scope: AgentContext['scope'];
  toolCalls?: AgentToolCall[];
  /** Natural language work request for the bounded tool-selection model path. */
  instruction?: string;
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
  approvedWriteCallIds?: string[];
  /** Required when resuming a persisted approval pause. */
  runId?: string;
  /** Defaults to the P0 60 second tool execution limit. */
  toolTimeoutMs?: number;
}

export interface AgentRunResult {
  runId: string;
  results: Array<{ toolCallId: string; name: string; output: unknown }>;
  approvalRequired: AgentToolCall[];
}

export class AgentRuntime {
  constructor(private readonly registry: AgentToolRegistry) {}

  private async chooseToolCalls(input: AgentRunInput): Promise<AgentToolCall[]> {
    if (input.toolCalls) return input.toolCalls;
    if (!input.instruction) throw new Error('AGENT_INSTRUCTION_REQUIRED');
    const tools = this.registry.list();
    const raw = await callFeatureAPI('script_analysis', [
      'You are a bounded local-agent planner.',
      'Choose only from the provided tools. Return JSON only: {"toolCalls":[{"id":"...","name":"...","input":{}}]}.',
      'Never choose write tools unless the user explicitly requests application after review.',
      JSON.stringify(tools),
    ].join('\n'), input.instruction, { temperature: 0, disableThinking: true });
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    return z.object({ toolCalls: z.array(z.object({ id: z.string().optional(), name: z.string().min(1), input: z.unknown() })).max(12) }).parse(JSON.parse(cleaned)).toolCalls;
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    const toolCalls = await this.chooseToolCalls(input);
    if (toolCalls.length > 12) throw new Error('AGENT_TOOL_LIMIT_EXCEEDED');
    const task = useTaskCenterStore.getState().tasks[input.taskId];
    const persistedApproval = task?.agentApproval;
    if (persistedApproval && input.runId !== persistedApproval.runId) throw new Error('AGENT_APPROVAL_SESSION_REQUIRED');
    if (persistedApproval && input.projectVersion !== persistedApproval.projectVersion) throw new Error('AGENT_APPROVAL_VERSION_STALE');
    const runId = input.runId || 'agent_' + nanoid();
    const controller = new AbortController();
    const signal = input.signal || controller.signal;
    const emit = (type: AgentEvent['type'], payload: Record<string, unknown> = {}) => {
      const event = { type, runId, taskId: input.taskId, at: Date.now(), payload } as AgentEvent;
      input.onEvent?.(event);
      if (useTaskCenterStore.getState().tasks[input.taskId]) {
        useTaskCenterStore.getState().appendEvent(input.taskId, `agent:${type}`, payload);
      }
    };
    const context: AgentContext = {
      projectId: input.projectId,
      runId,
      taskId: input.taskId,
      scope: input.scope,
      projectVersion: input.projectVersion,
      signal,
    };
    emit('started');
    const results: AgentRunResult['results'] = [];
    const approvalRequired: AgentToolCall[] = [];
    const pendingApprovalCalls: Array<{ id: string; name: string; inputHash: string }> = [];
    try {
      for (const call of toolCalls) {
        if (signal.aborted) {
          emit('cancelled');
          throw new Error('Task cancelled');
        }
        const tool = this.registry.get(call.name);
        const toolCallId = call.id || nanoid();
        if (tool.sideEffect === 'write' && persistedApproval) {
          const expected = persistedApproval.pendingCalls.find(item => item.id === toolCallId);
          const inputHash = await canonicalHash(tool.inputSchema.parse(call.input));
          if (!expected || expected.name !== tool.name || expected.inputHash !== inputHash) throw new Error('AGENT_APPROVAL_CALL_MISMATCH');
        }
        if (tool.sideEffect === 'write' && !input.approvedWriteCallIds?.includes(toolCallId)) {
          const inputHash = await canonicalHash(tool.inputSchema.parse(call.input));
          const expected = persistedApproval?.pendingCalls.find(item => item.id === toolCallId);
          if (expected && (expected.name !== tool.name || expected.inputHash !== inputHash)) throw new Error('AGENT_APPROVAL_CALL_MISMATCH');
          approvalRequired.push({ ...call, id: toolCallId });
          pendingApprovalCalls.push({ id: toolCallId, name: tool.name, inputHash });
          emit('approval-required', { toolCallId, name: call.name, sideEffect: tool.sideEffect });
          continue;
        }
        const parsedInput = tool.inputSchema.parse(call.input);
        const inputHash = await canonicalHash(parsedInput);
        const startedAt = Date.now();
        emit('tool-called', { toolCallId, name: tool.name, sideEffect: tool.sideEffect, inputHash });
        const timeoutMs = input.toolTimeoutMs ?? 60_000;
        const output = await new Promise<unknown>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error(`AGENT_TOOL_TIMEOUT:${tool.name}`)), timeoutMs);
          tool.execute(parsedInput, context).then(resolve, reject).finally(() => clearTimeout(timeout));
        });
        const parsedOutput = tool.outputSchema.parse(output);
        results.push({ toolCallId, name: tool.name, output: parsedOutput });
        emit('tool-result', {
          toolCallId,
          name: tool.name,
          sideEffect: tool.sideEffect,
          inputHash,
          outputHash: await canonicalHash(parsedOutput),
          durationMs: Date.now() - startedAt,
        });
      }
    } catch (error) {
      emit('failed', { message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    if (approvalRequired.length) {
      if (task) {
        useTaskCenterStore.getState().updateTask(input.taskId, {
          status: 'paused',
          checkpoint: { stage: 'agent-approval', artifactIds: [], itemIds: pendingApprovalCalls.map(item => item.id) },
          agentApproval: { runId, projectVersion: input.projectVersion, pendingCalls: pendingApprovalCalls, createdAt: Date.now() },
        });
      }
      return { runId, results, approvalRequired };
    }
    if (persistedApproval && task) useTaskCenterStore.getState().updateTask(input.taskId, { agentApproval: undefined });
    emit('completed');
    return { runId, results, approvalRequired: [] };
  }
}
