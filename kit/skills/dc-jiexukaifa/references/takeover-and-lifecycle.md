# dc-jiexukaifa 接管参数、交底报告核对与生命周期命令

> 本文件供 `dc-jiexukaifa` / `dc-takeover` 在执行参数组装、输出《接盘交底报告》或切换托管模式/脱壳时按需读取。

---

## 1. `continue.mjs takeover` 参数细则

- `--source "<仓库地址或本地目录>"`：沿用第 1 阶段（`/dc-jiexufenxi` / `/dc-analyze`）的地址/目录。
- `--target "<目标目录>"`：
  - 远程仓库未指定 `--target` 时，可传 `--base-dir "<父目录>"`，默认拉取至 `<baseDir>/<repoName>`。
  - 本机老项目省略 `--target` 即安全就地接管（兼容无 Git、0 提交空仓库、脏工作区与已跟踪 `AGENTS.md` 目录）。
- `--direction "<已讨论方向>"`：填入第 1 阶段对齐的接续方向。
- `--mode stealth`：默认隐身托管（仅用户明确要求写入团队仓库时才传 `--mode managed`）。
- `--skip-probe`：目标环境需要跳过慢速基线试跑时附加，并向用户如实说明原因。

---

## 2. 《接盘交底报告》核对清单（`.dev-coach/reports/takeover-report.md`）

呈现白话交底报告时确保覆盖以下 6 项：
1. **项目用途与目录概览**：做什么、核心文件位置、已接入路径。
2. **启动 / 构建 / 测试方式**：原版运行与验证命令。
3. **环境缺口与原版基线试跑状态**：自动探测结果（通过 / 失败 / 已跳过常驻命令及原因）与缺少的工具/依赖；若有缺口引导运行 §4 `env-wizard`。
4. **存量文档、准文档真相源、Git 历史动机与陈旧预警**：汇报 `legacyDocs`（数量与分布、死路径与失效命令预警）、`truthSources` 与 `gitHistory` 近期提交/高频模块设计动机（可顺手沉淀至 `specs/adr.md` 与 `specs/glossary.md`），并说明原 `README.md`/`docs/` 默认只读未改；引导用户按需用 `/dc-tongbu` / `/dc-sync` 按 **1A/2A/3A** 原则转化 `specs/current/`。
5. **原项目已有问题 vs 后续接续改动**：清晰划清责任边界。
6. **底片快照、独立分支与隐身状态**：确认 `devcoach-orig-snapshot` 标签、`devcoach/continue-*` 分支与 `stealth` 零污染状态。

---

## 3. 接管后生命周期命令（`mode` / `clean-check` / `shell-off`）

1. **切换托管模式（隐身 ↔ 完整纳管）**：
   ```bash
   # 切换为完整纳管模式（将规则写入项目根目录 AGENTS.md 标记区块，解除隐身排除；后续可配合 /dc-init 一站式重塑）
   node .dev-coach/scripts/continue.mjs mode --target . --set managed

   # 切回本机隐身托管模式（恢复原 AGENTS.md，规则退回 .dev-coach/AGENTS.dev-coach.md 并启用 .git/info/exclude）
   node .dev-coach/scripts/continue.mjs mode --target . --set stealth
   ```
2. **交差零污染检查**：
   ```bash
   node .dev-coach/scripts/continue.mjs clean-check --target .
   ```
   存在任何残留返回非 `0` 并列出清单；零污染退出 `0`。
3. **一键脱壳清理**：
   ```bash
   node .dev-coach/scripts/continue.mjs shell-off --target . [--archive-dir "<外部归档目录>"]
   ```
   将 `.dev-coach/`、`specs/`、`qa/` 等资产归档到外部目录后清理外壳、恢复原 `AGENTS.md` 与 `.git/info/exclude`，并自动复验 `clean-check`。

---

## 4. 交互式环境与密钥补齐向导（`env-wizard` + `<REDACTED>`）

当分析或基线试跑发现运行环境、依赖或 `.env` 配置缺口时，运行只读向导：
```bash
node .dev-coach/scripts/continue.mjs env-wizard --target . --json
```
按返回 `steps` 分步和用户确认推进：
1. **`runtime`**：若缺 `node`/`python`/`go`/`cargo`，引导安装并提供校验命令；
2. **`gitignore`**：先确认将 `.env` 写入 `.gitignore`（在 `stealth` 模式下可先征求用户明确确认，防止真实密钥误提交）；
3. **`env`**：引导基于 `.env.example` 创建或补全缺失/占位变量；所有敏感凭据值统一以 **`<REDACTED>`** 脱敏展示，**严禁在对话、日志或报告中读取并回显 `.env` 真实值**；
4. **`dependency`**：征得确认后执行 `npm install` / `pip install` 等命令；
5. **`verify`**：运行项目自带测试或构建命令确认基线跑通后再进入编码。
