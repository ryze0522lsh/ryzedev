import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scrubObject, scrubText } from '../lib/secret-scrub.mjs';
import {
  resolveCanonicalProjectRoot,
  normalizeCanonicalPath,
  readJsonSafe,
} from '../lib/fs-git.mjs';
import { getHostCapabilityProfile } from '../lib/host-render.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const COACH_EVENT_TYPES = Object.freeze([
  'session.start',
  'prompt.submitted',
  'tool.before',
  'tool.after',
  'file.edited',
  'test.result',
  'model.usage',
  'session.idle',
  'session.end',
]);

export const COACH_EVENT_TYPE_SET = new Set(COACH_EVENT_TYPES);

export const SOURCE_TIERS = Object.freeze([
  'native_hook',
  'session_log_tail',
  'transcript_poll',
  'git_fs_probe',
]);

export const SOURCE_TIER_SET = new Set(SOURCE_TIERS);

export function generateEventId(prefix = 'evt') {
  const stamp = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15) + 'Z';
  const rand = crypto.randomBytes(3).toString('hex');
  return `${prefix}_${stamp}_${rand}`;
}

export function createScrubbedEvent(rawEvent) {
  if (!rawEvent || typeof rawEvent !== 'object' || Array.isArray(rawEvent)) {
    throw new Error('CoachEvent 必须为非空对象');
  }
  if (rawEvent.schemaVersion !== 2) {
    throw new Error(`CoachEvent.schemaVersion 必须为 2（实际: ${String(rawEvent.schemaVersion)}）`);
  }
  const requiredStrings = ['eventId', 'timestamp', 'projectId', 'workspaceRoot', 'agentType'];
  for (const field of requiredStrings) {
    if (typeof rawEvent[field] !== 'string' || !rawEvent[field].trim()) {
      throw new Error(`CoachEvent 缺少必填字符串字段: ${field}`);
    }
  }
  if (Number.isNaN(Date.parse(rawEvent.timestamp))) {
    throw new Error(`CoachEvent.timestamp 不是有效的 ISO-8601 时间戳: ${rawEvent.timestamp}`);
  }
  if (!COACH_EVENT_TYPE_SET.has(rawEvent.eventType)) {
    throw new Error(`CoachEvent.eventType 非法: ${String(rawEvent.eventType)}`);
  }
  if (!SOURCE_TIER_SET.has(rawEvent.sourceTier)) {
    throw new Error(`CoachEvent.sourceTier 非法: ${String(rawEvent.sourceTier)}`);
  }

  const normalized = {
    eventId: rawEvent.eventId.trim(),
    schemaVersion: 2,
    timestamp: new Date(rawEvent.timestamp).toISOString(),
    projectId: rawEvent.projectId.trim(),
    workspaceRoot: rawEvent.workspaceRoot,
    worktreePath:
      typeof rawEvent.worktreePath === 'string' && rawEvent.worktreePath.trim()
        ? rawEvent.worktreePath
        : rawEvent.workspaceRoot,
    agentType: rawEvent.agentType.trim(),
    sessionId:
      typeof rawEvent.sessionId === 'string' && rawEvent.sessionId.trim()
        ? rawEvent.sessionId.trim()
        : null,
    sourceTier: rawEvent.sourceTier,
    eventType: rawEvent.eventType,
    payload:
      rawEvent.payload && typeof rawEvent.payload === 'object' && !Array.isArray(rawEvent.payload)
        ? rawEvent.payload
        : {},
    sanitized: true,
  };

  const scrubbed = scrubObject(normalized);
  scrubbed.schemaVersion = 2;
  scrubbed.sanitized = true;
  return scrubbed;
}

export function createAdapterEvent({
  workspaceRoot,
  worktreePath,
  projectId,
  agentType,
  sessionId = null,
  sourceTier,
  eventType,
  payload = {},
  eventId,
  timestamp,
}) {
  const rawWorkspace = workspaceRoot || worktreePath || process.cwd();
  const canon = resolveCanonicalProjectRoot(rawWorkspace);
  return createScrubbedEvent({
    eventId: eventId || generateEventId(),
    schemaVersion: 2,
    timestamp: timestamp || new Date().toISOString(),
    projectId: projectId || canon.projectId,
    workspaceRoot: canon.canonicalPath,
    worktreePath: worktreePath ? normalizeCanonicalPath(worktreePath) : canon.worktreeRoot,
    agentType,
    sessionId,
    sourceTier,
    eventType,
    payload,
  });
}

function resolveHubDir() {
  const override = process.env.DEV_COACH_HUB_DIR;
  if (typeof override === 'string' && override.trim()) {
    return path.resolve(override.trim());
  }
  return path.join(os.homedir(), '.dev-coach-hub');
}

function writeJsonAtomicBestEffort(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const serialized = JSON.stringify(data, null, 2) + '\n';
  try {
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    fs.writeFileSync(filePath, serialized, 'utf8');
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore temp cleanup failure
      }
    }
  }
}

function renderStewardInboxMarkdown(inbox) {
  const pending = Array.isArray(inbox?.pending) ? inbox.pending : [];
  const lines = [
    '# Dev Coach Context Steward Inbox',
    '',
    `- projectId: ${inbox?.projectId || 'unknown'}`,
    `- pendingCount: ${pending.length}`,
    '',
  ];
  if (pending.length === 0) {
    lines.push('当前暂无待处理的管家提醒。', '');
    return lines.join('\n');
  }
  for (const card of pending) {
    lines.push(`## [${card.severity || 'info'}] ${card.title || card.guardId || 'Steward Guidance'}`);
    lines.push(`- guidanceId: ${card.guidanceId}`);
    lines.push(`- guardId: ${card.guardId}`);
    lines.push(`- status: ${card.status || 'unread'}`);
    if (card.plainReason) lines.push(`- reason: ${card.plainReason}`);
    if (Array.isArray(card.choices) && card.choices.length > 0) {
      lines.push('- choices:');
      for (const ch of card.choices) {
        lines.push(`  - ${ch.key}: ${ch.label}${ch.action ? ` (${ch.action})` : ''}`);
      }
    }
    if (card.resumePrompt) {
      lines.push(`- resumePrompt: ${card.resumePrompt}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function postHubGuidanceBestEffort(projectId, guidanceCard, sessionId) {
  const hubJsonPath = path.join(resolveHubDir(), 'hub.json');
  const hubInfo = readJsonSafe(hubJsonPath, { rejectSymlink: true });
  if (!hubInfo || typeof hubInfo.port !== 'number' || hubInfo.port <= 0) {
    return Promise.resolve(false);
  }
  const body = JSON.stringify(
    scrubObject({
      eventId: generateEventId(),
      schemaVersion: 2,
      timestamp: new Date().toISOString(),
      alreadyEvaluated: true,
      sessionId: sessionId || guidanceCard?.sessionId || null,
      eventType: 'session.idle',
      sourceTier: 'git_fs_probe',
      projectId,
      agentType: guidanceCard?.agentType || 'agents-generic',
      payload: {
        guidanceCard,
        petState: guidanceCard?.blocked ? 'blocked' : 'warning',
      },
    })
  );
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };
    try {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: hubInfo.port,
          path: '/api/hub/events',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body, 'utf8'),
          },
          timeout: 250,
        },
        (res) => {
          res.resume();
          done(res.statusCode >= 200 && res.statusCode < 300);
        }
      );
      req.on('timeout', () => {
        req.destroy();
        done(false);
      });
      req.on('error', () => done(false));
      req.write(body);
      req.end();
    } catch {
      done(false);
    }
  });
}

export class BaseAgentAdapter {
  constructor({ id, displayName, capabilities = {} } = {}) {
    this.id = id || 'base';
    this.displayName = displayName || this.id;
    this.capabilities = {
      nativeHooks: Boolean(capabilities.nativeHooks),
      logTail: Boolean(capabilities.logTail),
      usageMetrics: Boolean(capabilities.usageMetrics),
      preToolIntercept: Boolean(capabilities.preToolIntercept),
    };
    this._watchers = [];
    this._timers = [];
    this._lastWorkspaceRoot = null;
    this._watching = false;
  }

  async getCapabilities(_workspaceRoot) {
    return { ...this.capabilities };
  }

  async detect(_workspaceRoot) {
    return {
      detected: false,
      activeTier: 'git_fs_probe',
      evidence: [],
      hookConfigured: false,
    };
  }

  async startWatch(workspaceRoot, _onEvent) {
    this._lastWorkspaceRoot = workspaceRoot ? path.resolve(workspaceRoot) : null;
    this._watching = true;
  }

  async stopWatch() {
    this._watching = false;
    for (const watcher of this._watchers) {
      try {
        watcher.close();
      } catch {
        // ignore close failure
      }
    }
    this._watchers = [];
    for (const timer of this._timers) {
      clearInterval(timer);
      clearTimeout(timer);
    }
    this._timers = [];
  }

  async probeFallback(_workspaceRoot) {
    return [];
  }

  async emitGuidance(sessionId, guidanceCard = {}) {
    const rawCard = guidanceCard && typeof guidanceCard === 'object' ? guidanceCard : {};
    const workspaceRoot = rawCard.workspaceRoot || rawCard.worktreePath || this._lastWorkspaceRoot || null;
    if (workspaceRoot) {
      try {
        await this.getCapabilities(workspaceRoot);
      } catch {
        // keep current capabilities snapshot
      }
    }

    const scrubbedCard = scrubObject({
      guidanceId: rawCard.guidanceId || generateEventId('gd'),
      guardId: rawCard.guardId || 'G1_CAPACITY_FOCUS',
      severity: rawCard.severity || 'warn',
      blocked: Boolean(rawCard.blocked),
      createdAt: rawCard.createdAt || new Date().toISOString(),
      title: rawCard.title || 'Dev Coach 上下文管家提醒',
      plainReason: rawCard.plainReason || '',
      choices: Array.isArray(rawCard.choices) ? rawCard.choices.slice(0, 3) : [],
      resumePrompt: rawCard.resumePrompt || '',
      status: rawCard.status || 'unread',
      sessionId: sessionId || rawCard.sessionId || null,
      agentType: this.id,
    });

    const canon = workspaceRoot ? resolveCanonicalProjectRoot(workspaceRoot) : null;
    const projectId = rawCard.projectId || canon?.projectId || null;

    if (this.capabilities.preToolIntercept) {
      if (projectId) {
        await postHubGuidanceBestEffort(projectId, scrubbedCard, sessionId);
      }
      return {
        deliveredVia: 'sync_hook',
        decision: rawCard.decision || 'block',
        reason: scrubText(scrubbedCard.plainReason || scrubbedCard.title),
        guidanceCard: scrubbedCard,
        resumePrompt: scrubbedCard.resumePrompt || undefined,
      };
    }

    let inboxPath;
    if (workspaceRoot) {
      const targetDir = path.resolve(workspaceRoot);
      const devCoachDir = path.join(targetDir, '.dev-coach');
      inboxPath = path.join(devCoachDir, 'steward-inbox.json');
      const inboxMdPath = path.join(devCoachDir, 'steward-inbox.md');
      const existing = readJsonSafe(inboxPath) || {
        schemaVersion: 2,
        projectId: projectId || 'unknown',
        pending: [],
      };
      const pending = Array.isArray(existing.pending) ? existing.pending.slice() : [];
      const idx = pending.findIndex((item) => item && item.guidanceId === scrubbedCard.guidanceId);
      if (idx >= 0) {
        pending[idx] = scrubbedCard;
      } else {
        pending.push(scrubbedCard);
      }
      const nextInbox = {
        schemaVersion: 2,
        projectId: existing.projectId || projectId || 'unknown',
        pending: pending.slice(-50),
      };
      writeJsonAtomicBestEffort(inboxPath, nextInbox);
      fs.writeFileSync(inboxMdPath, renderStewardInboxMarkdown(nextInbox), 'utf8');
    }

    if (projectId) {
      await postHubGuidanceBestEffort(projectId, scrubbedCard, sessionId);
    }

    return {
      deliveredVia: 'async_inbox_and_hub',
      ...(inboxPath ? { inboxPath } : {}),
      ...(scrubbedCard.resumePrompt ? { resumePrompt: scrubbedCard.resumePrompt } : {}),
    };
  }

  getHostProfile() {
    return getHostCapabilityProfile(this.id);
  }

  async deploy(ctx = {}) {
    const { deployAdapter } = await import('./lifecycle.mjs');
    return deployAdapter(this.id, ctx);
  }

  async uninstall(ctx = {}) {
    const { uninstallAdapter } = await import('./lifecycle.mjs');
    return uninstallAdapter(this.id, ctx);
  }

  async syncStyle(ctx = {}) {
    const { syncAdapterStyle } = await import('./lifecycle.mjs');
    return syncAdapterStyle(this.id, ctx);
  }

  async exportPlugin(ctx = {}) {
    const { exportAdapterPlugin } = await import('./lifecycle.mjs');
    return exportAdapterPlugin(this.id, ctx);
  }
}

export async function loadRegisteredAdapters(options = {}) {
  const [
    { CodexAdapter },
    { ClaudeCodeAdapter },
    { CursorAdapter },
    { GenericFsAdapter },
    { AntigravityAdapter },
    { WorkBuddyAdapter },
    { DeepSeekHarnessAdapter },
    { HermesAdapter },
  ] = await Promise.all([
    import('./codex.mjs'),
    import('./claudecode.mjs'),
    import('./cursor.mjs'),
    import('./generic-fs.mjs'),
    import('./antigravity.mjs'),
    import('./workbuddy.mjs'),
    import('./deepseekharness.mjs'),
    import('./hermes.mjs'),
  ]);

  const adapters = [
    new CodexAdapter(options),
    new ClaudeCodeAdapter(options),
    new CursorAdapter(options),
    new GenericFsAdapter(options),
    new AntigravityAdapter(options),
    new WorkBuddyAdapter(options),
    new DeepSeekHarnessAdapter(options),
    new HermesAdapter(options),
  ];
  const seenIds = new Set(adapters.map((a) => a.id));

  const registryPath = path.join(__dirname, 'registry.mjs');
  if (fs.existsSync(registryPath)) {
    const regMod = await import(pathToFileURL(registryPath).href);
    let extra = [];
    if (typeof regMod.loadAdapters === 'function') {
      extra = await regMod.loadAdapters(options);
    } else if (typeof regMod.getAdapters === 'function') {
      extra = await regMod.getAdapters(options);
    } else if (Array.isArray(regMod.adapters)) {
      extra = regMod.adapters;
    } else if (Array.isArray(regMod.default)) {
      extra = regMod.default;
    }
    for (const item of extra || []) {
      const instance = typeof item === 'function' ? new item(options) : item;
      if (instance && typeof instance.id === 'string' && !seenIds.has(instance.id)) {
        seenIds.add(instance.id);
        adapters.push(instance);
      }
    }
  }

  return adapters;
}
