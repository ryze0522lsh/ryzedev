# Dev Coach — 新手科学 AI 开发助手 (`v2.2.0`)

一套**零外部依赖、单仓库自举**的科学 AI 开发辅助套件，为 **Cursor**、**Codex**、**Antigravity**、**WorkBuddy**、**DeepSeek Harness**、**Hermes**、**Claude Code**、**开放 Agent Skills 标准（`.agents/skills/`）**以及通过 `kit/tools/adapters/registry.mjs` 可扩展接入的 **WindsurfIDE**、**ClineExt**、**CopilotCLI**、**OpenCodeCLI** 等编程工具提供统一工程闭环。  
让零基础或刚接触 AI 编程的开发者，用最自然的大白话就能走完“Day-0 环境体检 → 需求讨论 → 自适应原型反复调整与确认 → 架构讨论与确认 → 里程碑方案确认 → 里程碑分身管家 & `G1`–`G5` 上下文管家护航 → 验收归档 & `PP-01`–`PP-09` 全链路防踩坑门禁 / 交付测试”的完整工程闭环，彻底告别“AI 越改越乱、改完白屏不会回退、上线踩坑不知所措”。

---

## 3 分钟快速上手（全局装一次，项目按需接入）

> **前提条件**：本机已安装 **Node.js `>= 18`** 和 **Git**（零第三方依赖，无需 `npm install` 或 `node_modules`）。

1. **第 1 步：全局安装一次（项目外，只需执行一次）**
   ```bash
   git clone --depth 1 https://github.com/ryze0522lsh/ryzedev.git ~/.dev-coach-src
   node ~/.dev-coach-src/scripts/install.mjs setup
   ```
   > Windows PowerShell 可将 `~/.dev-coach-src` 换成 `$HOME\.dev-coach-src`；安装完成后临时克隆目录可删可留。  
   > 这一条 `setup` 会自动完成：① 安装全局引擎到 `~/.dev-coach-engine/`；② 安装全局 `dev-coach` 命令（Windows 自动加入用户 `PATH`，Linux/macOS 写入 `~/.local/bin/dev-coach`）；③ 自动探测已装 AI 工具并**仅写入手动入口技能**（`dc-init`、`dc-jiexufenxi`、`dc-jiexukaifa`、`dc-gengxin`，未接入项目零打扰）；④ 配置登录自启；⑤ 拉起总看板 Hub（`http://127.0.0.1:4174/`）和桌面悬浮桌宠（Ubuntu GTK3+WebKit2 透明置顶窗 / Windows 置顶小窗）。新开终端运行 `dev-coach status` 可查看在线状态。

2. **第 2 步：在需要使用的项目里按需接入**
   - **推荐（AI 对话内直接触发）**：打开目标项目，在 Codex 输入 `$dc-init`（Cursor / Antigravity 等输入 `/dc-init`）。检测到未接入时会自动执行 `dev-coach init` 轻量挂载（默认 `global` 模式，不向项目复制脚本），随后给出 1 张默认方案预览确认卡，确认即完成建档并出现在桌宠列表。
   - **终端先挂再开对话**：`cd <你的项目目录> && dev-coach init`（然后再输入 `/dc-init`）。
   - **接手陌生 GitHub 仓库或老项目（零污染）**：直接输入 `/dc-jiexufenxi <仓库地址或本地目录>` 只读摸底，定方向后输入 `/dc-jiexukaifa`，默认以 `stealth` 隐身托管接入。

3. **第 3 步：日常开发与使用桌宠**
   - 用大白话提需求或修 Bug 即可，助手会按 S/M/L 风险分级自动推进（微改直接 TDD，中/大功能先确认需求 → 原型 → 架构 → 里程碑），改坏了说“回退到上一个版本”即可无损还原。
   - 桌面悬浮桌宠实时显示焦点项目状态、脑容量水位与多项目切换；点 `—` 可折叠成迷你圆球，点 `看板↗` 直达 `http://127.0.0.1:4174/` 完整总看板。常用控制：`dev-coach pet start|stop|status`、`dev-coach hub open`。
   - 文档同步核对用 `/dc-tongbu`（`/dc-sync`），上线交付验收用 `/dc-ceshijiaofu`（`/dc-qa`）。

4. **第 4 步：日后一键升级（全局生效）**
   ```bash
   dev-coach update
   ```
   （或在对话中输入 `/dc-gengxin` / `$dc-gengxin`）自动更新 `~/.dev-coach-engine/`、刷新全局入口、同步所有已注册项目（旧 `full` 项目自动瘦身）并重启 Hub。

---

## 一、一句话自动部署 / 零门槛命令行安装与 `/dc-init` 首次配置

在 **Cursor** 或 **Codex** 中打开你的新项目或已有项目，把下面这句话发给它（将 `<你的GitHub仓库地址>` 替换为你的实际仓库链接）：

```text
请从 <你的GitHub仓库地址> 拉取开发助手，严格按照仓库里的 BOOTSTRAP.md 在当前项目空间自动部署并完成体检，部署完成后直接带我开始下一步。
```

> **或直接用零依赖一键安装 CLI（支持 `dev-coach` 全局优先工作流）**：
> ```bash
> node scripts/install.mjs setup                                # 一次装好全局引擎 ~/.dev-coach-engine、手动入口、自启、Hub(4174) 与桌面桌宠
> dev-coach init --target <你的项目目录>                        # 任意项目按需轻量接入（默认 global 模式，不复制脚本）
> dev-coach update                                              # 一键更新全局引擎、入口、已注册项目（旧 full 自动瘦身）并重启 Hub
> dev-coach pet start|stop|status                               # 启停跨平台桌面悬浮桌宠（Ubuntu GTK3+WebKit2 / Windows 置顶小窗）
> node scripts/install.mjs --target <你的项目目录> --agents cursor,codex   # 兼容直装（支持 antigravity|workbuddy|deepseekharness|hermes|claudecode|agents）
> ```
> 安装器会在系统临时目录拉取源仓库并委托 `scripts/bootstrap.mjs` 部署，同时支持 `--mode stealth`、`--style pinyin|en|both`、`--engine-mode global|full`（`--lightweight` / `--full-copy`）、`--install-git-hook`、`--export <outDir>`（多宿主独立插件包导出）、`--no-hub` 与 `--dry-run`，不在目标项目残留临时目录，安装结束自动执行 `doctor.mjs` 自检。

部署完成后，所有快捷指令统一以 `dc-` 开头；在对话中输入统一初始化入口 `/dc-init`（Codex 也支持 `$dc-init`），AI 会自动完成：
1. **全自动体检与默认方案探测**（静默检查 Node/Git、宿主 `--agents`、项目新旧与 `ui`/`non-ui` 形态、托管模式 `managed`/`stealth`、真实技术栈/命令、`commandStyle`、`coach-manager` 及 Codex 嵌套配置，已有项目同时自动跑完 `continue.mjs analyze`、`doc-sync.mjs scan-legacy` 与 `legacy-archive.mjs scan`）；
2. **1 张默认方案预览确认卡（只问 1~2 项关键决定）**：其余默认项折叠为“回复时顺带微调即可”，确认后一次性调用 `progress.mjs init-config` 持久化写入 `.dev-coach/config.json` 与 `specs/project.md`，并自动裁剪清理未用端与未选中指令风格文件（日后随时可重跑 `/dc-init` 或 `command-style.mjs` 离线无损互切；若启用 Codex 且需开启两层嵌套，征得同意后再安全运行 `doctor.mjs --fix-codex`）；
3. **已有项目两档安全整理与归档（纯新手友好，1 卡确认即执行）**：默认保持英文代码目录（`README.md` / `specs/` 用大白话标注中文含义），并分为两档：**默认第 1 档（安全快整理，不搬动业务源码物理路径）**——在 `managed` 模式下先打 `checkpoint.mjs save` 保护检查点，生成极简 `README.md`、两层 `AGENTS.md`（先备份 `before-reshape`）、核真后的 `specs/project.md` + 3~8 份 `specs/current/<模块>.md` + `legacy-docs-index.md`，仅将确认无引用的旧文档、冲突规则及确认退役目录移至 `.dev-coach/legacy-archive/<时间戳>/`（动态/活跃引用自动原位保留），最后跑最小冒烟验证确认原项目正常；**可选第 2 档（渐进式目录重构）**——先完成第 1 档并补齐可重复冒烟/验收脚本，再按模块逐个迁移并每迁必验 + `checkpoint.mjs save`（`stealth` 模式安全降级为复制快照与 `.dev-coach/AGENTS.dev-coach.md`，不动原跟踪文件）；
4. **边界引导与自然衔接开工**：明确给出 `/dc-init`、`05-understand-first`、`/dc-jiexufenxi`→`/dc-jiexukaifa`、`/dc-tongbu` 的边界引导；全新项目自动按 `kit/specs-init/readme-nav.md` 生成约 30 行 `README.md` 骨架（`managed` 模式）并直接进入需求讨论，已有项目完成规范重塑后直接推进新需求。

> **统一 `dc-` 指令对照表（`/dc-init` 过程中选定保留哪一套）**：
> - 统一初始化入口：`/dc-init`（Codex `$dc-init`，始终保留）
> - 接续第 1 阶段只读分析：拼音版 `/dc-jiexufenxi` ｜ 英文版 `/dc-analyze`（Codex `$dc-jiexufenxi` / `$dc-analyze`）
> - 接续第 2 阶段接管开发：拼音版 `/dc-jiexukaifa` ｜ 英文版 `/dc-takeover`（Codex `$dc-jiexukaifa` / `$dc-takeover`）
> - 文档核真同步与存量转化：拼音版 `/dc-tongbu` ｜ 英文版 `/dc-sync`（Codex `$dc-tongbu` / `$dc-sync`）
> - 交付整体测试（独立裁判）：拼音版 `/dc-ceshijiaofu` ｜ 英文版 `/dc-qa`（Codex `$dc-ceshijiaofu` / `$dc-qa`）
> - 检查并更新助手套件：拼音版 `/dc-gengxin` ｜ 英文版 `/dc-update`（Codex `$dc-gengxin` / `$dc-update`）

---

## 二、6 步科学开发闭环（强顺序门禁 + 主对话清爽）

1. **意图自动路由 + 多会话并行分流**：你不需要记住命令，只管用大白话提需求、改原型或看进度，AI 会自动匹配阶段并标明 `📍 当前阶段` 与 `👉 下一步`。当一个里程碑正在开发（`in_progress`）而你在新会话提出新需求时，AI 只问 1 个选择题帮你分流：**A. 仅先写规划文档到 `specs/active/<新slug>/`（暂不改代码）**、**B. 用 `worktree.mjs` 开独立 Git worktree 并行写代码**、**C. 先记入 `specs/backlog.md` 需求池排队**，或 **D. 扩充当前里程碑前先更新规格文档**。
2. **决策树白话追问**：写代码前，AI 每轮最多问 3 个带`(推荐)`默认选项的生活化选择题，帮你提前排掉模糊需求与边界坑。
3. **S / M / L 风险分级与反发散护栏**：按风险匹配门禁，并支持项目级目标使用画像 `--scope-profile personal|internal|production`（默认 `personal`）与 `brief.md`「目标使用场景 + 明确不管的场景与异常（默认 Fail-Fast）」，配合 `spec-check.mjs --check-focus` 拦截过度防御与非目标分支：
   - **S 级微改动（`≤2 个文件`、无架构/数据结构变更、可逆）**：1 句话复述目标与边界确认后，直接 TDD 修改 + 真实证据 + `checkpoint.mjs save` + 顺手更新 `specs/current/`，**免建 `specs/active/` 整套文件**（`spec-check.mjs --lane s` 直接放行）。
   - **M 级单模块新能力**：合并为 1 份轻量 `brief.md` + `plan.md`（仅界面改动再出 `prototype.md` + `prototype.html`，免建 `architecture.md` / `milestone.md`），最多 1～2 次确认即可通过 `spec-check.mjs <slug> --stage apply --require-approved` 开工。
   - **L 级（新项目 / 跨模块大功能 / 改库迁移）**：严格走完“需求边界（`brief.md`）→ 按需原型（`prototype.md` / 仅界面变更附 `prototype.html`，纯改库/入库/重构标 `免原型` 直接跳过）→ 白话架构（`architecture.md`，已有项目直接沿用现有技术栈，仅全新项目自动锁定黄金栈）→ 结构化里程碑方案（`milestone.md` + `plan.md` + `changes.md`）”四关硬门禁，未确认里程碑严禁写任何业务代码！
4. **里程碑分身管家（`coach-manager`）推进 + 同目录并发护栏 + `attack-the-premise` 熔断**：
   - **主对话只留讨论，底层执行不刷屏**：确认里程碑后先核对是否存在其他 `in_progress` 里程碑（**严禁在同一工作目录并发写多个里程碑的业务代码**，需等待或使用 `worktree.mjs create --slug <slug>` 物理隔离），随后交由 `coach-manager` 统筹 `coach-explorer`（只读侦察）、`coach-worker`（隔离切片 TDD）与 `coach-verifier`（**Spec 一致性 vs Standards 代码规范双轴独立审查 + 实证缺陷门槛** + `spec-check.mjs <slug> --check-scope --json` 爆炸半径硬门禁 + 只读 `doc-sync.mjs check`），严格以脚本校验 `git diff --name-only` 与 `plan.md` 白名单/禁止清单（越界直接非 `0` 拦截）、拒绝垃圾代码、每切片自动存档检查点（`checkpoint.mjs save` 提交前自动拦截 `.env`、硬编码密钥/密码及超限大文件），并在 3 轮熔断的第 2 轮失败后强制插入 `attack-the-premise` 前提证伪实验（`06-bug-fix` 同步支持 7 级复现反馈环与 `<REDACTED>` 敏感凭据脱敏）。
   - **全宿主能力协商与无感降级**：核心 `SKILL.md` 保持宿主无关，部署或导出时通过 `kit/tools/lib/host-render.mjs` 与 `kit/tools/adapters/lifecycle.mjs` 按宿主能力自动渲染速查与规则；Codex（`max_depth = 2`）、Cursor 桌面端、`Antigravity`、`WorkBuddy`、`Hermes` 支持嵌套或单层分身调度，而 `DeepSeek Harness`、`Cursor CLI` 或 `max_depth = 1` 等受限环境自动**静默降级**为扁平波次（`flat-fallback`）；同时在无原生 Hooks 宿主上通过 **MCP 预执行策略门禁（`mcp-server.mjs`）+ Git `pre-commit` 钩子（`git-hook.mjs` + `secret-scan.mjs`）** 提供宿主无关三层硬门禁兜底。
   - **实时进度、共享 Hub 与可视化控制台**：通过 `progress.mjs` 显式带 `--slug <slug>` 将各里程碑状态隔离写入 `.dev-coach/milestones/<slug>.json`（兼容 `.dev-coach/milestone-progress.json`），支持 `list-milestones` / `switch-milestone` 切换；单项目看板 `board.mjs`（`127.0.0.1:4173`）每 2 秒自动轮询并支持 `/api/preview/:slug/annotations` 视觉批注，跨项目控制中心 `hub.mjs`（`127.0.0.1:4174`）聚合 `~/.dev-coach-hub/` 多项目与 Worktree 泳道、嵌入 `kit/tools/pet-widget/widget.mjs` 浏览器桌宠、提供 `G1`–`G5` 上下文管家（`G1_CAPACITY_FOCUS`、`G2_SPEC_DRIFT`、`G3_PHASE_PURITY`、`G4_SESSION_HANDOFF`、`G5_LOOP_SCOPE_BREAKER`）与跨项目月度成本遥测，且可选搭配独立桌面桌宠客户端 `clients/pet-shell/`（`P1`）。
5. **里程碑证据验收、记忆沉淀与周期性复盘**：AI 必须给出真实测试/构建证据与 3~5 条白话验收步骤；你确认通过后，变更说明合并进 `specs/current/`，增量更新项目术语表 `specs/glossary.md`、简明 ADR `specs/adr.md` 与 `qa/verify-<app>.md` 本地自测剧本，当前提案归档至 `specs/archive/`，并自动运行 `doc-sync.mjs check --json` 验证无漂移（L 级或每约 3 个里程碑配合 `doc-sync.mjs hotspots --json` 巡检热点深模块记入 `specs/backlog.md`；会话复盘优先将重复踩坑转化为回归测试/Lint/机械检查而非堆砌 `AGENTS.md`）。
6. **平滑延续**：归档前自动排查 `specs/backlog.md` 排队需求与 `progress.mjs list-milestones --json` 挂起/并行里程碑，明确引导你继续下一个里程碑，或者输入 `/dc-ceshijiaofu`（或 `/dc-qa`）开展**交付整体测试**。

---

## 三、交付整体测试（`/dc-ceshijiaofu` / `/dc-qa`）

开发完成准备整体上线交付时，只需在 **Cursor** 或 **Codex** 中直接输入（按你在 `/dc-init` 选定的指令风格）：

```text
/dc-ceshijiaofu
# 或英文短词版：
/dc-qa
```
（Codex 也支持使用 `$dc-ceshijiaofu` / `$dc-qa` 触发）

测试助手会自动切换为**独立交付测试裁判**模式，严格遵守“**只测不改**”红线（严禁修改业务源码、测试源码、构建/生产配置或数据库/数据文件）：
1. **自动适配测试基准**：优先对齐 `specs/project.md` 与 `specs/current/` 权威文档；若当前配套项目尚未完成 `specs/current/` 建档，会自动只读扫描源码推导核心功能清单。
2. **全量体检 + 跨模块边界排查 + 界面实操自动探测**：真实运行构建、Lint、全部测试，并排查主链路串联、空值边界、持久化刷新、跨模块回归与错误兜底；同时自动探测当前会话是否已配置浏览器或桌面操控工具（如 `@playwright/mcp`、`chrome-devtools-mcp`、`Windows-MCP` 或桌面 Computer Use）：
   - **已配置时**：在安全边界内（仅限被测应用窗口与本机测试地址，测完关闭临时进程）真实启动产品点测核心流程，采集 Console/Network 报错并保存实测截图至 `qa/reports/artifacts/`；
   - **未配置时**：自动降级为代码与接口探测 + 人工终检清单，不阻塞测试流程。
3. **报告与缺陷单落盘 + 门禁校验**：在 `qa/reports/` 生成完整测试报告（`YYYY-MM-DD-release-test.md`）与缺陷单（存在缺陷时生成 `YYYY-MM-DD-defects.md`），运行 `node .dev-coach/scripts/qa-check.mjs` 校验完整性，最后用大白话给出 `建议交付` / `带条件交付` / `暂不建议交付` 结论与人工终检清单；发现任何问题均需**经用户明确确认后再切换至 `06-bug-fix` 修复**。

> **可选本机界面实测配置（按需装在本机，套件仓库依然零外部依赖）**：
> - **Cursor**（在项目或全局 MCP 配置中按需添加）：
>   ```json
>   {
>     "mcpServers": {
>       "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
>       "chrome-devtools": { "command": "npx", "args": ["chrome-devtools-mcp@latest"] },
>       "windows-mcp": { "command": "uvx", "args": ["windows-mcp", "serve"] }
>     }
>   }
>   ```
> - **Codex CLI**（按需执行一条即可）：
>   ```bash
>   codex mcp add playwright npx "@playwright/mcp@latest"
>   codex mcp add chrome-devtools npx chrome-devtools-mcp@latest
>   codex mcp add windows-mcp uvx windows-mcp serve
>   ```
> - **视觉复杂界面补充**：网页 Canvas/复杂排版可配合 `Midscene.js`，Windows 自绘无控件树界面可配合 `UI-TARS` 纯视觉 Computer Use。

> **配套使用说明**：当前阶段 `/dc-ceshijiaofu`（`/dc-qa`）交付测试助手作为 Dev Coach 的配套组件一并部署（暂不做单独部署到未使用过开发助手的外部项目，后续版本再支持独立部署）。

---

## 四、接续开发助手（接盘 GitHub 仓库或本机老项目）

当你拿到一个 GitHub 仓库地址或本机已有的老项目文件夹想接着开发时，可直接使用**两阶段接续命令**（Cursor 用 `/`、Codex 用 `$`，按你在 `/dc-init` 选定的拼音/英文风格使用）：

1. **第 1 阶段：只读摸底定方向（`/dc-jiexufenxi` / `/dc-analyze`）**
   - 直接输入 `/dc-jiexufenxi <GitHub地址或本机目录>` 或 `/dc-analyze <GitHub地址或本机目录>`（Codex 用 `$dc-jiexufenxi` / `$dc-analyze`）。
   - 助手只读分析项目用途、技术栈、目录结构、启动/测试方式、环境缺口与交互式修复向导（`envWizard`，支持 `.env` 与 `.env.example` 键位对比与 `.gitignore` 检查，密钥统一 `<REDACTED>` 脱敏）、**Git 历史脉络与关键设计动机（`gitHistory`）**、现状问题，以及**原项目存量 Markdown 文档（`legacyDocs`）与准文档真相源**的陈旧预警，并用最多 3 个带 `(推荐)` 选项的白话选择题帮你定好接续方向。**此阶段绝不写入目标项目，也绝不提前改代码。**
2. **第 2 阶段：拉取/接管并正式开发（`/dc-jiexukaifa` / `/dc-takeover`）**
   - 确认方向后输入 `/dc-jiexukaifa` 或 `/dc-takeover`（Codex 用 `$dc-jiexukaifa` / `$dc-takeover`）：
     - 若是远程仓库且未指定本地保存目录，默认自动拉取到当前工作区下的**仓库同名文件夹**（指定了目标目录则以指定目录为准）。
     - 若是本机老项目文件夹，直接安全接入（同时兼容未初始化 Git、0 提交空仓库、脏工作区，以及原本已跟踪 `AGENTS.md` 的目录，不破坏原文件）。
   - **默认本机隐身托管（`stealth`）**：通过 `.git/info/exclude` 隐藏助手文件与 `.dev-coach/legacy-archive/`，**不修改原项目 `.gitignore`**，**不修改已跟踪 `AGENTS.md` 与 `README.md`**（守则存入 `.dev-coach/AGENTS.dev-coach.md`；旧资料归档自动降级为复制快照 `copy`，不物理移走原跟踪文件），`git status` 保持干净。
   - **底片快照 + 独立分支 + 基线试跑 + 存量文档核真**：自动打好 `devcoach-orig-snapshot` 原始底片快照并新建 `devcoach/continue-*` 独立工作分支（不动原默认主干）；在安全前提下试跑原版构建/测试并跳过常驻服务，生成 `specs/` 可用规格（含 `specs/current/legacy-docs-index.md` 与 `specs/backlog.md`）与白话《接盘交底报告》（`.dev-coach/reports/takeover-report.md`，明确区分“原项目已有问题”与“后续接续改动”）。
   - **日常核真同步与切换完整纳管**：日常开发或存量文档补充核真用 `/dc-tongbu`（`/dc-sync`）按 **1A（3~8 份 `specs/current/<模块>.md` + `legacy-docs-index.md`）**、**2A（日常只读不改原 `README.md`/`docs/`，代码永远优先于旧文档）**、**3A（纳入准文档真相源）** 原则防漂移；若决定长期纳入团队仓库并收起旧文档，可切换为 `managed` 后运行 `/dc-init` 一次性重塑 `README.md`、`AGENTS.md`、`specs/` 并移动归档旧资料（源码、配置、真相源、代码硬编码引用文件及 `outputs/`/`.runtime/` 运行产物始终原位保护不动）。
   - **模式切换与零污染交差**：需要长期写入团队仓库时可随时切换为“完整纳管模式（`managed`）”；交差归还前支持一键执行 `clean-check` 零污染检查与 `shell-off` 一键脱壳清理。

---

## 五、GitHub 更新后一键同步（`/dc-gengxin` / `/dc-update`）

当开发助手在 GitHub 仓库发布新版本或新功能后，你无需重新新建项目或手动复制文件，在**已安装本套件的任意项目**中直接输入：

```text
/dc-gengxin
# 或英文短词版：
/dc-update
```
（Codex 也支持使用 `$dc-gengxin` / `$dc-update`，或直接用大白话对 AI 说“检查助手更新 / 更新开发助手”）

更新机制会自动完成以下保护与同步：
1. **自动记住更新源**：通过 `BOOTSTRAP.md` 或 `/dc-jiexukaifa`（`/dc-takeover`）部署时会自动记录来源仓库与当前提交版本，后续直接 `/dc-gengxin`（`/dc-update`）即可无参检查并更新（若为早先版本部署的老项目，首次执行时可通过 `--source <GitHub仓库地址>` 指定一次，之后会自动记住）。
2. **零覆盖保护业务数据**：只更新套件自身的规则、技能、命令与 `.dev-coach/scripts/` 工具，**绝不覆盖**业务源码、`specs/`（`project.md`、`current/`、`active/`、`archive/`）、`qa/reports/`、`.dev-coach/config.json`、`.dev-coach/milestone-progress.json` 与自定义 `.codex/config.toml`。
3. **保留既有托管模式与指令风格**：原项目处于 `stealth`/`managed` 模式以及在 `/dc-init` 选定的 `commandStyle`（`pinyin`/`en`/`both`）均保持不变；若新版套件移除了旧辅助文件（包括旧版无前缀命令），仅自动清理未改动过的旧文件，用户本地改过的文件会保留。
4. **命令行直接用法**：
   ```bash
   node .dev-coach/scripts/update.mjs --check        # 只检查远端是否有新版本
   node .dev-coach/scripts/update.mjs                # 拉取并同步最新套件并自动体检
   node .dev-coach/scripts/update.mjs --force        # 强制重新同步修复受管文件
   ```
   > 若是从早先尚未内置 `update.mjs` 的老版本首次升级，可临时克隆最新版仓库运行一次 `node .dev-coach-tmp/scripts/bootstrap.mjs --target . --source <GitHub仓库地址>` 后删除 `.dev-coach-tmp`，此后即可永久使用 `/dc-gengxin` / `/dc-update` 更新（升级后可输入 `/dc-init` 一键完成新版能力体检与指令风格配置）。

---

## 六、自动部署后会在项目里生成什么？

| 目录 / 文件 | 用途说明 |
| :--- | :--- |
| `README.md` | **人类第一眼总览（约 30 行）**：一句话定位、运行中模块 vs 已退役分区、原位保护边界、启动/测试命令、`specs/` 与 `.dev-coach/legacy-archive/` 导航（全新 `managed` 项目由 `kit/specs-init/readme-nav.md` 自动生成骨架；旧项目在 `/dc-init` 确认后重塑，且 `stealth` 模式不动原文件） |
| `AGENTS.md`（或隐身模式 `.dev-coach/AGENTS.dev-coach.md`） | 采用**两层精简结构**：上层为项目自身规则（`<!-- project-rules:start/end -->`，最高优先级，新项目自动按模板生成、已有项目在 `/dc-init` 全盘盘查后重塑并支持随开发沉淀），下层为精简版 `dev-coach` / `qa-coach` 宪法与路由（隐身模式下绝不修改原仓库已跟踪 `AGENTS.md`） |
| `.cursor/rules/dev-coach.mdc`、`qa-coach.mdc`、`.cursor/hooks.json` & `.cursor/skills/` | Cursor 原生规则、非破坏性 `steward.mjs` 钩子合并与核心技能（9 个内部路由技能 + `dc-init` + 5 组按 `commandStyle` 渲染的 `dc-*` 技能，默认 `both` 共 20 个，选定单套为 15 个；超长技能精简 `SKILL.md` 并配套按需 `references/*.md`；在 `/dc-init` 选单端时自动裁剪未用端） |
| `.cursor/agents/{coach-manager,coach-explorer,coach-worker,coach-verifier}.md` | Cursor 原生里程碑管理分身、只读侦察、隔离切片开发与独立审查子分身 |
| `.cursor/commands/dc-*.md` | Cursor 原生 `/dc-init` 及按 `commandStyle` 生效的 `dc-` 命令入口（默认 `both` 11 个，选定 `pinyin`/`en` 后 6 个） |
| `.codex/skills/`、`.codex/agents/` & `.codex/config.toml` | Codex 原生技能（含按需 `references/*.md`，且 6 个手动 `$dc-*` 技能配套 `agents/openai.yaml` 关闭隐式自动触发以减轻启动上下文负担；默认 `both` 共 20 个、单风格 15 个）、4 个子分身配置与多 Agent 两层嵌套配置（`max_depth = 2`、`max_concurrent_threads_per_session = 6`） |
| `CLAUDE.md`、`.claude/skills/` & `.claude/settings.local.json` | Claude Code 适配层（`--agents claudecode` 时生效）：根目录 `CLAUDE.md`（`managed` 模式备份后注入，隐身模式不触碰原跟踪文件）、核心技能与非破坏性 `steward.mjs` 钩子配置 |
| `.agent/`、`.workbuddy/`、`.deepseek/`、`.hermes/` | 多宿主适配层：分别对应 **Antigravity**（`.agent/rules/`、`.agent/workflows/`、`.agent/skills/`、`.antigravity/mcp.json`）、**WorkBuddy**（`.workbuddy/`）、**DeepSeek Harness**（`.deepseek/harness.json`）与 **Hermes**（`.hermes/hermes.json`），均支持 `export-plugin.mjs` 一键导出独立插件包 |
| `specs/` | **唯一权威规格中心**（`project.md`、`glossary.md` 轻量术语表、`adr.md` 简明架构决策记录、`backlog.md`、`current/` 含 3~8 份核心模块白话文档与 `legacy-docs-index.md`、`active/`、`archive/`） |
| `qa/verify-<app>.md` & `qa/reports/` | 项目可复用本地启动/点测/留证剧本（`qa/verify-<app>.md`），以及交付整体测试报告（`YYYY-MM-DD-release-test.md`）与缺陷单（`YYYY-MM-DD-defects.md`）存档目录 |
| `.dev-coach/legacy-archive/<时间戳>/` | 旧项目打包收起的旧文档、冲突旧规则与确认零引用退役目录 + `manifest.json`（含原路径与 SHA-256，支持 `legacy-archive.mjs restore` 一键原路径无损还原；自动加入 `.git/info/exclude` 与 `checkpoint.mjs`/`continue.mjs` 排除列表，仅本机留底不污染业务提交） |
| `.dev-coach/scripts/`（或全局引擎 `~/.dev-coach-engine/`） | 零依赖本地工具箱（共 25 个 CLI 工具 + 16 个 `lib/*.mjs` 含 `global-runtime.mjs` + 15 个 `adapters/*.mjs` + `pet-widget/widget.mjs`）：`full` 模式复制到 `.dev-coach/scripts/`，`global` 模式（`dev-coach init` 默认）共享 `~/.dev-coach-engine/` 并仅在项目保留轻量状态与薄接线；通过 `dev-coach update` 可一键更新全局引擎并自动将旧 `full` 项目瘦身为 `global` |
| `clients/pet-shell/` | **跨平台零编译桌面悬浮桌宠客户端**（`bridge.mjs`、`index.html`、`launcher.mjs`、`linux-gtk-pet.py`、`README.md`、`src-tauri/tauri.conf.json`）：Ubuntu 使用系统 GTK3+WebKit2 透明无边框置顶窗口，Windows 使用 Edge/Chrome `--app` + Win32 置顶小窗，均直连 `127.0.0.1:4174/pet-shell`（可折叠为迷你桌宠球并一键打开总看板） |
| `.dev-coach/config.json`、`milestone-progress.json` & `milestones/<slug>.json` | `/dc-init` 持久化配置（含 `commandStyle`）与按里程碑 `<slug>` 隔离的任务/子分身实时进度状态文件（均已排除出 Git 检查点） |
| `.dev-coach/reports/takeover-report.md` | 接续接管后生成的白话《接盘交底报告》 |
| 业务源码 / 配置 / 真相源 / `outputs/` / `.runtime/` | **原位保护不动**：正在运行的源码、配置、SQL/OpenAPI/依赖清单等真相源、被代码硬编码引用文件及运行产物目录原位保留并在 `README.md` 与 `AGENTS.md` 标明边界 |

---

## 七、常用本地工具命令（全部零外部依赖）

```bash
# 1. 一键环境与多端嵌套就绪体检（支持 --json 与确认后安全升级 --fix-codex）
node .dev-coach/scripts/doctor.mjs --json

# 2. 初始化配置、指令风格离线互切与多里程碑进度管理
node .dev-coach/scripts/progress.mjs get-config --json
node .dev-coach/scripts/progress.mjs status --slug <slug> --json
node .dev-coach/scripts/progress.mjs list-milestones --json
node .dev-coach/scripts/progress.mjs switch-milestone --slug <slug>
node .dev-coach/scripts/command-style.mjs --set pinyin   # 或 --set en / --set both

# 3. 检查 S/M/L 分级、顺序规格门禁与基于 git diff 的 plan.md 爆炸半径硬门禁
node .dev-coach/scripts/spec-check.mjs
node .dev-coach/scripts/spec-check.mjs --lane s --require-approved --json
node .dev-coach/scripts/spec-check.mjs <slug> --stage apply --require-approved
node .dev-coach/scripts/spec-check.mjs <slug> --check-scope --json
node .dev-coach/scripts/spec-check.mjs <slug> --check-focus --json
node .dev-coach/scripts/progress.mjs init-config --scope-profile personal --json

# 4. 检查交付测试报告完整性与 P0/P1 阻断门禁
node .dev-coach/scripts/qa-check.mjs
node .dev-coach/scripts/qa-check.mjs --require-pass

# 5. 人类可读“时光机”检查点（保存 / 查看 / 无损回退）
node .dev-coach/scripts/checkpoint.mjs save "完成首页布局"
node .dev-coach/scripts/checkpoint.mjs list
node .dev-coach/scripts/checkpoint.mjs restore devcoach-cp-001

# 6. 启动单项目看板 (4173) 与多项目共享 Hub 控制中心 (4174) / 可选桌面桌宠桥接 (P1)
node .dev-coach/scripts/board.mjs
node .dev-coach/scripts/hub.mjs --port 4174 --project .
node clients/pet-shell/bridge.mjs --hub-url http://127.0.0.1:4174 --json

# 7. G1–G5 上下文管家引擎 CLI（阶段锁、前提证伪、事件评估与指导卡动作）
node .dev-coach/scripts/steward.mjs status --json
node .dev-coach/scripts/steward.mjs phase --enter apply --json
node .dev-coach/scripts/steward.mjs premise --note "已证伪原假设，改为检查真实边界" --json

# 8. PP-01–PP-09 新手九大防踩坑工程门禁速查
node .dev-coach/scripts/doctor.mjs --day0 --json                                 # PP-08 Day-0 环境诊断
node .dev-coach/scripts/doctor.mjs --check-3p --json                               # PP-04 P1 第三方 OAuth/支付/Webhook/OSS 清单
node .dev-coach/scripts/deploy-gate.mjs --target-platform vercel --json            # PP-01 上线存储/CORS/TLS/日志脱敏门禁
node .dev-coach/scripts/db-guard.mjs inspect-command "DROP TABLE users" --json     # PP-02 删库拦截 + snapshot + P1 staging-dry-run
node .dev-coach/scripts/security-gate.mjs --target . --json                        # PP-03 静态 5 规则 + P1 --probe-url 动态鉴权/IDOR
node .dev-coach/scripts/packaging-gate.mjs --platform desktop --target . --json    # PP-04 P2 非 Web（小程序/桌面/MV3/移动端）打包门禁
node .dev-coach/scripts/ui-lint.mjs --target . --json                              # PP-05 prototype.html Token/防 AI 味检查
node .dev-coach/scripts/visual-audit.mjs --html specs/active/demo/prototype.html --json  # PP-05 P1 375/768/1440 多视口响应式与对比度审计
node .dev-coach/scripts/version-guard.mjs snapshot --json                          # PP-06 锁文件摘要 + check-imports + P1 live-docs
node .dev-coach/scripts/perf-and-arch-check.mjs --check-budgets --probe-n-plus-one --json # PP-09 P2 耦合度/复杂度/Bundle/N+1/内存探针

# 9. 两阶段接续开发命令行工具（analyze / takeover 需从套件源目录运行，mode / clean-check / shell-off 在目标项目运行）
node <套件目录>/kit/tools/continue.mjs analyze --source <仓库地址或本地目录> [--direction "<接续方向>"] [--json]
node <套件目录>/kit/tools/continue.mjs takeover --source <仓库地址或本地目录> [--target <目录>] [--base-dir <目录>] [--direction "<方向>"] [--mode stealth|managed] [--agents cursor,codex,claudecode,agents] [--skip-probe] [--no-hub] [--json]
node .dev-coach/scripts/continue.mjs mode --target . --set managed
node .dev-coach/scripts/continue.mjs mode --target . --set stealth
node .dev-coach/scripts/continue.mjs env-wizard --target . [--skip-net] --json
node .dev-coach/scripts/continue.mjs clean-check --target .
node .dev-coach/scripts/continue.mjs shell-off --target . [--archive-dir <外部归档目录>]

# 10. 一键检查与更新 GitHub 最新版套件
node .dev-coach/scripts/update.mjs --check
node .dev-coach/scripts/update.mjs [--source <GitHub仓库地址>] [--branch <分支名>] [--force]

# 11. 文档防漂移检查、存量文档/Git动机盘点与周期性热点深模块巡检（只读）
node .dev-coach/scripts/doc-sync.mjs check --strict --json
node .dev-coach/scripts/doc-sync.mjs scan-legacy --json
node .dev-coach/scripts/doc-sync.mjs hotspots --json

# 12. 多会话并发写代码时的 Git worktree 物理隔离管理
node .dev-coach/scripts/worktree.mjs create --slug <slug>
node .dev-coach/scripts/worktree.mjs list --json
node .dev-coach/scripts/worktree.mjs remove --slug <slug> [--delete-branch] [--force]

# 13. 旧文档/旧规则/确认退役目录安全归档与一键无损还原（支持代码引用拦截与 stealth 复制快照）
node .dev-coach/scripts/legacy-archive.mjs scan --json
node .dev-coach/scripts/legacy-archive.mjs archive [--mode move|copy] [--include-retired <目录>] [--skip <路径>] --json
node .dev-coach/scripts/legacy-archive.mjs list --json
node .dev-coach/scripts/legacy-archive.mjs restore [--id <时间戳>] [--force] --json

# 14. 多宿主独立插件包导出、零依赖 Stdio MCP Server 与 Git pre-commit 硬门禁
node kit/tools/export-plugin.mjs --host all --out /tmp/dev-coach-plugins --json
node kit/tools/mcp-server.mjs --project .
node .dev-coach/scripts/git-hook.mjs install --target . --json
```

---

## 八、套件源仓库本地自检与端到端验证

如果你正在维护或验证本套件仓库自身，可直接运行以下命令（零外部依赖）：

```bash
# 1. 仓库完整性、语法、技能规范与禁词审计
node scripts/repo-check.mjs

# 2. 日常极速门禁（30 秒内：repo-check + 离线 Skill 评测 + smoke 冒烟切片）
npm run test:fast   # Windows PowerShell 可用 npm.cmd run test:fast

# 3. 并发域端到端测试执行器（基于 Node.js 内置 node:test，按能力域拆分为 scripts/tests/*.test.mjs）
node scripts/test-runner.mjs --suite=all
# 兼容入口（自动委托 scripts/test-runner.mjs 并发执行）：
node scripts/e2e-test.mjs
node scripts/e2e-continue.mjs
node scripts/e2e-workflow-suite.mjs
# 也可按需单独运行既有回归、接续开发或快速冒烟子集：
node scripts/e2e-test.mjs --suite=existing
node scripts/e2e-test.mjs --suite=continue
node scripts/test-runner.mjs --suite=fast

# 4. 核心真实新手场景 Skill 行为评测（S1–S12，默认 100% 离线并发；--live 按需调用真实 Codex/OpenAI 采样）
node scripts/eval-skills.mjs
npm run eval        # Windows PowerShell 可用 npm.cmd run eval
npm run eval:live   # 显式触发真实 LLM 采样评测（L1–L4）

# 5. 一键运行全量检查（Windows PowerShell 如受脚本策略限制可使用 npm.cmd test）
npm test
```

更多内部原理与设计规范见 [docs/architecture.md](docs/architecture.md)。
