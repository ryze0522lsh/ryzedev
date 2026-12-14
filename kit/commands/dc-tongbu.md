# /dc-tongbu — 文档真实性对账与存量文档核真转化

请立即进入**文档核真同步**模式，严格按照 `.cursor/skills/dc-tongbu/SKILL.md` 执行日常文档防漂移对账，或把已有项目的原始文档与准文档真相源核真转化为开发助手可用的 `specs/` 规格文档。

## 必须严守的红线
1. **真实调用扫描与校验脚本**：必须真实执行 `node .dev-coach/scripts/doc-sync.mjs check --json`（日常对账）或 `node .dev-coach/scripts/doc-sync.mjs scan-legacy --json`（存量盘点），禁止凭猜测汇报文档同步状态。
2. **严禁修改业务源码**：本模式只核对并更新 `specs/` 规格文档，绝不顺手修改任何业务代码或测试代码。
3. **以真实代码为准做三分类核真**：老文档与真实代码冲突时**永远以代码为准**；按业务模块拆分为 3~8 份 `specs/current/<模块>.md`，并把冲突与出处记录在 `specs/current/legacy-docs-index.md`，未实现规划绝不写进 `specs/current/`。
4. **默认只读不改原项目文档**：绝不擅自修改或删除原项目的 `README.md`、`docs/` 等原有文档（除非用户明确要求单独回写原文档）。
5. **同步后复检**：写入或更新完成后必须再次运行 `node .dev-coach/scripts/doc-sync.mjs check --json` 与 `node .dev-coach/scripts/spec-check.mjs` 确认无死路径与漂移。
