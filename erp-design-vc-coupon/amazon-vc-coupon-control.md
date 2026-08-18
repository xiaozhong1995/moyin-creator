# Amazon VC Coupon 对象设计管控记录

> 本文件支持 Builder、交付管理与技术评审，不替代 `amazon-vc-coupon-design.md` 的业务设计。

## 1. 标识与版本

| 项目 | 内容 |
|---|---|
| 业务对象设计 | `./amazon-vc-coupon-design.md` / v1.6 |
| Object ID / namespace / entity code | `amazon_vc.coupon` / `amazon_vc` / `coupon` |
| 当前 Meta / Definition 版本 | 首次创建，无现有版本 |
| 目标 workspace / Builder owner | 待确认 |
| 变更类型 | 新对象 |

## 2. 字段与实现映射

| 业务字段 | 技术 Property / Relation | 类型与模型规约 | editable / slot | 业务键、Action、Policy、审计依赖 |
|---|---|---|---|---|
| 优惠券 ID | `coupon_id` | `string`，Amazon 侧生成，非 ERP 属性，经 ELT 同步进入 SR，仅在数仓→ERP 同步写入操作时才成为 ERP 记录的一部分；与 `asin` 为 1:1（已确认）| `false` / 否 | 业务键；所有 Action 输入；F03 列表查询 |
| 所属活动 Object ID | `coupon_campaign_id` | `string`，ERP Object ID | `true` / 是 | Relation binding；Campaign 关联 |
| 优惠券名称/显示名 | `coupon_name`, `website_display_name` | `string` | `false` / `true` | `coupon_name` 来自数仓表；`website_display_name` 可由 ERP Action 修改；F03 列表查询；详情页展示 |
| ASIN/MSKU | `asin`, `msku` | `string` | `false` / `false` | `asin` 来自数仓表；`msku` 从 SR 产品表派生；F03 列表查询（批量精准搜索）|
| 状态 | `status` | `string`，枚举 | `false` / 否 | 渠道事实，以数仓表为准，ERP Action 可临时覆盖；Action 状态判断；Audit 记录；F03 列表筛选 |
| 操作状态 | `operation_status` | `string`，枚举 | `false` / 否 | ERP 属性，防止并发；Action 执行前检查；`processing` 时拒绝操作 |
| 折扣类型/值 | `discount_type`, `discount_value` | `string`, `decimal` | `false` / 否 | 详情页展示 |
| 总预算 | `total_budget` | `decimal` | `true` / 是 | edit-budget Action 更新；F03 列表展示 |
| 动态字段 | `spent_budget`, `remaining_budget`, `budget_usage_rate`, `claim_count`, `redemption_count` | `decimal`/`integer` | `false` / 否 | 来自数仓表 `fct_amazon_vc_coupon`；F03 列表展示 |
| 时间范围 | `start_time`, `end_time` | `datetime`，UTC | `false` / 否 | F03 列表筛选 |
| 限领一次 | `one_per_customer` | `boolean` | `false` / 否 | 详情页展示 |
| 创建人/更新人 | `created_by_*`, `updated_by_*` | `string` | `true` / 是 | Policy 鉴权；Audit 审计主体；F03 列表筛选 |
| 创建/更新时间 | `created_at`, `updated_at` | `datetime`，UTC | `false` / 否 | F03 列表排序；Audit 审计时间 |
| coupon_to_campaign | Relation | N:1 | N/A | F03 详情页导航到 Campaign |

## 3. 读侧与查询交接

| 项目 | 内容 |
|---|---|
| 业务查询设计 | F03 列表：按站点（通过 Relation 导航）、店铺（通过 Relation 导航）、状态、ASIN、MSKU、优惠券名称、开始/结束时间、创建人筛选，按创建时间倒序。F03 详情页：按 `coupon_id` 精准查询，通过 Relation 导航到 Campaign 获取活动名称、Amazon 活动 ID、站点、店铺。返回所有字段（含动态字段）。|
| 数据来源实现信息 | **数仓表**：`fct_amazon_vc_coupon`，Amazon 侧 Coupon 数据经 ELT 管道直接落入 SR（ERP 不直连 Amazon API 拉取 Coupon 数据），ERP 侧每天定时任务从该数仓表同步到 ERP 主存，提供初始创建（所有静态字段）+ 日常更新（动态字段、`status`）。**SR 产品表**：（待确认表标识），通过 `asin` 查询获取 `msku`。**ERP 主存**：平台默认 ERP 数据源，提供所有 `editable: true` 字段（`total_budget`、`website_display_name`）、系统字段（`created_by_*`、`updated_by_*`、`created_at`、`updated_at`）、操作状态（`operation_status`）。|
| `$ob-data-query` 探查证据 | 用户已确认 `fct_amazon_vc_coupon` 行粒度：`coupon_id` 与 `asin` 为 1:1 关系，`coupon_id` 单独唯一。无需复合键。|
| Builder 阻塞输入 | P1：SR 产品表标识确认（表名、`msku` 字段名、关联查询 SQL 模式，用于派生 `msku`）；P1：数仓表字段映射确认；P1：定时任务的执行频率和时间窗口；P1：`website_display_name` 初始值来源确认；P1：Campaign 创建成功回调触发的 Coupon 即时同步子流程实现机制（见 §4 v1.6 修正说明、Action Design `vc-coupon-create` §3.3 C05）；P2：定时任务失败降级策略；P2：`operation_status` CAS 操作实现确认；P3：slot metadata 配置。|

## 4. 兼容性、风险与构建依据

| 类型 | 事项 | 影响 | 责任人 | 关闭证据或构建依据 |
|---|---|---|---|---|
| ✅ 已关闭 | 数仓表标识已确认 | 数仓表为 `fct_amazon_vc_coupon` | 已确认 | 用户确认：数仓表为 `fct_amazon_vc_coupon` |
| ✅ 已关闭 | 业务键 `coupon_id` 的 editable 问题 | `coupon_id` 保持 `editable: false`，记录为规约例外 | Object Design | **例外理由**：`coupon_id` 是 Amazon 侧外部唯一标识，不应该被 ERP 修改。虽然存在可写 Property `total_budget`，但 `coupon_id` 仅作为查询和定位键，不参与 ERP 主存与渠道事实的连接逻辑。|
| ✅ 已关闭 | Coupon 数据同步机制 | 采用每天定时任务统一同步（初始创建 + 日常更新），且明确为 ELT 落地 SR 后同步到 ERP，非 ERP 直连 Amazon API | 已确认 | 用户确认：现在有定时任务，每天同步；Coupon 数据经 ELT 直接进入 SR |
| ✅ 已关闭 | `coupon_id` 单独作为业务唯一键是否成立 | 对象粒度为"Coupon × ASIN"，用户确认 `coupon_id` 与 `asin` 为 1:1 关系，`coupon_id` 单独作为唯一键成立，`asin` 是固有属性而非并列维度，不改为复合键 | 已确认 | 用户确认：coupon_id 与 asin 的关系 1:1 |
| ✅ 已关闭 | `status` 字段事实归属 | `status` 以数仓表（渠道事实）为准，ERP Action（如取消操作）仅临时覆盖 | 已确认 | 用户确认：coupon 的 status 应该是以 sr 为准，状态是渠道事实 |
| ✅ 已关闭 | 新增 `operation_status` 防止并发操作 | 新增 `operation_status` 字段（ERP属性），包含 `processing`/`completed` 两个值，Action 执行前检查该状态，处理中时拒绝操作 | 已确认 | 用户确认：应该多一个操作状态，包括处理中，处理结束两种数据操作状态 |
| ✅ 已关闭 | `msku` 字段数据来源 | `msku` 不写入 ERP 主存，查询时通过 SR 源汇关联（LEFT JOIN 产品表 ON asin）实时获取 | 已确认 | 用户确认：msku 不写入 erp 主存，而是查询的时候，通过 sr 源汇关联查询 |
| ✅ 已关闭 | `amazon_display_name` 改名及可编辑性 | 字段名改为 `website_display_name`，且支持修改（`editable: true`）| 已确认 | 用户确认：amazon_display_name 也是支持修改的，字段名改成 website_display_name |
| P1 | SR 产品表标识确认 | 需确认 SR 产品表的标识和查询方式（用于派生 `msku`）| 待确认 | 通过 `$ob-data-query` 或数仓文档确认产品表标识（如 `dim_amazon_product`）、`msku` 字段名、关联查询 SQL 模式（LEFT JOIN vs INNER JOIN）、产品表缺失时的降级策略（NULL vs 默认值）|
| P1 | `website_display_name` 初始值来源 | 需确认 `website_display_name` 的初始值来源：是从数仓表同步还是用户创建时提供 | 待确认 | 若从数仓同步，需确认数仓表中对应字段名 |
| P1 | 数仓表字段映射确认 | 需确认数仓表中字段名与 Object Property 的映射关系 | 待确认 | 通过 `$ob-data-query` 探查或数仓文档确认 |
| P1 | 定时任务的执行频率和时间窗口 | 影响 Coupon 数据的新鲜度和用户体验 | 待确认 | 确认定时任务的执行时间（如每天凌晨 2 点）、执行时长、Campaign 创建成功到 Coupon 可见的预期延迟 |
| P2 | 定时任务失败时的降级策略 | 影响 Coupon 数据的可用性 | 待确认 | 确认降级规则：保留上次已知值、重试机制、告警通知 |
| P3 | slot metadata 配置 | 影响 Object Runtime 元数据管理 | Object Builder | Builder 根据 Definition 生成 |

## 4.1 v1.6 修正说明(2026-08-11)

用户指出 Coupon 数据的每日批量数仓同步任务尚未建成，新建 Campaign 若只依赖批量同步，会导致优惠券数据长时间无法出现在 F03 列表；已回读并与 `amazon-vc-coupon-campaign-design.md` v1.3、`amazon-vc-coupon-create-design.md` §3.3 C05 保持一致：

| 原设计(v1.5)| 问题 | 修正后(v1.6)| 依据 |
|---|---|---|---|
| Campaign 提交成功后，该 Campaign 下的 Coupon 数据只能等待下一次每日批量数仓同步任务才可见 | 每日批量数仓同步任务尚未建成，新建 Campaign 的优惠券数据会长时间无法出现在 F03 列表 | §1 建模取舍、§5.1 权威来源、§7 场景表新增"Campaign 即时同步子流程创建/更新 Coupon 记录"一行，反映 `vc-coupon-create` Action 在 callback 确认成功（拿到 `amazon_campaign_id`）时触发的即时 Coupon 数据同步子流程（详见 Action Design `vc-coupon-create` §3.3 C05），作为每日批量同步之外的补充触发点；即时同步失败不影响 Campaign 状态，仅记录告警，依赖每日批量同步兜底 | 用户反馈(2026-08-11):"创建完成后，还需要启动一个子流程，用于同步这个campaign"、"callback确定成功的时候，会得到一个活动id，这个时候发起一次同步"；`amazon-vc-coupon-campaign-control.md` §4.1 v1.3 修正说明 |

以上修正已同步到 `amazon-vc-coupon-design.md` 的 §1 建模取舍、§5.1 权威来源、§7 场景表、§8 待确认事项。

> **设计阶段结论(v1.6 复核)**:**通过**  
> **理由**:本次修正为对已批准设计的补充触发点说明，未引入新的未关闭 P0；新增 P1（Campaign 即时同步子流程实现机制）已登记，与 Campaign Object Design、Action Design 控制记录保持一致，不阻断本对象设计的构建资格。

> **构建结论**：可进入构建，需用户授权。
