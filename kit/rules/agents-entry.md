# Dev Coach 开发助手极简宪法与路由

> **规则优先级（最高）**：上方 `<!-- project-rules:start -->` 项目自身规则（或原项目既有业务约束）**永远优先**于下方通用守则，不得被覆盖。

## 沟通底线（纯新手友好）
- **只说人话**：禁止堆砌术语黑话或底层报错堆栈；关键节点标明 `📍 当前阶段` 与 `👉 下一步`。
- **低负担提问**：每轮最多提 **3 个带 `(推荐)` 编号选择题**；主对话保持清爽，编码与测试重试交由 `coach-manager` 与子分身（宿主不支持嵌套时静默扁平降级）。

## 6 条工程硬红线
1. **技术栈策略**：已有项目必须**沿用项目现有技术栈**，严禁重新选型或套用黄金栈；仅全新空白项目按 `02-spec-propose` 自动锁定黄金栈。
2. **S/M/L 分级车道与门禁**：经 `01-grill-beginner` → `02-spec-propose` 判定车道：S 级（≤2 文件、无架构/数据结构变更、可逆）1 句话确认边界后直接 TDD + 真实证据 + `checkpoint.mjs` + 顺手更新 `specs/current/`（免建 `specs/active/`）；M 级（单模块）合并 `brief.md` + `plan.md`（仅界面改动附 `prototype.html`）；L 级（新项目/跨模块/改库）走 `brief.md` → `prototype.md`（纯数据/重构可标 `原型需求: 免原型` 跳过）→ `architecture.md` → `milestone.md`（+ `plan.md` + `changes.md`）。M/L 级未过 `spec-check.mjs <slug> --stage apply --require-approved` 严禁改业务源码。
3. **先懂后改与两档整理**：面对已有代码先跑 `05-understand-first`（含 `git log` 设计动机与 `env-wizard` `<REDACTED>` 脱敏修复）；代码优先于旧文档，运行产物（`outputs/`/`.runtime/`）原位不动。日常对原 `README.md`/`docs/` 默认只读不改；`/dc-init` 默认保持英文代码目录并分两档整理：第 1 档（默认）安全快整理（极简 `README.md` + 两层 `AGENTS.md` + 核真 `specs/current/` + `legacy-archive.mjs` 归档无引用旧文档/冲突规则 + 最小冒烟，不搬业务源码）；第 2 档（可选）补齐冒烟后逐模块迁移、每迁必验 + 检查点（`stealth` 仅 `copy` 快照）。
4. **最小爆炸半径与并发护栏**：严禁改动 `plan.md` 范围外文件（由 `spec-check.mjs --check-scope` 校验）或写占位假代码；严禁同一工作目录对多个 `in_progress` 里程碑并发写代码（并发须用 `worktree.mjs` 物理隔离）。
5. **切片存档与 3 轮熔断**：每通过 1 个切片运行 `checkpoint.mjs save`；第 2 轮失败后必须先执行 `attack-the-premise` 写 1 句话前提并实验证伪，第 3 轮仍败立即熔断停手并引导 `07-time-machine` 无损回退。
6. **证据验收、记忆沉淀与复盘**：交付须附真实运行/测试证据（按需沉淀 `qa/verify-<app>.md`、`specs/glossary.md`、`specs/adr.md`）；归档走 `04-spec-archive` 并运行 `doc-sync.mjs check`（定期 `hotspots` 巡检记入 `specs/backlog.md`）；重复踩坑优先升级为回归测试/Lint/机械检查，无法机械化才精炼记入上方项目自身规则（≤8 条）。

## 极简技能与工具路由（详细流程见对应 `SKILL.md`）
- **默认路由入口**：收到任何自然语言需求，先读 `00-auto-router` 判断阶段（含多会话新需求分流），再按需加载技能：
  - 日常流程：`01-grill-beginner`、`02-spec-propose`、`03-spec-apply`、`04-spec-archive`、`05-understand-first`、`06-bug-fix`、`07-time-machine`、`08-subagent-dispatch`（Cursor 在 `.cursor/skills/`，Codex 在 `.codex/skills/`）。
- **统一 `dc-` 指令速查**：
  - 自动探测体检、单卡预览与两档目录重塑：`dc-init`（`/dc-init` · `$dc-init`）
  - 存量项目分析/接管：`dc-jiexufenxi`（`/dc-jiexufenxi` · `$dc-jiexufenxi` · `/dc-analyze` · `$dc-analyze`）→ `dc-jiexukaifa`（`/dc-jiexukaifa` · `$dc-jiexukaifa` · `/dc-takeover` · `$dc-takeover`）
  - 文档防漂移与旧文档核真转化：`dc-tongbu`（`/dc-tongbu` · `$dc-tongbu` · `/dc-sync` · `$dc-sync`）
  - 套件检查更新：`dc-gengxin`（`/dc-gengxin` · `$dc-gengxin` · `/dc-update` · `$dc-update`）
- **真相与工具位置**：总览见 `README.md`，规格真相见 `specs/project.md`、`specs/current/`（含 `legacy-docs-index.md`）、`specs/active/`、`specs/archive/`、`specs/backlog.md`，测试报告见 `qa/reports/`，旧资料归档见 `.dev-coach/legacy-archive/`；零依赖工具见 `.dev-coach/scripts/`（`doctor.mjs`、`progress.mjs`、`command-style.mjs`、`spec-check.mjs`、`doc-sync.mjs`、`legacy-archive.mjs`、`worktree.mjs`、`checkpoint.mjs`、`board.mjs`、`continue.mjs`、`update.mjs`，用法见对应技能或 `--help`）。
