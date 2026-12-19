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
  CODE_FILE_EXT_RE,
  CODE_MANIFEST_NAME_RE,
} from '../lib/constants.mjs';
import { scrubText } from '../lib/secret-scrub.mjs';
import {
  resolveCanonicalProjectRoot,
  normalizeCanonicalPath,
  readJsonSafe,
} from '../lib/fs-git.mjs';

const DEV_COACH_SKILL_PREFIXES = ['dc-', '00-', '01-', '02-', '03-', '04-', '05-', '06-', '07-', '08-'];

export const OPENCODE_ADAPTER_DESCRIPTOR = Object.freeze({
  id: 'opencodecli',
  displayName: 'OpenCodeCLI',
  module: './opencodecli.mjs',
  ruleTargets: ['opencode.json', 'opencode.jsonc', 'AGENTS.md'],
  markerDirs: ['.opencode', '.agents/skills'],
  skillDirs: ['.agents/skills', '.opencode/skills'],
  transcriptGlobs: [
    '~/.local/share/opencode/storage/**/*.json',
    '~/.local/share/opencode/sessions/*.jsonl',
    '~/.opencode/sessions/*.jsonl',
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

export function scanSkillsDirectory(workspaceRoot, relDir = '.agents/skills') {
  const targetDir = path.resolve(workspaceRoot || process.cwd());
  const absDir = path.join(targetDir, ...relDir.split('/'));
  if (!fs.existsSync(absDir)) {
    return { exists: false, root: relDir, skills: [] };
  }
  const skills = [];
  let entries = [];
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return { exists: true, root: relDir, skills: [] };
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      const skillMd = path.join(full, 'SKILL.md');
      if (fs.existsSync(skillMd)) {
        skills.push({
          name: entry.name,
          path: `${relDir}/${entry.name}/SKILL.md`,
          isDevCoachBuiltin: DEV_COACH_SKILL_PREFIXES.some((p) => entry.name.startsWith(p)),
        });
      }
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      skills.push({
        name: entry.name.replace(/\.md$/i, ''),
        path: `${relDir}/${entry.name}`,
        isDevCoachBuiltin: DEV_COACH_SKILL_PREFIXES.some((p) => entry.name.startsWith(p)),
      });
    }
  }
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return { exists: true, root: relDir, skills };
}

function resolveOpenCodeSessionRoots(workspaceRoot) {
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
    addIfExists(path.join(ws, '.opencode', 'sessions'));
    addIfExists(path.join(ws, '.opencode', 'logs'));
    addIfExists(path.join(ws, '.opencode', 'storage'));
  }

  const override = process.env.DEV_COACH_AGENT_HOME;
  if (typeof override === 'string' && override.trim()) {
    const agentHome = path.resolve(override.trim());
    const scopedCandidates = [
      path.join(agentHome, '.local', 'share', 'opencode', 'storage'),
      path.join(agentHome, '.local', 'share', 'opencode', 'sessions'),
      path.join(agentHome, '.local', 'share', 'opencode'),
      path.join(agentHome, 'opencode', 'storage'),
      path.join(agentHome, 'opencode', 'sessions'),
      path.join(agentHome, 'opencode', 'logs'),
      path.join(agentHome, 'opencode'),
      path.join(agentHome, '.opencode', 'storage'),
      path.join(agentHome, '.opencode', 'sessions'),
      path.join(agentHome, '.opencode'),
      path.join(agentHome, 'storage'),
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
  const xdgData = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  addIfExists(path.join(xdgData, 'opencode', 'storage'));
  addIfExists(path.join(xdgData, 'opencode', 'sessions'));
  addIfExists(path.join(home, '.opencode', 'sessions'));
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

export class OpenCodeCLIAdapter extends BaseAgentAdapter {
  constructor(options = {}) {
    super({
      id: 'opencodecli',
      displayName: 'OpenCodeCLI',
      capabilities: {
        nativeHooks: false,
        logTail: false,
        usageMetrics: false,
        preToolIntercept: false,
      },
    });
    this.descriptor = options.descriptor || OPENCODE_ADAPTER_DESCRIPTOR;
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

    const hasOpencodeJson = fs.existsSync(path.join(targetDir, 'opencode.json'));
    const hasOpencodeJsonc = fs.existsSync(path.join(targetDir, 'opencode.jsonc'));
    const hasOpencodeDir = fs.existsSync(path.join(targetDir, '.opencode'));
    if (hasOpencodeJson) evidence.push('opencode.json');
    if (hasOpencodeJsonc) evidence.push('opencode.jsonc');
    if (hasOpencodeDir) evidence.push('.opencode');

    const agentsSkillsInfo = scanSkillsDirectory(targetDir, '.agents/skills');
    const opencodeSkillsInfo = scanSkillsDirectory(targetDir, '.opencode/skills');
    const allSkills = [...agentsSkillsInfo.skills, ...opencodeSkillsInfo.skills];
    if (agentsSkillsInfo.exists) {
      evidence.push('.agents/skills');
    }
    if (opencodeSkillsInfo.exists) {
      evidence.push('.opencode/skills');
    }
    const hasCustomAgentSkills = agentsSkillsInfo.skills.some((s) => !s.isDevCoachBuiltin);

    const cfg = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'));
    const configuredInProject = Array.isArray(cfg?.adapters) && cfg.adapters.includes(this.id);
    if (configuredInProject) evidence.push(`config.json:${this.id}`);

    const roots = resolveOpenCodeSessionRoots(targetDir);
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
      hasOpencodeJson ||
      hasOpencodeJsonc ||
      hasOpencodeDir ||
      configuredInProject ||
      hasMatchingLogs ||
      hasCustomAgentSkills;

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
      skills: allSkills,
    };
  }

  _sessionMatchesWorkspace(filePath, canon) {
    const cached = this._transcriptMeta.get(filePath);
    if (cached && cached.matchesWorkspace !== null) {
      return cached.matchesWorkspace;
    }

    if (filePath.endsWith('.json')) {
      const parsed = readJsonSafe(filePath);
      const rawCwd =
        parsed?.directory ||
        parsed?.cwd ||
        parsed?.workspaceRoot ||
        parsed?.workspace ||
        parsed?.path?.cwd;
      if (rawCwd) {
        const matched = matchesCanonPath(uriToNormalizedPath(rawCwd), canon);
        this._transcriptMeta.set(filePath, {
          matchesWorkspace: matched,
          sessionId: parsed?.id || parsed?.sessionId || path.basename(filePath, '.json'),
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
            rec.directory ||
            rec.cwd ||
            rec.workspaceRoot ||
            rec.workspace ||
            rec.path?.cwd ||
            rec.payload?.cwd;
          if (rawCwd) {
            const matched = matchesCanonPath(uriToNormalizedPath(rawCwd), canon);
            this._transcriptMeta.set(filePath, {
              matchesWorkspace: matched,
              sessionId: rec.sessionId || rec.sessionID || rec.id || path.basename(filePath, '.jsonl'),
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
    const roots = resolveOpenCodeSessionRoots(workspaceRoot);
    if (roots.length === 0) return [];
    const canon = resolveCanonicalProjectRoot(workspaceRoot);
    const files = collectSessionFiles(roots);
    const events = [];

    for (const file of files) {
      if (!this._sessionMatchesWorkspace(file, canon)) continue;
      const meta = this._transcriptMeta.get(file) || {
        sessionId: path.basename(file, path.extname(file)),
      };

      if (file.endsWith('.json')) {
        const parsed = readJsonSafe(file, { allowArray: true });
        const entries = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.messages)
            ? parsed.messages
            : Array.isArray(parsed?.events)
              ? parsed.events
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
    const rawTs = rec.timestamp || rec.time?.created;
    const ts = rawTs && !Number.isNaN(Date.parse(rawTs))
      ? new Date(rawTs).toISOString()
      : typeof rawTs === 'number' && Number.isFinite(rawTs)
        ? new Date(rawTs).toISOString()
        : new Date().toISOString();
    const sessionId = rec.sessionId || rec.sessionID || fallbackSessionId;
    const kind = rec.eventType || rec.type || rec.role;

    if (kind === 'session.start' || kind === 'session_start' || kind === 'session.created') {
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: 'session.start',
        timestamp: ts,
        payload: {
          cwd: rec.directory || rec.cwd || workspaceRoot,
          modelName: rec.modelID || rec.model || null,
        },
      });
    }

    if (kind === 'user' || kind === 'prompt.submitted' || kind === 'user.prompt') {
      const text = typeof rec.text === 'string'
        ? rec.text
        : typeof rec.prompt === 'string'
          ? rec.prompt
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

    if (kind === 'tool_call' || kind === 'tool.before' || kind === 'tool.execute.before') {
      const args = rec.args && typeof rec.args === 'object' ? rec.args : rec.input || {};
      const targetFiles = [];
      for (const k of ['filePath', 'file_path', 'path']) {
        if (typeof args[k] === 'string' && args[k].trim()) targetFiles.push(args[k].trim());
      }
      if (Array.isArray(rec.targetFiles)) {
        for (const f of rec.targetFiles) {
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
          toolName: rec.toolName || rec.tool || 'opencode_tool',
          targetFiles,
          command: typeof args.command === 'string' ? args.command : typeof rec.command === 'string' ? rec.command : null,
        },
      });
    }

    if (kind === 'tool_result' || kind === 'tool.after' || kind === 'tool.execute.after') {
      const rawOut = typeof rec.output === 'string'
        ? rec.output
        : typeof rec.summary === 'string'
          ? rec.summary
          : '';
      return createAdapterEvent({
        workspaceRoot,
        agentType: this.id,
        sessionId,
        sourceTier: 'transcript_poll',
        eventType: 'tool.after',
        timestamp: ts,
        payload: {
          toolName: rec.toolName || rec.tool || 'opencode_tool',
          targetFiles: Array.isArray(rec.targetFiles) ? rec.targetFiles : [],
          exitCode: typeof rec.exitCode === 'number' ? rec.exitCode : 0,
          summary: scrubText(rawOut).slice(0, 200),
        },
      });
    }

    if (kind === 'file.edited' || kind === 'file_edit') {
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

    if (kind === 'session.idle' || kind === 'session.end' || kind === 'stop') {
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

    const watchRoots = [...resolveOpenCodeSessionRoots(targetDir)];
    const opencodeDir = path.join(targetDir, '.opencode');
    if (fs.existsSync(opencodeDir) && !watchRoots.includes(opencodeDir)) {
      watchRoots.push(opencodeDir);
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

export { OpenCodeCLIAdapter as OpenCodeCLI };
