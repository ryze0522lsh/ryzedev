import path from 'node:path';
import {
  DESTRUCTIVE_CMD_RULES,
  CODE_FILE_EXT_RE,
  CODE_MANIFEST_NAME_RE,
} from './constants.mjs';
import {
  REDACTED_TOKEN,
  scrubText,
  scrubObject,
} from './secret-scrub.mjs';
import {
  sha256Buffer,
  normalizePathSlashes,
} from './fs-git.mjs';

export const STEWARD_SCHEMA_VERSION = 2;
export const PROCESSED_EVENT_BUFFER_SIZE = 256;

export const GUARD_PRECEDENCE = Object.freeze([
  'G5_LOOP_SCOPE_BREAKER',
  'G3_PHASE_PURITY',
  'G2_SPEC_DRIFT',
  'G1_CAPACITY_FOCUS',
  'G4_SESSION_HANDOFF',
]);

export const PURITY_STATES = new Set([
  'IDLE_UNBOUND',
  'GRILL_SPEC_LOCKED',
  'APPLY_UNLOCKED',
  'S_LANE_OR_BUGFIX_UNLOCKED',
  'QA_READONLY_LOCKED',
]);

export const DEFAULT_MAX_PROXY_BUDGET = Object.freeze({
  maxTurns: 24,
  maxFiles: 12,
  maxChurnLines: 900,
  maxRetries: 4,
});

export const MODEL_TIER_ADVISORY = Object.freeze({
  S: Object.freeze({ complexity: 'S', recommendedModelTier: 'light', tierLabel: '轻量快速模型 (Light/Fast)' }),
  M: Object.freeze({ complexity: 'M', recommendedModelTier: 'standard', tierLabel: '标准主力模型 (Standard)' }),
  L: Object.freeze({ complexity: 'L', recommendedModelTier: 'reasoning', tierLabel: '高阶推理模型 (Reasoning/Heavy)' }),
});

const L_TIER_SIGNAL_RE =
  /(?:架构|重构|跨模块|多模块|迁移|database\s*migration|schema\s*migration|prisma\s*migrate|alembic|security|auth|oauth|rbac|idor|payment|webhook|crypt|encryption|multi[-_\s]?module|architecture)/i;
const S_TIER_SIGNAL_RE =
  /(?:typo|错别字|文案|lint|format|prettier|eslint|comment|注释|readme|docs?|config|配置微调|样式微调|css|copy|rename)/i;

export function recommendModelTier(taskContext = {}) {
  const ctx = taskContext && typeof taskContext === 'object' ? taskContext : {};
  const rawFiles = Array.isArray(ctx.targetFiles)
    ? ctx.targetFiles
    : Array.isArray(ctx.files)
      ? ctx.files
      : [];
  const uniqueFiles = [...new Set(rawFiles.map((f) => String(f || '').trim()).filter(Boolean))];
  const filesCount = Number.isFinite(ctx.filesCount) && ctx.filesCount >= 0
    ? Math.floor(ctx.filesCount)
    : uniqueFiles.length;
  const reworkCount = Number.isFinite(ctx.reworkCount) && ctx.reworkCount >= 0
    ? Math.floor(ctx.reworkCount)
    : Number.isFinite(ctx.retries) && ctx.retries >= 0
      ? Math.floor(ctx.retries)
      : 0;
  const churnLines = Number.isFinite(ctx.estimatedChurnLines) && ctx.estimatedChurnLines >= 0
    ? Math.floor(ctx.estimatedChurnLines)
    : Number.isFinite(ctx.churnLines) && ctx.churnLines >= 0
      ? Math.floor(ctx.churnLines)
      : 0;
  const rawText = [
    ctx.taskType,
    ctx.summary,
    ctx.description,
    ctx.title,
    ctx.promptDigest,
    Array.isArray(ctx.tags) ? ctx.tags.join(' ') : '',
  ]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ');
  const explicitLane = typeof ctx.lane === 'string' ? ctx.lane.trim().toUpperCase() : '';
  const hasHighRiskFlag = Boolean(
    ctx.hasArchitectureChange || ctx.hasSecurityChange || ctx.hasDbMigration || ctx.multiModule
  );
  const hasLKeyword = L_TIER_SIGNAL_RE.test(rawText);
  const hasSKeyword = S_TIER_SIGNAL_RE.test(rawText);

  const reasons = [];
  let complexity = 'M';
  let downgradedBlocked = false;
  let escalatedFrom = null;

  if (
    explicitLane === 'L' ||
    hasHighRiskFlag ||
    hasLKeyword ||
    filesCount > 5 ||
    churnLines > 400 ||
    reworkCount >= 2
  ) {
    complexity = 'L';
    if (reworkCount >= 2) {
      escalatedFrom = filesCount <= 1 ? 'S' : 'M';
      reasons.push(`返工次数已达 ${reworkCount} 次，强制升级至高阶推理模型以破除死循环`);
    }
    if (filesCount > 5) reasons.push(`涉及 ${filesCount} 个文件（>5 文件阈值）`);
    if (hasHighRiskFlag || hasLKeyword) reasons.push('命中架构/安全/数据库迁移或跨模块高风险信号');
    if (explicitLane === 'L') reasons.push('显式指定 L 级任务车道');
    if (churnLines > 400) reasons.push(`预计代码改动量较大 (${churnLines} 行)`);
  } else if (
    (explicitLane === 'S' || (filesCount <= 1 && (hasSKeyword || filesCount === 1 || rawText.length > 0))) &&
    filesCount <= 1 &&
    churnLines <= 80 &&
    !hasLKeyword &&
    !hasHighRiskFlag
  ) {
    if (reworkCount > 0) {
      complexity = 'M';
      downgradedBlocked = true;
      escalatedFrom = 'S';
      reasons.push(`当前存在活跃返工 (${reworkCount} 次)，禁止降级至 S 级轻量模型，维持 M 级标准模型`);
    } else if (explicitLane === 'S' || hasSKeyword || (filesCount === 1 && !ctx.nonTrivialLogic)) {
      complexity = 'S';
      reasons.push(
        hasSKeyword
          ? '单文件文案/配置/Lint 微调，适合使用轻量快速模型降本提速'
          : '单文件小范围改动且无返工，推荐轻量快速模型'
      );
    } else {
      complexity = 'M';
      reasons.push('常规单模块实现/修复，推荐标准主力模型');
    }
  } else {
    complexity = 'M';
    if (reworkCount > 0) {
      downgradedBlocked = true;
      reasons.push(`当前存在返工 (${reworkCount} 次)，禁止降级至 S 级模型`);
    }
    if (filesCount >= 2 && filesCount <= 5) {
      reasons.push(`跨 ${filesCount} 个文件的功能/缺陷修复（2–5 文件 M 级区间）`);
    } else if (reasons.length === 0) {
      reasons.push('标准跨文件/单模块研发任务，推荐标准主力模型');
    }
  }

  const tierInfo = MODEL_TIER_ADVISORY[complexity];
  return {
    complexity: tierInfo.complexity,
    recommendedModelTier: tierInfo.recommendedModelTier,
    tierLabel: tierInfo.tierLabel,
    downgradedBlocked,
    escalatedFrom,
    metrics: {
      filesCount,
      churnLines,
      reworkCount,
    },
    reasons,
    guidance:
      complexity === 'S'
        ? 'S 级微调：优先使用轻量快速模型（light），免走重型多波次编排以节省 Token。'
        : complexity === 'L'
          ? 'L 级复杂/高返工：架构统筹与排障升级使用高推理模型（reasoning），并按独立切片拆分子任务。'
          : 'M 级常规：使用标准主力模型（standard）实现与修复，验证阶段保持独立核查。',
  };
}

export function computeReworkAttribution(state) {
  const raw = state && state.reworkStats && typeof state.reworkStats === 'object' ? state.reworkStats : {};
  const proxyTurns = state && state.proxyMetrics && Number.isFinite(state.proxyMetrics.turns)
    ? state.proxyMetrics.turns
    : 0;
  const totalTurns = Number.isFinite(raw.totalTurns) && raw.totalTurns >= proxyTurns ? raw.totalTurns : proxyTurns;
  const reworkCount = Number.isFinite(raw.reworkCount) && raw.reworkCount >= 0 ? raw.reworkCount : 0;
  const reworkTurns = Number.isFinite(raw.reworkTurns) && raw.reworkTurns >= 0 ? raw.reworkTurns : 0;
  const reworkTokens = Number.isFinite(raw.reworkTokens) && raw.reworkTokens >= 0 ? raw.reworkTokens : 0;
  const totalMeteredTokens =
    Number.isFinite(raw.totalMeteredTokens) && raw.totalMeteredTokens >= 0
      ? raw.totalMeteredTokens
      : state && state.meteredMetrics && Number.isFinite(state.meteredMetrics.tokensUsed)
        ? state.meteredMetrics.tokensUsed
        : 0;

  let reworkRatio = 0;
  if (totalMeteredTokens > 0 && reworkTokens > 0) {
    reworkRatio = Number(Math.max(0, Math.min(1, reworkTokens / totalMeteredTokens)).toFixed(4));
  } else if (totalTurns > 0 && reworkTurns > 0) {
    reworkRatio = Number(Math.max(0, Math.min(1, reworkTurns / totalTurns)).toFixed(4));
  } else if (totalTurns > 0 && reworkCount > 0) {
    reworkRatio = Number(Math.max(0, Math.min(1, reworkCount / totalTurns)).toFixed(4));
  }

  return {
    reworkCount,
    reworkTurns,
    reworkTokens,
    totalTurns,
    totalMeteredTokens,
    reworkRatio,
    activeRework: reworkCount > 0 || Boolean(state && (state.breakerOpen || state.premiseCheckPending)),
    reworkReasons: Array.isArray(raw.reworkReasons) ? raw.reworkReasons.slice(-10) : [],
  };
}

const WRITE_TOOL_RE = /^(?:edit|write|multiedit|create_file|patch|apply_patch|edit_file|write_file|replace_file_content|notebookedit)$/i;
const SHELL_TOOL_RE = /^(?:bash|shell|sh|powershell|pwsh|terminal|run_command|exec)$/i;

const OFF_MILESTONE_HINT_RE =
  /(?:顺便(?:加|改|做)|另外(?:加|做|改)|新增页面|新功能|换个框架|重构整个|支付模块|后台管理)/i;

function makeGuidanceId(prefix = 'gd') {
  const stamp = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15) + 'Z';
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${stamp}_${rand}`;
}

export function normalizeErrorText(rawErr) {
  let s = String(rawErr || '');
  if (!s.trim()) return '';
  s = scrubText(s);
  // Strip ISO timestamps and clock timestamps
  s = s.replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, '<TS>');
  s = s.replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, '<TIME>');
  // Strip Windows and POSIX absolute paths
  s = s.replace(/[A-Za-z]:\\(?:[^\s:'"()\[\],;]+\\)*[^\s:'"()\[\],;]*/g, '<PATH>');
  s = s.replace(/(?:^|[\s(['"])\/(?:[^\s:'"()\[\],;]+\/)+[^\s:'"()\[\],;]*/g, (m) => {
    const lead = m[0] === '/' ? '' : m[0];
    return `${lead}<PATH>`;
  });
  // Strip line:col and line/col numbers and hex pointers
  s = s.replace(/:\d+(?::\d+)?\b/g, ':<LINE>');
  s = s.replace(/\b(?:line|col(?:umn)?)\s+\d+\b/gi, '<LOC>');
  s = s.replace(/\b0x[0-9a-f]+\b/gi, '<HEX>');
  s = s.replace(/\s+/g, ' ').trim().toLowerCase();
  return s;
}

export function computeErrorSignature(rawErr) {
  const normalized = normalizeErrorText(rawErr);
  if (!normalized) return '0000000000';
  return sha256Buffer(normalized).slice(0, 10);
}

export function isCodeFilePath(filePath) {
  const norm = normalizePathSlashes(String(filePath || '').trim()).replace(/^\.\//, '');
  if (!norm) return false;
  const base = path.posix.basename(norm);
  return CODE_FILE_EXT_RE.test(base) || CODE_MANIFEST_NAME_RE.test(base);
}

export function isPathAllowedInPurityState(filePath, purityState, projectRoot = '') {
  let norm = normalizePathSlashes(String(filePath || '').trim());
  if (!norm) return true;
  if (projectRoot && path.isAbsolute(filePath)) {
    const rel = normalizePathSlashes(path.relative(projectRoot, filePath));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      norm = rel;
    }
  }
  norm = norm.replace(/^\.\//, '');

  if (norm === '.dev-coach' || norm.startsWith('.dev-coach/')) return true;
  if (norm === '.git' || norm.startsWith('.git/')) return true;
  if (norm === '.dev-coach-tmp' || norm.startsWith('.dev-coach-tmp/')) return true;

  if (purityState === 'GRILL_SPEC_LOCKED') {
    if (norm === 'specs' || norm.startsWith('specs/')) return true;
    return !isCodeFilePath(norm);
  }
  if (purityState === 'QA_READONLY_LOCKED') {
    if (norm === 'qa' || norm.startsWith('qa/')) return true;
    return !isCodeFilePath(norm);
  }
  return true;
}

export function detectDestructiveCommand(commandText) {
  const rawCmd = String(commandText || '').trim();
  if (!rawCmd) return { blocked: false, matches: [] };
  const cmd = rawCmd.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim();
  const matches = [];
  for (const rule of DESTRUCTIVE_CMD_RULES) {
    if (rule.regex.test(cmd) || rule.regex.test(rawCmd)) {
      matches.push({
        id: rule.id,
        severity: rule.severity || 'critical',
        label: rule.label,
      });
    }
  }
  if (
    (/\bdrizzle-kit\s+push\b/i.test(cmd) && /(?:^|\s)--force(?:\s|$)/i.test(cmd)) ||
    (/\bdrizzle-kit\s+push\b/i.test(rawCmd) && /(?:^|\s)--force(?:\s|$)/i.test(rawCmd))
  ) {
    matches.push({
      id: 'drizzle-push-force',
      severity: 'critical',
      label: 'drizzle-kit push --force',
    });
  }
  return {
    blocked: matches.length > 0,
    matches,
  };
}

export function detectFileOscillation(editWindow) {
  if (!Array.isArray(editWindow) || editWindow.length < 6) {
    return { oscillating: false, files: [] };
  }
  const recent = editWindow.slice(-6);
  const seq = recent
    .map((entry) => {
      const files = Array.isArray(entry?.files) ? entry.files.filter(Boolean) : [];
      return files.slice().sort().join('|');
    })
    .filter(Boolean);
  if (seq.length < 6) {
    return { oscillating: false, files: [] };
  }
  const distinct = new Set(seq);
  if (distinct.size === 2) {
    let alternations = 0;
    for (let i = 1; i < seq.length; i += 1) {
      if (seq[i] !== seq[i - 1]) alternations += 1;
    }
    if (alternations >= 3) {
      return { oscillating: true, files: [...distinct] };
    }
  }
  if (distinct.size === 1) {
    return { oscillating: true, files: [...distinct] };
  }
  return { oscillating: false, files: [] };
}

function resolveStewardConfig(configRaw) {
  const stewardCfg = configRaw && configRaw.steward && typeof configRaw.steward === 'object' ? configRaw.steward : {};
  const warnRatio =
    typeof stewardCfg.capacityWarnRatio === 'number' && stewardCfg.capacityWarnRatio > 0 && stewardCfg.capacityWarnRatio < 1
      ? stewardCfg.capacityWarnRatio
      : 0.7;
  const hardRatio =
    typeof stewardCfg.capacityHardRatio === 'number' && stewardCfg.capacityHardRatio > warnRatio && stewardCfg.capacityHardRatio <= 1
      ? stewardCfg.capacityHardRatio
      : 0.85;
  const maxRetryLoop =
    Number.isInteger(stewardCfg.maxRetryLoop) && stewardCfg.maxRetryLoop >= 2 ? stewardCfg.maxRetryLoop : 3;
  const rawBudget =
    stewardCfg.maxProxyBudget && typeof stewardCfg.maxProxyBudget === 'object' ? stewardCfg.maxProxyBudget : {};
  const maxProxyBudget = {
    maxTurns: Number.isInteger(rawBudget.maxTurns) && rawBudget.maxTurns > 0 ? rawBudget.maxTurns : DEFAULT_MAX_PROXY_BUDGET.maxTurns,
    maxFiles: Number.isInteger(rawBudget.maxFiles) && rawBudget.maxFiles > 0 ? rawBudget.maxFiles : DEFAULT_MAX_PROXY_BUDGET.maxFiles,
    maxChurnLines:
      Number.isInteger(rawBudget.maxChurnLines) && rawBudget.maxChurnLines > 0
        ? rawBudget.maxChurnLines
        : DEFAULT_MAX_PROXY_BUDGET.maxChurnLines,
    maxRetries: Number.isInteger(rawBudget.maxRetries) && rawBudget.maxRetries > 0 ? rawBudget.maxRetries : DEFAULT_MAX_PROXY_BUDGET.maxRetries,
  };
  return { warnRatio, hardRatio, maxRetryLoop, maxProxyBudget };
}

export function computeContextCapacity(state, configRaw = null) {
  const { warnRatio, hardRatio, maxProxyBudget } = resolveStewardConfig(configRaw);
  const rawProxy = state && state.proxyMetrics && typeof state.proxyMetrics === 'object' ? state.proxyMetrics : {};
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

  const metered = state && state.meteredMetrics && typeof state.meteredMetrics === 'object' ? state.meteredMetrics : null;
  if (metered && Number.isFinite(metered.tokensUsed) && Number.isFinite(metered.tokenLimit) && metered.tokenLimit > 0) {
    const rawRatio = metered.tokensUsed / metered.tokenLimit;
    const ratio = Number(Math.max(0, Math.min(1, rawRatio)).toFixed(4));
    const badge = ratio >= hardRatio ? 'HARD_ROTATE' : ratio >= warnRatio ? 'SOFT_WARN' : 'GREEN';
    return {
      mode: 'metered',
      ratio,
      badge,
      confidence: 'metered',
      tokensUsed: metered.tokensUsed,
      tokenLimit: metered.tokenLimit,
      proxyDetails,
    };
  }

  const turnRatio = proxyDetails.turns / proxyDetails.maxTurns;
  const weightedRatio =
    0.4 * (proxyDetails.filesTouched / proxyDetails.maxFiles) +
    0.35 * (proxyDetails.churnLines / proxyDetails.maxChurnLines) +
    0.25 * (proxyDetails.retries / proxyDetails.maxRetries);
  const ratio = Number(Math.max(0, Math.min(1, Math.max(turnRatio, weightedRatio))).toFixed(4));
  const badge = ratio >= hardRatio ? 'HARD_ROTATE' : ratio >= warnRatio ? 'SOFT_WARN' : 'GREEN';
  return {
    mode: 'estimated',
    ratio,
    badge,
    confidence: 'estimated',
    tokensUsed: null,
    tokenLimit: null,
    proxyDetails,
  };
}

export function createDefaultStewardState({ projectId = '', worktreeId = null, sessionId = null } = {}) {
  const base = {
    schemaVersion: STEWARD_SCHEMA_VERSION,
    projectId: String(projectId || ''),
    worktreeId: worktreeId || null,
    sessionId: sessionId || null,
    purityState: 'IDLE_UNBOUND',
    purityReason: '',
    unlockedByUser: false,
    premiseCheckPending: false,
    premiseErrorSignature: null,
    premiseNote: null,
    breakerOpen: false,
    breakerReason: null,
    processedEventIds: [],
    errorCounters: {},
    editWindow: [],
    touchedFiles: [],
    proxyMetrics: {
      turns: 0,
      filesTouched: 0,
      churnLines: 0,
      retries: 0,
    },
    meteredMetrics: null,
    contextCapacity: null,
    reworkStats: {
      reworkCount: 0,
      reworkTurns: 0,
      reworkTokens: 0,
      totalTurns: 0,
      totalMeteredTokens: 0,
      lastSessionMeteredTokens: 0,
      reworkReasons: [],
    },
    g1SoftWarnAcked: false,
    latestHandoffPath: null,
    updatedAt: new Date().toISOString(),
  };
  base.contextCapacity = computeContextCapacity(base);
  base.reworkAttribution = computeReworkAttribution(base);
  return base;
}

export function normalizeStewardState(raw, defaults = {}) {
  const def = createDefaultStewardState(defaults);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return def;
  }
  const processed = Array.isArray(raw.processedEventIds)
    ? raw.processedEventIds.filter((id) => typeof id === 'string' && id.trim()).slice(-PROCESSED_EVENT_BUFFER_SIZE)
    : [];
  const rawProxy = raw.proxyMetrics && typeof raw.proxyMetrics === 'object' ? raw.proxyMetrics : {};
  const touchedFiles = Array.isArray(raw.touchedFiles)
    ? [...new Set(raw.touchedFiles.filter((f) => typeof f === 'string' && f.trim()))]
    : [];

  const next = {
    schemaVersion: STEWARD_SCHEMA_VERSION,
    projectId: typeof raw.projectId === 'string' && raw.projectId ? raw.projectId : def.projectId,
    worktreeId: raw.worktreeId !== undefined ? raw.worktreeId : def.worktreeId,
    sessionId: typeof raw.sessionId === 'string' && raw.sessionId ? raw.sessionId : def.sessionId,
    purityState: PURITY_STATES.has(raw.purityState) ? raw.purityState : def.purityState,
    purityReason: typeof raw.purityReason === 'string' ? raw.purityReason : '',
    unlockedByUser: Boolean(raw.unlockedByUser),
    premiseCheckPending: Boolean(raw.premiseCheckPending),
    premiseErrorSignature: typeof raw.premiseErrorSignature === 'string' ? raw.premiseErrorSignature : null,
    premiseNote: typeof raw.premiseNote === 'string' ? raw.premiseNote : null,
    breakerOpen: Boolean(raw.breakerOpen),
    breakerReason: typeof raw.breakerReason === 'string' ? raw.breakerReason : null,
    processedEventIds: processed,
    errorCounters:
      raw.errorCounters && typeof raw.errorCounters === 'object' && !Array.isArray(raw.errorCounters)
        ? { ...raw.errorCounters }
        : {},
    editWindow: Array.isArray(raw.editWindow) ? raw.editWindow.slice(-6) : [],
    touchedFiles,
    proxyMetrics: {
      turns: Number.isFinite(rawProxy.turns) && rawProxy.turns >= 0 ? rawProxy.turns : 0,
      filesTouched:
        Number.isFinite(rawProxy.filesTouched) && rawProxy.filesTouched >= 0
          ? rawProxy.filesTouched
          : touchedFiles.length,
      churnLines: Number.isFinite(rawProxy.churnLines) && rawProxy.churnLines >= 0 ? rawProxy.churnLines : 0,
      retries: Number.isFinite(rawProxy.retries) && rawProxy.retries >= 0 ? rawProxy.retries : 0,
    },
    meteredMetrics:
      raw.meteredMetrics &&
      typeof raw.meteredMetrics === 'object' &&
      Number.isFinite(raw.meteredMetrics.tokensUsed) &&
      Number.isFinite(raw.meteredMetrics.tokenLimit)
        ? {
            tokensUsed: raw.meteredMetrics.tokensUsed,
            tokenLimit: raw.meteredMetrics.tokenLimit,
          }
        : null,
    contextCapacity: null,
    reworkStats: (() => {
      const rw = raw.reworkStats && typeof raw.reworkStats === 'object' && !Array.isArray(raw.reworkStats)
        ? raw.reworkStats
        : {};
      return {
        reworkCount: Number.isFinite(rw.reworkCount) && rw.reworkCount >= 0 ? rw.reworkCount : 0,
        reworkTurns: Number.isFinite(rw.reworkTurns) && rw.reworkTurns >= 0 ? rw.reworkTurns : 0,
        reworkTokens: Number.isFinite(rw.reworkTokens) && rw.reworkTokens >= 0 ? rw.reworkTokens : 0,
        totalTurns: Number.isFinite(rw.totalTurns) && rw.totalTurns >= 0 ? rw.totalTurns : 0,
        totalMeteredTokens: Number.isFinite(rw.totalMeteredTokens) && rw.totalMeteredTokens >= 0 ? rw.totalMeteredTokens : 0,
        lastSessionMeteredTokens:
          Number.isFinite(rw.lastSessionMeteredTokens) && rw.lastSessionMeteredTokens >= 0 ? rw.lastSessionMeteredTokens : 0,
        reworkReasons: Array.isArray(rw.reworkReasons)
          ? rw.reworkReasons.filter((r) => typeof r === 'string' && r.trim()).slice(-10)
          : [],
      };
    })(),
    g1SoftWarnAcked: Boolean(raw.g1SoftWarnAcked),
    latestHandoffPath: typeof raw.latestHandoffPath === 'string' ? raw.latestHandoffPath : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : def.updatedAt,
  };
  next.contextCapacity = computeContextCapacity(next, defaults.config || null);
  next.reworkAttribution = computeReworkAttribution(next);
  return next;
}

function pushProcessedEventId(state, eventId) {
  if (!eventId || typeof eventId !== 'string') return false;
  if (state.processedEventIds.includes(eventId)) {
    return true;
  }
  state.processedEventIds.push(eventId);
  if (state.processedEventIds.length > PROCESSED_EVENT_BUFFER_SIZE) {
    state.processedEventIds.splice(0, state.processedEventIds.length - PROCESSED_EVENT_BUFFER_SIZE);
  }
  return false;
}

export function transitionPhase(currentState, targetPhase, options = {}) {
  const next = normalizeStewardState(currentState, options);
  const phaseMap = {
    idle: 'IDLE_UNBOUND',
    IDLE_UNBOUND: 'IDLE_UNBOUND',
    grill: 'GRILL_SPEC_LOCKED',
    GRILL_SPEC_LOCKED: 'GRILL_SPEC_LOCKED',
    apply: 'APPLY_UNLOCKED',
    APPLY_UNLOCKED: 'APPLY_UNLOCKED',
    's-lane': 'S_LANE_OR_BUGFIX_UNLOCKED',
    's_lane': 'S_LANE_OR_BUGFIX_UNLOCKED',
    bugfix: 'S_LANE_OR_BUGFIX_UNLOCKED',
    S_LANE_OR_BUGFIX_UNLOCKED: 'S_LANE_OR_BUGFIX_UNLOCKED',
    qa: 'QA_READONLY_LOCKED',
    QA_READONLY_LOCKED: 'QA_READONLY_LOCKED',
  };
  const resolved = phaseMap[String(targetPhase || '').trim()] || null;
  if (!resolved) {
    throw new Error(`无效的阶段状态: ${targetPhase}`);
  }
  let finalState = resolved;
  if (resolved === 'IDLE_UNBOUND' && options.applyApproved) {
    finalState = 'APPLY_UNLOCKED';
  }
  next.purityState = finalState;
  next.purityReason = typeof options.reason === 'string' ? scrubText(options.reason) : `phase:${finalState}`;
  if (finalState !== 'S_LANE_OR_BUGFIX_UNLOCKED') {
    next.unlockedByUser = false;
  }
  next.updatedAt = new Date().toISOString();
  return next;
}

export function recordPremiseNote(currentState, rawNote) {
  const note = scrubText(String(rawNote || '').trim());
  if (!note) {
    throw new Error('premise 需要非空的证伪前提说明 (--note)');
  }
  const next = normalizeStewardState(currentState);
  next.premiseCheckPending = false;
  next.premiseNote = note;
  next.updatedAt = new Date().toISOString();
  return next;
}

function buildGuidanceCard({
  guardId,
  severity,
  title,
  plainReason,
  choices,
  resumePrompt,
  code = null,
  blocked = false,
  metadata = {},
  projectId = '',
  sessionId = null,
}) {
  return scrubObject({
    guidanceId: makeGuidanceId('gd'),
    guardId,
    code,
    severity,
    blocked: Boolean(blocked),
    createdAt: new Date().toISOString(),
    title,
    plainReason,
    choices: Array.isArray(choices) ? choices.slice(0, 3) : [],
    resumePrompt,
    status: 'unread',
    projectId: projectId || undefined,
    sessionId: sessionId || null,
    metadata,
  });
}

function extractTargetFiles(payload) {
  const out = [];
  if (!payload || typeof payload !== 'object') return out;
  if (Array.isArray(payload.targetFiles)) {
    for (const f of payload.targetFiles) {
      if (typeof f === 'string' && f.trim()) out.push(normalizePathSlashes(f.trim()));
    }
  }
  for (const key of ['filePath', 'file_path', 'path', 'target_file']) {
    if (typeof payload[key] === 'string' && payload[key].trim()) {
      out.push(normalizePathSlashes(payload[key].trim()));
    }
  }
  return [...new Set(out)];
}

export function derivePetState(state, guidanceCards = [], context = {}) {
  if (context.celebrating === true) return 'celebrating';
  if (state.breakerOpen || state.premiseCheckPending) return 'blocked';
  if (guidanceCards.some((g) => g && (g.blocked || g.severity === 'block'))) return 'blocked';
  if (guidanceCards.some((g) => g && g.severity === 'warn')) return 'warning';
  if (state.contextCapacity && state.contextCapacity.badge === 'HARD_ROTATE') return 'warning';
  if (state.contextCapacity && state.contextCapacity.badge === 'SOFT_WARN') return 'warning';
  if (context.eventType === 'session.end') return 'sleeping';
  if (state.sessionId || context.eventType) return 'guarding';
  return 'sleeping';
}

export function buildHandoffDocument({
  slug = 'workspace',
  projectName = 'Dev Coach Project',
  purityState = 'IDLE_UNBOUND',
  waveInfo = '',
  completedTasks = [],
  remainingTasks = [],
  verifiedFiles = [],
  constraints = [],
  nextCommand = '',
  checkpointTag = null,
  reason = '',
}) {
  const safeSlug = String(slug || 'workspace').trim() || 'workspace';
  const safeProject = scrubText(projectName);
  const doneList = Array.isArray(completedTasks) && completedTasks.length > 0
    ? completedTasks.map((t) => `- [x] ${scrubText(t)}`)
    : ['- (暂无已完成切片记录)'];
  const todoList = Array.isArray(remainingTasks) && remainingTasks.length > 0
    ? remainingTasks.map((t) => `- [ ] ${scrubText(t)}`)
    : ['- [ ] 核对当前里程碑下一步切片并执行验证'];
  const filesList = Array.isArray(verifiedFiles) && verifiedFiles.length > 0
    ? verifiedFiles.map((f) => `- \`${scrubText(f)}\``)
    : ['- (尚无已登记的变更文件)'];
  const redlines = [
    `所有凭据与密钥均已强制脱敏为 \`${REDACTED_TOKEN}\`，严禁回填明文密钥`,
    '只改当前 `plan.md` 白名单内文件，先跑 `spec-check.mjs --check-scope --json` 再存档',
    ...(Array.isArray(constraints) ? constraints.map((c) => scrubText(c)) : []),
  ];
  const uniqueNextCmd = scrubText(
    nextCommand ||
      (safeSlug !== 'workspace'
        ? `node .dev-coach/scripts/progress.mjs status --slug ${safeSlug} --json`
        : 'node .dev-coach/scripts/steward.mjs status --json')
  );

  const md = [
    `# 会话交接简报：${safeProject} (${safeSlug})`,
    '',
    `- 生成时间: ${new Date().toISOString()}`,
    `- 交接原因: ${scrubText(reason || '上下文窗口轮换 / 分支隔离交接')}`,
    ...(checkpointTag ? [`- 保护检查点: \`${scrubText(checkpointTag)}\``] : []),
    '',
    '## 1. 当前目标',
    `- 项目: ${safeProject}`,
    `- 活跃里程碑 / 主题: \`${safeSlug}\``,
    '',
    '## 2. 所处门禁与波次',
    `- 阶段纯度锁 (G3): \`${purityState}\``,
    `- 波次进度: ${scrubText(waveInfo || '按当前里程碑进度继续推进')}`,
    '',
    '## 3. 已完成 vs 剩余任务',
    '### 已完成',
    ...doneList,
    '### 剩余任务',
    ...todoList,
    '',
    '## 4. 已验证关键文件',
    ...filesList,
    '',
    `## 5. 红线与 ${REDACTED_TOKEN} 脱敏约束`,
    ...redlines.map((line) => `- ${line}`),
    '',
    '## 6. 下一步唯一命令',
    '```bash',
    uniqueNextCmd,
    '```',
    '',
  ].join('\n');

  const rawPrompt = [
    `请接力项目【${safeProject}】（里程碑 \`${safeSlug}\`，门禁 \`${purityState}\`）。`,
    checkpointTag ? `交接前已存档检查点 \`${checkpointTag}\`。` : '',
    `剩余重点：${(remainingTasks[0] && scrubText(remainingTasks[0])) || '继续推进当前切片并运行验证'}。`,
    `红线：严禁输出真实密钥（统一使用 ${REDACTED_TOKEN}），不得修改范围外文件。`,
    `请先只读核对最新交接文档，然后执行唯一启动命令：\`${uniqueNextCmd}\` 并继续下一步。`,
  ]
    .filter(Boolean)
    .join(' ');

  const scrubbedPrompt = scrubText(rawPrompt);
  const starterPrompt =
    scrubbedPrompt.length <= 1200 ? scrubbedPrompt : `${scrubbedPrompt.slice(0, 1197)}...`;

  return {
    markdown: scrubText(md),
    starterPrompt,
  };
}

export function evaluateStewardEvent(rawEvent, currentState = null, context = {}) {
  const event = scrubObject(rawEvent && typeof rawEvent === 'object' ? rawEvent : {});
  const config = context.config || null;
  const { maxRetryLoop } = resolveStewardConfig(config);
  const state = normalizeStewardState(currentState, {
    projectId: event.projectId || context.projectId || '',
    worktreeId: context.worktreeId || null,
    sessionId: event.sessionId || null,
    config,
  });

  if (event.eventId && pushProcessedEventId(state, event.eventId)) {
    state.contextCapacity = computeContextCapacity(state, config);
    state.reworkAttribution = computeReworkAttribution(state);
    return {
      duplicate: true,
      nextState: state,
      guidanceCards: [],
      primaryGuidance: null,
      blocked: false,
      handoffRequired: false,
      handoffReason: null,
      petState: derivePetState(state, [], { eventType: event.eventType }),
      breakerAlertMessage: null,
      reworkAttribution: state.reworkAttribution,
      routingRecommendation: recommendModelTier({
        targetFiles: state.touchedFiles,
        churnLines: state.proxyMetrics.churnLines,
        reworkCount: state.reworkAttribution.reworkCount,
        lane: context.lane || undefined,
      }),
    };
  }

  const eventType = String(event.eventType || 'tool.after');
  const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
  const targetFiles = extractTargetFiles(payload);
  const activeSlug = context.activeSlug || payload.slug || payload.activeSlug || '';

  // Session start rotation reset when switching to a brand-new sessionId
  if (eventType === 'session.start' && event.sessionId && event.sessionId !== state.sessionId) {
    state.sessionId = event.sessionId;
    state.proxyMetrics = { turns: 0, filesTouched: 0, churnLines: 0, retries: 0 };
    state.touchedFiles = [];
    state.meteredMetrics = null;
    state.errorCounters = {};
    state.editWindow = [];
    state.premiseCheckPending = false;
    state.premiseErrorSignature = null;
    state.breakerOpen = false;
    state.breakerReason = null;
    state.g1SoftWarnAcked = false;
    state.reworkStats.lastSessionMeteredTokens = 0;
  } else if (event.sessionId && !state.sessionId) {
    state.sessionId = event.sessionId;
  }

  // Track proxy metrics and metered usage
  let eventDeltaMeteredTokens = 0;
  if (eventType === 'prompt.submitted') {
    state.proxyMetrics.turns += 1;
    state.reworkStats.totalTurns += 1;
  } else if (eventType === 'tool.after') {
    state.proxyMetrics.turns += 1;
    state.reworkStats.totalTurns += 1;
  } else if (eventType === 'file.edited') {
    for (const f of targetFiles) {
      if (!state.touchedFiles.includes(f)) {
        state.touchedFiles.push(f);
      }
    }
    state.proxyMetrics.filesTouched = state.touchedFiles.length;
    const churn = Number(payload.diffChurnLines);
    if (Number.isFinite(churn) && churn > 0) {
      state.proxyMetrics.churnLines += Math.round(churn);
    }
    if (targetFiles.length > 0) {
      state.editWindow.push({
        files: targetFiles,
        ts: event.timestamp || new Date().toISOString(),
      });
      if (state.editWindow.length > 6) {
        state.editWindow = state.editWindow.slice(-6);
      }
    }
  } else if (
    eventType === 'model.usage' ||
    (eventType === 'session.idle' &&
      (payload.confidence === 'metered' || (payload.meteredMetrics && typeof payload.meteredMetrics === 'object')))
  ) {
    const usageSrc =
      eventType === 'session.idle' && payload.meteredMetrics && typeof payload.meteredMetrics === 'object'
        ? { ...payload, ...payload.meteredMetrics }
        : payload;
    if (usageSrc.confidence === 'metered' || (eventType === 'session.idle' && payload.meteredMetrics)) {
      const tokensUsed = Number.isFinite(usageSrc.tokensUsed)
        ? usageSrc.tokensUsed
        : (Number(usageSrc.inputTokens) || 0) + (Number(usageSrc.outputTokens) || 0);
      const tokenLimit = Number.isFinite(usageSrc.tokenLimit)
        ? usageSrc.tokenLimit
        : Number(usageSrc.contextWindowTokens) || 0;
      if (tokenLimit > 0) {
        state.meteredMetrics = { tokensUsed, tokenLimit };
      } else if (Number.isFinite(usageSrc.saturationRatio) && usageSrc.saturationRatio >= 0) {
        state.meteredMetrics = {
          tokensUsed: Math.round(usageSrc.saturationRatio * 100000),
          tokenLimit: 100000,
        };
      }
      const explicitDelta = Number.isFinite(usageSrc.deltaTokens) && usageSrc.deltaTokens >= 0
        ? Math.round(usageSrc.deltaTokens)
        : null;
      if (explicitDelta !== null) {
        eventDeltaMeteredTokens = explicitDelta;
      } else if (Number.isFinite(tokensUsed) && tokensUsed >= 0) {
        const prevSessionTokens = state.reworkStats.lastSessionMeteredTokens || 0;
        eventDeltaMeteredTokens = tokensUsed >= prevSessionTokens ? tokensUsed - prevSessionTokens : tokensUsed;
        state.reworkStats.lastSessionMeteredTokens = tokensUsed;
      }
      if (eventDeltaMeteredTokens > 0) {
        state.reworkStats.totalMeteredTokens += eventDeltaMeteredTokens;
      }
    } else if (eventType === 'model.usage' && payload.proxyMetrics && typeof payload.proxyMetrics === 'object') {
      const pm = payload.proxyMetrics;
      const prevTurns = state.proxyMetrics.turns;
      if (Number.isFinite(pm.turns)) state.proxyMetrics.turns = Math.max(state.proxyMetrics.turns, pm.turns);
      if (state.proxyMetrics.turns > prevTurns) {
        state.reworkStats.totalTurns += (state.proxyMetrics.turns - prevTurns);
      }
      if (Number.isFinite(pm.filesTouched)) state.proxyMetrics.filesTouched = Math.max(state.proxyMetrics.filesTouched, pm.filesTouched);
      if (Number.isFinite(pm.diffChurnLines)) state.proxyMetrics.churnLines = Math.max(state.proxyMetrics.churnLines, pm.diffChurnLines);
      if (Number.isFinite(pm.errorRetries)) state.proxyMetrics.retries = Math.max(state.proxyMetrics.retries, pm.errorRetries);
    }
  }

  const emitted = [];
  let blocked = false;
  let handoffRequired = false;
  let handoffReason = null;
  let breakerAlertMessage = null;
  let celebrating = false;

  // --- G5_LOOP_SCOPE_BREAKER ---
  const rawErr =
    (eventType === 'test.result' && payload.passed === false && (payload.error || payload.errorMessage || payload.summary || payload.stderr || 'test failed')) ||
    (eventType === 'tool.after' && typeof payload.exitCode === 'number' && payload.exitCode !== 0 && (payload.error || payload.stderr || payload.summary)) ||
    null;

  if (eventType === 'test.result' && payload.passed === true) {
    state.premiseCheckPending = false;
    state.premiseErrorSignature = null;
    state.breakerOpen = false;
    state.breakerReason = null;
    state.editWindow = [];
    state.errorCounters = {};
  } else if (rawErr) {
    state.proxyMetrics.retries += 1;
    const sig = computeErrorSignature(rawErr);
    const nextCount = (state.errorCounters[sig] || 0) + 1;
    state.errorCounters[sig] = nextCount;
    state.reworkStats.reworkCount += 1;
    state.reworkStats.reworkTurns += 1;
    if (eventDeltaMeteredTokens > 0) {
      state.reworkStats.reworkTokens += eventDeltaMeteredTokens;
    }
    if (!state.reworkStats.reworkReasons.includes(`retry:${sig}`)) {
      state.reworkStats.reworkReasons = [...state.reworkStats.reworkReasons, `retry:${sig}`].slice(-10);
    }

    if (nextCount >= maxRetryLoop) {
      state.breakerOpen = true;
      state.premiseCheckPending = false;
      state.breakerReason = 'same_error_loop';
      blocked = true;
      handoffRequired = true;
      handoffReason = `G5 3 轮同类错误熔断 (sig=${sig})`;
      breakerAlertMessage = scrubText(`连续 ${nextCount} 次触发同类错误 [${sig}]：${String(rawErr).slice(0, 140)}`);
      emitted.push(
        buildGuidanceCard({
          guardId: 'G5_LOOP_SCOPE_BREAKER',
          code: 'BREAKER_OPEN',
          severity: 'block',
          blocked: true,
          title: '连续 3 轮卡在同类报错，已触发急停熔断',
          plainReason: `同类错误签名 ${sig} 已连续失败 ${nextCount} 次，继续盲改容易越改越乱。`,
          choices: [
            { key: 'A', label: '一键时光机回退到安全版本 (推荐)', action: 'checkpoint_restore' },
            { key: 'B', label: '生成交接包并换新会话理清思路', action: 'handoff_create' },
            { key: 'C', label: '我已确认风险，手动接管继续', action: 'unlock_override' },
          ],
          resumePrompt: `已触发 G5 3 轮熔断（错误签名 ${sig}）。请先停下直接改码，根据我选择的操作执行回退或交接。`,
          metadata: { errorSignature: sig, retryCount: nextCount, reason: 'same_error_loop' },
          projectId: state.projectId,
          sessionId: state.sessionId,
        })
      );
    } else if (nextCount === 2) {
      state.premiseCheckPending = true;
      state.premiseErrorSignature = sig;
      blocked = true;
      emitted.push(
        buildGuidanceCard({
          guardId: 'G5_LOOP_SCOPE_BREAKER',
          code: 'PREMISE_CHECK_REQUIRED',
          severity: 'block',
          blocked: true,
          title: '第 2 轮同类报错：必须先做前提证伪 (attack-the-premise)',
          plainReason: `同一报错（签名 ${sig}）已连续失败 2 轮。在写第 3 轮修改前，必须先写出 1 句话隐含前提并做最小验证。`,
          choices: [
            { key: 'A', label: '记录前提证伪说明并解锁第 3 轮 (推荐)', action: 'record_premise' },
            { key: 'B', label: '换新会话重新梳理上下文', action: 'handoff_create' },
            { key: 'C', label: '回退到上一检查点', action: 'checkpoint_restore' },
          ],
          resumePrompt: `已连续 2 次卡在报错 ${sig}（FORCE_ATTACK_THE_PREMISE）。请先用 1 句话写出一直默认成立的前提并跑 1 个最小隔离实验证伪，再执行 node .dev-coach/scripts/steward.mjs premise --note "<前提结论>" 解锁第 3 轮修改。`,
          metadata: {
            errorSignature: sig,
            retryCount: nextCount,
            actionHint: 'FORCE_ATTACK_THE_PREMISE',
          },
          projectId: state.projectId,
          sessionId: state.sessionId,
        })
      );
    }
  }

  // Block 3rd edit if premiseCheckPending is still active
  const toolName = String(payload.toolName || '');
  const isWriteAction =
    eventType === 'file.edited' ||
    (eventType === 'tool.before' && (WRITE_TOOL_RE.test(toolName) || targetFiles.length > 0));
  const isShellAction =
    eventType === 'tool.before' &&
    (SHELL_TOOL_RE.test(toolName) || (typeof payload.command === 'string' && payload.command.trim().length > 0));
  if (
    state.premiseCheckPending &&
    !state.breakerOpen &&
    isWriteAction &&
    !emitted.some((g) => g.guardId === 'G5_LOOP_SCOPE_BREAKER')
  ) {
    blocked = true;
    emitted.push(
      buildGuidanceCard({
        guardId: 'G5_LOOP_SCOPE_BREAKER',
        code: 'PREMISE_CHECK_REQUIRED',
        severity: 'block',
        blocked: true,
        title: '尚未完成前提证伪，已拦截第 3 轮改码',
        plainReason: '第 2 轮失败后必须先记录 1 句话前提证伪实验结论（steward.mjs premise --note "..."），才允许继续改写代码。',
        choices: [
          { key: 'A', label: '记录前提证伪说明 (推荐)', action: 'record_premise' },
          { key: 'B', label: '换新会话整理思路', action: 'handoff_create' },
          { key: 'C', label: '回退到安全检查点', action: 'checkpoint_restore' },
        ],
        resumePrompt: '请先执行 `node .dev-coach/scripts/steward.mjs premise --note "<1句话前提证伪结论>"`，再继续修改代码。',
        metadata: {
          errorSignature: state.premiseErrorSignature,
          actionHint: 'FORCE_ATTACK_THE_PREMISE',
        },
        projectId: state.projectId,
        sessionId: state.sessionId,
      })
    );
  }

  // Check A <-> B file oscillation
  const osc = detectFileOscillation(state.editWindow);
  if (eventType === 'file.edited' && osc.oscillating && !state.breakerOpen) {
    state.breakerOpen = true;
    state.breakerReason = 'file_oscillation';
    blocked = true;
    state.reworkStats.reworkCount += 1;
    state.reworkStats.reworkTurns += 1;
    if (!state.reworkStats.reworkReasons.includes('file_oscillation')) {
      state.reworkStats.reworkReasons = [...state.reworkStats.reworkReasons, 'file_oscillation'].slice(-10);
    }
    breakerAlertMessage = scrubText(`检测到短窗口内反复震荡修改同一批文件 (${osc.files.join(', ')}) 且未通过测试`);
    emitted.push(
      buildGuidanceCard({
        guardId: 'G5_LOOP_SCOPE_BREAKER',
        code: 'BREAKER_OPEN',
        severity: 'block',
        blocked: true,
        title: '检测到反复来回改写同一文件，已触发震荡熔断',
        plainReason: `最近 6 次文件修改一直在 ${osc.files.join('、')} 间来回打转且没有测试通过。`,
        choices: [
          { key: 'A', label: '一键时光机回退到安全版本 (推荐)', action: 'checkpoint_restore' },
          { key: 'B', label: '生成交接包换新会话重理', action: 'handoff_create' },
          { key: 'C', label: '我确认风险，手动接管继续', action: 'unlock_override' },
        ],
        resumePrompt: '检测到 A<->B 震荡修改熔断，请先运行最小复现验证或选择回退检查点。',
        metadata: { reason: 'file_oscillation', files: osc.files },
        projectId: state.projectId,
        sessionId: state.sessionId,
      })
    );
  }

  // Check destructive shell/DB command
  const cmdText = typeof payload.command === 'string' ? payload.command : '';
  if (cmdText && (eventType === 'tool.before' || SHELL_TOOL_RE.test(toolName) || context.dbGuardResult)) {
    const cmdInspect = detectDestructiveCommand(cmdText);
    const dbBlocked = Boolean(context.dbGuardResult && context.dbGuardResult.blocked);
    if (cmdInspect.blocked || dbBlocked) {
      const rules = cmdInspect.matches.length > 0
        ? cmdInspect.matches
        : Array.isArray(context.dbGuardResult?.matches)
          ? context.dbGuardResult.matches
          : [{ id: 'destructive-cmd', severity: 'critical', label: '高危破坏性命令' }];
      state.breakerOpen = true;
      state.breakerReason = 'destructive_command';
      blocked = true;
      breakerAlertMessage = scrubText(`拦截高危破坏性命令: ${rules.map((r) => r.label).join(', ')}`);
      emitted.push(
        buildGuidanceCard({
          guardId: 'G5_LOOP_SCOPE_BREAKER',
          code: 'BREAKER_OPEN',
          severity: 'block',
          blocked: true,
          title: '拦截到高危删库/清库/强覆盖命令',
          plainReason: `命令命中安全红线（${rules.map((r) => r.label).join('、')}），未做快照与确认前禁止执行。`,
          choices: [
            { key: 'A', label: '中止执行并保留当前安全状态 (推荐)', action: 'checkpoint_save' },
            { key: 'B', label: '生成交接包并由人工核对后再操作', action: 'handoff_create' },
            { key: 'C', label: '我已知晓后果，人工确认放行', action: 'unlock_override' },
          ],
          resumePrompt: `高危命令已被拦截（${rules.map((r) => r.label).join('、')}）。请先通过 db-guard.mjs snapshot 或 checkpoint.mjs save 做好保护，再确认安全替代命令。`,
          metadata: { reason: 'destructive_command', rules },
          projectId: state.projectId,
          sessionId: state.sessionId,
        })
      );
    }
  }

  // Check G5 forbiddenViolations
  const rawForbiddenViolations = Array.isArray(context.scopeCheck?.forbiddenViolations)
    ? context.scopeCheck.forbiddenViolations
    : [];
  const forbiddenViolations = rawForbiddenViolations.map((v) =>
    typeof v === 'string'
      ? v
      : v?.file
        ? (v.matchedRule ? `${v.file} (${v.matchedRule})` : v.file)
        : String(v)
  );
  if (forbiddenViolations.length > 0) {
    state.breakerOpen = true;
    state.breakerReason = 'forbidden_scope_violation';
    blocked = true;
    breakerAlertMessage = scrubText(`触碰禁止修改清单: ${forbiddenViolations.join(', ')}`);
    emitted.push(
      buildGuidanceCard({
        guardId: 'G5_LOOP_SCOPE_BREAKER',
        code: 'BREAKER_OPEN',
        severity: 'block',
        blocked: true,
        title: '触碰了 plan.md 明确禁止修改的模块',
        plainReason: `本次改动触及禁止触碰清单：${forbiddenViolations.join('、')}。`,
        choices: [
          { key: 'A', label: '回退越界修改 (推荐)', action: 'checkpoint_restore' },
          { key: 'B', label: '生成交接包并拆出新分支', action: 'handoff_create' },
          { key: 'C', label: '我已确认风险，解除熔断', action: 'unlock_override' },
        ],
        resumePrompt: `改动命中 plan.md 禁止清单（${forbiddenViolations.join('、')}），请回退越界修改或先更新规格范围。`,
        metadata: { reason: 'forbidden_scope_violation', forbiddenViolations },
        projectId: state.projectId,
        sessionId: state.sessionId,
      })
    );
  }

  // Block subsequent write/shell tool.before and file.edited while breakerOpen remains true
  if (
    state.breakerOpen &&
    (isWriteAction || isShellAction) &&
    !emitted.some((g) => g.guardId === 'G5_LOOP_SCOPE_BREAKER' && g.code === 'BREAKER_OPEN')
  ) {
    blocked = true;
    emitted.push(
      buildGuidanceCard({
        guardId: 'G5_LOOP_SCOPE_BREAKER',
        code: 'BREAKER_OPEN',
        severity: 'block',
        blocked: true,
        title: 'G5 熔断器仍处于开启状态，已拦截后续改码/命令执行',
        plainReason: `当前存在未解除的 G5 熔断（原因: ${state.breakerReason || 'breaker_open'}），在通过验证测试或人工确认解锁前禁止继续改写代码或执行命令。`,
        choices: [
          { key: 'A', label: '一键时光机回退到安全版本 (推荐)', action: 'checkpoint_restore' },
          { key: 'B', label: '生成交接包并换新会话理清思路', action: 'handoff_create' },
          { key: 'C', label: '我已确认风险，手动接管继续', action: 'unlock_override' },
        ],
        resumePrompt: `G5 熔断器处于开启状态（${state.breakerReason || 'breaker_open'}）。请先回退检查点、通过验证测试，或通过 steward.mjs action 解锁后再继续。`,
        metadata: { reason: state.breakerReason || 'breaker_open', breakerStillOpen: true },
        projectId: state.projectId,
        sessionId: state.sessionId,
      })
    );
  }

  // --- G3_PHASE_PURITY ---
  if (
    (state.purityState === 'GRILL_SPEC_LOCKED' || state.purityState === 'QA_READONLY_LOCKED') &&
    isWriteAction &&
    !state.unlockedByUser
  ) {
    const violatingFiles = targetFiles.filter(
      (f) => !isPathAllowedInPurityState(f, state.purityState, context.projectRoot || '')
    );
    if (violatingFiles.length > 0) {
      blocked = true;
      const isQa = state.purityState === 'QA_READONLY_LOCKED';
      emitted.push(
        buildGuidanceCard({
          guardId: 'G3_PHASE_PURITY',
          code: isQa ? 'QA_READONLY_BLOCK' : 'GRILL_SPEC_BLOCK',
          severity: 'block',
          blocked: true,
          title: isQa ? '交付测试只读裁判期：禁止修改业务源码' : '需求/规格未确认：禁止提前改业务源码',
          plainReason: isQa
            ? `当前处于 QA 只测不改阶段（${state.purityState}），尝试写入业务源码 ${violatingFiles.join('、')} 已被拦截。`
            : `当前处于方案对齐门禁期（${state.purityState}），尚未通过 spec-check 放行，尝试写入 ${violatingFiles.join('、')} 已被拦截。`,
          choices: [
            { key: 'A', label: '守住规则：撤回修改，继续当前门禁/测试 (推荐)', action: 'dismiss' },
            { key: 'B', label: '这是 ≤2 文件微改/修 Bug：解锁 S 级快修通道', action: 'unlock_s_lane' },
            { key: 'C', label: isQa ? '返回修复：用户确认退出只读测试态' : '人工放行本次编辑', action: 'unlock_override' },
          ],
          resumePrompt: isQa
            ? `当前处于 QA_READONLY_LOCKED（只测不改），不得直接改 ${violatingFiles.join('、')}。若用户已确认缺陷单并明确指令“返回修复”，请先切换状态再修。`
            : `当前处于 GRILL_SPEC_LOCKED，不得直接改 ${violatingFiles.join('、')}。请先完成 specs/ 确认并通过 spec-check.mjs --stage apply --require-approved。`,
          metadata: { purityState: state.purityState, violatingFiles },
          projectId: state.projectId,
          sessionId: state.sessionId,
        })
      );
    }
  }

  // Handle QA_READONLY_LOCKED on generic Stop / session.idle
  if (state.purityState === 'QA_READONLY_LOCKED' && eventType === 'session.idle') {
    const qaPassed =
      Boolean(context.qaCheck && context.qaCheck.passed === true) &&
      (Number(context.qaCheck?.openP0Count) || 0) === 0;
    if (qaPassed) {
      state.purityState = context.applyApproved ? 'APPLY_UNLOCKED' : 'IDLE_UNBOUND';
      state.purityReason = 'qa_check_passed';
      celebrating = true;
    }
    // Otherwise NEVER unlock on generic Stop hook!
  }

  // --- G2_SPEC_DRIFT ---
  const focusCheckObj =
    context.focusCheck && typeof context.focusCheck === 'object'
      ? context.focusCheck
      : payload.focusCheck && typeof payload.focusCheck === 'object'
        ? payload.focusCheck
        : null;
  const rawFocusFindings = Array.isArray(focusCheckObj?.findings)
    ? focusCheckObj.findings
    : Array.isArray(payload.focusFindings)
      ? payload.focusFindings
      : [];
  const divergenceRuleSet = new Set([
    'EXCLUDED_SCENARIO_VIOLATION',
    'OVER_DEFENSIVE_TRY_CATCH',
    'SILENT_FALLBACK_CHAIN',
    'CHURN_BLOAT_WARNING',
  ]);
  const relevantFocusFindings = rawFocusFindings.filter(
    (f) => f && (f.severity === 'error' || divergenceRuleSet.has(f.ruleId))
  );

  const isSLaneBypass = state.purityState === 'S_LANE_OR_BUGFIX_UNLOCKED' || context.lane === 's';
  const sLaneExplicitDivergence =
    isSLaneBypass &&
    relevantFocusFindings.some(
      (f) =>
        f.severity === 'error' ||
        f.ruleId === 'EXCLUDED_SCENARIO_VIOLATION' ||
        f.ruleId === 'OVER_DEFENSIVE_TRY_CATCH'
    );

  if (relevantFocusFindings.length > 0 && (!isSLaneBypass || sLaneExplicitDivergence)) {
    const hasError = relevantFocusFindings.some((f) => f.severity === 'error');
    const ruleSummary = [...new Set(relevantFocusFindings.map((f) => `${f.ruleId}${f.file ? `@${f.file}` : ''}`))];
    emitted.push(
      buildGuidanceCard({
        guardId: 'G2_SPEC_DRIFT',
        code: 'DIVERGENCE_DETECTED',
        severity: hasError ? 'block' : 'warn',
        blocked: hasError,
        title: '检测到过度防御或发散至非目标场景',
        plainReason: `当前任务检测到 ${relevantFocusFindings.length} 项反发散/过度防御信号：${ruleSummary.slice(0, 5).join('、')}。`,
        choices: [
          { key: 'A', label: '删掉多余防御/非目标分支，回归主路径 (推荐)', action: 'trim_to_happy_path' },
          { key: 'B', label: '把该边界想法记入 specs/backlog.md，本次不做', action: 'append_backlog' },
          { key: 'C', label: '确实需要该场景，先更新 brief.md 再实现', action: 'revert_to_grill_spec_locked' },
        ],
        resumePrompt: `检测到 G2 发散/过度防御（${ruleSummary.slice(0, 5).join('、')}）。请选择 A(删掉多余防御回归主路径) / B(记入 specs/backlog.md 本次不做) / C(确实需要，先更新 brief.md 再实现)。`,
        metadata: { activeSlug, focusFindings: relevantFocusFindings },
        projectId: state.projectId,
        sessionId: state.sessionId,
      })
    );
  }

  if (!isSLaneBypass) {
    const outOfScopeFiles = Array.isArray(context.scopeCheck?.outOfScopeFiles)
      ? context.scopeCheck.outOfScopeFiles
      : [];
    const promptDigest = typeof payload.promptDigest === 'string' ? payload.promptDigest : '';
    const promptDrift =
      eventType === 'prompt.submitted' &&
      (payload.mentionsOutOfScopeTarget === true ||
        context.offMilestonePrompt === true ||
        (Boolean(activeSlug) && OFF_MILESTONE_HINT_RE.test(promptDigest)));

    if ((outOfScopeFiles.length > 0 && (eventType === 'file.edited' || eventType === 'tool.after')) || promptDrift) {
      const driftTargets = outOfScopeFiles.length > 0 ? outOfScopeFiles : ['新偏离需求'];
      emitted.push(
        buildGuidanceCard({
          guardId: 'G2_SPEC_DRIFT',
          code: 'DRIFT_DETECTED',
          severity: 'warn',
          blocked: false,
          title: '检测到超出当前里程碑范围的改动或新需求',
          plainReason: `当前活跃里程碑为 ${activeSlug || '当前任务'}，但检测到范围外目标：${driftTargets.join('、')}。`,
          choices: [
            { key: 'A', label: '先记入需求池 (推荐)', action: 'append_backlog' },
            { key: 'B', label: '开独立并行分支去做', action: 'worktree_create' },
            { key: 'C', label: '更新原需求并重过门禁', action: 'revert_to_grill_spec_locked' },
          ],
          resumePrompt: `检测到 G2 需求漂移（${driftTargets.join('、')}）。请确认选择 A(记入 specs/backlog.md) / B(worktree 隔离做) / C(回退更新 specs/active/${activeSlug || '<slug>'}/ 并重过门禁)。`,
          metadata: { activeSlug, outOfScopeFiles, promptDrift },
          projectId: state.projectId,
          sessionId: state.sessionId,
        })
      );
    }
  }

  // --- G1_CAPACITY_FOCUS ---
  const capacity = computeContextCapacity(state, config);
  state.contextCapacity = capacity;
  if (capacity.badge === 'HARD_ROTATE') {
    handoffRequired = true;
    handoffReason = handoffReason || `G1 上下文脑容量达到硬阈值 (${Math.round(capacity.ratio * 100)}%)`;
    emitted.push(
      buildGuidanceCard({
        guardId: 'G1_CAPACITY_FOCUS',
        code: 'HARD_ROTATE',
        severity: 'warn',
        blocked: false,
        title: '上下文脑容量已接近上限，建议立即交接换新会话',
        plainReason: `当前${capacity.confidence === 'metered' ? '真实用量' : '代理估算'}已达 ${Math.round(capacity.ratio * 100)}%，继续长对话容易遗忘前面约定。`,
        choices: [
          { key: 'A', label: '立即存档并生成交接提示词 (推荐)', action: 'handoff_create' },
          { key: 'B', label: '仅保存检查点稍后切换', action: 'checkpoint_save' },
          { key: 'C', label: '忽略本次提醒继续', action: 'dismiss' },
        ],
        resumePrompt: '脑容量已达 85% 阈值，已准备交接简报。请复制 Starter Prompt 在新会话继续。',
        metadata: { contextCapacity: capacity },
        projectId: state.projectId,
        sessionId: state.sessionId,
      })
    );
  } else if (capacity.badge === 'SOFT_WARN' && !state.g1SoftWarnAcked) {
    emitted.push(
      buildGuidanceCard({
        guardId: 'G1_CAPACITY_FOCUS',
        code: 'SOFT_WARN',
        severity: 'warn',
        blocked: false,
        title: '脑容量已用约 70%，建议完成当前小切片后换新对话',
        plainReason: `当前${capacity.confidence === 'metered' ? '真实用量' : '代理估算'}占用 ${Math.round(capacity.ratio * 100)}%，不要在长对话里顺手塞新需求。`,
        choices: [
          { key: 'A', label: '继续完成当前小切片并自动存档 (推荐)', action: 'checkpoint_save' },
          { key: 'B', label: '现在就生成交接包换新会话', action: 'handoff_create' },
          { key: 'C', label: '忽略本次提醒', action: 'dismiss' },
        ],
        resumePrompt: '当前上下文占用约 70%，请专心收尾当前小切片并运行 checkpoint.mjs save。',
        metadata: { contextCapacity: capacity },
        projectId: state.projectId,
        sessionId: state.sessionId,
      })
    );
  }

  // --- G4_SESSION_HANDOFF ---
  if (context.handoffTrigger || handoffRequired) {
    handoffRequired = true;
    handoffReason = handoffReason || String(context.handoffTrigger || 'manual_handoff');
    emitted.push(
      buildGuidanceCard({
        guardId: 'G4_SESSION_HANDOFF',
        code: 'HANDOFF_READY',
        severity: 'info',
        blocked: false,
        title: '新会话交接包已准备就绪',
        plainReason: `触发原因：${handoffReason}。已为你准备好保护存档与精简启动提示词。`,
        choices: [
          { key: 'A', label: '确认交接并复制新会话启动词 (推荐)', action: 'handoff_create' },
          { key: 'B', label: '保存检查点后稍后切换', action: 'checkpoint_save' },
          { key: 'C', label: '暂时留在当前会话', action: 'dismiss' },
        ],
        resumePrompt: '交接包已就绪，请在新会话中粘贴 Starter Prompt 继续开发。',
        metadata: { reason: handoffReason, activeSlug },
        projectId: state.projectId,
        sessionId: state.sessionId,
      })
    );
  }

  if (context.celebrating === true) {
    celebrating = true;
  }

  // Order emitted cards strictly by GUARD_PRECEDENCE
  const rank = (guardId) => {
    const idx = GUARD_PRECEDENCE.indexOf(guardId);
    return idx === -1 ? 999 : idx;
  };
  emitted.sort((a, b) => rank(a.guardId) - rank(b.guardId));

  const petState = derivePetState(state, emitted, { eventType, celebrating });
  state.reworkAttribution = computeReworkAttribution(state);
  const routingRecommendation = recommendModelTier({
    targetFiles: state.touchedFiles.length > 0 ? state.touchedFiles : targetFiles,
    churnLines: state.proxyMetrics.churnLines,
    reworkCount: state.reworkAttribution.reworkCount,
    lane: context.lane || undefined,
    promptDigest: typeof payload.promptDigest === 'string' ? payload.promptDigest : '',
    summary: typeof payload.summary === 'string' ? payload.summary : '',
  });
  state.updatedAt = new Date().toISOString();

  return {
    duplicate: false,
    nextState: state,
    guidanceCards: emitted,
    primaryGuidance: emitted[0] || null,
    blocked,
    handoffRequired,
    handoffReason,
    breakerAlertMessage,
    petState,
    reworkAttribution: state.reworkAttribution,
    routingRecommendation,
  };
}

export function applyActionToState(currentState, { guardId = '', choiceKey = 'DISMISS', actionId = '' } = {}) {
  const next = normalizeStewardState(currentState);
  const resolvedAction = String(actionId || '').trim();
  const choice = String(choiceKey || 'DISMISS').trim().toUpperCase();

  if (resolvedAction === 'unlock_s_lane') {
    next.purityState = 'S_LANE_OR_BUGFIX_UNLOCKED';
    next.purityReason = 'user_selected_s_lane';
    next.unlockedByUser = true;
    next.breakerOpen = false;
  } else if (resolvedAction === 'unlock_override' || choice === 'OVERRIDE') {
    next.unlockedByUser = true;
    next.breakerOpen = false;
    next.breakerReason = null;
    next.premiseCheckPending = false;
    if (next.purityState === 'QA_READONLY_LOCKED') {
      next.purityState = 'S_LANE_OR_BUGFIX_UNLOCKED';
      next.purityReason = 'user_return_to_fix_override';
    }
  } else if (resolvedAction === 'revert_to_grill_spec_locked' || (guardId === 'G2_SPEC_DRIFT' && choice === 'C')) {
    next.purityState = 'GRILL_SPEC_LOCKED';
    next.purityReason = 'g2_spec_update';
    next.unlockedByUser = false;
  } else if (resolvedAction === 'checkpoint_restore') {
    next.breakerOpen = false;
    next.breakerReason = null;
    next.premiseCheckPending = false;
    next.errorCounters = {};
    next.editWindow = [];
  } else if (resolvedAction === 'dismiss' || choice === 'DISMISS') {
    if (guardId === 'G1_CAPACITY_FOCUS') {
      next.g1SoftWarnAcked = true;
    }
  }

  if (guardId === 'G1_CAPACITY_FOCUS' && (resolvedAction === 'dismiss' || choice === 'C')) {
    next.g1SoftWarnAcked = true;
  }

  next.updatedAt = new Date().toISOString();
  return next;
}
