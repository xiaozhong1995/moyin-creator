# AniFlow 能力迁移 — 基线记录

> 生成日期：2026-07-29  
> 执行任务：T00 基线与许可

---

## 1. 两个项目版本

| 项目 | 名称 | 版本 | 技术栈 |
|---|---|---|---|
| 主项目 | moyin-creator | 0.2.3 | Electron + React + Zustand + electron-vite |
| 来源项目 | aniflow | 0.0.0 | React + Tauri 2 + Rust |

---

## 2. 构建基线

### moyin-creator

构建命令：`npx electron-vite build`

基线构建结果（2026-07-29）：

```
out/preload/index.cjs  3.67 kB
out/renderer/index.html  0.41 kB
out/renderer/assets/ai-worker-CeUBnb-o.js  32.26 kB
out/renderer/assets/index-DMNaroQo.css  159.40 kB
out/renderer/assets/index-KPnLeNgO.js  3,540.32 kB
✓ built in 10.77s
```

注：`npm run build` 会先执行 `prebuild-cleanup.ps1`（PowerShell 脚本），在 macOS 上会失败。
应直接使用 `npx electron-vite build` 验证 TypeScript/Vite 编译。

### aniflow

构建命令：`npm run tauri build`（需要 Rust 工具链，未在本次迁移中执行）

---

## 3. 当前分支

迁移工作在 `codex/aniflow-capability-migration` 分支进行。

---

## 4. moyin-creator 已有能力

以下能力已在 moyin-creator 中实现，迁移时不重复建设：

- Electron 文件存储（`electron/main.ts`）
- 图片和视频本地保存
- `local-image://` 自定义协议
- 多供应商 AI API（多 Provider、多模型、多 API Key）
- 图片/视频异步任务轮询
- 导演分镜首帧、尾帧和视频状态（`director-store`）
- S 级多镜头分组和多模态引用（`sclass-store`）
- 媒体库和基础时间线（`SimpleTimeline`）
- 项目数据迁移、导入导出和缓存清理

---

## 5. AniFlow 拟迁移能力清单

### P0（必须迁移）

| 能力 | 来源文件 | 状态 |
|---|---|---|
| ComfyUI 健康检查 | `src-tauri/src/lib.rs` `comfy_health_check` | 待迁移 |
| ComfyUI 图片上传 | `src-tauri/src/lib.rs` `comfy_upload_image` | 待迁移 |
| ComfyUI workflow 提交 | `src-tauri/src/lib.rs` `comfy_submit_workflow` | 待迁移 |
| ComfyUI 任务状态查询 | `src-tauri/src/lib.rs` `comfy_get_task_status` | 待迁移 |
| ComfyUI 输出下载 | `src-tauri/src/lib.rs` `comfy_download_output` | 待迁移 |
| LTX workflow 模板 JSON | `workflows/*.json` | 待许可确认后迁移 |
| 工作流节点绑定 | `src/` | 待迁移 |
| 统一渲染任务中心 | 需新建 | 新建 |
| 视频本地归档 | 参考 AniFlow 实现 | 待迁移 |

### P1（建议迁移）

| 能力 | 来源 | 状态 |
|---|---|---|
| 音频导入和归档 | `src/` | 待迁移 |
| SRT 解析和字幕校验 | `src/` | 待迁移 |
| 时间线编排服务 | `src/` | 待迁移 |
| FFmpeg 最终导出 | `src-tauri/src/lib.rs` `export_video` | 参考重写 |
| Visual Bible 版本机制 | `src/` | 融合到现有角色系统 |
| 镜头锁定、stale 状态 | `src/` | 待迁移 |

### P2（可选迁移）

| 能力 | 来源 | 状态 |
|---|---|---|
| 仙宫云工作站管理 | `src-tauri/src/lib.rs` `xgc_*` 命令 | 参考重写（可选） |

---

## 6. AniFlow 工作流文件

`/Users/yl/Documents/Codex/2026-07-14/xia/aniflow/workflows/` 共 18 个 JSON 文件：

| 文件名 | 描述 |
|---|---|
| `ltx23-aniflow-shot-api.json` | 基础 API 提交格式 |
| `ltx23-aniflow-shot-binding.json` | 绑定配置示例 |
| `ltx23-aniflow-shot-canvas.json` | 画布基础 |
| `ltx23-aniflow-shot-canvas-first-last-main.json` | 首帧+尾帧+主图 |
| `ltx23-aniflow-shot-canvas-first-last-main-position.json` | 首帧+尾帧+主图+位置参考 |
| `ltx23-aniflow-shot-canvas-first-last-main-scene.json` | 首帧+尾帧+主图+场景参考 |
| `ltx23-aniflow-shot-canvas-first-last-position.json` | 首帧+尾帧+位置参考 |
| `ltx23-aniflow-shot-canvas-first-main.json` | 首帧+主图 |
| `ltx23-aniflow-shot-canvas-first-main-position.json` | 首帧+主图+位置参考 |
| `ltx23-aniflow-shot-canvas-last-main.json` | 尾帧+主图 |
| `ltx23-aniflow-shot-canvas-ltx-union-control.json` | LTX 联合控制 |
| `ltx23-aniflow-shot-canvas-main-scene.json` | 主图+场景参考 |
| `ltx23-aniflow-shot-canvas-only-first-last.json` | 仅首帧+尾帧 |
| `ltx23-aniflow-shot-canvas-only-first.json` | 仅首帧 |
| `ltx23-aniflow-shot-canvas-only-last.json` | 仅尾帧 |
| `ltx23-aniflow-shot-canvas-only-main-image.json` | 仅主图 |
| `ltx23-aniflow-shot-canvas-two-guide.json` | 双参考图 |
| `ltx23-aniflow-shot-ipadapter-controlnet.json` | IPAdapter + ControlNet |

---

## 7. 任务依赖前置检查结论

T00 完成条件已达到：
- [x] 两个项目版本已记录
- [x] moyin-creator 构建基线已验证（`npx electron-vite build` 通过）
- [x] 拟迁移能力来源和文件已列出
- [x] 许可证风险已识别并记录在 ANIFLOW_MIGRATION_LICENSES.md
- [x] 迁移分支 `codex/aniflow-capability-migration` 已创建
- [x] 不可分发资源已标记

T01 可以开始：统一渲染协议不依赖许可证结论，只需要接口设计依据。
