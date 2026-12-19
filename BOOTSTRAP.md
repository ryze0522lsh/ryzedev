# Dev Coach 自动部署指南（Agent 执行手册 · `v2.2.0`）

> 本文件供 **Cursor**、**Codex**、**Antigravity**、**WorkBuddy**、**DeepSeek Harness**、**Hermes**、**Claude Code** 或开放 Agent Skills 宿主在目标项目空间内自动执行部署。请严格按以下步骤顺序执行，不要向用户展示冗余底层细节。

## 执行条件检查

1. 确认当前工作目录为用户的目标项目根目录（可通过 `pwd` / 当前工作区路径确认）。
2. 确认本机已安装 `node`（>= 18）和 `git`。

## 自动部署步骤

> **零门槛直装快捷入口**：如果本机或当前会话已可直接执行套件的 `scripts/install.mjs`（或已全局/npx 挂载 `dev-coach`），也可直接运行一行命令完成拉取、部署、隐身排除与体检（系统临时目录自动清理，不在目标目录留 `.dev-coach-tmp`）：
> ```bash
> node "<REPO_PATH_OR_CLONE>/scripts/install.mjs" --target . --agents codex   # 可选 cursor | codex | antigravity | workbuddy | deepseekharness | hermes | claudecode | agents | windsurfide | clineext | copilotcli | opencodecli 或逗号组合，支持 --mode stealth / --engine-mode global|full / --install-git-hook / --export <outDir> / --no-hub
> ```
> 若尚未下载本仓库，按下方第 1～3 步手动拉取并执行 `bootstrap.mjs`。

### 第 1 步：拉取开发助手仓库到临时目录

```bash
git clone --depth 1 "<REPO_URL>" .dev-coach-tmp
```

> - 若 `.dev-coach-tmp` 已存在，请先删除它再克隆。
> - `<REPO_URL>` 既可以是 GitHub 远程仓库地址，也可以是本地仓库目录路径（例如 Windows 下的 `"d:\开发助手"`；本地路径克隆时 Git 可能会提示 `--depth is ignored in local clones`，属于正常提示，可忽略或去掉 `--depth 1`）。

### 第 2 步：在当前项目空间自动部署（优先按当前宿主传入 `--agents`）

统一配套部署 **开发助手（`dev`）+ 交付测试助手（`qa`）**。**请优先只安装你当前正在使用的工具配置**，避免往项目里塞入不需要的工具目录：

```bash
# 如果你当前在 Codex 中运行（推荐，仅部署 .codex/，不生成 .cursor/）：
node .dev-coach-tmp/scripts/bootstrap.mjs --target . --agents codex

# 如果你当前在 Cursor 中运行（推荐，仅部署 .cursor/，不生成 .codex/）：
node .dev-coach-tmp/scripts/bootstrap.mjs --target . --agents cursor

# 如果你当前在 Claude Code 中运行（推荐，部署 .claude/ 与根目录 CLAUDE.md）：
node .dev-coach-tmp/scripts/bootstrap.mjs --target . --agents claudecode

# 如果目标环境读取开放 Agent Skills 标准（仅部署 .agents/skills/）：
node .dev-coach-tmp/scripts/bootstrap.mjs --target . --agents agents

# 仅当你明确多端都要用，或暂不确定时才组合部署（后续也可在 /dc-init 中随时清理或切换）：
node .dev-coach-tmp/scripts/bootstrap.mjs --target . --agents cursor,codex   # 可按需追加 ,antigravity,workbuddy,deepseekharness,hermes,claudecode,agents,windsurfide,clineext,copilotcli,opencodecli 或 --engine-mode global --install-git-hook --no-hub

# 如只需导出独立的多宿主插件包而不修改任何业务项目（支持 single 或 all）：
node .dev-coach-tmp/kit/tools/export-plugin.mjs --host all --out /tmp/dev-coach-plugins --json
```

> - 当前阶段交付测试助手仅与开发助手配套部署使用，暂不单独部署到未使用过开发助手的项目。
> - 禁止在开发助手源仓库目录自身内执行 `--target .`。

该脚本会自动完成以下全部工作（纯文件复制，不修改系统全局环境，不覆盖已有业务代码）：
- 在项目根目录 `AGENTS.md` 采用**两层结构**幂等部署：全新 `AGENTS.md` 自动按 `kit/rules/project-rules-template.md` 在顶部生成 `<!-- project-rules:start/end -->`（最高优先级的项目自身规则），并在下方增量注入精简版 `dev-coach` 与 `qa-coach` 宪法与路由区块（若项目已有 `AGENTS.md` 则先原样保留，待 `/dc-init` 全盘盘查并经确认后再重塑）。
- 根目录导航 `README.md`：仅在 `managed` 模式且为全新空项目且根目录无 `README.md`（不区分大小写）时，按 `kit/specs-init/readme-nav.md` 自动生成约 30 行的项目首屏总览骨架（并在 `.dev-coach/state.json` 记录校验指纹以保持幂等）；已有项目或已有 `README.md` 保持原样，交由 `/dc-init` 盘查重塑；`stealth` 模式不生成根目录 `README.md`。
- 部署 **Cursor** 适配层：`.cursor/rules/`、`.cursor/skills/<skill-name>/SKILL.md`（及超长技能配套按需 `references/*.md`；核心 9 个自动路由技能 + `dc-init` + 5 组按 `--command-style` 渲染的 `dc-` 指令技能，默认 `both` 双套并行为 20 个，选定单套后为 15 个）、`.cursor/agents/*.md`（4 个子分身：`coach-manager`、`coach-explorer`、`coach-worker`、`coach-verifier`）、`.cursor/commands/dc-*.md`（默认 `both` 含 `/dc-init` 与 5 组拼音/英文双套共 11 个，在 `/dc-init` 选定单套后自动精简为 6 个），以及非破坏性 `.cursor/hooks.json`（注入 `steward.mjs` 会话/门禁钩子并保留用户原有钩子）。
- 部署 **Codex** 适配层：`.codex/skills/<skill-name>/SKILL.md`（含按需 `references/*.md`，且 `dc-init` 与 5 组手动 `$dc-*` 技能配套 `agents/openai.yaml` 关闭隐式触发；默认 `both` 20 个，选定单套后 15 个）、`.codex/agents/*.toml`（4 个子分身）与默认 `.codex/config.toml`（仅在不存在时创建，内置 `max_depth = 2` 与 `max_concurrent_threads_per_session = 6`）。
- 部署 **Claude Code** 适配层（传入 `--agents claudecode` 时生效）：`.claude/skills/<skill-name>/SKILL.md`、`.claude/settings.local.json` 钩子及根目录 `CLAUDE.md` 标记区块（`managed` 模式备份原有文件后增量注入；`stealth` 模式保留原跟踪文件并将规则隔离至 `.dev-coach/`）。
- 部署 **Antigravity / WorkBuddy / DeepSeek Harness / Hermes** 适配层（传入 `--agents antigravity|workbuddy|deepseekharness|hermes` 时生效）：核心 `SKILL.md` 保持宿主无关，部署时通过 `host-render.mjs` 与 `lifecycle.mjs` 按各宿主能力渲染速查与规则——分别生成 `.agent/rules/dev-coach.md` + `.agent/workflows/dc-*.md` + `.agent/skills/` + `.antigravity/mcp.json`（Antigravity 默认不写 `GEMINI.md`，需 `--with-gemini-md` 开启）、`.workbuddy/rules/dev-coach.md` + `.workbuddy/skills/` + `.workbuddy/mcp.json`、`.deepseek/rules/dev-coach.md` + `.deepseek/skills/` + `.deepseek/harness.json`、`.hermes/rules/dev-coach.md` + `.hermes/skills/` + `.hermes/hermes.json`，并均接入 `mcp-server.mjs` 与 Git `pre-commit`（`git-hook.mjs` + `--install-git-hook`）硬门禁兜底。
- 部署 **开放 Agent Skills 标准与可扩展多端适配器** 适配层（传入 `--agents agents` 或 `windsurfide`/`clineext`/`copilotcli`/`opencodecli` 时生效）：`.agents/skills/<skill-name>/SKILL.md`（含按需 `references/*.md`；默认 `both` 20 个，单套 15 个；按通用开放规范不生成 `agents/openai.yaml`），并由 `kit/tools/adapters/registry.mjs` 动态发现 `WindsurfIDE`、`ClineExt`、`CopilotCLI`、`OpenCodeCLI` 适配器。
- 初始化目录骨架：`specs/`（`project.md`、`glossary.md`、`adr.md`、`backlog.md`、`current/`、`active/`、`archive/`）与 `qa/reports/`（按需沉淀 `qa/verify-<app>.md` 本地验证剧本）。
- 安装零依赖本地工具脚本（支持 `--engine-mode full` 复制到 `.dev-coach/scripts/`，或 `--engine-mode global` / `--lightweight` 同步至全局引擎 `DEV_COACH_ENGINE_DIR` / `~/.dev-coach-engine/` 并在项目内仅保留轻量状态与薄接线；通过 `node scripts/install.mjs setup` 可一键安装全局引擎、全局手动入口、登录自启、Hub 与桌面悬浮桌宠）：共 25 个 CLI 工具（核心流程与接续：`progress.mjs`、`command-style.mjs`、`doctor.mjs`、`spec-check.mjs`、`doc-sync.mjs`、`legacy-archive.mjs`、`worktree.mjs`、`board.mjs`（`127.0.0.1:4173`）、`checkpoint.mjs`、`continue.mjs`、`update.mjs`、`qa-check.mjs`；v2 管家、Hub、`PP-01`–`PP-09`、MCP 与多宿主导出：`hub.mjs`（`127.0.0.1:4174`）、`steward.mjs`（`G1`–`G5`）、`deploy-gate.mjs`、`db-guard.mjs`、`security-gate.mjs`、`visual-audit.mjs`、`ui-lint.mjs`、`version-guard.mjs`、`packaging-gate.mjs`、`perf-and-arch-check.mjs`、`mcp-server.mjs`、`export-plugin.mjs`、`git-hook.mjs`）；同步打包 `kit/tools/lib/` 下的 16 个纯 ESM 共享库模块（`constants.mjs`、`fs-git.mjs`、`toml.mjs`、`spec.mjs`、`env-wizard.mjs`、`continue-detect.mjs`、`code-refs.mjs`、`secret-scrub.mjs`、`hub-registry.mjs`、`board-snapshot.mjs`、`steward-engine.mjs`、`engine-paths.mjs`、`global-runtime.mjs`、`host-render.mjs`、`secret-scan.mjs`、`focus-guard.mjs`）到 `.dev-coach/scripts/lib/`，并同步部署 `kit/tools/adapters/` 下的 15 个适配器模块（`base.mjs`、`lifecycle.mjs`、`cursor.mjs`、`codex.mjs`、`claudecode.mjs`、`generic-fs.mjs`、`antigravity.mjs`、`workbuddy.mjs`、`deepseekharness.mjs`、`hermes.mjs`、`registry.mjs`、`windsurfide.mjs`、`clineext.mjs`、`copilotcli.mjs`、`opencodecli.mjs`）到 `.dev-coach/scripts/adapters/` 与 `kit/tools/pet-widget/widget.mjs` 到 `.dev-coach/scripts/pet-widget/`；同时在 `.dev-coach/state.json` 中记录更新源元数据、`engineMode`/`engineRoot` 与 `commandStyle`，并在未传 `--no-hub` 时完成尽力懒注册到本机 Hub（`hub-registry.mjs`，绝不提前创建 `config.json`）。
- 零编译跨平台桌面悬浮桌宠客户端（位于套件仓库 `clients/pet-shell/`：`clients/pet-shell/bridge.mjs`、`clients/pet-shell/index.html`、`clients/pet-shell/launcher.mjs`、`clients/pet-shell/linux-gtk-pet.py`、`clients/pet-shell/README.md`、`clients/pet-shell/src-tauri/tauri.conf.json`）：Ubuntu 使用 GTK3+WebKit2 透明无边框置顶窗，Windows 使用 Edge/Chrome `--app` + Win32 置顶小窗，消费 `127.0.0.1:4174/pet-shell`（可折叠迷你球并一键打开总看板）。
- 自动运行 `node .dev-coach/scripts/doctor.mjs` 完成自检。

### 第 3 步：清理临时目录

- **Windows PowerShell**：
  ```powershell
  Remove-Item -Recurse -Force .dev-coach-tmp
  ```
- **macOS / Linux Bash**：
  ```bash
  rm -rf .dev-coach-tmp
  ```

### 第 4 步：核对体检结果并引导 `/dc-init`（或立即开工）

1. 运行 `node .dev-coach/scripts/doctor.mjs --json` 确认环境与套件校验全部通过（退出码为 `0`）。
2. 向用户用**通俗、耐心的中文**问好，告知已部署完成，并优先按 **`dc-init` 技能**（也可由用户直接输入 `/dc-init` 或 Codex `$dc-init` 随时重跑）完成**全自动静默探测 + 1 张默认方案预览确认卡**配置与边界引导：
   - 自动探测宿主（`--agents codex|cursor|agents|cursor,codex`）、托管模式（`managed`/`stealth`）、项目形态（`ui`/`non-ui`）、默认英文代码目录（`--layout-style en`）、`dc-` 指令风格（`pinyin`/`en`/`both`）、`coach-manager` 偏好及 Codex 两层嵌套就绪度（仅把 1~2 项真正需要拍板的决定放到预览卡，其余折叠为可选微调；征得同意后再安全运行 `doctor.mjs --fix-codex`），确认后通过 `progress.mjs init-config` 持久化写入 `.dev-coach/config.json` 并同步 `specs/project.md`。
   - **新项目 / 已有项目一站式规范重塑与安全归档**：全新项目完善顶部 `<!-- project-rules:start -->` 项目自身规则与约 30 行 `README.md`（`managed` 模式）；接手旧项目时运行 `continue.mjs analyze --source . --json`、`doc-sync.mjs scan-legacy --json` 与 `legacy-archive.mjs scan --json` 全盘只读查清代码硬编码引用与运行产物边界后，向新手仅展示 **1 张白话总结卡** 一键确认：在 `managed` 模式下先打 Git 保护点、通过 `legacy-archive.mjs archive --mode move` 将冲突旧规则/旧文档/纯文档目录/确认零引用退役目录移进 `.dev-coach/legacy-archive/<时间戳>/`（自动加入 `.git/info/exclude` 并写 `manifest.json` 支持 `restore`），备份并重塑两层 `AGENTS.md`（`before-reshape`）、重塑约 30 行 `README.md`、生成核真后的 `specs/project.md` 与 3~8 份 `specs/current/<模块>.md` + `legacy-docs-index.md`，最后跑项目冒烟/测试验证未弄坏（`stealth` 模式安全降级为 `legacy-archive.mjs archive --mode copy` 快照与写入 `.dev-coach/AGENTS.dev-coach.md`，不动原跟踪文件）。
3. 配置落盘后立刻自然衔接下一步：
   - 如果 `projectType === "new"`（全新项目）：直接按 `01-grill-beginner` 开始第 1 轮需求讨论，后续严格走完“自适应原型 → 白话架构 → 结构化里程碑 → 开发推进 → 验收归档”。
   - 如果 `projectType === "existing"`（已有项目）：`/dc-init` 已一次性完成规范重塑与安全归档的即可直接推进新需求，或衔接 `05-understand-first`（含 `git log` 历史设计动机与 `doc-sync.mjs hotspots` 巡检）补齐模块梳理；日常开发防漂移及存量文档补充转化使用 `/dc-tongbu` 或 `/dc-sync`（Codex 用 `$dc-tongbu` / `$dc-sync`，遵循 1A/2A/3A 原则且日常对原 `README.md`/`docs/` 默认只读不改）。
   - 多会话并行 / 开发中途提出新需求时，按 `00-auto-router` 仅问 1 个 A/B/C/D 选择题分流（A 仅写入 `specs/active/<新slug>/` 规划 / B 用 `worktree.mjs create --slug <新slug>` 物理隔离并行写码 / C 记入 `specs/backlog.md` 排队 / D 扩充当前里程碑前先改文档）；同一目录严禁并发写多个 `in_progress` 里程碑的业务代码。
   - 存在 `.env`/依赖/运行时缺口时运行 `node .dev-coach/scripts/continue.mjs env-wizard --target . --json`（密钥统一 `<REDACTED>` 脱敏）或 `node .dev-coach/scripts/doctor.mjs --day0 --json`（`PP-08` Day-0 环境诊断）与 `--check-3p --json`（`PP-04` 第三方清单）；日常可按需使用 `PP-01`–`PP-09` 工程门禁（`deploy-gate.mjs`、`db-guard.mjs`、`security-gate.mjs`、`packaging-gate.mjs`、`ui-lint.mjs`、`visual-audit.mjs`、`version-guard.mjs`、`perf-and-arch-check.mjs`）；开发完成准备整体上线交付时，输入 `/dc-ceshijiaofu` 或 `/dc-qa`（Codex 也可用 `$dc-ceshijiaofu` / `$dc-qa`）即可开启交付整体测试并沉淀 `qa/verify-<app>.md`。

---

## 场景 B：两阶段接续开发执行指南（`/dc-jiexufenxi` / `/dc-analyze` → `/dc-jiexukaifa` / `/dc-takeover`）

当用户提供外部 GitHub 仓库地址或本机老项目目录、要求接续开发时，按以下两阶段执行（**第 1 阶段严禁在目标目录写入 `.dev-coach-tmp` 或修改任何原文件**）：

### 第 1 阶段（`/dc-jiexufenxi` / `/dc-analyze`）：只读分析

1. 若当前工作区尚未安装 `.dev-coach/scripts/continue.mjs`，先在目标目录**外部**的临时目录浅克隆本套件；然后运行只读分析：
   ```bash
   node "<套件目录或外部临时目录>/kit/tools/continue.mjs" analyze --source "<仓库地址或本地目录>" --json
   ```
   （如已部署在当前辅助工作区且不是要分析的无 Git 目标目录，也可调用 `node .dev-coach/scripts/continue.mjs analyze ...`；分析完毕清理外部临时目录。）
2. 用大白话向用户汇报项目用途、项目形态、技术栈、目录、启动/测试命令、环境缺口与交互式修复向导（`envWizard`，密钥统一 `<REDACTED>` 脱敏）、Git 历史设计动机（`gitHistory`）及现状问题（含 `legacyDocs` 存量文档与 `truthSources` 准文档真相源的陈旧预警），并提出不超过 3 个带 `(推荐)` 的选择题确认接续方向，随后引导用户输入 `/dc-jiexukaifa` 或 `/dc-takeover`（Codex 用 `$dc-jiexukaifa` / `$dc-takeover`）。

### 第 2 阶段（`/dc-jiexukaifa` / `/dc-takeover`）：拉取 / 隐身接管与交底

1. 从本套件源目录（或 `--source`/`--target` **外部**的临时克隆目录）执行 `takeover`（切勿在无 Git 目标目录内放置 `.dev-coach-tmp`）：
   ```bash
   node "<套件源目录或外部临时目录>/kit/tools/continue.mjs" takeover --source "<仓库地址或本地目录>" [--target "<指定目录>"] [--base-dir "<默认父目录>"] [--direction "<已讨论方向>"] --mode stealth --agents cursor,codex --json
   ```
   - 远程仓库未传 `--target` 时默认保存至 `<baseDir>/<repoName>`；本机目录未传 `--target` 时就地接管。
   - 默认 `--mode stealth`：通过 `.git/info/exclude` 隐藏助手文件与 `.dev-coach/legacy-archive/`，不修改原 `.gitignore` 与已跟踪 `AGENTS.md`、`README.md`（规则写入 `.dev-coach/AGENTS.dev-coach.md`，归档自动降级为 `legacy-archive.mjs --mode copy` 复制快照），同时创建 `devcoach-orig-snapshot` 快照标签与 `devcoach/continue-*` 独立工作分支，并自动生成 `specs/current/legacy-docs-index.md` 与 `specs/backlog.md`。
2. 清理外部临时套件目录后，在目标目录运行 `node .dev-coach/scripts/doctor.mjs --json` 与 `node .dev-coach/scripts/spec-check.mjs`（可提示用户按需运行 `/dc-init` 完善指令风格、`coach-manager` 与进度同步配置）。
3. 读取 `.dev-coach/reports/takeover-report.md` 向用户汇报白话《接盘交底报告》（含 `legacyDocs`、`truthSources` 与 `specs/current/legacy-docs-index.md` 摘要；若原项目旧文档较多，引导用户运行 `/dc-tongbu` / `/dc-sync` 或 `$dc-tongbu` / `$dc-sync` 按 **1A/2A/3A** 原则完成模块化核真转化），并按顺序确认 `brief.md` → `prototype.md`（若 `brief.md` 标 `免原型` 可直接跳过）→ `architecture.md` → `milestone.md`（`spec-check.mjs <slug> --stage apply --require-approved` 通过）后再开始修改业务代码。
4. 接管后可在目标目录直接执行托管模式切换、交差零污染检查与一键脱壳清理：
   ```bash
   node .dev-coach/scripts/continue.mjs mode --target . --set managed
   node .dev-coach/scripts/continue.mjs mode --target . --set stealth
   node .dev-coach/scripts/continue.mjs clean-check --target .
   node .dev-coach/scripts/continue.mjs shell-off --target . [--archive-dir "<外部归档目录>"]
   ```

---

## 场景 C：已安装项目的后续更新（`/dc-gengxin` / `/dc-update`）

1. 当 GitHub 上的开发助手仓库更新后，在已安装项目的对话中直接输入 `/dc-gengxin` 或 `/dc-update`（Codex 用 `$dc-gengxin` / `$dc-update`），或运行：
   ```bash
   node .dev-coach/scripts/update.mjs --check --json
   node .dev-coach/scripts/update.mjs --json
   ```
2. 若目标项目由早先版本部署、`.dev-coach/state.json` 尚未记录 `sourceRepo`，首次执行时附带 `--source "<GitHub仓库地址>"` 即可自动记住供后续使用。
3. 更新过程仅在系统临时目录浅克隆源仓库，严禁在目标项目内写入 `.dev-coach-tmp`；更新会自动保留业务代码、`specs/`、`qa/reports/`、`.dev-coach/config.json`、`.dev-coach/milestone-progress.json`、既有 `.codex/config.toml`、当前 `commandStyle` 及 `stealth`/`managed` 托管模式，并在结束后自动执行 `doctor.mjs`（若刚从旧版升级而来，提示用户可运行 `/dc-init` 一键完成新版能力与指令风格配置）。
