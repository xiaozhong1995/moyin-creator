import { getFeatureConfig } from '@/lib/ai/feature-router';
import { isComfyUIImageBackend, submitGridImageRequest } from '@/lib/ai/image-generator';
import {
  generateAngleSwitch as generateRunninghubAngleSwitch,
} from '@/lib/ai/runninghub-client';
import {
  generateAnglePrompt,
  type ElevationAngle,
  type HorizontalDirection,
  type ShotSize,
} from '@/lib/ai/runninghub-angles';
import { parseApiKeys } from '@/lib/api-key-manager';
import { readImageAsBase64 } from '@/lib/image-storage';
import { useAPIConfigStore } from '@/stores/api-config-store';
import { useProjectStore } from '@/stores/project-store';

export interface AngleSwitchParams {
  projectId?: string;
  referenceImage: string;
  direction: HorizontalDirection;
  elevation: ElevationAngle;
  shotSize: ShotSize;
  onProgress?: (progress: number, status: string) => void;
}

export function buildGenericAnglePrompt(
  direction: HorizontalDirection,
  elevation: ElevationAngle,
  shotSize: ShotSize,
): string {
  const targetAngle = generateAnglePrompt(direction, elevation, shotSize).replace(/^<sks>\s*/, '');
  return [
    'Edit the reference image while preserving the exact character identity, clothing, environment, lighting, color palette, composition, and art style.',
    `Change only the camera viewpoint to a ${targetAngle}.`,
    'Keep all existing characters and important objects. Do not add or remove characters or objects, change the character design, or change the visual style.',
  ].join(' ');
}

async function normalizeReferenceImage(referenceImage: string): Promise<string> {
  if (referenceImage.startsWith('local-image://')) {
    const base64 = await readImageAsBase64(referenceImage);
    if (!base64) {
      throw new Error('无法读取本地参考图');
    }
    return base64;
  }

  return referenceImage;
}

function getRunninghubFallbackConfig() {
  const provider = useAPIConfigStore.getState().getProviderByPlatform('runninghub');
  const apiKey = parseApiKeys(provider?.apiKey || '')[0];
  const baseUrl = provider?.baseUrl?.trim();
  const appId = provider?.model?.[0];

  if (!apiKey || !baseUrl || !appId) return null;
  return { apiKey, baseUrl, appId };
}

/**
 * Generate a new camera angle using the configured image-generation feature.
 * RunningHub remains available as a backward-compatible fallback.
 */
export async function generateAngleSwitch(params: AngleSwitchParams): Promise<string> {
  const { referenceImage, direction, elevation, shotSize, onProgress } = params;
  const featureConfig = getFeatureConfig('character_generation');
  const comfyui = isComfyUIImageBackend();
  const model = featureConfig?.model || featureConfig?.models?.[0];
  const baseUrl = featureConfig?.baseUrl?.trim();

  if (comfyui || (featureConfig?.apiKey && baseUrl && model)) {
    const normalizedReference = await normalizeReferenceImage(referenceImage);
    onProgress?.(0, 'SUBMITTING');

    const result = await submitGridImageRequest({
      projectId: params.projectId || useProjectStore.getState().activeProjectId || undefined,
      imageType: 'image',
      model: model || '',
      prompt: buildGenericAnglePrompt(direction, elevation, shotSize),
      apiKey: featureConfig?.apiKey || '',
      baseUrl: baseUrl || '',
      aspectRatio: '1:1',
      resolution: '2K',
      referenceImages: [normalizedReference],
      keyManager: featureConfig?.keyManager,
    });

    if (!result.imageUrl) {
      throw new Error('图片生成服务未返回结果图片');
    }

    onProgress?.(100, 'SUCCESS');
    return result.imageUrl;
  }

  const runninghub = getRunninghubFallbackConfig();
  if (runninghub) {
    return generateRunninghubAngleSwitch({
      referenceImage,
      direction,
      elevation,
      shotSize,
      ...runninghub,
      onProgress,
    });
  }

  throw new Error('请先在设置中配置图片生成能力，或配置 RunningHub 视角切换服务');
}
