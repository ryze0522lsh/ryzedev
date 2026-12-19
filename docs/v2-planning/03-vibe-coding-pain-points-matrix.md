# 03｜新手 Vibe-Coding 九大核心痛点全量矩阵与工程方案（R3）

> 本文档对应 `R3` 需求规格，将新手 AI Vibe-Coding 过程中最容易“上线翻车、删库跑路、被刷爆账单、卡死环境或代码烂尾”的 **9 大类核心痛点（`PP-01`–`PP-09`）** 全面纳入 Dev Coach v2 架构体系。每项痛点均明确**分期归属（`MVP`/`P1`/`P2` 及子分期拆解）**、**触发时机**、**对 v1.1 现有能力的复用关系**、**新增接口边界**与**闭环校验点**。

---

## 0. 文档约定与兼容性说明

- **零第三方依赖边界**：核心检查器、门禁与向导均保持纯 Node.js ESM（`>=18.0.0`），直接扩展 `kit/tools/`、`kit/tools/lib/` 与 `qa-kit/tools/`。
- **路径标记约定**：现有 v1.1 仓库文件直接引用真实路径；本文档提出的新增运行时文件（位于 `kit/`、`qa-kit/`、`scripts/` 下）均在行内标注 `[Planned v2]`。
- **v1.1 `repo-check.mjs` 兼容约定**：遵循 `docs/v2-planning/README.md` 与 `02-cross-agent-and-context-steward.md` 的术语规范（如使用 `ClaudeCode`、`~/<claudecode_home>/`，避免触发 `forbiddenIdeRe` / `forbiddenModeRe` / `forbiddenFrameworkRe`）。

---

## 1. 九大核心痛点全景总表（Master Matrix）

| ID | 痛点名称 | 主归属阶段与子分期拆分 | 触发时机 | 复用的 v1.1 现有模块 | 新增接口边界 | 闭环校验点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`PP-01`** | **上线最后一公里**（Vercel/Cloudflare/VPS/Docker、域名/HTTPS/CORS、线上日志排障、本地 SQLite 上云丢数据坑） | **`MVP`**（部署前静态/选型门禁）<br>→ **`P1`**（云端部署、HTTPS/CORS 与线上日志探针） | `02-spec-propose` 架构门禁、`04-spec-archive` 收尾、`/dc-ceshijiaofu` / `/dc-qa` 上线前测试 | `kit/tools/doctor.mjs`、`kit/tools/lib/env-wizard.mjs`、`qa-kit/tools/qa-check.mjs`、`qa-kit/skills/dc-ceshijiaofu/SKILL.md` | `kit/tools/deploy-gate.mjs` `[Planned v2]`（含 `--check-storage`、`--check-cors-tls`、`--probe-prod`）与 `qa-check.mjs --deploy-audit` `[Planned v2]` | SQLite 上云风险 0 未确认放行；CORS 通配符/HTTPS/环境变量核对表通过；`qa-check.mjs` 返回 `0` 且无未关闭 `P0` |
| **`PP-02`** | **真实数据安全**（迁移前真实数据快照、可逆迁移护栏、防误删库/清库） | **`MVP`**（高危 DDL/清库拦截 + 本地 DB/SQLite 快照 + 可逆检查）<br>→ **`P1`**（Staging 演练与还原校验） | `tool.before` / `file.edited`（`G3`/`G5` 拦截）、Schema/SQL 迁移命令执行前、`checkpoint.mjs` | `kit/tools/checkpoint.mjs`、`kit/tools/doc-sync.mjs`（`truthSources` SQL/Prisma/Drizzle 识别）、`kit/skills/07-time-machine/SKILL.md` | `kit/tools/db-guard.mjs` `[Planned v2]`（`snapshot` / `verify-reversible` / `inspect-command`）+ `steward.mjs` `[Planned v2]` `G5` 联动 | 迁移前产生带校验和的真实 DB/SQLite 快照；无向下回滚脚本或含 `DROP`/`TRUNCATE`/强制 reset 时阻断并需二次确认 |
| **`PP-03`** | **应用层业务安全债**（缺后端鉴权、越权 IDOR、无限流防刷爆账单、SQLi/XSS/上传漏洞） | **`MVP`**（上线前静态/启发式安全体检门禁）<br>→ **`P1`**（自动化路由-鉴权矩阵与动态安全探针） | `coach-verifier` Axis 2 审查、`/dc-ceshijiaofu` / `/dc-qa` 第 5 维安全排查 | `kit/agents/codex/coach-verifier.toml`、`kit/agents/cursor/coach-verifier.md`、`qa-kit/tools/qa-check.mjs`、`qa-kit/skills/dc-ceshijiaofu/SKILL.md` | `qa-kit/tools/security-gate.mjs` `[Planned v2]` + `qa-check.mjs --security` `[Planned v2]` | 每个敏感写/查路由均有鉴权与属主校验标记；计费/LLM/短信/上传接口具备限流与文件白名单检查；高危项自动升级为 `P0`/`P1` 缺陷 |
| **`PP-04`** | **三方服务集成与非 Web 分发**（OAuth/支付/Webhook/OSS 配置；小程序/桌面安装包/浏览器插件/App 打包） | **`P1`**（三方服务回调/签名/OSS CORS 核对）<br>→ **`P2`**（非 Web 多端分发打包门禁） | `continue.mjs env-wizard`、`.env` 检测到三方 Key、`02-spec-propose` 声明非 Web 端 | `kit/tools/lib/env-wizard.mjs`（`parseEnvKeysSafe`、`buildEnvWizard`）、`kit/tools/continue.mjs`、`kit/tools/doctor.mjs` | `kit/tools/lib/env-wizard.mjs`（`P1` 扩展三方 Webhook/OAuth/OSS 核对项）+ `kit/tools/packaging-gate.mjs` `[Planned v2]` | 三方 Webhook 均存在验签与幂等键；OSS 桶策略非公开可写且 `<REDACTED>` 零泄露；非 Web 端通过包体积/权限/签名清单 |
| **`PP-05`** | **视觉/UI 精确表达与防 AI 味**（参考图、视觉批注、Design Token 规范、响应式验收） | **`MVP`**（`prototype.html` Token 与防 AI 味清单）<br>→ **`P1`**（参考图对比、区域批注与多断点自动化验收） | `02-spec-propose` 门禁 2（`ui` 类）、`board.mjs` `/preview/<slug>`、`/dc-ceshijiaofu` Web 实操 | `kit/tools/spec-check.mjs`、`kit/tools/board.mjs`（`/preview/<slug>` CSP 沙盒）、`qa-kit/skills/dc-ceshijiaofu/SKILL.md` | `kit/tools/ui-lint.mjs` `[Planned v2]`（`MVP` Token/防 AI 味）+ `board.mjs` `[Planned v2]` 区域批注 API + `qa-kit/tools/visual-audit.mjs` `[Planned v2]`（`P1` 多断点验收） | `prototype.html` 通过零 CDN 与 `ui-lint.mjs` 校验；`visual-audit.mjs` 验证 `375px`/`768px`/`1440px` 无横向滚动溢出与对比度达标 |
| **`PP-06`** | **API 与框架版本幻觉**（锁文件版本锚定、官方最新签名核验） | **`MVP`**（`package.json`/锁文件/Manifest 版本锚定与废弃 API 静态拦截）<br>→ **`P1`**（实时官方文档/类型定义签名核验） | `02-spec-propose` 架构门禁、`coach-worker` 编码前后、`06-bug-fix` 第 2 轮 `attack-the-premise` | `kit/tools/doc-sync.mjs`（`truthSources` 清单识别）、`kit/agents/*/coach-worker.*`、`kit/skills/06-bug-fix/SKILL.md` | `kit/tools/version-guard.mjs` `[Planned v2]`（锁文件读取 + API 导入/签名交叉核对） | 变更引入的所有包与 API 均命中真实锁文件版本或本地 `.d.ts` / 官方文档签名，禁止编造不存在的方法或混用跨大版本写法 |
| **`PP-07`** | **Token 成本与长对话上下文腐化**（透明 HUD、模型分级、`G1`/`G4` 换会话） | **`MVP`**（`metered`/`estimated` HUD、S/M/L 模型分级建议、`G1`/`G4` 轮换）<br>→ **`P2`**（跨项目成本预算与智能路由分析） | 每次 `model.usage` / `prompt.submitted` / `tool.after`、进入 `00-auto-router` S/M/L 分流时 | `kit/tools/progress.mjs`、`kit/tools/board.mjs`、`kit/skills/00-auto-router/SKILL.md`、`kit/skills/08-subagent-dispatch/SKILL.md` | `kit/tools/lib/steward-engine.mjs` `[Planned v2]` + `kit/tools/steward.mjs` `[Planned v2]`（`G1`+`G4`）+ Hub `GET /api/hub/summary` `contextCapacity` 字段 | HUD 清晰标明 `contextCapacity`（`metered` 或 `estimated`，附 `maxTurns: 24, maxFiles: 12, maxChurnLines: 900, maxRetries: 4` 分母），无虚构 `$`；`>=70%` 预警、`>=85%` 生成 `.dev-coach/handoffs/*.md` |
| **`PP-08`** | **Day 0 环境启动门槛**（Node/Git/Python/镜像、Windows 权限、UTF-8/CRLF、端口冲突） | **`MVP`**（全量 Day 0 诊断与一键人话修复向导） | 首次运行 `install.mjs` / `bootstrap.mjs`、`/dc-init`、`doctor.mjs`、`board.mjs` 启动前 | `kit/tools/doctor.mjs`、`kit/tools/lib/env-wizard.mjs`、`kit/tools/lib/continue-detect.mjs`、`.gitattributes` | `doctor.mjs --day0` `[Planned v2]` + `env-wizard.mjs` Day 0 诊断规则扩展 | Node(`>=18`)/Git/Python/包管理器均可用；Windows `ExecutionPolicy` 与换行编码提示通过；端口占用给出准确 PID 与释放/换端口方案 |
| **`PP-09`** | **中后期架构腐化、渐进重构与性能减负**（热点识别、耦合度预算、Strangler 重构、N+1/Bundle 探针） | **`MVP`**（复用 `doc-sync.mjs hotspots` 与 `legacy-archive.mjs` 预警）<br>→ **`P2`**（耦合度门禁、渐进重构车道与性能/N+1/Bundle 探针） | `04-spec-archive` 里程碑收尾、`/dc-tongbu`、`board.mjs` `GET /api/health`、`/dc-ceshijiaofu` | `kit/tools/doc-sync.mjs`（`inspectHotspots`）、`kit/tools/legacy-archive.mjs`、`kit/tools/board.mjs`（`/api/health`） | `kit/tools/perf-and-arch-check.mjs` `[Planned v2]` + `02-spec-propose` Strangler 重构车道模板 | 热点文件（`>=450` 行 / 高频改动 / 高分支）收尾必有预警与 `backlog.md` 登记；`P2` 期单包体积/N+1 查询/接口延迟基线零退化 |

---

## 2. 分痛点深度工程方案（`PP-01` – `PP-09`）

---

### `PP-01`：上线最后一公里（部署平台、域名/HTTPS/CORS、线上日志与 SQLite 上云坑）

#### ① 新手典型翻车场景与根因
1. **本地 SQLite 上云丢数据陷阱**：本地开发用 SQLite 文件（`dev.db` / `sqlite3` / `better-sqlite3` / `prisma` `provider = "sqlite"`），直接部署到 Vercel Serverless、Cloudflare Workers 或无持久化卷（Volume）的容器后，每次冷启动或重新部署数据库直接清空。
2. **CORS 与 HTTPS 混合内容翻车**：本地全走 `http://localhost:3000` 一切正常，上线绑定自定义域名后出现 CORS 跨域阻断、Cookie `SameSite`/`Secure` 失效、或 Nginx/Caddy 反向代理未透传 `X-Forwarded-Proto` 导致无限重定向或 OAuth 回调变成 `http://`。
3. **环境变量漏配与线上白屏无日志**：忘记把 `.env` 变量填入 Vercel/Cloudflare/Docker Compose 后台，线上报错后新手不知道去哪里看容器日志或平台 Runtime Log，直接把含真实密钥的日志贴进对话框。

#### ② 分期范围
- **`MVP`**：上线前静态与配置门禁（SQLite / 本地磁盘写入选型预警、`.env` vs 生产配置差集核对、CORS / 反代 / Dockerfile 基础体检）。
- **`P1`**：Vercel / Cloudflare / Docker / VPS 一键预检与线上域名/HTTPS/TLS/CORS/日志自动探测（输出 `<REDACTED>` 脱敏排障摘要）。

#### ③ 触发时机与宿主挂载点
- **架构期拦截**：`02-spec-propose` 门禁 3（`architecture.md`）检测到新增数据库或部署配置时；
- **交付前总检**：`/dc-ceshijiaofu`（`/dc-qa`）第 2 步环境/配置体检与第 5 维兜底安全排查；
- **主动指令**：桌宠/看板点击「上线前自检」调用 `node .dev-coach/scripts/deploy-gate.mjs --json` `[Planned v2]`。

#### ④ 复用 v1.1 能力与新增接口边界
- **复用**：`kit/tools/lib/env-wizard.mjs`（`inspectEnvFileDiff` 检查真实 `.env` 键名清单）、`kit/tools/doctor.mjs`、`qa-kit/tools/qa-check.mjs`（`P0`/`P1` 结论硬门禁）、`kit/tools/doc-sync.mjs`（`collectTruthSources` 识别 `Dockerfile`/`docker-compose.yml`/`schema.prisma`）。
- **新增接口**：
  - `kit/tools/deploy-gate.mjs` `[Planned v2]`：`--check-storage`、`--check-cors-tls`、`--target-platform vercel|cloudflare|docker|vps`、`--probe-url <https://...>`（`P1`）、`--json`；
  - `qa-kit/tools/qa-check.mjs` `[Planned v2]`：新增可选 `--deploy-audit` 标志，将 `deploy-gate.mjs` 阻塞项映射为 `P0`/`P1` 缺陷条目。

#### ⑤ 核心闭环方案
1. **本地 SQLite 与临时文件系统探测（`MVP`）**：扫描 `package.json`、`prisma/schema.prisma`、`drizzle.config.*`、`pyproject.toml` 与本地 `fs.writeFile` 上传目录；若目标部署形态为无状态 Serverless（如存在 `vercel.json` / `wrangler.toml`）或容器无挂载 Volume（`Dockerfile` 未配合持久化挂载），直接阻断并给出大白话选型卡：**A. 改用云端托管库（Postgres / Turso / D1） / B. VPS + Docker 挂载持久化卷 / C. 明确仅本地运行不部署无状态平台**。
2. **域名 / HTTPS / TLS / 反向代理 / CORS 核对（`MVP` 静态 -> `P1` 实测）**：
   - 检查硬编码 `localhost` / `127.0.0.1`、检测 `Access-Control-Allow-Origin: *` 与 `credentials: true` 冲突、检查反向代理（Nginx/Caddy/Cloudflare）配置模板中是否包含 `X-Forwarded-Proto` 与 `trust proxy`；
   - `P1` 对 `--probe-url` 执行真实 TLS 证书有效期、HTTP->HTTPS 重定向及 `OPTIONS` 预检头校验。
3. **线上日志脱敏排障引导（`P1`）**：针对 Vercel CLI / `wrangler tail` / `docker logs` / `journalctl` 提供标准化只读抓日志命令，并通过 `secret-scrub.mjs` `[Planned v2]` 自动将日志中的 Token/DSN 替换为 `<REDACTED>` 后交由 `06-bug-fix` 定位。

#### ⑥ 闭环校验点
- 存在 `vercel.json` 或 `wrangler.toml` 且同时使用本地 SQLite 文件路径时，`deploy-gate.mjs --json` 必须返回 `ok: false` 与 `storageTrap: "ephemeral-sqlite"`（退出码 `1`）。
- 线上探针（`P1`）验证目标域名 HTTPS 200、CORS 允许源非违规通配且线上返回无敏感堆栈泄露。

---

### `PP-02`：真实数据安全（迁移前快照、可逆迁移护栏与防误删库）

#### ① 新手典型翻车场景与根因
1. AI 为解决数据库报错，直接执行 `prisma migrate reset`、`drizzle-kit push --force`、`DROP TABLE` 或重写初始化脚本清掉真实测试/用户数据。
2. 改字段类型或删列时只有正向 SQL，上线发现兼容问题时无法回滚，且事先没有本地/线上数据备份。

#### ② 分期范围
- **`MVP`**：高危 DDL/清库命令实时拦截（联动 `G5`）、本地数据库（SQLite 文件及本地 Postgres/MySQL `dump`）迁移前强制快照、迁移脚本可逆性静态检查。
- **`P1`**：Staging 环境迁移空跑（dry-run）与快照恢复演练自动校验。

#### ③ 触发时机与宿主挂载点
- `tool.before` / `file.edited`（通过 `steward.mjs` `[Planned v2]` `G5_LOOP_SCOPE_BREAKER` 拦截）；
- 任何变更触及 `prisma/`、`migrations/`、`*.sql`、`drizzle*` 或 `alembic/` 目录时。

#### ④ 复用 v1.1 能力与新增接口边界
- **复用**：`kit/tools/checkpoint.mjs`（代码检查点与 `.dev-coach/backups/` 机制）、`kit/tools/doc-sync.mjs`（`*.sql` / `schema.prisma` / `drizzle.config.*` 识别）、`kit/skills/07-time-machine/SKILL.md`、`kit/tools/progress.mjs alert --level breaker`。
- **新增接口**：
  - `kit/tools/db-guard.mjs` `[Planned v2]`：子命令 `snapshot --db <url-or-sqlite-path> [--json]`、`verify-migration --dir <migrations> [--json]`、`inspect-command "<cmd>" [--json]`；
  - 快照落盘路径：`.dev-coach/db-snapshots/<timestamp>-<name>.{sqlite,sql}.bak` + `SHA256SUMS`（属于统一的 v2 6 项 `RUNTIME_EXCLUDE_FILES` 与 `stealth` `.git/info/exclude` 排除清单：`steward-inbox.json`、`steward-inbox.md`、`steward-state.json`、`handoffs/`、`db-snapshots/`、`version-lock-summary.json`，确保 `checkpoint.mjs` 永不将其提交进 Git 历史）。

#### ⑤ 核心闭环方案
1. **破坏性操作硬拦截（`MVP`）**：内置高危模式库（`DROP DATABASE|TABLE|SCHEMA`、`TRUNCATE`、无 `WHERE` 的 `DELETE FROM`、`prisma migrate reset`、`--force-reset`、`--accept-data-loss`、以及清库重建类 `seed`）。在 `preToolIntercept: true` 时同步拒绝执行；在降级模式下于编辑/生成脚本后立刻弹出 `G5` 红灯并阻止勾选 `plan.md`。
2. **迁移前真实数据快照（`MVP`）**：执行任何 Schema 迁移前，先引导或自动调用 `db-guard.mjs snapshot` `[Planned v2]`：
   - 对 SQLite 使用安全只读副本（`VACUUM INTO` 或文件锁一致性复制 + SHA-256 校验）；
   - 对连接串（值脱敏 `<REDACTED>`）调用对应客户端做结构+数据导出（若无客户端工具则给出明确人话导出命令，未生成有效快照前禁止继续）。
3. **可逆迁移护栏（`MVP` -> `P1`）**：检查新增迁移目录是否包含对称回滚语句（`down.sql` / `downgrade()`）或不可逆操作标注（`DROP COLUMN` 需先经历“停写过渡期”或备份表），`P1` 在 Staging 副本上执行 `up -> down -> up` 幂等验证。

#### ⑥ 闭环校验点
- 拦截测试：传入 `npx prisma migrate reset --force` 给 `db-guard.mjs inspect-command --json` 必须返回 `blocked: true, severity: "critical"`；
- 快照测试：存在真实 SQLite 文件时，迁移门禁仅在 `.dev-coach/db-snapshots/` 出现最新且非空的校验和记录后才放行，且 `checkpoint.mjs` 绝不将快照文件提交进 Git 历史。

---

### `PP-03`：应用层业务安全债（缺鉴权、越权 IDOR、无限流、注入与上传漏洞）

#### ① 新手典型翻车场景与根因
1. AI 写出的后端 API 只在前端隐藏了按钮，后端路由完全没挂载鉴权中间件，任何人用 `curl` 就能调管理接口。
2. **越权（IDOR）**：接口只检查了“是否登录”，没检查 `order.userId === currentUser.id`，改个 URL 参数就能看别人订单。
3. **无速率限制防刷爆账单**：调用大模型 API、发短信验证码、图片生成或支付创建接口没有 IP/用户级 Rate Limit，上线后被脚本刷空额度。
4. **注入与文件上传漏洞**：拼接字符串拼 SQL、未转义渲染富文本 XSS、文件上传未校验真实 MIME/魔数与路径穿越（`../`）。

#### ② 分期范围
- **`MVP`**：纳入 `qa-kit` 与 `coach-verifier` Axis 2 的上线前静态/启发式安全体检门禁（零第三方依赖规则引擎）。
- **`P1`**：自动提取项目路由表生成「路由-鉴权-属主矩阵」，并通过无头/HTTP 探针执行未登录访问与跨账号 IDOR 动态实测。

#### ③ 触发时机与宿主挂载点
- `03-spec-apply` 收尾阶段的 `coach-verifier`（Axis 2 Standards 独立审查）；
- `/dc-ceshijiaofu`（`/dc-qa`）第 5 维「安全/配置隐患」；
- 上线前独立执行 `node .dev-coach/scripts/qa-check.mjs --security` `[Planned v2]`。

#### ④ 复用 v1.1 能力与新增接口边界
- **复用**：`qa-kit/skills/dc-ceshijiaofu/SKILL.md`（只测不改 + 报告与缺陷单）、`qa-kit/tools/qa-check.mjs`（`P0`/`P1`/`P2` 门禁规则）、`kit/agents/*/coach-verifier.*`。
- **新增接口**：
  - `qa-kit/tools/security-gate.mjs` `[Planned v2]`：纯 ESM 静态路由/AST 模式扫描器 + 动态探针客户端（`P1`），输出标准可机读缺陷列表（兼容 `qa-check.mjs` `- [ ] [P0] SEC-001 ...` 格式）。

#### ⑤ 核心闭环方案
1. **5 类高危业务漏洞基线规则（`MVP`）**：
   - `SEC-AUTH`：识别 `POST/PUT/PATCH/DELETE` 及非公开 `GET` 路由是否显式挂载 auth guard/middleware（允许通过注释/清单白名单显式声明 `@public-route`）；
   - `SEC-IDOR`：识别接收 `:id` / `userId` / `accountId` 参数的数据库查询，核对查询条件或后续守卫是否包含当前登录主体约束；
   - `SEC-RATELIMIT`：识别包含 AI SDK 调用、邮件/短信发送、文件上传、登录注册路由的项目是否配置限流中间件或并发配额；
   - `SEC-INJECTION`：扫描字符串模板拼接 SQL（`` `SELECT ... ${...}` ``）、`dangerouslySetInnerHTML` / `v-html` / `innerHTML` 未清洗、以及 `exec(`/`spawn({ shell: true })` 拼接用户输入；
   - `SEC-UPLOAD`：扫描 `multer`/`formidable`/文件写入逻辑，核查大小上限、扩展名/MIME 白名单、随机文件名重命名与路径边界校验。
2. **动态安全探针（`P1`）**：基于 `doc-sync.mjs` 扫描出的 OpenAPI 或路由源码，向未授权/低权限测试账号发送请求，实证越权返回非 `401/403` 时直接生成 `P0` 缺陷单，遵循 `dc-ceshijiaofu`「只测不改，用户确认后再切 `06-bug-fix` 修复」。

#### ⑥ 闭环校验点
- 当测试项目存在未鉴权写接口或拼接 SQL 漏洞时，`security-gate.mjs --json` 检出对应 `file:line` 并标记 `P0`，且 `qa-check.mjs --require-pass` 强制拦截（退出码 `1`，结论强制为 `暂不建议交付`）。

---

### `PP-04`：三方服务集成与非 Web 分发

#### ① 新手典型翻车场景与根因
1. **三方服务后台配置失配**：代码写好了登录（OAuth）、支付（Stripe/微信/支付宝）或对象存储（OSS/S3），但平台控制台忘了填回调域名（Redirect URI）、Webhook 没验签名（伪造回调直接把订单改已支付）、没做幂等（重复回调发两次货）、或 OSS Bucket 开成公有读写/没配 CORS 导致前端直传失败。
2. **非 Web 形态分发踩坑**：微信小程序忘了配合法请求域名或主包超 2MB；Electron/Tauri 桌面应用打包缺签名提示“已损坏”或本地数据写进只读安装目录；浏览器插件 MV3 违反 CSP 内联脚本限制；移动端 App 缺少隐私权限声明被拒审。

#### ② 分期范围
- **`P1`**：三方服务集成向导（扩展 `env-wizard.mjs` 与 `continue.mjs env-wizard` 覆盖 OAuth / 支付 / Webhook / OSS 配置核对与验签检查）。
- **`P2`**：非 Web 分发（小程序 / 桌面安装包 Electron & Tauri / 浏览器插件 MV3 / 移动 App）打包与上架前合规门禁。

#### ③ 触发时机与宿主挂载点
- **`P1`**：`continue.mjs env-wizard`、`02-spec-propose` 架构确认（接入三方服务时）、`/dc-ceshijiaofu`；
- **`P2`**：项目配置识别到特定构建产物（`manifest.json` MV3、`project.config.json` 小程序、`tauri.conf.json`/`electron-builder`、`app.json`/`Capacitor`/`React Native`）时自动触发。

#### ④ 复用 v1.1 能力与新增接口边界
- **复用**：`kit/tools/lib/env-wizard.mjs`（`parseEnvKeysSafe`、`buildEnvWizard`、`SECRET_KEY_NAME_RE`）、`kit/tools/continue.mjs`、`kit/tools/doctor.mjs`。
- **新增接口**：
  - `kit/tools/lib/env-wizard.mjs`（`P1` 扩展）：新增 `buildThirdPartyChecklist(envKeys, codeSignals)`，输出分平台后台配置核对卡（所有密钥占位统一 `<REDACTED>`）；
  - `kit/tools/packaging-gate.mjs` `[Planned v2]`（`P2`）：针对非 Web 端执行 `--platform miniprogram|desktop|extension-mv3|mobile` 打包体检。

#### ⑤ 核心闭环方案
1. **三方服务 4 件套闭环（`P1`）**：
   - **OAuth**：核对本地/生产 Redirect URI 与 `STATE` 防 CSRF 参数；
   - **支付与 Webhook**：静态校验 Webhook 处理路由必须验证签名 Header（如 `stripe-signature` / 微信签名头）+ 验重幂等键（`eventId` / `out_trade_no` 去重表）；
   - **OSS/S3**：生成最小权限 CORS JSON 模板与“前端直传仅限预签名 URL，严禁前端暴露永久 AK/SK”检查；
   - **Webhook 本地调试指引**：提供内网穿透（如 Cloudflare Tunnel / ngrok）调试步骤与回调验签自测用例模板。
2. **非 Web 分发专属检查（`P2`）**：
   - 小程序：主包体积阈值（`< 2MB`）、`request` 合法域名清单、禁用测试号校验提醒；
   - 桌面应用（Electron/Tauri）：`app.getPath('userData')` / `appDataDir` 用户数据目录写入检查（禁止写入程序安装目录）、自动更新清单与代码签名状态提示；
   - 浏览器插件（MV3）：`manifest_version: 3` 合规性、禁用远程代码执行、最小权限 `permissions` 审查；
   - 移动 App：包名/Bundle ID、版本递增、相机/相册/定位等隐私用途文案完整性检查。

#### ⑥ 闭环校验点
- `P1`：若项目含支付 Webhook 路由但缺少签名校验调用，`security-gate.mjs` / `env-wizard` 核对报告标记 `P0` 阻断；
- `P2`：对应端打包前运行 `packaging-gate.mjs --platform <type> --json` 退出码为 `0`，输出平台专属上架检查单。

---

### `PP-05`：视觉 / UI 精确表达与防 AI 味（Design Token、参考图批注与响应式验收）

#### ① 新手典型翻车场景与根因
1. **“AI 味”千篇一律（AI Slop）**：不管什么业务，AI 一律生成紫蓝渐变背景 + 发光边框 + 3 个假数据 KPI 卡片 + 大量无意义 Emoji + 按钮点下去没反应。
2. **描述失真与多端错位**：新手说“这里偏右一点、字小一点”，AI 听不懂具体元素；桌面端看着还行，手机窄屏（375px）直接横向撑破或按钮重叠。

#### ② 分期范围
- **`MVP`**：在 `02-spec-propose` 的 `prototype.html`（沙盒预览）与 `board.mjs` `/preview/<slug>` 中建立 **Design Token 契约** 与 **防 AI 味静态检查清单**。
- **`P1`**：支持上传参考图视觉对齐、在 `board.mjs` 预览沙盒内进行可视区域点选批注回传、以及在 `qa-kit` 中执行 Playwright/DevTools 多断点响应式与对比度自动化验收。

#### ③ 触发时机与宿主挂载点
- **`MVP`**：`02-spec-propose` 门禁 2（当 `原型需求: 界面原型` 时）、`spec-check.mjs --stage prototype`；
- **`P1`**：`board.mjs` `/preview/<slug>` 交互审批、`/dc-ceshijiaofu` Web 实操探测。

#### ④ 复用 v1.1 能力与新增接口边界
- **复用**：`kit/tools/spec-check.mjs`（`prototype.html` 存在性与非空校验）、`kit/tools/board.mjs`（`/preview/<slug>` CSP 沙盒内嵌预览）、`qa-kit/skills/dc-ceshijiaofu/SKILL.md`（`@playwright/mcp` / `chrome-devtools-mcp` / `Midscene` 自动探测与 `qa/reports/artifacts/` 截图留证）。
- **新增接口**：
  - `kit/tools/ui-lint.mjs` `[Planned v2]`（`MVP` 静态 HTML/CSS 扫描，检验零外部 CDN、Design Token CSS 变量声明与 AI Slop 反模式）；
  - `board.mjs` `[Planned v2]`（`P1`）：`POST /api/preview/:slug/annotations`（记录用户点击坐标/DOM 选择器 + 白话批注，生成结构化修改卡推回 `steward-inbox.json`）；
  - `qa-kit/tools/visual-audit.mjs` `[Planned v2]`（`P1` 多断点响应式与对比度自动化验收工具，驱动 Playwright / DevTools 检测视口溢出、点击热区与文本对比度并落盘截图）。

#### ⑤ 核心闭环方案
1. **Design Token + 防 AI 味静态门禁（`MVP`）**：
   - `prototype.html` 必须在 `:root` 声明明确的色彩、字体、间距、圆角 Token，禁止硬编码杂乱色值与外部 CDN；
   - `ui-lint.mjs` `[Planned v2]` 检出 AI 味高发项：过度紫蓝渐变堆砌、未绑定真实交互的装饰性数字卡片、占位 `Lorem ipsum` / 假邮箱/假手机号、核心功能按钮使用 Emoji 充当唯一图标等，在门禁 2 阶段即打回优化。
2. **参考图对齐与视觉批注（`P1`）**：
   - 允许用户在 `specs/active/<slug>/refs/` 放置参考截图，在 `prototype.md` 提炼色板/排版/信息密度约束；
   - 在 `board.mjs` `/preview/<slug>` 中开启“点一下留批注”模式，把用户自然语言批注精确绑定到元素语义与截图区域，避免重复全盘重写 UI。
3. **响应式与可访问性验收（`P1`）**：
   - 在 `dc-ceshijiaofu` 中调用 `qa-kit/tools/visual-audit.mjs` `[Planned v2]`（协同无头浏览器）依次在 `375x812`（手机）、`768x1024`（平板）、`1440x900`（桌面）视口检测 `document.documentElement.scrollWidth <= window.innerWidth`（零横向溢出）、交互元素最小可点击尺寸与基础文本对比度，并将截图落盘 `qa/reports/artifacts/`。

#### ⑥ 闭环校验点
- `MVP`：含外链 CDN 或缺失 `:root` Design Token 的 `prototype.html` 无法通过 `ui-lint.mjs --json` `[Planned v2]`；
- `P1`：`visual-audit.mjs --json` `[Planned v2]` 生成 3 个标准断点视口截图且零横向溢出与对比度违规。

---

### `PP-06`：API 与框架版本幻觉（锁文件版本锚定与官方文档实时对齐）

#### ① 新手典型翻车场景与根因
1. AI 凭训练记忆混用跨大版本 API（例如 Next.js App Router 与 Pages Router 混写、Tailwind v3 配置写进 v4、Zod/Prisma/React Router/SQLAlchemy v1 vs v2 语法混用）。
2. 调用了根本不存在的第三方 SDK 方法或已废弃参数，在 `06-bug-fix` 里反复靠猜打补丁陷入死循环。

#### ② 分期范围
- **`MVP`**：编码前/中静态版本锚定（从真实 Manifest 与 Lockfile 锁定已安装确切版本 + 本地类型/包导出探测 + 常见跨版本幻觉规则检查）。
- **`P1`**：对接官方包注册表 / 官方文档（或本地 MCP 文档源）进行实时 API 签名与变更日志核验。

#### ③ 触发时机与宿主挂载点
- `02-spec-propose` 门禁 3（`architecture.md` 写明真实锁定的技术栈主版本）；
- `coach-worker` 编码前上下文注入与编码后 `coach-verifier` 检查；
- `06-bug-fix` 第 2 轮触发 `attack-the-premise` 时强制核对“调用的 API 在当前安装版本中是否真实存在”。

#### ④ 复用 v1.1 能力与新增接口边界
- **复用**：`kit/tools/doc-sync.mjs`（`collectTruthSources` 识别 `package.json`、`pyproject.toml`、`requirements*.txt`、`go.mod`、`Cargo.toml`）、`kit/agents/*/coach-worker.*`、`kit/skills/06-bug-fix/SKILL.md`。
- **新增接口**：
  - `kit/tools/version-guard.mjs` `[Planned v2]`：`snapshot`（提取当前仓库实际安装主/次版本号写入 `.dev-coach/version-lock-summary.json`）、`check-imports [--files ...] [--json]`（验证导入的包名均存在于 Manifest 中、非幻觉包，且无跨版本禁用语法）。`.dev-coach/version-lock-summary.json` 同步纳入统一的 v2 6 项 `RUNTIME_EXCLUDE_FILES` 与 `stealth` `.git/info/exclude` 排除清单（与 `steward-inbox.json`、`steward-inbox.md`、`steward-state.json`、`handoffs/`、`db-snapshots/` 保持一致），确保 `checkpoint.mjs` 永不将其提交或阻塞。

#### ⑤ 核心闭环方案
1. **锁文件与本地导出真相锚定（`MVP`）**：
   - 解析 `package.json` + `package-lock.json`/`pnpm-lock.yaml`/`yarn.lock`（或 Python `pyproject.toml`/`requirements*.lock`），生成轻量只读版本摘要卡注入 `coach-worker` 任务简报；
   - 若项目存在 `node_modules/<pkg>/` 或 `.venv/`，静态/只读检查导入子路径与导出符号是否真实存在于本地安装包的 `package.json#exports` / `.d.ts` 中，从源头杜绝“不存在的导入路径”。
2. **高发跨版本幻觉规则库与前提证伪联动（`MVP`）**：
   - 对已知高频大版本断裂（如 React 19、Next.js 15/16、Tailwind v4、Express 5、Pydantic v2、SQLAlchemy 2）建立轻量提示卡；一旦 `coach-worker` 连续 2 轮报 `TypeError: xxx is not a function` 或 `Module not found`，`G5` 强制要求执行 `version-guard.mjs check-imports` 作为 `attack-the-premise` 证伪第一步。
3. **官方最新文档实时对齐（`P1`）**：
   - 在联网且用户允许时，对新引入或报错的库方法检索官方 Registry/文档签名，并缓存脱敏后的 API 契约摘要到 `specs/current/`，防止后续会话再次踩坑。

#### ⑥ 闭环校验点
- 引用未在 `package.json` / `pyproject.toml` 声明的依赖包或不存在的本地导出路径时，`version-guard.mjs check-imports --json` 返回非 `0` 并精准指出缺失符号与当前锁定的真实版本号。

---

### `PP-07`：Token 成本与长对话上下文腐化

#### ① 新手典型翻车场景与根因
1. 长对话聊到第 30 轮后，AI 开始“失忆”：忘了前面定的规则、重写刚刚修好的代码、越改越乱；新手完全不知道上下文快满了，也不知道已经烧了多少开销。
2. 改一个按钮文案这种 1 分钟小事，全程用最贵最慢的重型推理模型全仓扫描，浪费时间和费用。

#### ② 分期范围
- **`MVP`**：桌宠与共享总看板实时透明 HUD（严格区分 `metered` 与 `estimated` 置信度及显式 `maxProxyBudget` 分母）、S/M/L 车道模型分级建议、与 `G1_CAPACITY_FOCUS` + `G4_SESSION_HANDOFF` 联动换会话。
- **`P2`**：跨项目多日成本预算告警、里程碑级返工率/耗时归因分析与智能模型路由策略。

#### ③ 触发时机与宿主挂载点
- 每次 `AgentAdapter` 上报 `model.usage`、`prompt.submitted`、`tool.after`；
- `00-auto-router` 判定 S / M / L 风险车道时。

#### ④ 复用 v1.1 能力与新增接口边界
- **复用**：`kit/tools/progress.mjs`、`kit/tools/board.mjs`、`kit/skills/00-auto-router/SKILL.md`（S/M/L 分级）、`kit/skills/08-subagent-dispatch/SKILL.md`（`coach-explorer`/`coach-worker`/`coach-verifier` 分工）。
- **新增接口**：
  - `kit/tools/lib/steward-engine.mjs` `[Planned v2]` + `kit/tools/steward.mjs` `[Planned v2]` 内置 `G1` 计量器与模型分级建议引擎；
  - Hub API `GET /api/hub/summary` 返回每个项目的统一 `contextCapacity` 字段：`{ mode: "metered"|"estimated", ratio, badge: "GREEN"|"SOFT_WARN"|"HARD_ROTATE", confidence: "metered"|"estimated", tokensUsed?, tokenLimit?, proxyDetails?: { turns, maxTurns, filesTouched, maxFiles, churnLines, maxChurnLines, retries, maxRetries } }`（代理默认分母固定为 `maxTurns: 24, maxFiles: 12, maxChurnLines: 900, maxRetries: 4`）。

#### ⑤ 核心闭环方案
1. **诚实透明双轨 HUD（`MVP`）**：
   - 当适配器 `usageMetrics: true`（如 `ClaudeCode`）时，在 `contextCapacity` 中上报 `tokensUsed` / `tokenLimit`、上下文窗口百分比 `ratio` 与 `confidence: "metered"` 徽章；
   - 当适配器 `usageMetrics: false` 时，明确显示 `confidence: "estimated"` 徽章与 `proxyDetails` 分母（`maxTurns: 24, maxFiles: 12, maxChurnLines: 900, maxRetries: 4`，如 `对话 17/24 轮 · 改动 8/12 文件 · 重试 1/4 次`），**绝不捏造精确 `$` 金额或精确 Token 数字**。
2. **S / M / L 车道模型分级引导（`MVP`）**：
   - **S 级**（`<=2` 文件微调）：推荐轻量快速模型，免走重型多波次编排；
   - **M 级**（单模块）：侦察/简单实现用中量级模型，验证用只读独立模型；
   - **L 级**（架构/跨模块）：架构与 `coach-manager` 统筹用高推理模型，具体独立切片并行分发给 `coach-worker`，减少主会话上下文污染。
3. **70%/85% 优雅轮换闭环（`MVP`）**：见 `02-cross-agent-and-context-steward.md` `G1` 与 `G4`（`70%` 黄灯 `SOFT_WARN` 提醒收尾，`85%` 红灯 `HARD_ROTATE` 自动生成 `.dev-coach/handoffs/<slug>-<timestamp>.md` + 一键 Starter Prompt）。
4. **跨项目预算与分析（`P2`）**：在 `~/.dev-coach-hub/` 汇总各项目周期成本预算与返工热点，提示高耗能返工原因。

#### ⑥ 闭环校验点
- `GET /api/hub/summary` 中所有项目的 `contextCapacity` 字段均严格携带 `confidence`（`"metered"` 或 `"estimated"`）与一致的 `badge`（`GREEN` / `SOFT_WARN` / `HARD_ROTATE`），`estimated` 模式下绝不出现伪造美元数字且完整返回 `proxyDetails`（`24 / 12 / 900 / 4`）；
- 代理或真实比率达到 `0.85` 时必触发 `G4_SESSION_HANDOFF` 并产出交接包。

---

### `PP-08`：Day 0 环境启动门槛（运行环境、网络镜像、Windows 权限、编码与端口）

#### ① 新手典型翻车场景与根因
1. **第一天就卡死**：装完代码发现没装 Node `>=18` 或 Git、Python 缺虚拟环境；或者 `npm install` / `pip install` 因网络超时一直转圈。
2. **Windows 专属高频坑**：PowerShell 默认 `ExecutionPolicy = Restricted` 导致 `npm` / `.ps1` 脚本报错“在此系统上禁止运行脚本”；文件换行 CRLF / UTF-8 BOM 导致脚本或 `.env` 解析异常；本地端口 `4173` / `4174` / `3000` 被僵尸进程占用。

#### ② 分期范围
- **`MVP`**：Day 0 全自动诊断与分步人话引导（零外部依赖，直接作为 `doctor.mjs` 与 `env-wizard.mjs` 的扩展能力落地）。

#### ③ 触发时机与宿主挂载点
- 首次执行 `scripts/install.mjs` / `scripts/bootstrap.mjs`；
- 对话触发 `/dc-init`（`$dc-init`）前置体检；
- 手动运行 `node .dev-coach/scripts/doctor.mjs --day0 [--json]` `[Planned v2]`。

#### ④ 复用 v1.1 能力与新增接口边界
- **复用**：`kit/tools/doctor.mjs`（已有 Node `>=18` 与 Git 检查）、`kit/tools/lib/env-wizard.mjs`（`buildEnvWizard`、`inspectEnvFileDiff`、`checkGitignoreCoversEnv`）、`kit/tools/lib/continue-detect.mjs`（`hasCommandOnPath`、`detectPackageManager`、`detectPythonInstallCommand`）、`.gitattributes`。
- **新增接口**：
  - `kit/tools/doctor.mjs` `[Planned v2]` 新增 `--day0` 参数（兼容已有 `--target`、`--json`、`--fix-codex`）；
  - `kit/tools/lib/env-wizard.mjs` `[Planned v2]` 新增 `inspectDay0Environment(targetDir)`，返回结构化 `day0Diagnostics[]`（每项含 `id`, `status`, `plainSymptom`, `fixCommand`, `requiresAdmin: false`）。

#### ⑤ 核心闭环方案
1. **运行环境与镜像诊断（`MVP`）**：
   - 检查 Node.js（`>=18`）、Git（含 `user.name`/`user.email` 缺失提示）、Python / `pip` / `uv`；
   - 通过纯 Node `https`/`tls` 轻量探测默认 registry 与官方源连通性（超时 3000ms），不通时给出显式确认的镜像切换建议（如 `npm config set registry ...` / `pip -i ...`），且**不擅自修改用户全局配置**。
2. **Windows 终端权限与编码护栏（`MVP`）**：
   - `process.platform === 'win32'` 时只读执行 `powershell -NoProfile -Command "Get-ExecutionPolicy -Scope CurrentUser"`：若为 `Restricted` / `Undefined` 导致 `.ps1` 受阻，给出大白话解释与作用域仅限当前用户（无需管理员权限）的修复命令：`Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned`；
   - 检查项目关键配置与脚本的 UTF-8 BOM 与 CRLF 状态，引导对齐 `.gitattributes` 规范，同时复用 `env-wizard.mjs` 处理 `.env` 去掉 UTF-8 BOM（`^\uFEFF`）与 `.gitignore` 保护。
3. **端口冲突诊断与释放引导（`MVP`）**：
   - `board.mjs`（4173+20 端口扫描）与 Hub（4174）及项目 `package.json` 常用开发端口（3000/5173/8000/8080）启动前做本地 TCP 探测；占用时在 `win32` 通过 `netstat -ano` 映射出占用进程名与 PID，给出「换端口运行」或「确认关闭旧进程」两选一。

#### ⑥ 闭环校验点
- 运行 `node .dev-coach/scripts/doctor.mjs --day0 --json` 在 Windows/macOS/Linux 均返回标准结构化 JSON，包含 `node`、`git`、`networkMirror`、`windowsExecutionPolicy`（win32）、`encodingAndLineEndings`、`portConflicts` 六项状态且含可执行建议。

---

### `PP-09`：中后期从 1 到 100 的架构腐化、渐进重构与性能减负

#### ① 新手典型翻车场景与根因
1. **单文件膨胀成“千行巨无霸”**：Vibe Coding 迭代到第 10 个功能后，`app.js` / `page.tsx` 堆到 1500 行、几十层 `if/else`，改一个按钮影响三个老页面，AI 上下文也装不下整个文件。
2. **隐形性能债集中爆发**：列表页出现数据库 N+1 查询、前端引入重型库导致首屏 Bundle 暴涨数 MB、定时器/事件监听未释放导致内存泄漏。

#### ② 分期范围
- **`MVP`**：复用并强化 `kit/tools/doc-sync.mjs hotspots` 与 `kit/tools/legacy-archive.mjs`，在里程碑收尾（`04-spec-archive`）与看板 `/api/health` 主动预警架构腐化热点并记入 `specs/backlog.md`。
- **`P2`**：引入模块耦合度/复杂度预算门禁、绞杀者模式（Strangler-Fig）渐进重构专用车道，以及 `qa-kit` 中的 N+1 查询、Bundle 体积与响应/内存基线性能探针。

#### ③ 触发时机与宿主挂载点
- **`MVP`**：`04-spec-archive` 收尾、`dc-tongbu`、`board.mjs` `GET /api/health`（已聚合 `inspectHotspots`）；
- **`P2`**：`/dc-ceshijiaofu` 上线前性能专项、以及用户从 `specs/backlog.md` 发起热点模块重构提案时。

#### ④ 复用 v1.1 能力与新增接口边界
- **复用**：`kit/tools/doc-sync.mjs`（`inspectHotspots`：阈值 `minLines: 450`, `churnLines: 250`, `minChurn: 3`, `minBranches: 40`，输出 `hotspotScore`）、`kit/tools/legacy-archive.mjs`（安全扫描与归档无代码引用废弃文件）、`kit/tools/board.mjs`（`/api/health`）。
- **新增接口**：
  - `kit/tools/perf-and-arch-check.mjs` `[Planned v2]`（`P2`）：`--check-budgets`（耦合度/扇入扇出/循环依赖与单文件复杂度预算）、`--check-bundle`（构建产物分块体积告警）、`--probe-n-plus-one`（ORM 查询日志/静态循环内 `await db` 探测）；
  - `02-spec-propose` 增设 `refactor-strangler` 子模板 `[Planned v2]`（`P2`）。

#### ⑤ 核心闭环方案
1. **热点自动发现与无痛登记（`MVP`）**：
   - 在 `04-spec-archive` 收尾与 `Hub /api/hub/summary` 中消费 `inspectHotspots()` 结果；若文件 `hotspotScore` 越过阈值，用人话提示“`<文件>` 已经超过 450 行且近期改了多次，继续往上堆容易改出连锁 Bug”，提供一键记入 `specs/backlog.md`（不打断当前交付）。
2. **绞杀者模式（Strangler-Fig）渐进重构车道（`P2`）**：
   - 严禁“一次性推倒重写”；强制要求：
     1. 先用 `checkpoint.mjs save` 锁定基线，并补齐重构目标行为的回归测试基线（Characterization Tests）；
     2. 走新旧接口并存的包装层逐切片迁移（每次仅迁移 1 个内聚子职责，受 `spec-check.mjs --check-scope` 限制爆炸半径）；
     3. 旧路径零引用后，用 `legacy-archive.mjs` 安全归档退役文件。
3. **性能减负探针（`P2`）**：
   - 静态扫描 `for`/`map` 循环体内的 `await prisma/db/fetch`（N+1 警报）；
   - 构建后检查 `dist/` / `.next/` 产物体积与冗余大依赖提示；
   - 在 `qa-kit` 中对核心列表/接口执行基线压测并比对 P95 响应时间回归。

#### ⑥ 闭环校验点
- `MVP`：`doc-sync.mjs hotspots --json` 检出 `>=450` 行或高频高分支文件并在看板健康面板与 `04-spec-archive` 总结可见；
- `P2`：Strangler 重构里程碑每个切片提交前后回归测试 100% 通过，且 `perf-and-arch-check.mjs --json` 无循环依赖与 N+1 新增告警。

---

## 3. 九大痛点与上下文管家（`G1`–`G5`）、总看板的协同闭环

1. **实时阻断类（`PP-02` 删库、`PP-06` 版本幻觉死循环、`PP-07` 上下文腐化）**：直接挂载到 `steward.mjs` `[Planned v2]` 的 `G1`/`G4`/`G5` 实时管道，事件流秒级上浮至专属项目桌宠与共享总看板（`127.0.0.1:4174`）。
2. **门槛前置类（`PP-05` 防 AI 味、`PP-08` Day 0 启动）**：挂载在 `/dc-init` 与 `02-spec-propose` 门禁 2，确保问题在写业务源码之前被消解。
3. **交付守门类（`PP-01` 上线最后一公里、`PP-03` 业务安全债、`PP-04` 三方与非 Web 分发、`PP-09` 架构与性能）**：统一接入 `coach-verifier` 双轴独立审查与 `qa-kit`（`qa-check.mjs` + `/dc-ceshijiaofu`）作为上线前不可绕过的硬裁判。
