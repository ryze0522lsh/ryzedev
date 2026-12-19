import fs from 'node:fs';
import path from 'node:path';
import {
  CODE_FILE_EXT_RE,
  DEFAULT_SCOPE_PROFILE,
  KIT_META_PREFIXES,
  VALID_SCOPE_PROFILES,
} from './constants.mjs';
import {
  normalizePathSlashes,
  readJsonSafe,
  tryGitRaw,
} from './fs-git.mjs';
import {
  parseBriefScopeContract,
  parseLaneLines,
} from './spec.mjs';

export const SCOPE_PROFILE_LIMITS = Object.freeze({
  personal: Object.freeze({ maxTryCatchPerFile: 2, maxAddedLinesS: 120, maxAddedLinesM: 450 }),
  internal: Object.freeze({ maxTryCatchPerFile: 4, maxAddedLinesS: 160, maxAddedLinesM: 600 }),
  production: Object.freeze({ maxTryCatchPerFile: 8, maxAddedLinesS: 200, maxAddedLinesM: 800 }),
});

const EXCLUDED_CATEGORY_IMPL_PATTERNS = Object.freeze({
  concurrency: {
    label: '并发锁/竞态控制',
    re: /\b(?:acquireLock|releaseLock|withLock|mutex|semaphore|distributedLock|redisLock|advisoryLock)\b/i,
  },
  offline_retry: {
    label: '断网重试/退避/熔断/离线队列',
    re: /\b(?:retryWithBackoff|exponentialBackoff|circuitBreaker|offlineQueue|maxRetries|backoffMs)\b/i,
  },
  legacy_compat: {
    label: '旧版兼容垫片/历史格式迁移',
    re: /\b(?:legacyCompat|compatV\d+|polyfill|migrateLegacyFormat|fallbackToOld|backwardCompat)\b/i,
  },
  multi_tenant: {
    label: '多租户/权限隔离',
    re: /\b(?:tenantId|multiTenant|resolveTenant|tenantIsolation|tenantScope)\b/i,
  },
  i18n: {
    label: '国际化/多语言',
    re: /\b(?:i18n|loadLocale|translateKey|formatMessage|createTranslator)\b/i,
  },
  malformed_manual_edit: {
    label: '手工改坏/恶意篡改防御',
    re: /\b(?:repairCorrupted|sanitizeCorrupted|recoverMalformed|tamperGuard)\b/i,
  },
});

const UNREQUESTED_RESILIENCE_RE =
  /\b(?:retryWithBackoff|exponentialBackoff|circuitBreaker|fallbackChain|gracefulDegrade|offlineQueue)\b/i;

const TEST_FILE_RE = /(?:^|\/)(?:__tests__|tests?|spec)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;

const SILENT_CATCH_EMPTY_RE = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/;
const SILENT_CATCH_RETURN_RE =
  /\bcatch\s*(?:\([^)]*\))?\s*\{\s*return\s+(?:null|undefined|\[\s*\]|\{\s*\}|''|"")\s*;?\s*\}/;
const SILENT_CATCH_HEAD_RE = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*$/;
const SILENT_RETURN_ONLY_RE =
  /^\s*return\s+(?:null|undefined|\[\s*\]|\{\s*\}|''|"")\s*;?\s*$/;
const TRY_BLOCK_RE = /\btry\s*\{/g;

function normalizeRelForFocus(rawPath) {
  return normalizePathSlashes(String(rawPath || '').trim())
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '');
}

function isExcludedMetaFile(relPath, excludeMetaPrefixes) {
  const norm = normalizeRelForFocus(relPath);
  if (!norm) return true;
  if (excludeMetaPrefixes.some((p) => norm.startsWith(p))) return true;
  if (norm === 'AGENTS.md' || norm === 'CLAUDE.md' || norm === 'README.md') return true;
  return false;
}

function isCodeTargetFile(relPath, excludeMetaPrefixes, excludeTests) {
  const norm = normalizeRelForFocus(relPath);
  if (isExcludedMetaFile(norm, excludeMetaPrefixes)) return false;
  if (!CODE_FILE_EXT_RE.test(norm)) return false;
  if (excludeTests && TEST_FILE_RE.test(norm)) return false;
  return true;
}

export function parseAddedCodeLinesFromDiff(
  diffText,
  { excludeMetaPrefixes = KIT_META_PREFIXES, excludeTests = true } = {}
) {
  const raw = String(diffText || '');
  if (!raw.trim()) return [];
  const files = [];
  const byFile = new Map();
  let currentFile = null;
  let currentLineNo = 0;

  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      currentFile = null;
      continue;
    }
    if (line.startsWith('+++ ')) {
      const target = line.slice(4).trim();
      if (target === '/dev/null') {
        currentFile = null;
        continue;
      }
      const cleaned = target.startsWith('b/') ? target.slice(2) : target;
      const unquoted = cleaned.replace(/^"|"$/g, '');
      const norm = normalizeRelForFocus(unquoted);
      if (!isCodeTargetFile(norm, excludeMetaPrefixes, excludeTests)) {
        currentFile = null;
        continue;
      }
      currentFile = norm;
      if (!byFile.has(norm)) {
        const entry = { file: norm, lines: [] };
        byFile.set(norm, entry);
        files.push(entry);
      }
      continue;
    }
    if (!currentFile) continue;
    if (line.startsWith('@@ ')) {
      const m = /\+(\d+)/.exec(line);
      currentLineNo = m ? Number.parseInt(m[1], 10) : 1;
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      byFile.get(currentFile).lines.push({
        lineNo: currentLineNo,
        text: line.slice(1),
      });
      currentLineNo += 1;
    } else if (!line.startsWith('-') && !line.startsWith('\\')) {
      currentLineNo += 1;
    }
  }

  return files.filter((entry) => entry.lines.length > 0);
}

function mergeAddedEntries(baseList, extraList) {
  const map = new Map();
  const out = [];
  for (const entry of [...baseList, ...extraList]) {
    if (!entry || !entry.file || !Array.isArray(entry.lines) || entry.lines.length === 0) continue;
    if (!map.has(entry.file)) {
      const cloned = { file: entry.file, lines: [] };
      map.set(entry.file, cloned);
      out.push(cloned);
    }
    const bucket = map.get(entry.file);
    const seenLineNos = new Set(bucket.lines.map((l) => `${l.lineNo}:${l.text}`));
    for (const l of entry.lines) {
      const key = `${l.lineNo}:${l.text}`;
      if (!seenLineNos.has(key)) {
        seenLineNos.add(key);
        bucket.lines.push(l);
      }
    }
  }
  return out;
}

export function analyzeFocusDivergence({
  addedByFile = [],
  scopeProfile = DEFAULT_SCOPE_PROFILE,
  lane = 'auto',
  briefContract = null,
  strict = false,
} = {}) {
  const resolvedProfile = VALID_SCOPE_PROFILES.has(String(scopeProfile || '').toLowerCase())
    ? String(scopeProfile).toLowerCase()
    : DEFAULT_SCOPE_PROFILE;
  const limits = SCOPE_PROFILE_LIMITS[resolvedProfile];
  const normalizedLane = typeof lane === 'string' ? lane.toLowerCase() : 'auto';
  const ignoredCategories = Array.isArray(briefContract?.ignoredCategories)
    ? briefContract.ignoredCategories
    : [];
  const excludedScenarios = Array.isArray(briefContract?.excludedScenarios)
    ? briefContract.excludedScenarios
    : [];
  const targetText = Array.isArray(briefContract?.targetScenarios)
    ? briefContract.targetScenarios.join('\n')
    : '';

  const findings = [];
  const checkedFiles = [];
  let addedCodeLines = 0;

  for (const entry of addedByFile) {
    if (!entry || !entry.file || !Array.isArray(entry.lines) || entry.lines.length === 0) continue;
    checkedFiles.push(entry.file);
    addedCodeLines += entry.lines.length;

    let tryCount = 0;
    const seenExcluded = new Set();
    const seenResilience = new Set();

    for (let i = 0; i < entry.lines.length; i += 1) {
      const { lineNo, text } = entry.lines[i];
      const trimmed = String(text || '').trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
        continue;
      }

      // 1. EXCLUDED_SCENARIO_VIOLATION (error)
      for (const cat of ignoredCategories) {
        const rule = EXCLUDED_CATEGORY_IMPL_PATTERNS[cat];
        if (!rule) continue;
        const m = rule.re.exec(trimmed);
        if (m && !seenExcluded.has(`${cat}:${m[0].toLowerCase()}`)) {
          seenExcluded.add(`${cat}:${m[0].toLowerCase()}`);
          findings.push({
            ruleId: 'EXCLUDED_SCENARIO_VIOLATION',
            severity: 'error',
            category: cat,
            file: entry.file,
            line: lineNo,
            token: m[0],
            message: `命中 brief.md 明确排除的场景类别「${rule.label}」(${m[0]})，请删除非目标实现或先更新 brief.md。`,
          });
        }
      }

      // 2. OVER_DEFENSIVE_TRY_CATCH (warn)
      TRY_BLOCK_RE.lastIndex = 0;
      const tryMatches = trimmed.match(TRY_BLOCK_RE);
      if (tryMatches) {
        tryCount += tryMatches.length;
      }
      if (SILENT_CATCH_EMPTY_RE.test(trimmed) || SILENT_CATCH_RETURN_RE.test(trimmed)) {
        findings.push({
          ruleId: 'OVER_DEFENSIVE_TRY_CATCH',
          severity: 'warn',
          file: entry.file,
          line: lineNo,
          token: 'silent-catch',
          message: '新增空 catch 或静默返回兜底值的 catch，吞掉错误违背 Fail-Fast 原则，建议直接抛错或明确处理。',
        });
      } else if (SILENT_CATCH_HEAD_RE.test(trimmed)) {
        const next1 = String(entry.lines[i + 1]?.text || '');
        const next2 = String(entry.lines[i + 2]?.text || '');
        if (
          /^\s*\}\s*$/.test(next1) ||
          (SILENT_RETURN_ONLY_RE.test(next1) && /^\s*\}\s*$/.test(next2))
        ) {
          findings.push({
            ruleId: 'OVER_DEFENSIVE_TRY_CATCH',
            severity: 'warn',
            file: entry.file,
            line: lineNo,
            token: 'silent-catch',
            message: '新增多行空 catch 或静默兜底返回，违背 Fail-Fast 原则，建议直接抛错提示。',
          });
        }
      }

      // 3. SILENT_FALLBACK_CHAIN (warn in personal profile)
      if (resolvedProfile === 'personal') {
        const resMatch = UNREQUESTED_RESILIENCE_RE.exec(trimmed);
        if (
          resMatch &&
          !seenResilience.has(resMatch[0].toLowerCase()) &&
          !new RegExp(resMatch[0], 'i').test(targetText) &&
          !/重试|退避|熔断|离线|降级|retry|backoff|circuit|fallback|offline/i.test(targetText)
        ) {
          seenResilience.add(resMatch[0].toLowerCase());
          findings.push({
            ruleId: 'SILENT_FALLBACK_CHAIN',
            severity: 'warn',
            file: entry.file,
            line: lineNo,
            token: resMatch[0],
            message: `个人画像 (personal) 下新增未在目标场景中要求的容灾/退避/降级抽象 (${resMatch[0]})，建议删减回归主路径。`,
          });
        }
      }
    }

    if (
      (resolvedProfile === 'personal' || resolvedProfile === 'internal') &&
      tryCount > limits.maxTryCatchPerFile
    ) {
      findings.push({
        ruleId: 'OVER_DEFENSIVE_TRY_CATCH',
        severity: 'warn',
        file: entry.file,
        line: entry.lines[0].lineNo,
        token: `try-count=${tryCount}`,
        message: `${resolvedProfile} 画像下单文件新增 ${tryCount} 处 try/catch（阈值 ${limits.maxTryCatchPerFile}），疑似过度防御。`,
      });
    }
  }

  // 4. CHURN_BLOAT_WARNING (warn)
  if (normalizedLane === 's' && addedCodeLines > limits.maxAddedLinesS) {
    findings.push({
      ruleId: 'CHURN_BLOAT_WARNING',
      severity: 'warn',
      file: checkedFiles[0] || '',
      line: 1,
      token: `added=${addedCodeLines}`,
      message: `S 级微改动新增业务代码达 ${addedCodeLines} 行（建议 <= ${limits.maxAddedLinesS}），疑似范围膨胀或过度设计。`,
    });
  } else if (normalizedLane === 'm' && addedCodeLines > limits.maxAddedLinesM) {
    findings.push({
      ruleId: 'CHURN_BLOAT_WARNING',
      severity: 'warn',
      file: checkedFiles[0] || '',
      line: 1,
      token: `added=${addedCodeLines}`,
      message: `M 级单模块改动新增业务代码达 ${addedCodeLines} 行（建议 <= ${limits.maxAddedLinesM}），疑似范围膨胀或过度设计。`,
    });
  }

  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warnCount = findings.filter((f) => f.severity === 'warn').length;
  const strictBlocked = Boolean(strict && warnCount > 0 && errorCount === 0);
  const ok = errorCount === 0 && !strictBlocked;

  return {
    ok,
    strictBlocked,
    scopeProfile: resolvedProfile,
    lane: normalizedLane,
    checkedFiles,
    addedCodeLines,
    exclusions: excludedScenarios,
    ignoredCategories,
    findings,
    summary: {
      total: findings.length,
      errors: errorCount,
      warnings: warnCount,
    },
  };
}

function collectUntrackedCodeLines(targetDir, excludeMetaPrefixes, excludeTests) {
  const res = tryGitRaw(targetDir, ['ls-files', '--others', '--exclude-standard']);
  const raw = res && res.ok ? res.out : '';
  if (!raw || !raw.trim()) return [];
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    const rel = normalizeRelForFocus(line);
    if (!rel || !isCodeTargetFile(rel, excludeMetaPrefixes, excludeTests)) continue;
    const abs = path.join(targetDir, ...rel.split('/'));
    let content = '';
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/).map((text, idx) => ({ lineNo: idx + 1, text }));
    if (lines.length > 0) {
      entries.push({ file: rel, lines });
    }
  }
  return entries;
}

export function evaluateFocusGate(
  targetDir,
  targetSlug = null,
  laneArg = 'auto',
  { staged = false, base = null, strict = false } = {}
) {
  const projectRoot = path.resolve(targetDir || process.cwd());
  const cfg = readJsonSafe(path.join(projectRoot, '.dev-coach', 'config.json')) || {};
  const scopeProfile =
    typeof cfg.scopeProfile === 'string' && VALID_SCOPE_PROFILES.has(cfg.scopeProfile.toLowerCase())
      ? cfg.scopeProfile.toLowerCase()
      : DEFAULT_SCOPE_PROFILE;

  let resolvedSlug = targetSlug || null;
  const activeDir = path.join(projectRoot, 'specs', 'active');
  if (!resolvedSlug && fs.existsSync(activeDir)) {
    try {
      const slugs = fs
        .readdirSync(activeDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();
      if (slugs.length === 1) resolvedSlug = slugs[0];
    } catch {
      // ignore
    }
  }

  let briefContract = null;
  let effectiveLane = typeof laneArg === 'string' ? laneArg.toLowerCase() : 'auto';
  if (resolvedSlug) {
    const briefPath = path.join(activeDir, resolvedSlug, 'brief.md');
    if (fs.existsSync(briefPath)) {
      try {
        const briefRaw = fs.readFileSync(briefPath, 'utf8');
        briefContract = parseBriefScopeContract(briefRaw);
        if (effectiveLane === 'auto') {
          const parsedLane = parseLaneLines(briefRaw);
          if (parsedLane.mode && parsedLane.mode !== 'invalid' && parsedLane.mode !== 'conflict') {
            effectiveLane = parsedLane.mode;
          }
        }
      } catch {
        briefContract = null;
      }
    }
  }

  let diffText = '';
  let diffSource = 'working-tree';
  if (staged) {
    diffSource = 'staged';
    const res = tryGitRaw(projectRoot, ['diff', '-U0', '--staged']);
    diffText = res && res.ok ? res.out : '';
  } else if (base) {
    diffSource = `base:${base}`;
    const res = tryGitRaw(projectRoot, ['diff', '-U0', base]);
    diffText = res && res.ok ? res.out : '';
  } else {
    const res = tryGitRaw(projectRoot, ['diff', '-U0']);
    diffText = res && res.ok ? res.out : '';
  }

  const diffAdded = parseAddedCodeLinesFromDiff(diffText, {
    excludeMetaPrefixes: KIT_META_PREFIXES,
    excludeTests: true,
  });
  const untrackedAdded =
    !staged && !base
      ? collectUntrackedCodeLines(projectRoot, KIT_META_PREFIXES, true)
      : [];
  const addedByFile = mergeAddedEntries(diffAdded, untrackedAdded);

  const analysis = analyzeFocusDivergence({
    addedByFile,
    scopeProfile,
    lane: effectiveLane,
    briefContract,
    strict,
  });

  return {
    ...analysis,
    slug: resolvedSlug,
    diffSource,
  };
}
