---
name: 04-spec-archive
description: 里程碑证据验收与归档技能。当里程碑切片全部完成时触发，展示真实运行证据与白话验收清单；确认通过后合并 specs/current/、归档提案，并自然衔接下一里程碑或 /dc-ceshijiaofu（/dc-qa）交付整体测试。
---

# 04-spec-archive：里程碑验收与文档归档

核心原则：**没有真实运行证据，绝不算完成；只有用户亲眼确认好用，才算完成本里程碑并正式归档。**

## 第一阶段：提供客观证据与白话验收清单

1. **运行真实检查（禁止凭记忆编造结果）**：
   - 运行项目的真实测试命令与完整构建命令，核对 `specs/active/<slug>/plan.md` 中所有切片均已是 `- [x]`。
   - 若当前运行过里程碑进度追踪，执行 `node .dev-coach/scripts/progress.mjs status --slug <slug> --json` 核对里程碑任务完成度与检查点记录。
   - 如果是界面类或 Web 应用，确保启动命令可用并给出本机访问地址。
2. **输出证据 + 3~5 条傻瓜式验收清单**：
   - 简明列出刚才跑过的真实测试/构建结果与 `coach-verifier` 复核结论（例如：“自动测试全部通过，页面打包无报错”）。
   - 对照 `specs/active/<slug>/milestone.md` 与 `brief.md` 的验收标准，给出逐步操作提示（例如：“1. 打开网址；2. 输入 25 元点保存；3. 刷新页面确认数据还在”）。
   - 附带阶段指引：
     > 📍 **当前阶段**：6/6 里程碑验收与归档（等待你的试玩确认）  
     > 👉 **下一步**：你可以按上面几步试一下！如果满意请回复**“验收通过”**；有哪里不顺手直接告诉我我来调。

> 若用户测试后发现问题：如果是局部缺陷转入 `06-bug-fix`，如果是需求微调则补充切片后回到 `03-spec-apply`。

---

## 第二阶段：用户确认通过后的正式归档

仅当用户明确表示“没问题 / 验收通过”后，按顺序执行以下动作：

1. **合并行为变化到权威真相 `specs/current/`**：
   - 读取 `specs/active/<slug>/changes.md` 指定的目标模块文件 `specs/current/<module>.md`（不存在则新建）。
   - 根据 `## 新增`、`## 修改`、`## 移除` 节，把最新行为准确合并写入 `specs/current/<module>.md`，保证 `specs/current/` 始终反映当前真实软件状态。
   - 若项目启动/测试命令有更新，顺便同步更新 `specs/project.md`。
2. **归档本次里程碑/提案目录**：
   - 将 `specs/active/<slug>/` 整体移动到 `specs/archive/YYYY-MM-DD-<slug>/`（使用今天的实际日期）。
3. **保存里程碑验收检查点并同步状态**：
   ```bash
   node .dev-coach/scripts/checkpoint.mjs save "验收归档: <里程碑/功能中文名称>"
   ```
   *(若 `.dev-coach/milestone-progress.json` 或 `.dev-coach/milestones/<slug>.json` 存在活跃任务，确保全部任务已通过 `update-task --slug <slug>` 标为 `done` 且记录归档 `checkpoint --slug <slug>`。)*
4. **最终结构体检与文档同步校验**：
   ```bash
   node .dev-coach/scripts/spec-check.mjs
   node .dev-coach/scripts/doc-sync.mjs check --json
   ```
   - 核对 `deadPaths`、`commandDrift` 与 `gitDrift` 均已同步无漂移；若发现漂移，先补齐 `specs/current/` 与 `specs/project.md` 并保存检查点再结束归档。
   - 若本次交付变更了运行/测试命令或暴露出下次还会踩的项目级避坑点，用 1 句话询问用户是否顺手精炼记入 `AGENTS.md` 顶部 `<!-- project-rules:start -->`（保持 ≤8 条，长篇细节放 `specs/current/`；`stealth` 模式下改记 `.dev-coach/AGENTS.dev-coach.md`）。

---

## 第三阶段：清晰引导下一步（继续下一里程碑 / 需求池 / 挂起里程碑 或 `/dc-ceshijiaofu` / `/dc-qa`）

输出下一步引导前，先只读检查两处待办来源：
1. 查看 `specs/backlog.md` 中是否有已登记的排队需求；
2. 运行 `node .dev-coach/scripts/progress.mjs list-milestones --json` 检查是否还有其他 `planned`、`in_progress` 或 `blocked` 里程碑（并提示可通过 `node .dev-coach/scripts/progress.mjs switch-milestone --slug <slug>` 切回继续；若本次在独立 Git worktree 完成开发，合入主干后提醒可用 `node .dev-coach/scripts/worktree.mjs remove --slug <slug>` 清理临时工作树）。

用轻松、清晰的语气恭喜用户完成本里程碑交付，如有排队需求或挂起里程碑一并列出，并给出两个直白选择（带阶段标识）：

> 🎉 **本里程碑已正式验收并归档！**  
> 📍 **当前阶段**：里程碑收口完成  
> 👉 **下一步你想怎么走？**  
> 1. **开启下一个里程碑**：直接告诉我下一批想做的新需求或新功能（也可从 `specs/backlog.md` 需求池或挂起/并行规划中的里程碑挑选继续），我们继续按“需求 → 原型 → 架构 → 里程碑”稳步推进；  
> 2. **全部功能已做完，准备上线交付**：输入 `/dc-ceshijiaofu` 或 `/dc-qa`（Codex 也可用 `$dc-ceshijiaofu` / `$dc-qa`），由独立测试裁判做一次完整“只测不改”的交付整体测试。
