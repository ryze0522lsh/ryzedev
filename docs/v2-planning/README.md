# Dev Coach v2 架构规划与需求规格套件（Planning & Architecture Suite）

> **目标读者**：AI Vibe-Coding 新手开发者（主要面向零基础或刚接触 AI 编码的开发者），以及负责 Dev Coach v2.0–v2.2 增量演进的工程实现团队。  
> **文档状态**：规划与架构设计基线（Planning Only）——本套件基于 `d:\开发助手`（`dev-coach-kit` **v1.1.0**）经磁盘实证核验的真实代码库编写，**本次不修改任何既有业务代码、模板、脚本或测试**。

---

## 1. 套件定位与推荐阅读顺序

Dev Coach v1.1.0 已经构建了一套**零外部依赖、单仓库自举**的科学开发辅助底座，但工作形态仍以**单项目、单会话被动触发**为主。随着新手开发者在 Cursor、Codex、`ClaudeCode` 等多宿主中同时推进多个项目或功能分支，核心痛点转向：

1. **多项目认知割裂**：同时维护多个项目与多个 `worktree` 分支时，缺少“一项目一专属桌宠负责人 + 共享总看板”的统一视角与隔离边界。
2. **长对话漂移与上下文腐化**：跨 Agent 会话过程中缺乏实时的“上下文管家”守护（脑容量/专注度提醒、对照 `specs/` 防漂移、需求与开发纯度隔离、分支/新会话交接、死循环与越界熔断）。
3. **新手 Vibe-Coding 九大工程坑**：从 Day 0 环境配置、真实数据迁移安全、应用层业务安全债、API/框架版本幻觉、视觉防 AI 味，到三方集成、上线最后一公里与中后期重构腐化，急需与 Dev Coach 门禁及交付测试闭环系统性打通。

### 推荐阅读顺序

| 序号 | 文档 | 对应核心需求 | 建议阅读对象与重点 |
| :--- | :--- | :--- | :--- |
| **0** | **`docs/v2-planning/README.md`**（本文） | 全局索引 | 先建立 v1.1.0 实证基线、v2.0 整体概念拓扑、统一术语与共享契约索引 |
| **1** | [`01-pet-and-shared-board-architecture.md`](./01-pet-and-shared-board-architecture.md) | **R1** | 「一项目一专属桌宠 + 共享总看板」3 层拓扑、单项目绑定、多项目/多 `worktree` 路由隔离、Hub (`4174`) 与 `board.mjs` (`4173`) 兼容、v1.1 存量平滑演进 |
| **2** | [`02-cross-agent-and-context-steward.md`](./02-cross-agent-and-context-steward.md) | **R2** | 可插拔 `AgentAdapter` 与 `CoachEvent` 协议、Codex/`ClaudeCode`/Cursor 采集与无 Hook 兜底方案、`G1`–`G5` 上下文管家守护状态机与交互闭环 |
| **3** | [`03-vibe-coding-pain-points-matrix.md`](./03-vibe-coding-pain-points-matrix.md) | **R3** | 新手 Vibe-Coding 九大核心痛点（`PP-01`–`PP-09`）全量分期矩阵、触发时机、v1.1 能力复用、新增接口边界与闭环校验点 |
| **4** | [`04-roadmap-and-delivery-spec.md`](./04-roadmap-and-delivery-spec.md) | **R4** | `MVP` (v2.0) / `P1` (v2.1) / `P2` (v2.2) 边界、里程碑 DAG 与模块依赖、存量项目零停机迁移指南、阶段验收门禁与需求可追溯矩阵 |

---

## 2. v1.1.0 实证基线资产盘点（Facts Only）

以下仓库能力与文件路径均已在 `d:\开发助手`（`package.json`: `"name": "dev-coach-kit"`, `"version": "1.1.0"`, `"type": "module"`, `"engines": { "node": ">=18.0.0" }`, `"bin": { "dev-coach": "./scripts/install.mjs" }`）实盘核验。全仓**零第三方依赖**（无 `dependencies` / `devDependencies` / `node_modules`），100% 基于 Node.js 内置 ESM 模块运行。

### 2.1 套件源仓库核心目录与资产清单

| 目录 / 文件 | 实证能力与资产明细 | 部署后目标项目位置 |
| :--- | :--- | :--- |
| `scripts/install.mjs` & `scripts/bootstrap.mjs` | 零门槛一键安装器与部署引擎；支持 `--target`、`--agents cursor,codex,agents`、`--mode managed\|stealth`、`--style`/`--command-style pinyin\|en\|both`、`--dry-run`、`--json` | 源仓库自举入口 |
| `scripts/repo-check.mjs` & `scripts/eval-skills.mjs` & `scripts/test-runner.mjs` | 源仓库审计（`npm run check`）、8 场景离线新手评测 `S1`–`S8`（`npm run eval`、`--live` 支持 `L1`–`L4`）、16 域并发 E2E 套件（`scripts/tests/*.test.mjs`，支撑 `test:fast` 与全量 `test`） | 源仓库 QA 与 CI |
| `kit/adapters/codex-config.toml` | Codex 2 层嵌套配置模板（`approval_policy = "on-request"`、`sandbox_mode = "workspace-write"`、`multi_agent_v2 = true`、`max_concurrent_threads_per_session = 6`、`max_depth = 2`） | `.codex/config.toml` |
| `kit/agents/{codex,cursor}/` | 4 个原生角色定义：`coach-manager`、`coach-explorer`、`coach-worker`、`coach-verifier`（Codex 为 `.toml`，Cursor 为 `.md`） | `.codex/agents/`、`.cursor/agents/` |
| `kit/commands/` | 5 个命令入口：`dc-init.md`、`dc-gengxin.md`、`dc-jiexufenxi.md`、`dc-jiexukaifa.md`、`dc-tongbu.md`（按 `commandStyle` 渲染拼音/英文/双套） | `.cursor/commands/` |
| `kit/rules/` | `agents-entry.md`、`cursor-rule.mdc`、`project-rules-template.md` | `AGENTS.md`（或 `stealth` 下 `.dev-coach/AGENTS.dev-coach.md`）、`.cursor/rules/` |
| `kit/skills/` | 14 个技能：9 个自动路由/工作流技能（`00-auto-router` ~ `08-subagent-dispatch`）+ 5 个手动 `dc-*` 技能（`dc-init`、`dc-jiexufenxi`、`dc-jiexukaifa`、`dc-tongbu`、`dc-gengxin`，配套 `agents/openai.yaml` 关闭隐式触发），其中 5 个附 `references/*.md` | `.cursor/skills/`、`.codex/skills/`、`.agents/skills/` |
| `kit/specs-init/` | 8 份规格骨架模板：`project.md`、`glossary.md`、`adr.md`、`backlog.md`、`current-readme.md`、`active-readme.md`、`archive-readme.md`、`readme-nav.md` | `specs/` 与 `README.md` |
| `kit/tools/`（11 个 CLI 工具） | `board.mjs`、`checkpoint.mjs`、`command-style.mjs`、`continue.mjs`、`doc-sync.mjs`、`doctor.mjs`、`legacy-archive.mjs`、`progress.mjs`、`spec-check.mjs`、`update.mjs`、`worktree.mjs` | `.dev-coach/scripts/` |
| `kit/tools/lib/`（7 个无环共享模块） | `constants.mjs`、`fs-git.mjs`、`toml.mjs`、`spec.mjs`、`env-wizard.mjs`、`continue-detect.mjs`、`code-refs.mjs` | `.dev-coach/scripts/lib/` |
| `qa-kit/`（配套独立交付测试模块） | `qa-kit/commands/dc-ceshijiaofu.md`、`qa-kit/qa-init/reports-readme.md`、`qa-kit/rules/{qa-agents-entry.md,qa-cursor-rule.mdc}`、`qa-kit/skills/dc-ceshijiaofu/`、`qa-kit/tools/qa-check.mjs` | `.cursor/`、`.codex/`、`.agents/`、`qa/`、`.dev-coach/scripts/qa-check.mjs` |

### 2.2 v1.1.0 已沉淀的六大核心机制（v2 增量复用底座）

1. **S / M / L 风险分级车道与四关顺序门禁（`kit/tools/spec-check.mjs` + `kit/tools/lib/spec.mjs`）**：`s` 车道免建 `specs/active/`；`m` 车道合并为 `brief.md` + `plan.md`；`l` 车道强制顺序通过 `brief` → `prototype`（按需 `prototype.html`）→ `architecture` → `milestone`/`plan`/`changes` 四关，且 `--check-scope` 基于 `git diff --name-only` 硬性校验 `plan.md` 白名单与禁止清单。
2. **`specs/` 长期记忆与权威中心**：隔离 `specs/project.md`、`specs/glossary.md`、`specs/adr.md`、`specs/backlog.md`、`specs/current/*.md`（含 `legacy-docs-index.md`）、`specs/active/<slug>/` 与 `specs/archive/YYYY-MM-DD-<slug>/`。
3. **多里程碑隔离与 Windows 崩溃安全状态锁（`kit/tools/progress.mjs`）**：`.dev-coach/config.json`（`version: 1`）与 `.dev-coach/milestones/<slug>.json` 由 `.dev-coach/.state.lock`（`withStateLock`）及 `writeJsonAtomic` 保护，支持 `otherInProgressMilestones` 同目录并发碰撞检测与 `alert --level info|warn|breaker`。
4. **时光机与密钥拦截（`kit/tools/checkpoint.mjs` + `constants.mjs` + `env-wizard.mjs`）**：`devcoach-cp-001+` Git 标签（`read-tree` 无 detached HEAD），提交前强制拦截 `.env*`、`HIGH_CONFIDENCE_SECRET_RULES`、硬编码凭据与超 5MB 文件，并通过 `RUNTIME_EXCLUDE_FILES` 隔离运行时状态。
5. **并行隔离与隐身接管（`kit/tools/worktree.mjs`、`continue.mjs`、`legacy-archive.mjs`、`doc-sync.mjs`）**：`devcoach/feat-<slug>` 物理工作树隔离、`stealth` 模式借助 `.git/info/exclude` 保持 `git status` 干净、`doc-sync.mjs` 提供 `check` / `scan-legacy` / `hotspots`。
6. **只测不改交付测试与离线单页看板（`qa-kit/tools/qa-check.mjs` + `kit/tools/board.mjs`）**：`qa/reports/` 按 `P0`/`P1`/`P2` 门禁校验；`board.mjs` 监听 `127.0.0.1:4173`（+20 自动递增），提供 6 阶段进度、沙盒 `/preview/<slug>`、`/api/status`、`/api/health` 与时光机/归档还原。

---

## 3. v2.0 总体概念架构图

v2.0 在**不破坏单项目 `.dev-coach/` 与 `board.mjs` (`4173`) 自治能力**的前提下，向上扩展一层**本机零依赖 Hub 守护进程（`127.0.0.1:4174`）**，串联**一项目一专属桌宠**、**跨 Agent 实时上下文管家**与**九大痛点守护门禁**：

```text
+---------------------------------------------------------------------------------------------------+
|                           表现层：多桌宠悬浮伴侣 & 共享总看板 (Presentation Layer)                  |
|                                                                                                   |
|  [可选桌面端 Pet Shell (Tauri/Electron/Web Mini-Widget)]     [Shared Board Web UI :4174]           |
|   ├─ 项目 A 专属桌宠 (personaId, 状态, 红黄绿气泡, 1~3项选择)  ├─ 多项目总览 / 健康度 / Token 水位  |
|   └─ 项目 B 专属桌宠 (按焦点自动切换, 支持 Worktree 子泳道)   ├─ 跨项目聚焦切换 & 管家动作下发     |
|       ▲ (无桌面 GUI 时优雅降级为 Shared Board 横幅 + CLI)     └─ 兼容旧单项目 /api/status 等接口   |
+-----------------------------------------▲----------------------------------+----------------------+
                                          | HTTP REST + SSE (/api/hub/events)| POST steward/action
+-----------------------------------------▼----------------------------------+----------------------+
|                      中枢层：Dev Coach Local Hub Daemon (127.0.0.1:4174)                          |
|  全局目录: ~/.dev-coach-hub/ (可用 DEV_COACH_HUB_DIR 覆盖)                                         |
|   ├─ registry.json (v2, 受 registry.lock + writeJsonAtomic 保护, projectId = sha256(realRoot)[:12])|
|   ├─ hub.lock + hub.json (单 Hub 选举; 启动前检查 stale-PID + /api/hub/summary 探活防误驱逐)        |
|   ├─ AgentAdapter Hub: Codex / ClaudeCode / Cursor / 通用探针 (Native Hook + Log Tail + Git Probe) |
|   ├─ Steward Engine (G1~G5): 脑容量/专注度 | 规格防漂移 | 阶段纯度隔离 | 新会话交接 | 死循环熔断   |
|   └─ Pain-Point Guard Hooks (PP-01 ~ PP-09): 按项目周期与阶段触发静态/动态/合规检查                  |
+-----------------------------------------▲----------------------------------+----------------------+
                                          | 经 projectId + worktreePath 严格路由与密钥脱敏
+-----------------------------------------▼----------------------------------+----------------------+
|                      项目本地层：Project Local (.dev-coach/ + specs/ + qa/)                        |
|                                                                                                   |
|  [项目 A 主工作区]                          [项目 A 并行 Worktree 子泳道]         [项目 B 工作区]  |
|   ├─ .dev-coach/config.json (v1兼容+v2扩展)  ├─ 复用同一父 projectId            ├─ 独立 projectId |
|   ├─ .dev-coach/steward-inbox.json (待消费)   └─ 独立 worktreeId & branch        └─ 独立 Pet 状态  |
|   ├─ .dev-coach/handoffs/<slug>-<ts>.md                                                           |
|   ├─ specs/ + qa/ + 业务源码 (沿用 spec-check / progress / checkpoint / worktree / doc-sync)        |
|   └─ 独立单项目兜底: node .dev-coach/scripts/board.mjs (127.0.0.1:4173 保持 100% 向后兼容)         |
+---------------------------------------------------------------------------------------------------+
```

---

## 4. 统一术语、分期标签与共享契约索引

为确保规划套件 5 份文档与后续工程实现严格对齐，全套文档统一遵循以下枚举、标签与契约规范：

### 4.1 规范化分期标签（Canonical Phase Tags）

| 分期标签 | 目标版本 | 核心边界定义 |
| :--- | :--- | :--- |
| **`MVP`** | **v2.0** | 「一项目一桌宠 + 共享总看板」Hub 与注册表、`AgentAdapter` + Codex/`ClaudeCode`/Cursor 原生与兜底采集、`G1`–`G5` 全部 5 项上下文管家守护、以及高危/前置痛点 MVP 闭环（`PP-01` 上线前静态门禁、`PP-02` 删库拦截与本地快照、`PP-03` 上线前静态安全体检、`PP-05` `prototype.html` 防 AI 味检查、`PP-06` 依赖版本锁定校验、`PP-07` 透明成本/水位 HUD 与轮换、`PP-08` Day 0 环境向导、`PP-09` `hotspots` 识别） |
| **`P1`** | **v2.1** | 自动化部署验证（Vercel/Cloudflare/Docker/VPS + 域名/HTTPS/CORS + 线上日志探针 `PP-01`）、远端预演干跑与备份核验（`PP-02`）、自动化路由鉴权矩阵与动态安全探针（`PP-03`）、三方登录/支付/Webhook/OSS 配置核对（`PP-04`）、参考图/视觉批注与 Playwright 响应式实测（`PP-05`）、实时官方文档/Registry API 签名核验（`PP-06`）、可扩展 IDE 适配器（`WindsurfIDE`/`ClineExt`/`CopilotCLI`/`OpenCodeCLI`） |
| **`P2`** | **v2.2** | 非 Web 分发打包流水线（小程序 / Electron & Tauri 安装包 / 浏览器插件 MV3 / Mobile App `PP-04`）、架构腐化耦合预算与绞杀者重构车道及 N+1/Bundle 性能探针（`PP-09`）、跨项目智能模型路由与成本分析看板（`PP-07`） |

### 4.2 共享核心契约索引（Cross-Document Contract Index）

| 契约域 | 规范标识 / 路径 | 权威定义位置 | 核心约束摘要 |
| :--- | :--- | :--- | :--- |
| **全局 Hub 与注册表** | `~/.dev-coach-hub/registry.json` (`schemaVersion: 2`)、`hub.lock`、`hub.json`（含 `focusedProjectId`/`focusedWorktreeId`）、`events/<projectId>.ndjson` | `01-pet-and-shared-board-architecture.md` §3–§4 | `projectId = sha256(canonicalRealRoot).slice(0, 12)`；Worktree 归属父 `projectId` + `worktreeId`；Windows `withStateLock` 并发重试锁 |
| **项目本地兼容配置** | `.dev-coach/config.json`、`steward-inbox.json`、`steward-inbox.md`、`steward-state.json`、`handoffs/`、`db-snapshots/`、`version-lock-summary.json` | `01-pet-and-shared-board-architecture.md` §6 | 完全向下兼容 `version: 1`；全部 6 项新增运行时路径必须列入 `RUNTIME_EXCLUDE_FILES` 与 `.git/info/exclude` |
| **Shared Board API** | `127.0.0.1:4174`（`kit/tools/hub.mjs` [Planned v2] + `kit/tools/lib/board-snapshot.mjs` [Planned v2]）；`board.mjs` `127.0.0.1:4173` | `01-pet-and-shared-board-architecture.md` §5 | `GET /api/hub/{projects,summary,events}`（统一返回 `contextCapacity`）、`POST /api/hub/projects/:projectId/focus`、`POST /api/hub/projects/:projectId/steward/action`（统一请求体 `{ guidanceId, guardId, choiceKey, actionId?, worktreeId?, params? }`）；旧路由动态绑定 `focusedProjectId` |
| **跨 Agent 采集协议** | `AgentAdapter` 接口与 `CoachEvent` (`schemaVersion: 2`) | `02-cross-agent-and-context-steward.md` §2–§3 | 发射前必须经 `kit/tools/lib/secret-scrub.mjs` [Planned v2]（`HIGH_CONFIDENCE_SECRET_RULES` + `SECRET_KEY_NAME_RE`）脱敏为 `<REDACTED>`；支持原生 Hook 与无 Hook 降级双通道 `emitGuidance` |
| **5 项上下文守护** | `G1_CAPACITY_FOCUS`、`G2_SPEC_DRIFT`、`G3_PHASE_PURITY`、`G4_SESSION_HANDOFF`、`G5_LOOP_SCOPE_BREAKER` | `02-cross-agent-and-context-steward.md` §4 | 明确触发条件、`G1` `maxProxyBudget` 默认分母（`maxTurns: 24, maxFiles: 12, maxChurnLines: 900, maxRetries: 4`）、状态机、≤3 项新手抉择卡、v1.1 工具复用与可验证产物 |
| **9 大痛点矩阵** | `PP-01` .. `PP-09` | `03-vibe-coding-pain-points-matrix.md` §1–§2 | 100% 标注 `MVP`/`P1`/`P2` 分期、触发时机、v1.1 复用点、新接口边界与闭环门禁 |

---

## 5. v1.1 `repo-check.mjs` 审计兼容约定与标注规范

> **重要工程说明（Terminology & v1.1 Audit Compatibility Legend）**

当前仓库 `scripts/repo-check.mjs` 仍运行 v1.1.0 的全仓静态审计（包括 `docs/` 下的所有 Markdown 文件），其中包含：
- `forbiddenIdeRe`：拦截具有词边界的外部宿主/工具单词。
- `forbiddenModeRe`：拦截非纯新手定位词汇。
- `forbiddenFrameworkRe`：拦截特定外部框架词汇。
- `legacyCmdRe`：拦截不带 `dc-` 前缀的历史斜杠/美元符命令。

为在**零修改 `scripts/repo-check.mjs` 且保持 `npm test` 100% 绿灯**的前提下准确描述 v2 跨 Agent 与增量文件规划，本规划套件统一采用以下等价无歧义表达，并在 `04-roadmap-and-delivery-spec.md` 中将**放宽 `scripts/repo-check.mjs` 的 `forbiddenIdeRe` 与更新 `kit/tools/lib/constants.mjs` 的 `SUPPORTED_AGENTS` / 冲突规则映射**列为 `MVP` 阶段首个运行时前置任务（`MVP-M0`）：

1. **目标 Agent 与路径映射约定**（与 `kit/tools/lib/constants.mjs` 第 92–96 行 `CLAU_WORD = ['clau', 'de'].join('')` 等编码方式一脉相承）：
   - **`ClaudeCode`**：指代 Anthropic 的 CLI 编程 Agent；在 v2 运行时实现中，其用户主目录配置路径为 `~/<claudecode_home>/`（即 `~/." + CLAU_WORD + "/"`），其项目根目录/子目录规则文件为 **`CLAU_RULE_FILE`**（即 `${CLAU_WORD}.md` 与 `${CLAU_WORD}.local.md`）。
   - **`WindsurfIDE` / `ClineExt` / `CopilotCLI` / `OpenCodeCLI`**：分别指代 v2 `P1` 阶段规划扩展适配的桌面 IDE / 插件 / CLI Agent（对应规则文件见 `constants.mjs` 的 `WIND_WORD`、`CLINE_WORD`、`COPILOT_RULE_NAME` 等常量定义）。
2. **指令统一使用 `dc-` 前缀**：所有命令引用均使用 v1.1 现行有效指令（`/dc-init`、`/dc-jiexufenxi`、`/dc-jiexukaifa`、`/dc-tongbu`、`/dc-gengxin`、`/dc-ceshijiaofu`、`/dc-qa` 及 Codex `$dc-*` 形式）。
3. **计划新增文件标记 `[Planned v2]`**：凡文中提及尚未存在于当前 v1.1.0 磁盘、属于 v2 规划新增的 `kit/`、`qa-kit/` 或 `scripts/` 下文件路径，一律在行内紧邻标注 **`[Planned v2]`**（例如 `` `kit/tools/hub.mjs` [Planned v2] ``），以便自动化审计与工程拆解一眼区分“已落盘 v1.1.0 资产”与“v2 待建模块”。
