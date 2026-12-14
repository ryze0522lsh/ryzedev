# /dc-jiexukaifa — 接续开发第 2 阶段：接管转化与开始开发

请立即进入**接续开发接管**模式，严格按照 `.cursor/skills/dc-jiexukaifa/SKILL.md` 执行第 2 阶段拉取/接管、底片快照、基线试跑、规格转化与白话交底流程。

## 必须严守的红线
1. **双入口精准落盘**：调用 `continue.mjs takeover` 获取或接管项目——远程仓库未指定 `--target` 时默认克隆到当前目录（或 `--base-dir`）下的仓库同名文件夹，指定目录时以 `--target` 为准；本机已有老项目目录兼容无 Git、0 提交、脏工作区与已跟踪 `AGENTS.md`，绝不破坏原文件。
2. **默认本机隐身托管**：默认采用 `--mode stealth` **隐身**托管（通过 `.git/info/exclude` 隐藏助手文件），不修改原项目 `.gitignore`，不修改已跟踪 `AGENTS.md`（规则写入 `.dev-coach/AGENTS.dev-coach.md`），保持 `git status` 干净；如需长期提交团队仓库再通过 `mode` 切换为 `managed`。
3. **底片快照与独立工作分支**：自动保留 `devcoach-orig-snapshot` 原始底片快照并切入 `devcoach/continue-*` 独立工作分支，绝不直接改动原默认主干。
4. **先交底、逐关确认规格后再写业务代码**：必须先运行安全基线试跑并向用户完整汇报白话《接盘交底报告》（明确区分原项目已有问题与后续接续改动）；在用户确认 `specs/active/<slug>/brief.md`（`状态: 已确认`）并按顺序完成后续原型/架构/里程碑门禁确认前，严禁直接编写或修改业务源码。
5. **交差零污染与一键脱壳**：交付或归还仓库前支持随时执行 `clean-check` 零污染检查与 `shell-off` 一键脱壳清理。
