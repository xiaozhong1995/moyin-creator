import { useState } from 'react';
import { Check, ChevronDown, Clock3, Loader2, MessageSquareText, RefreshCw, Sparkles, Wand2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Textarea } from '@/components/ui/textarea';
import { PLANNING_PRESET_LABELS } from '@/lib/story-planning/profile';
import type { ShotPlanningRun } from '@/lib/story-planning/types';

interface ShotPlanPreviewDialogProps {
  open: boolean;
  run: ShotPlanningRun | null;
  existingShotCount: number;
  onOpenChange: (open: boolean) => void;
  /** qualityOverride=true 表示用户已明确确认「跳过质量检查强制应用」 */
  onApprove: (note: string, qualityOverride?: boolean) => Promise<void>;
  /** 两段式第二步：确认分镜骨架后并发扩写提示词 */
  onExpandPrompts?: () => Promise<void>;
  /** 单场重拆（几秒钟只重跑本场） */
  onRefineScene?: (sceneId: string, directorNote?: string) => Promise<void>;
  /** 单镜带意见重修提示词 */
  onRefineShot?: (sceneId: string, plannedShotId: string, instruction: string) => Promise<void>;
}

export function ShotPlanPreviewDialog({
  open,
  run,
  existingShotCount,
  onOpenChange,
  onApprove,
  onExpandPrompts,
  onRefineScene,
  onRefineShot,
}: ShotPlanPreviewDialogProps) {
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [expandingPrompts, setExpandingPrompts] = useState(false);
  const [refiningTarget, setRefiningTarget] = useState<string | null>(null);
  const [sceneNotes, setSceneNotes] = useState<Record<string, string>>({});
  const [shotNotes, setShotNotes] = useState<Record<string, string>>({});
  const [overrideAcknowledged, setOverrideAcknowledged] = useState(false);
  if (!run) return null;

  const isShotsReadyOnly = run.stage === 'shots_ready';
  const currentShots = run.previewShots;
  const totalDuration = currentShots.reduce((total, shot) => total + (shot.duration || 0), 0);
  const errorIssues = (run.review?.issues || []).filter(issue => issue.severity === 'error');
  const blockedShotCount = new Set(errorIssues.map(issue => issue.plannedShotId).filter(Boolean)).size;
  const qualityPassed = Boolean(run.canApply && run.review?.passed);
  const draftMode = run.draftMode === true;
  const needsOverride = !isShotsReadyOnly && !qualityPassed && !draftMode;
  const busy = submitting || expandingPrompts || refiningTarget !== null;
  const canSubmit = !isShotsReadyOnly && (needsOverride ? (!busy && overrideAcknowledged) : !busy);
  const elapsedLabel = run.metrics?.elapsedMs ? `${(run.metrics.elapsedMs / 1000).toFixed(1)}s` : '—';
  const presetLabel = run.metrics?.preset ? (PLANNING_PRESET_LABELS[run.metrics.preset]?.label || run.metrics.preset) : '标准';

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

  const handleExpand = async () => {
    if (!onExpandPrompts) return;
    setExpandingPrompts(true);
    try {
      await onExpandPrompts();
    } finally {
      setExpandingPrompts(false);
    }
  };

  const handleRefineSceneClick = async (sceneId: string) => {
    if (!onRefineScene) return;
    setRefiningTarget(`scene:${sceneId}`);
    try {
      await onRefineScene(sceneId, sceneNotes[sceneId]?.trim() || undefined);
    } finally {
      setRefiningTarget(null);
    }
  };

  const handleRefineShotClick = async (sceneId: string, plannedShotId: string) => {
    if (!onRefineShot) return;
    const instruction = (shotNotes[plannedShotId] || '').trim();
    if (!instruction) return;
    setRefiningTarget(`shot:${plannedShotId}`);
    try {
      await onRefineShot(sceneId, plannedShotId, instruction);
      setShotNotes(prev => ({ ...prev, [plannedShotId]: '' }));
    } finally {
      setRefiningTarget(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-6xl gap-3 p-5">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <MessageSquareText className="h-4 w-4" />
            {isShotsReadyOnly ? 'AI 分镜骨架预览（两段式 · 第 1 步）' : 'AI 分镜规划预览'}
          </DialogTitle>
          <DialogDescription>
            {currentShots.length} 个镜头，{totalDuration.toFixed(1)} 秒 · 档位：{presetLabel} · 耗时：{elapsedLabel}。
            {isShotsReadyOnly
              ? ' 确认结构或单场重拆后，点击下方按钮一键并发生成全部提示词。'
              : ' 可随时单场重拆或单镜带意见局部重修，确认后再写入正式分镜。'}
          </DialogDescription>
        </DialogHeader>
        <ScrollArea className="max-h-[62vh] pr-2">
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground sm:grid-cols-5">
              <div className="border p-2"><span className="block">本次耗时</span><b className="text-foreground">{elapsedLabel}</b></div>
              <div className="border p-2"><span className="block">质量评分</span><b className="text-foreground">{isShotsReadyOnly ? '待扩写提示词' : (run.review?.score ?? 0)}</b></div>
              <div className="border p-2"><span className="block">质量问题</span><b className="text-foreground">{run.review?.issues.length ?? 0}</b></div>
              <div className="border p-2"><span className="block">现有镜头</span><b className="text-foreground">{existingShotCount}</b></div>
              <div className="border p-2"><span className="block">写入范围</span><b className="text-foreground">仅第 {run.episodeIndex} 集</b></div>
            </div>
            {run.review?.issues.map((issue, idx) => (
              <div key={`${issue.code}-${issue.plannedShotId || 'run'}-${idx}`} className={issue.severity === 'error' ? 'border border-destructive/60 p-2 text-xs' : 'border p-2 text-xs'}>
                <b>{issue.severity.toUpperCase()} · {issue.code}</b>
                {issue.plannedShotId && <span className="ml-1.5 text-muted-foreground">[{issue.plannedShotId}]</span>}
                <span className="ml-2">{issue.message}</span>
              </div>
            ))}
            {Object.entries(run.artifacts).map(([sceneId, artifacts], sceneIndex) => {
              const isRefiningThisScene = refiningTarget === `scene:${sceneId}`;
              return (
                <details key={sceneId} open className="border">
                  <summary className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-sm font-medium">
                    <span className="flex items-center gap-2">
                      <ChevronDown className="h-3 w-3" />
                      场景 {sceneIndex + 1}（{artifacts.shots?.data.shots.length ?? 0} 镜）
                    </span>
                    {onRefineScene && (
                      <div className="flex items-center gap-1.5" onClick={e => e.stopPropagation()}>
                        <input
                          type="text"
                          value={sceneNotes[sceneId] || ''}
                          onChange={e => setSceneNotes(prev => ({ ...prev, [sceneId]: e.target.value }))}
                          placeholder="本场重拆意见（可选，如：压成3镜）"
                          className="h-6 w-48 rounded border bg-background px-2 text-[11px] font-normal"
                          disabled={busy}
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-6 px-2 text-[11px]"
                          disabled={busy}
                          onClick={() => void handleRefineSceneClick(sceneId)}
                        >
                          {isRefiningThisScene ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <RefreshCw className="mr-1 h-3 w-3" />}
                          重拆本场
                        </Button>
                      </div>
                    )}
                  </summary>
                  <div className="border-t p-3">
                    <p className="mb-2 text-xs text-muted-foreground">
                      {artifacts.understanding?.data.objective}
                      {artifacts.understanding?.data.conflict && ` · 冲突：${artifacts.understanding.data.conflict}`}
                    </p>
                    <div className="space-y-2">
                      {(artifacts.shots?.data.shots || []).map(shot => {
                        const prompt = artifacts.prompts?.data.bundles.find(bundle => bundle.plannedShotId === shot.id);
                        const shotIssues = (artifacts.review?.data.issues || []).filter(i => i.plannedShotId === shot.id);
                        const hasErr = shotIssues.some(i => i.severity === 'error');
                        const isRefiningThisShot = refiningTarget === `shot:${shot.id}`;
                        return (
                          <details key={shot.id} className={`border bg-muted/20 ${hasErr ? 'border-destructive/60' : ''}`}>
                            <summary className="flex cursor-pointer items-center justify-between gap-2 p-2 text-xs">
                              <span className="flex items-center gap-2">
                                <Clock3 className="h-3 w-3 shrink-0" />
                                <span>{shot.order}. {shot.duration}s · {shot.shotSize} · {shot.shotPurpose} · {shot.startState} {'->'} {shot.endState}</span>
                              </span>
                              {hasErr && <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] font-medium text-destructive">待修订</span>}
                            </summary>
                            <div className="space-y-2 border-t p-2 text-xs">
                              <p><b>动作与镜头：</b>{shot.action}（{shot.cameraMovement} / {shot.cameraAngle}）</p>
                              {shot.dialogue && <p><b>对白：</b>「{shot.dialogue}」</p>}
                              {prompt?.promptSections.actionTimeline.length ? (
                                <div>
                                  <b>动作时间线：</b>
                                  <div className="mt-1 space-y-1">
                                    {prompt.promptSections.actionTimeline.map(phase => (
                                      <p key={`${shot.id}-${phase.range}`}>{phase.range} · {phase.action}</p>
                                    ))}
                                  </div>
                                </div>
                              ) : null}
                              {!isShotsReadyOnly && (
                                <>
                                  <p><b>首帧提示词：</b>{prompt?.imagePromptZh || prompt?.imagePrompt || '未生成'}</p>
                                  <p><b>视频提示词：</b>{prompt?.videoPromptZh || prompt?.videoPrompt || '未生成'}</p>
                                  {shot.needsEndFrame && <p><b>尾帧提示词：</b>{prompt?.endFramePromptZh || prompt?.endFramePrompt || '缺失'}</p>}
                                </>
                              )}
                              {onRefineShot && !isShotsReadyOnly && (
                                <div className="flex items-center gap-1.5 border-t pt-2">
                                  <input
                                    type="text"
                                    value={shotNotes[shot.id] || ''}
                                    onChange={e => setShotNotes(prev => ({ ...prev, [shot.id]: e.target.value }))}
                                    placeholder="输入单镜修改意见（如：改成低角度逆光特写，强化拔剑瞬间）"
                                    className="h-7 flex-1 rounded border bg-background px-2 text-xs"
                                    disabled={busy}
                                  />
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    className="h-7 px-2.5 text-xs"
                                    disabled={busy || !(shotNotes[shot.id] || '').trim()}
                                    onClick={() => void handleRefineShotClick(sceneId, shot.id)}
                                  >
                                    {isRefiningThisShot ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Wand2 className="mr-1 h-3 w-3" />}
                                    局部重修此镜
                                  </Button>
                                </div>
                              )}
                            </div>
                          </details>
                        );
                      })}
                    </div>
                  </div>
                </details>
              );
            })}
          </div>
        </ScrollArea>

        {!isShotsReadyOnly && (
          <Textarea value={note} onChange={event => setNote(event.target.value)} maxLength={500} placeholder="审批备注（可选）" className="min-h-[52px] text-sm" />
        )}

        {!isShotsReadyOnly && !qualityPassed && (
          draftMode ? (
            <div className="space-y-1 border border-amber-500/60 bg-amber-500/5 p-3 text-xs">
              <p className="font-medium text-amber-600">
                草案模式：已按你的选择跳过质量门禁（{errorIssues.length} 项 error，仅供知悉）。
              </p>
              <p className="text-muted-foreground">直接应用可能产生时间线不连续、缺尾帧提示词等问题，也可直接在上方点「局部重修此镜」。</p>
            </div>
          ) : (
            <div className="space-y-2 border border-destructive/60 bg-destructive/5 p-3 text-xs">
              <p className="font-medium text-destructive">
                有 {blockedShotCount} / {currentShots.length} 个镜头未通过质量检查（共 {errorIssues.length} 项 error）。
              </p>
              <p className="text-muted-foreground">
                你可以直接展开标红镜头点击「局部重修此镜」，或勾选下方确认写入（未通过镜头标为待修订）。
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
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>保留预览</Button>
          {isShotsReadyOnly ? (
            <Button onClick={() => void handleExpand()} disabled={busy || !onExpandPrompts}>
              {expandingPrompts ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Sparkles className="mr-1.5 h-4 w-4" />}
              {expandingPrompts ? '并发生成提示词中…' : '确认分镜表，并发生成提示词'}
            </Button>
          ) : (
            <Button
              onClick={() => void approve(needsOverride)}
              disabled={!canSubmit}
              variant={needsOverride ? 'destructive' : 'default'}
            >
              <Check className="h-4 w-4" />
              {needsOverride ? `确认并替换本集分镜（${blockedShotCount} 个待修订）` : '确认并替换本集分镜'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
