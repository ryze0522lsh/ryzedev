import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripAdapterCheatSheet } from '../../../kit/tools/lib/host-render.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
export const IS_WIN = process.platform === 'win32';
export const KIT_SOURCE_ROOT =
  process.env.DEV_COACH_E2E_CLONE_SOURCE && fs.existsSync(process.env.DEV_COACH_E2E_CLONE_SOURCE)
    ? path.resolve(process.env.DEV_COACH_E2E_CLONE_SOURCE)
    : REPO_ROOT;

export const TRACKED_KIT_PATHS = [
  'kit',
  'qa-kit',
  'clients',
  'scripts',
  'docs',
  'package.json',
  'README.md',
  'BOOTSTRAP.md',
  '.gitignore',
  '.gitattributes',
];

let remoteSeedSeq = 0;

export function normLf(text) {
  return String(text || '').replace(/\r\n/g, '\n');
}

export function normalizeSlash(rel) {
  return String(rel || '').replace(/\\/g, '/');
}

export function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function parseJsonStrict(text, context = 'JSON output') {
  const trimmed = String(text || '').trim();
  assert.ok(trimmed.length > 0, `${context}: empty output, expected JSON`);
  try {
    return JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`${context}: invalid JSON (${err.message})\nRaw:\n${trimmed.slice(0, 600)}`);
  }
}

let defaultIsolatedHubDir = null;
let defaultIsolatedEngineDir = null;

function getIsolatedHubDir() {
  if (!defaultIsolatedHubDir) {
    defaultIsolatedHubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dck-hub-isolated-'));
    process.once('exit', () => {
      try {
        fs.rmSync(defaultIsolatedHubDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup failure on exit
      }
    });
  }
  return defaultIsolatedHubDir;
}

function getIsolatedEngineDir() {
  if (!defaultIsolatedEngineDir) {
    defaultIsolatedEngineDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dck-engine-isolated-'));
    process.once('exit', () => {
      try {
        fs.rmSync(defaultIsolatedEngineDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup failure on exit
      }
    });
  }
  return defaultIsolatedEngineDir;
}

export function baseProcessEnv(extra = {}) {
  const hasExtraHub = extra && Object.prototype.hasOwnProperty.call(extra, 'DEV_COACH_HUB_DIR');
  const hasExtraEngine = extra && Object.prototype.hasOwnProperty.call(extra, 'DEV_COACH_ENGINE_DIR');
  const envHub =
    process.env.DEV_COACH_HUB_DIR && process.env.DEV_COACH_HUB_DIR.trim()
      ? process.env.DEV_COACH_HUB_DIR
      : null;
  const envEngine =
    process.env.DEV_COACH_ENGINE_DIR && process.env.DEV_COACH_ENGINE_DIR.trim()
      ? process.env.DEV_COACH_ENGINE_DIR
      : null;
  return {
    ...process.env,
    ...(hasExtraHub ? {} : { DEV_COACH_HUB_DIR: envHub || getIsolatedHubDir() }),
    ...(hasExtraEngine ? {} : { DEV_COACH_ENGINE_DIR: envEngine || getIsolatedEngineDir() }),
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    ...extra,
  };
}

function chmodRecursiveWritable(targetPath) {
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

export function makeTempDir(prefix = 'dck-e2e-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export async function withTempDir(prefixOrFn, maybeFn) {
  const prefix = typeof prefixOrFn === 'string' ? prefixOrFn : 'dck-e2e-';
  const fn = typeof prefixOrFn === 'function' ? prefixOrFn : maybeFn;
  if (typeof fn !== 'function') {
    throw new TypeError('withTempDir requires a callback function');
  }
  const dir = makeTempDir(prefix);
  try {
    return await fn(dir);
  } finally {
    rmDirRobust(dir);
  }
}

export function killProcessTree(child) {
  if (!child || child.pid == null) return Promise.resolve();
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const timer = setTimeout(finish, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      finish();
    });
    try {
      if (IS_WIN) {
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
        killer.on('error', () => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        });
        killer.unref();
      } else {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        setTimeout(() => {
          if (done) return;
          try {
            if (child.exitCode === null && child.signalCode === null) {
              child.kill('SIGKILL');
            }
          } catch {
            // ignore
          }
        }, 400).unref();
      }
    } catch {
      clearTimeout(timer);
      finish();
    }
  });
}

export const stopProcess = killProcessTree;

export function runAsync(cmd, args = [], opts = {}) {
  const {
    cwd = REPO_ROOT,
    env = {},
    timeout = 45000,
    expectFailure = false,
    raw = false,
    shell = false,
  } = opts;
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env: baseProcessEnv(env),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell,
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;
    let timedOut = false;
    let timer = null;

    if (timeout > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        killProcessTree(child).finally(() => {
          if (settled) return;
          settled = true;
          const stdout = Buffer.concat(stdoutChunks).toString('utf8');
          const stderr = Buffer.concat(stderrChunks).toString('utf8');
          const err = new Error(
            `Timeout (${timeout}ms) running ${cmd} ${args.join(' ')} in ${cwd}\n${stdout}\n${stderr}`.trim()
          );
          err.timedOut = true;
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
        });
      }, timeout);
    }

    child.stdout.on('data', (c) => stdoutChunks.push(c));
    child.stderr.on('data', (c) => stderrChunks.push(c));
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(new Error(`Process error running ${cmd} ${args.join(' ')}: ${err.message}`));
    });
    child.on('close', (code) => {
      if (settled || timedOut) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const status = typeof code === 'number' ? code : 1;
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      const combined = `${stdout}\n${stderr}`.trim();
      const durationMs = Date.now() - startedAt;

      if (!raw) {
        if (expectFailure) {
          if (status === 0) {
            reject(
              new Error(`Expected non-zero exit but got 0: ${cmd} ${args.join(' ')}\nStdout:\n${stdout}`)
            );
            return;
          }
        } else if (status !== 0) {
          reject(
            new Error(`Command failed (exit ${status}): ${cmd} ${args.join(' ')} in ${cwd}\n${combined}`)
          );
          return;
        }
      }
      resolve({ status, stdout, stderr, combined, durationMs });
    });
  });
}

export function runNodeAsync(scriptPath, args = [], opts = {}) {
  const normalizedOpts = typeof opts === 'string' ? { cwd: opts } : opts;
  return runAsync(process.execPath, [scriptPath, ...args], normalizedOpts);
}

export function runGitAsync(cwdOrArgs, argsOrCwd, maybeOpts = {}) {
  if (Array.isArray(cwdOrArgs)) {
    return runAsync('git', ['-c', 'core.quotepath=false', ...cwdOrArgs], {
      cwd: argsOrCwd || REPO_ROOT,
      ...maybeOpts,
    });
  }
  return runAsync('git', ['-c', 'core.quotepath=false', ...(argsOrCwd || [])], {
    cwd: cwdOrArgs || REPO_ROOT,
    ...maybeOpts,
  });
}

function resolveSyncArgs(cwdOrOpts, maybeOpts) {
  if (cwdOrOpts && typeof cwdOrOpts === 'object') {
    return { cwd: cwdOrOpts.cwd || REPO_ROOT, opts: cwdOrOpts };
  }
  return { cwd: cwdOrOpts || REPO_ROOT, opts: maybeOpts || {} };
}

export function runNode(scriptPath, args = [], cwdOrOpts = REPO_ROOT, maybeOpts = {}) {
  const { cwd, opts } = resolveSyncArgs(cwdOrOpts, maybeOpts);
  const { expectFailure = false, env = {}, timeout = 45000 } = opts;
  const startedAt = Date.now();
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: baseProcessEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
    windowsHide: true,
  });
  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  const combined = `${stdout}\n${stderr}`.trim();
  const durationMs = Date.now() - startedAt;
  if (res.error) {
    throw new Error(`Process error running ${scriptPath} ${args.join(' ')}: ${res.error.message}`);
  }
  if (expectFailure) {
    if (res.status === 0) {
      throw new Error(
        `Expected non-zero exit but got 0: node ${scriptPath} ${args.join(' ')}\nStdout:\n${stdout}`
      );
    }
    return { status: res.status, stdout, stderr, combined, durationMs };
  }
  if (res.status !== 0) {
    throw new Error(
      `Command failed (exit ${res.status}): node ${scriptPath} ${args.join(' ')} in ${cwd}\n${combined}`
    );
  }
  return { status: res.status, stdout, stderr, combined, durationMs };
}

export function runNodeRaw(scriptPath, args = [], cwdOrOpts = REPO_ROOT, maybeOpts = {}) {
  const { cwd, opts } = resolveSyncArgs(cwdOrOpts, maybeOpts);
  const { env = {}, timeout = 45000 } = opts;
  const startedAt = Date.now();
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: baseProcessEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
    windowsHide: true,
  });
  if (res.error) {
    throw new Error(`Process error running ${scriptPath} ${args.join(' ')}: ${res.error.message}`);
  }
  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  return {
    status: res.status,
    stdout,
    stderr,
    combined: `${stdout}\n${stderr}`.trim(),
    durationMs: Date.now() - startedAt,
  };
}

export function runGit(cwdOrArgs, argsOrCwd, maybeOpts = {}) {
  const cwd = Array.isArray(cwdOrArgs) ? argsOrCwd || REPO_ROOT : cwdOrArgs || REPO_ROOT;
  const args = Array.isArray(cwdOrArgs) ? cwdOrArgs : argsOrCwd || [];
  const opts = maybeOpts || {};
  const { expectFailure = false, env = {}, timeout = 45000 } = opts;
  const startedAt = Date.now();
  const res = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: baseProcessEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
    windowsHide: true,
  });
  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  const combined = `${stdout}\n${stderr}`.trim();
  const durationMs = Date.now() - startedAt;
  if (res.error) {
    throw new Error(`Git process error (${args.join(' ')}): ${res.error.message}`);
  }
  if (expectFailure) {
    if (res.status === 0) {
      throw new Error(`Expected git failure but exited 0: git ${args.join(' ')}`);
    }
    return { status: res.status, stdout, stderr, combined, durationMs };
  }
  if (res.status !== 0) {
    throw new Error(`Git failed (exit ${res.status}): git ${args.join(' ')} in ${cwd}\n${combined}`);
  }
  return { status: res.status, stdout, stderr, combined, durationMs };
}

export function toolPath(targetDir, name) {
  return path.join(targetDir, '.dev-coach', 'scripts', name);
}

export function runTool(targetDir, toolName, args = [], options = {}) {
  return runNode(toolPath(targetDir, toolName), args, targetDir, options);
}

export function runToolRaw(targetDir, toolName, args = [], options = {}) {
  return runNodeRaw(toolPath(targetDir, toolName), args, targetDir, options);
}

export function runToolAsync(targetDir, toolName, args = [], options = {}) {
  return runNodeAsync(toolPath(targetDir, toolName), args, { cwd: targetDir, ...options });
}

export function writeTextFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

export function readTextFile(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

export function writeTreeFiles(baseDir, filesMap) {
  for (const [rel, content] of Object.entries(filesMap || {})) {
    writeTextFile(path.join(baseDir, rel), content);
  }
}

export function snapshotTree(rootDir, skipTopNames = new Set()) {
  const result = new Map();
  if (!fs.existsSync(rootDir)) return result;
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = normalizeSlash(path.relative(rootDir, full));
      if (dir === rootDir && skipTopNames.has(entry.name)) continue;
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        result.set(rel, sha256File(full));
      }
    }
  };
  walk(rootDir);
  return result;
}

export function assertSnapshotsEqual(before, after, label) {
  assert.deepEqual([...after.entries()], [...before.entries()], `${label}: 目录文件集或内容发生非预期变化`);
}

export function parseFrontmatter(raw) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
  assert.ok(m, 'Missing YAML frontmatter');
  return { fm: m[1], body: m[2] };
}

export function countSourceSkills(repoRoot = KIT_SOURCE_ROOT) {
  const countDir = (rel) => {
    const full = path.join(repoRoot, rel);
    if (!fs.existsSync(full)) return 0;
    return fs.readdirSync(full, { withFileTypes: true }).filter((d) => d.isDirectory()).length;
  };
  return countDir('kit/skills') + countDir('qa-kit/skills');
}

export function parseTomlViaPython(tomlPath, context = 'TOML') {
  for (const bin of ['python', 'python3']) {
    const check = spawnSync(bin, ['-c', 'import tomllib'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    if (check.error || check.status !== 0) {
      continue;
    }
    const res = spawnSync(
      bin,
      ['-c', 'import json, sys, tomllib; print(json.dumps(tomllib.load(open(sys.argv[1], "rb"))))', tomlPath],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      }
    );
    assert.equal(
      res.status,
      0,
      `${context}: Python tomllib rejected TOML:\n${res.stderr || res.stdout}\nFile:\n${fs.readFileSync(tomlPath, 'utf8')}`
    );
    return parseJsonStrict(res.stdout, `${context} tomllib output`);
  }
  return null;
}

export function createGitRepo(dir, files = {}, opts = {}) {
  const {
    branch = 'main',
    initialCommit = true,
    commits = true,
    dirtyFiles = {},
    untrackedFiles = {},
    excludeLines = [],
    detached = false,
  } = opts;
  const shouldCommit = initialCommit && commits;
  fs.mkdirSync(dir, { recursive: true });
  runGit(dir, ['init']);
  runGit(dir, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
  writeTreeFiles(dir, files);
  if (shouldCommit) {
    runGit(dir, ['add', '-A']);
    runGit(dir, ['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '--allow-empty', '-m', 'init']);
  }
  if (Object.keys(dirtyFiles).length > 0) {
    writeTreeFiles(dir, dirtyFiles);
  }
  if (Object.keys(untrackedFiles).length > 0) {
    writeTreeFiles(dir, untrackedFiles);
  }
  if (excludeLines.length > 0) {
    const excludePath = path.join(dir, '.git', 'info', 'exclude');
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    const prev = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    const prefix = prev && !prev.endsWith('\n') ? '\n' : '';
    fs.writeFileSync(excludePath, `${prev}${prefix}${excludeLines.join('\n')}\n`, 'utf8');
  }
  if (detached && shouldCommit) {
    runGit(dir, ['checkout', '--detach', 'HEAD']);
  }
  return dir;
}

export async function createGitRepoAsync(dir, files = {}, opts = {}) {
  const {
    branch = 'main',
    initialCommit = true,
    commits = true,
    dirtyFiles = {},
    untrackedFiles = {},
    excludeLines = [],
    detached = false,
  } = opts;
  const shouldCommit = initialCommit && commits;
  fs.mkdirSync(dir, { recursive: true });
  await runGitAsync(dir, ['init']);
  await runGitAsync(dir, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
  writeTreeFiles(dir, files);
  if (shouldCommit) {
    await runGitAsync(dir, ['add', '-A']);
    await runGitAsync(dir, [
      '-c',
      'user.name=E2E',
      '-c',
      'user.email=e2e@local',
      'commit',
      '--allow-empty',
      '-m',
      'init',
    ]);
  }
  if (Object.keys(dirtyFiles).length > 0) {
    writeTreeFiles(dir, dirtyFiles);
  }
  if (Object.keys(untrackedFiles).length > 0) {
    writeTreeFiles(dir, untrackedFiles);
  }
  if (excludeLines.length > 0) {
    const excludePath = path.join(dir, '.git', 'info', 'exclude');
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    const prev = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    const prefix = prev && !prev.endsWith('\n') ? '\n' : '';
    fs.writeFileSync(excludePath, `${prev}${prefix}${excludeLines.join('\n')}\n`, 'utf8');
  }
  if (detached && shouldCommit) {
    await runGitAsync(dir, ['checkout', '--detach', 'HEAD']);
  }
  return dir;
}

export function createGitRepoFixture(dir, opts = {}) {
  const { files = { 'README.md': '# Demo\n' }, commits = true, ...rest } = opts;
  createGitRepo(dir, files, { commits, ...rest });
  const headSha = commits ? runGit(dir, ['rev-parse', 'HEAD']).stdout.trim() : null;
  return { dir, headSha };
}

function buildBareRemoteInDir(baseDir, name, opts = {}) {
  const { branch = 'main', files = { 'README.md': '# Remote Repo\n' } } = opts;
  remoteSeedSeq += 1;
  const seedDir = path.join(baseDir, `_seed_${name}_${remoteSeedSeq}`);
  const bareDir = path.join(baseDir, `${name}.git`);
  fs.mkdirSync(bareDir, { recursive: true });
  runGit(bareDir, ['init', '--bare']);
  runGit(bareDir, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
  const { headSha } = createGitRepoFixture(seedDir, { branch, files, commits: true });
  const bareUrl = pathToFileURL(bareDir).href;
  runGit(seedDir, ['remote', 'add', 'origin', bareUrl]);
  runGit(seedDir, ['push', 'origin', `${branch}:${branch}`]);
  return {
    bareDir,
    bareUrl,
    branch,
    headSha,
  };
}

export async function createBareRemoteFixture(prefixOrBaseDir, fnOrName, opts = {}) {
  if (typeof fnOrName === 'function') {
    const prefix = typeof prefixOrBaseDir === 'string' ? prefixOrBaseDir : 'dck-remote-';
    return withTempDir(prefix, async (tmpDir) => {
      const fixture = buildBareRemoteInDir(tmpDir, 'remote', opts);
      return fnOrName({ ...fixture, tmpDir });
    });
  }
  return buildBareRemoteInDir(prefixOrBaseDir, fnOrName || 'remote', opts);
}

export function prepareCloneSource(tmpRoot) {
  if (process.env.DEV_COACH_E2E_CLONE_SOURCE && fs.existsSync(process.env.DEV_COACH_E2E_CLONE_SOURCE)) {
    return path.resolve(process.env.DEV_COACH_E2E_CLONE_SOURCE);
  }
  const dirty = runGit(REPO_ROOT, ['status', '--porcelain', '--', ...TRACKED_KIT_PATHS]).stdout.trim();
  if (!dirty) {
    return REPO_ROOT;
  }
  const stageRepo = path.join(tmpRoot, '_kit-source-snapshot');
  fs.mkdirSync(stageRepo, { recursive: true });
  for (const rel of TRACKED_KIT_PATHS) {
    const src = path.join(REPO_ROOT, rel);
    const dest = path.join(stageRepo, rel);
    if (fs.existsSync(src)) {
      fs.cpSync(src, dest, { recursive: true });
    }
  }
  runGit(stageRepo, ['init']);
  runGit(stageRepo, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  runGit(stageRepo, ['add', '-A']);
  runGit(stageRepo, ['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '-m', 'E2E snapshot']);
  return stageRepo;
}

export function createCopySourceAndBareRemote(kitSourceDir, rootDir) {
  const workCopy = path.join(rootDir, 'kit-work-copy');
  const bareDir = path.join(rootDir, 'kit-bare-remote.git');
  fs.mkdirSync(workCopy, { recursive: true });
  for (const rel of TRACKED_KIT_PATHS) {
    const src = path.join(kitSourceDir, rel);
    if (fs.existsSync(src)) {
      fs.cpSync(src, path.join(workCopy, rel), { recursive: true });
    }
  }
  runGit(workCopy, ['init']);
  runGit(workCopy, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  runGit(workCopy, ['add', '-A']);
  runGit(workCopy, ['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '-m', 'v1']);
  runGit(rootDir, ['clone', '--bare', workCopy, bareDir]);
  const bareUrl = pathToFileURL(bareDir).href;
  runGit(workCopy, ['remote', 'add', 'origin', bareUrl]);
  return { workCopy, bareDir, bareUrl };
}

export function pushCommitToBareRemote(workCopy, relPath, content, message = 'update') {
  writeTextFile(path.join(workCopy, relPath), content);
  runGit(workCopy, ['add', '-A']);
  runGit(workCopy, ['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '-m', message]);
  runGit(workCopy, ['push', 'origin', 'HEAD:refs/heads/main']);
}

function resolveBootstrapInvocation(firstArg, secondArg, thirdArg) {
  if (
    typeof firstArg === 'string' &&
    typeof secondArg === 'string' &&
    fs.existsSync(path.join(firstArg, 'scripts', 'bootstrap.mjs'))
  ) {
    const options = thirdArg && typeof thirdArg === 'object' && !Array.isArray(thirdArg) ? thirdArg : {};
    const agents = Array.isArray(options.agents)
      ? options.agents
      : typeof options.agents === 'string'
        ? options.agents.split(',').map((s) => s.trim()).filter(Boolean)
        : ['cursor', 'codex'];
    const args = ['--target', secondArg, '--agents', agents.join(',')];
    if (options.projectName) args.push('--project-name', options.projectName);
    if (options.source) args.push('--source', options.source);
    if (options.branch) args.push('--branch', options.branch);
    if (options.commandStyle) args.push('--command-style', options.commandStyle);
    if (Array.isArray(options.extraArgs)) args.push(...options.extraArgs);
    return {
      kitSource: firstArg,
      args,
      expectFailure: Boolean(options.expectFailure),
      timeout: options.timeout,
    };
  }

  const targetDir = firstArg;
  const agentsList = Array.isArray(secondArg)
    ? secondArg
    : typeof secondArg === 'string' && secondArg.trim()
      ? secondArg.split(',').map((s) => s.trim()).filter(Boolean)
      : ['cursor', 'codex'];

  let kitSource = KIT_SOURCE_ROOT;
  let expectFailure = false;
  let timeout;
  const extra = [];
  if (Array.isArray(thirdArg)) {
    extra.push(...thirdArg);
  } else if (thirdArg && typeof thirdArg === 'object') {
    if (thirdArg.kitSource) kitSource = thirdArg.kitSource;
    if (thirdArg.projectName) extra.push('--project-name', thirdArg.projectName);
    if (thirdArg.source) extra.push('--source', thirdArg.source);
    if (thirdArg.branch) extra.push('--branch', thirdArg.branch);
    if (thirdArg.commandStyle) extra.push('--command-style', thirdArg.commandStyle);
    if (Array.isArray(thirdArg.extraArgs)) extra.push(...thirdArg.extraArgs);
    expectFailure = Boolean(thirdArg.expectFailure);
    timeout = thirdArg.timeout;
  }

  return {
    kitSource,
    args: ['--target', targetDir, '--agents', agentsList.join(','), ...extra],
    expectFailure,
    timeout,
  };
}

export function bootstrapRepo(targetDirOrKitSource, agentsOrTarget, extraArgsOrOpts = []) {
  const { kitSource, args, expectFailure, timeout } = resolveBootstrapInvocation(
    targetDirOrKitSource,
    agentsOrTarget,
    extraArgsOrOpts
  );
  return runNode(path.join(kitSource, 'scripts', 'bootstrap.mjs'), args, kitSource, {
    expectFailure,
    ...(timeout ? { timeout } : {}),
  });
}

export function bootstrapRepoAsync(targetDirOrKitSource, agentsOrTarget, extraArgsOrOpts = []) {
  const { kitSource, args, expectFailure, timeout } = resolveBootstrapInvocation(
    targetDirOrKitSource,
    agentsOrTarget,
    extraArgsOrOpts
  );
  return runNodeAsync(path.join(kitSource, 'scripts', 'bootstrap.mjs'), args, {
    cwd: kitSource,
    expectFailure,
    ...(timeout ? { timeout } : {}),
  });
}

export function verifyCommonFiles(projDir, expectedAdapters = ['cursor', 'codex'], kitSource = KIT_SOURCE_ROOT) {
  assert.ok(fs.existsSync(path.join(projDir, 'AGENTS.md')), '缺少 AGENTS.md');
  const agentsContent = fs.readFileSync(path.join(projDir, 'AGENTS.md'), 'utf8');
  assert.ok(agentsContent.includes('<!-- dev-coach:start -->'), 'AGENTS.md 缺少 dev-coach 起始标记');
  assert.ok(agentsContent.includes('<!-- dev-coach:end -->'), 'AGENTS.md 缺少 dev-coach 结束标记');
  assert.ok(agentsContent.includes('<!-- qa-coach:start -->'), 'AGENTS.md 缺少 qa-coach 起始标记');
  assert.ok(agentsContent.includes('<!-- qa-coach:end -->'), 'AGENTS.md 缺少 qa-coach 结束标记');
  assert.ok(
    agentsContent.includes('/dc-ceshijiaofu') && agentsContent.includes('/dc-qa'),
    'AGENTS.md 缺少 /dc-ceshijiaofu / /dc-qa 说明'
  );

  for (const rel of [
    '.dev-coach/state.json',
    '.dev-coach/manifest.json',
    '.dev-coach/scripts/doctor.mjs',
    '.dev-coach/scripts/spec-check.mjs',
    '.dev-coach/scripts/checkpoint.mjs',
    '.dev-coach/scripts/board.mjs',
    '.dev-coach/scripts/progress.mjs',
    '.dev-coach/scripts/continue.mjs',
    '.dev-coach/scripts/update.mjs',
    '.dev-coach/scripts/command-style.mjs',
    '.dev-coach/scripts/doc-sync.mjs',
    '.dev-coach/scripts/worktree.mjs',
    '.dev-coach/scripts/legacy-archive.mjs',
    '.dev-coach/scripts/lib/constants.mjs',
    '.dev-coach/scripts/lib/fs-git.mjs',
    '.dev-coach/scripts/lib/toml.mjs',
    '.dev-coach/scripts/lib/spec.mjs',
    '.dev-coach/scripts/qa-check.mjs',
    'specs/project.md',
    'specs/backlog.md',
    'specs/glossary.md',
    'specs/adr.md',
    'specs/current/README.md',
    'specs/active/README.md',
    'specs/archive/README.md',
    'qa/reports/README.md',
  ]) {
    assert.ok(fs.existsSync(path.join(projDir, rel)), `缺少部署文件: ${rel}`);
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(projDir, '.dev-coach/manifest.json'), 'utf8'));
  const manifestFiles = manifest.files || {};
  for (const key of [
    'AGENTS.md#dev-coach',
    'AGENTS.md#qa-coach',
    '.dev-coach/scripts/progress.mjs',
    '.dev-coach/scripts/command-style.mjs',
    '.dev-coach/scripts/doc-sync.mjs',
    '.dev-coach/scripts/worktree.mjs',
    '.dev-coach/scripts/qa-check.mjs',
    '.dev-coach/scripts/update.mjs',
    '.dev-coach/scripts/legacy-archive.mjs',
    '.dev-coach/scripts/lib/constants.mjs',
    '.dev-coach/scripts/lib/fs-git.mjs',
    '.dev-coach/scripts/lib/toml.mjs',
    '.dev-coach/scripts/lib/spec.mjs',
  ]) {
    assert.ok(manifestFiles[key], `manifest 缺少 ${key}`);
  }

  const hasCursor = expectedAdapters.includes('cursor');
  const hasCodex = expectedAdapters.includes('codex');
  const expectedSkillCount = countSourceSkills(kitSource) + 5;

  assert.equal(fs.existsSync(path.join(projDir, '.cursor')), hasCursor, '.cursor 存在性不符合预期');
  assert.equal(fs.existsSync(path.join(projDir, '.codex')), hasCodex, '.codex 存在性不符合预期');

  if (hasCursor) {
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/rules/dev-coach.mdc')), '缺少 Cursor dev-coach.mdc');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/rules/qa-coach.mdc')), '缺少 Cursor qa-coach.mdc');
    for (const cmd of [
      'dc-init.md',
      'dc-tongbu.md',
      'dc-sync.md',
      'dc-ceshijiaofu.md',
      'dc-qa.md',
      'dc-gengxin.md',
      'dc-update.md',
    ]) {
      assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands', cmd)), `缺少 Cursor 命令 ${cmd}`);
      assert.ok(manifestFiles[`.cursor/commands/${cmd}`], `manifest 缺少 .cursor/commands/${cmd}`);
    }
    assert.equal(fs.readdirSync(path.join(projDir, '.cursor/commands')).length, 11, 'Cursor 命令数量应为 11');
    for (const skill of [
      'dc-init',
      '08-subagent-dispatch',
      'dc-tongbu',
      'dc-sync',
      'dc-ceshijiaofu',
      'dc-qa',
      'dc-gengxin',
      'dc-update',
    ]) {
      assert.ok(fs.existsSync(path.join(projDir, '.cursor/skills', skill, 'SKILL.md')), `缺少 Cursor ${skill}`);
    }
    for (const role of ['coach-manager', 'coach-explorer', 'coach-worker', 'coach-verifier']) {
      const relAgent = `.cursor/agents/${role}.md`;
      assert.ok(fs.existsSync(path.join(projDir, relAgent)), `缺少 Cursor 子分身 ${relAgent}`);
      assert.ok(manifestFiles[relAgent], `manifest 缺少 ${relAgent}`);
    }
    assert.equal(
      fs.readdirSync(path.join(projDir, '.cursor/skills')).length,
      expectedSkillCount,
      `Cursor 技能数量应为 ${expectedSkillCount}`
    );
  }

  if (hasCodex) {
    assert.ok(fs.existsSync(path.join(projDir, '.codex/config.toml')), '缺少 Codex config.toml');
    for (const skill of [
      'dc-init',
      '08-subagent-dispatch',
      'dc-tongbu',
      'dc-sync',
      'dc-ceshijiaofu',
      'dc-qa',
      'dc-gengxin',
      'dc-update',
    ]) {
      assert.ok(fs.existsSync(path.join(projDir, '.codex/skills', skill, 'SKILL.md')), `缺少 Codex ${skill}`);
    }
    for (const role of ['coach-manager', 'coach-explorer', 'coach-worker', 'coach-verifier']) {
      const relAgent = `.codex/agents/${role}.toml`;
      assert.ok(fs.existsSync(path.join(projDir, relAgent)), `缺少 Codex 子分身 ${relAgent}`);
      assert.ok(manifestFiles[relAgent], `manifest 缺少 ${relAgent}`);
    }
    assert.equal(
      fs.readdirSync(path.join(projDir, '.codex/skills')).length,
      expectedSkillCount,
      `Codex 技能数量应为 ${expectedSkillCount}`
    );
  }

  if (hasCursor && hasCodex) {
    for (const skillName of ['dc-init', '02-spec-propose', '03-spec-apply', 'dc-analyze', 'dc-qa']) {
      const cursorRaw = normLf(fs.readFileSync(path.join(projDir, `.cursor/skills/${skillName}/SKILL.md`), 'utf8'));
      const codexRaw = normLf(fs.readFileSync(path.join(projDir, `.codex/skills/${skillName}/SKILL.md`), 'utf8'));
      assert.equal(
        normLf(stripAdapterCheatSheet(cursorRaw)),
        normLf(stripAdapterCheatSheet(codexRaw)),
        `Cursor 与 Codex 的 ${skillName}/SKILL.md 核心正文必须一致`
      );
      if (skillName !== '02-spec-propose') {
        assert.ok(cursorRaw.includes('Cursor 速查') && cursorRaw.includes('/dc-init'), `Cursor ${skillName}/SKILL.md 缺少 Cursor 速查`);
        assert.ok(codexRaw.includes('Codex CLI 速查') && codexRaw.includes('$dc-init'), `Codex ${skillName}/SKILL.md 缺少 Codex 速查`);
      }
    }
  }
}

export function writeSpecStages(targetDir, slug, opts = {}) {
  const {
    briefApproved = true,
    category = 'ui',
    prototypeApproved = true,
    createPrototypeHtml = category === 'ui',
    prototypeHtmlContent = '<!doctype html><html><body><h1>UI Prototype</h1></body></html>',
    architectureApproved = true,
    milestoneApproved = true,
    milestoneIncludeReqs = true,
    milestoneIncludeTasks = true,
    planWithSlices = true,
    createChanges = true,
  } = opts;

  const base = path.join(targetDir, 'specs', 'active', slug);
  fs.mkdirSync(base, { recursive: true });

  if (opts.includeBrief !== false) {
    writeTextFile(
      path.join(base, 'brief.md'),
      `# 需求简报: ${slug}\n\n状态: ${briefApproved ? '已确认' : '待确认'}\n\n- 目标: 验证核心流程\n`
    );
  }
  if (opts.includePrototype !== false) {
    const catLabel = category === 'ui' ? '界面类' : '非界面类';
    writeTextFile(
      path.join(base, 'prototype.md'),
      `# 原型方案: ${slug}\n\n项目类型: ${catLabel}\n状态: ${prototypeApproved ? '已确认' : '待确认'}\n\n## 交互与流程说明\n- 主流程输入 -> 处理 -> 输出\n`
    );
    if (createPrototypeHtml) {
      writeTextFile(path.join(base, 'prototype.html'), prototypeHtmlContent);
    }
  }
  if (opts.includeArchitecture !== false) {
    writeTextFile(
      path.join(base, 'architecture.md'),
      `# 架构方案: ${slug}\n\n状态: ${architectureApproved ? '已确认' : '待确认'}\n\n## 通俗架构说明\n- 入口层负责交互，服务层负责业务规则，存储层负责状态落盘。\n`
    );
  }
  if (opts.includeMilestone !== false) {
    const lines = [`# 里程碑方案 M1: ${slug}`, '', `状态: ${milestoneApproved ? '已确认' : '待确认'}`, ''];
    if (milestoneIncludeReqs) {
      lines.push('## 本里程碑解决的需求', '- R1: 核心功能闭环与验收标准达成', '');
    }
    if (milestoneIncludeTasks) {
      lines.push(
        '## 本里程碑开启的开发任务',
        '- T1 (Wave 1, 范围: `src/core.js`): 实现核心业务逻辑',
        '- T2 (Wave 2, 依赖 T1, 范围: `src/cli.js`): 接入命令行入口',
        ''
      );
    }
    writeTextFile(path.join(base, 'milestone.md'), lines.join('\n'));
  }
  if (opts.includePlan !== false) {
    writeTextFile(
      path.join(base, 'plan.md'),
      planWithSlices
        ? `# 开发任务拆解: ${slug}\n\n- [ ] T1: 实现核心业务逻辑\n- [ ] T2: 接入命令行入口\n`
        : `# 开发任务拆解: ${slug}\n\n纯文字说明，不包含任务勾选切片。\n`
    );
  }
  if (createChanges) {
    writeTextFile(path.join(base, 'changes.md'), `# 变更记录: ${slug}\n\n- 待开发开始后记录。\n`);
  }
  return base;
}

export function assertDoctorFlaggedIssue(rawResult, keywords = [], options = {}) {
  const { expectCodexNestingNotReady = false } = options;
  const parsed = parseJsonStrict(rawResult.stdout, 'doctor.mjs --json');
  const checks = Array.isArray(parsed.checks) ? parsed.checks : [];
  const flaggedChecks = checks.filter(
    (c) =>
      c &&
      (c.ok === false ||
        c.passed === false ||
        c.status === 'fail' ||
        c.status === 'failed' ||
        c.status === 'warn' ||
        c.status === 'warning')
  );
  const hasFailedStatus = rawResult.status !== 0 || parsed.ok === false;
  assert.ok(
    hasFailedStatus || flaggedChecks.length > 0,
    `Expected doctor.mjs --json to flag an issue, got: ${JSON.stringify(parsed).slice(0, 500)}`
  );
  if (keywords.length > 0) {
    const hasMatchingFlaggedCheck = flaggedChecks.some((c) => {
      const itemText = [c.id, c.name, c.label, c.detail, c.message]
        .filter((v) => v !== undefined && v !== null)
        .map((v) => String(v).toLowerCase())
        .join(' ');
      return keywords.some((kw) => itemText.includes(kw.toLowerCase()));
    });
    assert.ok(
      hasMatchingFlaggedCheck,
      `Expected a flagged check item in doctor.mjs --json matching one of [${keywords.join(', ')}], got flaggedChecks=${JSON.stringify(flaggedChecks).slice(0, 500)}`
    );
  }
  if (expectCodexNestingNotReady) {
    assert.ok(
      parsed.codexNesting && typeof parsed.codexNesting === 'object',
      `Expected parsed.codexNesting object, got: ${JSON.stringify(parsed).slice(0, 400)}`
    );
    assert.equal(
      parsed.codexNesting.nestingReady,
      false,
      `Expected parsed.codexNesting.nestingReady === false, got: ${JSON.stringify(parsed.codexNesting)}`
    );
  }
  return parsed;
}

export function assertStealthKitCleanInGitStatus(repoDir, allowedDirtyRelPaths = []) {
  const raw = runGit(repoDir, ['status', '--porcelain', '-uall', '-z']).stdout;
  if (!raw) {
    assert.equal(allowedDirtyRelPaths.length, 0, '预期存在未提交用户文件，但 git status 为空');
    return;
  }
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const tokens = raw.split('\0');
  const dirtyPaths = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const status = token.slice(0, 2);
    dirtyPaths.push(norm(token.slice(3)));
    if (status[0] === 'R' || status[0] === 'C') {
      i += 1;
      if (tokens[i]) dirtyPaths.push(norm(tokens[i]));
    }
  }
  const kitPrefixes = ['.dev-coach', '.cursor', '.codex', 'specs', 'qa', '.dev-coach-tmp', 'AGENTS.md'];
  for (const filePath of dirtyPaths) {
    for (const kp of kitPrefixes) {
      if (filePath === kp || filePath.startsWith(`${kp}/`)) {
        throw new Error(`隐身托管模式下 git status 出现套件文件污染: ${filePath}`);
      }
    }
  }
  if (allowedDirtyRelPaths.length === 0) {
    throw new Error(`预期 git status 完全干净，实际存在:\n${dirtyPaths.join('\n')}`);
  }
  const dirtySet = new Set(dirtyPaths);
  const allowedSet = new Set(allowedDirtyRelPaths.map(norm));
  for (const rel of allowedSet) {
    assert.ok(
      dirtySet.has(rel),
      `预期保留的用户未提交改动 ${rel} 未出现在 git status:\n${dirtyPaths.join('\n')}`
    );
  }
  const unexpected = dirtyPaths.filter((p) => !allowedSet.has(p));
  assert.deepEqual(
    unexpected,
    [],
    `预期仅保留指定用户未提交改动，但存在额外未预期改动:\n${unexpected.join('\n')}`
  );
}

export function computeContinueCacheKey(sourceDir) {
  let canonical;
  if (typeof sourceDir === 'string') {
    const trimmed = sourceDir.trim();
    if (/^(https?|ssh|git|file):\/\//i.test(trimmed)) {
      canonical = trimmed;
    } else {
      const abs = path.resolve(trimmed);
      let real = abs;
      try {
        real = fs.realpathSync(abs);
      } catch {
        // use resolved path if missing
      }
      canonical = IS_WIN ? real.toLowerCase() : real;
    }
  } else {
    return null;
  }
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function trackContinueCacheKey(sourceDirOrPayload, keysSet = null) {
  let key = null;
  if (sourceDirOrPayload && typeof sourceDirOrPayload === 'object') {
    if (typeof sourceDirOrPayload.cacheKey === 'string' && sourceDirOrPayload.cacheKey) {
      key = sourceDirOrPayload.cacheKey;
    }
  } else if (typeof sourceDirOrPayload === 'string' && sourceDirOrPayload.trim()) {
    key = computeContinueCacheKey(sourceDirOrPayload);
  }
  if (key && keysSet && typeof keysSet.add === 'function') {
    keysSet.add(key);
  }
  return key;
}

export function cleanupTrackedCacheKeys(keys) {
  if (!keys) return;
  const cacheDir = path.join(os.tmpdir(), 'dev-coach-continue-cache');
  for (const key of keys) {
    if (typeof key !== 'string' || !/^[a-f0-9]{16}$/i.test(key)) continue;
    const cacheFile = path.join(cacheDir, `${key}.json`);
    if (fs.existsSync(cacheFile)) {
      fs.rmSync(cacheFile, { force: true });
    }
  }
}

export function probeFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

export function listenOnPort(port) {
  return new Promise((resolve, reject) => {
    const s = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('occupied');
    });
    s.once('error', reject);
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
}

export async function closeServers(servers) {
  for (const s of servers) {
    if (!s) continue;
    await new Promise((resolve) => s.close(() => resolve()));
  }
}

export async function reserveConsecutivePorts(startPort, count) {
  for (let base = startPort; base + count - 1 <= 65534; base += 1) {
    const held = [];
    let ok = true;
    for (let offset = 0; offset < count; offset += 1) {
      try {
        held.push({ server: await listenOnPort(base + offset), port: base + offset });
      } catch {
        ok = false;
        break;
      }
    }
    if (ok) {
      return held;
    }
    await closeServers(held.map((h) => h.server));
  }
  throw new Error(`无法找到 ${count} 个连续可用端口`);
}

export async function tryOccupyPort(port) {
  try {
    const server = await listenOnPort(port);
    return { server, occupiedByUs: true };
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      return { server: null, occupiedByUs: false };
    }
    throw err;
  }
}

export function httpRequest(urlOrPort, optsOrMethod = {}, maybeUrlPath = '/', maybeBody = null, maybeOpts = {}) {
  let hostname = '127.0.0.1';
  let port;
  let urlPath = '/';
  let method = 'GET';
  let body = null;
  let extraHeaders = {};
  let timeout = 25000;

  if (typeof urlOrPort === 'string') {
    const parsed = new URL(urlOrPort);
    hostname = parsed.hostname || '127.0.0.1';
    port = Number.parseInt(parsed.port, 10) || (parsed.protocol === 'https:' ? 443 : 80);
    urlPath = `${parsed.pathname}${parsed.search}`;
    const opts = optsOrMethod && typeof optsOrMethod === 'object' ? optsOrMethod : {};
    method = opts.method || 'GET';
    body = opts.body ?? null;
    extraHeaders = opts.headers || {};
    timeout = opts.timeout || 25000;
  } else {
    port = urlOrPort;
    method = typeof optsOrMethod === 'string' ? optsOrMethod : 'GET';
    urlPath = maybeUrlPath || '/';
    body = maybeBody ?? null;
    if (maybeOpts && typeof maybeOpts === 'object') {
      extraHeaders = maybeOpts.headers || {};
      timeout = maybeOpts.timeout || 25000;
    }
  }

  return new Promise((resolve, reject) => {
    const payload =
      body === undefined || body === null
        ? null
        : typeof body === 'string'
          ? body
          : JSON.stringify(body);
    const headers = { Connection: 'close', ...extraHeaders };
    if (payload !== null) {
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }
    const req = http.request(
      {
        hostname,
        port,
        path: urlPath,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.setTimeout(timeout, () => {
      req.destroy(new Error(`HTTP timeout on ${method} ${urlPath}`));
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function spawnBoardAttempt(projDir, initialPort, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const args = [toolPath(projDir, 'board.mjs')];
    if (initialPort !== undefined && initialPort !== null) {
      args.push('--port', String(initialPort));
    }
    const child = spawn(process.execPath, args, {
      cwd: projDir,
      env: baseProcessEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    let settled = false;
    let settleTimer = null;

    const timeoutTimer = setTimeout(async () => {
      if (settled) return;
      settled = true;
      if (settleTimer) clearTimeout(settleTimer);
      await killProcessTree(child);
      reject(new Error(`board.mjs startup timed out\nOutput:\n${output}`));
    }, timeoutMs);

    const finalize = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (settleTimer) clearTimeout(settleTimer);
      const matches = [...output.matchAll(/http:\/\/127\.0\.0\.1:(\d+)/g)];
      if (matches.length === 0) {
        killProcessTree(child).finally(() => {
          reject(new Error(`board.mjs did not print listening URL\nOutput:\n${output}`));
        });
        return;
      }
      const boundPort = Number.parseInt(matches[matches.length - 1][1], 10);
      resolve({
        child,
        port: boundPort,
        url: `http://127.0.0.1:${boundPort}`,
        bannerCount: matches.length,
        output,
      });
    };

    child.stdout.on('data', (chunk) => {
      output += chunk.toString('utf8');
      if (!settled && /http:\/\/127\.0\.0\.1:(\d+)/.test(output)) {
        if (output.includes('按 Ctrl+C 可关闭面板。')) {
          if (settleTimer) clearTimeout(settleTimer);
          settleTimer = setTimeout(finalize, 100);
        }
      }
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString('utf8');
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (settleTimer) clearTimeout(settleTimer);
      const err = new Error(`board.mjs exited prematurely (${code})\nOutput:\n${output}`);
      err.isBindCollision =
        /EADDRINUSE|address already in use|面板启动失败/i.test(output);
      reject(err);
    });
  });
}

export async function startBoardServer(projDir, opts = {}) {
  const normalized =
    typeof opts === 'number'
      ? { port: opts, exactPort: opts }
      : opts && typeof opts === 'object'
        ? opts
        : {};

  const exactPortVal =
    typeof normalized.exactPort === 'number'
      ? normalized.exactPort
      : normalized.exactPort === true
        ? normalized.port
        : undefined;

  const timeoutMs = normalized.timeoutMs || 15000;
  const maxAttempts = exactPortVal !== undefined ? 1 : normalized.maxAttempts || 5;

  if (exactPortVal !== undefined) {
    return spawnBoardAttempt(projDir, exactPortVal, timeoutMs);
  }

  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const candidatePort =
      attempt === 1 && typeof normalized.port === 'number' ? normalized.port : await probeFreePort();
    try {
      const srv = await spawnBoardAttempt(projDir, candidatePort, timeoutMs);
      if (srv.port !== candidatePort && attempt < maxAttempts) {
        // Port drifted due to concurrent bind race; accept if reachable, or retry if desired
        try {
          const res = await httpRequest(`${srv.url}/api/status`, { timeout: 10000 });
          if (res.status === 200) {
            return srv;
          }
        } catch {
          await killProcessTree(srv.child);
          continue;
        }
      }
      return srv;
    } catch (err) {
      lastErr = err;
      if (attempt >= maxAttempts) break;
    }
  }
  throw lastErr || new Error('board.mjs failed to start after retries');
}

export async function withBoardServer(projDir, optsOrFn, maybeFn) {
  const opts = typeof optsOrFn === 'function' ? {} : optsOrFn || {};
  const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
  if (typeof fn !== 'function') {
    throw new TypeError('withBoardServer requires a callback function');
  }
  const srv = await startBoardServer(projDir, opts);
  try {
    return await fn(srv);
  } finally {
    await killProcessTree(srv.child);
  }
}
