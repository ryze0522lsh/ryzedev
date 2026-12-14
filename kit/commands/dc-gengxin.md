# /dc-gengxin — 检查并更新开发助手套件

请立即进入**套件更新**模式，严格按照 `.cursor/skills/dc-gengxin/SKILL.md` 执行检查与更新流程。

## 必须严守的红线
1. **真实调用更新脚本**：必须通过 `node .dev-coach/scripts/update.mjs`（检查用 `--check --json`，执行更新用 `--json`）真实连接 GitHub / 源仓库完成版本比对与同步，禁止凭猜测报告状态或手动拼改脚本。
2. **保护用户数据零覆盖**：严禁修改或覆盖用户的业务源码、`specs/` 文档（`project.md`、`current/`、`active/`、`archive/`）、`qa/reports/` 测试报告与缺陷单，以及用户自定义的 `.codex/config.toml`。
3. **严格保持既有托管模式与指令风格**：更新过程必须延续项目当前的 `stealth`（本机隐身托管）或 `managed`（完整纳管）模式以及用户已选的 `commandStyle`（`pinyin`/`en`/`both`）；隐身模式下严禁修改原仓库 `.gitignore` 与原项目 `AGENTS.md`，保持 `git status` 干净。
4. **更新后体检与白话汇报**：更新完成后必须确认 `node .dev-coach/scripts/doctor.mjs` 体检通过，并用大白话向用户清晰汇报版本变化、更新内容与影响范围。
