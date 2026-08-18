# Canonical PRD 消费记录 — vc-coupon-create

> 本记录追踪 vc-coupon-create Action Design 对 Canonical PRD 的消费情况。

## PRD 元数据

| 项目 | 内容 |
|---|---|
| PRD 文档标识 | `P3zKwKloziEWaMkeEHOcRUXanDh` |
| PRD 标题 | VC Coupon 管理 |
| PRD 版本 | v1.0 |
| PRD 状态 | 待评审 |
| 创建日期 | 2026-07-23 |
| 最后更新日期 | 2026-07-29 |
| document_id | XsnRdJbQYoWbTbxMYSEcW7TInCe |
| revision_id | 1296 |
| PRD URL | https://oneportai.feishu.cn/wiki/P3zKwKloziEWaMkeEHOcRUXanDh |
| 读取时间 | 2026-08-10 21:02 UTC+8(首次);2026-08-11 13:48 UTC+8(补读「执行入参」「交互示例」「功能概述」等细分小节)|
| 读取方式 | `lark-cli docs +fetch --api-version v2 --scope section`(按 `--start-block-id` 逐节读取)|

## 消费章节

| 章节 ID | 章节标题 | 消费状态 | 提取内容 |
|---|---|---|---|
| `doxcncesUHLoqAI71dqQecRi1Ib` | 01 文档信息 | ✅ 已消费 | PRD 版本、创建日期、最后更新日期、负责人 |
| `doxcnqpwGonUB7eJHVo415d9kgd` | F01 功能概述 | ✅ 已消费(2026-08-11 补读)| Agent 提供 Excel 模板下载地址,用户填写后上传到会话 |
| `doxcnOYY3QXW9uPZ6PhzUCknukq` | F01 业务主流程图 | ✅ 已消费(2026-08-11 补读)| initiation 流程节点与分支 |
| `doxcnfJw6W4y2WCGxoXarF6daVg` | F01 执行入参 | ✅ 已消费(2026-08-11 补读)| 入参表:仅站点、VC 店铺、Excel 字段三项,活动名称不在入参表内 |
| `doxcn5oke8QpZFaMGOCdoviBp2f` | F01 交互示例 | ✅ 已消费(2026-08-11 补读)| Agent 对话层生成活动名称并经用户确认;Excel 上传到会话后自带公网下载直链 |
| `doxcnW17zVP12ASjZOopyDaugaf` | F02 数据源设计 | ✅ 已消费(2026-08-11 补读)| B/A 类记录转化机制 |

## 提取的业务事实

### F01 Coupon 创建流程

#### 触发方式与执行入参(PRD 原文,2026-08-11 补读确认)
- **触发方式**:用户在界面点击【创建优惠券】按钮发起 Agent 会话;Agent 提供亚马逊官方 Excel 模板下载地址,用户填写完成后**上传到会话**,Agent 整理汇总信息供用户确认后提交
- **执行入参表(PRD F01「执行入参」原文,仅此三项)**:
  - 站点(必填,用户提供):如 US
  - VC 店铺(必填,用户提供):如 WGE-US
  - Excel 字段(必填,用户填写 Excel):Coupon Name / Website Display Name / ASIN / Budget / Start Date / End Date / Discount / 限领一次
- **重要澄清**:活动名称(Campaign Name)**不在**执行入参表内。根据「交互示例」,活动名称由 **Agent 在对话层的"信息确认"环节生成**(示例格式 `20260729-WGE-US-Summer-Discount`)并展示给用户,用户回复"确认"后才提交给亚马逊接口。即活动名称的生成逻辑属于 Agent/对话层职责,不是 ERP Action 的输入生成规则。
- **Excel 文件的实际形态**:根据「交互示例」,用户上传到飞书会话的 Excel 附件本身即携带公网可下载的 `href` 直链(飞书云文档下载直链,带 token)。Excel 文件在到达 ERP Action 之前**已经是一个公网可下载的链接**,PRD 中不存在"上传 Excel 到 CDN"的独立步骤。

#### Excel 结构
- **行粒度**:一行 = 一张优惠券(Coupon × ASIN);一次提交可含多张优惠券,均挂在同一活动名称下

#### 业务流程(PRD 业务主流程图,2026-08-11 补读确认)
1. **提交阶段**:
   - 用户点击创建优惠券按钮,发起 Agent 会话
   - Agent 提供 Excel 模板下载地址
   - 用户下载、填写模板并上传到会话(附件自带公网下载直链)
   - Agent 接收 Excel,整理汇总信息(含 Agent 生成的活动名称)请用户确认
   - 用户确认后,Agent 提交 Excel 到亚马逊接口
   - 提交动作成功:生成本地提交记录,状态=正在提交(`pending_approval`/`pending_signature`),`amazon_campaign_id` 初始为 NULL(B 类记录),进入 F02 等待队列
   - 提交动作失败:Agent 会话内提示失败,不生成记录,请用户重新上传
2. **异步处理阶段**(不在本流程图展开,由 F02 状态机描述):
   - Amazon 通过 MQ 异步返回结果
   - 成功时:B 类记录获得 Amazon ID,流转至 F03(切换为亚马逊活动表)
   - 失败时:B 类记录升级为 A 类提交失败,活动 ID 显示出来,记录 `amazon_feedback` 错误信息

#### 失败处理
- **提交动作失败**(接口报错/超时/文件解析失败等):不生成记录,用户在会话内直接重新上传
- **异步处理失败**(亚马逊处理后返回失败):记录已存在(已从 B 类升级为 A 类),状态为 `failed`,记录存在于 F02"正在提交/提交失败列表",用户可查看失败原因并执行重新提交

#### 前置条件
- 用户具有促销活动管理权限(Policy Decision 待回填)
- store_id 对应的 Store 对象存在

#### 后置状态
- Campaign 记录已创建,状态为 `pending_*` 或(提交动作失败时)不创建记录
- `excel_snapshot` 直接保存用户上传时获得的公网下载链接,无需二次上传
- 若提交动作成功,等待 MQ 消息异步更新 `amazon_campaign_id`

## 与 System Design 的一致性

| System Design 事实 | PRD 来源 | 一致性状态 |
|---|---|---|
| Campaign 对象粒度为"活动名称级别" | F01 交互示例:活动名称在信息确认环节生成 | ✅ 一致 |
| 业务键 `{store_id, campaign_name}` | F01 执行入参:站点、VC 店铺;交互示例:活动名称 | ✅ 一致 |
| `amazon_campaign_id` 初始为 NULL | F01 业务主流程图:提交成功后状态=正在提交 | ✅ 一致 |
| MQ 异步返回 `amazon_campaign_id` | F02 数据源设计:B 类→A 类转化机制 | ✅ 一致 |
| `marketplace_code` 从 Store 派生 | F01 执行入参:站点 → Object Design 已明确 | ✅ 一致 |
| `excel_snapshot` 存储公网下载地址 | F01 交互示例:会话附件自带 href 直链 | ✅ 一致(Object Design v1.2 已确认为公网文件下载地址,非 JSON 内容)|

## 2026-08-11 修正记录

首次(2026-08-10)提取业务事实时,仅粗读了 F01 标题层级,未逐节读取「执行入参」「交互示例」「功能概述」的具体内容,基于经验推断了以下两处不存在于 PRD 原文的设计,均已在用户核实后修正:

| 首次(错误)提取 | 修正后(PRD 原文依据)|
|---|---|
| "Campaign name 可由用户提供或自动生成" → 推断为 Action 内部需实现自动生成规则 | PRD 执行入参表未列活动名称为入参;活动名称由 **Agent 对话层**在信息确认环节生成并经用户确认后才提交,Action 收到时应是确定值,缺失即拒绝 |
| "上传 Excel 到 CDN,获取公网下载地址" → 推断为 Action 内部需执行文件上传步骤 | PRD 交互示例显示 Excel 由用户上传到飞书会话,会话附件本身自带公网下载直链(`href`),Action 不需要也不应该再执行一次上传 |

## 冲突与未覆盖项

| 项目 | 状态 | 处理方式 |
|---|---|---|
| 无已知冲突(与 PRD 原文核实后)| — | — |
| P1:Store 对象标识确认 | 待确认 | 登记为 P1,不阻断设计 |
| P1:excelFileUrl(飞书会话附件直链)长期可用性 | 待确认 | 登记为 P1,不阻断设计 |
| P1:MQ 消息消费失败降级策略 | 待确认 | 登记为 P1,不阻断设计 |

## 设计覆盖范围确认

- ✅ F01 所有业务事实已提取并映射到 Action Design
- ✅ PRD 未明确但需要补齐的事项已登记为 P1
- ✅ 所有输入参数已追溯到 PRD 或 Object Design
- ✅ 所有业务流程节点已追溯到 PRD
- ✅ 成功/失败语义已明确并追溯到 PRD
