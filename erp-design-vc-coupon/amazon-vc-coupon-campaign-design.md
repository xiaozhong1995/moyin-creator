# Amazon VC Coupon Campaign 对象设计

> 本文是 Amazon VC Coupon 活动记录对象的定义 Release，不是按表、API 或页面复制出来的字段清单。它定义稳定的业务对象、属性（Property）、Relation、对象视图和下游消费边界。Gate、P0/P1/P2、责任人、版本和 Builder 授权只写入 `object-design-control.md`。

<!-- SYSTEM-DESIGN-BODY:START -->

## 1. 对象范围与建模原则

| 项目 | 结论 |
|---|---|
| 业务域与目标 | Amazon VC Coupon 管理：Spt 功能迁移到 OnePort，Coupon BI 界面升级为管理界面，支持优惠券创建、重新提交、查看提交进度 |
| 本期对象范围 | `amazon_vc.coupon_campaign`（VC Coupon 活动记录）|
| 不纳入本期的对象 / 信息 | 导出列表功能、操作前置校验、Coupon 操作 Skill（PRD 02.4 非目标）|
| 核心业务不变量 | 活动名称在同一站点+店铺下唯一；活动 ID 一旦由 Amazon 返回后不可改变；活动记录不可物理删除 |
| 建模取舍 | 独立对象：Activity 是一次 Excel 提交的完整记录，包含提交阶段状态（正在提交/失败），与 Coupon 对象（提交成功后的优惠券生命周期）分离。Activity 记录保留提交快照和 Amazon 反馈，支持重新提交。|

### 1.1 PRD 范围追溯

| PRD/Guard 章节与证据 | 业务概念 / 对象 | 本期处理 | Object/Relation 设计映射 | 缺失信息、影响与 Owner |
|---|---|---|---|---|
| PRD F01 Coupon 创建 | 通过 Excel 模板创建活动，Agent 对话提交，生成本地提交记录 | 纳入 | `amazon_vc.coupon_campaign` 创建记录，存储 Excel 快照 | 无 |
| PRD F02 正在提交/提交失败列表 | 活动名称级别记录，B 类（无 Amazon ID）→ A 类（有 Amazon ID）| 纳入 | `campaign_name` 业务键，`amazon_campaign_id` 可 NULL，字段更新升级 | 无 |
| PRD F02 数据源设计 | B 类：本地 Excel 提交快照；A 类：亚马逊活动表 | 纳入 | `excel_snapshot` 存储 B 类数据，`amazon_campaign_id` 存在时为 A 类 | 需确认数仓中 Amazon 活动表标识 |
| PRD F02 重新提交 | 提交失败后可重新提交，沿用原记录 | 纳入 | 同一 `campaign_name` 记录状态更新，不创建新记录 | 无 |
| PRD 03.3 依赖关系 | 依赖亚马逊 VC 官方 API | 纳入 | Amazon API 返回的 `amazon_campaign_id` 和反馈信息 | 无 |
| PRD 05 权限设计 | Agent 操作权限 + 界面按钮权限 | 纳入 | `created_by_id`、`created_by_name` 字段 | 无 |

## 2. 业务对象定义

### 2.1 对象清单与拓扑

| 编号 | 对象名称 / Object ID | 对象角色 | 一条记录代表什么 | 业务唯一键 | 生命周期 / 保留 | 本期结论 |
|---|---|---|---|---|---|---|
| 2.2 | VC Coupon Campaign / `amazon_vc.coupon_campaign` | 主对象 | 一次 Coupon 活动提交记录（活动名称级别），包含提交阶段的状态、Excel 快照和 Amazon 反馈 | `{store_id, campaign_name}` | 创建后永久保留，状态可从 pending → failed → completed | 纳入 |

### 2.2 VC Coupon Campaign（`amazon_vc.coupon_campaign`）

#### 对象卡片

| 项目 | 定义 |
|---|---|
| 对象名称 | VC Coupon Campaign（VC Coupon 活动记录）|
| 业务边界 | 一条记录代表一次 Excel 提交创建的 Coupon 活动，一个活动下可包含多张优惠券（Coupon）。记录粒度为活动名称级别。<br/>**包括**：活动提交阶段的状态（正在提交/提交失败/已完成）、Excel 提交快照、Amazon 返回的活动 ID 和反馈信息。<br/>**不包括**：单个优惠券（Coupon）的生效状态、预算使用情况（由 `amazon_vc.coupon` 对象管理）。|
| 业务唯一键 | `{store_id, campaign_name}`：同一店铺下活动名称唯一。`marketplace_code` 不再作为业务键成员——`store_id` 已隐含市场信息（一个店铺只归属一个市场），`marketplace_code` 是 `store_id` 的固有派生属性，不构成独立的唯一性维度。活动名称在 Agent 对话层生成并经用户确认后作为必填参数提交给 ERP（详见 Action Design `vc-coupon-create` §2.1 修正说明），格式如 `20260729-WGE-US-Summer-Discount`，创建后不可改变。|
| 幂等写入 | 按业务键创建时，若已存在则返回已有记录；不允许同一业务键重复创建。重新提交操作更新同一记录的状态和反馈字段，不创建新记录。|
| 生命周期 | **创建**（F01）：用户通过 Agent 对话提交 Excel，生成活动记录，初始状态为 `submitting`（正在提交，ERP 本地统一态），`amazon_campaign_id` 为 NULL（B 类）。<br/>**正在提交**：等待 Amazon 异步处理，状态保持 `submitting`。<br/>**提交失败**：Amazon 返回失败，状态变为 `failed`，记录反馈信息，可重新提交（重新提交后状态回到 `submitting`）。<br/>**提交成功**：Amazon 返回成功，`amazon_campaign_id` 更新为 Amazon 返回值（B 类 → A 类），状态变为 `completed`。活动记录永久保留，不可物理删除。<br/>**修正说明（v1.3）**：`pending_approval`/`pending_signature` 是 Amazon 侧的审批/签名子阶段，属于 Amazon 内部处理细节；PRD F02「状态机」原文仅定义 `正在提交/提交失败/提交成功` 三个状态，F02 列表字段说明"正在提交（pending approval & pending signature）"中的两个英文词只是对"正在提交"含义的注释，不是 PRD 要求 ERP 区分持久化的独立状态。ERP 在创建时无法得知 Amazon 会将其归入哪个子阶段，也不需要区分，因此 `status` 统一使用 `submitting`，不设 `pending_approval`/`pending_signature` 这两个值。|
| 管理边界 | **ERP 管理**：活动名称、站点、店铺、创建人、Excel 快照由 ERP 写入。<br/>**Amazon 返回**：`amazon_campaign_id`、`amazon_feedback`、状态（部分）由 Amazon API 异步返回后更新。|
| 主要 Relation | `coupon_campaign` 1:N `coupon`（§3.1）：一个活动包含多张优惠券。|

#### 属性定义

| 属性 / 字段 | 业务含义 | `base_type` | 事实归属 | 最终取值规则 | `editable` | 必填 / NULL 语义 | 筛选 / 排序 | 规则说明 |
|---|---|---|---|---|---|---|---|---|
| `campaign_name` | 活动名称，业务键之一 | `string` | ERP属性 | ERP 主存 | `true` | 必填，不可为 NULL | 支持模糊搜索、排序 | 在 Agent 对话层生成并经用户确认后作为必填参数提交，格式如 `20260729-WGE-US-Summer-Discount`，创建后不可改变；缺失时 Action 直接拒绝创建，ERP 不实现兜底生成规则 |
| `amazon_campaign_id` | Amazon 返回的活动 ID | `string` | 渠道事实 | MQ 消息队列 | `false` | 可为 NULL，B 类记录初始为 NULL | 支持精准搜索 | Amazon 异步处理成功后通过 MQ 返回，格式如 `A3I5UABVTXCUJD`。B 类记录初始 NULL，收到 MQ 消息后字段更新为 A 类。一旦赋值后不可改变。|
| `marketplace_code` | Amazon 市场/站点二位代码 | `string` | 派生属性 | 从共用 Store 对象派生 | `false` | 必填，不可为 NULL | 支持多选筛选 | 二位字符串代码，如 `US`/`CA`/`UK`/`DE`/`JP`。**派生规则**：创建 Campaign 时，通过 `store_id` 查询共用 Store 对象（Object ID 待确认，如 `amazon_vc.store` 或其他）获取 `marketplace_code` 字段（字段名待确认，可能是 `marketplace`、`market_code` 或 `site_code`），写入 Campaign 记录后不可改变。若 Store 对象不存在，拒绝创建 Campaign。不作为业务键成员——`store_id` 已隐含市场信息，二者是从属关系而非并列维度。**待确认**：共用 Store 对象的准确 Object ID、`marketplace_code` 在 Store 对象中的字段名、Store 对象不存在时的错误提示文案。|
| `store_id` | Amazon VC 店铺标识，业务键之一 | `string` | ERP属性 | ERP 主存 | `true` | 必填，不可为 NULL | 支持多选筛选 | 店铺稳定标识，如 `WGE-US`。用户创建时提供（前端传入），关联到共用 Store 对象。创建后不可改变。|
| `status` | 活动提交状态 | `string` | ERP属性 | ERP 主存 overlay Amazon API | `false` | 必填，不可为 NULL | 支持多选筛选、排序 | 枚举值见业务字典。初始为 `submitting`（ERP 本地统一态，创建时赋值，不区分 Amazon 内部审批/签名子阶段），Amazon 返回后更新为 `failed` 或 `completed`；重新提交后回到 `submitting`。|
| `excel_snapshot` | Excel 提交快照下载地址 | `string` | ERP属性 | ERP 主存 | `false` | 必填，不可为 NULL | 不支持 | 存储原始提交的 Excel 文件公网下载地址（URL），用于重新提交时下载原始文件。格式如 `https://cdn.example.com/uploads/coupon-20260729.xlsx`。|
| `amazon_feedback` | Amazon 反馈信息 | `string` | 渠道事实 | Amazon API | `false` | 可为 NULL | 不支持 | 提交失败时 Amazon 返回的错误信息。提交成功或尚未返回时为 NULL。|
| `created_by_id` | 创建人 ID | `string` | ERP属性 | ERP 主存 | `true` | 必填，不可为 NULL | 支持多选筛选 | ERP 操作者 ID，由 Action 写入 |
| `created_by_name` | 创建人姓名 | `string` | ERP属性 | ERP 主存 | `true` | 必填，不可为 NULL | 不支持 | ERP 操作者姓名，由 Action 写入 |
| `created_at` | 创建时间 | `datetime` | ERP属性 | ERP 主存 | `false` | 必填，不可为 NULL | 支持排序、时间范围筛选 | UTC 时间，精确到秒，由 ERP 在创建时写入 |
| `updated_by_id` | 最后更新人 ID | `string` | ERP属性 | ERP 主存 | `true` | 可为 NULL | 不支持 | 最后一次重新提交的操作者 ID。初始创建时为 NULL，重新提交后更新。|
| `updated_by_name` | 最后更新人姓名 | `string` | ERP属性 | ERP 主存 | `true` | 可为 NULL | 不支持 | 最后一次重新提交的操作者姓名。初始创建时为 NULL，重新提交后更新。|
| `updated_at` | 最后更新时间 | `datetime` | ERP属性 | ERP 主存 | `false` | 可为 NULL | 支持排序 | UTC 时间，精确到秒。初始创建时为 NULL，状态变更或重新提交后更新。|

#### 业务字典

| 所属属性 | 值编码 | 页面显示 | 业务含义 | 适用条件 / 演进规则 |
|---|---|---|---|---|
| `status` | `submitting` | 正在提交 | ERP 本地统一态，等待 Amazon 处理（含 Amazon 侧 pending approval / pending signature 等内部子阶段，ERP 不区分）| 初始创建或重新提交后的状态 |
| `status` | `failed` | 提交失败 | Amazon 返回提交失败 | Amazon 异步处理失败后更新 |
| `status` | `completed` | 已完成 | Amazon 返回提交成功，活动已创建，优惠券记录已流转至 `amazon_vc.coupon` | Amazon 异步处理成功后更新，活动记录进入终态 |

## 3. 对象关系（Relation / Link Type）

### 3.1 Relation Type 定义

| Relation ID | 源对象 | 源侧导航名称 | 目标对象 | 目标侧导航名称 | 关联键 / binding | 源侧 / 目标侧基数 | 业务含义与页面用途 |
|---|---|---|---|---|---|---|---|
| `campaign_to_coupon` | `amazon_vc.coupon_campaign` | `coupons` | `amazon_vc.coupon` | `campaign` | `Coupon.coupon_campaign_id = Campaign（ERP Object ID）` | 1:N | 一个活动包含多张优惠券。F03 详情页通过 Coupon 反向导航查询所属 Campaign 信息（活动名称、Amazon 活动 ID）。|

### 3.2 Relation 实例生命周期与写入语义

| Relation ID | 建立 | 更新 / 替换 | 解除 / 删除 | 并发、冲突与审计 |
|---|---|---|---|---|
| `campaign_to_coupon` | Campaign 提交成功后，数仓定时任务从 Amazon 同步 Coupon 数据，创建 Coupon 记录时建立关联（写入 `coupon_campaign_id` 为 Campaign 的 ERP Object ID）| 不支持更新或替换 | Campaign 和 Coupon 均永久保留，不支持解除关联 | Coupon 创建由定时任务触发，不存在并发冲突 |

## 4. 属性关系与对象视图

### 4.1 派生属性（跨对象聚合）

| Property | 所属对象 | 计算语义 | 计算来源 | 聚合 / 函数 | 依赖 Relation | 刷新与性能边界 | 写入边界 |
|---|---|---|---|---|---|---|---|
| `coupon_count` | `amazon_vc.coupon_campaign` | 活动下优惠券数量 | `amazon_vc.coupon` | COUNT | `campaign_to_coupon` | 读时计算或物化缓存 | 只读 |
| `coupon_names` | `amazon_vc.coupon_campaign` | 活动下优惠券名称列表（用于 F02 列表"优惠券名称 +N"效果）| `amazon_vc.coupon` | ARRAY_AGG(coupon_name) | `campaign_to_coupon` | 读时计算 | 只读 |

### 4.2 归约属性（同对象集合投影）

| Property | 所属对象 | 归约 / 选择语义 | 来源集合 | 并列与空值规则 | 只读 / 写入边界 |
|---|---|---|---|---|---|
| （不适用：`amazon_vc.coupon_campaign` 无 JSON/集合类属性，无需归约投影）| | | | | |

### 4.3 复合属性与最终值

| Property / 主题 | 所属对象 | 参与对象或 Property | 计算 / 判定规则 | 优先级、冲突与互斥 | 更新时机与时效 | Action 影响 |
|---|---|---|---|---|---|---|
| （不适用：`status`、`amazon_campaign_id` 的多源最终值规则已在 §5.1、§6.2 以 `overlay / latest_present` 说明；无跨对象异常/分类/资格判定）| | | | | | |

## 5. 读侧来源、最终值与下游交接

### 5.1 权威来源、最终值与新鲜度

| 对象 / 字段类别 | 权威 Source / 服务 | 行粒度与逻辑键 | 最终值与写入边界 | 新鲜度、延迟与缺失降级 | Query / Policy / Action / Audit 交接 |
|---|---|---|---|---|---|
| `amazon_vc.coupon_campaign` | ERP 主存 + MQ 消息队列 | 一行 = 一个活动（`{store_id, campaign_name}`）| ERP 主存优先，`amazon_campaign_id`、`amazon_feedback` 由 MQ 消息异步更新 | 实时写入，MQ 消息异步到达延迟通常 < 5 分钟 | Query 返回完整记录；Policy 基于 `created_by_id` 鉴权；Action 写入 `status`、`amazon_feedback`；Audit 记录状态变更 |

### 5.2 下游交接

| 下游消费方 | 消费对象 / Relation | 消费粒度与稳定键 | 可消费字段或业务事实 | 触发 / 更新时机 | 缺失、失败与版本兼容 |
|---|---|---|---|---|---|
| F02 列表页面（正在提交/提交失败）| `amazon_vc.coupon_campaign` | 活动级别，按 `{store_id, campaign_name}` 查询 | `campaign_name`, `amazon_campaign_id`, `marketplace_code`, `store_id`, `status`, `created_by_name`, `created_at`, `coupon_names` (派生)| 实时查询 | 必须返回完整记录；`amazon_campaign_id` 可为 NULL（B 类）|
| vc-coupon-campaign-resubmit Action | `amazon_vc.coupon_campaign` | 单条记录，按 `amazon_campaign_id` 或 `campaign_name` 定位 | `campaign_name`, `excel_snapshot`, `amazon_feedback`, `status` | Action 执行时读取，重新提交后更新 `status`、`updated_by_id`、`updated_at` | `status` 必须为 `failed`，否则拒绝重新提交 |
| `amazon_vc.coupon` 对象 | `campaign_to_coupon` Relation | 通过 `coupon_campaign_id`（Campaign 的 ERP Object ID）关联 | `campaign_name`, `amazon_campaign_id`, `marketplace_code`, `store_id` | Campaign 提交成功后，定时任务创建 Coupon 记录 | Campaign 必须存在且 `status=completed` |

## 6. 技术实现设计与构建交接

| 项目 | 内容 |
|---|---|
| Object ID / 目标模型 | `amazon_vc.coupon_campaign` / Definition 文件版本 v1.0 |
| 稳定业务键 | `{store_id, campaign_name}`，唯一性范围：全局。`store_id` 和 `campaign_name` 用户创建时提供。`marketplace_code` 不作为业务键成员，仅作为从 Store 派生的普通属性。迁移规则：无历史数据，首次创建。|
| 写入边界 | ERP Action（vc-coupon-campaign-create）写入 `store_id`、`campaign_name`，通过 `store_id` 查询 Store 对象派生 `marketplace_code`；ERP Action（vc-coupon-campaign-resubmit）更新 `status`、`updated_by_*`；MQ 消息消费者更新 `amazon_campaign_id`、`amazon_feedback`、`status`（部分）。|
| 兼容性与迁移 | 新对象，无兼容性影响。首次发布后，字段新增不影响现有消费者；字段删除或类型变更需兼容窗口。|

### 6.1 数据来源

| 数据来源 | 实现标识 | 类型与位置 | 一行代表什么 | 稳定键 | 提供哪些 Property / Relation 依据 | 用途 | 更新与异常处理 |
|---|---|---|---|---|---|---|---|
| ERP 主存 | 平台默认 | 平台默认 ERP 数据源 | 一条活动提交记录 | `{store_id, campaign_name}` | 所有 `editable: true` 字段（`campaign_name`、`store_id`）及系统字段（`created_by_*`、`updated_by_*`、`created_at`、`updated_at`）；派生字段 `marketplace_code` | Action 写入与 ERP 事实 | Object Runtime 维护 |
| 共用 Store 对象 | Object ID 待确认（如 `amazon_vc.store` 或其他）| ERP 对象 | 一条店铺记录 | `store_id` | `marketplace_code`（字段名待确认，可能是 `marketplace`、`market_code` 或 `site_code`）| 派生 `marketplace_code` | **查询逻辑**：创建 Campaign 时，通过 `store_id` 查询 Store 对象，获取 `marketplace_code` 相关字段值。**异常处理**：若 Store 对象不存在（按 `store_id` 查询返回 NULL），拒绝创建 Campaign，返回错误："店铺不存在，请检查店铺 ID"。**待确认**：Store 对象的准确 Object ID、`marketplace_code` 在 Store 对象中的字段名、是否需要额外权限验证。|
| MQ 消息队列 | （待确认 MQ Topic）| 消息队列 | Amazon 异步返回的活动 ID 和反馈 | `campaign_name` | `amazon_campaign_id`, `amazon_feedback`, `status`（部分）| Amazon 异步返回 | MQ 消费者监听消息，更新 ERP 主存；失败时重试，超时后人工介入 |

### 6.2 数据组合与字段取值

| 已定义 Property / Relation | 查询方式 | 来自哪里及字段 | 最终取值规则 | 筛选 / 排序 | 新鲜度、冲突与失败处理 |
|---|---|---|---|---|---|
| `campaign_name`, `marketplace_code`, `store_id`, `excel_snapshot`, `created_by_*`, `updated_by_*`, `created_at`, `updated_at` | 直接查询 | ERP 主存 | source | 支持 | 实时一致 |
| `amazon_campaign_id`, `amazon_feedback` | 直接查询 | ERP 主存 overlay MQ 消息 | overlay / latest_present | 支持（amazon_campaign_id）| MQ 消息更新，初始 NULL，收到消息后非空；冲突时以 MQ 最新值为准 |
| `status` | 直接查询 | ERP 主存 overlay MQ 消息 | overlay / latest | 支持 | ERP 初始写入，MQ 消息更新；冲突时以 MQ 最新值为准 |
| `campaign_to_coupon` Relation | 通过 `coupon_campaign_id`（ERP Object ID）JOIN | ERP 主存（双方）| 保留两侧记录 | 不适用 | Coupon 创建时建立关联 |

## 7. 关键业务规则与场景

| 场景 | 前提 | 用户 / 系统行为 | Object / Relation 预期事实 | 异常或缺失时的处理 |
|---|---|---|---|---|
| F01 创建活动 | 用户通过 Agent 对话提交 Excel | vc-coupon-create Action 接收 Agent 已生成并经用户确认的活动名称，以及用户上传到会话后自带公网直链的 Excel 文件地址（无需 Action 再执行 CDN 上传）。用户提供 `store_id`，Action 通过 `store_id` 查询共用 Store 对象获取 `marketplace_code`。写入新记录。| 创建 `coupon_campaign` 记录，`excel_snapshot` 存储用户上传时获得的公网下载地址，`store_id` 用户提供，`marketplace_code` 从 Store 对象派生，`campaign_name` 为 Agent 对话层生成并经用户确认的必填值，`status=submitting`，`amazon_campaign_id=NULL`（B 类）| Store 不存在或活动名称缺失时不创建记录，在 Agent 会话内提示用户；提交动作失败时不创建记录 |
| Amazon 异步处理成功 | Campaign 状态为 `submitting` | MQ 消息到达，消费者更新记录，并触发一次针对该 Campaign 的 Coupon 数据同步子流程（详见 Action Design `vc-coupon-create` §3.3 C05） | `amazon_campaign_id` 从 NULL 更新为 Amazon 返回值（B 类 → A 类），`status` 更新为 `completed`；随后异步创建/更新该 Campaign 下的 Coupon 记录（不等待每日批量数仓同步）| MQ 消费失败时重试，超时后标记为异常需人工介入；Coupon 同步子流程失败不影响 Campaign 状态，记录告警，等待下一次每日批量同步兜底 |
| Amazon 异步处理失败 | Campaign 状态为 `submitting` | MQ 消息到达，消费者更新记录 | `status` 更新为 `failed`，`amazon_feedback` 记录错误信息 | 用户在 F02 列表查看失败原因，可执行重新提交 |
| F02 重新提交 | Campaign 状态为 `failed` | 用户点击【重新提交】，vc-coupon-campaign-resubmit Action 从 `excel_snapshot` URL 下载原始 Excel 文件，重新提交 | 同一记录 `status` 回到 `submitting`，`updated_by_*` 和 `updated_at` 更新，`excel_snapshot` 可更新为新文件 URL（如果用户重新上传）| 非 `failed` 状态时拒绝重新提交；`excel_snapshot` URL 不可访问时提示用户重新上传 Excel |
| F02 列表查询（B 类记录）| 无 | 用户查看正在提交列表 | 返回 `amazon_campaign_id=NULL` 的记录，显示"正在提交" | 仅查看，不可重新提交 |
| F02 列表查询（A 类记录）| 无 | 用户查看提交失败列表 | 返回 `amazon_campaign_id` 非空且 `status=failed` 的记录，显示活动 ID 和失败原因 | 可执行重新提交 |

## 8. 实现附录

**Definition YAML 骨架**（待 Builder 完善）：

```yaml
object_id: amazon_vc.coupon_campaign
namespace: amazon_vc
entity_code: coupon_campaign
business_key:
  - store_id
  - campaign_name
properties:
  - name: campaign_name
    type: string
    editable: true
    nullable: false
  - name: amazon_campaign_id
    type: string
    editable: false
    nullable: true
  - name: marketplace_code
    type: string
    editable: false
    nullable: false
    # 派生字段：创建时通过 store_id 查询 Store 对象获取
  - name: store_id
    type: string
    editable: true
    nullable: false
  - name: status
    type: string
    editable: false
    nullable: false
  - name: excel_snapshot
    type: string
    editable: false
    nullable: false
  - name: amazon_feedback
    type: string
    editable: false
    nullable: true
  - name: created_by_id
    type: string
    editable: true
    nullable: false
  - name: created_by_name
    type: string
    editable: true
    nullable: false
  - name: created_at
    type: datetime
    editable: false
    nullable: false
  - name: updated_by_id
    type: string
    editable: true
    nullable: true
  - name: updated_by_name
    type: string
    editable: true
    nullable: true
  - name: updated_at
    type: datetime
    editable: false
    nullable: true
```

**Relation YAML 骨架**（待 Builder 完善）：

```yaml
relation_id: campaign_to_coupon
source_object: amazon_vc.coupon_campaign
source_navigation: coupons
target_object: amazon_vc.coupon
target_navigation: campaign
binding:
  - source: object_id
    target: coupon_campaign_id
cardinality:
  source: one
  target: many
```
cardinality:
  source: one
  target: many
```

**待确认事项**：
1. 共用 Store 对象的准确标识（Object ID、`marketplace_code` 字段名）
2. Amazon API 回调的具体实现方式（Webhook/轮询）和数据来源标识（需要 Builder 确认）
3. 数仓中 Amazon 活动表的具体标识和查询方式（需通过 `$ob-data-query` 确认）

<!-- SYSTEM-DESIGN-BODY:END -->

