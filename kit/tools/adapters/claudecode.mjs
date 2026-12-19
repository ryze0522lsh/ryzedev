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
import {
  CLAU_WORD,
  CLAU_RULE_FILE,
  CLAU_LOCAL_RULE_FILE,
  CODE_FILE_EXT_RE,
  CODE_MANIFEST_NAME_RE,
} from '../lib/constants.mjs';
import { scrubText } from '../lib/secret-scrub.mjs';
import {
  resolveCanonicalProjectRoot,
  normalizeCanonicalPath,
  readJsonSafe,
} from '../lib/fs-git.mjs';

export const CLAUDE_HOOK_STAGES = Object.freeze([
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Stop',
]);

const TOOL_MATCHER_STAGES = new Set(['PreToolUse', 'PostToolUse']);
const CLAUDE_DIR_NAME = `.${CLAU_WORD}`;

function resolveClaudeCodePaths() {
  let claudeHome;
  if (typeof process.env.CLAUDE_CONFIG_DIR === 'string' && process.env.CLAUDE_CONFIG_DIR.trim()) {
    claudeHome = path.resolve(process.env.CLAUDE_CONFIG_DIR.trim());
  } else if (
    typeof process.env.DEV_COACH_AGENT_HOME === 'string' &&
    process.env.DEV_COACH_AGENT_HOME.trim()
  ) {
    const agentHome = path.resolve(process.env.DEV_COACH_AGENT_HOME.trim());
    const directHasClaude =
      fs.existsSync(path.join(agentHome, 'projects')) ||
      fs.existsSync(path.join(agentHome, 'settings.json')) ||
      fs.existsSync(path.join(agentHome, 'settings.local.json'));
    claudeHome = directHasClaude ? agentHome : path.join(agentHome, CLAUDE_DIR_NAME);
  } else {
    claudeHome = path.join(os.homedir(), CLAUDE_DIR_NAME);
  }
  return {
    claudeHome,
    projectsDir: path.join(claudeHome, 'projects'),
    userSettingsPath: path.join(claudeHome, 'settings.json'),
    userLocalSettingsPath: path.join(claudeHome, 'settings.local.json'),
  };
}

function buildStageHookCommand(stage, { engineMode = 'full', engineRoot = null } = {}) {
  const scriptRef =
    engineMode === 'global' && engineRoot
      ? `"${String(path.resolve(engineRoot)).replace(/\\/g, '/')}/kit/tools/steward.mjs"`
      : '.dev-coach/scripts/steward.mjs';
  return `node ${scriptRef} hook --agent claudecode --event ${stage}`;
}

function entryHasStewardHook(entry, stage) {
  if (!entry || typeof entry !== 'object') return false;
  if (typeof entry.command === 'string' && entry.command.includes('steward.mjs')) {
    return !stage || entry.command.includes(stage);
  }
  if (Array.isArray(entry.hooks)) {
    return entry.hooks.some(
      (h) => h && typeof h.command === 'string' && h.command.includes('steward.mjs') && (!stage || h.command.includes(stage))
    );
  }
  return false;
}

function inspectSettingsFile(settingsPath) {
  if (!settingsPath || !fs.existsSync(settingsPath)) {
    return { exists: false, configuredStages: [], allConfigured: false };
  }
  const parsed = readJsonSafe(settingsPath);
  if (!parsed || typeof parsed.hooks !== 'object' || !parsed.hooks) {
    return { exists: true, configuredStages: [], allConfigured: false };
  }
  const configuredStages = [];
  for (const stage of CLAUDE_HOOK_STAGES) {
    const arr = parsed.hooks[stage];
    if (Array.isArray(arr) && arr.some((entry) => entryHasStewardHook(entry, stage))) {
      configuredStages.push(stage);
    }
  }
  return {
    exists: true,
    configuredStages,
    allConfigured: configuredStages.length === CLAUDE_HOOK_STAGES.length,
  };
}

export function configureClaudeCodeHooks(
  workspaceRoot,
  { local = true, dryRun = false, engineMode = 'full', engineRoot = null } = {}
) {
  const targetDir = path.resolve(workspaceRoot || process.cwd());
  const fileName = local ? 'settings.local.json' : 'settings.json';
  const settingsPath = path.join(targetDir, CLAUDE_DIR_NAME, fileName);
  const existing = readJsonSafe(settingsPath) || {};
  const next = { ...existing };
  if (!next.hooks || typeof next.hooks !== 'object' || Array.isArray(next.hooks)) {
    next.hooks = {};
  } else {
    next.hooks = { ...next.hooks };
  }

  let addedStages = [];
  for (const stage of CLAUDE_HOOK_STAGES) {
    const curList = Array.isArray(next.hooks[stage]) ? next.hooks[stage].slice() : [];
    const alreadyPresent = curList.some((entry) => entryHasStewardHook(entry, stage));
    if (!alreadyPresent) {
      const hookEntry = {
        ...(TOOL_MATCHER_STAGES.has(stage) ? { matcher: 'Edit|Write|MultiEdit|Bash' } : {}),
        hooks: [
          {
            type: 'command',
            command: buildStageHookCommand(stage, { engineMode, engineRoot }),
          },
        ],
      };
      curList.push(hookEntry);
      next.hooks[stage] = curList;
      addedStages.push(stage);
    }
  }

  if (addedStages.length === 0) {
    return { updated: false, alreadyConfigured: true, settingsPath, addedStages: [] };
  }
  if (dryRun) {
    return { updated: true, dryRun: true, settingsPath, addedStages };
  }

  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return { updated: true, alreadyConfigured: false, settingsPath, addedStages };
}

function encodeProjectDirName(normPath) {
  return String(normPath || '').replace(/[:\\/]/g, '-');
}

function collectProjectJsonlFiles(projectsDir, out = [], limit = 200) {
  if (!projectsDir || !fs.existsSync(projectsDir) || out.length >= limit) return out;
  let entries;
  try {
    entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= limit) break;
    if (entry.isSymbolicLink()) continue;
    const full = path.join(projectsDir, entry.name);
    if (entry.isDirectory()) {
      collectProjectJsonlFiles(full, out, limit);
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
  if (lastNl === -1) return [];
  const consumed = lastNl + 1;
  offsetMap.set(filePath, offset + consumed);
  return slice
    .subarray(0, consumed)
    .toString('utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
}

function inferModelContextWindow(modelName) {
  const m = String(modelName || '').toLowerCase();
  if (!m) return 200000;
  if (m.includes('1m') || m.includes('[1m]')) return 1000000;
  return 200000;
}

export class ClaudeCodeAdapter extends BaseAgentAdapter {
  constructor(options = {}) {
    super({
      id: 'claudecode',
      displayName: 'ClaudeCode',
      capabilities: {
        nativeHooks: false,
        logTail: true,
        usageMetrics: true,
        preToolIntercept: true,
      },
    });
    this._pollIntervalMs = options.pollIntervalMs || 1500;
    this._fileOffsets = new Map();
    this._transcriptMeta = new Map();
    this._probeState = createProbeStateCache();
  }

  async configureHooks(workspaceRoot, options = {}) {
    return configureClaudeCodeHooks(workspaceRoot, options);
  }

  async getCapabilities(workspaceRoot) {
    await this.detect(workspaceRoot);
    return { ...this.capabilities };
  }

  async detect(workspaceRoot) {
    const targetDir = path.resolve(workspaceRoot || process.cwd());
    const canon = resolveCanonicalProjectRoot(targetDir);
    const { projectsDir, userSettingsPath, userLocalSettingsPath } = resolveClaudeCodePaths();
    const evidence = [];

    const wsDir = path.join(targetDir, CLAUDE_DIR_NAME);
    const wsRule = path.join(targetDir, CLAU_RULE_FILE);
    const wsLocalRule = path.join(targetDir, CLAU_LOCAL_RULE_FILE);
    if (fs.existsSync(wsDir)) evidence.push(CLAUDE_DIR_NAME);
    if (fs.existsSync(wsRule)) evidence.push(CLAU_RULE_FILE);
    if (fs.existsSync(wsLocalRule)) evidence.push(CLAU_LOCAL_RULE_FILE);

    const candidateSettings = [
      path.join(wsDir, 'settings.local.json'),
      path.join(wsDir, 'settings.json'),
      userLocalSettingsPath,
      userSettingsPath,
    ];
    let hookConfigured = false;
    let hasPreToolHook = false;
    for (const sp of candidateSettings) {
      const info = inspectSettingsFile(sp);
      if (info.configuredStages.length > 0) {
        hookConfigured = true;
        if (info.configuredStages.includes('PreToolUse')) {
          hasPreToolHook = true;
        }
        evidence.push(`hooks:${path.basename(sp)}(${info.configuredStages.join(',')})`);
      }
    }

    const cfg = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'));
    const configuredInProject = Array.isArray(cfg?.adapters) && cfg.adapters.includes('claudecode');
    if (configuredInProject) evidence.push('config.json:claudecode');

    const hasProjectsDir = fs.existsSync(projectsDir);
    let hasMatchingTranscripts = false;
    if (hasProjectsDir) {
      const files = collectProjectJsonlFiles(projectsDir, [], 60);
      for (const file of files) {
        if (this._transcriptMatchesWorkspace(file, canon)) {
          hasMatchingTranscripts = true;
          evidence.push(`transcript:${path.basename(file)}`);
          break;
        }
      }
    }

    const detected =
      fs.existsSync(wsDir) ||
      fs.existsSync(wsRule) ||
      fs.existsSync(wsLocalRule) ||
      hookConfigured ||
      configuredInProject ||
      hasMatchingTranscripts;

    let activeTier = 'git_fs_probe';
    if (hookConfigured) {
      activeTier = 'native_hook';
    } else if (hasMatchingTranscripts || (detected && hasProjectsDir)) {
      activeTier = 'transcript_poll';
    }

    this.capabilities = {
      nativeHooks: hookConfigured,
      logTail: hasProjectsDir || hasMatchingTranscripts,
      usageMetrics: true,
      preToolIntercept: hasPreToolHook,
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

    // Check head lines for explicit cwd first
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
          const cwd = rec.cwd || rec.workspaceRoot || rec.payload?.cwd;
          const sid = rec.sessionId || path.basename(filePath, '.jsonl');
          if (cwd) {
            const matched = isMatchingWorkspaceCwd(cwd, canon);
            this._transcriptMeta.set(filePath, {
              matchesWorkspace: matched,
              sessionId: sid,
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

    // Fallback: encoded directory name match under projects/
    const parentName = path.basename(path.dirname(filePath)).toLowerCase();
    const encodedWorktree = encodeProjectDirName(canon.worktreeRoot).toLowerCase();
    const encodedRepo = encodeProjectDirName(canon.canonicalPath).toLowerCase();
    const dirMatched =
      (encodedWorktree && parentName === encodedWorktree) ||
      (encodedRepo && parentName === encodedRepo);
    this._transcriptMeta.set(filePath, {
      matchesWorkspace: dirMatched,
      sessionId: path.basename(filePath, '.jsonl'),
    });
    return dirMatched;
  }

  _pollTranscripts(workspaceRoot) {
    const { projectsDir } = resolveClaudeCodePaths();
    if (!fs.existsSync(projectsDir)) return [];
    const canon = resolveCanonicalProjectRoot(workspaceRoot);
    const files = collectProjectJsonlFiles(projectsDir);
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
        events.push(...this._mapTranscriptRecord(rec, workspaceRoot, meta.sessionId));
      }
    }
    return events;
  }

  _mapTranscriptRecord(rec, workspaceRoot, fallbackSessionId) {
    const out = [];
    const ts = rec.timestamp && !Number.isNaN(Date.parse(rec.timestamp))
      ? rec.timestamp
      : new Date().toISOString();
    const sessionId = rec.sessionId || fallbackSessionId;
    const msg = rec.message && typeof rec.message === 'object' ? rec.message : {};

    if (rec.type === 'user' || msg.role === 'user') {
      const content = msg.content ?? rec.content;
      if (Array.isArray(content)) {
        let hasText = false;
        const textParts = [];
        for (const block of content) {
          if (block?.type === 'tool_result') {
            const rawOut = typeof block.content === 'string'
              ? block.content
              : JSON.stringify(block.content || '');
            out.push(
              createAdapterEvent({
                workspaceRoot,
                agentType: this.id,
                sessionId,
                sourceTier: 'transcript_poll',
                eventType: 'tool.after',
                timestamp: ts,
                payload: {
                  toolName: block.tool_name || 'tool',
                  targetFiles: [],
                  exitCode: block.is_error ? 1 : 0,
                  summary: scrubText(rawOut).slice(0, 200),
                },
              })
            );
          } else if (block?.type === 'text' && typeof block.text === 'string') {
            hasText = true;
            textParts.push(block.text);
          }
        }
        if (hasText) {
          const joined = textParts.join(' ');
          out.push(
            createAdapterEvent({
              workspaceRoot,
              agentType: this.id,
              sessionId,
              sourceTier: 'transcript_poll',
              eventType: 'prompt.submitted',
              timestamp: ts,
              payload: {
                promptDigest: scrubText(joined).slice(0, 160),
                charCount: joined.length,
              },
            })
          );
        }
      } else if (typeof content === 'string' && content.trim()) {
        out.push(
          createAdapterEvent({
            workspaceRoot,
            agentType: this.id,
            sessionId,
            sourceTier: 'transcript_poll',
            eventType: 'prompt.submitted',
            timestamp: ts,
            payload: {
              promptDigest: scrubText(content).slice(0, 160),
              charCount: content.length,
            },
          })
        );
      }
    }

    if (rec.type === 'assistant' || msg.role === 'assistant') {
      const content = Array.isArray(msg.content) ? msg.content : [];
      for (const block of content) {
        if (block?.type !== 'tool_use') continue;
        const toolName = block.name || 'tool';
        const input = block.input && typeof block.input === 'object' ? block.input : {};
        const targetFiles = [];
        for (const k of ['file_path', 'path', 'target_file']) {
          if (typeof input[k] === 'string' && input[k].trim()) {
            targetFiles.push(input[k].trim());
          }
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
              toolName,
              targetFiles,
              command: typeof input.command === 'string' ? input.command : null,
            },
          })
        );
        if (['Edit', 'Write', 'MultiEdit'].includes(toolName) && targetFiles.length > 0) {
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
                changeKind: toolName === 'Write' ? 'create' : 'modify',
                isCodeFile: CODE_FILE_EXT_RE.test(base) || CODE_MANIFEST_NAME_RE.test(base),
              },
            })
          );
        }
      }

      const usage = msg.usage || rec.usage;
      if (usage && typeof usage === 'object') {
        const inputTokens =
          (Number(usage.input_tokens ?? usage.inputTokens ?? 0) || 0) +
          (Number(usage.cache_creation_input_tokens ?? 0) || 0) +
          (Number(usage.cache_read_input_tokens ?? 0) || 0);
        const outputTokens = Number(usage.output_tokens ?? usage.outputTokens ?? 0) || 0;
        const contextWindowTokens =
          Number(usage.contextWindowTokens ?? rec.contextWindowTokens ?? 0) ||
          inferModelContextWindow(msg.model || rec.model);
        const totalTokens = inputTokens + outputTokens;
        out.push(
          createAdapterEvent({
            workspaceRoot,
            agentType: this.id,
            sessionId,
            sourceTier: 'transcript_poll',
            eventType: 'model.usage',
            timestamp: ts,
            payload: {
              confidence: 'metered',
              inputTokens,
              outputTokens,
              contextWindowTokens,
              saturationRatio:
                contextWindowTokens > 0
                  ? Number((totalTokens / contextWindowTokens).toFixed(4))
                  : null,
            },
          })
        );
      }

      if (msg.stop_reason === 'end_turn') {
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
              modelName: msg.model || null,
            },
          })
        );
      }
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

    const { projectsDir } = resolveClaudeCodePaths();
    if (fs.existsSync(projectsDir)) {
      let watcher = null;
      try {
        watcher = fs.watch(projectsDir, { recursive: true }, () => {
          flush().catch(() => {});
        });
      } catch {
        try {
          watcher = fs.watch(projectsDir, () => {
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
