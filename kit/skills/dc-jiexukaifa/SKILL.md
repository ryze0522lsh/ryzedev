---
name: dc-jiexukaifa
description: 接续开发第 2 阶段接管转化技能。当用户输入 /dc-jiexukaifa、$dc-jiexukaifa、/dc-takeover、$dc-takeover，或在分析阶段确定接续方向后要求拉取/接管仓库、生成可用规格与《接盘交底报告》、切换隐身/纳管模式、执行零污染检查或脱壳清理时触发。
---

# dc-jiexukaifa：接续开发第 2 阶段（接管转化与开始开发）

> 定位：在 `/dc-jiexufenxi`（`/dc-analyze`）对齐方向后，完成代码拉取/就地接管、原始快照、独立工作分支、本机隐身托管、安全基线试跑、`specs/` 转化与白话《接盘交底报告》输出（入口：`/dc-jiexukaifa` / `/dc-takeover`，Codex 用 `$dc-jiexukaifa` / `$dc-takeover`）。

## 5 条不可违背的红线

1. **必须从套件源目录执行 `takeover`**：调用本地 `dev-coach-kit` 源仓库或外部临时目录的 `kit/tools/continue.mjs`；**严禁**把 `.dev-coach-tmp` 放进无 Git 目标目录内，用完立即删除临时目录。
2. **默认本机隐身托管（`--mode stealth`）**：通过 `.git/info/exclude` 隐藏助手产物，绝不改原 `.gitignore` 与已跟踪 `AGENTS.md`（守则写入 `.dev-coach/AGENTS.dev-coach.md`），保持 `git status` 干净。
3. **原始底片快照 + 独立工作分支**：打 `devcoach-orig-snapshot` 标签并切入 `devcoach/continue-*` 分支，不碰原主干与脏文件。
4. **先《接盘交底报告》与 `specs/` 门禁，再改业务码**：未通过 `brief.md` → `prototype.md` → `architecture.md` → `milestone.md` 门禁前严禁编码。
5. **交差零污染可验证**：支持 `continue.mjs mode`、`clean-check` 与 `shell-off` 随时校验或脱壳归还。

## 执行流程（参数与报告清单见 `references/takeover-and-lifecycle.md`）

### 第 1 步：执行 `continue.mjs takeover`
按 `references/takeover-and-lifecycle.md` §1 确认 `--source` / `--target` / `--base-dir` / `--direction` / `--mode stealth` 参数后运行：
```bash
node "<dev-coach-kit源目录或外部临时目录>/kit/tools/continue.mjs" takeover --source "<仓库地址或本地目录>" [--target "<目录>"] [--base-dir "<父目录>"] [--direction "<方向>"] --mode stealth --agents cursor,codex --json
```

### 第 2 步：体检、规格校验与偏好配置
进入目标目录执行：
```bash
node .dev-coach/scripts/doctor.mjs --json
node .dev-coach/scripts/spec-check.mjs
```
- **环境缺口交互式修复向导（`env-wizard`）**：若 `takeover` 报告提示环境缺口或 `baselineProbe.status === "blocked_env_gap"`，先运行 `node .dev-coach/scripts/continue.mjs env-wizard --target . --json`，按 `references/takeover-and-lifecycle.md` §4 逐项确认修复（凭据统一 `<REDACTED>` 脱敏）。

- **与 `/dc-init` 边界衔接**：若用户需要选定 `commandStyle`、裁剪 `--agents`、设置 `coach-manager`，或决定将接管仓库切为 `managed` 并执行极简 `README.md` / 两层 `AGENTS.md` / `legacy-archive.mjs` 一站式重塑，引导运行 `/dc-init`（`$dc-init`）完成配置与重塑。

### 第 3 步：呈现《接盘交底报告》与顺序门禁
1. 读取 `.dev-coach/reports/takeover-report.md`，按 `references/takeover-and-lifecycle.md` §2 清单向用户汇报白话**《接盘交底报告》**（覆盖用途/命令/基线试跑/`legacyDocs` 与 `truthSources` 预警/Git 历史设计动机/问题边界/快照与隐身状态）。
2. 展示 `specs/project.md`、`specs/current/baseline.md`、`specs/current/legacy-docs-index.md`、`specs/backlog.md` 与 `specs/active/<slug>/` 初始提案：
   - 若存量旧文档较多，先引导运行 `/dc-tongbu` 或 `/dc-sync`（Codex 用 `$dc-tongbu` / `$dc-sync`）按 **1A/2A/3A** 原则（3~8 份 `specs/current/<模块>.md` + 溯源表、只读原 `README.md`/`docs/`、纳入准文档真相源）补充转化。
   - 随后按 `02-spec-propose` 顺序逐关确认 `brief.md` → 按需 `prototype.md` → `architecture.md` → `milestone.md`，确认后运行 `node .dev-coach/scripts/spec-check.mjs <slug> --stage apply --require-approved --json` 放行至 `03-spec-apply`（收尾走 `04-spec-archive` 与 `/dc-ceshijiaofu` / `/dc-qa`）。

### 第 4 步：托管切换、零污染检查与一键脱壳
目标目录随时可调用 `node .dev-coach/scripts/continue.mjs mode --target . --set <managed|stealth>`、`clean-check --target .` 与 `shell-off --target .`（完整命令样例见 `references/takeover-and-lifecycle.md` §3）。

## 按需参考资料（`references/`）
- `takeover` 参数组装、《接盘交底报告》核对清单、`mode` / `clean-check` / `shell-off` 常用命令及 `env-wizard` 修复向导：见 `references/takeover-and-lifecycle.md`。
