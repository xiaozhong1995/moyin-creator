# Amazon VC Coupon Campaign 对象设计管控记录

> 本文件支持 Builder、交付管理与技术评审，不替代 `amazon-vc-coupon-campaign-design.md` 的业务设计。

## 1. 标识与版本

| 项目 | 内容 |
|---|---|
| 业务对象设计 | `./amazon-vc-coupon-campaign-design.md` / v1.3 |
| Object ID / namespace / entity code | `amazon_vc.coupon_campaign` / `amazon_vc` / `coupon_campaign` |
| 当前 Meta / Definition 版本 | 首次创建，无现有版本 |
| 目标 workspace / Builder owner | 待确认 |
| 变更类型 | 新对象 |

## 2. 字段与实现映射

| 业务字段 | 技术 Property / Relation | 类型与模型规约 | editable / slot | 业务键、Action、Policy、审计依赖 |
|---|---|---|---|---|
| 活动名称 | `campaign_name` | `string`，符合命名规约 | `true` / 是 | 业务键成员；vc-coupon-campaign-create、vc-coupon-campaign-resubmit Action 输入 |
| Amazon 活动 ID | `amazon_campaign_id` | `string`，nullable | `false` / 否 | MQ 异步返回；vc-coupon-campaign-resubmit Action 可选输入；F02 列表查询 |
| 市场代码 | `marketplace_code` | `string`，二位代码，从 Store 对象派生 | `false` / 否 | 非业务键成员（已确认，见 §4）；Policy 数据范围筛选 |
| 店铺 ID | `store_id` | `string`，店铺标识 | `true` / 是 | 业务键成员；Policy 数据范围筛选 |
| 状态 | `status` | `string`，枚举，初始值 `submitting`（ERP 本地统一态，见 §4 v1.3 修正说明）| `false` / 否 | Action 状态判断；Audit 记录状态变更；F02 列表筛选 |
| Excel 快照下载地址 | `excel_snapshot` | `string`，公网 URL | `false` / 否 | vc-coupon-campaign-resubmit Action 读取文件 URL |
| Amazon 反馈 | `amazon_feedback` | `string`，nullable | `false` / 否 | F02 详情页展示 |
| 创建人 ID/姓名 | `created_by_id`, `created_by_name` | `string` | `true` / 是 | Policy 鉴权；Audit 审计主体；F02 列表筛选 |
| 最后更新人 ID/姓名 | `updated_by_id`, `updated_by_name` | `string`，nullable | `true` / 是 | Audit 审计主体 |
| 创建/更新时间 | `created_at`, `updated_at` | `datetime`，UTC | `false` / 否 | F02 列表排序；Audit 审计时间 |
| campaign_to_coupon | Relation | 1:N | N/A | F03 详情页反向导航 |

## 3. 读侧与查询交接

| 项目 | 内容 |
|---|---|
| 业务查询设计 | F02 列表：按站点、店铺、状态、创建人筛选，支持活动名称模糊搜索，按创建时间倒序；F02 详情页：按 `amazon_campaign_id` 或 `campaign_name` 精准查询单条记录。返回所有字段，包括派生的 `coupon_names`。|
| 数据来源实现信息 | **ERP 主存**：平台默认 ERP 数据源，提供所有 `editable: true` 字段和系统字段。**MQ 消息队列**：Amazon 异步返回 `amazon_campaign_id`，MQ 消费者更新 ERP 主存。|
| `$ob-data-query` 探查证据 | 无需额外数仓表，所有数据存储在 ERP 主存。|
| Builder 阻塞输入 | P1：共用 Store 对象标识确认（Object ID、`marketplace_code` 字段名，用于派生 `marketplace_code`）；P1：MQ 消息消费失败时的降级策略（重试机制、超时处理）；P1：Campaign 创建成功回调触发的 Coupon 即时同步子流程实现机制（见 §4 v1.3 修正说明、Action Design `vc-coupon-create` §3.3 C05）；P2：slot metadata 配置。|

## 4. 兼容性、风险与构建依据

| 类型 | 事项 | 影响 | 责任人 | 关闭证据或构建依据 |
|---|---|---|---|---|
| ✅ 已关闭 | Amazon 异步返回机制已确认 | amazon_campaign_id 通过 MQ 异步返回 | 已确认 | 用户确认：通过 MQ（消息队列）异步返回 amazon_campaign_id |
| ✅ 已关闭 | marketplace_code 派生属性与业务键规约冲突 | 业务键简化为 `{store_id, campaign_name}`，`marketplace_code` 移出业务键，保留为 `editable:false` 的普通派生属性，无需规约例外 | Object Design | 用户确认：store_id 已隐含 marketplace_code，方案 A（去掉 marketplace_code 作为业务键成员）|
| ✅ 已关闭 | excel_snapshot 数据类型 | 存储公网文件下载地址，而非 JSON 内容 | 已确认 | 用户确认：excel_snapshot 是一个公网文件下载地址 |
| P1 | 共用 Store 对象标识确认 | 需确认 Store 对象的 Object ID 和 `marketplace_code` 字段名（用于派生 Campaign 的 `marketplace_code`）| 待确认 | 查询 ERP Make 对象注册表或通过 Builder 确认 Store 对象标识；确认字段名（如 `marketplace`、`market_code` 或 `site_code`）|
| P1 | MQ 消息消费失败时的降级策略 | 影响 B 类 → A 类升级流程 | 待确认 | 确认降级规则：重试机制、超时后人工介入 |
| P1 | Excel 文件上传和 CDN 存储 | 影响 excel_snapshot URL 的生成和可用性 | 待确认 | 确认 CDN 服务标识、上传接口、URL 有效期、失效后的降级策略 |
| P2 | slot metadata 配置 | 影响 Object Runtime 元数据管理 | Object Builder | Builder 根据 Definition 生成 |

## 4.1 v1.3 修正说明(2026-08-11)

用户核实设计正文后指出两处问题,已回读 PRD F02「状态机」「列表页」原文并修正:

| 原设计(v1.2)| 问题 | 修正后(v1.3)| 依据 |
|---|---|---|---|
| Campaign 创建时初始 `status` 为 `pending_approval` 或 `pending_signature` | 用户指出这两个值是 Amazon 侧内部审批/签名子阶段状态,不是 ERP 应赋的创建时状态;回读 PRD F02「状态机」原文(whiteboard mermaid stateDiagram-v2)后确认仅定义 `正在提交/提交失败/提交成功` 三个状态,`pending approval & pending signature` 只是 F02 列表页字段说明里对"正在提交"含义的英文注释,不是持久化状态值 | 初始 `status` 统一改为 `submitting`(ERP 本地统一态),不设 `pending_approval`/`pending_signature`;`status` 属性定义、业务字典、§7 场景表(F01 创建活动、F02 重新提交)均已同步修正 | 用户反馈(2026-08-11);PRD F02「状态机」`doxcnSlChnAjlC0wqorGVCaNylb`;PRD F02 列表页 `doxcnj0OlSCUN7hzZlEjMQI34Yf` |
| Campaign 提交成功(收到 `amazon_campaign_id`)后,该 Campaign 下的 Coupon 数据只能等待下一次每日批量数仓同步任务才可见 | 用户指出 Coupon 数据的每日批量数仓同步任务尚未建成,新建 Campaign 若只依赖批量同步,会导致优惠券数据长时间无法出现在 F03 列表;用户明确触发时机为"callback 确定成功、拿到活动 ID 的那一刻发起一次同步" | §7「Amazon 异步处理成功」场景改为:MQ 消息到达、消费者更新记录的同时,触发一次针对该 Campaign 的即时 Coupon 数据同步子流程(详见 Action Design `vc-coupon-create` §3.3 C05);即时同步失败不影响 Campaign 状态,仅记录告警,依赖每日批量同步兜底 | 用户反馈(2026-08-11):"创建完成后，还需要启动一个子流程，用于同步这个campaign"、"callback确定成功的时候，会得到一个活动id，这个时候发起一次同步" |

以上修正已同步到 `amazon-vc-coupon-campaign-design.md` 的生命周期字段、`status` 属性定义、业务字典、§7 场景表,以及 `amazon-vc-coupon-create-design.md` §3.3 callback Flow(新增 C05 节点)、`amazon-vc-coupon-design.md` §7 场景表(Coupon 即时同步)。

> **设计阶段结论(v1.3 复核)**:**通过**  
> **理由**:两处修正均为对已批准设计的状态语义澄清和补充触发点,未引入新的未关闭 P0;新增 P1(Coupon 即时同步子流程实现机制)已登记,不阻断本对象设计的构建资格。

> **构建结论**：可进入构建，需用户授权。
