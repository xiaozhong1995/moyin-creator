// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.

import { useEffect, useMemo, useRef, useState } from 'react';
import { AudioWaveform, CheckCircle2, FileAudio, FileText, RefreshCw, Trash2, Video } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { useProjectStore } from '@/stores/project-store';
import { useActiveDirectorProject } from '@/stores/director-store';
import { useTimelineProjectStore } from '@/stores/timeline-project-store';
import { useMediaStore } from '@/stores/media-store';
import { importAudioFile } from '@/lib/timeline/audio-service';
import { formatSrtTimestamp, parseSrt, validateSubtitles } from '@/lib/timeline/subtitle-parser';
import { TimelineExportButton } from '@/components/panels/export/timeline-export-button';

export function TimelinePanel() {
  const project = useProjectStore((s) => s.activeProject);
  const director = useActiveDirectorProject();
  const mediaFiles = useMediaStore((s) => s.mediaFiles);
  const timeline = useTimelineProjectStore((s) => s.timeline);
  const validationErrors = useTimelineProjectStore((s) => s.validationErrors);
  const initTimeline = useTimelineProjectStore((s) => s.initTimeline);
  const rebuildSegments = useTimelineProjectStore((s) => s.rebuildSegments);
  const setAvailableAssets = useTimelineProjectStore((s) => s.setAvailableAssets);
  const setSubtitles = useTimelineProjectStore((s) => s.setSubtitles);
  const removeSubtitle = useTimelineProjectStore((s) => s.removeSubtitle);
  const validate = useTimelineProjectStore((s) => s.validate);
  const [importingAudio, setImportingAudio] = useState(false);
  const srtInputRef = useRef<HTMLInputElement>(null);

  const scenes = useMemo(() => director?.splitScenes ?? [], [director?.splitScenes]);
  const shots = useMemo(() => scenes.map((scene) => ({
    shotId: String(scene.id),
    videoAssetId: scene.videoMediaId ?? undefined,
    videoLocalUri: (scene.videoMediaId ? mediaFiles.find((file) => file.id === scene.videoMediaId)?.url : undefined) ?? scene.videoUrl ?? undefined,
    durationMs: Math.max(1, Number(scene.duration) || 5) * 1000,
    locked: Boolean(scene.isLocked),
  })), [scenes, mediaFiles]);

  useEffect(() => {
    if (!project?.id) return;
    initTimeline(project.id);
  }, [project?.id, initTimeline]);

  useEffect(() => {
    if (!timeline || !project?.id) return;
    rebuildSegments(shots);
    setAvailableAssets(shots.filter((shot) => shot.videoAssetId).map((shot) => shot.videoAssetId!));
  // Rebuild only when the director's generated media changes; the store actions are stable.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id, timeline?.projectId, scenes.map((scene) => `${scene.id}:${scene.videoMediaId}:${scene.videoUrl}:${scene.duration}`).join('|')]);

  const handleAudioImport = async () => {
    if (!project?.id) return;
    setImportingAudio(true);
    try {
      const result = await importAudioFile(project.id);
      if (result) toast.success(`已导入音频: ${result.asset.name}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '音频导入失败');
    } finally {
      setImportingAudio(false);
    }
  };

  const handleSrtImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const parsed = parseSrt(await file.text());
      if (parsed.errors.length > 0) toast.warning(`字幕已导入，但有 ${parsed.errors.length} 个格式问题`);
      const subtitleErrors = validateSubtitles(parsed.cues, { audioDurationMs: timeline?.audioTrack?.durationMs || undefined });
      setSubtitles(parsed.cues);
      toast.success(`已导入 ${parsed.cues.length} 条字幕${subtitleErrors.length ? `，发现 ${subtitleErrors.length} 个校验问题` : ''}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'SRT 导入失败');
    }
  };

  if (!project) return <div className="flex h-full items-center justify-center text-sm text-muted-foreground">请先打开一个项目。</div>;

  return (
    <div className="h-full overflow-auto bg-background">
      <div className="mx-auto max-w-6xl space-y-6 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><p className="text-xs uppercase tracking-widest text-muted-foreground">AniFlow timeline</p><h1 className="mt-1 text-2xl font-semibold">时间线工作台</h1><p className="mt-2 text-sm text-muted-foreground">将导演分镜、音频和字幕组合成可校验、可导出的成片时间线。</p></div>
          <AudioWaveform className="h-8 w-8 text-primary" />
        </div>

        <div className="grid gap-4 md:grid-cols-4">
          <div className="border bg-card p-4"><div className="text-sm text-muted-foreground">分镜</div><div className="mt-2 text-2xl font-semibold">{scenes.length}</div></div>
          <div className="border bg-card p-4"><div className="text-sm text-muted-foreground">可用视频</div><div className="mt-2 text-2xl font-semibold">{shots.filter((shot) => shot.videoAssetId).length}</div></div>
          <div className="border bg-card p-4"><div className="text-sm text-muted-foreground">字幕</div><div className="mt-2 text-2xl font-semibold">{timeline?.subtitles.length ?? 0}</div></div>
          <div className="border bg-card p-4"><div className="text-sm text-muted-foreground">总时长</div><div className="mt-2 text-2xl font-semibold">{timeline ? `${(Math.max(...timeline.segments.map((s) => s.endMs), 0) / 1000).toFixed(1)}s` : '0s'}</div></div>
        </div>

        <section className="border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-medium">媒体与字幕</h2><p className="mt-1 text-sm text-muted-foreground">素材会归档到当前项目，字幕按 SRT 时间码解析。</p></div><div className="flex flex-wrap gap-2"><Button variant="outline" onClick={handleAudioImport} disabled={importingAudio}><FileAudio className="mr-2 h-4 w-4" />{importingAudio ? '导入中...' : '导入音频'}</Button><input ref={srtInputRef} type="file" accept=".srt,text/plain" className="hidden" onChange={handleSrtImport} /><Button variant="outline" onClick={() => srtInputRef.current?.click()}><FileText className="mr-2 h-4 w-4" />导入 SRT</Button></div></div>
          <Separator className="my-4" />
          <div className="grid gap-3 md:grid-cols-2"><div className="border p-3 text-sm"><div className="flex items-center gap-2 font-medium"><FileAudio className="h-4 w-4" /> 音频轨</div><p className="mt-2 text-muted-foreground">{timeline?.audioTrack ? `${timeline.audioTrack.localUri?.split('/').pop() ?? '已导入音频'} · ${(timeline.audioTrack.durationMs / 1000).toFixed(1)} 秒` : '尚未导入音频'}</p></div><div className="border p-3 text-sm"><div className="flex items-center gap-2 font-medium"><FileText className="h-4 w-4" /> 字幕轨</div><p className="mt-2 text-muted-foreground">{timeline?.subtitles.length ? `已载入 ${timeline.subtitles.length} 条字幕` : '尚未导入字幕'}</p></div></div>
        </section>

        <section className="border bg-card p-5"><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-medium">视频片段</h2><p className="mt-1 text-sm text-muted-foreground">已生成的视频会自动按导演分镜顺序排列，未生成的分镜会被保留在校验提示中。</p></div><Button variant="outline" onClick={() => { const errors = validate(); if (errors.length === 0) toast.success('时间线校验通过'); else toast.error(`发现 ${errors.length} 个时间线问题`); }}><CheckCircle2 className="mr-2 h-4 w-4" />校验时间线</Button></div><Separator className="my-4" />{!timeline?.segments.length ? <div className="py-8 text-center text-sm text-muted-foreground"><Video className="mx-auto mb-2 h-8 w-8" />还没有可用视频片段，请先在导演工作台生成视频。</div> : <div className="space-y-2">{timeline.segments.map((segment, index) => <div key={segment.id} className="flex flex-wrap items-center gap-3 border p-3"><span className="flex h-7 w-7 items-center justify-center bg-muted text-xs font-semibold">{index + 1}</span><div className="min-w-[180px] flex-1"><div className="text-sm font-medium">镜头 {segment.shotId}</div><div className="text-xs text-muted-foreground">{formatSrtTimestamp(segment.startMs)} - {formatSrtTimestamp(segment.endMs)}</div></div><Badge variant="outline">{segment.locked ? '已锁定' : '可编辑'}</Badge><span className="max-w-[260px] truncate text-xs text-muted-foreground">{segment.localUri}</span></div>)}</div>}{validationErrors.length > 0 && <div className="mt-4 border border-destructive/50 bg-destructive/5 p-3 text-sm text-destructive"><div className="flex items-center gap-2 font-medium"><RefreshCw className="h-4 w-4" />校验问题</div><ul className="mt-2 list-disc space-y-1 pl-5">{validationErrors.map((error, index) => <li key={`${error.message}-${index}`}>{error.message}</li>)}</ul></div>}</section>

        <section className="border bg-card p-5"><div className="mb-4 flex items-center gap-2"><FileText className="h-4 w-4" /><h2 className="font-medium">字幕列表</h2></div>{!timeline?.subtitles.length ? <p className="py-6 text-sm text-muted-foreground">导入 SRT 后，字幕 cue 会显示在这里。</p> : <div className="max-h-72 space-y-2 overflow-auto">{timeline.subtitles.map((cue) => <div key={cue.id} className="flex items-start gap-3 border p-3 text-sm"><span className="shrink-0 font-mono text-xs text-muted-foreground">{formatSrtTimestamp(cue.startMs)}</span><p className="min-w-0 flex-1 whitespace-pre-wrap">{cue.text}</p><Badge variant={cue.validationStatus === 'valid' ? 'outline' : 'destructive'}>{cue.validationStatus === 'valid' ? '有效' : cue.validationStatus}</Badge><Button size="icon" variant="ghost" onClick={() => removeSubtitle(cue.id)} aria-label="删除字幕"><Trash2 className="h-4 w-4" /></Button></div>)}</div>}</section>

        <section className="border bg-card p-5"><div className="mb-4"><h2 className="font-medium">导出成片</h2><p className="mt-1 text-sm text-muted-foreground">通过 FFmpeg 将视频片段、音频轨和字幕配置导出为最终视频。</p></div><TimelineExportButton /></section>
      </div>
    </div>
  );
}
