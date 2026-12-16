# Dev Coach — 新手科学 AI 开发助手

一套**零外部依赖、单仓库自举**的科学 AI 开发辅助套件，专为 **Cursor** 与 **Codex** 设计。  
让零基础或刚接触 AI 编程的开发者，用最自然的大白话就能走完“一键体检配置 → 需求讨论 → 自适应原型反复调整与确认 → 架构讨论与确认 → 里程碑方案确认 → 里程碑分身管家推进 & 实时进度同步 → 验收归档 & 下一里程碑 / 交付测试”的完整工程闭环，彻底告别“AI 越改越乱、改完白屏不会回退”。

---

## 一、一句话自动部署 & `/dc-init` 首次配置（在任意项目中直接对 AI 说）

在 **Cursor** 或 **Codex** 中打开你的新项目或已有项目，把下面这句话发给它（将 `<你的GitHub仓库地址>` 替换为你的实际仓库链接）：

```text
请从 <你的GitHub仓库地址> 拉取开发助手，严格按照仓库里的 BOOTSTRAP.md 在当前项目空间自动部署并完成体检，部署完成后直接带我开始下一步。
```

部署完成后，所有快捷指令统一以 `dc-` 开头；在对话中输入统一初始化入口 `/dc-init`（Codex 也支持 `$dc-init`），AI 会自动完成：
1. **一键环境与多端嵌套体检**（检查 Node/Git、仓库形态、已安装适配端、套件完整性及 Cursor/Codex 协作嵌套配置）；
2. **几道带 `(推荐)` 选项的白话选择题**（**当前使用的 AI 工具 `--agents codex|cursor|cursor,codex`**——自动只保留你选的工具配置并清理未用的一端、项目形态 `ui` 界面类 / `non-ui` 非界面类、托管模式 `managed`/`stealth`、**指令风格 `pinyin` 拼音版 / `en` 英文版 / `both` 双套并行**、是否开启里程碑管家 `coach-manager` 与进度同步偏好），持久化写入 `.dev-coach/config.json` 与 `specs/project.md`，并自动裁剪清理未用端与未选中指令风格文件（日后随时可重跑 `/dc-init` 或 `command-style.mjs` 离线无损互切；若启用 Codex 且需开启两层嵌套，征得同意后再安全运行 `doctor.mjs --fix-codex`）；
3. **已有项目一站式盘查、归档与规范重塑（纯新手友好，1 卡确认即执行）**：AI 主动调用 `continue.mjs analyze --source . --json`、`doc-sync.mjs scan-legacy --json` 与 `legacy-archive.mjs scan --json` 查清源码硬编码引用、入口与运行产物边界后，只展示 **1 张精简白话总结卡**：确认后在 `managed` 模式下先打 Git 保护检查点并将冲突旧规则、旧文档、纯文档目录及确认零引用的退役目录移至 `.dev-coach/legacy-archive/<时间戳>/`（自动写入 `.git/info/exclude`，附 `manifest.json` 支持一键 `restore`），同时生成/重塑根目录约 30 行极简 `README.md`、两层精简 `AGENTS.md`（先备份 `before-reshape`）、核真后的 `specs/project.md` 与 3~8 份 `specs/current/<模块>.md` + `legacy-docs-index.md`，最后自动跑项目冒烟/测试验证未弄坏（若 `stealth` 隐身模式则安全降级为复制快照进 `.dev-coach/legacy-archive/` 与写入 `.dev-coach/AGENTS.dev-coach.md`，不动原跟踪文件）；
4. **自然衔接开工**：全新项目自动按 `kit/specs-init/readme-nav.md` 生成约 30 行 `README.md` 骨架（`managed` 模式）并直接进入需求讨论；已有项目完成规范重塑后直接推进新需求，后续日常开发用 `/dc-tongbu`（`/dc-sync`）防文档漂移。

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
3. **原型 → 架构 → 里程碑三道硬门禁（先拍板再动手）**：
   - **需求边界（`brief.md`）**：明确做什么、不做什么、3~5 条白话验收标准，以及本次的`原型需求`（`界面原型` / `文字原型` / `免原型`）。
   - **按需原型（`prototype.md` / `prototype.html`）**：按**本次具体改动**判定——仅界面变更生成可点按的零 CDN 网页原型（`prototype.html`）；命令行/接口/流程类非界面变更生成文字流程图与输入输出示例（禁止生成 `prototype.html`）；纯数据库改造、数据入库/迁移、后端内部重构或脚本维护在 `brief.md` 标为`免原型`，**直接跳过原型门禁直通架构讨论**；需要原型时支持无限轮修改直到你点头确认。
   - **白话架构（`architecture.md`）**：原型确认后，用人话讨论模块分工与数据流向（已有项目直接沿用现有技术栈不重新锁定；仅全新空白项目自动锁定成熟黄金技术栈，不考新手），确认后再往下走。
   - **结构化里程碑方案（`milestone.md` + `plan.md` + `changes.md`）**：架构确认前会比对其他 `specs/active/*/plan.md` 提示潜在冲突，确认后输出**本里程碑解决哪些需求**及**本里程碑开启哪些开发任务**。**未确认原型不讨论架构，未确认架构不生成最终里程碑，未确认里程碑严禁写任何业务代码！**
4. **里程碑分身管家（`coach-manager`）推进 + 同目录并发护栏 + 实时进度**：
   - **主对话只留讨论，底层执行不刷屏**：确认里程碑后先核对是否存在其他 `in_progress` 里程碑（**严禁在同一工作目录并发写多个里程碑的业务代码**，需等待或使用 `worktree.mjs create --slug <slug>` 物理隔离），随后交由 `coach-manager` 统筹 `coach-explorer`（只读侦察）、`coach-worker`（隔离切片 TDD）与 `coach-verifier`（独立审查 + 只读 `doc-sync.mjs check`），严格控制爆炸半径、拒绝垃圾代码、每切片自动存档检查点并执行 3 轮错误熔断。
   - **双端宿主自适应**：Codex 通过 `.codex/config.toml`（`max_depth = 2`、`max_concurrent_threads_per_session = 6`）原生支持两层嵌套与波次同步；Cursor 桌面端支持 1 层 `Task` 嵌套；若处于 Cursor CLI 或 `max_depth = 1` 等受限环境，自动**静默降级**为扁平波次推进，绝不报错卡死。
   - **实时进度同步**：通过 `progress.mjs` 显式带 `--slug <slug>` 将各里程碑状态隔离写入 `.dev-coach/milestones/<slug>.json`（兼容 `.dev-coach/milestone-progress.json`），支持 `list-milestones` / `switch-milestone` 切换，配合 `board.mjs` 浏览器看板每 2 秒自动轮询刷新，同时在主对话按波次播报精简进度卡。
5. **里程碑证据验收与防漂移归档**：AI 必须给出真实测试/构建证据与 3~5 条白话验收步骤；你确认通过后，变更说明合并进 `specs/current/`，当前提案归档至 `specs/archive/`，并自动运行 `doc-sync.mjs check --json` 验证文档与代码同步无漂移。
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
   - 助手只读分析项目用途、技术栈、目录结构、启动/测试方式、环境缺口、现状问题，以及**原项目存量 Markdown 文档（`legacyDocs`）与准文档真相源（OpenAPI/Swagger、数据库 Schema、`.env.example`、`docker-compose`、`Makefile`、依赖清单等）的陈旧预警**，并用最多 3 个带 `(推荐)` 选项的白话选择题帮你定好接续方向。**此阶段绝不写入目标项目，也绝不提前改代码。**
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
| `.cursor/rules/dev-coach.mdc`、`qa-coach.mdc` & `.cursor/skills/` | Cursor 原生规则与核心技能（9 个内部路由技能 + `dc-init` + 5 组按 `commandStyle` 渲染的 `dc-*` 技能，默认 `both` 共 20 个，选定单一风格后为 15 个；在 `/dc-init` 选择单端时自动裁剪未用端） |
| `.cursor/agents/{coach-manager,coach-explorer,coach-worker,coach-verifier}.md` | Cursor 原生里程碑管理分身、只读侦察、隔离切片开发与独立审查子分身 |
| `.cursor/commands/dc-*.md` | Cursor 原生 `/dc-init` 及按 `commandStyle` 生效的 `dc-` 命令入口（默认 `both` 11 个，选定 `pinyin`/`en` 后 6 个） |
| `.codex/skills/`、`.codex/agents/` & `.codex/config.toml` | Codex 原生技能（同步支持 `$dc-init` 等命令，默认 `both` 共 20 个、单风格 15 个）、4 个子分身配置与多 Agent 两层嵌套配置（`max_depth = 2`、`max_concurrent_threads_per_session = 6`） |
| `specs/` | **唯一权威规格中心**（`project.md`、`backlog.md`、`current/` 含 3~8 份核心模块白话文档与 `legacy-docs-index.md`、`active/`、`archive/`） |
| `qa/reports/` | 交付整体测试报告（`YYYY-MM-DD-release-test.md`）与缺陷单（`YYYY-MM-DD-defects.md`）存档目录 |
| `.dev-coach/legacy-archive/<时间戳>/` | 旧项目打包收起的旧文档、冲突旧规则与确认零引用退役目录 + `manifest.json`（含原路径与 SHA-256，支持 `legacy-archive.mjs restore` 一键原路径无损还原；自动加入 `.git/info/exclude` 与 `checkpoint.mjs`/`continue.mjs` 排除列表，仅本机留底不污染业务提交） |
| `.dev-coach/scripts/` | 零依赖本地工具箱（共 12 个：体检、多里程碑进度状态管理、指令风格切换、顺序规格门禁、文档防漂移同步 `doc-sync.mjs`、安全归档与还原 `legacy-archive.mjs`、并行工作树隔离 `worktree.mjs`、交付测试门禁 `qa-check.mjs`、接续引擎、GitHub 更新器、时光机检查点、自动轮询看板） |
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

# 3. 检查顺序规格门禁（按 brief -> prototype -> architecture -> milestone -> apply 逐关校验）
node .dev-coach/scripts/spec-check.mjs
node .dev-coach/scripts/spec-check.mjs <slug> --stage apply --require-approved

# 4. 检查交付测试报告完整性与 P0/P1 阻断门禁
node .dev-coach/scripts/qa-check.mjs
node .dev-coach/scripts/qa-check.mjs --require-pass

# 5. 人类可读“时光机”检查点（保存 / 查看 / 无损回退）
node .dev-coach/scripts/checkpoint.mjs save "完成首页布局"
node .dev-coach/scripts/checkpoint.mjs list
node .dev-coach/scripts/checkpoint.mjs restore devcoach-cp-001

# 6. 启动本地浏览器 6 阶段自动轮询看板（每 2 秒刷新里程碑与子分身进度，127.0.0.1）
node .dev-coach/scripts/board.mjs

# 7. 两阶段接续开发命令行工具（analyze / takeover 需从套件源目录运行，mode / clean-check / shell-off 在目标项目运行）
node <套件目录>/kit/tools/continue.mjs analyze --source <仓库地址或本地目录> [--direction "<接续方向>"] [--json]
node <套件目录>/kit/tools/continue.mjs takeover --source <仓库地址或本地目录> [--target <目录>] [--base-dir <目录>] [--direction "<方向>"] [--mode stealth|managed] [--agents cursor,codex] [--skip-probe] [--json]
node .dev-coach/scripts/continue.mjs mode --target . --set managed
node .dev-coach/scripts/continue.mjs mode --target . --set stealth
node .dev-coach/scripts/continue.mjs clean-check --target .
node .dev-coach/scripts/continue.mjs shell-off --target . [--archive-dir <外部归档目录>]

# 8. 一键检查与更新 GitHub 最新版套件
node .dev-coach/scripts/update.mjs --check
node .dev-coach/scripts/update.mjs [--source <GitHub仓库地址>] [--branch <分支名>] [--force]

# 9. 文档防漂移检查与存量文档/真相源核真盘点（只读）
node .dev-coach/scripts/doc-sync.mjs check --strict --json
node .dev-coach/scripts/doc-sync.mjs scan-legacy --json

# 10. 多会话并发写代码时的 Git worktree 物理隔离管理
node .dev-coach/scripts/worktree.mjs create --slug <slug>
node .dev-coach/scripts/worktree.mjs list --json
node .dev-coach/scripts/worktree.mjs remove --slug <slug> [--delete-branch] [--force]

# 11. 旧文档/旧规则/确认退役目录安全归档与一键无损还原（支持代码引用拦截与 stealth 复制快照）
node .dev-coach/scripts/legacy-archive.mjs scan --json
node .dev-coach/scripts/legacy-archive.mjs archive [--mode move|copy] [--include-retired <目录>] [--skip <路径>] --json
node .dev-coach/scripts/legacy-archive.mjs list --json
node .dev-coach/scripts/legacy-archive.mjs restore [--id <时间戳>] [--force] --json
```

---

## 八、套件源仓库本地自检与端到端验证

如果你正在维护或验证本套件仓库自身，可直接运行以下命令（零外部依赖）：

```bash
# 1. 仓库完整性、语法、技能规范与禁词审计
node scripts/repo-check.mjs

# 2. 在干净临时目录中模拟完整本地拉取、部署与工具链/接续开发全流程端到端测试
node scripts/e2e-test.mjs
node scripts/e2e-continue.mjs
node scripts/e2e-workflow-suite.mjs
# 也可按需单独运行既有套件回归或接续开发专项套件：
node scripts/e2e-test.mjs --suite=existing
node scripts/e2e-test.mjs --suite=continue

# 3. 一键运行全部检查（Windows PowerShell 如受脚本策略限制可使用 npm.cmd test）
npm test
```

更多内部原理与设计规范见 [docs/architecture.md](docs/architecture.md)。
