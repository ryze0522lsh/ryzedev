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

function httpRequest(port, method, urlPath, bodyObj) {
  return new Promise((resolve, reject) => {
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: payload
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
    if (payload) req.write(payload);
    req.end();
  });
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
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`board.mjs 启动超时，输出:\n${output}`));
    }, 8000);

    child.stdout.on('data', (chunk) => {
      output += chunk.toString('utf8');
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
      if (m) {
        clearTimeout(timer);
        resolve({ child, port: Number.parseInt(m[1], 10) });
      }
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString('utf8');
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`board.mjs 提前退出 (${code})，输出:\n${output}`));
    });
  });
}

function verifyCommonFiles(projDir, expectedAdapters) {
  assert.ok(fs.existsSync(path.join(projDir, 'AGENTS.md')), '缺少 AGENTS.md');
  const agentsContent = fs.readFileSync(path.join(projDir, 'AGENTS.md'), 'utf8');
  assert.ok(agentsContent.includes('<!-- dev-coach:start -->'), 'AGENTS.md 缺少起始标记');
  assert.ok(agentsContent.includes('<!-- dev-coach:end -->'), 'AGENTS.md 缺少结束标记');

  for (const rel of [
    'specs/project.md',
    'specs/current/README.md',
    'specs/active/README.md',
    'specs/archive/README.md',
    '.dev-coach/state.json',
    '.dev-coach/manifest.json',
    '.dev-coach/scripts/doctor.mjs',
    '.dev-coach/scripts/spec-check.mjs',
    '.dev-coach/scripts/checkpoint.mjs',
    '.dev-coach/scripts/board.mjs',
  ]) {
    assert.ok(fs.existsSync(path.join(projDir, rel)), `缺少部署文件: ${rel}`);
  }

  const hasCursor = expectedAdapters.includes('cursor');
  const hasCodex = expectedAdapters.includes('codex');
  assert.equal(fs.existsSync(path.join(projDir, '.cursor')), hasCursor, '.cursor 存在性不符合预期');
  assert.equal(fs.existsSync(path.join(projDir, '.codex')), hasCodex, '.codex 存在性不符合预期');
  if (hasCursor) {
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/rules/dev-coach.mdc')), '缺少 Cursor 规则');
    assert.equal(fs.readdirSync(path.join(projDir, '.cursor/skills')).length, 8, 'Cursor 技能数量应为 8');
  }
  if (hasCodex) {
    assert.ok(fs.existsSync(path.join(projDir, '.codex/config.toml')), '缺少 Codex config.toml');
    assert.equal(fs.readdirSync(path.join(projDir, '.codex/skills')).length, 8, 'Codex 技能数量应为 8');
  }
}

async function main() {
  if (!fs.existsSync(path.join(REPO_ROOT, '.git'))) {
    throw new Error(`源仓库 ${REPO_ROOT} 尚未初始化 Git (.git 不存在)，无法执行本地 clone E2E 测试`);
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-coach-e2e-'));
  console.log(`🧪 E2E 隔离测试根目录: ${tmpRoot}`);

  try {
    // 0. 自部署保护与非法参数校验
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', REPO_ROOT], REPO_ROOT, true);
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--unknown-flag'], tmpRoot, true);
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target'], tmpRoot, true);
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--agents', 'unknown'], tmpRoot, true);
    console.log('✅ 0. 自部署保护与 CLI 参数校验通过');

    // 1. 全新空白项目：严格按 BOOTSTRAP.md 从本地仓库 git clone 部署
    const newProj = path.join(tmpRoot, 'new-project');
    fs.mkdirSync(newProj, { recursive: true });
    run('git', ['clone', '--depth', '1', REPO_ROOT, '.dev-coach-tmp'], newProj);
    run(process.execPath, ['.dev-coach-tmp/scripts/bootstrap.mjs', '--target', '.'], newProj);
    fs.rmSync(path.join(newProj, '.dev-coach-tmp'), { recursive: true, force: true });
    assert.ok(!fs.existsSync(path.join(newProj, '.dev-coach-tmp')), '.dev-coach-tmp 清理失败');

    verifyCommonFiles(newProj, ['cursor', 'codex']);
    const newState = JSON.parse(fs.readFileSync(path.join(newProj, '.dev-coach/state.json'), 'utf8'));
    assert.equal(newState.projectType, 'new');
    assert.deepEqual(newState.adapters, ['cursor', 'codex']);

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
    console.log('✅ 3. checkpoint.mjs 单提交与时光机无损回退通过');

    // 4. board.mjs HTTP 冒烟测试与 --help
    run(process.execPath, ['.dev-coach/scripts/board.mjs', '--help'], newProj);
    const basePort = 43000 + Math.floor(Math.random() * 1000);
    const { child: boardProc, port } = await startBoardServer(newProj, basePort);
    try {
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
    } finally {
      boardProc.kill();
    }
    console.log('✅ 4. board.mjs HTTP 接口与前端转义冒烟测试通过');

    // 5. 存量项目幂等部署 + .gitignore 忽略 .dev-coach/ 时 checkpoint 稳定性
    const existingProj = path.join(tmpRoot, 'existing-project');
    fs.mkdirSync(path.join(existingProj, 'src'), { recursive: true });
    fs.mkdirSync(path.join(existingProj, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(existingProj, 'src/index.js'), 'console.log("ok");\n', 'utf8');
    fs.writeFileSync(path.join(existingProj, '.gitignore'), '.dev-coach/\nnode_modules/\n', 'utf8');
    fs.writeFileSync(path.join(existingProj, 'AGENTS.md'), '# Existing Rules\nKeep me intact.\n', 'utf8');
    fs.writeFileSync(path.join(existingProj, '.codex/config.toml'), 'model = "o3"\n', 'utf8');

    run('git', ['clone', '--depth', '1', REPO_ROOT, '.dev-coach-tmp'], existingProj);
    run(process.execPath, ['.dev-coach-tmp/scripts/bootstrap.mjs', '--target', '.'], existingProj);
    run(process.execPath, ['.dev-coach-tmp/scripts/bootstrap.mjs', '--target', '.'], existingProj);
    fs.rmSync(path.join(existingProj, '.dev-coach-tmp'), { recursive: true, force: true });

    const existingState = JSON.parse(fs.readFileSync(path.join(existingProj, '.dev-coach/state.json'), 'utf8'));
    assert.equal(existingState.projectType, 'existing');
    const existingAgents = fs.readFileSync(path.join(existingProj, 'AGENTS.md'), 'utf8');
    assert.ok(existingAgents.includes('# Existing Rules') && existingAgents.includes('Keep me intact.'));
    assert.equal(existingAgents.split('<!-- dev-coach:start -->').length - 1, 1, 'AGENTS.md 注入必须幂等');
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
    verifyCommonFiles(cursorOnly, ['cursor']);
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], cursorOnly);

    const codexOnly = path.join(tmpRoot, 'codex-only');
    fs.mkdirSync(codexOnly, { recursive: true });
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', codexOnly, '--agents', 'codex'], tmpRoot);
    verifyCommonFiles(codexOnly, ['codex']);
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], codexOnly);
    console.log('✅ 6. 单端适配器 (--agents cursor / --agents codex) 部署与体检通过');

    console.log('\n🎉 全部 E2E 端到端测试场景通过！');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`\n❌ E2E 测试失败：\n${err.stack || err.message}`);
  process.exit(1);
});
