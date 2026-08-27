import { beforeEach, describe, expect, it } from 'vitest';
import { getMemoryContext } from '@/lib/memory/memory-context';
import { useProjectMemoryStore } from '@/stores/project-memory-store';

describe('memory context', () => {
  beforeEach(() => {
    useProjectMemoryStore.setState({ activeProjectId: null, records: {}, conflicts: {}, events: [] });
  });

  it('injects only confirmed records in matching scope', async () => {
    await useProjectMemoryStore.getState().add({
      projectId: 'p1', category: 'visual', content: '冷蓝月光', scope: { projectId: 'p1' },
      sourceRef: { type: 'user', id: '1' }, confidence: 1, priority: 10, status: 'confirmed',
    });
    await useProjectMemoryStore.getState().add({
      projectId: 'p1', category: 'visual', content: '不应注入', scope: { projectId: 'p1', sceneId: 'scene-2' },
      sourceRef: { type: 'ai', id: '2' }, confidence: 0.5, priority: 10, status: 'candidate',
    });
    const context = getMemoryContext({ projectId: 'p1', taskType: 'prompt', sceneId: 'scene-1', tokenBudget: 100 });
    expect(context.text).toContain('冷蓝月光');
    expect(context.text).not.toContain('不应注入');
  });

  it('keeps an audit trail and restores the last revision without deleting the record', async () => {
    const id = await useProjectMemoryStore.getState().add({
      projectId: 'p1', category: 'decision', content: '主角不能携带武器', scope: { projectId: 'p1' },
      sourceRef: { type: 'user', id: '1' }, confidence: 1, priority: 10, status: 'confirmed',
    });
    useProjectMemoryStore.getState().update(id, { content: '主角可以携带短刀' });
    expect(useProjectMemoryStore.getState().revert(id)).toBe(true);
    expect(useProjectMemoryStore.getState().records[id].content).toBe('主角不能携带武器');
    expect(useProjectMemoryStore.getState().records[id].revision).toBe(2);
    expect(useProjectMemoryStore.getState().events.at(-1)?.type).toBe('reverted');
  });

  it('opens a conflict for incompatible confirmed decisions in the same scope', async () => {
    await useProjectMemoryStore.getState().add({
      projectId: 'p1', category: 'decision', content: '雨夜不能离开庄园', scope: { projectId: 'p1', episodeIndex: 1 },
      sourceRef: { type: 'user', id: '1' }, confidence: 1, priority: 10, status: 'confirmed',
    });
    await useProjectMemoryStore.getState().add({
      projectId: 'p1', category: 'decision', content: '雨夜必须离开庄园', scope: { projectId: 'p1', episodeIndex: 1 },
      sourceRef: { type: 'user', id: '2' }, confidence: 1, priority: 10, status: 'confirmed',
    });
    expect(Object.values(useProjectMemoryStore.getState().conflicts)).toHaveLength(1);
  });
});
