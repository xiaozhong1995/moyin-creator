// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  CheckCircle2,
  CircleAlert,
  Loader2,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Server,
  Settings2,
  Video,
  WandSparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Textarea } from '@/components/ui/textarea';
import { Separator } from '@/components/ui/separator';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useProjectStore } from '@/stores/project-store';
import { useWorkflowStore } from '@/stores/workflow-store';
import { useRenderJobStore } from '@/stores/render-job-store';
import { useActiveDirectorProject, useDirectorStore } from '@/stores/director-store';
import { getVideoApiConfig } from '@/components/panels/director/use-video-generation';
import { enqueueRenderJob, submitRenderJob, pollJobUntilDone, retryRenderJob, cancelRenderJob } from '@/lib/render/render-service';
import { isRenderSchedulerRunning, startRenderScheduler, stopRenderScheduler } from '@/lib/render/render-scheduler';
import { buildDirectorRenderInputs, buildDirectorRenderPrompt } from '@/lib/render/director-render-input-builder';
import { archiveDirectorRenderJob, isCurrentDirectorRenderJob } from '@/lib/render/director-render-service';
import { recommendDirectorWorkflow } from '@/lib/render/workflow-recommendation';
import type { GenerationJob } from '@/lib/render/types';
import { reconcileJobs } from '@/lib/render/task-reconciliation';
import { useResolvedImageUrl } from '@/hooks/use-resolved-image-url';
import type { SplitScene } from '@/stores/director-store';
import { useWorkstationStore } from '@/stores/workstation-store';
import type { DirectorRenderInputBuildResult } from '@/lib/render/director-render-input-builder';
import type { WorkflowRecommendation } from '@/lib/render/workflow-recommendation';
import type { WorkflowTemplate } from '@/lib/render/workflow-template';
import { ensureH3ReferenceTags, normalizeRenderReferences, RENDER_MEDIA_SLOT_LIMITS } from '@/lib/render/minimax-h3-reference';
import { preserveH3SourceDialogue, validateH3TranslationFidelity } from '@/lib/render/h3-prompt-fidelity';
import { stripGlobalNarrativeContext } from '@/lib/generation/prompt-scope';
import { saveMediaToLocal } from '@/lib/image-storage';
import type { RenderMediaKind, RenderMediaSlot, SplitSceneRenderReferences } from '@/lib/render/director-render-input';
import { callFeatureAPI } from '@/lib/ai/feature-router';
import { MediaLibrarySelector } from '@/components/panels/director/media-library-selector';
import { SceneLibrarySelector } from '@/components/panels/director/scene-library-selector';
import { CharacterSelector } from '@/components/panels/director/character-selector';
import { useCharacterLibraryStore } from '@/stores/character-library-store';

async function requestEnglishH3Prompt(scene: SplitScene, chinesePrompt: string): Promise<string> {
  const shotPrompt = stripGlobalNarrativeContext(chinesePrompt);
  const references = normalizeRenderReferences(scene);
  const promptReferences = [
    ...references.multimodal.pictures.filter(Boolean).map((slot, index) => ({ tag: `<Picture ${index + 1}>`, description: slot?.description?.text, purpose: 'the supplied picture reference' })),
    ...references.multimodal.videos.filter(Boolean).map((slot, index) => ({ tag: `<Video ${index + 1}>`, description: slot?.description?.text, purpose: 'the supplied video reference' })),
    ...references.multimodal.audios.filter(Boolean).map((slot, index) => ({ tag: `<Audio ${index + 1}>`, description: slot?.description?.text, purpose: 'the supplied audio reference' })),
  ];
  const mediaContext = [
    ...references.multimodal.pictures.filter((slot): slot is RenderMediaSlot => Boolean(slot)).map((slot, index) => `<Picture ${index + 1}>: ${slot.description?.text || 'no description'}`),
    ...references.multimodal.videos.filter((slot): slot is RenderMediaSlot => Boolean(slot)).map((slot, index) => `<Video ${index + 1}>: ${slot.description?.text || 'no description'}`),
    ...references.multimodal.audios.filter((slot): slot is RenderMediaSlot => Boolean(slot)).map((slot, index) => `<Audio ${index + 1}>: ${slot.description?.text || 'no description'}`),
  ].join('\n');
  const result = await callFeatureAPI(
    'chat',
    `You are a MiniMax H3 prompt translator. Translate the Chinese shot brief into precise natural English for a video generation model.

STRICT OUTPUT CONTRACT:
1. Return exactly these six headings, in this exact order, with no markdown fences or explanations: subject_definitions, summary, retention_analysis, detailed_description, overall_soundscape, non_diegetic_music.
2. Output English only except for explicit dialogue text, which must remain exactly in its provided language.
3. The following media tags are mandatory: ${promptReferences.map((reference) => reference.tag).join(', ') || 'none'}.
4. Copy every mandatory media tag character-for-character, including angle brackets and the number. Do not rename, translate, omit, duplicate, or invent tags.
5. Each mandatory tag must appear at least once in subject_definitions and at least once in retention_analysis. The summary must list all mandatory tags.
6. The tag order must match the reference media order. Treat each tag as a pointer to the corresponding uploaded media slot; never use a generic phrase such as "the reference images" instead of the tags.
7. If a tag has no description, assign it a neutral role based only on its slot label; do not invent identity details.

LOSSLESS TRANSLATION REQUIREMENTS:
8. This is a lossless translation, not a summary, rewrite, adaptation, or prompt optimization. Translate every sentence, clause, list item, and constraint from the Chinese brief. Do not omit details because they are repetitive or difficult to translate.
9. The detailed_description section must contain the complete translated current-shot brief, including visual setup, motion and video requirements, shot-local setting, characters, clothing, hairstyle, props, spatial relationships, staging, camera position, shot size, camera equipment, movement speed, focus transitions, timing beats, lighting logic, negative constraints, and causal continuity.
10. Preserve every duration, timestamp, camera value, temperature, count, and other numeric parameter exactly. Preserve the order and causal relationship of each timed beat.
11. Preserve all explicit dialogue exactly in the original language, including the speaker, wording, ellipses, question marks, and other punctuation. Do not summarize story context or replace dialogue with a statement that someone speaks.
12. Keep every environment sound and sound effect, synchronized action, lighting detail, atmosphere detail, and avoidance constraint. The summary may be concise, but it cannot replace any source detail that belongs in detailed_description.
13. Translate named characters consistently into natural English transliterations or role names, while preserving their identities and relationships. Do not add characters, actions, camera cuts, future events, or plot events from outside the current shot.

Required output template:
subject_definitions:
<mandatory tag> defines ...

summary:
Use <mandatory tag> ...

retention_analysis:
<mandatory tag>: fully_preserved - retain ...

detailed_description:
...

overall_soundscape:
...

non_diegetic_music:
...

Dialogue and speech rules:
- Never invent, paraphrase, or infer dialogue from visual actions such as holding a phone, talking on the phone, opening the mouth, communicating, or looking at someone.
- If the Chinese brief contains explicit dialogue, preserve the exact words, language, and punctuation provided inside quotation marks. Detect the speaking language from the dialogue text: if it is Chinese characters, specify clear, standard Mandarin Chinese (Putonghua) pronunciation; if it is English text, specify clear, natural English pronunciation; if it mixes Chinese and English, preserve the mixed language and specify the corresponding pronunciation for each part. In every case, require natural pronunciation, intelligible articulation, and no invented or substituted words.
- If the Chinese brief contains no explicit dialogue, add an explicit instruction in the detailed_description or overall_soundscape that there is no dialogue, no speech, and no vocal sound. Do not turn a phone conversation or other visual action into spoken audio.
- Keep environmental sounds and sound effects separate from dialogue. Do not describe ambient sound as speech.` ,
    `Chinese shot brief:\n${shotPrompt}\n\nReference media descriptions:\n${mediaContext || 'None'}\n\nMANDATORY H3 MEDIA MAPPING:\n${promptReferences.length ? promptReferences.map((reference) => `${reference.tag} = ${reference.description || reference.purpose || 'the supplied reference media slot'}`).join('\n') : 'There are no reference media tags.'}`,
    { maxTokens: 8000, temperature: 0.1, requestLabel: 'render-prompt-translation' },
  );
  const promptWithDialogue = preserveH3SourceDialogue(shotPrompt, result);
  const fidelity = validateH3TranslationFidelity(shotPrompt, promptWithDialogue);
  if (!fidelity.valid) {
    throw new Error(`AI 英文提示词未完整翻译原文：${fidelity.issues.slice(0, 3).join('；')}`);
  }
  // Models occasionally return the six sections but omit the official H3
  // media tags. Repair the draft before it is persisted in the render card.
  return ensureH3ReferenceTags(promptWithDialogue, promptReferences);
}

const statusLabels: Record<string, string> = {
  queued: '排队中', uploading: '上传中', submitted: '已提交', running: '渲染中',
  succeeded: '远端完成', downloading: '下载中', importing: '归档中', imported: '已归档', archive_failed: '归档失败', failed: '失败', cancelled: '已取消', unknown: '待对账',
};

function statusVariant(status: string): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (status === 'failed' || status === 'archive_failed') return 'destructive';
  if (status === 'succeeded' || status === 'imported') return 'default';
  if (status === 'running' || status === 'submitted' || status === 'downloading' || status === 'importing') return 'secondary';
  return 'outline';
}

function ReferenceMediaPreview({ src, kind, label }: { src: string; kind: RenderMediaKind; label: string }) {
  const resolved = useResolvedImageUrl(src);
  const [failed, setFailed] = useState(false);

  if (kind === 'picture') {
    return resolved && !failed ? (
      <div className="overflow-hidden border bg-muted/30">
        <img
          src={resolved}
          alt={label}
          className="aspect-video w-full object-cover"
          onError={() => setFailed(true)}
        />
      </div>
    ) : (
      <div className="flex aspect-video items-center justify-center border bg-muted/30 px-2 text-center text-[11px] text-muted-foreground">
        图片加载失败
      </div>
    );
  }

  return (
    <div className="flex aspect-video items-center justify-center border bg-muted/30 text-[11px] text-muted-foreground">
      {kind === 'video' ? '视频参考' : '音频参考'}
    </div>
  );
}

interface RenderSceneCardProps {
  scene: SplitScene;
  renderPrompt: string;
  built: DirectorRenderInputBuildResult;
  inputSummary: string;
  recommendation: WorkflowRecommendation;
  effectiveWorkflowId?: string;
  effectiveTemplate?: WorkflowTemplate;
  providerIssue: string | null;
  backend: 'provider_api' | 'comfyui';
  submitting: boolean;
  templates: WorkflowTemplate[];
  onUpdateField: (sceneId: number, field: keyof SplitScene, value: unknown) => void;
  onWorkflowChange: (scene: SplitScene, workflowId: string) => void;
  onSubmit: (scene: SplitScene) => void;
}

function RenderSceneCard({
  scene,
  renderPrompt,
  built,
  inputSummary,
  recommendation,
  effectiveWorkflowId,
  effectiveTemplate,
  providerIssue,
  backend,
  submitting,
  templates,
  onUpdateField,
  onWorkflowChange,
  onSubmit,
}: RenderSceneCardProps) {
  const references = normalizeRenderReferences(scene);
  const referenceMedia = built.inputs.referenceMedia ?? [];
  const characters = useCharacterLibraryStore((state) => state.characters);
  const [addingMedia, setAddingMedia] = useState(false);
  const [adjustingPrompt, setAdjustingPrompt] = useState(false);
  const [editingDescription, setEditingDescription] = useState<{ kind: RenderMediaKind; index: number } | null>(null);
  const [descriptionDraft, setDescriptionDraft] = useState('');

  const updateReferences = (next: SplitSceneRenderReferences) => onUpdateField(scene.id, 'renderReferences' as keyof SplitScene, next);

  const persistReferences = (next: SplitSceneRenderReferences) => {
    updateReferences(next);
    const promptState = scene.renderPrompt ?? { originalPrompt: renderPrompt, adjustedPromptStatus: 'empty' as const };
    onUpdateField(scene.id, 'renderPrompt' as keyof SplitScene, {
      ...promptState,
      adjustedPromptStatus: promptState.adjustedPrompt ? 'stale' : 'empty',
    });
  };

  const slotList = (kind: RenderMediaKind): Array<RenderMediaSlot | null> => {
    if (kind === 'picture') return references.multimodal.pictures;
    if (kind === 'video') return references.multimodal.videos;
    return references.multimodal.audios;
  };

  const setSlot = (kind: RenderMediaKind, index: number, slot: RenderMediaSlot | null) => {
    const next = normalizeRenderReferences(scene);
    const key = kind === 'picture' ? 'pictures' : kind === 'video' ? 'videos' : 'audios';
    next.multimodal[key][index] = slot;
    persistReferences(next);
  };

  const setContinuitySlot = (kind: 'startFrame' | 'endFrame', slot: RenderMediaSlot | undefined) => {
    const next = normalizeRenderReferences(scene);
    next.continuity[kind] = slot;
    updateReferences(next);
  };

  const saveReferenceFile = async (kind: RenderMediaKind, index: number, file: File) => {
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error ?? new Error('读取媒体失败'));
        reader.readAsDataURL(file);
      });
      const uri = await saveMediaToLocal(dataUrl, kind, file.name);
      setSlot(kind, index, {
        slotIndex: index, kind, uri, name: file.name, mimeType: file.type, size: file.size,
        status: 'ready',
        description: { text: '', source: 'manual', status: 'missing', updatedAt: Date.now() },
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '参考媒体读取失败');
    }
  };

  const saveContinuityFile = async (kind: 'startFrame' | 'endFrame', file: File) => {
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'));
        reader.readAsDataURL(file);
      });
      const uri = await saveMediaToLocal(dataUrl, 'picture', file.name);
      setContinuitySlot(kind, {
        slotIndex: 0,
        kind: 'picture',
        uri,
        name: file.name,
        mimeType: file.type,
        size: file.size,
        status: 'ready',
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '连续性图片读取失败');
    }
  };

  const addReferenceMedia = async (files: FileList | null, targetKind?: RenderMediaKind, targetIndex?: number) => {
    if (!files?.length) return;
    setAddingMedia(true);
    try {
      for (const file of Array.from(files)) {
        const kind = file.type.startsWith('image/') ? 'picture' : file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : undefined;
        if (!kind) continue;
        const currentSlots = slotList(kind);
        const firstEmpty = targetKind === kind && targetIndex !== undefined ? targetIndex : currentSlots.findIndex((slot) => !slot);
        if (targetKind === kind && targetIndex !== undefined) targetIndex = undefined;
        if (firstEmpty < 0) {
          toast.error(`${kind === 'picture' ? '图片' : kind === 'video' ? '视频' : '音频'}槽位已满`);
          continue;
        }
        await saveReferenceFile(kind, firstEmpty, file);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '参考媒体读取失败');
    } finally {
      setAddingMedia(false);
    }
  };

  const adjustPrompt = async () => {
    setAdjustingPrompt(true);
    const originalPrompt = renderPrompt.trim();
    try {
      const adjustedPrompt = await requestEnglishH3Prompt(scene, originalPrompt);
      onUpdateField(scene.id, 'renderPrompt' as keyof SplitScene, {
        ...scene.renderPrompt,
        originalPrompt,
        adjustedPrompt: adjustedPrompt.trim(),
        adjustedPromptStatus: 'ready',
        adjustedPromptGeneratedAt: Date.now(),
        adjustedPromptInputFingerprint: built.fingerprint,
      });
      toast.success('H3 提示词已调整');
    } catch (error) {
      onUpdateField(scene.id, 'renderPrompt' as keyof SplitScene, { ...scene.renderPrompt, originalPrompt, adjustedPromptStatus: 'error' });
      toast.error(error instanceof Error ? error.message : '提示词调整失败');
    } finally {
      setAdjustingPrompt(false);
    }
  };

  const editDescription = (kind: RenderMediaKind, index: number) => {
    const current = slotList(kind)[index];
    if (!current) return;
    setDescriptionDraft(current.description?.text ?? '');
    setEditingDescription({ kind, index });
  };

  const saveDescription = () => {
    if (!editingDescription) return;
    const current = slotList(editingDescription.kind)[editingDescription.index];
    if (!current) return;
    const text = descriptionDraft.trim();
    setSlot(editingDescription.kind, editingDescription.index, {
      ...current,
      description: { text, source: 'manual', status: text ? 'ready' : 'missing', updatedAt: Date.now() },
      descriptionSource: 'manual',
    });
    setEditingDescription(null);
  };

  const clearSlot = (kind: RenderMediaKind, index: number) => setSlot(kind, index, null);

  const continuitySlot = (kind: 'startFrame' | 'endFrame') => references.continuity[kind];

  const setContinuityLibraryImage = (kind: 'startFrame' | 'endFrame', uri: string) => {
    setContinuitySlot(kind, {
      slotIndex: 0,
      kind: 'picture',
      uri,
      name: '素材库图片',
      status: 'ready',
    });
  };

  const appendPictureReference = (uri: string, name: string, description: string) => {
    const next = normalizeRenderReferences(scene);
    const index = next.multimodal.pictures.findIndex((slot) => !slot);
    if (index < 0) {
      toast.error(`图片参考槽位已满（最多 ${RENDER_MEDIA_SLOT_LIMITS.picture} 张）`);
      return;
    }
    next.multimodal.pictures[index] = {
      slotIndex: index,
      kind: 'picture',
      uri,
      name,
      status: 'ready',
      description: { text: description, source: 'generated', status: 'ready', updatedAt: Date.now() },
      descriptionSource: 'generated',
    };
    persistReferences(next);
  };

  const replaceLibraryPictureGroup = (
    prefix: string,
    entries: Array<{ uri: string; name: string; description: string }>,
  ) => {
    const next = normalizeRenderReferences(scene);
    next.multimodal.pictures = next.multimodal.pictures.map((slot) => slot?.name?.startsWith(prefix) ? null : slot);
    for (const entry of entries) {
      const index = next.multimodal.pictures.findIndex((slot) => !slot);
      if (index < 0) break;
      next.multimodal.pictures[index] = {
        slotIndex: index,
        kind: 'picture',
        uri: entry.uri,
        name: entry.name,
        status: 'ready',
        description: { text: entry.description, source: 'generated', status: 'ready', updatedAt: Date.now() },
        descriptionSource: 'generated',
      };
    }
    persistReferences(next);
  };

  const updateSceneLibraryReference = (
    isEndFrame: boolean,
    sceneLibraryId: string | undefined,
    viewpointId: string | undefined,
    referenceImage: string | undefined,
    subViewId?: string,
  ) => {
    const prefix = '场景库 ·';
    const entries = referenceImage ? [{ uri: referenceImage, name: `${prefix} 场景参考`, description: '当前分镜所选场景库视角的环境、空间布局和光影参考。' }] : [];
    if (isEndFrame) {
      onUpdateField(scene.id, 'endFrameSceneLibraryId', sceneLibraryId);
      onUpdateField(scene.id, 'endFrameViewpointId', viewpointId);
      onUpdateField(scene.id, 'endFrameSubViewId', subViewId);
      if (scene.renderReferenceMode === 'continuity') {
        if (referenceImage) setContinuityLibraryImage('endFrame', referenceImage);
        else setContinuitySlot('endFrame', undefined);
      } else {
        replaceLibraryPictureGroup(prefix, entries);
      }
      return;
    }
    onUpdateField(scene.id, 'sceneLibraryId', sceneLibraryId);
    onUpdateField(scene.id, 'viewpointId', viewpointId);
    onUpdateField(scene.id, 'subViewId', subViewId);
    onUpdateField(scene.id, 'sceneReferenceImage', referenceImage);
    if (scene.renderReferenceMode === 'continuity') {
      if (referenceImage) setContinuityLibraryImage('startFrame', referenceImage);
      else setContinuitySlot('startFrame', undefined);
    } else {
      replaceLibraryPictureGroup(prefix, entries);
    }
  };

  const updateCharacterLibraryReferences = (ids: string[], variationMap: Record<string, string> = scene.characterVariationMap ?? {}) => {
    onUpdateField(scene.id, 'characterIds', ids);
    onUpdateField(scene.id, 'characterVariationMap', variationMap);
    const entries = ids.flatMap((id) => {
      const character = characters.find((item) => item.id === id);
      if (!character) return [];
      const variation = variationMap[id] ? character.variations?.find((item) => item.id === variationMap[id]) : undefined;
      const uri = variation?.referenceImage || character.views?.[0]?.imageUrl || character.thumbnailUrl || character.referenceImages?.[0];
      if (!uri) return [];
      return [{ uri, name: `角色库 · ${character.name}${variation ? ` · ${variation.name}` : ''}`, description: `角色${character.name}${variation ? `的${variation.name}` : ''}的外观、身份和服装一致性参考。` }];
    });
    replaceLibraryPictureGroup('角色库 ·', entries);
  };

  const continuityInput = (kind: 'startFrame' | 'endFrame', label: string) => {
    const slot = continuitySlot(kind);
    return <div className="space-y-1 border p-2 text-xs"><div className="font-medium">{label}</div>{slot ? <><ReferenceMediaPreview src={slot.uri ?? ''} kind="picture" label={label} /><div className="truncate text-muted-foreground" title={slot.name}>{slot.name ?? label}</div><div className="mt-1 flex flex-wrap gap-2"><MediaLibrarySelector sceneId={scene.id} isEndFrame={kind === 'endFrame'} onSelect={(url) => setContinuityLibraryImage(kind, url)} disabled={submitting} /><label className="cursor-pointer text-primary"><input type="file" accept="image/*" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void saveContinuityFile(kind, file); event.target.value = ''; }} />替换</label><button type="button" className="text-destructive" onClick={() => setContinuitySlot(kind, undefined)}>删除</button></div></> : <div className="space-y-2"><label className="flex aspect-video cursor-pointer items-center justify-center border border-dashed text-muted-foreground"><input type="file" accept="image/*" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void saveContinuityFile(kind, file); event.target.value = ''; }} />+ 上传</label><MediaLibrarySelector sceneId={scene.id} isEndFrame={kind === 'endFrame'} onSelect={(url) => setContinuityLibraryImage(kind, url)} disabled={submitting} /></div>}</div>;
  };

  const mediaSlotGrid = (kind: RenderMediaKind, label: string) => {
    const slots = slotList(kind);
    const accept = kind === 'picture' ? 'image/*' : `${kind}/*`;
    return <div className="space-y-1"><div className="text-xs font-medium">{label}（最多 {RENDER_MEDIA_SLOT_LIMITS[kind]} 个）</div><div className="grid grid-cols-3 gap-1">{slots.map((slot, index) => <div key={`${kind}-${index}`} className="min-h-16 overflow-hidden border p-1 text-[10px]">{slot ? <><ReferenceMediaPreview src={slot.uri ?? ''} kind={kind} label={slot.name ?? `${label} ${index + 1}`} /><div className="mt-1 truncate font-medium" title={slot.name ?? undefined}>{index + 1}. {slot.name ?? kind}</div><div className="truncate text-muted-foreground" title={slot.description?.text || undefined}>{slot.description?.text || '待补充说明'}</div><div className="mt-1 flex flex-wrap gap-x-2 gap-y-1"><button type="button" className="text-primary" onClick={() => editDescription(kind, index)}>说明</button><label className="cursor-pointer text-primary"><input type="file" accept={accept} className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void saveReferenceFile(kind, index, file); event.target.value = ''; }} />替换</label><button type="button" className="text-destructive" onClick={() => clearSlot(kind, index)}>删除</button></div></> : <label className="flex aspect-video cursor-pointer items-center justify-center text-muted-foreground"><input type="file" accept={accept} className="hidden" onChange={(event) => { void addReferenceMedia(event.target.files, kind, index); event.target.value = ''; }} />+ 上传</label>}</div>)}</div></div>;
  };

  return (
    <div className="space-y-3 border p-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center bg-muted text-xs font-semibold">{scene.id + 1}</div>
        <div className="min-w-[240px] flex-1">
          <div className="text-sm font-medium">{scene.sceneName || `分镜 ${scene.id + 1}`}</div>
          <div className="mt-1 text-xs text-muted-foreground">{scene.sceneLocation || '未设置场景地点'} · {scene.duration || 5} 秒</div>
        </div>
        <Badge variant={scene.videoStatus === 'completed' ? 'default' : scene.videoStatus === 'failed' ? 'destructive' : 'outline'}>
          {scene.videoStatus === 'completed' ? '已有成片' : scene.videoStatus === 'generating' ? '生成中' : '待生成'}
        </Badge>
  <Button size="sm" variant="outline" onClick={() => onSubmit(scene)} disabled={submitting || !renderPrompt || (backend === 'comfyui' && !effectiveWorkflowId) || Boolean(providerIssue) || built.report.errors.length > 0}>
          {scene.videoStatus === 'completed' ? '重新渲染' : '提交渲染'}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2 border border-dashed p-2 text-xs">
        <span className="font-medium">参考模式</span>
        <Button type="button" size="sm" variant={scene.renderReferenceMode === 'continuity' ? 'default' : 'outline'} onClick={() => onUpdateField(scene.id, 'renderReferenceMode' as keyof SplitScene, 'continuity')}>连续性</Button>
        <Button type="button" size="sm" variant={scene.renderReferenceMode !== 'continuity' ? 'default' : 'outline'} onClick={() => onUpdateField(scene.id, 'renderReferenceMode' as keyof SplitScene, 'multimodal')}>多素材参考</Button>
      </div>

      {scene.renderReferenceMode === 'continuity' ? <div className="space-y-2 border border-dashed p-2"><div className="text-xs font-medium">H3 连续性素材</div><div className="grid gap-2 md:grid-cols-2">{continuityInput('startFrame', '首帧图片')}{continuityInput('endFrame', '尾帧图片（可选）')}</div></div> : <div className="space-y-3 border border-dashed p-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium">H3 多模态固定素材槽位（图片 {referenceMedia.filter((item) => item.kind === 'picture').length} · 视频 {referenceMedia.filter((item) => item.kind === 'video').length} · 音频 {referenceMedia.filter((item) => item.kind === 'audio').length}）</span>
          <div className="flex flex-wrap items-center gap-2">
          <MediaLibrarySelector sceneId={scene.id} onSelect={(url) => appendPictureReference(url, '素材库图片', '当前项目素材库中的图片参考。')} disabled={submitting} />
          <SceneLibrarySelector sceneId={scene.id} selectedSceneLibraryId={scene.sceneLibraryId} selectedViewpointId={scene.viewpointId} selectedSubViewId={scene.subViewId} onChange={(sceneLibraryId, viewpointId, referenceImage, subViewId) => updateSceneLibraryReference(false, sceneLibraryId, viewpointId, referenceImage, subViewId)} disabled={submitting} />
          <CharacterSelector selectedIds={scene.characterIds || []} characterVariationMap={scene.characterVariationMap} onChange={(ids) => updateCharacterLibraryReferences(ids)} onChangeVariation={(characterId, variationId) => { const next = { ...(scene.characterVariationMap || {}) }; if (variationId) next[characterId] = variationId; else delete next[characterId]; updateCharacterLibraryReferences(scene.characterIds || [], next); }} disabled={submitting} />
          <label className="inline-flex cursor-pointer items-center gap-1 text-xs text-primary">
            <input type="file" accept="image/*,video/*,audio/*" multiple className="hidden" onChange={(event) => { void addReferenceMedia(event.target.files); event.target.value = ''; }} />
            {addingMedia ? '读取中...' : '添加图片 / 视频 / 音频'}
          </label>
          </div>
        </div>
        {mediaSlotGrid('picture', '图片参考')}{mediaSlotGrid('video', '参考视频')}{mediaSlotGrid('audio', '音频参考')}
      </div>}

      <div className="grid gap-3 lg:grid-cols-3">
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">首帧图片说明（可编辑，随渲染）</span>
          <Textarea value={scene.imagePromptZh || scene.imagePrompt || ''} onChange={(event) => onUpdateField(scene.id, 'imagePromptZh', event.target.value)} rows={4} placeholder="暂无首帧提示词" />
        </label>
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">动作提示词（导演台）</span>
          <Textarea value={scene.videoPromptZh || scene.videoPrompt || ''} onChange={(event) => onUpdateField(scene.id, 'videoPromptZh', event.target.value)} rows={4} placeholder="暂无动作提示词" />
        </label>
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">尾帧图片说明（可编辑，随渲染）</span>
          <Textarea value={scene.endFramePromptZh || scene.endFramePrompt || ''} onChange={(event) => onUpdateField(scene.id, 'endFramePromptZh', event.target.value)} rows={4} placeholder="暂无尾帧提示词" />
        </label>
      </div>
      {backend === 'comfyui' && <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">本分镜工作流</span>
          <select value={effectiveWorkflowId ?? ''} onChange={(event) => onWorkflowChange(scene, event.target.value)} className="flex h-10 w-full rounded-md border border-input bg-accent/50 px-3 py-2 text-sm">
            <option value="">选择本分镜工作流</option>
            {templates.map((template) => <option key={template.id} value={template.id}>{template.name} ({template.licenseStatus})</option>)}
          </select>
        </label>
        <div className="pb-2 text-xs text-muted-foreground">每个分镜独立生效，不会沿用其他分镜的选择</div>
      </div>}
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">查看/编辑导演完整渲染提示词</summary>
        <div className="mt-2 space-y-2"><Textarea value={renderPrompt} readOnly rows={7} placeholder="中文导演渲染提示词" /><Textarea value={scene.renderPrompt?.adjustedPrompt ?? ''} onChange={(event) => onUpdateField(scene.id, 'renderPrompt' as keyof SplitScene, { ...scene.renderPrompt, originalPrompt: renderPrompt, adjustedPrompt: event.target.value, adjustedPromptStatus: event.target.value.trim() ? 'ready' : 'empty', adjustedPromptInputFingerprint: built.fingerprint })} rows={7} placeholder="AI 调整提示词（英文，可人工编辑）" /><Button size="sm" variant="outline" onClick={() => void adjustPrompt()} disabled={adjustingPrompt}>{adjustingPrompt ? '调整中...' : 'AI 调整为英文'}</Button></div>
      </details>

      <div className="grid gap-x-4 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2">
        <span>{scene.renderReferenceMode === 'continuity' ? `连续性：首帧${built.inputs.startFrame ? '已提供' : '缺失'} · 尾帧${built.inputs.endFrame ? '已提供' : '不使用'}` : `参考素材：${referenceMedia.length} 个`}</span><span>渲染时长：{scene.duration || 5} 秒</span>
      </div>
      <div className="text-xs text-muted-foreground">{inputSummary}</div>
      {backend === 'comfyui' && <div className="text-xs text-muted-foreground">当前 workflow：{effectiveTemplate?.name ?? effectiveWorkflowId ?? recommendation.workflowId ?? '未选择'}</div>}
      {providerIssue && <div className="text-xs text-destructive">{providerIssue}</div>}
      <Dialog open={Boolean(editingDescription)} onOpenChange={(open) => { if (!open) setEditingDescription(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>编辑参考说明</DialogTitle>
            <DialogDescription>说明会随本次参考素材提交给 H3，并用于生成对应的素材标签。</DialogDescription>
          </DialogHeader>
          <Textarea
            autoFocus
            value={descriptionDraft}
            onChange={(event) => setDescriptionDraft(event.target.value)}
            rows={6}
            placeholder="请输入这份参考素材的内容、主体、构图或需要保留的细节"
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditingDescription(null)}>取消</Button>
            <Button type="button" onClick={saveDescription}>保存说明</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function RenderCenter() {
  const project = useProjectStore((s) => s.activeProject);
  const director = useActiveDirectorProject();
  const updateSplitSceneField = useDirectorStore((state) => state.updateSplitSceneField);
  const templateMap = useWorkflowStore((s) => s.templates);
  const jobs = useRenderJobStore((s) => s.jobs);
  const confirmUnknownSucceeded = useRenderJobStore((s) => s.confirmUnknownSucceeded);
  const resolveUnknownFailed = useRenderJobStore((s) => s.resolveUnknownFailed);
  const resolveUnknownCancelled = useRenderJobStore((s) => s.resolveUnknownCancelled);
  const [instanceUrl, setInstanceUrl] = useState('http://127.0.0.1:8188');
  const [backend, setBackend] = useState<'provider_api' | 'comfyui'>('comfyui');
  const [health, setHealth] = useState<'unknown' | 'checking' | 'online' | 'offline'>('unknown');
  const [submitting, setSubmitting] = useState(false);
  const [batchAdjusting, setBatchAdjusting] = useState(false);
  const [batchProgress, setBatchProgress] = useState({ completed: 0, total: 0 });
  const [schedulerRunning, setSchedulerRunning] = useState(() => isRenderSchedulerRunning());
  const workstationInstances = useWorkstationStore((state) => state.instances);
  const templates = useMemo(() => Object.values(templateMap), [templateMap]);

  const projectJobs = useMemo(
    () => Object.values(jobs).filter((job) => job.projectId === project?.id).sort((a, b) => b.createdAt - a.createdAt),
    [jobs, project?.id],
  );
  const activeJobs = projectJobs.filter((job) => ['queued', 'uploading', 'submitted', 'running', 'downloading', 'importing'].includes(job.status));
  const queuedJobs = projectJobs.filter((job) => job.status === 'queued');
  const failedJobs = projectJobs.filter((job) => job.status === 'failed' || job.status === 'archive_failed' || job.status === 'unknown');
  const firstRenderableScene = director?.splitScenes.find((scene) => Boolean(scene.videoPrompt || scene.imagePrompt || scene.imagePromptZh || scene.imageDataUrl || scene.imageHttpUrl));
  const providerConfig = getVideoApiConfig();
  const effectiveInstanceUrl = instanceUrl.trim();
  const getSceneWorkflowId = (scene: NonNullable<typeof director>['splitScenes'][number]) =>
    scene.workflowSelection?.selectedWorkflowId;

  // Persist recommendations without overwriting an existing manual choice.
  useEffect(() => {
    if (backend !== 'comfyui' || !director || templates.length === 0) return;
    for (const scene of director.splitScenes) {
      const built = buildDirectorRenderInputs(scene, {
        instanceUrl: effectiveInstanceUrl,
        prompt: buildDirectorRenderPrompt(scene, 'zh'),
        aspectRatio: director.storyboardConfig?.aspectRatio,
        videoResolution: director.storyboardConfig?.videoResolution,
      });
      const recommendation = recommendDirectorWorkflow(templates, built.inputs);
      if (!recommendation.workflowId) continue;
      const current = scene.workflowSelection;
      const selectedTemplateExists = Boolean(current?.selectedWorkflowId && templates.some((template) => template.id === current.selectedWorkflowId));
      const selectedTemplate = current?.selectedWorkflowId ? templates.find((template) => template.id === current.selectedWorkflowId) : undefined;
      const selectedTemplateSupportsMode = selectedTemplate && (!selectedTemplate.capabilities.referenceMode || selectedTemplate.capabilities.referenceMode === built.inputs.mode);
      if (!current || !selectedTemplateExists || !selectedTemplateSupportsMode) {
        updateSplitSceneField(scene.id, 'workflowSelection', {
          recommendedWorkflowId: recommendation.workflowId,
          selectedWorkflowId: recommendation.workflowId,
          selectionReason: recommendation.reason,
          manuallyOverridden: false,
          status: 'ready',
        });
        continue;
      }
      if (current.recommendedWorkflowId !== recommendation.workflowId || current.selectionReason !== recommendation.reason || current.status !== 'ready') {
        updateSplitSceneField(scene.id, 'workflowSelection', {
          ...current,
          recommendedWorkflowId: recommendation.workflowId,
          selectionReason: recommendation.reason,
          status: 'ready',
        });
      }
    }
  }, [backend, director, effectiveInstanceUrl, templates, updateSplitSceneField]);

  const changeWorkflowSelection = (scene: NonNullable<typeof director>['splitScenes'][number], workflowId: string) => {
    if (!workflowId) {
      updateSplitSceneField(scene.id, 'workflowSelection', undefined);
      return;
    }
    const built = buildDirectorRenderInputs(scene, {
      workflowId,
      instanceUrl: effectiveInstanceUrl,
      prompt: buildDirectorRenderPrompt(scene, 'zh'),
      aspectRatio: director?.storyboardConfig?.aspectRatio,
      videoResolution: director?.storyboardConfig?.videoResolution,
    });
    const recommendation = recommendDirectorWorkflow(templates, built.inputs);
    updateSplitSceneField(scene.id, 'workflowSelection', {
      recommendedWorkflowId: recommendation.workflowId ?? workflowId,
      selectedWorkflowId: workflowId,
      selectionReason: workflowId === recommendation.workflowId ? recommendation.reason : '人工为本分镜指定 workflow',
      manuallyOverridden: workflowId !== recommendation.workflowId,
      status: 'ready',
    });
  };

  const checkHealth = async () => {
    if (!window.renderAPI) {
      setHealth('offline');
      toast.error('当前运行环境没有可用的渲染 IPC');
      return;
    }
    setHealth('checking');
    const result = await window.renderAPI.checkComfyHealth({ instanceUrl: effectiveInstanceUrl });
    setHealth(result.success && result.data?.ok ? 'online' : 'offline');
    if (result.success && result.data?.ok) toast.success('ComfyUI 连接正常');
    else toast.error(result.error?.message ?? 'ComfyUI 无法连接');
  };

  const toggleRenderScheduler = () => {
    if (schedulerRunning) {
      stopRenderScheduler();
      setSchedulerRunning(false);
      toast.info('渲染调度已暂停，已提交的远端任务会继续运行');
      return;
    }
    startRenderScheduler();
    setSchedulerRunning(true);
    toast.success(queuedJobs.length > 0 ? '渲染调度已启动，队列开始分配 GPU' : '渲染调度已启动，等待新的渲染任务');
  };

  const reconcileProjectJobs = async () => {
    if (!project?.id) return;
    try {
      const result = await reconcileJobs(project.id);
      toast.info(`已对账 ${result.checked} 个任务，更新 ${result.updated} 个，待人工确认 ${result.stillUnknown} 个`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '任务对账失败');
    }
  };

  const submitScene = async (scene: NonNullable<typeof director>['splitScenes'][number]) => {
    const workflowId = backend === 'comfyui' ? getSceneWorkflowId(scene) : undefined;
    if (!project?.id || (backend === 'comfyui' && !workflowId)) {
      toast.error(backend === 'comfyui' ? '请先准备项目、分镜和工作流模板' : '请先准备项目和分镜');
      return;
    }
    const built = buildDirectorRenderInputs(scene, {
      workflowId,
      instanceUrl: backend === 'comfyui' ? effectiveInstanceUrl : undefined,
      prompt: buildDirectorRenderPrompt(scene, 'zh'),
      aspectRatio: director?.storyboardConfig?.aspectRatio,
      videoResolution: director?.storyboardConfig?.videoResolution,
    });
    if (built.report.errors.length > 0) {
      toast.error(built.report.errors.join('；'));
      return;
    }
    const template = backend === 'comfyui' && workflowId ? useWorkflowStore.getState().getTemplate(workflowId) : undefined;
    if (backend === 'comfyui') {
      if (!template) {
        toast.error('工作流模板不存在');
        return;
      }
      // Inputs unsupported by the selected workflow are shown as warnings in the
      // card, but are intentionally ignored by the adapter during submission.
    } else if (!providerConfig) {
      toast.error('请先在设置中配置视频生成 API');
      return;
    }
    setSubmitting(true);
    updateSplitSceneField(scene.id, 'videoStatus', 'generating');
    updateSplitSceneField(scene.id, 'videoError', null);
    try {
      const pool = workstationInstances
        .filter((instance) => instance.webUrl && /running|ready|online|active|started/i.test(instance.status))
        .map((instance) => ({ id: instance.id, url: instance.webUrl!, name: instance.name }));
      // Only take over routing when the GPU manager has an actually usable
      // ComfyUI endpoint. Booting/stopped instances must not hide the manual
      // address fallback or leave the job silently queued forever.
      const useWorkstationPool = pool.length > 0;
      const jobId = backend === 'comfyui'
        ? await enqueueRenderJob({
          projectId: project.id,
          shotId: String(scene.id),
          type: 'video',
          backend,
          workflowId,
          inputAssetIds: [],
          prompt: built.inputs.originalPrompt ?? buildDirectorRenderPrompt(scene, 'zh'),
          parameters: {
            instanceUrl: useWorkstationPool ? undefined : effectiveInstanceUrl,
            instancePool: pool,
            useWorkstationPool,
            aspectRatio: director?.storyboardConfig?.aspectRatio ?? '16:9',
            videoResolution: director?.storyboardConfig?.videoResolution,
            referenceMedia: built.inputs.referenceMedia ?? [],
            mainImageUri: built.inputs.main?.uri,
            startFrameUri: built.inputs.startFrame?.uri,
            endFrameUri: built.inputs.endFrame?.uri,
            inputResolutionNotes: built.report.notes,
            renderInputFingerprint: built.fingerprint,
            directorImageInputsSnapshot: built.inputs,
            ignoredInputs: [],
            originalPrompt: built.inputs.originalPrompt ?? buildDirectorRenderPrompt(scene, 'zh'),
            finalPrompt: scene.renderPrompt?.adjustedPromptStatus === 'ready' && scene.renderPrompt.adjustedPromptInputFingerprint === built.fingerprint && scene.renderPrompt.adjustedPrompt?.trim() ? scene.renderPrompt.adjustedPrompt : built.inputs.originalPrompt ?? buildDirectorRenderPrompt(scene, 'zh'),
            finalPromptFormat: scene.renderPrompt?.adjustedPromptStatus === 'ready' && scene.renderPrompt.adjustedPromptInputFingerprint === built.fingerprint && scene.renderPrompt.adjustedPrompt?.trim() ? 'h3' : 'original',
            durationSeconds: Number(scene.duration) || 5,
          },
        })
        : await submitRenderJob({
        projectId: project.id,
        shotId: String(scene.id),
        type: 'video',
        backend,
        workflowId,
        providerId: backend === 'provider_api' ? providerConfig?.platform : undefined,
        modelId: backend === 'provider_api' ? providerConfig?.model : undefined,
        inputAssetIds: [],
        prompt: built.inputs.originalPrompt ?? buildDirectorRenderPrompt(scene, 'zh'),
        parameters: {
          instanceUrl: undefined,
          aspectRatio: director?.storyboardConfig?.aspectRatio ?? '16:9',
          videoResolution: director?.storyboardConfig?.videoResolution,
          referenceMedia: built.inputs.referenceMedia ?? [],
          mainImageUri: built.inputs.main?.uri,
          startFrameUri: built.inputs.startFrame?.uri,
          endFrameUri: built.inputs.endFrame?.uri,
          inputResolutionNotes: built.report.notes,
          renderInputFingerprint: built.fingerprint,
          directorImageInputsSnapshot: built.inputs,
          ignoredInputs: [],
          originalPrompt: built.inputs.originalPrompt ?? buildDirectorRenderPrompt(scene, 'zh'),
          finalPrompt: scene.renderPrompt?.adjustedPromptStatus === 'ready' && scene.renderPrompt.adjustedPromptInputFingerprint === built.fingerprint && scene.renderPrompt.adjustedPrompt?.trim() ? scene.renderPrompt.adjustedPrompt : built.inputs.originalPrompt ?? buildDirectorRenderPrompt(scene, 'zh'),
          finalPromptFormat: scene.renderPrompt?.adjustedPromptStatus === 'ready' && scene.renderPrompt.adjustedPromptInputFingerprint === built.fingerprint && scene.renderPrompt.adjustedPrompt?.trim() ? 'h3' : 'original',
          durationSeconds: Number(scene.duration) || 5,
        },
      });
      updateSplitSceneField(scene.id, 'renderInputFingerprint', built.fingerprint);
      updateSplitSceneField(scene.id, 'activeRenderJobId', jobId);
      toast.success(`分镜 ${scene.id + 1} 已提交渲染`);
      if (backend === 'comfyui' && !schedulerRunning) {
        toast.info('任务已进入队列，请点击“启动渲染调度”后才会发送到 ComfyUI');
      }
      void pollJobUntilDone(jobId)
        .then(async (job) => {
          if (job.status === 'succeeded') {
            await archiveDirectorRenderJob(job.id);
            return;
          }
          const current = useDirectorStore.getState().getProjectData(project.id)?.splitScenes.find((item) => item.id === scene.id);
          if (current?.activeRenderJobId !== job.id) return;
          if (job.status === 'unknown') {
            updateSplitSceneField(scene.id, 'videoError', job.errorMessage ?? '任务结果未知，请在任务中心对账');
            return;
          }
          updateSplitSceneField(scene.id, 'activeRenderJobId', undefined);
          updateSplitSceneField(scene.id, 'videoStatus', 'failed');
          updateSplitSceneField(scene.id, 'videoError', job.errorMessage ?? '渲染失败');
        })
        .catch((error) => {
          const message = error instanceof Error ? error.message : '渲染或归档失败';
          const failedJob = useRenderJobStore.getState().getJob(jobId);
          if (failedJob?.status !== 'archive_failed' && isCurrentDirectorRenderJob(scene.id, jobId, project.id)) {
            updateSplitSceneField(scene.id, 'videoStatus', 'failed');
            updateSplitSceneField(scene.id, 'videoError', message);
          }
          console.warn('[RenderCenter] render/archive failed', error);
        });
    } catch (error) {
      updateSplitSceneField(scene.id, 'videoStatus', 'failed');
      updateSplitSceneField(scene.id, 'videoError', error instanceof Error ? error.message : '提交渲染失败');
      toast.error(error instanceof Error ? error.message : '提交渲染失败');
    } finally {
      setSubmitting(false);
    }
  };

  const submitFirstShot = async () => {
    if (!firstRenderableScene) {
      toast.error('请先准备项目、分镜和工作流模板');
      return;
    }
    await submitScene(firstRenderableScene);
  };

  const adjustAllPrompts = async () => {
    if (!director?.splitScenes.length || batchAdjusting) return;
    const scenes = director.splitScenes.filter((scene) => Boolean(buildDirectorRenderPrompt(scene, 'zh').trim()));
    if (!scenes.length) {
      toast.info('当前没有可调整的分镜提示词');
      return;
    }
    setBatchAdjusting(true);
    setBatchProgress({ completed: 0, total: scenes.length });
    let failed = 0;
    for (const scene of scenes) {
      const chinesePrompt = buildDirectorRenderPrompt(scene, 'zh');
      const built = buildDirectorRenderInputs(scene, {
        workflowId: scene.workflowSelection?.selectedWorkflowId,
        instanceUrl: effectiveInstanceUrl,
        prompt: chinesePrompt,
        aspectRatio: director.storyboardConfig?.aspectRatio,
        videoResolution: director.storyboardConfig?.videoResolution,
      });
      try {
        const adjustedPrompt = await requestEnglishH3Prompt(scene, chinesePrompt);
        updateSplitSceneField(scene.id, 'renderPrompt' as keyof SplitScene, {
          ...scene.renderPrompt,
          originalPrompt: chinesePrompt,
          adjustedPrompt,
          adjustedPromptStatus: 'ready',
          adjustedPromptGeneratedAt: Date.now(),
          adjustedPromptInputFingerprint: built.fingerprint,
        });
      } catch (error) {
        failed += 1;
        updateSplitSceneField(scene.id, 'renderPrompt' as keyof SplitScene, {
          ...scene.renderPrompt,
          originalPrompt: chinesePrompt,
          adjustedPromptStatus: 'error',
        });
        console.warn(`[RenderCenter] batch prompt adjustment failed for scene ${scene.id}`, error);
      } finally {
        setBatchProgress((current) => ({ ...current, completed: current.completed + 1 }));
      }
    }
    setBatchAdjusting(false);
    toast[failed ? 'warning' : 'success'](failed ? `已完成 ${scenes.length - failed}/${scenes.length} 个分镜提示词调整` : `已完成全部 ${scenes.length} 个分镜提示词调整`);
  };

  const retryJob = async (jobId: string) => {
    try {
      const retryId = await retryRenderJob(jobId);
      const retriedJob = useRenderJobStore.getState().getJob(retryId);
      if (retriedJob?.shotId) {
        updateSplitSceneField(Number(retriedJob.shotId), 'activeRenderJobId', retryId);
        updateSplitSceneField(Number(retriedJob.shotId), 'videoStatus', 'generating');
        updateSplitSceneField(Number(retriedJob.shotId), 'videoError', null);
      }
      void pollJobUntilDone(retryId)
        .then((job) => handleRetryCompletion(retryId, job))
        .catch((error) => {
          const current = useRenderJobStore.getState().getJob(retryId);
          if (current?.status !== 'archive_failed' && current?.shotId && isCurrentDirectorRenderJob(Number(current.shotId), retryId, current.projectId)) {
            updateSplitSceneField(Number(current.shotId), 'activeRenderJobId', undefined);
            updateSplitSceneField(Number(current.shotId), 'videoStatus', 'failed');
            updateSplitSceneField(Number(current.shotId), 'videoError', error instanceof Error ? error.message : '重试失败');
          }
          console.warn('[RenderCenter] retry render/archive failed', error);
        });
      toast.info(`任务已重新提交: ${retryId.slice(0, 8)}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '任务重试失败');
    }
  };

  const retryArchive = async (jobId: string) => {
    try {
      await archiveDirectorRenderJob(jobId);
      toast.success('素材归档重试成功');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '素材归档重试失败');
    }
  };

  const resolveUnknown = async (jobId: string, action: 'succeeded' | 'failed' | 'cancelled') => {
    try {
      if (action === 'succeeded') {
        confirmUnknownSucceeded(jobId);
        await archiveDirectorRenderJob(jobId);
        toast.success('已确认远端成功并归档');
      } else if (action === 'failed') {
        resolveUnknownFailed(jobId);
        toast.info('已确认远端失败，可重新提交');
      } else {
        resolveUnknownCancelled(jobId);
        toast.info('未知任务已结束');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '处理未知任务失败');
    }
  };

  const handleRetryCompletion = async (jobId: string, job: GenerationJob) => {
    if (job.status === 'succeeded') {
      await archiveDirectorRenderJob(jobId);
      return;
    }
    const sceneId = job.shotId ? Number(job.shotId) : undefined;
    if (sceneId === undefined || !isCurrentDirectorRenderJob(sceneId, jobId, job.projectId)) return;
    if (job.status === 'unknown') {
      updateSplitSceneField(sceneId, 'videoError', job.errorMessage ?? '任务结果未知，请人工对账');
      return;
    }
    updateSplitSceneField(sceneId, 'activeRenderJobId', undefined);
    updateSplitSceneField(sceneId, 'videoStatus', 'failed');
    updateSplitSceneField(sceneId, 'videoError', job.errorMessage ?? '渲染失败');
  };

  return (
    <div className="h-full overflow-auto bg-background">
      <div className="mx-auto max-w-6xl space-y-6 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs uppercase tracking-widest text-muted-foreground">AniFlow capability</p>
            <h1 className="mt-1 text-2xl font-semibold">渲染中心</h1>
            <p className="mt-2 text-sm text-muted-foreground">统一管理 ComfyUI 工作流、远程任务和失败重试。</p>
          </div>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Server className="h-4 w-4" />
            {project?.name ?? '未选择项目'}
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <div className="border bg-card p-4"><div className="text-sm text-muted-foreground">活动任务</div><div className="mt-2 text-2xl font-semibold">{activeJobs.length}</div></div>
          <div className="border bg-card p-4"><div className="text-sm text-muted-foreground">已归档</div><div className="mt-2 text-2xl font-semibold">{projectJobs.filter((j) => j.status === 'imported').length}</div></div>
          <div className="border bg-card p-4"><div className="text-sm text-muted-foreground">失败 / 待处理</div><div className="mt-2 text-2xl font-semibold">{failedJobs.length}</div></div>
        </div>

        <section className="border bg-card p-5">
          <div className="flex items-center justify-between gap-3"><div className="flex items-center gap-2"><Settings2 className="h-4 w-4" /><h2 className="font-medium">视频渲染配置</h2></div><Button size="sm" variant="outline" onClick={() => void reconcileProjectJobs()}><RefreshCw className="mr-2 h-4 w-4" />重新对账</Button></div>
          <div className="mt-4 grid gap-4 lg:grid-cols-[180px_1fr_1fr_auto] lg:items-end">
            <div className="space-y-2"><Label htmlFor="render-backend">视频后端</Label><select id="render-backend" value={backend} onChange={(event) => setBackend(event.target.value as 'provider_api' | 'comfyui')} className="flex h-10 w-full rounded-md border border-input bg-accent/50 px-3 py-2 text-sm"><option value="comfyui">ComfyUI / AniFlow</option><option value="provider_api">云端视频 API</option></select></div>
          {backend === 'comfyui' ? <><div className="space-y-2"><div className="flex items-center gap-2"><Label htmlFor="comfy-url">手动实例地址</Label><span className="text-xs font-normal text-muted-foreground">{workstationInstances.length > 0 ? 'GPU 工作站实例池已启用，此地址仅用于手动检查' : '未关联 GPU 工作站实例时使用'}</span></div><Input id="comfy-url" value={instanceUrl} onChange={(event) => setInstanceUrl(event.target.value)} placeholder="http://127.0.0.1:8188" /></div><div className="flex h-10 items-center border px-3 text-sm text-muted-foreground">工作流按分镜独立配置</div><Button variant="outline" onClick={checkHealth} disabled={health === 'checking' || !effectiveInstanceUrl}>{health === 'checking' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}检查手动地址</Button></> : <div className="lg:col-span-3 flex h-10 items-center border px-3 text-sm text-muted-foreground">{providerConfig ? `已配置：${providerConfig.platform} / ${providerConfig.model}` : '未配置云端视频 API，请前往设置'}</div>}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">{backend === 'comfyui' && <><span className="flex items-center gap-1.5">{health === 'online' ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : <CircleAlert className="h-4 w-4 text-muted-foreground" />} {health === 'online' ? '在线' : health === 'offline' ? '离线' : '未检查'}</span><span className="text-muted-foreground">{templates.length} 个模板已加载</span><Button size="sm" variant={schedulerRunning ? 'outline' : 'default'} onClick={toggleRenderScheduler}>{schedulerRunning ? <PauseCircle className="mr-2 h-4 w-4" /> : <PlayCircle className="mr-2 h-4 w-4" />}{schedulerRunning ? '暂停渲染调度' : '启动渲染调度'}</Button></>}<Button size="sm" onClick={submitFirstShot} disabled={submitting || !firstRenderableScene || (backend === 'comfyui' && !firstRenderableScene.workflowSelection?.selectedWorkflowId) || (backend === 'provider_api' && !providerConfig)}>{submitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <PlayCircle className="mr-2 h-4 w-4" />}提交首个可渲染分镜</Button></div>
          {backend === 'comfyui' && queuedJobs.length > 0 && <div className="mt-3 border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-amber-700">{!schedulerRunning ? '有任务正在等待：请点击“启动渲染调度”。' : workstationInstances.length > 0 && workstationInstances.every((instance) => !instance.webUrl || !/running|ready|online|active|started/i.test(instance.status)) ? '调度已启动，但 GPU 管理中暂无运行中且带 ComfyUI 地址的实例；任务会继续等待。' : '调度已启动，任务将在空闲 GPU 上上传图片并提交到 ComfyUI。'}</div>}
        </section>

        <section className="border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-medium">分镜渲染入口</h2><p className="mt-1 text-sm text-muted-foreground">每个分镜可独立提交，已提交或已完成的任务会在队列中去重。</p></div><div className="flex items-center gap-2"><Button size="sm" variant="outline" onClick={() => void adjustAllPrompts()} disabled={batchAdjusting || !director?.splitScenes.length}><WandSparkles className="mr-2 h-4 w-4" />{batchAdjusting ? `AI 调整中 ${batchProgress.completed}/${batchProgress.total}` : '一键 AI 调整全部提示词'}</Button><Video className="h-5 w-5 text-muted-foreground" /></div></div>
          <Separator className="my-4" />
          {!director?.splitScenes.length ? <p className="py-6 text-sm text-muted-foreground">当前项目还没有导演分镜。</p> : <div className="space-y-2">{director.splitScenes.map((scene) => {
            const effectiveWorkflowId = backend === 'comfyui' ? getSceneWorkflowId(scene) : undefined;
            const renderPrompt = buildDirectorRenderPrompt(scene, 'zh');
            const built = buildDirectorRenderInputs(scene, { workflowId: effectiveWorkflowId, instanceUrl: backend === 'comfyui' ? instanceUrl.trim() : undefined, prompt: renderPrompt, aspectRatio: director.storyboardConfig?.aspectRatio, videoResolution: director.storyboardConfig?.videoResolution });
            const recommendation = recommendDirectorWorkflow(templates, built.inputs);
            const effectiveTemplate = templates.find((template) => template.id === effectiveWorkflowId);
            const inputSummary = [
              `参考素材 ${built.inputs.referenceMedia?.length ?? 0} 个`,
              `提示词 ${built.inputs.originalPrompt ? '已提供' : '缺失'}`,
              `时长 ${scene.duration || 5} 秒`,
            ].join(' · ');
            return <RenderSceneCard key={scene.id} scene={scene} renderPrompt={renderPrompt} built={built} inputSummary={inputSummary} recommendation={recommendation} effectiveWorkflowId={effectiveWorkflowId} effectiveTemplate={effectiveTemplate} providerIssue={null} backend={backend} submitting={submitting} templates={templates} onUpdateField={updateSplitSceneField} onWorkflowChange={changeWorkflowSelection} onSubmit={submitScene} />;
          })}</div>}
        </section>

        <section className="border bg-card p-5">
          <div className="flex items-center justify-between gap-3"><div><h2 className="font-medium">任务队列</h2><p className="mt-1 text-sm text-muted-foreground">任务会持久化到当前项目，可在应用重启后继续对账。</p></div><Video className="h-5 w-5 text-muted-foreground" /></div>
          <Separator className="my-4" />
          {projectJobs.length === 0 ? <div className="py-10 text-center text-sm text-muted-foreground">暂无渲染任务。选择工作流后提交一个分镜即可开始。</div> : <div className="space-y-3">{projectJobs.map((job) => <div key={job.id} className="border p-3"><div className="flex flex-wrap items-center justify-between gap-2"><div className="flex items-center gap-2"><span className="font-mono text-xs">{job.id.slice(0, 8)}</span><Badge variant={statusVariant(job.status)}>{statusLabels[job.status] ?? job.status}</Badge>{job.unknownOutcome && <Badge variant="destructive">需要对账</Badge>}</div><div className="flex flex-wrap items-center gap-2">{job.status === 'unknown' && <><Button size="sm" variant="outline" onClick={() => void resolveUnknown(job.id, 'succeeded')} disabled={!job.remoteOutputs?.length}><CheckCircle2 className="mr-1 h-3.5 w-3.5" />确认成功</Button><Button size="sm" variant="outline" onClick={() => void resolveUnknown(job.id, 'failed')}>确认失败</Button><Button size="sm" variant="ghost" onClick={() => void resolveUnknown(job.id, 'cancelled')}><PauseCircle className="mr-1 h-3.5 w-3.5" />结束</Button></>}{job.status === 'archive_failed' && <Button size="sm" variant="outline" onClick={() => void retryArchive(job.id)}><RefreshCw className="mr-1 h-4 w-4" />重试归档</Button>}{job.status === 'failed' && <Button size="sm" variant="outline" onClick={() => void retryJob(job.id)}><RefreshCw className="mr-1 h-4 w-4" />重试</Button>}{['submitted', 'running', 'queued'].includes(job.status) && <Button size="sm" variant="ghost" onClick={() => void cancelRenderJob(job.id).catch((error) => toast.error(error instanceof Error ? error.message : '取消任务失败'))}><PauseCircle className="mr-1 h-3.5 w-3.5" />取消</Button>}</div></div><div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground"><span>类型: {job.type}</span><span>工作流: {job.workflowId ?? '-'}</span><span>镜头: {job.shotId ?? '-'}</span><span>GPU: {job.instanceId ? String(job.parameters.assignedInstanceName ?? job.instanceId) : job.status === 'queued' ? '等待空闲实例' : '-'}</span></div>{['submitted', 'running'].includes(job.status) && <Progress value={job.progress} className="mt-3" />}{job.errorMessage && <p className="mt-2 text-sm text-destructive">{job.errorMessage}</p>}</div>)}</div>}
        </section>
      </div>
    </div>
  );
}
