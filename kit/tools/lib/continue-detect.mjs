import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TRUTH_REQUIREMENTS_RE } from './constants.mjs';
import { normalizePathSlashes, tryGit } from './fs-git.mjs';

export const SKIP_WALK_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  '.next',
  'target',
]);

export const SKIP_FILE_SCAN_DIRS = new Set([
  ...SKIP_WALK_DIRS,
  'outputs',
  'output',
  '.runtime',
  '.dev-coach',
  '.dev-coach-tmp',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  'site-packages',
  '__pypackages__',
]);

export const PY_SPECIAL_MANIFESTS = new Set(['Pipfile', 'poetry.lock', 'uv.lock']);

export function isRemoteUrlPattern(raw) {
  if (/^[a-zA-Z]:[\\/]/.test(raw)) return false;
  if (/^(https?|ssh|git|file):\/\//i.test(raw)) return true;
  if (/^[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+:.+/.test(raw)) return true;
  return false;
}

export function deriveRepoName(rawSource) {
  const trimmed = String(rawSource || '').trim().replace(/[\\/]+$/, '');
  let seg = '';
  if (/^(https?|ssh|git|file):\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const parts = url.pathname.split('/').filter(Boolean);
      seg = parts[parts.length - 1] || '';
    } catch {
      const parts = trimmed.split('/').filter(Boolean);
      seg = parts[parts.length - 1] || '';
    }
    try {
      seg = decodeURIComponent(seg);
    } catch {
      // 保留原始片段（非法百分号编码回退）
    }
    seg = seg.replace(/[\\/]+/g, '-');
  } else if (/^[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+:.+/.test(trimmed) && !/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    const afterColon = trimmed.split(':').slice(1).join(':');
    const parts = afterColon.split('/').filter(Boolean);
    seg = parts[parts.length - 1] || '';
    try {
      seg = decodeURIComponent(seg);
    } catch {
      // 保留原始片段
    }
    seg = seg.replace(/[\\/]+/g, '-');
  } else {
    seg = path.basename(path.resolve(trimmed));
  }
  seg = seg.replace(/\.git$/i, '').trim();
  if (!seg || seg === '.' || seg === '..') {
    return 'project';
  }
  return seg;
}

export function classifySource(rawSource) {
  const raw = String(rawSource || '').trim();
  if (!raw) {
    throw new Error('--source 不能为空');
  }
  if (isRemoteUrlPattern(raw)) {
    return {
      raw,
      sourceType: 'remote',
      isBareLocal: false,
      absPath: null,
      canonicalSource: raw.replace(/[\\/]+$/, ''),
      repoName: deriveRepoName(raw),
    };
  }
  const abs = path.resolve(raw);
  if (!fs.existsSync(abs)) {
    throw new Error(`源路径不存在: ${rawSource}`);
  }
  if (!fs.statSync(abs).isDirectory()) {
    throw new Error(`源路径不是目录: ${rawSource}`);
  }
  const real = fs.realpathSync(abs);
  const canonical = process.platform === 'win32' ? real.toLowerCase() : real;
  const isBare = tryGit(abs, ['rev-parse', '--is-bare-repository']);
  const isInside = tryGit(abs, ['rev-parse', '--is-inside-work-tree']);
  const bareRepo = isBare.ok && isBare.out === 'true' && (!isInside.ok || isInside.out !== 'true');
  return {
    raw,
    sourceType: bareRepo ? 'remote' : 'local',
    isBareLocal: bareRepo,
    absPath: abs,
    canonicalSource: canonical,
    repoName: deriveRepoName(abs),
  };
}

export function hasCommandOnPath(cmd) {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  try {
    execFileSync(probe, [cmd], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 3000,
    });
    return true;
  } catch {
    return false;
  }
}

export function detectPackageManager(dir) {
  if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(dir, 'yarn.lock'))) return 'yarn';
  if (fs.existsSync(path.join(dir, 'bun.lockb')) || fs.existsSync(path.join(dir, 'bun.lock'))) {
    return 'bun';
  }
  return 'npm';
}

export function formatCommandArg(arg) {
  const str = String(arg);
  if (!/[\s"']/.test(str)) return str;
  return `"${str.replace(/"/g, '\\"')}"`;
}

export function tokenizeCommandArgs(cmdStr) {
  const tokens = [];
  let current = '';
  let quote = null;
  let hasToken = false;
  const text = String(cmdStr || '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < text.length && text[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
    } else {
      current += ch;
      hasToken = true;
    }
  }
  if (hasToken) {
    tokens.push(current);
  }
  return tokens;
}

export function formatPmScript(pm, scriptName) {
  if (scriptName === 'start' || scriptName === 'test') {
    return pm === 'yarn' ? `yarn ${scriptName}` : `${pm} ${scriptName}`;
  }
  return pm === 'yarn' ? `yarn ${scriptName}` : `${pm} run ${scriptName}`;
}

export function findMatchingFiles(dir, maxDepth = 4) {
  const results = [];
  const visitedDirs = new Set();
  const MAX_FILES = 3000;

  function walk(current, depth) {
    if (depth > maxDepth || results.length >= MAX_FILES) return;
    let realDir;
    try {
      realDir = fs.realpathSync(current);
    } catch {
      return;
    }
    const dirKey = process.platform === 'win32' ? realDir.toLowerCase() : realDir;
    if (visitedDirs.has(dirKey)) return;
    visitedDirs.add(dirKey);

    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= MAX_FILES) break;
      if (entry.isSymbolicLink()) continue;
      if (SKIP_FILE_SCAN_DIRS.has(entry.name)) continue;
      const full = path.join(current, entry.name);
      const rel = normalizePathSlashes(path.relative(dir, full));
      if (entry.isFile()) {
        results.push(rel);
      } else if (entry.isDirectory()) {
        walk(full, depth + 1);
      }
    }
  }
  walk(dir, 0);
  return results;
}

export function isPythonManifestRel(rel) {
  const base = path.posix.basename(String(rel || ''));
  return TRUTH_REQUIREMENTS_RE.test(base) || PY_SPECIAL_MANIFESTS.has(base);
}

export function detectPythonInstallCommand(pyManifests, hasPyproject) {
  const sorted = [...pyManifests].sort((a, b) => {
    const aDepth = a.split('/').length;
    const bDepth = b.split('/').length;
    if (aDepth !== bDepth) return aDepth - bDepth;
    return a.localeCompare(b);
  });
  if (sorted.some((f) => path.posix.basename(f) === 'uv.lock')) {
    return 'uv sync';
  }
  if (sorted.some((f) => path.posix.basename(f) === 'poetry.lock')) {
    return 'poetry install';
  }
  if (sorted.some((f) => path.posix.basename(f) === 'Pipfile')) {
    return 'pipenv install';
  }
  const reqTxt =
    sorted.find((f) => f === 'requirements.txt') ||
    sorted.find((f) => /^requirements(?:[._-].+)?\.txt$/i.test(path.posix.basename(f)));
  if (reqTxt) {
    return `python -m venv .venv && pip install -r ${formatCommandArg(reqTxt)}`;
  }
  const reqLock =
    sorted.find((f) => f === 'requirements.lock') ||
    sorted.find((f) => /^requirements(?:[._-].+)?\.lock$/i.test(path.posix.basename(f)));
  if (reqLock) {
    return `python -m venv .venv && pip install -r ${formatCommandArg(reqLock)}`;
  }
  const reqIn =
    sorted.find((f) => f === 'requirements.in') ||
    sorted.find((f) => /^requirements(?:[._-].+)?\.in$/i.test(path.posix.basename(f)));
  if (reqIn) {
    return `python -m venv .venv && pip install -r ${formatCommandArg(reqIn)}`;
  }
  if (hasPyproject) {
    return 'python -m venv .venv && pip install -e .';
  }
  return null;
}

export function detectProjectDevWrapperTestCmd(inspectDir) {
  const devCliPath = path.join(inspectDir, 'dev');
  try {
    const st = fs.lstatSync(devCliPath);
    if (!st.isSymbolicLink() && st.isFile()) {
      const head = fs.readFileSync(devCliPath, 'utf8').slice(0, 8192);
      if (/\bcheck\b/.test(head)) {
        return /--plan\b/.test(head) ? './dev check --plan' : './dev check';
      }
    }
  } catch {
    // ignore unreadable ./dev
  }
  for (const mkName of ['Makefile', 'makefile']) {
    const mkPath = path.join(inspectDir, mkName);
    try {
      const st = fs.lstatSync(mkPath);
      if (!st.isSymbolicLink() && st.isFile()) {
        const mkRaw = fs.readFileSync(mkPath, 'utf8').slice(0, 16384);
        if (/^test\s*:/m.test(mkRaw)) return 'make test';
        if (/^check\s*:/m.test(mkRaw)) return 'make check';
      }
    } catch {
      // ignore unreadable Makefile
    }
  }
  return null;
}

export function detectPythonTestCommand(pyTestFiles) {
  if (pyTestFiles.length === 0) return null;
  if (hasCommandOnPath('pytest')) {
    return 'pytest';
  }
  const rootTests = pyTestFiles.filter((f) => !f.includes('/'));
  if (rootTests.length > 0) {
    return 'python -m unittest discover';
  }
  const testsDirMatch = pyTestFiles.find((f) => f.startsWith('tests/'));
  if (testsDirMatch) {
    return 'python -m unittest discover -s tests';
  }
  const firstDir = path.posix.dirname(pyTestFiles[0]);
  return `python -m unittest discover -s ${formatCommandArg(firstDir)}`;
}
