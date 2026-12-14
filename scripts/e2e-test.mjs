#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runContinuationE2E } from './e2e-continue.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function printUsage() {
  console.log('用法: node scripts/e2e-test.mjs [--suite=all|existing|continue] [--existing-only] [--help]');
  console.log('选项:');
  console.log('  --suite=all       运行全部既有回归 (Steps 0-7) 与接续开发助手 5 层测试 (默认)');
  console.log('  --existing-only   等价于 --suite=existing，仅运行既有 Dev+QA 回归测试 (Steps 0-7)');
  console.log('  --suite=existing  仅运行既有 Dev+QA 回归测试 (Steps 0-7)');
  console.log('  --suite=continue  仅运行接续开发助手 (repo-continuation) 5 层端到端测试');
  console.log('  --help, -h        显示帮助并退出');
}

function parseCliArgs(argv) {
  let suite = 'all';
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      return { help: true, suite };
    } else if (arg === '--existing-only' || arg === '--suite=existing') {
      suite = 'existing';
    } else if (arg === '--suite=all') {
      suite = 'all';
    } else if (arg === '--suite=continue') {
      suite = 'continue';
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return { help: false, suite };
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

export function rmDirRobust(targetDir) {
  if (!targetDir || !fs.existsSync(targetDir)) return;
  try {
    fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    chmodRecursiveWritable(targetDir);
    fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
}

function countSourceSkills(repoRoot) {
  const countDir = (rel) => {
    const full = path.join(repoRoot, rel);
    if (!fs.existsSync(full)) return 0;
    return fs.readdirSync(full, { withFileTypes: true }).filter((d) => d.isDirectory()).length;
  };
  return countDir('kit/skills') + countDir('qa-kit/skills');
}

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
    '.gitignore',
    '.gitattributes',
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

function verifyCommonFiles(projDir, expectedAdapters) {
  assert.ok(fs.existsSync(path.join(projDir, 'AGENTS.md')), '缺少 AGENTS.md');
  const agentsContent = fs.readFileSync(path.join(projDir, 'AGENTS.md'), 'utf8');
  assert.ok(agentsContent.includes('<!-- dev-coach:start -->'), 'AGENTS.md 缺少 dev-coach 起始标记');
  assert.ok(agentsContent.includes('<!-- dev-coach:end -->'), 'AGENTS.md 缺少 dev-coach 结束标记');
  assert.ok(agentsContent.includes('<!-- qa-coach:start -->'), 'AGENTS.md 缺少 qa-coach 起始标记');
  assert.ok(agentsContent.includes('<!-- qa-coach:end -->'), 'AGENTS.md 缺少 qa-coach 结束标记');
  assert.ok(agentsContent.includes('/ceshijiaofu'), 'AGENTS.md 缺少 /ceshijiaofu 说明');

  for (const rel of [
    '.dev-coach/state.json',
    '.dev-coach/manifest.json',
    '.dev-coach/scripts/doctor.mjs',
    '.dev-coach/scripts/spec-check.mjs',
    '.dev-coach/scripts/checkpoint.mjs',
    '.dev-coach/scripts/board.mjs',
    '.dev-coach/scripts/progress.mjs',
    '.dev-coach/scripts/continue.mjs',
    '.dev-coach/scripts/update.mjs',
    '.dev-coach/scripts/qa-check.mjs',
    'specs/project.md',
    'specs/current/README.md',
    'specs/active/README.md',
    'specs/archive/README.md',
    'qa/reports/README.md',
  ]) {
    assert.ok(fs.existsSync(path.join(projDir, rel)), `缺少部署文件: ${rel}`);
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(projDir, '.dev-coach/manifest.json'), 'utf8'));
  const manifestFiles = manifest.files || {};
  assert.ok(manifestFiles['AGENTS.md#dev-coach'], 'manifest 缺少 AGENTS.md#dev-coach');
  assert.ok(manifestFiles['AGENTS.md#qa-coach'], 'manifest 缺少 AGENTS.md#qa-coach');
  assert.ok(manifestFiles['.dev-coach/scripts/progress.mjs'], 'manifest 缺少 .dev-coach/scripts/progress.mjs');
  assert.ok(manifestFiles['.dev-coach/scripts/qa-check.mjs'], 'manifest 缺少 .dev-coach/scripts/qa-check.mjs');
  assert.ok(manifestFiles['.dev-coach/scripts/update.mjs'], 'manifest 缺少 .dev-coach/scripts/update.mjs');

  const hasCursor = expectedAdapters.includes('cursor');
  const hasCodex = expectedAdapters.includes('codex');
  const expectedSkillCount = countSourceSkills(REPO_ROOT);

  assert.equal(fs.existsSync(path.join(projDir, '.cursor')), hasCursor, '.cursor 存在性不符合预期');
  assert.equal(fs.existsSync(path.join(projDir, '.codex')), hasCodex, '.codex 存在性不符合预期');
  if (hasCursor) {
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/rules/dev-coach.mdc')), '缺少 Cursor dev-coach.mdc');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/rules/qa-coach.mdc')), '缺少 Cursor qa-coach.mdc');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands/first.md')), '缺少 Cursor /first 命令');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands/ceshijiaofu.md')), '缺少 Cursor /ceshijiaofu 命令');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands/gengxin.md')), '缺少 Cursor /gengxin 命令');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/skills/first/SKILL.md')), '缺少 Cursor first 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/skills/08-subagent-dispatch/SKILL.md')), '缺少 Cursor 08-subagent-dispatch 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/skills/ceshijiaofu/SKILL.md')), '缺少 Cursor ceshijiaofu 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/skills/gengxin/SKILL.md')), '缺少 Cursor gengxin 技能');
    for (const role of ['coach-manager', 'coach-explorer', 'coach-worker', 'coach-verifier']) {
      const relAgent = `.cursor/agents/${role}.md`;
      assert.ok(fs.existsSync(path.join(projDir, relAgent)), `缺少 Cursor 子分身 ${relAgent}`);
      assert.ok(manifestFiles[relAgent], `manifest 缺少 ${relAgent}`);
    }
    assert.equal(
      fs.readdirSync(path.join(projDir, '.cursor/skills')).length,
      expectedSkillCount,
      `Cursor 技能数量应为 ${expectedSkillCount}`
    );
    assert.ok(manifestFiles['.cursor/rules/qa-coach.mdc'], 'manifest 缺少 .cursor/rules/qa-coach.mdc');
    assert.ok(manifestFiles['.cursor/commands/first.md'], 'manifest 缺少 .cursor/commands/first.md');
    assert.ok(manifestFiles['.cursor/commands/ceshijiaofu.md'], 'manifest 缺少 .cursor/commands/ceshijiaofu.md');
    assert.ok(manifestFiles['.cursor/commands/gengxin.md'], 'manifest 缺少 .cursor/commands/gengxin.md');
    assert.ok(manifestFiles['.cursor/skills/first/SKILL.md'], 'manifest 缺少 .cursor/skills/first/SKILL.md');
    assert.ok(manifestFiles['.cursor/skills/ceshijiaofu/SKILL.md'], 'manifest 缺少 .cursor/skills/ceshijiaofu/SKILL.md');
    assert.ok(manifestFiles['.cursor/skills/gengxin/SKILL.md'], 'manifest 缺少 .cursor/skills/gengxin/SKILL.md');
  }
  if (hasCodex) {
    assert.ok(fs.existsSync(path.join(projDir, '.codex/config.toml')), '缺少 Codex config.toml');
    assert.ok(fs.existsSync(path.join(projDir, '.codex/skills/first/SKILL.md')), '缺少 Codex first 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.codex/skills/08-subagent-dispatch/SKILL.md')), '缺少 Codex 08-subagent-dispatch 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.codex/skills/ceshijiaofu/SKILL.md')), '缺少 Codex ceshijiaofu 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.codex/skills/gengxin/SKILL.md')), '缺少 Codex gengxin 技能');
    for (const role of ['coach-manager', 'coach-explorer', 'coach-worker', 'coach-verifier']) {
      const relAgent = `.codex/agents/${role}.toml`;
      assert.ok(fs.existsSync(path.join(projDir, relAgent)), `缺少 Codex 子分身 ${relAgent}`);
      assert.ok(manifestFiles[relAgent], `manifest 缺少 ${relAgent}`);
    }
    assert.equal(
      fs.readdirSync(path.join(projDir, '.codex/skills')).length,
      expectedSkillCount,
      `Codex 技能数量应为 ${expectedSkillCount}`
    );
    assert.ok(manifestFiles['.codex/skills/first/SKILL.md'], 'manifest 缺少 .codex/skills/first/SKILL.md');
    assert.ok(manifestFiles['.codex/skills/ceshijiaofu/SKILL.md'], 'manifest 缺少 .codex/skills/ceshijiaofu/SKILL.md');
    assert.ok(manifestFiles['.codex/skills/gengxin/SKILL.md'], 'manifest 缺少 .codex/skills/gengxin/SKILL.md');
  }
  if (hasCursor && hasCodex) {
    for (const skillName of ['first', '02-spec-propose', '03-spec-apply']) {
      assert.equal(
        fs.readFileSync(path.join(projDir, `.cursor/skills/${skillName}/SKILL.md`), 'utf8'),
        fs.readFileSync(path.join(projDir, `.codex/skills/${skillName}/SKILL.md`), 'utf8'),
        `Cursor 与 Codex 的 ${skillName}/SKILL.md 必须完全一致`
      );
    }
  }
}

async function runExistingSteps(tmpRoot, cloneSource) {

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
    const modQaErr = run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--modules', 'qa'], tmpRoot, true);
    assert.ok(modQaErr.includes('未知参数'), `预期拒绝 --modules qa，实际:\n${modQaErr}`);
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--modules', 'dev'], tmpRoot, true);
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

    verifyCommonFiles(newProj, ['cursor', 'codex']);
    const codexCfg = fs.readFileSync(path.join(newProj, '.codex/config.toml'), 'utf8');
    assert.ok(codexCfg.includes('multi_agent_v2 = true'), '全新部署的 .codex/config.toml 应启用 multi_agent_v2 = true');
    assert.ok(
      codexCfg.includes('config_file = "agents/coach-manager.toml"'),
      '全新部署的 .codex/config.toml 应使用相对 .codex/ 的 config_file 路径'
    );
    assert.ok(codexCfg.includes('max_depth = 2'), '全新部署的 .codex/config.toml 应配置 max_depth = 2');
    assert.ok(
      codexCfg.includes('max_concurrent_threads_per_session = 6'),
      '全新部署的 .codex/config.toml 应配置 max_concurrent_threads_per_session = 6'
    );
    assert.ok(codexCfg.includes('[agents.coach-manager]'), '全新部署的 .codex/config.toml 应包含 coach-manager');
    assert.ok(codexCfg.includes('[agents.coach-explorer]'), '全新部署的 .codex/config.toml 应包含 coach-explorer');
    const newState = JSON.parse(fs.readFileSync(path.join(newProj, '.dev-coach/state.json'), 'utf8'));
    assert.equal(newState.projectType, 'new');
    assert.deepEqual(newState.adapters, ['cursor', 'codex']);
    assert.deepEqual(newState.modules, ['dev', 'qa']);

    const docBeforeFirst = JSON.parse(run(process.execPath, ['.dev-coach/scripts/doctor.mjs', '--json'], newProj));
    assert.equal(docBeforeFirst.ok, true);
    assert.equal(docBeforeFirst.codexNesting.nestingReady, true);
    assert.equal(docBeforeFirst.config.exists, false);
    assert.ok(docBeforeFirst.warnings >= 1, '未执行 /first 初始化前 doctor 应给出 config 提示告警');

    const initCfgRes = JSON.parse(
      run(
        process.execPath,
        [
          '.dev-coach/scripts/progress.mjs',
          'init-config',
          '--mode',
          'managed',
          '--category',
          'ui',
          '--manager',
          'true',
          '--sync',
          'wave',
          '--project-name',
          'DemoApp',
          '--project-type',
          'new',
          '--json',
        ],
        newProj
      )
    );
    assert.equal(initCfgRes.ok, true);
    assert.equal(initCfgRes.initialized, true);
    assert.equal(initCfgRes.projectCategory, 'ui');
    assert.equal(initCfgRes.codexNesting.maxDepth, 2);

    const getCfgRes = JSON.parse(run(process.execPath, ['.dev-coach/scripts/progress.mjs', 'get-config', '--json'], newProj));
    assert.equal(getCfgRes.ok, true);
    assert.equal(getCfgRes.exists, true);
    assert.equal(getCfgRes.projectName, 'DemoApp');

    const docAfterFirst = JSON.parse(run(process.execPath, ['.dev-coach/scripts/doctor.mjs', '--json'], newProj));
    assert.equal(docAfterFirst.ok, true);
    assert.equal(docAfterFirst.config.exists, true);
    assert.equal(docAfterFirst.config.initialized, true);
    assert.equal(docAfterFirst.warnings, 0);

    // doctor --target：从项目外目录指定 --target 校验应通过，非法目标目录应失败
    const docByTarget = JSON.parse(
      run(
        process.execPath,
        [path.join(newProj, '.dev-coach/scripts/doctor.mjs'), '--target', newProj, '--json'],
        tmpRoot
      )
    );
    assert.equal(docByTarget.ok, true);
    assert.equal(docByTarget.warnings, 0);
    run(
      process.execPath,
      [path.join(newProj, '.dev-coach/scripts/doctor.mjs'), '--target', path.join(tmpRoot, 'missing-dir'), '--json'],
      tmpRoot,
      true
    );
    run(
      process.execPath,
      [path.join(newProj, '.dev-coach/scripts/doctor.mjs'), '--target'],
      tmpRoot,
      true
    );

    // doctor 负向校验：缺失 first 命令或 coach-manager 必须报错，恢复后通过
    const savedFirstCmd = fs.readFileSync(path.join(newProj, '.cursor/commands/first.md'));
    fs.rmSync(path.join(newProj, '.cursor/commands/first.md'));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], newProj, true);
    fs.writeFileSync(path.join(newProj, '.cursor/commands/first.md'), savedFirstCmd);

    const savedManagerMd = fs.readFileSync(path.join(newProj, '.cursor/agents/coach-manager.md'));
    fs.rmSync(path.join(newProj, '.cursor/agents/coach-manager.md'));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], newProj, true);
    fs.writeFileSync(path.join(newProj, '.cursor/agents/coach-manager.md'), savedManagerMd);

    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], newProj);
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs'], newProj);
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--require-approved'], newProj, true);
    console.log('✅ 1. 全新项目 BOOTSTRAP.md 克隆部署、/first 配置与体检通过');

    // 2. 四关顺序门禁测试（需求 -> 原型[UI/非UI自适应] -> 架构 -> 里程碑 -> 开发，含越级/未确认阻断）
    const featDir = path.join(newProj, 'specs/active/hello-btn');
    fs.mkdirSync(featDir, { recursive: true });
    const writeStageFiles = (opts) => {
      fs.writeFileSync(
        path.join(featDir, 'brief.md'),
        `# 首页按钮\n\n- 状态: ${opts.briefStatus || '待确认'}\n\n> 提示：不要误把正文里的 状态: 已确认 当作已确认。\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(featDir, 'prototype.md'),
        `# 首页按钮原型\n\n- 项目类型: ${opts.category || '非界面类'}\n- 状态: ${opts.protoStatus || '待确认'}\n\n## 交互说明\n- 按钮交互原型\n`,
        'utf8'
      );
      if (opts.protoHtml !== undefined) {
        fs.writeFileSync(path.join(featDir, 'prototype.html'), opts.protoHtml, 'utf8');
      } else if (fs.existsSync(path.join(featDir, 'prototype.html'))) {
        fs.rmSync(path.join(featDir, 'prototype.html'));
      }
      fs.writeFileSync(
        path.join(featDir, 'architecture.md'),
        `# 首页按钮架构\n\n- 状态: ${opts.archStatus || '待确认'}\n- 锁定技术栈: Vite + React + Tailwind CSS\n\n## 模块分工\n- UI 按钮组件\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(featDir, 'milestone.md'),
        [
          '# 里程碑方案 M1：首页按钮',
          '',
          `- 状态: ${opts.milestoneStatus || '待确认'}`,
          '- 里程碑编号: M1',
          '',
          opts.omitReqHeading ? '## 目标' : '## 本里程碑解决的需求',
          '- 新增首页可点击按钮',
          '',
          opts.omitTaskHeading ? '## 事项' : '## 本里程碑开启的开发任务',
          '| 任务ID | 任务内容 | 涉及文件 | 依赖 | 波次 |',
          '| :--- | :--- | :--- | :--- | :--- |',
          '| T1 | 添加按钮与测试 | `src/button.js` | 无 | Wave 1 |',
          '',
        ].join('\n'),
        'utf8'
      );
      fs.writeFileSync(path.join(featDir, 'plan.md'), opts.planContent || '# 计划\n\n- [ ] 切片 1: 添加按钮\n', 'utf8');
      fs.writeFileSync(path.join(featDir, 'changes.md'), '# 变化\n\n## 新增\n- 首页按钮\n', 'utf8');
    };

    // 2a. 全部待确认时，结构校验通过，但所有阶段门禁必须拦截
    writeStageFiles({});
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn'], newProj);
    for (const st of ['brief', 'prototype', 'architecture', 'milestone', 'apply']) {
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--stage', st], newProj, true);
    }
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--require-approved'], newProj, true);

    // 2b. 跳级逆序违规必须无条件拦截（即使未传 --stage）
    writeStageFiles({ briefStatus: '待确认', protoStatus: '已确认' });
    const orderErr1 = run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn'], newProj, true);
    assert.ok(orderErr1.includes('阶段顺序违规'), `prototype 越级确认应报阶段顺序违规:\n${orderErr1}`);

    writeStageFiles({ briefStatus: '已确认', protoStatus: '待确认', archStatus: '已确认' });
    const orderErr2 = run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn'], newProj, true);
    assert.ok(orderErr2.includes('阶段顺序违规'), `architecture 越级确认应报阶段顺序违规:\n${orderErr2}`);

    writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', archStatus: '待确认', milestoneStatus: '已确认' });
    const orderErr3 = run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn'], newProj, true);
    assert.ok(orderErr3.includes('阶段顺序违规'), `milestone 越级确认应报阶段顺序违规:\n${orderErr3}`);

    // 2c. 界面类项目缺少/空 prototype.html 阻断；补齐后放行；非界面类无需 prototype.html
    writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', category: '界面类' });
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--stage', 'prototype'], newProj, true);
    writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', category: '界面类', protoHtml: '   \n' });
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--stage', 'prototype'], newProj, true);
    writeStageFiles({
      briefStatus: '已确认',
      protoStatus: '已确认',
      category: '界面类',
      protoHtml: '<!doctype html><html><body><button>Demo</button></body></html>\n',
    });
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--stage', 'prototype'], newProj);
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--stage', 'architecture'], newProj, true);

    writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', category: '非界面类' });
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--stage', 'prototype'], newProj);

    // 2d. 缺少状态行、缺少任务清单、milestone 缺章节时必须拦截
    fs.writeFileSync(path.join(featDir, 'brief.md'), '# 首页按钮\n\n缺少状态行\n', 'utf8');
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn'], newProj, true);

    writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', archStatus: '已确认', planContent: '# 计划\n\n没有任何勾选任务\n' });
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn'], newProj, true);

    writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', archStatus: '已确认', omitReqHeading: true });
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn'], newProj, true);
    writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', archStatus: '已确认', omitTaskHeading: true });
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn'], newProj, true);

    // 2e. 架构与里程碑逐步确认，未确认 milestone 前阻断 apply
    writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', archStatus: '已确认', milestoneStatus: '待确认' });
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--stage', 'architecture'], newProj);
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--stage', 'milestone'], newProj, true);
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--stage', 'apply'], newProj, true);
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--require-approved'], newProj, true);

    writeStageFiles({
      briefStatus: '已确认',
      protoStatus: '已确认',
      archStatus: '已确认',
      milestoneStatus: '已确认',
      category: '界面类',
      protoHtml: '<!doctype html><html><body><button>Hello</button></body></html>\n',
    });
    const finalGateJson = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--require-approved', '--json'], newProj)
    );
    assert.equal(finalGateJson.ok, true);
    assert.equal(finalGateJson.features[0].projectCategory, 'ui');
    assert.deepEqual(finalGateJson.features[0].gates, {
      brief: true,
      prototype: true,
      architecture: true,
      milestone: true,
      apply: true,
    });
    console.log('✅ 2. 四关顺序门禁、UI/非UI原型与越级拦截校验通过');

    // 3. checkpoint.mjs 时光机测试（单提交、hash 精确匹配、排除 .dev-coach 运行时 JSON、无损回退）
    run(
      process.execPath,
      [
        '.dev-coach/scripts/progress.mjs',
        'init-milestone',
        '--slug',
        'hello-btn',
        '--id',
        'M1',
        '--title',
        '首页按钮里程碑',
        '--mode',
        'manager-nested',
        '--waves',
        '1',
        '--tasks-json',
        JSON.stringify([{ id: 'T1', title: '添加按钮', wave: 1, files: ['app.txt'] }]),
        '--json',
      ],
      newProj
    );
    fs.writeFileSync(path.join(newProj, 'app.txt'), 'version-1\n', 'utf8');
    run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'First v1'], newProj);
    assert.equal(run('git', ['rev-list', '--count', 'HEAD'], newProj).trim(), '1', '第 1 个检查点应仅产生 1 个提交');
    assert.equal(
      run('git', ['ls-files', '--', '.dev-coach/config.json', '.dev-coach/milestone-progress.json', '.dev-coach/checkpoints.json'], newProj).trim(),
      '',
      '.dev-coach/config.json 与 milestone-progress.json 不得被暂存提交'
    );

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
    assert.ok(fs.existsSync(path.join(newProj, '.dev-coach/config.json')), 'restore 后 .dev-coach/config.json 必须保留');
    assert.ok(fs.existsSync(path.join(newProj, '.dev-coach/milestone-progress.json')), 'restore 后 .dev-coach/milestone-progress.json 必须保留');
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

    // 4. board.mjs 端口顺延、6 阶段看板、里程碑进度轮询、HTTP 接口、错误码与前端转义测试
    run(process.execPath, ['.dev-coach/scripts/progress.mjs', 'update-task', '--id', 'T1', '--status', 'in_progress', '--owner', 'coach-worker-1', '--notes', '实现按钮', '--json'], newProj);
    run(process.execPath, ['.dev-coach/scripts/progress.mjs', 'subagent', '--id', 'mgr-1', '--role', 'coach-manager', '--status', 'running', '--task-id', 'T1', '--json'], newProj);
    run(process.execPath, ['.dev-coach/scripts/progress.mjs', 'checkpoint', '--label', '波次 1 开始', '--task-id', 'T1', '--json'], newProj);
    run(process.execPath, ['.dev-coach/scripts/progress.mjs', 'alert', '--level', 'info', '--message', '进展顺利', '--json'], newProj);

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
      assert.ok(home.body.includes('setInterval') && home.body.includes('togglePolling') && home.body.includes('/api/status'), '看板必须包含自动轮询脚本');

      const statusRes = await httpRequest(port, 'GET', '/api/status');
      assert.equal(statusRes.status, 200);
      const statusJson = JSON.parse(statusRes.body);
      assert.equal(statusJson.stage, 5);
      assert.equal(statusJson.stageLabel, '5: 推进开发');
      assert.equal(statusJson.stages.length, 6);
      assert.deepEqual(statusJson.gates, {
        brief: true,
        prototype: true,
        architecture: true,
        milestone: true,
        apply: true,
      });
      assert.equal(statusJson.config.initialized, true);
      assert.equal(statusJson.milestoneProgress.slug, 'hello-btn');
      assert.equal(statusJson.milestoneProgress.executionMode, 'manager-nested');
      assert.equal(statusJson.milestoneProgress.subagents.length, 1);
      assert.equal(statusJson.milestoneProgress.checkpoints.length, 1);
      assert.equal(statusJson.milestoneProgress.alerts.length, 1);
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

    const legacyDoc = JSON.parse(run(process.execPath, ['.dev-coach/scripts/doctor.mjs', '--json'], existingProj));
    assert.equal(legacyDoc.ok, true);
    assert.equal(legacyDoc.codexNesting.nestingReady, false);
    assert.equal(legacyDoc.codexNesting.fallbackMode, 'flat-fallback');

    const fixCodexRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs', '--fix-codex', '--json'], existingProj)
    );
    assert.equal(fixCodexRes.ok, true);
    assert.equal(fixCodexRes.fixCodex.changed, true);
    assert.equal(fixCodexRes.codexNesting.nestingReady, true);
    assert.equal(fixCodexRes.codexNesting.fallbackMode, 'manager-nested');
    const upgradedToml = fs.readFileSync(path.join(existingProj, '.codex/config.toml'), 'utf8');
    assert.ok(upgradedToml.includes('model = "o3"'), '--fix-codex 必须保留原有自定义配置');
    assert.ok(upgradedToml.includes('max_depth = 2') && upgradedToml.includes('[agents.coach-manager]'));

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

    // 7. 配套 /ceshijiaofu 部署、doctor 负向校验与 qa-check.mjs 全分支门禁验证
    const qaProj = path.join(tmpRoot, 'paired-qa-proj');
    fs.mkdirSync(qaProj, { recursive: true });
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', qaProj], tmpRoot);
    verifyCommonFiles(qaProj, ['cursor', 'codex']);
    const qaProjState = JSON.parse(fs.readFileSync(path.join(qaProj, '.dev-coach/state.json'), 'utf8'));
    assert.deepEqual(qaProjState.modules, ['dev', 'qa']);
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], qaProj);

    // 7a. qa-check.mjs 全分支（含缺陷单忽略、带条件交付+P0阻断、--json、指定报告路径、非法参数）
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs'], qaProj);
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--require-pass'], qaProj, true);

    const defectSheetPath = path.join(qaProj, 'qa/reports/2026-12-13-defects.md');
    fs.writeFileSync(
      defectSheetPath,
      [
        '# 缺陷单（2026-12-13）',
        '',
        '- [ ] [P0] DEF-001 点击登录按钮直接白屏',
        '  - **状态**：待用户确认',
        '',
      ].join('\n'),
      'utf8'
    );
    const noReportJson = JSON.parse(run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--json'], qaProj));
    assert.equal(noReportJson.hasReport, false, 'findLatestReport 不得将 YYYY-MM-DD-defects.md 误认为交付测试报告');
    assert.equal(noReportJson.ok, true);
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--require-pass'], qaProj, true);

    const passReportPath = path.join(qaProj, 'qa/reports/2026-12-13-release-test.md');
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
        '## 缺陷清单（缺陷单）',
        '无',
        '',
        '## 人工终检清单',
        '1. 打开首页确认显示正常',
        '',
      ].join('\n'),
      'utf8'
    );
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--require-pass'], qaProj);
    const passJson = JSON.parse(run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--require-pass', '--json'], qaProj));
    assert.equal(passJson.ok, true);
    assert.equal(passJson.report.conclusion, '建议交付');

    const conflictPassP0Path = path.join(qaProj, 'qa/reports/2026-12-13-release-test-2.md');
    fs.writeFileSync(
      conflictPassP0Path,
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
        '## 缺陷清单（缺陷单）',
        '- [ ] [P0] DEF-001 点击登录按钮直接白屏',
        '',
        '## 人工终检清单',
        '1. 点击登录按钮',
        '',
      ].join('\n'),
      'utf8'
    );
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs'], qaProj, true);

    const conflictCondP0Path = path.join(qaProj, 'qa/reports/2026-12-13-release-test-3.md');
    fs.writeFileSync(
      conflictCondP0Path,
      [
        '# 交付整体测试报告（demo）',
        '',
        '- 结论: 带条件交付',
        '',
        '## 测试基准与范围',
        '- 测试登录',
        '',
        '## 自动验证证据',
        '- 构建成功',
        '',
        '## 缺陷清单（缺陷单）',
        '- [ ] [P0] DEF-001 点击登录按钮直接白屏',
        '',
        '## 人工终检清单',
        '1. 点击登录按钮',
        '',
      ].join('\n'),
      'utf8'
    );
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs'], qaProj, true);

    const condP1Path = path.join(qaProj, 'qa/reports/2026-12-13-release-test-4.md');
    fs.writeFileSync(
      condP1Path,
      [
        '# 交付整体测试报告（demo）',
        '',
        '- 结论: 带条件交付',
        '',
        '## 测试基准与范围',
        '- 测试登录',
        '',
        '## 自动验证证据',
        '- 构建成功',
        '',
        '## 缺陷清单（缺陷单）',
        '- [ ] [P1] DEF-002 输入超长昵称页面错位',
        '',
        '## 人工终检清单',
        '1. 输入超长昵称确认提示',
        '',
      ].join('\n'),
      'utf8'
    );
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs'], qaProj);
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--require-pass'], qaProj, true);

    const blockedReportPath = path.join(qaProj, 'qa/reports/2026-12-13-release-test-5.md');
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
        '## 缺陷清单（缺陷单）',
        '- [ ] [P0] DEF-001 点击登录按钮直接白屏',
        '',
        '## 人工终检清单',
        '1. 点击登录按钮',
        '',
      ].join('\n'),
      'utf8'
    );
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs'], qaProj);
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--require-pass'], qaProj, true);

    // 指定报告路径 + --json + 非法参数/不存在路径校验
    const explicitJson = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/qa-check.mjs', 'qa/reports/2026-12-13-release-test.md', '--require-pass', '--json'],
        qaProj
      )
    );
    assert.equal(explicitJson.ok, true);
    assert.equal(explicitJson.reportPath, 'qa/reports/2026-12-13-release-test.md');
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--bad-flag'], qaProj, true);
    run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', 'qa/reports/not-exist.md'], qaProj, true);

    // 7b. doctor.mjs 负向校验（旧版仅 qa 模块 state.json 拦截 + 缺失 /ceshijiaofu 文件检测）
    const origStateRaw = fs.readFileSync(path.join(qaProj, '.dev-coach/state.json'), 'utf8');
    const legacyQaOnlyState = { ...JSON.parse(origStateRaw), modules: ['qa'] };
    fs.writeFileSync(path.join(qaProj, '.dev-coach/state.json'), JSON.stringify(legacyQaOnlyState, null, 2), 'utf8');
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], qaProj, true);
    fs.writeFileSync(path.join(qaProj, '.dev-coach/state.json'), origStateRaw, 'utf8');
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], qaProj);

    fs.rmSync(path.join(qaProj, '.cursor/commands/ceshijiaofu.md'));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], qaProj, true);
    console.log('✅ 7. 配套 /ceshijiaofu 部署、doctor 负向校验与 qa-check.mjs 全分支门禁验证通过');

    // 8. GitHub / 远端一键更新机制 (/gengxin + update.mjs) 全链路端到端验证
    const updRoot = path.join(tmpRoot, 'update-e2e');
    const bareKitDir = path.join(updRoot, 'remote-kit.git');
    const workKitDir = path.join(updRoot, 'work-kit');
    fs.mkdirSync(bareKitDir, { recursive: true });
    run('git', ['init', '--bare'], bareKitDir);
    run('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], bareKitDir);

    const bareKitUrl = pathToFileURL(bareKitDir).href;
    run('git', ['clone', cloneSource, workKitDir], updRoot);
    run('git', ['checkout', '-B', 'main'], workKitDir);
    run('git', ['remote', 'set-url', 'origin', bareKitUrl], workKitDir);
    run('git', ['push', '-u', 'origin', 'main'], workKitDir);
    const commitV1 = run('git', ['rev-parse', 'HEAD'], workKitDir).trim();

    // 8a. 构造 3 个已部署目标项目：managed 双端 / cursor 单端 / stealth 隐身接管
    const managedProj = path.join(updRoot, 'proj-managed');
    fs.mkdirSync(path.join(managedProj, 'src'), { recursive: true });
    fs.mkdirSync(path.join(managedProj, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(managedProj, 'src/app.js'), 'export const v = 1;\n', 'utf8');
    fs.writeFileSync(path.join(managedProj, 'AGENTS.md'), '# User Custom Header\nKeep my custom rules.\n', 'utf8');
    fs.writeFileSync(path.join(managedProj, '.codex/config.toml'), 'model = "custom-keep"\n', 'utf8');

    run('git', ['clone', '--depth', '1', bareKitUrl, '.dev-coach-tmp'], managedProj);
    run(process.execPath, ['.dev-coach-tmp/scripts/bootstrap.mjs', '--target', '.'], managedProj);
    fs.rmSync(path.join(managedProj, '.dev-coach-tmp'), { recursive: true, force: true });

    fs.mkdirSync(path.join(managedProj, 'specs/active/user-feat'), { recursive: true });
    fs.writeFileSync(path.join(managedProj, 'specs/active/user-feat/brief.md'), '# 用户提案\n\n- 状态: 已确认\n', 'utf8');
    fs.writeFileSync(path.join(managedProj, 'qa/reports/2026-12-14-release-test.md'), '# 历史测试报告\n- 结论: 建议交付\n', 'utf8');
    run(
      process.execPath,
      [
        '.dev-coach/scripts/progress.mjs',
        'init-config',
        '--mode',
        'managed',
        '--category',
        'non-ui',
        '--project-name',
        'KeepManaged',
        '--json',
      ],
      managedProj
    );
    run(
      process.execPath,
      [
        '.dev-coach/scripts/progress.mjs',
        'init-milestone',
        '--slug',
        'user-feat',
        '--id',
        'M1',
        '--title',
        '保留里程碑进度',
        '--tasks-json',
        JSON.stringify([{ id: 'T1', title: 'Keep task', wave: 1 }]),
        '--json',
      ],
      managedProj
    );

    const managedStateV1 = JSON.parse(fs.readFileSync(path.join(managedProj, '.dev-coach/state.json'), 'utf8'));
    assert.equal(managedStateV1.sourceRepo, bareKitUrl);
    assert.equal(managedStateV1.sourceBranch, 'main');
    assert.equal(managedStateV1.sourceCommit, commitV1);

    const checkNoUpdate = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/update.mjs', '--check', '--json'], managedProj)
    );
    assert.equal(checkNoUpdate.ok, true);
    assert.equal(checkNoUpdate.hasUpdate, false);

    const applyNoUpdate = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/update.mjs', 'apply', '--json'], managedProj)
    );
    assert.equal(applyNoUpdate.ok, true);
    assert.equal(applyNoUpdate.alreadyUpToDate, true);
    assert.equal(applyNoUpdate.updated, false);
    assert.equal(applyNoUpdate.doctorPassed, true);
    assert.equal(applyNoUpdate.codexNesting?.exists, true);
    assert.equal(applyNoUpdate.codexNesting?.nestingReady, false);
    assert.ok(
      Array.isArray(applyNoUpdate.notices) &&
        applyNoUpdate.notices.some(
          (n) => n.includes('.codex/config.toml') && n.includes('--fix-codex') && n.includes('/first')
        ),
      `alreadyUpToDate 时旧版 .codex/config.toml 仍应输出升级提示，实际=${JSON.stringify(applyNoUpdate.notices)}`
    );
    assert.equal(
      fs.readFileSync(path.join(managedProj, '.codex/config.toml'), 'utf8').replace(/\r\n/g, '\n'),
      'model = "custom-keep"\n'
    );

    const applyNoUpdateHuman = run(process.execPath, ['.dev-coach/scripts/update.mjs', 'apply'], managedProj);
    assert.ok(
      applyNoUpdateHuman.includes('当前已是最新版本') &&
        applyNoUpdateHuman.includes('💡 升级提示') &&
        applyNoUpdateHuman.includes('--fix-codex'),
      `alreadyUpToDate 人类输出应包含升级提示，实际:\n${applyNoUpdateHuman}`
    );
    assert.equal(
      fs.readFileSync(path.join(managedProj, '.codex/config.toml'), 'utf8').replace(/\r\n/g, '\n'),
      'model = "custom-keep"\n'
    );

    // alreadyUpToDate 时若必需受管文件缺失，必须如实报告 doctorPassed: false / ok: false（恢复后保持健康）
    const noUpdFirstCmdPath = path.join(managedProj, '.cursor/commands/first.md');
    const savedNoUpdFirstCmd = fs.readFileSync(noUpdFirstCmdPath);
    fs.rmSync(noUpdFirstCmdPath);
    try {
      const brokenNoUpdate = JSON.parse(
        run(process.execPath, ['.dev-coach/scripts/update.mjs', 'apply', '--json'], managedProj, true)
      );
      assert.equal(brokenNoUpdate.ok, false);
      assert.equal(brokenNoUpdate.alreadyUpToDate, true);
      assert.equal(brokenNoUpdate.doctorPassed, false);
      assert.ok(
        Array.isArray(brokenNoUpdate.notices) &&
          brokenNoUpdate.notices.some((n) => n.includes('--fix-codex')),
        `alreadyUpToDate 体检失败时仍应保留升级提示，实际=${JSON.stringify(brokenNoUpdate.notices)}`
      );
      const brokenNoUpdateHuman = run(
        process.execPath,
        ['.dev-coach/scripts/update.mjs', 'apply'],
        managedProj,
        true
      );
      assert.ok(
        brokenNoUpdateHuman.includes('💡 升级提示') && brokenNoUpdateHuman.includes('❌'),
        `alreadyUpToDate 体检失败人类输出应含提示与错误，实际:\n${brokenNoUpdateHuman}`
      );
    } finally {
      fs.writeFileSync(noUpdFirstCmdPath, savedNoUpdFirstCmd);
    }

    // Cursor 单端项目
    const cursorUpdProj = path.join(updRoot, 'proj-cursor-only');
    fs.mkdirSync(cursorUpdProj, { recursive: true });
    run('git', ['clone', '--depth', '1', bareKitUrl, '.dev-coach-tmp'], cursorUpdProj);
    run(process.execPath, ['.dev-coach-tmp/scripts/bootstrap.mjs', '--target', '.', '--agents', 'cursor'], cursorUpdProj);
    fs.rmSync(path.join(cursorUpdProj, '.dev-coach-tmp'), { recursive: true, force: true });

    // stealth 隐身接管项目（含已跟踪 AGENTS.md 与 .gitignore）
    const stealthProj = path.join(updRoot, 'proj-stealth');
    fs.mkdirSync(path.join(stealthProj, 'src'), { recursive: true });
    run('git', ['init'], stealthProj);
    run('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], stealthProj);
    fs.writeFileSync(path.join(stealthProj, 'AGENTS.md'), '# Repo Original Agents\nDo not modify me.\n', 'utf8');
    fs.writeFileSync(path.join(stealthProj, '.gitignore'), 'node_modules/\n', 'utf8');
    fs.writeFileSync(path.join(stealthProj, 'src/main.js'), 'console.log("stealth");\n', 'utf8');
    run('git', ['add', '-A'], stealthProj);
    run('git', ['-c', 'user.name=Orig', '-c', 'user.email=orig@local', 'commit', '-m', 'init'], stealthProj);
    const origStealthAgents = fs.readFileSync(path.join(stealthProj, 'AGENTS.md'), 'utf8');
    const origStealthGitignore = fs.readFileSync(path.join(stealthProj, '.gitignore'), 'utf8');

    const kitRunnerForTakeover = path.join(updRoot, 'kit-runner-takeover');
    run('git', ['clone', '--depth', '1', bareKitUrl, kitRunnerForTakeover], updRoot);
    run(
      process.execPath,
      [
        path.join(kitRunnerForTakeover, 'kit/tools/continue.mjs'),
        'takeover',
        '--source',
        stealthProj,
        '--mode',
        'stealth',
        '--skip-probe',
        '--json',
      ],
      updRoot
    );
    const stealthStateV1 = JSON.parse(fs.readFileSync(path.join(stealthProj, '.dev-coach/state.json'), 'utf8'));
    assert.equal(stealthStateV1.sourceRepo, bareKitUrl);
    assert.equal(stealthStateV1.mode, 'stealth');

    // 8b. 向模拟 GitHub 裸仓库推送 v1.2.0 更新（含新技能、agents-entry 变更与 update.mjs 自更新）
    const pkgV2 = JSON.parse(fs.readFileSync(path.join(workKitDir, 'package.json'), 'utf8'));
    pkgV2.version = '1.2.0';
    fs.writeFileSync(path.join(workKitDir, 'package.json'), JSON.stringify(pkgV2, null, 2) + '\n', 'utf8');
    const agentsEntryV2Path = path.join(workKitDir, 'kit/rules/agents-entry.md');
    fs.writeFileSync(
      agentsEntryV2Path,
      fs.readFileSync(agentsEntryV2Path, 'utf8') + '\n<!-- release-marker-v1.2.0 -->\n',
      'utf8'
    );
    const updateToolV2Path = path.join(workKitDir, 'kit/tools/update.mjs');
    fs.writeFileSync(
      updateToolV2Path,
      fs.readFileSync(updateToolV2Path, 'utf8') + '\n// self-updated-v1.2.0\n',
      'utf8'
    );
    const demoSkillDir = path.join(workKitDir, 'kit/skills/99-update-demo');
    fs.mkdirSync(demoSkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(demoSkillDir, 'SKILL.md'),
      '---\nname: 99-update-demo\ndescription: 更新测试示例技能\n---\n\n# 示例技能 v1.2.0\n',
      'utf8'
    );
    const demoCursorAgent = path.join(workKitDir, 'kit/agents/cursor/coach-demo.md');
    const demoCodexAgent = path.join(workKitDir, 'kit/agents/codex/coach-demo.toml');
    fs.writeFileSync(
      demoCursorAgent,
      '---\nname: coach-demo\ndescription: 更新测试示例子分身\nreadonly: true\n---\n\n# Demo Agent\n',
      'utf8'
    );
    fs.writeFileSync(demoCodexAgent, 'developer_instructions = "demo agent"\n', 'utf8');
    run('git', ['add', '-A'], workKitDir);
    run('git', ['-c', 'user.name=Maintainer', '-c', 'user.email=maintainer@local', 'commit', '-m', 'release v1.2.0'], workKitDir);
    run('git', ['push', 'origin', 'main'], workKitDir);
    const commitV2 = run('git', ['rev-parse', 'HEAD'], workKitDir).trim();

    // --check 必须发现更新但不修改任何本地文件
    const checkHasUpdate = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/update.mjs', '--check', '--json'], managedProj)
    );
    assert.equal(checkHasUpdate.hasUpdate, true);
    assert.equal(checkHasUpdate.remoteCommit, commitV2);
    assert.ok(!fs.existsSync(path.join(managedProj, '.cursor/skills/99-update-demo/SKILL.md')), '--check 不得修改本地文件');

    // 在 managed 项目执行更新
    const updManagedRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/update.mjs', '--json'], managedProj)
    );
    assert.equal(updManagedRes.ok, true);
    assert.equal(updManagedRes.updated, true);
    assert.equal(updManagedRes.previousVersion, '1.1.0');
    assert.equal(updManagedRes.newVersion, '1.2.0');
    assert.equal(updManagedRes.newCommit, commitV2);
    assert.equal(updManagedRes.latestCommitMessage, 'release v1.2.0');
    assert.ok(updManagedRes.added.includes('.cursor/skills/99-update-demo/SKILL.md'));
    assert.ok(updManagedRes.added.includes('.codex/skills/99-update-demo/SKILL.md'));
    assert.ok(updManagedRes.added.includes('.cursor/agents/coach-demo.md'));
    assert.ok(updManagedRes.added.includes('.codex/agents/coach-demo.toml'));
    assert.ok(updManagedRes.updatedFiles.includes('.dev-coach/scripts/update.mjs'));
    assert.ok(updManagedRes.doctorPassed);
    assert.ok(Array.isArray(updManagedRes.notices) && updManagedRes.notices.length >= 1, '旧版 .codex/config.toml 应输出非破坏性升级提示');
    assert.ok(
      updManagedRes.notices.some((n) => n.includes('.codex/config.toml') && n.includes('--fix-codex')),
      `升级提示应包含 --fix-codex 指引，实际=${JSON.stringify(updManagedRes.notices)}`
    );

    const managedAgentsV2 = fs.readFileSync(path.join(managedProj, 'AGENTS.md'), 'utf8');
    assert.ok(managedAgentsV2.includes('# User Custom Header') && managedAgentsV2.includes('Keep my custom rules.'));
    assert.ok(managedAgentsV2.includes('<!-- release-marker-v1.2.0 -->'));
    assert.equal(fs.readFileSync(path.join(managedProj, 'src/app.js'), 'utf8').replace(/\r\n/g, '\n'), 'export const v = 1;\n');
    assert.equal(fs.readFileSync(path.join(managedProj, '.codex/config.toml'), 'utf8').replace(/\r\n/g, '\n'), 'model = "custom-keep"\n');
    assert.ok(fs.existsSync(path.join(managedProj, 'specs/active/user-feat/brief.md')));
    assert.ok(fs.existsSync(path.join(managedProj, 'qa/reports/2026-12-14-release-test.md')));
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(managedProj, '.dev-coach/config.json'), 'utf8')).projectName,
      'KeepManaged'
    );
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(managedProj, '.dev-coach/milestone-progress.json'), 'utf8')).milestoneTitle,
      '保留里程碑进度'
    );
    assert.ok(fs.readFileSync(path.join(managedProj, '.dev-coach/scripts/update.mjs'), 'utf8').includes('self-updated-v1.2.0'));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], managedProj);

    // 在 cursor 单端项目执行更新：不产生 .codex
    const updCursorRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/update.mjs', '--json'], cursorUpdProj)
    );
    assert.equal(updCursorRes.ok, true);
    assert.equal(updCursorRes.updated, true);
    assert.ok(fs.existsSync(path.join(cursorUpdProj, '.cursor/skills/99-update-demo/SKILL.md')));
    assert.ok(!fs.existsSync(path.join(cursorUpdProj, '.codex')), 'cursor 单端项目更新后不得生成 .codex');
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], cursorUpdProj);

    // 在 stealth 隐身项目执行更新：原 AGENTS.md、.gitignore 与 git status 必须干净
    const updStealthRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/update.mjs', '--json'], stealthProj)
    );
    assert.equal(updStealthRes.ok, true);
    assert.equal(updStealthRes.updated, true);
    assert.equal(updStealthRes.mode, 'stealth');
    assert.equal(fs.readFileSync(path.join(stealthProj, 'AGENTS.md'), 'utf8'), origStealthAgents);
    assert.equal(fs.readFileSync(path.join(stealthProj, '.gitignore'), 'utf8'), origStealthGitignore);
    assert.ok(
      fs.readFileSync(path.join(stealthProj, '.dev-coach/AGENTS.dev-coach.md'), 'utf8').includes('<!-- release-marker-v1.2.0 -->')
    );
    assert.equal(run('git', ['status', '--porcelain'], stealthProj).trim(), '', 'stealth 项目更新后 git status 必须干净');
    const stealthContState = JSON.parse(fs.readFileSync(path.join(stealthProj, '.dev-coach/continue-state.json'), 'utf8'));
    assert.ok(stealthContState.createdFiles.includes('.cursor/skills/99-update-demo/SKILL.md'));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], stealthProj);

    // 8c. 推送 v1.3.0（移除示例技能与示例子分身）：验证未改文件自动清理，用户本地改过的文件保留
    pkgV2.version = '1.3.0';
    fs.writeFileSync(path.join(workKitDir, 'package.json'), JSON.stringify(pkgV2, null, 2) + '\n', 'utf8');
    fs.rmSync(demoSkillDir, { recursive: true, force: true });
    fs.rmSync(demoCursorAgent, { force: true });
    fs.rmSync(demoCodexAgent, { force: true });
    run('git', ['add', '-A'], workKitDir);
    run('git', ['-c', 'user.name=Maintainer', '-c', 'user.email=maintainer@local', 'commit', '-m', 'release v1.3.0 remove demo'], workKitDir);
    run('git', ['push', 'origin', 'main'], workKitDir);

    const customCodexSkill = path.join(managedProj, '.codex/skills/99-update-demo/SKILL.md');
    fs.writeFileSync(customCodexSkill, '# 用户本地魔改的旧技能\n', 'utf8');
    const customCodexAgent = path.join(managedProj, '.codex/agents/coach-demo.toml');
    fs.writeFileSync(customCodexAgent, 'developer_instructions = "user custom agent"\n', 'utf8');

    const updV3Res = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/update.mjs', '--json'], managedProj)
    );
    assert.equal(updV3Res.ok, true);
    assert.equal(updV3Res.newVersion, '1.3.0');
    assert.ok(updV3Res.removed.includes('.cursor/skills/99-update-demo/SKILL.md'));
    assert.ok(updV3Res.removed.includes('.cursor/agents/coach-demo.md'));
    assert.ok(!fs.existsSync(path.join(managedProj, '.cursor/skills/99-update-demo')), '清理后应移除空技能目录');
    assert.ok(!fs.existsSync(path.join(managedProj, '.cursor/agents/coach-demo.md')), '清理后应移除未修改的旧受管 Cursor 子分身');
    assert.ok(updV3Res.preservedCustomFiles.includes('.codex/skills/99-update-demo/SKILL.md'));
    assert.ok(updV3Res.preservedCustomFiles.includes('.codex/agents/coach-demo.toml'));
    assert.ok(fs.existsSync(customCodexSkill), '用户本地修改过的旧受管文件必须保留');
    assert.ok(fs.existsSync(customCodexAgent), '用户本地修改过的旧受管 Codex 子分身必须保留');

    // 8d. --force 恢复损坏文件、缺失 sourceRepo 兜底、非法源拒绝与源仓库自更新拦截
    fs.rmSync(path.join(managedProj, '.cursor/commands/gengxin.md'));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], managedProj, true);
    const forcedRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/update.mjs', '--force', '--json'], managedProj)
    );
    assert.equal(forcedRes.ok, true);
    assert.equal(forcedRes.forced, true);
    assert.ok(fs.existsSync(path.join(managedProj, '.cursor/commands/gengxin.md')));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], managedProj);

    // 模拟老项目缺少 sourceRepo 时先报错，再通过 --source 恢复并自动记住
    const mStatePath = path.join(managedProj, '.dev-coach/state.json');
    const mStateBefore = JSON.parse(fs.readFileSync(mStatePath, 'utf8'));
    delete mStateBefore.sourceRepo;
    delete mStateBefore.sourceCommit;
    fs.writeFileSync(mStatePath, JSON.stringify(mStateBefore, null, 2) + '\n', 'utf8');
    run(process.execPath, ['.dev-coach/scripts/update.mjs', '--check'], managedProj, true);
    const recoverRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/update.mjs', '--source', bareKitUrl, '--json'], managedProj)
    );
    assert.equal(recoverRes.ok, true);
    const mStateAfterRecover = JSON.parse(fs.readFileSync(mStatePath, 'utf8'));
    assert.equal(mStateAfterRecover.sourceRepo, bareKitUrl);

    // 非法非套件仓库必须拒绝且不破坏现有文件
    const invalidBare = path.join(updRoot, 'invalid-repo.git');
    const invalidSeed = path.join(updRoot, 'invalid-seed');
    fs.mkdirSync(invalidBare, { recursive: true });
    fs.mkdirSync(invalidSeed, { recursive: true });
    run('git', ['init', '--bare'], invalidBare);
    run('git', ['init'], invalidSeed);
    fs.writeFileSync(path.join(invalidSeed, 'README.md'), 'not a kit\n', 'utf8');
    run('git', ['add', '-A'], invalidSeed);
    run('git', ['-c', 'user.name=Bad', '-c', 'user.email=bad@local', 'commit', '-m', 'bad'], invalidSeed);
    run('git', ['remote', 'add', 'origin', pathToFileURL(invalidBare).href], invalidSeed);
    run('git', ['push', 'origin', 'HEAD:main'], invalidSeed);
    run(
      process.execPath,
      ['.dev-coach/scripts/update.mjs', '--source', pathToFileURL(invalidBare).href, '--force'],
      managedProj,
      true
    );
    assert.equal(JSON.parse(fs.readFileSync(mStatePath, 'utf8')).sourceRepo, bareKitUrl);

    // 禁止对源套件仓库本身执行 update.mjs --target
    run(
      process.execPath,
      [path.join(REPO_ROOT, 'kit/tools/update.mjs'), '--target', REPO_ROOT, '--check'],
      tmpRoot,
      true
    );

    console.log('✅ 8. GitHub/远端一键更新机制 (/gengxin + update.mjs) 全链路 E2E 测试通过');
}

async function main() {
  let cli;
  try {
    cli = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }
  if (cli.help) {
    printUsage();
    process.exit(0);
  }

  if (!fs.existsSync(path.join(REPO_ROOT, '.git'))) {
    throw new Error(`源仓库 ${REPO_ROOT} 尚未初始化 Git (.git 不存在)，无法执行本地 clone E2E 测试`);
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-coach-e2e-'));
  console.log(`🧪 E2E 隔离测试根目录: ${tmpRoot}`);

  try {
    const cloneSource = prepareCloneSource(tmpRoot);

    if (cli.suite === 'existing') {
      console.log('⚠️ 仅运行既有 Dev+QA 回归测试（已显式跳过 repo-continuation 套件）');
      await runExistingSteps(tmpRoot, cloneSource);
    } else if (cli.suite === 'continue') {
      await runContinuationE2E({
        repoRoot: REPO_ROOT,
        tmpRoot,
        cloneSource,
        run,
        rmDirRobust,
        httpRequest,
        stopProcess,
        startBoardServer,
        reserveConsecutivePorts,
        closeServers,
      });
    } else {
      await runExistingSteps(tmpRoot, cloneSource);
      await runContinuationE2E({
        repoRoot: REPO_ROOT,
        tmpRoot,
        cloneSource,
        run,
        rmDirRobust,
        httpRequest,
        stopProcess,
        startBoardServer,
        reserveConsecutivePorts,
        closeServers,
      });
    }

    console.log('\n🎉 全部 E2E 端到端测试场景通过！');
  } finally {
    rmDirRobust(tmpRoot);
  }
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
    return path.resolve(process.argv[1]) === __filename;
  }
}

export {
  run,
  prepareCloneSource,
  verifyCommonFiles,
  httpRequest,
  stopProcess,
  startBoardServer,
  reserveConsecutivePorts,
  closeServers,
};

if (isMainModule()) {
  main().catch((err) => {
    console.error(`\n❌ E2E 测试失败：\n${err.stack || err.message}`);
    process.exit(1);
  });
}
