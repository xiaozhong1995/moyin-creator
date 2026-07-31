// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

import { resolveImagePath, saveImageToLocal } from '@/lib/image-storage';
import { useMediaStore } from '@/stores/media-store';
import { stableRenderFingerprint, type DirectorImageInput } from './director-render-input';

export interface CharacterReferenceGridResult {
  uri: string;
  mediaId?: string;
  sourceIds: string[];
  sourceUris: string[];
  projectId?: string;
  layout: 'single' | '2x2';
  generatedAt: number;
  fingerprint?: string;
}

function loadImage(uri: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`无法读取角色参考图: ${uri.slice(0, 80)}`));
    image.src = uri;
  });
}

/** Build and persist one labelled 2x2 contact sheet for workflow single-slot bindings. */
export async function createCharacterReferenceGrid(
  references: DirectorImageInput[],
  projectId?: string,
): Promise<CharacterReferenceGridResult> {
  const sourceIds = references.map((item) => item.sourceId).filter((id): id is string => Boolean(id));
  const sourceUris = references.map((item) => item.uri);
  const fingerprint = stableRenderFingerprint({
    projectId,
    references: references.slice(0, 4).map((item) => ({ sourceId: item.sourceId, uri: item.uri, label: item.label })),
  });
  const generatedAt = Date.now();
  if (references.length === 0) return { uri: '', sourceIds, sourceUris, projectId, layout: 'single', generatedAt, fingerprint };
  if (references.length === 1) return { uri: references[0].uri, sourceIds, sourceUris, projectId, layout: 'single', generatedAt, fingerprint };
  const cached = useMediaStore.getState().mediaFiles.find((file) =>
    file.projectId === projectId && file.renderMetadata?.kind === 'character-reference-grid' && file.renderMetadata?.fingerprint === fingerprint && Boolean(file.url),
  );
  if (cached?.url) {
    return { uri: cached.url, mediaId: cached.id, sourceIds, sourceUris, projectId, layout: '2x2', generatedAt: Number(cached.renderMetadata?.generatedAt ?? generatedAt), fingerprint };
  }
  if (typeof document === 'undefined') throw new Error('角色参考网格图只能在渲染器环境生成');

  const images = await Promise.all(
    references.slice(0, 4).map(async (reference) => ({ reference, image: await loadImage(await resolveImagePath(reference.uri)) })),
  );
  const tileWidth = 768;
  const tileHeight = 768;
  const labelHeight = 52;
  const canvas = document.createElement('canvas');
  canvas.width = tileWidth * 2;
  canvas.height = (tileHeight + labelHeight) * 2;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法创建角色参考网格画布');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.font = '28px sans-serif';
  context.textBaseline = 'middle';

  images.forEach(({ reference, image }, index) => {
    const column = index % 2;
    const row = Math.floor(index / 2);
    const x = column * tileWidth;
    const y = row * (tileHeight + labelHeight);
    const scale = Math.min(tileWidth / image.naturalWidth, tileHeight / image.naturalHeight);
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    context.drawImage(image, x + (tileWidth - width) / 2, y + (tileHeight - height) / 2, width, height);
    context.fillStyle = '#ffffff';
    context.fillRect(x, y + tileHeight, tileWidth, labelHeight);
    context.fillStyle = '#111111';
    context.fillText(`${index + 1}. ${reference.label ?? reference.sourceId ?? '角色'}`, x + 16, y + tileHeight + labelHeight / 2);
  });

  const dataUrl = canvas.toDataURL('image/png');
  const localUri = await saveImageToLocal(dataUrl, 'shots', `character-reference-grid-${generatedAt}.png`);
  const mediaStore = useMediaStore.getState();
  const folderId = mediaStore.getOrCreateCategoryFolder('ai-image');
  const mediaId = mediaStore.addMediaFromUrl({
    url: localUri,
    name: `角色参考网格图 - ${generatedAt}`,
    type: 'image',
    source: 'ai-image',
    folderId,
    projectId,
    renderMetadata: {
      kind: 'character-reference-grid',
      sourceCharacterIds: sourceIds,
      sourceUris,
      generatedAt,
      fingerprint,
      layout: '2x2',
    },
  });
  return { uri: localUri, mediaId, sourceIds, sourceUris, projectId, layout: '2x2', generatedAt, fingerprint };
}
