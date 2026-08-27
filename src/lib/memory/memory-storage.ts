import type { StateStorage } from 'zustand/middleware';
import { canonicalHash } from '@/lib/story-planning/hash';

export interface MemoryRecoveryWarning {
  code: 'MEMORY_STORAGE_CORRUPTED';
  badPayloadHash: string;
  recovered: boolean;
}

export interface MemoryStorage extends StateStorage {
  getRecoveryWarning: () => MemoryRecoveryWarning | undefined;
}

export interface MemoryStorageOptions {
  primary: StateStorage;
  backup: StateStorage;
  warning?: StateStorage;
}

function isValidSnapshot(raw: string | null): raw is string {
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw);
    const state = parsed?.state ?? parsed;
    return Boolean(state && typeof state === 'object' && state.records && state.conflicts && Array.isArray(state.events));
  } catch {
    return false;
  }
}

function emptySnapshot(): string {
  return JSON.stringify({ state: { activeProjectId: null, records: {}, conflicts: {}, events: [] }, version: 0 });
}

export function createMemoryStorage(options: MemoryStorageOptions): MemoryStorage {
  let recoveryWarning: MemoryRecoveryWarning | undefined;
  return {
    getItem: async name => {
      const primary = await options.primary.getItem(name);
      if (primary === null || isValidSnapshot(primary)) return primary;
      const warning: MemoryRecoveryWarning = {
        code: 'MEMORY_STORAGE_CORRUPTED',
        badPayloadHash: await canonicalHash(primary),
        recovered: false,
      };
      const backup = await options.backup.getItem(name);
      if (isValidSnapshot(backup)) {
        warning.recovered = true;
        recoveryWarning = warning;
        await options.warning?.setItem(name, JSON.stringify(warning));
        return backup;
      }
      recoveryWarning = warning;
      await options.warning?.setItem(name, JSON.stringify(warning));
      return emptySnapshot();
    },
    setItem: async (name, value) => {
      await options.primary.setItem(name, value);
      if (isValidSnapshot(value)) await options.backup.setItem(name, value);
    },
    removeItem: async name => {
      await options.primary.removeItem(name);
      await options.backup.removeItem(name);
    },
    getRecoveryWarning: () => recoveryWarning,
  };
}
