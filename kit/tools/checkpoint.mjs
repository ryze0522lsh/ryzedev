#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  RUNTIME_EXCLUDE_FILES,
  SAFE_ENV_TEMPLATE_RE,
  HIGH_CONFIDENCE_SECRET_RULES,
} from './lib/constants.mjs';
import {
  isTextBuffer,
  sha256Buffer,
  runGit as runGitBase,
  tryGit as tryGitBase,
  hasHeadCommit as hasHeadCommitBase,
  getCommitIdentityArgs as getCommitIdentityArgsBase,
  isReadonlyGitError,
  buildReadonlyGitGuidance,
} from './lib/fs-git.mjs';

const PROJECT_ROOT = process.cwd();
const DEV_COACH_DIR = path.join(PROJECT_ROOT, '.dev-coach');
const STORE_PATH = path.join(DEV_COACH_DIR, 'checkpoints.json');
const TAG_PREFIX = 'devcoach-cp-';

const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;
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

function resolveMaxFileBytes() {
  const raw = process.env.DEV_COACH_CHECKPOINT_MAX_BYTES;
  if (raw && /^\d+$/.test(raw.trim())) {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_MAX_FILE_BYTES;
}

function isRuntimeExcluded(rel) {
  const norm = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return RUNTIME_EXCLUDE_FILES.some((ex) => {
    if (ex.endsWith('/')) {
      return norm === ex.slice(0, -1) || norm.startsWith(ex);
    }
    return norm === ex;
  });
}

function isSafeEnvTemplate(rel) {
  const base = path.posix.basename(String(rel || '').replace(/\\/g, '/'));
  return SAFE_ENV_TEMPLATE_RE.test(base);
}

function isBlockedEnvFile(rel) {
  const base = path.posix.basename(String(rel || '').replace(/\\/g, '/'));
  return ENV_FILE_RE.test(base) && !SAFE_ENV_TEMPLATE_RE.test(base);
}

function maskSecret(raw) {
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

function isPlaceholderSecret(val) {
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

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

function runGit(args, options = {}) {
  return runGitBase(PROJECT_ROOT, args, options);
}

function tryGit(args, options = {}) {
  return tryGitBase(PROJECT_ROOT, args, options);
}

function collectPreCommitCandidates() {
  const candidates = new Map();
  const rawStatus = runGit(['status', '--porcelain=v1', '-uall', '-z'], { raw: true });
  const tokens = rawStatus.split('\0');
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

  const lsRes = tryGit(['ls-files', '-z'], { raw: true });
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

function scanBufferForSecrets(rel, buf) {
  if (!isTextBuffer(buf)) return [];
  const text = buf.toString('utf8');
  const lines = text.split(/\r?\n/);
  const skipGeneric = isSafeEnvTemplate(rel);
  const hits = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (!line) continue;

    let matchedHigh = false;
    for (const rule of HIGH_CONFIDENCE_SECRET_RULES) {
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

function inspectPreCommitGuard() {
  const maxFileBytes = resolveMaxFileBytes();
  const candidates = collectPreCommitCandidates();
  const blocked = [];

  for (const item of candidates) {
    const absPath = path.join(PROJECT_ROOT, item.path);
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
    const secretHits = scanBufferForSecrets(item.path, buf);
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

  if (blocked.length === 0) return;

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

  const lines = [
    `提交前安全检查拦截：发现 ${blocked.length} 项高风险文件或敏感凭据，已阻止本次存档（Git 暂存区保持干净）：`,
    ...blocked.map((b) => `  - ${b.path}${b.line ? `:${b.line}` : ''} [${b.reason}]: ${b.detail}`),
    '处理建议：',
    ...guidance.map((g) => `  * ${g}`),
  ];
  const err = new Error(lines.join('\n'));
  err.blocked = blocked;
  err.guidance = guidance;
  throw err;
}

function isStealthMode() {
  for (const rel of ['continue-state.json', 'state.json']) {
    const filePath = path.join(DEV_COACH_DIR, rel);
    if (!fs.existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && (parsed.mode === 'stealth' || parsed.hostingMode === 'stealth')) {
        return true;
      }
      if (rel === 'continue-state.json' && parsed && parsed.mode) {
        return false;
      }
    } catch {
      // ignore malformed state file
    }
  }
  return false;
}

function makeReadonlyGitError(actionLabel, cause) {
  const guidance = buildReadonlyGitGuidance(actionLabel);
  const detail = cause && cause.message ? cause.message : String(cause || '');
  const err = new Error(
    `检测到 .git/ 只读权限受限，无法${actionLabel}${detail ? `（${detail}）` : ''}。请改用 -s danger-full-access / 宿主 Git，或附加 --fallback-backup 仅保存本地文件备份。`
  );
  err.sandboxReadonlyGit = true;
  err.guidance = guidance;
  return err;
}

function ensureStoreExcluded() {
  const excludeRelRes = tryGit(['rev-parse', '--git-path', 'info/exclude']);
  if (excludeRelRes.ok && excludeRelRes.out) {
    const excludePath = path.isAbsolute(excludeRelRes.out)
      ? excludeRelRes.out
      : path.join(PROJECT_ROOT, excludeRelRes.out);
    try {
      fs.mkdirSync(path.dirname(excludePath), { recursive: true });
      let existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
      const lines = existing.split(/\r?\n/).map((line) => line.trim());
      if (!lines.includes('.dev-coach/')) {
        const toAdd = [];
        for (const rel of RUNTIME_EXCLUDE_FILES) {
          if (!lines.includes(rel)) {
            toAdd.push(rel);
            lines.push(rel);
          }
        }
        if (toAdd.length > 0) {
          const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
          existing = `${existing}${prefix}${toAdd.join('\n')}\n`;
          fs.writeFileSync(excludePath, existing, 'utf8');
        }
      }
    } catch (err) {
      if (isReadonlyGitError(err)) {
        throw makeReadonlyGitError('写入 .git/info/exclude', err);
      }
      throw err;
    }
  }
  for (const rel of RUNTIME_EXCLUDE_FILES) {
    const tracked = tryGit(['ls-files', '--error-unmatch', '--', rel]);
    if (tracked.ok) {
      const rmRes = tryGit(['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', rel]);
      if (!rmRes.ok && isReadonlyGitError(rmRes.stderr || rmRes.out)) {
        throw makeReadonlyGitError('更新 Git 暂存索引', rmRes.stderr || rmRes.out);
      }
    }
  }
}

function ensureGitRepo() {
  const inside = tryGit(['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.out !== 'true') {
    try {
      runGit(['init']);
    } catch (err) {
      if (isReadonlyGitError(err)) {
        throw makeReadonlyGitError('初始化 .git 仓库', err);
      }
      throw err;
    }
    const gitignorePath = path.join(PROJECT_ROOT, '.gitignore');
    if (!fs.existsSync(gitignorePath)) {
      fs.writeFileSync(
        gitignorePath,
        ['node_modules/', '.DS_Store', 'Thumbs.db', '.dev-coach-tmp/', 'dist/', '.next/'].join('\n') + '\n',
        'utf8'
      );
    }
  }
  ensureStoreExcluded();
}

function getCommitIdentityArgs() {
  return getCommitIdentityArgsBase(PROJECT_ROOT);
}

function hasHeadCommit() {
  return hasHeadCommitBase(PROJECT_ROOT);
}

function loadStore() {
  if (!fs.existsSync(STORE_PATH)) {
    return [];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveStore(entries) {
  fs.mkdirSync(DEV_COACH_DIR, { recursive: true });
  fs.writeFileSync(STORE_PATH, JSON.stringify(entries, null, 2) + '\n', 'utf8');
}

function nextTagId(entries) {
  let maxNum = 0;
  for (const item of entries) {
    const m = /^devcoach-cp-(\d+)$/.exec(item.tag || item.id || '');
    if (m) {
      maxNum = Math.max(maxNum, Number.parseInt(m[1], 10));
    }
  }
  const existingTagsRes = tryGit(['tag', '-l', `${TAG_PREFIX}*`]);
  if (existingTagsRes.ok && existingTagsRes.out) {
    for (const line of existingTagsRes.out.split(/\r?\n/)) {
      const m = /^devcoach-cp-(\d+)$/.exec(line.trim());
      if (m) {
        maxNum = Math.max(maxNum, Number.parseInt(m[1], 10));
      }
    }
  }
  const next = String(maxNum + 1).padStart(3, '0');
  return `${TAG_PREFIX}${next}`;
}

function collectBackupCandidateFiles() {
  const inside = tryGit(['rev-parse', '--is-inside-work-tree']);
  if (inside.ok && inside.out === 'true') {
    const rawStatus = tryGit(['status', '--porcelain=v1', '-uall', '-z'], { raw: true });
    if (rawStatus.ok) {
      const files = [];
      const seen = new Set();
      const tokens = rawStatus.out.split('\0');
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
        if (
          isRuntimeExcluded(rel) ||
          rel.startsWith('.dev-coach/backups/') ||
          rel.startsWith('.git/')
        ) {
          continue;
        }
        const abs = path.join(PROJECT_ROOT, rel);
        try {
          const lst = fs.lstatSync(abs);
          if (!lst.isSymbolicLink() && lst.isFile() && !seen.has(rel)) {
            seen.add(rel);
            files.push(rel);
          }
        } catch {
          // ignore unreadable entry
        }
      }
      if (files.length > 0) {
        return files.sort();
      }
    }
  }

  const fallbackSkip = new Set([
    '.git',
    'node_modules',
    '.venv',
    'venv',
    'outputs',
    '.runtime',
    'dist',
    'build',
  ]);
  const out = [];
  function walk(dirAbs) {
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (fallbackSkip.has(entry.name)) continue;
      const full = path.join(dirAbs, entry.name);
      const rel = path.relative(PROJECT_ROOT, full).replace(/\\/g, '/');
      if (rel === '.dev-coach/backups' || rel.startsWith('.dev-coach/backups/') || isRuntimeExcluded(rel)) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  }
  walk(PROJECT_ROOT);
  return out;
}

function createFallbackBackup(label, options = {}) {
  const inside = tryGit(['rev-parse', '--is-inside-work-tree']);
  if (inside.ok && inside.out === 'true') {
    inspectPreCommitGuard();
  }

  const backupsRoot = path.join(DEV_COACH_DIR, 'backups');
  fs.mkdirSync(backupsRoot, { recursive: true });
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  let backupId = `backup-cp-${stamp}`;
  let seq = 1;
  while (fs.existsSync(path.join(backupsRoot, backupId))) {
    backupId = `backup-cp-${stamp}-${seq}`;
    seq += 1;
  }
  const backupDirAbs = path.join(backupsRoot, backupId);
  fs.mkdirSync(backupDirAbs, { recursive: true });

  const candidates = collectBackupCandidateFiles();
  const maxBytes = resolveMaxFileBytes();
  const copied = [];
  const sumLines = [];

  for (const rel of candidates) {
    const srcAbs = path.join(PROJECT_ROOT, rel);
    let lst;
    try {
      lst = fs.lstatSync(srcAbs);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size > maxBytes) continue;
    const buf = fs.readFileSync(srcAbs);
    if (scanBufferForSecrets(rel, buf).length > 0 || isBlockedEnvFile(rel)) {
      continue;
    }
    const destAbs = path.join(backupDirAbs, rel);
    fs.mkdirSync(path.dirname(destAbs), { recursive: true });
    fs.writeFileSync(destAbs, buf);
    const hash = sha256Buffer(buf);
    copied.push({ path: rel, bytes: buf.length, sha256: hash });
    sumLines.push(`${hash}  ${rel}`);
  }

  const relBackupDir = `.dev-coach/backups/${backupId}`;
  const sumsAbs = path.join(backupDirAbs, 'SHA256SUMS');
  fs.writeFileSync(sumsAbs, sumLines.length > 0 ? `${sumLines.join('\n')}\n` : '', 'utf8');
  const manifestPayload = {
    id: backupId,
    label,
    createdAt: now.toISOString(),
    fallbackBackup: true,
    sandboxReadonlyGit: Boolean(options.sandboxReadonlyGit),
    filesCount: copied.length,
    files: copied,
  };
  const manifestAbs = path.join(backupDirAbs, 'manifest.json');
  fs.writeFileSync(manifestAbs, JSON.stringify(manifestPayload, null, 2) + '\n', 'utf8');

  const result = {
    ok: true,
    id: backupId,
    label,
    fallbackBackup: true,
    sandboxReadonlyGit: Boolean(options.sandboxReadonlyGit),
    backupDir: relBackupDir,
    manifestPath: `${relBackupDir}/manifest.json`,
    sha256SumsPath: `${relBackupDir}/SHA256SUMS`,
    filesCount: copied.length,
    createdAt: manifestPayload.createdAt,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`✅ 已创建只读 .git 应急文件备份 [${backupId}]：${label}（共 ${copied.length} 个文件 -> ${relBackupDir}）`);
  }
  return result;
}

function cmdSave(labelRaw, options = {}) {
  const label = (labelRaw || '').trim() || '阶段自动存档';
  if (options.fallbackBackup) {
    return createFallbackBackup(label, options);
  }
  try {
    ensureGitRepo();
    inspectPreCommitGuard();

    const entries = loadStore();
    const tag = nextTagId(entries);
    const now = new Date().toISOString();
    const idArgs = getCommitIdentityArgs();

    const unignoredExcludes = RUNTIME_EXCLUDE_FILES.filter((rel) => {
      const cleanRel = rel.replace(/\/+$/, '');
      return fs.existsSync(path.join(PROJECT_ROOT, cleanRel)) && !tryGit(['check-ignore', '-q', '--', rel]).ok;
    });
    if (unignoredExcludes.length > 0) {
      runGit([
        'add',
        '-A',
        '--',
        '.',
        ...unignoredExcludes.map((rel) => `:(exclude)${rel}`),
      ]);
    } else {
      runGit(['add', '-A']);
    }
    for (const rel of RUNTIME_EXCLUDE_FILES) {
      if (tryGit(['ls-files', '--error-unmatch', '--', rel]).ok) {
        tryGit(['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', rel]);
      }
    }
    const status = runGit(['status', '--porcelain']);
    const headExists = hasHeadCommit();

    if (status.length > 0 || !headExists) {
      runGit([...idArgs, 'commit', '--allow-empty', '-m', `dev-coach: ${label}`]);
    }

    const commitHash = runGit(['rev-parse', 'HEAD']);
    runGit(['tag', '-f', tag, commitHash]);

    const entry = {
      id: tag,
      tag,
      label,
      commit: commitHash,
      createdAt: now,
      type: options.type || 'checkpoint',
    };
    entries.push(entry);
    saveStore(entries);

    if (options.json) {
      console.log(JSON.stringify(entry, null, 2));
    } else {
      console.log(`✅ 已保存检查点 [${tag}]：${label}`);
    }
    return entry;
  } catch (err) {
    if (!err.blocked && !err.sandboxReadonlyGit && isReadonlyGitError(err)) {
      throw makeReadonlyGitError('保存 Git 检查点', err);
    }
    throw err;
  }
}

function getCheckpoints() {
  const entries = loadStore();
  const tagsRes = tryGit(['tag', '-l', `${TAG_PREFIX}*`]);
  if (!tagsRes.ok) {
    return [];
  }
  const tagSet = new Set();
  if (tagsRes.out) {
    for (const line of tagsRes.out.split(/\r?\n/)) {
      if (line.trim()) tagSet.add(line.trim());
    }
  }
  return entries
    .filter((item) => Boolean(item && item.tag) && tagSet.has(item.tag))
    .slice()
    .reverse();
}

function cmdList(asJson) {
  const items = getCheckpoints();
  if (asJson) {
    console.log(JSON.stringify(items, null, 2));
    return;
  }
  if (items.length === 0) {
    console.log('暂无保存的检查点。可以使用 `node .dev-coach/scripts/checkpoint.mjs save "说明"` 创建第一个存档。');
    return;
  }
  console.log(`共有 ${items.length} 个历史检查点（从新到旧）：`);
  for (const item of items) {
    const timeText = item.createdAt ? item.createdAt.replace('T', ' ').slice(0, 19) : '';
    const tagType = item.type === 'backup' ? ' [自动备份]' : item.type === 'restore' ? ' [回退记录]' : '';
    console.log(`- ${item.id} | ${timeText} | ${item.label}${tagType}`);
  }
}

function cmdRestore(targetIdRaw) {
  const targetId = (targetIdRaw || '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(targetId)) {
    throw new Error(`非法的检查点编号格式：${targetId}`);
  }
  try {
    ensureGitRepo();
    if (!hasHeadCommit()) {
      throw new Error('当前仓库还没有任何历史提交，无法回退。');
    }

    const verify = tryGit(['rev-parse', '--verify', `refs/tags/${targetId}`]);
    if (!verify.ok) {
      throw new Error(`找不到检查点 ${targetId}，请先运行 list 查看可用编号。`);
    }

    const entriesBefore = loadStore();
    const targetMeta = entriesBefore.find((e) => e.id === targetId || e.tag === targetId);
    const targetLabel = targetMeta ? targetMeta.label : targetId;

    // Auto safety backup if working tree has unsaved changes
    const dirty = runGit(['status', '--porcelain']);
    if (dirty.length > 0) {
      cmdSave(`自动备份(回退到 ${targetId} 前)`, { type: 'backup' });
    }

    // Re-read store after potential backup so timeline is never lost
    const fullTimeline = loadStore();

    // Non-destructive reset of tracked index & working tree to target tag (keeps HEAD attached to branch)
    runGit(['read-tree', '--reset', '-u', targetId]);
    ensureStoreExcluded();

    // Remove any leftover untracked non-ignored files outside .dev-coach (and stealth paths)
    const cleanArgs = ['clean', '-fd', '--exclude=.dev-coach'];
    if (isStealthMode()) {
      cleanArgs.push(
        '--exclude=.cursor',
        '--exclude=.codex',
        '--exclude=specs',
        '--exclude=qa',
        '--exclude=.dev-coach-tmp',
        '--exclude=AGENTS.md'
      );
    }
    const cleanRes = tryGit(cleanArgs);
    if (!cleanRes.ok) {
      throw new Error(`清理临时文件失败: ${cleanRes.out}`);
    }

    const restoreTag = nextTagId(fullTimeline);
    const idArgs = getCommitIdentityArgs();
    runGit([...idArgs, 'commit', '--allow-empty', '-m', `dev-coach: 回退到检查点 ${targetId} (${targetLabel})`]);
    const commitHash = runGit(['rev-parse', 'HEAD']);
    runGit(['tag', '-f', restoreTag, commitHash]);

    const restoreEntry = {
      id: restoreTag,
      tag: restoreTag,
      label: `已回退到 [${targetId}] ${targetLabel}`,
      commit: commitHash,
      createdAt: new Date().toISOString(),
      type: 'restore',
      restoredFrom: targetId,
    };
    fullTimeline.push(restoreEntry);
    saveStore(fullTimeline);

    console.log(`✅ 已安全回退到 [${targetId}]：${targetLabel}（当前分支历史完整保留，新记录为 ${restoreTag}）`);
  } catch (err) {
    if (!err.blocked && !err.sandboxReadonlyGit && isReadonlyGitError(err)) {
      throw makeReadonlyGitError('回退 Git 检查点', err);
    }
    throw err;
  }
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const rest = args.slice(1);
  let asJson = false;
  let fallbackBackup = false;
  let afterDoubleDash = false;
  const positional = [];
  for (const arg of rest) {
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg === '--json') {
      asJson = true;
      continue;
    }
    if (!afterDoubleDash && arg === '--fallback-backup') {
      fallbackBackup = true;
      continue;
    }
    positional.push(arg);
  }

  try {
    if (cmd === '--help' || cmd === '-h' || !cmd) {
      console.log('用法:');
      console.log('  node .dev-coach/scripts/checkpoint.mjs save "<白话说明>" [--fallback-backup] [--json]');
      console.log('  node .dev-coach/scripts/checkpoint.mjs list [--json]');
      console.log('  node .dev-coach/scripts/checkpoint.mjs restore <检查点编号>');
      process.exit(0);
    } else if (cmd === 'save') {
      cmdSave(positional.join(' '), { json: asJson, fallbackBackup });
    } else if (cmd === 'list') {
      cmdList(asJson);
    } else if (cmd === 'restore') {
      if (!positional[0]) {
        throw new Error('请指定要回退的检查点编号，例如：restore devcoach-cp-001');
      }
      cmdRestore(positional[0]);
    } else {
      console.error(`❌ 未知子命令: ${cmd}`);
      console.log('用法:');
      console.log('  node .dev-coach/scripts/checkpoint.mjs save "<白话说明>" [--fallback-backup] [--json]');
      console.log('  node .dev-coach/scripts/checkpoint.mjs list [--json]');
      console.log('  node .dev-coach/scripts/checkpoint.mjs restore <检查点编号>');
      process.exit(1);
    }
  } catch (err) {
    const isReadonlyGit = Boolean(err.sandboxReadonlyGit || isReadonlyGitError(err));
    const guidance = err.guidance || (isReadonlyGit ? buildReadonlyGitGuidance('检查点操作') : undefined);
    if (asJson) {
      console.log(
        JSON.stringify(
          {
            ok: false,
            error: err.message,
            ...(isReadonlyGit ? { sandboxReadonlyGit: true } : {}),
            ...(err.blocked ? { blocked: err.blocked } : {}),
            ...(guidance ? { guidance } : {}),
          },
          null,
          2
        )
      );
    } else {
      console.error(`❌ ${err.message}`);
      if (guidance && guidance.length > 0 && !err.blocked) {
        console.error('处理建议：');
        for (const g of guidance) {
          console.error(`  * ${g}`);
        }
      }
    }
    process.exit(1);
  }
}

main();
