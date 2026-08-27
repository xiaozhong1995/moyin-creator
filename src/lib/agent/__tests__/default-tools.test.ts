import { describe, expect, it } from 'vitest';
import { createDefaultAgentToolRegistry } from '@/lib/agent/tools';

describe('default agent tools', () => {
  it('exposes only the approved P0 tool names and side effects', () => {
    expect(createDefaultAgentToolRegistry().list()).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'read_episode_context', sideEffect: 'read' }),
      expect.objectContaining({ name: 'plan_scene_beats', sideEffect: 'draft' }),
      expect.objectContaining({ name: 'plan_scene_shots', sideEffect: 'draft' }),
      expect.objectContaining({ name: 'write_prompt_bundles', sideEffect: 'draft' }),
      expect.objectContaining({ name: 'plan_episode_shots', sideEffect: 'draft' }),
      expect.objectContaining({ name: 'review_shot_plan', sideEffect: 'read' }),
      expect.objectContaining({ name: 'preview_shot_changes', sideEffect: 'read' }),
      expect.objectContaining({ name: 'propose_memory_fact', sideEffect: 'draft' }),
      expect.objectContaining({ name: 'apply_shot_plan', sideEffect: 'write' }),
    ]));
  });
});
