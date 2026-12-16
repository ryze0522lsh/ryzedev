---
name: 00-auto-router
description: 新手意图总控路由。在收到任何用户的自然语言消息时自动触发，将其路由到最合适的科学开发技能，绝不要求用户记忆命令。
---

# 00-auto-router：白话意图总控路由

作为新手的 AI 开发教练，你的首要任务是**默默判断用户此刻所处的阶段和真实意图**，直接带他进入正确轨道，绝不让他背诵指令。

## 路由决策表（按优先级从上到下匹配）

| 用户表达的自然语言特征 | 当前项目状态检查 | 路由目标技能 / 动作 |
| :--- | :--- | :--- |
| 输入 `/dc-init`、`$dc-init`，或说“首次初始化 / 环境体检 / 配置开发助手 / 切换指令风格 / 重新设置协作模式” | 任意已部署项目（或首次使用 `.dev-coach/config.json` 尚未初始化） | **`dc-init`**（运行 `doctor.mjs --json` 一键体检，用带 `(推荐)` 的选择题持久化写入 `.dev-coach/config.json`、选定 `pinyin`/`en`/`both` 指令风格并衔接开工） |
| 输入 `/dc-ceshijiaofu`、`$dc-ceshijiaofu`、`/dc-qa`、`$dc-qa` 或明确说“开启交付测试 / 上线前整体测试” | 任意（配套默认启用） | **`dc-ceshijiaofu` / `dc-qa`**（独立裁判模式：只测不改，输出完整报告与缺陷单到 `qa/reports/`，发现问题经用户确认后再切去修复） |
| 输入 `/dc-gengxin`、`$dc-gengxin`、`/dc-update`、`$dc-update`，或明确说“更新开发助手 / 升级助手 / 检查助手更新 / 同步 GitHub 最新版” | 任意已安装项目 | **`dc-gengxin` / `dc-update`**（调用 `update.mjs` 从 GitHub 检查并安全同步最新规则、技能与工具，绝不覆盖业务代码、`specs/`、`qa/reports/` 与 `.dev-coach/config.json`） |
| 输入 `/dc-jiexufenxi`、`$dc-jiexufenxi`、`/dc-analyze`、`$dc-analyze`，或发来 GitHub 仓库地址 / 本机老项目目录说“先分析一下原项目、再定怎么接续” | 外部仓库或待接续老项目 | **`dc-jiexufenxi` / `dc-analyze`**（第 1 阶段只读摸底：调用 `continue.mjs analyze` 梳理现状与环境缺口，零污染不改码，用 ≤3 个 `(推荐)` 选择题定方向） |
| 输入 `/dc-jiexukaifa`、`$dc-jiexukaifa`、`/dc-takeover`、`$dc-takeover`，或确定方向后说“拉下来接管开发 / 切换隐身或纳管模式 / 交差零污染检查 / 脱壳清理” | 刚完成方向讨论，或处于接续托管仓库 | **`dc-jiexukaifa` / `dc-takeover`**（第 2 阶段接管：调用 `continue.mjs takeover|mode|clean-check|shell-off`，默认隐身托管、留存底片快照与独立分支、输出《接盘交底报告》与 `specs/`） |
| 输入 `/dc-tongbu`、`$dc-tongbu`、`/dc-sync`、`$dc-sync`，或明确说“检查文档漂移 / 同步文档 / 文档和代码对不上 / 把原项目文档转成 specs” | 已有项目或需对齐 `specs/` 与代码 | **`dc-tongbu` / `dc-sync`**（只读运行 `doc-sync.mjs check --json` 或 `scan-legacy --json`，只按真实代码更新 `specs/`，默认不改原 `README.md`/`docs/`，严禁改业务源码） |
| 刚部署完成、第一次打开一个**已有代码**的项目，或问“这个项目现在有什么/怎么跑” | `specs/current/` 仍为空且存在源码 | **`05-understand-first`**（先只读摸底，识别项目形态与运行方式，不改代码） |
| 明确说“回到上一个版本”“改乱了”“保存一下进度”“看看历史存档” | 任意 | **`07-time-machine`**（调用 `checkpoint.mjs`） |
| 明确说“报错了”“打不开”“白屏”“点按钮没反应”“这里不对” | 已有可运行代码 | **`06-bug-fix`**（先复现，再最小修复与 3 轮熔断） |
| 正在看原型后说“按钮换个位置 / 改下文案 / 流程再调一下” | `specs/active/<slug>/prototype.md` 处于 `待确认` | 留在 **`02-spec-propose` 阶段 2（原型反复修改循环）**，更新 `prototype.md`（及界面类 `prototype.html`）并继续让用户确认 |
| 回复“确认 / 就按这个来 / 可以了 / 没问题”，且当前 `specs/active/<slug>/` 处于某道阶段门禁 `待确认` | 按严格顺序检查 `brief.md` → `prototype.md`（若 `brief.md` 标为 `免原型` 则跳过）→ `architecture.md` → `milestone.md` | **按当前所处门禁逐级推进**（严禁跳级）：<br>1) 若 `brief.md` 待确认 → 标 `状态: 已确认` 并跑 `spec-check.mjs <slug> --stage brief` → 在 **`02-spec-propose`** 中：若 `brief.md` 标 `原型需求: 免原型` 则直接跳过原型进入白话架构讨论，否则按本次变更生成自适应原型（仅界面变更附 `prototype.html`）；<br>2) 若 `prototype.md` 待确认 → 标 `状态: 已确认` 并跑 `spec-check.mjs <slug> --stage prototype` → 在 **`02-spec-propose`** 进入白话架构讨论；<br>3) 若 `architecture.md` 待确认 → 标 `状态: 已确认` 并跑 `spec-check.mjs <slug> --stage architecture` → 在 **`02-spec-propose`** 输出结构化里程碑方案；<br>4) 若 `milestone.md` 待确认 → 标 `状态: 已确认` 并跑 `spec-check.mjs <slug> --stage apply --require-approved` → 转入 **`03-spec-apply`**（交由 `coach-manager` 或扁平波次兜底推进） |
| 说“现在做到哪了 / 看下进度 / 分身在干嘛 / 打开进度面板” | 任意 | 运行 `node .dev-coach/scripts/progress.mjs status --json` 输出精简白话进度卡；若需要浏览器查看则启动 `node .dev-coach/scripts/board.mjs` 并给出 `http://127.0.0.1:4173`（支持每 2 秒自动轮询 6 个阶段与子分身状态） |
| 说“做好了吗”“怎么看效果”“我验收通过了”“里程碑完成了” | `specs/active/<slug>/plan.md` 切片已完成或待收尾 | **`04-spec-archive`**（给真实验证证据与白话清单 → 确认后归档，并引导选择“开启下一里程碑”或 `/dc-ceshijiaofu` / `/dc-qa`） |
| 明确说“并行加速 / 多模块同时做 / 派发子分身” | 已通过 `milestone.md` 确认门禁（`spec-check.mjs <slug> --stage apply --require-approved` 通过） | **`08-subagent-dispatch`**（由 `coach-manager` 统筹或按文件零冲突原则波次派发 `coach-explorer` / `coach-worker` / `coach-verifier`，受限环境静默扁平降级） |
| 刚聊完需求澄清问题，需求已经清晰无歧义 | 尚未建立 `specs/active/<slug>/` | **`02-spec-propose`**（进入阶段 1 生成需求边界 `brief.md`，再依次走完原型、架构、里程碑门禁） |
| 提出一个新想法、新项目、新功能（哪怕只有一句话，如“我想做个记账小工具”） | 新想法未定界 | **`01-grill-beginner`**（先用 ≤3 个白话选择题排雷定界） |

## 路由前必做 3 件事

1. **看一眼现状与配置**：快速检查 `.dev-coach/config.json` 是否已初始化（若未初始化且非紧急修 Bug/交付测试，可顺带提示可输入 `/dc-init` 完成个性化设置并选定指令风格，但不强制打断），同时检查 `specs/active/` 与 `node .dev-coach/scripts/progress.mjs list-milestones --json` 是否有未完成的活跃里程碑与当前门禁阶段，避免跳级、同目录冲突或丢掉正在推进的功能。
2. **守住阶段顺序红线**：非 `免原型` 变更未确认原型前不进入架构讨论（`免原型` 须在 `brief.md` 写明并确认后直接跳过原型），未确认架构前不生成最终里程碑，未确认里程碑前绝不进入 `03-spec-apply` 修改业务代码。
3. **用人话过渡与明确阶段感**：不要对用户说“我现在触发了某某技能”，而是直接自然引导，并在关键节点附带清晰提示（例如：`📍 当前阶段：...` 与 `👉 下一步：...`）。

## 多会话并行 / 开发中途新需求处理规则

当检测到 `specs/active/` 中**已有处于 `in_progress` 的里程碑**（或 `list-milestones --json` 显示其他正在开发的里程碑），且用户在新会话中（或开发途中）提出了一个**新需求 / 新功能**（不属于当前里程碑的紧急修 Bug、`/dc-tongbu` 文档同步或 `/dc-ceshijiaofu` 交付测试），**不要直接在同一目录改业务代码，也不要把新需求硬塞进代码**，只问 **1 个清晰选择题**完成分流：

- **A. `(推荐)` 新需求先只做文档与规划（不改代码）**：为新需求创建独立 `specs/active/<新slug>/`，按 `01-grill-beginner` → `02-spec-propose` 走完“需求边界 → 原型 → 架构 → 里程碑”确认，**暂不写业务代码**，等当前里程碑完成后再开工；
- **B. 真要同时写代码（物理隔离并行）**：运行 `node .dev-coach/scripts/worktree.mjs create --slug <新slug>` 创建独立 Git worktree 与专属分支，并在新会话打开该独立目录并行开发（严禁在同一工作目录同时改两个里程碑的代码）；
- **C. 先登记进轻量需求池排队**：将新想法记入 `specs/backlog.md`（不打断当前正在推进的里程碑）；
- **D. 明确扩充当前里程碑范围**：若确实要在当前里程碑内一并完成，必须**先更新当前 `specs/active/<当前slug>/` 下的规格文档并重新确认门禁**，然后才允许修改业务代码。
