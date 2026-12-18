# 00-auto-router 阶段推进细则与多会话分流样例

> 本文件供 `00-auto-router` 在推进 Gate 1→4 确认或处理多会话并发新需求时按需读取。

---

## 1. 阶段门禁逐级推进细则（严禁跳级）

当用户回复“确认 / 就按这个来 / 可以了 / 没问题”，且 `specs/active/<slug>/` 处于某道门禁 `待确认` 时：
1. **`brief.md` 待确认**：标记 `状态: 已确认` 并运行 `node .dev-coach/scripts/spec-check.mjs <slug> --stage brief --json`；
   - 若为 **S 级**：免建 `specs/active/`，1 句话确认边界后直接 TDD 修改 + `checkpoint.mjs save`；
   - 若为 **M 级**：非界面改动直接进入 `spec-check.mjs <slug> --stage apply --require-approved --json`；界面改动补 `prototype.md` + `prototype.html`；
   - 若为 **L 级** 且 `brief.md` 标 `原型需求: 免原型`：直接跳过原型进入白话架构讨论；否则按本次变更生成自适应原型（仅界面变更附 `prototype.html`）。
2. **`prototype.md` 待确认**：标记 `状态: 已确认` 并运行 `node .dev-coach/scripts/spec-check.mjs <slug> --stage prototype --json` → 进入 `02-spec-propose` 门禁 3（`architecture.md`）。
3. **`architecture.md` 待确认**：标记 `状态: 已确认` 并运行 `node .dev-coach/scripts/spec-check.mjs <slug> --stage architecture --json` → 进入 `02-spec-propose` 门禁 4（`milestone.md` + `plan.md` + `changes.md`）。
4. **`milestone.md` 待确认**：标记 `状态: 已确认` 并运行 `node .dev-coach/scripts/spec-check.mjs <slug> --stage apply --require-approved --json` → 通过后转入 `03-spec-apply`。

---

## 2. 多会话并行 / 开发中途新需求分流示例

当 `progress.mjs list-milestones --json` 显示已有 `in_progress` 里程碑，而新消息提出了不属于当前里程碑的新需求（非紧急修 Bug、非 `/dc-tongbu`、非 `/dc-ceshijiaofu`）时，只问 **1 个选择题**：
- **A. `(推荐)` 新需求先只做文档与规划（不改代码）**：在 `specs/active/<新slug>/` 走完 `01-grill-beginner` → `02-spec-propose`，暂不写业务代码，等当前里程碑完成后开工。
- **B. 真要同时写代码（物理隔离并行）**：运行 `node .dev-coach/scripts/worktree.mjs create --slug <新slug>` 创建独立 Git worktree 与分支，在新会话打开该目录并行开发。
- **C. 先登记进轻量需求池排队**：追加写入 `specs/backlog.md`。
- **D. 明确扩充当前里程碑范围**：先更新当前 `specs/active/<当前slug>/` 文档并重跑 `spec-check.mjs` 确认门禁，再改业务代码。
