import { describe, expect, it } from 'vitest';
import { createMemoryStorage } from '@/lib/memory/memory-storage';

function validSnapshot(content: string) {
  return JSON.stringify({ state: { records: {}, conflicts: {}, events: [], marker: content }, version: 0 });
}

describe('memory storage recovery', () => {
  it('falls back to the last valid snapshot and records the corrupted payload hash', async () => {
    const files = new Map<string, string | null>([
      ['primary', '{not json'],
      ['backup', validSnapshot('last-valid')],
    ]);
    const storage = createMemoryStorage({
      primary: {
        getItem: async () => files.get('primary') ?? null,
        setItem: async (_key, value) => { files.set('primary', value); },
        removeItem: async () => undefined,
      },
      backup: {
        getItem: async () => files.get('backup') ?? null,
        setItem: async (_key, value) => { files.set('backup', value); },
        removeItem: async () => undefined,
      },
    });

    await expect(storage.getItem('moyin-project-memory')).resolves.toBe(validSnapshot('last-valid'));
    expect(storage.getRecoveryWarning()).toMatchObject({ code: 'MEMORY_STORAGE_CORRUPTED', recovered: true });
    expect(storage.getRecoveryWarning()?.badPayloadHash).toHaveLength(64);
  });

  it('returns an empty memory snapshot when both primary and backup are corrupted', async () => {
    const storage = createMemoryStorage({
      primary: { getItem: async () => '{bad', setItem: async () => undefined, removeItem: async () => undefined },
      backup: { getItem: async () => '{also bad', setItem: async () => undefined, removeItem: async () => undefined },
    });

    await expect(storage.getItem('moyin-project-memory')).resolves.toContain('"records":{}');
    expect(storage.getRecoveryWarning()).toMatchObject({ recovered: false });
  });
});
