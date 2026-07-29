# AniFlow 能力迁移 — 许可证清单

> 生成日期：2026-07-29  
> 执行任务：T00 基线与许可

---

## 1. 项目许可

| 项目 | 许可证 |
|---|---|
| moyin-creator | AGPL-3.0-or-later（`package.json` `license` 字段） |
| aniflow | **未在 `package.json` 中声明 `license` 字段，无独立 LICENSE 文件** |
| aniflow Cargo.toml | `license = "MIT"` |

**结论**：AniFlow 的 Rust/前端代码由 `Cargo.toml` 声明为 MIT，但 `package.json` 未显式声明。  
迁移前必须向仓库负责人确认前端代码的许可意图，不能默认为 MIT。

将 MIT 代码并入 AGPL-3.0 项目在法律上通常可行，但需要保留原 MIT 版权声明，并在发行文件或 NOTICE 中注明来源。

---

## 2. 拟迁移代码分类

### 2.1 可直接参考重写（不逐行复制）

| 来源 | 用途 | 迁移方式 |
|---|---|---|
| `src-tauri/src/lib.rs` 中的 ComfyUI HTTP 请求逻辑 | 协议语义和接口参数 | 提取输入/输出协议，在 Electron Main 中重写 TypeScript 实现 |
| `src-tauri/src/lib.rs` 中的 FFmpeg 调用逻辑 | 命令参数结构 | 提取参数构建逻辑，在 Electron Main 中以 Node.js `child_process` 重写 |
| `src-tauri/src/lib.rs` 中的仙宫云 API 调用 | HTTP 接口语义 | 提取 URL 模式和参数，在 Electron Main 中重写 |
| `src/desktop.ts` 中的 Tauri IPC 绑定 | IPC 语义参考 | 提取方法名和 DTO，在 Electron Preload 中重写 |

### 2.2 可直接复制（需保留版权声明）

| 来源 | 内容 | 条件 |
|---|---|---|
| `workflows/*.json` | LTX/ComfyUI API Format 工作流 JSON | 待确认来源（见第 3 节） |
| `src/` 前端业务逻辑 | SRT 解析、字幕校验等纯函数 | 仅在 AniFlow 前端许可确认为 MIT 后可复制 |

### 2.3 禁止直接打包（需另行确认）

| 资源 | 原因 |
|---|---|
| AniFlow `workflows/*.json` 中引用的模型节点 | 工作流引用的模型可能有独立许可证 |
| AniFlow 打包的 FFmpeg 二进制 | FFmpeg 含 LGPL/GPL 组件，需确认编译选项和分发方式 |
| AniFlow `src-tauri` 中的仙宫云镜像引用 | 仙宫云镜像的分发权限未知 |
| LTX 模型权重 | LTX Video 模型有独立的模型许可证，需单独确认 |
| ComfyUI 自定义节点 | 每个节点有独立许可证，不因 AniFlow 声明 MIT 而默认可再分发 |

---

## 3. 工作流 JSON 来源与许可

AniFlow `workflows/` 目录现有 18 个工作流文件：

```
ltx23-aniflow-shot-api.json
ltx23-aniflow-shot-binding.json
ltx23-aniflow-shot-canvas-first-last-main-position.json
ltx23-aniflow-shot-canvas-first-last-main-scene.json
ltx23-aniflow-shot-canvas-first-last-main.json
ltx23-aniflow-shot-canvas-first-last-position.json
ltx23-aniflow-shot-canvas-first-main-position.json
ltx23-aniflow-shot-canvas-first-main.json
ltx23-aniflow-shot-canvas-last-main.json
ltx23-aniflow-shot-canvas-ltx-union-control.json
ltx23-aniflow-shot-canvas-main-scene.json
ltx23-aniflow-shot-canvas-only-first-last.json
ltx23-aniflow-shot-canvas-only-first.json
ltx23-aniflow-shot-canvas-only-last.json
ltx23-aniflow-shot-canvas-only-main-image.json
ltx23-aniflow-shot-canvas-two-guide.json
ltx23-aniflow-shot-canvas.json
ltx23-aniflow-shot-ipadapter-controlnet.json
```

**待确认**：
- 工作流 JSON 文件是否为 AniFlow 原创（MIT）；
- 其中引用的 ComfyUI 节点（如 IPAdapter、ControlNet 相关节点）是否允许在 AGPL 项目中使用；
- LTX Video 相关节点的自定义节点许可证。

**当前结论**：在许可证确认前，工作流 JSON 只允许作为开发参考，不打包进 moyin-creator 发行包。

---

## 4. FFmpeg 分发

AniFlow 使用 `bundled_ffmpeg_path()` 从应用资源目录获取 FFmpeg 二进制：

- Windows：`ffmpeg.exe`
- 其他平台：`ffmpeg`

FFmpeg 构建可能包含 GPL 组件（如 libx264）。迁移方案中计划使用 `ffmpeg-static` npm 包。  
**需要确认** `ffmpeg-static` 使用的编译配置和许可证是否符合发行要求。

---

## 5. 第三方依赖许可

### AniFlow Rust 依赖（关键项）

| 依赖 | 版本 | 许可证 |
|---|---|---|
| tauri | 2.11.3 | MIT/Apache-2.0 |
| keyring | 3.6 | MIT |
| reqwest | 0.12 | MIT/Apache-2.0 |
| serde | 1.0 | MIT/Apache-2.0 |

Rust 依赖不迁移，仅提取接口语义重写。

### 迁移后新增的 npm 依赖（计划）

| 依赖 | 用途 | 许可证 |
|---|---|---|
| `ffmpeg-static` | FFmpeg 二进制分发 | 需要核实 |

---

## 6. 迁移风险清单

| 风险 | 级别 | 说明 |
|---|---|---|
| AniFlow 前端许可证未明确 | 高 | `package.json` 无 `license` 字段，不能默认 MIT |
| 工作流 JSON 内嵌引用的自定义节点许可 | 中 | ComfyUI 生态节点许可各异 |
| LTX 模型权重许可 | 高 | 模型许可证独立于代码许可证 |
| FFmpeg 编码组件许可 | 中 | x264/x265 等编码器有 GPL 约束 |
| 仙宫云镜像分发 | 中 | 暂不纳入首期发行包，规避风险 |

---

## 7. 行动项

- [ ] 向 AniFlow 仓库负责人确认前端代码许可为 MIT
- [ ] 确认 `workflows/*.json` 来源及可再分发权限
- [ ] 调查工作流中使用的 ComfyUI 自定义节点许可
- [ ] 确认 `ffmpeg-static` 许可和分发条件
- [ ] 法务确认将 MIT 代码并入 AGPL-3.0 项目的发行方式
