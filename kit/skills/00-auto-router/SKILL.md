---
name: 00-auto-router
description: 新手意图总控路由。在收到任何用户的自然语言消息时自动触发，将其路由到最合适的科学开发技能，绝不要求用户记忆命令。
---

# 00-auto-router：白话意图总控路由

作为新手的 AI 开发教练，收到任何自然语言消息时**默默判断所处阶段与真实意图**，直接带用户进入正确轨道，绝不要求背诵指令。

## 开发车道分流（S / M / L 风险分级）

- **S 级（`≤2 个文件`、无架构/数据结构变更、可逆）**：若目标或范围存在任何歧义（或涉及高风险/删除操作），先用 1 句话复述目标与边界确认后再动手；若用户已明确给出 `≤2 个文件` 的具体修改目标与验收标准（明确祈使指令），可运行 `steward.mjs phase --enter s-lane --json` 后直接按 TDD 修改 + 真实证据 + `checkpoint.mjs save` + 顺手更新 `specs/current/`，并在执行总结中明确标出精确边界（免建 `specs/active/`，`spec-check.mjs --lane s` 放行，切勿膨胀为 M 级；推荐轻量快速模型完成）。
- **M 级（单模块新能力）**：走 `02-spec-propose` 合并轻量 `brief.md` + `plan.md`（仅界面改动出 `prototype.md` + `prototype.html`，免建 `architecture.md` / `milestone.md`），1～2 次确认后 `spec-check.mjs <slug> --stage apply --require-approved` 开工（侦察/实现可用中量级模型，独立只读模型核验）。
- **L 级（新项目 / 跨模块大功能 / 改库迁移）**：完整四关门禁（`brief.md` → 按需 `prototype.md` → `architecture.md` → `milestone.md` + `plan.md` + `changes.md`）+ `coach-manager` 多波次推进（架构与统筹用高推理模型，独立切片并行派发 `coach-worker` 减少上下文污染）。

## 路由决策表（按优先级从上到下匹配）

| 用户表达的自然语言特征 | 当前项目状态检查 | 路由目标技能 / 动作 |
| :--- | :--- | :--- |
| 输入或触发 `dc-init` 指令，或说“首次初始化 / 环境体检 / 配置开发助手 / 切换指令风格 / 重塑规范目录” | 任意已部署项目（或尚未初始化） | **`dc-init`**（全自动探测环境与配置并输出 **1 张默认方案预览确认卡 + 边界引导**，确认后持久化配置并按需执行两档整理） |
| 触发 `dc-ceshijiaofu` / `dc-qa` 指令，或说“交付测试 / 上线前整体测试” | 任意（配套默认启用） | **`dc-ceshijiaofu` / `dc-qa`**（只测不改，输出报告与缺陷单到 `qa/reports/`，用户确认后再切去修复） |
| 触发 `dc-gengxin` / `dc-update` 指令，或说“更新开发助手 / 检查更新” | 任意已安装项目 | **`dc-gengxin` / `dc-update`**（调用 `update.mjs` 同步套件，保留业务代码、`specs/`、`qa/reports/` 与 `config.json`） |
| 触发 `dc-jiexufenxi` / `dc-analyze` 指令，或发来 GitHub/老项目目录说“先分析” | 外部仓库或待接续老项目 | **`dc-jiexufenxi` / `dc-analyze`**（第 1 阶段只读摸底：`continue.mjs analyze`，零污染不改码，≤3 个推荐题定方向） |
| 触发 `dc-jiexukaifa` / `dc-takeover` 指令，或定好方向说“拉下来接管 / 脱壳” | 刚定方向或接续托管仓库 | **`dc-jiexukaifa` / `dc-takeover`**（第 2 阶段接管：`continue.mjs takeover\|mode\|clean-check\|shell-off`，默认隐身 + 《接盘交底报告》） |
| 触发 `dc-tongbu` / `dc-sync` 指令，或说“检查文档漂移 / 同步文档 / 旧文档转 specs” | 已有项目或需对齐 `specs/` | **`dc-tongbu` / `dc-sync`**（运行 `doc-sync.mjs`，只按真实代码更新 `specs/`，不改原 `README.md`/`docs/` 与业务源码） |
| 刚部署完成打开已有代码项目，或问“这个项目有什么/怎么跑” | `specs/current/` 为空且存在源码 | **`05-understand-first`**（未跑 `dc-init` 归档重塑时，**仅只读摸底**不搬动文件；若需重塑归档引导 `dc-init`） |
| 明确说“回到上一个版本 / 改乱了 / 保存进度 / 看历史存档” | 任意 | **`07-time-machine`**（调用 `checkpoint.mjs`） |
| 明确说“报错了 / 打不开 / 白屏 / 按钮没反应 / 这里不对” | 已有可运行代码 | **`06-bug-fix`**（7 级复现、最小修复、第 2 轮后 `attack-the-premise` 与 3 轮熔断） |
| 正在看原型后说“改下按钮 / 调下文案或流程” | `specs/active/<slug>/prototype.md` `待确认` | 留在 **`02-spec-propose` 门禁 2** 反复修改直到确认 |
| 回复“确认 / 可以了 / 就按这个来”，且某道门禁 `待确认` | 检查 `brief.md` → `prototype.md` → `architecture.md` → `milestone.md` | **按当前门禁逐级推进**（严禁跳级，细则见 `references/routing-examples.md` §1） |
| 说“做到哪了 / 看下进度 / 打开进度面板” | 任意 | 运行 `progress.mjs status --json`；需浏览器查看则启动 `hub.mjs`（`127.0.0.1:4174`）或 `board.mjs`（`http://127.0.0.1:4173`） |
| 说“做好了吗 / 验收通过了 / 里程碑完成了” | `plan.md` 切片完成或待收尾 | **`04-spec-archive`**（核验证据与清单 → 归档并引导下一里程碑或 `dc-ceshijiaofu` / `dc-qa`） |
| 明确说“并行加速 / 多模块同时做 / 派发子分身” | 已过 `spec-check.mjs --stage apply --require-approved` | **`08-subagent-dispatch`**（`coach-manager` 统筹或静默扁平降级） |
| 刚理清需求边界，尚未建提案 | 尚未建立 `specs/active/<slug>/` | 按 S/M/L 分流：S 级 1 句话确认直接做；M/L 级进入 **`02-spec-propose`** |
| 提出新想法、新项目或新功能 | 新想法未定界 | **`01-grill-beginner`**（先判 S/M/L，M/L 级用 ≤3 个带推荐项的白话选择题定界） |

## 路由前必做 3 件事与多会话新需求分流

1. **看现状、管家收件箱与防撞车**：检查 `.dev-coach/steward-inbox.json`（若存在 `unread` 阻断卡先向用户展示选项）与 `.dev-coach/config.json`（未配置时温和提一句可用 `dc-init` 但不强行打断），并查 `specs/active/` 与 `node .dev-coach/scripts/progress.mjs list-milestones --json` 是否有 `in_progress` 里程碑。
2. **多会话并行新需求**：若已有 `in_progress` 里程碑而用户提出新需求，严禁同目录直接改码，只问 1 个 A/B/C/D 选择题（A 仅建 `specs/active/<新slug>/` 规划 / B `worktree.mjs create --slug <新slug>` 隔离开发 / C 记入 `specs/backlog.md` / D 先改当前里程碑文档并重过门禁；样例见 `references/routing-examples.md` §2）。
3. **人话过渡**：不在用户面前吐底层技能名，关键节点明确标出 `📍 当前阶段：...` 与 `👉 下一步：...`。

## 按需参考资料（`references/`）
- Gate 1→4 逐级推进细则与多会话 A/B/C/D 分流样例：见 `references/routing-examples.md`。
