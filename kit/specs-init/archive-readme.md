# 已完成归档目录（`specs/archive/`）

当 `specs/active/<feature-slug>/` 内的里程碑任务与切片全部完成并通过用户验收后，系统会：
1. 将 `changes.md` 的行为变化合并回 `specs/current/`。
2. 将整个提案/里程碑文件夹移动到 `specs/archive/YYYY-MM-DD-<feature-slug>/` 保存决策、原型、架构与历史记录。
3. 引导用户按需**开启下一个里程碑**，或输入 `/dc-ceshijiaofu` / `/dc-qa`（`$dc-ceshijiaofu` / `$dc-qa`）开展**交付整体测试**。
