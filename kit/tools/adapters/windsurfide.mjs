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
  WIND_WORD,
  CODE_FILE_EXT_RE,
  CODE_MANIFEST_NAME_RE,
} from '../lib/constants.mjs';
import { scrubText } from '../lib/secret-scrub.mjs';
import {
  resolveCanonicalProjectRoot,
  normalizeCanonicalPath,
  readJsonSafe,
} from '../lib/fs-git.mjs';

const WINDSURF_DIR_NAME = `.${WIND_WORD}`;
const WINDSURF_RULE_FILE = `.${WIND_WORD}rules`;

export const WINDSURF_ADAPTER_DESCRIPTOR = Object.freeze({
  id: 'windsurfide',
  displayName: 'WindsurfIDE',
  module: './windsurfide.mjs',
  ruleTargets: [WINDSURF_RULE_FILE, `${WINDSURF_DIR_NAME}/rules`],
  markerDirs: [WINDSURF_DIR_NAME],
  skillDirs: ['.agents/skills'],
  transcriptGlobs: [
    '~/.codeium/*/conversations/*.pb',
    `~/.codeium/${WIND_WORD}/cascade/*.jsonl`,
    `~/${WINDSURF_DIR_NAME}/sessions/*.jsonl`,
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

function resolveWindsurfTranscriptRoots(workspaceRoot) {
  const roots = [];
  const addIfExists = (dir) => {
    if (!dir) return;
    const abs = path.resolve(dir);
    if (fs.existsSync(abs) && !roots.includes(abs)) {
      roots.push(abs);
    }
  };

  if (workspaceRoot) {
    const wsDir = path.join(path.resolve(workspaceRoot), WINDSURF_DIR_NAME);
    addIfExists(path.join(wsDir, 'sessions'));
    addIfExists(path.join(wsDir, 'logs'));
    addIfExists(path.join(wsDir, 'transcripts'));
  }

  const override = process.env.DEV_COACH_AGENT_HOME;
  if (typeof override === 'string' && override.trim()) {
    const agentHome = path.resolve(override.trim());
    const scopedCandidates = [
      path.join(agentHome, WINDSURF_DIR_NAME, 'sessions'),
      path.join(agentHome, WINDSURF_DIR_NAME, 'cascade'),
      path.join(agentHome, WINDSURF_DIR_NAME),
      path.join(agentHome, WIND_WORD, 'sessions'),
      path.join(agentHome, WIND_WORD, 'conversations'),
      path.join(agentHome, WIND_WORD),
      path.join(agentHome, '.codeium', WIND_WORD, 'cascade'),
      path.join(agentHome, '.codeium', WIND_WORD, 'conversations'),
      path.join(agentHome, '.codeium', WIND_WORD),
      path.join(agentHome, 'cascade'),
      path.join(agentHome, 'conversations'),
      path.join(agentHome, 'sessions'),
      path.join(agentHome, 'logs'),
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
  addIfExists(path.join(home, '.codeium', WIND_WORD, 'cascade'));
  addIfExists(path.join(home, '.codeium', WIND_WORD, 'conversations'));
  addIfExists(path.join(home, WINDSURF_DIR_NAME, 'sessions'));
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    addIfExists(path.join(appData, 'Windsurf', 'User', 'workspaceStorage'));
  } else if (process.platform === 'darwin') {
    addIfExists(path.join(home, 'Library', 'Application Support', 'Windsurf', 'User', 'workspaceStorage'));
  } else {
    addIfExists(path.join(home, '.config', 'Windsurf', 'User', 'workspaceStorage'));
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

function collectTranscriptFiles(roots, out = [], limit = 200) {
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
        (entry.name.endsWith('.jsonl') || entry.name.endsWith('.json') || entry.name.endsWith('.pb'))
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

export class WindsurfIDEAdapter extends BaseAgentAdapter {
  constructor(options = {}) {
    super({
      id: 'windsurfide',
      displayName: 'WindsurfIDE',
      capabilities: {
        nativeHooks: false,
        logTail: false,
        usageMetrics: false,
        preToolIntercept: false,
      },
    });
    this.descriptor = options.descriptor || WINDSURF_ADAPTER_DESCRIPTOR;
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

    const wsDir = path.join(targetDir, WINDSURF_DIR_NAME);
    const wsRulesDir = path.join(wsDir, 'rules');
    const wsRuleFile = path.join(targetDir, WINDSURF_RULE_FILE);
    const wsHooksPath = path.join(wsDir, 'hooks.json');

    const hasWsDir = fs.existsSync(wsDir);
    const hasRuleFile = fs.existsSync(wsRuleFile);
    if (hasWsDir) evidence.push(WINDSURF_DIR_NAME);
    if (fs.existsSync(wsRulesDir)) evidence.push(`${WINDSURF_DIR_NAME}/rules`);
    if (hasRuleFile) evidence.push(WINDSURF_RULE_FILE);

    const hooksData = readJsonSafe(wsHooksPath);
    const hookConfigured = Boolean(
      hooksData &&
        hooksData.hooks &&
        typeof hooksData.hooks === 'object' &&
        Object.keys(hooksData.hooks).length > 0
    );
    if (hookConfigured) evidence.push(`${WINDSURF_DIR_NAME}/hooks.json`);

    const cfg = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'));
    const configuredInProject = Array.isArray(cfg?.adapters) && cfg.adapters.includes(this.id);
    if (configuredInProject) evidence.push(`config.json:${this.id}`);

    const roots = resolveWindsurfTranscriptRoots(targetDir);
    let hasMatchingTranscripts = false;
    if (roots.length > 0) {
      const files = collectTranscriptFiles(roots, [], 60);
      for (const file of files) {
        if (this._transcriptMatchesWorkspace(file, canon)) {
          hasMatchingTranscripts = true;
          evidence.push(`transcript:${path.basename(file)}`);
          break;
        }
      }
    }

    const detected =
      hasWsDir ||
      hasRuleFile ||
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
      preToolIntercept: false,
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
            sessionId: path.basename(filePath, path.extname(filePath)),
          });
          return matched;
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }

    if (filePath.endsWith('.pb')) {
      return false;
    }

    try {
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.allocUnsafe(8192);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const head = buf.subarray(0, bytesRead).toString('utf8');
      if (filePath.endsWith('.json')) {
        const parsed = readJsonSafe(filePath);
        const rawCwd = parsed?.cwd || parsed?.workspaceRoot || parsed?.workspace || parsed?.projectRoot;
        if (rawCwd) {
          const matched = matchesCanonPath(uriToNormalizedPath(rawCwd), canon);
          this._transcriptMeta.set(filePath, {
            matchesWorkspace: matched,
            sessionId: parsed?.sessionId || parsed?.id || path.basename(filePath, '.json'),
          });
          return matched;
        }
      } else {
        for (const line of head.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            const rec = JSON.parse(line);
            const rawCwd = rec.cwd || rec.workspaceRoot || rec.workspace || rec.payload?.cwd;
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
      }
    } catch {
      return false;
    }
    return false;
  }

  _pollTranscripts(workspaceRoot) {
    const roots = resolveWindsurfTranscriptRoots(workspaceRoot);
    if (roots.length === 0) return [];
    const canon = resolveCanonicalProjectRoot(workspaceRoot);
    const files = collectTranscriptFiles(roots);
    const events = [];

    for (const file of files) {
      if (file.endsWith('.pb')) continue;
      if (!this._transcriptMatchesWorkspace(file, canon)) continue;
      const meta = this._transcriptMeta.get(file) || {
        sessionId: path.basename(file, path.extname(file)),
      };

      if (file.endsWith('.json')) {
        const parsed = readJsonSafe(file);
        const entries = Array.isArray(parsed?.messages)
          ? parsed.messages
          : Array.isArray(parsed?.events)
            ? parsed.events
            : [];
        const prevCount = this._jsonMessageCounts.get(file) || 0;
        const startIdx = entries.length < prevCount ? 0 : prevCount;
        this._jsonMessageCounts.set(file, entries.length);
        for (let i = startIdx; i < entries.length; i += 1) {
          const ev = this._mapTranscriptRecord(entries[i], workspaceRoot, meta.sessionId);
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
        const ev = this._mapTranscriptRecord(rec, workspaceRoot, meta.sessionId);
        if (ev) events.push(ev);
      }
    }
    return events;
  }

  _mapTranscriptRecord(rec, workspaceRoot, fallbackSessionId) {
    if (!rec || typeof rec !== 'object') return null;
    const ts = rec.timestamp && !Number.isNaN(Date.parse(rec.timestamp))
      ? rec.timestamp
      : new Date().toISOString();
    const sessionId = rec.sessionId || fallbackSessionId;
    const role = rec.eventType || rec.role || rec.type;

    if (role === 'session.start' || role === 'session_start') {
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: 'session.start',
        timestamp: ts,
        payload: {
          cwd: rec.cwd || workspaceRoot,
          modelName: rec.modelName || rec.model || null,
        },
      });
    }

    if (role === 'user' || role === 'prompt.submitted' || role === 'user_message') {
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

    if (role === 'tool_call' || role === 'tool.before' || role === 'tool_use') {
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: 'tool.before',
        timestamp: ts,
        payload: {
          toolName: rec.toolName || rec.tool || rec.name || 'cascade_tool',
          targetFiles: Array.isArray(rec.targetFiles)
            ? rec.targetFiles
            : typeof rec.filePath === 'string'
              ? [rec.filePath]
              : [],
          command: typeof rec.command === 'string' ? rec.command : null,
        },
      });
    }

    if (role === 'tool_result' || role === 'tool.after') {
      const rawOut = typeof rec.summary === 'string'
        ? rec.summary
        : typeof rec.output === 'string'
          ? rec.output
          : '';
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: 'tool.after',
        timestamp: ts,
        payload: {
          toolName: rec.toolName || rec.tool || 'cascade_tool',
          targetFiles: Array.isArray(rec.targetFiles) ? rec.targetFiles : [],
          exitCode: typeof rec.exitCode === 'number' ? rec.exitCode : 0,
          summary: scrubText(rawOut).slice(0, 200),
        },
      });
    }

    if (role === 'file_edit' || role === 'file.edited') {
      const targetFiles = Array.isArray(rec.targetFiles)
        ? rec.targetFiles
        : typeof rec.filePath === 'string'
          ? [rec.filePath]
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
          diffChurnLines: Number(rec.diffChurnLines) || 0,
          changeKind: rec.changeKind || 'modify',
          isCodeFile: base ? CODE_FILE_EXT_RE.test(base) || CODE_MANIFEST_NAME_RE.test(base) : true,
        },
      });
    }

    if (role === 'stop' || role === 'session.idle' || role === 'session.end') {
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: role === 'session.end' ? 'session.end' : 'session.idle',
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

    const watchRoots = [...resolveWindsurfTranscriptRoots(targetDir)];
    const wsDir = path.join(targetDir, WINDSURF_DIR_NAME);
    if (fs.existsSync(wsDir) && !watchRoots.includes(wsDir)) {
      watchRoots.push(wsDir);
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

export { WindsurfIDEAdapter as WindsurfIDE };
