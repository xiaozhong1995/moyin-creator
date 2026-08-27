# P1-3 生成成本统计

状态：架构级。基于 P0 task/artifact 审计记录 token、模型、图片、视频、轮询和失败重试成本，形成项目与集级统计。

## Moyin integration touchpoints

| 现有位置 | 真实改造点 |
|---|---|
| src/lib/ai/feature-router.ts | 统一记录 provider/model/request token usage |
| src/lib/ai/batch-processor.ts | 记录批次和 item 级重试 |
| src/packages/ai-core/api/task-poller.ts | 记录视频提交、轮询次数和最终状态 |
| src/stores/task-center-store.ts | 扩展 UsageRecord 引用 taskId |
| 新建 src/lib/usage/cost-calculator.ts | 按供应商价格快照计算，不改生成结果 |
| 设置/项目面板 | 预算、估算和实际成本 |

P0 先保存可观测原始计数，P1 再配置价格表、币种和估算。没有供应商 usage 时标记 unknown，不猜成本；不做计费和支付。

