# P2-5 任意 TypeScript 供应商脚本

状态：明确不纳入近期范围。

真实 Moyin 改造触点：feature-router、provider adapters、preload IPC、密钥存储和 task handlers。任意脚本会扩大文件/网络/密钥/进程执行权限；即使引入沙箱也需权限模型、资源限额、审计、签名和升级策略。近期只做 P1 受控适配器和声明式配置，不提供用户脚本执行。

