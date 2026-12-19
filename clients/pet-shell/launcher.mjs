#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expandEqualsArgs, readJsonSafe } from '../../kit/tools/lib/fs-git.mjs';
import { resolveDefaultGlobalEngineDir, resolveEngineRoot } from '../../kit/tools/lib/engine-paths.mjs';
import { HUB_DEFAULT_PORT, isPidAlive, resolveHubDir, writeJsonAtomic } from '../../kit/tools/lib/hub-registry.mjs';
import { ensureHubDaemonRunning } from '../../kit/tools/lib/global-runtime.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VALID_ACTIONS = new Set(['start', 'stop', 'restart', 'status', 'open']);
const VALID_MODES = new Set(['auto', 'native', 'app', 'browser']);

function printHelp() {
  console.log('用法: node clients/pet-shell/launcher.mjs [start|stop|restart|status|open] [选项]');
  console.log('');
  console.log('零编译跨平台 Dev Coach 桌面悬浮桌宠启动器（Ubuntu GTK3+WebKit2 / Windows 置顶小窗 / 浏览器兜底）：');
  console.log('  start                启动桌面悬浮桌宠（默认动作，自动确保 Hub 在线）');
  console.log('  stop                 关闭当前运行的桌面悬浮桌宠');
  console.log('  restart              重启桌面悬浮桌宠');
  console.log('  status               查询桌面悬浮桌宠运行状态');
  console.log('  open                 在默认浏览器打开 Hub 总看板');
  console.log('  --mode <模式>        auto | native | app | browser（默认 auto）');
  console.log('  --hub-url <地址>     Hub 地址（默认 http://127.0.0.1:<port>）');
  console.log('  --port <端口>        Hub 端口（默认 4174）');
  console.log('  --hub-dir <目录>     自定义 Hub 状态目录');
  console.log('  --engine-root <目录> 自定义全局引擎目录');
  console.log('  --no-hub-autostart   不自动拉起 Hub 守护进程');
  console.log('  --dry-run            仅探测后端与参数，不拉起进程');
  console.log('  --json               输出 JSON 结果');
  console.log('  --help, -h           显示帮助');
}

function readFlagValue(argv, index, flag) {
  const val = argv[index + 1];
  if (val === undefined || val === '' || val.startsWith('-')) {
    throw new Error(`${flag} 缺少有效参数值`);
  }
  return val;
}

function parseArgs(rawArgv) {
  const argv = expandEqualsArgs(rawArgv);
  const opts = {
    action: 'start',
    mode: 'auto',
    hubUrl: '',
    port: HUB_DEFAULT_PORT,
    hubDir: '',
    engineRoot: '',
    noHubAutostart: false,
    dryRun: false,
    json: false,
  };
  let actionSet = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--mode') {
      const m = readFlagValue(argv, i, '--mode').trim().toLowerCase();
      if (!VALID_MODES.has(m)) {
        throw new Error(`不支持的 --mode: ${m}（仅支持 auto, native, app, browser）`);
      }
      opts.mode = m;
      i += 1;
    } else if (arg === '--hub-url') {
      opts.hubUrl = readFlagValue(argv, i, '--hub-url').trim().replace(/\/+$/, '');
      i += 1;
    } else if (arg === '--port') {
      const p = Number.parseInt(readFlagValue(argv, i, '--port'), 10);
      if (!Number.isInteger(p) || p <= 0 || p > 65535) {
        throw new Error(`无效端口号: ${argv[i + 1]}`);
      }
      opts.port = p;
      i += 1;
    } else if (arg === '--hub-dir') {
      opts.hubDir = path.resolve(readFlagValue(argv, i, '--hub-dir'));
      i += 1;
    } else if (arg === '--engine-root') {
      opts.engineRoot = path.resolve(readFlagValue(argv, i, '--engine-root'));
      i += 1;
    } else if (arg === '--no-hub-autostart') {
      opts.noHubAutostart = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else if (!actionSet && VALID_ACTIONS.has(arg.toLowerCase())) {
      opts.action = arg.toLowerCase();
      actionSet = true;
    } else {
      throw new Error(`不支持的参数: ${arg}`);
    }
  }
  return opts;
}

function getPetPaths(hubDir) {
  return {
    pidFile: path.join(hubDir, 'pet.pid'),
    stateFile: path.join(hubDir, 'pet-state.json'),
    profileDir: path.join(hubDir, 'pet-profile'),
    logFile: path.join(hubDir, 'pet-launcher.log'),
  };
}

function readLivePet(hubDir) {
  const { pidFile, stateFile } = getPetPaths(hubDir);
  const state = readJsonSafe(stateFile) || null;
  let pid = state && Number.isInteger(state.pid) ? state.pid : null;
  if (!pid && fs.existsSync(pidFile)) {
    const raw = fs.readFileSync(pidFile, 'utf8').trim();
    const parsed = Number.parseInt(raw, 10);
    if (Number.isInteger(parsed) && parsed > 0) pid = parsed;
  }
  const alive = Boolean(pid && isPidAlive(pid));
  return { alive, pid: alive ? pid : null, state };
}

function commandExists(cmd) {
  try {
    const tool = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(tool, [cmd], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

function hasLinuxGtkWebkit() {
  if (process.platform !== 'linux') return false;
  if (!process.env.WAYLAND_DISPLAY && !process.env.DISPLAY) return false;
  try {
    execFileSync(
      'python3',
      ['-c', "import gi; gi.require_version('Gtk','3.0'); gi.require_version('WebKit2','4.1'); from gi.repository import Gtk, WebKit2"],
      { stdio: ['ignore', 'ignore', 'ignore'], timeout: 5000 }
    );
    return true;
  } catch {
    return false;
  }
}

function findBrowserBinary() {
  if (process.platform === 'win32') {
    const candidates = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return commandExists('msedge') || commandExists('chrome');
  }
  if (process.platform === 'darwin') {
    const candidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }
  return commandExists('google-chrome') || commandExists('chromium') || commandExists('chromium-browser');
}

function selectBackend(requestedMode) {
  const browserBin = findBrowserBinary();
  if (process.platform === 'linux') {
    const gtkScript = path.join(__dirname, 'linux-gtk-pet.py');
    const gtkReady = fs.existsSync(gtkScript) && hasLinuxGtkWebkit();
    if (requestedMode === 'native') {
      return gtkReady
        ? { backend: 'native-gtk', script: gtkScript }
        : { backend: 'unavailable', reason: 'Linux GTK3/WebKit2 或桌面会话 (WAYLAND_DISPLAY/DISPLAY) 不可用' };
    }
    if (requestedMode === 'app') {
      return browserBin
        ? { backend: 'browser-app', bin: browserBin }
        : { backend: 'unavailable', reason: '未找到 Chrome/Chromium 可执行文件' };
    }
    if (requestedMode === 'browser') {
      return { backend: 'browser-open' };
    }
    if (gtkReady) return { backend: 'native-gtk', script: gtkScript };
    if (browserBin) return { backend: 'browser-app', bin: browserBin };
    return { backend: 'browser-open' };
  }

  if (process.platform === 'win32') {
    if (requestedMode === 'browser') return { backend: 'browser-open' };
    if (browserBin) return { backend: 'browser-app-topmost', bin: browserBin };
    return { backend: 'browser-open' };
  }

  if (requestedMode === 'browser') return { backend: 'browser-open' };
  if (browserBin) return { backend: 'browser-app', bin: browserBin };
  return { backend: 'browser-open' };
}

function spawnWindowsTopmostHelper(windowTitle) {
  const safeTitle = String(windowTitle || 'Dev Coach Desktop Pet Shell').replace(/'/g, "''");
  const psCode = [
    "Add-Type -TypeDefinition @'",
    'using System;',
    'using System.Runtime.InteropServices;',
    'public class DcWin32 {',
    '  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);',
    '  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);',
    '}',
    "'@",
    '$HWND_TOPMOST = New-Object IntPtr(-1)',
    '$flags = 0x0001 -bor 0x0002 -bor 0x0040',
    '$deadline = (Get-Date).AddSeconds(12)',
    'while ((Get-Date) -lt $deadline) {',
    `  $procs = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like '*${safeTitle}*' }`,
    '  if ($procs) {',
    '    foreach ($p in $procs) {',
    '      [DcWin32]::SetWindowPos($p.MainWindowHandle, $HWND_TOPMOST, 0, 0, 0, 0, $flags) | Out-Null',
    '    }',
    '    break',
    '  }',
    '  Start-Sleep -Milliseconds 300',
    '}',
  ].join('\n');
  try {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psCode],
      { detached: true, stdio: 'ignore', windowsHide: true }
    );
    child.unref();
  } catch {
    // non-fatal topmost helper failure
  }
}

function openUrlInDefaultBrowser(url) {
  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } else if (process.platform === 'darwin') {
    const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
  } else {
    const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
  }
}

function stopPet(hubDir) {
  const { pidFile, stateFile } = getPetPaths(hubDir);
  const live = readLivePet(hubDir);
  if (!live.alive || !live.pid) {
    try {
      fs.rmSync(pidFile, { force: true });
    } catch {
      // ignore
    }
    return { ok: true, stopped: false, reason: 'not-running' };
  }
  try {
    process.kill(live.pid, 'SIGTERM');
  } catch {
    // ignore
  }
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(live.pid), '/T', '/F'], {
        stdio: ['ignore', 'ignore', 'ignore'],
      });
    } catch {
      // ignore
    }
  }
  try {
    fs.rmSync(pidFile, { force: true });
  } catch {
    // ignore
  }
  writeJsonAtomic(stateFile, {
    ...(live.state || {}),
    pid: null,
    stoppedAt: new Date().toISOString(),
  });
  return { ok: true, stopped: true, pid: live.pid };
}

function printOutput(payload, asJson) {
  if (asJson) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  if (payload.ok === false) {
    console.error(`❌ 桌宠操作失败：${payload.error || payload.reason || '未知错误'}`);
    return;
  }
  console.log(payload.message || JSON.stringify(payload));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const hubDir = resolveHubDir(opts.hubDir || undefined);
  const engineRoot = opts.engineRoot || resolveEngineRoot(process.cwd(), undefined) || resolveDefaultGlobalEngineDir();
  const paths = getPetPaths(hubDir);

  if (opts.action === 'status') {
    const live = readLivePet(hubDir);
    const chosen = selectBackend(opts.mode);
    printOutput({
      ok: true,
      action: 'status',
      running: live.alive,
      pid: live.pid,
      mode: (live.state && live.state.mode) || chosen.backend,
      url: (live.state && live.state.url) || `${opts.hubUrl || `http://127.0.0.1:${opts.port}`}/pet-shell`,
      hubDir,
      message: live.alive
        ? `桌宠运行中（PID=${live.pid}, 模式=${(live.state && live.state.mode) || 'unknown'}）`
        : `桌宠未运行（可用后端=${chosen.backend}）`,
    }, opts.json);
    return;
  }

  if (opts.action === 'stop') {
    const res = stopPet(hubDir);
    printOutput({
      ...res,
      action: 'stop',
      message: res.stopped ? `已停止桌宠（PID=${res.pid}）` : '桌宠当前未运行',
    }, opts.json);
    return;
  }

  let baseHubUrl = opts.hubUrl || `http://127.0.0.1:${opts.port}`;
  if (opts.action === 'open') {
    const targetUrl = `${baseHubUrl}/`;
    if (!opts.dryRun) {
      if (!opts.noHubAutostart) {
        const h = await ensureHubDaemonRunning({ engineRoot, hubDir, port: opts.port });
        if (h.ok && h.url) baseHubUrl = h.url;
      }
      openUrlInDefaultBrowser(`${baseHubUrl}/`);
    }
    printOutput({
      ok: true,
      action: 'open',
      dryRun: opts.dryRun,
      url: `${baseHubUrl}/`,
      message: `已打开总看板：${baseHubUrl}/`,
    }, opts.json);
    return;
  }

  if (opts.action === 'restart') {
    stopPet(hubDir);
  }

  const chosen = selectBackend(opts.mode);
  if (chosen.backend === 'unavailable') {
    printOutput({ ok: false, action: opts.action, error: chosen.reason }, opts.json);
    process.exit(1);
  }

  const petUrl = `${baseHubUrl}/pet-shell`;
  if (opts.dryRun) {
    printOutput({
      ok: true,
      action: opts.action,
      dryRun: true,
      backend: chosen.backend,
      url: petUrl,
      hubDir,
      message: `[Dry-Run] 将使用 ${chosen.backend} 启动桌宠: ${petUrl}`,
    }, opts.json);
    return;
  }

  const existing = readLivePet(hubDir);
  if (existing.alive && opts.action === 'start') {
    printOutput({
      ok: true,
      action: 'start',
      reused: true,
      pid: existing.pid,
      mode: (existing.state && existing.state.mode) || chosen.backend,
      url: (existing.state && existing.state.url) || petUrl,
      message: `桌宠已在运行中（PID=${existing.pid}）`,
    }, opts.json);
    return;
  }

  if (!opts.noHubAutostart) {
    const hubRes = await ensureHubDaemonRunning({ engineRoot, hubDir, port: opts.port });
    if (hubRes.ok && hubRes.url && !opts.hubUrl) {
      baseHubUrl = hubRes.url;
    } else if (!hubRes.ok) {
      printOutput({ ok: false, action: opts.action, error: hubRes.error || 'Hub 启动失败' }, opts.json);
      process.exit(1);
    }
  }

  const finalPetUrl = `${baseHubUrl}/pet-shell`;
  fs.mkdirSync(hubDir, { recursive: true });
  let spawnedPid = null;

  if (chosen.backend === 'native-gtk') {
    let logFd = null;
    try {
      logFd = fs.openSync(paths.logFile, 'a');
    } catch {
      logFd = null;
    }
    const child = spawn(
      'python3',
      [chosen.script, '--url', finalPetUrl, '--hub-url', baseHubUrl, '--pid-file', paths.pidFile],
      {
        detached: true,
        stdio: logFd !== null ? ['ignore', logFd, logFd] : 'ignore',
        env: { ...process.env },
      }
    );
    child.unref();
    if (logFd !== null) {
      try {
        fs.closeSync(logFd);
      } catch {
        // ignore
      }
    }
    spawnedPid = child.pid || null;
  } else if (chosen.backend === 'browser-app' || chosen.backend === 'browser-app-topmost') {
    fs.mkdirSync(paths.profileDir, { recursive: true });
    const browserArgs = [
      `--app=${finalPetUrl}`,
      '--window-size=380,520',
      `--user-data-dir=${paths.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
    ];
    const child = spawn(chosen.bin, browserArgs, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    spawnedPid = child.pid || null;
    if (chosen.backend === 'browser-app-topmost') {
      spawnWindowsTopmostHelper('Dev Coach Desktop Pet Shell');
    }
  } else {
    openUrlInDefaultBrowser(finalPetUrl);
  }

  if (spawnedPid) {
    fs.writeFileSync(paths.pidFile, `${spawnedPid}\n`, 'utf8');
  }
  writeJsonAtomic(paths.stateFile, {
    pid: spawnedPid,
    mode: chosen.backend,
    url: finalPetUrl,
    hubUrl: baseHubUrl,
    startedAt: new Date().toISOString(),
  });

  printOutput({
    ok: true,
    action: opts.action,
    started: true,
    pid: spawnedPid,
    mode: chosen.backend,
    url: finalPetUrl,
    hubUrl: baseHubUrl,
    message: `已启动桌面悬浮桌宠（模式=${chosen.backend}, 地址=${finalPetUrl}）`,
  }, opts.json);
}

main().catch((err) => {
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
  } else {
    console.error(`❌ 桌宠启动失败：${err.message}`);
  }
  process.exit(1);
});
