export const STATUS_LINE_RE =
  /^\s*(?:[-*]\s*)?(?:\*\*)?(?:状态|status)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
export const APPROVED_VALUE_RE =
  /^(?:\*\*)?(?:已确认|approved)(?:\*\*)?$/i;
export const BRIEF_PROTO_MODE_LINE_RE =
  /^\s*(?:[-*]\s*)?(?:\*\*)?(?:原型需求|原型形态|变更类型|prototype\s*mode|prototype\s*type)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
export const PROTO_CATEGORY_LINE_RE =
  /^\s*(?:[-*]\s*)?(?:\*\*)?(?:项目类型|变更类型|原型需求|原型形态|project\s*category|category|prototype\s*mode|prototype\s*type)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
export const SKIP_REASON_LINE_RE =
  /^\s*(?:[-*]\s*)?(?:\*\*)?(?:免原型原因|跳过原型原因|skip\s*reason)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
export const MILESTONE_REQ_HEADING_RE =
  /^#{1,6}\s+.*(?:本里程碑解决的需求|需求范围)/;
export const MILESTONE_TASK_HEADING_RE =
  /^#{1,6}\s+.*(?:本里程碑开启的开发任务|开发任务)/;
export const LANE_LINE_RE =
  /^\s*(?:[-*]\s*)?(?:\*\*)?(?:风险等级|开发车道|风险车道|车道|risk\s*lane|risk\s*tier|lane|tier)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;

export function stripMarkdownFences(content, { allowIndented = false } = {}) {
  const openRe = allowIndented ? /^\s*(`{3,}|~{3,})(.*)$/ : /^\s{0,3}(`{3,}|~{3,})(.*)$/;
  const closeRe = allowIndented ? /^\s*(`{3,}|~{3,})\s*$/ : /^\s{0,3}(`{3,}|~{3,})\s*$/;
  const lines = String(content || '').split(/\r?\n/);
  const out = [];
  let activeFence = null;
  for (const line of lines) {
    if (!activeFence) {
      const openMatch = openRe.exec(line);
      if (openMatch) {
        const marker = openMatch[1];
        const info = openMatch[2] || '';
        if (!(marker[0] === '`' && info.includes('`'))) {
          activeFence = { char: marker[0], len: marker.length };
          out.push('');
          continue;
        }
      }
      out.push(line);
    } else {
      const closeMatch = closeRe.exec(line);
      if (closeMatch && closeMatch[1][0] === activeFence.char && closeMatch[1].length >= activeFence.len) {
        activeFence = null;
      }
      out.push('');
    }
  }
  return out.join('\n');
}

export function analyzeStatusLines(content, options = {}) {
  const stripped = stripMarkdownFences(content, options);
  const statuses = [];
  for (const line of stripped.split(/\r?\n/)) {
    const match = STATUS_LINE_RE.exec(line);
    if (!match) continue;
    const rawVal = match[1].trim();
    statuses.push({
      raw: rawVal,
      isApproved: APPROVED_VALUE_RE.test(rawVal),
    });
  }
  const hasStatus = statuses.length > 0;
  const approvedCount = statuses.filter((s) => s.isApproved).length;
  const unapprovedCount = statuses.length - approvedCount;
  const conflicting = hasStatus && approvedCount > 0 && unapprovedCount > 0;
  const approved = hasStatus && unapprovedCount === 0;
  return { hasStatus, approved, conflicting, count: statuses.length };
}

export function hasNonEmptyMarkdownSection(content, headingRe, options = {}) {
  const stripped = stripMarkdownFences(content, options);
  const lines = stripped.split(/\r?\n/);
  let hasHeading = false;
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(#{1,6})\s+/.exec(lines[i]);
    if (!m || !headingRe.test(lines[i])) continue;
    hasHeading = true;
    const level = m[1].length;
    for (let j = i + 1; j < lines.length; j += 1) {
      const sub = /^(#{1,6})\s+/.exec(lines[j]);
      if (sub) {
        if (sub[1].length <= level) break;
        continue;
      }
      if (lines[j].trim().length > 0) {
        return { hasHeading: true, hasBody: true };
      }
    }
  }
  return { hasHeading, hasBody: false };
}

export function normalizeLane(raw) {
  const cleaned = String(raw || '').trim().replace(/^\*\*|\*\*$/g, '').trim();
  if (/^(?:s|s级|small|小改动|微改动|低风险)(?:\s*[（(].*[)）])?$/i.test(cleaned)) {
    return 's';
  }
  if (/^(?:m|m级|medium|单模块|中风险)(?:\s*[（(].*[)）])?$/i.test(cleaned)) {
    return 'm';
  }
  if (/^(?:l|l级|large|架构级|跨模块|高风险)(?:\s*[（(].*[)）])?$/i.test(cleaned)) {
    return 'l';
  }
  return 'invalid';
}

export function parseLaneLines(content, options = {}) {
  const stripped = stripMarkdownFences(content, options);
  const matches = [];
  for (const line of stripped.split(/\r?\n/)) {
    const match = LANE_LINE_RE.exec(line);
    if (!match) continue;
    const raw = match[1].trim().replace(/^\*\*|\*\*$/g, '').trim();
    matches.push({
      raw,
      mode: normalizeLane(raw),
    });
  }
  if (matches.length === 0) {
    return { raw: '', mode: null, conflicting: false };
  }
  const distinctModes = new Set(matches.map((m) => m.mode));
  if (distinctModes.size > 1) {
    return {
      raw: matches.map((m) => m.raw).join(' / '),
      mode: 'conflict',
      conflicting: true,
    };
  }
  return {
    raw: matches[0].raw,
    mode: matches[0].mode,
    conflicting: false,
  };
}

export function normalizePrototypeMode(raw) {
  const cleaned = String(raw || '').trim().replace(/^\*\*|\*\*$/g, '').trim();
  if (/^(?:界面类|界面变更|界面原型|网页原型|ui)(?:\s*[（(].*[)）])?$/i.test(cleaned)) {
    return 'ui';
  }
  if (/^(?:非界面类|非界面变更|文字原型|流程原型|non-ui|text)(?:\s*[（(].*[)）])?$/i.test(cleaned)) {
    return 'non-ui';
  }
  if (/^(?:免原型|无需原型|跳过原型|不适用|无原型|跳过|none|skip|no-prototype|n\/a)(?:\s*[（(].*[)）])?$/i.test(cleaned)) {
    return 'none';
  }
  return 'invalid';
}

export function parseModeLines(content, lineRe, options = {}) {
  const stripped = stripMarkdownFences(content, options);
  const matches = [];
  for (const line of stripped.split(/\r?\n/)) {
    const match = lineRe.exec(line);
    if (!match) continue;
    const raw = match[1].trim().replace(/^\*\*|\*\*$/g, '').trim();
    matches.push({
      raw,
      mode: normalizePrototypeMode(raw),
    });
  }
  if (matches.length === 0) {
    return { raw: '', mode: null, conflicting: false };
  }
  const distinctModes = new Set(matches.map((m) => m.mode));
  if (distinctModes.size > 1) {
    return {
      raw: matches.map((m) => m.raw).join(' / '),
      mode: 'conflict',
      conflicting: true,
    };
  }
  return {
    raw: matches[0].raw,
    mode: matches[0].mode,
    conflicting: false,
  };
}

export function parseSkipReason(content, options = {}) {
  const stripped = stripMarkdownFences(content, options);
  for (const line of stripped.split(/\r?\n/)) {
    const match = SKIP_REASON_LINE_RE.exec(line);
    if (match) {
      const val = match[1].trim().replace(/^\*\*|\*\*$/g, '').trim();
      if (val) return val;
    }
  }
  for (const line of stripped.split(/\r?\n/)) {
    const modeMatch = BRIEF_PROTO_MODE_LINE_RE.exec(line) || PROTO_CATEGORY_LINE_RE.exec(line);
    if (!modeMatch) continue;
    const raw = modeMatch[1].trim().replace(/^\*\*|\*\*$/g, '').trim();
    if (normalizePrototypeMode(raw) === 'none') {
      const paren = /[（(]([^()（）]+)[)）]\s*$/.exec(raw);
      if (paren && paren[1].trim()) {
        return paren[1].trim();
      }
    }
  }
  return '';
}

export function countPlanTasks(content, options = {}) {
  let done = 0;
  let pending = 0;
  const stripped = stripMarkdownFences(content, options);
  for (const line of stripped.split(/\r?\n/)) {
    if (/^\s*-\s*\[[xX]\]\s+/.test(line)) {
      done += 1;
    } else if (/^\s*-\s*\[\s\]\s+/.test(line)) {
      pending += 1;
    }
  }
  return {
    done,
    pending,
    total: done + pending,
  };
}

const BRIEF_TARGET_HEADING_RE =
  /^#{1,6}\s+.*(?:目标使用场景|这一版明确做什么|核心使用场景|target\s*scenarios)/i;
const BRIEF_EXCLUDED_HEADING_RE =
  /^#{1,6}\s+.*(?:明确不管的场景|明确不管的异常|这一版明确不做什么|不做什么|non-?goals|ignored\s*(?:edge\s*cases?|errors?|scenarios?))/i;
const BRIEF_PLACEHOLDER_ITEM_RE =
  /^(?:\.\.\.|…|待补充|待确认|待定|无|\(无\)|（无）|none|n\/a|暂无|<[^>]+>)[。.]?$/i;

const IGNORED_CATEGORY_RULES = Object.freeze([
  { id: 'concurrency', re: /并发|竞态|锁|多实例|分布式锁|concurrency|race|lock/i },
  { id: 'offline_retry', re: /断网|离线|重试|退避|熔断|降级|offline|retry|backoff|circuit.?breaker|fallback/i },
  { id: 'legacy_compat', re: /兼容|旧版|历史格式|降级兼容|polyfill|legacy|backward.?compat/i },
  { id: 'multi_tenant', re: /多租户|多用户|权限隔离|rbac|tenant|multi.?user/i },
  { id: 'i18n', re: /国际化|多语言|i18n|locale/i },
  { id: 'malformed_manual_edit', re: /手工改坏|非法手动|恶意篡改|corrupted|malformed/i },
]);

function extractSectionBulletItems(strippedContent, headingRe) {
  const lines = String(strippedContent || '').split(/\r?\n/);
  const items = [];
  for (let i = 0; i < lines.length; i += 1) {
    const hMatch = /^(#{1,6})\s+/.exec(lines[i]);
    if (!hMatch || !headingRe.test(lines[i])) continue;
    const level = hMatch[1].length;
    for (let j = i + 1; j < lines.length; j += 1) {
      const sub = /^(#{1,6})\s+/.exec(lines[j]);
      if (sub && sub[1].length <= level) break;
      const bMatch = /^\s*(?:[-*+]|\d+[.)、])\s+(.*)$/.exec(lines[j]);
      if (!bMatch) continue;
      const cleaned = bMatch[1].trim().replace(/^\*\*|\*\*$/g, '').trim();
      if (!cleaned || BRIEF_PLACEHOLDER_ITEM_RE.test(cleaned)) continue;
      items.push(cleaned);
    }
  }
  return items;
}

export function parseBriefScopeContract(briefContent, options = {}) {
  const stripped = stripMarkdownFences(briefContent, options);
  const targetScenarios = extractSectionBulletItems(stripped, BRIEF_TARGET_HEADING_RE);
  const excludedScenarios = extractSectionBulletItems(stripped, BRIEF_EXCLUDED_HEADING_RE);
  const ignoredCategories = [];
  const joinedExcluded = excludedScenarios.join('\n');
  for (const rule of IGNORED_CATEGORY_RULES) {
    if (joinedExcluded && rule.re.test(joinedExcluded)) {
      ignoredCategories.push(rule.id);
    }
  }
  return {
    targetScenarios,
    excludedScenarios,
    hasExplicitExclusions: excludedScenarios.length > 0,
    ignoredCategories,
  };
}
