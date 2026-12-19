import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  BaseAgentAdapter,
  createAdapterEvent,
} from './base.mjs';
import {
  createProbeStateCache,
  probeGitFsChanges,
} from './generic-fs.mjs';
import { scrubText } from '../lib/secret-scrub.mjs';
import {
  resolveCanonicalProjectRoot,
  normalizeCanonicalPath,
  readJsonSafe,
} from '../lib/fs-git.mjs';

export const CURSOR_HOOK_EVENTS = Object.freeze([
  'beforeShellExecution',
  'afterFileEdit',
  'stop',
]);

function buildCursorHookCommand(eventName, { engineMode = 'full', engineRoot = null } = {}) {
  const scriptRef =
    engineMode === 'global' && engineRoot
      ? `"${String(path.resolve(engineRoot)).replace(/\\/g, '/')}/kit/tools/steward.mjs"`
      : '.dev-coach/scripts/steward.mjs';
  return `node ${scriptRef} hook --agent cursor --event ${eventName}`;
}

function isStewardCursorEntry(entry, eventName) {
  if (!entry || typeof entry !== 'object') return false;
  if (typeof entry.command !== 'string') return false;
  return entry.command.includes('steward.mjs') && (!eventName || entry.command.includes(eventName));
}

function inspectCursorHooksJson(hooksPath) {
  if (!hooksPath || !fs.existsSync(hooksPath)) {
    return { exists: false, configuredEvents: [], hasBeforeShell: false, allConfigured: false };
  }
  const parsed = readJsonSafe(hooksPath);
  if (!parsed || typeof parsed.hooks !== 'object' || !parsed.hooks) {
    return { exists: true, configuredEvents: [], hasBeforeShell: false, allConfigured: false };
  }
  const configuredEvents = [];
  for (const ev of CURSOR_HOOK_EVENTS) {
    const arr = parsed.hooks[ev];
    if (Array.isArray(arr) && arr.some((entry) => isStewardCursorEntry(entry, ev))) {
      configuredEvents.push(ev);
    }
  }
  return {
    exists: true,
    configuredEvents,
    hasBeforeShell: configuredEvents.includes('beforeShellExecution'),
    allConfigured: configuredEvents.length === CURSOR_HOOK_EVENTS.length,
  };
}

export function configureCursorHooks(
  workspaceRoot,
  { dryRun = false, engineMode = 'full', engineRoot = null } = {}
) {
  const targetDir = path.resolve(workspaceRoot || process.cwd());
  const hooksPath = path.join(targetDir, '.cursor', 'hooks.json');
  const existing = readJsonSafe(hooksPath) || {};
  const next = {
    version: typeof existing.version === 'number' ? existing.version : 1,
    ...existing,
    hooks:
      existing.hooks && typeof existing.hooks === 'object' && !Array.isArray(existing.hooks)
        ? { ...existing.hooks }
        : {},
  };

  const addedEvents = [];
  for (const ev of CURSOR_HOOK_EVENTS) {
    const curArr = Array.isArray(next.hooks[ev]) ? next.hooks[ev].slice() : [];
    if (!curArr.some((entry) => isStewardCursorEntry(entry, ev))) {
      curArr.push({ command: buildCursorHookCommand(ev, { engineMode, engineRoot }) });
      next.hooks[ev] = curArr;
      addedEvents.push(ev);
    }
  }

  if (addedEvents.length === 0) {
    return { updated: false, alreadyConfigured: true, hooksPath, addedEvents: [] };
  }
  if (dryRun) {
    return { updated: true, dryRun: true, hooksPath, addedEvents };
  }

  fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
  fs.writeFileSync(hooksPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return { updated: true, alreadyConfigured: false, hooksPath, addedEvents };
}

function resolveCursorTranscriptRoots() {
  const roots = [];
  const addIfExists = (dir) => {
    if (dir && fs.existsSync(dir) && !roots.includes(dir)) {
      roots.push(dir);
    }
  };

  if (
    typeof process.env.DEV_COACH_AGENT_HOME === 'string' &&
    process.env.DEV_COACH_AGENT_HOME.trim()
  ) {
    const agentHome = path.resolve(process.env.DEV_COACH_AGENT_HOME.trim());
    addIfExists(path.join(agentHome, '.cursor', 'projects'));
    addIfExists(path.join(agentHome, '.cursor', 'transcripts'));
    addIfExists(path.join(agentHome, 'Cursor', 'User', 'workspaceStorage'));
    addIfExists(path.join(agentHome, 'User', 'workspaceStorage'));
    addIfExists(path.join(agentHome, 'workspaceStorage'));
    addIfExists(path.join(agentHome, 'projects'));
    addIfExists(path.join(agentHome, 'transcripts'));
    addIfExists(agentHome);
    return roots;
  }

  const home = os.homedir();
  addIfExists(path.join(home, '.cursor', 'projects'));
  addIfExists(path.join(home, '.cursor', 'transcripts'));
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    addIfExists(path.join(appData, 'Cursor', 'User', 'workspaceStorage'));
  } else if (process.platform === 'darwin') {
    addIfExists(path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'workspaceStorage'));
  } else {
    addIfExists(path.join(home, '.config', 'Cursor', 'User', 'workspaceStorage'));
  }
  return roots;
}

function uriToNormalizedPath(rawUriOrPath) {
  if (!rawUriOrPath || typeof rawUriOrPath !== 'string') return null;
  let fsPath = rawUriOrPath.trim();
  if (fsPath.startsWith('file://')) {
    try {
      fsPath = fileURLToPath(fsPath);
    } catch {
      fsPath = decodeURIComponent(fsPath.replace(/^file:\/\/\/?/, ''));
    }
  }
  return normalizeCanonicalPath(fsPath);
}

function matchesCanonPath(normPath, canon) {
  if (!normPath) return false;
  return (
    normPath === canon.worktreeRoot ||
    normPath === canon.canonicalPath ||
    normPath.startsWith(`${canon.worktreeRoot}/`) ||
    normPath.startsWith(`${canon.canonicalPath}/`)
  );
}

function collectTranscriptJsonlFiles(roots, out = [], limit = 200) {
  const walk = (dir) => {
    if (out.length >= limit || !dir || !fs.existsSync(dir)) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= limit) break;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        out.push(full);
      }
    }
  };
  for (const r of roots) {
    walk(r);
  }
  return out;
}

function readNewJsonlLines(filePath, offsetMap) {
  let st;
  try {
    st = fs.statSync(filePath);
  } catch {
    return [];
  }
  let offset = offsetMap.get(filePath) || 0;
  if (st.size < offset) offset = 0;
  if (st.size === offset) return [];

  const toRead = Math.min(st.size - offset, 2 * 1024 * 1024);
  if (toRead <= 0) return [];
  const buf = Buffer.allocUnsafe(toRead);
  let bytesRead = 0;
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    bytesRead = fs.readSync(fd, buf, 0, toRead, offset);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
  if (bytesRead <= 0) return [];
  const slice = buf.subarray(0, bytesRead);
  const lastNl = slice.lastIndexOf(0x0a);
  if (lastNl === -1) return [];
  const consumed = lastNl + 1;
  offsetMap.set(filePath, offset + consumed);
  return slice
    .subarray(0, consumed)
    .toString('utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
}

export class CursorAdapter extends BaseAgentAdapter {
  constructor(options = {}) {
    super({
      id: 'cursor',
      displayName: 'Cursor',
      capabilities: {
        nativeHooks: false,
        logTail: false,
        usageMetrics: false,
        preToolIntercept: false,
      },
    });
    this._pollIntervalMs = options.pollIntervalMs || 1500;
    this._fileOffsets = new Map();
    this._transcriptMeta = new Map();
    this._probeState = createProbeStateCache();
  }

  async configureHooks(workspaceRoot, options = {}) {
    return configureCursorHooks(workspaceRoot, options);
  }

  async getCapabilities(workspaceRoot) {
    await this.detect(workspaceRoot);
    return { ...this.capabilities };
  }

  async detect(workspaceRoot) {
    const targetDir = path.resolve(workspaceRoot || process.cwd());
    const canon = resolveCanonicalProjectRoot(targetDir);
    const evidence = [];

    const wsCursorDir = path.join(targetDir, '.cursor');
    const wsHooksPath = path.join(wsCursorDir, 'hooks.json');
    const wsRulesPath = path.join(wsCursorDir, 'rules', 'dev-coach.mdc');
    if (fs.existsSync(wsCursorDir)) evidence.push('.cursor');
    if (fs.existsSync(wsRulesPath)) evidence.push('.cursor/rules/dev-coach.mdc');

    const hookInfo = inspectCursorHooksJson(wsHooksPath);
    const hookConfigured = hookInfo.configuredEvents.length > 0;
    if (hookConfigured) {
      evidence.push(`.cursor/hooks.json(${hookInfo.configuredEvents.join(',')})`);
    }

    const cfg = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'));
    const configuredInProject = Array.isArray(cfg?.adapters) && cfg.adapters.includes('cursor');
    if (configuredInProject) evidence.push('config.json:cursor');

    const roots = resolveCursorTranscriptRoots();
    let hasMatchingTranscripts = false;
    if (roots.length > 0) {
      const files = collectTranscriptJsonlFiles(roots, [], 60);
      for (const file of files) {
        if (this._transcriptMatchesWorkspace(file, canon)) {
          hasMatchingTranscripts = true;
          evidence.push(`transcript:${path.basename(file)}`);
          break;
        }
      }
    }

    const detected =
      fs.existsSync(wsCursorDir) ||
      hookConfigured ||
      configuredInProject ||
      hasMatchingTranscripts;

    let activeTier = 'git_fs_probe';
    if (hookConfigured) {
      activeTier = 'native_hook';
    } else if (hasMatchingTranscripts) {
      activeTier = 'transcript_poll';
    }

    this.capabilities = {
      nativeHooks: hookConfigured,
      logTail: hasMatchingTranscripts || roots.length > 0,
      usageMetrics: false,
      preToolIntercept: hookInfo.hasBeforeShell,
    };

    return {
      detected,
      activeTier,
      evidence,
      hookConfigured,
    };
  }

  _transcriptMatchesWorkspace(filePath, canon) {
    const cached = this._transcriptMeta.get(filePath);
    if (cached && cached.matchesWorkspace !== null) {
      return cached.matchesWorkspace;
    }

    // Check sibling workspace.json (Cursor workspaceStorage layout)
    let dir = path.dirname(filePath);
    for (let depth = 0; depth < 3; depth += 1) {
      const wsJson = path.join(dir, 'workspace.json');
      if (fs.existsSync(wsJson)) {
        const parsed = readJsonSafe(wsJson);
        const normFolder = uriToNormalizedPath(parsed?.folder || parsed?.workspace);
        if (normFolder) {
          const matched = matchesCanonPath(normFolder, canon);
          this._transcriptMeta.set(filePath, {
            matchesWorkspace: matched,
            sessionId: path.basename(filePath, '.jsonl'),
          });
          return matched;
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }

    // Check JSONL head lines for cwd / workspaceRoot
    try {
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.allocUnsafe(8192);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const head = buf.subarray(0, bytesRead).toString('utf8');
      for (const line of head.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const rec = JSON.parse(line);
          const rawCwd = rec.cwd || rec.workspaceRoot || rec.payload?.cwd;
          if (rawCwd) {
            const matched = matchesCanonPath(uriToNormalizedPath(rawCwd), canon);
            this._transcriptMeta.set(filePath, {
              matchesWorkspace: matched,
              sessionId: rec.sessionId || path.basename(filePath, '.jsonl'),
            });
            return matched;
          }
        } catch {
          // ignore unparseable line
        }
      }
    } catch {
      return false;
    }

    return false;
  }

  _pollTranscripts(workspaceRoot) {
    const roots = resolveCursorTranscriptRoots();
    if (roots.length === 0) return [];
    const canon = resolveCanonicalProjectRoot(workspaceRoot);
    const files = collectTranscriptJsonlFiles(roots);
    const events = [];

    for (const file of files) {
      if (!this._transcriptMatchesWorkspace(file, canon)) continue;
      const meta = this._transcriptMeta.get(file) || { sessionId: path.basename(file, '.jsonl') };
      const lines = readNewJsonlLines(file, this._fileOffsets);
      for (const line of lines) {
        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          continue;
        }
        const ev = this._mapTranscriptRecord(rec, workspaceRoot, meta.sessionId);
        if (ev) events.push(ev);
      }
    }
    return events;
  }

  _mapTranscriptRecord(rec, workspaceRoot, fallbackSessionId) {
    const ts = rec.timestamp && !Number.isNaN(Date.parse(rec.timestamp))
      ? rec.timestamp
      : new Date().toISOString();
    const sessionId = rec.sessionId || fallbackSessionId;
    const role = rec.role || rec.type;

    if (role === 'user' || role === 'prompt.submitted') {
      const text = typeof rec.text === 'string'
        ? rec.text
        : typeof rec.message === 'string'
          ? rec.message
          : typeof rec.content === 'string'
            ? rec.content
            : '';
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: 'prompt.submitted',
        timestamp: ts,
        payload: {
          promptDigest: scrubText(text).slice(0, 160),
          charCount: text.length,
        },
      });
    }

    if (role === 'tool_call' || role === 'beforeShellExecution' || role === 'tool.before') {
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: 'tool.before',
        timestamp: ts,
        payload: {
          toolName: rec.toolName || rec.tool || 'shell',
          targetFiles: Array.isArray(rec.targetFiles) ? rec.targetFiles : [],
          command: typeof rec.command === 'string' ? rec.command : null,
        },
      });
    }

    if (role === 'afterFileEdit' || role === 'file.edited') {
      const targetFiles = Array.isArray(rec.targetFiles)
        ? rec.targetFiles
        : typeof rec.filePath === 'string'
          ? [rec.filePath]
          : [];
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: 'file.edited',
        timestamp: ts,
        payload: {
          targetFiles,
          diffChurnLines: Number(rec.diffChurnLines) || 0,
          changeKind: rec.changeKind || 'modify',
          isCodeFile: true,
        },
      });
    }

    if (role === 'stop' || role === 'session.idle') {
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: 'session.idle',
        timestamp: ts,
        payload: {
          cwd: workspaceRoot,
        },
      });
    }

    return null;
  }

  async probeFallback(workspaceRoot) {
    const targetDir = path.resolve(workspaceRoot || this._lastWorkspaceRoot || process.cwd());
    const transcriptEvents = this._pollTranscripts(targetDir);
    const fsEvents = probeGitFsChanges(targetDir, this._probeState, {
      agentType: this.id,
      sourceTier: 'git_fs_probe',
    });
    return [...transcriptEvents, ...fsEvents];
  }

  async startWatch(workspaceRoot, onEvent) {
    await this.stopWatch();
    const targetDir = path.resolve(workspaceRoot || process.cwd());
    await super.startWatch(targetDir, onEvent);
    await this.detect(targetDir);

    probeGitFsChanges(targetDir, this._probeState, {
      agentType: this.id,
      sourceTier: 'git_fs_probe',
    });

    const flush = async () => {
      if (!this._watching || typeof onEvent !== 'function') return;
      const events = await this.probeFallback(targetDir);
      for (const evt of events) {
        await onEvent(evt);
      }
    };

    for (const root of resolveCursorTranscriptRoots()) {
      let watcher = null;
      try {
        watcher = fs.watch(root, { recursive: true }, () => {
          flush().catch(() => {});
        });
      } catch {
        try {
          watcher = fs.watch(root, () => {
            flush().catch(() => {});
          });
        } catch {
          watcher = null;
        }
      }
      if (watcher) {
        watcher.on('error', () => {});
        this._watchers.push(watcher);
      }
    }

    const timer = setInterval(() => {
      flush().catch(() => {});
    }, this._pollIntervalMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    this._timers.push(timer);
  }
}
