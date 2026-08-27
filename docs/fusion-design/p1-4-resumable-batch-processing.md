# P1-4 可恢复批处理

状态：架构级。P0 任务中心已有阶段 checkpoint；P1 扩展为 item 级、批次级可恢复，并支持选择性重跑。

## Moyin integration touchpoints

| 现有位置 | 真实改造点 |
|---|---|
| src/lib/ai/batch-processor.ts | 改为 item state、batch manifest 和 checkpoint |
| src/packages/ai-core/api/task-queue.ts | 支持优先级、限流和恢复时去重 |
| src/packages/ai-core/api/task-poller.ts | provider handle 与 item 绑定 |
| src/stores/task-center-store.ts | 保存 item 状态和输入 hash |
| P0-0/P0-2 handlers | 报告 item artifact，不重新覆盖成功项 |

恢复必须验证 sourceHash、Skill refs、模型配置和项目版本；不一致建立新 run。依赖 P0-4，不实现分布式队列和跨设备锁。

