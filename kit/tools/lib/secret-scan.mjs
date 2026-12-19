import fs from 'node:fs';
import path from 'node:path';
import {
  RUNTIME_EXCLUDE_FILES,
  SAFE_ENV_TEMPLATE_RE,
  HIGH_CONFIDENCE_SECRET_RULES,
} from './constants.mjs';
import { isTextBuffer, tryGit } from './fs-git.mjs';

export const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;
const ENV_FILE_RE = /^\.env(?:\..+)?$/i;
const SECRET_KEY_CORE =
  '(?:password|passwd|secret|api_key|apikey|access_token|auth_token|private_key|client_secret|secret_key|db_pass(?:word)?)';
const SECRET_KEY_IDENT = `[A-Za-z0-9_.-]{0,64}${SECRET_KEY_CORE}[A-Za-z0-9_.-]{0,64}`;
const GENERIC_ASSIGN_QUOTED_RE = new RegExp(
  `(?:^|[\\s,{;(\\[)])(?:(?:const|let|var|export)\\s+)?(?:(['"\`])${SECRET_KEY_IDENT}\\1\\]?|${SECRET_KEY_IDENT})\\s*[:=]\\s*(['"\`])([^\\r\\n'"\`]{8,})\\2`,
  'ig'
);
const GENERIC_ASSIGN_UNQUOTED_RE = new RegExp(
  `^\\s*(?:export\\s+)?(?:(['"\`])${SECRET_KEY_IDENT}\\1|${SECRET_KEY_IDENT})\\s*[:=]\\s*([^\\s'"\`#,;]{8,})\\s*(?:#.*)?$`,
  'i'
);
const LONG_LINE_CHUNK_SIZE = 16384;
const LONG_LINE_CHUNK_OVERLAP = 4096;

export function resolveMaxFileBytes(overrideBytes) {
  if (typeof overrideBytes === 'number' && Number.isFinite(overrideBytes) && overrideBytes > 0) {
    return overrideBytes;
  }
  const raw = process.env.DEV_COACH_CHECKPOINT_MAX_BYTES;
  if (raw && /^\d+$/.test(raw.trim())) {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_MAX_FILE_BYTES;
}

export function isRuntimeExcluded(rel) {
  const norm = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return RUNTIME_EXCLUDE_FILES.some((ex) => {
    if (ex.endsWith('/')) {
      return norm === ex.slice(0, -1) || norm.startsWith(ex);
    }
    return norm === ex;
  });
}

export function isSafeEnvTemplate(rel) {
  const base = path.posix.basename(String(rel || '').replace(/\\/g, '/'));
  return SAFE_ENV_TEMPLATE_RE.test(base);
}

export function isBlockedEnvFile(rel) {
  const base = path.posix.basename(String(rel || '').replace(/\\/g, '/'));
  return ENV_FILE_RE.test(base) && !SAFE_ENV_TEMPLATE_RE.test(base);
}

export function maskSecret(raw) {
  const s = String(raw || '').trim();
  if (!s || s.includes('PRIVATE KEY') || s.length <= 8) {
    return '[REDACTED]';
  }
  if (s.length <= 12) {
    return `${s.slice(0, 2)}****${s.slice(-2)}`;
  }
  const headLen = Math.min(8, Math.floor(s.length / 4));
  return `${s.slice(0, headLen)}****${s.slice(-4)}`;
}

export function isPlaceholderSecret(val) {
  const v = String(val || '').trim();
  if (!v) return true;
  if (
    v.includes('${') ||
    v.includes('{{') ||
    /^<[^>]+>$/.test(v) ||
    /(?:process\.env|os\.environ|os\.getenv|import\.meta\.env|\bENV\[)/i.test(v)
  ) {
    return true;
  }
  if (
    /^(?:your[_-]|example|sample|demo|dummy|fake|placeholder|changeme|change[_-]me|replace[_-]me|redacted|test[_-]?(?:key|secret|pass|token)?$|string$|required$|null$|undefined$|none$|true$|false$)/i.test(
      v
    )
  ) {
    return true;
  }
  if (/^(.)\1+$/u.test(v) || /\*{3,}|\.{3,}/.test(v)) {
    return true;
  }
  if (/\p{Script=Han}/u.test(v) || /^(?:please|enter|invalid|must|missing|required)\b/i.test(v)) {
    return true;
  }
  return false;
}

export function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

function findQuotedCredentialInLine(line) {
  const step = LONG_LINE_CHUNK_SIZE - LONG_LINE_CHUNK_OVERLAP;
  const totalLen = line.length;
  for (let start = 0; start < totalLen; start += step) {
    const chunk = totalLen <= LONG_LINE_CHUNK_SIZE ? line : line.slice(start, start + LONG_LINE_CHUNK_SIZE);
    for (const m of chunk.matchAll(GENERIC_ASSIGN_QUOTED_RE)) {
      if (start > 0 && m.index === 0 && !/[\s,{;(\[)]/.test(line[start - 1])) {
        continue;
      }
      const val = m[3];
      if (val && !isPlaceholderSecret(val)) {
        return val;
      }
    }
    if (start + LONG_LINE_CHUNK_SIZE >= totalLen) break;
  }
  return null;
}

export function scanBufferForSecrets(bufferOrRel, relOrBuffer = '') {
  let buf = bufferOrRel;
  let rel = relOrBuffer;
  if (typeof bufferOrRel === 'string' && (Buffer.isBuffer(relOrBuffer) || relOrBuffer instanceof Uint8Array)) {
    buf = relOrBuffer;
    rel = bufferOrRel;
  }
  if (!Buffer.isBuffer(buf)) {
    if (buf instanceof Uint8Array) {
      buf = Buffer.from(buf);
    } else if (typeof buf === 'string') {
      buf = Buffer.from(buf, 'utf8');
    } else {
      return [];
    }
  }

  if (!isTextBuffer(buf)) return [];
  const relPath = String(rel || '');
  const text = buf.toString('utf8');
  const lines = text.split(/\r?\n/);
  const skipGeneric = isSafeEnvTemplate(relPath);
  const hits = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (!line) continue;

    let matchedHigh = false;
    for (const rule of HIGH_CONFIDENCE_SECRET_RULES) {
      rule.regex.lastIndex = 0;
      const m = rule.regex.exec(line);
      if (m) {
        hits.push({
          line: idx + 1,
          rule: rule.id,
          detail: `疑似${rule.label} (${maskSecret(m[0])})`,
          sample: maskSecret(m[0]),
        });
        matchedHigh = true;
        break;
      }
    }
    if (matchedHigh || skipGeneric) continue;

    const quotedSecret = findQuotedCredentialInLine(line);
    if (quotedSecret) {
      const masked = maskSecret(quotedSecret);
      hits.push({
        line: idx + 1,
        rule: 'hardcoded-credential',
        detail: `疑似硬编码凭据赋值 (${masked})`,
        sample: masked,
      });
      continue;
    }

    const unquotedMatch = GENERIC_ASSIGN_UNQUOTED_RE.exec(line);
    if (unquotedMatch && !isPlaceholderSecret(unquotedMatch[2])) {
      const masked = maskSecret(unquotedMatch[2]);
      hits.push({
        line: idx + 1,
        rule: 'hardcoded-credential',
        detail: `疑似硬编码凭据赋值 (${masked})`,
        sample: masked,
      });
    }
  }

  return hits;
}

export function collectPreCommitCandidates(projectRoot) {
  const root = path.resolve(projectRoot || process.cwd());
  if (!fs.existsSync(root)) return [];

  const candidates = new Map();
  const statusRes = tryGit(root, ['status', '--porcelain=v1', '-uall', '-z'], { raw: true });
  if (statusRes.ok && statusRes.out) {
    const tokens = statusRes.out.split('\0');
    for (let i = 0; i < tokens.length; i += 1) {
      const entry = tokens[i];
      if (!entry) continue;
      const x = entry[0];
      const y = entry[1];
      const rel = entry.slice(3).replace(/\\/g, '/');
      if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
        i += 1;
      }
      if (!rel || x === 'D' || y === 'D') continue;
      if (isRuntimeExcluded(rel)) continue;
      candidates.set(rel, {
        path: rel,
        tracked: x !== '?' && x !== 'A' && !(x === ' ' && y === '?'),
        staged: x !== ' ' && x !== '?',
      });
    }
  }

  const lsRes = tryGit(root, ['ls-files', '-z'], { raw: true });
  if (lsRes.ok && lsRes.out) {
    for (const rawPath of lsRes.out.split('\0')) {
      if (!rawPath) continue;
      const rel = rawPath.replace(/\\/g, '/');
      if (isRuntimeExcluded(rel)) continue;
      if (isBlockedEnvFile(rel) && !candidates.has(rel)) {
        candidates.set(rel, {
          path: rel,
          tracked: true,
          staged: false,
        });
      }
    }
  }

  return [...candidates.values()].sort((a, b) => a.path.localeCompare(b.path));
}

export function buildPreCommitGuidance(blocked) {
  if (!Array.isArray(blocked) || blocked.length === 0) return [];
  const hasEnv = blocked.some((b) => b.reason === 'env-file');
  const hasLarge = blocked.some((b) => b.reason === 'large-file');
  const hasSecret = blocked.some((b) => b.reason === 'hardcoded-secret');
  const trackedPaths = blocked.filter((b) => b.tracked).map((b) => b.path);
  const stagedOnlyPaths = blocked.filter((b) => !b.tracked && b.staged).map((b) => b.path);

  const guidance = [];
  if (hasEnv) {
    guidance.push('请将敏感环境文件加入 .gitignore（例如：.env 与 .env.*，可保留 !.env.example）');
  }
  if (hasLarge) {
    guidance.push('请将超限大文件加入 .gitignore，或改用对象存储 / Git LFS（可通过 DEV_COACH_CHECKPOINT_MAX_BYTES 调整阈值）');
  }
  if (hasSecret) {
    guidance.push('请移除源码/配置中的硬编码密钥与密码，改为读取环境变量，并将真实凭据放入已被 .gitignore 忽略的 .env 文件');
  }
  if (trackedPaths.length > 0) {
    guidance.push(`以下文件已被 Git 追踪，请先执行 git rm --cached ${trackedPaths.join(' ')}`);
  }
  if (stagedOnlyPaths.length > 0) {
    guidance.push(`以下文件已被暂存，请先执行 git reset HEAD ${stagedOnlyPaths.join(' ')}`);
  }
  return guidance;
}

export function inspectPreCommitGuard(projectRoot, options = {}) {
  const root = path.resolve(projectRoot || process.cwd());
  const maxFileBytes = resolveMaxFileBytes(options.maxFileBytes);
  const candidates = collectPreCommitCandidates(root);
  const blocked = [];

  for (const item of candidates) {
    const absPath = path.join(root, item.path);
    if (isBlockedEnvFile(item.path)) {
      blocked.push({
        path: item.path,
        reason: 'env-file',
        detail: '敏感环境配置文件 (.env*) 禁止提交进 Git 历史',
        tracked: item.tracked,
        staged: item.staged,
      });
      continue;
    }

    let lst;
    try {
      lst = fs.lstatSync(absPath);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink() || !lst.isFile()) continue;

    if (lst.size > maxFileBytes) {
      blocked.push({
        path: item.path,
        reason: 'large-file',
        detail: `文件体积 ${formatBytes(lst.size)} 超过上限 ${formatBytes(maxFileBytes)}`,
        bytes: lst.size,
        maxBytes: maxFileBytes,
        tracked: item.tracked,
        staged: item.staged,
      });
      continue;
    }

    let buf;
    try {
      buf = fs.readFileSync(absPath);
    } catch {
      continue;
    }
    const secretHits = scanBufferForSecrets(buf, item.path);
    if (secretHits.length > 0) {
      const first = secretHits[0];
      blocked.push({
        path: item.path,
        reason: 'hardcoded-secret',
        line: first.line,
        rule: first.rule,
        sample: first.sample,
        detail: `第 ${first.line} 行检测到${first.detail}`,
        tracked: item.tracked,
        staged: item.staged,
      });
    }
  }

  const blockedEnvFiles = blocked.filter((b) => b.reason === 'env-file');
  const secretFindings = blocked.filter((b) => b.reason === 'hardcoded-secret');
  const oversizedFiles = blocked.filter((b) => b.reason === 'large-file');
  const guidance = buildPreCommitGuidance(blocked);
  const issues = blocked.map(
    (b) => `${b.path}${b.line ? `:${b.line}` : ''} [${b.reason}]: ${b.detail}`
  );

  return {
    ok: blocked.length === 0,
    blocked,
    issues,
    blockedEnvFiles,
    secretFindings,
    oversizedFiles,
    guidance,
  };
}
