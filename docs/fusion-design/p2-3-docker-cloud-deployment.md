# P2-3 Docker 与云部署

状态：暂缓，架构级。

真实 Moyin 改造触点：Electron 主进程文件存储、媒体根目录、task-poller、供应商网络访问和构建发布配置。云化前必须决定媒体对象存储、异步 worker、队列、GPU/视频生成位置、日志监控、备份恢复和成本模型。当前 extraResources + 本地文件足够，不能只复制 Dockerfile。

