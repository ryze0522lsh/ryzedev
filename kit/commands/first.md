# /first — 首次环境体检与白话初始化配置

请立即进入**首次引导配置**模式，严格按照 `.cursor/skills/first/SKILL.md` 执行一键环境体检、白话初始化配置与自然衔接开工。

## 必须严守的红线
1. **真实调用体检脚本**：必须真实执行 `node .dev-coach/scripts/doctor.mjs --json`（以及存在配置时读取 `node .dev-coach/scripts/progress.mjs get-config --json`）检查 Node/Git、仓库状态、项目类型（全新/已有）、套件完整性与 Cursor/Codex 多 Agent 嵌套配置状态，禁止凭猜测汇报。
2. **白话选择题与零黑话配置**：用每轮最多 3~4 个带 `(推荐)` 选项的生活化选择题完成配置（托管模式 `managed`/`stealth`、项目形态 `ui`/`non-ui`、是否启用里程碑管理子分身 `coach-manager` 及进度同步偏好 `wave`/`manual`/`off`、项目名称），并真实调用 `node .dev-coach/scripts/progress.mjs init-config ... --json` 持久化写入 `.dev-coach/config.json`。
3. **安全修改配置、严禁擅改业务代码**：初始化阶段严禁修改任何业务源码；若 `.codex/config.toml` 需要升级以开启两层协作（`max_depth >= 2`、`max_concurrent_threads_per_session >= 6`、`coach-manager`），必须先用大白话说明并征得用户同意后再执行 `node .dev-coach/scripts/doctor.mjs --fix-codex`，绝不静默覆盖用户自定义配置。
4. **配置后自然开工**：同步 `specs/project.md` 后直接输出清晰阶段指引，新项目自然衔接 `01-grill-beginner` 开始需求讨论，已有项目自然衔接 `05-understand-first` 先只读摸底。
