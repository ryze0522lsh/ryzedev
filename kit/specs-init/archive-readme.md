# 已完成归档目录（`specs/archive/`）

当 `specs/active/<feature-slug>/` 内的所有切片已完成并通过用户验收后，系统会：
1. 将 `changes.md` 的行为变化合并回 `specs/current/`。
2. 将整个功能文件夹移动到 `specs/archive/YYYY-MM-DD-<feature-slug>/` 保存决策与历史记录。
