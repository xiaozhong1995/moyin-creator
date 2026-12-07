// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
"use client";

/**
 * H3 工作台 — 镜头编辑抽屉
 * 直接更新 store（即改即存）。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { ImagePlus, Images, Music, Trash2, X, Loader2, ChevronDown, ChevronUp, Sparkles, Link2, Film, Boxes } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  useH3Store,
  useH3Shots,
  getModeAdjustedFields,
  getPreviousShot,
  H3_OMNI_RESOLUTIONS,
  H3_FRAMES_RESOLUTIONS,
  H3_LIMITS,
  type H3Mode,
  type H3RefAsset,
  type H3Shot,
} from "@/stores/h3-store";
import { useH3Generation } from "./use-h3-generation";
import { H3LibraryPicker, type H3PickerContext, type PickedLibraryImage } from "./library-picker";
import { PrevisStudioModal } from "./previs-studio-modal";
import { useActiveDirectorProject, useDirectorStore } from "@/stores/director-store";
import { useCharacterLibraryStore } from "@/stores/character-library-store";
import { useSceneStore } from "@/stores/scene-store";
import { usePropsLibraryStore } from "@/stores/props-library-store";
import { useAppSettingsStore } from "@/stores/app-settings-store";
import { useProjectStore } from "@/stores/project-store";
import { buildAutoRefCandidates } from "@/lib/h3/ref-asset-candidates";
import { H3_FEEDBACK_ISSUES } from "@/lib/h3/prompt-rewriter";
import { extractVideoLastFrame, isStalePrevFrame, resolvePrevTailFrame } from "@/lib/h3/video-frame-extract";
import { buildH3CharacterContexts, buildH3KeyframePrompt } from "@/lib/h3/frame-generation";
import { getStylePrompt } from "@/lib/constants/visual-styles";

const MAX_AV_FILE_SIZE = 25 * 1024 * 1024; // 音频/视频单文件上限 25MB

/** 氛围预设：一键填入导演意图（改写时落实为环境杂乱、平行活动、光线质感与声音层次） */
const ATMOSPHERE_PRESETS: Array<{ label: string; value: string }> = [
  { label: '繁忙杂乱', value: 'busy and cluttered: dense props and debris, dust in the light, answering work chants, bustling slow-moving background figures' },
  { label: '宁静悠远', value: 'quiet and serene: soft diffused light, gentle water sounds, distant birds, unhurried movement' },
  { label: '紧张压迫', value: 'tense and oppressive: urgent rhythm, low angles, heavy shadows, muffled and sharp sounds' },
  { label: '温馨日常', value: 'warm and domestic: cozy warm light, everyday household sounds, relaxed body language' },
  { label: '阴郁沉重', value: 'somber and heavy: grey desaturated tones, still air, low overcast light, muted sounds' },
];

/** 视觉重音预设：关键一击的短促画面变化（改写时绑定接触事件、限定约 0.1 秒并立即恢复） */
const VISUAL_ACCENT_PRESETS: Array<{ label: string; value: string }> = [
  { label: '黑白冲击帧', value: 'at the instant of contact, a brief black-and-white comic silhouette for about 0.1 seconds with the striking limb and contact point readable and a few radial speed lines from the contact point, then instantly back to the original colors and exposure' },
  { label: '闪白', value: 'at the instant of contact, a short brightness flash for about 0.1 seconds that keeps the outlines and contact point readable, then instantly back to the original exposure and colors' },
  { label: '反相', value: 'at the instant of contact, a brief inversion (negative look) of light and dark for about 0.1 seconds, keeping the figures and contact point readable, then instantly back to the original colors' },
  { label: '闪黑', value: 'first show the contact clearly, then a very short black frame, then resume with the hit reaction and rebalanced footing' },
];

type PickerTarget = 'first' | 'last' | 'refImages' | 'keyframeRefs';

function makeRefId(): string {
  return `ref_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function makeRefAsset(file: File, kind: 'image' | 'audio' | 'video', dataUrl: string): H3RefAsset {
  return {
    id: makeRefId(),
    kind,
    dataUrl,
    httpUrl: null,
    fileName: file.name,
    mimeType: file.type,
  };
}

export function ShotEditDrawer() {
  const shots = useH3Shots();
  const editingShotId = useH3Store((s) => s.editingShotId);
  const setEditingShotId = useH3Store((s) => s.setEditingShotId);
  const updateShot = useH3Store((s) => s.updateShot);
  const { rewriteShotPrompt, generateFrame } = useH3Generation();
  const directorProject = useActiveDirectorProject();
  const activeDirectorProjectId = useDirectorStore((s) => s.activeProjectId);
  const storedDirectorProject = useDirectorStore((s) => activeDirectorProjectId ? s.projects[activeDirectorProjectId] : undefined);

  const shot = useMemo(() => shots.find((s) => s.id === editingShotId) || null, [shots, editingShotId]);
  const open = !!shot;

  /** 上一镜（按叙事顺序）：用于尾帧承接锚 / 一键"用上一镜尾帧作首帧" / 连续性提示 */
  const prevShot = useMemo(() => (shot ? getPreviousShot(shots, shot.id) : null), [shots, shot]);

  /** 当前项目 H3 配置（连续性开关） */
  const config = useH3Store((s) => {
    const pid = s.activeProjectId;
    return pid ? s.projects[pid]?.config : undefined;
  });

  // 镜头来自导演台分镜时，读取该分镜的场景/角色关联，供素材库选择器置顶展示
  const pickerContext = useMemo<H3PickerContext | undefined>(() => {
    if (!shot || shot.source !== 'director' || shot.sourceSceneId == null) return undefined;
    const source = directorProject?.splitScenes.find((s) => s.id === shot.sourceSceneId);
    if (!source) return undefined;
    const sceneIds = [
      source.sceneLibraryId,
      source.viewpointId,
      source.subViewId,
      source.endFrameSceneLibraryId,
      source.endFrameViewpointId,
      source.endFrameSubViewId,
    ].filter((x): x is string => !!x);
    return {
      sceneIds,
      characterIds: source.characterIds || [],
      variationMap: source.characterVariationMap,
    };
  }, [shot, directorProject?.splitScenes]);

  const { characters } = useCharacterLibraryStore();
  const { scenes } = useSceneStore();
  const { items: props } = usePropsLibraryStore();
  const { resourceSharing } = useAppSettingsStore();
  const { activeProjectId } = useProjectStore();

  /** 项目内角色/场景（跟随资源分享设置），供关联选择、自动补齐与首尾帧生成共用 */
  const projectCharacters = useMemo(
    () => (resourceSharing.shareCharacters ? characters : characters.filter((c) => c.projectId === activeProjectId)),
    [characters, resourceSharing, activeProjectId]
  );
  const projectScenes = useMemo(
    () => (resourceSharing.shareScenes ? scenes : scenes.filter((s) => s.projectId === activeProjectId)),
    [scenes, resourceSharing, activeProjectId]
  );
  const baseScenes = useMemo(() => projectScenes.filter((s) => !s.parentSceneId), [projectScenes]);
  const viewpointOptions = useMemo(
    () => projectScenes.filter((s) => s.parentSceneId === shot?.sceneLibraryId && s.viewpointId),
    [projectScenes, shot?.sceneLibraryId]
  );

  const [showAssoc, setShowAssoc] = useState(false);
  const [showFramePrompt, setShowFramePrompt] = useState(false);
  /** 出片问题反馈勾选（本次打开抽屉期间有效；切镜头自动清空） */
  const [feedback, setFeedback] = useState<string[]>([]);
  /** 白模预演模态框开关 */
  const [previsOpen, setPrevisOpen] = useState(false);
  useEffect(() => {
    setFeedback([]);
    setPrevisOpen(false);
  }, [editingShotId]);

  /**
   * AI 生成首尾帧实际会用到的提示词（与 generateFrame 同一份纯函数构建，实时预览）。
   * 首帧 = 首帧画面描述/原始提示词 + 风格锚 + 角色身份锁；尾帧额外体现"接续首帧"。
   */
  const framePromptPreview = useMemo<{ first: string | null; last: string | null }>(() => {
    if (!shot || shot.mode !== 'frames') return { first: null, last: null };
    const storyboardConfig = directorProject?.storyboardConfig || storedDirectorProject?.storyboardConfig;
    const stylePrompt = shot.stylePrompt || (storyboardConfig?.visualStyleId ? getStylePrompt(storyboardConfig.visualStyleId) : storyboardConfig?.styleTokens?.join(', '));
    const characterContexts = buildH3CharacterContexts(
      projectCharacters,
      shot.characterIds,
      shot.characterVariationMap,
    );
    const propContexts = props.filter((prop) => shot.propIds?.includes(prop.id)).map(({ name, prompt }) => ({ name, prompt }));
    const manualRefContexts = (shot.keyframeReferenceImages || []).map((ref) => ({ name: ref.fileName || '参考图片', prompt: ref.description }));
    const build = (target: 'first' | 'last'): string | null => {
      try {
        return buildH3KeyframePrompt({
          target,
          sourcePrompt: shot.sourcePrompt || undefined,
          firstFrameDescription: shot.firstFrameDescription,
          lastFrameDescription: shot.lastFrameDescription,
          stylePrompt,
          characterContexts,
          propContexts: [...propContexts, ...manualRefContexts],
        });
      } catch {
        return null;
      }
    };
    return { first: build('first'), last: build('last') };
  }, [shot, projectCharacters, props, directorProject?.storyboardConfig, storedDirectorProject?.storyboardConfig]);

  // ========== 角色/场景关联操作（写回镜头，供首尾帧生成与参考图补齐） ==========
  const toggleCharacter = (characterId: string) => {
    if (!shot) return;
    const current = shot.characterIds || [];
    const next = current.includes(characterId)
      ? current.filter((id) => id !== characterId)
      : [...current, characterId];
    const variationMap = { ...(shot.characterVariationMap || {}) };
    if (!next.includes(characterId)) delete variationMap[characterId];
    patch({ characterIds: next, characterVariationMap: next.length > 0 ? variationMap : undefined });
  };

  const setCharacterVariation = (characterId: string, variationId: string) => {
    if (!shot) return;
    const variationMap = { ...(shot.characterVariationMap || {}) };
    if (!variationId || variationId === 'base') delete variationMap[characterId];
    else variationMap[characterId] = variationId;
    patch({ characterVariationMap: variationMap });
  };

  const setScene = (sceneId: string) => {
    if (!sceneId || sceneId === 'none') {
      patch({ sceneLibraryId: undefined, viewpointId: undefined, subViewId: undefined });
    } else {
      patch({ sceneLibraryId: sceneId, viewpointId: undefined, subViewId: undefined });
    }
  };

  const setViewpoint = (viewpointId: string) => {
    patch({ viewpointId: !viewpointId || viewpointId === 'none' ? undefined : viewpointId });
  };

  /**
   * 全能参考素材一键补齐：按分镜已有的关联（角色库 id + 服装变体、场景库视角、
   * 首尾帧）自动组出参考图，省掉"逐张去素材库手挑"。已存在的同一张图不会重复加入。
   * 导演台镜头按角色/场景/首尾帧关联补齐；手动镜头按自身首尾帧补齐；
   * 两者都会按叙事顺序带上前一镜尾帧作为承接锚点（prev-frame，配置可关）。
   */
  const handleAutoFillRefImages = async () => {
    if (!shot) return;
    const remaining = H3_LIMITS.maxRefImages - shot.refImages.length;
    if (remaining <= 0) {
      toast.error(`参考图已达上限（${H3_LIMITS.maxRefImages} 张）`);
      return;
    }

    // 优先使用镜头自身关联（导入/编辑抽屉已写入）；导演台分镜缺关联时按字段回退到分镜来源
    let characterIds: string[] = shot.characterIds || [];
    let variationMap: Record<string, string> | undefined = shot.characterVariationMap;
    let sceneIds: string[] = [shot.sceneLibraryId, shot.viewpointId, shot.subViewId]
      .filter((id): id is string => Boolean(id));
    let firstFrame: { dataUrl?: string | null; httpUrl?: string | null } | null = shot.firstFrameUrl
      ? { dataUrl: shot.firstFrameUrl, httpUrl: shot.firstFrameHttpUrl }
      : null;
    let firstFrameDescription: string | null = shot.firstFrameDescription || null;
    let lastFrame: { dataUrl?: string | null; httpUrl?: string | null } | null = shot.lastFrameUrl
      ? { dataUrl: shot.lastFrameUrl, httpUrl: shot.lastFrameHttpUrl }
      : null;
    let lastFrameDescription: string | null = shot.lastFrameDescription || null;

    if (shot.source === 'director' && shot.sourceSceneId != null) {
      const source = directorProject?.splitScenes.find((s) => s.id === shot.sourceSceneId);
      if (source) {
        if (characterIds.length === 0) {
          characterIds = source.characterIds || [];
          variationMap = source.characterVariationMap;
        }
        if (sceneIds.length === 0) {
          sceneIds = [source.sceneLibraryId, source.viewpointId, source.subViewId]
            .filter((id): id is string => Boolean(id));
        }
        if (!firstFrame) {
          firstFrame = { dataUrl: source.imageDataUrl, httpUrl: source.imageHttpUrl };
          firstFrameDescription = source.imagePromptZh || source.imagePrompt;
        }
        if (!lastFrame) {
          lastFrame = { dataUrl: source.endFrameImageUrl, httpUrl: source.endFrameHttpUrl };
          lastFrameDescription = source.endFramePromptZh || source.endFramePrompt;
        }
      }
    }

    const includePrevFrame = config?.continuity?.includePrevFrame !== false;
    // 承接锚优先级：① 上一镜有生成视频 → 提取【实际最后一帧】（真实结尾状态）；
    // ② 无视频 → 回退导演台"计划尾帧"字段；③ 回退时尾帧与首帧同图（级联占位/未真生成）→ 跳过并提示
    let prevFrame: { dataUrl?: string | null; httpUrl?: string | null } | null = null;
    if (includePrevFrame && prevShot) {
      if (prevShot.videoUrl?.trim()) {
        const extracted = await extractVideoLastFrame(prevShot.videoUrl);
        if (extracted) {
          prevFrame = { dataUrl: extracted, httpUrl: null };
        } else {
          console.warn(`[H3] 上一镜「${prevShot.name}」视频尾帧提取失败，回退计划尾帧字段`);
        }
      }
      if (!prevFrame) {
        const tailUrl = prevShot.lastFrameUrl || prevShot.lastFrameHttpUrl || '';
        if (tailUrl.trim()) {
          const firstUrl = (prevShot.firstFrameUrl || prevShot.firstFrameHttpUrl || '').trim();
          if (firstUrl && isStalePrevFrame(prevShot.lastFrameUrl, prevShot.lastFrameHttpUrl, firstUrl)) {
            toast.warning(`「${shot.name}」上一镜「${prevShot.name}」的尾帧与首帧是同一张图（级联占位或未真正生成尾帧），已跳过该承接锚`);
          } else {
            prevFrame = { dataUrl: prevShot.lastFrameUrl || undefined, httpUrl: prevShot.lastFrameHttpUrl || null };
          }
        }
      }
    }

    const { candidates, skipped } = buildAutoRefCandidates({
      characterIds,
      variationMap,
      characters: projectCharacters,
      sceneIds,
      scenes: projectScenes,
      firstFrame,
      firstFrameDescription,
      lastFrame,
      lastFrameDescription,
      prevShotLastFrame: prevFrame,
      prevShotLastFrameDescription: prevShot?.lastFrameDescription || null,
      prevShotName: prevShot?.name || null,
      maxImages: remaining,
    });

    const existing = new Set(shot.refImages.map((asset) => asset.dataUrl.trim()));
    const added: H3RefAsset[] = candidates
      .filter((candidate) => !existing.has(candidate.dataUrl.trim()))
      .map((candidate) => ({
        id: makeRefId(),
        kind: 'image' as const,
        dataUrl: candidate.dataUrl,
        httpUrl: candidate.httpUrl,
        fileName: candidate.fileName,
        description: candidate.description,
        role: candidate.role,
      }));

    if (added.length === 0) {
      toast.info(
        candidates.length > 0
          ? '这些参考图已经在列表里了'
          : '没有可自动关联的素材（角色/场景/首尾帧/上一镜尾帧都缺图片），请先补素材库或手动上传',
      );
      return;
    }
    patch({ refImages: [...shot.refImages, ...added] });
    const bySource = (kind: H3RefAsset['role']) => added.filter((asset) => asset.role === kind).length;
    const detailParts: string[] = [];
    if (bySource('character')) detailParts.push(`角色 ${bySource('character')}`);
    if (bySource('scene')) detailParts.push(`场景 ${bySource('scene')}`);
    if (bySource('prev-frame')) detailParts.push(`上一镜尾帧 ${bySource('prev-frame')}`);
    if (bySource('frame')) detailParts.push(`帧 ${bySource('frame')}`);
    const detail = detailParts.length > 0 ? detailParts.join(' / ') : '无';
    toast.success(
      skipped > 0
        ? `已补齐 ${added.length} 张参考图（${detail}），另有 ${skipped} 张超出 ${H3_LIMITS.maxRefImages} 张上限被跳过`
        : `已补齐 ${added.length} 张参考图（${detail}）`,
    );
  };

  const firstFrameInputRef = useRef<HTMLInputElement>(null);
  const lastFrameInputRef = useRef<HTMLInputElement>(null);
  const refImagesInputRef = useRef<HTMLInputElement>(null);
  const refAudiosInputRef = useRef<HTMLInputElement>(null);
  const [showContext, setShowContext] = useState(false);
  const [pickerTarget, setPickerTarget] = useState<PickerTarget | null>(null);

  const resolutions = shot?.mode === 'frames' ? H3_FRAMES_RESOLUTIONS : H3_OMNI_RESOLUTIONS;
  const durationRange = shot?.mode === 'frames' ? H3_LIMITS.framesDuration : H3_LIMITS.omniDuration;
  /** 全能参考 11-15s 走 _15s 工作流（提示用） */
  const omni15Used = shot?.mode === 'omni' && (shot.duration ?? 5) > 10;

  if (!shot) return null;

  /** 任一帧正在生成时禁用另一帧的生成按钮（避免并发冲突） */
  const frameGenBusy = shot.firstFrameGenStatus === 'generating' || shot.lastFrameGenStatus === 'generating';

  const patch = (updates: Partial<H3Shot>) => updateShot(shot.id, updates);

  const handleModeChange = (mode: H3Mode) => {
    patch(getModeAdjustedFields(shot, mode));
  };

  const pickFrameFile = async (file: File | undefined, target: 'first' | 'last') => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('请选择图片文件（JPG/PNG/WebP）');
      return;
    }
    const dataUrl = await readFileAsDataUrl(file);
    if (target === 'first') {
      patch({ firstFrameUrl: dataUrl, firstFrameHttpUrl: null });
    } else {
      patch({ lastFrameUrl: dataUrl, lastFrameHttpUrl: null });
    }
  };

  const pickRefImages = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const remaining = H3_LIMITS.maxRefImages - shot.refImages.length;
    if (remaining <= 0) {
      toast.error(`参考图最多 ${H3_LIMITS.maxRefImages} 张`);
      return;
    }
    const accepted: H3RefAsset[] = [];
    for (const file of Array.from(files).slice(0, remaining)) {
      if (!file.type.startsWith('image/')) continue;
      accepted.push(makeRefAsset(file, 'image', await readFileAsDataUrl(file)));
    }
    if (accepted.length === 0) {
      toast.error('请选择图片文件（JPG/PNG/WebP）');
      return;
    }
    patch({ refImages: [...shot.refImages, ...accepted] });
  };

  const pickRefAudios = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const remaining = H3_LIMITS.maxRefAudios - shot.refAudios.length;
    if (remaining <= 0) {
      toast.error(`参考音频/视频最多 ${H3_LIMITS.maxRefAudios} 个`);
      return;
    }
    const accepted: H3RefAsset[] = [];
    for (const file of Array.from(files).slice(0, remaining)) {
      const ok = /^(audio\/(mpeg|mp3|wav|x-wav|wave|flac|x-flac)|video\/mp4)$/.test(file.type);
      if (!ok) {
        toast.error(`「${file.name}」格式不支持（支持 MP3/WAV/MP4/FLAC）`);
        continue;
      }
      if (file.size > MAX_AV_FILE_SIZE) {
        toast.error(`「${file.name}」超过 25MB 上限`);
        continue;
      }
      // MP4 视频走同一 ref_audio_N 通道，但提示词中标 <Video N>（续拍/剪辑语义）
      const kind: 'audio' | 'video' = file.type.startsWith('video/') ? 'video' : 'audio';
      accepted.push(makeRefAsset(file, kind, await readFileAsDataUrl(file)));
    }
    if (accepted.length === 0) return;
    patch({ refAudios: [...shot.refAudios, ...accepted] });
  };

  /** 轻量续拍：把上一镜的真实尾帧加为参考图（prev-frame）。优先取上一镜成片【实际最后一帧】；字段可能是"计划边界帧/旧首帧占位"。 */
  const addPrevFrameAsRef = async () => {
    if (!shot || !prevShot) return;
    if (shot.refImages.length >= H3_LIMITS.maxRefImages) {
      toast.error(`参考图最多 ${H3_LIMITS.maxRefImages} 张，请先移除一张再添加`);
      return;
    }
    // 优先取上一镜成片的实际尾帧；字段可能是"计划边界帧"（级联占位 = 旧首帧）
    const resolved = await resolvePrevTailFrame(prevShot);
    if (!resolved) {
      toast.error(`无法从上一镜「${prevShot.name}」获取尾帧（视频提取失败且无尾帧字段）`);
      return;
    }
    if (resolved.stale) {
      toast.warning(`上一镜「${prevShot.name}」的尾帧字段与首帧是同一张图（级联占位或未真正生成尾帧），已中止续拍，请先生成/上传真实尾帧`);
      return;
    }
    const dataUrl = resolved.dataUrl;
    const httpUrl = resolved.httpUrl;
    const extractedFromVideo = resolved.extractedFromVideo;
    // 提取结果写回上一镜，后续镜头可直接复用（「用上一镜尾帧作首帧」等）
    if (extractedFromVideo) {
      updateShot(prevShot.id, { lastFrameUrl: dataUrl, lastFrameHttpUrl: null });
    }
    if (!dataUrl) return;
    if (shot.refImages.some((a) => a.dataUrl === dataUrl || a.httpUrl === dataUrl)) {
      toast.info('上一镜尾帧已在参考图中');
      return;
    }
    patch({
      refImages: [
        ...shot.refImages,
        {
          id: makeRefId(),
          kind: 'image' as const,
          dataUrl,
          httpUrl,
          fileName: `${prevShot.name} 尾帧`,
          description: `上一镜「${prevShot.name}」尾帧（承接锚点：本镜开场须与该帧的角色/位置/服装/光线/场景状态一致，接续动作而非重演）`,
          role: 'prev-frame' as const,
        },
      ],
    });
    toast.success(
      extractedFromVideo
        ? `已从上一镜「${prevShot.name}」视频提取尾帧并加入参考图（轻量）`
        : `已加入上一镜「${prevShot.name}」尾帧作为续拍参考（轻量，无需上传整段视频）`
    );
  };

  /** 完整续拍：把上一镜生成的整段视频加为续拍参考（动作/运动连续性；云端经 ref_audio_N 接收 MP4，提示词标 <Video N>） */
  const addPrevVideoAsRef = () => {
    if (!shot || !prevShot?.videoUrl) return;
    if (shot.refAudios.length >= H3_LIMITS.maxRefAudios) {
      toast.error(`参考音频/视频最多 ${H3_LIMITS.maxRefAudios} 个，请先移除一个再添加`);
      return;
    }
    if (shot.refAudios.some((a) => a.kind === 'video' && a.dataUrl === prevShot.videoUrl)) {
      toast.info('上一镜视频已在参考列表中');
      return;
    }
    patch({
      refAudios: [
        ...shot.refAudios,
        {
          id: makeRefId(),
          kind: 'video' as const,
          dataUrl: prevShot.videoUrl,
          httpUrl: null,
          fileName: `${prevShot.name} 视频`,
          description: `上一镜「${prevShot.name}」生成视频（动作连续性续拍：从视频结束状态接续未完成的动作/运镜，不要重演已完成动作）`,
        },
      ],
    });
    toast.success(`已加入上一镜「${prevShot.name}」视频作为续拍参考`);
  };

  /** 素材库选择回调：首帧/尾帧单选回填；参考图多选追加 */
  const handleLibraryPick = (items: PickedLibraryImage[]) => {
    if (!items || items.length === 0) return;
    if (pickerTarget === 'keyframeRefs') {
      const existing = shot.keyframeReferenceImages || [];
      const remaining = H3_LIMITS.maxRefImages - existing.length;
      const accepted = items.slice(0, Math.max(0, remaining)).map((item) => ({
        id: makeRefId(),
        kind: 'image' as const,
        dataUrl: item.dataUrl,
        httpUrl: item.httpUrl || null,
        fileName: item.fileName,
        description: item.description,
        role: item.role,
      }));
      if (accepted.length === 0) {
        toast.error(`首尾帧参考图最多 ${H3_LIMITS.maxRefImages} 张`);
        return;
      }
      patch({ keyframeReferenceImages: [...existing, ...accepted] });
    } else if (pickerTarget === 'refImages') {
      const remaining = H3_LIMITS.maxRefImages - shot.refImages.length;
      if (remaining <= 0) {
        toast.error(`参考图最多 ${H3_LIMITS.maxRefImages} 张`);
        return;
      }
      if (items.length > remaining) {
        toast.warning(`参考图最多 ${H3_LIMITS.maxRefImages} 张，已截取前 ${remaining} 张`);
      }
      const accepted: H3RefAsset[] = items.slice(0, remaining).map((item) => ({
        id: makeRefId(),
        kind: 'image' as const,
        dataUrl: item.dataUrl,
        httpUrl: item.httpUrl || null,
        fileName: item.fileName,
        description: item.description,
        role: item.role,
      }));
      patch({ refImages: [...shot.refImages, ...accepted] });
    } else if (pickerTarget === 'first') {
      const item = items[0];
      patch({
        firstFrameUrl: item.dataUrl,
        firstFrameHttpUrl: item.httpUrl ?? null,
        firstFrameDescription: shot.firstFrameDescription?.trim() ? shot.firstFrameDescription : (item.description || null),
      });
    } else if (pickerTarget === 'last') {
      const item = items[0];
      patch({
        lastFrameUrl: item.dataUrl,
        lastFrameHttpUrl: item.httpUrl ?? null,
        lastFrameDescription: shot.lastFrameDescription?.trim() ? shot.lastFrameDescription : (item.description || null),
      });
    }
  };

  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) setEditingShotId(null); }}>
      <SheetContent className="w-[520px] sm:max-w-[520px] overflow-y-auto p-4 gap-3">
        <SheetHeader className="p-0">
          <SheetTitle className="text-sm">编辑镜头</SheetTitle>
          <SheetDescription className="text-xs">
            {shot.mode === 'frames'
              ? '首尾帧模式（minimax_h3_lightx2v）：首帧 + 尾帧为必填项'
              : '全能参考模式（minimax_h3_image_audio_to_video_v2）：最多 9 张参考图 + 3 个参考音频/视频'}
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-4 mt-2">
          {/* 跨镜连续性提示：上一镜尾帧承接锚 */}
          {prevShot && (
            <div className="rounded-md border bg-muted/30 px-2.5 py-1.5 flex items-center gap-2">
              <Link2 className="h-3 w-3 text-muted-foreground shrink-0" />
              <span className="text-[10px] text-muted-foreground truncate">
                上一镜：{prevShot.name}
                {prevShot.lastFrameUrl || prevShot.lastFrameHttpUrl
                  ? ' · 有尾帧可承接（改写会自动带上）'
                  : ' · 无尾帧（改写仍会带上其收尾状态）'}
              </span>
            </div>
          )}

          {/* 角色/场景关联（用于 AI 生成首尾帧 / 自动补齐参考图） */}
          <div className="rounded-md border">
            <button
              className="w-full flex items-center justify-between px-2.5 py-1.5 text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => setShowAssoc((v) => !v)}
            >
              角色/场景关联
              {shot.characterIds?.length || shot.sceneLibraryId
                ? `（${shot.characterIds?.length || 0} 角色${shot.sceneLibraryId ? ' · 有场景' : ''}）`
                : ''}
              {showAssoc ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
            {showAssoc && (
              <div className="px-2.5 pb-2.5 space-y-2">
                <div className="space-y-1">
                  <Label className="text-[10px] text-muted-foreground">出场角色（身份锁 + 参考图）</Label>
                  {projectCharacters.length === 0 ? (
                    <p className="text-[10px] text-muted-foreground/60">角色库暂无角色，请先在「角色」板块创建</p>
                  ) : (
                    <div className="max-h-40 overflow-y-auto space-y-1">
                      {projectCharacters.map((c) => {
                        const checked = !!shot.characterIds?.includes(c.id);
                        return (
                          <div
                            key={c.id}
                            className={cn("flex items-center gap-1.5 rounded border px-1.5 py-1", checked && "border-primary/50 bg-primary/5")}
                          >
                            <button
                              className={cn("text-[11px] truncate flex-1 text-left", checked && "text-primary font-medium")}
                              onClick={() => toggleCharacter(c.id)}
                            >
                              {c.name}
                            </button>
                            {c.variations?.length ? (
                              <Select
                                value={shot.characterVariationMap?.[c.id] || 'base'}
                                onValueChange={(v) => setCharacterVariation(c.id, v)}
                              >
                                <SelectTrigger className="h-5 w-[84px] text-[10px] px-1.5 shrink-0">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="base" className="text-[11px]">基础形象</SelectItem>
                                  {c.variations.map((v) => (
                                    <SelectItem key={v.id} value={v.id} className="text-[11px]">{v.name}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                <div className="space-y-1">
                  <Label className="text-[10px] text-muted-foreground">出场道具（参考图）</Label>
                  {props.filter((prop) => !!prop.imageUrl).length === 0 ? (
                    <p className="text-[10px] text-muted-foreground/60">道具库暂无图片素材</p>
                  ) : (
                    <div className="max-h-24 overflow-y-auto space-y-1">
                      {props.filter((prop) => !!prop.imageUrl).map((prop) => {
                        const checked = !!shot.propIds?.includes(prop.id);
                        return (
                          <button
                            key={prop.id}
                            type="button"
                            className={cn("w-full flex items-center gap-2 rounded border px-1.5 py-1 text-left", checked && "border-primary/50 bg-primary/5")}
                            onClick={() => {
                              const current = shot.propIds || [];
                              patch({ propIds: checked ? current.filter((id) => id !== prop.id) : [...current, prop.id] });
                            }}
                          >
                            <img src={prop.imageUrl} alt="" className="h-7 w-7 rounded object-cover" />
                            <span className="text-[11px] truncate">{prop.name}</span>
                            {checked && <span className="ml-auto text-[10px] text-primary">已选</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label className="text-[10px] text-muted-foreground">首帧场景</Label>
                    <Select value={shot.sceneLibraryId || 'none'} onValueChange={setScene}>
                      <SelectTrigger className="h-6 text-[11px]"><SelectValue placeholder="未关联" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none" className="text-[11px]">未关联</SelectItem>
                        {baseScenes.map((s) => (
                          <SelectItem key={s.id} value={s.id} className="text-[11px]">{s.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {viewpointOptions.length > 0 && (
                    <div className="space-y-1">
                      <Label className="text-[10px] text-muted-foreground">视角</Label>
                      <Select value={shot.viewpointId || 'none'} onValueChange={setViewpoint}>
                        <SelectTrigger className="h-6 text-[11px]"><SelectValue placeholder="默认视角" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none" className="text-[11px]">默认视角</SelectItem>
                          {viewpointOptions.map((v) => (
                            <SelectItem key={v.id} value={v.viewpointId || v.id} className="text-[11px]">
                              {v.viewpointName || v.viewpointId || v.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </div>
                <p className="text-[10px] text-muted-foreground/60">
                  关联的角色/场景用于：AI 生成首尾帧的身份锁与背景参考、参考图自动补齐。导入导演台分镜时已自动带出。
                </p>
              </div>
            )}
          </div>

          {/* 名称 + 模式 */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs">镜头名称</Label>
              <Input className="h-8 text-xs" value={shot.name} onChange={(e) => patch({ name: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">生成模式</Label>
              <Select value={shot.mode} onValueChange={(v) => handleModeChange(v as H3Mode)}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="frames" className="text-xs">首尾帧（lightx2v）</SelectItem>
                  <SelectItem value="omni" className="text-xs">全能参考（9图+3音频）</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* 素材区 */}
          {shot.mode === 'frames' ? (
            <>
              <div className="space-y-2 rounded-md border p-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-[11px] font-medium">AI 生图参考图片</p>
                    <p className="text-[10px] text-muted-foreground">手动指定人物、场景、道具等视觉锚点，最多 {H3_LIMITS.maxRefImages} 张</p>
                  </div>
                  <Button variant="outline" size="sm" className="h-7 px-2 text-[10px]" onClick={() => setPickerTarget('keyframeRefs')}>
                    <Images className="h-3 w-3 mr-1" />从素材库选择
                  </Button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(shot.keyframeReferenceImages || []).map((ref) => (
                    <div key={ref.id} className="relative h-14 w-14 rounded border overflow-hidden" title={ref.fileName || ref.description || '参考图'}>
                      <img src={ref.dataUrl} alt={ref.fileName || '参考图'} className="h-full w-full object-cover" />
                      <button type="button" className="absolute right-0 top-0 rounded-bl bg-background/90 p-0.5" onClick={() => patch({ keyframeReferenceImages: (shot.keyframeReferenceImages || []).filter((item) => item.id !== ref.id) })} aria-label="移除参考图">
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                  {(shot.keyframeReferenceImages || []).length < H3_LIMITS.maxRefImages && (
                    <button type="button" className="h-14 w-14 rounded border border-dashed flex items-center justify-center text-muted-foreground hover:text-foreground" onClick={() => setPickerTarget('keyframeRefs')} aria-label="添加参考图片">
                      <ImagePlus className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
              {(['first', 'last'] as const).map((target) => {
                const url = target === 'first' ? shot.firstFrameUrl : shot.lastFrameUrl;
                const label = target === 'first' ? '首帧（必填）' : '尾帧（必填）';
                const inputRef = target === 'first' ? firstFrameInputRef : lastFrameInputRef;
                const genStatus = target === 'first' ? shot.firstFrameGenStatus : shot.lastFrameGenStatus;
                const genError = target === 'first' ? shot.firstFrameGenError : shot.lastFrameGenError;
                return (
                  <div key={target} className="space-y-1.5">
                    <Label className="text-xs">{label}</Label>
                    <div className="relative aspect-video rounded-md border bg-muted/30 overflow-hidden">
                      {url ? (
                        <>
                          <img src={url} alt={label} className="w-full h-full object-cover" />
                          <button
                            className="absolute top-1 right-1 p-1 rounded bg-background/80 hover:bg-background"
                            onClick={() => target === 'first' ? patch({ firstFrameUrl: null, firstFrameHttpUrl: null }) : patch({ lastFrameUrl: null, lastFrameHttpUrl: null })}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </>
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-muted-foreground/40">
                          <ImagePlus className="h-5 w-5" />
                        </div>
                      )}
                    </div>
                    <div className="flex gap-1">
                      <Button variant="outline" size="sm" className="h-6 flex-1 px-1 text-[10px]" onClick={() => inputRef.current?.click()}>
                        <ImagePlus className="h-3 w-3 mr-0.5" />本地上传
                      </Button>
                      <Button variant="outline" size="sm" className="h-6 flex-1 px-1 text-[10px]" onClick={() => setPickerTarget(target)}>
                        <Images className="h-3 w-3 mr-0.5" />素材库
                      </Button>
                    </div>
                    {/* H3 内直接 AI 生成首尾帧（复用导演台生图链路，无需先回导演台出图） */}
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 w-full px-1 text-[10px]"
                      disabled={frameGenBusy}
                      onClick={() => generateFrame(shot, target)}
                      title={
                        target === 'first'
                          ? '按角色身份锁 + 场景参考 + 分镜描述生成首帧'
                          : '按角色身份锁 + 场景参考 + 首帧一致性 + 分镜描述生成尾帧'
                      }
                    >
                      {genStatus === 'generating' ? (
                        <Loader2 className="h-3 w-3 mr-0.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3 mr-0.5" />
                      )}
                      {genStatus === 'generating' ? '生成中…' : 'AI 生成'}
                    </Button>
                    {genStatus === 'error' && genError && (
                      <p className="text-[9px] text-destructive line-clamp-2" title={genError}>{genError}</p>
                    )}
                    <input
                      ref={inputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) => { pickFrameFile(e.target.files?.[0], target); e.target.value = ''; }}
                    />
                  </div>
                );
              })}
              </div>
              {/* 首尾帧画面描述（导演台导入的详细提示词，AI 生成首尾帧的描述来源，直接可见可改） */}
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label className="text-[10px] text-muted-foreground">首帧画面描述</Label>
                  <Textarea
                    className="min-h-[52px] text-[11px]"
                    placeholder="AI 生成首帧的提示词来源（导演台 imagePromptZh，可留空自动用原始分镜提示词）"
                    value={shot.firstFrameDescription || ''}
                    onChange={(e) => patch({ firstFrameDescription: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[10px] text-muted-foreground">尾帧画面描述</Label>
                  <Textarea
                    className="min-h-[52px] text-[11px]"
                    placeholder="AI 生成尾帧的提示词来源（导演台 endFramePromptZh，可留空自动用原始分镜提示词）"
                    value={shot.lastFrameDescription || ''}
                    onChange={(e) => patch({ lastFrameDescription: e.target.value })}
                  />
                </div>
              </div>

              {/* AI 生成提示词预览：点击生成前确认实际提交的生图提示词 */}
              <div className="rounded-md border">
                <button
                  className="w-full flex items-center justify-between px-2.5 py-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                  onClick={() => setShowFramePrompt((v) => !v)}
                >
                  AI 生成提示词（预览）
                  {showFramePrompt ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                </button>
                {showFramePrompt && (
                  <div className="px-2.5 pb-2.5 space-y-2">
                    <div className="space-y-1">
                      <Label className="text-[10px] text-muted-foreground">首帧生成提示词</Label>
                      {framePromptPreview.first ? (
                        <pre className="whitespace-pre-wrap text-[10px] font-mono rounded bg-muted/40 p-2 max-h-40 overflow-y-auto">{framePromptPreview.first}</pre>
                      ) : (
                        <p className="text-[10px] text-muted-foreground/60">需先填写首帧画面描述或原始分镜提示词</p>
                      )}
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px] text-muted-foreground">尾帧生成提示词</Label>
                      {framePromptPreview.last ? (
                        <pre className="whitespace-pre-wrap text-[10px] font-mono rounded bg-muted/40 p-2 max-h-40 overflow-y-auto">{framePromptPreview.last}</pre>
                      ) : (
                        <p className="text-[10px] text-muted-foreground/60">需先填写尾帧画面描述或原始分镜提示词</p>
                      )}
                    </div>
                    <p className="text-[10px] text-muted-foreground/60">
                      提示词 = 画面描述 + 风格锚（导演台 storyboard）+ 角色身份锁；尾帧自动带首帧作一致性参考。改动上方字段后此处实时更新。
                    </p>
                  </div>
                )}
              </div>
              {/* 跨镜衔接：一键用上一镜尾帧作本镜首帧（首尾帧模式的图像级承接；上一镜无尾帧时从视频提取） */}
              {prevShot && (prevShot.lastFrameUrl || prevShot.lastFrameHttpUrl || prevShot.videoUrl) && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-6 px-2 text-[11px] w-full"
                  title={
                    prevShot.lastFrameUrl || prevShot.lastFrameHttpUrl
                      ? `把「${prevShot.name}」的尾帧复制为本镜首帧，保证画面从上一镜停下的状态接起`
                      : `「${prevShot.name}」无尾帧，将从其生成视频提取最后一帧作为本镜首帧`
                  }
                  onClick={async () => {
                    // 优先取上一镜成片的实际尾帧；字段可能是"计划边界帧"（级联占位 = 旧首帧）
                    const resolved = await resolvePrevTailFrame(prevShot);
                    if (!resolved) {
                      toast.error(`无法从上一镜「${prevShot.name}」获取尾帧（视频提取失败且无尾帧字段）`);
                      return;
                    }
                    if (resolved.stale) {
                      toast.warning(`上一镜「${prevShot.name}」的尾帧字段与首帧是同一张图（级联占位或未真正生成尾帧），已中止，请先生成/上传真实尾帧`);
                      return;
                    }
                    if (resolved.extractedFromVideo) {
                      updateShot(prevShot.id, { lastFrameUrl: resolved.dataUrl, lastFrameHttpUrl: null });
                    }
                    patch({
                      firstFrameUrl: resolved.dataUrl,
                      firstFrameHttpUrl: resolved.httpUrl,
                      firstFrameDescription: shot.firstFrameDescription?.trim()
                        ? shot.firstFrameDescription
                        : (prevShot.lastFrameDescription || null),
                    });
                    toast.success(`已用「${prevShot.name}」的尾帧作为本镜首帧${resolved.extractedFromVideo ? '（来自视频实际尾帧）' : ''}`);
                  }}
                >
                  <Link2 className="h-3 w-3 mr-1" />用上一镜尾帧作首帧
                </Button>
              )}
            </>
          ) : (
            <div className="space-y-3">
              {/* 参考图 */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label className="text-xs">参考图（≤{H3_LIMITS.maxRefImages} 张）</Label>
                  <div className="flex gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      title="按分镜关联的角色库形象、场景库视角、首尾帧与上一镜尾帧自动补参考图"
                      onClick={handleAutoFillRefImages}
                    >
                      <Link2 className="h-3 w-3 mr-1" />按关联补齐
                    </Button>
                    <Button variant="outline" size="sm" className="h-6 px-2 text-[11px]" onClick={() => setPickerTarget('refImages')}>
                      <Images className="h-3 w-3 mr-1" />素材库
                    </Button>
                    <Button variant="outline" size="sm" className="h-6 px-2 text-[11px]" onClick={() => refImagesInputRef.current?.click()}>
                      <ImagePlus className="h-3 w-3 mr-1" />本地上传
                    </Button>
                  </div>
                </div>
                <div className="space-y-2">
                  {shot.refImages.map((asset, index) => (
                    <div key={asset.id} className="flex gap-2 rounded border p-1.5">
                      <div className="relative w-14 h-14 rounded overflow-hidden bg-muted/30 shrink-0">
                        <img src={asset.dataUrl} alt={asset.fileName} className="w-full h-full object-cover" />
                        <button
                          className="absolute top-0.5 right-0.5 p-0.5 rounded bg-background/80 hover:bg-background"
                          onClick={() => patch({ refImages: shot.refImages.filter((a) => a.id !== asset.id) })}
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                        <span className="absolute bottom-0 left-0 right-0 text-center text-[9px] bg-background/80 text-muted-foreground">
                          图{index + 1}
                        </span>
                      </div>
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5">
                          <Select
                            value={asset.role || 'unset'}
                            onValueChange={(v) => patch({
                              refImages: shot.refImages.map((a) => (a.id === asset.id ? { ...a, role: v === 'unset' ? undefined : (v as H3RefAsset['role']) } : a)),
                            })}
                          >
                            <SelectTrigger className="h-6 w-[88px] text-[10px] px-1.5 shrink-0">
                              <SelectValue placeholder="用途" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="unset" className="text-[11px]">用途：自动</SelectItem>
                              <SelectItem value="prev-frame" className="text-[11px]">上一镜尾帧（承接）</SelectItem>
                              <SelectItem value="character" className="text-[11px]">角色参考</SelectItem>
                              <SelectItem value="scene" className="text-[11px]">场景参考</SelectItem>
                              <SelectItem value="frame" className="text-[11px]">帧参考</SelectItem>
                              <SelectItem value="prop" className="text-[11px]">道具/其他</SelectItem>
                            </SelectContent>
                          </Select>
                          <p className="text-[9px] text-muted-foreground/60 truncate flex-1">{asset.fileName}</p>
                        </div>
                        <Input
                          className="h-6 text-[11px]"
                          placeholder={`图${index + 1} 的内容与作用（如：女主半身照，用作角色长相参考；留空改写时自动识图）`}
                          value={asset.description || ''}
                          onChange={(e) => patch({
                            refImages: shot.refImages.map((a) => (a.id === asset.id ? { ...a, description: e.target.value } : a)),
                          })}
                        />
                      </div>
                    </div>
                  ))}
                  {shot.refImages.length === 0 && (
                    <div className="h-16 rounded border border-dashed flex items-center justify-center text-[10px] text-muted-foreground/50">
                      暂无参考图
                    </div>
                  )}
                </div>
                <input
                  ref={refImagesInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  className="hidden"
                  onChange={(e) => { pickRefImages(e.target.files); e.target.value = ''; }}
                />
              </div>

              {/* 白模预演（MONOFORM）：每个分镜独立制作白模，导出 MP4 自动写入视频参考 */}
              <div className="rounded-md border bg-primary/5 px-2.5 py-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-[10px] text-muted-foreground">白模预演（可选）</Label>
                  <div className="flex gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 px-2 text-[10px]"
                      onClick={() => setPrevisOpen(true)}
                    >
                      <Boxes className="h-3 w-3 mr-1" />制作白模视频
                    </Button>
                    {shot.refAudios.some((a) => a.kind === 'video' && a.description?.includes('白模预演')) && (
                      <span className="inline-flex items-center rounded-full bg-emerald-500/15 text-emerald-600 text-[9px] px-1.5">
                        <Film className="h-2.5 w-2.5 mr-0.5" />已回传
                      </span>
                    )}
                  </div>
                </div>
                <p className="text-[10px] text-muted-foreground/60">
                  用 MONOFORM 白模编辑器摆好人/物/镜头并制作关键帧，导出 MP4 后自动作为本分镜的视频参考（动作/运镜续拍）。
                </p>
              </div>

              {/* 参考音频/视频 */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label className="text-xs">参考音频/视频（≤{H3_LIMITS.maxRefAudios} 个，MP3/WAV/MP4/FLAC）</Label>
                  <Button variant="outline" size="sm" className="h-6 px-2 text-[11px]" onClick={() => refAudiosInputRef.current?.click()}>
                    <Music className="h-3 w-3 mr-1" />添加
                  </Button>
                </div>
                <div className="space-y-1">
                  {shot.refAudios.map((asset, index) => (
                    <div key={asset.id} className="rounded border px-2 py-1.5 space-y-1">
                      <div className="flex items-center gap-2">
                        {asset.kind === 'video' ? (
                          <Film className="h-3.5 w-3.5 text-primary shrink-0" />
                        ) : (
                          <Music className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                        )}
                        <span className="text-[11px] truncate flex-1">
                          {`${asset.kind === 'video' ? '视频' : '音频'}${index + 1} · ${asset.fileName || (asset.kind === 'video' ? '视频' : '音频')}`}
                        </span>
                        <button
                          className="p-0.5 rounded hover:bg-muted"
                          onClick={() => patch({ refAudios: shot.refAudios.filter((a) => a.id !== asset.id) })}
                        >
                          <Trash2 className="h-3 w-3 text-destructive" />
                        </button>
                      </div>
                      <Input
                        className="h-6 text-[11px]"
                        placeholder={asset.kind === 'video'
                          ? `视频${index + 1} 的用途（续拍：从视频结束状态接续；或剪辑/结构参考）`
                          : `音频${index + 1} 的内容与作用（如：女主原声，用作音色参考，台词以分镜为准）`}
                        value={asset.description || ''}
                        onChange={(e) => patch({
                          refAudios: shot.refAudios.map((a) => (a.id === asset.id ? { ...a, description: e.target.value } : a)),
                        })}
                      />
                    </div>
                  ))}
                  {shot.refAudios.length === 0 && (
                    <div className="h-10 rounded border border-dashed flex items-center justify-center text-[10px] text-muted-foreground/50">
                      暂无参考音频/视频（MP4 视频可作动作连续性续拍）
                    </div>
                  )}
                </div>
                <input
                  ref={refAudiosInputRef}
                  type="file"
                  accept="audio/mpeg,audio/mp3,audio/wav,audio/x-wav,audio/flac,audio/x-flac,video/mp4"
                  multiple
                  className="hidden"
                  onChange={(e) => { pickRefAudios(e.target.files); e.target.value = ''; }}
                />
              </div>

              {/* 跨镜续拍参考（上一镜）：默认尾帧图轻量承接，动作连续性才需要完整视频 */}
              {prevShot && (prevShot.lastFrameUrl || prevShot.lastFrameHttpUrl || prevShot.videoUrl) && (
                <div className="rounded-md border bg-muted/20 px-2.5 py-2 space-y-1.5">
                  <Label className="text-[10px] text-muted-foreground">跨镜续拍参考（上一镜：{prevShot.name}）</Label>
                  <div className="flex gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 flex-1 text-[10px] px-1"
                      disabled={!prevShot.lastFrameUrl && !prevShot.lastFrameHttpUrl && !prevShot.videoUrl}
                      title="传上一镜尾帧图（轻量）：有尾帧图直接用；上一镜无尾帧（如全能参考模式）时自动从它的生成视频提取最后一帧"
                      onClick={addPrevFrameAsRef}
                    >
                      <ImagePlus className="h-3 w-3 mr-1" />尾帧图续拍（轻量）
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 flex-1 text-[10px] px-1"
                      disabled={!prevShot.videoUrl}
                      title="上传整段上一镜视频（较慢）：保留动作/运镜连续性，仅动作未完成时建议"
                      onClick={addPrevVideoAsRef}
                    >
                      <Film className="h-3 w-3 mr-1" />完整视频续拍（动作连续）
                    </Button>
                  </div>
                  <p className="text-[10px] text-muted-foreground/60">默认尾帧图即可接续状态；动作/运镜未完成时才需要完整视频。</p>
                </div>
              )}
            </div>
          )}

          {/* 提示词 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs">原始分镜提示词（中文/任意语言）</Label>
            </div>
            <Textarea
              className="min-h-[70px] text-xs"
              placeholder="描述主体、动作、场景、镜头运动等（可从导演台导入）"
              value={shot.sourcePrompt}
              onChange={(e) => patch({ sourcePrompt: e.target.value })}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs">H3 提示词（英文，按官方规范生成，可手动编辑）</Label>
              <Button
                variant="outline"
                size="sm"
                className="h-6 px-2 text-[11px]"
                disabled={shot.promptStatus === 'generating'}
                onClick={() => rewriteShotPrompt(shot)}
              >
                {shot.promptStatus === 'generating'
                  ? <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                  : <Sparkles className="h-3 w-3 mr-1" />}
                AI 改写
              </Button>
            </div>
            <Textarea
              className={cn("min-h-[110px] text-xs font-mono", shot.h3Prompt?.trim() && "border-amber-500/40")}
              placeholder="点击「AI 改写」按 H3 官方提示词规范生成，或直接输入英文提示词"
              value={shot.h3Prompt}
              onChange={(e) => patch({ h3Prompt: e.target.value })}
            />
          </div>

          {/* 出片问题反馈 + 版本历史 */}
          <div className="space-y-1.5">
            <Label className="text-[10px] text-muted-foreground">出片有问题？勾选问题类型，按反馈重新改写（自动留存上一版）</Label>
            <div className="flex flex-wrap gap-1">
              {H3_FEEDBACK_ISSUES.map((f) => (
                <button
                  key={f.code}
                  type="button"
                  className={cn(
                    'h-6 px-2 rounded border text-[10px] transition-colors',
                    feedback.includes(f.code)
                      ? 'border-rose-500/60 bg-rose-500/10 text-foreground'
                      : 'border-border text-muted-foreground hover:text-foreground'
                  )}
                  onClick={() =>
                    setFeedback(feedback.includes(f.code) ? feedback.filter((c) => c !== f.code) : [...feedback, f.code])
                  }
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[11px]"
                disabled={feedback.length === 0 || shot.promptStatus === 'generating'}
                onClick={() => void rewriteShotPrompt(shot, { issues: feedback })}
              >
                {shot.promptStatus === 'generating'
                  ? <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                  : <Sparkles className="h-3 w-3 mr-1" />}
                按反馈重新改写
              </Button>
              {shot.promptVersions && shot.promptVersions.length > 0 && (
                <span className="text-[10px] text-muted-foreground">已保留 {shot.promptVersions.length} 个历史版本</span>
              )}
            </div>
            {shot.promptVersions && shot.promptVersions.length > 0 && (
              <div className="space-y-1">
                {shot.promptVersions.slice(-4).reverse().map((v) => (
                  <div key={v.createdAt} className="flex items-center justify-between gap-2 rounded border px-2 py-1">
                    <span className="text-[10px] text-muted-foreground truncate">
                      {v.note}（{new Date(v.createdAt).toLocaleTimeString()}）
                    </span>
                    <button
                      type="button"
                      className="shrink-0 text-[10px] text-amber-600 hover:underline"
                      onClick={() => patch({ h3Prompt: v.prompt })}
                    >
                      恢复
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 改写上下文（可选） */}
          <div className="rounded-md border">
            <button
              className="w-full flex items-center justify-between px-2.5 py-1.5 text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => setShowContext((v) => !v)}
            >
              改写上下文（可选：台词 / 运镜 / 环境音 / 氛围 / 视觉重音）
              {showContext ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
            {showContext && (
              <div className="px-2.5 pb-2.5 space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label className="text-[10px] text-muted-foreground">台词</Label>
                    <Textarea className="min-h-[52px] text-[11px]" value={shot.dialogue || ''} onChange={(e) => patch({ dialogue: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[10px] text-muted-foreground">镜头运动意图</Label>
                    <Textarea className="min-h-[52px] text-[11px]" value={shot.cameraMovement || ''} onChange={(e) => patch({ cameraMovement: e.target.value })} />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-[10px] text-muted-foreground">环境音意图</Label>
                  <Textarea className="min-h-[52px] text-[11px]" value={shot.ambientSound || ''} onChange={(e) => patch({ ambientSound: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-[10px] text-muted-foreground">氛围 / 导演意图</Label>
                  <div className="flex flex-wrap gap-1">
                    {ATMOSPHERE_PRESETS.map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        className={cn(
                          'h-6 px-2 rounded border text-[10px] transition-colors',
                          shot.atmosphere === p.value
                            ? 'border-amber-500/60 bg-amber-500/10 text-foreground'
                            : 'border-border text-muted-foreground hover:text-foreground'
                        )}
                        onClick={() => patch({ atmosphere: shot.atmosphere === p.value ? null : p.value })}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <Textarea
                    className="min-h-[52px] text-[11px]"
                    placeholder="选预设或直接填导演意图；留空则按场景写实氛围。改写时会把它落实为环境杂乱、平行活动、光线质感与声音层次，而不是抽象情绪词"
                    value={shot.atmosphere || ''}
                    onChange={(e) => patch({ atmosphere: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[10px] text-muted-foreground">视觉重音 / 关键一击（冲击帧、闪白、反相、闪黑）</Label>
                  <div className="flex flex-wrap gap-1">
                    {VISUAL_ACCENT_PRESETS.map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        className={cn(
                          'h-6 px-2 rounded border text-[10px] transition-colors',
                          shot.visualAccent === p.value
                            ? 'border-sky-500/60 bg-sky-500/10 text-foreground'
                            : 'border-border text-muted-foreground hover:text-foreground'
                        )}
                        onClick={() => patch({ visualAccent: shot.visualAccent === p.value ? null : p.value })}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <Textarea
                    className="min-h-[52px] text-[11px]"
                    placeholder="选预设或直接填关键一击（如：拳头接触腹部的瞬间，黑白冲击帧约 0.1 秒后立即恢复原色，对手收腹退步、主角收拳回防）；留空则全程正常画面"
                    value={shot.visualAccent || ''}
                    onChange={(e) => patch({ visualAccent: e.target.value })}
                  />
                </div>
              </div>
            )}
          </div>

          {/* 生成参数 */}
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs">时长（{durationRange.min}-{durationRange.max}s）</Label>
              <Input
                type="number"
                min={durationRange.min}
                max={durationRange.max}
                className="h-8 text-xs"
                value={shot.duration}
                onChange={(e) => {
                  const v = Math.min(Math.max(parseInt(e.target.value) || durationRange.min, durationRange.min), durationRange.max);
                  patch({ duration: v });
                }}
              />
              {omni15Used && (
                <p className="text-[9px] text-muted-foreground/70">
                  11-15s 将使用 minimax_h3_image_audio_to_video_v2_15s
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">分辨率</Label>
              <Select value={shot.resolution} onValueChange={(v) => patch({ resolution: v })}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {resolutions.map((r) => (
                    <SelectItem key={r} value={r} className="text-xs">{r}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Seed（选填）</Label>
              <Input
                type="number"
                className="h-8 text-xs"
                placeholder="随机"
                value={shot.seed ?? ''}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  patch({ seed: raw === '' ? null : parseInt(raw) });
                }}
              />
            </div>
          </div>
        </div>

        {/* 素材库选择器（角色库 / 场景库 / 导演台分镜首尾帧，按分镜关联置顶） */}
        <H3LibraryPicker
          open={!!pickerTarget}
          onOpenChange={(o) => { if (!o) setPickerTarget(null); }}
          multiple={pickerTarget === 'refImages' || pickerTarget === 'keyframeRefs'}
          title={pickerTarget === 'first' ? '选择首帧图片' : pickerTarget === 'last' ? '选择尾帧图片' : pickerTarget === 'keyframeRefs' ? '选择首尾帧生图参考（可多选）' : '选择参考图（可多选）'}
          context={pickerContext}
          onPick={handleLibraryPick}
        />

        {/* 白模预演模态框（MONOFORM 嵌入） */}
        {shot && (
          <PrevisStudioModal
            shot={shot}
            open={previsOpen}
            onOpenChange={setPrevisOpen}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}
