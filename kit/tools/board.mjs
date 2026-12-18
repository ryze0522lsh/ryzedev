#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  readJsonSafe,
  expandEqualsArgs,
  isValidSlug,
  isSubDir,
  normalizeRel,
} from './lib/fs-git.mjs';
import {
  STATUS_LINE_RE,
  APPROVED_VALUE_RE,
  BRIEF_PROTO_MODE_LINE_RE,
  PROTO_CATEGORY_LINE_RE,
  SKIP_REASON_LINE_RE,
  MILESTONE_REQ_HEADING_RE,
  MILESTONE_TASK_HEADING_RE,
  LANE_LINE_RE,
  stripMarkdownFences,
  analyzeStatusLines,
  hasNonEmptyMarkdownSection as hasNonEmptyMarkdownSectionBase,
  normalizeLane,
  parseLaneLines,
  normalizePrototypeMode,
  parseModeLines,
  parseSkipReason,
  countPlanTasks as countTasks,
} from './lib/spec.mjs';
import { checkDocSync, inspectHotspots } from './doc-sync.mjs';
import { listArchives } from './legacy-archive.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROJECT_ROOT = process.cwd();
const SPECS_DIR = path.join(PROJECT_ROOT, 'specs');
const QA_DIR = path.join(PROJECT_ROOT, 'qa');
const DEV_COACH_DIR = path.join(PROJECT_ROOT, '.dev-coach');
const MAX_PANEL_TEXT_BYTES = 128 * 1024;
const MAX_PREVIEW_HTML_BYTES = 2 * 1024 * 1024;
const STRICT_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,120}$/i;
const ARCHIVE_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;

function resolveToolScript(name) {
  const deployed = path.join(DEV_COACH_DIR, 'scripts', name);
  if (fs.existsSync(deployed)) return deployed;
  return path.join(__dirname, name);
}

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
  console.log('启动仅监听 127.0.0.1 的本地可视化开发控制台（默认端口 4173）：');
  console.log('  - 6 阶段门禁与里程碑/子分身实时进度、沙盒原型内嵌预览、一键切换活跃里程碑');
  console.log('  - 权威文档与项目记忆（specs/current、glossary.md、adr.md、backlog.md）浏览');
  console.log('  - 交付测试报告（qa/reports）、验证剧本（qa/verify-*.md）与按需健康体检（爆炸半径/文档漂移/热点巡检）');
  console.log('  - 版本时光机一键存档/回退，以及 .dev-coach/legacy-archive/ 旧资料归档一键无损还原');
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

function safeReadLimited(filePath, maxBytes = MAX_PANEL_TEXT_BYTES) {
  let fd = null;
  try {
    const lst = fs.lstatSync(filePath);
    if (lst.isSymbolicLink() || !lst.isFile()) return '';
    if (lst.size <= maxBytes) {
      return fs.readFileSync(filePath, 'utf8');
    }
    const buf = Buffer.alloc(maxBytes);
    fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return `${buf.subarray(0, bytesRead).toString('utf8')}\n...（内容超过 ${Math.round(maxBytes / 1024)}KB 已截断）`;
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function readQaReports() {
  const reportsDir = path.join(QA_DIR, 'reports');
  if (!fs.existsSync(reportsDir)) return [];
  let dirLst;
  try {
    dirLst = fs.lstatSync(reportsDir);
  } catch {
    return [];
  }
  if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) return [];

  const reports = [];
  let entries = [];
  try {
    entries = fs.readdirSync(reportsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    if (!entry.name.toLowerCase().endsWith('.md')) continue;
    if (entry.name.toLowerCase() === 'readme.md') continue;
    const full = path.join(reportsDir, entry.name);
    let lst;
    try {
      lst = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink() || !lst.isFile()) continue;
    const kind = /-defects/i.test(entry.name)
      ? 'defects'
      : /-release-test/i.test(entry.name)
        ? 'release-test'
        : 'other';
    reports.push({
      name: entry.name,
      kind,
      sizeBytes: lst.size,
      updatedAt: lst.mtime.toISOString(),
      content: safeReadLimited(full),
    });
  }
  reports.sort((a, b) => b.name.localeCompare(a.name));
  return reports;
}

function readQaVerifyGuides() {
  if (!fs.existsSync(QA_DIR)) return [];
  let dirLst;
  try {
    dirLst = fs.lstatSync(QA_DIR);
  } catch {
    return [];
  }
  if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) return [];

  const guides = [];
  let entries = [];
  try {
    entries = fs.readdirSync(QA_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    if (!/^verify-.*\.md$/i.test(entry.name)) continue;
    const full = path.join(QA_DIR, entry.name);
    let lst;
    try {
      lst = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink() || !lst.isFile()) continue;
    guides.push({
      name: entry.name,
      content: safeReadLimited(full),
    });
  }
  guides.sort((a, b) => a.name.localeCompare(b.name));
  return guides;
}

function resolveSafePrototypeHtml(slug) {
  if (typeof slug !== 'string' || !STRICT_SLUG_RE.test(slug) || !isValidSlug(slug)) {
    throw httpError(400, '非法的功能标识 (slug)');
  }
  const activeDir = path.join(SPECS_DIR, 'active');
  if (!fs.existsSync(activeDir)) {
    throw httpError(404, '未找到对应的原型预览文件');
  }
  let activeLst;
  try {
    activeLst = fs.lstatSync(activeDir);
  } catch {
    throw httpError(404, '未找到对应的原型预览文件');
  }
  if (activeLst.isSymbolicLink() || !activeLst.isDirectory()) {
    throw httpError(400, '非法的活跃提案目录');
  }

  const slugDir = path.join(activeDir, slug);
  let slugLst;
  try {
    slugLst = fs.lstatSync(slugDir);
  } catch {
    throw httpError(404, '未找到对应的原型预览文件');
  }
  if (slugLst.isSymbolicLink() || !slugLst.isDirectory()) {
    throw httpError(400, '非法的原型目录');
  }

  const protoPath = path.join(slugDir, 'prototype.html');
  let protoLst;
  try {
    protoLst = fs.lstatSync(protoPath);
  } catch {
    throw httpError(404, '未找到对应的原型预览文件');
  }
  if (protoLst.isSymbolicLink() || !protoLst.isFile()) {
    throw httpError(400, '非法的原型文件');
  }
  if (!isSubDir(protoPath, activeDir)) {
    throw httpError(400, '原型文件路径越界');
  }
  if (protoLst.size > MAX_PREVIEW_HTML_BYTES) {
    throw httpError(413, '原型预览文件过大');
  }
  const html = fs.readFileSync(protoPath, 'utf8');
  if (!html.trim()) {
    throw httpError(404, '原型预览文件为空');
  }
  return html;
}

function isApprovedContent(content) {
  const res = analyzeStatusLines(content);
  return res.hasStatus && res.approved;
}

function hasConflictingStatus(content) {
  return analyzeStatusLines(content).conflicting;
}

function hasNonEmptyMarkdownSection(content, headingRe) {
  return hasNonEmptyMarkdownSectionBase(content, headingRe).hasBody;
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
      const protoMdExists = fs.existsSync(protoMdPath);
      const protoMdNotFile = protoMdExists && !fs.statSync(protoMdPath).isFile();
      const prototype = safeRead(protoMdPath);
      const protoHtmlPath = path.join(base, 'prototype.html');
      const protoHtmlExists = fs.existsSync(protoHtmlPath);
      const prototypeHtml = safeRead(protoHtmlPath);
      const architecture = safeRead(path.join(base, 'architecture.md'));
      const milestone = safeRead(path.join(base, 'milestone.md'));
      const plan = safeRead(path.join(base, 'plan.md'));
      const changes = safeRead(path.join(base, 'changes.md'));

      const briefLane = brief.trim() ? parseLaneLines(brief) : { raw: '', mode: null, conflicting: false };
      const lane =
        briefLane.mode && briefLane.mode !== 'invalid' && briefLane.mode !== 'conflict'
          ? briefLane.mode
          : 'l';

      const briefProto = brief.trim() ? parseModeLines(brief, BRIEF_PROTO_MODE_LINE_RE) : { raw: '', mode: null, conflicting: false };
      const protoCat = prototype.trim() ? parseModeLines(prototype, PROTO_CATEGORY_LINE_RE) : { raw: '', mode: null, conflicting: false };
      const briefSkipsPrototype = briefProto.mode === 'none';
      const protoDeclaresSkip = protoCat.mode === 'none';
      const mSkipsPrototype =
        lane === 'm' && (briefProto.mode !== 'ui' && !protoMdExists);
      const sSkipsPrototype = lane === 's';
      const prototypeSkipped = sSkipsPrototype || briefSkipsPrototype || protoDeclaresSkip || mSkipsPrototype;
      const prototypeMode =
        sSkipsPrototype || mSkipsPrototype || briefSkipsPrototype
          ? 'none'
          : protoCat.mode === 'ui' || protoCat.mode === 'non-ui' || protoCat.mode === 'none'
            ? protoCat.mode
            : briefProto.mode === 'ui' || briefProto.mode === 'non-ui'
              ? briefProto.mode
              : null;
      const prototypeSkipReason =
        parseSkipReason(brief) ||
        parseSkipReason(prototype) ||
        (sSkipsPrototype
          ? 'S 级微改动免建完整原型与架构方案'
          : mSkipsPrototype
            ? 'M 级非界面单模块变更，跳过原型阶段'
            : '');
      const projectCategory = protoCat.mode === 'ui' || protoCat.mode === 'non-ui' ? protoCat.mode : null;

      const briefApproved =
        Boolean(brief.trim()) &&
        isApprovedContent(brief) &&
        !briefProto.conflicting &&
        briefProto.mode !== 'invalid' &&
        !briefLane.conflicting &&
        briefLane.mode !== 'invalid';

      let protoApproved = false;
      let archApproved = false;
      let milestoneApproved = false;
      let tasks = countTasks(plan);
      let applyReady = false;

      if (lane === 's') {
        protoApproved = briefApproved;
        archApproved = briefApproved;
        milestoneApproved = briefApproved;
        tasks = countTasks(plan || brief);
        applyReady = briefApproved;
      } else if (lane === 'm') {
        protoApproved =
          briefSkipsPrototype || mSkipsPrototype
            ? briefApproved &&
              !protoHtmlExists &&
              !protoMdNotFile &&
              !(prototype.trim() && (protoCat.conflicting || protoCat.mode === 'ui' || hasConflictingStatus(prototype)))
            : briefApproved &&
              Boolean(prototype.trim()) &&
              isApprovedContent(prototype) &&
              ((protoCat.mode === 'ui' && Boolean(prototypeHtml.trim())) ||
                ((protoCat.mode === 'non-ui' || protoCat.mode === 'none') && !protoHtmlExists));
        archApproved = protoApproved;
        milestoneApproved = protoApproved;
        tasks = countTasks(plan || brief);
        const planHasStatusLine = stripMarkdownFences(plan)
          .split(/\r?\n/)
          .some((line) => STATUS_LINE_RE.test(line));
        const planApproved = plan.trim()
          ? !hasConflictingStatus(plan) && (planHasStatusLine ? isApprovedContent(plan) : true)
          : tasks.total > 0;
        applyReady = protoApproved && tasks.total > 0 && planApproved;
      } else {
        protoApproved = briefSkipsPrototype
          ? briefApproved &&
            !protoHtmlExists &&
            !protoMdNotFile &&
            !(prototype.trim() && (protoCat.conflicting || protoCat.mode === 'ui' || hasConflictingStatus(prototype)))
          : briefApproved &&
            Boolean(prototype.trim()) &&
            isApprovedContent(prototype) &&
            ((protoCat.mode === 'ui' && Boolean(prototypeHtml.trim())) ||
              ((protoCat.mode === 'non-ui' || protoCat.mode === 'none') && !protoHtmlExists));
        archApproved = protoApproved && Boolean(architecture.trim()) && isApprovedContent(architecture);
        milestoneApproved =
          archApproved &&
          Boolean(milestone.trim()) &&
          hasNonEmptyMarkdownSection(milestone, MILESTONE_REQ_HEADING_RE) &&
          hasNonEmptyMarkdownSection(milestone, MILESTONE_TASK_HEADING_RE) &&
          isApprovedContent(milestone);
        applyReady = milestoneApproved && tasks.total > 0 && Boolean(changes.trim());
      }

      const hasPrototypeHtml = Boolean(prototypeHtml.trim());

      return {
        slug: d.name,
        lane,
        approved: briefApproved,
        projectCategory,
        prototypeMode,
        prototypeSkipped,
        prototypeSkipReason,
        hasPrototypeHtml,
        prototypePreviewUrl: hasPrototypeHtml ? `/preview/${encodeURIComponent(d.name)}` : null,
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
    else if (!primaryActive.gates.milestone || (primaryActive.lane === 'm' && !primaryActive.gates.apply)) stage = 4;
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

  let legacyArchives = [];
  try {
    const listed = listArchives(PROJECT_ROOT);
    legacyArchives = Array.isArray(listed && listed.batches) ? listed.batches : [];
  } catch {
    legacyArchives = [];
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
    glossaryMd: safeReadLimited(path.join(SPECS_DIR, 'glossary.md')),
    adrMd: safeReadLimited(path.join(SPECS_DIR, 'adr.md')),
    backlogMd: safeReadLimited(path.join(SPECS_DIR, 'backlog.md')),
    active,
    current,
    archive,
    checkpoints,
    milestoneProgress,
    milestones,
    qaReports: readQaReports(),
    qaVerifyGuides: readQaVerifyGuides(),
    legacyArchives,
    config,
  };
}

function getHealthSnapshot() {
  const status = getStatusSnapshot();
  const primaryActive = status.activeChange;

  let docSync = {
    hasHardDrift: false,
    deadPaths: [],
    commandDrift: [],
    gitDrift: { staleModules: [] },
    warnings: [],
  };
  try {
    const rawDoc = checkDocSync(PROJECT_ROOT);
    docSync = {
      hasHardDrift: Boolean(rawDoc && rawDoc.hasHardDrift),
      deadPaths: Array.isArray(rawDoc && rawDoc.deadPaths) ? rawDoc.deadPaths : [],
      commandDrift: Array.isArray(rawDoc && rawDoc.commandDrift) ? rawDoc.commandDrift : [],
      gitDrift: (rawDoc && rawDoc.gitDrift) || { staleModules: [] },
      warnings: Array.isArray(rawDoc && rawDoc.warnings) ? rawDoc.warnings : [],
    };
  } catch (err) {
    docSync.warnings = [err && err.message ? err.message : '文档同步检查失败'];
  }

  let hotspots = {
    ok: true,
    gitAvailable: false,
    sampledCommits: 0,
    totalSourceFilesScanned: 0,
    hotspots: [],
  };
  try {
    hotspots = inspectHotspots(PROJECT_ROOT, { maxCommits: 100, limit: 8 });
  } catch (err) {
    hotspots = {
      ok: false,
      gitAvailable: false,
      sampledCommits: 0,
      totalSourceFilesScanned: 0,
      hotspots: [],
      error: err && err.message ? err.message : '热点巡检失败',
    };
  }

  let scopeCheck = null;
  if (primaryActive && primaryActive.plan && primaryActive.plan.trim()) {
    try {
      const stdout = execFileSync(
        process.execPath,
        [resolveToolScript('spec-check.mjs'), primaryActive.slug, '--check-scope', '--json'],
        {
          cwd: PROJECT_ROOT,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      const parsed = JSON.parse(stdout || '{}');
      scopeCheck = parsed.scopeCheck || null;
    } catch (err) {
      let parsedErr = null;
      if (err && err.stdout) {
        try {
          parsedErr = JSON.parse(String(err.stdout));
        } catch {
          parsedErr = null;
        }
      }
      if (parsedErr && parsedErr.scopeCheck) {
        scopeCheck = parsedErr.scopeCheck;
      } else {
        scopeCheck = {
          ok: false,
          slug: primaryActive.slug,
          lane: primaryActive.lane || 'l',
          allowlist: [],
          forbidden: [],
          checkedFiles: [],
          outOfScopeFiles: [],
          forbiddenViolations: [],
          errors: [extractJsonOrCommandError(err)],
        };
      }
    }
  }

  return {
    ok: true,
    checkedAt: new Date().toISOString(),
    docSync,
    hotspots,
    scopeCheck,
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
    .tab-nav {
      background: var(--card);
      border-bottom: 1px solid var(--line);
      padding: 0 24px;
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .tab-btn {
      background: transparent;
      color: var(--muted);
      border: none;
      border-bottom: 2px solid transparent;
      border-radius: 0;
      padding: 11px 14px;
      font-size: 13px;
      font-weight: 600;
    }
    .tab-btn:hover { color: var(--primary); }
    .tab-btn.active {
      color: var(--primary);
      border-bottom-color: var(--primary);
      background: var(--primary-soft);
    }
    .tab-panel { display: none; gap: 18px; }
    .tab-panel.active { display: grid; }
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
    .grid-equal { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; align-items: start; }
    @media (max-width: 960px) { .grid-2, .grid-equal, .steps { grid-template-columns: 1fr; } }
    .feature-box { border: 1px solid var(--line); border-radius: 10px; padding: 14px; margin-bottom: 12px; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .gate-row { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
    .milestone-switcher { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
    .ms-pill {
      padding: 5px 10px;
      font-size: 12px;
      border-radius: 999px;
      border: 1px solid var(--line);
      background: #f8fafc;
      color: var(--text);
    }
    .ms-pill.active {
      background: var(--primary-soft);
      color: var(--primary);
      border-color: var(--primary);
    }
    .preview-toolbar {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      margin-top: 10px;
    }
    .preview-link {
      font-size: 12px;
      color: var(--primary);
      text-decoration: none;
      font-weight: 600;
    }
    .preview-link:hover { text-decoration: underline; }
    .preview-frame-wrap {
      margin-top: 10px;
      border: 1px solid var(--line);
      border-radius: 10px;
      overflow: hidden;
      background: #fff;
    }
    .preview-frame {
      width: 100%;
      height: 420px;
      border: 0;
      display: block;
      background: #fff;
    }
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
    button.small { padding: 5px 10px; font-size: 12px; }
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
      padding: 10px 14px; border-radius: 8px; font-size: 13px; display: none; z-index: 99;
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

  <nav class="tab-nav" aria-label="控制台分区">
    <button class="tab-btn active" data-tab="overview">🧭 总览与原型</button>
    <button class="tab-btn" data-tab="docs">📚 文档与项目记忆</button>
    <button class="tab-btn" data-tab="health">🧪 验收报告与健康度</button>
    <button class="tab-btn" data-tab="timemachine">⏱️ 时光机与归档还原</button>
  </nav>

  <main>
    <section id="tab-overview" class="tab-panel active">
      <section class="card">
        <div class="row">
          <h2 style="margin: 0;">当前开发节奏（6 阶段门禁）</h2>
          <span class="badge info" id="stageBadge">阶段 1</span>
        </div>
        <div class="steps" id="steps" style="margin-top: 12px;"></div>
      </section>

      <section class="card">
        <div class="row">
          <h2 style="margin: 0;">🚀 里程碑执行与子分身实时进度</h2>
          <span class="muted" id="milestoneCountNote"></span>
        </div>
        <div id="milestoneSwitcher" class="milestone-switcher" style="margin-top: 10px;"></div>
        <div id="milestoneBox"></div>
      </section>

      <section class="card">
        <h2>正在进行的功能提案与可点击原型（specs/active）</h2>
        <div id="activeList"></div>
      </section>
    </section>

    <section id="tab-docs" class="tab-panel">
      <section class="card">
        <h2>项目总览（specs/project.md）</h2>
        <pre id="projectMd"></pre>
      </section>

      <div class="grid-equal">
        <section class="card">
          <h2>已验收能力真相（specs/current）</h2>
          <div id="currentList"></div>
        </section>

        <section class="card">
          <h2>📦 已归档记录（specs/archive）</h2>
          <div id="archiveList"></div>

          <h2 style="margin-top: 20px;">📝 待展开需求池（specs/backlog.md）</h2>
          <pre id="backlogMd"></pre>
        </section>
      </div>

      <div class="grid-equal">
        <section class="card">
          <h2>📖 项目术语表（specs/glossary.md）</h2>
          <pre id="glossaryMd"></pre>
        </section>

        <section class="card">
          <h2>🧱 关键架构决策（specs/adr.md）</h2>
          <pre id="adrMd"></pre>
        </section>
      </div>
    </section>

    <section id="tab-health" class="tab-panel">
      <section class="card">
        <div class="row">
          <div>
            <h2 style="margin: 0;">🩺 项目工程健康度体检（按需扫描，不拖慢轮询）</h2>
            <div class="muted" id="healthCheckedAt">尚未运行健康体检</div>
          </div>
          <button id="healthRefreshBtn" onclick="refreshHealth()">立即健康体检</button>
        </div>
      </section>

      <div class="grid-equal">
        <section class="card">
          <h2>🛡️ 变更范围（爆炸半径）实时对账</h2>
          <div id="scopeCheckBox"><p class="muted">点击“立即健康体检”查看当前活跃提案改动是否越界。</p></div>
        </section>

        <section class="card">
          <h2>🔄 文档同步与防漂移（doc-sync）</h2>
          <div id="docSyncBox"><p class="muted">点击“立即健康体检”查看死路径、命令漂移与源码同步状态。</p></div>
        </section>
      </div>

      <section class="card">
        <h2>🔥 热点深模块健康预警（hotspots）</h2>
        <div id="hotspotsBox"><p class="muted">点击“立即健康体检”识别高频改动、体积偏大或分支密集的重构候选模块。</p></div>
      </section>

      <div class="grid-equal">
        <section class="card">
          <h2>🧪 交付测试报告与缺陷单（qa/reports）</h2>
          <div id="qaReportsList"></div>
        </section>

        <section class="card">
          <h2>📘 项目专属实操验证剧本（qa/verify-*.md）</h2>
          <div id="qaVerifyList"></div>
        </section>
      </div>
    </section>

    <section id="tab-timemachine" class="tab-panel">
      <div class="grid-2">
        <section class="card">
          <h2>⏱️ 版本时光机（一键存档 / 无损回退）</h2>
          <div class="cp-form">
            <input type="text" id="cpLabel" placeholder="输入存档说明，例如：首页按钮做好了" />
            <button id="saveBtn" onclick="saveCheckpoint()">保存存档</button>
          </div>
          <div id="cpList"></div>
        </section>

        <section class="card">
          <h2>🗄️ 旧资料安全归档一键还原（.dev-coach/legacy-archive）</h2>
          <p class="muted" style="margin-top: 0;">支持将整理收纳的历史文档或旧规则按原路径 SHA-256 校验无损还原。</p>
          <div id="legacyArchiveList"></div>
        </section>
      </div>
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
    let isRefreshingHealth = false;
    let currentTab = 'overview';
    let lastActiveHtml = '';
    const openPreviewSlugs = {};

    function showToast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.display = 'block';
      setTimeout(() => { el.style.display = 'none'; }, 3500);
    }

    function escapeHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function switchTab(tabId) {
      currentTab = tabId;
      const btns = document.querySelectorAll('.tab-btn');
      for (let i = 0; i < btns.length; i += 1) {
        const b = btns[i];
        if (b.getAttribute('data-tab') === tabId) b.classList.add('active');
        else b.classList.remove('active');
      }
      const panels = document.querySelectorAll('.tab-panel');
      for (let i = 0; i < panels.length; i += 1) {
        const p = panels[i];
        if (p.id === 'tab-' + tabId) p.classList.add('active');
        else p.classList.remove('active');
      }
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

    function renderMilestoneSwitcher(milestones) {
      const el = document.getElementById('milestoneSwitcher');
      const note = document.getElementById('milestoneCountNote');
      if (!Array.isArray(milestones) || milestones.length === 0) {
        el.innerHTML = '';
        note.textContent = '';
        return;
      }
      note.textContent = '共 ' + milestones.length + ' 个里程碑';
      if (milestones.length <= 1) {
        el.innerHTML = '';
        return;
      }
      el.innerHTML = milestones.map((m) =>
        '<button class="ms-pill' + (m.isCurrent ? ' active' : '') + '" data-switch-milestone="' + escapeHtml(m.slug) + '">' +
        (m.isCurrent ? '当前 · ' : '切换至 · ') + escapeHtml(m.slug) + ' (' + escapeHtml(String(m.completionPercent || 0)) + '%)</button>'
      ).join('');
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

    function buildActiveListHtml(active) {
      if (!active || !active.length) {
        return '<p class="muted">暂无进行中的提案，可在 Codex 或 Cursor 中直接用大白话提出新想法（新项目先输入 /dc-init 或 $dc-init 完成环境初始化）。</p>';
      }
      return active.map((f) => {
        const pct = f.tasks.total ? Math.round((f.tasks.done / f.tasks.total) * 100) : 0;
        const g = f.gates || {};
        const gateBadge = (ok, label) =>
          '<span class="badge ' + (ok ? 'ok' : 'warn') + '">' + escapeHtml(label) + (ok ? ' ✓' : ' 待确认') + '</span>';
        const laneLabel = f.lane === 's' ? 'S 级' : f.lane === 'm' ? 'M 级' : '';
        const laneBadge = laneLabel ? '<span class="badge info">' + escapeHtml(laneLabel) + '</span>' : '';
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
        const isPreviewOpen = Boolean(openPreviewSlugs[f.slug]);
        const previewBlock = f.hasPrototypeHtml && f.prototypePreviewUrl
          ? '<div class="preview-toolbar">' +
              '<button class="ghost small" data-preview-toggle="' + escapeHtml(f.slug) + '">' +
                (isPreviewOpen ? '收起交互原型预览' : '展开交互原型预览') +
              '</button>' +
              '<a class="preview-link" href="' + escapeHtml(f.prototypePreviewUrl) + '" target="_blank" rel="noopener">新窗口打开预览 ↗</a>' +
            '</div>' +
            (isPreviewOpen
              ? '<div class="preview-frame-wrap"><iframe class="preview-frame" sandbox="allow-scripts" title="原型预览" src="' + escapeHtml(f.prototypePreviewUrl) + '"></iframe></div>'
              : '')
          : '';
        return '<div class="feature-box">' +
          '<div class="row"><strong>' + escapeHtml(f.slug) + '</strong><span>' + laneBadge + ' ' + catBadge + '</span></div>' +
          '<div class="gate-row">' +
            gateBadge(g.brief, '需求') +
            protoGateBadge +
            gateBadge(g.architecture, '架构') +
            gateBadge(g.milestone, '里程碑') +
            gateBadge(g.apply, '可开发') +
          '</div>' +
          '<div class="muted" style="margin-top:6px;">切片完成度：' + f.tasks.done + ' / ' + f.tasks.total + ' (' + pct + '%)</div>' +
          '<div class="bar"><div style="width:' + pct + '%"></div></div>' +
          previewBlock +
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

    function renderQaReports(reports) {
      const el = document.getElementById('qaReportsList');
      if (!Array.isArray(reports) || !reports.length) {
        el.innerHTML = '<p class="muted">暂无交付测试报告（运行 /dc-ceshijiaofu 或 /dc-qa 后将展示在这里）。</p>';
        return;
      }
      el.innerHTML = reports.map((r) => {
        const badgeCls = r.kind === 'defects' ? 'danger' : r.kind === 'release-test' ? 'ok' : 'idle';
        const kindLabel = r.kind === 'defects' ? '缺陷单' : r.kind === 'release-test' ? '交付测试' : '报告';
        const kb = Math.max(1, Math.round((r.sizeBytes || 0) / 1024));
        return '<details><summary><span class="badge ' + badgeCls + '">' + escapeHtml(kindLabel) + '</span> ' +
          escapeHtml(r.name) + ' <span class="muted">(' + kb + ' KB)</span></summary><pre>' + escapeHtml(r.content) + '</pre></details>';
      }).join('');
    }

    function renderQaVerifyGuides(guides) {
      const el = document.getElementById('qaVerifyList');
      if (!Array.isArray(guides) || !guides.length) {
        el.innerHTML = '<p class="muted">暂未沉淀 qa/verify-*.md 实操验证剧本。</p>';
        return;
      }
      el.innerHTML = guides.map((g) =>
        '<details><summary>' + escapeHtml(g.name) + '</summary><pre>' + escapeHtml(g.content) + '</pre></details>'
      ).join('');
    }

    function renderLegacyArchives(batches) {
      const el = document.getElementById('legacyArchiveList');
      if (!Array.isArray(batches) || !batches.length) {
        el.innerHTML = '<p class="muted">暂无旧资料归档批次。</p>';
        return;
      }
      el.innerHTML = batches.map((b) => {
        const timeText = b.createdAt ? String(b.createdAt).replace('T', ' ').slice(0, 19) : '';
        const kb = Math.max(1, Math.round((b.totalBytes || 0) / 1024));
        return '<div class="cp-item">' +
          '<div><div><strong>' + escapeHtml(b.id) + '</strong> <span class="badge info">' + escapeHtml(b.mode || 'move') + '</span></div>' +
          '<div class="muted">' + escapeHtml(String(b.fileCount || 0)) + ' 个文件 · ' + kb + ' KB' +
          (timeText ? ' · ' + escapeHtml(timeText) : '') +
          (b.checkpointTag ? ' · 检查点: ' + escapeHtml(b.checkpointTag) : '') + '</div></div>' +
          '<button class="ghost small" data-archive-restore="' + escapeHtml(b.id) + '">一键无损还原</button>' +
          '</div>';
      }).join('');
    }

    function renderHealth(health) {
      if (!health) return;
      const checkedEl = document.getElementById('healthCheckedAt');
      checkedEl.textContent = health.checkedAt
        ? '最近体检时间：' + String(health.checkedAt).replace('T', ' ').slice(0, 19) + ' UTC'
        : '健康体检完成';

      const scopeEl = document.getElementById('scopeCheckBox');
      const sc = health.scopeCheck;
      if (!sc) {
        scopeEl.innerHTML = '<p class="muted">当前没有带 plan.md 的活跃功能提案，无需检查变更范围。</p>';
      } else if (sc.skipped) {
        scopeEl.innerHTML = '<div class="badge ok">已跳过校验</div><p class="muted" style="margin-top:8px;">' + escapeHtml(sc.skipReason || '') + '</p>';
      } else {
        const okBadge = sc.ok
          ? '<span class="badge ok">范围合规 ✓</span>'
          : '<span class="badge danger">存在越界改动 ✗</span>';
        let html = '<div class="row"><strong>' + escapeHtml(sc.slug || '') + '</strong>' + okBadge + '</div>' +
          '<div class="muted" style="margin-top:6px;">已校验改动文件：' + escapeHtml(String((sc.checkedFiles || []).length)) +
          ' · 允许白名单：' + escapeHtml(String((sc.allowlist || []).length)) +
          ' · 禁止清单：' + escapeHtml(String((sc.forbidden || []).length)) + '</div>';
        if (Array.isArray(sc.forbiddenViolations) && sc.forbiddenViolations.length > 0) {
          html += '<div class="alert-item breaker" style="margin-top:8px;">触碰禁止清单：' +
            sc.forbiddenViolations.map((v) => escapeHtml(v.file + ' [' + v.matchedRule + ']')).join('、') + '</div>';
        }
        if (Array.isArray(sc.outOfScopeFiles) && sc.outOfScopeFiles.length > 0) {
          html += '<div class="alert-item warn" style="margin-top:8px;">超出白名单：' +
            sc.outOfScopeFiles.map((f) => escapeHtml(f)).join('、') + '</div>';
        }
        if (Array.isArray(sc.errors) && sc.errors.length > 0) {
          html += '<div class="muted" style="margin-top:6px;">说明：' + sc.errors.map((e) => escapeHtml(e)).join('；') + '</div>';
        }
        scopeEl.innerHTML = html;
      }

      const dsEl = document.getElementById('docSyncBox');
      const ds = health.docSync || {};
      const deadCount = Array.isArray(ds.deadPaths) ? ds.deadPaths.length : 0;
      const cmdCount = Array.isArray(ds.commandDrift) ? ds.commandDrift.length : 0;
      const staleMods = ds.gitDrift && Array.isArray(ds.gitDrift.staleModules) ? ds.gitDrift.staleModules : [];
      let dsHtml = '<div class="row"><strong>文档防漂移状态</strong>' +
        (ds.hasHardDrift ? '<span class="badge warn">发现漂移待同步</span>' : '<span class="badge ok">已与代码对齐 ✓</span>') +
        '</div>' +
        '<div class="muted" style="margin-top:6px;">死路径：' + deadCount + ' · 命令漂移：' + cmdCount + ' · 源码改动未同步模块：' + staleMods.length + '</div>';
      if (staleMods.length > 0) {
        dsHtml += '<div class="muted" style="margin-top:6px;">待同步模块：' + staleMods.map((m) => escapeHtml(m)).join('、') + '</div>';
      }
      if (Array.isArray(ds.warnings) && ds.warnings.length > 0) {
        dsHtml += '<div class="muted" style="margin-top:6px;">提示：' + ds.warnings.slice(0, 3).map((w) => escapeHtml(w)).join('；') + '</div>';
      }
      dsEl.innerHTML = dsHtml;

      const hsEl = document.getElementById('hotspotsBox');
      const hs = health.hotspots || {};
      const list = Array.isArray(hs.hotspots) ? hs.hotspots : [];
      if (!list.length) {
        hsEl.innerHTML = '<div class="badge ok">状态良好 ✓</div><p class="muted" style="margin-top:8px;">已扫描 ' +
          escapeHtml(String(hs.totalSourceFilesScanned || 0)) + ' 个源码文件，暂未发现超过阈值的热点重构候选模块。</p>';
      } else {
        hsEl.innerHTML = '<div class="muted" style="margin-bottom:8px;">扫描源码 ' +
          escapeHtml(String(hs.totalSourceFilesScanned || 0)) + ' 个文件，发现 ' + list.length + ' 个高频/大体积热点：</div>' +
          list.map((h) =>
            '<div class="task-item">' +
              '<div class="row"><strong>' + escapeHtml(h.path) + '</strong>' +
              '<span class="badge warn">评分 ' + escapeHtml(String(h.hotspotScore || 0)) + '</span></div>' +
              '<div class="muted" style="margin-top:4px;">改动次数 ' + escapeHtml(String(h.churn || 0)) +
              ' · 行数 ' + escapeHtml(String(h.lines || 0)) +
              (h.advice ? ' · ' + escapeHtml(h.advice) : '') + '</div>' +
            '</div>'
          ).join('');
      }
    }

    async function refreshHealth() {
      if (isRefreshingHealth) return;
      isRefreshingHealth = true;
      const btn = document.getElementById('healthRefreshBtn');
      if (btn) btn.disabled = true;
      try {
        const res = await fetch('/api/health');
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '体检失败');
        renderHealth(data);
      } catch (err) {
        showToast('健康体检失败：' + err.message);
      } finally {
        isRefreshingHealth = false;
        if (btn) btn.disabled = false;
      }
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

        renderMilestoneSwitcher(data.milestones);
        renderMilestone(data.milestoneProgress);

        const activeEl = document.getElementById('activeList');
        const nextActiveHtml = buildActiveListHtml(data.active);
        if (nextActiveHtml !== lastActiveHtml) {
          activeEl.innerHTML = nextActiveHtml;
          lastActiveHtml = nextActiveHtml;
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
        document.getElementById('glossaryMd').textContent = data.glossaryMd || '（尚未创建 specs/glossary.md）';
        document.getElementById('adrMd').textContent = data.adrMd || '（尚未记录 specs/adr.md）';
        document.getElementById('backlogMd').textContent = data.backlogMd || '（需求池为空）';

        renderQaReports(data.qaReports);
        renderQaVerifyGuides(data.qaVerifyGuides);
        renderLegacyArchives(data.legacyArchives);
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

    async function restoreLegacyArchive(id, force) {
      if (!force && !confirm('确定将归档批次 ' + id + ' 的历史资料按原路径无损还原吗？')) return;
      try {
        const res = await fetch('/api/archive/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, force: Boolean(force) })
        });
        const data = await res.json();
        if (res.status === 409 && !force) {
          if (confirm((data.error || '目标路径已存在文件') + '。是否覆盖现有文件并强制还原？')) {
            await restoreLegacyArchive(id, true);
          }
          return;
        }
        if (!res.ok) throw new Error(data.error || '还原失败');
        showToast('已无损还原归档批次 ' + id);
        await refreshStatus();
      } catch (err) {
        showToast('归档还原失败：' + err.message);
      }
    }

    async function switchMilestone(slug) {
      try {
        const res = await fetch('/api/milestone/switch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slug })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '切换失败');
        showToast('已切换活跃里程碑为：' + slug);
        await refreshStatus();
      } catch (err) {
        showToast('切换里程碑失败：' + err.message);
      }
    }

    document.addEventListener('click', (ev) => {
      const target = ev.target;
      if (!target || typeof target.closest !== 'function') return;

      const tabBtn = target.closest('[data-tab]');
      if (tabBtn) {
        switchTab(tabBtn.getAttribute('data-tab'));
        return;
      }

      const msBtn = target.closest('[data-switch-milestone]');
      if (msBtn) {
        switchMilestone(msBtn.getAttribute('data-switch-milestone'));
        return;
      }

      const previewBtn = target.closest('[data-preview-toggle]');
      if (previewBtn) {
        const slug = previewBtn.getAttribute('data-preview-toggle');
        openPreviewSlugs[slug] = !openPreviewSlugs[slug];
        lastActiveHtml = '';
        refreshStatus().catch(() => {});
        return;
      }

      const archBtn = target.closest('[data-archive-restore]');
      if (archBtn) {
        restoreLegacyArchive(archBtn.getAttribute('data-archive-restore'), false);
      }
    });

    updatePollUi();
    refreshStatus().catch(() => {});
    refreshHealth().catch(() => {});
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

    if (req.method === 'GET' && urlPath.startsWith('/preview/')) {
      try {
        const rawSlug = urlPath.slice('/preview/'.length);
        let decodedSlug = '';
        try {
          decodedSlug = decodeURIComponent(rawSlug);
        } catch {
          throw httpError(400, '非法的原型预览路径编码');
        }
        const html = resolveSafePrototypeHtml(decodedSlug);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:",
        });
        res.end(html);
      } catch (err) {
        if (err && err.statusCode) {
          sendJson(res, err.statusCode, { error: err.message });
          return;
        }
        sendJson(res, 500, { error: extractJsonOrCommandError(err) });
      }
      return;
    }

    if (req.method === 'GET' && urlPath === '/api/status') {
      sendJson(res, 200, getStatusSnapshot());
      return;
    }

    if (req.method === 'GET' && urlPath === '/api/health') {
      sendJson(res, 200, getHealthSnapshot());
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
        execFileSync(process.execPath, [resolveToolScript('checkpoint.mjs'), 'save', '--', label], {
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
        execFileSync(process.execPath, [resolveToolScript('checkpoint.mjs'), 'restore', id], {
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

    if (req.method === 'POST' && urlPath === '/api/archive/restore') {
      try {
        const body = await readJsonBody(req);
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id || id.includes('..') || !ARCHIVE_ID_RE.test(id)) {
          sendJson(res, 400, { error: '非法的归档批次编号' });
          return;
        }
        const args = [resolveToolScript('legacy-archive.mjs'), 'restore', '--id', id];
        if (body.force === true) {
          args.push('--force');
        }
        args.push('--json');
        const stdout = execFileSync(process.execPath, args, {
          cwd: PROJECT_ROOT,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let restored = {};
        try {
          restored = JSON.parse(stdout || '{}');
        } catch {
          restored = { ok: true, id };
        }
        sendJson(res, 200, { ok: true, restored, status: getStatusSnapshot() });
      } catch (err) {
        if (err && err.statusCode) {
          sendJson(res, err.statusCode, { error: err.message });
          return;
        }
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
      try {
        const body = await readJsonBody(req);
        const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
        if (!STRICT_SLUG_RE.test(slug) || !isValidSlug(slug)) {
          sendJson(res, 400, { error: '非法的里程碑标识 (slug)' });
          return;
        }
        execFileSync(
          process.execPath,
          [resolveToolScript('progress.mjs'), 'switch-milestone', '--slug', slug, '--json'],
          {
            cwd: PROJECT_ROOT,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          }
        );
        sendJson(res, 200, { ok: true, status: getStatusSnapshot() });
      } catch (err) {
        if (err && err.statusCode) {
          sendJson(res, err.statusCode, { error: err.message });
          return;
        }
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
