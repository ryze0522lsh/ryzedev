#!/usr/bin/env node
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_HUB_URL = 'http://127.0.0.1:4174';

function defaultContextCapacity() {
  return {
    mode: 'estimated',
    ratio: 0,
    badge: 'GREEN',
    confidence: 'estimated',
    tokensUsed: null,
    tokenLimit: null,
    proxyDetails: {
      turns: 0,
      maxTurns: 24,
      filesTouched: 0,
      maxFiles: 12,
      churnLines: 0,
      maxChurnLines: 900,
      retries: 0,
      maxRetries: 4,
    },
  };
}

function normalizeHubUrl(rawUrl) {
  const value = String(rawUrl || DEFAULT_HUB_URL).trim().replace(/\/+$/, '');
  const parsed = new URL(value);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported hub URL protocol: ${parsed.protocol}`);
  }
  return parsed.origin;
}

function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

export class PetShellBridge extends EventEmitter {
  constructor(options = {}) {
    super();
    this.hubUrl = normalizeHubUrl(options.hubUrl || process.env.DEV_COACH_HUB_URL || DEFAULT_HUB_URL);
    this.requestTimeoutMs = Number.isInteger(options.requestTimeoutMs) && options.requestTimeoutMs > 0
      ? options.requestTimeoutMs
      : 3000;
    this.reconnectDelayMs = Number.isInteger(options.reconnectDelayMs) && options.reconnectDelayMs > 0
      ? options.reconnectDelayMs
      : 2000;
    this.autoReconnect = options.autoReconnect !== false;

    this._stopped = false;
    this._sseReq = null;
    this._reconnectTimer = null;
    this._syncInFlight = null;

    this.state = {
      connected: false,
      hubUrl: this.hubUrl,
      protocolVersion: 2,
      focusedProjectId: null,
      focusedWorktreeId: null,
      projects: [],
      pet: {
        personaId: 'coach-core-spark',
        state: 'sleeping',
        lastSeenAt: null,
      },
      petState: 'sleeping',
      contextCapacity: defaultContextCapacity(),
      pendingGuidance: [],
      latestHandoffPath: null,
      lastEvent: null,
      lastError: null,
      updatedAt: null,
    };
  }

  getState() {
    return cloneState(this.state);
  }

  getSnapshot() {
    return this.getState();
  }

  async _fetchJson(method, apiPath, body = null) {
    const url = `${this.hubUrl}${apiPath}`;
    const init = {
      method,
      headers: {
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    };
    if (body !== null) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    try {
      const res = await fetch(url, init);
      const text = await res.text();
      let data = {};
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { raw: text };
        }
      }
      return { ok: res.ok, status: res.status, networkError: false, data };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        networkError: true,
        error: err && err.message ? err.message : String(err),
        data: {},
      };
    }
  }

  _markOffline(reason = 'Hub offline') {
    const wasConnected = this.state.connected;
    const prevPet = this.state.pet || { personaId: 'coach-core-spark', state: 'sleeping', lastSeenAt: null };
    this.state = {
      ...this.state,
      connected: false,
      pet: {
        ...prevPet,
        state: 'sleeping',
      },
      petState: 'sleeping',
      lastError: reason,
      updatedAt: new Date().toISOString(),
    };
    const snap = this.getState();
    this.emit('state', snap);
    if (wasConnected) {
      this.emit('disconnected', { reason, state: snap });
    }
    return snap;
  }

  async syncState() {
    if (this._syncInFlight) {
      return this._syncInFlight;
    }
    this._syncInFlight = (async () => {
      const wasConnected = this.state.connected;
      const [summaryRes, petRes] = await Promise.all([
        this._fetchJson('GET', '/api/hub/summary'),
        this._fetchJson('GET', '/api/pet/state'),
      ]);

      if (!summaryRes.ok || !petRes.ok) {
        const errMsg =
          summaryRes.error ||
          petRes.error ||
          (summaryRes.data && summaryRes.data.error) ||
          (petRes.data && petRes.data.error) ||
          `HTTP ${summaryRes.status || petRes.status || 0}`;
        const snap = this._markOffline(errMsg);
        return {
          ok: false,
          connected: false,
          petState: 'sleeping',
          error: errMsg,
          state: snap,
        };
      }

      const summary = summaryRes.data || {};
      const petData = petRes.data || {};
      const petObj = petData.pet && typeof petData.pet === 'object'
        ? petData.pet
        : { personaId: 'coach-core-spark', state: 'sleeping', lastSeenAt: null };
      const nextPetState = petObj.state || 'sleeping';

      this.state = {
        ...this.state,
        connected: true,
        hubUrl: this.hubUrl,
        protocolVersion: summary.protocolVersion || petData.protocolVersion || 2,
        focusedProjectId: petData.projectId ?? summary.focusedProjectId ?? null,
        focusedWorktreeId: petData.worktreeId ?? summary.focusedWorktreeId ?? null,
        projects: Array.isArray(summary.projects) ? summary.projects : [],
        pet: petObj,
        petState: nextPetState,
        contextCapacity: petData.contextCapacity || summary.contextCapacity || defaultContextCapacity(),
        pendingGuidance: Array.isArray(petData.pendingGuidance) ? petData.pendingGuidance : [],
        latestHandoffPath: petData.latestHandoffPath || null,
        lastError: null,
        updatedAt: new Date().toISOString(),
      };

      const snap = this.getState();
      this.emit('state', snap);
      if (!wasConnected) {
        this.emit('connected', snap);
      }
      return {
        ok: true,
        ...snap,
      };
    })();

    try {
      return await this._syncInFlight;
    } finally {
      this._syncInFlight = null;
    }
  }

  _clearReconnectTimer() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  _scheduleReconnect() {
    if (this._stopped || !this.autoReconnect || this._reconnectTimer) return;
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (this._stopped) return;
      this.syncState().catch(() => {});
      this._openSse({ waitForOpenMs: 0 }).catch(() => {});
    }, this.reconnectDelayMs);
    this._reconnectTimer.unref();
  }

  _handleSseFrame(eventName, dataText) {
    let parsed = {};
    if (dataText) {
      try {
        parsed = JSON.parse(dataText);
      } catch {
        parsed = { raw: dataText };
      }
    }
    const eventObj = {
      event: eventName || 'message',
      data: parsed,
      receivedAt: new Date().toISOString(),
    };
    this.state.lastEvent = eventObj;

    if (eventName === 'connected') {
      this.state.connected = true;
      if (parsed && 'focusedProjectId' in parsed) {
        this.state.focusedProjectId = parsed.focusedProjectId || null;
      }
      if (parsed && 'focusedWorktreeId' in parsed) {
        this.state.focusedWorktreeId = parsed.focusedWorktreeId || null;
      }
    } else if (eventName === 'pet.updated' && parsed && typeof parsed.state === 'string') {
      if (!parsed.projectId || parsed.projectId === this.state.focusedProjectId) {
        this.state.petState = parsed.state;
        this.state.pet = { ...(this.state.pet || {}), state: parsed.state };
      }
    } else if (eventName === 'focus.changed' && parsed) {
      this.state.focusedProjectId = parsed.focusedProjectId || null;
      this.state.focusedWorktreeId = parsed.focusedWorktreeId || null;
    }

    this.emit('event', eventObj);
    if (eventName && eventName !== 'error') {
      this.emit(`sse:${eventName}`, parsed);
    }

    if (
      eventName === 'coach.event' ||
      eventName === 'pet.updated' ||
      eventName === 'guidance.created' ||
      eventName === 'guidance.resolved' ||
      eventName === 'focus.changed' ||
      eventName === 'project.updated'
    ) {
      this.syncState().catch(() => {});
    }
  }

  _openSse({ waitForOpenMs = 0 } = {}) {
    if (this._stopped) return Promise.resolve(false);
    if (this._sseReq) {
      try {
        this._sseReq.destroy();
      } catch {
        // ignore
      }
      this._sseReq = null;
    }

    const targetUrl = new URL('/api/hub/events', this.hubUrl);
    const transport = targetUrl.protocol === 'https:' ? https : http;

    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };

      const openTimer = waitForOpenMs > 0
        ? setTimeout(() => done(false), waitForOpenMs)
        : null;
      if (openTimer) openTimer.unref();

      const req = transport.request(
        targetUrl,
        {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            'Cache-Control': 'no-cache',
          },
        },
        (res) => {
          if (openTimer) clearTimeout(openTimer);
          if (res.statusCode !== 200) {
            res.resume();
            done(false);
            if (!this._stopped) {
              this._markOffline(`SSE HTTP ${res.statusCode}`);
              this._scheduleReconnect();
            }
            return;
          }

          let buffer = '';
          let curEvent = 'message';
          let curData = [];

          const flushFrame = () => {
            if (curData.length === 0 && curEvent === 'message') return;
            const joined = curData.join('\n');
            const evtName = curEvent || 'message';
            curEvent = 'message';
            curData = [];
            this._handleSseFrame(evtName, joined);
          };

          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            buffer += chunk;
            let idx;
            while ((idx = buffer.indexOf('\n')) !== -1) {
              const rawLine = buffer.slice(0, idx).replace(/\r$/, '');
              buffer = buffer.slice(idx + 1);
              if (rawLine === '') {
                flushFrame();
              } else if (rawLine.startsWith(':')) {
                // SSE heartbeat comment
              } else if (rawLine.startsWith('event:')) {
                curEvent = rawLine.slice('event:'.length).trim();
              } else if (rawLine.startsWith('data:')) {
                curData.push(rawLine.slice('data:'.length).trimStart());
              }
            }
          });

          res.on('end', () => {
            if (this._sseReq === req) this._sseReq = null;
            if (!this._stopped) {
              this._markOffline('SSE stream ended');
              this._scheduleReconnect();
            }
          });

          res.on('error', (err) => {
            if (this._sseReq === req) this._sseReq = null;
            if (!this._stopped) {
              this._markOffline(err && err.message ? err.message : 'SSE stream error');
              this._scheduleReconnect();
            }
          });

          done(true);
        }
      );

      req.on('error', (err) => {
        if (openTimer) clearTimeout(openTimer);
        if (this._sseReq === req) this._sseReq = null;
        done(false);
        if (!this._stopped) {
          this._markOffline(err && err.message ? err.message : 'SSE connection error');
          this._scheduleReconnect();
        }
      });

      this._sseReq = req;
      req.end();
      if (waitForOpenMs <= 0) {
        done(true);
      }
    });
  }

  async connect({ subscribeSse = true } = {}) {
    this._stopped = false;
    this._clearReconnectTimer();
    const syncRes = await this.syncState();
    if (subscribeSse) {
      await this._openSse({ waitForOpenMs: syncRes.ok ? 400 : 0 });
    }
    return this.getState();
  }

  async disconnect() {
    this._stopped = true;
    this._clearReconnectTimer();
    if (this._sseReq) {
      try {
        this._sseReq.destroy();
      } catch {
        // ignore
      }
      this._sseReq = null;
    }
  }

  async close() {
    return this.disconnect();
  }

  async focusProject(projectId, worktreeId = null) {
    const pid = typeof projectId === 'string' ? projectId.trim() : '';
    if (!pid) {
      throw new Error('focusProject requires a non-empty projectId');
    }
    const res = await this._fetchJson('POST', `/api/hub/projects/${encodeURIComponent(pid)}/focus`, {
      worktreeId: worktreeId || null,
    });
    if (res.networkError) {
      const snap = this._markOffline(res.error || 'Hub offline');
      return {
        ok: false,
        connected: false,
        petState: 'sleeping',
        error: res.error || 'Hub offline',
        state: snap,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: (res.data && res.data.error) || `HTTP ${res.status}`,
        ...res.data,
      };
    }
    const synced = await this.syncState();
    return {
      ok: true,
      ...res.data,
      state: synced.state || this.getState(),
    };
  }

  async dispatchStewardAction(projectId, payload = {}) {
    const pid = typeof projectId === 'string' ? projectId.trim() : '';
    if (!pid) {
      throw new Error('dispatchStewardAction requires a non-empty projectId');
    }
    const res = await this._fetchJson(
      'POST',
      `/api/hub/projects/${encodeURIComponent(pid)}/steward/action`,
      payload && typeof payload === 'object' ? payload : {}
    );
    if (res.networkError) {
      const snap = this._markOffline(res.error || 'Hub offline');
      return {
        ok: false,
        connected: false,
        petState: 'sleeping',
        error: res.error || 'Hub offline',
        state: snap,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: (res.data && res.data.error) || `HTTP ${res.status}`,
        ...res.data,
      };
    }
    const synced = await this.syncState();
    return {
      ok: true,
      ...res.data,
      state: synced.state || this.getState(),
    };
  }
}

function expandEqArgs(argv) {
  const out = [];
  for (const arg of argv) {
    if (arg.startsWith('--') && arg.includes('=')) {
      const idx = arg.indexOf('=');
      out.push(arg.slice(0, idx), arg.slice(idx + 1));
    } else {
      out.push(arg);
    }
  }
  return out;
}

function printHelp() {
  console.log('Usage: node clients/pet-shell/bridge.mjs [status|focus|action] [options]');
  console.log('Dev Coach Desktop Pet Shell HTTP/SSE Bridge (pure Node.js >= 18 consumer of 127.0.0.1:4174).');
  console.log('');
  console.log('Commands:');
  console.log('  status                          Fetch /api/hub/summary & /api/pet/state once (default)');
  console.log('  focus --project <id>            Switch Hub focused project (optional --worktree <id>)');
  console.log('  action --project <id> ...       Dispatch steward action (--guidance-id, --choice, --guard-id, --action-id)');
  console.log('');
  console.log('Options:');
  console.log(`  --hub-url <url>                 Hub base URL (default: ${DEFAULT_HUB_URL})`);
  console.log('  --watch                         Keep SSE /api/hub/events stream open and log live events');
  console.log('  --json                          Output JSON');
  console.log('  --help, -h                      Show help');
}

function parseBridgeCliArgs(argv) {
  const args = expandEqArgs(argv);
  const opts = {
    command: '',
    hubUrl: DEFAULT_HUB_URL,
    projectId: '',
    worktreeId: null,
    guidanceId: '',
    guardId: '',
    choiceKey: '',
    actionId: '',
    watch: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--watch') {
      opts.watch = true;
    } else if (arg === '--hub-url') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--hub-url requires a URL');
      opts.hubUrl = next.trim();
      i += 1;
    } else if (arg === '--project') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--project requires a projectId');
      opts.projectId = next.trim();
      i += 1;
    } else if (arg === '--worktree') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--worktree requires a worktreeId');
      opts.worktreeId = next.trim();
      i += 1;
    } else if (arg === '--guidance-id') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--guidance-id requires a guidanceId');
      opts.guidanceId = next.trim();
      i += 1;
    } else if (arg === '--guard-id') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--guard-id requires a guardId');
      opts.guardId = next.trim();
      i += 1;
    } else if (arg === '--choice') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--choice requires A|B|C|OVERRIDE|DISMISS');
      opts.choiceKey = next.trim().toUpperCase();
      i += 1;
    } else if (arg === '--action-id') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--action-id requires an actionId');
      opts.actionId = next.trim();
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!opts.command) {
      opts.command = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  if (!opts.command) opts.command = 'status';
  return opts;
}

async function runCli() {
  let opts;
  try {
    opts = parseBridgeCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const bridge = new PetShellBridge({
    hubUrl: opts.hubUrl,
    autoReconnect: opts.watch,
  });

  if (opts.command === 'focus') {
    const out = await bridge.focusProject(opts.projectId, opts.worktreeId);
    if (opts.json) {
      console.log(JSON.stringify(out, null, 2));
    } else if (out.ok) {
      console.log(`✅ Focused project: ${out.focusedProjectId}${out.focusedWorktreeId ? ` (wt:${out.focusedWorktreeId})` : ''}`);
    } else {
      console.error(`❌ Focus failed: ${out.error}`);
    }
    process.exit(out.ok ? 0 : 1);
  }

  if (opts.command === 'action') {
    const payload = {
      guidanceId: opts.guidanceId,
      choiceKey: opts.choiceKey || 'DISMISS',
    };
    if (opts.guardId) payload.guardId = opts.guardId;
    if (opts.actionId) payload.actionId = opts.actionId;
    if (opts.worktreeId) payload.worktreeId = opts.worktreeId;
    const out = await bridge.dispatchStewardAction(opts.projectId, payload);
    if (opts.json) {
      console.log(JSON.stringify(out, null, 2));
    } else if (out.ok) {
      console.log(`✅ Dispatched steward action [${out.choiceKey}] -> petState=${out.petState}`);
      if (out.resumePrompt) console.log(`Resume Prompt: ${out.resumePrompt}`);
    } else {
      console.error(`❌ Action failed: ${out.error}`);
    }
    process.exit(out.ok ? 0 : 1);
  }

  if (opts.command !== 'status') {
    console.error(`❌ Unknown command: ${opts.command}`);
    process.exit(1);
  }

  if (opts.watch) {
    bridge.on('event', (ev) => {
      if (opts.json) {
        console.log(JSON.stringify({ type: 'sse', ...ev }));
      } else {
        console.log(`[${ev.receivedAt}] ${ev.event}: ${JSON.stringify(ev.data)}`);
      }
    });
    bridge.on('state', (snap) => {
      if (opts.json) {
        console.log(JSON.stringify({ type: 'state', connected: snap.connected, petState: snap.petState, focusedProjectId: snap.focusedProjectId }));
      }
    });
    await bridge.connect({ subscribeSse: true });
    const initial = bridge.getState();
    if (!opts.json) {
      console.log(`🐾 Pet Shell Bridge connected=${initial.connected} petState=${initial.petState} hub=${initial.hubUrl}`);
    }
    const shutdown = async () => {
      await bridge.disconnect();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  await bridge.syncState();
  const snap = bridge.getState();
  if (opts.json) {
    console.log(JSON.stringify(snap, null, 2));
  } else {
    console.log(`🐾 Pet Shell Bridge | hub=${snap.hubUrl} | connected=${snap.connected} | petState=${snap.petState} | project=${snap.focusedProjectId || 'none'}`);
  }
  process.exit(0);
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  runCli().catch((err) => {
    console.error(`❌ ${err && err.message ? err.message : String(err)}`);
    process.exit(1);
  });
}
