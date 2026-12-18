# 03-spec-apply 编排命令细节与 3 轮熔断实验模板

> 本文件供 `03-spec-apply` 在初始化里程碑、执行路径 A/B 或触发 `attack-the-premise` 熔断时按需读取。

---

## 1. 里程碑进度初始化命令（`progress.mjs init-milestone`）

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

### 宿主嵌套判定细则
- **`manager-nested`**：
  - **Codex**：`.codex/config.toml` 已配置 `max_depth >= 2`、`max_concurrent_threads_per_session >= 6` 且注册 `coach-manager`，同时 `managerEnabled !== false`。
  - **Cursor 桌面端**：原生支持自定义 `coach-manager` 通过 `Task` 派发子分身，且 `managerEnabled !== false`。
- **`flat-fallback`**：处于 Cursor CLI、Codex `.codex/config.toml` 仍为 `max_depth = 1`、用户关闭 `managerEnabled` 或运行期嵌套创建受限（静默降级，不向用户吐出底层线程报错）。

---

## 2. 路径 A 与路径 B 波次推进细则

- **路径 A（`manager-nested`）**：
  1. 将已确认的 `specs/active/<slug>/{milestone.md, plan.md, changes.md, architecture.md, brief.md}`（非 `免原型` 另含 `prototype.md`）摘要与爆炸半径边界移交 `coach-manager`（参考 `08-subagent-dispatch`）。
  2. `coach-manager` 按波次调度 `coach-explorer`（只读查上下文）、`coach-worker`（严格文件隔离并行切片开发）和 `coach-verifier`（双轴独立只读审查：Axis 1 Spec 一致性 + `spec-check.mjs <slug> --check-scope --json` vs Axis 2 Standards 规范 + 真实测试实证，仅保留实证缺陷）。
  3. 实时调用 `progress.mjs`（`update-task --slug <slug>`、`subagent --slug <slug>`、`checkpoint --slug <slug>`、`alert --slug <slug>`），每波次结束在 `progressSync === "wave"` 时输出 **3~5 行人话进度卡**（完成度、任务状态、检查点、告警）。
- **路径 B（`flat-fallback`）**：
  1. 主会话按 `milestone.md` 波次顺序直接派发单层 `coach-explorer` / `coach-worker` / `coach-verifier`（或顺序逐切片执行）。
  2. 每切片完成先跑 `node .dev-coach/scripts/spec-check.mjs <slug> --check-scope --json`，通过后再勾选 `plan.md` `- [x]` 并执行 `checkpoint.mjs save "完成切片: <白话切片名称>"` 与 `progress.mjs`。

---

## 3. 3 轮熔断与 `attack-the-premise` 证伪实验模板

- **第 2 轮失败后（编写第 3 轮修复代码前强制执行）**：
  1. **写下隐含前提（1 句话）**：`前两轮修复默认成立的前提是：<例如“环境变量 X 已注入 / 接口返回字段为 Y / 测试命中路径 Z”>`。
  2. **运行最小隔离证伪实验**：用只读探测或 1 条最小单行脚本直接打印真实配置、请求入参或实际分支输出，验证或推翻上述前提。
  3. **先修正前提，再写第 3 轮修复**。
- **第 3 轮仍失败 → 熔断上报模板**：
  ```bash
  node .dev-coach/scripts/progress.mjs alert --slug <slug> --level breaker --message "<白话卡点简述>" --json
  ```
  向用户用白话汇报卡点（任何日志/配置片段中的敏感凭据统一脱敏为 `<REDACTED>`），提供 2 个选项：
  - A. `(推荐)` 通过 `07-time-machine` 无损回退到上一个正常检查点，换更稳妥方案；
  - B. 拆分或简化当前任务后再试。

---

## 4. 试玩 / 预览链接输出规范

- 严禁把自测时拉起但已关闭的临时本地端口链接（如已退出的 `http://127.0.0.1:xxxx`）贴给用户；
- 仅当本地预览服务确实保持常驻运行时才提供可点击访问链接，否则必须给出可直接执行的启动/预览命令（如 `npm run preview` / `npm run dev`）或可直接双击打开的本地文件路径。
