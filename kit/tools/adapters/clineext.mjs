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
  CLINE_WORD,
  CODE_FILE_EXT_RE,
  CODE_MANIFEST_NAME_RE,
} from '../lib/constants.mjs';
import { scrubText } from '../lib/secret-scrub.mjs';
import {
  resolveCanonicalProjectRoot,
  normalizeCanonicalPath,
  readJsonSafe,
} from '../lib/fs-git.mjs';

const CLINE_RULE_TARGET = `.${CLINE_WORD}rules`;
const CLINE_DIR_NAME = `.${CLINE_WORD}`;
const CLINE_EXT_ID = 'saoudrizwan.claude-dev';

export const CLINE_ADAPTER_DESCRIPTOR = Object.freeze({
  id: 'clineext',
  displayName: 'ClineExt',
  module: './clineext.mjs',
  ruleTargets: [CLINE_RULE_TARGET],
  markerDirs: [CLINE_RULE_TARGET, '.vscode'],
  skillDirs: ['.agents/skills'],
  transcriptGlobs: [
    `~/Library/Application Support/Code/User/globalStorage/${CLINE_EXT_ID}/tasks/*/*.json`,
    `~/.config/Code/User/globalStorage/${CLINE_EXT_ID}/tasks/*/*.json`,
    `~/${CLINE_DIR_NAME}/tasks/*/*.json`,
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

function resolveClineTaskRoots(workspaceRoot) {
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
    addIfExists(path.join(ws, '.vscode', CLINE_EXT_ID));
    addIfExists(path.join(ws, '.vscode', `${CLINE_WORD}-tasks`));
    addIfExists(path.join(ws, '.vscode', CLINE_WORD));
    addIfExists(path.join(ws, CLINE_DIR_NAME, 'tasks'));
    addIfExists(path.join(ws, CLINE_DIR_NAME, 'sessions'));
  }

  const override = process.env.DEV_COACH_AGENT_HOME;
  if (typeof override === 'string' && override.trim()) {
    const agentHome = path.resolve(override.trim());
    const scopedCandidates = [
      path.join(agentHome, 'globalStorage', CLINE_EXT_ID, 'tasks'),
      path.join(agentHome, 'globalStorage', CLINE_WORD, 'tasks'),
      path.join(agentHome, CLINE_EXT_ID, 'tasks'),
      path.join(agentHome, CLINE_DIR_NAME, 'tasks'),
      path.join(agentHome, CLINE_DIR_NAME, 'sessions'),
      path.join(agentHome, CLINE_WORD, 'tasks'),
      path.join(agentHome, CLINE_WORD, 'sessions'),
      path.join(agentHome, CLINE_WORD),
      path.join(agentHome, 'tasks'),
      path.join(agentHome, 'history'),
      path.join(agentHome, 'sessions'),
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
  addIfExists(path.join(home, CLINE_DIR_NAME, 'tasks'));
  addIfExists(path.join(home, CLINE_DIR_NAME, 'sessions'));
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    addIfExists(path.join(appData, 'Code', 'User', 'globalStorage', CLINE_EXT_ID, 'tasks'));
    addIfExists(path.join(appData, 'Code', 'User', 'globalStorage', CLINE_WORD, 'tasks'));
  } else if (process.platform === 'darwin') {
    addIfExists(
      path.join(home, 'Library', 'Application Support', 'Code', 'User', 'globalStorage', CLINE_EXT_ID, 'tasks')
    );
  } else {
    addIfExists(path.join(home, '.config', 'Code', 'User', 'globalStorage', CLINE_EXT_ID, 'tasks'));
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

function collectClineTranscriptFiles(roots, out = [], limit = 200) {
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

function inspectVscodeClineMarkers(workspaceRoot) {
  const vscodeDir = path.join(workspaceRoot, '.vscode');
  if (!fs.existsSync(vscodeDir)) {
    return { hasVscodeMarkers: false, evidence: [] };
  }
  const evidence = [];
  let entries = [];
  try {
    entries = fs.readdirSync(vscodeDir, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (lower.includes(CLINE_WORD) || lower.includes(CLINE_EXT_ID)) {
      evidence.push(`.vscode/${entry.name}`);
    }
  }
  const settings = readJsonSafe(path.join(vscodeDir, 'settings.json'));
  if (settings && typeof settings === 'object') {
    const hasClineKey = Object.keys(settings).some((k) => {
      const lower = k.toLowerCase();
      return lower.startsWith(`${CLINE_WORD}.`) || lower.includes(CLINE_EXT_ID);
    });
    if (hasClineKey) {
      evidence.push('.vscode/settings.json:cline');
    }
  }
  const extensions = readJsonSafe(path.join(vscodeDir, 'extensions.json'));
  if (
    Array.isArray(extensions?.recommendations) &&
    extensions.recommendations.some((id) => String(id).toLowerCase().includes(CLINE_EXT_ID))
  ) {
    evidence.push('.vscode/extensions.json:cline');
  }
  return {
    hasVscodeMarkers: evidence.length > 0,
    evidence,
  };
}

export class ClineExtAdapter extends BaseAgentAdapter {
  constructor(options = {}) {
    super({
      id: 'clineext',
      displayName: 'ClineExt',
      capabilities: {
        nativeHooks: false,
        logTail: false,
        usageMetrics: false,
        preToolIntercept: false,
      },
    });
    this.descriptor = options.descriptor || CLINE_ADAPTER_DESCRIPTOR;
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

    const wsRulePath = path.join(targetDir, CLINE_RULE_TARGET);
    const hasClineRules = fs.existsSync(wsRulePath);
    if (hasClineRules) evidence.push(CLINE_RULE_TARGET);

    const wsClineDir = path.join(targetDir, CLINE_DIR_NAME);
    const hasClineDir = fs.existsSync(wsClineDir);
    if (hasClineDir) evidence.push(CLINE_DIR_NAME);

    const vscodeInfo = inspectVscodeClineMarkers(targetDir);
    if (vscodeInfo.hasVscodeMarkers) {
      evidence.push(...vscodeInfo.evidence);
    }

    const cfg = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'));
    const configuredInProject = Array.isArray(cfg?.adapters) && cfg.adapters.includes(this.id);
    if (configuredInProject) evidence.push(`config.json:${this.id}`);

    const roots = resolveClineTaskRoots(targetDir);
    let hasMatchingTranscripts = false;
    if (roots.length > 0) {
      const files = collectClineTranscriptFiles(roots, [], 60);
      for (const file of files) {
        if (this._transcriptMatchesWorkspace(file, canon)) {
          hasMatchingTranscripts = true;
          evidence.push(`task:${path.basename(path.dirname(file))}/${path.basename(file)}`);
          break;
        }
      }
    }

    const detected =
      hasClineRules ||
      hasClineDir ||
      vscodeInfo.hasVscodeMarkers ||
      configuredInProject ||
      hasMatchingTranscripts;

    const activeTier = hasMatchingTranscripts ? 'transcript_poll' : 'git_fs_probe';

    this.capabilities = {
      nativeHooks: false,
      logTail: hasMatchingTranscripts || roots.length > 0,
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

  _transcriptMatchesWorkspace(filePath, canon) {
    const cached = this._transcriptMeta.get(filePath);
    if (cached && cached.matchesWorkspace !== null) {
      return cached.matchesWorkspace;
    }

    const parentDir = path.dirname(filePath);
    const taskId = path.basename(parentDir);
    const metaCandidates = ['task_metadata.json', 'metadata.json', 'workspace.json'];
    for (const metaName of metaCandidates) {
      const metaPath = path.join(parentDir, metaName);
      if (!fs.existsSync(metaPath)) continue;
      const meta = readJsonSafe(metaPath);
      const rawCwd =
        meta?.cwd ||
        meta?.workspaceRoot ||
        meta?.workspace ||
        meta?.projectRoot ||
        meta?.folder;
      if (rawCwd) {
        const matched = matchesCanonPath(uriToNormalizedPath(rawCwd), canon);
        this._transcriptMeta.set(filePath, {
          matchesWorkspace: matched,
          sessionId: meta?.taskId || meta?.sessionId || taskId,
        });
        return matched;
      }
    }

    if (filePath.endsWith('.json')) {
      const parsed = readJsonSafe(filePath, { allowArray: true });
      if (parsed && !Array.isArray(parsed)) {
        const rawCwd = parsed.cwd || parsed.workspaceRoot || parsed.workspace || parsed.projectRoot;
        if (rawCwd) {
          const matched = matchesCanonPath(uriToNormalizedPath(rawCwd), canon);
          this._transcriptMeta.set(filePath, {
            matchesWorkspace: matched,
            sessionId: parsed.taskId || parsed.sessionId || path.basename(filePath, '.json'),
          });
          return matched;
        }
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
          const rawCwd = rec.cwd || rec.workspaceRoot || rec.workspace || rec.payload?.cwd;
          if (rawCwd) {
            const matched = matchesCanonPath(uriToNormalizedPath(rawCwd), canon);
            this._transcriptMeta.set(filePath, {
              matchesWorkspace: matched,
              sessionId: rec.sessionId || rec.taskId || path.basename(filePath, '.jsonl'),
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
    const roots = resolveClineTaskRoots(workspaceRoot);
    if (roots.length === 0) return [];
    const canon = resolveCanonicalProjectRoot(workspaceRoot);
    const files = collectClineTranscriptFiles(roots);
    const events = [];

    for (const file of files) {
      const base = path.basename(file);
      if (base === 'task_metadata.json' || base === 'metadata.json' || base === 'workspace.json') {
        continue;
      }
      if (!this._transcriptMatchesWorkspace(file, canon)) continue;
      const meta = this._transcriptMeta.get(file) || {
        sessionId: path.basename(path.dirname(file)) || path.basename(file, path.extname(file)),
      };

      if (file.endsWith('.json')) {
        const parsed = readJsonSafe(file, { allowArray: true });
        const entries = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.messages)
            ? parsed.messages
            : Array.isArray(parsed?.history)
              ? parsed.history
              : Array.isArray(parsed?.events)
                ? parsed.events
                : [];
        const prevCount = this._jsonMessageCounts.get(file) || 0;
        const startIdx = entries.length < prevCount ? 0 : prevCount;
        this._jsonMessageCounts.set(file, entries.length);
        for (let i = startIdx; i < entries.length; i += 1) {
          events.push(...this._mapClineRecord(entries[i], workspaceRoot, meta.sessionId));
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
        events.push(...this._mapClineRecord(rec, workspaceRoot, meta.sessionId));
      }
    }
    return events;
  }

  _mapClineRecord(rec, workspaceRoot, fallbackSessionId) {
    if (!rec || typeof rec !== 'object') return [];
    const out = [];
    const rawTs = rec.timestamp || rec.ts;
    const ts = rawTs && !Number.isNaN(Date.parse(rawTs))
      ? new Date(rawTs).toISOString()
      : typeof rawTs === 'number' && Number.isFinite(rawTs)
        ? new Date(rawTs).toISOString()
        : new Date().toISOString();
    const sessionId = rec.sessionId || rec.taskId || fallbackSessionId;
    const kind = rec.eventType || rec.type || rec.say || rec.ask || rec.role;

    if (kind === 'user' || kind === 'user_feedback' || kind === 'prompt.submitted') {
      const text = typeof rec.text === 'string'
        ? rec.text
        : typeof rec.message === 'string'
          ? rec.message
          : typeof rec.content === 'string'
            ? rec.content
            : Array.isArray(rec.content)
              ? rec.content.map((b) => (typeof b?.text === 'string' ? b.text : '')).join(' ')
              : '';
      out.push(
        createAdapterEvent({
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
        })
      );
      return out;
    }

    if (kind === 'assistant' && Array.isArray(rec.content)) {
      for (const block of rec.content) {
        if (block?.type === 'tool_use') {
          const input = block.input && typeof block.input === 'object' ? block.input : {};
          const targetFiles = [];
          for (const k of ['path', 'file_path', 'target_file']) {
            if (typeof input[k] === 'string' && input[k].trim()) targetFiles.push(input[k].trim());
          }
          out.push(
            createAdapterEvent({
              workspaceRoot,
              agentType: this.id,
              sessionId,
              sourceTier: 'transcript_poll',
              eventType: 'tool.before',
              timestamp: ts,
              payload: {
                toolName: block.name || 'cline_tool',
                targetFiles,
                command: typeof input.command === 'string' ? input.command : null,
              },
            })
          );
          if (targetFiles.length > 0 && /write|edit|replace/i.test(String(block.name || ''))) {
            const base = path.basename(targetFiles[0]);
            out.push(
              createAdapterEvent({
                workspaceRoot,
                agentType: this.id,
                sessionId,
                sourceTier: 'transcript_poll',
                eventType: 'file.edited',
                timestamp: ts,
                payload: {
                  targetFiles,
                  diffChurnLines: 0,
                  changeKind: 'modify',
                  isCodeFile: CODE_FILE_EXT_RE.test(base) || CODE_MANIFEST_NAME_RE.test(base),
                },
              })
            );
          }
        }
      }
      return out;
    }

    if (kind === 'tool_call' || kind === 'tool.before' || kind === 'command') {
      out.push(
        createAdapterEvent({
          workspaceRoot,
          agentType: this.id,
          sessionId,
          sourceTier: 'transcript_poll',
          eventType: 'tool.before',
          timestamp: ts,
          payload: {
            toolName: rec.toolName || rec.tool || 'cline_tool',
            targetFiles: Array.isArray(rec.targetFiles)
              ? rec.targetFiles
              : typeof rec.path === 'string'
                ? [rec.path]
                : [],
            command: typeof rec.command === 'string'
              ? rec.command
              : typeof rec.text === 'string' && kind === 'command'
                ? rec.text
                : null,
          },
        })
      );
      return out;
    }

    if (kind === 'command_output' || kind === 'tool_result' || kind === 'tool.after') {
      const rawOut = typeof rec.summary === 'string'
        ? rec.summary
        : typeof rec.text === 'string'
          ? rec.text
          : typeof rec.output === 'string'
            ? rec.output
            : '';
      out.push(
        createAdapterEvent({
          workspaceRoot,
          agentType: this.id,
          sessionId,
          sourceTier: 'transcript_poll',
          eventType: 'tool.after',
          timestamp: ts,
          payload: {
            toolName: rec.toolName || rec.tool || 'cline_tool',
            targetFiles: Array.isArray(rec.targetFiles) ? rec.targetFiles : [],
            exitCode: typeof rec.exitCode === 'number' ? rec.exitCode : 0,
            summary: scrubText(rawOut).slice(0, 200),
          },
        })
      );
      return out;
    }

    if (kind === 'completion_result' || kind === 'session.idle' || kind === 'stop') {
      out.push(
        createAdapterEvent({
          workspaceRoot,
          agentType: this.id,
          sessionId,
          sourceTier: 'transcript_poll',
          eventType: 'session.idle',
          timestamp: ts,
          payload: {
            cwd: workspaceRoot,
          },
        })
      );
      return out;
    }

    return out;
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

    const watchRoots = [...resolveClineTaskRoots(targetDir)];
    const vscodeDir = path.join(targetDir, '.vscode');
    if (fs.existsSync(vscodeDir) && !watchRoots.includes(vscodeDir)) {
      watchRoots.push(vscodeDir);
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

export { ClineExtAdapter as ClineExt };
