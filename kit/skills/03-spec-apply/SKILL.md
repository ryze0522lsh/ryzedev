---
name: 03-spec-apply
description: 里程碑统筹推进与垂直切片 TDD 执行技能。仅在 prototype -> architecture -> milestone 全部确认后触发，支持 coach-manager 分层编排与受限环境静默扁平降级、进度实时落盘与3轮熔断。
---

# 03-spec-apply：里程碑推进、分层编排与垂直切片 TDD

核心原则：**主会话只保留与用户的精简沟通、保持对话清爽，把编码、查错与调度交给 `coach-manager` 与子分身，并通过 `spec-check.mjs --check-scope` 硬门禁守住 `plan.md` 爆炸半径。**

## 1. 开工前强制门禁与同目录并发护栏

1. **按 S / M / L 车道核对门禁**：
   - **S 级微改动（`≤2 个文件`、无架构/数据结构变更、可逆）**：1 句话确认边界后（`node .dev-coach/scripts/spec-check.mjs --lane s --require-approved --json` 放行，并运行 `steward.mjs phase --enter s-lane --json`），直接 TDD + 真实验证 + `checkpoint.mjs save` + 更新 `specs/current/`。
   - **M / L 级需求**：编写任何代码前必须先运行：
     ```bash
     node .dev-coach/scripts/spec-check.mjs <slug> --stage apply --require-approved --json
     node .dev-coach/scripts/steward.mjs phase --enter apply --json
     ```
     非 `0` 退出码立即停手回到 `02-spec-propose`；M 级按单波次 `coach-worker` + `coach-verifier`（或 `flat-fallback`）推进，L 级走完整 `coach-manager` 多波次编排。
2. **同目录并发写代码护栏（硬阻断）**：
   运行 `node .dev-coach/scripts/progress.mjs status --slug <slug> --json`（或 `list-milestones --json`），核对 `otherInProgressMilestones`：若存在其他 `in_progress`/`blocked` 里程碑，**立即禁止在当前目录写代码**，仅提供 A. `(推荐)` 等原里程碑归档后再做（或 `switch-milestone --slug <已有slug>`）或 B. `node .dev-coach/scripts/worktree.mjs create --slug <slug>` 物理隔离并行。

## 2. 编排模式与进度落盘（命令细节见 `references/orchestration-and-breaker.md`）

1. 读取 `node .dev-coach/scripts/progress.mjs get-config --json`（`managerEnabled`、`progressSync`）与 `.dev-coach/steward-inbox.json`（若有 `unread` 阻断卡先处理），开工时按需跑 `version-guard.mjs snapshot`（防版本幻觉，改库/迁移前加跑 `db-guard.mjs snapshot`）并顺带提一句共享总看板 `hub.mjs`（`4174`）或 `board.mjs`（`4173`）。
2. 自动判定宿主嵌套能力（遇限静默降级，不抱怨环境）：若当前宿主支持子分身嵌套派发且开启 `managerEnabled`，走 **`manager-nested`** 交由 `coach-manager` 按波次统筹；若当前宿主不支持嵌套、嵌套深度受限或关闭管家，则静默降级为扁平波次 **`flat-fallback`**。
3. 运行 `progress.mjs init-milestone --slug <slug> ... --json` 将状态隔离落盘至 `.dev-coach/milestones/<slug>.json`。

## 3. 执行路径与爆炸半径硬门禁（`spec-check.mjs --check-scope`）

- **路径 A（`manager-nested`）**：将已确认方案与爆炸半径移交 `coach-manager`，按波次调度 `coach-explorer` / `coach-worker` / `coach-verifier`（双轴独立审查：Spec 一致性 vs Standards 规范，实证缺陷门槛），每波次仅输出 3~5 行精简进度卡。
- **路径 B（`flat-fallback`）**：主会话静默按波次直接调度单层分身或顺序执行切片，同样严格执行 **Red → Green → Refactor** 与反垃圾代码纪律（禁止假数据占位、冗余注释、重型依赖）。
- **脚本级爆炸半径与反发散门禁（所有 M/L 级路径必跑）**：
  - 在**每次勾选 `plan.md` `- [x]` 与运行 `checkpoint.mjs save` 之前**，必须先执行：
    ```bash
    node .dev-coach/scripts/spec-check.mjs <slug> --check-scope --check-focus --json
    ```
  - **最小充分实现 & 反过度防御**：内部可信路径禁堆冗余判空/类型防御或静默 `catch`，严禁实现 `brief.md` 排除场景；若 `--check-scope` 非 `0` 或 `--check-focus` 报 `EXCLUDED_SCENARIO_VIOLATION` 立即拦截停手：删减非目标分支/回退越界，或先更新 `specs/active/<slug>/` 再继续。
  - 每切片通过后实时更新 `progress.mjs`（`update-task` / `subagent` / `checkpoint` / `alert` 均显式传 `--slug <slug>`，且标 `done` 时顺带传 `--files "路径1,路径2"` 同步写入 `tasks[].files`）并 `checkpoint.mjs save`。

## 4. 3 轮错误熔断（第 2 轮后强制 `attack-the-premise`）

- **第 1–2 轮**：基于报错定位根因、补最小失败验证并最小修正；严禁删断言或用假数据过关。
- **第 2 轮失败后 → 强制插入 `attack-the-premise`（硬阻断）**：编写第 3 轮修复前先停手，把隐含前提写成 1 句话并跑 1 个最小隔离实验直接证伪，并执行 `node .dev-coach/scripts/steward.mjs premise --note "<前提结论>" --json` 确认/修正前提后才允许第 3 轮修复（实验与告警模板见 `references/orchestration-and-breaker.md`）。
- **第 3 轮仍失败**：立即停手调用 `progress.mjs alert --slug <slug> --level breaker ...`，凭据统一脱敏为 `<REDACTED>`，引导 `07-time-machine` 回退或拆分任务。

## 5. 收尾验证与衔接验收

1. 全部切片 `- [x]` 后，先确认 `node .dev-coach/scripts/spec-check.mjs <slug> --check-scope --json` 与 `coach-verifier` 双轴独立审查（Axis 1 Spec 一致性 + Axis 2 Standards 规范与全量测试，均无实证缺陷）全部通过且无越界改动。
2. 核对 `node .dev-coach/scripts/progress.mjs status --slug <slug> --json` 进度 100%，过渡至 `04-spec-archive`（试玩预览链接须遵循 `references/orchestration-and-breaker.md` §4 常驻原则）。

## 按需参考资料（`references/`）
- `init-milestone` 完整参数、路径 A/B 波次细节、`attack-the-premise` 证伪实验与熔断模板、预览链接规范：见 `references/orchestration-and-breaker.md`。
