---
name: dc-gengxin
description: 一键检查并从 GitHub 源仓库更新已安装的 Dev/QA Coach 套件。当用户触发 dc-gengxin 或 dc-update 指令，或用自然语言说“更新开发助手 / 升级助手 / 检查助手更新 / 同步 GitHub 最新版”时触发。
---

# dc-gengxin：从 GitHub 一键更新开发与交付测试助手

> 定位：当 Dev Coach 在 GitHub 发布新版本或新功能后，优先通过全局命令 `dev-coach update` 一次性更新全局引擎（`~/.dev-coach-engine/`）、全局手动入口、自动同步并瘦身已注册项目（旧 `full` → `global` 清理未改动的 `.dev-coach/scripts/`）并重启 Hub/桌宠；独立 `full` 模式项目仍可使用 `update.mjs` 单项目同步。

## 4 条不可违背的红线

1. **必须使用 `dev-coach update` 或 `update.mjs`**：不得在目标项目内私自创建 `.dev-coach-tmp` 或手工覆盖文件；更新器会在系统临时目录隔离拉取并自动清理。
2. **绝不覆盖业务代码与项目资产**：更新只同步套件自身的规则、技能、命令与 `.dev-coach/scripts/` 工具，绝不改动业务源码、`specs/`、`qa/reports/`、`.dev-coach/config.json`、`.dev-coach/milestone-progress.json` 与既有宿主核心配置文件。
3. **保持 `stealth` / `managed` 托管模式与既有指令风格不变**：若当前处于接续开发隐身托管（`stealth`），更新后必须继续保持 `.git/info/exclude` 隐身且不污染原仓库 `.gitignore` 和原 `AGENTS.md`；已选定的 `commandStyle`（`pinyin`/`en`/`both`）也会原样保留。
4. **更新后必须验证体检**：必须确认 `node .dev-coach/scripts/doctor.mjs` 退出码为 `0`，并用大白话告知结果。

---

## 执行流程

### 第 1 步：判断用户意图（只检查 vs 立即更新）

- **全局优先推荐**：全局安装过的环境直接运行 `dev-coach update --json`（只检查加 `--check`），会同步更新 `~/.dev-coach-engine/`、全局手动入口、所有已注册项目（自动将旧 `full` 项目瘦身为 `global`）并重启 Hub 守护进程。
- 若当前为独立单项目 `full` 模式且未安装全局 CLI，按下面命令执行：
- 如果用户明确只问“**有没有新版本 / 检查一下更新**”：
  运行：
  ```bash
  node .dev-coach/scripts/update.mjs --check --json
  ```
- 如果用户触发 `dc-gengxin` / `dc-update` 指令或要求“**更新开发助手 / 同步最新版**”：
  运行：
  ```bash
  node .dev-coach/scripts/update.mjs --json
  ```
- 如果用户要求“**强制重新同步 / 修复丢失或改坏的助手文件**”：
  运行：
  ```bash
  node .dev-coach/scripts/update.mjs --force --json
  ```
- 如果用户同时指定了新的仓库地址或分支（例如换了源仓库）：
  附加 `--source "<仓库地址>"` 和/或 `--branch "<分支名>"`。

### 第 2 步：处理未记录仓库地址的老项目（兜底引导）

如果命令返回失败并提示“尚未记录套件来源仓库地址”：
1. 用一句大白话向用户索要 Dev Coach 的 GitHub 仓库地址（例如：“这是早先版本部署的项目，还没有记住更新源地址。请把开发助手的 GitHub 仓库地址发给我，我更新完这次后以后就会自动记住啦。”）。
2. 拿到地址后运行：
   ```bash
   node .dev-coach/scripts/update.mjs --source "<GitHub仓库地址>" --json
   ```
   本次更新会自动把 `--source` 记住到 `.dev-coach/state.json`，后续无需再传。

### 第 3 步：核对体检与大白话汇报结果

1. **只检查模式（`--check`）**：
   - 若 `hasUpdate === false`：用大白话告诉用户当前已经是最新版（附上当前版本号与提交短哈希），无需折腾。
   - 若 `hasUpdate === true`：告诉用户 GitHub 上已有新版本，并询问是否立即更新（用户确认后再不带 `--check` 执行一次）。
2. **执行更新模式**：
   - 若 `alreadyUpToDate === true`：告知用户当前已经是最新版，没有文件需要改动；若确实想修复可能损坏的助手文件，可提示使用 `--force` 强制重装同步。
   - 若 `updated === true`：
     - 确认 `doctorPassed === true`（并按需运行 `node .dev-coach/scripts/doctor.mjs --json` 复查状态）。
     - 用大白话清晰汇报：
       1. **版本变化**：从旧版本/旧提交更新到新版本/新提交，以及最新一条更新说明（`latestCommitMessage`）。
       2. **同步概况**：新增了几个文件、更新了几个文件、清理了几个已废弃的旧助手文件（如有保留用户本地改过的旧文件也一并说明）。
       3. **安全承诺确认**：明确告知业务代码、`specs/`、`qa/reports/`、`.dev-coach/config.json` 与既有宿主配置文件均未被覆盖，当前的 `stealth`/`managed` 托管模式与指令风格保持不变，且体检全部通过。
     - **升级衔接提示（仅当项目尚未初始化 `.dev-coach/config.json` 或宿主配置仍为旧版配置时）**：
       > 📍 **提示**：本次升级带来了统一 `dc-init` 初始化与可选指令风格（拼音/英文/双套并行）、`原型 → 架构 → 里程碑` 顺序门禁与 `coach-manager` 里程碑分身管家。你可以触发 `dc-init` 指令一键完成新功能体检与配置，不会影响原有项目文件！
