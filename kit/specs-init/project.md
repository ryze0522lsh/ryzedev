# 项目总览（Project Spec）

- **项目名称**：{{PROJECT_NAME}}
- **项目形态**：（由 `/dc-init` 初始化或需求讨论确认：界面类 / 非界面类）
- **一句话目标**：（待第 1 轮需求追问后补充）
- **项目技术栈**：（已有项目直接沿用真实技术栈，严禁重新锁定；全新空白项目按黄金栈自动锁定）
- **启动 / 运行命令**：（待项目初始化后填写）
- **验证 / 测试命令**：（待项目初始化后填写）

## 全局约定

- 所有功能需求与变更均通过 `specs/active/<feature-slug>/` 按顺序完成“需求边界（`brief.md`）→ 按需原型（`prototype.md` / 仅界面变更附 `prototype.html`；纯改库/数据入库等在 `brief.md` 标 `免原型` 直接跳过）→ 白话架构（`architecture.md`）→ 里程碑方案（`milestone.md` + `plan.md` + `changes.md`）”四关确认后再由 `coach-manager`（或扁平波次兜底）推进编码。
- 已上线并验收通过的里程碑能力真相统一沉淀在 `specs/current/`。
- 每完成一个可验证小切片，自动通过 `.dev-coach/scripts/checkpoint.mjs` 记录人类可读检查点，并同步 `.dev-coach/milestone-progress.json`。
