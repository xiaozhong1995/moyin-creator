# P2-2 JWT 登录与身份认证

状态：暂缓，架构级。

真实 Moyin 改造触点：api-config-store 的密钥归属、project-store 的 owner、task/artifact 审计以及所有 write tools。未来还需 token 生命周期、刷新、设备绑定、项目权限和本地密钥迁移。只有后端边界和多用户需求成立后设计；当前单用户本地应用不引入登录流程。

