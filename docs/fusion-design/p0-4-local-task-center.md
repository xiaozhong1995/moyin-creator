# P0-4 本地任务中心

## 1. 决策

状态：P0 implementation-ready。扩展现有 src/packages/ai-core/api/task-queue.ts 的内存执行能力，增加项目级持久化快照和事件；复用 task-poller.ts 管理视频轮询，不复制 Toonflow 的服务端队列。

## 2. Moyin 改造点

| 文件 | 改造 |
|---|---|
| 新建 src/types/task-center.ts | GenerationTask、TaskEvent、checkpoint |
| 新建 src/stores/task-center-store.ts | scoped 快照、事件追加、审批 |
| 新建 src/lib/tasks/task-center.ts | enqueue/update/retry/cancel/recover |
| 新建 src/lib/tasks/task-handlers.ts | story planning/event extraction handler |
| 修改 src/packages/ai-core/api/task-queue.ts | 支持 taskId、AbortSignal、状态回调，保留 image/video |
| 修改 src/packages/ai-core/api/task-poller.ts | 将轮询状态映射到 task center，不改变供应商行为 |
| 修改任务抽屉组件 | 任务中心入口和恢复操作 |

## 3. 冻结数据

    type TaskKind = 'story-planning'|'chapter-events'|'agent-run'|'image'|'video';
    type TaskStatus = 'queued'|'running'|'paused'|'interrupted'|'completed'|'failed'|'cancelled';
    interface GenerationTask {
      id: string; projectId: string; kind: TaskKind; status: TaskStatus;
      inputHash: string; scope: { episodeIndex?: number; sceneId?: string };
      stage?: string; progress: { current: number; total: number; message: string };
      retryCount: number; maxRetries: number;
      checkpoint?: { stage: string; artifactIds: string[]; itemIds: string[] };
      artifactIds: string[]; error?: { code: string; message: string; retryable: boolean };
      createdAt: number; updatedAt: number; startedAt?: number; finishedAt?: number;
    }
    interface TaskEvent { id: string; taskId: string; type: string; at: number; payload: Record<string, unknown>; }

persist store 只留任务快照和最近 500 条事件；大响应由 Artifact repository 保存；事件 payload 脱敏，不存 API key。

## 4. 状态、恢复与调度

    queued -> running -> completed
                       -> failed
                       -> paused (approval)
    running --应用退出--> interrupted
    interrupted --用户恢复--> queued
    任何非终态 --用户取消--> cancelled

启动扫描当前项目，将 running 标为 interrupted；带 provider remote handle 的视频交给现有 poller，否则文本任务从 checkpoint stage 重跑。幂等键为 projectId + kind + inputHash + scope；输入 hash 变更必须新建 task。全局、feature、provider 并发取最小值，story planning 不占 image/video slot。

## 5. 错误与 UI

429/timeout/network 退避 2/4/8 秒；schema、权限、参数错误立即失败；取消不自动重试。任务抽屉显示阶段、进度、重试、取消、恢复、原始响应和对象链接；部分章节按 item 展示。测试模拟重启、失败、取消竞态、重复 enqueue、checkpoint 损坏和旧媒体任务回归。不做跨设备队列、服务端 worker、分布式锁和 P1 item 级断点。

