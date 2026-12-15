# /dc-init — 首次环境体检与白话初始化配置

请立即进入**首次引导配置**模式，严格按照 `.cursor/skills/dc-init/SKILL.md` 执行一键环境体检、白话初始化配置（含 AI 工具适配端 `--agents` 与 `dc-` 指令风格选择）与自然衔接开工。

## 必须严守的红线
1. **严禁因已有 `AGENTS.md` 或已初始化而跳过**：无论项目是否已存在 `AGENTS.md` 或 `.dev-coach/config.json` 中已是 `initialized: true`，只要用户输入 `/dc-init` 或 `$dc-init`（注意：Codex 中必须使用 `$dc-init`，不要误用 Codex 内置 `/init`），都必须完整执行体检、配置复核，以及旧项目全盘盘查并重塑 `AGENTS.md` 流程，绝不直接跳过。
2. **真实调用体检脚本**：必须真实执行 `node .dev-coach/scripts/doctor.mjs --json`（以及存在配置时读取 `node .dev-coach/scripts/progress.mjs get-config --json`）检查 Node/Git、仓库状态、项目类型（全新/已有）、套件完整性与 Cursor/Codex 多 Agent 嵌套配置状态，禁止凭猜测汇报。
3. **白话选择题与零黑话配置**：用带 `(推荐)` 选项的生活化选择题完成配置（项目名称、**当前使用的 AI 编程工具 `--agents <codex|cursor|cursor,codex>`**——只保留所选端并清理未用端目录、项目形态 `ui`/`non-ui`、托管模式 `managed`/`stealth`、指令风格 `pinyin`/`en`/`both`、是否启用里程碑管理子分身 `coach-manager` 及进度同步偏好），并真实调用 `node .dev-coach/scripts/progress.mjs init-config ... --agents <codex|cursor|cursor,codex> --command-style <pinyin|en|both> --json` 持久化写入 `.dev-coach/config.json` 并同步清理不需要的一端与切换本地指令文件（若新增了尚未部署的端，随即执行 `node .dev-coach/scripts/update.mjs apply --agents <adapters> --force --json` 补齐）。
4. **安全修改配置、严禁擅改业务代码**：初始化阶段严禁修改任何业务源码；新项目生成/填实 `AGENTS.md` 顶部的 `<!-- project-rules:start -->` 项目自身规则，**接手旧项目时必须先全盘只读盘查整个项目再白话展示草案、备份旧文件并重塑整个 `AGENTS.md`**（`stealth` 隐身模式下改写 `.dev-coach/AGENTS.dev-coach.md`，绝不污染原项目已跟踪 `AGENTS.md`）。若所选端含 `codex` 且 `.codex/config.toml` 需要升级以开启两层协作（`max_depth >= 2`、`max_concurrent_threads_per_session >= 6`、`coach-manager`），必须先用大白话说明并征得用户同意后再执行 `node .dev-coach/scripts/doctor.mjs --fix-codex`，绝不静默覆盖用户自定义配置。
5. **配置后自然开工**：同步 `specs/project.md` 后直接输出清晰阶段指引，新项目自然衔接 `01-grill-beginner` 开始需求讨论，已有项目自然衔接 `05-understand-first` 先只读摸底。
