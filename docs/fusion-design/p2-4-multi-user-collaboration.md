# P2-4 多用户协作

状态：暂缓，架构级。

真实 Moyin 改造触点：script/director/timeline stores 的单机 Zustand 写入、Shot/Artifact version、审批记录和共享素材。未来需要服务端权威版本、权限、冲突合并、锁/操作日志和离线同步；P0 的 sourceHash/approval 只能作为基础，不能直接宣称支持协作。当前不改 UI 为协作模式。

