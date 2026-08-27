# P1-1 Agent 监督与质量检查增强

状态：架构级。P0 的确定性 schema 检查和用户审批先稳定；P1 增加独立只读监督 Agent，不允许直接覆盖候选。

## Moyin integration touchpoints

| 现有位置 | 真实改造点 |
|---|---|
| src/lib/story-planning/quality-reviewer.ts | 抽出 deterministic review 与 supervision review 两层 |
| src/lib/agent/agent-runtime.ts | 增加 read-only supervisor profile 和超时 |
| src/components/panels/script | 集/场景问题列表、证据和修复 diff |
| src/stores/task-center-store.ts | supervision task、不可用状态和复检 |
| src/lib/generation/prompt-builder.ts | 接收 review 通过的 PromptBundle，不接受监督 Agent 直接字符串修改 |

监督范围包括事实覆盖、节拍闭合、节奏、角色/场景连续性、轴线、首尾帧和动态提示词。P1 才允许低风险 autoFix 产生可审批 patch；模型不可用标记 supervisionUnavailable，不等于通过。依赖 P0-0、P0-3、P0-4、P0-5、P0-6；不做全自动改稿。

