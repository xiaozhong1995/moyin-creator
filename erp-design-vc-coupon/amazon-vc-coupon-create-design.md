# vc-coupon-create Action Design Release

> 本文是 vc-coupon-create Action 的业务设计 Release,定义 Action 身份、输入输出、业务流程、逻辑接口和审计声明。Gate、P0/P1/P2、责任人、版本和 Builder 授权只写入 `amazon-vc-coupon-create-control.md`。

<!-- SYSTEM-DESIGN-BODY:START -->

## 1. Action 身份与范围

### 1.1 Action 说明卡片

| 项目 | 定义 |
|---|---|
| Action ID / Code | `vc-coupon-create` |
| Action 中文名称 | VC Coupon 优惠券活动创建 |
| 目标对象 | `amazon_vc.coupon_campaign`(VC Coupon Campaign 活动记录)|
| 作用粒度 | 单个 Campaign 活动(包含多张 Coupon)|
| 触发方式 | Agent 对话驱动,用户通过 Excel 模板提交 |
| 业务主体 | 运营/管理员 |
| 业务目标 | 创建 VC Coupon 活动记录,提交到 Amazon,等待异步回调更新活动 ID 和状态 |

### 1.2 PRD 范围追溯

| PRD 章节 | 业务需求 | 本 Action 处理 | 不处理 |
|---|---|---|---|
| F01 Coupon 创建 | 通过 Excel 模板创建活动,Agent 对话提交,生成本地记录 | ✅ 全部处理 | — |
| F02 重新提交 | 提交失败后可重新提交 | ❌ 不处理 | 由 vc-coupon-resubmit Action 处理 |
| F03 提交成功列表 | 查看已创建的 Coupon 记录 | ❌ 不处理 | 由查询接口处理 |

### 1.3 对象定位与业务键

**业务键(来自 Object Design v1.2)**:
- `{store_id, campaign_name}`

**对象定位逻辑**:
- 本 Action 为创建操作,**不**读取既有 Campaign 对象
- 执行幂等定位:按业务键 `{store_id, campaign_name}` 查询
  - 若已存在同名 Campaign,返回拒绝结果 `CAMPAIGN_ALREADY_EXISTS`
  - 若不存在,继续创建流程

## 2. 输入与输出

### 2.1 Action 输入定义

| 输入参数(lowerCamelCase)| 业务含义 | 类型 | 必填/可选 | NULL 语义 | 追溯到 Object Property / PRD | 来源 Object Design Release |
|---|---|---|---|---|---|---|
| `storeId` | VC 店铺标识 | `string` | 必填 | 不可为 NULL | `store_id`(业务键)/ PRD F01 输入参数:VC 店铺 | v1.2 |
| `campaignName` | 活动名称 | `string` | 必填 | 不可为 NULL,缺失时拒绝创建 | `campaign_name`(业务键)/ PRD F01 交互示例(信息确认环节展示活动名称供用户确认)| v1.2 |
| `excelFileUrl` | Excel 文件公网下载地址 | `string` | 必填 | 不可为 NULL | PRD F01 交互示例(用户上传到会话后,附件本身即带公网下载直链)| — |

**输入追溯说明**:
- `storeId`:对应 Object Property `store_id`,业务键成员之一。PRD F01 执行入参表的"站点"只在 Agent 对话层使用(如提供对应站点的 Excel 模板),不传给本 Action;站点信息通过 `storeId` 查询 Store 对象派生为 `marketplace_code`。
- `campaignName`:对应 Object Property `campaign_name`,业务键成员之一。**修正说明**:PRD F01 执行入参表未将活动名称列为独立入参,但交互示例显示活动名称由 Agent 在对话层的"信息确认"环节生成并展示给用户确认,用户确认后才提交。因此活动名称的生成逻辑属于 Agent/对话层职责,不属于本 Action 的技术契约;Action 接收到的 `campaignName` 应视为已确定值,缺失时直接拒绝创建,不在 Action 内部实现兜底生成规则。
- `excelFileUrl`:**修正说明**:PRD F01 交互示例显示用户将填好的 Excel"上传到会话"(飞书会话内上传),会话附件本身即携带公网可下载的 `href` 直链。Excel 文件在到达本 Action 之前已经是一个公网可下载的链接,本 Action 不需要也不应该再执行一次文件上传/CDN 存储动作,只需接收该 URL 并直接写入 `excel_snapshot`。

### 2.2 Action 输出定义

| 输出字段 | 业务含义 | 类型 | 追溯到 Object Property / PRD |
|---|---|---|---|
| `campaignId` | ERP 生成的 Campaign Object ID | `string` | Object Runtime 生成 |
| `campaignName` | 活动名称 | `string` | `campaign_name` |
| `status` | 活动状态 | `string` | `status`(`submitting`,ERP 本地统一态)|
| `excelSnapshotUrl` | Excel 快照下载地址(= 用户提供的 `excelFileUrl`)| `string` | `excel_snapshot` |

## 3. 业务流程设计

### 3.1 initiation Flow 总流程

```mermaid
graph TD
    Start([开始: Agent 触发 vc-coupon-create])
    --> ParamValidation[参数结构校验]
    ParamValidation -->|校验失败| RejectInvalidParams([拒绝: INVALID_PARAMS])
    ParamValidation -->|校验通过| IdempotentCheck[幂等定位: 按业务键查询]
    IdempotentCheck -->|已存在| RejectAlreadyExists([拒绝: CAMPAIGN_ALREADY_EXISTS])
    IdempotentCheck -->|不存在| QueryStore[查询 Store 对象]
    QueryStore -->|不存在| RejectStoreNotFound([拒绝: STORE_NOT_FOUND])
    QueryStore -->|存在| CreateCampaign[创建 Campaign 记录]
    CreateCampaign -->|失败| FailCreateError([失败: CAMPAIGN_CREATE_FAILED])
    CreateCampaign -->|成功| AuditCreateSuccess[[记录审计事件: VC_CAMPAIGN_CREATE_SUCCESS]]
    AuditCreateSuccess --> SubmitToAmazon[提交到 Amazon VC API]
    SubmitToAmazon -->|失败| FailSubmitError([失败: AMAZON_SUBMIT_FAILED])
    FailSubmitError --> AuditSubmitFailed[[记录审计事件: VC_CAMPAIGN_SUBMIT_FAILED]]
    SubmitToAmazon -->|成功| SuccessPending([成功: CAMPAIGN_CREATED_PENDING])
```

### 3.2 业务处理流程节点表

| 节点 ID | 节点名称(中文主类型)| 业务含义 | 输入 | 输出 | 分支条件 | PRD 来源 |
|---|---|---|---|---|---|---|
| N01 | 参数结构校验 | 校验输入参数必填性、类型(`storeId`, `campaignName`, `excelFileUrl` 均为必填);校验失败直接返回 `INVALID_PARAMS`,不记录审计事件(无 `campaignId`,无法挂到业务主体)| `storeId`, `campaignName`, `excelFileUrl` | `valid:boolean`, `errorCode`, `errorMessage` | valid=false → 拒绝,不产生审计记录 | PRD F01 输入参数:VC 店铺;交互示例:活动名称、Excel 附件下载链接;用户澄清(2026-08-11):Campaign 记录创建前不记录审计日志 |
| N02 | 幂等定位 | 按业务键 `{store_id, campaign_name}` 查询是否已存在;若存在返回拒绝,不记录审计事件(无 `campaignId`,无法挂到业务主体)| `storeId`, `campaignName` | `exists:boolean`, `existingCampaignId` | exists=true → 拒绝,不产生审计记录 | Object Design 业务键;用户澄清(2026-08-11):Campaign 记录创建前不记录审计日志 |
| N03 | 查询 Store 对象 | 通过 `storeId` 查询 Store 对象,获取 `marketplace_code`;若不存在返回拒绝,不记录审计事件(无 `campaignId`,无法挂到业务主体)| `storeId` | `storeExists:boolean`, `marketplaceCode` | storeExists=false → 拒绝,不产生审计记录 | Object Design 派生规则;用户澄清(2026-08-11):Campaign 记录创建前不记录审计日志 |
| N04 | 创建 Campaign 记录 | 写入 ERP 主存,初始状态为 `submitting`(ERP 本地统一态,不区分 Amazon 内部审批/签名子阶段);`excel_snapshot` 直接取用户提供的 `excelFileUrl`;**创建成功后立即记录第一条审计事件 `VC_CAMPAIGN_CREATE_SUCCESS`**,此时才有 `campaignId` 可挂到业务主体;创建失败不记录审计事件(无 `campaignId`)| `storeId`, `campaignName`, `marketplaceCode`, `excelFileUrl`, `createdById`, `createdByName` | `createSuccess:boolean`, `campaignId` | createSuccess=false → 失败,不产生审计记录 | PRD F01 提交阶段;Object Design `amazon-vc-coupon-campaign-design.md` v1.3 生命周期修正说明;用户澄清(2026-08-11):Campaign 记录创建前不记录审计日志 |
| N05 | 提交到 Amazon VC API | 调用 Amazon VC API 提交 Campaign,请求中携带 `attach` 透传字段(写入 `campaignId`、`correlationId`),用于 callback 时原样返回并据此定位记录、关联审计事件 | `campaignId`, `excelFileUrl`, `correlationId` | `submitSuccess:boolean`, `amazonErrorMessage` | submitSuccess=false → 失败 | PRD F01 提交阶段;用户澄清(2026-08-11):attach 透传主键机制;用户追问(2026-08-11):correlationId 需跨异步边界透传 |

**修正说明**:原设计中的"上传 Excel 到 CDN"节点(原 N04)和"自动生成 campaignName"节点(原 N05)已删除。原因:
1. PRD F01 交互示例显示 Excel 文件由用户上传到 Agent 会话,会话附件本身即携带公网可下载直链,无需本 Action 再执行上传动作
2. PRD F01 交互示例显示活动名称由 Agent 在对话层生成并经用户确认,到达本 Action 时应视为已确定值,不应在 Action 内部实现生成规则

**审计事件节点说明(2026-08-11)**:用户指出流程图中没有体现操作日志的记录位置,并强调审计日志只应在有 `campaignId` 业务主体后才记录,否则无法挂回 Campaign 详情页。已在 3.1/3.3 mermaid 图中补充双方括号节点(`[[记录审计事件: ...]]`),标注每个审计事件的触发位置,与 §7.1 审计事件标识表一一对应:`AuditCreateSuccess` 对应 `VC_CAMPAIGN_CREATE_SUCCESS`(N04 创建成功后立即记录,此时才有 `campaignId`);`AuditSubmitFailed` 对应 `VC_CAMPAIGN_SUBMIT_FAILED`(N05 失败);callback 侧的 `AuditCallbackProcessed` 对应 `VC_CAMPAIGN_CALLBACK_PROCESSED`,在 C03/C04 状态更新完成后统一记录。N01/N02/N03/N04 失败均不记录审计事件,因为此时 Campaign 记录尚未创建成功,没有 `campaignId` 可关联,审计记录无法挂到任何 Campaign 详情页,只能留在全局审计查询中,业务价值有限。审计事件节点只表达"在此处记录审计事件"这一业务事实,不表达审计平台的具体写入实现(接口、存储、字段映射由 Audit Design 定义)。

**审计记录起点修正说明(2026-08-11)**:用户明确指出"在没有创建 campaign 记录前，都不记录审计日志，不然这个日志挂不回业务主体"。核实后确认:审计日志的核心价值在于能关联到 Campaign 详情页展示,只有 N04 创建成功、拿到 `campaignId` 这一刻才有了业务主体,后续所有审计事件才能正确归属。因此审计记录的起点后移至 **N04 Campaign 记录创建成功**,此前所有节点(N01/N02/N03/N04 失败)均不记录审计事件。最终审计事件精简为 3 个:`VC_CAMPAIGN_CREATE_SUCCESS`(N04 成功)、`VC_CAMPAIGN_SUBMIT_FAILED`(N05 失败)、`VC_CAMPAIGN_CALLBACK_PROCESSED`(callback 完成),所有事件审计对象都含 `campaignId`,都能挂到 Campaign 详情页。`VC_CAMPAIGN_CREATE_ATTEMPT` 与 `VC_CAMPAIGN_CREATE_REJECTED` 废弃(无 `campaignId`,无法挂到业务主体)。

### 3.3 callback Flow 流程

**Amazon MQ 异步回调流程**:

```mermaid
graph TD
    CallbackStart([开始: 接收 MQ 消息])
    --> ValidateCallback[校验回调可信性]
    ValidateCallback -->|不可信| RejectCallback([拒绝: CALLBACK_NOT_TRUSTED])
    ValidateCallback -->|可信| LocateCampaign[按 Campaign 主键定位 Campaign]
    LocateCampaign -->|未找到| RejectNotFound([拒绝: CAMPAIGN_NOT_FOUND])
    LocateCampaign -->|找到| CheckCallbackStatus{Amazon 回调状态}
    CheckCallbackStatus -->|成功| UpdateSuccess[更新 amazon_campaign_id 和 status=completed]
    CheckCallbackStatus -->|失败| UpdateFailed[更新 status=failed 和 amazon_feedback]
    UpdateSuccess --> TriggerCouponSync[触发该 Campaign 的 Coupon 数据同步子流程]
    TriggerCouponSync --> AuditCallbackProcessed[[记录审计事件: VC_CAMPAIGN_CALLBACK_PROCESSED]]
    UpdateFailed --> AuditCallbackProcessed
    AuditCallbackProcessed --> CallbackComplete([callback 完成: CALLBACK_PROCESSED])
```

**callback 节点表**:

| 节点 ID | 节点名称 | 业务含义 | 输入 | 输出 | 分支条件 | PRD 来源 |
|---|---|---|---|---|---|---|
| C01 | 校验回调可信性 | 验证 MQ 消息来源和签名 | MQ 消息载荷 | `trusted:boolean` | trusted=false → 拒绝 | 外部事件规约 |
| C02 | 按 Campaign 主键定位 Campaign | 从 MQ 消息载荷中的 `attach` 透传字段读取提交时写入的 `campaignId`(ERP Object ID),按主键直接定位 Campaign 记录,不依赖业务键反查 | `campaignId`(取自 `attach.campaignId`)| `found:boolean`, `campaignId`, `currentStatus` | found=false → 拒绝 | 用户澄清(2026-08-11):"调用亚马逊的时候，有一个map attach可以存业务数据，callback的时候会原样返回，可以在这个里面存入主键，callback用它确定记录" |
| C03 | 更新成功状态 | 更新 `amazon_campaign_id`(B 类 → A 类)和 `status=completed` | `campaignId`, `amazonCampaignId` | `updateSuccess:boolean` | — | PRD F01 异步处理成功 |
| C04 | 更新失败状态 | 更新 `status=failed` 和 `amazon_feedback` | `campaignId`, `amazonErrorMessage` | `updateSuccess:boolean` | — | PRD F01 异步处理失败 |
| C05 | 触发 Coupon 数据同步子流程 | C03 成功后,针对该 Campaign 主动触发一次 Coupon 数据同步,不等待每日批量数仓同步任务;失败不阻塞 callback 结果,仅记录告警,由每日批量同步兜底 | `campaignId`, `amazonCampaignId` | `syncTriggered:boolean` | — (失败不改变 callback 结果码,仅记录告警)| 用户澄清(2026-08-11):"callback确定成功的时候，会得到一个活动id，这个时候发起一次同步";Object Design `amazon-vc-coupon-campaign-design.md` v1.3 §7"Amazon 异步处理成功"场景 |

**C02 修正说明(2026-08-11)**:原设计按 `campaignName`(业务键)反查定位 Campaign,用户指出更可靠的方式是提交时(N05)在调用 Amazon VC API 的请求中使用 `attach` 透传字段(Map 类型,用于存放业务数据,Amazon 会在 callback 时原样返回)写入本次创建的 `campaignId`(ERP Object ID);callback 到达时直接从 `attach.campaignId` 读取该值,按主键唯一定位记录,不再依赖业务键反查。好处:避免业务键(店铺+活动名称)变更或重名边界情况导致误定位,定位逻辑更简单可靠。该修正已同步到 N05(提交节点新增 attach 写入语义)、C02(定位节点改为按主键读取)、逻辑接口目录(`submit-campaign-to-amazon` 新增 attach 字段、`locate-campaign-by-id` 替换原 `query-campaign-by-key`)、Draft YAML(N05 写入 attach、C02 读取 attach)。

**C05 修正说明(2026-08-11)**:用户指出 Coupon 数据的每日批量数仓同步任务尚未建成,若新建 Campaign 只能等待下次批量同步,会导致该 Campaign 下的优惠券数据长时间无法出现在 F03 列表。用户明确触发时机为"callback 确定成功、拿到 amazon_campaign_id 的那一刻",因此在 C03(更新成功状态)之后新增 C05 节点,主动触发一次针对该 Campaign 的 Coupon 数据同步子流程。该子流程的具体实现机制(调用哪个接口、如何创建/更新 Coupon 记录)尚未确定,标记为 P1/CONTRACT_GATE;C05 失败不影响 `CALLBACK_PROCESSED` 结果码返回,不回滚 C03 已完成的状态更新,仅记录告警,依赖每日批量数仓同步作为兜底。

## 4. 业务结果码

### 4.1 业务拒绝结果

| 结果码 | 中文显示 | 用户安全消息 | 业务语义 | 后续分支 | PRD 来源 |
|---|---|---|---|---|---|
| `INVALID_PARAMS` | 参数校验失败 | 输入参数不正确,请检查必填字段(店铺、活动名称、Excel 链接)| 必填参数缺失或类型错误,包括 `campaignName` 缺失(不自动生成,直接拒绝)| 拒绝,返回 Agent 会话 | PRD F01 输入参数:VC 店铺;交互示例(活动名称在信息确认环节由 Agent 生成并需用户确认后才提交,到达 Action 时应为必填值)|
| `CAMPAIGN_ALREADY_EXISTS` | 活动名称已存在 | 活动名称"{campaignName}"已存在,请更换活动名称 | 同一店铺下活动名称重复 | 拒绝,返回 Agent 会话 | Object Design 业务键唯一性 |
| `STORE_NOT_FOUND` | 店铺不存在 | 店铺"{storeId}"不存在,请检查店铺 ID | Store 对象不存在,无法派生 marketplace_code | 拒绝,返回 Agent 会话 | Object Design 派生规则 |

### 4.2 业务成功结果

| 结果码 | 中文显示 | 用户安全消息 | 业务语义 | 后续状态 | PRD 来源 |
|---|---|---|---|---|---|
| `CAMPAIGN_CREATED_PENDING` | 活动创建成功,等待 Amazon 处理 | 活动"{campaignName}"创建成功,正在提交到 Amazon,请稍后查看状态 | Campaign 记录已创建,状态为 `submitting`(ERP 本地统一态)| 等待 MQ 回调 | PRD F01 提交阶段 |

### 4.3 技术失败结果

| 结果码 | 中文显示 | 用户安全消息 | 业务语义 | 诊断信息(仅日志)| PRD 来源 |
|---|---|---|---|---|---|
| `CAMPAIGN_CREATE_FAILED` | Campaign 记录创建失败 | 系统错误,请联系管理员 | ERP 主存写入失败(记录未创建成功)| 数据库错误信息 | PRD F01 提交阶段 |
| `AMAZON_SUBMIT_FAILED` | Amazon API 提交失败 | Amazon API 调用失败,请稍后重试 | Amazon VC API 不可用或返回错误(Campaign 记录已创建)| Amazon API 错误码、响应体 | PRD F01 提交阶段 |

> `CAMPAIGN_CREATE_FAILED` 对应审计事件 `VC_CAMPAIGN_CREATE_FAILED`(审计对象无 `campaignId`);`AMAZON_SUBMIT_FAILED` 对应审计事件 `VC_CAMPAIGN_SUBMIT_FAILED`(审计对象含 `campaignId`,可在 Campaign 详情页展示),见 §7.1。

### 4.4 callback 结果码

| 结果码 | 业务语义 | 后续操作 | PRD 来源 |
|---|---|---|---|
| `CALLBACK_NOT_TRUSTED` | MQ 消息来源不可信 | 拒绝处理,记录告警 | 外部事件规约 |
| `CAMPAIGN_NOT_FOUND` | 按 attach.campaignId 未找到 Campaign | 拒绝处理,记录异常 | 用户澄清(2026-08-11):attach 透传主键机制 |
| `CALLBACK_PROCESSED` | callback 处理完成 | Campaign 状态已更新(成功路径下 C05 已尝试触发 Coupon 同步,失败不影响本结果码)| PRD F01 异步处理阶段 |

## 5. 逻辑接口目录

### 5.1 跨能力调用接口

| 接口标识 | 归属能力 | 调用方 | 被调用方 | 业务语义 | 输入字段 | 输出字段 | 幂等性 | 失败语义 | 节点追溯 |
|---|---|---|---|---|---|---|---|---|---|
| `query-store-by-id` | ERP Query | vc-coupon-create | Store 对象查询 | 按 storeId 查询 Store 对象,获取 marketplace_code | `storeId` | `storeExists`, `marketplaceCode` | 幂等 | 不存在返回 false | N03 |
| `query-campaign-by-key` | ERP Query | vc-coupon-create | Campaign 对象查询 | 按业务键 `{storeId, campaignName}` 查询 Campaign(仅用于 N02 幂等定位,不用于 callback 定位)| `storeId`, `campaignName` | `exists`, `campaignId` | 幂等 | 不存在返回 false | N02 |
| `create-campaign-record` | ERP Object | vc-coupon-create | ERP 主存 | 创建 Campaign 记录 | `storeId`, `campaignName`, `marketplaceCode`, `excelFileUrl`, `status`, `createdById`, `createdByName`, `createdAt` | `createSuccess`, `campaignId` | 幂等(按业务键)| 返回失败状态和错误信息 | N04 |
| `submit-campaign-to-amazon` | Amazon VC API | vc-coupon-create | Amazon VC | 提交 Campaign 到 Amazon,请求携带 `attach`(Map 类型透传字段)写入 `campaignId`、`correlationId`,Amazon 在 callback 时原样返回该字段 | `campaignId`, `excelFileUrl`, `correlationId`, `attach`(= `{campaignId, correlationId}`)| `submitSuccess`, `amazonErrorMessage` | 非幂等 | 返回失败状态和 Amazon 错误信息 | N05 |
| `update-campaign-amazon-id` | ERP Object | MQ callback | ERP 主存 | 更新 Campaign 的 amazon_campaign_id 和 status | `campaignId`, `amazonCampaignId`, `status` | `updateSuccess` | 幂等 | 返回失败状态 | C03 |
| `update-campaign-failed-status` | ERP Object | MQ callback | ERP 主存 | 更新 Campaign 的 status=failed 和 amazon_feedback | `campaignId`, `status`, `amazonFeedback` | `updateSuccess` | 幂等 | 返回失败状态 | C04 |
| `locate-campaign-by-id` | ERP Query | MQ callback | Campaign 对象查询 | 从 MQ 消息载荷的 `attach.campaignId` 读取 Campaign 主键(ERP Object ID),按主键唯一定位 Campaign 记录;同时从 `attach.correlationId` 读取操作关联号,用于 callback 审计事件与 initiation 审计事件关联 | `campaignId`(取自 `attach.campaignId`), `correlationId`(取自 `attach.correlationId`)| `found`, `campaignId`, `currentStatus` | 幂等 | 不存在返回 false | C02 |
| `trigger-coupon-sync` | ERP Object / 数据同步 | MQ callback | Coupon 数据同步子流程(实现机制待确认)| 针对该 Campaign 主动触发一次 Coupon 数据同步,不等待每日批量数仓同步 | `campaignId`, `amazonCampaignId` | `syncTriggered:boolean` | 幂等(重复触发不产生副作用,以每日批量同步兜底最终一致)| 失败仅记录告警,不影响 callback 结果码,不回滚 C03 | C05 |

### 5.2 接口字段追踪矩阵

**N03 查询 Store 对象**:
- 输入 `storeId` → Action input `storeId` → Object Property `store_id`
- 输出 `marketplaceCode` → Object Property `marketplace_code`(派生属性)

**N04 创建 Campaign 记录**:
- 输入 `storeId` → Action input `storeId` → Object Property `store_id`
- 输入 `campaignName` → Action input `campaignName` → Object Property `campaign_name`
- 输入 `marketplaceCode` → N03 输出 → Object Property `marketplace_code`
- 输入 `excelFileUrl` → Action input `excelFileUrl` → Object Property `excel_snapshot`
- 输入 `status` → 固定值 `submitting`(ERP 本地统一态,创建时赋值)→ Object Property `status`
- 输出 `campaignId` → ERP Object ID → Action output `campaignId`

**N05 提交到 Amazon VC API**:
- 输入 `campaignId` → N04 输出 → 写入请求 `attach.campaignId`(Amazon 透传字段,callback 时原样返回)
- C02(callback)从 `attach.campaignId` 读回该值,用于按 Campaign 主键定位记录,替代原按业务键 `campaignName` 反查的方案

## 6. 并发、幂等与恢复

### 6.1 幂等策略

| 幂等点 | 幂等键 | 业务语义 | 实现方式 |
|---|---|---|---|
| 创建 Campaign 记录 | `{storeId, campaignName}` | 同一店铺下活动名称唯一 | 按业务键查询,存在则返回拒绝 `CAMPAIGN_ALREADY_EXISTS` |

### 6.2 并发与锁

- 本 Action 为创建操作,不涉及既有对象的并发修改
- 幂等定位(N02)确保同一业务键不会重复创建

### 6.3 超时与补偿

| 阶段 | 超时阈值 | 补偿策略 | 恢复方式 |
|---|---|---|---|
| 提交到 Amazon API | 60 秒 | 返回失败 `AMAZON_SUBMIT_FAILED` | 用户重新触发 Action 或使用 vc-coupon-resubmit |
| MQ callback 处理 | 无超时(异步)| MQ 重试机制 | MQ 消费失败时重试,超时后人工介入 |

## 7. 审计声明

### 7.1 审计事件标识

| 审计事件 ID | 中文名称 | 触发时机 | 审计主体 | 审计对象 | 审计内容 |
|---|---|---|---|---|---|
| `VC_CAMPAIGN_CREATE_SUCCESS` | VC Campaign 创建成功 | Campaign 记录创建成功(N04);**这是第一条审计记录**,此前 N01/N02/N03 均不记录(无 `campaignId`,无法挂到业务主体)| `createdById`, `createdByName` | `campaignId`, `campaignName` | 创建时间、状态、Excel 快照 URL、storeId、marketplace |
| `VC_CAMPAIGN_SUBMIT_FAILED` | VC Campaign 提交失败 | Amazon API 提交失败(N05,Campaign 记录已创建但提交 Amazon 失败)| `createdById`, `createdByName` | `campaignId`(记录已存在,可关联到该 Campaign)| 失败原因、错误码 |
| `VC_CAMPAIGN_CALLBACK_PROCESSED` | VC Campaign 回调处理 | callback 完成(C03/C04)| `system` | `campaignId`, `amazonCampaignId` | callback 状态、更新字段 |

### 7.2 审计记录关联

- 所有审计事件通过 `correlationId`(操作关联号)关联
- `correlationId` 在 N04 Campaign 记录创建成功时生成(可使用 `campaignId`,也可独立生成 UUID,待 Audit Design 确认);initiation Flow N04 之后的子节点直接传递;跨越 initiation → callback 的异步边界时,通过 N05 提交 Amazon 时写入的 `attach.correlationId` 透传字段携带(与 `attach.campaignId` 同一机制),callback 到达时原样读回,使 `VC_CAMPAIGN_CALLBACK_PROCESSED` 与该次 initiation 的审计事件共享同一个 `correlationId`
- `correlationId` 用于串联"同一次操作"从 N04 创建成功到最终结果(含异步 callback)的完整审计事件链路,是内部追踪键,不是页面查询入参

### 7.3 页面查询口径

- Campaign 详情页"操作日志"Tab 按审计对象中的 `campaignId` 过滤,展示归属于该 Campaign 的全部审计事件(创建成功、提交失败、callback 处理等)
- 所有审计事件的审计对象均含 `campaignId`,均可在 Campaign 详情页展示
- `correlationId` 不用于页面查询,仅供技术排查同一次操作的完整链路(如 Builder/运维追踪 initiation 与其异步 callback 的关联)

## 8. 实现附录

### 8.1 Draft Kestra YAML(草稿 — 不可执行、不可部署)

> **警告**:本 YAML 是设计草稿,仅用于设计评审和 Builder 交接,不得上传、注册、运行或授权 Builder 直接使用。

```yaml
# Draft YAML for vc-coupon-create initiation Flow
# 草稿 — 不可执行、不可部署
# 版本: v0.1-draft
# 最后更新: 2026-08-10

id: vc-coupon-create-initiation
namespace: amazon_vc
description: VC Coupon Campaign 创建 Action(initiation Flow)

inputs:
  - id: storeId
    type: STRING
    description: VC 店铺标识
  - id: campaignName
    type: STRING
    description: 活动名称(必填,由 Agent 对话层生成并经用户确认后传入,不在本 Flow 内自动生成)
  - id: excelFileUrl
    type: STRING
    description: Excel 文件公网下载地址(用户上传到 Agent 会话后,会话附件自带公网直链,本 Flow 不再执行文件上传)
  - id: actorId
    type: STRING
    description: 操作者 ID
  - id: actorName
    type: STRING
    description: 操作者姓名

tasks:
  # 业务节点: 参数结构校验
  - id: validate-params
    type: io.kestra.plugin.scripts.python.Script
    description: 校验输入参数必填性、类型
    script: |
      # PRD 已明确规则: 必填参数、类型
      import json
      
      storeId = "{{ inputs.storeId }}"
      excelFileUrl = "{{ inputs.excelFileUrl }}"
      campaignName = "{{ inputs.campaignName }}"
      
      valid = True
      errorCode = None
      errorMessage = None
      
      # 必填参数校验(campaignName、excelFileUrl 均为必填,不做兜底生成)
      if not storeId:
        valid = False
        errorCode = "INVALID_PARAMS"
        errorMessage = "店铺 ID 不能为空"
      elif not campaignName:
        valid = False
        errorCode = "INVALID_PARAMS"
        errorMessage = "活动名称不能为空"
      elif not excelFileUrl:
        valid = False
        errorCode = "INVALID_PARAMS"
        errorMessage = "Excel 文件下载地址不能为空"
      
      print(json.dumps({
        "valid": valid,
        "errorCode": errorCode,
        "errorMessage": errorMessage
      }))

  # 业务节点: 平台控制任务(控制: 参数校验分支)
  - id: check-validation
    type: io.kestra.core.tasks.flows.If
    condition: "{{ outputs['validate-params'].valid == false }}"
    then:
      # 业务节点: 拒绝(INVALID_PARAMS)
      - id: reject-invalid-params
        type: io.kestra.core.tasks.flows.Fail
        errorMessage: "{{ outputs['validate-params'].errorMessage }}"

  # 业务节点: 幂等定位
  - id: idempotent-check
    type: io.kestra.plugin.scripts.python.Script
    description: 按业务键查询是否已存在同名 Campaign
    script: |
      # TODO/PLACEHOLDER/CONTRACT_GATE: ERP Query 接口未发布
      # 待确认: query-campaign-by-key 接口标识
      # 缺失契约: ERP Query GraphQL endpoint, 字段名
      # 影响: 无法执行幂等定位
      # Owner: ERP Query / Builder
      # 补齐方式: 确认 GraphQL 查询 schema 后补充实现
      import json
      
      storeId = "{{ inputs.storeId }}"
      campaignName = "{{ inputs.campaignName }}"
      
      # PLACEHOLDER: 实际应调用 ERP Query GraphQL
      exists = False  # CONTRACT_GATE: 占位返回 false
      existingCampaignId = None
      
      print(json.dumps({
        "exists": exists,
        "existingCampaignId": existingCampaignId
      }))

  # 业务节点: 平台控制任务(控制: 幂等定位分支)
  - id: check-exists
    type: io.kestra.core.tasks.flows.If
    condition: "{{ outputs['idempotent-check'].exists == true }}"
    then:
      # 业务节点: 拒绝(CAMPAIGN_ALREADY_EXISTS)
      - id: reject-already-exists
        type: io.kestra.core.tasks.flows.Fail
        errorMessage: "活动名称已存在: {{ inputs.campaignName }}"

  # 业务节点: 查询 Store 对象
  - id: query-store
    type: io.kestra.plugin.scripts.python.Script
    description: 通过 storeId 查询 Store 对象,获取 marketplace_code
    script: |
      # TODO/PLACEHOLDER/CONTRACT_GATE: Store 对象查询接口未发布
      # 待确认: Store 对象 Object ID, marketplace_code 字段名
      # 缺失契约: ERP Query GraphQL endpoint, Store schema
      # 影响: 无法派生 marketplace_code
      # Owner: ERP Query / Builder
      # 补齐方式: 确认 Store 对象标识和查询 schema 后补充实现
      import json
      
      storeId = "{{ inputs.storeId }}"
      
      # PLACEHOLDER: 实际应调用 ERP Query GraphQL
      storeExists = True  # CONTRACT_GATE: 占位返回 true
      marketplaceCode = "US"  # CONTRACT_GATE: 占位值,实际应从 Store 对象读取
      
      print(json.dumps({
        "storeExists": storeExists,
        "marketplaceCode": marketplaceCode
      }))

  # 业务节点: 平台控制任务(控制: Store 查询分支)
  - id: check-store-exists
    type: io.kestra.core.tasks.flows.If
    condition: "{{ outputs['query-store'].storeExists == false }}"
    then:
      # 业务节点: 拒绝(STORE_NOT_FOUND)
      - id: reject-store-not-found
        type: io.kestra.core.tasks.flows.Fail
        errorMessage: "店铺不存在: {{ inputs.storeId }}"

  # 业务节点: 创建 Campaign 记录
  - id: create-campaign
    type: io.kestra.plugin.scripts.python.Script
    description: 写入 ERP 主存,初始状态为 submitting(ERP 本地统一态,不区分 Amazon 内部审批/签名子阶段);excel_snapshot 直接取用户提供的 excelFileUrl,不做二次上传
    script: |
      # TODO/PLACEHOLDER/CONTRACT_GATE: ERP Object 写入接口未发布
      # 待确认: Campaign 对象创建接口标识
      # 缺失契约: ERP Object endpoint, 字段名, 初始 status 选择规则
      # 影响: 无法创建 Campaign 记录
      # Owner: ERP Object Runtime / Builder
      # 补齐方式: 确认 Object 创建接口和字段映射后补充实现
      import json
      
      storeId = "{{ inputs.storeId }}"
      campaignName = "{{ inputs.campaignName }}"
      marketplaceCode = "{{ outputs['query-store'].marketplaceCode }}"
      excelFileUrl = "{{ inputs.excelFileUrl }}"
      createdById = "{{ inputs.actorId }}"
      createdByName = "{{ inputs.actorName }}"
      status = "submitting"  # ERP 本地统一态,创建时赋值,不区分 Amazon 内部审批/签名子阶段
      
      # PLACEHOLDER: 实际应调用 ERP Object 创建接口
      createSuccess = True  # CONTRACT_GATE: 占位返回 true
      campaignId = "placeholder-campaign-id-12345"  # CONTRACT_GATE: 占位 Object ID
      
      print(json.dumps({
        "createSuccess": createSuccess,
        "campaignId": campaignId
      }))

  # 业务节点: 平台控制任务(控制: Campaign 创建分支)
  - id: check-create-success
    type: io.kestra.core.tasks.flows.If
    condition: "{{ outputs['create-campaign'].createSuccess == false }}"
    then:
      # 业务节点: 失败(CAMPAIGN_CREATE_FAILED)
      - id: fail-create-error
        type: io.kestra.core.tasks.flows.Fail
        errorMessage: "Campaign 记录创建失败"

  # 业务节点: 提交到 Amazon VC API
  - id: submit-to-amazon
    type: io.kestra.plugin.scripts.python.Script
    description: 调用 Amazon VC API 提交 Campaign,请求携带 attach 透传字段(写入 campaignId、correlationId),Amazon 在 callback 时原样返回
    script: |
      # TODO/PLACEHOLDER/CONTRACT_GATE: Amazon VC API 接口未确认
      # 待确认: Amazon VC API endpoint, 认证方式, 请求体格式, attach 字段的具体协议位置(header/body)
      # 缺失契约: Amazon API endpoint, 认证 token, 错误码映射, attach 字段大小限制
      # 影响: 无法提交到 Amazon, 无法确认 attach 透传机制在实际 API 中的可用性
      # Owner: External / Builder
      # 补齐方式: 确认 Amazon VC API 文档后补充实现,核实 attach 字段在 callback 载荷中原样返回
      import json
      
      campaignId = "{{ outputs['create-campaign'].campaignId }}"
      excelFileUrl = "{{ inputs.excelFileUrl }}"
      correlationId = "{{ execution.id }}"  # CONTRACT_GATE: 暂用 Kestra 执行 ID 作为操作关联号占位, 是否采用平台原生 execution.id 或另行生成(如 UUID)待 Audit Design 确认
      attach = {"campaignId": campaignId, "correlationId": correlationId}  # 用户澄清(2026-08-11): attach 用于存放业务数据, callback 时原样返回, 用于定位记录并关联审计事件
      
      # PLACEHOLDER: 实际应调用 Amazon VC API, 并在请求中携带 attach
      submitSuccess = True  # CONTRACT_GATE: 占位返回 true
      amazonErrorMessage = None
      
      print(json.dumps({
        "submitSuccess": submitSuccess,
        "amazonErrorMessage": amazonErrorMessage
      }))

  # 业务节点: 平台控制任务(控制: Amazon 提交分支)
  - id: check-submit-success
    type: io.kestra.core.tasks.flows.If
    condition: "{{ outputs['submit-to-amazon'].submitSuccess == false }}"
    then:
      # 业务节点: 失败(AMAZON_SUBMIT_FAILED)
      - id: fail-submit-error
        type: io.kestra.core.tasks.flows.Fail
        errorMessage: "Amazon API 提交失败: {{ outputs['submit-to-amazon'].amazonErrorMessage }}"

  # 业务节点: 成功(CAMPAIGN_CREATED_PENDING)
  - id: success-pending
    type: io.kestra.core.tasks.flows.Return
    format: |
      {
        "resultCode": "CAMPAIGN_CREATED_PENDING",
        "campaignId": "{{ outputs['create-campaign'].campaignId }}",
        "campaignName": "{{ inputs.campaignName }}",
        "status": "submitting",
        "excelSnapshotUrl": "{{ inputs.excelFileUrl }}"
      }
```

### 8.2 Draft Kestra YAML — callback Flow

```yaml
# Draft YAML for vc-coupon-create callback Flow
# 草稿 — 不可执行、不可部署
# 版本: v0.1-draft
# 最后更新: 2026-08-10

id: vc-coupon-create-callback
namespace: amazon_vc
description: VC Coupon Campaign 创建 Action(callback Flow)

inputs:
  - id: mqPayload
    type: JSON
    description: MQ 消息载荷

tasks:
  # 业务节点: 校验回调可信性
  - id: validate-callback
    type: io.kestra.plugin.scripts.python.Script
    description: 验证 MQ 消息来源和签名
    script: |
      # TODO/PLACEHOLDER/CONTRACT_GATE: MQ 消息校验规则未确认
      # 待确认: MQ 消息签名验证方式
      # 缺失契约: MQ 消息格式、签名算法、可信来源列表
      # 影响: 无法验证 callback 可信性
      # Owner: Platform / Builder
      # 补齐方式: 确认 MQ 消息校验规则后补充实现
      import json
      
      mqPayload = {{ inputs.mqPayload }}
      
      # PLACEHOLDER: 实际应验证 MQ 消息签名
      trusted = True  # CONTRACT_GATE: 占位返回 true
      
      print(json.dumps({
        "trusted": trusted
      }))

  # 业务节点: 平台控制任务(控制: 回调可信性分支)
  - id: check-trusted
    type: io.kestra.core.tasks.flows.If
    condition: "{{ outputs['validate-callback'].trusted == false }}"
    then:
      # 业务节点: 拒绝(CALLBACK_NOT_TRUSTED)
      - id: reject-callback
        type: io.kestra.core.tasks.flows.Fail
        errorMessage: "MQ 消息来源不可信"

  # 业务节点: 按 Campaign 主键定位 Campaign
  - id: locate-campaign
    type: io.kestra.plugin.scripts.python.Script
    description: 从 MQ 消息载荷的 attach.campaignId 读取 Campaign 主键(ERP Object ID),按主键唯一定位 Campaign 记录,不依赖业务键反查;同时读取 attach.correlationId 用于关联本次 callback 的审计事件与 initiation 审计事件
    script: |
      # TODO/PLACEHOLDER/CONTRACT_GATE: ERP Query 接口未发布
      # 待确认: locate-campaign-by-id 接口标识(按 ERP Object ID 查询)
      # 缺失契约: ERP Query GraphQL endpoint, 字段名
      # 影响: 无法定位 Campaign
      # Owner: ERP Query / Builder
      # 补齐方式: 确认 GraphQL 查询 schema 后补充实现
      import json
      
      mqPayload = {{ inputs.mqPayload }}
      attach = mqPayload.get("attach", {})
      campaignId = attach.get("campaignId")  # 用户澄清(2026-08-11): attach 由提交时写入, callback 原样返回, 用主键直接定位, 不再按 campaignName 反查
      correlationId = attach.get("correlationId")  # 用户追问(2026-08-11): correlationId 需跨异步边界透传, 与 campaignId 共用 attach 机制
      
      # PLACEHOLDER: 实际应调用 ERP Query GraphQL, 按 campaignId(ERP Object ID)查询
      found = True  # CONTRACT_GATE: 占位返回 true
      currentStatus = "submitting"
      
      print(json.dumps({
        "found": found,
        "campaignId": campaignId,
        "correlationId": correlationId,
        "currentStatus": currentStatus
      }))

  # 业务节点: 平台控制任务(控制: Campaign 定位分支)
  - id: check-found
    type: io.kestra.core.tasks.flows.If
    condition: "{{ outputs['locate-campaign'].found == false }}"
    then:
      # 业务节点: 拒绝(CAMPAIGN_NOT_FOUND)
      - id: reject-not-found
        type: io.kestra.core.tasks.flows.Fail
        errorMessage: "Campaign 未找到"

  # 业务节点: 平台控制任务(控制: Amazon 回调状态分支)
  - id: check-callback-status
    type: io.kestra.core.tasks.flows.Switch
    value: "{{ inputs.mqPayload.status }}"
    cases:
      success:
        # 业务节点: 更新成功状态
        - id: update-success
          type: io.kestra.plugin.scripts.python.Script
          description: 更新 amazon_campaign_id 和 status=completed
          script: |
            # TODO/PLACEHOLDER/CONTRACT_GATE: ERP Object 更新接口未发布
            # 待确认: Campaign 对象更新接口标识
            # 缺失契约: ERP Object endpoint, 字段名, 更新语义
            # 影响: 无法更新 Campaign 状态
            # Owner: ERP Object Runtime / Builder
            # 补齐方式: 确认 Object 更新接口后补充实现
            import json
            
            campaignId = "{{ outputs['locate-campaign'].campaignId }}"
            mqPayload = {{ inputs.mqPayload }}
            amazonCampaignId = mqPayload.get("amazonCampaignId")
            
            # PLACEHOLDER: 实际应调用 ERP Object 更新接口
            updateSuccess = True  # CONTRACT_GATE: 占位返回 true
            
            print(json.dumps({
              "updateSuccess": updateSuccess
            }))

        # 业务节点: 触发 Coupon 数据同步子流程
        - id: trigger-coupon-sync
          type: io.kestra.plugin.scripts.python.Script
          description: C03 成功后,针对该 Campaign 主动触发一次 Coupon 数据同步子流程,不等待每日批量数仓同步;失败仅记录告警,不影响 callback 结果码
          script: |
            # TODO/PLACEHOLDER/CONTRACT_GATE: Coupon 数据同步子流程实现机制未确认
            # 待确认: 调用哪个接口拉取该 Campaign 的 Coupon 数据、如何创建/更新 amazon_vc.coupon 记录
            # 缺失契约: Coupon 同步接口 endpoint、字段映射、与每日批量同步任务的去重/兜底关系
            # 影响: 新建 Campaign 的 Coupon 数据在 F03 列表可见前存在延迟,只能依赖每日批量同步兜底
            # Owner: ERP Object Runtime / Builder
            # 补齐方式: 确认 Coupon 同步子流程的接口标识和字段映射后补充实现
            import json
            
            campaignId = "{{ outputs['locate-campaign'].campaignId }}"
            mqPayload = {{ inputs.mqPayload }}
            amazonCampaignId = mqPayload.get("amazonCampaignId")
            
            # PLACEHOLDER: 实际应触发 Coupon 数据同步子流程(不阻塞、失败不回滚 C03)
            syncTriggered = True  # CONTRACT_GATE: 占位返回 true
            
            print(json.dumps({
              "syncTriggered": syncTriggered
            }))

      failure:
        # 业务节点: 更新失败状态
        - id: update-failed
          type: io.kestra.plugin.scripts.python.Script
          description: 更新 status=failed 和 amazon_feedback
          script: |
            # TODO/PLACEHOLDER/CONTRACT_GATE: ERP Object 更新接口未发布
            # 待确认: Campaign 对象更新接口标识
            # 缺失契约: ERP Object endpoint, 字段名, 更新语义
            # 影响: 无法更新 Campaign 状态
            # Owner: ERP Object Runtime / Builder
            # 补齐方式: 确认 Object 更新接口后补充实现
            import json
            
            campaignId = "{{ outputs['locate-campaign'].campaignId }}"
            mqPayload = {{ inputs.mqPayload }}
            amazonErrorMessage = mqPayload.get("errorMessage")
            
            # PLACEHOLDER: 实际应调用 ERP Object 更新接口
            updateSuccess = True  # CONTRACT_GATE: 占位返回 true
            
            print(json.dumps({
              "updateSuccess": updateSuccess
            }))

  # 业务节点: callback 完成(CALLBACK_PROCESSED)
  - id: callback-complete
    type: io.kestra.core.tasks.flows.Return
    format: |
      {
        "resultCode": "CALLBACK_PROCESSED",
        "campaignId": "{{ outputs['locate-campaign'].campaignId }}",
        "callbackStatus": "{{ inputs.mqPayload.status }}",
        "couponSyncTriggered": "{{ outputs['trigger-coupon-sync'] is defined ? outputs['trigger-coupon-sync'].syncTriggered : false }}"
      }
```

## 9. 验收与消费者影响

### 9.1 端到端验收矩阵

| 场景 ID | 场景描述 | 前置条件 | 操作步骤 | 预期结果 | 追溯到节点/结果码 |
|---|---|---|---|---|---|
| E01 | 成功创建 Campaign | 用户具有权限、Store 存在、Agent 已生成活动名称并经用户确认、Excel 已上传到会话并获得公网链接、活动名称未重复 | 1. Agent 会话内确认活动名称和 Excel 内容<br/>2. Agent 触发 vc-coupon-create(传入 campaignName、excelFileUrl)<br/>3. 等待 Amazon MQ 回调 | 1. Campaign 记录已创建<br/>2. 状态为 `submitting`(ERP 本地统一态)<br/>3. excel_snapshot 已保存为用户会话附件的公网链接<br/>4. Agent 会话返回"活动创建成功,等待 Amazon 处理" | N01→N02→N03→N04→N05 → CAMPAIGN_CREATED_PENDING |
| E02 | Amazon 回调成功 | Campaign 已创建、状态为 `submitting`,提交时已在 `attach.campaignId` 写入该 Campaign 主键 | 1. MQ 消息到达(载荷含 `attach.campaignId` 原样返回)<br/>2. callback Flow 处理 | 1. 按 `attach.campaignId` 唯一定位到该 Campaign 记录<br/>2. amazon_campaign_id 已更新<br/>3. 状态变为 completed<br/>4. B 类 → A 类升级<br/>5. 已触发一次针对该 Campaign 的 Coupon 数据同步子流程(失败不影响本场景结果,仅记录告警)| C01→C02→C03→C05 → CALLBACK_PROCESSED |
| E03 | Amazon 回调失败 | Campaign 已创建、状态为 `submitting`,提交时已在 `attach.campaignId` 写入该 Campaign 主键 | 1. MQ 消息到达(载荷含 `attach.campaignId` 原样返回)<br/>2. callback Flow 处理 | 1. 按 `attach.campaignId` 唯一定位到该 Campaign 记录<br/>2. 状态变为 failed<br/>3. amazon_feedback 已记录错误信息<br/>4. 用户可在 F02 列表查看失败原因 | C01→C02→C04 → CALLBACK_PROCESSED |
| E04 | 活动名称重复拒绝 | 同一店铺下已存在同名 Campaign(任意状态)| 1. Agent 触发 vc-coupon-create | Agent 会话返回"活动名称已存在,请更换活动名称" | N01→N02 → CAMPAIGN_ALREADY_EXISTS |
| E05 | Store 不存在拒绝 | storeId 对应的 Store 对象不存在 | 1. Agent 触发 vc-coupon-create | Agent 会话返回"店铺不存在,请检查店铺 ID" | N01→N02→N03 → STORE_NOT_FOUND |
| E06 | 活动名称缺失拒绝 | Agent 未传入 campaignName(如对话层生成失败)| 1. Agent 触发 vc-coupon-create,campaignName 为空 | Agent 会话返回"输入参数不正确,请检查必填字段";N01 校验失败不记录任何审计事件(无 `campaignId`,无法挂到业务主体)| N01 → INVALID_PARAMS(不记录审计事件)|

### 9.2 消费者影响

| 消费方 | 消费内容 | 影响 | 兼容性要求 |
|---|---|---|---|
| F02 正在提交/提交失败列表 | Campaign 记录(status=submitting/failed)| 新增数据源 | 列表查询需支持 status 筛选 |
| vc-coupon-resubmit Action | Campaign 记录(status=failed, excel_snapshot)| 依赖 excel_snapshot URL(= 原始 excelFileUrl)| 需确保 URL 长期可访问,或由 Agent 重新提供 |
| F03 提交成功列表 | Campaign 记录(status=completed, amazon_campaign_id);Coupon 记录(由 C05 同步子流程即时创建/更新,不等待每日批量数仓同步)| C05 同步成功后,新建 Campaign 下的优惠券数据可即时出现在 F03;失败时依赖每日批量同步兜底,存在延迟 | 仅查询 status=completed 的 Campaign 记录;Coupon 同步子流程接口标识待确认(见控制记录 P1)|

<!-- SYSTEM-DESIGN-BODY:END -->