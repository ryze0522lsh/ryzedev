#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const TRACKED_KIT_PATHS = [
  'kit',
  'qa-kit',
  'scripts',
  'docs',
  'package.json',
  'README.md',
  'BOOTSTRAP.md',
  '.gitignore',
  '.gitattributes',
];

function normLf(text) {
  return String(text || '').replace(/\r\n/g, '\n');
}

function normalizeSlash(rel) {
  return String(rel || '').replace(/\\/g, '/');
}

function chmodRecursiveWritable(targetPath) {
  if (!fs.existsSync(targetPath)) return;
  let stat;
  try {
    stat = fs.lstatSync(targetPath);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    try {
      fs.chmodSync(targetPath, 0o777);
    } catch {
      // ignore
    }
    let entries = [];
    try {
      entries = fs.readdirSync(targetPath, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      chmodRecursiveWritable(path.join(targetPath, entry.name));
    }
  } else {
    try {
      fs.chmodSync(targetPath, 0o666);
    } catch {
      // ignore
    }
  }
}

function rmDirRobust(targetDir) {
  if (!targetDir || !fs.existsSync(targetDir)) return;
  try {
    fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    chmodRecursiveWritable(targetDir);
    fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
}

function makeTempDir(prefix = 'dck-e2e-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function withTempDir(fn, prefix = 'dck-e2e-') {
  const dir = makeTempDir(prefix);
  try {
    return await fn(dir);
  } finally {
    rmDirRobust(dir);
  }
}

function parseJsonStrict(text, context = 'JSON output') {
  const trimmed = String(text || '').trim();
  assert.ok(trimmed.length > 0, `${context}: empty output, expected JSON`);
  try {
    return JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`${context}: invalid JSON (${err.message})\nRaw:\n${trimmed.slice(0, 600)}`);
  }
}

function parseTomlViaPython(tomlPath, context = 'TOML') {
  for (const bin of ['python', 'python3']) {
    const check = spawnSync(bin, ['-c', 'import tomllib'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    if (check.error || check.status !== 0) {
      continue;
    }
    const res = spawnSync(
      bin,
      ['-c', 'import json, sys, tomllib; print(json.dumps(tomllib.load(open(sys.argv[1], "rb"))))', tomlPath],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      }
    );
    assert.equal(
      res.status,
      0,
      `${context}: Python tomllib rejected TOML:\n${res.stderr || res.stdout}\nFile:\n${fs.readFileSync(tomlPath, 'utf8')}`
    );
    return parseJsonStrict(res.stdout, `${context} tomllib output`);
  }
  return null;
}

function baseProcessEnv(extra = {}) {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    ...extra,
  };
}

function runNode(scriptPath, args = [], cwd = REPO_ROOT, options = {}) {
  const { expectFailure = false, env = {}, timeout = 45000 } = options;
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: baseProcessEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
    windowsHide: true,
  });
  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  const combined = `${stdout}\n${stderr}`.trim();
  if (res.error) {
    throw new Error(`Process error running ${scriptPath} ${args.join(' ')}: ${res.error.message}`);
  }
  if (expectFailure) {
    if (res.status === 0) {
      throw new Error(
        `Expected non-zero exit but got 0: node ${scriptPath} ${args.join(' ')}\nStdout:\n${stdout}`
      );
    }
    return { status: res.status, stdout, stderr, combined };
  }
  if (res.status !== 0) {
    throw new Error(
      `Command failed (exit ${res.status}): node ${scriptPath} ${args.join(' ')} in ${cwd}\n${combined}`
    );
  }
  return { status: res.status, stdout, stderr, combined };
}

function runNodeRaw(scriptPath, args = [], cwd = REPO_ROOT, options = {}) {
  const { env = {}, timeout = 45000 } = options;
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: baseProcessEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
    windowsHide: true,
  });
  if (res.error) {
    throw new Error(`Process error running ${scriptPath} ${args.join(' ')}: ${res.error.message}`);
  }
  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  return {
    status: res.status,
    stdout,
    stderr,
    combined: `${stdout}\n${stderr}`.trim(),
  };
}

function spawnNodeAsync(scriptPath, args = [], cwd = REPO_ROOT, options = {}) {
  const { env = {}, timeout = 45000 } = options;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd,
      env: baseProcessEnv(env),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    const timer = setTimeout(() => {
      killProcessTree(child).finally(() => {
        reject(new Error(`Timeout running node ${scriptPath} ${args.join(' ')}`));
      });
    }, timeout);
    child.stdout.on('data', (c) => stdoutChunks.push(c));
    child.stderr.on('data', (c) => stderrChunks.push(c));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (status) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      resolve({ status, stdout, stderr, combined: `${stdout}\n${stderr}`.trim() });
    });
  });
}

function runGit(args, cwd, options = {}) {
  const { expectFailure = false, env = {}, timeout = 45000 } = options;
  const res = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: baseProcessEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
    windowsHide: true,
  });
  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  const combined = `${stdout}\n${stderr}`.trim();
  if (res.error) {
    throw new Error(`Git process error (${args.join(' ')}): ${res.error.message}`);
  }
  if (expectFailure) {
    if (res.status === 0) {
      throw new Error(`Expected git failure but exited 0: git ${args.join(' ')}`);
    }
    return { status: res.status, stdout, stderr, combined };
  }
  if (res.status !== 0) {
    throw new Error(`Git failed (exit ${res.status}): git ${args.join(' ')} in ${cwd}\n${combined}`);
  }
  return { status: res.status, stdout, stderr, combined };
}

function writeTextFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function readTextFile(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function createGitRepo(dir, files = {}, options = {}) {
  const { branch = 'main', initialCommit = true } = options;
  fs.mkdirSync(dir, { recursive: true });
  runGit(['init'], dir);
  runGit(['symbolic-ref', 'HEAD', `refs/heads/${branch}`], dir);
  for (const [rel, content] of Object.entries(files)) {
    writeTextFile(path.join(dir, rel), content);
  }
  if (initialCommit) {
    runGit(['add', '-A'], dir);
    runGit(
      ['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '--allow-empty', '-m', 'init'],
      dir
    );
  }
  return dir;
}

function prepareCloneSource(tmpRoot) {
  const dirty = runGit(['status', '--porcelain', '--', ...TRACKED_KIT_PATHS], REPO_ROOT).stdout.trim();
  if (!dirty) {
    return REPO_ROOT;
  }
  const stageRepo = path.join(tmpRoot, '_kit-source-snapshot');
  fs.mkdirSync(stageRepo, { recursive: true });
  for (const rel of TRACKED_KIT_PATHS) {
    const src = path.join(REPO_ROOT, rel);
    const dest = path.join(stageRepo, rel);
    if (fs.existsSync(src)) {
      fs.cpSync(src, dest, { recursive: true });
    }
  }
  runGit(['init'], stageRepo);
  runGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], stageRepo);
  runGit(['add', '-A'], stageRepo);
  runGit(['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '-m', 'E2E snapshot'], stageRepo);
  return stageRepo;
}

function createCopySourceAndBareRemote(kitSourceDir, rootDir) {
  const workCopy = path.join(rootDir, 'kit-work-copy');
  const bareDir = path.join(rootDir, 'kit-bare-remote.git');
  fs.mkdirSync(workCopy, { recursive: true });
  for (const rel of TRACKED_KIT_PATHS) {
    const src = path.join(kitSourceDir, rel);
    if (fs.existsSync(src)) {
      fs.cpSync(src, path.join(workCopy, rel), { recursive: true });
    }
  }
  runGit(['init'], workCopy);
  runGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], workCopy);
  runGit(['add', '-A'], workCopy);
  runGit(['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '-m', 'v1'], workCopy);
  runGit(['clone', '--bare', workCopy, bareDir], rootDir);
  const bareUrl = pathToFileURL(bareDir).href;
  runGit(['remote', 'add', 'origin', bareUrl], workCopy);
  return { workCopy, bareDir, bareUrl };
}

function pushCommitToBareRemote(workCopy, relPath, content, message = 'update') {
  writeTextFile(path.join(workCopy, relPath), content);
  runGit(['add', '-A'], workCopy);
  runGit(['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '-m', message], workCopy);
  runGit(['push', 'origin', 'HEAD:refs/heads/main'], workCopy);
}

function bootstrapRepo(kitSource, targetDir, options = {}) {
  const {
    agents = ['cursor', 'codex'],
    projectName = '',
    source = '',
    branch = '',
    expectFailure = false,
  } = options;
  const args = ['--target', targetDir, '--agents', agents.join(',')];
  if (projectName) args.push('--project-name', projectName);
  if (source) args.push('--source', source);
  if (branch) args.push('--branch', branch);
  return runNode(path.join(kitSource, 'scripts', 'bootstrap.mjs'), args, kitSource, { expectFailure });
}

function toolPath(targetDir, name) {
  return path.join(targetDir, '.dev-coach', 'scripts', name);
}

function runTool(targetDir, toolName, args = [], options = {}) {
  return runNode(toolPath(targetDir, toolName), args, targetDir, options);
}

function runToolRaw(targetDir, toolName, args = [], options = {}) {
  return runNodeRaw(toolPath(targetDir, toolName), args, targetDir, options);
}

function probeFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function killProcessTree(child) {
  if (!child || child.pid == null) return Promise.resolve();
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const timer = setTimeout(finish, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      finish();
    });
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } else {
        child.kill('SIGKILL');
      }
    } catch {
      clearTimeout(timer);
      finish();
    }
  });
}

async function startBoardServer(cwd) {
  const freePort = await probeFreePort();
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [toolPath(cwd, 'board.mjs'), '--port', String(freePort)],
      {
        cwd,
        env: baseProcessEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      }
    );
    let output = '';
    let settled = false;
    let settleTimer = null;
    const timeoutTimer = setTimeout(async () => {
      if (settleTimer) clearTimeout(settleTimer);
      await killProcessTree(child);
      reject(new Error(`board.mjs startup timed out\nOutput:\n${output}`));
    }, 8000);

    const finalize = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (settleTimer) clearTimeout(settleTimer);
      const matches = [...output.matchAll(/http:\/\/127\.0\.0\.1:(\d+)/g)];
      if (matches.length === 0) {
        killProcessTree(child).finally(() => {
          reject(new Error(`board.mjs did not print listening URL\nOutput:\n${output}`));
        });
        return;
      }
      const boundPort = Number.parseInt(matches[matches.length - 1][1], 10);
      resolve({ child, port: boundPort, output });
    };

    child.stdout.on('data', (chunk) => {
      output += chunk.toString('utf8');
      if (!settled && /http:\/\/127\.0\.0\.1:(\d+)/.test(output)) {
        if (output.includes('按 Ctrl+C 可关闭面板。')) {
          if (settleTimer) clearTimeout(settleTimer);
          settleTimer = setTimeout(finalize, 100);
        }
      }
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString('utf8');
    });
    child.on('exit', (code) => {
      if (settled) return;
      clearTimeout(timeoutTimer);
      if (settleTimer) clearTimeout(settleTimer);
      reject(new Error(`board.mjs exited prematurely (${code})\nOutput:\n${output}`));
    });
  });
}

async function withBoardServer(cwd, fn) {
  const srv = await startBoardServer(cwd);
  try {
    return await fn(srv);
  } finally {
    await killProcessTree(srv.child);
  }
}

function httpRequest(port, method, urlPath, body = null) {
  return new Promise((resolve, reject) => {
    const payload =
      body === undefined || body === null
        ? null
        : typeof body === 'string'
          ? body
          : JSON.stringify(body);
    const headers = { Connection: 'close' };
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.setTimeout(5000, () => {
      req.destroy(new Error(`HTTP timeout on ${method} ${urlPath}`));
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function parseFrontmatter(raw) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
  assert.ok(m, 'Missing YAML frontmatter');
  return { fm: m[1], body: m[2] };
}

function writeSpecStages(targetDir, slug, opts = {}) {
  const {
    briefApproved = true,
    category = 'ui',
    prototypeApproved = true,
    createPrototypeHtml = category === 'ui',
    prototypeHtmlContent = '<!doctype html><html><body><h1>UI Prototype</h1></body></html>',
    architectureApproved = true,
    milestoneApproved = true,
    milestoneIncludeReqs = true,
    milestoneIncludeTasks = true,
    planWithSlices = true,
    createChanges = true,
  } = opts;

  const base = path.join(targetDir, 'specs', 'active', slug);
  fs.mkdirSync(base, { recursive: true });

  if (opts.includeBrief !== false) {
    writeTextFile(
      path.join(base, 'brief.md'),
      `# 需求简报: ${slug}\n\n状态: ${briefApproved ? '已确认' : '待确认'}\n\n- 目标: 验证核心流程\n`
    );
  }
  if (opts.includePrototype !== false) {
    const catLabel = category === 'ui' ? '界面类' : '非界面类';
    writeTextFile(
      path.join(base, 'prototype.md'),
      `# 原型方案: ${slug}\n\n项目类型: ${catLabel}\n状态: ${prototypeApproved ? '已确认' : '待确认'}\n\n## 交互与流程说明\n- 主流程输入 -> 处理 -> 输出\n`
    );
    if (createPrototypeHtml) {
      writeTextFile(path.join(base, 'prototype.html'), prototypeHtmlContent);
    }
  }
  if (opts.includeArchitecture !== false) {
    writeTextFile(
      path.join(base, 'architecture.md'),
      `# 架构方案: ${slug}\n\n状态: ${architectureApproved ? '已确认' : '待确认'}\n\n## 通俗架构说明\n- 入口层负责交互，服务层负责业务规则，存储层负责状态落盘。\n`
    );
  }
  if (opts.includeMilestone !== false) {
    const lines = [`# 里程碑方案 M1: ${slug}`, '', `状态: ${milestoneApproved ? '已确认' : '待确认'}`, ''];
    if (milestoneIncludeReqs) {
      lines.push('## 本里程碑解决的需求', '- R1: 核心功能闭环与验收标准达成', '');
    }
    if (milestoneIncludeTasks) {
      lines.push(
        '## 本里程碑开启的开发任务',
        '- T1 (Wave 1, 范围: `src/core.js`): 实现核心业务逻辑',
        '- T2 (Wave 2, 依赖 T1, 范围: `src/cli.js`): 接入命令行入口',
        ''
      );
    }
    writeTextFile(path.join(base, 'milestone.md'), lines.join('\n'));
  }
  if (opts.includePlan !== false) {
    writeTextFile(
      path.join(base, 'plan.md'),
      planWithSlices
        ? `# 开发任务拆解: ${slug}\n\n- [ ] T1: 实现核心业务逻辑\n- [ ] T2: 接入命令行入口\n`
        : `# 开发任务拆解: ${slug}\n\n纯文字说明，不包含任务勾选切片。\n`
    );
  }
  if (createChanges) {
    writeTextFile(path.join(base, 'changes.md'), `# 变更记录: ${slug}\n\n- 待开发开始后记录。\n`);
  }
  return base;
}

function assertDoctorFlaggedIssue(rawResult, keywords = [], options = {}) {
  const { expectCodexNestingNotReady = false } = options;
  const parsed = parseJsonStrict(rawResult.stdout, 'doctor.mjs --json');
  const checks = Array.isArray(parsed.checks) ? parsed.checks : [];
  const flaggedChecks = checks.filter(
    (c) =>
      c &&
      (c.ok === false ||
        c.passed === false ||
        c.status === 'fail' ||
        c.status === 'failed' ||
        c.status === 'warn' ||
        c.status === 'warning')
  );
  const hasFailedStatus = rawResult.status !== 0 || parsed.ok === false;
  assert.ok(
    hasFailedStatus || flaggedChecks.length > 0,
    `Expected doctor.mjs --json to flag an issue, got: ${JSON.stringify(parsed).slice(0, 500)}`
  );
  if (keywords.length > 0) {
    const hasMatchingFlaggedCheck = flaggedChecks.some((c) => {
      const itemText = [c.id, c.name, c.label, c.detail, c.message]
        .filter((v) => v !== undefined && v !== null)
        .map((v) => String(v).toLowerCase())
        .join(' ');
      return keywords.some((kw) => itemText.includes(kw.toLowerCase()));
    });
    assert.ok(
      hasMatchingFlaggedCheck,
      `Expected a flagged check item in doctor.mjs --json matching one of [${keywords.join(', ')}], got flaggedChecks=${JSON.stringify(flaggedChecks).slice(0, 500)}`
    );
  }
  if (expectCodexNestingNotReady) {
    assert.ok(
      parsed.codexNesting && typeof parsed.codexNesting === 'object',
      `Expected parsed.codexNesting object, got: ${JSON.stringify(parsed).slice(0, 400)}`
    );
    assert.equal(
      parsed.codexNesting.nestingReady,
      false,
      `Expected parsed.codexNesting.nestingReady === false, got: ${JSON.stringify(parsed.codexNesting)}`
    );
  }
  return parsed;
}

function buildTests(getKitSource) {
  const tests = [];
  const add = (id, tier, feature, title, fn) => {
    tests.push({ id, tier, feature, title, fn });
  };

  // =========================================================================
  // TIER 1 — Feature Coverage (30 tests: T1-F1-01 .. T1-F6-05)
  // =========================================================================

  // --- F1: /dc-init Onboarding & doctor.mjs / progress.mjs init-config ---
  add('T1-F1-01', 1, 'F1', 'Deploy /dc-init command and Cursor/Codex SKILL.md with parity', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['cursor', 'codex'], projectName: 'FirstTest' });

      const cmdPath = path.join(proj, '.cursor', 'commands', 'dc-init.md');
      const cursorSkillPath = path.join(proj, '.cursor', 'skills', 'dc-init', 'SKILL.md');
      const codexSkillPath = path.join(proj, '.codex', 'skills', 'dc-init', 'SKILL.md');
      assert.ok(fs.existsSync(cmdPath), 'Missing .cursor/commands/dc-init.md');
      assert.ok(fs.existsSync(cursorSkillPath), 'Missing .cursor/skills/dc-init/SKILL.md');
      assert.ok(fs.existsSync(codexSkillPath), 'Missing .codex/skills/dc-init/SKILL.md');

      const cmdText = readTextFile(cmdPath);
      assert.ok(cmdText.includes('dc-init/SKILL.md'), 'dc-init.md command must point to dc-init/SKILL.md');

      const cursorSkill = normLf(readTextFile(cursorSkillPath));
      const codexSkill = normLf(readTextFile(codexSkillPath));
      assert.equal(cursorSkill, codexSkill, 'Cursor and Codex dc-init/SKILL.md must match');

      const { fm, body } = parseFrontmatter(cursorSkill);
      assert.match(fm, /^name:\s*dc-init\s*$/m);
      assert.match(fm, /^description:\s*\S+/m);
      assert.ok(body.includes('doctor.mjs'), 'dc-init skill must reference doctor.mjs');
      assert.ok(body.includes('progress.mjs') || body.includes('.dev-coach/config.json'), 'dc-init skill must persist .dev-coach/config.json');
      assert.ok(body.includes('--command-style'), 'dc-init skill must support --command-style');
      assert.ok(body.includes('推荐'), 'dc-init skill must include plain-language recommended choices');
    });
  });

  add('T1-F1-02', 1, 'F1', '00-auto-router, agents-entry, BOOTSTRAP.md, README.md route /dc-init & $dc-init', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['cursor', 'codex'] });

      const routerCursor = readTextFile(path.join(proj, '.cursor', 'skills', '00-auto-router', 'SKILL.md'));
      const routerCodex = readTextFile(path.join(proj, '.codex', 'skills', '00-auto-router', 'SKILL.md'));
      assert.equal(normLf(routerCursor), normLf(routerCodex), '00-auto-router Cursor/Codex parity');
      for (const tok of ['/dc-init', '$dc-init']) {
        assert.ok(routerCursor.includes(tok), `00-auto-router missing ${tok}`);
      }

      const agentsMd = readTextFile(path.join(proj, 'AGENTS.md'));
      assert.ok(agentsMd.includes('/dc-init') && agentsMd.includes('$dc-init'), 'AGENTS.md entry missing /dc-init or $dc-init');

      const bootstrapDoc = readTextFile(path.join(kitSource, 'BOOTSTRAP.md'));
      const readmeDoc = readTextFile(path.join(kitSource, 'README.md'));
      assert.ok(bootstrapDoc.includes('/dc-init'), 'BOOTSTRAP.md must guide users to /dc-init');
      assert.ok(readmeDoc.includes('/dc-init'), 'README.md must document /dc-init');
    });
  });

  add('T1-F1-03', 1, 'F1', 'doctor.mjs --help exits 0 and --json outputs structured upgrade checks', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['cursor', 'codex'] });

      const help = runTool(proj, 'doctor.mjs', ['--help']);
      assert.ok(help.stdout.trim().length > 0, 'doctor.mjs --help should print usage');

      const res = runTool(proj, 'doctor.mjs', ['--json']);
      const data = parseJsonStrict(res.stdout, 'doctor.mjs --json');
      assert.equal(data.ok, true, 'doctor.mjs --json should report ok: true on fresh deploy');
      assert.equal(data.commandStyle, 'both', 'doctor.mjs --json should report default commandStyle');
      const serialized = JSON.stringify(data).toLowerCase();
      for (const kw of ['node', 'git', 'dc-init', 'coach-manager', 'max_depth']) {
        assert.ok(serialized.includes(kw), `doctor.mjs --json missing check coverage for ${kw}`);
      }
    });
  });

  add('T1-F1-04', 1, 'F1', 'progress.mjs init-config creates valid .dev-coach/config.json schema', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['cursor', 'codex'] });

      const help = runTool(proj, 'progress.mjs', ['--help']);
      assert.ok(help.stdout.trim().length > 0, 'progress.mjs --help should print usage');

      const initRes = runTool(proj, 'progress.mjs', [
        'init-config',
        '--mode', 'managed',
        '--category', 'ui',
        '--manager', 'true',
        '--sync', 'wave',
        '--project-name', 'ShopApp',
        '--project-type', 'new',
        '--json',
      ]);
      parseJsonStrict(initRes.stdout, 'progress.mjs init-config --json');

      const cfgPath = path.join(proj, '.dev-coach', 'config.json');
      assert.ok(fs.existsSync(cfgPath), 'Missing .dev-coach/config.json');
      const cfg = parseJsonStrict(readTextFile(cfgPath), '.dev-coach/config.json');
      assert.equal(cfg.version, 1);
      assert.equal(cfg.initialized, true);
      assert.equal(cfg.mode, 'managed');
      assert.equal(cfg.projectName, 'ShopApp');
      assert.equal(cfg.projectType, 'new');
      assert.equal(cfg.projectCategory, 'ui');
      assert.equal(cfg.managerEnabled, true);
      assert.equal(cfg.progressSync, 'wave');
      assert.equal(typeof cfg.boardAutoPollMs, 'number');
      assert.ok(cfg.boardAutoPollMs > 0);
      assert.equal(typeof cfg.codexNesting, 'object');
      assert.ok(cfg.codexNesting !== null);
      assert.ok(!Number.isNaN(Date.parse(cfg.updatedAt)), 'updatedAt must be valid ISO timestamp');
    });
  });

  add('T1-F1-05', 1, 'F1', 'progress.mjs get-config --json returns persisted config accurately', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['cursor', 'codex'] });

      runTool(proj, 'progress.mjs', [
        'init-config',
        '--mode', 'stealth',
        '--category', 'non-ui',
        '--manager', 'false',
        '--sync', 'manual',
        '--project-name', 'CliDaemon',
        '--project-type', 'existing',
        '--json',
      ]);
      const getRes = runTool(proj, 'progress.mjs', ['get-config', '--json']);
      const data = parseJsonStrict(getRes.stdout, 'progress.mjs get-config --json');
      const cfg = data.config && typeof data.config === 'object' ? data.config : data;
      assert.equal(cfg.initialized, true);
      assert.equal(cfg.mode, 'stealth');
      assert.equal(cfg.projectCategory, 'non-ui');
      assert.equal(cfg.managerEnabled, false);
      assert.equal(cfg.progressSync, 'manual');
      assert.equal(cfg.projectName, 'CliDaemon');
      assert.equal(cfg.projectType, 'existing');
    });
  });

  // --- F2: Adaptive Prototype & Sequential Stage Gates ---
  add('T1-F2-01', 1, 'F2', 'spec-check.mjs --help exits 0 and --stage brief --json passes on approved brief', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      const help = runTool(proj, 'spec-check.mjs', ['--help']);
      assert.ok(help.stdout.includes('--stage'), 'spec-check.mjs --help should document --stage');

      writeSpecStages(proj, 'brief-only', {
        briefApproved: true,
        includePrototype: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      const res = runTool(proj, 'spec-check.mjs', ['brief-only', '--stage', 'brief', '--json']);
      const json = parseJsonStrict(res.stdout, 'spec-check --stage brief');
      assert.equal(json.ok, true);
    });
  });

  add('T1-F2-02', 1, 'F2', 'UI prototype with 项目类型: 界面类 and non-empty prototype.html passes --stage prototype', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'ui-proto', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        createPrototypeHtml: true,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      const res = runTool(proj, 'spec-check.mjs', ['ui-proto', '--stage', 'prototype', '--json']);
      const json = parseJsonStrict(res.stdout, 'spec-check ui prototype');
      assert.equal(json.ok, true);
    });
  });

  add('T1-F2-03', 1, 'F2', 'Non-UI prototype with 项目类型: 非界面类 passes --stage prototype without prototype.html', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'cli-proto', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        createPrototypeHtml: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      assert.equal(fs.existsSync(path.join(proj, 'specs', 'active', 'cli-proto', 'prototype.html')), false);
      const res = runTool(proj, 'spec-check.mjs', ['cli-proto', '--stage', 'prototype', '--json']);
      const json = parseJsonStrict(res.stdout, 'spec-check non-ui prototype');
      assert.equal(json.ok, true);
    });
  });

  add('T1-F2-04', 1, 'F2', 'Multi-round prototype iteration transitions cleanly from 待确认 to 已确认', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      const dir = writeSpecStages(proj, 'iter-proto', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: false,
        createPrototypeHtml: true,
        prototypeHtmlContent: '<html><body><p>Round 1 draft</p></body></html>',
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      const blocked = runTool(proj, 'spec-check.mjs', ['iter-proto', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      const blockedJson = parseJsonStrict(blocked.stdout, 'blocked prototype');
      assert.equal(blockedJson.ok, false);

      writeTextFile(
        path.join(dir, 'prototype.md'),
        '# 原型方案: iter-proto\n\n项目类型: 界面类\n状态: 已确认\n\n## 第2轮修改\n- 已按用户意见调整布局\n'
      );
      writeTextFile(path.join(dir, 'prototype.html'), '<html><body><p>Round 2 confirmed</p></body></html>');

      const passed = runTool(proj, 'spec-check.mjs', ['iter-proto', '--stage', 'prototype', '--json']);
      const passedJson = parseJsonStrict(passed.stdout, 'confirmed prototype');
      assert.equal(passedJson.ok, true);
    });
  });

  add('T1-F2-05', 1, 'F2', 'specs/project.md & specs-init templates reflect prototype, architecture, and milestone stages', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { projectName: 'TemplateCheckApp' });

      const projectMd = readTextFile(path.join(proj, 'specs', 'project.md'));
      assert.ok(projectMd.includes('TemplateCheckApp'), 'specs/project.md missing substituted project name');
      const activeReadme = readTextFile(path.join(proj, 'specs', 'active', 'README.md'));
      const combinedSpecs = `${projectMd}\n${activeReadme}`;
      for (const tok of ['prototype.md', 'architecture.md', 'milestone.md']) {
        assert.ok(combinedSpecs.includes(tok), `specs templates missing workflow artifact reference: ${tok}`);
      }
    });
  });

  add('T1-F2-06', 1, 'F2', 'brief.md 原型需求: 免原型 skips prototype gate in UI project, syncs board.mjs stage=3, and rejects spoof/conflict', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);
      runTool(proj, 'progress.mjs', ['init-config', '--category', 'ui', '--json']);

      const skipDir = path.join(proj, 'specs', 'active', 'db-schema-upgrade');
      fs.mkdirSync(skipDir, { recursive: true });

      // Fenced 免原型 inside markdown code block must NOT skip Gate 2
      writeTextFile(
        path.join(skipDir, 'brief.md'),
        [
          '# 数据库结构升级',
          '',
          '- 状态: 已确认',
          '',
          '```markdown',
          '- 原型需求: 免原型',
          '```',
          '',
        ].join('\n')
      );
      const fencedSkipBlocked = runTool(proj, 'spec-check.mjs', ['db-schema-upgrade', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(fencedSkipBlocked.stdout, 'fenced skip must fail').ok, false);

      // Real 免原型 declaration skips prototype.md & prototype.html and advances board.mjs straight to stage 3
      writeTextFile(
        path.join(skipDir, 'brief.md'),
        '# 数据库结构升级\n\n- 状态: 已确认\n- 原型需求: 免原型\n- 免原型原因: 纯数据库结构升级与导入数据\n'
      );
      writeTextFile(
        path.join(skipDir, 'architecture.md'),
        '# 架构方案\n\n- 状态: 待确认\n\n## 数据库改造说明\n- 仅更新数据表与导入脚本\n'
      );

      await withBoardServer(proj, async ({ port }) => {
        const snap = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body, 'board skip prototype check');
        assert.equal(snap.gates.brief, true);
        assert.equal(snap.gates.prototype, true);
        assert.equal(snap.stage, 3, 'board.mjs must jump from stage 1 directly to stage 3 when prototype is skipped');
        assert.equal(snap.active[0].prototypeSkipped, true);
        assert.equal(snap.active[0].prototypeMode, 'none');
      });

      // Conflict between brief.md (免原型) and prototype.md (界面类) must fail
      writeTextFile(
        path.join(skipDir, 'prototype.md'),
        '# 原型\n\n- 项目类型: 界面类\n- 状态: 已确认\n'
      );
      const conflictProto = runTool(proj, 'spec-check.mjs', ['db-schema-upgrade', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(conflictProto.stdout, 'brief skip vs prototype ui conflict').ok, false);
      fs.rmSync(path.join(skipDir, 'prototype.md'));

      // Complete remaining approvals without prototype.md or prototype.html -> apply passes
      writeTextFile(
        path.join(skipDir, 'architecture.md'),
        '# 架构方案\n\n- 状态: 已确认\n\n## 数据库改造说明\n- 仅更新数据表与导入脚本\n'
      );
      writeTextFile(
        path.join(skipDir, 'milestone.md'),
        '# 里程碑方案 M1: 数据库改造\n\n- 状态: 已确认\n\n## 本里程碑解决的需求\n- R1: 数据导入与表改造\n\n## 本里程碑开启的开发任务\n- T1 (Wave 1): 执行迁移与入库\n'
      );
      writeTextFile(path.join(skipDir, 'plan.md'), '# 计划\n\n- [ ] T1 数据库改造与入库\n');
      writeTextFile(path.join(skipDir, 'changes.md'), '# 变更\n\n## 新增\n- 数据入库迁移\n');

      const applyRes = runTool(proj, 'spec-check.mjs', ['db-schema-upgrade', '--stage', 'apply', '--require-approved', '--json']);
      const applyJson = parseJsonStrict(applyRes.stdout, 'skip prototype apply pass');
      assert.equal(applyJson.ok, true);
      assert.equal(applyJson.features[0].prototypeSkipped, true);
      assert.equal(applyJson.features[0].prototypeMode, 'none');
      assert.equal(applyJson.features[0].gates.prototype, true);
      assert.equal(applyJson.features[0].gates.apply, true);
    });
  });

  // --- F3: Architecture Confirmation & Milestone Schema ---
  add('T1-F3-01', 1, 'F3', 'architecture.md with 状态: 已确认 passes --stage architecture after prototype approval', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'arch-ok', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      const res = runTool(proj, 'spec-check.mjs', ['arch-ok', '--stage', 'architecture', '--json']);
      const json = parseJsonStrict(res.stdout, 'spec-check architecture');
      assert.equal(json.ok, true);
    });
  });

  add('T1-F3-02', 1, 'F3', 'milestone.md with required sections & 状态: 已确认 passes --stage milestone', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'ms-ok', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        milestoneIncludeReqs: true,
        milestoneIncludeTasks: true,
        includePlan: false,
        createChanges: false,
      });
      const res = runTool(proj, 'spec-check.mjs', ['ms-ok', '--stage', 'milestone', '--json']);
      const json = parseJsonStrict(res.stdout, 'spec-check milestone');
      assert.equal(json.ok, true);
    });
  });

  add('T1-F3-03', 1, 'F3', 'Full apply stage (--stage apply & --require-approved) passes when all artifacts valid', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'apply-ok', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });
      const applyRes = runTool(proj, 'spec-check.mjs', ['apply-ok', '--stage', 'apply', '--json']);
      assert.equal(parseJsonStrict(applyRes.stdout, 'apply').ok, true);

      const reqRes = runTool(proj, 'spec-check.mjs', ['apply-ok', '--require-approved', '--json']);
      assert.equal(parseJsonStrict(reqRes.stdout, 'require-approved').ok, true);
    });
  });

  add('T1-F3-04', 1, 'F3', 'milestone.md supports multi-wave dependencies and file blast-radius definitions', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      const dir = writeSpecStages(proj, 'ms-waves', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        includePlan: false,
        createChanges: false,
      });
      writeTextFile(
        path.join(dir, 'milestone.md'),
        [
          '# 里程碑方案 M1: 多波次调度',
          '',
          '状态: 已确认',
          '',
          '## 需求范围',
          '- 需求 R1: 基础存储模块',
          '- 需求 R2: HTTP API 暴露',
          '- 验收标准: 单元测试与集成测试全绿',
          '',
          '## 开发任务',
          '### Wave 1 (可并行)',
          '- T1: 数据模型 (`src/model.js`, `tests/model.test.js`)',
          '- T2: 参数校验 (`src/validate.js`, `tests/validate.test.js`)',
          '### Wave 2 (依赖 Wave 1: T1, T2)',
          '- T3: 路由集成 (`src/routes.js`, `tests/routes.test.js`)',
          '',
        ].join('\n')
      );
      const res = runTool(proj, 'spec-check.mjs', ['ms-waves', '--stage', 'milestone', '--json']);
      assert.equal(parseJsonStrict(res.stdout, 'multi-wave milestone').ok, true);
    });
  });

  add('T1-F3-05', 1, 'F3', '04-spec-archive skill covers milestone acceptance, next-milestone, and /dc-ceshijiaofu', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      const cursorArchive = normLf(readTextFile(path.join(proj, '.cursor', 'skills', '04-spec-archive', 'SKILL.md')));
      const codexArchive = normLf(readTextFile(path.join(proj, '.codex', 'skills', '04-spec-archive', 'SKILL.md')));
      assert.equal(cursorArchive, codexArchive, '04-spec-archive Cursor/Codex parity');
      assert.ok(cursorArchive.includes('里程碑'), '04-spec-archive must cover milestone acceptance');
      assert.ok(
        cursorArchive.includes('/dc-ceshijiaofu') && cursorArchive.includes('/dc-qa'),
        '04-spec-archive must mention /dc-ceshijiaofu and /dc-qa transition'
      );
    });
  });

  // --- F4: coach-manager Parity & .codex/config.toml Nesting ---
  add('T1-F4-01', 1, 'F4', 'Cursor coach-manager deployed with readonly: false and Task delegation', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['cursor'] });

      const mgrPath = path.join(proj, '.cursor', 'agents', 'coach-manager.md');
      assert.ok(fs.existsSync(mgrPath), 'Missing .cursor/agents/coach-manager.md');
      const { fm, body } = parseFrontmatter(readTextFile(mgrPath));
      assert.match(fm, /^name:\s*coach-manager\s*$/m);
      assert.match(fm, /^description:\s*\S+/m);
      assert.match(fm, /^readonly:\s*false\s*$/m);
      assert.ok(body.includes('Task'), 'Cursor coach-manager must describe Task delegation');
    });
  });

  add('T1-F4-02', 1, 'F4', 'Codex coach-manager deployed alongside explorer, worker, verifier', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['codex'] });

      for (const role of ['coach-manager', 'coach-explorer', 'coach-worker', 'coach-verifier']) {
        const p = path.join(proj, '.codex', 'agents', `${role}.toml`);
        assert.ok(fs.existsSync(p), `Missing .codex/agents/${role}.toml`);
        const content = readTextFile(p);
        assert.ok(content.includes('developer_instructions'), `${role}.toml missing developer_instructions`);
      }
    });
  });

  add('T1-F4-03', 1, 'F4', '.codex/config.toml configures max_depth=2, max_concurrent_threads_per_session=6, coach-manager', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['codex'] });

      const cfg = readTextFile(path.join(proj, '.codex', 'config.toml'));
      assert.match(cfg, /approval_policy\s*=\s*["']on-request["']/);
      assert.match(cfg, /sandbox_mode\s*=\s*["']workspace-write["']/);
      assert.match(cfg, /multi_agent_v2\s*=\s*true/);
      assert.match(cfg, /max_depth\s*=\s*2\b/);
      assert.match(cfg, /max_concurrent_threads_per_session\s*=\s*6\b/);
      assert.match(cfg, /config_file\s*=\s*["']agents\/coach-manager\.toml["']/);
      for (const sec of [
        '[agents.coach-manager]',
        '[agents.coach-explorer]',
        '[agents.coach-worker]',
        '[agents.coach-verifier]',
      ]) {
        assert.ok(cfg.includes(sec), `.codex/config.toml missing ${sec}`);
      }
    });
  });

  add('T1-F4-04', 1, 'F4', 'Both Cursor & Codex coach-manager encode waves, TDD, checkpoints, 3-round breaker, progress.mjs, fallback', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['cursor', 'codex'] });

      const cursorMgr = readTextFile(path.join(proj, '.cursor', 'agents', 'coach-manager.md'));
      const codexMgr = readTextFile(path.join(proj, '.codex', 'agents', 'coach-manager.toml'));
      for (const [label, text] of [
        ['Cursor coach-manager.md', cursorMgr],
        ['Codex coach-manager.toml', codexMgr],
      ]) {
        assert.ok(/波次|wave/i.test(text), `${label} missing wave orchestration`);
        assert.ok(/TDD|测试先行/i.test(text), `${label} missing TDD discipline`);
        assert.ok(text.includes('checkpoint'), `${label} missing checkpointing`);
        assert.ok(/3\s*轮|熔断/.test(text), `${label} missing 3-round breaker`);
        assert.ok(text.includes('progress.mjs'), `${label} missing progress.mjs sync`);
        assert.ok(/降级|扁平|fallback/i.test(text), `${label} missing flat fallback guidance`);
        for (const workerRole of ['coach-explorer', 'coach-worker', 'coach-verifier']) {
          assert.ok(text.includes(workerRole), `${label} missing worker role reference: ${workerRole}`);
        }
      }
    });
  });

  add('T1-F4-05', 1, 'F4', '03-spec-apply & 08-subagent-dispatch route milestones to coach-manager with clean main chat', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['cursor', 'codex'] });

      for (const skill of ['03-spec-apply', '08-subagent-dispatch']) {
        const cText = normLf(readTextFile(path.join(proj, '.cursor', 'skills', skill, 'SKILL.md')));
        const xText = normLf(readTextFile(path.join(proj, '.codex', 'skills', skill, 'SKILL.md')));
        assert.equal(cText, xText, `${skill} Cursor/Codex parity`);
        assert.ok(cText.includes('coach-manager'), `${skill} must route to coach-manager`);
        assert.ok(/降级|扁平|fallback/i.test(cText), `${skill} must describe flat fallback`);
      }
      const applySkill = readTextFile(path.join(proj, '.cursor', 'skills', '03-spec-apply', 'SKILL.md'));
      assert.ok(applySkill.includes('spec-check.mjs'), '03-spec-apply must enforce spec-check.mjs');
      assert.ok(/主会话|清爽|精简/.test(applySkill), '03-spec-apply must protect main chat cleanliness');
    });
  });

  // --- F5: progress.mjs Lifecycle, checkpoint.mjs Exclusion & board.mjs Polling ---
  add('T1-F5-01', 1, 'F5', 'progress.mjs init-milestone creates valid milestone-progress.json with 0%', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      const tasks = JSON.stringify([
        { id: 'T1', title: 'Setup DB', wave: 1, files: ['src/db.js'] },
        { id: 'T2', title: 'Add API', wave: 2, files: ['src/api.js'] },
      ]);
      const res = runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'demo-app',
        '--id', 'M1',
        '--title', 'Core MVP',
        '--mode', 'manager-nested',
        '--waves', '2',
        '--tasks-json', tasks,
        '--json',
      ]);
      parseJsonStrict(res.stdout, 'init-milestone');

      const mpPath = path.join(proj, '.dev-coach', 'milestone-progress.json');
      assert.ok(fs.existsSync(mpPath), 'Missing .dev-coach/milestone-progress.json');
      const mp = parseJsonStrict(readTextFile(mpPath), 'milestone-progress.json');
      assert.equal(mp.version, 1);
      assert.equal(mp.slug, 'demo-app');
      assert.equal(mp.milestoneId, 'M1');
      assert.equal(mp.milestoneTitle, 'Core MVP');
      assert.equal(mp.executionMode, 'manager-nested');
      assert.equal(mp.totalWaves, 2);
      assert.equal(mp.completionPercent, 0);
      assert.equal(mp.tasks.length, 2);
      assert.ok(Array.isArray(mp.subagents));
      assert.ok(Array.isArray(mp.checkpoints));
      assert.ok(Array.isArray(mp.alerts));
    });
  });

  add('T1-F5-02', 1, 'F5', 'progress.mjs update-task transitions status and auto-computes completionPercent', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'calc-app',
        '--id', 'M1',
        '--title', 'Calc',
        '--waves', '1',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'A', wave: 1 }, { id: 'T2', title: 'B', wave: 1 }]),
        '--json',
      ]);

      runTool(proj, 'progress.mjs', [
        'update-task', '--id', 'T1', '--status', 'in_progress', '--owner', 'coach-worker', '--wave', '1', '--json',
      ]);
      let mp = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp.completionPercent, 0);
      assert.equal(mp.tasks.find((t) => t.id === 'T1').status, 'in_progress');
      assert.equal(mp.tasks.find((t) => t.id === 'T1').owner, 'coach-worker');

      runTool(proj, 'progress.mjs', [
        'update-task', '--id', 'T1', '--status', 'done', '--notes', 'unit tests green', '--json',
      ]);
      mp = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp.completionPercent, 50);

      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T2', '--status', 'done', '--json']);
      mp = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp.completionPercent, 100);
    });
  });

  add('T1-F5-03', 1, 'F5', 'progress.mjs subagent, checkpoint, alert, and status --json record & report state', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'obs-app',
        '--id', 'M1',
        '--title', 'Obs',
        '--waves', '1',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Build', wave: 1 }]),
        '--json',
      ]);

      runTool(proj, 'progress.mjs', [
        'subagent', '--id', 'sa-worker-1', '--role', 'coach-worker', '--status', 'running', '--task-id', 'T1', '--json',
      ]);
      runTool(proj, 'progress.mjs', ['checkpoint', '--label', 'T1 green', '--task-id', 'T1', '--json']);
      runTool(proj, 'progress.mjs', ['alert', '--level', 'warn', '--message', 'slow test run', '--json']);

      const statusRes = runTool(proj, 'progress.mjs', ['status', '--json']);
      const status = parseJsonStrict(statusRes.stdout, 'progress.mjs status --json');
      const mp = status.milestoneProgress && typeof status.milestoneProgress === 'object' ? status.milestoneProgress : status;
      assert.ok(mp.subagents.some((s) => s.id === 'sa-worker-1' && s.role === 'coach-worker' && s.status === 'running'));
      assert.ok(mp.checkpoints.some((c) => c.label === 'T1 green' && c.taskId === 'T1'));
      assert.ok(mp.alerts.some((a) => a.level === 'warn' && a.message === 'slow test run'));
    });
  });

  add('T1-F5-04', 1, 'F5', 'board.mjs GET /api/status returns 6 workflow stages, gates, milestoneProgress, config', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { projectName: 'BoardApiTest' });

      runTool(proj, 'progress.mjs', [
        'init-config', '--mode', 'managed', '--category', 'ui', '--manager', 'true', '--sync', 'wave', '--poll-ms', '1500', '--json',
      ]);
      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'board-feat',
        '--id', 'M1',
        '--title', 'Board Integration',
        '--waves', '1',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Panel', wave: 1 }]),
        '--json',
      ]);

      await withBoardServer(proj, async ({ port }) => {
        const res = await httpRequest(port, 'GET', '/api/status');
        assert.equal(res.status, 200);
        const snap = parseJsonStrict(res.body, '/api/status');
        assert.ok(snap.stage >= 1 && snap.stage <= 6, `Unexpected stage: ${snap.stage}`);
        assert.equal(typeof snap.stageLabel, 'string');
        assert.ok(Array.isArray(snap.stages) && snap.stages.length === 6, 'Expected 6 workflow stages');
        const stagesText = JSON.stringify(snap.stages);
        for (const label of ['需求讨论', '原型确认', '架构确认', '里程碑确认', '推进开发', '验收归档']) {
          assert.ok(stagesText.includes(label), `Missing stage label ${label}`);
        }
        assert.ok(snap.gates && typeof snap.gates === 'object', 'Missing gates object');
        assert.ok(snap.milestoneProgress && snap.milestoneProgress.milestoneId === 'M1', 'Missing milestoneProgress');
        assert.ok(snap.config && snap.config.mode === 'managed', 'Missing config');
        assert.equal(snap.config.boardAutoPollMs, 1500, 'Expected boardAutoPollMs === 1500 in /api/status config');
      });
    });
  });

  add('T1-F5-05', 1, 'F5', 'board.mjs GET / serves valid inline <script> with setInterval polling and pause/resume', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      await withBoardServer(proj, async ({ port }) => {
        const res = await httpRequest(port, 'GET', '/');
        assert.equal(res.status, 200);
        const m = /<script>([\s\S]*?)<\/script>/i.exec(res.body);
        assert.ok(m, 'board HTML missing inline <script>');
        const scriptCode = m[1];
        new vm.Script(scriptCode, { filename: 'e2e-board-inline.js' });
        assert.ok(scriptCode.includes('setInterval'), 'board inline script missing setInterval polling');
        assert.ok(scriptCode.includes('/api/status'), 'board inline script missing /api/status fetch');
        assert.ok(scriptCode.includes('boardAutoPollMs'), 'board inline script missing boardAutoPollMs wiring');
        assert.ok(/暂停|pause/i.test(res.body) && /恢复|继续|resume/i.test(res.body), 'board UI missing pause/resume controls');
      });
    });
  });

  // --- F6: bootstrap.mjs, update.mjs, continue.mjs ---
  add('T1-F6-01', 1, 'F6', 'bootstrap.mjs deploys full dual-platform kit cleanly into a git project', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# empty\n' });
      bootstrapRepo(kitSource, proj, { agents: ['cursor', 'codex'], projectName: 'DualDeploy' });

      const requiredRelPaths = [
        'AGENTS.md',
        '.dev-coach/state.json',
        '.dev-coach/manifest.json',
        '.dev-coach/AGENTS.dev-coach.md',
        '.dev-coach/scripts/progress.mjs',
        '.dev-coach/scripts/doctor.mjs',
        '.dev-coach/scripts/spec-check.mjs',
        '.dev-coach/scripts/board.mjs',
        '.dev-coach/scripts/checkpoint.mjs',
        '.dev-coach/scripts/update.mjs',
        '.dev-coach/scripts/continue.mjs',
        '.dev-coach/scripts/qa-check.mjs',
        '.cursor/rules/dev-coach.mdc',
        '.cursor/rules/qa-coach.mdc',
        '.cursor/commands/dc-init.md',
        '.cursor/skills/dc-init/SKILL.md',
        '.cursor/agents/coach-manager.md',
        '.codex/config.toml',
        '.codex/skills/dc-init/SKILL.md',
        '.codex/agents/coach-manager.toml',
        'specs/project.md',
        'qa/reports/README.md',
      ];
      for (const rel of requiredRelPaths) {
        assert.ok(fs.existsSync(path.join(proj, rel)), `Missing deployed file: ${rel}`);
      }
    });
  });

  add('T1-F6-02', 1, 'F6', 'bootstrap.mjs --agents cursor and --agents codex isolate platform artifacts', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const cursorProj = createGitRepo(path.join(tmp, 'cursor-only'), { 'README.md': '# c\n' });
      bootstrapRepo(kitSource, cursorProj, { agents: ['cursor'], projectName: 'CursorOnly' });
      assert.ok(fs.existsSync(path.join(cursorProj, '.cursor', 'agents', 'coach-manager.md')));
      assert.ok(fs.existsSync(path.join(cursorProj, '.cursor', 'commands', 'dc-init.md')));
      assert.equal(fs.existsSync(path.join(cursorProj, '.codex')), false, 'Cursor-only deploy must not create .codex');
      const cState = parseJsonStrict(readTextFile(path.join(cursorProj, '.dev-coach', 'state.json')));
      assert.deepEqual(cState.adapters, ['cursor']);

      const codexProj = createGitRepo(path.join(tmp, 'codex-only'), { 'README.md': '# x\n' });
      bootstrapRepo(kitSource, codexProj, { agents: ['codex'], projectName: 'CodexOnly' });
      assert.ok(fs.existsSync(path.join(codexProj, '.codex', 'agents', 'coach-manager.toml')));
      assert.ok(fs.existsSync(path.join(codexProj, '.codex', 'config.toml')));
      assert.ok(fs.existsSync(path.join(codexProj, '.codex', 'skills', 'dc-init', 'SKILL.md')));
      assert.equal(fs.existsSync(path.join(codexProj, '.cursor')), false, 'Codex-only deploy must not create .cursor');
      const xState = parseJsonStrict(readTextFile(path.join(codexProj, '.dev-coach', 'state.json')));
      assert.deepEqual(xState.adapters, ['codex']);
    });
  });

  add('T1-F6-03', 1, 'F6', 'update.mjs syncs updated kit files (coach-manager, /dc-init, tools) from bare remote', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const { workCopy, bareUrl } = createCopySourceAndBareRemote(kitSource, tmp);
      const proj = createGitRepo(path.join(tmp, 'target'), { 'README.md': '# target\n' });

      bootstrapRepo(workCopy, proj, {
        agents: ['cursor', 'codex'],
        projectName: 'UpdatableApp',
        source: bareUrl,
        branch: 'main',
      });

      const markerMd = '<!-- e2e-update-marker-v2 -->';
      const markerToml = '# e2e-update-marker-v2';
      writeTextFile(
        path.join(workCopy, 'kit', 'commands', 'dc-init.md'),
        `${readTextFile(path.join(workCopy, 'kit', 'commands', 'dc-init.md'))}\n${markerMd}\n`
      );
      pushCommitToBareRemote(
        workCopy,
        'kit/agents/codex/coach-manager.toml',
        `${readTextFile(path.join(workCopy, 'kit', 'agents', 'codex', 'coach-manager.toml'))}\n${markerToml}\n`,
        'v2 kit files bump'
      );

      const checkRes = runTool(proj, 'update.mjs', ['--check', '--json']);
      const checkJson = parseJsonStrict(checkRes.stdout, 'update.mjs --check');
      assert.equal(checkJson.hasUpdate, true);

      const applyRes = runTool(proj, 'update.mjs', ['apply', '--json']);
      const applyJson = parseJsonStrict(applyRes.stdout, 'update.mjs apply');
      assert.equal(applyJson.ok, true);
      assert.equal(applyJson.updated, true);

      const changedList = [
        ...(Array.isArray(applyJson.updatedFiles) ? applyJson.updatedFiles : []),
        ...(Array.isArray(applyJson.added) ? applyJson.added : []),
      ];
      assert.ok(
        changedList.includes('.cursor/commands/dc-init.md'),
        `Expected .cursor/commands/dc-init.md in updatedFiles/added, got: ${JSON.stringify(changedList)}`
      );
      assert.ok(
        changedList.includes('.codex/agents/coach-manager.toml'),
        `Expected .codex/agents/coach-manager.toml in updatedFiles/added, got: ${JSON.stringify(changedList)}`
      );
      assert.ok(
        readTextFile(path.join(proj, '.cursor', 'commands', 'dc-init.md')).includes(markerMd),
        'update.mjs apply did not propagate updated kit/commands/dc-init.md to .cursor/commands/dc-init.md'
      );
      assert.ok(
        readTextFile(path.join(proj, '.codex', 'agents', 'coach-manager.toml')).includes(markerToml),
        'update.mjs apply did not propagate updated kit/agents/codex/coach-manager.toml to .codex/agents/coach-manager.toml'
      );
      assert.ok(fs.existsSync(path.join(proj, '.dev-coach', 'scripts', 'progress.mjs')));
      assert.ok(fs.existsSync(path.join(proj, '.cursor', 'agents', 'coach-manager.md')));
    });
  });

  add('T1-F6-04', 1, 'F6', 'continue.mjs takeover creates and recognizes prototype, architecture, and milestone specs', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const legacy = createGitRepo(path.join(tmp, 'legacy-repo'), {
        'package.json': JSON.stringify({ name: 'legacy-app', version: '1.0.0', scripts: { test: 'node -e "process.exit(0)"' } }, null, 2),
        'src/index.js': 'export function hello() { return "hi"; }\n',
      });
      const outDir = path.join(tmp, 'taken-over');

      const res = runNode(
        path.join(kitSource, 'kit', 'tools', 'continue.mjs'),
        ['takeover', '--source', legacy, '--target', outDir, '--direction', '增加导出功能', '--skip-probe', '--json'],
        kitSource
      );
      const json = parseJsonStrict(res.stdout, 'continue.mjs takeover');
      assert.equal(json.ok, true);
      const activeDir = path.join(outDir, 'specs', 'active', json.specsSlug);
      assert.ok(fs.existsSync(activeDir), 'Missing active spec dir from takeover');
      for (const f of ['brief.md', 'prototype.md', 'architecture.md', 'milestone.md', 'plan.md', 'changes.md']) {
        assert.ok(fs.existsSync(path.join(activeDir, f)), `takeover missing ${f}`);
      }
      const cleanRes = runNode(
        path.join(kitSource, 'kit', 'tools', 'continue.mjs'),
        ['clean-check', '--target', outDir, '--json'],
        kitSource,
        { expectFailure: true }
      );
      const cleanJson = parseJsonStrict(cleanRes.stdout, 'clean-check after takeover');
      assert.equal(cleanJson.clean, false);
    });
  });

  add('T1-F6-05', 1, 'F6', 'continue.mjs clean-check and shell-off cover .dev-coach/, coach-manager, and dc-init files', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'src/app.js': 'console.log(1);\n' });
      bootstrapRepo(kitSource, proj, { agents: ['cursor', 'codex'] });
      runTool(proj, 'continue.mjs', ['mode', '--target', proj, '--set', 'stealth', '--json']);
      runTool(proj, 'progress.mjs', ['init-config', '--mode', 'stealth', '--json']);
      runTool(proj, 'progress.mjs', ['init-milestone', '--slug', 's1', '--id', 'M1', '--title', 'T', '--tasks-json', '[]', '--json']);

      const ccBefore = runTool(proj, 'continue.mjs', ['clean-check', '--target', proj, '--json'], { expectFailure: true });
      const ccBeforeJson = parseJsonStrict(ccBefore.stdout, 'clean-check before shell-off');
      assert.equal(ccBeforeJson.clean, false);

      const shellRes = runNode(
        path.join(kitSource, 'kit', 'tools', 'continue.mjs'),
        ['shell-off', '--target', proj, '--json'],
        kitSource
      );
      const shellJson = parseJsonStrict(shellRes.stdout, 'shell-off');
      assert.equal(shellJson.ok, true);
      assert.equal(shellJson.clean, true);

      for (const gone of [
        '.dev-coach',
        '.cursor/agents/coach-manager.md',
        '.codex/agents/coach-manager.toml',
        '.cursor/commands/dc-init.md',
        '.cursor/skills/dc-init/SKILL.md',
        '.codex/skills/dc-init/SKILL.md',
      ]) {
        assert.equal(fs.existsSync(path.join(proj, gone)), false, `shell-off left behind ${gone}`);
      }
      assert.ok(fs.existsSync(path.join(proj, 'src/app.js')), 'User code must remain intact');
    });
  });

  // =========================================================================
  // TIER 2 — Boundary & Corner Cases (30 tests: T2-F1-01 .. T2-F6-05)
  // =========================================================================

  // --- F1 Boundaries ---
  add('T2-F1-01', 2, 'F1', 'doctor.mjs --json detects legacy .codex/config.toml lacking max_depth=2 and coach-manager', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['codex'] });
      runTool(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);

      writeTextFile(
        path.join(proj, '.codex', 'config.toml'),
        [
          'approval_policy = "on-request"',
          'sandbox_mode = "workspace-write"',
          '',
          '[features]',
          'multi_agent_v2 = true',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 4',
          '',
          '[agents.coach-explorer]',
          'description = "explorer"',
          'config_file = "agents/coach-explorer.toml"',
          '',
        ].join('\n')
      );

      const res = runToolRaw(proj, 'doctor.mjs', ['--json']);
      assertDoctorFlaggedIssue(res, ['max_depth', 'coach-manager'], { expectCodexNestingNotReady: true });
    });
  });

  add('T2-F1-02', 2, 'F1', 'doctor.mjs --fix-codex non-destructively upgrades legacy .codex/config.toml preserving custom settings', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['codex'] });

      writeTextFile(
        path.join(proj, '.codex', 'config.toml'),
        [
          '# custom user header',
          'model = "gpt-5.4"',
          'approval_policy = "on-request"',
          'sandbox_mode = "workspace-write"',
          '',
          '[features]',
          'multi_agent = true',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 4',
          '',
          '[agents.coach-manager]',
          'config_file = ".codex/agents/coach-manager.toml"',
          '',
        ].join('\n')
      );

      const fixRes = runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      parseJsonStrict(fixRes.stdout, 'doctor.mjs --fix-codex --json');

      const updated = readTextFile(path.join(proj, '.codex', 'config.toml'));
      assert.ok(updated.includes('# custom user header'), '--fix-codex must preserve user comments');
      assert.ok(updated.includes('model = "gpt-5.4"'), '--fix-codex must preserve user keys');
      assert.match(updated, /multi_agent_v2\s*=\s*true/);
      assert.equal(/^\s*multi_agent\s*=/m.test(updated), false, '--fix-codex must upgrade deprecated multi_agent');
      assert.ok(updated.includes('config_file = "agents/coach-manager.toml"'), '--fix-codex must strip .codex/ prefix');
      assert.match(updated, /max_depth\s*=\s*2\b/);
      assert.match(updated, /max_concurrent_threads_per_session\s*=\s*[6-9]/);
      assert.ok(updated.includes('[agents.coach-manager]'));

      const recheck = runTool(proj, 'doctor.mjs', ['--json']);
      assert.equal(parseJsonStrict(recheck.stdout, 'doctor after fix').ok, true);
    });
  });

  add('T2-F1-03', 2, 'F1', 'progress.mjs init-config rejects invalid --mode, --category, --sync, and unknown flags', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      runTool(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'ui', '--sync', 'wave', '--json']);
      const before = readTextFile(path.join(proj, '.dev-coach', 'config.json'));

      for (const badArgs of [
        ['init-config', '--mode', 'invalid-mode'],
        ['init-config', '--category', 'desktop'],
        ['init-config', '--sync', 'realtime'],
        ['init-config', '--bogus-flag', 'x'],
      ]) {
        runTool(proj, 'progress.mjs', badArgs, { expectFailure: true });
      }
      const after = readTextFile(path.join(proj, '.dev-coach', 'config.json'));
      assert.equal(after, before, 'Invalid init-config calls must not corrupt existing config.json');
    });
  });

  add('T2-F1-04', 2, 'F1', 'progress.mjs get-config handles uninitialized state cleanly with exists: false and initialized: false', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      const cfgPath = path.join(proj, '.dev-coach', 'config.json');
      assert.equal(fs.existsSync(cfgPath), false);
      const raw = runToolRaw(proj, 'progress.mjs', ['get-config', '--json']);
      assert.equal(raw.status, 0, `Expected exit 0 for uninitialized get-config --json, got ${raw.status}: ${raw.combined}`);
      const parsed = parseJsonStrict(raw.stdout, 'uninitialized get-config');
      assert.equal(parsed.ok, true, 'Uninitialized get-config must return ok: true');
      assert.equal(parsed.exists, false, 'Uninitialized get-config must return exists: false');
      assert.equal(parsed.initialized, false, 'Uninitialized get-config must return initialized: false');
    });
  });

  add('T2-F1-05', 2, 'F1', 'doctor.mjs --json passes in stealth mode and reports stealth status', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);
      runTool(proj, 'continue.mjs', ['mode', '--target', proj, '--set', 'stealth', '--json']);

      const res = runTool(proj, 'doctor.mjs', ['--json']);
      const data = parseJsonStrict(res.stdout, 'doctor stealth --json');
      assert.equal(data.ok, true);
      assert.ok(JSON.stringify(data).toLowerCase().includes('stealth'), 'doctor --json should reflect stealth mode');
    });
  });

  // --- F2 Boundaries ---
  add('T2-F2-01', 2, 'F2', 'Unconfirmed prototype, unconfirmed brief, and invalid 项目类型 block later stages', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'unconf-brief', {
        briefApproved: false,
        category: 'non-ui',
        prototypeApproved: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      const briefBlockRes = runTool(proj, 'spec-check.mjs', ['unconf-brief', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(briefBlockRes.stdout, 'unconfirmed brief blocks prototype').ok, false);

      writeSpecStages(proj, 'unconf-proto', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });

      for (const stage of ['prototype', 'architecture', 'milestone', 'apply']) {
        const res = runTool(proj, 'spec-check.mjs', ['unconf-proto', '--stage', stage, '--json'], {
          expectFailure: true,
        });
        assert.equal(parseJsonStrict(res.stdout, `stage ${stage}`).ok, false);
      }

      const invalidCatDir = writeSpecStages(proj, 'bad-category', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      writeTextFile(
        path.join(invalidCatDir, 'prototype.md'),
        '# 原型方案: bad-category\n\n项目类型: desktop\n状态: 已确认\n'
      );
      const badCatRes = runTool(proj, 'spec-check.mjs', ['bad-category', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(badCatRes.stdout, 'invalid prototype category').ok, false);
    });
  });

  add('T2-F2-02', 2, 'F2', 'UI prototype missing prototype.html fails --stage prototype', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'ui-no-html', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        createPrototypeHtml: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });

      const res = runTool(proj, 'spec-check.mjs', ['ui-no-html', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(res.stdout, 'ui missing prototype.html').ok, false);
    });
  });

  add('T2-F2-03', 2, 'F2', 'UI prototype with empty/whitespace prototype.html fails --stage prototype', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'ui-empty-html', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        createPrototypeHtml: true,
        prototypeHtmlContent: '   \n\t  \n',
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });

      const res = runTool(proj, 'spec-check.mjs', ['ui-empty-html', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(res.stdout, 'ui empty prototype.html').ok, false);
    });
  });

  add('T2-F2-04', 2, 'F2', 'Out-of-order prototype/architecture approved before predecessor fails even without --stage', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'ooo-proto', {
        briefApproved: false,
        category: 'non-ui',
        prototypeApproved: true,
        includeArchitecture: false,
        includeMilestone: false,
        planWithSlices: true,
        createChanges: true,
      });
      const protoDefaultRes = runTool(proj, 'spec-check.mjs', ['ooo-proto', '--json'], { expectFailure: true });
      assert.equal(parseJsonStrict(protoDefaultRes.stdout, 'out-of-order proto default').ok, false);
      const protoStageRes = runTool(proj, 'spec-check.mjs', ['ooo-proto', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(protoStageRes.stdout, 'out-of-order proto stage').ok, false);

      writeSpecStages(proj, 'ooo-arch', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: false,
        architectureApproved: true,
        includeMilestone: false,
        planWithSlices: true,
        createChanges: true,
      });

      const defaultRes = runTool(proj, 'spec-check.mjs', ['ooo-arch', '--json'], { expectFailure: true });
      assert.equal(parseJsonStrict(defaultRes.stdout, 'out-of-order arch default').ok, false);

      const stageRes = runTool(proj, 'spec-check.mjs', ['ooo-arch', '--stage', 'architecture', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(stageRes.stdout, 'out-of-order arch stage').ok, false);
    });
  });

  add('T2-F2-05', 2, 'F2', 'Out-of-order milestone approved before architecture fails even without --stage', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'ooo-ms', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: false,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });

      const defaultRes = runTool(proj, 'spec-check.mjs', ['ooo-ms', '--json'], { expectFailure: true });
      assert.equal(parseJsonStrict(defaultRes.stdout, 'out-of-order milestone default').ok, false);

      const stageRes = runTool(proj, 'spec-check.mjs', ['ooo-ms', '--stage', 'milestone', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(stageRes.stdout, 'out-of-order milestone stage').ok, false);
    });
  });

  // --- F3 Boundaries ---
  add('T2-F3-01', 2, 'F3', 'Unconfirmed architecture blocks milestone and apply stages', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'unconf-arch', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: false,
        milestoneApproved: false,
      });

      for (const stage of ['architecture', 'milestone', 'apply']) {
        const res = runTool(proj, 'spec-check.mjs', ['unconf-arch', '--stage', stage, '--json'], {
          expectFailure: true,
        });
        assert.equal(parseJsonStrict(res.stdout, `unconfirmed arch ${stage}`).ok, false);
      }
    });
  });

  add('T2-F3-02', 2, 'F3', 'Unconfirmed milestone blocks milestone, apply, and --require-approved', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'unconf-ms', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: false,
      });

      for (const args of [
        ['unconf-ms', '--stage', 'milestone', '--json'],
        ['unconf-ms', '--stage', 'apply', '--json'],
        ['unconf-ms', '--require-approved', '--json'],
      ]) {
        const res = runTool(proj, 'spec-check.mjs', args, { expectFailure: true });
        assert.equal(parseJsonStrict(res.stdout, args.join(' ')).ok, false);
      }
    });
  });

  add('T2-F3-03', 2, 'F3', 'milestone.md missing requirements section fails --stage milestone', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'ms-no-req', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        milestoneIncludeReqs: false,
        milestoneIncludeTasks: true,
      });

      const res = runTool(proj, 'spec-check.mjs', ['ms-no-req', '--stage', 'milestone', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(res.stdout, 'milestone missing reqs').ok, false);
    });
  });

  add('T2-F3-04', 2, 'F3', 'milestone.md missing tasks section fails --stage milestone', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'ms-no-tasks', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        milestoneIncludeReqs: true,
        milestoneIncludeTasks: false,
      });

      const res = runTool(proj, 'spec-check.mjs', ['ms-no-tasks', '--stage', 'milestone', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(res.stdout, 'milestone missing tasks').ok, false);
    });
  });

  add('T2-F3-05', 2, 'F3', 'plan.md without checkbox slices or missing changes.md fails --stage apply', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'no-slices', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: false,
        createChanges: true,
      });
      const r1 = runTool(proj, 'spec-check.mjs', ['no-slices', '--stage', 'apply', '--json'], { expectFailure: true });
      assert.equal(parseJsonStrict(r1.stdout, 'no slices').ok, false);

      writeSpecStages(proj, 'no-changes', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: false,
      });
      const r2 = runTool(proj, 'spec-check.mjs', ['no-changes', '--stage', 'apply', '--json'], { expectFailure: true });
      assert.equal(parseJsonStrict(r2.stdout, 'no changes').ok, false);
    });
  });

  // --- F4 Boundaries ---
  add('T2-F4-01', 2, 'F4', 'max_depth = 1 in .codex/config.toml is flagged by doctor.mjs --json', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['codex'] });
      runTool(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);

      const tomlPath = path.join(proj, '.codex', 'config.toml');
      const patched = readTextFile(tomlPath).replace(/max_depth\s*=\s*\d+/, 'max_depth = 1');
      assert.ok(patched.includes('max_depth = 1'));
      writeTextFile(tomlPath, patched);

      const res = runToolRaw(proj, 'doctor.mjs', ['--json']);
      assertDoctorFlaggedIssue(res, ['max_depth'], { expectCodexNestingNotReady: true });
    });
  });

  add('T2-F4-02', 2, 'F4', 'max_concurrent_threads_per_session < 6 in .codex/config.toml is flagged by doctor.mjs --json', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj, { agents: ['codex'] });
      runTool(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);

      const tomlPath = path.join(proj, '.codex', 'config.toml');
      const patched = readTextFile(tomlPath).replace(
        /max_concurrent_threads_per_session\s*=\s*\d+/,
        'max_concurrent_threads_per_session = 3'
      );
      assert.ok(patched.includes('max_concurrent_threads_per_session = 3'));
      writeTextFile(tomlPath, patched);

      const res = runToolRaw(proj, 'doctor.mjs', ['--json']);
      assertDoctorFlaggedIssue(res, ['max_concurrent_threads_per_session'], { expectCodexNestingNotReady: true });
    });
  });

  add('T2-F4-03', 2, 'F4', 'flat-fallback executionMode and fallbackReason persist accurately', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'cli-host',
        '--id', 'M1',
        '--title', 'Fallback Run',
        '--mode', 'flat-fallback',
        '--fallback-reason', 'Cursor CLI lacks nested Task',
        '--waves', '1',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Core', wave: 1 }]),
        '--json',
      ]);

      const st = parseJsonStrict(runTool(proj, 'progress.mjs', ['status', '--json']).stdout);
      const mp = st.milestoneProgress && typeof st.milestoneProgress === 'object' ? st.milestoneProgress : st;
      assert.equal(mp.executionMode, 'flat-fallback');
      assert.equal(mp.fallbackReason, 'Cursor CLI lacks nested Task');
    });
  });

  add('T2-F4-04', 2, 'F4', 'progress.mjs alert records breaker level alerts cleanly', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'brk',
        '--id', 'M1',
        '--title', 'Breaker',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Hard Task', wave: 1 }]),
        '--json',
      ]);
      runTool(proj, 'progress.mjs', ['alert', '--level', 'breaker', '--message', '3 rounds failed on T1', '--json']);

      const st = parseJsonStrict(runTool(proj, 'progress.mjs', ['status', '--json']).stdout);
      const mp = st.milestoneProgress && typeof st.milestoneProgress === 'object' ? st.milestoneProgress : st;
      assert.ok(mp.alerts.some((a) => a.level === 'breaker' && a.message === '3 rounds failed on T1'));
    });
  });

  add('T2-F4-05', 2, 'F4', 'progress.mjs subagent rejects invalid role and invalid status values', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      runTool(proj, 'progress.mjs', [
        'init-milestone', '--slug', 'sa-val', '--id', 'M1', '--title', 'Val', '--tasks-json', '[]', '--json',
      ]);

      runTool(proj, 'progress.mjs', ['subagent', '--id', 's1', '--role', 'unknown-role', '--status', 'running'], {
        expectFailure: true,
      });
      runTool(proj, 'progress.mjs', ['subagent', '--id', 's1', '--role', 'coach-worker', '--status', 'crashed'], {
        expectFailure: true,
      });
    });
  });

  // --- F5 Boundaries ---
  add('T2-F5-01', 2, 'F5', '0 tasks in milestone yields completionPercent: 0 without NaN', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      runTool(proj, 'progress.mjs', [
        'init-milestone', '--slug', 'empty-tasks', '--id', 'M1', '--title', 'Empty', '--tasks-json', '[]', '--json',
      ]);
      const mp = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp.completionPercent, 0);
      assert.ok(Number.isFinite(mp.completionPercent));
    });
  });

  add('T2-F5-02', 2, 'F5', 'All 3 tasks done yields exact completionPercent: 100', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'three-tasks',
        '--id', 'M1',
        '--title', 'Three',
        '--tasks-json', JSON.stringify([
          { id: 'T1', title: '1', wave: 1 },
          { id: 'T2', title: '2', wave: 1 },
          { id: 'T3', title: '3', wave: 2 },
        ]),
        '--json',
      ]);
      for (const id of ['T1', 'T2', 'T3']) {
        runTool(proj, 'progress.mjs', ['update-task', '--id', id, '--status', 'done', '--json']);
      }
      const mp = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp.completionPercent, 100);
    });
  });

  add('T2-F5-03', 2, 'F5', 'blocked task does not increment completionPercent and persists notes', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'blk',
        '--id', 'M1',
        '--title', 'Blocked',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: '1', wave: 1 }, { id: 'T2', title: '2', wave: 1 }]),
        '--json',
      ]);
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T2', '--status', 'blocked', '--notes', 'missing env', '--json']);

      const mp = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp.completionPercent, 50);
      const t2 = mp.tasks.find((t) => t.id === 'T2');
      assert.equal(t2.status, 'blocked');
      assert.equal(t2.notes, 'missing env');
    });
  });

  add('T2-F5-04', 2, 'F5', 'checkpoint.mjs excludes runtime .dev-coach JSONs from commits and preserves .dev-coach on restore', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'src/app.js': 'export const v = 1;\n' });
      bootstrapRepo(kitSource, proj);

      runTool(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);
      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'cp-excl',
        '--id', 'M1',
        '--title', 'CP',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Task 1', wave: 1 }]),
        '--json',
      ]);

      const cp1 = parseJsonStrict(runTool(proj, 'checkpoint.mjs', ['save', 'v1', '--json']).stdout, 'cp save v1');
      const cpId = cp1.checkpoint ? cp1.checkpoint.id : cp1.id;
      assert.ok(cpId, 'Expected checkpoint id from checkpoint.mjs save --json');

      const committedFiles = runGit(['ls-tree', '-r', '--name-only', 'HEAD'], proj).stdout.split(/\r?\n/);
      for (const excluded of [
        '.dev-coach/checkpoints.json',
        '.dev-coach/config.json',
        '.dev-coach/milestone-progress.json',
      ]) {
        assert.equal(committedFiles.includes(excluded), false, `${excluded} must NOT be committed by checkpoint.mjs`);
      }

      writeTextFile(path.join(proj, 'src/app.js'), 'export const v = 2;\n');
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
      runTool(proj, 'checkpoint.mjs', ['restore', cpId]);

      assert.equal(normLf(readTextFile(path.join(proj, 'src/app.js'))), 'export const v = 1;\n');
      assert.ok(fs.existsSync(path.join(proj, '.dev-coach', 'config.json')));
      const mp = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp.completionPercent, 100, 'Runtime progress must survive checkpoint restore');
    });
  });

  add('T2-F5-05', 2, 'F5', 'board.mjs /api/status handles missing config.json & milestone-progress.json gracefully', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(kitSource, proj);

      assert.equal(fs.existsSync(path.join(proj, '.dev-coach', 'config.json')), false);
      assert.equal(fs.existsSync(path.join(proj, '.dev-coach', 'milestone-progress.json')), false);

      await withBoardServer(proj, async ({ port }) => {
        const res = await httpRequest(port, 'GET', '/api/status');
        assert.equal(res.status, 200);
        const snap = parseJsonStrict(res.body, '/api/status defaults');
        assert.ok(Array.isArray(snap.stages) && snap.stages.length === 6);
        assert.ok(snap.stage >= 1 && snap.stage <= 6);
        assert.ok('milestoneProgress' in snap);
        assert.ok('config' in snap);
      });
    });
  });

  // --- F6 Boundaries ---
  add('T2-F6-01', 2, 'F6', 'stealth mode configures .git/info/exclude and keeps git status clean of kit files', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'src/main.js': 'console.log(1);\n' });
      bootstrapRepo(kitSource, proj);

      const modeRes = runTool(proj, 'continue.mjs', ['mode', '--target', proj, '--set', 'stealth', '--json']);
      assert.equal(parseJsonStrict(modeRes.stdout).ok, true);

      const excludeText = readTextFile(path.join(proj, '.git', 'info', 'exclude'));
      assert.ok(excludeText.includes('# dev-coach-stealth:start'));
      assert.ok(excludeText.includes('# dev-coach-stealth:end'));
      assert.ok(fs.existsSync(path.join(proj, '.dev-coach', 'AGENTS.dev-coach.md')));
      assert.equal(fs.existsSync(path.join(proj, 'AGENTS.md')), false);

      const status = runGit(['status', '--porcelain'], proj).stdout.trim();
      assert.equal(status, '', `Expected clean git status in stealth mode, got:\n${status}`);
    });
  });

  add('T2-F6-02', 2, 'F6', 'update.mjs preserves user specs/ and .dev-coach/config.json across update', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const { workCopy, bareUrl } = createCopySourceAndBareRemote(kitSource, tmp);
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(workCopy, proj, { projectName: 'PreserveTest', source: bareUrl, branch: 'main' });

      runTool(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'ui', '--project-name', 'KeepMe', '--json']);
      writeTextFile(path.join(proj, 'specs', 'project.md'), '# KeepMyProject\n自定义项目说明\n');
      writeTextFile(path.join(proj, 'specs', 'active', 'my-feat', 'prototype.md'), '# Custom Prototype\n项目类型: 非界面类\n状态: 已确认\n');

      pushCommitToBareRemote(workCopy, 'README.md', `${readTextFile(path.join(workCopy, 'README.md'))}\n<!-- update2 -->\n`, 'v2');
      const up = runTool(proj, 'update.mjs', ['apply', '--json']);
      assert.equal(parseJsonStrict(up.stdout).ok, true);

      assert.ok(readTextFile(path.join(proj, 'specs', 'project.md')).includes('自定义项目说明'));
      assert.ok(readTextFile(path.join(proj, 'specs', 'active', 'my-feat', 'prototype.md')).includes('Custom Prototype'));
      const cfg = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'config.json')));
      assert.equal(cfg.projectName, 'KeepMe');
    });
  });

  add('T2-F6-03', 2, 'F6', 'update.mjs handles legacy .codex/config.toml non-destructively and surfaces notice', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const { workCopy, bareUrl } = createCopySourceAndBareRemote(kitSource, tmp);
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(workCopy, proj, { agents: ['codex'], source: bareUrl, branch: 'main' });

      const customLegacyToml = [
        '# keep-me',
        'approval_policy = "on-request"',
        'sandbox_mode = "workspace-write"',
        '[features]',
        'multi_agent = true',
        '[agents]',
        'max_concurrent_threads_per_session = 4',
        '',
      ].join('\n');
      writeTextFile(path.join(proj, '.codex', 'config.toml'), customLegacyToml);

      pushCommitToBareRemote(workCopy, 'README.md', `${readTextFile(path.join(workCopy, 'README.md'))}\n<!-- update3 -->\n`, 'v3');
      const raw = runToolRaw(proj, 'update.mjs', ['apply', '--json']);
      const json = parseJsonStrict(raw.stdout, 'update.mjs apply with legacy codex toml');

      assert.equal(json.updated, true, 'update.mjs should still apply kit file updates');
      const afterToml = readTextFile(path.join(proj, '.codex', 'config.toml'));
      assert.ok(afterToml.includes('# keep-me'), 'update.mjs must never overwrite user .codex/config.toml');
      assert.match(afterToml, /max_concurrent_threads_per_session\s*=\s*4/);

      const serialized = JSON.stringify(json).toLowerCase();
      assert.ok(
        serialized.includes('config.toml') || serialized.includes('max_depth') || serialized.includes('fix-codex') || json.doctorPassed === false,
        'update.mjs should surface legacy .codex/config.toml upgrade notice or doctor warning'
      );
    });
  });

  add('T2-F6-04', 2, 'F6', 'continue.mjs clean-check detects leftover kit files and exits 1', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'src/index.js': 'export const a = 1;\n' });

      writeTextFile(path.join(proj, '.dev-coach', 'config.json'), '{"version":1}\n');
      writeTextFile(path.join(proj, '.cursor', 'agents', 'coach-manager.md'), '# leftover\n');
      writeTextFile(path.join(proj, '.codex', 'agents', 'coach-manager.toml'), 'developer_instructions = "x"\n');
      writeTextFile(path.join(proj, 'specs', 'active', 'f1', 'milestone.md'), '# m\n');

      const res = runNode(
        path.join(kitSource, 'kit', 'tools', 'continue.mjs'),
        ['clean-check', '--target', proj, '--json'],
        kitSource,
        { expectFailure: true }
      );
      const json = parseJsonStrict(res.stdout, 'clean-check leftover detection');
      assert.equal(json.clean, false);
      assert.ok(Array.isArray(json.findings) && json.findings.length >= 4);
      const findingStrings = json.findings.map((f) =>
        normalizeSlash(typeof f === 'string' ? f : (f && (f.path || f.file)) || JSON.stringify(f))
      );
      for (const expectedRef of ['coach-manager.md', 'coach-manager.toml', 'milestone.md']) {
        assert.ok(
          findingStrings.some((s) => s.includes(expectedRef)),
          `Expected clean-check findings to reference ${expectedRef}, got: ${JSON.stringify(findingStrings)}`
        );
      }
    });
  });

  add('T2-F6-05', 2, 'F6', 'continue.mjs shell-off --archive-dir cleanly removes kit and archives specs/.dev-coach', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'src/main.js': 'export const ok = true;\n' });
      const archiveDir = path.join(tmp, 'external-archive');

      bootstrapRepo(kitSource, proj, { agents: ['cursor', 'codex'] });
      runTool(proj, 'continue.mjs', ['mode', '--target', proj, '--set', 'stealth', '--json']);
      runTool(proj, 'progress.mjs', ['init-config', '--mode', 'stealth', '--json']);
      writeSpecStages(proj, 'archived-work', { briefApproved: true, category: 'non-ui', prototypeApproved: true });

      const shellRes = runNode(
        path.join(kitSource, 'kit', 'tools', 'continue.mjs'),
        ['shell-off', '--target', proj, '--archive-dir', archiveDir, '--json'],
        kitSource
      );
      const json = parseJsonStrict(shellRes.stdout, 'shell-off --archive-dir');
      assert.equal(json.ok, true);
      assert.equal(json.clean, true);
      assert.ok(fs.existsSync(archiveDir), 'Archive dir must exist');
      assert.ok(fs.existsSync(path.join(proj, 'src', 'main.js')), 'User source must survive');

      const verifyClean = runNode(
        path.join(kitSource, 'kit', 'tools', 'continue.mjs'),
        ['clean-check', '--target', proj, '--json'],
        kitSource
      );
      assert.equal(parseJsonStrict(verifyClean.stdout).clean, true);
    });
  });

  // =========================================================================
  // TIER 3 — Cross-Feature Pairwise Combinations (6 tests: T3-01 .. T3-06)
  // =========================================================================

  add('T3-01', 3, 'Pairwise', 'Full deployed lifecycle chain: bootstrap -> doctor -> config -> brief..apply -> progress', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# lifecycle\n' });
      bootstrapRepo(kitSource, proj, { agents: ['cursor', 'codex'], projectName: 'ChainApp' });

      assert.equal(parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout).ok, true);
      runTool(proj, 'progress.mjs', [
        'init-config', '--mode', 'managed', '--category', 'ui', '--manager', 'true', '--sync', 'wave', '--project-name', 'ChainApp', '--json',
      ]);

      writeSpecStages(proj, 'chain-feat', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });

      for (const stage of ['brief', 'prototype', 'architecture', 'milestone', 'apply']) {
        const res = runTool(proj, 'spec-check.mjs', ['chain-feat', '--stage', stage, '--json']);
        assert.equal(parseJsonStrict(res.stdout, `chain ${stage}`).ok, true);
      }

      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'chain-feat',
        '--id', 'M1',
        '--title', 'Chain Milestone',
        '--waves', '2',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'UI', wave: 1 }, { id: 'T2', title: 'Wire', wave: 2 }]),
        '--json',
      ]);
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T2', '--status', 'done', '--json']);
      const st = parseJsonStrict(runTool(proj, 'progress.mjs', ['status', '--json']).stdout);
      const mp = st.milestoneProgress && typeof st.milestoneProgress === 'object' ? st.milestoneProgress : st;
      assert.equal(mp.completionPercent, 100);
    });
  });

  add('T3-02', 3, 'Pairwise', 'board.mjs stage progression tracks spec-check stages & progress.mjs from 1 to 6', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# board-stages\n' });
      bootstrapRepo(kitSource, proj);
      runTool(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);

      const activeDir = writeSpecStages(proj, 'staged-feat', {
        briefApproved: false,
        category: 'non-ui',
        includePrototype: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });

      await withBoardServer(proj, async ({ port }) => {
        const fetchStatus = async () => parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body);

        const s0 = await fetchStatus();
        assert.equal(s0.stage, 1, 'Expected exact stage 1 when brief.md is pending');
        assert.deepEqual(s0.gates, {
          brief: false,
          prototype: false,
          architecture: false,
          milestone: false,
          apply: false,
        });

        writeSpecStages(proj, 'staged-feat', {
          briefApproved: true,
          category: 'non-ui',
          includePrototype: false,
          includeArchitecture: false,
          includeMilestone: false,
          includePlan: false,
          createChanges: false,
        });
        const s1 = await fetchStatus();
        assert.equal(s1.stage, 2, 'Expected exact stage 2 when brief is approved and prototype is missing');
        assert.deepEqual(s1.gates, {
          brief: true,
          prototype: false,
          architecture: false,
          milestone: false,
          apply: false,
        });

        writeSpecStages(proj, 'staged-feat', {
          briefApproved: true,
          category: 'non-ui',
          prototypeApproved: true,
          includeArchitecture: false,
          includeMilestone: false,
          includePlan: false,
          createChanges: false,
        });
        const s2 = await fetchStatus();
        assert.equal(s2.stage, 3, 'Expected exact stage 3 when prototype is approved and architecture is missing');
        assert.deepEqual(s2.gates, {
          brief: true,
          prototype: true,
          architecture: false,
          milestone: false,
          apply: false,
        });

        writeSpecStages(proj, 'staged-feat', {
          briefApproved: true,
          category: 'non-ui',
          prototypeApproved: true,
          architectureApproved: true,
          includeMilestone: false,
          includePlan: false,
          createChanges: false,
        });
        const s3 = await fetchStatus();
        assert.equal(s3.stage, 4, 'Expected exact stage 4 when architecture is approved and milestone is missing');
        assert.deepEqual(s3.gates, {
          brief: true,
          prototype: true,
          architecture: true,
          milestone: false,
          apply: false,
        });

        writeSpecStages(proj, 'staged-feat', {
          briefApproved: true,
          category: 'non-ui',
          prototypeApproved: true,
          architectureApproved: true,
          milestoneApproved: true,
          planWithSlices: true,
          createChanges: true,
        });
        runTool(proj, 'progress.mjs', [
          'init-milestone',
          '--slug', 'staged-feat',
          '--id', 'M1',
          '--title', 'Dev Stage',
          '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Impl', wave: 1 }]),
          '--json',
        ]);
        runTool(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'in_progress', '--json']);
        const s5 = await fetchStatus();
        assert.equal(s5.stage, 5, 'Expected exact stage 5 during active milestone execution');
        assert.deepEqual(s5.gates, {
          brief: true,
          prototype: true,
          architecture: true,
          milestone: true,
          apply: true,
        });

        runTool(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
        const archiveDest = path.join(proj, 'specs', 'archive', 'staged-feat');
        fs.mkdirSync(path.dirname(archiveDest), { recursive: true });
        fs.renameSync(activeDir, archiveDest);
        const s6 = await fetchStatus();
        assert.equal(s6.stage, 6, 'Expected exact stage 6 after archiving completed milestone');
      });
    });
  });

  add('T3-03', 3, 'Pairwise', 'Legacy .codex/config.toml + update.mjs + doctor.mjs --fix-codex + doctor.mjs --json chain', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const { workCopy, bareUrl } = createCopySourceAndBareRemote(kitSource, tmp);
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      bootstrapRepo(workCopy, proj, { agents: ['codex'], source: bareUrl, branch: 'main' });

      writeTextFile(
        path.join(proj, '.codex', 'config.toml'),
        'model = "gpt-5.4"\napproval_policy = "on-request"\nsandbox_mode = "workspace-write"\n[features]\nmulti_agent = true\n[agents]\nmax_concurrent_threads_per_session = 4\n'
      );

      pushCommitToBareRemote(workCopy, 'README.md', `${readTextFile(path.join(workCopy, 'README.md'))}\n<!-- v2 -->\n`, 'v2');
      runToolRaw(proj, 'update.mjs', ['apply', '--json']);
      runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const finalDoc = parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout);
      assert.equal(finalDoc.ok, true);
      const toml = readTextFile(path.join(proj, '.codex', 'config.toml'));
      assert.ok(toml.includes('model = "gpt-5.4"'));
      assert.match(toml, /max_depth\s*=\s*2\b/);
    });
  });

  add('T3-04', 3, 'Pairwise', 'checkpoint.mjs interleaved with progress.mjs preserves runtime JSON across rollback', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'src/calc.js': 'export const x = 1;\n' });
      bootstrapRepo(kitSource, proj);

      runTool(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);
      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'cp-pair',
        '--id', 'M1',
        '--title', 'Pair',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'A', wave: 1 }, { id: 'T2', title: 'B', wave: 2 }]),
        '--json',
      ]);

      const cp1 = parseJsonStrict(runTool(proj, 'checkpoint.mjs', ['save', 'cp1', '--json']).stdout);
      const cp1Id = cp1.checkpoint ? cp1.checkpoint.id : cp1.id;

      writeTextFile(path.join(proj, 'src/calc.js'), 'export const x = 2;\n');
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
      runTool(proj, 'progress.mjs', ['checkpoint', '--label', 'cp1-progress', '--task-id', 'T1', '--json']);
      runTool(proj, 'checkpoint.mjs', ['save', 'cp2', '--json']);

      writeTextFile(path.join(proj, 'src/calc.js'), 'export const x = 999;\n');
      runTool(proj, 'progress.mjs', ['alert', '--level', 'breaker', '--message', 'bad branch', '--json']);
      runTool(proj, 'checkpoint.mjs', ['restore', cp1Id]);

      assert.equal(normLf(readTextFile(path.join(proj, 'src/calc.js'))), 'export const x = 1;\n');
      const st = parseJsonStrict(runTool(proj, 'progress.mjs', ['status', '--json']).stdout);
      const mp = st.milestoneProgress && typeof st.milestoneProgress === 'object' ? st.milestoneProgress : st;
      assert.equal(mp.completionPercent, 50);
      assert.ok(mp.alerts.some((a) => a.level === 'breaker' && a.message === 'bad branch'));

      await withBoardServer(proj, async ({ port }) => {
        const badSave = await httpRequest(port, 'POST', '/api/checkpoint/save', { label: '   ' });
        assert.equal(badSave.status, 400, 'Empty checkpoint label via POST /api/checkpoint/save should return 400');

        writeTextFile(path.join(proj, 'src/calc.js'), 'export const x = 3;\n');
        const okSave = await httpRequest(port, 'POST', '/api/checkpoint/save', { label: 'board-api-cp' });
        assert.equal(okSave.status, 200, `Expected 200 from POST /api/checkpoint/save, got ${okSave.status}: ${okSave.body}`);
        const savedJson = parseJsonStrict(okSave.body, 'POST /api/checkpoint/save');
        assert.equal(savedJson.ok, true);
        assert.ok(
          savedJson.status && Array.isArray(savedJson.status.checkpoints) &&
            savedJson.status.checkpoints.some((c) => c.label === 'board-api-cp'),
          'POST /api/checkpoint/save response missing newly saved checkpoint'
        );

        const afterStatus = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body, 'GET /api/status after save');
        assert.ok(afterStatus.checkpoints.some((c) => c.label === 'board-api-cp'));
      });
    });
  });

  add('T3-05', 3, 'Pairwise', 'Cursor-only vs Codex-only deployment functional parity across doctor, spec-check, progress', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const cProj = createGitRepo(path.join(tmp, 'cursor-proj'), { 'README.md': '# c\n' });
      const xProj = createGitRepo(path.join(tmp, 'codex-proj'), { 'README.md': '# x\n' });

      bootstrapRepo(kitSource, cProj, { agents: ['cursor'], projectName: 'ParityApp' });
      bootstrapRepo(kitSource, xProj, { agents: ['codex'], projectName: 'ParityApp' });

      for (const dir of [cProj, xProj]) {
        assert.equal(parseJsonStrict(runTool(dir, 'doctor.mjs', ['--json']).stdout).ok, true);
        runTool(dir, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);
        writeSpecStages(dir, 'parity-feat', {
          briefApproved: true,
          category: 'non-ui',
          prototypeApproved: true,
          architectureApproved: true,
          milestoneApproved: true,
          planWithSlices: true,
          createChanges: true,
        });
        assert.equal(parseJsonStrict(runTool(dir, 'spec-check.mjs', ['parity-feat', '--stage', 'apply', '--json']).stdout).ok, true);
        runTool(dir, 'progress.mjs', [
          'init-milestone',
          '--slug', 'parity-feat',
          '--id', 'M1',
          '--title', 'Parity',
          '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Done', wave: 1 }]),
          '--json',
        ]);
        runTool(dir, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
        const mp = parseJsonStrict(readTextFile(path.join(dir, '.dev-coach', 'milestone-progress.json')));
        assert.equal(mp.completionPercent, 100);
      }
    });
  });

  add('T3-06', 3, 'Pairwise', 'spec-check + flat-fallback + breaker alert exposed accurately via board.mjs /api/status', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# fallback-board\n' });
      bootstrapRepo(kitSource, proj);

      writeSpecStages(proj, 'fb-board', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });
      assert.equal(parseJsonStrict(runTool(proj, 'spec-check.mjs', ['fb-board', '--stage', 'apply', '--json']).stdout).ok, true);

      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'fb-board',
        '--id', 'M1',
        '--title', 'Fallback Board',
        '--mode', 'flat-fallback',
        '--fallback-reason', 'host depth limit',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Login UI', wave: 1 }]),
        '--json',
      ]);
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'blocked', '--notes', '3 rounds failed', '--json']);
      runTool(proj, 'progress.mjs', ['alert', '--level', 'breaker', '--message', 'wave 1 halted', '--json']);

      await withBoardServer(proj, async ({ port }) => {
        const snap = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body);
        assert.equal(snap.milestoneProgress.executionMode, 'flat-fallback');
        assert.ok(snap.milestoneProgress.alerts.some((a) => a.level === 'breaker' && a.message === 'wave 1 halted'));
        assert.ok(snap.milestoneProgress.tasks.some((t) => t.id === 'T1' && t.status === 'blocked'));
      });
    });
  });

  // =========================================================================
  // TIER 4 — Real-World Application Scenarios (5 scenarios: T4-01 .. T4-05)
  // =========================================================================

  add('T4-01', 4, 'Scenario', 'Scenario A: Brand-new UI web app (/dc-init -> UI prototype iteration -> arch -> milestone -> multi-wave -> archive)', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'ui-webapp'), { 'README.md': '# WebTodo\n' });
      bootstrapRepo(kitSource, proj, { agents: ['cursor', 'codex'], projectName: 'WebTodo' });

      assert.equal(parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout).ok, true);
      runTool(proj, 'progress.mjs', [
        'init-config',
        '--mode', 'managed',
        '--category', 'ui',
        '--manager', 'true',
        '--sync', 'wave',
        '--project-name', 'WebTodo',
        '--project-type', 'new',
        '--json',
      ]);

      const specDir = writeSpecStages(proj, 'todo-mvp', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: false,
        prototypeHtmlContent: '<!doctype html><html><body><h1>Todo v1</h1></body></html>',
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      assert.equal(
        parseJsonStrict(runTool(proj, 'spec-check.mjs', ['todo-mvp', '--stage', 'prototype', '--json'], { expectFailure: true }).stdout).ok,
        false
      );

      writeTextFile(path.join(specDir, 'prototype.md'), '# 原型: todo-mvp\n\n项目类型: 界面类\n状态: 已确认\n\n- 确认版交互布局\n');
      writeTextFile(path.join(specDir, 'prototype.html'), '<!doctype html><html><body><h1>Todo v2</h1><button>Add</button></body></html>');
      assert.equal(parseJsonStrict(runTool(proj, 'spec-check.mjs', ['todo-mvp', '--stage', 'prototype', '--json']).stdout).ok, true);

      writeSpecStages(proj, 'todo-mvp', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        prototypeHtmlContent: '<!doctype html><html><body><h1>Todo v2</h1><button>Add</button></body></html>',
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });
      assert.equal(parseJsonStrict(runTool(proj, 'spec-check.mjs', ['todo-mvp', '--stage', 'apply', '--json']).stdout).ok, true);

      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'todo-mvp',
        '--id', 'M1',
        '--title', 'Todo MVP',
        '--mode', 'manager-nested',
        '--waves', '2',
        '--tasks-json', JSON.stringify([
          { id: 'T1', title: 'Store', wave: 1, files: ['src/store.js'] },
          { id: 'T2', title: 'Form', wave: 1, files: ['src/form.js'] },
          { id: 'T3', title: 'AppShell', wave: 2, files: ['src/app.js'] },
        ]),
        '--json',
      ]);

      runTool(proj, 'progress.mjs', ['subagent', '--id', 'mgr-1', '--role', 'coach-manager', '--status', 'running', '--json']);
      runTool(proj, 'progress.mjs', ['subagent', '--id', 'exp-1', '--role', 'coach-explorer', '--status', 'completed', '--task-id', 'T1', '--json']);
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--owner', 'coach-worker', '--wave', '1', '--json']);
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T2', '--status', 'done', '--owner', 'coach-worker', '--wave', '1', '--json']);
      runTool(proj, 'progress.mjs', ['checkpoint', '--label', 'wave-1-done', '--task-id', 'T2', '--json']);
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T3', '--status', 'done', '--owner', 'coach-worker', '--wave', '2', '--json']);
      runTool(proj, 'progress.mjs', ['subagent', '--id', 'ver-1', '--role', 'coach-verifier', '--status', 'completed', '--task-id', 'T3', '--json']);
      runTool(proj, 'progress.mjs', ['subagent', '--id', 'mgr-1', '--role', 'coach-manager', '--status', 'completed', '--json']);

      const archiveDir = path.join(proj, 'specs', 'archive', 'todo-mvp');
      fs.mkdirSync(path.dirname(archiveDir), { recursive: true });
      fs.renameSync(specDir, archiveDir);

      await withBoardServer(proj, async ({ port }) => {
        const snap = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body);
        assert.equal(snap.stage, 6);
        assert.equal(snap.milestoneProgress.completionPercent, 100);
        assert.equal(snap.config.projectCategory, 'ui');
      });
    });
  });

  add('T4-02', 4, 'Scenario', 'Scenario B: Existing backend CLI project + legacy .codex/config.toml upgrade -> non-UI -> flat-fallback', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'cli-backend'), {
        'package.json': JSON.stringify({ name: 'log-indexer', version: '0.2.0', type: 'module' }, null, 2),
        'src/cli.js': 'console.log("indexer");\n',
        '.codex/config.toml': 'model = "gpt-5.4"\napproval_policy = "on-request"\nsandbox_mode = "workspace-write"\n[features]\nmulti_agent = true\n[agents]\nmax_concurrent_threads_per_session = 4\n',
      });

      bootstrapRepo(kitSource, proj, { agents: ['cursor', 'codex'], projectName: 'log-indexer' });
      assertDoctorFlaggedIssue(runToolRaw(proj, 'doctor.mjs', ['--json']), ['max_depth', 'coach-manager'], {
        expectCodexNestingNotReady: true,
      });

      runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      assert.equal(parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout).ok, true);
      assert.ok(readTextFile(path.join(proj, '.codex', 'config.toml')).includes('model = "gpt-5.4"'));

      runTool(proj, 'progress.mjs', [
        'init-config', '--mode', 'managed', '--category', 'non-ui', '--manager', 'true', '--sync', 'wave', '--project-type', 'existing', '--json',
      ]);
      writeSpecStages(proj, 'index-cmd', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        createPrototypeHtml: false,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });
      assert.equal(parseJsonStrict(runTool(proj, 'spec-check.mjs', ['index-cmd', '--stage', 'apply', '--json']).stdout).ok, true);

      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'index-cmd',
        '--id', 'M1',
        '--title', 'CLI Subcommand',
        '--mode', 'flat-fallback',
        '--fallback-reason', 'Cursor CLI host',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Parser', wave: 1 }]),
        '--json',
      ]);
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
      const st = parseJsonStrict(runTool(proj, 'progress.mjs', ['status', '--json']).stdout);
      const mp = st.milestoneProgress && typeof st.milestoneProgress === 'object' ? st.milestoneProgress : st;
      assert.equal(mp.executionMode, 'flat-fallback');
      assert.equal(mp.completionPercent, 100);
    });
  });

  add('T4-03', 4, 'Scenario', 'Scenario C: Cursor-only deployment + stealth mode workflow + clean shell-off', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'cursor-stealth'), { 'src/app.ts': 'export const app = 1;\n' });
      const archiveDir = path.join(tmp, 'cursor-archive');

      bootstrapRepo(kitSource, proj, { agents: ['cursor'], projectName: 'CursorStealth' });
      assert.equal(fs.existsSync(path.join(proj, '.codex')), false);

      runTool(proj, 'continue.mjs', ['mode', '--target', proj, '--set', 'stealth', '--json']);
      runTool(proj, 'progress.mjs', ['init-config', '--mode', 'stealth', '--category', 'ui', '--json']);
      writeSpecStages(proj, 'ui-widget', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
      });

      assert.equal(parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout).ok, true);
      assert.equal(runGit(['status', '--porcelain'], proj).stdout.trim(), '');

      runTool(proj, 'continue.mjs', ['clean-check', '--target', proj, '--json'], { expectFailure: true });
      const off = runNode(
        path.join(kitSource, 'kit', 'tools', 'continue.mjs'),
        ['shell-off', '--target', proj, '--archive-dir', archiveDir, '--json'],
        kitSource
      );
      assert.equal(parseJsonStrict(off.stdout).clean, true);
      assert.ok(fs.existsSync(path.join(proj, 'src', 'app.ts')));
    });
  });

  add('T4-04', 4, 'Scenario', 'Scenario D: Codex-only deployment + 3-round circuit breaker + checkpoint rollback recovery', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'codex-breaker'), { 'src/engine.js': 'export const stable = true;\n' });

      bootstrapRepo(kitSource, proj, { agents: ['codex'], projectName: 'CodexBreaker' });
      assert.equal(fs.existsSync(path.join(proj, '.cursor')), false);
      assert.match(readTextFile(path.join(proj, '.codex', 'config.toml')), /max_depth\s*=\s*2\b/);

      const cpBase = parseJsonStrict(runTool(proj, 'checkpoint.mjs', ['save', 'baseline-green', '--json']).stdout);
      const cpId = cpBase.checkpoint ? cpBase.checkpoint.id : cpBase.id;

      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'engine-fix',
        '--id', 'M1',
        '--title', 'Engine Hardening',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Fix parser', wave: 1 }]),
        '--json',
      ]);

      writeTextFile(path.join(proj, 'src/engine.js'), 'export const stable = false; // broken attempt 3\n');
      for (let round = 1; round <= 3; round += 1) {
        runTool(proj, 'progress.mjs', [
          'subagent', '--id', `wk-${round}`, '--role', 'coach-worker', '--status', 'failed', '--task-id', 'T1', '--json',
        ]);
      }
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'blocked', '--notes', '3 rounds failed', '--json']);
      runTool(proj, 'progress.mjs', ['alert', '--level', 'breaker', '--message', '3-round breaker triggered for T1', '--json']);

      runTool(proj, 'checkpoint.mjs', ['restore', cpId]);
      assert.equal(normLf(readTextFile(path.join(proj, 'src/engine.js'))), 'export const stable = true;\n');

      writeTextFile(path.join(proj, 'src/engine.js'), 'export const stable = true; // fixed cleanly\n');
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--notes', 'resolved after user confirm', '--json']);
      const st = parseJsonStrict(runTool(proj, 'progress.mjs', ['status', '--json']).stdout);
      const mp = st.milestoneProgress && typeof st.milestoneProgress === 'object' ? st.milestoneProgress : st;
      assert.equal(mp.completionPercent, 100);
      assert.ok(mp.alerts.some((a) => a.level === 'breaker'));
    });
  });

  add('T4-05', 4, 'Scenario', 'Scenario E: continue.mjs takeover + mid-milestone update.mjs upgrade + milestone resumption', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const { workCopy, bareUrl } = createCopySourceAndBareRemote(kitSource, tmp);
      const legacy = createGitRepo(path.join(tmp, 'legacy-srv'), {
        'package.json': JSON.stringify({ name: 'legacy-srv', version: '1.0.0' }, null, 2),
        'server.js': 'export function start() { return 42; }\n',
      });
      const proj = path.join(tmp, 'taken-srv');

      const takeRes = runNode(
        path.join(workCopy, 'kit', 'tools', 'continue.mjs'),
        ['takeover', '--source', legacy, '--target', proj, '--direction', '补齐日志导出', '--skip-probe', '--json'],
        workCopy
      );
      const takeJson = parseJsonStrict(takeRes.stdout, 'takeover');
      assert.equal(takeJson.ok, true);

      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', takeJson.specsSlug,
        '--id', 'M1',
        '--title', 'Takeover M1',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Audit', wave: 1 }, { id: 'T2', title: 'Export', wave: 2 }]),
        '--json',
      ]);
      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);

      pushCommitToBareRemote(workCopy, 'README.md', `${readTextFile(path.join(workCopy, 'README.md'))}\n<!-- mid-milestone -->\n`, 'mid-milestone patch');
      const upRes = runTool(proj, 'update.mjs', ['apply', '--source', bareUrl, '--branch', 'main', '--json']);
      assert.equal(parseJsonStrict(upRes.stdout, 'mid-milestone update').ok, true);

      const midStatus = parseJsonStrict(runTool(proj, 'progress.mjs', ['status', '--json']).stdout);
      const mpMid = midStatus.milestoneProgress && typeof midStatus.milestoneProgress === 'object' ? midStatus.milestoneProgress : midStatus;
      assert.equal(mpMid.completionPercent, 50, 'Mid-milestone progress must survive update.mjs');

      writeSpecStages(proj, takeJson.specsSlug, {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });
      assert.equal(parseJsonStrict(runTool(proj, 'spec-check.mjs', [takeJson.specsSlug, '--stage', 'apply', '--json']).stdout).ok, true);

      runTool(proj, 'progress.mjs', ['update-task', '--id', 'T2', '--status', 'done', '--json']);
      const endStatus = parseJsonStrict(runTool(proj, 'progress.mjs', ['status', '--json']).stdout);
      const mpEnd = endStatus.milestoneProgress && typeof endStatus.milestoneProgress === 'object' ? endStatus.milestoneProgress : endStatus;
      assert.equal(mpEnd.completionPercent, 100);
      assert.equal(parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout).ok, true);
    });
  });

  // =========================================================================
  // TIER 5 — Adversarial & Concurrency Hardening Tests (T5-01 .. T5-05)
  // =========================================================================

  add('T5-01', 5, 'F5', 'Concurrent progress.mjs updates (10x update-task + subagent + checkpoint) preserve all state without lost updates', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# concurrent\n' });
      bootstrapRepo(kitSource, proj);

      const tasks = Array.from({ length: 10 }, (_, idx) => ({
        id: `T${idx + 1}`,
        title: `Concurrent task ${idx + 1}`,
        wave: 1,
      }));
      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'concurrent-m1',
        '--id', 'M1',
        '--title', 'Concurrency Hardening',
        '--waves', '1',
        '--tasks-json', JSON.stringify(tasks),
        '--json',
      ]);

      const progressScript = toolPath(proj, 'progress.mjs');
      const jobs = [];
      for (let i = 1; i <= 10; i += 1) {
        jobs.push(
          spawnNodeAsync(progressScript, ['update-task', '--id', `T${i}`, '--status', 'done', '--json'], proj)
        );
      }
      for (let i = 1; i <= 5; i += 1) {
        jobs.push(
          spawnNodeAsync(
            progressScript,
            ['subagent', '--id', `wk-${i}`, '--role', 'coach-worker', '--status', 'completed', '--task-id', `T${i}`, '--json'],
            proj
          )
        );
        jobs.push(
          spawnNodeAsync(
            progressScript,
            ['checkpoint', '--label', `cp-${i}`, '--task-id', `T${i}`, '--json'],
            proj
          )
        );
      }

      const outcomes = await Promise.all(jobs);
      for (const out of outcomes) {
        assert.equal(out.status, 0, `Concurrent progress.mjs failed: ${out.combined}`);
        const parsed = parseJsonStrict(out.stdout, 'concurrent progress.mjs');
        assert.equal(parsed.ok, true);
      }

      const st = parseJsonStrict(runTool(proj, 'progress.mjs', ['status', '--json']).stdout, 'final concurrent status');
      const doneCount = st.tasks.filter((t) => t && t.status === 'done').length;
      assert.equal(doneCount, 10, `Expected 10/10 done tasks, got ${doneCount}`);
      assert.equal(st.completionPercent, 100);
      assert.equal(st.subagents.length, 5, `Expected 5 subagents, got ${st.subagents.length}`);
      assert.equal(st.checkpoints.length, 5, `Expected 5 checkpoints, got ${st.checkpoints.length}`);
    });
  });

  add('T5-02', 5, 'F2', 'spec-check.mjs & board.mjs block conflicting/fenced status, empty milestone sections, EISDIR, UI order violation, and support --port=N', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# gates-adv\n' });
      bootstrapRepo(kitSource, proj);

      // 1. Conflicting status lines
      const featConflict = writeSpecStages(proj, 'adv-conflict', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      writeTextFile(
        path.join(featConflict, 'prototype.md'),
        '# 原型\n\n- 项目类型: 非界面类\n- 状态: 待确认\n\n## 补充\n- 状态: 已确认\n'
      );
      const conflictRes = runTool(proj, 'spec-check.mjs', ['adv-conflict', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      const conflictJson = parseJsonStrict(conflictRes.stdout, 'conflicting status');
      assert.equal(conflictJson.ok, false);
      assert.equal(conflictJson.features[0].gates.prototype, false);

      // 2. Fenced markdown code block bypass (``` and ~~~)
      writeTextFile(
        path.join(featConflict, 'prototype.md'),
        [
          '# 原型',
          '',
          '- 项目类型: 非界面类',
          '- 状态: 待确认',
          '',
          '```markdown',
          '- 状态: 已确认',
          '```',
          '',
          '~~~markdown',
          '- 状态: 已确认',
          '~~~',
          '',
        ].join('\n')
      );
      const fencedRes = runTool(proj, 'spec-check.mjs', ['adv-conflict', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(fencedRes.stdout, 'fenced bypass').ok, false);

      // board.mjs /api/status must match spec-check (stage 2, gates.prototype === false)
      await withBoardServer(proj, async ({ port }) => {
        const snap = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body, 'board fenced check');
        assert.equal(snap.gates.prototype, false, 'board.mjs must not treat fenced 已确认 as approved');
        assert.equal(snap.stage, 2, 'board.mjs stage must stay at 2');
      });

      // 3. UI prototype.html directory (EISDIR protection) & missing prototype.html + approved architecture order violation
      const uiDir = writeSpecStages(proj, 'adv-ui-dir', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        createPrototypeHtml: false,
        architectureApproved: true,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      const missingHtmlOrder = runTool(proj, 'spec-check.mjs', ['adv-ui-dir', '--json'], { expectFailure: true });
      const missingHtmlJson = parseJsonStrict(missingHtmlOrder.stdout, 'ui missing html order violation');
      assert.equal(missingHtmlJson.ok, false);
      assert.ok(
        missingHtmlJson.features[0].orderViolations.length > 0,
        'Expected orderViolations when architecture is approved without UI prototype.html'
      );

      fs.mkdirSync(path.join(uiDir, 'prototype.html'), { recursive: true });
      const eisdirRes = runTool(proj, 'spec-check.mjs', ['adv-ui-dir', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      const eisdirJson = parseJsonStrict(eisdirRes.stdout, 'prototype.html directory structured error');
      assert.equal(eisdirJson.ok, false);
      assert.ok(
        eisdirJson.features[0].errors.some((e) => e.includes('prototype.html') && e.includes('目录')),
        `Expected structured directory error for prototype.html/, got: ${JSON.stringify(eisdirJson.features[0].errors)}`
      );

      // Clean up adv-ui-dir and test empty milestone sections
      fs.rmSync(uiDir, { recursive: true, force: true });
      const emptyMsDir = writeSpecStages(proj, 'adv-empty-ms', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        includePlan: false,
        createChanges: false,
      });
      writeTextFile(
        path.join(emptyMsDir, 'milestone.md'),
        '# 里程碑 M1\n\n- 状态: 已确认\n\n## 本里程碑解决的需求\n\n## 本里程碑开启的开发任务\n'
      );
      const emptyMsRes = runTool(proj, 'spec-check.mjs', ['adv-empty-ms', '--stage', 'milestone', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(emptyMsRes.stdout, 'empty milestone sections').ok, false);

      // 4. board.mjs --port=invalid, --port=<N>, multi-active slug match & clamped progress bar
      const badPortRes = runTool(proj, 'board.mjs', ['--port=invalid'], { expectFailure: true });
      assert.ok(
        badPortRes.combined.includes('无效端口号'),
        `Expected 无效端口号 error for --port=invalid, got: ${badPortRes.combined}`
      );
      assert.ok(!badPortRes.combined.includes('未知参数'));

      writeSpecStages(proj, 'z-target-slug', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });
      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'z-target-slug',
        '--id', 'M1',
        '--title', 'Target Slug',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'X', wave: 1 }]),
        '--json',
      ]);
      const mpPath = path.join(proj, '.dev-coach', 'milestone-progress.json');
      const mpObj = JSON.parse(readTextFile(mpPath));
      mpObj.completionPercent = 250;
      mpObj.totalWaves = 2;
      mpObj.currentWave = 99;
      writeTextFile(mpPath, JSON.stringify(mpObj, null, 2));

      const eqPort = await probeFreePort();
      const boardChild = spawn(process.execPath, [toolPath(proj, 'board.mjs'), `--port=${eqPort}`], {
        cwd: proj,
        env: baseProcessEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      try {
        await new Promise((resolve, reject) => {
          let out = '';
          const timer = setTimeout(() => reject(new Error(`--port=${eqPort} startup timeout:\n${out}`)), 8000);
          boardChild.stdout.on('data', (c) => {
            out += c.toString('utf8');
            if (out.includes('按 Ctrl+C 可关闭面板。')) {
              clearTimeout(timer);
              resolve();
            }
          });
          boardChild.stderr.on('data', (c) => {
            out += c.toString('utf8');
          });
          boardChild.on('exit', (code) => {
            clearTimeout(timer);
            reject(new Error(`board --port=${eqPort} exited early (${code}):\n${out}`));
          });
        });

        const snapRes = await httpRequest(eqPort, 'GET', '/api/status');
        assert.equal(snapRes.status, 200);
        const snap = parseJsonStrict(snapRes.body, '--port=N status');
        assert.equal(snap.activeChange.slug, 'z-target-slug', 'Primary activeChange should match milestoneProgress.slug');
        assert.equal(snap.stage, 5, 'Primary stage should follow matched z-target-slug');
        assert.equal(snap.milestoneProgress.completionPercent, 100, 'completionPercent must be clamped to [0, 100]');
        assert.equal(snap.milestoneProgress.totalWaves, 2, 'totalWaves should remain 2');
        assert.equal(snap.milestoneProgress.currentWave, 2, 'currentWave 99 must be clamped to totalWaves (2)');
      } finally {
        await killProcessTree(boardChild);
      }
    });
  });

  add('T5-03', 5, 'F1', 'doctor.mjs & progress.mjs handle TOML multiline strings, non-strict ints, quoted headers, inline tables, dotted keys, and \\" # comments', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# toml-adv\n' });
      bootstrapRepo(kitSource, proj, { agents: ['codex'] });
      const tomlPath = path.join(proj, '.codex', 'config.toml');

      // 1. Single-quoted multiline string shadowing (no real [agents])
      writeTextFile(
        tomlPath,
        [
          'doc = \'\'\'',
          '[features]',
          'multi_agent_v2 = true',
          '[agents]',
          'max_depth = 2',
          'max_concurrent_threads_per_session = 6',
          '[agents.coach-manager]',
          '\'\'\'',
          '',
        ].join('\n')
      );
      const docSingle = parseJsonStrict(runToolRaw(proj, 'doctor.mjs', ['--json']).stdout, 'doctor multiline single');
      assert.equal(docSingle.codexNesting.nestingReady, false);
      assert.equal(docSingle.codexNesting.hasCoachManager, false);
      const cfgSingle = parseJsonStrict(runTool(proj, 'progress.mjs', ['get-config', '--json']).stdout, 'progress multiline single');
      assert.equal(cfgSingle.codexNesting.managerConfigured, false);
      assert.equal(cfgSingle.codexNesting.maxDepth, null);

      // 2. Non-strict int rejection (2xyz, 6abc)
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'multi_agent_v2 = true',
          '[agents]',
          'max_concurrent_threads_per_session = 6abc',
          'max_depth = 2xyz',
          '[agents.coach-manager]',
          'config_file = ".codex/agents/coach-manager.toml"',
          '',
        ].join('\n')
      );
      const docBadInt = parseJsonStrict(runToolRaw(proj, 'doctor.mjs', ['--json']).stdout, 'doctor bad int');
      assert.equal(docBadInt.codexNesting.maxDepth, null);
      assert.equal(docBadInt.codexNesting.maxConcurrentThreads, null);
      assert.equal(docBadInt.codexNesting.nestingReady, false);

      // 3. Double-quoted multiline shadowing + escaped backslash comment preservation in --fix-codex
      writeTextFile(
        tomlPath,
        [
          'notes = """',
          '[agents]',
          'max_depth = 2',
          'max_concurrent_threads_per_session = 6',
          '"""',
          '',
          '[features]',
          'multi_agent = "bad\\\\" # keep comment',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 4',
          'max_depth = 1',
          '',
        ].join('\n')
      );
      runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedToml = readTextFile(tomlPath);
      assert.ok(fixedToml.includes('multi_agent_v2 = true # keep comment'), `Expected preserved comment in:\n${fixedToml}`);
      const docAfterFix = parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout, 'doctor after fix');
      assert.equal(docAfterFix.codexNesting.nestingReady, true);
      assert.equal(docAfterFix.codexNesting.maxDepth, 2);
      assert.equal(docAfterFix.codexNesting.maxConcurrentThreads, 6);
      parseTomlViaPython(tomlPath, 'T5-03 case 3');

      // 4. Quoted table header [agents."coach-manager"]
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'multi_agent_v2 = true',
          '[agents]',
          'max_concurrent_threads_per_session = 6',
          'max_depth = 2',
          '[agents."coach-manager"]',
          'config_file = "agents/coach-manager.toml"',
          '',
        ].join('\n')
      );
      const docQuoted = parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout, 'doctor quoted header');
      assert.equal(docQuoted.codexNesting.hasCoachManager, true);
      assert.equal(docQuoted.codexNesting.nestingReady, true);

      // 5. Top-level inline tables & --fix-codex avoiding duplicate [agents]
      writeTextFile(
        tomlPath,
        [
          'features = { multi_agent_v2 = true }',
          'agents = { max_depth = 2, max_concurrent_threads_per_session = 6, coach-manager = { config_file = "agents/coach-manager.toml" } }',
          '',
        ].join('\n')
      );
      const docInline = parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout, 'doctor inline table');
      assert.equal(docInline.codexNesting.nestingReady, true);
      assert.equal(docInline.codexNesting.maxDepth, 2);
      assert.equal(docInline.codexNesting.maxConcurrentThreads, 6);
      assert.equal(docInline.codexNesting.hasCoachManager, true);

      writeTextFile(tomlPath, 'agents = { max_depth = 1 }\n');
      runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedInline = readTextFile(tomlPath);
      assert.equal(fixedInline.includes('agents = {'), false, 'Inline agents table should be expanded cleanly');
      assert.equal((fixedInline.match(/^\[agents\]$/gm) || []).length, 1, 'Must not create duplicate [agents] sections');
      assert.equal(parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout).codexNesting.nestingReady, true);
      parseTomlViaPython(tomlPath, 'T5-03 case 5');

      // 6. P1.2b: Top-level inline agents before root keys preserves root scope
      writeTextFile(
        tomlPath,
        [
          'agents = { max_depth = 1 }',
          'approval_policy = "on-request"',
          'sandbox_mode = "workspace-write"',
          '[features]',
          'multi_agent = true',
          '',
        ].join('\n')
      );
      runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedP12b = readTextFile(tomlPath);
      const firstHeaderIdx = fixedP12b.search(/^\[/m);
      assert.ok(firstHeaderIdx > 0, `Expected root keys before first [table] in:\n${fixedP12b}`);
      const rootSlice = fixedP12b.slice(0, firstHeaderIdx);
      assert.ok(rootSlice.includes('approval_policy = "on-request"'), `approval_policy escaped root scope:\n${fixedP12b}`);
      assert.ok(rootSlice.includes('sandbox_mode = "workspace-write"'), `sandbox_mode escaped root scope:\n${fixedP12b}`);
      assert.equal(fixedP12b.includes('agents = {'), false);
      const parsedP12b = parseTomlViaPython(tomlPath, 'T5-03 P1.2b');
      if (parsedP12b) {
        assert.equal(parsedP12b.approval_policy, 'on-request');
        assert.equal(parsedP12b.sandbox_mode, 'workspace-write');
        assert.equal(parsedP12b.agents.max_depth, 2);
        assert.equal(parsedP12b.agents.max_concurrent_threads_per_session, 6);
        assert.equal(parsedP12b.features.multi_agent_v2, true);
      }
      assert.equal(parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout).codexNesting.nestingReady, true);

      // 7. P1.7: Adjacent multiline top-level inline tables features = {...} + agents = {...}
      writeTextFile(
        tomlPath,
        [
          'features = {',
          '  multi_agent = true, # ok',
          '}',
          'agents = {',
          '  max_depth = 1,',
          '  max_concurrent_threads_per_session = 4,',
          '  coach-manager = { config_file = ".codex/agents/coach-manager.toml" },',
          '}',
          '',
        ].join('\n')
      );
      runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedP17 = readTextFile(tomlPath);
      assert.equal(fixedP17.includes('features = {'), false);
      assert.equal(fixedP17.includes('agents = {'), false);
      assert.equal((fixedP17.match(/^\[features\]$/gm) || []).length, 1);
      assert.equal((fixedP17.match(/^\[agents\]$/gm) || []).length, 1);
      assert.equal((fixedP17.match(/^\[agents\.coach-manager\]$/gm) || []).length, 1);
      const parsedP17 = parseTomlViaPython(tomlPath, 'T5-03 P1.7');
      if (parsedP17) {
        assert.equal(parsedP17.features.multi_agent_v2, true);
        assert.equal(parsedP17.agents.max_depth, 2);
        assert.equal(parsedP17.agents.max_concurrent_threads_per_session, 6);
        assert.equal(parsedP17.agents['coach-manager'].config_file, 'agents/coach-manager.toml');
      }
      const docP17 = parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout);
      assert.equal(docP17.codexNesting.nestingReady, true);
      assert.equal(docP17.codexNesting.maxDepth, 2);

      // 8. P1.3: Inline coach-manager = { ... } inside [agents] must not emit duplicate [agents.coach-manager]
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'multi_agent = true',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 4',
          'max_depth = 1',
          'coach-manager = { config_file = ".codex/agents/coach-manager.toml" }',
          '',
        ].join('\n')
      );
      runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedP13 = readTextFile(tomlPath);
      assert.equal((fixedP13.match(/^\[agents\.coach-manager\]$/gm) || []).length, 0, `Unexpected duplicate [agents.coach-manager] in:\n${fixedP13}`);
      const parsedP13 = parseTomlViaPython(tomlPath, 'T5-03 P1.3');
      if (parsedP13) {
        assert.equal(parsedP13.agents.max_depth, 2);
        assert.equal(parsedP13.agents.max_concurrent_threads_per_session, 6);
        assert.equal(parsedP13.agents['coach-manager'].config_file, 'agents/coach-manager.toml');
      }
      const docP13 = parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout);
      assert.equal(docP13.codexNesting.nestingReady, true);
      assert.equal(docP13.codexNesting.hasCoachManager, true);

      // 9. P1.4: Root-level dotted keys (features.*, agents.*) upgraded cleanly without duplicate declarations
      writeTextFile(
        tomlPath,
        [
          'features.multi_agent = true',
          'agents.max_concurrent_threads_per_session = 6',
          'agents.max_depth = 1',
          'agents.coach-manager.config_file = ".codex/agents/coach-manager.toml"',
          '',
        ].join('\n')
      );
      runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedP14 = readTextFile(tomlPath);
      assert.equal((fixedP14.match(/^\[features\]$/gm) || []).length, 1);
      assert.equal((fixedP14.match(/^\[agents\]$/gm) || []).length, 1);
      assert.equal((fixedP14.match(/^\[agents\.coach-manager\]$/gm) || []).length, 0, `Unexpected duplicate [agents.coach-manager] in:\n${fixedP14}`);
      const parsedP14 = parseTomlViaPython(tomlPath, 'T5-03 P1.4');
      if (parsedP14) {
        assert.equal(parsedP14.features.multi_agent_v2, true);
        assert.equal(parsedP14.agents.max_depth, 2);
        assert.equal(parsedP14.agents.max_concurrent_threads_per_session, 6);
        assert.equal(parsedP14.agents['coach-manager'].config_file, 'agents/coach-manager.toml');
      }
      const docP14 = parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout);
      assert.equal(docP14.codexNesting.nestingReady, true);
      assert.equal(docP14.codexNesting.maxDepth, 2);
      assert.equal(docP14.codexNesting.hasCoachManager, true);
      const cfgP14 = parseJsonStrict(runTool(proj, 'progress.mjs', ['get-config', '--json']).stdout);
      assert.equal(cfgP14.codexNesting.maxDepth, 2);
      assert.equal(cfgP14.codexNesting.managerConfigured, true);

      // 10. P1P: [[mcp_servers]] after [agents] must not redirect [agents].max_depth mutation into [[mcp_servers]]
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'custom_flag = true',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 6',
          '',
          '[[mcp_servers]]',
          'name = "local"',
          'max_depth = 1',
          '',
        ].join('\n')
      );
      runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const parsedP1P = parseTomlViaPython(tomlPath, 'T5-03 P1P');
      if (parsedP1P) {
        assert.equal(parsedP1P.features.multi_agent_v2, true);
        assert.equal(parsedP1P.agents.max_depth, 2);
        assert.equal(parsedP1P.mcp_servers[0].max_depth, 1, '[[mcp_servers]].max_depth must remain untouched');
      }
      const docP1P = parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout);
      assert.equal(docP1P.codexNesting.nestingReady, true);
      assert.equal(docP1P.codexNesting.maxDepth, 2);
      const cfgP1P = parseJsonStrict(runTool(proj, 'progress.mjs', ['get-config', '--json']).stdout);
      assert.equal(cfgP1P.codexNesting.maxDepth, 2);

      // 11. P1P3: [[mcp_servers]] after [features] must not redirect multi_agent_v2 insertion into [[mcp_servers]]
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'custom_flag = true',
          '',
          '[[mcp_servers]]',
          'name = "local"',
          '',
        ].join('\n')
      );
      runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const parsedP1P3 = parseTomlViaPython(tomlPath, 'T5-03 P1P3');
      if (parsedP1P3) {
        assert.equal(parsedP1P3.features.multi_agent_v2, true);
        assert.equal(parsedP1P3.mcp_servers[0].multi_agent_v2, undefined, 'multi_agent_v2 must not leak into [[mcp_servers]]');
      }

      // 12. P1P4b: [[mcp_servers]] with max_depth = 1 after valid [agents] must not poison detection
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'multi_agent_v2 = true',
          '',
          '[agents.coach-manager]',
          'config_file = "agents/coach-manager.toml"',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 6',
          'max_depth = 2',
          '',
          '[[mcp_servers]]',
          'name = "local"',
          'max_depth = 1',
          '',
        ].join('\n')
      );
      const docP1P4b = parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout);
      assert.equal(docP1P4b.codexNesting.nestingReady, true);
      assert.equal(docP1P4b.codexNesting.maxDepth, 2);
      const cfgP1P4b = parseJsonStrict(runTool(proj, 'progress.mjs', ['get-config', '--json']).stdout);
      assert.equal(cfgP1P4b.codexNesting.maxDepth, 2);
      assert.equal(cfgP1P4b.codexNesting.managerConfigured, true);

      // 13. P1B & P1L: Multiline string and multiline array values on multi_agent / max_depth replaced cleanly
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'multi_agent = """',
          'bad',
          '""" # keep-multiline',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 6',
          'max_depth = [',
          '  1,',
          '  2,',
          '] # keep-array',
          '',
        ].join('\n')
      );
      runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedP1BL = readTextFile(tomlPath);
      assert.equal((fixedP1BL.match(/^\[agents\]$/gm) || []).length, 1, `Duplicate [agents] in:\n${fixedP1BL}`);
      assert.ok(fixedP1BL.includes('multi_agent_v2 = true # keep-multiline'), `Missing preserved comment in:\n${fixedP1BL}`);
      assert.ok(fixedP1BL.includes('max_depth = 2 # keep-array'), `Missing preserved array comment in:\n${fixedP1BL}`);
      const parsedP1BL = parseTomlViaPython(tomlPath, 'T5-03 P1B/P1L');
      if (parsedP1BL) {
        assert.equal(parsedP1BL.features.multi_agent_v2, true);
        assert.equal(parsedP1BL.agents.max_depth, 2);
      }
      assert.equal(parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout).codexNesting.nestingReady, true);

      // 14. P1A: UTF-8 BOM on line-0 dotted keys must not be relocated into [agents]
      writeTextFile(tomlPath, '\uFEFFagents.max_depth = 1\nfeatures.multi_agent = true\n');
      runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedP1A = readTextFile(tomlPath);
      assert.equal(fixedP1A.includes('\uFEFF'), false, `UTF-8 BOM remained after --fix-codex:\n${fixedP1A}`);
      const parsedP1A = parseTomlViaPython(tomlPath, 'T5-03 P1A');
      if (parsedP1A) {
        assert.equal(parsedP1A.features.multi_agent_v2, true);
        assert.equal(parsedP1A.agents.max_depth, 2);
        assert.equal(parsedP1A.agents.max_concurrent_threads_per_session, 6);
      }
      assert.equal(parseJsonStrict(runTool(proj, 'doctor.mjs', ['--json']).stdout).codexNesting.nestingReady, true);
      const fixAgainP1A = parseJsonStrict(runTool(proj, 'doctor.mjs', ['--fix-codex', '--json']).stdout);
      assert.equal(fixAgainP1A.fixCodex.changed, false, 'Second --fix-codex run after BOM cleanup must be idempotent');
    });
  });

  add('T5-04', 5, 'F5', 'checkpoint.mjs excludes runtime files & .state.lock, untracks committed runtime files, preserves --json labels, and shell-off cleans exclude rules', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'src/app.js': 'export const v = 1;\n' });
      bootstrapRepo(kitSource, proj);

      // 1. Save checkpoint BEFORE init-config / init-milestone exist
      runTool(proj, 'checkpoint.mjs', ['save', 'before-runtime-files', '--json']);
      runTool(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);
      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'cp-adv',
        '--id', 'M1',
        '--title', 'CP Adv',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'A', wave: 1 }]),
        '--json',
      ]);

      const excludeText = readTextFile(path.join(proj, '.git', 'info', 'exclude'));
      for (const rel of [
        '.dev-coach/checkpoints.json',
        '.dev-coach/config.json',
        '.dev-coach/milestone-progress.json',
        '.dev-coach/.state.lock',
      ]) {
        assert.ok(excludeText.includes(rel), `.git/info/exclude missing ${rel}`);
      }
      assert.equal(runGit(['status', '--porcelain'], proj).stdout.trim(), '', 'git status must stay clean after init-config/init-milestone');

      // 2. Previously committed runtime file is cleanly untracked on checkpoint save
      runGit(['add', '-f', '.dev-coach/config.json'], proj);
      runGit(['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-m', 'accidentally track config'], proj);
      runTool(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'ui', '--json']);
      runTool(proj, 'checkpoint.mjs', ['save', 'untrack-runtime', '--json']);

      assert.equal(
        runGit(['ls-files', '--', '.dev-coach/config.json'], proj).stdout.trim(),
        '',
        '.dev-coach/config.json must be untracked after checkpoint save'
      );
      assert.equal(runGit(['status', '--porcelain'], proj).stdout.trim(), '', 'git status must be clean after untracking');
      assert.ok(fs.existsSync(path.join(proj, '.dev-coach', 'config.json')), '.dev-coach/config.json must remain on disk');

      // 3. Literal "--json" label via CLI `-- --json` and board.mjs POST /api/checkpoint/save
      writeTextFile(path.join(proj, 'src/app.js'), 'export const v = 2;\n');
      const cliLabelRes = parseJsonStrict(
        runTool(proj, 'checkpoint.mjs', ['save', '--json', '--', '--json']).stdout,
        'checkpoint save -- --json'
      );
      assert.equal(cliLabelRes.label, '--json');

      writeTextFile(path.join(proj, 'src/app.js'), 'export const v = 3;\n');
      await withBoardServer(proj, async ({ port }) => {
        const res = await httpRequest(port, 'POST', '/api/checkpoint/save', { label: '--json' });
        assert.equal(res.status, 200);
        const data = parseJsonStrict(res.body, 'POST /api/checkpoint/save --json label');
        assert.equal(data.status.checkpoints[0].label, '--json', 'board.mjs must preserve literal "--json" checkpoint label');
      });

      // 4. P4.1: .dev-coach/.state.lock on disk is excluded from git commits & cleaned up by shell-off
      writeTextFile(path.join(proj, '.dev-coach', '.state.lock'), '99999\n');
      writeTextFile(path.join(proj, 'src/app.js'), 'export const v = 4;\n');
      runTool(proj, 'checkpoint.mjs', ['save', 'with-state-lock', '--json']);
      const headFiles = runGit(['ls-tree', '-r', '--name-only', 'HEAD'], proj).stdout.split(/\r?\n/);
      assert.equal(headFiles.includes('.dev-coach/.state.lock'), false, '.dev-coach/.state.lock must never be committed to HEAD');
      assert.equal(runGit(['ls-files', '--', '.dev-coach/.state.lock'], proj).stdout.trim(), '');
      assert.equal(runGit(['status', '--porcelain'], proj).stdout.trim(), '');

      const shellOffRes = runNode(
        path.join(kitSource, 'kit', 'tools', 'continue.mjs'),
        ['shell-off', '--target', proj, '--json'],
        kitSource
      );
      const shellOffJson = parseJsonStrict(shellOffRes.stdout, 'shell-off after .state.lock');
      assert.equal(shellOffJson.ok, true);
      assert.equal(shellOffJson.clean, true);
      assert.equal(fs.existsSync(path.join(proj, '.dev-coach')), false);
      const excludeAfterOff = readTextFile(path.join(proj, '.git', 'info', 'exclude'));
      assert.equal(excludeAfterOff.includes('.dev-coach/.state.lock'), false);
    });
  });

  add('T5-05', 5, 'F5', 'progress.mjs rejects array/corrupt config pollution, enforces wave bounds against totalWaves, and board.mjs clamps non-positive wave values', async () => {
    await withTempDir(async (tmp) => {
      const kitSource = getKitSource();
      const proj = createGitRepo(path.join(tmp, 'proj'), { 'README.md': '# sanitize\n' });
      bootstrapRepo(kitSource, proj);

      // 1. Array config.json treated as non-existent
      const cfgPath = path.join(proj, '.dev-coach', 'config.json');
      writeTextFile(cfgPath, '[1, 2, 3]\n');
      const arrRes = parseJsonStrict(runTool(proj, 'progress.mjs', ['get-config', '--json']).stdout, 'array config');
      assert.equal(arrRes.exists, false);
      assert.equal(Object.prototype.hasOwnProperty.call(arrRes, '0'), false);

      // 2. Corrupt enum/number fields sanitized in get-config & init-config
      writeTextFile(
        cfgPath,
        JSON.stringify({
          mode: 'bogus',
          projectCategory: 'bogus',
          progressSync: 'bogus',
          projectType: 'bogus',
          boardAutoPollMs: -50,
        })
      );
      const stateObj = JSON.parse(readTextFile(path.join(proj, '.dev-coach', 'state.json')));
      const getSanitized = parseJsonStrict(runTool(proj, 'progress.mjs', ['get-config', '--json']).stdout, 'sanitized get-config');
      assert.equal(getSanitized.mode, 'managed');
      assert.equal(getSanitized.projectCategory, 'non-ui');
      assert.equal(getSanitized.progressSync, 'wave');
      assert.equal(getSanitized.projectType, stateObj.projectType);
      assert.equal(getSanitized.boardAutoPollMs, 2000);

      const initSanitized = parseJsonStrict(
        runTool(proj, 'progress.mjs', ['init-config', '--project-name', 'CleanApp', '--json']).stdout,
        'sanitized init-config'
      );
      assert.equal(initSanitized.mode, 'managed');
      assert.equal(initSanitized.projectCategory, 'non-ui');
      assert.equal(initSanitized.progressSync, 'wave');
      assert.equal(initSanitized.projectType, stateObj.projectType);
      assert.equal(initSanitized.boardAutoPollMs, 2000);

      // 3. Wave bound enforcement in init-milestone and update-task
      runTool(
        proj,
        'progress.mjs',
        ['init-milestone', '--slug', 'wave-bad', '--id', 'M1', '--title', 'Bad Wave', '--waves', '1', '--tasks-json', JSON.stringify([{ id: 'T1', wave: 3 }]), '--json'],
        { expectFailure: true }
      );
      runTool(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'wave-ok',
        '--id', 'M1',
        '--title', 'OK Wave',
        '--waves', '2',
        '--tasks-json', JSON.stringify([{ id: 'T1', wave: 1 }]),
        '--json',
      ]);
      runTool(
        proj,
        'progress.mjs',
        ['update-task', '--id', 'T1', '--status', 'in_progress', '--wave', '5', '--json'],
        { expectFailure: true }
      );

      // 4. P2.5: board.mjs /api/status clamps invalid/out-of-range wave numbers like progress.mjs
      const mpPath = path.join(proj, '.dev-coach', 'milestone-progress.json');
      const mpRaw = JSON.parse(readTextFile(mpPath));
      mpRaw.totalWaves = 0;
      mpRaw.currentWave = -5;
      writeTextFile(mpPath, JSON.stringify(mpRaw, null, 2));

      await withBoardServer(proj, async ({ port }) => {
        const snap = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body, 'board wave clamp');
        assert.equal(snap.milestoneProgress.totalWaves, 1);
        assert.equal(snap.milestoneProgress.currentWave, 1);
      });
    });
  });

  return tests;
}

function printHelp() {
  console.log('用法: node scripts/e2e-workflow-suite.mjs [--tier <1|2|3|4|5|all>] [--list] [--json] [--help]');
  console.log('');
  console.log('选项:');
  console.log('  --tier <1|2|3|4|5|all>  仅运行指定层级（默认 all）');
  console.log('  --list                  列出全部 76 个测试用例（不创建临时目录，不执行）');
  console.log('  --json                  输出机器可读 JSON 结果');
  console.log('  --help, -h              显示帮助并退出');
}

function parseCliArgs(argv) {
  const opts = {
    help: false,
    list: false,
    json: false,
    tier: 'all',
  };
  const validTiers = new Set(['1', '2', '3', '4', '5', 'all']);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--list') {
      opts.list = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--tier') {
      const val = argv[i + 1];
      if (!val || !validTiers.has(val)) {
        throw new Error(`无效的 --tier 参数值: ${val || '(空)'}（支持 1, 2, 3, 4, 5, all）`);
      }
      opts.tier = val;
      i += 1;
    } else if (arg.startsWith('--tier=')) {
      const val = arg.slice('--tier='.length);
      if (!validTiers.has(val)) {
        throw new Error(`无效的 --tier 参数值: ${val || '(空)'}（支持 1, 2, 3, 4, 5, all）`);
      }
      opts.tier = val;
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return opts;
}

export async function runSuite(rawArgs = process.argv.slice(2)) {
  const opts = parseCliArgs(rawArgs);
  if (opts.help) {
    printHelp();
    return 0;
  }

  let sharedKitSource = null;
  const allTests = buildTests(() => sharedKitSource);

  const selected =
    opts.tier === 'all'
      ? allTests
      : allTests.filter((t) => String(t.tier) === opts.tier);

  if (opts.list) {
    const listed = selected.map(({ id, tier, feature, title }) => ({ id, tier, feature, title }));
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, tier: opts.tier, total: listed.length, tests: listed }, null, 2));
    } else {
      console.log(`Total tests: ${listed.length} (tier: ${opts.tier})`);
      for (const t of listed) {
        console.log(`[Tier ${t.tier}] ${t.id} (${t.feature}) — ${t.title}`);
      }
    }
    return 0;
  }

  const suiteStart = Date.now();
  const sourceScratch = makeTempDir('dck-e2e-src-');
  const results = [];

  try {
    sharedKitSource = prepareCloneSource(sourceScratch);

    for (const tc of selected) {
      const start = Date.now();
      let ok = true;
      let error = null;
      try {
        await tc.fn();
      } catch (err) {
        ok = false;
        error = err && err.message ? err.message : String(err);
      }
      const durationMs = Date.now() - start;
      results.push({
        id: tc.id,
        tier: tc.tier,
        feature: tc.feature,
        title: tc.title,
        ok,
        durationMs,
        error,
      });
      if (!opts.json) {
        const icon = ok ? '✅' : '❌';
        console.log(`${icon} [T${tc.tier}] ${tc.id} (${durationMs}ms) — ${tc.title}`);
        if (!ok) {
          console.log(`   ↳ ${error.split(/\r?\n/)[0]}`);
        }
      }
    }
  } finally {
    rmDirRobust(sourceScratch);
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  const durationMs = Date.now() - suiteStart;
  const summary = {
    ok: failed === 0,
    tier: opts.tier,
    total: results.length,
    passed,
    failed,
    durationMs,
    results,
  };

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`\nSummary: ${passed}/${results.length} passed, ${failed} failed (${durationMs}ms)`);
  }

  return summary.ok ? 0 : 1;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    const entry = fs.realpathSync(path.resolve(process.argv[1]));
    const self = fs.realpathSync(__filename);
    return process.platform === 'win32'
      ? entry.toLowerCase() === self.toLowerCase()
      : entry === self;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runSuite()
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      console.error(`❌ ${err && err.message ? err.message : String(err)}`);
      process.exit(1);
    });
}
