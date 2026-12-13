# 交付测试报告目录（`qa/reports/`）

本目录用于存放通过 `/ceshijiaofu`（或 `$ceshijiaofu`）生成的历次交付整体测试报告。

## 命名规则

- 当天首次测试：`YYYY-MM-DD-release-test.md`
- 同日复测递增：`YYYY-MM-DD-release-test-2.md`、`YYYY-MM-DD-release-test-3.md`（不覆盖历史报告，方便前后对比）

## 缺陷分级说明

- `P0`（阻断）：崩溃、白屏、构建失败、主流程不可用或数据丢失，**必须修复后才能交付**。
- `P1`（严重）：边界异常、状态错乱或重要回归缺陷，**原则上应修复**。
- `P2`（建议）：文案、样式或非阻断改进建议，**可按需排期处理**。

## 校验命令

```bash
node .dev-coach/scripts/qa-check.mjs
```
