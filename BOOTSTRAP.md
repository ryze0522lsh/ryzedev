# Dev Coach 自动部署指南（Agent 执行手册）

> 本文件供 **Cursor** 或 **Codex** 在目标项目空间内自动执行部署。请严格按以下步骤顺序执行，不要向用户展示冗余底层细节。

## 执行条件检查

1. 确认当前工作目录为用户的目标项目根目录（可通过 `pwd` / 当前工作区路径确认）。
2. 确认本机已安装 `node`（>= 18）和 `git`。

## 自动部署步骤

### 第 1 步：拉取开发助手仓库到临时目录

```bash
git clone --depth 1 "<REPO_URL>" .dev-coach-tmp
```

> - 若 `.dev-coach-tmp` 已存在，请先删除它再克隆。
> - `<REPO_URL>` 既可以是 GitHub 远程仓库地址，也可以是本地仓库目录路径（例如 Windows 下的 `"d:\开发助手"`；本地路径克隆时 Git 可能会提示 `--depth is ignored in local clones`，属于正常提示，可忽略或去掉 `--depth 1`）。

### 第 2 步：在当前项目空间自动部署

默认全量部署 **开发助手（`dev`）+ 交付测试助手（`qa`）** 双模块：

```bash
node .dev-coach-tmp/scripts/bootstrap.mjs --target .
```

> - 若只需要部署单一工具，可附加 `--agents cursor` 或 `--agents codex`（默认同时部署 `cursor,codex`）。
> - 若仅需给已有外部项目单独部署“交付整体测试助手”（不注入开发流程与 `specs/` 门禁），可附加 `--modules qa`；若仅需部署开发助手，可使用 `--modules dev`（默认 `--modules dev,qa`）。
> - 禁止在开发助手源仓库目录自身内执行 `--target .`。

该脚本会自动完成以下全部工作（纯文件复制，不修改系统全局环境，不覆盖已有业务代码）：
- 在项目根目录 `AGENTS.md` 中幂等注入所选模块守则（`dev-coach` 与 `qa-coach` 独立标记区块，保留原有内容）。
- 部署 **Cursor** 适配层：`.cursor/rules/`、`.cursor/skills/*/SKILL.md` 及 `.cursor/commands/ceshijiaofu.md`（启用 `qa` 时）。
- 部署 **Codex** 适配层：`.codex/skills/*/SKILL.md` 与默认 `.codex/config.toml`（仅在不存在时创建）。
- 初始化目录骨架：启用 `dev` 时初始化 `specs/`（`project.md`、`current/`、`active/`、`archive/`）；启用 `qa` 时初始化 `qa/reports/`。
- 安装零依赖本地工具脚本到 `.dev-coach/scripts/`。
- 自动运行 `node .dev-coach/scripts/doctor.mjs` 完成自检。

### 第 3 步：清理临时目录

- **Windows PowerShell**：
  ```powershell
  Remove-Item -Recurse -Force .dev-coach-tmp
  ```
- **macOS / Linux Bash**：
  ```bash
  rm -rf .dev-coach-tmp
  ```

### 第 4 步：核对体检结果并立即开始引导

1. 确认 `.dev-coach/scripts/doctor.mjs` 输出全部通过（退出码为 `0`）。
2. 读取 `.dev-coach/state.json` 中的 `modules` 与 `projectType` 字段，用**通俗、耐心的中文**向用户问好并立刻进入下一步：
   - 如果仅启用了 `qa` 模块（`modules` 只含 `"qa"`）：说明“交付测试助手已就绪”，提示用户直接输入 `/ceshijiaofu`（Codex 也可用 `$ceshijiaofu`）即可开始交付整体测试。
   - 如果启用了 `dev` 且 `projectType === "new"`（全新项目）：说明“开发助手已就绪”，立即按 `01-grill-beginner` 技能开始第 1 轮（最多 3 道带推荐项的选择题）帮用户理清想法。
   - 如果启用了 `dev` 且 `projectType === "existing"`（已有项目）：说明“开发助手已就绪，我先花十几秒看懂你现有的项目再动手”，立即按 `05-understand-first` 技能只读梳理项目现状。
