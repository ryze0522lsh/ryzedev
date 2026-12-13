# Dev Coach — 新手科学 AI 开发助手

一套**零外部依赖、单仓库自举**的科学 AI 开发辅助套件，专为 **Cursor** 与 **Codex** 设计。  
让零基础或刚接触 AI 编程的开发者，用最自然的大白话就能走完“理清需求 → 确认方案 → 小步可验证实现 → 证据验收 → 安全回滚”的完整工程闭环，彻底告别“AI 越改越乱、改完白屏不会回退”。

---

## 一、一句话自动部署（在任意项目中直接对 AI 说）

在 **Cursor** 或 **Codex** 中打开你的新项目或已有项目，把下面这句话发给它（将 `<你的GitHub仓库地址>` 替换为你的实际仓库链接）：

```text
请从 <你的GitHub仓库地址> 拉取开发助手，严格按照仓库里的 BOOTSTRAP.md 在当前项目空间自动部署并完成体检，部署完成后直接带我开始下一步。
```

---

## 二、5 步科学开发闭环（外简内严）

1. **意图自动路由**：你不需要记住任何命令，只管用大白话提需求、说问题或要求回退版本，AI 会自动匹配对应的科学工作流。
2. **决策树白话追问**：写代码前，AI 每次最多问 3 个带`(推荐)`默认选项的生活化选择题，帮你提前排掉模糊需求与边界坑。
3. **轻量文档确认门禁**：在 `specs/active/<功能名>/` 生成 `brief.md`（做什么/不做什么/怎么验收）、`plan.md`（锁死技术栈 + 明确修改范围 + 切片任务清单）、`changes.md`（行为变化）。**你确认前，AI 绝对不准动手写业务代码。**
4. **垂直切片 TDD + 子分身并行提效 + 护栏控制**：每次只做一个端到端可见的小切片（先写失败验证 → 最少干净代码跑通 → 精简整理），严格控制修改文件范围，拒绝垃圾占位代码；遇到多模块摸底或文件不重叠的独立切片时，自动派发内置子分身（`coach-explorer` 只读侦察 / `coach-worker` 隔离并行开发 / `coach-verifier` 独立只读审查）提速，并由主助手统一集成、校验并自动保存人类可读检查点；同一报错连续自修超 3 轮立即熔断并给出白话建议。
5. **证据验收与文档归档**：AI 必须给出真实的运行/测试结果和 3~5 条白话验收步骤；你确认通过后，变更说明会合并进 `specs/current/` 作为项目长期真相，当前任务包归档至 `specs/archive/`。

---

## 三、交付整体测试（`/ceshijiaofu`）

开发完成准备整体上线交付时，只需在 **Cursor** 或 **Codex** 中直接输入：

```text
/ceshijiaofu
```
（Codex 也支持使用 `$ceshijiaofu` 触发）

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

> **配套使用说明**：当前阶段 `/ceshijiaofu` 交付测试助手作为 Dev Coach 的配套组件一并部署（暂不做单独部署到未使用过开发助手的外部项目，后续版本再支持独立部署）。

---

## 四、接续开发助手（接盘 GitHub 仓库或本机老项目）

当你拿到一个 GitHub 仓库地址或本机已有的老项目文件夹想接着开发时，可直接使用**两阶段接续命令**（Cursor 用 `/`、Codex 用 `$`）：

1. **第 1 阶段：只读摸底定方向（`/jiexufenxi` / `$jiexufenxi`）**
   - 直接输入 `/jiexufenxi <GitHub地址或本机目录>`（Codex 用 `$jiexufenxi`）。
   - 助手只读分析项目用途、技术栈、目录结构、启动/测试方式、环境缺口与现状问题，并用最多 3 个带 `(推荐)` 选项的白话选择题帮你定好接续方向。**此阶段绝不写入目标项目，也绝不提前改代码。**
2. **第 2 阶段：拉取/接管并正式开发（`/jiexukaifa` / `$jiexukaifa`）**
   - 确认方向后输入 `/jiexukaifa`（Codex 用 `$jiexukaifa`）：
     - 若是远程仓库且未指定本地保存目录，默认自动拉取到当前工作区下的**仓库同名文件夹**（指定了目标目录则以指定目录为准）。
     - 若是本机老项目文件夹，直接安全接入（同时兼容未初始化 Git、0 提交空仓库、脏工作区，以及原本已跟踪 `AGENTS.md` 的目录，不破坏原文件）。
   - **默认本机隐身托管（`stealth`）**：通过 `.git/info/exclude` 隐藏助手文件，**不修改原项目 `.gitignore`**，**不修改已跟踪 `AGENTS.md`**（守则存入 `.dev-coach/AGENTS.dev-coach.md`），`git status` 保持干净。
   - **底片快照 + 独立分支 + 基线试跑**：自动打好 `devcoach-orig-snapshot` 原始底片快照并新建 `devcoach/continue-*` 独立工作分支（不动原默认主干）；在安全前提下试跑原版构建/测试并跳过常驻服务，生成 `specs/` 可用规格与白话《接盘交底报告》（`.dev-coach/reports/takeover-report.md`，明确区分“原项目已有问题”与“后续接续改动”）。
   - **模式切换与零污染交差**：需要长期写入团队仓库时可随时切换为“完整纳管模式（`managed`）”；交差归还前支持一键执行 `clean-check` 零污染检查与 `shell-off` 一键脱壳清理。

---

## 五、GitHub 更新后一键同步（`/gengxin` / `$gengxin`）

当开发助手在 GitHub 仓库发布新版本或新功能后，你无需重新新建项目或手动复制文件，在**已安装本套件的任意项目**中直接输入：

```text
/gengxin
```
（Codex 也支持使用 `$gengxin`，或直接用大白话对 AI 说“检查助手更新 / 更新开发助手”）

更新机制会自动完成以下保护与同步：
1. **自动记住更新源**：通过 `BOOTSTRAP.md` 或 `/jiexukaifa` 部署时会自动记录来源仓库与当前提交版本，后续直接 `/gengxin` 即可无参检查并更新（若为早先版本部署的老项目，首次执行时可通过 `--source <GitHub仓库地址>` 指定一次，之后会自动记住）。
2. **零覆盖保护业务数据**：只更新套件自身的规则、技能、命令与 `.dev-coach/scripts/` 工具，**绝不覆盖**业务源码、`specs/`（`project.md`、`current/`、`active/`、`archive/`）、`qa/reports/` 与自定义 `.codex/config.toml`。
3. **保留既有托管模式**：原项目处于 `stealth`（本机隐身托管）或 `managed`（完整纳管）模式均保持不变；若新版套件移除了旧辅助文件，仅自动清理未改动过的旧文件，用户本地改过的文件会保留。
4. **命令行直接用法**：
   ```bash
   node .dev-coach/scripts/update.mjs --check        # 只检查远端是否有新版本
   node .dev-coach/scripts/update.mjs                # 拉取并同步最新套件并自动体检
   node .dev-coach/scripts/update.mjs --force        # 强制重新同步修复受管文件
   ```
   > 若是从早先尚未内置 `update.mjs` 的老版本首次升级，可临时克隆最新版仓库运行一次 `node .dev-coach-tmp/scripts/bootstrap.mjs --target . --source <GitHub仓库地址>` 后删除 `.dev-coach-tmp`，此后即可永久使用 `/gengxin` 更新。

---

## 六、自动部署后会在项目里生成什么？

| 目录 / 文件 | 用途说明 |
| :--- | :--- |
| `AGENTS.md`（或隐身模式 `.dev-coach/AGENTS.dev-coach.md`） | 注入跨工具通用的开发守则（`dev-coach`）与交付测试守则（`qa-coach`），保留原有内容（隐身模式下绝不修改原仓库已跟踪 `AGENTS.md`） |
| `.cursor/rules/dev-coach.mdc`、`qa-coach.mdc` & `.cursor/skills/` | Cursor 原生规则与 12 个开发/接续/更新/交付测试技能（含 `08-subagent-dispatch` 子分身派发） |
| `.cursor/agents/{coach-explorer,coach-worker,coach-verifier}.md` | Cursor 原生只读侦察、隔离切片开发与独立审查子分身 |
| `.cursor/commands/{jiexufenxi,jiexukaifa,gengxin,ceshijiaofu}.md` | Cursor 原生 `/jiexufenxi`、`/jiexukaifa`、`/gengxin`、`/ceshijiaofu` 命令入口 |
| `.codex/skills/`、`.codex/agents/` & `.codex/config.toml` | Codex 原生 12 个技能、3 个子分身配置与多 Agent 安全配置 |
| `specs/` | 轻量文档驱动中心（`project.md`、`current/`、`active/`、`archive/`） |
| `qa/reports/` | 交付整体测试报告（`YYYY-MM-DD-release-test.md`）与缺陷单（`YYYY-MM-DD-defects.md`）存档目录 |
| `.dev-coach/scripts/` | 零依赖本地工具箱（体检、规格门禁、交付测试门禁、接续引擎、GitHub 更新器、时光机检查点、可视化面板） |
| `.dev-coach/reports/takeover-report.md` | 接续接管后生成的白话《接盘交底报告》 |

---

## 七、常用本地工具命令（全部零外部依赖）

```bash
# 1. 一键环境与配置体检（校验配套的 dev + qa 模块及接续命令）
node .dev-coach/scripts/doctor.mjs

# 2. 检查当前功能文档是否完整及是否已通过确认门禁
node .dev-coach/scripts/spec-check.mjs

# 3. 检查交付测试报告完整性与 P0/P1 阻断门禁
node .dev-coach/scripts/qa-check.mjs
node .dev-coach/scripts/qa-check.mjs --require-pass

# 4. 人类可读“时光机”检查点（保存 / 查看 / 无损回退）
node .dev-coach/scripts/checkpoint.mjs save "完成首页布局"
node .dev-coach/scripts/checkpoint.mjs list
node .dev-coach/scripts/checkpoint.mjs restore devcoach-cp-001

# 5. 启动本地浏览器可视化进度与时光机面板（127.0.0.1）
node .dev-coach/scripts/board.mjs

# 6. 两阶段接续开发命令行工具（analyze / takeover 需从套件源目录运行，mode / clean-check / shell-off 在目标项目运行）
node <套件目录>/kit/tools/continue.mjs analyze --source <仓库地址或本地目录> [--direction "<接续方向>"] [--json]
node <套件目录>/kit/tools/continue.mjs takeover --source <仓库地址或本地目录> [--target <目录>] [--base-dir <目录>] [--direction "<方向>"] [--mode stealth|managed] [--agents cursor,codex] [--skip-probe] [--json]
node .dev-coach/scripts/continue.mjs mode --target . --set managed
node .dev-coach/scripts/continue.mjs mode --target . --set stealth
node .dev-coach/scripts/continue.mjs clean-check --target .
node .dev-coach/scripts/continue.mjs shell-off --target . [--archive-dir <外部归档目录>]

# 7. 一键检查与更新 GitHub 最新版套件
node .dev-coach/scripts/update.mjs --check
node .dev-coach/scripts/update.mjs [--source <GitHub仓库地址>] [--branch <分支名>] [--force]
```

---

## 八、套件源仓库本地自检与端到端验证

如果你正在维护或验证本套件仓库自身，可直接运行以下命令（零外部依赖）：

```bash
# 1. 仓库完整性、语法、技能规范与禁词审计
node scripts/repo-check.mjs

# 2. 在干净临时目录中模拟完整本地拉取、部署与工具链/接续开发全流程端到端测试
node scripts/e2e-test.mjs
# 也可按需单独运行既有套件回归或接续开发专项套件：
node scripts/e2e-test.mjs --suite=existing
node scripts/e2e-test.mjs --suite=continue

# 3. 一键运行全部检查（Windows PowerShell 如受脚本策略限制可使用 npm.cmd test）
npm test
```

更多内部原理与设计规范见 [docs/architecture.md](docs/architecture.md)。
