---
name: dc-jiexukaifa
description: 接续开发第 2 阶段接管转化技能。当用户输入 /dc-jiexukaifa、$dc-jiexukaifa、/dc-takeover、$dc-takeover，或在分析阶段确定接续方向后要求拉取/接管仓库、生成可用规格与《接盘交底报告》、切换隐身/纳管模式、执行零污染检查或脱壳清理时触发。
---

# dc-jiexukaifa：接续开发第 2 阶段（接管转化与开始开发）

> 定位：在用户通过第 1 阶段（`/dc-jiexufenxi` / `/dc-analyze`）确定接续方向后，安全完成代码拉取/本地接管、原始底片快照、独立工作分支、本机隐身托管、安全基线试跑、开发助手可用 `specs/` 转化与白话《接盘交底报告》输出，并守住“先确认门禁、再动手改码”与“交差零污染”底线（对应入口：`/dc-jiexukaifa` / `/dc-takeover`，Codex 用 `$dc-jiexukaifa` / `$dc-takeover`）。

## 5 条不可违背的红线

1. **必须从套件源目录执行 `takeover`**：`continue.mjs takeover` 需要读取套件仓库内的 `scripts/bootstrap.mjs`，因此执行 `takeover` 时必须调用本地 `dev-coach-kit` 源仓库（或外部临时克隆目录）下的 `kit/tools/continue.mjs`；**严禁**把 `.dev-coach-tmp` 放进无 Git 的目标目录内，以免初始化底片快照时扫入临时文件。完成后立即删除临时套件目录。
2. **默认本机隐身托管（`--mode stealth`）**：未明确要求纳管前，始终以 `stealth` 模式接管——通过 `.git/info/exclude` 隐藏助手产物，绝不修改原项目 `.gitignore`，绝不修改已跟踪的 `AGENTS.md`（守则写入 `.dev-coach/AGENTS.dev-coach.md`），保持 `git status` 干净。
3. **原始底片快照 + 独立工作分支**：自动打好 `devcoach-orig-snapshot` 标签并切换到 `devcoach/continue-*` 独立分支；绝不直接在原默认主干写业务代码，也不粗暴覆盖用户未提交的脏文件。
4. **先汇报《接盘交底报告》并走完 `specs/` 确认门禁，再改业务代码**：接管后必须先向用户展示白话《接盘交底报告》（区分原项目已有问题与后续接续改动）和 `specs/active/<slug>/` 确认流程；在完成 `brief.md` → 原型（`prototype.md`）→ 架构（`architecture.md`）→ 里程碑（`milestone.md`）对应门禁确认前，严禁编写业务实现代码。
5. **交差零污染可验证**：随时支持通过 `continue.mjs mode`、`clean-check`、`shell-off` 切换托管模式、检查零污染与一键脱壳清理。

---

## 执行流程

### 第 1 步：确定来源与目标路径，执行 `continue.mjs takeover`

1. **确认参数**：
   - `--source "<仓库地址或本地目录>"`：沿用第 1 阶段（`/dc-jiexufenxi` / `/dc-analyze`）分析的地址/目录，或用户本次新指定的 GitHub 地址/本机老项目目录。
   - `--target "<目标目录>"`：
     - 若用户指定了本地存放目录，传入 `--target "<目标目录>"`。
     - 若来源是远程仓库且用户**未指定**存放目录，省略 `--target`（可按需传 `--base-dir "<当前工作区父目录>"`），`continue.mjs` 会自动拉取到 `<baseDir>/<repoName>` 同名文件夹中。
     - 若来源是本机老项目目录且未指定 `--target`，省略 `--target` 即安全就地接管（兼容无 Git、0 提交空仓库、脏工作区及已跟踪 `AGENTS.md` 目录）。
   - `--direction "<已讨论方向>"`：填入第 1 阶段对齐的接续方向描述。
   - `--mode stealth`：默认隐身托管（仅当用户明确要求写入团队仓库时才用 `--mode managed`）。
2. **运行接管命令**：
   ```bash
   node "<dev-coach-kit源目录或外部临时目录>/kit/tools/continue.mjs" takeover --source "<仓库地址或本地目录>" [--target "<目录>"] [--base-dir "<父目录>"] [--direction "<方向>"] --mode stealth --agents cursor,codex --json
   ```
   - 如使用了外部临时克隆的套件目录，命令完成后立即清理该临时目录。
   - 如目标环境确实需要跳过慢速基线试跑，可附加 `--skip-probe` 并向用户如实说明原因。

### 第 2 步：体检与规格校验

进入接管后的目标目录 `targetDir`，依次运行本地零依赖校验（确认部署完整与规格合法）：
```bash
node .dev-coach/scripts/doctor.mjs --json
node .dev-coach/scripts/spec-check.mjs
```
*(若用户需要选定 `dc-` 指令风格、配置 `coach-manager`、进度同步方式或升级 `.codex/config.toml` 的 `max_depth = 2`，可随时提示运行 `/dc-init` / `$dc-init` 一键完成初始偏好设置。)*

### 第 3 步：呈现白话《接盘交底报告》与顺序确认门禁

1. 读取 `.dev-coach/reports/takeover-report.md`，结合 `takeover --json` 输出，用大白话向用户完整呈现**《接盘交底报告》**：
   - **项目用途与目录概览**：这个项目做什么、核心文件在哪里、已接入哪个目录。
   - **启动 / 构建 / 测试方式**：原版怎么跑起来、怎么验证。
   - **环境缺口与原版基线试跑状态**：自动探测结果（已通过 / 失败 / 已安全跳过常驻命令及原因），以及缺少的本地工具或依赖。
   - **存量文档、准文档真相源与陈旧文档预警**：结合 `takeover --json` / `takeover-report.md` 与 `specs/current/legacy-docs-index.md`，汇报扫描到的 `legacyDocs`（原项目 Markdown 文档数量及已核实/部分过时/严重过时分布、死路径与失效命令预警）和 `truthSources`（OpenAPI/Schema/`.env.example`/`docker-compose`/`Makefile`/依赖清单等），并说明原项目的 `README.md`、`docs/` 默认只读未改动。
   - **原项目已有问题 vs 后续接续改动**：清晰划清责任边界，绝不把原版历史问题混入本次改动。
   - **底片快照、独立分支与隐身状态**：告知已保存 `devcoach-orig-snapshot` 原始快照、当前所在 `devcoach/continue-*` 工作分支、原默认主干未被触碰，以及当前处于本机隐身托管模式（`git status` 干净、未改动 `.gitignore` 与已跟踪 `AGENTS.md`）。
2. **呈现 `specs/` 确认门禁并平滑衔接后续流程**：
   - 展示已生成的 `specs/project.md`、`specs/current/baseline.md`、`specs/current/legacy-docs-index.md`、`specs/backlog.md` 与 `specs/active/<slug>/` 初始文档摘要。
   - 若原项目存在较多旧文档或准文档真相源，引导用户可先基于 `specs/current/legacy-docs-index.md` 输入 `/dc-tongbu` 或 `/dc-sync`（Codex 用 `$dc-tongbu` / `$dc-sync`），严格按 **1A/2A/3A** 原则完成模块化核真转化（1A：按真实业务模块拆分为 3~8 份 `specs/current/<模块>.md` + `legacy-docs-index.md` 溯源冲突表；2A：默认对原 `README.md`/`docs/` 只读不改，代码优先于旧文档；3A：纳入 OpenAPI/Schema/`.env.example`/`docker-compose`/`Makefile`/依赖清单等准文档真相源）。
   - 用不超过 3 条白话确认点请用户确认 `brief.md` 边界；用户明确确认后，将 `specs/active/<slug>/brief.md` 更新为 `状态: 已确认`，并运行 `node .dev-coach/scripts/spec-check.mjs <slug> --stage brief --json`。
   - 随后严格按 **`02-spec-propose`** 顺序补全并逐关确认：
     1) **原型确认（按本次变更判定）**：`prototype.md`（仅界面变更附带可打开预览的 `prototype.html`，支持反复修改直到确认；纯数据库/数据入库/内部重构可在 `brief.md` 标 `原型需求: 免原型` 直接跳过本关）→ `spec-check.mjs <slug> --stage prototype --json`
     2) **架构确认**：`architecture.md`（白话架构方案与风险边界）→ `spec-check.mjs <slug> --stage architecture --json`
     3) **里程碑方案确认**：`milestone.md`（本里程碑解决的需求 + 开启的开发任务）+ `plan.md` + `changes.md` → 确认后运行：
        ```bash
        node .dev-coach/scripts/spec-check.mjs <slug> --stage apply --require-approved --json
        ```
   - 只有门禁校验通过后，才转入 `03-spec-apply`（由 `coach-manager` 或扁平波次推进开发），验收通过后按 `04-spec-archive` 归档，上线前可通过 `/dc-ceshijiaofu` 或 `/dc-qa`（Codex 用 `$dc-ceshijiaofu` 或 `$dc-qa`）做整体交付测试。

---

## 托管模式切换、零污染检查与一键脱壳（接管后常用命令）

接管完成后，在目标项目根目录内可随时直接调用 `.dev-coach/scripts/continue.mjs`：

1. **切换托管模式（隐身 ↔ 完整纳管）**：
   ```bash
   # 切换为完整纳管模式（将规则写入项目根目录 AGENTS.md 标记区块，解除隐身排除）
   node .dev-coach/scripts/continue.mjs mode --target . --set managed

   # 切回本机隐身托管模式（恢复原 AGENTS.md，规则退回 .dev-coach/AGENTS.dev-coach.md 并启用 .git/info/exclude）
   node .dev-coach/scripts/continue.mjs mode --target . --set stealth
   ```
2. **交差零污染检查**：
   ```bash
   node .dev-coach/scripts/continue.mjs clean-check --target .
   ```
   - 若存在任何助手文件残留、`AGENTS.md` 标记或 `.git/info/exclude` 隐身区块，会以非 `0` 退出码列出完整残留清单；零污染时退出码为 `0`。
3. **一键脱壳清理**：
   ```bash
   node .dev-coach/scripts/continue.mjs shell-off --target . [--archive-dir "<外部归档目录>"]
   ```
   - 将 `.dev-coach/`、`specs/`、`qa/` 等助手过程资产安全归档到外部目录后清理外壳、恢复原 `AGENTS.md`（或清除新建标记）与 `.git/info/exclude`，并自动执行一次 `clean-check` 确认零污染通过。
