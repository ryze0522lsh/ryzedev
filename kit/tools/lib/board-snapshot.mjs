import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  readJsonSafe,
  isValidSlug,
  isSubDir,
} from './fs-git.mjs';
import {
  STATUS_LINE_RE,
  BRIEF_PROTO_MODE_LINE_RE,
  PROTO_CATEGORY_LINE_RE,
  MILESTONE_REQ_HEADING_RE,
  MILESTONE_TASK_HEADING_RE,
  stripMarkdownFences,
  analyzeStatusLines,
  hasNonEmptyMarkdownSection as hasNonEmptyMarkdownSectionBase,
  parseLaneLines,
  parseModeLines,
  parseSkipReason,
  countPlanTasks as countTasks,
} from './spec.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const MAX_PANEL_TEXT_BYTES = 128 * 1024;
export const MAX_PREVIEW_HTML_BYTES = 2 * 1024 * 1024;
export const STRICT_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,120}$/i;

export const WORKFLOW_STAGES = [
  { id: 1, key: 'brief', label: '1: 需求讨论' },
  { id: 2, key: 'prototype', label: '2: 原型确认' },
  { id: 3, key: 'architecture', label: '3: 架构确认' },
  { id: 4, key: 'milestone', label: '4: 里程碑确认' },
  { id: 5, key: 'apply', label: '5: 推进开发' },
  { id: 6, key: 'archive', label: '6: 验收归档' },
];

export function resolveToolScript(projectRoot, name) {
  const root = path.resolve(projectRoot || process.cwd());
  const deployed = path.join(root, '.dev-coach', 'scripts', name);
  if (fs.existsSync(deployed)) return deployed;
  const kitSibling = path.resolve(__dirname, '..', name);
  if (fs.existsSync(kitSibling)) return kitSibling;
  const qaSibling = path.resolve(__dirname, '..', '..', '..', 'qa-kit', 'tools', name);
  if (fs.existsSync(qaSibling)) return qaSibling;
  return deployed;
}

function resolveExistingToolScript(projectRoot, name) {
  const root = path.resolve(projectRoot || process.cwd());
  const deployed = path.join(root, '.dev-coach', 'scripts', name);
  if (fs.existsSync(deployed)) return deployed;
  const kitSibling = path.resolve(__dirname, '..', name);
  if (fs.existsSync(kitSibling)) return kitSibling;
  const qaSibling = path.resolve(__dirname, '..', '..', '..', 'qa-kit', 'tools', name);
  if (fs.existsSync(qaSibling)) return qaSibling;
  return null;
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

function safeRead(filePath) {
  try {
    if (!fs.existsSync(filePath)) return '';
    if (!fs.statSync(filePath).isFile()) return '';
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

export function safeReadLimited(filePath, maxBytes = MAX_PANEL_TEXT_BYTES) {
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

function readQaReports(qaDir) {
  const reportsDir = path.join(qaDir, 'reports');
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

function readQaVerifyGuides(qaDir) {
  if (!fs.existsSync(qaDir)) return [];
  let dirLst;
  try {
    dirLst = fs.lstatSync(qaDir);
  } catch {
    return [];
  }
  if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) return [];

  const guides = [];
  let entries = [];
  try {
    entries = fs.readdirSync(qaDir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    if (!/^verify-.*\.md$/i.test(entry.name)) continue;
    const full = path.join(qaDir, entry.name);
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

export function resolveSafePrototypeHtml(projectRoot, slug) {
  const root = path.resolve(projectRoot || process.cwd());
  const specsDir = path.join(root, 'specs');
  if (typeof slug !== 'string' || !STRICT_SLUG_RE.test(slug) || !isValidSlug(slug)) {
    throw httpError(400, '非法的功能标识 (slug)');
  }
  const activeDir = path.join(specsDir, 'active');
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

function readState(devCoachDir) {
  return readJsonSafe(path.join(devCoachDir, 'state.json')) || {};
}

function readConfig(projectRoot, devCoachDir, state) {
  const raw = readJsonSafe(path.join(devCoachDir, 'config.json'));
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
    projectName: (raw && typeof raw.projectName === 'string' && raw.projectName.trim()) || state.projectName || path.basename(projectRoot),
    projectType,
    projectCategory,
    managerEnabled: raw && typeof raw.managerEnabled === 'boolean' ? raw.managerEnabled : true,
    progressSync,
    boardAutoPollMs: pollMs,
    codexNesting: (raw && raw.codexNesting) || null,
    updatedAt: (raw && raw.updatedAt) || null,
  };
}

function readMilestoneProgress(devCoachDir) {
  const raw = readJsonSafe(path.join(devCoachDir, 'milestone-progress.json'));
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

function readSpecsList(specsDir, subdir) {
  const dir = path.join(specsDir, subdir);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
}

function listLegacyArchivesDirect(projectRoot) {
  const archiveRoot = path.join(projectRoot, '.dev-coach', 'legacy-archive');
  const batches = [];
  if (!fs.existsSync(archiveRoot)) {
    return { batches };
  }
  let entries = [];
  try {
    entries = fs.readdirSync(archiveRoot, { withFileTypes: true });
  } catch {
    return { batches };
  }
  for (const entry of entries) {
    const batchDir = path.join(archiveRoot, entry.name);
    let lst;
    try {
      lst = fs.lstatSync(batchDir);
    } catch {
      continue;
    }
    if (entry.isSymbolicLink() || lst.isSymbolicLink() || !lst.isDirectory()) continue;
    const manifest = readJsonSafe(path.join(batchDir, 'manifest.json'), { rejectSymlink: true });
    if (!manifest) continue;
    batches.push({
      id: manifest.id || entry.name,
      createdAt: manifest.createdAt || '',
      mode: manifest.mode || 'move',
      checkpointTag: manifest.checkpointTag || null,
      checkpointStatus: manifest.checkpointStatus || null,
      fileCount: Number.isFinite(manifest.fileCount)
        ? manifest.fileCount
        : Array.isArray(manifest.files)
          ? manifest.files.length
          : 0,
      totalBytes: Number.isFinite(manifest.totalBytes) ? manifest.totalBytes : 0,
    });
  }
  batches.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return { batches };
}

export function getStatusSnapshot(projectRoot = process.cwd(), deps = {}) {
  const root = path.resolve(projectRoot || process.cwd());
  const specsDir = path.join(root, 'specs');
  const qaDir = path.join(root, 'qa');
  const devCoachDir = path.join(root, '.dev-coach');

  const state = readState(devCoachDir);
  const config = readConfig(root, devCoachDir, state);
  const milestoneProgress = readMilestoneProgress(devCoachDir);
  const projectMd = safeRead(path.join(specsDir, 'project.md'));

  const active = readSpecsList(specsDir, 'active')
    .filter((d) => d.isDirectory())
    .map((d) => {
      const base = path.join(specsDir, 'active', d.name);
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

  const current = readSpecsList(specsDir, 'current')
    .filter((d) => d.isFile() && d.name.toLowerCase() !== 'readme.md')
    .map((d) => ({
      name: d.name,
      content: safeRead(path.join(specsDir, 'current', d.name)),
    }));

  const archive = readSpecsList(specsDir, 'archive')
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .reverse();

  let checkpoints = [];
  try {
    const rawCp = safeRead(path.join(devCoachDir, 'checkpoints.json'));
    if (rawCp) {
      const parsed = JSON.parse(rawCp);
      if (Array.isArray(parsed)) {
        let filtered = parsed;
        try {
          const tagsOut = execFileSync('git', ['tag', '-l', 'devcoach-cp-*'], {
            cwd: root,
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
  const milestonesDir = path.join(devCoachDir, 'milestones');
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
    const listed = typeof deps.listArchives === 'function'
      ? deps.listArchives(root)
      : listLegacyArchivesDirect(root);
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
    glossaryMd: safeReadLimited(path.join(specsDir, 'glossary.md')),
    adrMd: safeReadLimited(path.join(specsDir, 'adr.md')),
    backlogMd: safeReadLimited(path.join(specsDir, 'backlog.md')),
    active,
    current,
    archive,
    checkpoints,
    milestoneProgress,
    milestones,
    qaReports: readQaReports(qaDir),
    qaVerifyGuides: readQaVerifyGuides(qaDir),
    legacyArchives,
    config,
  };
}

function runOptionalJsonCli(scriptPath, args, cwd) {
  if (!scriptPath || !fs.existsSync(scriptPath)) {
    return null;
  }
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    });
    return { exitCode: 0, data: JSON.parse(stdout || '{}') };
  } catch (err) {
    let parsed = null;
    if (err && err.stdout) {
      try {
        parsed = JSON.parse(String(err.stdout));
      } catch {
        parsed = null;
      }
    }
    return {
      exitCode: Number.isInteger(err && err.status) ? err.status : 1,
      data: parsed,
      error: extractJsonOrCommandError(err),
    };
  }
}

export function readProjectV2Artifacts(projectRoot = process.cwd()) {
  const root = path.resolve(projectRoot || process.cwd());
  const devCoachDir = path.join(root, '.dev-coach');
  const stewardInbox = readJsonSafe(path.join(devCoachDir, 'steward-inbox.json'), { rejectSymlink: true });
  const stewardState = readJsonSafe(path.join(devCoachDir, 'steward-state.json'), { rejectSymlink: true });
  const versionLockSummary = readJsonSafe(path.join(devCoachDir, 'version-lock-summary.json'), { rejectSymlink: true });

  const dbSnapshotsDir = path.join(devCoachDir, 'db-snapshots');
  let dbSnapshots = [];
  if (fs.existsSync(dbSnapshotsDir)) {
    try {
      dbSnapshots = fs
        .readdirSync(dbSnapshotsDir, { withFileTypes: true })
        .filter((e) => e.isFile() && !e.isSymbolicLink() && e.name !== 'SHA256SUMS')
        .map((e) => e.name)
        .sort();
    } catch {
      dbSnapshots = [];
    }
  }

  return {
    stewardInbox: stewardInbox || null,
    stewardState: stewardState || null,
    versionLockSummary: versionLockSummary || null,
    dbSnapshots,
  };
}

export function getHealthSnapshot(projectRoot = process.cwd(), deps = {}) {
  const root = path.resolve(projectRoot || process.cwd());
  const status = deps.statusSnapshot || getStatusSnapshot(root, deps);
  const primaryActive = status.activeChange;

  let docSync = {
    hasHardDrift: false,
    deadPaths: [],
    commandDrift: [],
    gitDrift: { staleModules: [] },
    warnings: [],
  };
  try {
    let rawDoc = null;
    if (typeof deps.checkDocSync === 'function') {
      rawDoc = deps.checkDocSync(root);
    } else {
      const docSyncScript = resolveExistingToolScript(root, 'doc-sync.mjs');
      const cliRes = runOptionalJsonCli(docSyncScript, ['check', '--target', root, '--json'], root);
      rawDoc = cliRes && cliRes.data ? cliRes.data : null;
    }
    if (rawDoc) {
      docSync = {
        hasHardDrift: Boolean(rawDoc.hasHardDrift),
        deadPaths: Array.isArray(rawDoc.deadPaths) ? rawDoc.deadPaths : [],
        commandDrift: Array.isArray(rawDoc.commandDrift) ? rawDoc.commandDrift : [],
        gitDrift: rawDoc.gitDrift || { staleModules: [] },
        warnings: Array.isArray(rawDoc.warnings) ? rawDoc.warnings : [],
      };
    }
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
    if (typeof deps.inspectHotspots === 'function') {
      hotspots = deps.inspectHotspots(root, { maxCommits: 100, limit: 8 });
    } else {
      const docSyncScript = resolveExistingToolScript(root, 'doc-sync.mjs');
      const cliRes = runOptionalJsonCli(
        docSyncScript,
        ['hotspots', '--commits', '100', '--limit', '8', '--target', root, '--json'],
        root
      );
      if (cliRes && cliRes.data) {
        hotspots = cliRes.data;
      }
    }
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
    const specCheckScript = resolveToolScript(root, 'spec-check.mjs');
    if (fs.existsSync(specCheckScript)) {
      try {
        const stdout = execFileSync(
          process.execPath,
          [specCheckScript, primaryActive.slug, '--check-scope', '--json'],
          {
            cwd: root,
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
  }

  const artifacts = readProjectV2Artifacts(root);
  const deployGateScript = resolveExistingToolScript(root, 'deploy-gate.mjs');
  const securityGateScript = resolveExistingToolScript(root, 'security-gate.mjs');

  const deployProbe = deployGateScript
    ? runOptionalJsonCli(deployGateScript, ['--check-storage', '--check-cors-tls', '--target', root, '--json'], root)
    : null;
  const securityProbe = securityGateScript
    ? runOptionalJsonCli(securityGateScript, ['--target', root, '--json'], root)
    : null;

  const painPoints = {
    'PP-01': deployProbe ? { available: true, ok: deployProbe.exitCode === 0, summary: deployProbe.data || null } : { available: false, ok: null },
    'PP-02': { available: artifacts.dbSnapshots.length > 0, snapshotCount: artifacts.dbSnapshots.length },
    'PP-03': securityProbe ? { available: true, ok: securityProbe.exitCode === 0, summary: securityProbe.data || null } : { available: false, ok: null },
    'PP-06': { available: Boolean(artifacts.versionLockSummary), summary: artifacts.versionLockSummary },
    'PP-09': { available: true, hotspotsCount: Array.isArray(hotspots && hotspots.hotspots) ? hotspots.hotspots.length : 0 },
  };

  return {
    ok: true,
    checkedAt: new Date().toISOString(),
    docSync,
    hotspots,
    scopeCheck,
    painPoints,
    artifacts: {
      hasStewardInbox: Boolean(artifacts.stewardInbox),
      unreadGuidanceCount: Array.isArray(artifacts.stewardInbox && artifacts.stewardInbox.pending)
        ? artifacts.stewardInbox.pending.filter((g) => g && g.status !== 'resolved').length
        : 0,
      purityState: (artifacts.stewardState && artifacts.stewardState.purityState) || null,
      dbSnapshotCount: artifacts.dbSnapshots.length,
      hasVersionLockSummary: Boolean(artifacts.versionLockSummary),
    },
  };
}
