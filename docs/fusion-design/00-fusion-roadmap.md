# Moyin × Toonflow 融合路线总设计

## 1. 范围与落地原则

Moyin 继续作为基准产品：Electron + React + Zustand + 本地文件存储。Toonflow 只贡献 ScriptAgent/ProductionAgent 的分阶段创作、Skill 文件化、任务编排、结构化记忆和后续供应商抽象；不迁移 Express、SQLite、JWT、Docker、云部署、多人协作、任意 TypeScript 脚本或完整无限画布。

第一期交付目标是内容质量：正常分镜链路从“每行一个镜头”改成“整场理解 -> 节拍 -> 镜头 -> 三层提示词 -> 质量检查 -> 预览 -> 审批 -> 写入”。代码负责边界、校验、并发、持久化和回退，AI 负责叙事理解与创作判断。

## 2. 目标模块图

```text
ScriptView
  -> story-planning/orchestration.ts
      -> context-builder.ts (ScriptStore + Memory + Novel events)
      -> skill-loader.ts
      -> structured-call.ts (feature-router: script_analysis)
      -> scene-understanding / beat / shot / prompt / review services
      -> artifact-repository + task-center
  -> plan preview
  -> mapper.ts
      -> script-store.setShots()
      -> director-store.addScenesFromScript()
      -> viewpoint analysis (保留，但移到批准后)
```

## 3. 分阶段与真实改造点

| 阶段 | 交付 | Moyin 真实触点 | Toonflow 能力来源 |
|---|---|---|---|
| P0-0 | 编剧质量、节拍、分镜、动态提示词 | `full-script-service.ts`、`script-store.ts`、`director-store.ts`、`ScriptView`、`prompt-builder.ts` | ScriptAgent + ProductionAgent |
| P0-1 | 小说/章节导入 | 新 `novel-store`、ScriptView/输入入口、项目导出 | novel route/cleanNovel 思路 |
| P0-2 | 事件提取 | `feature-router`、batch processor、章节 UI | `generateEvents.ts` |
| P0-3 | 本地 Agent 工具 | 新 `src/lib/agent`，包装现有 store/service | ProductionAgent tools |
| P0-4 | 任务中心 | `TaskQueue`、`TaskPoller`、新 task store、任务抽屉 | Toonflow task persistence |
| P0-5 | Skill | `callFeatureAPI` 前的 loader，Electron 文件/设置 UI | `data/skills` |
| P0-6 | 结构化记忆 | `seriesMeta`、角色/场景数据、项目存储 | agent memory（不含向量） |

## 4. 依赖顺序

1. 先合入协议、`zod`、canonical hash、Artifact repository 的公共骨架。
2. P0-0 先支持已有剧本，使用 `script_analysis`，不增加新的 AI 配置项。
3. P0-5 提供 Skill 解析后，P0-0 将硬编码大提示词迁移为 Skill；旧提示词只保留版本化 legacy fallback。
4. P0-4 为 P0-0 的每次 run 提供持久化 checkpoint；P0-3 在其上提供工具调用和审批。
5. P0-6 接入上下文构建；P0-1/P0-2 的小说输入再进入同一上下文和事件协议。
6. P1 只在 P0 数据、任务和审计稳定后增加监督、查询、成本、断点批处理、适配器和共享素材。

## 5. 发布策略

`StoryPlanningMode = legacy | ai-plan | ai-plan-with-review`：已有项目默认 `legacy`，新建项目在配置完成后可选择 `ai-plan-with-review`。P0 验收前不自动替换已有集的镜头；每集生成先保存预览，用户批准后原子替换该集，失败则保持原数据不变。

## 6. P1/P2 边界

P1 文档只定义架构契约和 Moyin 改造触点，不提前实现。P2 保持平台边界说明，明确进入条件；在本地内容质量和成本可观测性未稳定前，不引入服务端身份、部署和协作复杂度。

## 7. 第一期开门标准

- 规则逐行生成只在 AI 不可用时显式 fallback。
- 每场先有 `SceneUnderstanding` 和 `StoryBeatPlan`，每个镜头有 `durationReason`。
- 时长不再默认 3–4 秒；对白、动作和节拍共同决定时长。
- 视频提示词有时间线、表演/状态变化、运镜和音频信息。
- 预览、审批、sourceHash、Artifact 引用和错误恢复可追踪。
- 旧项目、旧 `Shot`、旧导演字段仍可正常打开、编辑和生成。
