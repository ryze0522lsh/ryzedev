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
import {
  COPILOT_WORD,
  COPILOT_RULE_NAME,
  CODE_FILE_EXT_RE,
  CODE_MANIFEST_NAME_RE,
} from '../lib/constants.mjs';
import { scrubText } from '../lib/secret-scrub.mjs';
import {
  resolveCanonicalProjectRoot,
  normalizeCanonicalPath,
  readJsonSafe,
} from '../lib/fs-git.mjs';

const COPILOT_DIR_NAME = `.${COPILOT_WORD}`;
const COPILOT_RULE_REL = `.github/${COPILOT_RULE_NAME}`;

export const COPILOT_ADAPTER_DESCRIPTOR = Object.freeze({
  id: 'copilotcli',
  displayName: 'CopilotCLI',
  module: './copilotcli.mjs',
  ruleTargets: [COPILOT_RULE_REL, '.github/instructions'],
  markerDirs: ['.github/agents', '.github/instructions'],
  skillDirs: ['.agents/skills'],
  transcriptGlobs: [
    `~/${COPILOT_DIR_NAME}/session-state/*.jsonl`,
    `~/${COPILOT_DIR_NAME}/sessions/*.jsonl`,
    `~/.config/github-${COPILOT_WORD}/sessions/*.jsonl`,
  ],
  envHomeVar: 'DEV_COACH_AGENT_HOME',
  fallbackOnly: true,
  defaultCapabilities: Object.freeze({
    nativeHooks: false,
    logTail: false,
    usageMetrics: false,
    preToolIntercept: false,
  }),
});

function resolveCopilotSessionRoots(workspaceRoot) {
  const roots = [];
  const addIfExists = (dir) => {
    if (!dir) return;
    const abs = path.resolve(dir);
    if (fs.existsSync(abs) && !roots.includes(abs)) {
      roots.push(abs);
    }
  };

  if (workspaceRoot) {
    const ws = path.resolve(workspaceRoot);
    addIfExists(path.join(ws, COPILOT_DIR_NAME, 'session-state'));
    addIfExists(path.join(ws, COPILOT_DIR_NAME, 'sessions'));
    addIfExists(path.join(ws, '.github', 'copilot-sessions'));
  }

  const override = process.env.DEV_COACH_AGENT_HOME;
  if (typeof override === 'string' && override.trim()) {
    const agentHome = path.resolve(override.trim());
    const scopedCandidates = [
      path.join(agentHome, COPILOT_DIR_NAME, 'session-state'),
      path.join(agentHome, COPILOT_DIR_NAME, 'sessions'),
      path.join(agentHome, COPILOT_DIR_NAME, 'logs'),
      path.join(agentHome, COPILOT_DIR_NAME),
      path.join(agentHome, COPILOT_WORD, 'session-state'),
      path.join(agentHome, COPILOT_WORD, 'sessions'),
      path.join(agentHome, COPILOT_WORD),
      path.join(agentHome, `github-${COPILOT_WORD}`, 'sessions'),
      path.join(agentHome, 'session-state'),
      path.join(agentHome, 'sessions'),
      path.join(agentHome, 'logs'),
      path.join(agentHome, 'history'),
    ];
    for (const dir of scopedCandidates) {
      addIfExists(dir);
    }
    if (roots.length === 0) {
      addIfExists(agentHome);
    }
    return roots;
  }

  const home = os.homedir();
  addIfExists(path.join(home, COPILOT_DIR_NAME, 'session-state'));
  addIfExists(path.join(home, COPILOT_DIR_NAME, 'sessions'));
  addIfExists(path.join(home, COPILOT_DIR_NAME, 'logs'));
  addIfExists(path.join(home, '.config', `github-${COPILOT_WORD}`, 'sessions'));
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

function collectSessionFiles(roots, out = [], limit = 200) {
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
      } else if (
        entry.isFile() &&
        (entry.name.endsWith('.jsonl') || entry.name.endsWith('.json'))
      ) {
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
        // ignore close failure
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

export class CopilotCLIAdapter extends BaseAgentAdapter {
  constructor(options = {}) {
    super({
      id: 'copilotcli',
      displayName: 'CopilotCLI',
      capabilities: {
        nativeHooks: false,
        logTail: false,
        usageMetrics: false,
        preToolIntercept: false,
      },
    });
    this.descriptor = options.descriptor || COPILOT_ADAPTER_DESCRIPTOR;
    this._pollIntervalMs = options.pollIntervalMs || 1500;
    this._fileOffsets = new Map();
    this._jsonMessageCounts = new Map();
    this._transcriptMeta = new Map();
    this._probeState = createProbeStateCache();
  }

  async getCapabilities(workspaceRoot) {
    await this.detect(workspaceRoot);
    return { ...this.capabilities };
  }

  async detect(workspaceRoot) {
    const targetDir = path.resolve(workspaceRoot || process.cwd());
    this._lastWorkspaceRoot = targetDir;
    const canon = resolveCanonicalProjectRoot(targetDir);
    const evidence = [];

    const ghInstructionsPath = path.join(targetDir, '.github', COPILOT_RULE_NAME);
    const ghAgentsDir = path.join(targetDir, '.github', 'agents');
    const ghInstructionsDir = path.join(targetDir, '.github', 'instructions');

    const hasCopilotInstructions = fs.existsSync(ghInstructionsPath);
    const hasGithubAgents = fs.existsSync(ghAgentsDir);
    let hasScopedInstructions = false;
    if (fs.existsSync(ghInstructionsDir)) {
      try {
        hasScopedInstructions = fs
          .readdirSync(ghInstructionsDir)
          .some((f) => f.endsWith('.instructions.md'));
      } catch {
        hasScopedInstructions = false;
      }
    }

    if (hasCopilotInstructions) evidence.push(COPILOT_RULE_REL);
    if (hasGithubAgents) evidence.push('.github/agents');
    if (hasScopedInstructions) evidence.push('.github/instructions');

    const cfg = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'));
    const configuredInProject = Array.isArray(cfg?.adapters) && cfg.adapters.includes(this.id);
    if (configuredInProject) evidence.push(`config.json:${this.id}`);

    const roots = resolveCopilotSessionRoots(targetDir);
    let hasMatchingLogs = false;
    if (roots.length > 0) {
      const files = collectSessionFiles(roots, [], 60);
      for (const file of files) {
        if (this._sessionMatchesWorkspace(file, canon)) {
          hasMatchingLogs = true;
          evidence.push(`session:${path.basename(file)}`);
          break;
        }
      }
    }

    const detected =
      hasCopilotInstructions ||
      hasGithubAgents ||
      hasScopedInstructions ||
      configuredInProject ||
      hasMatchingLogs;

    const activeTier = hasMatchingLogs ? 'transcript_poll' : 'git_fs_probe';

    this.capabilities = {
      nativeHooks: false,
      logTail: hasMatchingLogs || roots.length > 0,
      usageMetrics: false,
      preToolIntercept: false,
    };

    return {
      detected,
      activeTier,
      evidence,
      hookConfigured: false,
    };
  }

  _sessionMatchesWorkspace(filePath, canon) {
    const cached = this._transcriptMeta.get(filePath);
    if (cached && cached.matchesWorkspace !== null) {
      return cached.matchesWorkspace;
    }

    const siblingWorkspace = path.join(path.dirname(filePath), 'workspace.json');
    if (fs.existsSync(siblingWorkspace)) {
      const ws = readJsonSafe(siblingWorkspace);
      const rawCwd = ws?.cwd || ws?.workspaceRoot || ws?.folder || ws?.workspace;
      if (rawCwd) {
        const matched = matchesCanonPath(uriToNormalizedPath(rawCwd), canon);
        this._transcriptMeta.set(filePath, {
          matchesWorkspace: matched,
          sessionId: ws?.sessionId || path.basename(filePath, path.extname(filePath)),
        });
        return matched;
      }
    }

    if (filePath.endsWith('.json')) {
      const parsed = readJsonSafe(filePath);
      const rawCwd =
        parsed?.cwd ||
        parsed?.workspaceRoot ||
        parsed?.workspace ||
        parsed?.context?.cwd ||
        parsed?.data?.cwd;
      if (rawCwd) {
        const matched = matchesCanonPath(uriToNormalizedPath(rawCwd), canon);
        this._transcriptMeta.set(filePath, {
          matchesWorkspace: matched,
          sessionId: parsed?.sessionId || parsed?.id || path.basename(filePath, '.json'),
        });
        return matched;
      }
      return false;
    }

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
          const rawCwd =
            rec.cwd ||
            rec.workspaceRoot ||
            rec.workspace ||
            rec.data?.cwd ||
            rec.context?.cwd ||
            rec.payload?.cwd;
          if (rawCwd) {
            const matched = matchesCanonPath(uriToNormalizedPath(rawCwd), canon);
            this._transcriptMeta.set(filePath, {
              matchesWorkspace: matched,
              sessionId: rec.sessionId || rec.data?.sessionId || path.basename(filePath, '.jsonl'),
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

  _pollSessions(workspaceRoot) {
    const roots = resolveCopilotSessionRoots(workspaceRoot);
    if (roots.length === 0) return [];
    const canon = resolveCanonicalProjectRoot(workspaceRoot);
    const files = collectSessionFiles(roots);
    const events = [];

    for (const file of files) {
      if (path.basename(file) === 'workspace.json') continue;
      if (!this._sessionMatchesWorkspace(file, canon)) continue;
      const meta = this._transcriptMeta.get(file) || {
        sessionId: path.basename(file, path.extname(file)),
      };

      if (file.endsWith('.json')) {
        const parsed = readJsonSafe(file, { allowArray: true });
        const entries = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.events)
            ? parsed.events
            : Array.isArray(parsed?.messages)
              ? parsed.messages
              : [];
        const prevCount = this._jsonMessageCounts.get(file) || 0;
        const startIdx = entries.length < prevCount ? 0 : prevCount;
        this._jsonMessageCounts.set(file, entries.length);
        for (let i = startIdx; i < entries.length; i += 1) {
          const ev = this._mapSessionRecord(entries[i], workspaceRoot, meta.sessionId);
          if (ev) events.push(ev);
        }
        continue;
      }

      const lines = readNewJsonlLines(file, this._fileOffsets);
      for (const line of lines) {
        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          continue;
        }
        const ev = this._mapSessionRecord(rec, workspaceRoot, meta.sessionId);
        if (ev) events.push(ev);
      }
    }
    return events;
  }

  _mapSessionRecord(rec, workspaceRoot, fallbackSessionId) {
    if (!rec || typeof rec !== 'object') return null;
    const ts = rec.timestamp && !Number.isNaN(Date.parse(rec.timestamp))
      ? new Date(rec.timestamp).toISOString()
      : new Date().toISOString();
    const data = rec.data && typeof rec.data === 'object' ? rec.data : rec;
    const sessionId = rec.sessionId || data.sessionId || fallbackSessionId;
    const kind = rec.eventType || rec.type || rec.role;

    if (kind === 'session.start' || kind === 'session_start') {
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: 'session.start',
        timestamp: ts,
        payload: {
          cwd: data.cwd || workspaceRoot,
          modelName: data.model || data.modelName || null,
        },
      });
    }

    if (kind === 'user.message' || kind === 'user' || kind === 'prompt.submitted') {
      const text = typeof data.content === 'string'
        ? data.content
        : typeof data.prompt === 'string'
          ? data.prompt
          : typeof data.message === 'string'
            ? data.message
            : typeof data.text === 'string'
              ? data.text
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

    if (kind === 'tool.execution_start' || kind === 'tool_call' || kind === 'tool.before') {
      const args = data.arguments && typeof data.arguments === 'object' ? data.arguments : data;
      const targetFiles = [];
      for (const k of ['path', 'file_path', 'filePath']) {
        if (typeof args[k] === 'string' && args[k].trim()) targetFiles.push(args[k].trim());
      }
      if (Array.isArray(args.targetFiles)) {
        for (const f of args.targetFiles) {
          if (typeof f === 'string' && f.trim()) targetFiles.push(f.trim());
        }
      }
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: 'tool.before',
        timestamp: ts,
        payload: {
          toolName: data.toolName || data.name || 'copilot_tool',
          targetFiles,
          command: typeof args.command === 'string' ? args.command : null,
        },
      });
    }

    if (kind === 'tool.execution_complete' || kind === 'tool_result' || kind === 'tool.after') {
      const rawOut = typeof data.result === 'string'
        ? data.result
        : typeof data.output === 'string'
          ? data.output
          : typeof data.summary === 'string'
            ? data.summary
            : '';
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: 'tool.after',
        timestamp: ts,
        payload: {
          toolName: data.toolName || data.name || 'copilot_tool',
          targetFiles: Array.isArray(data.targetFiles) ? data.targetFiles : [],
          exitCode: typeof data.exitCode === 'number' ? data.exitCode : data.success === false ? 1 : 0,
          summary: scrubText(rawOut).slice(0, 200),
        },
      });
    }

    if (kind === 'file.edited' || kind === 'file_edit') {
      const targetFiles = Array.isArray(data.targetFiles)
        ? data.targetFiles
        : typeof data.filePath === 'string'
          ? [data.filePath]
          : [];
      const base = targetFiles[0] ? path.basename(targetFiles[0]) : '';
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: 'file.edited',
        timestamp: ts,
        payload: {
          targetFiles,
          diffChurnLines: Number(data.diffChurnLines) || 0,
          changeKind: data.changeKind || 'modify',
          isCodeFile: base ? CODE_FILE_EXT_RE.test(base) || CODE_MANIFEST_NAME_RE.test(base) : true,
        },
      });
    }

    if (kind === 'session.idle' || kind === 'session.end' || kind === 'assistant.turn_end' || kind === 'stop') {
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: kind === 'session.end' ? 'session.end' : 'session.idle',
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
    const sessionEvents = this._pollSessions(targetDir);
    const fsEvents = probeGitFsChanges(targetDir, this._probeState, {
      agentType: this.id,
      sourceTier: 'git_fs_probe',
    });
    return [...sessionEvents, ...fsEvents];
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

    const watchRoots = [...resolveCopilotSessionRoots(targetDir)];
    const ghDir = path.join(targetDir, '.github');
    if (fs.existsSync(ghDir) && !watchRoots.includes(ghDir)) {
      watchRoots.push(ghDir);
    }

    for (const root of watchRoots) {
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

export { CopilotCLIAdapter as CopilotCLI };
