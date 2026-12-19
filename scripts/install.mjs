#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SUPPORTED_MODES,
  SUPPORTED_AGENTS,
  EXPORT_TARGET_HOSTS,
  CLAU_RULE_FILE,
  WIND_WORD,
  CLINE_WORD,
  COPILOT_RULE_NAME,
} from '../kit/tools/lib/constants.mjs';
import {
  expandEqualsArgs,
  isSameDir,
  isSubDir,
  isKitSourceRepo,
  rmDirRobust,
} from '../kit/tools/lib/fs-git.mjs';
import {
  VALID_COMMAND_STYLES,
  DEFAULT_COMMAND_STYLE,
  parseAdaptersList,
} from '../kit/tools/command-style.mjs';
import {
  resolveToolPath,
  resolveDefaultGlobalEngineDir,
  resolveEngineRoot,
  readGlobalEngineMeta,
  syncGlobalEngine,
} from '../kit/tools/lib/engine-paths.mjs';
import {
  checkLiveHub,
  readRegistry,
  resolveHubDir,
  HUB_DEFAULT_PORT,
} from '../kit/tools/lib/hub-registry.mjs';
import {
  detectInstalledGlobalHosts,
  installGlobalEntrypoints,
  installGlobalCliShim,
  configureAutostart,
  ensureHubDaemonRunning,
  stopHubDaemon,
  readGlobalState,
} from '../kit/tools/lib/global-runtime.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const VALID_ENGINE_MODES = new Set(['global', 'lightweight', 'full', 'full-copy']);

function normalizeEngineMode(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return '';
  const norm = String(raw).trim().toLowerCase();
  if (!VALID_ENGINE_MODES.has(norm)) {
    throw new Error(`不支持的 --engine-mode 类型: ${raw}（仅支持 global, full）`);
  }
  return norm === 'global' || norm === 'lightweight' ? 'global' : 'full';
}

function printHelp() {
  const agentsDesc = [...SUPPORTED_AGENTS].join(', ');
  console.log('用法: dev-coach <subcommand> [选项]  或  node scripts/install.mjs [选项]');
  console.log('');
  console.log('全局优先子命令（推荐）：');
  console.log('  setup                       安装/同步全局引擎、CLI、宿主全局手动入口、自启、Hub 与桌宠');
  console.log('  init                        将当前/指定项目以轻量 global 模式接入全局引擎与 Hub');
  console.log('  update                      全局一键更新引擎、入口、已注册项目（自动瘦身旧 full）并重启 Hub');
  console.log('  hub <start|stop|restart|status|open>  管理全局 Hub 守护进程（默认 127.0.0.1:4174）');
  console.log('  pet <start|stop|restart|status|open>  管理桌面悬浮桌宠窗口');
  console.log('  run <tool> [args...]        运行全局或项目内工具脚本（如 dev-coach run doctor --json）');
  console.log('  status                      查看全局引擎、宿主入口、Hub、桌宠与已注册项目状态');
  console.log('');
  console.log('兼容直装选项（不带子命令时，默认保持 full 模式）：');
  console.log('  --target <dir>              目标项目根目录（默认当前工作目录）');
  console.log(`  --agents <list>             适配端（${agentsDesc} 或逗号组合，默认 cursor,codex）`);
  console.log('  --style, --command-style    指令风格（pinyin | en | both，默认 both）');
  console.log('  --mode <managed|stealth>    托管模式（默认 managed；stealth 自动写入 .git/info/exclude）');
  console.log('  --engine-mode <global|full> 引擎部署模式（full=项目内复制脚本；global=全局引擎共享，等价 --lightweight / --full-copy）');
  console.log('  --lightweight               等价于 --engine-mode global（项目仅保留轻量状态与 MCP 接线）');
  console.log('  --full-copy                 等价于 --engine-mode full（复制全部工具脚本到 .dev-coach/scripts/）');
  console.log('  --engine-root <dir>         指定全局引擎目录（默认 DEV_COACH_ENGINE_DIR 或 ~/.dev-coach-engine）');
  console.log('  --install-git-hook          安装 Git pre-commit 硬门禁守卫钩子');
  console.log('  --with-gemini-md            在 antigravity 托管模式下同步维护根目录 GEMINI.md 区块');
  console.log('  --export <outDir>           导出独立多宿主插件包到指定外部目录（不修改目标项目）');
  console.log('  --source <url|dir>          可选源仓库地址或本地目录（默认使用当前套件仓库）');
  console.log('  --branch <name>             可选远端分支名（仅克隆外部仓库时生效）');
  console.log('  --project-name <name>       可选项目名称');
  console.log('  --no-hub                    跳过向全局 ~/.dev-coach-hub/ 注册当前项目');
  console.log('  --dry-run                   仅预检参数与目录边界并输出计划，不写入任何文件');
  console.log('  --json                      输出机器可读 JSON');
  console.log('  --help, -h                  显示帮助并退出');
}

function readFlagValue(argv, index, flag) {
  const val = argv[index + 1];
  if (val === undefined || val === '' || val.startsWith('-')) {
    throw new Error(`${flag} 缺少有效参数值`);
  }
  return val;
}

function parseCliArgs(rawArgv) {
  const argv = expandEqualsArgs(rawArgv);
  const envEngineMode = normalizeEngineMode(process.env.DEV_COACH_ENGINE_MODE);
  const opts = {
    target: process.cwd(),
    agents: ['cursor', 'codex'],
    agentsExplicit: false,
    rawAgents: '',
    style: DEFAULT_COMMAND_STYLE,
    mode: 'managed',
    engineMode: envEngineMode || 'full',
    engineRoot: '',
    installGitHook: false,
    withGeminiMd: false,
    exportDir: '',
    source: '',
    branch: '',
    projectName: '',
    noHub: false,
    dryRun: false,
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--no-hub') {
      opts.noHub = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--lightweight') {
      opts.engineMode = 'global';
    } else if (arg === '--full-copy') {
      opts.engineMode = 'full';
    } else if (arg === '--install-git-hook') {
      opts.installGitHook = true;
    } else if (arg === '--with-gemini-md') {
      opts.withGeminiMd = true;
    } else if (arg === '--target') {
      opts.target = path.resolve(readFlagValue(argv, i, '--target'));
      i += 1;
    } else if (arg === '--agents') {
      opts.rawAgents = readFlagValue(argv, i, '--agents');
      opts.agentsExplicit = true;
      i += 1;
    } else if (arg === '--style' || arg === '--command-style') {
      const val = readFlagValue(argv, i, arg).trim().toLowerCase();
      if (!VALID_COMMAND_STYLES.has(val)) {
        throw new Error(`不支持的 ${arg} 类型: ${val}（仅支持 pinyin, en, both）`);
      }
      opts.style = val;
      i += 1;
    } else if (arg === '--mode') {
      const val = readFlagValue(argv, i, '--mode').trim().toLowerCase();
      if (!SUPPORTED_MODES.has(val)) {
        throw new Error(`不支持的 --mode 类型: ${val}（仅支持 managed, stealth）`);
      }
      opts.mode = val;
      i += 1;
    } else if (arg === '--engine-mode') {
      opts.engineMode = normalizeEngineMode(readFlagValue(argv, i, '--engine-mode'));
      i += 1;
    } else if (arg === '--engine-root') {
      opts.engineRoot = path.resolve(readFlagValue(argv, i, '--engine-root'));
      i += 1;
    } else if (arg === '--export') {
      opts.exportDir = path.resolve(readFlagValue(argv, i, '--export'));
      i += 1;
    } else if (arg === '--source') {
      opts.source = readFlagValue(argv, i, '--source').trim();
      i += 1;
    } else if (arg === '--branch') {
      opts.branch = readFlagValue(argv, i, '--branch').trim();
      i += 1;
    } else if (arg === '--project-name') {
      opts.projectName = readFlagValue(argv, i, '--project-name').trim();
      i += 1;
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }

  if (opts.agentsExplicit) {
    const tokens = opts.rawAgents
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (opts.exportDir && tokens.length === 1 && tokens[0] === 'all') {
      opts.agents = ['all'];
    } else {
      opts.agents = parseAdaptersList(opts.rawAgents);
    }
  }

  if (!opts.exportDir) {
    for (const agent of opts.agents) {
      if (!SUPPORTED_AGENTS.has(agent)) {
        throw new Error(`不支持的适配端: ${agent}`);
      }
    }
  }

  return opts;
}

function assertSafeTarget(targetRoot) {
  if (
    isSameDir(targetRoot, REPO_ROOT) ||
    isSubDir(targetRoot, REPO_ROOT) ||
    isKitSourceRepo(targetRoot, { requireQaCheck: true })
  ) {
    throw new Error(`禁止将开发助手安装到源套件仓库目录（${targetRoot}），请使用 --target <目标项目目录>`);
  }
}

function assertSafeExportDir(outDir) {
  if (
    isSameDir(outDir, REPO_ROOT) ||
    isSubDir(outDir, REPO_ROOT) ||
    isKitSourceRepo(outDir, { requireQaCheck: true })
  ) {
    throw new Error(`禁止将插件导出到源套件仓库目录（${outDir}），请使用 --export 指定仓库外部目录`);
  }
}

function resolveInstallStrategy(opts) {
  if (!opts.source) {
    return { kind: 'local-repo', kitRoot: REPO_ROOT, passSource: '' };
  }
  const looksLikeRemote = /^(?:https?:\/\/|ssh:\/\/|git@|file:\/\/)/i.test(opts.source);
  if (!looksLikeRemote) {
    const absSource = path.resolve(opts.source);
    if (!fs.existsSync(absSource)) {
      throw new Error(`指定的本地源目录不存在: ${opts.source}`);
    }
    if (isSameDir(absSource, REPO_ROOT)) {
      return { kind: 'local-repo', kitRoot: REPO_ROOT, passSource: opts.source };
    }
    if (
      isKitSourceRepo(absSource, { requireQaCheck: true }) &&
      !fs.existsSync(path.join(absSource, '.git'))
    ) {
      return { kind: 'local-dir', kitRoot: absSource, passSource: absSource };
    }
  }
  return { kind: 'git-clone', kitRoot: null, passSource: opts.source };
}

function runDoctorJson(targetRoot, { noHub = false, engineRoot = null } = {}) {
  const doctorScript = resolveToolPath(targetRoot, 'doctor.mjs', engineRoot || REPO_ROOT);
  if (!fs.existsSync(doctorScript)) {
    return null;
  }
  try {
    const doctorArgs = [doctorScript, '--target', targetRoot, '--json', ...(noHub ? ['--no-hub'] : [])];
    const out = execFileSync(process.execPath, doctorArgs, {
      cwd: targetRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(out);
  } catch (err) {
    if (err && err.stdout) {
      try {
        return JSON.parse(String(err.stdout));
      } catch {
        // ignore
      }
    }
    return { ok: false, error: (err && err.message) || 'doctor.mjs 执行失败' };
  }
}

function runExportFlow(opts, strategy) {
  assertSafeExportDir(opts.exportDir);
  const validExportHosts = new Set(EXPORT_TARGET_HOSTS);
  let targetHosts;
  if (!opts.agentsExplicit) {
    targetHosts = [...EXPORT_TARGET_HOSTS];
  } else if (opts.agents.length === 1 && opts.agents[0] === 'all') {
    targetHosts = [...EXPORT_TARGET_HOSTS];
  } else {
    for (const h of opts.agents) {
      if (!validExportHosts.has(h)) {
        throw new Error(`不支持导出插件的宿主: ${h}（支持 ${EXPORT_TARGET_HOSTS.join(', ')} 或 all）`);
      }
    }
    targetHosts = opts.agents;
  }

  if (opts.dryRun) {
    const preview = {
      ok: true,
      dryRun: true,
      exportDir: opts.exportDir,
      hosts: targetHosts,
      commandStyle: opts.style,
      ...(opts.engineRoot ? { engineRoot: opts.engineRoot } : {}),
      sourceStrategy: strategy.kind,
      source: opts.source || REPO_ROOT,
    };
    if (opts.json) {
      console.log(JSON.stringify(preview, null, 2));
    } else {
      console.log(`🧪 [Dry-Run] 预计向 ${opts.exportDir} 导出插件（宿主: ${targetHosts.join(', ')}）`);
    }
    return;
  }

  let tmpCloneRoot = null;
  try {
    let activeKitRoot = strategy.kitRoot;
    if (strategy.kind === 'git-clone') {
      tmpCloneRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-coach-install-'));
      const cloneDir = path.join(tmpCloneRoot, 'kit-src');
      const cloneArgs = ['clone', '--depth', '1'];
      if (opts.branch) {
        cloneArgs.push('-b', opts.branch);
      }
      cloneArgs.push(opts.source, cloneDir);
      execFileSync('git', cloneArgs, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      activeKitRoot = cloneDir;
    }

    const exportScript = path.join(activeKitRoot, 'kit', 'tools', 'export-plugin.mjs');
    if (!fs.existsSync(exportScript)) {
      throw new Error(`源套件缺少 kit/tools/export-plugin.mjs: ${activeKitRoot}`);
    }

    const invokeExport = (hostArg, outDirArg) => {
      const expArgs = [
        exportScript,
        '--host',
        hostArg,
        '--out',
        outDirArg,
        '--command-style',
        opts.style,
        '--json',
      ];
      if (opts.engineRoot) {
        expArgs.push('--engine-root', opts.engineRoot);
      }
      const out = execFileSync(process.execPath, expArgs, {
        cwd: activeKitRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return JSON.parse(out);
    };

    let result;
    if (targetHosts.length === EXPORT_TARGET_HOSTS.length && (!opts.agentsExplicit || (opts.agents.length === 1 && opts.agents[0] === 'all'))) {
      result = invokeExport('all', opts.exportDir);
    } else if (targetHosts.length === 1) {
      result = invokeExport(targetHosts[0], opts.exportDir);
    } else {
      const exportsList = targetHosts.map((h) => invokeExport(h, path.join(opts.exportDir, h)));
      result = {
        ok: true,
        outDir: opts.exportDir,
        commandStyle: opts.style,
        hosts: targetHosts,
        exports: exportsList,
      };
    }

    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`✅ 插件导出完成（宿主: ${targetHosts.join(', ')}）-> ${opts.exportDir}`);
    }
  } finally {
    if (tmpCloneRoot) {
      rmDirRobust(tmpCloneRoot);
    }
  }
}

const SUBCOMMANDS = new Set(['setup', 'init', 'update', 'hub', 'pet', 'run', 'status']);

function parseSubOpts(rawArgv) {
  const argv = expandEqualsArgs(rawArgv);
  const opts = {
    positionals: [],
    target: process.cwd(),
    agents: null,
    style: DEFAULT_COMMAND_STYLE,
    styleExplicit: false,
    mode: 'managed',
    engineMode: 'global',
    engineRoot: '',
    hubDir: '',
    port: HUB_DEFAULT_PORT,
    source: '',
    branch: '',
    projectName: '',
    installGitHook: false,
    withGeminiMd: false,
    noHub: false,
    noPet: false,
    noAutostart: false,
    noSyncProjects: false,
    noRestart: false,
    checkOnly: false,
    force: false,
    projectOnly: false,
    petMode: '',
    skipSystemIntegration: process.env.DEV_COACH_SKIP_SYSTEM_INTEGRATION === '1',
    dryRun: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--target') {
      opts.target = path.resolve(readFlagValue(argv, i, '--target'));
      i += 1;
    } else if (arg === '--agents') {
      opts.agents = parseAdaptersList(readFlagValue(argv, i, '--agents'));
      i += 1;
    } else if (arg === '--style' || arg === '--command-style') {
      const val = readFlagValue(argv, i, arg).trim().toLowerCase();
      if (!VALID_COMMAND_STYLES.has(val)) {
        throw new Error(`不支持的 ${arg} 类型: ${val}（仅支持 pinyin, en, both）`);
      }
      opts.style = val;
      opts.styleExplicit = true;
      i += 1;
    } else if (arg === '--mode') {
      const val = readFlagValue(argv, i, '--mode').trim().toLowerCase();
      if (SUPPORTED_MODES.has(val)) {
        opts.mode = val;
      } else {
        opts.petMode = val;
      }
      i += 1;
    } else if (arg === '--engine-mode') {
      opts.engineMode = normalizeEngineMode(readFlagValue(argv, i, '--engine-mode'));
      i += 1;
    } else if (arg === '--lightweight') {
      opts.engineMode = 'global';
    } else if (arg === '--full-copy') {
      opts.engineMode = 'full';
    } else if (arg === '--engine-root') {
      opts.engineRoot = path.resolve(readFlagValue(argv, i, '--engine-root'));
      i += 1;
    } else if (arg === '--hub-dir') {
      opts.hubDir = path.resolve(readFlagValue(argv, i, '--hub-dir'));
      i += 1;
    } else if (arg === '--port') {
      const p = Number.parseInt(readFlagValue(argv, i, '--port'), 10);
      if (!Number.isInteger(p) || p <= 0 || p > 65535) throw new Error(`无效端口号: ${argv[i + 1]}`);
      opts.port = p;
      i += 1;
    } else if (arg === '--source') {
      opts.source = readFlagValue(argv, i, '--source').trim();
      i += 1;
    } else if (arg === '--branch') {
      opts.branch = readFlagValue(argv, i, '--branch').trim();
      i += 1;
    } else if (arg === '--project-name') {
      opts.projectName = readFlagValue(argv, i, '--project-name').trim();
      i += 1;
    } else if (arg === '--install-git-hook') {
      opts.installGitHook = true;
    } else if (arg === '--with-gemini-md') {
      opts.withGeminiMd = true;
    } else if (arg === '--no-hub') {
      opts.noHub = true;
    } else if (arg === '--no-pet') {
      opts.noPet = true;
    } else if (arg === '--no-autostart') {
      opts.noAutostart = true;
    } else if (arg === '--no-sync-projects') {
      opts.noSyncProjects = true;
    } else if (arg === '--no-restart') {
      opts.noRestart = true;
    } else if (arg === '--check') {
      opts.checkOnly = true;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--project-only') {
      opts.projectOnly = true;
    } else if (arg === '--skip-system-integration') {
      opts.skipSystemIntegration = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else {
      opts.positionals.push(arg);
    }
  }
  return opts;
}

function resolveGitMeta(dir) {
  let sourceRepo = null;
  let sourceBranch = null;
  let sourceCommit = null;
  try {
    sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim().toLowerCase() || null;
  } catch {
    sourceCommit = null;
  }
  try {
    const b = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (b) sourceBranch = b;
  } catch {
    sourceBranch = null;
  }
  try {
    const r = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (r) sourceRepo = r;
  } catch {
    sourceRepo = null;
  }
  return { sourceRepo, sourceBranch, sourceCommit };
}

function openUrlSimple(url) {
  if (process.platform === 'win32') {
    execFileSync('cmd.exe', ['/c', 'start', '', url], { stdio: 'ignore', windowsHide: true });
  } else if (process.platform === 'darwin') {
    execFileSync('open', [url], { stdio: 'ignore' });
  } else {
    execFileSync('xdg-open', [url], { stdio: 'ignore' });
  }
}

async function handleSetupSubcommand(rawArgs) {
  const opts = parseSubOpts(rawArgs);
  const engineRoot = opts.engineRoot || resolveDefaultGlobalEngineDir();
  const hubDir = opts.hubDir || resolveHubDir();
  const strategy = resolveInstallStrategy({ source: opts.source });
  const detected = detectInstalledGlobalHosts();
  const hosts = opts.agents && opts.agents.length > 0 ? opts.agents : detected.hosts;

  if (opts.dryRun) {
    const payload = {
      ok: true,
      command: 'setup',
      dryRun: true,
      engineRoot,
      hubDir,
      port: opts.port,
      detectedHosts: detected.hosts,
      hosts,
      commandStyle: opts.style,
      source: opts.source || REPO_ROOT,
      noHub: opts.noHub,
      noPet: opts.noPet,
      noAutostart: opts.noAutostart,
    };
    if (opts.json) console.log(JSON.stringify(payload, null, 2));
    else console.log(`🧪 [Dry-Run] 全局安装目标: ${engineRoot} | 宿主: ${hosts.join(', ') || '(未检测到)'}`);
    return;
  }

  let tmpCloneRoot = null;
  try {
    let activeKitRoot = strategy.kitRoot || REPO_ROOT;
    if (strategy.kind === 'git-clone') {
      tmpCloneRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-coach-setup-'));
      const cloneDir = path.join(tmpCloneRoot, 'kit-src');
      const cloneArgs = ['clone', '--depth', '1'];
      if (opts.branch) cloneArgs.push('-b', opts.branch);
      cloneArgs.push(opts.source, cloneDir);
      execFileSync('git', cloneArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      activeKitRoot = cloneDir;
    }

    const gitMeta = resolveGitMeta(activeKitRoot);
    const sourceRepo = opts.source && /^(?:https?:\/\/|ssh:\/\/|git@|file:\/\/)/i.test(opts.source)
      ? opts.source
      : gitMeta.sourceRepo || opts.source || activeKitRoot;
    const syncRes = syncGlobalEngine(activeKitRoot, engineRoot, {
      sourceRepo,
      sourceBranch: opts.branch || gitMeta.sourceBranch,
      sourceCommit: gitMeta.sourceCommit,
    });
    const cliShim = installGlobalCliShim({
      engineRoot,
      skipSystemIntegration: opts.skipSystemIntegration,
    });
    const entrypoints = installGlobalEntrypoints({
      engineRoot,
      hosts,
      commandStyle: opts.style,
      sourceRepo,
      sourceBranch: opts.branch || gitMeta.sourceBranch,
      sourceCommit: gitMeta.sourceCommit,
    });
    const autostart = opts.noAutostart
      ? { ok: true, skipped: true, reason: 'no-autostart', files: [] }
      : configureAutostart({
          engineRoot,
          hubDir,
          port: opts.port,
          skipSystemIntegration: opts.skipSystemIntegration,
          includePet: true,
        });

    let hubStatus = null;
    if (!opts.noHub) {
      if (autostart && autostart.systemdStatus === 'ENABLED') {
        await new Promise((resolve) => setTimeout(resolve, 800));
      }
      hubStatus = await ensureHubDaemonRunning({ engineRoot, hubDir, port: opts.port });
    }

    let petStatus = null;
    if (!opts.noHub && !opts.noPet) {
      const launcherScript = path.join(engineRoot, 'clients', 'pet-shell', 'launcher.mjs');
      try {
        const out = execFileSync(
          process.execPath,
          [launcherScript, 'start', '--port', String(opts.port), '--hub-dir', hubDir, '--engine-root', engineRoot, '--json'],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        );
        petStatus = JSON.parse(out);
      } catch (err) {
        petStatus = { ok: false, error: err.message };
      }
    }

    const outPayload = {
      ok: true,
      command: 'setup',
      engineRoot,
      hubDir,
      version: syncRes.version || null,
      sourceRepo,
      sourceCommit: gitMeta.sourceCommit,
      detectedHosts: detected.hosts,
      hosts: entrypoints.hosts,
      commandStyle: entrypoints.commandStyle,
      cliShim,
      entrypoints: {
        hosts: entrypoints.hosts,
        commandStyle: entrypoints.commandStyle,
        writtenCount: entrypoints.written.length,
        removedCount: entrypoints.removed.length,
      },
      autostart,
      hubStatus,
      petStatus,
    };

    if (opts.json) {
      console.log(JSON.stringify(outPayload, null, 2));
    } else {
      console.log(`✅ Dev Coach 全局安装完成：${engineRoot}`);
      console.log(`- 已探测并安装手动入口宿主：${entrypoints.hosts.join(', ') || '(无)'}`);
      console.log(`- CLI 入口：${cliShim.systemShimPath || cliShim.engineBinDir}`);
      if (hubStatus && hubStatus.ok) console.log(`- Hub 总看板：${hubStatus.url}/`);
      if (petStatus && petStatus.ok) console.log(`- 桌面桌宠：已启动（${petStatus.mode}）`);
      console.log('👉 在任意项目中输入 /dc-init（Codex: $dc-init）或运行 dev-coach init 即可按需接入。');
    }
  } finally {
    if (tmpCloneRoot) rmDirRobust(tmpCloneRoot);
  }
}

async function handleInitSubcommand(rawArgs) {
  const opts = parseSubOpts(rawArgs);
  if (opts.positionals.length > 0 && opts.target === process.cwd()) {
    opts.target = path.resolve(opts.positionals[0]);
  }
  assertSafeTarget(opts.target);
  const engineRoot = opts.engineRoot || resolveDefaultGlobalEngineDir();
  const hubDir = opts.hubDir || resolveHubDir();
  const detected = detectInstalledGlobalHosts();
  const agents = opts.agents && opts.agents.length > 0
    ? opts.agents
    : detected.hosts.length > 0
      ? detected.hosts
      : ['codex', 'cursor'];
  const engineMode = opts.engineMode || 'global';

  if (engineMode === 'global' && !fs.existsSync(path.join(engineRoot, 'kit', 'tools', 'doctor.mjs'))) {
    const gitMeta = resolveGitMeta(REPO_ROOT);
    syncGlobalEngine(REPO_ROOT, engineRoot, {
      sourceRepo: opts.source || gitMeta.sourceRepo || REPO_ROOT,
      sourceBranch: opts.branch || gitMeta.sourceBranch,
      sourceCommit: gitMeta.sourceCommit,
    });
  }

  const bootstrapScript = fs.existsSync(path.join(engineRoot, 'scripts', 'bootstrap.mjs')) && engineMode === 'global'
    ? path.join(engineRoot, 'scripts', 'bootstrap.mjs')
    : path.join(REPO_ROOT, 'scripts', 'bootstrap.mjs');
  const engineMeta = readGlobalEngineMeta(engineRoot) || {};
  const gitMeta = resolveGitMeta(REPO_ROOT);
  const sourceRepo = opts.source || engineMeta.sourceRepo || gitMeta.sourceRepo || null;

  const bootArgs = [
    bootstrapScript,
    '--target',
    opts.target,
    '--agents',
    agents.join(','),
    '--command-style',
    opts.style,
    '--mode',
    opts.mode,
    '--engine-mode',
    engineMode,
    '--skip-doctor',
  ];
  if (engineMode === 'global') bootArgs.push('--engine-root', engineRoot);
  if (opts.installGitHook) bootArgs.push('--install-git-hook');
  if (opts.withGeminiMd) bootArgs.push('--with-gemini-md');
  if (opts.projectName) bootArgs.push('--project-name', opts.projectName);
  if (sourceRepo) bootArgs.push('--source', sourceRepo);
  if (opts.branch) bootArgs.push('--branch', opts.branch);
  if (opts.noHub) bootArgs.push('--no-hub');

  execFileSync(process.execPath, bootArgs, {
    cwd: opts.target,
    encoding: 'utf8',
    env: { ...process.env, DEV_COACH_HUB_DIR: hubDir },
    stdio: opts.json ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });

  if (opts.mode === 'stealth' && fs.existsSync(path.join(opts.target, '.git'))) {
    const continueScript = resolveToolPath(opts.target, 'continue.mjs', engineRoot);
    if (fs.existsSync(continueScript)) {
      execFileSync(process.execPath, [continueScript, 'mode', '--target', opts.target, '--set', 'stealth'], {
        cwd: opts.target,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }
  }

  let hubStatus = null;
  if (!opts.noHub) {
    hubStatus = await ensureHubDaemonRunning({
      engineRoot,
      hubDir,
      port: opts.port,
      projectDir: opts.target,
    });
  }

  const doctor = runDoctorJson(opts.target, { noHub: opts.noHub, engineRoot });
  const payload = {
    ok: Boolean(!doctor || doctor.ok !== false),
    command: 'init',
    target: opts.target,
    engineMode,
    engineRoot,
    agents,
    commandStyle: opts.style,
    mode: opts.mode,
    hubStatus,
    doctor,
  };
  if (opts.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(`✅ 项目已接入全局 Dev Coach（${engineMode} 模式）：${opts.target}`);
    console.log(`- 适配宿主：${agents.join(', ')} | 指令风格：${opts.style}`);
    if (hubStatus && hubStatus.ok) console.log(`- 共享总看板：${hubStatus.url}/（桌宠：dev-coach pet）`);
    if (doctor) console.log(`- 自检结果：${doctor.ok ? '全部通过' : '存在异常，请查看详情'}`);
  }
  if (doctor && doctor.ok === false) process.exit(1);
}

async function handleUpdateSubcommand(rawArgs) {
  const opts = parseSubOpts(rawArgs);
  const engineRoot = opts.engineRoot || resolveDefaultGlobalEngineDir();
  const hubDir = opts.hubDir || resolveHubDir();
  const updateScript = fs.existsSync(path.join(engineRoot, 'kit', 'tools', 'update.mjs'))
    ? path.join(engineRoot, 'kit', 'tools', 'update.mjs')
    : path.join(REPO_ROOT, 'kit', 'tools', 'update.mjs');

  const args = [updateScript];
  if (!opts.projectOnly) {
    args.push('--global', '--engine-root', engineRoot);
    if (opts.noSyncProjects) args.push('--no-sync-projects');
    if (opts.noRestart) args.push('--no-restart');
  } else {
    args.push('--target', opts.target);
    if (opts.engineMode === 'global') args.push('--engine-mode', 'global', '--engine-root', engineRoot);
  }
  if (opts.checkOnly) args.push('--check');
  if (opts.force) args.push('--force');
  if (opts.source) args.push('--source', opts.source);
  if (opts.branch) args.push('--branch', opts.branch);
  if (opts.agents && opts.agents.length > 0) args.push('--agents', opts.agents.join(','));
  if (opts.noHub) args.push('--no-hub');
  if (opts.json) args.push('--json');

  const res = execFileSync(process.execPath, args, {
    cwd: opts.projectOnly ? opts.target : process.cwd(),
    encoding: 'utf8',
    env: {
      ...process.env,
      DEV_COACH_HUB_DIR: hubDir,
      ...(opts.skipSystemIntegration ? { DEV_COACH_SKIP_SYSTEM_INTEGRATION: '1' } : {}),
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  void res;
}

async function handleHubSubcommand(rawArgs) {
  const opts = parseSubOpts(rawArgs);
  const action = (opts.positionals[0] || 'status').toLowerCase();
  const engineRoot = opts.engineRoot || resolveDefaultGlobalEngineDir();
  const hubDir = opts.hubDir || resolveHubDir();

  let payload;
  if (action === 'start') {
    payload = await ensureHubDaemonRunning({ engineRoot, hubDir, port: opts.port });
  } else if (action === 'stop') {
    payload = await stopHubDaemon({ hubDir });
  } else if (action === 'restart') {
    await stopHubDaemon({ hubDir });
    payload = await ensureHubDaemonRunning({ engineRoot, hubDir, port: opts.port });
  } else if (action === 'open') {
    const started = await ensureHubDaemonRunning({ engineRoot, hubDir, port: opts.port });
    if (started.ok && started.url) openUrlSimple(`${started.url}/`);
    payload = started;
  } else {
    const live = await checkLiveHub(hubDir, 500);
    payload = {
      ok: true,
      running: live.alive && live.httpAlive,
      pid: live.hubJson ? live.hubJson.pid : null,
      port: live.hubJson ? live.hubJson.port : opts.port,
      url: live.hubJson && live.hubJson.port ? `http://127.0.0.1:${live.hubJson.port}` : null,
      hubDir,
    };
  }
  if (opts.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(JSON.stringify(payload));
  }
  if (payload.ok === false) process.exit(1);
}

function handlePetSubcommand(rawArgs) {
  const engineRoot = resolveDefaultGlobalEngineDir();
  const launcher = fs.existsSync(path.join(engineRoot, 'clients', 'pet-shell', 'launcher.mjs'))
    ? path.join(engineRoot, 'clients', 'pet-shell', 'launcher.mjs')
    : path.join(REPO_ROOT, 'clients', 'pet-shell', 'launcher.mjs');
  try {
    execFileSync(process.execPath, [launcher, ...rawArgs], {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: process.env,
    });
  } catch (err) {
    process.exit((err && typeof err.status === 'number') ? err.status : 1);
  }
}

function handleRunSubcommand(rawArgs) {
  const toolName = rawArgs[0];
  if (!toolName || toolName === '--help' || toolName === '-h') {
    console.error('用法: dev-coach run <tool> [args...]');
    process.exit(toolName ? 0 : 1);
  }
  const restArgs = rawArgs.slice(1);
  const normalized = path.extname(toolName) ? toolName : `${toolName}.mjs`;
  const engineRoot = resolveEngineRoot(process.cwd());
  const toolPath = resolveToolPath(process.cwd(), normalized, engineRoot);
  if (!fs.existsSync(toolPath)) {
    console.error(`❌ 未找到工具脚本: ${toolName}（解析路径: ${toolPath}）`);
    process.exit(1);
  }
  try {
    execFileSync(process.execPath, [toolPath, ...restArgs], {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: process.env,
    });
  } catch (err) {
    process.exit((err && typeof err.status === 'number') ? err.status : 1);
  }
}

async function handleStatusSubcommand(rawArgs) {
  const opts = parseSubOpts(rawArgs);
  const engineRoot = opts.engineRoot || resolveDefaultGlobalEngineDir();
  const hubDir = opts.hubDir || resolveHubDir();
  const meta = readGlobalEngineMeta(engineRoot);
  const gState = readGlobalState(engineRoot);
  const liveHub = await checkLiveHub(hubDir, 500);
  const registry = readRegistry(hubDir);
  const petStatePath = path.join(hubDir, 'pet-state.json');
  const petState = fs.existsSync(petStatePath) ? JSON.parse(fs.readFileSync(petStatePath, 'utf8')) : null;
  let petRunning = false;
  if (petState && Number.isInteger(petState.pid)) {
    try {
      process.kill(petState.pid, 0);
      petRunning = true;
    } catch {
      petRunning = false;
    }
  }
  const projects = (registry.projects || []).map((p) => {
    const pStatePath = p.canonicalPath ? path.join(p.canonicalPath, '.dev-coach', 'state.json') : '';
    let engineMode = 'unknown';
    if (pStatePath && fs.existsSync(pStatePath)) {
      try {
        const ps = JSON.parse(fs.readFileSync(pStatePath, 'utf8'));
        engineMode = ps.engineMode || 'full';
      } catch {
        engineMode = 'unknown';
      }
    }
    return {
      projectId: p.projectId,
      name: p.name,
      canonicalPath: p.canonicalPath,
      engineMode,
      petState: p.pet && p.pet.state,
      personaId: p.pet && p.pet.personaId,
    };
  });

  const payload = {
    ok: true,
    command: 'status',
    engineRoot,
    engineInstalled: Boolean(meta),
    version: meta && meta.version,
    sourceRepo: (meta && meta.sourceRepo) || (gState && gState.sourceRepo) || null,
    globalHosts: (gState && gState.hosts) || [],
    hub: {
      hubDir,
      running: Boolean(liveHub.alive && liveHub.httpAlive),
      pid: liveHub.hubJson ? liveHub.hubJson.pid : null,
      port: liveHub.hubJson ? liveHub.hubJson.port : opts.port,
      url: liveHub.hubJson && liveHub.hubJson.port ? `http://127.0.0.1:${liveHub.hubJson.port}` : null,
    },
    pet: {
      running: petRunning,
      pid: petRunning && petState ? petState.pid : null,
      mode: petState ? petState.mode : null,
    },
    projects,
  };
  if (opts.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(`=== Dev Coach 全局状态 ===`);
    console.log(`- 全局引擎：${engineRoot} (${meta ? `v${meta.version}` : '未安装'})`);
    console.log(`- 全局入口宿主：${payload.globalHosts.join(', ') || '(未安装)'}`);
    console.log(`- Hub 总看板：${payload.hub.running ? `运行中 ${payload.hub.url}/ (PID=${payload.hub.pid})` : '未运行'}`);
    console.log(`- 桌面桌宠：${payload.pet.running ? `运行中 (PID=${payload.pet.pid}, ${payload.pet.mode})` : '未运行'}`);
    console.log(`- 已注册项目：${projects.length} 个`);
    for (const p of projects) {
      console.log(`  · ${p.name} [${p.engineMode}] (${p.personaId}: ${p.petState}) -> ${p.canonicalPath}`);
    }
  }
}

async function main() {
  const rawArgv = process.argv.slice(2);
  if (rawArgv.length > 0 && SUBCOMMANDS.has(rawArgv[0].toLowerCase())) {
    const sub = rawArgv[0].toLowerCase();
    const rest = rawArgv.slice(1);
    if (sub === 'setup') return handleSetupSubcommand(rest);
    if (sub === 'init') return handleInitSubcommand(rest);
    if (sub === 'update') return handleUpdateSubcommand(rest);
    if (sub === 'hub') return handleHubSubcommand(rest);
    if (sub === 'pet') return handlePetSubcommand(rest);
    if (sub === 'run') return handleRunSubcommand(rest);
    if (sub === 'status') return handleStatusSubcommand(rest);
  }
  const opts = parseCliArgs(rawArgv);
  const strategy = resolveInstallStrategy(opts);

  if (opts.exportDir) {
    runExportFlow(opts, strategy);
    return;
  }

  assertSafeTarget(opts.target);
  const resolvedEngineRoot =
    opts.engineMode === 'global'
      ? opts.engineRoot || resolveDefaultGlobalEngineDir()
      : opts.engineRoot || '';

  if (opts.dryRun) {
    const preview = {
      ok: true,
      dryRun: true,
      target: opts.target,
      agents: opts.agents,
      commandStyle: opts.style,
      mode: opts.mode,
      engineMode: opts.engineMode,
      ...(resolvedEngineRoot ? { engineRoot: resolvedEngineRoot } : {}),
      installGitHook: opts.installGitHook,
      withGeminiMd: opts.withGeminiMd,
      sourceStrategy: strategy.kind,
      source: opts.source || REPO_ROOT,
      noHub: opts.noHub,
      ...(opts.branch ? { branch: opts.branch } : {}),
      ...(opts.projectName ? { projectName: opts.projectName } : {}),
      plannedArtifacts: [
        opts.engineMode === 'global' ? '.dev-coach/state.json' : '.dev-coach/scripts/',
        ...(opts.agents.includes('cursor') ? ['.cursor/'] : []),
        ...(opts.agents.includes('codex') ? ['.codex/'] : []),
        ...(opts.agents.includes('agents') ? ['.agents/skills/'] : []),
        ...(opts.agents.includes('antigravity') ? ['.agent/', '.antigravity/mcp.json'] : []),
        ...(opts.agents.includes('antigravity') && opts.withGeminiMd && opts.mode !== 'stealth' ? ['GEMINI.md'] : []),
        ...(opts.agents.includes('workbuddy') ? ['.workbuddy/'] : []),
        ...(opts.agents.includes('deepseekharness') ? ['.deepseek/'] : []),
        ...(opts.agents.includes('hermes') ? ['.hermes/'] : []),
        ...(opts.agents.includes('claudecode') && opts.mode !== 'stealth' ? [CLAU_RULE_FILE] : []),
        ...(opts.agents.includes('windsurfide') ? [`.${WIND_WORD}/`] : []),
        ...(opts.agents.includes('clineext') ? [`.${CLINE_WORD}rules`] : []),
        ...(opts.agents.includes('copilotcli') ? [`.github/${COPILOT_RULE_NAME}`] : []),
        ...(opts.agents.includes('opencodecli') ? ['opencode.json'] : []),
        'specs/',
        'qa/reports/',
        opts.mode === 'stealth' ? '.dev-coach/AGENTS.dev-coach.md' : 'AGENTS.md',
        ...(opts.installGitHook ? ['.git/hooks/pre-commit'] : []),
      ],
    };
    if (opts.json) {
      console.log(JSON.stringify(preview, null, 2));
    } else {
      console.log(`🧪 [Dry-Run] 预计向 ${opts.target} 安装 Dev/QA Coach`);
      console.log(`- 适配端: ${opts.agents.join(', ')} | 指令风格: ${opts.style} | 模式: ${opts.mode} | 引擎模式: ${opts.engineMode}`);
      console.log(`- 来源策略: ${strategy.kind} (${preview.source})`);
    }
    return;
  }

  let tmpCloneRoot = null;
  try {
    let activeKitRoot = strategy.kitRoot;
    if (strategy.kind === 'git-clone') {
      tmpCloneRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-coach-install-'));
      const cloneDir = path.join(tmpCloneRoot, 'kit-src');
      const cloneArgs = ['clone', '--depth', '1'];
      if (opts.branch) {
        cloneArgs.push('-b', opts.branch);
      }
      cloneArgs.push(opts.source, cloneDir);
      execFileSync('git', cloneArgs, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      activeKitRoot = cloneDir;
    }

    const bootstrapScript = path.join(activeKitRoot, 'scripts', 'bootstrap.mjs');
    if (!fs.existsSync(bootstrapScript)) {
      throw new Error(`源套件缺少 scripts/bootstrap.mjs: ${activeKitRoot}`);
    }

    const bootArgs = [
      bootstrapScript,
      '--target',
      opts.target,
      '--agents',
      opts.agents.join(','),
      '--command-style',
      opts.style,
      '--mode',
      opts.mode,
      '--engine-mode',
      opts.engineMode,
      '--skip-doctor',
    ];
    if (resolvedEngineRoot) {
      bootArgs.push('--engine-root', resolvedEngineRoot);
    }
    if (opts.installGitHook) {
      bootArgs.push('--install-git-hook');
    }
    if (opts.withGeminiMd) {
      bootArgs.push('--with-gemini-md');
    }
    if (opts.projectName) {
      bootArgs.push('--project-name', opts.projectName);
    }
    if (strategy.passSource) {
      bootArgs.push('--source', strategy.passSource);
    }
    if (opts.branch) {
      bootArgs.push('--branch', opts.branch);
    }
    if (opts.noHub) {
      bootArgs.push('--no-hub');
    }

    execFileSync(process.execPath, bootArgs, {
      cwd: opts.target,
      encoding: 'utf8',
      stdio: opts.json ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });

    if (opts.mode === 'stealth' && fs.existsSync(path.join(opts.target, '.git'))) {
      const continueScript = resolveToolPath(opts.target, 'continue.mjs', resolvedEngineRoot || activeKitRoot);
      if (fs.existsSync(continueScript)) {
        execFileSync(process.execPath, [continueScript, 'mode', '--target', opts.target, '--set', 'stealth'], {
          cwd: opts.target,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      }
    }

    const doctor = runDoctorJson(opts.target, {
      noHub: opts.noHub,
      engineRoot: resolvedEngineRoot || activeKitRoot,
    });
    const outPayload = {
      ok: Boolean(!doctor || doctor.ok !== false),
      target: opts.target,
      agents: opts.agents,
      commandStyle: opts.style,
      mode: opts.mode,
      engineMode: opts.engineMode,
      ...(resolvedEngineRoot ? { engineRoot: resolvedEngineRoot } : {}),
      ...(opts.installGitHook ? { installGitHook: true } : {}),
      noHub: opts.noHub,
      sourceStrategy: strategy.kind,
      source: opts.source || REPO_ROOT,
      doctor,
    };

    if (opts.json) {
      console.log(JSON.stringify(outPayload, null, 2));
    } else {
      console.log(`✅ 一键安装完成：${opts.target}`);
      console.log(`- 适配端: ${opts.agents.join(', ')} | 指令风格: ${opts.style} | 模式: ${opts.mode}`);
      if (doctor) {
        console.log(`- 自检结果: ${doctor.ok ? '全部通过' : `存在 ${doctor.failed || 1} 项异常`}`);
      }
      console.log('👉 下一步：在 AI 对话中输入 /dc-init（或 $dc-init）即可开始一键环境初始化与开发闭环。');
    }
    if (doctor && doctor.ok === false) {
      process.exit(1);
    }
  } finally {
    if (tmpCloneRoot) {
      rmDirRobust(tmpCloneRoot);
    }
  }
}

main().catch((err) => {
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
  } else {
    console.error(`❌ 安装失败：${err.message}`);
  }
  process.exit(1);
});
