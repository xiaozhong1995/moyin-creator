# P1-7 成品质量审查与带批评的修正版生成

> **编号说明**：本文建议编为 `P1-7`，因为它是 P1-1（提示词层监督）的**成品层对应物** —— P1-1 监督「剧本与提示词」，本文监督「已经生成出来的图」。编号与最终归属由项目决定。
>
> **状态**：**P1 implementation-ready（实现级）**。注意这与其它 P1 文档的 `架构级` 不同：本文包含文件、接口、数据结构、流程、迁移、错误和验收要求，可以直接实施。理由见 §1.2 —— 它是 §18 缺口分析里成本最低、收益最高的一项，不依赖任何未完成的前置。

---

## 1. 决策与完成定义

### 1.1 解决什么问题

魔因的审查体系**全部集中在生成之前**：

| 现有机制 | 位置 | 监督对象 |
|---|---|---|
| 确定性 schema 检查 | `lib/story-planning/quality-reviewer.ts` | 规划产物（JSON 结构） |
| LLM 语义复审 | `lib/story-planning/semantic-reviewer.ts` | 视频提示词文本 |
| Agent 复审工具 | `lib/agent/tools/review-tools.ts` | 文本 |
| P1-1 只读监督 Agent（规划中） | —— | 剧本、提示词、轴线、首尾帧 |

**没有任何一处检查「已经生成出来的那张图对不对」。** 后果是具体的：

- `imagePromptZh` 七类要素齐备（质检通过），但**生成的图里角色换了一张脸**；
- 首帧通过了全部文本质检，但**画面里出现了水印/字幕**（`storyboard/prompt-builder.ts:120` 的负面提示词明确要求排除 `watermark, any text, captions, subtitles`，却无法验证是否真的排除了）；
- 同一场戏第 3 镜与第 7 镜**光线方向相反**，文本层无从发现；
- 用户只能靠肉眼逐张看图，**这就是「生成后」的空白**。

本设计补上这一段：**对已生成的首帧图做结构化视觉审查，输出「问题位置 + 严重程度 + 证据 + 可执行修改建议」，并能带着这份批评产出一版提示词修订提案。**

### 1.2 为什么现在就做

- **成本最低**：审查对象是已存在的图片资源，不需要画布、不需要后端、不需要编码器。
- **收益最高**：对新手，「告诉我这张图哪里不对、该怎么改」是全部缺口里最刚性的一个（见报告 §14.2、§18.1-A1）。
- **不依赖未完成的前置**：只用已稳定的 P0 基础设施（`feature-router`、`structured-call` 语义、Artifact 仓储、task-center、Skill 体系）。
- **可与 P1-4 并行**：两者共用 `mediaSourceHash` 与 artifact 记录，谁先做都不阻塞对方。

### 1.3 完成定义

- 未配置 `image_understanding` 时点击审查 → **任务失败且提示可读**，不产生空报告、不静默降级；
- 单镜审查产出一份可读的中文报告：**通过的检查项 + 问题列表（含证据、区域、严重程度、修改建议）**；
- **审查过程绝不修改** `imagePrompt` / `imagePromptZh` / `imageDataUrl` / `imageStatus`；
- 「生成修正版」只写 `revisionDraft` 草稿，**用户显式点「采用」才写入提示词**；
- 同一张图 + 同一 rubric 版本 + 同一模型重复审查 → **命中幂等，不重复调用模型**；
- 图重新生成后，旧审查结论被标记 `superseded`，界面不再展示过期结论。

---

## 2. 能力来源与设计取舍

### 2.1 借鉴影策 art-critique 的部分

影策 `art-critique`（自述「MVP 已实现，审美标准 `2026-08-v1`」）提供了经过验证的形态：结构化 `CritiqueReport`（总结/优点/问题/问题位置/严重程度/修改建议）、图上叠加框点箭头、评分维度带 `flagWhen` 触发条件与 `minConfidence` 阈值、**先取报价由用户确认费用卡后才提交**、不自动付费重试。

**吸收**：报告结构、`flagWhen` 式触发条件、置信阈值、证据要求、成本确认门、幂等复用。
**不吸收**：它的 rubric 是为**静态美术图**设计的（构图/色彩/光线为主）。魔因的审查对象是**分镜首帧**，最有价值的检查是「画面与镜头计划是否一致」「跨镜是否连续」—— 这是魔因独有的可用信息（它有 `ShotPlan`/`startState`/角色库/场景锚图），影策没有。

### 2.2 不引入图像坐标（关键取舍）

影策在原图上叠加框、点、箭头 —— 但这依赖模型返回可用坐标，而视觉模型给出的 bbox 往往**不可靠且不可复现**。

本设计的取舍：

- **必须**返回**九宫格区域枚举**（`region`）—— 模型对「问题在画面左上还是中央」的判断可靠，足以指导用户。
- **可选**返回归一化 `bbox`（0–1），仅作为**尽力而为的增强**；缺失或明显不合理时不渲染框，**不让不可靠坐标污染 UI**。
- 报告文本中的「证据」必须描述画面实际内容（`evidence` 字段强制非空），这是比坐标更硬的定位手段。

### 2.3 不阻塞生成（软门）

审查结果为 `blocked` **不阻止**用户继续生成视频。理由：

- 冻结协议要求「只有经过 schema、确定性规则和**用户审批**的候选，才可映射进业务数据」——审查本身不是业务数据写入，不应扩大审批面；
- 把审查做成硬门会让它在初期就变成新的摩擦源，用户会直接关掉它；
- 采用**软门 + 默认提示**：分镜卡上给醒目徽标与问题摘要，是否阻断做成设置项（默认不阻断）。

### 2.4 一个必须遵守的既有教训

`src/types/script.ts:593-596` 已经记录过一次教训：

> 历史行为只保留 `reviewStatus` 标记，界面上只能看到「待修订」却看不到原因，用户被迫回去翻预览窗或美术产物才能知道要改什么。

因此**本设计强制**：`SplitScene.mediaReview` 必须携带 `issues[]`（含 `message` / `evidence` / `suggestedFix` / `region`），**不允许只落一个状态码**。这条在验收项 A6 中强制检查。

---

## 3. 协议与数据结构

### 3.1 为什么新建协议 `moyin.media-review.v1`（不改冻结协议）

三个硬约束使复用 `moyin.story-planning.v1` 不可行：

1. `contracts.ts` 的 `ArtifactMetaSchema.model` 是 **`feature: z.literal('script_analysis')`** —— 成品审查必须用 `image_understanding`，**无法通过校验**；
2. `01-frozen-data-and-ai-protocol.md` 明确 `状态：Frozen v1（实现前不得改变字段语义）`，且兼容原则是「既有 `Shot`、`SplitScene`、`ScriptData` 的字段**不改名、不删除**；新信息放在**可选扩展字段和独立规划产物**中」；
3. 扩 `ArtifactTypeSchema` 会在语义上把「媒体审查」混进「故事规划」的产物族。

**决策**：新建**独立协议与独立存储键**，`moyin.story-planning.v1` 与 `ArtifactMetaSchema` **逐字节不动**。`SplitScene` 只增加**可选**字段。

### 3.2 新协议（`src/lib/media-review/contracts.ts`）

```ts
export const MEDIA_REVIEW_PROTOCOL_VERSION = 'moyin.media-review.v1' as const;

export const MediaReviewTargetSchema = z.enum(['first-frame', 'end-frame', 'video']);
export const MediaReviewStatusSchema = z.enum(['passed', 'warning', 'blocked']);

export const MediaReviewDimensionSchema = z.enum([
  'character-consistency',   // 角色一致性
  'frame-completeness',      // 首帧要素完整度（七类要素可见性）
  'plan-alignment',          // 与镜头计划一致（景别/机位/起始状态）
  'cross-shot-continuity',   // 与相邻镜的连续性（光向/色温/道具位置）
  'composition',             // 构图与视觉层级
  'color',                   // 色彩
  'lighting',                // 光线
  'artifact-contamination',  // 文字/水印/字幕等污染
  'other',
]);

const MediaReviewMetaSchema = z.object({
  schemaVersion: z.literal(MEDIA_REVIEW_PROTOCOL_VERSION),
  reviewId: z.string().min(1),                 // rev_<uuid>
  projectId: z.string().min(1),
  runId: z.string().min(1),
  taskId: z.string().min(1),
  episodeIndex: z.number().int().positive().optional(),
  sceneId: z.number().int(),                   // SplitScene.id 是 number
  target: MediaReviewTargetSchema,
  /** 被审查媒体的内容哈希（见 §5.1） */
  mediaSourceHash: z.string().min(1),
  /** 产出该媒体时所用提示词的哈希 */
  promptSourceHash: z.string().min(1),
  /** rubric（Skill）身份，用于幂等与过期判定 */
  rubricRef: z.object({ id: z.string(), version: z.string(), contentHash: z.string() }),
  model: z.object({
    feature: z.literal('image_understanding'),
    providerId: z.string().min(1),
    modelId: z.string().min(1),
  }),
  createdAt: z.number().int().nonnegative(),
});

const MediaReviewIssueSchema = z.object({
  code: z.string().min(1),
  dimension: MediaReviewDimensionSchema,
  severity: z.enum(['info', 'warning', 'error']),
  region: z.enum([
    'top-left','top-center','top-right',
    'center-left','center','center-right',
    'bottom-left','bottom-center','bottom-right',
  ]).optional(),
  /** 归一化坐标，尽力而为；缺失或非法时不渲染定位框 */
  bbox: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1),
                   width: z.number().min(0).max(1), height: z.number().min(0).max(1) }).optional(),
  message: z.string().min(1),          // 中文，用户可读
  evidence: z.string().min(1),         // 必须引用画面中实际看到的内容
  confidence: z.number().min(0).max(1),
  suggestedFix: z.string().min(1),     // 可执行
});

export const MediaReviewReportSchema = z.object({
  summary: z.string().min(1),
  /** 明确列出通过的检查项，避免只报问题导致用户以为全错 */
  passedChecks: z.array(z.string()),
  strengths: z.array(z.string()),
  issues: z.array(MediaReviewIssueSchema),
  score: z.number().min(0).max(100),
  status: MediaReviewStatusSchema,
});

export const MediaReviewEnvelopeSchema = z.object({
  meta: MediaReviewMetaSchema,
  status: z.enum(['draft', 'validated', 'warning', 'blocked', 'superseded']),
  report: MediaReviewReportSchema,
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
});

export type MediaReviewTarget = z.infer<typeof MediaReviewTargetSchema>;
export type MediaReviewDimension = z.infer<typeof MediaReviewDimensionSchema>;
export type MediaReviewIssue = z.infer<typeof MediaReviewIssueSchema>;
export type MediaReviewReport = z.infer<typeof MediaReviewReportSchema>;
export type MediaReviewEnvelope = z.infer<typeof MediaReviewEnvelopeSchema>;
```

**派生函数**（同文件）：

```ts
/** 由 issues 推导 status，禁止模型自行决定 */
export function deriveReviewStatus(issues: MediaReviewIssue[]): MediaReviewStatus;
// 规则：存在 severity==='error' → 'blocked'；存在 'warning' → 'warning'；否则 'passed'

export function normalizeMediaReviewEnvelope(raw: unknown): unknown;
// 容忍模型回显的 meta 差异：本地元数据覆盖回显值，记 MODEL_METADATA_NORMALIZED
```

> **骨架状态（2026-10）**：本节协议层已落地为 `src/lib/media-review/contracts.ts` —— schema 与类型、`deriveReviewStatus`（error→blocked / warning→warning / else passed）、`buildReviewEnvelope`（本地推导 + `REVIEW_STATUS_OVERRIDDEN` 覆盖模型自报）、`normalizeMediaReviewEnvelope`（本地 meta 覆盖回显 + `MODEL_METADATA_NORMALIZED`）、`toEnvelopeStatus`；报告级 superRefine 强制「issues 为空时 passedChecks 非空」（验收 A6 落在协议层）。16 个单测全绿，不依赖既有文件。**尚未接入**：vision-call / review-service / rubric Skill / `SplitScene.mediaReview` 字段 / UI。

### 3.3 `SplitScene` 扩展（唯一允许的模型改动）

在 `src/stores/director-store.ts` 的 `SplitScene` 末尾追加**可选**字段，不改任何既有字段：

```ts
export interface SplitScene {
  // ...既有字段全部不动...
  /** P1-7 成品质量审查引用（每镜最多一条当前有效结论） */
  mediaReview?: MediaReviewRef;
}

export interface MediaReviewRef {
  reviewId: string;
  runId: string;
  artifactId: string;
  target: MediaReviewTarget;
  status: MediaReviewStatus;
  score: number;
  /** 强制非空：界面必须能就地说明「要改什么」，见 §2.4 */
  issues: Array<{
    code: string;
    dimension: MediaReviewDimension;
    severity: 'info' | 'warning' | 'error';
    region?: MediaReviewIssue['region'];
    message: string;
    evidence: string;
    suggestedFix: string;
  }>;
  passedChecks: string[];
  mediaSourceHash: string;
  promptSourceHash: string;
  rubricVersion: string;
  model: { providerId: string; modelId: string };
  reviewedAt: number;
  /** A2：待用户「采用」的修订草稿；存在时不禁用生成 */
  revisionDraft?: MediaReviewRevisionDraft;
}

export interface MediaReviewRevisionDraft {
  reviewId: string;
  field: 'imagePrompt' | 'imagePromptZh' | 'endFramePrompt' | 'videoPrompt';
  currentValue: string;        // 生成草稿时的原值，用于冲突检测
  proposedValue: string;
  rationale: string;           // 对应哪些 issue code
  createdAt: number;
}
```

**冲突保护**：用户点「采用」时若 `SplitScene[field] !== revisionDraft.currentValue`，拒绝应用并提示「提示词已被手动修改，草稿已过期」。这与项目既有的 `sourceHash` 思路一致。

### 3.4 存储布局

| 内容 | 位置 | 说明 |
|---|---|---|
| 审查产物全文 + 索引 | `_p/{projectId}/media-review-artifacts.json` | 复用 `ArtifactRepository` 的**类**，换 key；索引含 `reviewId / sceneId / target / mediaSourceHash / rubricVersion / status / createdAt` |
| 超大原始响应（>256KB） | `_p/{projectId}/media-review-artifacts/{reviewId}.json` | 与既有 `story-artifacts` 同策略 |
| 当前有效结论 | `SplitScene.mediaReview` | 冗余一份精简版供 UI 直读，避免每次打开面板都读整个索引文件 |
| 任务与事件 | `_p/{projectId}/task-center.json` | 复用既有 task-center |

`ArtifactRepository` 目前把 key 写死为 `_p/${projectId}/story-artifacts`。**改造方式**：给构造函数加一个可选 `namespace` 参数（默认 `'story-artifacts'`，保持向后兼容），**不改既有调用方**。

---

## 4. 新增与改造文件清单

### 4.1 新增

| 文件 | 责任 |
|---|---|
| `src/lib/media-review/contracts.ts` | 协议、zod schema、`deriveReviewStatus`、`normalizeMediaReviewEnvelope` |
| `src/lib/media-review/input-hash.ts` | `mediaSourceHash` / `promptSourceHash` / `inputHash` 计算 |
| `src/lib/media-review/rubric.ts` | 从 Skill 加载 rubric、组装 system prompt、按 target 过滤维度 |
| `src/lib/media-review/vision-call.ts` | `structuredVisionCall()`：多模态调用 + JSON 提取 + 一次修复 + zod 校验 |
| `src/lib/media-review/review-service.ts` | 单镜审查 / 批量审查编排、幂等复用、过期标记 |
| `src/lib/media-review/revision-planner.ts` | A2：由 `issues` 产出 `MediaReviewRevisionDraft` |
| `src/lib/media-review/artifact-repository.ts` | 以 `media-review-artifacts` 命名空间实例化仓储 |
| `src/lib/media-review/__tests__/*.test.ts` | 见 §9 |
| `skill-templates/artifact_quality_review.md` | rubric 本体（实现级草稿见 §6） |
| `src/components/panels/director/media-review-panel.tsx` | 报告面板：通过的检查项 / 问题列表（证据+建议+区域） / 采用修订 / 重新审查 |
| `src/components/panels/director/media-review-badge.tsx` | 分镜卡上的状态徽标（passed/warning/blocked/superseded/审查中） |

### 4.2 改造

| 文件 | 决定 | 改造方式 |
|---|---|---|
| `src/lib/ai/feature-router.ts` | **新增能力** | 增加 `callVisionFeatureAPI()`（§5.2）。**不改** `callFeatureAPI` 的签名与行为 |
| `src/lib/ai/image-generator.ts` | 最小导出 | `compressReferenceImage`（:509）目前是模块私有，需 `export` 供 `vision-call.ts` 复用；**函数体不改**，仅改导出 |
| `src/stores/director-store.ts` | 兼容扩展 | `SplitScene` 追加可选 `mediaReview`；新增 `setSplitSceneMediaReview(sceneId, ref)`、`clearSplitSceneMediaReview(sceneId)`、`setMediaReviewRevisionDraft(sceneId, draft)`。**不改**既有 updater |
| `src/types/task-center.ts` | 联合扩展 | `TaskKind` 增加 `'media-review'` |
| `src/lib/tasks/default-task-handlers.ts` | **注册处理器** | `registerTaskHandler('media-review', handleMediaReviewTask)`，沿用既有 handler 签名 `(task, signal) => Promise<void>` |
| `src/lib/skills/builtin.ts` | 注册 | 以 `?raw` 导入新 skill 并加入 `BUILTINS` |
| `src/lib/skills/skill-parser.ts` | 映射 | `schemaByArtifactType` 增加 `'media-review': MediaReviewReportSchema`（注意：该 map 的 key 现为 `ArtifactType`，需放宽为 `string` 或引入独立的映射，**不修改**既有六项的语义） |
| `src/components/panels/director/split-scene-card.tsx` | 挂 UI | 渲染徽标 + 打开面板入口；**提示词区不得因审查而变为只读** |
| `src/components/api-manager/FeatureBindingPanel.tsx` | 文案 | `image_understanding` 的描述补充「用于成品质量审查，需要支持图片输入的模型」 |
| `docs/fusion-design/README.md` | 索引 | 加入 P1-7 |

---

## 5. 接口合同

### 5.1 哈希与幂等（`input-hash.ts`）

```ts
/** 媒体内容哈希：优先用本地文件字节；仅有 URL 时用 URL + 尺寸，并在 warnings 标注降级 */
export async function computeMediaSourceHash(input: {
  dataUrl?: string | null;
  httpUrl?: string | null;
  localPath?: string | null;
  target: MediaReviewTarget;
}): Promise<{ hash: string; degraded: boolean }>;

export async function computePromptSourceHash(input: {
  target: MediaReviewTarget;
  imagePrompt?: string; imagePromptZh?: string;
  endFramePrompt?: string; videoPrompt?: string;
}): Promise<string>;

/** 幂等键：媒体 + 提示词 + rubric 版本 + 模型 四者全同才可复用 */
export async function computeReviewInputHash(input: {
  mediaSourceHash: string;
  promptSourceHash: string;
  rubricContentHash: string;
  modelId: string;
}): Promise<string>;
```

**过期规则**：`SplitScene.mediaReview.mediaSourceHash !== 当前媒体哈希` → 该结论标记 `superseded`，徽标转为「结论已过期」，**不展示旧问题列表**（避免用户改一张已被替换的图）。

### 5.2 视觉调用（`feature-router.ts` 新增）

```ts
export interface CallVisionFeatureAPIOptions extends CallFeatureAPIOptions {
  /** data URL 或 https URL；实现内部统一走 compressReferenceImage */
  images: Array<{ url: string; detail?: 'low' | 'high' }>;
  /** 默认 4；超出即报错而不是静默丢弃 */
  maxImages?: number;
}

export async function callVisionFeatureAPI(
  feature: AIFeature,          // 本设计固定传 'image_understanding'
  systemPrompt: string,
  userPrompt: string,
  options: CallVisionFeatureAPIOptions,
): Promise<string>;
```

实现要点（复用既有代码，不新造轮子）：

1. 用 `getFeatureConfig(feature)` 取配置（含多 Key 轮询），沿用 `callFeatureAPI` 的错误文案；
2. 组装 OpenAI 风格 `messages`：`content: [{ type: 'text', text }, { type: 'image_url', image_url: { url } }, ...]` —— 与 `lib/ai/image-generator.ts:619` 的既有写法一致；
3. **必须先 `compressReferenceImage()`**（`lib/ai/image-generator.ts`）：代码注释已记录中转站会因超大 base64 报 `contents is required`，成品审查送的是首帧图 + 参考图，体积极易触发；
4. `options.maxImages` 超出**直接抛错**，不静默截断（与项目「错误要可见」的一贯做法一致）；
5. 尊重 `options.signal`，并沿用 `retryOperation`。

### 5.3 结构化视觉调用（`vision-call.ts`）

复用 `lib/story-planning/structured-call.ts` 的**语义**（提取 JSON → 一次修复调用 → zod parse → 两次失败即失败），但**不复用其函数**（它内部调 `callFeatureAPI`，且强绑 `ArtifactMeta`）：

```ts
export interface StructuredVisionCallInput<T> {
  systemPrompt: string;
  userPrompt: string;
  images: Array<{ url: string; detail?: 'low' | 'high' }>;
  schema: ZodType<T>;
  repairSystemPrompt?: string;
  signal?: AbortSignal;
}
export interface StructuredVisionCallResult<T> {
  data: T;
  rawResponse: string;
  repaired: boolean;
}
export async function structuredVisionCall<T>(input: StructuredVisionCallInput<T>): Promise<StructuredVisionCallResult<T>>;
```

沿用 `jsonrepair`（已是依赖）与 `StructuredOutputError` 的中文报错风格。

### 5.4 审查服务（`review-service.ts`）

```ts
export interface ReviewShotsInput {
  projectId: string;
  sceneIds?: number[];              // 省略 = 当前集全部已完成首帧的镜
  target?: MediaReviewTarget;       // 默认 'first-frame'
  force?: boolean;                  // true 时忽略幂等复用
  budget?: { maxCalls: number };    // 成本上限，超出即停止并保留已完成结果
  onProgress?: (p: { done: number; total: number; sceneId: number }) => void;
  signal?: AbortSignal;
}
export interface ReviewShotsResult {
  reviewed: number;
  reused: number;                  // 命中幂等，未消耗调用
  blocked: number;
  skipped: Array<{ sceneId: number; reason: string }>;
  taskId: string;
}
export async function reviewShots(input: ReviewShotsInput): Promise<ReviewShotsResult>;
```

**编排**：入队一个 `kind: 'media-review'` 的 `GenerationTask`（`scope.sceneId` 只在单镜时填），`checkpoint.stage` 记录 `'reviewing'`，`progress` 反映 `done/total`；逐镜执行并在每镜后写回 `SplitScene.mediaReview`，**取消时保留已完成镜的结果**（与 P1-4「不重新覆盖成功项」同向）。

### 5.5 修正版生成（`revision-planner.ts`）

```ts
export interface PlanRevisionInput {
  projectId: string;
  sceneId: number;
  fields?: Array<'imagePrompt' | 'imagePromptZh' | 'videoPrompt'>;  // 默认 ['imagePrompt','imagePromptZh']
  signal?: AbortSignal;
}
export async function planRevisionFromReview(input: PlanRevisionInput): Promise<MediaReviewRevisionDraft>;
```

**硬约束**：只读 `SplitScene.mediaReview.issues` + 当前提示词，产出 `revisionDraft`。**不写入任何生效字段**。采用动作放在 store 的 `applyMediaReviewRevision(sceneId)`，含 §3.3 的冲突检测。

---

## 6. rubric Skill（`skill-templates/artifact_quality_review.md`）

沿用 P0-5 的 house pattern：「硬编码大提示词迁移为 Skill」。frontmatter 必须含 `id/version/artifactTypes/language/updatedAt`（`parseSkill` 强制）。

```markdown
---
id: artifact_quality_review
version: 1.0.0
artifactTypes: media-review
language: zh-CN
updatedAt: 2026-10-08
---
# Role
你是分镜成片的视觉质检员。你看的是已经生成出来的画面，不是提示词。

# Output contract
moyin.media-review.v1 / media-review

# 审查维度
1. character-consistency：画面中每个角色的可见外观是否与给定角色参考一致（发色、发型、服装主色、体型、年龄感）。没有参考图时不得凭空判定该维度，应列入 passedChecks 的"无法核验"或直接不输出该项。
2. frame-completeness：该镜首帧的七类要素在画面中是否实际可见——景别与机位、主体定格、光线（方向+质感）、构图与景深、环境与道具、色彩与影调、风格锚定。**缺哪一类就在 message 里点名哪一类**。
3. plan-alignment：实际画面是否匹配给定的 shotSize、cameraMovement 与 startState。画面里看不出来的项（例如运镜）不得判为不合格。
4. cross-shot-continuity：与同场景相邻镜的光线方向、色温、主体朝向、关键道具位置是否连续。仅在输入提供了相邻镜信息时判定。
5. composition / color / lighting：主体位置、视觉平衡、视觉动线、色彩关系、冷暖和谐、明暗层级。
6. artifact-contamination：画面中是否出现文字、字幕、水印、logo、时间码、多余肢体、成排白边黑边。这是能直接导致废片的缺陷。

# Rules
- 每个 issue 必须给 evidence，写清画面里**实际看到**的内容（位置 + 具体特征），不得只复述规则。
- 每个 issue 必须给可执行的 suggestedFix，且必须落在提示词层面可改的事物上（例如"把光线方向明确为从画面左侧打来的暖光"），不得写"提高质量"。
- region 用九宫格表示问题主体所在区域。bbox 只在有把握时给出，没把握就省略。
- passedChecks 必须列出真正检查过且通过的项；**只报问题不报通过项视为不合格输出**。
- severity 只用 info / warning / error；error 仅用于会导致该镜不可用的缺陷（角色明显崩坏、画面出现文字水印、与计划完全不符）。
- 不得改写提示词，不得输出与给定镜头计划矛盾的建议。

# Forbidden
不得把"无法核验"当作"通过"。不得因为画面好看就放过一致性与污染检查。不得输出图像坐标以外的图片 URL 或任何凭据。
```

`builtin.ts` 注册后，用户可在项目级覆盖该 Skill（既有 `resolveSkill` 与 `skillBindings` 机制），**无需改代码即可调整审美标准**。

---

## 7. 流程时序（单镜首帧审查）

```
用户点「质检」/ 批量质检
  └─ reviewShots()
       ├─ 1. 收集目标镜：imageStatus==='completed' && imageDataUrl 非空
       ├─ 2. computeMediaSourceHash / computePromptSourceHash / computeReviewInputHash
       ├─ 3. 幂等检查：已有同 inputHash 且未 superseded → reused++，跳过（不花钱）
       ├─ 4. 预算检查：已用 calls >= budget.maxCalls → 停止，保留已完成结果
       ├─ 5. enqueuePersistentTask({ kind: 'media-review', inputHash, scope })
       └─ 6. registerTaskHandler 执行逐镜：
            ├─ 加载 rubric Skill（含 version + contentHash，写入 meta.rubricRef）
            ├─ 组装输入：镜头事实(shotSize/cameraMovement/actionSummary/duration/emotionTags)
            │            + 首帧图 + 角色参考图 + 场景锚图 + 相邻镜摘要
            ├─ callVisionFeatureAPI('image_understanding', system, user, { images })
            ├─ structuredVisionCall()：提取 JSON → zod → 失败则一次修复 → 再失败即该镜失败
            ├─ deriveReviewStatus(issues) 覆盖模型自报 status
            ├─ 构造 envelope（本地元数据覆盖回显，记 MODEL_METADATA_NORMALIZED）
            ├─ artifactRepository.save(projectId, envelope, rawResponse)
            ├─ setSplitSceneMediaReview(sceneId, ref)   ← 唯一写入点
            └─ progress 更新 / 尊重 signal 取消（已完成镜保留）

用户点「生成修正版」
  └─ planRevisionFromReview() → revisionDraft（不生效）
       └─ 用户点「采用」 → applyMediaReviewRevision()（含 currentValue 冲突检测）
```

**并行度**：审查是纯读取 + 单次模型调用，可复用既有 `lib/scene/generation-parallelism.ts` 的并发策略；默认并发 2，避免中转站限流。

---

## 8. 迁移、兼容与错误处理

### 8.1 迁移

- **无破坏性迁移**：`mediaReview` 是可选字段，旧项目打开后为 `undefined`，徽标显示「未审查」；
- **不写存量数据**：升级不为历史镜头补审查（与项目「本次改动之前的节点不回填」的一贯做法一致）；
- `storage-migration.ts` **不需要**改动（新存储键是新增，不是迁移）。

### 8.2 错误与降级（逐项明确，禁止静默降级）

| 情况 | 行为 |
|---|---|
| `image_understanding` 未配置 | 任务立即失败，提示「请先在 设置 → 服务映射 为『图片理解』配置支持图片输入的模型」 |
| 模型不支持图片输入 | 报错并附模型名，建议改配 Gemini/其他多模态模型 |
| 图片过大 / 中转站拒绝 | 先 `compressReferenceImage`；仍失败则降一次分辨率重试；再失败即该镜失败（**不产出空报告**） |
| 模型返回非 JSON / 缺字段 | 走一次修复调用；两次仍失败 → 该镜失败，错误码 `MEDIA_REVIEW_OUTPUT_INVALID`，**不落部分结果** |
| 视觉调用超时 | 该镜按 `maxRetries` 重试；耗尽后标记该镜 skipped，其余镜继续 |
| 无 `imageDataUrl`（未生图 / 仅 HTML URL） | 该镜 skipped，`reason: 'no-media'`，界面提示「请先生成首帧」 |
| 媒体哈希降级（仅有 URL） | 正常审查，但 envelope `warnings` 记 `MEDIA_HASH_DEGRADED`，幂等能力减弱但可用 |
| 审查期间该镜被重新生图 | 旧结论标记 `superseded`；新结论照常写入 |
| rubric 版本变化 | 旧结论仍可见但标记「标准已更新」，不自动重审（避免静默扣费） |

### 8.3 不改变的行为（回归红线）

审查路径**不得**触碰：`imagePrompt` / `imagePromptZh` / `imageDataUrl` / `imageHttpUrl` / `imageStatus` / `imageProgress` / `videoPrompt` / `videoStatus` / `script-store` 任何字段 / `Shot` 任何字段。仅 `SplitScene.mediaReview` 一个新键被写入。

---

## 9. 验收要求（可测）

单测（`src/lib/media-review/__tests__/`）：

| # | 验收项 |
|---|---|
| A1 | 未配置 `image_understanding` → `reviewShots` 抛错且消息含「图片理解」；无 artifact 落盘 |
| A2 | 同一图 + 同 rubric + 同模型连续审查两次 → 第二次 `reused === 1`、`reviewed === 0`，**模型调用计数为 1**（mock 计数断言） |
| A3 | 媒体哈希变化后再次审查 → 旧 ref 状态为 `superseded`，且 `issues` 不被展示 |
| A4 | 模型返回坏 JSON → 一次修复内自愈（`repaired === true`）；两次失败 → 任务失败且 `SplitScene.mediaReview` **未被写入** |
| A5 | 模型自报 `status: 'passed'` 但 issues 含 `error` → 落库 status 为 `blocked`（`deriveReviewStatus` 生效） |
| A6 | 落库的 `mediaReview.issues[]` 中每条 `message` / `evidence` / `suggestedFix` 均非空；`issues` 为空时 `passedChecks` 非空 |
| A7 | `budget.maxCalls = 3` 而目标 10 镜 → 只审 3 镜，返回 `skipped` 且已完成结果全部保留 |
| A8 | 取消批量审查 → 已完成镜保留 `mediaReview`，未开始镜无该字段 |
| A9 | `planRevisionFromReview` 执行后，`imagePrompt` 与 `imagePromptZh` **逐字节不变**，仅 `revisionDraft` 出现 |
| A10 | `applyMediaReviewRevision` 在提示词被手动改动后 → 拒绝应用并返回冲突错误，草稿保留 |
| A11 | 全流程结束后断言：`imageDataUrl` / `imageStatus` / `imageProgress` / `videoStatus` 与审查前完全一致（回归红线） |
| A12 | rubric Skill 被项目级覆盖后，新审查的 `meta.rubricRef.contentHash` 随之变化，且旧结论不被判为失效（仅提示标准更新） |

界面验收（浏览器）：

| # | 验收项 |
|---|---|
| B1 | 分镜卡徽标在 `idle / 审查中 / passed / warning / blocked / 已过期 / 未审查` 七态下显示正确 |
| B2 | 报告面板就地展示每条问题的 message + evidence + suggestedFix + region；**不需要打开别处**（§2.4 教训） |
| B3 | `bbox` 缺失或非法时**不渲染**定位框，不出现错位高亮 |
| B4 | 报告全文中文，无英文维度名泄漏 |
| B5 | 批量审查进度可见、可取消，取消后已完成结论仍在 |
| B6 | 报告为 `blocked` 时**仍可继续生成视频**（软门），并在设置中可切换为硬门 |

---

## 10. 分期落地

| 阶段 | 范围 | 说明 |
|---|---|---|
| **v1（本文范围）** | **首帧图**审查 + 修正提案草稿 | 收益最高、成本最低、不依赖视频能力 |
| v1.1 | 尾帧图审查 | 复用同一管线，仅换 `target` 与输入字段（`endFramePrompt*`、`endFrameImageUrl`），并在 rubric 中启用「首尾帧承接一致性」维度（与 P1-1 的「首尾帧」监督互补：P1-1 查文本，这里查画面） |
| v1.2 | 视频审查 | 用既有 `lib/video-cache.ts` 的 `VideoSampleSink`（mediabunny，已有解码能力）抽 3 帧（首/中/尾）作为一次审查的多图输入，检查运动连续性与尾帧落点；**不需要新增解码依赖** |
| v1.3 | 与 P1-4 联动 | 审查结论（按 `blocked` 优先）作为批量返工的排序依据，实现「按质检结果只补有问题的那几镜」 |

---

## 11. 与其它条目的关系

- **与 P1-1（提示词层监督）互补，不重叠**：P1-1 监督「剧本和提示词写得对不对」，P1-7 监督「生成出来的画面对不对」。两者共用 `reviewStatus` 语义（`passed/warning/blocked`）与 issue 形状，界面可统一渲染。
- **为 P1-4 提供输入**：`mediaSourceHash` / `inputHash` 的设计与 P1-4 的 `sourceHash` + `itemIds` 同构，P1-4 落地时可直接把 `reviewId` 纳入 `checkpoint.artifactIds`。
- **为成本统计（P1-3）提供数据**：每次审查记录 `providerId/modelId` 与调用次数，P1-3 接 `UsageRecord` 时天然覆盖。
- **不依赖、也不影响**：无限画布（P2-6）、多用户/云侧（P2 全部）。

---

## 12. 交付检查清单

- [ ] `moyin.story-planning.v1` 的 `contracts.ts` **逐字节未改**（冻结协议约束）
- [ ] `SplitScene` 既有字段**零改名、零删除**，仅新增可选 `mediaReview`
- [ ] `callFeatureAPI` 签名与行为未变（`callVisionFeatureAPI` 是新增函数）
- [ ] `ArtifactRepository` 默认行为未变（`namespace` 参数有默认值）
- [ ] rubric 在 Skill 中，改审美标准无需改代码
- [ ] 幂等生效：重复审查同图不消耗模型调用
- [ ] 回归红线（§8.3）有断言覆盖
- [ ] 未配置模型时失败可读，不产生空报告
- [ ] `docs/fusion-design/README.md` 已加入 P1-7 索引
