import { beforeEach, describe, expect, it, vi } from 'vitest';

const { project, storage } = vi.hoisted(() => ({
  project: { activeProjectId: 'project-a' as string | null },
  storage: new Map<string, string>(),
}));

vi.mock('@/stores/project-store', () => ({
  useProjectStore: { getState: () => project },
}));
vi.mock('@/lib/project-storage', () => ({
  createSplitStorage: () => ({
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  }),
}));
vi.mock('@/lib/image-storage', () => ({ isElectron: () => false, saveImageToLocal: vi.fn() }));

import { useSceneStore } from './scene-store';

const sceneData = { name: '客厅', location: '室内', time: '白天', atmosphere: '平静' };

describe('scene project ownership', () => {
  beforeEach(() => {
    project.activeProjectId = 'project-a';
    useSceneStore.getState().reset();
    storage.clear();
  });

  it('binds newly created scenes and folders to the active project', () => {
    const id = useSceneStore.getState().addScene(sceneData);
    const folderId = useSceneStore.getState().addFolder('场景');
    expect(useSceneStore.getState().getSceneById(id)?.projectId).toBe('project-a');
    expect(useSceneStore.getState().getFolderById(folderId)?.projectId).toBe('project-a');
    project.activeProjectId = 'project-b';
    const otherId = useSceneStore.getState().addScene(sceneData);
    expect(useSceneStore.getState().getSceneById(otherId)?.projectId).toBe('project-b');
  });

  it('keeps parent ownership when a viewpoint finishes after switching projects', () => {
    const parentSceneId = useSceneStore.getState().addScene(sceneData);
    const folderId = useSceneStore.getState().addFolder('场景');
    project.activeProjectId = 'project-b';
    const childId = useSceneStore.getState().addScene({ ...sceneData, parentSceneId });
    const folderSceneId = useSceneStore.getState().addScene({ ...sceneData, folderId });
    const nestedFolderId = useSceneStore.getState().addFolder('视角', folderId);
    expect(useSceneStore.getState().getSceneById(childId)?.projectId).toBe('project-a');
    expect(useSceneStore.getState().getSceneById(folderSceneId)?.projectId).toBe('project-a');
    expect(useSceneStore.getState().getFolderById(nestedFolderId)?.projectId).toBe('project-a');
  });

  it('preserves an explicit project owner', () => {
    const id = useSceneStore.getState().addScene({ ...sceneData, projectId: 'original-project' });
    expect(useSceneStore.getState().getSceneById(id)?.projectId).toBe('original-project');
  });

  it('clears the previous project selection and folder when loading an empty project', async () => {
    const id = useSceneStore.getState().addScene(sceneData);
    const folderId = useSceneStore.getState().addFolder('场景');
    useSceneStore.getState().selectScene(id);
    useSceneStore.getState().setCurrentFolder(folderId);
    project.activeProjectId = 'project-b';
    storage.set('moyin-scene-store', JSON.stringify({ state: { scenes: [], folders: [] }, version: 0 }));
    await useSceneStore.persist.rehydrate();
    expect(useSceneStore.getState().scenes).toEqual([]);
    expect(useSceneStore.getState().selectedSceneId).toBeNull();
    expect(useSceneStore.getState().currentFolderId).toBeNull();
  });
});
