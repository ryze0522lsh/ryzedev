# 交付测试报告、缺陷单与项目实操指南（`qa/`）

本目录用于存放通过 `/dc-ceshijiaofu` 或 `/dc-qa`（Codex 用 `$dc-ceshijiaofu` / `$dc-qa`）生成的历次交付整体测试报告与缺陷单；项目级可复用本地启动/点测/留证指南则沉淀在上一级 `qa/verify-<app>.md`（测试阶段只测不改，仅允许写入 `qa/reports/` 与 `qa/verify-<app>.md`）。

## 命名规则

- **完整交付测试报告**：
  - 当天首次测试：`YYYY-MM-DD-release-test.md`
  - 同日复测递增：`YYYY-MM-DD-release-test-2.md`、`YYYY-MM-DD-release-test-3.md`（不覆盖历史报告，方便前后对比）
- **专用缺陷单**（存在任意 `P0`/`P1`/`P2` 缺陷时同步生成，无缺陷时无需生成）：
  - 当天首次：`YYYY-MM-DD-defects.md`（同日复测递增 `YYYY-MM-DD-defects-2.md`）
  - 内容包含：关联测试报告路径、缺陷编号（`DEF-001` 起）、级别（`P0`/`P1`/`P2`）、状态（默认 `待用户确认`）、复现步骤、预期结果、实际结果及证据与位置
- **实测截图证据目录**（可选）：
  - `artifacts/<报告基名>/`：存放通过浏览器或桌面操控工具实测时留存的关键页面与异常现场截图（不影响 `qa-check.mjs` 扫描报告）

## 可选本机界面实测工具（按需在本机 Cursor/Codex 配置，不污染项目依赖）

- **Web 网页**：`@playwright/mcp`（控件树点测主流程）+ `chrome-devtools-mcp`（采集 Console/Network 报错）；复杂视觉/Canvas 界面可选 `Midscene.js`
- **Windows 桌面**：`Windows-MCP`（UI Automation 控件树精准操作）；自绘/无控件树界面可选 `UI-TARS` 纯视觉 Computer Use

## 缺陷分级说明

- `P0`（阻断）：崩溃、白屏、构建失败、主流程不可用或数据丢失，**必须修复后才能交付**（结论必须为 `暂不建议交付`）。
- `P1`（严重）：边界异常、状态错乱或重要回归缺陷，**原则上应修复**（不得标记为 `建议交付`）。
- `P2`（建议）：文案、样式或非阻断改进建议，**可按需排期或经用户确认后顺手修复**。

## 校验命令

```bash
node .dev-coach/scripts/qa-check.mjs
```
（注：`qa-check.mjs` 自动识别最新 `YYYY-MM-DD-release-test[-N].md` 报告，自动忽略 `*-defects*.md` 缺陷单文件。）
