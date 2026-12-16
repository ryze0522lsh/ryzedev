---
name: dc-init
description: 首次环境体检、白话初始化配置与旧项目全盘盘查归档重塑技能。当用户输入 /dc-init、$dc-init，或在刚部署完开发助手、或已有项目重跑初始化配置托管模式、项目形态、指令风格（拼音/英文/双套并行）、重塑极简 README.md / 两层 AGENTS.md / specs/current/ 并安全归档旧文档与旧规则时触发。
---

# dc-init：首次环境体检、白话配置与规范目录一站式重塑

> 定位：在用户把开发助手部署到项目后，通过统一入口 `/dc-init`（Codex 务必使用 `$dc-init`）一次性完成**看得懂的一键体检 + 白话配置 +（已有项目）全盘盘查、1 张白话总结卡确认、生成新版极简 `README.md` 与两层 `AGENTS.md`、生成核真后的 `specs/project.md` 与 3~8 份 `specs/current/<模块>.md` + `legacy-docs-index.md`、打包收起旧文档/旧规则/确认退役目录到 `.dev-coach/legacy-archive/`、并验证原项目仍可正常运行**，无需记忆底层参数或手动改配置文件。日常开发后续防漂移则交给 `/dc-tongbu`（`/dc-sync`）。

> **反跳过红线**：**严禁因为项目已存在 `AGENTS.md`、`README.md` 或 `.dev-coach/config.json` 已标记 `initialized: true` 而跳过本技能！** 只要用户输入 `/dc-init`（Codex 务必使用 `$dc-init`，而非 Codex 内置 `/init`），就必须完整走完体检、配置复核，并对已有项目执行全盘盘查、规范重塑与安全归档确认（尤其是 `AGENTS.md` 顶部尚未升级为 `<!-- project-rules:start -->` 两层结构，或尚未整理统一 `README.md` 与 `specs/current/` 时）。

## 执行步骤

### 第 1 步：一键环境与多端嵌套能力体检（严禁脑补）

1. 真实运行以下检查命令（若尚未配置 `.dev-coach/config.json`，`get-config` 可能返回未初始化状态，属于正常现象）：
   ```bash
   node .dev-coach/scripts/doctor.mjs --json
   node .dev-coach/scripts/progress.mjs get-config --json
   ```
2. 根据真实输出，同时检查 `AGENTS.md` 是否已包含 `<!-- project-rules:start -->` 两层结构以及根目录 `README.md` 状态，用 **3~5 句通俗大白话**（加清晰状态图标）向用户汇报体检卡片：
   - **基础环境**：Node.js（>=18）与 Git 是否就绪、当前仓库状态。
   - **项目类型与当前模式**：全新项目（`new`）还是已有代码项目（`existing`），以及当前已安装的 AI 工具适配端（`仅 Codex` / `仅 Cursor` / `Cursor + Codex 双端`，若存在未选端目录，提示可在下一步自动裁剪清理）、当前托管方式（`managed` 完整接入 / `stealth` 本机隐身）与当前指令风格（默认 `both` 双套并行）。
   - **规范目录与 `AGENTS.md` 状态**：若已有项目缺少 `<!-- project-rules:start -->` 两层区块或尚未建立统一的 `README.md` / `specs/current/`，明确提示“本轮将全盘盘查并在 1 张白话总结卡确认后一站式重塑规范目录与安全归档旧资料”。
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
2. **你平时主要用哪款 AI 编程工具？（只保留所需配置，自动裁剪清理不需要的一端）**
   - *(根据当前宿主给出默认推荐：在 Codex 中把 A 设为 `codex (推荐)`；在 Cursor 中把 B 设为 `cursor (推荐)`)*
   - A. **`codex`（仅 Codex）**：只保留/安装 `.codex/` 配置，自动清理不需要的 `.cursor/` 套件文件；
   - B. **`cursor`（仅 Cursor）**：只保留/安装 `.cursor/` 配置，自动清理不需要的 `.codex/` 套件文件；
   - C. **`cursor,codex`（两款都用）**：同时保留 Cursor 与 Codex 双端配置。
3. **这个项目整体主要属于哪种形态？（仅作整仓默认参考；每次具体改功能时仍按当次改动决定出网页原型、文字原型或`免原型`跳过）**
   - A. `(推荐)` **界面类项目（`ui`）**：网页、桌面界面或交互前端，涉及界面改动时会生成能在浏览器里直接点按体验的页面原型（纯数据库/数据入库/脚本改动仍可标为`免原型`跳过）。
   - B. **非界面类项目（`non-ui`）**：纯后端接口、命令行工具、数据处理或自动化脚本，交互改动生成文字流程原型，纯数据/底层维护直接`免原型`跳过。
4. **开发助手怎么存放自己的配置？（托管模式）**
   - A. `(推荐)` **完整接入（`managed`）**：适合自己新建或自己维护的项目，规则直接写入项目文档，并支持按统一标准架构重整业务目录、彻底归档旧文档与重塑 `README.md`（已有 `stealth` 隐身接管项目默认保留 `stealth`）。
   - B. **本机隐身模式（`stealth`）**：接手他人或团队仓库时推荐，助手文件只留在本机隐藏，不动原仓库已跟踪文件与代码目录（旧资料自动降级为复制快照，保持 `git status` 零污染）。
5. **项目代码文件夹你想统一成英文命名还是中文命名？（`--layout-style`，`specs/` 与 `qa/` 在所有项目保持统一路径）**
   - A. `(推荐)` **英文标准结构（`en`）**：单模块项目用 `src/` + `scripts/`；多模块项目用 `apps/` + `packages/` + `scripts/`（搭配统一 `specs/` + `qa/`）
   - B. **中文直白结构（`zh`）**：单模块项目用 `源码/` + `脚本/`；多模块项目用 `应用/` + `公共库/` + `脚本/`（搭配统一 `specs/` + `qa/`）
   *(说明：`specs/`、`qa/`、`README.md`、`AGENTS.md` 与 `.dev-coach/legacy-archive/` 在所有项目始终保持固定统一路径，确保工具链与技能无缝识别。)*
6. **后续日常快捷指令你想保留哪一套？（均统一以 `dc-` 开头）**
   - A. `(推荐)` **拼音顺口版（`pinyin`）**：只保留 `/dc-init`、`/dc-jiexufenxi`、`/dc-jiexukaifa`、`/dc-tongbu`、`/dc-ceshijiaofu`、`/dc-gengxin`（共 6 个，敲 `/dc-` 列表最清爽）。
   - B. **英文短词版（`en`）**：只保留 `/dc-init`、`/dc-analyze`、`/dc-takeover`、`/dc-sync`、`/dc-qa`、`/dc-update`（共 6 个，简短统一）。
   - C. **中英双套并行（`both`）**：同时保留拼音与英文两套（共 11 个，怎么敲都能补全）。
7. **写代码阶段要不要启用“里程碑分身管家（`coach-manager`）”与进度播报？**
   - A. `(推荐)` **开启里程碑管家 + 按波次播报（`wave`）**：需求/原型/架构/里程碑都在主对话里讨论清楚；确认开工后，由 `coach-manager` 统筹编码与测试，主对话保持清爽，每推进完一波只播报精简进度。
   - B. **开启管家，平时手动查进度（`manual`）**：推进期间尽量少打扰，想看进度时问我或打开本地看板查看。
   - C. **不开启分身管家 / 关闭自动播报（`off`）**：在主会话按波次顺序稳步推进，适合极简小改动。

*(若 `projectType === "existing"`（已有项目），附加一个明确确认项；具体重构映射与归档清零清单在下一步由 AI 查清后出 1 张白话映射确认卡一键确认，不把技术分类题抛给新手：)*
8. **是否按所选标准架构一站式整理本项目（旧文档 0 残留清零归档 + 业务代码目录重组重构 + 全量测试验证）？**
   - A. `(推荐)` **按标准架构一站式重组与归档（出 1 张映射卡确认后执行）**（`managed` 模式：将旧文档核真合并进 `specs/current/`、迁走活跃脚本引用并 0 残留清零旧说明目录；同步按所选 `en`/`zh` 标准结构重组业务代码目录并更新 `import`/软链接/外部服务路径，改完跑全量测试，3 轮未过自动无损回滚；`stealth` 模式自动降级为复制快照并写入 `.dev-coach/AGENTS.dev-coach.md`）
   - B. **暂不整理原项目目录与文档**（仅更新配置、裁剪多余端与指令风格）

*(若所选适配端包含 `codex` 且体检发现 `.codex/config.toml` 尚未支持 `max_depth >= 2` / `coach-manager`，附加一个明确确认项：)*
9. **是否顺便帮您安全升级 `.codex/config.toml` 以支持两层分身协作？**
   - A. `(推荐)` **确认安全升级**（运行 `doctor.mjs --fix-codex`，保留您原有的其他自定义配置）
   - B. **暂不修改 `.codex/config.toml`**（后续推进开发时将自动按兼容方式执行）

---

### 第 3 步：持久化落盘、全盘盘查与统一标准架构一站式重塑

1. **写入 `.dev-coach/config.json` 并同步裁剪适配端与指令风格**：
   ```bash
   node .dev-coach/scripts/progress.mjs init-config \
     --mode <managed|stealth> \
     --category <ui|non-ui> \
     --layout-style <en|zh> \
     --agents <codex|cursor|cursor,codex> \
     --command-style <pinyin|en|both> \
     --manager <true|false> \
     --sync <wave|manual|off> \
     --project-name "<项目名称>" \
     --project-type <new|existing> \
     --json
   ```
   - `init-config` 会自动调用端裁剪逻辑清理未选中的工具端（例如选 `codex` 时只保留 `.codex/` 并自动移除未改动的 `.cursor/` 套件文件，选 `cursor` 时只保留 `.cursor/` 并自动移除未改动的 `.codex/` 文件；用户本地改过的文件会安全保留），并按 `--command-style` 即时更新剩余端的命令与技能目录，同时持久化 `layoutStyle`（`en` / `zh`）。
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
3. **同步 `specs/project.md`、标准目录骨架、根目录 `README.md`、`AGENTS.md` 与存量归档重构**：
   - 更新 `specs/project.md` 中的**项目名称**、**项目形态**（`界面类` / `非界面类`）与**目录风格**（`en` / `zh`），严禁在未确认重构映射卡前擅改任何业务源码。
   - **分支 A：`projectType === "new"`（全新项目）**：
     - 若为 **`managed` 模式**：按所选 `layoutStyle` 初始化标准代码骨架目录（`en` 创建 `src/` + `scripts/`；`zh` 创建 `源码/` + `脚本/`，均附最简占位说明或空目录），并检查 `AGENTS.md` 是否已包含 `<!-- project-rules:start -->` ... `<!-- project-rules:end -->` 区块（缺失则在顶部补齐 4 个精简小节：① 项目定位与绝对红线、② 技术栈与唯一运行/验证命令、③ 核心目录与权威文档路由、④ 本项目避坑约定 ≤8 条）；若根目录尚无 `README.md`，按下方**极简 `README.md` 结构模板**生成约 30 行的项目首屏总览。
     - 若为 **`stealth` 模式**：不在根目录新建 `README.md` 或代码骨架目录。
   - **分支 B：`projectType === "existing"`（接手旧项目 — 一站式标准架构重构与 0 残留归档）**：
     1. **全盘只读盘查（AI 替新手查清一切，严禁拍脑袋）**：真实运行以下只读命令，并读取现有 `AGENTS.md`、`README.md`（如有）、依赖清单（`package.json`、`pyproject.toml`、`requirements*`、`go.mod`、`Cargo.toml` 等）与核心入口/配置文件：
        ```bash
        node .dev-coach/scripts/continue.mjs analyze --source . --json
        node .dev-coach/scripts/doc-sync.mjs scan-legacy --json
        node .dev-coach/scripts/legacy-archive.mjs scan --json
        ```
        AI 必须逐项核实清楚：
        - **真实技术栈与全套运行/测试/冒烟命令**（必须直接沿用现有真实技术栈，严禁重新锁定黄金栈）；
        - **目标标准架构映射**（按所选 `en`/`zh` 与项目单/多模块形态决定：`en` 为单模块 `src/`+`scripts/` 或多模块 `apps/`+`packages/`+`scripts/`；`zh` 为单模块 `源码/`+`脚本/` 或多模块 `应用/`+`公共库/`+`脚本/`，找出所有待迁业务目录、入口与子目录内部引用：`import`、相对路径、`sys.path`、`PYTHONPATH`、配置文件、入口脚本、仓库内相对软链接及外部 systemd `.service` / cron）；
        - **原位保留边界（不搬动实体）**：大体积运行产物/环境目录（`outputs/`、`.runtime/`、`dist/`、`.venv/`、`node_modules/`）、真正在用的跨盘/系统挂载软链接（如指向 `/mnt/...` 或独立外挂目录的软链接）、以及必须放根目录的标准文件（如 `dev` 启动器、`requirements*.in/lock`、`package.json`、`.gitignore` 等）；
        - **旧文档引用的分类处置（做到根目录 0 残留旧说明目录）**：对 `legacy-archive.mjs scan` 检出的所有 `protectedByReference` 文件，逐一分辨引用方是“**仍在运行的活跃脚本/服务**（后续将把它的旧文档路径改指 `specs/current/` 或移除过时文档断言）”还是“**已退役的历史脚本/配置/临时任务**（后续连同它一起传入 `--include-retired` 彻底移入 `.dev-coach/legacy-archive/`）”。
     2. **向新手只展示 1 张“标准架构重构映射确认卡”，用户 1 句确认即执行**（不把技术细节选择题抛给新手）：
        - **业务代码目录重构映射**：清晰列出 `原目录 → 新标准目录`（如 `网站开发/ → apps/web/` 或 `应用/网站/`、`common/ → packages/common/` 或 `公共库/common/`、`联通功能开发/ → scripts/sync/` 或 `脚本/联通/` 等）；
        - **旧文档 0 残留归档计划**：说明将把几百份旧文档核真合并重命名为 3~8 份 `specs/current/*.md`，把活跃脚本里的旧文档引用改指向 `specs/current/`，把已退役的历史脚本/临时任务与全部旧说明目录/散落旧文档/冲突规则**彻底移入 `.dev-coach/legacy-archive/`，确保根目录 0 残留旧说明目录**（支持 `legacy-archive.mjs restore` 一键原路径无损还原）；
        - **同步修改的内部引用、软链接与外部服务清单**：概括列出将同步修正哪些入口脚本、相对软链接与外部 systemd/cron 路径；
        - **安全兜底承诺**：先打重构前 Git 全量检查点并备份外部服务文件，重组后跑全套测试与冒烟验证，**若连续修复 3 轮仍未过，自动无损回滚到重构前状态**。
     3. **用户一句确认后按模式安全执行**：
        - **`managed` 模式（完整标准重构 6 步闭环）**：
          1. **打重构前全量保护点与外部备份**：
             ```bash
             node .dev-coach/scripts/checkpoint.mjs save "dc-init: 标准架构重构前保护点" --json
             ```
             若涉及修改仓库外的 systemd `.service` 或 cron 文件，必须先原样备份一份到 `.dev-coach/backups/`。
          2. **按目标架构写入核真后的权威规格**：更新 `specs/project.md`（真实技术栈、启动/测试命令及重构后的新目录结构），按实际业务模块拆写 **3~8 份**标准命名的白话 `specs/current/01-<模块>.md`（把原项目关键业务规则与运行约束完整沉淀进来），并生成 `specs/current/legacy-docs-index.md`（记录旧文档原路径、归档去向、准文档真相源与过时冲突对照）。
          3. **清零旧文档引用并强制 `--mode move` 彻底归档（硬校验 0 残留旧说明目录）**：
             - 先把活跃脚本、配置或 `.service` 中引用旧说明目录/根目录旧文档的路径，统一迁移指向 `specs/current/<模块>.md`（或移除失效文档断言）；
             - **硬红线**：在 `managed` 模式下经用户确认后，**必须将已确认退役的历史脚本/临时任务（目录或单文件均可）传入 `--include-retired`，强制执行 `legacy-archive.mjs archive --mode move` 把全部旧文档、冲突旧规则与已退役目录彻底移入 `.dev-coach/legacy-archive/`**；严禁以“担心旧链接失效”“原项目有旧文档入口”或“保守起见”为由私自降级为 `--mode copy`，也严禁把无引用旧文档留在原路径继续维护！
               ```bash
               node .dev-coach/scripts/legacy-archive.mjs archive --mode move [--include-retired <已确认退役目录或文件列表>] [--skip <用户显式跳过路径>] --json
               ```
             - **执行后双项硬核验**：必须检查返回 JSON 同时满足 `mode === "move"`、`downgradedFromRecommended !== true` **且 `zeroLeftoverDocDirs === true`（`remainingDocDirs` 为空数组）**；若仍有残留旧说明目录，根据 `remainingDocDirs` 逐一处理残余引用后重跑直至清零；若误跑成 `copy`，必须立即改用 `--mode move` 重跑。
          4. **按所选 `en`/`zh` 标准架构重组业务代码目录并同步修正全部引用**：
             - 优先使用 `git mv`（非 Git 追踪或未跟踪目录用安全重命名）将业务代码目录移动/重命名到标准结构（`en`: `apps/` + `packages/` + `scripts/` 或 `src/` + `scripts/`；`zh`: `应用/` + `公共库/` + `脚本/` 或 `源码/` + `脚本/`），原位保留 `outputs/`、`.runtime/`、`.venv/` 与外部挂载软链接；
             - 检索并批量修正所有内部代码 `import`、相对路径、`sys.path`、`PYTHONPATH`、配置文件、根目录入口（如 `./dev`）、脚本（如 `requirements*.in` 引用路径，若有）及仓库内相对软链接；
             - 同步更新外部 systemd `.service` / cron 里的工作目录与脚本路径并重载（若无 `sudo` 权限写入系统目录，必须保留备份并在结尾输出精确的一条 `sudo` 命令请用户确认执行，不得谎称已生效）。
          5. **按最终目录结构备份并重塑两层 `AGENTS.md` 与 ~30 行极简 `README.md`**：
             - 先将旧 `AGENTS.md`（若存在）备份至 `.dev-coach/backups/AGENTS.md.before-reshape.<时间戳>.bak`（严禁丢失历史）；写入上层 `<!-- project-rules:start -->` ... `<!-- project-rules:end -->`（15~25 行高信号内容：① 项目定位与绝对红线、② 沿用现有真实技术栈与唯一运行/验证命令、③ 重构后的标准目录结构、原位保护边界与权威文档指针、④ 本项目避坑约定 ≤8 条）+ 下层 `<!-- dev-coach:start/end -->` 与 `<!-- qa-coach:start/end -->` 精简守则。**指针红线**：`AGENTS.md` 与 `README.md` 必须指向重构后的新代码目录与 `specs/current/*.md`（历史原件指向 `.dev-coach/legacy-archive/`），**严禁把已归档旧文档路径写成现行入口，严禁写出“业务原件继续在原路径维护”**。
             - 按下方**极简 `README.md` 结构模板**生成约 30 行新版 `README.md`。
          6. **全套测试/冒烟验证 + 3 轮熔断自动无损回滚**：
             - 真实运行第 1 步摸清的全部测试命令、启动入口冒烟命令与服务健康检查；
             - 若因路径漏改报错，允许修复最多 3 轮；**一旦连修 3 轮仍未全部通过，立即执行无损回滚**（先运行 `node .dev-coach/scripts/legacy-archive.mjs restore --json`、再运行 `node .dev-coach/scripts/checkpoint.mjs restore <前述重构前检查点标签> --json`、并还原 `.dev-coach/backups/` 中的外部服务备份）后向用户如实汇报问题与回滚结果！
        - **`stealth` 模式（隐身模式安全降级）**：
          1. **严禁重命名原业务代码目录、严禁物理移走或修改 Git 已跟踪的原 `AGENTS.md` 与 `README.md`**，保持原仓库 `git status` 零污染。
          2. 执行复制快照归档（自动写入 `.git/info/exclude` 排除 `.dev-coach/legacy-archive/`）：
             ```bash
             node .dev-coach/scripts/legacy-archive.mjs archive --mode copy [--include-retired <已确认退役目录或文件列表>] [--skip <跳过路径>] --json
             ```
          3. 将重塑后的项目自身规则区块 + 精简守则写入 `.dev-coach/AGENTS.dev-coach.md`，并写入核真后的 `specs/project.md`、3~8 份 `specs/current/<模块>.md` 与 `specs/current/legacy-docs-index.md`（若用户明确希望改为完整纳管并执行标准目录重组重构，引导先执行 `node .dev-coach/scripts/continue.mjs mode --target . --set managed` 再重跑）。
4. **复核体检与文档一致性检查**：运行以下命令确认配置落地、`AGENTS.md` 标记区块、所选目录风格、指令风格及 `specs/` 路径引用全部通过：
   ```bash
   node .dev-coach/scripts/doctor.mjs --json
   node .dev-coach/scripts/doc-sync.mjs check --json
   ```

---

### 附录：极简 `README.md` 结构模板（约 30 行，目标项目内可直接照此生成/重塑）

```markdown
# <项目名称>

> **项目定位**：<一句话大白话说明这个项目做什么>

## 功能模块与标准目录结构

- **核心业务与脚本目录**：<按所选 `en`（`src/` 或 `apps/` + `packages/` + `scripts/`）或 `zh`（`源码/` 或 `应用/` + `公共库/` + `脚本/`）大白话列出各核心目录用途>
- **原位保护边界（禁止随意移动/删除）**：运行产物与环境目录（如 `outputs/`、`.runtime/`、`dist/`、`.venv/`、`node_modules/`）、跨盘挂载软链接与根目录入口/依赖清单。
- **旧资料已统一清零归档**：历史旧文档、冲突旧规则与确认退役目录已全部收起至 `.dev-coach/legacy-archive/`（根目录 0 残留旧说明目录；含 `manifest.json` 校验清单，支持运行 `node .dev-coach/scripts/legacy-archive.mjs restore` 一键原路径无损还原）。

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
| `qa/reports/` | 交付整体测试报告与缺陷单 |
| `.dev-coach/legacy-archive/` | 历史旧文档/旧规则/退役目录本机归档（已自动排除出 Git，支持一键 `restore`） |
```

---

### 第 4 步：自然衔接开工与实时看板提示

向用户输出一段简洁的完成提示（附带已生效的 `dc-` 指令速查、后续日常防漂移提示 `/dc-tongbu` / `/dc-sync`、阶段标记与实时看板提示）：

- 提示可选可视化看板：运行 `node .dev-coach/scripts/board.mjs` 即可在浏览器打开自动每 2 秒刷新一次的实时进度面板（`http://127.0.0.1:4173`）。
- 根据 `projectType` 自然过渡到下一技能（不让用户自己找命令）：
  - **`projectType === "new"`（全新项目）**：
    > 📍 **当前阶段**：初始化完成 → 即将进入 **1/6 需求讨论**  
    > 👉 **下一步**：直接告诉我你想做什么产品或功能，我用最多 3 个小问题帮你把想法理清楚！  
    *(随即按 `01-grill-beginner` 展开首轮追问。)*
  - **`projectType === "existing"`（已有项目）**：
    > 📍 **当前阶段**：初始化与规范目录重塑完成 → 即将进入 **需求分析或后续开发**  
    > 👉 **下一步**：我已为你整理好 `README.md`、`AGENTS.md` 与 `specs/current/`（旧资料安全收起在 `.dev-coach/legacy-archive/`，原项目已验证可正常跑通）。你可以直接告诉我接下来想改什么功能，日常改完代码也可以用 `/dc-tongbu`（`/dc-sync`）防文档漂移；若本轮尚未完成模块梳理，立即衔接 `05-understand-first` 补齐。
