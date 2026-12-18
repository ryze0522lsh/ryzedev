---
name: dc-init
description: 首次一键环境体检、全自动探测配置、单卡默认方案预览与旧项目两档安全整理重塑技能。当用户输入 /dc-init、$dc-init，或部署后配置开发助手、重塑极简 README.md / 两层 AGENTS.md / specs/current/ 并安全归档旧资料时触发。
---

# dc-init：一键体检、默认方案单卡预览与规范重塑

> 定位：在项目部署开发助手后，通过统一入口 `/dc-init`（Codex 用 `$dc-init`）**先全自动静默探测一切，再只用 1 张默认方案预览确认卡让用户拍板 1~2 项关键决定**，确认后一口气完成配置持久化、端裁剪、规范重塑与安全归档，并给出清晰边界引导。

> **反跳过红线**：**严禁因为项目已存在 `AGENTS.md`、`README.md` 或 `.dev-coach/config.json` 已标记 `initialized: true` 而跳过本技能！** 只要用户输入 `/dc-init`（Codex 务必使用 `$dc-init`，而非 Codex 内置 `/init`），就必须完整走完体检、单卡预览确认与已有项目盘查。

## Phase 1：全自动静默探测（零拷问，严禁脑补）

1. **真实执行基础体检与配置读取**：
   ```bash
   node .dev-coach/scripts/doctor.mjs --json
   node .dev-coach/scripts/progress.mjs get-config --json
   ```
   若 `doctor.mjs` 报套件文件缺失或异常，先提示运行 `node .dev-coach/scripts/update.mjs --force` 或重跑部署并在修复后继续。
2. **静默推导出默认方案（不连环发问）**：
   - **宿主 / `--agents`**：按当前宿主运行环境 + `.cursor/` / `.codex/` + `state.json.adapters` 自动识别（Codex 选 `codex`、Cursor 选 `cursor`，仅双端主动在用时保留 `cursor,codex`）。
   - **项目类型与形态**：识别 `new` vs `existing`、依赖与源码特征识别 `ui` vs `non-ui`（含置信度）、读取真实技术栈与运行/测试脚本；**默认保持英文代码目录 `--layout-style en`**（`README.md`/`specs/` 用大白话标注中文含义，保留 `zh` CLI 兼容）。
   - **托管模式与指令风格**：检测 `.dev-coach/continue-state.json`、`git remote`、Git 已跟踪 `AGENTS.md` 与已有 `config.json.mode`（接续或原为 `stealth` 默认保留 `stealth`，否则默认 `managed`）；沿用既有 `config.json`/`state.json` 中的 `commandStyle`（`bootstrap.mjs` 部署默认值为 `both` 中英双套，共 11 个；若想精简可在预览卡切为 `pinyin` 推荐或 `en`，各 6 个），默认开启 `coach-manager` + `progressSync: "wave"`。
   - **Codex 嵌套就绪度**：读取 `codexNesting.nestingReady`，若选端含 `codex` 且尚未开启 `max_depth >= 2` / `[agents.coach-manager]`，记录待确认的 `--fix-codex`。
3. **已有项目立即跑完 3 项只读盘查（先查后出卡）**：
   ```bash
   node .dev-coach/scripts/continue.mjs analyze --source . --json
   node .dev-coach/scripts/doc-sync.mjs scan-legacy --json
   node .dev-coach/scripts/legacy-archive.mjs scan --json
   ```
   核实 `legacyDocs`、`conflictRules`、`pureDocDirs`、`retiredCandidates`、自动原位保护的 `protectedByReference`、`runtimeArtifactDirs`（`outputs/`/`.runtime/`/`dist/` 等），以及 `analyze` 返回的 `gitHistory`（历史设计动机）与 `envWizard`（环境/依赖/密钥缺口向导，敏感值统一 `<REDACTED>` 脱敏）。

## Phase 2：单张默认方案预览确认卡（1 张卡，仅 1~2 项真正拍板）

按 `references/preview-and-reshape-templates.md` §2 模板输出 **1 张**白话预览卡（`📍 当前阶段：一键环境体检与默认方案预览`），概括自动探测的默认方案，**只把真正需要人拍板的 1~2 项放在显眼位置**：
- **全新项目（`new`）**：① 确认 `ui` / `non-ui`（仅存在歧义时高亮）；② 如检测到团队 `git remote` 确认 `managed` vs `stealth`，或 Codex 需升级时确认 `--fix-codex`。
- **已有项目（`existing`）**：① 确认整理档位——`A. (推荐) 第 1 档：安全快整理（不搬动业务源码物理路径）` / `B. 第 2 档（可选）：渐进式目录重构` / `C. 仅保存配置，暂不整理原文档`（若 `retiredCandidates` 非空，列出路径请用户确认是否 `--include-retired`）；② 如需确认托管模式或 `--fix-codex`，合并为第 2 项。
- **其余默认项统一折叠**：在卡片末尾附带 1 行提示——`其余默认项如需微调，回复时顺带提一句即可（如改双端 cursor,codex / 精简为拼音 pinyin 或英文指令 en / 关管家 / 改名）；否则直接回复“按默认开始”或“确认”`。

## Phase 3：持久化落盘与安全执行

用户一句确认后执行（各档位命令与 ~30 行 `README.md` 模板详阅 `references/preview-and-reshape-templates.md` §3–4）：
1. **持久化配置并同步裁剪多余端与指令风格**：
   ```bash
   node .dev-coach/scripts/progress.mjs init-config \
     --mode <managed|stealth> --category <ui|non-ui> --layout-style en \
     --agents <codex|cursor|cursor,codex> --command-style <pinyin|en|both> \
     --manager <true|false> --sync <wave|manual|off> \
     --project-name "<项目名称>" --project-type <new|existing> --json
   ```
   按需补齐：`adapterSync.needsAdapterSync === true` 时运行 `node .dev-coach/scripts/update.mjs apply --agents <adapters> --force --json`；切换 `managed`/`stealth` 且存在 `continue-state.json` 时运行 `node .dev-coach/scripts/continue.mjs mode --target . --set <managed|stealth>`；**仅在用户明确同意后**运行 `node .dev-coach/scripts/doctor.mjs --fix-codex`。日后随时可用 `command-style.mjs --set <pinyin|en|both>` 无损互切。
2. **按类型与档位落地规范结构**：
   - **新项目 `managed`**：初始化标准英文代码骨架（`src/`+`scripts/` 或 `apps/`+`packages/`+`scripts/`）、顶部 `<!-- project-rules:start -->` 区块与 ~30 行 `README.md`，并按需初始化 `specs/glossary.md`、`specs/adr.md` 与 `qa/verify-<app>.md`（模板见 `references/preview-and-reshape-templates.md` §5）。
   - **已有项目第 1 档（推荐）**：`checkpoint.mjs save` → 若 `envWizard.needed === true` 按 `references/preview-and-reshape-templates.md` §3.5 分步引导 `.gitignore`/`.env`（`<REDACTED>` 脱敏）/依赖修复 → 结合 `gitHistory` 写入核真后的 `specs/project.md` + `specs/glossary.md` + `specs/adr.md` + 3~8 份 `specs/current/*.md` + `legacy-docs-index.md` + `qa/verify-<app>.md` → `legacy-archive.mjs archive --mode move` 收起无引用旧资料至 `.dev-coach/legacy-archive/` → 备份并重塑两层 `AGENTS.md` 与 ~30 行 `README.md` → 运行最小冒烟验证。
   - **已有项目第 2 档（可选）**：先完成第 1 档并补齐可重复冒烟/验收脚本，再按模块 `git mv` 逐个迁移、每迁必验 + `checkpoint.mjs save`（3 轮未过立即回滚）。
   - **已有项目 `stealth` 模式**：不动业务源码目录与原跟踪文件，运行 `legacy-archive.mjs archive --mode copy` 并写入 `.dev-coach/AGENTS.dev-coach.md` + `specs/current/` + `specs/glossary.md` + `specs/adr.md`（若需本地验证剧本可写入 `qa/verify-<app>.md`）。
3. **复核收尾**：运行 `node .dev-coach/scripts/doctor.mjs --json` 与 `node .dev-coach/scripts/doc-sync.mjs check --json` 确认全部通过。

## Phase 4：四项入口边界引导与自然开工

向用户展示精简完成卡（含实时看板 `node .dev-coach/scripts/board.mjs` 提示）与**四项入口边界速查**，并立即顺滑推进下一步：

| 入口 / 技能 | 核心定位与写权限边界 | 什么时候用它 |
| :--- | :--- | :--- |
| **`/dc-init`**（`$dc-init`） | 一键体检、单卡配置（`--agents`/`--command-style`/`mode`）与 `managed` 两档重塑（`README.md`、两层 `AGENTS.md`、`specs/current/`、`legacy-archive.mjs`） | 刚部署完成、想调整指令风格/工具端，或需要把混乱老项目一站式建档归档时 |
| **`05-understand-first`** | **严格只读**源码与 `doc-sync.mjs scan-legacy`，不搬动文件也不归档旧文档 | 自然打开已有项目直接想先摸底，暂不做目录重塑时 |
| **`/dc-jiexufenxi` → `/dc-jiexukaifa`**（`/dc-analyze` → `/dc-takeover`） | 接手外部 GitHub 仓库或独立老项目（第 1 阶段零写入；第 2 阶段拉取、快照标签 + 独立分支 + 默认 `stealth` + 《接盘交底报告》） | 外部仓库或陌生老项目需要零污染接盘与交底时 |
| **`/dc-tongbu`**（`/dc-sync`） | 日常防漂移对账与增量 1A/2A/3A 转化 `specs/current/`（**只改 `specs/`**，不改业务源码与原 `README.md`/`docs/`） | 日常改完代码核对文档同步，或把 `legacy-docs-index.md` 逐步转成 `specs/current/` 时 |

- **`new` 项目**：`📍 当前阶段：初始化完成 → 即将进入 1/6 需求讨论` → `👉 下一步`：直接描述你想做的产品/功能，按 `01-grill-beginner` 展开首轮追问。
- **`existing` 项目**：`📍 当前阶段：初始化与规范建档完成` → `👉 下一步`：直接提新需求/修问题即可；若仅保存配置未整理模块文档，可衔接 `05-understand-first` 或 `/dc-tongbu`（`/dc-sync`）。

## 按需参考资料（`references/`）
- 自动探测信号表、新/旧项目单张预览确认卡模板、第 1/2 档与 `stealth` 执行细节、环境修复向导（`env-wizard`）、`qa/verify-<app>.md` 模板及 ~30 行 `README.md` 模板：见 `references/preview-and-reshape-templates.md`。
