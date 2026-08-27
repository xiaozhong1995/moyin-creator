# P1-5 供应商适配器系统

状态：架构级。吸收 Toonflow vendor 的能力声明和统一调用概念，但不复制任意 TypeScript 供应商脚本。

## Moyin integration touchpoints

| 现有位置 | 真实改造点 |
|---|---|
| src/lib/ai/feature-router.ts | 从直接 platform 分支委托 ProviderAdapterRegistry |
| src/stores/api-config-store.ts | provider config 增加 capabilities、limits、pricingRef |
| src/packages/ai-core/api/task-poller.ts | 使用 adapter 的 submit/poll/normalize |
| 图片/视频生成 services | 映射统一 MediaGenerationRequest |
| 设置页 | 能力、时长、尺寸和认证配置 |

适配器是应用内受控 TypeScript 模块或声明式 HTTP 配置，必须有 schema、超时、错误分类、密钥隔离和测试向量。依赖 P0 protocol/task audit 和 P1 cost；不允许用户运行任意代码，不在 P1 引入后端。

