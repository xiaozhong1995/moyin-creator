# P1-6 多项目共享素材

状态：架构级。复用 Moyin 已有 project-storage 的 shared storage 思路，把角色、场景、媒体和摄影档案做显式引用，而不是复制 Toonflow 数据库。

## Moyin integration touchpoints

| 现有位置 | 真实改造点 |
|---|---|
| src/lib/project-storage.ts | 扩展 _shared 版本、权限/引用计数和迁移 |
| 角色/场景/媒体 stores | 增加 assetId、ownerProjectId、snapshot version |
| src/stores/app-settings-store.ts | 共享开关与默认范围 |
| director-store.ts | 生成前解析共享素材快照 |
| 项目设置 UI | 发布、取消共享、断开引用、冲突处理 |

跨项目引用必须记录版本快照；删除共享素材前检查引用。依赖 P0 memory/artifact refs 和 P1 query；不做云端素材库、多人编辑和自动合并。

