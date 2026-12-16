#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';

const PROJECT_ROOT = process.cwd();
const SPECS_DIR = path.join(PROJECT_ROOT, 'specs');
const DEV_COACH_DIR = path.join(PROJECT_ROOT, '.dev-coach');
const CHECKPOINT_SCRIPT = path.join(DEV_COACH_DIR, 'scripts', 'checkpoint.mjs');
const STATUS_LINE_RE = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:状态|status)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
const APPROVED_VALUE_RE = /^(?:\*\*)?(?:已确认|approved)(?:\*\*)?$/i;
const BRIEF_PROTO_MODE_LINE_RE = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:原型需求|原型形态|变更类型|prototype\s*mode|prototype\s*type)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
const PROTO_CATEGORY_LINE_RE = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:项目类型|变更类型|原型需求|原型形态|project\s*category|category|prototype\s*mode|prototype\s*type)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
const SKIP_REASON_LINE_RE = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:免原型原因|跳过原型原因|skip\s*reason)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
const MILESTONE_REQ_HEADING_RE = /^#{1,6}\s+.*(?:本里程碑解决的需求|需求范围)/;
const MILESTONE_TASK_HEADING_RE = /^#{1,6}\s+.*(?:本里程碑开启的开发任务|开发任务)/;

const WORKFLOW_STAGES = [
  { id: 1, key: 'brief', label: '1: 需求讨论' },
  { id: 2, key: 'prototype', label: '2: 原型确认' },
  { id: 3, key: 'architecture', label: '3: 架构确认' },
  { id: 4, key: 'milestone', label: '4: 里程碑确认' },
  { id: 5, key: 'apply', label: '5: 推进开发' },
  { id: 6, key: 'archive', label: '6: 验收归档' },
];

function printHelp() {
  console.log('用法: node .dev-coach/scripts/board.mjs [--port <端口号>] [--help]');
  console.log('启动仅监听 127.0.0.1 的本地可视化开发进度与时光机看板（默认端口 4173）。');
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

function parseArgs(rawArgv) {
  const argv = expandEqualsArgs(rawArgv);
  let port = 4173;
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
      i += 1;
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return { port };
}

function safeRead(filePath) {
  try {
    if (!fs.existsSync(filePath)) return '';
    if (!fs.statSync(filePath).isFile()) return '';
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function stripMarkdownFences(content) {
  const lines = String(content || '').split(/\r?\n/);
  const out = [];
  let activeFence = null;
  for (const line of lines) {
    if (!activeFence) {
      const openMatch = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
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
      const closeMatch = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (closeMatch && closeMatch[1][0] === activeFence.char && closeMatch[1].length >= activeFence.len) {
        activeFence = null;
      }
      out.push('');
    }
  }
  return out.join('\n');
}

function isApprovedContent(content) {
  const stripped = stripMarkdownFences(content);
  const statuses = [];
  for (const line of stripped.split(/\r?\n/)) {
    const match = STATUS_LINE_RE.exec(line);
    if (!match) continue;
    statuses.push(APPROVED_VALUE_RE.test(match[1].trim()));
  }
  return statuses.length > 0 && statuses.every(Boolean);
}

function hasConflictingStatus(content) {
  const stripped = stripMarkdownFences(content);
  let approvedCount = 0;
  let unapprovedCount = 0;
  for (const line of stripped.split(/\r?\n/)) {
    const match = STATUS_LINE_RE.exec(line);
    if (!match) continue;
    if (APPROVED_VALUE_RE.test(match[1].trim())) approvedCount += 1;
    else unapprovedCount += 1;
  }
  return approvedCount > 0 && unapprovedCount > 0;
}

function hasNonEmptyMarkdownSection(content, headingRe) {
  const stripped = stripMarkdownFences(content);
  const lines = stripped.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(#{1,6})\s+/.exec(lines[i]);
    if (!m || !headingRe.test(lines[i])) continue;
    const level = m[1].length;
    for (let j = i + 1; j < lines.length; j += 1) {
      const sub = /^(#{1,6})\s+/.exec(lines[j]);
      if (sub) {
        if (sub[1].length <= level) break;
        continue;
      }
      if (lines[j].trim().length > 0) {
        return true;
      }
    }
  }
  return false;
}

function readJsonSafe(filePath) {
  try {
    const raw = safeRead(filePath);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readState() {
  return readJsonSafe(path.join(DEV_COACH_DIR, 'state.json')) || {};
}

function readConfig(state) {
  const raw = readJsonSafe(path.join(DEV_COACH_DIR, 'config.json'));
  const pollMs = raw && Number.isInteger(raw.boardAutoPollMs) && raw.boardAutoPollMs > 0
    ? raw.boardAutoPollMs
    : 2000;
  const rawMode = (raw && raw.mode) || state.mode || state.hostingMode || 'managed';
  const mode = rawMode === 'managed' || rawMode === 'stealth' ? rawMode : 'managed';
  const rawType = (raw && raw.projectType) || state.projectType || 'new';
  const projectType = rawType === 'new' || rawType === 'existing' ? rawType : 'new';
  const rawCat = (raw && raw.projectCategory) || 'non-ui';
  const projectCategory = rawCat === 'ui' || rawCat === 'non-ui' ? rawCat : 'non-ui';
  const rawSync = (raw && raw.progressSync) || 'wave';
  const progressSync = rawSync === 'wave' || rawSync === 'manual' || rawSync === 'off' ? rawSync : 'wave';
  return {
    version: 1,
    initialized: Boolean(raw && raw.initialized),
    mode,
    projectName: (raw && typeof raw.projectName === 'string' && raw.projectName.trim()) || state.projectName || path.basename(PROJECT_ROOT),
    projectType,
    projectCategory,
    managerEnabled: raw && typeof raw.managerEnabled === 'boolean' ? raw.managerEnabled : true,
    progressSync,
    boardAutoPollMs: pollMs,
    codexNesting: (raw && raw.codexNesting) || null,
    updatedAt: (raw && raw.updatedAt) || null,
  };
}

function readMilestoneProgress() {
  const raw = readJsonSafe(path.join(DEV_COACH_DIR, 'milestone-progress.json'));
  if (!raw || Array.isArray(raw)) {
    return null;
  }
  const tasks = Array.isArray(raw.tasks) ? raw.tasks : [];
  const doneCount = tasks.filter((t) => t && t.status === 'done').length;
  const computedPct = tasks.length > 0 ? Math.round((doneCount / tasks.length) * 100) : 0;
  const rawPct = Number.isFinite(raw.completionPercent) ? raw.completionPercent : computedPct;
  const completionPercent = Math.max(0, Math.min(100, Math.round(rawPct)));
  const totalWaves = Number.isInteger(raw.totalWaves) && raw.totalWaves >= 1 ? raw.totalWaves : 1;
  const rawWave = Number.isInteger(raw.currentWave) && raw.currentWave >= 1 ? raw.currentWave : 1;
  const currentWave = Math.min(rawWave, totalWaves);
  return {
    version: raw.version || 1,
    slug: raw.slug || '',
    milestoneId: raw.milestoneId || '',
    milestoneTitle: raw.milestoneTitle || '',
    executionMode: raw.executionMode || 'manager-nested',
    fallbackReason: raw.fallbackReason || '',
    status: raw.status || 'planned',
    completionPercent,
    currentWave,
    totalWaves,
    tasks,
    subagents: Array.isArray(raw.subagents) ? raw.subagents : [],
    checkpoints: Array.isArray(raw.checkpoints) ? raw.checkpoints : [],
    alerts: Array.isArray(raw.alerts) ? raw.alerts : [],
    updatedAt: raw.updatedAt || null,
  };
}

function readSpecsList(subdir) {
  const dir = path.join(SPECS_DIR, subdir);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
}

function countTasks(planContent) {
  let done = 0;
  let pending = 0;
  const stripped = stripMarkdownFences(planContent);
  for (const line of stripped.split(/\r?\n/)) {
    if (/^\s*-\s*\[[xX]\]\s+/.test(line)) done += 1;
    else if (/^\s*-\s*\[\s\]\s+/.test(line)) pending += 1;
  }
  return { done, pending, total: done + pending };
}

function normalizePrototypeMode(raw) {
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

function parseModeLines(content, lineRe) {
  const stripped = stripMarkdownFences(content);
  const matches = [];
  for (const line of stripped.split(/\r?\n/)) {
    const match = lineRe.exec(line);
    if (!match) continue;
    const raw = match[1].trim().replace(/^\*\*|\*\*$/g, '').trim();
    matches.push({ raw, mode: normalizePrototypeMode(raw) });
  }
  if (matches.length === 0) {
    return { raw: '', mode: null, conflicting: false };
  }
  const distinctModes = new Set(matches.map((m) => m.mode));
  if (distinctModes.size > 1) {
    return { raw: matches.map((m) => m.raw).join(' / '), mode: 'conflict', conflicting: true };
  }
  return { raw: matches[0].raw, mode: matches[0].mode, conflicting: false };
}

function parseSkipReason(content) {
  const stripped = stripMarkdownFences(content);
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
      if (paren && paren[1].trim()) return paren[1].trim();
    }
  }
  return '';
}

function getStatusSnapshot() {
  const state = readState();
  const config = readConfig(state);
  const milestoneProgress = readMilestoneProgress();
  const projectMd = safeRead(path.join(SPECS_DIR, 'project.md'));

  const active = readSpecsList('active')
    .filter((d) => d.isDirectory())
    .map((d) => {
      const base = path.join(SPECS_DIR, 'active', d.name);
      const brief = safeRead(path.join(base, 'brief.md'));
      const protoMdPath = path.join(base, 'prototype.md');
      const protoMdNotFile = fs.existsSync(protoMdPath) && !fs.statSync(protoMdPath).isFile();
      const prototype = safeRead(protoMdPath);
      const protoHtmlPath = path.join(base, 'prototype.html');
      const protoHtmlExists = fs.existsSync(protoHtmlPath);
      const prototypeHtml = safeRead(protoHtmlPath);
      const architecture = safeRead(path.join(base, 'architecture.md'));
      const milestone = safeRead(path.join(base, 'milestone.md'));
      const plan = safeRead(path.join(base, 'plan.md'));
      const changes = safeRead(path.join(base, 'changes.md'));

      const briefProto = brief.trim() ? parseModeLines(brief, BRIEF_PROTO_MODE_LINE_RE) : { raw: '', mode: null, conflicting: false };
      const protoCat = prototype.trim() ? parseModeLines(prototype, PROTO_CATEGORY_LINE_RE) : { raw: '', mode: null, conflicting: false };
      const briefSkipsPrototype = briefProto.mode === 'none';
      const protoDeclaresSkip = protoCat.mode === 'none';
      const prototypeSkipped = briefSkipsPrototype || protoDeclaresSkip;
      const prototypeMode = briefSkipsPrototype
        ? 'none'
        : protoCat.mode === 'ui' || protoCat.mode === 'non-ui' || protoCat.mode === 'none'
          ? protoCat.mode
          : briefProto.mode === 'ui' || briefProto.mode === 'non-ui'
            ? briefProto.mode
            : null;
      const prototypeSkipReason = parseSkipReason(brief) || parseSkipReason(prototype);
      const projectCategory = protoCat.mode === 'ui' || protoCat.mode === 'non-ui' ? protoCat.mode : null;

      const briefApproved =
        Boolean(brief.trim()) &&
        isApprovedContent(brief) &&
        !briefProto.conflicting &&
        briefProto.mode !== 'invalid';
      const protoApproved = briefSkipsPrototype
        ? briefApproved &&
          !protoHtmlExists &&
          !protoMdNotFile &&
          !(prototype.trim() && (protoCat.conflicting || protoCat.mode === 'ui' || hasConflictingStatus(prototype)))
        : briefApproved &&
          Boolean(prototype.trim()) &&
          isApprovedContent(prototype) &&
          ((protoCat.mode === 'ui' && Boolean(prototypeHtml.trim())) ||
            ((protoCat.mode === 'non-ui' || protoCat.mode === 'none') && !protoHtmlExists));
      const archApproved = protoApproved && Boolean(architecture.trim()) && isApprovedContent(architecture);
      const milestoneApproved =
        archApproved &&
        Boolean(milestone.trim()) &&
        hasNonEmptyMarkdownSection(milestone, MILESTONE_REQ_HEADING_RE) &&
        hasNonEmptyMarkdownSection(milestone, MILESTONE_TASK_HEADING_RE) &&
        isApprovedContent(milestone);
      const tasks = countTasks(plan);
      const applyReady = milestoneApproved && tasks.total > 0 && Boolean(changes.trim());

      return {
        slug: d.name,
        approved: briefApproved,
        projectCategory,
        prototypeMode,
        prototypeSkipped,
        prototypeSkipReason,
        gates: {
          brief: briefApproved,
          prototype: protoApproved,
          architecture: archApproved,
          milestone: milestoneApproved,
          apply: applyReady,
        },
        tasks,
        brief,
        prototype,
        prototypeHtml,
        architecture,
        milestone,
        plan,
        changes,
      };
    });

  const current = readSpecsList('current')
    .filter((d) => d.isFile() && d.name.toLowerCase() !== 'readme.md')
    .map((d) => ({
      name: d.name,
      content: safeRead(path.join(SPECS_DIR, 'current', d.name)),
    }));

  const archive = readSpecsList('archive')
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .reverse();

  let checkpoints = [];
  try {
    const rawCp = safeRead(path.join(DEV_COACH_DIR, 'checkpoints.json'));
    if (rawCp) {
      const parsed = JSON.parse(rawCp);
      if (Array.isArray(parsed)) {
        let filtered = parsed;
        try {
          const tagsOut = execFileSync('git', ['tag', '-l', 'devcoach-cp-*'], {
            cwd: PROJECT_ROOT,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          const tagSet = new Set(
            tagsOut
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean)
          );
          filtered = parsed.filter((item) => Boolean(item && item.tag) && tagSet.has(item.tag));
        } catch {
          // Non-git workspace or git unavailable: keep parsed entries as fallback
        }
        checkpoints = filtered.slice().reverse();
      }
    }
  } catch {
    checkpoints = [];
  }

  const primaryActive =
    active.length > 0
      ? active.find((f) => milestoneProgress && milestoneProgress.slug && f.slug === milestoneProgress.slug) || active[0]
      : null;

  let stage = 1;
  if (primaryActive) {
    if (!primaryActive.gates.brief) stage = 1;
    else if (!primaryActive.gates.prototype) stage = 2;
    else if (!primaryActive.gates.architecture) stage = 3;
    else if (!primaryActive.gates.milestone) stage = 4;
    else if (
      (milestoneProgress && milestoneProgress.slug === primaryActive.slug && milestoneProgress.status === 'completed') ||
      (primaryActive.tasks.total > 0 && primaryActive.tasks.done >= primaryActive.tasks.total)
    ) {
      stage = 6;
    } else {
      stage = 5;
    }
  } else if (
    (milestoneProgress && milestoneProgress.status === 'completed') ||
    current.length > 0 ||
    archive.length > 0
  ) {
    stage = 6;
  } else if (
    milestoneProgress &&
    (milestoneProgress.status === 'in_progress' || milestoneProgress.status === 'blocked')
  ) {
    stage = 5;
  }

  const stageObj = WORKFLOW_STAGES.find((s) => s.id === stage) || WORKFLOW_STAGES[0];
  const activeChange = primaryActive;
  const gates = activeChange
    ? activeChange.gates
    : { brief: false, prototype: false, architecture: false, milestone: false, apply: false };

  const milestones = [];
  const milestonesDir = path.join(PROJECT_ROOT, '.dev-coach', 'milestones');
  if (fs.existsSync(milestonesDir)) {
    try {
      for (const entry of fs.readdirSync(milestonesDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(milestonesDir, entry.name), 'utf8'));
          if (parsed && typeof parsed === 'object' && parsed.slug) {
            milestones.push({
              slug: parsed.slug,
              milestoneId: parsed.milestoneId || '',
              milestoneTitle: parsed.milestoneTitle || '',
              status: parsed.status || 'planned',
              completionPercent: Number.isFinite(parsed.completionPercent) ? parsed.completionPercent : 0,
              isCurrent: Boolean(milestoneProgress && milestoneProgress.slug === parsed.slug),
            });
          }
        } catch {
          // ignore invalid milestone json
        }
      }
      milestones.sort((a, b) => a.slug.localeCompare(b.slug));
    } catch {
      // ignore
    }
  }

  return {
    projectName: config.projectName,
    projectType: config.projectType,
    stage,
    stageLabel: stageObj.label,
    stages: WORKFLOW_STAGES,
    gates,
    activeChange,
    projectMd,
    active,
    current,
    archive,
    checkpoints,
    milestoneProgress,
    milestones,
    config,
  };
}

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function extractCommandError(err) {
  const stderrText = err && err.stderr ? String(err.stderr).trim().replace(/^❌\s*/, '') : '';
  const stdoutText = err && err.stdout ? String(err.stdout).trim().replace(/^❌\s*/, '') : '';
  return stderrText || stdoutText || (err && err.message) || '操作失败';
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    let settled = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > 16 * 1024) {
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
  };
  if (statusCode === 413) {
    headers.Connection = 'close';
  }
  res.writeHead(statusCode, headers);
  res.end(JSON.stringify(payload));
}

const DASHBOARD_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Dev Coach 科学开发面板</title>
  <style>
    :root {
      --bg: #f5f7fb;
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
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.55;
    }
    header {
      background: var(--card);
      border-bottom: 1px solid var(--line);
      padding: 16px 24px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
    }
    .brand { font-size: 18px; font-weight: 700; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .header-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .pill {
      font-size: 12px;
      padding: 2px 10px;
      border-radius: 999px;
      background: var(--primary-soft);
      color: var(--primary);
      font-weight: 600;
    }
    .pill.muted-pill {
      background: #f1f5f9;
      color: var(--muted);
    }
    main { max-width: 1180px; margin: 20px auto; padding: 0 16px 40px; display: grid; gap: 18px; }
    .card {
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 18px 20px;
      box-shadow: 0 1px 2px rgba(16, 24, 40, 0.04);
    }
    h2 { margin: 0 0 12px; font-size: 16px; }
    h3 { margin: 14px 0 8px; font-size: 14px; color: var(--text); }
    .steps { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; }
    .step {
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 10px 10px;
      font-size: 12px;
      color: var(--muted);
      background: #fafcff;
    }
    .step.active {
      border-color: var(--primary);
      background: var(--primary-soft);
      color: var(--primary);
      font-weight: 600;
    }
    .step.done {
      border-color: #86efac;
      background: var(--ok-soft);
      color: var(--ok);
    }
    .grid-2 { display: grid; grid-template-columns: 1.4fr 1fr; gap: 18px; align-items: start; }
    @media (max-width: 960px) { .grid-2, .steps { grid-template-columns: 1fr; } }
    .feature-box { border: 1px solid var(--line); border-radius: 10px; padding: 14px; margin-bottom: 12px; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .gate-row { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
    .badge { font-size: 12px; padding: 2px 8px; border-radius: 999px; font-weight: 600; }
    .badge.ok { background: var(--ok-soft); color: var(--ok); }
    .badge.warn { background: var(--warn-soft); color: var(--warn); }
    .badge.danger { background: var(--danger-soft); color: var(--danger); }
    .badge.info { background: var(--primary-soft); color: var(--primary); }
    .badge.idle { background: #f1f5f9; color: var(--muted); }
    .bar { height: 8px; background: #edf2f7; border-radius: 999px; overflow: hidden; margin: 10px 0; }
    .bar > div { height: 100%; background: var(--primary); transition: width 0.2s; }
    .task-item, .agent-item, .alert-item {
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 8px 10px;
      margin-bottom: 6px;
      font-size: 13px;
    }
    .alert-item.breaker { border-color: #fca5a5; background: var(--danger-soft); color: var(--danger); }
    .alert-item.warn { border-color: #fcd34d; background: var(--warn-soft); color: var(--warn); }
    details { margin-top: 8px; }
    summary { cursor: pointer; font-size: 13px; color: var(--primary); font-weight: 600; }
    pre {
      background: #f8fafc;
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 10px 12px;
      font-size: 12px;
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 260px;
      overflow: auto;
    }
    .cp-form { display: flex; gap: 8px; margin-bottom: 12px; }
    input[type="text"] {
      flex: 1;
      padding: 8px 10px;
      border: 1px solid var(--line);
      border-radius: 8px;
      font-size: 13px;
    }
    button {
      padding: 8px 12px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: var(--primary);
      color: #fff;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    button.ghost {
      background: #fff;
      color: var(--text);
      border-color: var(--line);
    }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    .cp-item {
      border-bottom: 1px solid var(--line);
      padding: 10px 0;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
    }
    .cp-item:last-child { border-bottom: none; }
    .muted { color: var(--muted); font-size: 12px; }
    .toast {
      position: fixed; right: 20px; bottom: 20px; background: #182230; color: #fff;
      padding: 10px 14px; border-radius: 8px; font-size: 13px; display: none;
    }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span>🧭 Dev Coach 科学开发面板</span>
      <span class="pill" id="projectName">加载中...</span>
      <span class="pill muted-pill" id="configSummary">读取配置中...</span>
    </div>
    <div class="header-actions">
      <span class="muted" id="pollStatus">自动轮询中 (2000ms)</span>
      <button class="ghost" id="togglePollBtn" onclick="togglePolling()">暂停自动刷新</button>
      <button class="ghost" onclick="refreshStatus()">立即刷新</button>
    </div>
  </header>

  <main>
    <section class="card">
      <div class="row">
        <h2 style="margin: 0;">当前开发节奏（6 阶段门禁）</h2>
        <span class="badge info" id="stageBadge">阶段 1</span>
      </div>
      <div class="steps" id="steps" style="margin-top: 12px;"></div>
    </section>

    <section class="card">
      <h2>🚀 里程碑执行与子分身实时进度</h2>
      <div id="milestoneBox"></div>
    </section>

    <div class="grid-2">
      <section class="card">
        <h2>正在进行的功能提案（specs/active）</h2>
        <div id="activeList"></div>

        <h2 style="margin-top: 20px;">已验收能力真相（specs/current）</h2>
        <div id="currentList"></div>
      </section>

      <section class="card">
        <h2>⏱️ 版本时光机（一键存档 / 无损回退）</h2>
        <div class="cp-form">
          <input type="text" id="cpLabel" placeholder="输入存档说明，例如：首页按钮做好了" />
          <button id="saveBtn" onclick="saveCheckpoint()">保存存档</button>
        </div>
        <div id="cpList"></div>

        <h2 style="margin-top: 20px;">📦 已归档记录（specs/archive）</h2>
        <div id="archiveList"></div>
      </section>
    </div>

    <section class="card">
      <h2>项目总览（specs/project.md）</h2>
      <pre id="projectMd"></pre>
    </section>
  </main>

  <div class="toast" id="toast"></div>

  <script>
    const DEFAULT_STAGE_LABELS = [
      '1: 需求讨论',
      '2: 原型确认',
      '3: 架构确认',
      '4: 里程碑确认',
      '5: 推进开发',
      '6: 验收归档'
    ];
    let pollTimer = null;
    let pollingEnabled = true;
    let pollIntervalMs = 2000;
    let isRefreshing = false;

    function showToast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.display = 'block';
      setTimeout(() => { el.style.display = 'none'; }, 3000);
    }

    function escapeHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function updatePollUi() {
      const btn = document.getElementById('togglePollBtn');
      const statusEl = document.getElementById('pollStatus');
      if (pollingEnabled) {
        btn.textContent = '暂停自动刷新';
        statusEl.textContent = '自动轮询中 (' + pollIntervalMs + 'ms)';
      } else {
        btn.textContent = '恢复自动刷新';
        statusEl.textContent = '已暂停自动轮询';
      }
    }

    function startPolling() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (!pollingEnabled) return;
      pollTimer = setInterval(() => {
        refreshStatus().catch(() => {});
      }, pollIntervalMs);
    }

    function togglePolling() {
      pollingEnabled = !pollingEnabled;
      updatePollUi();
      if (pollingEnabled) {
        startPolling();
        refreshStatus().catch(() => {});
      } else if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    function statusBadge(status) {
      if (status === 'done' || status === 'completed') return '<span class="badge ok">' + escapeHtml(status) + '</span>';
      if (status === 'in_progress' || status === 'running') return '<span class="badge info">' + escapeHtml(status) + '</span>';
      if (status === 'blocked' || status === 'failed') return '<span class="badge danger">' + escapeHtml(status) + '</span>';
      return '<span class="badge idle">' + escapeHtml(status || 'pending') + '</span>';
    }

    function renderMilestone(mp) {
      const box = document.getElementById('milestoneBox');
      if (!mp) {
        box.innerHTML = '<p class="muted">尚无进行中的里程碑调度记录（确认里程碑方案并交给 coach-manager 开工后将在此实时刷新）。</p>';
        return;
      }
      const modeLabel = mp.executionMode === 'flat-fallback' ? '扁平编排降级 (flat-fallback)' : '管理分身嵌套 (manager-nested)';
      const rawPct = Number.isFinite(mp.completionPercent) ? mp.completionPercent : 0;
      const pct = Math.max(0, Math.min(100, Math.round(rawPct)));
      let html =
        '<div class="row">' +
        '<div><strong>[' + escapeHtml(mp.milestoneId) + '] ' + escapeHtml(mp.milestoneTitle) + '</strong> <span class="muted">(' + escapeHtml(mp.slug) + ')</span></div>' +
        '<div class="gate-row">' +
        statusBadge(mp.status) +
        '<span class="badge info">' + escapeHtml(modeLabel) + '</span>' +
        '<span class="badge idle">波次 ' + escapeHtml(String(mp.currentWave)) + ' / ' + escapeHtml(String(mp.totalWaves)) + '</span>' +
        '</div>' +
        '</div>' +
        '<div class="muted" style="margin-top:6px;">里程碑完成度：' + pct + '%' +
        (mp.fallbackReason ? ' · 降级原因：' + escapeHtml(mp.fallbackReason) : '') +
        '</div>' +
        '<div class="bar"><div style="width:' + pct + '%"></div></div>';

      if (Array.isArray(mp.tasks) && mp.tasks.length > 0) {
        html += '<h3>开发任务清单</h3>';
        html += mp.tasks.map((t) =>
          '<div class="task-item">' +
          '<div class="row"><span><strong>' + escapeHtml(t.id) + '</strong> · ' + escapeHtml(t.title) + '</span>' +
          '<span><span class="badge idle">波次 ' + escapeHtml(String(t.wave || 1)) + '</span> ' + statusBadge(t.status) + '</span></div>' +
          (t.owner || t.notes ? '<div class="muted" style="margin-top:4px;">' +
            (t.owner ? '负责人: ' + escapeHtml(t.owner) + ' ' : '') +
            (t.notes ? '· ' + escapeHtml(t.notes) : '') + '</div>' : '') +
          '</div>'
        ).join('');
      }

      if (Array.isArray(mp.subagents) && mp.subagents.length > 0) {
        html += '<h3>子分身状态</h3>';
        html += mp.subagents.map((a) =>
          '<div class="agent-item row"><span><strong>' + escapeHtml(a.id) + '</strong> (' + escapeHtml(a.role) + ')' +
          (a.taskId ? ' -> ' + escapeHtml(a.taskId) : '') + '</span>' + statusBadge(a.status) + '</div>'
        ).join('');
      }

      if (Array.isArray(mp.alerts) && mp.alerts.length > 0) {
        html += '<h3>告警与熔断</h3>';
        html += mp.alerts.slice(-5).reverse().map((al) => {
          const cls = al.level === 'breaker' ? 'alert-item breaker' : al.level === 'warn' ? 'alert-item warn' : 'alert-item';
          return '<div class="' + cls + '"><strong>[' + escapeHtml(al.level) + ']</strong> ' + escapeHtml(al.message) + '</div>';
        }).join('');
      }

      box.innerHTML = html;
    }

    async function refreshStatus() {
      if (isRefreshing) return;
      isRefreshing = true;
      try {
        const res = await fetch('/api/status');
        const data = await res.json();

        document.getElementById('projectName').textContent =
          data.projectName + (data.projectType === 'existing' ? ' · 存量接管' : ' · 新项目');

        const cfg = data.config || {};
        const nextPollMs = cfg.boardAutoPollMs && Number(cfg.boardAutoPollMs) > 0 ? Number(cfg.boardAutoPollMs) : 2000;
        if (nextPollMs !== pollIntervalMs) {
          pollIntervalMs = nextPollMs;
          updatePollUi();
          if (pollingEnabled) startPolling();
        }
        document.getElementById('configSummary').textContent =
          (cfg.initialized ? '已配置' : '待 /dc-init 初始化') +
          ' · ' + (cfg.mode || 'managed') +
          ' · ' + (cfg.projectCategory === 'ui' ? '界面类' : '非界面类') +
          ' · 管理分身:' + (cfg.managerEnabled === false ? '关' : '开');

        const stageList = Array.isArray(data.stages) && data.stages.length === 6
          ? data.stages.map((s) => s.label)
          : DEFAULT_STAGE_LABELS;
        document.getElementById('stageBadge').textContent = data.stageLabel || ('阶段 ' + data.stage);

        const stepsEl = document.getElementById('steps');
        stepsEl.innerHTML = stageList.map((label, idx) => {
          const num = idx + 1;
          const cls = num < data.stage ? 'step done' : num === data.stage ? 'step active' : 'step';
          return '<div class="' + cls + '">' + escapeHtml(label) + '</div>';
        }).join('');

        renderMilestone(data.milestoneProgress);

        const activeEl = document.getElementById('activeList');
        if (!data.active.length) {
          activeEl.innerHTML = '<p class="muted">暂无进行中的提案，可在 Cursor 或 Codex 中直接用大白话提出新想法（新项目先输入 /dc-init 或 $dc-init 完成环境初始化）。</p>';
        } else {
          activeEl.innerHTML = data.active.map((f) => {
            const pct = f.tasks.total ? Math.round((f.tasks.done / f.tasks.total) * 100) : 0;
            const g = f.gates || {};
            const gateBadge = (ok, label) =>
              '<span class="badge ' + (ok ? 'ok' : 'warn') + '">' + escapeHtml(label) + (ok ? ' ✓' : ' 待确认') + '</span>';
            const modeKey = f.prototypeMode || f.projectCategory;
            const modeLabel = modeKey === 'ui' ? '界面原型' : modeKey === 'non-ui' ? '文字原型' : modeKey === 'none' ? '免原型' : '';
            const catBadge = modeLabel ? '<span class="badge info">' + escapeHtml(modeLabel) + '</span>' : '';
            const protoGateBadge = (f.prototypeSkipped && g.prototype)
              ? '<span class="badge ok">原型 免原型 ✓</span>'
              : gateBadge(g.prototype, '原型');
            const protoDetails = f.prototype
              ? '<details><summary>查看原型说明 (prototype.md)</summary><pre>' + escapeHtml(f.prototype) + '</pre></details>'
              : (f.prototypeSkipped
                ? '<div class="muted" style="margin-top:6px;">原型阶段已跳过' + (f.prototypeSkipReason ? '：' + escapeHtml(f.prototypeSkipReason) : '（纯数据/底层变更）') + '</div>'
                : '<details><summary>查看原型说明 (prototype.md)</summary><pre></pre></details>');
            return '<div class="feature-box">' +
              '<div class="row"><strong>' + escapeHtml(f.slug) + '</strong>' + catBadge + '</div>' +
              '<div class="gate-row">' +
                gateBadge(g.brief, '需求') +
                protoGateBadge +
                gateBadge(g.architecture, '架构') +
                gateBadge(g.milestone, '里程碑') +
                gateBadge(g.apply, '可开发') +
              '</div>' +
              '<div class="muted" style="margin-top:6px;">切片完成度：' + f.tasks.done + ' / ' + f.tasks.total + ' (' + pct + '%)</div>' +
              '<div class="bar"><div style="width:' + pct + '%"></div></div>' +
              '<details><summary>查看需求简报 (brief.md)</summary><pre>' + escapeHtml(f.brief) + '</pre></details>' +
              protoDetails +
              (f.prototypeHtml ? '<details><summary>查看页面原型源码 (prototype.html)</summary><pre>' + escapeHtml(f.prototypeHtml) + '</pre></details>' : '') +
              '<details><summary>查看架构方案 (architecture.md)</summary><pre>' + escapeHtml(f.architecture) + '</pre></details>' +
              '<details><summary>查看里程碑方案 (milestone.md)</summary><pre>' + escapeHtml(f.milestone) + '</pre></details>' +
              '<details><summary>查看切片计划 (plan.md)</summary><pre>' + escapeHtml(f.plan) + '</pre></details>' +
              '<details><summary>查看行为变化 (changes.md)</summary><pre>' + escapeHtml(f.changes) + '</pre></details>' +
              '</div>';
          }).join('');
        }

        const currentEl = document.getElementById('currentList');
        if (!data.current.length) {
          currentEl.innerHTML = '<p class="muted">尚无已合并的能力文档，完成第一个里程碑验收归档后会显示在这里。</p>';
        } else {
          currentEl.innerHTML = data.current.map((c) =>
            '<details><summary>' + escapeHtml(c.name) + '</summary><pre>' + escapeHtml(c.content) + '</pre></details>'
          ).join('');
        }

        const cpEl = document.getElementById('cpList');
        if (!data.checkpoints.length) {
          cpEl.innerHTML = '<p class="muted">暂无存档记录，完成第一个切片后会自动生成。</p>';
        } else {
          cpEl.innerHTML = data.checkpoints.map((cp) => {
            const timeText = cp.createdAt ? cp.createdAt.replace('T', ' ').slice(0, 19) : '';
            return '<div class="cp-item">' +
              '<div><div><strong>' + escapeHtml(cp.label) + '</strong></div>' +
              '<div class="muted">' + escapeHtml(cp.id) + ' · ' + escapeHtml(timeText) + '</div></div>' +
              '<button class="ghost" data-cp-id="' + escapeHtml(cp.id) + '" onclick="restoreCheckpoint(this.getAttribute(\\'data-cp-id\\'))">回到此版本</button>' +
              '</div>';
          }).join('');
        }

        const archiveEl = document.getElementById('archiveList');
        archiveEl.innerHTML = data.archive.length
          ? data.archive.map((a) => '<div class="muted">• ' + escapeHtml(a) + '</div>').join('')
          : '<p class="muted">暂无归档记录。</p>';

        document.getElementById('projectMd').textContent = data.projectMd || '（尚未填写）';
      } finally {
        isRefreshing = false;
      }
    }

    async function saveCheckpoint() {
      const input = document.getElementById('cpLabel');
      const label = input.value.trim() || '手动保存当前进度';
      const btn = document.getElementById('saveBtn');
      btn.disabled = true;
      try {
        const res = await fetch('/api/checkpoint/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '保存失败');
        input.value = '';
        showToast('已保存检查点：' + label);
        await refreshStatus();
      } catch (err) {
        showToast('保存失败：' + err.message);
      } finally {
        btn.disabled = false;
      }
    }

    async function restoreCheckpoint(id) {
      if (!confirm('确定回到版本 ' + id + ' 吗？系统会先自动备份当前状态，不会丢失历史记录。')) return;
      try {
        const res = await fetch('/api/checkpoint/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '回退失败');
        showToast('已安全回到版本 ' + id);
        await refreshStatus();
      } catch (err) {
        showToast('回退失败：' + err.message);
      }
    }

    updatePollUi();
    refreshStatus().catch(() => {});
    startPolling();
  </script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  try {
    const urlPath = (req.url || '/').split('?')[0];

    if (req.method === 'GET' && urlPath === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(DASHBOARD_HTML);
      return;
    }

    if (req.method === 'GET' && urlPath === '/api/status') {
      sendJson(res, 200, getStatusSnapshot());
      return;
    }

    if (req.method === 'POST' && urlPath === '/api/checkpoint/save') {
      try {
        const body = await readJsonBody(req);
        const label = typeof body.label === 'string' ? body.label.trim().slice(0, 120) : '';
        if (!label) {
          sendJson(res, 400, { error: '请填写存档说明' });
          return;
        }
        execFileSync(process.execPath, [CHECKPOINT_SCRIPT, 'save', '--', label], {
          cwd: PROJECT_ROOT,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        sendJson(res, 200, { ok: true, status: getStatusSnapshot() });
      } catch (err) {
        if (err && err.statusCode) {
          sendJson(res, err.statusCode, { error: err.message });
          return;
        }
        sendJson(res, 500, { error: extractCommandError(err) });
      }
      return;
    }

    if (req.method === 'POST' && urlPath === '/api/checkpoint/restore') {
      try {
        const body = await readJsonBody(req);
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!/^devcoach-cp-\d+$/.test(id)) {
          sendJson(res, 400, { error: '非法的检查点编号' });
          return;
        }
        execFileSync(process.execPath, [CHECKPOINT_SCRIPT, 'restore', id], {
          cwd: PROJECT_ROOT,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        sendJson(res, 200, { ok: true, status: getStatusSnapshot() });
      } catch (err) {
        if (err && err.statusCode) {
          sendJson(res, err.statusCode, { error: err.message });
          return;
        }
        const detail = extractCommandError(err);
        if (detail.includes('找不到检查点') || detail.includes('还没有任何历史提交')) {
          sendJson(res, 404, { error: detail });
          return;
        }
        sendJson(res, 500, { error: detail });
      }
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 500, { error: (err && err.message) || 'Internal server error' });
    }
  }
});

function startListening(port, attemptsLeft) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && attemptsLeft > 0 && port < 65535) {
      startListening(port + 1, attemptsLeft - 1);
      return;
    }
    console.error(`❌ 面板启动失败：${err.message}`);
    process.exit(1);
  });

  server.listen(port, '127.0.0.1');
}

try {
  const { port } = parseArgs(process.argv.slice(2));
  server.once('listening', () => {
    const addr = server.address();
    const boundPort = addr && typeof addr === 'object' ? addr.port : port;
    console.log(`🧭 Dev Coach 可视化面板已启动：http://127.0.0.1:${boundPort}`);
    console.log('按 Ctrl+C 可关闭面板。');
  });
  startListening(port, 20);
} catch (err) {
  console.error(`❌ ${err.message}`);
  process.exit(1);
}
