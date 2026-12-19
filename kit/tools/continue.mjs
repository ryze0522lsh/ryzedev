#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getAllKnownCommandFilePaths } from './command-style.mjs';
import { scanLegacyDocs, collectGitHistoryMotives } from './doc-sync.mjs';
import {
  PROJECT_RULES_START_MARKER,
  PROJECT_RULES_END_MARKER,
  DEV_START_MARKER,
  DEV_END_MARKER,
  QA_START_MARKER,
  QA_END_MARKER,
  STEALTH_EXCLUDE_RULES,
  RUNTIME_EXCLUDE_FILES as RUNTIME_EXCLUDE_FILES_LIST,
  SUPPORTED_MODES,
  SUPPORTED_AGENTS,
  PRE_COMMIT_START_MARKER,
  PRE_COMMIT_END_MARKER,
  CLAU_WORD,
  CLAU_RULE_FILE,
  CLAU_LOCAL_RULE_FILE,
} from './lib/constants.mjs';
import {
  normalizePathSlashes,
  normalizeDir,
  isSameDir,
  isSubDir,
  isKitSourceRepo,
  assertNotKitRepo as assertNotKitRepoBase,
  buildGitEnv,
  runGit,
  tryGit,
  tryGitRaw,
  hasHeadCommit,
  getCommitIdentityArgs,
  hasAgentsKitMarkers,
  injectAgentsBlock,
  stripAgentsBlocks,
  sha256Buffer,
  readJsonSafe,
  expandEqualsArgs,
  isReadonlyGitError,
  buildReadonlyGitGuidance,
} from './lib/fs-git.mjs';
import {
  inspectEnvFileDiff,
  buildEnvWizard,
  inspectDay0Environment,
  buildThirdPartyChecklist,
} from './lib/env-wizard.mjs';
import {
  tryRegisterProject,
  tryUnregisterProject,
} from './lib/hub-registry.mjs';
import {
  SKIP_WALK_DIRS,
  classifySource,
  hasCommandOnPath,
  detectPackageManager,
  formatCommandArg,
  tokenizeCommandArgs,
  formatPmScript,
  findMatchingFiles,
  isPythonManifestRel,
  detectPythonInstallCommand,
  detectProjectDevWrapperTestCmd,
  detectPythonTestCommand,
} from './lib/continue-detect.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const KIT_ROOT_CANDIDATE = path.resolve(__dirname, '../..');

const STEALTH_START_MARKER = '# dev-coach-stealth:start';
const STEALTH_END_MARKER = '# dev-coach-stealth:end';
const RUNTIME_EXCLUDE_FILES = new Set(RUNTIME_EXCLUDE_FILES_LIST);
const KIT_HOST_SUBDIRS = [
  '.cursor',
  '.codex',
  '.agents',
  '.agent',
  '.antigravity',
  '.workbuddy',
  '.deepseek',
  '.hermes',
  `.${CLAU_WORD}`,
  'specs',
  'qa',
];

const SNAPSHOT_TAG = 'devcoach-orig-snapshot';

const KNOWN_CLI_FLAGS = new Set([
  '--source',
  '--target',
  '--base-dir',
  '--direction',
  '--mode',
  '--set',
  '--agents',
  '--archive-dir',
  '--skip-probe',
  '--skip-net',
  '--probe-host',
  '--check-3p',
  '--no-hub',
  '--json',
  '--help',
  '-h',
]);

const KNOWN_KIT_FILES = [
  '.cursor/rules/dev-coach.mdc',
  '.cursor/rules/qa-coach.mdc',
  ...getAllKnownCommandFilePaths(),
  '.cursor/skills/00-auto-router/SKILL.md',
  '.cursor/skills/01-grill-beginner/SKILL.md',
  '.cursor/skills/02-spec-propose/SKILL.md',
  '.cursor/skills/03-spec-apply/SKILL.md',
  '.cursor/skills/04-spec-archive/SKILL.md',
  '.cursor/skills/05-understand-first/SKILL.md',
  '.cursor/skills/06-bug-fix/SKILL.md',
  '.cursor/skills/07-time-machine/SKILL.md',
  '.cursor/skills/08-subagent-dispatch/SKILL.md',
  '.cursor/agents/coach-manager.md',
  '.cursor/agents/coach-explorer.md',
  '.cursor/agents/coach-worker.md',
  '.cursor/agents/coach-verifier.md',
  '.codex/skills/00-auto-router/SKILL.md',
  '.codex/skills/01-grill-beginner/SKILL.md',
  '.codex/skills/02-spec-propose/SKILL.md',
  '.codex/skills/03-spec-apply/SKILL.md',
  '.codex/skills/04-spec-archive/SKILL.md',
  '.codex/skills/05-understand-first/SKILL.md',
  '.codex/skills/06-bug-fix/SKILL.md',
  '.codex/skills/07-time-machine/SKILL.md',
  '.codex/skills/08-subagent-dispatch/SKILL.md',
  '.codex/agents/coach-manager.toml',
  '.codex/agents/coach-explorer.toml',
  '.codex/agents/coach-worker.toml',
  '.codex/agents/coach-verifier.toml',
  '.agents/skills/00-auto-router/SKILL.md',
  '.agents/skills/01-grill-beginner/SKILL.md',
  '.agents/skills/02-spec-propose/SKILL.md',
  '.agents/skills/03-spec-apply/SKILL.md',
  '.agents/skills/04-spec-archive/SKILL.md',
  '.agents/skills/05-understand-first/SKILL.md',
  '.agents/skills/06-bug-fix/SKILL.md',
  '.agents/skills/07-time-machine/SKILL.md',
  '.agents/skills/08-subagent-dispatch/SKILL.md',
  'specs/current/baseline.md',
  'specs/current/legacy-docs-index.md',
  'specs/current/README.md',
  'specs/active/README.md',
  'specs/archive/README.md',
  'specs/backlog.md',
  'specs/glossary.md',
  'specs/adr.md',
  'qa/reports/README.md',
];

function isPathInsideDir(entryPath, parentDir) {
  const absEntry = path.resolve(entryPath);
  const absParent = path.resolve(parentDir);
  const normEntry = process.platform === 'win32' ? absEntry.toLowerCase() : absEntry;
  const normParent = process.platform === 'win32' ? absParent.toLowerCase() : absParent;
  const lexRel = path.relative(normParent, normEntry);
  if (!lexRel || lexRel.startsWith('..') || path.isAbsolute(lexRel)) return false;
  return isSubDir(path.dirname(absEntry), absParent);
}

function removeEntryIfExists(targetPath) {
  let st = null;
  try {
    st = fs.lstatSync(targetPath);
  } catch {
    return;
  }
  if (st.isSymbolicLink() || st.isFile()) {
    try {
      fs.unlinkSync(targetPath);
    } catch {
      fs.rmSync(targetPath, { recursive: true, force: true });
    }
  } else if (st.isDirectory()) {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

function copySymlinkSafe(curSrc, curDest) {
  const rawLink = fs.readlinkSync(curSrc);
  let targetStat = null;
  try {
    targetStat = fs.statSync(curSrc);
  } catch {
    targetStat = null;
  }
  removeEntryIfExists(curDest);
  fs.mkdirSync(path.dirname(curDest), { recursive: true });
  if (process.platform === 'win32') {
    const isFileTarget = Boolean(targetStat && !targetStat.isDirectory());
    if (isFileTarget) {
      try {
        fs.symlinkSync(rawLink, curDest, 'file');
        return;
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          fs.copyFileSync(curSrc, curDest);
          return;
        }
        throw err;
      }
    }
    const resolvedTarget = path.isAbsolute(rawLink)
      ? rawLink
      : path.resolve(path.dirname(curSrc), rawLink);
    try {
      fs.symlinkSync(resolvedTarget, curDest, 'junction');
      return;
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        return;
      }
      throw err;
    }
  }
  fs.symlinkSync(rawLink, curDest);
}

function copyTreeSafe(srcRoot, destRoot, options = {}) {
  const filter = typeof options.filter === 'function' ? options.filter : null;
  const maxDepth = Number.isInteger(options.maxDepth) ? options.maxDepth : 64;
  const visitedDirs = new Set();

  function walkCopy(curSrc, curDest, depth, isRoot) {
    if (filter && !filter(curSrc)) return;
    if (depth > maxDepth) return;
    let st;
    try {
      st = fs.lstatSync(curSrc);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) {
      if (!isRoot) {
        copySymlinkSafe(curSrc, curDest);
        return;
      }
      try {
        st = fs.statSync(curSrc);
      } catch {
        return;
      }
    }
    if (st.isDirectory()) {
      let realDir;
      try {
        realDir = fs.realpathSync(curSrc);
      } catch {
        return;
      }
      const dirKey = process.platform === 'win32' ? realDir.toLowerCase() : realDir;
      if (visitedDirs.has(dirKey)) return;
      visitedDirs.add(dirKey);

      fs.mkdirSync(curDest, { recursive: true });
      let entries;
      try {
        entries = fs.readdirSync(curSrc, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        walkCopy(path.join(curSrc, entry.name), path.join(curDest, entry.name), depth + 1, false);
      }
      return;
    }
    if (st.isFile()) {
      removeEntryIfExists(curDest);
      fs.mkdirSync(path.dirname(curDest), { recursive: true });
      fs.copyFileSync(curSrc, curDest);
    }
  }

  walkCopy(srcRoot, destRoot, 0, true);
}

function assertNotKitRepo(dir) {
  assertNotKitRepoBase(
    dir,
    KIT_ROOT_CANDIDATE,
    `禁止对 dev-coach-kit 源套件仓库执行修改操作（${dir}）`
  );
}

function isGitRepoRoot(dir) {
  const inside = tryGit(dir, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.out !== 'true') return false;
  const top = tryGit(dir, ['rev-parse', '--show-toplevel']);
  return top.ok && isSameDir(top.out, dir);
}

function getDefaultBranch(dir) {
  const sym = tryGit(dir, ['symbolic-ref', '--short', 'HEAD']);
  if (sym.ok && sym.out) return sym.out;
  const remoteHead = tryGit(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (remoteHead.ok && remoteHead.out) {
    return remoteHead.out.replace(/^origin\//, '');
  }
  const abbrev = tryGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (abbrev.ok && abbrev.out && abbrev.out !== 'HEAD') {
    return abbrev.out;
  }
  return null;
}

function parseStatusPorcelain(dir) {
  const res = tryGitRaw(dir, ['status', '--porcelain', '-uall', '-z']);
  if (!res.ok || !res.out) return [];
  const tokens = res.out.split('\0');
  const entries = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const status = token.slice(0, 2);
    const filePath = normalizePathSlashes(token.slice(3));
    entries.push({ status, path: filePath });
    if (status[0] === 'R' || status[0] === 'C') {
      i += 1;
      const origPath = tokens[i] ? normalizePathSlashes(tokens[i]) : '';
      if (origPath) {
        entries.push({ status, path: origPath });
      }
    }
  }
  return entries;
}

function isPathTracked(dir, relPath) {
  return tryGit(dir, ['ls-files', '--error-unmatch', '--', normalizePathSlashes(relPath)]).ok;
}

function isPathInHead(dir, relPath) {
  if (!hasHeadCommit(dir)) return false;
  return tryGit(dir, ['cat-file', '-e', `HEAD:${normalizePathSlashes(relPath)}`]).ok;
}

function collectTrackedPathsSet(dir, pathSpecs = []) {
  const set = new Set();
  const args = ['ls-files', '-z', ...(pathSpecs.length > 0 ? ['--', ...pathSpecs] : [])];
  const res = tryGitRaw(dir, args);
  if (res.ok && res.out) {
    for (const p of res.out.split('\0')) {
      if (p) set.add(normalizePathSlashes(p));
    }
  }
  return set;
}

function collectHeadPathsSet(dir, pathSpecs = []) {
  const set = new Set();
  if (!hasHeadCommit(dir)) return set;
  const args = ['ls-tree', '-r', '-z', '--name-only', 'HEAD', ...(pathSpecs.length > 0 ? ['--', ...pathSpecs] : [])];
  const res = tryGitRaw(dir, args);
  if (res.ok && res.out) {
    for (const p of res.out.split('\0')) {
      if (p) set.add(normalizePathSlashes(p));
    }
  }
  return set;
}

function getStagedFileContent(dir, relPath) {
  const res = tryGitRaw(dir, ['show', `:${normalizePathSlashes(relPath)}`]);
  return res.ok ? res.out : null;
}

function getExcludeFilePath(dir) {
  const res = tryGit(dir, ['rev-parse', '--git-path', 'info/exclude']);
  if (!res.ok || !res.out) return null;
  return path.isAbsolute(res.out) ? res.out : path.join(dir, res.out);
}

function upsertStealthExclude(dir) {
  const excludePath = getExcludeFilePath(dir);
  if (!excludePath) return;
  try {
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    const cleaned = removeStealthExcludeFromText(existing);
    const block = [STEALTH_START_MARKER, ...STEALTH_EXCLUDE_RULES, STEALTH_END_MARKER].join('\n');
    const next = cleaned ? `${cleaned.trimEnd()}\n\n${block}\n` : `${block}\n`;
    fs.writeFileSync(excludePath, next, 'utf8');
  } catch (err) {
    if (isReadonlyGitError(err)) {
      const wrapped = new Error(
        `检测到 .git/ 只读权限受限，无法写入 .git/info/exclude（${err.message}）。请改用 -s danger-full-access 或宿主 Git 执行隐身排除。`
      );
      wrapped.sandboxReadonlyGit = true;
      wrapped.guidance = buildReadonlyGitGuidance('写入 .git/info/exclude');
      throw wrapped;
    }
    throw err;
  }
}

function removeStealthExcludeFromText(content) {
  let out = content;
  while (true) {
    const startIdx = out.indexOf(STEALTH_START_MARKER);
    if (startIdx === -1) break;
    const endIdx = out.indexOf(STEALTH_END_MARKER, startIdx + STEALTH_START_MARKER.length);
    if (endIdx === -1) break;
    const before = out.slice(0, startIdx).trimEnd();
    const after = out.slice(endIdx + STEALTH_END_MARKER.length).trimStart();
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
  const filteredLines = out
    .split(/\r?\n/)
    .filter((line) => !RUNTIME_EXCLUDE_FILES.has(line.trim()));
  const joined = filteredLines.join('\n').trim();
  return joined ? `${joined}\n` : '';
}

function cleanStealthExclude(dir) {
  const excludePath = getExcludeFilePath(dir);
  if (!excludePath || !fs.existsSync(excludePath)) return;
  try {
    const existing = fs.readFileSync(excludePath, 'utf8');
    const cleaned = removeStealthExcludeFromText(existing);
    fs.writeFileSync(excludePath, cleaned, 'utf8');
  } catch (err) {
    if (isReadonlyGitError(err)) {
      const wrapped = new Error(
        `检测到 .git/ 只读权限受限，无法清理 .git/info/exclude（${err.message}）。请改用 -s danger-full-access 或宿主 Git 执行脱壳清理。`
      );
      wrapped.sandboxReadonlyGit = true;
      wrapped.guidance = buildReadonlyGitGuidance('清理 .git/info/exclude');
      throw wrapped;
    }
    throw err;
  }
}

function extractMarkerBlock(content, startMarker, endMarker) {
  const startIdx = content.indexOf(startMarker);
  if (startIdx === -1) return null;
  const endIdx = content.indexOf(endMarker, startIdx + startMarker.length);
  if (endIdx === -1) return null;
  return content.slice(startIdx + startMarker.length, endIdx).trim();
}

function getCacheFilePath(canonicalSource) {
  const cacheKey = sha256Buffer(canonicalSource).slice(0, 16);
  const cacheDir = path.join(os.tmpdir(), 'dev-coach-continue-cache');
  return {
    cacheKey,
    cacheDir,
    cachePath: path.join(cacheDir, `${cacheKey}.json`),
  };
}

function readJsonFileSafe(filePath) {
  return readJsonSafe(filePath, { allowArray: true });
}

function extractReadmePurpose(dir) {
  const candidates = ['README.md', 'readme.md', 'README.zh-CN.md', 'README.txt'];
  for (const name of candidates) {
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) continue;
    const raw = fs.readFileSync(p, 'utf8');
    const lines = raw.split(/\r?\n/);
    const para = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        if (para.length > 0) break;
        continue;
      }
      if (
        trimmed.startsWith('#') ||
        trimmed.startsWith('![') ||
        trimmed.startsWith('[![') ||
        trimmed.startsWith('<img') ||
        trimmed.startsWith('---')
      ) {
        continue;
      }
      para.push(trimmed);
    }
    if (para.length > 0) {
      return para.join(' ').slice(0, 200);
    }
  }
  return '';
}

function inspectDirectory(inspectDir, rawSource, sourceType, repoName, direction) {
  const isGit = isGitRepoRoot(inspectDir);
  const hasCommits = isGit && hasHeadCommit(inspectDir);
  const defaultBranch = isGit ? getDefaultBranch(inspectDir) : null;
  const dirtyFiles = isGit ? parseStatusPorcelain(inspectDir) : [];
  const hasDirtyChanges = dirtyFiles.length > 0;
  const hasTrackedAgents =
    isGit && (hasCommits ? isPathInHead(inspectDir, 'AGENTS.md') : isPathTracked(inspectDir, 'AGENTS.md'));

  const topEntries = fs
    .readdirSync(inspectDir, { withFileTypes: true })
    .filter((d) => !SKIP_WALK_DIRS.has(d.name))
    .sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    })
    .slice(0, 30)
    .map((d) => (d.isDirectory() ? `${d.name}/` : d.name));

  const pkg = readJsonFileSafe(path.join(inspectDir, 'package.json'));
  const pyprojectPath = path.join(inspectDir, 'pyproject.toml');
  const pyprojectRaw = fs.existsSync(pyprojectPath) ? fs.readFileSync(pyprojectPath, 'utf8') : '';
  const hasGoMod = fs.existsSync(path.join(inspectDir, 'go.mod'));
  const hasCargoToml = fs.existsSync(path.join(inspectDir, 'Cargo.toml'));
  const hasTsConfig = fs.existsSync(path.join(inspectDir, 'tsconfig.json'));
  const hasIndexHtml = fs.existsSync(path.join(inspectDir, 'index.html'));
  const allFiles = findMatchingFiles(inspectDir, 4);
  const pyManifestFiles = allFiles.filter(isPythonManifestRel);
  const hasPyManifest = Boolean(pyprojectRaw) || pyManifestFiles.length > 0;
  const pyInstallCmd = hasPyManifest ? detectPythonInstallCommand(pyManifestFiles, Boolean(pyprojectRaw)) : null;

  const techStack = [];
  if (pkg) {
    techStack.push('Node.js');
    const allDeps = {
      ...(pkg.dependencies || {}),
      ...(pkg.devDependencies || {}),
    };
    if (hasTsConfig || allDeps.typescript) techStack.push('TypeScript');
    if (allDeps.next) techStack.push('Next.js');
    if (allDeps.react) techStack.push('React');
    if (allDeps.vue) techStack.push('Vue');
    if (allDeps.vite) techStack.push('Vite');
    if (allDeps.express) techStack.push('Express');
    if (allDeps.fastify) techStack.push('Fastify');
    if (allDeps.tailwindcss) techStack.push('Tailwind CSS');
  }
  if (hasPyManifest || allFiles.some((f) => f.endsWith('.py'))) {
    techStack.push('Python');
  }
  if (hasGoMod || allFiles.some((f) => f.endsWith('.go'))) {
    techStack.push('Go');
  }
  if (hasCargoToml || allFiles.some((f) => f.endsWith('.rs'))) {
    techStack.push('Rust');
  }
  if (hasIndexHtml && !pkg) {
    techStack.push('HTML/CSS/JS');
  }
  if (techStack.length === 0) {
    techStack.push('待进一步识别（通用代码仓库）');
  }

  let purpose = '';
  if (pkg && typeof pkg.description === 'string' && pkg.description.trim()) {
    purpose = pkg.description.trim();
  } else if (pyprojectRaw) {
    const descMatch = /^\s*description\s*=\s*["']([^"']+)["']/m.exec(pyprojectRaw);
    if (descMatch) purpose = descMatch[1].trim();
  }
  if (!purpose) {
    purpose = extractReadmePurpose(inspectDir);
  }
  if (!purpose) {
    purpose = `${repoName} 项目（主要技术栈：${techStack.join(' + ')}）`;
  }

  const commands = { install: null, dev: null, build: null, test: null };
  const pm = detectPackageManager(inspectDir);
  const pkgHasDeps = Boolean(
    pkg &&
      ((pkg.dependencies && Object.keys(pkg.dependencies).length > 0) ||
        (pkg.devDependencies && Object.keys(pkg.devDependencies).length > 0))
  );
  const nodeInstallCmd = pkgHasDeps ? `${pm} install` : null;
  const jsTestFiles = allFiles.filter(
    (f) => /\.(?:test|spec)\.(?:js|mjs|cjs)$/i.test(f) || /(?:^|\/)test_[^/]+\.(?:js|mjs|cjs)$/i.test(f)
  );
  const pyTestFiles = allFiles.filter((f) => /(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/i.test(f));

  if (pkg) {
    const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
    if (nodeInstallCmd) {
      commands.install = nodeInstallCmd;
    }
    if (typeof scripts.dev === 'string' && scripts.dev.trim()) {
      commands.dev = formatPmScript(pm, 'dev');
    } else if (typeof scripts.start === 'string' && scripts.start.trim()) {
      commands.dev = formatPmScript(pm, 'start');
    } else {
      const nodeEntry = ['server.js', 'server.mjs', 'index.js', 'index.mjs', 'app.js', 'src/index.js'].find(
        (f) => fs.existsSync(path.join(inspectDir, f))
      );
      if (nodeEntry) commands.dev = `node ${nodeEntry}`;
    }

    if (typeof scripts.build === 'string' && scripts.build.trim()) {
      commands.build = formatPmScript(pm, 'build');
    } else if (hasTsConfig) {
      commands.build = 'npx tsc --noEmit';
    }

    if (
      typeof scripts.test === 'string' &&
      scripts.test.trim() &&
      !/no test specified/i.test(scripts.test)
    ) {
      commands.test = formatPmScript(pm, 'test');
    }
  }

  if (hasPyManifest || techStack.includes('Python')) {
    if (!commands.install && pyInstallCmd) {
      commands.install = pyInstallCmd;
    }
    if (!commands.dev) {
      const pyEntry = ['app.py', 'main.py', 'manage.py', 'src/main.py'].find((f) =>
        fs.existsSync(path.join(inspectDir, f))
      );
      if (pyEntry) commands.dev = `python ${pyEntry}`;
    }
  }

  if (!commands.test) {
    const wrapperCmd = detectProjectDevWrapperTestCmd(inspectDir);
    if (wrapperCmd) {
      commands.test = wrapperCmd;
    } else if (jsTestFiles.length > 0) {
      commands.test = `node --test ${jsTestFiles.slice(0, 5).map(formatCommandArg).join(' ')}`;
    } else if (pyTestFiles.length > 0) {
      commands.test = detectPythonTestCommand(pyTestFiles);
    } else if (hasGoMod) {
      commands.test = 'go test ./...';
    } else if (hasCargoToml) {
      commands.test = 'cargo test';
    }
  }

  if (!commands.build) {
    if (hasGoMod) {
      commands.build = 'go build ./...';
    } else if (hasCargoToml) {
      commands.build = 'cargo build';
    }
  }

  const envGaps = [];
  if (pkgHasDeps && !fs.existsSync(path.join(inspectDir, 'node_modules'))) {
    envGaps.push('缺少 node_modules 依赖目录（需先安装项目依赖）');
  }
  const envDiff = inspectEnvFileDiff(inspectDir);
  if (envDiff.templatePath && !envDiff.envExists) {
    envGaps.push(`存在环境变量模板 ${envDiff.templatePath}，但尚未创建本地 .env 配置文件`);
  } else if (envDiff.envExists && envDiff.missingKeys.length > 0) {
    envGaps.push(
      `本地 .env 缺少 ${envDiff.missingKeys.length} 个模板变量（${envDiff.missingKeys.slice(0, 5).join(', ')}）`
    );
  }
  if (envDiff.envExists && envDiff.placeholderKeys.length > 0) {
    envGaps.push(
      `本地 .env 尚有 ${envDiff.placeholderKeys.length} 个待填占位变量（${envDiff.placeholderKeys.slice(0, 5).join(', ')}）`
    );
  }
  if ((envDiff.templatePath || envDiff.envExists) && !envDiff.gitignoreCoversEnv) {
    envGaps.push('.gitignore 尚未忽略 .env，填写密钥前需先补齐 .env 忽略规则');
  }
  if (
    hasPyManifest &&
    !fs.existsSync(path.join(inspectDir, '.venv')) &&
    !fs.existsSync(path.join(inspectDir, 'venv'))
  ) {
    envGaps.push('未检测到本地 Python 虚拟环境（.venv / venv）');
  }
  if (techStack.includes('Node.js') && !hasCommandOnPath('node')) {
    envGaps.push('系统 PATH 中未检测到 node 运行时');
  }
  if (techStack.includes('Python') && !hasCommandOnPath('python') && !hasCommandOnPath('python3')) {
    envGaps.push('系统 PATH 中未检测到 python / python3 运行时');
  }
  if (hasGoMod && !hasCommandOnPath('go')) {
    envGaps.push('系统 PATH 中未检测到 go 编译工具链');
  }
  if (hasCargoToml && !hasCommandOnPath('cargo')) {
    envGaps.push('系统 PATH 中未检测到 cargo / Rust 工具链');
  }
  const envWizard = buildEnvWizard({
    techStack,
    commands,
    envGaps,
    envDiff,
    pyInstallCmd,
    nodeInstallCmd,
  });

  const existingIssues = [];
  if (!isGit) {
    existingIssues.push('当前目录尚未初始化 Git 版本控制');
  } else if (!hasCommits) {
    existingIssues.push('当前 Git 仓库为 0 提交空仓库');
  }
  if (hasDirtyChanges) {
    existingIssues.push(`原仓库工作区存在 ${dirtyFiles.length} 项未提交修改`);
  }
  if (hasTrackedAgents) {
    existingIssues.push('原仓库已跟踪 AGENTS.md，默认隐身托管模式将保持原文件不变');
  }
  if (!commands.test) {
    existingIssues.push('项目暂无明确的自动化测试脚本或测试用例');
  }
  if (
    !fs.existsSync(path.join(inspectDir, 'README.md')) &&
    !fs.existsSync(path.join(inspectDir, 'readme.md'))
  ) {
    existingIssues.push('项目根目录缺少 README.md 说明文档');
  }

  const legacyDocs = scanLegacyDocs(inspectDir);
  const gitHistory = legacyDocs.gitHistory || collectGitHistoryMotives(inspectDir);
  if (legacyDocs.totalDeadPaths > 0 || legacyDocs.totalStaleCommands > 0) {
    existingIssues.push(
      `原项目文档存在 ${legacyDocs.totalDeadPaths} 处失效路径与 ${legacyDocs.totalStaleCommands} 处失效命令引用，接管后需按真实代码核真转化`
    );
  }

  const suggestedDirections = [];
  if (direction && direction.trim()) {
    suggestedDirections.push(`按既定方向推进：${direction.trim()}`);
  }
  if (envGaps.length > 0 || !commands.test) {
    suggestedDirections.push('先补齐运行环境缺口并跑通基础功能，再补充核心回归测试');
  } else {
    suggestedDirections.push('先巩固现有核心功能与测试覆盖，再按需求增量扩展新特性');
  }
  suggestedDirections.push('保持原仓库代码结构与外部约定不变，通过轻量规格逐步切片迭代');

  return {
    source: rawSource,
    sourceType,
    repoName,
    defaultBranch,
    isGit,
    hasCommits,
    hasDirtyChanges,
    dirtyFiles,
    hasTrackedAgents,
    purpose,
    techStack,
    layout: {
      topLevel: topEntries,
      hasPackageJson: Boolean(pkg),
      hasReadme:
        fs.existsSync(path.join(inspectDir, 'README.md')) ||
        fs.existsSync(path.join(inspectDir, 'readme.md')),
      hasTestsDir:
        fs.existsSync(path.join(inspectDir, 'test')) ||
        fs.existsSync(path.join(inspectDir, 'tests')),
      hasSrcDir: fs.existsSync(path.join(inspectDir, 'src')),
    },
    commands,
    scriptBodies:
      pkg && pkg.scripts && typeof pkg.scripts === 'object'
        ? {
            test: typeof pkg.scripts.test === 'string' ? pkg.scripts.test : '',
            build: typeof pkg.scripts.build === 'string' ? pkg.scripts.build : '',
          }
        : { test: '', build: '' },
    envGaps,
    envWizard,
    existingIssues,
    legacyDocs,
    gitHistory,
    suggestedDirections,
  };
}

function runAnalyze(opts) {
  const src = classifySource(opts.source);
  let analysis;
  if (src.sourceType === 'remote') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-coach-analyze-'));
    const cloneSource = src.isBareLocal ? src.absPath : src.raw;
    try {
      const cloneTarget = path.join(tmpDir, 'repo');
      const shallow = tryGit(tmpDir, ['clone', '--depth', '20', cloneSource, cloneTarget], {
        timeout: 60000,
      });
      if (!shallow.ok) {
        runGit(tmpDir, ['clone', cloneSource, cloneTarget], { timeout: 60000 });
      }
      analysis = inspectDirectory(
        cloneTarget,
        opts.source,
        src.sourceType,
        src.repoName,
        opts.direction
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  } else {
    analysis = inspectDirectory(
      src.absPath,
      opts.source,
      src.sourceType,
      src.repoName,
      opts.direction
    );
  }

  const { cacheKey, cacheDir, cachePath } = getCacheFilePath(src.canonicalSource);
  fs.mkdirSync(cacheDir, { recursive: true });
  const cachePayload = {
    cacheKey,
    source: opts.source,
    canonicalSource: src.canonicalSource,
    direction: opts.direction || '',
    analyzedAt: new Date().toISOString(),
    analysis,
  };
  fs.writeFileSync(cachePath, JSON.stringify(cachePayload, null, 2) + '\n', 'utf8');

  return {
    ok: true,
    source: analysis.source,
    sourceType: analysis.sourceType,
    repoName: analysis.repoName,
    defaultBranch: analysis.defaultBranch,
    isGit: analysis.isGit,
    hasCommits: analysis.hasCommits,
    hasDirtyChanges: analysis.hasDirtyChanges,
    hasTrackedAgents: analysis.hasTrackedAgents,
    purpose: analysis.purpose,
    techStack: analysis.techStack,
    layout: analysis.layout,
    commands: analysis.commands,
    envGaps: analysis.envGaps,
    envWizard: analysis.envWizard,
    existingIssues: analysis.existingIssues,
    legacyDocs: analysis.legacyDocs,
    gitHistory: analysis.gitHistory,
    suggestedDirections: analysis.suggestedDirections,
    cacheKey,
  };
}

const UNBOUNDED_SCRIPT_NAME_RE = /(?:^|[:\-_])(?:dev|serve|start|watch|preview)(?:$|[:\-_])/i;

function isSingleSegmentUnbounded(segment) {
  const tokens = tokenizeCommandArgs(segment.trim());
  if (tokens.length === 0) return false;
  if (tokens.some((t) => /^(?:--watch|-w|--watchall|--serve)(?:=.*)?$/i.test(t))) {
    return true;
  }
  let idx = 0;
  while (
    idx < tokens.length &&
    (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]) ||
      /^(?:cross-env|env|npx|pnpx|bunx)$/i.test(tokens[idx]))
  ) {
    idx += 1;
  }
  const cmd = (tokens[idx] || '').toLowerCase();
  const arg1 = (tokens[idx + 1] || '').toLowerCase();
  if (!cmd) return false;

  if (/^(?:nodemon|ts-node-dev|webpack-dev-server|live-server|http-server)$/i.test(cmd)) {
    return true;
  }
  if (cmd === 'vite') {
    return arg1 !== 'build';
  }
  if (cmd === 'next' && (arg1 === 'dev' || arg1 === 'start')) {
    return true;
  }
  if (/^(?:dev|serve|start|watch|preview)$/i.test(cmd)) {
    return true;
  }
  if (/^(?:npm|pnpm|yarn|bun)$/i.test(cmd)) {
    const subArgs = tokens.slice(idx + 1).map((t) => t.toLowerCase());
    const valueTakingFlags = new Set([
      '--prefix',
      '-c',
      '--cwd',
      '--filter',
      '-f',
      '--workspace',
      '-w',
      '--workspaces',
      '--dir',
      '--userconfig',
      '--cache',
      '--loglevel',
      '--registry',
    ]);
    const nonFlagArgs = [];
    for (let i = 0; i < subArgs.length; i += 1) {
      const a = subArgs[i];
      if (a === '--') {
        nonFlagArgs.push(...subArgs.slice(i + 1));
        break;
      }
      if (a.startsWith('-')) {
        if (!a.includes('=') && valueTakingFlags.has(a) && i + 1 < subArgs.length) {
          i += 1;
        }
        continue;
      }
      nonFlagArgs.push(a);
    }
    const firstNonFlag = nonFlagArgs[0] || '';
    if (UNBOUNDED_SCRIPT_NAME_RE.test(firstNonFlag)) {
      return true;
    }
    if (firstNonFlag === 'run' || firstNonFlag === 'run-script') {
      const scriptArg = nonFlagArgs[1] || '';
      if (UNBOUNDED_SCRIPT_NAME_RE.test(scriptArg)) {
        return true;
      }
    }
  }
  return false;
}

function isUnboundedDevCommand(cmd, rawScript = '') {
  const checkText = (text) => {
    if (!text || typeof text !== 'string') return false;
    return text.split(/(?:&&|\|\||;|\|)/).some((seg) => isSingleSegmentUnbounded(seg));
  };
  return checkText(cmd) || checkText(rawScript);
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch {
      // 进程可能已自行退出
    }
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        // 进程可能已自行退出
      }
    }
  }
}

async function runBoundedCommand(cmdStr, cwd, timeoutMs = 15000) {
  const start = Date.now();
  const trimmed = cmdStr.trim();
  const tokens = tokenizeCommandArgs(trimmed);
  if (tokens.length === 0) {
    return {
      command: trimmed,
      ok: false,
      exitCode: 1,
      timedOut: false,
      durationMs: 0,
      stdoutSnippet: '',
      stderrSnippet: '空命令',
    };
  }
  const bin = tokens[0].toLowerCase();
  const env = { ...process.env, CI: 'true', NO_COLOR: '1' };
  const isJsPkgManager = ['npm', 'pnpm', 'yarn', 'bun', 'npx'].includes(bin);
  const useWinShell = isJsPkgManager && process.platform === 'win32';

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let spawnError = null;
    let settled = false;
    let timeoutTimer = null;
    let safetyTimer = null;

    let child;
    try {
      const spawnOpts = {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      };
      if (useWinShell) {
        child = spawn(trimmed, {
          ...spawnOpts,
          shell: true,
        });
      } else {
        child = spawn(tokens[0], tokens.slice(1), {
          ...spawnOpts,
          shell: false,
          detached: process.platform !== 'win32',
        });
      }
    } catch (err) {
      resolve({
        command: trimmed,
        ok: false,
        exitCode: 1,
        timedOut: false,
        durationMs: Date.now() - start,
        stdoutSnippet: '',
        stderrSnippet: err && err.message ? err.message.slice(0, 1000) : String(err).slice(0, 1000),
      });
      return;
    }

    const finish = (code) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (safetyTimer) clearTimeout(safetyTimer);
      if (spawnError && !stderr) {
        stderr = spawnError.message || String(spawnError);
      }
      const rawCode = typeof code === 'number' ? code : 1;
      const exitCode = timedOut && rawCode === 0 ? 1 : rawCode;
      const ok = !timedOut && !spawnError && exitCode === 0;
      resolve({
        command: trimmed,
        ok,
        exitCode,
        timedOut,
        durationMs: Date.now() - start,
        stdoutSnippet: stdout.trim().slice(0, 1000),
        stderrSnippet: stderr.trim().slice(0, 1000),
      });
    };

    const appendCap = (current, chunk) => {
      if (current.length >= 65536) return current;
      return current + chunk;
    };

    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout = appendCap(stdout, chunk);
      });
      child.stdout.on('error', () => {});
    }
    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderr = appendCap(stderr, chunk);
      });
      child.stderr.on('error', () => {});
    }

    child.on('error', (err) => {
      spawnError = err;
      if (!child.pid) {
        finish(1);
      }
    });

    child.on('close', (code) => {
      finish(code);
    });

    timeoutTimer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
      try {
        child.stdout?.destroy();
      } catch {
        // ignore
      }
      try {
        child.stderr?.destroy();
      } catch {
        // ignore
      }
      safetyTimer = setTimeout(() => {
        finish(1);
      }, 2000);
      if (typeof safetyTimer.unref === 'function') {
        safetyTimer.unref();
      }
    }, timeoutMs);
  });
}

async function runBaselineProbe(targetDir, analysis, skipProbe) {
  if (skipProbe) {
    return {
      skipped: true,
      status: 'skipped',
      reason: '已按 --skip-probe 跳过原版基线试跑',
      executed: [],
    };
  }

  const hasMissingNodeModules = analysis.envGaps.some((g) => g.includes('node_modules'));
  const hasMissingRuntime = analysis.envGaps.some((g) => g.includes('PATH 中未检测到'));
  if (hasMissingNodeModules || hasMissingRuntime) {
    return {
      skipped: false,
      status: 'blocked_env_gap',
      reason: `存在环境缺口导致无法直接试跑：${analysis.envGaps.join('；')}`,
      executed: [],
    };
  }

  const candidates = [];
  const scriptBodies = analysis.scriptBodies || {};
  if (analysis.commands.test && !isUnboundedDevCommand(analysis.commands.test, scriptBodies.test)) {
    candidates.push(analysis.commands.test);
  }
  if (analysis.commands.build && !isUnboundedDevCommand(analysis.commands.build, scriptBodies.build)) {
    candidates.push(analysis.commands.build);
  }

  if (candidates.length === 0) {
    const jsEntry = ['server.js', 'server.mjs', 'index.js', 'index.mjs', 'app.js', 'src/index.js'].find(
      (f) => fs.existsSync(path.join(targetDir, f))
    );
    if (jsEntry) {
      candidates.push(`node --check ${jsEntry}`);
    }
  }

  if (candidates.length === 0) {
    return {
      skipped: false,
      status: 'no_command',
      reason: '未检测到可安全自动试跑的测试或构建命令（已跳过可能常驻阻塞的启动命令）',
      executed: [],
    };
  }

  const executed = [];
  for (const cmd of candidates) {
    executed.push(await runBoundedCommand(cmd, targetDir));
  }
  const allOk = executed.every((item) => item.ok);
  return {
    skipped: false,
    status: allOk ? 'passed' : 'failed',
    reason: allOk
      ? `已完成 ${executed.length} 项安全基线探测，全部通过`
      : '原版基线试跑存在失败项（属接盘前已有问题，详见执行记录）',
    executed,
  };
}

function deriveAsciiSlug(direction, repoName) {
  const pickTokens = (input) =>
    String(input || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36);

  const dirTokens = pickTokens(direction);
  if (dirTokens.length >= 3) {
    return `continue-${dirTokens}`;
  }
  const repoTokens = pickTokens(repoName);
  if (repoTokens.length >= 2) {
    return `continue-${repoTokens}`;
  }
  return 'continuation-plan';
}

function makeTimestampSlug() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return [
    now.getUTCFullYear(),
    pad(now.getUTCMonth() + 1),
    pad(now.getUTCDate()),
    '-',
    pad(now.getUTCHours()),
    pad(now.getUTCMinutes()),
    pad(now.getUTCSeconds()),
  ].join('');
}

function pickWorkingBranch(dir) {
  const cur = tryGit(dir, ['symbolic-ref', '--short', 'HEAD']);
  if (cur.ok && cur.out && cur.out.startsWith('devcoach/continue-')) {
    return { branch: cur.out, reused: true };
  }
  const base = `devcoach/continue-${makeTimestampSlug()}`;
  let candidate = base;
  let seq = 2;
  while (tryGit(dir, ['show-ref', '--verify', '--quiet', `refs/heads/${candidate}`]).ok) {
    candidate = `${base}-${seq}`;
    seq += 1;
  }
  runGit(dir, ['checkout', '-b', candidate]);
  return { branch: candidate, reused: false };
}

function buildTakeoverReportContent({
  analysis,
  direction,
  mode,
  snapshotTag,
  snapshotCommit,
  originalBranch,
  workingBranch,
  trackedAgents,
  preExistingDirtyFiles,
  baselineProbe,
  specsSlug,
}) {
  const cmdLines = [
    `- **安装依赖**：${analysis.commands.install ? `\`${analysis.commands.install}\`` : '未检测到独立依赖安装命令'}`,
    `- **启动开发**：${analysis.commands.dev ? `\`${analysis.commands.dev}\`` : '未检测到启动脚本（待接续梳理补充）'}`,
    `- **构建命令**：${analysis.commands.build ? `\`${analysis.commands.build}\`` : '无需单独构建或未配置'}`,
    `- **测试命令**：${analysis.commands.test ? `\`${analysis.commands.test}\`` : '暂无自动化测试脚本'}`,
  ];

  const envGapLines =
    analysis.envGaps.length > 0
      ? analysis.envGaps.map((g) => `- ${g}`)
      : ['- 暂未发现阻断性本地环境缺口'];
  if (analysis.envWizard && analysis.envWizard.needed) {
    envGapLines.push(
      `- **交互式修复向导（共 ${analysis.envWizard.totalSteps} 步）**：运行 \`node .dev-coach/scripts/continue.mjs env-wizard --target . --json\`（${analysis.envWizard.secretSafetyRule}）`
    );
    for (const st of analysis.envWizard.steps) {
      envGapLines.push(`  - 步骤 ${st.step} [${st.kind}]：${st.title} — ${st.detail}`);
    }
  }

  const probeDetails = [];
  probeDetails.push(`- **探测状态**：\`${baselineProbe.status}\`（${baselineProbe.reason}）`);
  for (const item of baselineProbe.executed || []) {
    probeDetails.push(
      `- **执行命令** \`${item.command}\`：${item.ok ? '通过' : `失败（退出码 ${item.exitCode}${item.timedOut ? '，超时' : ''}）`}，耗时 ${item.durationMs}ms`
    );
  }

  const preExistingLines = [];
  for (const issue of analysis.existingIssues) {
    preExistingLines.push(`- [原项目已有] ${issue}`);
  }
  if (preExistingDirtyFiles.length > 0) {
    preExistingLines.push(
      `- [原项目已有] 接盘前工作区保留未提交文件：${preExistingDirtyFiles.slice(0, 10).join(', ')}`
    );
  }
  if (baselineProbe.status === 'failed') {
    preExistingLines.push('- [原项目已有] 原版基线自动化试跑未完全通过（接续开发需先修复或隔离）');
  }
  if (preExistingLines.length === 0) {
    preExistingLines.push('- [原项目已有] 暂未发现明显阻断性历史问题');
  }

  const legacyDocs = analysis.legacyDocs || {
    count: 0,
    totalDiscovered: 0,
    omittedCount: 0,
    truncated: false,
    verifiedCount: 0,
    partialCount: 0,
    staleCount: 0,
    totalDeadPaths: 0,
    totalStaleCommands: 0,
    docs: [],
    truthSources: [],
  };
  const legacyDocSummaryLines = [];
  if (legacyDocs.count > 0) {
    const truncNote = legacyDocs.truncated
      ? `（共发现 ${legacyDocs.totalDiscovered} 份，因单次扫描上限省略 ${legacyDocs.omittedCount} 份）`
      : '';
    legacyDocSummaryLines.push(
      `- **发现原有 Markdown 文档**：${legacyDocs.count} 份${truncNote}（已核实 ${legacyDocs.verifiedCount} / 部分过时 ${legacyDocs.partialCount} / 严重过时 ${legacyDocs.staleCount}）`
    );
    for (const d of legacyDocs.docs.slice(0, 8)) {
      legacyDocSummaryLines.push(
        `  - \`${d.relPath}\` [${d.trustLevel}] → 建议核真后归入 \`${d.suggestedTarget}\``
      );
    }
  } else {
    legacyDocSummaryLines.push('- **原有 Markdown 文档**：暂未发现成体系文档，后续以源码扫描与真相源为准建档');
  }
  if (legacyDocs.truthSources.length > 0) {
    legacyDocSummaryLines.push(
      `- **准文档真相源（${legacyDocs.truthSources.length} 个）**：${legacyDocs.truthSources.slice(0, 8).map((t) => `\`${t.relPath}\`(${t.kind})`).join('、')}`
    );
  }

  const gitHistoryLines = [];
  const gh = analysis.gitHistory;
  if (gh && gh.available && Array.isArray(gh.recentCommits) && gh.recentCommits.length > 0) {
    gitHistoryLines.push(
      `- **提交概览**：累计 ${gh.commitCount} 次提交${gh.isShallow ? '（浅克隆采样）' : ''}，以下为近期关键提交与模块改动动机：`
    );
    for (const c of gh.recentCommits.slice(0, 5)) {
      gitHistoryLines.push(`  - \`${c.hash}\` (${c.date}) ${c.subject}`);
    }
    if (Array.isArray(gh.moduleMotives) && gh.moduleMotives.length > 0) {
      gitHistoryLines.push('- **高频模块历史动机**：');
      for (const m of gh.moduleMotives.slice(0, 5)) {
        const topReason = m.recentReasons && m.recentReasons[0] ? m.recentReasons[0].subject : '';
        gitHistoryLines.push(`  - \`${m.path}\`（近 ${m.commits} 次提交）：${topReason}`);
      }
    }
  } else {
    gitHistoryLines.push('- 当前目录暂无可用 Git 提交历史（非 Git 仓库或 0 提交空仓库）。');
  }

  return [
    `# 接盘交底报告（${analysis.repoName}）`,
    '',
    `- **托管模式**：${mode === 'stealth' ? '本机隐身托管（不修改 .gitignore，不污染原仓库状态）' : '完整纳管模式'}`,
    `- **约定接续方向**：${direction ? direction : '待与用户确认具体接续切片'}`,
    '',
    '## 项目用途',
    '',
    analysis.purpose,
    '',
    '## 技术栈与目录',
    '',
    `- **识别技术栈**：${analysis.techStack.join('、')}`,
    `- **根目录结构**：${analysis.layout.topLevel.length > 0 ? analysis.layout.topLevel.join(', ') : '（空目录）'}`,
    '',
    '## 启动与测试方式',
    '',
    ...cmdLines,
    '',
    '## 环境缺口',
    '',
    ...envGapLines,
    '',
    '## 原版基线试跑状态',
    '',
    ...probeDetails,
    '',
    '## 原项目已有问题 vs 后续接续改动',
    '',
    '### 原项目已有问题（接盘前基线）',
    ...preExistingLines,
    '',
    '### 后续接续改动（接盘后范围）',
    `- [后续接续] 接续工作统一在独立分支 \`${workingBranch}\` 上按 \`specs/active/${specsSlug}/\` 切片推进，不直接污染原主干。`,
    `- [后续接续] 所有后续业务代码修改与新增验证均需与上述原版基线问题明确区分。`,
    '',
    '## 存量文档盘点与转化建议',
    '',
    ...legacyDocSummaryLines,
    '',
    '## Git 历史脉络与关键设计动机',
    '',
    ...gitHistoryLines,
    '',
    '## 快照与独立分支说明',
    '',
    `- **原始底片快照标签**：\`${snapshotTag}\`（提交哈希：\`${snapshotCommit}\`）`,
    `- **原默认主干分支**：${originalBranch ? `\`${originalBranch}\`（保持原样未修改）` : '无（游离 HEAD 或新建仓库）'}`,
    `- **当前接续工作分支**：\`${workingBranch}\``,
    `- **原仓库 AGENTS.md 保护**：${trackedAgents ? '原仓库已跟踪 AGENTS.md，已完整保留原文件未改动（守则写入 .dev-coach/AGENTS.dev-coach.md）' : '未修改或未污染原仓库 AGENTS.md'}`,
    '',
    '## 下一步操作',
    '',
    `1. 检查本报告与 \`specs/current/baseline.md\`${legacyDocs.count > 0 || legacyDocs.truthSources.length > 0 ? '、以及 `specs/current/legacy-docs-index.md`' : ''}，确认原版现状与环境缺口是否符合预期。`,
    `2. 如有存量文档需要按业务模块核真提炼为 3~8 份 \`specs/current/<模块>.md\`，可运行 \`/dc-tongbu\`（或 \`/dc-sync\`）完成核真转化（默认只读不改原文档）。`,
    `3. 打开 \`specs/active/${specsSlug}/\`，严格按 \`brief.md\` → \`prototype.md\` → \`architecture.md\` → \`milestone.md\` 顺序逐关确认（每份标为 \`状态: 已确认\`）后再开始编码。`,
    `4. 如需切换完整纳管或交付前零污染脱壳清理，可使用 \`.dev-coach/scripts/continue.mjs mode|clean-check|shell-off\`。`,
    '',
  ].join('\n');
}

function writeSpecFileIfAllowed(targetDir, relPath, content, protectedSet, createdFilesSet) {
  const norm = normalizePathSlashes(relPath);
  if (protectedSet.has(norm)) {
    return false;
  }
  const full = path.join(targetDir, relPath);
  const existed = fs.existsSync(full);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  if (!existed) {
    createdFilesSet.add(norm);
  }
  return true;
}

async function runTakeover(opts) {
  const bootstrapPath = path.join(KIT_ROOT_CANDIDATE, 'scripts', 'bootstrap.mjs');
  if (!fs.existsSync(bootstrapPath)) {
    throw new Error(`未找到 scripts/bootstrap.mjs（请在 dev-coach-kit 源仓库运行 takeover）`);
  }

  const src = classifySource(opts.source);
  const { cachePath } = getCacheFilePath(src.canonicalSource);
  const cached = readJsonFileSafe(cachePath);
  const direction = opts.direction || (cached && cached.direction ? cached.direction : '');

  let targetDir;
  let createdTargetByClone = false;

  if (src.sourceType === 'remote') {
    const cloneSource = src.isBareLocal ? src.absPath : src.raw;
    targetDir = opts.target
      ? path.resolve(opts.target)
      : path.join(path.resolve(opts.baseDir), src.repoName);
    assertNotKitRepo(targetDir);
    if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0) {
      throw new Error(`目标目录已存在且非空: ${targetDir}（请指定新的 --target 目录）`);
    }
    createdTargetByClone = !fs.existsSync(targetDir);
    fs.mkdirSync(path.dirname(targetDir), { recursive: true });
    try {
      runGit(path.dirname(targetDir), ['clone', cloneSource, targetDir], { timeout: 60000 });
    } catch (err) {
      if (createdTargetByClone && fs.existsSync(targetDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true });
      }
      throw err;
    }
  } else {
    const sourceDir = src.absPath;
    targetDir = opts.target ? path.resolve(opts.target) : sourceDir;
    assertNotKitRepo(targetDir);
    if (!isSameDir(sourceDir, targetDir)) {
      if (isSubDir(targetDir, sourceDir)) {
        throw new Error(`目标目录不能位于源目录内部: ${targetDir}`);
      }
      if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0) {
        throw new Error(`目标目录已存在且非空: ${targetDir}（请指定新的 --target 目录）`);
      }
      const sourceGitPath = path.join(sourceDir, '.git');
      const sourceGitIsFile = fs.existsSync(sourceGitPath) && fs.statSync(sourceGitPath).isFile();
      if (sourceGitIsFile) {
        const createdTargetDir = !fs.existsSync(targetDir);
        const copyWithoutGitPointer = () => {
          fs.mkdirSync(targetDir, { recursive: true });
          copyTreeSafe(sourceDir, targetDir, {
            filter: (p) => path.resolve(p) !== path.resolve(sourceGitPath),
          });
        };
        try {
          if (isGitRepoRoot(sourceDir) && hasHeadCommit(sourceDir)) {
            fs.mkdirSync(path.dirname(targetDir), { recursive: true });
            runGit(path.dirname(targetDir), ['clone', '--no-hardlinks', '--no-checkout', sourceDir, targetDir], {
              timeout: 60000,
            });
            runGit(targetDir, ['read-tree', 'HEAD']);
            copyWithoutGitPointer();
            tryGit(targetDir, ['update-index', '-q', '--refresh']);
          } else if (isGitRepoRoot(sourceDir)) {
            copyWithoutGitPointer();
            runGit(targetDir, ['init']);
            const sym = tryGit(sourceDir, ['symbolic-ref', '--short', 'HEAD']);
            if (sym.ok && sym.out) {
              tryGit(targetDir, ['symbolic-ref', 'HEAD', `refs/heads/${sym.out}`]);
            }
          } else {
            copyWithoutGitPointer();
          }
        } catch (err) {
          if (createdTargetDir && fs.existsSync(targetDir)) {
            fs.rmSync(targetDir, { recursive: true, force: true });
          }
          throw err;
        }
      } else {
        fs.mkdirSync(targetDir, { recursive: true });
        copyTreeSafe(sourceDir, targetDir);
      }
    }
  }

  const existingState = readJsonFileSafe(path.join(targetDir, '.dev-coach', 'continue-state.json'));
  const hasExistingState = Boolean(existingState && typeof existingState === 'object');

  // 1. Snapshot & Working Branch across all 4 Git states
  const wasGit = isGitRepoRoot(targetDir);
  const hadCommits = wasGit && hasHeadCommit(targetDir);
  const initialDirty = wasGit ? parseStatusPorcelain(targetDir) : [];

  let originalBranch = null;
  let snapshotCommit = null;
  let preExistingDirtyFiles =
    hasExistingState && Array.isArray(existingState.preExistingDirtyFiles)
      ? existingState.preExistingDirtyFiles
      : [];
  let initializedGit = hasExistingState ? Boolean(existingState.initializedGit) : false;
  let initializedFromZeroCommits = hasExistingState
    ? Boolean(existingState.initializedFromZeroCommits)
    : false;

  if (!wasGit) {
    runGit(targetDir, ['init']);
    originalBranch = tryGit(targetDir, ['symbolic-ref', '--short', 'HEAD']).out || 'main';
    const idArgs = getCommitIdentityArgs(targetDir);
    runGit(targetDir, ['add', '-A']);
    runGit(targetDir, [...idArgs, 'commit', '--allow-empty', '-m', 'dev-coach: original snapshot baseline']);
    snapshotCommit = runGit(targetDir, ['rev-parse', 'HEAD']);
    runGit(targetDir, ['tag', SNAPSHOT_TAG, snapshotCommit]);
    initializedGit = true;
  } else if (!hadCommits) {
    originalBranch = tryGit(targetDir, ['symbolic-ref', '--short', 'HEAD']).out || 'main';
    if (!hasExistingState) {
      preExistingDirtyFiles = initialDirty.map((d) => d.path);
    }
    const idArgs = getCommitIdentityArgs(targetDir);
    runGit(targetDir, ['add', '-A']);
    runGit(targetDir, [
      ...idArgs,
      'commit',
      '--allow-empty',
      '-m',
      'dev-coach: initial baseline snapshot from 0-commit repo',
    ]);
    snapshotCommit = runGit(targetDir, ['rev-parse', 'HEAD']);
    runGit(targetDir, ['tag', SNAPSHOT_TAG, snapshotCommit]);
    initializedFromZeroCommits = true;
  } else {
    const detectedBranch = getDefaultBranch(targetDir);
    if (hasExistingState && Object.prototype.hasOwnProperty.call(existingState, 'originalBranch')) {
      const prevOrig = existingState.originalBranch;
      originalBranch =
        prevOrig && !String(prevOrig).startsWith('devcoach/continue-') ? prevOrig : null;
    } else {
      originalBranch =
        detectedBranch && !detectedBranch.startsWith('devcoach/continue-') ? detectedBranch : null;
    }
    if (!hasExistingState) {
      preExistingDirtyFiles = initialDirty.map((d) => d.path);
    }
    const existingSnap = tryGit(targetDir, ['rev-parse', '--verify', `refs/tags/${SNAPSHOT_TAG}`]);
    if (existingSnap.ok && existingSnap.out) {
      snapshotCommit = existingSnap.out.trim();
    } else {
      snapshotCommit = runGit(targetDir, ['rev-parse', 'HEAD']);
      runGit(targetDir, ['tag', SNAPSHOT_TAG, snapshotCommit]);
    }
  }

  const { branch: workingBranch } = pickWorkingBranch(targetDir);

  // 2. Inventory pre-existing files & tracked kit paths BEFORE deploying
  const agentsPath = path.join(targetDir, 'AGENTS.md');
  const backupAgentsPath = path.join(targetDir, '.dev-coach', 'backups', 'AGENTS.md.orig');
  const trackedAgents =
    hasExistingState && typeof existingState.trackedAgents === 'boolean'
      ? existingState.trackedAgents
      : isPathInHead(targetDir, 'AGENTS.md');
  const preExistingAgents =
    hasExistingState && typeof existingState.preExistingAgents === 'boolean'
      ? existingState.preExistingAgents
      : fs.existsSync(agentsPath);
  let createdAgentsMd = hasExistingState
    ? Boolean(existingState.createdAgentsMd) ||
      (opts.mode === 'managed' && !preExistingAgents && !fs.existsSync(agentsPath))
    : opts.mode === 'managed' && !preExistingAgents;

  const preExistingTrackedKitFiles = new Set();
  if (hasExistingState && Array.isArray(existingState.preExistingTrackedKitFiles)) {
    for (const p of existingState.preExistingTrackedKitFiles) {
      if (p) preExistingTrackedKitFiles.add(normalizePathSlashes(p));
    }
  } else {
    const trackedKitRaw = tryGitRaw(targetDir, ['ls-files', '-z', '--', ...KIT_HOST_SUBDIRS]);
    if (trackedKitRaw.ok && trackedKitRaw.out) {
      for (const p of trackedKitRaw.out.split('\0')) {
        if (p) preExistingTrackedKitFiles.add(normalizePathSlashes(p));
      }
    }
  }
  const preExistingUntrackedKitDirFiles = new Set();
  if (hasExistingState && Array.isArray(existingState.preExistingUntrackedKitDirFiles)) {
    for (const p of existingState.preExistingUntrackedKitDirFiles) {
      if (p) preExistingUntrackedKitDirFiles.add(normalizePathSlashes(p));
    }
  } else {
    for (const subDir of KIT_HOST_SUBDIRS) {
      for (const rel of collectFilesInSubdir(targetDir, subDir)) {
        if (!preExistingTrackedKitFiles.has(rel)) {
          preExistingUntrackedKitDirFiles.add(rel);
        }
      }
    }
  }
  const protectedKitDirFiles = new Set([...preExistingTrackedKitFiles, ...preExistingUntrackedKitDirFiles]);
  const preExistingSpecsProject = fs.existsSync(path.join(targetDir, 'specs', 'project.md'));

  if (
    opts.mode === 'managed' &&
    preExistingAgents &&
    !createdAgentsMd &&
    fs.existsSync(agentsPath) &&
    !fs.existsSync(backupAgentsPath)
  ) {
    const currentAgentsContent = fs.readFileSync(agentsPath, 'utf8');
    if (!hasAgentsKitMarkers(currentAgentsContent)) {
      fs.mkdirSync(path.dirname(backupAgentsPath), { recursive: true });
      fs.copyFileSync(agentsPath, backupAgentsPath);
    }
  }

  if (opts.mode === 'stealth' && hasExistingState) {
    const hadBackupBeforeRestore = fs.existsSync(backupAgentsPath);
    const hadCreatedBeforeRestore = createdAgentsMd;
    if (hadBackupBeforeRestore) {
      fs.copyFileSync(backupAgentsPath, agentsPath);
    } else if (createdAgentsMd && fs.existsSync(agentsPath)) {
      const stripped = stripAgentsBlocks(fs.readFileSync(agentsPath, 'utf8'), {
        stripProjectRules: true,
      });
      if (!stripped && !trackedAgents && !preExistingAgents) {
        fs.rmSync(agentsPath, { force: true });
        createdAgentsMd = false;
      } else {
        fs.writeFileSync(agentsPath, stripped, 'utf8');
      }
    }
    if (isGitRepoRoot(targetDir)) {
      unstageKitFiles(targetDir, preExistingTrackedKitFiles, {
        createdAgentsMd: hadCreatedBeforeRestore,
        hasAgentsBackup: hadBackupBeforeRestore,
        wasUserTrackedAgents: trackedAgents,
      });
    }
  }

  const trackedClaude =
    hasExistingState && typeof existingState.trackedClaude === 'boolean'
      ? existingState.trackedClaude
      : isPathInHead(targetDir, CLAU_RULE_FILE);
  const preExistingClaude =
    hasExistingState && typeof existingState.preExistingClaude === 'boolean'
      ? existingState.preExistingClaude
      : fs.existsSync(path.join(targetDir, CLAU_RULE_FILE));
  let createdClaudeMd = hasExistingState
    ? Boolean(existingState.createdClaudeMd) ||
      (opts.mode === 'managed' && opts.agents.includes('claudecode') && !preExistingClaude && !fs.existsSync(path.join(targetDir, CLAU_RULE_FILE)))
    : opts.mode === 'managed' && opts.agents.includes('claudecode') && !preExistingClaude;

  const claudeRulePath = path.join(targetDir, CLAU_RULE_FILE);
  const backupClaudePath = path.join(targetDir, '.dev-coach', 'backups', `${CLAU_RULE_FILE}.orig`);
  if (
    opts.mode === 'managed' &&
    opts.agents.includes('claudecode') &&
    preExistingClaude &&
    !createdClaudeMd &&
    fs.existsSync(claudeRulePath) &&
    !fs.existsSync(backupClaudePath)
  ) {
    const currentClaudeContent = fs.readFileSync(claudeRulePath, 'utf8');
    if (!hasAgentsKitMarkers(currentClaudeContent)) {
      fs.mkdirSync(path.dirname(backupClaudePath), { recursive: true });
      fs.copyFileSync(claudeRulePath, backupClaudePath);
    }
  }
  if (opts.mode === 'stealth' && hasExistingState) {
    if (fs.existsSync(backupClaudePath)) {
      fs.copyFileSync(backupClaudePath, claudeRulePath);
    } else if (createdClaudeMd && fs.existsSync(claudeRulePath)) {
      const strippedClaude = stripAgentsBlocks(fs.readFileSync(claudeRulePath, 'utf8'), {
        stripProjectRules: true,
      });
      if (!strippedClaude && !trackedClaude && !preExistingClaude) {
        fs.rmSync(claudeRulePath, { force: true });
        createdClaudeMd = false;
      } else {
        fs.writeFileSync(claudeRulePath, strippedClaude, 'utf8');
      }
    }
  }

  // 3. Deploy kit via bootstrap.mjs
  const bootstrapMod = await import(pathToFileURL(bootstrapPath).href);
  const deployResult = await bootstrapMod.deployKit({
    target: targetDir,
    agents: opts.agents,
    projectName: src.repoName,
    mode: opts.mode,
    noHub: opts.noHub,
    skipDoctor: true,
    quiet: true,
    protectedPaths: protectedKitDirFiles,
  });

  const createdFilesSet = new Set([
    ...(hasExistingState && Array.isArray(existingState.createdFiles)
      ? existingState.createdFiles.map(normalizePathSlashes)
      : []),
    ...(deployResult.createdFiles || []).map(normalizePathSlashes),
  ]);
  if (opts.mode === 'stealth' && !createdAgentsMd) {
    createdFilesSet.delete('AGENTS.md');
  }
  if (opts.mode === 'stealth' && !createdClaudeMd) {
    createdFilesSet.delete(CLAU_RULE_FILE);
  }

  // Always ensure .dev-coach/AGENTS.dev-coach.md exists (supports seamless mode switching)
  const devCoachAgentsPath = path.join(targetDir, '.dev-coach', 'AGENTS.dev-coach.md');
  if (!fs.existsSync(devCoachAgentsPath)) {
    const { devEntry, qaEntry } = bootstrapMod.readEntryTemplates();
    fs.mkdirSync(path.dirname(devCoachAgentsPath), { recursive: true });
    fs.writeFileSync(devCoachAgentsPath, bootstrapMod.buildAgentsDevCoachContent(devEntry, qaEntry), 'utf8');
    createdFilesSet.add('.dev-coach/AGENTS.dev-coach.md');
  }

  // 4. Analyze target & run safe baseline probe
  const analysis = inspectDirectory(
    targetDir,
    opts.source,
    src.sourceType,
    src.repoName,
    direction
  );
  const baselineProbe = await runBaselineProbe(targetDir, analysis, opts.skipProbe);

  // 5. Generate spec-check.mjs compatible specs/
  const specsSlug = deriveAsciiSlug(direction, src.repoName);
  if (!protectedKitDirFiles.has('specs/project.md') && !preExistingSpecsProject) {
    const projectSpecContent = [
      `# 项目总览（Project Spec）`,
      '',
      `- **项目名称**：${analysis.repoName}`,
      `- **一句话目标**：${analysis.purpose}`,
      `- **项目技术栈（沿用现有）**：${analysis.techStack.join(' + ')}`,
      `- **启动 / 运行命令**：${analysis.commands.dev || '（待接续梳理补充）'}`,
      `- **验证 / 测试命令**：${analysis.commands.test || '（待补充自动化测试命令）'}`,
      '',
      '## 全局约定',
      '',
      '- 所有功能需求与变更均通过 `specs/active/<feature-slug>/` 按“需求（brief.md）→ 原型（prototype.md）→ 架构（architecture.md）→ 里程碑（milestone.md）”顺序确认后再编码。',
      '- 已上线并验收通过的能力真相统一沉淀在 `specs/current/`。',
      '- 每完成一个可验证小切片，自动通过 `.dev-coach/scripts/checkpoint.mjs` 记录人类可读检查点。',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(targetDir, 'specs', 'project.md'), projectSpecContent, 'utf8');
    createdFilesSet.add('specs/project.md');
  }

  const legacyDocsInfo = analysis.legacyDocs || {
    count: 0,
    totalDiscovered: 0,
    omittedCount: 0,
    truncated: false,
    verifiedCount: 0,
    partialCount: 0,
    staleCount: 0,
    totalDeadPaths: 0,
    totalStaleCommands: 0,
    docs: [],
    truthSources: [],
  };

  const legacyTruncNote = legacyDocsInfo.truncated
    ? `（共发现 ${legacyDocsInfo.totalDiscovered} 份，受单次上限限制省略 ${legacyDocsInfo.omittedCount} 份）`
    : '';

  const baselineContent = [
    `# 原版基线现状（${analysis.repoName}）`,
    '',
    `- **原始快照标签**：\`${SNAPSHOT_TAG}\` (\`${snapshotCommit}\`)`,
    `- **接续工作分支**：\`${workingBranch}\``,
    `- **原主干分支**：${originalBranch || '无'}`,
    `- **核心用途**：${analysis.purpose}`,
    `- **识别技术栈**：${analysis.techStack.join('、')}`,
    `- **基线试跑状态**：${baselineProbe.status}（${baselineProbe.reason}）`,
    '',
    '## 环境缺口',
    ...(analysis.envGaps.length > 0 ? analysis.envGaps.map((g) => `- ${g}`) : ['- 无阻断性缺口']),
    '',
    '## 原项目已有问题',
    ...(analysis.existingIssues.length > 0
      ? analysis.existingIssues.map((i) => `- ${i}`)
      : ['- 暂无明显历史阻断问题']),
    '',
    '## 存量原始文档与准文档真相源盘点',
    `- 原有 Markdown 文档：${legacyDocsInfo.count} 份${legacyTruncNote}（已核实 ${legacyDocsInfo.verifiedCount} / 部分过时 ${legacyDocsInfo.partialCount} / 严重过时 ${legacyDocsInfo.staleCount}）`,
    `- 准文档真相源：${legacyDocsInfo.truthSources.length} 个`,
    ...(analysis.gitHistory && analysis.gitHistory.available && analysis.gitHistory.recentCommits.length > 0
      ? [
          '',
          '## Git 历史脉络与关键设计动机',
          `- 累计提交：${analysis.gitHistory.commitCount} 次${analysis.gitHistory.isShallow ? '（浅克隆采样）' : ''}`,
          ...analysis.gitHistory.recentCommits
            .slice(0, 5)
            .map((c) => `- \`${c.hash}\` (${c.date}) ${c.subject}`),
          ...(analysis.gitHistory.moduleMotives || [])
            .slice(0, 5)
            .map((m) => `- 模块 \`${m.path}\`（近 ${m.commits} 次提交）：${m.recentReasons?.[0]?.subject || ''}`),
        ]
      : []),
    '',
  ].join('\n');
  writeSpecFileIfAllowed(
    targetDir,
    'specs/current/baseline.md',
    baselineContent,
    protectedKitDirFiles,
    createdFilesSet
  );

  if (legacyDocsInfo.count > 0 || legacyDocsInfo.truthSources.length > 0) {
    const docRows =
      legacyDocsInfo.docs.length > 0
        ? legacyDocsInfo.docs.map(
            (d) =>
              `| \`${d.relPath}\` | ${d.trustLevel} | ${d.deadPaths.length} | ${d.staleCommands.length} | \`${d.suggestedTarget}\` |`
          )
        : ['| （暂无 Markdown 文档） | - | 0 | 0 | - |'];
    const truthRows =
      legacyDocsInfo.truthSources.length > 0
        ? legacyDocsInfo.truthSources.map((t) => `- \`${t.relPath}\`（\`${t.kind}\`）— ${t.summary}`)
        : ['- （未检测到额外准文档真相源）'];
    const conflictNotes = [];
    for (const d of legacyDocsInfo.docs) {
      if (d.deadPaths.length > 0 || d.staleCommands.length > 0) {
        const parts = [];
        if (d.deadPaths.length > 0) parts.push(`失效路径: ${d.deadPaths.slice(0, 5).join(', ')}`);
        if (d.staleCommands.length > 0) {
          parts.push(`失效命令: ${d.staleCommands.slice(0, 5).map((c) => c.command).join(', ')}`);
        }
        conflictNotes.push(`- \`${d.relPath}\`: ${parts.join('；')}`);
      }
    }

    const truncWarningLines = legacyDocsInfo.truncated
      ? [
          `> ⚠️ **扫描截断提示**：共发现 ${legacyDocsInfo.totalDiscovered} 份存量 Markdown 文档，受单次上限限制仅收录前 ${legacyDocsInfo.count} 份，尚有 ${legacyDocsInfo.omittedCount} 份未列入下表，请结合对应子目录补充核查。`,
          '',
        ]
      : [];

    const legacyIndexContent = [
      `# 存量文档核真对照表（${analysis.repoName}）`,
      '',
      '> 本文件记录接管时对原项目文档与准文档真相源的客观盘点。**原项目文档保持只读不改**；实际开发时请运行 `/dc-tongbu`（或 `/dc-sync`）对照真实代码将已核实事实按模块拆分为 3~8 份 `specs/current/<模块>.md`。',
      '',
      ...truncWarningLines,
      '## 原有 Markdown 文档盘点',
      '',
      '| 原文档路径 | 初筛评级 | 失效路径数 | 失效命令数 | 建议转化去向 |',
      '| :--- | :--- | :---: | :---: | :--- |',
      ...docRows,
      '',
      '## 准文档真相源（OpenAPI / Schema / 环境 / 运行清单）',
      '',
      ...truthRows,
      '',
      '## 待核真差异点（代码 > 旧文档）',
      '',
      ...(conflictNotes.length > 0 ? conflictNotes : ['- 初筛未检测到明显死路径或失效命令，仍建议结合源码核真后按模块沉淀。']),
      '',
    ].join('\n');

    writeSpecFileIfAllowed(
      targetDir,
      'specs/current/legacy-docs-index.md',
      legacyIndexContent,
      protectedKitDirFiles,
      createdFilesSet
    );
  }

  const briefContent = [
    `# 接续开发提案（${analysis.repoName}）`,
    '',
    '- 状态: 待确认',
    `- 目标分支: \`${workingBranch}\``,
    `- 原始快照: \`${SNAPSHOT_TAG}\``,
    '',
    '## 接续方向',
    direction || '补齐基础环境与核心测试保护，在原版稳定基线上稳步推进新需求。',
    '',
    '## 原项目现状摘要',
    `- 技术栈：${analysis.techStack.join('、')}`,
    `- 基线探测：${baselineProbe.status}（${baselineProbe.reason}）`,
    '',
    '## 验收标准',
    '- [ ] 保持原版已有功能不受破坏',
    '- [ ] 明确区分原项目已有问题与本次接续改动',
    '',
  ].join('\n');

  const prototypeContent = [
    `# 原型设计（${analysis.repoName}）`,
    '',
    '- 项目类型: 非界面类',
    '- 状态: 待确认',
    `- 目标分支: \`${workingBranch}\``,
    '',
    '## 流程与交互原型',
    `- 基于原版基线（${analysis.techStack.join(' + ')}）围绕“${direction || '补齐基础环境与核心测试保护，稳步推进增量需求'}”输出输入/输出与流程说明。`,
    '- 仅当本次变更涉及前端页面或交互改造时，才更新为“界面类”并补充可预览的 `prototype.html`；纯改库/数据入库/内部重构可在 `brief.md` 标 `原型需求: 免原型` 跳过原型阶段。',
    '',
  ].join('\n');

  const architectureContent = [
    `# 架构方案（${specsSlug}）`,
    '',
    '- 状态: 待确认',
    `- 沿用现有技术栈: ${analysis.techStack.join(' + ')}`,
    '',
    '## 系统模块分工',
    '- 沿用原项目已有模块划分，将接续改动与原版遗留问题明确隔离。',
    '',
    '## 数据流转与边界保护',
    `- 所有改动限定在独立分支 \`${workingBranch}\` 与本里程碑确认范围内，避免越界改动无关核心模块。`,
    '',
  ].join('\n');

  const milestoneContent = [
    `# 里程碑方案 M1（${specsSlug}）`,
    '',
    '- 状态: 待确认',
    '- 里程碑编号: M1',
    `- 所属功能: ${specsSlug}`,
    '',
    '## 本里程碑解决的需求',
    `- 覆盖需求范围：${direction || '补齐基础环境与核心测试保护，在原版稳定基线上推进接续目标'}`,
    '- 里程碑级验收标准：',
    '  1. 原版已有功能保持不受破坏，新增改动与原项目已有问题清晰区分；',
    '  2. 按顺序完成切片任务与真实测试验证，并保存可回退检查点。',
    '',
    '## 本里程碑开启的开发任务',
    '| 任务ID | 任务内容 | 涉及文件 | 依赖前置 | 并行波次 |',
    '| :--- | :--- | :--- | :--- | :--- |',
    `| T1 | 补齐本地运行环境与原版基线验证${analysis.envGaps.length > 0 ? `（解决：${analysis.envGaps[0]}）` : ''} | 按接续范围待定 | 无 | Wave 1 |`,
    `| T2 | ${direction ? direction : '实现既定接续目标并补充回归测试'} | 按接续范围待定 | T1 | Wave 2 |`,
    '',
  ].join('\n');

  const planContent = [
    `# 接续实施计划（${specsSlug}）`,
    '',
    '## 沿用现有技术栈',
    `- ${analysis.techStack.join(' + ')}`,
    '',
    '## 影响范围（爆炸半径控制）',
    '- **预计新增/修改的文件**：',
    '  - `按接续范围待定`',
    '- **明确不触碰的既有文件/模块**：',
    '  - `按接续范围待定`',
    `- 接续约束：基于独立分支 \`${workingBranch}\` 增量推进，优先补齐环境缺口与基线验证。`,
    '',
    '## 切片任务清单',
    `- [ ] 切片 1: 补齐本地运行环境与原版基线验证${analysis.envGaps.length > 0 ? `（解决：${analysis.envGaps[0]}）` : ''}`,
    `- [ ] 切片 2: ${direction ? direction : '实现既定接续目标并补充回归测试'}`,
    '',
  ].join('\n');

  const changesContent = [
    `# 变更记录（${specsSlug}）`,
    '',
    '## 新增',
    `- 接续开发规格提案与交底基线文档（待确认后开始源码修改）`,
    '',
    '## 修改',
    '- 暂未修改业务源码',
    '',
    '## 移除',
    '- 无',
    '',
  ].join('\n');

  writeSpecFileIfAllowed(
    targetDir,
    `specs/active/${specsSlug}/brief.md`,
    briefContent,
    protectedKitDirFiles,
    createdFilesSet
  );
  writeSpecFileIfAllowed(
    targetDir,
    `specs/active/${specsSlug}/prototype.md`,
    prototypeContent,
    protectedKitDirFiles,
    createdFilesSet
  );
  writeSpecFileIfAllowed(
    targetDir,
    `specs/active/${specsSlug}/architecture.md`,
    architectureContent,
    protectedKitDirFiles,
    createdFilesSet
  );
  writeSpecFileIfAllowed(
    targetDir,
    `specs/active/${specsSlug}/milestone.md`,
    milestoneContent,
    protectedKitDirFiles,
    createdFilesSet
  );
  writeSpecFileIfAllowed(
    targetDir,
    `specs/active/${specsSlug}/plan.md`,
    planContent,
    protectedKitDirFiles,
    createdFilesSet
  );
  writeSpecFileIfAllowed(
    targetDir,
    `specs/active/${specsSlug}/changes.md`,
    changesContent,
    protectedKitDirFiles,
    createdFilesSet
  );

  // 6. Generate plain-Chinese 《接盘交底报告》
  const reportRelPath = '.dev-coach/reports/takeover-report.md';
  const reportContent = buildTakeoverReportContent({
    analysis,
    direction,
    mode: opts.mode,
    snapshotTag: SNAPSHOT_TAG,
    snapshotCommit,
    originalBranch,
    workingBranch,
    trackedAgents,
    preExistingDirtyFiles,
    baselineProbe,
    specsSlug,
  });
  const reportFullPath = path.join(targetDir, reportRelPath);
  fs.mkdirSync(path.dirname(reportFullPath), { recursive: true });
  fs.writeFileSync(reportFullPath, reportContent, 'utf8');
  createdFilesSet.add(reportRelPath);

  // 7. Stealth exclude block & state file
  if (opts.mode === 'stealth') {
    upsertStealthExclude(targetDir);
  } else {
    cleanStealthExclude(targetDir);
  }

  createdFilesSet.add('.dev-coach/continue-state.json');
  const continueState = {
    version: '1.0.0',
    source: opts.source,
    sourceType: src.sourceType,
    repoName: src.repoName,
    mode: opts.mode,
    agents: opts.agents,
    direction,
    snapshotTag: SNAPSHOT_TAG,
    snapshotCommit,
    originalBranch,
    workingBranch,
    initializedGit,
    initializedFromZeroCommits,
    trackedAgents,
    preExistingAgents,
    createdAgentsMd,
    trackedClaude,
    preExistingClaude,
    createdClaudeMd,
    preExistingTrackedKitFiles: [...preExistingTrackedKitFiles].sort(),
    preExistingUntrackedKitDirFiles: [...preExistingUntrackedKitDirFiles].sort(),
    preExistingDirtyFiles,
    createdFiles: [...createdFilesSet].sort(),
    specsSlug,
    reportPath: reportRelPath,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(targetDir, '.dev-coach', 'continue-state.json'),
    JSON.stringify(continueState, null, 2) + '\n',
    'utf8'
  );

  // 8. Verify git status cleanliness
  const dirtyAfter = parseStatusPorcelain(targetDir);
  const gitStatusClean = dirtyAfter.length === 0;
  const preExistingDirtySet = new Set(preExistingDirtyFiles);
  const kitDirtyEntries = dirtyAfter.filter((entry) => {
    if (preExistingDirtySet.has(entry.path) && !createdFilesSet.has(entry.path)) {
      return false;
    }
    return (
      createdFilesSet.has(entry.path) ||
      entry.path.startsWith('.dev-coach/') ||
      entry.path.startsWith('.dev-coach-tmp/') ||
      (entry.path === 'AGENTS.md' && opts.mode === 'stealth')
    );
  });
  const kitStatusClean = kitDirtyEntries.length === 0;

  let hubRegRes = null;
  if (!opts.noHub) {
    hubRegRes = tryRegisterProject(targetDir, {
      name: src.repoName,
      mode: opts.mode,
      adapters: opts.agents,
    });
  }

  return {
    ok: true,
    targetDir,
    mode: opts.mode,
    snapshotTag: SNAPSHOT_TAG,
    snapshotCommit,
    originalBranch,
    workingBranch,
    trackedAgentsPreserved: trackedAgents,
    gitStatusClean,
    kitStatusClean,
    hubRegistered: Boolean(hubRegRes && hubRegRes.ok),
    projectId: (hubRegRes && hubRegRes.projectId) || null,
    reportPath: reportRelPath,
    specsDir: 'specs',
    specsSlug,
    baselineProbe,
  };
}

function readEntryRulesFallback(targetDir) {
  let devEntry = null;
  let qaEntry = null;

  const tryFillFromMarkedFile = (filePath) => {
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!devEntry) devEntry = extractMarkerBlock(raw, DEV_START_MARKER, DEV_END_MARKER);
    if (!qaEntry) qaEntry = extractMarkerBlock(raw, QA_START_MARKER, QA_END_MARKER);
  };

  tryFillFromMarkedFile(path.join(targetDir, '.dev-coach', 'AGENTS.dev-coach.md'));
  if (!devEntry || !qaEntry) {
    tryFillFromMarkedFile(path.join(targetDir, 'AGENTS.md'));
  }
  if (!devEntry) {
    const kitDevPath = path.join(KIT_ROOT_CANDIDATE, 'kit', 'rules', 'agents-entry.md');
    if (fs.existsSync(kitDevPath)) {
      devEntry = fs.readFileSync(kitDevPath, 'utf8');
    }
  }
  if (!qaEntry) {
    const kitQaPath = path.join(KIT_ROOT_CANDIDATE, 'qa-kit', 'rules', 'qa-agents-entry.md');
    if (fs.existsSync(kitQaPath)) {
      qaEntry = fs.readFileSync(kitQaPath, 'utf8');
    }
  }
  if (devEntry || qaEntry) {
    return {
      devEntry: devEntry || '',
      qaEntry: qaEntry || '',
    };
  }
  throw new Error('缺少 .dev-coach/AGENTS.dev-coach.md，无法恢复或注入守则区块');
}

function hasCursorKitHooks(hooksPath) {
  if (!hooksPath || !fs.existsSync(hooksPath)) return false;
  const parsed = readJsonFileSafe(hooksPath);
  if (!parsed || typeof parsed.hooks !== 'object' || !parsed.hooks || Array.isArray(parsed.hooks)) {
    return false;
  }
  for (const entries of Object.values(parsed.hooks)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry && typeof entry.command === 'string' && entry.command.includes('steward.mjs')) {
        return true;
      }
    }
  }
  return false;
}

function hasClaudeKitHooks(settingsPath) {
  if (!settingsPath || !fs.existsSync(settingsPath)) return false;
  const parsed = readJsonFileSafe(settingsPath);
  if (!parsed || typeof parsed.hooks !== 'object' || !parsed.hooks || Array.isArray(parsed.hooks)) {
    return false;
  }
  for (const entries of Object.values(parsed.hooks)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      if (typeof entry.command === 'string' && entry.command.includes('steward.mjs')) {
        return true;
      }
      if (Array.isArray(entry.hooks)) {
        for (const sub of entry.hooks) {
          if (sub && typeof sub.command === 'string' && sub.command.includes('steward.mjs')) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function stripCursorKitHooks(targetDir, { preExistingTrackedSet, preExistingUntrackedSet } = {}) {
  const rel = '.cursor/hooks.json';
  const hooksPath = path.join(targetDir, rel);
  if (!fs.existsSync(hooksPath)) return false;
  const parsed = readJsonFileSafe(hooksPath);
  if (!parsed || typeof parsed.hooks !== 'object' || !parsed.hooks || Array.isArray(parsed.hooks)) {
    return false;
  }
  let changed = false;
  const nextHooks = {};
  for (const [ev, entries] of Object.entries(parsed.hooks)) {
    if (!Array.isArray(entries)) {
      nextHooks[ev] = entries;
      continue;
    }
    const filtered = entries.filter((entry) => {
      const isKit = Boolean(entry && typeof entry.command === 'string' && entry.command.includes('steward.mjs'));
      if (isKit) changed = true;
      return !isKit;
    });
    if (filtered.length > 0) {
      nextHooks[ev] = filtered;
    }
  }
  if (!changed) return false;
  const extraKeys = Object.keys(parsed).filter((k) => k !== 'version' && k !== 'hooks');
  const isProtected = Boolean(
    (preExistingTrackedSet && preExistingTrackedSet.has(rel)) ||
      (preExistingUntrackedSet && preExistingUntrackedSet.has(rel))
  );
  if (Object.keys(nextHooks).length === 0 && extraKeys.length === 0 && !isProtected) {
    fs.rmSync(hooksPath, { force: true });
    return true;
  }
  const nextObj = { ...parsed, hooks: nextHooks };
  fs.writeFileSync(hooksPath, JSON.stringify(nextObj, null, 2) + '\n', 'utf8');
  return true;
}

function stripClaudeKitHooks(targetDir, { preExistingTrackedSet, preExistingUntrackedSet } = {}) {
  let anyChanged = false;
  for (const fileName of ['settings.local.json', 'settings.json']) {
    const rel = `.${CLAU_WORD}/${fileName}`;
    const fullPath = path.join(targetDir, rel);
    if (!fs.existsSync(fullPath)) continue;
    const parsed = readJsonFileSafe(fullPath);
    if (!parsed || typeof parsed.hooks !== 'object' || !parsed.hooks || Array.isArray(parsed.hooks)) {
      continue;
    }
    let changed = false;
    const nextHooks = {};
    for (const [stage, entries] of Object.entries(parsed.hooks)) {
      if (!Array.isArray(entries)) {
        nextHooks[stage] = entries;
        continue;
      }
      const filtered = [];
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') {
          filtered.push(entry);
          continue;
        }
        if (typeof entry.command === 'string' && entry.command.includes('steward.mjs')) {
          changed = true;
          continue;
        }
        if (Array.isArray(entry.hooks)) {
          const subFiltered = entry.hooks.filter((h) => {
            const isKit = Boolean(h && typeof h.command === 'string' && h.command.includes('steward.mjs'));
            if (isKit) changed = true;
            return !isKit;
          });
          if (subFiltered.length > 0) {
            filtered.push({ ...entry, hooks: subFiltered });
          }
        } else {
          filtered.push(entry);
        }
      }
      if (filtered.length > 0) {
        nextHooks[stage] = filtered;
      }
    }
    if (!changed) continue;
    anyChanged = true;
    const extraKeys = Object.keys(parsed).filter((k) => k !== 'hooks');
    const isProtected = Boolean(
      (preExistingTrackedSet && preExistingTrackedSet.has(rel)) ||
        (preExistingUntrackedSet && preExistingUntrackedSet.has(rel))
    );
    if (Object.keys(nextHooks).length === 0 && extraKeys.length === 0 && !isProtected) {
      fs.rmSync(fullPath, { force: true });
    } else {
      const nextObj = { ...parsed, hooks: nextHooks };
      fs.writeFileSync(fullPath, JSON.stringify(nextObj, null, 2) + '\n', 'utf8');
    }
  }
  return anyChanged;
}

function getPreCommitHookPath(targetDir) {
  const res = tryGit(targetDir, ['rev-parse', '--git-path', 'hooks/pre-commit']);
  if (!res.ok || !res.out || !res.out.trim()) {
    const fallback = path.join(targetDir, '.git', 'hooks', 'pre-commit');
    return fs.existsSync(fallback) ? fallback : null;
  }
  const raw = res.out.trim();
  return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(targetDir, raw);
}

function hasPreCommitKitMarkers(content) {
  if (!content || typeof content !== 'string') return false;
  return content.includes(PRE_COMMIT_START_MARKER) || content.includes(PRE_COMMIT_END_MARKER);
}

function stripPreCommitHookBlock(targetDir) {
  const hookPath = getPreCommitHookPath(targetDir);
  if (!hookPath || !fs.existsSync(hookPath)) return false;
  let raw = '';
  try {
    raw = fs.readFileSync(hookPath, 'utf8');
  } catch {
    return false;
  }
  if (!hasPreCommitKitMarkers(raw)) return false;

  let out = raw.replace(/\r\n/g, '\n');
  while (true) {
    const startIdx = out.indexOf(PRE_COMMIT_START_MARKER);
    if (startIdx === -1) break;
    const endIdx = out.indexOf(PRE_COMMIT_END_MARKER, startIdx + PRE_COMMIT_START_MARKER.length);
    if (endIdx === -1) break;
    const before = out.slice(0, startIdx).replace(/\n+$/, '');
    const after = out.slice(endIdx + PRE_COMMIT_END_MARKER.length).replace(/^\n+/, '');
    if (before && after) {
      out = `${before}\n\n${after}`;
    } else if (before) {
      out = before;
    } else {
      out = after;
    }
  }
  if (hasPreCommitKitMarkers(out)) {
    out = out
      .split('\n')
      .filter((line) => line.trim() !== PRE_COMMIT_START_MARKER && line.trim() !== PRE_COMMIT_END_MARKER)
      .join('\n');
  }
  const meaningfulLines = out
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^#!/.test(line));

  try {
    if (meaningfulLines.length === 0) {
      fs.rmSync(hookPath, { force: true });
    } else {
      const clean = out.replace(/\n+$/, '') + '\n';
      fs.writeFileSync(hookPath, clean, 'utf8');
      try {
        fs.chmodSync(hookPath, 0o755);
      } catch {
        // ignore chmod failures on filesystems that reject it
      }
    }
  } catch (err) {
    if (isReadonlyGitError(err)) {
      const wrapped = new Error(
        `检测到 .git/ 只读权限受限，无法清理 .git/hooks/pre-commit（${err.message}）。请改用 -s danger-full-access 或宿主 Git 执行脱壳清理。`
      );
      wrapped.sandboxReadonlyGit = true;
      wrapped.guidance = buildReadonlyGitGuidance('清理 .git/hooks/pre-commit');
      throw wrapped;
    }
    throw err;
  }
  return true;
}

function unstageKitFiles(targetDir, preExistingTrackedSet, agentsContext = {}) {
  const cachedRes = tryGitRaw(targetDir, ['diff', '--cached', '--name-only', '-z']);
  if (!cachedRes.ok || !cachedRes.out) return;
  const staged = cachedRes.out.split('\0').filter(Boolean).map(normalizePathSlashes);
  const {
    createdAgentsMd = false,
    hasAgentsBackup = false,
    wasUserTrackedAgents = isPathInHead(targetDir, 'AGENTS.md'),
    hasKitMarkersInAgents = false,
    createdClaudeMd = false,
    hasClaudeBackup = false,
    wasUserTrackedClaude = isPathInHead(targetDir, CLAU_RULE_FILE),
    hasKitMarkersInClaude = false,
    createdGeminiMd = false,
    hasGeminiBackup = false,
    wasUserTrackedGemini = isPathInHead(targetDir, 'GEMINI.md'),
    hasKitMarkersInGemini = false,
  } = agentsContext;

  const checkRuleUnstage = (rel, createdFlag, hasBackup, wasTracked, hasMarkers) => {
    if (!staged.includes(rel)) return false;
    const stagedContent = getStagedFileContent(targetDir, rel);
    const diskPath = path.join(targetDir, rel);
    const diskContent = fs.existsSync(diskPath) ? fs.readFileSync(diskPath, 'utf8') : null;
    return (
      createdFlag ||
      hasBackup ||
      !wasTracked ||
      hasMarkers ||
      hasAgentsKitMarkers(stagedContent) ||
      hasAgentsKitMarkers(diskContent)
    );
  };

  const shouldUnstageAgents = checkRuleUnstage(
    'AGENTS.md',
    createdAgentsMd,
    hasAgentsBackup,
    wasUserTrackedAgents,
    hasKitMarkersInAgents
  );
  const shouldUnstageClaude = checkRuleUnstage(
    CLAU_RULE_FILE,
    createdClaudeMd,
    hasClaudeBackup,
    wasUserTrackedClaude,
    hasKitMarkersInClaude
  );
  const shouldUnstageClaudeLocal = checkRuleUnstage(
    CLAU_LOCAL_RULE_FILE,
    false,
    fs.existsSync(path.join(targetDir, '.dev-coach', 'backups', `${CLAU_LOCAL_RULE_FILE}.orig`)),
    isPathInHead(targetDir, CLAU_LOCAL_RULE_FILE),
    false
  );
  const shouldUnstageGemini = checkRuleUnstage(
    'GEMINI.md',
    createdGeminiMd,
    hasGeminiBackup,
    wasUserTrackedGemini,
    hasKitMarkersInGemini
  );

  const toUnstage = staged.filter((p) => {
    if (preExistingTrackedSet.has(p)) return false;
    if (p === 'AGENTS.md') return shouldUnstageAgents;
    if (p === CLAU_RULE_FILE) return shouldUnstageClaude;
    if (p === CLAU_LOCAL_RULE_FILE) return shouldUnstageClaudeLocal;
    if (p === 'GEMINI.md') return shouldUnstageGemini;
    return (
      p.startsWith('.dev-coach/') ||
      p.startsWith('.dev-coach-tmp/') ||
      p.startsWith('.cursor/') ||
      p.startsWith('.codex/') ||
      p.startsWith('.agents/') ||
      p.startsWith('.agent/') ||
      p.startsWith('.antigravity/') ||
      p.startsWith('.workbuddy/') ||
      p.startsWith('.deepseek/') ||
      p.startsWith('.hermes/') ||
      p.startsWith(`.${CLAU_WORD}/`) ||
      p.startsWith('specs/') ||
      p.startsWith('qa/')
    );
  });
  if (toUnstage.length > 0) {
    if (hasHeadCommit(targetDir)) {
      tryGit(targetDir, ['reset', 'HEAD', '--', ...toUnstage]);
    } else {
      tryGit(targetDir, ['rm', '--cached', '-f', '-r', '--ignore-unmatch', '--', ...toUnstage]);
    }
  }
}

function computeStealthKitStatusClean(
  targetDir,
  continueState,
  agentsPath,
  { deletedAgentsInStealth = false, nextCreatedAgentsMd = false } = {}
) {
  const createdSet = new Set(
    (continueState && Array.isArray(continueState.createdFiles) ? continueState.createdFiles : []).map(
      normalizePathSlashes
    )
  );
  const preExistingDirtySet = new Set(
    (continueState && Array.isArray(continueState.preExistingDirtyFiles)
      ? continueState.preExistingDirtyFiles
      : []
    ).map(normalizePathSlashes)
  );
  const dirty = parseStatusPorcelain(targetDir);
  return !dirty.some((d) => {
    if (d.path === 'AGENTS.md') {
      const diskDirtyMarkers =
        fs.existsSync(agentsPath) && hasAgentsKitMarkers(fs.readFileSync(agentsPath, 'utf8'));
      const stagedDirtyMarkers = hasAgentsKitMarkers(getStagedFileContent(targetDir, 'AGENTS.md'));
      return (
        diskDirtyMarkers ||
        stagedDirtyMarkers ||
        deletedAgentsInStealth ||
        nextCreatedAgentsMd ||
        (d.status !== '??' && !preExistingDirtySet.has('AGENTS.md'))
      );
    }
    if (d.path === CLAU_RULE_FILE || d.path === CLAU_LOCAL_RULE_FILE) {
      const ruleFull = path.join(targetDir, d.path);
      const diskDirtyMarkers =
        fs.existsSync(ruleFull) && hasAgentsKitMarkers(fs.readFileSync(ruleFull, 'utf8'));
      const stagedDirtyMarkers = hasAgentsKitMarkers(getStagedFileContent(targetDir, d.path));
      return diskDirtyMarkers || stagedDirtyMarkers;
    }
    if (preExistingDirtySet.has(d.path) && !createdSet.has(d.path)) {
      return false;
    }
    return (
      createdSet.has(d.path) ||
      d.path.startsWith('.dev-coach/') ||
      d.path.startsWith('.dev-coach-tmp/')
    );
  });
}

function collectHeadRuntimeKitPaths(targetDir) {
  const paths = new Set();
  if (!hasHeadCommit(targetDir)) return paths;
  const headRuntimeRes = tryGitRaw(targetDir, [
    'ls-tree',
    '-r',
    '--name-only',
    '-z',
    'HEAD',
    '--',
    '.dev-coach',
    '.dev-coach-tmp',
  ]);
  if (headRuntimeRes.ok && headRuntimeRes.out) {
    for (const p of headRuntimeRes.out.split('\0')) {
      if (p) paths.add(normalizePathSlashes(p));
    }
  }
  return paths;
}

function shouldUpdateHeadRuleFile(targetDir, relPath, shouldCheck) {
  const fullPath = path.join(targetDir, relPath);
  if (!shouldCheck || !fs.existsSync(fullPath) || !isPathInHead(targetDir, relPath)) {
    return false;
  }
  try {
    const headBuf = execFileSync('git', ['show', `HEAD:${relPath}`], {
      cwd: targetDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildGitEnv(),
    });
    const diskBuf = fs.readFileSync(fullPath);
    return Buffer.compare(headBuf, diskBuf) !== 0;
  } catch {
    return false;
  }
}

function rewriteHeadRemovingKitFiles(targetDir, headKitFilesToRemove, filesToUpdateInHead, commitMessage) {
  const updateList = Array.isArray(filesToUpdateInHead)
    ? filesToUpdateInHead
    : filesToUpdateInHead
      ? ['AGENTS.md']
      : [];
  if (headKitFilesToRemove.size === 0 && updateList.length === 0) return;
  const tmpIndex = path.join(os.tmpdir(), `dev-coach-head-${process.pid}-${Date.now()}.idx`);
  const indexEnv = { GIT_INDEX_FILE: tmpIndex };
  try {
    runGit(targetDir, ['read-tree', 'HEAD'], { env: indexEnv });
    const removeList = [...headKitFilesToRemove];
    for (let i = 0; i < removeList.length; i += 100) {
      runGit(targetDir, ['update-index', '--force-remove', '--', ...removeList.slice(i, i + 100)], {
        env: indexEnv,
      });
    }
    for (const rel of updateList) {
      runGit(targetDir, ['add', '--', rel], { env: indexEnv });
    }
    const newTree = runGit(targetDir, ['write-tree'], { env: indexEnv }).trim();
    const headTree = runGit(targetDir, ['rev-parse', 'HEAD^{tree}']).trim();
    if (newTree !== headTree) {
      const idArgs = getCommitIdentityArgs(targetDir);
      const parentHead = runGit(targetDir, ['rev-parse', 'HEAD']).trim();
      const newCommit = runGit(targetDir, [
        ...idArgs,
        'commit-tree',
        newTree,
        '-p',
        parentHead,
        '-m',
        commitMessage,
      ]).trim();
      runGit(targetDir, ['update-ref', 'HEAD', newCommit]);
      const resetPaths = [...removeList, ...updateList];
      for (let i = 0; i < resetPaths.length; i += 100) {
        tryGit(targetDir, ['reset', 'HEAD', '--', ...resetPaths.slice(i, i + 100)]);
      }
    }
  } finally {
    fs.rmSync(tmpIndex, { force: true });
  }
}

function runMode(opts) {
  const targetDir = path.resolve(opts.target);
  if (!fs.existsSync(targetDir)) {
    throw new Error(`目标目录不存在: ${targetDir}`);
  }
  assertNotKitRepo(targetDir);

  const continueStatePath = path.join(targetDir, '.dev-coach', 'continue-state.json');
  const statePath = path.join(targetDir, '.dev-coach', 'state.json');
  const continueState = readJsonFileSafe(continueStatePath);
  const stateObj = readJsonFileSafe(statePath);
  if (!continueState && !stateObj) {
    throw new Error('当前目录尚未接管托管（未找到 .dev-coach/continue-state.json 或 state.json）');
  }
  const manifestObj = readJsonFileSafe(path.join(targetDir, '.dev-coach', 'manifest.json'));
  const manifestManagesAgents = Boolean(
    manifestObj &&
      manifestObj.files &&
      (manifestObj.files['AGENTS.md#dev-coach'] || manifestObj.files['AGENTS.md#qa-coach'])
  );

  const previousMode =
    (continueState && continueState.mode) ||
    (stateObj && (stateObj.mode || stateObj.hostingMode)) ||
    'managed';
  const targetMode = opts.mode;
  const isGit = isGitRepoRoot(targetDir);
  const preExistingTrackedSet = new Set(
    (continueState && Array.isArray(continueState.preExistingTrackedKitFiles)
      ? continueState.preExistingTrackedKitFiles
      : []
    ).map(normalizePathSlashes)
  );
  const preExistingUntrackedSet = new Set(
    (continueState && Array.isArray(continueState.preExistingUntrackedKitDirFiles)
      ? continueState.preExistingUntrackedKitDirFiles
      : []
    ).map(normalizePathSlashes)
  );

  const manifestManagesClaude = Boolean(
    manifestObj &&
      manifestObj.files &&
      (manifestObj.files[`${CLAU_RULE_FILE}#dev-coach`] || manifestObj.files[`${CLAU_RULE_FILE}#qa-coach`])
  );
  const activeAdapters =
    (continueState && Array.isArray(continueState.agents) && continueState.agents) ||
    (stateObj && Array.isArray(stateObj.adapters) && stateObj.adapters) ||
    [];
  const hasClaudeAdapter = activeAdapters.includes('claudecode');
  const claudeRulePath = path.join(targetDir, CLAU_RULE_FILE);
  const backupClaudePath = path.join(targetDir, '.dev-coach', 'backups', `${CLAU_RULE_FILE}.orig`);
  const hasClaudeBackup = fs.existsSync(backupClaudePath);
  const diskHasClaudeMarkers =
    fs.existsSync(claudeRulePath) && hasAgentsKitMarkers(fs.readFileSync(claudeRulePath, 'utf8'));
  const stagedHasClaudeMarkers =
    isGit && hasAgentsKitMarkers(getStagedFileContent(targetDir, CLAU_RULE_FILE));

  const agentsPath = path.join(targetDir, 'AGENTS.md');
  const backupAgentsPath = path.join(targetDir, '.dev-coach', 'backups', 'AGENTS.md.orig');
  const hasAgentsBackup = fs.existsSync(backupAgentsPath);
  const diskHasAgentsMarkers =
    fs.existsSync(agentsPath) && hasAgentsKitMarkers(fs.readFileSync(agentsPath, 'utf8'));
  const stagedHasAgentsMarkers =
    isGit && hasAgentsKitMarkers(getStagedFileContent(targetDir, 'AGENTS.md'));
  const stateModeDrifted = Boolean(stateObj && stateObj.mode && stateObj.mode !== targetMode);
  const hasStealthDrift =
    targetMode === 'stealth' &&
    (stateModeDrifted || diskHasAgentsMarkers || stagedHasAgentsMarkers || diskHasClaudeMarkers || stagedHasClaudeMarkers);
  const hasManagedDrift =
    targetMode === 'managed' &&
    (stateModeDrifted || !fs.existsSync(agentsPath) || !diskHasAgentsMarkers || (hasClaudeAdapter && !diskHasClaudeMarkers));

  const stateCreatedAgentsMd = Boolean(
    (continueState && continueState.createdAgentsMd) || (stateObj && stateObj.createdAgentsMd)
  );
  const stateCreatedClaudeMd = Boolean(
    (continueState && continueState.createdClaudeMd) || (stateObj && stateObj.createdClaudeMd)
  );

  if (previousMode === targetMode && !hasStealthDrift && !hasManagedDrift) {
    if (targetMode === 'stealth' && isGit) {
      upsertStealthExclude(targetDir);
    }
    const kitStatusClean =
      isGit && targetMode === 'stealth'
        ? computeStealthKitStatusClean(targetDir, continueState, agentsPath, {
            nextCreatedAgentsMd: stateCreatedAgentsMd,
          })
        : true;
    return {
      ok: true,
      targetDir,
      previousMode,
      mode: targetMode,
      changed: false,
      kitStatusClean,
    };
  }

  const wasUserTrackedAgents =
    continueState && typeof continueState.trackedAgents === 'boolean'
      ? continueState.trackedAgents
      : isGit &&
        !stateCreatedAgentsMd &&
        !(manifestManagesAgents && !continueState && !hasAgentsBackup) &&
        isPathInHead(targetDir, 'AGENTS.md');
  const preExistingAgents = Boolean((continueState && continueState.preExistingAgents) || hasAgentsBackup);
  let nextCreatedAgentsMd = stateCreatedAgentsMd;
  let deletedAgentsInStealth = false;

  const wasUserTrackedClaude =
    continueState && typeof continueState.trackedClaude === 'boolean'
      ? continueState.trackedClaude
      : isGit &&
        !stateCreatedClaudeMd &&
        !(manifestManagesClaude && !continueState && !hasClaudeBackup) &&
        isPathInHead(targetDir, CLAU_RULE_FILE);
  const preExistingClaude = Boolean((continueState && continueState.preExistingClaude) || hasClaudeBackup);
  let nextCreatedClaudeMd = stateCreatedClaudeMd;
  let deletedClaudeInStealth = false;

  if (targetMode === 'managed') {
    if (isGit) {
      cleanStealthExclude(targetDir);
    }
    const agentsExistedBefore = fs.existsSync(agentsPath);
    if (
      agentsExistedBefore &&
      !nextCreatedAgentsMd &&
      !hasAgentsBackup
    ) {
      const currentAgents = fs.readFileSync(agentsPath, 'utf8');
      if (!hasAgentsKitMarkers(currentAgents)) {
        fs.mkdirSync(path.dirname(backupAgentsPath), { recursive: true });
        fs.copyFileSync(agentsPath, backupAgentsPath);
      }
    }
    if (!agentsExistedBefore && !preExistingAgents) {
      nextCreatedAgentsMd = true;
    }
    const { devEntry, qaEntry } = readEntryRulesFallback(targetDir);
    injectAgentsBlock(targetDir, DEV_START_MARKER, DEV_END_MARKER, devEntry);
    injectAgentsBlock(targetDir, QA_START_MARKER, QA_END_MARKER, qaEntry);

    if (hasClaudeAdapter) {
      const claudeExistedBefore = fs.existsSync(claudeRulePath);
      if (claudeExistedBefore && !nextCreatedClaudeMd && !hasClaudeBackup) {
        const currentClaude = fs.readFileSync(claudeRulePath, 'utf8');
        if (!hasAgentsKitMarkers(currentClaude)) {
          fs.mkdirSync(path.dirname(backupClaudePath), { recursive: true });
          fs.copyFileSync(claudeRulePath, backupClaudePath);
        }
      }
      if (!claudeExistedBefore && !preExistingClaude) {
        nextCreatedClaudeMd = true;
      }
      injectAgentsBlock(targetDir, DEV_START_MARKER, DEV_END_MARKER, devEntry, null, null, {
        targetFile: CLAU_RULE_FILE,
      });
      injectAgentsBlock(targetDir, QA_START_MARKER, QA_END_MARKER, qaEntry, null, null, {
        targetFile: CLAU_RULE_FILE,
      });
    }
  } else {
    const hadCreatedAgentsMd = nextCreatedAgentsMd;
    const hadCreatedClaudeMd = nextCreatedClaudeMd;
    const diskHadMarkers =
      fs.existsSync(agentsPath) && hasAgentsKitMarkers(fs.readFileSync(agentsPath, 'utf8'));
    const stagedHadMarkers =
      isGit && hasAgentsKitMarkers(getStagedFileContent(targetDir, 'AGENTS.md'));
    const devCoachAgentsPath = path.join(targetDir, '.dev-coach', 'AGENTS.dev-coach.md');
    if (!fs.existsSync(devCoachAgentsPath)) {
      const { devEntry, qaEntry } = readEntryRulesFallback(targetDir);
      const content = [
        '# Dev Coach & QA Coach 接续运行守则（隐身托管副本）',
        '',
        DEV_START_MARKER,
        devEntry.trimEnd(),
        DEV_END_MARKER,
        '',
        QA_START_MARKER,
        qaEntry.trimEnd(),
        QA_END_MARKER,
        '',
      ].join('\n');
      fs.mkdirSync(path.dirname(devCoachAgentsPath), { recursive: true });
      fs.writeFileSync(devCoachAgentsPath, content, 'utf8');
    }

    if (hasAgentsBackup) {
      fs.copyFileSync(backupAgentsPath, agentsPath);
    } else if (diskHadMarkers && fs.existsSync(agentsPath)) {
      const stripped = stripAgentsBlocks(fs.readFileSync(agentsPath, 'utf8'), {
        stripProjectRules: Boolean(hadCreatedAgentsMd || (manifestManagesAgents && !continueState)),
      });
      if (
        !stripped &&
        (hadCreatedAgentsMd ||
          (manifestManagesAgents && !continueState) ||
          (!wasUserTrackedAgents && !preExistingAgents))
      ) {
        fs.rmSync(agentsPath, { force: true });
        nextCreatedAgentsMd = false;
        deletedAgentsInStealth = true;
      } else {
        fs.writeFileSync(agentsPath, stripped, 'utf8');
      }
    }

    if (hasClaudeBackup) {
      fs.copyFileSync(backupClaudePath, claudeRulePath);
    } else if (diskHasClaudeMarkers && fs.existsSync(claudeRulePath)) {
      const strippedClaude = stripAgentsBlocks(fs.readFileSync(claudeRulePath, 'utf8'), {
        stripProjectRules: Boolean(hadCreatedClaudeMd || (manifestManagesClaude && !continueState)),
      });
      if (
        !strippedClaude &&
        (hadCreatedClaudeMd ||
          (manifestManagesClaude && !continueState) ||
          (!wasUserTrackedClaude && !preExistingClaude))
      ) {
        fs.rmSync(claudeRulePath, { force: true });
        nextCreatedClaudeMd = false;
        deletedClaudeInStealth = true;
      } else {
        fs.writeFileSync(claudeRulePath, strippedClaude, 'utf8');
      }
    }
    const localClaudePath = path.join(targetDir, CLAU_LOCAL_RULE_FILE);
    const localClaudeBackup = path.join(targetDir, '.dev-coach', 'backups', `${CLAU_LOCAL_RULE_FILE}.orig`);
    if (fs.existsSync(localClaudeBackup)) {
      fs.copyFileSync(localClaudeBackup, localClaudePath);
    } else if (fs.existsSync(localClaudePath) && hasAgentsKitMarkers(fs.readFileSync(localClaudePath, 'utf8'))) {
      const strippedLocal = stripAgentsBlocks(fs.readFileSync(localClaudePath, 'utf8'), { stripProjectRules: true });
      if (!strippedLocal) fs.rmSync(localClaudePath, { force: true });
      else fs.writeFileSync(localClaudePath, strippedLocal, 'utf8');
    }

    if (isGit) {
      if (hasHeadCommit(targetDir)) {
        const headKitFilesToRemove = collectHeadRuntimeKitPaths(targetDir);
        const trackedKitSet = collectTrackedPathsSet(targetDir, KIT_HOST_SUBDIRS);
        const headPathsSet = collectHeadPathsSet(targetDir);
        const candidatePaths = new Set();
        if (continueState && Array.isArray(continueState.createdFiles)) {
          for (const rel of continueState.createdFiles) {
            candidatePaths.add(normalizePathSlashes(rel));
          }
        }
        if (manifestObj && manifestObj.files && typeof manifestObj.files === 'object') {
          for (const rel of Object.keys(manifestObj.files)) {
            if (rel.includes('#') || rel === 'AGENTS.md' || rel === CLAU_RULE_FILE || rel === CLAU_LOCAL_RULE_FILE) continue;
            candidatePaths.add(normalizePathSlashes(rel));
          }
        }
        for (const subDir of KIT_HOST_SUBDIRS) {
          for (const rel of collectFilesInSubdir(targetDir, subDir)) {
            if (preExistingTrackedSet.has(rel) || preExistingUntrackedSet.has(rel)) continue;
            if (isKitSignatureFile(targetDir, rel) || (continueState && !trackedKitSet.has(rel))) {
              candidatePaths.add(rel);
            }
          }
        }
        for (const rel of candidatePaths) {
          if (!rel || rel === 'AGENTS.md' || rel === CLAU_RULE_FILE || rel === CLAU_LOCAL_RULE_FILE || preExistingTrackedSet.has(rel) || preExistingUntrackedSet.has(rel)) {
            continue;
          }
          if (headPathsSet.has(rel)) {
            headKitFilesToRemove.add(rel);
          }
        }
        if (!fs.existsSync(agentsPath) && headPathsSet.has('AGENTS.md')) {
          if (
            deletedAgentsInStealth ||
            hadCreatedAgentsMd ||
            (manifestManagesAgents && !continueState && !hasAgentsBackup) ||
            !wasUserTrackedAgents ||
            diskHadMarkers ||
            stagedHadMarkers
          ) {
            headKitFilesToRemove.add('AGENTS.md');
          }
        }
        if (!fs.existsSync(claudeRulePath) && headPathsSet.has(CLAU_RULE_FILE)) {
          if (
            deletedClaudeInStealth ||
            hadCreatedClaudeMd ||
            (manifestManagesClaude && !continueState && !hasClaudeBackup) ||
            !wasUserTrackedClaude ||
            diskHasClaudeMarkers ||
            stagedHasClaudeMarkers
          ) {
            headKitFilesToRemove.add(CLAU_RULE_FILE);
          }
        }
        const filesToUpdateInHead = [];
        if (
          shouldUpdateHeadRuleFile(
            targetDir,
            'AGENTS.md',
            hasAgentsBackup || diskHadMarkers || stagedHadMarkers || hadCreatedAgentsMd
          )
        ) {
          filesToUpdateInHead.push('AGENTS.md');
        }
        if (
          shouldUpdateHeadRuleFile(
            targetDir,
            CLAU_RULE_FILE,
            hasClaudeBackup || diskHasClaudeMarkers || stagedHasClaudeMarkers || hadCreatedClaudeMd
          )
        ) {
          filesToUpdateInHead.push(CLAU_RULE_FILE);
        }
        rewriteHeadRemovingKitFiles(
          targetDir,
          headKitFilesToRemove,
          filesToUpdateInHead,
          'dev-coach: 切换隐身托管并取消跟踪助手文件'
        );
      }

      unstageKitFiles(targetDir, preExistingTrackedSet, {
        createdAgentsMd: hadCreatedAgentsMd,
        hasAgentsBackup,
        wasUserTrackedAgents,
        hasKitMarkersInAgents: diskHadMarkers,
        createdClaudeMd: hadCreatedClaudeMd,
        hasClaudeBackup,
        wasUserTrackedClaude,
        hasKitMarkersInClaude: diskHasClaudeMarkers,
      });
      upsertStealthExclude(targetDir);
    }
  }

  const now = new Date().toISOString();
  if (continueState) {
    continueState.mode = targetMode;
    continueState.createdAgentsMd = nextCreatedAgentsMd;
    continueState.createdClaudeMd = nextCreatedClaudeMd;
    if (Array.isArray(continueState.createdFiles)) {
      const cfSet = new Set(continueState.createdFiles.map(normalizePathSlashes));
      if (targetMode === 'managed' && nextCreatedAgentsMd) {
        cfSet.add('AGENTS.md');
      } else if (deletedAgentsInStealth) {
        cfSet.delete('AGENTS.md');
      }
      if (targetMode === 'managed' && nextCreatedClaudeMd) {
        cfSet.add(CLAU_RULE_FILE);
      } else if (deletedClaudeInStealth) {
        cfSet.delete(CLAU_RULE_FILE);
      }
      continueState.createdFiles = [...cfSet].sort();
    }
    continueState.updatedAt = now;
    fs.writeFileSync(continueStatePath, JSON.stringify(continueState, null, 2) + '\n', 'utf8');
  }
  if (stateObj) {
    stateObj.mode = targetMode;
    stateObj.createdAgentsMd = nextCreatedAgentsMd;
    stateObj.createdClaudeMd = nextCreatedClaudeMd;
    fs.writeFileSync(statePath, JSON.stringify(stateObj, null, 2) + '\n', 'utf8');
  }

  const kitStatusClean =
    isGit && targetMode === 'stealth'
      ? computeStealthKitStatusClean(targetDir, continueState, agentsPath, {
          deletedAgentsInStealth,
          nextCreatedAgentsMd,
        })
      : true;

  return {
    ok: true,
    targetDir,
    previousMode,
    mode: targetMode,
    changed: true,
    kitStatusClean,
  };
}

function collectFilesInSubdir(targetDir, subDirName) {
  const fullSub = path.join(targetDir, subDirName);
  let subStat;
  try {
    subStat = fs.lstatSync(fullSub);
  } catch {
    return [];
  }
  if (subStat.isSymbolicLink()) {
    return [normalizePathSlashes(subDirName)];
  }
  if (!subStat.isDirectory()) return [];

  const files = [];
  function walk(cur) {
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isSymbolicLink() || entry.isFile()) {
        files.push(normalizePathSlashes(path.relative(targetDir, full)));
      } else if (entry.isDirectory()) {
        walk(full);
      }
    }
  }
  walk(fullSub);
  return files;
}

function isNonProtectedKitSymlink(targetDir, relPath) {
  const full = path.join(targetDir, relPath);
  let st;
  try {
    st = fs.lstatSync(full);
  } catch {
    return false;
  }
  if (!st.isSymbolicLink()) return false;
  if (relPath.startsWith('specs/active/')) return true;
  return !fs.existsSync(full);
}

function hasKitMcpConfig(configPath) {
  if (!configPath) return false;
  try {
    const st = fs.lstatSync(configPath);
    if (!st.isFile()) return false;
  } catch {
    return false;
  }
  const parsed = readJsonFileSafe(configPath);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return false;
  }
  if (typeof parsed.name === 'string' && /^dev-coach-/.test(parsed.name)) {
    return true;
  }
  if (parsed.mcpServers && typeof parsed.mcpServers === 'object' && !Array.isArray(parsed.mcpServers)) {
    const devCoach = parsed.mcpServers['dev-coach'];
    if (devCoach && typeof devCoach === 'object') {
      if (
        Array.isArray(devCoach.args) &&
        devCoach.args.some((a) => typeof a === 'string' && a.includes('mcp-server.mjs'))
      ) {
        return true;
      }
      if (devCoach.command === 'node' && Array.isArray(devCoach.args)) {
        return devCoach.args.some((a) => typeof a === 'string' && a.includes('dev-coach'));
      }
    }
  }
  return false;
}

function isKitSignatureFile(targetDir, relPath) {
  const norm = normalizePathSlashes(relPath);
  if (KNOWN_KIT_FILES.includes(norm)) return true;
  if (
    new RegExp(
      `^\\.(?:cursor|codex|agents|agent|workbuddy|deepseek|hermes|${CLAU_WORD})\\/skills\\/(?:dc-init|0[0-8]-[a-z-]+|dc-(?:jiexufenxi|analyze|jiexukaifa|takeover|tongbu|sync|gengxin|update|ceshijiaofu|qa))\\/(?:SKILL\\.md|references\\/[^/]+\\.md)$`
    ).test(norm)
  ) {
    return true;
  }
  if (
    /^\.codex\/skills\/(?:dc-init|dc-(?:jiexufenxi|analyze|jiexukaifa|takeover|tongbu|sync|gengxin|update|ceshijiaofu|qa))\/agents\/openai\.yaml$/.test(
      norm
    )
  ) {
    return true;
  }
  if (
    norm === '.agent/rules/dev-coach.md' ||
    norm === '.workbuddy/rules/dev-coach.md' ||
    norm === '.deepseek/rules/dev-coach.md' ||
    norm === '.hermes/rules/dev-coach.md'
  ) {
    return true;
  }
  if (
    norm === '.cursor/mcp.json' ||
    norm === '.antigravity/mcp.json' ||
    norm === '.workbuddy/mcp.json' ||
    norm === '.deepseek/harness.json' ||
    norm === '.hermes/hermes.json'
  ) {
    return hasKitMcpConfig(path.join(targetDir, norm));
  }
  if (/^specs\/active\/[^/]+\/(?:brief|prototype|architecture|milestone|plan|changes)\.md$/.test(norm)) return true;
  if (/^specs\/active\/[^/]+\/prototype\.html$/.test(norm)) return true;
  if (/^qa\/reports\/\d{4}-\d{2}-\d{2}-(?:release-test|defects)(?:-\d+)?\.md$/.test(norm)) return true;
  if (/^qa\/verify-[^/]+\.md$/i.test(norm)) return true;
  if (norm === 'specs/project.md') {
    const full = path.join(targetDir, norm);
    try {
      const st = fs.lstatSync(full);
      if (!st.isFile()) return false;
      const raw = fs.readFileSync(full, 'utf8');
      return raw.includes('.dev-coach/scripts/checkpoint.mjs') || raw.includes('项目总览（Project Spec）');
    } catch {
      return false;
    }
  }
  if (norm === '.cursor/hooks.json') {
    return hasCursorKitHooks(path.join(targetDir, norm));
  }
  if (norm === `.${CLAU_WORD}/settings.json` || norm === `.${CLAU_WORD}/settings.local.json`) {
    return hasClaudeKitHooks(path.join(targetDir, norm));
  }
  if (norm === '.codex/config.toml') {
    const full = path.join(targetDir, norm);
    try {
      const st = fs.lstatSync(full);
      if (!st.isFile()) return false;
      const raw = fs.readFileSync(full, 'utf8');
      return raw.includes('approval_policy') && raw.includes('sandbox_mode');
    } catch {
      return false;
    }
  }
  return false;
}

function runCleanCheck(targetDirInput, internalOpts = {}) {
  const targetDir = path.resolve(targetDirInput);
  if (!fs.existsSync(targetDir)) {
    throw new Error(`目标目录不存在: ${targetDir}`);
  }
  const isGit = isGitRepoRoot(targetDir);
  const continueState = readJsonFileSafe(path.join(targetDir, '.dev-coach', 'continue-state.json'));
  const manifestObj = readJsonFileSafe(path.join(targetDir, '.dev-coach', 'manifest.json'));
  const preExistingTrackedSet = new Set(
    (continueState && Array.isArray(continueState.preExistingTrackedKitFiles)
      ? continueState.preExistingTrackedKitFiles
      : []
    ).map(normalizePathSlashes)
  );
  const preExistingUntrackedSet = new Set(
    (continueState && Array.isArray(continueState.preExistingUntrackedKitDirFiles)
      ? continueState.preExistingUntrackedKitDirFiles
      : Array.isArray(internalOpts.preExistingUntrackedKitDirFiles)
        ? internalOpts.preExistingUntrackedKitDirFiles
        : []
    ).map(normalizePathSlashes)
  );
  const preExistingDirtySet = new Set(
    (continueState && Array.isArray(continueState.preExistingDirtyFiles)
      ? continueState.preExistingDirtyFiles
      : Array.isArray(internalOpts.preExistingDirtyFiles)
        ? internalOpts.preExistingDirtyFiles
        : []
    ).map(normalizePathSlashes)
  );

  const findings = [];
  const seen = new Set();
  const addFinding = (type, relPath, reason) => {
    const key = `${type}::${relPath}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ type, path: relPath, reason });
  };

  // A. .dev-coach/ & .dev-coach-tmp/
  for (const dirName of ['.dev-coach', '.dev-coach-tmp']) {
    let st = null;
    try {
      st = fs.lstatSync(path.join(targetDir, dirName));
    } catch {
      st = null;
    }
    if (st) {
      addFinding('dir', `${dirName}/`, `存在开发助手运行时目录 ${dirName}/`);
    }
  }

  // B. Recorded createdFiles / manifest files & kit artifacts in .cursor, .codex, specs, qa
  if (continueState && Array.isArray(continueState.createdFiles)) {
    for (const rel of continueState.createdFiles) {
      const norm = normalizePathSlashes(rel);
      if (preExistingTrackedSet.has(norm) || preExistingUntrackedSet.has(norm)) continue;
      let st = null;
      try {
        st = fs.lstatSync(path.join(targetDir, norm));
      } catch {
        st = null;
      }
      if (st) {
        addFinding('created_file', norm, `存在接续托管创建的残留文件 ${norm}`);
      }
    }
  }
  if (manifestObj && manifestObj.files && typeof manifestObj.files === 'object') {
    for (const rel of Object.keys(manifestObj.files)) {
      if (rel.includes('#') || rel === 'AGENTS.md' || rel === CLAU_RULE_FILE || rel === CLAU_LOCAL_RULE_FILE) continue;
      const norm = normalizePathSlashes(rel);
      if (preExistingTrackedSet.has(norm) || preExistingUntrackedSet.has(norm)) continue;
      let st = null;
      try {
        st = fs.lstatSync(path.join(targetDir, norm));
      } catch {
        st = null;
      }
      if (st) {
        addFinding('manifest_file', norm, `存在清单记录的托管文件 ${norm}`);
      }
    }
  }

  // Explicit .cursor/hooks.json & .claude/settings*.json kit-signature check (even if pre-existing)
  const cursorHooksPath = path.join(targetDir, '.cursor', 'hooks.json');
  if (hasCursorKitHooks(cursorHooksPath)) {
    addFinding('hooks_marker', '.cursor/hooks.json', '.cursor/hooks.json 仍包含 Dev Coach steward.mjs 钩子配置');
  }
  for (const claudeSettingsFile of ['settings.json', 'settings.local.json']) {
    const claudeSettingsRel = `.${CLAU_WORD}/${claudeSettingsFile}`;
    if (hasClaudeKitHooks(path.join(targetDir, claudeSettingsRel))) {
      addFinding('hooks_marker', claudeSettingsRel, `${claudeSettingsRel} 仍包含 Dev Coach steward.mjs 钩子配置`);
    }
  }

  const subDirFiles = [];
  for (const subDir of KIT_HOST_SUBDIRS) {
    for (const rel of collectFilesInSubdir(targetDir, subDir)) {
      if (preExistingTrackedSet.has(rel) || preExistingUntrackedSet.has(rel)) continue;
      subDirFiles.push(rel);
    }
  }
  if (subDirFiles.length > 0) {
    const trackedKitSet = isGit ? collectTrackedPathsSet(targetDir, KIT_HOST_SUBDIRS) : new Set();
    const headKitSet =
      isGit && continueState ? collectHeadPathsSet(targetDir, KIT_HOST_SUBDIRS) : new Set();
    for (const rel of subDirFiles) {
      if (isGit) {
        if (continueState) {
          if (!trackedKitSet.has(rel) || (!headKitSet.has(rel) && isKitSignatureFile(targetDir, rel))) {
            addFinding('untracked_kit_artifact', rel, `存在未跟踪的辅助目录文件 ${rel}`);
          }
        } else if (
          isKitSignatureFile(targetDir, rel) ||
          (isNonProtectedKitSymlink(targetDir, rel) && !trackedKitSet.has(rel))
        ) {
          addFinding('kit_artifact', rel, `存在开发助手残留文件 ${rel}`);
        }
      } else if (isKitSignatureFile(targetDir, rel) || isNonProtectedKitSymlink(targetDir, rel)) {
        addFinding('kit_artifact', rel, `存在开发助手残留文件 ${rel}`);
      }
    }
  }

  // C. AGENTS.md, CLAU_RULE_FILE & GEMINI.md markers
  const agentsPath = path.join(targetDir, 'AGENTS.md');
  if (fs.existsSync(agentsPath)) {
    const content = fs.readFileSync(agentsPath, 'utf8');
    if (hasAgentsKitMarkers(content)) {
      addFinding('agents_marker', 'AGENTS.md', 'AGENTS.md 中仍包含 Dev/QA Coach 标记区块');
    }
  }
  for (const claudeRel of [CLAU_RULE_FILE, CLAU_LOCAL_RULE_FILE]) {
    const claudePath = path.join(targetDir, claudeRel);
    if (fs.existsSync(claudePath)) {
      const content = fs.readFileSync(claudePath, 'utf8');
      if (hasAgentsKitMarkers(content)) {
        addFinding('claude_marker', claudeRel, `${claudeRel} 中仍包含 Dev/QA Coach 标记区块`);
      }
    }
  }
  const geminiPath = path.join(targetDir, 'GEMINI.md');
  if (fs.existsSync(geminiPath)) {
    const content = fs.readFileSync(geminiPath, 'utf8');
    if (hasAgentsKitMarkers(content)) {
      addFinding('gemini_marker', 'GEMINI.md', 'GEMINI.md 中仍包含 Dev/QA Coach 标记区块');
    }
  }

  // D. .git/info/exclude markers & .git/hooks/pre-commit markers
  if (isGit) {
    const hookPath = getPreCommitHookPath(targetDir);
    if (hookPath && fs.existsSync(hookPath)) {
      const hookContent = fs.readFileSync(hookPath, 'utf8');
      if (hasPreCommitKitMarkers(hookContent)) {
        addFinding('git_hook', '.git/hooks/pre-commit', '.git/hooks/pre-commit 仍包含 dev-coach pre-commit 守卫区块');
      }
    }

    const excludePath = getExcludeFilePath(targetDir);
    if (excludePath && fs.existsSync(excludePath)) {
      const exContent = fs.readFileSync(excludePath, 'utf8');
      if (exContent.includes(STEALTH_START_MARKER) || exContent.includes(STEALTH_END_MARKER)) {
        addFinding('exclude_marker', '.git/info/exclude', '.git/info/exclude 仍包含 # dev-coach-stealth 区块');
      }
      const matchedExcludeRules = [];
      for (const rawLine of exContent.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (RUNTIME_EXCLUDE_FILES.has(trimmed) && !matchedExcludeRules.includes(trimmed)) {
          matchedExcludeRules.push(trimmed);
        }
      }
      if (matchedExcludeRules.length > 0) {
        addFinding(
          'exclude_rule',
          '.git/info/exclude',
          `.git/info/exclude 仍包含 ${matchedExcludeRules.join(', ')} 规则`
        );
      }
    }

    // E. git status --porcelain kit artifacts
    const dirty = parseStatusPorcelain(targetDir);
    const hasBackupAgents = fs.existsSync(path.join(targetDir, '.dev-coach', 'backups', 'AGENTS.md.orig'));
    const manifestManagesAgents = Boolean(
      manifestObj &&
        manifestObj.files &&
        (manifestObj.files['AGENTS.md#dev-coach'] || manifestObj.files['AGENTS.md#qa-coach'])
    );
    for (const d of dirty) {
      if (d.path === 'AGENTS.md') {
        const diskHasMarkers =
          fs.existsSync(agentsPath) && hasAgentsKitMarkers(fs.readFileSync(agentsPath, 'utf8'));
        const stagedHasMarkers = hasAgentsKitMarkers(getStagedFileContent(targetDir, 'AGENTS.md'));
        const managedByKit = Boolean(
          (continueState && (continueState.createdAgentsMd || continueState.mode === 'managed')) ||
            hasBackupAgents ||
            manifestManagesAgents
        );
        const untrackedDirtyAgents = d.status !== '??' && !preExistingDirtySet.has('AGENTS.md');
        if (diskHasMarkers || stagedHasMarkers || managedByKit || untrackedDirtyAgents) {
          addFinding(
            'git_status',
            'AGENTS.md',
            `git status 存在未清理的 AGENTS.md 助手状态变动 (${d.status} AGENTS.md)`
          );
        }
        continue;
      }
      if (d.path === CLAU_RULE_FILE || d.path === CLAU_LOCAL_RULE_FILE) {
        const ruleFull = path.join(targetDir, d.path);
        const diskHasMarkers =
          fs.existsSync(ruleFull) && hasAgentsKitMarkers(fs.readFileSync(ruleFull, 'utf8'));
        const stagedHasMarkers = hasAgentsKitMarkers(getStagedFileContent(targetDir, d.path));
        const hasBackupRule = fs.existsSync(path.join(targetDir, '.dev-coach', 'backups', `${d.path}.orig`));
        const manifestManagesRule = Boolean(
          manifestObj &&
            manifestObj.files &&
            (manifestObj.files[`${d.path}#dev-coach`] || manifestObj.files[`${d.path}#qa-coach`])
        );
        const managedByKit = Boolean(
          (continueState && d.path === CLAU_RULE_FILE && continueState.createdClaudeMd) ||
            hasBackupRule ||
            manifestManagesRule
        );
        const untrackedDirtyRule = d.status !== '??' && !preExistingDirtySet.has(d.path);
        if (diskHasMarkers || stagedHasMarkers || managedByKit || (managedByKit && untrackedDirtyRule)) {
          addFinding(
            'git_status',
            d.path,
            `git status 存在未清理的 ${d.path} 助手状态变动 (${d.status} ${d.path})`
          );
        }
        continue;
      }
      if (d.path === 'GEMINI.md') {
        const geminiFull = path.join(targetDir, 'GEMINI.md');
        const diskHasMarkers =
          fs.existsSync(geminiFull) && hasAgentsKitMarkers(fs.readFileSync(geminiFull, 'utf8'));
        const stagedHasMarkers = hasAgentsKitMarkers(getStagedFileContent(targetDir, 'GEMINI.md'));
        const hasBackupGemini = fs.existsSync(path.join(targetDir, '.dev-coach', 'backups', 'GEMINI.md.orig'));
        const manifestManagesGemini = Boolean(
          manifestObj &&
            manifestObj.files &&
            (manifestObj.files['GEMINI.md#dev-coach'] || manifestObj.files['GEMINI.md#qa-coach'])
        );
        if (diskHasMarkers || stagedHasMarkers || hasBackupGemini || manifestManagesGemini) {
          addFinding(
            'git_status',
            'GEMINI.md',
            `git status 存在未清理的 GEMINI.md 助手状态变动 (${d.status} GEMINI.md)`
          );
        }
        continue;
      }
      if (preExistingTrackedSet.has(d.path) || preExistingUntrackedSet.has(d.path)) continue;
      if (
        d.path.startsWith('.dev-coach/') ||
        d.path.startsWith('.dev-coach-tmp/') ||
        d.path.startsWith('.cursor/') ||
        d.path.startsWith('.codex/') ||
        d.path.startsWith('.agents/') ||
        d.path.startsWith('.agent/') ||
        d.path.startsWith('.antigravity/') ||
        d.path.startsWith('.workbuddy/') ||
        d.path.startsWith('.deepseek/') ||
        d.path.startsWith('.hermes/') ||
        d.path.startsWith(`.${CLAU_WORD}/`) ||
        d.path.startsWith('specs/') ||
        d.path.startsWith('qa/')
      ) {
        const isSubKitDir =
          d.path.startsWith('.cursor/') ||
          d.path.startsWith('.codex/') ||
          d.path.startsWith('.agents/') ||
          d.path.startsWith('.agent/') ||
          d.path.startsWith('.antigravity/') ||
          d.path.startsWith('.workbuddy/') ||
          d.path.startsWith('.deepseek/') ||
          d.path.startsWith('.hermes/') ||
          d.path.startsWith(`.${CLAU_WORD}/`) ||
          d.path.startsWith('specs/') ||
          d.path.startsWith('qa/');
        if (!continueState && isSubKitDir && d.status === '??' && !isKitSignatureFile(targetDir, d.path)) {
          continue;
        }
        addFinding('git_status', d.path, `git status 存在未清理的助手状态变动 (${d.status} ${d.path})`);
      }
    }
  }

  return {
    ok: findings.length === 0,
    clean: findings.length === 0,
    targetDir,
    isGit,
    findings,
  };
}

function pruneEmptyDirsBottomUp(rootDir, subDirName) {
  const start = path.join(rootDir, subDirName);
  let startStat;
  try {
    startStat = fs.lstatSync(start);
  } catch {
    return;
  }
  if (startStat.isSymbolicLink() || !startStat.isDirectory()) return;
  function prune(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isSymbolicLink() && entry.isDirectory()) {
        prune(path.join(dir, entry.name));
      }
    }
    try {
      if (fs.readdirSync(dir).length === 0) {
        fs.rmdirSync(dir);
      }
    } catch {
      // ignore non-empty or permission error
    }
  }
  prune(start);
}

function runShellOff(opts) {
  const targetDir = path.resolve(opts.target);
  if (!fs.existsSync(targetDir)) {
    throw new Error(`目标目录不存在: ${targetDir}`);
  }
  assertNotKitRepo(targetDir);

  const isGit = isGitRepoRoot(targetDir);
  const hasHead = isGit && hasHeadCommit(targetDir);
  const continueState = readJsonFileSafe(path.join(targetDir, '.dev-coach', 'continue-state.json'));
  const manifestObj = readJsonFileSafe(path.join(targetDir, '.dev-coach', 'manifest.json'));
  const preExistingTrackedSet = new Set(
    (continueState && Array.isArray(continueState.preExistingTrackedKitFiles)
      ? continueState.preExistingTrackedKitFiles
      : []
    ).map(normalizePathSlashes)
  );
  const preExistingUntrackedSet = new Set(
    (continueState && Array.isArray(continueState.preExistingUntrackedKitDirFiles)
      ? continueState.preExistingUntrackedKitDirFiles
      : []
    ).map(normalizePathSlashes)
  );

  // Capture HEAD-tracked runtime files before deleting .dev-coach/
  const stateObj = readJsonFileSafe(path.join(targetDir, '.dev-coach', 'state.json'));
  const configObj = readJsonFileSafe(path.join(targetDir, '.dev-coach', 'config.json'));
  const configProjectId =
    configObj && configObj.hub && typeof configObj.hub.projectId === 'string' && configObj.hub.projectId.trim()
      ? configObj.hub.projectId.trim()
      : '';
  const manifestManagesAgents = Boolean(
    manifestObj &&
      manifestObj.files &&
      (manifestObj.files['AGENTS.md#dev-coach'] || manifestObj.files['AGENTS.md#qa-coach'])
  );
  const manifestManagesClaude = Boolean(
    manifestObj &&
      manifestObj.files &&
      (manifestObj.files[`${CLAU_RULE_FILE}#dev-coach`] ||
        manifestObj.files[`${CLAU_RULE_FILE}#qa-coach`])
  );
  const manifestManagesGemini = Boolean(
    manifestObj &&
      manifestObj.files &&
      (manifestObj.files['GEMINI.md#dev-coach'] ||
        manifestObj.files['GEMINI.md#qa-coach'])
  );
  const headKitFilesToRemove = hasHead ? collectHeadRuntimeKitPaths(targetDir) : new Set();

  // 1. Optional archive
  let archivedTo = null;
  if (opts.archiveDir) {
    const absArchive = path.resolve(opts.archiveDir);
    if (isSubDir(absArchive, targetDir)) {
      throw new Error(`归档目录不能位于目标项目目录内部: ${absArchive}`);
    }
    fs.mkdirSync(absArchive, { recursive: true });
    for (const item of ['.dev-coach', 'specs', 'qa', 'AGENTS.md', CLAU_RULE_FILE, CLAU_LOCAL_RULE_FILE]) {
      const srcPath = path.join(targetDir, item);
      let hasSrc = false;
      try {
        fs.lstatSync(srcPath);
        hasSrc = true;
      } catch {
        hasSrc = false;
      }
      if (hasSrc) {
        copyTreeSafe(srcPath, path.join(absArchive, item));
      }
    }
    archivedTo = absArchive;
  }

  // 2. Restore / strip rule files & hooks (capture context before .dev-coach/ is deleted)
  const restoreRuleFile = (relPath, createdFlag, manifestManagesRule, preExistingRule, trackedRule) => {
    const fullPath = path.join(targetDir, relPath);
    const backupPath = path.join(targetDir, '.dev-coach', 'backups', `${relPath}.orig`);
    const hasBackup = fs.existsSync(backupPath);
    const wasUserTracked =
      typeof trackedRule === 'boolean'
        ? trackedRule
        : isGit &&
          !createdFlag &&
          !(manifestManagesRule && !continueState && !hasBackup) &&
          isPathInHead(targetDir, relPath);
    const diskHadMarkers =
      fs.existsSync(fullPath) && hasAgentsKitMarkers(fs.readFileSync(fullPath, 'utf8'));
    const stagedHadMarkers =
      isGit && hasAgentsKitMarkers(getStagedFileContent(targetDir, relPath));

    if (hasBackup) {
      fs.copyFileSync(backupPath, fullPath);
    } else if (diskHadMarkers && fs.existsSync(fullPath)) {
      const stripped = stripAgentsBlocks(fs.readFileSync(fullPath, 'utf8'), {
        stripProjectRules: Boolean(createdFlag || (manifestManagesRule && !continueState)),
      });
      if (
        !stripped &&
        (createdFlag ||
          (manifestManagesRule && !continueState) ||
          (!wasUserTracked && !preExistingRule))
      ) {
        fs.rmSync(fullPath, { force: true });
      } else {
        fs.writeFileSync(fullPath, stripped, 'utf8');
      }
    }
    return {
      relPath,
      fullPath,
      hasBackup,
      createdFlag,
      manifestManagesRule,
      wasUserTracked,
      diskHadMarkers,
      stagedHadMarkers,
    };
  };

  const createdAgentsMd = Boolean(
    (continueState && continueState.createdAgentsMd) || (stateObj && stateObj.createdAgentsMd)
  );
  const agentsCtx = restoreRuleFile(
    'AGENTS.md',
    createdAgentsMd,
    manifestManagesAgents,
    Boolean(continueState && continueState.preExistingAgents),
    continueState && typeof continueState.trackedAgents === 'boolean'
      ? continueState.trackedAgents
      : undefined
  );
  const agentsPath = agentsCtx.fullPath;

  const createdClaudeMd = Boolean(
    (continueState && continueState.createdClaudeMd) || (stateObj && stateObj.createdClaudeMd)
  );
  const claudeCtx = restoreRuleFile(
    CLAU_RULE_FILE,
    createdClaudeMd,
    manifestManagesClaude,
    Boolean(continueState && continueState.preExistingClaude),
    continueState && typeof continueState.trackedClaude === 'boolean'
      ? continueState.trackedClaude
      : undefined
  );
  const claudeLocalCtx = restoreRuleFile(
    CLAU_LOCAL_RULE_FILE,
    false,
    false,
    preExistingTrackedSet.has(CLAU_LOCAL_RULE_FILE) || preExistingUntrackedSet.has(CLAU_LOCAL_RULE_FILE),
    undefined
  );
  const createdGeminiMd = Boolean(stateObj && stateObj.createdGeminiMd);
  const geminiCtx = restoreRuleFile(
    'GEMINI.md',
    createdGeminiMd,
    manifestManagesGemini,
    false,
    undefined
  );

  const cursorHooksExistedBefore = fs.existsSync(path.join(targetDir, '.cursor', 'hooks.json'));
  const claudeLocalHooksExistedBefore = fs.existsSync(
    path.join(targetDir, `.${CLAU_WORD}`, 'settings.local.json')
  );
  const claudeSettingsHooksExistedBefore = fs.existsSync(
    path.join(targetDir, `.${CLAU_WORD}`, 'settings.json')
  );
  const cursorHooksChanged = stripCursorKitHooks(targetDir, {
    preExistingTrackedSet,
    preExistingUntrackedSet,
  });
  const claudeHooksChanged = stripClaudeKitHooks(targetDir, {
    preExistingTrackedSet,
    preExistingUntrackedSet,
  });

  // 3. Delete kit-created files
  const nonRawDeleteFiles = new Set([
    'AGENTS.md',
    CLAU_RULE_FILE,
    CLAU_LOCAL_RULE_FILE,
    'GEMINI.md',
    '.cursor/hooks.json',
    `.${CLAU_WORD}/settings.local.json`,
    `.${CLAU_WORD}/settings.json`,
  ]);
  const filesToDelete = new Set();
  if (continueState && Array.isArray(continueState.createdFiles)) {
    for (const rel of continueState.createdFiles) {
      const norm = normalizePathSlashes(rel);
      if (!nonRawDeleteFiles.has(norm)) filesToDelete.add(norm);
    }
  }
  if (manifestObj && manifestObj.files && typeof manifestObj.files === 'object') {
    for (const rel of Object.keys(manifestObj.files)) {
      if (rel.includes('#')) continue;
      const norm = normalizePathSlashes(rel);
      if (!nonRawDeleteFiles.has(norm)) filesToDelete.add(norm);
    }
  }
  const scanSubdirs = KIT_HOST_SUBDIRS;
  const trackedKitSet = isGit ? collectTrackedPathsSet(targetDir, scanSubdirs) : new Set();
  for (const subDir of scanSubdirs) {
    for (const rel of collectFilesInSubdir(targetDir, subDir)) {
      if (nonRawDeleteFiles.has(rel)) continue;
      if (preExistingTrackedSet.has(rel) || preExistingUntrackedSet.has(rel)) continue;
      if (continueState) {
        if (!trackedKitSet.has(rel) || isKitSignatureFile(targetDir, rel) || rel.startsWith('qa/reports/')) {
          filesToDelete.add(rel);
        }
      } else if (
        isKitSignatureFile(targetDir, rel) ||
        (isNonProtectedKitSymlink(targetDir, rel) && (!isGit || !trackedKitSet.has(rel)))
      ) {
        filesToDelete.add(rel);
      }
    }
  }

  for (const rel of filesToDelete) {
    if (!rel || nonRawDeleteFiles.has(rel) || preExistingTrackedSet.has(rel) || preExistingUntrackedSet.has(rel)) {
      continue;
    }
    const full = path.join(targetDir, rel);
    if (!isPathInsideDir(full, targetDir)) continue;
    let st = null;
    try {
      st = fs.lstatSync(full);
    } catch {
      st = null;
    }
    if (st && (st.isSymbolicLink() || st.isFile())) {
      removeEntryIfExists(full);
    }
  }

  for (const dirName of ['.dev-coach', '.dev-coach-tmp']) {
    const full = path.join(targetDir, dirName);
    let hasDir = false;
    try {
      fs.lstatSync(full);
      hasDir = true;
    } catch {
      hasDir = false;
    }
    if (hasDir) {
      fs.rmSync(full, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  }

  for (const subDir of scanSubdirs) {
    pruneEmptyDirsBottomUp(targetDir, subDir);
  }

  if (hasHead) {
    const headPathsSet = collectHeadPathsSet(targetDir);
    for (const rel of filesToDelete) {
      if (!rel || nonRawDeleteFiles.has(rel) || preExistingTrackedSet.has(rel) || preExistingUntrackedSet.has(rel)) {
        continue;
      }
      const full = path.join(targetDir, rel);
      if (!isPathInsideDir(full, targetDir)) continue;
      let stillExists = false;
      try {
        fs.lstatSync(full);
        stillExists = true;
      } catch {
        stillExists = false;
      }
      if (stillExists) continue;
      if (headPathsSet.has(rel)) {
        headKitFilesToRemove.add(rel);
      }
    }
    for (const ctx of [agentsCtx, claudeCtx, geminiCtx]) {
      if (!fs.existsSync(ctx.fullPath) && headPathsSet.has(ctx.relPath)) {
        if (
          ctx.createdFlag ||
          (ctx.manifestManagesRule && !continueState && !ctx.hasBackup) ||
          !ctx.wasUserTracked ||
          ctx.diskHadMarkers ||
          ctx.stagedHadMarkers
        ) {
          headKitFilesToRemove.add(ctx.relPath);
        }
      }
    }
    if (cursorHooksChanged && cursorHooksExistedBefore && !fs.existsSync(path.join(targetDir, '.cursor', 'hooks.json')) && headPathsSet.has('.cursor/hooks.json')) {
      headKitFilesToRemove.add('.cursor/hooks.json');
    }
    if (claudeHooksChanged) {
      for (const [existed, rel] of [
        [claudeLocalHooksExistedBefore, `.${CLAU_WORD}/settings.local.json`],
        [claudeSettingsHooksExistedBefore, `.${CLAU_WORD}/settings.json`],
      ]) {
        if (existed && !fs.existsSync(path.join(targetDir, rel)) && headPathsSet.has(rel)) {
          headKitFilesToRemove.add(rel);
        }
      }
    }

    const filesToUpdateInHead = [];
    for (const ctx of [agentsCtx, claudeCtx, claudeLocalCtx, geminiCtx]) {
      if (
        shouldUpdateHeadRuleFile(
          targetDir,
          ctx.relPath,
          ctx.hasBackup || ctx.diskHadMarkers || ctx.stagedHadMarkers || ctx.createdFlag
        )
      ) {
        filesToUpdateInHead.push(ctx.relPath);
      }
    }
    if (cursorHooksChanged && shouldUpdateHeadRuleFile(targetDir, '.cursor/hooks.json', true)) {
      filesToUpdateInHead.push('.cursor/hooks.json');
    }
    if (claudeHooksChanged) {
      for (const rel of [`.${CLAU_WORD}/settings.local.json`, `.${CLAU_WORD}/settings.json`]) {
        if (shouldUpdateHeadRuleFile(targetDir, rel, true)) {
          filesToUpdateInHead.push(rel);
        }
      }
    }

    rewriteHeadRemovingKitFiles(
      targetDir,
      headKitFilesToRemove,
      filesToUpdateInHead,
      'dev-coach: 脱壳清理开发助手托管文件'
    );
  }

  if (isGit) {
    unstageKitFiles(targetDir, preExistingTrackedSet, {
      createdAgentsMd,
      hasAgentsBackup: agentsCtx.hasBackup,
      wasUserTrackedAgents: agentsCtx.wasUserTracked,
      hasKitMarkersInAgents: agentsCtx.diskHadMarkers || agentsCtx.stagedHadMarkers,
      createdClaudeMd,
      hasClaudeBackup: claudeCtx.hasBackup,
      wasUserTrackedClaude: claudeCtx.wasUserTracked,
      hasKitMarkersInClaude: claudeCtx.diskHadMarkers || claudeCtx.stagedHadMarkers,
      createdGeminiMd,
      hasGeminiBackup: geminiCtx.hasBackup,
      wasUserTrackedGemini: geminiCtx.wasUserTracked,
      hasKitMarkersInGemini: geminiCtx.diskHadMarkers || geminiCtx.stagedHadMarkers,
    });
    cleanStealthExclude(targetDir);
    stripPreCommitHookBlock(targetDir);
  }

  const hubUnreg = tryUnregisterProject(configProjectId || targetDir);

  const checkRes = runCleanCheck(targetDir, {
    preExistingDirtyFiles: continueState && continueState.preExistingDirtyFiles,
    preExistingUntrackedKitDirFiles: [...preExistingUntrackedSet],
  });
  return {
    ok: checkRes.clean,
    clean: checkRes.clean,
    targetDir,
    archivedTo,
    hubUnregistered: Boolean(hubUnreg && hubUnreg.removed),
    hubWarning: hubUnreg && !hubUnreg.ok ? hubUnreg.warning || hubUnreg.error : undefined,
    findings: checkRes.findings,
  };
}

function readFlagValue(argv, index, flag, allowDashPrefix = false) {
  const val = argv[index + 1];
  if (val === undefined || val === '') {
    throw new Error(`${flag} 缺少有效参数值`);
  }
  if (!allowDashPrefix && val.startsWith('-')) {
    throw new Error(`${flag} 缺少有效参数值`);
  }
  if (allowDashPrefix && KNOWN_CLI_FLAGS.has(val)) {
    throw new Error(`${flag} 缺少有效参数值`);
  }
  return val;
}

function parseAgentsList(raw) {
  const supportedLabel = [...SUPPORTED_AGENTS].join(', ');
  const parsed = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parsed.length === 0) {
    throw new Error(`--agents 不能为空（支持 ${supportedLabel}）`);
  }
  const unique = [...new Set(parsed)];
  for (const a of unique) {
    if (!SUPPORTED_AGENTS.has(a)) {
      throw new Error(`不支持的 --agents 类型: ${a}（仅支持 ${supportedLabel}）`);
    }
  }
  return unique;
}

function printHelp(subcommand = null) {
  if (subcommand === 'analyze') {
    console.log('用法: node continue.mjs analyze --source <仓库地址或本地目录> [--direction <接续方向>] [--json]');
    console.log('只读分析远程仓库或本机老项目目录，不向目标仓库写入任何文件。');
    return;
  }
  if (subcommand === 'takeover') {
    console.log(
      '用法: node continue.mjs takeover --source <仓库地址或本地目录> [--target <目录>] [--base-dir <目录>] [--direction <方向>] [--mode stealth|managed] [--agents cursor,codex[,claudecode][,agents]] [--skip-probe] [--no-hub] [--json]'
    );
    console.log('获取/接入项目并创建原始底片快照、独立工作分支、可用规格与白话《接盘交底报告》。');
    return;
  }
  if (subcommand === 'mode') {
    console.log('用法: node continue.mjs mode --target <目录> --set <stealth|managed> [--json]');
    console.log('在“本机隐身托管 (stealth)”与“完整纳管 (managed)”模式之间无损切换。');
    return;
  }
  if (subcommand === 'clean-check') {
    console.log('用法: node continue.mjs clean-check --target <目录> [--json]');
    console.log('严格审计目标目录是否存在开发助手残留或 Git 污染（干净返回 0，存在残留返回 1）。');
    return;
  }
  if (subcommand === 'shell-off') {
    console.log('用法: node continue.mjs shell-off --target <目录> [--archive-dir <归档目录>] [--json]');
    console.log('一键脱壳清理所有接续托管外壳并自动执行零污染校验。');
    return;
  }
  if (subcommand === 'env-wizard') {
    console.log('用法: node continue.mjs env-wizard --target <目录> [--probe-host <host>] [--skip-net] [--check-3p] [--json]');
    console.log('只读排查 .env/.env.example/.gitignore 与依赖/运行时/Day-0 网络端口缺口，生成交互式修复步骤向导（密钥统一脱敏为 <REDACTED>）。');
    return;
  }

  console.log('用法: node continue.mjs <子命令> [选项]');
  console.log('');
  console.log('可用子命令:');
  console.log('  analyze      只读分析远程仓库或本地项目，输出接盘摸底结果');
  console.log('  takeover     拉取/接管项目，创建底片快照、独立分支、规格与交底报告');
  console.log('  mode         在 stealth（本机隐身托管）与 managed（完整纳管）之间切换');
  console.log('  env-wizard   只读生成环境/依赖/密钥缺口交互式修复向导（<REDACTED> 脱敏）');
  console.log('  clean-check  交差零污染检查（无残留返回 0，有残留返回 1）');
  console.log('  shell-off    一键脱壳清理开发助手外壳并验证零污染');
  console.log('');
  console.log('通用选项: --json（输出单行合法 JSON） | --help / -h（查看帮助）');
}

function parseSubcommandArgs(subcommand, rawArgs) {
  const argv = expandEqualsArgs(rawArgs);
  const positional = [];
  const opts = {
    source: '',
    target: '',
    baseDir: process.cwd(),
    direction: '',
    mode: subcommand === 'takeover' ? 'stealth' : '',
    agents: ['cursor', 'codex'],
    skipProbe: false,
    noHub: false,
    skipNet: false,
    check3p: false,
    probeHost: '',
    archiveDir: '',
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp(subcommand);
      process.exit(0);
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--skip-probe' && subcommand === 'takeover') {
      opts.skipProbe = true;
    } else if (arg === '--no-hub' && subcommand === 'takeover') {
      opts.noHub = true;
    } else if (arg === '--skip-net' && subcommand === 'env-wizard') {
      opts.skipNet = true;
    } else if (arg === '--check-3p' && subcommand === 'env-wizard') {
      opts.check3p = true;
    } else if (arg === '--probe-host' && subcommand === 'env-wizard') {
      opts.probeHost = readFlagValue(argv, i, '--probe-host');
      i += 1;
    } else if (arg === '--source' && (subcommand === 'analyze' || subcommand === 'takeover')) {
      opts.source = readFlagValue(argv, i, '--source');
      i += 1;
    } else if (arg === '--direction' && (subcommand === 'analyze' || subcommand === 'takeover')) {
      opts.direction = readFlagValue(argv, i, '--direction', true);
      i += 1;
    } else if (
      arg === '--target' &&
      (subcommand === 'takeover' ||
        subcommand === 'mode' ||
        subcommand === 'env-wizard' ||
        subcommand === 'clean-check' ||
        subcommand === 'shell-off')
    ) {
      opts.target = readFlagValue(argv, i, '--target');
      i += 1;
    } else if (arg === '--base-dir' && subcommand === 'takeover') {
      opts.baseDir = readFlagValue(argv, i, '--base-dir');
      i += 1;
    } else if (arg === '--mode' && subcommand === 'takeover') {
      const m = readFlagValue(argv, i, '--mode').trim().toLowerCase();
      if (!SUPPORTED_MODES.has(m)) {
        throw new Error(`不支持的 --mode 值: ${m}（仅支持 stealth 或 managed）`);
      }
      opts.mode = m;
      i += 1;
    } else if (arg === '--set' && subcommand === 'mode') {
      const m = readFlagValue(argv, i, '--set').trim().toLowerCase();
      if (!SUPPORTED_MODES.has(m)) {
        throw new Error(`不支持的 --set 值: ${m}（仅支持 stealth 或 managed）`);
      }
      opts.mode = m;
      i += 1;
    } else if (arg === '--agents' && subcommand === 'takeover') {
      opts.agents = parseAgentsList(readFlagValue(argv, i, '--agents'));
      i += 1;
    } else if (arg === '--archive-dir' && subcommand === 'shell-off') {
      opts.archiveDir = readFlagValue(argv, i, '--archive-dir');
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else {
      positional.push(arg);
    }
  }

  if (subcommand === 'analyze' || subcommand === 'takeover') {
    if (!opts.source) {
      if (positional.length === 1) {
        opts.source = positional[0];
      } else if (positional.length > 1) {
        throw new Error(`多余的位置参数: ${positional.slice(1).join(' ')}`);
      } else {
        throw new Error(`缺少必需参数 --source <仓库地址或本地目录>`);
      }
    } else if (positional.length > 0) {
      throw new Error(`多余的位置参数: ${positional.join(' ')}`);
    }
  } else if (subcommand === 'mode') {
    if (!opts.target) {
      throw new Error('缺少必需参数 --target <目录>');
    }
    if (positional.length > 1) {
      throw new Error(`多余的位置参数: ${positional.slice(1).join(' ')}`);
    }
    if (positional.length === 1) {
      const posMode = positional[0].trim().toLowerCase();
      if (!SUPPORTED_MODES.has(posMode)) {
        throw new Error(`不支持的模式值: ${posMode}（仅支持 stealth 或 managed）`);
      }
      if (opts.mode && opts.mode !== posMode) {
        throw new Error(`--set (${opts.mode}) 与位置参数 (${posMode}) 冲突`);
      }
      opts.mode = posMode;
    }
    if (!opts.mode) {
      throw new Error('缺少目标模式，请指定 --set stealth 或 --set managed');
    }
  } else {
    if (!opts.target) {
      throw new Error('缺少必需参数 --target <目录>');
    }
    if (positional.length > 0) {
      throw new Error(`多余的位置参数: ${positional.join(' ')}`);
    }
  }

  return opts;
}

function formatHumanResult(subcommand, res) {
  if (subcommand === 'analyze') {
    const topLevel =
      res.layout && Array.isArray(res.layout.topLevel) ? res.layout.topLevel : [];
    const layoutMarkers = [];
    if (res.layout && res.layout.hasSrcDir) layoutMarkers.push('含源码目录 src/');
    if (res.layout && res.layout.hasTestsDir) layoutMarkers.push('含测试目录');
    if (res.layout && res.layout.hasPackageJson) layoutMarkers.push('含 package.json');
    if (res.layout && res.layout.hasReadme) layoutMarkers.push('含 README');
    const topStr = topLevel.length > 0 ? topLevel.join(', ') : '（空目录）';
    const layoutText =
      layoutMarkers.length > 0 ? `${topStr}（${layoutMarkers.join('、')}）` : topStr;

    console.log(`=== 接续分析报告：${res.repoName} ===`);
    console.log(`- 来源类型：${res.sourceType === 'remote' ? '远程仓库' : '本地目录'}`);
    console.log(`- 项目用途：${res.purpose}`);
    console.log(`- 技术栈：${res.techStack.join('、')}`);
    console.log(`- 目录结构：${layoutText}`);
    console.log(`- 启动命令：${res.commands.dev || '未检测到'} | 测试命令：${res.commands.test || '未检测到'}`);
    console.log(`- 环境缺口：${res.envGaps.length > 0 ? res.envGaps.join('；') : '无'}`);
    console.log(`- 现状问题：${res.existingIssues.length > 0 ? res.existingIssues.join('；') : '无'}`);
    if (res.legacyDocs) {
      const truncNote = res.legacyDocs.truncated
        ? `（共发现 ${res.legacyDocs.totalDiscovered} 份，已省略 ${res.legacyDocs.omittedCount} 份）`
        : '';
      console.log(
        `- 存量文档：${res.legacyDocs.count} 份 Markdown${truncNote}（过时 ${res.legacyDocs.partialCount + res.legacyDocs.staleCount}）| 准文档真相源 ${res.legacyDocs.truthSources.length} 个`
      );
    }
    if (res.gitHistory && res.gitHistory.available) {
      const topMods = res.gitHistory.hotspotFiles.slice(0, 3).map((h) => `${h.path}(${h.commits})`).join(', ') || '无';
      console.log(
        `- Git 历史动机：累计 ${res.gitHistory.commitCount} 次提交，近 ${res.gitHistory.recentCommits.length} 条记录，高频模块 ${topMods}`
      );
    }
    if (res.envWizard && res.envWizard.needed) {
      console.log(
        `- 环境修复向导：需 ${res.envWizard.totalSteps} 步引导补齐（密钥统一 <REDACTED> 脱敏，运行 continue.mjs env-wizard 查看详情）`
      );
    }
    return;
  }
  if (subcommand === 'env-wizard') {
    console.log(`=== 环境 / 依赖 / 密钥修复向导：${res.targetDir} ===`);
    console.log(`- 安全规范：${res.envWizard.secretSafetyRule}`);
    if (!res.envWizard.needed) {
      console.log('✅ 当前未发现阻断性环境、依赖或 .env 配置缺口');
    } else {
      for (const step of res.envWizard.steps) {
        console.log(`${step.step}. [${step.kind}] ${step.title} — ${step.detail}`);
        if (step.command) console.log(`   命令: ${step.command}`);
        if (Array.isArray(step.keysToFill) && step.keysToFill.length > 0) {
          console.log(
            `   变量清单: ${step.keysToFill.map((k) => `${k.key}=${k.suggestedPlaceholder}`).join(', ')}`
          );
        }
      }
    }
    if (res.day0 && Array.isArray(res.day0.day0Diagnostics) && res.day0.day0Diagnostics.length > 0) {
      console.log('- Day-0 运行时诊断：');
      for (const d of res.day0.day0Diagnostics) {
        console.log(`  * [${d.status}] ${d.label || d.id}: ${d.detail}`);
      }
    }
    if (res.thirdParty) {
      console.log('- 第三方服务集成核对清单 (--check-3p)：');
      if (Array.isArray(res.thirdParty.findings) && res.thirdParty.findings.length > 0) {
        for (const f of res.thirdParty.findings) {
          console.log(`  * [${f.severity}] ${f.id} (${f.file}:${f.line}): ${f.title}`);
          if (f.fix) console.log(`    建议: ${f.fix}`);
        }
      } else {
        console.log('  * ✅ 未发现三方服务回调/验签/OSS 安全阻断');
      }
      if (Array.isArray(res.thirdParty.checklist)) {
        for (const cat of res.thirdParty.checklist) {
          if (cat.detected) {
            const providers =
              Array.isArray(cat.providers) && cat.providers.length > 0 ? ` (${cat.providers.join(', ')})` : '';
            console.log(`  📋 ${cat.label}${providers}:`);
            for (const item of cat.items || []) {
              console.log(`     - ${item}`);
            }
          }
        }
      }
    }
    return;
  }
  if (subcommand === 'takeover') {
    console.log(`✅ 接管完成（${res.mode} 模式）：${res.targetDir}`);
    console.log(`- 原始快照：${res.snapshotTag} (${res.snapshotCommit})`);
    console.log(`- 独立分支：${res.workingBranch}（原分支：${res.originalBranch || '无'}）`);
    console.log(`- 交底报告：${res.reportPath}`);
    console.log(`- 基线探测：${res.baselineProbe.status} — ${res.baselineProbe.reason}`);
    return;
  }
  if (subcommand === 'mode') {
    console.log(
      res.changed
        ? `✅ 托管模式已切换：${res.previousMode} -> ${res.mode} (${res.targetDir})`
        : `ℹ️ 当前已处于 ${res.mode} 模式，无需变更 (${res.targetDir})`
    );
    return;
  }
  if (subcommand === 'clean-check') {
    if (res.clean) {
      console.log(`✅ 零污染检查通过：${res.targetDir} 无任何开发助手残留`);
    } else {
      console.log(`❌ 零污染检查未通过（发现 ${res.findings.length} 项残留）：`);
      for (const f of res.findings) {
        console.log(`  - [${f.type}] ${f.path}: ${f.reason}`);
      }
    }
    return;
  }
  if (subcommand === 'shell-off') {
    if (res.clean) {
      console.log(`✅ 已完成一键脱壳清理并通过零污染检查：${res.targetDir}`);
    } else {
      console.log(`❌ 脱壳后仍存在残留（${res.findings.length} 项）：`);
      for (const f of res.findings) {
        console.log(`  - [${f.type}] ${f.path}: ${f.reason}`);
      }
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const subcommand = args[0];
  const wantsJson = args.includes('--json');

  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    printHelp(null);
    process.exit(0);
  }

  const validSubcommands = new Set(['analyze', 'takeover', 'mode', 'env-wizard', 'clean-check', 'shell-off']);
  if (!validSubcommands.has(subcommand)) {
    const msg = `未知子命令: ${subcommand}（使用 --help 查看用法）`;
    if (wantsJson) {
      console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
    } else {
      console.error(`❌ ${msg}`);
    }
    process.exit(1);
  }

  let opts;
  try {
    opts = parseSubcommandArgs(subcommand, args.slice(1));
    let result;
    if (subcommand === 'analyze') {
      result = runAnalyze(opts);
    } else if (subcommand === 'takeover') {
      result = await runTakeover(opts);
    } else if (subcommand === 'mode') {
      result = runMode(opts);
    } else if (subcommand === 'env-wizard') {
      const targetDir = path.resolve(opts.target);
      if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
        throw new Error(`目标目录不存在或不是有效目录: ${opts.target}`);
      }
      const analysis = inspectDirectory(targetDir, targetDir, 'local', path.basename(targetDir), '');
      const day0 = await inspectDay0Environment(targetDir, {
        probeHost: opts.probeHost || undefined,
        skipNet: opts.skipNet || process.env.DEV_COACH_SKIP_NET === '1',
        timeoutMs: 1500,
      });
      const thirdParty = opts.check3p ? buildThirdPartyChecklist(targetDir) : undefined;
      result = {
        ok: true,
        targetDir,
        envGaps: analysis.envGaps,
        envWizard: analysis.envWizard,
        day0,
        ...(thirdParty ? { thirdParty } : {}),
      };
    } else if (subcommand === 'clean-check') {
      result = runCleanCheck(opts.target);
    } else if (subcommand === 'shell-off') {
      result = runShellOff(opts);
    }

    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      formatHumanResult(subcommand, result);
    }
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    const isReadonlyGit = Boolean(err.sandboxReadonlyGit || isReadonlyGitError(err));
    const guidance = err.guidance || (isReadonlyGit ? buildReadonlyGitGuidance('接续/模式操作') : undefined);
    if (wantsJson || (opts && opts.json)) {
      console.log(
        JSON.stringify(
          {
            ok: false,
            error: err.message,
            ...(isReadonlyGit ? { sandboxReadonlyGit: true } : {}),
            ...(guidance ? { guidance } : {}),
          },
          null,
          2
        )
      );
    } else {
      console.error(`❌ ${err.message}`);
      if (guidance && guidance.length > 0) {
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
