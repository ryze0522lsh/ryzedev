import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import {
  COMMAND_PAIRS,
  DEFAULT_COMMAND_STYLE,
  UNIFIED_INIT_COMMAND,
} from './constants.mjs';
import {
  normalizePathSlashes,
  pruneEmptyDirsUpTo,
  readJsonSafe,
  sha256Buffer,
} from './fs-git.mjs';
import {
  resolveDefaultGlobalEngineDir,
} from './engine-paths.mjs';
import {
  HUB_DEFAULT_PORT,
  checkLiveHub,
  releaseHubLock,
  resolveHubDir,
  writeJsonAtomic,
} from './hub-registry.mjs';
import {
  renderCommandForHost,
  renderOpenAiYamlForHost,
  renderSkillForHost,
  rewriteGlobalToolCommands,
} from './host-render.mjs';

const GLOBAL_ENTRY_PAIR_IDS = new Set(['analyze', 'takeover', 'update']);
const HUB_AUTOSTART_COOLDOWN_MS = 60000;

function sleepAsync(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(10, ms)));
}

function isSkipSystemIntegration(explicitFlag) {
  if (explicitFlag === true) return true;
  if (process.env.DEV_COACH_SKIP_SYSTEM_INTEGRATION === '1') return true;
  return false;
}

function expandSkillSelection(commandStyle = DEFAULT_COMMAND_STYLE) {
  const style = ['pinyin', 'en', 'both'].includes(commandStyle) ? commandStyle : DEFAULT_COMMAND_STYLE;
  const items = [
    {
      sourceSkill: UNIFIED_INIT_COMMAND,
      targetSkill: UNIFIED_INIT_COMMAND,
      pair: null,
      variant: null,
      isInit: true,
    },
  ];
  for (const pair of COMMAND_PAIRS) {
    if (!GLOBAL_ENTRY_PAIR_IDS.has(pair.id)) continue;
    if (style === 'pinyin' || style === 'both') {
      items.push({
        sourceSkill: pair.pinyin,
        targetSkill: pair.pinyin,
        pair,
        variant: 'pinyin',
        isInit: false,
      });
    }
    if (style === 'en' || style === 'both') {
      items.push({
        sourceSkill: pair.pinyin,
        targetSkill: pair.en,
        pair,
        variant: 'en',
        isInit: false,
      });
    }
  }
  return items;
}

function buildGlobalInitPrelude(hostId) {
  return [
    '> **全局入口提示**：若当前项目目录尚未存在 `.dev-coach/state.json`，请先执行',
    `> \`dev-coach init --target . --agents ${hostId}\` 将当前项目接入全局引擎与共享 Hub 桌宠，再继续下方 Phase 1–4。`,
    '',
  ].join('\n');
}

function injectInitPrelude(markdown, hostId) {
  const prelude = buildGlobalInitPrelude(hostId);
  if (markdown.includes('全局入口提示')) {
    return markdown;
  }
  const fmMatch = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(markdown);
  if (fmMatch) {
    const head = fmMatch[0];
    const body = markdown.slice(head.length).replace(/^\r?\n/, '');
    return `${head}\n${prelude}\n${body}`;
  }
  return `${prelude}\n${markdown}`;
}

export function detectInstalledGlobalHosts({ homeDir = os.homedir(), env = process.env } = {}) {
  const home = path.resolve(homeDir || os.homedir());
  const candidates = [];
  const details = {};

  const codexBase = env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : path.join(home, '.codex');
  if (fs.existsSync(codexBase)) {
    candidates.push('codex');
    details.codex = {
      baseDir: codexBase,
      skillsDir: path.join(codexBase, 'skills'),
      commandsDir: null,
    };
  }

  const agentsBase = path.join(home, '.agents');
  if (fs.existsSync(agentsBase)) {
    candidates.push('agents');
    details.agents = {
      baseDir: agentsBase,
      skillsDir: path.join(agentsBase, 'skills'),
      commandsDir: null,
    };
  }

  const cursorBase = path.join(home, '.cursor');
  if (fs.existsSync(cursorBase)) {
    candidates.push('cursor');
    details.cursor = {
      baseDir: cursorBase,
      skillsDir: path.join(cursorBase, 'skills'),
      commandsDir: path.join(cursorBase, 'commands'),
    };
  }

  const claudeBase = path.join(home, '.claude');
  if (fs.existsSync(claudeBase)) {
    candidates.push('claudecode');
    details.claudecode = {
      baseDir: claudeBase,
      skillsDir: path.join(claudeBase, 'skills'),
      commandsDir: null,
    };
  }

  const geminiAntigravityBase = path.join(home, '.gemini', 'antigravity');
  const geminiConfigBase = path.join(home, '.gemini', 'config');
  if (fs.existsSync(geminiAntigravityBase) || fs.existsSync(geminiConfigBase)) {
    const configSkills = path.join(geminiConfigBase, 'skills');
    const agySkills = path.join(geminiAntigravityBase, 'skills');
    const skillsDir = fs.existsSync(configSkills)
      ? configSkills
      : fs.existsSync(geminiAntigravityBase)
        ? agySkills
        : fs.existsSync(agentsBase)
          ? path.join(agentsBase, 'skills')
          : agySkills;
    candidates.push('antigravity');
    details.antigravity = {
      baseDir: fs.existsSync(geminiAntigravityBase) ? geminiAntigravityBase : geminiConfigBase,
      skillsDir,
      commandsDir: null,
    };
  }

  const hermesBase = path.join(home, '.hermes');
  if (fs.existsSync(hermesBase)) {
    candidates.push('hermes');
    details.hermes = {
      baseDir: hermesBase,
      skillsDir: path.join(hermesBase, 'skills'),
      commandsDir: null,
    };
  }

  return {
    hosts: candidates,
    details,
  };
}

function resolveHostGlobalPaths(hostId, homeDir, env = process.env) {
  const detected = detectInstalledGlobalHosts({ homeDir, env });
  if (detected.details[hostId]) {
    return detected.details[hostId];
  }
  const home = path.resolve(homeDir || os.homedir());
  switch (hostId) {
    case 'codex': {
      const baseDir = env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : path.join(home, '.codex');
      return { baseDir, skillsDir: path.join(baseDir, 'skills'), commandsDir: null };
    }
    case 'agents': {
      const baseDir = path.join(home, '.agents');
      return { baseDir, skillsDir: path.join(baseDir, 'skills'), commandsDir: null };
    }
    case 'cursor': {
      const baseDir = path.join(home, '.cursor');
      return { baseDir, skillsDir: path.join(baseDir, 'skills'), commandsDir: path.join(baseDir, 'commands') };
    }
    case 'claudecode': {
      const baseDir = path.join(home, '.claude');
      return { baseDir, skillsDir: path.join(baseDir, 'skills'), commandsDir: null };
    }
    case 'antigravity': {
      const baseDir = path.join(home, '.gemini', 'antigravity');
      return { baseDir, skillsDir: path.join(baseDir, 'skills'), commandsDir: null };
    }
    case 'hermes': {
      const baseDir = path.join(home, '.hermes');
      return { baseDir, skillsDir: path.join(baseDir, 'skills'), commandsDir: null };
    }
    default: {
      const baseDir = path.join(home, '.agents');
      return { baseDir, skillsDir: path.join(baseDir, 'skills'), commandsDir: null };
    }
  }
}

function isOwnedGlobalEntryFile(filePath) {
  const base = path.basename(filePath);
  const parts = normalizePathSlashes(filePath).split('/');
  if (/^dc-[a-z0-9-]+\.md$/i.test(base)) return true;
  return parts.some((p) => /^dc-[a-z0-9-]+$/i.test(p));
}

function copySkillReferences(srcSkillDir, dstSkillDir, writeFileRecord) {
  const refDir = path.join(srcSkillDir, 'references');
  if (!fs.existsSync(refDir) || !fs.statSync(refDir).isDirectory()) return;
  for (const entry of fs.readdirSync(refDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const srcRef = path.join(refDir, entry.name);
    const dstRef = path.join(dstSkillDir, 'references', entry.name);
    const raw = fs.readFileSync(srcRef, 'utf8');
    const rendered = rewriteGlobalToolCommands(raw);
    writeFileRecord(dstRef, rendered);
  }
}

export function readGlobalState(engineRoot = resolveDefaultGlobalEngineDir()) {
  return readJsonSafe(path.join(path.resolve(engineRoot), 'global-state.json'));
}

export function installGlobalEntrypoints({
  engineRoot = resolveDefaultGlobalEngineDir(),
  hosts = null,
  commandStyle = DEFAULT_COMMAND_STYLE,
  homeDir = os.homedir(),
  env = process.env,
  sourceRepo = null,
  sourceBranch = null,
  sourceCommit = null,
  dryRun = false,
} = {}) {
  const resolvedEngine = path.resolve(engineRoot);
  const statePath = path.join(resolvedEngine, 'global-state.json');
  const prevState = readJsonSafe(statePath) || {};
  const prevFiles = prevState.installedFiles && typeof prevState.installedFiles === 'object'
    ? prevState.installedFiles
    : {};

  const detected = detectInstalledGlobalHosts({ homeDir, env });
  const targetHosts = Array.isArray(hosts) && hosts.length > 0
    ? [...new Set(hosts.map((h) => String(h).trim().toLowerCase()).filter(Boolean))]
    : detected.hosts;
  const selections = expandSkillSelection(commandStyle);
  const kitSkillsDir = path.join(resolvedEngine, 'kit', 'skills');
  const kitCommandsDir = path.join(resolvedEngine, 'kit', 'commands');

  const nextFiles = {};
  const written = [];
  const planned = [];

  const recordWrite = (absPath, content) => {
    const normKey = normalizePathSlashes(path.resolve(absPath));
    const buf = Buffer.from(content, 'utf8');
    nextFiles[normKey] = sha256Buffer(buf);
    planned.push(normKey);
    if (!dryRun) {
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, buf);
      written.push(normKey);
    }
  };

  for (const hostId of targetHosts) {
    const hostPaths = resolveHostGlobalPaths(hostId, homeDir, env);
    for (const sel of selections) {
      const srcSkillDir = path.join(kitSkillsDir, sel.sourceSkill);
      const srcSkillMd = path.join(srcSkillDir, 'SKILL.md');
      if (!fs.existsSync(srcSkillMd)) continue;

      const dstSkillDir = path.join(hostPaths.skillsDir, sel.targetSkill);
      let renderedSkill = renderSkillForHost(fs.readFileSync(srcSkillMd, 'utf8'), {
        hostId,
        skillName: sel.targetSkill,
        pair: sel.pair,
        variant: sel.variant,
        commandStyle,
        engineMode: 'global',
      });
      if (sel.isInit) {
        renderedSkill = injectInitPrelude(renderedSkill, hostId);
      }
      recordWrite(path.join(dstSkillDir, 'SKILL.md'), renderedSkill);
      copySkillReferences(srcSkillDir, dstSkillDir, recordWrite);

      if (hostId === 'codex') {
        const srcYaml = path.join(srcSkillDir, 'agents', 'openai.yaml');
        if (fs.existsSync(srcYaml)) {
          const rawYaml = fs.readFileSync(srcYaml, 'utf8');
          const renderedYaml = sel.pair
            ? renderOpenAiYamlForHost(rawYaml, sel.pair, sel.variant || 'pinyin')
            : rawYaml;
          recordWrite(path.join(dstSkillDir, 'agents', 'openai.yaml'), renderedYaml);
        }
      }

      if (hostPaths.commandsDir) {
        const srcCmdMd = path.join(kitCommandsDir, `${sel.sourceSkill}.md`);
        if (fs.existsSync(srcCmdMd)) {
          const rawCmd = fs.readFileSync(srcCmdMd, 'utf8');
          const renderedCmd = renderCommandForHost(rawCmd, {
            hostId,
            pair: sel.pair,
            variant: sel.variant,
            skillsRelDir: normalizePathSlashes(hostPaths.skillsDir),
            engineMode: 'global',
          });
          recordWrite(path.join(hostPaths.commandsDir, `${sel.targetSkill}.md`), renderedCmd);
        }
      }
    }
  }

  const removed = [];
  const preservedCustom = [];
  if (!dryRun) {
    for (const [oldPath, oldHash] of Object.entries(prevFiles)) {
      if (Object.prototype.hasOwnProperty.call(nextFiles, oldPath)) continue;
      if (!fs.existsSync(oldPath)) continue;
      try {
        const curHash = sha256Buffer(fs.readFileSync(oldPath));
        if (curHash === oldHash || isOwnedGlobalEntryFile(oldPath)) {
          if (curHash === oldHash) {
            fs.rmSync(oldPath, { force: true });
            pruneEmptyDirsUpTo(path.dirname(oldPath), path.dirname(path.dirname(oldPath)));
            removed.push(oldPath);
          } else {
            preservedCustom.push(oldPath);
          }
        } else {
          preservedCustom.push(oldPath);
        }
      } catch {
        // ignore stale cleanup errors
      }
    }
  }

  const meta = readJsonSafe(path.join(resolvedEngine, '.engine-meta.json')) || {};
  const nextState = {
    schemaVersion: 1,
    engineRoot: resolvedEngine,
    hosts: targetHosts,
    detectedHosts: detected.hosts,
    commandStyle,
    installedFiles: nextFiles,
    sourceRepo: sourceRepo || meta.sourceRepo || prevState.sourceRepo || null,
    sourceBranch: sourceBranch || meta.sourceBranch || prevState.sourceBranch || null,
    sourceCommit: sourceCommit || meta.sourceCommit || prevState.sourceCommit || null,
    updatedAt: new Date().toISOString(),
  };

  if (!dryRun) {
    writeJsonAtomic(statePath, nextState);
  }

  return {
    ok: true,
    dryRun,
    hosts: targetHosts,
    detectedHosts: detected.hosts,
    commandStyle,
    plannedCount: planned.length,
    written,
    removed,
    preservedCustom,
    statePath,
  };
}

function appendWindowsUserPath(binDir) {
  const escaped = binDir.replace(/'/g, "''");
  const psScript = [
    `$target = '${escaped}'`,
    '$cur = [Environment]::GetEnvironmentVariable("Path", "User")',
    'if (-not $cur) { $cur = "" }',
    '$parts = $cur -split ";" | Where-Object { $_ -ne "" }',
    '$exists = $false',
    'foreach ($p in $parts) { if ($p.TrimEnd("\\") -ieq $target.TrimEnd("\\")) { $exists = $true; break } }',
    'if (-not $exists) {',
    '  $next = if ($cur.Trim() -eq "") { $target } else { $cur.TrimEnd(";") + ";" + $target }',
    '  [Environment]::SetEnvironmentVariable("Path", $next, "User")',
    '  Write-Output "ADDED"',
    '} else {',
    '  Write-Output "EXISTS"',
    '}',
  ].join('\n');
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    return out.trim();
  } catch {
    return 'SKIPPED';
  }
}

export function installGlobalCliShim({
  engineRoot = resolveDefaultGlobalEngineDir(),
  homeDir = os.homedir(),
  env = process.env,
  skipSystemIntegration = false,
  dryRun = false,
} = {}) {
  const resolvedEngine = path.resolve(engineRoot);
  const installScript = path.join(resolvedEngine, 'scripts', 'install.mjs');
  const nodeBin = process.execPath;
  const engineBinDir = path.join(resolvedEngine, 'bin');
  const posixShimPath = path.join(engineBinDir, 'dev-coach');
  const winCmdShimPath = path.join(engineBinDir, 'dev-coach.cmd');
  const winPsShimPath = path.join(engineBinDir, 'dev-coach.ps1');

  const posixContent = `#!/usr/bin/env sh\nexec "${nodeBin}" "${installScript}" "$@"\n`;
  const winCmdContent = `@echo off\r\n"${nodeBin}" "${installScript}" %*\r\n`;
  const winPsContent = `& '${nodeBin.replace(/'/g, "''")}' '${installScript.replace(/'/g, "''")}' @args\r\nexit $LASTEXITCODE\r\n`;

  const written = [];
  if (!dryRun) {
    fs.mkdirSync(engineBinDir, { recursive: true });
    fs.writeFileSync(posixShimPath, posixContent, 'utf8');
    try {
      fs.chmodSync(posixShimPath, 0o755);
    } catch {
      // ignore chmod on Windows
    }
    fs.writeFileSync(winCmdShimPath, winCmdContent, 'utf8');
    fs.writeFileSync(winPsShimPath, winPsContent, 'utf8');
    written.push(posixShimPath, winCmdShimPath, winPsShimPath);
  }

  let systemShimPath = null;
  let pathUpdateStatus = 'SKIPPED';
  const skipSys = isSkipSystemIntegration(skipSystemIntegration);

  if (!skipSys) {
    if (process.platform === 'win32') {
      const localAppData = env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
      const winUserBin = path.join(localAppData, 'dev-coach', 'bin');
      const userCmd = path.join(winUserBin, 'dev-coach.cmd');
      const userPs = path.join(winUserBin, 'dev-coach.ps1');
      systemShimPath = userCmd;
      if (!dryRun) {
        fs.mkdirSync(winUserBin, { recursive: true });
        fs.writeFileSync(userCmd, winCmdContent, 'utf8');
        fs.writeFileSync(userPs, winPsContent, 'utf8');
        written.push(userCmd, userPs);
        pathUpdateStatus = appendWindowsUserPath(winUserBin);
      }
    } else {
      const unixUserBin = path.join(homeDir, '.local', 'bin');
      const userShim = path.join(unixUserBin, 'dev-coach');
      systemShimPath = userShim;
      if (!dryRun) {
        fs.mkdirSync(unixUserBin, { recursive: true });
        fs.writeFileSync(userShim, posixContent, 'utf8');
        fs.chmodSync(userShim, 0o755);
        written.push(userShim);
        pathUpdateStatus = 'WRITTEN';
      }
    }
  }

  return {
    ok: true,
    dryRun,
    skipSystemIntegration: skipSys,
    engineBinDir,
    systemShimPath,
    pathUpdateStatus,
    written,
  };
}

export function configureAutostart({
  engineRoot = resolveDefaultGlobalEngineDir(),
  hubDir = resolveHubDir(),
  port = HUB_DEFAULT_PORT,
  homeDir = os.homedir(),
  env = process.env,
  skipSystemIntegration = false,
  includePet = true,
  dryRun = false,
} = {}) {
  const skipSys = isSkipSystemIntegration(skipSystemIntegration);
  if (skipSys) {
    return {
      ok: true,
      skipped: true,
      reason: 'skip-system-integration',
      files: [],
    };
  }

  const resolvedEngine = path.resolve(engineRoot);
  const resolvedHubDir = resolveHubDir(hubDir);
  const nodeBin = process.execPath;
  const files = [];
  let systemdStatus = 'SKIPPED';

  if (process.platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    const startupDir = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    const vbsPath = path.join(startupDir, 'dev-coach-autostart.vbs');
    const installScript = path.join(resolvedEngine, 'scripts', 'install.mjs');
    const subCmd = includePet ? 'pet start' : 'hub start';
    const cmdLine = `"${nodeBin}" "${installScript}" ${subCmd} --port ${port}`;
    const vbsEscaped = cmdLine.replace(/"/g, '""');
    const vbsContent = [
      'Set WshShell = CreateObject("WScript.Shell")',
      `WshShell.Run "${vbsEscaped}", 0, False`,
      '',
    ].join('\r\n');
    files.push(vbsPath);
    if (!dryRun) {
      fs.mkdirSync(startupDir, { recursive: true });
      fs.writeFileSync(vbsPath, vbsContent, 'utf8');
    }
  } else {
    const hubScript = path.join(resolvedEngine, 'kit', 'tools', 'hub.mjs');
    const launcherScript = path.join(resolvedEngine, 'clients', 'pet-shell', 'launcher.mjs');
    const systemdUserDir = path.join(homeDir, '.config', 'systemd', 'user');
    const servicePath = path.join(systemdUserDir, 'dev-coach-hub.service');
    const serviceContent = [
      '[Unit]',
      'Description=Dev Coach Shared Hub Daemon',
      'After=default.target',
      '',
      '[Service]',
      'Type=simple',
      `Environment=DEV_COACH_HUB_DIR=${resolvedHubDir}`,
      `Environment=DEV_COACH_ENGINE_DIR=${resolvedEngine}`,
      `ExecStart="${nodeBin}" "${hubScript}" --port ${port}`,
      'Restart=on-failure',
      'RestartSec=3',
      '',
      '[Install]',
      'WantedBy=default.target',
      '',
    ].join('\n');
    files.push(servicePath);

    if (!dryRun) {
      fs.mkdirSync(systemdUserDir, { recursive: true });
      fs.writeFileSync(servicePath, serviceContent, 'utf8');
      try {
        execFileSync('systemctl', ['--user', 'daemon-reload'], {
          stdio: ['ignore', 'ignore', 'ignore'],
          timeout: 5000,
        });
        execFileSync('systemctl', ['--user', 'enable', '--now', 'dev-coach-hub.service'], {
          stdio: ['ignore', 'ignore', 'ignore'],
          timeout: 8000,
        });
        systemdStatus = 'ENABLED';
        const hubJsonPath = path.join(resolvedHubDir, 'hub.json');
        const waitDeadline = Date.now() + 1500;
        const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
        while (Date.now() < waitDeadline && !fs.existsSync(hubJsonPath)) {
          Atomics.wait(sleepBuf, 0, 0, 100);
        }
      } catch {
        systemdStatus = 'UNAVAILABLE';
      }
    }

    if (includePet) {
      const autostartDir = path.join(homeDir, '.config', 'autostart');
      const desktopPath = path.join(autostartDir, 'dev-coach-pet.desktop');
      const desktopContent = [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Dev Coach Pet',
        'Comment=Dev Coach floating desktop pet companion',
        `Exec="${nodeBin}" "${launcherScript}" start --port ${port} --hub-dir "${resolvedHubDir}"`,
        'Terminal=false',
        'X-GNOME-Autostart-enabled=true',
        'X-GNOME-Autostart-Delay=5',
        '',
      ].join('\n');
      files.push(desktopPath);
      if (!dryRun) {
        fs.mkdirSync(autostartDir, { recursive: true });
        fs.writeFileSync(desktopPath, desktopContent, 'utf8');
      }
    }
  }

  return {
    ok: true,
    skipped: false,
    dryRun,
    platform: process.platform,
    systemdStatus,
    files,
  };
}

export async function ensureHubDaemonRunning({
  engineRoot = resolveDefaultGlobalEngineDir(),
  hubDir = resolveHubDir(),
  port = HUB_DEFAULT_PORT,
  projectDir = '',
  waitMs = 5000,
} = {}) {
  const resolvedHubDir = resolveHubDir(hubDir);
  const existing = await checkLiveHub(resolvedHubDir, 600);
  if (existing.alive && existing.httpAlive && existing.hubJson) {
    return {
      ok: true,
      started: false,
      reused: true,
      pid: existing.hubJson.pid,
      port: existing.hubJson.port,
      url: `http://127.0.0.1:${existing.hubJson.port}`,
    };
  }

  const resolvedEngine = path.resolve(engineRoot);
  const hubScript = path.join(resolvedEngine, 'kit', 'tools', 'hub.mjs');
  if (!fs.existsSync(hubScript)) {
    return {
      ok: false,
      started: false,
      reused: false,
      error: `未找到 hub.mjs: ${hubScript}`,
    };
  }

  const args = [hubScript, '--port', String(port)];
  if (projectDir && fs.existsSync(projectDir)) {
    args.push('--project', path.resolve(projectDir));
  }

  fs.mkdirSync(resolvedHubDir, { recursive: true });
  const logPath = path.join(resolvedHubDir, 'hub-daemon.log');
  let logFd = null;
  try {
    logFd = fs.openSync(logPath, 'a');
  } catch {
    logFd = null;
  }

  const child = spawn(process.execPath, args, {
    cwd: resolvedEngine,
    detached: true,
    windowsHide: true,
    env: {
      ...process.env,
      DEV_COACH_HUB_DIR: resolvedHubDir,
      DEV_COACH_ENGINE_DIR: resolvedEngine,
    },
    stdio: logFd !== null ? ['ignore', logFd, logFd] : 'ignore',
  });
  child.unref();
  if (logFd !== null) {
    try {
      fs.closeSync(logFd);
    } catch {
      // ignore
    }
  }

  const deadline = Date.now() + Math.max(1000, waitMs);
  while (Date.now() < deadline) {
    await sleepAsync(150);
    const live = await checkLiveHub(resolvedHubDir, 400);
    if (live.alive && live.httpAlive && live.hubJson) {
      return {
        ok: true,
        started: true,
        reused: false,
        pid: live.hubJson.pid,
        port: live.hubJson.port,
        url: `http://127.0.0.1:${live.hubJson.port}`,
      };
    }
  }

  return {
    ok: false,
    started: true,
    reused: false,
    pid: child.pid || null,
    port,
    error: `Hub 启动超时（${waitMs}ms），请查看日志: ${logPath}`,
  };
}

export async function stopHubDaemon({
  hubDir = resolveHubDir(),
  waitMs = 3000,
} = {}) {
  const resolvedHubDir = resolveHubDir(hubDir);
  const existing = await checkLiveHub(resolvedHubDir, 500);
  if (!existing.alive || !existing.hubJson || !existing.hubJson.pid) {
    return { ok: true, stopped: false, reason: 'not-running' };
  }

  const pid = existing.hubJson.pid;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // may already be gone
  }

  const deadline = Date.now() + Math.max(500, waitMs);
  while (Date.now() < deadline) {
    await sleepAsync(120);
    const check = await checkLiveHub(resolvedHubDir, 300);
    if (!check.alive) {
      releaseHubLock(resolvedHubDir, pid);
      return { ok: true, stopped: true, pid };
    }
  }

  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: ['ignore', 'ignore', 'ignore'],
      });
    } catch {
      // ignore
    }
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
  }
  await sleepAsync(150);
  releaseHubLock(resolvedHubDir, pid);
  return { ok: true, stopped: true, pid, forced: true };
}

export function triggerHubAutostartDetached({
  engineRoot = resolveDefaultGlobalEngineDir(),
  hubDir = resolveHubDir(),
  port = HUB_DEFAULT_PORT,
  cooldownMs = HUB_AUTOSTART_COOLDOWN_MS,
} = {}) {
  if (process.env.DEV_COACH_NO_HUB_AUTOSTART === '1' || process.env.NODE_TEST_CONTEXT) {
    return { triggered: false, reason: 'disabled-by-env' };
  }
  const resolvedHubDir = resolveHubDir(hubDir);
  const resolvedEngine = path.resolve(engineRoot);
  const hubScript = path.join(resolvedEngine, 'kit', 'tools', 'hub.mjs');
  if (!fs.existsSync(hubScript)) {
    return { triggered: false, reason: 'hub-script-missing' };
  }

  const tsPath = path.join(resolvedHubDir, '.hub-autostart-ts');
  try {
    fs.mkdirSync(resolvedHubDir, { recursive: true });
    if (fs.existsSync(tsPath)) {
      const lastTs = Number.parseInt(fs.readFileSync(tsPath, 'utf8').trim(), 10);
      if (Number.isFinite(lastTs) && Date.now() - lastTs < cooldownMs) {
        return { triggered: false, reason: 'cooldown' };
      }
    }
    fs.writeFileSync(tsPath, `${Date.now()}\n`, 'utf8');
  } catch {
    return { triggered: false, reason: 'timestamp-write-failed' };
  }

  try {
    const child = spawn(process.execPath, [hubScript, '--port', String(port)], {
      cwd: resolvedEngine,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        DEV_COACH_HUB_DIR: resolvedHubDir,
        DEV_COACH_ENGINE_DIR: resolvedEngine,
      },
    });
    child.unref();
    return { triggered: true, pid: child.pid || null };
  } catch {
    return { triggered: false, reason: 'spawn-failed' };
  }
}
