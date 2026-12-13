# Dev Coach 架构设计规范

## 1. 设计目标

Dev Coach 解决的核心问题是：**让不熟悉软件工程或 AI 编码规律的开发者，在 Cursor 与 Codex 中无需记忆复杂命令与黑话，即可自动遵循高可靠性工程纪律完成软件开发。**

为此，系统遵循四项基础原则：

1. **零外部依赖自举**：部署脚本与项目内工具全部基于 Node.js 标准库（`fs`、`path`、`http`、`child_process`、`url`），无需安装任何第三方 npm 包，兼容 Windows / macOS / Linux。
2. **外简内严（新手友好 + 工程护栏）**：面向用户只暴露大白话选择题与确认卡；面向 AI Agent 则在底层强制施加门禁、影响范围约束、TDD 循环与熔断机制。
3. **非侵入式适配**：只适配 **Cursor** 与 **Codex**，通过标记区块增量注入与非破坏式复制完成安装，绝不覆盖用户既有业务代码或既有规则。
4. **轻量文档驱动（`specs/`）**：将“长期系统真相”和“当前变更提案”清晰隔离，避免 AI 在多轮对话后遗忘边界条件或破坏已有功能。

---

## 2. 融合方法论与 5 阶段工作流

```text
用户自然语言输入
   │
   ▼
[00-auto-router] 意图分流
   ├─ 接续分析（/jiexufenxi、$jiexufenxi） ──▶ [jiexufenxi] 只读摸底 GitHub/本机老项目 → ≤3 个推荐题对齐方向
   ├─ 接续接管（/jiexukaifa、$jiexukaifa） ──▶ [jiexukaifa] 底片快照 + 独立分支 + 隐身托管 + 基线试跑 + specs/ + 《接盘交底报告》
   │                                            └─▶ 确认 specs/active/<slug>/brief.md 后进入 [03-spec-apply]
   ├─ 套件更新（/gengxin、$gengxin）       ──▶ [gengxin] 调用 update.mjs 检查 GitHub 新版 → 增量同步并保留模式与业务数据
   ├─ 已有项目初探 ──▶ [05-understand-first] 只读摸底 → 更新 specs/project.md & current/
   ├─ 明确故障修复 ──▶ [06-bug-fix] 先复现验证 → 最小根因修复 → 3轮熔断
   ├─ 版本回退/存档 ──▶ [07-time-machine] 调用 checkpoint.mjs 无损切换版本
   └─ 新项目/新功能
         │
         ▼
   [01-grill-beginner] 决策树白话追问（每轮 ≤3 题，带推荐默认项）
         │
         ▼
   [02-spec-propose] 生成 specs/active/<slug>/{brief.md, plan.md, changes.md}
         │           包含：黄金技术栈锁死 + 影响范围(爆炸半径) + 垂直切片清单
         ▼
   ★ 强门禁：spec-check.mjs 校验 + 一页白话确认卡（未确认严禁写代码）
         │
         ▼
   [03-spec-apply] 逐个切片 TDD（红→绿→精简重构）+ 反垃圾代码 + 每切片自动检查点 + 3轮熔断
         │
         ▼
   [04-spec-archive] 运行真实验证给出证据 + 白话验收清单 → 合并至 specs/current/ 并归档到 specs/archive/
```

### 核心工程约束说明
- **黄金技术栈锁死**：避免让新手挑选冷门框架。纯网页工具默认 `Vite + React + Tailwind CSS`，带持久化全栈默认 `Next.js + SQLite`，数据处理/脚本默认 `Python`。
- **最小爆炸半径**：`plan.md` 必须声明要新增/修改的文件清单以及明确禁止顺手改动的文件；执行时若必须越界，需先向用户用白话说明原因并征得同意。
- **反垃圾代码纪律**：严禁使用假数据占位冒充完成、严禁堆砌无意义大段注释、严禁过度抽象与盲目引入重型依赖。
- **3 轮熔断机制**：同一构建或测试错误连续自修超过 3 轮仍未解决，强制暂停并人话说明卡点，推荐通过时光机回退到上一个正常检查点。

---

## 3. 轻量文档驱动目录（`specs/`）生命周期

```text
specs/
├── project.md                  # 项目总览：一句话目标、锁定技术栈、运行与测试命令
├── current/                    # 权威真相：已上线/已验收各模块当前真实行为（<模块>.md）
├── active/                     # 进行中的变更提案
│   └── <feature-slug>/
│       ├── brief.md            # 状态(待确认/已确认)、目标、明确不做、3~5条白话验收标准
│       ├── plan.md             # 锁定技术栈、影响范围(爆炸半径)、垂直切片勾选清单
│       └── changes.md          # 行为增量（## 新增 / ## 修改 / ## 移除）
└── archive/                    # 历史归档（YYYY-MM-DD-<feature-slug>/）
```

- **门禁规则**：`brief.md` 未标记 `状态: 已确认` 前，禁止执行业务代码编写；可通过 `node .dev-coach/scripts/spec-check.mjs <slug> --require-approved` 校验。
- **真相演进**：验收通过后，将 `changes.md` 反映的新增/修改/移除内容合并更新到 `specs/current/<模块>.md`，并将提案目录移入 `specs/archive/`，保证项目文档永不漂移。

---

## 4. Cursor 与 Codex 双端配套模块布局

本仓库采用 **同仓配套双模块（`kit/` 开发助手 + `qa-kit/` 交付测试助手）** 设计，`scripts/bootstrap.mjs` 统一将两套模块配套部署到目标项目（当前阶段暂不做单独部署到未使用过开发助手的项目，后续再规划独立部署）。

为避免 Windows 下创建符号链接的权限问题，统一采用**纯文件复制 + 清单追踪**：

- **共享规则**：根目录 `AGENTS.md` 使用各自独立的标记区块（`<!-- dev-coach:start/end -->` 与 `<!-- qa-coach:start/end -->`）增量注入，重复部署完全幂等，互不覆盖。
- **Cursor**：
  - `.cursor/rules/dev-coach.mdc` 与 `.cursor/rules/qa-coach.mdc`（`alwaysApply: true`；`qa-coach.mdc` 仅在触发 `/ceshijiaofu` 时激活测试流程，平时保持静默）
  - `.cursor/agents/{coach-explorer,coach-worker,coach-verifier}.md`（原生子分身定义：只读侦察、文件隔离并行开发、独立只读审查）
  - `.cursor/commands/jiexufenxi.md`、`.cursor/commands/jiexukaifa.md`、`.cursor/commands/gengxin.md`、`.cursor/commands/ceshijiaofu.md`（原生 `/` 弹窗命令入口）
  - `.cursor/skills/<skill-name>/SKILL.md`（12 个开发/接续/更新/子分身派发技能 + `ceshijiaofu` 交付测试技能，共 13 个技能）
- **Codex**：
  - `.codex/skills/<skill-name>/SKILL.md`（12 个开发/接续/更新/子分身派发技能 + `ceshijiaofu` 交付测试技能，共 13 个技能，支持 `$jiexufenxi`、`$jiexukaifa`、`$gengxin`、`$ceshijiaofu` 与 `AGENTS.md` 声明的 `/` 命令触发）
  - `.codex/agents/{coach-explorer,coach-worker,coach-verifier}.toml`（与 `.codex/config.toml` 中的 `[features] multi_agent = true` 与 `[agents.*]` 注册配套）
  - `.codex/config.toml`（仅当目标项目尚无该文件时写入默认安全与多 Agent 配置）

### 隐身托管（`stealth`）与完整纳管（`managed`）双模式架构

- **本机隐身托管模式（`stealth`，接续开发默认）**：
  - 通过 `.git/info/exclude` 内的 `# dev-coach-stealth:start` ... `# dev-coach-stealth:end` 区块屏蔽 `.dev-coach/`、`.cursor/`、`.codex/`、`specs/`、`qa/`、`.dev-coach-tmp/`（以及按需屏蔽新建的 `AGENTS.md`），**绝不修改原项目 `.gitignore`**，保持 `git status --porcelain` 干净。
  - 若原仓库已跟踪（或存在未跟踪的）`AGENTS.md`，绝不破坏或改写原文件，而是将开发与测试守则写入 `.dev-coach/AGENTS.dev-coach.md`，并在 `.dev-coach/backups/AGENTS.md.orig` 与 `.dev-coach/continue-state.json` 记录托管状态。
- **完整纳管模式（`managed`）**：
  - 移除 `.git/info/exclude` 隐身排除区块，在根目录 `AGENTS.md` 幂等注入 `<!-- dev-coach:start/end -->` 与 `<!-- qa-coach:start/end -->` 标记区块（保留原内容），适合决定长期将辅助配置提交到团队仓库时使用。

---

## 5. 交付整体测试闭环（`/ceshijiaofu` / `qa-kit/`）

交付测试助手与开发助手配套使用，遵循**“协议松耦合、裁判独立、只测不改”**原则，无缝衔接 `specs/project.md` 与 `specs/current/`：

1. **基准自适应**：优先读取 `specs/project.md` 与 `specs/current/`；若当前项目尚未完成 `specs/current/` 建档，则只读扫描源码、配置与入口自动推导核心功能清单。
2. **全量验证 + 跨模块边界排查**：真实执行构建、Lint、全部自动化测试，并覆盖主链路端到端、空值边界、刷新持久化、跨模块回归与错误兜底。
3. **Web 与 Windows 桌面实操能力自动探测**：按“协议/控件树优先、纯视觉 Computer Use 兜底、无工具优雅降级”策略探测本机 MCP 或宿主操控能力（Web：`@playwright/mcp` + `chrome-devtools-mcp` / `Midscene.js`；Windows 桌面：`Windows-MCP` UI Automation / `UI-TARS`）。所有实操严格隔离在被测应用窗口与本机测试地址（`127.0.0.1` / `localhost`）内，测完关闭临时进程，并将截图证据保存至 `qa/reports/artifacts/`；未配工具时优雅降级并提示人工终检。
4. **只测不改与缺陷单落盘**：测试期间严禁修改业务源码、测试源码、构建/生产配置或数据库/数据文件（仅允许写入 `qa/reports/`）；完整报告写入 `qa/reports/YYYY-MM-DD-release-test.md`（同日复测递增 `-2`、`-3`），存在缺陷时同时按 `P0`（阻断）/ `P1`（严重）/ `P2`（建议）分级输出专用缺陷单 `qa/reports/YYYY-MM-DD-defects.md`。
5. **门禁自检与确认后修复回流**：通过 `qa-check.mjs` 校验报告完整性、结论一致性与阻断项；未经用户明确确认严禁切入修复流程，待用户确认后再转入 `06-bug-fix` 修复，修完建议新开干净会话重新输入 `/ceshijiaofu` 复测。

---

## 6. 本地零依赖工具链（`.dev-coach/scripts/`）

1. **`checkpoint.mjs`**：封装 Git 提交与标签（`devcoach-cp-001` 起递增），使用参数数组调用 `execFileSync`，支持自动初始化仓库、无全局 Git 用户配置时兜底本地作者信息、回退前自动创建备份点，且通过 `read-tree` + 新建回退提交保证 **永不进入 detached HEAD 状态**。
2. **`spec-check.mjs`**：校验 `specs/` 骨架与 `specs/active/<slug>/` 三件套完整性、确认状态及 `plan.md` 切片完成进度。
3. **`qa-check.mjs`**：校验 `qa/reports/` 目录、交付测试报告必备章节与 `结论` 行一致性（存在未关闭 `P0` 时必须为 `暂不建议交付`，存在未关闭 `P1` 时不得为 `建议交付`），自动忽略 `*-defects*.md` 缺陷单文件，支持 `--require-pass` 与 `--json`。
4. **`doctor.mjs`**：校验 `.dev-coach/state.json` 中配套 `modules`（`dev` + `qa`）和 `adapters`，一键检查 Node/Git 环境、双端适配文件、接续命令/技能（`jiexufenxi` / `jiexukaifa`）、更新命令/技能（`gengxin`）、隐身托管规则副本（`.dev-coach/AGENTS.dev-coach.md`）、目录骨架及工具脚本完备性（含 `continue.mjs` 与 `update.mjs`）。
5. **`board.mjs`**：仅监听 `127.0.0.1` 的纯离线单页本地看板服务，可直观查看开发阶段、活跃方案、文档预览及一键保存/恢复检查点。
6. **`continue.mjs`**：零外部依赖两阶段接续开发引擎，提供 5 个子命令：
   - `analyze`：只读探测远程仓库（系统临时目录浅克隆并在 `finally` 清理）或本地项目，输出结构化现状与外部缓存（不写入目标仓库）；
   - `takeover`：从套件源仓库调用 `scripts/bootstrap.mjs` 完成远程拉取或本地接入（兼容无 Git、0 提交、脏工作区、detached HEAD 与已跟踪 `AGENTS.md`），打上 `devcoach-orig-snapshot` 快照并创建 `devcoach/continue-*` 独立分支，执行带超时与常驻命令保护的基线试跑，生成可用 `specs/` 与 `.dev-coach/reports/takeover-report.md`（《接盘交底报告》）；
   - `mode`：在 `stealth` 与 `managed` 模式间无损切换；
   - `clean-check`：严格扫描残留与 Git 污染（干净退出 `0`，存在残留退出 `1`）；
   - `shell-off`：将过程资产外部归档后一键清理外壳、恢复原 `AGENTS.md` 与 `.git/info/exclude` 并自动复验 `clean-check`。
7. **`update.mjs`**：零外部依赖套件更新工具，支持 `check`/`--check` 远端版本检测与 `apply` 安全同步；在系统临时目录浅克隆远端 `dev-coach-kit` 后委托新版 `bootstrap.mjs` 更新受管文件，严格保留业务代码、`specs/`、`qa/reports/`、`.codex/config.toml`、`stealth`/`managed` 托管模式与用户修改过的旧文件，同步 `continue-state.json` 并自动执行 `doctor.mjs` 体检。

---

## 7. 套件源仓库自检与 E2E 验证（`scripts/`）

- **`scripts/repo-check.mjs`**：校验 `kit/` 与 `qa-kit/` 全部必需文件（含 `kit/agents/{cursor,codex}/`、`kit/commands/{jiexufenxi,jiexukaifa,gengxin}.md`、`kit/tools/continue.mjs` 与 `kit/tools/update.mjs`）、`.mjs` 语法（`node --check`）、12 个开发/接续/更新/子分身派发技能 + `ceshijiaofu` 测试技能 frontmatter、`ceshijiaofu` R1/R2/R3 红线约束、零外部依赖、零禁用词及所有工具 `--help` 可用性（对应 `npm run check` / `npm run audit` / `npm run doctor`）。
- **`scripts/e2e-test.mjs` & `scripts/e2e-continue.mjs`**：支持 `--suite=all|existing|continue` 与 `--existing-only`，在隔离临时目录中执行既有 Dev+QA 与更新全链路回归（Steps 0–8）以及基于本地模拟裸仓库与多类老项目夹具的接续开发端到端回归测试（对应 `npm run e2e` / `npm test`）。
