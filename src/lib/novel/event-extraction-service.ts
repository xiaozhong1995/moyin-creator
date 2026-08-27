import { nanoid } from 'nanoid';
import { storyArtifactRepository } from '@/lib/story-planning/orchestration';
import { canonicalHash } from '@/lib/story-planning/hash';
import { getMemoryContext } from '@/lib/memory/memory-context';
import { useNovelStore } from '@/stores/novel-store';
import { useNovelEventStore } from '@/stores/novel-event-store';
import { useTaskCenterStore } from '@/stores/task-center-store';
import { chunkChapter } from './event-chunker';
import { extractChunkEvents } from './event-extractor';
import { mergeChapterEvents } from './event-merger';

export interface ExtractChapterEventsOptions {
  taskId?: string;
  runId?: string;
  chunkIds?: string[];
  signal?: AbortSignal;
}

function cancelledError(): Error {
  return new DOMException('任务已取消', 'AbortError');
}

export async function extractChapterEvents(projectId: string, chapterId: string, taskIdOrOptions?: string | ExtractChapterEventsOptions) {
  const options = typeof taskIdOrOptions === 'string' ? { taskId: taskIdOrOptions } : taskIdOrOptions || {};
  const chapter = useNovelStore.getState().chapters[chapterId];
  if (!chapter || chapter.projectId !== projectId) throw new Error('章节不存在');
  const taskStore = useTaskCenterStore.getState();
  const inputHash = await canonicalHash(chapter.rawText);
  const activeTaskId = options.taskId || taskStore.enqueue({
    projectId, kind: 'chapter-events', inputHash, scope: { chapterId },
    stage: 'chunking', progress: { current: 0, total: 1, message: '准备提取事件' }, maxRetries: 3,
  });
  const task = taskStore.tasks[activeTaskId];
  if (!task || task.kind !== 'chapter-events' || task.scope.chapterId !== chapterId || task.inputHash !== inputHash) {
    throw new Error('事件提取任务与章节版本不匹配');
  }
  taskStore.setStatus(activeTaskId, 'running');
  const priorRun = Object.values(useNovelEventStore.getState().runs)
    .filter(run => run.chapterId === chapterId && run.sourceHash === chapter.sourceHash && run.status === 'partial')
    .sort((a, b) => b.runId.localeCompare(a.runId))[0];
  const runId = options.runId || priorRun?.runId || 'event_run_' + nanoid();
  const allChunks = chunkChapter(chapter.id, chapter.rawText);
  const retryChunkIds = options.chunkIds || priorRun?.failedChunkIds;
  const chunks = retryChunkIds?.length ? allChunks.filter(chunk => retryChunkIds.includes(chunk.id)) : allChunks;
  if (!chunks.length) throw new Error('没有可提取的事件分块');
  taskStore.setProgress(activeTaskId, { current: 0, total: chunks.length, message: '提取章节事件' }, 'extracting');
  const memory = getMemoryContext({ projectId, taskType: 'event', tokenBudget: 800 }).text;
  const extracted = [] as Awaited<ReturnType<typeof extractChunkEvents>>['events'];
  const artifactIds: string[] = [];
  const failedChunkIds: string[] = [];
  try {
    for (const [index, chunk] of chunks.entries()) {
      if (options.signal?.aborted) throw cancelledError();
      try {
        const result = await extractChunkEvents({ projectId, runId, taskId: activeTaskId, chunk, memory, signal: options.signal });
        if (options.signal?.aborted) throw cancelledError();
        await storyArtifactRepository.save(projectId, result.artifact, result.rawResponse);
        extracted.push(...result.events);
        artifactIds.push(result.artifactId);
        taskStore.addArtifacts(activeTaskId, [result.artifactId]);
        taskStore.setCheckpoint(activeTaskId, { stage: 'extracting', artifactIds: [result.artifactId], itemIds: [chunk.id] });
      } catch (error) {
        if (options.signal?.aborted) throw error;
        failedChunkIds.push(chunk.id);
        taskStore.appendEvent(activeTaskId, 'chunk-failed', { chunkId: chunk.id, message: error instanceof Error ? error.message : '事件提取失败' });
      }
      taskStore.setProgress(activeTaskId, { current: index + 1, total: chunks.length, message: `已完成分块 ${index + 1}/${chunks.length}` }, 'extracting');
    }
    const existingCandidates = Object.values(useNovelEventStore.getState().events)
      .filter(event => event.chapterId === chapterId && event.status === 'candidate');
    const events = mergeChapterEvents([...existingCandidates, ...extracted]);
    useNovelEventStore.getState().upsertEvents(events);
    const status = failedChunkIds.length ? 'partial' : 'completed';
    useNovelEventStore.getState().setRun({
      runId, chapterId, sourceHash: chapter.sourceHash, status,
      chunkIds: allChunks.map(chunk => chunk.id), eventIds: events.map(event => event.id), artifactIds,
      failedChunkIds,
    });
    if (failedChunkIds.length) {
      taskStore.setStatus(activeTaskId, 'failed', { code: 'EVENT_EXTRACTION_PARTIAL', message: `${failedChunkIds.length} 个分块提取失败`, retryable: true });
    } else {
      taskStore.setStatus(activeTaskId, 'completed');
    }
    return { taskId: activeTaskId, runId, events };
  } catch (error) {
    const cancelled = options.signal?.aborted || (error instanceof DOMException && error.name === 'AbortError');
    useNovelEventStore.getState().setRun({ runId, chapterId, sourceHash: chapter.sourceHash, status: cancelled ? 'cancelled' : 'failed', chunkIds: allChunks.map(chunk => chunk.id), eventIds: [], artifactIds, failedChunkIds });
    if (!cancelled) taskStore.setStatus(activeTaskId, 'failed', { code: 'EVENT_EXTRACTION_FAILED', message: error instanceof Error ? error.message : '事件提取失败', retryable: true });
    throw error;
  }
}
