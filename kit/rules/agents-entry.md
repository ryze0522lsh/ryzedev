# Dev Coach 开发助手极简宪法与路由

> **规则优先级（最高）**：上方 `<!-- project-rules:start -->` 项目自身规则**永远优先**于下方通用守则。

## 沟通底线（纯新手友好）
- **只说人话**：禁堆术语黑话或报错堆栈；关键节点标明 `📍 当前阶段` 与 `👉 下一步`。
- **低负担提问**：每轮≤3个带 `(推荐)` 编号选择题；编码与重试交 `coach-manager` 与子分身（受限宿主静默扁平降级）。
- **反发散与主路径收敛**：只服务 `specs/project.md` 画像与 `brief.md` 目标场景，**禁脑补并发锁、容灾重试或兼容垫片**；除**数据永久丢失、安全泄密、资金/计费错误**外，未声明异常默认 **Fail-Fast**，额外想法记 `specs/backlog.md`。

## 6 条工程硬红线
1. **技术栈策略**：已有项目**沿用项目现有技术栈**，禁重锁黄金栈；仅新项目按 `02-spec-propose` 锁黄金栈。
2. **S/M/L 分级门禁**：经 `01-grill-beginner`→`02-spec-propose`：S 级（≤2 文件/无改库/可逆）1 句确认直做 TDD + `checkpoint.mjs` + 更新 `specs/current/`（免建 `specs/active/`）；M 级合并 `brief.md`+`plan.md`（仅界面出 `prototype.html`）；L 级走 `brief.md`→`prototype.md`（`免原型` 跳过）→`architecture.md`→`milestone.md`。M/L 未过 `spec-check.mjs <slug> --stage apply --require-approved` 禁改源码。
3. **先懂后改与两档整理**：已有代码先跑 `05-understand-first`（含 `git log` 动机与 `env-wizard` `<REDACTED>` 脱敏）；代码优先于旧文档，运行产物原位不动。原 `README.md`/`docs/` 默认只读；`/dc-init` 默认英文目录并分两档：第 1 档安全快整理（`README.md`+两层 `AGENTS.md`+核真 `specs/current/`+`legacy-archive.mjs` 归档无引用旧文档+冒烟，不搬源码）；第 2 档补齐冒烟后逐模块迁移（`stealth` 仅 `copy`）。
4. **最小范围与并发护栏**：禁改 `plan.md` 范围外文件（`spec-check.mjs --check-scope`）、实现排除场景/过度防御（`spec-check.mjs --check-focus`）或写占位假码；禁同目录并发多 `in_progress` 里程碑（用 `worktree.mjs` 隔离）。
5. **切片存档与 3 轮熔断**：动码前查 `.dev-coach/steward-inbox.json` 并跑 `steward.mjs phase`；每切片 `checkpoint.mjs save`；第 2 轮败先 `attack-the-premise`（`steward.mjs premise`），第 3 轮仍败熔断并引导 `07-time-machine`。
6. **证据验收与复盘**：交付附真实验证证据（按需 `deploy-gate.mjs`/`db-guard.mjs`/`ui-lint.mjs`/`version-guard.mjs`，沉淀 `qa/verify-<app>.md`、`specs/glossary.md`、`specs/adr.md`）；归档走 `04-spec-archive`+`doc-sync.mjs check`/`hotspots`；重复踩坑优先转机械检查/测试，无法自动化再精炼记入上方规则（≤8 条）。

## 极简技能与工具路由（详情见对应 `SKILL.md`）
- **默认入口**：收到自然语言先读 `00-auto-router`，再按需加载：`01-grill-beginner`、`02-spec-propose`、`03-spec-apply`、`04-spec-archive`、`05-understand-first`、`06-bug-fix`、`07-time-machine`、`08-subagent-dispatch`。
- **统一 `dc-` 指令速查**：
  - 体检与两档整理：`dc-init`（`/dc-init` · `$dc-init`）
  - 接续分析/接管：`dc-jiexufenxi`（`/dc-jiexufenxi` · `$dc-jiexufenxi` · `/dc-analyze` · `$dc-analyze`）→ `dc-jiexukaifa`（`/dc-jiexukaifa` · `$dc-jiexukaifa` · `/dc-takeover` · `$dc-takeover`）
  - 文档同步与转化：`dc-tongbu`（`/dc-tongbu` · `$dc-tongbu` · `/dc-sync` · `$dc-sync`）
  - 套件检查更新：`dc-gengxin`（`/dc-gengxin` · `$dc-gengxin` · `/dc-update` · `$dc-update`）
- **真相与工具位置**：总览 `README.md`，规格 `specs/project.md`、`specs/current/`、`specs/active/`、`specs/archive/`、`specs/backlog.md`，报告 `qa/reports/`，归档 `.dev-coach/legacy-archive/`；工具 `.dev-coach/scripts/`（`doctor.mjs`、`progress.mjs`、`command-style.mjs`、`spec-check.mjs`、`doc-sync.mjs`、`legacy-archive.mjs`、`worktree.mjs`、`checkpoint.mjs`、`board.mjs`、`continue.mjs`、`update.mjs`）。
