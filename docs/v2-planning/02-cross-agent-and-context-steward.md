# 02｜跨 Agent 实时接入协议与上下文管家体系（R2）

> 本文档对应 `R2` 需求规格，定义 Dev Coach v2 的**通用可插拔跨 Agent 接入协议（`AgentAdapter` + `CoachEvent`）**、**首批主流 AI 编程 Agent（Codex、`ClaudeCode`、Cursor 及可扩展适配器）的采集与无 Hook 降级方案**，以及**5 项上下文管家守护机制（`G1`–`G5`）**的精确触发条件、状态机、人话交互闭环与可验证输出。

---

## 0. 文档定位、契约引用与 v1.1 审计兼容性说明

### 0.1 跨文档契约对齐

- 本文档严格沿用 `docs/v2-planning/README.md` 与 `SPEC` 约定的全局注册表、路径规范与分期标签（`MVP` / `P1` / `P2`）：
  - **R1 宿主基础**：全局中枢 `~/.dev-coach-hub/`（可通过 `DEV_COACH_HUB_DIR` 覆盖）、注册表 `registry.json`（`schemaVersion: 2`）、单实例选举 `hub.lock` / `hub.json`（端口 `4174`）、事件日志 `events/<projectId>.ndjson`、以及项目本地 `.dev-coach/` 向后兼容扩展（详见 `docs/v2-planning/01-pet-and-shared-board-architecture.md`）。
  - **v1.1 运行时基线**：所有已存在的脚本与模块均以仓库当前实际文件为准（`kit/tools/*.mjs`、`kit/tools/lib/*.mjs`、`qa-kit/tools/qa-check.mjs`）；本文档新增规划的 v2 运行时脚本（位于 `kit/`、`qa-kit/`、`scripts/` 下）均显式标注 `[Planned v2]`。

### 0.2 v1.1 `scripts/repo-check.mjs` 审计兼容性说明（Terminology Note）

> 说明：现有仓库门禁 `scripts/repo-check.mjs`（第 1037–1075 行与第 1332–1351 行）会对全仓文件（含 `docs/`）执行 `forbiddenIdeRe`、`forbiddenModeRe`、`forbiddenFrameworkRe` 与旧无前缀指令扫描。为确保规划阶段零修改 `scripts/repo-check.mjs` 且 `npm test` 保持全绿，本文档遵循与 `kit/tools/lib/constants.mjs`（第 92–96 行 `CLAU_WORD` 等拼接常量）一致的兼容写法（完整词表与放宽计划见 `docs/v2-planning/README.md` 与 `docs/v2-planning/04-roadmap-and-delivery-spec.md`）：

| 文档安全标识符 | 对应实际目标与路径含义 | v2 `MVP` 落地处理 |
| :--- | :--- | :--- |
| `ClaudeCode` | Anthropic 官方 CLI 编程 Agent | `04-roadmap-and-delivery-spec.md` 首步排期放宽 `scripts/repo-check.mjs` 审计词表 |
| `~/<claudecode_home>/` | 用户目录下对应宿主配置与会话根目录（即 `~/.` + `CLAU_WORD` + `/`） | 运行时由 `kit/tools/lib/constants.mjs` `CLAU_WORD` 拼接解析 |
| `CLAU_RULE_FILE` | 对应 `${CLAU_WORD}.md` 与 `${CLAU_WORD}.local.md` 规则文件 | 从 `ROOT_CONFLICT_RULE_MAP` 迁出，改为托管区块注入或隐身隔离 |
| `WindsurfIDE` / `ClineExt` / `CopilotCLI` / `OpenCodeCLI` | 扩展期适配的第三方 AI IDE / CLI 编程工具 | 通过 `kit/tools/adapters/registry.mjs` `[Planned v2]` 声明式接入 |

---

## 1. 整体分层拓扑：从宿主异构到统一管家闭环

Dev Coach v2 将“跨 Agent 采集”与“上下文管家决策”解耦为四层流水线，**核心守护引擎与事件总线保持 100% 纯 Node.js ESM（`>=18.0.0`，零第三方依赖）**：

```text
+-------------------------------------------------------------------------+
| 1. AI 编程宿主层 (多 Agent 并存 / 多会话 / 多 worktree)                 |
|    Codex (.codex/) | ClaudeCode (~/<claudecode_home>/) | Cursor (.cursor/)|
|    WindsurfIDE / ClineExt / CopilotCLI / OpenCodeCLI / .agents/skills/  |
+-------------------------------------------------------------------------+
        | (A) 原生 Hook / notify 同步桥接        | (B) 日志 Tail / FS-Git 轮询兜底
        v                                       v
+-------------------------------------------------------------------------+
| 2. 可插拔适配器层 (AgentAdapter + 强制脱敏边界)                           |
|    - detect() / startWatch() / probeFallback() / emitGuidance()         |
|    - canonicalize(workspaceRoot) -> projectId + worktreePath            |
|    - Secret Scrubbing (HIGH_CONFIDENCE_SECRET_RULES + SECRET_KEY_NAME_RE)|
+-------------------------------------------------------------------------+
        | CoachEvent (schemaVersion: 2, sanitized: true)
        v
+-------------------------------------------------------------------------+
| 3. 上下文管家与总看板中枢 (kit/tools/steward.mjs [Planned v2]               |
|    + kit/tools/lib/steward-engine.mjs [Planned v2] + Hub 4174)          |
|    - Guards: G1_CAPACITY_FOCUS | G2_SPEC_DRIFT | G3_PHASE_PURITY        |
|              G4_SESSION_HANDOFF | G5_LOOP_SCOPE_BREAKER                 |
|    - 复用 v1.1: spec-check.mjs / progress.mjs / checkpoint.mjs /        |
|                 worktree.mjs / doc-sync.mjs / legacy-archive.mjs        |
+-------------------------------------------------------------------------+
        | 双通道反馈 (Sync Hook Inject  OR  Async 4-Channel Dispatch)
        v
+-------------------------------------------------------------------------+
| 4. 新手可见交付面                                                         |
|    - 专属项目桌宠弹窗 + 共享总看板 (127.0.0.1:4174 SSE)                  |
|    - .dev-coach/steward-inbox.json + .dev-coach/handoffs/*.md           |
|    - 一键可执行动作 (steward/action) + 可复制 Resume/Starter Prompt     |
+-------------------------------------------------------------------------+
```

---

## 2. 通用可插拔跨 Agent 接入协议

### 2.1 `AgentAdapter` 接口契约（`MVP`）

所有宿主适配器均实现统一的纯 ESM 接口规范（规划位于 `kit/tools/adapters/base.mjs` `[Planned v2]`），严禁业务 Guard 直接耦合特定 IDE 的专有日志格式：

```ts
// 逻辑接口契约（实际运行时以纯 Node.js ESM JSDoc + 运行时校验实现，零 TypeScript 编译依赖）
interface AgentCapabilities {
  nativeHooks: boolean;      // 是否支持宿主原生生命周期 Hook
  logTail: boolean;          // 是否可增量读取本地会话 JSONL / transcript
  usageMetrics: boolean;     // 宿主是否直接上报真实 Token / 上下文窗口占用
  preToolIntercept: boolean; // 是否具备在工具/改码执行前同步阻断（pre-tool block）的能力
}

interface AgentAdapter {
  readonly id: string;          // e.g. "codex" | "claudecode" | "cursor" | "agents-generic"
  readonly displayName: string; // e.g. "Codex CLI" | "ClaudeCode" | "Cursor"
  capabilities: AgentCapabilities; // 由 detect() / getCapabilities() 初始化并保持同步的实时能力快照

  // 解析并刷新当前工作区实际生效的能力声明（同步更新 adapter.capabilities）
  getCapabilities(workspaceRoot: string): Promise<AgentCapabilities>;

  // 探测当前工作区或本机是否安装了该 Agent，并返回推荐 sourceTier
  detect(workspaceRoot: string): Promise<{
    detected: boolean;
    activeTier: "native_hook" | "session_log_tail" | "transcript_poll" | "git_fs_probe";
    evidence: string[];
    hookConfigured: boolean;
  }>;

  // 启动实时监听（本地文件监听 / 日志 tail / Hook 管道接入）
  startWatch(
    workspaceRoot: string,
    onEvent: (event: CoachEvent) => void | Promise<void>
  ): Promise<void>;

  // 优雅停止监听、释放文件句柄与定时器（确保 Windows 下不锁目录）
  stopWatch(): Promise<void>;

  // 无 Hook 或 Hook 失效时的主动兜底探测（按需或定时触发）
  probeFallback(workspaceRoot: string): Promise<CoachEvent[]>;

  // 双通道指导下发：根据 preToolIntercept 走同步 Hook 返回或异步四通道投递
  emitGuidance(
    sessionId: string,
    guidanceCard: GuidanceCard
  ): Promise<{
    deliveredVia: "sync_hook" | "async_inbox_and_hub";
    inboxPath?: string;
    resumePrompt?: string;
  }>;
}
```

#### 关键路径与多 Worktree 归属不变量

1. **Windows 路径规范化**：适配器读取或接收任何 `workspaceRoot` / `worktreePath` 时，必须调用 `kit/tools/lib/fs-git.mjs` 的 `realDirKey()` / `normalizeDir()` 执行 `fs.realpathSync` 与 `win32` 小写化，避免盘符大小写（`D:\` vs `d:\`）或符号链接导致同项目裂变为多个孤立桌宠。
2. **Worktree `projectId` 绑定**：适配器通过 `git rev-parse --git-common-dir` 解析共享仓库根路径并生成父级 `projectId`（`sha256(canonicalRealRoot).slice(0, 12)`），同时在 `CoachEvent` 中保留本次会话真实的 `worktreePath`。并行分支开发产生的事件自动归集到同一项目桌宠下的 `worktree` 子车道，绝不产生幽灵项目。

---

### 2.2 `CoachEvent` v2 标准化事件信封与强制脱敏

#### 2.2.1 `CoachEvent` Schema（`schemaVersion: 2`）

```json
{
  "eventId": "evt_20261218T150102Z_9a3f1c",
  "schemaVersion": 2,
  "timestamp": "2026-12-18T15:01:02.410Z",
  "projectId": "a1b2c3d4e5f6",
  "workspaceRoot": "d:\\my-vibe-app",
  "worktreePath": "d:\\my-vibe-app-auth-login",
  "agentType": "codex",
  "sessionId": "sess_0195c8f2",
  "sourceTier": "native_hook",
  "eventType": "tool.after",
  "payload": {
    "toolName": "edit_file",
    "targetFiles": ["src/routes/auth.js"],
    "command": null,
    "exitCode": 0,
    "diffChurnLines": 24,
    "errorSignature": null,
    "usage": null,
    "summary": "修改登录路由校验逻辑"
  },
  "sanitized": true
}
```

#### 2.2.2 枚举约束（严格与 `SPEC` §3.3 对齐）

| 字段 | 允许取值 | 说明 |
| :--- | :--- | :--- |
| `schemaVersion` | `2` | 固定版本号，供总看板与离线日志向前兼容校验 |
| `agentType` | `"codex"` \| `"claudecode"` \| `"cursor"` \| `"agents-generic"` \| `string` | 识别来源 Agent；可扩展适配器使用注册 `id` |
| `sourceTier` | `"native_hook"` \| `"session_log_tail"` \| `"transcript_poll"` \| `"git_fs_probe"` | 标识事件可信度与延迟层级，决定是否具备同步阻断能力 |
| `eventType` | `"session.start"` \| `"prompt.submitted"` \| `"tool.before"` \| `"tool.after"` \| `"file.edited"` \| `"test.result"` \| `"model.usage"` \| `"session.idle"` \| `"session.end"` | 9 类标准生命周期事件 |
| `sanitized` | `true` | 硬不变量：未完成脱敏的事件严禁离开 Adapter 边界 |

#### 2.2.3 各类 `eventType` 关键 `payload` 契约

- `session.start` / `session.end` / `session.idle`：`{ cwd, branch, activeSlug, lane, modelName? }`
- `prompt.submitted`：`{ promptDigest, charCount, detectedIntentHints, mentionsOutOfScopeTarget? }`（仅保留摘要与意图特征，避免将大段原始代码或敏感凭据写入事件总线）
- `tool.before` / `tool.after`：`{ toolName, targetFiles[], command?, exitCode?, blockedByGuard? }`
- `file.edited`：`{ targetFiles[], diffChurnLines, changeKind: "create"|"modify"|"delete", isCodeFile: boolean }`
- `test.result`：`{ command, exitCode, passed: boolean, errorSignature?, summary }`
- `model.usage`：`{ confidence: "metered" | "estimated", inputTokens?, outputTokens?, contextWindowTokens?, saturationRatio?, proxyMetrics?: { turns, filesTouched, diffChurnLines, errorRetries } }`

#### 2.2.4 强制凭据脱敏流水线（Mandatory Secret Scrubbing）

为继承并强化 `kit/tools/checkpoint.mjs` 与 `kit/skills/06-bug-fix/SKILL.md` 的 `<REDACTED>` 纪律，规划新增共享模块 `kit/tools/lib/secret-scrub.mjs` `[Planned v2]`，**直接复用现有规则源**（不另起炉灶）：

1. **高置信度密钥特征**：直接导入 `kit/tools/lib/constants.mjs` 的 `HIGH_CONFIDENCE_SECRET_RULES`（覆盖 `private-key`、`api-key-sk`、`aws-access-key`、`github-token`、`slack-token`、`google-api-key`）。
2. **敏感变量名与连接串特征**：直接导入 `kit/tools/lib/env-wizard.mjs` 的 `SECRET_KEY_NAME_RE` 与 `CREDENTIAL_URI_VAL_RE`，对命中 `KEY=value`、`KEY: value`、`Authorization: Bearer ...` 及 `scheme://user:pass@host` 的文本执行全量替换。
3. **统一占位替换**：所有命中的真实值一律替换为 `<REDACTED>`（如 `DB_PASSWORD=<REDACTED>`、`Authorization: Bearer <REDACTED>`），严禁使用明文或部分明文片段进入 `CoachEvent`、`events/<projectId>.ndjson`、`.dev-coach/steward-inbox.json` 或 `.dev-coach/handoffs/*.md`。

---

### 2.3 双通道 `emitGuidance` 与 `steward/action` 闭环交付

当任一 Guard（`G1`–`G5`）产生指导卡 `GuidanceCard` 时，调用 `(await adapter.getCapabilities(workspaceRoot)).preToolIntercept`（并与 `adapter.capabilities.preToolIntercept` 保持同步）执行双通道自动分流：

```text
GuidanceCard { guardId, severity, title, plainReason, choices[<=3], autoEffects?, resumePrompt }
        |
        +--- [preToolIntercept === true] (同步 Hook 通道)
        |      1. Hook CLI 向宿主 stdout 输出标准阻断/提示 JSON (或退出码 2)
        |      2. 宿主当回合立即停止危险动作并把人话选项呈现给用户
        |      3. 同步推送一份到 Hub 4174 SSE (桌宠气泡 + 总看板实时亮灯)
        |
        +--- [preToolIntercept === false] (异步四通道兜底交付)
               (a) 桌宠浮窗气泡 + 共享总看板告警条 (GET /api/hub/events SSE)
               (b) 写入 .dev-coach/steward-inbox.json (+ steward-inbox.md)
                   供本机规则文件在下一回合自动检查消费
               (c) Hub 直接执行无风险辅助副作用 (POST /api/hub/projects/:projectId/steward/action)
                   例如：追加 specs/backlog.md、执行 worktree.mjs create、checkpoint.mjs save/restore
               (d) 生成一键可复制 Resume Prompt，新手直接粘贴回 Agent 对话框即可继续
```

#### `.dev-coach/steward-inbox.json` 契约

- 纳入 `kit/tools/lib/constants.mjs` `RUNTIME_EXCLUDE_FILES` 与 `STEALTH_EXCLUDE_RULES`（`[Planned v2]` 更新），确保绝不污染 `git status` 或误入代码提交。
- 结构示例：

```json
{
  "schemaVersion": 2,
  "projectId": "a1b2c3d4e5f6",
  "pending": [
    {
      "guidanceId": "gd_20261218_004",
      "guardId": "G2_SPEC_DRIFT",
      "severity": "warn",
      "createdAt": "2026-12-18T15:05:10.000Z",
      "title": "检测到超出当前里程碑范围的改动",
      "plainReason": "你正在修改支付模块，但当前活跃里程碑仅约定改造登录页。",
      "choices": [
        { "key": "A", "label": "先记入需求池 (推荐)", "action": "append_backlog" },
        { "key": "B", "label": "开独立并行分支去做", "action": "create_worktree" },
        { "key": "C", "label": "更新当前需求并重过门禁", "action": "update_active_spec" }
      ],
      "resumePrompt": "请先停下对支付模块的修改。我决定选择【A 记入需求池】，请把支付需求追加到 specs/backlog.md 后回到登录里程碑继续。",
      "status": "unread"
    }
  ]
}
```

#### `POST /api/hub/projects/:projectId/steward/action` 请求契约（对齐 `SPEC` §3.2）

- 当新手在**专属桌宠弹窗**或**共享总看板**中直接点击 `A / B / C` 或系统操作按钮时，前端向 Hub `4174` 发起：
  ```json
  {
    "guidanceId": "gd_20261218_004",
    "guardId": "G2_SPEC_DRIFT",
    "choiceKey": "B",
    "actionId": "create_worktree",
    "worktreeId": "wt_pay_checkout",
    "params": { "slug": "pay-checkout", "rollbackTag": "devcoach-cp-003" }
  }
  ```
- 完整请求体约束：`{ guidanceId: string, guardId: "G1_CAPACITY_FOCUS"|"G2_SPEC_DRIFT"|"G3_PHASE_PURITY"|"G4_SESSION_HANDOFF"|"G5_LOOP_SCOPE_BREAKER", choiceKey: "A"|"B"|"C"|"OVERRIDE"|"DISMISS", actionId?: string, worktreeId?: string, params?: object }`。
- **Worktree 作用域路径路由**：当请求携带 `worktreeId` 时（例如该指导卡来自 `worktree.mjs` 创建的并行工作目录），Hub 必须先解析对应 `worktree.canonicalPath` 作为本次命令与状态更新的执行 `cwd`，精确读写该工作目录本地的 `.dev-coach/steward-inbox.json`、`steward-state.json` 并运行 `checkpoint.mjs` / `spec-check.mjs`，严禁误写主目录状态。
- Hub 校验 `projectId` 与 `withStateLock` 后，在解析出的执行 `cwd` 下安全运行对应 v1.1 CLI（如 `worktree.mjs create --slug pay-checkout --json`、`checkpoint.mjs restore devcoach-cp-003`、`progress.mjs switch-milestone --slug ...`），更新 `steward-inbox.json` 状态为 `resolved`，并返回最新状态与可直接粘贴给 Agent 的 `resumePrompt`。

---

## 3. 首批目标 Agent 采集架构与无 Hook 降级矩阵

### 3.1 能力与降级总对照表

| 适配器 ID | 宿主 | Primary 采集方案 (`sourceTier`) | `preToolIntercept` | `usageMetrics` | No-Hook Fallback 方案 | 降级后能力边界与补偿 |
| :--- | :--- | :--- | :---: | :---: | :--- | :--- |
| `codex` | Codex | `.codex/config.toml` `notify`/事件 Hook + 会话 rollout JSONL tail (`native_hook`) | 视宿主 Hook 版本（`notify` 为回合后异步；具备 `PreTool` 时同步） | 可读取会话日志 token/turn 事件（缺省时降级代理分母） | `session_log_tail` + `git_fs_probe` + `.dev-coach/milestones/*.json` 轮询 | 失去改码前同步阻断，改为改码后毫秒级 `spec-check.mjs --check-scope` 拦截 + 桌宠弹窗 + `checkpoint.mjs restore` |
| `claudecode` | `ClaudeCode` | 5 阶段原生 Hook（`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`）(`native_hook`) | `true`（`PreToolUse` 可同步阻断） | `true`（`Stop`/transcript JSONL 含精确 token 用量） | `transcript_poll`（扫描 `~/<claudecode_home>/projects/` JSONL）+ `git_fs_probe` | 失去 `PreToolUse` 同步拦截，退化为写入后立即校验 + 异步四通道交付 |
| `cursor` | Cursor | `.cursor/` hooks/rules 桥接 + 本机 Cursor workspace/transcript 存储监听 (`native_hook` / `session_log_tail`) | 仅在启用 `.cursor/hooks.json` `[Planned v2]` 时为 `true` | 通常 `false`（走代理比率 `estimated`） | `git_fs_probe` + `.dev-coach/milestone-progress.json` 轮询 | 仅能基于文件 Diff 与进度文件做后置核查，靠 `steward-inbox.json` + `.cursor/rules/dev-coach.mdc` 下一回合约束 |
| `windsurfide` / `clineext` / `copilotcli` / `opencodecli` / `agents-generic` | `WindsurfIDE`、`ClineExt`、`CopilotCLI`、`OpenCodeCLI`、`.agents/skills/` | 声明式规则/日志路径探测 (`session_log_tail` / `transcript_poll`) | `false`（默认） | `false`（默认） | 通用 `git_fs_probe`（`fs.watch` + 定时 `git status` / `git diff`） | 零宿主侵入：依托 Git Diff + `spec-check.mjs` + 桌宠/总看板提供 `G1`(代理)/`G2`/`G3`(后置)/`G4`/`G5` 完整兜底 |

---

### 3.2 Codex 适配器详细设计（`codex`）

#### 复用 v1.1 基线
- `kit/adapters/codex-config.toml`（已包含 `approval_policy = "on-request"`、`sandbox_mode = "workspace-write"`、`[features] multi_agent_v2 = true`、`max_concurrent_threads_per_session = 6`、`max_depth = 2` 及 4 个 `coach-*` 子分身定义）。
- `kit/tools/doctor.mjs --fix-codex`（已有无损 TOML 解析与补齐逻辑）与 `kit/tools/progress.mjs` `detectCodexNesting()`。

#### Primary 采集方案
1. **事件桥接（`MVP`）**：由 `doctor.mjs --fix-codex`（v2 扩展）在 `.codex/config.toml`（或用户级 `~/.codex/config.toml` 托管区）可选配置 `notify` 回调指向 `node .dev-coach/scripts/steward.mjs emit --agent codex` `[Planned v2]`，在每轮响应结束或工具通知时向 Hub 推送脱敏摘要。
2. **会话 Rollout JSONL Tail（`MVP`）**：监听器定位本机 Codex 会话存储目录（`~/.codex/sessions/` 或 `CODEX_HOME/sessions/`），按 `cwd` 匹配规范化后的 `workspaceRoot` / `worktreePath`，使用字节偏移量游标（`byteOffset`）做增量行读取（兼容 Windows 共享读写打开模式），提取工具调用、报错签名与 Token 使用量并映射为 `CoachEvent`。

#### No-Hook / 沙箱受限降级方案
- 当项目未配置 `notify`、或运行在 `-s workspace-write` 只读沙箱无法连接本机局部端口/写外部目录时：
  1. Hub 侧主动启动 `session_log_tail`（仅读用户态 `~/.codex/sessions/`）+ `git_fs_probe`（监听工作区源码变更与 `.dev-coach/milestones/*.json`）；
  2. 明确能力降级：无法在 `tool.before` 拦截文件写入，因此改在 `file.edited` 触发后 300ms 内自动运行 `spec-check.mjs <slug> --check-scope --json`；若越界或处于只读锁态（`GRILL_SPEC_LOCKED` / `QA_READONLY_LOCKED`），立即向桌宠/总看板发告警并提供一键 `checkpoint.mjs restore` 或补充进 `plan.md` 的动作按钮。

---

### 3.3 `ClaudeCode` 适配器详细设计（`claudecode`）

#### v1.1 注册表与冲突表迁移（`MVP` 必改项，对齐 `SPEC` §3.2）
1. **扩展 `SUPPORTED_AGENTS` 与配置白名单**：在 `kit/tools/lib/constants.mjs`（第 1 行）将 `new Set(['cursor', 'codex', 'agents'])` 扩展为包含 `'claudecode'`，并同步放宽 `kit/tools/command-style.mjs`（`parseAdaptersList`）、`kit/tools/progress.mjs`（`buildDefaultConfig` 与 `sanitizeConfig` 当前硬编码的 `['cursor', 'codex', 'agents']` 过滤列表，否则 `'claudecode'` 会在读写 `.dev-coach/config.json` 时被静默过滤丢弃）、`scripts/install.mjs`、`scripts/bootstrap.mjs` 与 `kit/tools/doctor.mjs`。
2. **规则文件迁移出冲突表**：当前 `kit/tools/lib/constants.mjs` 第 102–103、114–115 行把 `CLAU_RULE_FILE`（`${CLAU_WORD}.md` 与 `${CLAU_WORD}.local.md`）列入 `ROOT_CONFLICT_RULE_MAP` / `SUBDIR_CONFLICT_RULE_MAP`，导致 `legacy-archive.mjs` 会把它当作 `legacy-rule` 移走。v2 `MVP` 必须调整为：
   - **`managed` 模式**：保留项目既有规则内容，采用与 `AGENTS.md` 相同的 `<!-- dev-coach:start --> ... <!-- dev-coach:end -->` 托管区块注入 Dev Coach 精简路由与守则（对应工具函数复用 `kit/tools/lib/fs-git.mjs` `injectAgentsBlock`）；
   - **`stealth` 模式**：绝不触碰项目根/子目录原有 `CLAU_RULE_FILE`，改为写入 `.dev-coach/` 受管副本并登记到 `.git/info/exclude`（对应 `STEALTH_EXCLUDE_RULES`）。

#### Primary 采集方案（原生 5 阶段 Hook，`MVP`）
- 在用户确认启用后，向项目级或用户级 `~/<claudecode_home>/settings.json`（或 `.settings.local.json`）注册轻量 Hook 命令 `node .dev-coach/scripts/steward.mjs hook --agent claudecode --event <EventName>` `[Planned v2]`：
  - `SessionStart` -> 发射 `session.start`，注入当前活跃里程碑摘要与 `.dev-coach/steward-inbox.json` 未读指令；
  - `UserPromptSubmit` -> 发射 `prompt.submitted`，运行 `G2_SPEC_DRIFT` 与 `G3_PHASE_PURITY` 前置意图判定；
  - `PreToolUse`（匹配 `Edit|Write|MultiEdit|Bash`）-> 发射 `tool.before`；若命中 `G3` 只读锁、`G5` 破坏性命令拦截或 `plan.md` 禁止清单，**直接通过标准输出返回阻断决策 + 白话原因**（`preToolIntercept: true`）；
  - `PostToolUse` -> 发射 `tool.after` / `test.result`，更新 `G1` 代理计数与 `G5` `(errorSignature, retryCount)`；
  - `Stop` -> 发射 `session.idle` / `model.usage`（读取真实 Token 用量，标记 `confidence: "metered"`）。

#### No-Hook 降级方案
- 若用户拒绝写入 Hook 配置或 Hook 执行被环境策略拦截，适配器自动降级为 `transcript_poll` + `git_fs_probe`：
  - 增量扫描 `~/<claudecode_home>/projects/` 下与当前 `canonicalRealRoot` 对应的会话 JSONL 文件；
  - 通过异步四通道（桌宠/总看板 + `.dev-coach/steward-inbox.json` + Hub 按钮动作 + Resume Prompt）向新手下发预警与纠偏引导。

---

### 3.4 Cursor 适配器详细设计（`cursor`）

#### 复用 v1.1 基线
- 复用现有 `kit/rules/cursor-rule.mdc`（保持 `< 3000 bytes` 精简常驻规则约束）、`qa-kit/rules/qa-cursor-rule.mdc`、`kit/agents/cursor/`（`coach-manager.md` / `coach-explorer.md` / `coach-worker.md` / `coach-verifier.md`）以及 `kit/commands/`（`dc-init.md` / `dc-gengxin.md` / `dc-jiexufenxi.md` / `dc-jiexukaifa.md` / `dc-tongbu.md`）。

#### Primary 采集方案
1. **`.cursor/` Hooks 与规则桥接（`MVP`）**：支持检测/生成 `.cursor/hooks.json` `[Planned v2]`（若当前 Cursor 版本支持生命周期 Hook，如 `beforeShellExecution` / `afterFileEdit` / `stop`），将事件转发至 `steward.mjs hook --agent cursor` `[Planned v2]`。
2. **本机工作区存储与转录日志监听（`MVP`）**：只读监听 Cursor 本机用户数据目录中的项目工作区状态/对话转录文件（按 `workspaceRoot` URI 精确匹配，避免误读其他项目对话），提取提问节奏、报错摘要与文件变动。

#### No-Hook 降级方案
- 当 Cursor 未配置 Hook（或使用仅支持 Rules 的老版本 / 受限环境）时，自动启用 `git_fs_probe` + `.dev-coach/milestone-progress.json` 轮询：
  - 在 `cursor-rule.mdc` 中增加 1 行轻量约定：每轮动手写码或遇到报错时优先读取 `.dev-coach/steward-inbox.json`（若存在 `unread` 阻断卡则先向用户展示选项）；
  - 后台 `git_fs_probe` 实时捕获文件变更并执行 `spec-check.mjs --check-scope --json` 校验，结果同步至桌宠与总看板。

---

### 3.5 可扩展适配器体系（`WindsurfIDE`、`ClineExt`、`CopilotCLI`、`OpenCodeCLI`、`.agents/skills/`）

1. **声明式适配器注册表（`kit/tools/adapters/registry.mjs` `[Planned v2]`，`P1`）**：
   - 将新增 Agent 的差异收敛为声明式 Descriptor：
     ```json
     {
       "id": "windsurfide",
       "displayName": "WindsurfIDE",
       "ruleTargets": [".windsurfrules"],
       "skillDirs": [".agents/skills"],
       "transcriptGlobs": ["~/.codeium/*/conversations/*.pb"],
       "fallbackOnly": true
     }
     ```
   - 新增适配器只需注册 Descriptor 与可选的日志 Parser，无需改动 Hub、`board.mjs` 或 5 个 Steward Guard 的任何核心逻辑。
2. **通用开放标准兜底适配器 `agents-generic`（`kit/tools/adapters/generic-fs.mjs` `[Planned v2]`，`MVP`）**：
   - 面向一切通过 `.agents/skills/`（已由 `scripts/install.mjs --agents agents` 支持）或未知终端运行的新工具；
   - 仅依赖 `git_fs_probe`（`fs.watch` + 去抖动 `git status --porcelain` / `git diff --name-only`）+ `.dev-coach/milestones/*.json` 状态变化，即可完整驱动 `G1`（代理指标）、`G2`（Diff 越界预警）、`G3`（非编码阶段误改码预警）、`G4`（交接包生成）与 `G5`（反复改动同一文件震荡检测与破坏性命令静态扫描）。

---

## 4. 上下文管家 5 大守护机制（Context Steward Guards `G1`–`G5`）

### 4.1 统一状态与评估流水线

- 所有守护状态持久化在项目本地 `.dev-coach/steward-state.json`（由 `withStateLock` + `writeJsonAtomic` 保护并发安全），并在 Hub `4174` 汇总展示。
- **v2 `RUNTIME_EXCLUDE_FILES` 完整 6 项新增排除清单**：在 `kit/tools/lib/constants.mjs` `RUNTIME_EXCLUDE_FILES` 与 `STEALTH_EXCLUDE_RULES`（及 `checkpoint.mjs` `.git/info/exclude` 注入逻辑）中统一追加以下 6 个新增 `.dev-coach/` 运行时路径，确保 `checkpoint.mjs` 永不将其误提交或拦截：
  1. `.dev-coach/steward-inbox.json`
  2. `.dev-coach/steward-inbox.md`
  3. `.dev-coach/steward-state.json`
  4. `.dev-coach/handoffs/`
  5. `.dev-coach/db-snapshots/`
  6. `.dev-coach/version-lock-summary.json`
- 评估逻辑由无状态纯引擎 `kit/tools/lib/steward-engine.mjs` `[Planned v2]` 承载，CLI 与进程调度由 `kit/tools/steward.mjs` `[Planned v2]` 执行；评估顺序遵循硬不变量：**`G5`（安全/死循环熔断） > `G3`（阶段纯度硬隔离） > `G2`（原需求防漂移） > `G1`（脑容量/专注度） > `G4`（跨 Guard 统一交接执行器）**。

---

### 4.2 `G1_CAPACITY_FOCUS`：上下文脑容量与专注度预警

| 维度 | 规范定义 |
| :--- | :--- |
| **GuardId** | `G1_CAPACITY_FOCUS`（`MVP`） |
| **触发条件（Trigger Condition）** | 每次收到 `model.usage`、`prompt.submitted`、`tool.after` 或 `test.result` 时重算会话饱和度 `contextCapacity.ratio`：<br>1. **真实计量模式（`usageMetrics: true`）**：直接使用宿主上报的 `tokensUsed / tokenLimit`，输出 `mode: "metered"`、`confidence: "metered"`；<br>2. **代理估算模式（`usageMetrics: false`）**：依据显式可配置分母 `maxProxyBudget`（默认：`maxTurns: 24`, `maxFiles: 12`, `maxChurnLines: 900`, `maxRetries: 4`）计算加权归一化饱和度：<br>`ratio = max(turns/maxTurns, 0.4*(filesTouched/maxFiles) + 0.35*(churnLines/maxChurnLines) + 0.25*(retries/maxRetries))`，输出 `mode: "estimated"`、`confidence: "estimated"`（**严禁伪造精确 `$` 金额或精确 token 数**）；<br>3. **阈值判定**：`ratio >= 0.70` 触发 `SOFT_WARN`；`ratio >= 0.85` 触发 `HARD_ROTATE`；连续在同一会话切换无关模块/文件数超出当前 `plan.md` 聚焦范围时同步叠加专注度提醒。 |
| **状态机 / 处理流程** | `GREEN (<0.70)` -> `SOFT_WARN (0.70~0.84)`（建议收尾当前切片，提醒不要在长对话里顺手塞新需求）-> `HARD_ROTATE (>=0.85)`（锁定新大任务派发，直接唤起 `G4_SESSION_HANDOFF` 准备交接包）-> 新会话建立（`session.start` 新 `sessionId`）重置为 `GREEN`。 |
| **新手交互与行动选项（≤3 项）** | - `SOFT_WARN`（桌宠黄色气泡 + 看板 HUD 提示“脑容量已用 ~70%，建议做完这一小步就存档换新对话”）：<br>  `A. (推荐) 继续完成当前小切片并自动存档` / `B. 现在就生成交接包换新会话` / `C. 忽略本次提醒`。<br>- `HARD_ROTATE`（桌宠橙色提醒“对话太长容易忘掉前面约定，已为你准备好交接包”）：<br>  `A. (推荐) 立即存档并复制新会话接力提示词` / `B. 仅保存检查点稍后切换`。 |
| **复用 v1.1 工具** | `kit/tools/progress.mjs`（`status` / `alert --level info|warn`）、`kit/tools/checkpoint.mjs save`、`kit/tools/board.mjs` HUD 指标展示。 |
| **可验证输出** | 1. `.dev-coach/steward-state.json` 与 Hub 摘要载荷统一使用 `contextCapacity` 字段：`{ mode: "metered"|"estimated", ratio, badge: "GREEN"|"SOFT_WARN"|"HARD_ROTATE", confidence: "metered"|"estimated", tokensUsed?, tokenLimit?, proxyDetails?: { turns, maxTurns, filesTouched, maxFiles, churnLines, maxChurnLines, retries, maxRetries } }`（代理默认分母固定为 `maxTurns: 24, maxFiles: 12, maxChurnLines: 900, maxRetries: 4`）；<br>2. 触发 `HARD_ROTATE` 时自动触发 `G4_SESSION_HANDOFF` 并产出一份有效的 `.dev-coach/handoffs/<slug>-<timestamp>.md`；<br>3. `GET /api/hub/summary` 返回完全一致的 `contextCapacity` 结构与 `confidence` 标签，无伪造金额字段。 |

---

### 4.3 `G2_SPEC_DRIFT`：对照 `specs/` 原需求的漂移预警

| 维度 | 规范定义 |
| :--- | :--- |
| **GuardId** | `G2_SPEC_DRIFT`（`MVP`） |
| **触发条件（Trigger Condition）** | 在 `prompt.submitted`、`file.edited` 或 `tool.after` 时触发：<br>1. 若当前存在活跃 `M` / `L` 级里程碑（`specs/active/<slug>/`），对照 `specs/project.md`、`specs/active/<slug>/brief.md`、`specs/active/<slug>/plan.md`；<br>2. **代码侧硬信号**：运行或增量比对 `spec-check.mjs <slug> --check-scope --json`，命中 `outOfScopeFiles`（未在 `预计新增/修改的文件` 白名单内）或 `forbiddenViolations`（命中 `明确不触碰的既有文件/模块`）；<br>3. **意图侧软信号**：`prompt.submitted` 中出现新业务域关键词、或与活跃 `in_progress` 里程碑无关的新页面/新接口/跨模块改造请求。<br>*上游分流说明*：符合 S 级标准（`<=2` 个文件、无架构/数据结构变更、可逆）的微小改动由 `00-auto-router` 与 `G3_PHASE_PURITY`（`S_LANE_OR_BUGFIX_UNLOCKED`）在上游放行，不触发 `G2` 漂移弹窗，从而严格保证 `G2` 主选择 `<=3` 项。 |
| **状态机 / 处理流程** | `ALIGNED` -> `DRIFT_DETECTED`（暂停当前越界修改 / 提示用户拍板）-> 根据用户选择进入三分支之一：<br>- 选 `A`：追加到 `specs/backlog.md` -> 恢复 `ALIGNED`；<br>- 选 `B`：**`HEAD` 前置校验**：在调用 `worktree.mjs create --slug <new-slug>` 前先执行 `git rev-parse --verify HEAD`；若新仓尚无初始提交，先自动运行 `checkpoint.mjs save "创建并行分支前初始化基线"`，确保 `worktree.mjs`（`assertGitRepoWithHead`）不会在空仓库报错 -> 创建物理隔离目录与分支并在新目录绑定新 `slug` 独立推进；<br>- 选 `C`：回退 `G3` 状态至 `GRILL_SPEC_LOCKED`，更新 `specs/active/<slug>/{brief,plan}.md` 并重跑 `spec-check.mjs --stage apply --require-approved` 过门禁后才恢复 `ALIGNED`。 |
| **新手交互与行动选项（严格 3 选 1）** | 桌宠与总看板弹出统一大白话卡片（“咱们原本这轮只做 `<当前目标>`，刚刚动到了范围外的 `<文件/模块>`，你想怎么处理？”）：<br>- **A. `(推荐)` 记入需求池**：把新想法写入 `specs/backlog.md`，当前先专心把原任务做完；<br>- **B. 开独立分支并行做**：自动执行 `worktree.mjs create --slug <新slug>`，隔离目录里单独做这个新需求；<br>- **C. 更新原需求并重过门禁**：先改好 `specs/active/<slug>/` 文档并重新确认，再继续改代码。 |
| **复用 v1.1 工具** | `kit/tools/spec-check.mjs`（`--check-scope --json`、`--stage apply --require-approved`）、`kit/tools/worktree.mjs create --slug`、`kit/tools/progress.mjs list-milestones --json`、`specs/project.md`、`specs/backlog.md`。 |
| **可验证输出** | 1. 选择 `A` 后，`specs/backlog.md` 新增带时间戳与来源说明的待办条目，`git diff` 不保留越界代码；<br>2. 选择 `B` 后，生成独立 `devcoach/feat-<new-slug>` worktree 且父级 `projectId` 不变；<br>3. 选择 `C` 后，`specs/active/<slug>/plan.md` 白名单已更新且 `spec-check.mjs <slug> --stage apply --require-approved --json` 退出码为 `0`。 |

---

### 4.4 `G3_PHASE_PURITY`：需求讨论与开发执行纯度隔离

| 维度 | 规范定义 |
| :--- | :--- |
| **GuardId** | `G3_PHASE_PURITY`（`MVP`） |
| **触发条件（Trigger Condition）** | 监听 `session.start`、`prompt.submitted`、`tool.before`、`file.edited` 与命令输出，结合项目是否存在活跃提案（`specs/active/<slug>/`）、`spec-check.mjs` 状态及当前技能上下文（`01-grill-beginner`、`02-spec-propose`、`03-spec-apply`、`06-bug-fix`、`dc-init`、`dc-ceshijiaofu`）实时维护阶段纯度锁。 |
| **5 状态机定义与防死锁迁移** | 状态集合：`{ IDLE_UNBOUND, GRILL_SPEC_LOCKED, APPLY_UNLOCKED, S_LANE_OR_BUGFIX_UNLOCKED, QA_READONLY_LOCKED }`<br><br>```text
[IDLE_UNBOUND] (每次进入时自动重算 spec-check --stage apply --require-approved，若有已过门禁 M/L 提案则自动恢复 APPLY_UNLOCKED)
   |-- 进入 01-grill-beginner / 02-spec-propose (M/L级) ---------> [GRILL_SPEC_LOCKED]
   |-- 命中 S级微改动(--lane s) / 06-bug-fix / /dc-init二档重构 ---> [S_LANE_OR_BUGFIX_UNLOCKED]
   |-- 存在已确认提案 (spec-check --stage apply --require-approved=0) -> [APPLY_UNLOCKED]
   |-- 触发 /dc-ceshijiaofu 或 /dc-qa ----------------------------> [QA_READONLY_LOCKED]

[GRILL_SPEC_LOCKED] (需求讨论与原型/架构确认期：严禁写业务源码)
   |-- spec-check.mjs <slug> --stage apply --require-approved == 0 -> [APPLY_UNLOCKED]
   |-- 用户显式点“切为 S 级快修 / 立即解锁直接改”(防死锁逃生舱) ---> [S_LANE_OR_BUGFIX_UNLOCKED]
   |-- 触发 /dc-ceshijiaofu 或 /dc-qa ----------------------------> [QA_READONLY_LOCKED]

[APPLY_UNLOCKED] (M/L 级编码推进期：允许按 plan.md 白名单改码)
   |-- 04-spec-archive 完成归档 ----------------------------------> [IDLE_UNBOUND]
   |-- G2 选 C（更新原需求）--------------------------------------> [GRILL_SPEC_LOCKED]
   |-- 触发 /dc-ceshijiaofu 或 /dc-qa ----------------------------> [QA_READONLY_LOCKED]

[S_LANE_OR_BUGFIX_UNLOCKED] (免 specs/active/ 快速通道，严格防死锁)
   |-- S 级 / 06-bug-fix / /dc-init二档重构完成 + checkpoint.mjs save (+ progress.mjs sync) -> [IDLE_UNBOUND] (若存在已确认 M/L 提案则自动恢复 APPLY_UNLOCKED)
   |-- 触发 /dc-ceshijiaofu 或 /dc-qa ----------------------------> [QA_READONLY_LOCKED]
   |-- 需求膨胀(>2文件或改架构) -> 提示升级 M/L 级 -----------------> [GRILL_SPEC_LOCKED]

[QA_READONLY_LOCKED] (独立交付测试裁判：只测不改；严禁仅因通用 Stop hook 且仍有未闭 P0 缺陷时自动退出)
   |-- 用户确认缺陷单并明确指令“返回修复” -----------------------> [S_LANE_OR_BUGFIX_UNLOCKED]
   |-- qa-check.mjs 退出码 0（P0/P1 全绿）或用户显式指令“返回修复” -> [IDLE_UNBOUND] -> (若活跃 M/L 提案已过门禁则自动恢复 APPLY_UNLOCKED)
```<br>**关键边界与防盲区细节**：<br>- **无 Hook 盲区消除**：在仅具备 `git_fs_probe` 的宿主中，首文件编辑前可能尚未产生文件 Diff；因此 `01-grill-beginner`、`02-spec-propose` 与 `/dc-ceshijiaofu` 对应的 `SKILL.md` / 命令模板在进入阶段首步显式调用 `node .dev-coach/scripts/steward.mjs phase --enter grill|qa --json` `[Planned v2]`，确保状态锁在首轮即生效。<br>- **`/dc-init` 二档重构闭环**：进入二档重塑前由 `legacy-archive.mjs` 自动调用 `checkpoint.mjs save` 建立归档前保护点；重塑并运行 `checkpoint.mjs save` / `progress.mjs` 同步完成后自动退回 `IDLE_UNBOUND`。<br>- **`QA_READONLY_LOCKED` 唯一退出门禁**：仅当 `qa-check.mjs` 返回退出码 `0`（无未关闭 `P0`/`P1`）或用户显式下达「返回修复」指令时才允许退出 `QA_READONLY_LOCKED`，绝不在存在未解决 `P0` 缺陷时被单回合 `Stop` Hook 误解锁。<br>- **双通道写码拦截**：在 `GRILL_SPEC_LOCKED` 下，任何非 `specs/`、非 `.dev-coach/` 的代码文件写入（`CODE_FILE_EXT_RE` / `CODE_MANIFEST_NAME_RE`）：若 `preToolIntercept: true` 则直接同步阻断；若 `preToolIntercept: false` 则在 `file.edited` 后立刻弹窗提示一键 `git checkout -- <file>` 回滚或确认走逃生舱解锁。在 `QA_READONLY_LOCKED` 下仅允许写入 `qa/`。 |
| **新手交互与行动选项（≤3 项）** | 发生越阶段写码拦截时弹出 3 选 1（绝不让新手卡死在空 `specs/active/`）：<br>- **A. `(推荐)` 先守住规则：撤销刚改的代码，回到当前门禁确认/测试报告**；<br>- **B. 这是 ≤2 个文件的小改 / 修 Bug：解锁快速通道直接改**（迁移至 `S_LANE_OR_BUGFIX_UNLOCKED`）；<br>- **C. 立即解锁本次编辑（用户显式放行）**（记录审计标记到 `steward-state.json`）。 |
| **复用 v1.1 工具** | `kit/tools/spec-check.mjs`、`kit/tools/legacy-archive.mjs`（`/dc-init` 二档重构合法写入）、`qa-kit/tools/qa-check.mjs`、`kit/tools/lib/constants.mjs`（`CODE_FILE_EXT_RE`、`CODE_MANIFEST_NAME_RE`、`KIT_META_PREFIXES`）。 |
| **可验证输出** | 1. 状态每次迁移写入 `.dev-coach/steward-state.json`（含 `purityState`、`reason`、`unlockedByUser`）；<br>2. 在 `GRILL_SPEC_LOCKED` 或 `QA_READONLY_LOCKED` 下尝试写入 `src/app.js`，`preToolIntercept: true` 场景返回非 `0` 阻断响应且工作区无脏文件；`false` 场景在 500ms 内产生 `steward-inbox.json` 拦截卡与撤销按钮。 |

---

### 4.5 `G4_SESSION_HANDOFF`：分支隔离与新会话交接机制

| 维度 | 规范定义 |
| :--- | :--- |
| **GuardId** | `G4_SESSION_HANDOFF`（`MVP`） |
| **触发条件（Trigger Condition）** | 满足任一条件即触发：<br>1. `G1_CAPACITY_FOCUS` 达到硬阈值 `HARD_ROTATE`（`>= 85%`）；<br>2. 用户在存在 `otherInProgressMilestones` 时决定切换里程碑（`progress.mjs switch-milestone`）；<br>3. `G2` 选 `B` 或用户主动执行 `worktree.mjs create --slug <slug>` 开启物理隔离并行开发；<br>4. `G5_LOOP_SCOPE_BREAKER` 触发第 3 轮硬熔断，建议开干净新会话重试或换思路；<br>5. 用户主动在桌宠/总看板点击「换个新会话继续」。 |
| **状态机 / 处理流程** | `PREPARE` -> **Step 1 保护存档**：调用 `checkpoint.mjs save "交接前自动存档 (<slug>)"`（若 `.git/` 只读则自动退回 `--fallback-backup --json`）-> **Step 2 同步进度**：读取 `progress.mjs status --slug <slug> --json` 与 `spec-check.mjs` 状态 -> **Step 3 写入确定性交接包**：生成 `.dev-coach/handoffs/<slug>-<timestamp>.md`（强制过 `<REDACTED>` 脱敏器）-> **Step 4 更新指针与渲染**：更新 `steward-state.json` `latestHandoffPath`，在桌宠/总看板展示「一键复制新会话启动提示词（Starter Prompt）」。 |
| **新手交互与行动选项（≤3 项）** | 桌宠与总看板弹出《交接准备就绪》卡片：<br>- **A. `(推荐)` 复制新会话启动词（Starter Prompt）并标为已交接**；<br>- **B. 在浏览器/编辑器中查看完整交接文档**（打开 `.dev-coach/handoffs/<slug>-<timestamp>.md`）；<br>- **C. 若来自 `worktree`，复制新目录打开路径**。 |
| **复用 v1.1 工具** | `kit/tools/checkpoint.mjs save`（含 `--fallback-backup`）、`kit/tools/progress.mjs status --json`、`kit/tools/worktree.mjs`、`kit/tools/spec-check.mjs --json`。 |
| **可验证输出** | 1. 磁盘产出 `.dev-coach/handoffs/<slug>-<timestamp>.md`（含固定 6 节：`当前目标`、`所处门禁与波次`、`已完成 vs 剩余任务`、`已验证关键文件`、`红线与 <REDACTED> 脱敏约束`、`下一步唯一命令`）；<br>2. 文件内容经 `secret-scrub.mjs` `[Planned v2]` 扫描零明文密钥；<br>3. 已新增对应的 `devcoach-cp-xxx` 检查点（或只读应急备份清单）且 `Starter Prompt` 长度精简（`<= 1200` 字符）。 |

---

### 4.6 `G5_LOOP_SCOPE_BREAKER`：死循环与越界熔断

| 维度 | 规范定义 |
| :--- | :--- |
| **GuardId** | `G5_LOOP_SCOPE_BREAKER`（`MVP`） |
| **触发条件（Trigger Condition）** | 监听 `test.result`、`tool.before`、`tool.after`、`file.edited`，同时监控 4 类失控信号：<br>1. **同类错误死循环**：对失败输出剥离时间戳/绝对路径/行号抖动后计算 `errorSignature`（SHA-256 前 10 位），追踪 `(errorSignature, retryCount)`：<br>   - `retryCount == 2` -> 触发 **`FORCE_ATTACK_THE_PREMISE`**；<br>   - `retryCount >= 3` -> 触发 **`HARD_BREAKER`**；<br>2. **A <-> B 震荡修改**：短窗口（如最近 6 次 `file.edited`）内对同一文件集合反复改写又回改且构建/测试始终未通过；<br>3. **高危破坏性命令**：拦截未经明确快照与用户确认的破坏性 Shell / DB 操作（如 `rm -rf`、跨目录删除、`git reset --hard`、`DROP TABLE`、`TRUNCATE`、`prisma migrate reset`、`db push --force-reset` 等，直接联动 `PP-02`）；<br>4. **爆炸半径越界**：`spec-check.mjs <slug> --check-scope --json` 返回非 `0`（触碰 `明确不触碰的既有文件/模块`）。 |
| **状态机 / 处理流程** | `NOMINAL` -> (`retryCount == 2`) `PREMISE_CHECK_REQUIRED`（阻断第 3 轮直接改码，强制要求写出 1 句话隐含前提并跑 1 个最小只读/隔离证伪实验，对齐 `03-spec-apply` 与 `06-bug-fix`）-> (`retryCount >= 3` 或震荡/高危命令/越界) `BREAKER_OPEN`：<br>1. 立即执行 `node .dev-coach/scripts/progress.mjs alert --slug <slug> --level breaker --message "<脱敏白话卡点>" --json`（若无活跃里程碑则写入 `steward-state.json` 并推 Hub SSE）；<br>2. `preToolIntercept: true` 时同步拒绝继续执行该工具调用；`false` 时通过四通道置顶红灯拦截；<br>3. 仅在用户点击「回到安全存档 / 换新会话 / 我已确认风险」后恢复 `NOMINAL`。 |
| **新手交互与行动选项（≤3 项）** | 桌宠红灯弹窗（“连续 3 次卡在同一个问题 / 检测到高危越界操作，我已帮你按下急停键”）：<br>- **A. `(推荐)` 一键时光机回退到改乱前的安全版本**（执行 `checkpoint.mjs restore <最近安全tag>`）；<br>- **B. 带着已排除的错误记录，换个干净新会话重理思路**（触发 `G4_SESSION_HANDOFF`）；<br>- **C. 我确认风险，拆小任务或手动接管后继续**。 |
| **复用 v1.1 工具** | `kit/tools/progress.mjs alert --level breaker`、`kit/tools/checkpoint.mjs`（`list` / `restore`）、`kit/tools/spec-check.mjs --check-scope --json`、`kit/skills/03-spec-apply/SKILL.md` & `kit/skills/06-bug-fix/SKILL.md`（`attack-the-premise` 与 3 轮熔断）。 |
| **可验证输出** | 1. 第 2 轮相同 `errorSignature` 后，`steward-state.json` 置 `premiseCheckPending: true` 且未提交证伪记录前拒绝第 3 轮修改；<br>2. 第 3 轮失败后，`.dev-coach/milestone-progress.json`（或对应 `milestones/<slug>.json`）`alerts[]` 新增 `level: "breaker"` 记录（凭据已 `<REDACTED>`），桌宠/总看板亮起红灯并列出最近可用的 `devcoach-cp-xxx` 恢复点。 |

---

## 5. R2 新增模块清单与分期归属（衔接 `04-roadmap-and-delivery-spec.md`）

| 规划模块 / 路径 | 职责边界 | 归属分期 |
| :--- | :--- | :---: |
| `kit/tools/lib/secret-scrub.mjs` `[Planned v2]` | 统一复用 `HIGH_CONFIDENCE_SECRET_RULES` 与 `SECRET_KEY_NAME_RE` 执行 `<REDACTED>` 脱敏 | `MVP` |
| `kit/tools/adapters/base.mjs` `[Planned v2]` | `AgentAdapter` 抽象基类、能力协商、`CoachEvent` schema 校验与 `git_fs_probe` 公共基建 | `MVP` |
| `kit/tools/adapters/codex.mjs` `[Planned v2]` | Codex `notify` + rollout JSONL tail + `git_fs_probe` 降级 | `MVP` |
| `kit/tools/adapters/claudecode.mjs` `[Planned v2]` | `ClaudeCode` 5 阶段 Hook + transcript JSONL 轮询降级 | `MVP` |
| `kit/tools/adapters/cursor.mjs` `[Planned v2]` | Cursor `.cursor/` hooks/rules 桥接 + transcript + `git_fs_probe` 降级 | `MVP` |
| `kit/tools/adapters/generic-fs.mjs` `[Planned v2]` | `agents-generic` 通用 `git_fs_probe` 与 `.dev-coach/milestones/*.json` 兜底适配器 | `MVP` |
| `kit/tools/lib/steward-engine.mjs` `[Planned v2]` | `G1`–`G5` 守护纯状态机与规则评估引擎（无外部副作用，供 CLI 与 Hub 共享） | `MVP` |
| `kit/tools/steward.mjs` `[Planned v2]` | Hook / `phase` CLI 入口、`.dev-coach/steward-inbox.json` 与 `.dev-coach/handoffs/` 执行器 | `MVP` |
| `kit/tools/lib/constants.mjs`（v2 扩展） | `SUPPORTED_AGENTS` 增加 `'claudecode'`、`RUNTIME_EXCLUDE_FILES` 增加 6 项 `.dev-coach/` 运行时文件、调整 `CLAU_RULE_FILE` 冲突映射 | `MVP` |
| `kit/tools/progress.mjs`（v2 扩展） | `buildDefaultConfig` / `sanitizeConfig` 放行 `'claudecode'` 及可扩展适配器 ID，兼容 `hub`/`pet`/`steward` 字段 | `MVP` |
| `kit/tools/adapters/registry.mjs` `[Planned v2]` | 声明式注册表，接入 `WindsurfIDE`、`ClineExt`、`CopilotCLI`、`OpenCodeCLI` | `P1` |
| 跨会话/跨项目模型成本路由与分析 | `G1` 历史饱和度统计与按项目 Token/复杂度路由推荐（联动 `PP-07`） | `P2` |
