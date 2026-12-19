# 02-spec-propose 门禁文档模板与确认卡样例

> 本文件供 `02-spec-propose` 在生成各阶段 `specs/active/<slug>/*.md` 文档时按需读取。

---

## 1. M 级轻量车道 `plan.md` 模板（合并 `brief + plan`，免建 `architecture.md` 与 `milestone.md`）

```markdown
# 切片计划：<功能中文名称>

- 状态: 待确认
- 风险等级: M
- 所属功能: <slug>
- 技术栈: <已有项目沿用现有技术栈 / 全新项目写锁定技术栈>

## 影响范围（爆炸半径控制）
- **预计新增/修改的文件**：
  - `<path/to/target-file>`
  - `<path/to/target-dir/>`
- **明确不触碰的既有文件/模块**：
  - `<path/to/untouched-module>`   # 若无禁止项可写 (无)

## 实现要点与切片清单
- [ ] T1：<切片 1 白话目标与验证命令>
- [ ] T2：<切片 2 白话目标与验证命令>
```

> 路径规则（供 `spec-check.mjs <slug> --check-scope` 校验）：支持精确文件路径（`src/app.js`）、目录前缀（`src/utils/`）与通配符（`tests/*.test.mjs`、`src/**`）；开工前不得保留 `<...>` 占位符。

---

## 2. 门禁 1：`specs/active/<slug>/brief.md` 模板

```markdown
# <功能中文名称>

- 状态: 待确认
- 创建日期: YYYY-MM-DD
- 风险等级: <S|M|L>
- 原型需求: <界面原型|文字原型|免原型>
- 免原型原因: <仅选“免原型”时填写，如：仅向数据库写入/迁移商品数据与调整表结构，不涉及前端页面或新交互流程>

## 为什么要做 / 核心目标
（1~2 句大白话）

## 目标使用场景（只服务这些）
- ...

## 明确不管的场景与异常（禁止脑补防御，默认 Fail-Fast）
- 并发竞争/多实例锁、断网重试/退避、手工改坏本地文件、旧版兼容（按实际删减，未列出异常默认直接抛错）

## 白话验收标准（3~5 条）
1. ...
2. ...
```

---

## 3. 门禁 2：`specs/active/<slug>/prototype.md`（按需）

- **界面变更（`原型需求: 界面原型`）**：生成 `prototype.md`（`- 变更类型: 界面类`、`- 状态: 待确认`、页面清单、核心交互步骤与本地预览路径）+ 独立零 CDN 可交互 `prototype.html`。
- **非界面交互变更（`原型需求: 文字原型`）**：生成文字版 `prototype.md`（`- 变更类型: 非界面类`、`- 状态: 待确认`、文字流程图 / ASCII 线框、命令或接口输入输出示例、状态流转表）；**严禁生成 `prototype.html`**。
- **免原型变更（`原型需求: 免原型`）**：跳过门禁 2，不建 `prototype.md` 与 `prototype.html`。
- **确认提示**：
  > 📍 **当前阶段**：2/6 原型设计与确认  
  > 👉 **下一步**：你可以先看看这个原型顺不顺手！想调整按钮、字段或流程都可以直接说；没问题回复**“确认原型”**即可进入架构讨论。

---

## 4. 门禁 3：`specs/active/<slug>/architecture.md` 与全新项目黄金技术栈

### 全新空白项目黄金技术栈（仅 `projectType === "new"` 无既有源码时自动锁定）
- 纯网页 / 互动工具 / 展示页 → `Vite + React + Tailwind CSS`
- 需要保存用户数据/后台的全栈 Web 应用 → `Next.js + SQLite`
- 数据处理 / 批处理 / 自动化脚本 → `Python`

*(已有项目必须直接沿用现有真实技术栈，严禁重新锁定或套用黄金栈。)*

```markdown
# 架构方案：<功能中文名称>

- 状态: 待确认
- 技术栈: <已有项目写“沿用现有技术栈：<实际技术栈>”；全新空白项目写“锁定技术栈：<黄金技术栈>”>

## 系统模块分工（用人话解释每一块干嘛）
- ...

## 数据存哪里、怎么流动
- ...

## 关键架构决策与默认推荐理由（同步沉淀简明 ADR 至 `specs/adr.md`，新名词记入 `specs/glossary.md`）
- ...

## 边界保护与依赖约定
- ...
```

---

## 5. 门禁 4：`milestone.md`、`plan.md` 与 `changes.md` 模板

### `specs/active/<slug>/milestone.md`
```markdown
# 里程碑方案 M1：<里程碑中文名称>

- 状态: 待确认
- 里程碑编号: M1
- 所属功能: <slug>

## 本里程碑解决的需求
- 覆盖需求范围：
  - ...
- 里程碑级验收标准：
  1. ...
  2. ...

## 本里程碑开启的开发任务
| 任务ID | 任务内容 | 涉及文件（爆炸半径） | 依赖前置 | 并行波次 | 验证方式 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| T1 | ... | `...` | 无 | Wave 1 | ... |
| T2 | ... | `...` | T1 | Wave 2 | ... |
```

### `specs/active/<slug>/plan.md`（L 级）
```markdown
# 实施计划：<功能中文名称>

- 技术栈: <已有项目沿用现有技术栈 / 全新项目锁定技术栈>

## 影响范围（爆炸半径控制）
- **预计新增/修改的文件**：
  - `<path/to/target-file>`
- **明确不触碰的既有文件/模块**：
  - `<path/to/untouched-module>`

## 反垃圾代码提醒
- 禁止假数据占位、禁止无意义注释、禁止越界改文件。

## 切片任务清单
- [ ] T1：<切片 1 白话目标与验证命令>
- [ ] T2：<切片 2 白话目标与验证命令>
```

### `specs/active/<slug>/changes.md`
```markdown
# 变更说明：<功能中文名称>

- 目标模块文档：specs/current/<module>.md

## 新增
- ...

## 修改
- ...

## 移除
- ...
```

---

## 6. `refactor-strangler`（绞杀者模式 / Strangler-Fig）渐进重构车道模板（`PP-09`）

> **适用条件**：`doc-sync.mjs hotspots --json` 或 `perf-and-arch-check.mjs --check-budgets --json` 检出千行热点文件、高扇出耦合、循环依赖或函数圈复杂度超标，需拆分演进时启用。  
> **绝对红线**：**严禁“一次性推倒重写”或直接删改正在运行的旧核心实现**；必须通过「基线测试锁定 → 包装层并存按切片替换 → 新旧对等性校验 → 旧路径安全退役」四阶段门禁逐步迁移。

### `refactor-strangler` 四道门禁检查表

| 阶段门禁 | 必须完成的实证产物与命令 | 阻断条件（任一不满足禁止进入下一切片） |
| :--- | :--- | :--- |
| **Gate A：特征测试基线（Characterization Test Baseline）** | 1. 先执行 `node .dev-coach/scripts/checkpoint.mjs save "strangler baseline <slug>" --json` 锁定安全回退点。<br>2. 为待重构旧模块补齐 Characterization Tests（锁定现有输入输出、异常边界与副作用）。<br>3. 运行基线测试 + `perf-and-arch-check.mjs --baseline <baseline.json> --json` 留存基线。 | 无回退检查点、Characterization Tests 未全绿、或未记录旧路径关键调用方清单。 |
| **Gate B：渐进切片迁移边界（Incremental Slice Migration Boundaries）** | 1. 在旧接口外层建立 Facade / Router / Adapter 新旧共存包装层（支持按切片或开关切流）。<br>2. 每次仅迁移 **1 个内聚子职责**，在 `plan.md` 严格声明允许修改文件与禁止触碰的旧核心路径，并运行 `spec-check.mjs <slug> --check-scope --json`。<br>3. 运行 `perf-and-arch-check.mjs --check-budgets --probe-n-plus-one --probe-memory --json`。 | 单切片越界修改未声明文件、出现新增循环依赖 / 复杂度超标 / N+1 查询 / 内存泄漏。 |
| **Gate C：对等性校验（Parity Verification）** | 1. 新旧路径并行运行同一组 Characterization Tests 与新增单元测试，对比返回结构、错误码与副作用 100% 一致。<br>2. 若有前端/打包产物，执行 `perf-and-arch-check.mjs --check-bundle --baseline <baseline.json> --json`。 | 新旧输出出现未登记差异、回归测试失败、或 Bundle 体积超预算 / 较基线膨胀 `> +15%`。 |
| **Gate D：旧路径安全退役（Old-Path Decommission Gates）** | 1. 确认所有调用方已 100% 切至新模块，且全局检索旧路径零有效代码引用。<br>2. 运行 `legacy-archive.mjs scan --json` 与 `archive --mode move`（或清理包装层过渡代码）。<br>3. 全量测试 + `doc-sync.mjs check --strict --json` + `perf-and-arch-check.mjs --json` 全部退出 `0`。 | 仍存在隐藏引用未切换、文档存在死路径、或 `perf-and-arch-check.mjs` 仍有告警。 |

### `refactor-strangler` 车道 `brief.md` + `plan.md` 模板

```markdown
# 渐进重构方案（refactor-strangler）：<热点模块中文名称>

- 状态: 待确认
- 车道类型: refactor-strangler
- 风险等级: L
- 所属功能: <slug>
- 原型需求: 免原型
- 免原型原因: 内部架构渐进重构，严格保持对外行为与接口契约不变，不涉及界面或交互流程变更
- 重构目标热点: `<path/to/god-module>`（触发原因：行数/扇出/复杂度/循环依赖）

## 特征测试基线（Characterization Test Baseline）
- 检查点基线: `node .dev-coach/scripts/checkpoint.mjs save "strangler baseline <slug>" --json`
- 基线测试范围与命令: `<tests/characterization/target.test.mjs>`（`node scripts/test-runner.mjs ...`）
- 性能与体积基线文件: `<.dev-coach/strangler-baseline.json>`（如涉及 Bundle/接口延迟）

## 包装层与切片迁移边界（Incremental Slice Boundaries）
- **新旧共存包装层（Facade / Adapter）**: `<path/to/facade-entry>`
- **允许修改的文件范围（爆炸半径）**:
  - `<path/to/facade-entry>`
  - `<path/to/new-modules/>`
  - `<tests/characterization/>`
- **明确禁止触碰的旧路径/模块（未到 Gate D 前只读）**:
  - `<path/to/legacy-untouched-part>`

## 切片迁移与对等性校验清单（Parity Verification）
- [ ] T0（Gate A 基线）：锁定 Git 检查点并补齐 Characterization Tests，基线测试全绿
- [ ] T1（切片 1）：抽出 `<子职责 1>` 至独立纯函数/深模块，包装层转发并完成新旧对等性校验（Parity Pass）
- [ ] T2（切片 2）：抽出 `<子职责 2>` 至独立深模块，运行 `perf-and-arch-check.mjs --check-budgets --probe-n-plus-one --probe-memory --json` 退出 `0`
- [ ] T3（Gate D 退役）：确认旧路径零代码引用后执行 `legacy-archive.mjs` 安全归档并重跑 `doc-sync.mjs check --strict --json`

## 旧路径退役门禁（Old-Path Decommission Checklist）
- [ ] 所有上游调用方已切至新模块且 Characterization Tests + 单元测试 100% 通过
- [ ] `legacy-archive.mjs scan --json` 确认旧模块不再被任何业务代码引用
- [ ] `perf-and-arch-check.mjs --json` 与 `doc-sync.mjs check --strict --json` 全部退出 `0`
```
