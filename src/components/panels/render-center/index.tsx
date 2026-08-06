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
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Textarea } from '@/components/ui/textarea';
import { Separator } from '@/components/ui/separator';
import { useProjectStore } from '@/stores/project-store';
import { useWorkflowStore } from '@/stores/workflow-store';
import { useRenderJobStore } from '@/stores/render-job-store';
import { useActiveDirectorProject, useDirectorStore } from '@/stores/director-store';
import { getVideoApiConfig } from '@/components/panels/director/use-video-generation';
import { enqueueRenderJob, submitRenderJob, pollJobUntilDone, retryRenderJob, cancelRenderJob } from '@/lib/render/render-service';
import { isRenderSchedulerRunning, startRenderScheduler, stopRenderScheduler } from '@/lib/render/render-scheduler';
import { buildDirectorNegativePrompt, buildDirectorRenderInputs, buildDirectorRenderPrompt, getDirectorPromptLanguage, getDirectorRenderGovernanceErrors } from '@/lib/render/director-render-input-builder';
import { archiveDirectorRenderJob, isCurrentDirectorRenderJob } from '@/lib/render/director-render-service';
import { recommendDirectorWorkflow } from '@/lib/render/workflow-recommendation';
import type { GenerationJob } from '@/lib/render/types';
import { reconcileJobs } from '@/lib/render/task-reconciliation';
import { useResolvedImageUrl } from '@/hooks/use-resolved-image-url';
import type { SplitScene } from '@/stores/director-store';
import { useWorkstationStore } from '@/stores/workstation-store';
import { useScriptStore } from '@/stores/script-store';
import type { DirectorRenderInputBuildResult } from '@/lib/render/director-render-input-builder';
import type { WorkflowRecommendation } from '@/lib/render/workflow-recommendation';
import type { WorkflowTemplate } from '@/lib/render/workflow-template';
import type { DirectorReferenceMedia } from '@/lib/render/director-render-input';
import { saveMediaToLocal } from '@/lib/image-storage';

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

function sourceLabel(source: string | undefined): string {
  if (source === 'previous_shot') return '上一镜尾帧';
  if (source === 'fallback') return '主图回退';
  if (source === 'manual') return '人工指定';
  if (source === 'explicit') return '明确输入';
  return '缺失';
}

function inputDetail(input: { source?: string; sourceId?: string; sourceVersion?: string; label?: string } | undefined): string {
  if (!input) return '缺失';
  const identity = input.label ?? input.sourceId ?? input.sourceVersion;
  return [sourceLabel(input.source), identity].filter(Boolean).join(' · ');
}

function SceneImagePreview({ src, label }: { src: string | null | undefined; label: string }) {
  const resolved = useResolvedImageUrl(src);
  return (
    <div className="overflow-hidden border bg-muted/30">
      <div className="border-b px-2 py-1 text-[11px] text-muted-foreground">{label}</div>
      {resolved ? <img src={resolved} alt={label} className="aspect-video w-full object-cover" /> : <div className="flex aspect-video items-center justify-center text-xs text-muted-foreground">暂无图片</div>}
    </div>
  );
}

function ReferenceImageStrip({
  label,
  inputs,
}: {
  label: string;
  inputs: Array<{ uri: string; label?: string; sourceId?: string }>;
}) {
  return (
    <div className="space-y-1">
      <div className="text-xs text-muted-foreground">{label}</div>
      {inputs.length > 0 ? (
        <div className="grid grid-cols-2 gap-2">
          {inputs.map((input, index) => (
            <SceneImagePreview key={`${input.uri}-${index}`} src={input.uri} label={input.label || input.sourceId || `${label} ${index + 1}`} />
          ))}
        </div>
      ) : (
        <div className="flex min-h-20 items-center justify-center border border-dashed text-xs text-muted-foreground">暂无图片</div>
      )}
    </div>
  );
}

interface RenderSceneCardProps {
  scene: SplitScene;
  renderPrompt: string;
  negativePrompt: string;
  built: DirectorRenderInputBuildResult;
  inputSummary: string;
  recommendation: WorkflowRecommendation;
  recommendationStale: boolean;
  effectiveWorkflowId?: string;
  effectiveTemplate?: WorkflowTemplate;
  capabilityIssues: string[];
  governanceIssues: string[];
  needsInputReview: boolean;
  canAutoAccept: boolean;
  providerIssue: string | null;
  backend: 'provider_api' | 'comfyui';
  submitting: boolean;
  templates: WorkflowTemplate[];
  onUpdateField: (sceneId: number, field: keyof SplitScene, value: unknown) => void;
  onConfirmWorkflow: (scene: SplitScene, workflowId: string, reason: string) => void;
  onWorkflowChange: (scene: SplitScene, workflowId: string) => void;
  onReviewInputs: (sceneId: number, action: 'auto_accept' | 'confirm') => void;
  onSubmit: (scene: SplitScene) => void;
}

function RenderSceneCard({
  scene,
  renderPrompt,
  negativePrompt,
  built,
  inputSummary,
  recommendation,
  recommendationStale,
  effectiveWorkflowId,
  effectiveTemplate,
  capabilityIssues,
  governanceIssues,
  needsInputReview,
  canAutoAccept,
  providerIssue,
  backend,
  submitting,
  templates,
  onUpdateField,
  onConfirmWorkflow,
  onWorkflowChange,
  onReviewInputs,
  onSubmit,
}: RenderSceneCardProps) {
  const mainImage = scene.imageDataUrl || scene.imageHttpUrl || built.inputs.main?.uri;
  const startFrame = built.inputs.startFrame?.uri || scene.imageDataUrl || scene.imageHttpUrl;
  const endFrame = scene.endFrameImageUrl || scene.endFrameHttpUrl || built.inputs.endFrame?.uri;
  const referenceMedia = built.inputs.referenceMedia ?? [];
  const [addingMedia, setAddingMedia] = useState(false);

  const addReferenceMedia = async (files: FileList | null) => {
    if (!files?.length) return;
    setAddingMedia(true);
    try {
      const added: DirectorReferenceMedia[] = [];
      for (const file of Array.from(files)) {
        const kind = file.type.startsWith('image/') ? 'picture' : file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : undefined;
        if (!kind) continue;
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error ?? new Error('读取媒体失败'));
          reader.readAsDataURL(file);
        });
        const uri = await saveMediaToLocal(dataUrl, kind, file.name);
        added.push({ uri, kind, name: file.name, source: 'media_library', hasAudio: kind === 'video', audioMode: kind === 'video' ? 'paired' : 'off' });
      }
      if (added.length) onUpdateField(scene.id, 'referenceMedia' as keyof SplitScene, [...referenceMedia, ...added]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '参考媒体读取失败');
    } finally {
      setAddingMedia(false);
    }
  };

  const removeReferenceMedia = (index: number) => {
    onUpdateField(scene.id, 'referenceMedia' as keyof SplitScene, referenceMedia.filter((_, itemIndex) => itemIndex !== index));
  };

  const updateReferenceMedia = (index: number, audioMode: DirectorReferenceMedia['audioMode']) => {
    onUpdateField(scene.id, 'referenceMedia' as keyof SplitScene, referenceMedia.map((item, itemIndex) => itemIndex === index ? { ...item, audioMode } : item));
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
  <Button size="sm" variant="outline" onClick={() => onSubmit(scene)} disabled={submitting || !renderPrompt || (backend === 'comfyui' && !effectiveWorkflowId) || governanceIssues.length > 0 || Boolean(providerIssue) || built.report.errors.length > 0}>
          {scene.videoStatus === 'completed' ? '重新渲染' : '提交渲染'}
        </Button>
      </div>

      <div className="grid gap-2 md:grid-cols-3">
        <SceneImagePreview src={mainImage} label="主图 / 画面" />
        <SceneImagePreview src={startFrame} label="首帧" />
        <SceneImagePreview src={endFrame} label="尾帧" />
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        <ReferenceImageStrip label="场景参考图" inputs={built.inputs.sceneReferences} />
        <ReferenceImageStrip label="位置参考图" inputs={built.inputs.locationReferences} />
        <ReferenceImageStrip label="角色参考图" inputs={built.inputs.characterReferences} />
      </div>
      <div className="space-y-2 border border-dashed p-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium">H3 多模态参考媒体 ({referenceMedia.length})</span>
          <label className="inline-flex cursor-pointer items-center gap-1 text-xs text-primary">
            <input type="file" accept="image/*,video/*,audio/*" multiple className="hidden" onChange={(event) => { void addReferenceMedia(event.target.files); event.target.value = ''; }} />
            {addingMedia ? '读取中...' : '添加图片 / 视频 / 音频'}
          </label>
        </div>
        {referenceMedia.length > 0 ? <div className="flex flex-wrap gap-2">
          {referenceMedia.map((item, index) => <div key={`${item.uri}-${index}`} className="flex items-center gap-1 border px-2 py-1 text-[11px]">
            <span className="max-w-40 truncate">{item.name ?? `${item.kind} ${index + 1}`}</span>
            {item.kind === 'video' && <select value={item.audioMode ?? 'paired'} onChange={(event) => updateReferenceMedia(index, event.target.value as DirectorReferenceMedia['audioMode'])} className="h-6 bg-transparent text-[11px]"><option value="paired">配套音频</option><option value="standalone">独立音频</option><option value="off">关闭音频</option></select>}
            <button type="button" className="text-muted-foreground hover:text-destructive" onClick={() => removeReferenceMedia(index)} title="移除参考媒体">×</button>
          </div>)}
        </div> : <div className="text-[11px] text-muted-foreground">可不填；不会再强制凑满 6 张图片。</div>}
      </div>

      <div className="grid gap-3 lg:grid-cols-4">
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">首帧提示词（导演台）</span>
          <Textarea value={scene.imagePrompt || scene.imagePromptZh || ''} onChange={(event) => onUpdateField(scene.id, 'imagePrompt', event.target.value)} rows={4} placeholder="暂无首帧提示词" />
        </label>
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">动作提示词（导演台）</span>
          <Textarea value={scene.videoPrompt || scene.videoPromptZh || ''} onChange={(event) => onUpdateField(scene.id, 'videoPrompt', event.target.value)} rows={4} placeholder="暂无动作提示词" />
        </label>
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">尾帧提示词（导演台）</span>
          <Textarea value={scene.endFramePrompt || scene.endFramePromptZh || ''} onChange={(event) => onUpdateField(scene.id, 'endFramePrompt', event.target.value)} rows={4} placeholder="暂无尾帧提示词" />
        </label>
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">负面提示词（工作流）</span>
          <Textarea value={scene.negativePrompt || ''} onChange={(event) => onUpdateField(scene.id, 'negativePrompt', event.target.value)} rows={4} placeholder={negativePrompt} />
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
        <Textarea className="mt-2" value={renderPrompt} readOnly rows={7} />
      </details>

      <div className="grid gap-x-4 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2">
        <span>主图：{inputDetail(built.inputs.main)}</span><span>首帧：{inputDetail(built.inputs.startFrame)}</span>
        <span>尾帧：{inputDetail(built.inputs.endFrame)}</span><span>场景：{inputDetail(built.inputs.sceneReferences[0])}</span>
        <span>位置：{inputDetail(built.inputs.locationReferences[0])}</span><span>角色：{built.inputs.characterReferences.length ? built.inputs.characterReferences.map((item) => item.label ?? item.sourceId ?? '角色').join('、') : '缺失'}</span>
      </div>
      <div className="text-xs text-muted-foreground">{inputSummary}</div>
      {backend === 'comfyui' && <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><span>推荐 workflow：{recommendation.workflowId ?? '无'} · {recommendation.reason}{recommendationStale ? ' · 当前选择已过期' : ''}</span>{recommendation.workflowId && <Button size="sm" variant="ghost" onClick={() => onConfirmWorkflow(scene, effectiveWorkflowId || recommendation.workflowId!, recommendation.reason)}>确认当前 workflow</Button>}</div>}
      {governanceIssues.map((issue) => <div key={issue} className="text-xs text-destructive">{issue}</div>)}
      {needsInputReview && <div className="flex flex-wrap items-center gap-2"><span className="text-xs text-amber-600">输入审核待确认</span>{canAutoAccept && <Button size="sm" variant="outline" onClick={() => onReviewInputs(scene.id, 'auto_accept')}><CheckCircle2 className="mr-1 h-3.5 w-3.5" />接受建议</Button>}<Button size="sm" variant="ghost" onClick={() => onReviewInputs(scene.id, 'confirm')}>确认当前选择</Button></div>}
      {built.report.notes.filter((note) => note.source === 'fallback' || note.source === 'missing').map((note) => <div key={`${note.role}-${note.message}`} className="text-xs text-amber-600">{note.message}</div>)}
      {effectiveTemplate && capabilityIssues.length === 0 && <div className="text-xs text-emerald-600">当前 workflow 支持已解析输入</div>}
      {capabilityIssues.length > 0 && <div className="text-xs text-destructive">当前 workflow 不支持：{capabilityIssues.join('、')}</div>}
      {providerIssue && <div className="text-xs text-destructive">{providerIssue}</div>}
    </div>
  );
}

export function RenderCenter() {
  const project = useProjectStore((s) => s.activeProject);
  const director = useActiveDirectorProject();
  const updateSplitSceneField = useDirectorStore((state) => state.updateSplitSceneField);
  const reviewDirectorInputs = useDirectorStore((state) => state.reviewDirectorInputs);
  const reviewHighConfidenceInputs = useDirectorStore((state) => state.reviewHighConfidenceInputs);
  const templateMap = useWorkflowStore((s) => s.templates);
  const jobs = useRenderJobStore((s) => s.jobs);
  const confirmUnknownSucceeded = useRenderJobStore((s) => s.confirmUnknownSucceeded);
  const resolveUnknownFailed = useRenderJobStore((s) => s.resolveUnknownFailed);
  const resolveUnknownCancelled = useRenderJobStore((s) => s.resolveUnknownCancelled);
  const [instanceUrl, setInstanceUrl] = useState('http://127.0.0.1:8188');
  const [backend, setBackend] = useState<'provider_api' | 'comfyui'>('comfyui');
  const [health, setHealth] = useState<'unknown' | 'checking' | 'online' | 'offline'>('unknown');
  const [submitting, setSubmitting] = useState(false);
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
  const hasHighConfidenceSuggestions = Boolean(director?.splitScenes.some((scene) =>
    (scene.continuitySuggestion?.confidence ?? 0) >= 0.8 ||
    (scene.characterReferenceSelection?.confidence ?? 0) >= 0.8,
  ));
  const providerConfig = getVideoApiConfig();
  const effectiveInstanceUrl = instanceUrl.trim();
  const promptLanguage = useScriptStore((state) => state.projects[state.activeProjectId ?? '']?.promptLanguage ?? 'zh');

  const getSceneWorkflowId = (scene: NonNullable<typeof director>['splitScenes'][number]) =>
    scene.workflowSelection?.selectedWorkflowId;

  // Persist recommendations without overwriting an existing manual choice.
  useEffect(() => {
    if (backend !== 'comfyui' || !director || templates.length === 0) return;
    for (const scene of director.splitScenes) {
      const built = buildDirectorRenderInputs(scene, {
        previousScenes: director.splitScenes,
        instanceUrl: effectiveInstanceUrl,
        prompt: buildDirectorRenderPrompt(scene),
        aspectRatio: director.storyboardConfig?.aspectRatio,
        videoResolution: director.storyboardConfig?.videoResolution,
      });
      const recommendation = recommendDirectorWorkflow(templates, built.inputs);
      if (!recommendation.workflowId) continue;
      const current = scene.workflowSelection;
      if (!current) {
        const confirmed = buildDirectorRenderInputs(scene, {
          previousScenes: director.splitScenes,
          workflowId: recommendation.workflowId,
          instanceUrl: effectiveInstanceUrl,
          prompt: buildDirectorRenderPrompt(scene),
          aspectRatio: director.storyboardConfig?.aspectRatio,
          videoResolution: director.storyboardConfig?.videoResolution,
        });
        updateSplitSceneField(scene.id, 'workflowSelection', {
          recommendedWorkflowId: recommendation.workflowId,
          selectedWorkflowId: recommendation.workflowId,
          selectionReason: recommendation.reason,
          manuallyOverridden: false,
          inputFingerprint: confirmed.fingerprint,
          status: 'ready',
        });
        continue;
      }
      const currentFingerprint = buildDirectorRenderInputs(scene, {
        previousScenes: director.splitScenes,
        workflowId: current.selectedWorkflowId,
        instanceUrl: effectiveInstanceUrl,
        prompt: buildDirectorRenderPrompt(scene),
        aspectRatio: director.storyboardConfig?.aspectRatio,
        videoResolution: director.storyboardConfig?.videoResolution,
      }).fingerprint;
      if (current.recommendedWorkflowId !== recommendation.workflowId || current.selectionReason !== recommendation.reason || (current.inputFingerprint !== currentFingerprint && current.status !== 'stale')) {
        updateSplitSceneField(scene.id, 'workflowSelection', {
          ...current,
          recommendedWorkflowId: recommendation.workflowId,
          selectionReason: recommendation.reason,
          status: current.inputFingerprint !== currentFingerprint ? 'stale' : current.status,
        });
      }
    }
  }, [backend, director, effectiveInstanceUrl, templates, updateSplitSceneField]);

  const confirmWorkflowSelection = (scene: NonNullable<typeof director>['splitScenes'][number], workflowId: string, reason: string) => {
    const built = buildDirectorRenderInputs(scene, {
      previousScenes: director?.splitScenes,
      workflowId,
      instanceUrl: effectiveInstanceUrl,
      prompt: buildDirectorRenderPrompt(scene),
      aspectRatio: director?.storyboardConfig?.aspectRatio,
      videoResolution: director?.storyboardConfig?.videoResolution,
    });
    const recommendedWorkflowId = recommendDirectorWorkflow(templates, built.inputs).workflowId ?? workflowId;
    updateSplitSceneField(scene.id, 'workflowSelection', {
      recommendedWorkflowId,
      selectedWorkflowId: workflowId,
      selectionReason: reason,
      manuallyOverridden: workflowId !== recommendedWorkflowId,
      inputFingerprint: built.fingerprint,
      status: 'ready',
    });
    toast.success(`已确认分镜 ${scene.id + 1} 的 workflow`);
  };

  const changeWorkflowSelection = (scene: NonNullable<typeof director>['splitScenes'][number], workflowId: string) => {
    if (!workflowId) {
      updateSplitSceneField(scene.id, 'workflowSelection', undefined);
      return;
    }
    const built = buildDirectorRenderInputs(scene, {
      previousScenes: director?.splitScenes,
      workflowId,
      instanceUrl: effectiveInstanceUrl,
      prompt: buildDirectorRenderPrompt(scene),
      aspectRatio: director?.storyboardConfig?.aspectRatio,
      videoResolution: director?.storyboardConfig?.videoResolution,
    });
    const recommendation = recommendDirectorWorkflow(templates, built.inputs);
    updateSplitSceneField(scene.id, 'workflowSelection', {
      recommendedWorkflowId: recommendation.workflowId ?? workflowId,
      selectedWorkflowId: workflowId,
      selectionReason: workflowId === recommendation.workflowId ? recommendation.reason : '人工为本分镜指定 workflow',
      manuallyOverridden: workflowId !== recommendation.workflowId,
      inputFingerprint: built.fingerprint,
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
      previousScenes: director?.splitScenes,
      workflowId,
      instanceUrl: backend === 'comfyui' ? effectiveInstanceUrl : undefined,
      prompt: buildDirectorRenderPrompt(scene),
      aspectRatio: director?.storyboardConfig?.aspectRatio,
      videoResolution: director?.storyboardConfig?.videoResolution,
    });
    const governanceErrors = getDirectorRenderGovernanceErrors(
      scene,
      workflowId,
      director?.splitScenes ?? [],
      built.fingerprint,
      backend === 'comfyui',
    );
    if (built.report.errors.length > 0 || governanceErrors.length > 0) {
      toast.error([...built.report.errors, ...governanceErrors].join('；'));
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
    } else if (built.inputs.sceneReferences.length || built.inputs.locationReferences.length || built.inputs.characterReferences.length) {
      toast.error('云端视频 API 只支持首帧、尾帧和提示词，请切换 ComfyUI/AniFlow 或移除额外参考图');
      return;
    }
    setSubmitting(true);
    updateSplitSceneField(scene.id, 'videoStatus', 'generating');
    updateSplitSceneField(scene.id, 'videoError', null);
    try {
      const previousScene = director?.splitScenes
        .filter((candidate) => candidate.id < scene.id)
        .sort((a, b) => b.id - a.id)[0];
      const dependencyJobId = scene.continuityMode === 'shared_boundary'
        ? previousScene?.activeRenderJobId
        : undefined;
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
          prompt: buildDirectorRenderPrompt(scene),
          negativePrompt: buildDirectorNegativePrompt(scene),
          parameters: {
            instanceUrl: useWorkstationPool ? undefined : effectiveInstanceUrl,
            instancePool: pool,
            useWorkstationPool,
            dependsOnJobId: dependencyJobId,
            aspectRatio: director?.storyboardConfig?.aspectRatio ?? '16:9',
            videoResolution: director?.storyboardConfig?.videoResolution,
            mainImageUri: built.inputs.main?.uri,
            startFrameUri: built.inputs.startFrame?.uri,
            endFrameUri: built.inputs.endFrame?.uri,
            characterReferenceInputs: built.inputs.characterReferences,
            characterReferenceUris: built.inputs.characterReferences.map((item) => item.uri),
            sceneReferenceUris: built.inputs.sceneReferences.map((item) => item.uri),
            locationReferenceUris: built.inputs.locationReferences.map((item) => item.uri),
            referenceMedia: built.inputs.referenceMedia ?? [],
            inputResolutionNotes: built.report.notes,
            renderInputFingerprint: built.fingerprint,
            startFrameRequired: Boolean(scene.continuityMode === 'shared_boundary'),
            endFrameRequired: Boolean(scene.needsEndFrame),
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
        prompt: buildDirectorRenderPrompt(scene),
        negativePrompt: buildDirectorNegativePrompt(scene),
        parameters: {
          instanceUrl: undefined,
          aspectRatio: director?.storyboardConfig?.aspectRatio ?? '16:9',
          videoResolution: director?.storyboardConfig?.videoResolution,
          mainImageUri: built.inputs.main?.uri,
          startFrameUri: built.inputs.startFrame?.uri,
          endFrameUri: built.inputs.endFrame?.uri,
          characterReferenceInputs: built.inputs.characterReferences,
          characterReferenceUris: built.inputs.characterReferences.map((item) => item.uri),
          sceneReferenceUris: built.inputs.sceneReferences.map((item) => item.uri),
          locationReferenceUris: built.inputs.locationReferences.map((item) => item.uri),
          referenceMedia: built.inputs.referenceMedia ?? [],
          inputResolutionNotes: built.report.notes,
          renderInputFingerprint: built.fingerprint,
          startFrameRequired: Boolean(scene.continuityMode === 'shared_boundary'),
          endFrameRequired: Boolean(scene.needsEndFrame),
          durationSeconds: Number(scene.duration) || 5,
        },
      });
      updateSplitSceneField(scene.id, 'renderInputFingerprint', built.fingerprint);
      updateSplitSceneField(scene.id, 'activeRenderJobId', jobId);
      useDirectorStore.getState().markDownstreamContinuityStaleForProject(project.id, scene.id);
      if (backend === 'comfyui') {
        const recommendation = recommendDirectorWorkflow(templates, built.inputs);
        updateSplitSceneField(scene.id, 'workflowSelection', {
          recommendedWorkflowId: scene.workflowSelection?.recommendedWorkflowId ?? recommendation.workflowId ?? workflowId,
          selectedWorkflowId: workflowId,
          selectionReason: scene.workflowSelection?.selectionReason ?? recommendation.reason,
          manuallyOverridden: scene.workflowSelection?.manuallyOverridden ?? workflowId !== recommendation.workflowId,
          inputFingerprint: built.fingerprint,
          status: 'ready',
        });
      }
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

  const retryJob = async (jobId: string) => {
    try {
      const retryId = await retryRenderJob(jobId);
      const retriedJob = useRenderJobStore.getState().getJob(retryId);
      if (retriedJob?.shotId) {
        updateSplitSceneField(Number(retriedJob.shotId), 'activeRenderJobId', retryId);
        updateSplitSceneField(Number(retriedJob.shotId), 'videoStatus', 'generating');
        updateSplitSceneField(Number(retriedJob.shotId), 'videoError', null);
        useDirectorStore.getState().markDownstreamContinuityStaleForProject(retriedJob.projectId, Number(retriedJob.shotId));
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
          <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">{backend === 'comfyui' && <><span className="flex items-center gap-1.5">{health === 'online' ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : <CircleAlert className="h-4 w-4 text-muted-foreground" />} {health === 'online' ? '在线' : health === 'offline' ? '离线' : '未检查'}</span><span className="text-muted-foreground">{templates.length} 个模板已加载</span><Button size="sm" variant="outline" onClick={() => { reviewHighConfidenceInputs(); toast.success('已接受所有高置信度输入建议'); }} disabled={!hasHighConfidenceSuggestions}><CheckCircle2 className="mr-2 h-4 w-4" />接受高置信度建议</Button><Button size="sm" variant={schedulerRunning ? 'outline' : 'default'} onClick={toggleRenderScheduler}>{schedulerRunning ? <PauseCircle className="mr-2 h-4 w-4" /> : <PlayCircle className="mr-2 h-4 w-4" />}{schedulerRunning ? '暂停渲染调度' : '启动渲染调度'}</Button></>}<Button size="sm" onClick={submitFirstShot} disabled={submitting || !firstRenderableScene || (backend === 'comfyui' && !firstRenderableScene.workflowSelection?.selectedWorkflowId) || (backend === 'provider_api' && !providerConfig)}>{submitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <PlayCircle className="mr-2 h-4 w-4" />}提交首个可渲染分镜</Button></div>
          {backend === 'comfyui' && queuedJobs.length > 0 && <div className="mt-3 border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-amber-700">{!schedulerRunning ? '有任务正在等待：请点击“启动渲染调度”。' : workstationInstances.length > 0 && workstationInstances.every((instance) => !instance.webUrl || !/running|ready|online|active|started/i.test(instance.status)) ? '调度已启动，但 GPU 管理中暂无运行中且带 ComfyUI 地址的实例；任务会继续等待。' : '调度已启动，任务将在空闲 GPU 上上传图片并提交到 ComfyUI。'}</div>}
        </section>

        <section className="border bg-card p-5">
          <div className="flex items-center justify-between gap-3"><div><h2 className="font-medium">分镜渲染入口</h2><p className="mt-1 text-sm text-muted-foreground">每个分镜可独立提交，已提交或已完成的任务会在队列中去重。</p></div><Video className="h-5 w-5 text-muted-foreground" /></div>
          <Separator className="my-4" />
          {!director?.splitScenes.length ? <p className="py-6 text-sm text-muted-foreground">当前项目还没有导演分镜。</p> : <div className="space-y-2">{director.splitScenes.map((scene) => {
            const effectiveWorkflowId = backend === 'comfyui' ? getSceneWorkflowId(scene) : undefined;
            const renderPrompt = buildDirectorRenderPrompt(scene, promptLanguage);
            const built = buildDirectorRenderInputs(scene, { previousScenes: director.splitScenes, workflowId: effectiveWorkflowId, instanceUrl: backend === 'comfyui' ? instanceUrl.trim() : undefined, prompt: renderPrompt, aspectRatio: director.storyboardConfig?.aspectRatio, videoResolution: director.storyboardConfig?.videoResolution });
            const recommendation = recommendDirectorWorkflow(templates, built.inputs);
            const recommendationStale = Boolean(scene.workflowSelection?.inputFingerprint && scene.workflowSelection.inputFingerprint !== built.fingerprint);
            const governanceIssues = getDirectorRenderGovernanceErrors(scene, effectiveWorkflowId, director.splitScenes, built.fingerprint, backend === 'comfyui');
            const canAutoAccept = Boolean(
              (scene.continuitySuggestion?.confidence ?? 0) >= 0.8 ||
              (scene.characterReferenceSelection?.confidence ?? 0) >= 0.8,
            );
            const needsInputReview = Boolean(
              (scene.continuitySuggestion && !['auto_accepted', 'manually_confirmed', 'manually_overridden'].includes(scene.continuityReviewStatus ?? '')) ||
              (scene.characterReferenceSelection && !['auto_accepted', 'manually_confirmed', 'manually_overridden'].includes(scene.characterReferenceSelection.reviewStatus)),
            );
            const effectiveTemplate = templates.find((template) => template.id === effectiveWorkflowId);
            const capabilityIssues = backend === 'comfyui' && effectiveTemplate ? [
              built.inputs.main && !effectiveTemplate.capabilities.mainImage ? '主图' : null,
              built.inputs.startFrame && !effectiveTemplate.capabilities.startFrame ? '首帧' : null,
              built.inputs.endFrame && !effectiveTemplate.capabilities.endFrame ? '尾帧' : null,
              built.inputs.sceneReferences.length && !effectiveTemplate.capabilities.sceneReference ? '场景参考' : null,
              built.inputs.locationReferences.length && !effectiveTemplate.capabilities.locationReference ? '位置参考' : null,
              built.inputs.characterReferences.length && !effectiveTemplate.capabilities.characterReference ? '角色参考' : null,
              built.inputs.referenceMedia?.length && !effectiveTemplate.capabilities.referenceMedia ? '多模态参考媒体' : null,
            ].filter((item): item is string => Boolean(item)) : [];
            const inputSummary = [
              `主图 ${built.inputs.main ? '已提供' : '缺失'}`,
              `首帧 ${built.inputs.startFrame ? (built.inputs.startFrame.source === 'previous_shot' ? '上一镜尾帧' : built.inputs.startFrame.source === 'fallback' ? '主图回退' : '已提供') : '缺失'}`,
              `尾帧 ${built.inputs.endFrame ? '已提供' : scene.needsEndFrame ? '缺失' : '不需要'}`,
              `场景 ${built.inputs.sceneReferences.length ? '已提供' : '缺失'}`,
              `位置 ${built.inputs.locationReferences.length ? '已提供' : '缺失，不注入'}`,
              `角色 ${built.inputs.characterReferences.length} 张`,
              `多模态媒体 ${built.inputs.referenceMedia?.length ?? 0} 个`,
            ].join(' · ');
            const providerIssue = backend === 'provider_api' && (built.inputs.sceneReferences.length || built.inputs.locationReferences.length || built.inputs.characterReferences.length) ? '云端视频 API 不支持场景、位置或角色参考' : null;
            return <RenderSceneCard key={scene.id} scene={scene} renderPrompt={renderPrompt} negativePrompt={buildDirectorNegativePrompt(scene, promptLanguage)} built={built} inputSummary={inputSummary} recommendation={recommendation} recommendationStale={recommendationStale} effectiveWorkflowId={effectiveWorkflowId} effectiveTemplate={effectiveTemplate} capabilityIssues={capabilityIssues} governanceIssues={governanceIssues} needsInputReview={needsInputReview} canAutoAccept={canAutoAccept} providerIssue={providerIssue} backend={backend} submitting={submitting} templates={templates} onUpdateField={updateSplitSceneField} onConfirmWorkflow={confirmWorkflowSelection} onWorkflowChange={changeWorkflowSelection} onReviewInputs={reviewDirectorInputs} onSubmit={submitScene} />;
          })}</div>}
        </section>

        <section className="border bg-card p-5">
          <div className="flex items-center justify-between gap-3"><div><h2 className="font-medium">任务队列</h2><p className="mt-1 text-sm text-muted-foreground">任务会持久化到当前项目，可在应用重启后继续对账。</p></div><Video className="h-5 w-5 text-muted-foreground" /></div>
          <Separator className="my-4" />
          {projectJobs.length === 0 ? <div className="py-10 text-center text-sm text-muted-foreground">暂无渲染任务。选择工作流后提交一个分镜即可开始。</div> : <div className="space-y-3">{projectJobs.map((job) => <div key={job.id} className="border p-3"><div className="flex flex-wrap items-center justify-between gap-2"><div className="flex items-center gap-2"><span className="font-mono text-xs">{job.id.slice(0, 8)}</span><Badge variant={statusVariant(job.status)}>{statusLabels[job.status] ?? job.status}</Badge>{job.unknownOutcome && <Badge variant="destructive">需要对账</Badge>}</div><div className="flex flex-wrap items-center gap-2">{job.status === 'unknown' && <><Button size="sm" variant="outline" onClick={() => void resolveUnknown(job.id, 'succeeded')} disabled={!job.remoteOutputs?.length}><CheckCircle2 className="mr-1 h-3.5 w-3.5" />确认成功</Button><Button size="sm" variant="outline" onClick={() => void resolveUnknown(job.id, 'failed')}>确认失败</Button><Button size="sm" variant="ghost" onClick={() => void resolveUnknown(job.id, 'cancelled')}><PauseCircle className="mr-1 h-3.5 w-3.5" />结束</Button></>}{job.status === 'archive_failed' && <Button size="sm" variant="outline" onClick={() => void retryArchive(job.id)}><RefreshCw className="mr-1 h-3.5 w-3.5" />重试归档</Button>}{job.status === 'failed' && <Button size="sm" variant="outline" onClick={() => void retryJob(job.id)}><RefreshCw className="mr-1 h-3.5 w-3.5" />重试</Button>}{['submitted', 'running', 'queued'].includes(job.status) && <Button size="sm" variant="ghost" onClick={() => void cancelRenderJob(job.id).catch((error) => toast.error(error instanceof Error ? error.message : '取消任务失败'))}><PauseCircle className="mr-1 h-3.5 w-3.5" />取消</Button>}</div></div><div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground"><span>类型: {job.type}</span><span>工作流: {job.workflowId ?? '-'}</span><span>镜头: {job.shotId ?? '-'}</span><span>GPU: {job.instanceId ? String(job.parameters.assignedInstanceName ?? job.instanceId) : job.status === 'queued' ? '等待空闲实例' : '-'}</span>{typeof job.parameters.dependsOnJobId === 'string' && <span>连续依赖: 等待上一镜归档</span>}</div>{['submitted', 'running'].includes(job.status) && <Progress value={job.progress} className="mt-3" />}{job.errorMessage && <p className="mt-2 text-sm text-destructive">{job.errorMessage}</p>}</div>)}</div>}
        </section>
      </div>
    </div>
  );
}
