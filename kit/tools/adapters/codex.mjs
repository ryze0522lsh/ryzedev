import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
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
import {
  collectTomlStatements,
  parseTomlHeader,
  splitTomlKeyValue,
} from '../lib/toml.mjs';

const CODEX_NOTIFY_LINE = 'notify = ["node", ".dev-coach/scripts/steward.mjs", "emit", "--agent", "codex"]';

function buildCodexNotifyLine({ engineMode = 'full', engineRoot = null } = {}) {
  if (engineMode === 'global' && engineRoot) {
    const scriptPath = `${String(path.resolve(engineRoot)).replace(/\\/g, '/')}/kit/tools/steward.mjs`;
    return `notify = ["node", "${scriptPath}", "emit", "--agent", "codex"]`;
  }
  return CODEX_NOTIFY_LINE;
}

function resolveCodexPaths() {
  let codexHome;
  if (typeof process.env.CODEX_HOME === 'string' && process.env.CODEX_HOME.trim()) {
    codexHome = path.resolve(process.env.CODEX_HOME.trim());
  } else if (
    typeof process.env.DEV_COACH_AGENT_HOME === 'string' &&
    process.env.DEV_COACH_AGENT_HOME.trim()
  ) {
    const agentHome = path.resolve(process.env.DEV_COACH_AGENT_HOME.trim());
    const directHasCodex =
      fs.existsSync(path.join(agentHome, 'sessions')) ||
      fs.existsSync(path.join(agentHome, 'config.toml'));
    codexHome = directHasCodex ? agentHome : path.join(agentHome, '.codex');
  } else {
    codexHome = path.join(os.homedir(), '.codex');
  }
  return {
    codexHome,
    sessionsDir: path.join(codexHome, 'sessions'),
    userConfigPath: path.join(codexHome, 'config.toml'),
  };
}

function inspectCodexTomlNotify(tomlPath) {
  if (!tomlPath || !fs.existsSync(tomlPath)) {
    return { exists: false, hasNotify: false, notifyPointsToSteward: false, notifyVal: null };
  }
  try {
    const raw = fs.readFileSync(tomlPath, 'utf8');
    const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
    let section = '';
    for (const stmt of collectTomlStatements(lines)) {
      const header = parseTomlHeader(stmt.text);
      if (header) {
        section = header.name;
        continue;
      }
      if (section !== '') continue;
      const kv = splitTomlKeyValue(stmt.text);
      if (kv && kv.key === 'notify') {
        const pointsToSteward =
          kv.val.includes('steward.mjs') && kv.val.includes('codex');
        return {
          exists: true,
          hasNotify: true,
          notifyPointsToSteward: pointsToSteward,
          notifyVal: kv.val,
        };
      }
    }
    return { exists: true, hasNotify: false, notifyPointsToSteward: false, notifyVal: null };
  } catch {
    return { exists: false, hasNotify: false, notifyPointsToSteward: false, notifyVal: null };
  }
}

export function configureCodexNotifyHook(
  workspaceRoot,
  { dryRun = false, engineMode = 'full', engineRoot = null } = {}
) {
  const targetDir = path.resolve(workspaceRoot || process.cwd());
  const configPath = path.join(targetDir, '.codex', 'config.toml');
  const info = inspectCodexTomlNotify(configPath);
  if (info.notifyPointsToSteward) {
    return { updated: false, alreadyConfigured: true, configPath };
  }
  if (info.hasNotify) {
    return {
      updated: false,
      alreadyConfigured: false,
      skippedExistingNotify: true,
      configPath,
    };
  }
  if (dryRun) {
    return { updated: true, dryRun: true, configPath };
  }

  const notifyLine = buildCodexNotifyLine({ engineMode, engineRoot });
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(configPath, `${notifyLine}\n`, 'utf8');
    return { updated: true, created: true, configPath };
  }

  const raw = fs.readFileSync(configPath, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  let insertAt = lines.length;
  for (const stmt of collectTomlStatements(lines)) {
    const header = parseTomlHeader(stmt.text);
    if (header) {
      insertAt = stmt.startIndex;
      break;
    }
  }
  const toInsert = insertAt > 0 && lines[insertAt - 1].trim() !== ''
    ? [notifyLine, '']
    : [notifyLine];
  lines.splice(insertAt, 0, ...toInsert);
  const next = lines.join(eol).replace(/\n*$/, eol);
  fs.writeFileSync(configPath, next, 'utf8');
  return { updated: true, created: false, configPath };
}

function collectJsonlFiles(dirAbs, out = [], limit = 200) {
  if (!dirAbs || !fs.existsSync(dirAbs) || out.length >= limit) return out;
  let entries;
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= limit) break;
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      collectJsonlFiles(full, out, limit);
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      out.push(full);
    }
  }
  return out;
}

function isMatchingWorkspaceCwd(rawCwd, canon) {
  if (!rawCwd || typeof rawCwd !== 'string') return false;
  const norm = normalizeCanonicalPath(rawCwd);
  return (
    norm === canon.worktreeRoot ||
    norm === canon.canonicalPath ||
    norm.startsWith(`${canon.worktreeRoot}/`) ||
    norm.startsWith(`${canon.canonicalPath}/`)
  );
}

function readNewJsonlLines(filePath, offsetMap) {
  let st;
  try {
    st = fs.statSync(filePath);
  } catch {
    return [];
  }
  let offset = offsetMap.get(filePath) || 0;
  if (st.size < offset) {
    offset = 0;
  }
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
  if (lastNl === -1) {
    return [];
  }
  const consumed = lastNl + 1;
  offsetMap.set(filePath, offset + consumed);
  const text = slice.subarray(0, consumed).toString('utf8');
  return text.split(/\r?\n/).filter((line) => line.trim().length > 0);
}

export class CodexAdapter extends BaseAgentAdapter {
  constructor(options = {}) {
    super({
      id: 'codex',
      displayName: 'Codex CLI',
      capabilities: {
        nativeHooks: false,
        logTail: false,
        usageMetrics: false,
        preToolIntercept: false,
      },
    });
    this._pollIntervalMs = options.pollIntervalMs || 1500;
    this._fileOffsets = new Map();
    this._sessionMeta = new Map();
    this._probeState = createProbeStateCache();
    this._hasObservedUsage = false;
  }

  async ensureNotifyHook(workspaceRoot, options = {}) {
    return configureCodexNotifyHook(workspaceRoot, options);
  }

  async getCapabilities(workspaceRoot) {
    await this.detect(workspaceRoot);
    return { ...this.capabilities };
  }

  async detect(workspaceRoot) {
    const targetDir = path.resolve(workspaceRoot || process.cwd());
    const canon = resolveCanonicalProjectRoot(targetDir);
    const { sessionsDir, userConfigPath } = resolveCodexPaths();
    const evidence = [];

    const wsCodexDir = path.join(targetDir, '.codex');
    const wsConfigPath = path.join(wsCodexDir, 'config.toml');
    if (fs.existsSync(wsCodexDir)) evidence.push('.codex');

    const wsNotify = inspectCodexTomlNotify(wsConfigPath);
    const userNotify = inspectCodexTomlNotify(userConfigPath);
    const hookConfigured = wsNotify.notifyPointsToSteward || userNotify.notifyPointsToSteward;
    if (hookConfigured) evidence.push('notify-hook');

    const cfg = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'));
    const configuredInProject = Array.isArray(cfg?.adapters) && cfg.adapters.includes('codex');
    if (configuredInProject) evidence.push('config.json:codex');

    const hasSessionsDir = fs.existsSync(sessionsDir);
    let hasMatchingSessions = false;
    if (hasSessionsDir) {
      const files = collectJsonlFiles(sessionsDir, [], 50);
      for (const file of files) {
        if (this._fileMatchesWorkspace(file, canon)) {
          hasMatchingSessions = true;
          evidence.push(`session:${path.basename(file)}`);
          break;
        }
      }
      if (!hasMatchingSessions && files.length > 0) {
        evidence.push('sessions-dir');
      }
    }

    const detected =
      fs.existsSync(wsCodexDir) ||
      hookConfigured ||
      configuredInProject ||
      hasMatchingSessions;

    let activeTier = 'git_fs_probe';
    if (hookConfigured) {
      activeTier = 'native_hook';
    } else if (hasMatchingSessions || (detected && hasSessionsDir)) {
      activeTier = 'session_log_tail';
    }

    this.capabilities = {
      nativeHooks: hookConfigured,
      logTail: hasSessionsDir || hasMatchingSessions,
      usageMetrics: this._hasObservedUsage,
      preToolIntercept: false,
    };

    return {
      detected,
      activeTier,
      evidence,
      hookConfigured,
    };
  }

  _fileMatchesWorkspace(filePath, canon) {
    const cached = this._sessionMeta.get(filePath);
    if (cached && cached.matchesWorkspace !== null) {
      return cached.matchesWorkspace;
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
          const cwd = rec.cwd || rec.payload?.cwd || rec.meta?.cwd || rec.session?.cwd;
          const sid = rec.payload?.id || rec.sessionId || rec.session?.id || path.basename(filePath, '.jsonl');
          if (cwd) {
            const matched = isMatchingWorkspaceCwd(cwd, canon);
            this._sessionMeta.set(filePath, {
              matchesWorkspace: matched,
              sessionId: sid,
              cwd,
            });
            return matched;
          }
        } catch {
          // ignore unparseable header line
        }
      }
    } catch {
      return false;
    }
    return false;
  }

  _tailSessions(workspaceRoot) {
    const { sessionsDir } = resolveCodexPaths();
    if (!fs.existsSync(sessionsDir)) return [];
    const canon = resolveCanonicalProjectRoot(workspaceRoot);
    const files = collectJsonlFiles(sessionsDir);
    const events = [];

    for (const file of files) {
      if (!this._fileMatchesWorkspace(file, canon)) continue;
      const meta = this._sessionMeta.get(file) || { sessionId: path.basename(file, '.jsonl') };
      const lines = readNewJsonlLines(file, this._fileOffsets);
      for (const line of lines) {
        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          continue;
        }
        const mapped = this._mapRolloutRecord(rec, workspaceRoot, meta.sessionId);
        events.push(...mapped);
      }
    }
    return events;
  }

  _mapRolloutRecord(rec, workspaceRoot, sessionId) {
    const out = [];
    const ts = rec.timestamp && !Number.isNaN(Date.parse(rec.timestamp))
      ? rec.timestamp
      : new Date().toISOString();
    const recType = rec.type;
    const payload = rec.payload && typeof rec.payload === 'object' ? rec.payload : rec;

    if (recType === 'session_meta' || recType === 'session.start') {
      out.push(
        createAdapterEvent({
          workspaceRoot,
          agentType: this.id,
          sessionId: payload.id || sessionId,
          sourceTier: 'session_log_tail',
          eventType: 'session.start',
          timestamp: ts,
          payload: {
            cwd: payload.cwd || workspaceRoot,
            branch: payload.git?.branch || null,
            modelName: payload.model || null,
          },
        })
      );
      return out;
    }

    const msgType = recType === 'event_msg' ? payload.type : recType;

    if (msgType === 'user_message' || (recType === 'response_item' && payload.role === 'user')) {
      const rawText =
        typeof payload.message === 'string'
          ? payload.message
          : typeof payload.text === 'string'
            ? payload.text
            : Array.isArray(payload.content)
              ? payload.content.map((c) => c?.text || '').join(' ')
              : '';
      out.push(
        createAdapterEvent({
          workspaceRoot,
          agentType: this.id,
          sessionId,
          sourceTier: 'session_log_tail',
          eventType: 'prompt.submitted',
          timestamp: ts,
          payload: {
            promptDigest: scrubText(rawText).slice(0, 160),
            charCount: rawText.length,
          },
        })
      );
      return out;
    }

    if (msgType === 'token_count' || rec.usage || payload.info?.total_token_usage) {
      const u =
        payload.info?.total_token_usage ||
        payload.info?.last_token_usage ||
        rec.usage ||
        payload.usage ||
        {};
      const inputTokens = Number(u.input_tokens ?? u.inputTokens ?? 0) || 0;
      const outputTokens = Number(u.output_tokens ?? u.outputTokens ?? 0) || 0;
      const totalTokens = Number(u.total_tokens ?? u.totalTokens ?? inputTokens + outputTokens) || 0;
      const contextWindowTokens =
        Number(payload.info?.model_context_window ?? u.contextWindowTokens ?? 0) || null;
      this._hasObservedUsage = true;
      this.capabilities.usageMetrics = true;
      out.push(
        createAdapterEvent({
          workspaceRoot,
          agentType: this.id,
          sessionId,
          sourceTier: 'session_log_tail',
          eventType: 'model.usage',
          timestamp: ts,
          payload: {
            confidence: 'metered',
            inputTokens,
            outputTokens,
            contextWindowTokens,
            saturationRatio:
              contextWindowTokens && contextWindowTokens > 0
                ? Number((totalTokens / contextWindowTokens).toFixed(4))
                : null,
          },
        })
      );
      return out;
    }

    if (
      recType === 'response_item' &&
      (payload.type === 'function_call' || payload.type === 'custom_tool_call')
    ) {
      const toolName = payload.name || 'unknown_tool';
      let args = {};
      if (typeof payload.arguments === 'string') {
        try {
          args = JSON.parse(payload.arguments);
        } catch {
          args = { raw: payload.arguments };
        }
      } else if (payload.arguments && typeof payload.arguments === 'object') {
        args = payload.arguments;
      }
      const targetFiles = [];
      if (typeof args.path === 'string') targetFiles.push(args.path);
      if (typeof args.file_path === 'string') targetFiles.push(args.file_path);
      out.push(
        createAdapterEvent({
          workspaceRoot,
          agentType: this.id,
          sessionId,
          sourceTier: 'session_log_tail',
          eventType: 'tool.before',
          timestamp: ts,
          payload: {
            toolName,
            targetFiles,
            command: typeof args.cmd === 'string' ? args.cmd : typeof args.command === 'string' ? args.command : null,
          },
        })
      );
      return out;
    }

    if (
      recType === 'response_item' &&
      (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output')
    ) {
      const outputStr = typeof payload.output === 'string' ? payload.output : JSON.stringify(payload.output || '');
      out.push(
        createAdapterEvent({
          workspaceRoot,
          agentType: this.id,
          sessionId,
          sourceTier: 'session_log_tail',
          eventType: 'tool.after',
          timestamp: ts,
          payload: {
            toolName: payload.name || 'tool',
            targetFiles: [],
            exitCode: typeof payload.exit_code === 'number' ? payload.exit_code : 0,
            summary: scrubText(outputStr).slice(0, 200),
          },
        })
      );
      return out;
    }

    if (msgType === 'task_complete' || msgType === 'turn_complete') {
      out.push(
        createAdapterEvent({
          workspaceRoot,
          agentType: this.id,
          sessionId,
          sourceTier: 'session_log_tail',
          eventType: 'session.idle',
          timestamp: ts,
          payload: {
            cwd: workspaceRoot,
          },
        })
      );
    }

    return out;
  }

  async probeFallback(workspaceRoot) {
    const targetDir = path.resolve(workspaceRoot || this._lastWorkspaceRoot || process.cwd());
    const logEvents = this._tailSessions(targetDir);
    const fsEvents = probeGitFsChanges(targetDir, this._probeState, {
      agentType: this.id,
      sourceTier: 'git_fs_probe',
    });
    return [...logEvents, ...fsEvents];
  }

  async startWatch(workspaceRoot, onEvent) {
    await this.stopWatch();
    const targetDir = path.resolve(workspaceRoot || process.cwd());
    await super.startWatch(targetDir, onEvent);
    await this.detect(targetDir);

    // Seed baseline fs state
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

    const { sessionsDir } = resolveCodexPaths();
    if (fs.existsSync(sessionsDir)) {
      let watcher = null;
      try {
        watcher = fs.watch(sessionsDir, { recursive: true }, () => {
          flush().catch(() => {});
        });
      } catch {
        try {
          watcher = fs.watch(sessionsDir, () => {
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
