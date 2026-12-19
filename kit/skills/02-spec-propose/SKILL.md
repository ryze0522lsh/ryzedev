---
name: 02-spec-propose
description: 四阶段顺序门禁提案技能。按本次变更内容判定原型需求（界面原型 / 文字原型 / 免原型跳过），严格按 brief -> prototype（免原型则跳过）-> architecture -> milestone/plan/changes 顺序逐关确认，未确认里程碑前严禁编码。
---

# 02-spec-propose：顺序门禁提案（S/M/L 风险分级与爆炸半径声明）

核心原则：**按 S / M / L 风险分级车道适配门禁：S 级免建 `specs/active/`；M 级合并轻量 `brief + plan`（仅界面改动出原型）；L 级按“需求边界 → 自适应原型（纯数据/底层变更可免原型直通架构） → 白话架构 → 结构化里程碑方案”逐关确认，未过门禁绝不写一行代码。**

## 1. S / M / L 风险分级车道

| 车道 | 适用范围 | 文档与门禁要求 | 开工校验命令 |
| :--- | :--- | :--- | :--- |
| **S 级**（微改动） | `≤2 个文件`、无架构/数据结构变更、可逆 | **免建 `specs/active/` 整套文件**：1 句话复述目标与边界，用户确认后直接 TDD + 证据 + `checkpoint.mjs save` + 更新 `specs/current/` | `node .dev-coach/scripts/spec-check.mjs --lane s --require-approved --json` |
| **M 级**（单模块新能力） | 单个模块内新增接口、组件、脚本或局部功能 | 合并轻量 **`brief.md` + `plan.md`**（`- 风险等级: M`、`- 原型需求: 界面原型\|免原型`；**仅界面改动**补 `prototype.md` + `prototype.html`），免建 `architecture.md`/`milestone.md`，1～2 次确认开工 | `node .dev-coach/scripts/spec-check.mjs <slug> --stage apply --require-approved --json` |
| **L 级**（大功能/新项目） | 新项目、跨模块大功能、改库迁移或高风险改造 | `- 风险等级: L`（省略默认 L 级），严格走完下方**四道顺序门禁**并由 `coach-manager` 多波次推进 | `node .dev-coach/scripts/spec-check.mjs <slug> --stage apply --require-approved --json` |

### M 级轻量车道关键结构（完整模板见 `references/gate-templates.md`）
- `plan.md`（推荐拆出以便 `--check-scope` 校验）必须包含 `## 影响范围（爆炸半径控制）`：
  - **预计新增/修改的文件**：支持精确路径（`src/a.js`）、目录前缀（`src/utils/`）与通配符（`tests/*.test.mjs`、`src/**`），开工前不得留 `<...>` 占位符；
  - **明确不触碰的既有文件/模块**：列出禁止触碰路径（若无写 `(无)`）。
- 仅当 `原型需求: 界面原型` 时生成 `prototype.md` + `prototype.html`；否则展示 1 张 `brief + plan` 确认卡，确认后改 `状态: 已确认` 并运行 `spec-check.mjs <slug> --stage apply --require-approved --json` 放行。

## 2. 前置准备（严禁跳过）

1. 进入 M/L 级提案首步显式锁定阶段纯度：`node .dev-coach/scripts/steward.mjs phase --enter grill --json`，取简短英文小写连字符 `<slug>`；只读相关 `specs/current/`、`specs/glossary.md` 与 `specs/adr.md`（沿用既定术语与已采纳架构决策，禁止无故漂移命名），**严禁因整仓是 `ui` 就盲目给纯数据库/脚本改动出网页原型**——原型需求必须按“本次具体改什么”单独判定。
2. **排查多提案冲突**：扫描其他 `specs/active/*/plan.md` 与 `milestone.md`（并运行 `node .dev-coach/scripts/progress.mjs list-milestones --json`），有重叠先预警并划清边界。
3. **支持新会话只写规划与 `worktree.mjs`**：已有 `in_progress` 里程碑时，新会话仍可安全走完四关门禁（**绝不修改任何业务源码**）；确认后提示等原里程碑完成、运行 `node .dev-coach/scripts/worktree.mjs create --slug <新slug>` 隔离开发，或记入 `specs/backlog.md`。
4. **先改文档再改代码**：扩充范围必须先更新 `specs/active/<slug>/` 并重跑 `spec-check.mjs`，严禁先改业务代码。

## 3. 四道顺序门禁（模板详阅 `references/gate-templates.md`）

1. **门禁 1：`brief.md`（需求边界 + 反发散契约 + 原型需求 3 选 1）**
   - 必须写清 **目标使用场景** 与 **明确不管的场景与异常（默认 Fail-Fast，禁止脑补防御）**；`architecture.md` / `plan.md` 每个分支都须能溯源到 `brief.md`，无依据想法记入 `specs/backlog.md`。
   - `界面原型`（改前端页面/布局/交互 → `prototype.md` + 零 CDN `prototype.html`）；`文字原型`（命令行/API/报告流程 → 仅文字 `prototype.md`，严禁 `prototype.html`）；`免原型`（建表/数据入库/内部算法/重构/配置脚本 → 填 `免原型原因` 并直接跳过门禁 2）。
   - 确认后标 `状态: 已确认` 并运行 `node .dev-coach/scripts/spec-check.mjs <slug> --stage brief --json`。
2. **门禁 2：`prototype.md`（仅 `界面原型` 附 `prototype.html`，`免原型` 跳过）**
   - `brief.md` 未确认前不进入原型；非 `免原型` 未确认前严禁编写 `architecture.md`。若生成 `prototype.html` 须运行 `node .dev-coach/scripts/ui-lint.mjs --file specs/active/<slug>/prototype.html --json`（禁外链 CDN、必含 `:root` 变量、防 AI 敷衍味），确认后运行 `node .dev-coach/scripts/spec-check.mjs <slug> --stage prototype --json`。
3. **门禁 3：`architecture.md`（白话架构 + 技术栈策略 + 痛点前置核验）**
   - **已有项目直接沿用项目当前真实技术栈，严禁套用全新项目黄金技术栈或重锁**；仅全新空白项目按 `references/gate-templates.md` §4 自动锁定黄金栈。涉及数据库/云部署方案时顺带提示 `db-guard.mjs` / `deploy-gate.mjs` 约束。
   - 确认后若涉及新领域术语或跨里程碑架构取舍，同步记录到 `specs/glossary.md` / `specs/adr.md`（更新全新项目规则）并运行 `node .dev-coach/scripts/spec-check.mjs <slug> --stage architecture --json`。
4. **门禁 4：`milestone.md` + `plan.md` + `changes.md`**
   - `milestone.md` 必须含 `## 本里程碑解决的需求` 与 `## 本里程碑开启的开发任务`；`plan.md` 必须含 `## 影响范围（爆炸半径控制）`（`预计新增/修改的文件` + `明确不触碰的既有文件/模块`）与 `- [ ]` 切片清单；`changes.md` 记录增量。
   - 先运行 `node .dev-coach/scripts/spec-check.mjs <slug> --json` 核验结构，向用户输出一页确认卡；用户确认 `milestone.md` 为 `状态: 已确认` 后运行：
     ```bash
     node .dev-coach/scripts/spec-check.mjs <slug> --stage apply --require-approved --json
     ```
     退出码 `0` 才可转入 `03-spec-apply`（开发阶段由 `spec-check.mjs <slug> --check-scope --json` 强制拦截越界改动）。

## 按需参考资料（`references/`）
- M/L 级 `brief.md`、`prototype.md`、`architecture.md`、`milestone.md`、`plan.md`、`changes.md` 完整模板、黄金栈对照表与爆炸半径路径语法：见 `references/gate-templates.md`。
