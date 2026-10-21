# Moyin × Toonflow 融合设计文档索引

这组文档以 Moyin 为基准项目，吸收 Toonflow 的编剧 Agent、生产 Agent、Skill、任务和项目记忆能力。当前内容是实现前设计，不代表业务代码已经实现。

## 阅读顺序

1. [融合路线总设计](./00-fusion-roadmap.md)
2. [冻结数据结构与 AI 输出协议](./01-frozen-data-and-ai-protocol.md)
3. [P0-0 AI 编剧、节拍、分镜与视频提示词重构](./p0-0-ai-screenplay-shot-quality.md)
4. [P0-5 Skill 文件化提示词](./p0-5-skill-file-prompts.md)
5. [P0-4 本地任务中心](./p0-4-local-task-center.md)
6. [P0-3 本地 Agent 工具调用框架](./p0-3-local-agent-tool-runtime.md)
7. [P0-6 项目级结构化记忆](./p0-6-project-structured-memory.md)
8. [P0-1 小说与章节导入](./p0-1-novel-chapter-import.md)
9. [P0-2 章节事件提取](./p0-2-chapter-event-extraction.md)
10. P1/P2 架构边界和 Moyin 改造触点

## P0：优先实施

- [P0-0 AI 编剧、节拍、分镜与视频提示词重构](./p0-0-ai-screenplay-shot-quality.md)
- [P0-1 小说与章节导入](./p0-1-novel-chapter-import.md)
- [P0-2 章节事件提取](./p0-2-chapter-event-extraction.md)
- [P0-3 本地 Agent 工具调用框架](./p0-3-local-agent-tool-runtime.md)
- [P0-4 本地任务中心](./p0-4-local-task-center.md)
- [P0-5 Skill 文件化提示词](./p0-5-skill-file-prompts.md)
- [P0-6 项目级结构化记忆](./p0-6-project-structured-memory.md)

## P1：第二阶段

- [P1-1 Agent 监督与质量检查增强](./p1-1-agent-supervision-quality.md)
- [P1-2 项目数据查询](./p1-2-project-data-query.md)
- [P1-3 生成成本统计](./p1-3-generation-cost-statistics.md)
- [P1-4 可恢复批处理](./p1-4-resumable-batch-processing.md)
- [P1-5 供应商适配器系统](./p1-5-provider-adapters.md)
- [P1-6 多项目共享素材](./p1-6-shared-project-assets.md)
- [P1-7 成品质量审查与修正版生成](./p1-7-artifact-quality-review.md)（实现级，见文中「编号说明」）
- [P1-8 槽位级返工：item 绑定分镜行 + A/B 对比 + 版本快照](./p1-8-shot-slot-rework.md)（实现级，P1-4 的深化规格）
- [P1-9 分镜表格总览与批量操作（含全局提示词覆盖）](./p1-9-shot-table-overview.md)（实现级，含前置调查：网格/列表面板删除结论）
- [P1-10 返工闭环集成规格](./p1-10-rework-loop-integration.md)（实现级，P1-7/8/9 的衔接契约与端到端流程）
- [实施路线图与排期建议](./roadmap-implementation.md)（建议性：Phase 0–5、依赖图、风险、No-go、实施纪律）

## P2：暂缓评估

- [P2 总体暂缓边界](./p2-deferred-scope.md)
- [P2-1 完整 Express 后端](./p2-1-express-backend.md)
- [P2-2 JWT 登录与身份认证](./p2-2-jwt-authentication.md)
- [P2-3 Docker 与云部署](./p2-3-docker-cloud-deployment.md)
- [P2-4 多用户协作](./p2-4-multi-user-collaboration.md)
- [P2-5 任意 TypeScript 供应商脚本](./p2-5-user-typescript-provider-scripts.md)
- [P2-6 无限画布工作台](./p2-6-infinite-canvas.md)

## 本轮文档状态

- P0：实现级设计，包含文件、接口、数据、流程、迁移、错误和验收要求。
- P1/P2：架构级设计，补充真实 Moyin 改造触点，不作为立即实施规格。

## 状态约定

- `Draft`：方案已写入，等待评审和冻结。
- `Frozen`：数据结构、协议和范围已批准，不得无记录变更。
- `In progress`：正在实现。
- `Verified`：实现已通过对应验收。
