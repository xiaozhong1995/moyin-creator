import { describe, expect, it } from 'vitest';
import { findScriptSceneForLibraryScene, findShotsForLibraryScene } from '@/lib/scene/script-scene-link';
import type { ScriptScene, Shot } from '@/types/script';

const scriptScenes = [
  {
    id: 'scene_8',
    name: '1-1 柳溪村村口',
    location: '柳溪村村口',
    time: 'night',
    atmosphere: 'peaceful',
  },
  {
    id: 'scene_9',
    name: '3-8 灵堂',
    location: '祖宅灵堂',
    time: 'night',
    atmosphere: 'somber',
  },
] as unknown as ScriptScene[];

const shots = [
  { id: 'shot_a', sceneRefId: 'scene_8' },
  { id: 'shot_b', sceneRefId: 'scene_8' },
  { id: 'shot_c', sceneRefId: 'scene_9' },
] as unknown as Shot[];

describe('script scene link', () => {
  it('resolves by scriptSceneId when present (authoritative)', () => {
    const found = findScriptSceneForLibraryScene(
      { id: 'scene_1787755982604_x', name: '完全不相干的名字', scriptSceneId: 'scene_9' },
      scriptScenes,
    );
    expect(found?.id).toBe('scene_9');
  });

  it('matches a library scene whose name carries a viewpoint suffix', () => {
    // 场景库名 = 「1-1 柳溪村村口-全景」，剧本名 = 「1-1 柳溪村村口」
    const found = findScriptSceneForLibraryScene(
      { id: 'scene_1787755982604_9pd1ejk', name: '1-1 柳溪村村口-全景' },
      scriptScenes,
    );
    expect(found?.id).toBe('scene_8');
  });

  it('does NOT match on raw ids across the two id spaces', () => {
    // 这条是历史 bug 的回归护栏：library scene id 与 script scene id 不是同一空间，
    // 旧实现直接比较两者，导致永远拿不到分镜。
    const found = findScriptSceneForLibraryScene(
      { id: 'scene_8', name: '毫无关系的名字' },
      [],
    );
    expect(found).toBeUndefined();
  });

  it('returns shots belonging to the resolved script scene', () => {
    const result = findShotsForLibraryScene(
      { id: 'scene_1787755982604_x', name: '1-1 柳溪村村口-面部微表情特写' },
      scriptScenes,
      shots,
    );
    expect(result.map(shot => shot.id)).toEqual(['shot_a', 'shot_b']);
  });

  it('returns an empty list instead of guessing when nothing matches', () => {
    expect(findShotsForLibraryScene({ name: '不存在的场景' }, scriptScenes, shots)).toEqual([]);
    expect(findScriptSceneForLibraryScene(null, scriptScenes)).toBeUndefined();
    expect(findScriptSceneForLibraryScene({ name: 'x' }, [])).toBeUndefined();
  });
});
