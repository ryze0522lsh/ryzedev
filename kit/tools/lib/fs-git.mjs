import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  SLUG_RE,
  PROJECT_RULES_START_MARKER,
  PROJECT_RULES_END_MARKER,
  DEV_START_MARKER,
  DEV_END_MARKER,
  QA_START_MARKER,
  QA_END_MARKER,
} from './constants.mjs';

export function normalizePathSlashes(relPath) {
  return String(relPath || '').replace(/\\/g, '/');
}

export function normalizeRel(relPath, { stripTrailingSlash = false } = {}) {
  let out = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (stripTrailingSlash) {
    out = out.replace(/\/+$/, '');
  }
  return out;
}

export function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isValidSlug(slug) {
  if (typeof slug !== 'string' || !slug) return false;
  if (slug === '.' || slug === '..' || slug.includes('..') || slug.endsWith('.')) return false;
  return SLUG_RE.test(slug);
}

export function realDirKey(dirAbs) {
  try {
    const rp = fs.realpathSync(dirAbs);
    return process.platform === 'win32' ? rp.toLowerCase() : rp;
  } catch {
    return null;
  }
}

export function normalizeDir(p) {
  const resolved = fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function isSameDir(a, b) {
  return normalizeDir(a) === normalizeDir(b);
}

export function isSubDir(targetPath, parentPath) {
  const targetNorm = normalizeDir(targetPath);
  const parentNorm = normalizeDir(parentPath);
  const rel = path.relative(parentNorm, targetNorm);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function readJsonSafe(filePath, { allowArray = false, rejectSymlink = false } = {}) {
  try {
    if (rejectSymlink) {
      const st = fs.lstatSync(filePath);
      if (st.isSymbolicLink() || !st.isFile()) return null;
    } else if (!fs.existsSync(filePath)) {
      return null;
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    if (!allowArray && Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function normalizeCanonicalPath(targetPath) {
  const abs = path.resolve(targetPath || process.cwd());
  let real = abs;
  try {
    if (fs.existsSync(abs)) {
      real = fs.realpathSync(abs);
    }
  } catch {
    real = abs;
  }
  const slashed = real.replace(/\\/g, '/');
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
}

export function resolveCanonicalProjectRoot(rawCwd = process.cwd()) {
  const absRaw = path.resolve(rawCwd || process.cwd());
  const existingCwd = fs.existsSync(absRaw) ? absRaw : null;

  if (existingCwd) {
    const commonDirRes = tryGit(existingCwd, ['rev-parse', '--git-common-dir']);
    if (commonDirRes.ok && commonDirRes.out.trim()) {
      const commonDirRaw = commonDirRes.out.trim();
      const commonDirAbs = path.resolve(existingCwd, commonDirRaw);
      const commonBase = path.basename(commonDirAbs);
      const topLevelRes = tryGit(existingCwd, ['rev-parse', '--show-toplevel']);

      let canonicalRepoRoot = commonDirAbs;
      let hasBareEntry = false;
      if (commonBase === '.git') {
        canonicalRepoRoot = path.dirname(commonDirAbs);
      } else {
        const wtListRes = tryGit(existingCwd, ['worktree', 'list', '--porcelain']);
        if (wtListRes.ok && wtListRes.out) {
          const blocks = wtListRes.out.split(/\r?\n\r?\n/);
          for (const block of blocks) {
            const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            const wtLine = lines.find((l) => l.startsWith('worktree '));
            if (wtLine && lines.includes('bare')) {
              hasBareEntry = true;
              canonicalRepoRoot = wtLine.slice('worktree '.length).trim();
              break;
            }
          }
        }
      }

      const canonicalRealRoot = normalizeCanonicalPath(canonicalRepoRoot);
      const currentWorktreeAbs =
        topLevelRes.ok && topLevelRes.out.trim()
          ? topLevelRes.out.trim()
          : canonicalRepoRoot;
      const normalizedCurrentWorktreeRoot = normalizeCanonicalPath(currentWorktreeAbs);
      const isMainWorktree =
        !hasBareEntry &&
        commonBase === '.git' &&
        normalizedCurrentWorktreeRoot === canonicalRealRoot;

      return {
        projectId: sha256Buffer(canonicalRealRoot).slice(0, 12),
        worktreeId: sha256Buffer(normalizedCurrentWorktreeRoot).slice(0, 8),
        canonicalPath: canonicalRealRoot,
        projectRoot: canonicalRealRoot,
        worktreeRoot: normalizedCurrentWorktreeRoot,
        isMainWorktree,
        isGit: true,
      };
    }
  }

  let resolvedRoot = absRaw;
  let cursor = existingCwd || path.dirname(absRaw);
  while (cursor) {
    if (fs.existsSync(path.join(cursor, '.dev-coach', 'config.json'))) {
      resolvedRoot = cursor;
      break;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  const canonicalRealRoot = normalizeCanonicalPath(resolvedRoot);
  return {
    projectId: sha256Buffer(canonicalRealRoot).slice(0, 12),
    worktreeId: sha256Buffer(canonicalRealRoot).slice(0, 8),
    canonicalPath: canonicalRealRoot,
    projectRoot: canonicalRealRoot,
    worktreeRoot: canonicalRealRoot,
    isMainWorktree: true,
    isGit: false,
  };
}

export function sha256Buffer(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

export function isTextBuffer(buf) {
  const limit = Math.min(buf.length, 4096);
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) return false;
  }
  return true;
}

export function listRelativeFilesSorted(dirPath, prefixRel = '') {
  if (!fs.existsSync(dirPath)) return [];
  let st;
  try {
    st = fs.statSync(dirPath);
  } catch {
    return [];
  }
  if (!st.isDirectory()) return [];
  const out = [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const nextRel = prefixRel ? `${prefixRel}/${entry.name}` : entry.name;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      out.push(...listRelativeFilesSorted(full, nextRel));
    } else if (entry.isFile()) {
      out.push(nextRel);
    }
  }
  return out;
}

export function pruneEmptyDirsUpTo(projectRoot, filePath, stopRelDir, keepStopDir = false) {
  const stopDir = path.join(projectRoot, stopRelDir);
  let cur = path.dirname(filePath);
  while (cur && (cur === stopDir || cur.startsWith(`${stopDir}${path.sep}`))) {
    if (keepStopDir && cur === stopDir) break;
    try {
      if (fs.existsSync(cur) && fs.readdirSync(cur).length === 0) {
        fs.rmdirSync(cur);
      } else {
        break;
      }
    } catch {
      break;
    }
    if (cur === stopDir) break;
    cur = path.dirname(cur);
  }
}

export function chmodRecursiveWritable(targetPath) {
  if (!fs.existsSync(targetPath)) return;
  let stat;
  try {
    stat = fs.lstatSync(targetPath);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    try {
      fs.chmodSync(targetPath, 0o777);
    } catch {
      // ignore
    }
    let entries = [];
    try {
      entries = fs.readdirSync(targetPath, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      chmodRecursiveWritable(path.join(targetPath, entry.name));
    }
  } else {
    try {
      fs.chmodSync(targetPath, 0o666);
    } catch {
      // ignore
    }
  }
}

export function rmDirRobust(targetDir) {
  if (!targetDir || !fs.existsSync(targetDir)) return;
  try {
    fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    chmodRecursiveWritable(targetDir);
    fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
}

export function isKitSourceRepo(dir, { requireQaCheck = false } = {}) {
  const pkgPath = path.join(dir, 'package.json');
  const bootstrapPath = path.join(dir, 'scripts', 'bootstrap.mjs');
  const doctorSrcPath = path.join(dir, 'kit', 'tools', 'doctor.mjs');
  const entrySrcPath = path.join(dir, 'kit', 'rules', 'agents-entry.md');
  if (
    !fs.existsSync(pkgPath) ||
    !fs.existsSync(bootstrapPath) ||
    !fs.existsSync(doctorSrcPath) ||
    !fs.existsSync(entrySrcPath)
  ) {
    return false;
  }
  if (requireQaCheck && !fs.existsSync(path.join(dir, 'qa-kit', 'tools', 'qa-check.mjs'))) {
    return false;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return Boolean(pkg && pkg.name === 'dev-coach-kit');
  } catch {
    return false;
  }
}

export function assertNotKitRepo(dir, kitRootCandidate, message, options = {}) {
  if (
    isKitSourceRepo(dir, options) ||
    (kitRootCandidate &&
      isKitSourceRepo(kitRootCandidate, options) &&
      (isSameDir(dir, kitRootCandidate) || isSubDir(dir, kitRootCandidate)))
  ) {
    throw new Error(message || `禁止对 dev-coach-kit 源套件仓库执行修改操作（${dir}）`);
  }
}

export function buildProtectedPaths(continueState) {
  const set = new Set();
  if (!continueState || typeof continueState !== 'object') {
    return set;
  }
  for (const field of ['preExistingTrackedKitFiles', 'preExistingUntrackedKitDirFiles']) {
    if (Array.isArray(continueState[field])) {
      for (const rel of continueState[field]) {
        if (typeof rel === 'string' && rel.trim()) {
          set.add(normalizePathSlashes(rel.trim()));
        }
      }
    }
  }
  return set;
}

export function expandEqualsArgs(argv) {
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

export function buildGitEnv(extraEnv = {}) {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    ...extraEnv,
  };
}

export function runGit(cwd, args, options = {}) {
  const { raw = false, env, ...restOptions } = options;
  try {
    const out = execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...restOptions,
      env: buildGitEnv(env),
    });
    return raw ? out : out.trimEnd();
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    const stdout = err.stdout ? String(err.stdout).trim() : '';
    const detail = stderr || stdout || err.message;
    throw new Error(`Git 执行失败 (${args.join(' ')}): ${detail}`);
  }
}

export function tryGit(cwd, args, options = {}) {
  const { raw = false, env, ...restOptions } = options;
  try {
    const out = execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...restOptions,
      env: buildGitEnv(env),
    });
    return {
      ok: true,
      out: raw ? out : out.trimEnd(),
      stderr: '',
    };
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    const stdout = err.stdout ? String(err.stdout).trim() : '';
    const detail = stderr || err.message || '';
    return {
      ok: false,
      out: detail,
      stderr: detail,
      stdout,
    };
  }
}

export function isReadonlyGitError(err) {
  if (!err) return false;
  const code = typeof err.code === 'string' ? err.code.toUpperCase() : '';
  if (code === 'EROFS' || code === 'EACCES' || code === 'EPERM') {
    return true;
  }
  const msg = String(err.message || err.stderr || err || '');
  return /(?:EROFS|EACCES|read-only file system|permission denied|operation not permitted|unable to create file .*\.git|could not lock .*\.git|failed to write .*\.git|cannot open .*\.git)/i.test(
    msg
  );
}

export function buildReadonlyGitGuidance(actionLabel = 'Git 操作') {
  return [
    `当前运行环境将 .git/ 挂载为只读（常见于 Codex -s workspace-write 沙箱），导致${actionLabel}无法写入 .git/。`,
    '方案 A（推荐）：在 Codex 中使用 -s danger-full-access（或在宿主终端）执行 Git 提交、检查点或 worktree 操作。',
    '方案 B（应急备份）：仅保留工作区改动快照而不写 .git/，可运行：node .dev-coach/scripts/checkpoint.mjs save "<白话说明>" --fallback-backup --json',
  ];
}

export function tryGitRaw(cwd, args, options = {}) {
  return tryGit(cwd, args, { ...options, raw: true });
}

export function hasHeadCommit(cwd) {
  return tryGit(cwd, ['rev-parse', '--verify', 'HEAD']).ok;
}

export function getCommitIdentityArgs(cwd) {
  const nameRes = tryGit(cwd, ['config', 'user.name']);
  const emailRes = tryGit(cwd, ['config', 'user.email']);
  const args = [];
  if (!nameRes.ok || !nameRes.out) {
    args.push('-c', 'user.name=Dev Coach');
  }
  if (!emailRes.ok || !emailRes.out) {
    args.push('-c', 'user.email=dev-coach@local');
  }
  return args;
}

export function hasAgentsKitMarkers(content) {
  if (!content || typeof content !== 'string') return false;
  return (
    content.includes(DEV_START_MARKER) ||
    content.includes(DEV_END_MARKER) ||
    content.includes(QA_START_MARKER) ||
    content.includes(QA_END_MARKER)
  );
}

export function injectAgentsBlock(
  targetRoot,
  startMarker,
  endMarker,
  entryContent,
  manifestKey = null,
  manifest = null,
  options = {}
) {
  const targetFile =
    typeof options === 'string'
      ? options
      : options && typeof options.targetFile === 'string' && options.targetFile.trim()
        ? options.targetFile.trim()
        : 'AGENTS.md';
  const agentsPath = path.isAbsolute(targetFile) ? targetFile : path.join(targetRoot, targetFile);
  const block = `${startMarker}\n${entryContent.trimEnd()}\n${endMarker}`;

  let nextContent = '';
  if (!fs.existsSync(agentsPath)) {
    nextContent = `${block}\n`;
  } else {
    const existing = fs.readFileSync(agentsPath, 'utf8');
    const startIdx = existing.indexOf(startMarker);
    const endIdx = existing.indexOf(endMarker);
    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      const before = existing.slice(0, startIdx).trimEnd();
      const after = existing.slice(endIdx + endMarker.length).trimStart();
      const parts = [];
      if (before) parts.push(before);
      parts.push(block);
      if (after) parts.push(after);
      nextContent = parts.join('\n\n') + '\n';
    } else {
      const trimmed = existing.trimEnd();
      nextContent = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
    }
  }

  fs.mkdirSync(path.dirname(agentsPath), { recursive: true });
  fs.writeFileSync(agentsPath, nextContent, 'utf8');
  if (manifest && manifestKey) {
    manifest[manifestKey] = sha256Buffer(block);
  }
}

export function stripAgentsBlocks(content, options = {}) {
  const { stripProjectRules = false, extraMarkerPairs = [] } = options;
  let out = String(content || '');
  const markerPairs = [
    [DEV_START_MARKER, DEV_END_MARKER],
    [QA_START_MARKER, QA_END_MARKER],
    ...(Array.isArray(extraMarkerPairs) ? extraMarkerPairs : []),
  ];
  if (stripProjectRules) {
    markerPairs.unshift([PROJECT_RULES_START_MARKER, PROJECT_RULES_END_MARKER]);
  }
  for (const [startMarker, endMarker] of markerPairs) {
    while (true) {
      const startIdx = out.indexOf(startMarker);
      if (startIdx === -1) break;
      const endIdx = out.indexOf(endMarker, startIdx + startMarker.length);
      if (endIdx === -1) break;
      const before = out.slice(0, startIdx).trimEnd();
      const after = out.slice(endIdx + endMarker.length).trimStart();
      if (before && after) {
        out = `${before}\n\n${after}`;
      } else if (before) {
        out = before;
      } else if (after) {
        out = after;
      } else {
        out = '';
      }
    }
  }
  return out.trim() ? `${out.trimEnd()}\n` : '';
}

export function stripAgentsBlocksFromFile(targetRoot, targetFile = 'AGENTS.md', options = {}) {
  const filePath = path.isAbsolute(targetFile) ? targetFile : path.join(targetRoot, targetFile);
  if (!fs.existsSync(filePath)) {
    return { existed: false, changed: false, removed: false, content: '' };
  }
  const original = fs.readFileSync(filePath, 'utf8');
  const stripped = stripAgentsBlocks(original, options);
  if (stripped === original) {
    return { existed: true, changed: false, removed: false, content: stripped };
  }
  if (!stripped && options.removeIfEmpty) {
    fs.rmSync(filePath, { force: true });
    return { existed: true, changed: true, removed: true, content: '' };
  }
  fs.writeFileSync(filePath, stripped, 'utf8');
  return { existed: true, changed: true, removed: false, content: stripped };
}
