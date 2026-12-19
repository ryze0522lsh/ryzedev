#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SUPPORTED_AGENTS,
  STEALTH_EXCLUDE_RULES,
  RUNTIME_EXCLUDE_FILES,
  CLAU_WORD,
  WIND_WORD,
  CLINE_WORD,
  COPILOT_RULE_NAME,
} from './lib/constants.mjs';
import {
  readGlobalEngineMeta,
  resolveDefaultGlobalEngineDir,
  resolveToolPath,
  syncGlobalEngine,
} from './lib/engine-paths.mjs';
import {
  ensureHubDaemonRunning,
  installGlobalCliShim,
  installGlobalEntrypoints,
  readGlobalState,
  stopHubDaemon,
} from './lib/global-runtime.mjs';
import {
  normalizePathSlashes as normalizeRel,
  isKitSourceRepo as isKitSourceRepoBase,
  assertNotKitRepo as assertNotKitRepoBase,
  sha256Buffer,
  readJsonSafe,
  runGit,
  tryGit,
  rmDirRobust,
  expandEqualsArgs,
  buildProtectedPaths,
  pruneEmptyDirsUpTo,
  isReadonlyGitError,
} from './lib/fs-git.mjs';
import { checkLiveHub, readRegistry, resolveHubDir, tryRegisterProject } from './lib/hub-registry.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const KIT_ROOT_CANDIDATE = path.resolve(__dirname, '../..');

const MANAGED_CLEANUP_PREFIXES = [
  '.cursor/rules/',
  '.cursor/commands/',
  '.cursor/skills/',
  '.cursor/agents/',
  '.codex/skills/',
  '.codex/agents/',
  '.agents/skills/',
  `.${CLAU_WORD}/`,
  '.agent/',
  '.antigravity/',
  '.workbuddy/',
  '.deepseek/',
  '.hermes/',
  `.${WIND_WORD}/`,
  `.${CLINE_WORD}/`,
  `.github/${COPILOT_RULE_NAME}`,
  '.github/agents/',
  '.github/instructions/',
  '.opencode/',
  '.dev-coach/scripts/',
];

function isKitSourceRepo(dir) {
  return isKitSourceRepoBase(dir, { requireQaCheck: true });
}

function assertNotKitRepo(dir) {
  assertNotKitRepoBase(
    dir,
    KIT_ROOT_CANDIDATE,
    `禁止对 dev-coach-kit 源套件仓库本身执行更新部署（${dir}）`,
    { requireQaCheck: true }
  );
}

function printHelp() {
  const agentsDesc = [...SUPPORTED_AGENTS].join(',');
  console.log(
    `用法: node .dev-coach/scripts/update.mjs [check|apply] [--check] [--source <仓库地址或本地目录>] [--branch <分支名>] [--agents ${agentsDesc}] [--target <目录>] [--no-hub] [--force] [--json] [--help]`
  );
  console.log('');
  console.log('子命令 / 选项:');
  console.log('  check, --check         仅检查 GitHub / 远端仓库是否有更新，不修改任何本地文件');
  console.log('  apply                  拉取最新版本并更新当前项目的开发/测试助手文件（默认动作）');
  console.log('  --source <地址或目录>  指定套件 GitHub 仓库地址或本地套件目录（首次指定后自动记住）');
  console.log('  --branch <分支名>      指定跟踪的套件分支（默认沿用上次记录或远端默认分支）');
  console.log(`  --agents <列表>        指定适配端（${[...SUPPORTED_AGENTS].join(', ')}，默认沿用项目当前配置）`);
  console.log('  --target <目录>        指定待更新的目标项目目录（默认为当前工作目录）');
  console.log('  --no-hub               跳过向全局 ~/.dev-coach-hub/ 注册当前项目');
  console.log('  --global               执行全局引擎 + 入口 + 已注册项目统一更新');
  console.log('  --engine-mode <模式>   覆盖目标项目引擎模式（global | full）');
  console.log('  --slim-to-global       将旧 full 项目瘦身为 global 并清理未修改的 .dev-coach/scripts/');
  console.log('  --engine-root <目录>   指定全局引擎目录（默认 ~/.dev-coach-engine）');
  console.log('  --sync-projects        全局更新时同步全部已注册项目（默认开启）');
  console.log('  --no-sync-projects     全局更新时仅更新引擎与全局入口，不同步项目');
  console.log('  --no-restart           全局更新后不重启 Hub 守护进程');
  console.log('  --force                即使提交哈希一致也强制重新同步并修复受管文件');
  console.log('  --json                 输出单行或多行合法 JSON 结果');
  console.log('  --help, -h             显示帮助并退出');
}

function readFlagValue(argv, index, flag) {
  const val = argv[index + 1];
  if (val === undefined || val === '' || val.startsWith('-')) {
    throw new Error(`${flag} 缺少有效参数值`);
  }
  return val;
}

function parseAgentsList(raw) {
  const validDesc = [...SUPPORTED_AGENTS].join(', ');
  const parsed = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parsed.length === 0) {
    throw new Error(`--agents 不能为空（支持 ${validDesc}）`);
  }
  const unique = [...new Set(parsed)];
  for (const a of unique) {
    if (!SUPPORTED_AGENTS.has(a)) {
      throw new Error(`不支持的 --agents 类型: ${a}（当前仅支持 ${validDesc}）`);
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
    noHub: false,
    force: false,
    json: false,
    global: false,
    engineModeOverride: '',
    slimToGlobal: false,
    engineRoot: '',
    syncProjects: true,
    noRestart: false,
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
    } else if (arg === '--no-hub') {
      opts.noHub = true;
    } else if (arg === '--global') {
      opts.global = true;
    } else if (arg === '--slim-to-global') {
      opts.slimToGlobal = true;
      opts.engineModeOverride = 'global';
    } else if (arg === '--engine-mode') {
      const m = readFlagValue(argv, i, '--engine-mode').trim().toLowerCase();
      if (m !== 'global' && m !== 'full') {
        throw new Error(`不支持的 --engine-mode: ${m}（仅支持 global, full）`);
      }
      opts.engineModeOverride = m;
      i += 1;
    } else if (arg === '--engine-root') {
      opts.engineRoot = path.resolve(readFlagValue(argv, i, '--engine-root'));
      i += 1;
    } else if (arg === '--sync-projects') {
      opts.syncProjects = true;
    } else if (arg === '--no-sync-projects') {
      opts.syncProjects = false;
    } else if (arg === '--no-restart') {
      opts.noRestart = true;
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

function isCleanableManagedPath(relPath, protectedPaths, engineMode = 'full', allowScriptsCleanup = false) {
  if (!relPath || relPath.includes('#') || protectedPaths.has(relPath)) {
    return false;
  }
  if (relPath.startsWith('.dev-coach/scripts/') && engineMode !== 'full' && !allowScriptsCleanup) {
    return false;
  }
  return MANAGED_CLEANUP_PREFIXES.some((prefix) =>
    prefix.endsWith('/') ? relPath.startsWith(prefix) : relPath === prefix
  );
}

function pruneEmptyManagedParent(targetDir, relPath) {
  const norm = normalizeRel(relPath);
  const stopRoots = [
    '.cursor/skills',
    '.codex/skills',
    '.agents/skills',
    '.agent/skills',
    '.workbuddy/skills',
    '.deepseek/skills',
    '.hermes/skills',
    `.${CLAU_WORD}/skills`,
    '.agent/workflows',
    '.agent',
    '.antigravity',
    '.workbuddy',
    '.deepseek',
    '.hermes',
    `.${CLAU_WORD}`,
    `.${WIND_WORD}`,
    `.${CLINE_WORD}`,
    '.opencode',
    '.dev-coach/scripts',
  ];
  const rootPrefix = stopRoots.find((prefix) => norm.startsWith(`${prefix}/`)) || null;
  if (!rootPrefix) {
    return;
  }
  pruneEmptyDirsUpTo(targetDir, path.join(targetDir, norm), rootPrefix, true);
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

function refreshGitExcludeRules(targetDir, mode) {
  const inside = tryGit(targetDir, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.out.trim() !== 'true') return;
  const exRes = tryGit(targetDir, ['rev-parse', '--git-path', 'info/exclude']);
  if (!exRes.ok || !exRes.out.trim()) return;
  const excludePath = path.isAbsolute(exRes.out.trim())
    ? exRes.out.trim()
    : path.join(targetDir, exRes.out.trim());

  const STEALTH_START = '# dev-coach-stealth:start';
  const STEALTH_END = '# dev-coach-stealth:end';
  try {
    const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    let next = existing;
    let changed = false;

    if (mode === 'stealth') {
      let cleaned = existing;
      while (true) {
        const startIdx = cleaned.indexOf(STEALTH_START);
        if (startIdx === -1) break;
        const endIdx = cleaned.indexOf(STEALTH_END, startIdx + STEALTH_START.length);
        if (endIdx === -1) break;
        const before = cleaned.slice(0, startIdx).trimEnd();
        const after = cleaned.slice(endIdx + STEALTH_END.length).trimStart();
        cleaned = before && after ? `${before}\n\n${after}` : before || after;
      }
      const block = [STEALTH_START, ...STEALTH_EXCLUDE_RULES, STEALTH_END].join('\n');
      next = cleaned.trim() ? `${cleaned.trimEnd()}\n\n${block}\n` : `${block}\n`;
      if (next !== existing) changed = true;
    }

    const lines = next.split(/\r?\n/).map((l) => l.trim());
    const hasStandaloneRuntimeRule = RUNTIME_EXCLUDE_FILES.some((rule) => lines.includes(rule));
    if (hasStandaloneRuntimeRule) {
      const missingRuntime = RUNTIME_EXCLUDE_FILES.filter((rule) => !lines.includes(rule));
      if (missingRuntime.length > 0) {
        const prefix = next && !next.endsWith('\n') ? '\n' : '';
        next = `${next}${prefix}${missingRuntime.join('\n')}\n`;
        changed = true;
      }
    }

    if (changed) {
      fs.mkdirSync(path.dirname(excludePath), { recursive: true });
      fs.writeFileSync(excludePath, next, 'utf8');
    }
  } catch (err) {
    if (!isReadonlyGitError(err)) {
      throw err;
    }
  }
}

function runDoctorDiagnostics(targetDir, adapters, { noHub = false, engineRoot = null } = {}) {
  let doctorPassed = true;
  let doctorError = '';
  let doctorJson = null;
  try {
    const doctorScript = resolveToolPath(targetDir, 'doctor.mjs', engineRoot || KIT_ROOT_CANDIDATE);
    const doctorOut = execFileSync(
      process.execPath,
      [doctorScript, '--target', targetDir, '--json', ...(noHub ? ['--no-hub'] : [])],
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
  const previousEngineMode = state && state.engineMode === 'global' ? 'global' : 'full';
  const engineMode = opts.engineModeOverride
    ? opts.engineModeOverride
    : opts.slimToGlobal
      ? 'global'
      : previousEngineMode;
  const slimmingToGlobal = previousEngineMode === 'full' && engineMode === 'global';
  const engineRoot =
    opts.engineRoot ||
    (state && typeof state.engineRoot === 'string' && state.engineRoot.trim()
      ? state.engineRoot.trim()
      : engineMode === 'global'
        ? resolveDefaultGlobalEngineDir()
        : undefined);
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

  const looksLikeLocalDir =
    sourceRepo &&
    !/^(?:https?:\/\/|ssh:\/\/|git@|file:\/\/)/i.test(sourceRepo) &&
    fs.existsSync(path.resolve(sourceRepo));
  let remoteCommit = null;
  let resolvedBranch = null;
  if (looksLikeLocalDir && !fs.existsSync(path.join(path.resolve(sourceRepo), '.git'))) {
    const pkg = readJsonSafe(path.join(path.resolve(sourceRepo), 'package.json'));
    remoteCommit = previousCommit || `local-${(pkg && pkg.version) || 'dev'}`;
    resolvedBranch = branch || null;
  } else {
    const inspected = inspectRemote(sourceRepo, branch);
    remoteCommit = inspected.remoteCommit;
    resolvedBranch = inspected.resolvedBranch;
  }
  const effectiveBranch = branch || resolvedBranch || null;
  const hasUpdate =
    slimmingToGlobal ||
    !previousCommit ||
    previousCommit.toLowerCase() !== remoteCommit.toLowerCase();

  if (opts.checkOnly) {
    return {
      ok: true,
      action: 'check',
      targetDir,
      mode,
      engineMode,
      ...(engineRoot ? { engineRoot } : {}),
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
    if (!opts.noHub) {
      tryRegisterProject(targetDir, { name: projectName, mode, adapters });
    }
    const diag = runDoctorDiagnostics(targetDir, adapters, { noHub: opts.noHub, engineRoot });
    return {
      ok: diag.doctorPassed,
      action: 'apply',
      targetDir,
      mode,
      engineMode,
      ...(engineRoot ? { engineRoot } : {}),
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

  const isPlainLocalSource = looksLikeLocalDir && !fs.existsSync(path.join(path.resolve(sourceRepo), '.git'));
  const tmpRoot = isPlainLocalSource ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'dev-coach-update-'));
  const cloneDir = isPlainLocalSource ? path.resolve(sourceRepo) : path.join(tmpRoot, 'kit-repo');

  try {
    if (!isPlainLocalSource) {
      const cloneArgs = ['clone', '--depth', '1'];
      if (effectiveBranch) {
        cloneArgs.push('--branch', effectiveBranch);
      }
      cloneArgs.push(sourceRepo, cloneDir);
      runGit(tmpRoot, cloneArgs, { timeout: 60000 });
    }

    if (!isKitSourceRepo(cloneDir)) {
      throw new Error(`远端仓库不是有效的 dev-coach-kit 套件仓库（${sourceRepo}），已中止更新且未修改本地文件。`);
    }

    const pkg = readJsonSafe(path.join(cloneDir, 'package.json'));
    const newVersion = (pkg && typeof pkg.version === 'string' && pkg.version.trim()) || previousVersion;
    const newCommit = isPlainLocalSource ? remoteCommit : runGit(cloneDir, ['rev-parse', 'HEAD']).trim().toLowerCase();
    const latestCommitMessage = isPlainLocalSource
      ? `local sync (${path.basename(cloneDir)})`
      : runGit(cloneDir, ['log', '-1', '--pretty=%s']).trim();
    let actualBranch = effectiveBranch;
    if (!isPlainLocalSource) {
      try {
        const sym = runGit(cloneDir, ['symbolic-ref', '--short', 'HEAD']).trim();
        if (sym) actualBranch = sym;
      } catch {
        // keep effectiveBranch when detached
      }
    }

    const bootstrapUrl = pathToFileURL(path.join(cloneDir, 'scripts', 'bootstrap.mjs')).href;
    const bootstrapMod = await import(bootstrapUrl);
    if (typeof bootstrapMod.deployKit !== 'function') {
      throw new Error('远端套件 scripts/bootstrap.mjs 缺少 deployKit 导出，无法执行更新。');
    }

    const deployResult = await bootstrapMod.deployKit({
      target: targetDir,
      agents: adapters,
      projectName,
      mode,
      engineMode,
      ...(engineRoot ? { engineRoot } : {}),
      ...(state && state.createdGeminiMd ? { withGeminiMd: true } : {}),
      commandStyle,
      sourceRepo,
      sourceBranch: actualBranch,
      sourceCommit: newCommit,
      protectedPaths,
      noHub: opts.noHub,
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
      if (!isCleanableManagedPath(rel, protectedPaths, engineMode, slimmingToGlobal)) continue;
      const diskPath = path.join(targetDir, rel);
      if (!fs.existsSync(diskPath)) continue;
      const diskHash = sha256Buffer(fs.readFileSync(diskPath));
      if (diskHash === oldHash) {
        fs.rmSync(diskPath, { force: true });
        pruneEmptyManagedParent(targetDir, rel);
        removed.push(rel);
      } else {
        preservedCustomFiles.push(rel);
      }
    }

    if (slimmingToGlobal) {
      const scriptsRoot = path.join(targetDir, '.dev-coach', 'scripts');
      if (fs.existsSync(scriptsRoot)) {
        for (const sub of ['adapters', 'lib', 'pet-widget', '']) {
          const dir = sub ? path.join(scriptsRoot, sub) : scriptsRoot;
          if (!fs.existsSync(dir)) continue;
          try {
            if (fs.readdirSync(dir).length === 0) {
              fs.rmdirSync(dir);
            }
          } catch {
            // ignore non-empty or permission errors
          }
        }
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

    refreshGitExcludeRules(targetDir, mode);
    if (!opts.noHub) {
      tryRegisterProject(targetDir, { name: projectName, mode, adapters });
    }

    const effectiveEngineRoot =
      (deployResult && deployResult.engineRoot) ||
      (readJsonSafe(statePath)?.engineRoot) ||
      engineRoot;
    const diag = runDoctorDiagnostics(targetDir, adapters, {
      noHub: opts.noHub,
      engineRoot: effectiveEngineRoot,
    });

    return {
      ok: diag.doctorPassed,
      action: 'apply',
      targetDir,
      mode,
      engineMode,
      previousEngineMode,
      slimmedFromFull: slimmingToGlobal,
      ...(effectiveEngineRoot ? { engineRoot: effectiveEngineRoot } : {}),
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
    if (tmpRoot) {
      rmDirRobust(tmpRoot);
    }
  }
}

export async function runGlobalUpdate(opts = {}) {
  const engineRoot = opts.engineRoot
    ? path.resolve(opts.engineRoot)
    : resolveDefaultGlobalEngineDir();
  const hubDir = opts.hubDir ? path.resolve(opts.hubDir) : resolveHubDir();
  const engineMeta = readGlobalEngineMeta(engineRoot) || {};
  const globalState = readGlobalState(engineRoot) || {};

  const sourceRepo =
    (opts.source && opts.source.trim()) ||
    (engineMeta.sourceRepo && String(engineMeta.sourceRepo).trim()) ||
    (globalState.sourceRepo && String(globalState.sourceRepo).trim()) ||
    (engineMeta.sourceRoot && fs.existsSync(engineMeta.sourceRoot) ? engineMeta.sourceRoot : '') ||
    KIT_ROOT_CANDIDATE;
  const branch =
    (opts.branch && opts.branch.trim()) ||
    (engineMeta.sourceBranch && String(engineMeta.sourceBranch).trim()) ||
    (globalState.sourceBranch && String(globalState.sourceBranch).trim()) ||
    '';
  const previousVersion = engineMeta.version || 'unknown';
  const previousCommit = engineMeta.sourceCommit || globalState.sourceCommit || null;

  const isLocalSource =
    !/^(?:https?:\/\/|ssh:\/\/|git@|file:\/\/)/i.test(sourceRepo) &&
    fs.existsSync(path.resolve(sourceRepo));
  let remoteCommit = null;
  let resolvedBranch = branch || null;
  if (isLocalSource) {
    const absLocal = path.resolve(sourceRepo);
    if (fs.existsSync(path.join(absLocal, '.git'))) {
      try {
        remoteCommit = runGit(absLocal, ['rev-parse', 'HEAD']).trim().toLowerCase();
      } catch {
        remoteCommit = null;
      }
    }
  } else {
    const inspected = inspectRemote(sourceRepo, branch);
    remoteCommit = inspected.remoteCommit;
    resolvedBranch = branch || inspected.resolvedBranch || null;
  }

  const hasUpdate = Boolean(
    !remoteCommit ||
    !previousCommit ||
    previousCommit.toLowerCase() !== remoteCommit.toLowerCase()
  );

  if (opts.checkOnly) {
    return {
      ok: true,
      action: 'check',
      scope: 'global',
      engineRoot,
      sourceRepo,
      sourceBranch: resolvedBranch,
      previousVersion,
      previousCommit,
      remoteCommit,
      hasUpdate,
      updated: false,
    };
  }

  const needsClone = !isLocalSource;
  const tmpRoot = needsClone ? fs.mkdtempSync(path.join(os.tmpdir(), 'dev-coach-global-update-')) : null;
  const activeKitRoot = needsClone ? path.join(tmpRoot, 'kit-repo') : path.resolve(sourceRepo);

  try {
    if (needsClone) {
      const cloneArgs = ['clone', '--depth', '1'];
      if (resolvedBranch) cloneArgs.push('--branch', resolvedBranch);
      cloneArgs.push(sourceRepo, activeKitRoot);
      runGit(tmpRoot, cloneArgs, { timeout: 60000 });
    }
    if (!isKitSourceRepo(activeKitRoot)) {
      throw new Error(`源目录不是有效的 dev-coach-kit 仓库: ${sourceRepo}`);
    }

    const pkg = readJsonSafe(path.join(activeKitRoot, 'package.json'));
    const newVersion = (pkg && typeof pkg.version === 'string' && pkg.version.trim()) || previousVersion;
    const newCommit = remoteCommit || null;

    syncGlobalEngine(activeKitRoot, engineRoot, {
      sourceRepo,
      sourceBranch: resolvedBranch,
      sourceCommit: newCommit,
    });

    const hosts = Array.isArray(opts.agents) && opts.agents.length > 0
      ? opts.agents
      : Array.isArray(globalState.hosts) && globalState.hosts.length > 0
        ? globalState.hosts
        : null;
    const commandStyle = globalState.commandStyle || 'both';
    const entrypoints = installGlobalEntrypoints({
      engineRoot,
      hosts,
      commandStyle,
      sourceRepo,
      sourceBranch: resolvedBranch,
      sourceCommit: newCommit,
    });
    const cliShim = installGlobalCliShim({
      engineRoot,
      skipSystemIntegration: Boolean(opts.skipSystemIntegration),
    });

    const syncedProjects = [];
    if (opts.syncProjects !== false && !opts.noHub) {
      const registry = readRegistry(hubDir);
      const projects = Array.isArray(registry.projects) ? registry.projects : [];
      for (const proj of projects) {
        const projPath = proj && proj.canonicalPath;
        if (!projPath || !fs.existsSync(projPath)) continue;
        if (isKitSourceRepo(projPath)) continue;
        const projState = readJsonSafe(path.join(projPath, '.dev-coach', 'state.json'));
        if (!projState) continue;
        const prevMode = projState.engineMode === 'global' ? 'global' : 'full';
        try {
          const res = await runUpdate({
            action: 'apply',
            checkOnly: false,
            source: activeKitRoot,
            branch: resolvedBranch || '',
            agents: null,
            target: projPath,
            noHub: Boolean(opts.noHub),
            force: true,
            json: true,
            engineModeOverride: 'global',
            slimToGlobal: prevMode === 'full',
            engineRoot,
          });
          syncedProjects.push({
            projectId: proj.projectId,
            name: proj.name,
            canonicalPath: projPath,
            ok: Boolean(res.ok),
            slimmedFromFull: Boolean(res.slimmedFromFull),
            removedScriptsCount: Array.isArray(res.removed)
              ? res.removed.filter((r) => r.startsWith('.dev-coach/scripts/')).length
              : 0,
            error: res.ok ? null : res.error || 'update failed',
          });
        } catch (err) {
          syncedProjects.push({
            projectId: proj.projectId,
            name: proj.name,
            canonicalPath: projPath,
            ok: false,
            slimmedFromFull: false,
            removedScriptsCount: 0,
            error: err.message,
          });
        }
      }
    }

    let hubRestarted = false;
    let hubStatus = null;
    if (!opts.noRestart && !opts.noHub) {
      const liveBefore = await checkLiveHub(hubDir, 500);
      if (liveBefore.alive) {
        const port = (liveBefore.hubJson && liveBefore.hubJson.port) || 4174;
        await stopHubDaemon({ hubDir });
        hubStatus = await ensureHubDaemonRunning({ engineRoot, hubDir, port });
        hubRestarted = Boolean(hubStatus && hubStatus.ok);
      }
    }

    return {
      ok: syncedProjects.every((p) => p.ok),
      action: 'apply',
      scope: 'global',
      engineRoot,
      sourceRepo,
      sourceBranch: resolvedBranch,
      previousVersion,
      newVersion,
      previousCommit,
      newCommit,
      hasUpdate,
      updated: true,
      entrypoints: {
        hosts: entrypoints.hosts,
        commandStyle: entrypoints.commandStyle,
        writtenCount: entrypoints.written.length,
        removedCount: entrypoints.removed.length,
      },
      cliShim: {
        systemShimPath: cliShim.systemShimPath,
        pathUpdateStatus: cliShim.pathUpdateStatus,
      },
      syncedProjects,
      hubRestarted,
      hubStatus,
    };
  } finally {
    if (tmpRoot) {
      rmDirRobust(tmpRoot);
    }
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
    const result = opts.global ? await runGlobalUpdate(opts) : await runUpdate(opts);
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.scope === 'global') {
      console.log('=== Dev Coach 全局更新完成 ===');
      console.log(`- 引擎目录：${result.engineRoot}`);
      console.log(`- 版本：v${result.previousVersion} -> v${result.newVersion}`);
      if (Array.isArray(result.syncedProjects)) {
        console.log(`- 已同步项目：${result.syncedProjects.length} 个`);
        for (const p of result.syncedProjects) {
          console.log(`  · ${p.name} (${p.ok ? 'OK' : 'FAIL'}${p.slimmedFromFull ? `, 已瘦身清理 ${p.removedScriptsCount} 个脚本` : ''})`);
        }
      }
      if (result.hubRestarted) {
        console.log(`- Hub 已重启：${result.hubStatus && result.hubStatus.url ? result.hubStatus.url : '4174'}`);
      }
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

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  main();
}
