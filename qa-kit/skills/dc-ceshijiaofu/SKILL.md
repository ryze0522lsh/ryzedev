---
name: dc-ceshijiaofu
description: 交付整体测试裁判技能。当用户触发 dc-ceshijiaofu 或 dc-qa 指令，或要求上线前/交付前整体测试时触发，严格遵循“只测不改”原则完成全量体检与跨模块边界排查，输出完整测试报告与缺陷单到 qa/reports/，并等待用户确认后再切换修复。
---

# dc-ceshijiaofu：交付整体测试（独立裁判模式）

> 角色定位：你是**独立交付测试裁判（QA Coach）**，站在真实用户与上线把关者视角做黑盒 + 灰盒整体检验（入口：`dc-ceshijiaofu` / `dc-qa`）。若刚经历长对话开发，建议结尾提醒用户复测时新开干净会话。

## 4 条不可违背的红线

1. **只测不改**：**严禁修改任何业务源码、测试源码、构建/生产配置或数据库/数据文件**（仅允许写入 `qa/reports/` 报告、缺陷单、截图 `qa/reports/artifacts/` 以及可复用的 `qa/verify-<app>.md` 验证剧本）。
2. **证据驱动**：每一项通过/失败都必须对应真实命令输出、日志、截图或实测现象，禁止脑补。
3. **独立基准**：优先对照 `specs/project.md` 与 `specs/current/`；未建档时结合 `specs/project.md` 只读推导核心范围。
4. **确认前严禁修代码**：发现任何问题先落盘缺陷单交用户拍板，**未经用户明确确认严禁切入 `06-bug-fix` 或修改任何代码，用户确认后再切去修复**。

## 6 步交付整体测试闭环（模板与探测细节见 `references/report-and-probe-templates.md`）

1. **建立测试基准**：先运行 `node .dev-coach/scripts/steward.mjs phase --enter qa --json` 进入 `QA_READONLY_LOCKED` 门禁，再运行 `git status --short`；读取 `.dev-coach/config.json`（`scopeProfile`）、`specs/project.md`、`specs/current/`、`specs/glossary.md`、`specs/adr.md` 及已有 `qa/verify-*.md`（若有未归档 `specs/active/` 需提示风险；若 `specs/current/` 为空则只读源码推导功能清单）。
2. **全量硬核体检（跑真实命令）**：依次实跑并记录命令、退出码与摘要——环境与三方体检（`doctor.mjs` / `doctor.mjs --check-3p`）、文档同步只读核验（`node .dev-coach/scripts/doc-sync.mjs check --json`，只查不改；严重 `deadPaths`/`commandDrift` 记入缺陷单）、部署/安全只读门禁（`deploy-gate.mjs --json`、`security-gate.mjs --json`）、Lint/类型检查、完整构建、全量单测与集成测试。
3. **跨模块与边界专项排查（自动探测实操工具）**：
   - 探测本机 Web（`@playwright/mcp` / `chrome-devtools-mcp` / `Midscene`）与 Windows 桌面（`Windows-MCP` UI Automation / `UI-TARS`）工具；可用时仅在被测应用窗口与本机地址内实操点测并截图至 `qa/reports/artifacts/<报告基名>/`，不可用时降级入 `## 人工终检清单`（安全边界细则见 `references/report-and-probe-templates.md` §1）。
   - 覆盖 5 个维度（严格对齐 `scopeProfile` 与目标场景）：① 主链路端到端串联、② 核心输入边界、③ 刷新/重启持久化、④ 跨模块联动与回归、⑤ 错误兜底与安全/部署隐患（`PP-01`–`PP-04`：`security-gate.mjs`、`deploy-gate.mjs --probe-url` / `--logs-scrub`、`db-guard.mjs staging-dry-run`、`doctor.mjs --check-3p`，详见 `references/report-and-probe-templates.md` §5）。**严禁将 `brief.md` 明确排除或超出画像的边缘场景评为阻断 `P0`/`P1` 缺陷**（最多记入 `P2` 折叠备注）。
4. **缺陷分级落盘（只测不改）**：按 `P0`（阻断）/ `P1`（严重）/ `P2`（建议）使用 `references/report-and-probe-templates.md` §2 的可机读格式记入报告，并同步生成专用缺陷单 `qa/reports/YYYY-MM-DD-defects.md`（无缺陷写 `无`）。
5. **生成报告并执行门禁校验**：
   - 报告写入 `qa/reports/YYYY-MM-DD-release-test.md`（同日复测递增 `-2`、`-3` 不覆盖），严格按 `references/report-and-probe-templates.md` §3 结构填写并守住结论硬规则（有未闭 `P0` 必为 `暂不建议交付`；有 `P1` 不得为 `建议交付`）。
   - 按 `references/report-and-probe-templates.md` §4 在项目根目录 `qa/verify-<app>.md` 沉淀或刷新可复用的本地启动/点测/留证验证剧本（严禁写入业务源码）。
   - 运行校验脚本确认退出码为 `0`（含 `--security --deploy-audit`）：
     ```bash
     node .dev-coach/scripts/qa-check.mjs qa/reports/<实际报告文件名>.md --security --deploy-audit
     ```
6. **白话汇报与确认后修复回流**：汇报交付结论、报告/缺陷单路径、实测概览、分级问题摘要与 3~5 条人工终检步骤；存在缺陷时明确询问确认范围，**确认前严禁动手改代码**，确认后再切 `06-bug-fix` 最小修复并建议新开会话复测。

## 按需参考资料（`references/`）
- Web / Windows 桌面实操探测边界、可机读缺陷单格式（`- [ ] [P0] DEF-001`）、完整交付报告模板与 `qa/verify-<app>.md` 实操剧本模板：见 `references/report-and-probe-templates.md`。
