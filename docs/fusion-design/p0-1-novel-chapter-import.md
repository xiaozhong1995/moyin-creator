# P0-1 小说与章节导入

## 1. 决策

状态：**P0 implementation-ready**。小说原文与现有 `ScriptData` 隔离保存；导入只形成可追溯的 NovelSource/Chapter，不直接覆盖剧本、角色、场景或分镜。吸收 Toonflow 的小说入口和清洗思路，不迁移 HTTP route/SQLite。

## 2. Moyin 改造点

| 文件 | 改造 |
|---|---|
| 新建 `src/types/novel.ts` | NovelSource、NovelChapter、ChapterBlock、ImportStatus |
| 新建 `src/stores/novel-store.ts` | 项目级章节 CRUD、版本和归档 |
| 新建 `src/lib/novel/novel-import-service.ts` | 文本/文件读取、hash、编码和导入 |
| 新建 `src/lib/novel/chapter-splitter.ts` | 标题识别、候选切分、合并/拆分 |
| 修改 `src/components/panels/script/index.tsx` | 增加小说导入/章节入口，保留现有剧本输入 |
| 修改 `src/lib/project-storage.ts` | 仅补新 store 的 scoped key，不改旧迁移逻辑 |
| 修改 `src/lib/storage-migration.ts` | 注册 v1 空初始化，不迁移旧 ScriptData |

## 3. 冻结数据

```ts
type NovelSourceStatus = 'importing'|'ready'|'failed'|'archived';
type ChapterStatus = 'draft'|'splitting'|'needsReview'|'ready'|'extracting'|'partial'|'failed'|'archived';

interface NovelSource {
  id: string; projectId: string; name: string; fileName?: string;
  sourceHash: string; textLength: number; importedAt: number;
  status: NovelSourceStatus; chapterIds: string[]; version: number;
}
interface NovelChapter {
  id: string; projectId: string; sourceId: string; order: number;
  title: string; rawText: string; sourceHash: string; textLength: number;
  startOffset: number; endOffset: number; status: ChapterStatus;
  splitRule: 'heading'|'length-fallback'|'manual'; warnings: string[];
  updatedAt: number;
}
```

ID 为 `novel_<hash前8位>_<order>`；同一 source hash 和边界重复导入幂等。所有 offset 以 JS UTF-16 code unit 计，UI 定位时使用同一标准，禁止混用字节偏移。

## 4. 导入流程

```text
用户选文件/粘贴 -> 读取文本 -> 去 BOM/规范化换行 -> SHA-256
 -> 识别章节标题 -> 生成候选 -> 用户确认切分 -> 保存 source/chapter
```

Electron 文件读取复用现有文件选择能力；renderer 不直接访问任意路径。新增 preload IPC `novel-read-file` 时只接受用户选择结果或现有 dialog 返回的路径，并限制扩展名 `.txt/.md/.markdown`、最大 20 MB。粘贴文本走同一 parser。

标题规则优先匹配 `第...章`、`Chapter ...`、`第...节` 的整行；章节正文保留原文，不清洗叙事内容。无标题时按 12,000 UTF-16 units 切分，在段落边界回退，并标记 `needsReview`。

## 5. Store 与兼容

Zustand persist name 为 `moyin-novel-store`，使用 `createProjectScopedStorage('novel')`，状态只含当前项目的 source/chapter records。源文件不删除，归档替代删除；章节编辑创建 revision（保留 previousHash），不能改变历史事件的 sourceRef。

导入失败只更新 novel store 的 error，不触碰 `script-store`。项目删除沿用现有 `removeDir(_p/{id})`，不增加新的递归删除入口。

## 6. UI

在 Script 面板输入区新增“小说来源”tab：来源列表、导入、章节树、原文预览、章节状态、重切分、合并/拆分、归档。切分确认前显示标题和正文长度；章节详情提供“提取事件”，跳转 P0-2。已有剧本导入按钮和流程不改名。

## 7. 测试与验收

夹具覆盖 BOM、CRLF、中文标题、英文标题、无标题、重复导入、章节合并拆分、20 MB 限制、offset 定位和导入失败。验收：原文可回放；顺序稳定；重复导入不重复；无标题不静默 ready；失败不影响旧剧本；chapterId 可被事件和改编 run 引用。

## 8. 依赖与非目标

依赖冻结协议、P0-4 任务记录和 P0-6 记忆注入；可先用本地同步导入。P0 不实现小说自动改编、不把小说覆盖 ScriptData、不实现 PDF/Word OCR 和云端上传。
