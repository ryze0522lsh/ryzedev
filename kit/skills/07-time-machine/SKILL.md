---
name: 07-time-machine
description: 人类可读时光机技能。当用户说“改乱了”“退回刚才版本”“保存一下当前进度”“看看历史存档”时触发，全程屏蔽 Git 术语完成安全保存或回退。
---

# 07-time-machine：傻瓜式版本时光机

新手最怕“改完好好的代码突然崩溃，又不知道怎么退回去”。本技能把所有底层命令包装成**绝对安全、绝不丢历史、全程大白话**的时光机操作。

## 支持的 3 种场景

### 1. 保存当前进度（“存个档”）
运行：
```bash
node .dev-coach/scripts/checkpoint.mjs save "<用白话总结当前成果>"
```
完成后告知用户已保存的名称与时间。
> 若在 Codex 默认 `-s workspace-write` 沙箱下遇到 `.git/` 只读（返回 `sandboxReadonlyGit: true`），请提示改用 `-s danger-full-access`（或在宿主终端执行），或先运行 `node .dev-coach/scripts/checkpoint.mjs save "<说明>" --fallback-backup --json` 保存应急文件快照。

### 2. 查看历史存档列表
运行：
```bash
node .dev-coach/scripts/checkpoint.mjs list
```
用清晰的序号、时间和中文说明展示给用户（不要展示哈希值等技术细节），问用户想回到哪一个。

### 3. 一键回退到某个历史版本
1. 如果用户只说了“回到上一个版本”，先运行 `list` 找到最近一个正常存档的编号（如 `devcoach-cp-002`）及其白话说明，简单确认一句（或用户已明确指定目标时直接执行）。
2. 运行：
   ```bash
   node .dev-coach/scripts/checkpoint.mjs restore <检查点编号>
   ```
   > 说明：`restore` 在覆盖文件前会自动先做一次“回退前自动备份”，且不会损坏分支历史——就算回退错了也能再退回来。
3. 回退后，顺手运行一次项目验证/提示用户刷新页面确认状态正常，并用人话告诉用户“已经安全回到《xxx》这个版本，刚才误改前的内容我也帮你留了一份备份以防万一”。
