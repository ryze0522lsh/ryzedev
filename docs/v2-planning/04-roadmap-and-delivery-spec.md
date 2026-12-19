# 04. 分阶段演进路线图与可落地交付规范（R4）

> **对应需求**：`ORIGINAL_REQUEST.md` **R4**  
> **覆盖周期**：**`MVP` (v2.0)** → **`P1` (v2.1)** → **`P2` (v2.2)**  
> **工程执行目标**：可直接导入 Dev Coach 自身 `specs/active/<slug>/` 四关门禁与 S/M/L 车道，指导后续多波次 TDD 开发、独立审查与零回归交付。

---

## 1. 分阶段范围边界（Deliverables & Non-Goals）

### 1.1 `MVP`（v2.0）：一宠一项目 + 跨 Agent 上下文管家 + 致命坑前置门禁

| 维度 | 必须交付内容（In Scope） | 明确不做（Non-Goals，留待 `P1`/`P2`） |
| :--- | :--- | :--- |
| **仓库前置解禁（`MVP-M0`）** | 放宽 `scripts/repo-check.mjs` 的 `forbiddenIdeRe` 约束（允许 `ClaudeCode` 与可扩展端配置）；更新 `kit/tools/lib/constants.mjs` 的 `SUPPORTED_AGENTS`（加入 `'claudecode'`）、`ROOT_CONFLICT_RULE_MAP`/`SUBDIR_CONFLICT_RULE_MAP`（停止将 `CLAU_RULE_FILE` 当冲突旧规则归档）及 `RUNTIME_EXCLUDE_FILES` | 暂不放开 `forbiddenModeRe`（纯新手定位）与 `forbiddenFrameworkRe`；暂不接管 `WindsurfIDE`/`ClineExt`/`CopilotCLI`/`OpenCodeCLI` 原生插件 |
| **R1 底座与总看板** | `~/.dev-coach-hub/`（`registry.json` v2 + Windows `registry.lock` + `hub.lock`/`hub.json` PID+HTTP 双重探活）；`git rev-parse --git-common-dir` 规范化 `projectId` 与 Worktree 子泳道路由；`kit/tools/hub.mjs` [Planned v2]（`4174` Shared Board + `/api/hub/*` + SSE + 动态绑定旧 `/api/*`）；桌面 Mini-Widget/浏览器轻量桌宠消费端；`board.mjs`（`4173`）100% 保留兼容 | 暂不强制打包独立跨平台 `Tauri`/`Electron` 原生桌面安装包（`MVP` 先交付零依赖浏览器浮窗/Mini-Widget + 可选桌面客户端协议）；暂不做云端同步 |
| **R2 跨 Agent 与 5 项守护** | `AgentAdapter` 与 `CoachEvent`（`schemaVersion: 2` + `<REDACTED>` 强制脱敏）；Codex、`ClaudeCode`、Cursor 三端原生 Hook + 无 Hook 降级采集（`session_log_tail`/`transcript_poll`/`git_fs_probe`）；`G1_CAPACITY_FOCUS`、`G2_SPEC_DRIFT`、`G3_PHASE_PURITY`、`G4_SESSION_HANDOFF`、`G5_LOOP_SCOPE_BREAKER` 完整状态机与双通道 `emitGuidance` | 暂不开发 `WindsurfIDE`/`ClineExt`/`CopilotCLI`/`OpenCodeCLI` 原生 Hook 桥接（统一走通用 `git_fs_probe` 兜底） |
| **R3 痛点 `MVP` 闭环** | `PP-01`（上线前 SQLite/临时目录/CORS/`.env` 静态检查）、`PP-02`（删库/清库 DDL 拦截 + 迁移前本地快照与回滚核验）、`PP-03`（上线前鉴权/IDOR/限流/注入/上传静态体检）、`PP-05`（`prototype.html` 令牌与防 AI 味清单）、`PP-06`（对照 `package.json`/`pyproject.toml` 锁文件核验版本）、`PP-07`（透明 `metered`/`estimated` 水位 HUD + S/M/L 模型分级建议）、`PP-08`（Day 0 Node/Git/镜像/Windows PowerShell/CRLF/端口排障向导）、`PP-09`（复用 `doc-sync.mjs hotspots`） | 暂不做 Vercel/Cloudflare/Docker 自动化部署与线上日志拉取（`P1`）；暂不做 Playwright 视觉批注对比（`P1`）；暂不做小程序/App/插件打包（`P2`） |

### 1.2 `P1`（v2.1）：云端上线实操验证、动态安全与视觉闭环、可扩展端

| 维度 | 必须交付内容（In Scope） | 明确不做（Non-Goals，留待 `P2`） |
| :--- | :--- | :--- |
| **R1 & R2 扩展** | 独立桌面端 Pet Shell（`Tauri` 可选安装包，消费 `4174` API）；扩展 `WindsurfIDE`、`ClineExt`、`CopilotCLI`、`OpenCodeCLI` 与 `.agents/skills/` 原生事件适配器 | 暂不做多机云端协同总看板 |
| **R3 痛点 `P1` 深度闭环** | `PP-01`（Vercel/Cloudflare/Docker/VPS 部署自检、域名/HTTPS/TLS/CORS/反代校验与生产日志探针）、`PP-02`（远端预演环境干跑与备份恢复演练）、`PP-03`（自动化路由-鉴权矩阵与动态安全探针）、`PP-04`（OAuth/支付/Webhook 签名与幂等/OSS CORS 后台核对清单）、`PP-05`（参考图/视觉批注与 Playwright/DevTools 多视口响应式验收）、`PP-06`（实时官方文档与 Registry API 签名核验） | 暂不做非 Web 端多端打包（小程序/App/MV3 插件留 `P2`）；暂不做自动化架构重构车道与性能回归预算（`P2`） |

### 1.3 `P2`（v2.2）：非 Web 分发、架构反腐化重构与智能成本路由

| 维度 | 必须交付内容（In Scope） |
| :--- | :--- |
| **非 Web 打包分发（`PP-04`）** | 微信小程序审核与域名配置门禁、Electron/Tauri 桌面签名安装包流水线、浏览器插件 Manifest V3 权限/CSP 门禁、Mobile App 打包发布前合规清单 |
| **从 1 到 100 反腐化（`PP-09`）** | 圈复杂度/跨模块耦合预算门禁、绞杀者模式（Strangler-Fig）渐进重构车道、N+1 查询 / 前端 Bundle 体积 / 内存泄漏性能探针集成进 `qa-kit/` |
| **跨项目智能路由（`PP-07`）** | 跨项目月度 Token 成本统计、按任务风险等级（S/M/L）自动推荐模型与性价比遥测面板 |

---

## 2. 里程碑 DAG 与模块依赖规范

### 2.1 `MVP`（v2.0）里程碑依赖有向无环图（DAG）

```text
   [MVP-M0] 审计解禁与常量基线升级 (S/M 级)
    (repo-check.mjs 放宽 + constants.mjs + fs-git.mjs canonicalRoot/realDirKey)
        │
        ├──────────────────────────────┬──────────────────────────────┐
        ▼                              ▼                              ▼
   [MVP-M1] Hub 注册表与隔离核心      [MVP-M2] 跨 Agent 协议与脱敏     [MVP-M4] Day-0 与静态痛点引擎
    (hub-registry + hub.lock +      (AgentAdapter + CoachEvent +     (doctor/env-wizard 扩展 +
     Shared Board 4174 + 4173兼容)   Codex/ClaudeCode/Cursor 采集)   PP-01/02/03/05/06/08 检查器)
        │                              │                              │
        └──────────────┬───────────────┘                              │
                       ▼                                              │
                  [MVP-M3] 上下文管家状态机与多宠交互                  │
                   (G1~G5 守护引擎 + steward-inbox + handoffs +        │
                    双通道 emitGuidance + Browser Pet Mini-Widget)    │
                       │                                              │
                       └──────────────────────┬───────────────────────┘
                                              ▼
                                     [MVP-M5] 集成收尾、兼容迁移与全量门禁
                                      (install/bootstrap/update/continue 联动 +
                                       eval-skills S9~S12 + 并发 E2E 套件)
```

### 2.2 全阶段里程碑拆解表（含模块边界与 Dev Coach 车道预备）

| 里程碑 ID | 分期 | 建议车道 | 涉及既有文件（修改）与规划新增文件（`[Planned v2]`） | 前置依赖 | 核心交付物与边界 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`MVP-M0`** | `MVP` | **M** | `scripts/repo-check.mjs`、`kit/tools/lib/constants.mjs`、`kit/tools/lib/fs-git.mjs`、`kit/tools/command-style.mjs`、`kit/tools/progress.mjs` | 无 | 完成 5 项仓库结构解禁：(1) 放宽 `repo-check.mjs` `forbiddenIdeRe`；(2) 将硬编码 `devToolFiles.length !== 11 \|\| qaToolFiles.length !== 1` 计数校验改为清单驱动校验；(3) 更新 `REQUIRED_TOOL_LIB_FILES`；(4) 更新 `allowedLocal` 导入白名单以允许新增 `kit/tools/lib/*.mjs`；(5) 同步 `BOOTSTRAP.md`/`docs/architecture.md` 表格并更新受影响的 3 个 v1.1 测试预期（`doc-sync-and-archive.test.mjs`、`bootstrap-deploy.test.mjs`、`install-and-agents-adapter.test.mjs`）。同时在 `constants.mjs`、`command-style.mjs` 与 `progress.mjs`（`buildDefaultConfig`/`sanitizeConfig`）纳入 `'claudecode'`、`CLAU_RULE_FILE` 规则迁移与全部 6 项 `RUNTIME_EXCLUDE_FILES` 路径（`steward-inbox.json`、`steward-inbox.md`、`steward-state.json`、`handoffs/`、`db-snapshots/`、`version-lock-summary.json`），并在 `fs-git.mjs` 新增规范化 `resolveCanonicalProjectRoot()` |
| **`MVP-M1`** | `MVP` | **L** | `kit/tools/lib/board-snapshot.mjs` [Planned v2]、`kit/tools/lib/hub-registry.mjs` [Planned v2]、`kit/tools/hub.mjs` [Planned v2]、`kit/tools/board.mjs`、`kit/tools/progress.mjs`、`kit/tools/worktree.mjs` | `MVP-M0` | 将 `getStatusSnapshot(projectRoot)` / `getHealthSnapshot(projectRoot)` 抽离至 `board-snapshot.mjs` [Planned v2] 供 `board.mjs` 与 `hub.mjs` [Planned v2] 共用；实现 `~/.dev-coach-hub/registry.json`（Windows `withStateLock`）、`hub.lock` + `hub.json`（含 `focusedWorktreeId` 及 PID + `/api/hub/summary` 双重探活）、Worktree 子泳道挂载、Shared Board (`4174`) 全部 REST/SSE 路由及动态绑定旧路由；`board.mjs` (`4173`) 零回归 |
| **`MVP-M2`** | `MVP` | **L** | `kit/tools/lib/secret-scrub.mjs` [Planned v2]、`kit/tools/adapters/base.mjs` [Planned v2]、`kit/tools/adapters/codex.mjs` [Planned v2]、`kit/tools/adapters/claudecode.mjs` [Planned v2]、`kit/tools/adapters/cursor.mjs` [Planned v2]、`kit/tools/adapters/generic-fs.mjs` [Planned v2] | `MVP-M0` | 标准化 `CoachEvent` v2 封装与 `<REDACTED>` 强制脱敏（复用 `HIGH_CONFIDENCE_SECRET_RULES` & `SECRET_KEY_NAME_RE`）；三端原生 Hook + 日志/Transcript/FS 降级采集与 `events/<projectId>.ndjson` 轮转写入 |
| **`MVP-M3`** | `MVP` | **L** | `kit/tools/lib/steward-engine.mjs` [Planned v2]、`kit/tools/steward.mjs` [Planned v2]、`kit/tools/pet-widget/` [Planned v2]（零依赖 HTML/CSS/JS Mini-Widget）、`kit/rules/`、`kit/skills/` | `MVP-M1`, `MVP-M2` | 实现 `G1`–`G5` 全部状态机（含 `G1` `metered`/`estimated` 分级、`G2` ≤3 项抉择与 S 级直通、`G3` 五态与 `IDLE_UNBOUND` 防死锁、`G4` `handoffs/<slug>-<ts>.md`、`G5` 2 轮 `attack-the-premise` / 3 轮熔断）、双通道 `emitGuidance` 与多宠气泡交互 |
| **`MVP-M4`** | `MVP` | **L** | `kit/tools/deploy-gate.mjs` [Planned v2]、`kit/tools/db-guard.mjs` [Planned v2]、`qa-kit/tools/security-gate.mjs` [Planned v2]、`kit/tools/ui-lint.mjs` [Planned v2]、`kit/tools/version-guard.mjs` [Planned v2]、`kit/tools/doctor.mjs`、`kit/tools/lib/env-wizard.mjs`、`kit/tools/spec-check.mjs`、`qa-kit/tools/qa-check.mjs`、`qa-kit/skills/dc-ceshijiaofu/` | `MVP-M0` | 落地 `PP-01`（上线前静态/SQLite/CORS/TLS 门禁 `deploy-gate.mjs`）、`PP-02`（本地快照与删库拦截 `db-guard.mjs`）、`PP-03`（静态业务安全体检 `security-gate.mjs`）、`PP-05`（`prototype.html` 令牌与防 AI 味 `ui-lint.mjs`）、`PP-06`（锁文件版本锚定 `version-guard.mjs`）、`PP-08`（`doctor.mjs --day0` & `env-wizard.mjs`）及 `PP-07`（`G1`/`G4` `contextCapacity` HUD），并挂入 `spec-apply`、`checkpoint.mjs` 与 `qa-check.mjs` |
| **`MVP-M5`** | `MVP` | **M** | `scripts/install.mjs`、`scripts/bootstrap.mjs`、`kit/tools/continue.mjs`、`kit/tools/update.mjs`、`kit/tools/legacy-archive.mjs`、`scripts/tests/`（新增 v2 域测试 [Planned v2]）、`scripts/eval-skills.mjs` | `MVP-M1`, `MVP-M3`, `MVP-M4` | 打通安装/接管/更新时自动绑定 Hub 与 `ClaudeCode` 非破坏式部署；明确 `continue.mjs clean-check` 保持**只读**验证（含 6 项新增运行时路径），而 `continue.mjs shell-off` 负责外部归档清理并同时解绑 `~/.dev-coach-hub/registry.json`、移除 `.cursor/hooks.json` 与 `CLAU_RULE_FILE` 受管标记区块；新增 Hub/Steward/PainPoint 端到端测试与离线场景评测 |
| **`P1-M1`** | `P1` | **L** | `kit/tools/adapters/registry.mjs` [Planned v2]、`kit/tools/adapters/{windsurfide,clineext,copilotcli,opencodecli}.mjs` [Planned v2]、`kit/tools/lib/constants.mjs` | `MVP-M5` | 通过声明式注册表与驱动接入 `WindsurfIDE`、`ClineExt`、`CopilotCLI`、`OpenCodeCLI` 及 `.agents/skills/` 增强事件采集 |
| **`P1-M2`** | `P1` | **L** | `kit/tools/deploy-gate.mjs` [Planned v2]、`kit/tools/db-guard.mjs` [Planned v2]、`kit/tools/lib/env-wizard.mjs`、`qa-kit/skills/dc-ceshijiaofu/` | `MVP-M5` | `PP-01`（`deploy-gate.mjs --probe-url` 部署与线上日志探针）、`PP-02`（`db-guard.mjs --staging-dry-run` 预演与恢复核验）、`PP-04`（`env-wizard.mjs --check-3p` 三方 OAuth/支付/Webhook/OSS 后台核对清单） |
| **`P1-M3`** | `P1` | **L** | `qa-kit/tools/security-gate.mjs` [Planned v2]、`qa-kit/tools/visual-audit.mjs` [Planned v2]、`kit/tools/board.mjs` | `MVP-M5` | `PP-03`（`security-gate.mjs` 动态路由-鉴权与 IDOR 探针模式）与 `PP-05`（`visual-audit.mjs` [Planned v2] + `board.mjs` 预览区域批注 API + Playwright 多断点响应式验收） |
| **`P1-M4`** | `P1` | **M** | `kit/tools/version-guard.mjs` [Planned v2]、可选桌面 Pet 客户端壳（独立仓或 `clients/pet-shell/` [Planned v2]） | `MVP-M5` | `PP-06`（`version-guard.mjs --live-docs` 实时官方文档与 Registry API 签名核验）；可选 `Tauri` 桌面悬浮桌宠客户端打包发布（纯消费 `4174` API，不污染核心零依赖仓库） |
| **`P2-M1`** | `P2` | **L** | `kit/tools/packaging-gate.mjs` [Planned v2]、`qa-kit/skills/dc-ceshijiaofu/` | `P1-M2` | `PP-04` 非 Web 分发门禁与打包流水线（小程序、Electron/Tauri 安装包、浏览器插件 MV3、Mobile App） |
| **`P2-M2`** | `P2` | **L** | `kit/tools/doc-sync.mjs`、`kit/tools/perf-and-arch-check.mjs` [Planned v2] | `P1-M3` | `PP-09` 架构耦合/复杂度预算、绞杀者重构车道与 N+1 / Bundle / 内存性能探针 |
| **`P2-M3`** | `P2` | **M** | `kit/tools/hub.mjs` [Planned v2]、`kit/tools/lib/steward-engine.mjs` [Planned v2] | `P1-M4` | `PP-07` 跨项目成本预算、模型分级智能建议与长期效能分析 |

> **Dev Coach 自举执行纪律**：后续实施每一个里程碑时，必须使用 Dev Coach 自身 `spec-check.mjs`（M/L 级四关门禁与 `plan.md` `--check-scope` 爆炸半径校验）推进；严禁同目录多个 `in_progress` 里程碑并发改码（并行实施 `MVP-M1` / `MVP-M2` / `MVP-M4` 时，须用 `kit/tools/worktree.mjs create --slug <milestone>` 物理隔离，并统一在共享 Hub 测试中验证同一 `projectId` 多泳道行为）。

---

## 3. 存量 v1.1.0 项目零停机向后兼容迁移路径

针对已经在本地运行 v1.1.0 的四类存量项目，v2 升级采用**“只增不破、懒绑定、可回退”**的四步零停机迁移路径：

### 3.1 迁移全景步骤

| 存量项目类型 | 第 1 步：套件安全同步 | 第 2 步：配置与规则兼容 | 第 3 步：Hub 懒注册与专属桌宠上线 | 第 4 步：验证与零损失回退 |
| :--- | :--- | :--- | :--- | :--- |
| **`managed` 正常托管项目** | 运行 `/dc-gengxin`（或 `node .dev-coach/scripts/update.mjs`），仅增量更新受管脚本/技能，绝不覆盖 `specs/`、`qa/reports/`、`.dev-coach/config.json` 与 `.dev-coach/milestones/` | `progress.mjs` / `hub.mjs` [Planned v2] 读取 `config.json`（`version: 1`），对缺失的 `hub`/`pet`/`steward` 块采用内存安全默认值；若项目存在 `CLAU_RULE_FILE`，提示一次是否注入标记区块（默认可选，不强删） | 首次运行 `doctor.mjs` 或启动 `hub.mjs` [Planned v2] 时，按 `git --git-common-dir` 计算 `projectId` 写入 `~/.dev-coach-hub/registry.json` 并生成专属桌宠，同时将已有活跃里程碑同步展示到 Shared Board | 可继续使用旧 `board.mjs`（`4173`）或新 Shared Board（`4174`）；如需回退版本，直接通过 `checkpoint.mjs` 或重装 v1.1.0 即可，删除 `~/.dev-coach-hub/` 不影响本地项目 |
| **`stealth` 隐身接管项目** | `update.mjs` 保持 `mode: "stealth"` 与 `continue-state.json` 不变；自动刷新 `.git/info/exclude` 排除区与 `RUNTIME_EXCLUDE_FILES`（含 6 项新增运行时路径：`steward-inbox.json`、`steward-inbox.md`、`steward-state.json`、`handoffs/`、`db-snapshots/`、`version-lock-summary.json`） | **绝不改写原仓库 `AGENTS.md`、`README.md`、`CLAU_RULE_FILE` 或 `.gitignore`**；守则增量更新至 `.dev-coach/AGENTS.dev-coach.md`；`legacy-archive.mjs` 维持 `copy` 模式 | 注册进 `registry.json` 时标记 `mode: "stealth"`；`ClaudeCode` 等适配器仅读写本机 `~/<claudecode_home>/` 或 `.dev-coach/`，保持 `git status --porcelain` 100% 干净 | 交差归还前运行只读 `continue.mjs clean-check` 与清理 `continue.mjs shell-off`，会自动将全部 6 项新运行时文件一并外部归档清理、解除 Hub 注册绑定并清除 `.cursor/hooks.json` 残留 |
| **已开启多 `worktree` 的项目** | 主目录执行 `update.mjs` 后，已有兄弟 worktree 通过在各自目录执行 `update.mjs`（或 `scripts/install.mjs --target <wtDir>`）及 `hub.mjs` [Planned v2] 自动重扫描注册表完成同步 | 各 worktree 保留各自 `.dev-coach/milestones/<slug>.json` 与 `milestone-progress.json` | 主目录与所有兄弟 worktree 通过 `git rev-parse --git-common-dir` 解析出**完全相同的父 `projectId`**，自动收敛为同一项目桌宠下的多个 `activeWorktrees[]` 子泳道 | 执行 `worktree.mjs remove --slug <slug>` 时自动通知 Hub 注销对应 `worktreeId` 子泳道，主项目桌宠不受影响 |
| **未升级的纯 v1.1.0 老项目** | 无需立刻运行 `update.mjs` | 保持原样运行 | 若用户手动将其目录挂载到 Hub 观察（只读探针模式 `git_fs_probe`），Hub 仅读取 `specs/` 与 `.dev-coach/` 状态展示于 Shared Board，不强迫写入项目目录 | 零侵入，随时可移除观察 |

---

## 4. 阶段验收门禁与全量需求可追溯矩阵

### 4.1 阶段验收门禁（Phase Acceptance Gates）

#### `MVP`（v2.0）验收门禁
1. **仓库自检与向后兼容门禁**：`node scripts/repo-check.mjs`、`node scripts/eval-skills.mjs`（含新增 `S9`–`S12` 管家与痛点场景 [Planned v2]）及全量 `node scripts/test-runner.mjs --suite=all` 全部退出 `0`；随 `MVP-M0`/`MVP-M5` 同步更新显式断言 v1.1 工具数与旧规则冲突映射的 3 个域测试（`doc-sync-and-archive.test.mjs`、`bootstrap-deploy.test.mjs`、`install-and-agents-adapter.test.mjs`），其余所有既有域测试套件保持**零回归**，standalone `board.mjs`（`4173`）行为 100% 兼容。
2. **多项目多宠隔离与 Windows 稳健性实测**：自动化测试验证同仓库多 `worktree` 合并至单一 `projectId`、跨仓库严格隔离、Windows 大小写路径归一、`registry.lock` 并发争用与异常退出后 `hub.lock`（PID + `/api/hub/summary` 双重探活）恢复。
3. **跨 Agent 与 5 项守护闭环验证**：Codex、`ClaudeCode`、Cursor 三端原生 Hook 与强制无 Hook 降级均能正常采集脱敏 `CoachEvent`（无明文密钥泄露）并完成 `G1`–`G5` 触发、双通道 `emitGuidance` 下发与状态恢复。
4. **痛点 `MVP` 门禁有效拦截**：故意注入 SQLite 上云陷阱、无快照 `DROP TABLE`、缺失鉴权路由、AI 味硬编码占位、错误依赖包版本、Day-0 Windows 编码/端口错误，均能被对应门禁可靠拦截并给出 ≤3 项新手修复指引。

#### `P1`（v2.1）验收门禁
- 通过 `qa-kit/` 实操与 Playwright 响应式验证；支持 `WindsurfIDE`/`ClineExt`/`CopilotCLI`/`OpenCodeCLI`；完成至少 1 套真实 Web 栈（如 `Next.js + Postgres/Cloudflare`）部署核对、动态路由鉴权探针与官方文档签名校验 E2E 测试。

#### `P2`（v2.2）验收门禁
- 完成至少 2 类非 Web 载体（如 Electron/Tauri 与 MV3 插件或小程序）打包前门禁实测；`PP-09` 热点复杂度预算与 N+1/Bundle 探针可阻断性能退化；跨项目成本分析看板数据与脱敏遥测一致。

### 4.2 全量需求可追溯矩阵（Traceability Matrix）

将 `ORIGINAL_REQUEST.md` 全部需求（`R1`–`R4`、`G1`–`G5`、`PP-01`–`PP-09` 及 Acceptance Criteria）100% 映射至规划文档章节、分期与验收门禁：

| 来源需求 / 契约标识 | 需求摘要 | 归属文档与章节 | 首期交付阶段 | 关键校验点 / Gate |
| :--- | :--- | :--- | :--- | :--- |
| **R1** | 「一项目一桌宠 + 共享总看板」3 层架构、单项目绑定、多宠路径/Worktree 隔离、Shared Board (`4174`) 与 `board.mjs` (`4173`) / v1.1 存量兼容 | `01-pet-and-shared-board-architecture.md` §1–§6；`04-*` §3 | `MVP` (v2.0) | `MVP-M1` / `MVP-M5`；`registry.json` + `git --git-common-dir` + `withStateLock` + `/api/hub/*` E2E |
| **R2.1（协议与采集）** | 可插拔 `AgentAdapter` 与 `CoachEvent`；Codex / `ClaudeCode` / Cursor 采集与无 Hook 兜底、密钥 `<REDACTED>` 脱敏、双通道 `emitGuidance` | `02-cross-agent-and-context-steward.md` §1–§3 | `MVP` (v2.0)（扩展端 `P1`） | `MVP-M2`；Hook + Log Tail + Git Probe 降级单测与密钥脱敏测试 |
| **R2.2 (`G1_CAPACITY_FOCUS`)** | 脑容量/专注度预警（`metered` vs `estimated` 置信度与 `maxProxyBudget` 分母，70%/85% 阈值） | `02-cross-agent-and-context-steward.md` §4.2 | `MVP` (v2.0) | `MVP-M3`；双模式阈值触发与 HUD 展示校验 |
| **R2.2 (`G2_SPEC_DRIFT`)** | 对照 `specs/` 原需求漂移预警（记入需求池 / 开 `worktree` 分支 / 更新原需求，S 级直通免误报） | `02-cross-agent-and-context-steward.md` §4.3 | `MVP` (v2.0) | `MVP-M3`；`spec-check.mjs --check-scope` + ≤3 项抉择验证 |
| **R2.2 (`G3_PHASE_PURITY`)** | 需求讨论与开发执行纯度隔离（五态状态机 + S 级/`06-bug-fix`/Tier-2 解锁防死锁 + `QA_READONLY_LOCKED`） | `02-cross-agent-and-context-steward.md` §4.4 | `MVP` (v2.0) | `MVP-M3`；越序写码拦截与 S 级/修 Bug 合法放行测试 |
| **R2.2 (`G4_SESSION_HANDOFF`)** | 分支与新会话切换建议及 `.dev-coach/handoffs/` 交接包生成 | `02-cross-agent-and-context-steward.md` §4.5 | `MVP` (v2.0) | `MVP-M3`；`checkpoint.mjs save` + 脱敏交接文档 + Starter Prompt 验证 |
| **R2.2 (`G5_LOOP_SCOPE_BREAKER`)** | 死循环与越界熔断（第 2 轮 `attack-the-premise`、第 3 轮硬熔断 + 振荡/破坏性命令/越界拦截 + 时光机回退） | `02-cross-agent-and-context-steward.md` §4.6 | `MVP` (v2.0) | `MVP-M3`；`progress.mjs alert --level breaker` + `checkpoint.mjs restore` |
| **R3 (`PP-01`)** | 上线最后一公里（SQLite/临时目录/CORS/环境静态检查 → Vercel/CF/Docker/HTTPS/线上日志） | `03-vibe-coding-pain-points-matrix.md` §2 (`PP-01`) | `MVP` + `P1` | `MVP-M4` 静态门禁；`P1-M2` 线上/容器验证 |
| **R3 (`PP-02`)** | 真实数据安全（删库拦截 + 迁移前本地快照与可逆检查 → 预演干跑与备份核验） | `03-vibe-coding-pain-points-matrix.md` §2 (`PP-02`) | `MVP` + `P1` | `MVP-M4` DDL 拦截与快照；`P1-M2` 预演恢复 |
| **R3 (`PP-03`)** | 应用层业务安全债（欠鉴权/IDOR/无限流/注入/上传静态门禁 → 动态鉴权矩阵探针） | `03-vibe-coding-pain-points-matrix.md` §2 (`PP-03`) | `MVP` + `P1` | `MVP-M4` `qa-kit` 静态扫描；`P1-M3` 动态探针 |
| **R3 (`PP-04`)** | 三方集成与非 Web 分发（OAuth/支付/Webhook/OSS 核对 → 小程序/桌面包/MV3/App 打包） | `03-vibe-coding-pain-points-matrix.md` §2 (`PP-04`) | `P1` + `P2` | `P1-M2` 后台核对清单；`P2-M1` 非 Web 打包门禁 |
| **R3 (`PP-05`)** | 视觉/UI 精确表达与防 AI 味（`prototype.html` 令牌清单 → 参考图批注与 Playwright 多视口验收） | `03-vibe-coding-pain-points-matrix.md` §2 (`PP-05`) | `MVP` + `P1` | `MVP-M4` 原型防 AI 味检查；`P1-M3` 视觉实测 |
| **R3 (`PP-06`)** | API 与框架版本幻觉（锁文件版本核验 → 实时官方文档/Registry 签名检查） | `03-vibe-coding-pain-points-matrix.md` §2 (`PP-06`) | `MVP` + `P1` | `MVP-M4` `package.json`/锁文件核验；`P1-M4` 实时核验 |
| **R3 (`PP-07`)** | Token 成本与长对话上下文腐化（水位 HUD + 分级建议 + `G1`/`G4` 轮换 → 跨项目预算与智能路由） | `03-vibe-coding-pain-points-matrix.md` §2 (`PP-07`) | `MVP` + `P2` | `MVP-M3`/`MVP-M4` HUD 置信度；`P2-M3` 跨项目路由 |
| **R3 (`PP-08`)** | Day 0 环境启动门槛（Node/Git/镜像/Windows PowerShell/UTF-8/CRLF/端口冲突引导修复） | `03-vibe-coding-pain-points-matrix.md` §2 (`PP-08`) | `MVP` (v2.0) | `MVP-M4` `doctor.mjs` + `env-wizard.mjs` 实测 |
| **R3 (`PP-09`)** | 中后期从 1 到 100 架构腐化、渐进重构与性能减负（`hotspots` + `legacy-archive` → 耦合预算/绞杀者车道/性能探针） | `03-vibe-coding-pain-points-matrix.md` §2 (`PP-09`) | `MVP` + `P2` | `MVP` 沿用 `hotspots`；`P2-M2` 预算与性能探针 |
| **R4 & 验收标准** | 分阶段 MVP 路线图、仓库真实性、零破坏代码冻结与独立审校核验 | `04-roadmap-and-delivery-spec.md` §1–§4；`README.md` | 本次规划交付 | `git status` 仅新增 `docs/v2-planning/`；`node scripts/repo-check.mjs` & `npm.cmd test` 退出 `0` |
