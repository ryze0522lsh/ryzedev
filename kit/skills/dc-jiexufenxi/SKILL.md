---
name: dc-jiexufenxi
description: 接续开发第 1 阶段只读分析技能。当用户输入 /dc-jiexufenxi、$dc-jiexufenxi、/dc-analyze、$dc-analyze，或发来 GitHub 仓库地址/本机老项目目录要求先摸底分析并讨论接续方向时触发，严格只读不改并输出白话分析与最多 3 个带推荐项的方向选择题。
---

# dc-jiexufenxi：接续开发第 1 阶段（只读分析与方向对齐）

> 定位：面对一个外部 GitHub 仓库或本机已有老项目文件夹，在**不污染目标项目、不提前写代码**的前提下，用真实只读探测帮新手看懂这个项目现在是什么情况，并用白话和用户一起把接续开发方向定清楚（对应入口：`/dc-jiexufenxi` / `/dc-analyze`，Codex 用 `$dc-jiexufenxi` / `$dc-analyze`）。

## 4 条不可违背的红线

1. **严格只读、绝对零污染**：**只读**探测，**不改**任何原项目源码、配置、`.gitignore`、`AGENTS.md` 或 Git 提交记录；绝不向目标本地目录内写入 `.dev-coach/`、`.dev-coach-tmp/` 或任何临时文件。
2. **必须用真实工具探测**：严禁仅凭仓库名字或零散猜测编造结论；必须执行 `continue.mjs analyze` 真实扫描。
3. **只说白话、最多 3 个选择题**：不甩晦涩堆栈与底层终端日志；讨论接续方向时最多提 3 个带编号的选择题，且每个问题都给出 `(推荐)` 默认选项。
4. **确认方向后再进第 2 阶段**：本阶段只负责摸底和定方向，绝不直接开始改源码；方向定好后明确引导用户输入 `/dc-jiexukaifa` 或 `/dc-takeover`（Codex 用 `$dc-jiexukaifa` 或 `$dc-takeover`）。

---

## 执行步骤

### 第 1 步：确定只读分析入口与运行方式

1. **识别用户提供的源地址（`--source`）**：
   - **GitHub / 远程 Git 地址**：如 `https://github.com/owner/repo.git`、`git@github.com:owner/repo.git`、`file://...` 等。
   - **本机已有老项目目录**：如用户指定的本地绝对/相对路径，或当前已打开的既有项目目录（兼容无 Git、0 提交空仓库、脏工作区、以及已跟踪 `AGENTS.md` 的目录）。
2. **安全调用 `continue.mjs analyze`（严禁污染目标目录）**：
   - 若当前工作区已安装 `.dev-coach/scripts/continue.mjs`（且不是在要分析的无 Git 目标目录内部临时写入），可直接运行：
     ```bash
     node .dev-coach/scripts/continue.mjs analyze --source "<仓库地址或本地目录>" --json
     ```
     （若用户同时给了初步方向，可追加 `--direction "<初步方向>"`。）
   - 若当前尚未安装 `continue.mjs`，请先在目标目录**外部**的系统临时目录浅克隆 `dev-coach-kit` 套件，从外部路径执行分析，并在完成后立即删除临时克隆目录：
     ```bash
     node "<外部临时套件目录>/kit/tools/continue.mjs" analyze --source "<仓库地址或本地目录>" --json
     ```
   - 说明：`analyze` 对远程仓库只会在系统临时目录执行只读浅克隆并在结束后自动清理；对本地目录绝不写入任何文件（分析结果缓存仅保存在系统临时目录 `dev-coach-continue-cache/` 下）。

### 第 2 步：梳理原项目核心现状（基于真实 JSON 结果）

从 `continue.mjs analyze --json` 返回的真实字段中提取信息（`purpose`、`techStack`、`layout`、`commands`、`envGaps`、`envWizard`、`existingIssues`、`legacyDocs`、`gitHistory`、`hasDirtyChanges`、`hasTrackedAgents`、`suggestedDirections`），并可按需只读查看关键入口文件或运行只读 `git log -n 5 --oneline -- <核心文件>` 补充细节（严禁修改）：

1. **这个项目是干什么的 & 属于什么形态**：用 1~2 句生活化白话讲清用途，并判断它属于**界面类**还是**非界面类**项目（方便后续原型阶段自适应）。
2. **用了什么技术 & 核心目录长啥样**：点出主要语言/框架和关键目录（如源码、测试、配置在哪里）。
3. **怎么装环境、怎么启动、怎么测**：列出 `install` / `dev` / `build` / `test` 命令（没有配置时如实写“暂未配置”）。
4. **环境缺口、交互式修复向导与现状问题**：指出缺少的运行环境/依赖、`.env` 与 `.gitignore` 缺口及原项目隐患；若 `envWizard.needed === true`，用白话预览有序修复步骤（`.gitignore` → `.env` 模板对比 → 依赖安装 → 冒烟校验），**所有敏感凭据值统一使用 `<REDACTED>` 脱敏**，严禁回显真实密钥。
5. **存量文档与准文档真相源核真预警**：提取 `legacyDocs` 中的 `count`、`verifiedCount`、`partialCount`、`staleCount`、`totalDeadPaths`、`totalStaleCommands`、`docs` 与 `truthSources`（OpenAPI/Schema/`.env.example`/`docker-compose`/`Makefile`/依赖清单等），统计共有几份原项目 Markdown 文档与几个准文档真相源，并明确标出过时文档数量及死路径/失效命令预警（提醒后续接管后将生成 `specs/current/legacy-docs-index.md`，原 `README.md`/`docs/` 默认只读不改，可由 `/dc-tongbu` 或 `/dc-sync` 按 1A/2A/3A 原则完成模块化核真转化）。
6. **Git 历史脉络与关键设计动机**：提取 `gitHistory`（`commitCount`、`isShallow`、`recentCommits`、`moduleMotives`、`designMotiveHints`），用白话总结近期关键提交与高频模块的历史设计动机（避免接管后误删前人边界保护）。

### 第 3 步：白话汇报 + ≤3 个 `(推荐)` 选择题定方向

按以下结构直接向用户汇报，不要暴露底层 JSON：

1. **现状一句话总结**（用途、项目形态、技术栈、目录与当前能不能直接跑起来）。
2. **启动与测试方式、环境缺口/修复向导步骤（`<REDACTED>` 脱敏）、Git 历史设计动机及存量文档预警**（白话清单：包含已发现的原项目文档数、准文档真相源及陈旧文档预警，并预览后续接管后将生成 `specs/current/legacy-docs-index.md` 供 `/dc-tongbu` / `/dc-sync` 按 1A/2A/3A 原则转化）。
3. **接续方向讨论（最多 3 题）**：
   - 根据 `suggestedDirections` 与用户初步需求，提出 1~3 个带编号的选择题，每个问题给出 `(推荐)` 默认选项，例如：
     - 1. 接下来你想重点往哪个方向接续开发？（A. `(推荐)` 先把基础环境与核心测试跑稳，再按你的需求做原型与里程碑增量改造；B. 直接围绕某个核心页面/功能出原型并增强；C. 只做问题排查与最小修复）
     - 2. 接管后你想先保留原仓库零改动痕迹吗？（A. `(推荐)` 默认本机隐身托管，不改原 `.gitignore` 与 `AGENTS.md`；B. 完整写入团队仓库配置文件）
4. **引导进入第 2 阶段**：
   - 当用户回复确认了接续方向后，用白话确认已记录目标方向，并附清晰指引：
     > 📍 **当前阶段**：接续分析（第 1 阶段）完成  
     > 👉 **下一步**：输入 `/dc-jiexukaifa` 或 `/dc-takeover`（Codex 用 `$dc-jiexukaifa` 或 `$dc-takeover`，可附上刚才确认的方向或指定本地存放目录），我会完成零污染接管并出具《接盘交底报告》；后续所有新增改造都会按“原型 → 架构 → 里程碑”确认后再推进开发（接管后可用 `/dc-init` 调整指令风格/工具端或按需切换 `managed` 重塑，用 `/dc-tongbu` / `/dc-sync` 做日常 `specs/` 同步）。
   - 严禁在用户未进入第 2 阶段确认接管前提前改动原项目代码。
