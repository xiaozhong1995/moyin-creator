import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AgentRuntime } from '@/lib/agent/agent-runtime';
import { AgentToolRegistry, type AgentTool } from '@/lib/agent/agent-tool-registry';
import { useTaskCenterStore } from '@/stores/task-center-store';

const echoTool: AgentTool<{ value: string }, { value: string }> = {
  name: 'echo', description: 'echo', sideEffect: 'read',
  inputSchema: z.object({ value: z.string() }),
  outputSchema: z.object({ value: z.string() }),
  execute: async input => input,
};

const writeTool: AgentTool<{}, { applied: boolean }> = {
  name: 'write', description: 'write', sideEffect: 'write',
  inputSchema: z.object({}),
  outputSchema: z.object({ applied: z.boolean() }),
  execute: async () => ({ applied: true }),
};

describe('AgentRuntime', () => {
  beforeEach(() => useTaskCenterStore.setState({ activeProjectId: null, tasks: {}, events: [] }));
  it('requires approval before a write tool executes', async () => {
    const registry = new AgentToolRegistry();
    registry.register(echoTool);
    registry.register(writeTool);
    const runtime = new AgentRuntime(registry);
    const result = await runtime.run({
      projectId: 'p1', taskId: 't1', projectVersion: 1, scope: {},
      toolCalls: [{ id: 'read', name: 'echo', input: { value: 'ok' } }, { id: 'write', name: 'write', input: {} }],
    });
    expect(result.results).toHaveLength(1);
    expect(result.approvalRequired[0].id).toBe('write');
  });

  it('rejects unknown tools', async () => {
    const runtime = new AgentRuntime(new AgentToolRegistry());
    await expect(runtime.run({ projectId: 'p1', taskId: 't1', projectVersion: 1, scope: {}, toolCalls: [{ name: 'unknown', input: {} }] })).rejects.toThrow('UNKNOWN_TOOL');
  });

  it('emits hashed tool audit data without exposing tool input', async () => {
    const registry = new AgentToolRegistry();
    registry.register(echoTool);
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    await new AgentRuntime(registry).run({
      projectId: 'p1', taskId: 't1', projectVersion: 1, scope: {},
      toolCalls: [{ id: 'echo', name: 'echo', input: { value: 'sensitive script text' } }],
      onEvent: event => events.push(event),
    });
    const result = events.find(event => event.type === 'tool-result');
    expect(result?.payload).toMatchObject({ toolCallId: 'echo', name: 'echo', sideEffect: 'read' });
    expect(result?.payload.inputHash).toHaveLength(64);
    expect(result?.payload.outputHash).toHaveLength(64);
    expect(JSON.stringify(result?.payload)).not.toContain('sensitive script text');
  });

  it('fails a tool that exceeds its configured execution deadline', async () => {
    const registry = new AgentToolRegistry();
    registry.register({ ...echoTool, name: 'slow', execute: async () => new Promise(() => undefined) });
    await expect(new AgentRuntime(registry).run({
      projectId: 'p1', taskId: 't1', projectVersion: 1, scope: {}, toolTimeoutMs: 5,
      toolCalls: [{ name: 'slow', input: { value: 'ok' } }],
    })).rejects.toThrow('AGENT_TOOL_TIMEOUT:slow');
  });

  it('persists a hash-bound approval pause and accepts only its resumed run', async () => {
    const taskId = useTaskCenterStore.getState().enqueue({
      projectId: 'p1', kind: 'agent-run', inputHash: 'input', scope: {}, progress: { current: 0, total: 1, message: 'agent' }, maxRetries: 1,
    });
    const registry = new AgentToolRegistry();
    registry.register(writeTool);
    const runtime = new AgentRuntime(registry);
    const first = await runtime.run({ projectId: 'p1', taskId, projectVersion: 1, scope: {}, toolCalls: [{ id: 'write', name: 'write', input: {} }] });
    expect(useTaskCenterStore.getState().tasks[taskId].agentApproval?.pendingCalls[0]).toMatchObject({ id: 'write', name: 'write' });
    await expect(runtime.run({
      projectId: 'p1', taskId, projectVersion: 1, runId: first.runId, scope: {}, approvedWriteCallIds: ['write'], toolCalls: [{ id: 'write', name: 'write', input: {} }],
    })).resolves.toMatchObject({ approvalRequired: [] });
    expect(useTaskCenterStore.getState().tasks[taskId].agentApproval).toBeUndefined();
  });
});
