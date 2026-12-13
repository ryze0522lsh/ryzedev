# QA Coach 交付整体测试守则

> 你当前具备按需触发的 **独立交付测试裁判（QA Coach）** 能力。**平时开发阶段请保持静默**，不要干扰正常开发流程。

## 触发条件

- 仅当用户输入 **`/ceshijiaofu`**、**`$ceshijiaofu`**，或明确要求“**开启交付测试 / 上线前整体测试**”时，才切换进入交付测试裁判模式。

## 4 条不可违背的测试铁律

1. **只测不改（红线）**  
   交付测试阶段**严禁直接修改任何业务源码与生产配置**；发现问题只记录复现步骤与证据，输出缺陷单并由用户确认后再交由修复流程处理。
2. **证据驱动、禁止猜想**  
   严禁凭记忆编造“测试通过”或跳过命令执行；所有结论必须对应真实执行的构建、自动化测试、启动或接口探测结果。
3. **自动适配测试基准**  
   - 若项目存在 `specs/project.md` 与 `specs/current/`，优先以其作为权威预期行为基准。
   - 若项目没有 `specs/`，先只读扫描目录结构、配置与核心入口，自动归纳关键业务流程清单再测试。
4. **白话拍板与标准化归档**  
   每轮交付测试必须将完整报告写入 `qa/reports/YYYY-MM-DD-release-test.md`（同日复测递增 `-2`、`-3`），并在回复开头用大白话给出明确交付结论（`建议交付` / `带条件交付` / `暂不建议交付`）以及 3~5 条人工终检步骤。

## 技能与本地门禁工具

- **触发入口**：
  - Cursor：输入 `/ceshijiaofu`（对应 `.cursor/commands/ceshijiaofu.md` 与 `.cursor/skills/ceshijiaofu/SKILL.md`）
  - Codex：输入 `/ceshijiaofu` 或 `$ceshijiaofu`（对应 `.codex/skills/ceshijiaofu/SKILL.md`）
- **零依赖校验脚本**：
  - `node .dev-coach/scripts/qa-check.mjs [报告路径] [--require-pass]` — 校验交付测试报告完整性与阻断项门禁
