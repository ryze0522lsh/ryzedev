---
name: 05-understand-first
description: 存量项目先懂后改技能。面对已有代码的项目或初次接管时触发，先只读排查结构、项目形态、启动方式与现有功能并建档，绝不盲目动手修改。
---

# 05-understand-first：先懂后改（存量项目摸底）

面对已经存在代码的仓库，最大忌讳是看都不看全局就动手改文件。必须先花几十秒**只读摸底**。

## 执行步骤（严格只读源码，不改业务逻辑）

1. **确认初始化配置（如有需要）**：
   - 检查是否存在 `.dev-coach/config.json`（可通过 `node .dev-coach/scripts/progress.mjs get-config --json` 查看）。若尚未配置且用户刚部署完成，先平滑完成只读摸底，也可温和提示后续可用 `/dc-init`（`$dc-init`）随时选定指令风格、托管模式或 `coach-manager` 偏好。
2. **全景只读扫描（含存量文档与准文档真相源盘点）**：
   - 查看项目根目录文件列表与目录结构（跳过 `node_modules`、`.git`、产物目录）。
   - 读取构建配置（如 `package.json`、`pyproject.toml`、`requirements.txt` 等）、入口文件、路由/核心模块及现有测试。
   - 运行只读存量文档与准文档真相源扫描：
     ```bash
     node .dev-coach/scripts/doc-sync.mjs scan-legacy --json
     ```
     盘点原项目 Markdown 文档（`README*.md`、`docs/` 等）及准文档真相源（OpenAPI/Swagger、数据库 Schema / `prisma/schema.prisma` / `*.sql`、`.env.example`、`docker-compose`、`Makefile`、依赖清单等），并获取 `deadPaths`、`staleCommands` 与 `trustLevel`。
   - 自动识别项目形态属于 **`界面类`（`ui`）** 还是 **`非界面类`（`non-ui`）**，仅作为项目默认参考；后续每次新增需求仍按当次改动判定是否需要原型（纯改库/入库/底层维护可设`免原型`跳过）。
   - 如目录较大或分层明显，可按 `08-subagent-dispatch` 并行派发 1~2 个只读 `coach-explorer` 子分身分别排查前端、后端或数据层，再汇总结论（不支持子分身时静默顺序扫描）。
   - 如已有 `specs/current/` 文档，一并读取。
3. **按 1A / 2A / 3A 原则补充项目基线与核真建档**：
   - **1A（按真实业务模块拆分 + 溯源与冲突表）**：基于真实代码边界，规划或拆分为 **3~8 份 `specs/current/<模块>.md`**，并在 **`specs/current/legacy-docs-index.md`** 记录原文档对应去向、核真状态（已核实 / 部分过时 / 严重过时）与冲突说明；历史背景与未实现规划绝不写入 `specs/current/`。
   - **2A（默认只读不改原文档 + 代码优先）**：默认对原项目 `README.md`、`docs/` 等旧文档**只读不改**；旧文档与真实代码冲突时，**代码永远优先于旧文档**。
   - **3A（纳入准文档真相源）**：将 OpenAPI/Swagger、数据库 Schema、`.env.example`、`docker-compose`、`Makefile`、依赖清单等准文档真相源中的接口约定、表结构、环境变量与运行指令核真后写入 `specs/project.md` 与 `specs/current/<模块>.md`。
   - 更新 `specs/project.md`：填入真实的“项目形态（界面类/非界面类）”“一句话目标”“项目技术栈（直接沿用真实技术栈，严禁重新锁定或套用新项目黄金栈）”“启动 / 运行命令”“验证 / 测试命令”。若原项目存量文档较多，可提示用户运行 `/dc-tongbu`（`/dc-sync`，Codex 用 `$dc-tongbu` / `$dc-sync`）完成全量模块化核真转化。
4. **用白话向用户汇报摸底结果与清晰下一步**：
   - 用 3~5 句话讲清楚：**这个项目现在是做什么的、怎么启动运行、目前已经有哪些主要功能、存量文档与准文档真相源发现了几份（是否有过时文档或死路径预警），以及有没有明显缺口或需要注意的地方**。
   - 附上清晰指引：
     > 📍 **当前阶段**：存量项目摸底完成  
     > 👉 **下一步**：你这次想在这个项目里 **A. 新增什么功能**（我会先帮你理清需求，按本次改动决定是否需要原型，再定架构与里程碑），还是 **B. 修哪个地方的问题**（进入复现排查）？  
     *(随后交由 `00-auto-router` 继续引导。)*
