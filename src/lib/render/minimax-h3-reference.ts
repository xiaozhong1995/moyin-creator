import type {
  DirectorImageInput,
  RenderMediaKind,
  RenderMediaSlot,
  RenderReferenceMode,
  ReferenceDescription,
  SplitSceneRenderReferences,
} from './director-render-input';

export type H3ReferenceRole = 'main' | 'character_reference' | 'scene' | 'location' | 'reference_media';

export interface H3ReferenceManifestItem {
  pictureIndex: number;
  mediaIndex?: number;
  role: H3ReferenceRole;
  uri: string;
  comfyFilename: string;
  label?: string;
  sourceId?: string;
  source: Exclude<DirectorImageInput['source'], 'missing'>;
  purpose: string;
  kind?: 'picture' | 'video' | 'audio';
  slotIndex?: number;
  description?: string;
  descriptionSource?: ReferenceDescription['source'];
}

export interface H3ReferenceManifest {
  mode: 'ref2va' | 'dynamic-media';
  items: H3ReferenceManifestItem[];
  promptPictureTags: string[];
  generatedAt: number;
}

export const RENDER_MEDIA_SLOT_LIMITS = { picture: 9, video: 3, audio: 3 } as const;
export const H3_FIXED_REF2VA_PICTURE_LIMIT = 6;

export function emptyRenderReferences(mode: RenderReferenceMode = 'multimodal'): SplitSceneRenderReferences {
  return {
    mode,
    continuity: {},
    multimodal: {
      pictures: Array.from({ length: RENDER_MEDIA_SLOT_LIMITS.picture }, () => null),
      videos: Array.from({ length: RENDER_MEDIA_SLOT_LIMITS.video }, () => null),
      audios: Array.from({ length: RENDER_MEDIA_SLOT_LIMITS.audio }, () => null),
    },
  };
}

function normalizeSlot(slot: unknown, kind: RenderMediaKind, slotIndex: number): RenderMediaSlot | null {
  if (!slot || typeof slot !== 'object') return null;
  const value = slot as Record<string, unknown>;
  const uri = typeof value.uri === 'string' && value.uri.trim() ? value.uri.trim() : undefined;
  if (!uri) return null;
  const rawDescription = value.description;
  const description = typeof rawDescription === 'object' && rawDescription
    ? rawDescription as ReferenceDescription
    : typeof rawDescription === 'string' ? { text: rawDescription, source: 'upstream' as const, status: 'ready' as const, updatedAt: Date.now() } : undefined;
  return {
    slotIndex,
    kind,
    uri,
    name: typeof value.name === 'string' ? value.name : undefined,
    description,
    upstreamDescription: typeof value.upstreamDescription === 'string' ? value.upstreamDescription : undefined,
    descriptionSource: (value.descriptionSource as ReferenceDescription['source'] | undefined) ?? description?.source,
    mimeType: typeof value.mimeType === 'string' ? value.mimeType : undefined,
    size: typeof value.size === 'number' ? value.size : undefined,
    status: value.status === 'error' ? 'error' : 'ready',
    error: typeof value.error === 'string' ? value.error : undefined,
  };
}

export function normalizeRenderReferences(scene: {
  renderReferenceMode?: RenderReferenceMode;
  renderReferences?: SplitSceneRenderReferences;
  referenceMedia?: unknown[];
}): SplitSceneRenderReferences {
  const legacy = Array.isArray(scene.referenceMedia) ? scene.referenceMedia.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object')) : [];
  const mode = scene.renderReferenceMode ?? scene.renderReferences?.mode ?? 'multimodal';
  const result = emptyRenderReferences(mode);
  const existing = scene.renderReferences;
  if (existing) {
    result.continuity = {
      startFrame: normalizeSlot(existing.continuity?.startFrame, 'picture', 0) ?? undefined,
      endFrame: normalizeSlot(existing.continuity?.endFrame, 'picture', 0) ?? undefined,
    };
    for (const kind of ['pictures', 'videos', 'audios'] as const) {
      const mediaKind = kind === 'pictures' ? 'picture' : kind === 'videos' ? 'video' : 'audio';
      result.multimodal[kind] = Array.from({ length: RENDER_MEDIA_SLOT_LIMITS[mediaKind] }, (_, index) => normalizeSlot(existing.multimodal?.[kind]?.[index], mediaKind, index));
    }
  }
  for (const item of legacy) {
    const kind = item.kind === 'video' || item.kind === 'audio' ? item.kind : 'picture';
    const key = kind === 'picture' ? 'pictures' : kind === 'video' ? 'videos' : 'audios';
    const target = result.multimodal[key];
    const index = target.findIndex((slot) => !slot);
    if (index >= 0 && !target.some((slot) => slot?.uri === item.uri)) target[index] = normalizeSlot(item, kind, index);
  }
  return result;
}

export function effectiveReferenceMode(scene: { renderReferenceMode?: RenderReferenceMode; renderReferences?: Pick<SplitSceneRenderReferences, 'mode'>; referenceMedia?: unknown[] }): RenderReferenceMode {
  return scene.renderReferenceMode ?? scene.renderReferences?.mode ?? 'multimodal';
}

export interface H3ReferenceManifestCandidate {
  input: DirectorImageInput;
  comfyFilename?: string;
}

export interface H3MediaManifestCandidate {
  input: {
    uri: string;
    kind: 'picture' | 'video' | 'audio';
    slotIndex: number;
    name?: string;
    description?: ReferenceDescription;
    descriptionSource?: ReferenceDescription['source'];
    hasAudio?: boolean;
    audioMode?: 'paired' | 'standalone' | 'off';
  };
  comfyFilename?: string;
}

export interface H3PromptReference {
  tag: string;
  description?: string;
  purpose?: string;
}

/**
 * Replays a persisted Picture order while allowing a failed upload to be
 * omitted and renumbered by buildH3ReferenceManifest.
 */
export function orderH3ReferenceCandidates(
  candidates: H3ReferenceManifestCandidate[],
  persisted: H3ReferenceManifest,
): H3ReferenceManifestCandidate[] {
  const remaining = [...candidates];
  const ordered: H3ReferenceManifestCandidate[] = [];
  for (const item of persisted.items) {
    const index = remaining.findIndex((candidate) =>
      candidate.input.role === item.role &&
      candidate.input.uri === item.uri &&
      (!item.sourceId || candidate.input.sourceId === item.sourceId),
    );
    if (index < 0) continue;
    ordered.push(remaining[index]);
    remaining.splice(index, 1);
  }
  // Preserve the old Picture order first, then append newly added inputs in
  // their current order. A retry must not silently drop a reference added
  // after the original job was created.
  return [...ordered, ...remaining];
}

export function hasSameH3ReferenceInputs(
  manifest: H3ReferenceManifest,
  candidates: H3ReferenceManifestCandidate[],
): boolean {
  const uploaded = candidates.filter((candidate) => candidate.comfyFilename);
  if (uploaded.length !== manifest.items.length) return false;
  const remaining = [...uploaded];
  return manifest.items.every((item) => {
    const index = remaining.findIndex((candidate) =>
      candidate.input.role === item.role && candidate.input.uri === item.uri &&
      (!item.sourceId || candidate.input.sourceId === item.sourceId),
    );
    if (index < 0) return false;
    remaining.splice(index, 1);
    return true;
  });
}

const purposeByRole: Record<H3ReferenceRole, string> = {
  main: 'primary subject, base composition, and overall visual anchor',
  character_reference: 'identity, facial features, hairstyle, body proportions, wardrobe, and accessories',
  scene: 'environment layout, materials, lighting, atmosphere, and spatial structure',
  location: 'viewpoint, camera position, subject placement, framing, and composition',
  reference_media: 'the explicitly assigned visual reference content and its stated purpose',
};

export function isH3Ref2VAWorkflow(workflowId?: string): boolean {
  return Boolean(workflowId && /^minimax-h3-production-reference-t2v(?:-upscale)?$/i.test(workflowId));
}

export function isH3DynamicMediaWorkflow(workflowId?: string): boolean {
  return Boolean(workflowId && /^minimax-h3-production-reference-t2v-upscale-canvas$/i.test(workflowId));
}

export function isH3TemporalWorkflow(workflowId?: string): boolean {
  return workflowId === 'minimax-h3-production-t2v-i2v';
}

export function buildH3ReferenceManifest(candidates: H3ReferenceManifestCandidate[]): H3ReferenceManifest {
  const successful = candidates.filter((candidate): candidate is H3ReferenceManifestCandidate & { comfyFilename: string } => Boolean(candidate.input.uri && candidate.comfyFilename));
  const characterCount = successful.filter((candidate) => candidate.input.role === 'character_reference').length;
  if (characterCount > 4) throw new Error('H3 角色参考最多支持 4 张图片');
  if (successful.length > RENDER_MEDIA_SLOT_LIMITS.picture) throw new Error(`H3 Ref2VA 最多支持 ${RENDER_MEDIA_SLOT_LIMITS.picture} 张图片，当前 ${successful.length} 张`);
  const items = successful.map((candidate, index) => ({
    pictureIndex: index + 1,
    role: candidate.input.role as H3ReferenceRole,
    uri: candidate.input.uri,
    comfyFilename: candidate.comfyFilename,
    label: candidate.input.label,
    sourceId: candidate.input.sourceId,
    source: candidate.input.source as Exclude<DirectorImageInput['source'], 'missing'>,
    purpose: candidate.input.description?.text?.trim() || candidate.input.label?.trim() || purposeByRole[candidate.input.role as H3ReferenceRole],
    description: candidate.input.description?.text,
    descriptionSource: candidate.input.description?.source,
  }));
  return {
    mode: 'ref2va',
    items,
    promptPictureTags: items.map((item) => `<Picture ${item.pictureIndex}>`),
    generatedAt: Date.now(),
  };
}

export function buildH3MediaManifest(candidates: H3MediaManifestCandidate[]): H3ReferenceManifest {
  const successful = candidates.filter((candidate): candidate is H3MediaManifestCandidate & { comfyFilename: string } => Boolean(candidate.input.uri && candidate.comfyFilename));
  const counts = {
    picture: successful.filter((candidate) => candidate.input.kind === 'picture').length,
    video: successful.filter((candidate) => candidate.input.kind === 'video').length,
    audio: successful.filter((candidate) => candidate.input.kind === 'audio').length,
  };
  for (const kind of ['picture', 'video', 'audio'] as const) {
    if (counts[kind] > RENDER_MEDIA_SLOT_LIMITS[kind]) throw new Error(`H3 ${kind} 参考超过 ${RENDER_MEDIA_SLOT_LIMITS[kind]} 个槽位`);
  }
  const kindCounters = { picture: 0, video: 0, audio: 0 };
  const items = successful.map((candidate, index) => ({
    pictureIndex: index + 1,
    mediaIndex: ++kindCounters[candidate.input.kind],
    role: 'reference_media' as const,
    kind: candidate.input.kind,
    slotIndex: candidate.input.slotIndex,
    uri: candidate.input.uri,
    comfyFilename: candidate.comfyFilename,
    label: candidate.input.name,
    source: 'explicit' as const,
    purpose: candidate.input.description?.text ?? candidate.input.name?.trim() ?? purposeByRole.reference_media,
    description: candidate.input.description?.text,
    descriptionSource: candidate.input.descriptionSource ?? candidate.input.description?.source,
  }));
  return {
    mode: 'dynamic-media',
    items,
    promptPictureTags: items.filter((item) => item.kind === 'picture').map((item, index) => `<Picture ${index + 1}>`),
    generatedAt: Date.now(),
  };
}

export function validateH3ReferenceManifest(manifest: H3ReferenceManifest): string[] {
  const errors: string[] = [];
  manifest.items.forEach((item, index) => {
    if (manifest.mode === 'ref2va' && item.pictureIndex !== index + 1) errors.push('H3 manifest pictureIndex 必须从 1 连续编号');
    if (!item.comfyFilename) errors.push(`Picture ${item.pictureIndex} 缺少 ComfyUI 文件名`);
    if ((item.role as string) === 'start_frame' || (item.role as string) === 'end_frame') errors.push('Ref2VA manifest 不得包含首帧或尾帧');
  });
  if (new Set(manifest.items.map((item) => item.comfyFilename)).size !== manifest.items.length) errors.push('H3 manifest 中 ComfyUI 文件名必须唯一');
  if (manifest.mode === 'ref2va' && manifest.items.length > RENDER_MEDIA_SLOT_LIMITS.picture) errors.push(`H3 manifest 图片数量不得超过 ${RENDER_MEDIA_SLOT_LIMITS.picture} 张`);
  if (manifest.mode === 'dynamic-media') {
    for (const kind of ['picture', 'video', 'audio'] as const) {
      const items = manifest.items.filter((item) => item.kind === kind);
      if (items.length > RENDER_MEDIA_SLOT_LIMITS[kind]) errors.push(`H3 manifest ${kind} 数量不得超过 ${RENDER_MEDIA_SLOT_LIMITS[kind]} 个`);
      items.forEach((item, index) => {
        if (item.mediaIndex !== index + 1) errors.push(`H3 manifest ${kind} 编号必须从 1 连续编号`);
      });
    }
  }
  return errors;
}

/**
 * H3 does not infer the relationship between an uploaded media slot and the
 * prompt. Every supplied reference must be named explicitly as Picture N,
 * Video N, or Audio N. This check is deliberately strict because accepting a
 * six-section prompt without tags makes the render look successful while the
 * model silently ignores the intended reference mapping.
 */
export function hasRequiredH3ReferenceTags(prompt: string, references: H3PromptReference[]): boolean {
  const value = prompt ?? '';
  return references.every((reference) => value.includes(reference.tag));
}

function upsertH3Section(prompt: string, heading: string, content: string): string {
  const lines = prompt.trim().split(/\r?\n/);
  const headingLine = `${heading}:`;
  const start = lines.findIndex((line) => line.trim().toLowerCase() === headingLine);
  if (start < 0) return `${prompt.trim()}\n\n${headingLine}\n${content}`.trim();

  const next = lines.findIndex((line, index) => index > start && H3_PROMPT_SECTIONS.has(line.trim().replace(/:$/, '').toLowerCase()));
  const end = next < 0 ? lines.length : next;
  const existing = lines.slice(start + 1, end).join('\n').trim();
  lines.splice(start + 1, end - start - 1, content, ...(existing ? [existing] : []));
  return lines.join('\n').trim();
}

const H3_PROMPT_SECTIONS = new Set([
  'subject_definitions',
  'summary',
  'retention_analysis',
  'detailed_description',
  'overall_soundscape',
  'non_diegetic_music',
]);

/**
 * Repairs an AI-edited prompt that contains the six H3 sections but omitted
 * the official media tags. It preserves the model's prose and adds an
 * explicit, auditable mapping in the definition/summary/retention sections.
 */
export function ensureH3ReferenceTags(prompt: string, references: H3PromptReference[]): string {
  const value = prompt?.trim() || '';
  if (!references.length || hasRequiredH3ReferenceTags(value, references)) return value;

  const definitions = references.map((reference, index) =>
    `${reference.tag} defines reference ${index + 1}${reference.description ? `: ${reference.description}` : ''}${reference.purpose ? `; preserve ${reference.purpose}.` : '.'}`,
  ).join('\n');
  const tags = references.map((reference) => reference.tag).join(', ');
  const retention = references.map((reference) =>
    `${reference.tag}: fully_preserved - retain ${reference.description || reference.purpose || 'the supplied visual identity and relevant attributes'}.`,
  ).join('\n');

  let repaired = value;
  repaired = upsertH3Section(repaired, 'subject_definitions', definitions);
  repaired = upsertH3Section(repaired, 'summary', `Use ${tags} as the verified reference media according to their assigned descriptions.`);
  repaired = upsertH3Section(repaired, 'retention_analysis', retention);
  return repaired;
}

export function buildH3Ref2VAPrompt(prompt: string, manifest: H3ReferenceManifest): string {
  const errors = validateH3ReferenceManifest(manifest);
  if (errors.length) throw new Error(errors.join('；'));
  const subjectLines = manifest.items.map((item, index) => {
    const label = item.label ? ` (${item.label})` : '';
    return `<Subject ${index + 1}>${label} is defined by <Picture ${item.pictureIndex}>; preserve ${item.purpose}.`;
  });
  const retentionLines = manifest.items.map((item, index) =>
    `<Subject ${index + 1}> (reference image ${item.pictureIndex}): fully_preserved - retain ${item.description?.trim() || item.purpose}.`,
  );
  return [
    'subject_definitions:',
    subjectLines.join('\n') || '<Subject 1> is defined by the shot description.',
    '',
    'summary:',
    manifest.items.length
      ? `Use ${manifest.promptPictureTags.join(', ')} as the verified visual references while preserving their defined roles.`
      : 'Generate the target video from the shot description without reference images.',
    '',
    'retention_analysis:',
    retentionLines.join('\n') || '<Subject 1>: fully_preserved - retain the described visual identity and structure.',
    '',
    'detailed_description:',
    prompt.trim(),
    '',
    'overall_soundscape:',
    'Natural synchronized environmental sound and physically plausible action sounds matching the described scene.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
}

function mediaTag(item: H3ReferenceManifestItem, manifest: H3ReferenceManifest): string {
  if (manifest.mode === 'ref2va') return `<Picture ${item.pictureIndex}>`;
  if (manifest.mode === 'dynamic-media' && item.mediaIndex) {
    return `<${item.kind === 'picture' ? 'Picture' : item.kind === 'video' ? 'Video' : 'Audio'} ${item.mediaIndex}>`;
  }
  if (item.kind === 'video') {
    const index = manifest.items.filter((candidate) => candidate.kind === 'video' && candidate.pictureIndex <= item.pictureIndex).length;
    return `<Video ${index}>`;
  }
  if (item.kind === 'audio') {
    const index = manifest.items.filter((candidate) => candidate.kind === 'audio' && candidate.pictureIndex <= item.pictureIndex).length;
    return `<Audio ${index}>`;
  }
  const index = manifest.items.filter((candidate) => candidate.kind === 'picture' && candidate.pictureIndex <= item.pictureIndex).length;
  return `<Picture ${index}>`;
}

export function getH3PromptReferences(manifest: H3ReferenceManifest): H3PromptReference[] {
  return manifest.items.map((item) => ({
    tag: mediaTag(item, manifest),
    description: item.description,
    purpose: item.purpose,
  }));
}

export function buildH3DynamicMediaPrompt(prompt: string, manifest: H3ReferenceManifest): string {
  const errors = validateH3ReferenceManifest(manifest);
  if (errors.length) throw new Error(errors.join('；'));
  const definitions = manifest.items.map((item, index) => `${mediaTag(item, manifest)} defines reference ${index + 1}: ${item.description ?? item.purpose}.`);
  const tags = manifest.items.map((item) => mediaTag(item, manifest));
  return [
    'subject_definitions:',
    definitions.join('\n') || '<Subject 1> is defined by the shot description.',
    '',
    'summary:',
    tags.length ? `Use ${tags.join(', ')} only according to their assigned descriptions.` : 'Generate the target video from the shot description without reference media.',
    '',
    'retention_analysis:',
    definitions.join('\n') || '<Subject 1>: fully_preserved - retain the described visual identity and structure.',
    '',
    'detailed_description:',
    prompt.trim(),
    '',
    'overall_soundscape:',
    manifest.items.filter((item) => item.kind === 'audio' || item.kind === 'video').map((item) => `${mediaTag(item, manifest)}: ${item.description ?? item.purpose}.`).join('\n') || 'Natural synchronized environmental sound matching the described scene.',
    '',
    'non_diegetic_music:',
    'N/A',
  ].join('\n');
}
