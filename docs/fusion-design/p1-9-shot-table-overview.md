# P1-9 分镜表格总览与批量操作（含全局提示词覆盖）

> **编号说明**：本文是 §18 缺口分析「顺位 3」（A4 分镜表格总览）的实现级规格。依赖 P1-7（审查徽标/批量审查）与 P1-8（候选版/对比）的可选联动，但**核心范围不依赖它们**，可独立先行落地。
>
> **状态**：**P1 implementation-ready（实现级）**。

---

## 1. 决策与完成定义

### 1.1 解决什么问题

今天导演台对分镜的查看与操作只有**卡片列表**一种形态（`split-scenes.tsx` 的 `splitScenes.map(...)` → `SplitSceneCard`）：

| 痛点 | 具体表现 |
|---|---|
| 几十镜时无总览 | 只能一屏一卡地翻；「哪些镜还没出图」「哪些镜被审查判了 blocked」没有一屏看全的方式 |
| 无批量编辑 | 「给所有镜头统一加『电影感、冷色调』」需要逐卡改 60 次 |
| 图片只能逐镜生成 | 旧网格视图有批量能力（见 §2），现架构只剩逐镜「生成图片」+ 一个内联的视频批量 handler |
| 返工无操作台 | §18 的「返工闭环」缺一个「筛选问题镜 → 批量重跑 → 对比」的集中入口 |

### 1.2 完成定义

- 导演面板提供**卡片 / 表格视图切换**，同一 store 数据，切换无状态丢失、数据实时一致；
- 表格每行 = 一个 `SplitScene`：缩略图、镜头号、景别、时长、首帧/视频状态、审查徽标、提示词摘要、操作；
- **全局提示词覆盖**：表格顶部一个输入框 + 「应用到所选行」；每行可再行级覆盖；**覆盖值不写入 `imagePrompt`**（冻结协议）；
- 生成优先级固定为：**行级覆盖 > 全局覆盖 > 既有 `imagePrompt`**；
- 批量操作：批量生成首帧（**回补旧网格能力**）、批量生成视频（复用现有 handler）、批量审查（联动 P1-7）、按审查状态筛选/排序（blocked 优先）；
- 表格只读展示既有字段，**不改任何既有数据结构**；新增唯一可选字段 `promptOverrides`。

---

## 2. 前置调查：被删除的网格/列表面板（本节是 §18.4「先查清是否能力回退」的结论）

### 2.1 事实（已核实）

- `git status`：`shot-grid-view.tsx`、`shot-list-panel.tsx`、`shot-properties-panel.tsx`、`use-angle-switch.ts`、`use-image-generation.ts`、`shot-breakdown.tsx`、`shot-list.tsx`、`shot-generator.ts` 均为**工作树未提交删除**（` D`），HEAD 中文件仍存在；
- 旧 `shot-grid-view.tsx`（HEAD）自述：*"Shot Grid View with Detail Panel … Features: shot thumbnails grid, right detail panel, **variation selector, keyframe generation**"*，使用 `useDirectorShotStore` + `Shot.keyframes` + `BatchProgressOverlay`；
- `useDirectorShotStore`（`src/stores/director-shot-store.ts`）**仍然存在**，但使用它的面板已删除 —— 说明删除**不是**「数据源消失」，而是架构切换时没有为其功能提供等价物；
- 现架构注释 `split-scenes.tsx:106`：*"SceneCard 已移至 split-scene-card.tsx，此处使用 SplitSceneCard"* —— 卡片是当前唯一形态；
- 批量能力现状：**视频有**（`split-scenes.tsx` ~1950 内联 handler，串行/限并发，汇总成败 toast）；**图片没有**（只能逐镜「生成图片」）；**批量查看/批量编辑没有**。

### 2.2 结论：确实发生了能力回退，但**不恢复旧视图**

- 旧网格/列表面板属于 **pre-P0 的 `Shot`/`Keyframe` 架构**，与当前 `SplitScene`（storyboard 切片）模型不兼容，直接恢复是错误方向；
- 正确的做法是：**面向当前 `SplitScene` 模型新建表格总览**，并**回补**旧网格真正有价值而现架构丢失的能力 —— 批量缩略图总览、批量生成进度、批量图片生成；
- 该调查结论写入报告 §18.4-顺位 3 的依据（§18.4 原句「可能已经发生能力回退，先查清再决定」→ 现已查清：**是**，且方案是「新实现而非恢复」）。

---

## 3. 能力来源与设计取舍

### 3.1 借鉴影策 batch-table 的部分

影策 `canvas-batch-table-node.tsx`（474 行）已验证的形态：

| 影策能力 | 证据 | 吸收到魔因 |
|---|---|---|
| 表级全局提示词 + 行级覆盖 | `globalPrompt`（:62）+ 行输入框 placeholder「已使用全局提示词，可在此填写行级覆盖」（:286） | 表格顶部全局覆盖 + 行级覆盖，优先级 行 > 全局 > 既有 |
| 参考图列组 | `referenceColumns`（:165，最多 `MAX_BATCH_REFERENCE_COLUMNS` 组） | 魔因镜头已绑角色/场景参考（`characterIds`/`sceneLibraryId`），**不做独立参考列**（数据模型已表达） |
| 同步连线填充行 | `onFillRows`（:186） | 无画布连线概念；等价物是「应用全局覆盖到所选行」 |
| 行级生成 | 行生成按钮（:310，⌘/Ctrl+Enter） | 操作列的逐行生成 |
| 行启用开关 | `row.enabled`（:243） | 批量操作默认跳过已成功行（幂等，与 P1-8 一致） |

**不吸收**：影策 batch-table 是**画布节点**（自带内容存储、端口连线、`generationPreview`）；魔因没有画布，表格只是 **`SplitScene[]` 的视图 + 批量操作层**，数据模型零改动。

### 3.2 两个关键取舍

1. **覆盖值不写 `imagePrompt`，只写新可选字段 `promptOverrides`**：与 `01-frozen-data-and-ai-protocol.md` 兼容原则（「既有字段不改名、不删除；新信息放在可选扩展字段」）一致；同时避免「批量应用后逐卡提示词被污染、回不去」。
2. **全局覆盖输入框是临时编辑态，「应用到所选行」才是持久化动作**：与 P1-8 的「候选版不覆盖、显式采用」同一哲学 —— 临时态不落库，显式动作才落库。

---

## 4. 数据结构

### 4.1 `SplitScene` 追加唯一可选字段（既有字段零改动）

```ts
export interface SplitScene {
  // ...既有字段全部不动...
  /**
   * 表格批量覆盖的持久化结果。仅生成时生效（优先级 行级 > 全局 > 既有 imagePrompt），
   * 不修改 imagePrompt 本身。生成器读取点见 §5.2。
   */
  promptOverrides?: {
    imagePrompt?: string;
    imagePromptZh?: string;
    videoPrompt?: string;
    /** 覆盖来源：table-global | table-row | manual */
    source: 'table-global' | 'table-row' | 'manual';
    updatedAt: number;
  };
}
```

### 4.2 表格视图状态（导演面板本地态，**不持久化**）

```ts
interface ShotTableState {          // 组件 useState，不落任何 store
  globalPrompt: string;             // 临时编辑态
  selectedIds: Set<number>;
  filter: { review?: 'blocked' | 'warning' | 'unreviewed' | 'all';
            status?: 'no-image' | 'no-video' | 'failed' | 'all' };
  sort: { by: 'ordinal' | 'review-score' | 'status'; dir: 'asc' | 'desc' };
  applying: boolean;
}
```

**理由**：视图态（选中、筛选、排序、未应用的全局输入）关闭面板即消失是合理行为 —— 与影策 compare-node「分割位置不落 metadata」的取舍同源（临时交互不污染持久层）。

---

## 5. 接口合同

### 5.1 视图组件（`src/components/panels/director/shot-table-view.tsx` 新增）

```tsx
export interface ShotTableViewProps {
  scenes: SplitScene[];
  onToggleView: () => void;                    // 卡片/表格切换（工具栏）
  // 批量操作回调（由 split-scenes.tsx 传入既有 handlers 的包装）：
  onBatchGenerateImages: (ids: number[]) => void;
  onBatchGenerateVideos: (ids: number[]) => void;
  onBatchReview: (ids: number[]) => void;      // P1-7 联动，可先空实现
  onAdoptCandidate: (sceneId: number, versionId: string) => void;  // P1-8 联动，可先空实现
  onApplyOverride: (ids: number[], patch: { imagePrompt?: string; imagePromptZh?: string; videoPrompt?: string }) => void;
}
```

**批量图片生成**：`onBatchGenerateImages` 在 `split-scenes.tsx` 里复用 `handleGenerateSingleImage`（与既有视频批量 handler 同构：串行/限并发、逐镜汇总、`readFinalStatus` 式读终态）——**这是回补能力的关键实现，逻辑全部复用，不新造生成路径**。

### 5.2 生成器读取覆盖（改造点，最小侵入）

> **骨架状态（2026-10）**：本节的纯逻辑层已落地为 `src/lib/shot-table/prompt-overrides.ts`（`resolveEffectivePrompt` / `applyOverrideToShots` / `filterShots` / `sortShots`，18 个单测全绿，不依赖既有文件）。**尚未接入**的部分按本设计文档执行：`SplitScene.promptOverrides` 可选字段、生成器读取点、表格视图组件。

`split-scenes.tsx` 的 `handleGenerateSingleImage` / `handleGenerateSingleVideo` 与 P0 提示词装配处，读取顺序改为：

```
effectivePrompt = scene.promptOverrides?.imagePrompt
               ?? (表格全局覆盖若已应用到行，已写入 promptOverrides，此处天然生效)
               ?? scene.imagePrompt
```

即：**生成器只多读一个可选字段**，其余逻辑不动。全局覆盖「应用到所选行」时由 `onApplyOverride` 写入各行 `promptOverrides`（`source: 'table-global'`），生成器无需感知「全局」概念。

### 5.3 列定义（表格）

| 列 | 内容 | 说明 |
|---|---|---|
| ☑ | 选择 | 全选/反选；批量操作作用于选中行 |
| 缩略图 | 首帧图 + 状态角标 | 复用 `effectiveImageUrl`（`imageDataUrl → imageHttpUrl` 回退，同卡片）；P1-7 徽标可叠加 |
| 镜头 | `displayOrdinal` 序号 | 排序基准 |
| 景别 / 时长 | `shotSize` / `duration` | 只读 |
| 状态 | 首帧 + 视频 `GenerationStatus` | 失败行红色高亮 |
| 审查 | P1-7 `mediaReview.status` | blocked/warning/未审查；列可筛选排序 |
| 提示词 | 首帧提示词摘要 + 行级覆盖输入框 | 覆盖输入框失焦即存 `promptOverrides`（行级） |
| 操作 | 生成首帧 / 生成视频 / 对比（P1-8） | 逐行快捷操作，同卡片语义 |

---

## 6. 流程

### 6.1 全局覆盖「改一次而不是改 60 次」

```
表格顶部输入「电影感、冷色调」→ 全选/框选 → 「应用到所选行」
  └─ onApplyOverride(ids, { imagePrompt: 原值 + 追加文本 })   // 追加模式
       └─ 各行 promptOverrides 写入（source: 'table-global'）
            └─ 后续生成走 effectivePrompt（§5.2），imagePrompt 原值不动
```

追加/替换模式：输入框旁二选一；追加模式把文本接到既有提示词尾部，替换模式直接以覆盖值为准。生成优先级恒为 **行级 > 全局 > 既有**。

### 6.2 批量生成首帧（回补能力）

```
选中 N 镜 → 「批量生成首帧」
  └─ 跳过已 completed 且 promptOverrides/提示词未变者（幂等，与 P1-8 同语义）
       └─ 串行/限并发调用 handleGenerateSingleImage
            └─ 逐镜汇总 → 统一 toast（全部成功 / N/M 失败列清单，同视频批量 handler 文案风格）
```

### 6.3 返工操作台（联动，可先空实现）

```
「只看问题镜」筛选 → blocked 高亮 → 全选
  ├─ 批量生成候选版（P1-8 generateCandidate）→ 逐镜对比 → 采用
  └─ 或直接批量重跑（P1-8 rerunItems）
```

---

## 7. 迁移、兼容与错误处理

### 7.1 迁移

- **零破坏**：`promptOverrides` 可选，旧项目打开为 `undefined`，生成器走既有路径；
- 表格视图态不持久化，无迁移；
- 不写存量数据（不回填历史 override）。

### 7.2 错误与降级

| 情况 | 行为 |
|---|---|
| 覆盖输入非法（空值 + 替换模式） | 拒绝并提示「替换模式不能为空」，不写入 |
| 批量生成中个别失败 | 与既有批量视频 handler 一致：汇总成败清单，成功者保留 |
| 筛选/排序无结果 | 显示空态提示（当前筛选无镜头），不报错 |
| 视图切换时正在批量生成 | 批量任务不依赖视图；切换后进度从 store/任务中心续显 |
| P1-7/P1-8 联动未实现（先行落地） | 审查列显示「未接入」占位，操作列对应按钮隐藏 —— **不产生错误路径** |

### 7.3 回归红线

- 表格**不得修改** `imagePrompt` / `imagePromptZh` / `videoPrompt` / `imageDataUrl` 等既有字段（仅 `promptOverrides` 一个新键）；
- 视图切换**不得丢失**任何生成状态（同一 store 数据源）；
- 批量生成**必须**复用既有 handler 路径，不得新造第二个生成实现。

---

## 8. 验收要求（可测）

单测（`src/components/panels/director/__tests__/` 或 `src/lib/` 纯函数层）：

| # | 验收项 |
|---|---|
| A1 | 生成器读取优先级：行级 override > 全局（已应用为行级）> 既有 `imagePrompt`，三分支各一用例 |
| A2 | `onApplyOverride` 后断言 `imagePrompt` **逐字节不变**，仅 `promptOverrides` 出现 |
| A3 | 追加模式：覆盖值 = 既有提示词 + 追加文本；替换模式：覆盖值 = 输入文本 |
| A4 | 替换模式空值 → 拒绝且无任何写入 |
| A5 | 批量生成首帧：选中 3 镜、跳过 1 镜（已 completed 且输入未变）→ 模型调用 2 次 |
| A6 | 批量生成失败汇总：1 成功 1 失败 → 返回值含成功数与失败镜头号清单 |
| A7 | 筛选 blocked / warning / 未审查 / 全部 → 行集正确；排序 ordinal / review-score 正确 |
| A8 | 视图切换后：store 中生成状态与切换前完全一致（无丢失断言） |

界面验收：

| # | 验收项 |
|---|---|
| B1 | 工具栏卡片/表格切换流畅，数据实时一致 |
| B2 | 50 镜渲染无明显卡顿（无虚拟滚动依赖，先以直接渲染验收；超出 ~200 镜再加分页） |
| B3 | 失败行红色高亮、blocked 徽标醒目、筛选入口明显 |
| B4 | 全局覆盖「应用到所选行」后有明确成功提示（N 镜已更新） |
| B5 | 批量生成进度可感知（复用任务中心/既有进度文案），可取消 |

---

## 9. 分期落地

| 阶段 | 范围 | 依赖 |
|---|---|---|
| **v1（本文范围）** | 表格总览 + 视图切换 + 批量生成首帧/视频 + 全局/行级覆盖 + 筛选排序 | 无（复用既有 handlers） |
| v1.1 | 审查列接入 P1-7（批量审查按钮 + blocked 高亮排序） | P1-7 |
| v1.2 | 操作列接 P1-8（候选版生成 / 对比 / 采用）→ 表格成为「返工操作台」 | P1-8 |
| v1.3 | 覆盖历史（override 的版本留痕，联动 P1-8 mediaVersions） | P1-8 |

---

## 10. 与其它条目的关系

- **P1-7**：审查徽标列 + 批量审查入口；blocked 筛选是「返工闭环」的定位环节。
- **P1-8**：表格操作列的候选版/对比/采用；「只看问题镜 → 批量候选版」是返工闭环的执行环节。
- **P1-4**：批量生成统一走 item 化后（P1-8），表格的批量操作直接映射到 `rerunItems` / `batch-manifest`，本设计的批量层成为其 UI。
- **P1-3**：批量生成的成本汇总在表格底部展示（联动后）。
- **P2**：不影响；表格是本地视图，与多用户/云侧无关。

---

## 11. 交付检查清单

- [ ] `SplitScene` 既有字段零改动，仅新增可选 `promptOverrides`
- [ ] 生成器只新增「读 `promptOverrides`」一处改造，其余路径不动
- [ ] 批量图片生成复用 `handleGenerateSingleImage`，无新生成实现
- [ ] 视图切换零状态丢失（同一 store 数据源）
- [ ] 回归红线（§7.3）有断言覆盖
- [ ] 表格视图态（选中/筛选/排序/未应用输入）不持久化
- [ ] `docs/fusion-design/README.md` 已加入 P1-9 索引
