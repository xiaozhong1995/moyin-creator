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
  /** qualityOverride=true 表示用户已明确确认「跳过质量检查强制应用」 */
  onApprove: (note: string, qualityOverride?: boolean) => Promise<void>;
}

export function ShotPlanPreviewDialog({ open, run, existingShotCount, onOpenChange, onApprove }: ShotPlanPreviewDialogProps) {
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [overrideAcknowledged, setOverrideAcknowledged] = useState(false);
  if (!run) return null;

  const currentShots = run.previewShots;
  const totalDuration = currentShots.reduce((total, shot) => total + (shot.duration || 0), 0);
  const errorIssues = (run.review?.issues || []).filter(issue => issue.severity === 'error');
  const blockedShotCount = new Set(errorIssues.map(issue => issue.plannedShotId).filter(Boolean)).size;
  const qualityPassed = Boolean(run.canApply && run.review?.passed);
  // 草案模式（用户在面板上选了「AI 草案」）＝ 规划前就已知情，不需要再勾一次确认
  const draftMode = run.draftMode === true;
  const needsOverride = !qualityPassed && !draftMode;
  // 质量未通过时，必须由用户显式勾选确认才解锁写入 —— 但至少要留出这条出口，
  // 否则整轮规划既无法落地、也无从修正。
  const canSubmit = needsOverride ? (!submitting && overrideAcknowledged) : !submitting;
  const approve = async (qualityOverride: boolean) => {
    setSubmitting(true);
    try {
      await onApprove(note.trim(), qualityOverride);
      setNote('');
      setOverrideAcknowledged(false);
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
        {!qualityPassed && (
          draftMode ? (
            <div className="space-y-1 border border-amber-500/60 bg-amber-500/5 p-3 text-xs">
              <p className="font-medium text-amber-600">
                草案模式：已按你的选择跳过质量门禁（{errorIssues.length} 项 error，仅供知悉）。
              </p>
              <p className="text-muted-foreground">直接应用可能产生时间线不连续、缺尾帧提示词等问题，可在应用后逐条修改。</p>
            </div>
          ) : (
            <div className="space-y-2 border border-destructive/60 bg-destructive/5 p-3 text-xs">
              <p className="font-medium text-destructive">
                有 {blockedShotCount} / {currentShots.length} 个镜头未通过质量检查（共 {errorIssues.length} 项 error）。
              </p>
              <p className="text-muted-foreground">
                写入后其余镜头可正常使用，未通过的镜头会在分镜列表里标为「待修订」，可逐条人工修改 —— 不需要重跑整集。
              </p>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={overrideAcknowledged}
                  onChange={event => setOverrideAcknowledged(event.target.checked)}
                />
                <span>我已查看上述问题，确认写入（未通过的镜头标为待修订）</span>
              </label>
            </div>
          )
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>保留预览</Button>
          <Button
            onClick={() => void approve(needsOverride)}
            disabled={!canSubmit}
            variant={needsOverride ? 'destructive' : 'default'}
          >
            <Check className="h-4 w-4" />
            {needsOverride ? `确认并替换本集分镜（${blockedShotCount} 个待修订）` : '确认并替换本集分镜'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
