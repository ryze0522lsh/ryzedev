#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const KIT_ROOT_CANDIDATE = path.resolve(__dirname, '../..');

const SUPPORTED_AGENTS = new Set(['cursor', 'codex']);
const MANAGED_CLEANUP_PREFIXES = [
  '.cursor/rules/',
  '.cursor/commands/',
  '.cursor/skills/',
  '.cursor/agents/',
  '.codex/skills/',
  '.codex/agents/',
  '.dev-coach/scripts/',
];

function normalizeRel(relPath) {
  return String(relPath).replace(/\\/g, '/');
}

function normalizeDir(p) {
  const resolved = fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSameDir(a, b) {
  return normalizeDir(a) === normalizeDir(b);
}

function isSubDir(targetPath, parentPath) {
  const targetNorm = normalizeDir(targetPath);
  const parentNorm = normalizeDir(parentPath);
  const rel = path.relative(parentNorm, targetNorm);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isKitSourceRepo(dir) {
  const pkgPath = path.join(dir, 'package.json');
  const bootstrapPath = path.join(dir, 'scripts', 'bootstrap.mjs');
  const doctorSrcPath = path.join(dir, 'kit', 'tools', 'doctor.mjs');
  const entrySrcPath = path.join(dir, 'kit', 'rules', 'agents-entry.md');
  const qaCheckSrcPath = path.join(dir, 'qa-kit', 'tools', 'qa-check.mjs');
  if (
    !fs.existsSync(pkgPath) ||
    !fs.existsSync(bootstrapPath) ||
    !fs.existsSync(doctorSrcPath) ||
    !fs.existsSync(entrySrcPath) ||
    !fs.existsSync(qaCheckSrcPath)
  ) {
    return false;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return Boolean(pkg && pkg.name === 'dev-coach-kit');
  } catch {
    return false;
  }
}

function assertNotKitRepo(dir) {
  if (
    isKitSourceRepo(dir) ||
    (isKitSourceRepo(KIT_ROOT_CANDIDATE) &&
      (isSameDir(dir, KIT_ROOT_CANDIDATE) || isSubDir(dir, KIT_ROOT_CANDIDATE)))
  ) {
    throw new Error(`禁止对 dev-coach-kit 源套件仓库本身执行更新部署（${dir}）`);
  }
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function buildGitEnv(extraEnv = {}) {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    ...extraEnv,
  };
}

function runGit(cwd, args, options = {}) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: options.timeout || 60000,
      ...options,
      env: buildGitEnv(options.env),
    }).trimEnd();
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    const stdout = err.stdout ? String(err.stdout).trim() : '';
    const detail = stderr || stdout || err.message;
    throw new Error(`Git 执行失败 (${args.join(' ')}): ${detail}`);
  }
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

function rmDirRobust(targetDir) {
  if (!targetDir || !fs.existsSync(targetDir)) return;
  try {
    fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    chmodRecursiveWritable(targetDir);
    fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
}

function printHelp() {
  console.log(
    '用法: node .dev-coach/scripts/update.mjs [check|apply] [--check] [--source <仓库地址或本地目录>] [--branch <分支名>] [--agents cursor,codex] [--target <目录>] [--force] [--json] [--help]'
  );
  console.log('');
  console.log('子命令 / 选项:');
  console.log('  check, --check         仅检查 GitHub / 远端仓库是否有更新，不修改任何本地文件');
  console.log('  apply                  拉取最新版本并更新当前项目的开发/测试助手文件（默认动作）');
  console.log('  --source <地址或目录>  指定套件 GitHub 仓库地址或本地套件目录（首次指定后自动记住）');
  console.log('  --branch <分支名>      指定跟踪的套件分支（默认沿用上次记录或远端默认分支）');
  console.log('  --agents <列表>        指定适配端（cursor, codex，默认沿用项目当前配置）');
  console.log('  --target <目录>        指定待更新的目标项目目录（默认为当前工作目录）');
  console.log('  --force                即使提交哈希一致也强制重新同步并修复受管文件');
  console.log('  --json                 输出单行或多行合法 JSON 结果');
  console.log('  --help, -h             显示帮助并退出');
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

function readFlagValue(argv, index, flag) {
  const val = argv[index + 1];
  if (val === undefined || val === '' || val.startsWith('-')) {
    throw new Error(`${flag} 缺少有效参数值`);
  }
  return val;
}

function parseAgentsList(raw) {
  const parsed = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parsed.length === 0) {
    throw new Error('--agents 不能为空（支持 cursor, codex）');
  }
  const unique = [...new Set(parsed)];
  for (const a of unique) {
    if (!SUPPORTED_AGENTS.has(a)) {
      throw new Error(`不支持的 --agents 类型: ${a}（当前仅支持 cursor, codex）`);
    }
  }
  return unique;
}

function parseArgs(rawArgs) {
  const argv = expandEqualsArgs(rawArgs);
  const opts = {
    action: 'apply',
    checkOnly: false,
    source: '',
    branch: '',
    agents: null,
    target: process.cwd(),
    force: false,
    json: false,
  };
  let actionSetByPositional = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--check') {
      opts.checkOnly = true;
      opts.action = 'check';
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--source') {
      opts.source = readFlagValue(argv, i, '--source').trim();
      i += 1;
    } else if (arg === '--branch') {
      opts.branch = readFlagValue(argv, i, '--branch').trim();
      i += 1;
    } else if (arg === '--agents') {
      opts.agents = parseAgentsList(readFlagValue(argv, i, '--agents'));
      i += 1;
    } else if (arg === '--target') {
      opts.target = path.resolve(readFlagValue(argv, i, '--target'));
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else if (!actionSetByPositional && (arg === 'check' || arg === 'apply')) {
      actionSetByPositional = true;
      opts.action = arg;
      if (arg === 'check') {
        opts.checkOnly = true;
      }
    } else {
      throw new Error(`多余或不支持的位置参数: ${arg}（使用 --help 查看用法）`);
    }
  }

  if (opts.checkOnly) {
    opts.action = 'check';
  }
  return opts;
}

function inspectRemote(sourceRepo, branch) {
  if (branch) {
    const out = runGit(process.cwd(), ['ls-remote', '--heads', sourceRepo, `refs/heads/${branch}`], {
      timeout: 60000,
    });
    const line = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    if (!line) {
      throw new Error(`远端仓库中未找到分支 ${branch}（来源：${sourceRepo}）`);
    }
    const parts = line.split(/\s+/);
    const remoteCommit = parts[0];
    if (!/^[0-9a-f]{40}$/i.test(remoteCommit)) {
      throw new Error(`无法解析远端分支 ${branch} 的提交哈希：${line}`);
    }
    return {
      remoteCommit: remoteCommit.toLowerCase(),
      resolvedBranch: branch,
    };
  }

  const out = runGit(process.cwd(), ['ls-remote', '--symref', sourceRepo, 'HEAD'], {
    timeout: 60000,
  });
  let resolvedBranch = null;
  let remoteCommit = null;
  for (const rawLine of out.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const symMatch = /^ref:\s+refs\/heads\/(\S+)\s+HEAD$/.exec(line);
    if (symMatch) {
      resolvedBranch = symMatch[1];
      continue;
    }
    const headMatch = /^([0-9a-f]{40})\s+HEAD$/i.exec(line);
    if (headMatch) {
      remoteCommit = headMatch[1].toLowerCase();
    }
  }
  if (!remoteCommit) {
    throw new Error(`远端仓库未返回有效的 HEAD 提交（来源：${sourceRepo}）`);
  }
  return {
    remoteCommit,
    resolvedBranch,
  };
}

function isCleanableManagedPath(relPath, protectedPaths) {
  if (!relPath || relPath.includes('#') || protectedPaths.has(relPath)) {
    return false;
  }
  return MANAGED_CLEANUP_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

function pruneEmptySkillParent(targetDir, relPath) {
  if (
    !(relPath.startsWith('.cursor/skills/') || relPath.startsWith('.codex/skills/')) ||
    !relPath.endsWith('/SKILL.md')
  ) {
    return;
  }
  const skillDir = path.dirname(path.join(targetDir, relPath));
  try {
    if (fs.existsSync(skillDir) && fs.readdirSync(skillDir).length === 0) {
      fs.rmdirSync(skillDir);
    }
  } catch {
    // ignore
  }
}

function resolveMode(state, continueState) {
  if (continueState && typeof continueState.mode === 'string' && continueState.mode.trim()) {
    return continueState.mode.trim().toLowerCase();
  }
  if (state && typeof state.mode === 'string' && state.mode.trim()) {
    return state.mode.trim().toLowerCase();
  }
  return 'managed';
}

function resolveAdapters(optsAgents, state) {
  if (Array.isArray(optsAgents) && optsAgents.length > 0) {
    return optsAgents;
  }
  if (state && Array.isArray(state.adapters) && state.adapters.length > 0) {
    const filtered = state.adapters
      .map((a) => String(a).trim().toLowerCase())
      .filter((a) => SUPPORTED_AGENTS.has(a));
    if (filtered.length > 0) {
      return [...new Set(filtered)];
    }
  }
  return ['cursor', 'codex'];
}

function buildProtectedPaths(continueState) {
  const set = new Set();
  if (!continueState || typeof continueState !== 'object') {
    return set;
  }
  for (const field of ['preExistingTrackedKitFiles', 'preExistingUntrackedKitDirFiles']) {
    if (Array.isArray(continueState[field])) {
      for (const p of continueState[field]) {
        if (typeof p === 'string' && p.trim()) {
          set.add(normalizeRel(p.trim()));
        }
      }
    }
  }
  return set;
}

function syncContinueState(continueStatePath, continueState, addedFiles, removedFiles) {
  if (!continueState || !fs.existsSync(continueStatePath)) {
    return;
  }
  const removedSet = new Set(removedFiles);
  const existingCreated = Array.isArray(continueState.createdFiles)
    ? continueState.createdFiles.map(normalizeRel)
    : [];
  const merged = new Set(existingCreated.filter((p) => !removedSet.has(p)));
  for (const rel of addedFiles) {
    if (!rel.includes('#')) {
      merged.add(normalizeRel(rel));
    }
  }
  const nextContinueState = {
    ...continueState,
    createdFiles: [...merged].sort(),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(continueStatePath, JSON.stringify(nextContinueState, null, 2) + '\n', 'utf8');
}

function runDoctorDiagnostics(targetDir, adapters) {
  let doctorPassed = true;
  let doctorError = '';
  let doctorJson = null;
  try {
    const doctorOut = execFileSync(
      process.execPath,
      [path.join(targetDir, '.dev-coach', 'scripts', 'doctor.mjs'), '--json'],
      {
        cwd: targetDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    try {
      doctorJson = JSON.parse(doctorOut);
    } catch {
      doctorJson = null;
    }
    if (doctorJson && doctorJson.ok === false) {
      doctorPassed = false;
      if (Array.isArray(doctorJson.checks)) {
        doctorError = doctorJson.checks
          .filter((c) => !c.ok)
          .map((c) => `${c.label}: ${c.detail}`)
          .join('\n');
      }
    }
  } catch (err) {
    doctorPassed = false;
    const stdoutText = err.stdout ? String(err.stdout).trim() : '';
    try {
      doctorJson = stdoutText ? JSON.parse(stdoutText) : null;
    } catch {
      doctorJson = null;
    }
    if (doctorJson && Array.isArray(doctorJson.checks)) {
      const failedChecks = doctorJson.checks
        .filter((c) => !c.ok)
        .map((c) => `${c.label}: ${c.detail}`);
      doctorError =
        failedChecks.join('\n') ||
        [err.stdout, err.stderr, err.message].filter(Boolean).join('\n').trim();
    } else {
      doctorError = [err.stdout, err.stderr, err.message].filter(Boolean).join('\n').trim();
    }
  }

  const notices = [];
  if (
    adapters.includes('codex') &&
    doctorJson &&
    doctorJson.codexNesting &&
    doctorJson.codexNesting.exists &&
    !doctorJson.codexNesting.nestingReady
  ) {
    notices.push(
      '检测到现有 .codex/config.toml 尚未配置 2 层分身嵌套（max_depth >= 2、max_concurrent_threads_per_session >= 6 与 [agents.coach-manager]）；已完整保留原文件未改动，可运行 node .dev-coach/scripts/doctor.mjs --fix-codex 或输入 /dc-init（$dc-init）安全无损升级。'
    );
  }
  if (doctorJson && doctorJson.config && !doctorJson.config.exists) {
    notices.push(
      '当前项目尚未完成 .dev-coach/config.json 初始配置，建议输入 /dc-init（Codex 可用 $dc-init）完成一键体检与白话设置。'
    );
  }

  return {
    doctorPassed,
    doctorError,
    doctorJson,
    codexNesting: (doctorJson && doctorJson.codexNesting) || null,
    notices,
  };
}

async function runUpdate(opts) {
  const targetDir = path.resolve(opts.target || process.cwd());
  if (!fs.existsSync(targetDir)) {
    throw new Error(`目标项目目录不存在: ${targetDir}`);
  }
  assertNotKitRepo(targetDir);

  const statePath = path.join(targetDir, '.dev-coach', 'state.json');
  const manifestPath = path.join(targetDir, '.dev-coach', 'manifest.json');
  const continueStatePath = path.join(targetDir, '.dev-coach', 'continue-state.json');

  const state = readJsonSafe(statePath);
  const oldManifestObj = readJsonSafe(manifestPath);
  if (!state && !oldManifestObj) {
    throw new Error('当前目录尚未安装 Dev Coach（缺少 .dev-coach/state.json 与 manifest.json），请先按 BOOTSTRAP.md 完成首次部署。');
  }
  const continueState = readJsonSafe(continueStatePath);

  const sourceRepo =
    opts.source ||
    (state && typeof state.sourceRepo === 'string' && state.sourceRepo.trim()) ||
    '';
  if (!sourceRepo) {
    throw new Error(
      '当前项目尚未记录套件来源仓库地址。请通过 --source <GitHub仓库地址> 指定一次，更新后会自动记住。'
    );
  }

  const branch =
    opts.branch ||
    (state && typeof state.sourceBranch === 'string' && state.sourceBranch.trim()) ||
    '';
  const mode = resolveMode(state, continueState);
  const adapters = resolveAdapters(opts.agents, state);
  const configObj = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'));
  const validCommandStyles = new Set(['pinyin', 'en', 'both']);
  const normalizeStyle = (val) =>
    typeof val === 'string' && validCommandStyles.has(val.trim().toLowerCase())
      ? val.trim().toLowerCase()
      : '';
  const commandStyle =
    normalizeStyle(configObj && configObj.commandStyle) ||
    normalizeStyle(state && state.commandStyle) ||
    'both';
  const projectName =
    (state && typeof state.projectName === 'string' && state.projectName.trim()) ||
    path.basename(targetDir) ||
    'my-project';
  const protectedPaths = buildProtectedPaths(continueState);

  const previousVersion = (state && typeof state.version === 'string' && state.version) || 'unknown';
  const previousCommit =
    (state && typeof state.sourceCommit === 'string' && state.sourceCommit.trim()) || null;

  const { remoteCommit, resolvedBranch } = inspectRemote(sourceRepo, branch);
  const effectiveBranch = branch || resolvedBranch || null;
  const hasUpdate = !previousCommit || previousCommit.toLowerCase() !== remoteCommit.toLowerCase();

  if (opts.checkOnly) {
    return {
      ok: true,
      action: 'check',
      targetDir,
      mode,
      commandStyle,
      adapters,
      sourceRepo,
      sourceBranch: effectiveBranch,
      previousVersion,
      previousCommit,
      remoteCommit,
      hasUpdate,
      updated: false,
    };
  }

  if (!hasUpdate && !opts.force) {
    const diag = runDoctorDiagnostics(targetDir, adapters);
    return {
      ok: diag.doctorPassed,
      action: 'apply',
      targetDir,
      mode,
      commandStyle,
      adapters,
      sourceRepo,
      sourceBranch: effectiveBranch,
      previousVersion,
      newVersion: previousVersion,
      previousCommit,
      newCommit: remoteCommit,
      hasUpdate: false,
      alreadyUpToDate: true,
      updated: false,
      latestCommitMessage: '',
      added: [],
      updatedFiles: [],
      removed: [],
      preservedCustomFiles: [],
      unchangedCount: 0,
      doctorPassed: diag.doctorPassed,
      codexNesting: diag.codexNesting,
      notices: diag.notices,
      ...(diag.doctorPassed ? {} : { error: `体检未通过：\n${diag.doctorError}` }),
    };
  }

  const oldFiles =
    oldManifestObj && oldManifestObj.files && typeof oldManifestObj.files === 'object'
      ? { ...oldManifestObj.files }
      : {};

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-coach-update-'));
  const cloneDir = path.join(tmpRoot, 'kit-repo');

  try {
    const cloneArgs = ['clone', '--depth', '1'];
    if (effectiveBranch) {
      cloneArgs.push('--branch', effectiveBranch);
    }
    cloneArgs.push(sourceRepo, cloneDir);
    runGit(tmpRoot, cloneArgs, { timeout: 60000 });

    if (!isKitSourceRepo(cloneDir)) {
      throw new Error(`远端仓库不是有效的 dev-coach-kit 套件仓库（${sourceRepo}），已中止更新且未修改本地文件。`);
    }

    const pkg = readJsonSafe(path.join(cloneDir, 'package.json'));
    const newVersion = (pkg && typeof pkg.version === 'string' && pkg.version.trim()) || previousVersion;
    const newCommit = runGit(cloneDir, ['rev-parse', 'HEAD']).trim().toLowerCase();
    const latestCommitMessage = runGit(cloneDir, ['log', '-1', '--pretty=%s']).trim();
    let actualBranch = effectiveBranch;
    try {
      const sym = runGit(cloneDir, ['symbolic-ref', '--short', 'HEAD']).trim();
      if (sym) actualBranch = sym;
    } catch {
      // keep effectiveBranch when detached
    }

    const bootstrapUrl = pathToFileURL(path.join(cloneDir, 'scripts', 'bootstrap.mjs')).href;
    const bootstrapMod = await import(bootstrapUrl);
    if (typeof bootstrapMod.deployKit !== 'function') {
      throw new Error('远端套件 scripts/bootstrap.mjs 缺少 deployKit 导出，无法执行更新。');
    }

    const deployResult = bootstrapMod.deployKit({
      target: targetDir,
      agents: adapters,
      projectName,
      mode,
      commandStyle,
      sourceRepo,
      sourceBranch: actualBranch,
      sourceCommit: newCommit,
      protectedPaths,
      skipDoctor: true,
      quiet: true,
    });

    // Ensure metadata fields exist even if updating from/through a bootstrap revision
    const deployedState = readJsonSafe(statePath) || {};
    let statePatched = false;
    if (!deployedState.sourceRepo) {
      deployedState.sourceRepo = sourceRepo;
      statePatched = true;
    }
    if (!deployedState.sourceCommit) {
      deployedState.sourceCommit = newCommit;
      statePatched = true;
    }
    if (!deployedState.sourceBranch && actualBranch) {
      deployedState.sourceBranch = actualBranch;
      statePatched = true;
    }
    if (!deployedState.deployedAt) {
      deployedState.deployedAt =
        (state && typeof state.deployedAt === 'string' && state.deployedAt) || new Date().toISOString();
      statePatched = true;
    }
    if (!deployedState.updatedAt) {
      deployedState.updatedAt = new Date().toISOString();
      statePatched = true;
    }
    if (statePatched) {
      const nextStateRaw = JSON.stringify(deployedState, null, 2) + '\n';
      fs.writeFileSync(statePath, nextStateRaw, 'utf8');
      const curManifest = readJsonSafe(manifestPath);
      if (curManifest && curManifest.files && typeof curManifest.files === 'object') {
        curManifest.files['.dev-coach/state.json'] = sha256Buffer(Buffer.from(nextStateRaw, 'utf8'));
        fs.writeFileSync(manifestPath, JSON.stringify(curManifest, null, 2) + '\n', 'utf8');
      }
    }

    const newManifestObj = readJsonSafe(manifestPath);
    const newFiles =
      newManifestObj && newManifestObj.files && typeof newManifestObj.files === 'object'
        ? newManifestObj.files
        : deployResult.manifest || {};

    const added = [];
    const updatedFiles = [];
    let unchangedCount = 0;
    for (const [rel, newHash] of Object.entries(newFiles)) {
      if (rel === '.dev-coach/state.json') continue;
      if (!Object.prototype.hasOwnProperty.call(oldFiles, rel)) {
        added.push(rel);
      } else if (oldFiles[rel] !== newHash) {
        updatedFiles.push(rel);
      } else {
        unchangedCount += 1;
      }
    }

    const removed = [];
    const preservedCustomFiles = [];
    for (const [rel, oldHash] of Object.entries(oldFiles)) {
      if (Object.prototype.hasOwnProperty.call(newFiles, rel)) continue;
      if (!isCleanableManagedPath(rel, protectedPaths)) continue;
      const diskPath = path.join(targetDir, rel);
      if (!fs.existsSync(diskPath)) continue;
      const diskHash = sha256Buffer(fs.readFileSync(diskPath));
      if (diskHash === oldHash) {
        fs.rmSync(diskPath, { force: true });
        pruneEmptySkillParent(targetDir, rel);
        removed.push(rel);
      } else {
        preservedCustomFiles.push(rel);
      }
    }

    added.sort();
    updatedFiles.sort();
    removed.sort();
    preservedCustomFiles.sort();

    syncContinueState(
      continueStatePath,
      continueState,
      deployResult && Array.isArray(deployResult.createdFiles) ? deployResult.createdFiles : added,
      removed
    );

    const diag = runDoctorDiagnostics(targetDir, adapters);

    return {
      ok: diag.doctorPassed,
      action: 'apply',
      targetDir,
      mode,
      commandStyle,
      adapters,
      sourceRepo,
      sourceBranch: actualBranch,
      previousVersion,
      newVersion,
      previousCommit,
      newCommit,
      latestCommitMessage,
      hasUpdate,
      alreadyUpToDate: false,
      updated: true,
      forced: Boolean(opts.force && !hasUpdate),
      added,
      updatedFiles,
      removed,
      preservedCustomFiles,
      unchangedCount,
      doctorPassed: diag.doctorPassed,
      codexNesting: diag.codexNesting,
      notices: diag.notices,
      ...(diag.doctorPassed ? {} : { error: `更新后体检未通过：\n${diag.doctorError}` }),
    };
  } finally {
    rmDirRobust(tmpRoot);
  }
}

function shortCommit(hash) {
  return hash ? hash.slice(0, 7) : '未记录';
}

function formatHumanResult(res) {
  if (res.action === 'check') {
    console.log('=== Dev/QA Coach 更新检查 ===');
    console.log(`- 源仓库：${res.sourceRepo}${res.sourceBranch ? ` (${res.sourceBranch})` : ''}`);
    console.log(`- 当前版本：v${res.previousVersion} (${shortCommit(res.previousCommit)})`);
    console.log(`- 远端最新：${shortCommit(res.remoteCommit)}`);
    if (res.hasUpdate) {
      console.log('🔔 发现可用更新！可运行 node .dev-coach/scripts/update.mjs 或输入 /dc-gengxin（或 /dc-update）立即更新。');
    } else {
      console.log('✅ 当前已是最新版本，无需更新。');
    }
    return;
  }

  if (res.alreadyUpToDate) {
    console.log(
      `✅ 当前已是最新版本（v${res.newVersion}, ${shortCommit(res.newCommit)}），无需更新。`
    );
    console.log('   如需强制重新同步并修复受管文件，可附加 --force 参数。');
    if (Array.isArray(res.notices) && res.notices.length > 0) {
      for (const notice of res.notices) {
        console.log(`💡 升级提示：${notice}`);
      }
    }
    if (!res.doctorPassed) {
      console.log(`❌ ${res.error || '当前环境体检未通过，请运行 node .dev-coach/scripts/doctor.mjs 查看详情。'}`);
    }
    return;
  }

  console.log('=== Dev/QA Coach 套件更新完成 ===');
  console.log(`- 源仓库：${res.sourceRepo}${res.sourceBranch ? ` (${res.sourceBranch})` : ''}`);
  console.log(
    `- 版本变化：v${res.previousVersion} (${shortCommit(res.previousCommit)}) -> v${res.newVersion} (${shortCommit(res.newCommit)})`
  );
  if (res.latestCommitMessage) {
    console.log(`- 最新更新说明：${res.latestCommitMessage}`);
  }
  console.log(`- 托管模式：${res.mode} | 适配端：${res.adapters.join(', ')}`);
  console.log(
    `- 文件同步：新增 ${res.added.length} 项 | 更新 ${res.updatedFiles.length} 项 | 清理废弃 ${res.removed.length} 项 | 保留未变 ${res.unchangedCount} 项`
  );
  if (res.preservedCustomFiles.length > 0) {
    console.log(`- 已保留用户本地修改的旧版文件：${res.preservedCustomFiles.join(', ')}`);
  }
  if (Array.isArray(res.notices) && res.notices.length > 0) {
    for (const notice of res.notices) {
      console.log(`💡 升级提示：${notice}`);
    }
  }
  console.log(res.doctorPassed ? '✅ 更新后体检（doctor.mjs）全部通过！' : `❌ ${res.error}`);
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const wantsJson = rawArgs.includes('--json');
  let opts;
  try {
    opts = parseArgs(rawArgs);
    const result = await runUpdate(opts);
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      formatHumanResult(result);
    }
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    if (wantsJson || (opts && opts.json)) {
      console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
    } else {
      console.error(`❌ 更新失败：${err.message}`);
    }
    process.exit(1);
  }
}

main();
