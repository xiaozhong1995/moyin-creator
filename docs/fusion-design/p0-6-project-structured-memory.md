# P0-6 项目级结构化记忆

## 1. 决策

状态：P0 implementation-ready。吸收 Toonflow memory 的分层上下文思想，但 P0 只做结构化记录和确定性选择，不引入 ONNX、embedding 或向量数据库。Moyin 的 seriesMeta、角色库和场景库仍是业务事实源；Memory 是 AI 上下文索引和用户决策记录，不替代它们。

## 2. 文件与改造点

| 文件 | 改造 |
|---|---|
| 新建 src/types/project-memory.ts | MemoryRecord、MemoryConflict、Decision |
| 新建 src/stores/project-memory-store.ts | scoped CRUD、确认、拒绝、撤销 |
| 新建 src/lib/memory/memory-writer.ts | 用户/领域对象/AI candidate 写入 |
| 新建 src/lib/memory/memory-retriever.ts | 按任务和 scope 选择 |
| 新建 src/lib/memory/memory-context.ts | token 预算、注入文本和 refs |
| 修改 src/lib/story-planning/context-builder.ts | 注入 confirmed memory |
| 修改 src/lib/script/full-script-service.ts | 旧入口也能读取 memory |
| 修改角色/场景校准服务 | 用户确认结果同步 |
| 修改 src/components/panels/script | 候选/冲突查看和确认 |

## 3. 冻结数据

    type MemoryCategory = 'world'|'character'|'scene'|'visual'|'continuity'|'decision'|'event';
    type MemoryStatus = 'candidate'|'confirmed'|'rejected'|'archived'|'conflict';
    type MemoryScope = { projectId: string; episodeIndex?: number; sceneId?: string; characterId?: string };
    interface MemoryRecord {
      id: string; projectId: string; category: MemoryCategory; content: string;
      scope: MemoryScope; sourceRef: { type: string; id: string; field?: string };
      confidence: number; priority: number; status: MemoryStatus;
      validFrom?: number; validTo?: number; supersedesId?: string;
      createdAt: number; updatedAt: number; revision: number;
    }
    interface MemoryConflict { id: string; memoryIds: string[]; reason: string; status: 'open'|'resolved'; resolutionId?: string; }

同一内容 hash 去重；冲突不覆盖旧记录。只有 confirmed、未 archived、scope 匹配的记录能作为硬约束自动注入。

## 4. 写入、注入与原数据融合

来源分三类：用户明确确认和用户保存的角色/场景/seriesMeta -> confirmed；AI 推断 -> candidate。用户修改 Shot 只有显式“记为项目规则”才写入。所有 mutation 追加 before/after event；撤销创建反向 revision，不物理删除。

    getMemoryContext(input: {
      projectId: string; taskType: 'scene'|'beat'|'shot'|'prompt'|'event';
      episodeIndex?: number; sceneId?: string; characterIds?: string[]; tokenBudget: number;
    }): MemoryContext

选择顺序：项目 confirmed -> episode/scene/character scope -> priority 降序 -> 最近确认时间。context-builder 先读 seriesMeta、角色/场景，再叠加 Memory；业务对象和用户 confirmed decision 优先，AI candidate 只作为建议。超限裁剪并记录 injected/truncated IDs。旧项目无 memory 文件时返回空上下文。

## 5. UI、恢复、测试和边界

项目设置增加 AI 记忆面板：候选、确认、拒绝、冲突、source、编辑和撤销。文件损坏时保留坏文件 hash，加载最近有效 snapshot；注入失败降级为空并写 task warning。测试覆盖 scope、拒绝不注入、冲突、撤销、token 裁剪、损坏恢复和用户字段优先级。P0 不替代 seriesMeta/角色/场景库，不自动确认模型事实，不做向量索引、跨项目共享或远程记忆。

