# 导演分镜输入 → ComfyUI AniFlow 多图工作流设计

## 1. 文档信息

| 项目 | 内容 |
| --- | --- |
| 文档状态 | 已确认，待实现 |
| 适用范围 | 导演分镜视频生成、ComfyUI/AniFlow 工作流接入 |
| 目标 | 将导演分镜的主图、首帧、尾帧、场景、位置、角色参考完整注入 ComfyUI workflow |
| 关联文档 | PROJECT_DESIGN.md、ANIFLOW_CAPABILITY_MIGRATION_PLAN.md、ANIFLOW_MIGRATION_TASKS.md |

## 2. 背景与现状

当前项目存在两套视频生成路径：

1. 原有云端视频 API：主要支持首帧、尾帧和提示词，输入格式由供应商决定。
2. AniFlow/ComfyUI：通过 workflow 节点接收结构化多图输入，可分别注入主图、首帧、尾帧、场景参考、位置参考和角色参考。

当前迁移已经完成：

- WorkflowTemplate 和 binding 定义；
- ComfyUI workflow builder；
- Electron ComfyUI IPC；
- 图片上传、任务提交、状态查询和输出下载；
- render-job-store；
- 导演分镜中的角色、场景和首尾帧数据。

但调用链尚未闭合。当前 ComfyUI 调用主要传递：

~~~text
mainImageFilename
endFrameFilename
durationSeconds
prompt
~~~

尚未完整传递：

~~~text
startFrameFilename
sceneReferenceFilenames
locationReferenceFilenames
characterReferenceFilenames
~~~

因此当前问题不是 workflow 不支持多图，而是导演输入组装、资源解析上传、workflow 注入和结果回写尚未形成完整闭环。

## 3. 目标与非目标

### 3.1 目标

- 从一个 SplitScene 组装完整导演渲染输入；
- 支持主图、首帧、尾帧、场景、位置、角色六类输入；
- 每类参考图有明确上限：main/start/end/scene/location 各 1 张，角色最多 4 个并合成为 1 张网格图；
- 支持 data URL、local-image、file URL、绝对路径、HTTP URL 和 ComfyUI 文件名；
- 将图片上传为 ComfyUI 服务端文件名；
- 根据 workflow binding 注入对应节点；
- 支持必填项、可选项和 fallback；
- 输出统一回写 DirectorStore、MediaStore 和 TimelineProjectStore；
- 保留原有云端生成链路，允许按后端选择；
- 支持任务去重、取消、重试和应用重启后对账；
- 支持 AI 预填、低置信度人工确认、高置信度批量接受，以及输入变化后的 stale 失效；
- 保留旧视频和历史素材版本，防止旧任务覆盖当前分镜；
- 在 UI 显示输入来源、fallback 和 workflow capability。

### 3.2 非目标

- 不复制完整 AniFlow App 或 Tauri 应用壳；
- 不要求所有云端供应商支持六类图片；
- 不将多个分镜合并为一个 ComfyUI 任务；
- 不在 ComfyUI workflow 内完成最终多镜头剪辑、字幕、音频和转场；
- 不在第一阶段重写所有原有云端供应商协议。

## 4. 总体架构

~~~mermaid
flowchart TD
    A[导演 SplitScene] --> B[DirectorRenderInputBuilder]
    B --> C[DirectorRenderRequest]
    C --> D{后端选择}
    D -->|provider_api| E[原有云端视频生成]
    D -->|comfyui| F[ComfyUI Adapter]
    F --> G[输入资源解析]
    G --> H[上传缓存]
    H --> I[Workflow Binding 注入]
    I --> J[Electron ComfyUI IPC]
    J --> K[ComfyUI Prompt API]
    K --> L[GenerationJob]
    L --> M[轮询与任务对账]
    M --> N[OutputAssetImporter]
    N --> O[MediaStore]
    N --> P[DirectorStore]
    N --> Q[TimelineProjectStore]
~~~

核心原则：

> 导演层表达“这个分镜需要哪些输入”；后端适配层负责将输入转换成云端 API 或 ComfyUI 所需格式。

导演组件不直接操作 window.renderAPI、不直接上传图片、不直接修改 workflow JSON。

## 5. 统一领域输入模型

建议新增：

~~~text
src/lib/render/director-render-input.ts
~~~

~~~ts
export type DirectorImageRole =
  | 'main'
  | 'start_frame'
  | 'end_frame'
  | 'scene'
  | 'location'
  | 'character_reference';

export interface DirectorImageInput {
  role: DirectorImageRole;
  uri: string;
  sourceId?: string;
  label?: string;
  required?: boolean;
  source?: 'explicit' | 'previous_shot' | 'manual' | 'fallback' | 'missing';
  sourceVersion?: string;
  fallback?: boolean;
}

export interface DirectorRenderInputs {
  main?: DirectorImageInput;
  startFrame?: DirectorImageInput;
  endFrame?: DirectorImageInput;
  sceneReferences: DirectorImageInput[];
  locationReferences: DirectorImageInput[];
  characterReferences: DirectorImageInput[];
}

export interface DirectorRenderRequest {
  projectId: string;
  sceneId: number;
  backend: 'provider_api' | 'comfyui';
  workflowId?: string;
  instanceUrl?: string;
  prompt: string;
  negativePrompt?: string;
  durationSeconds: number;
  aspectRatio?: string;
  inputs: DirectorRenderInputs;
  parameters?: Record<string, unknown>;
}

export interface ContinuitySuggestion {
  mode: 'independent' | 'shared_boundary';
  confidence: number;
  reason: string;
}

export type ReviewStatus =
  | 'pending'
  | 'auto_accepted'
  | 'manually_confirmed'
  | 'manually_overridden'
  | 'stale';

export interface CharacterReferenceSelection {
  selectedCharacterIds: string[];
  candidates: Array<{
    characterId: string;
    rank: number;
    reason: string;
  }>;
  confidence: number;
  reviewStatus: ReviewStatus;
}

export interface WorkflowSelection {
  recommendedWorkflowId: string;
  selectedWorkflowId: string;
  selectionReason: string;
  manuallyOverridden: boolean;
  status: 'ready' | 'stale';
}
~~~

数组字段统一使用数组形式，即使当前 workflow 只有一个槽位，便于未来扩展多角色和多场景参考。

SplitScene 至少需要持久化以下导演审核与任务治理字段：

~~~ts
continuityMode: 'independent' | 'shared_boundary';
continuitySuggestion?: ContinuitySuggestion;
continuityReviewStatus: ReviewStatus;
characterReferenceSelection?: CharacterReferenceSelection;
excludedCharacterReferenceIds?: string[];
workflowSelection?: WorkflowSelection;
renderInputFingerprint?: string;
activeRenderJobId?: string;
startFrameSource?: 'main' | 'previous_shot' | 'manual';
startFrameSourceAssetId?: string;
startFrameSourceVersion?: string;
~~~

人工替代首帧允许使用临时 URL 或未归档素材，但必须进入当前提交 fingerprint；应用重启后若 URI 已失效，预检将其标记为 `missing` 并阻止提交。人工替代首帧会解除对上游尾帧的依赖；清除人工首帧后才恢复该依赖。

## 6. SplitScene 输入映射

| 统一角色 | 当前数据来源 | 第一阶段规则 |
| --- | --- | --- |
| main | scene.imageDataUrl、scene.imageHttpUrl | 必须存在；优先使用可持久化的本地引用 |
| start_frame | 连续性审核结果、上一镜尾帧或人工替代首帧 | `shared_boundary` 使用上一镜最近一次可用的已归档尾帧；无可用尾帧时等待或使用人工首帧。`independent` 使用当前 `main` |
| end_frame | scene.endFrameImageUrl、scene.endFrameHttpUrl | needsEndFrame 为 true 时使用 |
| scene | scene.sceneReferenceImage | 当前分镜关联场景参考图 |
| location | 已明确匹配的 viewpoint variant/sub-view referenceImage | 只有明确的位置/视角参考图才注入；缺失时不回退 |
| character_reference | 角色库基础图或选中变体图 | 按 characterIds 和 characterVariationMap 解析 |

`main` 是当前分镜的主要构图、人物姿态和画面内容，不是角色定义或物品参考图。`scene` 是父场景普通参考图；`location` 只表示已明确匹配的 viewpoint variant/sub-view 参考图。二者不互相回退，也不将 `main` 冒充为参考图。

当前 SplitScene 可从场景库的 viewpoint/sub-view 信息解析位置参考；父场景普通 `referenceImage` 只能作为 `scene`。若无法明确区分位置语义，则不注入 `location`。

### 6.1 首帧连续性规则

~~~mermaid
flowchart LR
    A[审核后的 continuityMode] --> B{shared_boundary?}
    B -->|是| C{上一镜有可用已归档尾帧?}
    C -->|是| D[使用最近可用历史版本尾帧]
    C -->|否| E{人工提供替代首帧?}
    E -->|是| F[使用人工首帧并解除上游依赖]
    E -->|否| G[标记 stale，阻止提交]
    B -->|否| H[使用当前 main]
~~~

解析器应返回来源说明：

~~~ts
export interface InputResolutionNote {
  role: DirectorImageRole;
  source: 'explicit' | 'previous_shot' | 'manual' | 'fallback' | 'missing';
  sourceId?: string;
  message: string;
  sourceVersion?: string;
}
~~~

示例：

~~~text
首帧：使用上一镜尾帧
位置参考：缺失，不注入位置槽位
角色参考：角色 A 使用基础视图，角色 B 使用服装变体图
~~~

连续性审核：AI 预填 `independent` 或 `shared_boundary`，同时保存理由和置信度。置信度 `< 0.8` 时必须人工确认；置信度 `>= 0.8` 时允许批量接受并记录 `auto_accepted`。人工认为 AI 结果正确但不修改时记录 `manually_confirmed`；人工修改时记录 `manually_overridden`。渲染始终使用审核后的最终值。

角色不超过 4 个时全部作为候选，不需要 AI 筛选；超过 4 个时 AI 选择最多 4 个并保存候选、排序、理由和置信度，沿用同一审核规则。用户在当前分镜中手动删除角色参考时，只记录人工排除项，不删除角色库原图，也不会在后续自动预填中重新加入，除非用户恢复该排除项。

## 7. 资源解析和上传

### 7.1 URI 处理

所有图片在进入 ComfyUI 前经过统一解析：

~~~text
data:image/*  -> 持久化到项目媒体目录 -> 上传
local-image:// -> 解析本地路径 -> 上传
file:// -> 解析本地路径 -> 上传
绝对路径 -> 校验文件 -> 上传
http(s):// -> 下载到本地或上传
裸 Comfy 文件名 -> 视为已上传文件名，直接使用
~~~

第一阶段默认不把 HTTP URL 直接写入 ComfyUI 的 LoadImage 节点。ComfyUI 的 LoadImage 通常读取服务端 input 目录，浏览器可访问 URL 不代表 ComfyUI 服务端可访问。

推荐流程：

~~~text
导演 URI
  -> 本地解析/下载
  -> /upload/image
  -> ComfyUI 返回 filename
  -> workflow 注入 filename
~~~

### 7.2 上传缓存

缓存键：

~~~text
instanceUrl + assetDedupKey(uri) + contentHash
~~~

如果暂时无法计算 content hash，至少使用文件路径、sizeBytes 和 modifiedTime。

缓存失效条件：

- 文件不存在；
- 文件大小或修改时间变化；
- ComfyUI 实例地址变化；
- 用户主动清理；
- 服务端文件失效。

上传并发默认限制为 4。

## 8. Workflow Binding 设计

当前 LTX-2.3 AniFlow workflow 的目标槽位：

~~~text
101 -> main
102 -> start_frame
103 -> end_frame
104 -> scene
105 -> location
106 -> character_reference
71  -> motion prompt
136 -> duration
37  -> seed
~~~

业务代码不硬编码节点 ID，始终通过 binding 文件获取。

### 8.1 多槽位策略

~~~text
输入数组 -> 按 binding 顺序填充
输入多于槽位 -> 截断并产生 warning（角色选择必须先经过审核）
输入少于槽位 -> 不使用语义不同的图片补齐；按 workflow 能力和 required 规则决定跳过或阻止提交
必填槽位无输入 -> preflight 失败
~~~

建议 builder 返回：

~~~ts
export interface WorkflowInputReport {
  injected: Array<{ field: string; nodeId: string; filename: string }>;
  fallback: Array<{ field: string; from: string; to: string }>;
  skipped: Array<{ field: string; reason: string }>;
  warnings: string[];
  errors: string[];
}
~~~

不能静默丢弃用户选择的参考图。

### 8.2 Fallback 规则

~~~text
非连续镜头 start_frame -> 当前 main，并标记 fallback（仍选择支持 start_frame + main 的 workflow）
连续镜头 start_frame -> 上一镜最近一次可用的已归档尾帧
连续镜头无可用上游尾帧 -> 等待上游，或使用人工替代首帧；不自动回退 main
scene/location/character_reference -> 不跨语义 fallback
needsEndFrame=false -> 完全不注入 end_frame
needsEndFrame=true 且尾帧缺失 -> 阻止提交
~~~

当 `needsEndFrame=true` 时，workflow 必须支持 `end_frame`，且尾帧存在；任一条件不满足都阻止提交，不自动切换 workflow，也不丢弃尾帧。

输入数量上限：`main` 1 张、`start_frame` 1 张、`end_frame` 1 张、`scene` 1 张、`location` 1 张、角色最多 4 张。4 张角色图先合成为一张带角色名/编号的 2×2 网格图，网格图需要持久化到 MediaStore，并记录原始 characterId、源图片 ID 和生成时间；角色选择或源图变化后生成新版本。

## 9. ComfyUI Adapter 改造

### 9.1 参数约定

当前适配器使用 mainImageFilename 等内部文件名。新调用链应优先传 URI，由 Adapter 负责上传和生成 filename：

~~~ts
parameters: {
  instanceUrl: string;
  mainImageUri?: string;
  startFrameUri?: string;
  endFrameUri?: string;
  characterReferenceUris?: string[];
  sceneReferenceUris?: string[];
  locationReferenceUris?: string[];
  durationSeconds?: number;
  seed?: number;
  inputResolutionNotes?: InputResolutionNote[];
}
~~~

过渡期兼容旧字段：

~~~text
mainImageFilename -> 作为已上传 filename 兼容
endFrameFilename -> 作为已上传 filename 兼容
~~~

新代码不得把 filename 当成导演领域输入。

适配器必须传递并处理 `startFrameUri`、`sceneReferenceUris`、`locationReferenceUris` 和 `characterReferenceUris`，不能只传主图和尾帧。角色网格图以一个 `character_reference` 文件名注入。

### 9.2 提交顺序

~~~mermaid
sequenceDiagram
    participant D as DirectorInputBuilder
    participant S as RenderService
    participant A as ComfyUIAdapter
    participant U as ComfyUI Upload
    participant W as WorkflowBuilder
    participant C as ComfyUI Prompt

    D->>S: DirectorRenderRequest
    S->>A: RenderRequest
    A->>A: workflow/input preflight
    A->>U: 并行上传六类图片
    U-->>A: server filenames
    A->>W: filenames + prompt + duration + seed
    W-->>A: workflow JSON + report
    A->>C: submit prompt
    C-->>A: promptId
    A-->>S: remoteTaskId
~~~

## 10. 导演业务接入

建议新增：

~~~text
src/lib/render/director-render-input-builder.ts
src/lib/render/director-render-service.ts
~~~

### 10.1 Input Builder 职责

1. 读取当前项目和 SplitScene；
2. 解析主图、首帧、尾帧；
3. 解析场景和位置参考；
4. 解析角色基础图和变体图；
5. 去重、限制槽位并记录 fallback；
6. 返回纯数据输入和解析报告；
7. 不发起网络请求，不直接修改 Store。

### 10.2 Director Render Service 职责

- 校验导演请求；
- 创建 GenerationJob；
- 按后端分发；
- 轮询任务；
- 下载输出；
- 调用统一结果回写器；
- 处理取消、失败和重试。

原有 SplitScenes 只负责用户交互和状态展示。

### 10.3 后端选择

导演面板增加：

~~~text
视频生成后端
  - 云端视频 API
  - ComfyUI / AniFlow
~~~

两者共享分镜 prompt、时长、画幅、输入业务来源、任务状态、输出回写、素材库和时间线消费。

两者不强行共享 HTTP 请求体、图片数量限制、供应商参数和 ComfyUI 节点 ID。

workflow 选择规则：系统根据连续性和实际存在的参考图能力自动推荐最匹配 workflow；同时存在场景和位置参考时优先选择支持两者的 Union Control workflow。非连续镜头即使 `start_frame` 使用当前 `main`，仍选择“首帧 + 主图” workflow。缺少可选参考时选择不包含该能力的最小匹配 workflow。没有 workflow 同时支持全部必要输入时阻止提交。

用户手动选择的 workflow 优先，不自动切换。若当前输入包含该 workflow 不支持的参考图，预检失败并阻止提交；只有用户明确删除对应分镜输入后才按新输入重新预检。每个 `*.api.json` 必须和同名同版本 binding 成对加载，并校验 workflow ID/version、节点、输入槽和输出映射；不匹配时禁止提交，不套用其他 binding。

`workflowSelection` 需要持久化推荐值、最终选择、选择理由、手动覆盖标记和 `ready/stale` 状态。输入或参数变化后，以提交依据的 fingerprint 与当前 fingerprint 比较并执行预检；影响实际渲染内容的输入、审核结果、prompt、时长、画幅、seed、workflow 或 ComfyUI 实例变化时至少令 workflow 选择 stale。标题、备注、标签等展示字段变化不令其 stale。

## 11. 结果回写

### 11.1 输出闭环

~~~text
ComfyUI succeeded
  -> 查询 outputs
  -> 下载到项目媒体目录
  -> 按 binding 输出映射归档所有声明输出
  -> 写入 MediaStore（sourceJobId + sourceOutputName 幂等）
  -> 得到 videoMediaId
  -> 仅当前 activeRenderJobId 才更新 DirectorStore
  -> Timeline 引用真实媒体
~~~

### 11.2 DirectorStore

成功至少写入：

~~~ts
updateSplitSceneVideo(sceneId, {
  videoStatus: 'completed',
  videoProgress: 100,
  videoUrl: asset.localUri,
  videoMediaId,
  videoError: null,
});
~~~

失败写入：

~~~ts
updateSplitSceneVideo(sceneId, {
  videoStatus: 'failed',
  videoProgress: 0,
  videoError: normalizedMessage,
});
~~~

### 11.3 MediaStore

ComfyUI 输出不能只保存在 render-job-store。binding 明确声明的所有输出都进入素材库；未声明或无法识别的额外文件只保留在任务日志中。视频 workflow 必须且只能声明一个 `video_result` 输出；缺失该输出时归档失败，不回写分镜。

需要进入现有素材库：

~~~ts
const mediaId = addMediaFromUrl({
  url: asset.localUri,
  name: '分镜视频 - ComfyUI',
  type: 'video',
  source: 'ai-video',
  duration,
  projectId,
  folderId: getOrCreateCategoryFolder('ai-video'),
});
~~~

随后把 mediaId 写回 videoMediaId。

归档接口必须可 `await`，只有下载和 MediaStore 写入完成后才允许回写 `videoMediaId`。写入失败时显示“渲染成功但素材归档失败”，保留原有视频和时间线引用。`MediaFile` 增加 `sourceJobId` 和 `sourceOutputName`，二者作为归档幂等键。

### 11.4 时间线

时间线优先使用：

~~~text
scene.videoMediaId -> MediaStore.mediaFiles[id].url
~~~

scene.videoUrl 只作为兼容回退。禁止继续使用临时 director-video-* ID。

重新渲染成功后覆盖分镜当前 `videoUrl/videoMediaId`，旧视频继续保留在 MediaStore 作为历史版本。失败或归档失败时保留原引用。只有最新有效任务可以覆盖当前分镜；旧任务晚完成时只能进入历史素材。

## 12. 任务状态和恢复

状态：

~~~text
queued -> uploading -> submitted -> running -> succeeded -> downloading -> importing -> imported
~~~

失败分支：

~~~text
uploading -> failed
submitted -> unknown
running -> failed / unknown
downloading/importing -> archive_failed
~~~

`imported` 才表示完整成功。`archive_failed` 表示远端已成功但下载或入库失败，允许仅重试下载/归档，也允许重新提交新的 ComfyUI 任务；新任务成为 `activeRenderJobId`。旧任务的归档重试即使成功，也只进入历史素材，不得回写当前分镜。

`queued/uploading/submitted/running/unknown` 均视为未结束，上一个任务未结束时禁止重复提交。`unknown` 不自动重提，但允许人工确认：确认远端已完成则继续下载、入库和回写；确认失败/取消则结束任务并允许重新生成。已结束任务即使输入完全相同，也允许重新生成，不做永久去重。

应用启动或渲染中心手动操作时，对 submitted、running、unknown 任务进行对账；发现远端完成必须自动继续下载、入库和回写，不只将 job 标记为 succeeded。对账还必须恢复 `downloading/importing/archive_failed` 的可重试归档流程；unknown 不自动重复提交。

`GenerationJob` 持久化远端输出清单：远端文件名、路径/查看地址、类型、binding 输出槽、输出角色和版本信息，以支持重启后的仅归档重试。每个分镜持久化 `activeRenderJobId`，用于禁止活动期间重复提交和防止旧任务覆盖。

以下操作必须幂等：

- 任务输出下载；
- 媒体写入；
- DirectorStore 回写；
- 应用重启后对账；
- 用户点击重试。

使用 `sourceJobId + sourceOutputName` 作为输出归档幂等键。任务级“重复提交”只用于阻止同一分镜存在未结束活动任务；任务结束后，即使输入完全相同，也允许重新生成。

## 13. UI 设计

### 13.1 分镜卡片

增加：

- 后端选择；
- workflow 选择；
- 输入摘要；
- ComfyUI 提交按钮；
- 任务进度和 `queued/uploading/submitted/running/unknown/succeeded/downloading/importing/archive_failed/imported` 状态；
- 取消和重试；
- 查看任务详情。

输入摘要示例：

~~~text
主图       已提供
首帧       上一镜尾帧
尾帧       已提供
场景参考   已提供
位置参考   缺失，不注入
角色参考   2 张
~~~

### 13.2 提交前预检

~~~text
✓ 主图
✓ 首帧
✓ 尾帧
✓ 场景参考
⚠ 位置参考缺失，不注入位置槽位
✓ 角色参考 2 张
✓ workflow 支持当前输入
~~~

必填项缺失阻止提交；不支持当前实际输入的手动 workflow 阻止提交。可选参考缺失时跳过对应槽位并提示，不使用其他语义图片替代。

预检会展示每类输入的实际来源、来源版本、fallback、人工排除项和 workflow capability。连续性和角色筛选的低置信度结果必须人工确认；高置信度可批量接受。人工确认但不修改也记录审核状态。

连续镜头依赖：上一镜正在重新生成时，向后的所有连续依赖镜头标记 `stale` 并禁止提交，独立镜头不受影响。上游失败或归档失败且没有已归档可读取尾帧时，下游继续阻止提交；若历史版本存在已归档视频和可读取尾帧，则自动使用最近一次可用版本并记录来源版本。下游已经提交时锁定提交时的尾帧继续完成，完成后若上游产生新尾帧则标记下游 stale。人工提供替代首帧后解除上游依赖；临时 URL 需纳入 fingerprint，重启失效则标记 missing 并阻止提交。

### 13.3 渲染中心

渲染中心负责任务治理：

- ComfyUI 实例地址；
- 健康检查；
- workflow 模板和 capability；
- 任务队列；
- 输入/输出详情；
- 失败重试；
- 任务对账。

导演页面负责业务操作，二者共享 render-job-store。

## 14. 任务拆分与依赖

~~~mermaid
flowchart TD
    T21[T21 统一导演多图输入协议]
    T22[T22 SplitScene 输入解析器]
    T23[T23 ComfyUI 多图上传缓存]
    T24[T24 Workflow 多槽位注入预检]
    T25[T25 ComfyUI Adapter 多图接入]
    T26[T26 导演后端选择与提交]
    T27[T27 输出回写 Media Director]
    T28[T28 时间线真实素材 ID]
    T29[T29 任务对账恢复]
    T30[T30 UI 预检与输入摘要]
    T31[T31 集成测试与打包]

    T21 --> T22
    T21 --> T23
    T21 --> T24
    T22 --> T25
    T23 --> T25
    T24 --> T25
    T25 --> T26
    T25 --> T27
    T27 --> T28
    T26 --> T29
    T22 --> T30
    T24 --> T30
    T27 --> T31
    T28 --> T31
    T29 --> T31
    T30 --> T31
~~~

### T21：统一导演多图输入协议

范围：src/lib/render/director-render-input.ts、src/lib/render/providers/provider-adapter.ts。

验收：类型可表达六类图片、数组、来源和 fallback；不破坏现有 RenderRequest。

### T22：SplitScene 输入解析器

新增：src/lib/render/director-render-input-builder.ts。

依赖：T21。

验收：固定 SplitScene、角色库和场景库快照能得到稳定可测试的输入和报告。

### T23：ComfyUI 多图上传和缓存

范围：src/lib/render/providers/comfyui-adapter.ts、electron/comfy-client.ts、src/lib/render/comfy-upload-cache.ts。

依赖：T21。

验收：六类输入可以解析、上传或复用；同一任务内同一图片不重复上传。

### T24：Workflow 多槽位注入和预检

范围：src/lib/render/comfy-workflow-builder.ts、src/lib/render/workflow-template.ts。

依赖：T21。

验收：注入、fallback、截断、必填校验和 warning 有单元测试。

### T25：ComfyUI Adapter 多图接入

范围：src/lib/render/providers/comfyui-adapter.ts、src/hooks/use-comfyui-shot-render.ts、src/hooks/use-comfyui-sgroup-render.ts。

依赖：T22、T23、T24。

验收：单镜头和 S 级任务都能传递六类图片。

### T26：导演后端选择和提交

范围：src/components/panels/director/split-scenes.tsx、src/components/panels/director/split-scene-card.tsx、src/components/panels/director/index.tsx。

依赖：T25。

验收：按分镜选择云端或 ComfyUI；原云端链路回归正常。

### T27：输出统一回写

范围：src/lib/render/director-render-service.ts、src/hooks/use-comfyui-shot-render.ts、src/stores/director-store.ts、src/stores/media-store.ts。

依赖：T25。

验收：ComfyUI 输出进入素材库并写回 videoUrl/videoMediaId，导演页面可播放。

### T28：时间线真实素材 ID

范围：src/components/panels/timeline/index.tsx、src/stores/timeline-project-store.ts、src/lib/timeline/timeline-builder.ts。

依赖：T27。

验收：时间线使用真实素材记录，不再使用临时 ID。

### T29：任务对账恢复

范围：src/App.tsx、src/lib/render/task-reconciliation.ts、src/components/panels/render-center/index.tsx。

依赖：T25、T27。

验收：应用重启后可发现并对账任务；unknown 不自动重复提交。

### T30：UI 预检和输入摘要

范围：src/components/panels/render-center/index.tsx、src/components/panels/director/split-scene-card.tsx。

依赖：T22、T24。

验收：提交前展示每类输入的来源、fallback 和 workflow capability。

### T31：集成测试和打包验收

依赖：T26-T30。

验收：

- URI、fallback、binding、去重单元测试；
- mock ComfyUI 覆盖上传、提交、轮询、下载；
- 原云端视频生成回归；
- npx tsc --noEmit 通过；
- npx electron-vite build 通过；
- 生产包包含 workflow JSON 和新 UI 入口。

## 15. 测试设计

### 15.1 输入解析

至少覆盖：

1. 六类输入全部存在；
2. 非连续镜头使用 main 作为 start_frame 并标记 fallback；
3. 连续镜头使用上一镜最近一次可用的已归档尾帧；无可用尾帧时阻止提交，人工首帧可解除依赖；
4. needsEndFrame=false 时完全不注入尾帧；needsEndFrame=true 缺尾帧时阻止提交；
5. 角色变体图优先于基础图；角色不超过 4 个时全部保留；
6. 位置图只来自明确 viewpoint variant/sub-view，缺少时不回退场景图；
7. 角色网格图持久化并在角色选择/源图变化后生成新版本；
8. workflow 槽位不足产生 warning，跨语义 fallback 被禁止；
9. 主图缺失阻止提交；
10. 临时人工首帧纳入 fingerprint，重启失效后标记 missing；
11. data URL、local-image 和 HTTP URI 解析。

### 15.2 Workflow Builder

断言：

~~~text
101.image = main filename
102.image = start filename
103.image = end filename
104.image = scene filename
105.image = location filename
106.image = character filename
71.text = motion prompt
136.value = duration
37.noise_seed = seed
~~~

同时断言原始模板没有被修改。

### 15.3 Adapter 集成

使用 mock ComfyUI 服务覆盖：

~~~text
/upload/image
/prompt
/history/{promptId}
/view
/interrupt
~~~

验证上传失败不提交 workflow、服务端 filename 被正确注入、任务状态正确、输出下载和重复回写幂等。

另需验证：只归档 binding 声明输出、每个视频 workflow 恰好一个 `video_result`、归档失败与仅归档重试、`activeRenderJobId` 竞态、旧任务不得覆盖新任务、重启对账闭环。

## 16. 风险和注意事项

### 16.1 ComfyUI 实例可见性

客户端可访问的 HTTP URL 不一定能被远程 ComfyUI 访问。默认上传图片，避免依赖 ComfyUI 的外网访问能力。

### 16.2 角色槽位限制

角色参考最多 4 个角色，并合成为 1 张带角色名/编号的 2×2 网格图。超过 4 个时由 AI 选择，低置信度必须人工确认；不得静默丢弃或把角色参考替换为 main。

### 16.3 角色参考语义

角色库存在基础视图、变体图、服装参考图。第一阶段规定优先使用选中变体主图，其次基础视图；不把同一角色所有图片无序塞入固定槽位。

### 16.4 场景与位置语义

父场景普通 `referenceImage` 只作为 `scene`；已明确匹配 viewpoint variant/sub-view 的 `referenceImage` 才作为 `location`。没有明确位置图时不注入 location，不使用场景图或 main fallback。

### 16.5 云端后端不强行等价

云端供应商不支持的额外参考图不能伪装成统一字段。云端适配器可以使用原生首尾帧、转成提示词上下文，或明确提示不支持；ComfyUI 按 workflow binding 原生处理。

### 16.6 旧链路兼容

第一阶段保留原有 use-video-generation.ts，通过后端选择分流。ComfyUI 稳定后再评估是否进一步抽取公共提交逻辑。

## 17. 验收标准

一个分镜从导演页面提交 ComfyUI 后必须满足：

1. UI 显示六类输入的实际来源和 fallback；
2. 主图、首帧、尾帧、场景、位置、角色图片正确解析；
3. 需要上传的图片上传到指定 ComfyUI 实例；
4. workflow 使用上传后的 filename 注入正确节点；
5. 任务进入任务中心并可查看；
6. 完成后视频下载到当前项目媒体目录；
7. 视频写入素材库并出现在导演页面；
8. videoUrl 和 videoMediaId 正确回写；
9. 时间线引用该视频并可导出；
10. 失败、取消、超时和重启场景可恢复；
11. 原有云端生成流程不受影响；
12. 构建产物包含 workflow 文件和 UI 入口。

## 18. 推荐实施顺序

~~~text
T21 统一协议
  -> T22 输入解析器
  -> T23 上传缓存 + T24 workflow 注入（可并行）
  -> T25 ComfyUI Adapter
  -> T27 结果回写
  -> T26 导演入口
  -> T28 时间线
  -> T29 对账
  -> T30 UI 预检
  -> T31 集成测试和打包
~~~

每个任务开始前检查 git status、前置接口和用户已有改动；每个任务结束后运行任务卡规定的最小验证并记录未完成风险。
