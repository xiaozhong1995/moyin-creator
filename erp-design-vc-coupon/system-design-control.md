# 亚马逊 VC Coupon 管理设计管控记录

> 本文件服务于系分协作和交付追溯，不是业务评审正文，也不替代各模块自己的构建控制。

## 1. 需求、工作台与来源摘要

| 项目 | 路径 / 版本 / 内容 |
|---|---|
| Canonical PRD | https://oneportai.feishu.cn/wiki/P3zKwKloziEWaMkeEHOcRUXanDh，版本 v1.0，更新时间 2026-07-29 |
| Guard 交接单 | （未提供，本次直接从 PRD 启动）|
| System Design 工作台 | `./erp-design-vc-coupon/system-design-workbench.md` 版本 v0.1 |
| 业务背景与目标 | Spt 功能下线迁移到 OnePort，Coupon BI 界面升级为 Coupon 管理界面；支持优惠券创建、重新提交、编辑预算、取消功能 |
| 本期范围与非目标 | 范围：F01 Coupon 创建、F02 正在提交/提交失败列表、F03 提交成功列表；非目标：导出列表、操作前置校验、Coupon操作Skill |
| 最终技术系分 | （未完成，待所有子模块完成后汇编）|

## 2. Guard 事实消费

| 已确认事实或携带事项 | PRD 定位 | 工作台/子 Design 消费位置 | 影响模块 | 后续处理或关闭阶段 |
|---|---|---|---|---|
| （未使用 Guard，本次直接从 PRD 启动）| | | | |

## 3. 子 Design 与交接索引

| 模块 | 业务范围 | 子 Design 权威正文路径与版本 | 子 Design 控制记录路径与版本 | 技术标识或实现附件 | 构建依据所在模块 | 协调事项 |
|---|---|---|---|---|---|---|
| （待填写）| | | | | | |

## 4. 模块构建资格索引

> 本索引是唯一跨模块构建资格证据：聚合既有 child Design 的原始设计阶段结论、P0、owner 与控制记录证据，以及最终 System 汇编状态，用于可验证路由；不创建统一业务 Gate，也不重新裁决 child 事实。`子模块原始设计阶段结论` 必须从 child Design 原样复制/引用，允许值仅为"通过" / "附条件通过" / "阻塞"。Builder eligible 为"是"仅当最终 `system-design.md` 已汇编、该原始设计阶段结论为"通过"或"附条件通过"、无未解决 P0 且源证据存在；显式用户授权仍须另行取得。

| 模块 | 适用单元 | 权威 Design/Release + 控制记录路径/版本 | 子模块原始设计阶段结论 | 未解决 P0 数量/状态 | 最终 System 汇编状态 | Builder eligible（是/否）| 证据/引用 |
|---|---|---|---|---|---|---|---|
| （待填写）| | | | | | | |

## 5. 最终汇编资格

| 项目 | 有效值 | 当前值 | 证据或下一步 |
|---|---|---|---|
| 最终汇编资格 | `未满足` / `已满足` | `未满足` | 所有子模块尚未开始设计 |

## 6. 待确认事项与风险

| 事项 | 影响的业务或页面 | 责任人 | 需要的证据或决定 | 计划关闭阶段 | 关联模块 | 状态 |
|---|---|---|---|---|---|---|---|
| Coupon 数据同步机制 | F01 创建、F03 列表 | 已确认 | 采用每天定时任务统一同步（初始创建 + 日常更新），且明确为 ELT 落地 SR 后同步到 ERP，非 ERP 直连 Amazon API | Object Design | Object、Action | ✅ 已关闭 |
| VC Coupon Campaign 与 VC Coupon 的主从关系 | F02/F03 列表、所有 Action | 已确认 | Campaign 业务键 `campaign_name`，1:N 关系 | Object Design | Object、Action | ✅ 已关闭 |
| VC Coupon 业务键粒度（coupon_id 是否需复合 asin）| F03 列表、Coupon 相关 Action | 已确认 | 用户确认 `coupon_id` 与 `asin` 为 1:1 关系，`coupon_id` 单独作为业务键成立，无需复合键 | Object Design | Object、Action | ✅ 已关闭 |
| VC Coupon Campaign 业务键与规约冲突（marketplace_code 派生属性 vs 业务键 editable 规约）| F01/F02 创建、Campaign 相关 Action | 已确认 | 用户选择方案 A：业务键简化为 `{store_id, campaign_name}`，`marketplace_code` 移出业务键，作为普通派生属性（`editable:false`）保留；`store_id` 已隐含市场信息 | Object Design | Object | ✅ 已关闭 |
| Agent 工具能力实现方式（Skill vs Agent Tool）| F01 创建、F02 重新提交 | 待确认 | PRD 07 待决策 #2 已确定用 Skill | Action Design | Action | 待确认 |
| Excel 模板站点支持范围 | F01 创建、F02 重新提交 | 待确认 | PRD 提到需包含美国、加拿大、英国、德国、日本 | Action Design | Action | 待确认 |

## 7. 页面与模块交接索引

| 页面 / 功能 | 工作台或最终正文位置 | 需要的 Object / Query 能力 | 需要的 Action / Policy / Audit 能力 | 外部候选提供方与消费契约 | UI / Capability Test 交接 |
|---|---|---|---|---|---|
| F01 Coupon 创建界面 | 待完成 | 创建 coupon_activity + coupon 记录 | vc-coupon-create Action、促销活动管理权限 | Agent 对话能力、亚马逊 VC API | 待交接 |
| F02 正在提交/提交失败列表 | 待完成 | 查询 coupon_activity（状态=pending/failed）| vc-coupon-resubmit Action、促销活动管理权限 | 亚马逊 VC API | 待交接 |
| F03 提交成功列表 | 待完成 | 查询 coupon（状态=active/expired/canceled等）| vc-coupon-edit-budget、vc-coupon-cancel Action、促销活动管理权限 | 亚马逊 VC API | 待交接 |
| F03 详情页 - 操作日志 Tab | 待完成 | 查询通用操作日志表 | Audit 审计事件 | 通用操作日志表 | 待交接 |

## 8. 变更影响与版本记录

| 变更 | 影响的工作台、最终正文或子 Design | 受影响模块 / Builder / 测试 / UI | 处理方式 | 记录日期 |
|---|---|---|---|---|
| （待记录）| | | | |

## 9. 模块完整性验收

| 模块 | 验收清单版本 | 必需结构是否完整 | 缺失项 / P0 | 验收结论 | 验收人 / 日期 | 证据 |
|---|---|---|---|---|---|---|
| （待验收）| | | | | | |

## 10. 模型知识一致性验收

| 校验域 | 校验对象 | 冲突数量 | P0 | P1 | P2 | 结论 | 证据 / 冲突记录 |
|---|---|---:|---:|---:|---:|---|---|
| 身份与命名 | Object、属性、Relation、Action、Decision、Event ID | 0 | 0 | 0 | 0 | 未执行 | |
| 属性与来源 | 类型、NULL、来源、最终值、更新时机 | 0 | 0 | 0 | 0 | 未执行 | |
| Relation 与读侧 | 基数、binding、Query、下游交接 | 0 | 0 | 0 | 0 | 未执行 | |
| 状态与 Action | 状态、结果码、流程、回调、补偿 | 0 | 0 | 0 | 0 | 未执行 | |
| Policy 与 Audit | 数据范围、字段可见性、审计事件和脱敏 | 0 | 0 | 0 | 0 | 未执行 | |
| 实现与验收 | YAML/Flow、接口、字段追踪、验收向量 | 0 | 0 | 0 | 0 | 未执行 | |

### 冲突记录

| 冲突 ID | 来源定位 A | 来源定位 B | 冲突描述 | 影响范围 | 等级 | Owner | 解决方案 | 关闭证据 | 状态 |
|---|---|---|---|---|---|---|---|---|---|
| （待记录）| | | | | | | | | |

## 11. 模型一致性报告

（无未解决冲突）
