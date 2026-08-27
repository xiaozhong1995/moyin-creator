# P0-5 Skill 文件化提示词

## 1. 决策

状态：P0 implementation-ready。吸收 Toonflow data/skills 的 Markdown Skill 组织方式；Skill 是不可信提示词配置，不是代码，不得改变工具白名单、协议字段或权限。

## 2. 文件、打包和存储

    skill-templates/
      screenplay_analysis.md
      scene_understanding.md
      scene_beat_planning.md
      shot_planning.md
      video_prompt_writing.md
      quality_review.md
      chapter_event_extraction.md
    src/lib/skills/skill-loader.ts
    src/lib/skills/skill-parser.ts
    src/stores/skill-store.ts
    src/components/settings/skills/

修改 electron-builder.yml:extraResources 增加 skill-templates -> skill-templates。首次启动由 main 进程将模板复制到数据目录 skills/builtin；用户/项目覆盖分别存 skills/user 和 _p/{projectId}/skills。编辑内容用现有 file storage key 持久化，不增加任意路径 IPC。

## 3. 格式与接口

    ---
    id: shot_planning
    version: 1.0.0
    artifactTypes: shot-plan
    language: zh-CN
    updatedAt: 2026-08-26
    ---
    # Role
    ...
    # Output contract
    moyin.story-planning.v1 / shot-plan
    # Rules
    ...
    # Forbidden
    ...
    # Examples

解析器校验 id、semver、artifactTypes、language、正文 <= 64 KB；未知 frontmatter 拒绝。示例 JSON 交给 contracts schema。

    load(id: string, scope: { projectId?: string }, version?: string): Promise<ResolvedSkill>
    list(scope): Promise<SkillSummary[]>
    validate(content: string): Promise<SkillValidationResult>
    resolve(id: string, scope: { projectId?: string }, version?: string): Promise<ResolvedSkill>

ResolvedSkill 必须含 contentHash、source、version。优先级：项目覆盖 > 用户覆盖 > builtin。缺失覆盖回退 builtin，并在 task/artifact 写 skillFallback；旧 Artifact 永远读取其 refs 版本。

## 4. 与 Moyin 原提示词融合

把 full-script-service.ts、shot-calibration-stages.ts 的大段 system prompt 拆为 Skill 正文；代码只保留上下文组装、协议 envelope 和安全约束。先通过现有 callFeatureAPI('script_analysis')，不新增必填 AI 配置；calibration prompt 迁移为 shot_refinement_legacy，手动校准保留。

## 5. UI、错误和测试

设置页显示 id/version/source/enabled、编辑、恢复 builtin、测试输入和 schema 结果；项目绑定保存 skillBindings: Record<string, {version: string; enabled: boolean}>。发布前做 schema example 校验和敏感信息扫描。覆盖优先级、hash、非法 metadata、模板打包路径、旧 Artifact 复现和不可执行性。不做在线市场、远程同步、Skill 脚本、动态工具定义和自动选模型。

