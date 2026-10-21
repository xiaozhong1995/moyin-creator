# P1-8 槽位级返工：item 绑定分镜行 + A/B 对比 + 版本快照

> **编号说明**：本文是 `P1-4 可恢复批处理` 的**实现级深化**，聚焦三件事：① 把批次 item **显式绑定到 `SplitScene`（分镜行）**；② 候选版 **A/B 对比选优**；③ 镜头级版本历史与**项目级快照回滚**。若项目希望并入 P1-4 文档，本文的 §4–§8 可直接作为其规格章节；本文独立成篇仅为保持每份设计可独立评审。
>
> **状态**：**P1 implementation-ready（实现级）**。依赖：P1-4 的队列/限流/去重部分（本文引用其文档，不重复设计）、P1-7 的 `mediaSourceHash` / `reviewId`（本文按已存在引用）。

---

## 1. 决策与完成定义

### 1.1 解决什么问题

今天的返工体验（已核实代码）：

| 现状 | 证据 |
|---|---|
| `lib/ai/batch-processor.ts`（498 行）是**无状态函数式分批器**：`items → Map<itemKey, result>`，只做 token 分批、批级重试、批失败隔离；**没有持久 item 状态，没有选择性重跑** | §3.1 |
| 单媒体任务有生命周期（`media-task-lifecycle.ts`：`submitting → polling → completed/failed/cancelled`，`checkpoint.itemIds` 已存在），但**绑定对象是远程任务号，不是分镜行** | §3.2 |
| `SplitScene.imageDataUrl` 是**单一值语义**：重新生成会覆盖旧图。分镜卡在有图后**没有「重新生成首帧」入口**（按钮区只剩生成视频/重新生成视频） | §3.3 |
| **没有镜头级版本历史**、**没有 A/B 对比**、**没有项目级快照/回滚**（`grep` `snapshot/版本历史/rollback` 仅命中 `media-task-lifecycle.ts` 与 memory 测试） | §3.4 |
| `script-store.replaceEpisodeShots(..., expectedUpdatedAt, ...)` 已有**乐观并发（CAS）**语义，可作为回滚与冲突检测的基础 | §3.5 |

后果对一般创作者是具体的：**「第 7 镜翻车了」= 重新生成 = 整批重跑（或手动覆盖）+ 旧图直接没了 + 改坏了回不去**。§18 缺口分析把这一段称为「返工闭环」缺了「对比」与「回滚」。

### 1.2 完成定义

- **只补第 7 镜**：12 镜中有 1 镜失败/被拒 → `rerunItems` 只重跑该镜，**其他镜不重新覆盖**；
- 失败恢复：应用重启后，`running` 且有 `providerHandle` 的 item 自动恢复轮询；无 `providerHandle` 的标记 `interrupted`，可一键重跑；
- 重新生成首帧 = **生成候选版，不覆盖当前版**；候选版可与当前版 **A/B 滑杆对比**，用户点「采用」才提升；
- 每镜保留最近 K 版（默认 8）供回滚；**「改坏了能回到上一版」** 一键完成；
- **项目级快照**：手动 + 自动轮转（最近 20 份、最短间隔 5 分钟）；**恢复前自动备份当前状态**；恢复后旧引用仍可追溯；
- 快照与版本**只含业务字段与媒体引用，不含媒体字节**（防止项目目录爆炸）；
- 回归红线：**任何返工操作不得改动** `imagePrompt`/`videoPrompt`/`script-store` 业务字段；媒体引用受删除保护。

---

## 2. 能力来源与设计取舍

### 2.1 借鉴影策的部分

| 影策机制 | 证据 | 吸收到魔因 |
|---|---|---|
| 批次 item 状态机 | `CanvasGenerationBatchItemStatus`：`waiting → submitting → queued → running → succeeded/failed/cancelled`；结果按槽位**原地回写**（`StoryboardRow.imageNodeId/videoNodeId`） | `ShotGenerationItem` 状态机对齐该序列；结果回写到 `SplitScene` 对应帧字段 |
| 任务占位 | `StoryboardRow.imageNodeId`（槽位与任务解耦：任务失败不影响槽位占位） | item 绑定 `sceneId + target`，任务失败**不置空**当前图 |
| A/B 对比节点 | `CompareNodeContent`（`web/src/components/canvas/nodes/compare-node.tsx`）：双图滑杆对比；**分割位置是组件内临时 state，不落 metadata**（源码注释：「看的时候临时挪一下，不是画布内容」） | 分镜卡上的「对比模式」同样**纯临时 UI 态**，不落库；持久化的只有「采用」结果 |
| 快照 | 每画布最近 20 份、最短间隔 5 分钟、冲突时停止自动提交并保留草稿、恢复前先备份当前内容、历史引用媒体受删除保护 | §4.3 / §5.3 照搬这五条 |

**不吸收**：影策的槽位与「节点端口」耦合（`row:${row.id}` 端口语义依赖画布），魔因没有画布，直接绑定 `SplitScene.id` 即可获得同样语义；影策版本核对是服务端职责，魔因用本地 `updatedAt` CAS。

### 2.2 三个关键取舍

1. **A/B 对比不落库**（引影策源码注释）：滑杆位置、对比对象都是临时 UI 态；只有「采用」动作写库。这避免为临时交互发明持久化协议。
2. **快照不包含媒体字节**：图片是本地文件（`lib/image-storage.ts` 落盘 `localPath`），快照只记录引用与元数据；媒体生命周期仍归 media-store 管，删除走引用检查（与 P1-6 的引用计数同源，此处给出最小实现）。
3. **「重新生成首帧」= 生成候选版而非覆盖**：今天的分镜卡没有重新生成首帧入口（§3.3），本设计补入口但把它导向候选版 + 对比流程，**从机制上杜绝「旧图悄悄没了」**。

---

## 3. 现状盘点（已核实）

### 3.1 `batch-processor.ts` 是无状态分批器

- `ProcessBatchedOptions<TItem, TResult>`：`buildPrompts(batch) → {system, user}`、`parseResult(raw, batch) → Map<itemKey, result>`、`mergeResults`；
- 硬顶 60K token、批级重试最多 2 次（指数退避 3s）、单批失败不影响其他批（部分成功返回）；
- **没有** item 持久状态、没有 manifest、没有选择性重跑、没有断点恢复 —— 这正是 P1-4 要改的。

### 3.2 `media-task-lifecycle.ts` 已有「任务生命周期」但绑定远程任务

- `checkpoint.itemIds` 已存在（存入 `[remoteTaskId]`）；
- `resumePersistentMediaTask(taskId)` 已按 provider 恢复轮询；`registerMediaRecoveryProvider(providerId, fetchStatus)` 已有多 provider 恢复注册机制 —— **恢复基础设施已存在**，缺的是「item 与分镜行绑定」。

### 3.3 `SplitScene` 单一值语义 + 无重新生成首帧入口

- `imageDataUrl`（:102）是单一值；`updateSplitSceneImage(sceneId, imageDataUrl, width, height, httpUrl)`（director-store.ts:409）直接覆盖；
- `split-scene-card.tsx`：有图分支的按钮区是「生成视频 / 重新生成（视频）」（:838-842），**没有重新生成首帧**；
- 换首帧的唯一途径是「上传/素材库选择器」（`onUploadImage`，:780 附近）—— 也是覆盖语义；
- 实测今天的「重新生成首帧」走的是 `handleRemoveImage`（split-scenes.tsx:568）：**先清空 `imageDataUrl` → 再点「生成图片」**。旧图在第一步就无痕消失，没有任何恢复途径 —— 这正是 §1.1 说的「删图重来」危险 UX 的直接证据。

### 3.4 无版本、无快照

- `grep` `snapshot|版本历史|rollback|revert` 仅命中 `media-task-lifecycle.ts` 与 memory 测试；
- 无 `ShotMediaVersion`、无快照仓储、无恢复入口。

### 3.5 `script-store` 已有乐观并发基础

- `replaceEpisodeShots(projectId, episodeId, expectedUpdatedAt, shots): boolean`（script-store.ts:108）：`project.updatedAt !== expectedUpdatedAt` 时**拒绝写入并返回 false**；
- 项目级 `updatedAt` 就是现成的「项目版本号」——快照恢复后 `updatedAt` 变化，既有 CAS 自动生效，无需新协议。

---

## 4. 数据结构

### 4.1 批次 item（`src/types/batch.ts` 新增）

```ts
/** item 状态机，对齐影策 CanvasGenerationBatchItemStatus 与既有 TaskStatus */
export type ShotItemStatus =
  | 'waiting' | 'queued' | 'running'
  | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';

export type ShotItemTarget = 'first-frame' | 'end-frame' | 'video';

export interface ShotGenerationItem {
  itemId: string;                       // itm_<uuid>
  batchId: string;
  sceneId: number;                      // ← 显式绑定 SplitScene.id（本设计的核心差异）
  episodeIndex?: number;
  target: ShotItemTarget;
  status: ShotItemStatus;
  /** 幂等键：prompt + 媒体 + rubric/模型 相关内容（复用 P1-7 input-hash 思路） */
  inputHash: string;
  /** 该 item 产出的媒体内容哈希（P1-7 mediaSourceHash），用于「图已变则旧结论作废」 */
  mediaSourceHash?: string;
  artifactIds: string[];                // P1-7 reviewId / 规划 artifactId 均可入列
  reviewId?: string;                    // 挂最近一次 P1-7 审查
  providerHandle?: { providerId: string; remoteTaskId: string; submittedAt: number };
  error?: { code: string; message: string; retryable: boolean };
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
}

export interface BatchManifest {
  batchId: string;
  projectId: string;
  episodeIndex?: number;
  /** 触发原因：manual | review-blocked | episode-regen | resume */
  trigger: string;
  items: ShotGenerationItem[];
  createdAt: number;
  completedAt?: number;
}
```

### 4.2 镜头级版本（`SplitScene` 可选扩展，既有字段零改动）

```ts
export interface ShotMediaVersion {
  versionId: string;                    // vrs_<uuid>
  target: ShotItemTarget;
  /** 引用既有字段的取值来源：优先本地路径，其次 HTTP URL */
  ref: string | null;                   // local path or URL（不含字节）
  mediaSourceHash: string;              // 复用 P1-7
  promptHash: string;                   // 生成该版时的提示词哈希
  source: 'generated' | 'uploaded' | 'candidate';
  artifactIds: string[];
  reviewId?: string;
  createdAt: number;
  note?: string;                        // 例如「采用自 A/B 对比」「回滚目标」
}

// SplitScene 末尾追加：
export interface SplitScene {
  // ...既有字段全部不动...
  /** 本镜版本历史（最近 K 版，默认 8；旧版淘汰时写入 events 而非静默丢弃） */
  mediaVersions?: ShotMediaVersion[];
  /** 当前生效版本在 mediaVersions 中的 id；无则说明版本列表未启用 */
  activeVersionId?: string;
}
```

**语义**：`imageDataUrl` 等既有字段仍是**当前生效值**（冻结协议不动）；`mediaVersions` 是可选扩展。回滚 = 把某版 `ref` 提升回 `imageDataUrl`（走 `updateSplitSceneImage`），同时 `activeVersionId` 更新、`note: 'rollback-to-vrs_x'`。

### 4.3 项目级快照（`src/lib/snapshot/` 新增）

```ts
export interface ProjectSnapshot {
  snapshotId: string;                   // snp_<uuid>
  projectId: string;
  reason: 'manual' | 'auto' | 'pre-restore';   // pre-restore = 回滚前自动备份
  createdAt: number;
  /** 序列化的核心业务字段：script-store + director-store（含 mediaVersions 引用）+ 角色/场景库引用 */
  payload: {
    schemaVersion: 1;
    script: unknown;                    // 各 store 业务数据的可序列化切片
    director: unknown;
    libraries: unknown;
    /** 本快照引用的媒体引用清单（localPath/URL），用于删除保护 */
    mediaRefs: Array<{ path: string; usedBy: string }>;
    updatedAt: number;                  // 拍快照时的 project.updatedAt（CAS 基线）
  };
}
```

**轮转策略**：每个项目保留最近 **20** 份，自动快照最短间隔 **5 分钟**；`pre-restore` 快照不受轮转淘汰（回滚痕迹必须可追溯）。

---

## 5. 接口合同

### 5.1 槽位级返工（`src/lib/batch/rework-service.ts` 新增）

```ts
export interface RerunItemsInput {
  projectId: string;
  itemIds: string[];                    // 只重跑这些；空数组 = 全部未完成
  force?: boolean;                      // true 时忽略「succeeded 且 inputHash 未变」的复用
  signal?: AbortSignal;
}
export interface RerunItemsResult {
  rerun: number;
  reused: number;                       // inputHash 相同且 succeeded → 跳过
  failed: number;
  taskId: string;
}
export async function rerunItems(input: RerunItemsInput): Promise<RerunItemsResult>;

/** 恢复：扫描 manifest，running+providerHandle → poll；无 handle → interrupted */
export async function resumeInterruptedBatches(projectId: string): Promise<number>;
```

**注册**：`TaskKind` 增加 `'shot-rework'`（`types/task-center.ts` 联合扩展），`default-task-handlers.ts` 增加 `registerTaskHandler('shot-rework', ...)` —— 沿用既有 handler 签名。

### 5.2 候选版生成（`src/lib/batch/candidate-service.ts` 新增）

```ts
export interface GenerateCandidateInput {
  projectId: string;
  sceneId: number;
  target: ShotItemTarget;               // 默认 'first-frame'
  /** 可选：P1-7 审查建议注入（A2 修正版生成由 P1-7 revision-planner 产出草案，此处按草案生成） */
  promptOverride?: { imagePrompt?: string; imagePromptZh?: string };
  signal?: AbortSignal;
}
export async function generateCandidate(input: GenerateCandidateInput): Promise<ShotGenerationItem>;
```

**硬约束**：候选版**不写** `imageDataUrl`；只新增 `mediaVersions` 一条 `source: 'candidate'` + 返回 item。采用动作由对比 UI 显式触发。

### 5.3 对比与采用（`src/lib/batch/compare-service.ts` + store action）

```ts
/** 对比模式：纯组件内临时态，本函数只负责取「当前版 vs 候选版」的引用，不写任何状态 */
export function getComparePair(scene: SplitScene): { current: string; candidate: string } | null;

// director-store 新增（既有 updater 不动）：
adoptVersion(sceneId: number, versionId: string): void;
// 校验 versionId 存在 → updateSplitSceneImage(ref 对应值) → activeVersionId 更新 → mediaVersions 中该版 note='adopted'
// 若 ref 为 null（媒体已删除）→ 拒绝并提示引用丢失
```

### 5.4 快照与回滚（`src/lib/snapshot/snapshot-service.ts` 新增）

```ts
export interface CreateSnapshotInput {
  projectId: string;
  reason: 'manual' | 'auto' | 'pre-restore';
}
export async function createProjectSnapshot(input: CreateSnapshotInput): Promise<ProjectSnapshot>;

export interface RestoreSnapshotInput {
  projectId: string;
  snapshotId: string;
  signal?: AbortSignal;
}
export async function restoreProjectSnapshot(input: RestoreSnapshotInput): Promise<{
  restored: true;
  preRestoreSnapshotId: string;         // 恢复前自动备份
  changedStores: string[];
}>;

export async function listProjectSnapshots(projectId: string): Promise<ProjectSnapshot[]>;
/** 删除保护：快照/版本引用的媒体删除前必须调用；有引用则拒绝并返回来源 */
export function assertMediaNotReferenced(path: string): { ok: true } | { ok: false; usedBy: string[] };
```

**恢复时序**：`createProjectSnapshot(pre-restore)` → 校验 snapshotId 存在 → 逐 store 写回 payload → `updatedAt` 更新（CAS 基线变化）→ 记 events。冲突：若 payload 中某 store 的 `updatedAt` 与当前不一致，**仍恢复但标记 `CONCURRENT_EDIT` warning**（本地单机场景冲突概率极低，标记即可，不阻断）。

---

## 6. 流程

### 6.1 选择性重跑（只补第 7 镜）

```
rerunItems([itm_7])
  ├─ 校验 item 属于 projectId；不在 → 返回失败明细
  ├─ 幂等：inputHash 与既有 succeeded item 相同且 !force → reused++
  ├─ enqueuePersistentTask({ kind: 'shot-rework', scope: { sceneId } })
  └─ handler：
       ├─ item.status = 'running'，progress 更新
       ├─ 复用既有图片/视频生成路径（image-generator / video 流程）
       ├─ 成功 → updateSplitSceneImage(...) 回写 + mediaVersions 新版本(source:'generated')
       ├─ 失败 → item.status='failed' + classifyTaskError；已成功项不触碰
       └─ 尊重 signal 取消；取消后 item='cancelled'，已完成镜保留
```

### 6.2 A/B 对比 → 采用

```
分镜卡「对比」→ getComparePair → 滑杆组件（临时态，不落库）
  ├─ 用户拖动滑杆 ← 组件内 state
  ├─ 用户点「采用候选版」→ adoptVersion(sceneId, versionId)
  │      └─ 校验 → updateSplitSceneImage → activeVersionId 更新 → 记录
  └─ 用户关闭面板 → 无任何持久化写入（回归红线断言）
```

### 6.3 回滚（改坏了能回去）

```
工具栏「版本历史」→ listProjectSnapshots + mediaVersions
  ├─ 镜头级：选旧版 → adoptVersion（同 A/B 采用路径，note='rollback-to-vrs_x'）
  └─ 项目级：选快照 → restoreProjectSnapshot
        ├─ createProjectSnapshot('pre-restore')   ← 恢复前备份
        ├─ 逐 store 写回，updatedAt 更新
        └─ 完成后提示「已恢复到 HH:mm；本次改动前的状态已保存为快照」
```

---

## 7. 迁移、兼容与错误处理

### 7.1 迁移

- **零破坏**：`mediaVersions`/`activeVersionId` 为可选字段，旧项目打开后为 `undefined`，仅表现为「无版本历史」；
- 不写存量数据：升级不为旧图补版本（「本次改动之前的节点不回填」的一贯原则）；
- 新存储键（`_p/{projectId}/batch-manifests.json`、`_p/{projectId}/snapshots/`）为新增，`storage-migration.ts` 无需改动。

### 7.2 错误与降级（禁止静默降级）

| 情况 | 行为 |
|---|---|
| `rerunItems` 传不存在的 itemId | 返回失败明细，**不静默跳过** |
| 恢复时 provider 已失效（远程任务查无） | item=`failed`（`retryable: true`），提示「供应商任务已丢失，可重跑」 |
| `adoptVersion` 时 `ref` 为 null（媒体被删） | 拒绝并提示引用丢失，**不写空值** |
| 快照 payload 与当前 store 结构不兼容（跨版本升级后） | 拒绝恢复，提示「快照来自旧版本」；`pre-restore` 仍会生成 |
| 快照文件损坏（JSON 解析失败） | 该快照标记损坏并可删除，不影响其他快照 |
| 自动快照间隔内重复触发 | 合并为一次（以最后一次状态为准），避免写放大 |
| 媒体删除时被快照/版本引用 | `assertMediaNotReferenced` 拒绝并返回来源清单（提示先去快照/版本中解除） |

### 7.3 回归红线（全程断言）

- 返工/对比/回滚**不得修改** `imagePrompt` / `imagePromptZh` / `endFramePrompt*` / `videoPrompt*` / `script-store` 任何业务字段；
- 对比模式**零持久化写入**（滑杆位置、对比对象均为临时态）；
- 候选版生成**不写** `imageDataUrl`（只有 `adoptVersion` 写）。

---

## 8. 验收要求（可测）

单测（`src/lib/batch/__tests__/`、`src/lib/snapshot/__tests__/`）：

| # | 验收项 |
|---|---|
| A1 | 12 镜批次中第 7 镜失败 → `rerunItems([itm_7])` 模型调用计数为 1，其余 11 镜状态不变 |
| A2 | 幂等：已 `succeeded` 且 `inputHash` 未变的 item 重跑 → `reused++`，无模型调用 |
| A3 | `force: true` → 忽略幂等，实际重跑 |
| A4 | 模拟重启：`running` + `providerHandle` 的 item → `resumeInterruptedBatches` 恢复轮询；无 handle → `interrupted` 且可重跑 |
| A5 | `generateCandidate` 后断言 `imageDataUrl` **逐字节不变**，仅 `mediaVersions` 新增 `candidate` 版 |
| A6 | 对比模式开启/拖动/关闭全程 → store 深比较无任何变化（零持久化断言） |
| A7 | `adoptVersion` 后 `imageDataUrl` 更新、`activeVersionId` 更新、`mediaVersions` 中该版 `note='adopted'` |
| A8 | `ref: null` 时 `adoptVersion` 拒绝，报错含「引用丢失」 |
| A9 | 快照轮转：第 21 份创建后第 1 份被淘汰；`pre-restore` 快照不被淘汰 |
| A10 | `restoreProjectSnapshot` 前后：先产生 `pre-restore` 快照；恢复后 `script-store.updatedAt` 变化；`replaceEpisodeShots` 旧 `expectedUpdatedAt` 调用返回 false（CAS 生效） |
| A11 | `assertMediaNotReferenced`：被引用媒体删除被拒，返回来源清单；解除引用后可删 |
| A12 | 快照 payload 不含媒体字节（仅 refs），断言 payload 体积 < 1MB 边界（示例项目） |

界面验收：

| # | 验收项 |
|---|---|
| B1 | 分镜卡出现「重新生成首帧」入口（有图状态下），点击后进入候选版生成而非覆盖 |
| B2 | 「对比」面板：滑杆可拖动、A/B 标签清晰、关闭后状态复原（无残留） |
| B3 | 「版本历史」列出镜头级版本 + 项目级快照两类入口，一目了然 |
| B4 | 回滚完成后有明确提示（时间 + 已备份快照 id），且界面数据与快照一致 |
| B5 | 批量重跑进度可见、可取消；取消后已完成镜结果仍在 |

---

## 9. 分期落地

| 阶段 | 范围 | 依赖 |
|---|---|---|
| **v1（本文范围）** | item 绑定 `SplitScene` + `rerunItems` 选择性重跑 + 候选版生成 + A/B 对比 + 镜头级 `mediaVersions` + 项目级快照/回滚 + 引用保护 | P1-4 队列部分（或先以串行执行落地，再并入队列） |
| v1.1 | 与 P1-7 联动：审查 `blocked` 的镜一键进入「候选版 → 对比 → 采用」链路 | P1-7 |
| v1.2 | 与 P1-6 联动：跨项目共享素材的快照版本对齐（快照引用与共享引用同一计数表） | P1-6 |
| v1.3 | 恢复去重与限流正式并入 `task-queue.ts`（P1-4 剩余部分） | P1-4 |

---

## 10. 与其它条目的关系

- **P1-4**：本文是它的实现级深化，只覆盖「item 绑定分镜行 + 选择性重跑 + 恢复」三件事；队列优先级/限流/跨设备锁等按 P1-4 文档，**本文不重复设计**。
- **P1-7**：`mediaSourceHash` / `reviewId` 直接进入 `ShotGenerationItem`；审查 `blocked` → 候选版（P1-7 `revisionDraft` 作为 `promptOverride` 输入）→ 对比 → 采用。三个机制串成 §18 说的「返工闭环」：**定位（审查）→ 重跑（槽位候选版）→ 对比（A/B）→ 回滚（版本/快照）**。
- **P1-3 成本统计**：每次重跑/候选版生成都在 item 上产生 `providerHandle` 与计时，P1-3 接 `UsageRecord` 时天然覆盖「重试成本」。
- **P1-6**：快照的媒体引用保护与共享素材引用计数同源，v1.2 合并为一张表。
- **P2**：不影响；无限画布（P2-6）即使未来引入，本设计的 `mediaVersions`/快照在业务层仍然成立（画布只是新的展示层）。

---

## 11. 交付检查清单

- [ ] `SplitScene` 既有字段零改动，仅新增可选 `mediaVersions` / `activeVersionId`
- [ ] `script-store` / `director-store` 既有 updater 未改（`adoptVersion` / `setMediaReview` 是新增函数）
- [ ] `batch-processor.ts` 的既有调用方（P0-0/P0-2 handlers）行为不变（item 化是**叠加**，不是替换）
- [ ] `TaskKind` 联合扩展只增不改；`media-task-lifecycle` 恢复机制复用而非重写
- [ ] 快照不落媒体字节；引用保护有断言覆盖
- [ ] 回归红线（§7.3）有断言覆盖
- [ ] 对比模式零持久化写入有深比较断言
- [ ] `docs/fusion-design/README.md` 已加入 P1-8 索引
