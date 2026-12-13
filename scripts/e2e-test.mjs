#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function run(cmd, args, cwd, expectFailure = false) {
  try {
    const out = execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (expectFailure) {
      throw new Error(`期望命令失败但实际成功: ${cmd} ${args.join(' ')}`);
    }
    return out;
  } catch (err) {
    if (expectFailure) {
      return `${err.stdout || ''}\n${err.stderr || ''}`.trim();
    }
    const detail = [err.stdout, err.stderr, err.message].filter(Boolean).join('\n');
    throw new Error(`命令执行失败 (${cmd} ${args.join(' ')} in ${cwd}):\n${detail}`);
  }
}

function httpRequest(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload =
      body === undefined || body === null
        ? null
        : typeof body === 'string'
          ? body
          : JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers:
          payload !== null
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              }
            : {},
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
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function stopProcess(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      proc.kill();
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

function listenOnPort(port) {
  return new Promise((resolve, reject) => {
    const s = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('occupied');
    });
    s.once('error', reject);
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
}

async function closeServers(servers) {
  for (const s of servers) {
    if (!s) continue;
    await new Promise((resolve) => s.close(() => resolve()));
  }
}

async function reserveConsecutivePorts(startPort, count) {
  for (let base = startPort; base + count - 1 <= 65534; base += 1) {
    const held = [];
    let ok = true;
    for (let offset = 0; offset < count; offset += 1) {
      try {
        held.push({ server: await listenOnPort(base + offset), port: base + offset });
      } catch {
        ok = false;
        break;
      }
    }
    if (ok) {
      return held;
    }
    await closeServers(held.map((h) => h.server));
  }
  throw new Error(`无法找到 ${count} 个连续可用端口`);
}

async function tryOccupyPort(port) {
  try {
    const server = await listenOnPort(port);
    return { server, occupiedByUs: true };
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      return { server: null, occupiedByUs: false };
    }
    throw err;
  }
}

function startBoardServer(cwd, initialPort) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(cwd, '.dev-coach', 'scripts', 'board.mjs'), '--port', String(initialPort)],
      {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    let output = '';
    let settled = false;
    let settleTimer = null;
    const timeoutTimer = setTimeout(() => {
      if (settleTimer) clearTimeout(settleTimer);
      child.kill();
      reject(new Error(`board.mjs 启动超时，输出:\n${output}`));
    }, 8000);

    const finalize = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (settleTimer) clearTimeout(settleTimer);
      const matches = [...output.matchAll(/http:\/\/127\.0\.0\.1:(\d+)/g)];
      if (matches.length === 0) {
        child.kill();
        reject(new Error(`board.mjs 未输出启动地址，输出:\n${output}`));
        return;
      }
      resolve({
        child,
        port: Number.parseInt(matches[matches.length - 1][1], 10),
        bannerCount: matches.length,
        output,
      });
    };

    child.stdout.on('data', (chunk) => {
      output += chunk.toString('utf8');
      if (!settled && output.includes('按 Ctrl+C 可关闭面板。')) {
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(finalize, 150);
      }
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString('utf8');
    });
    child.on('exit', (code) => {
      if (settled) return;
      clearTimeout(timeoutTimer);
      if (settleTimer) clearTimeout(settleTimer);
      reject(new Error(`board.mjs 提前退出 (${code})，输出:\n${output}`));
    });
  });
}

function prepareCloneSource(tmpRoot) {
  const trackedPaths = [
    'kit',
    'qa-kit',
    'scripts',
    'docs',
    'package.json',
    'README.md',
    'BOOTSTRAP.md',
  ];
  const dirty = run('git', ['status', '--porcelain', '--', ...trackedPaths], REPO_ROOT).trim();
  if (!dirty) {
    return REPO_ROOT;
  }

  const stageRepo = path.join(tmpRoot, '_source-repo');
  fs.mkdirSync(stageRepo, { recursive: true });
  for (const rel of trackedPaths) {
    const src = path.join(REPO_ROOT, rel);
    const dest = path.join(stageRepo, rel);
    if (fs.existsSync(src)) {
      fs.cpSync(src, dest, { recursive: true });
    }
  }
  run('git', ['init'], stageRepo);
  run('git', ['add', '-A'], stageRepo);
  run(
    'git',
    ['-c', 'user.name=E2E Test', '-c', 'user.email=e2e@local', 'commit', '-m', 'E2E snapshot'],
    stageRepo
  );
  return stageRepo;
}

function verifyCommonFiles(projDir, expectedAdapters, expectedModules = ['dev', 'qa']) {
  const hasDev = expectedModules.includes('dev');
  const hasQa = expectedModules.includes('qa');

  assert.ok(fs.existsSync(path.join(projDir, 'AGENTS.md')), '缺少 AGENTS.md');
  const agentsContent = fs.readFileSync(path.join(projDir, 'AGENTS.md'), 'utf8');
  assert.equal(agentsContent.includes('<!-- dev-coach:start -->'), hasDev, 'AGENTS.md dev-coach 起始标记不符合预期');
  assert.equal(agentsContent.includes('<!-- dev-coach:end -->'), hasDev, 'AGENTS.md dev-coach 结束标记不符合预期');
  assert.equal(agentsContent.includes('<!-- qa-coach:start -->'), hasQa, 'AGENTS.md qa-coach 起始标记不符合预期');
  assert.equal(agentsContent.includes('<!-- qa-coach:end -->'), hasQa, 'AGENTS.md qa-coach 结束标记不符合预期');

  for (const rel of ['.dev-coach/state.json', '.dev-coach/manifest.json', '.dev-coach/scripts/doctor.mjs']) {
    assert.ok(fs.existsSync(path.join(projDir, rel)), `缺少部署文件: ${rel}`);
  }

  const devFiles = [
    'specs/project.md',
    'specs/current/README.md',
    'specs/active/README.md',
    'specs/archive/README.md',
    '.dev-coach/scripts/spec-check.mjs',
    '.dev-coach/scripts/checkpoint.mjs',
    '.dev-coach/scripts/board.mjs',
  ];
  for (const rel of devFiles) {
    assert.equal(fs.existsSync(path.join(projDir, rel)), hasDev, `${rel} 存在性不符合预期`);
  }

  const qaFiles = ['qa/reports/README.md', '.dev-coach/scripts/qa-check.mjs'];
  for (const rel of qaFiles) {
    assert.equal(fs.existsSync(path.join(projDir, rel)), hasQa, `${rel} 存在性不符合预期`);
  }
  if (!hasQa) {
    assert.ok(!fs.existsSync(path.join(projDir, 'qa')), '未启用 qa 时不应生成 qa 目录');
  }
  if (!hasDev) {
    assert.ok(!fs.existsSync(path.join(projDir, 'specs')), '未启用 dev 时不应生成 specs 目录');
  }

  const hasCursor = expectedAdapters.includes('cursor');
  const hasCodex = expectedAdapters.includes('codex');
  const expectedSkillCount = (hasDev ? 8 : 0) + (hasQa ? 1 : 0);

  assert.equal(fs.existsSync(path.join(projDir, '.cursor')), hasCursor, '.cursor 存在性不符合预期');
  assert.equal(fs.existsSync(path.join(projDir, '.codex')), hasCodex, '.codex 存在性不符合预期');
  if (hasCursor) {
    assert.equal(
      fs.existsSync(path.join(projDir, '.cursor/rules/dev-coach.mdc')),
      hasDev,
      'Cursor dev-coach.mdc 存在性不符合预期'
    );
    assert.equal(
      fs.existsSync(path.join(projDir, '.cursor/rules/qa-coach.mdc')),
      hasQa,
      'Cursor qa-coach.mdc 存在性不符合预期'
    );
    assert.equal(
      fs.existsSync(path.join(projDir, '.cursor/commands/ceshijiaofu.md')),
      hasQa,
      'Cursor /ceshijiaofu 命令存在性不符合预期'
    );
    assert.equal(
      fs.readdirSync(path.join(projDir, '.cursor/skills')).length,
      expectedSkillCount,
      `Cursor 技能数量应为 ${expectedSkillCount}`
    );
  }
  if (hasCodex) {
    assert.ok(fs.existsSync(path.join(projDir, '.codex/config.toml')), '缺少 Codex config.toml');
    assert.equal(
      fs.readdirSync(path.join(projDir, '.codex/skills')).length,
      expectedSkillCount,
      `Codex 技能数量应为 ${expectedSkillCount}`
    );
  }
}

async function main() {
  if (!fs.existsSync(path.join(REPO_ROOT, '.git'))) {
    throw new Error(`源仓库 ${REPO_ROOT} 尚未初始化 Git (.git 不存在)，无法执行本地 clone E2E 测试`);
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-coach-e2e-'));
  console.log(`🧪 E2E 隔离测试根目录: ${tmpRoot}`);

  try {
    const cloneSource = prepareCloneSource(tmpRoot);

    // 0. 自部署保护（含克隆自部署拦截）与非法参数校验
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', REPO_ROOT], REPO_ROOT, true);

    const kitTarget = path.join(tmpRoot, 'kit-target');
    const kitRunner = path.join(tmpRoot, 'kit-runner');
    run('git', ['clone', '--depth', '1', cloneSource, kitTarget], tmpRoot);
    run('git', ['clone', '--depth', '1', cloneSource, kitRunner], tmpRoot);
    run(process.execPath, [path.join(kitRunner, 'scripts/bootstrap.mjs'), '--target', kitTarget], tmpRoot, true);
    assert.equal(run('git', ['status', '--porcelain'], kitTarget).trim(), '', '克隆套件目录被自部署拦截后必须保持干净');
    assert.ok(!fs.existsSync(path.join(kitTarget, '.dev-coach')), '禁止在源套件克隆目录生成 .dev-coach');
    assert.ok(!fs.existsSync(path.join(kitTarget, 'AGENTS.md')), '禁止在源套件克隆目录生成 AGENTS.md');
    run(
      process.execPath,
      [path.join(kitRunner, 'scripts/bootstrap.mjs'), '--target', path.join(kitRunner, 'kit')],
      tmpRoot,
      true
    );

    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--unknown-flag'], tmpRoot, true);
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target'], tmpRoot, true);
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--agents', 'unknown'], tmpRoot, true);
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--modules', 'unknown'], tmpRoot, true);
    console.log('✅ 0. 自部署保护（含克隆自部署拦截）与 CLI 参数校验通过');

    // 1. 全新空白项目：严格按 BOOTSTRAP.md 从本地仓库 git clone 部署
    const newProj = path.join(tmpRoot, 'new-project');
    fs.mkdirSync(newProj, { recursive: true });
    run('git', ['clone', '--depth', '1', cloneSource, '.dev-coach-tmp'], newProj);
    run(process.execPath, ['.dev-coach-tmp/scripts/bootstrap.mjs', '--target', '.'], newProj);
    // 二次幂等部署仍应判定为 new 项目
    run(process.execPath, ['.dev-coach-tmp/scripts/bootstrap.mjs', '--target', '.'], newProj);
    fs.rmSync(path.join(newProj, '.dev-coach-tmp'), { recursive: true, force: true });
    assert.ok(!fs.existsSync(path.join(newProj, '.dev-coach-tmp')), '.dev-coach-tmp 清理失败');

    verifyCommonFiles(newProj, ['cursor', 'codex'], ['dev', 'qa']);
    const newState = JSON.parse(fs.readFileSync(path.join(newProj, '.dev-coach/state.json'), 'utf8'));
    assert.equal(newState.projectType, 'new');
    assert.deepEqual(newState.adapters, ['cursor', 'codex']);
    assert.deepEqual(newState.modules, ['dev', 'qa']);

    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], newProj);
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs'], newProj);
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--require-approved'], newProj, true);
    console.log('✅ 1. 全新项目 BOOTSTRAP.md 克隆部署与体检通过');

    // 2. 轻量文档门禁测试（锚定正则、空任务拦截、确认放行）
    const featDir = path.join(newProj, 'specs/active/hello-btn');
    fs.mkdirSync(featDir, { recursive: true });
    fs.writeFileSync(
      path.join(featDir, 'brief.md'),
      '# 首页按钮\n\n- 状态: 待确认\n\n> 提示：不要误把正文里的 状态: 已确认 当作已确认。\n',
      'utf8'
    );
    fs.writeFileSync(path.join(featDir, 'plan.md'), '# 计划\n\n- [ ] 切片 1: 添加按钮\n', 'utf8');
    fs.writeFileSync(path.join(featDir, 'changes.md'), '# 变化\n\n## 新增\n- 首页按钮\n', 'utf8');

    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn'], newProj);
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--require-approved'], newProj, true);

    // 缺少状态行或缺少任务清单时必须拦截
    fs.writeFileSync(path.join(featDir, 'brief.md'), '# 首页按钮\n\n缺少状态行\n', 'utf8');
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn'], newProj, true);

    fs.writeFileSync(path.join(featDir, 'brief.md'), '# 首页按钮\n\n- 状态: 已确认\n', 'utf8');
    fs.writeFileSync(path.join(featDir, 'plan.md'), '# 计划\n\n没有任何勾选任务\n', 'utf8');
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn'], newProj, true);

    fs.writeFileSync(path.join(featDir, 'plan.md'), '# 计划\n\n- [ ] 切片 1: 添加按钮\n', 'utf8');
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--require-approved'], newProj);
    console.log('✅ 2. specs/active 锚定确认门禁与结构校验通过');

    // 3. checkpoint.mjs 时光机测试（单提交、hash 精确匹配、无损回退）
    fs.writeFileSync(path.join(newProj, 'app.txt'), 'version-1\n', 'utf8');
    run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'First v1'], newProj);
    assert.equal(run('git', ['rev-list', '--count', 'HEAD'], newProj).trim(), '1', '第 1 个检查点应仅产生 1 个提交');

    fs.writeFileSync(path.join(newProj, 'app.txt'), 'version-2\n', 'utf8');
    fs.writeFileSync(path.join(newProj, 'extra.txt'), 'unwanted\n', 'utf8');
    run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'Second v2'], newProj);
    assert.equal(run('git', ['rev-list', '--count', 'HEAD'], newProj).trim(), '2', '第 2 个检查点应累计 2 个提交');
    assert.equal(run('git', ['status', '--porcelain'], newProj).trim(), '', 'save 后工作区应保持干净');

    const cpList = JSON.parse(run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'list', '--json'], newProj));
    assert.equal(cpList.length, 2);
    for (const cp of cpList) {
      const tagCommit = run('git', ['rev-parse', cp.tag], newProj).trim();
      assert.equal(cp.commit, tagCommit, `${cp.tag} commit 字段必须与 tag 指向一致`);
    }

    fs.writeFileSync(path.join(newProj, 'app.txt'), 'broken-dirty\n', 'utf8');
    fs.writeFileSync(path.join(newProj, 'scratch.txt'), 'temp\n', 'utf8');
    run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'restore', 'devcoach-cp-001'], newProj);

    assert.equal(
      fs.readFileSync(path.join(newProj, 'app.txt'), 'utf8').replace(/\r\n/g, '\n'),
      'version-1\n'
    );
    assert.ok(!fs.existsSync(path.join(newProj, 'extra.txt')), 'restore 应清理目标点之后新增的文件');
    assert.ok(!fs.existsSync(path.join(newProj, 'scratch.txt')), 'restore 应清理未跟踪临时文件');
    run('git', ['symbolic-ref', '--short', 'HEAD'], newProj);

    const cpAfterRestore = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'list', '--json'], newProj)
    );
    assert.equal(cpAfterRestore.length, 4);
    for (const cp of cpAfterRestore) {
      const tagCommit = run('git', ['rev-parse', cp.tag], newProj).trim();
      assert.equal(cp.commit, tagCommit, `restore 后 ${cp.tag} commit 字段必须与 tag 指向一致`);
    }

    // 3b. 删除单个与全部 tag 后，checkpoint.mjs list 必须严格过滤失效标签
    const cpDeletedProj = path.join(tmpRoot, 'cp-deleted-tags');
    fs.mkdirSync(path.join(cpDeletedProj, '.dev-coach', 'scripts'), { recursive: true });
    fs.copyFileSync(
      path.join(newProj, '.dev-coach/scripts/checkpoint.mjs'),
      path.join(cpDeletedProj, '.dev-coach/scripts/checkpoint.mjs')
    );
    fs.writeFileSync(path.join(cpDeletedProj, 'demo.txt'), 'v1\n', 'utf8');
    run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'Tag one'], cpDeletedProj);
    fs.writeFileSync(path.join(cpDeletedProj, 'demo.txt'), 'v2\n', 'utf8');
    run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'Tag two'], cpDeletedProj);

    run('git', ['tag', '-d', 'devcoach-cp-002'], cpDeletedProj);
    const listAfterOneDelete = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'list', '--json'], cpDeletedProj)
    );
    assert.deepEqual(
      listAfterOneDelete.map((x) => x.tag),
      ['devcoach-cp-001'],
      '删除单个 tag 后 list 必须过滤已删除标签'
    );

    run('git', ['tag', '-d', 'devcoach-cp-001'], cpDeletedProj);
    const listAfterAllDelete = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'list', '--json'], cpDeletedProj)
    );
    assert.deepEqual(listAfterAllDelete, [], '删除全部 tag 后 list --json 必须返回 []');
    console.log('✅ 3. checkpoint.mjs 单提交、标签同步与时光机无损回退通过');

    // 4. board.mjs 端口顺延、HTTP 接口、错误码与前端转义测试
    run(process.execPath, ['.dev-coach/scripts/board.mjs', '--help'], newProj);
    const seedPort = 43000 + Math.floor(Math.random() * 1000);
    const reserved = await reserveConsecutivePorts(seedPort, 3);
    const basePort = reserved[0].port;
    await closeServers([reserved[2].server]);
    let boardProc = null;
    try {
      const started = await startBoardServer(newProj, basePort);
      boardProc = started.child;
      const port = started.port;
      assert.equal(started.bannerCount, 1, `端口顺延后仅允许输出一条启动地址，实际输出:\n${started.output}`);
      assert.equal(port, basePort + 2, `期望顺延绑定到 ${basePort + 2}，实际绑定到 ${port}`);
      await closeServers([reserved[0].server, reserved[1].server]);

      const home = await httpRequest(port, 'GET', '/');
      assert.equal(home.status, 200);
      assert.ok(home.body.includes('Dev Coach 科学开发面板'));
      assert.ok(home.body.includes('&#39;') && home.body.includes('&quot;'), 'escapeHtml 应转义单双引号');

      const statusRes = await httpRequest(port, 'GET', '/api/status');
      assert.equal(statusRes.status, 200);
      const statusJson = JSON.parse(statusRes.body);
      assert.equal(statusJson.stage, 3);
      assert.equal(statusJson.active.length, 1);
      assert.equal(statusJson.active[0].approved, true);

      const saveRes = await httpRequest(port, 'POST', '/api/checkpoint/save', { label: 'Board HTTP save' });
      assert.equal(saveRes.status, 200);
      assert.equal(JSON.parse(saveRes.body).ok, true);

      const restoreRes = await httpRequest(port, 'POST', '/api/checkpoint/restore', { id: 'devcoach-cp-002' });
      assert.equal(restoreRes.status, 200);
      assert.equal(JSON.parse(restoreRes.body).ok, true);
      assert.equal(
        fs.readFileSync(path.join(newProj, 'app.txt'), 'utf8').replace(/\r\n/g, '\n'),
        'version-2\n'
      );

      // HTTP 400 / 404 / 413 错误路径验证
      assert.equal((await httpRequest(port, 'POST', '/api/checkpoint/save', '{bad')).status, 400);
      assert.equal((await httpRequest(port, 'POST', '/api/checkpoint/save', 'null')).status, 400);
      assert.equal((await httpRequest(port, 'POST', '/api/checkpoint/save', { label: '   ' })).status, 400);
      assert.equal(
        (await httpRequest(port, 'POST', '/api/checkpoint/save', `{"label":"${'a'.repeat(17 * 1024)}"}`)).status,
        413
      );
      assert.equal((await httpRequest(port, 'POST', '/api/checkpoint/restore', '{bad')).status, 400);
      assert.equal((await httpRequest(port, 'POST', '/api/checkpoint/restore', 'null')).status, 400);
      assert.equal((await httpRequest(port, 'POST', '/api/checkpoint/restore', { id: 'bad-tag' })).status, 400);

      const missingCpRes = await httpRequest(port, 'POST', '/api/checkpoint/restore', { id: 'devcoach-cp-999' });
      assert.equal(missingCpRes.status, 404);
      assert.ok(!missingCpRes.body.includes('Command failed:'), '404 错误不得泄露底层命令行路径');

      assert.equal((await httpRequest(port, 'GET', '/nonexistent')).status, 404);
      assert.equal((await httpRequest(port, 'DELETE', '/api/status')).status, 404);

      run('git', ['tag', '-d', 'devcoach-cp-002'], newProj);
      const statusAfterTagDelete = JSON.parse((await httpRequest(port, 'GET', '/api/status')).body);
      assert.ok(
        !statusAfterTagDelete.checkpoints.some((c) => c.id === 'devcoach-cp-002'),
        'board.mjs /api/status 必须同步过滤已删除的检查点标签'
      );
    } finally {
      await closeServers([reserved[0].server, reserved[1].server]);
      await stopProcess(boardProc);
    }

    // --port 65535 被占用时应优雅失败，不得抛出 ERR_SOCKET_BAD_PORT
    const occ65535 = await tryOccupyPort(65535);
    try {
      const portMaxOut = run(process.execPath, ['.dev-coach/scripts/board.mjs', '--port', '65535'], newProj, true);
      assert.ok(portMaxOut.includes('面板启动失败'), `预期输出面板启动失败，实际:\n${portMaxOut}`);
      assert.ok(!portMaxOut.includes('ERR_SOCKET_BAD_PORT'), `禁止抛出 ERR_SOCKET_BAD_PORT:\n${portMaxOut}`);
    } finally {
      if (occ65535.server) {
        await closeServers([occ65535.server]);
      }
    }
    console.log('✅ 4. board.mjs 端口顺延、边界端口、HTTP 错误码与前端转义测试通过');

    // 5. 存量项目幂等部署 + .gitignore 忽略 .dev-coach/ 时 checkpoint 稳定性
    const existingProj = path.join(tmpRoot, 'existing-project');
    fs.mkdirSync(path.join(existingProj, 'src'), { recursive: true });
    fs.mkdirSync(path.join(existingProj, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(existingProj, 'src/index.js'), 'console.log("ok");\n', 'utf8');
    fs.writeFileSync(path.join(existingProj, '.gitignore'), '.dev-coach/\nnode_modules/\n', 'utf8');
    fs.writeFileSync(path.join(existingProj, 'AGENTS.md'), '# Existing Rules\nKeep me intact.\n', 'utf8');
    fs.writeFileSync(path.join(existingProj, '.codex/config.toml'), 'model = "o3"\n', 'utf8');

    run('git', ['clone', '--depth', '1', cloneSource, '.dev-coach-tmp'], existingProj);
    run(process.execPath, ['.dev-coach-tmp/scripts/bootstrap.mjs', '--target', '.'], existingProj);
    run(process.execPath, ['.dev-coach-tmp/scripts/bootstrap.mjs', '--target', '.'], existingProj);
    fs.rmSync(path.join(existingProj, '.dev-coach-tmp'), { recursive: true, force: true });

    const existingState = JSON.parse(fs.readFileSync(path.join(existingProj, '.dev-coach/state.json'), 'utf8'));
    assert.equal(existingState.projectType, 'existing');
    const existingAgents = fs.readFileSync(path.join(existingProj, 'AGENTS.md'), 'utf8');
    assert.ok(existingAgents.includes('# Existing Rules') && existingAgents.includes('Keep me intact.'));
    assert.equal(existingAgents.split('<!-- dev-coach:start -->').length - 1, 1, 'AGENTS.md dev-coach 注入必须幂等');
    assert.equal(existingAgents.split('<!-- qa-coach:start -->').length - 1, 1, 'AGENTS.md qa-coach 注入必须幂等');
    assert.equal(fs.readFileSync(path.join(existingProj, '.codex/config.toml'), 'utf8'), 'model = "o3"\n');

    run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'Ignored dev-coach save 1'], existingProj);
    fs.writeFileSync(path.join(existingProj, 'src/index.js'), 'console.log("v2");\n', 'utf8');
    run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'Ignored dev-coach save 2'], existingProj);
    run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'restore', 'devcoach-cp-001'], existingProj);
    assert.equal(
      fs.readFileSync(path.join(existingProj, 'src/index.js'), 'utf8').replace(/\r\n/g, '\n'),
      'console.log("ok");\n'
    );
    const ignoredList = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'list', '--json'], existingProj)
    );
    for (const cp of ignoredList) {
      const tagCommit = run('git', ['rev-parse', cp.tag], existingProj).trim();
      assert.equal(cp.commit, tagCommit);
    }
    console.log('✅ 5. 存量项目幂等部署与 .gitignore 忽略 .dev-coach/ 检查点测试通过');

    // 6. 单端适配器部署 (--agents cursor / --agents codex)
    const cursorOnly = path.join(tmpRoot, 'cursor-only');
    fs.mkdirSync(cursorOnly, { recursive: true });
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', cursorOnly, '--agents', 'cursor'], tmpRoot);
    verifyCommonFiles(cursorOnly, ['cursor'], ['dev', 'qa']);
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], cursorOnly);

    const codexOnly = path.join(tmpRoot, 'codex-only');
    fs.mkdirSync(codexOnly, { recursive: true });
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', codexOnly, '--agents', 'codex'], tmpRoot);
    verifyCommonFiles(codexOnly, ['codex'], ['dev', 'qa']);
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], codexOnly);
    console.log('✅ 6. 单端适配器 (--agents cursor / --agents codex) 部署与体检通过');

    // 7. 双模块独立部署 (--modules qa / --modules dev) 与 qa-check.mjs 全分支门禁验证
    const qaOnly = path.join(tmpRoot, 'qa-only');
    fs.mkdirSync(qaOnly, { recursive: true });
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', qaOnly, '--modules', 'qa'], tmpRoot);
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', qaOnly, '--modules', 'qa'], tmpRoot);
    verifyCommonFiles(qaOnly, ['cursor', 'codex'], ['qa']);
    const qaOnlyState = JSON.parse(fs.readFileSync(path.join(qaOnly, '.dev-coach/state.json'), 'utf8'));
    assert.equal(qaOnlyState.projectType, 'new');
    assert.deepEqual(qaOnlyState.modules, ['qa']);
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], qaOnly);

    const devOnly = path.join(tmpRoot, 'dev-only');
    fs.mkdirSync(devOnly, { recursive: true });
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', devOnly, '--modules', 'dev'], tmpRoot);
    verifyCommonFiles(devOnly, ['cursor', 'codex'], ['dev']);
    const devOnlyState = JSON.parse(fs.readFileSync(path.join(devOnly, '.dev-coach/state.json'), 'utf8'));
    assert.deepEqual(devOnlyState.modules, ['dev']);
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], devOnly);

    // qa-check.mjs 4 个分支测试
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs'], qaOnly);
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--require-pass'], qaOnly, true);

    const passReportPath = path.join(qaOnly, 'qa/reports/2026-12-13-release-test.md');
    fs.writeFileSync(
      passReportPath,
      [
        '# 交付整体测试报告（demo）',
        '',
        '- 测试日期: 2026-12-13',
        '- 结论: 建议交付',
        '',
        '## 测试基准与范围',
        '- 全量功能正常',
        '',
        '## 自动验证证据',
        '- npm test 通过',
        '',
        '## 缺陷清单',
        '无',
        '',
        '## 人工终检清单',
        '1. 打开首页确认显示正常',
        '',
      ].join('\n'),
      'utf8'
    );
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--require-pass'], qaOnly);

    const conflictReportPath = path.join(qaOnly, 'qa/reports/2026-12-13-release-test-2.md');
    fs.writeFileSync(
      conflictReportPath,
      [
        '# 交付整体测试报告（demo）',
        '',
        '- 结论: 建议交付',
        '',
        '## 测试基准与范围',
        '- 测试登录',
        '',
        '## 自动验证证据',
        '- 构建成功',
        '',
        '## 缺陷清单',
        '- [ ] [P0] 点击登录按钮直接白屏',
        '',
        '## 人工终检清单',
        '1. 点击登录按钮',
        '',
      ].join('\n'),
      'utf8'
    );
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs'], qaOnly, true);

    const blockedReportPath = path.join(qaOnly, 'qa/reports/2026-12-13-release-test-3.md');
    fs.writeFileSync(
      blockedReportPath,
      [
        '# 交付整体测试报告（demo）',
        '',
        '- 结论: 暂不建议交付',
        '',
        '## 测试基准与范围',
        '- 测试登录',
        '',
        '## 自动验证证据',
        '- 构建成功',
        '',
        '## 缺陷清单',
        '- [ ] [P0] 点击登录按钮直接白屏',
        '',
        '## 人工终检清单',
        '1. 点击登录按钮',
        '',
      ].join('\n'),
      'utf8'
    );
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs'], qaOnly);
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--require-pass'], qaOnly, true);
    console.log('✅ 7. 双模块独立部署 (--modules qa / dev) 与 qa-check.mjs 全分支门禁验证通过');

    console.log('\n🎉 全部 E2E 端到端测试场景通过！');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`\n❌ E2E 测试失败：\n${err.stack || err.message}`);
  process.exit(1);
});
