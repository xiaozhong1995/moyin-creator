# P0-0 AI 编剧、节拍、分镜与视频提示词重构

## 1. 决策与完成定义

状态：**P0 implementation-ready**。这是第一期的核心交付，解决：规则判断生硬、镜头普遍 3–4 秒、视频提示词简陋。正常路径不得调用 `generateShotsFromSceneContent()` 作为创作器；该函数只作为明确标记的 fallback。

完成定义：同一固定样例在 AI 规划模式下不再出现“对白/动作行数 = 镜头数”的必然关系；每镜都有叙事目的、动作过程、时长理由和三层提示词；用户批准前不修改 `script-store`。

## 2. Toonflow -> Moyin 能力映射

| Toonflow 来源 | 吸收内容 | Moyin 落点 |
|---|---|---|
| `src/agents/scriptAgent/index.ts` 的 skeleton/adaptation/script subagent | 先建故事结构再写场景，不把模型调用当单步文本续写 | `scene-understanding-service.ts`、`beat-planner.ts` |
| `src/agents/productionAgent/index.ts` 的 director/storyboard/table | 先导演意图，再镜头表和监督 | `shot-planner.ts`、`prompt-planner.ts`、`quality-reviewer.ts` |
| `data/skills/production_skills/storyboard_prompt_techniques.md` | 镜头语言和动态提示词指导 | P0-5 Skill `shot_planning`、`video_prompt_writing` |
| `productionAgent/tools.ts` | 工具调用、审批、产物写回意图 | P0-3 白名单工具；不用 Socket/数据库直写 |

## 3. Moyin 原功能改造表

| 文件/函数 | 决定 | 改造方式 |
|---|---|---|
| `src/lib/script/full-script-service.ts:generateEpisodeShots` | 修改 | 作为兼容 facade，读取 `StoryPlanningMode`；AI 模式调用 `planEpisodeShots`，legacy 模式保留原行为 |
| `generateShotsForEpisode` | 降级 | 重命名/标注为 `generateLegacyShotsForEpisode`，只在 AI 配置缺失、用户主动选择 fallback 或协议失败后调用 |
| `generateShotsFromSceneContent` | 保留 | 不删除；加 `generationMode=fallback`、warning 和测试，禁止被 AI 模式调用 |
| `calibrateEpisodeShots` / `calibrateSingleShot` | 修改 | AI 规划模式不自动二次校准；保留手动入口，后续改名为“镜头再规划/局部重写” |
| `src/types/script.ts:Shot` | 兼容扩展 | 增加协议文档中的可选 `planning` 引用，不替换现有字段 |
| `src/stores/script-store.ts:setShots/updateShot` | 保留接口，补原子语义 | 增加 `replaceEpisodeShots(projectId, episodeId, expectedProjectVersion, shots)`，版本不符拒绝写入 |
| `src/stores/director-store.ts:addScenesFromScript` | 修改映射 | 消费已批准 Shot 的 PromptBundle；保持 `SplitScene` 字段和媒体状态兼容 |
| `src/lib/generation/prompt-builder.ts:buildVideoPrompt` | 修改优先级 | 若 `videoPrompt` 来自 approved planning，作为动作正文；仅追加摄影档案、音频开关和供应商限制 |
| `src/components/panels/script/index.tsx` | 修改 UI | 增加模式选择、规划进度、预览/差异/批准；旧按钮保留为 legacy/refine |

## 4. 新文件与职责

```text
src/lib/story-planning/
  orchestration.ts          # planEpisodeShots/applyEpisodeShotPlan
  context-builder.ts        # 组装集、场景、角色、记忆、Skill 输入
  scene-understanding-service.ts
  beat-planner.ts
  shot-planner.ts
  prompt-planner.ts
  quality-reviewer.ts       # 确定性检查 + AI review 调用
  legacy-fallback.ts
  mapper.ts
  structured-call.ts
  contracts.ts              # 见 01 文档
  artifact-repository.ts
src/stores/story-planning-store.ts
```

公共接口：

```ts
planEpisodeShots(projectId: string, episodeIndex: number, options: PlanOptions): Promise<ShotPlanningRun>
applyEpisodeShotPlan(projectId: string, runId: string, approval: PlanApproval): Promise<Shot[]>
refineShotPlan(projectId: string, runId: string, scope: { sceneId?: string; plannedShotIds?: string[] }): Promise<ShotPlanningRun>
```

`ShotPlanningRun` 至少包含 `runId`、`taskId`、`projectVersion`、`stage`、各 Artifact ID、`previewShots`、`review`、`canApply`、`errors`。`apply` 只接受 `approved` 且 sourceHash 未变化的 run。

## 5. 执行顺序

```text
读取 project/scriptData/episodeRawScripts
  -> buildContext (截断原文前先按场景保留完整 sourceText)
  -> scene understanding（场景级，可并发）
  -> beat plan（场景级）
  -> shot plan（以 beat 为输入，按场景顺序）
  -> prompt bundle（每场 3-8 镜头一批）
  -> deterministicReview
  -> AI quality review（P0 可先由 quality Skill 调用）
  -> save artifacts + preview
  -> user approval
  -> mapper -> replaceEpisodeShots 原子写入
  -> 更新场景 viewpoints
```

整集 `shot.index` 在 mapper 阶段按场景和 `order` 重新编号；中途失败不会写半集。现有 AI 视角分析从 `generateEpisodeShots` 的自动写入链路移到 `applyEpisodeShotPlan` 成功之后，失败只标记 viewpoint warning，不回滚已批准的 Shot。

## 6. 输入和提示词实现

`context-builder` 输入：项目标题/类型/时代/世界观/主题、`seriesMeta`、角色原型和阶段变体、场景地点/时间/氛围/布景、集标题/大纲/关键事件、原始对白动作、相邻场景摘要、已确认记忆、摄影档案、目标媒介和 prompt language。原文保留 `sourceText`，上下文超限按场景边界和优先级裁剪，并记录 `contextTrimmed`。

每个 AI stage 使用独立 Skill 和固定输出协议。模型先输出中文结构，再生成中英文 PromptBundle；不得在 TS 里通过字符串模板把 `actionSummary` 直接拼成视频提示词。`videoPrompt` 必须有时间区间、动作动词、表演/情绪、摄像机变化或保持、音频；`durationReason` 说明对白语速、动作步骤、停顿、转场或视觉信息量。

时长代码规则：`1 <= duration <= 15`；超过 15 秒必须按动作阶段拆分，归一化层保留总时长并记录 `DURATION_SPLIT`；对白只用于检测明显不足，不按字符数覆盖 AI 值。默认建立镜头只有 fallback 才能为 3 秒。

## 7. 预览和写入

预览显示场景 -> 节拍 -> 镜头树、总时长、每镜 duration、首/尾状态、提示词三层文本、质量问题和与现有 Shot 的差异。批准记录 `approvedBy='user'`、时间、项目版本和可选备注。mapper 生成新 Shot ID，保留 `planning` 引用；`replaceEpisodeShots` 在一次 Zustand set 中替换指定 episode，原有其他集和媒体字段不受影响。

## 8. 错误、重试和回退

- API/network/429：交给 P0-4 task handler 按阶段重试，指数退避 2/4/8 秒，最多 3 次。
- JSON/schema 错误：`structured-call` 只做一次 repair；仍失败则任务 `failed`。
- 单场景失败：整集 AI plan 不能审批；用户可重跑场景或明确选择整集 legacy fallback。
- AI 未配置：提示用户并允许“规则 fallback”；结果中每个 Shot 的 `planning.generationMode='fallback'`。
- 项目在审批前被编辑：sourceHash/version mismatch，预览作废。
- 用户取消：取消信号传到 API/批处理，未批准产物可留存但不得写入 Shot。

## 9. 测试与验收

测试文件：`src/lib/story-planning/__tests__/`，另加 `full-script-service` facade 和 `director-store` 映射回归。固定夹具覆盖对白停顿、连续动作、多人对峙、转折、无对白环境、闪回和旧项目。

必须验证：节拍数量不等于原文行数；长对白不被压成 3–4 秒；每个 video prompt 有动作时间线；needsEndFrame 有尾帧；未知角色/越轴/来源缺失阻塞审批；AI 失败能显式 fallback；审批前 `script-store.shots` 不变化；批准只替换目标集；旧 Shot 无 planning 可正常打开。

## 10. 非目标

本 P0 不重写视频供应商 API、不引入后端、不实现向量记忆、不自动批量重算历史项目、不复制 Toonflow 无限画布。
