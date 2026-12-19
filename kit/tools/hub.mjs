#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  HIGH_CONFIDENCE_SECRET_RULES,
} from './lib/constants.mjs';
import {
  expandEqualsArgs,
  isValidSlug,
  readJsonSafe,
  resolveCanonicalProjectRoot,
  tryGit,
} from './lib/fs-git.mjs';
import {
  STRICT_SLUG_RE,
  resolveToolScript,
  resolveSafePrototypeHtml,
  getStatusSnapshot,
  getHealthSnapshot,
  readProjectV2Artifacts,
} from './lib/board-snapshot.mjs';
import {
  HUB_DEFAULT_PORT,
  HUB_PROTOCOL_VERSION,
  VALID_PET_STATES,
  resolveHubDir,
  readRegistry,
  registerProject,
  updatePetState,
  tryUpdatePetState,
  appendHubEvent,
  readHubEvents,
  readHubInfo,
  writeHubInfo,
  acquireHubLock,
  releaseHubLock,
  withFileLock,
  withRegistryLock,
  writeJsonAtomic,
  isReadonlyFsError,
} from './lib/hub-registry.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ARCHIVE_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;
const VALID_GUARD_IDS = new Set([
  'G1_CAPACITY_FOCUS',
  'G2_SPEC_DRIFT',
  'G3_PHASE_PURITY',
  'G4_SESSION_HANDOFF',
  'G5_LOOP_SCOPE_BREAKER',
]);
const VALID_CHOICE_KEYS = new Set(['A', 'B', 'C', 'OVERRIDE', 'DISMISS']);
const DEFAULT_MAX_PROXY_BUDGET = Object.freeze({
  maxTurns: 24,
  maxFiles: 12,
  maxChurnLines: 900,
  maxRetries: 4,
});
const SECRET_KEY_PAIR_RE =
  /(\b(?:[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|ACCESS_KEY|AUTH_KEY|CLIENT_SECRET|SIGNING_KEY|WEBHOOK_SECRET|CREDENTIAL|DATABASE_URL|REDIS_URL|MONGO_URI|DSN))\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;'"`]+)/gi;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const URI_CRED_RE = /([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi;

let cachedScrubber = null;
let cachedStewardEngine = null;
let cachedPetWidget = null;

async function loadOptionalScrubber() {
  if (cachedScrubber !== null) return cachedScrubber;
  const candidate = path.join(__dirname, 'lib', 'secret-scrub.mjs');
  if (!fs.existsSync(candidate)) {
    cachedScrubber = false;
    return false;
  }
  try {
    const mod = await import(pathToFileURL(candidate).href);
    if (typeof mod.scrubObject === 'function' && typeof mod.scrubText === 'function') {
      cachedScrubber = mod;
      return cachedScrubber;
    }
  } catch {
    // fallback to inline scrubber
  }
  cachedScrubber = false;
  return false;
}

async function loadOptionalStewardEngine() {
  if (cachedStewardEngine !== null) return cachedStewardEngine;
  const candidate = path.join(__dirname, 'lib', 'steward-engine.mjs');
  if (!fs.existsSync(candidate)) {
    cachedStewardEngine = false;
    return false;
  }
  try {
    const mod = await import(pathToFileURL(candidate).href);
    if (mod && typeof mod.evaluateStewardEvent === 'function') {
      cachedStewardEngine = mod;
      return cachedStewardEngine;
    }
  } catch {
    // ignore until MVP-M3 lands
  }
  cachedStewardEngine = false;
  return false;
}

async function loadOptionalPetWidget() {
  if (cachedPetWidget !== null) return cachedPetWidget;
  const candidate = path.join(__dirname, 'pet-widget', 'widget.mjs');
  if (!fs.existsSync(candidate)) {
    cachedPetWidget = false;
    return false;
  }
  try {
    const mod = await import(pathToFileURL(candidate).href);
    if (mod) {
      cachedPetWidget = mod;
      return cachedPetWidget;
    }
  } catch {
    // ignore until MVP-M3 lands
  }
  cachedPetWidget = false;
  return false;
}

function inlineScrubText(text) {
  let out = String(text || '');
  for (const rule of HIGH_CONFIDENCE_SECRET_RULES) {
    const flags = rule.regex.flags.includes('g') ? rule.regex.flags : `${rule.regex.flags}g`;
    out = out.replace(new RegExp(rule.regex.source, flags), '<REDACTED>');
  }
  out = out.replace(BEARER_RE, '$1<REDACTED>');
  out = out.replace(URI_CRED_RE, '$1<REDACTED>$3');
  out = out.replace(SECRET_KEY_PAIR_RE, '$1<REDACTED>');
  return out;
}

function inlineScrubObject(value, seen = new WeakSet()) {
  if (typeof value === 'string') return inlineScrubText(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => inlineScrubObject(item, seen));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (/^(?:secret|token|password|passwd|apiKey|accessKey|privateKey|authorization)$/i.test(k) && typeof v === 'string' && v.length > 0) {
      out[k] = '<REDACTED>';
    } else {
      out[k] = inlineScrubObject(v, seen);
    }
  }
  return out;
}

async function scrubEventPayload(raw) {
  const mod = await loadOptionalScrubber();
  if (mod) {
    return mod.scrubObject(raw);
  }
  return inlineScrubObject(raw);
}

function printHelp() {
  console.log('用法: node .dev-coach/scripts/hub.mjs [--port 4174] [--project <目录>] [--no-register] [--json] [--help]');
  console.log('启动 Dev Coach v2 多项目共享总看板与 Hub 中枢守护进程（默认监听 127.0.0.1:4174，冲突自动 +20 顺延）：');
  console.log('  --port <端口号>     指定监听端口（默认 4174，提供此参数时允许独立测试端口覆盖）');
  console.log('  --project <目录>    启动前幂等注册指定项目，并在当前无焦点时将其设为焦点项目');
  console.log('  --no-register       跳过启动期项目注册');
  console.log('  --json              以 JSON 格式输出启动或复用信息');
  console.log('  --help, -h          显示帮助并退出');
}

function parseArgs(rawArgv) {
  const argv = expandEqualsArgs(rawArgv);
  let port = HUB_DEFAULT_PORT;
  let explicitPort = false;
  let projectDir = null;
  let noRegister = false;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--port') {
      const nextVal = argv[i + 1];
      if (nextVal === undefined || nextVal === '' || nextVal.startsWith('--')) {
        throw new Error('--port 缺少端口号参数');
      }
      const parsed = Number.parseInt(nextVal, 10);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535 || String(parsed) !== nextVal.trim()) {
        throw new Error(`无效端口号: ${nextVal}（有效范围 1-65535）`);
      }
      port = parsed;
      explicitPort = true;
      i += 1;
    } else if (arg === '--project') {
      const nextVal = argv[i + 1];
      if (nextVal === undefined || !nextVal.trim() || nextVal.startsWith('--')) {
        throw new Error('--project 缺少目录参数');
      }
      projectDir = path.resolve(nextVal);
      i += 1;
    } else if (arg === '--no-register') {
      noRegister = true;
    } else if (arg === '--json') {
      json = true;
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return { port, explicitPort, projectDir, noRegister, json };
}

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function extractCommandError(err) {
  const stderrText = err && err.stderr ? String(err.stderr).trim().replace(/^❌\s*/, '') : '';
  const stdoutText = err && err.stdout ? String(err.stdout).trim().replace(/^❌\s*/, '') : '';
  const msgText = err && err.message ? String(err.message).replace(/^Command failed:[^\r\n]*[\r\n]?/, '').trim() : '';
  return stderrText || stdoutText || msgText || '操作失败';
}

function extractJsonOrCommandError(err) {
  for (const stream of [err && err.stdout, err && err.stderr]) {
    if (!stream) continue;
    try {
      const parsed = JSON.parse(String(stream));
      if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim();
      }
    } catch {
      // ignore non-json output
    }
  }
  return extractCommandError(err);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    let settled = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > maxBytes) {
        settled = true;
        req.resume();
        reject(httpError(413, '请求体过大'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        const parsed = text ? JSON.parse(text) : {};
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(httpError(400, '请求体必须是 JSON 对象'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(httpError(400, 'JSON 格式无效'));
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function sendJson(res, statusCode, payload) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (statusCode === 413) {
    headers.Connection = 'close';
  }
  res.writeHead(statusCode, headers);
  res.end(JSON.stringify(payload));
}

function computeContextCapacity(projectRoot, stewardState, configRaw) {
  const stewardCfg = configRaw && configRaw.steward && typeof configRaw.steward === 'object' ? configRaw.steward : {};
  const warnRatio = typeof stewardCfg.capacityWarnRatio === 'number' && stewardCfg.capacityWarnRatio > 0
    ? stewardCfg.capacityWarnRatio
    : 0.7;
  const hardRatio = typeof stewardCfg.capacityHardRatio === 'number' && stewardCfg.capacityHardRatio > 0
    ? stewardCfg.capacityHardRatio
    : 0.85;
  const cfgBudget = stewardCfg.maxProxyBudget && typeof stewardCfg.maxProxyBudget === 'object'
    ? stewardCfg.maxProxyBudget
    : {};
  const maxProxyBudget = {
    maxTurns: Number.isInteger(cfgBudget.maxTurns) && cfgBudget.maxTurns > 0 ? cfgBudget.maxTurns : DEFAULT_MAX_PROXY_BUDGET.maxTurns,
    maxFiles: Number.isInteger(cfgBudget.maxFiles) && cfgBudget.maxFiles > 0 ? cfgBudget.maxFiles : DEFAULT_MAX_PROXY_BUDGET.maxFiles,
    maxChurnLines: Number.isInteger(cfgBudget.maxChurnLines) && cfgBudget.maxChurnLines > 0 ? cfgBudget.maxChurnLines : DEFAULT_MAX_PROXY_BUDGET.maxChurnLines,
    maxRetries: Number.isInteger(cfgBudget.maxRetries) && cfgBudget.maxRetries > 0 ? cfgBudget.maxRetries : DEFAULT_MAX_PROXY_BUDGET.maxRetries,
  };

  const rawProxy = stewardState && stewardState.proxyMetrics && typeof stewardState.proxyMetrics === 'object'
    ? stewardState.proxyMetrics
    : {};
  const proxyDetails = {
    turns: Number.isFinite(rawProxy.turns) ? rawProxy.turns : 0,
    maxTurns: maxProxyBudget.maxTurns,
    filesTouched: Number.isFinite(rawProxy.filesTouched) ? rawProxy.filesTouched : 0,
    maxFiles: maxProxyBudget.maxFiles,
    churnLines: Number.isFinite(rawProxy.churnLines) ? rawProxy.churnLines : 0,
    maxChurnLines: maxProxyBudget.maxChurnLines,
    retries: Number.isFinite(rawProxy.retries) ? rawProxy.retries : 0,
    maxRetries: maxProxyBudget.maxRetries,
  };

  if (stewardState && stewardState.meteredMetrics && Number.isFinite(stewardState.meteredMetrics.tokensUsed) && Number.isFinite(stewardState.meteredMetrics.tokenLimit) && stewardState.meteredMetrics.tokenLimit > 0) {
    const ratio = Math.max(0, Math.min(1, stewardState.meteredMetrics.tokensUsed / stewardState.meteredMetrics.tokenLimit));
    const badge = ratio >= hardRatio ? 'HARD_ROTATE' : ratio >= warnRatio ? 'SOFT_WARN' : 'GREEN';
    return {
      mode: 'metered',
      ratio: Number(ratio.toFixed(4)),
      badge,
      confidence: 'metered',
      tokensUsed: stewardState.meteredMetrics.tokensUsed,
      tokenLimit: stewardState.meteredMetrics.tokenLimit,
      proxyDetails,
    };
  }

  if (stewardState && stewardState.contextCapacity && typeof stewardState.contextCapacity === 'object') {
    const cc = stewardState.contextCapacity;
    const isMetered = cc.mode === 'metered' || cc.confidence === 'metered';
    const ratio = Number.isFinite(cc.ratio) ? Math.max(0, Math.min(1, Number(cc.ratio.toFixed(4)))) : 0;
    const badge = cc.badge === 'HARD_ROTATE' || cc.badge === 'SOFT_WARN' || cc.badge === 'GREEN'
      ? cc.badge
      : (ratio >= hardRatio ? 'HARD_ROTATE' : ratio >= warnRatio ? 'SOFT_WARN' : 'GREEN');
    return {
      mode: isMetered ? 'metered' : 'estimated',
      ratio,
      badge,
      confidence: isMetered ? 'metered' : 'estimated',
      tokensUsed: isMetered && Number.isFinite(cc.tokensUsed) ? cc.tokensUsed : null,
      tokenLimit: isMetered && Number.isFinite(cc.tokenLimit) ? cc.tokenLimit : null,
      proxyDetails: cc.proxyDetails && typeof cc.proxyDetails === 'object' ? { ...proxyDetails, ...cc.proxyDetails } : proxyDetails,
    };
  }

  const turnRatio = proxyDetails.turns / proxyDetails.maxTurns;
  const weightedRatio =
    0.4 * (proxyDetails.filesTouched / proxyDetails.maxFiles) +
    0.35 * (proxyDetails.churnLines / proxyDetails.maxChurnLines) +
    0.25 * (proxyDetails.retries / proxyDetails.maxRetries);
  const ratio = Math.max(0, Math.min(1, Math.max(turnRatio, weightedRatio)));
  const badge = ratio >= hardRatio ? 'HARD_ROTATE' : ratio >= warnRatio ? 'SOFT_WARN' : 'GREEN';
  return {
    mode: 'estimated',
    ratio: Number(ratio.toFixed(4)),
    badge,
    confidence: 'estimated',
    tokensUsed: null,
    tokenLimit: null,
    proxyDetails,
  };
}

function defaultContextCapacity() {
  return computeContextCapacity(null, null, null);
}

const COST_TELEMETRY_SCHEMA_VERSION = 1;
const DEFAULT_SOFT_WARN_RATIO = 0.7;
const DEFAULT_HARD_LIMIT_RATIO = 0.85;
const MONTH_KEY_RE = /^\d{4}-\d{2}$/;

function currentMonthKey(ts = null) {
  if (typeof ts === 'string' && MONTH_KEY_RE.test(ts.slice(0, 7))) {
    return ts.slice(0, 7);
  }
  return new Date().toISOString().slice(0, 7);
}

function defaultBudgetConfig(raw = null) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const monthlyTokenBudget =
    Number.isFinite(src.monthlyTokenBudget) && src.monthlyTokenBudget > 0
      ? Math.round(src.monthlyTokenBudget)
      : null;
  const softWarnRatio =
    typeof src.softWarnRatio === 'number' && Number.isFinite(src.softWarnRatio) && src.softWarnRatio > 0 && src.softWarnRatio <= 1
      ? Number(src.softWarnRatio.toFixed(4))
      : DEFAULT_SOFT_WARN_RATIO;
  const hardLimitRatio =
    typeof src.hardLimitRatio === 'number' &&
    Number.isFinite(src.hardLimitRatio) &&
    src.hardLimitRatio >= softWarnRatio &&
    src.hardLimitRatio <= 2
      ? Number(src.hardLimitRatio.toFixed(4))
      : Math.max(softWarnRatio, DEFAULT_HARD_LIMIT_RATIO);
  return {
    monthlyTokenBudget,
    softWarnRatio,
    hardLimitRatio,
  };
}

function readCostTelemetryStore(hubDir) {
  const filePath = path.join(resolveHubDir(hubDir), 'cost-telemetry.json');
  const raw = readJsonSafe(filePath, { rejectSymlink: true });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      schemaVersion: COST_TELEMETRY_SCHEMA_VERSION,
      updatedAt: null,
      projectBudgets: {},
      months: {},
    };
  }
  return {
    schemaVersion: COST_TELEMETRY_SCHEMA_VERSION,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    projectBudgets:
      raw.projectBudgets && typeof raw.projectBudgets === 'object' && !Array.isArray(raw.projectBudgets)
        ? { ...raw.projectBudgets }
        : {},
    months:
      raw.months && typeof raw.months === 'object' && !Array.isArray(raw.months)
        ? { ...raw.months }
        : {},
  };
}

function ensureMonthProjectEntry(store, monthKey, projectId, projectName = '') {
  if (!store.months[monthKey] || typeof store.months[monthKey] !== 'object') {
    store.months[monthKey] = { projects: {} };
  }
  if (!store.months[monthKey].projects || typeof store.months[monthKey].projects !== 'object') {
    store.months[monthKey].projects = {};
  }
  const existing = store.months[monthKey].projects[projectId];
  const budget = defaultBudgetConfig(
    (existing && existing.budget) || store.projectBudgets[projectId] || null
  );
  if (!existing || typeof existing !== 'object') {
    store.months[monthKey].projects[projectId] = {
      projectId,
      name: projectName || projectId,
      meteredTokens: 0,
      estimatedTurns: 0,
      reworkCount: 0,
      reworkTurns: 0,
      reworkTokens: 0,
      lastTier: 'M',
      budget,
      sessionTokens: {},
      recentEventIds: [],
      updatedAt: new Date().toISOString(),
    };
  } else {
    existing.projectId = projectId;
    if (projectName) existing.name = projectName;
    existing.meteredTokens = Number.isFinite(existing.meteredTokens) && existing.meteredTokens >= 0 ? existing.meteredTokens : 0;
    existing.estimatedTurns = Number.isFinite(existing.estimatedTurns) && existing.estimatedTurns >= 0 ? existing.estimatedTurns : 0;
    existing.reworkCount = Number.isFinite(existing.reworkCount) && existing.reworkCount >= 0 ? existing.reworkCount : 0;
    existing.reworkTurns = Number.isFinite(existing.reworkTurns) && existing.reworkTurns >= 0 ? existing.reworkTurns : 0;
    existing.reworkTokens = Number.isFinite(existing.reworkTokens) && existing.reworkTokens >= 0 ? existing.reworkTokens : 0;
    existing.lastTier = typeof existing.lastTier === 'string' && existing.lastTier ? existing.lastTier : 'M';
    existing.budget = defaultBudgetConfig(store.projectBudgets[projectId] || existing.budget);
    existing.sessionTokens = existing.sessionTokens && typeof existing.sessionTokens === 'object' ? existing.sessionTokens : {};
    existing.recentEventIds = Array.isArray(existing.recentEventIds) ? existing.recentEventIds.slice(-256) : [];
  }
  return store.months[monthKey].projects[projectId];
}

function recordCostTelemetryEvent(hubDir, projectId, projectName, scrubbedEvent, evalRes = null) {
  try {
    return withRegistryLock(hubDir, () => {
      const store = readCostTelemetryStore(hubDir);
      const monthKey = currentMonthKey(scrubbedEvent && scrubbedEvent.timestamp);
      const entry = ensureMonthProjectEntry(store, monthKey, projectId, projectName || projectId);
      const eventId = scrubbedEvent && typeof scrubbedEvent.eventId === 'string' ? scrubbedEvent.eventId : '';
      if (eventId && entry.recentEventIds.includes(eventId)) {
        return { ok: true, duplicate: true, month: monthKey };
      }
      if (eventId) {
        entry.recentEventIds.push(eventId);
        if (entry.recentEventIds.length > 256) {
          entry.recentEventIds.splice(0, entry.recentEventIds.length - 256);
        }
      }

      const eventType = String(scrubbedEvent?.eventType || 'tool.after');
      const payload = scrubbedEvent?.payload && typeof scrubbedEvent.payload === 'object' ? scrubbedEvent.payload : {};
      const sessionId = String(scrubbedEvent?.sessionId || 'default');
      let deltaTokens = 0;

      if (eventType === 'model.usage') {
        if (payload.confidence === 'metered') {
          const explicitDelta = Number.isFinite(payload.deltaTokens) && payload.deltaTokens >= 0
            ? Math.round(payload.deltaTokens)
            : null;
          const totalUsed = Number.isFinite(payload.tokensUsed)
            ? Math.round(payload.tokensUsed)
            : Math.round((Number(payload.inputTokens) || 0) + (Number(payload.outputTokens) || 0));
          if (explicitDelta !== null) {
            deltaTokens = explicitDelta;
          } else if (Number.isFinite(totalUsed) && totalUsed >= 0) {
            const prev = Number.isFinite(entry.sessionTokens[sessionId]) ? entry.sessionTokens[sessionId] : 0;
            deltaTokens = totalUsed >= prev ? totalUsed - prev : totalUsed;
            entry.sessionTokens[sessionId] = totalUsed;
            const sessionKeys = Object.keys(entry.sessionTokens);
            if (sessionKeys.length > 32) {
              delete entry.sessionTokens[sessionKeys[0]];
            }
          }
          entry.meteredTokens += deltaTokens;
        } else {
          const incTurns = payload.proxyMetrics && Number.isFinite(payload.proxyMetrics.turnsDelta) && payload.proxyMetrics.turnsDelta > 0
            ? Math.round(payload.proxyMetrics.turnsDelta)
            : 1;
          entry.estimatedTurns += incTurns;
        }
      } else if (eventType === 'prompt.submitted' || eventType === 'tool.after') {
        entry.estimatedTurns += 1;
      }

      const isRetryErr =
        (eventType === 'test.result' && payload.passed === false) ||
        (eventType === 'tool.after' && typeof payload.exitCode === 'number' && payload.exitCode !== 0 && Boolean(payload.error || payload.stderr || payload.summary)) ||
        payload.isRework === true ||
        Boolean(evalRes && evalRes.blocked && evalRes.nextState && evalRes.nextState.breakerReason === 'file_oscillation');
      if (isRetryErr) {
        entry.reworkCount += 1;
        entry.reworkTurns += 1;
        if (deltaTokens > 0) {
          entry.reworkTokens += deltaTokens;
        }
      }

      if (evalRes && evalRes.routingRecommendation && evalRes.routingRecommendation.complexity) {
        entry.lastTier = evalRes.routingRecommendation.complexity;
      }
      entry.updatedAt = new Date().toISOString();
      store.updatedAt = entry.updatedAt;
      writeJsonAtomic(path.join(resolveHubDir(hubDir), 'cost-telemetry.json'), store);
      return { ok: true, duplicate: false, month: monthKey, entry };
    });
  } catch (err) {
    if (isReadonlyFsError(err)) {
      return { ok: false, degraded: true };
    }
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

function setProjectCostBudget(hubDir, projectId, projectName, budgetInput) {
  const rawMonthly = budgetInput.monthlyTokenBudget;
  let monthlyTokenBudget = null;
  if (rawMonthly !== null && rawMonthly !== undefined) {
    const parsed = Number(rawMonthly);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw httpError(400, 'monthlyTokenBudget 必须为正整数或 null');
    }
    monthlyTokenBudget = Math.round(parsed);
  }
  const softWarnRatio = budgetInput.softWarnRatio !== undefined ? Number(budgetInput.softWarnRatio) : DEFAULT_SOFT_WARN_RATIO;
  if (!Number.isFinite(softWarnRatio) || softWarnRatio <= 0 || softWarnRatio > 1) {
    throw httpError(400, 'softWarnRatio 必须在 (0, 1] 范围内');
  }
  const hardLimitRatio = budgetInput.hardLimitRatio !== undefined ? Number(budgetInput.hardLimitRatio) : Math.max(softWarnRatio, DEFAULT_HARD_LIMIT_RATIO);
  if (!Number.isFinite(hardLimitRatio) || hardLimitRatio < softWarnRatio || hardLimitRatio > 2) {
    throw httpError(400, 'hardLimitRatio 必须 >= softWarnRatio 且 <= 2');
  }

  const budget = {
    monthlyTokenBudget,
    softWarnRatio: Number(softWarnRatio.toFixed(4)),
    hardLimitRatio: Number(hardLimitRatio.toFixed(4)),
  };
  const monthKey = currentMonthKey(typeof budgetInput.month === 'string' ? budgetInput.month : null);

  return withRegistryLock(hubDir, () => {
    const store = readCostTelemetryStore(hubDir);
    store.projectBudgets[projectId] = budget;
    const entry = ensureMonthProjectEntry(store, monthKey, projectId, projectName || projectId);
    entry.budget = budget;
    entry.updatedAt = new Date().toISOString();
    store.updatedAt = entry.updatedAt;
    writeJsonAtomic(path.join(resolveHubDir(hubDir), 'cost-telemetry.json'), store);
    return { month: monthKey, budget, entry };
  });
}

function fallbackRecommendModelTier(taskContext = {}) {
  const files = Array.isArray(taskContext.targetFiles) ? taskContext.targetFiles : [];
  const filesCount = Number.isFinite(taskContext.filesCount) ? taskContext.filesCount : files.length;
  const reworkCount = Number.isFinite(taskContext.reworkCount) ? taskContext.reworkCount : 0;
  const lane = typeof taskContext.lane === 'string' ? taskContext.lane.toUpperCase() : '';
  if (lane === 'L' || filesCount > 5 || reworkCount >= 2) {
    return {
      complexity: 'L',
      recommendedModelTier: 'reasoning',
      tierLabel: '高阶推理模型 (Reasoning/Heavy)',
      downgradedBlocked: false,
      reasons: reworkCount >= 2 ? [`返工次数已达 ${reworkCount} 次，建议升级推理模型`] : ['多文件/高复杂度任务'],
    };
  }
  if (reworkCount === 0 && (lane === 'S' || filesCount <= 1)) {
    return {
      complexity: 'S',
      recommendedModelTier: 'light',
      tierLabel: '轻量快速模型 (Light/Fast)',
      downgradedBlocked: false,
      reasons: ['单文件微调且无返工'],
    };
  }
  return {
    complexity: 'M',
    recommendedModelTier: 'standard',
    tierLabel: '标准主力模型 (Standard)',
    downgradedBlocked: reworkCount > 0 && filesCount <= 1,
    reasons: reworkCount > 0 ? [`存在返工 (${reworkCount} 次)，禁止降级至 S 级`] : ['常规功能/修复任务'],
  };
}

function buildRoutingRecommendationForProject(project, stewardState, reworkCount, engine) {
  const touchedFiles = Array.isArray(stewardState?.touchedFiles) ? stewardState.touchedFiles : [];
  const churnLines = Number.isFinite(stewardState?.proxyMetrics?.churnLines) ? stewardState.proxyMetrics.churnLines : 0;
  let lane = null;
  if (project.canonicalPath && project.activeSlug) {
    const briefPath = path.join(project.canonicalPath, 'specs', 'active', project.activeSlug, 'brief.md');
    if (fs.existsSync(briefPath)) {
      try {
        const text = fs.readFileSync(briefPath, 'utf8');
        const m = /^\s*(?:[-*]\s*)?(?:风险等级|开发车道|lane)\s*[:：]\s*(S|M|L)\b/im.exec(text);
        if (m) lane = m[1].toLowerCase();
      } catch {
        // ignore
      }
    }
  }
  const taskContext = {
    targetFiles: touchedFiles,
    filesCount: touchedFiles.length,
    churnLines,
    reworkCount,
    lane,
  };
  if (engine && typeof engine.recommendModelTier === 'function') {
    return engine.recommendModelTier(taskContext);
  }
  return fallbackRecommendModelTier(taskContext);
}

function computeBudgetStatus(meteredTokens, budget) {
  const b = defaultBudgetConfig(budget);
  if (!b.monthlyTokenBudget || b.monthlyTokenBudget <= 0) {
    return {
      budget: b,
      budgetUsageRatio: null,
      budgetAlert: 'NONE',
      budgetWarning: false,
      budgetExceeded: false,
    };
  }
  const usageRatio = Number((meteredTokens / b.monthlyTokenBudget).toFixed(4));
  const alertLevel = usageRatio >= b.hardLimitRatio
    ? 'HARD_LIMIT'
    : usageRatio >= b.softWarnRatio
      ? 'SOFT_WARN'
      : 'NONE';
  return {
    budget: b,
    budgetUsageRatio: usageRatio,
    budgetAlert: alertLevel,
    budgetWarning: alertLevel === 'SOFT_WARN' || alertLevel === 'HARD_LIMIT',
    budgetExceeded: alertLevel === 'HARD_LIMIT',
  };
}

function buildCrossProjectCostSummary(hubDir, projectSummaries, monthKey = currentMonthKey(), engine = null) {
  const store = readCostTelemetryStore(hubDir);
  const monthProjects = (store.months[monthKey] && store.months[monthKey].projects) || {};
  const byProject = {};
  const budgetAlerts = [];
  let totalMeteredTokens = 0;
  let totalEstimatedTurns = 0;
  let totalReworkCount = 0;
  let totalReworkTurns = 0;
  let totalReworkTokens = 0;
  let totalTurnsForRatio = 0;
  let hardLimitAlertsCount = 0;

  for (const p of projectSummaries) {
    const raw = monthProjects[p.projectId] || {};
    const artifacts = p.existsOnDisk ? readProjectV2Artifacts(p.canonicalPath) : { stewardState: null };
    const st = artifacts.stewardState || null;
    const localRework = st && st.reworkAttribution && typeof st.reworkAttribution === 'object'
      ? st.reworkAttribution
      : null;

    const meteredTokens = Math.max(
      Number.isFinite(raw.meteredTokens) ? raw.meteredTokens : 0,
      p.contextCapacity && p.contextCapacity.mode === 'metered' && Number.isFinite(p.contextCapacity.tokensUsed)
        ? p.contextCapacity.tokensUsed
        : 0
    );
    const estimatedTurns = Math.max(
      Number.isFinite(raw.estimatedTurns) ? raw.estimatedTurns : 0,
      p.contextCapacity && p.contextCapacity.mode === 'estimated' && p.contextCapacity.proxyDetails
        ? (p.contextCapacity.proxyDetails.turns || 0)
        : 0
    );
    const reworkCount = Math.max(
      Number.isFinite(raw.reworkCount) ? raw.reworkCount : 0,
      localRework && Number.isFinite(localRework.reworkCount) ? localRework.reworkCount : 0
    );
    const reworkTurns = Math.max(
      Number.isFinite(raw.reworkTurns) ? raw.reworkTurns : 0,
      localRework && Number.isFinite(localRework.reworkTurns) ? localRework.reworkTurns : 0
    );
    const reworkTokens = Math.max(
      Number.isFinite(raw.reworkTokens) ? raw.reworkTokens : 0,
      localRework && Number.isFinite(localRework.reworkTokens) ? localRework.reworkTokens : 0
    );

    const effectiveTurns = Math.max(
      estimatedTurns,
      p.contextCapacity && p.contextCapacity.proxyDetails ? (p.contextCapacity.proxyDetails.turns || 0) : 0,
      localRework && Number.isFinite(localRework.totalTurns) ? localRework.totalTurns : 0
    );
    let reworkRatio = 0;
    if (meteredTokens > 0 && reworkTokens > 0) {
      reworkRatio = Number(Math.max(0, Math.min(1, reworkTokens / meteredTokens)).toFixed(4));
    } else if (effectiveTurns > 0 && reworkTurns > 0) {
      reworkRatio = Number(Math.max(0, Math.min(1, reworkTurns / effectiveTurns)).toFixed(4));
    } else if (localRework && Number.isFinite(localRework.reworkRatio)) {
      reworkRatio = localRework.reworkRatio;
    }

    const budgetInfo = computeBudgetStatus(
      meteredTokens,
      store.projectBudgets[p.projectId] || raw.budget || null
    );
    const routingRecommendation = buildRoutingRecommendationForProject(p, st, reworkCount, engine);

    if (budgetInfo.budgetWarning) {
      if (budgetInfo.budgetExceeded) hardLimitAlertsCount += 1;
      budgetAlerts.push({
        projectId: p.projectId,
        name: p.name,
        level: budgetInfo.budgetAlert,
        meteredTokens,
        monthlyTokenBudget: budgetInfo.budget.monthlyTokenBudget,
        usageRatio: budgetInfo.budgetUsageRatio,
      });
    }

    totalMeteredTokens += meteredTokens;
    totalEstimatedTurns += estimatedTurns;
    totalReworkCount += reworkCount;
    totalReworkTurns += reworkTurns;
    totalReworkTokens += reworkTokens;
    totalTurnsForRatio += effectiveTurns;

    const projTelemetry = {
      projectId: p.projectId,
      name: p.name,
      month: monthKey,
      mode: meteredTokens > 0 ? 'metered' : 'estimated',
      meteredTokens,
      estimatedTurns,
      reworkCount,
      reworkTurns,
      reworkTokens,
      reworkRatio,
      ...budgetInfo,
      routingRecommendation,
    };
    byProject[p.projectId] = projTelemetry;
    p.costTelemetry = projTelemetry;
    p.budgetAlert = budgetInfo.budgetAlert;
    p.routingRecommendation = routingRecommendation;
  }

  let totalReworkRatio = 0;
  if (totalMeteredTokens > 0 && totalReworkTokens > 0) {
    totalReworkRatio = Number(Math.max(0, Math.min(1, totalReworkTokens / totalMeteredTokens)).toFixed(4));
  } else if (totalTurnsForRatio > 0 && totalReworkTurns > 0) {
    totalReworkRatio = Number(Math.max(0, Math.min(1, totalReworkTurns / totalTurnsForRatio)).toFixed(4));
  }

  return {
    schemaVersion: COST_TELEMETRY_SCHEMA_VERSION,
    month: monthKey,
    totalMeteredTokens,
    totalEstimatedTurns,
    totalReworkCount,
    totalReworkTurns,
    totalReworkTokens,
    reworkRatio: totalReworkRatio,
    budgetAlertsCount: budgetAlerts.length,
    hardLimitAlertsCount,
    budgetAlerts,
    projects: byProject,
  };
}

function readProjectSummaryEntry(project, focusedProjectId) {
  const targetDir = project.canonicalPath;
  const existsOnDisk = Boolean(targetDir && fs.existsSync(targetDir));
  let stage = 1;
  let stageLabel = '1: 需求讨论';
  let activeSlug = project.activeSlug || '';
  let configRaw = null;
  let artifacts = { stewardInbox: null, stewardState: null, versionLockSummary: null, dbSnapshots: [] };

  if (existsOnDisk) {
    configRaw = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'), { rejectSymlink: true });
    artifacts = readProjectV2Artifacts(targetDir);
    const mp = readJsonSafe(path.join(targetDir, '.dev-coach', 'milestone-progress.json'), { rejectSymlink: true });
    if (mp && typeof mp.slug === 'string' && mp.slug.trim()) {
      activeSlug = mp.slug.trim();
    }
    try {
      const snap = getStatusSnapshot(targetDir);
      stage = snap.stage;
      stageLabel = snap.stageLabel;
      if (!activeSlug && snap.activeChange && snap.activeChange.slug) {
        activeSlug = snap.activeChange.slug;
      }
    } catch {
      // ignore snapshot failure for unreachable project
    }
  }

  const pendingGuidance = Array.isArray(artifacts.stewardInbox && artifacts.stewardInbox.pending)
    ? artifacts.stewardInbox.pending.filter((g) => g && g.status !== 'resolved')
    : [];
  const contextCapacity = computeContextCapacity(targetDir, artifacts.stewardState, configRaw);

  return {
    projectId: project.projectId,
    name: project.name,
    canonicalPath: project.canonicalPath,
    mode: project.mode,
    adapters: project.adapters,
    category: project.category,
    activeSlug,
    stage,
    stageLabel,
    isFocused: project.projectId === focusedProjectId,
    existsOnDisk,
    activeWorktrees: project.activeWorktrees || [],
    pet: project.pet,
    contextCapacity,
    unreadGuidanceCount: pendingGuidance.length,
    purityState: (artifacts.stewardState && artifacts.stewardState.purityState) || 'IDLE_UNBOUND',
    latestHandoffPath: (artifacts.stewardState && artifacts.stewardState.latestHandoffPath) || null,
    updatedAt: project.updatedAt,
  };
}

function buildHubSummary(hubDir, state, options = {}) {
  const reg = readRegistry(hubDir);
  const projects = reg.projects.map((p) => readProjectSummaryEntry(p, state.focusedProjectId));
  const monthKey = typeof options.month === 'string' && MONTH_KEY_RE.test(options.month)
    ? options.month
    : currentMonthKey();
  const costTelemetry = buildCrossProjectCostSummary(
    hubDir,
    projects,
    monthKey,
    options.stewardEngine || (cachedStewardEngine || null)
  );
  const focused = projects.find((p) => p.projectId === state.focusedProjectId) || projects[0] || null;
  let alertsCount = costTelemetry.budgetAlertsCount;
  let blockedCount = 0;
  for (const p of projects) {
    alertsCount += p.unreadGuidanceCount;
    if (p.pet && (p.pet.state === 'blocked' || p.pet.state === 'warning')) {
      if (p.pet.state === 'blocked') blockedCount += 1;
    }
  }
  return {
    ok: true,
    protocolVersion: HUB_PROTOCOL_VERSION,
    pid: process.pid,
    port: state.boundPort,
    focusedProjectId: state.focusedProjectId,
    focusedWorktreeId: state.focusedWorktreeId,
    totalProjects: projects.length,
    alertsCount,
    blockedCount,
    contextCapacity: focused ? focused.contextCapacity : defaultContextCapacity(),
    budgetAlerts: costTelemetry.budgetAlerts,
    costTelemetry,
    projects,
  };
}

function resolveProjectTarget(hubDir, projectId, worktreeId = null) {
  const reg = readRegistry(hubDir);
  const project = reg.projects.find((p) => p.projectId === projectId);
  if (!project) {
    throw httpError(404, `未找到项目: ${projectId}`);
  }
  let targetPath = project.canonicalPath;
  let worktree = null;
  if (worktreeId) {
    worktree = (project.activeWorktrees || []).find((w) => w.worktreeId === worktreeId) || null;
    if (!worktree) {
      throw httpError(404, `未找到 Worktree: ${worktreeId}`);
    }
    targetPath = worktree.canonicalPath;
  }
  return { project, worktree, targetPath };
}

function resolveFocusedRoot(hubDir, state) {
  if (!state.focusedProjectId) return null;
  const reg = readRegistry(hubDir);
  const project = reg.projects.find((p) => p.projectId === state.focusedProjectId);
  if (!project) return null;
  if (state.focusedWorktreeId) {
    const wt = (project.activeWorktrees || []).find((w) => w.worktreeId === state.focusedWorktreeId);
    if (wt && wt.canonicalPath && fs.existsSync(wt.canonicalPath)) {
      return { project, worktree: wt, root: wt.canonicalPath };
    }
  }
  if (!fs.existsSync(project.canonicalPath)) {
    return null;
  }
  return { project, worktree: null, root: project.canonicalPath };
}

function renderStewardInboxMd(inbox) {
  const pending = Array.isArray(inbox?.pending) ? inbox.pending : [];
  const activePending = pending.filter((c) => c && c.status !== 'resolved');
  const lines = [
    '# Dev Coach Context Steward Inbox',
    '',
    `- projectId: ${inbox?.projectId || 'unknown'}`,
    `- pendingCount: ${activePending.length}`,
    '',
  ];
  if (activePending.length === 0) {
    lines.push('当前暂无待处理的管家提醒。', '');
    return lines.join('\n');
  }
  for (const card of activePending) {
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
    if (card.resumePrompt) lines.push(`- resumePrompt: ${card.resumePrompt}`);
    lines.push('');
  }
  return lines.join('\n');
}

function getAnnotationFilePath(projectRoot, slug) {
  return path.join(projectRoot, '.dev-coach', 'annotations', `${slug}.json`);
}

function readProjectPreviewAnnotations(projectRoot, slug) {
  const raw = readJsonSafe(getAnnotationFilePath(projectRoot, slug), { rejectSymlink: true });
  return Array.isArray(raw && raw.annotations) ? raw.annotations : [];
}

function saveProjectPreviewAnnotation(execCwd, projectId, worktreeId, slug, scrubbedBody) {
  const rawNote = typeof scrubbedBody.note === 'string'
    ? scrubbedBody.note
    : typeof scrubbedBody.comment === 'string'
      ? scrubbedBody.comment
      : typeof scrubbedBody.text === 'string'
        ? scrubbedBody.text
        : '';
  const cleanNote = rawNote.trim();
  if (!cleanNote) {
    throw httpError(400, '批注内容 (note) 不能为空');
  }

  const nowIso = new Date().toISOString();
  const rand = Math.random().toString(36).slice(2, 8);
  const annotationId = `ann_${Date.now().toString(36)}_${rand}`;
  const guidanceId = `gd_${Date.now().toString(36)}_${rand}`;

  const x = Number.isFinite(Number(scrubbedBody.x)) ? Number(Number(scrubbedBody.x).toFixed(2)) : 0;
  const y = Number.isFinite(Number(scrubbedBody.y)) ? Number(Number(scrubbedBody.y).toFixed(2)) : 0;
  const width = Number.isFinite(Number(scrubbedBody.width)) ? Number(Number(scrubbedBody.width).toFixed(2)) : null;
  const height = Number.isFinite(Number(scrubbedBody.height)) ? Number(Number(scrubbedBody.height).toFixed(2)) : null;
  const selector =
    typeof scrubbedBody.selector === 'string' && scrubbedBody.selector.trim()
      ? scrubbedBody.selector.trim().slice(0, 160)
      : 'preview-canvas';
  const elementText =
    typeof scrubbedBody.elementText === 'string' ? scrubbedBody.elementText.trim().slice(0, 160) : '';
  const viewport = scrubbedBody.viewport && typeof scrubbedBody.viewport === 'object' ? scrubbedBody.viewport : null;

  const annotation = {
    id: annotationId,
    slug,
    x,
    y,
    width,
    height,
    selector,
    elementText,
    viewport,
    note: cleanNote,
    status: 'open',
    createdAt: nowIso,
    guidanceId,
  };

  const coordText = `x=${x}, y=${y}`;
  const guidanceCard = {
    guidanceId,
    guardId: 'G2_SPEC_DRIFT',
    code: 'VISUAL_ANNOTATION',
    severity: 'info',
    blocked: false,
    createdAt: nowIso,
    title: `原型视觉批注 (${slug}): ${cleanNote.slice(0, 60)}`,
    plainReason: `用户在预览区域 (${selector}, ${coordText}) 留下批注：${cleanNote}`,
    choices: [
      { key: 'A', label: '按批注局部调整原型并重新确认 (推荐)', action: 'dismiss' },
      { key: 'B', label: '将此视觉建议记入需求池 (backlog.md)', action: 'append_backlog' },
      { key: 'C', label: '忽略此条批注', action: 'dismiss' },
    ],
    resumePrompt: `请依据用户对 ${slug} 预览区 (${selector}, ${coordText}) 的视觉批注做局部精准修改（禁止整页推倒重写）：${cleanNote}`,
    status: 'unread',
    projectId,
    metadata: {
      source: 'PP-05',
      slug,
      annotationId,
      x,
      y,
      selector,
      note: cleanNote,
    },
  };

  const lockPath = path.join(execCwd, '.dev-coach', '.state.lock');
  let annotations = [];
  withFileLock(lockPath, () => {
    const annotPath = getAnnotationFilePath(execCwd, slug);
    const prevAnnot = readJsonSafe(annotPath, { rejectSymlink: true });
    const prevList = Array.isArray(prevAnnot && prevAnnot.annotations) ? prevAnnot.annotations.slice() : [];
    prevList.push(annotation);
    annotations = prevList.slice(-100);
    writeJsonAtomic(annotPath, {
      schemaVersion: 1,
      slug,
      updatedAt: nowIso,
      annotations,
    });
    appendInboxCardsToProject(execCwd, projectId, worktreeId, [guidanceCard]);
  });

  return { annotation, guidanceCard, annotations };
}

function appendInboxCardsToProject(execCwd, projectId, worktreeId, cards) {
  if (!Array.isArray(cards) || cards.length === 0) return;
  const inboxPath = path.join(execCwd, '.dev-coach', 'steward-inbox.json');
  const inboxMdPath = path.join(execCwd, '.dev-coach', 'steward-inbox.md');
  const existing = readJsonSafe(inboxPath, { rejectSymlink: true }) || {
    schemaVersion: 2,
    projectId,
    worktreeId,
    pending: [],
  };
  const pending = Array.isArray(existing.pending) ? existing.pending.slice() : [];
  for (const card of cards) {
    if (!card || !card.guidanceId) continue;
    const idx = pending.findIndex((item) => item && item.guidanceId === card.guidanceId);
    if (idx >= 0) pending[idx] = card;
    else pending.push(card);
  }
  const nextInbox = {
    schemaVersion: 2,
    projectId: existing.projectId || projectId,
    worktreeId: existing.worktreeId ?? worktreeId,
    pending: pending.slice(-50),
  };
  writeJsonAtomic(inboxPath, nextInbox);
  fs.writeFileSync(inboxMdPath, renderStewardInboxMd(nextInbox), 'utf8');
}

function createHubHandoffArtifact(execCwd, stewardState, engine, { slug = '', reason = '' } = {}) {
  const mp = readJsonSafe(path.join(execCwd, '.dev-coach', 'milestone-progress.json'), { rejectSymlink: true });
  const effectiveSlug = slug || (mp && typeof mp.slug === 'string' && mp.slug.trim()) || 'workspace';
  let checkpointTag = null;
  const cpScript = resolveToolScript(execCwd, 'checkpoint.mjs');
  if (cpScript && fs.existsSync(cpScript)) {
    try {
      execFileSync(process.execPath, [cpScript, 'save', `交接前自动存档 (${effectiveSlug})`], {
        cwd: execCwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      try {
        execFileSync(process.execPath, [cpScript, 'save', `交接前自动存档 (${effectiveSlug})`, '--fallback-backup', '--json'], {
          cwd: execCwd,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch {
        // best-effort checkpoint
      }
    }
    const cps = readJsonSafe(path.join(execCwd, '.dev-coach', 'checkpoints.json'), { allowArray: true });
    if (Array.isArray(cps) && cps.length > 0) {
      checkpointTag = cps[cps.length - 1]?.tag || null;
    }
  }
  const cfg = readJsonSafe(path.join(execCwd, '.dev-coach', 'config.json'), { rejectSymlink: true }) || {};
  const completedTasks = [];
  const remainingTasks = [];
  const verifiedFiles = Array.isArray(stewardState?.touchedFiles) ? [...stewardState.touchedFiles] : [];
  if (mp && Array.isArray(mp.tasks)) {
    for (const t of mp.tasks) {
      if (!t) continue;
      const label = `${t.id || 'T'}: ${t.title || ''}`.trim();
      if (t.status === 'done') completedTasks.push(label);
      else remainingTasks.push(label);
      if (Array.isArray(t.files)) {
        for (const f of t.files) {
          if (typeof f === 'string' && !verifiedFiles.includes(f)) verifiedFiles.push(f);
        }
      }
    }
  }
  const doc = engine && typeof engine.buildHandoffDocument === 'function'
    ? engine.buildHandoffDocument({
        slug: effectiveSlug,
        projectName: cfg.projectName || path.basename(execCwd),
        purityState: stewardState?.purityState || 'IDLE_UNBOUND',
        waveInfo: mp ? `Wave ${mp.currentWave || 1}/${mp.totalWaves || 1} (${mp.completionPercent || 0}%)` : '当前切片阶段',
        completedTasks,
        remainingTasks,
        verifiedFiles,
        checkpointTag,
        reason,
      })
    : {
        markdown: `# 会话交接简报 (${effectiveSlug})\n\n- 原因: ${reason}\n`,
        starterPrompt: `请继续项目 ${effectiveSlug}。`,
      };
  const safeSlug = effectiveSlug.replace(/[^a-zA-Z0-9._-]/g, '-');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const relPath = `.dev-coach/handoffs/${safeSlug}-${stamp}.md`;
  const absPath = path.join(execCwd, relPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, doc.markdown, 'utf8');
  return { handoffPath: relPath, starterPrompt: doc.starterPrompt, checkpointTag };
}

function normalizeScopeCheckResult(parsed) {
  const sc =
    parsed && parsed.scopeCheck && typeof parsed.scopeCheck === 'object'
      ? parsed.scopeCheck
      : (parsed && typeof parsed === 'object' ? parsed : {});
  const outOfScopeFiles = Array.isArray(sc.outOfScopeFiles)
    ? sc.outOfScopeFiles.filter((f) => typeof f === 'string' && f.trim())
    : [];
  const forbiddenViolations = Array.isArray(sc.forbiddenViolations)
    ? sc.forbiddenViolations
        .map((v) => {
          if (typeof v === 'string') return v.trim();
          if (v && typeof v === 'object') {
            const file = typeof v.file === 'string' ? v.file.trim() : '';
            const rule = typeof v.matchedRule === 'string' ? v.matchedRule.trim() : '';
            if (file && rule) return `${file} [${rule}]`;
            if (file) return file;
            if (rule) return rule;
          }
          return '';
        })
        .filter(Boolean)
    : [];
  return { outOfScopeFiles, forbiddenViolations };
}

function collectHubEvalContext(targetDir, scrubbedEvent, stewardState) {
  const config = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'), { rejectSymlink: true }) || null;
  const mp = readJsonSafe(path.join(targetDir, '.dev-coach', 'milestone-progress.json'), { rejectSymlink: true });
  let activeSlug = mp && typeof mp.slug === 'string' ? mp.slug.trim() : '';
  if (!activeSlug) {
    const activeDir = path.join(targetDir, 'specs', 'active');
    if (fs.existsSync(activeDir)) {
      try {
        const dirs = fs.readdirSync(activeDir, { withFileTypes: true }).filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
        if (dirs.length > 0) activeSlug = dirs[0].name;
      } catch {
        // ignore
      }
    }
  }
  const context = {
    projectRoot: targetDir,
    config,
    activeSlug,
    lane: null,
    scopeCheck: null,
    qaCheck: null,
    applyApproved: false,
  };
  if (activeSlug) {
    const briefPath = path.join(targetDir, 'specs', 'active', activeSlug, 'brief.md');
    if (fs.existsSync(briefPath)) {
      try {
        const briefText = fs.readFileSync(briefPath, 'utf8');
        const laneMatch = /^\s*(?:[-*]\s*)?(?:风险等级|开发车道|lane)\s*[:：]\s*(S|M|L)\b/im.exec(briefText);
        if (laneMatch) context.lane = laneMatch[1].toLowerCase();
      } catch {
        // ignore
      }
    }
  }
  if (
    activeSlug &&
    (scrubbedEvent.eventType === 'file.edited' || scrubbedEvent.eventType === 'tool.after') &&
    fs.existsSync(path.join(targetDir, 'specs', 'active', activeSlug, 'plan.md'))
  ) {
    const scPath = resolveToolScript(targetDir, 'spec-check.mjs');
    if (scPath && fs.existsSync(scPath)) {
      try {
        const out = execFileSync(process.execPath, [scPath, activeSlug, '--check-scope', '--target', targetDir, '--json'], {
          cwd: targetDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const parsed = JSON.parse(out || '{}');
        context.scopeCheck = normalizeScopeCheckResult(parsed);
      } catch (err) {
        if (err && err.stdout) {
          try {
            const parsed = JSON.parse(String(err.stdout));
            context.scopeCheck = normalizeScopeCheckResult(parsed);
          } catch {
            // ignore
          }
        }
      }
    }
  }
  if (stewardState && stewardState.purityState === 'QA_READONLY_LOCKED' && scrubbedEvent.eventType === 'session.idle') {
    const qaPath = resolveToolScript(targetDir, 'qa-check.mjs');
    if (qaPath && fs.existsSync(qaPath)) {
      try {
        const out = execFileSync(process.execPath, [qaPath, '--require-pass', '--target', targetDir, '--json'], {
          cwd: targetDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const parsed = JSON.parse(out || '{}');
        const openP0Count = Number.isFinite(parsed.p0Count)
          ? parsed.p0Count
          : Number.isFinite(parsed.openP0Count)
            ? parsed.openP0Count
            : 0;
        context.qaCheck = { passed: parsed.ok !== false, openP0Count };
      } catch (err) {
        let openP0Count = 1;
        if (err && err.stdout) {
          try {
            const parsed = JSON.parse(String(err.stdout));
            openP0Count = Number.isFinite(parsed.p0Count)
              ? parsed.p0Count
              : Number.isFinite(parsed.openP0Count)
                ? parsed.openP0Count
                : 1;
          } catch {
            openP0Count = 1;
          }
        }
        context.qaCheck = { passed: false, openP0Count };
      }
    } else {
      context.qaCheck = { passed: false, openP0Count: 1 };
    }

    if (activeSlug && context.qaCheck && context.qaCheck.passed && (Number(context.qaCheck.openP0Count) || 0) === 0) {
      const scPath = resolveToolScript(targetDir, 'spec-check.mjs');
      if (scPath && fs.existsSync(scPath)) {
        try {
          const out = execFileSync(
            process.execPath,
            [scPath, activeSlug, '--stage', 'apply', '--require-approved', '--target', targetDir, '--json'],
            {
              cwd: targetDir,
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'pipe'],
            }
          );
          const parsed = JSON.parse(out || '{}');
          context.applyApproved = parsed.ok !== false;
        } catch {
          context.applyApproved = false;
        }
      }
    }
  }
  return context;
}

function executeSafeLocalAction(execCwd, body, stewardState = null, engine = null) {
  const actionId = typeof body.actionId === 'string' ? body.actionId.trim() : '';
  const choiceKey = typeof body.choiceKey === 'string' ? body.choiceKey.trim().toUpperCase() : 'DISMISS';
  const guardId = typeof body.guardId === 'string' ? body.guardId.trim() : '';
  const params = body.params && typeof body.params === 'object' ? body.params : {};

  if (actionId === 'append_backlog') {
    const backlogPath = path.join(execCwd, 'specs', 'backlog.md');
    fs.mkdirSync(path.dirname(backlogPath), { recursive: true });
    const note = typeof params.note === 'string' && params.note.trim()
      ? params.note.trim()
      : `来自管家 ${guardId || 'Steward'} 记入待办 (${new Date().toISOString()})`;
    const existing = fs.existsSync(backlogPath) ? fs.readFileSync(backlogPath, 'utf8') : '# 需求池 (Backlog)\n\n';
    const next = `${existing.trimEnd()}\n- [ ] ${note}\n`;
    fs.writeFileSync(backlogPath, next, 'utf8');
    return { action: 'append_backlog', backlogPath };
  }

  if (actionId === 'worktree_create' || actionId === 'create_worktree') {
    const slug = typeof params.slug === 'string' && isValidSlug(params.slug.trim())
      ? params.slug.trim()
      : `wt-${Date.now().toString(36)}`;
    const headCheck = tryGit(execCwd, ['rev-parse', '--verify', 'HEAD']);
    if (!headCheck.ok) {
      execFileSync(process.execPath, [resolveToolScript(execCwd, 'checkpoint.mjs'), 'save', '创建并行分支前初始化基线'], {
        cwd: execCwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }
    const wtOut = execFileSync(process.execPath, [resolveToolScript(execCwd, 'worktree.mjs'), 'create', '--slug', slug, '--json'], {
      cwd: execCwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { action: 'worktree_create', slug, output: JSON.parse(wtOut || '{}') };
  }

  if (actionId === 'checkpoint_save') {
    const label = typeof params.label === 'string' && params.label.trim() ? params.label.trim().slice(0, 120) : '管家自动保护点';
    const cpScript = resolveToolScript(execCwd, 'checkpoint.mjs');
    try {
      execFileSync(process.execPath, [cpScript, 'save', '--', label], {
        cwd: execCwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      execFileSync(process.execPath, [cpScript, 'save', label, '--fallback-backup', '--json'], {
        cwd: execCwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }
    return { action: 'checkpoint_save', label };
  }

  if (actionId === 'checkpoint_restore') {
    let tag = typeof params.rollbackTag === 'string' ? params.rollbackTag.trim() : '';
    if (!tag) {
      const cps = readJsonSafe(path.join(execCwd, '.dev-coach', 'checkpoints.json'), { allowArray: true });
      if (Array.isArray(cps) && cps.length > 0) {
        tag = cps[cps.length - 1]?.tag || '';
      }
    }
    if (!/^devcoach-cp-\d+$/.test(tag)) {
      throw httpError(400, '非法的回退检查点编号');
    }
    execFileSync(process.execPath, [resolveToolScript(execCwd, 'checkpoint.mjs'), 'restore', tag], {
      cwd: execCwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { action: 'checkpoint_restore', tag };
  }

  if (actionId === 'handoff_create') {
    const artifact = createHubHandoffArtifact(execCwd, stewardState, engine, {
      slug: typeof params.slug === 'string' ? params.slug.trim() : '',
      reason: `桌宠/看板操作触发交接 (${guardId || 'Steward'} ${choiceKey})`,
    });
    if (stewardState && typeof stewardState === 'object') {
      stewardState.latestHandoffPath = artifact.handoffPath;
    }
    return { action: 'handoff_create', ...artifact };
  }

  return { action: actionId || choiceKey.toLowerCase(), applied: true };
}

const HUB_DASHBOARD_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Dev Coach Shared Board · 多项目总看板</title>
  <style>
    :root {
      --bg: #f3f6fb;
      --card: #ffffff;
      --text: #182230;
      --muted: #5e6c84;
      --line: #e2e8f0;
      --primary: #2563eb;
      --primary-soft: #eff6ff;
      --ok: #16a34a;
      --ok-soft: #dcfce7;
      --warn: #d97706;
      --warn-soft: #fef3c7;
      --danger: #dc2626;
      --danger-soft: #fee2e2;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
    header { background: var(--card); border-bottom: 1px solid var(--line); padding: 14px 24px; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
    .brand { font-size: 18px; font-weight: 700; display: flex; align-items: center; gap: 10px; }
    .pill { font-size: 12px; padding: 2px 10px; border-radius: 999px; background: var(--primary-soft); color: var(--primary); font-weight: 600; }
    main { max-width: 1280px; margin: 20px auto; padding: 0 16px 40px; display: grid; gap: 18px; }
    .grid-main { display: grid; grid-template-columns: 1.3fr 1fr; gap: 18px; align-items: start; }
    @media (max-width: 960px) { .grid-main { grid-template-columns: 1fr; } }
    .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 18px 20px; box-shadow: 0 1px 2px rgba(16, 24, 40, 0.04); }
    h2 { margin: 0 0 12px; font-size: 16px; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .proj-card { border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; margin-bottom: 10px; background: #fafcff; }
    .proj-card.focused { border-color: var(--primary); background: var(--primary-soft); }
    .wt-lane { border-left: 3px solid var(--primary); margin: 8px 0 0 10px; padding: 6px 10px; background: #fff; border-radius: 6px; font-size: 12px; }
    .badge { font-size: 12px; padding: 2px 8px; border-radius: 999px; font-weight: 600; }
    .badge.ok, .badge.celebrating { background: var(--ok-soft); color: var(--ok); }
    .badge.guarding { background: var(--primary-soft); color: var(--primary); }
    .badge.warning, .badge.SOFT_WARN { background: var(--warn-soft); color: var(--warn); }
    .badge.blocked, .badge.HARD_ROTATE { background: var(--danger-soft); color: var(--danger); }
    .badge.sleeping, .badge.idle { background: #f1f5f9; color: var(--muted); }
    .bar { height: 8px; background: #e2e8f0; border-radius: 999px; overflow: hidden; margin: 8px 0; }
    .bar > div { height: 100%; background: var(--primary); transition: width 0.2s; }
    button { padding: 6px 12px; border-radius: 8px; border: 1px solid transparent; background: var(--primary); color: #fff; font-size: 12px; font-weight: 600; cursor: pointer; }
    button.ghost { background: #fff; color: var(--text); border-color: var(--line); }
    .feed { max-height: 280px; overflow-y: auto; display: grid; gap: 6px; }
    .feed-item { border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; font-size: 12px; background: #f8fafc; }
    .muted { color: var(--muted); font-size: 12px; }
    .pet-panel { border: 1px dashed var(--line); border-radius: 10px; padding: 14px; background: #fafcff; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span>🧭 Dev Coach 多项目共享总看板 (Hub v2)</span>
      <span class="pill" id="hubSummaryPill">连接中...</span>
    </div>
    <div class="row">
      <span class="muted" id="sseStatus">SSE 连接中...</span>
      <button class="ghost" onclick="refreshAll()">立即刷新</button>
    </div>
  </header>

  <main>
    <section class="card">
      <div class="row">
        <h2 style="margin: 0;">🧠 上下文脑容量水位 (Context Capacity HUD)</h2>
        <span class="badge idle" id="capacityBadge">GREEN</span>
      </div>
      <div class="muted" id="capacityDetail" style="margin-top: 6px;">模式: estimated · 0%</div>
      <div class="bar"><div id="capacityBar" style="width: 0%"></div></div>
      <div class="muted" id="costTelemetrySummary" style="margin-top: 8px;">月度成本遥测: 0 metered tokens · 0 估算轮次 · 返工 0 次</div>
    </section>

    <div class="grid-main">
      <section class="card">
        <h2>🗂️ 已注册项目与并行 Worktree 泳道</h2>
        <div id="projectsList"><p class="muted">加载中...</p></div>
      </section>

      <section class="card">
        <h2>🐾 专属项目桌宠与管家占位面板</h2>
        <div id="petPanel" class="pet-panel">
          <div class="muted">正在同步当前焦点项目桌宠状态...</div>
        </div>
        <h2 style="margin-top: 16px;">📡 实时事件流 (SSE)</h2>
        <div id="sseFeed" class="feed"><p class="muted">等待跨 Agent 事件...</p></div>
      </section>
    </div>
  </main>

  <script>
    function escapeHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    async function focusProject(projectId, worktreeId) {
      await fetch('/api/hub/projects/' + encodeURIComponent(projectId) + '/focus', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ worktreeId: worktreeId || null })
      });
      await refreshAll();
    }

    function renderSummary(summary) {
      document.getElementById('hubSummaryPill').textContent =
        '项目 ' + (summary.totalProjects || 0) + ' · 告警 ' + (summary.alertsCount || 0) + ' · 阻断 ' + (summary.blockedCount || 0);
      const cc = summary.contextCapacity || { mode: 'estimated', ratio: 0, badge: 'GREEN', confidence: 'estimated' };
      const pct = Math.max(0, Math.min(100, Math.round((cc.ratio || 0) * 100)));
      const badgeEl = document.getElementById('capacityBadge');
      badgeEl.className = 'badge ' + escapeHtml(cc.badge || 'GREEN');
      badgeEl.textContent = cc.badge || 'GREEN';
      document.getElementById('capacityDetail').textContent =
        '模式: ' + (cc.confidence || cc.mode || 'estimated') + ' · 占用: ' + pct + '%';
      document.getElementById('capacityBar').style.width = pct + '%';
      const ct = summary.costTelemetry || {};
      const costEl = document.getElementById('costTelemetrySummary');
      if (costEl) {
        const alertCnt = ct.budgetAlertsCount || 0;
        costEl.textContent =
          '月度成本 (' + (ct.month || '-') + '): ' +
          (ct.totalMeteredTokens || 0) + ' metered tokens · ' +
          (ct.totalEstimatedTurns || 0) + ' 估算轮次 · 返工 ' +
          (ct.totalReworkCount || 0) + ' 次' +
          (alertCnt > 0 ? ' · ⚠️ 预算告警 ' + alertCnt + ' 项' : '');
      }

      const listEl = document.getElementById('projectsList');
      const projects = Array.isArray(summary.projects) ? summary.projects : [];
      if (!projects.length) {
        listEl.innerHTML = '<p class="muted">暂无已注册项目（可使用 --project 或 /dc-init 绑定项目）。</p>';
        return;
      }
      listEl.innerHTML = projects.map((p) => {
        const pet = p.pet || { personaId: 'coach-core-spark', state: 'sleeping' };
        const wts = Array.isArray(p.activeWorktrees) ? p.activeWorktrees : [];
        const wtHtml = wts.map((w) =>
          '<div class="wt-lane row">' +
            '<span>🌿 ' + escapeHtml(w.slug || w.worktreeId) + ' (' + escapeHtml(w.branch || '-') + ')</span>' +
            '<button class="ghost" data-focus-project="' + escapeHtml(p.projectId) + '" data-focus-worktree="' + escapeHtml(w.worktreeId) + '">聚焦此分支</button>' +
          '</div>'
        ).join('');
        const tierBadge = p.routingRecommendation && p.routingRecommendation.complexity
          ? ' · 建议模型: ' + escapeHtml(p.routingRecommendation.complexity + ' (' + (p.routingRecommendation.recommendedModelTier || 'standard') + ')')
          : '';
        const budgetTag = p.budgetAlert && p.budgetAlert !== 'NONE'
          ? ' · <span class="badge ' + (p.budgetAlert === 'HARD_LIMIT' ? 'HARD_ROTATE' : 'SOFT_WARN') + '">' + escapeHtml(p.budgetAlert) + '</span>'
          : '';
        return '<div class="proj-card' + (p.isFocused ? ' focused' : '') + '">' +
          '<div class="row">' +
            '<div><strong>' + escapeHtml(p.name) + '</strong> <span class="muted">(' + escapeHtml(p.projectId) + ')</span></div>' +
            '<div><span class="badge ' + escapeHtml(pet.state) + '">' + escapeHtml(pet.personaId) + ' · ' + escapeHtml(pet.state) + '</span> ' +
            '<button class="ghost" data-focus-project="' + escapeHtml(p.projectId) + '" data-focus-worktree="">' + (p.isFocused ? '当前焦点' : '设为焦点') + '</button></div>' +
          '</div>' +
          '<div class="muted" style="margin-top:4px;">路径: ' + escapeHtml(p.canonicalPath) + ' · ' + escapeHtml(p.stageLabel || '') + tierBadge + budgetTag + '</div>' +
          wtHtml +
        '</div>';
      }).join('');
    }

    document.addEventListener('click', (ev) => {
      const target = ev.target;
      if (!target || typeof target.closest !== 'function') return;
      const btn = target.closest('[data-focus-project]');
      if (btn) {
        const pid = btn.getAttribute('data-focus-project');
        const wid = btn.getAttribute('data-focus-worktree') || null;
        focusProject(pid, wid).catch(() => {});
      }
    });

    async function refreshPetState() {
      if (window.dcPetWidget && typeof window.dcPetWidget.refresh === 'function') {
        await window.dcPetWidget.refresh();
        return;
      }
      const res = await fetch('/api/pet/state');
      const data = await res.json();
      const pet = data.pet || { personaId: 'coach-core-spark', state: 'sleeping' };
      const pending = Array.isArray(data.pendingGuidance) ? data.pendingGuidance : [];
      document.getElementById('petPanel').innerHTML =
        '<div class="row"><strong>' + escapeHtml(pet.personaId) + '</strong><span class="badge ' + escapeHtml(pet.state) + '">' + escapeHtml(pet.state) + '</span></div>' +
        '<div class="muted" style="margin-top:6px;">焦点项目: ' + escapeHtml(data.projectId || '未绑定') + ' · 待处理管家提醒: ' + pending.length + ' 条</div>';
    }

    async function refreshAll() {
      const res = await fetch('/api/hub/summary');
      const summary = await res.json();
      renderSummary(summary);
      await refreshPetState();
    }

    function appendFeed(label, payload) {
      const feed = document.getElementById('sseFeed');
      if (feed.querySelector('p')) feed.innerHTML = '';
      const item = document.createElement('div');
      item.className = 'feed-item';
      item.textContent = '[' + new Date().toLocaleTimeString() + '] ' + label + ' ' + JSON.stringify(payload || {});
      feed.prepend(item);
      while (feed.children.length > 30) {
        feed.removeChild(feed.lastChild);
      }
    }

    function connectSse() {
      const es = new EventSource('/api/hub/events');
      es.onopen = () => { document.getElementById('sseStatus').textContent = 'SSE 实时已连接'; };
      es.onerror = () => { document.getElementById('sseStatus').textContent = 'SSE 重连中...'; };
      for (const evt of ['coach.event', 'pet.updated', 'guidance.created', 'guidance.resolved', 'annotation.created', 'focus.changed', 'project.updated']) {
        es.addEventListener(evt, (e) => {
          let parsed = {};
          try { parsed = JSON.parse(e.data || '{}'); } catch {}
          appendFeed(evt, parsed);
          refreshAll().catch(() => {});
        });
      }
    }

    refreshAll().catch(() => {});
    connectSse();
  </script>
</body>
</html>`;

const PET_WIDGET_FALLBACK_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Dev Coach Pet Mini-Widget</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8fafc; color: #182230; padding: 12px; }
    .widget { border: 1px solid #e2e8f0; border-radius: 12px; background: #fff; padding: 12px; }
    .muted { color: #64748b; font-size: 12px; }
  </style>
</head>
<body>
  <div class="widget" id="petWidgetRoot">
    <div><strong>Dev Coach 专属桌宠</strong></div>
    <div class="muted" id="petWidgetStatus">加载中...</div>
  </div>
  <script>
    fetch('/api/pet/state').then((r) => r.json()).then((d) => {
      const p = d.pet || {};
      document.getElementById('petWidgetStatus').textContent = (p.personaId || 'coach-core-spark') + ' · ' + (p.state || 'sleeping');
    }).catch(() => {});
  </script>
</body>
</html>`;

async function startHub() {
  const opts = parseArgs(process.argv.slice(2));
  const hubDir = resolveHubDir();
  const state = {
    hubDir,
    boundPort: opts.port,
    focusedProjectId: null,
    focusedWorktreeId: null,
    startedAt: new Date().toISOString(),
    ownsHubLock: false,
    readonlyHubDir: false,
  };

  let registeredProject = null;
  if (!opts.noRegister && opts.projectDir) {
    const regRes = registerProject(opts.projectDir, {}, { hubDir, bestEffort: true });
    if (regRes && regRes.ok) {
      registeredProject = regRes;
    } else if (regRes && regRes.degraded) {
      state.readonlyHubDir = true;
      if (!opts.json) {
        console.warn(`⚠️ ${regRes.warning}`);
      }
    }
  }

  // Read previous Hub focus before acquireHubLock (which removes dead hub.json during recovery)
  const prevHubInfo = readHubInfo(hubDir);

  // Acquire single-Hub lock (dual-probe anti-premature-eviction)
  try {
    const lockRes = await acquireHubLock(hubDir);
    if (!lockRes.acquired && lockRes.reused) {
      if (!opts.explicitPort) {
        const running = lockRes.hubJson || {};
        const url = `http://127.0.0.1:${running.port}`;
        if (opts.json) {
          console.log(
            JSON.stringify({
              ok: true,
              protocolVersion: HUB_PROTOCOL_VERSION,
              reused: true,
              pid: running.pid,
              port: running.port,
              url,
              hubDir,
              focusedProjectId: running.focusedProjectId || null,
              focusedWorktreeId: running.focusedWorktreeId || null,
            })
          );
        } else {
          console.log(`ℹ️ Dev Coach Shared Hub 已在运行：${url} (pid=${running.pid})`);
        }
        process.exit(0);
      }
      // Explicit --port test/override: keep existing live Hub's lock/hub.json untouched
      state.ownsHubLock = false;
    } else if (lockRes.acquired) {
      state.ownsHubLock = true;
    }
  } catch (err) {
    if (isReadonlyFsError(err)) {
      state.readonlyHubDir = true;
      state.ownsHubLock = false;
      if (!opts.json) {
        console.warn(`⚠️ Hub 目录只读，已降级为无锁内存模式: ${err.message}`);
      }
    } else {
      throw err;
    }
  }

  const reg = readRegistry(hubDir);
  if (registeredProject && registeredProject.projectId) {
    state.focusedProjectId = registeredProject.projectId;
    state.focusedWorktreeId = registeredProject.isMainWorktree ? null : registeredProject.worktreeId;
  } else if (prevHubInfo && prevHubInfo.focusedProjectId && reg.projects.some((p) => p.projectId === prevHubInfo.focusedProjectId)) {
    state.focusedProjectId = prevHubInfo.focusedProjectId;
    state.focusedWorktreeId = prevHubInfo.focusedWorktreeId || null;
  } else if (reg.projects.length > 0) {
    state.focusedProjectId = reg.projects[0].projectId;
    state.focusedWorktreeId = null;
  }

  const sseClients = new Set();

  function broadcastSse(eventName, data, targetProjectId = null) {
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      if (client.projectId && targetProjectId && client.projectId !== targetProjectId && eventName !== 'focus.changed') {
        continue;
      }
      try {
        client.res.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  const heartbeatTimer = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.res.write(': heartbeat\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, 25000);
  heartbeatTimer.unref();

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const urlPath = parsedUrl.pathname;

      if (req.method === 'GET' && urlPath === '/') {
        const widgetMod = await loadOptionalPetWidget();
        let html = HUB_DASHBOARD_HTML;
        if (widgetMod) {
          if (typeof widgetMod.PET_WIDGET_CSS === 'string') {
            html = html.replace('</style>', `\n${widgetMod.PET_WIDGET_CSS}\n  </style>`);
          }
          if (typeof widgetMod.renderEmbeddedPetPanelHtml === 'function') {
            html = html.replace(
              '<div id="petPanel" class="pet-panel">\n          <div class="muted">正在同步当前焦点项目桌宠状态...</div>\n        </div>',
              `<div id="petPanel" class="pet-panel">\n          ${widgetMod.renderEmbeddedPetPanelHtml()}\n        </div>`
            );
          }
          if (typeof widgetMod.PET_WIDGET_SCRIPT === 'string') {
            html = html.replace('</body>', `  <script>\n${widgetMod.PET_WIDGET_SCRIPT}\n  </script>\n</body>`);
          }
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && urlPath === '/pet-widget') {
        const widgetMod = await loadOptionalPetWidget();
        const html = widgetMod && typeof widgetMod.renderPetWidgetHtml === 'function'
          ? widgetMod.renderPetWidgetHtml()
          : PET_WIDGET_FALLBACK_HTML;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && urlPath === '/pet-shell') {
        const shellPath = path.resolve(__dirname, '..', '..', 'clients', 'pet-shell', 'index.html');
        const html = fs.existsSync(shellPath)
          ? fs.readFileSync(shellPath, 'utf8')
          : PET_WIDGET_FALLBACK_HTML;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && (urlPath === '/api/hub/summary' || urlPath === '/api/cost/summary')) {
        const engine = await loadOptionalStewardEngine();
        const monthParam = parsedUrl.searchParams.get('month');
        sendJson(res, 200, buildHubSummary(hubDir, state, { month: monthParam, stewardEngine: engine || null }));
        return;
      }

      const costBudgetMatch = /^\/api\/hub\/projects\/([a-f0-9]{12})\/cost-budget$/i.exec(urlPath);
      if (req.method === 'POST' && (costBudgetMatch || urlPath === '/api/cost/budget')) {
        const body = await readJsonBody(req);
        const projectId = costBudgetMatch
          ? costBudgetMatch[1].toLowerCase()
          : (typeof body.projectId === 'string' && body.projectId.trim()
            ? body.projectId.trim().toLowerCase()
            : state.focusedProjectId);
        if (!projectId || !/^[a-f0-9]{12}$/i.test(projectId)) {
          throw httpError(400, '缺少有效的 projectId');
        }
        const { project } = resolveProjectTarget(hubDir, projectId, null);
        const saved = setProjectCostBudget(hubDir, projectId, project.name, body);
        const budgetStatus = computeBudgetStatus(saved.entry.meteredTokens, saved.budget);
        broadcastSse('project.updated', { projectId, budget: saved.budget }, projectId);
        sendJson(res, 200, {
          ok: true,
          protocolVersion: HUB_PROTOCOL_VERSION,
          projectId,
          month: saved.month,
          budget: saved.budget,
          projectTelemetry: {
            projectId,
            name: project.name,
            month: saved.month,
            meteredTokens: saved.entry.meteredTokens,
            estimatedTurns: saved.entry.estimatedTurns,
            reworkCount: saved.entry.reworkCount,
            reworkTurns: saved.entry.reworkTurns,
            reworkTokens: saved.entry.reworkTokens,
            ...budgetStatus,
          },
        });
        return;
      }

      if (req.method === 'GET' && (urlPath === '/api/hub/projects' || urlPath === '/api/projects')) {
        const engine = await loadOptionalStewardEngine();
        const summary = buildHubSummary(hubDir, state, { stewardEngine: engine || null });
        sendJson(res, 200, {
          ok: true,
          protocolVersion: HUB_PROTOCOL_VERSION,
          focusedProjectId: state.focusedProjectId,
          focusedWorktreeId: state.focusedWorktreeId,
          projects: summary.projects,
        });
        return;
      }

      if (req.method === 'GET' && (urlPath === '/api/hub/events' || urlPath === '/api/events/stream')) {
        const filterProjectId = parsedUrl.searchParams.get('projectId') || null;
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'X-Content-Type-Options': 'nosniff',
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, protocolVersion: HUB_PROTOCOL_VERSION, focusedProjectId: state.focusedProjectId, focusedWorktreeId: state.focusedWorktreeId })}\n\n`);
        const client = { res, projectId: filterProjectId };
        sseClients.add(client);
        req.on('close', () => sseClients.delete(client));
        res.on('close', () => sseClients.delete(client));
        return;
      }

      const statusMatch = /^\/api\/(?:hub\/)?projects\/([a-f0-9]{12})\/(?:status|state)$/i.exec(urlPath);
      if (req.method === 'GET' && statusMatch) {
        const projectId = statusMatch[1].toLowerCase();
        const worktreeId = parsedUrl.searchParams.get('worktreeId') || null;
        const { project, targetPath } = resolveProjectTarget(hubDir, projectId, worktreeId);
        const snap = getStatusSnapshot(targetPath);
        const artifacts = readProjectV2Artifacts(targetPath);
        const configRaw = readJsonSafe(path.join(targetPath, '.dev-coach', 'config.json'), { rejectSymlink: true });
        const contextCapacity = computeContextCapacity(targetPath, artifacts.stewardState, configRaw);
        sendJson(res, 200, {
          ok: true,
          protocolVersion: HUB_PROTOCOL_VERSION,
          projectId,
          worktreeId,
          targetPath,
          ...snap,
          worktrees: project.activeWorktrees || [],
          stewardInbox: artifacts.stewardInbox,
          stewardState: artifacts.stewardState,
          contextCapacity,
          pet: project.pet,
        });
        return;
      }

      const healthMatch = /^\/api\/hub\/projects\/([a-f0-9]{12})\/health$/i.exec(urlPath);
      if (req.method === 'GET' && healthMatch) {
        const projectId = healthMatch[1].toLowerCase();
        const worktreeId = parsedUrl.searchParams.get('worktreeId') || null;
        const { targetPath } = resolveProjectTarget(hubDir, projectId, worktreeId);
        const health = getHealthSnapshot(targetPath);
        sendJson(res, 200, {
          ok: true,
          protocolVersion: HUB_PROTOCOL_VERSION,
          projectId,
          worktreeId,
          ...health,
        });
        return;
      }

      const getEventsMatch = /^\/api\/(?:hub\/)?projects\/([a-f0-9]{12})\/events$/i.exec(urlPath);
      if (req.method === 'GET' && getEventsMatch) {
        const projectId = getEventsMatch[1].toLowerCase();
        const limitRaw = Number.parseInt(parsedUrl.searchParams.get('limit') || '100', 10);
        const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 1000) : 100;
        const events = readHubEvents(projectId, { limit, hubDir });
        sendJson(res, 200, { ok: true, projectId, events });
        return;
      }

      const postEventsMatch = /^\/api\/(?:hub\/)?projects\/([a-f0-9]{12})\/events$/i.exec(urlPath);
      if (req.method === 'POST' && (urlPath === '/api/hub/events' || postEventsMatch)) {
        const body = await readJsonBody(req, 64 * 1024);
        const paramProjectId = postEventsMatch ? postEventsMatch[1].toLowerCase() : null;
        let projectId = paramProjectId || (typeof body.projectId === 'string' ? body.projectId.trim().toLowerCase() : '');
        if (!projectId && typeof body.workspaceRoot === 'string' && body.workspaceRoot.trim()) {
          projectId = resolveCanonicalProjectRoot(body.workspaceRoot.trim()).projectId;
        }
        if (!projectId || !/^[a-f0-9]{12}$/i.test(projectId)) {
          throw httpError(400, '缺少有效的 projectId');
        }

        const rawEvent = {
          eventId: typeof body.eventId === 'string' && body.eventId.trim()
            ? body.eventId.trim()
            : `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
          schemaVersion: 2,
          timestamp: typeof body.timestamp === 'string' && body.timestamp.trim()
            ? body.timestamp.trim()
            : new Date().toISOString(),
          projectId,
          workspaceRoot: typeof body.workspaceRoot === 'string' ? body.workspaceRoot : '',
          worktreePath: typeof body.worktreePath === 'string' ? body.worktreePath : '',
          agentType: typeof body.agentType === 'string' ? body.agentType : 'agents-generic',
          sessionId: typeof body.sessionId === 'string' ? body.sessionId : 'default',
          sourceTier: typeof body.sourceTier === 'string' ? body.sourceTier : 'git_fs_probe',
          eventType: typeof body.eventType === 'string' ? body.eventType : 'tool.after',
          payload: body.payload && typeof body.payload === 'object' ? body.payload : {},
        };

        const scrubbedEvent = await scrubEventPayload(rawEvent);
        scrubbedEvent.sanitized = true;
        appendHubEvent(projectId, scrubbedEvent, { hubDir, bestEffort: true });

        const reg = readRegistry(hubDir);
        const proj = reg.projects.find((p) => p.projectId === projectId) || null;
        const targetDir = (scrubbedEvent.worktreePath && fs.existsSync(scrubbedEvent.worktreePath))
          ? scrubbedEvent.worktreePath
          : (proj && proj.canonicalPath && fs.existsSync(proj.canonicalPath))
            ? proj.canonicalPath
            : (scrubbedEvent.workspaceRoot && fs.existsSync(scrubbedEvent.workspaceRoot) ? scrubbedEvent.workspaceRoot : null);

        const ingestOnly = body.alreadyEvaluated === true || parsedUrl.searchParams.get('ingestOnly') === '1';
        let evaluated = false;
        let skippedDuplicate = false;
        let nextPetState = null;
        let emittedGuidance = [];
        let evalResForTelemetry = null;

        if (targetDir && fs.existsSync(path.join(targetDir, '.dev-coach'))) {
          const lockPath = path.join(targetDir, '.dev-coach', '.state.lock');
          const engine = await loadOptionalStewardEngine();
          withFileLock(lockPath, () => {
            const statePath = path.join(targetDir, '.dev-coach', 'steward-state.json');
            const rawState = readJsonSafe(statePath, { rejectSymlink: true });
            const st = engine && typeof engine.normalizeStewardState === 'function'
              ? engine.normalizeStewardState(rawState, { projectId })
              : (rawState || {
                  schemaVersion: 2,
                  projectId,
                  processedEventIds: [],
                  proxyMetrics: { turns: 0, filesTouched: 0, churnLines: 0, retries: 0 },
                  purityState: 'IDLE_UNBOUND',
                });
            const processed = Array.isArray(st.processedEventIds) ? st.processedEventIds : [];
            if (processed.includes(scrubbedEvent.eventId)) {
              skippedDuplicate = true;
            } else if (!ingestOnly && engine) {
              const evalCtx = collectHubEvalContext(targetDir, scrubbedEvent, st);
              const evalRes = engine.evaluateStewardEvent(scrubbedEvent, st, evalCtx);
              evalResForTelemetry = evalRes;
              const nextState = (evalRes && evalRes.nextState) || st;
              if (evalRes && evalRes.handoffRequired) {
                const artifact = createHubHandoffArtifact(targetDir, nextState, engine, {
                  slug: evalCtx.activeSlug,
                  reason: evalRes.handoffReason || 'G4 自动交接',
                });
                nextState.latestHandoffPath = artifact.handoffPath;
                for (const card of evalRes.guidanceCards || []) {
                  if (card.guardId === 'G4_SESSION_HANDOFF' || card.guardId === 'G1_CAPACITY_FOCUS') {
                    card.resumePrompt = artifact.starterPrompt;
                    card.metadata = { ...(card.metadata || {}), handoffPath: artifact.handoffPath, checkpointTag: artifact.checkpointTag };
                  }
                }
              }
              if (evalRes && evalRes.breakerAlertMessage) {
                const progPath = resolveToolScript(targetDir, 'progress.mjs');
                if (fs.existsSync(progPath) && (fs.existsSync(path.join(targetDir, '.dev-coach', 'milestone-progress.json')) || (evalCtx.activeSlug && fs.existsSync(path.join(targetDir, '.dev-coach', 'milestones', `${evalCtx.activeSlug}.json`))))) {
                  try {
                    const args = [progPath, 'alert', '--level', 'breaker', '--message', evalRes.breakerAlertMessage, '--json'];
                    if (evalCtx.activeSlug) args.push('--slug', evalCtx.activeSlug);
                    execFileSync(process.execPath, args, { cwd: targetDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
                  } catch {
                    // best-effort alert
                  }
                }
              }
              if (evalRes && Array.isArray(evalRes.guidanceCards) && evalRes.guidanceCards.length > 0) {
                appendInboxCardsToProject(targetDir, projectId, null, evalRes.guidanceCards);
                emittedGuidance = evalRes.guidanceCards;
              }
              writeJsonAtomic(statePath, nextState);
              if (evalRes && evalRes.petState && VALID_PET_STATES.has(evalRes.petState)) {
                nextPetState = evalRes.petState;
              }
              evaluated = true;
            } else {
              processed.push(scrubbedEvent.eventId);
              if (processed.length > 256) {
                processed.splice(0, processed.length - 256);
              }
              st.processedEventIds = processed;
              st.updatedAt = new Date().toISOString();
              writeJsonAtomic(statePath, st);
            }
          });
        }

        if (!skippedDuplicate || body.alreadyEvaluated === true || parsedUrl.searchParams.get('ingestOnly') === '1') {
          recordCostTelemetryEvent(
            hubDir,
            projectId,
            (proj && proj.name) || projectId,
            scrubbedEvent,
            evalResForTelemetry
          );
        }

        if (!nextPetState && scrubbedEvent.payload && typeof scrubbedEvent.payload.petState === 'string' && VALID_PET_STATES.has(scrubbedEvent.payload.petState)) {
          nextPetState = scrubbedEvent.payload.petState;
        } else if (!nextPetState && scrubbedEvent.eventType === 'session.start') {
          nextPetState = 'guarding';
        }

        if (nextPetState && proj) {
          tryUpdatePetState(projectId, { state: nextPetState }, { hubDir });
          broadcastSse('pet.updated', { projectId, state: nextPetState }, projectId);
        }
        if (emittedGuidance.length > 0) {
          for (const card of emittedGuidance) {
            broadcastSse('guidance.created', { projectId, guidanceCard: card }, projectId);
          }
        } else if (scrubbedEvent.payload && scrubbedEvent.payload.guidanceCard) {
          broadcastSse('guidance.created', { projectId, guidanceCard: scrubbedEvent.payload.guidanceCard }, projectId);
        }

        broadcastSse('coach.event', scrubbedEvent, projectId);
        broadcastSse('project.updated', { projectId }, projectId);
        sendJson(res, 200, {
          ok: true,
          projectId,
          event: scrubbedEvent,
          ingested: true,
          evaluated,
          skippedDuplicate,
          guidanceCards: emittedGuidance,
          petState: nextPetState,
        });
        return;
      }

      const focusMatch = /^\/api\/hub\/projects\/([a-f0-9]{12})\/focus$/i.exec(urlPath);
      if (req.method === 'POST' && focusMatch) {
        const projectId = focusMatch[1].toLowerCase();
        const body = await readJsonBody(req);
        const worktreeId = typeof body.worktreeId === 'string' && body.worktreeId.trim()
          ? body.worktreeId.trim()
          : null;
        resolveProjectTarget(hubDir, projectId, worktreeId);
        state.focusedProjectId = projectId;
        state.focusedWorktreeId = worktreeId;
        if (state.ownsHubLock) {
          try {
            writeHubInfo(hubDir, {
              pid: process.pid,
              port: state.boundPort,
              focusedProjectId: state.focusedProjectId,
              focusedWorktreeId: state.focusedWorktreeId,
              startedAt: state.startedAt,
              protocolVersion: HUB_PROTOCOL_VERSION,
            });
          } catch {
            // ignore on read-only homedir
          }
        }
        broadcastSse('focus.changed', {
          focusedProjectId: state.focusedProjectId,
          focusedWorktreeId: state.focusedWorktreeId,
        }, projectId);
        sendJson(res, 200, {
          ok: true,
          focusedProjectId: state.focusedProjectId,
          focusedWorktreeId: state.focusedWorktreeId,
        });
        return;
      }

      const actionMatch = /^\/api\/hub\/projects\/([a-f0-9]{12})\/steward\/action$/i.exec(urlPath);
      if (req.method === 'POST' && (actionMatch || urlPath === '/api/pet/action')) {
        const body = await readJsonBody(req);
        const projectId = actionMatch
          ? actionMatch[1].toLowerCase()
          : (typeof body.projectId === 'string' && body.projectId.trim()
            ? body.projectId.trim().toLowerCase()
            : state.focusedProjectId);
        if (!projectId) {
          throw httpError(400, '缺少 projectId 且当前无焦点项目');
        }
        const guidanceId = typeof body.guidanceId === 'string' ? body.guidanceId.trim() : '';
        if (!guidanceId) {
          throw httpError(400, '缺少 guidanceId');
        }
        const guardId = typeof body.guardId === 'string' ? body.guardId.trim() : '';
        if (guardId && !VALID_GUARD_IDS.has(guardId)) {
          throw httpError(400, `无效的 guardId: ${guardId}`);
        }
        const choiceKey = typeof body.choiceKey === 'string' ? body.choiceKey.trim().toUpperCase() : '';
        if (!VALID_CHOICE_KEYS.has(choiceKey)) {
          throw httpError(400, `无效的 choiceKey: ${choiceKey}`);
        }
        const worktreeId = typeof body.worktreeId === 'string' && body.worktreeId.trim()
          ? body.worktreeId.trim()
          : null;
        const { project, targetPath: execCwd } = resolveProjectTarget(hubDir, projectId, worktreeId);
        if (!fs.existsSync(execCwd)) {
          throw httpError(404, `目标工作目录不存在: ${execCwd}`);
        }

        const lockPath = path.join(execCwd, '.dev-coach', '.state.lock');
        const engine = await loadOptionalStewardEngine();
        let resolvedInboxCard = null;
        let actionResult = null;
        let nextPetState = 'guarding';
        let effectiveGuardId = guardId;
        let effectiveActionId = typeof body.actionId === 'string' ? body.actionId.trim() : '';

        withFileLock(lockPath, () => {
          const inboxPath = path.join(execCwd, '.dev-coach', 'steward-inbox.json');
          const inboxMdPath = path.join(execCwd, '.dev-coach', 'steward-inbox.md');
          const statePath = path.join(execCwd, '.dev-coach', 'steward-state.json');
          const inbox = readJsonSafe(inboxPath, { rejectSymlink: true }) || {
            schemaVersion: 2,
            projectId,
            worktreeId,
            pending: [],
          };
          let remainingUnread = [];
          if (Array.isArray(inbox.pending)) {
            for (const card of inbox.pending) {
              if (card && card.guidanceId === guidanceId) {
                card.status = 'resolved';
                card.resolvedChoice = choiceKey;
                card.resolvedAt = new Date().toISOString();
                resolvedInboxCard = card;
                if (!effectiveGuardId && card.guardId) effectiveGuardId = card.guardId;
                if (!effectiveActionId && Array.isArray(card.choices)) {
                  const found = card.choices.find((c) => String(c.key).toUpperCase() === choiceKey);
                  if (found && found.action) effectiveActionId = found.action;
                }
              }
            }
            remainingUnread = inbox.pending.filter((c) => c && c.status !== 'resolved');
            writeJsonAtomic(inboxPath, inbox);
            fs.writeFileSync(inboxMdPath, renderStewardInboxMd(inbox), 'utf8');
          }

          const rawState = readJsonSafe(statePath, { rejectSymlink: true });
          const baseState = engine && typeof engine.normalizeStewardState === 'function'
            ? engine.normalizeStewardState(rawState, { projectId, worktreeId })
            : (rawState || {
                schemaVersion: 2,
                projectId,
                worktreeId,
                purityState: 'IDLE_UNBOUND',
                unlockedByUser: false,
                premiseCheckPending: false,
                processedEventIds: [],
              });

          const stewardState = engine && typeof engine.applyActionToState === 'function'
            ? engine.applyActionToState(baseState, {
                guardId: effectiveGuardId,
                choiceKey,
                actionId: effectiveActionId,
              })
            : baseState;

          if (!engine) {
            if (effectiveActionId === 'unlock_s_lane') {
              stewardState.purityState = 'S_LANE_OR_BUGFIX_UNLOCKED';
              stewardState.unlockedByUser = true;
            } else if (effectiveActionId === 'unlock_override' || choiceKey === 'OVERRIDE') {
              stewardState.unlockedByUser = true;
            }
            stewardState.updatedAt = new Date().toISOString();
          }

          actionResult = executeSafeLocalAction(
            execCwd,
            { ...body, guardId: effectiveGuardId, actionId: effectiveActionId },
            stewardState,
            engine
          );
          writeJsonAtomic(statePath, stewardState);

          if (engine && typeof engine.derivePetState === 'function') {
            nextPetState = engine.derivePetState(stewardState, remainingUnread);
          }
        });

        tryUpdatePetState(projectId, { state: nextPetState }, { hubDir });
        broadcastSse('guidance.resolved', { projectId, worktreeId, guidanceId, choiceKey }, projectId);
        broadcastSse('pet.updated', { projectId, state: nextPetState }, projectId);
        broadcastSse('project.updated', { projectId }, projectId);

        const resumePrompt =
          (actionResult && actionResult.starterPrompt) ||
          (resolvedInboxCard && resolvedInboxCard.resumePrompt) ||
          `已完成管家选择 [${choiceKey}]（${effectiveGuardId || 'Steward'}），请在 ${execCwd} 中继续当前任务。`;

        sendJson(res, 200, {
          ok: true,
          projectId,
          worktreeId,
          guidanceId,
          choiceKey,
          actionId: effectiveActionId || null,
          execCwd,
          resumePrompt,
          petState: nextPetState,
          actionResult,
          pet: { ...project.pet, state: nextPetState },
        });
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/pet/state') {
        const reqProjectId = parsedUrl.searchParams.get('projectId') || state.focusedProjectId;
        if (!reqProjectId) {
          sendJson(res, 200, {
            ok: true,
            hubOnly: true,
            protocolVersion: HUB_PROTOCOL_VERSION,
            projectId: null,
            worktreeId: null,
            pet: { personaId: 'coach-core-spark', state: 'sleeping', lastSeenAt: null },
            contextCapacity: defaultContextCapacity(),
            pendingGuidance: [],
            latestHandoffPath: null,
          });
          return;
        }
        const reg = readRegistry(hubDir);
        const project = reg.projects.find((p) => p.projectId === reqProjectId.toLowerCase());
        if (!project) {
          throw httpError(404, `未找到项目: ${reqProjectId}`);
        }
        const wtId = parsedUrl.searchParams.get('worktreeId') || state.focusedWorktreeId;
        const wt = wtId ? (project.activeWorktrees || []).find((w) => w.worktreeId === wtId) : null;
        const targetDir = wt ? wt.canonicalPath : project.canonicalPath;
        const artifacts = fs.existsSync(targetDir)
          ? readProjectV2Artifacts(targetDir)
          : { stewardInbox: null, stewardState: null };
        const configRaw = fs.existsSync(targetDir)
          ? readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'), { rejectSymlink: true })
          : null;
        const pendingGuidance = Array.isArray(artifacts.stewardInbox && artifacts.stewardInbox.pending)
          ? artifacts.stewardInbox.pending.filter((g) => g && g.status !== 'resolved')
          : [];
        sendJson(res, 200, {
          ok: true,
          protocolVersion: HUB_PROTOCOL_VERSION,
          projectId: project.projectId,
          worktreeId: wt ? wt.worktreeId : null,
          pet: project.pet,
          contextCapacity: computeContextCapacity(targetDir, artifacts.stewardState, configRaw),
          pendingGuidance,
          latestHandoffPath: (artifacts.stewardState && artifacts.stewardState.latestHandoffPath) || null,
        });
        return;
      }

      // Dynamic-bound legacy routes
      if (req.method === 'GET' && urlPath === '/api/status') {
        const focused = resolveFocusedRoot(hubDir, state);
        if (!focused) {
          sendJson(res, 200, { ok: true, hubOnly: true, protocolVersion: HUB_PROTOCOL_VERSION, status: 'idle' });
          return;
        }
        const snap = getStatusSnapshot(focused.root);
        sendJson(res, 200, {
          ...snap,
          hub: {
            protocolVersion: HUB_PROTOCOL_VERSION,
            focusedProjectId: state.focusedProjectId,
            focusedWorktreeId: state.focusedWorktreeId,
          },
        });
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/health') {
        const focused = resolveFocusedRoot(hubDir, state);
        if (!focused) {
          sendJson(res, 200, { ok: true, hubOnly: true, protocolVersion: HUB_PROTOCOL_VERSION, status: 'idle' });
          return;
        }
        const health = getHealthSnapshot(focused.root);
        sendJson(res, 200, {
          ...health,
          hub: {
            protocolVersion: HUB_PROTOCOL_VERSION,
            focusedProjectId: state.focusedProjectId,
            focusedWorktreeId: state.focusedWorktreeId,
          },
        });
        return;
      }

      const projectPreviewAnnotMatch = /^\/api\/hub\/projects\/([a-f0-9]{12})\/preview\/([^/]+)\/annotations$/i.exec(urlPath);
      if (projectPreviewAnnotMatch && (req.method === 'GET' || req.method === 'POST')) {
        const projectId = projectPreviewAnnotMatch[1].toLowerCase();
        let decodedSlug = '';
        try {
          decodedSlug = decodeURIComponent(projectPreviewAnnotMatch[2]);
        } catch {
          throw httpError(400, '非法的原型批注路径编码');
        }
        if (!STRICT_SLUG_RE.test(decodedSlug) || !isValidSlug(decodedSlug)) {
          throw httpError(400, '非法的功能标识 (slug)');
        }
        const qsWorktreeId = parsedUrl.searchParams.get('worktreeId') || null;
        if (req.method === 'GET') {
          const { targetPath } = resolveProjectTarget(hubDir, projectId, qsWorktreeId);
          if (!fs.existsSync(targetPath)) {
            throw httpError(404, `目标工作目录不存在: ${targetPath}`);
          }
          const annotations = readProjectPreviewAnnotations(targetPath, decodedSlug);
          sendJson(res, 200, {
            ok: true,
            protocolVersion: HUB_PROTOCOL_VERSION,
            projectId,
            worktreeId: qsWorktreeId,
            slug: decodedSlug,
            annotations,
          });
          return;
        }
        const body = await readJsonBody(req);
        const bodyWorktreeId = typeof body.worktreeId === 'string' && body.worktreeId.trim() ? body.worktreeId.trim() : qsWorktreeId;
        const { targetPath } = resolveProjectTarget(hubDir, projectId, bodyWorktreeId);
        if (!fs.existsSync(targetPath)) {
          throw httpError(404, `目标工作目录不存在: ${targetPath}`);
        }
        const scrubbedBody = await scrubEventPayload(body);
        const saved = saveProjectPreviewAnnotation(targetPath, projectId, bodyWorktreeId, decodedSlug, scrubbedBody);
        broadcastSse('annotation.created', {
          projectId,
          worktreeId: bodyWorktreeId,
          slug: decodedSlug,
          annotation: saved.annotation,
          guidanceCard: saved.guidanceCard,
        }, projectId);
        broadcastSse('guidance.created', { projectId, guidanceCard: saved.guidanceCard }, projectId);
        broadcastSse('project.updated', { projectId }, projectId);
        sendJson(res, 200, {
          ok: true,
          protocolVersion: HUB_PROTOCOL_VERSION,
          projectId,
          worktreeId: bodyWorktreeId,
          slug: decodedSlug,
          annotation: saved.annotation,
          guidanceCard: saved.guidanceCard,
          annotations: saved.annotations,
        });
        return;
      }

      const focusedPreviewAnnotMatch = /^\/api\/preview\/([^/]+)\/annotations$/i.exec(urlPath);
      if (focusedPreviewAnnotMatch && (req.method === 'GET' || req.method === 'POST')) {
        let decodedSlug = '';
        try {
          decodedSlug = decodeURIComponent(focusedPreviewAnnotMatch[1]);
        } catch {
          throw httpError(400, '非法的原型批注路径编码');
        }
        if (!STRICT_SLUG_RE.test(decodedSlug) || !isValidSlug(decodedSlug)) {
          throw httpError(400, '非法的功能标识 (slug)');
        }
        const focused = resolveFocusedRoot(hubDir, state);
        if (!focused) {
          sendJson(res, 200, { ok: true, hubOnly: true, protocolVersion: HUB_PROTOCOL_VERSION, status: 'idle', annotations: [] });
          return;
        }
        const projectId = focused.project.projectId;
        const worktreeId = focused.worktree ? focused.worktree.worktreeId : null;
        if (req.method === 'GET') {
          const annotations = readProjectPreviewAnnotations(focused.root, decodedSlug);
          sendJson(res, 200, {
            ok: true,
            protocolVersion: HUB_PROTOCOL_VERSION,
            projectId,
            worktreeId,
            slug: decodedSlug,
            annotations,
          });
          return;
        }
        const body = await readJsonBody(req);
        const scrubbedBody = await scrubEventPayload(body);
        const saved = saveProjectPreviewAnnotation(focused.root, projectId, worktreeId, decodedSlug, scrubbedBody);
        broadcastSse('annotation.created', {
          projectId,
          worktreeId,
          slug: decodedSlug,
          annotation: saved.annotation,
          guidanceCard: saved.guidanceCard,
        }, projectId);
        broadcastSse('guidance.created', { projectId, guidanceCard: saved.guidanceCard }, projectId);
        broadcastSse('project.updated', { projectId }, projectId);
        sendJson(res, 200, {
          ok: true,
          protocolVersion: HUB_PROTOCOL_VERSION,
          projectId,
          worktreeId,
          slug: decodedSlug,
          annotation: saved.annotation,
          guidanceCard: saved.guidanceCard,
          annotations: saved.annotations,
        });
        return;
      }

      if (req.method === 'GET' && urlPath.startsWith('/preview/')) {
        const focused = resolveFocusedRoot(hubDir, state);
        if (!focused) {
          sendJson(res, 200, { ok: true, hubOnly: true, protocolVersion: HUB_PROTOCOL_VERSION, status: 'idle' });
          return;
        }
        const rawSlug = urlPath.slice('/preview/'.length);
        let decodedSlug = '';
        try {
          decodedSlug = decodeURIComponent(rawSlug);
        } catch {
          throw httpError(400, '非法的原型预览路径编码');
        }
        const html = resolveSafePrototypeHtml(focused.root, decodedSlug);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:",
        });
        res.end(html);
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/checkpoint/save') {
        const focused = resolveFocusedRoot(hubDir, state);
        if (!focused) {
          sendJson(res, 200, { ok: true, hubOnly: true, protocolVersion: HUB_PROTOCOL_VERSION, status: 'idle' });
          return;
        }
        const body = await readJsonBody(req);
        const label = typeof body.label === 'string' ? body.label.trim().slice(0, 120) : '';
        if (!label) {
          sendJson(res, 400, { error: '请填写存档说明' });
          return;
        }
        execFileSync(process.execPath, [resolveToolScript(focused.root, 'checkpoint.mjs'), 'save', '--', label], {
          cwd: focused.root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        sendJson(res, 200, { ok: true, status: getStatusSnapshot(focused.root) });
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/checkpoint/restore') {
        const focused = resolveFocusedRoot(hubDir, state);
        if (!focused) {
          sendJson(res, 200, { ok: true, hubOnly: true, protocolVersion: HUB_PROTOCOL_VERSION, status: 'idle' });
          return;
        }
        const body = await readJsonBody(req);
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!/^devcoach-cp-\d+$/.test(id)) {
          sendJson(res, 400, { error: '非法的检查点编号' });
          return;
        }
        try {
          execFileSync(process.execPath, [resolveToolScript(focused.root, 'checkpoint.mjs'), 'restore', id], {
            cwd: focused.root,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          sendJson(res, 200, { ok: true, status: getStatusSnapshot(focused.root) });
        } catch (err) {
          const detail = extractCommandError(err);
          if (detail.includes('找不到检查点') || detail.includes('还没有任何历史提交')) {
            sendJson(res, 404, { error: detail });
            return;
          }
          sendJson(res, 500, { error: detail });
        }
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/archive/restore') {
        const focused = resolveFocusedRoot(hubDir, state);
        if (!focused) {
          sendJson(res, 200, { ok: true, hubOnly: true, protocolVersion: HUB_PROTOCOL_VERSION, status: 'idle' });
          return;
        }
        const body = await readJsonBody(req);
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id || id.includes('..') || !ARCHIVE_ID_RE.test(id)) {
          sendJson(res, 400, { error: '非法的归档批次编号' });
          return;
        }
        const args = [resolveToolScript(focused.root, 'legacy-archive.mjs'), 'restore', '--id', id];
        if (body.force === true) args.push('--force');
        args.push('--json');
        try {
          const stdout = execFileSync(process.execPath, args, {
            cwd: focused.root,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let restored = {};
          try {
            restored = JSON.parse(stdout || '{}');
          } catch {
            restored = { ok: true, id };
          }
          sendJson(res, 200, { ok: true, restored, status: getStatusSnapshot(focused.root) });
        } catch (err) {
          const detail = extractJsonOrCommandError(err);
          if (detail.includes('未找到')) {
            sendJson(res, 404, { error: detail });
            return;
          }
          if (detail.includes('已存在') || detail.includes('冲突')) {
            sendJson(res, 409, { error: detail });
            return;
          }
          sendJson(res, 500, { error: detail });
        }
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/milestone/switch') {
        const focused = resolveFocusedRoot(hubDir, state);
        if (!focused) {
          sendJson(res, 200, { ok: true, hubOnly: true, protocolVersion: HUB_PROTOCOL_VERSION, status: 'idle' });
          return;
        }
        const body = await readJsonBody(req);
        const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
        if (!STRICT_SLUG_RE.test(slug) || !isValidSlug(slug)) {
          sendJson(res, 400, { error: '非法的里程碑标识 (slug)' });
          return;
        }
        try {
          execFileSync(
            process.execPath,
            [resolveToolScript(focused.root, 'progress.mjs'), 'switch-milestone', '--slug', slug, '--json'],
            {
              cwd: focused.root,
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'pipe'],
            }
          );
          sendJson(res, 200, { ok: true, status: getStatusSnapshot(focused.root) });
        } catch (err) {
          const detail = extractJsonOrCommandError(err);
          if (detail.includes('找不到') || detail.includes('不存在')) {
            sendJson(res, 404, { error: detail });
            return;
          }
          sendJson(res, 500, { error: detail });
        }
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (err && err.statusCode) {
        if (!res.headersSent) {
          sendJson(res, err.statusCode, { ok: false, error: err.message });
        }
        return;
      }
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: (err && err.message) || 'Internal server error' });
      }
    }
  });

  function cleanupLock() {
    if (state.ownsHubLock) {
      releaseHubLock(hubDir, process.pid);
      state.ownsHubLock = false;
    }
  }

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      cleanupLock();
      clearInterval(heartbeatTimer);
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 500).unref();
    });
  }
  process.on('exit', cleanupLock);

  function startListening(port, attemptsLeft) {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE' && attemptsLeft > 0 && port < 65535) {
        startListening(port + 1, attemptsLeft - 1);
        return;
      }
      cleanupLock();
      console.error(`❌ Hub 启动失败：${err.message}`);
      process.exit(1);
    });
    server.listen(port, '127.0.0.1');
  }

  server.once('listening', () => {
    const addr = server.address();
    const boundPort = addr && typeof addr === 'object' ? addr.port : opts.port;
    state.boundPort = boundPort;
    if (state.ownsHubLock) {
      try {
        writeHubInfo(hubDir, {
          pid: process.pid,
          port: boundPort,
          focusedProjectId: state.focusedProjectId,
          focusedWorktreeId: state.focusedWorktreeId,
          startedAt: state.startedAt,
          protocolVersion: HUB_PROTOCOL_VERSION,
        });
      } catch (err) {
        if (!isReadonlyFsError(err)) throw err;
      }
    }
    if (opts.json) {
      console.log(
        JSON.stringify({
          ok: true,
          protocolVersion: HUB_PROTOCOL_VERSION,
          reused: false,
          pid: process.pid,
          port: boundPort,
          url: `http://127.0.0.1:${boundPort}`,
          hubDir,
          focusedProjectId: state.focusedProjectId,
          focusedWorktreeId: state.focusedWorktreeId,
        })
      );
    } else {
      console.log(`🧭 Dev Coach Shared Hub 已启动：http://127.0.0.1:${boundPort}`);
      console.log('按 Ctrl+C 可关闭中枢服务。');
    }
  });

  startListening(opts.port, 20);
}

startHub().catch((err) => {
  console.error(`❌ ${err && err.message ? err.message : String(err)}`);
  process.exit(1);
});
