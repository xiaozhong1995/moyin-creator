# vc-coupon-create Action Design 管控记录

> 本文件支持 Builder、交付管理与技术评审,不替代 `amazon-vc-coupon-create-design.md` 的业务设计。

## 1. 标识与版本

| 项目 | 内容 |
|---|---|
| Action ID / Code | `vc-coupon-create` |
| Action 中文名称 | VC Coupon 优惠券活动创建 |
| PRD 来源 | F01 Coupon 创建流程 |
| PRD 版本 | v1.0(2026-07-29 最后更新)|
| 业务 Action Design | `./amazon-vc-coupon-create-design.md` / v1.4-draft |
| Canonical PRD 消费记录 | `./canonical-prd-consumption-vc-coupon-create.md` / v1.0 |
| 目标对象 Object ID | `amazon_vc.coupon_campaign` |
| 适用 Object Design 版本 | `./amazon-vc-coupon-campaign-design.md` / v1.3 |
| 目标 workspace / Builder owner | 待确认 |
| 变更类型 | 新 Action |

## 2. 输入与流程映射

| 业务流程节点 | Action 输入/输出 | Object Property / PRD | 逻辑接口调用 | 业务结果码 |
|---|---|---|---|---|
| 参数结构校验(N01)| inputs: storeId, campaignName, excelFileUrl(均必填)| PRD F01 输入参数:VC 店铺;交互示例(活动名称由 Agent 生成经用户确认后传入,Excel 已是会话附件公网直链)| — | INVALID_PARAMS |
| 幂等定位(N02)| inputs: storeId, campaignName | `store_id`, `campaign_name`(业务键)| query-campaign-by-key | CAMPAIGN_ALREADY_EXISTS |
| 查询 Store 对象(N03)| inputs: storeId | `store_id` → 派生 `marketplace_code` | query-store-by-id | STORE_NOT_FOUND |
| 创建 Campaign 记录(N04)| inputs: campaignName, excelFileUrl → outputs: campaignId, status | `campaign_name`, `store_id`, `marketplace_code`, `excel_snapshot`(= excelFileUrl), `status` | create-campaign-record | CAMPAIGN_CREATE_FAILED |
| 提交到 Amazon API(N05)| — → attach.campaignId, attach.correlationId | PRD F01 提交阶段;用户澄清(2026-08-11)attach 透传主键机制,同时携带 correlationId 供 callback 侧审计事件关联 | submit-campaign-to-amazon | AMAZON_SUBMIT_FAILED, CAMPAIGN_CREATED_PENDING |

**修正记录(2026-08-11)**:原设计中的"上传 Excel 到 CDN"(原 N04)和"自动生成 campaignName"(原 N05)节点已删除,理由见 §4 修正说明。

## 3. callback Flow 节点映射

| callback 节点 | 输入/输出 | Object Property / PRD | 逻辑接口调用 | 结果码 |
|---|---|---|---|---|
| 校验回调可信性(C01)| MQ 消息载荷 | 外部事件规约 | — | CALLBACK_NOT_TRUSTED |
| 按 Campaign 主键定位 Campaign(C02)| attach.campaignId | Campaign 主键(ERP Object ID)| locate-campaign-by-id | CAMPAIGN_NOT_FOUND |
| 更新成功状态(C03)| amazonCampaignId | `amazon_campaign_id`, `status=completed` | update-campaign-amazon-id | CALLBACK_PROCESSED |
| 更新失败状态(C04)| amazonErrorMessage | `status=failed`, `amazon_feedback` | update-campaign-failed-status | CALLBACK_PROCESSED |
| 触发 Coupon 数据同步子流程(C05)| campaignId | `amazon_vc.coupon`(下游对象,即时同步)| trigger-coupon-sync | CALLBACK_PROCESSED |

## 4. 兼容性、风险与构建依据

| 类型 | 事项 | 影响 | 责任人 | 关闭证据或构建依据 |
|---|---|---|---|---|
| P0 | Canonical PRD 已直接读取并消费 | 设计基线必须来自 PRD | Action Design | ✅ 已关闭:PRD 文档 P3zKwKloziEWaMkeEHOcRUXanDh v1.0 已读取,F01 章节已消费,消费记录见 `canonical-prd-consumption-vc-coupon-create.md` |
| P0 | Object Design v1.3 已通过,无未关闭 P0 | Action 依赖对象定义 | Object Design | ✅ 已关闭:Object Design v1.3 设计阶段结论"通过"(复核),控制记录见 `amazon-vc-coupon-campaign-control.md` |
| P0 | Policy Decision 待回填 | Action 消费权限判定 | Policy Design | ❌ 未关闭:Policy Design 尚未开始,Action 保留 P0,待 Policy 完成后回填并重新确认设计阶段结论 |
| P1 | Store 对象标识确认 | 无法派生 marketplace_code | ERP Query / Builder | 待确认:Store 对象 Object ID、`marketplace_code` 字段名、查询接口标识 |
| P1 | MQ 消息消费失败降级策略 | callback 失败时无法更新 Campaign 状态 | Platform / Builder | 待确认:MQ 重试机制、超时处理、告警通知 |
| P1 | Amazon VC API 接口标识 | 无法提交到 Amazon | External / Builder | 待确认:Amazon VC API endpoint、认证方式、请求体格式、错误码映射 |
| P1 | ERP Query 接口标识 | 无法执行幂等定位和 Store 查询 | ERP Query / Builder | 待确认:GraphQL endpoint、query-campaign-by-key schema、query-store-by-id schema |
| P1 | ERP Object 创建/更新接口标识 | 无法创建 Campaign 记录和更新状态 | ERP Object Runtime / Builder | 待确认:Object 创建接口、更新接口、字段映射、初始 status 选择规则 |
| P1 | excelFileUrl 长期可用性 | 若飞书会话附件链接存在有效期,重新提交时可能失效 | Platform / Builder | 待确认:飞书云文档下载直链的有效期规则,失效后 vc-coupon-resubmit 的降级方案(重新要求用户上传)|
| P1 | Coupon 数据即时同步子流程实现机制 | callback 成功后 C05 需要触发的即时同步子流程尚无具体实现方案 | ERP Object / Builder | 待确认:同步子流程的触发方式(内部事件/直接调用)、目标接口标识、失败重试与告警机制;详见 `amazon-vc-coupon-design.md` §8、`amazon-vc-coupon-campaign-control.md` §3 对应 P1 |
| P1 | Amazon VC API attach 透传字段的实际协议行为 | C02 定位 Campaign 依赖 `attach.campaignId` 在 callback 中原样返回,若 Amazon VC API 实际不支持该字段或存在大小/类型限制,定位机制失效 | External / Builder | 待确认:Amazon VC API 文档中 attach 字段的请求位置(header/body)、数据类型、大小限制、是否在所有 callback 场景(成功/失败)下均原样返回 |
| P1 | `correlationId` 生成与取值机制 | 审计事件关联依赖 `correlationId`,当前 Draft YAML 暂用 Kestra `execution.id` 占位,是否采用平台原生执行 ID 或另行生成(如 UUID)、audit 平台如何消费该字段尚未确认 | Platform / Audit Design / Builder | 待确认:`correlationId` 的最终生成方式(execution.id 直接复用 vs 独立生成)、写入审计记录的字段名、Audit Design 对该关联号的消费和展示规则 |
| P2 | MQ 消息签名验证方式 | callback 可信性无法严格校验 | Platform / Builder | 待确认:MQ 消息格式、签名算法、可信来源列表 |

## 4.4 v1.4-draft 修正说明(2026-08-11)

用户追问"Campaign 详情页的操作日志如何通过 `correlationId` 关联到这个 Campaign",核实后发现两个问题:(1)`correlationId` 是内部审计链路追踪键,不是页面查询键,详情页应按审计对象中的 `campaignId` 过滤,而非 `correlationId`;(2)`correlationId` 如何跨越 initiation → callback 的异步边界传递,此前未定义传递机制;(3)`VC_CAMPAIGN_CREATE_FAILED` 原覆盖 N04(创建失败,无 `campaignId`)和 N05(提交失败,`campaignId` 已存在)两种场景但统一记为无 `campaignId` 的审计对象,导致 N05 失败记录无法归属到已创建的 Campaign 详情页:

| 原设计(v1.3-draft) | 问题 | 修正后(v1.4-draft)| 依据 |
|---|---|---|---|
| §7.2 仅说明 `correlationId` "在 Action 开始时生成,传递给所有子节点和 callback",未定义跨异步边界的传递机制 | initiation 与 callback 是两次独立触发的 Flow,没有天然调用链路可传递 `correlationId` | `correlationId` 与 `campaignId` 一并写入 N05 提交时的 `attach.correlationId`,callback 到达时原样读回,使 initiation 与 callback 的审计事件共享同一关联号 | 用户追问(2026-08-11):"怎么通过 correlationId 关联到这个 campaign 呢，现在日志是在 campaign 详情中展示的" |
| 未说明页面查询口径,隐含"按 `correlationId` 查询"的误解空间 | `correlationId` 是内部追踪键,不具备业务查询语义;页面应按 `campaignId` 过滤 | 新增 §7.3"页面查询口径":Campaign 详情页按审计对象 `campaignId` 过滤;`correlationId` 仅供技术排查同一次操作的完整链路,不作为页面查询键 | 同上 |
| `VC_CAMPAIGN_CREATE_FAILED` 统一覆盖 N04/N05,审计对象固定为 `{storeId, campaignName}`,不含 `campaignId` | N05(提交 Amazon 失败)发生时 Campaign 记录已创建、`campaignId` 已存在,但该失败记录因缺少 `campaignId` 无法挂到已创建 Campaign 的详情页,用户在详情页看不到"为什么提交失败" | 拆分为 `VC_CAMPAIGN_CREATE_FAILED`(仅 N04,审计对象 `{storeId, campaignName}`)与新增 `VC_CAMPAIGN_SUBMIT_FAILED`(N05,审计对象 `campaignId`)两个事件 | 同上,设计核查发现 |

用户进一步指出"操作日志在流程中没体现",即 §3.1/§3.3 的 mermaid 流程图此前只画了业务节点和结果码分支,没有标注审计事件在哪个环节被记录,读者无法从流程图直接看出审计声明(§7.1)与业务流程的对应关系:

| 原设计(v1.3-draft)| 问题 | 修正后(v1.4-draft)| 依据 |
|---|---|---|---|
| §3.1/§3.3 mermaid 图只有业务节点和结果码终态,无审计事件记录点 | 审计声明(§7.1)与流程图脱节,读者看流程图看不出"哪一步记录了哪个审计事件" | 在两张图中补充 `[[记录审计事件: ...]]` 双方括号节点,标注 `VC_CAMPAIGN_CREATE_ATTEMPT`(开始即记录)、`VC_CAMPAIGN_CREATE_REJECTED`(N01/N02/N03 拒绝分支汇总)、`VC_CAMPAIGN_CREATE_SUCCESS`/`VC_CAMPAIGN_CREATE_FAILED`(N04 成功/失败)、`VC_CAMPAIGN_SUBMIT_FAILED`(N05 失败)、`VC_CAMPAIGN_CALLBACK_PROCESSED`(C03/C04 之后汇总)的具体位置 | 用户追问(2026-08-11):"操作日志在流程中没体现" |

以上修正已同步到 `amazon-vc-coupon-create-design.md` §3.1/§3.3(mermaid 图新增审计事件节点及说明文字)、§7.1(拆分 `VC_CAMPAIGN_SUBMIT_FAILED`)、§7.2(correlationId 跨异步边界传递机制)、新增 §7.3(页面查询口径)。本控制记录 §6 审计与验收行同步更新;N05 输入/输出行(§2)补充 `attach.correlationId`。

> **设计阶段结论(v1.4-draft 复核)**:**阻塞**  
> **理由**:P0"Policy Decision 待回填"仍未关闭,维持阻塞。本次修正为审计事件归属与关联机制的正确性修正,未引入新的未关闭 P0,不改变阻塞原因。

> **构建结论**:**不可进入构建**。  
> **理由**:设计阶段结论为"阻塞",P0(Policy Decision)未关闭。

## 4.5 v1.4-draft 补充修正说明(2026-08-11,审计记录起点后移至 N04)

用户指出"在没有创建 campaign 记录前，都不记录审计日志，不然这个日志挂不回业务主体"。核实后确认:审计日志的核心价值在于能关联到 Campaign 详情页展示给用户,只有 N04 Campaign 记录创建成功、拿到 `campaignId` 这一刻才有了业务主体,后续所有审计事件才能正确归属到 Campaign 详情页。此前的设计(§4.4)虽已将 `VC_CAMPAIGN_CREATE_ATTEMPT` 后移到 N01 通过后触发,但 N01/N02/N03 拒绝时仍会产生 `ATTEMPT`/`REJECTED` 审计记录,这些记录因为没有 `campaignId` 而永远无法挂到任何 Campaign 详情页,只能留在全局审计查询中,实际业务价值有限:

| 原设计(v1.4-draft,§4.4)| 问题 | 修正后(v1.4-draft 补充)| 依据 |
|---|---|---|---|
| `VC_CAMPAIGN_CREATE_ATTEMPT` 在 N01 校验通过后触发(早于 N04 创建),审计对象为 `{storeId, campaignName}`,不含 `campaignId` | N01/N02/N03 拒绝时已产生 `ATTEMPT` 审计记录,但此时 Campaign 记录尚未创建,没有 `campaignId` 可关联,该审计记录无法挂到任何 Campaign 详情页,只能留在全局审计查询,用户在 Campaign 详情页看不到"为什么拒绝" | 审计记录起点后移至 **N04 Campaign 记录创建成功**,此时才有业务主体(`campaignId`);N01/N02/N03/N04 失败均不记录审计事件 | 用户反馈(2026-08-11):"在没有创建campaign记录前，都不记录审计日志，不然这个日志挂不回业务主体" |
| `VC_CAMPAIGN_CREATE_REJECTED` 覆盖 N02/N03 拒绝,审计对象为 `{storeId, campaignName}`,不含 `campaignId` | 同上,N02/N03 拒绝时产生的 `REJECTED` 审计记录也无法挂到 Campaign 详情页 | 废弃 `VC_CAMPAIGN_CREATE_REJECTED`,N02/N03 拒绝不记录审计事件 | 同上 |
| `VC_CAMPAIGN_CREATE_FAILED` 覆盖 N04 失败,审计对象为 `{storeId, campaignName}`,不含 `campaignId` | 同上,N04 创建失败时还没有 `campaignId`,该失败记录也无法挂到 Campaign 详情页 | 废弃 `VC_CAMPAIGN_CREATE_FAILED`,N04 失败不记录审计事件 | 同上 |

以上修正已同步到 `amazon-vc-coupon-create-design.md`:
- §3.1 mermaid 图:移除 `AuditAttempt`/`AuditRejected`/`AuditCreateFailed` 节点,仅保留 `AuditCreateSuccess`(N04 成功后触发)、`AuditSubmitFailed`(N05 失败)
- 新增"审计记录起点修正说明"段落,覆盖原"审计事件节点说明"与"N01 不记录审计事件修正说明"
- §3.2 节点表:N01/N02/N03/N04 行补充"不记录审计事件(无 `campaignId`,无法挂到业务主体)"备注
- §7.1 审计事件标识表:精简为 3 个事件,废弃 `VC_CAMPAIGN_CREATE_ATTEMPT`/`VC_CAMPAIGN_CREATE_REJECTED`/`VC_CAMPAIGN_CREATE_FAILED`
- §7.2 审计记录关联:`correlationId` 生成时机改为"N04 创建成功时"
- §7.3 页面查询口径:简化为"所有审计事件审计对象均含 `campaignId`,均可在 Campaign 详情页展示"
- §9.1 E06 场景:补充"无 `campaignId`,无法挂到业务主体"

本控制记录 §6 审计与验收表同步更新。

> **设计阶段结论(v1.4-draft 补充复核)**:**阻塞**  
> **理由**:P0"Policy Decision 待回填"仍未关闭,维持阻塞。本次修正为审计记录起点的正确性收窄,未引入新的未关闭 P0,不改变阻塞原因。

> **构建结论**:**不可进入构建**。  
> **理由**:设计阶段结论为"阻塞",P0(Policy Decision)未关闭。

## 4.3 v1.3-draft 修正说明(2026-08-11)

用户指出 callback 定位 Campaign 不应使用 `campaignName`(业务键)反查,而应使用提交时的 Campaign 主键,通过 Amazon VC API 的 `attach`(Map 类型透传字段,用于存放业务数据,callback 时原样返回)携带,callback 到达时直接读取该主键定位记录:

| 原设计(v1.2-draft) | 问题 | 修正后(v1.3-draft)| 依据 |
|---|---|---|---|
| C02 按 `campaignName`(业务键)反查定位 Campaign,逻辑接口为 `query-campaign-by-key` | 依赖业务键反查存在额外的定位路径和潜在的重名/变更边界情况,不如直接使用主键可靠 | N05 提交时在请求中写入 `attach.campaignId`(本次创建的 Campaign 主键);C02 从 callback 载荷的 `attach.campaignId` 读取该值,按主键唯一定位,不再反查业务键;逻辑接口改为 `locate-campaign-by-id` | 用户反馈(2026-08-11):"callback的时候，不要用按campaignName定位Campaign，而是用这条记录的主键，调用亚马逊的时候，有一个map attach可以存业务数据，callback的时候会原样返回，可以在这个里面存入主键，callback用它确定记录" |

以上修正已同步到 `amazon-vc-coupon-create-design.md` §3.3(mermaid 图、C02/N05 节点、C02/C05 修正说明)、§5.1(逻辑接口目录)、§5.2(N05 字段追踪矩阵)、§8.1/§8.2 Draft YAML、§9.1 验收矩阵(E02/E03)。新增 P1(Amazon VC API attach 透传字段的实际协议行为,见 §4)。

> **设计阶段结论(v1.3-draft 复核)**:**阻塞**  
> **理由**:P0"Policy Decision 待回填"仍未关闭,维持阻塞。本次修正为 callback 定位机制的可靠性改进,未引入新的未关闭 P0;新增 P1(attach 字段协议行为)已登记,不改变阻塞原因。

> **构建结论**:**不可进入构建**。  
> **理由**:设计阶段结论为"阻塞",P0(Policy Decision)未关闭。

## 4.1 v1.1 修正说明(2026-08-11)

用户核实 PRD F01 原文后指出两处设计偏差,已回读 PRD「执行入参」「功能概述」「交互示例」章节并修正:

| 原设计(v1.0-draft) | 问题 | 修正后(v1.1-draft)| PRD 依据 |
|---|---|---|---|
| `campaignName` 为可选输入,NULL 时由 Action 内部自动生成(格式 `YYYYMMDD-{店铺简称}-{站点}-{描述}`) | PRD 执行入参表未定义活动名称生成规则;交互示例显示活动名称由 Agent 在对话层"信息确认"环节生成并展示给用户确认,到达 Action 时应已是确定值。Action 内部再生成一套规则属于臆造业务逻辑 | `campaignName` 改为必填输入,缺失时直接拒绝(`INVALID_PARAMS`),不在 Action 内实现生成规则 | PRD F01「执行入参」表(仅列站点/VC 店铺/Excel 字段为入参);「交互示例」信息确认环节 |
| Action 内新增"上传 Excel 到 CDN"节点,接收 `excelFile` 二进制,调用 CDN 上传获取公网 URL | PRD 交互示例显示用户将填好的 Excel"上传到会话"(飞书会话内上传),会话附件本身携带公网可下载直链(`<figure href="...">`)。Excel 到达 Action 之前已经是公网链接,无需二次上传 | 输入改为 `excelFileUrl`(字符串,公网下载地址),删除"上传 Excel 到 CDN"节点,直接写入 `excel_snapshot` | PRD F01「功能概述」(用户上传完成后上传到会话);「交互示例」附件展示 |
| `marketplace` 作为输入参数传入 | PRD 执行入参表列出"站点",同时 Object Design 声明 `marketplace_code` 通过 `storeId` 查询 Store 对象派生,两者冲突 | 删除 `marketplace` 输入参数,只保留 `storeId`;N03 查询 Store 获取 `marketplace_code`。PRD 执行入参表的"站点"只在 Agent 对话层使用(如提供对应站点的 Excel 模板),不传给 Action | PRD F01「执行入参」表;Object Design v1.2 派生规则 |

以上修正已同步到 `amazon-vc-coupon-create-design.md` 的输入定义、流程节点表、结果码、逻辑接口、Draft YAML 和验收矩阵。

> **设计阶段结论**:**阻塞**  
> **理由**:P0"Policy Decision 待回填"未关闭——Policy Design 尚未开始,Action 暂时保留该 P0。待 Policy 完成后,本 Action 必须回填 Policy 版本与消费语义,重新确认原始设计阶段结论并关闭或保留可见 P0。

> **构建结论**:**不可进入构建**。  
> **理由**:设计阶段结论为"阻塞",P0 未关闭。

## 4.2 v1.2-draft 修正说明(2026-08-11)

用户指出 Coupon 数据的每日批量数仓同步任务尚未建成,新建 Campaign 下的优惠券数据若只依赖批量同步,会长时间无法出现在 F03 列表;用户明确触发时机为"callback 确定成功、拿到活动 ID 的那一刻发起一次同步"。同时清理了残留的 `pending_approval`/`pending_signature` 状态引用,统一为 ERP 本地统一态 `submitting`(详见 §4 P0 行"Object Design v1.2 已通过"对应的适用版本已升级为 v1.3):

| 原设计(v1.1-draft) | 问题 | 修正后(v1.2-draft)| 依据 |
|---|---|---|---|
| callback Flow 在 C03(更新成功状态)/C04(更新失败状态)之后直接结束(`CALLBACK_PROCESSED`),Coupon 数据依赖每日批量数仓同步任务 | 批量同步任务尚未建成,新建 Campaign 的优惠券数据会长时间不可见 | C03 之后新增 C05(触发 Coupon 数据同步子流程),`CALLBACK_PROCESSED` 结果码语义更新为"含即时同步触发";C05 失败仅记录告警,不影响 callback 结果码,不回滚 C03 | 用户反馈(2026-08-11):"创建完成后，还需要启动一个子流程，用于同步这个campaign"、"callback确定成功的时候，会得到一个活动id，这个时候发起一次同步";`amazon-vc-coupon-campaign-control.md` §4.1 v1.3 修正说明 |
| N04、§2.2、§5.2、§9.1/9.2 等处引用 `pending_approval`/`pending_signature` 作为 Campaign 初始/中间状态值 | PRD F02「状态机」原文仅定义"正在提交/提交失败/提交成功"三态,`pending approval & pending signature` 只是列表页字段说明中对"正在提交"含义的英文注释,不是持久化状态值 | 全部统一改为 ERP 本地统一态 `submitting`,不区分 Amazon 内部审批/签名子阶段 | 用户反馈(2026-08-11);PRD F02「状态机」`doxcnSlChnAjlC0wqorGVCaNylb`;`amazon-vc-coupon-campaign-control.md` §4.1 v1.3 修正说明 |

以上修正已同步到 `amazon-vc-coupon-create-design.md` §2.2、§3.3(mermaid 图、C05 节点)、§5.1、§5.2、§8.2 Draft YAML、§9.1、§9.2。适用 Object Design 版本已同步更新为 v1.3(见 §1)。

> **设计阶段结论(v1.2-draft 复核)**:**阻塞**  
> **理由**:P0"Policy Decision 待回填"仍未关闭,维持阻塞。本次修正新增 P1(Coupon 数据即时同步子流程实现机制,见 §4)已登记,不构成新的 P0,不改变阻塞原因。

> **构建结论**:**不可进入构建**。  
> **理由**:设计阶段结论为"阻塞",P0(Policy Decision)未关闭。

## 5. Draft YAML 与实现参考

| 项目 | 内容 |
|---|---|
| initiation Flow YAML | 见 `amazon-vc-coupon-create-design.md` §8.1 |
| callback Flow YAML | 见 `amazon-vc-coupon-create-design.md` §8.2 |
| 可执行性声明 | **草稿 — 不可执行、不可部署**。所有 YAML 为设计草稿,仅用于设计评审和 Builder 交接,不得上传、注册、运行或授权 Builder 直接使用。|
| 缺失契约标记 | 所有 `TODO/PLACEHOLDER/CONTRACT_GATE` 已在受影响 task 旁标注缺口、影响、Owner 和补齐方式 |
| P0/P1 依赖追踪 | 所有 P0/P1 已登记在本控制记录 §4,对应 YAML task 已标注缺失契约 |

## 6. 审计与验收

| 项目 | 内容 |
|---|---|
| 审计事件 ID | `VC_CAMPAIGN_CREATE_SUCCESS`(N04 创建成功,第一条审计记录,此前 N01/N02/N03 均不记录), `VC_CAMPAIGN_SUBMIT_FAILED`(N05 提交失败), `VC_CAMPAIGN_CALLBACK_PROCESSED`(callback 完成);已废弃:`VC_CAMPAIGN_CREATE_ATTEMPT`/`VC_CAMPAIGN_CREATE_REJECTED`/`VC_CAMPAIGN_CREATE_FAILED`(无 `campaignId`,无法挂到 Campaign 详情页)|
| 审计主体 | `createdById`, `createdByName`(initiation), `system`(callback)|
| 审计对象 | 所有审计事件的审计对象均含 `campaignId`,均可在 Campaign 详情页展示 |
| 操作关联号 | `correlationId`(N04 Campaign 记录创建成功时生成;跨 initiation→callback 异步边界通过 `attach.correlationId` 透传,与 `attach.campaignId` 同一机制;仅作内部链路追踪,不作页面查询键)|
| 页面查询口径 | Campaign 详情页"操作日志"按审计对象 `campaignId` 过滤;所有审计事件审计对象均含 `campaignId`,均可在详情页展示 |
| 端到端验收矩阵 | 见 `amazon-vc-coupon-create-design.md` §9.1 |
| 消费者影响 | F02 列表、vc-coupon-resubmit Action、F03 列表 |

## 7. 后续步骤与依赖

| 步骤 | 状态 | 依赖 | 责任人 |
|---|---|---|---|
| Policy Design 完成 | 待开始 | Policy Design Skill | Policy Designer |
| 回填 Policy Decision 到本 Action | 待开始 | Policy Design 完成 | Action Designer |
| 重新确认原始设计阶段结论 | 待开始 | Policy Decision 回填完成 | Action Designer |
| 关闭或保留可见 P0 | 待开始 | 重新确认设计阶段结论 | Action Designer |
| P1 依赖确认并补齐 | 待开始 | Builder 交接后 | Builder |
| Builder 实现 Action | 待开始 | P0 关闭、P1 确认完成 | Builder |