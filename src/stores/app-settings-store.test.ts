import { beforeEach, describe, expect, it, vi } from 'vitest';

const { storage } = vi.hoisted(() => ({ storage: new Map<string, string>() }));
vi.mock('@/lib/indexed-db-storage', () => ({
  fileStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  },
}));
import { useAppSettingsStore } from './app-settings-store';

describe('scene sharing settings', () => {
  beforeEach(() => storage.clear());

  it('isolates scenes by default', () => {
    expect(useAppSettingsStore.getState().resourceSharing.shareScenes).toBe(false);
  });

  it('migrates the old sharing default while preserving other settings', async () => {
    storage.set('moyin-app-settings', JSON.stringify({
      state: {
        resourceSharing: { shareScenes: true, shareCharacters: false, shareMedia: true },
        storagePaths: { basePath: '/my-assets' },
      },
      version: 0,
    }));
    await useAppSettingsStore.persist.rehydrate();
    expect(useAppSettingsStore.getState().resourceSharing).toEqual({
      shareScenes: false, shareCharacters: false, shareMedia: true,
    });
    expect(useAppSettingsStore.getState().storagePaths.basePath).toBe('/my-assets');
  });

  it('keeps explicitly enabled sharing after migration', async () => {
    storage.set('moyin-app-settings', JSON.stringify({
      state: { resourceSharing: { shareScenes: true, shareCharacters: true, shareMedia: true } },
      version: 1,
    }));
    await useAppSettingsStore.persist.rehydrate();
    expect(useAppSettingsStore.getState().resourceSharing.shareScenes).toBe(true);
  });
});
