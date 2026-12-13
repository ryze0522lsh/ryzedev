# Dev Coach — 新手科学 AI 开发助手

一套**零外部依赖、单仓库自举**的科学 AI 开发辅助套件，专为 **Cursor** 与 **Codex** 设计。  
让零基础或刚接触 AI 编程的开发者，用最自然的大白话就能走完“理清需求 → 确认方案 → 小步可验证实现 → 证据验收 → 安全回滚”的完整工程闭环，彻底告别“AI 越改越乱、改完白屏不会回退”。

---

## 一、一句话自动部署（在任意项目中直接对 AI 说）

在 **Cursor** 或 **Codex** 中打开你的新项目或已有项目，把下面这句话发给它（将 `<你的GitHub仓库地址>` 替换为你的实际仓库链接）：

```text
请从 <你的GitHub仓库地址> 拉取开发助手，严格按照仓库里的 BOOTSTRAP.md 在当前项目空间自动部署并完成体检，部署完成后直接带我开始下一步。
```

---

## 二、5 步科学开发闭环（外简内严）

1. **意图自动路由**：你不需要记住任何命令，只管用大白话提需求、说问题或要求回退版本，AI 会自动匹配对应的科学工作流。
2. **决策树白话追问**：写代码前，AI 每次最多问 3 个带`(推荐)`默认选项的生活化选择题，帮你提前排掉模糊需求与边界坑。
3. **轻量文档确认门禁**：在 `specs/active/<功能名>/` 生成 `brief.md`（做什么/不做什么/怎么验收）、`plan.md`（锁死技术栈 + 明确修改范围 + 切片任务清单）、`changes.md`（行为变化）。**你确认前，AI 绝对不准动手写业务代码。**
4. **垂直切片 TDD + 护栏控制**：每次只做一个端到端可见的小切片（先写失败验证 → 最少干净代码跑通 → 精简整理），严格控制修改文件范围，拒绝垃圾占位代码；每完成一个切片自动保存人类可读检查点；同一报错连续自修超 3 轮立即熔断并给出白话建议。
5. **证据验收与文档归档**：AI 必须给出真实的运行/测试结果和 3~5 条白话验收步骤；你确认通过后，变更说明会合并进 `specs/current/` 作为项目长期真相，当前任务包归档至 `specs/archive/`。

---

## 三、交付整体测试（`/ceshijiaofu`）

开发完成准备整体上线交付时，只需在 **Cursor** 或 **Codex** 中直接输入：

```text
/ceshijiaofu
```
（Codex 也支持使用 `$ceshijiaofu` 触发）

测试助手会自动切换为**独立交付测试裁判**模式，严格遵守“**只测不改**”红线（严禁修改业务源码、测试源码、构建/生产配置或数据库/数据文件）：
1. **自动适配测试基准**：优先对齐 `specs/project.md` 与 `specs/current/` 权威文档；若当前配套项目尚未完成 `specs/current/` 建档，会自动只读扫描源码推导核心功能清单。
2. **全量体检 + 跨模块边界排查**：真实运行构建、Lint、全部测试，并排查主链路串联、空值边界、持久化刷新、跨模块回归与错误兜底。
3. **报告与缺陷单落盘 + 门禁校验**：在 `qa/reports/` 生成完整测试报告（`YYYY-MM-DD-release-test.md`）与缺陷单（存在缺陷时生成 `YYYY-MM-DD-defects.md`），运行 `node .dev-coach/scripts/qa-check.mjs` 校验完整性，最后用大白话给出 `建议交付` / `带条件交付` / `暂不建议交付` 结论与人工终检清单；发现任何问题均需**经用户明确确认后再切换至 `06-bug-fix` 修复**。

> **配套使用说明**：当前阶段 `/ceshijiaofu` 交付测试助手作为 Dev Coach 的配套组件一并部署（暂不做单独部署到未使用过开发助手的外部项目，后续版本再支持独立部署）。

---

## 四、自动部署后会在项目里生成什么？

| 目录 / 文件 | 用途说明 |
| :--- | :--- |
| `AGENTS.md` | 注入跨工具通用的开发守则（`dev-coach`）与交付测试守则（`qa-coach`），保留原有内容 |
| `.cursor/rules/dev-coach.mdc`、`qa-coach.mdc` & `.cursor/skills/` | Cursor 原生规则与开发/测试技能 |
| `.cursor/commands/ceshijiaofu.md` | Cursor 原生 `/ceshijiaofu` 交付整体测试命令 |
| `.codex/skills/` & `.codex/config.toml` | Codex 原生技能与推荐安全配置 |
| `specs/` | 轻量文档驱动中心（`project.md`、`current/`、`active/`、`archive/`） |
| `qa/reports/` | 交付整体测试报告（`YYYY-MM-DD-release-test.md`）与缺陷单（`YYYY-MM-DD-defects.md`）存档目录 |
| `.dev-coach/scripts/` | 零依赖本地工具箱（体检、规格门禁、交付测试门禁、时光机检查点、可视化面板） |

---

## 五、常用本地工具命令（全部零外部依赖）

```bash
# 1. 一键环境与配置体检（校验配套的 dev + qa 模块）
node .dev-coach/scripts/doctor.mjs

# 2. 检查当前功能文档是否完整及是否已通过确认门禁
node .dev-coach/scripts/spec-check.mjs

# 3. 检查交付测试报告完整性与 P0/P1 阻断门禁
node .dev-coach/scripts/qa-check.mjs
node .dev-coach/scripts/qa-check.mjs --require-pass

# 4. 人类可读“时光机”检查点（保存 / 查看 / 无损回退）
node .dev-coach/scripts/checkpoint.mjs save "完成首页布局"
node .dev-coach/scripts/checkpoint.mjs list
node .dev-coach/scripts/checkpoint.mjs restore devcoach-cp-001

# 5. 启动本地浏览器可视化进度与时光机面板（127.0.0.1）
node .dev-coach/scripts/board.mjs
```

---

## 六、套件源仓库本地自检与端到端验证

如果你正在维护或验证本套件仓库自身，可直接运行以下命令（零外部依赖）：

```bash
# 1. 仓库完整性、语法、技能规范与禁词审计
node scripts/repo-check.mjs

# 2. 在干净临时目录中模拟完整本地拉取、BOOTSTRAP.md 自动部署与工具链端到端测试
node scripts/e2e-test.mjs

# 3. 一键运行全部检查（Windows PowerShell 如受脚本策略限制可使用 npm.cmd test）
npm test
```

更多内部原理与设计规范见 [docs/architecture.md](docs/architecture.md)。
