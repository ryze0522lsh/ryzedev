#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const PROJECT_ROOT = process.cwd();
const DEV_COACH_DIR = path.join(PROJECT_ROOT, '.dev-coach');
const CONFIG_PATH = path.join(DEV_COACH_DIR, 'config.json');
const MILESTONE_PATH = path.join(DEV_COACH_DIR, 'milestone-progress.json');
const STATE_PATH = path.join(DEV_COACH_DIR, 'state.json');
const STATE_LOCK_PATH = path.join(DEV_COACH_DIR, '.state.lock');
const CODEX_CONFIG_PATH = path.join(PROJECT_ROOT, '.codex', 'config.toml');
const SLEEP_VIEW = new Int32Array(new SharedArrayBuffer(4));
const TRANSIENT_FS_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES']);

const VALID_MODES = new Set(['managed', 'stealth']);
const VALID_CATEGORIES = new Set(['ui', 'non-ui']);
const VALID_PROJECT_TYPES = new Set(['new', 'existing']);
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
  '--owner',
  '--id',
  '--task-id',
  '--slug',
]);

function printHelp() {
  console.log('用法: node .dev-coach/scripts/progress.mjs <子命令> [参数] [--json] [--help]');
  console.log('管理 .dev-coach/config.json 初始配置与 .dev-coach/milestone-progress.json 里程碑实时进度。');
  console.log('');
  console.log('子命令:');
  console.log('  init-config      [--mode managed|stealth] [--category ui|non-ui] [--manager true|false]');
  console.log('                   [--sync wave|manual|off] [--project-name "..."] [--project-type new|existing]');
  console.log('                   [--poll-ms <N>] [--json]');
  console.log('  get-config       [--json]');
  console.log('  init-milestone   --slug <slug> --id <M1> --title "<标题>" [--mode manager-nested|flat-fallback]');
  console.log('                   [--fallback-reason "<原因>"] [--waves <N>] [--tasks-json <JSON>] [--json]');
  console.log('  update-task      --id <T1> --status <pending|in_progress|done|blocked> [--owner <agent>]');
  console.log('                   [--notes "<说明>"] [--wave <N>] [--json]');
  console.log('  subagent         --id <agentId> --role <coach-manager|coach-explorer|coach-worker|coach-verifier>');
  console.log('                   --status <running|completed|failed|idle> [--task-id <T1>] [--json]');
  console.log('  checkpoint       --label "<说明>" [--task-id <T1>] [--json]');
  console.log('  alert            --level <info|warn|breaker> --message "<说明>" [--json]');
  console.log('  status           [--json]');
}

function expandEqualsArgs(argv) {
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

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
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
      if (err && err.code === 'EEXIST') {
        try {
          const stat = fs.statSync(lockPath);
          if (Date.now() - stat.mtimeMs > staleMs) {
            fs.rmSync(lockPath, { force: true });
            continue;
          }
        } catch {
          continue;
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

function isEscapedAt(str, idx) {
  let backslashes = 0;
  for (let j = idx - 1; j >= 0 && str[j] === '\\'; j -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function scanTomlLine(rawLine, state) {
  const startedInMultiline = state.multilineDelim !== null;
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let commentIdx = -1;
  let braceDelta = 0;
  let bracketDelta = 0;

  while (i < rawLine.length) {
    if (state.multilineDelim === '"""') {
      if (rawLine.startsWith('"""', i) && !isEscapedAt(rawLine, i)) {
        state.multilineDelim = null;
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }
    if (state.multilineDelim === "'''") {
      if (rawLine.startsWith("'''", i)) {
        state.multilineDelim = null;
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }

    const ch = rawLine[i];
    if (!inSingle && !inDouble) {
      if (rawLine.startsWith('"""', i)) {
        state.multilineDelim = '"""';
        i += 3;
        continue;
      }
      if (rawLine.startsWith("'''", i)) {
        state.multilineDelim = "'''";
        i += 3;
        continue;
      }
      if (ch === '#') {
        commentIdx = i;
        break;
      }
      if (ch === '"') {
        inDouble = true;
        i += 1;
        continue;
      }
      if (ch === "'") {
        inSingle = true;
        i += 1;
        continue;
      }
      if (ch === '{') braceDelta += 1;
      else if (ch === '}') braceDelta -= 1;
      else if (ch === '[') bracketDelta += 1;
      else if (ch === ']') bracketDelta -= 1;
      i += 1;
    } else if (inDouble) {
      if (ch === '"' && !isEscapedAt(rawLine, i)) {
        inDouble = false;
      }
      i += 1;
    } else if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
      i += 1;
    }
  }

  return {
    clean: commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine,
    startedInMultiline,
    endedInMultiline: state.multilineDelim !== null,
    braceDelta,
    bracketDelta,
  };
}

function parseTomlKeySegments(rawKey) {
  const inner = String(rawKey || '').trim();
  if (!inner) return null;
  const parts = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /\s/.test(inner[i])) i += 1;
    if (i >= inner.length) return null;
    let part = '';
    if (inner[i] === '"') {
      i += 1;
      while (i < inner.length && !(inner[i] === '"' && !isEscapedAt(inner, i))) {
        part += inner[i];
        i += 1;
      }
      if (i >= inner.length || inner[i] !== '"') return null;
      i += 1;
    } else if (inner[i] === "'") {
      i += 1;
      while (i < inner.length && inner[i] !== "'") {
        part += inner[i];
        i += 1;
      }
      if (i >= inner.length || inner[i] !== "'") return null;
      i += 1;
    } else {
      const start = i;
      while (i < inner.length && /[A-Za-z0-9_-]/.test(inner[i])) i += 1;
      if (i === start) return null;
      part = inner.slice(start, i);
    }
    parts.push(part);
    while (i < inner.length && /\s/.test(inner[i])) i += 1;
    if (i < inner.length) {
      if (inner[i] !== '.') return null;
      i += 1;
    }
  }
  return parts;
}

function parseTomlHeader(cleanTrimmed) {
  if (cleanTrimmed.startsWith('[[')) {
    if (!cleanTrimmed.endsWith(']]')) return null;
    const segments = parseTomlKeySegments(cleanTrimmed.slice(2, -2));
    return segments ? { kind: 'array-table', name: segments.join('.') } : null;
  }
  if (cleanTrimmed.startsWith('[') && cleanTrimmed.endsWith(']')) {
    const segments = parseTomlKeySegments(cleanTrimmed.slice(1, -1));
    return segments ? { kind: 'table', name: segments.join('.') } : null;
  }
  return null;
}

function findTopLevelEqIndex(str) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (!inSingle && !inDouble) {
      if (ch === '"') inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === '=') return i;
    } else if (inDouble && ch === '"' && !isEscapedAt(str, i)) {
      inDouble = false;
    } else if (inSingle && ch === "'") {
      inSingle = false;
    }
  }
  return -1;
}

function splitTomlKeyValue(cleanTrimmed) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < cleanTrimmed.length; i += 1) {
    const ch = cleanTrimmed[i];
    if (!inSingle && !inDouble) {
      if (ch === '"') inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === '=') {
        const keyPart = cleanTrimmed.slice(0, i).trim();
        const valPart = cleanTrimmed.slice(i + 1).trim();
        const segments = parseTomlKeySegments(keyPart);
        if (!segments || segments.length === 0 || !valPart) return null;
        return { key: segments.join('.'), segments, val: valPart };
      }
    } else if (inDouble && ch === '"' && !isEscapedAt(cleanTrimmed, i)) {
      inDouble = false;
    } else if (inSingle && ch === "'") {
      inSingle = false;
    }
  }
  return null;
}

function parseStrictTomlInt(val) {
  const trimmed = String(val || '').trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(n) ? n : null;
}

function parseTomlInlineTable(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  const obj = {};
  let i = 1;
  const end = trimmed.length - 1;

  const skipWs = () => {
    while (i < end && /\s/.test(trimmed[i])) i += 1;
  };

  while (i < end) {
    skipWs();
    if (i >= end) break;
    if (trimmed[i] === ',') {
      i += 1;
      continue;
    }
    const keyStart = i;
    let inS = false;
    let inD = false;
    while (i < end) {
      const ch = trimmed[i];
      if (!inS && !inD) {
        if (ch === '"') inD = true;
        else if (ch === "'") inS = true;
        else if (ch === '=') break;
      } else if (inD && ch === '"' && !isEscapedAt(trimmed, i)) {
        inD = false;
      } else if (inS && ch === "'") {
        inS = false;
      }
      i += 1;
    }
    if (i >= end || trimmed[i] !== '=') return null;
    const keySegs = parseTomlKeySegments(trimmed.slice(keyStart, i));
    if (!keySegs) return null;
    i += 1;
    skipWs();
    if (i >= end) return null;

    let val;
    if (trimmed[i] === '{') {
      const valStart = i;
      let depth = 0;
      let vInS = false;
      let vInD = false;
      while (i < end) {
        const ch = trimmed[i];
        if (!vInS && !vInD) {
          if (ch === '"') vInD = true;
          else if (ch === "'") vInS = true;
          else if (ch === '{') depth += 1;
          else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
              i += 1;
              break;
            }
          }
        } else if (vInD && ch === '"' && !isEscapedAt(trimmed, i)) {
          vInD = false;
        } else if (vInS && ch === "'") {
          vInS = false;
        }
        i += 1;
      }
      if (depth !== 0) return null;
      val = parseTomlInlineTable(trimmed.slice(valStart, i));
      if (!val) return null;
    } else {
      const valStart = i;
      let bDepth = 0;
      let vInS = false;
      let vInD = false;
      while (i < end) {
        const ch = trimmed[i];
        if (!vInS && !vInD) {
          if (ch === '"') vInD = true;
          else if (ch === "'") vInS = true;
          else if (ch === '[') bDepth += 1;
          else if (ch === ']') bDepth = Math.max(0, bDepth - 1);
          else if (ch === ',' && bDepth === 0) break;
        } else if (vInD && ch === '"' && !isEscapedAt(trimmed, i)) {
          vInD = false;
        } else if (vInS && ch === "'") {
          vInS = false;
        }
        i += 1;
      }
      val = trimmed.slice(valStart, i).trim();
    }

    let cursor = obj;
    for (let s = 0; s < keySegs.length - 1; s += 1) {
      if (!cursor[keySegs[s]] || typeof cursor[keySegs[s]] !== 'object') {
        cursor[keySegs[s]] = {};
      }
      cursor = cursor[keySegs[s]];
    }
    cursor[keySegs[keySegs.length - 1]] = val;
    skipWs();
    if (i < end && trimmed[i] === ',') i += 1;
  }
  return obj;
}

function buildCleanTomlStatements(raw) {
  const normalized = String(raw || '').replace(/^\uFEFF/, '');
  const state = { multilineDelim: null };
  const lines = normalized.split(/\r?\n/);
  const statements = [];
  for (let i = 0; i < lines.length; i += 1) {
    const scanned = scanTomlLine(lines[i], state);
    if (scanned.startedInMultiline) continue;
    const trimmed = scanned.clean.trim();
    if (!trimmed) continue;

    // Support multiline inline tables `{...}`, multiline arrays `[...]`, and multiline strings
    const eqIdx = findTopLevelEqIndex(trimmed);
    const rhsTrimmed = eqIdx > 0 ? trimmed.slice(eqIdx + 1).trim() : '';
    const isContainerRhs = eqIdx > 0 && (rhsTrimmed.startsWith('{') || rhsTrimmed.startsWith('['));

    let combined = trimmed;
    let braceDepth = isContainerRhs ? Math.max(0, scanned.braceDelta) : 0;
    let bracketDepth = isContainerRhs ? Math.max(0, scanned.bracketDelta) : 0;
    let inMultilineStr = scanned.endedInMultiline;

    while ((braceDepth > 0 || bracketDepth > 0 || inMultilineStr) && i + 1 < lines.length) {
      i += 1;
      const nextScanned = scanTomlLine(lines[i], state);
      if (isContainerRhs) {
        braceDepth += nextScanned.braceDelta;
        bracketDepth += nextScanned.bracketDelta;
      }
      inMultilineStr = nextScanned.endedInMultiline;
      if (!nextScanned.startedInMultiline) {
        const nextPart = nextScanned.clean.trim();
        if (nextPart) {
          combined += ` ${nextPart}`;
        }
      }
    }

    statements.push(combined);
  }
  return statements;
}

function detectCodexNesting() {
  const result = {
    maxDepth: null,
    maxConcurrentThreads: null,
    managerConfigured: false,
  };
  if (!fs.existsSync(CODEX_CONFIG_PATH)) {
    return result;
  }
  let raw = '';
  try {
    raw = fs.readFileSync(CODEX_CONFIG_PATH, 'utf8');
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

function buildDefaultConfig() {
  const state = readJsonSafe(STATE_PATH) || {};
  const stateMode = VALID_MODES.has(state.mode)
    ? state.mode
    : VALID_MODES.has(state.hostingMode)
      ? state.hostingMode
      : 'managed';
  const stateType = VALID_PROJECT_TYPES.has(state.projectType) ? state.projectType : 'new';
  return {
    version: 1,
    initialized: false,
    mode: stateMode,
    projectName: typeof state.projectName === 'string' && state.projectName.trim()
      ? state.projectName.trim()
      : path.basename(PROJECT_ROOT),
    projectType: stateType,
    projectCategory: 'non-ui',
    managerEnabled: true,
    progressSync: 'wave',
    boardAutoPollMs: 2000,
    codexNesting: detectCodexNesting(),
    updatedAt: null,
  };
}

function sanitizeConfig(raw, defaults = buildDefaultConfig()) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    version: 1,
    initialized: typeof src.initialized === 'boolean' ? src.initialized : defaults.initialized,
    mode: VALID_MODES.has(src.mode) ? src.mode : defaults.mode,
    projectName:
      typeof src.projectName === 'string' && src.projectName.trim()
        ? src.projectName.trim()
        : defaults.projectName,
    projectType: VALID_PROJECT_TYPES.has(src.projectType) ? src.projectType : defaults.projectType,
    projectCategory: VALID_CATEGORIES.has(src.projectCategory) ? src.projectCategory : defaults.projectCategory,
    managerEnabled:
      typeof src.managerEnabled === 'boolean' ? src.managerEnabled : defaults.managerEnabled,
    progressSync: VALID_SYNC_MODES.has(src.progressSync) ? src.progressSync : defaults.progressSync,
    boardAutoPollMs:
      Number.isInteger(src.boardAutoPollMs) && src.boardAutoPollMs > 0
        ? src.boardAutoPollMs
        : defaults.boardAutoPollMs,
    codexNesting: detectCodexNesting(),
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : defaults.updatedAt,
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

function readMilestoneOrFail() {
  if (!fs.existsSync(MILESTONE_PATH)) {
    throw new Error('尚未初始化里程碑进度（.dev-coach/milestone-progress.json 不存在），请先运行 init-milestone');
  }
  const parsed = readJsonSafe(MILESTONE_PATH);
  if (!parsed || Array.isArray(parsed)) {
    throw new Error('.dev-coach/milestone-progress.json 格式无效，请重新运行 init-milestone');
  }
  if (!Array.isArray(parsed.tasks)) parsed.tasks = [];
  if (!Array.isArray(parsed.subagents)) parsed.subagents = [];
  if (!Array.isArray(parsed.checkpoints)) parsed.checkpoints = [];
  if (!Array.isArray(parsed.alerts)) parsed.alerts = [];
  return parsed;
}

function handleInitConfig(args) {
  const allowed = new Set([
    '--mode',
    '--category',
    '--manager',
    '--sync',
    '--project-name',
    '--project-type',
    '--poll-ms',
  ]);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`init-config 不接受位置参数: ${positional.join(' ')}`);
  }

  if (opts['--mode'] !== undefined && !VALID_MODES.has(opts['--mode'])) {
    throw new Error('--mode 必须为 managed 或 stealth');
  }
  if (opts['--category'] !== undefined && !VALID_CATEGORIES.has(opts['--category'])) {
    throw new Error('--category 必须为 ui 或 non-ui');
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

  const config = withStateLock(STATE_LOCK_PATH, () => {
    const defaults = buildDefaultConfig();
    const base = sanitizeConfig(readJsonSafe(CONFIG_PATH), defaults);

    if (opts['--mode'] !== undefined) base.mode = opts['--mode'];
    if (opts['--category'] !== undefined) base.projectCategory = opts['--category'];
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
      managerEnabled: Boolean(base.managerEnabled),
      progressSync: base.progressSync,
      boardAutoPollMs:
        Number.isInteger(base.boardAutoPollMs) && base.boardAutoPollMs > 0 ? base.boardAutoPollMs : 2000,
      codexNesting: detectCodexNesting(),
      updatedAt: new Date().toISOString(),
    };

    writeJsonAtomic(CONFIG_PATH, nextConfig);
    return nextConfig;
  });

  if (asJson) {
    console.log(JSON.stringify({ ok: true, configPath: '.dev-coach/config.json', ...config }, null, 2));
  } else {
    console.log(`✅ 已保存 Dev Coach 配置 (.dev-coach/config.json)`);
    console.log(`- 项目: ${config.projectName} (${config.projectType}, ${config.projectCategory})`);
    console.log(`- 模式: ${config.mode} | 里程碑管理分身: ${config.managerEnabled ? '开启' : '关闭'} | 同步: ${config.progressSync}`);
  }
}

function handleGetConfig(args) {
  const { asJson, help, positional } = parseFlags(args, new Set());
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`get-config 不接受位置参数: ${positional.join(' ')}`);
  }

  const existing = readJsonSafe(CONFIG_PATH);
  const exists = Boolean(existing);
  const config = exists ? sanitizeConfig(existing) : buildDefaultConfig();

  if (asJson) {
    console.log(JSON.stringify({ ok: true, exists, ...config }, null, 2));
  } else if (!exists) {
    console.log('ℹ️ 尚未创建 .dev-coach/config.json（将显示默认配置；可运行 /first 或 init-config 初始化）。');
  } else {
    console.log(`✅ 当前配置 (${config.projectName})：mode=${config.mode}, category=${config.projectCategory}, manager=${config.managerEnabled}, sync=${config.progressSync}`);
  }
}

function handleInitMilestone(args) {
  const allowed = new Set([
    '--slug',
    '--id',
    '--title',
    '--mode',
    '--fallback-reason',
    '--waves',
    '--tasks-json',
  ]);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`init-milestone 不接受位置参数: ${positional.join(' ')}`);
  }

  const slug = (opts['--slug'] || '').trim();
  if (!slug || !/^[a-zA-Z0-9._-]+$/.test(slug)) {
    throw new Error('--slug 必填且只能包含字母、数字、点、下划线或连字符');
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

  const progress = withStateLock(STATE_LOCK_PATH, () => {
    const nextProgress = {
      version: 1,
      slug,
      milestoneId,
      milestoneTitle,
      executionMode,
      fallbackReason,
      status: computeMilestoneStatus(tasks),
      completionPercent: computeCompletionPercent(tasks),
      currentWave: 1,
      totalWaves,
      tasks,
      subagents: [],
      checkpoints: [],
      alerts: [],
      updatedAt: new Date().toISOString(),
    };
    writeJsonAtomic(MILESTONE_PATH, nextProgress);
    return nextProgress;
  });

  if (asJson) {
    console.log(JSON.stringify({ ok: true, ...progress }, null, 2));
  } else {
    console.log(`✅ 已初始化里程碑 [${milestoneId}] ${milestoneTitle} (${slug}) | 模式: ${executionMode} | 任务数: ${tasks.length}`);
  }
}

function handleUpdateTask(args) {
  const allowed = new Set(['--id', '--status', '--owner', '--notes', '--wave']);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`update-task 不接受位置参数: ${positional.join(' ')}`);
  }

  const id = (opts['--id'] || '').trim();
  if (!id) throw new Error('--id 必填');
  const status = (opts['--status'] || '').trim();
  if (!VALID_TASK_STATUSES.has(status)) {
    throw new Error('--status 必填且必须为 pending、in_progress、done 或 blocked');
  }
  const explicitWave =
    opts['--wave'] !== undefined ? parsePositiveInt(opts['--wave'], '--wave') : undefined;

  const { progress, task } = withStateLock(STATE_LOCK_PATH, () => {
    const currentProgress = readMilestoneOrFail();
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
    if (opts['--notes'] !== undefined) {
      targetTask.notes = opts['--notes'];
    }

    currentProgress.completionPercent = computeCompletionPercent(currentProgress.tasks);
    currentProgress.status = computeMilestoneStatus(currentProgress.tasks);
    currentProgress.updatedAt = new Date().toISOString();

    writeJsonAtomic(MILESTONE_PATH, currentProgress);
    return { progress: currentProgress, task: targetTask };
  });

  if (asJson) {
    console.log(JSON.stringify({ ok: true, task, ...progress }, null, 2));
  } else {
    console.log(`✅ 已更新任务 ${id} -> ${status}（里程碑完成度 ${progress.completionPercent}%）`);
  }
}

function handleSubagent(args) {
  const allowed = new Set(['--id', '--role', '--status', '--task-id']);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`subagent 不接受位置参数: ${positional.join(' ')}`);
  }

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

  const progress = withStateLock(STATE_LOCK_PATH, () => {
    const currentProgress = readMilestoneOrFail();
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

    writeJsonAtomic(MILESTONE_PATH, currentProgress);
    return currentProgress;
  });

  if (asJson) {
    console.log(JSON.stringify({ ok: true, ...progress }, null, 2));
  } else {
    console.log(`✅ 已记录分身 ${id} (${role}) 状态: ${status}`);
  }
}

function handleCheckpoint(args) {
  const allowed = new Set(['--label', '--task-id']);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`checkpoint 不接受位置参数: ${positional.join(' ')}`);
  }

  const label = (opts['--label'] || '').trim();
  if (!label) throw new Error('--label 必填');
  const taskId = opts['--task-id'] !== undefined ? opts['--task-id'].trim() : '';

  const { progress, entry } = withStateLock(STATE_LOCK_PATH, () => {
    const currentProgress = readMilestoneOrFail();
    const now = new Date().toISOString();
    const cpEntry = {
      label,
      taskId,
      createdAt: now,
    };
    currentProgress.checkpoints.push(cpEntry);
    currentProgress.updatedAt = now;

    writeJsonAtomic(MILESTONE_PATH, currentProgress);
    return { progress: currentProgress, entry: cpEntry };
  });

  if (asJson) {
    console.log(JSON.stringify({ ok: true, checkpoint: entry, ...progress }, null, 2));
  } else {
    console.log(`✅ 已记录里程碑检查点：${label}`);
  }
}

function handleAlert(args) {
  const allowed = new Set(['--level', '--message']);
  const { opts, asJson, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`alert 不接受位置参数: ${positional.join(' ')}`);
  }

  const level = (opts['--level'] || '').trim();
  if (!VALID_ALERT_LEVELS.has(level)) {
    throw new Error('--level 必须为 info、warn 或 breaker');
  }
  const message = (opts['--message'] || '').trim();
  if (!message) throw new Error('--message 必填');

  const { progress, entry } = withStateLock(STATE_LOCK_PATH, () => {
    const currentProgress = readMilestoneOrFail();
    const now = new Date().toISOString();
    const alertEntry = {
      level,
      message,
      createdAt: now,
    };
    currentProgress.alerts.push(alertEntry);
    currentProgress.updatedAt = now;

    writeJsonAtomic(MILESTONE_PATH, currentProgress);
    return { progress: currentProgress, entry: alertEntry };
  });

  if (asJson) {
    console.log(JSON.stringify({ ok: true, alert: entry, ...progress }, null, 2));
  } else {
    console.log(`✅ 已记录 [${level}] 告警：${message}`);
  }
}

function handleStatus(args) {
  const { asJson, help, positional } = parseFlags(args, new Set());
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`status 不接受位置参数: ${positional.join(' ')}`);
  }

  const rawConfig = readJsonSafe(CONFIG_PATH);
  const config = rawConfig ? sanitizeConfig(rawConfig) : buildDefaultConfig();
  const rawMilestone = readJsonSafe(MILESTONE_PATH);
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
        status: rawMilestone.status || 'planned',
        completionPercent: clampedPct,
        currentWave: Math.min(rawWave, totalWaves),
        totalWaves,
        tasks: Array.isArray(rawMilestone.tasks) ? rawMilestone.tasks : [],
        subagents: Array.isArray(rawMilestone.subagents) ? rawMilestone.subagents : [],
        checkpoints: Array.isArray(rawMilestone.checkpoints) ? rawMilestone.checkpoints : [],
        alerts: Array.isArray(rawMilestone.alerts) ? rawMilestone.alerts : [],
        updatedAt: rawMilestone.updatedAt || null,
      }
    : {
        version: 1,
        slug: '',
        milestoneId: '',
        milestoneTitle: '',
        executionMode: 'manager-nested',
        fallbackReason: '',
        status: 'planned',
        completionPercent: 0,
        currentWave: 1,
        totalWaves: 1,
        tasks: [],
        subagents: [],
        checkpoints: [],
        alerts: [],
        updatedAt: null,
      };

  const payload = {
    ok: true,
    hasConfig: Boolean(rawConfig),
    hasMilestone,
    config,
    ...milestone,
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

  const cmd = rawArgs[0];
  const rest = rawArgs.slice(1);

  try {
    if (cmd === 'init-config') {
      handleInitConfig(rest);
    } else if (cmd === 'get-config') {
      handleGetConfig(rest);
    } else if (cmd === 'init-milestone') {
      handleInitMilestone(rest);
    } else if (cmd === 'update-task') {
      handleUpdateTask(rest);
    } else if (cmd === 'subagent') {
      handleSubagent(rest);
    } else if (cmd === 'checkpoint') {
      handleCheckpoint(rest);
    } else if (cmd === 'alert') {
      handleAlert(rest);
    } else if (cmd === 'status') {
      handleStatus(rest);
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
