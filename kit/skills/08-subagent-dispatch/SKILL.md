---
name: 08-subagent-dispatch
description: 里程碑分身统筹与并行派发技能。定义 coach-manager/explorer/worker/verifier 4 个内置角色协作、宿主嵌套能力边界、波次进度同步（progress.mjs）与受限环境静默扁平降级规则。
---

# 08-subagent-dispatch：里程碑分身协同与嵌套编排规范

核心目的：**主对话只管需求、原型、架构、里程碑拍板和最终验收；繁重的跨模块侦察、并发切片开发和独立验证交给子分身在隔离上下文里推进，绝不污染主对话、绝不踩踏文件。**

## 4 个内置子分身角色（由当前宿主适配器加载）

| 角色名 | 权限 | 职责定位 |
| :--- | :--- | :--- |
| **`coach-manager`** | 读写（统筹调度） | **里程碑管理分身**：接手已确认的 `milestone.md` 与 `plan.md`，按波次拉起下方 3 类子分身，把控 TDD、爆炸半径、检查点与 3 轮熔断，实时更新 `progress.mjs` 并按波次/完工向主对话汇报精简进度 |
| **`coach-explorer`** | 只读 | **只读侦察分身**：并行摸底目录结构、入口、数据流、依赖关系与 Bug 影响范围 |
| **`coach-worker`** | 读写（限指定文件） | **隔离开发分身**：严格按分配的不重叠文件清单实现独立垂直切片（含该切片最小 TDD 与自测） |
| **`coach-verifier`** | 只读 | **双轴独立审查分身**：在干净上下文中分别执行 Axis 1（Spec 一致性 + `--check-scope` + `doc-sync`）与 Axis 2（Standards 规范 + 构建/测试验证），仅输出带实证的缺陷 |

---

## 宿主嵌套能力边界与静默降级矩阵

不同宿主工具对“子分身再派发（嵌套）”的能力支持不同，**必须按宿主能力自动协商并平滑适配，绝不让嵌套报错阻塞新手**：

| 宿主能力档位 | 嵌套能力边界 | 实际编排模式与进度同步机制 |
| :--- | :--- | :--- |
| **支持子分身嵌套派发且开启管家**（宿主允许 `coach-manager` 再次拉起下级分身且 `managerEnabled !== false`） | 支持 **分层嵌套**（`主会话 → coach-manager → explorer/worker/verifier`） | **`manager-nested`**：主会话把里程碑交给 `coach-manager`，按波次推进并结合 `.dev-coach/milestone-progress.json` 与 `progress.mjs status` 输出精简进度卡 |
| **仅支持单层子分身 / 嵌套受限 / 关闭管家**（不支持子分身嵌套、并发配额受限或 `managerEnabled === false`） | 宿主不允许子分身再拉起子分身 | **静默扁平降级（`flat-fallback`）**：主会话直接按里程碑波次拉起 `coach-explorer` / `coach-worker` / `coach-verifier`（若宿主完全不支持子分身则顺序执行切片），写入 `--mode flat-fallback`，**对新手完全无感、绝不报错卡死** |

> 说明：各宿主统一采用 **“.dev-coach/milestone-progress.json 实时落盘 + `board.mjs` / `hub.mjs` 自动轮询看板 + 主会话按波次精简汇报”** 的可靠同步机制，不依赖后台定时向空闲主会话插播消息。

---

## S / M / L 风险车道与模型层级建议（`PP-07`）

- **S 级（`≤2` 文件微调）**：推荐轻量快速模型直接完成，免走重型多波次分身编排，减少主对话与等待开销。
- **M 级（单模块新能力）**：侦察与简单切片实现选用中量级模型，收尾派 `coach-verifier` 使用独立只读模型做双轴审查。
- **L 级（新项目 / 跨模块 / 改库）**：架构设计、主对话与 `coach-manager` 统筹使用高推理模型，具体独立切片并行分发给 `coach-worker` 避免主会话上下文污染；每波次同步检查 `.dev-coach/steward-inbox.json` 防止脑容量过载。

---

## 进度状态同步协议（`progress.mjs`）

无论是 `coach-manager` 还是 `flat-fallback` 下的主会话，都必须同步维护 `.dev-coach/milestone-progress.json`，保证终端或浏览器看板随时可见最新进展：

- 开始里程碑：`node .dev-coach/scripts/progress.mjs init-milestone --slug <slug> --id <M1> --title "<标题>" --mode <manager-nested|flat-fallback> ... --json`
- 分身状态变更：`node .dev-coach/scripts/progress.mjs subagent --id <agentId> --role <role> --status <running|completed|failed|idle> [--task-id <T1>] --json`
- 任务状态推进：`node .dev-coach/scripts/progress.mjs update-task --id <T1> --status <pending|in_progress|done|blocked> [--owner <agent>] [--wave <N>] --json`
- 检查点与告警：`node .dev-coach/scripts/progress.mjs checkpoint --label "<描述>" [--task-id <T1>] --json` / `alert --level <info|warn|breaker> --message "..." --json`

---

## 何时派发 vs 何时不派发

### 适合派发的场景
1. **已确认里程碑推进（`coach-manager`）**：`milestone.md` 已通过 `spec-check.mjs <slug> --stage apply --require-approved` 门禁，包含多波次任务或需要保持主对话干净。
2. **并行只读侦察（`coach-explorer`）**：存量项目摸底、跨模块排查，同时查看前端、后端、配置。
3. **独立切片并行开发（`coach-worker`，单波次并发控制在合理上限内，如 ≤3 个）**：存在 ≥2 个彼此独立、且**目标文件清单完全不重叠**的任务。
4. **双轴独立验证审查（`coach-verifier`）**：波次收尾或进入 `04-spec-archive` 前做独立只读双轴复核（Spec 一致性 vs Standards 规范），严守实证缺陷门槛。

### 严禁派发的场景（主会话亲自和用户谈）
- 需求追问（`01-grill-beginner`）、原型修改与确认、架构讨论、里程碑确认（`02-spec-propose`）以及最终用户验收对话（`04-spec-archive`），必须由主会话直接和用户沟通，**绝不外包给子分身**。

---

## 4 条防撞车铁律

1. **文件所有权彻底隔离（最核心）**
   - 同一波次同时派发多个 `coach-worker` 时，必须在任务简报里写死**每个分身唯一允许创建/修改的文件清单**，绝不把同一个文件同时分给两个分身。
   - 若涉及公共共享文件（如路由注册、全局配置），先单独放在前置波次由单一分身处理，再并行下一波。
2. **任务简报自包含**
   - 子分身看不到主对话历史，派发简报必须自包含：所属里程碑目标、任务 ID 与验收标准、允许修改的文件清单、禁止触碰的文件、验证命令及反垃圾代码要求；派发 `coach-verifier` 时须分别提供 **Axis 1 输入**（`specs/active/<slug>/`、`specs/current/`、`specs/glossary.md`、`specs/adr.md`）与 **Axis 2 输入**（`AGENTS.md` 规范与构建/Lint/测试命令），并要求每条缺陷附带真实命令/失败测试或明确 `file:line` 冲突实证（禁止输出纯风格空谈）。
3. **集中收口与检查点存档**
   - 单个 `coach-worker` 不乱改 `plan.md` 之外的任务勾选；每波完成后由 `coach-manager`（或 `flat-fallback` 下的主会话）跑通集成验证、派 `coach-verifier` 复核、勾选 `plan.md` 的 `- [x]`、调用 `checkpoint.mjs save` 与 `progress.mjs`。
4. **新手无感 + 只报精简人话**
   - 向用户汇报时只展示 3~5 行白话进度卡（完成百分比、波次、已完成任务、当前检查点），绝不把晦涩的分身 ID、线程调度日志或底层报错贴到主对话。
