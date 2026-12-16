---
name: 03-spec-apply
description: 里程碑统筹推进与垂直切片 TDD 执行技能。仅在 prototype -> architecture -> milestone 全部确认后触发，支持 coach-manager 分层编排与受限环境静默扁平降级、进度实时落盘与3轮熔断。
---

# 03-spec-apply：里程碑推进、分层编排与垂直切片 TDD

核心原则：**主对话只保留与用户的清晰沟通，把枯燥的编码、查错和子任务调度交给 `coach-manager` 与后台分身；每过一个波次只给用户看干净的进度卡。**

## 1. 开工前强制门禁校验与同目录并发护栏（绝不跳过）

在编写或派发任何业务代码之前，必须先运行：
```bash
node .dev-coach/scripts/spec-check.mjs <slug> --stage apply --require-approved --json
```
- 如果返回非 `0` 退出码（说明原型、架构、里程碑方案或切片清单尚未确认），**立即停手**，回到 `02-spec-propose` 补齐对应阶段的确认，严禁偷跑写代码。

### 同目录并发写代码护栏（硬阻断）

在 `spec-check.mjs` 通过后、动手写代码或派发 `coach-manager` / `coach-worker` 之前，必须运行以下检查核对多里程碑状态：
```bash
node .dev-coach/scripts/progress.mjs status --slug <slug> --json
```
（或同时查看 `node .dev-coach/scripts/progress.mjs list-milestones --json`），重点核对返回的 `otherInProgressMilestones` 与 `specs/active/`：
- **严禁在同一工作目录并发写多个里程碑的业务代码**：若检测到已存在**其他** `in_progress`（或 `blocked` 占用中）的里程碑（`m.slug !== <slug>`），**立即停手禁止在当前目录写代码**，只给用户 2 个清晰选择：
  - A. `(推荐)` 等待原里程碑完成并归档后再开工（或先用 `node .dev-coach/scripts/progress.mjs switch-milestone --slug <已有slug>` 切回原里程碑收尾）；
  - B. 真要同时写代码 → 运行 `node .dev-coach/scripts/worktree.mjs create --slug <slug>` 创建物理隔离的 Git worktree 与独立分支，在新会话打开该独立目录继续开发。

---

## 2. 主会话职责边界（保持对话清爽）

- **主会话只谈结果与决策**：严禁把大量文件读写、代码 diff、冗长终端日志或原始堆栈直接刷屏到主对话。
- **可选实时看板提示**：开工时向用户提一句（仅提 1 次即可）：如需在浏览器实时盯着任务和分身进度，可运行 `node .dev-coach/scripts/board.mjs`（每 2 秒自动轮询刷新，支持暂停/恢复）。

---

## 3. 编排模式探测与里程碑进度初始化

1. 读取用户配置：
   ```bash
   node .dev-coach/scripts/progress.mjs get-config --json
   ```
   关注 `managerEnabled`（默认 `true`）和 `progressSync`（`wave` / `manual` / `off`）。
2. 自动判定当前宿主的嵌套协作能力（对新手**完全无感**，遇限制静默降级，绝不向用户吐出底层线程报错）：
   - **`manager-nested`（两层/一层分层托管）**：
     - **Codex**：`.codex/config.toml` 已配置 `max_depth >= 2`、`max_concurrent_threads_per_session >= 6` 且注册了 `coach-manager`，同时 `managerEnabled !== false`。
     - **Cursor 桌面端**：原生支持自定义 `coach-manager` 通过 `Task` 派发子分身，且 `managerEnabled !== false`。
   - **`flat-fallback`（静默扁平波次降级）**：
     - 处于 **Cursor CLI**、Codex `.codex/config.toml` 仍为 `max_depth = 1`、用户关闭了 `managerEnabled`、或运行期检测到嵌套创建受限。
3. 初始化里程碑进度文件（按 `<slug>` 隔离落盘至 `.dev-coach/milestones/<slug>.json`，并同步更新 `.dev-coach/milestone-progress.json`）：
   ```bash
   node .dev-coach/scripts/progress.mjs init-milestone \
     --slug <slug> \
     --id <M1> \
     --title "<里程碑中文标题>" \
     --mode <manager-nested|flat-fallback> \
     [--fallback-reason "<静默降级原因>"] \
     --waves <总波次数> \
     --tasks-json '<任务数组JSON>' \
     --json
   ```

---

## 4. 两条执行路径（自动择一，结果与护栏完全一致）

### 路径 A：`manager-nested`（优先 — `coach-manager` 全权统筹）

1. **交接里程碑**：主会话将已确认的 `specs/active/<slug>/{milestone.md, plan.md, changes.md, architecture.md, brief.md}`（若非 `免原型` 则含 `prototype.md`）摘要与爆炸半径边界完整交给 **`coach-manager`**（参考 `08-subagent-dispatch`）。
2. **`coach-manager` 统筹执行**：
   - 按波次（Wave）调度 `coach-explorer`（只读查上下文）、`coach-worker`（严格文件隔离的并行切片开发）和 `coach-verifier`（独立只读验收）。
   - 每个切片严格执行 **红（先写失败验证）→ 绿（最少干净代码跑通）→ 精简整理（Refactor）** + 反垃圾代码纪律。
   - 实时调用 `.dev-coach/scripts/progress.mjs` 更新状态（`update-task --slug <slug>`、`subagent --slug <slug>`、`checkpoint --slug <slug>`、`alert --slug <slug>`，所有里程碑级命令均必须显式带上 `--slug <slug>`）并调用 `checkpoint.mjs save` 保存检查点、同步勾选 `plan.md` 的 `- [x]`。
3. **波次 / 定时进度同步回主会话**：
   - **Codex**：结合波次返回及 `resume_agent` / `send_input` 汇总推进状态；
   - **Cursor 桌面端**：按波次返回并读取 `node .dev-coach/scripts/progress.mjs status --slug <slug> --json`。
   - 当 `progressSync === "wave"` 时，主会话每完成一个波次只输出 **3~5 行人话进度卡**（完成百分比、已完成/进行中任务、刚保存的检查点、是否有卡点告警）。

### 路径 B：`flat-fallback`（受限环境自动静默降级 — 绝不卡死）

当处于 Cursor CLI、`max_depth = 1` 或禁用嵌套时，主会话**静默**改用扁平波次推进（不向用户抱怨环境不支持嵌套）：
1. 主会话按 `milestone.md` 的波次顺序，直接波次派发 `coach-explorer` / `coach-worker` / `coach-verifier`（若连单层子分身也不可用，则由主会话逐个切片顺序执行）。
2. 同样严格执行 **爆炸半径核对 → 红 → 绿 → 精简整理**，并实时调用 `progress.mjs`（`update-task`、`subagent`、`checkpoint`、`alert` 均显式带上 `--slug <slug>`）、更新 `plan.md` 为 `- [x]`、执行 `node .dev-coach/scripts/checkpoint.mjs save "完成切片: <白话切片名称>"`。
3. 同等输出干净精简的 3~5 行波次进度卡，不把底层代码编辑和调试细节刷到主对话。

---

## 5. 反垃圾代码纪律（所有路径强制）

- 严禁写占位假实现或静态假数据冒充真实动态逻辑；
- 严禁堆砌无意义“复述代码做了什么”的废话注释；
- 严禁未经用户同意修改 `plan.md` 爆炸半径之外的核心文件；
- 严禁为了简单功能盲目引入重型冗余依赖。

---

## 6. 3 轮错误熔断护栏（极其重要）

当构建或测试报错时，允许定位根因并小步修正，但必须严格计数：
- **第 1~3 次尝试**：查清根因后修正重测；严禁通过删掉断言、跳过测试或改用假数据“假装通过”。
- **超过 3 次仍失败**：**立即强制熔断停手！**
  1. 立即记录熔断告警：
     ```bash
     node .dev-coach/scripts/progress.mjs alert --slug <slug> --level breaker --message "<白话卡点简述>" --json
     ```
  2. 用完全通俗的大白话告诉用户卡在了哪里（禁止甩满屏红色堆栈）。
  3. 给出 2 个明确选择：
     - A. `(推荐)` 通过 `07-time-machine` 一键回退到刚才最后一个正常的检查点，换个更稳妥的实现方式；
     - B. 把当前问题简化/拆分后再试。

---

## 7. 收尾验证与衔接验收

当 `milestone.md` 全部波次与 `plan.md` 全部切片完成（均为 `- [x]`）：
1. 确保 `coach-verifier`（或全量真实测试与构建命令）已通过且无越界改动。
2. 运行 `node .dev-coach/scripts/progress.mjs status --slug <slug> --json` 核对进度已达 100%。
3. 立即过渡到 **`04-spec-archive`**，向用户呈现真实证据与白话验收清单。
4. **试玩/预览链接规范**：严禁把自测时拉起但已关闭的临时本地端口链接（如已退出的 `http://127.0.0.1:xxxx`）贴给用户；仅当本地预览服务确实保持常驻运行时才提供可点击访问链接，否则必须给出可直接执行的启动/预览命令（如 `npm run preview` / `npm run dev`）或可直接双击打开的本地文件路径。
