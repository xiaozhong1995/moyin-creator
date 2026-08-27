# P2-1 完整 Express 后端

状态：暂缓，架构级。

真实 Moyin 改造触点：Electron renderer 的 feature-router、task-center、artifact repository、project-storage；未来需替换为 API client，并在 electron/main 或独立服务处理密钥、任务和文件。进入条件是远程访问/多端/多人需求明确、数据协议稳定、完成 API versioning、限流、审计和迁移设计。当前用本地 Agent Runtime，不能先把本地 store 包一层 Express。

