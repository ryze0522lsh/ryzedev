---
name: dc-tongbu
description: 文档真实性防漂移与存量文档核真转化技能。当用户输入 /dc-tongbu、$dc-tongbu、/dc-sync、$dc-sync，或用自然语言说“检查文档漂移 / 同步文档 / 文档和代码对不上 / 把原项目文档转成 specs”时触发。
---

# dc-tongbu：文档防漂移对账与存量文档核真转化

> 定位：解决两件核心问题——**① 日常开发（尤其修 Bug 或小改后）防止 `specs/` 与代码脱节；② 接手已有项目时，把散落甚至过时的原文档与准文档真相源，按真实代码核真后转化为开发助手可直接使用的 `specs/` 权威文档**（对应入口：`/dc-tongbu` / `/dc-sync`，Codex 用 `$dc-tongbu` / `$dc-sync`）。

## 4 条不可违背的红线

1. **只改规格文档、严禁改业务源码**：本技能只读写 `specs/` 下的规格文档，绝不修改任何业务源码、测试源码或构建配置。
2. **先跑客观工具再做判断**：必须真实运行 `.dev-coach/scripts/doc-sync.mjs` 获取死路径、命令失效、Git 源码改动与真相源清单，禁止脑补。
3. **代码永远大于旧文档（三分类核真）**：当原 `README.md`、`docs/` 与真实代码打架时，**`specs/current/` 必须写真实代码的做法**，并在 `specs/current/legacy-docs-index.md` 标明差异；历史背景与未实现规划绝不能混进 `specs/current/`。
4. **默认只读不改原项目文档**：不擅自改动原项目的 `README.md`、`docs/` 等原文档（保证 `stealth` 模式与原仓库整洁）；仅当用户明确说“顺便把原 README/docs 也修一下”时才修改原文档。

---

## 场景 A：日常文档防漂移对账（代码改了，把文档拉齐）

### 第 1 步：运行真实同步检查

```bash
node .dev-coach/scripts/doc-sync.mjs check --json
```

### 第 2 步：白话汇报漂移清单

结合 `deadPaths`（已删除/改名的引用路径）、`commandDrift`（与 `package.json` 或实际入口不符的命令）、`gitDrift`（最近更新 `specs/` 后改动的业务源码模块 `staleModules`），只读检查改动过的源码文件，向用户用大白话展示：
- 哪几个文档路径失效、哪条启动/测试命令变了、哪几个业务模块改过但 `specs/current/` 还没跟上。
- 请用户一句话确认“按这个同步更新 `specs/`”。

### 第 3 步：精准更新并复验

1. 更新 `specs/project.md` 中的真实启动/构建/测试命令与技术栈说明（若 `qa/verify-<app>.md` 存在且命令变更一并提示/对齐）；
2. 更新对应受影响的 `specs/current/<模块>.md`（核对 `specs/glossary.md` 术语一致性并保留 `specs/adr.md` 已采纳决策，除非代码真相已变化）；
3. 若 `gitDrift.changedCodeFiles.length >= 3`，可顺带只读运行 `node .dev-coach/scripts/doc-sync.mjs hotspots --json` 巡检高频大文件，将重构建议记入 `specs/backlog.md`（严禁改业务源码）；
4. 再次运行：
   ```bash
   node .dev-coach/scripts/doc-sync.mjs check --strict --json
   node .dev-coach/scripts/spec-check.mjs
   ```
   确认 `deadPaths`、`commandDrift` 与预期漂移清零后向用户汇报结果（若运行命令或项目规则有变化，可提示一并精炼更新 `AGENTS.md` 顶部 `<!-- project-rules:start -->` 区块，长篇细节留 `specs/current/`）。

---

## 场景 B：已有项目存量文档与准文档真相源核真转化

### 第 1 步：只读盘点原文档与准文档真相源

```bash
node .dev-coach/scripts/doc-sync.mjs scan-legacy --json
```

盘点内容包含两类：
- **原项目 Markdown 文档**：`README*.md`、`ARCHITECTURE*.md`、`DESIGN*.md`、`API*.md`、`PRD*.md`、`docs/`、`doc/`、`wiki/` 等（附带自动核真初筛的 `deadPaths`、`staleCommands` 与 `trustLevel`）；
- **准文档真相源**：`openapi/swagger.{yaml,yml,json}`、`prisma/schema.prisma`、`*.sql`、`.env.example`、`docker-compose.yml`、`Dockerfile`、`Makefile`、`package.json`/`pyproject.toml`/`Cargo.toml`/`go.mod`。

### 第 2 步：对照真实代码做三分类核真（可按需派只读 `coach-explorer` 并行核对）

1. **✅ 已核实为真（代码确实这么实现）**：纳入 `specs/project.md` 与按真实业务边界收敛拆分的 **3~8 份 `specs/current/<模块>.md`**（每份顶部注明 `- 来源文档: ...`）。
2. **⚠️ 已过时 / 与代码冲突**：`specs/current/<模块>.md` 严格按**真实代码**写，同时把“原文档说法 vs 代码实际情况”记录到 **`specs/current/legacy-docs-index.md`**。
3. **📦 历史背景 / 未实现规划**：**绝不写入 `specs/current/`**，只在 `legacy-docs-index.md` 留出处索引；若其中包含用户下一步想做的功能，整理清单并在结尾询问是否记入 `specs/backlog.md` 或新建 `specs/active/<slug>/`。

### 第 3 步：确认落盘与闭环校验

1. 向用户展示精简的转化规划（准备更新 `specs/project.md` + 拆分哪几份 `specs/current/<模块>.md` + 发现几处原文档过时点），确认后写入；
2. 保持原项目 `README.md`、`docs/` **只读未改**（除非用户明确要求同步回写原文档）；
3. 写入后运行：
   ```bash
   node .dev-coach/scripts/doc-sync.mjs check --json
   node .dev-coach/scripts/doc-sync.mjs hotspots --json
   node .dev-coach/scripts/spec-check.mjs
   ```
   核对 `specs/glossary.md` 与 `specs/adr.md`（结合 `git log` 历史设计动机），将 `hotspots` 检出的深模块重构候选记入 `specs/backlog.md`，用大白话告知已完成转化及剩余注意点（附 `📍 当前阶段` 与 `👉 下一步`）。
