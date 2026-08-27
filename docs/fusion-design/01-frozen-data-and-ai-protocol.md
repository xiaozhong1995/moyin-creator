# 冻结数据结构与 AI 输出协议

## 1. 冻结决定

- 状态：**Frozen v1（实现前不得改变字段语义）**
- 协议名：`moyin.story-planning.v1`
- 适用范围：P0-0、P0-1、P0-2、P0-3、P0-4、P0-5、P0-6。
- 实施依赖：新增运行时依赖 `zod`；不得以 `as any` 或“模型看起来像 JSON”绕过校验。
- 兼容原则：既有 `Shot`、`SplitScene`、`ScriptData` 的字段不改名、不删除。新信息放在可选扩展字段和独立规划产物中。

AI 只产出候选 Artifact；只有经过 schema、确定性规则和用户审批的候选，才可映射进 Moyin 的业务数据。UI 永远消费已校验 Artifact 或业务对象，不能直接渲染模型原始响应。

```text
原文 / 章节
  -> scene-understanding -> story-beat-plan -> shot-plan -> prompt-bundle
  -> quality-review -> 预览 -> 用户批准 -> Shot / SplitScene
```

## 2. 代码归属与存储布局

| 责任 | 实现位置 | 持久化位置 |
|---|---|---|
| 协议 type、Zod schema、解析 | `src/lib/story-planning/contracts.ts` | 无 |
| Artifact 读写、索引、版本迁移 | `src/lib/story-planning/artifact-repository.ts` | `_p/{projectId}/story-artifacts.json` |
| 规划运行状态、预览、模式 | `src/stores/story-planning-store.ts` | `_p/{projectId}/story-planning.json` |
| 可恢复任务和审计事件 | `src/stores/task-center-store.ts` | `_p/{projectId}/task-center.json` |
| 用户确认的长期事实 | `src/stores/project-memory-store.ts` | `_p/{projectId}/project-memory.json` |

文件存储由现有 `createProjectScopedStorage()` 路由；不要在 `script-store` 中塞入原始模型响应。`story-artifacts.json` 仅保存轻量索引和经压缩的响应文本；单个 `rawResponse` 超过 256 KB 时单独写为 `_p/{projectId}/artifacts/{artifactId}.json`，索引只存路径、SHA-256 和大小。

## 3. 通用信封

模型必须返回单个 JSON 对象，外层不允许 Markdown code fence 或说明文字：

```ts
export const STORY_PROTOCOL_VERSION = 'moyin.story-planning.v1' as const;

export type ArtifactStatus = 'draft' | 'validated' | 'warning' | 'blocked' | 'approved' | 'superseded';
export type ArtifactType = 'scene-understanding' | 'story-beat-plan' | 'shot-plan' | 'prompt-bundle' | 'quality-review' | 'chapter-event-plan';

export interface ArtifactMeta {
  schemaVersion: typeof STORY_PROTOCOL_VERSION;
  artifactId: string;                 // art_<uuid>
  artifactType: ArtifactType;
  runId: string;
  taskId: string;
  projectId: string;
  episodeIndex?: number;
  sceneId?: string;
  parentArtifactIds: string[];
  sourceHash: string;                 // canonical JSON SHA-256
  skillRefs: Array<{ id: string; version: string; contentHash: string }>;
  model: { feature: 'script_analysis'; providerId: string; modelId: string };
  createdAt: number;
}

export interface ArtifactEnvelope<T> {
  meta: ArtifactMeta;
  status: ArtifactStatus;
  data: T;
  warnings: Array<{ code: string; message: string; sourceText?: string }>;
}
```

`artifactId`、`runId`、`taskId`、`projectId`、`sourceHash` 和 `skillRefs` 由本地程序构造并传入模型。模型返回的元数据只视为回显值：如果与本地值不一致，记录 `MODEL_METADATA_NORMALIZED`，并以本地元数据覆盖后继续校验；本地任务/审批使用的 `sourceHash` 仍必须与当前项目内容一致。

`contracts.ts` 导出每种 `z.object()`、`ArtifactEnvelopeSchema`、`parseArtifactResponse()`、`validateArtifactLineage()`。`structured-output.ts` 负责“提取 JSON -> 一次 JSON 修复调用 -> Zod parse”；两次仍失败即任务失败，不从自然语言猜字段。

## 4. 领域 Artifact

### 4.1 场景理解

```ts
export interface SceneUnderstanding {
  objective: string;
  conflict: string;
  emotionalStart: string;
  emotionalEnd: string;
  settingFacts: Array<{ value: string; sourceText: string }>;
  keyEvents: Array<{ id: string; description: string; sourceText: string }>;
  props: Array<{ name: string; startState: string; endState: string; sourceText: string }>;
  characters: Array<{ characterId?: string; name: string; startState: string; endState: string; sourceText: string }>;
  continuityNotes: string[];
}
export type SceneUnderstandingArtifact = ArtifactEnvelope<SceneUnderstanding>;
```

每项事实必须能在 `sourceText` 中逐字或语义明确地找到；找不到只可写 `warnings`，不能变成 `settingFacts`。

### 4.2 节拍规划

```ts
export type NarrativeFunction = 'setup' | 'development' | 'escalation' | 'turn' | 'climax' | 'aftermath' | 'transition';

export interface StoryBeat {
  id: string;                 // beat_<sceneId>_<ordinal>
  order: number;              // 从 1 连续
  title: string;
  sourceText: string;
  narrativeFunction: NarrativeFunction;
  action: string;
  emotionalChange: string;
  mustShow: string[];
  optionalShow: string[];
  durationEstimate: number;   // 正数秒，允许一位小数
  durationReason: string;
  shotCountEstimate: { min: number; max: number };
}
export interface StoryBeatPlan { totalDurationEstimate: number; beats: StoryBeat[] }
```

节拍不能等同于一行对白/动作。连续对白、同一动作过程或同一叙事目的可归为一个节拍；新节拍至少要有叙事目的、视觉事实或情绪状态之一的改变。

### 4.3 镜头计划

```ts
export interface PlannedShot {
  id: string;                 // plan-shot_<beatId>_<ordinal>，不是 Moyin Shot.id
  order: number;
  beatId: string;
  sourceText: string;
  narrativeFunction: NarrativeFunction;
  shotPurpose: string;
  action: string;
  visualDescription: string;
  shotSize: string;
  cameraAngle: string;
  cameraPosition: string;
  cameraMovement: string;
  movementSpeed: 'static' | 'slow' | 'normal' | 'fast' | 'whip';
  characterBlocking: string;
  visualFocus: string;
  rhythm: string;
  dialogue?: string;
  ambientSound?: string;
  soundEffect?: string;
  duration: number;           // [1, 15]；超过 15 秒必须拆分为多个镜头
  durationReason: string;
  durationSource: 'ai' | 'user' | 'fallback';
  startState: string;
  endState: string;
  needsEndFrame: boolean;
  continuity: { axis: string; screenSide: Record<string, 'left' | 'center' | 'right' | 'foreground' | 'background'>; previousShotId?: string };
}
export interface ShotPlan { totalDuration: number; shots: PlannedShot[] }
```

确定性规则：`order` 连续、每个 `beatId` 存在、`totalDuration` 与镜头和误差不超过 0.1 秒、`durationReason` 非空、相邻镜头引用只可指向前一 `order`。不把镜头强压成 3–4 秒；单镜头硬上限为 15 秒，模型意外返回超长镜头时由归一化层按动作阶段拆分，并记录 `DURATION_SPLIT`。

### 4.4 三层提示词

```ts
export interface PromptBundle {
  plannedShotId: string;
  imagePromptZh: string;
  imagePrompt: string;
  videoPromptZh: string;
  videoPrompt: string;
  endFramePromptZh?: string;
  endFramePrompt?: string;
  promptSections: {
    actionTimeline: Array<{ range: string; action: string }>;
    characterPerformance: string;
    objectChanges: string;
    camera: string;
    audio: string;
  };
  promptQuality: { dynamicVerbCount: number; hasCameraMotion: boolean; hasStateTransition: boolean; hasAudio: boolean };
}
export interface PromptBundleSet { bundles: PromptBundle[] }
```

`videoPrompt*` 描述从 `startState` 到 `endState` 的动态过程，`actionTimeline` 至少包含一个时间区间。若 `needsEndFrame=true`，两种语言的尾帧提示词都必填。静态镜头也必须写明人物微表演、镜头保持或环境变化；不得用“电影感、高清”替代动作。

### 4.5 质量复核

```ts
export interface QualityIssue {
  code: string;
  severity: 'info' | 'warning' | 'error';
  artifactId?: string;
  plannedShotId?: string;
  field?: string;
  message: string;
  evidence?: string;
  suggestedFix?: string;
}
export interface QualityReview {
  passed: boolean;            // 没有 error 才能 true
  score: number;              // 0..100
  issues: QualityIssue[];
  autoFixes: Array<{ plannedShotId: string; field: string; before: unknown; after: unknown; reason: string }>;
}
```

AI 可提出 `autoFixes`，但 P0 一律不自动应用。来源覆盖、未知角色、镜头顺序、无动态视频提示词、轴线冲突和 protocol 失败是 `error`；时长/节奏偏好是 `warning`。

## 5. 写入既有 Moyin 数据的冻结映射

在 `src/types/script.ts` 的 `Shot` 尾部追加可选字段，原有项目无需迁移：

```ts
export interface ShotPlanningRef {
  runId: string;
  plannedShotId: string;
  promptArtifactId: string;
  reviewArtifactId: string;
  sourceHash: string;
  generationMode: 'ai-plan' | 'fallback';
  reviewStatus: 'unreviewed' | 'passed' | 'warning' | 'blocked';
  appliedAt: number;
}
// Shot: planning?: ShotPlanningRef
```

| Artifact 字段 | 既有 `Shot` 字段 |
|---|---|
| `action`、`visualDescription`、`dialogue` | `actionSummary`、`visualDescription`、`dialogue` |
| 景别、机位、运镜、节奏、叙事字段 | 同名 `Shot` 字段 |
| `duration` | `duration`，不做字符数覆写 |
| 中英文三层提示词 | `imagePrompt*`、`videoPrompt*`、`endFramePrompt*` |
| 连续性 | `continuityRef`，不能表达的轴线字段保留 Artifact |

`src/lib/story-planning/mapper.ts` 是唯一允许把 Artifact 转为 `Shot[]` 的模块。`director-store.ts:addScenesFromScript()` 继续消费已批准的三层提示词；`prompt-builder.ts` 只追加摄影档案/供应商约束，不能替换 AI 动作时间线。

## 6. 版本、审批与迁移

- 旧 `Shot` 缺少 `planning`：视为 legacy，仍可编辑和生成。
- 首次启用 P0 不批量重算旧镜头；用户在集级“重新规划”并批准后才替换该集镜头。
- 一个 run 只能映射一次。再次规划创建新 `runId`，旧 Artifact 标为 `superseded`，不删除审计。
- 审批前项目版本变化（脚本、角色、场景、Skill）比较 `sourceHash`；不相等时预览作废，需要重新规划。
- v2 若改变语义，新增 parser 和 mapper；不得让 v1 Artifact 静默套入 v2。

## 7. 必测协议夹具

实现时在 `src/lib/story-planning/__fixtures__/` 固定：合法规划、非法时长、缺失 beat、跳号 order、错误 parent、缺失尾帧、错误 sourceHash、旧 Shot 反序列化、code fence repair，以及 repair 后仍非法时不写入 `script-store`。
