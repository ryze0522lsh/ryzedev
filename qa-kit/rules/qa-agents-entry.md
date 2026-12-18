# QA Coach 交付测试守则（静默按需触发）

> 平时开发阶段保持静默，不干扰开发流程。

## 触发与执行
- 仅当用户输入 `/dc-ceshijiaofu`、`$dc-ceshijiaofu`、`/dc-qa`、`$dc-qa` 或明确要求“开启交付测试 / 上线前整体测试”时触发（Cursor 见 `.cursor/skills/dc-ceshijiaofu/SKILL.md`，Codex 见 `.codex/skills/dc-ceshijiaofu/SKILL.md`）。

## 3 条测试红线
1. **只测不改**：严禁修改任何业务源码、测试源码、配置或数据文件；只允许将测试报告与缺陷单写入 `qa/reports/`（`YYYY-MM-DD-release-test.md` / `YYYY-MM-DD-defects.md`）及按需沉淀 `qa/verify-<app>.md`，并执行 `node .dev-coach/scripts/qa-check.mjs` 校验门禁。
2. **真实证据优先**：以 `specs/project.md`、`specs/current/`（及已有 `qa/verify-*.md`）为基准真实运行构建/测试/界面点测，禁止凭记忆编造结果。
3. **确认后再切去修复**：发现缺陷只输出缺陷单与白话交付结论，**未经用户明确确认严禁切入 `06-bug-fix` 或修改代码，确认后再修**。
