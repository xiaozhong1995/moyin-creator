import { useState } from 'react';
import { Check, ChevronDown, Clock3, MessageSquareText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Textarea } from '@/components/ui/textarea';
import type { ShotPlanningRun } from '@/lib/story-planning/types';

interface ShotPlanPreviewDialogProps {
  open: boolean;
  run: ShotPlanningRun | null;
  existingShotCount: number;
  onOpenChange: (open: boolean) => void;
  onApprove: (note: string) => Promise<void>;
}

export function ShotPlanPreviewDialog({ open, run, existingShotCount, onOpenChange, onApprove }: ShotPlanPreviewDialogProps) {
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  if (!run) return null;

  const currentShots = run.previewShots;
  const totalDuration = currentShots.reduce((total, shot) => total + (shot.duration || 0), 0);
  const approve = async () => {
    setSubmitting(true);
    try {
      await onApprove(note.trim());
      setNote('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-6xl gap-3 p-5">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base"><MessageSquareText className="h-4 w-4" />AI 分镜规划预览</DialogTitle>
          <DialogDescription>
            {currentShots.length} 个镜头，{totalDuration.toFixed(1)} 秒。此预览未修改现有分镜。
          </DialogDescription>
        </DialogHeader>
        <ScrollArea className="max-h-[62vh] pr-2">
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground sm:grid-cols-4">
              <div className="border p-2"><span className="block">质量评分</span><b className="text-foreground">{run.review?.score ?? 0}</b></div>
              <div className="border p-2"><span className="block">质量问题</span><b className="text-foreground">{run.review?.issues.length ?? 0}</b></div>
              <div className="border p-2"><span className="block">现有镜头</span><b className="text-foreground">{existingShotCount}</b></div>
              <div className="border p-2"><span className="block">写入范围</span><b className="text-foreground">仅第 {run.episodeIndex} 集</b></div>
            </div>
            {run.review?.issues.map(issue => (
              <div key={`${issue.code}-${issue.plannedShotId || 'run'}`} className={issue.severity === 'error' ? 'border border-destructive/60 p-2 text-xs' : 'border p-2 text-xs'}>
                <b>{issue.severity.toUpperCase()} · {issue.code}</b><span className="ml-2">{issue.message}</span>
              </div>
            ))}
            {Object.entries(run.artifacts).map(([sceneId, artifacts], sceneIndex) => (
              <details key={sceneId} open className="border">
                <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm font-medium"><ChevronDown className="h-3 w-3" />场景 {sceneIndex + 1}</summary>
                <div className="border-t p-3">
                  <p className="mb-2 text-xs text-muted-foreground">{artifacts.understanding?.data.objective} {artifacts.understanding?.data.conflict && `· 冲突：${artifacts.understanding.data.conflict}`}</p>
                  <div className="mb-3 space-y-1 text-xs">
                    {(artifacts.beats?.data.beats || []).map(beat => <div key={beat.id}><b>{beat.order}. {beat.title}</b> · {beat.narrativeFunction} · {beat.durationEstimate}s · {beat.action}</div>)}
                  </div>
                  <div className="space-y-2">
                    {(artifacts.shots?.data.shots || []).map(shot => {
                      const prompt = artifacts.prompts?.data.bundles.find(bundle => bundle.plannedShotId === shot.id);
                      return <details key={shot.id} className="border bg-muted/20">
                        <summary className="flex cursor-pointer items-center gap-2 p-2 text-xs"><Clock3 className="h-3 w-3" />{shot.order}. {shot.duration}s · {shot.shotPurpose} · {shot.startState} {'->'} {shot.endState}</summary>
                        <div className="space-y-2 border-t p-2 text-xs">
                          <p><b>动作与镜头：</b>{shot.action} {shot.cameraMovement}</p>
                          {prompt?.promptSections.actionTimeline.length ? (
                            <div><b>动作时间线：</b><div className="mt-1 space-y-1">{prompt.promptSections.actionTimeline.map(phase => <p key={`${shot.id}-${phase.range}`}>{phase.range} · {phase.action}</p>)}</div></div>
                          ) : null}
                          <p><b>图像提示词：</b>{prompt?.imagePromptZh || '未生成'}</p>
                          <p><b>视频提示词：</b>{prompt?.videoPromptZh || '未生成'}</p>
                          {shot.needsEndFrame && <p><b>尾帧提示词：</b>{prompt?.endFramePromptZh || '缺失'}</p>}
                        </div>
                      </details>;
                    })}
                  </div>
                </div>
              </details>
            ))}
          </div>
        </ScrollArea>
        <Textarea value={note} onChange={event => setNote(event.target.value)} maxLength={500} placeholder="审批备注（可选）" className="min-h-[56px] text-sm" />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>保留预览</Button>
          <Button onClick={() => void approve()} disabled={!run.canApply || submitting}><Check className="h-4 w-4" />确认并替换本集分镜</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
