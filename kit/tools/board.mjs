#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';

const PROJECT_ROOT = process.cwd();
const SPECS_DIR = path.join(PROJECT_ROOT, 'specs');
const DEV_COACH_DIR = path.join(PROJECT_ROOT, '.dev-coach');
const CHECKPOINT_SCRIPT = path.join(DEV_COACH_DIR, 'scripts', 'checkpoint.mjs');
const APPROVED_RE = /^\s*(?:[-*]\s*)?(?:状态\s*[:：]\s*已确认|status\s*:\s*approved)\s*$/im;

function printHelp() {
  console.log('用法: node .dev-coach/scripts/board.mjs [--port <端口号>] [--help]');
  console.log('启动仅监听 127.0.0.1 的本地可视化开发进度与时光机看板（默认端口 4173）。');
}

function parseArgs(argv) {
  let port = 4173;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--port') {
      const nextVal = argv[i + 1];
      if (!nextVal || nextVal.startsWith('-')) {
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
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  } catch {
    return '';
  }
}

function readState() {
  try {
    const raw = safeRead(path.join(DEV_COACH_DIR, 'state.json'));
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function readSpecsList(subdir) {
  const dir = path.join(SPECS_DIR, subdir);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
}

function countTasks(planContent) {
  let done = 0;
  let pending = 0;
  for (const line of planContent.split(/\r?\n/)) {
    if (/^\s*-\s*\[[xX]\]\s+/.test(line)) done += 1;
    else if (/^\s*-\s*\[\s\]\s+/.test(line)) pending += 1;
  }
  return { done, pending, total: done + pending };
}

function getStatusSnapshot() {
  const state = readState();
  const projectMd = safeRead(path.join(SPECS_DIR, 'project.md'));

  const active = readSpecsList('active')
    .filter((d) => d.isDirectory())
    .map((d) => {
      const base = path.join(SPECS_DIR, 'active', d.name);
      const brief = safeRead(path.join(base, 'brief.md'));
      const plan = safeRead(path.join(base, 'plan.md'));
      const changes = safeRead(path.join(base, 'changes.md'));
      const approved = APPROVED_RE.test(brief);
      return {
        slug: d.name,
        approved,
        tasks: countTasks(plan),
        brief,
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

  let stage = 1;
  if (active.length > 0) {
    const first = active[0];
    if (!first.approved) stage = 2;
    else if (first.tasks.total === 0 || first.tasks.done < first.tasks.total) stage = 3;
    else stage = 4;
  } else if (current.length > 0 || archive.length > 0) {
    stage = 4;
  }

  return {
    projectName: state.projectName || path.basename(PROJECT_ROOT),
    projectType: state.projectType || 'new',
    stage,
    projectMd,
    active,
    current,
    archive,
    checkpoints,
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
    .brand { font-size: 18px; font-weight: 700; display: flex; align-items: center; gap: 10px; }
    .pill {
      font-size: 12px;
      padding: 2px 10px;
      border-radius: 999px;
      background: var(--primary-soft);
      color: var(--primary);
      font-weight: 600;
    }
    main { max-width: 1120px; margin: 20px auto; padding: 0 16px 40px; display: grid; gap: 18px; }
    .card {
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 18px 20px;
      box-shadow: 0 1px 2px rgba(16, 24, 40, 0.04);
    }
    h2 { margin: 0 0 12px; font-size: 16px; }
    .steps { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
    .step {
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 10px 12px;
      font-size: 13px;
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
    @media (max-width: 860px) { .grid-2, .steps { grid-template-columns: 1fr; } }
    .feature-box { border: 1px solid var(--line); border-radius: 10px; padding: 14px; margin-bottom: 12px; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .badge { font-size: 12px; padding: 2px 8px; border-radius: 999px; font-weight: 600; }
    .badge.ok { background: var(--ok-soft); color: var(--ok); }
    .badge.warn { background: var(--warn-soft); color: var(--warn); }
    .bar { height: 8px; background: #edf2f7; border-radius: 999px; overflow: hidden; margin: 10px 0; }
    .bar > div { height: 100%; background: var(--primary); transition: width 0.2s; }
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
    </div>
    <button class="ghost" onclick="refreshStatus()">刷新状态</button>
  </header>

  <main>
    <section class="card">
      <h2>当前开发节奏</h2>
      <div class="steps" id="steps"></div>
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
    const STAGE_LABELS = [
      '1. 白话追问定需求',
      '2. 方案确认门禁',
      '3. 垂直切片小步构建',
      '4. 证据验收与归档'
    ];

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

    async function refreshStatus() {
      const res = await fetch('/api/status');
      const data = await res.json();

      document.getElementById('projectName').textContent =
        data.projectName + (data.projectType === 'existing' ? ' · 存量接管' : ' · 新项目');

      const stepsEl = document.getElementById('steps');
      stepsEl.innerHTML = STAGE_LABELS.map((label, idx) => {
        const num = idx + 1;
        const cls = num < data.stage ? 'step done' : num === data.stage ? 'step active' : 'step';
        return '<div class="' + cls + '">' + escapeHtml(label) + '</div>';
      }).join('');

      const activeEl = document.getElementById('activeList');
      if (!data.active.length) {
        activeEl.innerHTML = '<p class="muted">暂无进行中的提案，可在 Cursor 或 Codex 中直接用大白话提出新想法。</p>';
      } else {
        activeEl.innerHTML = data.active.map((f) => {
          const pct = f.tasks.total ? Math.round((f.tasks.done / f.tasks.total) * 100) : 0;
          const badge = f.approved
            ? '<span class="badge ok">已确认</span>'
            : '<span class="badge warn">待确认（未确认不可写代码）</span>';
          return '<div class="feature-box">' +
            '<div class="row"><strong>' + escapeHtml(f.slug) + '</strong>' + badge + '</div>' +
            '<div class="muted" style="margin-top:6px;">切片完成度：' + f.tasks.done + ' / ' + f.tasks.total + ' (' + pct + '%)</div>' +
            '<div class="bar"><div style="width:' + pct + '%"></div></div>' +
            '<details><summary>查看需求简报 (brief.md)</summary><pre>' + escapeHtml(f.brief) + '</pre></details>' +
            '<details><summary>查看切片计划 (plan.md)</summary><pre>' + escapeHtml(f.plan) + '</pre></details>' +
            '<details><summary>查看行为变化 (changes.md)</summary><pre>' + escapeHtml(f.changes) + '</pre></details>' +
            '</div>';
        }).join('');
      }

      const currentEl = document.getElementById('currentList');
      if (!data.current.length) {
        currentEl.innerHTML = '<p class="muted">尚无已合并的能力文档，完成第一个功能验收归档后会显示在这里。</p>';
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

    refreshStatus();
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
        execFileSync(process.execPath, [CHECKPOINT_SCRIPT, 'save', label], {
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
