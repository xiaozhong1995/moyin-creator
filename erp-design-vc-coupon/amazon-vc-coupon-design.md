# Amazon VC Coupon 对象设计

> 本文是 Amazon VC Coupon 优惠券记录对象的定义 Release，不是按表、API 或页面复制出来的字段清单。它定义稳定的业务对象、属性（Property）、Relation、对象视图和下游消费边界。Gate、P0/P1/P2、责任人、版本和 Builder 授权只写入 `object-design-control.md`。

<!-- SYSTEM-DESIGN-BODY:START -->

## 1. 对象范围与建模原则

| 项目 | 结论 |
|---|---|
| 业务域与目标 | Amazon VC Coupon 管理：提交成功后的优惠券生命周期管理，包括生效、过期、取消、预算管理 |
| 本期对象范围 | `amazon_vc.coupon`（VC Coupon 优惠券记录，Coupon × ASIN 粒度）|
| 不纳入本期的对象 / 信息 | 导出列表功能（PRD 02.4 非目标）|
| 核心业务不变量 | 优惠券 ID（Amazon 侧生成，经 ELT 同步进入 SR 数仓）非空时全局唯一，与 ASIN 为 1:1 关系（已确认）；优惠券必须归属于某个 Campaign；优惠券记录不可物理删除；**引入过渡态（v1.7）**：`vc-coupon-create` Action 创建阶段写入的初始记录（B类）`coupon_id` 为 NULL，以 `{coupon_campaign_id, asin}` 临时定位，渠道数据回填 `coupon_id` 后升级为 A类（类比 Campaign 对象已有的 B/A 类模式）|
| 建模取舍 | 独立对象：Coupon 是单个优惠券的完整生命周期记录，包含生效阶段状态（active/expired/canceled）、预算使用情况、领取核销数据。与 Campaign（提交阶段记录）分离。数据来源为 ERP 主存 + 数仓表；ERP 不直连 Amazon API 获取 Coupon 数据，Coupon 全字段均经 ELT 落地 SR 后再每天同步到 ERP。**修正说明（v1.6）**：由于 Coupon 数据的每日批量数仓同步任务尚未建成，为避免新建 Campaign 下的优惠券数据在 F03 长时间不可见，`vc-coupon-create` Action 在 Amazon 回调确认成功（拿到 `amazon_campaign_id`）时会额外触发一次针对该 Campaign 的即时 Coupon 数据同步子流程（详见 Action Design `vc-coupon-create` §3.3 C05），作为每日批量同步之外的补充触发点；即时同步失败不影响 Campaign 状态，仅记录告警，依赖每日批量同步兜底。**修正说明（v1.7）**：为使用户提交创建请求后能立即在 F03 列表看到"正在创建中"的优惠券，而不必等待 C05 即时同步或每日批量同步，`vc-coupon-create` Action 新增结构化 `coupons` 列表输入参数（字段定义见 Action Design，由调用方按 Coupon 对象 Property 的 lowerCamelCase 映射传入），在 Campaign 记录创建成功后的同一创建阶段批量写入过渡态（B类）Coupon 记录：`coupon_id` 为 NULL，`status` 为创建阶段占位值 `submitting`，其余渠道字段（`coupon_name`、`discount_type`、`discount_value`、`start_time`、`end_time`、`one_per_customer`）取调用方传入的初始快照值。B类记录以 `{coupon_campaign_id, asin}` 作为临时定位/去重键（`coupon_id` 与 `asin` 已确认 1:1，可据此唯一匹配）；后续 ELT 每日批量同步或 C05 即时同步子流程按该临时键匹配到 B类记录，回填真实 `coupon_id`，并以渠道事实覆盖初始快照字段，完成 B类→A类升级。|

### 1.1 PRD 范围追溯

| PRD/Guard 章节与证据 | 业务概念 / 对象 | 本期处理 | Object/Relation 设计映射 | 缺失信息、影响与 Owner |
|---|---|---|---|---|
| PRD F03 提交成功列表 | Coupon × ASIN 粒度记录，包含优惠券信息、ASIN、MSKU、状态、预算、领取核销数 | 纳入 | `amazon_vc.coupon` 对象，所有 F03 列表字段 | 无 |
| PRD F03 详情页 | 基础信息 Tab：优惠券信息、产品信息、活动信息 | 纳入 | Coupon 属性 + 通过 Relation 导航到 Campaign | 无 |
| PRD F03 编辑预算 | 更新总预算 | 纳入 | `total_budget` 字段可通过 Action 更新 | 无 |
| PRD F03 取消优惠券 | 取消操作 | 纳入 | `status` 字段更新为 `canceled` | 无 |
| PRD F03 状态机 | 生效中 → 已过期/已取消/已取消-预算耗尽 | 纳入 | `status` 枚举值 | 无 |
| 用户确认：数仓表同步 | 动态字段（领取数、核销数、预算）来自数仓 fct 表，每天更新 | 纳入 | 数据来源设计，读侧从数仓表获取 | 需通过 `$ob-data-query` 确认表标识 |

## 2. 业务对象定义

### 2.1 对象清单与拓扑

| 编号 | 对象名称 / Object ID | 对象角色 | 一条记录代表什么 | 业务唯一键 | 生命周期 / 保留 | 本期结论 |
|---|---|---|---|---|---|---|
| 2.2 | VC Coupon / `amazon_vc.coupon` | 主对象 | 一张优惠券记录（Coupon × ASIN 粒度，coupon_id 与 asin 为 1:1），包含生效阶段的状态、预算、领取核销数据 | `coupon_id`（Amazon 侧生成，经 ELT 同步）| Campaign 提交成功后创建，永久保留 | 纳入 |

### 2.2 VC Coupon（`amazon_vc.coupon`）

#### 对象卡片

| 项目 | 定义 |
|---|---|
| 对象名称 | VC Coupon（VC Coupon 优惠券记录）|
| 业务边界 | 一条记录代表一张优惠券（Coupon × ASIN 粒度），归属于某个 Campaign。记录包含优惠券的生效阶段状态、预算使用情况、领取核销数据。<br/>**包括**：优惠券 ID、名称、ASIN/MSKU、折扣、预算、时间范围、状态、领取核销数、所属活动关联。<br/>**不包括**：活动提交阶段的状态和 Excel 快照（由 `amazon_vc.coupon_campaign` 对象管理）。|
| 业务唯一键 | `coupon_id`（Amazon 侧生成的优惠券 ID，如 `A1K9R1JBU4DC5U`）。用户确认 `coupon_id` 与 `asin` 为 1:1 关系（一个优惠券只对应一个 ASIN），因此 `coupon_id` 单独作为唯一键成立，与"Coupon × ASIN"粒度描述不矛盾——`asin` 是 `coupon_id` 的固有属性而非并列维度。`coupon_id` 本身不是 ERP 创建的属性，仅在数仓同步首次落入 ERP 主存时才作为 ERP 记录的一部分写入。**过渡态（v1.7）**：`vc-coupon-create` Action 创建 Campaign 时按调用方传入的 `coupons` 参数同步写入过渡态记录，此时 `coupon_id` 为 NULL（B类）；ELT 同步或 C05 即时同步子流程回填 `coupon_id` 后升级为 A类。B类阶段的临时定位/去重键为 `{coupon_campaign_id, asin}`。|
| 幂等写入 | 按 `coupon_id` 创建时，若已存在则返回已有记录；不允许同一 `coupon_id` 重复创建。编辑预算操作更新 `total_budget` 字段。|
| 生命周期 | **创建（两阶段）**：**阶段一 / B类（创建即时写入，v1.7 新增）**：`vc-coupon-create` Action 在 Campaign 记录创建成功后，按调用方传入的结构化 `coupons` 列表参数，为每个 Coupon 写入过渡态记录：`coupon_id` 为 NULL，`status` 为创建阶段占位值 `submitting`，`coupon_name`/`discount_type`/`discount_value`/`start_time`/`end_time`/`one_per_customer` 取调用方传入的初始快照值，用于 F03 列表在提交过程中即时可见"正在创建中"的优惠券。**阶段二 / A类（渠道确认）**：Campaign 提交成功后，Amazon 侧产生的优惠券数据经 ELT 同步进入数仓表，由数仓同步任务或 C05 即时同步子流程按 `{coupon_campaign_id, asin}` 匹配到对应 B类记录，回填 `coupon_id`，并以渠道事实覆盖初始快照字段，状态转为 `active`（B类→A类升级，同 Campaign 对象已有模式）。<br/>**生效中**：优惠券在有效期内且预算未耗尽。<br/>**已过期**：超过 `end_time` 后自动变为 `expired`。<br/>**已取消**：用户执行取消操作或 Amazon 取消（经数仓同步体现）。<br/>**已取消-预算耗尽**：预算用尽后自动变为 `canceled_budget_exhausted`。<br/>优惠券记录永久保留，不可物理删除。|
| 管理边界 | **ERP 管理**：`total_budget`（可通过 edit-budget Action 更新）、`website_display_name`（可修改）、`operation_status`（操作状态，防止并发）。<br/>**数仓表（ELT 同步）**：Coupon 全部渠道字段（`coupon_id`、`coupon_name`、`asin`、折扣、时间、状态、`claim_count`、`redemption_count`、`spent_budget`、`remaining_budget`、`budget_usage_rate` 等）均由 Amazon 数据经 ELT 直接写入 SR 数仓表，再每天同步到 ERP；`msku` 从 SR 产品表派生。ERP 从未直接调用 Amazon API 获取 Coupon 数据，也不会收到 Coupon 级别的异步回调，`coupon_id` 本身即首次通过数仓同步进入 ERP。<br/>**B类阶段例外（v1.7）**：`coupon_name`、`discount_type`、`discount_value`、`start_time`、`end_time`、`one_per_customer` 六个字段标记为"渠道事实"（`editable: false`，禁止一般 Action/用户修改），但 `vc-coupon-create` Action 创建 B类记录时可将调用方传入的 `coupons` 参数字段作为初始快照值写入；A类升级（ELT/即时同步回填 `coupon_id`）时以渠道事实覆盖该初始值。此例外类比 `status` 字段已有的"渠道事实，ERP Action 可临时覆盖"设计。|
| 主要 Relation | `coupon` N:1 `coupon_campaign`（§3.1）：多张优惠券归属于一个活动。|

#### 属性定义

| 属性 / 字段 | 业务含义 | `base_type` | 事实归属 | 最终取值规则 | `editable` | 必填 / NULL 语义 | 筛选 / 排序 | 规则说明 |
|---|---|---|---|---|---|---|---|---|
| `coupon_id` | 优惠券 ID，业务键 | `string` | 渠道事实 | 数仓表（ELT 同步）| `false` | **B类可为 NULL，A类必填不可为 NULL（v1.7）** | 支持精准搜索 | Amazon 侧生成的优惠券唯一标识，格式如 `A1K9R1JBU4DC5U`，创建后不可改变。**v1.7**：`vc-coupon-create` Action 创建阶段写入的过渡态（B类）记录 `coupon_id` 为 NULL，ELT/即时同步回填后升级为 A类 |
| `coupon_campaign_id` | 所属活动 ID（ERP Object ID（系统生成））| `string` | ERP属性 | ERP 主存 | `true` | 必填，不可为 NULL | 不支持 | 关联 `amazon_vc.coupon_campaign（Object ID）`（ERP Object ID（系统生成）），用于 Relation binding |
| `coupon_name` | 优惠券名称 | `string` | 渠道事实 | 数仓表（ELT 同步）| `false` | 必填，不可为 NULL | 支持模糊搜索 | 默认等于 ASIN，Amazon 侧数据经 ELT 同步确定 |
| `website_display_name` | 网站显示名称 | `string` | ERP属性 | ERP 主存 | `true` | 必填，不可为 NULL | 支持模糊搜索 | 如 `Summer Discount`，可由 ERP Action 修改，用于前端展示。初始值可从数仓表同步或用户创建时提供。|
| `asin` | ASIN | `string` | 渠道事实 | 数仓表（ELT 同步）| `false` | 必填，不可为 NULL | 支持批量精准搜索 | Amazon 标准产品标识，经 ELT 同步 |
| `msku` | MSKU | `string` | 派生属性 | 从 SR 产品表派生（查询时关联）| `false` | 必填，不可为 NULL | 支持批量精准搜索 | 卖家 SKU。**派生规则**：**不写入 ERP 主存**，查询 Coupon 时通过 SR 源汇关联查询实时获取。关联逻辑：通过 `asin` 字段 JOIN SR 产品表（表标识待确认，如 `dim_amazon_product`），获取 `msku` 字段（字段名待确认）。若产品表中无对应 ASIN 记录，`msku` 返回 NULL。**待确认**：SR 产品表的准确标识、`msku` 在产品表中的字段名、关联查询的具体 SQL 模式（LEFT JOIN vs INNER JOIN）、ASIN 不存在时是否返回 NULL 还是默认值。|
| `status` | 优惠券状态 | `string` | 渠道事实 | 数仓表（权威来源）| `false` | 必填，不可为 NULL | 支持多选筛选、排序 | 枚举值见业务字典。**以数仓表为准**（权威来源），每天定时同步更新。ERP Action（如取消操作）可临时写入 ERP 主存作为操作反馈，但下次数仓同步会以渠道数据为准覆盖。ERP 不是 `status` 的持久写入边界，渠道状态始终是最终真实状态。|
| `operation_status` | 操作状态 | `string` | ERP属性 | ERP 主存 | `false` | 必填，不可为 NULL | 不支持 | 枚举值：`completed`（处理完成）、`processing`（处理中）。**并发控制**：Action 执行前检查该状态，若为 `processing` 则拒绝操作并返回错误"当前优惠券正在处理中，请稍后重试"；Action 开始时原子性地将状态从 `completed` 更新为 `processing`（CAS 操作，失败则拒绝），成功或失败后均设回 `completed`。初始创建时为 `completed`。确保同一时刻只有一个 Action 可以操作该 Coupon。|
| `discount_type` | 折扣类型 | `string` | 渠道事实 | 数仓表（ELT 同步）| `false` | 必填，不可为 NULL | 不支持 | `fixed`（固定金额）或 `percent`（百分比）|
| `discount_value` | 折扣值 | `decimal` | 渠道事实 | 数仓表（ELT 同步）| `false` | 必填，不可为 NULL | 不支持 | 固定金额（如 5.00）或百分比（如 10.00 表示 10%），精度 2 位小数 |
| `total_budget` | 总预算 | `decimal` | ERP属性 | ERP 主存 | `true` | 必填，不可为 NULL | 支持排序 | 单位：美元或对应货币，精度 2 位小数。可通过 edit-budget Action 更新。|
| `spent_budget` | 已花费预算 | `decimal` | 渠道事实 | 数仓表 | `false` | 必填，不可为 NULL | 支持排序 | 来自数仓表，每天同步。单位和精度同 `total_budget`。|
| `remaining_budget` | 剩余预算 | `decimal` | 渠道事实 | 数仓表 | `false` | 必填，不可为 NULL | 支持排序 | 来自数仓表（SR 物理存储），每天同步。= `total_budget` - `spent_budget`。|
| `budget_usage_rate` | 预算使用率 | `decimal` | 渠道事实 | 数仓表 | `false` | 必填，不可为 NULL | 支持排序 | 来自数仓表（SR 物理存储），每天同步。= `spent_budget` / `total_budget`，范围 0.00 ~ 1.00。|
| `start_time` | 开始时间 | `datetime` | 渠道事实 | 数仓表（ELT 同步）| `false` | 必填，不可为 NULL | 支持时间范围筛选、排序 | UTC 时间，Amazon 侧数据经 ELT 同步确定 |
| `end_time` | 结束时间 | `datetime` | 渠道事实 | 数仓表（ELT 同步）| `false` | 必填，不可为 NULL | 支持时间范围筛选、排序 | UTC 时间，Amazon 侧数据经 ELT 同步确定 |
| `claim_count` | 领取数 | `integer` | 渠道事实 | 数仓表 | `false` | 必填，不可为 NULL | 支持排序 | 来自数仓表，每天同步 |
| `redemption_count` | 核销数 | `integer` | 渠道事实 | 数仓表 | `false` | 必填，不可为 NULL | 支持排序 | 来自数仓表，每天同步 |
| `one_per_customer` | 每个消费者账号领取一次 | `boolean` | 渠道事实 | 数仓表（ELT 同步）| `false` | 必填，不可为 NULL | 不支持 | Amazon 侧数据经 ELT 同步确定，`true` 或 `false` |
| `created_by_id` | 创建人 ID | `string` | ERP属性 | ERP 主存 | `true` | 必填，不可为 NULL | 支持多选筛选 | ERP 操作者 ID（Campaign 创建人）|
| `created_by_name` | 创建人姓名 | `string` | ERP属性 | ERP 主存 | `true` | 必填，不可为 NULL | 不支持 | ERP 操作者姓名（Campaign 创建人）|
| `created_at` | 创建时间 | `datetime` | ERP属性 | ERP 主存 | `false` | 必填，不可为 NULL | 支持排序、时间范围筛选 | UTC 时间，精确到秒，Campaign 提交成功时创建 |
| `updated_by_id` | 最后更新人 ID | `string` | ERP属性 | ERP 主存 | `true` | 可为 NULL | 不支持 | 最后一次编辑预算或取消操作的操作者 ID |
| `updated_by_name` | 最后更新人姓名 | `string` | ERP属性 | ERP 主存 | `true` | 可为 NULL | 不支持 | 最后一次编辑预算或取消操作的操作者姓名 |
| `updated_at` | 最后更新时间 | `datetime` | ERP属性 | ERP 主存 | `false` | 可为 NULL | 支持排序 | UTC 时间，最后一次状态变更或预算更新时间 |

#### 业务字典

| 所属属性 | 值编码 | 页面显示 | 业务含义 | 适用条件 / 演进规则 |
|---|---|---|---|---|
| `status` | `active` | 生效中 | 优惠券在有效期内且预算未耗尽 | Campaign 提交成功后的初始状态；**以数仓同步为准** |
| `status` | `expired` | 已过期 | 超过 `end_time` 后自动变为已过期 | **以数仓同步为准** |
| `status` | `canceled` | 已取消 | 用户执行取消操作或 Amazon 取消 | ERP cancel Action 可临时写入，但**最终以数仓同步为准** |
| `status` | `canceled_budget_exhausted` | 已取消-预算耗尽 | 预算用尽后自动取消 | **以数仓同步为准** |
| `status` | `needs_attention` | 需要关注 | 异常状态，需人工介入 | **以数仓同步为准** |
| `operation_status` | `completed` | 处理完成 | 无正在执行的操作 | 初始状态或操作完成后 |
| `operation_status` | `processing` | 处理中 | 正在执行编辑预算或取消操作 | Action 执行开始时设为 `processing`，完成后恢复 `completed` |
| `discount_type` | `fixed` | 固定金额 | 折扣为固定金额（如 $5）| Amazon 侧数据经 ELT 同步确定 |
| `discount_type` | `percent` | 百分比 | 折扣为百分比（如 10%）| Amazon 侧数据经 ELT 同步确定 |

## 3. 对象关系（Relation / Link Type）

### 3.1 Relation Type 定义

| Relation ID | 源对象 | 源侧导航名称 | 目标对象 | 目标侧导航名称 | 关联键 / binding | 源侧 / 目标侧基数 | 业务含义与页面用途 |
|---|---|---|---|---|---|---|---|
| `coupon_to_campaign` | `amazon_vc.coupon` | `campaign` | `amazon_vc.coupon_campaign` | `coupons` | `Coupon.coupon_campaign_id = Campaign（ERP Object ID）` | N:1 | 多张优惠券归属于一个活动。F03 详情页通过 Coupon 反向导航查询所属 Campaign 信息（活动名称、Amazon 活动 ID、站点、店铺）。|

### 3.2 Relation 实例生命周期与写入语义

| Relation ID | 建立 | 更新 / 替换 | 解除 / 删除 | 并发、冲突与审计 |
|---|---|---|---|---|
| `coupon_to_campaign` | Campaign 提交成功后，定时任务从 Amazon 同步 Coupon 数据，创建 Coupon 记录时建立关联（写入 `coupon_campaign_id` 为 Campaign 的 ERP Object ID）| 不支持更新或替换 | Campaign 和 Coupon 均永久保留，不支持解除关联 | Coupon 创建由定时任务触发，不存在并发冲突 |

## 4. 属性关系与对象视图

### 4.1 派生属性（跨对象聚合）

| Property | 所属对象 | 计算语义 | 计算来源 | 聚合 / 函数 | 依赖 Relation | 刷新与性能边界 | 写入边界 |
|---|---|---|---|---|---|---|---|
| （无额外派生属性）| | | | | | | |

> 注：`remaining_budget` 和 `budget_usage_rate` 已在数仓表物理存储，不作为读时派生属性。

### 4.2 归约属性（同对象集合投影）

| Property | 所属对象 | 归约 / 选择语义 | 来源集合 | 并列与空值规则 | 只读 / 写入边界 |
|---|---|---|---|---|---|
| （不适用：`amazon_vc.coupon` 无 JSON/集合类属性，无需归约投影）| | | | | |

### 4.3 复合属性与最终值

| Property / 主题 | 所属对象 | 参与对象或 Property | 计算 / 判定规则 | 优先级、冲突与互斥 | 更新时机与时效 | Action 影响 |
|---|---|---|---|---|---|---|
| （不适用：`status` 的多源最终值规则已在 §5.1、§6.2 以 `overlay / latest` 说明；无跨对象异常/分类/资格判定）| | | | | | |

## 5. 读侧来源、最终值与下游交接

### 5.1 权威来源、最终值与新鲜度

| 对象 / 字段类别 | 权威 Source / 服务 | 行粒度与逻辑键 | 最终值与写入边界 | 新鲜度、延迟与缺失降级 | Query / Policy / Action / Audit 交接 |
|---|---|---|---|---|---|
| `amazon_vc.coupon` 所有字段 | 数仓表 `fct_amazon_vc_coupon` + SR 产品表 | 一行 = 一张优惠券（`coupon_id`）| 每天定时任务从 Amazon 同步（初始创建 + 动态字段更新），覆盖 ERP 主存或 overlay；`msku` 从 SR 产品表通过 `asin` 派生 | 每天同步，T+1 新鲜度；Campaign 创建成功回调时，`vc-coupon-create` Action 会额外触发一次针对该 Campaign 的即时同步（详见 Action Design §3.3 C05），成功时 Coupon 数据可即时可见；即时同步失败则仍需等待下一次每日批量同步兜底 | Query 返回完整记录；Policy 基于 `created_by_id` 鉴权；Action 读取并可更新 `total_budget`、`website_display_name`、`status`、`operation_status`；Audit 记录操作 |
| `amazon_vc.coupon` ERP 可写字段 | ERP 主存 | 一行 = 一张优惠券（`coupon_id`）| `total_budget`、`website_display_name` 可由 ERP Action 更新；`status`、`operation_status` 可由 ERP Action 更新 | 实时写入 | Action 写入 `total_budget`、`website_display_name`、`status`、`operation_status`；Audit 记录操作 |

### 5.2 下游交接

| 下游消费方 | 消费对象 / Relation | 消费粒度与稳定键 | 可消费字段或业务事实 | 触发 / 更新时机 | 缺失、失败与版本兼容 |
|---|---|---|---|---|---|
| F03 列表页面（提交成功）| `amazon_vc.coupon` | Coupon 级别，按 `coupon_id` 查询 | 所有字段（含动态字段和派生字段）| 实时查询 | 必须返回完整记录；动态字段缺失时显示上次值 |
| F03 详情页（基础信息 Tab）| `amazon_vc.coupon` + `coupon_to_campaign` Relation | 单条记录，按 `coupon_id` 查询，通过 Relation 导航到 Campaign | Coupon 所有字段 + Campaign 的 `campaign_name`、`amazon_campaign_id`、`marketplace_code`、`store_id` | 实时查询 | Coupon 和 Campaign 必须都存在 |
| vc-coupon-edit-budget Action | `amazon_vc.coupon` | 单条记录，按 `coupon_id` 查询 | `total_budget`, `status`, `operation_status` | Action 执行时读取，检查 `operation_status` 不为 `processing` 且 `status` 允许编辑，设 `operation_status=processing`，更新 `total_budget`、`updated_by_*`、`updated_at`，完成后恢复 `operation_status=completed` | `operation_status` 为 `processing` 时拒绝操作；`status` 必须为 `active` 或 `canceled_budget_exhausted`，否则拒绝编辑 |
| vc-coupon-cancel Action | `amazon_vc.coupon` | 单条记录，按 `coupon_id` 查询 | `status`, `operation_status` | Action 执行时读取，检查 `operation_status` 不为 `processing` 且 `status` 允许取消，设 `operation_status=processing`，更新 `status=canceled`、`updated_by_*`、`updated_at`，完成后恢复 `operation_status=completed` | `operation_status` 为 `processing` 时拒绝操作；`status` 必须为 `active` 或 `needs_attention`，否则拒绝取消 |

## 6. 技术实现设计与构建交接

| 项目 | 内容 |
|---|---|
| Object ID / 目标模型 | `amazon_vc.coupon` / Definition 文件版本 v1.0 |
| 稳定业务键 | `coupon_id`（Amazon 侧生成的优惠券 ID，与 `asin` 为 1:1，已确认），唯一性范围：全局。迁移规则：无历史数据，首次创建。|
| 写入边界 | 数仓表（ELT 同步 Amazon 数据到 SR）每天定时同步，写入/更新所有渠道字段（含 `coupon_id`、静态字段、动态字段、`status`）；ERP Action（vc-coupon-edit-budget, vc-coupon-cancel）更新 `total_budget`、`website_display_name`、`status`（临时覆盖）和 `operation_status`。`msku` 不写入 ERP 主存，查询时通过 SR 源汇关联查询获取。ERP 无 Coupon 级别的 Amazon API 直连或异步回调。|
| 兼容性与迁移 | 新对象，无兼容性影响。首次发布后，字段新增不影响现有消费者；字段删除或类型变更需兼容窗口。|

### 6.1 数据来源

| 数据来源 | 实现标识 | 类型与位置 | 一行代表什么 | 稳定键 | 提供哪些 Property / Relation 依据 | 用途 | 更新与异常处理 |
|---|---|---|---|---|---|---|---|
| 数仓表 | `fct_amazon_vc_coupon` | `fct_*` 表（ELT 落地，非 ERP 主导拉取）| 一张优惠券的完整记录（静态+动态）| `coupon_id`（与 `asin` 为 1:1，已确认）| 所有字段：静态字段（`coupon_id`, `coupon_name`, `asin`, `discount_*`, `start_time`, `end_time`, `one_per_customer` 等）+ 动态字段（`claim_count`, `redemption_count`, `spent_budget`, `remaining_budget`, `budget_usage_rate`, `status`）| ELT 管道每天将 Amazon 数据直接写入 SR 数仓表（初始创建 + 日常更新），再由数仓表同步到 ERP 主存 | ELT 由数仓侧管道负责，ERP 不直接调用 Amazon API；ERP 侧每天定时从数仓表同步到 ERP 主存，失败时保留上次值，记录异常日志。|
| SR 产品表 | 待确认（如 `dim_amazon_product` 或 `fct_amazon_product`）| `dim_*` 或 `fct_*` 表 | 一条产品记录 | `asin` | `msku`（通过查询时关联获取，**不写入 ERP 主存**）| 派生 `msku`（查询时实时关联）| **查询逻辑**：查询 Coupon 时，通过 SR 源汇关联查询（如 `LEFT JOIN <product_table> ON coupon.asin = product.asin`），实时获取 `msku` 字段。若产品表中不存在对应 `asin`，`msku` 返回 NULL。**不写入 ERP 主存**，每次查询时动态关联。**待确认**：产品表的准确表名、`msku` 字段名、关联查询 SQL 模式（LEFT JOIN vs INNER JOIN）、产品表缺失时的降级规则（NULL vs 默认值）。|
| ERP 主存 | 平台默认 | 平台默认 ERP 数据源 | 一张优惠券记录 | `coupon_id` | 所有 `editable: true` 字段（`total_budget`、`website_display_name`、`operation_status`）、系统字段（`created_by_*`, `updated_by_*`, `created_at`, `updated_at`）、`status`（可临时覆盖）| Action 写入与 ERP 事实 | Object Runtime 维护；`total_budget`、`website_display_name` 可由 Action 更新；`status`、`operation_status` 可由 Action 更新（编辑预算或取消操作）|

### 6.2 数据组合与字段取值

| 已定义 Property / Relation | 查询方式 | 来自哪里及字段 | 最终取值规则 | 筛选 / 排序 | 新鲜度、冲突与失败处理 |
|---|---|---|---|---|---|
| `coupon_id`, `coupon_name`, `asin`, `discount_*`, `start_time`, `end_time`, `one_per_customer` | 直接查询 | 数仓表 → ERP 主存 | source | 支持 | 每天定时同步，T+1 新鲜度 |
| `msku` | 直接查询 | SR 产品表（通过 `asin` 关联查询，**不写入 ERP 主存**）| 查询时实时关联 | 支持 | 查询时通过 SR 源汇关联获取，产品表缺失时返回 NULL；不写入 ERP 主存，无同步延迟 |
| `total_budget`, `website_display_name` | 直接查询 | 数仓表（初始）→ ERP 主存（可更新）| source | 支持 | 初始从数仓同步，后续可由 Action 更新；冲突时以最新值为准 |
| `claim_count`, `redemption_count`, `spent_budget`, `remaining_budget`, `budget_usage_rate` | 直接查询 | 数仓表 → ERP 主存 | overlay / latest_present | 支持 | 每天同步，T+1 新鲜度，缺失时保留上次值 |
| `status` | 直接查询 | 数仓表（权威来源）→ ERP 主存 | overlay / latest，以数仓为准 | 支持 | **权威来源为数仓表**，每天同步更新。ERP Action（如取消操作）可临时写入 ERP 主存，但下次数仓同步会以渠道数据覆盖。查询时返回 ERP 主存值（可能包含临时 Action 操作结果），但最终一致性以数仓表为准。|
| `operation_status` | 直接查询 | ERP 主存 | source | 不支持 | ERP 维护，Action 执行前检查；CAS 操作确保原子性，避免并发冲突 |
| `operation_status` | 直接查询 | ERP 主存 | source | 不支持 | 实时一致，Action 执行时设为 `processing`，完成后恢复 `completed` |
| `created_by_*`, `updated_by_*`, `created_at`, `updated_at` | 直接查询 | ERP 主存 | source | 支持 | 实时一致 |
| `coupon_to_campaign` Relation | 通过 `coupon_campaign_id` JOIN | ERP 主存（双方）| 保留两侧记录 | 不适用 | Coupon 创建时建立关联 |

## 7. 关键业务规则与场景

| 场景 | 前提 | 用户 / 系统行为 | Object / Relation 预期事实 | 异常或缺失时的处理 |
|---|---|---|---|---|
| Campaign 创建成功，触发 Coupon 即时同步 | Campaign 收到 Amazon 返回的 `amazon_campaign_id`（MQ）| 系统记录 Campaign 状态为 `completed`；`vc-coupon-create` Action 的 callback Flow 在同一时刻额外触发一次针对该 Campaign 的即时 Coupon 数据同步子流程（Action Design `vc-coupon-create` §3.3 C05），不等待下一次每日批量同步 | Campaign 记录已存在，`amazon_campaign_id` 已更新；即时同步成功时该 Campaign 下的 Coupon 记录随即创建/更新 | 即时同步子流程失败时不阻塞 Campaign 状态更新，仅记录告警，等待下一次每日批量同步兜底 |
| ELT 同步 Coupon 数据到数仓 | 数仓侧 ELT 管道触发（ERP 不感知具体触发时机）| Amazon 侧 Coupon 数据（含 `coupon_id`）经 ELT 直接落入 SR 数仓表 `fct_amazon_vc_coupon` | 数仓表包含所有 Coupon 的完整数据（静态+动态字段）| ELT 失败由数仓侧处理，ERP 侧不感知 |
| 数仓同步到 ERP，创建/更新 Coupon 记录（每日批量）| 数仓表 `fct_amazon_vc_coupon` 有新/更新 Coupon 记录 | 每日批量数仓同步任务将 Coupon 数据同步到 ERP 主存 | 新 Coupon：批量创建 Coupon 记录，`status=active`，`operation_status=completed`，关联 `coupon_campaign_id`（Campaign 的 ERP Object ID）；已有 Coupon：更新动态字段和 `status`（**以数仓为准**，覆盖 ERP Action 临时写入的值）| 创建/更新失败时记录异常日志，需人工介入 |
| Campaign 即时同步子流程创建/更新 Coupon 记录 | `vc-coupon-create` callback C05 触发针对该 Campaign 的即时同步 | 即时同步子流程按同一套创建/更新语义处理该 Campaign 下的 Coupon 记录（不等待每日批量任务）；具体调用的同步接口和实现机制尚未确定 | 与每日批量同步产生相同的最终事实（新 Coupon 创建、已有 Coupon 更新字段和 `status`）| 即时同步子流程失败仅记录告警，不影响 Campaign 状态，等待下一次每日批量同步兜底；接口标识见 Action Design `vc-coupon-create` 控制记录 P1 |
| F03 列表查询（含 msku 关联）| 无 | 用户查看提交成功列表，查询时通过 SR 源汇关联获取 `msku`（`LEFT JOIN` 产品表 ON `asin`）| 返回所有 `status` 不为 NULL 的 Coupon 记录，包含动态字段（T+1 数据）和 `msku`（实时关联）| 动态字段缺失时显示上次已知值或 0；`msku` 产品表缺失时返回 NULL |
| F03 详情页查询 | 无 | 用户点击详情 | 返回 Coupon 完整信息 + 通过 Relation 导航到 Campaign（活动名称、Amazon 活动 ID、站点、店铺）| Coupon 或 Campaign 不存在时返回 404 |
| F03 编辑预算（并发控制）| Coupon `operation_status` 为 `completed` 且 `status` 为 `active` 或 `canceled_budget_exhausted` | 用户点击【编辑预算】，vc-coupon-edit-budget Action 执行：<br/>1. 检查 `operation_status`，若为 `processing` 则拒绝；<br/>2. 使用 CAS 操作将 `operation_status` 从 `completed` 更新为 `processing`（原子性，失败则拒绝）；<br/>3. 更新 `total_budget`、`updated_by_*`、`updated_at`；<br/>4. 恢复 `operation_status=completed`。| 更新 `total_budget`、`operation_status`、`updated_by_*`、`updated_at` | `operation_status` 为 `processing` 或 CAS 失败时拒绝操作并提示"当前优惠券正在处理中，请稍后重试"；非允许 `status` 时拒绝编辑 |
| F03 取消优惠券（并发控制）| Coupon `operation_status` 为 `completed` 且 `status` 为 `active` 或 `needs_attention` | 用户点击【取消优惠券】，vc-coupon-cancel Action 先检查 `operation_status`，使用 CAS 操作设为 `processing`（原子性），更新 `status=canceled`（**临时写入 ERP 主存，仅作为操作反馈**），更新 `updated_by_*`、`updated_at`，完成后恢复 `operation_status=completed` | 更新 `status=canceled`（临时）、`operation_status`、`updated_by_*`、`updated_at` | `operation_status` 为 `processing` 或 CAS 失败时拒绝操作并提示"当前优惠券正在处理中"；非允许 `status` 时拒绝取消；**重要**：ERP 写入的 `status=canceled` 仅临时生效，下次数仓同步会以 Amazon 侧真实状态覆盖，最终一致性以数仓为准 |

## 8. 实现附录

**Definition YAML 骨架**（待 Builder 完善）：

```yaml
object_id: amazon_vc.coupon
namespace: amazon_vc
entity_code: coupon
business_key:
  - coupon_id
properties:
  - name: coupon_id
    type: string
    editable: false
    nullable: false
  - name: coupon_campaign_id
    type: string
    editable: true
    nullable: false
  - name: coupon_name
    type: string
    editable: false
    nullable: false
  - name: website_display_name
    type: string
    editable: true
    nullable: false
  - name: asin
    type: string
    editable: false
    nullable: false
  - name: msku
    type: string
    editable: false
    nullable: false
    # 派生字段：不写入 ERP 主存，查询时通过 SR 源汇关联（LEFT JOIN 产品表 ON asin）实时获取
  - name: status
    type: string
    editable: false
    nullable: false
  - name: operation_status
    type: string
    editable: false
    nullable: false
  - name: discount_type
    type: string
    editable: false
    nullable: false
  - name: discount_value
    type: decimal
    editable: false
    nullable: false
  - name: total_budget
    type: decimal
    editable: true
    nullable: false
  - name: spent_budget
    type: decimal
    editable: false
    nullable: false
  - name: remaining_budget
    type: decimal
    editable: false
    nullable: false
  - name: budget_usage_rate
    type: decimal
    editable: false
    nullable: false
  - name: start_time
    type: datetime
    editable: false
    nullable: false
  - name: end_time
    type: datetime
    editable: false
    nullable: false
  - name: claim_count
    type: integer
    editable: false
    nullable: false
  - name: redemption_count
    type: integer
    editable: false
    nullable: false
  - name: one_per_customer
    type: boolean
    editable: false
    nullable: false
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
relation_id: coupon_to_campaign
source_object: amazon_vc.coupon
source_navigation: activity
target_object: amazon_vc.coupon_campaign
target_navigation: coupons
binding:
  - source: coupon_campaign_id
    target: id
cardinality:
  source: many
  target: one
```

**待确认事项**：
1. SR 产品表的具体标识和查询方式（用于派生 `msku`）：表名（如 `dim_amazon_product`）、`msku` 字段名、关联查询 SQL 模式（LEFT JOIN vs INNER JOIN）、产品表缺失时的降级策略（NULL vs 默认值）
2. 数仓表 `fct_amazon_vc_coupon` 的字段映射和同步机制（需通过 `$ob-data-query` 确认）
3. 定时任务的执行频率和时间窗口（每天几点执行？执行时长？Campaign 创建成功到 Coupon 可见的预期延迟）
4. 定时任务失败时的重试策略和告警机制
5. `status` 字段的更新优先级确认——当前设计为**以数仓表为准**（权威来源），ERP Action（如取消操作）仅临时写入 ERP 主存作为操作反馈，下次数仓同步会以渠道数据覆盖
6. `website_display_name` 的初始值来源：是从数仓表同步还是用户创建时提供？若从数仓同步，字段名是什么？
7. `operation_status` 的 CAS 操作实现：Object Runtime 是否原生支持 CAS（Compare-And-Swap）操作，若不支持需要 Builder 实现并发控制逻辑
6. Campaign 创建成功到 Coupon 可见的预期延迟时间（用户体验说明）——即时同步子流程成功时应接近实时，失败降级为每日批量同步的 T+1 延迟
7. Campaign 即时同步子流程（Action Design `vc-coupon-create` §3.3 C05）的具体实现机制：调用哪个接口拉取该 Campaign 的 Coupon 数据、字段映射是否与每日批量同步一致、如何避免与后续批量同步重复创建

<!-- SYSTEM-DESIGN-BODY:END -->

