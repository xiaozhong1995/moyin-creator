import type { ArtifactEnvelope } from './contracts';
import { canonicalHash } from './hash';

export interface ArtifactStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
}

export interface StoredArtifactIndex {
  artifactId: string;
  artifactType: string;
  runId: string;
  sourceHash: string;
  createdAt: number;
  rawResponseKey?: string;
  rawResponseHash?: string;
  rawResponseSize?: number;
}

interface ArtifactFile {
  version: 1;
  artifacts: Record<string, ArtifactEnvelope>;
  index: StoredArtifactIndex[];
}

const emptyFile = (): ArtifactFile => ({ version: 1, artifacts: {}, index: [] });

export class ArtifactRepository {
  constructor(private readonly storage: ArtifactStorage) {}

  private key(projectId: string): string {
    return `_p/${projectId}/story-artifacts`;
  }

  async save(projectId: string, artifact: ArtifactEnvelope, rawResponse?: string): Promise<void> {
    const file = await this.read(projectId);
    file.artifacts[artifact.meta.artifactId] = artifact;
    const existingIndex = file.index.filter(item => item.artifactId !== artifact.meta.artifactId);
    const rawResponseKey = rawResponse && rawResponse.length > 256 * 1024
      ? `_p/${projectId}/artifacts/${artifact.meta.artifactId}.json`
      : undefined;
    const rawResponseHash = rawResponse ? await canonicalHash(rawResponse) : undefined;
    file.index = [
      ...existingIndex,
      {
        artifactId: artifact.meta.artifactId,
        artifactType: artifact.meta.artifactType,
        runId: artifact.meta.runId,
        sourceHash: artifact.meta.sourceHash,
        createdAt: artifact.meta.createdAt,
        ...(rawResponseKey ? { rawResponseKey, rawResponseHash, rawResponseSize: rawResponse!.length } : {}),
      },
    ];
    await this.storage.setItem(this.key(projectId), JSON.stringify(file));
    if (rawResponseKey && rawResponse) {
      await this.storage.setItem(rawResponseKey, rawResponse);
    }
  }

  async get(projectId: string, artifactId: string): Promise<ArtifactEnvelope | null> {
    const file = await this.read(projectId);
    return file.artifacts[artifactId] || null;
  }

  async list(projectId: string, runId?: string): Promise<StoredArtifactIndex[]> {
    const file = await this.read(projectId);
    return runId ? file.index.filter(item => item.runId === runId) : file.index;
  }

  async supersedeRun(projectId: string, runId: string): Promise<void> {
    const file = await this.read(projectId);
    let changed = false;
    for (const artifact of Object.values(file.artifacts)) {
      if (artifact.meta.runId === runId && artifact.status !== 'superseded') {
        artifact.status = 'superseded';
        changed = true;
      }
    }
    if (changed) await this.storage.setItem(this.key(projectId), JSON.stringify(file));
  }

  private async read(projectId: string): Promise<ArtifactFile> {
    const raw = await this.storage.getItem(this.key(projectId));
    if (!raw) return emptyFile();
    try {
      const value = JSON.parse(raw) as Partial<ArtifactFile>;
      return {
        version: 1,
        artifacts: value.artifacts || {},
        index: Array.isArray(value.index) ? value.index : [],
      };
    } catch {
      throw new Error(`Artifact storage is corrupted for project ${projectId}`);
    }
  }
}
