---
name: dc-init
description: 首次环境体检、白话初始化配置与旧项目 AGENTS.md 盘查重塑技能。当用户输入 /dc-init、$dc-init，或在刚部署完开发助手、或已有项目重跑初始化配置托管模式、项目形态、指令风格（拼音/英文/双套并行）与重塑两层 AGENTS.md 时触发。
---

# dc-init：首次环境体检与白话初始化配置

> 定位：在用户把开发助手部署到项目后，通过统一入口 `/dc-init`（Codex 务必使用 `$dc-init`）完成一次**看得懂的一键体检 + 白话配置 + 指令风格选定 +（已有项目）全盘盘查重塑 `AGENTS.md` + 自然开工**，无需记忆任何底层参数或手动改配置文件。

> **反跳过红线**：**严禁因为项目已存在 `AGENTS.md` 或 `.dev-coach/config.json` 已标记 `initialized: true` 而跳过本技能！** 只要用户输入 `/dc-init`（Codex 务必使用 `$dc-init`，而非 Codex 内置 `/init`），就必须完整走完体检、配置复核，并对已有项目执行全盘盘查与 `AGENTS.md` 重塑确认（尤其是 `AGENTS.md` 顶部尚未升级为 `<!-- project-rules:start -->` 两层结构时）。

## 执行步骤

### 第 1 步：一键环境与多端嵌套能力体检（严禁脑补）

1. 真实运行以下检查命令（若尚未配置 `.dev-coach/config.json`，`get-config` 可能返回未初始化状态，属于正常现象）：
   ```bash
   node .dev-coach/scripts/doctor.mjs --json
   node .dev-coach/scripts/progress.mjs get-config --json
   ```
2. 根据真实输出，同时检查 `AGENTS.md` 是否已包含 `<!-- project-rules:start -->` 两层结构，用 **3~5 句通俗大白话**（加清晰状态图标）向用户汇报体检卡片：
   - **基础环境**：Node.js（>=18）与 Git 是否就绪、当前仓库状态。
   - **项目类型与当前模式**：全新项目（`new`）还是已有代码项目（`existing`），以及当前已安装的 AI 工具适配端（`仅 Codex` / `仅 Cursor` / `Cursor + Codex 双端`，若存在当前未使用的端目录，提示可在下一步一键清理）、当前托管方式（`managed` 完整接入 / `stealth` 本机隐身）与当前指令风格（默认 `both` 双套并行）。
   - **`AGENTS.md` 结构状态**：若已有项目缺少 `<!-- project-rules:start -->` 标记区块，明确提示“当前 `AGENTS.md` 尚未重塑为两层结构，本轮将全盘盘查并出重塑草案”（若已有则提示可按需复查）。
   - **套件与分身完整性**：规则、技能、命令、工具脚本及 4 个子分身角色（`coach-manager`、`coach-explorer`、`coach-worker`、`coach-verifier`）是否齐备。
   - **多端协作嵌套就绪度**：
     - **Codex**：检查 `.codex/config.toml` 是否已启用 `multi_agent_v2 = true`、`max_depth >= 2`、`max_concurrent_threads_per_session >= 6` 及 `[agents.coach-manager]`。若尚未升级，用人话提示：“当前 Codex 还没打开两层分身协作，稍后确认后我可以帮你一键安全升级配置，不会动你原有的其他设置。”
     - **Cursor**：说明 Cursor 桌面端原生支持 `coach-manager` 一层嵌套协作；若在命令行版（Cursor CLI）运行，会自动静默切为波次扁平推进，不卡顿不报错。
3. 若 `doctor.mjs` 报告套件文件缺失或异常，先给出明确修复方式（如运行 `node .dev-coach/scripts/update.mjs --force` 或重新运行 `bootstrap.mjs`）并在修复后再继续。

---

### 第 2 步：白话初始配置（带 `(推荐)` 选项，一次讲清）

向用户一次性抛出精简清晰的选择题（若某项在接续接管或已有配置中已明确，可标出当前值让用户一键确认“全按推荐的来”）：

1. **项目叫什么名字？**
   - 默认取当前目录名或 `.dev-coach/state.json` 里的 `projectName`（直接回车或说“按默认的”即可）。
2. **你平时主要用哪款 AI 编程工具？（只保留所需配置，自动清理不需要的一端）**
   - *(根据当前宿主给出默认推荐：在 Codex 中把 A 设为 `codex (推荐)`；在 Cursor 中把 B 设为 `cursor (推荐)`)*
   - A. **`codex`（仅 Codex）**：只保留/安装 `.codex/` 配置，自动清理不需要的 `.cursor/` 套件文件；
   - B. **`cursor`（仅 Cursor）**：只保留/安装 `.cursor/` 配置，自动清理不需要的 `.codex/` 套件文件；
   - C. **`cursor,codex`（两款都用）**：同时保留 Cursor 与 Codex 双端配置。
3. **这个项目属于哪种形态？（决定后续先给你看哪种原型）**
   - A. `(推荐)` **界面类项目（`ui`）**：网页、桌面界面或交互前端，后面会自动生成能在浏览器里直接点着看的页面原型。
   - B. **非界面类项目（`non-ui`）**：纯后端接口、命令行工具、数据处理或自动化脚本，后面会生成文字流程图与交互示例原型。
4. **开发助手怎么存放自己的配置？（托管模式）**
   - A. `(推荐)` **完整接入（`managed`）**：适合自己新建或自己维护的项目，规则直接写入项目文档（已有 `stealth` 隐身接管项目默认保留 `stealth`）。
   - B. **本机隐身模式（`stealth`）**：接手他人或团队仓库时推荐，助手文件只留在本机隐藏，不改动原 `.gitignore` 与原 `AGENTS.md`。
5. **后续日常快捷指令你想保留哪一套？（均统一以 `dc-` 开头）**
   - A. `(推荐)` **拼音顺口版（`pinyin`）**：只保留 `/dc-init`、`/dc-jiexufenxi`、`/dc-jiexukaifa`、`/dc-tongbu`、`/dc-ceshijiaofu`、`/dc-gengxin`（共 6 个，敲 `/dc-` 列表最清爽）。
   - B. **英文短词版（`en`）**：只保留 `/dc-init`、`/dc-analyze`、`/dc-takeover`、`/dc-sync`、`/dc-qa`、`/dc-update`（共 6 个，简短统一）。
   - C. **中英双套并行（`both`）**：同时保留拼音与英文两套（共 11 个，怎么敲都能补全）。
6. **写代码阶段要不要启用“里程碑分身管家（`coach-manager`）”与进度播报？**
   - A. `(推荐)` **开启里程碑管家 + 按波次播报（`wave`）**：需求/原型/架构/里程碑都在主对话里讨论清楚；确认开工后，由 `coach-manager` 统筹编码与测试，主对话保持清爽，每推进完一波只播报精简进度。
   - B. **开启管家，平时手动查进度（`manual`）**：推进期间尽量少打扰，想看进度时问我或打开本地看板查看。
   - C. **不开启分身管家 / 关闭自动播报（`off`）**：在主会话按波次顺序稳步推进，适合极简小改动。

*(若 `projectType === "existing"`（已有项目），附加一个明确确认项：)*
7. **是否盘查整个项目并重塑 `AGENTS.md` 为两层精简结构？（顶部项目自身规则最高优先 + 底部精简宪法路由，旧文件自动备份）**
   - A. `(推荐)` **全盘盘查并重塑 `AGENTS.md`**（先只读盘查并展示对比草案，你确认后再备份落盘；`stealth` 模式写入 `.dev-coach/AGENTS.dev-coach.md`）
   - B. **暂不改写现有 `AGENTS.md`**（仅更新配置与指令风格）

*(若所选适配端包含 `codex` 且体检发现 `.codex/config.toml` 尚未支持 `max_depth >= 2` / `coach-manager`，附加一个明确确认项：)*
8. **是否顺便帮您安全升级 `.codex/config.toml` 以支持两层分身协作？**
   - A. `(推荐)` **确认安全升级**（运行 `doctor.mjs --fix-codex`，保留您原有的其他自定义配置）
   - B. **暂不修改 `.codex/config.toml`**（后续推进开发时将自动按兼容方式执行）

---

### 第 3 步：持久化落盘与骨架同步

1. **写入 `.dev-coach/config.json` 并同步切换本地适配端与指令风格**：
   ```bash
   node .dev-coach/scripts/progress.mjs init-config \
     --mode <managed|stealth> \
     --category <ui|non-ui> \
     --agents <codex|cursor|cursor,codex> \
     --command-style <pinyin|en|both> \
     --manager <true|false> \
     --sync <wave|manual|off> \
     --project-name "<项目名称>" \
     --project-type <new|existing> \
     --json
   ```
   - `init-config` 会自动清理未选中的工具端（例如选 `codex` 时只保留 `.codex/` 并自动移除未改动的 `.cursor/` 套件文件，选 `cursor` 时只保留 `.cursor/` 并自动移除未改动的 `.codex/` 文件；用户本地改过的文件会安全保留），并按 `--command-style` 即时更新剩余端的命令与技能目录。
   - 以后无论何时想换工具或指令风格，都可以离线重跑 `/dc-init`（或 `$dc-init`），或直接执行 `node .dev-coach/scripts/command-style.mjs --set <pinyin|en|both>` 无损互切。
2. **按需补齐新增适配端、托管模式与 Codex 配置**：
   - 若上一步返回的 `adapterSync.needsAdapterSync === true`（例如原来只装了单端，这次改成了双端或切换到另一端），先执行一次同步补齐缺失端的套件文件：
     ```bash
     node .dev-coach/scripts/update.mjs apply --agents <codex|cursor|cursor,codex> --force --json
     ```
   - 若用户切换了 `managed` ↔ `stealth` 且项目已接入 `continue.mjs`（存在 `.dev-coach/continue-state.json`），执行：
     ```bash
     node .dev-coach/scripts/continue.mjs mode --target . --set <managed|stealth>
     ```
   - **仅当所选端包含 `codex` 且用户明确同意后**，若 `.codex/config.toml` 需要升级，执行：
     ```bash
     node .dev-coach/scripts/doctor.mjs --fix-codex
     ```
     （严禁未经用户确认覆盖已有自定义 `.codex/config.toml`。）
3. **同步项目总览 `specs/project.md` 与 `AGENTS.md` 项目自身规则（新项目生成 / 旧项目全盘盘查并重塑）**：
   - 更新 `specs/project.md` 中的**项目名称**与**项目形态**（`界面类` / `非界面类`），严禁修改任何业务源码。
   - 根据 `projectType` 处理两层 `AGENTS.md`（上层 `<!-- project-rules:start -->` 项目自身规则最高优先 + 下层精简 `dev-coach` / `qa-coach` 宪法与路由）：
     - **分支 A：`projectType === "new"`（全新项目）**：
       - 检查 `AGENTS.md` 是否已包含 `<!-- project-rules:start -->` ... `<!-- project-rules:end -->` 区块；若缺失则按 `kit/rules/project-rules-template.md` 结构补齐到 `AGENTS.md` 顶部，填入已确认的项目名称、形态与初始红线（待首轮需求与架构确认后再自动回填锁定技术栈、启动/测试命令与核心目录）。
     - **分支 B：`projectType === "existing"`（接手旧项目 — 全盘盘查并重塑整个 `AGENTS.md`）**：
       1. **全盘只读盘查（严禁拍脑袋）**：真实运行以下只读盘查命令，并查看现有 `AGENTS.md`（如有）、依赖清单（`package.json`、`pyproject.toml`、`requirements*`、`go.mod`、`Cargo.toml` 等）与核心入口/配置文件：
          ```bash
          node .dev-coach/scripts/continue.mjs analyze --target . --json
          node .dev-coach/scripts/doc-sync.mjs scan-legacy --json
          ```
          完整摸清**现有真实技术栈（必须直接沿用，严禁套用黄金栈重新锁定）**、唯一启动/构建/测试命令、核心源码目录、原有权威业务文档（路径指针）以及环境/数据/安全红线。
       2. **按两层标准起草重塑版 `AGENTS.md` 草案**：
          - 上层 `<!-- project-rules:start -->` ... `<!-- project-rules:end -->`（控制在 ~15~25 行高信号内容）：① **项目定位与绝对红线**（保留原 `AGENTS.md` 有效业务约束 + 补齐盘查出的环境/数据/只读文档红线）；② **项目技术栈与唯一运行 / 验证入口**（沿用现有真实技术栈与真实命令）；③ **核心目录与权威文档路由**（`specs/` 与原有权威文档仅留路径指针，长篇细节不塞进 `AGENTS.md`）；④ **本项目避坑约定**（≤8 条，每条 1 句话）。
          - 下层保留 `<!-- dev-coach:start -->` ... `<!-- dev-coach:end -->` 与 `<!-- qa-coach:start -->` ... `<!-- qa-coach:end -->` 精简宪法与路由区块。
       3. **白话展示重塑对比，经用户确认后备份并落盘**：
          - 向用户汇报：**保留了哪些原有规则、新盘查补齐了哪些项目规则、精简或移出了哪些过时/冗余长文**；
          - **`managed` 模式**：先将旧 `AGENTS.md` 备份至 `.dev-coach/backups/AGENTS.md.before-reshape.<时间戳>.bak`（严禁丢失历史），经用户确认后写入重塑后的完整 `AGENTS.md`，并同步更新 `specs/project.md` 中的真实技术栈与启动/测试命令；
          - **`stealth` 隐身模式**：严禁改动原项目根目录已跟踪的 `AGENTS.md`，改为将重塑后的项目自身规则区块 + 精简守则写入 `.dev-coach/AGENTS.dev-coach.md`（若用户明确希望改写根目录 `AGENTS.md`，先引导运行 `continue.mjs mode --target . --set managed` 再执行）。
4. **复核体检**：再次运行 `node .dev-coach/scripts/doctor.mjs --json` 确认配置落地、`AGENTS.md` 标记区块及所选指令风格检查全部通过。

---

### 第 4 步：自然衔接开工与实时看板提示

向用户输出一段简洁的完成提示（附带已生效的 `dc-` 指令速查、阶段标记与实时看板提示）：

- 提示可选可视化看板：运行 `node .dev-coach/scripts/board.mjs` 即可在浏览器打开自动每 2 秒刷新一次的实时进度面板（`http://127.0.0.1:4173`）。
- 根据 `projectType` 自然过渡到下一技能（不让用户自己找命令）：
  - **`projectType === "new"`（全新项目）**：
    > 📍 **当前阶段**：初始化完成 → 即将进入 **1/6 需求讨论**  
    > 👉 **下一步**：直接告诉我你想做什么产品或功能，我用最多 3 个小问题帮你把想法理清楚！  
    *(随即按 `01-grill-beginner` 展开首轮追问。)*
  - **`projectType === "existing"`（已有项目）**：
    > 📍 **当前阶段**：初始化完成 → 即将进入 **已有项目只读摸底**  
    > 👉 **下一步**：我先花十几秒只读看懂你现有的代码结构和启动方式，再一起定下一步改动计划。  
    *(随即按 `05-understand-first` 执行只读摸底。)*
