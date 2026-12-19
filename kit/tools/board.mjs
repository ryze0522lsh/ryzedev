#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import {
  expandEqualsArgs,
  isValidSlug,
  readJsonSafe,
  resolveCanonicalProjectRoot,
} from './lib/fs-git.mjs';
import {
  scrubText,
  scrubObject,
} from './lib/secret-scrub.mjs';
import {
  withFileLock,
  writeJsonAtomic,
} from './lib/hub-registry.mjs';
import {
  STRICT_SLUG_RE,
  resolveToolScript as resolveToolScriptBase,
  resolveSafePrototypeHtml as resolveSafePrototypeHtmlBase,
  getStatusSnapshot as getStatusSnapshotBase,
  getHealthSnapshot as getHealthSnapshotBase,
} from './lib/board-snapshot.mjs';
import { checkDocSync, inspectHotspots } from './doc-sync.mjs';
import { listArchives } from './legacy-archive.mjs';

const PROJECT_ROOT = process.cwd();
const DEV_COACH_DIR = path.join(PROJECT_ROOT, '.dev-coach');
const ARCHIVE_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;

function resolveToolScript(name) {
  return resolveToolScriptBase(PROJECT_ROOT, name);
}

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

function resolveSafePrototypeHtml(slug) {
  return resolveSafePrototypeHtmlBase(PROJECT_ROOT, slug);
}

function getStatusSnapshot() {
  return getStatusSnapshotBase(PROJECT_ROOT, { listArchives });
}

function getHealthSnapshot() {
  const health = getHealthSnapshotBase(PROJECT_ROOT, {
    checkDocSync,
    inspectHotspots,
    listArchives,
  });
  return {
    ok: health.ok,
    checkedAt: health.checkedAt,
    docSync: health.docSync,
    hotspots: health.hotspots,
    scopeCheck: health.scopeCheck,
  };
}

function getAnnotationFilePath(slug) {
  return path.join(DEV_COACH_DIR, 'annotations', `${slug}.json`);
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

function readPreviewAnnotations(slug) {
  const filePath = getAnnotationFilePath(slug);
  const raw = readJsonSafe(filePath, { rejectSymlink: true });
  return Array.isArray(raw && raw.annotations) ? raw.annotations : [];
}

function savePreviewAnnotation(slug, body) {
  const rawNote = typeof body.note === 'string'
    ? body.note
    : typeof body.comment === 'string'
      ? body.comment
      : typeof body.text === 'string'
        ? body.text
        : '';
  const cleanNote = scrubText(rawNote.trim());
  if (!cleanNote) {
    throw httpError(400, '批注内容 (note) 不能为空');
  }

  const canon = resolveCanonicalProjectRoot(PROJECT_ROOT);
  const nowIso = new Date().toISOString();
  const rand = Math.random().toString(36).slice(2, 8);
  const annotationId = `ann_${Date.now().toString(36)}_${rand}`;
  const guidanceId = `gd_${Date.now().toString(36)}_${rand}`;

  const x = Number.isFinite(Number(body.x)) ? Number(Number(body.x).toFixed(2)) : 0;
  const y = Number.isFinite(Number(body.y)) ? Number(Number(body.y).toFixed(2)) : 0;
  const width = Number.isFinite(Number(body.width)) ? Number(Number(body.width).toFixed(2)) : null;
  const height = Number.isFinite(Number(body.height)) ? Number(Number(body.height).toFixed(2)) : null;
  const selector = scrubText(typeof body.selector === 'string' && body.selector.trim() ? body.selector.trim().slice(0, 160) : 'preview-canvas');
  const elementText = scrubText(typeof body.elementText === 'string' ? body.elementText.trim().slice(0, 160) : '');
  const viewport = body.viewport && typeof body.viewport === 'object' ? scrubObject(body.viewport) : null;

  const annotation = scrubObject({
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
  });

  const coordText = `x=${x}, y=${y}`;
  const guidanceCard = scrubObject({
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
    projectId: canon.projectId,
    metadata: {
      source: 'PP-05',
      slug,
      annotationId,
      x,
      y,
      selector,
      note: cleanNote,
    },
  });

  const lockPath = path.join(DEV_COACH_DIR, '.state.lock');
  let annotations = [];
  withFileLock(lockPath, () => {
    const annotPath = getAnnotationFilePath(slug);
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

    const inboxPath = path.join(DEV_COACH_DIR, 'steward-inbox.json');
    const inboxMdPath = path.join(DEV_COACH_DIR, 'steward-inbox.md');
    const existingInbox = readJsonSafe(inboxPath, { rejectSymlink: true }) || {
      schemaVersion: 2,
      projectId: canon.projectId,
      worktreeId: canon.isMainWorktree ? null : canon.worktreeId,
      pending: [],
    };
    const pending = Array.isArray(existingInbox.pending) ? existingInbox.pending.slice() : [];
    pending.push(guidanceCard);
    const nextInbox = {
      schemaVersion: 2,
      projectId: existingInbox.projectId || canon.projectId,
      worktreeId: existingInbox.worktreeId ?? (canon.isMainWorktree ? null : canon.worktreeId),
      pending: pending.slice(-50),
    };
    writeJsonAtomic(inboxPath, nextInbox);
    fs.writeFileSync(inboxMdPath, renderStewardInboxMd(nextInbox), 'utf8');
  });

  return { annotation, guidanceCard, annotations };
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
      position: relative;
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
    .preview-annot-overlay {
      position: absolute;
      inset: 0;
      cursor: crosshair;
      background: rgba(37, 99, 235, 0.04);
      z-index: 5;
    }
    .annot-marker {
      position: absolute;
      width: 22px;
      height: 22px;
      margin-left: -11px;
      margin-top: -11px;
      border-radius: 999px;
      background: var(--primary);
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: center;
      border: 2px solid #fff;
      box-shadow: 0 2px 6px rgba(0,0,0,0.2);
      pointer-events: none;
      z-index: 6;
    }
    .annot-composer {
      margin-top: 10px;
      padding: 10px 12px;
      border: 1px solid var(--primary);
      border-radius: 8px;
      background: var(--primary-soft);
      display: grid;
      gap: 8px;
    }
    .annot-list {
      margin-top: 10px;
      display: grid;
      gap: 6px;
    }
    .annot-item {
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 8px 10px;
      font-size: 12px;
      background: #f8fafc;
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
    const annotModeSlugs = {};
    const annotDraftBySlug = {};
    const annotationsBySlug = {};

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
        const isAnnotMode = Boolean(annotModeSlugs[f.slug]);
        const draft = annotDraftBySlug[f.slug] || null;
        const savedAnnots = Array.isArray(annotationsBySlug[f.slug]) ? annotationsBySlug[f.slug] : [];
        const markersHtml = savedAnnots.map((a, idx) =>
          '<span class="annot-marker" style="left:' + escapeHtml(String(a.x || 0)) + '%;top:' + escapeHtml(String(a.y || 0)) + '%;" title="' + escapeHtml(a.note || '') + '">' + (idx + 1) + '</span>'
        ).join('');
        const composerHtml = draft
          ? '<div class="annot-composer">' +
              '<div class="muted"><strong>已选中区域</strong> (x=' + escapeHtml(String(draft.x)) + '%, y=' + escapeHtml(String(draft.y)) + '%) · 请输入白话修改批注：</div>' +
              '<div class="cp-form" style="margin-bottom:0;">' +
                '<input type="text" data-annot-input="' + escapeHtml(f.slug) + '" placeholder="例如：把主按钮改大一点，文字换成立即开始" />' +
                '<button class="small" data-annot-submit="' + escapeHtml(f.slug) + '">提交批注</button>' +
                '<button class="ghost small" data-annot-cancel="' + escapeHtml(f.slug) + '">取消</button>' +
              '</div>' +
            '</div>'
          : '';
        const annotListHtml = savedAnnots.length > 0
          ? '<div class="annot-list">' + savedAnnots.slice(-5).reverse().map((a, idx) =>
              '<div class="annot-item"><strong>#' + (savedAnnots.length - idx) + '</strong> (' + escapeHtml(String(a.x || 0)) + '%, ' + escapeHtml(String(a.y || 0)) + '%) · ' + escapeHtml(a.note || '') + '</div>'
            ).join('') + '</div>'
          : '';
        const previewBlock = f.hasPrototypeHtml && f.prototypePreviewUrl
          ? '<div class="preview-toolbar">' +
              '<button class="ghost small" data-preview-toggle="' + escapeHtml(f.slug) + '">' +
                (isPreviewOpen ? '收起交互原型预览' : '展开交互原型预览') +
              '</button>' +
              (isPreviewOpen
                ? '<button class="ghost small" data-annot-toggle="' + escapeHtml(f.slug) + '">' +
                    (isAnnotMode ? '退出点击批注' : '点选区域批注') +
                  '</button>'
                : '') +
              '<a class="preview-link" href="' + escapeHtml(f.prototypePreviewUrl) + '" target="_blank" rel="noopener">新窗口打开预览 ↗</a>' +
            '</div>' +
            (isPreviewOpen
              ? '<div class="preview-frame-wrap">' +
                  '<iframe class="preview-frame" sandbox="allow-scripts" title="原型预览" src="' + escapeHtml(f.prototypePreviewUrl) + '"></iframe>' +
                  (isAnnotMode ? '<div class="preview-annot-overlay" data-annot-overlay="' + escapeHtml(f.slug) + '" title="点击原型区域添加视觉批注">' + markersHtml + '</div>' : markersHtml) +
                '</div>' +
                composerHtml +
                annotListHtml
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
        if (openPreviewSlugs[slug]) {
          fetch('/api/preview/' + encodeURIComponent(slug) + '/annotations')
            .then((r) => r.json())
            .then((d) => {
              if (d && Array.isArray(d.annotations)) {
                annotationsBySlug[slug] = d.annotations;
                lastActiveHtml = '';
                refreshStatus().catch(() => {});
              }
            })
            .catch(() => {});
        }
        lastActiveHtml = '';
        refreshStatus().catch(() => {});
        return;
      }

      const annotToggleBtn = target.closest('[data-annot-toggle]');
      if (annotToggleBtn) {
        const slug = annotToggleBtn.getAttribute('data-annot-toggle');
        annotModeSlugs[slug] = !annotModeSlugs[slug];
        if (!annotModeSlugs[slug]) {
          delete annotDraftBySlug[slug];
        }
        lastActiveHtml = '';
        refreshStatus().catch(() => {});
        return;
      }

      const annotOverlay = target.closest('[data-annot-overlay]');
      if (annotOverlay) {
        const slug = annotOverlay.getAttribute('data-annot-overlay');
        const rect = annotOverlay.getBoundingClientRect();
        const pctX = rect.width > 0 ? Math.round(((ev.clientX - rect.left) / rect.width) * 1000) / 10 : 0;
        const pctY = rect.height > 0 ? Math.round(((ev.clientY - rect.top) / rect.height) * 1000) / 10 : 0;
        annotDraftBySlug[slug] = { x: pctX, y: pctY, selector: 'preview-region(' + pctX + '%,' + pctY + '%)' };
        lastActiveHtml = '';
        refreshStatus().catch(() => {});
        return;
      }

      const annotCancelBtn = target.closest('[data-annot-cancel]');
      if (annotCancelBtn) {
        const slug = annotCancelBtn.getAttribute('data-annot-cancel');
        delete annotDraftBySlug[slug];
        lastActiveHtml = '';
        refreshStatus().catch(() => {});
        return;
      }

      const annotSubmitBtn = target.closest('[data-annot-submit]');
      if (annotSubmitBtn) {
        const slug = annotSubmitBtn.getAttribute('data-annot-submit');
        const draft = annotDraftBySlug[slug] || { x: 0, y: 0, selector: 'preview-canvas' };
        const inputEl = document.querySelector('[data-annot-input="' + slug + '"]');
        const note = inputEl ? inputEl.value.trim() : '';
        if (!note) {
          showToast('请填写批注意见');
          return;
        }
        fetch('/api/preview/' + encodeURIComponent(slug) + '/annotations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ x: draft.x, y: draft.y, selector: draft.selector, note })
        })
          .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
          .then(({ ok, d }) => {
            if (!ok) throw new Error((d && d.error) || '提交失败');
            annotationsBySlug[slug] = Array.isArray(d.annotations) ? d.annotations : [];
            delete annotDraftBySlug[slug];
            showToast('已保存视觉批注并推送到管家收件箱');
            lastActiveHtml = '';
            refreshStatus().catch(() => {});
          })
          .catch((err) => showToast('批注保存失败：' + err.message));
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

    const previewAnnotMatch = /^\/api\/preview\/([^/]+)\/annotations$/i.exec(urlPath);
    if (previewAnnotMatch && (req.method === 'GET' || req.method === 'POST')) {
      try {
        let decodedSlug = '';
        try {
          decodedSlug = decodeURIComponent(previewAnnotMatch[1]);
        } catch {
          throw httpError(400, '非法的原型批注路径编码');
        }
        if (!STRICT_SLUG_RE.test(decodedSlug) || !isValidSlug(decodedSlug)) {
          throw httpError(400, '非法的功能标识 (slug)');
        }
        if (req.method === 'GET') {
          const annotations = readPreviewAnnotations(decodedSlug);
          sendJson(res, 200, { ok: true, slug: decodedSlug, annotations });
          return;
        }
        const body = await readJsonBody(req);
        const saved = savePreviewAnnotation(decodedSlug, body);
        sendJson(res, 200, {
          ok: true,
          slug: decodedSlug,
          annotation: saved.annotation,
          guidanceCard: saved.guidanceCard,
          annotations: saved.annotations,
        });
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
