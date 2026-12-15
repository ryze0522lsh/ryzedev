---
name: 02-spec-propose
description: 四阶段顺序门禁提案技能。严格按 brief -> 自适应原型(prototype) -> 白话架构(architecture) -> 里程碑方案(milestone/plan/changes) 顺序生成并逐关确认，未确认里程碑前严禁编码。
---

# 02-spec-propose：顺序门禁提案（需求边界 → 原型 → 架构 → 里程碑）

核心原则：**按“需求边界 → 自适应原型（反复改到满意） → 白话架构 → 结构化里程碑方案”逐关确认，每一关未点头绝不跳入下一关，未确认里程碑绝不写一行代码。**

## 前置准备

1. 为当前功能取一个简短英文小写连字符名字 `<slug>`（如 `expense-tracker`、`dark-mode`）。
2. 若 `specs/current/` 已有模块文档，先只读相关文档，确保新提案不与已有功能冲突；同时读取 `.dev-coach/config.json`（若存在）获取已配置的 `projectCategory`（`ui` / `non-ui`）。
3. **检查其他活跃提案与模块冲突**：扫描 `specs/active/` 下除当前 `<slug>` 外的所有 `specs/active/*/plan.md` 与 `milestone.md`（并可运行 `node .dev-coach/scripts/progress.mjs list-milestones --json`），对比“影响范围 / 涉及文件”及目标 `specs/current/<module>.md`。若发现潜在模块或文件重叠，立即向用户明确预警并在各自 `plan.md` 划清边界。
4. **支持新会话并行只写规划文档**：若当前已有其他 `in_progress` 里程碑正在开发，本新会话仍可安全完成当前 `<slug>` 的 `brief.md` → `prototype.md` → `architecture.md` → `milestone.md` / `plan.md` / `changes.md` 四道规划门禁（**全程绝不修改任何业务源码**）。规划全部确认后，提示用户按需选择：① 等原里程碑完成后再在主目录实施；或 ② 运行 `node .dev-coach/scripts/worktree.mjs create --slug <新slug>` 在独立 Git worktree 中并行写代码（也可将暂缓点子登记进 `specs/backlog.md`）。
5. **范围变更遵循先改文档再改代码**：若本次是对已有活跃里程碑的扩充或范围调整，必须先更新对应 `specs/active/<当前slug>/` 下的 `brief.md`、`prototype.md`、`architecture.md`、`milestone.md`、`plan.md`、`changes.md` 并重新通过 `spec-check.mjs` 确认门禁，**严禁先改业务代码再补文档**。

---

## 四道顺序门禁（严禁跳级，每关必须真实调用 `spec-check.mjs`）

### 门禁 1：需求边界（`specs/active/<slug>/brief.md`）

1. 生成 `specs/active/<slug>/brief.md`：
   ```markdown
   # <功能中文名称>

   - 状态: 待确认
   - 创建日期: YYYY-MM-DD
   - 项目类型: <界面类|非界面类>

   ## 为什么要做 / 核心目标
   （1~2 句大白话）

   ## 这一版明确做什么
   - ...

   ## 这一版明确不做什么（边界防失控）
   - ...

   ## 白话验收标准（3~5 条）
   1. ...
   2. ...
   ```
2. 向用户展示精简的 3 句话边界确认卡（做什么 / 这次不做 / 怎么算做好），等待用户确认（若用户刚在 `01-grill-beginner` 已当场核对过且无新增分歧，可一并确认后立即推进到门禁 2，**但必须先落盘 `brief.md` 并更新为 `状态: 已确认`**）。
3. 用户确认后，将 `brief.md` 改为 `状态: 已确认`，并运行：
   ```bash
   node .dev-coach/scripts/spec-check.mjs <slug> --stage brief --json
   ```

---

### 门禁 2：自适应原型与反复修改（`specs/active/<slug>/prototype.md` + 可选 `prototype.html`）

> **硬阻断**：`brief.md` 未通过门禁 1 前，不进入原型；**原型未确认前，严禁开始讨论或编写 `architecture.md`！**

1. **按项目类型自适应生成原型**：
   - **情况 A — 界面类项目（网页 / 桌面界面 / 小程序）**：
     - 生成 `specs/active/<slug>/prototype.md`（必须标明 `- 项目类型: 界面类` 和 `- 状态: 待确认`，列出页面清单、核心交互步骤、布局重点及本地预览路径）。
     - **同时必须生成独立可打开预览的 `specs/active/<slug>/prototype.html`**：零外部 CDN 依赖（纯原生 HTML + CSS + JS 内联在一个文件中），用真实可点按的按钮、切换视图、模拟表单反馈把关键页面与流转做活，让用户双击或在浏览器打开就能亲自点一点体验效果。
   - **情况 B — 非界面类项目（纯后端 API / 命令行工具 / 数据脚本）**：
     - 生成 `specs/active/<slug>/prototype.md`（必须标明 `- 项目类型: 非界面类` 和 `- 状态: 待确认`，用直观的文字流程图 / ASCII 线框、核心命令或接口的输入输出示例、状态流转表展示最终用起来的样子）。
2. **输出原型导览并开启无限次白话修改循环**：
   - 界面类告诉用户怎么直接打开 `specs/active/<slug>/prototype.html` 点一点；非界面类直接用通俗大白话展示流程与示例结果。
   - 附带明确提示：
     > 📍 **当前阶段**：2/6 原型设计与确认  
     > 👉 **下一步**：你可以先看看这个原型顺不顺手！想把哪个按钮挪位置、加减字段或改流程都可以直接跟我说，我们改到你满意为止；如果觉得没问题，回复**“确认原型”**我们就进入下一步架构讨论。
   - **多轮迭代**：只要用户提出调整意见，保持 `prototype.md` 为 `状态: 待确认`，同步修改 `prototype.md`（及 `prototype.html`）并再次请用户看效果，直到用户明确满意。
3. **确认落盘与门禁校验**：
   - 用户明确说“原型确认 / 没问题了”后，将 `prototype.md` 更新为 `状态: 已确认`，并运行：
     ```bash
     node .dev-coach/scripts/spec-check.mjs <slug> --stage prototype --json
     ```

---

### 门禁 3：白话架构讨论与确认（`specs/active/<slug>/architecture.md`）

> **硬阻断**：`prototype` 门禁未通过（`prototype.md` 非 `已确认`）前，**严禁进入架构讨论或写入 `architecture.md`**；架构未确认前，**严禁生成最终里程碑方案！**

1. **确认技术栈策略（已有项目直接沿用，仅全新项目自动锁定）**：
   - **已有项目直接沿用现有技术栈（严禁重新锁定）**：只要仓库内已存在业务源码/依赖清单，或 `.dev-coach/config.json` / `.dev-coach/state.json` 标记为 `existing`，**必须直接沿用项目当前真实技术栈**（从实际代码、依赖清单、`specs/current/` 或 `specs/project.md` 读取并如实回填到 `specs/project.md`），**严禁套用全新项目黄金技术栈、严禁引导用户再次“锁定技术栈”或擅自引入新框架**；只有用户主动要求重写/迁移技术栈时才可讨论变更。
   - **仅限全新空白项目自动锁定黄金技术栈（不考新手）**：仅当 `projectType === "new"` 且仓库无既有业务源码/依赖清单、`specs/project.md` 尚未确定技术栈时，才按黄金栈自动锁定并写入 `specs/project.md`：
     - 纯网页 / 互动工具 / 展示页 → `Vite + React + Tailwind CSS`
     - 需要保存用户数据/后台的全栈 Web 应用 → `Next.js + SQLite`
     - 数据处理 / 批处理 / 自动化脚本 → `Python`
2. **用大白话整理架构方案并落盘 `specs/active/<slug>/architecture.md`**：
   - 严禁堆砌术语黑话，用生活化语言讲清 4 件事：**系统拆成哪几块、数据放哪里怎么流转、为什么这样选（给出新手友好默认推荐）、有哪些关键边界/风险防线**。
   - 文件模板：
     ```markdown
     # 架构方案：<功能中文名称>

     - 状态: 待确认
     - 技术栈: <已有项目写“沿用现有技术栈：<实际技术栈>”；全新空白项目写“锁定技术栈：<黄金技术栈>”>

     ## 系统模块分工（用人话解释每一块干嘛）
     - ...

     ## 数据存哪里、怎么流动
     - ...

     ## 关键架构决策与默认推荐理由
     - ...

     ## 边界保护与依赖约定
     - ...
     ```
3. **白话讨论与确认卡（如有分叉最多提 2 个 `(推荐)` 选择题）**：
   - 输出简洁一屏摘要，明确给出：
     > 📍 **当前阶段**：3/6 架构讨论与确认  
     > 👉 **下一步**：我按最稳妥的新手方案帮你搭好了架构草图（见上方摘要）。如果有想调整的地方直接告诉我；如果没问题，回复**“确认架构”**，我立刻为你拆解本次里程碑任务清单！
4. **确认落盘与门禁校验**：
   - 用户明确确认后，将 `architecture.md` 更新为 `状态: 已确认`，若属于全新项目并在 `AGENTS.md` 存在 `<!-- project-rules:start -->` 区块，顺手把已确定的技术栈、启动/测试命令与核心目录回填进项目自身规则（已有项目保持沿用现有技术栈不重锁），并运行：
     ```bash
     node .dev-coach/scripts/spec-check.mjs <slug> --stage architecture --json
     ```

---

### 门禁 4：结构化里程碑方案与任务清单（`milestone.md` + `plan.md` + `changes.md`）

> **硬阻断**：`architecture` 门禁未通过前，严禁生成最终里程碑；`milestone.md` 未确认且 `spec-check.mjs <slug> --stage apply --require-approved` 未通过前，**严禁派发开发任务或修改业务代码！**

1. **生成 `specs/active/<slug>/milestone.md`**（必须同时包含两大核心章节，严格对齐自动化校验）：
   ```markdown
   # 里程碑方案 M1：<里程碑中文名称>

   - 状态: 待确认
   - 里程碑编号: M1
   - 所属功能: <slug>

   ## 本里程碑解决的需求
   - 覆盖需求范围：
     - ...
   - 里程碑级验收标准：
     1. ...
     2. ...

   ## 本里程碑开启的开发任务
   | 任务ID | 任务内容 | 涉及文件（爆炸半径） | 依赖前置 | 并行波次 | 验证方式 |
   | :--- | :--- | :--- | :--- | :--- | :--- |
   | T1 | ... | `...` | 无 | Wave 1 | ... |
   | T2 | ... | `...` | T1 | Wave 2 | ... |
   ```
2. **同步生成 `specs/active/<slug>/plan.md` 与 `changes.md`**：
   - `plan.md`：包含 `## 技术栈（已有项目沿用现有技术栈 / 新项目锁定技术栈）`、`## 影响范围（爆炸半径控制）`（`预计新增/修改的文件` + `明确不触碰的既有文件/模块`）、`## 反垃圾代码提醒`，以及与 `milestone.md` 任务一一对应的 `- [ ]` 垂直切片清单。
   - `changes.md`：包含 `- 目标模块文档：specs/current/<module>.md` 以及 `## 新增` / `## 修改` / `## 移除`。
3. **运行结构检查并输出里程碑确认卡【强制停止】**：
   - 先运行结构校验（验证文件结构完备性；`--stage milestone` 确认待审批前可先检查各文档存在且格式无误）：
     ```bash
     node .dev-coach/scripts/spec-check.mjs <slug> --json
     ```
   - 向用户输出**一页看懂的里程碑确认卡**（严禁刷屏底层细节）：
     - **本里程碑解决哪些需求**（目标 + 验收标准）
     - **本里程碑会开启哪些开发任务**（按波次列出白话任务与预期可见效果）
     - **安全边界**：明确不会动哪些已有文件
     - > 📍 **当前阶段**：4/6 里程碑方案确认  
       > 👉 **下一步**：回复**“确认里程碑”**或**“开始开发”**，我就会把这套方案交给里程碑管家推进实现；想增减任务或调整范围现在随时说！
4. **用户确认并放行开发**：
   - 当用户明确确认后，将 `specs/active/<slug>/milestone.md` 更新为 `状态: 已确认`，并运行最终开门校验：
     ```bash
     node .dev-coach/scripts/spec-check.mjs <slug> --stage apply --require-approved --json
     ```
   - 只有退出码为 `0` 时，才可正式转入 `03-spec-apply` 开始推进开发。
