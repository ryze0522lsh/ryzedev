# 01. 「一项目一桌宠 + 共享总看板」架构与存量兼容规范（R1）

> **对应需求**：`ORIGINAL_REQUEST.md` **R1**  
> **所属阶段**：核心框架与单 Hub 联邦底座为 **`MVP` (v2.0)**；跨项目分析与进阶桌面壳体验增强延伸至 **`P1` (v2.1)** / **`P2` (v2.2)**。  
> **前置基线**：完全建立在 `d:\开发助手`（`dev-coach-kit` **v1.1.0**）零依赖工具链之上，保持既有 `kit/tools/board.mjs`（`4173`）与 `.dev-coach/` 运行时契约 100% 向下兼容。

---

## 1. 核心设计原则与运行边界

Dev Coach v2 将交互形态从“每个项目孤立运行、需要新手记忆触发时机”的被动套件，升级为**“一项目一专属桌宠负责人 + 共享多项目总看板”**的主动陪伴式工程系统，同时严守四项不可妥协的架构边界：

1. **零外部依赖核心 + 可选桌面 UI 外壳解耦**：
   - **核心运行时（100% 纯 Node.js ESM `>=18.0.0`）**：本机 Hub 守护进程（`kit/tools/hub.mjs` [Planned v2]）、全局注册表管理、跨 Agent 日志/Hook 采集器、上下文管家状态机（`G1`–`G5`）以及 Shared Board HTTP/SSE 服务端，全部基于 Node.js 内置模块扩展 `kit/tools/` 与 `kit/tools/lib/`，保持零 `npm install`、`node_modules` 为空的自举特性（兼容 `scripts/install.mjs`、`scripts/bootstrap.mjs` 与 `kit/tools/update.mjs`）。
   - **表现层可选壳（Optional Presentation Client）**：桌面悬浮桌宠（支持系统托盘 / 桌面悬浮角色气泡，可采用 `Tauri`、`Electron` 或浏览器轻量 Mini-Widget 实现）仅作为纯消费端，通过本机 `127.0.0.1:4174` 的 HTTP REST + SSE 接口与 Hub 通信。**当本机未启动任何桌面 GUI 桌宠客户端时，系统自动无感退化为 Shared Board（`4174`）状态横幅 + `.dev-coach/steward-inbox.json` + CLI 提示，核心守护能力零折损。**
2. **项目自治优先（Local-First Truth）**：
   - `specs/`、`.dev-coach/config.json`、`.dev-coach/milestones/<slug>.json`、`qa/reports/` 与 Git 检查点（`checkpoint.mjs`）永远是项目级唯一事实真相；全局 `~/.dev-coach-hub/` 仅承担**索引、聚合缓存、事件总线与焦点协调**职责，即使清空全局 Hub 目录也不会丢失任何项目的规格、进度或代码存档。
3. **外简内严（新手友好 ≤3 项抉择）**：
   - 新手在桌宠气泡或 Shared Board 上永远只面对大白话状态灯（绿/黄/红）和最多 3 个带推荐默认项的操作按钮；底层仍由 `spec-check.mjs`、`progress.mjs`、`checkpoint.mjs`、`worktree.mjs`、`doc-sync.mjs` 与 `qa-check.mjs` 强制落盘校验。
4. **`managed` 与 `stealth` 双模式零污染隔离**：
   - 在 `stealth` 模式下，所有新增运行时状态（包括 `.dev-coach/steward-inbox.json` 与 `.dev-coach/handoffs/`）必须同步纳入 `RUNTIME_EXCLUDE_FILES`（`kit/tools/lib/constants.mjs`）及 `.git/info/exclude`，确保 `git status --porcelain` 与原仓库 `.gitignore` 始终保持干净。

---

## 2. 三层拓扑结构（3-Layer Topology）

系统划分为**项目本地层（Project Local）**、**本机中枢守护层（Local Hub Daemon）**与**多桌宠及共享总看板表现层（Presentation Layer）**：

```text
+=================================================================================================+
| Layer 3: 多桌宠与共享总看板表现层 (Presentation Layer)                                           |
|  - Optional Desktop Pet Shell (Tauri / Electron / Web Mini-Widget)                              |
|    * 为每个注册项目渲染独立桌宠身份 (personaId + 项目徽章 + 状态光环)                            |
|    * 跟随 focusedProjectId 置顶对应项目负责人；其余项目折叠为托盘/停靠小徽章                      |
|  - Shared Multi-Project Board (http://127.0.0.1:4174/)                                          |
|    * 多项目矩阵总览 + Worktree 并行子泳道视图 + 实时事件流 + 管家抉择卡操作台                     |
+=======================================▲=====================================+===================+
                                        | HTTP REST + SSE (/api/hub/events)   | steward/action
+=======================================▼=====================================▼===================+
| Layer 2: 本机中枢守护层 (Local Hub Daemon — kit/tools/hub.mjs [Planned v2])                      |
|  监听: 127.0.0.1:4174 (端口冲突自动扫描 +20)   状态目录: ~/.dev-coach-hub/ (DEV_COACH_HUB_DIR)   |
|  - hub.lock + hub.json (单 Hub 实例选举、PID 存活性校验 + /api/hub/summary 探活)                 |
|  - registry.json (schemaVersion: 2, 受 registry.lock + writeJsonAtomic 并发保护)                 |
|  - Adapter Manager (Codex / ClaudeCode / Cursor / 通用 FS+Git 探针)                              |
|  - Steward Engine (G1~G5 实时守护 + 双通道 emitGuidance 下发)                                     |
|  - Pain-Point Guard Coordinator (PP-01 ~ PP-09 分阶段门禁挂钩)                                   |
|  - events/<projectId>.ndjson (有界轮转的脱敏事件日志)                                            |
+========================▲=======================================▲================================+
                         | 经 projectId + worktreePath 严格分流   | 读/写项目本地真相与执行 CLI 工具
+========================▼=======================================▼================================+
| Layer 1: 项目本地层 (Project Local — 沿用 v1.1.0 零破坏目录结构)                                 |
|  [项目 A 主目录]                        [项目 A Worktree 子目录]       [项目 B 主目录]            |
|  - .dev-coach/config.json (v1兼容+v2)   - 共用父 projectId             - 独立 projectId          |
|  - .dev-coach/milestones/<slug>.json    - 独立 worktreeId / branch     - 独立 .dev-coach/        |
|  - .dev-coach/steward-inbox.json        - worktree.mjs 同步副本        - 独立 specs/ & qa/       |
|  - .dev-coach/handoffs/<slug>-<ts>.md                                                           |
|  - specs/ + qa/ + 独立单项目看板 board.mjs (127.0.0.1:4173 保持完全可用)                         |
+=================================================================================================+
```

### 各层职责边界

| 层级 | 运行进程与目录 | 核心职责 | 故障降级策略 |
| :--- | :--- | :--- | :--- |
| **Layer 1：项目本地层** | 各项目 `.dev-coach/`、`specs/`、`qa/`，及按需运行的 `board.mjs`（`4173`） | 持久化项目规格、进度、`steward-inbox.json`、`handoffs/`、检查点与单项目看板 | 即使 Hub 未启动，单项目仍可独立使用 `spec-check.mjs`、`progress.mjs`、`checkpoint.mjs` 与 `board.mjs`（`4173`） |
| **Layer 2：本机中枢层** | 单例 `hub.mjs` [Planned v2]（`127.0.0.1:4174`）与 `~/.dev-coach-hub/` | 维护多项目注册表、Worktree 归属路由、跨 Agent 会话采集、`G1`–`G5` 守护计算、SSE 推送与双通道指令下发 | 若 Hub 意外退出，任一项目 CLI（`dc-init`/Hook/工具）可幂等自动拉起新 Hub；历史项目数据从本地文件重建 |
| **Layer 3：表现层** | 可选桌宠客户端 + Shared Board 网页控制台（`4174`） | 视觉化呈现“一项目一专属桌宠”、多项目健康度/水位聚合、一键聚焦切换与确认卡片回流 | 若无桌面桌宠客户端，全部卡片与告警自动呈现在 `4174` Shared Board 与本地 `.dev-coach/steward-inbox.json` |

---

## 3. 单项目绑定、初始化与专属桌宠生成机制

### 3.1 绑定触发入口（全路径幂等注册）

无论用户从哪个入口开始一个项目，最终都通过统一的注册原语（`kit/tools/lib/hub-registry.mjs` [Planned v2]）幂等写入 `~/.dev-coach-hub/registry.json` 并唤醒专属桌宠：

1. **全新项目命令行安装（`scripts/install.mjs` / `scripts/bootstrap.mjs`）**：
   - 安装器完成文件部署与 `doctor.mjs` 自检后，若未显式传入 `--no-hub`，调用注册原语将目标项目加入 `registry.json`，分配默认桌宠人格（`personaId`），并在 `.dev-coach/config.json` 写入 `hub.projectId`。
2. **对话内初始化（`/dc-init` / `$dc-init`）**：
   - 在 `/dc-init` 探测出 `projectCategory`（`ui` / `non-ui`）、`mode`（`managed` / `stealth`）与 `adapters` 后，调用 `progress.mjs init-config` 更新本地配置，并同步刷新 Hub 注册表中的项目元数据与桌宠人设标签（例如前端 `ui` 项目绑定“像素/界面小教练”徽章，后端/脚本 `non-ui` 项目绑定“架构/引擎小教练”徽章）。
3. **接续拉取或接管老项目（`/dc-jiexukaifa` / `/dc-takeover` → `kit/tools/continue.mjs takeover`）**：
   - 只读阶段 `/dc-jiexufenxi`（`continue.mjs analyze`）**严禁注册进 Hub 或写入目标仓库**；仅当用户确认方向并执行 `continue.mjs takeover` 完成快照 `devcoach-orig-snapshot` 与 `devcoach/continue-*` 分支创建后，才将该老项目正式绑定至 Hub 并生成专属“接盘守护桌宠”（初始带有 `projectType: "existing"` 与 `mode: "stealth"` 隐身标签）。
4. **已有 v1.1.0 项目首次运行 v2 工具（懒注册 / Lazy Auto-Bind）**：
   - 当用户通过 `kit/tools/update.mjs` 升级或在本机启动 `hub.mjs` [Planned v2] / `doctor.mjs` 时，若检测到 `.dev-coach/config.json` 尚未绑定 `hub.projectId`，自动在只读核对路径后补全注册，无需重新运行 `/dc-init`。

### 3.2 `registry.json`（`schemaVersion: 2`）与专属桌宠数据模型

`~/.dev-coach-hub/registry.json` 存储所有已绑定项目的全局索引，结构如下（与 `SPEC.md` §3.2 严格对齐）：

```json
{
  "schemaVersion": 2,
  "updatedAt": "2026-12-18T15:00:00.000Z",
  "projects": [
    {
      "projectId": "a1b2c3d4e5f6",
      "name": "my-saas-app",
      "canonicalPath": "d:\\workspace\\my-saas-app",
      "mode": "managed",
      "adapters": ["cursor", "codex", "claudecode"],
      "category": "ui",
      "activeSlug": "user-auth",
      "activeWorktrees": [
        {
          "worktreeId": "wt-7e8f9a0b",
          "slug": "payment-webhook",
          "branch": "devcoach/feat-payment-webhook",
          "canonicalPath": "d:\\workspace\\my-saas-app-payment-webhook",
          "isMain": false,
          "lastSeenAt": "2026-12-18T14:58:00.000Z"
        }
      ],
      "pet": {
        "personaId": "coach-ui-atlas",
        "state": "guarding",
        "lastSeenAt": "2026-12-18T14:59:30.000Z"
      },
      "registeredAt": "2026-12-10T09:00:00.000Z",
      "updatedAt": "2026-12-18T14:59:30.000Z"
    }
  ]
}
```

#### 专属桌宠生命周期状态（`pet.state`）

| `pet.state` | 触发条件（来自 Layer 1/2 实时事件） | 桌宠视觉语义（气泡与颜色） |
| :--- | :--- | :--- |
| `sleeping` | 项目无活跃 Agent 会话且无待处理告警 | 休眠打盹态（灰色徽章） |
| `guarding` | 会话进行中，处于正常 `G3` 阶段门禁与安全水位（`G1 < 70%`） | 正常值守态（蓝色/绿色微光） |
| `warning` | `G1` 脑容量 `>=70%`、`G2` 疑似需求漂移、或 `doc-sync` 出现硬漂移 | 举牌提醒态（琥珀色气泡 + 1~3 项白话选项） |
| `blocked` | `G3` 阶段纯度拦截未确认写码、`G5` 触发 3 轮熔断/越界、或 `P0` 痛点门禁阻断 | 紧急拦停态（红色警示气泡 + 时光机回退/交接入口） |
| `celebrating` | 里程碑验收归档（`04-spec-archive`）或 `qa-check.mjs --require-pass` 通过 | 庆祝态（绿色礼花 + 提示下一里程碑或交付测试） |

### 3.3 `constants.mjs` 适配器注册表与规则冲突映射迁移

为支持 `ClaudeCode` 作为 v2 `MVP` 一等公民适配器接入，v2 首期必须同步升级 `kit/tools/lib/constants.mjs`：

1. **扩展 `SUPPORTED_AGENTS`**：从 v1.1.0 的 `new Set(['cursor', 'codex', 'agents'])` 扩展为包含 `'claudecode'`（及 `P1` 可扩展端 ID 校验钩子），使 `scripts/install.mjs --agents ...`、`scripts/bootstrap.mjs` 与 `kit/tools/command-style.mjs` 的 `parseAdaptersList` 原生识别 `claudecode`。
2. **迁移 `ROOT_CONFLICT_RULE_MAP` 与 `SUBDIR_CONFLICT_RULE_MAP`（现行 `constants.mjs` 第 98–118 行）**：
   - 在 v1.1.0 中，`${CLAU_WORD}.md` 与 `${CLAU_WORD}.local.md`（即规划文档约定记号 `CLAU_RULE_FILE`）被归类为 `kind: 'legacy-rule'`（非 Dev Coach 遗留 AI 规则文件），导致 `kit/tools/legacy-archive.mjs` 在整理项目时将其当成冲突旧规则归档移走。
   - **v2 `MVP` 行为变更**：将 `CLAU_RULE_FILE` 从 `ROOT_CONFLICT_RULE_MAP` 与 `SUBDIR_CONFLICT_RULE_MAP` 的冲突归档清单中移除；改为与 `AGENTS.md` 一致的非破坏式适配策略——在 `managed` 模式下通过 `<!-- dev-coach:start/end -->` / `<!-- qa-coach:start/end -->` 标记区块增量注入（复用 `fs-git.mjs` `injectAgentsBlock` 机制）；在 `stealth` 模式下绝不触碰原仓库已跟踪的 `CLAU_RULE_FILE`，转而写入 `.dev-coach/` 隔离规则及 `~/<claudecode_home>/` 本地 Hook 桥接。

---

## 4. 多项目多宠隔离、路径分流与 Windows 并发锁机制

当开发者同时打开多个项目仓库、或者在一个仓库下用 `kit/tools/worktree.mjs create --slug <slug>` 开启多个并行开发分支时，Hub 必须保证**“绝不串台、绝不产生幽灵重复项目、绝不在 Windows 上因文件锁碰撞损坏状态”**。

### 4.1 规范化 `projectId` 与 Worktree 子泳道路由（Path Routing Invariant）

所有进入 Hub 的 `CoachEvent`、CLI 上报与桌宠指令都必须先经过统一路径规范化器（扩展 `kit/tools/lib/fs-git.mjs` 的 `realDirKey` 与 `normalizeDir`）：

```text
输入工作目录 rawCwd
   │
   ├─ 1. 尝试执行: git -C <rawCwd> rev-parse --git-common-dir
   │     ├─ 成功 (处于 Git 仓库或 Git Worktree 中):
   │     │     commonDirAbs = path.resolve(rawCwd, gitCommonDir)
   │     │     若 basename(commonDirAbs) === '.git':
   │     │       canonicalRepoRoot = path.dirname(commonDirAbs)
   │     │     否则 (bare 仓库或自定义 gitdir):
   │     │       从 `git worktree list --porcelain` 查找 bare 主条目，否则取 commonDirAbs；
   │     │       canonicalRepoRoot = fs.realpathSync(bareOrCommonDirRoot)
   │     │     currentWorktreeRoot = fs.realpathSync(gitTopLevel)
   │     │     isMainWorktree = (basename(commonDirAbs) === '.git') && (normalizedCurrentWorktreeRoot === canonicalRealRoot)
   │     │     (注: bare 仓库下的所有 linked worktree 的 isMainWorktree 恒为 false)
   │     └─ 失败 (非 Git 目录，如 Day-0 刚初始化或尚未 git init):
   │           从 rawCwd 起逐级向上遍历祖先目录查找 `.dev-coach/config.json`（若找到则取该祖先目录及可选 `hub.projectId`）；
   │           若均未找到，则回退为 canonicalRepoRoot = currentWorktreeRoot = rawCwd
   │
   ├─ 2. 符号链接与 Windows 大小写归一 (匹配 fs-git.mjs realDirKey/normalizeDir):
   │     canonicalRealRoot = fs.realpathSync(canonicalRepoRoot)
   │     if (process.platform === 'win32') canonicalRealRoot = canonicalRealRoot.toLowerCase()
   │     canonicalRealRoot = canonicalRealRoot.replace(/\\/g, '/')
   │
   └─ 3. 生成确定性主键:
         projectId  = sha256(canonicalRealRoot).slice(0, 12)
         worktreeId = sha256(normalizedCurrentWorktreeRoot).slice(0, 8)
```

**关键隔离不变量**：
- **Worktree 合并归属**：通过 `worktree.mjs create --slug feat-pay` 创建的兄弟目录 `../repo-feat-pay` 与分支 `devcoach/feat-pay`，经 `git rev-parse --git-common-dir` 解析后指向**同一个主仓库 `.git`**，因此它们计算出的 `projectId` 与主目录**完全一致**，仅 `worktreeId` 与 `worktreePath` 不同。Hub 将其挂载到该项目的 `activeWorktrees[]` 下，在同一个专属桌宠内部以**并行子泳道（Sub-Lane）**展示，绝不克隆出第二个幽灵项目或第二个重复桌宠。
- **跨项目严格隔离**：项目 A 与项目 B 拥有各自独立的 `projectId`、独立的 `events/<projectId>.ndjson` 事件文件、独立的 `G1`–`G5` 上下文状态机实例与独立的 `steward-inbox.json` 派发目标，任何事件与动作均须校验 `projectId` 匹配。
- **Windows 大小写与盘符稳健性**：`D:\MyApp` 与 `d:\myapp\` 在 `win32` 上经 `fs.realpathSync` + `.toLowerCase()` 后产生完全一致的 `projectId`，彻底规避 Windows 终端大小写混用导致的重复注册。

### 4.2 Windows 崩溃安全并发锁与单 Hub 选举机制

1. **`registry.json` 写锁保护（复用 `progress.mjs` `withStateLock` 模式）**：
   - 全局注册表 `~/.dev-coach-hub/registry.json` 的所有写操作必须获取 `~/.dev-coach-hub/registry.lock`（使用 `fs.openSync(..., 'wx')` 独占创建）。
   - 严格沿用 `kit/tools/progress.mjs` 第 130–217 行的成熟 Windows 并发模式：遇到 `EEXIST` 检查 `mtimeMs` 超时（30s 僵死锁清理）及符号链接防篡改；遇到 `TRANSIENT_FS_ERRORS`（`EPERM`、`EBUSY`、`EACCES`）执行随机退避重试直至 10s 超时；写入临时文件后通过 `writeJsonAtomic`（最多 6 次 `20ms * (attempt + 1)` `fs.renameSync` 重试）原子替换。
2. **单 Hub 守护进程选举与防误驱逐（`hub.lock` + `hub.json`）**：
   - `~/.dev-coach-hub/hub.json` 记录当前活跃 Hub 元数据：`{ pid, port, focusedProjectId, focusedWorktreeId, startedAt, protocolVersion: 2 }`（其中 `focusedWorktreeId: string | null`）。
   - 任意新客户端或 CLI 尝试启动 Hub 时，必须先尝试获取 `hub.lock`。若已存在 `hub.json` 且看似残留（例如上次非正常退出），**严禁仅凭文件存在或超时直接覆盖**，必须执行两步核验：
     1. **进程存活性检查**：调用 `process.kill(hubJson.pid, 0)`（捕获 `ESRCH` 确认进程确已消失；若返回 `EPERM` 或正常则进程仍存活）。
     2. **HTTP 健康探活**：向 `GET http://127.0.0.1:<hubJson.port>/api/hub/summary` 发起短超时（如 500ms）探针请求，确认响应包含有效 `protocolVersion: 2`。
   - 仅当 PID 不存活 **且** `/api/hub/summary` 探活失败时，才判定为异常退出残留，安全驱逐旧 `hub.lock`/`hub.json` 并接管监听；若探测存活，则直接复用已有 Hub 实例。
3. **有界事件日志（`events/<projectId>.ndjson`）**：
   - 每个项目独立的 NDJSON 追加日志，设置单文件体积上限（如 2MB 或保留最近 2000 条脱敏事件）并自动轮转保留最近 1 份历史归档（`<projectId>.ndjson.1`），防止长周期使用造成磁盘无限膨胀。

---

## 5. 共享多项目总看板（`4174`）与单项目兼容架构（`4173`）

### 5.1 端口分工与向下兼容设计

| 服务模式 | 入口与默认端口 | 适用场景 | 兼容性承诺 |
| :--- | :--- | :--- | :--- |
| **共享多项目总看板（Hub）** | `kit/tools/hub.mjs` [Planned v2]，默认 `127.0.0.1:4174`（冲突时递增扫描 +20） | 多项目切换、多桌宠数据源、跨 Agent 实时监控与 `G1`–`G5` 互动操作 | 全套提供 `/api/hub/*` 多项目聚合接口，同时挂载兼容旧路由并动态绑定到当前 `focusedProjectId` |
| **单项目独立看板（Legacy/Standalone）** | 既有 `kit/tools/board.mjs`，默认 `127.0.0.1:4173`（冲突时递增扫描 +20） | 离线单项目快速查看、现有 v1.1 脚本与 E2E 测试（如 `board-server.test.mjs`）、不启动 Hub 的极简环境 | **100% 保持原样不破坏**：所有既有路由、轮询逻辑、CSP 沙盒与返回结构完全不变 |

### 5.2 Shared Board HTTP / SSE API 契约

#### A. 多项目 Hub 专属端点（`127.0.0.1:4174`）

| 方法与路径 | 功能说明 | 关键输入 / 输出与行为约束 |
| :--- | :--- | :--- |
| `GET /api/hub/projects` | 获取全部已注册项目列表、Worktree 子泳道及各项目桌宠状态 | 返回 `registry.json` 融合各项目本地实时摘要（活跃 `slug`、`mode`、`pet.state`、`activeWorktrees[]`） |
| `GET /api/hub/summary` | 获取跨项目全局汇总视图与 Hub 存活性自检 | 返回 `protocolVersion: 2`、`focusedProjectId`、`focusedWorktreeId`、各项目 6 阶段进度汇总、未处理告警数、阻塞数（`P0`/`breaker`）及 `contextCapacity` 水位仪表：`{ mode: "metered"|"estimated", ratio, badge: "GREEN"|"SOFT_WARN"|"HARD_ROTATE", confidence: "metered"|"estimated", tokensUsed?, tokenLimit?, proxyDetails?: { turns, maxTurns, filesTouched, maxFiles, churnLines, maxChurnLines, retries, maxRetries } }` |
| `GET /api/hub/events` | 实时事件推送流（Server-Sent Events） | 支持 `?projectId=<id>` 过滤；实时推送 `CoachEvent`、桌宠状态迁移、`G1`–`G5` 守护卡片与里程碑进度更新 |
| `GET /api/hub/projects/:projectId/status` | 获取指定项目的完整状态快照 | 通过独立共享模块 `kit/tools/lib/board-snapshot.mjs` `[Planned v2]` 的 `getStatusSnapshot(projectRoot)` 读取目标项目 `canonicalPath`（不直接 `import` 会自启 `4173` 且绑定 `process.cwd()` 的 `board.mjs`，同时保留 `repo-check.mjs` 对 `board.mjs` 模板结构的校验），并附带 `worktrees`、`stewardInbox` 与 `contextCapacity` |
| `GET /api/hub/projects/:projectId/health` | 按需触发指定项目的健康度体检 | 调用 `kit/tools/lib/board-snapshot.mjs` `[Planned v2]` 的 `getHealthSnapshot(projectRoot)` 聚合 `doc-sync.mjs`、`hotspots`、`spec-check.mjs --check-scope`，并在 `MVP`/`P1` 叠加痛点门禁状态 |
| `POST /api/hub/projects/:projectId/focus` | 切换 Hub 当前焦点项目（可选 `worktreeId`） | 更新 `hub.json` 的 `focusedProjectId` 与 `focusedWorktreeId`（`string \| null`），通过 SSE 通知桌面桌宠置顶对应项目负责人，并同步切换旧单项目路由的绑定目标 |
| `POST /api/hub/projects/:projectId/steward/action` | 派发用户在桌宠或看板上的管家抉择动作 | 接收 `{ guidanceId: string, guardId: "G1_CAPACITY_FOCUS"|"G2_SPEC_DRIFT"|"G3_PHASE_PURITY"|"G4_SESSION_HANDOFF"|"G5_LOOP_SCOPE_BREAKER", choiceKey: "A"|"B"|"C"|"OVERRIDE"|"DISMISS", actionId?: string, worktreeId?: string, params?: object }`；当传入 `worktreeId` 时，Hub 将 `steward-inbox.json`、`checkpoint.mjs` 与 `spec-check.mjs` 的执行目录路由至该 worktree 对应的 `canonicalPath`；执行**双通道异步闭环**：写入 `.dev-coach/steward-inbox.json`、按需执行安全本地动作，并返回可复制的 `resumePrompt` |

#### B. 动态绑定的单项目兼容路由（`127.0.0.1:4174`）

Hub 在 `4174` 端口完整暴露与 `kit/tools/board.mjs` 一致的单项目路由，全部**动态路由到当前 `focusedProjectId` 对应的项目根目录（`canonicalPath`）**：
- `GET /api/status`
- `GET /api/health`
- `GET /preview/<slug>`（严格保持 CSP 沙盒、`X-Content-Type-Options: nosniff`、`isSubDir` 与 2MB 体积防越界检查）
- `POST /api/checkpoint/save`
- `POST /api/checkpoint/restore`
- `POST /api/archive/restore`
- `POST /api/milestone/switch`

当用户在 Shared Board 顶部切换焦点项目（调用 `POST /api/hub/projects/:projectId/focus`）时，Shared Board 的 4 分区视图（总览与原型、文档与项目记忆、验收报告与健康度、时光机与归档还原）与多项目矩阵视图无缝联动。

---

## 6. v1.1.0 存量项目增量演进与向后兼容契约

v2 的所有设计必须保证**任何现有的 v1.1.0 `dev-coach-kit` 项目（无论是 `managed` 还是 `stealth` 模式）在不做手工改造的前提下直接可运行**。

### 6.1 `.dev-coach/config.json` 渐进式兼容扩展

v1.1.0（`kit/tools/progress.mjs` 与 `kit/tools/board.mjs`）定义了 `version: 1` 的 `.dev-coach/config.json`：
```json
{
  "version": 1,
  "initialized": true,
  "mode": "managed",
  "projectName": "demo-app",
  "projectType": "new",
  "projectCategory": "non-ui",
  "layoutStyle": "en",
  "adapters": ["cursor", "codex"],
  "commandStyle": "both",
  "managerEnabled": true,
  "progressSync": "wave",
  "boardAutoPollMs": 2000,
  "codexNesting": { "maxDepth": 2, "maxConcurrentThreads": 6, "managerConfigured": true },
  "updatedAt": "2026-12-18T00:00:00.000Z"
}
```

**v2 兼容读取规则（Safe Defaults）**：
1. 保持顶层 `version: 1`（或向后兼容读取 `version >= 1`）及上述全部既有字段语义不变，确保老版本 `board.mjs` / `progress.mjs` / `doctor.mjs` 读写不报错。
2. v2 可选新增以下三个嵌套字段对象；**当既有 v1.1.0 项目缺失这些字段时，内存中自动补全安全默认值，不强制立即改写磁盘文件**：
   - `hub`: `{ "enabled": true, "projectId": "<lazy-computed-12-hex>" }`（缺失时默认 `enabled: true`，首次接入 Hub 时按 §4.1 算法自动补写）
   - `pet`: `{ "enabled": true, "persona": "auto" }`（缺失时根据 `projectCategory` 自动匹配 `"coach-ui-atlas"` 或 `"coach-core-spark"`）
   - `steward`: `{ "enabled": true, "capacityWarnRatio": 0.70, "capacityHardRatio": 0.85, "maxRetryLoop": 3, "maxProxyBudget": { "maxTurns": 24, "maxFiles": 12, "maxChurnLines": 900, "maxRetries": 4 } }`
3. 针对 `adapters` 字段：v1.1 `progress.mjs` 仅过滤 `['cursor', 'codex', 'agents']`；v2 升级 `SUPPORTED_AGENTS` 后，允许合法保留 `'claudecode'` 等新增适配器标识，同时对旧项目原有 `['cursor', 'codex']` 零改动兼容。

### 6.2 新增项目本地运行时文件的排除与零污染保障

v2 上下文管家、交接与痛点门禁将在 `.dev-coach/` 下新增 6 类运行时文件/目录（详细数据结构见 `02-cross-agent-and-context-steward.md` 与 `03-vibe-coding-pain-points-matrix.md`）：
- `.dev-coach/steward-inbox.json`（及可选人类可读 `.dev-coach/steward-inbox.md` 摘要）：存储无 Hook 降级模式下待消费的守护提醒与待确认抉择结果。
- `.dev-coach/steward-state.json`：存储 `G1`–`G5` 守护状态机、代理计数器与熔断前提证伪状态。
- `.dev-coach/handoffs/<slug>-<timestamp>.md`：由 `G4_SESSION_HANDOFF` 生成的新会话交接简报（严格经过 `<REDACTED>` 脱敏）。
- `.dev-coach/db-snapshots/`：由 `PP-02`（`db-guard.mjs` `[Planned v2]`）在数据库迁移前产生的本地真实数据备份与 `SHA256SUMS`。
- `.dev-coach/version-lock-summary.json`：由 `PP-06`（`version-guard.mjs` `[Planned v2]`）生成的锁文件依赖主/次版本摘要。

**硬性隔离约束**：
1. **Git 检查点排除**：必须将上述全部 6 项新增运行时路径（`.dev-coach/steward-inbox.json`、`.dev-coach/steward-inbox.md`、`.dev-coach/steward-state.json`、`.dev-coach/handoffs/`、`.dev-coach/db-snapshots/`、`.dev-coach/version-lock-summary.json`）追加至 `kit/tools/lib/constants.mjs` 的 `RUNTIME_EXCLUDE_FILES` 数组，确保 `checkpoint.mjs save` 永远不会把管家运行态文件、交接文档或本地 DB 快照提交进 Git 历史。
2. **`stealth` 隐身模式排除**：`STEALTH_EXCLUDE_RULES` 已整目录排除 `.dev-coach/`，因此新增文件在 `stealth` 模式下天然不污染 `git status --porcelain`，同时 `continue.mjs clean-check` 与 `shell-off` 必须同步识别并安全归档/清理这 6 项新文件/目录。
3. **不破坏已有 `board.mjs`（`4173`）**：如果用户不启用 Hub、仅沿用 v1.1 的 `node .dev-coach/scripts/board.mjs`，所有既有功能（6 阶段状态、原型预览、`specs/` 浏览、健康体检、时光机与旧资料还原）保持 100% 原样运行。
