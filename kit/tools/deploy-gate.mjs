#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { HIGH_CONFIDENCE_SECRET_RULES } from './lib/constants.mjs';
import { expandEqualsArgs, normalizePathSlashes } from './lib/fs-git.mjs';
import {
  CREDENTIAL_URI_VAL_RE,
  SECRET_KEY_NAME_RE,
  inspectEnvFileDiff,
} from './lib/env-wizard.mjs';
import { SKIP_FILE_SCAN_DIRS, findMatchingFiles } from './lib/continue-detect.mjs';
import { scrubText } from './lib/secret-scrub.mjs';

const VALID_PLATFORMS = new Set(['vercel', 'cloudflare', 'docker', 'vps']);
const TEST_PATH_RE = /(?:^|\/)(?:test|tests|__tests__|spec|specs|e2e|fixtures|mocks?)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$|\btest_[^/]+\.py$|_test\.py$/i;
const CODE_OR_CONFIG_EXT_RE = /\.(?:[cm]?[jt]sx?|py|go|rb|php|json|ya?ml|toml|conf|ini|env|prisma)$/i;
const LOCALHOST_RE = /https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/[^\s'"`)]*)?/gi;

function printHelp() {
  console.log(
    '用法: node .dev-coach/scripts/deploy-gate.mjs [--check-storage] [--check-cors-tls] [--target-platform vercel|cloudflare|docker|vps] [--probe-url <url>] [--allow-self-signed] [--tls-warn-days <n>] [--logs-file <path>] [--logs-scrub] [--target <目录>] [--json] [--help]'
  );
  console.log('检查上线前存储选型陷阱（本地 SQLite 上云）、CORS/HTTPS/反代配置、localhost 硬编码、.env 缺口、线上 HTTP->HTTPS/TLS/CORS 实测探针及脱敏日志排障。');
  console.log('');
  console.log('选项:');
  console.log('  --check-storage                  仅运行本地 SQLite / 临时文件系统存储检查');
  console.log('  --check-cors-tls                 仅运行 CORS、反代 X-Forwarded-Proto、localhost 硬编码与 .env 缺口检查');
  console.log('  --target-platform <platform>     指定目标平台 (vercel | cloudflare | docker | vps)');
  console.log('  --probe-url <url>                探测目标 URL 的 HTTP->HTTPS 重定向、TLS 证书有效期与 OPTIONS CORS 预检');
  console.log('  --allow-self-signed              允许 --probe-url 接受自签名证书（仍校验证书过期时间）');
  console.log('  --tls-warn-days <n>              TLS 证书剩余有效期告警阈值天数（默认 14 天）');
  console.log('  --logs-file <path>               检查部署/容器日志中的端口/环境变量/崩溃陷阱并自动脱敏');
  console.log('  --logs-scrub                     输出 <REDACTED> 脱敏后的日志排障摘要（配合 --logs-file）');
  console.log('  --target <目录>                  指定待检查项目根目录（默认当前目录）');
  console.log('  --json                           以 JSON 格式输出检查结果');
  console.log('  --help, -h                       显示帮助说明');
}

function parseCliArgs(argv) {
  const args = expandEqualsArgs(argv);
  const opts = {
    checkStorage: false,
    checkCorsTls: false,
    targetPlatform: null,
    probeUrl: '',
    allowSelfSigned: false,
    tlsWarnDays: 14,
    logsFile: '',
    logsScrub: false,
    target: process.cwd(),
    json: false,
    help: false,
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--check-storage') {
      opts.checkStorage = true;
    } else if (arg === '--check-cors-tls') {
      opts.checkCorsTls = true;
    } else if (arg === '--allow-self-signed') {
      opts.allowSelfSigned = true;
    } else if (arg === '--logs-scrub') {
      opts.logsScrub = true;
    } else if (arg === '--tls-warn-days') {
      const next = args[i + 1];
      const n = Number.parseInt(next, 10);
      if (!next || !Number.isFinite(n) || n < 0) {
        throw new Error('--tls-warn-days 需要非负整数天数');
      }
      opts.tlsWarnDays = n;
      i += 1;
    } else if (arg === '--probe-url') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--probe-url 缺少目标 URL');
      }
      opts.probeUrl = next.trim();
      i += 1;
    } else if (arg === '--logs-file') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--logs-file 缺少日志文件路径');
      }
      opts.logsFile = next.trim();
      i += 1;
    } else if (arg === '--target-platform') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--target-platform 缺少平台名称 (vercel|cloudflare|docker|vps)');
      }
      const norm = next.trim().toLowerCase();
      if (!VALID_PLATFORMS.has(norm)) {
        throw new Error(`不支持的 --target-platform: ${next}（支持 vercel, cloudflare, docker, vps）`);
      }
      opts.targetPlatform = norm;
      i += 1;
    } else if (arg === '--target') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--target 缺少目标项目目录路径');
      }
      opts.target = path.resolve(next);
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else {
      throw new Error(`不支持的位置参数: ${arg}（使用 --help 查看用法）`);
    }
  }

  if (opts.logsScrub && !opts.logsFile) {
    throw new Error('--logs-scrub 需要配合 --logs-file <path> 使用');
  }

  const hasExplicitStaticFlag = opts.checkStorage || opts.checkCorsTls;
  const hasDynamicProbeFlag = Boolean(opts.probeUrl || opts.logsFile);
  if (!hasExplicitStaticFlag && !hasDynamicProbeFlag) {
    opts.checkStorage = true;
    opts.checkCorsTls = true;
  }

  return opts;
}

function scrubSnippet(text) {
  let out = String(text || '');
  for (const rule of HIGH_CONFIDENCE_SECRET_RULES) {
    const flags = rule.regex.flags.includes('g') ? rule.regex.flags : `${rule.regex.flags}g`;
    out = out.replace(new RegExp(rule.regex.source, flags), '<REDACTED>');
  }
  out = out.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^@\s/]+):([^@\s/]+)@/g, '$1$2:<REDACTED>@');
  out = out.replace(
    /\b([A-Za-z_][A-Za-z0-9_]*)\s*([:=])\s*(['"]?)([^\s'"`#,;]{4,})\3/g,
    (full, key, sep, quote, val) => {
      if (SECRET_KEY_NAME_RE.test(key) || CREDENTIAL_URI_VAL_RE.test(val)) {
        return `${key}${sep}${quote}<REDACTED>${quote}`;
      }
      return full;
    }
  );
  return out;
}

function collectInspectableFiles(targetDir) {
  const all = findMatchingFiles(targetDir, 5);
  return all.filter((rel) => {
    const norm = normalizePathSlashes(rel);
    const segs = norm.split('/');
    if (segs.some((s) => SKIP_FILE_SCAN_DIRS.has(s) || s === 'qa' || s === 'specs')) {
      return false;
    }
    return true;
  });
}

function readTextSafe(fullPath) {
  try {
    const stat = fs.statSync(fullPath);
    if (!stat.isFile() || stat.size > 512 * 1024) return null;
    return fs.readFileSync(fullPath, 'utf8');
  } catch {
    return null;
  }
}

function detectPlatformSignals(targetDir, explicitPlatform) {
  const hasVercel = fs.existsSync(path.join(targetDir, 'vercel.json'));
  const hasWrangler =
    fs.existsSync(path.join(targetDir, 'wrangler.toml')) ||
    fs.existsSync(path.join(targetDir, 'wrangler.jsonc'));
  const dockerfilePath = path.join(targetDir, 'Dockerfile');
  const hasDockerfile = fs.existsSync(dockerfilePath);

  let dockerfileHasVolume = false;
  if (hasDockerfile) {
    const dfText = readTextSafe(dockerfilePath) || '';
    dockerfileHasVolume = /^\s*VOLUME\b/im.test(dfText);
  }

  let composeHasVolume = false;
  for (const composeName of ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']) {
    const composePath = path.join(targetDir, composeName);
    if (fs.existsSync(composePath)) {
      const composeText = readTextSafe(composePath) || '';
      if (/^\s*volumes\s*:/im.test(composeText)) {
        composeHasVolume = true;
      }
    }
  }

  const dockerWithoutVolume = hasDockerfile && !dockerfileHasVolume && !composeHasVolume;
  const detectedPlatforms = [];
  if (hasVercel) detectedPlatforms.push('vercel');
  if (hasWrangler) detectedPlatforms.push('cloudflare');
  if (hasDockerfile) detectedPlatforms.push('docker');

  const effectivePlatform = explicitPlatform || detectedPlatforms[0] || null;
  const isEphemeralPlatform =
    effectivePlatform === 'vercel' ||
    effectivePlatform === 'cloudflare' ||
    hasVercel ||
    hasWrangler ||
    (effectivePlatform === 'docker' ? !dockerfileHasVolume && !composeHasVolume : dockerWithoutVolume);

  return {
    effectivePlatform,
    detectedPlatforms,
    hasVercel,
    hasWrangler,
    hasDockerfile,
    dockerfileHasVolume,
    composeHasVolume,
    dockerWithoutVolume,
    isEphemeralPlatform,
  };
}

function readJsonBomSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function inspectStorage(targetDir, files, platformInfo) {
  const sqliteSignals = [];
  const localUploadSignals = [];

  const pkg = readJsonBomSafe(path.join(targetDir, 'package.json'));
  if (pkg) {
    const allDeps = {
      ...(pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}),
      ...(pkg.devDependencies && typeof pkg.devDependencies === 'object' ? pkg.devDependencies : {}),
    };
    for (const depName of ['sqlite3', 'better-sqlite3', 'sqlite']) {
      if (Object.prototype.hasOwnProperty.call(allDeps, depName)) {
        sqliteSignals.push({
          file: 'package.json',
          line: 1,
          signal: depName,
          detail: `package.json 声明了本地 SQLite 依赖 ${depName}`,
        });
      }
    }
  }

  const prismaCandidates = files.filter((f) => f.endsWith('schema.prisma'));
  for (const rel of prismaCandidates) {
    const content = readTextSafe(path.join(targetDir, rel));
    if (!content) continue;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (/provider\s*=\s*["']sqlite["']/i.test(lines[i])) {
        sqliteSignals.push({
          file: rel,
          line: i + 1,
          signal: 'prisma-sqlite',
          detail: 'Prisma schema 使用 provider = "sqlite"',
        });
      }
    }
  }

  for (const rel of files) {
    const lower = rel.toLowerCase();
    if (/(?:^|\/)(?:dev\.db|data\.db|app\.db|local\.db|[^/]+\.sqlite3?)$/i.test(lower)) {
      sqliteSignals.push({
        file: rel,
        line: 1,
        signal: path.posix.basename(rel),
        detail: `检测到本地 SQLite 数据库文件 ${rel}`,
      });
      continue;
    }
    if (TEST_PATH_RE.test(rel)) continue;
    if (!CODE_OR_CONFIG_EXT_RE.test(rel) && path.posix.basename(rel) !== 'Dockerfile') continue;
    if (rel === 'package.json' || rel.endsWith('package-lock.json')) continue;

    const content = readTextSafe(path.join(targetDir, rel));
    if (!content) continue;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/\b(?:better-sqlite3|sqlite3)\b/.test(line) || /\bdev\.db\b/.test(line)) {
        sqliteSignals.push({
          file: rel,
          line: i + 1,
          signal: /\bdev\.db\b/.test(line) ? 'dev.db' : 'sqlite-driver',
          detail: scrubSnippet(line.trim().slice(0, 140)),
        });
      } else if (/sqlite:\/\/\/|["']file:(?:\.\/)?[^"']+\.(?:db|sqlite3?)["']/i.test(line)) {
        sqliteSignals.push({
          file: rel,
          line: i + 1,
          signal: 'sqlite-url',
          detail: scrubSnippet(line.trim().slice(0, 140)),
        });
      }

      if (/\bmulter\s*\(\s*\{[^}]*\bdest\s*:|\bfs\.writeFile(?:Sync)?\s*\([^)]*upload/i.test(line)) {
        localUploadSignals.push({
          file: rel,
          line: i + 1,
          detail: scrubSnippet(line.trim().slice(0, 140)),
        });
      }
    }
  }

  const findings = [];
  let storageTrap = null;

  if (sqliteSignals.length > 0 && platformInfo.isEphemeralPlatform) {
    storageTrap = 'ephemeral-sqlite';
    const platformDesc = [
      platformInfo.hasVercel || platformInfo.effectivePlatform === 'vercel' ? 'Vercel Serverless (vercel.json)' : null,
      platformInfo.hasWrangler || platformInfo.effectivePlatform === 'cloudflare' ? 'Cloudflare Workers (wrangler.toml)' : null,
      platformInfo.dockerWithoutVolume || (platformInfo.effectivePlatform === 'docker' && !platformInfo.dockerfileHasVolume && !platformInfo.composeHasVolume)
        ? '无持久化 Volume 的 Docker 容器'
        : null,
    ]
      .filter(Boolean)
      .join(' / ');

    findings.push({
      id: 'DEPLOY-STORAGE-001',
      severity: 'P0',
      category: 'storage',
      storageTrap,
      file: sqliteSignals[0].file,
      line: sqliteSignals[0].line,
      title: '本地 SQLite 上云丢数据陷阱 (ephemeral-sqlite)',
      detail: `检测到本地 SQLite (${sqliteSignals.map((s) => s.signal).slice(0, 3).join(', ')}) 与无状态/无持久化卷平台 (${platformDesc}) 同时存在，冷启动或重新部署将清空数据。`,
      options: [
        'A. 改用云端托管数据库（Postgres / Turso / Cloudflare D1）',
        'B. 使用 VPS + Docker 挂载持久化卷（VOLUME / docker-compose volumes）',
        'C. 明确仅本地运行，不部署到无状态 Serverless 平台',
      ],
    });
  } else if (sqliteSignals.length > 0) {
    findings.push({
      id: 'DEPLOY-STORAGE-002',
      severity: 'P1',
      category: 'storage',
      storageTrap: null,
      file: sqliteSignals[0].file,
      line: sqliteSignals[0].line,
      title: '项目使用本地 SQLite 文件',
      detail: '若后续计划部署到 Serverless 平台或无卷容器，需提前迁移至云端托管数据库或挂载持久化卷。',
    });
  }

  if (localUploadSignals.length > 0 && platformInfo.isEphemeralPlatform) {
    findings.push({
      id: 'DEPLOY-STORAGE-003',
      severity: 'P1',
      category: 'storage',
      storageTrap: null,
      file: localUploadSignals[0].file,
      line: localUploadSignals[0].line,
      title: '无状态平台使用本地磁盘写入/上传目录',
      detail: 'Serverless 或无持久化卷容器重启后本地上传文件会丢失，建议改用 OSS/S3/R2 预签名直传。',
    });
  }

  return {
    storageTrap,
    sqliteDetected: sqliteSignals.length > 0,
    sqliteSignals,
    localUploadSignals,
    findings,
  };
}

function inspectCorsTlsAndEnv(targetDir, files) {
  const findings = [];
  const localhostFindings = [];
  const corsFindings = [];
  const proxyFindings = [];

  for (const rel of files) {
    if (TEST_PATH_RE.test(rel)) continue;
    const base = path.posix.basename(rel);
    if (base === '.env.example' || base === '.env.sample' || base === '.env.template' || base === 'package-lock.json') {
      continue;
    }
    if (!CODE_OR_CONFIG_EXT_RE.test(rel) && !base.startsWith('.env')) continue;

    const content = readTextSafe(path.join(targetDir, rel));
    if (!content) continue;
    const lines = content.split(/\r?\n/);

    // 1. CORS wildcard + credentials conflict
    const hasWildcardOrigin =
      /Access-Control-Allow-Origin['":\s=]+['"]?\*/i.test(content) ||
      /origin\s*:\s*(?:['"]\*['"]|true(?=\s*,?\s*credentials\s*:\s*true))/i.test(content);
    const hasCredentialsTrue =
      /Access-Control-Allow-Credentials['":\s=]+['"]?true/i.test(content) ||
      /credentials\s*:\s*true/i.test(content);
    if (hasWildcardOrigin && hasCredentialsTrue) {
      const hitIdx = lines.findIndex((l) => /Access-Control-Allow-Origin|credentials\s*:\s*true|origin\s*:\s*['"]\*/i.test(l));
      const item = {
        id: 'DEPLOY-CORS-001',
        severity: 'P0',
        category: 'cors',
        file: rel,
        line: hitIdx >= 0 ? hitIdx + 1 : 1,
        title: 'CORS 通配符 * 与 credentials: true 冲突',
        detail: '浏览器禁止 Access-Control-Allow-Origin: * 与 Access-Control-Allow-Credentials: true 同时使用，请改为显式允许的域名白名单。',
      };
      corsFindings.push(item);
      findings.push(item);
    }

    // 2. Nginx/Caddy/Express X-Forwarded-Proto & trust proxy checks
    if (/proxy_pass\b/i.test(content) && !/X-Forwarded-Proto/i.test(content)) {
      const idx = lines.findIndex((l) => /proxy_pass\b/i.test(l));
      const item = {
        id: 'DEPLOY-PROXY-001',
        severity: 'P1',
        category: 'tls-proxy',
        file: rel,
        line: idx >= 0 ? idx + 1 : 1,
        title: '反向代理配置缺少 X-Forwarded-Proto 透传',
        detail: '检测到 proxy_pass 但未透传 X-Forwarded-Proto，可能导致后端无法识别 HTTPS 协议、Cookie Secure 失效或 OAuth 回调变成 http://。',
      };
      proxyFindings.push(item);
      findings.push(item);
    }
    if (/\bexpress\s*\(/i.test(content) && /secure\s*:\s*true/i.test(content) && !/trust\s+proxy/i.test(content)) {
      const idx = lines.findIndex((l) => /secure\s*:\s*true/i.test(l));
      const item = {
        id: 'DEPLOY-PROXY-002',
        severity: 'P1',
        category: 'tls-proxy',
        file: rel,
        line: idx >= 0 ? idx + 1 : 1,
        title: '启用 Secure Cookie 但未配置 app.set("trust proxy", 1)',
        detail: '位于反向代理后方时，未启用 trust proxy 会导致 Express 无法识别 X-Forwarded-Proto 从而丢失 Secure Cookie。',
      };
      proxyFindings.push(item);
      findings.push(item);
    }

    // 3. Hardcoded localhost / 127.0.0.1 in non-test config/code
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:\/\/|#|\/\*|\*)/.test(line)) continue;
      if (/\bDEV_COACH\b|\bprocess\.env\./.test(line) && /\|\||\?\?/.test(line)) {
        // Fallback default like process.env.API_URL || 'http://localhost:3000' is acceptable when env override exists
        continue;
      }
      LOCALHOST_RE.lastIndex = 0;
      const m = LOCALHOST_RE.exec(line);
      if (m) {
        const item = {
          id: 'DEPLOY-LOCALHOST-001',
          severity: 'P1',
          category: 'localhost',
          file: rel,
          line: i + 1,
          match: m[0],
          title: '非测试代码/配置存在硬编码 localhost 地址',
          detail: `${rel}:${i + 1} 硬编码了 ${m[0]}，上线后将无法在用户浏览器或容器网络中访问，请改为环境变量读取。`,
        };
        localhostFindings.push(item);
        findings.push(item);
      }
    }
  }

  // 4. .env vs .env.example gaps (never leak secret values)
  const envDiff = inspectEnvFileDiff(targetDir);
  const envSummary = {
    templatePath: envDiff.templatePath,
    envExists: envDiff.envExists,
    gitignoreCoversEnv: envDiff.gitignoreCoversEnv,
    configuredCount: envDiff.configuredCount,
    missingKeys: envDiff.missingKeys,
    placeholderKeys: envDiff.placeholderKeys,
    extraEnvKeysUndocumented: [],
  };

  if (envDiff.envExists && envDiff.templatePath) {
    const tplSet = new Set(envDiff.templateEntries.map((e) => e.key));
    try {
      const envRaw = fs.readFileSync(path.join(targetDir, '.env'), 'utf8');
      for (const rawLine of envRaw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
        const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(rawLine);
        if (m && !tplSet.has(m[1])) {
          envSummary.extraEnvKeysUndocumented.push(m[1]);
        }
      }
    } catch {
      // ignore unreadable .env
    }
  }

  if (envSummary.missingKeys.length > 0 || envSummary.placeholderKeys.length > 0) {
    findings.push({
      id: 'DEPLOY-ENV-001',
      severity: 'P1',
      category: 'env',
      file: envDiff.templatePath || '.env',
      line: 1,
      title: '环境变量模板与本地 .env 存在缺口或占位符',
      detail: `缺失键: [${envSummary.missingKeys.join(', ') || '无'}]，占位符/空值键: [${envSummary.placeholderKeys.join(', ') || '无'}]（所有密钥值已脱敏 <REDACTED>）`,
    });
  }
  if (envSummary.extraEnvKeysUndocumented.length > 0) {
    findings.push({
      id: 'DEPLOY-ENV-002',
      severity: 'P1',
      category: 'env',
      file: '.env',
      line: 1,
      title: '.env 存在未同步到模板的环境变量（上线易漏配）',
      detail: `以下变量在 .env 中存在但未记录在 ${envDiff.templatePath}: ${envSummary.extraEnvKeysUndocumented.join(', ')}（值已隐藏 <REDACTED>）`,
    });
  }
  if (envDiff.envExists && !envDiff.gitignoreCoversEnv) {
    findings.push({
      id: 'DEPLOY-ENV-003',
      severity: 'P0',
      category: 'env',
      file: '.gitignore',
      line: 1,
      title: '.gitignore 未忽略 .env（存在密钥泄露风险）',
      detail: '项目存在 .env 文件但 .gitignore 未覆盖 .env，上线前请将 .env 加入 .gitignore。',
    });
  }

  return {
    findings,
    localhostFindings,
    corsFindings,
    proxyFindings,
    envSummary,
  };
}

function singleHttpRequest(urlObj, { method = 'GET', headers = {}, allowSelfSigned = false, timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    const isHttps = urlObj.protocol === 'https:';
    const client = isHttps ? https : http;
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };

    const reqOptions = {
      method,
      headers,
      timeout: timeoutMs,
      ...(isHttps ? { rejectUnauthorized: !allowSelfSigned } : {}),
    };

    const req = client.request(urlObj, reqOptions, (res) => {
      const chunks = [];
      let totalBytes = 0;
      res.on('data', (chunk) => {
        if (totalBytes < 16384) {
          chunks.push(chunk);
          totalBytes += chunk.length;
        }
      });
      res.on('end', () => {
        finish({
          ok: true,
          statusCode: res.statusCode || 0,
          headers: res.headers || {},
          body: Buffer.concat(chunks).toString('utf8').slice(0, 16384),
        });
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error(`请求超时 (${timeoutMs}ms)`));
    });
    req.on('error', (err) => {
      finish({
        ok: false,
        statusCode: 0,
        headers: {},
        body: '',
        error: err.message || String(err),
        code: err.code || null,
      });
    });
    req.end();
  });
}

function inspectTlsCert(urlObj, { allowSelfSigned = false, timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    const port = Number.parseInt(urlObj.port, 10) || 443;
    const host = urlObj.hostname;
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };

    const socket = tls.connect(
      {
        host,
        port,
        servername: host,
        rejectUnauthorized: !allowSelfSigned,
      },
      () => {
        try {
          const cert = socket.getPeerCertificate(false);
          const authorized = socket.authorized;
          const authError = socket.authorizationError ? String(socket.authorizationError) : null;
          socket.end();

          if (!cert || Object.keys(cert).length === 0) {
            finish({ ok: false, authorized, authorizationError: authError || '未返回服务端 TLS 证书' });
            return;
          }

          const validFrom = cert.valid_from || null;
          const validTo = cert.valid_to || null;
          const expiresMs = validTo ? Date.parse(validTo) : Number.NaN;
          const daysRemaining = Number.isFinite(expiresMs)
            ? Math.floor((expiresMs - Date.now()) / (24 * 60 * 60 * 1000))
            : null;

          finish({
            ok: true,
            authorized,
            authorizationError: authError,
            subject: cert.subject || null,
            issuer: cert.issuer || null,
            validFrom,
            validTo,
            daysRemaining,
          });
        } catch (err) {
          socket.destroy();
          finish({ ok: false, error: err.message || String(err) });
        }
      }
    );

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => {
      socket.destroy();
      finish({ ok: false, error: `TLS 握手超时 (${timeoutMs}ms)` });
    });
    socket.on('error', (err) => {
      finish({ ok: false, error: err.message || String(err), code: err.code || null });
    });
  });
}

async function probeLiveUrl(rawUrl, opts) {
  const findings = [];
  let urlObj;
  try {
    urlObj = new URL(rawUrl);
  } catch (err) {
    findings.push({
      id: 'DEPLOY-PROBE-URL-INVALID',
      severity: 'P0',
      category: 'probe',
      file: rawUrl,
      line: 1,
      title: '无效的 --probe-url 地址',
      detail: `无法解析探测 URL (${rawUrl}): ${err.message}`,
    });
    return { url: rawUrl, reachable: false, findings };
  }

  if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
    findings.push({
      id: 'DEPLOY-PROBE-URL-INVALID',
      severity: 'P0',
      category: 'probe',
      file: urlObj.href,
      line: 1,
      title: '仅支持 http:// 或 https:// 协议探测',
      detail: `不支持的协议: ${urlObj.protocol}`,
    });
    return { url: urlObj.href, reachable: false, findings };
  }

  let tlsReport = null;
  let httpRedirectReport = null;

  // 1. TLS certificate check for https://
  if (urlObj.protocol === 'https:') {
    tlsReport = await inspectTlsCert(urlObj, { allowSelfSigned: opts.allowSelfSigned });
    if (!tlsReport.ok) {
      findings.push({
        id: 'DEPLOY-PROBE-TLS-INVALID',
        severity: 'P0',
        category: 'tls',
        file: urlObj.href,
        line: 1,
        title: 'HTTPS TLS 证书校验失败',
        detail: `${urlObj.hostname} TLS 握手或证书验证失败: ${tlsReport.error || tlsReport.authorizationError}`,
      });
    } else {
      if (!tlsReport.authorized && !opts.allowSelfSigned) {
        findings.push({
          id: 'DEPLOY-PROBE-TLS-INVALID',
          severity: 'P0',
          category: 'tls',
          file: urlObj.href,
          line: 1,
          title: 'HTTPS 证书不受信任',
          detail: `证书校验未通过: ${tlsReport.authorizationError || 'untrusted certificate'}`,
        });
      }
      if (tlsReport.daysRemaining !== null && tlsReport.daysRemaining <= 0) {
        findings.push({
          id: 'DEPLOY-PROBE-TLS-EXPIRED',
          severity: 'P0',
          category: 'tls',
          file: urlObj.href,
          line: 1,
          title: 'HTTPS TLS 证书已过期',
          detail: `证书已于 ${tlsReport.validTo} 过期 (剩余 ${tlsReport.daysRemaining} 天)。`,
        });
      } else if (tlsReport.daysRemaining !== null && tlsReport.daysRemaining <= opts.tlsWarnDays) {
        findings.push({
          id: 'DEPLOY-PROBE-TLS-EXPIRING',
          severity: 'P1',
          category: 'tls',
          file: urlObj.href,
          line: 1,
          title: `HTTPS TLS 证书即将在 ${tlsReport.daysRemaining} 天内过期`,
          detail: `证书到期时间 ${tlsReport.validTo}，低于告警阈值 ${opts.tlsWarnDays} 天，请确认自动续签已开启。`,
        });
      }
    }
  }

  // 2. GET check (HTTP->HTTPS redirect for http://, status & stack-leak check)
  const getRes = await singleHttpRequest(urlObj, {
    method: 'GET',
    allowSelfSigned: opts.allowSelfSigned,
  });

  if (!getRes.ok) {
    findings.push({
      id: 'DEPLOY-PROBE-UNREACHABLE',
      severity: 'P0',
      category: 'probe',
      file: urlObj.href,
      line: 1,
      title: '目标上线地址无法连接',
      detail: `GET ${urlObj.href} 请求失败: ${getRes.error}`,
    });
    return {
      url: urlObj.href,
      reachable: false,
      tls: tlsReport,
      httpRedirect: httpRedirectReport,
      corsPreflight: null,
      getStatus: null,
      findings,
    };
  }

  if (urlObj.protocol === 'http:') {
    const loc = String(getRes.headers.location || '');
    const isRedirectStatus = [301, 302, 307, 308].includes(getRes.statusCode);
    const redirectsToHttps = isRedirectStatus && /^https:\/\//i.test(loc);
    httpRedirectReport = {
      checked: true,
      statusCode: getRes.statusCode,
      location: loc || null,
      redirectsToHttps,
    };
    if (!redirectsToHttps) {
      findings.push({
        id: 'DEPLOY-PROBE-HTTP-REDIRECT',
        severity: 'P1',
        category: 'tls',
        file: urlObj.href,
        line: 1,
        title: 'HTTP 未强制 301/308 重定向至 HTTPS',
        detail: `GET ${urlObj.href} 返回 HTTP ${getRes.statusCode}${loc ? ` (Location: ${loc})` : ''}，未将明文 HTTP 重定向到 HTTPS。`,
      });
    }
  }

  if (getRes.statusCode >= 500) {
    findings.push({
      id: 'DEPLOY-PROBE-5XX',
      severity: 'P0',
      category: 'probe',
      file: urlObj.href,
      line: 1,
      title: `线上接口返回服务端异常 HTTP ${getRes.statusCode}`,
      detail: `GET ${urlObj.href} 返回 ${getRes.statusCode}，服务可能未正常启动或缺少生产环境变量。`,
    });
  }

  if (/(?:\bat\s+[A-Za-z0-9_.$]+\s+\([^)]+:\d+:\d+\)|Traceback \(most recent call last\)|SQLITE_ERROR)/i.test(getRes.body)) {
    findings.push({
      id: 'DEPLOY-PROBE-STACK-LEAK',
      severity: 'P1',
      category: 'probe',
      file: urlObj.href,
      line: 1,
      title: '线上响应体疑似泄露调试堆栈或数据库错误细节',
      detail: scrubText(getRes.body.slice(0, 200)),
    });
  }

  // 3. OPTIONS CORS preflight check
  const probeOrigin = 'https://probe.dev-coach.local';
  const optRes = await singleHttpRequest(urlObj, {
    method: 'OPTIONS',
    allowSelfSigned: opts.allowSelfSigned,
    headers: {
      Origin: probeOrigin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type,authorization',
    },
  });

  let corsPreflight = null;
  if (optRes.ok) {
    const acao = optRes.headers['access-control-allow-origin'] || null;
    const acac = optRes.headers['access-control-allow-credentials'] || null;
    const acam = optRes.headers['access-control-allow-methods'] || null;
    const vary = optRes.headers.vary || null;
    const credsEnabled = String(acac || '').trim().toLowerCase() === 'true';
    const varyList = String(vary || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const hasVaryOrigin = varyList.includes('origin');

    corsPreflight = {
      statusCode: optRes.statusCode,
      allowOrigin: acao,
      allowCredentials: credsEnabled,
      allowMethods: acam,
      vary,
      hasVaryOrigin,
    };

    if (acao === '*' && credsEnabled) {
      findings.push({
        id: 'DEPLOY-PROBE-CORS-WILDCARD-CREDS',
        severity: 'P0',
        category: 'cors',
        file: urlObj.href,
        line: 1,
        title: '实测 OPTIONS 预检返回 Access-Control-Allow-Origin: * 且 Allow-Credentials: true',
        detail: '浏览器会直接拦截该响应，请将 Access-Control-Allow-Origin 改为受信任的精确域名白名单。',
      });
    } else if (acao === probeOrigin && credsEnabled) {
      findings.push({
        id: 'DEPLOY-PROBE-CORS-REFLECT-CREDS',
        severity: 'P0',
        category: 'cors',
        file: urlObj.href,
        line: 1,
        title: '实测 OPTIONS 预检无条件反射任意 Origin 且开启 Allow-Credentials: true',
        detail: `探测发送 Origin: ${probeOrigin} 后服务端直接回显并允许携带凭据，存在高危跨域劫持风险。`,
      });
    }

    if (acao && acao !== '*' && !hasVaryOrigin) {
      findings.push({
        id: 'DEPLOY-PROBE-CORS-VARY',
        severity: 'P1',
        category: 'cors',
        file: urlObj.href,
        line: 1,
        title: 'CORS 响应返回具体 Origin 但缺少 Vary: Origin 头',
        detail: `Access-Control-Allow-Origin=${acao} 时缺少 Vary: Origin，可能导致 CDN/反代缓存串源。`,
      });
    }
  }

  return {
    url: urlObj.href,
    reachable: true,
    getStatus: getRes.statusCode,
    tls: tlsReport,
    httpRedirect: httpRedirectReport,
    corsPreflight,
    findings,
  };
}

const LOG_TRAP_RULES = [
  {
    id: 'DEPLOY-LOG-PORT',
    severity: 'P0',
    category: 'logs-port',
    regex: /\b(?:EADDRINUSE|address already in use)\b/i,
    title: '日志检测到端口冲突 (EADDRINUSE)',
    advice: '生产容器需监听平台注入的 process.env.PORT (如 0.0.0.0:$PORT)，或释放被占用的端口。',
  },
  {
    id: 'DEPLOY-LOG-ENV',
    severity: 'P0',
    category: 'logs-env',
    regex: /(?:Missing\s+(?:required\s+)?env(?:ironment)?(?:\s+variable)?|is\s+not\s+set|process\.env\.[A-Z0-9_]+\s+(?:is\s+undefined|missing)|KeyError:\s*['"][A-Z0-9_]+['"]|Environment\s+variable\s+not\s+found)/i,
    title: '日志检测到环境变量缺失或未配置',
    advice: '核对部署平台（Vercel/Cloudflare/Docker Compose）后台是否已填入 .env.example 中所有必需变量。',
  },
  {
    id: 'DEPLOY-LOG-STORAGE',
    severity: 'P0',
    category: 'logs-storage',
    regex: /(?:SQLITE_CANTOPEN|SQLITE_READONLY|EROFS:\s*read-only file system|ENOENT:.*(?:\.db|\.sqlite|uploads))/i,
    title: '日志检测到本地 SQLite/磁盘写入失败',
    advice: 'Serverless 或只读容器环境不可依赖本地磁盘文件，请改用托管数据库或挂载持久化 Volume。',
  },
  {
    id: 'DEPLOY-LOG-CRASH',
    severity: 'P0',
    category: 'logs-crash',
    regex: /(?:UnhandledPromiseRejection|FATAL ERROR|JavaScript heap out of memory|CrashLoopBackOff|ECONNREFUSED|OutOfMemory|SIGKILL)/i,
    title: '日志检测到进程崩溃或连接拒绝 (Crash / ECONNREFUSED)',
    advice: '检查启动命令、数据库连接地址、内存限制与未捕获异步异常。',
  },
  {
    id: 'DEPLOY-LOG-TLS-PROXY',
    severity: 'P1',
    category: 'logs-tls',
    regex: /(?:ERR_TLS_|UNABLE_TO_VERIFY_LEAF_SIGNATURE|DEPTH_ZERO_SELF_SIGNED_CERT|ERR_SSL_|502 Bad Gateway|504 Gateway Timeout)/i,
    title: '日志检测到 TLS 握手或反向代理超时错误',
    advice: '检查上游服务是否监听正确地址及反向代理证书/超时配置。',
  },
];

function inspectLogsFile(logsFileArg, targetDir, includeScrubbedSummary) {
  const resolvedPath = path.isAbsolute(logsFileArg) ? logsFileArg : path.resolve(targetDir, logsFileArg);
  if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
    throw new Error(`日志文件不存在或不是有效文件: ${resolvedPath}`);
  }
  const raw = fs.readFileSync(resolvedPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const findings = [];
  const matchedRules = new Set();
  const scrubbedLines = lines.map((l) => scrubText(l));
  const trapHits = [];

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const cleanLine = scrubbedLines[i];
    for (const rule of LOG_TRAP_RULES) {
      if (rule.regex.test(rawLine)) {
        trapHits.push({ line: i + 1, id: rule.id, snippet: cleanLine.trim().slice(0, 200) });
        if (!matchedRules.has(rule.id)) {
          matchedRules.add(rule.id);
          findings.push({
            id: rule.id,
            severity: rule.severity,
            category: rule.category,
            file: normalizePathSlashes(logsFileArg),
            line: i + 1,
            title: rule.title,
            detail: `${cleanLine.trim().slice(0, 200)} — ${rule.advice}`,
          });
        }
      }
    }
  }

  const scrubbedSummary = scrubbedLines.filter((l) => l.trim()).slice(-50);

  return {
    file: normalizePathSlashes(resolvedPath),
    totalLines: lines.length,
    scrubbed: true,
    redactionCount: lines.reduce((acc, l, idx) => acc + (l !== scrubbedLines[idx] ? 1 : 0), 0),
    trapHitsCount: trapHits.length,
    trapHits: trapHits.slice(0, 20),
    ...(includeScrubbedSummary ? { scrubbedSummary } : { scrubbedExcerpt: scrubbedSummary.slice(-15) }),
    findings,
  };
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

  if ((opts.checkStorage || opts.checkCorsTls) && (!fs.existsSync(opts.target) || !fs.statSync(opts.target).isDirectory())) {
    const msg = `目标项目目录不存在或不是有效目录: ${opts.target}`;
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
    } else {
      console.error(`❌ ${msg}`);
    }
    process.exit(1);
  }

  const needFiles = opts.checkStorage || opts.checkCorsTls;
  const files = needFiles ? collectInspectableFiles(opts.target) : [];
  const platformInfo = needFiles ? detectPlatformSignals(opts.target, opts.targetPlatform) : { effectivePlatform: opts.targetPlatform, detectedPlatforms: [] };
  const storageRes = opts.checkStorage
    ? inspectStorage(opts.target, files, platformInfo)
    : { storageTrap: null, sqliteDetected: false, sqliteSignals: [], localUploadSignals: [], findings: [] };
  const corsTlsRes = opts.checkCorsTls
    ? inspectCorsTlsAndEnv(opts.target, files)
    : { findings: [], localhostFindings: [], corsFindings: [], proxyFindings: [], envSummary: null };

  const probeRes = opts.probeUrl ? await probeLiveUrl(opts.probeUrl, opts) : null;
  let logsRes = null;
  if (opts.logsFile) {
    try {
      logsRes = inspectLogsFile(opts.logsFile, opts.target, opts.logsScrub);
    } catch (err) {
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
      } else {
        console.error(`❌ ${err.message}`);
      }
      process.exit(1);
    }
  }

  const allFindings = [
    ...storageRes.findings,
    ...corsTlsRes.findings,
    ...(probeRes ? probeRes.findings : []),
    ...(logsRes ? logsRes.findings : []),
  ];
  const p0Count = allFindings.filter((f) => f.severity === 'P0').length;
  const p1Count = allFindings.filter((f) => f.severity === 'P1').length;
  const ok = p0Count === 0;

  const result = {
    ok,
    targetDir: normalizePathSlashes(opts.target),
    targetPlatform: platformInfo.effectivePlatform,
    detectedPlatforms: platformInfo.detectedPlatforms,
    storageTrap: storageRes.storageTrap,
    p0Count,
    p1Count,
    checks: {
      storage: opts.checkStorage,
      corsTls: opts.checkCorsTls,
      probeUrl: Boolean(opts.probeUrl),
      logs: Boolean(opts.logsFile),
    },
    storage: storageRes,
    corsTls: opts.checkCorsTls
      ? {
          localhostCount: corsTlsRes.localhostFindings.length,
          corsConflictCount: corsTlsRes.corsFindings.length,
          proxyIssueCount: corsTlsRes.proxyFindings.length,
          envSummary: corsTlsRes.envSummary,
        }
      : null,
    ...(probeRes ? { probe: probeRes } : {}),
    ...(logsRes ? { logs: logsRes } : {}),
    findings: allFindings,
  };

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    process.exit(ok ? 0 : 1);
  }

  console.log('=== Dev Coach 上线前部署门禁 (deploy-gate) ===');
  console.log(`目标目录: ${result.targetDir} | 平台: ${result.targetPlatform || '未显式指定/通用'}`);
  if (probeRes) {
    console.log(`线上探测 URL: ${probeRes.url} (可达=${probeRes.reachable}, GET=${probeRes.getStatus ?? 'N/A'})`);
  }
  if (logsRes) {
    console.log(`日志检查: ${logsRes.file} (共 ${logsRes.totalLines} 行, 已脱敏行=${logsRes.redactionCount}, 命中陷阱=${logsRes.trapHitsCount})`);
    if (opts.logsScrub && Array.isArray(logsRes.scrubbedSummary)) {
      console.log('--- 脱敏日志摘要 (<REDACTED>) ---');
      for (const line of logsRes.scrubbedSummary) {
        console.log(line);
      }
      console.log('--- 脱敏日志摘要结束 ---');
    }
  }
  if (allFindings.length === 0) {
    console.log('✅ 未发现上线前存储、CORS、反代、TLS、探针或环境变量风险。');
    process.exit(0);
  }

  for (const f of allFindings) {
    const icon = f.severity === 'P0' ? '❌' : '⚠️';
    console.log(`${icon} [${f.severity}] ${f.id} (${f.file}:${f.line}) ${f.title}`);
    console.log(`   ${f.detail}`);
    if (Array.isArray(f.options)) {
      for (const opt of f.options) {
        console.log(`   - ${opt}`);
      }
    }
  }
  console.log(`\n汇总: P0 阻断=${p0Count}, P1 提醒=${p1Count}`);
  process.exit(ok ? 0 : 1);
}

main();
