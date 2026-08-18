# 亚马逊 VC Coupon 管理系分设计工作台

> 本文件用于引导设计，不是技术系分正文，不构成 Builder 授权。最终 `system-design.md` 仅在所有适用子模块完成后生成。

## 1. 已确认的输入事实

| 事实 | 来源 | 影响模块 | 是否已消费 |
|---|---|---|---|
| PRD 版本 v1.0，2026-07-23 创建，2026-07-29 最后更新 | PRD 01 文档信息 | 全部 | ✅ 已消费 |
| 背景：Spt 功能下线迁移到 OnePort，Coupon BI 界面升级为 Coupon 管理界面 | PRD 02.1 背景 | Object/Action | ✅ 已消费 |
| 用户角色：运营/管理员 | PRD 02.2 用户痛点 | Policy | 待消费 |
| 核心目标：支持优惠券创建、重新提交、编辑预算、取消功能；优化界面展示（Tab 区分提交成功和正在提交/失败）| PRD 02.3 产品目标 | Action/Object | ✅ 已消费 |
| 非目标：导出列表、操作前置校验、Coupon 操作 Skill | PRD 02.4 非目标 | 全部 | ✅ 已消费 |
| F01 Coupon 创建：通过 Excel 模板提交（含站点、VC 店铺、多字段）| PRD F01 | Action | 待消费 |
| F02 正在提交/提交失败列表：B类（本地快照无Amazon ID）→ A类（有Amazon ID）| PRD F02 | Object/Action | ✅ 已消费 |
| F03 提交成功列表：Coupon×ASIN 粒度，支持详情、编辑预算、取消 | PRD F03 | Object/Action | ✅ 已消费 |
| 依赖亚马逊 VC 官方 API：Coupon 创建/编辑/取消/状态查询 | PRD 03.3 依赖关系 | Action | 待消费 |
| 依赖 Agent 工具能力：创建/重新提交通过 agent 对话触发 | PRD 03.3 依赖关系 | Action | 待消费 |
| 权限设计：Agent 操作权限（促销活动管理能力包）+ 界面按钮权限（管理权限/无权限）| PRD 05 权限设计 | Policy | 待消费 |
| Coupon 数据同步机制：每天定时任务从 Amazon VC API 拉取所有 Campaign 的 Coupon 数据，写入数仓表 `fct_amazon_vc_coupon`，再同步到 ERP（初始创建 + 日常更新统一处理）| 用户确认 | Object/Action | ✅ 已消费 |

## 2. 模块设计地图

| 顺序 | 模块 | 设计单元 | 依赖的已确认事实 | 当前状态 | 完成产物 | 下一步 |
|---|---|---|---|---|---|---|
| 1 | Object | VC Coupon Campaign（提交记录）| F02 数据源设计、活动级别粒度 | ✅ 已完成（通过）| `amazon-vc-coupon-campaign-design.md` v1.3 | 可进入构建 |
| 2 | Object | VC Coupon（优惠券×ASIN）| F03 提交成功列表、Coupon×ASIN 粒度 | ✅ 已完成（通过）| `amazon-vc-coupon-design.md` v1.6 | 可进入构建 |
| 3 | Action (pre-Policy) | vc-coupon-create（创建优惠券）| F01 创建流程、Excel 模板提交 | ✅ 已完成（阻塞:待 Policy 回填）| `amazon-vc-coupon-create-design.md` v1.4-draft | Policy 完成后回填并重新确认 |
| 4 | Action (pre-Policy) | vc-coupon-resubmit（重新提交）| F02 重新提交流程 | 待开始 | | 启动 Action Design |
| 5 | Action (pre-Policy) | vc-coupon-edit-budget（编辑预算）| F03 编辑预算流程 | 待开始 | | 启动 Action Design |
| 6 | Action (pre-Policy) | vc-coupon-cancel（取消优惠券）| F03 取消优惠券流程 | 待开始 | | 启动 Action Design |
| 7 | Policy | 促销活动管理权限 | PRD 05 权限设计、Agent 操作权限 + 界面按钮权限 | 待开始 | | 启动 Policy Design |
| 8 | Action (回填) | 所有 Action 回填 Policy Decision | Policy 完成后 | 待开始 | | 回填 Policy 并重新确认设计阶段结论 |
| 9 | Audit | 操作审计规则 | 所有 Action 的审计声明 | 待开始 | | 启动 Audit Design |


## 3. 当前设计任务

| 项目 | 内容 |
|---|---|
| 当前模块 | Action Design → `vc-coupon-create` 已完成(阻塞:待 Policy 回填)|
| 下一模块 | Action Design → 启动 `vc-coupon-resubmit`(重新提交优惠券)|
| 当前对象 / Action / 范围 | F02 重新提交流程、Excel 快照重新提交 |
| 已查证材料 | Campaign Object Design v1.3 已通过;Coupon Object Design v1.6 已通过;vc-coupon-create Action Design v1.4-draft 已完成(阻塞:待 Policy 回填)|
| 本轮唯一问题 | （待进入 vc-coupon-resubmit Action Design 后确定）|
| 推荐回答与影响 | — |
| 回答后路由 | 继续按模块设计地图顺序处理 vc-coupon-resubmit → vc-coupon-edit-budget → vc-coupon-cancel → Policy → Action 回填 → Audit。|

## 4. 已完成模块索引

| 模块 | 权威正文路径与版本 | 控制记录路径 | 已回链页面 / 下游模块 |
|---|---|---|---|
| Object: `amazon_vc.coupon_campaign` | `./amazon-vc-coupon-campaign-design.md` v1.3 | `./amazon-vc-coupon-campaign-control.md` v1.3 | F02 列表、vc-coupon-create、vc-coupon-resubmit Action |
| Object: `amazon_vc.coupon` | `./amazon-vc-coupon-design.md` v1.6 | `./amazon-vc-coupon-control.md` v1.6 | F03 列表、vc-coupon-edit-budget、vc-coupon-cancel Action |
| Action(pre-Policy): `vc-coupon-create` | `./amazon-vc-coupon-create-design.md` v1.4-draft | `./amazon-vc-coupon-create-control.md` v1.4-draft | F01 创建流程、F02 列表(新数据源)、F03 列表(C05 即时同步)|

## 5. Policy / Audit 适用性与 N/A 证据

> Policy 或 Audit 只有在本表登记"不适用"且每列均有可追溯证据时，最终汇编才可省略其章节。静默留空无效；证据缺失时保持"待判定"并路由当前设计任务。

| 模块 | 适用性 | PRD / Guard 事实锚点 | 适用性理由 | 确认人 / owner | 确认日期 / 证据 | 影响的 Action / 页面 |
|---|---|---|---|---|---|---|
| Policy | 适用 | PRD 05 权限设计 | 需要 Agent 操作权限（促销活动管理能力包）和界面按钮权限（管理权限/无权限）| 待确认 | 待确认 | 所有 Action + F01/F02/F03 界面 |
| Audit | 适用 | PRD F03 操作日志 Tab | 需要记录创建、编辑预算、取消等操作日志 | 待确认 | 待确认 | 所有 Action |

## 6. 汇编资格

| 检查项 | 结论 | 缺失内容或下一步 |
|---|---|---|
| 所有适用 Object Design 完成 | ✅ 满足 | Campaign v1.3 和 Coupon v1.6 均已完成且设计阶段结论"通过" |
| 所有适用 Action Design 完成 | 未满足 | 已完成:vc-coupon-create v1.4-draft(阻塞:待 Policy 回填);待设计:vc-coupon-resubmit、vc-coupon-edit-budget、vc-coupon-cancel |
| 适用 Policy Design 完成 | 未满足 | 待设计:促销活动管理权限 |
| 适用 Audit Design 完成 | 未满足 | 待设计:操作审计规则 |
| 所有适用模块的设计阶段结论为"通过"或"附条件通过"，且无未关闭 P0 | 未满足 | vc-coupon-create 设计阶段结论为"阻塞"(P0:待 Policy 回填);其他 Action 尚未开始 |
| Policy / Audit 不适用均有完整 N/A 证据 | N/A | Policy 和 Audit 均适用 |
| 消费 Policy Decision 或 Audit Event 的 Action 已在模块完成后回填并复核 | 未满足 | Policy/Audit 完成后需回填所有 Action |
| 跨模块与页面回链完成 | 未满足 | 待完成 |
| 可以生成最终 `system-design.md` | 否 | 所有子模块均未完成,vc-coupon-create 设计阶段结论"阻塞" |
