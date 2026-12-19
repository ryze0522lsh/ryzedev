# dc-ceshijiaofu 实操探测规范与标准化报告/缺陷单模板

> 本文件供 `dc-ceshijiaofu` / `dc-qa` 在执行第 3–5 步（界面实操探测、缺陷单分级落盘、报告生成）时按需读取。

---

## 1. 界面实操工具探测与安全边界

- **安全边界（铁律）**：所有浏览器或桌面界面操作**仅限被测目标应用自身窗口与本机测试地址（`127.0.0.1` / `localhost`）**；严禁触碰系统设置、聊天软件、个人文件、真实生产环境或真实支付页面；测试结束后**必须关闭**自行拉起的临时本地服务或被测桌面进程。
- **Web 网页产品**：
  - 探测是否已挂载 `@playwright/mcp`、`chrome-devtools-mcp`、`Midscene` 或宿主内置浏览器工具。
  - **可用时**：拉起本机开发/预览服务，按核心旅程点击按钮、填表单、测空值边界与刷新持久化；采集 Console 红字报错与 Network 4xx/5xx 失败请求，截图保存至 `qa/reports/artifacts/<报告基名>/`。
  - **不可用时**：运行已有 E2E 脚本或本地接口探测，将纯交互与视觉项归入 `## 人工终检清单`，并温和注明可按需在本机配置 `@playwright/mcp` + `chrome-devtools-mcp`（复杂视觉可选 `Midscene.js`）。
- **Windows 桌面客户端**：
  - 探测是否可用 `Windows-MCP` UI Automation、`UI-TARS` 或宿主原生桌面操控。
  - **可用时**：**优先通过 Windows UI Automation 控件树精准定位点击/输入**，仅自绘界面无控件树时降级使用纯视觉 Computer Use；走通核心流程、边界输入与重启持久化，截图保存至 `qa/reports/artifacts/<报告基名>/`。
  - **不可用时**：执行构建与单元/集成测试，将窗口点击/快捷键/排版项归入 `## 人工终检清单`，并温和注明可按需配置 `Windows-MCP`（自绘界面可选 `UI-TARS`）。

---

## 2. 可机读缺陷单格式（`qa/reports/YYYY-MM-DD-defects.md` 与报告内清单）

```markdown
- [ ] [P0] DEF-001 <用白话一句话说清是什么问题>
  - **状态**：待用户确认
  - **复现步骤**：1. ... 2. ...
  - **预期结果**：...
  - **实际结果**：...
  - **证据与位置**：<命令输出摘要 / 相关文件路径>
```

> 缺陷分级：
> - **`P0`（阻断）**：崩溃、白屏、构建失败、主流程走不通、数据丢失/损坏、严重安全隐患 —— 有一条即不能直接交付。
> - **`P1`（严重）**：边界出错、状态错乱、重要回归、误导性错误提示 —— 原则上先修，带病上线须标风险。
> - **`P2`（建议）**：文案错别字、轻微样式瑕疵、非阻断优化建议 —— 可带条件交付或按确认修复。

---

## 3. 完整交付测试报告模板（`qa/reports/YYYY-MM-DD-release-test.md`）

```markdown
# 交付整体测试报告（<项目名称>）

- 测试日期: YYYY-MM-DD
- 测试基准: specs/current/ 权威文档 | specs/current/ 未建档时只读源码推导
- 结论: 建议交付 | 带条件交付 | 暂不建议交付

## 测试基准与范围
- 覆盖模块与核心功能清单：...
- 未归档提案 / 工作区风险提示：...（如无写“无”）

## 自动验证证据
| 检查项 | 执行命令 | 实测结果 | 备注 |
| :--- | :--- | :--- | :--- |
| 文档同步核验 | `node .dev-coach/scripts/doc-sync.mjs check --json` | 同步 / 漂移 / 未配置 | 只读核验，严重漂移记入缺陷单 |
| 构建打包 | ... | 通过 / 失败 / 未配置 | ... |
| 全量测试 | ... | ... | ... |

## 专项测试清单
- 实操工具探测：Web 浏览器工具（已启用 <工具名> / 未检测到，已降级）/ Windows 桌面工具（已启用 <工具名> / 未检测到，已降级 / 不适用）
- 浏览器 Console / Network 异常统计 & 桌面实测摘要：...（不适用时写“不适用”）
- 实测截图留证目录：`qa/reports/artifacts/<报告基名>/`（无截图时写“无”）
- [x] 主链路端到端串联：...
- [x] 空值与边界输入：...
- [x] 刷新/重启持久化：...
- [x] 跨模块联动与回归：...
- [x] 错误兜底与配置安全：...

## 缺陷清单（缺陷单）
<!-- 若无缺陷请直接写“无”；有缺陷严格使用 - [ ] [P0|P1|P2] DEF-001 标题 -->

## 人工终检清单
1. ...
2. ...
3. ...
```

> **结论判定硬规则**：存在未关闭 `P0` 必须为 `暂不建议交付`；无 `P0` 有未关闭 `P1` 不得为 `建议交付`；无 `P0`/`P1` 且必跑验证全通过才可为 `建议交付`。

---

## 4. 项目级可复用本地实操验证剧本模板（`qa/verify-<app>.md`）

> 在 `/dc-init` 或 `/dc-ceshijiaofu`（`/dc-qa`）首次跑通或复测后沉淀/刷新至 `qa/verify-<app>.md`（`<app>` 为项目/模块短英文名，如 `qa/verify-web.md`、`qa/verify-cli.md`），切勿写入 `qa/reports/` 内以免混淆交付报告。

```markdown
# 本地实操验证剧本（<应用名称>）

- 适用项目：`<app>`
- 最近更新：YYYY-MM-DD
- 关联真相：`specs/project.md`、`specs/current/`

## 1. 环境准备与本地启动
- **前置检查**：`.env` 关键变量占位（敏感值统一用 `<REDACTED>` 表示）、依赖是否就绪。
- **启动命令**：`<真实启动命令，如 npm run dev>`
- **访问地址 / 就绪判定**：`<如 http://127.0.0.1:3000，看到某文本或健康检查接口返回 200>`
- **清理收尾**：测完务必关闭自行拉起的临时本地服务进程。

## 2. 核心点测步骤（3~5 条可重复操作）
1. **主链路冒烟**：<操作步骤> → 预期结果：<...>
2. **边界/空值校验**：<操作步骤> → 预期结果：<...>
3. **持久化/重启验证**：<操作步骤> → 预期结果：<...>

## 3. 留证与门禁校验命令
- **离线自检（无需 `.venv`/外部服务即可直接复跑）**：`<如 node --test ... / python -m unittest ...>`
- **依赖运行环境校验（需本机 `.venv`、数据库或外部服务就绪）**：`<如 ./dev check --plan --full / 集成测试命令>`（若 `.venv` 缺失或外置，先按 `continue.mjs env-wizard` 补齐或注明前置路径）
- **文档与交付校验**：`node .dev-coach/scripts/doc-sync.mjs check --json` & `node .dev-coach/scripts/qa-check.mjs --security --deploy-audit`
- **截图与日志留证目录**：`qa/reports/artifacts/<报告基名>/`（严禁留存真实密钥，统一 `<REDACTED>`）
```

---

## 5. 上线前安全与部署专项门禁（`PP-01` / `PP-02` / `PP-03` / `PP-04`）

> 所有探针均遵循「只测不改」，发现问题后按 `- [ ] [P0|P1] SEC-...` 或 `DEF-...` 写入缺陷单与测试报告，等待用户确认后再交由 `06-bug-fix` 修复。

1. **`PP-03` 应用层安全门禁 (`security-gate.mjs`)**：
   - 执行只读扫描：`node .dev-coach/scripts/security-gate.mjs --json`
   - 覆盖 5 类高危基线规则：`SEC-AUTH`（写路由/敏感 GET 缺鉴权，支持 `@public-route` 显式白名单）、`SEC-IDOR`（按 ID 查询/修改缺属主校验）、`SEC-RATELIMIT`（AI/短信/邮件/登录/支付接口缺限流）、`SEC-INJECTION`（SQL 拼接注入 / `dangerouslySetInnerHTML` / `innerHTML` / `exec` 命令注入）、`SEC-UPLOAD`（缺大小/MIME 白名单或原始文件名路径穿越）。
   - 输出 `- [ ] [P0|P1] SEC-001 ...` 缺陷条目；任何 `P0` 项均导致退出码 `1`，交付结论必须为 `暂不建议交付`。
2. **`PP-01` 上线前部署、TLS/CORS 探针与脱敏日志排障 (`deploy-gate.mjs`)**：
   - 静态扫描：`node .dev-coach/scripts/deploy-gate.mjs --json`（可指定 `--target-platform vercel|cloudflare|docker|vps`）
   - 重点拦截：无状态平台（`vercel.json` / `wrangler.toml` / 无持久化卷 `Dockerfile`）误用本地 SQLite（`storageTrap: "ephemeral-sqlite"`，`P0` 阻断）；`Access-Control-Allow-Origin: *` 与 `credentials: true` 冲突（`P0`）；硬编码 `localhost`、反代缺 `X-Forwarded-Proto` / `trust proxy`、`.env` 与 `.env.example` 缺口（密钥统一脱敏为 `<REDACTED>`）。
   - `P1` 线上/预发探针：`node .dev-coach/scripts/deploy-gate.mjs --probe-url https://<域名> --tls-warn-days 14 --json`（检测 HTTP->HTTPS 重定向、TLS 证书有效期、`OPTIONS` 预检 CORS 凭据冲突与 `Vary: Origin`；自签测试环境可加 `--allow-self-signed`）。
   - `P1` 容器/部署日志脱敏排障：`node .dev-coach/scripts/deploy-gate.mjs --logs-file <log-path> --logs-scrub --json`（自动识别端口冲突/缺失环境变量/SQLite 只读/崩溃异常，并将全部敏感凭据替换为 `<REDACTED>`）。
3. **`PP-02` 真实数据、迁移可逆与 Staging 干跑演练 (`db-guard.mjs`)**：
   - 迁移可逆性只读校验：`node .dev-coach/scripts/db-guard.mjs verify-migration --dir <migrations> --json`（要求包含 `down.sql` / `downgrade()` 或 `-- dev-coach:safe-migration` 过渡标记）；
   - `P1` Staging 隔离干跑演练：`node .dev-coach/scripts/db-guard.mjs staging-dry-run --db <sqlite-or-dir> --dir <migrations> --json`（自动克隆至临时隔离目录、生成预迁移快照并校验恢复 SHA-256、演练 `up -> down -> up` 可逆链并自动清理临时目录）；
   - 迁移执行前先引导用户或主流程运行 `db-guard.mjs snapshot --db <sqlite-path>` 生成 `.dev-coach/db-snapshots/` 校验和快照。
4. **`PP-04` 三方服务集成核对 (`doctor.mjs --check-3p`)**：
   - 执行只读核对：`node .dev-coach/scripts/doctor.mjs --check-3p --json`
   - 自动识别 OAuth 回调与 `state`、Stripe/微信/支付宝支付、Webhook 签名头校验（`P0` 阻断缺验签）与幂等去重、OSS/S3 私有 ACL 与预签名直传（严禁 `public-read-write` 或前端永久 AK/SK），生成最小权限 CORS 模板（密钥统一 `<REDACTED>`）。
5. **一键联合交付门禁 (`qa-check.mjs`)**：
   - 运行 `node .dev-coach/scripts/qa-check.mjs --require-pass --security --deploy-audit --json`，将 `security-gate.mjs` 与 `deploy-gate.mjs` 的 `P0` 阻断自动并入交付门槛。

---

## 6. 非 Web 多端分发打包门禁（`PP-04`：`packaging-gate.mjs`）

> 当项目包含小程序、桌面客户端（Electron / Tauri）、浏览器扩展（MV3）或移动端 App（Capacitor / React Native / Expo / Flutter / iOS / Android）时，在 `/dc-ceshijiaofu`（`/dc-qa`）交付验收阶段追加执行本门禁；遵循「只测不改」，所有 `P0` 打包阻断写入缺陷单并由用户确认后再交由 `06-bug-fix` 修复。

### 6.1 执行命令

- 自动探测工程形态：`node .dev-coach/scripts/packaging-gate.mjs --json`
- 显式指定单一或多平台：`node .dev-coach/scripts/packaging-gate.mjs --platform miniprogram|desktop|extension-mv3|mobile --json`

### 6.2 分端核对清单（Checklist）

1. **小程序 (`miniprogram`)**
   - [ ] `project.config.json` / `app.json` 合法且 `appid` 非测试号（`touristappid`）或占位值，无密钥泄露（`<REDACTED>`）。
   - [ ] 主包体积严格 `< 2MB`（`2 * 1024 * 1024` bytes），大资源/非首屏页面已拆分 `subPackages`。
   - [ ] `request` / `uploadFile` / `downloadFile` / `connectSocket` 均使用 `https://` / `wss://` 合法域名（严禁明文 `http://` 与通配符 `*`）。
   - [ ] 隐私合规标识齐全（`__usePrivacyCheck__: true`、定位接口声明 `requiredPrivateInfos`、`permission.*.desc` 非空）。
2. **桌面应用 (`desktop`: Electron / Tauri)**
   - [ ] 用户数据库与配置写入 `app.getPath('userData')`（Electron）或 `app_data_dir()` / `BaseDirectory.AppData`（Tauri），严禁写入只读 `resources` 或程序安装目录。
   - [ ] Electron 强制开启 `contextIsolation: true` 且禁用 `nodeIntegration: false` / `webSecurity: true`。
   - [ ] 严格配置 CSP（Electron `<meta>`/`onHeadersReceived` 或 Tauri `security.csp`，严禁 `'unsafe-eval'`）。
   - [ ] 已核对代码签名与自动更新配置（Electron `publisherName`/`certificateFile`/`publish`，Tauri `updater.pubkey`/`bundle` 签名标识）。
3. **浏览器扩展 (`extension-mv3`)**
   - [ ] `manifest.json` 声明 `manifest_version: 3`，无 MV2 遗留字段（`browser_action`/`background.scripts`）。
   - [ ] `content_security_policy` 为 MV3 对象结构且不含 `'unsafe-eval'` / 远程脚本源，源码无远端 `<script src="http...">` 与 `eval()`。
   - [ ] 遵循最小权限原则：避免无依据声明 `<all_urls>` / `*://*/*`，无过度权限（`debugger`/`webRequestBlocking`）与未使用的冗余权限。
4. **移动 App (`mobile`: Capacitor / React Native / Expo / Flutter / iOS / Android)**
   - [ ] 已配置非占位 `bundleId` / `applicationId` / `package`（非 `com.example.*` / 模板默认包名）。
   - [ ] 已配置规范语义化 `version` 与正整数递增构建号（`buildNumber` / `versionCode` / `CFBundleVersion`）。
   - [ ] 已为声明或调用的相机/相册/定位/麦克风/通讯录/生物识别能力补齐 `Info.plist` / `expo.ios.infoPlist` 隐私用途说明（`NSCameraUsageDescription` 等）。

### 6.3 非 Web 打包审计报告模板（嵌入交付报告或专项记录）

```markdown
## 非 Web 分发打包审计（PP-04）

- 检测命令：`node .dev-coach/scripts/packaging-gate.mjs --platform <平台> --json`
- 识别平台：<miniprogram | desktop | extension-mv3 | mobile>
- 审计结论：<通过 (0 P0) | 阻断 (存在 N 个 P0)>

| 平台 | 核心指标摘要 | P0 阻断数 | P1 提醒数 | 状态 |
| :--- | :--- | :---: | :---: | :---: |
| `<platform>` | `<如 mainPackage=1.2MB / appid=wx... / MV3 / bundleId=...>` | `0` | `0` | 通过 / 阻断 |

### 打包阻断与整改缺陷（PKG-*）
- [ ] [P0] PKG-001 <一句话说明打包阻断原因，如“主包超出 2MB”或“缺少 NSCameraUsageDescription”>
  - **状态**：待用户确认
  - **证据与位置**：`<相关清单或源码文件路径:行号>`
  - **整改建议**：`<packaging-gate.mjs 输出的最小可行建议>`
```
