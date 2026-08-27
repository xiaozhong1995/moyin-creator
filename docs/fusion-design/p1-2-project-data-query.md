# P1-2 项目数据查询

状态：架构级。为 Agent 和 UI 提供只读查询层，不直接查询 Zustand 内部结构。

## Moyin integration touchpoints

| 现有位置 | 真实改造点 |
|---|---|
| src/stores/script-store.ts | 增加 selector/index builder，覆盖 episode/scene/shot/character |
| src/stores/director-store.ts | 加入 SplitScene、媒体状态和 prompt 来源 |
| src/stores/project-store.ts | 查询项目目录和 active project |
| src/lib/agent/tools/read-tools.ts | 注册 query_project、find_missing_refs、get_shot_neighbors |
| src/components/panels | 查询结果链接回原对象 |

P1 建立 ProjectQueryService 和版本化 QueryResult；先以内存索引重建，不引入数据库。必须支持 scope、分页、字段白名单、source refs 和脱敏。依赖 P0 Artifact、Memory、Task IDs；服务端检索不是本阶段目标。

