import { describe, expect, it } from 'vitest';
import { ArtifactRepository, type ArtifactStorage } from '@/lib/story-planning/artifact-repository';

class MemoryStorage implements ArtifactStorage {
  private values = new Map<string, string>();
  getItem(key: string) { return Promise.resolve(this.values.get(key) ?? null); }
  setItem(key: string, value: string) { this.values.set(key, value); return Promise.resolve(); }
}

const artifact = {
  meta: {
    schemaVersion: 'moyin.story-planning.v1' as const,
    artifactId: 'art_1', artifactType: 'quality-review' as const, runId: 'run_1', taskId: 'task_1',
    projectId: 'p_1', parentArtifactIds: [], sourceHash: 'hash', skillRefs: [],
    model: { feature: 'script_analysis' as const, providerId: 'provider', modelId: 'model' }, createdAt: 1,
  },
  status: 'validated' as const,
  data: { passed: true, score: 100, issues: [], autoFixes: [] },
  warnings: [],
};

describe('ArtifactRepository', () => {
  it('persists artifacts per project and filters by run', async () => {
    const repo = new ArtifactRepository(new MemoryStorage());
    await repo.save('p_1', artifact);
    expect(await repo.get('p_1', 'art_1')).toEqual(artifact);
    expect(await repo.list('p_1', 'run_1')).toHaveLength(1);
    expect(await repo.list('p_2')).toEqual([]);
  });

  it('retains old run artifacts as superseded instead of deleting audit history', async () => {
    const repo = new ArtifactRepository(new MemoryStorage());
    await repo.save('p_1', artifact);
    await repo.supersedeRun('p_1', 'run_1');
    expect((await repo.get('p_1', 'art_1'))?.status).toBe('superseded');
  });
});
