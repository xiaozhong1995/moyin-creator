import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { createJSONStorage, persist } from 'zustand/middleware';
import { createSplitStorage, type MergeFn, type SplitFn } from '@/lib/project-storage';

const mocks = vi.hoisted(() => ({
  files: new Map<string, string>(),
  pid: 'new-project',
  sharing: { shareScenes: false, shareCharacters: false, shareMedia: false },
  getItem: vi.fn(),
}));

vi.mock('@/lib/indexed-db-storage', () => ({
  fileStorage: {
    getItem: mocks.getItem,
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));
vi.mock('@/stores/project-store', () => ({
  useProjectStore: {
    getState: () => ({ activeProjectId: mocks.pid, projects: [{ id: 'new-project' }, { id: 'old-project' }] }),
    persist: { hasHydrated: () => true },
  },
}));
vi.mock('@/stores/app-settings-store', () => ({
  useAppSettingsStore: { getState: () => ({ resourceSharing: mocks.sharing }) },
}));

type Item = { id: string; projectId?: string };
type Payload = { scenes: Item[]; folders: Item[] };
const empty = (): Payload => ({ scenes: [], folders: [] });
const current: Payload = {
  scenes: [{ id: 'current-scene', projectId: 'new-project' }],
  folders: [{ id: 'current-folder', projectId: 'new-project' }],
};
const other: Payload = {
  scenes: [{ id: 'other-scene', projectId: 'old-project' }],
  folders: [{ id: 'other-folder', projectId: 'old-project' }],
};
const shared: Payload = { scenes: [{ id: 'shared-scene' }], folders: [{ id: 'shared-folder' }] };
const legacy: Payload = {
  scenes: [...current.scenes, ...other.scenes, ...shared.scenes],
  folders: [...current.folders, ...other.folders, ...shared.folders],
};
const splitFn = vi.fn<SplitFn<Payload>>((state, pid) => ({
  projectData: {
    scenes: state.scenes.filter(item => item.projectId === pid),
    folders: state.folders.filter(item => item.projectId === pid),
  },
  sharedData: {
    scenes: state.scenes.filter(item => !item.projectId),
    folders: state.folders.filter(item => !item.projectId),
  },
}));
const mergeFn = vi.fn<MergeFn<Payload>>((project, sharedData) => ({
  scenes: [...(sharedData?.scenes ?? []), ...(project?.scenes ?? [])],
  folders: [...(sharedData?.folders ?? []), ...(project?.folders ?? [])],
}));
const encode = (state: Payload, version = 0) => JSON.stringify({ state, version });
const storage = () => createSplitStorage('scenes', splitFn, mergeFn, 'shareScenes');
async function readScenes() {
  const raw = await storage().getItem('legacy-scenes');
  expect(raw).not.toBeNull();
  return JSON.parse(raw!);
}

beforeEach(() => {
  mocks.files.clear();
  mocks.pid = 'new-project';
  mocks.sharing.shareScenes = false;
  vi.clearAllMocks();
  mocks.getItem.mockImplementation(async (key: string) => mocks.files.get(key) ?? null);
});

describe('createSplitStorage scene project hydration', () => {
  it.each([false, true])('returns a merged empty payload with no files (sharing=%s)', async (sharing) => {
    mocks.sharing.shareScenes = sharing;
    expect(await readScenes()).toEqual({ state: empty(), version: 0 });
    expect(mergeFn).toHaveBeenCalledWith(null, null);
  });

  it('clears the previous project data when Zustand rehydrates a new project', async () => {
    mocks.pid = 'old-project';
    mocks.files.set('_p/old-project/scenes', encode(other));
    const store = createStore(persist(() => empty(), {
      name: 'legacy-scenes',
      storage: createJSONStorage<Payload>(() => storage()),
      skipHydration: true,
    }));
    await store.persist.rehydrate();
    expect(store.getState()).toEqual(other);

    mocks.pid = 'new-project';
    await store.persist.rehydrate();
    expect(store.getState()).toEqual(empty());
  });

  it.each([true, false])('filters legacy scenes and folders to the active project (wrapped=%s)', async (wrapped) => {
    mocks.files.set('legacy-scenes', wrapped ? encode(legacy, 7) : JSON.stringify(legacy));
    expect(await readScenes()).toEqual({ state: current, version: wrapped ? 7 : 0 });
    expect(splitFn).toHaveBeenCalledWith(legacy, 'new-project');
  });

  it('returns empty project data when legacy contains only other projects and shared items', async () => {
    mocks.files.set('legacy-scenes', encode({
      scenes: [...other.scenes, ...shared.scenes],
      folders: [...other.folders, ...shared.folders],
    }));
    expect(await readScenes()).toEqual({ state: empty(), version: 0 });
  });

  it('ignores other project and shared files in isolation mode', async () => {
    mocks.files.set('_p/old-project/scenes', encode(other));
    mocks.files.set('_shared/scenes', encode(shared));
    expect(await readScenes()).toEqual({ state: empty(), version: 0 });
    expect(mocks.getItem.mock.calls.map(([key]) => key)).toEqual(['_p/new-project/scenes', 'legacy-scenes']);
  });

  it('loads other project and shared files when sharing is enabled without a current project file', async () => {
    mocks.sharing.shareScenes = true;
    mocks.files.set('_p/old-project/scenes', encode(other));
    mocks.files.set('_shared/scenes', encode(shared));
    expect(await readScenes()).toEqual({
      state: { scenes: [...shared.scenes, ...other.scenes], folders: [...shared.folders, ...other.folders] },
      version: 0,
    });
  });

  it('keeps legacy resources visible when sharing is enabled', async () => {
    mocks.sharing.shareScenes = true;
    mocks.files.set('legacy-scenes', encode(legacy, 7));
    expect(await readScenes()).toEqual({ state: legacy, version: 7 });
  });

  it('prefers an existing current project file over legacy', async () => {
    mocks.files.set('_p/new-project/scenes', encode(current, 3));
    mocks.files.set('legacy-scenes', encode(legacy, 7));
    expect(await readScenes()).toEqual({ state: current, version: 3 });
    expect(mocks.getItem).not.toHaveBeenCalledWith('legacy-scenes');
  });

  it.each(['shareCharacters', 'shareMedia', undefined] as const)('preserves legacy fallback for %s', async (sharingKey) => {
    const adapter = createSplitStorage('resources', splitFn, mergeFn, sharingKey);
    expect(await adapter.getItem('legacy-resources')).toBeNull();
    const raw = encode(legacy, 2);
    mocks.files.set('legacy-resources', raw);
    expect(await adapter.getItem('legacy-resources')).toBe(raw);
    expect(splitFn).not.toHaveBeenCalled();
    expect(mergeFn).not.toHaveBeenCalled();
  });
});
