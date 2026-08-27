import { planEpisodeShots } from '@/lib/story-planning/orchestration';
import { extractChapterEvents } from '@/lib/novel/event-extraction-service';
import { registerTaskHandler } from './task-executor';
import { resumePersistentMediaTask } from './media-task-lifecycle';

let installed = false;

export function ensureDefaultTaskHandlers(): void {
  if (installed) return;
  registerTaskHandler('story-planning', async (task, signal) => {
    if (task.scope.episodeIndex == null) throw new Error('故事规划任务缺少目标集');
    await planEpisodeShots(task.projectId, task.scope.episodeIndex, undefined, { taskId: task.id, signal });
  });
  registerTaskHandler('chapter-events', async (task, signal) => {
    if (!task.scope.chapterId) throw new Error('章节事件任务缺少章节 ID');
    await extractChapterEvents(task.projectId, task.scope.chapterId, { taskId: task.id, signal });
  });
  registerTaskHandler('image', async (task, signal) => { await resumePersistentMediaTask(task.id, signal); });
  registerTaskHandler('video', async (task, signal) => { await resumePersistentMediaTask(task.id, signal); });
  installed = true;
}
