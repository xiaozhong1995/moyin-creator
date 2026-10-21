# 魔因漫创（moyin-new）× 影策（open-ai-canvas）深度对比报告

> 报告性质：基于**源码实测**的技术与产品对比，非营销文案。
> 所有结论均标注证据来源（文件路径 / 命令输出）。无法验证的部分在「附录 B」集中列出，不做推测性结论。

---

## 0. 对比对象与取证方法

| 项 | 魔因漫创 moyin-new | 影策 open-ai-canvas |
|---|---|---|
| 本地路径 | `/Users/yl/Documents/Codex/2026-08-26/la/moyin-new` | `./.compare/open-ai-canvas`（本次克隆） |
| 远端 | `xiaozhong1995/moyin-creator`（fork）<br>上游规范仓库 `MemeCalculate/moyin-creator` | `ddcat-ai/open-ai-canvas` |
| 受检版本 | `package.json` = **0.2.3** | `VERSION` = **v1.6.1** |
| 受检提交 | 分支 `codex/p0-fusion`，HEAD `60e833c`，**但受检内容为「HEAD + 未提交工作树 + 未跟踪模块」**（见 §0.1） | `main`，浅克隆 HEAD（2026-10-08） |
| 许可证 | AGPL-3.0-or-later（+ 商业双许可） | MIT |

取证方式：

1. 克隆 open-ai-canvas 到工作区内 `.compare/open-ai-canvas`（`git clone --depth 1`）。
2. 双向读取 `package.json` / `go.mod` / `Dockerfile` / `docker-compose*.yml` / `electron-builder.yml` / `LICENSE` / `NOTICE` 等元数据。
3. 代码级枚举：画布节点类型、模型供应商插件数量、IPC 通道、测试文件数、模块目录。
4. 交叉核对 README 声明与代码实现（本报告对**声明与实现不一致处**单独标注）。
5. 用 GitHub API 核对两个项目的客观社区指标。

**一个重要前置事实**：本地 moyin-new 并非公开仓库的原始状态。

```
$ git merge-base HEAD FETCH_HEAD   # FETCH_HEAD = MemeCalculate/moyin-creator main
d3cda921...
$ git rev-list --left-right --count HEAD...FETCH_HEAD
17	2
```

即：**本地这一份 moyin-new 领先公开上游 17 个提交、落后 2 个（且落后的 2 个仅为 README 改动）**。领先的 17 个提交包含 `feat: integrate Toonflow P0 story planning`、`feat: strengthen video prompt quality gates`、`docs: define storyboard output gates` 等，并新增了上游不存在的 `docs/fusion-design/`（`git ls-tree FETCH_HEAD | grep -c fusion-design` = 0）。

**结论**：本报告描述的 moyin-new 是「公开版魔因漫创 + 未发布的 AI 编剧流水线（Toonflow P0 融合）」的工作分支。评价它时不能等同于公开仓库的 0.2.3 稳定版。

### 0.1 更重要的前置事实：受检状态是「未提交的工作树」

`git status --short` 显示工作树**远不止**领先 17 个提交：

```
69 files changed, 31269 insertions(+), 31273 deletions(-)
modified: 61   deleted: 8   added: 0   untracked: 45
```

进一步取证后，这批改动要分成**两类**，性质完全不同：

**（一）31k/31k 的巨大 churn 主要是行尾变化，不是逻辑变更。**
对 `electron/main.ts` 的 diff 做字节级检查，被删除的行仍是 `\r\n` 结尾，新增行为 `\n`：

```
$ git diff electron/main.ts | od -c | head
- / /   C o p y r i g h t   ( c )   2 0 2 5   h o t f l o w 2 0 2 4 \r \n
+ / /   C o p y r i g h t   ( c )   2 0 2 5   h o t f l o w 2 0 2 4 \n
```

即**整个工作树被做了 CRLF → LF 归一化**。这解释了为什么插入数与删除数几乎相等（31,269 ≈ 31,273）。

**（二）真正的未提交工作量，集中在两个地方：**

| 类型 | 内容 |
|---|---|
| **完全未跟踪的整个模块** | `src/lib/h3/`（`h3-api.ts`、`h3-asset-source.ts`、`h3-skill-guide.ts`、`prompt-rewriter.ts`、`ref-asset-candidates.ts` + 2 个测试）与 `src/components/panels/h3/`（7 个文件）——**H3 工作台整个功能从未提交** |
| **被删除的组件（已从工作树移除）** | `panels/director/shot-grid-view.tsx`、`shot-list-panel.tsx`、`shot-properties-panel.tsx`、`use-angle-switch.ts`、`use-image-generation.ts`、`panels/script/shot-breakdown.tsx`、`shot-list.tsx`、`lib/script/shot-generator.ts`（导演/剧本面板正在重构） |
| 其他未跟踪 | `skill-templates/image_prompt_writing.md`、`panels/director/normalize-url.ts`、若干 `__tests__`、`.zcode/plans/*` |

**对本报告的含义（重要）：**

1. 本报告读取的是**工作树内容**，与 `HEAD 60e833c` 并不等价 —— 例如「H3 工作台」在 git 里**根本不存在**。
2. 该状态**无法从任何远端仓库复现**：需要「上游 main + 未推送的 17 个提交 + 未提交的工作树 + 未跟踪的 H3 模块」四层叠加。
3. **给这份分支的维护者一个实操警告**：如果直接 `git add -A` 提交，会把 31k 行的 CRLF→LF 归一化混进业务改动，**摧毁 `git blame` 并产生不可审查的巨型 diff**。建议先单独提交一次「`.gitattributes` + 行尾归一化」，再提交业务改动；同时把 `.compare/`（本报告克隆的 678MB 对照仓库）与 `.zcode/` 加入 `.gitignore`（当前 `.gitignore` 只有 `.worktrees/`，两者都会被 `git add -A` 吞进去）。

---

## 1. 一句话结论

- **影策 = 「平台」**：面向团队/工作室的多用户 Web 平台。自由画布是组织一切创作的骨架，Go 后端提供账号、计费、任务队列、素材存储、云端 Agent 和服务端成片渲染。工程规模大（≈36.8 万行）、测试厚（642 个测试文件）、插件化供应商（≈100 个模型协议插件）。
- **魔因漫创 = 「工具」**：面向个人创作者的单机桌面应用。用**强顺序的生产流水线**（剧本 → 角色/场景 → 导演/S级 → 成片导出）替代自由画布，把「AI 二次校准 + 多镜头合并叙事（Seedance 2.0）+ 三层提示词融合」作为核心工艺，深度绑定本地文件系统与本地媒体资产。

**两者不是同类竞品，而是同一产业链上不同工位的工具**：影策覆盖「多人协作 + 编排 + 分发 + 商业化」，魔因覆盖「单人高密度批量产出 + 提示词工艺 + 本地资产自由」。

**若只问「成片质量」**（详见 §5.5）：这是**两种质量控制范式之争**，不是单方面碾压 ——
- **魔因 = 用自然语言规则约束 AI**（叙事理解 → 节拍 → 七类要素强制 → 语义复审 → 不合格拒收），强在**叙事层与合格率下限**，并独有**音画匹配**（对白唇形同步 + H3 音频参考驱动）。
- **影策 = 用显式空间建模约束 AI**（3D 白模预演摆场定机位 → `compilePrevisPrompt` 从场景编译出带镜头轴线/遮挡/灯光约束的提示词），强在**空间与摄影机的可控性**，另有魔因完全没有的 **AI 审美批改**（生成后问题定位与修改建议）和**任务占位**（槽位级返工粒度）。
- 但**影策的渲染器实测被封顶**（锁 1080p30 letterbox、无转场、调色不入片、不混 BGM 轨），所以**它也不是后期软件**；**魔因干脆不渲染**，把精修交给外部 NLE。

---

## 2. 项目身份与血统

### 2.1 血统链（关键，直接决定法律与维护风险）

**影策 open-ai-canvas**（`NOTICE` 明文声明）：

```
basketikun/infinite-canvas (MIT, base v0.5.0, commit 568f0f18)
   └── ddcat-ai/open-ai-canvas (MIT)  ← 多用户 Go 后端、任务处理与分析、
       私有资源存储、画布分享、影视生产工作流、画布 UI 重构、云端 Agent
```

- 上游 `basketikun/infinite-canvas`：**7,376 stars / 1,822 forks**，MIT。
- 影策自身：**1,128 stars / 354 forks / 48 open issues**，创建于 2026-07-22。
- 关键优势：**MIT 许可 + 上游声明清晰 + 上游仍活跃**。基于它做商业闭源产品在法律上最省事。
- 副作用：`web/package.json` 的包名至今仍叫 `infinite-canvas`、版本仍是 `0.1.0`（private），说明是「上游骨架 + 大规模二次开发」。生产环境的改名/版本治理尚未收口。

**魔因漫创 moyin-new**：

- 代码文件头统一为 `Copyright (c) 2025 hotflow2024`，而 `COMMERCIAL_LICENSE.md` 指向 `github.com/hotflow2024/moyin-creator`，`package.json.repository` 指向 `MemeCalculate/moyin-creator`，本地 fork remote 是 `xiaozhong1995/moyin-creator`，README 徽章又指向 `github.com/MemeCalculate/moyin-creator/releases`。
- **出现至少 4 个不同的组织/仓库标识**，版权与商业许可联系人存在归属不一致。对任何要求法务尽调的企业采购而言，这是**必须先澄清的红旗**。
- 上游规范仓库 `MemeCalculate/moyin-creator`：**4,660 stars / 941 forks**，AGPL-3.0，创建 2026-02-09。本地 fork（`xiaozhong1995`）为 0 stars。
- 内部包名自称 `@opencut/ai-core`（`src/packages/ai-core/index.ts` 注释 "AI core package for OpenCut"），导出面板注释 "Based on CineGen-AI StageExport.tsx"，Key 管理器注释 "Based on AionUi's ApiKeyManager pattern"。
- `docs/fusion-design/` 显示其战略主线是**融合 Toonflow 的 ScriptAgent / ProductionAgent 能力**，而不是融合 infinite-canvas。

> **判断**：影策的血统是「一条清晰的上游 MIT 主干 + 显式声明」；魔因的血统是「多来源拼装（OpenCut / CineGen-AI / AionUi / Toonflow）+ 组织标识不统一」。前者在合规与可维护性上明显更干净。

### 2.2 社区规模

| 指标 | 影策 | 魔因（上游规范仓库） |
|---|---|---|
| Stars | 1,128 | 4,660 |
| Forks | 354 | 941 |
| Open issues | 48 | 34 |
| 仓库创建 | 2026-07-22 | 2026-02-09 |
| 主语言 | TypeScript（+ Go 后端） | TypeScript（+ Electron） |
| 在线演示 | https://yingce.tv（test/test123456） | 无（百度网盘分发打包版，提取码 8888） |

魔因的 star 数更高（发布更早 + 桌面包分发门槛低），影策增长更快（3 个月 1.1k）。

---

## 3. 技术架构对比

### 3.1 总体架构

| 维度 | 魔因漫创 moyin-new | 影策 open-ai-canvas |
|---|---|---|
| 形态 | **Electron 桌面应用** | **浏览器 Web 应用 + Go 后端** |
| 前端 | React **18.2** + TypeScript **5.2** | React **19.2.7** + TypeScript **7.0.2** |
| 构建 | electron-vite **5** / Vite **5** | Vite **8.1.5** + Bun **1.3.9** |
| 状态 | Zustand **5**（26 个 store） | Zustand **5** + TanStack Query **5**（服务端状态） |
| UI | Radix UI + Tailwind **4** + shadcn 风格 | Ant Design **6** + Tailwind **4** + shadcn |
| 路由 | 单窗口多面板（13 个 tab，无路由库） | React Router **8**（多路由页面） |
| 后端 | **无**（Electron 主进程即后端） | **Go 1.25 + Gin 1.12 + GORM 1.31** |
| 数据库 | 无数据库；**文件系统 JSON**（每项目目录） | SQLite（本地）/ **PostgreSQL + Redis**（部署） |
| 对象存储 | 本地磁盘（可迁移数据目录） | 本地目录 / **阿里云 OSS / 腾讯云 COS** |
| 桌面能力 | Electron 主进程 **38 个 IPC 通道** | 无（依赖浏览器 + 服务端） |
| 代码规模 | 417 个 ts/tsx，**122,391 行** | Web 911 个文件 **174,366 行** + Go 921 个文件 **193,520 行** ≈ **368,000 行** |
| 测试 | Vitest，**48** 个测试文件 | Go **358** 个 `_test.go` + Web **284** 个测试文件 = **642** |

### 3.2 架构解读

**影策**是标准的三层 Web 架构（浏览器 → Gin → repository/model → DB/Redis → 外部模型渠道），`backend/internal/` 下 23 个域包（`agent`、`agentcontext`、`app`、`assets`、`auth`、`canvas`、`generation`、`handler`、`model`、`outbound`、`payment`、`platform`、`protocol`、`provider`、`repository`、`skills`、`storage`…），其中 `internal/app` 一个目录就有 **452 个文件**。这既是能力密度，也是**认知负担**：`AGENTS.md` 用了 16KB 专门约定分层方向、禁止跨层调用，说明复杂度已经需要靠文档约束来兜底。

**魔因**是标准 Electron 双层结构，但把「后端职责」全部压进主进程：`electron/main.ts` 单文件 **1,831 行**，承载图片落盘、图床上传、AI HTTP 代理、文件存储、数据目录迁移、缓存清理、自动更新等 38 个 IPC 能力。**单文件 1831 行是一个明确的坏味道**——它是全应用的信息瓶颈与并发风险点。

### 3.3 关键设计取向差异

| 问题 | 魔因的选择 | 影策的选择 |
|---|---|---|
| 数据在哪 | 用户本地磁盘，可整体搬迁/导入导出 | 服务端 DB + 对象存储，浏览器仅降级缓存 |
| 谁能用 | 单机单用户 | 多用户，账号 + 角色 + 配额 |
| 生成任务在哪跑 | 客户端轮询供应商 | 服务端异步 worker + 队列 + SSE |
| 成片在哪合成 | **不在应用内合成**（导出素材包给外部 NLE，见 §5.4） | 服务端 ffmpeg 归一化拼接 + SRT 字幕（见 §5.5，能力窄） |
| 断网/停机影响 | 只影响该次生成 | 影响全站（后端是单点，`backend` 不对外暴露） |

---

## 4. 产品形态：线性流水线 vs 可执行的节点图

这是两份产品**最根本的分野**，其它差异基本都是它的推论。

> ⚠️ **请注意一个常见误读**：不要以为影策是「一堆散乱节点、没有流程」。事实相反 —— **影策也有流水线，只是它把流水线画在了一张无限画布上**（新建画布默认就是一条引导式五步流水线，进度从图的连通性与任务状态推导）。完整机制见 **§4.4**，那是本节最重要的一节。

### 4.1 魔因：强顺序四阶段流水线

`src/stores/media-panel-store.ts` 定义了不可打乱的阶段：

```
Phase 01 剧本  → Phase 02 角色与场景 → Phase 03 导演工作台 → Phase 04 成片与导出
```

13 个功能 tab（同一文件）：`项目 / 概览 / 剧本 / 角色 / 场景 / 自由 / 导演 / S级 / H3工作台 / 资产 / 素材 / 导出 / 设置`。

其中 `自由` 是「文生图/图生图/电影级参数」的自由创作实验台（`src/stores/freedom-store.ts` 定义 `StudioMode = image | video | cinema`，含相机/镜头/焦距/光圈的独立历史），**它不是画布**，只是脱离流水线的单点生成器。

关键点：**魔因没有自由画布，且这是清醒的决策而非缺失。** `docs/fusion-design/p2-6-infinite-canvas.md` 原文：

> 状态：暂缓，架构级。……Moyin 当前剧本 -> 导演 -> 时间线是明确生产路径；若未来确有非线性编排需求，应先定义节点类型、引用关系、布局持久化、撤销/重做、缩放性能和与现有对象的双向映射，再评估画布。**当前不替换既有工作台。**

### 4.2 影策：自由画布即操作系统

`web/src/types/canvas.ts` 的 `CanvasNodeType` 枚举给出 **18 种内置节点**：

| 节点 | label | 节点 | label |
|---|---|---|---|
| `image` | 图片 | `frame` | 背板 |
| `text` | 文本 | `markdown` | Markdown |
| `drawing` | 绘图 | `svg` | SVG |
| `script` | 分镜脚本 | `html` | HTML |
| `skill` | 技能 | `panorama` | 全景 |
| `config` | 生成配置 | `compare` | 对比 |
| `video` | 视频 | `chart` | 图表 |
| `audio` | 音频 | `colorgrade` | 调色 |
| `batch-table` | 批量创作表 | `media-conversion` | 转换 |

并且 `PluginCanvasNodeType`（同文件）允许**插件注册新节点类型**——节点系统本身是可扩展的。

画布之上还有 12 种工作流语义（`CanvasWorkflowKind`）：

```
free | script | story_input | character | scene | storyboard
| shot | final | styleboard | reference_set | reference_video | action_board
```

以及 11 种视频编辑算子（`CanvasVideoEditOperation`）：`text_to_video / image_to_video / reference_to_video / extend / inpaint / replace_element / camera_motion / style_transfer / audio_to_video / compare_versions / concat`。

**能力清单**（README + `docs/content/docs/overview/features.mdx` 实测）：节点、连线、框选、缩放、小地图、撤销重做、导入导出、只读分享、版本历史（每画布保留最近 20 份快照、最短间隔 5 分钟）、保存冲突保护（服务端版本核对，冲突时停自动提交并保留本地草稿）、节点智能引用（AutoLink，识别 `图1 / image1` 并绑定已连接素材）、批量创作表（全局提示词覆盖 + 连线自动刷新任务行）、宫格切分（4/9/16/25 及 5×5 自定义）、多角度 3D 编辑器、抓手/区域选择双工具（对应 tldraw / Excalidraw 双绘图引擎）。

### 4.3 分野的后果

| 后果 | 魔因（流水线） | 影策（画布） |
|---|---|---|
| 新人上手 | 极低：跟着 Phase 01→04 走 | 高：需要理解节点、连线、引用语义 |
| 批量产出效率 | **极高**：一键全流程、合并生成 | 中等：需手动编排或依赖工作流模板 |
| 非线性试错 | 差：想换镜头得回退阶段 | **极强**：任意节点可重跑、对比、替换 |
| 跨部门协作 | 不支持 | 支持（画布分享 + 只读预览 + 多用户） |
| 提示词工艺沉淀 | **强**：把工艺写进代码（校准器、评审器） | 强：把工艺写成「技能/插件/提示词库」 |
| 表达自由度 | 受流程约束 | 高（HTML/SVG/Markdown/图表节点都能进画布） |

### 4.4 「无限画布」到底是做什么的（**重要澄清**）

上一节把两边说成「线性流水线 vs 自由画布」，**这个二分法不准确**。取证后的事实是：**影策也有流水线，只是它把流水线画成了一张图。**

#### （1）新建画布默认就是一条引导式流水线

`createShortDramaPipeline(center)`（`web/src/lib/canvas/canvas-short-drama.ts`）在新画布上直接铺好 3 个节点 + 2 条连线：

| 节点 | 类型 | `workflowKind` | 初始标题 | 坐标 |
|---|---|---|---|---|
| 画风节点 | `Text` | `styleboard` | `项目画风 · 待选择` | `(x-760, y-170)` |
| 故事节点 | `Text` | `story_input` | `故事梗概` | `(x-760, y+170)` |
| 分镜节点 | `Script` | `storyboard` | `分镜脚本 · 待生成` | `(x+180, y)` |

两条连线都是 `styleNode/storyNode → scriptNode`，且**带类型化端口** `toHandleId: "storyboard:context"`。分镜节点的默认可见列是 `["shotNumber", "durationSeconds", "videoMotionPrompt", "dialogue", "assets"]`。

新建画布还有 `CanvasStarterMode = "guided" | "freeform"` 两种模式（外加项目关联画布的 `linked` 态）——**guided 就是这条五步流水线，freeform 才是空白画布**。

#### （2）进度是「从图里推导」出来的，不是手工标记

`deriveShortDramaProgress(nodes, connections)` 把图算成 5 步状态机：

```
选择画风 → 输入故事 → 生成分镜 → 生成视频 → 合并成片
（status: pending | current | completed）
```

判定方式很硬核，同时看**连通性**和**任务状态**：

- 「画风完成」= 有内容/提示词 **且该节点真的连到了分镜脚本上**（`isConnectedToStoryboard`）；
- 「故事完成」= 故事文本非空 **且连到了分镜脚本**；
- 「分镜完成」= 存在有意义的分镜行（行内含 `plotDescription` / `imageGenerationPrompt` / `videoMotionPrompt`）；
- 「视频完成」= **每一行分镜的 `videoNodeId` 都指向一个 `status === "success"` 且有内容的 `Video` 节点**；
- 「合并成片」= 存在 `workflowKind === "final"` 且成功的节点。

**注意这条**：进度判定直接读取 §5.5 提到的**任务占位**（`row.videoNodeId`）。也就是说「任务占位」和「画布」是同一套设计的两个面。

#### （3）连线不是装饰，是**带语义的数据通道**

`ConnectionHandle` 带 `handleId`，实测到的端口名包括：

| 端口 | 含义 |
|---|---|
| `storyboard:context` | 喂给分镜节点的上下文（画风/故事） |
| `row:${row.id}` | **精确喂给分镜表某一行的参考素材** |
| `character` / `image` / `video` / `audio` | 素材身份 |
| `audioVoice` / `audioLanguage` / `audioSpeed` / `audioFormat` / `audioInstructions` / `audioDialect` | **细到参数级**：把某个节点的输出注入到音频的特定参数 |

**这就是画布的核心价值**：把「哪个素材以什么身份喂给哪个任务」变成**可视化、可校验、可持久化、可分享**的图。配合节点智能引用（AutoLink，在提示词里输入 `图1` 就自动绑定已连接的素材），参考图管理从「到处复制粘贴 URL」变成「连一根线」。

#### （4）「无限」是真实的工程承诺，不是营销词

要在一张图上铺几百个镜头，需要真基建 —— 代码里都有：

| 机制 | 证据 |
|---|---|
| **节点三级 LOD** | `CanvasNodeRenderLOD = "shell" \| "preview" \| "full"`；总览模式用**迟滞**避免边界反复挂载/卸载编辑器（`previous ? scale < 0.27 : scale < 0.23`） |
| **渲染预算** | `CANVAS_MAX_RENDERED_NODES = 720`、`CANVAS_MAX_RENDERED_CONNECTIONS = 5000`（屏内节点不会因预算消失） |
| **空间索引** | `CanvasSpatialIndex.query(bounds, limit)` 做视口裁剪（分桶） |
| **性能模式** | `auto \| quality \| performance` |
| 组织能力 | 背板节点（`Frame`，框选成组）、文件夹卡片、叠放次序、节点搜索、小地图、全局快捷键 |

#### （5）所以它到底解决什么问题

| 问题 | 线性面板（魔因） | 节点图（影策） |
|---|---|---|
| 素材引用 | 存在全局 store（角色库/场景库），隐式共享 | **连线即引用**，显式、带角色语义、可定位到分镜行 |
| 进度 | 面板阶段 | **从图推导**（连通性 + 任务状态双重判定） |
| 返工 | 阶段回退 | 定位到单个节点 / 单个分镜行重跑 |
| 变体探索 | 覆盖式 | 分支、`compare` 节点 A/B、版本快照回滚 |
| 协作单元 | 整个项目 | **一张画布 = 一个可分享/可协作的工作单元** |
| 流程可改性 | 固定四阶段 | 可增删改节点、可自建工作流、可装工作流插件 |

> **一句话定义**：**无限画布 = 把 AI 影视生产的依赖关系图，变成一个可以看、可以连、可以校验、可以单独重跑、可以版本化、可以分享的工作台。** 它的目的不是「画着爽」，而是为了在**几十上百个镜头 × 角色参考 × 场景参考 × 风格 × 音频 × 多轮返工**之间，管理**引用关系**与**返工粒度**。

#### （6）这个价值什么时候才成立

这解释了为什么新手不该从影策起步：

- **镜头数少（<10）、单人、一次成型** → 画布是额外认知负担，线性面板更省心；
- **镜头数多（几十上百）+ 需要精确引用管理 + 需要逐镜返工 + 需要多人** → 画布的价值随复杂度**指数级上升**；
- **本质**：画布的价值随项目复杂度增长，而**新手还没有复杂度**。所以 §14.2 的结论（新手做精品选魔因）在架构上也是自洽的。

---

## 5. 功能能力矩阵

### 5.1 剧本与文本创作

| 能力 | 魔因 | 影策 |
|---|---|---|
| 剧本导入/解析 | ✅ 结构化拆解为场景/分镜/对白/角色（含 `SCRIPT_FORMAT_EXAMPLE.md` 格式规范） | ✅ 剧本节点 + `script` 工作流 |
| AI 编剧 | ✅ **强**：`src/lib/story-planning/`（2,730 行）含 `scene-understanding-service` / `beat-planner` / `shot-planner` / `prompt-planner` / `quality-reviewer` / `semantic-reviewer` / `orchestration` / `approval` / `artifact-repository`；流程为「整场理解 → 节拍 → 镜头 → 三层提示词 → 质量检查 → 预览 → 审批 → 写入」 | ✅ 云端 Agent + 技能 + 提示词库 |
| 小说/章节导入 | ✅ `src/lib/novel/`（`novel-import-service` / `chapter-splitter` / `event-extractor` / `event-merger` / `chapter-editor`） | ⚠ 未见独立小说章节模块（未验证） |
| 结构化输出约束 | ✅ 冻结协议 + zod 校验 + sourceHash + Artifact 引用 + 失败回退（`docs/fusion-design/01-frozen-data-and-ai-protocol.md`） | ✅ 声明式协议 `generation-contract.generated.ts` |
| 审批门禁 | ✅ `approval.ts` + `task-preview.ts`：生成先存预览，用户批准后原子替换该集 | ✅ 云端 Agent 的 `request_approval` + 画布写入内容快照哈希 |
| 多集/多幕 | ✅ episode 作用域（`scene-episode-assignment`） | ✅ 章节/项目结构 |
| 提示词外部化 | ✅ `skill-templates/*.md`（8 个：`screenplay_analysis` / `scene_understanding` / `scene_beat_planning` / `shot_planning` / `image_prompt_writing` / `video_prompt_writing` / `quality_review` / `chapter_event_extraction`）+ `src/lib/skills`（`skill-loader` / `skill-parser`）；打包时作为 `extraResources` 随应用分发 | ✅ 技能库 + 个人分类 + 社区技能仓库（judian-skills，34 个场景域包）+ 插件化 AI 能力（如 `prompt-optimizer`） |

**这一格是魔因目前最强的差异化**：它把「编剧到底怎么写才出好分镜」这个工艺问题**编码进流水线**——每场戏先产出 `SceneUnderstanding` 和 `StoryBeatPlan`，每个镜头必须有 `durationReason`，时长不再默认 3–4 秒，视频提示词必须含时间线/表演变化/运镜/音频信息，且有不合格即拒的质量门。影策把这些放在「技能（可被 Agent 调用）」层，灵活性更高，但**默认路径不保证一定走质量门**。

### 5.2 角色一致性

| 能力 | 魔因 | 影策 |
|---|---|---|
| 角色圣经 | ✅ `ai-core/services/character-bible.ts`（300 行）+ `character-library-store` | ✅ Character Bible（README 声称 6 层身份锚点）+ 角色库弹窗 + 画布角色参考节点 |
| 参考图绑定 | ✅ 角色参考图、变体服装；S级自动收集 @Image 引用 | ✅ 角色参考节点 + 参考槽位（`canvas-reference-slots`）+ 智能引用 |
| 跨分镜一致性手段 | 6 层身份锚点 + 三层提示词融合 + 组级校准 | 角色参考节点连线 + 引用系统 + 人工把关 |
| 多角度/视角切换 | ✅ RunningHub 视角生成（`runninghub-angles.ts`）、场景多样视角联合图 | ✅ 图片节点「多角度」3D 编辑器（天空盒/摄像头/方向箭头，`canvas-angle-scene.tsx`） |

### 5.3 分镜与视频生成

| 能力 | 魔因 | 影策 |
|---|---|---|
| 专业分镜参数 | ✅ 景别/机位/运动/时长/情绪/音效/环境音（`shot-size-selector` / `emotion-tags` / `sound-effect-tags` / `duration-selector`） | ✅ 结构化分镜列（`StoryboardColumn`：镜号/时长/剧情/对白/叙事意图/观众视角/表演调度/景别/情绪/光线氛围/音效/镜头/运动…） |
| 多镜头合并叙事 | ✅ **核心卖点**：S级板块把多镜分组，用 Seedance 2.0 一次生成连贯叙事视频 | ✅ `action_board` / `storyboard` 工作流 + 批量创作表 |
| 提示词三层融合 | ✅ `sclass-prompt-builder.ts`：动作 + 镜头语言 + 对白唇形同步 | ✅ 节点提示词面板 + 摄像机提示词库（`camera-prompt-library.ts`） |
| 参数约束校验 | ✅ **已实现**：`SEEDANCE_LIMITS = { maxImages: 9, maxVideos: 3, maxAudios: 3, maxPromptChars: 5000 }`，超限给 warning | ✅ 生成契约 + 插件声明式参数归一化 + 服务端校验 |
| 首帧图网格拼接 | ✅ N×N 策略，`@图片1 = 格子图` + `@图片2~9 = 角色参考图`（`sclass-prompt-builder.ts:305`） | ✅ `canvas-grid-split.ts`（4/9/16/25 + 5×5 自定义点选）、首尾帧、参考图 |
| 首尾帧 | ✅ 每分镜独立首帧/尾帧提示词 | ✅ 首尾帧生成模式（`needsEndFrame`） |
| 局部修改/续写 | ✅ 尾帧续写、扩写（`extend-edit-dialog`） | ✅ `inpaint` / `extend` / `replace_element` / `style_transfer` / `concat` 等 11 种算子 |
| 批量并行 | ✅ 一键全流程 + 多任务并行队列 + 自动重试 + 多 Key 轮询 | ✅ 批量创作表 + 生成批次（`CanvasGenerationBatch`，5 种批次状态、7 种条目状态） |
| 任务可恢复 | ✅ `task-center` + `artifact-repository` + checkpoint（**任务级**粒度） | ✅ 异步 worker + 取消/重试 + SSE 断线续传（`Last-Event-ID`）+ **任务占位（槽位级）**，见 §5.5 第 6 层 |
| **3D 白模预演（镜头设计）** | ❌ **完全没有**（无 3D、无摆场、无机位设定） | ✅ 导演台 3D-BOX：白模材质 + 演员原型/体型参数 + 语义姿态 + 景别 6 档 + 运镜 10 种 + 当前视图设机位 + 360° 全景背景 + 多镜序列器 + 白模视频录制 + 场景编译提示词，见 §5.5 第 2 层 |

**魔因还有一个影策没有的独立工位：H3 工作台**（`src/components/panels/h3/` + `src/lib/h3/`）。它不是 MiniMax 官方接口封装，而是对接**云端 ComfyUI 工作流 API**（`src/lib/h3/h3-api.ts` 头部注释原文），两种模式：

- **全能参考模式** `minimax_h3_image_audio_to_video_v2`：`prompt / duration(1-10) / resolution / seed / ref_image_0..8 / ref_audio_0..2` —— **支持最多 9 张参考图 + 3 条参考音频**，即「以音频驱动画面」；
- **首尾帧模式** `minimax_h3_lightx2v`：`prompt / duration(1-15) / resolution / first_frame / last_frame`。

配套还有 `h3-skill-guide.ts`、`prompt-rewriter.ts`、`ref-asset-candidates.ts`。影策对应能力由 `minimax-hailuo-video-v2` 与 `metaso-h3` 插件提供，但**是否有等价的「音频参考驱动」组合尚未验证**。

### 5.4 成片与导出（**重要分野**）

| 能力 | 魔因 | 影策 |
|---|---|---|
| 应用内视频剪辑时间线 | ⚠ **仅可视化 + 文件导出**：`panels/export/index.tsx` 头部注释 "Export View - Timeline visualization and export"，导出走 `exportDirectorToFolder` / `exportProjectFiles`；`simple-timeline-store` 只被 `SimpleTimeline.tsx` 与 `project-switcher.ts` 引用 | ✅ 有时间线编辑（视频轨 / **音频轨** / 字幕轨，`timeline-tracks.ts`）+ 快照吸附 + 撤销历史 |
| 应用内视频合成 | ❌ **已确认无编码/封装能力**：`src/lib/script/export-service.ts` 头部注释原文 "Packages shot assets into a structured folder **for external video editors**"；全仓无 FFmpeg；`mediabunny` 仅被 `src/lib/video-cache.ts` 引用，且**只导入解码侧符号** `Input / ALL_FORMATS / BlobSource / VideoSampleSink / VideoSample`（无 `Output` / `Conversion` / `Muxer`） | ✅ 两套渲染器，但**能力边界很窄**（见 §5.5）：① 服务端 `task_render.go` + `timeline_render_plan.go`（ffmpeg，固定 1080p30）；② 浏览器 `ffmpeg.wasm`（`timeline-export.ts`） |
| 字幕转写 | ❌ 未见 | ✅ `CANVAS_WHISPER_BASE_URL` → 本地 whisper.cpp，字幕入轨可编辑，渲染时烧录 |
| 导出形态 | 项目数据 / 素材文件 / 文件夹（本地落盘，面向外部 NLE） | 服务端渲染 mp4 / 浏览器导出 mp4 + 素材库导出 + 对账 CSV |

> **这是最容易被误判的一格，本次已取证确认。** `export-service.ts` 的注释直接写明导出产物是「for external video editors」——**魔因的设计意图就是「生成完交给外部剪辑软件」**。它的「成片」优势来自**模型侧**：用 Seedance 2.0 的多镜头合并叙事能力，让模型直接产出连贯片段，从而**在源头绕过本地剪辑**。代价是应用内没有后期精修，接缝不满意只能重生成。
>
> 影策有真实在跑的渲染管线，可以只重生成一个镜头再拼接，**单位返工成本低**；但它的渲染器是「归一化拼接器」而不是 NLE 输出，具体能力边界见 **§5.5**（这一节的结论在本次取证中被显著修正，原先高估了它的后期深度）。

### 5.5 专项：成片质量对比（机制层，非实测画质）

> **重要声明**：本节比较的是**两个项目为提升成片质量而实现的机制**，不是对输出画质的实测评分。本报告没有用同一剧本 + 同一模型对两边做盲测（需真实 API Key 与配额），因此**不对「谁的画面更好看」下结论**；只回答「谁在工程上更可能稳定产出好成片，以及在哪一层更强」。

成片质量可以拆成 6 层，两侧的强弱分布并不一致：

#### 第 1 层：可用模型的上限 → 影策略高

两个项目**都能调用同一批顶级模型**（Seedance 2.0/1.5、Veo 3.1、Sora 2、Kling、Wan、Hailuo 等），所以模型本身不是差异点。差异在**能触达的范围**：

- 魔因：4 个供应商模板（`memefast` / `runninghub` / `openai` / `custom`），`FEATURE_DEFAULT_MODEL` 按 platform 硬编码模型名 → **能用到什么模型，取决于模板里写了什么**。
- 影策：≈100 个声明式协议插件 → **上游出什么新模型，装包就能用**。

结论：**影策的上限更高**（可用最新/最强的模型，也可用官方直连或更便宜的中转）；但魔因的下限不低，因为它默认就能用到 Seedance 1.5 Pro / Veo 3.1 / Sora 2 这一档。

#### 第 2 层：生成前的质量门 → 魔因靠「提示词工艺 + 拒收」，影策靠「空间/摄影机显式建模」

**魔因的做法：把编剧与提示词的专业要求变成程序化拒收条件。**

| 机制 | 证据 |
|---|---|
| 先整场理解再切镜，而非逐行分镜 | `story-planning/scene-understanding-service.ts` → `beat-planner.ts` → `shot-planner.ts` |
| 每个镜头必须有 `durationReason`，时长不再默认 3–4 秒 | `docs/fusion-design/00-fusion-roadmap.md` 开门标准 |
| 首帧/尾帧提示词强制七类要素（景别机位 / 主体定格 / 光线 / 构图景深 / 环境道具 / 色彩影调 / 风格锚定），**缺一类即视为不合格** | `story-planning/structured-call.ts:139`、`prompt-planner.ts:25` |
| 视频提示词必须含可见动态 + 声音设计；无人物要明确写「无人」 | `prompt-planner.ts:31` |
| 尾帧与首帧强制同一角色外观、同一场景道具、**同一光线方向与色温** | `structured-call.ts:150` |
| LLM 语义复审视频提示词（不是只做格式校验） | `quality-reviewer.ts` + `semantic-reviewer.ts`（含 12 个专项测试） |
| 生成边界的强制门 | 提交 `4ab2780 fix: enforce planning output at generation boundaries`、`9e4d56d docs: define storyboard output gates` |

**影策的做法完全不同，而且是本节修正幅度第二大的地方：它用 3D 白模预演（导演台）在生成前把镜头「拍」出来。**

这不是故事板画稿，而是一个真实 Three.js 的 3D-BOX 闭环（自研，`docs/content/docs/overview/features.mdx` 原文「该版本是自研的 3D-BOX 核心闭环，不复制第三方实现」）：

| 能力 | 证据 |
|---|---|
| **白模（clay）材质**：整场景切为 `MeshStandardMaterial({ color: "#d6d9dd", roughness: 0.88 })`，录制前自动应用并在结束后恢复 | `web/src/lib/canvas/previs/previs-clay-materials.ts` |
| 演员快速添加/落位、**体型参数**（身高 / 头身比 / 肩宽 / 躯干比例 / 配件轮廓）、语义姿态 | `PREVIS_REQUIREMENTS_STATUS.md` 需求 1；`previs-scene.ts`、`previs-placement.ts` |
| **景别 6 档**（大远景/远景/全身景/中景/近景特写/大特写）、**运镜 10 种**（固定/推进/拉远/左右横摇/上下摇摄/左右环绕/克制手持） | `previs-prompt-compiler.ts`（`shotSizeLabels` / `cameraMoveLabels`） |
| 「当前视图设机位」、360° 全景背景绑定、多镜头序列器 | `previs-view-toolbar.tsx`、`previs-sequencer.tsx`、`previs-view-modes.ts` |
| **截帧 + 录制白模视频**：WebGL `captureStream` + `MediaRecorder`（vp9/vp8 webm），支持帧序列导出兜底 | `web/src/components/canvas/previs/previs-viewport-capture.ts`（报错文案即「白膜视频录制期间发生渲染错误」） |
| **从 3D 场景编译生成提示词**：镜头设计（景别+运镜+时长）、摄影机参数、环境（全景）、**角色原型与颜色映射**、**空间调度**、资产引用、灯光（名称/强度/颜色），并以连续性约束收尾 | `previs-prompt-compiler.ts` → `compilePrevisPrompt()` |
| 白模被明确定位为**控制层而非成品**：「白膜角色只参考站位、比例、动作和遮挡，不把全景图拉伸成普通平面」 | `previs-prompt-compiler.ts` 的 `environmentPrompt()` |
| 产物回写为画布视频节点；Agent 可 `previs_scene_read` / `previs_preview` / `director_preview`（后端不下发模型 URL/storage key，浏览器执行实际录制） | `backend/internal/app/cloud_agent_previs.go:246`、`cloud_agent_tools.go:133` |

**这实际上回答了魔因用自然语言规则想解决的那个问题。** 魔因的七类要素里，景别机位、构图景深、环境道具、光线这类**空间与摄影机信息**，影策是**直接建模出来的**（不是靠 LLM 写文字然后检查有没有漏）。`compilePrevisPrompt` 输出末尾的约束 —— 「保持角色、道具、空间方向、光线方向和镜头轴线连续，遵循真实摄影机透视与物理遮挡」—— 是**从 3D 场景推导出来的**，比让 LLM 自觉写「同一光线方向与色温」更硬。

当然影策这一路也有代价与风险：
- **工作量大**：摆场、落位、调姿态、设机位，人工成本远高于「让 AI 写提示词」。
- **不覆盖叙事层**：魔因的 `SceneUnderstanding` / `StoryBeatPlan` / `durationReason` 是「这场戏该怎么讲」，白模只解决「这个镜头怎么拍」。**影策在叙事理解与节拍层没有等价机制。**
- **成熟度**：`pending-test.mdx:118-120` 记录「已实现：…真实 Three.js 白模预演视频及画布视频回写」，但**「[ ] 登录真实画布验收」仍未打勾** → 功能在，真实页面验收待完成。`PREVIS_REQUIREMENTS_STATUS.md` 亦显示需求 1/6 完成、需求 2 进行中、需求 3+ 待开始。

**修正后的结论**：这一层**不是「魔因明显更强」，而是两种范式各覆盖一半** ——

| 质量门的子问题 | 更强的一方 |
|---|---|
| 叙事理解、节拍、镜头时长依据 | **魔因**（影策无等价机制） |
| 输出不合格即拒收（省钱防浪费） | **魔因**（影策未见硬门） |
| 空间调度、摄影机轴线、构图透视、遮挡关系的可控性 | **影策**（3D 白模显式建模，从场景编译提示词） |
| 首尾帧一致性的强制约束 | **魔因**（影策靠参考节点连线，无强制） |
| 多镜序列的镜头设计连续性 | **影策**（`previs-sequencer` + 场景级编译） |

#### 第 3 层：跨镜一致性 → 魔因更强

- 魔因：角色圣经（`character-bible.ts`）+ 首尾帧同角色外观/同光线方向/同色温约束 + **组级 AI 校准**（`sclass-calibrator.ts` 产出 `narrativeArc` / 组内 `transitions` / `groupAudioDesign` / `calibratedPrompt`）+ 场景锚图复用 + 道具账本（`prop-ledger` 测试）。这套东西是**为「多镜连成一个故事」专门设计的**。
- 影策：角色参考节点 + 参考槽位 + 智能引用（AutoLink）+ 角色库。机制上更**手工可组合**，一致性的成败更多依赖使用者是否把节点连对。

结论：**批量一致性魔因更强**，尤其对不擅长提示词工程的个人创作者。

#### 第 4 层：生成后的质量审查 → 影策独有

影策有一个魔因**完全没有**的东西：**AI 审美批改插件**（`docs/content/docs/plugins/ai-art-critique.mdx`，自述「MVP 已实现，当前审美标准为 `2026-08-v1`」）。

- 实现：`web/src/lib/art-critique/rubrics.ts`(119 行) / `review.ts` / `pipeline.ts` / `contracts.ts` / `pipeline-parse.ts`。
- 输入是**已生成的图片**，输出是结构化 `CritiqueReport`（总结 / 优点 / 问题 / **问题位置** / 严重程度 / 修改建议），并在原图上叠加框、点、箭头标注。
- 评分维度有明确 rubric：构图与视觉层级（主体位置/视觉平衡/留白/视觉动线/构图模式/裁切景深）、色彩（色彩关系/冷暖和谐/明度饱和/色彩分离）、光线…每条都带 `flagWhen` 触发条件、`minConfidence` 阈值、`evidenceRequired` 要求证据。
- 一轮最多 9 个不同模型阶段，任务可复用，**不自动付费重试**；Agent 可调 `canvas_start_art_critique` 并读回报告。

**两者的质量门方向相反且互补**：魔因是**前置门**（生成前拦掉烂提示词，省钱）；影策是**后置审查**（看成品、定位问题、给可执行修改方向，甚至直接生成修正版）。前者防浪费，后者能收敛。

#### 第 5 层：渲染/装配能力 → 魔因缺席，但影策也远不如 NLE

这是本次取证中**修正幅度最大**的一点。影策的服务端渲染器实测只有 5 种步骤，能力比「完整后期」的印象薄得多：

**服务端（`backend/internal/app/timeline_render_plan.go`）**

| 项 | 实测 |
|---|---|
| 步骤类型 | 仅 `trim`（按 `sourceStart` 裁切）/ `gap`（lavfi 黑场补空隙）/ `concat` / `image`（静帧转视频）/ `subtitle` |
| 分辨率/帧率 | **硬编码常量**：`renderWidth = 1920`、`renderHeight = 1080`、`renderFPS = 30`、`renderSampleRate = 44100` —— **grep 确认无任何按项目/画布覆写的代码路径** |
| 缩放方式 | `scale=1920:1080:force_original_aspect_ratio=decrease` + `pad` → **等比缩放后居中加黑边** |
| 转场 | ❌ **无**（无 `xfade`/`fade`/转场滤镜，只有硬切） |
| 调色 | ❌ **不入成片**。`canvas-color-grade.ts` 提供的是 `colorGradeCssFilter`（CSS 预览滤镜），服务端渲染计划中 grep 无 colorgrade → **画布里的调色节点不会出现在导出的 mp4 里** |
| 音频 | 只取每个视频片段**自带**的音轨，支持每片段 `volume=`；`buildRenderPlan` 明确 **跳过所有 `Kind != "video" / "image"` 的片段**（`timeline_render_plan.go:85-87`） |
| 字幕 | SRT 生成 + `subtitles=` 滤镜烧录（依赖 libass） |
| 编码 | 服务端 libx264；浏览器侧 `-c:v libx264 -preset veryfast -crf 20 -c:a aac` |

由此产生两个**对国内主流内容形态影响很大的限制**：

1. **竖屏短剧会被加黑边。** 固定 1080p + `force_original_aspect_ratio=decrease + pad`，意味着 9:16 素材会被缩放进 16:9 画幅居中留黑。对以竖屏为主战场的短剧创作，这是硬伤。
2. **时间线有音频轨 UI，但成片不混 BGM。** `timeline-tracks.ts` 定义了 `DEFAULT_AUDIO_TRACK_ID = "audio-1"`（`kind: "audio"`），但渲染计划只收 video/image 片段 + 字幕 → **导出的成片里没有配乐/旁白轨**（浏览器 ffmpeg.wasm 路径更彻底：`timeline-to-ffmpeg.ts` 中 grep `audio` 零命中，连片段音轨都不处理）。

**修正后的结论**：影策的「服务端成片导出」本质是**归一化拼接器**——统一到 1080p30（letterbox）、硬切拼接、可选烧字幕。它能自动交付一个 mp4，但**不是 NLE 级别的输出**（无转场、无调色入片、无 BGM 混音、分辨率帧率不可配）。而魔因干脆不渲染，把精修交给专业剪辑软件——**在「最终画面精修上限」这一格，魔因其实是把上限外包给了你的 NLE，影策则被自己的渲染器封了顶。**

#### 第 6 层：返工成本决定的「实际可达质量」 → 影策更强

在固定预算下，**能迭代更多轮的一方最终质量更高**。

| 机制 | 魔因 | 影策 |
|---|---|---|
| 单镜重生成 | ⚠ 困难：S级把**多镜合并成一次生成**，一个镜头不满意可能要**重跑整组** | ✅ 逐节点重跑，不影响其他节点 |
| A/B 对比 | ❌ | ✅ `compare` 节点 + `compare_versions` 算子 |
| 局部修改/续写 | ✅ 尾帧续写、扩写 | ✅ `extend` / `inpaint` / `replace_element` / `camera_motion` / `style_transfer` / `concat`（11 种算子） |
| 版本回滚 | ⚠ 本地文件覆盖风险 | ✅ 每画布 20 份快照 + 冲突保护 |
| 音画匹配 | ✅ 三层融合含**对白唇形同步**；H3 全能参考支持 **≤9 参考图 + ≤3 参考音频**（音驱画） | ⚠ 未见等价能力（有 TTS 与音频节点，但那不等于音驱视频+唇形） |

结论：**影策在迭代经济性上明显更强**（尤其逐镜返工 + A/B 选优 + 版本回滚）；但**魔因在「音画匹配」这一类硬质量上有独门手段**（唇形同步 + 音频参考驱动）。

**补充：影策的「任务占位」机制是这一层的关键放大器。**

影策不是「点一次生成、等结果、看运气」，而是**先把占位节点铺到画布上，再把任务状态挂上去，结果原地填充**。这让「批量逐镜返工」在操作上成为可能：

| 机制 | 证据 |
|---|---|
| 每个分镜行**预留节点位**：`StoryboardRow` 有 `imageNodeId?: string` 与 **`videoNodeId?: string`** —— 即某镜的图/视频在生成前就已有归属节点 | `web/src/types/canvas.ts:137`、字段实测 `imageNodeId` / `videoNodeId` |
| 生成批次条目带**全生命周期状态**，未提交即为 `waiting`：`waiting → submitting → queued → running → succeeded / failed / cancelled` | `web/src/types/canvas.ts:158`（`CanvasGenerationBatchItemStatus`）、`canvas-generation-batch.ts` |
| 节点自身携带实时任务态，且**历史 taskId 不当作锁**（只有 live 状态才锁） | `web/src/lib/canvas/canvas-node-task-state.ts`（注释原文 "A historical taskId is not a lock. Only live task states / submission are."） |
| 结果**原地回写**到已有占位节点，而不是每次新建节点 | `canvas-generation-task-sync.ts`（按真实输出序号接收每张图及其素材绑定） |
| 上传也有占位：`createFileUploadPlaceholder` / `createImageUploadPlaceholder`（idle→loading→success） | `web/src/lib/canvas/canvas-file-upload.ts:24,74` |

**为什么这对质量重要**：魔因的 S级把多镜合并成一次生成，**一个镜头不满意可能牵连整组重跑**；影策则可以在一次生成里**确定性地定位到「第 7 镜的视频占位」单独重跑**，而画布上其余占位与结果不受影响。**批量场景下的返工粒度差异，直接换算成最终质量（同样的钱能多迭代几轮）。**

对比之下，魔因的任务可恢复性靠 `task-center` + `artifact-repository` + checkpoint，**是任务级而非「画布槽位级」的**，更适合「整段重来」，不适合「只补第 7 镜」。

#### 综合判断（分场景）

| 「成片质量」指什么 | 更强的一方 | 原因 |
|---|---|---|
| **单镜画面质感的上限** | 难以判定 / 略偏**影策** | 两侧可调同一批模型；影策能触达的模型范围更广（≈100 vs 4 插件） |
| **批量出片的合格率（下限）** | **魔因** | 七类要素强制、`durationReason`、语义复审、拒收不合格输出 |
| **叙事理解 / 节拍 / 镜头时长依据** | **魔因** | `SceneUnderstanding` → `StoryBeatPlan` → `durationReason`；影策无叙事层等价机制 |
| **空间调度 / 摄影机轴线 / 构图遮挡** | **影策** | 3D 白模预演显式建模 + `compilePrevisPrompt` 从场景编译约束（魔因无 3D） |
| **跨镜一致性（角色/场景不崩）** | **魔因** | 角色圣经 + 首尾帧同外观同光向同色温 + 组级校准 + 道具账本 |
| **生成后的问题发现与修正方向** | **影策** | 唯一的 AI 审美批改（结构化 rubric + 问题定位 + 修改建议） |
| **音画匹配（唇形/音频驱动）** | **魔因** | 对白唇形同步三层融合 + H3 音频参考 |
| **批量场景下的返工粒度** | **影策** | 任务占位（`StoryboardRow.imageNodeId / videoNodeId` + 批次 `waiting→…`）支持「只补第 7 镜」；魔因 S级合并生成，一镜坏可能整组重跑 |
| **固定预算下的最终质量** | **影策** | 逐镜返工便宜 + A/B 选优 + 版本回滚 |
| **成片交付的完成度（自动出片）** | **影策** | 唯一能自动产出带字幕 mp4 的一侧 |
| **成片画面的精修上限** | **魔因（曲线）** | 影策渲染器被封顶（锁 1080p30 letterbox、无转场、调色不入片、无 BGM）；魔因把素材交给专业 NLE，上限取决于你的剪辑能力 |

**一句话**：**魔因强在「把每一条素材做对」（叙事理解 + 提示词质量门 + 一致性 + 音画匹配），影策强在「把一堆素材变成能交付的东西 + 反复选优」（任务占位 + 3D 白模定镜 + 自动成片 + 后置审查 + 便宜返工）。**

更准确地说，两边是**两种质量控制范式**：

- **魔因 = 用自然语言规则约束 AI**：把编剧与提示词的专业要求写成检查项，不达标就拒收。优点是全自动、省人力、覆盖面宽（连叙事节拍都管）；缺点是「约束」止于文字，AI 是否真的照着拍仍不可控。
- **影策 = 用显式空间建模约束 AI**：在 3D 白模里把演员、姿态、机位、运镜、遮挡、灯光、全景背景摆出来，再从场景**编译**出提示词与参考层。优点是空间/摄影机信息是**推导出来的硬约束**，不是「希望 AI 记得写」；缺点是要人工摆场、且**不管叙事层**。

> ⚠️ **本节的两次自我修正（务必和前面的版本对照）**
> ① 原先把影策后期能力称为「真正的后期层」——**高估了**。准确说法：**影策有一个能跑通的自动拼接与字幕管线，魔因没有；但两者都不是后期软件**（影策渲染器锁 1080p30、无转场、调色不入片、不混 BGM 轨）。
> ② 原先把「生成前的质量门」判给魔因独赢——**低估了影策的白模预演**。影策用 3D 白模 + 场景编译覆盖了「空间调度/摄影机轴线/构图遮挡」这一半，魔因则独享「叙事理解 + 拒收门」那一半。**这一层应记为平手，各自覆盖一半。**
>
> 📌 **给影策的最短改进路径**（按性价比排序）：① 渲染分辨率/帧率从常量改为按项目配置（解竖屏黑边，收益最大）；② `buildRenderPlan` 纳入 audio 轨片段做混音（BGM/旁白）；③ 引入 `xfade` 转场；④ 把 `canvas-color-grade` 接进渲染计划做调色入片。这四项都是小改动，但能把成片交付质量从「拼接器」提升到「可用粗剪」。
> 📌 **给魔因的最短改进路径**：它缺的是**「槽位级」的资产与占位模型**（目前是任务级）。补一条「分镜行 → 图/视频节点占位」的映射，就能把「一镜坏牵连整组」的成本降下来；这也是它体积最小、收益最直接的质量改进。

### 5.6 Agent

| 维度 | 魔因 | 影策 |
|---|---|---|
| 形态 | 本地 Agent 工具运行时（`src/lib/agent/`：`agent-runtime` / `agent-tool-registry` / `agent-context` / `agent-events` + `tools/` 下 `planning-tools` / `planning-stage-tools` / `review-tools` / `memory-tools` / `read-tools`） | 云端画布 Agent（`backend/internal/agent`、`backend/agent-runtime`、`yingce-agent/server.mjs`、`internal/agentcontext`） |
| 对话持久化 | 本地 | ✅ 服务端持久化 + 流式事件回放 |
| 画布/项目写入 | 包装现有 store/service | ✅ 审批后写入画布，内容快照哈希校验，服务端能力 registry |
| 记忆 | ✅ `src/lib/memory/`（`memory-storage` / `memory-retriever` / `memory-writer` / `memory-context`）+ `project-memory-store` | ✅ `remember_lesson` / `recall_lessons`，待审 → 用户批准，管理员可查不可代批 |
| 规划 | ✅ `planning-tools` | ✅ `plan_update` 待办清单 + 未完成项催办 |
| 人机确认 | ✅ 审批门禁（story-planning/approval） | ✅ `request_approval`（首次 ≥2 项清单先确认）+ 媒体生成独立审批 |
| 成熟度 | 新（属 17 个未发布提交之一） | 代码量巨大但 README 自述「**写入与生成仍待真实环境验收**」、真实模型计费与浏览器联调仍待验收 |

**两者 Agent 都未达到「可放心无人值守」的程度。** 影策自述更坦率（README 与 `features.mdx` 明确标注待验收），魔因的 Agent 属新增模块、公开资料更少。

---

## 6. 模型/供应商接入层

这是**影策碾压性领先**的一格。

### 6.1 数量级差异

| 指标 | 魔因 | 影策 |
|---|---|---|
| 供应商模板 | **4** 个（`DEFAULT_PROVIDERS`）：`memefast`（魔因API，`https://memefast.top`）、`runninghub`、`openai`、`custom` | **108** 个插件包目录（`plugin-packages/` 排除 `.yingce-plugin` 副本后），其中约 **100** 个是模型协议/支付插件 |
| 功能路由 | `AI_FEATURES` **9** 项：`script_analysis` / `character_generation` / `scene_generation` / `video_generation` / `image_understanding` / `chat` / `freedom_image` / `freedom_video` / `h3_video` | 逻辑模型目录 + 系统渠道 + 前台模型目录 + 权限/配额/计费 |
| 图床 | **6** 种：SCDN / Catbox / imgbb / ImgURL / 自定义 / Cloudflare R2 | 服务端对象存储：本地 / 阿里云 OSS / 腾讯云 COS（+ 七牛/火山 SDK） |
| 多 Key | ✅ 支持逗号/换行多 Key + 轮询 + 黑名单（`api-key-manager.ts` 481 行） | ✅ 渠道级并发与限流（`CANVAS_CHANNEL_CONCURRENCY`） |
| Key 存放 | 客户端本地 | **浏览器本地**，任务创建时可提交给自部署后端（README 明确警示） |

影策覆盖的模型族（抽样）：OpenAI / Azure OpenAI / Anthropic / Gemini / Vertex / Veo / Imagen / DeepSeek / GLM / Qwen / DashScope(Wan/Wanx) / 可灵 Kling / 即梦 Jimeng / 豆包 Seedance+Seedream / 海螺 MiniMax / Vidu / Pika / Runway / Luma / Recraft / Ideogram / Stability / Flux(BFL) / Replicate / fal / wavespeed / Midjourney（卡藏 + 沧元两条独立线路）/ RunningHub / AutoDL ComfyUI / OpenRouter / Groq / Mistral / Cohere / xAI Grok / Ollama / vLLM / LocalAI / LiteLLM / NewAPI / 智谱 CogVideoX+CogView，以及 TTS/音频与 **5 种支付渠道**（支付宝/微信/ePay/虎皮椒/支付FM）。

### 6.2 架构差异：声明式插件 vs 硬编码适配

- **影策**：`.yingce-plugin` 包 = `manifest.json`（`apiVersion: yingce.plugin/v1` + `permissions` + `contributes` + `configuration`）+ 可选沙箱化 `web/entry.js`。承载 **6 类贡献点**（画布节点 / 工作流 / AI 能力 / 素材与数据连接器 / 导入导出 / 云端 Agent 能力）。插件包内附 `interface.md`（实测 **103** 份）作为协议合同。管理员在 `/admin/plugins` 安装、更新、启停；系统插件/官方插件/自定义插件三级管理分类。
- **魔因**：无对外插件 API。适配器是仓库内代码（`src/packages/ai-core/providers/`、`src/lib/ai/feature-router.ts`）。新增供应商 = 改源码 + 重新发版。

**结论**：影策「接一家新模型」是**配置+装包**；魔因「接一家新模型」是**改代码+发版**。对需要持续跟进模型迭代（每周都有新模型）的场景，这是决定性的运营成本差异。

### 6.3 魔因的供应商策略风险

`DEFAULT_PROVIDERS` 首位是 `memefast`（`https://memefast.top`），即**项目方自营的 API 中转**，`WORKFLOW_GUIDE.md` 也把「魔因API」列为推荐首选，默认模型名带厂商私有命名（如 `doubao-seedance-1-5-pro-251215`、`sora-2-all`）。

- 好处：开箱即用，作者能吃下 API 差价，商业闭环健康。
- 坏处：**默认路径指向单一商业中转**，用户对上游模型直连/自建中转的支持较薄（虽有 `openai` / `custom` 模板）。对企业用户而言，这是采购与合规上的额外审查项。

影策则是「平台方提供渠道 + 用户可自带渠道 + 管理员可配系统渠道」的多层结构，中立性更好。

---

## 7. 多用户、团队与商业化

| 能力 | 魔因 | 影策 |
|---|---|---|
| 账号体系 | ❌ 无 | ✅ 注册（默认关闭 `CANVAS_REGISTRATION_ENABLED=false`）/ 登录 / Cookie 会话 / 邮箱验证 / 短信 |
| 权限 | ❌ 无 | ✅ 管理员 / 普通用户，服务端校验归属（不依赖前端隐藏按钮） |
| 配额与积分 | ❌ 无 | ✅ 账号文件容量配额（70%/90% 预警）、积分、每日签到、容量进度条 |
| 计费 | ❌ 无 | ✅ 渠道成本价/销售价、利润率批量调价、Token 分项、订单与对账 CSV 导出（单次上限 10000 行） |
| 支付 | ❌ 无 | ✅ 支付宝 / 微信 / ePay / 虎皮椒 / 支付FM 插件化 |
| 兑换码 | ❌ 无 | ✅ `/admin/redemption-codes` |
| 运营 | ❌ 无 | ✅ 公告、常驻滚动通知、站点品牌/外观/皮肤、SEO、备案、更新公告、Live2D Agent 形象 |
| 用量分析 | ❌ 无 | ✅ 请求记录、成本/销售金额、财务分析 |
| 团队协作 | ⚠ 仅项目数据导入导出 | ✅ 画布只读分享、跨设备同步、多用户、素材分类共享 |
| 项目隔离 | ✅ 每项目独立目录（`_p/{projectId}/`）+ 共享目录 `_shared/` + 可选资源共享开关（角色/场景/媒体） | ✅ 用户 scope，切换用户隔离 React Query / localforage / 资源缓存 |
| 单机多项目 | ✅ 项目切换器 + 项目数据导入导出 + 数据目录搬迁 | ✅ 项目页 |
| 商业形态 | 卖软件许可（AGPL 社区版 + 商业授权）+ 卖 API 中转 | 卖 SaaS（或私有化部署），平台自己定价转售模型调用 |

**这一格没有任何悬念：影策是一个可对外运营的商业平台，魔因是一个可售卖的桌面工具。** 二者商业模式不冲突，反而是上下游。

---

## 8. 部署、运维与交付

### 8.1 影策

| 项 | 实测 |
|---|---|
| 本地开发 | `bun`（前端）+ `go run ./cmd/server`（后端）；Windows 有 `scripts/start-local.ps1` |
| 容器编排 | **6 套** compose：`docker-compose.yml` / `.dev.yml` / `.local.yml` / `.deploy.yml` / `.server.yml` / `.build.yml` |
| 一键部署 | `scripts/install-server.sh`（源码构建）、`scripts/install-server-image.sh`（GHCR 镜像，需指定 tag，如 `CANVAS_IMAGE_TAG=v1.5.7.1`） |
| 生产要求 | 生产 compose **拒绝无 digest 的镜像或 `latest`**（供应链签名式约束） |
| 端口 | web 对外 `3000`；backend `8080` **留在 Compose 网络内不对外暴露** |
| 反向代理 | `nginx.conf`：托管 SPA + 代理后端；仅对文本任务与系统模型事件流关闭缓冲/缓存/gzip |
| 数据 | `backend-data` volume；SQLite（本地）/ PostgreSQL + Redis（部署）；`CANVAS_AUTO_MIGRATE=true` |
| 配置面 | `.env.example`：注册开关、私有上游开关、白名单、CORS、公开基址、worker 并发、渠道并发、Whisper、FFmpeg、关机超时、升级器 token/socket |
| 升级 | 升级器（`/run/open-ai-canvas-updater`、`CANVAS_UPDATER_TOKEN`）；系统更新 / 数据库迁移 / 备份 / 回退文档齐备 |
| 运维可观测 | 后端 API 调用日志、成本金额、财务分析、健康检查、结构化日志开关（`CANVAS_LOG_LEVEL` / `CANVAS_LOG_FORMAT=text`） |

### 8.2 魔因

| 项 | 实测 |
|---|---|
| 开发 | `npm run dev`（electron-vite） |
| 打包 | `scripts/build-desktop.mjs`；`build:win` / `build:mac{,:all,:x64,:arm64,:universal}` / `build:linux`；`prebuild` 挂 PowerShell 清理脚本（**Windows 依赖**） |
| 目标 | mac：dmg + zip；win：NSIS x64（`forceCodeSigning: false`）；linux：脚本存在但 `electron-builder.yml` 未配置 target</br>本地 `release/build/mac-arm64/` 已产出 `moyin-creator-0.2.3-arm64-mac.dmg`/`.zip` |
| 分发 | GitHub Releases + 百度网盘（提取码 8888）+ 自营更新清单 |
| 更新 | 用户手动触发（`SettingsPanel.tsx:610` 调 `appUpdater.checkForUpdates()`）；清单地址 `http://68.64.176.186/moyin/version.json` |
| 数据 | 文件系统 JSON；支持数据目录验证/迁移/链接、项目数据导入导出、媒体导入导出、缓存大小查询与自动清理（`storage-*` 系列 IPC） |
| 运维面 | **几乎为零**（单机应用，无服务端运维） |

### 8.3 部署结论

- **影策的运维复杂度是实质性的**：Go 二进制 + Postgres + Redis + Nginx + 对象存储 + 升级器 + Whisper + FFmpeg。README 也坦承「**默认适合个人、本地或可信环境部署；未经安全配置，不要直接作为公网多人服务使用**」。要把它跑成生产 SaaS，需要 K8s/云主机运维能力。
- **但若只是个人本地单机，这个复杂度会大幅下降**：SQLite 默认、Redis 非必需、仅 2 个容器（或 2 个进程），详见 §15.2。
- **魔因的「运维」只有一个动作：装包。** 但它把复杂度转嫁给了用户的环境（图床、API Key、本地磁盘、模型供应商账号）。

### 8.4 安全边界对比

| 项 | 影策 | 魔因 |
|---|---|---|
| SSRF 防护 | ✅ `backend/internal/outbound`：**默认拒绝本机/私网/链路本地上游**，仅 `CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS` 精确放行 | N/A（无服务端） |
| CORS | ✅ 强制显式 `CANVAS_CORS_ORIGINS`，禁公网 `*` | N/A |
| 密钥处理 | 明确禁止写入 URL/日志/错误上报/长期明文；自定义渠道必须经登录态后端 `/api/ai/custom` 中转，重建 header 时清除 `x-goog-api-key` 与 `X-Canvas-Upstream-Headers` | Key 存本地；`api-key-manager` 轮询；有黑名单 |
| 注册 | 默认关闭，首管理员须在受控网络创建 | N/A |
| Electron 加固 | N/A | 未显式设置 `webPreferences`（依赖 Electron 30 默认值：`contextIsolation: true` / `nodeIntegration: false` / `sandbox: true`），**未设置 CSP**；`setWindowOpenHandler` + `will-navigate` 已做外链拦截，改用系统浏览器打开 |
| 更新链路 | GHCR digest 固定 + 升级器 token | 手动检查；清单走 **明文 HTTP + 裸 IP**（存在 MITM 篡改下载地址的理论风险，缓解点是用户主动触发 + `sanitizeExternalUrl` 校验） |
| 安全文档 | ✅ `SECURITY.md` + README 专章「安全边界」+ 沙箱运行时权限模型 | ✅ `SECURITY.md`（仅声明 0.1.x 支持、72 小时响应） |

**安全工程化程度：影策显著更成熟**（有威胁模型、有默认拒绝、有供应链约束、有可审计的权限声明）。魔因的风险面小得多（单机）但加固也浅。

---

## 9. 扩展性与二次开发

| 维度 | 魔因 | 影策 |
|---|---|---|
| 对外扩展 API | ❌ 无 | ✅ `.yingce-plugin` manifest（`apiVersion` + `permissions` + `contributes`）+ 6 类贡献点 |
| 画布节点可扩展 | ❌ 无画布 | ✅ `PluginCanvasNodeType`，插件可注册新节点类型 |
| 工作流可扩展 | ❌ 硬编码 Phase 01–04 | ✅ `CanvasWorkflowKind` + 工作流插件（可在用户确认后建节点/连线/批量处理/触发重试） |
| AI 能力可扩展 | ⚠ 只能改源码 | ✅ AI 能力插件（如内置 `prompt-optimizer`，经宿主 `ai.text` 调用，不直接读 Key） |
| 素材源可扩展 | ⚠ 6 种内置图床 | ✅ 素材与数据连接器（内置 Eagle 素材库桥接） |
| 导入导出可扩展 | ⚠ 内置格式 | ✅ 导入导出插件（剧本/分镜/提示词/素材包/JSON/Markdown/PDF） |
| 插件权限与审计 | N/A | ✅ 权限声明 + 三级管理分类 + 错误/超时/权限拒绝可见不静默降级 + 数据按插件 ID 隔离 + 卸载可清理 |
| 沙箱 | N/A | ✅ 远程 Web 入口必须经沙箱运行时 + 宿主 RPC；服务端**不执行**包内 JavaScript；非目标明确排除「任意访问 Cookie/Key/DB」「插件自注册 Gin 路由/GORM model/Worker」 |
| 扩展脚手架 | ❌ | ✅ 插件包校验（ZIP 路径/大小/重复文件/Manifest/入口文件）、`build-packages.sh`、`generate-catalog.mjs`、`verify-payment-packages.sh` |
| 二次开发文档 | ⚠ `docs/fusion-design/`（23 篇，但属**内部重构设计**，非对外扩展文档） | ✅ 18 篇专题文档 + **16KB `AGENTS.md`**（分层方向、依赖合同、验证纪律、提交规范） |
| 代码可读性门槛 | 单文件 1831 行（`electron/main.ts`） | 23 个域包 + 452 文件的 `internal/app`，需靠 AGENTS.md 约束 |

**影策的扩展性设计是本项目最被低估的资产**：它不是「顺手做了插件」，而是定义了权限模型、沙箱运行时、版本合同、非目标清单与卸载清理。这个水平在国内开源 AI 创作工具中罕见。

---

## 10. 数据、资产与存储

| 项 | 魔因 | 影策 |
|---|---|---|
| 存储后端 | Electron 文件系统（IPC `file-storage-*`），Zustand `StateStorage` 适配器 | 服务端 DB + 对象存储；浏览器 localforage 降级 |
| 结构 | `_p/{projectId}/{storeName}.json` + `_shared/`；`storage-migration.ts` 处理历史迁移 | GORM model + 资源表 + 用户 scope |
| 大对象 | 本地磁盘（图片/视频缓存、`video-cache.ts`、`image-storage.ts`） | 对象存储 OSS/COS/本地；Blob 缓存仅用于导出/抽帧/供应商输入 |
| 引用完整性 | ⚠ 未验证有统一校验 | ✅ **删除前检查项目/画布/任务/其他业务引用**，有引用则保留并返回来源；物理删除失败不删除记录 |
| 版本与冲突 | ⚠ 本地文件覆盖风险（未见服务端式版本核对） | ✅ 画布版本历史（20 份快照/最短 5 分钟）+ 服务端版本核对 + 冲突停自动提交保留草稿 + 恢复前备份 |
| 迁移/备份 | ✅ 数据目录链接/搬迁 + 项目导入导出 + 媒体导入导出 + 缓存自动清理 | ✅ 数据库迁移 + 备份 + 回退文档 |
| 跨设备 | ❌ 手动拷贝 | ✅ 登录后同步 |

**魔因的本地存储优势**：零成本、无容量上限（受本地磁盘）、离线可用、数据主权在用户手里。
**影策的存储优势**：引用保护、版本历史、跨设备、团队共享——这些是本地文件方案**结构上做不到**的。

---

## 11. 许可证与商业/法务风险

| 项 | 魔因 | 影策 |
|---|---|---|
| 主许可 | **AGPL-3.0-or-later** | **MIT** |
| 双许可 | ✅ 商业许可（`COMMERCIAL_LICENSE.md`）：闭源集成 / 闭源 SaaS / 修改不公开 / 去传染性 → 需购买 | ❌ 无（MIT 本身允许闭源商用） |
| 传染性 | **强**：源码修改或通过网络提供服务，都必须以 AGPL 开源 | 无 |
| 上游声明 | ⚠ `COMMERCIAL_LICENSE.md` 联系方式指向 `hotflow2024/moyin-creator`，`package.json` 指向 `MemeCalculate/moyin-creator`，本地 remote 指向 `xiaozhong1995/moyin-creator` | ✅ `NOTICE` 精确到**上游 base 版本 v0.5.0 与 commit `568f0f18`**，并说明上游 MIT 再许可的 commit `890ba958` |
| 第三方资产 | ⚠ 未声明 | ✅ 声明产品名/Logo 归属，注明不代表背书；`web/package.json` 有 40+ 条 `overrides` 锁版本 |

### 风险排序（对商业使用方）

1. **若你要做闭源商业产品/SaaS 且不想开源修改**：
   - 用影策：**直接可行**（MIT）。
   - 用魔因：**必须购买商业许可**，否则 AGPL 会要求你开源整个衍生作品（含网络服务）。**这是最硬的一条约束。**
2. **若你要做开源项目**：两者都可以，但魔因的 AGPL 会传染到你的整个代码库。
3. **如果你要审计来源**：影策一条链（infinite-canvas → open-ai-canvas）清楚可查；魔因出现 OpenCut / CineGen-AI / AionUi / Toonflow / hotflow2024 / MemeCalculate / xiaozhong1995 多个血统与主体标识，**建议先做法务尽调再采购**。

---

## 12. 工程质量与成熟度信号

| 信号 | 魔因 | 影策 | 谁更好 |
|---|---|---|---|
| 测试文件数 | 48（Vitest，集中在 `src/lib/**/__tests__` 与 `src/packages/ai-core/api/__tests__`）；**本次实跑：255 个测试全绿，8.19s** | **642**（Go 358 + Web 284）；文档记录后端全量**有 4 项既有失败**、前端 1139 项通过 | 影策（覆盖广度）；魔因（**全绿**） |
| 缺口分析的证据基础（§18） | 魔因 roadmap：`docs/fusion-design/p1-1|p1-3|p1-4|p1-6.md`、`p2-deferred-scope.md`；负向取证：`grep` `snapshot\|版本历史\|rollback` 仅命中 `media-task-lifecycle.ts` 与 memory 测试（**无项目级快照**）；`grep` `shotGrid\|shotList\|tableView\|batchTable\|分镜总览` **零命中**；`grep` `srt\|whisper\|transcri` 仅命中模型显示名与 provider 分类（**无转写管线**）；`grep` `share\|分享\|readonly\|只读` 无对应模块 | 见 §18.1–18.2 | — |
| 类型检查 | ✅ 本次实测 `npx tsc --noEmit` **exit 0，无错误**（工作树含未提交改动仍通过） | 未在本次会话实跑（`web` 侧 `tsc --noEmit` 为 build 前置） | 平 |
| 测试聚焦点 | story-planning（12 个测试）、script、scene、novel、memory、agent、tasks | 画布、渠道、计费、权限、Agent 合同、渲染计划、SSR/回归 | 影策（覆盖广度） |
| TODO/FIXME | **3** 处（`src` + `electron`） | 未统计（`internal/app` 452 文件，量级更大） | 中性（魔因数字低说明维护纪律好，或说明未标注） |
| 代码注释质量 | **高**：文件头注释解释设计意图、数据安全边界、来源（"只读 director-store，零污染原始剧本数据"） | 高：AGENTS.md 强制「结论可回溯到代码/配置/测试/日志/文档」 | 平 |
| 文档完备度 | README / README_EN / WORKFLOW_GUIDE / SCRIPT_FORMAT_EXAMPLE / fusion-design(23) / superpowers(plans+specs) / 飞书 wiki | **18 篇 MDX 专题站** + CHANGELOG **50KB** + AGENTS.md 16KB + 3 个重构计划文档 | 影策（结构化），魔因（贴近使用者） |
| 文档与实现一致性 | ⚠ README 声称「0.1.7 打包版」，`package.json` 已是 0.2.3；README 说支持「多个 AI 图像/视频生成服务商」，实测模板仅 4 个 | ⚠ 两类问题：① README 链接的 3 篇文档**不存在**（`canvas/canvas-node-manual.mdx`、`overview/quick-start.mdx`、`progress/todo.mdx`；`ls docs/content/docs` 无 `canvas/` 目录）；② `web/FRONTEND_FEATURE_TOGGLE.md` 记录的 `desktopLocalChannelsEnabled` 字段在代码中**不存在**，且文档称 `frontendModelsEnabled` 默认 `true` 而代码是 `false` | 各有瑕疵 |
| 特性成熟度自述 | 较乐观（README 把 P0 蓝图能力与已实现能力并列陈述） | **较坦率**：反复标注「待真实页面验收」「真实模型计费与浏览器联调仍待验收」「当前为只读阶段」 | 影策（诚实度） |
| 已知未完成项 | P1/P2 全部暂缓（含无限画布、后端、多用户、云部署）；**工作树另有 8 个已删除组件 + 45 个未跟踪文件（含整个 H3 工作台）** | `PREVIS_REQUIREMENTS_STATUS.md`：需求 1、6 已完成；需求 2 进行中；需求 3+ 待开始 | 中性 |
| 版本节奏 | 0.1.8 → 0.2.3；本地分支 **17 个未推送提交 + 未提交工作树** | v1.6.1，CHANGELOG 50KB，迭代密集 | 影策（节奏），魔因（未发布代码质量密度高） |

### 一个值得单独指出的差异

影策维护者把**未实现能力写进 README 并标「待验收」**；魔因 README 把「6 层身份锚点」「多供应商调度」与实现细节并列陈述，但代码里：
- 供应商模板只有 4 个（README 未给数量，属模糊表述，非虚假）；
- 导出面板是「时间线可视化 + 文件导出」，不是剪辑/合成。

**这类差异会影响技术选型时的期望值校准。** 建议对任一方都做一次 15 分钟的实测验证（见 §14）。

---

## 13. 各自优势 / 劣势

### 13.1 魔因漫创（moyin-new）优势

| # | 优势 | 证据 |
|---|---|---|
| A1 | **零部署成本**。装包即用，无需服务器/数据库/容器/运维 | Electron 桌面应用，`release/build/mac-arm64/*.dmg` 已产出 |
| A2 | **数据主权在用户**。项目数据、素材、媒体全在本地磁盘，可整体搬家、可导入导出、离线可用 | `electron/main.ts` 的 `storage-link-data` / `storage-move-data` / `storage-export-data` / `storage-import-data` |
| A3 | **AI 编剧工艺最扎实**。把「整场理解 → 节拍 → 镜头 → 三层提示词 → 质量检查 → 审批 → 写入」编码成流水线，每镜头必须有 `durationReason`，不合格即拒 | `src/lib/story-planning/` 2,730 行 + 12 个专项测试 |
| A4 | **提示词工艺可外置、可版本化**。8 个 skill 模板以 `.md` 随包分发，用户可改 | `skill-templates/*.md` + `electron-builder.yml` 的 `extraResources` |
| A5 | **Seedance 2.0 多镜头合并叙事的工程化程度高**。约束校验、N×N 首帧拼接、`@Image/@Video/@Audio` 引用分配、三层融合都在代码里 | `sclass-prompt-builder.ts`：`SEEDANCE_LIMITS` 常量 + 槽位分配逻辑 + 超限 warning |
| A6 | **批量产出效率高**。一键全流程、合并生成（多镜一批生图后自动分发到各分镜）、多任务并行队列、多 Key 轮询 | `WORKFLOW_GUIDE.md` + `lib/ai/batch-processor.ts` + `lib/tasks/*` |
| A7 | **中文创作语境贴合**。剧本格式规范、5 个板块分工、B 站教程、飞书 wiki | `docs/SCRIPT_FORMAT_EXAMPLE.md` + `docs/WORKFLOW_GUIDE.md` |
| A8 | **单文件可读性与注释纪律好**。文件头明确设计意图与数据安全边界，TODO 仅 3 处 | 各文件 `/** ... */` 头注释 |
| A9 | **可离线/可换模型中转**。有 `custom` 模板，理论上不锁死单一上游 | `DEFAULT_PROVIDERS` 含 `custom` |
| A10 | **成片质量的独门手段：音画匹配**。S级三层提示词融合含**对白唇形同步**；H3 工作台「全能参考」模式支持 **≤9 参考图 + ≤3 参考音频**（音驱画）| `sclass-prompt-builder.ts`、`src/lib/h3/h3-api.ts`（`ref_image_0..8` / `ref_audio_0..2`） |
| A11 | **组级叙事一致性工程**。一次产出组内 `narrativeArc`（叙事弧线）、镜头间 `transitions`、`groupAudioDesign`（整段音频规划）、`calibratedPrompt`，让多镜连成一个故事而非各自为政 | `panels/sclass/sclass-calibrator.ts`（`CalibrationResult`） |

### 13.2 魔因漫创（moyin-new）劣势

| # | 劣势 | 证据 |
|---|---|---|
| B1 | **AGPL-3.0 传染性强**，闭源商用需购买商业许可 | `LICENSE`（661 行 AGPL-3.0）+ `COMMERCIAL_LICENSE.md` |
| B2 | **血统与主体标识混乱**（4+ 个仓库/组织标识），法务尽调成本高 | 见 §2.1 |
| B3 | **无多用户能力**：无账号、无权限、无配额、无计费、无协作、无跨设备同步 | 无对应模块 |
| B4 | **无真实剪辑与合成能力**。导出 = 时间线可视化 + 素材打包给外部剪辑工具；无 FFmpeg、无编码器、无字幕转写；`mediabunny` 只用于解码缓存 | `src/lib/script/export-service.ts:7`（"for external video editors"）+ `src/lib/video-cache.ts:5-11`（仅解码侧符号）+ 全仓无 ffmpeg |
| B5 | **扩展性差**：无插件/节点/工作流扩展 API，接新模型要改源码发版 | 无 manifest/registry 体系 |
| B6 | **默认指向自营 API 中转**（`memefast`），中立性存疑，企业采购需额外审查 | `DEFAULT_PROVIDERS[0]` = `https://memefast.top` |
| B7 | **供应商覆盖面窄**（4 个模板 vs 影策 ~100 个），跟进模型迭代慢 | `api-config-store.ts:490-493` |
| B8 | **主进程单文件 1,831 行**，是全应用瓶颈与风险点 | `electron/main.ts` |
| B9 | **Electron 加固浅**：未显式声明 webPreferences、未设 CSP；更新清单走明文 HTTP + 裸 IP | `createWindow()` webPreferences 仅含 `preload`；`updateConfig.manifestUrl` |
| B10 | **打包链路依赖 Windows**：`prebuild` 挂 PowerShell 脚本；`electron-builder.yml` 无 linux target，`icon` 为 `.ico` | `package.json` scripts + `electron-builder.yml` |
| B11 | **无服务端可观测性**：无 API 日志、无成本统计、无用量分析（虽 `p1-3-generation-cost-statistics.md` 已列为规划） | P1 文档标注为架构级设计 |
| B12 | **未发布代码占比高**：17 个提交（含整个 P0 融合）尚未进公开 main，外部用户拿不到 | `git rev-list --left-right --count` |
| B13 | **工程状态不可复现（最严重）**：受检内容 = 上游 main + 17 个未推送提交 + 未提交工作树 + 未跟踪的 H3 工作台模块；H3 功能在 git 中**完全不存在**；工作树被整体 CRLF→LF 归一化，产生 31k/31k 巨型 diff | `git status --short`、`git ls-files --others`、`git diff \| od -c`；详见 §0.1 |
| B14 | **文档与实现表述精度不足**（README 称 0.1.7 / 声称多供应商 / 把规划能力与已实现并列） | 见 §12 |
| B15 | **平台化能力全无**：无法对外运营、无法售卖调用额度、无法做团队交付 | 无对应模块 |
| B16 | **完全没有 3D / 白模预演**。无摆场、无姿态、无机位设定、无摄影机轴线控制、无遮挡关系管理 —— 空间与摄影机信息只能写在自然语言提示词里「希望 AI 照做」，无法显式建模与推导 | 全仓无 three/R3F/3D 场景；对比 §5.5 第 2 层 |
| B17 | **资产模型是「任务级」而非「槽位级」**。没有「分镜行 → 图/视频占位节点」的映射，`task-center` + `artifact-repository` + checkpoint 的粒度是整次 run；叠加 S级「多镜合并成一次生成」，**一镜不满意可能牵连整组重跑** | 对比影策 `StoryboardRow.imageNodeId / videoNodeId`（§5.5 第 6 层）；魔因 `src/lib/tasks/*` 无对应槽位概念 |

### 13.3 影策（open-ai-canvas）优势

| # | 优势 | 证据 |
|---|---|---|
| C1 | **MIT 许可**，闭源商用无传染性约束，法务成本最低 | `LICENSE` + `NOTICE` 精确声明上游 base commit |
| C2 | **自由画布的表达力与非线性编排能力**。18 种内置节点 + 插件可扩展节点类型，支持导入导出、只读分享、版本历史、冲突保护 | `web/src/types/canvas.ts` |
| C3 | **供应商覆盖 ~100 个协议插件**，声明式 `manifest.json`，管理员装包即接入；含 5 种支付渠道 | `plugin-packages/`（108 目录）+ 103 份 `interface.md` |
| C4 | **完整的多用户商业化闭环**：注册/权限/配额/积分/签到/计费/订单/对账/兑换码/用量分析 | `web/src/pages/admin/*` + `backend/payment-plugins/*` |
| C5 | **有一条约 100% 在跑的自动成片管线**（但能力窄，详见 §5.5）：服务端 ffmpeg 归一化拼接 + SRT 字幕烧录 + Whisper 本地转写；另有浏览器 ffmpeg.wasm 兜底导出 | `task_render.go` / `timeline_render_plan.go`（步骤仅 trim/gap/concat/image/subtitle，**硬编码 1920×1080@30fps**）/ `CANVAS_WHISPER_BASE_URL`；限制：无转场、调色不入片、**不混 audio 轨** |
| C6 | **服务端任务系统**：异步 worker、队列、取消/重试、SSE 流式（`Last-Event-ID` 断线续传）、进度日志 | `backend/internal/app/task_worker.go` + `/api/tasks/:id/text-events` |
| C7 | **云原生交付成熟**：6 套 compose、一键安装脚本、GHCR 镜像 + digest 固定、升级器、迁移/备份/回退文档、Nginx SPA + SSE 精细代理 | 见 §8.1 |
| C8 | **安全工程化**：默认拒绝私网上游（SSRF）、强制显式 CORS、默认关闭注册、密钥不入日志/URL、自定义渠道强制经登录态后端中转并清除上游 header | AGENTS.md §5 + `internal/outbound` |
| C9 | **测试厚度**：642 个测试文件（Go 358 + Web 284） | `find backend -name '*_test.go' \| wc -l` = 358；`web/test` = 284 |
| C10 | **插件治理有模型**：权限声明、三级管理分类、沙箱运行时、宿主 RPC、非目标清单、数据按插件 ID 隔离、卸载可清理、错误不静默降级 | `docs/content/docs/plugins/plugin-system.mdx` |
| C11 | **资产引用完整性保护**：删除前检查业务引用 | AGENTS.md §4「素材删除必须先检查…有引用则保留并返回来源」 |
| C12 | **技能生态**：内置技能 + 社区技能库（judian-skills，34 个场景域包）+ 个人分类 + Agent 筛选 | README §核心能力 |
| C13 | **团队协作与同步**：画布只读分享、跨设备同步、用户间数据隔离 | `internal/canvas/canvas_share.go` |
| C14 | **云端 Agent 设计完整**：持久化对话、可信历史、取消、Skills 快照、画布摘要、审批后写入（内容快照哈希）、运行中插话、plan_update 待办、per-user 记忆审批 | `features.mdx` 云端 Agent 章节 |
| C15 | **贡献者契约明确**：16KB AGENTS.md 定义分层方向、依赖合同、验证纪律、提交规范 | `AGENTS.md` |
| C16 | **前端栈更新**（React 19 / Vite 8 / TS 7 / Router 8 / antd 6），3D 预演用 three + R3F + drei，绘图有 tldraw + Excalidraw 双引擎 | `web/package.json` |
| C17 | **3D 白模预演（导演台 3D-BOX）—— 魔因完全没有的能力**。自研 Three.js 闭环：白模 clay 材质（`#d6d9dd`）、演员原型与体型参数、语义姿态、景别 6 档、运镜 10 种、「当前视图设机位」、360° 全景背景、多镜头序列器、截帧与 **MediaRecorder 录制白模视频**、产物回写为画布视频节点；Agent 可 `previs_scene_read` / `previs_preview` / `director_preview` | `web/src/lib/canvas/previs/`（22 模块）、`web/src/components/canvas/previs/`（17 组件）、`previs-clay-materials.ts`、`previs-prompt-compiler.ts`、`previs-viewport-capture.ts`、`backend/internal/app/cloud_agent_previs.go` |
| C18 | **从 3D 场景「编译」生成提示词，而非让 LLM 自觉写对**。`compilePrevisPrompt` 输出镜头设计（景别+运镜+时长）、摄影机参数、环境（全景）、**角色原型与颜色映射**、**空间调度**、资产引用、灯光（名称/强度/颜色），并以「保持角色/道具/空间方向/光线方向/镜头轴线连续，遵循真实摄影机透视与物理遮挡」收尾；白模被明确定位为控制层（「只参考站位、比例、动作和遮挡」） | `previs-prompt-compiler.ts` |
| C19 | **任务占位（槽位级资产模型）**：`StoryboardRow` 预留 `imageNodeId` / `videoNodeId`；生成批次条目带 `waiting→submitting→queued→running→succeeded/failed/cancelled` 全生命周期；节点携带实时任务态且「历史 taskId 不当锁」；结果原地回写。**支撑「只补第 7 镜」的返工粒度** | `web/src/types/canvas.ts:137,158`、`canvas-node-task-state.ts`、`canvas-generation-task-sync.ts`、`canvas-generation-batch.ts` |

### 13.4 影策（open-ai-canvas）劣势

| # | 劣势 | 证据 |
|---|---|---|
| D1 | **运维复杂度高**：Go + Postgres + Redis + Nginx + 对象存储 + Whisper + FFmpeg + 升级器 | 6 套 compose、`.env.example` 全量变量 |
| D2 | **项目自述尚未达到「公网多用户生产可用」**：README 明确警示「默认适合个人、本地或可信环境部署；未经安全配置，不要直接作为公网多人服务使用」 | README 开篇引用块 |
| D3 | **核心差异化能力未验收**：云端 Agent 写入/生成「仍待真实环境验收」，真实模型计费与浏览器联调待验收，3D 导演台「待真实页面验收」 | `features.mdx` / `PREVIS_REQUIREMENTS_STATUS.md` |
| D4 | **规模带来的认知负担**：368K 行、`internal/app` 一个目录 452 个文件；AGENTS.md 需用 16KB 约束分层，说明复杂度已接近需要强约束的临界 | 实测统计 |
| D5 | **数据主权不在用户**。数据在服务端 DB + 对象存储（用户能导出素材，但项目本体依赖服务端） | 架构设计 |
| D6 | **学习曲线陡**。画布 + 节点 + 连线 + 引用 + 12 种工作流 + 插件 + 技能 + Agent，新人上手成本显著高于四阶段流水线 | 功能面实测 |
| D7 | **无桌面版本**。纯 Web，必须常驻服务；断网/后端故障即不可用；上传大媒体受浏览器与网络限制 | 技术形态决定（`Dockerfile` + `docker-compose*.yml`，无 Electron/Tauri） |
| D8 | **前端存在失效文档**。`web/FRONTEND_FEATURE_TOGGLE.md` 声称在 `use-user-store.ts` 新增 `desktopLocalChannelsEnabled` 并默认 `true`，但代码中**该字段完全不存在**，且 `frontendModelsEnabled` 实际默认值为 **`false`**（文档写 `true`） | `grep -rn "desktopLocalChannels" web/src backend` = 无命中；`web/src/stores/use-user-store.ts:43-47` |
| D9 | **法律实体与运营主体痕迹分散**：代码中同时存在 `yingce-agent`、`codex-app`/MCP 包、`services/api/custom-relay` 等多套命名，对外主体边界不够清晰 | 文件与目录命名（弱证据，仅列为观察） |
| D10 | **README 链接失效**：3 篇文档不存在 | `ls docs/content/docs` 无 `canvas/`；无 `overview/quick-start.mdx`、`progress/todo.mdx` |
| D11 | **前端包名/版本未治理**：`web/package.json` 仍为 `infinite-canvas` `0.1.0`（private），与产品名「影策 v1.6.1」脱节 | `web/package.json` |
| D12 | **迭代期数据结构不稳定**：README 自述「数据结构和外部接口可能调整」，且明确「**不为旧字段、旧 API 或旧数据增加兼容层**」（AGENTS.md §1） | AGENTS.md |
| D13 | **供应商插件数量反成维护税**：108 个插件包 + 103 份 interface 文档，每个上游模型改协议都要维护 | 实测统计 |
| D14 | **无原生 AI 编剧质量门**。有技能/提示词/Agent，但默认路径不强制「整场理解 → 节拍 → 质量检查」这套工艺 | 对比 §5.1 |
| D15 | **桌面端能力缺失导致的工作流断层**：无法直接读写本地大文件仓库、无法挂载本地素材盘、无法像魔因那样把「本地素材目录」作为一等公民 | 无 Electron/Tauri 层；`FRONTEND_FEATURE_TOGGLE.md` 提及的本地渠道开关在代码中不存在 |
| D16 | **渲染器被测死规格封顶**：`renderWidth/renderHeight/renderFPS/renderSampleRate` 是包级常量（1920/1080/30/44100），**grep 无任何按项目覆写路径**；`scale + force_original_aspect_ratio=decrease + pad` 使 **竖屏 9:16 素材被 letterbox 加黑边**，且无法输出 4K 或 24fps | `backend/internal/app/timeline_render_plan.go:160-163,173` |
| D17 | **无转场、无调色入片**：渲染步骤仅 `trim / gap / concat / image / subtitle`（无 `xfade`/`fade`）；`canvas-color-grade.ts` 只产出 `colorGradeCssFilter`（CSS 预览），服务端渲染计划 grep **无 colorgrade** → **画布调色节点不会出现在导出 mp4 中** | `timeline_render_plan.go:19,177-210`、`web/src/lib/canvas/canvas-color-grade.ts:22` |
| D18 | **成片不混音频轨（无 BGM/旁白）**：`buildRenderPlan` 明确 `continue` 掉所有 `Kind != "video" / "image"` 的片段（音频/文本片段被丢弃），只保留各视频片段自带音轨 + 每片段 `volume=`；浏览器 ffmpeg.wasm 路径更彻底 —— `timeline-to-ffmpeg.ts` 中 grep `audio` **零命中** | `timeline_render_plan.go:85-87,243-250`、`web/src/lib/timeline/timeline-to-ffmpeg.ts` |
| D19 | **无音驱/唇形同步类硬质量手段**：有 TTS 与音频节点，但未见「以音频驱动画面 + 对白唇形同步」的等价能力（魔因有，见 §5.5 第 6 层） | 对比 §5.5；`doubao-streaming-tts` / `openai-audio` 插件属语音合成，不等价 |

---

## 14. 适用范围（选型矩阵）

### 14.1 按使用者画像

| 使用者 | 推荐 | 理由 |
|---|---|---|
| **个人 + 新手 + 做精品视频** | **魔因**（+ 剪映/DaVinci 收尾）—— 详见 §14.2 | 质量门全自动（新手不必会摄影）；一个安装包；精品打磨本来就要外部 NLE，魔因的素材包形态正好匹配 |
| **个人创作者 / UP 主 / 独立短剧作者** | **魔因** | 零运维、零账号、本地数据、批量快、四阶段流水线直接出活；AGPL 对个人使用无影响 |
| **个人 + 已懂摄影/剪辑，要做精细控制** | **影策** | 3D 白模摆场定机位是唯一能精确控构图的路径；任务占位支持逐镜返工 |
| **2–10 人小型工作室，有基础运维** | **影策** | 需要多人共享素材/画布、任务集中调度、供应商统一管理；MIT 可闭源包装成自己的服务 |
| **面向 C 端收费的 AI 影视产品团队** | **影策（唯一可行）** | 影策自带注册/配额/积分/支付/兑换码/对账/用量分析；魔因**完全没有**这些能力，且 AGPL 会要求开源 |
| **企业内容中台（需要私有化 + 合规）** | **影策优先**，魔因仅在「纯单机 + 已买商业许可」时可用 | 影策有权限、审计、SSRF/CORS 默认拒绝、镜像 digest 约束；魔因需先解决血统标识与商业授权 |
| **需要精修后期的团队** | **两者都要接外部 NLE** | 影策渲染器锁 1080p30、无转场、调色不入片、不混 BGM；魔因不渲染。**都不是后期软件**（见 §5.5 第 5 层） |
| **追求「一句话到分镜」质量的组织** | **魔因**（或影策 + 自建技能） | 魔因把编剧质量门写进代码；影策需要自己沉淀技能 |
| **教学 / 演示 / 一次性试玩** | **影策**（有在线 demo `yingce.tv`，test/test123456）或魔因（桌面包） | 影策零安装；魔因需下包但离线可用 |
| **离线/内网/无稳定网络环境** | **魔因** | 影策是服务端架构，部署后可离线使用但需内网服务 |

### 14.2 专项：个人 + 新手 + 精品视频，该选哪个

**答案：以魔因为主力，配一个外部剪辑软件收尾；影策留作第二阶段升级。** 三条证据链都指向同一侧。

#### 证据一：「新手」把天平压向魔因 —— 魔因把「懂摄影」变成了系统替你做的事

| 维度 | 魔因 | 影策 |
|---|---|---|
| 质量门是自动还是手动 | **全自动**：七类要素强制、缺一类即拒收、`durationReason` 强制、LLM 语义复审 —— **新手不需要知道七类要素是什么** | 白模预演上限很高，但**要求你会摆场、落位、调姿态、设机位** —— 这正是新手不具备的电影摄影能力 |
| 学习曲线 | 四阶段线性流水线（剧本 → 角色/场景 → 导演/S级 → 导出） | 画布 + 节点 + 连线 + 引用 + 12 种工作流 + 插件 + 技能 + Agent |
| 部署 | 一个安装包 | Go/Bun 或 Docker + 自补 ffmpeg + 可选 whisper + 设私网上游白名单 |

> **一句话**：影策把「懂摄影」设成了质量前提；魔因把「懂摄影」变成了系统替你做的事。对新手，这不是偏好问题，而是能不能出片的问题。

#### 证据二：「精品」也压向魔因（反直觉但关键）—— 打磨环节两个工具都做不了

精品的胜负手在**转场、调色、配乐、字幕样式、节奏**，而这些：
- 影策的渲染器**做不到**（锁 1080p30、无转场、`canvas-color-grade` 是 CSS 预览不入片、`buildRenderPlan` 丢弃 audio 轨 → 无 BGM）。
- 魔因**不做**（`export-service.ts` 明说打包给外部剪辑软件）。

所以真实流程必然是「工具生成素材 → 剪映/DaVinci 收尾」。**在这个流程下，魔因的「不渲染」不是缺点，而是它没有给你错误的期望；影策的「能渲染」反而危险 —— 它会给你一个你之后一定想推翻的粗剪。** 对新手来说，少一个半成品选项是好事。

另外，魔因有两项直接服务「精品」的能力，影策没有等价物：
- **组级校准**（`sclass-calibrator.ts` 一次产出组内 `narrativeArc` 叙事弧线、镜头间 `transitions`、`groupAudioDesign` 整段音频规划）→ 直接服务**节奏**；
- **音画匹配**（三层融合含对白唇形同步 + H3 全能参考支持 ≤3 参考音频）→ 直接服务**对白与配音**。

影策唯一面向新手友好的质量工具是 **AI 审美批改**（告诉你图哪里不对、怎么改，`art-critique/rubrics.ts`），确实有价值 —— 但它是**按图**、走报价流程、且**不解决节奏与声音**。

#### 证据三：魔因当前的开发重心正好是「质量」，不是「量」

`git log` 最近 15 个提交里有 **13 个是质量门工作**：

```
Merge storyboard output gates and restore prompt timelines
fix: repair storyboard prompt timelines
fix: harden storyboard output gates
fix: constrain semantic prompt review
fix: use semantic review for video prompts
feat: strengthen video prompt quality gates
fix: sanitize malformed vision responses
fix: preserve structured output path typing
fix: close storyboard output gate gaps
fix: enforce planning output at generation boundaries
test: clarify storyboard output errors
fix: validate vision storyboard prompts
fix: gate incomplete storyboard plans
```

对比影策近期的重心（CHANGELOG 50KB + `features.mdx`）：插件、支付、管理后台、Agent、版本历史、3D 预演 —— **是一个平台在扩表面积**。对一个具体目标是「把单条片子做精」的用户，**正在优化输出质量的工具**比**正在扩功能的平台**更值得押注。

#### 但也必须知道魔因的代价

1. **图床是硬性前置**，且**参考图/首帧图会上传到第三方图床**。精品必然用参考图 → 要接受素材出境。
2. **默认 API 指向 `memefast`（项目方自营中转）** → 会付费；建议换成自己的 Key 或自有中转（`custom` 模板）。
3. **不要用本仓库这个分支**。虽然我实测它**类型检查通过、48 个测试文件 255 个测试全绿（8.19s）**，工程状态健康，但它有未提交改动、整个 H3 工作台未提交、更新链路是明文 HTTP + 裸 IP。新手请用**官方发布版**（0.2.3 安装包 / GitHub Release / 网盘提取码 8888）。
4. AGPL-3.0：**个人使用无影响**（不分发、不对外提供服务 → 义务不触发）。

#### 新手起步路径（可直接照做）

1. 装官方 0.2.3 安装包（Win NSIS / mac dmg），不要装这个分支。
2. **设置 → API 配置**：先用官方推荐的 `memefast` 小额试通，再考虑换自己的 Key。
3. **设置 → 图床配置**：⚠️ **最容易卡住的一步，不配就无法使用参考图与首帧**。
4. **设置 → 服务映射**：图片 `gemini-3-pro-image-preview`，视频 `doubao-seedance-1-5-pro-251215`（官方教程推荐组合）。
5. 走基础流水线：剧本 → **三个校准按钮**（AI 场景校准 / API 校准分镜 / AI 角色校准，不要跳）→ 生成场景与角色参考图 → 进导演或 S级 → 「加载剧本分镜」→ 合并生成图片 → 生成视频。
6. **导出 → 进剪映/DaVinci 收尾**（转场、调色、配乐、字幕样式）—— 精品的分数主要在这里拿。
7. **精品心法**：一致性优先于数量。先把**角色参考图**和**场景锚图**做扎实，再谈批量——这两样是决定「同一角色跨镜不崩」的地基。

#### 什么时候该升级到影策

出现下面任一需求时再切（此时你已不是新手，影策的门槛也不再是问题）：

- 不满足「系统替我写的提示词」，想**精确控制机位/运镜/构图/遮挡** → 影策 3D 白模；
- 需要**逐镜返工**（只补第 7 镜、不牵连整组）→ 任务占位；
- 要**试很多模型 / 用便宜中转 / 接自建模型** → ≈100 个声明式插件；
- 要做**多人协作或对外接单收钱** → 注册/配额/支付闭环。

> ⚠️ 这个判断有时效性：等影策把**渲染分辨率做成可配置**（解竖屏黑边）、**audio 轨纳入混音**、**白模通过真实画布验收**之后，对「新手 + 精品」的结论需要重新评估。

### 14.3 按任务类型

| 任务 | 更优方 | 说明 |
|---|---|---|
| 单集短剧批量出镜（几十到几百镜） | 魔因 | 合并生成 + 一键全流程 + 多 Key 并发 |
| 多集番剧的连续性与角色一致性 | 魔因（质量门）+ 影策（角色参考节点连线）各有手段；**魔因的自动化更强，影策的可控性更强** | — |
| 多镜头连贯叙事（Seedance 2.0 一次出 15s 叙事片段） | 魔因 | `sclass-prompt-builder.ts` 是专门的工程实现 |
| 需要精确控制机位/运镜/构图/遮挡 | 影策 | 3D 白模预演摆场后「当前视图设机位」，再编译成提示词 |
| 需要批量逐镜返工（只补第 7 镜） | 影策 | 任务占位（`StoryboardRow.imageNodeId / videoNodeId`）支持槽位级定位重跑 |
| 需要非线性探索 / 风格试错 / 分镜对比 | 影策 | 画布 + `compare` 节点 + 版本历史 |
| 需要**自动**出片（含字幕、不必另开剪辑软件） | 影策 | 服务端 FFmpeg 归一化拼接 + Whisper 本地转写（⚠️ 但锁 1080p30、无转场、调色不入片、不混 BGM 轨，见 §5.5 第 5 层） |
| 需要**精修**成片（转场/调色/混音/BGM） | 两者都要脱离本工具 | 影策渲染器做不到，魔因不渲染；都需外部 NLE（魔因的素材包形态反而更顺） |
| 需要把多个镜头素材拼接、替换、局部重绘 | 影策 | 11 种视频编辑算子 |
| 需要接入小众/自建模型 | 影策 | 声明式插件 + 100+ 现成协议；魔因需改源码 |
| 需要按调用量向用户收费 | 影策 | 计费/积分/支付闭环 |
| 需要团队协作与素材共享 | 影策 | 画布分享 + 跨设备同步 + 共享素材 |
| 需要本地大素材库（几十 GB 原始素材） | 魔因 | 直接读写本地磁盘；影策受浏览器/上传限制 |

---

## 15. 专项场景：个人使用 + 本地部署

结论先行：**这个场景会让本报告前半部分的多个「决定性差异」直接失效，同时把评估重心整体搬到「部署摩擦」和「供应商自由度」上。**

### 15.1 哪些差异在个人本地场景下归零

| 原差异 | 在本场景下的状态 | 原因 |
|---|---|---|
| 许可证（MIT vs AGPL） | **归零** | AGPL 的义务（向网络用户提供源码、衍生作品同许可）面向**分发与对外提供网络服务**。个人使用、不再分发、不向他人开放服务 → 义务不触发。影策的 MIT 优势与魔因的 AGPL 劣势同时失效 |
| 多用户 / 权限 / 计费 | **归零（变成死重）** | 单人用不上注册、角色、配额、积分、签到、支付（`backend/payment-plugins/*`）、兑换码、对账、公告、banner。这是影策 368K 行里相当大的一块 |
| 数据主权在服务端 | **归零** | 影策本地单机时数据也在你自己机器上（SQLite + 本机数据目录 + 本机资源目录），与魔因的本地文件存储同性质 |
| 团队协作 / 跨设备同步 | **归零** | 单人场景无需求 |
| 运维复杂度 | **大幅缩小但不为零** | 见 §15.2 —— 比「Postgres + Redis + Nginx + K8s」的印象轻得多 |
| 供应商覆盖（≈100 vs 4） | **放大** | 对个人反而更重要：可用便宜中转、免费额度、自建本地模型 |
| 后期能力（FFmpeg / 字幕） | **保持，但形态变了** | 影策有「服务端 ffmpeg」与「浏览器 ffmpeg.wasm」两条路；魔因仍然没有编码能力 |
| 画布 vs 流水线 | **保持** | 个人也可能需要非线性试错，但「一个人做完一集」更吃流水线的自动化 |

### 15.2 影策「本地单机」实测有多重？（比想象轻）

**数据库与中间件**

- `CANVAS_DATABASE_DRIVER` **默认 `sqlite`**；`docker-compose.yml` 与 `docker-compose.local.yml` 均以 sqlite 为默认，`DATABASE_URL`、`REDIS_URL` 留空。
- **Redis 不是必需**：`backend/internal/platform/coordination.go:92` —— 只有「**PostgreSQL 多实例模式**」才强制 `REDIS_URL`（用于跨实例的限流/并发/熔断协调）。单实例 = 无 Redis。

**两种落地方式**

| 方式 | 命令 | 前置 |
|---|---|---|
| 宿主直跑（最轻） | `cd backend && CANVAS_BACKEND_DATA_DIR=../.local/project-workbench-debug go run ./cmd/server` + `cd web && bun run dev` | Go 1.25 + Bun 工具链 |
| Docker | `docker compose -f docker-compose.local.yml up -d --build` | Docker；**仅 2 个容器**（backend + nginx），只对外暴露 `3000` |

Windows 有辅助脚本：`scripts/start-local.ps1`、`launch-canvas.ps1`、`start-canvas.ps1`。

**必须自己补的两个外部依赖（镜像里都没有）**

1. **ffmpeg** —— `backend/Dockerfile` 最终阶段只 `apk add ca-certificates tzdata wget`，**不含 ffmpeg**。`task_render.go:132` 用 `exec.LookPath("ffmpeg")`，缺失时报错原文：`渲染依赖未安装（需要 ffmpeg，可通过 CANVAS_FFMPEG_PATH 指定）`；`features.mdx:433` 也明说「成片导出依赖服务端 ffmpeg（`CANVAS_FFMPEG_PATH`，留空时在 PATH 中查找）」。-> Docker 部署若不动镜像，服务端成片渲染与视频转码**默认不可用**。
2. **whisper.cpp（仅字幕转写，可选）** —— `brew install whisper-cpp` + `ggml-base.bin`（约 141MB）+ `scripts/start-whisper-local.sh`，默认监听 `127.0.0.1:8082`（`-l auto`），后端用 `CANVAS_WHISPER_BASE_URL` 指向它。文档明确「**语音数据不出本机**」；**未配置时转写任务立即明确失败并提示**，不静默降级。

**一个对个人很关键的好消息：成片导出有浏览器端兜底。**
`web/src/lib/timeline/timeline-export.ts` 的 `exportTimelineToMp4` 用 **ffmpeg.wasm** 在浏览器内逐步执行渲染计划；文档写「**无后端时『本地导出』ffmpeg.wasm 仍可用**」。也即**不装服务端 ffmpeg 也能导出成片**，代价是走浏览器内存（大素材受限）且字幕依赖 libass 滤镜、需运行时探测回退（`timeline-to-ffmpeg.ts` 注释）。

**三个只有本地部署才会踩到的坑**

1. **本地模型被 SSRF 防护默认挡住**。后端默认拒绝本机/私网/链路本地上游（`CANVAS_ALLOW_PRIVATE_UPSTREAMS=false`，README:190）。想接本机 Ollama / vLLM / ComfyUI，**必须**设 `CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS=127.0.0.1`（测试用例 `outbound_test.go:125-126` 即此用法）；**不要**用 `CANVAS_ALLOW_PRIVATE_UPSTREAMS=true` 全量放行。
2. **后端不读取 `.env` 文件**，环境变量必须由启动 shell 注入（`local-development.mdx` 原文）—— 每次启动都要带齐，建议包成自己的启动脚本。
3. **tldraw 需要 license key**。绘图引擎默认是 **Excalidraw（免费，`DEFAULT_DRAWING_ENGINE = "excalidraw"`）**，但 `isDrawingEngineAvailable("tldraw", key)` 无 key 即为 `false`；且**旧绘图节点没有引擎标记时按 tldraw 读取**，无 key 就编辑不了。个人建议：一律用 Excalidraw。

**已观测到的质量瑕疵（与本地部署直接相关）**：`pending-test.mdx:1658` 记录「后端全量仍有 **4 项既有失败**（私网上游校验 2 项、视频恢复策略 2 项），已在未合并的 main 基线上复现」。也就是说自带测试套件**并非全绿**；前端侧则记录了「完整测试脚本 **1139 项**通过」。

### 15.3 魔因「本地单机」的重量

- **一个安装包即可**：本机已产出 `release/build/mac-arm64/moyin-creator-0.2.3-arm64-mac.dmg` / `.zip`；Windows 为 NSIS x64 安装器（`oneClick: false`，可选安装目录）。
- 零服务端、零数据库、零外部二进制依赖（Node ≥18 仅开发需要）。
- 但**外部依赖转移到用户侧**，其中一项是硬性前置：
  1. **API Key** —— 默认指向 `memefast`（项目方自营中转 `https://memefast.top`）；可用 `openai` / `custom` 模板换自有中转。
  2. **图床** —— `WORKFLOW_GUIDE.md` 把「图床配置」列为**准备工作第三步**：参考图/首帧图必须先上传到图床才能交给上游模型。**不配图床就无法使用参考图与首帧**。内置 SCDN / Catbox / imgbb / ImgURL / 自定义 / Cloudflare R2 六种。
- 隐私影响：由于图床是第三方，**你的参考图/首帧图会离开本机**（这与影策 whisper 的「语音数据不出本机」形成对比）。
- 数据目录可搬迁、可整体导入导出、缓存可自动清理。

### 15.4 个人 + 本地：选型建议

| 你的情况 | 建议 | 理由 |
|---|---|---|
| 只尽快开始出片，不想装工具链 | **魔因** | 双击安装包；影策至少需要 Go/Bun 或 Docker |
| Windows 用户 | **魔因** | 有 NSIS 安装器；影策本地路径涉及 `.local/` 目录与 PowerShell 脚本 |
| macOS 用户 | **魔因**（arm64 dmg）**或影策**（宿主直跑，`brew` 装 ffmpeg/whisper 很顺） | 影策在 macOS 上的本地依赖补齐体验最佳 |
| 想接便宜中转 / 免费额度 / 本机自建模型 | **影策** | ≈100 个声明式插件，含 `ollama-chat` / `vllm-chat` / `localai-chat` / `litellm-proxy-chat` / `autodl-comfyui`；注意需设私人上游白名单 |
| 想要自由画布做非线性试错 | **影策** | 唯一有画布的一侧 |
| 想要真剪辑 + 字幕 + 成片 | **影策** | 服务端 ffmpeg 或浏览器 ffmpeg.wasm；whisper.cpp 纯本地转写 |
| 想要「一个人做完一集的自动化流水线」 | **魔因** | Phase 01→04 + 一键全流程 + S级多镜合并叙事 |
| 对隐私极敏感 | 两者都可，但**魔因需注意图床** | 影策转写明示「语音数据不出本机」；魔因参考图默认上传第三方图床 |
| 有 GPU 想本地跑生成模型 | **影策（接 ComfyUI/Ollama）** | `autodl-comfyui` 等插件 + 私网上游放行；魔因的 H3 走的是**云端** ComfyUI 工作流 API |

**最省力的组合**：个人本地可以**两个都留着**——用魔因做批量出片的主工位（安装即用、离线、图床配一次），用影策本地单机（sqlite 模式，`docker-compose.local.yml`）做需要自由画布、接自建模型、精修剪辑与字幕的场合。

---

## 16. 组合使用与互补方案（推荐落地路径）

既然两者不在同一工位竞争，最优解往往是**组合**：

### 方案 A：影策做平台，魔因做「重型产出工位」

```
影策（团队入口 / 项目管理 / 供应商统一 / 计费 / 素材库 / 成片渲染）
   ↓ 剧本、角色设定、分镜表 导出（JSON / Markdown）
魔因（单机批量产出：S级多镜头合并叙事 / 导演逐镜精修 / 本地素材库）
   ↓ 生成的视频/首帧素材落本地
影策（上传成片素材 → 时间线剪辑 → 服务端渲染 → 字幕 → 交付/计费）
```

- 影策负责「协作、计费、交付、后期」；
- 魔因负责「AI 编剧质量门 + 高密度批量生成 + 本地资产」；
- 接口用影策的**导入导出插件** + 魔因的**项目数据导入导出**对接（双方都支持 JSON/Markdown 粒度交换）。

### 方案 B：以影策为唯一平台，用插件补齐魔因的长处

把魔因的三个核心优势搬进影策：
1. **编剧质量门** → 写成影策的「技能（Skill）」或工作流插件（`contributes.workflows`），把「整场理解 → 节拍 → 镜头 → 三层提示词 → 质量检查」固化成可复用工作流；
2. **Seedance 多镜头合并叙事** → 影策已有 `action_board` / `batch-table` 与参考槽位，把魔因的 `SEEDANCE_LIMITS` 槽位分配与 N×N 首帧拼接逻辑移植为画布生成算子；
3. **本地素材库** → 待 `desktopLocalChannelsEnabled` 类能力落地（**未验证**），或自建「本地素材上传服务 + 影策素材连接器插件」（影策插件体系支持素材与数据连接器，内置 Eagle 桥接即为先例）。

### 方案 C：以魔因为主，用影策补齐平台能力

- 仅在魔因**购买商业许可**（解决 AGPL）的前提下可行；
- 需要自建：账号、计费、任务集中调度、跨设备同步 —— 成本远高于直接用影策。**一般不推荐。**

### 选型快速判断

```
要「收费 + 多人 + 后期」           → 影策（无替代方案）
要「单机 + 离线 + 高密度批量出片」  → 魔因
要「个人本地、不想折腾」           → 魔因（一个安装包）
要「个人本地、要画布/自建模型/后期」→ 影策（sqlite 单机模式，见 §15）
要「两者都要」                     → 影策为平台 + 魔因为产出工位（方案 A）
要「接入小众模型 / 自定义协议」     → 影策（声明式插件）
要「闭源商用且不想开源」           → 影策（MIT）；魔因需买商业许可
```

---

## 17. 关键结论

1. **不是竞品关系，是「平台」与「工位」的关系。** 影策覆盖团队协作、编排、分发与商业化；魔因覆盖单人高密度批量产出与提示词工艺。硬要比「谁更好」会得出错误结论。

2. **商业可用性的决定性差异是许可证。** 影策 MIT → 闭源商用无阻。魔因 AGPL-3.0 → 闭源商用**必须**购买商业许可，且其多个组织/仓库标识需要法务澄清。

3. **平台能力的决定性差异是多用户 + 计费。** 影策有完整闭环（账号/权限/配额/积分/支付/对账/用量），魔因完全没有。任何 To C 收费或团队交付场景，魔因**在架构上就不可能**。

4. **模型接入的决定性差异是扩展架构。** 影策 ≈100 个声明式供应商插件 + 20 秒装包接入；魔因 4 个硬编码模板 + 改源码发版。在模型周更的赛道上，这决定了运营成本的数量级。

5. **后期能力的差异是「自动装配 vs 外包给 NLE」，而不是「谁有真后期」。** 影策有一条能跑通的自动成片管线（归一化拼接 + 字幕烧录 + 本地 whisper 转写），魔因则明确把精修交给外部剪辑软件。但**影策的渲染器能力比表面印象薄得多**（见 §5.5）：分辨率/帧率硬编码 1080p30、竖屏会被 letterbox 加黑边、无转场、**画布调色节点不入成片**、**时间线的 audio 轨（BGM/旁白）不参与混音**。也就是说：**影策能自动出片但被封顶，魔因不出片但上限取决于你的 NLE。**

6. **魔因真正的护城河是「AI 编剧工艺的代码化」。** `src/lib/story-planning/`（2,730 行 + 12 个专项测试）把「整场理解 → 节拍 → 镜头 → 三层提示词 → 质量门 → 审批」做成了默认路径，并且明确写了 `durationReason` 强制、拒收不合格输出。这套东西影策目前只在「技能」层可选，默认不保证走到。**如果影策要吃掉魔因的地盘，最省事的方式就是把这套工艺做成一个官方工作流插件/技能包。**

7. **双方都有「自述与实现不一致」的瑕疵**，但影策更坦率（大量「待验收」标注），魔因更笼统（README 把规划能力与已实现并列）。选型前务必做 15 分钟实测。

8. **本地 moyin-new 的代码状态「三层不可复现」。** ① 领先公开上游 17 个提交（含整套 Toonflow P0 融合）；② 工作树有大量未提交改动（含 8 个已删除的导演/剧本组件）；③ **H3 工作台整个模块从未提交**（`src/lib/h3/`、`panels/h3/` 全部 untracked），且 `git` 里根本没有这个功能。另外工作树被整体做了 CRLF→LF 归一化，导致 31k/31k 的巨型 diff。**如果评估对象是它（而非公开 0.2.3），要意识到：这份代码外部用户拿不到，新增模块的公开文档与社区验证几乎为零，且当前状态连「可审查的提交历史」都还不具备 —— 属于典型的「自担风险」。** 给维护者的具体建议见 §0.1 结尾。

9. **个人使用 + 本地部署是唯一会让「许可证」这一决定性差异归零的场景**（AGPL 义务面向分发与对外提供服务，均不触发），同时把多用户/计费/协作整块差异变成死重。此时评估重心应转移到三点：**① 部署摩擦**（魔因 = 一个安装包；影策 = Go/Bun 或 Docker + 自补 ffmpeg + 可选 whisper + 私网上游白名单）；**② 供应商自由度**（影策 ≈100 vs 魔因 4，对个人反而更值钱）；**③ 是否需要后期**（影策两条渲染路径 vs 魔因无编码能力）。**最省力是两者并存**：魔因当批量出片主工位，影策本地单机补画布/自建模型/精修字幕。详见 §15。

---

## 18. 借鉴影策：魔因对「一般创作者」的能力缺口

> 本节范围限定：**个人 / 一般创作者**（不是团队、不是企业）。因此**影策的多用户、权限、配额、支付、管理后台、对账等整块能力直接被排除** —— 它们对一般创作者没有价值（理由见 §15.1）。

### 18.0 核心判断：魔因缺的不是「功能数量」，而是**三个闭环**

| 闭环 | 环节 | 魔因状态 |
|---|---|---|
| **质量闭环** | 生成 → **评估成品** → 修正 | ❌ **只有前半段**。审查体系全在「提示词/文本」层，对**已生成的图片/视频没有任何评估** |
| **返工闭环** | 定位 → 重跑 → **对比** → **回滚** | ⚠ 只完成「定位→重跑」；对比与回滚缺失，且返工粒度是任务级而非槽位级 |
| **交付闭环** | 成片装配 → 字幕 → 预览/分享 | ❌ 完全外包给外部 NLE |

这个框架比逐条列功能更有用：**三个闭环里各缺一段，且缺的位置都不是随机的** —— 魔因把全部工程投入押在了「生成前的质量」（这是它最强的地方），自然在「生成后」和「交付」两端留白。

### 18.1 A 类：真空白（P0/P1/P2 roadmap 里都没有）

#### A1. 对已生成成品的质量审查 —— **最该借的一项**

**现状**：魔因的审查能力全部集中在生成之前 —— `story-planning/quality-reviewer.ts`（确定性 schema 检查）、`semantic-reviewer.ts`（LLM 语义复审提示词）、`agent/tools/review-tools.ts`、P1-1 规划的「独立只读监督 Agent」（监督范围：事实覆盖、节拍闭合、节奏、角色/场景连续性、轴线、首尾帧、动态提示词）。

**注意 P1-1 也不解决这个问题**：它监督的对象仍然是**剧本与提示词**，不是**已经生成出来的图**。所以「生成完之后，这张图到底有没有问题」在魔因的整个规划体系里是空白的。

**影策的做法**：`art-critique` 插件（自述「MVP 已实现，审美标准 `2026-08-v1`」）

| 能力 | 实现 |
|---|---|
| 输入 | **已生成的图片**（资源引用），一轮最多 9 个不同模型阶段 |
| 输出 | 结构化 `CritiqueReport`：总结 / 优点 / 问题 / **问题位置** / 严重程度 / **修改建议** |
| 展示 | 在原图上叠加**框、点、箭头、高亮** |
| 评分维度 | 构图与视觉层级（主体位置/视觉平衡/留白/呼吸/视觉动线/构图模式/裁切景深）、色彩（色彩关系/冷暖和谐/明度饱和/色彩分离）、光线…每一条带 `flagWhen`（何时该报警）、`minConfidence`（置信阈值）、`evidenceRequired`（必须给证据） |
| 成本控制 | 各阶段**先取后台真实报价，用户确认费用卡后才提交**；不自动付费重试失败阶段；可「继续上次分析」复用已提交任务 |

**为什么对一般创作者价值最高**：新手最缺的恰恰是「**告诉我这张图哪里不对、该怎么改**」。魔因的质量门能保证「提示词写全了」，但**保证不了「出来的图好看」**。而 art-critique 是唯一能回答后者的机制。

**借鉴成本**：低。接一个 vision 模型 + 一份 rubric 文件，输出直接渲染在分镜卡上。不需要画布、不需要后端。**已产出实现级设计文档：`docs/fusion-design/p1-7-artifact-quality-review.md`（含协议、文件清单、接口合同、流程、迁移、错误处理、12 项可测验收与分期落地计划）。**

#### A2. 成品审查之后的「修正版生成」闭环

影策的批改报告不止给建议，还能「按建议生成的修正版」。魔因目前只有「重跑」按钮，没有「带着批评重跑」（把 critique 的问题清单注入下一轮提示词）。

**借鉴成本**：极低，且与 A1 天然配套。

#### A3. 字幕转写

**现状：完全没有。** 已核实：
- `src/types/script.ts:185` 的 `subtitles: string[]; // 字幕【】` 是**剧本解析字段**（从剧本 `【】` 记法提取的对白字幕文本），不是字幕生成能力；
- `storyboard/prompt-builder.ts:120` 里的 `subtitles` 出现在**负面提示词**里（"watermark, any text, captions, subtitles…"，即要求模型别画字）；
- `whisper` 在魔因里只作为**模型显示名**出现（`freedom/model-display-names.ts:362` `'whisper-1': 'Whisper 语音转文字'`、`api-key-manager.ts:102` 的 provider 能力分类），**没有任何转写管线**。

**影策的做法**：本地 whisper.cpp —— 后端把片段音频预处理为 16k mono wav，POST 到 `CANVAS_WHISPER_BASE_URL/inference`（verbose_json），**语音数据不出本机**；未配置时任务立即明确失败并提示。配套 `scripts/start-whisper-local.sh` + `ggml-base.bin`(141MB)。

**对一般创作者的价值**：中等偏上，但**有替代品** —— 剪映本身能自动字幕，而且是中文场景的主流选择。所以这条的紧迫性低于 A1。真正的差异化在于**本地化（隐私）**与**在工具内闭环**。
**借鉴成本**：低（一次 HTTP 调用 + SRT 生成 + 一个 IPC 出口），且 whisper.cpp 是纯本地。

#### A4. 分镜表格总览（批量表）

**现状：没有，而且工作树里刚把相关面板删掉了。**

- `split-scenes.tsx` 渲染的是 `splitScenes.map(...)`（**卡片列表**），没有表格/网格总览；
- 当前工作树**删除了** `panels/director/shot-grid-view.tsx`、`shot-list-panel.tsx`、`shot-properties-panel.tsx`（以及 `panels/script/shot-breakdown.tsx`、`shot-list.tsx`、`lib/script/shot-generator.ts`），且实测**全部 0 处残留引用**，`tsc` 通过 —— 说明是一次**已完成的重构性移除**，而不是半成品；
- `grep` `shotGrid|shotList|tableView|batchTable|分镜总览` → **零命中**；
- roadmap 里也没有表格总览的计划。

**影策的做法**：`batch-table` 节点 —— 顶栏拖动整表、**全局提示词覆盖各任务行**、空槽点击/拖入上传、已有缩略图点击替换、参考图列拖拽重排、**缩略图跨行跨列交换**、**连线到参考端口后自动刷新任务行**、`generationPreview`（按全局提示词计算的生成预览）。

**为什么这对一般创作者重要**：镜头数上到几十，**「一张表看全 + 全局提示词一次刷」和「一屏一卡地翻」的效率差是数量级的**。而且全局提示词覆盖是很实用的平民功能：想给所有镜头统一加「电影感、冷色调」时，改一次而不是改 60 次。

⚠️ **风险提示（已查清）**：这一项不是「缺功能」，而是**确实发生了能力回退** —— 网格/列表面板是工作树未提交删除（`git status` 为 ` D`，HEAD 中仍在），属于旧 pre-P0 的 `Shot`/`Keyframe` 架构，切换为 storyboard `SplitScene` 卡片流后**批量总览/批量编辑没有等价物**；批量视频仍有（内联 handler），批量图片只剩逐镜。**结论**：不恢复旧视图（数据模型不兼容），按 `docs/fusion-design/p1-9-shot-table-overview.md` 面向当前模型新实现并回补批量图片生成。

#### A5. 项目/画布级版本历史与回滚

**现状：没有。** 实测 `grep` `snapshot|版本历史|rollback|revert` 仅命中 `media-task-lifecycle.ts` 与 memory 测试，**没有项目级快照机制**。roadmap 里只有局部方案：P1-4 提 `sourceHash` + checkpoint（任务级）、P1-6 提共享素材的 `snapshot version`。

**影策的做法**：每画布保留最近 20 份快照（最短间隔 5 分钟）、服务端版本核对、**冲突时停止自动提交并保留本地草稿**、恢复历史前先备份当前内容、历史引用媒体受删除保护、独立的只读版本预览（可缩放/下载）。

**对一般创作者的价值**：中等偏高。**没有版本历史意味着「改坏了回不去」** —— 对新手尤其危险，因为他们会反复试。
**借鉴成本**：中等（魔因是文件存储，可以做「按项目目录的轮转快照 + 恢复」）。

#### A6. 可分享的只读预览

**现状：没有。** 实测 `grep` `share|分享|readonly|只读` 无对应模块；导出只有 `buildManifest` + `exportProjectFiles`（manifest JSON + 素材文件，面向 NLE）。

**影策的做法**：画布只读分享链接 + 独立只读版本预览（可缩放查看、可下载）。

**对一般创作者的价值**：中等。给朋友/客户看片时，发链接比发几百 MB 文件强。
**⚠️ 但与魔因「本地优先、无账号」的定位直接冲突**：做分享就要有服务端或托管存储，而魔因的 `p2-deferred-scope.md` 明确把云侧能力押后。**建议不借，或只做「导出静态预览包（HTML/图集）」这种本地形态。**

#### A7. 提示词「草稿」与「已提交」分离

影策允许就地改「下一版提示词草稿」，而**不覆盖既有媒体、已提交的提示词与任务状态**。魔因的提示词直接绑在分镜字段上，改了就是改了。

**价值**：中等。试新提示词时不破坏「已出片那一版」的记录。**借鉴成本低**（加一个 `draftPrompt` 字段 + 提交时快照）。

### 18.2 B 类：已在 P1 规划但未实现（借影策可以「抄近路验证设计」）

这一类的性质完全不同：**魔因已经想到了，只是还没做**。影策的对应实现可以作为设计参考与验收对照。

| 缺口 | 魔因 roadmap 已有方案 | 影策对应实现 | 结论 |
|---|---|---|---|
| **槽位级/条目级返工粒度** | **P1-4 可恢复批处理**：`batch-processor.ts` 改 item state + batch manifest + checkpoint；`task-queue.ts` 支持优先级/限流/恢复去重；`task-center-store.ts` 保存 item 状态与输入 hash；「报告 item artifact，**不重新覆盖成功项**」；「支持选择性重跑」 | `StoryboardRow.imageNodeId / videoNodeId` + `CanvasGenerationBatchItemStatus`（`waiting→submitting→queued→running→succeeded/failed/cancelled`）+ 结果原地回写 | **魔因方向正确且粒度定义一致。这是个「未实现」而非「没想到」的缺口。** 唯一的实质差异：影策的槽位挂在**分镜行**上（`row:${row.id}` 端口），魔因的 item 挂在**批次**上。建议魔因把 item 显式绑到 `SplitScene`，才能实现「只补第 7 镜」 |
| **A/B 对比选优** | roadmap 未明确（P1-4 的重跑隐含对比需求） | `compare` 节点（并排对比）+ `compare_versions` 算子 | 建议纳入 P1-4 一起做；单独做价值有限 |
| **成本可视** | **P1-3 生成成本统计**：统一记录 provider/model/token usage、批次与 item 级重试、轮询次数；新建 `cost-calculator.ts` 按价格快照计算；设置/项目面板显示预算与估算。**明确不做计费和支付** | 服务端用量记录 + 渠道成本价/销售价 + 利润率批量调价 + 订单对账 CSV | **魔因的路线更克制也更适合一般创作者**（只要「这集花了多少钱」+「哪个模型性价比高」，不要账务）。影策那套对个人是过度设计 |
| **共享素材 + 引用保护** | **P1-6 多项目共享素材**：扩展 `_shared` 版本、权限/引用计数与迁移；角色/场景/媒体加 `assetId`/`ownerProjectId`/`snapshot version`；跨项目引用记录版本快照；**删除共享素材前检查引用** | 素材库分类/批量移动；**删除前检查项目/画布/任务引用，有引用则保留并返回来源**；物理删除失败不删记录 | 魔因已有 `resourceSharing` 开关（`shareCharacters/shareScenes/shareMedia`），缺的是**版本快照 + 引用计数**。影策的「引用检查」是干净的设计参考 |
| **质量检查分层** | **P1-1 Agent 监督与质量检查增强**：抽出 deterministic review 与 supervision review 两层；独立**只读**监督 Agent（不允许直接覆盖候选）；低风险 autoFix 只产生**可审批 patch**；模型不可用时标记 `supervisionUnavailable` 而**不等于通过** | Agent 审批后写入画布 + 内容快照哈希 + 服务端能力 registry | 魔因这套设计（只读监督 + 可审批 patch + 不可用≠通过）**比影策更严谨**。但要提醒：它仍然只覆盖**提示词/剧本**层，**不覆盖成品图** → 仍需 A1 |

**B 类的整体判断**：魔因的 P1 路线图质量不低，**P1-1 的「只读监督 + 可审批 patch + 不可用≠通过」在原则上比影策更保守严谨**。所以对 B 类，影策的价值主要是**提供已验证的交互与数据结构参考**，而不是「魔因缺了它」。

### 18.3 C 类：不该借（含验证魔因自己的判断）

| 不该借的 | 理由 |
|---|---|
| **无限画布工作台** | 魔因自己的 `docs/fusion-design/p2-6-infinite-canvas.md` 已判定：「Moyin 当前的剧本—导演—时间线工作台已经是明确生产范式。只有当用户确实需要非线性节点编排时再单独评估，**不作为默认工作台替换**」。**这个判断经本次对比后依然成立** —— 画布的价值是项目复杂度的函数（§4.4 第 6 点），而一般创作者没有那个复杂度。魔因该借的是画布里**具体的那几件事**（引用语义、槽位、批量表、版本），不是画布这个范式本身 |
| **3D 白模预演的完整形态** | 摆场、落位、调姿态、设机位需要**摄影功底**，与「一般创作者」不匹配；且影策自己「登录真实画布验收」都还没打勾（`pending-test.mdx:120`）。**若要借，只该借最低门槛的那部分**：① 景别（6 档）+ 运镜（10 种）的**可视化预览**；② 把白模/预演视频作为**参考输入**锁定构图、遮挡、轴线。而不是做一整套 3D 摆场工具 |
| **多用户 / 权限 / 配额 / 积分 / 支付 / 对账 / 管理后台** | 对一般创作者零价值（§15.1） |
| **服务端架构 / Docker 云部署 / JWT** | 与魔因本地单机定位冲突；魔因 P2 已明确押后且给了进入条件 |
| **插件市场 / `.yingce-plugin` 体系** | 影策的插件体系是为**第三方开发者与平台运营**设计的（权限声明、沙箱运行时、管理分类、审核）。魔因作为单机工具引入这套是过度工程。**但「能装社区能力」的诉求是真的** —— 魔因已有的 `skill-templates/*.md`（8 个，随包分发、用户可改）已经是一条对得多的轻量路径，把它扩展成「可导入导出的技能包」就足够了 |
| **在线模型目录 / 前台别名 / 渠道排序 / 虚拟渠道** | 平台运营能力 |

### 18.4 借鉴优先级（对一般创作者，按性价比排序）

> ⚠️ **命名空间警告**：本表用「**顺位 1–5**」表示**我建议的实施先后**。请不要与魔因自己 roadmap 的 `P0 / P1 / P2`（含义见 §18.6）混淆 —— 那是**项目既有的阶段编号**。下表中出现的 `P1-4`、`P1-3` 等**都是魔因自有编号**，不是本表的顺位。

| 顺位 | 借什么 | 成本 | 收益 | 为什么排这个位置 |
|---|---|---|---|---|
| **顺位 1** | **A1+A2：成品质量审查 + 带批评的修正版生成** | 低（1 次 vision 模型调用 + 1 份 rubric + 分镜卡上的报告 UI） | **高**：补齐「质量闭环」缺失的后半段；对新手最有教育意义与实操价值 | 成本最低、收益最高、且完全契合魔因既有架构（审查对象是已有图片资源，不需要画布/后端） |
| **顺位 2** | **魔因 P1-4 的 item 显式绑到 `SplitScene`** + A/B 对比 + A5 版本快照 | 中（P1-4 本来就要做，只需把绑定对象从「批次」改为「分镜行」，并补对比与快照） | **高**：直接省钱省时间；「只补第 7 镜」+「改坏了能回滚」对新手是安全感的基础 | 与既有 roadmap 同向，属于「顺手做对」，不是新增大工程。**已产出实现级设计文档：`docs/fusion-design/p1-8-shot-slot-rework.md`（item 状态机 + 候选版不覆盖 + 对比零落库 + 快照不含媒体字节，含 12 项可测验收）** |
| **顺位 3** | **A4：分镜表格总览 + 全局提示词覆盖** | 中（UI 工作量为主） | **中高**：几十镜时的效率刚需 | **前置调查已查清**（`p1-9` 设计文档 §2）：网格/列表面板是工作树未提交删除（旧 pre-P0 的 `Shot`/`Keyframe` 架构），**批量查看/批量编辑确实回退**，但方案是「面向当前 `SplitScene` 新实现 + 回补批量图片生成」，**不恢复旧视图**。**已产出实现级设计文档：`docs/fusion-design/p1-9-shot-table-overview.md`（视图切换零状态丢失、覆盖不写 `imagePrompt`、8 项可测验收）** |
| **顺位 4** | **A3：字幕转写（本地 whisper.cpp）** | 低 | 中（剪映可替代，差异化在隐私与闭环） | 有现成替代品，不急 |
| **顺位 5** | **A7 提示词草稿分离**、**魔因 P1-3 成本统计** | 低 | 中 | 锦上添花 |
| **不做** | **A6 分享 / C 类全部** | — | — | 与本地单机定位冲突，或对一般创作者无价值 |

> **设计程序状态（2026-10）**：顺位 1–3 已产出实现级设计文档（`docs/fusion-design/p1-7`、`p1-8`、`p1-9`），衔接契约与端到端流程见 `p1-10`，实施顺序/排期/风险/No-go 见 `roadmap-implementation.md`。顺位 4–5 判定低优先，仅在附录给出轻量设计方向（P1-10 附录 A），不建实施队列。

### 18.5 一句话总结

> **魔因该向影策借的不是「画布」，而是画布上跑的那几件「生成之后」的事** —— 成品审查、槽位级返工、对比回滚、批量表、字幕。
>
> 魔因把全部工程押在「生成前的质量」（提示词质量门、叙事节拍、一致性约束），这造就了它最强的地方，也决定了它在**生成后与交付两端的系统性留白**。影策恰好在这两端有成熟实现（art-critique、任务占位、compare、batch-table、whisper、服务端渲染）。
>
> **两者正好互补：魔因管「怎么生成对」，影策管「生成之后怎么办」。**

### 18.6 术语澄清：魔因自己的 `P0 / P1 / P2` 是什么

本报告在 §18.2 反复引用魔因的 `P0-0 … P1-6 … P2-6`，这些**不是本报告给的建议优先级**，而是**魔因项目自己的路线图编号**，定义在 `docs/fusion-design/README.md` 与 `00-fusion-roadmap.md`。

| 编号 | 含义 | 文档状态标记 | 子项 |
|---|---|---|---|
| **P0** | **优先实施**（第一期交付） | 全部 7 篇均标 **`P0 implementation-ready`**（实现级设计：含文件、接口、数据、流程、迁移、错误与验收要求） | P0-0 AI 编剧/节拍/分镜与视频提示词重构 · P0-1 小说与章节导入 · P0-2 章节事件提取 · P0-3 本地 Agent 工具调用框架 · P0-4 本地任务中心 · P0-5 Skill 文件化提示词 · P0-6 项目级结构化记忆 |
| **P1** | **第二阶段** | 全部标 **`架构级`**（只定义架构契约与改造触点，不提前实现） | P1-1 Agent 监督与质量检查 · P1-2 项目数据查询 · P1-3 生成成本统计 · P1-4 可恢复批处理 · P1-5 供应商适配器 · P1-6 多项目共享素材 |
| **P2** | **暂缓评估** | 标 **`暂缓，架构级`**（P2-5 标「明确不纳入近期范围」） | P2-1 Express 后端 · P2-2 JWT 登录 · P2-3 Docker/云部署 · P2-4 多用户协作 · P2-5 任意 TS 供应商脚本 · P2-6 无限画布 |

**P0 的目标（`00-fusion-roadmap.md` 原文）**：

> 第一期交付目标是**内容质量**：正常分镜链路从「每行一个镜头」改成「整场理解 → 节拍 → 镜头 → 三层提示词 → 质量检查 → 预览 → 审批 → 写入」。代码负责边界、校验、并发、持久化和回退，AI 负责叙事理解与创作判断。

**P0 的开门标准（同文档 §7，7 条）**：规则逐行生成只在 AI 不可用时显式 fallback · 每场先有 `SceneUnderstanding` 和 `StoryBeatPlan`、每镜有 `durationReason` · 时长不再默认 3–4 秒 · 视频提示词含时间线/表演状态变化/运镜/音频 · 预览/审批/`sourceHash`/Artifact 引用/错误恢复可追踪 · 旧项目与旧字段仍能正常打开编辑生成。

**P0 与本次受检代码的关系（重要）**：

- P0 对应的实现**基本已落地在工作树里**，且**尚未推送到公开 main** —— `8ffb86e feat: integrate Toonflow P0 story planning` 正是本报告 §0.1 所说的「17 个未推送提交」之一。
- 可逐项对应到文件：P0-0 → `src/lib/story-planning/`（2,730 行）；P0-1 → `src/lib/novel/novel-import-service.ts`、`chapter-splitter.ts`；P0-2 → `novel/event-extractor.ts`、`event-chunker.ts`、`event-merger.ts`；P0-3 → `src/lib/agent/`；P0-4 → `src/lib/tasks/`、`stores/task-center-store.ts`；P0-5 → `src/lib/skills/`、`skill-templates/*.md`（8 个）；P0-6 → `src/lib/memory/`、`stores/project-memory-store.ts`。
- **所以 §18.2 说「已在 P1 规划但未实现」是准确的**：P1 目前只有架构级文档，没有代码。而 P0 是**已完成的那一期**。

**这与本节结论的关系**：魔因用整整一个 P0 解决「**生成前的内容质量**」（叙事理解、节拍、三层提示词、质量门），而「生成后的成品审查」（§18.1 A1）**在 P0/P1/P2 任何一层都没有出现**。这正是本节判断「魔因把全部工程押在生成前、在生成后系统性留白」的直接证据 —— 不是没人想到，而是**路线图里根本没有这一项**。

---

## 附录 A：关键证据清单

### A.1 魔因漫创

| 结论 | 证据文件 |
|---|---|
| 版本/许可/依赖 | `package.json`（version 0.2.3；license AGPL-3.0-or-later；electron ^30.0.1；react ^18.2.0；zustand ^5.0.10；zod ^4.4.3；vitest ^4.1.11；mediabunny ^1.37.0） |
| 四阶段流水线 / 13 个 tab | `src/stores/media-panel-store.ts`（`stages`、`tabs`） |
| 无画布且为主动决策 | `docs/fusion-design/p2-6-infinite-canvas.md`（"状态：暂缓，架构级"） |
| AI 编剧工艺 | `src/lib/story-planning/*.ts`（2,730 行）、`docs/fusion-design/00-fusion-roadmap.md`（开门标准） |
| Seedance 约束 | `src/components/panels/sclass/sclass-prompt-builder.ts`（`SEEDANCE_LIMITS` maxImages 9 / maxVideos 3 / maxAudios 3 / maxPromptChars 5000） |
| 供应商模板 | `src/lib/api-key-manager.ts`（`DEFAULT_PROVIDERS`）、`src/stores/api-config-store.ts:490-493` |
| 图床 | `src/stores/api-config-store.ts:132-187`（SCDN/Catbox/imgbb/ImgURL/自定义/R2） |
| 功能路由 | `src/stores/api-config-store.ts:59-67`（`AI_FEATURES` 9 项）、`src/lib/ai/feature-router.ts` |
| Skill 外置 | `skill-templates/*.md`（8 个）、`src/lib/skills/skill-loader.ts`、`electron-builder.yml`（extraResources） |
| H3 工作台 | `src/components/panels/h3/*`、`src/lib/h3/h3-api.ts`（云端 ComfyUI 工作流：`minimax_h3_image_audio_to_video_v2` 全能参考 / `minimax_h3_lightx2v` 首尾帧）、`h3-store.ts`（`H3_OMNI_RESOLUTIONS` / `H3_FRAMES_RESOLUTIONS` / `H3_LIMITS`） |
| 无视频编码器（**确认**） | `src/lib/script/export-service.ts:7`（"for external video editors"）、`src/lib/video-cache.ts:5-11`（mediabunny 仅解码侧符号）、全仓 `grep -i ffmpeg` 无命中 |
| 主进程与 IPC | `electron/main.ts`（1,831 行、38 个 `ipcMain.handle`）、`electron/preload.ts`（7 个 `exposeInMainWorld`） |
| 导出非剪辑（**确认**） | `src/lib/script/export-service.ts:7`（"Packages shot assets into a structured folder **for external video editors**"）、`src/components/panels/export/index.tsx:7`（"Timeline visualization and export"）、`src/lib/video-cache.ts:5-11`（唯一 mediabunny 引用，仅解码侧符号）、全仓 `grep ffmpeg` 无命中 |
| 打包目标 | `electron-builder.yml`（mac dmg/zip；win nsis x64；`forceCodeSigning: false`；无 linux target） |
| 更新链路 | `package.json.updateConfig.manifestUrl` = `http://68.64.176.186/moyin/version.json`；`electron/main.ts` `fetchUpdateManifest`；触发点 `src/components/panels/SettingsPanel.tsx:610` |
| 存储与迁移 | `src/lib/project-storage.ts`、`src/lib/indexed-db-storage.ts`、`electron/main.ts`（`storage-*` IPC） |
| 血统/版权 | 各文件头 `Copyright (c) 2025 hotflow2024`；`COMMERCIAL_LICENSE.md`；`src/packages/ai-core/index.ts`（"OpenCut"）；`panels/export/index.tsx`（"CineGen-AI"）；`api-key-manager.ts`（"AionUi"） |

### A.2 影策

| 结论 | 证据文件 |
|---|---|
| 版本/许可/血统 | `VERSION`（v1.6.1）、`LICENSE`（MIT）、`NOTICE`（上游 infinite-canvas v0.5.0 / commit 568f0f18 / 再许可 commit 890ba958） |
| 技术栈 | `web/package.json`（React 19.2.7 / Vite 8.1.5 / TS 7.0.2 / antd 6.5.1 / tldraw 5.2.5 / three 0.185.1 / bun 1.3.9）、`backend/go.mod`（go 1.25.0 / gin 1.12.0 / gorm 1.31.2 / redis 9.22.0） |
| 画布节点 | `web/src/types/canvas.ts:23-42`（`CanvasNodeType` 18 项）、`web/src/lib/canvas/node-registry/definitions/builtin-nodes.tsx`（label 实测 18 项含「全景」「批量创作表」） |
| 工作流语义 | `web/src/types/canvas.ts:66`（`CanvasWorkflowKind` 12 项）、`:67`（`CanvasVideoEditOperation` 11 项）、`:70-83`（`StoryboardColumn`） |
| 供应商插件 | `plugin-packages/`（108 个非 `.yingce-plugin` 目录）、`find plugin-packages -name interface.md` = 103 |
| 插件体系 | `docs/content/docs/plugins/plugin-system.mdx`（`apiVersion: yingce.plugin/v1`、6 类贡献点、权限模型、非目标清单） |
| 服务端渲染/字幕 | `backend/internal/app/task_render.go`、`timeline_render_plan.go`、`video_transcode.go`；`.env.example` 的 `CANVAS_FFMPEG_PATH`、`CANVAS_WHISPER_BASE_URL` |
| **渲染器能力边界（§5.5 第 5 层）** | `timeline_render_plan.go:160-163`（`renderWidth/Height/FPS/SampleRate` **包级常量** 1920/1080/30/44100）、`:173`（`scale+pad` letterbox）、`:19,177-210`（步骤仅 trim/gap/concat/image/subtitle，**无 xfade**）、`:85-87`（**跳过所有非 video/image 片段 → 音频轨不混音**）、`:243-250`（每片段 `volume=`）；`web/src/lib/timeline/timeline-export.ts`（浏览器 ffmpeg.wasm 兜底）、`timeline-to-ffmpeg.ts`（grep `audio` 零命中）；调色仅 CSS 预览：`web/src/lib/canvas/canvas-color-grade.ts:22` |
| **AI 审美批改（§5.5 第 4 层）** | `web/src/lib/art-critique/{rubrics,review,pipeline,contracts,pipeline-parse}.ts`（rubrics 119 行，含 `flagWhen`/`minConfidence`/`evidenceRequired`）、`web/src/lib/plugins/builtin/ai-art-critique.ts`、`docs/content/docs/plugins/ai-art-critique.mdx`（自述「MVP 已实现，审美标准 `2026-08-v1`」） |
| **3D 白模预演（§5.5 第 2 层）** | `web/src/lib/canvas/previs/`（22 模块：`previs-clay-materials`(白模材质 `#d6d9dd`)、`previs-prompt-compiler`、`previs-scene`、`previs-placement`、`previs-sequencer`、`previs-view-modes`、`previs-templates`、`previs-session/save`、`previs-diagnostics*`）、`web/src/components/canvas/previs/`（17 组件：`canvas-previs-workbench`、`previs-viewport`、`previs-viewport-capture`(MediaRecorder 白模视频录制)、`previs-inspectors`、`previs-view-toolbar`）、`backend/internal/app/cloud_agent_previs.go`(+`_mutation`)、`cloud_agent_tools.go:133`、`PREVIS_REQUIREMENTS_STATUS.md`、`features.mdx:120`、`pending-test.mdx:118-120` |
| **无限画布 / 引导式流水线（§4.4）** | `web/src/lib/canvas/canvas-short-drama.ts`（`createShortDramaPipeline` 铺 3 节点 2 连线；`deriveShortDramaProgress` 从图推导 5 步状态）、`canvas-starter.ts`（`CanvasStarterMode = guided \| freeform`、`CanvasEmptyStateKind`）、`types/canvas.ts:591`（`ConnectionHandle.handleId` 类型化端口）、实测端口 `storyboard:context` / `row:${row.id}` / `character` / `image` / `video` / `audio` / `audioVoice|Language|Speed|Format|Instructions|Dialect` |
| **画布规模化基建（§4.4 第 4 点）** | `canvas-node-lod.ts`（`shell\|preview\|full` + 迟滞 `0.23/0.27`）、`canvas-performance-mode.ts`（`CANVAS_MAX_RENDERED_NODES = 720`、`CANVAS_MAX_RENDERED_CONNECTIONS = 5000`）、`canvas-spatial-index.ts`（分桶 `query(bounds, limit)`）、`canvas-frame.ts`（背板成组）、`canvas-node-search.ts`、`canvas-node-stack-order.ts` |
| **任务占位 / 槽位级资产模型（§5.5 第 6 层）** | `web/src/types/canvas.ts:137`（`StoryboardRow.imageNodeId` / `videoNodeId`）、`:158`（`CanvasGenerationBatchItemStatus` 含 `waiting`）、`web/src/lib/canvas/canvas-node-task-state.ts`、`canvas-generation-task-sync.ts`、`canvas-generation-batch.ts`、`canvas-file-upload.ts:24,74`；影子文档见 `features.mdx` 批量创作表章节 |
| 时间线模型 | `web/src/lib/timeline/timeline-tracks.ts`（`DEFAULT_AUDIO_TRACK_ID = "audio-1"`、`kind: "video"|"audio"|"subtitle"`）、`timeline-export.ts`、`timeline-snap.ts`、`editor-history.ts` |
| 多用户/计费 | `backend/payment-plugins/`（alipay/wechat/epay/xunhupay/zhifufm）、`web/src/pages/admin/{users,payments,redemption-codes,channels,logical-models,logs}` |
| 功能开关 | `web/src/stores/use-user-store.ts:29-47`（`FeatureAvailability` 实际字段：shortDramaEnabled / taskCenterEnabled / creditsEnabled / customChannelsEnabled / frontendModelsEnabled，默认依次 true/true/true/true/**false**） |
| 本地单机部署（§15.2 证据） | `CANVAS_DATABASE_DRIVER` 默认 `sqlite`（`docker-compose.yml`、`docker-compose.local.yml`）；**Redis 仅 Postgres 多实例模式必需**（`internal/platform/coordination.go:92`）；**镜像不含 ffmpeg**（`backend/Dockerfile` 最终阶段仅 `ca-certificates tzdata wget`）+ `task_render.go:132` `LookPath("ffmpeg")` + `features.mdx:433`；whisper 本地化方案见 `local-development.mdx` §时间线字幕转写 + `scripts/start-whisper-local.sh`；**浏览器端 ffmpeg.wasm 兜底导出** `web/src/lib/timeline/timeline-export.ts`（`exportTimelineToMp4`）；**默认绘图引擎 Excalidraw（免费）**、tldraw 需 key（`web/src/lib/canvas/canvas-drawing-engine.ts:11,24-26`）；**私网上游默认拒绝**，本机模型需 `CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS=127.0.0.1`（README:190 + `internal/outbound/outbound.go:390-401` + `outbound_test.go:125-126`）；**后端不读 `.env`**（`local-development.mdx`）；后端全量测试有 **4 项既有失败**（`pending-test.mdx:1658`），前端 **1139 项通过** |
| 部署 | `docker-compose.{yml,dev,local,deploy,server,build}.yml`、`Dockerfile`、`nginx.conf`、`scripts/install-server.sh`、`scripts/install-server-image.sh`、`.env.example` |
| 安全 | `backend/internal/outbound`（SSRF）、`AGENTS.md` §5、`SECURITY.md` |
| Agent | `backend/internal/agent`、`backend/agent-runtime`、`yingce-agent/server.mjs`、`docs/content/docs/backend/agent-prompt-policy.mdx` |
| 3D 预演成熟度 | `PREVIS_REQUIREMENTS_STATUS.md`（需求 1/6 已完成，需求 2 进行中，3+ 待开始）、`PREVIS_REDESIGN_EXECUTION_PLAN.md`、`PREVIS_REFACTOR_PLAN.md` |
| 待验收项 | `docs/content/docs/overview/features.mdx`（「写入与生成仍待真实环境验收」「待真实页面验收」）、`docs/content/docs/progress/pending-test.mdx` |
| 文档漂移（魔因） | README 称「打包程序版本 0.1.7」而 `package.json` 为 0.2.3；README 称「支持多个 AI 图像/视频生成服务商」而实测模板 4 个 |
| 文档漂移（影策） | README 链接 `docs/content/docs/canvas/canvas-node-manual.mdx`、`overview/quick-start.mdx`、`progress/todo.mdx` 均不存在（`ls docs/content/docs` 仅 backend/overview/plugins/progress）；`web/FRONTEND_FEATURE_TOGGLE.md` 的 `desktopLocalChannelsEnabled` 在代码中不存在，`frontendModelsEnabled` 默认值文档写 `true` 代码为 `false`（`web/src/stores/use-user-store.ts:43-47`） |
| 规模/测试 | `find backend -name '*.go' \| wc -l` = 921（193,520 行）；`find web/src -name '*.ts*' \| wc -l` = 911（174,366 行）；`find backend -name '*_test.go' \| wc -l` = 358；`ls web/test \| wc -l` = 284 |

### A.3 外部元数据（GitHub API，2026-10-08 取证）

| 仓库 | Stars | Forks | Open issues | License | Created |
|---|---|---|---|---|---|
| `ddcat-ai/open-ai-canvas` | 1,128 | 354 | 48 | MIT | 2026-07-22 |
| `MemeCalculate/moyin-creator` | 4,660 | 941 | 34 | AGPL-3.0 | 2026-02-09 |
| `xiaozhong1995/moyin-creator`（本地 fork） | 0 | 0 | 0 | AGPL-3.0 | 2026-07-29 |
| `basketikun/infinite-canvas`（影策上游） | 7,376 | 1,822 | 37 | MIT | 2026-05-18 |

---

## 附录 B：已确认事实与未验证 / 存疑项

### B.1 本次取证中从「推断」升级为「确认」的结论

| # | 原推断 | 取证结果 | 证据 |
|---|---|---|---|
| 1 | 魔因可能有服务端视频合成 | **确认：无任何视频编码/封装能力** | `src/lib/script/export-service.ts` 头部注释 "Packages shot assets into a structured folder **for external video editors**"；`src/lib/video-cache.ts` 是**唯一** `mediabunny` 引用点，且只导入解码侧符号（`Input / ALL_FORMATS / BlobSource / VideoSampleSink / VideoSample`，无 `Output`/`Conversion`/`Muxer`）；全仓未命中 ffmpeg |
| 2 | 影策的 `desktopLocalChannelsEnabled` 开关暗示桌面能力在规划中 | **确认：该字段在代码中不存在**，`FRONTEND_FEATURE_TOGGLE.md` 为失效文档；`frontendModelsEnabled` 代码默认 `false`（文档写 `true`） | `grep -rn "desktopLocalChannels" web/src backend` → 无命中；`web/src/stores/use-user-store.ts:43-47` |
| 3 | 本地 moyin-new 可能是上游同一状态 | **确认：领先上游 17 个提交**，含整套 Toonflow P0 融合；上游不存在的 `docs/fusion-design/` 有 23 篇文档 | `git merge-base` / `git rev-list --left-right --count` / `git ls-tree FETCH_HEAD \| grep -c fusion-design` = 0 |
| 4 | 魔因的工作树是否等于 HEAD | **确认不等**：69 文件变动（31,269 增 / 31,273 删）、8 个组件已删除、45 个未跟踪文件；**H3 工作台整个模块 untracked**；巨型 churn 主因是 CRLF→LF 归一化（字节级 diff 取证） | `git status --short`、`git diff --shortstat`、`git diff electron/main.ts \| od -c` |
| 5 | 影策「有真正的后期层 / 完整时间线剪辑」 | **显著高估，已修正**：服务端渲染只有 `trim/gap/concat/image/subtitle` 五步；分辨率帧率是包级常量（1080p30）且竖屏被 letterbox；无转场；调色仅 CSS 预览不入片；**`buildRenderPlan` 跳过非 video/image 片段 → 音频轨（BGM/旁白）不混音**；浏览器路径则完全不处理音频 | `timeline_render_plan.go:19,85-87,160-163,173,177-210,243-250`；`canvas-color-grade.ts:22`；`timeline-to-ffmpeg.ts` grep `audio` 零命中 |
| 6 | 影策在「生成前的质量门」上落后于魔因 | **低估，已修正**：影策有 44 个文件的 3D 白模预演（`previs-clay-materials` 切白模材质 + `captureStream`/`MediaRecorder` 录制白模视频 + `compilePrevisPrompt` 从场景编译带镜头轴线/遮挡/灯光约束的提示词），覆盖了「空间调度/摄影机/构图遮挡」这一半；魔因无任何 3D 能力 | `web/src/lib/canvas/previs/*`、`components/canvas/previs/*`、`backend/internal/app/cloud_agent_previs.go:246` |
| 7 | 影策是否有「任务占位」 | **确认有**：`StoryboardRow` 预留 `imageNodeId` / `videoNodeId` 槽位；批次条目从 `waiting` 起有 7 态生命周期；节点携带实时任务态且「历史 taskId 不当锁」；结果原地回写 | `web/src/types/canvas.ts:137,158`、`canvas-node-task-state.ts`、`canvas-generation-task-sync.ts` |
| 8 | 魔因这个未提交的工作树是否已损坏 | **确认健康**：`npx tsc --noEmit` **exit 0**；`npx vitest run` → **48 个测试文件、255 个测试全绿**（8.19s）；8 个被删组件**无残留引用**（0 refs），说明重构是自洽完成的 | 本次实跑；`grep -rn <被删模块>` 均 0 命中；对比 §12「工作树含未提交改动」的警示 |

### B.2 仍未验证 / 存疑项（不做推测结论）

1. **两个项目的实际生成质量对比未做**（需真实 API Key 与模型配额，超出本次静态分析范围）。**§5.5 只比较「为提升成片质量而实现的机制」，不是画质实测评分**；「谁的画面更好看」「同剧本同模型谁出片更好」**本报告不作结论**。
2. **魔因的时间线编辑交互深度未验证**：`simple-timeline-store.ts` 与 `SimpleTimeline.tsx` 只被 `project-switcher.ts` 与自身引用；已知导出面向外部剪辑软件，但界面内的编排/预览能力需实测。
3. **影策的小说/章节导入能力**未在代码中确认独立模块；`features.mdx` 的「剧情章节支持一次提取角色、场景与道具」（`canvas/chapter-asset-breakdown.ts`、`project-chapter-storyboard.ts`）与魔因的「小说章节导入 → 事件提取」形态是否等价**未验证**。
4. **影策 `yingce-agent` 与 `codex-app`/MCP 包的关系未验证**（`plugin-system.mdx` 提到 "Codex App 的 MCP 包"），本报告未对其做结论。
5. **魔因 star 数取自上游规范仓库**（`MemeCalculate/moyin-creator`）；本地 fork（`xiaozhong1995`）为 0 stars，**无法据此评估本地这份代码的社区验证程度**。
6. **魔因 17 个未发布提交的实际稳定性未验证**：未经 CI/发布流程检验；`git log` 显示其中多为 `fix: harden / repair / gate` 类修复，暗示迭代仍在收敛中。
7. **影策 CHANGELOG（50KB）与 18 篇文档之间是否存在普遍性的「实现↔文档」偏差未逐条核对**（已确认至少 4 处偏差：3 篇缺失文档 + 1 篇失效特性说明）。
8. **两者的模型调用成本未量化对比**：影策有服务端用量与成本统计能力，魔因无；但真实单价取决于所选渠道与模型，**未做实测**。
9. **影策的 `PREVIS` 3D 导演台实际可用度未验证**：`PREVIS_REQUIREMENTS_STATUS.md` 自述需求 1/6 已完成、需求 2 进行中、需求 3+ 待开始，且 README 标注「待真实页面验收」。
10. **魔因的 `openai`/`custom` 模板对非 OpenAI 协议上游的兼容深度未验证**（`feature-router.ts` 的 `FEATURE_DEFAULT_MODEL` 按 platform 硬编码模型名，暗示默认路径偏向 `memefast`）。

---

## 附录 C：实测验证清单（建议选型前执行）

### C.1 通用（15 分钟）

**对影策**

1. `docker compose -f docker-compose.local.yml up -d --build` → 打开 `http://127.0.0.1:3000`，注册管理员。
2. 在 `/admin/plugins` 装 2 个不同族供应商插件（如 `volcengine-ark-seedance` + `google-gemini-image`），**验证「装包即接入」而非改代码**。
3. 建画布 → 拖 `分镜脚本` 节点 + `图片` 节点 + `视频` 节点 → 连线 → 生成，**验证批量创作表与连线自动刷新**。
4. 用**另一个浏览器/账号**打开同画布分享链接，**验证只读分享与用户数据隔离**。
5. 走一遍生成 → 时间线剪辑 → 服务端渲染导出，**验证 FFmpeg 与字幕链路真的通**。
6. 关掉后端容器，**验证前端降级是否如实提示「本地缓存成功 ≠ 服务端已保存」**。

**对魔因**

1. `npm install && npm run dev`（注意 `prebuild` 依赖 PowerShell，**在 macOS 上需绕过**）。
2. 设置里填 **1 个自有 Key**（不要用默认 `memefast`），**验证 `custom` 模板能否对接自有中转**。
3. 导入一份多场景剧本 → 走完「AI 场景校准 / API 校准分镜 / AI 角色校准」→ **人工抽检 3 个镜头的 `durationReason` 与视频提示词是否真含时间线/表演/运镜/音频四要素**（这是它宣称的质量门）。
4. 进 S级板块，造一个超限场景（>9 图）→ **验证 `SEEDANCE_LIMITS` 是否真的拦截并给出 warning**。
5. 生成若干镜头 → 进「导出」→ **确认导出产物结构（已知面向外部剪辑软件，需确认打包内容是否可直接进 NLE）**；再进「素材/简单时间线」→ **确认界面内的编排与预览深度是否满足「不换工具就能出片」**。
6. 创建一个新项目并切换 → **验证项目数据隔离与 `_p/{projectId}/` 目录结构**；再做一次「数据目录搬迁」验证 `storage-move-data`。

### C.2 个人使用 + 本地部署专项（对应 §15）

**影策本地单机**

1. **确认「轻量」假设**：`docker compose -f docker-compose.local.yml up -d --build` 后 `docker compose ps` 应**只有 backend + web 两个容器**，无 Postgres、无 Redis；数据落在 `backend-data` volume。
2. **确认 ffmpeg 缺口**：不额外装 ffmpeg，直接提交一次时间线「渲染成片（服务端）」→ 应报 `渲染依赖未安装（需要 ffmpeg，可通过 CANVAS_FFMPEG_PATH 指定）`。然后在容器内装 ffmpeg（或改镜像/挂载二进制），**重跑确认渲染成功**。
3. **确认浏览器端兜底**：服务端 ffmpeg 仍缺失时，点「本地导出」→ **确认 ffmpeg.wasm 路径能直接产出 mp4**，并留意大素材是否因浏览器内存失败、字幕是否因缺 libass 滤镜被跳过。
4. **确认字幕本地化**：`brew install whisper-cpp` + 下载 `ggml-base.bin` → `scripts/start-whisper-local.sh` → 后端注入 `CANVAS_WHISPER_BASE_URL=http://127.0.0.1:8082` → 转写一个中文 mp4，**确认分段入库且过程中无外部网络请求**（隐私承诺核对）。
5. **确认本地模型可行**：起一个本机 Ollama/vLLM → 先在**未配置白名单**时添加该渠道，**应被拒绝**；再设 `CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS=127.0.0.1` 重启，**应可正常调用**（不要用 `CANVAS_ALLOW_PRIVATE_UPSTREAMS=true`）。
6. **确认绘图引擎**：不配 tldraw key，新建绘图节点**应默认走 Excalidraw 且可编辑**；若画布里存在无 `drawingEngine` 标记的旧绘图节点，**确认其是否可编辑**（预期不可）。
7. **确认环境变量注入方式**：以宿主直跑方式启动，**验证不读 `.env`**，必须每次由 shell 注入；据此决定是否自建启动脚本。

**魔因本地单机**

1. **确认开箱即用程度**：用现成安装包（mac dmg / win NSIS）安装启动，**不配图床**直接用参考图或首帧生成 → **确认失败提示是否清楚指向「图床未配置」**。
2. **确认图床数据出境范围**：配好图床后跑一次带参考图的分镜生成，**确认哪些文件被上传到第三方图床**（这是与影策本地 whisper 的关键隐私差异）。
3. **确认离线边界**：断网后打开已有项目、编辑剧本、导出项目数据 → **哪些功能仍可用**（预期：非生成类可用）。
4. **确认更新链路**：设置里手动检查更新，**确认请求的是 `http://68.64.176.186/moyin/version.json`（明文 HTTP）**，据此评估是否接受该风险。

### C.3 成片质量对照实验（对应 §5.5，本报告唯一未做的那部分）

§5.5 只做了机制层分析。若要真正回答「谁出片更好」，需要一个受控实验。**关键是控制变量：同一剧本、同一模型、同一预算、盲评。**

**设计**

1. **固定输入**：取一段 60–90 秒、含 3 场戏 / 8–12 个镜头、有对白的中文短剧片段作为唯一剧本。
2. **固定模型**：两侧都用**同一个**供应商直连同一模型（推荐可控性高的：`doubao-seedance-1-5-pro` 或 `veo3.1`），图片侧同样统一（如 `gemini-3-pro-image-preview` / `gpt-image-1.5`）。⚠️ 影策默认拒绝私网上游且 Key 存放策略不同，先确保两边走的是**同一个 endpoint**，否则实验无效。
3. **固定预算**：给每侧相同的生成次数配额（例如 40 次图片 + 12 次视频），**允许各自用完**。这一条决定了「返工经济性」是否真的转化为质量优势，必须允许迭代。
4. **产出**：每侧交付一个 60–90 秒 mp4。
   - 魔因侧注意：它不合成，需自行用同一套 NLE 与同一套操作（同一转场/调色预设）把素材拼成 mp4，否则「成片质量」混入了剪辑水平。**更公平的做法是再加一组：只比「单镜素材质量」，不比拼装。**
   - 影策侧注意：它的渲染器会 letterbox 且不混 BGM，**先确认输出规格符合预期**（竖屏题材尤其要注意黑边），必要时用一致的外部 NLE 重拼，保证两侧处在同一装配合格线上。
5. **盲评**：至少 5 位目标受众，屏蔽来源，按下面 5 项各打 1–5 分：
   - 角色/场景跨镜一致性
   - 镜头语言合理性（景别/运动/构图是否服务叙事）
   - 剪辑与节奏（含音画匹配、对白口型）
   - 画面质感
   - 「可直接发布」程度
6. **记录过程指标**（这些比主观分更硬）：
   - 各自实际消耗的生成次数与费用
   - **一次通过率**（生成后未被废弃的比例）—— 验证魔因的前置质量门是否真的降低废片率
   - **单镜返工成本**（重做一个镜头要牵连重做几个镜头）—— 验证影策的迭代经济性
   - 达到可接受水平所需的墙钟时间

**可预期的结果方向**（据机制推断，供对照）：魔因在「一次通过率 / 一致性 / 音画匹配」上领先；影策在「迭代轮数 / 单镜返工成本 / 自动成片完成度」上领先；「画面质感」大概率打平，除非模型选择被某一方的接入限制卡住。

**⚠️ 一个会污染实验的坑**：魔因默认走 `memefast` 中转、影策多数插件也能走同一中转，但两边的**参数默认值与 prompt 模板不同**。实验必须显式对齐参数（分辨率、时长、参考图数量与顺序），并**保留双方的提示词全文**，否则无法区分「质量差距来自提示词工程」还是「来自模型参数」。

---

*报告生成时间：2026-10-08。所有代码引用基于上述受检提交；如上游有更新，相关结论需重新取证。*
