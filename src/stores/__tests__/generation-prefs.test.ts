import { beforeEach, describe, expect, it } from 'vitest';
import { useSceneStore, type SceneGenerationPrefs } from '@/stores/scene-store';
import { useProjectStore } from '@/stores/project-store';

/**
 * 回归护栏：`setGenerationPrefs` 曾经用一个**写死的 5 字段白名单**判断
 * 「偏好有没有变化」，于是任何新加字段都进不了这个判断：
 * 改了之后 unchanged 仍为 true，整个写入被 `return state` 丢掉。
 *
 * 实际后果（用户真遇到）：把「逐视角并发」从 2 调到 4，
 * 开关高亮也变了、看起来设置成功了，但 store 里其实还是旧值 ——
 * 而且面板一旦重新从偏好同步（切项目/重挂载），开关会**悄悄退回 2**。
 * 于是「我明明开了 4 线程」和「实际只跑 2 线程」同时成立，非常难查。
 */
const legacyPrefs: SceneGenerationPrefs = {
  generationMode: 'contact-sheet',
  contactSheetLayout: '3x3',
  contactSheetAspectRatio: '16:9',
  orthographicAspectRatio: '16:9',
  viewpointHdMode: 'per-viewpoint',
};

describe('generation prefs persistence', () => {
  beforeEach(() => {
    // 真实场景：项目偏好记录**已经存在**（这正是当年触发 bug 的前提）
    useProjectStore.setState({ activeProjectId: 'p1' } as never);
    useSceneStore.setState({
      generationPrefs: { ...legacyPrefs },
      generationPrefsByProject: { p1: { ...legacyPrefs } },
    } as never);
  });

  it('persists a newly added pref even when a project prefs record already exists', () => {
    useSceneStore.getState().setGenerationPrefs({ viewpointConcurrency: 4 });
    expect(useSceneStore.getState().generationPrefs.viewpointConcurrency).toBe(4);
  });

  it('persists the framing-reference switch too', () => {
    useSceneStore.getState().setGenerationPrefs({ viewpointUseFramingRefs: false });
    expect(useSceneStore.getState().generationPrefs.viewpointUseFramingRefs).toBe(false);
  });

  it('syncs the per-project copy so a project switch cannot revert the choice', () => {
    useSceneStore.getState().setGenerationPrefs({ viewpointConcurrency: 4 });
    expect(useSceneStore.getState().generationPrefsByProject.p1.viewpointConcurrency).toBe(4);
  });

  it('still short-circuits a genuine no-op write (same state object)', () => {
    const before = useSceneStore.getState().generationPrefs;
    useSceneStore.getState().setGenerationPrefs({});
    expect(useSceneStore.getState().generationPrefs).toBe(before);
  });

  it('keeps unrelated fields when only the concurrency changes', () => {
    useSceneStore.getState().setGenerationPrefs({ viewpointConcurrency: 3 });
    const prefs = useSceneStore.getState().generationPrefs;
    expect(prefs.viewpointConcurrency).toBe(3);
    expect(prefs.contactSheetLayout).toBe('3x3');
    expect(prefs.viewpointHdMode).toBe('per-viewpoint');
  });
});
