---
name: dc-init
description: 首次一键环境体检、全自动探测配置、单卡默认方案预览与旧项目两档安全整理重塑技能。当用户触发 dc-init 指令，或部署后配置开发助手、重塑极简 README.md / 两层 AGENTS.md / specs/current/ 并安全归档旧资料时触发。
---

# dc-init：一键体检、默认方案单卡预览与规范重塑

> 定位：在项目部署开发助手后，通过统一入口 `dc-init` **先全自动静默探测一切，再只用 1 张默认方案预览确认卡让用户拍板 1~2 项关键决定**，确认后一口气完成配置持久化、端裁剪、规范重塑与安全归档，并给出清晰边界引导。

> **反跳过红线**：**严禁因已有 `AGENTS.md`、`README.md` 或 `initialized: true` 而跳过本技能！** 触发 `dc-init`（区分宿主自带工程初始化）须走完体检、单卡预览与盘查。

## Phase 1：全自动静默探测（零拷问，严禁脑补）

0. **未接入兜底**：无 `.dev-coach/state.json` 时先跑 `dev-coach init --target . --agents <当前宿主>` 轻量接入，再继续。
1. **体检与配置**：跑 `node .dev-coach/scripts/doctor.mjs --json` 与 `node .dev-coach/scripts/progress.mjs get-config --json`；异常时提示 `dev-coach update` 或重跑部署。
2. **静默推导默认方案**（判定信号见 `references/preview-and-reshape-templates.md` §1）：
   - **宿主 / `--agents`**：按当前运行宿主上下文与 `.dev-coach/state.json.adapters` 自动识别（单一宿主默认仅保留当前端）。
   - **类型与形态**：识别 `new`/`existing`、`ui`/`non-ui`、真实技术栈与运行/测试命令；**默认保持英文代码目录 `--layout-style en`**。
   - **托管与指令风格**：接续或原为 `stealth` 默认保留 `stealth`，否则默认 `managed`；沿用既有 `commandStyle`（部署默认 `both`，可建议精简为 `pinyin` `(推荐)` 或 `en`），默认开启 `coach-manager` + `progressSync: "wave"`。若宿主适配器需补齐嵌套配置，记录待确认提示（具体修复参数按宿主能力清单提示）。
3. **已有项目立即跑完 3 项只读盘查（先查后出卡）**：
   ```bash
   node .dev-coach/scripts/continue.mjs analyze --source . --json
   node .dev-coach/scripts/doc-sync.mjs scan-legacy --json
   node .dev-coach/scripts/legacy-archive.mjs scan --json
   ```
   核实 `legacyDocs`、`conflictRules`、`pureDocDirs`、`retiredCandidates`、自动保护的 `protectedByReference`、`runtimeArtifactDirs`（`outputs/`/`.runtime/`/`dist/` 等），以及 `gitHistory` 与 `envWizard`（敏感值统一 `<REDACTED>` 脱敏）。

## Phase 2：单张默认方案预览确认卡（1 张卡，仅 1~2 项真正拍板）

按 `references/preview-and-reshape-templates.md` §2 输出 **1 张**预览确认卡（`📍 当前阶段：一键环境体检与默认方案预览`），只突出 1~2 项拍板决定：
- **全新项目（`new`）**：① 确认 `ui`/`non-ui`（仅歧义时高亮）；② 若检测到团队 `git remote` 确认 `managed` vs `stealth`（或宿主需嵌套配置修复时确认）。
- **已有项目（`existing`）**：① 确认整理档位——`A. (推荐) 第 1 档：安全快整理（不动业务源码物理路径）` / `B. 第 2 档（可选）：渐进式目录重构` / `C. 仅保存配置，暂不整理原文档`（`retiredCandidates` 非空时请用户确认是否 `--include-retired`）；② 如需确认托管模式或宿主嵌套修复，合并为第 2 项。
- **其余默认项折叠**：末尾附 1 行微调提示，确认后即刻执行。

## Phase 3：持久化落盘与安全执行

用户确认后执行（各档位细则、~30 行 `README.md` 与 `qa/verify-<app>.md` 模板见 `references/preview-and-reshape-templates.md` §3–5）：
1. **持久化配置并同步裁剪多余端与指令风格**：
   ```bash
   node .dev-coach/scripts/progress.mjs init-config --mode <managed|stealth> --category <ui|non-ui> --scope-profile <personal|internal|production> --layout-style en --agents <已启用宿主列表> --command-style <pinyin|en|both> --manager <true|false> --sync <wave|manual|off> --project-name "<项目名称>" --project-type <new|existing> --json
   ```
   按需补齐：`adapterSync.needsAdapterSync === true` 时运行 `update.mjs apply --agents <adapters> --force --json`；切换托管模式且存在 `continue-state.json` 时运行 `continue.mjs mode --target . --set <managed|stealth>`；若宿主需嵌套配置修复且**用户已明确同意**，按宿主能力清单执行对应 `doctor.mjs` 修复参数。随时可用 `command-style.mjs --set <pinyin|en|both>` 无损互切。
2. **按类型与档位落地规范结构**：
   - **新项目 `managed`**：初始化英文代码骨架、顶部 `<!-- project-rules:start -->` 区块与 ~30 行 `README.md`，按需建 `specs/glossary.md`、`specs/adr.md` 与 `qa/verify-<app>.md`。
   - **已有项目第 1 档（推荐）**：`checkpoint.mjs save` → 若 `envWizard.needed === true` 按 `references/preview-and-reshape-templates.md` §3.5 引导 `.gitignore`/`.env`（`<REDACTED>` 脱敏）/依赖修复 → 结合 `gitHistory` 写入核真后的 `specs/project.md` + `specs/glossary.md` + `specs/adr.md` + 3~8 份 `specs/current/*.md` + `legacy-docs-index.md` + `qa/verify-<app>.md` → `legacy-archive.mjs archive --mode move` 收起无引用旧资料至 `.dev-coach/legacy-archive/` → 备份并重塑两层 `AGENTS.md` 与极简 `README.md` → 运行最小冒烟验证。
   - **已有项目第 2 档（可选）**：先完成第 1 档并补齐冒烟脚本，再按模块 `git mv` 逐个迁移、每迁必验 + `checkpoint.mjs save`（3 轮未过立即回滚）。
   - **已有项目 `stealth`**：不动业务源码与原跟踪文件，运行 `legacy-archive.mjs archive --mode copy` 并写入 `.dev-coach/AGENTS.dev-coach.md` + `specs/current/` + `specs/glossary.md` + `specs/adr.md`。
3. **复核收尾**：运行 `node .dev-coach/scripts/doctor.mjs --json` 与 `node .dev-coach/scripts/doc-sync.mjs check --json` 确认通过。

## Phase 4：四项入口边界引导与自然开工

展示精简完成卡（含总看板 `http://127.0.0.1:4174/` 与桌宠 `dev-coach pet` 提示）与**四项入口边界速查**，推进下一步：

| 入口 / 技能 | 核心定位与写权限边界 | 什么时候用它 |
| :--- | :--- | :--- |
| **`dc-init`** | 一键体检、单卡配置与 `managed` 两档重塑（`README.md`、两层 `AGENTS.md`、`specs/current/`、`legacy-archive.mjs`） | 刚部署完成、调指令风格/工具端，或老项目一站式建档归档时 |
| **`05-understand-first`** | **严格只读**源码与 `doc-sync.mjs scan-legacy`，不搬动文件也不归档旧文档 | 打开已有项目想先只读摸底，暂不做目录重塑时 |
| **`dc-jiexufenxi` → `dc-jiexukaifa`**（`dc-analyze` → `dc-takeover`） | 接手外部或独立老项目（第 1 阶段零写入；第 2 阶段快照 + 独立分支 + 默认 `stealth` + 《接盘交底报告》） | 外部仓库或陌生老项目需要零污染接盘与交底时 |
| **`dc-tongbu`**（`dc-sync`） | 日常防漂移对账与增量 1A/2A/3A 转化 `specs/current/`（**只改 `specs/`**，不改业务源码与原文档） | 日常改完代码核对文档同步，或逐步转化 `legacy-docs-index.md` 时 |

- **`new` 项目**：`📍 当前阶段：初始化完成 → 即将进入 1/6 需求讨论` → `👉 下一步`：直接描述产品/功能，按 `01-grill-beginner` 展开首轮追问。
- **`existing` 项目**：`📍 当前阶段：初始化与规范建档完成` → `👉 下一步`：直接提新需求/修问题；若暂未整理模块文档，可衔接 `05-understand-first` 或 `dc-tongbu`（`dc-sync`）。

## 按需参考资料（`references/`）
- 自动探测信号表、单张预览确认卡模板、第 1/2 档与 `stealth` 执行细节、`env-wizard`、`qa/verify-<app>.md` 及 ~30 行 `README.md` 模板：见 `references/preview-and-reshape-templates.md`。
