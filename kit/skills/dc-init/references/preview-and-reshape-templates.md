# dc-init 自动探测规则、预览确认卡与两档整理执行模板

> 本文件供 `dc-init` 在执行 Phase 1–3 时按需读取；所有细节无需在主对话一次性刷屏。

---

## 1. 全自动静默探测信号表（Phase 1）

| 探测项 | 自动识别信号 | 默认兜底策略 |
| :--- | :--- | :--- |
| **宿主 / `--agents`** | 读取当前运行宿主上下文、`.cursor/` 与 `.codex/` 是否存在、`.dev-coach/state.json.adapters` | 单一宿主运行默认只保留当前端（`codex` 或 `cursor`）；仅双端均已主动使用或用户主动要求时选 `cursor,codex` |
| **项目类型（`new` / `existing`）** | 读取 `.dev-coach/state.json.projectType` 及非套件根目录文件/依赖清单 | 无业务源码与依赖清单 → `new`；存在业务代码或配置 → `existing` |
| **项目形态（`ui` / `non-ui`）** | 检查 `package.json` / 源码是否含 `react`、`vue`、`next`、`vite`、`svelte`、`electron`、`tauri`、`tailwindcss` 或 `.html`/`.tsx`/`.jsx` | 有明显前端界面特征 → `ui`；纯后端/CLI/脚本/库 → `non-ui`（不确定时标记为待确认项） |
| **托管模式（`managed` / `stealth`）** | 检查 `.dev-coach/continue-state.json`、`config.json.mode`、`git remote`、Git 已跟踪且无 `dev-coach` 标记的 `AGENTS.md` | 已有 `continue-state.json` 或原 `mode: stealth` → 默认 `stealth`；团队远程仓库提示可按需选 `stealth`；个人新建/自维护仓库默认 `managed` |
| **技术栈与启动/测试命令** | 只读读取 `package.json`、`pyproject.toml`、`requirements*`、`go.mod`、`Cargo.toml`、`Makefile` 等 | **已有项目严格沿用现有真实技术栈**，绝不套用新项目黄金栈 |
| **代码目录与指令风格** | 默认 `--layout-style en`（代码目录保持英文标准名，`README.md`/`specs/` 用大白话标注中文含义；保留 `--layout-style zh` CLI 兼容） | 读取既有 `config.json.commandStyle` 或 `state.json.commandStyle`（`bootstrap.mjs` 部署默认为 `both` 中英双套共 11 个）；可在预览卡顺带切换为 `pinyin`（推荐，共 6 个）或 `en`（共 6 个） |
| **分身管家与进度同步** | 读取既有 `config.json.managerEnabled` / `progressSync` | 默认 `managerEnabled: true`、`progressSync: "wave"` |
| **Codex 嵌套就绪度** | 读取 `doctor.mjs --json` 输出的 `codexNesting.nestingReady` | 若选端含 `codex` 且 `!nestingReady`，将 `--fix-codex` 写入预览确认卡征求同意 |

### 指令风格参考（可随时通过 `command-style.mjs --set` 无损互切）

- **`pinyin`（推荐，共 6 个）**：`/dc-init`、`/dc-jiexufenxi`、`/dc-jiexukaifa`、`/dc-tongbu`、`/dc-ceshijiaofu`、`/dc-gengxin`
- **`en`（英文短词，共 6 个）**：`/dc-init`、`/dc-analyze`、`/dc-takeover`、`/dc-sync`、`/dc-qa`、`/dc-update`
- **`both`（中英双套并行，共 11 个）**：同时保留上述拼音与英文指令

---

## 2. 单张默认方案预览确认卡模板（Phase 2）

### 模板 A：全新项目（`projectType === "new"`）

```markdown
📍 当前阶段：一键环境体检与默认方案预览

我已自动完成环境与项目检查，默认按以下方案为你配置：
- **项目概览**：`<项目名称>`（全新项目）｜技术栈：<待首轮需求自动锁定>
- **AI 工具端**：`<codex | cursor>`（自动清理未用端配置）
- **托管与目录**：`managed`（规范写入项目）｜代码目录保持英文标准名（`src/` + `scripts/`）并在文档标注中文含义
- **快捷指令与管家**：`<both（中英双套共 11 个，部署默认）| pinyin（共 6 个）| en（共 6 个）>`｜开启 `coach-manager` 按波次汇报

只需要你拍板这 **1~2 件事**：
1. **项目整体形态**（如已明确可跳过，仅在存在歧义时高亮）：
   - A. `(推荐)` `<自动判断的 ui 或 non-ui>`
   - B. `<另一选项>`
2. **仅当满足以下情况时展示（最多 1 项）**：
   - [若检测到团队 Git remote] 托管模式保留 `managed`（写入团队仓库），还是切为 `stealth`（本机隐身不污染原仓库）？
   - [若选中 Codex 且需升级配置] 是否同意运行 `doctor.mjs --fix-codex` 无损开启 `.codex/config.toml` 两层分身协作？

其余默认项如需微调，回复时顺带提一句即可（如改双端 `cursor,codex` / 精简为拼音 `pinyin` 或英文指令 `en` / 关管家 / 改名）；否则直接回复“**按默认开始**”或“**确认**”。
```

### 模板 B：已有项目（`projectType === "existing"`）

> 必须先真实运行 `continue.mjs analyze --source . --json`、`doc-sync.mjs scan-legacy --json` 与 `legacy-archive.mjs scan --json`，把真实扫描统计填入确认卡。

```markdown
📍 当前阶段：一键环境体检与默认方案预览

我已只读盘查完整个仓库，当前环境与默认配置如下：
- **项目概览**：`<项目名称>`（已有项目，形态：`<ui|non-ui>`）｜真实技术栈：`<沿用的实际技术栈>`
- **启动 / 验证命令**：启动 `<真实命令>` ｜ 测试/冒烟 `<真实命令>`
- **盘查统计**：发现旧文档 `legacyDocs` `<N>` 份、冲突旧规则 `conflictRules` `<N>` 份、纯文档目录 `pureDocDirs` `<N>` 个；受代码活跃引用保护（`protectedByReference`）与运行产物目录（`runtimeArtifactDirs`：`outputs/`/`.runtime/`/`dist/` 等）将**原位保留不动**
- **AI 工具端与指令**：`<codex | cursor>` ｜ `<both / pinyin / en>` ｜ `coach-manager: wave` ｜ 托管模式：`<managed | stealth>`

只需要你拍板这 **1~2 件事**：
1. **已有项目整理档位（默认不动业务源码路径）**：
   - A. `(推荐)` **第 1 档：安全快整理**（先打 `checkpoint.mjs save` 检查点 → 生成约 30 行极简 `README.md` 与两层 `AGENTS.md` → 写入核真后的 `specs/project.md` + 3~8 份 `specs/current/*.md` + `legacy-docs-index.md` → 归档确认无引用的旧文档/冲突规则至 `.dev-coach/legacy-archive/` → 跑最小冒烟验证；`stealth` 模式自动降级为 `copy` 快照 + `.dev-coach/AGENTS.dev-coach.md`）
   - B. **第 2 档（可选）：渐进式目录重构**（先完成第 1 档并补齐可重复冒烟/验收脚本，再按模块逐个迁移至英文标准目录，每迁必验 + 检查点）
   - C. **仅保存配置，暂不整理原文档/目录**
   *(若 `retiredCandidates` 非空，在此列出具体路径，请用户确认 `--include-retired` 移入归档还是 `--skip` 保留)*
2. **仅当满足以下情况时展示（最多 1 项）**：
   - [若检测到团队 Git remote 或原为 `stealth`] 确认继续使用 `<managed|stealth>` 托管模式；
   - [若选中 Codex 且 `!nestingReady`] 是否同意运行 `doctor.mjs --fix-codex` 无损开启两层分身协作？

其余默认项如需微调，回复时顺带提一句即可（如改双端 `cursor,codex` / 精简为拼音 `pinyin` 或英文指令 `en` / 关管家 / 改名）；否则直接回复“**按默认开始**”或“**确认**”。
```

---

## 3. 执行细节与命令清单（Phase 3）

### 3.1 新项目（`projectType === "new"`）
- **`managed` 模式**：初始化英文标准代码骨架（单模块 `src/` + `scripts/` 或多模块 `apps/` + `packages/` + `scripts/`）；检查 `AGENTS.md` 顶部是否已有 `<!-- project-rules:start -->` ... `<!-- project-rules:end -->`（缺失则补齐 4 个精简小节：① 项目定位与绝对红线、② 技术栈与唯一运行/验证命令、③ 核心目录与权威文档路由、④ 本项目避坑约定 ≤8 条）；若根目录尚无 `README.md`，按第 4 节模板生成约 30 行极简总览。
- **`stealth` 模式**：不在根目录新建 `README.md` 或代码骨架目录。

### 3.2 已有项目 — 第 1 档：安全快整理（`managed` 模式，不搬动业务源码物理路径）
1. **打保护检查点**：
   ```bash
   node .dev-coach/scripts/checkpoint.mjs save "dc-init: 第1档安全快整理前保护点" --json
   ```
   *(若在 Codex `-s workspace-write` 沙箱下返回 `sandboxReadonlyGit: true`，说明 `.git/` 被沙箱挂载为只读：请改用 `-s danger-full-access` / 宿主 Git 执行存档，或附加 `--fallback-backup` 仅保留 `.dev-coach/backups/` 文件快照)*
2. **写入核真后的 `specs/` 真相与实操剧本**：更新 `specs/project.md`（真实技术栈、启动/测试命令及现有英文目录中文说明），按实际业务模块拆写 **3~8 份** `specs/current/01-<模块>.md` + `specs/current/legacy-docs-index.md`；结合 `git log` 设计动机与业务术语初始化/补充 `specs/glossary.md` 与 `specs/adr.md`，并按 §5 沉淀可复用的 `qa/verify-<app>.md`。
3. **安全归档确认无引用的旧文档与冲突规则**（活跃/动态引用目录由 `legacy-archive.mjs` 自动识别原位保留）：
   ```bash
   node .dev-coach/scripts/legacy-archive.mjs archive --mode move [--include-retired <已确认退役目录或文件列表>] [--skip <用户显式跳过路径>] --json
   ```
   核对返回 JSON 满足 `mode === "move"`、`downgradedFromRecommended !== true` 且 `zeroLeftoverDocDirs === true`（受代码活跃/动态引用保留的目录列入 `preservedDocDirs`，不误报为未清理残留）。
4. **备份并重塑两层 `AGENTS.md` 与 ~30 行极简 `README.md`**：
   - 若旧 `AGENTS.md` 存在，先备份至 `.dev-coach/backups/AGENTS.md.before-reshape.<时间戳>.bak`。
   - 写入上层 `<!-- project-rules:start -->` ... `<!-- project-rules:end -->`（15~25 行高信号内容：① 项目定位与绝对红线、② 沿用现有真实技术栈与唯一运行/验证命令、③ 现有目录中文说明、原位保护边界与权威文档指针、④ 本项目避坑约定 ≤8 条）+ 下层 `<!-- dev-coach:start/end -->` 与 `<!-- qa-coach:start/end -->`。
   - 按第 4 节模板生成约 30 行新版 `README.md`（严禁将已归档旧文档写成现行入口）。
5. **最小冒烟验证**：运行至少 1 条贴近主流程的最小冒烟或核心测试命令确认原项目正常，保存检查点。

### 3.3 已有项目 — 第 2 档（可选）：渐进式目录重构
1. **前置硬门槛**：必须先完成第 1 档，并为待迁移模块补齐可重复运行的冒烟/验收脚本且基线跑通；仓库外 systemd `.service` / cron 先备份至 `.dev-coach/backups/`。
2. **按模块逐个迁移**：每次仅迁移 **1 个模块**（优先 `git mv` 移入 `src/` + `scripts/` 或 `apps/` + `packages/` + `scripts/`，原位保留 `outputs/`、`.runtime/`、`.venv/` 与外部软链接），同步更新该模块的 `import`/相对路径/`sys.path`/配置/外部路径。
3. **每迁必验 + 检查点**：每迁完 1 个模块立刻跑可重复冒烟/验收脚本，通过后执行 `node .dev-coach/scripts/checkpoint.mjs save "渐进迁移模块: <模块名>"` 并同步更新 `README.md` 与 `specs/current/`；**3 轮修复仍未过立即回滚该模块到上一个检查点**（`checkpoint.mjs restore` + 外部备份还原）。

### 3.4 已有项目 — `stealth` 隐身模式安全降级
1. **严禁重命名原业务代码目录、严禁物理移走或修改 Git 已跟踪的原 `AGENTS.md` 与 `README.md`**，保持 `git status` 零污染。
2. 执行复制快照归档（自动写入 `.git/info/exclude` 排除 `.dev-coach/legacy-archive/`）：
   ```bash
   node .dev-coach/scripts/legacy-archive.mjs archive --mode copy [--include-retired <已确认退役目录或文件列表>] [--skip <跳过路径>] --json
   ```
3. 将重塑后的项目自身规则区块 + 精简守则写入 `.dev-coach/AGENTS.dev-coach.md`，并更新 `specs/project.md`、`specs/glossary.md`、`specs/adr.md`、3~8 份 `specs/current/<模块>.md` 与 `specs/current/legacy-docs-index.md`（若用户明确希望改为完整纳管，引导先执行 `node .dev-coach/scripts/continue.mjs mode --target . --set managed` 再重跑）。

### 3.5 交互式环境 / 依赖 / 密钥缺口修复向导（`env-wizard` + `<REDACTED>`）
当 `continue.mjs analyze` 提示 `envWizard.needed === true` 时，运行只读诊断并按序逐项确认修复：
```bash
node .dev-coach/scripts/continue.mjs env-wizard --target . --json
```
1. **运行环境**：若缺少 `node` / `python` / `go` / `cargo`，先给出安装指引与版本校验命令。
2. **`.gitignore` 护栏**：在生成或填写任何 `.env` 密钥前，先确认用户同意将 `.env` 加入 `.gitignore`。
3. **`.env` 模板对比与密钥脱敏**：列出缺失或占位变量（敏感项统一展示 `<REDACTED>`，**严禁在对话、日志或报告中读取/回显真实密钥值**，引导用户在本地 `.env` 自行填入）。
4. **依赖安装与冒烟验证**：征得用户确认后执行 `npm install` / `pip install` 等命令并跑 1 条冒烟校验。

---

## 4. 极简 `README.md` 结构模板（约 30 行）

```markdown
# <项目名称>

> **项目定位**：<一句话大白话说明这个项目做什么>

## 功能模块与标准目录结构

- **核心业务与脚本目录**：<保持英文标准目录名（如 `src/` 或 `apps/` + `packages/` + `scripts/`），并用大白话逐个标注中文含义，例如 `src/api/`（后端接口）、`scripts/`（日常运维脚本）>
- **原位保护边界（禁止随意移动/删除）**：运行产物与环境目录（如 `outputs/`、`.runtime/`、`dist/`、`.venv/`、`node_modules/`）、跨盘挂载软链接与根目录入口/依赖清单。
- **旧资料已统一清零归档**：历史旧文档、冲突旧规则与确认退役目录已全部收起至 `.dev-coach/legacy-archive/`（根目录 0 残留旧说明目录（受代码活跃引用的目录原位保留）；含 `manifest.json` 校验清单，支持运行 `node .dev-coach/scripts/legacy-archive.mjs restore` 一键原路径无损还原）。

## 常用启动与测试命令

- **启动 / 运行**：`<唯一真实启动命令>`
- **构建 / 测试**：`<唯一真实测试或冒烟命令>`

## 项目规范与报告导航

| 路径 | 用途说明 |
| :--- | :--- |
| `AGENTS.md` | 两层精简守则（顶部项目自身规则最高优先 + 底部 Dev/QA 通用红线与路由） |
| `specs/project.md` | 项目总览（形态、目录风格、技术栈、运行与验证基准命令） |
| `specs/current/` | 权威模块规格（3~8 份核心模块白话说明 + `legacy-docs-index.md` 旧资料溯源表） |
| `specs/active/` | 进行中的需求边界、原型、架构与里程碑方案 |
| `specs/archive/` | 已验收归档的历史变更提案 |
| `specs/backlog.md` | 待展开需求池 |
| `qa/verify-<app>.md` & `qa/reports/` | 本地实操自测剧本与交付整体测试报告、缺陷单 |
| `.dev-coach/legacy-archive/` | 历史旧文档/旧规则/退役目录本机归档（已自动排除出 Git，支持一键 `restore`） |
```

---

## 5. 项目级本地实操验证剧本（`qa/verify-<app>.md`）

在 `/dc-init` 完成项目配置与冒烟验证后（或 `/dc-ceshijiaofu` 首次点测后），按如下结构沉淀至 `qa/verify-<app>.md`（切勿放入 `qa/reports/`）：

```markdown
# 本地实操验证剧本（<应用名称>）

- 适用项目：`<app>`
- 关联真相：`specs/project.md`、`specs/current/`

## 1. 启动与就绪检查
- **环境前置**：确认 `.env` 变量已本地填写（文档内敏感值一律写 `<REDACTED>`）。
- **启动命令**：`<唯一真实启动命令>`
- **就绪判定**：`<本机地址/端口或健康检查输出>`

## 2. 核心点测步骤（3~5 步）
1. `<主链路操作与预期结果>`
2. `<边界/异常输入操作与预期结果>`
3. `<刷新/重启持久化检查>`

## 3. 自动校验与留证命令
- **离线校验（不依赖 `.venv` 或外部服务）**：`<如 node --test ... / python -m unittest ...>`
- **依赖 `.venv`/外部环境校验（若 `.venv` 缺失或外置须标明前置条件）**：`<如 ./dev check --plan --full / 集成测试命令>`
- `node .dev-coach/scripts/doc-sync.mjs check --json` & `node .dev-coach/scripts/qa-check.mjs`
- 截图/日志留证：`qa/reports/artifacts/<报告基名>/`
```
