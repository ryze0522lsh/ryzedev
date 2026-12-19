#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'out',
  '.venv',
  'venv',
  'env',
  '__pycache__',
  '.dev-coach',
  '.dev-coach-tmp',
  'qa',
  'specs',
  'coverage',
  'test',
  'tests',
  '__tests__',
]);

const SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?|py|go|rb|php|java)$/i;
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$|^test_.*\.py$|_test\.(?:py|go)$/i;

const AUTH_SIGNAL_RE =
  /\b(?:auth|requireAuth|authenticate|verifyToken|verifyJwt|jwtAuth|jwt|session|getSession|getServerSession|currentUser|current_user|isAuthenticated|protect|guard|clerkMiddleware|withAuth|login_required|auth_required|Depends\s*\(\s*get_current)\b/i;
const PUBLIC_EXEMPT_RE = /@public-route\b/i;
const SAFE_PUBLIC_PATH_RE = /^\/?(?:api\/)?(?:healthz?|ping|readyz?|status|auth\/login|login|signin|register|signup|logout|webhooks?)(?:\/|$)/i;
const SENSITIVE_GET_PATH_RE = /(?:admin|users?|orders?|billing|payments?|accounts?|profile|settings|invoices?|keys|tokens?)/i;

const RATE_LIMIT_SIGNAL_RE =
  /\b(?:express-rate-limit|rateLimit|rate_limit|rateLimiter|@upstash\/ratelimit|bottleneck|slowapi|fastapi-limiter|Limiter|throttle)\b/i;

const STACKTRACE_LEAK_RE =
  /(?:\bat\s+[A-Za-z0-9_.$<>]+\s+\([^)\r\n]+:\d+:\d+\)|Traceback\s+\(most recent call last\):|\b(?:SQLITE_ERROR|PrismaClientKnownRequestError|PostgresError|SequelizeDatabaseError|QueryFailedError)\b)/i;

const SECRET_SCRUB_PATTERNS = [
  /-----BEGIN (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY-----|$)/g,
  /\b(?:sk-(?:proj-|live-|test-|svcacct-)?[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9_]{16,})\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /(\bAuthorization\s*[:=]\s*(?:Bearer|Basic|Token|ApiKey)\s+)([^\s'"`,;\r\n]+)/gi,
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^\s/@'"`<>]+@)/g,
];

function scrubSensitiveText(text) {
  let out = String(text || '');
  out = out.replace(SECRET_SCRUB_PATTERNS[0], '<REDACTED>');
  out = out.replace(SECRET_SCRUB_PATTERNS[1], '<REDACTED>');
  out = out.replace(SECRET_SCRUB_PATTERNS[2], '<REDACTED>');
  out = out.replace(SECRET_SCRUB_PATTERNS[3], '$1<REDACTED>');
  out = out.replace(SECRET_SCRUB_PATTERNS[4], '$1<REDACTED>');
  out = out.replace(SECRET_SCRUB_PATTERNS[5], '$1<REDACTED>@');
  return out;
}

function printHelp() {
  console.log(
    '用法: node .dev-coach/scripts/security-gate.mjs [--target <目录>] [--probe-url <url>] [--routes <manifest.json>] [--auth-a <header>] [--auth-b <header>] [--json] [--help]'
  );
  console.log(
    '应用层安全门禁：静态扫描 SEC-AUTH、SEC-IDOR、SEC-RATELIMIT、SEC-INJECTION、SEC-UPLOAD 五类高危漏洞（遵循 @public-route 白名单），并支持 P1 动态 HTTP 鉴权与 IDOR 越权矩阵探针。'
  );
  console.log('');
  console.log('选项:');
  console.log('  --target <目录>         指定待扫描的项目根目录（默认为当前工作目录）');
  console.log('  --probe-url <url>       启用 P1 动态安全探针，针对目标服务基础 URL 执行 HTTP 矩阵探测');
  console.log('  --routes <manifest>     指定路由与鉴权探针清单 JSON 文件（配合 --probe-url 使用）');
  console.log('  --auth-a <header>       用户 A 的鉴权请求头（如 "Authorization: Bearer tokenA"）');
  console.log('  --auth-b <header>       用户 B 的鉴权请求头（如 "Authorization: Bearer tokenB"）');
  console.log('  --timeout-ms <ms>       动态探针单次请求超时毫秒数（默认 5000）');
  console.log('  --dynamic-only          仅执行动态探针（跳过静态源码扫描）');
  console.log('  --json                  以 JSON 格式输出结构化扫描结果');
  console.log('  --help, -h              显示帮助说明');
}

function expandEqualsArgs(argv) {
  const out = [];
  for (const arg of argv) {
    if (arg.startsWith('--') && arg.includes('=')) {
      const idx = arg.indexOf('=');
      out.push(arg.slice(0, idx), arg.slice(idx + 1));
    } else {
      out.push(arg);
    }
  }
  return out;
}

function parseCliArgs(argv) {
  const args = expandEqualsArgs(argv);
  const opts = {
    target: process.cwd(),
    probeUrl: '',
    routesFile: '',
    authA: '',
    authB: '',
    timeoutMs: 5000,
    dynamicOnly: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--dynamic-only') {
      opts.dynamicOnly = true;
    } else if (arg === '--target') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--target 缺少目标项目目录路径');
      }
      opts.target = path.resolve(next);
      i += 1;
    } else if (arg === '--probe-url') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--probe-url 缺少目标服务 URL');
      }
      opts.probeUrl = next.trim();
      i += 1;
    } else if (arg === '--routes') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--routes 缺少路由清单 JSON 文件路径');
      }
      opts.routesFile = path.resolve(next);
      i += 1;
    } else if (arg === '--auth-a') {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error('--auth-a 缺少鉴权头参数');
      }
      opts.authA = next.trim();
      i += 1;
    } else if (arg === '--auth-b') {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error('--auth-b 缺少鉴权头参数');
      }
      opts.authB = next.trim();
      i += 1;
    } else if (arg === '--timeout-ms') {
      const next = args[i + 1];
      const parsed = Number.parseInt(next, 10);
      if (!Number.isInteger(parsed) || parsed < 100 || parsed > 60000) {
        throw new Error(`无效的 --timeout-ms: ${next}`);
      }
      opts.timeoutMs = parsed;
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else {
      throw new Error(`不支持的位置参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return opts;
}

function collectSourceFiles(rootDir) {
  const files = [];
  const visited = new Set();

  function walk(dir, depth) {
    if (depth > 8 || files.length >= 2000) return;
    let real;
    try {
      real = fs.realpathSync(dir);
    } catch {
      return;
    }
    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    if (visited.has(key)) return;
    visited.add(key);

    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= 2000) break;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          walk(path.join(dir, entry.name), depth + 1);
        }
      } else if (entry.isFile()) {
        if (SOURCE_EXT_RE.test(entry.name) && !TEST_FILE_RE.test(entry.name)) {
          const full = path.join(dir, entry.name);
          const rel = path.relative(rootDir, full).replace(/\\/g, '/');
          files.push({ full, rel });
        }
      }
    }
  }

  walk(rootDir, 0);
  return files;
}

const NEW_ROUTE_OR_FN_RE =
  /\b(?:app|router|fastify|server)\.(?:get|post|put|patch|delete)\s*\(|^\s*@(?:app|router)\.(?:get|post|put|patch|delete)\b|^\s*export\s+(?:async\s+)?function\s+(?:GET|POST|PUT|PATCH|DELETE)\b|^\s*(?:export\s+)?(?:async\s+)?function\s+/i;

function scanRouteDeclLine(line, state) {
  const s = String(line || '');
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  for (let idx = 0; idx < s.length; idx += 1) {
    const ch = s[idx];
    const next = idx + 1 < s.length ? s[idx + 1] : '';
    if (state.inBlockComment) {
      if (ch === '*' && next === '/') {
        state.inBlockComment = false;
        idx += 1;
      }
      continue;
    }
    if (inSingle) {
      if (ch === '\\' && idx + 1 < s.length) {
        idx += 1;
        continue;
      }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\' && idx + 1 < s.length) {
        idx += 1;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\' && idx + 1 < s.length) {
        idx += 1;
        continue;
      }
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') {
      break;
    }
    if (ch === '#' && (idx === 0 || /\s/.test(s[idx - 1]))) {
      break;
    }
    if (ch === '/' && next === '*') {
      state.inBlockComment = true;
      idx += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      continue;
    }
    if (ch === '(') {
      state.parenDepth += 1;
    } else if (ch === ')') {
      state.parenDepth = Math.max(0, state.parenDepth - 1);
    } else if (ch === '{') {
      state.braceDepth += 1;
    } else if (ch === '}') {
      state.braceDepth = Math.max(0, state.braceDepth - 1);
    } else if (ch === ';') {
      state.sawSemicolon = true;
    }
  }
}

function hasPublicExemption(lines, lineIdx) {
  const currentLine = lines[lineIdx] || '';
  if (PUBLIC_EXEMPT_RE.test(currentLine)) return true;

  // Walk upward only through contiguous comment / decorator lines immediately above lineIdx
  // (stop immediately at blank lines or previous code statements).
  for (let i = lineIdx - 1; i >= Math.max(0, lineIdx - 4); i -= 1) {
    const t = (lines[i] || '').trim();
    if (!t) break;
    if (/^(?:\/\/|\/\*|\*|#|@)/.test(t)) {
      if (PUBLIC_EXEMPT_RE.test(t)) return true;
      continue;
    }
    break;
  }

  // Only inspect continuation lines belonging strictly to the same route declaration
  // (never past ';' terminator, handler body '{', or closed route declaration parens).
  const state = {
    parenDepth: 0,
    braceDepth: 0,
    inBlockComment: false,
    sawSemicolon: false,
  };
  scanRouteDeclLine(currentLine, state);

  if (state.sawSemicolon || state.braceDepth > 0 || (state.parenDepth <= 0 && !state.inBlockComment)) {
    return false;
  }

  for (let i = lineIdx + 1; i <= Math.min(lines.length - 1, lineIdx + 2); i += 1) {
    const rawLine = lines[i] || '';
    const trimmed = rawLine.trim();
    if (!trimmed) break;
    if (NEW_ROUTE_OR_FN_RE.test(rawLine)) break;

    if (PUBLIC_EXEMPT_RE.test(rawLine)) return true;

    scanRouteDeclLine(rawLine, state);
    if (state.sawSemicolon || state.braceDepth > 0 || (state.parenDepth <= 0 && !state.inBlockComment)) {
      break;
    }
  }
  return false;
}

function getWindowText(lines, startIdx, span = 20) {
  return lines.slice(startIdx, Math.min(lines.length, startIdx + span)).join('\n');
}

function normalizeNextApiPath(rel) {
  const m = /(?:^|\/)app(\/api\/.*)\/route\.[cm]?[jt]sx?$/i.exec(rel);
  if (!m) return rel.startsWith('/') ? rel : `/${rel}`;
  return m[1].replace(/\[([^\]]+)\]/g, ':$1');
}

function scanProject(targetDir) {
  const sourceFiles = collectSourceFiles(targetDir);
  const rawFindings = [];
  const discoveredRoutes = [];

  const fileContents = [];
  let projectHasRateLimit = false;
  const pkgPath = path.join(targetDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkgText = fs.readFileSync(pkgPath, 'utf8');
      if (RATE_LIMIT_SIGNAL_RE.test(pkgText)) {
        projectHasRateLimit = true;
      }
    } catch {
      // ignore
    }
  }

  for (const item of sourceFiles) {
    let content;
    try {
      const st = fs.statSync(item.full);
      if (st.size > 512 * 1024) continue;
      content = fs.readFileSync(item.full, 'utf8');
    } catch {
      continue;
    }
    if (RATE_LIMIT_SIGNAL_RE.test(content)) {
      projectHasRateLimit = true;
    }
    fileContents.push({ ...item, content, lines: content.split(/\r?\n/) });
  }

  const rateLimitCandidates = [];

  for (const fileObj of fileContents) {
    const { rel, content, lines } = fileObj;
    const hasFileLevelAuthUse = /\b(?:app|router|fastify)\.use\s*\([^)]*(?:auth|jwt|session|verify|protect|guard)/i.test(content);
    const isNextAppApiRoute = /(?:^|\/)app\/api\/.*\/route\.[cm]?[jt]sx?$/i.test(rel);

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const lineNum = i + 1;

      // 1. SEC-AUTH: Unauthenticated mutating or sensitive GET routes
      let routeMatch =
        /\b(?:app|router|fastify|server)\.(get|post|put|patch|delete)\s*\(\s*(['"`])([^'"`]+)\2/i.exec(line) ||
        /@(?:app|router)\.(get|post|put|patch|delete)\s*\(\s*(['"])([^'"]+)\2/i.exec(line);
      let nextMethodMatch = isNextAppApiRoute
        ? /^\s*export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\s*\(/.exec(line)
        : null;

      if (routeMatch || nextMethodMatch) {
        const method = (routeMatch ? routeMatch[1] : nextMethodMatch[1]).toUpperCase();
        const routePath = routeMatch ? routeMatch[3] : rel;
        const normalizedUrlPath = routeMatch ? routeMatch[3] : normalizeNextApiPath(rel);
        const isPublicExempt = hasPublicExemption(lines, i);
        const isSafePublicPath = SAFE_PUBLIC_PATH_RE.test(routePath);
        discoveredRoutes.push({
          method,
          path: normalizedUrlPath,
          public: isPublicExempt || isSafePublicPath,
          file: rel,
          line: lineNum,
        });

        const isMutating = method !== 'GET';
        const isSensitiveGet = method === 'GET' && SENSITIVE_GET_PATH_RE.test(routePath);

        if ((isMutating || isSensitiveGet) && !isSafePublicPath && !isPublicExempt) {
          const handlerWin = getWindowText(lines, i, 12);
          if (!hasFileLevelAuthUse && !AUTH_SIGNAL_RE.test(handlerWin)) {
            rawFindings.push({
              rule: 'SEC-AUTH',
              severity: 'P0',
              file: rel,
              line: lineNum,
              title: `${method} ${routePath} 缺少后端鉴权中间件/身份校验`,
              detail: `检测到敏感或写操作路由 (${method} ${routePath}) 未挂载鉴权守卫，且未声明 @public-route 白名单。`,
              recommendation: '挂载鉴权中间件（如 requireAuth / verifySession），若确需公开访问请在路由上方注释标注 @public-route。',
            });
          }
        }
      }

      // 2. SEC-IDOR: Direct object reference query without owner constraint
      const hasIdParam =
        /req\.params\.(?:id|userId|orderId|accountId)\b|\bparams\.(?:id|userId|orderId|accountId)\b|searchParams\.get\s*\(\s*['"](?:id|userId|orderId)['"]\s*\)/.test(
          line
        ) ||
        (routeMatch && /\/:(?:id|userId|orderId|accountId)\b/.test(routeMatch[3]));
      if (hasIdParam && !hasPublicExemption(lines, i)) {
        const block = getWindowText(lines, i, 24);
        const hasDbLookup =
          /\b(?:findUnique|findFirst|findById|findByPk|findOne|deleteOne|updateOne|findByIdAndDelete|findByIdAndUpdate)\s*\(/i.test(
            block
          ) || /\b(?:SELECT|UPDATE|DELETE)\b[\s\S]{0,120}\bWHERE\b[\s\S]{0,60}\bid\s*=/i.test(block);
        const hasOwnerConstraint =
          /\b(?:userId|ownerId|authorId|accountId|createdBy|req\.user|session\.user|currentUser|current_user|auth\.userId|ctx\.user)\b/.test(
            block
          );
        if (hasDbLookup && !hasOwnerConstraint) {
          rawFindings.push({
            rule: 'SEC-IDOR',
            severity: 'P0',
            file: rel,
            line: lineNum,
            title: '疑似水平越权 (IDOR)：按资源 ID 查询/修改但未校验数据属主',
            detail: `${rel}:${lineNum} 根据外部传入 ID 查询或修改数据库记录，但上下文未校验 userId/ownerId === currentUser.id。`,
            recommendation: '在查询条件或后续断言中强制校验资源属主（如 where: { id, userId: req.user.id }）。',
          });
        }
      }

      // 3. SEC-INJECTION: SQLi / XSS / Command Injection
      const hasSqlTemplate =
        /`[^`]*\b(?:SELECT|INSERT\s+INTO|UPDATE\s+[A-Za-z0-9_."`]+\s+SET|DELETE\s+FROM)\b[^`]*\$\{[^}]+\}/i.test(line);
      const hasSqlConcat =
        /['"][^'"]*\b(?:SELECT|INSERT\s+INTO|UPDATE\s+[A-Za-z0-9_."`]+\s+SET|DELETE\s+FROM)\b[^'"]*['"]\s*\+\s*[A-Za-z_(]/i.test(
          line
        );
      const hasPySqlFString =
        /f['"][^'"]*\b(?:SELECT|INSERT\s+INTO|UPDATE\s+[A-Za-z0-9_."`]+\s+SET|DELETE\s+FROM)\b[^'"]*\{[^}]+\}/i.test(
          line
        );
      if (hasSqlTemplate || hasSqlConcat || hasPySqlFString) {
        rawFindings.push({
          rule: 'SEC-INJECTION',
          severity: 'P0',
          file: rel,
          line: lineNum,
          title: 'SQL 注入风险：直接拼接字符串或模板变量构造 SQL 语句',
          detail: `${rel}:${lineNum} 检测到 SQL 查询内嵌入动态字符串拼接。`,
          recommendation: '改用参数化占位符查询（如 ? / $1）或 ORM 安全查询构建器。',
        });
      }

      if (/dangerouslySetInnerHTML\s*=\s*\{\{\s*__html\s*:/i.test(line) && !/DOMPurify\.sanitize/i.test(line)) {
        rawFindings.push({
          rule: 'SEC-INJECTION',
          severity: 'P0',
          file: rel,
          line: lineNum,
          title: 'XSS 风险：dangerouslySetInnerHTML 未经过 HTML 清洗',
          detail: `${rel}:${lineNum} 直接渲染未清洗的 HTML 字符串。`,
          recommendation: '避免使用 dangerouslySetInnerHTML，或先用 DOMPurify.sanitize() 清洗。',
        });
      } else if (/\.innerHTML\s*=\s*(?!['"]\s*['"]\s*;?$)(?!.*DOMPurify\.sanitize)/i.test(line) || /\bv-html\s*=/i.test(line)) {
        rawFindings.push({
          rule: 'SEC-INJECTION',
          severity: 'P0',
          file: rel,
          line: lineNum,
          title: 'XSS 风险：innerHTML / v-html 赋值未转义动态内容',
          detail: `${rel}:${lineNum} 存在潜在未转义 DOM HTML 注入。`,
          recommendation: '改用 textContent 或先通过安全清洗库过滤 HTML。',
        });
      }

      const hasCmdInjection =
        (/\b(?:exec|execSync)\s*\(/.test(line) && (/\$\{/.test(line) || /\+\s*(?:req\.|input|user|cmd|arg)/i.test(line))) ||
        /\bshell\s*:\s*true\b/.test(line) ||
        /\bos\.system\s*\(\s*f['"]/.test(line) ||
        /\bsubprocess\.[A-Za-z]+\s*\([^)]*shell\s*=\s*True\b/.test(line);
      if (hasCmdInjection) {
        rawFindings.push({
          rule: 'SEC-INJECTION',
          severity: 'P0',
          file: rel,
          line: lineNum,
          title: '命令注入风险：拼接动态输入或开启 shell: true 执行系统命令',
          detail: `${rel}:${lineNum} 检测到不安全的命令执行模式。`,
          recommendation: '改用 execFile / execFileSync / spawn 参数数组传参，禁止 shell: true 与字符串拼接。',
        });
      }

      // 4. SEC-UPLOAD: File upload missing limits/MIME allowlist/path traversal check
      if (/\bmulter\s*\(|\bformidable\s*\(|\bUploadFile\b/.test(line) || /req\.(?:file|files)\b/.test(line)) {
        const upWin = getWindowText(lines, Math.max(0, i - 3), 25);
        const hasPathTraversalRisk =
          /\b(?:originalname|originalFilename|file\.filename)\b/.test(upWin) &&
          /path\.join\s*\(/.test(upWin) &&
          !/path\.basename\s*\(|randomUUID|crypto\.randomBytes/.test(upWin);
        if (hasPathTraversalRisk) {
          rawFindings.push({
            rule: 'SEC-UPLOAD',
            severity: 'P0',
            file: rel,
            line: lineNum,
            title: '文件上传路径穿越风险：直接使用用户原始文件名拼接存储路径',
            detail: `${rel}:${lineNum} 使用原始文件名进行 path.join 而未做 path.basename 或随机重命名校验。`,
            recommendation: '使用随机 UUID 重命名上传文件，或用 path.basename + path.resolve 前缀边界校验。',
          });
        } else if (/\bmulter\s*\(|\bformidable\s*\(/.test(line)) {
          const hasLimits = /\b(?:limits|fileSize|maxFileSize)\b/.test(upWin);
          const hasMimeFilter = /\b(?:fileFilter|mimetype|allowedTypes|extname|allowExtensions)\b/.test(upWin);
          if (!hasLimits || !hasMimeFilter) {
            rawFindings.push({
              rule: 'SEC-UPLOAD',
              severity: 'P1',
              file: rel,
              line: lineNum,
              title: '文件上传缺少大小限制或 MIME/扩展名白名单校验',
              detail: `${rel}:${lineNum} 上传配置缺少 ${!hasLimits ? 'limits.fileSize' : ''}${!hasLimits && !hasMimeFilter ? ' 与 ' : ''}${!hasMimeFilter ? 'fileFilter/MIME 白名单' : ''}。`,
              recommendation: '配置 limits.fileSize 上限与严格的扩展名/MIME 白名单过滤。',
            });
          }
        }
      }

      // Collect rate-limit candidate signals
      if (
        /(?:openai|@anthropic-ai|@google\/genai|nodemailer|twilio|resend|sendgrid)/i.test(line) ||
        (routeMatch && /(?:login|register|signup|otp|sms|pay|checkout|billing|chat|generate|upload)/i.test(routeMatch[3])) ||
        (nextMethodMatch && /(?:login|register|otp|sms|pay|checkout|chat|generate|upload)/i.test(rel))
      ) {
        rateLimitCandidates.push({ file: rel, line: lineNum, snippet: line.trim().slice(0, 100) });
      }
    }
  }

  // 5. SEC-RATELIMIT: Abuse-prone endpoints or AI/SMS/payment calls without project rate limiting
  if (!projectHasRateLimit && rateLimitCandidates.length > 0) {
    const first = rateLimitCandidates[0];
    rawFindings.push({
      rule: 'SEC-RATELIMIT',
      severity: 'P1',
      file: first.file,
      line: first.line,
      title: '高消费/高频接口缺少速率限制 (Rate Limit) 防刷保护',
      detail: `在 ${first.file}:${first.line} 等 ${rateLimitCandidates.length} 处检测到登录、支付、短信或 AI 模型调用入口，但项目未检测到限流中间件/配额控制。`,
      recommendation: '为登录、短信/邮件、支付、AI 调用接口接入 IP/用户级 Rate Limiter 与额度上限。',
    });
  }

  return {
    scannedFiles: fileContents.length,
    rawFindings,
    discoveredRoutes,
  };
}

function parseAuthHeader(rawHeader) {
  if (!rawHeader) return null;
  if (typeof rawHeader === 'object' && !Array.isArray(rawHeader)) {
    const out = {};
    for (const [k, v] of Object.entries(rawHeader)) {
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
    return Object.keys(out).length > 0 ? out : null;
  }
  const str = String(rawHeader).trim();
  if (!str) return null;
  const colonIdx = str.indexOf(':');
  if (colonIdx > 0) {
    const name = str.slice(0, colonIdx).trim();
    const val = str.slice(colonIdx + 1).trim();
    if (name && val) {
      return { [name]: val };
    }
  }
  return { Authorization: /^Bearer\s+/i.test(str) ? str : `Bearer ${str}` };
}

function resolveRouteManifest(opts, discoveredRoutes) {
  if (opts.routesFile) {
    if (!fs.existsSync(opts.routesFile) || !fs.statSync(opts.routesFile).isFile()) {
      throw new Error(`路由清单文件不存在: ${opts.routesFile}`);
    }
    const raw = fs.readFileSync(opts.routesFile, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    const routes = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed && parsed.routes)
        ? parsed.routes
        : [];
    const manifestAuthA =
      (parsed && !Array.isArray(parsed) && (parsed.authA || (parsed.auth && parsed.auth.a))) || '';
    const manifestAuthB =
      (parsed && !Array.isArray(parsed) && (parsed.authB || (parsed.auth && parsed.auth.b))) || '';
    const manifestBaseUrl =
      (parsed && !Array.isArray(parsed) && (parsed.baseUrl || parsed.probeUrl)) || '';
    return {
      routes,
      authA: parseAuthHeader(opts.authA || manifestAuthA),
      authB: parseAuthHeader(opts.authB || manifestAuthB),
      manifestBaseUrl,
    };
  }

  const deduped = [];
  const seen = new Set();
  for (const r of discoveredRoutes || []) {
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(r);
  }
  if (deduped.length === 0) {
    deduped.push({ method: 'GET', path: '/', public: true, file: 'probe-default', line: 1 });
  }
  return {
    routes: deduped,
    authA: parseAuthHeader(opts.authA),
    authB: parseAuthHeader(opts.authB),
    manifestBaseUrl: '',
  };
}

function buildProbeTargetUrl(baseUrl, routePath) {
  const base = new URL(baseUrl);
  const rel = String(routePath || '/');
  if (/^https?:\/\//i.test(rel)) {
    return new URL(rel);
  }
  const cleanRel = rel.startsWith('/') ? rel : `/${rel}`;
  return new URL(cleanRel, base);
}

function sendHttpProbe(baseUrl, routePath, { method = 'GET', headers = {}, body = null, timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    let targetUrl;
    try {
      targetUrl = buildProbeTargetUrl(baseUrl, routePath);
    } catch (err) {
      resolve({ ok: false, statusCode: 0, headers: {}, bodyText: '', error: err.message });
      return;
    }

    const client = targetUrl.protocol === 'https:' ? https : http;
    const reqHeaders = { ...headers };
    let payloadBuf = null;
    if (body !== null && body !== undefined && !['GET', 'HEAD'].includes(method.toUpperCase())) {
      if (Buffer.isBuffer(body)) {
        payloadBuf = body;
      } else if (typeof body === 'string') {
        payloadBuf = Buffer.from(body, 'utf8');
      } else {
        payloadBuf = Buffer.from(JSON.stringify(body), 'utf8');
        if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-type')) {
          reqHeaders['Content-Type'] = 'application/json';
        }
      }
      reqHeaders['Content-Length'] = String(payloadBuf.length);
    }

    let settled = false;
    const finish = (resObj) => {
      if (settled) return;
      settled = true;
      resolve(resObj);
    };

    const req = client.request(
      targetUrl,
      {
        method: method.toUpperCase(),
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let totalBytes = 0;
        res.on('data', (chunk) => {
          if (totalBytes < 64 * 1024) {
            chunks.push(chunk);
            totalBytes += chunk.length;
          }
        });
        res.on('end', () => {
          finish({
            ok: true,
            statusCode: res.statusCode || 0,
            headers: res.headers || {},
            bodyText: Buffer.concat(chunks).toString('utf8'),
            error: null,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`请求超时 (${timeoutMs}ms)`));
    });
    req.on('error', (err) => {
      finish({
        ok: false,
        statusCode: 0,
        headers: {},
        bodyText: '',
        error: err && err.message ? err.message : 'HTTP 请求失败',
      });
    });

    if (payloadBuf) {
      req.write(payloadBuf);
    }
    req.end();
  });
}

function buildIdorPath(route) {
  if (typeof route.idorPath === 'string' && route.idorPath.trim()) {
    return route.idorPath.trim();
  }
  if (typeof route.userBPath === 'string' && route.userBPath.trim()) {
    return route.userBPath.trim();
  }
  if (typeof route.otherUserPath === 'string' && route.otherUserPath.trim()) {
    return route.otherUserPath.trim();
  }
  const rawPath = String(route.path || '');
  const subId = route.userBId || route.otherUserId || route.targetId || route.resourceId || '';
  if (subId && /:[A-Za-z0-9_]+/.test(rawPath)) {
    return rawPath.replace(/:[A-Za-z0-9_]+/g, encodeURIComponent(String(subId)));
  }
  return '';
}

async function runDynamicProbes(opts, discoveredRoutes) {
  const manifest = resolveRouteManifest(opts, discoveredRoutes);
  const baseUrl = opts.probeUrl || manifest.manifestBaseUrl;
  let parsedBase;
  try {
    parsedBase = new URL(baseUrl);
  } catch {
    throw new Error(`无效的 --probe-url: ${baseUrl}`);
  }
  if (parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:') {
    throw new Error(`--probe-url 仅支持 http/https 协议: ${baseUrl}`);
  }

  const rawFindings = [];
  const summary = {
    enabled: true,
    probeUrl: scrubSensitiveText(parsedBase.origin + parsedBase.pathname.replace(/\/$/, '')),
    routesProbed: 0,
    unauthChecks: 0,
    idorChecks: 0,
    uploadChecks: 0,
    headerIssues: 0,
    stacktraceLeaks: 0,
    probeErrors: [],
  };

  let missingHeadersReported = false;
  let stacktraceReported = false;

  for (const route of manifest.routes) {
    if (!route || typeof route !== 'object') continue;
    const method = String(route.method || 'GET').toUpperCase();
    const routePath = String(route.path || '/');
    const isPublic =
      route.public === true ||
      route.isPublic === true ||
      route.authRequired === false ||
      SAFE_PUBLIC_PATH_RE.test(routePath);
    const routeHeaders = route.headers && typeof route.headers === 'object' ? route.headers : {};
    const routeFile = route.file || `dynamic:${routePath}`;
    const routeLine = Number.isInteger(route.line) ? route.line : 1;

    summary.routesProbed += 1;

    // 1. Unauthenticated access probe
    if (!isPublic) {
      summary.unauthChecks += 1;
      const unauthTarget = routePath.replace(/:[A-Za-z0-9_]+/g, encodeURIComponent(String(route.sampleId || route.userBId || '1')));
      const res = await sendHttpProbe(baseUrl, unauthTarget, {
        method,
        headers: routeHeaders,
        body: route.body ?? (method === 'POST' || method === 'PUT' || method === 'PATCH' ? {} : null),
        timeoutMs: opts.timeoutMs,
      });

      if (!res.ok) {
        summary.probeErrors.push(`${method} ${unauthTarget}: ${res.error}`);
      } else {
        if (res.statusCode !== 401 && res.statusCode !== 403) {
          rawFindings.push({
            rule: 'SEC-AUTH',
            severity: 'P0',
            source: 'dynamic',
            file: routeFile,
            line: routeLine,
            method,
            path: unauthTarget,
            statusCode: res.statusCode,
            title: `动态探测未鉴权接口未拒绝访问 (${method} ${unauthTarget} -> HTTP ${res.statusCode})`,
            detail: `未携带凭据访问非公开接口 ${method} ${unauthTarget} 返回 HTTP ${res.statusCode}（预期应返回 401 或 403）。`,
            recommendation: '在路由入口强制验证登录态并返回 401/403，若确需公开访问请在清单标注 public: true 或源码标注 @public-route。',
          });
        }
        if (!stacktraceReported && STACKTRACE_LEAK_RE.test(res.bodyText)) {
          stacktraceReported = true;
          summary.stacktraceLeaks += 1;
          rawFindings.push({
            rule: 'SEC-STACKTRACE',
            severity: 'P1',
            source: 'dynamic',
            file: routeFile,
            line: routeLine,
            method,
            path: unauthTarget,
            statusCode: res.statusCode,
            title: `响应体泄露内部错误堆栈 (${method} ${unauthTarget})`,
            detail: scrubSensitiveText(
              `接口 ${method} ${unauthTarget} (HTTP ${res.statusCode}) 返回内容包含源码栈帧或数据库驱动内部错误详情。`
            ),
            recommendation: '在生产环境统一捕获异常并返回脱敏后的通用错误提示，避免暴露内部文件路径或数据库细节。',
          });
        }
        if (!missingHeadersReported) {
          const xcto = String(res.headers['x-content-type-options'] || '').toLowerCase();
          const xfo = String(res.headers['x-frame-options'] || '');
          const csp = String(res.headers['content-security-policy'] || '');
          if (xcto !== 'nosniff' && !xfo && !csp) {
            missingHeadersReported = true;
            summary.headerIssues += 1;
            rawFindings.push({
              rule: 'SEC-HEADERS',
              severity: 'P1',
              source: 'dynamic',
              file: routeFile,
              line: routeLine,
              method,
              path: unauthTarget,
              statusCode: res.statusCode,
              title: 'HTTP 响应缺少基础安全响应头 (X-Content-Type-Options / X-Frame-Options)',
              detail: `探测 ${method} ${unauthTarget} 未发现 X-Content-Type-Options: nosniff 与点击劫持防护头。`,
              recommendation: '配置统一安全响应头中间件（如 X-Content-Type-Options: nosniff、X-Frame-Options: DENY 或 CSP）。',
            });
          }
        }
      }
    } else {
      // Still inspect public endpoint for stacktrace leaks / security headers
      const pubRes = await sendHttpProbe(baseUrl, routePath, {
        method,
        headers: routeHeaders,
        timeoutMs: opts.timeoutMs,
      });
      if (!pubRes.ok) {
        summary.probeErrors.push(`${method} ${routePath}: ${pubRes.error}`);
      } else {
        if (!stacktraceReported && STACKTRACE_LEAK_RE.test(pubRes.bodyText)) {
          stacktraceReported = true;
          summary.stacktraceLeaks += 1;
          rawFindings.push({
            rule: 'SEC-STACKTRACE',
            severity: 'P1',
            source: 'dynamic',
            file: routeFile,
            line: routeLine,
            method,
            path: routePath,
            statusCode: pubRes.statusCode,
            title: `公开接口响应体泄露内部错误堆栈 (${method} ${routePath})`,
            detail: scrubSensitiveText(
              `公开接口 ${method} ${routePath} (HTTP ${pubRes.statusCode}) 返回内容包含内部栈帧或数据库异常详情。`
            ),
            recommendation: '在全局错误处理层屏蔽内部堆栈，避免向客户端透出路径与源码上下文。',
          });
        }
        if (!missingHeadersReported) {
          const xcto = String(pubRes.headers['x-content-type-options'] || '').toLowerCase();
          const xfo = String(pubRes.headers['x-frame-options'] || '');
          const csp = String(pubRes.headers['content-security-policy'] || '');
          if (xcto !== 'nosniff' && !xfo && !csp) {
            missingHeadersReported = true;
            summary.headerIssues += 1;
            rawFindings.push({
              rule: 'SEC-HEADERS',
              severity: 'P1',
              source: 'dynamic',
              file: routeFile,
              line: routeLine,
              method,
              path: routePath,
              statusCode: pubRes.statusCode,
              title: 'HTTP 响应缺少基础安全响应头 (X-Content-Type-Options / X-Frame-Options)',
              detail: `探测 ${method} ${routePath} 未发现 X-Content-Type-Options: nosniff 与点击劫持防护头。`,
              recommendation: '配置统一安全响应头中间件（如 X-Content-Type-Options: nosniff、X-Frame-Options: DENY 或 CSP）。',
            });
          }
        }
      }
    }

    // 2. Cross-user IDOR probe (User A accessing User B's resource)
    const idorPath = buildIdorPath(route);
    const routeAuthA = route.authA ? parseAuthHeader(route.authA) : manifest.authA;
    if (idorPath && routeAuthA) {
      summary.idorChecks += 1;
      const idorRes = await sendHttpProbe(baseUrl, idorPath, {
        method,
        headers: { ...routeHeaders, ...routeAuthA },
        body: route.body ?? (method === 'POST' || method === 'PUT' || method === 'PATCH' ? {} : null),
        timeoutMs: opts.timeoutMs,
      });
      if (!idorRes.ok) {
        summary.probeErrors.push(`IDOR ${method} ${idorPath}: ${idorRes.error}`);
      } else {
        if (idorRes.statusCode !== 401 && idorRes.statusCode !== 403 && idorRes.statusCode !== 404) {
          rawFindings.push({
            rule: 'SEC-IDOR',
            severity: 'P0',
            source: 'dynamic',
            file: routeFile,
            line: routeLine,
            method,
            path: idorPath,
            statusCode: idorRes.statusCode,
            title: `动态探测跨用户水平越权 (IDOR)：User A 访问 User B 资源未被拒绝 (${method} ${idorPath} -> HTTP ${idorRes.statusCode})`,
            detail: `使用 User A 凭据请求 User B 资源 ${method} ${idorPath} 返回 HTTP ${idorRes.statusCode}（预期应返回 401/403/404）。`,
            recommendation: '在服务端查询与写操作中强制核对资源属主 (ownerId === currentUser.id)，越权时返回 403 或 404。',
          });
        }
        if (!stacktraceReported && STACKTRACE_LEAK_RE.test(idorRes.bodyText)) {
          stacktraceReported = true;
          summary.stacktraceLeaks += 1;
          rawFindings.push({
            rule: 'SEC-STACKTRACE',
            severity: 'P1',
            source: 'dynamic',
            file: routeFile,
            line: routeLine,
            method,
            path: idorPath,
            statusCode: idorRes.statusCode,
            title: `响应体泄露内部错误堆栈 (${method} ${idorPath})`,
            detail: `接口 ${method} ${idorPath} 返回内容包含内部栈帧或数据库驱动错误。`,
            recommendation: '统一捕获并返回脱敏错误消息。',
          });
        }
      }
    }

    // 3. Unsafe upload probe (path traversal filename / dangerous extension)
    if (route.uploadProbe) {
      summary.uploadChecks += 1;
      const boundary = `----DevCoachProbe${Date.now().toString(36)}`;
      const fieldName = (typeof route.uploadProbe === 'object' && route.uploadProbe.fieldName) || 'file';
      const maliciousName =
        (typeof route.uploadProbe === 'object' && route.uploadProbe.filename) || '../../evil-probe.sh';
      const multipartBody = [
        `--${boundary}`,
        `Content-Disposition: form-data; name="${fieldName}"; filename="${maliciousName}"`,
        'Content-Type: application/x-sh',
        '',
        '#!/bin/sh\necho probe',
        `--${boundary}--`,
        '',
      ].join('\r\n');
      const uploadRes = await sendHttpProbe(baseUrl, routePath, {
        method: method === 'GET' ? 'POST' : method,
        headers: {
          ...routeHeaders,
          ...(routeAuthA || {}),
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body: multipartBody,
        timeoutMs: opts.timeoutMs,
      });
      if (uploadRes.ok && uploadRes.statusCode >= 200 && uploadRes.statusCode < 300) {
        rawFindings.push({
          rule: 'SEC-UPLOAD',
          severity: 'P0',
          source: 'dynamic',
          file: routeFile,
          line: routeLine,
          method: method === 'GET' ? 'POST' : method,
          path: routePath,
          statusCode: uploadRes.statusCode,
          title: `动态探测不安全文件上传：接收了包含路径穿越/脚本扩展名的文件 (${maliciousName})`,
          detail: `向 ${routePath} 上传恶意文件名 "${maliciousName}" 返回 HTTP ${uploadRes.statusCode}，未拦截危险扩展名或路径穿越。`,
          recommendation: '校验文件扩展名/MIME 白名单与魔数，并使用 UUID 重命名保存文件。',
        });
      }
    }
  }

  return { rawFindings, summary };
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (!opts.dynamicOnly && (!fs.existsSync(opts.target) || !fs.statSync(opts.target).isDirectory())) {
    const msg = `目标项目目录不存在或不是有效目录: ${opts.target}`;
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
    } else {
      console.error(`❌ ${msg}`);
    }
    process.exit(1);
  }

  const staticResult = opts.dynamicOnly
    ? { scannedFiles: 0, rawFindings: [], discoveredRoutes: [] }
    : scanProject(opts.target);

  let dynamicResult = { rawFindings: [], summary: null };
  if (opts.probeUrl || opts.routesFile) {
    try {
      dynamicResult = await runDynamicProbes(opts, staticResult.discoveredRoutes);
    } catch (err) {
      const msg = scrubSensitiveText(err && err.message ? err.message : String(err));
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
      } else {
        console.error(`❌ 动态安全探针失败: ${msg}`);
      }
      process.exit(1);
    }
  }

  const combinedRaw = [...staticResult.rawFindings, ...dynamicResult.rawFindings];
  const findings = combinedRaw.map((f, idx) => ({
    id: `SEC-${String(idx + 1).padStart(3, '0')}`,
    ...f,
  }));

  const p0Count = findings.filter((f) => f.severity === 'P0').length;
  const p1Count = findings.filter((f) => f.severity === 'P1').length;
  const defectLines = findings.map(
    (f) => `- [ ] [${f.severity}] ${f.id} (${f.rule}) ${f.title} [${f.file}:${f.line}]`
  );

  const result = {
    ok: p0Count === 0,
    targetDir: opts.target.replace(/\\/g, '/'),
    scannedFiles: staticResult.scannedFiles,
    p0Count,
    p1Count,
    totalFindings: findings.length,
    findings,
    defectLines,
    ...(dynamicResult.summary ? { dynamicProbe: dynamicResult.summary } : {}),
  };

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.ok ? 0 : 1);
  }

  console.log('=== QA Coach 应用层安全门禁 (security-gate) ===');
  console.log(`扫描目录: ${result.targetDir} | 已扫描源码文件: ${result.scannedFiles}`);
  if (dynamicResult.summary) {
    console.log(
      `动态探针: ${dynamicResult.summary.probeUrl} | 探测路由: ${dynamicResult.summary.routesProbed} | 未鉴权检测: ${dynamicResult.summary.unauthChecks} | IDOR 越权检测: ${dynamicResult.summary.idorChecks}`
    );
  }
  if (result.findings.length === 0) {
    console.log('✅ 未检出 SEC-AUTH / SEC-IDOR / SEC-RATELIMIT / SEC-INJECTION / SEC-UPLOAD 隐患。');
    process.exit(0);
  }

  for (const line of result.defectLines) {
    console.log(line);
  }
  console.log(`\n汇总: P0 阻断=${result.p0Count}, P1 严重=${result.p1Count}`);
  process.exit(result.ok ? 0 : 1);
}

main();
