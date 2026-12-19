# Dev Coach 架构设计规范 (`v2.2.0`)

## 1. 设计目标

Dev Coach 解决的核心问题是：**让不熟悉软件工程或 AI 编码规律的开发者，在 Cursor、Codex、Antigravity、WorkBuddy、DeepSeek Harness、Hermes、Claude Code 及可扩展多端宿主（WindsurfIDE、ClineExt、CopilotCLI、OpenCodeCLI）中无需记忆复杂命令与黑话，即可自动遵循高可靠性工程纪律完成软件开发。**

为此，系统遵循四项基础原则：

1. **零外部依赖自举**：核心 `kit/`、`qa-kit/` 与 `scripts/` 全部基于 Node.js `>=18` 标准库（`fs`、`path`、`http`、`child_process`、`url`），无需安装任何第三方 npm 包（`package.json` 零依赖、仓库零 `node_modules/`），兼容 Windows / macOS / Linux。
2. **外简内严（新手友好 + 工程护栏）**：面向用户只暴露大白话选择题与确认卡；面向 AI Agent 则在底层通过三层硬门禁（原生 Hooks → `mcp-server.mjs` 预执行策略门禁 → `git-hook.mjs` `pre-commit` 兜底）强制施加顺序门禁、爆炸半径约束、TDD 循环、`G1`–`G5` 上下文管家与 `PP-01`–`PP-09` 九大防踩坑工程门禁。
3. **宿主无关核心 + 能力协商非侵入式适配**：核心 `kit/skills/*/SKILL.md` 与 `qa-kit/skills/*/SKILL.md` 保持宿主无关，由 `host-render.mjs` 与 `kit/tools/adapters/lifecycle.mjs` 统一完成 **Cursor**、**Codex**、**Antigravity**、**WorkBuddy**、**DeepSeek Harness**、**Hermes**、**Claude Code**、**开放 Agent Skills 标准（`.agents/skills/`）**以及可扩展宿主（`registry.mjs`）的按能力渲染、插件包导出（`export-plugin.mjs`）与隐身隔离，支持 `--engine-mode global|full` 将全局引擎（`~/.dev-coach-engine/`）与轻量项目状态解耦，绝不覆盖用户既有业务代码或既有规则。
4. **轻量文档驱动（`specs/`）**：将“长期系统真相”和“当前变更提案”清晰隔离，避免 AI 在多轮对话后遗忘边界条件或破坏已有功能。

---

## 2. 融合方法论与 6 阶段顺序门禁工作流

```text
用户自然语言输入
   │
   ▼
[00-auto-router] 意图与阶段总控路由（含多会话并行 A/B/C/D 分流）
   ├─ 首次体检与两档整理（/dc-init、$dc-init）              ──▶ [dc-init] 全自动探测 + 1 张默认方案预览确认卡（默认英文目录）+ 默认第 1 档安全快整理 / 可选第 2 档渐进重构 + 四入口边界引导
   ├─ 接续分析（/dc-jiexufenxi | /dc-analyze）                ──▶ [dc-jiexufenxi] 只读摸底 GitHub/本机老项目（含 legacyDocs/truthSources/gitHistory/envWizard）→ ≤3 个推荐题对齐方向
   ├─ 接续接管（/dc-jiexukaifa | /dc-takeover）               ──▶ [dc-jiexukaifa] 底片快照 + 独立分支 + 隐身托管 + 基线试跑 + env-wizard + specs/ + 《接盘交底报告》
   ├─ 文档核真同步（/dc-tongbu | /dc-sync，Codex $dc-tongbu/$dc-sync）──▶ [dc-tongbu] doc-sync.mjs 日常防漂移对账/hotspots 巡检 & 1A/2A/3A 存量文档核真转化
   ├─ 套件更新（/dc-gengxin | /dc-update）                    ──▶ [dc-gengxin] 调用 update.mjs 检查 GitHub 新版 → 增量同步并保留配置/模式/风格
   ├─ 已有项目初探 ──▶ [05-understand-first] doc-sync.mjs scan-legacy + git log 设计动机 + 1A/2A/3A 只读摸底 → 更新 specs/project.md、current/、adr.md & glossary.md
   ├─ 明确故障修复 ──▶ [06-bug-fix] 7 级复现反馈环 + <REDACTED> 脱敏 → 最小根因修复 → 第 2 轮后 attack-the-premise → 3轮熔断
   ├─ 版本回退/存档 ──▶ [07-time-machine] 调用 checkpoint.mjs 无损切换版本（内置提交前密钥/.env/大文件拦截）
   └─ 新项目/新功能（按 S / M / L 车道分流；若已有 in_progress 里程碑：A 仅规划 / B worktree.mjs 隔离并行 / C 记入 specs/backlog.md / D 先改当前文档）
         ├─ S 级（≤2 文件、无架构/数据结构变更、可逆）：1 句话确认边界 → 直接 TDD + 验证证据 + checkpoint.mjs + 更新 specs/current/（免建 specs/active/）
         ├─ M 级（单模块新能力）：02-spec-propose 轻量 brief.md + plan.md（仅界面改动出 prototype.md/html）→ spec-check.mjs --stage apply --require-approved
         └─ L 级（新项目/跨模块/改库迁移）：完整四关门禁 + coach-manager 多波次推进
         │
         ▼
   [01-grill-beginner] 决策树白话追问（每轮 ≤3 题，带推荐默认项）
         │
         ▼
   [02-spec-propose] 严格四关顺序门禁（specs/active/<slug>/，规划前排查其他活跃 plan.md 冲突）
     ① brief.md（需求边界 + 本次原型需求：界面原型 / 文字原型 / 免原型） ──▶ spec-check.mjs --stage brief
     ② prototype.md [+prototype.html]（按需原型：仅界面变更附 prototype.html；免原型直跳过）──▶ spec-check.mjs --stage prototype
     ③ architecture.md（白话架构讨论与决策）──▶ spec-check.mjs --stage architecture
     ④ milestone.md（解决的需求 + 开启的开发任务）+ plan.md + changes.md ──▶ spec-check.mjs --stage apply --require-approved
         │
         ▼  （★ 未确认里程碑严禁编码；同目录严禁多里程碑并发写代码，需等待或 worktree.mjs 隔离）
   [03-spec-apply + 08-subagent-dispatch]
     ├─ 宿主支持嵌套（Codex max_depth=2 / Cursor 桌面端）：移交 coach-manager 按波次推进
     └─ 受限环境（Cursor CLI / max_depth=1）：静默扁平波次降级（flat-fallback）
     ── 垂直切片 TDD + coach-verifier 双轴独立审查（Spec 一致性 vs Standards 规范，实证缺陷门槛）+ progress.mjs --slug + board.mjs + 3轮熔断
         │
         ▼
   [04-spec-archive] 真实验证 + 双轴审查收尾 → 合并 specs/current/、glossary.md、adr.md、qa/verify-<app>.md → doc-sync.mjs check/hotspots + 机械检查优先复盘
         │
         └─▶ 检查 specs/backlog.md 与 list-milestones → 引导开启下一/挂起里程碑 或 /dc-ceshijiaofu / /dc-qa 交付整体测试
```

### 核心工程约束说明
- **四关强顺序门禁**：未确认原型前不进入架构讨论，未确认架构前不生成最终里程碑，未确认里程碑前严禁派发开发任务或修改业务代码。`spec-check.mjs` 对越序提前确认的状态直接报错阻断。
- **技术栈沿用与新项目黄金栈锁定**：已有项目直接沿用真实技术栈，绝不重新选型或再次锁定；仅全新空白项目自动锁定成熟黄金技术栈（纯网页工具默认 `Vite + React + Tailwind CSS`，带持久化全栈默认 `Next.js + SQLite`，数据处理/脚本默认 `Python`），避免让新手挑选冷门框架。
- **最小爆炸半径（脚本级硬门禁）**：`plan.md` 与 `milestone.md` 必须声明 `预计新增/修改的文件` 白名单与 `明确不触碰的既有文件/模块` 禁止清单；执行期与收尾前通过 `node .dev-coach/scripts/spec-check.mjs <slug> --check-scope --json` 对比 `git diff --name-only` 硬性校验（越界或触碰禁止清单直接非 `0` 阻断）；若确需越界，须先向用户说明原因、更新 `plan.md` 并重新放行。
- **反垃圾代码纪律**：严禁使用假数据占位冒充完成、严禁堆砌无意义大段注释、严禁过度抽象与盲目引入重型依赖。
- **3 轮熔断与 `attack-the-premise`**：同一构建或测试错误第 2 轮失败后必须先执行 `attack-the-premise`（写 1 句话隐含前提并跑 1 个最小实验直接证伪），确认前提后才允许第 3 轮修复；第 3 轮仍未解决，强制暂停并人话说明卡点，记录 `progress.mjs alert --level breaker`，推荐通过时光机回退到上一个正常检查点。

---

## 3. 统一人类可读规范目录（`README.md` / `AGENTS.md` / `specs/`）与运行时隔离

```text
README.md                       # 人类第一眼总览（约 30 行：一句话定位、运行模块 vs 已退役、原位保护边界、启动/测试命令、specs/ 与归档导航）
AGENTS.md                       # 两层精简守则（上层 project-rules 最高优先 + 下层 Dev/QA 通用红线与路由；stealth 模式写 .dev-coach/AGENTS.dev-coach.md）
specs/
├── project.md                  # 项目总览：项目形态(界面类/非界面类)、目标、项目技术栈(已有项目沿用/新项目锁定)、运行与测试命令
├── glossary.md                 # 轻量项目术语表：统一业务名词与代码标识，跨里程碑防漂移
├── adr.md                      # 简明架构决策记录：沉淀不可轻易推翻的设计取舍与 Git 历史设计动机
├── backlog.md                  # 轻量需求池：暂缓或排队中的想法、待展开需求及周期性热点重构建议
├── current/                    # 权威真相：已上线/已验收各模块当前真实行为（3~8 份 <模块>.md）
│   └── legacy-docs-index.md    # 存量文档溯源与冲突表（1A/2A/3A 核真去向、过时结论与差异说明）
├── active/                     # 进行中的变更提案与里程碑
│   └── <feature-slug>/
│       ├── brief.md            # 门禁1：状态(待确认/已确认)、原型需求(界面原型/文字原型/免原型)、目标、明确不做、3~5条白话验收标准
│       ├── prototype.md        # 门禁2（免原型可跳过）：变更/项目类型(界面类/非界面类/免原型)、状态、交互说明/文字流程原型
│       ├── prototype.html      # 门禁2（仅界面变更）：独立零CDN可点击预览网页原型（文字原型/免原型严禁生成）
│       ├── architecture.md     # 门禁3：状态(待确认/已确认)、白话模块分工、数据流向与推荐决策
│       ├── milestone.md        # 门禁4：状态(待确认/已确认)、本里程碑解决的需求 + 开启的开发任务
│       ├── plan.md             # 技术栈(沿用或锁定)、影响范围(爆炸半径)、垂直切片勾选清单
│       └── changes.md          # 行为增量（## 新增 / ## 修改 / ## 移除）
└── archive/                    # 历史归档（YYYY-MM-DD-<feature-slug>/）

qa/
├── verify-<app>.md             # 项目级可复用本地启动/点测/留证验证剧本（由 /dc-init 或 /dc-ceshijiaofu 沉淀）
└── reports/                    # 交付整体测试报告（YYYY-MM-DD-release-test.md）与缺陷单（YYYY-MM-DD-defects.md）

.dev-coach/                     # 运行时状态目录（与业务代码检查点隔离，checkpoint.mjs 排除不污染提交）
├── config.json                 # /dc-init 持久化的模式、项目形态、commandStyle、coach-manager 与进度同步偏好
├── milestone-progress.json     # 当前活动里程碑的任务、子分身状态、检查点与告警实时进度
├── milestones/                 # 多里程碑/多会话隔离存储（<slug>.json，支持 list-milestones / switch-milestone）
└── legacy-archive/<时间戳>/     # 旧文档/冲突规则/确认零引用退役目录安全归档（含 manifest.json SHA-256 清单，支持一键 restore；已写入 .git/info/exclude 并被 checkpoint.mjs/continue.mjs 排除）
```

- **原位保护边界**：正在运行的业务源码、运行配置、准文档真相源（SQL Schema、OpenAPI、`.env.example`、`docker-compose`、`Makefile`、依赖清单）、被代码硬编码引用的文件以及运行产物目录（`outputs/`、`.runtime/`、`dist/`、`.venv/`、`node_modules/` 等）始终原位保留不动，并在 `README.md` 与 `AGENTS.md` 中明确标注边界。
- **门禁规则**：可通过 `node .dev-coach/scripts/spec-check.mjs <slug> --stage <brief|prototype|architecture|milestone|apply> --require-approved` 逐关校验；`milestone.md` 未确认前禁止编码；同一工作目录禁止对多个 `in_progress` 里程碑并发写业务代码（需用 `worktree.mjs` 物理隔离）。
- **真相演进与存量核真（1A/2A/3A）**：验收通过后，将 `changes.md` 反映的新增/修改/移除内容合并更新到 `specs/current/<模块>.md`，并将提案目录移入 `specs/archive/`，配合 `doc-sync.mjs check` 防止文档漂移；面对已有项目旧文档时，遵循 **1A**（拆分为 3~8 份 `specs/current/<模块>.md` + `legacy-docs-index.md` 溯源与冲突表）、**2A**（日常开发对原 `README.md`/`docs/` 默认只读不改，代码永远优先于旧文档；仅 `/dc-init` 经确认后在 `managed` 模式下重塑 `README.md` 并通过 `legacy-archive.mjs` 打包归档旧资料）、**3A**（纳入 OpenAPI/Swagger、数据库 Schema、`.env.example`、`docker-compose`、`Makefile`、依赖清单等准文档真相源）。

---

## 4. 六大目标宿主、多端插件导出与全局引擎/项目状态分离

本仓库采用 **同仓配套双模块（`kit/` 开发助手 + `qa-kit/` 交付测试助手）** 设计，`scripts/bootstrap.mjs`（以及零门槛一键安装入口 `scripts/install.mjs`，对应 `package.json` `bin: dev-coach`）统一将两套模块配套部署到目标项目（支持 `--engine-mode full` 复制本地脚本与 `--engine-mode global` / `--lightweight` 共享全局引擎 `DEV_COACH_ENGINE_DIR` / `~/.dev-coach-engine/`，仅在项目内保留 `specs/`、`qa/` 与轻量 `.dev-coach/`）。

- **按宿主按需适配与多宿主插件导出**：按 `BOOTSTRAP.md` 部署时默认优先传入与当前宿主一致的 `--agents cursor|codex|antigravity|workbuddy|deepseekharness|hermes|claudecode|agents` 或可扩展适配器 ID（`windsurfide`、`clineext`、`copilotcli`、`opencodecli`），支持 `--install-git-hook` 挂载 `pre-commit` 守卫与 `--no-hub` 跳过全局 Hub 注册；也可通过 `kit/tools/export-plugin.mjs`（或 `bootstrap.mjs --export <outDir>`）一键为 6 大目标宿主导出自包含插件包（含 `plugin.json`、`AGENTS.md`、`skills/` 及宿主专属配置）。
- **统一适配器生命周期、能力协商渲染与声明式注册表**：`kit/tools/adapters/` 共 15 个模块——核心基类与统一生命周期引擎 `base.mjs`、`lifecycle.mjs`，六大目标宿主适配器 `cursor.mjs`、`codex.mjs`、`antigravity.mjs`、`workbuddy.mjs`、`deepseekharness.mjs`、`hermes.mjs`，原有兼容适配器 `claudecode.mjs`、`generic-fs.mjs`，以及声明式扩展注册表 `registry.mjs` 与 `windsurfide.mjs`、`clineext.mjs`、`copilotcli.mjs`、`opencodecli.mjs`；配合 `kit/tools/lib/host-render.mjs` 对宿主无关核心 `SKILL.md` 注入有界速查区块（`SLIMMED_SKILLS_SET` 渲染后仍严守 `<= 110` 行 / `<= 10000` 字节）。
- **新增四大原生宿主布局（`antigravity` / `workbuddy` / `deepseekharness` / `hermes`）**：分别生成 `.agent/{rules,workflows,skills}/` + `.antigravity/mcp.json`（默认不写根目录 `GEMINI.md`，可加 `--with-gemini-md` 开启）、`.workbuddy/{rules,skills,mcp.json}`、`.deepseek/{rules,skills,harness.json}`、`.hermes/{rules,skills,hermes.json}`，均接入 `mcp-server.mjs` 与 Git `pre-commit`（`git-hook.mjs`）双层硬门禁兜底。

- **根目录导航（`README.md`）**：`scripts/bootstrap.mjs` 仅在 `managed` 模式且为全新项目且根目录缺失 `README.md`（不区分大小写）时，按 `kit/specs-init/readme-nav.md` 生成约 30 行项目首屏总览骨架（并在 `.dev-coach/state.json` 记录校验指纹维持二次部署幂等性）；已有项目或已有 `README.md` 保持原样，交由 `/dc-init` 盘查确认后重塑；`stealth` 模式不生成根目录 `README.md`。
- **共享规则（两层精简结构）**：根目录 `AGENTS.md`（以及 Claude Code 模式下的 `CLAUDE.md`）分为上下两层——上层为 `<!-- project-rules:start/end -->` 项目自身规则（最高优先级，新项目由 `kit/rules/project-rules-template.md` 自动生成；接手旧项目在 `/dc-init` 全盘盘查并备份后重塑，后续随修 Bug/归档精炼沉淀），下层使用各自独立的标记区块（`<!-- dev-coach:start/end -->` 与 `<!-- qa-coach:start/end -->`）增量注入精简版宪法与路由（重复部署完全幂等，操作细节下沉至各 `SKILL.md` 按需加载）。
- **Cursor**：
  - `.cursor/rules/dev-coach.mdc` 与 `.cursor/rules/qa-coach.mdc`（`alwaysApply: true`；`qa-coach.mdc` 仅在触发 `/dc-ceshijiaofu` 或 `/dc-qa` 时激活测试流程，平时保持静默）
  - `.cursor/hooks.json`（非破坏性合并注入 `steward.mjs` 会话/门禁钩子并保留用户现有配置，`clean-check` / `shell-off` 精确剥离套件条目）
  - `.cursor/agents/{coach-manager,coach-explorer,coach-worker,coach-verifier}.md`（原生子分身定义：里程碑统筹管理、只读侦察、文件隔离并行开发、独立只读审查）
  - `.cursor/commands/dc-*.md`（原生 `/` 弹窗命令入口：统一 `dc-init` + 5 组按 `commandStyle` 渲染的拼音/英文/双套并行命令；`both` 默认共 11 个，单套风格为 6 个）
  - `.cursor/skills/<skill-name>/SKILL.md`（9 个内部路由技能 + `dc-init` + 5 组按 `commandStyle` 渲染的 `dc-` 技能；`both` 默认共 20 个，单套风格为 15 个；超长技能精简 `SKILL.md` 并下沉详细模板至按需 `references/*.md`）
- **Codex**：
  - `.codex/skills/<skill-name>/SKILL.md`（同步包含按需 `references/*.md`，其中 `dc-init` 与 5 组手动触发 `$dc-*` 技能配套生成 `agents/openai.yaml`（`allow_implicit_invocation: false`），既减负又保证 `$skill` 正常调用；9 个自动路由技能不禁用隐式触发）
  - `.codex/agents/{coach-manager,coach-explorer,coach-worker,coach-verifier}.toml`（与 `.codex/config.toml` 中的 `[features] multi_agent_v2 = true`、`[agents] max_depth = 2`、`max_concurrent_threads_per_session = 6` 及 `[agents.*]` 注册配套）
  - `.codex/config.toml`（仅当目标项目尚无该文件时自动写入；已有配置如需开启两层嵌套，需在 `/dc-init` 中征得用户同意后通过 `doctor.mjs --fix-codex` 安全升级）
- **Claude Code（`--agents claudecode`）**：
  - 根目录 `CLAUDE.md`（`managed` 模式备份已有文件并幂等注入 `<!-- dev-coach:start/end -->` / `<!-- qa-coach:start/end -->`；`stealth` 模式保持原有跟踪文件不变）
  - `.claude/skills/<skill-name>/SKILL.md`（按需同步 20/15 个核心与命令技能）与 `.claude/settings.local.json`（非破坏性合并注入 `steward.mjs` 生命周期钩子，与 `CLAUDE.local.md` 一并支持 `clean-check` / `shell-off` 无损剥离）
- **开放 Agent Skills 标准（`.agents/skills/`，`--agents agents`）**：
  - `.agents/skills/<skill-name>/SKILL.md`（含按需 `references/*.md`；默认 `both` 共 20 个，选定单套后为 15 个；按通用开放标准不生成 Codex 专属 `agents/openai.yaml`，同样支持 `command-style.mjs` 离线裁剪与 `stealth` `.git/info/exclude` 排除）

### 双端宿主嵌套能力与静默降级机制

| 宿主环境 | 原生嵌套能力 | 编排模式与进度同步策略 |
| :--- | :--- | :--- |
| **Codex**（`.codex/config.toml` 配有 `max_depth >= 2`、`max_concurrent_threads_per_session >= 6`） | 支持 **2 层嵌套**（`主会话 → coach-manager → worker/explorer/verifier`） | `manager-nested`：结合波次返回、`resume_agent`/`send_input` 与 `progress.mjs` 落盘，主会话按波次汇报精简进度卡 |
| **Cursor 桌面端 IDE** | 自定义子分身继承 `Task` 工具，支持 **1 层嵌套**（`主会话 → coach-manager → 子分身`） | `manager-nested`：由 `coach-manager` 统筹波次推进并同步 `progress.mjs`，主会话保持清爽 |
| **Cursor CLI / `max_depth = 1`** | 不支持子分身再次派发子分身 | **静默扁平降级（`flat-fallback`）**：主会话直接按波次调起单层分身或顺序执行，同步写入 `milestone-progress.json`，对用户完全无感 |

### 隐身托管（`stealth`）与完整纳管（`managed`）双模式架构

- **本机隐身托管模式（`stealth`，接续开发默认）**：
  - 通过 `.git/info/exclude` 内的 `# dev-coach-stealth:start` ... `# dev-coach-stealth:end` 区块屏蔽 `.dev-coach/`、`.cursor/`、`.codex/`、`specs/`、`qa/`、`.dev-coach-tmp/`（以及按需屏蔽新建的 `AGENTS.md`），并将 `.dev-coach/legacy-archive/` 自动写入 `.git/info/exclude`，**绝不修改原项目 `.gitignore`**，保持 `git status --porcelain` 干净。
  - 若原仓库已跟踪（或存在未跟踪的）`AGENTS.md` 或 `README.md`，绝不物理移走或改写原文件，而是将开发与测试守则写入 `.dev-coach/AGENTS.dev-coach.md`，`legacy-archive.mjs` 自动降级为 `--mode copy` 复制快照进 `.dev-coach/legacy-archive/`，并在 `.dev-coach/backups/AGENTS.md.orig` 与 `.dev-coach/continue-state.json` 记录托管状态。
- **完整纳管模式（`managed`）**：
  - 移除 `.git/info/exclude` 隐身排除区块（保留 `.dev-coach/legacy-archive/` 本机留底排除项），在根目录 `AGENTS.md` 幂等注入 `<!-- dev-coach:start/end -->` 与 `<!-- qa-coach:start/end -->` 标记区块（保留原内容），适合决定长期将辅助配置提交到团队仓库时使用；`/dc-init` 确认后可使用 `legacy-archive.mjs --mode move` 安全移动归档旧资料并重塑约 30 行 `README.md`。

---

## 5. 交付整体测试闭环（`/dc-ceshijiaofu` / `/dc-qa` / `qa-kit/`）

交付测试助手与开发助手配套使用，遵循**“协议松耦合、裁判独立、只测不改”**原则，无缝衔接 `specs/project.md` 与 `specs/current/`：

1. **基准自适应**：优先读取 `specs/project.md` 与 `specs/current/`；若当前项目尚未完成 `specs/current/` 建档，则只读扫描源码、配置与入口自动推导核心功能清单。
2. **全量验证 + 跨模块边界排查**：真实执行构建、Lint、全部自动化测试，并覆盖主链路端到端、空值边界、刷新持久化、跨模块回归与错误兜底。
3. **Web 与 Windows 桌面实操能力自动探测**：按“协议/控件树优先、纯视觉 Computer Use 兜底、无工具优雅降级”策略探测本机 MCP 或宿主操控能力（Web：`@playwright/mcp` + `chrome-devtools-mcp` / `Midscene.js`；Windows 桌面：`Windows-MCP` UI Automation / `UI-TARS`）。所有实操严格隔离在被测应用窗口与本机测试地址（`127.0.0.1` / `localhost`）内，测完关闭临时进程，并将截图证据保存至 `qa/reports/artifacts/`；未配工具时优雅降级并提示人工终检。
4. **只测不改与缺陷单落盘**：测试期间严禁修改业务源码、测试源码、构建/生产配置或数据库/数据文件（仅允许写入 `qa/reports/`）；完整报告写入 `qa/reports/YYYY-MM-DD-release-test.md`（同日复测递增 `-2`、`-3`），存在缺陷时同时按 `P0`（阻断）/ `P1`（严重）/ `P2`（建议）分级输出专用缺陷单 `qa/reports/YYYY-MM-DD-defects.md`。
5. **门禁自检与确认后修复回流**：通过 `qa-check.mjs` 校验报告完整性、结论一致性与阻断项；未经用户明确确认严禁切入修复流程，待用户确认后再转入 `06-bug-fix` 修复，修完建议新开干净会话重新输入 `/dc-ceshijiaofu`（或 `/dc-qa`）复测。

---

## 6. 本地零依赖工具链（`.dev-coach/scripts/`）与可选桌面客户端（`clients/pet-shell/`）

> `kit/tools/lib/`（16 个纯 ESM 无环 DAG 共享库模块：`constants.mjs`、`toml.mjs`、`spec.mjs`、`secret-scrub.mjs`、`fs-git.mjs`、`env-wizard.mjs`、`hub-registry.mjs`、`continue-detect.mjs`、`code-refs.mjs`、`board-snapshot.mjs`、`steward-engine.mjs`、`engine-paths.mjs`、`global-runtime.mjs`、`host-render.mjs`、`secret-scan.mjs`、`focus-guard.mjs`）提供零外部依赖共享能力，在 `full` 模式下由 `scripts/bootstrap.mjs` 与 `update.mjs` 自动同步部署至 `.dev-coach/scripts/lib/`（`global` 模式下直接通过 `engine-paths.mjs` 解析 `DEV_COACH_ENGINE_DIR` / `~/.dev-coach-engine/`）；`kit/tools/adapters/`（15 个模块：`base.mjs`、`lifecycle.mjs`、`cursor.mjs`、`codex.mjs`、`claudecode.mjs`、`generic-fs.mjs`、`antigravity.mjs`、`workbuddy.mjs`、`deepseekharness.mjs`、`hermes.mjs`、`registry.mjs`、`windsurfide.mjs`、`clineext.mjs`、`copilotcli.mjs`、`opencodecli.mjs`）与 `kit/tools/pet-widget/widget.mjs` 分别对应 `.dev-coach/scripts/adapters/` 与 `.dev-coach/scripts/pet-widget/`；`qa-kit/tools/` 下的 `qa-check.mjs`、`security-gate.mjs` 与 `visual-audit.mjs` 保持仅依赖 `node:*` 内置模块的自包含设计；零编译桌面悬浮桌宠客户端 `clients/pet-shell/`（`clients/pet-shell/bridge.mjs`、`clients/pet-shell/index.html`、`clients/pet-shell/launcher.mjs`、`clients/pet-shell/linux-gtk-pet.py`、`clients/pet-shell/README.md`、`clients/pet-shell/src-tauri/tauri.conf.json`）作为纯 HTTP REST + SSE 消费者连接 `127.0.0.1:4174` Hub（含 `/pet-shell` 迷你桌宠球与总看板直达），不向核心仓库引入任何第三方依赖。

1. **`checkpoint.mjs`**：封装 Git 提交与标签（`devcoach-cp-001` 起递增），使用参数数组调用 `execFileSync`，支持自动初始化仓库、无全局 Git 用户配置时兜底本地作者信息、回退前自动创建备份点，且通过 `read-tree` + 新建回退提交保证 **永不进入 detached HEAD 状态**；内置**提交前密钥与大文件拦截护栏**（在 `git add` 前检查 `.env*`、高置信度密钥/私钥、硬编码凭据与超限大文件，阻断并引导补齐 `.gitignore`；`RUNTIME_EXCLUDE_FILES` 自动排除 `.dev-coach/{checkpoints,config,milestone-progress}.json`、`.dev-coach/milestones/`、`.dev-coach/legacy-archive/` 及 `.dev-coach/.state.lock`）。
2. **`progress.mjs`**：管理 `.dev-coach/config.json`（`/dc-init` 托管模式、项目形态、`commandStyle`、`coach-manager` 与进度同步偏好）、`.dev-coach/milestones/<slug>.json` 多里程碑隔离状态与 `.dev-coach/milestone-progress.json`（里程碑完成度、波次、任务状态、子分身状态、检查点与告警），支持 `init-config`（含 `--command-style` 并联动切换本地指令文件）、`get-config`、`init-milestone`、`update-task`、`subagent`、`checkpoint`、`alert`、`list-milestones`、`switch-milestone`（别名 `resume-milestone`）、`status`（含 `--slug` 与 `otherInProgressMilestones` 检测）与 `--json` 输出。
3. **`command-style.mjs`**：零外部依赖的 `dc-` 指令风格管理与可逆渲染模块，内置 `UNIFIED_INIT_COMMAND`（`dc-init`）与 5 组 `COMMAND_PAIRS`（含 `dc-tongbu`↔`dc-sync`），支持 `pinyin` ↔ `en` ↔ `both` 离线无损切换（仅清理未改动过的受管旧文件，保护用户自定义文件并同步 `manifest.json` / `state.json` / `continue-state.json`）。
4. **`spec-check.mjs`**：强制校验 `specs/` 骨架与 `specs/active/<slug>/` **S / M / L 风险分级车道**（`--lane auto|s|m|l`，默认 `auto` 自动识别 `brief.md` 的 `风险等级` 并向后兼容 L 级）、四阶段顺序门禁（`--stage brief|prototype|architecture|milestone|apply` + `--require-approved`）、基于 `git diff --name-only` 的 **`plan.md` 爆炸半径硬门禁**（`--check-scope`、`--staged`、`--base <ref>`、`--target <dir>`），以及基于 `kit/tools/lib/focus-guard.mjs` 的**反发散与过度防御静态审计**（`--check-focus` / `--strict-focus`，校验 `scopeProfile` 与 `brief.md` 明确排除的场景类别、静默 `catch` 与未要求容灾抽象）。
5. **`qa-check.mjs`**：校验 `qa/reports/` 目录、交付测试报告必备章节与 `结论` 行一致性（存在未关闭 `P0` 时必须为 `暂不建议交付`，存在未关闭 `P1` 时不得为 `建议交付`），自动忽略 `*-defects*.md` 缺陷单与 `verify-*.md` 验证剧本文件，支持 `--require-pass`、`--security`（委托 `security-gate.mjs`）、`--deploy-audit`（委托 `deploy-gate.mjs`）与 `--json`。
6. **`doctor.mjs`**：校验 `.dev-coach/state.json`、`config.json` 与当前 `commandStyle` 对应的命令/技能，一键检查 Node/Git 环境、双端适配文件（含 `/dc-init` 与 `coach-manager`）、接续命令/技能、文档同步工具与指令（`doc-sync.mjs`、`worktree.mjs`、`dc-tongbu`/`dc-sync`）、更新命令/技能、隐身托管规则副本（`.dev-coach/AGENTS.dev-coach.md`）、文档漂移告警（`checkDocSync`）、`.codex/config.toml` 两层嵌套就绪度（`max_depth >= 2`、`max_concurrent_threads_per_session >= 6`、`[agents.coach-manager]`），同时提供 `PP-08` `--day0`（Day-0 环境诊断）与 `PP-04` P1 `--check-3p`（OAuth/支付/Webhook/OSS 第三方集成清单），支持 `--json` 及用户确认后的 `--fix-codex` 安全升级。
7. **`board.mjs`**：仅监听 `127.0.0.1:4173`（+20 端口顺延）的纯离线单页小白可视化控制台，保留 6 个工作流阶段（`需求讨论` → `原型确认` → `架构确认` → `里程碑确认` → `推进开发` → `验收归档`）、门禁状态、`/api/status` 返回的多里程碑 `milestones` 列表（支持 `POST /api/milestone/switch` 一键切换）与每 2 秒自动轮询控制；同时提供 4 分区 Tab 界面：沙盒原型预览（`GET /preview/<slug>` + P1 `GET/POST /api/preview/:slug/annotations` 视觉批注闭环）、项目文档与记忆浏览（`specs/current`、`glossary.md`、`adr.md`、`backlog.md`）、交付测试报告/验证剧本与按需工程健康体检（`GET /api/health` 聚合 `doc-sync.mjs`、`hotspots` 与 `spec-check.mjs --check-scope` 爆炸半径对账），以及版本时光机（`checkpoint.mjs`）和旧资料归档一键无损还原（`POST /api/archive/restore` 调用 `legacy-archive.mjs restore` 并处理 `409` 冲突覆盖确认）。
8. **`continue.mjs`**：零外部依赖两阶段接续开发引擎，提供 6 个子命令：
   - `analyze`：只读探测远程仓库（系统临时目录浅克隆 `--depth 20` 并在 `finally` 清理）或本地项目（调用 `scanLegacyDocs` 扫描 `legacyDocs`/`truthSources`/`gitHistory` 并构建 `.env` 与 `.gitignore` 交互式修复向导 `envWizard`），输出结构化现状与外部缓存（不写入目标仓库，密钥严格 `<REDACTED>` 脱敏）；
   - `takeover`：从套件源仓库调用 `scripts/bootstrap.mjs` 完成远程拉取或本地接入（兼容无 Git、0 提交、脏工作区、detached HEAD 与已跟踪 `AGENTS.md`），打上 `devcoach-orig-snapshot` 快照并创建 `devcoach/continue-*` 独立分支，执行带超时与常驻命令保护的基线试跑，生成可用 `specs/`（含 `specs/current/legacy-docs-index.md`、`specs/glossary.md`、`specs/adr.md` 与 `specs/backlog.md`）与 `.dev-coach/reports/takeover-report.md`（《接盘交底报告》）；
   - `mode`：在 `stealth` 与 `managed` 模式间无损切换；
   - `env-wizard`：只读对比 `.env`/`.env.example`/`.gitignore` 与运行时/依赖缺口并输出交互式分步修复向导（全流程 `<REDACTED>` 脱敏）；
   - `clean-check`：严格扫描残留与 Git 污染（`RUNTIME_EXCLUDE_FILES` 与 `.dev-coach/legacy-archive/` 按规则兼容处理，干净退出 `0`，存在残留退出 `1`）；
   - `shell-off`：将过程资产外部归档后一键清理外壳、恢复原 `AGENTS.md` 与 `.git/info/exclude` 并自动复验 `clean-check`。
9. **`update.mjs`**：零外部依赖套件更新工具，支持 `check`/`--check` 远端版本检测与 `apply` 安全同步；在系统临时目录浅克隆远端 `dev-coach-kit` 后委托新版 `bootstrap.mjs` 更新受管文件，严格保留业务代码、`specs/`、`qa/reports/`、`.dev-coach/config.json`、`.dev-coach/milestone-progress.json`、`.dev-coach/milestones/`、`.codex/config.toml`、`commandStyle`、`stealth`/`managed` 托管模式与用户修改过的旧文件，同步 `continue-state.json` 并自动执行 `doctor.mjs` 体检。
10. **`doc-sync.mjs`**：零外部依赖文档防漂移校验、存量文档核真与热点深模块巡检工具，支持 `check`（默认，检查 `specs/project.md` 与 `specs/current/` 的 `deadPaths` 死路径、`commandDrift` 命令漂移及 `gitDrift` 源码改动漂移，支持 `--strict` 返回退出码 `1`）、`scan-legacy`（只读扫描原有 Markdown 文档、准文档真相源与 `gitHistory` 历史设计动机，并输出 `conflictRules`、`docDirs`、`runtimeArtifactDirs` 供 `/dc-init` 与 `legacy-archive.mjs` 协同）与 `hotspots`（只读巡检高频修改且体积偏大/分支密集的热点深模块重构候选）。
11. **`worktree.mjs`**：零外部依赖 Git worktree 并行隔离工具，提供 `create --slug <slug>`（自动创建 `devcoach/feat-<slug>` 独立分支与隔离目录，并同步复制 `specs/active/<slug>/`、`specs/project.md`、`specs/backlog.md`、`specs/current/`、`.dev-coach/`、`.cursor/`、`.codex/`）、`list` 与 `remove --slug <slug> [--force] [--delete-branch]`（含脏工作树拒绝删除保护），防止多会话同一目录并发改码冲突。
12. **`legacy-archive.mjs`**：零外部依赖旧文档、冲突规则与确认退役目录安全归档工具，提供 4 个子命令：
   - `scan`：盘点冲突旧规则（`conflictRules`，如子目录 `AGENTS.md`、`.cursorrules`）、旧 Markdown 文档（`legacyDocs`）、纯文档目录（`pureDocDirs`）、疑似退役目录（`retiredCandidates`）、运行产物目录（`runtimeArtifactDirs`）与符号链接（`symlinks`，含失效软链安全跳过），自动过滤 `RUNTIME_EXCLUDE_FILES` 与根目录 `CLAUDE.md` 防止误归档 v2 运行时产物，并对待归档候选执行源码硬编码引用扫描（`protectedByReference`，防止移断运行）；
   - `archive`：支持 `--mode move|copy`（自动识别 `stealth` 降级为 `copy`）、`--include-retired` 与 `--skip`；`move` 模式移动前自动调用 `checkpoint.mjs` 打保护检查点，自动将 `.dev-coach/legacy-archive/` 写入 `.git/info/exclude`，原子移动至 `.dev-coach/legacy-archive/<时间戳>/` 并清理移空纯文档目录，生成含原路径与 SHA-256 的 `manifest.json`；`copy` 模式只做本机快照复制且不触发 Git 提交；
   - `list`：列出全部归档批次与文件/体积统计；
   - `restore`：按 `manifest.json` 一键原路径无损还原并校验 SHA-256（还原前默认检测路径冲突，支持 `--force` 覆盖）。
13. **`hub.mjs`**：本机跨项目全局 Hub 与统一控制中心（`~/.dev-coach-hub/registry.json` v2 与 `cost-telemetry.json`，支持 `DEV_COACH_HUB_DIR` 隔离，默认监听 `127.0.0.1:4174` +20 端口顺延，Windows 安全 `registry.lock`/`hub.lock` 双重探测防误抢占），整合 `hub-registry.mjs`、`board-snapshot.mjs`、`steward-engine.mjs`、`kit/tools/pet-widget/widget.mjs` 浏览器桌宠及 `GET /pet-shell` 桌面悬浮桌宠视图，提供项目/Worktree 泳道聚合、SSE 事件流（`/api/hub/events`）、`/api/preview/:slug/annotations` 视觉批注转发、`PP-07` 跨项目月度成本遥测（`/api/cost/summary`）与 S/M/L 智能模型路由建议，并可供 `clients/pet-shell/launcher.mjs` 与 `clients/pet-shell/bridge.mjs` 消费。
14. **`steward.mjs`**：上下文管家与生命周期引擎 CLI（封装 `steward-engine.mjs`），实现 `G1`–`G5` 五大状态机（`G1_CAPACITY_FOCUS` 脑容量水位、`G2_SPEC_DRIFT` 需求漂移分流、`G3_PHASE_PURITY` 5 态阶段锁、`G4_SESSION_HANDOFF` 脱敏交接包、`G5_LOOP_SCOPE_BREAKER` 2 轮前提证伪与 3 轮熔断），提供 `emit`、`hook`、`phase`、`premise`、`eval`、`action`、`status` 子命令与双通道 `emitGuidance`。
15. **`deploy-gate.mjs`**（`PP-01`）：上线前部署门禁校验器，MVP 静态核验 SQLite 上云陷阱（`ephemeral-sqlite`）、CORS/反代冲突、`localhost` 硬编码与 `.env` 缺口；P1 新增 `--probe-url`（HTTP→HTTPS 重定向、TLS 证书有效期、OPTIONS CORS 预检）与 `--logs-file`/`--logs-scrub` 脱敏日志排障。
16. **`db-guard.mjs`**（`PP-02`）：数据库变更与迁移安全卫士，MVP 拦截高危 DDL（基于共享 `DESTRUCTIVE_CMD_RULES`）、生成 `.dev-coach/db-snapshots/` SHA-256 快照、校验可逆迁移脚本；P1 新增 `staging-dry-run` 隔离演练 `up -> down -> up` 与快照还原校验。
17. **`security-gate.mjs`**（`PP-03`，位于 `qa-kit/tools/security-gate.mjs`）：自包含应用层安全门禁，MVP 静态审计 `SEC-AUTH`、`SEC-IDOR`、`SEC-RATELIMIT`、`SEC-INJECTION`、`SEC-UPLOAD`（遵循 `@public-route` 与 `<REDACTED>` 脱敏）；P1 新增 `--probe-url`/`--routes` 动态未鉴权与跨用户 IDOR 矩阵探针。
18. **`ui-lint.mjs`**（`PP-05` MVP）：前端自适应原型规范巡检器，检验 `prototype.html` 零外部 CDN、`:root` Design Token 契约及防 AI 味（Anti-AI-Slop）规范。
19. **`visual-audit.mjs`**（`PP-05` P1，位于 `qa-kit/tools/visual-audit.mjs`）：自包含多视口视觉与响应式门禁，检验 `375x812`、`768x1024`、`1440x900` 横向溢出、交互点击热区与 WCAG 对比度，并写入 `qa/reports/artifacts/`（支持 Playwright/CDP 自动探测与离线 DOM/CSS 分析器）。
20. **`version-guard.mjs`**（`PP-06`）：版本锁定与防幻觉守卫，MVP 解析 Manifest/锁文件生成 `.dev-coach/version-lock-summary.json` 并执行 `check-imports`（拦截缺失包、非法子路径与跨大版本 API 幻觉）；P1 新增 `live-docs`（支持 `--registry-url` 本地测试桩）拉取注册表文档摘要并脱敏缓存至 `specs/current/`。
21. **`packaging-gate.mjs`**（`PP-04` P2）：非 Web 多端分发打包门禁，覆盖 `miniprogram`（分包体积与合法域名）、`desktop`（Electron/Tauri `userData`/`appDataDir` 与签名/更新配置）、`extension-mv3`（`manifest_version: 3`、CSP 与最小权限）与 `mobile`（Bundle ID、版本与隐私声明）。
22. **`perf-and-arch-check.mjs`**（`PP-09` P2）：架构耦合度/圈复杂度/单文件行数预算门禁（`--check-budgets`）、构建产物体积与基线回归检查（`--check-bundle`）、循环内 `await` N+1 静态探针（`--probe-n-plus-one`）及定时器/事件监听/无界缓存与运行时内存探针（`--probe-memory`），配合 `doc-sync.mjs hotspots` 与 `02-spec-propose/references/gate-templates.md` 绞杀者模式重构车道落地防腐化闭环。
23. **`mcp-server.mjs`**：零外部依赖 Stdio JSON-RPC 2.0 MCP Server（支持 UTF-8 分片解码与 `id: 0` 请求），暴露 7 个工具（`spec_check`、`checkpoint_save`、`checkpoint_restore`、`progress_update`、`steward_eval`、`doc_sync`、`qa_check`）、3 类项目状态资源（`devcoach://specs/project.md`、`devcoach://milestone/status`、`devcoach://steward-inbox`）与工作流 Prompt 模板，并在 `tools/call` 前强制执行基于 `effectiveTarget` 的预执行策略门禁（秘密拦截、高危命令拦截、G3 阶段锁、G5 熔断锁与 `plan.md` 爆炸半径门禁）。
24. **`export-plugin.mjs`**：多宿主独立插件包导出器，针对 `antigravity`、`codex`、`cursor`、`workbuddy`、`deepseekharness`、`hermes`（或 `all`）输出包含 `plugin.json`、`AGENTS.md`、能力协商渲染后 `skills/` 与宿主配置文件的独立插件包，禁止写入源套件仓库内部。
25. **`git-hook.mjs`**（配套 `kit/tools/lib/secret-scan.mjs`）：宿主无关 Git `pre-commit` 硬门禁管理器（`install` / `uninstall` / `run` / `status`），兼容 Windows Git Bash 与 `core.hooksPath`，提交前严格校验暂存区（`git show ":<rel>"`）中的 `.env*`、高置信密钥、超限文件及 `spec-check.mjs --check-scope --staged` 爆炸半径越界。

---

## 7. 套件源仓库自检与 E2E 验证（`scripts/`）

- **`scripts/repo-check.mjs`**：校验 `kit/`、`qa-kit/` 与 `clients/pet-shell/` 全部必需文件（含 `kit/agents/cursor/`、`kit/agents/codex/` 各 4 个角色、`kit/commands/dc-init.md`、`kit/commands/dc-jiexufenxi.md`、`kit/commands/dc-jiexukaifa.md`、`kit/commands/dc-tongbu.md`、`kit/commands/dc-gengxin.md`、`qa-kit/commands/dc-ceshijiaofu.md`、`kit/specs-init/readme-nav.md`、`kit/specs-init/glossary.md`、`kit/specs-init/adr.md`，以及 `scripts/install.mjs`、22 个 `kit/tools/*.mjs` 工具、15 个 `kit/tools/adapters/*.mjs`、14 个 `kit/tools/lib/*.mjs` 共享模块、`kit/tools/pet-widget/widget.mjs`、3 个自包含 `qa-kit/tools/*.mjs`（`qa-check.mjs`、`security-gate.mjs`、`visual-audit.mjs`）、4 个 `clients/pet-shell/` 交付件与 `scripts/test-runner.mjs` / `scripts/tests/` 域测试文件），`.mjs` 语法（`node --check`）及 4 端前端内嵌 `<script>` 校验、`kit/tools/lib/` 无环 DAG、`qa-kit/tools/` 零相对引用自包含校验、14 个开发/初始化/接续/同步/更新/子分身派发技能 + `dc-ceshijiaofu` 测试技能宿主无关纯度与 6 宿主渲染后瘦身限额、`dc-ceshijiaofu` R1/R2/R3 红线约束、零外部依赖、零禁用词、零旧无前缀指令、文档与代码一致性交叉审计及全部 CLI 工具 `--help` 可用性（对应 `npm run check` / `npm run audit` / `npm run doctor`）。
- **`scripts/test-runner.mjs` 与 `scripts/tests/`（并发域 E2E 套件）**：基于 Node.js 内置 `node:test` 与 `scripts/tests/helpers/e2e-helpers.mjs` 共享异步辅助模块（默认通过 `DEV_COACH_HUB_DIR` 与 `DEV_COACH_ENGINE_DIR` 隔离每轮/每进程临时目录），按能力域拆分为多个独立测试文件（`scripts/tests/*.test.mjs`，含 `multi-host-export-and-skills.test.mjs` 与 `mcp-server-and-gates.test.mjs`），由 `scripts/test-runner.mjs` 准备单份共享源仓库快照并并发执行（`board-server.test.mjs` 单独串行隔离固定端口测试），支撑 `npm run test:fast`（`repo-check` + `eval` + `smoke.test.mjs`）与 `npm test` / `npm run e2e` 全量验证。`scripts/e2e-test.mjs`、`scripts/e2e-continue.mjs` 与 `scripts/e2e-workflow-suite.mjs` 作为兼容入口保留全部历史 CLI 参数（`--suite=all|existing|continue`、`--existing-only`、`--tier`、`--list`、`--json`、`--help`）与导出函数，底层委托 `scripts/test-runner.mjs` 并发执行。
- **`scripts/eval-skills.mjs`**：覆盖真实新手场景（`S1`–`S12`）的双端契约、`claudecode`、Hub/Steward `G1`–`G5` 与 `PP-01`–`PP-09` 护栏并发评测（`npm run eval`，默认 100% 离线，纳入 `npm run test:fast` 与 `npm test`）；通过 `--live` / `npm run eval:live` 可显式触发基于真实 Codex CLI / OpenAI 的 `L1`–`L4` 采样评测。
