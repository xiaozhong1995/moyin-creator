# P0-2 章节事件提取

## 1. 决策

状态：**P0 implementation-ready**。吸收 Toonflow `generateEvents` 的“章节分块 -> 事件 -> 合并”思想；Moyin 使用本地 store、`callFeatureAPI('script_analysis')` 和已有 batch processor，不建立 HTTP route。

## 2. Moyin 改造点

| 文件 | 改造 |
|---|---|
| 新建 `src/types/novel-events.ts` | Event 与 artifact 协议类型 |
| 新建 `src/lib/novel/event-chunker.ts` | 按段落安全分块和上下文窗口 |
| 新建 `src/lib/novel/event-extractor.ts` | structured call、分块提取、重试 |
| 新建 `src/lib/novel/event-merger.ts` | 顺序校正、去重、跨块候选 |
| 新建 `src/stores/novel-event-store.ts` | 章节事件、用户编辑和版本 |
| 修改 `src/components/panels/script/index.tsx` | 章节事件时间线和确认入口 |
| 修改 `src/stores/api-config-store.ts` | P0 继续复用 `script_analysis`，不新增必填配置 |

## 3. 数据协议

```ts
type EventStatus = 'candidate'|'confirmed'|'rejected'|'superseded';
interface SourceRef { chapterId: string; startOffset: number; endOffset: number; quote: string; }
interface ChapterEvent {
  id: string; chapterId: string; order: number; title: string;
  participants: Array<{ name: string; characterId?: string }>;
  locations: string[]; time: string; conflict: string;
  action: string; result: string; foreshadowing: string[];
  importance: 'low'|'medium'|'high'; confidence: number;
  sourceRefs: SourceRef[]; unsupportedClaims: string[];
  status: EventStatus; editedBy: 'ai'|'user'; revision: number;
}
interface EventExtractionRun {
  runId: string; chapterId: string; sourceHash: string;
  status: 'queued'|'running'|'partial'|'completed'|'failed'|'cancelled';
  chunkIds: string[]; eventIds: string[]; artifactIds: string[];
}
```

AI 只能输出 source quote 和 offsets；合并不得制造新事实。confidence 不等于审批，只有用户确认事件才能注入改编上下文。

## 4. 分块和模型调用

`event-chunker` 以段落为单位，目标 6,000 字符、前后各 500 字符窗口；单段超限按句号/换行拆分。每块 payload 包含 chapterId、chunk order、正文、窗口、项目 confirmed memory 和输出协议。调用 `structured-call.ts`，使用 Skill `chapter_event_extraction`，每块独立 task item，最多 3 次重试。

`event-merger` 首先按 sourceRefs 排序；只有 source quote 重叠且 action/participants 高相似才自动合并，否则保留两个事件并增加 `possibleDuplicate`。offset 无法复核的事件为 warning，不得 confirmed。

## 5. 状态与持久化

`novel-event-store` 使用 `createProjectScopedStorage('novel-events')`；Artifact 交给 artifact repository。单块成功立即保存，合并失败保留成功块并把 run 标记 partial。用户编辑创建新 revision，旧事件 superseded；后续改编默认只读最新 confirmed。

## 6. UI

章节详情显示“提取事件”；进度按 chunk 展示，失败块单独重试。事件时间线支持编辑、合并、拆分、忽略、定位原文和确认。确认前显示 AI 来源和 unsupported claims；确认后显示 revision 和编辑者。

## 7. 测试与验收

覆盖跨块事件、重叠 sourceRef、offset 错误、模型非法 JSON、部分失败、用户编辑优先级、重复运行幂等。验收：长章不会一次塞进模型；每个事件可回原文；部分失败不丢成功事件；rejected 事件不再注入；确认事件能被 P0-0 context builder 消费。

## 8. 非目标

不实现向量检索、自动角色合并、自动覆盖 ScriptData、跨章节全局事件图；这些放 P1/P2。
