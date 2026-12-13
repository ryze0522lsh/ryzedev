# Dev Coach 架构设计规范

## 1. 设计目标

Dev Coach 解决的核心问题是：**让不熟悉软件工程或 AI 编码规律的开发者，在 Cursor 与 Codex 中无需记忆复杂命令与黑话，即可自动遵循高可靠性工程纪律完成软件开发。**

为此，系统遵循四项基础原则：

1. **零外部依赖自举**：部署脚本与项目内工具全部基于 Node.js 标准库（`fs`、`path`、`http`、`child_process`、`url`），无需安装任何第三方 npm 包，兼容 Windows / macOS / Linux。
2. **外简内严（新手友好 + 工程护栏）**：面向用户只暴露大白话选择题与确认卡；面向 AI Agent 则在底层强制施加门禁、影响范围约束、TDD 循环与熔断机制。
3. **非侵入式适配**：只适配 **Cursor** 与 **Codex**，通过标记区块增量注入与非破坏式复制完成安装，绝不覆盖用户既有业务代码或既有规则。
4. **轻量文档驱动（`specs/`）**：将“长期系统真相”和“当前变更提案”清晰隔离，避免 AI 在多轮对话后遗忘边界条件或破坏已有功能。

---

## 2. 融合方法论与 5 阶段工作流

```text
用户自然语言输入
   │
   ▼
[00-auto-router] 意图分流
   ├─ 已有项目初探 ──▶ [05-understand-first] 只读摸底 → 更新 specs/project.md & current/
   ├─ 明确故障修复 ──▶ [06-bug-fix] 先复现验证 → 最小根因修复 → 3轮熔断
   ├─ 版本回退/存档 ──▶ [07-time-machine] 调用 checkpoint.mjs 无损切换版本
   └─ 新项目/新功能
         │
         ▼
   [01-grill-beginner] 决策树白话追问（每轮 ≤3 题，带推荐默认项）
         │
         ▼
   [02-spec-propose] 生成 specs/active/<slug>/{brief.md, plan.md, changes.md}
         │           包含：黄金技术栈锁死 + 影响范围(爆炸半径) + 垂直切片清单
         ▼
   ★ 强门禁：spec-check.mjs 校验 + 一页白话确认卡（未确认严禁写代码）
         │
         ▼
   [03-spec-apply] 逐个切片 TDD（红→绿→精简重构）+ 反垃圾代码 + 每切片自动检查点 + 3轮熔断
         │
         ▼
   [04-spec-archive] 运行真实验证给出证据 + 白话验收清单 → 合并至 specs/current/ 并归档到 specs/archive/
```

### 核心工程约束说明
- **黄金技术栈锁死**：避免让新手挑选冷门框架。纯网页工具默认 `Vite + React + Tailwind CSS`，带持久化全栈默认 `Next.js + SQLite`，数据处理/脚本默认 `Python`。
- **最小爆炸半径**：`plan.md` 必须声明要新增/修改的文件清单以及明确禁止顺手改动的文件；执行时若必须越界，需先向用户用白话说明原因并征得同意。
- **反垃圾代码纪律**：严禁使用假数据占位冒充完成、严禁堆砌无意义大段注释、严禁过度抽象与盲目引入重型依赖。
- **3 轮熔断机制**：同一构建或测试错误连续自修超过 3 轮仍未解决，强制暂停并人话说明卡点，推荐通过时光机回退到上一个正常检查点。

---

## 3. 轻量文档驱动目录（`specs/`）生命周期

```text
specs/
├── project.md                  # 项目总览：一句话目标、锁定技术栈、运行与测试命令
├── current/                    # 权威真相：已上线/已验收各模块当前真实行为（<模块>.md）
├── active/                     # 进行中的变更提案
│   └── <feature-slug>/
│       ├── brief.md            # 状态(待确认/已确认)、目标、明确不做、3~5条白话验收标准
│       ├── plan.md             # 锁定技术栈、影响范围(爆炸半径)、垂直切片勾选清单
│       └── changes.md          # 行为增量（## 新增 / ## 修改 / ## 移除）
└── archive/                    # 历史归档（YYYY-MM-DD-<feature-slug>/）
```

- **门禁规则**：`brief.md` 未标记 `状态: 已确认` 前，禁止执行业务代码编写；可通过 `node .dev-coach/scripts/spec-check.mjs <slug> --require-approved` 校验。
- **真相演进**：验收通过后，将 `changes.md` 反映的新增/修改/移除内容合并更新到 `specs/current/<模块>.md`，并将提案目录移入 `specs/archive/`，保证项目文档永不漂移。

---

## 4. Cursor 与 Codex 适配布局

为避免 Windows 下创建符号链接的权限问题，部署器 `scripts/bootstrap.mjs` 统一采用**纯文件复制 + 清单追踪**：

- **共享规则**：根目录 `AGENTS.md` 使用 `<!-- dev-coach:start -->` 与 `<!-- dev-coach:end -->` 包裹注入内容，重复部署完全幂等，原有内容零损保留。
- **Cursor**：
  - `.cursor/rules/dev-coach.mdc`（`alwaysApply: true` 常驻规则）
  - `.cursor/skills/<skill-name>/SKILL.md`（8 个标准技能）
- **Codex**：
  - `.codex/skills/<skill-name>/SKILL.md`（8 个标准技能）
  - `.codex/config.toml`（仅当目标项目尚无该文件时写入默认安全配置）

---

## 5. 本地零依赖工具链（`.dev-coach/scripts/`）

1. **`checkpoint.mjs`**：封装 Git 提交与标签（`devcoach-cp-001` 起递增），使用参数数组调用 `execFileSync`，支持自动初始化仓库、无全局 Git 用户配置时兜底本地作者信息、回退前自动创建备份点，且通过 `read-tree` + 新建回退提交保证 **永不进入 detached HEAD 状态**。
2. **`spec-check.mjs`**：校验 `specs/` 骨架与 `specs/active/<slug>/` 三件套完整性、确认状态及 `plan.md` 切片完成进度。
3. **`doctor.mjs`**：一键检查 Node/Git 环境、`.dev-coach/state.json` 已配置的适配器（默认检查双端，也支持仅 `cursor` 或仅 `codex`）、`SKILL.md` 完整性、`specs/` 骨架及工具脚本完备性。
4. **`board.mjs`**：仅监听 `127.0.0.1` 的纯离线单页本地看板服务，可直观查看开发阶段、活跃方案、文档预览及一键保存/恢复检查点。

---

## 6. 套件源仓库自检与 E2E 验证（`scripts/`）

- **`scripts/repo-check.mjs`**：校验仓库必需文件、`.mjs` 语法（`node --check`）、8 个技能 frontmatter、零外部依赖、零禁用词及工具 `--help` 可用性（对应 `npm run check` / `npm run audit` / `npm run doctor`）。
- **`scripts/e2e-test.mjs`**：在隔离临时目录中从本地套件仓库执行 `git clone` 并严格按 `BOOTSTRAP.md` 部署，覆盖新项目、已有项目幂等接管、单端 `--agents`、`spec-check.mjs` 确认门禁、`checkpoint.mjs` 时光机（含 `.gitignore` 忽略 `.dev-coach/` 场景）及 `board.mjs` HTTP 接口冒烟测试（对应 `npm run e2e` / `npm test`）。
