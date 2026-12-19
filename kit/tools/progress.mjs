#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  VALID_COMMAND_STYLES,
  DEFAULT_COMMAND_STYLE,
  VALID_ADAPTERS,
  parseAdaptersList,
  getActiveCommandNames,
  resolveProjectCommandStyle,
  syncProjectCommandStyle,
  syncProjectAdapters,
} from './command-style.mjs';
import {
  SUPPORTED_MODES as VALID_MODES,
  VALID_SCOPE_PROFILES,
  DEFAULT_SCOPE_PROFILE,
} from './lib/constants.mjs';
import {
  isValidSlug,
  expandEqualsArgs,
  readJsonSafe,
  tryGit,
  resolveCanonicalProjectRoot,
} from './lib/fs-git.mjs';
import {
  parseTomlHeader,
  splitTomlKeyValue,
  parseStrictTomlInt,
  parseTomlInlineTable,
  collectTomlStatements,
} from './lib/toml.mjs';
import {
  tryRegisterProject,
  tryUpdatePetState,
} from './lib/hub-registry.mjs';
import {
  STEWARD_SCHEMA_VERSION,
  normalizeStewardState,
  evaluateStewardEvent,
  buildHandoffDocument,
  derivePetState,
} from './lib/steward-engine.mjs';

const SLEEP_VIEW = new Int32Array(new SharedArrayBuffer(4));
const TRANSIENT_FS_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES']);

function resolveProgressPaths(targetRoot = process.cwd()) {
  const projectRoot = path.resolve(targetRoot || process.cwd());
  const devCoachDir = path.join(projectRoot, '.dev-coach');
  return {
    projectRoot,
    devCoachDir,
    configPath: path.join(devCoachDir, 'config.json'),
    milestonePath: path.join(devCoachDir, 'milestone-progress.json'),
    milestonesDir: path.join(devCoachDir, 'milestones'),
    statePath: path.join(devCoachDir, 'state.json'),
    stateLockPath: path.join(devCoachDir, '.state.lock'),
    codexConfigPath: path.join(projectRoot, '.codex', 'config.toml'),
  };
}

function resolveValidatedTargetRoot(rawTarget, fallbackRoot = process.cwd()) {
  const candidate = rawTarget !== undefined && rawTarget !== null && String(rawTarget).trim()
    ? String(rawTarget).trim()
    : '';
  if (rawTarget !== undefined && !candidate) {
    throw new Error('--target 缺少目标项目目录路径');
  }
  const resolved = path.resolve(candidate || fallbackRoot || process.cwd());
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`目标项目目录不存在或不是有效目录: ${resolved}`);
  }
  return resolved;
}

const VALID_CATEGORIES = new Set(['ui', 'non-ui']);
const VALID_PROJECT_TYPES = new Set(['new', 'existing']);
const VALID_LAYOUT_STYLES = new Set(['en', 'zh']);
const DEFAULT_LAYOUT_STYLE = 'en';
const VALID_SYNC_MODES = new Set(['wave', 'manual', 'off']);
const VALID_EXECUTION_MODES = new Set(['manager-nested', 'flat-fallback']);
const VALID_TASK_STATUSES = new Set(['pending', 'in_progress', 'done', 'blocked']);
const VALID_ROLES = new Set(['coach-manager', 'coach-explorer', 'coach-worker', 'coach-verifier']);
const VALID_AGENT_STATUSES = new Set(['running', 'completed', 'failed', 'idle']);
const VALID_ALERT_LEVELS = new Set(['info', 'warn', 'breaker']);

const FREE_TEXT_FLAGS = new Set([
  '--title',
  '--notes',
  '--message',
  '--fallback-reason',
  '--project-name',
  '--label',
  '--tasks-json',
  '--files',
  '--owner',
  '--id',
  '--task-id',
  '--slug',
]);

function printHelp() {
  console.log('用法: node .dev-coach/scripts/progress.mjs <子命令> [参数] [--target <dir>] [--json] [--help]');
  console.log('管理 .dev-coach/config.json 初始配置与 .dev-coach/milestone-progress.json 里程碑实时进度。');
  console.log('');
  console.log('子命令:');
  console.log('  init-config      [--mode managed|stealth] [--category ui|non-ui] [--layout-style en|zh]');
  console.log('                   [--scope-profile personal|internal|production]');
  console.log('                   [--command-style pinyin|en|both] [--agents cursor|codex|agents|组合]');
  console.log('                   [--manager true|false] [--sync wave|manual|off]');
  console.log('                   [--project-name "..."] [--project-type new|existing] [--poll-ms <N>] [--target <dir>] [--json]');
  console.log('  get-config       [--target <dir>] [--json]');
  console.log('  init-milestone   --slug <slug> --id <M1> --title "<标题>" [--mode manager-nested|flat-fallback]');
  console.log('                   [--fallback-reason "<原因>"] [--waves <N>] [--tasks-json <JSON>] [--target <dir>] [--json]');
  console.log('  update-task      --id <T1> --status <pending|in_progress|done|blocked> [--slug <slug>]');
  console.log('                   [--owner <agent>] [--files <a,b|JSON>] [--notes "<说明>"] [--wave <N>] [--target <dir>] [--json]');
  console.log('  subagent         --id <agentId> --role <coach-manager|coach-explorer|coach-worker|coach-verifier>');
  console.log('                   --status <running|completed|failed|idle> [--slug <slug>] [--task-id <T1>] [--target <dir>] [--json]');
  console.log('  checkpoint       --label "<说明>" [--slug <slug>] [--task-id <T1>] [--target <dir>] [--json]');
  console.log('  alert            --level <info|warn|breaker> --message "<说明>" [--slug <slug>] [--target <dir>] [--json]');
  console.log('  record-cost      [--slug <slug>] [--tier S|M|L] [--metered-tokens <N>] [--estimated-turns <N>]');
  console.log('                   [--rework-count <N>] [--rework-tokens <N>] [--rework-turns <N>] [--mode add|set] [--target <dir>] [--json]');
  console.log('  list-milestones  [--target <dir>] [--json]');
  console.log('  switch-milestone --slug <slug> [--target <dir>] [--json]  (别名: resume-milestone)');
  console.log('  status           [--slug <slug>] [--target <dir>] [--json]');
}

function parseFlags(argv, allowedFlags) {
  const opts = {};
  let asJson = false;
  let help = false;
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--json') {
      asJson = true;
      continue;
    }
    if (arg.startsWith('-')) {
      if (!allowedFlags.has(arg)) {
        throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
      }
      const nextVal = argv[i + 1];
      if (nextVal === undefined) {
        throw new Error(`参数 ${arg} 缺少值`);
      }
      if (!FREE_TEXT_FLAGS.has(arg) && nextVal.startsWith('-')) {
        throw new Error(`参数 ${arg} 缺少有效值`);
      }
      opts[arg] = nextVal;
      i += 1;
      continue;
    }
    positional.push(arg);
  }

  return { opts, asJson, help, positional };
}

function sleepSync(ms) {
  Atomics.wait(SLEEP_VIEW, 0, 0, Math.max(1, ms));
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const serialized = JSON.stringify(data, null, 2) + '\n';
  try {
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    let renamed = false;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        fs.renameSync(tmpPath, filePath);
        renamed = true;
        break;
      } catch (err) {
        if (!err || !TRANSIENT_FS_ERRORS.has(err.code) || attempt === 5) {
          break;
        }
        sleepSync(20 * (attempt + 1));
      }
    }
    if (!renamed) {
      fs.writeFileSync(filePath, serialized, 'utf8');
    }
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

function withStateLock(lockPath, fn) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + 10000;
  const staleMs = 30000;
  let acquired = false;

  while (!acquired) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(fd, `${process.pid}\n`);
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
    } catch (err) {
      if (err && (err.code === 'EEXIST' || err.code === 'EISDIR')) {
        let handledEisdirSymlink = false;
        try {
          const stat = fs.lstatSync(lockPath);
          if (stat.isSymbolicLink() || (err.code === 'EEXIST' && Date.now() - stat.mtimeMs > staleMs)) {
            handledEisdirSymlink = true;
            try {
              fs.unlinkSync(lockPath);
            } catch {
              fs.rmSync(lockPath, { recursive: true, force: true });
            }
          }
        } catch {
          // Lock vanished or could not be lstat'd; always check deadline and sleep below
        }
        if (err.code === 'EISDIR' && !handledEisdirSymlink) {
          throw err;
        }
      } else if (!err || !TRANSIENT_FS_ERRORS.has(err.code)) {
        throw err;
      }

      if (Date.now() >= deadline) {
        throw new Error('等待状态锁超时，请稍后重试');
      }
      sleepSync(15 + Math.floor(Math.random() * 25));
    }
  }

  try {
    return fn();
  } finally {
    try {
      fs.rmSync(lockPath, { force: true });
    } catch {
      // ignore lock cleanup failure
    }
  }
}

function buildCleanTomlStatements(raw) {
  const lines = String(raw || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  return collectTomlStatements(lines).map((s) => s.text);
}

function detectCodexNesting(targetRoot = process.cwd()) {
  const { codexConfigPath } = resolveProgressPaths(targetRoot);
  const result = {
    maxDepth: null,
    maxConcurrentThreads: null,
    managerConfigured: false,
  };
  if (!fs.existsSync(codexConfigPath)) {
    return result;
  }
  let raw = '';
  try {
    raw = fs.readFileSync(codexConfigPath, 'utf8');
  } catch {
    return result;
  }
  let section = '';
  for (const line of buildCleanTomlStatements(raw)) {
    const header = parseTomlHeader(line);
    if (header) {
      if (header.kind === 'array-table') {
        section = `[[${header.name}]]`;
      } else {
        section = header.name;
        if (section === 'agents.coach-manager') {
          result.managerConfigured = true;
        }
      }
      continue;
    }
    if (section.startsWith('[[')) continue;
    const kv = splitTomlKeyValue(line);
    if (!kv) continue;

    if (section === '' && kv.key === 'agents' && kv.val.startsWith('{')) {
      const tbl = parseTomlInlineTable(kv.val);
      if (tbl) {
        const d = parseStrictTomlInt(tbl.max_depth);
        if (d !== null) result.maxDepth = d;
        const t = parseStrictTomlInt(tbl.max_concurrent_threads_per_session);
        if (t !== null) result.maxConcurrentThreads = t;
        if (tbl['coach-manager'] && typeof tbl['coach-manager'] === 'object') {
          result.managerConfigured = true;
        }
      }
      continue;
    }

    const fullSegments = section ? [...section.split('.'), ...kv.segments] : kv.segments;
    if (fullSegments.length === 2 && fullSegments[0] === 'agents' && fullSegments[1] === 'max_depth') {
      const n = parseStrictTomlInt(kv.val);
      if (n !== null) result.maxDepth = n;
    } else if (
      fullSegments.length === 2 &&
      fullSegments[0] === 'agents' &&
      fullSegments[1] === 'max_concurrent_threads_per_session'
    ) {
      const n = parseStrictTomlInt(kv.val);
      if (n !== null) result.maxConcurrentThreads = n;
    } else if (fullSegments.length >= 2 && fullSegments[0] === 'agents' && fullSegments[1] === 'coach-manager') {
      result.managerConfigured = true;
    }
  }
  return result;
}

function parseBoolFlag(raw, flagName) {
  const norm = String(raw).trim().toLowerCase();
  if (norm === 'true' || norm === '1' || norm === 'yes') return true;
  if (norm === 'false' || norm === '0' || norm === 'no') return false;
  throw new Error(`${flagName} 必须为 true 或 false`);
}

function parsePositiveInt(raw, flagName) {
  const trimmed = String(raw).trim();
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || String(parsed) !== trimmed) {
    throw new Error(`${flagName} 必须为正整数`);
  }
  return parsed;
}

function parseFilesFlag(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return [];
  let list;
  if (trimmed.startsWith('[')) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`--files JSON 解析失败: ${err.message}`);
    }
    if (!Array.isArray(parsed)) {
      throw new Error('--files 若以 [ 开头必须是 JSON 字符串数组');
    }
    list = parsed.map((item) => {
      if (typeof item !== 'string') {
        throw new Error('--files JSON 数组每项必须是文件路径字符串');
      }
      return item;
    });
  } else {
    list = trimmed.split(/[,\n，]+/);
  }
  const out = [];
  const seen = new Set();
  for (const entry of list) {
    const norm = String(entry || '')
      .trim()
      .replace(/^`+|`+$/g, '')
      .replace(/\\/g, '/')
      .replace(/^\.\//, '');
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

const DEFAULT_STEWARD_PROXY_BUDGET = Object.freeze({
  maxTurns: 24,
  maxFiles: 12,
  maxChurnLines: 900,
  maxRetries: 4,
});

function sanitizeRatio(val, fallback) {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 && val <= 1 ? val : fallback;
}

function sanitizePositiveIntVal(val, fallback) {
  return Number.isInteger(val) && val >= 1 ? val : fallback;
}

function buildDefaultV2ConfigBlocks(targetRoot = process.cwd()) {
  let projectId = null;
  try {
    projectId = resolveCanonicalProjectRoot(targetRoot).projectId;
  } catch {
    projectId = null;
  }
  return {
    hub: {
      enabled: true,
      projectId,
    },
    pet: {
      enabled: true,
      persona: 'auto',
    },
    steward: {
      enabled: true,
      capacityWarnRatio: 0.7,
      capacityHardRatio: 0.85,
      maxRetryLoop: 3,
      maxProxyBudget: { ...DEFAULT_STEWARD_PROXY_BUDGET },
    },
  };
}

function sanitizeV2ConfigBlocks(src, defaults, targetRoot = process.cwd()) {
  const rawHub = src.hub && typeof src.hub === 'object' && !Array.isArray(src.hub) ? src.hub : {};
  const rawPet = src.pet && typeof src.pet === 'object' && !Array.isArray(src.pet) ? src.pet : {};
  const rawSteward =
    src.steward && typeof src.steward === 'object' && !Array.isArray(src.steward) ? src.steward : {};
  const rawBudget =
    rawSteward.maxProxyBudget &&
    typeof rawSteward.maxProxyBudget === 'object' &&
    !Array.isArray(rawSteward.maxProxyBudget)
      ? rawSteward.maxProxyBudget
      : {};
  const defBlocks = defaults && defaults.hub ? defaults : buildDefaultV2ConfigBlocks(targetRoot);
  const defBudget = (defBlocks.steward && defBlocks.steward.maxProxyBudget) || DEFAULT_STEWARD_PROXY_BUDGET;

  return {
    hub: {
      enabled: typeof rawHub.enabled === 'boolean' ? rawHub.enabled : defBlocks.hub.enabled,
      projectId:
        typeof rawHub.projectId === 'string' && rawHub.projectId.trim()
          ? rawHub.projectId.trim()
          : defBlocks.hub.projectId,
    },
    pet: {
      enabled: typeof rawPet.enabled === 'boolean' ? rawPet.enabled : defBlocks.pet.enabled,
      persona:
        typeof rawPet.persona === 'string' && rawPet.persona.trim()
          ? rawPet.persona.trim()
          : defBlocks.pet.persona,
    },
    steward: {
      enabled: typeof rawSteward.enabled === 'boolean' ? rawSteward.enabled : defBlocks.steward.enabled,
      capacityWarnRatio: sanitizeRatio(rawSteward.capacityWarnRatio, defBlocks.steward.capacityWarnRatio),
      capacityHardRatio: sanitizeRatio(rawSteward.capacityHardRatio, defBlocks.steward.capacityHardRatio),
      maxRetryLoop: sanitizePositiveIntVal(rawSteward.maxRetryLoop, defBlocks.steward.maxRetryLoop),
      maxProxyBudget: {
        maxTurns: sanitizePositiveIntVal(rawBudget.maxTurns, defBudget.maxTurns),
        maxFiles: sanitizePositiveIntVal(rawBudget.maxFiles, defBudget.maxFiles),
        maxChurnLines: sanitizePositiveIntVal(rawBudget.maxChurnLines, defBudget.maxChurnLines),
        maxRetries: sanitizePositiveIntVal(rawBudget.maxRetries, defBudget.maxRetries),
      },
    },
  };
}

function buildDefaultConfig(targetRoot = process.cwd()) {
  const { projectRoot, statePath } = resolveProgressPaths(targetRoot);
  const state = readJsonSafe(statePath) || {};
  const validAdaptersOrder = [...VALID_ADAPTERS];
  const stateMode = VALID_MODES.has(state.mode)
    ? state.mode
    : VALID_MODES.has(state.hostingMode)
      ? state.hostingMode
      : 'managed';
  const stateType = VALID_PROJECT_TYPES.has(state.projectType) ? state.projectType : 'new';
  const stateCommandStyle =
    typeof state.commandStyle === 'string' && VALID_COMMAND_STYLES.has(state.commandStyle.trim().toLowerCase())
      ? state.commandStyle.trim().toLowerCase()
      : DEFAULT_COMMAND_STYLE;
  const stateAdaptersList = Array.isArray(state.adapters)
    ? state.adapters.map((x) => String(x).trim().toLowerCase()).filter((x) => VALID_ADAPTERS.has(x))
    : [];
  const stateAdapters = validAdaptersOrder.filter((a) => stateAdaptersList.includes(a));
  const defaultAdapters = stateAdapters.length > 0 ? stateAdapters : ['cursor', 'codex'];
  const v2Blocks = buildDefaultV2ConfigBlocks(projectRoot);
  return {
    version: 1,
    initialized: false,
    mode: stateMode,
    projectName: typeof state.projectName === 'string' && state.projectName.trim()
      ? state.projectName.trim()
      : path.basename(projectRoot),
    projectType: stateType,
    projectCategory: 'non-ui',
    scopeProfile: DEFAULT_SCOPE_PROFILE,
    layoutStyle: DEFAULT_LAYOUT_STYLE,
    adapters: defaultAdapters,
    commandStyle: stateCommandStyle,
    managerEnabled: true,
    progressSync: 'wave',
    boardAutoPollMs: 2000,
    codexNesting: detectCodexNesting(projectRoot),
    ...v2Blocks,
    updatedAt: null,
  };
}

function sanitizeConfig(raw, defaults = null, targetRoot = process.cwd()) {
  const resolvedDefaults = defaults || buildDefaultConfig(targetRoot);
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const validAdaptersOrder = [...VALID_ADAPTERS];
  const rawStyle = typeof src.commandStyle === 'string' ? src.commandStyle.trim().toLowerCase() : '';
  const rawLayoutStyle = typeof src.layoutStyle === 'string' ? src.layoutStyle.trim().toLowerCase() : '';
  const rawScopeProfile = typeof src.scopeProfile === 'string' ? src.scopeProfile.trim().toLowerCase() : '';
  const srcAdaptersList = Array.isArray(src.adapters)
    ? src.adapters.map((x) => String(x).trim().toLowerCase()).filter((x) => VALID_ADAPTERS.has(x))
    : [];
  const rawAdapters = validAdaptersOrder.filter((a) => srcAdaptersList.includes(a));
  const v2Blocks = sanitizeV2ConfigBlocks(src, resolvedDefaults, targetRoot);
  return {
    version: 1,
    initialized: typeof src.initialized === 'boolean' ? src.initialized : resolvedDefaults.initialized,
    mode: VALID_MODES.has(src.mode) ? src.mode : resolvedDefaults.mode,
    projectName:
      typeof src.projectName === 'string' && src.projectName.trim()
        ? src.projectName.trim()
        : resolvedDefaults.projectName,
    projectType: VALID_PROJECT_TYPES.has(src.projectType) ? src.projectType : resolvedDefaults.projectType,
    projectCategory: VALID_CATEGORIES.has(src.projectCategory) ? src.projectCategory : resolvedDefaults.projectCategory,
    scopeProfile: VALID_SCOPE_PROFILES.has(rawScopeProfile) ? rawScopeProfile : resolvedDefaults.scopeProfile,
    layoutStyle: VALID_LAYOUT_STYLES.has(rawLayoutStyle) ? rawLayoutStyle : resolvedDefaults.layoutStyle,
    adapters: rawAdapters.length > 0 ? rawAdapters : resolvedDefaults.adapters,
    commandStyle: VALID_COMMAND_STYLES.has(rawStyle) ? rawStyle : resolvedDefaults.commandStyle,
    managerEnabled:
      typeof src.managerEnabled === 'boolean' ? src.managerEnabled : resolvedDefaults.managerEnabled,
    progressSync: VALID_SYNC_MODES.has(src.progressSync) ? src.progressSync : resolvedDefaults.progressSync,
    boardAutoPollMs:
      Number.isInteger(src.boardAutoPollMs) && src.boardAutoPollMs > 0
        ? src.boardAutoPollMs
        : resolvedDefaults.boardAutoPollMs,
    codexNesting: detectCodexNesting(targetRoot),
    ...v2Blocks,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : resolvedDefaults.updatedAt,
  };
}

function computeCompletionPercent(tasks) {
  const total = Array.isArray(tasks) ? tasks.length : 0;
  if (total === 0) return 0;
  const done = tasks.filter((t) => t && t.status === 'done').length;
  return Math.round((done / total) * 100);
}

function computeMilestoneStatus(tasks) {
  if (!Array.isArray(tasks) || tasks.length === 0) return 'planned';
  if (tasks.every((t) => t.status === 'done')) return 'completed';
  if (tasks.some((t) => t.status === 'in_progress')) return 'in_progress';
  if (tasks.some((t) => t.status === 'blocked')) return 'blocked';
  if (tasks.some((t) => t.status === 'done')) return 'in_progress';
  return 'planned';
}

function sanitizeCostMeta(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const tierRaw = typeof src.tier === 'string' ? src.tier.trim().toUpperCase() : '';
  const tier = tierRaw === 'S' || tierRaw === 'M' || tierRaw === 'L' ? tierRaw : null;
  const nonNegInt = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  return {
    tier,
    meteredTokens: nonNegInt(src.meteredTokens),
    estimatedTurns: nonNegInt(src.estimatedTurns),
    reworkCount: nonNegInt(src.reworkCount),
    reworkTurns: nonNegInt(src.reworkTurns),
    reworkTokens: nonNegInt(src.reworkTokens),
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : null,
  };
}

function parseNonNegInt(raw, flagName) {
  const trimmed = String(raw).trim();
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(parsed) || parsed < 0 || String(parsed) !== trimmed) {
    throw new Error(`${flagName} 必须为非负整数`);
  }
  return parsed;
}

function sanitizeMilestoneDoc(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (!Array.isArray(parsed.tasks)) parsed.tasks = [];
  if (!Array.isArray(parsed.subagents)) parsed.subagents = [];
  if (!Array.isArray(parsed.checkpoints)) parsed.checkpoints = [];
  if (!Array.isArray(parsed.alerts)) parsed.alerts = [];
  parsed.costMeta = sanitizeCostMeta(parsed.costMeta);
  return parsed;
}

function milestonePathForSlug(targetRoot, slug) {
  const { milestonesDir } = resolveProgressPaths(targetRoot);
  return path.join(milestonesDir, `${slug}.json`);
}

function readMilestoneOrFail(targetRoot) {
  const { milestonePath } = resolveProgressPaths(targetRoot);
  if (!fs.existsSync(milestonePath)) {
    throw new Error('尚未初始化里程碑进度（.dev-coach/milestone-progress.json 不存在），请先运行 init-milestone');
  }
  const parsed = sanitizeMilestoneDoc(readJsonSafe(milestonePath));
  if (!parsed) {
    throw new Error('.dev-coach/milestone-progress.json 格式无效，请重新运行 init-milestone');
  }
  return parsed;
}

function readMilestoneForSlug(targetRoot, explicitSlug) {
  const { milestonePath } = resolveProgressPaths(targetRoot);
  if (explicitSlug !== undefined && explicitSlug !== null) {
    const slug = String(explicitSlug).trim();
    if (!isValidSlug(slug)) {
      throw new Error('--slug 不能为空，且必须以字母或数字开头，只能包含字母、数字、点、下划线或连字符（不能包含 ".." 或以 "." 结尾）');
    }
    const bySlugPath = milestonePathForSlug(targetRoot, slug);
    if (fs.existsSync(bySlugPath)) {
      const parsed = sanitizeMilestoneDoc(readJsonSafe(bySlugPath));
      if (!parsed) {
        throw new Error(`.dev-coach/milestones/${slug}.json 格式无效，请重新运行 init-milestone`);
      }
      return parsed;
    }
    if (fs.existsSync(milestonePath)) {
      const primary = sanitizeMilestoneDoc(readJsonSafe(milestonePath));
      if (primary && primary.slug === slug) {
        return primary;
      }
    }
    throw new Error(`找不到里程碑 ${slug} 的进度文件（.dev-coach/milestones/${slug}.json 不存在）`);
  }
  return readMilestoneOrFail(targetRoot);
}

function writeMilestoneState(targetRoot, progressData, options = {}) {
  const { milestonePath } = resolveProgressPaths(targetRoot);
  const { syncPrimaryIfMatches = false, forceSetPrimary = false } = options;
  if (progressData && typeof progressData.slug === 'string' && progressData.slug.trim()) {
    writeJsonAtomic(milestonePathForSlug(targetRoot, progressData.slug.trim()), progressData);
  }
  if (forceSetPrimary) {
    writeJsonAtomic(milestonePath, progressData);
    return;
  }
  if (syncPrimaryIfMatches) {
    const currentPrimary = readJsonSafe(milestonePath);
    if (!currentPrimary || currentPrimary.slug === progressData.slug) {
      writeJsonAtomic(milestonePath, progressData);
    }
  }
}

function listStoredMilestones(targetRoot) {
  const { milestonePath, milestonesDir } = resolveProgressPaths(targetRoot);
  const map = new Map();
  const primary = sanitizeMilestoneDoc(readJsonSafe(milestonePath));
  const primarySlug = primary && typeof primary.slug === 'string' ? primary.slug : '';

  if (fs.existsSync(milestonesDir)) {
    for (const entry of fs.readdirSync(milestonesDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const parsed = sanitizeMilestoneDoc(readJsonSafe(path.join(milestonesDir, entry.name)));
      if (parsed && parsed.slug) {
        map.set(parsed.slug, parsed);
      }
    }
  }
  if (primary && primarySlug && !map.has(primarySlug)) {
    map.set(primarySlug, primary);
  }

  return [...map.values()]
    .sort((a, b) => String(a.slug).localeCompare(String(b.slug)))
    .map((m) => ({
      slug: m.slug,
      milestoneId: m.milestoneId || '',
      milestoneTitle: m.milestoneTitle || '',
      status: m.status || 'planned',
      completionPercent: Number.isFinite(m.completionPercent)
        ? m.completionPercent
        : computeCompletionPercent(m.tasks || []),
      currentWave: Number.isInteger(m.currentWave) ? m.currentWave : 1,
      totalWaves: Number.isInteger(m.totalWaves) ? m.totalWaves : 1,
      isCurrent: Boolean(primarySlug && m.slug === primarySlug),
      costMeta: sanitizeCostMeta(m.costMeta),
      updatedAt: m.updatedAt || null,
    }));
}

function handleInitConfig(args, defaultTarget = process.cwd()) {
  const allowed = new Set([
    '--mode',
    '--category',
    '--scope-profile',
    '--layout-style',
    '--agents',
    '--command-style',
    '--manager',
    '--sync',
    '--project-name',
    '--project-type',
    '--poll-ms',
    '--target',
  ]);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`init-config 不接受位置参数: ${positional.join(' ')}`);
  }
  const targetRoot = resolveValidatedTargetRoot(opts['--target'], defaultTarget);
  const { configPath, stateLockPath } = resolveProgressPaths(targetRoot);

  if (opts['--mode'] !== undefined && !VALID_MODES.has(opts['--mode'])) {
    throw new Error('--mode 必须为 managed 或 stealth');
  }
  if (opts['--category'] !== undefined && !VALID_CATEGORIES.has(opts['--category'])) {
    throw new Error('--category 必须为 ui 或 non-ui');
  }
  let parsedScopeProfile;
  if (opts['--scope-profile'] !== undefined) {
    const normProfile = opts['--scope-profile'].trim().toLowerCase();
    if (!VALID_SCOPE_PROFILES.has(normProfile)) {
      throw new Error('--scope-profile 必须为 personal、internal 或 production');
    }
    parsedScopeProfile = normProfile;
  }
  let parsedLayoutStyle;
  if (opts['--layout-style'] !== undefined) {
    const normLayout = opts['--layout-style'].trim().toLowerCase();
    if (!VALID_LAYOUT_STYLES.has(normLayout)) {
      throw new Error('--layout-style 必须为 en 或 zh');
    }
    parsedLayoutStyle = normLayout;
  }
  const parsedAdapters =
    opts['--agents'] !== undefined ? parseAdaptersList(opts['--agents']) : undefined;
  let parsedCommandStyle;
  if (opts['--command-style'] !== undefined) {
    const normStyle = opts['--command-style'].trim().toLowerCase();
    if (!VALID_COMMAND_STYLES.has(normStyle)) {
      throw new Error('--command-style 必须为 pinyin、en 或 both');
    }
    parsedCommandStyle = normStyle;
  }
  const parsedManager =
    opts['--manager'] !== undefined ? parseBoolFlag(opts['--manager'], '--manager') : undefined;
  if (opts['--sync'] !== undefined && !VALID_SYNC_MODES.has(opts['--sync'])) {
    throw new Error('--sync 必须为 wave、manual 或 off');
  }
  const parsedProjectName =
    opts['--project-name'] !== undefined ? opts['--project-name'].trim() : undefined;
  if (parsedProjectName !== undefined && !parsedProjectName) {
    throw new Error('--project-name 不能为空');
  }
  if (opts['--project-type'] !== undefined && !VALID_PROJECT_TYPES.has(opts['--project-type'])) {
    throw new Error('--project-type 必须为 new 或 existing');
  }
  const parsedPollMs =
    opts['--poll-ms'] !== undefined ? parsePositiveInt(opts['--poll-ms'], '--poll-ms') : undefined;

  const config = withStateLock(stateLockPath, () => {
    const defaults = buildDefaultConfig(targetRoot);
    const existingRaw = readJsonSafe(configPath);
    const base = sanitizeConfig(existingRaw, defaults, targetRoot);

    if (opts['--mode'] !== undefined) base.mode = opts['--mode'];
    if (opts['--category'] !== undefined) base.projectCategory = opts['--category'];
    if (parsedScopeProfile !== undefined) base.scopeProfile = parsedScopeProfile;
    if (parsedLayoutStyle !== undefined) base.layoutStyle = parsedLayoutStyle;
    if (parsedAdapters !== undefined) base.adapters = parsedAdapters;
    if (parsedCommandStyle !== undefined) base.commandStyle = parsedCommandStyle;
    if (parsedManager !== undefined) base.managerEnabled = parsedManager;
    if (opts['--sync'] !== undefined) base.progressSync = opts['--sync'];
    if (parsedProjectName !== undefined) base.projectName = parsedProjectName;
    if (opts['--project-type'] !== undefined) base.projectType = opts['--project-type'];
    if (parsedPollMs !== undefined) base.boardAutoPollMs = parsedPollMs;

    const nextConfig = {
      version: 1,
      initialized: true,
      mode: base.mode,
      projectName: base.projectName,
      projectType: base.projectType,
      projectCategory: base.projectCategory,
      scopeProfile: VALID_SCOPE_PROFILES.has(base.scopeProfile) ? base.scopeProfile : DEFAULT_SCOPE_PROFILE,
      layoutStyle: base.layoutStyle,
      adapters: base.adapters,
      commandStyle: base.commandStyle,
      managerEnabled: Boolean(base.managerEnabled),
      progressSync: base.progressSync,
      boardAutoPollMs:
        Number.isInteger(base.boardAutoPollMs) && base.boardAutoPollMs > 0 ? base.boardAutoPollMs : 2000,
      codexNesting: detectCodexNesting(targetRoot),
      hub: base.hub,
      ...(existingRaw && existingRaw.pet ? { pet: base.pet } : {}),
      ...(existingRaw && existingRaw.steward ? { steward: base.steward } : {}),
      updatedAt: new Date().toISOString(),
    };

    writeJsonAtomic(configPath, nextConfig);
    return nextConfig;
  });

  tryRegisterProject(targetRoot, {
    name: config.projectName,
    mode: config.mode,
    category: config.projectCategory,
    adapters: config.adapters,
  });

  const adapterSync =
    parsedAdapters !== undefined ? syncProjectAdapters(targetRoot, parsedAdapters) : null;
  const commandStyleSync = syncProjectCommandStyle(targetRoot, config.commandStyle, {
    adapters: config.adapters,
  });
  const activeCommands = commandStyleSync.activeCommands || getActiveCommandNames(config.commandStyle);

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          configPath: '.dev-coach/config.json',
          ...config,
          activeCommands,
          ...(adapterSync ? { adapterSync } : {}),
          commandStyleSync,
        },
        null,
        2
      )
    );
  } else {
    console.log(`✅ 已保存 Dev Coach 配置 (.dev-coach/config.json)`);
    console.log(`- 项目: ${config.projectName} (${config.projectType}, ${config.projectCategory}, 画像: ${config.scopeProfile})`);
    console.log(`- 模式: ${config.mode} | 适配端: ${config.adapters.join(', ')} | 指令风格: ${config.commandStyle} | 里程碑管理分身: ${config.managerEnabled ? '开启' : '关闭'} | 同步: ${config.progressSync}`);
    if (adapterSync && adapterSync.removed.length > 0) {
      console.log(`- 已清理未使用端文件: ${adapterSync.removed.length} 项`);
    }
    if (adapterSync && adapterSync.needsAdapterSync) {
      console.log(
        `- 缺少所选适配端 (${adapterSync.missingAdapters.join(', ')})，请运行: node .dev-coach/scripts/update.mjs apply --agents ${config.adapters.join(',')} --force --json`
      );
    }
    console.log(`- 当前生效指令: ${activeCommands.all.map((c) => `/${c}`).join('  ')}`);
  }
}

function handleGetConfig(args, defaultTarget = process.cwd()) {
  const { opts, asJson, help, positional } = parseFlags(args, new Set(['--target']));
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`get-config 不接受位置参数: ${positional.join(' ')}`);
  }

  const targetRoot = resolveValidatedTargetRoot(opts['--target'], defaultTarget);
  const { configPath } = resolveProgressPaths(targetRoot);
  const existing = readJsonSafe(configPath);
  const exists = Boolean(existing);
  const config = exists ? sanitizeConfig(existing, null, targetRoot) : buildDefaultConfig(targetRoot);

  if (asJson) {
    console.log(JSON.stringify({ ok: true, exists, ...config }, null, 2));
  } else if (!exists) {
    console.log('ℹ️ 尚未创建 .dev-coach/config.json（将显示默认配置；可运行 /dc-init 或 init-config 初始化）。');
  } else {
    console.log(`✅ 当前配置 (${config.projectName})：mode=${config.mode}, category=${config.projectCategory}, scopeProfile=${config.scopeProfile}, style=${config.commandStyle}, manager=${config.managerEnabled}, sync=${config.progressSync}`);
  }
}

function handleInitMilestone(args, defaultTarget = process.cwd()) {
  const allowed = new Set([
    '--slug',
    '--id',
    '--title',
    '--mode',
    '--fallback-reason',
    '--waves',
    '--tasks-json',
    '--tier',
    '--target',
  ]);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`init-milestone 不接受位置参数: ${positional.join(' ')}`);
  }
  const targetRoot = resolveValidatedTargetRoot(opts['--target'], defaultTarget);
  const { devCoachDir, milestonePath, stateLockPath } = resolveProgressPaths(targetRoot);

  const slug = (opts['--slug'] || '').trim();
  if (!isValidSlug(slug)) {
    throw new Error('--slug 必填，且必须以字母或数字开头，只能包含字母、数字、点、下划线或连字符（不能包含 ".." 或以 "." 结尾）');
  }
  const milestoneId = (opts['--id'] || '').trim();
  if (!milestoneId) {
    throw new Error('--id 必填（例如 M1）');
  }
  const milestoneTitle = (opts['--title'] || '').trim();
  if (!milestoneTitle) {
    throw new Error('--title 必填');
  }

  const executionMode = opts['--mode'] !== undefined ? opts['--mode'].trim() : 'manager-nested';
  if (!VALID_EXECUTION_MODES.has(executionMode)) {
    throw new Error('--mode 必须为 manager-nested 或 flat-fallback');
  }
  const fallbackReason = (opts['--fallback-reason'] || '').trim();
  let initialTier = null;
  if (opts['--tier'] !== undefined) {
    const t = opts['--tier'].trim().toUpperCase();
    if (t !== 'S' && t !== 'M' && t !== 'L') {
      throw new Error('--tier 必须为 S、M 或 L');
    }
    initialTier = t;
  }

  let tasks = [];
  if (opts['--tasks-json'] !== undefined) {
    let parsedTasks;
    try {
      parsedTasks = JSON.parse(opts['--tasks-json']);
    } catch (err) {
      throw new Error(`--tasks-json 解析失败: ${err.message}`);
    }
    if (!Array.isArray(parsedTasks)) {
      throw new Error('--tasks-json 必须是 JSON 数组');
    }
    const seenIds = new Set();
    tasks = parsedTasks.map((t, idx) => {
      if (!t || typeof t !== 'object' || Array.isArray(t)) {
        throw new Error(`--tasks-json 第 ${idx + 1} 项必须是对象`);
      }
      const id = String(t.id || '').trim();
      if (!id) {
        throw new Error(`--tasks-json 第 ${idx + 1} 项缺少 id`);
      }
      if (seenIds.has(id)) {
        throw new Error(`--tasks-json 存在重复任务 id: ${id}`);
      }
      seenIds.add(id);
      const status = t.status !== undefined ? String(t.status).trim() : 'pending';
      if (!VALID_TASK_STATUSES.has(status)) {
        throw new Error(`任务 ${id} 的状态无效: ${status}`);
      }
      let wave = 1;
      if (t.wave !== undefined && t.wave !== null) {
        const rawWave = typeof t.wave === 'number' ? t.wave : Number(String(t.wave).trim());
        if (!Number.isInteger(rawWave) || rawWave < 1) {
          throw new Error(`任务 ${id} 的 wave 必须为 >= 1 的整数`);
        }
        wave = rawWave;
      }
      return {
        id,
        title: typeof t.title === 'string' && t.title.trim() ? t.title.trim() : id,
        wave,
        status,
        owner: typeof t.owner === 'string' ? t.owner.trim() : '',
        files: Array.isArray(t.files) ? t.files.map((f) => String(f)) : [],
        notes: typeof t.notes === 'string' ? t.notes : '',
      };
    });
  }

  const maxTaskWave = tasks.reduce((max, t) => Math.max(max, t.wave || 1), 1);
  const totalWaves = opts['--waves'] !== undefined
    ? parsePositiveInt(opts['--waves'], '--waves')
    : maxTaskWave;
  if (totalWaves < maxTaskWave) {
    throw new Error(`--waves (${totalWaves}) 不能小于任务最大波次 (${maxTaskWave})`);
  }

  let baseCommit = '';
  const inside = tryGit(targetRoot, ['rev-parse', '--is-inside-work-tree']);
  if (inside.ok && inside.out.trim() === 'true') {
    const headRes = tryGit(targetRoot, ['rev-parse', '--verify', 'HEAD']);
    if (headRes.ok && headRes.out.trim()) {
      baseCommit = headRes.out.trim();
    }
  }

  const progress = withStateLock(stateLockPath, () => {
    const existingPrimary = sanitizeMilestoneDoc(readJsonSafe(milestonePath));
    if (existingPrimary && existingPrimary.slug && existingPrimary.slug !== slug) {
      const rawStewardState = readJsonSafe(path.join(devCoachDir, 'steward-state.json'));
      if (rawStewardState && typeof rawStewardState === 'object') {
        const cm = sanitizeCostMeta(existingPrimary.costMeta);
        const rw = rawStewardState.reworkAttribution || rawStewardState.reworkStats || {};
        if (Number.isFinite(rw.reworkCount)) cm.reworkCount = Math.max(cm.reworkCount, Math.round(rw.reworkCount));
        if (Number.isFinite(rw.reworkTurns)) cm.reworkTurns = Math.max(cm.reworkTurns, Math.round(rw.reworkTurns));
        if (Number.isFinite(rw.reworkTokens)) cm.reworkTokens = Math.max(cm.reworkTokens, Math.round(rw.reworkTokens));
        if (rawStewardState.meteredMetrics && Number.isFinite(rawStewardState.meteredMetrics.tokensUsed)) {
          cm.meteredTokens = Math.max(cm.meteredTokens, Math.round(rawStewardState.meteredMetrics.tokensUsed));
        }
        if (rawStewardState.proxyMetrics && Number.isFinite(rawStewardState.proxyMetrics.turns)) {
          cm.estimatedTurns = Math.max(cm.estimatedTurns, Math.round(rawStewardState.proxyMetrics.turns));
        }
        cm.updatedAt = new Date().toISOString();
        existingPrimary.costMeta = cm;
      }
      writeJsonAtomic(milestonePathForSlug(targetRoot, existingPrimary.slug), existingPrimary);
    }

    const nextProgress = {
      version: 1,
      slug,
      milestoneId,
      milestoneTitle,
      executionMode,
      fallbackReason,
      baseCommit,
      status: computeMilestoneStatus(tasks),
      completionPercent: computeCompletionPercent(tasks),
      currentWave: 1,
      totalWaves,
      tasks,
      subagents: [],
      checkpoints: [],
      alerts: [],
      costMeta: sanitizeCostMeta({ tier: initialTier, updatedAt: new Date().toISOString() }),
      updatedAt: new Date().toISOString(),
    };
    writeMilestoneState(targetRoot, nextProgress, { forceSetPrimary: true });
    return nextProgress;
  });

  if (asJson) {
    console.log(JSON.stringify({ ok: true, ...progress }, null, 2));
  } else {
    console.log(`✅ 已初始化里程碑 [${milestoneId}] ${milestoneTitle} (${slug}) | 模式: ${executionMode} | 任务数: ${tasks.length}`);
  }
}

function handleUpdateTask(args, defaultTarget = process.cwd()) {
  const allowed = new Set(['--id', '--status', '--owner', '--files', '--notes', '--wave', '--slug', '--target']);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`update-task 不接受位置参数: ${positional.join(' ')}`);
  }
  const targetRoot = resolveValidatedTargetRoot(opts['--target'], defaultTarget);
  const { stateLockPath } = resolveProgressPaths(targetRoot);

  const id = (opts['--id'] || '').trim();
  if (!id) throw new Error('--id 必填');
  const status = (opts['--status'] || '').trim();
  if (!VALID_TASK_STATUSES.has(status)) {
    throw new Error('--status 必填且必须为 pending、in_progress、done 或 blocked');
  }
  const explicitWave =
    opts['--wave'] !== undefined ? parsePositiveInt(opts['--wave'], '--wave') : undefined;
  const parsedFiles = opts['--files'] !== undefined ? parseFilesFlag(opts['--files']) : undefined;
  const targetSlug = opts['--slug'];

  const { progress, task } = withStateLock(stateLockPath, () => {
    const currentProgress = readMilestoneForSlug(targetRoot, targetSlug);
    const targetTask = currentProgress.tasks.find((t) => t && t.id === id);
    if (!targetTask) {
      throw new Error(`找不到任务 ${id}`);
    }

    const totalWaves =
      Number.isInteger(currentProgress.totalWaves) && currentProgress.totalWaves >= 1
        ? currentProgress.totalWaves
        : 1;
    currentProgress.totalWaves = totalWaves;

    if (explicitWave !== undefined) {
      if (explicitWave > totalWaves) {
        throw new Error(`--wave (${explicitWave}) 不能大于里程碑总波次 (${totalWaves})`);
      }
      currentProgress.currentWave = explicitWave;
    } else if (status === 'in_progress' && Number.isInteger(targetTask.wave)) {
      const clampedTaskWave = Math.min(Math.max(1, targetTask.wave), totalWaves);
      const existingWave = Number.isInteger(currentProgress.currentWave) ? currentProgress.currentWave : 1;
      if (clampedTaskWave > existingWave) {
        currentProgress.currentWave = clampedTaskWave;
      }
    }
    currentProgress.currentWave = Math.min(
      Math.max(1, Number.isInteger(currentProgress.currentWave) ? currentProgress.currentWave : 1),
      totalWaves
    );

    targetTask.status = status;
    if (opts['--owner'] !== undefined) {
      targetTask.owner = opts['--owner'].trim();
    }
    if (parsedFiles !== undefined) {
      targetTask.files = parsedFiles;
    } else if (!Array.isArray(targetTask.files)) {
      targetTask.files = [];
    }
    if (opts['--notes'] !== undefined) {
      targetTask.notes = opts['--notes'];
    }

    currentProgress.completionPercent = computeCompletionPercent(currentProgress.tasks);
    currentProgress.status = computeMilestoneStatus(currentProgress.tasks);
    currentProgress.updatedAt = new Date().toISOString();

    writeMilestoneState(targetRoot, currentProgress, {
      syncPrimaryIfMatches: true,
      forceSetPrimary: !targetSlug,
    });
    return { progress: currentProgress, task: targetTask };
  });

  if (asJson) {
    console.log(JSON.stringify({ ok: true, task, ...progress }, null, 2));
  } else {
    console.log(`✅ 已更新任务 ${id} -> ${status}（里程碑 ${progress.slug} 完成度 ${progress.completionPercent}%）`);
  }
}

function handleSubagent(args, defaultTarget = process.cwd()) {
  const allowed = new Set(['--id', '--role', '--status', '--task-id', '--slug', '--target']);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`subagent 不接受位置参数: ${positional.join(' ')}`);
  }
  const targetRoot = resolveValidatedTargetRoot(opts['--target'], defaultTarget);
  const { stateLockPath } = resolveProgressPaths(targetRoot);

  const id = (opts['--id'] || '').trim();
  if (!id) throw new Error('--id 必填');
  const role = (opts['--role'] || '').trim();
  if (!VALID_ROLES.has(role)) {
    throw new Error('--role 必须为 coach-manager、coach-explorer、coach-worker 或 coach-verifier');
  }
  const status = (opts['--status'] || '').trim();
  if (!VALID_AGENT_STATUSES.has(status)) {
    throw new Error('--status 必须为 running、completed、failed 或 idle');
  }
  const taskId = opts['--task-id'] !== undefined ? opts['--task-id'].trim() : '';
  const targetSlug = opts['--slug'];

  const progress = withStateLock(stateLockPath, () => {
    const currentProgress = readMilestoneForSlug(targetRoot, targetSlug);
    const now = new Date().toISOString();

    const existing = currentProgress.subagents.find((a) => a && a.id === id);
    if (existing) {
      existing.role = role;
      existing.status = status;
      if (opts['--task-id'] !== undefined) existing.taskId = taskId;
      existing.updatedAt = now;
    } else {
      currentProgress.subagents.push({
        id,
        role,
        taskId,
        status,
        updatedAt: now,
      });
    }
    currentProgress.updatedAt = now;

    writeMilestoneState(targetRoot, currentProgress, {
      syncPrimaryIfMatches: true,
      forceSetPrimary: !targetSlug,
    });
    return currentProgress;
  });

  if (asJson) {
    console.log(JSON.stringify({ ok: true, ...progress }, null, 2));
  } else {
    console.log(`✅ 已记录分身 ${id} (${role}) 状态: ${status}`);
  }
}

function handleCheckpoint(args, defaultTarget = process.cwd()) {
  const allowed = new Set(['--label', '--task-id', '--slug', '--target']);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`checkpoint 不接受位置参数: ${positional.join(' ')}`);
  }
  const targetRoot = resolveValidatedTargetRoot(opts['--target'], defaultTarget);
  const { stateLockPath } = resolveProgressPaths(targetRoot);

  const label = (opts['--label'] || '').trim();
  if (!label) throw new Error('--label 必填');
  const taskId = opts['--task-id'] !== undefined ? opts['--task-id'].trim() : '';
  const targetSlug = opts['--slug'];

  const { progress, entry } = withStateLock(stateLockPath, () => {
    const currentProgress = readMilestoneForSlug(targetRoot, targetSlug);
    const now = new Date().toISOString();
    const cpEntry = {
      label,
      taskId,
      createdAt: now,
    };
    currentProgress.checkpoints.push(cpEntry);
    currentProgress.updatedAt = now;

    writeMilestoneState(targetRoot, currentProgress, {
      syncPrimaryIfMatches: true,
      forceSetPrimary: !targetSlug,
    });
    return { progress: currentProgress, entry: cpEntry };
  });

  if (asJson) {
    console.log(JSON.stringify({ ok: true, checkpoint: entry, ...progress }, null, 2));
  } else {
    console.log(`✅ 已记录里程碑检查点：${label}`);
  }
}

function handleAlert(args, defaultTarget = process.cwd()) {
  const allowed = new Set(['--level', '--message', '--slug', '--target']);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`alert 不接受位置参数: ${positional.join(' ')}`);
  }
  const targetRoot = resolveValidatedTargetRoot(opts['--target'], defaultTarget);
  const { stateLockPath } = resolveProgressPaths(targetRoot);

  const level = (opts['--level'] || '').trim();
  if (!VALID_ALERT_LEVELS.has(level)) {
    throw new Error('--level 必须为 info、warn 或 breaker');
  }
  const message = (opts['--message'] || '').trim();
  if (!message) throw new Error('--message 必填');
  const targetSlug = opts['--slug'];

  const { progress, entry } = withStateLock(stateLockPath, () => {
    const currentProgress = readMilestoneForSlug(targetRoot, targetSlug);
    const now = new Date().toISOString();
    const alertEntry = {
      level,
      message,
      createdAt: now,
    };
    currentProgress.alerts.push(alertEntry);
    if (level === 'breaker') {
      const cm = sanitizeCostMeta(currentProgress.costMeta);
      cm.reworkCount += 1;
      cm.updatedAt = now;
      currentProgress.costMeta = cm;
    }
    currentProgress.updatedAt = now;

    writeMilestoneState(targetRoot, currentProgress, {
      syncPrimaryIfMatches: true,
      forceSetPrimary: !targetSlug,
    });
    return { progress: currentProgress, entry: alertEntry };
  });

  if (asJson) {
    console.log(JSON.stringify({ ok: true, alert: entry, ...progress }, null, 2));
  } else {
    console.log(`✅ 已记录 [${level}] 告警：${message}`);
  }
}

function handleRecordCost(args, defaultTarget = process.cwd()) {
  const allowed = new Set([
    '--slug',
    '--tier',
    '--metered-tokens',
    '--estimated-turns',
    '--rework-count',
    '--rework-tokens',
    '--rework-turns',
    '--mode',
    '--target',
  ]);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`record-cost 不接受位置参数: ${positional.join(' ')}`);
  }
  const targetRoot = resolveValidatedTargetRoot(opts['--target'], defaultTarget);
  const { stateLockPath } = resolveProgressPaths(targetRoot);

  let tierOpt = null;
  if (opts['--tier'] !== undefined) {
    const t = opts['--tier'].trim().toUpperCase();
    if (t !== 'S' && t !== 'M' && t !== 'L') {
      throw new Error('--tier 必须为 S、M 或 L');
    }
    tierOpt = t;
  }
  const modeOpt = opts['--mode'] !== undefined ? opts['--mode'].trim().toLowerCase() : 'add';
  if (modeOpt !== 'add' && modeOpt !== 'set') {
    throw new Error('--mode 必须为 add 或 set');
  }
  const meteredTokensVal =
    opts['--metered-tokens'] !== undefined ? parseNonNegInt(opts['--metered-tokens'], '--metered-tokens') : undefined;
  const estimatedTurnsVal =
    opts['--estimated-turns'] !== undefined ? parseNonNegInt(opts['--estimated-turns'], '--estimated-turns') : undefined;
  const reworkCountVal =
    opts['--rework-count'] !== undefined ? parseNonNegInt(opts['--rework-count'], '--rework-count') : undefined;
  const reworkTokensVal =
    opts['--rework-tokens'] !== undefined ? parseNonNegInt(opts['--rework-tokens'], '--rework-tokens') : undefined;
  const reworkTurnsVal =
    opts['--rework-turns'] !== undefined ? parseNonNegInt(opts['--rework-turns'], '--rework-turns') : undefined;

  const targetSlug = opts['--slug'];
  const { progress, costMeta } = withStateLock(stateLockPath, () => {
    const currentProgress = readMilestoneForSlug(targetRoot, targetSlug);
    const cm = sanitizeCostMeta(currentProgress.costMeta);
    const now = new Date().toISOString();

    if (tierOpt !== null) cm.tier = tierOpt;
    if (modeOpt === 'set') {
      if (meteredTokensVal !== undefined) cm.meteredTokens = meteredTokensVal;
      if (estimatedTurnsVal !== undefined) cm.estimatedTurns = estimatedTurnsVal;
      if (reworkCountVal !== undefined) cm.reworkCount = reworkCountVal;
      if (reworkTokensVal !== undefined) cm.reworkTokens = reworkTokensVal;
      if (reworkTurnsVal !== undefined) cm.reworkTurns = reworkTurnsVal;
    } else {
      if (meteredTokensVal !== undefined) cm.meteredTokens += meteredTokensVal;
      if (estimatedTurnsVal !== undefined) cm.estimatedTurns += estimatedTurnsVal;
      if (reworkCountVal !== undefined) cm.reworkCount += reworkCountVal;
      if (reworkTokensVal !== undefined) cm.reworkTokens += reworkTokensVal;
      if (reworkTurnsVal !== undefined) cm.reworkTurns += reworkTurnsVal;
    }
    cm.updatedAt = now;
    currentProgress.costMeta = cm;
    currentProgress.updatedAt = now;

    writeMilestoneState(targetRoot, currentProgress, {
      syncPrimaryIfMatches: true,
      forceSetPrimary: !targetSlug,
    });
    return { progress: currentProgress, costMeta: cm };
  });

  if (asJson) {
    console.log(JSON.stringify({ ok: true, slug: progress.slug, costMeta, ...progress }, null, 2));
  } else {
    console.log(
      `✅ 已记录里程碑 [${progress.slug}] 成本元数据 | 分级: ${costMeta.tier || '-'} | meteredTokens: ${costMeta.meteredTokens} | estimatedTurns: ${costMeta.estimatedTurns} | reworkCount: ${costMeta.reworkCount}`
    );
  }
}

function handleListMilestones(args, defaultTarget = process.cwd()) {
  const { opts, asJson, help, positional } = parseFlags(args, new Set(['--target']));
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`list-milestones 不接受位置参数: ${positional.join(' ')}`);
  }
  const targetRoot = resolveValidatedTargetRoot(opts['--target'], defaultTarget);

  const milestones = listStoredMilestones(targetRoot);
  const current = milestones.find((m) => m.isCurrent) || null;
  const payload = {
    ok: true,
    currentSlug: current ? current.slug : '',
    milestones,
  };
  if (asJson) {
    console.log(JSON.stringify(payload, null, 2));
  } else if (milestones.length === 0) {
    console.log('ℹ️ 当前尚未初始化任何里程碑。');
  } else {
    console.log(`=== 里程碑列表（共 ${milestones.length} 个） ===`);
    for (const m of milestones) {
      console.log(
        `- [${m.milestoneId}] ${m.milestoneTitle} (${m.slug}) | 状态: ${m.status} | 完成度: ${m.completionPercent}%${m.isCurrent ? ' [当前活跃]' : ''}`
      );
    }
  }
}

function triggerMilestoneSwitchHandoff(targetRoot, targetSlug, fromSlug, otherInProgressMilestones) {
  const { projectRoot, devCoachDir, configPath, milestonePath } = resolveProgressPaths(targetRoot);
  let canon;
  try {
    canon = resolveCanonicalProjectRoot(projectRoot);
  } catch {
    canon = { projectId: '', worktreeId: null, isMainWorktree: true };
  }
  const rawConfig = readJsonSafe(configPath);
  const stewardStatePath = path.join(devCoachDir, 'steward-state.json');
  const stewardInboxPath = path.join(devCoachDir, 'steward-inbox.json');
  const stewardInboxMdPath = path.join(devCoachDir, 'steward-inbox.md');

  const sourceSlug = fromSlug || otherInProgressMilestones[0]?.slug || targetSlug;
  const sourceMilestone =
    sanitizeMilestoneDoc(readJsonSafe(milestonePathForSlug(projectRoot, sourceSlug))) ||
    sanitizeMilestoneDoc(readJsonSafe(milestonePath));

  const completedTasks = [];
  const remainingTasks = [];
  const verifiedFiles = [];
  if (sourceMilestone && Array.isArray(sourceMilestone.tasks)) {
    for (const t of sourceMilestone.tasks) {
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

  const curState = normalizeStewardState(readJsonSafe(stewardStatePath), {
    projectId: canon.projectId,
    worktreeId: canon.isMainWorktree ? null : canon.worktreeId,
    config: rawConfig,
  });

  const waveInfo = sourceMilestone
    ? `Wave ${sourceMilestone.currentWave || 1}/${sourceMilestone.totalWaves || 1} (${sourceMilestone.completionPercent || 0}%)`
    : '里程碑切换交接';

  const doc = buildHandoffDocument({
    slug: sourceSlug,
    projectName: (rawConfig && rawConfig.projectName) || path.basename(projectRoot),
    purityState: curState.purityState,
    waveInfo,
    completedTasks,
    remainingTasks,
    verifiedFiles,
    nextCommand: `node .dev-coach/scripts/progress.mjs status --slug ${targetSlug} --json`,
    reason: `切换里程碑 (${sourceSlug} -> ${targetSlug})，存在其他进行中里程碑`,
  });

  const safeSlug = String(sourceSlug || 'workspace').replace(/[^a-zA-Z0-9._-]/g, '-');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const relHandoffPath = `.dev-coach/handoffs/${safeSlug}-${stamp}.md`;
  const absHandoffPath = path.join(projectRoot, relHandoffPath);
  fs.mkdirSync(path.dirname(absHandoffPath), { recursive: true });
  fs.writeFileSync(absHandoffPath, doc.markdown, 'utf8');

  const evalRes = evaluateStewardEvent(
    {
      eventId: `evt_ms_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      schemaVersion: 2,
      timestamp: new Date().toISOString(),
      projectId: canon.projectId,
      workspaceRoot: canon.canonicalPath || projectRoot,
      worktreePath: canon.worktreeRoot || projectRoot,
      agentType: 'agents-generic',
      sessionId: curState.sessionId || 'cli-session',
      sourceTier: 'git_fs_probe',
      eventType: 'session.idle',
      payload: {
        slug: sourceSlug,
        switchedTo: targetSlug,
        otherInProgressCount: otherInProgressMilestones.length,
      },
      sanitized: true,
    },
    curState,
    {
      projectRoot,
      projectId: canon.projectId,
      worktreeId: canon.isMainWorktree ? null : canon.worktreeId,
      config: rawConfig,
      activeSlug: sourceSlug,
      handoffTrigger: `switch_milestone (${sourceSlug} -> ${targetSlug})`,
    }
  );

  evalRes.nextState.latestHandoffPath = relHandoffPath;
  for (const card of evalRes.guidanceCards) {
    if (card.guardId === 'G4_SESSION_HANDOFF') {
      card.resumePrompt = doc.starterPrompt;
      card.metadata = {
        ...(card.metadata || {}),
        handoffPath: relHandoffPath,
        switchedTo: targetSlug,
        otherInProgressMilestones: otherInProgressMilestones.map((m) => m.slug),
      };
    }
  }
  writeJsonAtomic(stewardStatePath, evalRes.nextState);

  if (evalRes.guidanceCards.length > 0) {
    const existingInbox = readJsonSafe(stewardInboxPath) || {
      schemaVersion: STEWARD_SCHEMA_VERSION,
      projectId: canon.projectId,
      worktreeId: canon.isMainWorktree ? null : canon.worktreeId,
      pending: [],
    };
    const pending = Array.isArray(existingInbox.pending) ? existingInbox.pending.slice() : [];
    for (const card of evalRes.guidanceCards) {
      if (!card || !card.guidanceId) continue;
      const idx = pending.findIndex((c) => c && c.guidanceId === card.guidanceId);
      if (idx >= 0) pending[idx] = card;
      else pending.push(card);
    }
    const nextInbox = {
      schemaVersion: STEWARD_SCHEMA_VERSION,
      projectId: existingInbox.projectId || canon.projectId,
      worktreeId: existingInbox.worktreeId ?? (canon.isMainWorktree ? null : canon.worktreeId),
      pending: pending.slice(-50),
    };
    writeJsonAtomic(stewardInboxPath, nextInbox);

    const activePending = nextInbox.pending.filter((c) => c && c.status !== 'resolved');
    const mdLines = [
      '# Dev Coach Context Steward Inbox',
      '',
      `- projectId: ${nextInbox.projectId || 'unknown'}`,
      `- pendingCount: ${activePending.length}`,
      '',
    ];
    for (const c of activePending) {
      mdLines.push(`## [${c.severity || 'info'}] ${c.title || c.guardId}`);
      mdLines.push(`- guidanceId: ${c.guidanceId}`);
      mdLines.push(`- guardId: ${c.guardId}`);
      if (c.plainReason) mdLines.push(`- reason: ${c.plainReason}`);
      if (c.resumePrompt) mdLines.push(`- resumePrompt: ${c.resumePrompt}`);
      mdLines.push('');
    }
    fs.writeFileSync(stewardInboxMdPath, mdLines.join('\n'), 'utf8');
  }

  const petState = derivePetState(evalRes.nextState, evalRes.guidanceCards);
  if (canon.projectId) {
    tryUpdatePetState(canon.projectId, { state: petState }, { bestEffort: true });
  }

  return {
    triggered: true,
    guardId: 'G4_SESSION_HANDOFF',
    fromSlug: sourceSlug,
    toSlug: targetSlug,
    handoffPath: relHandoffPath,
    starterPrompt: doc.starterPrompt,
    otherInProgressSlugs: otherInProgressMilestones.map((m) => m.slug),
  };
}

function handleSwitchMilestone(args, defaultTarget = process.cwd()) {
  const allowed = new Set(['--slug', '--target']);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`switch-milestone 不接受位置参数: ${positional.join(' ')}`);
  }
  const targetRoot = resolveValidatedTargetRoot(opts['--target'], defaultTarget);
  const { devCoachDir, milestonePath, stateLockPath } = resolveProgressPaths(targetRoot);
  const slug = (opts['--slug'] || '').trim();
  if (!isValidSlug(slug)) {
    throw new Error('--slug 必填，且必须以字母或数字开头，只能包含字母、数字、点、下划线或连字符（不能包含 ".." 或以 "." 结尾）');
  }

  const { switched, handoff } = withStateLock(stateLockPath, () => {
    const existingPrimary = sanitizeMilestoneDoc(readJsonSafe(milestonePath));
    const prevSlug = existingPrimary && existingPrimary.slug && existingPrimary.slug !== slug
      ? existingPrimary.slug
      : '';
    if (existingPrimary && existingPrimary.slug && existingPrimary.slug !== slug) {
      const rawStewardState = readJsonSafe(path.join(devCoachDir, 'steward-state.json'));
      if (rawStewardState && typeof rawStewardState === 'object') {
        const cm = sanitizeCostMeta(existingPrimary.costMeta);
        const rw = rawStewardState.reworkAttribution || rawStewardState.reworkStats || {};
        if (Number.isFinite(rw.reworkCount)) cm.reworkCount = Math.max(cm.reworkCount, Math.round(rw.reworkCount));
        if (Number.isFinite(rw.reworkTurns)) cm.reworkTurns = Math.max(cm.reworkTurns, Math.round(rw.reworkTurns));
        if (Number.isFinite(rw.reworkTokens)) cm.reworkTokens = Math.max(cm.reworkTokens, Math.round(rw.reworkTokens));
        if (rawStewardState.meteredMetrics && Number.isFinite(rawStewardState.meteredMetrics.tokensUsed)) {
          cm.meteredTokens = Math.max(cm.meteredTokens, Math.round(rawStewardState.meteredMetrics.tokensUsed));
        }
        if (rawStewardState.proxyMetrics && Number.isFinite(rawStewardState.proxyMetrics.turns)) {
          cm.estimatedTurns = Math.max(cm.estimatedTurns, Math.round(rawStewardState.proxyMetrics.turns));
        }
        cm.updatedAt = new Date().toISOString();
        existingPrimary.costMeta = cm;
      }
      writeJsonAtomic(milestonePathForSlug(targetRoot, existingPrimary.slug), existingPrimary);
    }
    const target = readMilestoneForSlug(targetRoot, slug);
    target.updatedAt = new Date().toISOString();
    writeMilestoneState(targetRoot, target, { forceSetPrimary: true });

    const allMilestones = listStoredMilestones(targetRoot);
    const otherInProgressMilestones = allMilestones.filter(
      (m) => m.slug !== target.slug && (m.status === 'in_progress' || m.status === 'blocked')
    );
    let g4Handoff = null;
    if (otherInProgressMilestones.length > 0) {
      g4Handoff = triggerMilestoneSwitchHandoff(targetRoot, target.slug, prevSlug, otherInProgressMilestones);
    }
    return { switched: target, handoff: g4Handoff };
  });

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          switchedTo: switched.slug,
          ...(handoff ? { g4Handoff: handoff } : {}),
          ...switched,
        },
        null,
        2
      )
    );
  } else {
    console.log(`✅ 已切换当前活跃里程碑为 [${switched.milestoneId}] ${switched.milestoneTitle} (${switched.slug}) | 完成度: ${switched.completionPercent}%`);
    if (handoff) {
      console.log(`📦 检测到其他进行中里程碑 (${handoff.otherInProgressSlugs.join(', ')})，已自动生成 G4 交接包：${handoff.handoffPath}`);
    }
  }
}

function handleStatus(args, defaultTarget = process.cwd()) {
  const allowed = new Set(['--slug', '--target']);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`status 不接受位置参数: ${positional.join(' ')}`);
  }
  const targetRoot = resolveValidatedTargetRoot(opts['--target'], defaultTarget);
  const { configPath, milestonePath } = resolveProgressPaths(targetRoot);

  const rawConfig = readJsonSafe(configPath);
  const config = rawConfig ? sanitizeConfig(rawConfig, null, targetRoot) : buildDefaultConfig(targetRoot);
  let rawMilestone = null;
  if (opts['--slug'] !== undefined) {
    rawMilestone = readMilestoneForSlug(targetRoot, opts['--slug']);
  } else {
    rawMilestone = readJsonSafe(milestonePath);
  }
  const hasMilestone = Boolean(rawMilestone && !Array.isArray(rawMilestone));

  const totalWaves =
    hasMilestone && Number.isInteger(rawMilestone.totalWaves) && rawMilestone.totalWaves >= 1
      ? rawMilestone.totalWaves
      : 1;
  const rawPct =
    hasMilestone && Number.isFinite(rawMilestone.completionPercent)
      ? rawMilestone.completionPercent
      : hasMilestone
        ? computeCompletionPercent(rawMilestone.tasks || [])
        : 0;
  const clampedPct = Math.max(0, Math.min(100, Math.round(rawPct)));
  const rawWave =
    hasMilestone && Number.isInteger(rawMilestone.currentWave) && rawMilestone.currentWave >= 1
      ? rawMilestone.currentWave
      : 1;

  const milestone = hasMilestone
    ? {
        version: 1,
        slug: rawMilestone.slug || '',
        milestoneId: rawMilestone.milestoneId || '',
        milestoneTitle: rawMilestone.milestoneTitle || '',
        executionMode: VALID_EXECUTION_MODES.has(rawMilestone.executionMode)
          ? rawMilestone.executionMode
          : 'manager-nested',
        fallbackReason: rawMilestone.fallbackReason || '',
        baseCommit: typeof rawMilestone.baseCommit === 'string' ? rawMilestone.baseCommit : '',
        status: rawMilestone.status || 'planned',
        completionPercent: clampedPct,
        currentWave: Math.min(rawWave, totalWaves),
        totalWaves,
        tasks: Array.isArray(rawMilestone.tasks) ? rawMilestone.tasks : [],
        subagents: Array.isArray(rawMilestone.subagents) ? rawMilestone.subagents : [],
        checkpoints: Array.isArray(rawMilestone.checkpoints) ? rawMilestone.checkpoints : [],
        alerts: Array.isArray(rawMilestone.alerts) ? rawMilestone.alerts : [],
        costMeta: sanitizeCostMeta(rawMilestone.costMeta),
        updatedAt: rawMilestone.updatedAt || null,
      }
    : {
        version: 1,
        slug: '',
        milestoneId: '',
        milestoneTitle: '',
        executionMode: 'manager-nested',
        fallbackReason: '',
        baseCommit: '',
        status: 'planned',
        completionPercent: 0,
        currentWave: 1,
        totalWaves: 1,
        tasks: [],
        subagents: [],
        checkpoints: [],
        alerts: [],
        costMeta: sanitizeCostMeta(null),
        updatedAt: null,
      };

  const milestones = listStoredMilestones(targetRoot);
  const otherInProgressMilestones = milestones.filter(
    (m) => m.slug !== milestone.slug && (m.status === 'in_progress' || m.status === 'blocked')
  );

  const payload = {
    ok: true,
    hasConfig: Boolean(rawConfig),
    hasMilestone,
    config,
    ...milestone,
    milestones,
    otherInProgressMilestones,
  };

  if (asJson) {
    console.log(JSON.stringify(payload, null, 2));
  } else if (!hasMilestone) {
    console.log(`ℹ️ 尚无进行中的里程碑进度（配置已初始化: ${payload.hasConfig ? '是' : '否'}）。`);
  } else {
    console.log(
      `📊 [${milestone.milestoneId}] ${milestone.milestoneTitle} (${milestone.slug}) | ` +
      `状态: ${milestone.status} | 完成度: ${milestone.completionPercent}% | 波次: ${milestone.currentWave}/${milestone.totalWaves} | 模式: ${milestone.executionMode}`
    );
  }
}

function main() {
  const rawArgs = expandEqualsArgs(process.argv.slice(2));
  const wantsJson = rawArgs.includes('--json');

  if (rawArgs.length === 0 || rawArgs[0] === '--help' || rawArgs[0] === '-h') {
    printHelp();
    process.exit(0);
  }

  let defaultTarget = process.cwd();
  let argIdx = 0;
  while (argIdx < rawArgs.length && rawArgs[argIdx] === '--target') {
    const val = rawArgs[argIdx + 1];
    if (val === undefined || val.startsWith('-')) {
      const errMsg = val === undefined ? '参数 --target 缺少值' : '参数 --target 缺少有效值';
      if (wantsJson) {
        console.log(JSON.stringify({ ok: false, error: errMsg }, null, 2));
      } else {
        console.error(`❌ ${errMsg}`);
      }
      process.exit(1);
    }
    defaultTarget = val;
    argIdx += 2;
  }

  if (argIdx >= rawArgs.length || rawArgs[argIdx] === '--help' || rawArgs[argIdx] === '-h') {
    printHelp();
    process.exit(0);
  }

  const cmd = rawArgs[argIdx];
  const rest = rawArgs.slice(argIdx + 1);

  try {
    if (cmd === 'init-config') {
      handleInitConfig(rest, defaultTarget);
    } else if (cmd === 'get-config') {
      handleGetConfig(rest, defaultTarget);
    } else if (cmd === 'init-milestone') {
      handleInitMilestone(rest, defaultTarget);
    } else if (cmd === 'update-task') {
      handleUpdateTask(rest, defaultTarget);
    } else if (cmd === 'subagent') {
      handleSubagent(rest, defaultTarget);
    } else if (cmd === 'checkpoint') {
      handleCheckpoint(rest, defaultTarget);
    } else if (cmd === 'alert') {
      handleAlert(rest, defaultTarget);
    } else if (cmd === 'record-cost') {
      handleRecordCost(rest, defaultTarget);
    } else if (cmd === 'list-milestones') {
      handleListMilestones(rest, defaultTarget);
    } else if (cmd === 'switch-milestone' || cmd === 'resume-milestone') {
      handleSwitchMilestone(rest, defaultTarget);
    } else if (cmd === 'status') {
      handleStatus(rest, defaultTarget);
    } else {
      throw new Error(`未知子命令: ${cmd}（使用 --help 查看用法）`);
    }
  } catch (err) {
    if (wantsJson) {
      console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
    } else {
      console.error(`❌ ${err.message}`);
    }
    process.exit(1);
  }
}

main();
