---
name: 04-spec-archive
description: 里程碑证据验收与归档技能。当里程碑切片全部完成时触发，展示真实运行证据与白话验收清单；确认通过后合并 specs/current/、归档提案，并自然衔接下一里程碑或 dc-ceshijiaofu（dc-qa）交付整体测试。
---

# 04-spec-archive：里程碑验收与文档归档

核心原则：**没有真实运行证据，绝不算完成；只有用户亲眼确认好用，才算完成本里程碑/变更并正式归档。**

## 按风险车道简化归档（S / M / L）

- **S 级微改动（免建 `specs/active/`）**：跑通真实测试/构建命令并向用户给出验证证据后，若改动了对外行为/命令/模块能力，顺手更新对应 `specs/current/<模块>.md`（或 `specs/project.md`），运行 `node .dev-coach/scripts/doc-sync.mjs check --json` 与 `node .dev-coach/scripts/checkpoint.mjs save "微改动: <白话简述>"` 即完成收尾。
- **M 级单模块新能力**：同样要求真实验证证据与用户确认；归档时根据 `specs/active/<slug>/plan.md`（及 `changes.md` 若存在）将新增/变更行为合并写入 `specs/current/<模块>.md`，将 `specs/active/<slug>/` 移至 `specs/archive/YYYY-MM-DD-<slug>/`，再运行 `checkpoint.mjs save`、`spec-check.mjs` 与 `doc-sync.mjs check --json`。
- **L 级大功能/里程碑**：严格按下方第一至第三阶段完整执行。

## 第一阶段：提供客观证据与白话验收清单

1. **运行真实检查（禁止凭记忆编造结果）**：
   - 运行项目的真实测试命令与完整构建命令，核对 `specs/active/<slug>/plan.md` 中所有切片均已是 `- [x]`。
   - 若当前运行过里程碑进度追踪，执行 `node .dev-coach/scripts/progress.mjs status --slug <slug> --json` 核对里程碑任务完成度与检查点记录。
   - 如果是界面类或 Web 应用，确保启动命令可用并给出本机访问地址。
2. **输出证据 + 3~5 条傻瓜式验收清单**：
   - 简明列出刚才跑过的真实测试/构建结果与 `coach-verifier` 双轴独立审查结论（`Axis 1 Spec 一致性` + `Axis 2 Standards 规范与实证测试`）。
   - 对照 `specs/active/<slug>/milestone.md` 与 `brief.md` 的验收标准，给出逐步操作提示（例如：“1. 打开网址；2. 输入 25 元点保存；3. 刷新页面确认数据还在”）。
   - 附带阶段指引：
     > 📍 **当前阶段**：6/6 里程碑验收与归档（等待你的试玩确认）  
     > 👉 **下一步**：你可以按上面几步试一下！如果满意请回复**“验收通过”**；有哪里不顺手直接告诉我我来调。

> 若用户测试后发现问题：如果是局部缺陷转入 `06-bug-fix`，如果是需求微调则补充切片后回到 `03-spec-apply`。

---

## 第二阶段：用户确认通过后的正式归档

仅当用户明确表示“没问题 / 验收通过”后，按顺序执行以下动作：

1. **合并行为变化到权威真相 `specs/current/`**：
   - 读取 `specs/active/<slug>/changes.md`（M 级若未单建 `changes.md`，则读取 `plan.md` 与 `brief.md`）指定的目标模块文件 `specs/current/<module>.md`（不存在则新建）。
   - 根据 `## 新增`、`## 修改`、`## 移除` 节，把最新行为准确合并写入 `specs/current/<module>.md`，保证 `specs/current/` 始终反映当前真实软件状态。
   - 若项目启动/测试命令有更新，顺便同步更新 `specs/project.md` 与 `qa/verify-<app>.md`；若有新增/变更术语或架构决策（或被替代的旧决策），同步更新 `specs/glossary.md` 与 `specs/adr.md`。
2. **归档本次里程碑/提案目录**：
   - 将 `specs/active/<slug>/` 整体移动到 `specs/archive/YYYY-MM-DD-<slug>/`（使用今天的实际日期）。
3. **保存里程碑验收检查点并同步状态**：
   ```bash
   node .dev-coach/scripts/checkpoint.mjs save "验收归档: <里程碑/功能中文名称>"
   ```
   *(若 `.dev-coach/milestone-progress.json` 或 `.dev-coach/milestones/<slug>.json` 存在活跃任务，确保全部任务已通过 `update-task --slug <slug>` 标为 `done` 且记录归档 `checkpoint --slug <slug>`。)*
4. **最终结构体检、上线预检与文档同步校验**：
   ```bash
   node .dev-coach/scripts/spec-check.mjs
   node .dev-coach/scripts/doc-sync.mjs check --json
   node .dev-coach/scripts/steward.mjs phase --enter idle --json
   ```
   - 核对 `deadPaths`、`commandDrift` 与 `gitDrift` 均已同步无漂移；若发现漂移，先补齐 `specs/current/` 与 `specs/project.md` 并保存检查点再结束归档。涉及部署或上线交付前顺带运行 `deploy-gate.mjs --target . --json` 检查存储与 CORS/TLS 陷阱。
   - **周期性热点深模块重构巡检（`PP-09`）**：L 级里程碑归档（或每完成约 3 个里程碑）只读运行 `node .dev-coach/scripts/doc-sync.mjs hotspots --json`；若检出高频大文件或分支密集热点，**不在归档期强行重构**，记入 `specs/backlog.md` 作为后续可选重构项并 1 句话提示用户。
   - **会话复盘（机械检查优先，禁止堆砌 `AGENTS.md`）**：若本轮暴露出可复发坑点，按优先级固化——**① 自动化回归测试** → **② Lint / 类型检查 / 脚本级机械检查** → **③ 仅无法自动化校验的项目硬约束**才用 1 句话征得同意后精炼记入 `AGENTS.md` 顶部 `<!-- project-rules:start -->`（严守 ≤8 条，超限先合并或下沉 `specs/current/`；`stealth` 改记 `.dev-coach/AGENTS.dev-coach.md`）。

---

## 第三阶段：清晰引导下一步（继续下一里程碑 / 需求池 / 挂起里程碑 或 `dc-ceshijiaofu` / `dc-qa`）

输出下一步引导前，先只读检查两处待办来源：
1. 查看 `specs/backlog.md` 中是否有已登记的排队需求；
2. 运行 `node .dev-coach/scripts/progress.mjs list-milestones --json` 检查是否还有其他 `planned`、`in_progress` 或 `blocked` 里程碑（并提示可通过 `node .dev-coach/scripts/progress.mjs switch-milestone --slug <slug>` 切回继续；若本次在独立 Git worktree 完成开发，合入主干后提醒可用 `node .dev-coach/scripts/worktree.mjs remove --slug <slug>` 清理临时工作树）。

用轻松、清晰的语气恭喜用户完成本里程碑交付，如有排队需求或挂起里程碑一并列出，并给出两个直白选择（带阶段标识）：

> 🎉 **本里程碑已正式验收并归档！**  
> 📍 **当前阶段**：里程碑收口完成  
> 👉 **下一步你想怎么走？**  
> 1. **开启下一个里程碑**：直接告诉我下一批想做的新需求或新功能（也可从 `specs/backlog.md` 需求池或挂起/并行规划中的里程碑挑选继续），我们继续按“需求 → 原型 → 架构 → 里程碑”稳步推进；  
> 2. **全部功能已做完，准备上线交付**：触发 `dc-ceshijiaofu` 或 `dc-qa` 指令，由独立测试裁判做一次完整“只测不改”的交付整体测试。
