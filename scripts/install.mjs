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
} from '../kit/tools/lib/engine-paths.mjs';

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
  console.log('用法: node scripts/install.mjs [选项]  (或 npx / dev-coach bin)');
  console.log('');
  console.log('零门槛一键安装 Dev/QA Coach 配套套件到目标项目（零外部依赖，不在目标项目留 .dev-coach-tmp）：');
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

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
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

try {
  main();
} catch (err) {
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
  } else {
    console.error(`❌ 安装失败：${err.message}`);
  }
  process.exit(1);
}
