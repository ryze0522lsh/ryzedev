# Dev Coach 自动部署指南（Agent 执行手册）

> 本文件供 **Cursor** 或 **Codex** 在目标项目空间内自动执行部署。请严格按以下步骤顺序执行，不要向用户展示冗余底层细节。

## 执行条件检查

1. 确认当前工作目录为用户的目标项目根目录（可通过 `pwd` / 当前工作区路径确认）。
2. 确认本机已安装 `node`（>= 18）和 `git`。

## 自动部署步骤

### 第 1 步：拉取开发助手仓库到临时目录

```bash
git clone --depth 1 "<REPO_URL>" .dev-coach-tmp
```

> - 若 `.dev-coach-tmp` 已存在，请先删除它再克隆。
> - `<REPO_URL>` 既可以是 GitHub 远程仓库地址，也可以是本地仓库目录路径（例如 Windows 下的 `"d:\开发助手"`；本地路径克隆时 Git 可能会提示 `--depth is ignored in local clones`，属于正常提示，可忽略或去掉 `--depth 1`）。

### 第 2 步：在当前项目空间自动部署

统一配套部署 **开发助手（`dev`）+ 交付测试助手（`qa`）**：

```bash
node .dev-coach-tmp/scripts/bootstrap.mjs --target .
```

> - 若只需要部署单一工具，可附加 `--agents cursor` 或 `--agents codex`（默认同时部署 `cursor,codex`）。
> - 当前阶段交付测试助手仅与开发助手配套部署使用，暂不单独部署到未使用过开发助手的项目。
> - 禁止在开发助手源仓库目录自身内执行 `--target .`。

该脚本会自动完成以下全部工作（纯文件复制，不修改系统全局环境，不覆盖已有业务代码）：
- 在项目根目录 `AGENTS.md` 中幂等注入配套守则（`dev-coach` 与 `qa-coach` 独立标记区块，保留原有内容）。
- 部署 **Cursor** 适配层：`.cursor/rules/`、`.cursor/skills/*/SKILL.md`（14 个技能：13 个开发技能含 `first` + 1 个交付测试技能 `ceshijiaofu`）、`.cursor/agents/*.md`（4 个子分身：`coach-manager`、`coach-explorer`、`coach-worker`、`coach-verifier`）及 `.cursor/commands/{first,jiexufenxi,jiexukaifa,gengxin,ceshijiaofu}.md`。
- 部署 **Codex** 适配层：`.codex/skills/*/SKILL.md`（14 个技能，同步支持 `$first` 等入口）、`.codex/agents/*.toml`（4 个子分身）与默认 `.codex/config.toml`（仅在不存在时创建，内置 `max_depth = 2` 与 `max_concurrent_threads_per_session = 6`）。
- 初始化目录骨架：`specs/`（`project.md`、`current/`、`active/`、`archive/`）与 `qa/reports/`。
- 安装零依赖本地工具脚本到 `.dev-coach/scripts/`（含 `progress.mjs`、`doctor.mjs`、`spec-check.mjs`、`board.mjs`、`checkpoint.mjs`、`continue.mjs`、`update.mjs` 与 `qa-check.mjs`），并在 `.dev-coach/state.json` 中自动记录更新源元数据（`sourceRepo`、`sourceBranch`、`sourceCommit`）。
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

### 第 4 步：核对体检结果并引导 `/first`（或立即开工）

1. 运行 `node .dev-coach/scripts/doctor.mjs --json` 确认环境与套件校验全部通过（退出码为 `0`）。
2. 向用户用**通俗、耐心的中文**问好，告知已部署完成，并优先按 **`first` 技能**（也可由用户直接输入 `/first` 或 Codex `$first` 随时重跑）完成首次白话配置：
   - 确认托管模式（`managed`/`stealth`）、项目形态（`ui` 界面类 / `non-ui` 非界面类）、是否开启 `coach-manager` 里程碑分身管家与波次进度同步，写入 `.dev-coach/config.json` 并同步 `specs/project.md`（若检测到旧版 `.codex/config.toml` 尚未开启两层嵌套，需征得用户同意后再执行 `doctor.mjs --fix-codex`）。
3. 配置落盘后立刻自然衔接下一步：
   - 如果 `projectType === "new"`（全新项目）：直接按 `01-grill-beginner` 开始第 1 轮需求讨论，后续严格走完“自适应原型 → 白话架构 → 结构化里程碑 → 开发推进 → 验收归档”。
   - 如果 `projectType === "existing"`（已有项目）：直接按 `05-understand-first` 先只读梳理项目现状，再进入需求与原型/架构/里程碑闭环。
   - 开发完成准备整体上线交付时，输入 `/ceshijiaofu`（Codex 也可用 `$ceshijiaofu`）即可开启交付整体测试。

---

## 场景 B：两阶段接续开发执行指南（`/jiexufenxi` → `/jiexukaifa`）

当用户提供外部 GitHub 仓库地址或本机老项目目录、要求接续开发时，按以下两阶段执行（**第 1 阶段严禁在目标目录写入 `.dev-coach-tmp` 或修改任何原文件**）：

### 第 1 阶段（`/jiexufenxi` / `$jiexufenxi`）：只读分析

1. 若当前工作区尚未安装 `.dev-coach/scripts/continue.mjs`，先在目标目录**外部**的临时目录浅克隆本套件；然后运行只读分析：
   ```bash
   node "<套件目录或外部临时目录>/kit/tools/continue.mjs" analyze --source "<仓库地址或本地目录>" --json
   ```
   （如已部署在当前辅助工作区且不是要分析的无 Git 目标目录，也可调用 `node .dev-coach/scripts/continue.mjs analyze ...`；分析完毕清理外部临时目录。）
2. 用大白话向用户汇报项目用途、项目形态、技术栈、目录、启动/测试命令、环境缺口与现状问题，并提出不超过 3 个带 `(推荐)` 的选择题确认接续方向，随后引导用户输入 `/jiexukaifa`（或 `$jiexukaifa`）。

### 第 2 阶段（`/jiexukaifa` / `$jiexukaifa`）：拉取 / 隐身接管与交底

1. 从本套件源目录（或 `--source`/`--target` **外部**的临时克隆目录）执行 `takeover`（切勿在无 Git 目标目录内放置 `.dev-coach-tmp`）：
   ```bash
   node "<套件源目录或外部临时目录>/kit/tools/continue.mjs" takeover --source "<仓库地址或本地目录>" [--target "<指定目录>"] [--base-dir "<默认父目录>"] [--direction "<已讨论方向>"] --mode stealth --agents cursor,codex --json
   ```
   - 远程仓库未传 `--target` 时默认保存至 `<baseDir>/<repoName>`；本机目录未传 `--target` 时就地接管。
   - 默认 `--mode stealth`：通过 `.git/info/exclude` 隐藏助手文件，不修改原 `.gitignore` 与已跟踪 `AGENTS.md`（规则写入 `.dev-coach/AGENTS.dev-coach.md`），同时创建 `devcoach-orig-snapshot` 快照标签与 `devcoach/continue-*` 独立工作分支。
2. 清理外部临时套件目录后，在目标目录运行 `node .dev-coach/scripts/doctor.mjs --json` 与 `node .dev-coach/scripts/spec-check.mjs`（可提示用户按需运行 `/first` 完善 `coach-manager` 与进度同步配置）。
3. 读取 `.dev-coach/reports/takeover-report.md` 向用户汇报白话《接盘交底报告》，并按顺序确认 `brief.md` → `prototype.md` → `architecture.md` → `milestone.md`（`spec-check.mjs <slug> --stage apply --require-approved` 通过）后再开始修改业务代码。
4. 接管后可在目标目录直接执行托管模式切换、交差零污染检查与一键脱壳清理：
   ```bash
   node .dev-coach/scripts/continue.mjs mode --target . --set managed
   node .dev-coach/scripts/continue.mjs mode --target . --set stealth
   node .dev-coach/scripts/continue.mjs clean-check --target .
   node .dev-coach/scripts/continue.mjs shell-off --target . [--archive-dir "<外部归档目录>"]
   ```

---

## 场景 C：已安装项目的后续更新（`/gengxin` / `$gengxin`）

1. 当 GitHub 上的开发助手仓库更新后，在已安装项目的对话中直接输入 `/gengxin`（Codex 用 `$gengxin`），或运行：
   ```bash
   node .dev-coach/scripts/update.mjs --check --json
   node .dev-coach/scripts/update.mjs --json
   ```
2. 若目标项目由早先版本部署、`.dev-coach/state.json` 尚未记录 `sourceRepo`，首次执行时附带 `--source "<GitHub仓库地址>"` 即可自动记住供后续使用。
3. 更新过程仅在系统临时目录浅克隆源仓库，严禁在目标项目内写入 `.dev-coach-tmp`；更新会自动保留业务代码、`specs/`、`qa/reports/`、`.dev-coach/config.json`、`.dev-coach/milestone-progress.json`、既有 `.codex/config.toml` 及当前 `stealth`/`managed` 托管模式，并在结束后自动执行 `doctor.mjs`（若刚从旧版升级而来，提示用户可运行 `/first` 一键完成新版能力配置）。
