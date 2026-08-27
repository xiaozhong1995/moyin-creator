import { useMemo, useState } from 'react';
import { ListChecks, RotateCcw, X } from 'lucide-react';
import { useProjectStore } from '@/stores/project-store';
import { useTaskCenterStore } from '@/stores/task-center-store';
import { ensureDefaultTaskHandlers } from '@/lib/tasks/default-task-handlers';
import { cancelTask, resumeTask } from '@/lib/tasks/task-executor';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';

export function TaskCenterDialog() {
  const [open, setOpen] = useState(false);
  const projectId = useProjectStore(state => state.activeProjectId);
  const { tasks, events } = useTaskCenterStore();
  ensureDefaultTaskHandlers();
  const projectTasks = useMemo(() => Object.values(tasks)
    .filter(task => task.projectId === projectId)
    .sort((a, b) => b.updatedAt - a.updatedAt), [tasks, projectId]);
  const activeCount = projectTasks.filter(task => ['queued', 'running', 'paused', 'interrupted'].includes(task.status)).length;

  return (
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
  );
}
