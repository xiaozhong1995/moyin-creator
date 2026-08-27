# P0-3 本地 Agent 工具调用框架

## 1. 决策

状态：P0 implementation-ready。吸收 Toonflow ProductionAgent 的工具意图和审批暂停；所有工具在 Electron renderer 的 Moyin domain service 内运行，禁止 Socket.IO、数据库直写、任意 JS 和任意文件/网络工具。

## 2. 文件与职责

    src/lib/agent/
      agent-runtime.ts          # session loop、tool call、approval、cancel
      agent-tool-registry.ts    # 注册、schema、权限
      agent-context.ts          # project/episode/scene scope
      agent-events.ts           # typed event union
      tools/read-tools.ts
      tools/planning-tools.ts
      tools/review-tools.ts
      tools/write-tools.ts

运行时依赖 callFeatureAPI、Skill loader、task center 和领域服务；不直接 import Zustand store 的写操作。

## 3. 冻结接口

    type ToolSideEffect = 'read'|'draft'|'write';
    interface AgentTool<I, O> {
      name: string; description: string; sideEffect: ToolSideEffect;
      inputSchema: ZodType<I>; outputSchema: ZodType<O>;
      execute(input: I, ctx: AgentContext): Promise<O>;
    }
    interface AgentContext {
      projectId: string; runId: string; taskId: string;
      scope: { episodeIndex?: number; sceneId?: string };
      projectVersion: number; signal: AbortSignal;
    }
    runAgent(input: AgentRunInput): Promise<AgentRunResult>;

Agent 事件：started、tool-called、tool-result、progress、approval-required、completed、failed、cancelled。每个调用保存 input/output hash、耗时、sideEffect 和错误。

## 4. 内置工具和真实改造

| 工具 | 行为 | 依赖的 Moyin API |
|---|---|---|
| read_episode_context | 读取剧本、原文、角色、场景、确认记忆 | script-store selectors + context-builder |
| plan_scene_beats | 生成节拍 Artifact | beat-planner |
| plan_scene_shots | 生成镜头 Artifact | shot-planner |
| write_prompt_bundles | 生成三层提示词 | prompt-planner |
| review_shot_plan | 确定性/AI review | quality-reviewer |
| preview_shot_changes | 返回与既有 Shot 的 diff | mapper.preview |
| apply_shot_plan | 检查审批和版本后原子写入 | mapper + script-store.replaceEpisodeShots |
| propose_memory_fact | 生成 candidate | memory-writer |

## 5. Runtime 流程

创建 run/task -> 读 context -> 模型选择工具 -> registry 校验 -> 执行并保存 event/artifact -> write 工具暂停 approval -> 恢复时重查 projectVersion -> apply 或拒绝。每轮最多 12 次工具调用、单工具 60 秒；达到上限任务 failed。工具结果只回传摘要和 artifact ID，避免大原文进入模型。

## 6. 与原功能融合

P0-0 orchestration 可直接调用 services；Agent Runtime 是未来统一入口，不能让 ScriptView 将模型原始 tool call dispatch 到 store。现有 generateEpisodeShots 通过 facade 选择 orchestration 或 legacy。图片/视频生成暂不强制迁移，继续使用既有生成队列。

## 7. 错误、安全和测试

未知工具返回 UNKNOWN_TOOL；schema 错误返回字段路径；版本变化、审批过期、lineage 错误拒绝写入。API key 只由 feature-router 读取。fake model 验证 read -> plan -> review -> approval -> write，以及取消、重复 apply、越权 scene 和无副作用失败。不做自主文件管理、任意代码、远程工具或自动批准。

