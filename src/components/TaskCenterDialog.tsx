import { useMemo, useState } from 'react';
import { Eye, ListChecks, RotateCcw, X } from 'lucide-react';
import { toast } from 'sonner';
import { useProjectStore } from '@/stores/project-store';
import { useScriptStore } from '@/stores/script-store';
import { useStoryPlanningStore } from '@/stores/story-planning-store';
import { useTaskCenterStore } from '@/stores/task-center-store';
import { ensureDefaultTaskHandlers } from '@/lib/tasks/default-task-handlers';
import { cancelTask, resumeTask } from '@/lib/tasks/task-executor';
import { applyEpisodeShotPlan } from '@/lib/story-planning/orchestration';
import { findPendingPreviewRun } from '@/lib/story-planning/task-preview';
import type { ShotPlanningRun } from '@/lib/story-planning/types';
import { ShotPlanPreviewDialog } from '@/components/panels/script/shot-plan-preview-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';

export function TaskCenterDialog() {
  const [open, setOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewRun, setPreviewRun] = useState<ShotPlanningRun | null>(null);
  const projectId = useProjectStore(state => state.activeProjectId);
  const { tasks, events } = useTaskCenterStore();
  const storyPlanningRuns = useStoryPlanningStore(state => state.runs);
  const scriptProject = useScriptStore(state => projectId ? state.projects[projectId] : undefined);
  ensureDefaultTaskHandlers();
  const projectTasks = useMemo(() => Object.values(tasks)
    .filter(task => task.projectId === projectId)
    .sort((a, b) => b.updatedAt - a.updatedAt), [tasks, projectId]);
  const activeCount = projectTasks.filter(task => ['queued', 'running', 'paused', 'interrupted'].includes(task.status)).length;
  const getPendingPreview = (taskId: string) => projectId
    ? findPendingPreviewRun(Object.values(storyPlanningRuns), projectId, taskId)
    : undefined;

  const handleOpenPreview = (taskId: string) => {
    const run = getPendingPreview(taskId);
    if (!run) {
      toast.error('找不到可审批的分镜预览，可能已过期，请重新生成');
      return;
    }
    setPreviewRun(run);
    setPreviewOpen(true);
    setOpen(false);
  };

  const handleApprovePreview = async (note: string, qualityOverride = false) => {
    if (!previewRun || !projectId) return;
    try {
      const applied = await applyEpisodeShotPlan(projectId, previewRun.runId, {
        runId: previewRun.runId,
        approvedBy: 'user',
        approvedAt: Date.now(),
        projectVersion: previewRun.projectVersion,
        sourceHash: previewRun.sourceHash,
        note: note || undefined,
        // 质检未通过时由预览窗显式确认后透传，否则 applyEpisodeShotPlan 会拒绝写入
        qualityOverride: qualityOverride || undefined,
      });
      setPreviewRun(applied);
      setPreviewOpen(false);
      toast.success(`第 ${applied.episodeIndex} 集 AI 分镜已应用，共 ${applied.previewShots.length} 个镜头`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '应用 AI 分镜失败');
      throw error;
    }
  };

  const previewEpisodeId = previewRun && scriptProject
    ? scriptProject.scriptData?.episodes.find(episode => episode.index === previewRun.episodeIndex)?.id
    : undefined;
  const existingShotCount = previewEpisodeId
    ? scriptProject?.shots.filter(shot => shot.episodeId === previewEpisodeId).length || 0
    : 0;

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" className="h-7 w-7 text-zinc-300" title="本地任务中心">
          <ListChecks className="h-4 w-4" />
          {activeCount > 0 && <span className="absolute ml-4 -mt-4 min-w-3 rounded bg-primary px-1 text-[9px] text-primary-foreground">{activeCount}</span>}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>本地任务中心</DialogTitle>
          <DialogDescription>任务、阶段、检查点和失败原因均保存在当前项目本地。</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] space-y-2 overflow-y-auto">
          {projectTasks.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">当前项目没有任务</p>}
          {projectTasks.map(task => (
            <div key={task.id} className="flex items-center gap-3 border p-3 text-sm">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{task.kind}</span>
                  <span className="text-xs text-muted-foreground">{task.status}</span>
                </div>
                <p className="truncate text-xs text-muted-foreground">{task.stage || task.progress.message}</p>
                {task.error && <p className="mt-1 text-xs text-destructive">{task.error.message}</p>}
                <details className="mt-2 text-xs text-muted-foreground">
                  <summary className="cursor-pointer">事件与产物</summary>
                  <div className="mt-1 space-y-1">
                    {task.artifactIds.map(id => <p key={id} className="break-all">Artifact: {id}</p>)}
                    {events.filter(event => event.taskId === task.id).slice(-12).map(event => <p key={event.id}>{new Date(event.at).toLocaleTimeString()} · {event.type}</p>)}
                  </div>
                </details>
              </div>
              <span className="text-xs text-muted-foreground">{task.progress.current}/{task.progress.total}</span>
              {['paused', 'failed'].includes(task.status) && task.kind === 'story-planning' && getPendingPreview(task.id) && (
                <Button
                  size="icon"
                  variant="ghost"
                  title={task.status === 'paused' ? '查看并确认分镜预览' : '质量检查未通过，但仍可查看并强制应用'}
                  onClick={() => handleOpenPreview(task.id)}
                >
                  <Eye className="h-4 w-4" />
                </Button>
              )}
              {['failed', 'interrupted'].includes(task.status) && (
                <Button size="icon" variant="ghost" title="重新开始任务" onClick={() => void resumeTask(task.id)}>
                  <RotateCcw className="h-4 w-4" />
                </Button>
              )}
              {!['completed', 'failed', 'cancelled'].includes(task.status) && (
                <Button size="icon" variant="ghost" title="取消任务" onClick={() => cancelTask(task.id)}>
                  <X className="h-4 w-4" />
                </Button>
              )}
            </div>
          ))}
        </div>
      </DialogContent>
      </Dialog>

      <ShotPlanPreviewDialog
        open={previewOpen}
        run={previewRun}
        existingShotCount={existingShotCount}
        onOpenChange={setPreviewOpen}
        onApprove={handleApprovePreview}
      />
    </>
  );
}
