import { getFeatureConfig } from '@/lib/ai/feature-router';
import type { ArtifactMeta, ArtifactType } from './contracts';

export function createArtifactMeta(input: {
  artifactId: string;
  artifactType: ArtifactType;
  runId: string;
  taskId: string;
  projectId: string;
  sourceHash: string;
  parentArtifactIds?: string[];
  sceneId?: string;
  episodeIndex?: number;
  skillRefs: Array<{ id: string; version: string; contentHash: string }>;
}): ArtifactMeta {
  const config = getFeatureConfig('script_analysis');
  if (!config) throw new Error('请先配置剧本分析 API');
  return {
    schemaVersion: 'moyin.story-planning.v1',
    artifactId: input.artifactId,
    artifactType: input.artifactType,
    runId: input.runId,
    taskId: input.taskId,
    projectId: input.projectId,
    episodeIndex: input.episodeIndex,
    sceneId: input.sceneId,
    parentArtifactIds: input.parentArtifactIds || [],
    sourceHash: input.sourceHash,
    skillRefs: input.skillRefs,
    model: { feature: 'script_analysis', providerId: config.provider.id, modelId: config.model || config.models[0] || 'unknown' },
    createdAt: Date.now(),
  };
}
