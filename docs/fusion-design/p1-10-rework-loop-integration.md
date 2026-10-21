# P1-10 返工闭环集成规格：审查 → 候选版 → 对比 → 采用 → 快照

> **编号说明**：本文是 P1-7 / P1-8 / P1-9 三份实现级设计的**集成规格**，只定义三者的衔接契约与端到端流程，**不重复**各文档已定义的数据结构与接口（引用其编号）。三份文档各自可独立落地，本文是它们合体后的正确性保证。
>
> **状态**：**P1 implementation-ready（实现级，衔接层）**。

---

## 1. 为什么需要这份集成规格

P1-7（怎么看结果）、P1-8（坏了怎么办）、P1-9（批量操作台）各自完整，但拼接处有三个真实问题：

1. **hash 定义重复**：P1-7 定义 `mediaSourceHash` / `inputHash`，P1-8 的 `ShotGenerationItem` 也声明 `inputHash`/`mediaSourceHash`。若两处各写一个函数，同一张图会出现**两个不一致的哈希**，幂等、过期判定、快照引用全部错乱。
2. **reviewId 双挂载**：P1-7 把结论挂 `SplitScene.mediaReview`，P1-8 的 item 也带 `reviewId`。谁是真源？不定义会导致「采用候选版后审查结论跟着谁走」含糊。
3. **两条「采用」路径**：P1-7 有 `applyMediaReviewRevision`（采用**提示词草稿**），P1-8 有 `adoptVersion`（采用**媒体版本**）。不区分就会把「采用新提示词」与「采用新图」混成一步，破坏冻结协议。

本文解决这三处，并给出端到端流程、依赖图与集成测试。

---

## 2. 端到端流程（返工闭环全景）

```
[1] 批量审查（P1-7 reviewShots）        ← 表格「批量审查」（P1-9 onBatchReview）
      └─ 产出 SplitScene.mediaReview（issues + status）
[2] 定位（P1-9 筛选 blocked/warning）   ← 表格「只看问题镜」
[3] 候选版生成（P1-8 generateCandidate）
      ├─ promptOverride ← P1-7 planRevisionFromReview 的 revisionDraft（提示词草稿）
      └─ 产出 ShotMediaVersion(source:'candidate')，不覆盖当前版
[4] 对比（P1-8 getComparePair + 滑杆，零落库）
[5] 采用（二选一，见 §3.4）
      ├─ adoptVersion(媒体版)           ← 「采用这张图」
      └─ applyMediaReviewRevision(提示词草稿)  ← 「采用这版提示词」（可选，两者可独立）
[6] 记录（P1-8 mediaVersions + 项目快照）
      ├─ 采用后该镜旧 review 标 superseded（P1-7 过期规则）
      └─ 关键节点 createProjectSnapshot('manual')（P1-8 §4.3）
[7] 回滚（P1-8 restoreProjectSnapshot / adoptVersion 旧版）
      └─ 审查结论随快照回到历史版本（§3.5）
```

步骤 1→5 每步都可独立执行、可跳过：**没有审查也能候选版；没有候选版也能直接重跑（rerunItems）**。集成规格不制造新的强制链路。

---

## 3. 跨文档契约统一（本规格的核心）

### 3.1 hash 归一：只有一个 `input-hash.ts`

- **决策**：`mediaSourceHash` / `promptSourceHash` / `inputHash` 全部以 **P1-7 的 `src/lib/media-review/input-hash.ts` 为唯一实现**；
- **改造**：P1-8 的 `ShotGenerationItem` 引用同一函数（其 §4.1 原文「复用 P1-7 input-hash 思路」升级为「**调用同一函数**」）；
- **约束**：任何新调用点不得复制哈希逻辑；`canonicalJson`/`canonicalHash`（`src/lib/story-planning/hash.ts`）是底层原语，唯一允许直接引用。
- **验证**：同一张图在 P1-7 审查、P1-8 item、P1-9 表格三处得到**相同字符串**（集成测试 IT1）。

### 3.2 reviewId 真源：`SplitScene.mediaReview` 是当前结论，item.reviewId 是历史引用

| 位置 | 语义 | 写入时机 |
|---|---|---|
| `SplitScene.mediaReview` | **真源**：该镜**当前生效**的审查结论 | 每次审查完成（P1-7 §5.4） |
| `ShotMediaVersion.reviewId` | 该版本**生成时所依据**的审查 | `adoptVersion` 时从被采用版本拷贝 |
| `ShotGenerationItem.reviewId` | 该次生成所用的审查（过程态） | item 创建时 |

- `adoptVersion` 成功后：`SplitScene.mediaReview` **保持当前审查不变**（采用的是图，不是重新审查）；旧结论由 P1-7 过期规则（`mediaSourceHash` 变化）自然标记 `superseded`；
- 因此「采用后要不要重审」由用户决定（表格提供「采用后重审」可选项，默认关——与「不自动付费」原则一致）。

### 3.3 提示词覆盖：`promptOverrides`（持久）与 `promptOverride`（调用参数）的分工

| 概念 | 位置 | 生命周期 | 用途 |
|---|---|---|---|
| `promptOverride`（参数） | P1-8 `generateCandidate` 入参、P1-7 `revisionDraft` | 单次调用 | 候选版生成时**临时**替换提示词，不落任何字段 |
| `promptOverrides`（字段） | P1-9 `SplitScene.promptOverrides` | 持久 | 「应用到所选行」后的**常驻**覆盖，影响后续所有生成 |

**转换规则**：候选版生成**不写** `promptOverrides`；用户采用候选版**且**希望其提示词成为常态 → 才由表格「采用并应用提示词」动作写入（一次显式操作）。这保持 P1-9「临时态不落库、显式动作才落库」原则在集成层成立。

### 3.4 两条采用路径分离（修正 P1-7/P1-8 的接口重叠）

| 动作 | 写什么 | 不写什么 |
|---|---|---|
| `adoptVersion(sceneId, versionId)`（P1-8） | `imageDataUrl` / `activeVersionId` / `mediaVersions[].note` | **不碰** `imagePrompt*` |
| `applyMediaReviewRevision(sceneId)`（P1-7） | `imagePrompt*`（= `revisionDraft.proposedValue`，含冲突检测） | **不碰** `imageDataUrl` / `mediaVersions` |

**联动推荐**（表格「采用候选版」复合动作，默认拆两步，提供「同时应用提示词」勾选）：
1. 先 `adoptVersion`（图生效）；
2. 勾选时再 `applyMediaReviewRevision`（提示词生效）。
两步任何一步失败互不影响，各自可回滚（`adoptVersion` 回滚 = 选旧版；提示词回滚 = P1-8 版本历史/快照）。

### 3.5 快照与审查/版本的交互

- 快照 payload（P1-8 §4.3）**显式包含** `mediaReview` 与 `mediaVersions`（它们是 `SplitScene` 的可选字段，随 director-store 切片序列化）；
- 回滚后：审查结论回到**历史版本**（正确——回滚的是当时状态）；
- **媒体引用缺失**：快照不含字节（§2.2 取舍），回滚后某镜 `ref` 指向的媒体文件可能已被删除 → 回滚时对每个 `mediaRefs` 做存在性检查，缺失镜标记「引用丢失」并列入回滚报告，**不静默留空图**；
- 快照引用的媒体删除保护 = P1-8 `assertMediaNotReferenced`（与 P1-6 共享引用计数表，v1.2 合并）。

### 3.6 软门一致

P1-7 审查是软门（不阻塞生成）；集成层**不得**把 blocked 变成硬门：表格筛选/高亮/排序都是建议性；「采用后重审」「审查后自动候选版」默认关。唯一例外：**设置项「硬门模式」**存在时（P1-7 §9 B6），阻塞发生在「生成视频」入口，且必须有明确原因弹层（问题清单可读，不是只给状态码——P1-7 §2.4 教训）。

---

## 4. 状态流转（`SplitScene` 相关字段完整生命周期）

```
imageDataUrl(初始)
  ├─ 生成 → mediaVersions.push(generated) + activeVersionId
  ├─ 审查 → mediaReview{status, issues}  (软门，不改任何媒体字段)
  ├─ blocked 且用户操作 →
  │      revisionDraft(P1-7, 提示词草稿)
  │      → generateCandidate(promptOverride=草稿) → mediaVersions.push(candidate)
  │      → getComparePair + 滑杆(零落库)
  │      → adoptVersion → imageDataUrl 更新 + activeVersionId + note
  │      →（可选）applyMediaReviewRevision → imagePrompt* 更新（冲突检测）
  │      → mediaSourceHash 变化 → 旧 mediaReview superseded
  └─ 回滚 → adoptVersion(旧版) 或 restoreProjectSnapshot
            → 审查结论随快照回历史；媒体缺失镜标「引用丢失」
```

**不变式**（集成测试强制）：
- `imageDataUrl` 只能被 `updateSplitSceneImage`（生成回写）或 `adoptVersion` 修改；
- `imagePrompt*` 只能被 `applyMediaReviewRevision` 或既有手动编辑修改；两者都不得出现在候选版/表格覆盖路径的写入面；
- `mediaReview.status` 由 `deriveReviewStatus`（P1-7）推导，任何 UI 不得直接改。

---

## 5. 实施顺序与依赖图

```
P1-9 v1（表格，无依赖） ────────────────┐
P1-7 v1（审查，无依赖） ──┐             │
P1-8 v1（槽位返工，v1 可串行落地）──┐    │
                                   ▼    ▼
联动层（本文 §2 流程）← P1-7 v1.1 + P1-8 v1.1 + P1-9 v1.1/v1.2
  ├─ 表格审查列 / 批量审查按钮（P1-9 v1.1）
  ├─ 表格候选版/对比/采用（P1-9 v1.2）
  ├─ 审查 blocked → 一键候选版（P1-8 v1.1）
  └─ 快照含审查/版本 + 引用保护合并 P1-6（P1-8 v1.2）
```

**推荐顺序**：先 `P1-9 v1`（最快见效、零依赖、回补能力），再 `P1-7 v1`（质量闭环），再 `P1-8 v1`（返工执行），最后联动层。每步都可独立发布。

---

## 6. 集成测试场景（端到端）

| # | 场景 | 断言 |
|---|---|---|
| IT1 | 同一张图依次走 P1-7 审查、P1-8 item、P1-9 表格 | 三处 `mediaSourceHash` 字符串一致 |
| IT2 | 审查 blocked → 生成候选版 → 对比 → 采用 | 采用后 `imageDataUrl` 更新、`activeVersionId` 更新、旧 `mediaReview` 变 `superseded`；`imagePrompt*` 不变 |
| IT3 | 采用候选版 + 勾选「同时应用提示词」 | `imageDataUrl` 与 `imagePrompt*` 都更新；两动作各自可回滚 |
| IT4 | 未勾选时 `applyMediaReviewRevision` 未执行 | `imagePrompt*` 逐字节不变 |
| IT5 | 提示词被手动改动后 `applyMediaReviewRevision` | 冲突拒绝，草稿保留（P1-7 A10 语义在集成层复验） |
| IT6 | 快照 → 回滚 | 审查结论回到历史版本；若某镜媒体已删 → 报告含「引用丢失」且不静默留空 |
| IT7 | 硬门模式：blocked 镜点「生成视频」 | 阻塞 + 原因弹层含问题清单（message/evidence/suggestedFix 非空） |
| IT8 | 采用后重审（勾选） | 触发 `reviewShots([sceneId])`；默认关时不触发 |

---

## 7. 附录 A：顺位 4/5 轻量设计（低优先，给方向不给完整规格）

按 §18.4 的判定，这两项价值较低或有替代品，**不建议进入实施队列**；为完整性给出设计方向与接入点。

### 7.1 顺位 4：本地字幕转写（whisper.cpp）

- **接入点**：Electron 主进程新增 IPC `whisper:transcribe`（`electron/main.ts` 已有 38 个 `ipcMain.handle` 模式）；复用影策做法：片段音频预处理为 16k mono wav → POST 本地 `whisper.cpp /inference`（verbose_json）→ 生成 SRT；
- **隐私**：全程本机，`CANVAS_WHISPER_BASE_URL` 式配置（影策未配置即明确失败的做法照搬）；
- **落点**：SRT 导出（对齐现有 `script/export-service.ts` 的打包目录），供外部 NLE 使用；不入时间线（魔因无后期轨）；
- **替代品**：剪映自动字幕是中文主流；本项差异化仅在「本地隐私 + 工具内闭环」。
- **若做**：分两步——① IPC + 单文件转写导出 SRT；② 批量转写（复用 P1-4 item 化）。

### 7.2 顺位 5a：提示词草稿分离

- P1-9 的 `promptOverrides` 已隐含「覆盖 vs 已提交」的分离语义；轻量补强：表格行内提示词编辑默认进 `promptOverrides`（草稿），显式「提交」才写 `imagePrompt`；
- 与 P1-8 `mediaVersions` 的 `promptHash` 结合即为「该版用了哪版提示词」的留痕；**不需要单独设计**。

### 7.3 顺位 5b：成本统计

- 引用既有 **P1-3 生成成本统计**（架构级，`docs/fusion-design/p1-3-generation-cost-statistics.md`），本集成规格只补接入点：**P1-7 审查调用**与 **P1-8 重跑/候选版**的每次调用在 `feature-router` 层记 `UsageRecord`（provider/model/计数），P1-3 落地时天然覆盖；不做计费/支付（P1-3 已明确）。

---

## 8. 交付检查清单

- [ ] 三份设计文档（P1-7/8/9）的编号、接口名在本规格中引用一致，未引入第四套命名
- [ ] hash 唯一实现（`src/lib/media-review/input-hash.ts`），无复制逻辑
- [ ] `adoptVersion` 与 `applyMediaReviewRevision` 写面互斥（§3.4 表）
- [ ] 软门在集成层未被升级为硬门（设置项除外）
- [ ] 快照含 `mediaReview`/`mediaVersions`；回滚报告含「引用丢失」分支
- [ ] IT1–IT8 已列入测试计划
- [ ] `docs/fusion-design/README.md` 已加入 P1-10 索引
