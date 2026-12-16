#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runContinuationE2E } from './e2e-continue.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function printUsage() {
  console.log('用法: node scripts/e2e-test.mjs [--suite=all|existing|continue] [--existing-only] [--help]');
  console.log('选项:');
  console.log('  --suite=all       运行全部既有回归 (Steps 0-12) 与接续开发助手 5 层测试 (默认)');
  console.log('  --existing-only   等价于 --suite=existing，仅运行既有 Dev+QA 回归测试 (Steps 0-12)');
  console.log('  --suite=existing  仅运行既有 Dev+QA 回归测试 (Steps 0-12)');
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
  assert.ok(agentsContent.includes('/dc-ceshijiaofu') && agentsContent.includes('/dc-qa'), 'AGENTS.md 缺少 /dc-ceshijiaofu / /dc-qa 说明');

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
    '.dev-coach/scripts/command-style.mjs',
    '.dev-coach/scripts/doc-sync.mjs',
    '.dev-coach/scripts/worktree.mjs',
    '.dev-coach/scripts/legacy-archive.mjs',
    '.dev-coach/scripts/qa-check.mjs',
    'specs/project.md',
    'specs/backlog.md',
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
  assert.ok(manifestFiles['.dev-coach/scripts/command-style.mjs'], 'manifest 缺少 .dev-coach/scripts/command-style.mjs');
  assert.ok(manifestFiles['.dev-coach/scripts/doc-sync.mjs'], 'manifest 缺少 .dev-coach/scripts/doc-sync.mjs');
  assert.ok(manifestFiles['.dev-coach/scripts/worktree.mjs'], 'manifest 缺少 .dev-coach/scripts/worktree.mjs');
  assert.ok(manifestFiles['.dev-coach/scripts/qa-check.mjs'], 'manifest 缺少 .dev-coach/scripts/qa-check.mjs');
  assert.ok(manifestFiles['.dev-coach/scripts/update.mjs'], 'manifest 缺少 .dev-coach/scripts/update.mjs');
  assert.ok(manifestFiles['.dev-coach/scripts/legacy-archive.mjs'], 'manifest 缺少 .dev-coach/scripts/legacy-archive.mjs');

  const hasCursor = expectedAdapters.includes('cursor');
  const hasCodex = expectedAdapters.includes('codex');
  // 默认 commandStyle='both' 时，5 组可切换指令各生成拼音+英文双份技能，即源技能数 + 5
  const expectedSkillCount = countSourceSkills(REPO_ROOT) + 5;

  assert.equal(fs.existsSync(path.join(projDir, '.cursor')), hasCursor, '.cursor 存在性不符合预期');
  assert.equal(fs.existsSync(path.join(projDir, '.codex')), hasCodex, '.codex 存在性不符合预期');
  if (hasCursor) {
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/rules/dev-coach.mdc')), '缺少 Cursor dev-coach.mdc');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/rules/qa-coach.mdc')), '缺少 Cursor qa-coach.mdc');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands/dc-init.md')), '缺少 Cursor /dc-init 命令');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands/dc-tongbu.md')), '缺少 Cursor /dc-tongbu 命令');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands/dc-sync.md')), '缺少 Cursor /dc-sync 命令');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands/dc-ceshijiaofu.md')), '缺少 Cursor /dc-ceshijiaofu 命令');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands/dc-qa.md')), '缺少 Cursor /dc-qa 命令');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands/dc-gengxin.md')), '缺少 Cursor /dc-gengxin 命令');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands/dc-update.md')), '缺少 Cursor /dc-update 命令');
    assert.equal(fs.readdirSync(path.join(projDir, '.cursor/commands')).length, 11, 'Cursor 命令数量应为 11');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/skills/dc-init/SKILL.md')), '缺少 Cursor dc-init 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/skills/08-subagent-dispatch/SKILL.md')), '缺少 Cursor 08-subagent-dispatch 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/skills/dc-tongbu/SKILL.md')), '缺少 Cursor dc-tongbu 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/skills/dc-sync/SKILL.md')), '缺少 Cursor dc-sync 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/skills/dc-ceshijiaofu/SKILL.md')), '缺少 Cursor dc-ceshijiaofu 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/skills/dc-qa/SKILL.md')), '缺少 Cursor dc-qa 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/skills/dc-gengxin/SKILL.md')), '缺少 Cursor dc-gengxin 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.cursor/skills/dc-update/SKILL.md')), '缺少 Cursor dc-update 技能');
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
    assert.ok(manifestFiles['.cursor/commands/dc-init.md'], 'manifest 缺少 .cursor/commands/dc-init.md');
    assert.ok(manifestFiles['.cursor/commands/dc-tongbu.md'], 'manifest 缺少 .cursor/commands/dc-tongbu.md');
    assert.ok(manifestFiles['.cursor/commands/dc-sync.md'], 'manifest 缺少 .cursor/commands/dc-sync.md');
    assert.ok(manifestFiles['.cursor/commands/dc-ceshijiaofu.md'], 'manifest 缺少 .cursor/commands/dc-ceshijiaofu.md');
    assert.ok(manifestFiles['.cursor/commands/dc-qa.md'], 'manifest 缺少 .cursor/commands/dc-qa.md');
    assert.ok(manifestFiles['.cursor/commands/dc-gengxin.md'], 'manifest 缺少 .cursor/commands/dc-gengxin.md');
    assert.ok(manifestFiles['.cursor/commands/dc-update.md'], 'manifest 缺少 .cursor/commands/dc-update.md');
    assert.ok(manifestFiles['.cursor/skills/dc-init/SKILL.md'], 'manifest 缺少 .cursor/skills/dc-init/SKILL.md');
    assert.ok(manifestFiles['.cursor/skills/dc-tongbu/SKILL.md'], 'manifest 缺少 .cursor/skills/dc-tongbu/SKILL.md');
    assert.ok(manifestFiles['.cursor/skills/dc-sync/SKILL.md'], 'manifest 缺少 .cursor/skills/dc-sync/SKILL.md');
    assert.ok(manifestFiles['.cursor/skills/dc-ceshijiaofu/SKILL.md'], 'manifest 缺少 .cursor/skills/dc-ceshijiaofu/SKILL.md');
    assert.ok(manifestFiles['.cursor/skills/dc-qa/SKILL.md'], 'manifest 缺少 .cursor/skills/dc-qa/SKILL.md');
    assert.ok(manifestFiles['.cursor/skills/dc-gengxin/SKILL.md'], 'manifest 缺少 .cursor/skills/dc-gengxin/SKILL.md');
    assert.ok(manifestFiles['.cursor/skills/dc-update/SKILL.md'], 'manifest 缺少 .cursor/skills/dc-update/SKILL.md');
  }
  if (hasCodex) {
    assert.ok(fs.existsSync(path.join(projDir, '.codex/config.toml')), '缺少 Codex config.toml');
    assert.ok(fs.existsSync(path.join(projDir, '.codex/skills/dc-init/SKILL.md')), '缺少 Codex dc-init 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.codex/skills/08-subagent-dispatch/SKILL.md')), '缺少 Codex 08-subagent-dispatch 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.codex/skills/dc-tongbu/SKILL.md')), '缺少 Codex dc-tongbu 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.codex/skills/dc-sync/SKILL.md')), '缺少 Codex dc-sync 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.codex/skills/dc-ceshijiaofu/SKILL.md')), '缺少 Codex dc-ceshijiaofu 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.codex/skills/dc-qa/SKILL.md')), '缺少 Codex dc-qa 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.codex/skills/dc-gengxin/SKILL.md')), '缺少 Codex dc-gengxin 技能');
    assert.ok(fs.existsSync(path.join(projDir, '.codex/skills/dc-update/SKILL.md')), '缺少 Codex dc-update 技能');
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
    assert.ok(manifestFiles['.codex/skills/dc-init/SKILL.md'], 'manifest 缺少 .codex/skills/dc-init/SKILL.md');
    assert.ok(manifestFiles['.codex/skills/dc-tongbu/SKILL.md'], 'manifest 缺少 .codex/skills/dc-tongbu/SKILL.md');
    assert.ok(manifestFiles['.codex/skills/dc-sync/SKILL.md'], 'manifest 缺少 .codex/skills/dc-sync/SKILL.md');
    assert.ok(manifestFiles['.codex/skills/dc-ceshijiaofu/SKILL.md'], 'manifest 缺少 .codex/skills/dc-ceshijiaofu/SKILL.md');
    assert.ok(manifestFiles['.codex/skills/dc-qa/SKILL.md'], 'manifest 缺少 .codex/skills/dc-qa/SKILL.md');
    assert.ok(manifestFiles['.codex/skills/dc-gengxin/SKILL.md'], 'manifest 缺少 .codex/skills/dc-gengxin/SKILL.md');
    assert.ok(manifestFiles['.codex/skills/dc-update/SKILL.md'], 'manifest 缺少 .codex/skills/dc-update/SKILL.md');
  }
  if (hasCursor && hasCodex) {
    for (const skillName of ['dc-init', '02-spec-propose', '03-spec-apply', 'dc-analyze', 'dc-qa']) {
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
    const newAgentsContent = fs.readFileSync(path.join(newProj, 'AGENTS.md'), 'utf8');
    assert.ok(newAgentsContent.includes('<!-- project-rules:start -->'), '新项目 AGENTS.md 应生成 <!-- project-rules:start --> 区块');
    assert.ok(newAgentsContent.includes('<!-- project-rules:end -->'), '新项目 AGENTS.md 应生成 <!-- project-rules:end --> 区块');
    assert.ok(newAgentsContent.includes('# new-project 项目自身规则'), '新项目 AGENTS.md 应包含项目名项目自身规则标题');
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
    const newReadmePath = path.join(newProj, 'README.md');
    assert.ok(fs.existsSync(newReadmePath), '全新 managed 项目应从 readme-nav.md 生成根目录 README.md');
    const newReadmeRaw = fs.readFileSync(newReadmePath, 'utf8');
    assert.ok(newReadmeRaw.includes('# new-project'), '新项目 README.md 应替换 {{PROJECT_NAME}} 为项目名');
    assert.ok(newReadmeRaw.includes('specs/project.md'), '新项目 README.md 应包含 specs/project.md 导航');
    assert.ok(newReadmeRaw.includes('.dev-coach/legacy-archive/'), '新项目 README.md 应包含 .dev-coach/legacy-archive/ 说明');
    assert.ok(newReadmeRaw.includes('legacy-archive.mjs restore'), '新项目 README.md 应包含 legacy-archive.mjs restore 指引');
    assert.ok(newReadmeRaw.trimEnd().split(/\r?\n/).length <= 35, '新项目 README.md 应保持极简 (<= 35 行)');
    assert.equal(newState.createdReadmeMd, true, '新项目 state.json 应记录 createdReadmeMd: true');
    assert.match(newState.readmeNavSha256 || '', /^[a-f0-9]{64}$/, '新项目 state.json 应记录 64 位十六进制 readmeNavSha256');
    assert.equal(
      newState.readmeNavSha256,
      crypto.createHash('sha256').update(fs.readFileSync(newReadmePath)).digest('hex'),
      'state.readmeNavSha256 应与生成的 README.md SHA-256 一致'
    );

    const docBeforeFirst = JSON.parse(run(process.execPath, ['.dev-coach/scripts/doctor.mjs', '--json'], newProj));
    assert.equal(docBeforeFirst.ok, true);
    assert.equal(docBeforeFirst.codexNesting.nestingReady, true);
    assert.equal(docBeforeFirst.config.exists, false);
    assert.ok(docBeforeFirst.warnings >= 1, '未执行 /dc-init 初始化前 doctor 应给出 config 提示告警');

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
    const devToolsCheck = (docAfterFirst.checks || []).find((c) => c.label === '开发工具脚本 (.dev-coach/scripts/)');
    assert.ok(
      devToolsCheck && devToolsCheck.ok && devToolsCheck.detail.includes('11 个零依赖开发工具全部就绪'),
      `doctor.mjs 应校验 11 个开发工具就绪，实际: ${JSON.stringify(devToolsCheck)}`
    );
    const qaToolsCheck = (docAfterFirst.checks || []).find((c) => c.label === '交付测试工具脚本 (.dev-coach/scripts/)');
    assert.ok(
      qaToolsCheck && qaToolsCheck.ok && qaToolsCheck.detail.includes('qa-check.mjs'),
      `doctor.mjs 应校验 qa-check.mjs 就绪，实际: ${JSON.stringify(qaToolsCheck)}`
    );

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

    // doctor 负向校验：缺失 dc-init 命令或 coach-manager 必须报错，恢复后通过
    const savedFirstCmd = fs.readFileSync(path.join(newProj, '.cursor/commands/dc-init.md'));
    fs.rmSync(path.join(newProj, '.cursor/commands/dc-init.md'));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], newProj, true);
    fs.writeFileSync(path.join(newProj, '.cursor/commands/dc-init.md'), savedFirstCmd);

    const savedManagerMd = fs.readFileSync(path.join(newProj, '.cursor/agents/coach-manager.md'));
    fs.rmSync(path.join(newProj, '.cursor/agents/coach-manager.md'));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], newProj, true);
    fs.writeFileSync(path.join(newProj, '.cursor/agents/coach-manager.md'), savedManagerMd);

    const savedLegacyArchiveTool = fs.readFileSync(path.join(newProj, '.dev-coach/scripts/legacy-archive.mjs'));
    fs.rmSync(path.join(newProj, '.dev-coach/scripts/legacy-archive.mjs'));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], newProj, true);
    fs.writeFileSync(path.join(newProj, '.dev-coach/scripts/legacy-archive.mjs'), savedLegacyArchiveTool);

    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], newProj);
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs'], newProj);
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--require-approved'], newProj, true);

    // 1b. 用户编辑 README.md 后不被覆盖且判定为 existing；大小写不敏感 pre-existing readme.md 保持原样
    const readmeEditedProj = path.join(tmpRoot, 'new-readme-edited');
    fs.mkdirSync(readmeEditedProj, { recursive: true });
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', readmeEditedProj], tmpRoot);
    const editedReadmePath = path.join(readmeEditedProj, 'README.md');
    assert.ok(fs.existsSync(editedReadmePath));
    fs.appendFileSync(editedReadmePath, '\nCustom user section\n', 'utf8');
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', readmeEditedProj], tmpRoot);
    assert.ok(
      fs.readFileSync(editedReadmePath, 'utf8').includes('Custom user section'),
      '用户编辑后的 README.md 不得被二次 bootstrap 覆盖'
    );
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(readmeEditedProj, '.dev-coach/state.json'), 'utf8')).projectType,
      'existing',
      '用户编辑 README.md 后二次 bootstrap 应判定为 existing'
    );

    const readmeLowerProj = path.join(tmpRoot, 'new-readme-lower');
    fs.mkdirSync(readmeLowerProj, { recursive: true });
    fs.writeFileSync(path.join(readmeLowerProj, 'readme.md'), '# Lower\n', 'utf8');
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', readmeLowerProj], tmpRoot);
    assert.deepEqual(
      fs.readdirSync(readmeLowerProj).filter((n) => n.toLowerCase() === 'readme.md'),
      ['readme.md'],
      '已有小写 readme.md 时不得再生成重复 README.md'
    );
    assert.equal(
      fs.readFileSync(path.join(readmeLowerProj, 'readme.md'), 'utf8').replace(/\r\n/g, '\n'),
      '# Lower\n',
      '已有小写 readme.md 内容必须保持原样'
    );

    console.log('✅ 1. 全新项目 BOOTSTRAP.md 克隆部署、/dc-init 配置与体检通过');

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

    // 2f. 界面类项目中纯数据库/数据入库变更可通过 brief.md 声明“免原型”直接跳过原型门禁，且严禁生成 prototype.html
    const dbSlug = 'db-import-refactor';
    const dbFeatDir = path.join(newProj, 'specs/active', dbSlug);
    fs.mkdirSync(dbFeatDir, { recursive: true });
    fs.writeFileSync(
      path.join(dbFeatDir, 'brief.md'),
      '# 商品数据入库与表结构改造\n\n- 状态: 待确认\n- 原型需求: 免原型\n- 免原型原因: 纯数据库表结构改造与数据入库，不涉及页面变更\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(dbFeatDir, 'architecture.md'),
      '# 数据库改造架构\n\n- 状态: 已确认\n\n## 表结构与数据流\n- 仅调整数据库表与导入脚本\n',
      'utf8'
    );
    const dbOrderErr = run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', dbSlug], newProj, true);
    assert.ok(dbOrderErr.includes('阶段顺序违规'), `brief 未确认时免原型也不得越级确认架构:\n${dbOrderErr}`);

    fs.writeFileSync(
      path.join(dbFeatDir, 'brief.md'),
      '# 商品数据入库与表结构改造\n\n- 状态: 已确认\n- 原型需求: 免原型\n- 免原型原因: 纯数据库表结构改造与数据入库，不涉及页面变更\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(dbFeatDir, 'architecture.md'),
      '# 数据库改造架构\n\n- 状态: 待确认\n\n## 表结构与数据流\n- 仅调整数据库表与导入脚本\n',
      'utf8'
    );
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', dbSlug, '--stage', 'brief'], newProj);
    const dbProtoPass = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', dbSlug, '--stage', 'prototype', '--json'], newProj)
    );
    assert.equal(dbProtoPass.ok, true);
    assert.equal(dbProtoPass.features[0].prototypeMode, 'none');
    assert.equal(dbProtoPass.features[0].prototypeSkipped, true);
    assert.equal(dbProtoPass.features[0].gates.prototype, true);
    run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', dbSlug, '--stage', 'architecture'], newProj, true);

    // 免原型变更若误生成 prototype.html 必须被拦截
    fs.writeFileSync(path.join(dbFeatDir, 'prototype.html'), '<html><body>多余原型</body></html>', 'utf8');
    const dbExtraHtmlErr = run(
      process.execPath,
      ['.dev-coach/scripts/spec-check.mjs', dbSlug, '--stage', 'prototype'],
      newProj,
      true
    );
    assert.ok(dbExtraHtmlErr.includes('prototype.html'), `免原型附带 prototype.html 应被拦截:\n${dbExtraHtmlErr}`);
    fs.rmSync(path.join(dbFeatDir, 'prototype.html'));

    fs.writeFileSync(
      path.join(dbFeatDir, 'architecture.md'),
      '# 数据库改造架构\n\n- 状态: 已确认\n\n## 表结构与数据流\n- 仅调整数据库表与导入脚本\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(dbFeatDir, 'milestone.md'),
      [
        '# 里程碑方案 M1：数据库改造与入库',
        '',
        '- 状态: 已确认',
        '- 里程碑编号: M1',
        '',
        '## 本里程碑解决的需求',
        '- 完成商品表扩展与数据入库脚本',
        '',
        '## 本里程碑开启的开发任务',
        '| 任务ID | 任务内容 | 涉及文件 | 依赖 | 波次 |',
        '| :--- | :--- | :--- | :--- | :--- |',
        '| T1 | 扩展商品表并导入初始数据 | `scripts/import-products.js` | 无 | Wave 1 |',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(path.join(dbFeatDir, 'plan.md'), '# 计划\n\n- [ ] 切片 1: 扩展表结构并入库\n', 'utf8');
    fs.writeFileSync(path.join(dbFeatDir, 'changes.md'), '# 变化\n\n## 新增\n- 商品数据入库\n', 'utf8');
    const dbApplyPass = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', dbSlug, '--stage', 'apply', '--require-approved', '--json'], newProj)
    );
    assert.equal(dbApplyPass.ok, true);
    assert.equal(dbApplyPass.features[0].prototypeMode, 'none');
    assert.equal(dbApplyPass.features[0].prototypeSkipped, true);
    assert.deepEqual(dbApplyPass.features[0].gates, {
      brief: true,
      prototype: true,
      architecture: true,
      milestone: true,
      apply: true,
    });

    // 非界面类/文字原型若误生成 prototype.html 也必须被拦截
    writeStageFiles({
      briefStatus: '已确认',
      protoStatus: '已确认',
      category: '非界面类',
      protoHtml: '<html><body>多余网页原型</body></html>',
    });
    const nonUiHtmlErr = run(
      process.execPath,
      ['.dev-coach/scripts/spec-check.mjs', 'hello-btn', '--stage', 'prototype'],
      newProj,
      true
    );
    assert.ok(nonUiHtmlErr.includes('prototype.html'), `非界面类附带 prototype.html 应被拦截:\n${nonUiHtmlErr}`);
    writeStageFiles({
      briefStatus: '已确认',
      protoStatus: '已确认',
      archStatus: '已确认',
      milestoneStatus: '已确认',
      category: '界面类',
      protoHtml: '<!doctype html><html><body><button>Hello</button></body></html>\n',
    });
    fs.rmSync(dbFeatDir, { recursive: true, force: true });
    console.log('✅ 2. 四关顺序门禁、UI/文字/免原型自适应与越级拦截校验通过');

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
    assert.ok(!fs.existsSync(path.join(existingProj, 'README.md')), '存量项目 bootstrap 不应自动新建根目录 README.md');
    const existingAgents = fs.readFileSync(path.join(existingProj, 'AGENTS.md'), 'utf8');
    assert.ok(existingAgents.includes('# Existing Rules') && existingAgents.includes('Keep me intact.'));
    assert.ok(
      !existingAgents.includes('<!-- project-rules:end -->') && !existingAgents.includes('# existing-project 项目自身规则'),
      '已有 AGENTS.md 不得被 bootstrap.mjs 覆盖写入 project-rules 模板'
    );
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

    // 7. 配套 /dc-ceshijiaofu 部署、doctor 负向校验与 qa-check.mjs 全分支门禁验证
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

    // 7b. doctor.mjs 负向校验（旧版仅 qa 模块 state.json 拦截 + 缺失 /dc-ceshijiaofu 文件检测）
    const origStateRaw = fs.readFileSync(path.join(qaProj, '.dev-coach/state.json'), 'utf8');
    const legacyQaOnlyState = { ...JSON.parse(origStateRaw), modules: ['qa'] };
    fs.writeFileSync(path.join(qaProj, '.dev-coach/state.json'), JSON.stringify(legacyQaOnlyState, null, 2), 'utf8');
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], qaProj, true);
    fs.writeFileSync(path.join(qaProj, '.dev-coach/state.json'), origStateRaw, 'utf8');
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], qaProj);

    fs.rmSync(path.join(qaProj, '.cursor/commands/dc-ceshijiaofu.md'));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], qaProj, true);
    console.log('✅ 7. 配套 /dc-ceshijiaofu 部署、doctor 负向校验与 qa-check.mjs 全分支门禁验证通过');

    // 8. GitHub / 远端一键更新机制 (/dc-gengxin + update.mjs) 全链路端到端验证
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
          (n) => n.includes('.codex/config.toml') && n.includes('--fix-codex') && n.includes('/dc-init')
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
    const noUpdFirstCmdPath = path.join(managedProj, '.cursor/commands/dc-init.md');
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
    assert.ok(!fs.existsSync(path.join(stealthProj, 'README.md')), 'stealth 模式接管不得生成根目录 README.md');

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
    fs.rmSync(path.join(managedProj, '.cursor/commands/dc-gengxin.md'));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], managedProj, true);
    const forcedRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/update.mjs', '--force', '--json'], managedProj)
    );
    assert.equal(forcedRes.ok, true);
    assert.equal(forcedRes.forced, true);
    assert.ok(fs.existsSync(path.join(managedProj, '.cursor/commands/dc-gengxin.md')));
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

    console.log('✅ 8. GitHub/远端一键更新机制 (/dc-gengxin + update.mjs) 全链路 E2E 测试通过');

    // 9. 统一 dc- 前缀 + /dc-init 可选指令风格 (pinyin / en / both) 离线切换与老项目无前缀升级清理专项测试
    const styleRoot = path.join(tmpRoot, 'command-style-e2e');
    const styleProj = path.join(styleRoot, 'proj-dual');
    fs.mkdirSync(styleProj, { recursive: true });
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', styleProj], styleRoot);

    // 9a. 默认部署为 both：/dc-init + 5 拼音 + 5 英文（Cursor 11 个命令 / 双端各 20 个技能）
    const docBoth = JSON.parse(run(process.execPath, ['.dev-coach/scripts/doctor.mjs', '--json'], styleProj));
    assert.equal(docBoth.ok, true);
    assert.equal(docBoth.commandStyle, 'both');
    assert.equal(fs.readdirSync(path.join(styleProj, '.cursor/commands')).length, 11);
    assert.equal(fs.readdirSync(path.join(styleProj, '.cursor/skills')).length, countSourceSkills(REPO_ROOT) + 5);

    // 9b. 在 /dc-init 配置中选定 en（英文短词版）：立即清理 5 个拼音命令与技能，doctor --json 通过
    const setEnRes = JSON.parse(
      run(
        process.execPath,
        [
          '.dev-coach/scripts/progress.mjs',
          'init-config',
          '--mode',
          'managed',
          '--category',
          'ui',
          '--command-style',
          'en',
          '--project-name',
          'StyleApp',
          '--project-type',
          'new',
          '--json',
        ],
        styleProj
      )
    );
    assert.equal(setEnRes.ok, true);
    assert.equal(setEnRes.commandStyle, 'en');
    assert.deepEqual(setEnRes.activeCommands.all, ['dc-init', 'dc-analyze', 'dc-takeover', 'dc-sync', 'dc-update', 'dc-qa']);
    for (const kept of ['dc-init', 'dc-analyze', 'dc-takeover', 'dc-sync', 'dc-update', 'dc-qa']) {
      assert.ok(fs.existsSync(path.join(styleProj, `.cursor/commands/${kept}.md`)), `en 模式缺少命令 ${kept}`);
      assert.ok(fs.existsSync(path.join(styleProj, `.cursor/skills/${kept}/SKILL.md`)), `en 模式缺少 Cursor 技能 ${kept}`);
      assert.ok(fs.existsSync(path.join(styleProj, `.codex/skills/${kept}/SKILL.md`)), `en 模式缺少 Codex 技能 ${kept}`);
    }
    for (const gone of ['dc-jiexufenxi', 'dc-jiexukaifa', 'dc-tongbu', 'dc-gengxin', 'dc-ceshijiaofu']) {
      assert.ok(!fs.existsSync(path.join(styleProj, `.cursor/commands/${gone}.md`)), `en 模式应清理 ${gone}.md`);
      assert.ok(!fs.existsSync(path.join(styleProj, `.cursor/skills/${gone}`)), `en 模式应清理 Cursor 技能 ${gone}`);
      assert.ok(!fs.existsSync(path.join(styleProj, `.codex/skills/${gone}`)), `en 模式应清理 Codex 技能 ${gone}`);
    }
    const docEn = JSON.parse(run(process.execPath, ['.dev-coach/scripts/doctor.mjs', '--json'], styleProj));
    assert.equal(docEn.ok, true);
    assert.equal(docEn.warnings, 0);
    assert.equal(docEn.commandStyle, 'en');

    // 9c. 离线切换为 pinyin（从磁盘 en 技能无损反向渲染出拼音技能，且校验自定义修改文件不被误删）
    fs.writeFileSync(path.join(styleProj, '.cursor/commands/dc-analyze.md'), '# 用户自定义保留文件\n', 'utf8');
    const setPinyinRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/command-style.mjs', '--set', 'pinyin', '--json'], styleProj)
    );
    assert.equal(setPinyinRes.ok, true);
    assert.equal(setPinyinRes.commandStyle, 'pinyin');
    assert.ok(setPinyinRes.preservedCustomFiles.includes('.cursor/commands/dc-analyze.md'), '用户自定义命令文件必须保留');
    assert.ok(fs.existsSync(path.join(styleProj, '.cursor/commands/dc-analyze.md')));
    for (const kept of ['dc-init', 'dc-jiexufenxi', 'dc-jiexukaifa', 'dc-tongbu', 'dc-gengxin', 'dc-ceshijiaofu']) {
      assert.ok(fs.existsSync(path.join(styleProj, `.cursor/commands/${kept}.md`)));
      const skillRaw = fs.readFileSync(path.join(styleProj, `.cursor/skills/${kept}/SKILL.md`), 'utf8');
      assert.match(skillRaw, new RegExp(`^name:\\s*${kept}\\s*$`, 'm'));
      assert.ok(fs.existsSync(path.join(styleProj, `.codex/skills/${kept}/SKILL.md`)));
    }
    for (const gone of ['dc-takeover', 'dc-sync', 'dc-update', 'dc-qa']) {
      assert.ok(!fs.existsSync(path.join(styleProj, `.cursor/commands/${gone}.md`)));
      assert.ok(!fs.existsSync(path.join(styleProj, `.cursor/skills/${gone}`)));
      assert.ok(!fs.existsSync(path.join(styleProj, `.codex/skills/${gone}`)));
    }
    const docPinyin = JSON.parse(run(process.execPath, ['.dev-coach/scripts/doctor.mjs', '--json'], styleProj));
    assert.equal(docPinyin.ok, true);
    assert.equal(docPinyin.warnings, 0);
    assert.equal(docPinyin.commandStyle, 'pinyin');

    // 9d. 离线切换回 both
    const setBothRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/command-style.mjs', '--set', 'both', '--json'], styleProj)
    );
    assert.equal(setBothRes.ok, true);
    assert.equal(fs.readdirSync(path.join(styleProj, '.cursor/commands')).length, 11);
    assert.equal(fs.readdirSync(path.join(styleProj, '.cursor/skills')).length, countSourceSkills(REPO_ROOT) + 5);
    const docBackBoth = JSON.parse(run(process.execPath, ['.dev-coach/scripts/doctor.mjs', '--json'], styleProj));
    assert.equal(docBackBoth.ok, true);
    assert.equal(docBackBoth.commandStyle, 'both');

    // 9e. 单端隔离（cursor-only / codex-only 切换指令风格不创建对端目录）
    const styleCursorOnly = path.join(styleRoot, 'proj-cursor-only');
    const styleCodexOnly = path.join(styleRoot, 'proj-codex-only');
    fs.mkdirSync(styleCursorOnly, { recursive: true });
    fs.mkdirSync(styleCodexOnly, { recursive: true });
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', styleCursorOnly, '--agents', 'cursor', '--command-style', 'en'], styleRoot);
    assert.ok(!fs.existsSync(path.join(styleCursorOnly, '.codex')));
    assert.ok(fs.existsSync(path.join(styleCursorOnly, '.cursor/commands/dc-qa.md')));
    run(process.execPath, ['.dev-coach/scripts/command-style.mjs', '--set', 'pinyin', '--json'], styleCursorOnly);
    assert.ok(!fs.existsSync(path.join(styleCursorOnly, '.codex')), 'cursor 单端切换风格不得创建 .codex');
    assert.ok(fs.existsSync(path.join(styleCursorOnly, '.cursor/commands/dc-ceshijiaofu.md')));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], styleCursorOnly);

    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', styleCodexOnly, '--agents', 'codex', '--command-style', 'pinyin'], styleRoot);
    assert.ok(!fs.existsSync(path.join(styleCodexOnly, '.cursor')));
    run(process.execPath, ['.dev-coach/scripts/command-style.mjs', '--set', 'en', '--json'], styleCodexOnly);
    assert.ok(!fs.existsSync(path.join(styleCodexOnly, '.cursor')), 'codex 单端切换风格不得创建 .cursor');
    assert.ok(fs.existsSync(path.join(styleCodexOnly, '.codex/skills/dc-qa/SKILL.md')));
    assert.ok(!fs.existsSync(path.join(styleCodexOnly, '.codex/skills/dc-ceshijiaofu')));
    run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], styleCodexOnly);

    // 9f. 老项目遗留无前缀命令升级清理：update.mjs 自动清理旧版 first/gengxin/ceshijiaofu 等并保留所选 en 风格
    const legacyProj = path.join(styleRoot, 'proj-legacy-upgrade');
    fs.mkdirSync(legacyProj, { recursive: true });
    run(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', legacyProj, '--source', bareKitUrl, '--branch', 'main', '--command-style', 'en'],
      styleRoot
    );
    run(
      process.execPath,
      ['.dev-coach/scripts/progress.mjs', 'init-config', '--command-style', 'en', '--project-name', 'LegacyUpd', '--json'],
      legacyProj
    );
    // 注入旧版无前缀遗留文件与 manifest 哈希，并将 sourceCommit 置旧以触发 update.mjs 同步
    const legacyManifestPath = path.join(legacyProj, '.dev-coach/manifest.json');
    const legacyManifest = JSON.parse(fs.readFileSync(legacyManifestPath, 'utf8'));
    const legacyDummyFiles = [
      '.cursor/commands/first.md',
      '.cursor/commands/gengxin.md',
      '.cursor/commands/ceshijiaofu.md',
      '.cursor/skills/first/SKILL.md',
      '.codex/skills/first/SKILL.md',
    ];
    for (const rel of legacyDummyFiles) {
      const full = path.join(legacyProj, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const buf = Buffer.from(`# legacy ${rel}\n`, 'utf8');
      fs.writeFileSync(full, buf);
      legacyManifest.files[rel] = crypto.createHash('sha256').update(buf).digest('hex');
    }
    fs.writeFileSync(legacyManifestPath, JSON.stringify(legacyManifest, null, 2) + '\n', 'utf8');
    const legacyStatePath = path.join(legacyProj, '.dev-coach/state.json');
    const legacyState = JSON.parse(fs.readFileSync(legacyStatePath, 'utf8'));
    legacyState.sourceCommit = '0000000000000000000000000000000000000000';
    fs.writeFileSync(legacyStatePath, JSON.stringify(legacyState, null, 2) + '\n', 'utf8');

    const legacyUpdRes = JSON.parse(run(process.execPath, ['.dev-coach/scripts/update.mjs', '--json'], legacyProj));
    assert.equal(legacyUpdRes.ok, true);
    assert.equal(legacyUpdRes.commandStyle, 'en');
    for (const rel of legacyDummyFiles) {
      assert.ok(legacyUpdRes.removed.includes(rel), `升级后应自动清理旧版遗留文件: ${rel}`);
      assert.ok(!fs.existsSync(path.join(legacyProj, rel)), `旧版遗留文件应已从磁盘移除: ${rel}`);
    }
    assert.ok(fs.existsSync(path.join(legacyProj, '.cursor/commands/dc-qa.md')));
    assert.ok(!fs.existsSync(path.join(legacyProj, '.cursor/commands/dc-ceshijiaofu.md')), '升级后应保持用户所选 en 风格');

    // 9g. /dc-init --agents 动态选端与多余端清理验证（双端 -> 仅 Codex，保留用户改过的文件，切回双端检测缺失端）
    const adapterPruneProj = path.join(tmpRoot, 'adapter-prune-e2e');
    fs.mkdirSync(adapterPruneProj, { recursive: true });
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', adapterPruneProj], tmpRoot);

    // 默认双端均有
    assert.ok(fs.existsSync(path.join(adapterPruneProj, '.cursor/rules/dev-coach.mdc')));
    assert.ok(fs.existsSync(path.join(adapterPruneProj, '.codex/skills/dc-init/SKILL.md')));

    // 9g-1: 干净双端切换到仅 codex，应彻底移除未改动的 .cursor/ 并保留 .codex/
    const pruneToCodexRes = JSON.parse(
      run(
        process.execPath,
        [
          '.dev-coach/scripts/progress.mjs',
          'init-config',
          '--agents',
          'codex',
          '--command-style',
          'pinyin',
          '--project-name',
          'CodexOnlyProj',
          '--json',
        ],
        adapterPruneProj
      )
    );
    assert.equal(pruneToCodexRes.ok, true);
    assert.deepEqual(pruneToCodexRes.adapters, ['codex']);
    assert.ok(pruneToCodexRes.adapterSync && pruneToCodexRes.adapterSync.removed.length > 0, '切换到 codex 应清理多余 .cursor 文件');
    assert.equal(pruneToCodexRes.adapterSync.needsAdapterSync, false);
    assert.ok(!fs.existsSync(path.join(adapterPruneProj, '.cursor')), '未改动的 .cursor 目录应被彻底清理');
    assert.ok(fs.existsSync(path.join(adapterPruneProj, '.codex/skills/dc-init/SKILL.md')));
    assert.ok(fs.existsSync(path.join(adapterPruneProj, '.codex/skills/dc-tongbu/SKILL.md')));
    assert.ok(!fs.existsSync(path.join(adapterPruneProj, '.codex/skills/dc-sync/SKILL.md')), 'pinyin 风格不应保留英文技能');

    const prunedState = JSON.parse(fs.readFileSync(path.join(adapterPruneProj, '.dev-coach/state.json'), 'utf8'));
    assert.deepEqual(prunedState.adapters, ['codex']);
    const codexOnlyDoctor = JSON.parse(run(process.execPath, ['.dev-coach/scripts/doctor.mjs', '--json'], adapterPruneProj));
    assert.equal(codexOnlyDoctor.ok, true);
    assert.equal(codexOnlyDoctor.failed, 0);
    assert.equal(codexOnlyDoctor.warnings, 0);
    assert.deepEqual(codexOnlyDoctor.adapters, ['codex']);

    // 9g-2: 从仅 codex 切回 cursor,codex 应精准提示缺失 cursor 端需 update.mjs apply 补齐
    const backToBothRes = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/progress.mjs', 'init-config', '--agents', 'cursor,codex', '--json'],
        adapterPruneProj
      )
    );
    assert.equal(backToBothRes.adapterSync.needsAdapterSync, true);
    assert.deepEqual(backToBothRes.adapterSync.missingAdapters, ['cursor']);

    // 9g-3: 清理端时若存在用户手动修改过的文件，必须保留而不得误删
    const customPreserveProj = path.join(tmpRoot, 'adapter-custom-preserve-e2e');
    fs.mkdirSync(customPreserveProj, { recursive: true });
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', customPreserveProj], tmpRoot);
    const customCursorRule = path.join(customPreserveProj, '.cursor/rules/dev-coach.mdc');
    fs.appendFileSync(customCursorRule, '\n<!-- user custom cursor rule -->\n', 'utf8');
    const preserveRes = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/progress.mjs', 'init-config', '--agents', 'codex', '--json'],
        customPreserveProj
      )
    );
    assert.ok(
      preserveRes.adapterSync.preservedCustomFiles.includes('.cursor/rules/dev-coach.mdc'),
      '用户改过的 .cursor/rules/dev-coach.mdc 必须保留'
    );
    assert.ok(fs.existsSync(customCursorRule), '用户改过的 .cursor/rules/dev-coach.mdc 不应被删除');

    console.log('✅ 9. 统一 dc- 前缀、/dc-init 指令风格/适配端选配与老项目无前缀升级清理专项测试通过');

    // 10. 文档同步与防漂移 (doc-sync.mjs + doctor.mjs) 全链路验证
    const docSyncProj = path.join(tmpRoot, 'doc-sync-e2e');
    fs.mkdirSync(path.join(docSyncProj, 'src'), { recursive: true });
    fs.mkdirSync(path.join(docSyncProj, 'prisma'), { recursive: true });
    fs.writeFileSync(
      path.join(docSyncProj, 'package.json'),
      JSON.stringify(
        {
          name: 'doc-sync-e2e',
          version: '1.0.0',
          scripts: {
            dev: 'node src/app.js',
            test: 'node --check src/app.js',
          },
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    fs.writeFileSync(path.join(docSyncProj, 'src/app.js'), 'export const appReady = true;\n', 'utf8');
    fs.writeFileSync(
      path.join(docSyncProj, 'README.md'),
      [
        '# Doc Sync Demo',
        '',
        '核心入口位于 `src/app.js`。',
        '旧模块位于 `src/deleted-module.js`（已下线）。',
        '旧构建命令：`npm run legacy-build` 与 `node scripts/missing-tool.mjs`。',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(docSyncProj, 'openapi.yaml'),
      'openapi: 3.0.3\ninfo:\n  title: Doc Sync Demo API\n  version: 1.0.0\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(docSyncProj, 'prisma/schema.prisma'),
      'model User {\n  id Int @id\n}\n',
      'utf8'
    );
    fs.writeFileSync(path.join(docSyncProj, '.env.example'), 'PORT=3000\nAPI_KEY=demo\n', 'utf8');

    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', docSyncProj], tmpRoot);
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
        'DocSyncApp',
        '--project-type',
        'existing',
        '--json',
      ],
      docSyncProj
    );

    // 10a. scan-legacy --json 识别 Markdown、准文档真相源、死路径与失效命令
    const scanLegacyRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/doc-sync.mjs', 'scan-legacy', '--json'], docSyncProj)
    );
    assert.equal(scanLegacyRes.ok, true);
    assert.ok(scanLegacyRes.count >= 1, 'scan-legacy 应至少识别 README.md');
    assert.ok(scanLegacyRes.totalDeadPaths >= 1, 'scan-legacy 应识别死路径');
    assert.ok(scanLegacyRes.totalStaleCommands >= 2, 'scan-legacy 应识别失效 npm 脚本与 node 入口');
    const readmeEntry = scanLegacyRes.docs.find((d) => d.relPath === 'README.md');
    assert.ok(readmeEntry, 'scan-legacy.docs 应包含 README.md');
    assert.ok(readmeEntry.deadPaths.includes('src/deleted-module.js'), 'README.md 应检出 src/deleted-module.js 死路径');
    assert.ok(
      readmeEntry.staleCommands.some((c) => c.command === 'npm run legacy-build'),
      'README.md 应检出 npm run legacy-build 失效命令'
    );
    assert.ok(
      readmeEntry.staleCommands.some((c) => c.command === 'node scripts/missing-tool.mjs'),
      'README.md 应检出 node scripts/missing-tool.mjs 失效命令'
    );
    assert.ok(
      scanLegacyRes.truthSources.some((t) => t.relPath === 'openapi.yaml' && t.kind === 'api'),
      'truthSources 应包含 openapi.yaml (api)'
    );
    assert.ok(
      scanLegacyRes.truthSources.some((t) => t.relPath === 'prisma/schema.prisma' && t.kind === 'schema'),
      'truthSources 应包含 prisma/schema.prisma (schema)'
    );
    assert.ok(
      scanLegacyRes.truthSources.some((t) => t.relPath === '.env.example' && t.kind === 'env'),
      'truthSources 应包含 .env.example (env)'
    );
    assert.ok(
      scanLegacyRes.truthSources.some((t) => t.relPath === 'package.json' && t.kind === 'manifest'),
      'truthSources 应包含 package.json (manifest)'
    );

    // 10b. 干净基线提交后 check --strict 与 doctor.mjs 均为零漂移/零告警
    fs.writeFileSync(
      path.join(docSyncProj, 'specs/project.md'),
      [
        '# 项目总览（Project Spec）',
        '',
        '- **项目名称**：DocSyncApp',
        '- **项目形态**：非界面类',
        '- **一句话目标**：文档同步与漂移检测演示项目',
        '- **锁定技术栈**：Node.js ESM',
        '- **启动 / 运行命令**：`npm run dev`',
        '- **验证 / 测试命令**：`npm test`',
        '',
        '## 核心源码',
        '- 主模块：`src/app.js`',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(docSyncProj, 'specs/current/app.md'),
      '# 应用核心模块\n\n- 入口文件：`src/app.js`\n',
      'utf8'
    );
    run('git', ['init'], docSyncProj);
    run('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], docSyncProj);
    run('git', ['add', '-A'], docSyncProj);
    run('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '-m', 'init clean baseline'], docSyncProj);

    const syncBaselineRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/doc-sync.mjs', 'check', '--strict', '--json'], docSyncProj)
    );
    assert.equal(syncBaselineRes.ok, true);
    assert.equal(syncBaselineRes.status, 'synced');
    assert.equal(syncBaselineRes.hasHardDrift, false);
    assert.deepEqual(syncBaselineRes.deadPaths, []);
    assert.deepEqual(syncBaselineRes.commandDrift, []);
    assert.equal(syncBaselineRes.gitDrift.hasDrift, false);

    const docSyncCleanDoctor = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs', '--json'], docSyncProj)
    );
    assert.equal(docSyncCleanDoctor.ok, true);
    assert.equal(docSyncCleanDoctor.warnings, 0);
    assert.equal(docSyncCleanDoctor.docSync.status, 'synced');
    assert.equal(docSyncCleanDoctor.docSync.hasHardDrift, false);

    // 10c. 仅提交业务代码改动触发 gitDrift，随后注入死路径/命令漂移验证 --strict 拦截与 doctor 告警
    fs.mkdirSync(path.join(docSyncProj, 'src/billing'), { recursive: true });
    fs.writeFileSync(path.join(docSyncProj, 'src/billing/invoice.js'), 'export const createInvoice = () => ({ id: 1 });\n', 'utf8');
    run('git', ['add', 'src/billing/invoice.js'], docSyncProj);
    run('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '-m', 'feat: add billing invoice'], docSyncProj);

    const gitDriftStrictOut = run(
      process.execPath,
      ['.dev-coach/scripts/doc-sync.mjs', 'check', '--strict', '--json'],
      docSyncProj,
      true
    );
    const gitDriftRes = JSON.parse(gitDriftStrictOut);
    assert.equal(gitDriftRes.ok, false);
    assert.equal(gitDriftRes.status, 'drift');
    assert.equal(gitDriftRes.hasHardDrift, true);
    assert.equal(gitDriftRes.gitDrift.hasDrift, true);
    assert.ok(
      gitDriftRes.gitDrift.changedCodeFiles.includes('src/billing/invoice.js'),
      'gitDrift 应捕获 src/billing/invoice.js'
    );
    assert.ok(gitDriftRes.gitDrift.staleModules.includes('src'), 'gitDrift.staleModules 应包含 src');

    const docSyncDriftDoctor = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs', '--json'], docSyncProj)
    );
    assert.equal(docSyncDriftDoctor.ok, true);
    assert.ok(docSyncDriftDoctor.warnings >= 1, '存在文档漂移时 doctor.mjs 应至少输出 1 条告警');
    assert.equal(docSyncDriftDoctor.docSync.status, 'drift');
    assert.equal(docSyncDriftDoctor.docSync.hasHardDrift, true);
    assert.ok(
      docSyncDriftDoctor.checks.some((c) => c.label.includes('doc-sync.mjs') && c.status === 'warn'),
      'doctor.mjs checks 应包含 doc-sync.mjs warn 项'
    );

    // 追加 specs 死路径与失效命令，验证硬漂移独立检出
    fs.writeFileSync(
      path.join(docSyncProj, 'specs/current/app.md'),
      '# 应用核心模块\n\n- 入口文件：`src/app.js`\n- 已删文件：`src/ghost-file.js`\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(docSyncProj, 'specs/project.md'),
      [
        '# 项目总览（Project Spec）',
        '',
        '- **项目名称**：DocSyncApp',
        '- **项目形态**：非界面类',
        '- **一句话目标**：文档同步与漂移检测演示项目',
        '- **锁定技术栈**：Node.js ESM',
        '- **启动 / 运行命令**：`npm run dev`',
        '- **验证 / 测试命令**：`npm run missing-deploy`',
        '',
      ].join('\n'),
      'utf8'
    );
    const hardDriftRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/doc-sync.mjs', 'check', '--strict', '--json'], docSyncProj, true)
    );
    assert.equal(hardDriftRes.ok, false);
    assert.equal(hardDriftRes.hasHardDrift, true);
    assert.ok(hardDriftRes.deadPaths.some((d) => d.specFile === 'specs/current/app.md' && d.path === 'src/ghost-file.js'));
    assert.ok(hardDriftRes.commandDrift.some((c) => c.specFile === 'specs/project.md' && c.command === 'npm run missing-deploy'));

    // 10d. 同步文档并提交 specs/，恢复 synced 与 doctor 零告警
    fs.writeFileSync(
      path.join(docSyncProj, 'specs/project.md'),
      [
        '# 项目总览（Project Spec）',
        '',
        '- **项目名称**：DocSyncApp',
        '- **项目形态**：非界面类',
        '- **一句话目标**：文档同步与漂移检测演示项目',
        '- **锁定技术栈**：Node.js ESM',
        '- **启动 / 运行命令**：`npm run dev`',
        '- **验证 / 测试命令**：`npm test`',
        '',
        '## 核心源码',
        '- 主模块：`src/app.js`',
        '- 计费模块：`src/billing/invoice.js`',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(docSyncProj, 'specs/current/app.md'),
      '# 应用核心模块\n\n- 入口文件：`src/app.js`\n- 计费模块：`src/billing/invoice.js`\n',
      'utf8'
    );
    run('git', ['add', 'specs/'], docSyncProj);
    run('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '-m', 'docs: sync specs with billing'], docSyncProj);

    const resyncedStrictRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/doc-sync.mjs', 'check', '--strict', '--json'], docSyncProj)
    );
    assert.equal(resyncedStrictRes.ok, true);
    assert.equal(resyncedStrictRes.status, 'synced');
    assert.equal(resyncedStrictRes.hasHardDrift, false);
    assert.deepEqual(resyncedStrictRes.deadPaths, []);
    assert.deepEqual(resyncedStrictRes.commandDrift, []);
    assert.equal(resyncedStrictRes.gitDrift.hasDrift, false);

    const resyncedDoctor = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs', '--json'], docSyncProj)
    );
    assert.equal(resyncedDoctor.ok, true);
    assert.equal(resyncedDoctor.warnings, 0);
    assert.equal(resyncedDoctor.docSync.status, 'synced');

    // 10e. 中文根目录文档/子目录、Unicode 目标建议、中文路径命令漂移与 repo-check 占位符回归验证
    const cnDocProj = path.join(tmpRoot, 'doc-sync-cn-e2e');
    fs.mkdirSync(path.join(cnDocProj, '网站说明'), { recursive: true });
    fs.mkdirSync(path.join(cnDocProj, '数据库说明'), { recursive: true });
    fs.mkdirSync(path.join(cnDocProj, '运维说明'), { recursive: true });
    fs.mkdirSync(path.join(cnDocProj, '源码'), { recursive: true });
    fs.mkdirSync(path.join(cnDocProj, 'specs/current'), { recursive: true });
    fs.writeFileSync(path.join(cnDocProj, 'package.json'), JSON.stringify({ name: 'cn-doc-e2e', version: '1.0.0' }), 'utf8');
    fs.writeFileSync(path.join(cnDocProj, '源码/入口.mjs'), 'export const ok = true;\n', 'utf8');
    fs.writeFileSync(path.join(cnDocProj, 'README.md'), '# 电商中台\n\n入口 `源码/入口.mjs`。\n', 'utf8');
    fs.writeFileSync(
      path.join(cnDocProj, '架构规划.md'),
      '# 架构规划\n\n核心 `源码/入口.mjs`。\n\n数据流：`输入/` -> 处理 -> `输出/`。\n',
      'utf8'
    );
    fs.writeFileSync(path.join(cnDocProj, '备货规则.md'), '# 备货规则\n\n规则说明。\n', 'utf8');
    const skippedMetaDoc = `${['CLAU', 'DE'].join('')}.md`;
    fs.writeFileSync(path.join(cnDocProj, skippedMetaDoc), '# Agent Rules\n', 'utf8');
    fs.writeFileSync(path.join(cnDocProj, 'LICENSE.md'), '# MIT\n', 'utf8');
    fs.writeFileSync(path.join(cnDocProj, 'CHANGELOG.md'), '# Changelog\n', 'utf8');
    fs.writeFileSync(path.join(cnDocProj, '网站说明/商品详情.md'), '# 商品详情\n\n页面说明。\n', 'utf8');
    fs.writeFileSync(path.join(cnDocProj, '数据库说明/订单表.md'), '# 订单表\n\n表字段说明。\n', 'utf8');
    fs.writeFileSync(path.join(cnDocProj, '数据库说明/init.sql'), 'CREATE TABLE orders (id INT PRIMARY KEY);\n', 'utf8');
    fs.writeFileSync(path.join(cnDocProj, '运维说明/部署.md'), '# 部署说明\n\n运维指南。\n', 'utf8');
    fs.writeFileSync(
      path.join(cnDocProj, 'specs/project.md'),
      [
        '# 项目总览（Project Spec）',
        '',
        '- **项目名称**：CnDocE2E',
        '- **项目形态**：非界面类',
        '- **一句话目标**：中文文档与路径漂移验证',
        '- **锁定技术栈**：Node.js ESM',
        '- **启动 / 运行命令**：`node 源码/不存在.mjs`',
        '- **验证 / 测试命令**：`node 源码/入口.mjs`',
        '',
        '## 目录',
        '- 存在目录：`源码/入口.mjs`',
        '- 概念标签：`输入/` 与 `输出/`（非目录路径，不应误报）',
        '- 失效目录：`不存在中文目录/`',
        '- 失效多级目录：`模块/不存在子目录/`',
        '',
      ].join('\n'),
      'utf8'
    );

    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', cnDocProj], tmpRoot);
    const cnScanRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/doc-sync.mjs', 'scan-legacy', '--json'], cnDocProj)
    );
    assert.equal(cnScanRes.count, 6, `应扫描到 6 份中文/常规文档，实际: ${cnScanRes.count}`);
    assert.equal(cnScanRes.totalDiscovered, 6);
    assert.equal(cnScanRes.omittedCount, 0);
    assert.equal(cnScanRes.truncated, false);
    for (const expectedRel of [
      'README.md',
      '架构规划.md',
      '备货规则.md',
      '网站说明/商品详情.md',
      '数据库说明/订单表.md',
      '运维说明/部署.md',
    ]) {
      assert.ok(cnScanRes.docs.some((d) => d.relPath === expectedRel), `scan-legacy 遗漏文档: ${expectedRel}`);
    }
    for (const skippedRel of [skippedMetaDoc, 'LICENSE.md', 'CHANGELOG.md']) {
      assert.ok(!cnScanRes.docs.some((d) => d.relPath === skippedRel), `scan-legacy 不应包含元文档: ${skippedRel}`);
    }
    const archScanDoc = cnScanRes.docs.find((d) => d.relPath === '架构规划.md');
    assert.ok(archScanDoc, 'scan-legacy 应包含 架构规划.md');
    assert.deepEqual(
      archScanDoc.deadPaths,
      [],
      `架构规划.md 中的中文概念标签 \`输入/\`、\`输出/\` 不应被误判为死路径，实际: ${JSON.stringify(archScanDoc.deadPaths)}`
    );
    assert.equal(archScanDoc.trustLevel, 'verified', '架构规划.md 不应因 `输入/` 被误标为 stale');
    assert.equal(
      archScanDoc.suggestedTarget,
      'specs/current/架构规划.md',
      '架构规划.md 应保留中文目标名'
    );
    assert.equal(
      cnScanRes.docs.find((d) => d.relPath === '备货规则.md')?.suggestedTarget,
      'specs/current/备货规则.md',
      '备货规则.md 应保留中文目标名'
    );
    assert.equal(
      cnScanRes.docs.find((d) => d.relPath === '网站说明/商品详情.md')?.suggestedTarget,
      'specs/current/商品详情.md',
      '网站说明/商品详情.md 应保留中文目标名'
    );
    assert.ok(
      cnScanRes.truthSources.some((t) => t.relPath === '数据库说明/init.sql' && t.kind === 'schema'),
      'truthSources 应发现 数据库说明/init.sql'
    );
    assert.ok(
      Array.isArray(cnScanRes.conflictRules) &&
        cnScanRes.conflictRules.some((r) => r.path === skippedMetaDoc && r.kind === 'legacy-rule'),
      `cnScanRes.conflictRules 应包含 ${skippedMetaDoc} (legacy-rule)`
    );
    assert.ok(
      Array.isArray(cnScanRes.docDirs) && cnScanRes.docDirs.length === 3,
      `cnScanRes.docDirs 应包含 3 个中文文档目录，实际: ${JSON.stringify(cnScanRes.docDirs)}`
    );
    assert.ok(cnScanRes.docDirs.some((d) => d.path === '网站说明' && d.fileCount === 1 && d.mdCount === 1));
    assert.ok(cnScanRes.docDirs.some((d) => d.path === '数据库说明' && d.fileCount === 2 && d.mdCount === 1));
    assert.ok(cnScanRes.docDirs.some((d) => d.path === '运维说明' && d.fileCount === 1 && d.mdCount === 1));
    assert.ok(Array.isArray(cnScanRes.runtimeArtifactDirs), 'cnScanRes 应返回 runtimeArtifactDirs 数组');

    const cnCheckRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/doc-sync.mjs', 'check', '--strict', '--json'], cnDocProj, true)
    );
    assert.equal(cnCheckRes.ok, false);
    assert.ok(
      !cnCheckRes.deadPaths.some((d) => d.path === '输入' || d.path === '输出'),
      `check 不应将短中文概念标签 输入/ 或 输出/ 误报为死路径: ${JSON.stringify(cnCheckRes.deadPaths)}`
    );
    assert.ok(
      cnCheckRes.deadPaths.some((d) => d.specFile === 'specs/project.md' && d.path === '不存在中文目录'),
      'check 应检出中文死目录引用 不存在中文目录/'
    );
    assert.ok(
      cnCheckRes.deadPaths.some((d) => d.specFile === 'specs/project.md' && d.path === '模块/不存在子目录'),
      'check 应检出多级中文死目录引用 模块/不存在子目录/'
    );
    assert.ok(
      cnCheckRes.commandDrift.some((c) => c.specFile === 'specs/project.md' && c.command === 'node 源码/不存在.mjs'),
      'check 应检出中文路径失效命令 node 源码/不存在.mjs'
    );

    // 10f. 大量存量文档 (>60 份不静默截断 + 超限显式告警) 与 pip-tools / 代码子目录 SQL 真相源回归验证
    const largeDocProj = path.join(tmpRoot, 'doc-sync-large-e2e');
    fs.mkdirSync(path.join(largeDocProj, '备货说明'), { recursive: true });
    fs.mkdirSync(path.join(largeDocProj, '数据库说明'), { recursive: true });
    fs.mkdirSync(path.join(largeDocProj, '网站说明'), { recursive: true });
    fs.mkdirSync(path.join(largeDocProj, '运维说明'), { recursive: true });
    fs.mkdirSync(path.join(largeDocProj, '网站开发/ecommerce-web'), { recursive: true });
    fs.mkdirSync(path.join(largeDocProj, 'outputs'), { recursive: true });
    fs.mkdirSync(path.join(largeDocProj, '.venv'), { recursive: true });

    fs.writeFileSync(path.join(largeDocProj, 'requirements.in'), 'fastapi\n', 'utf8');
    fs.writeFileSync(path.join(largeDocProj, 'requirements.lock'), 'fastapi==0.110.0\n', 'utf8');
    fs.writeFileSync(path.join(largeDocProj, 'requirements-dev.in'), 'pytest\n', 'utf8');
    fs.writeFileSync(path.join(largeDocProj, 'requirements-dev.lock'), 'pytest==8.0.0\n', 'utf8');
    fs.writeFileSync(
      path.join(largeDocProj, '网站开发/ecommerce-web/task_schema.sql'),
      'CREATE TABLE tasks (id INT PRIMARY KEY);\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(largeDocProj, '网站开发/ecommerce-web/daily_task_schema.sql'),
      'CREATE TABLE daily_tasks (id INT PRIMARY KEY);\n',
      'utf8'
    );
    fs.writeFileSync(path.join(largeDocProj, 'outputs/ignored.sql'), 'CREATE TABLE ignored_out (id INT);\n', 'utf8');
    fs.writeFileSync(path.join(largeDocProj, '.venv/ignored.sql'), 'CREATE TABLE ignored_venv (id INT);\n', 'utf8');
    try {
      fs.symlinkSync(path.join(largeDocProj, 'nonexistent-shared-dir'), path.join(largeDocProj, 'shared'));
    } catch {
      // 无符号链接权限时忽略
    }

    for (let i = 1; i <= 5; i += 1) {
      fs.writeFileSync(path.join(largeDocProj, `备货说明/doc-${String(i).padStart(3, '0')}.md`), `# 备货 ${i}\n`, 'utf8');
    }
    for (let i = 1; i <= 35; i += 1) {
      fs.writeFileSync(path.join(largeDocProj, `数据库说明/doc-${String(i).padStart(3, '0')}.md`), `# 数据库 ${i}\n`, 'utf8');
    }
    for (let i = 1; i <= 25; i += 1) {
      fs.writeFileSync(path.join(largeDocProj, `网站说明/doc-${String(i).padStart(3, '0')}.md`), `# 网站 ${i}\n`, 'utf8');
    }
    for (let i = 1; i <= 10; i += 1) {
      fs.writeFileSync(path.join(largeDocProj, `运维说明/doc-${String(i).padStart(3, '0')}.md`), `# 运维 ${i}\n`, 'utf8');
    }

    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', largeDocProj], tmpRoot);
    const largeScan75 = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/doc-sync.mjs', 'scan-legacy', '--json'], largeDocProj)
    );
    assert.equal(largeScan75.ok, true);
    assert.equal(largeScan75.count, 75, `>60 份存量文档不得在 60 处截断，预期 75，实际: ${largeScan75.count}`);
    assert.equal(largeScan75.totalDiscovered, 75);
    assert.equal(largeScan75.omittedCount, 0);
    assert.equal(largeScan75.truncated, false);
    assert.ok(largeScan75.docs.some((d) => d.relPath.startsWith('网站说明/')), '应完整包含 网站说明/ 文档');
    assert.ok(largeScan75.docs.some((d) => d.relPath.startsWith('运维说明/')), '应完整包含 运维说明/ 文档');

    for (const expectedManifest of [
      'requirements.in',
      'requirements.lock',
      'requirements-dev.in',
      'requirements-dev.lock',
    ]) {
      assert.ok(
        largeScan75.truthSources.some((t) => t.relPath === expectedManifest && t.kind === 'manifest'),
        `truthSources 应识别 ${expectedManifest}`
      );
    }
    for (const expectedSql of [
      '网站开发/ecommerce-web/task_schema.sql',
      '网站开发/ecommerce-web/daily_task_schema.sql',
    ]) {
      assert.ok(
        largeScan75.truthSources.some((t) => t.relPath === expectedSql && t.kind === 'schema'),
        `truthSources 应识别代码子目录 SQL: ${expectedSql}`
      );
    }
    assert.ok(
      !largeScan75.truthSources.some((t) => t.relPath.startsWith('outputs/') || t.relPath.startsWith('.venv/')),
      'truthSources 不得扫描 outputs/ 或 .venv/ 目录'
    );
    assert.ok(
      Array.isArray(largeScan75.docDirs) && largeScan75.docDirs.length === 4,
      `largeScan75.docDirs 应包含 4 个文档目录，实际: ${JSON.stringify(largeScan75.docDirs)}`
    );
    for (const dirName of ['备货说明', '数据库说明', '网站说明', '运维说明']) {
      assert.ok(largeScan75.docDirs.some((d) => d.path === dirName), `largeScan75.docDirs 缺少 ${dirName}`);
    }
    assert.ok(
      Array.isArray(largeScan75.runtimeArtifactDirs) &&
        largeScan75.runtimeArtifactDirs.includes('outputs') &&
        largeScan75.runtimeArtifactDirs.includes('.venv'),
      `largeScan75.runtimeArtifactDirs 应包含 outputs 与 .venv，实际: ${JSON.stringify(largeScan75.runtimeArtifactDirs)}`
    );

    // 追加文档至 510 份，验证达到上限时显式返回 totalDiscovered/omittedCount/truncated 并在 legacy-docs-index.md 输出告警
    for (let i = 26; i <= 460; i += 1) {
      fs.writeFileSync(path.join(largeDocProj, `网站说明/doc-${String(i).padStart(3, '0')}.md`), `# 网站 ${i}\n`, 'utf8');
    }
    const largeScan510 = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/doc-sync.mjs', 'scan-legacy', '--json'], largeDocProj)
    );
    assert.equal(largeScan510.count, 500, `超限应按上限 500 收录，实际: ${largeScan510.count}`);
    assert.equal(largeScan510.totalDiscovered, 510, `totalDiscovered 应精确统计为 510，实际: ${largeScan510.totalDiscovered}`);
    assert.equal(largeScan510.omittedCount, 10, `omittedCount 应为 10，实际: ${largeScan510.omittedCount}`);
    assert.equal(largeScan510.truncated, true, 'truncated 必须为 true');

    const overCapAnalyze = JSON.parse(
      run(process.execPath, [path.join(REPO_ROOT, 'kit/tools/continue.mjs'), 'analyze', '--source', largeDocProj, '--json'], tmpRoot)
    );
    try {
      assert.equal(overCapAnalyze.legacyDocs.totalDiscovered, 510);
      assert.equal(overCapAnalyze.legacyDocs.truncated, true);
      assert.equal(overCapAnalyze.legacyDocs.omittedCount, 10);
      run(
        process.execPath,
        [path.join(REPO_ROOT, 'kit/tools/continue.mjs'), 'takeover', '--source', largeDocProj, '--target', largeDocProj, '--skip-probe', '--json'],
        tmpRoot
      );
      const overCapIndex = fs.readFileSync(path.join(largeDocProj, 'specs/current/legacy-docs-index.md'), 'utf8');
      assert.ok(overCapIndex.includes('扫描截断提示'), 'legacy-docs-index.md 截断时必须输出显式告警');
      assert.ok(overCapIndex.includes('510') && overCapIndex.includes('500') && overCapIndex.includes('10'));
    } finally {
      if (overCapAnalyze.cacheKey) {
        fs.rmSync(path.join(os.tmpdir(), 'dev-coach-continue-cache', `${overCapAnalyze.cacheKey}.json`), {
          force: true,
        });
      }
    }

    // 验证 repo-check.mjs 对 <em-name> 等与 HTML 标签名前缀相同的占位符不会误截断
    const repoCheckProbeDir = path.join(tmpRoot, 'repo-check-probe');
    fs.mkdirSync(repoCheckProbeDir, { recursive: true });
    for (const rel of ['kit', 'qa-kit', 'scripts', 'docs', 'package.json', 'README.md', 'BOOTSTRAP.md', '.gitignore', '.gitattributes']) {
      const src = path.join(cloneSource, rel);
      if (fs.existsSync(src)) {
        fs.cpSync(src, path.join(repoCheckProbeDir, rel), { recursive: true });
      }
    }
    fs.appendFileSync(
      path.join(repoCheckProbeDir, 'README.md'),
      '\n<!-- probe -->\n- 示例占位符：`kit/commands/dc-<em-name>.md`\n',
      'utf8'
    );
    run(process.execPath, ['scripts/repo-check.mjs'], repoCheckProbeDir);

    // 10g. 结构化规则/纯文档目录/运行产物识别，且含源码目录不得误判为纯文档目录
    const scanStructProj = path.join(tmpRoot, 'doc-sync-struct-e2e');
    fs.mkdirSync(path.join(scanStructProj, '数据库'), { recursive: true });
    fs.mkdirSync(path.join(scanStructProj, '网站说明'), { recursive: true });
    fs.mkdirSync(path.join(scanStructProj, 'outputs'), { recursive: true });
    fs.mkdirSync(path.join(scanStructProj, '.runtime'), { recursive: true });
    fs.writeFileSync(path.join(scanStructProj, '数据库/migrate.py'), 'print("migrate")\n', 'utf8');
    fs.writeFileSync(path.join(scanStructProj, '数据库/README.md'), '# 数据库迁移代码说明\n', 'utf8');
    fs.writeFileSync(path.join(scanStructProj, '网站说明/guide.md'), '# 网站使用指南\n', 'utf8');
    fs.writeFileSync(path.join(scanStructProj, '网站说明/AGENTS.md'), '# Subdir Agents\n', 'utf8');
    fs.writeFileSync(path.join(scanStructProj, '.cursorrules'), 'legacy cursor rule\n', 'utf8');
    fs.writeFileSync(path.join(scanStructProj, 'outputs/out.log'), 'ok\n', 'utf8');
    fs.writeFileSync(path.join(scanStructProj, '.runtime/pid'), '1001\n', 'utf8');
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', scanStructProj], tmpRoot);
    const structScanRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/doc-sync.mjs', 'scan-legacy', '--json'], scanStructProj)
    );
    assert.equal(structScanRes.ok, true);
    assert.ok(
      structScanRes.conflictRules.some((r) => r.path === '.cursorrules' && r.kind === 'cursorrules'),
      'scan-legacy conflictRules 应检出 .cursorrules'
    );
    assert.ok(
      structScanRes.conflictRules.some((r) => r.path === '网站说明/AGENTS.md' && r.kind === 'subdir-agents'),
      'scan-legacy conflictRules 应检出 网站说明/AGENTS.md (subdir-agents)'
    );
    assert.ok(
      structScanRes.docDirs.some((d) => d.path === '网站说明' && d.mdCount === 1),
      'scan-legacy docDirs 应检出 网站说明'
    );
    assert.ok(
      !structScanRes.docDirs.some((d) => d.path === '数据库'),
      '含 .py 源码的 数据库/ 目录不得误判为纯文档目录'
    );
    assert.ok(
      !structScanRes.docs.some((d) => d.relPath === '数据库/README.md'),
      '含 .py 源码目录中的 README.md 不得被当作纯文档归档扫描'
    );
    assert.ok(
      structScanRes.runtimeArtifactDirs.includes('outputs') && structScanRes.runtimeArtifactDirs.includes('.runtime'),
      `scan-legacy runtimeArtifactDirs 应包含 outputs 与 .runtime，实际: ${JSON.stringify(structScanRes.runtimeArtifactDirs)}`
    );

    console.log('✅ 10. 文档同步与防漂移 (doc-sync.mjs + doctor.mjs) 全链路 E2E 测试通过');

    // 11. 多会话里程碑隔离 (progress.mjs / checkpoint.mjs) 与 Git Worktree (worktree.mjs) 全链路验证
    const wtParent = path.join(tmpRoot, 'multi-session-e2e');
    const wtProj = path.join(wtParent, 'main-proj');
    fs.mkdirSync(path.join(wtProj, 'src'), { recursive: true });
    fs.mkdirSync(path.join(wtProj, 'specs/active/feat-alpha'), { recursive: true });
    fs.writeFileSync(path.join(wtProj, 'src/index.js'), 'export const ready = true;\n', 'utf8');
    fs.writeFileSync(path.join(wtProj, 'specs/active/feat-alpha/brief.md'), '# Alpha\n\n- 状态: 已确认\n', 'utf8');

    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', wtProj], tmpRoot);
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
        'MultiSess',
        '--project-type',
        'new',
        '--json',
      ],
      wtProj
    );

    // 11a. progress.mjs 多里程碑文件隔离、--slug 精确更新、list-milestones 与 switch-milestone
    run(
      process.execPath,
      [
        '.dev-coach/scripts/progress.mjs',
        'init-milestone',
        '--slug',
        'feat-alpha',
        '--id',
        'M1',
        '--title',
        'Alpha',
        '--tasks-json',
        '[{"id":"T1","title":"Alpha task","wave":1}]',
        '--json',
      ],
      wtProj
    );
    run(
      process.execPath,
      [
        '.dev-coach/scripts/progress.mjs',
        'init-milestone',
        '--slug',
        'feat-beta',
        '--id',
        'M2',
        '--title',
        'Beta',
        '--tasks-json',
        '[{"id":"T1","title":"Beta task","wave":1}]',
        '--json',
      ],
      wtProj
    );
    const alphaFile = path.join(wtProj, '.dev-coach/milestones/feat-alpha.json');
    const betaFile = path.join(wtProj, '.dev-coach/milestones/feat-beta.json');
    const primaryFile = path.join(wtProj, '.dev-coach/milestone-progress.json');
    assert.ok(fs.existsSync(alphaFile), '缺少 .dev-coach/milestones/feat-alpha.json');
    assert.ok(fs.existsSync(betaFile), '缺少 .dev-coach/milestones/feat-beta.json');
    assert.equal(JSON.parse(fs.readFileSync(primaryFile, 'utf8')).slug, 'feat-beta');

    // 更新非当前主指针里程碑 feat-alpha，不得污染当前主指针 feat-beta
    run(
      process.execPath,
      ['.dev-coach/scripts/progress.mjs', 'update-task', '--slug', 'feat-alpha', '--id', 'T1', '--status', 'done', '--json'],
      wtProj
    );
    const alphaAfterDone = JSON.parse(fs.readFileSync(alphaFile, 'utf8'));
    const primaryAfterAlphaDone = JSON.parse(fs.readFileSync(primaryFile, 'utf8'));
    assert.equal(alphaAfterDone.status, 'completed');
    assert.equal(alphaAfterDone.completionPercent, 100);
    assert.equal(primaryAfterAlphaDone.slug, 'feat-beta');
    assert.equal(primaryAfterAlphaDone.status, 'planned');
    assert.equal(primaryAfterAlphaDone.completionPercent, 0);

    run(
      process.execPath,
      ['.dev-coach/scripts/progress.mjs', 'update-task', '--slug', 'feat-beta', '--id', 'T1', '--status', 'in_progress', '--json'],
      wtProj
    );
    assert.equal(JSON.parse(fs.readFileSync(betaFile, 'utf8')).status, 'in_progress');

    const listMilestonesRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/progress.mjs', 'list-milestones', '--json'], wtProj)
    );
    assert.equal(listMilestonesRes.ok, true);
    assert.equal(listMilestonesRes.currentSlug, 'feat-beta');
    assert.equal(listMilestonesRes.milestones.length, 2);

    const switchRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/progress.mjs', 'switch-milestone', '--slug', 'feat-alpha', '--json'], wtProj)
    );
    assert.equal(switchRes.ok, true);
    assert.equal(switchRes.switchedTo, 'feat-alpha');

    const statusAfterSwitch = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/progress.mjs', 'status', '--json'], wtProj)
    );
    assert.equal(statusAfterSwitch.slug, 'feat-alpha');
    assert.ok(
      statusAfterSwitch.otherInProgressMilestones.some((m) => m.slug === 'feat-beta'),
      'status --json 应提示其他进行中里程碑 feat-beta'
    );

    // 11b. checkpoint.mjs save 排除 .dev-coach/milestones/（git ls-files 为空且磁盘文件保留）
    const cpSaveRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'Init multi-session baseline', '--json'], wtProj)
    );
    assert.equal(cpSaveRes.id, 'devcoach-cp-001');
    assert.equal(cpSaveRes.tag, 'devcoach-cp-001');
    assert.equal(
      run(
        'git',
        [
          'ls-files',
          '--',
          '.dev-coach/milestones/',
          '.dev-coach/milestone-progress.json',
          '.dev-coach/config.json',
          '.dev-coach/checkpoints.json',
        ],
        wtProj
      ).trim(),
      '',
      'checkpoint.mjs save 不得把 .dev-coach/milestones/ 或运行态文件纳入 Git 追踪'
    );
    assert.ok(fs.existsSync(alphaFile) && fs.existsSync(betaFile), 'checkpoint.mjs save 后里程碑进度文件必须保留在磁盘');

    // 11c. worktree.mjs create / list / 脏工作树 remove 拒绝 / --force --delete-branch 彻底清理
    // 在新提案目录尚未提交前创建 worktree，验证 copiedActiveSpec 自动复制未提交活跃提案
    fs.mkdirSync(path.join(wtProj, 'specs/active/feat-beta'), { recursive: true });
    fs.writeFileSync(path.join(wtProj, 'specs/active/feat-beta/brief.md'), '# Beta\n\n- 状态: 已确认\n', 'utf8');
    fs.writeFileSync(path.join(wtProj, 'specs/active/feat-beta/plan.md'), '# Beta Plan\n\n- T1: Beta task\n', 'utf8');
    const wtCreateRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/worktree.mjs', 'create', '--slug', 'feat-beta', '--json'], wtProj)
    );
    assert.equal(wtCreateRes.ok, true);
    assert.equal(wtCreateRes.action, 'create');
    assert.equal(wtCreateRes.slug, 'feat-beta');
    assert.equal(wtCreateRes.branch, 'devcoach/feat-feat-beta');
    assert.equal(wtCreateRes.copiedActiveSpec, true);
    assert.ok(fs.existsSync(wtCreateRes.worktreeDir), 'worktree 目录必须创建成功');
    assert.ok(
      fs.existsSync(path.join(wtCreateRes.worktreeDir, 'specs/active/feat-beta/brief.md')),
      'worktree 应复制对应 slug 的 brief.md'
    );
    assert.ok(
      fs.existsSync(path.join(wtCreateRes.worktreeDir, 'specs/active/feat-beta/plan.md')),
      'worktree 应复制对应 slug 的 plan.md'
    );
    assert.ok(
      fs.existsSync(path.join(wtCreateRes.worktreeDir, '.dev-coach/scripts/progress.mjs')),
      'worktree 应复制 .dev-coach/scripts/progress.mjs'
    );
    const normFsPath = (p) => {
      const rp = fs.realpathSync(p);
      return process.platform === 'win32' ? rp.toLowerCase() : rp;
    };
    assert.ok(
      normFsPath(wtCreateRes.worktreeDir).startsWith(normFsPath(wtParent)),
      '新建 worktree 必须位于隔离测试父目录下'
    );

    const wtListRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/worktree.mjs', 'list', '--json'], wtProj)
    );
    assert.equal(wtListRes.ok, true);
    assert.equal(wtListRes.worktrees.length, 2);
    const betaWtEntry = wtListRes.worktrees.find((w) => w.branch === 'devcoach/feat-feat-beta');
    assert.ok(betaWtEntry, 'worktree list 应包含 devcoach/feat-feat-beta');
    assert.equal(normFsPath(betaWtEntry.dir), normFsPath(wtCreateRes.worktreeDir));

    // 在 worktree 中制造未提交改动，验证默认 remove 拒绝保护
    fs.writeFileSync(path.join(wtCreateRes.worktreeDir, 'src/dirty-wt.js'), 'export const dirty = true;\n', 'utf8');
    const wtRemoveRejectOut = run(
      process.execPath,
      ['.dev-coach/scripts/worktree.mjs', 'remove', '--slug', 'feat-beta', '--json'],
      wtProj,
      true
    );
    const wtRemoveRejectRes = JSON.parse(wtRemoveRejectOut);
    assert.equal(wtRemoveRejectRes.ok, false);
    assert.ok(wtRemoveRejectRes.error.includes('未提交改动'), '脏工作树 remove 必须被拦截并提示未提交改动');
    assert.ok(fs.existsSync(wtCreateRes.worktreeDir), '被拦截的 worktree 目录不得被删除');

    // 使用 --force --delete-branch 彻底清理
    const wtRemoveForceRes = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/worktree.mjs', 'remove', '--slug', 'feat-beta', '--force', '--delete-branch', '--json'],
        wtProj
      )
    );
    assert.equal(wtRemoveForceRes.ok, true);
    assert.equal(wtRemoveForceRes.action, 'remove');
    assert.equal(wtRemoveForceRes.deletedBranch, true);
    assert.equal(wtRemoveForceRes.forced, true);
    assert.ok(!fs.existsSync(wtCreateRes.worktreeDir), '强制移除后 worktree 目录应已删除');

    const wtListAfterRemove = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/worktree.mjs', 'list', '--json'], wtProj)
    );
    assert.equal(wtListAfterRemove.worktrees.length, 1);
    assert.equal(run('git', ['branch', '--list', 'devcoach/feat-feat-beta'], wtProj).trim(), '', 'devcoach/feat-feat-beta 分支应已删除');

    // 11d. 对抗性边界验证：--slug 校验、状态锁符号链接/联接恢复、worktree remove 后缀碰撞与文件 --dir 拦截
    for (const badSlug of ['.', '..', '-bad', 'a..b', 'foo.']) {
      const badInit = JSON.parse(
        run(
          process.execPath,
          ['.dev-coach/scripts/progress.mjs', 'init-milestone', '--slug', badSlug, '--id', 'M9', '--title', 'Bad', '--json'],
          wtProj,
          true
        )
      );
      assert.equal(badInit.ok, false, `progress init-milestone 应拒绝非法 slug: ${badSlug}`);

      const badWt = JSON.parse(
        run(
          process.execPath,
          ['.dev-coach/scripts/worktree.mjs', 'create', `--slug=${badSlug}`, '--json'],
          wtProj,
          true
        )
      );
      assert.equal(badWt.ok, false, `worktree create 应拒绝非法 slug: ${badSlug}`);

      const badSpec = JSON.parse(
        run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', badSlug, '--json'], wtProj, true)
      );
      assert.equal(badSpec.ok, false, `spec-check 应拒绝非法 slug: ${badSlug}`);
    }

    // 空白或空字符串 --slug 不得静默回退修改主里程碑
    const beforeWhitespaceAlpha = JSON.parse(fs.readFileSync(alphaFile, 'utf8'));
    const wsUpdate = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/progress.mjs', 'update-task', '--slug', '   ', '--id', 'T1', '--status', 'planned', '--json'],
        wtProj,
        true
      )
    );
    assert.equal(wsUpdate.ok, false, 'update-task --slug "   " 必须报错而非静默回退');
    const wsStatus = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/progress.mjs', 'status', '--slug', '', '--json'], wtProj, true)
    );
    assert.equal(wsStatus.ok, false, 'status --slug "" 必须报错而非静默回退');
    const wsSwitch = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/progress.mjs', 'switch-milestone', '--slug', '   ', '--json'], wtProj, true)
    );
    assert.equal(wsSwitch.ok, false, 'switch-milestone --slug "   " 必须报错');
    assert.equal(JSON.parse(fs.readFileSync(alphaFile, 'utf8')).status, beforeWhitespaceAlpha.status);

    // 悬空符号链接/目录联接状态锁自愈（T5-BUG-5）
    const lockPath = path.join(wtProj, '.dev-coach', '.state.lock');
    const danglingLockTarget = path.join(wtProj, 'nonexistent-lock-target');
    if (process.platform === 'win32') {
      fs.symlinkSync(danglingLockTarget, lockPath, 'junction');
    } else {
      fs.symlinkSync(danglingLockTarget, lockPath, 'file');
    }
    const lockRecoverRes = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/progress.mjs', 'update-task', '--slug', 'feat-alpha', '--id', 'T1', '--status', 'done', '--json'],
        wtProj
      )
    );
    assert.equal(lockRecoverRes.ok, true, '存在悬空状态锁符号链接/联接时 progress.mjs 应自愈并完成更新');

    // worktree create --dir 指向已存在普通文件应返回明确中文错误（而非 ENOTDIR）
    const existingFileTarget = path.join(wtParent, 'occupied-file.txt');
    fs.writeFileSync(existingFileTarget, 'occupied\n', 'utf8');
    const fileDirWtRes = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/worktree.mjs', 'create', '--slug', 'file-dir-case', '--dir', existingFileTarget, '--json'],
        wtProj,
        true
      )
    );
    assert.equal(fileDirWtRes.ok, false);
    assert.ok(
      fileDirWtRes.error.includes('不是目录'),
      `worktree create --dir 为文件时应报明确提示，实际: ${fileDirWtRes.error}`
    );

    // worktree remove --slug 后缀碰撞防护（proj-alpha 主目录与 proj-alpha-foo-bar 分支 custom/fb）
    const suffixParent = path.join(tmpRoot, 'wt-suffix-e2e');
    const suffixMain = path.join(suffixParent, 'proj-alpha');
    fs.mkdirSync(suffixMain, { recursive: true });
    fs.writeFileSync(path.join(suffixMain, 'index.js'), 'export const a = 1;\n', 'utf8');
    run('git', ['init'], suffixMain);
    run('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], suffixMain);
    run('git', ['add', '-A'], suffixMain);
    run('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '-m', 'init'], suffixMain);
    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', suffixMain], tmpRoot);

    const fooBarCreate = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/worktree.mjs', 'create', '--slug', 'foo-bar', '--branch', 'custom/fb', '--json'],
        suffixMain
      )
    );
    assert.equal(fooBarCreate.ok, true);
    const removeAlphaRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/worktree.mjs', 'remove', '--slug', 'alpha', '--json'], suffixMain, true)
    );
    assert.equal(removeAlphaRes.ok, false, 'remove --slug alpha 不得误命中主目录 proj-alpha');
    const removeBarRes = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/worktree.mjs', 'remove', '--slug', 'bar', '--force', '--delete-branch', '--json'],
        suffixMain,
        true
      )
    );
    assert.equal(removeBarRes.ok, false, 'remove --slug bar 不得按 endsWith 误删 proj-alpha-foo-bar');
    assert.ok(fs.existsSync(fooBarCreate.worktreeDir), 'proj-alpha-foo-bar 必须保持完好');
    assert.ok(run('git', ['branch', '--list', 'custom/fb'], suffixMain).includes('custom/fb'), 'custom/fb 分支不得被误删');

    const removeFooBarRes = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/worktree.mjs', 'remove', '--slug', 'foo-bar', '--force', '--delete-branch', '--json'],
        suffixMain
      )
    );
    assert.equal(removeFooBarRes.ok, true);

    console.log('✅ 11. 多会话里程碑隔离与 Git Worktree 并行开发全链路 E2E 测试通过');

    // 12. 旧文档安全归档 (legacy-archive.mjs) 扫描/引用拦截/移动复制/排除/还原专项测试
    const sha256OfFile = (absPath) => crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');

    // 12a. managed move 模式：代码引用保护 + 中文说明目录 + 冲突规则 + 退役目录 + 失效软链 + 检查点/exclude + 无损还原
    const archiveMoveProj = path.join(tmpRoot, 'legacy-archive-move-e2e');
    fs.mkdirSync(path.join(archiveMoveProj, 'src'), { recursive: true });
    fs.mkdirSync(path.join(archiveMoveProj, 'docs/protected-sub'), { recursive: true });
    fs.mkdirSync(path.join(archiveMoveProj, '网站说明'), { recursive: true });
    fs.mkdirSync(path.join(archiveMoveProj, '运维说明/嵌套'), { recursive: true });
    fs.mkdirSync(path.join(archiveMoveProj, '数据库说明'), { recursive: true });
    fs.mkdirSync(path.join(archiveMoveProj, 'outputs'), { recursive: true });
    fs.mkdirSync(path.join(archiveMoveProj, '.runtime'), { recursive: true });
    fs.mkdirSync(path.join(archiveMoveProj, 'legacy_used'), { recursive: true });
    fs.mkdirSync(path.join(archiveMoveProj, 'old_retired'), { recursive: true });

    fs.writeFileSync(
      path.join(archiveMoveProj, 'src/app.py'),
      [
        'API_DOC = "docs/api-guide.md"',
        'SITE_DOC = "网站说明/被引用说明.md"',
        'SUB_DOCS = "docs/protected-sub/"',
        'LEGACY_DIR = "legacy_used"',
        'def emit(out_dir): (out_dir / "README.md").write_text("sub output")',
        'print("ok")',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(archiveMoveProj, 'src/runner.service'),
      [
        '[Unit]',
        'Description=Test runner',
        'Documentation=file:///home/prod/repo/网站说明/服务引用说明.md',
        'Documentation=file://localhost/home/prod/repo/网站说明/localhost-doc.md',
        '',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(archiveMoveProj, 'src/config.json'),
      JSON.stringify(
        {
          index: '.\\INDEX.md',
          guide: '.\\网站说明\\escaped-guide.md',
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    fs.writeFileSync(path.join(archiveMoveProj, 'src/AGENTS.md'), '# Subdir Active Agents\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, '.cursorrules'), 'legacy cursor rule\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, 'README.md'), '# Legacy Project Readme\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, 'INDEX.md'), '# Referenced Root Index\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, '旧总览.md'), '# 旧总览\n\n历史介绍。\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, 'docs/api-guide.md'), '# API Guide\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, 'docs/protected-sub/sub-doc.md'), '# Protected Sub Doc\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, 'docs/unused.md'), '# Unused Doc\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, '网站说明/首页说明.md'), '# 首页说明\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, '网站说明/被引用说明.md'), '# 被引用说明\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, '网站说明/服务引用说明.md'), '# 服务引用说明\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, '网站说明/escaped-guide.md'), '# Escaped Guide\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, '网站说明/localhost-doc.md'), '# Localhost URL Doc\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, '运维说明/部署.md'), '# 部署\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, '运维说明/嵌套/旧手册.md'), '# 旧手册\n', 'utf8');
    fs.writeFileSync(
      path.join(archiveMoveProj, '运维说明/架构图.png'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );
    fs.writeFileSync(path.join(archiveMoveProj, '数据库说明/表结构.md'), '# 表结构\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, '数据库说明/init.sql'), 'CREATE TABLE t (id INT PRIMARY KEY);\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, 'outputs/report.txt'), 'runtime output\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, 'outputs/ignored.md'), '# Ignored Runtime Doc\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, '.runtime/state.pid'), '9999\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, 'legacy_used/helper.txt'), 'referenced helper\n', 'utf8');
    fs.writeFileSync(path.join(archiveMoveProj, 'old_retired/notes.txt'), 'retired notes\n', 'utf8');
    fs.symlinkSync(
      path.join(archiveMoveProj, 'nonexistent-shared-dir'),
      path.join(archiveMoveProj, 'shared'),
      process.platform === 'win32' ? 'junction' : 'file'
    );

    run('git', ['init'], archiveMoveProj);
    run('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], archiveMoveProj);
    run('git', ['add', '-A'], archiveMoveProj);
    run('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '-m', 'init legacy repo'], archiveMoveProj);

    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', archiveMoveProj], tmpRoot);

    const moveScanRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/legacy-archive.mjs', 'scan', '--json'], archiveMoveProj)
    );
    assert.equal(moveScanRes.ok, true);
    assert.equal(moveScanRes.mode, 'move');
    assert.equal(moveScanRes.recommendedMode, 'move');
    assert.ok(
      moveScanRes.conflictRules.some(
        (r) => r.path === 'src/AGENTS.md' && r.kind === 'subdir-agents' && r.activeContext === true
      ),
      'scan 应识别 src/AGENTS.md 并标记 activeContext: true'
    );
    assert.ok(
      moveScanRes.conflictRules.some((r) => r.path === '.cursorrules' && r.kind === 'cursorrules'),
      'scan 应识别 .cursorrules'
    );
    for (const protectedRel of [
      'INDEX.md',
      'docs/api-guide.md',
      'docs/protected-sub/sub-doc.md',
      '网站说明/被引用说明.md',
      '网站说明/服务引用说明.md',
      '网站说明/escaped-guide.md',
      '网站说明/localhost-doc.md',
      'legacy_used',
    ]) {
      assert.ok(
        moveScanRes.protectedByReference.some((p) => p.path === protectedRel),
        `scan 应将代码引用的 ${protectedRel} 列入 protectedByReference`
      );
    }
    assert.ok(
      !moveScanRes.protectedByReference.some((p) => p.path === 'README.md'),
      '子目录写出的 (out_dir / "README.md") 不得误将根目录 README.md 标记为代码引用保护'
    );
    assert.ok(
      moveScanRes.retiredCandidates.some((c) => c.path === 'legacy_used' && c.referencedByCode === true),
      'legacy_used 应标记 referencedByCode: true'
    );
    assert.ok(
      moveScanRes.retiredCandidates.some((c) => c.path === 'old_retired' && c.referencedByCode === false),
      'old_retired 应标记 referencedByCode: false'
    );
    assert.ok(
      moveScanRes.runtimeArtifactDirs.some((d) => d.path === 'outputs') &&
        moveScanRes.runtimeArtifactDirs.some((d) => d.path === '.runtime'),
      'scan 应识别 outputs 与 .runtime 运行产物目录'
    );
    assert.ok(
      moveScanRes.symlinks.some((s) => s.path === 'shared' && s.broken === true),
      'scan 应只读识别失效符号链接/联接 shared (broken: true)'
    );
    assert.ok(
      !moveScanRes.legacyDocs.some((d) => d.path === 'outputs/ignored.md'),
      'outputs/ignored.md 必须被运行产物目录排除'
    );

    const expectedMovePaths = [
      '.cursorrules',
      'src/AGENTS.md',
      'README.md',
      '旧总览.md',
      'docs/unused.md',
      '网站说明/首页说明.md',
      '运维说明/部署.md',
      '运维说明/嵌套/旧手册.md',
      '运维说明/架构图.png',
      '数据库说明/表结构.md',
      'old_retired/notes.txt',
    ];
    const preArchiveHashes = new Map(
      expectedMovePaths.map((rel) => [rel, sha256OfFile(path.join(archiveMoveProj, rel))])
    );

    const moveArchRes = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/legacy-archive.mjs', 'archive', '--mode', 'move', '--include-retired', 'old_retired', '--json'],
        archiveMoveProj
      )
    );
    assert.equal(moveArchRes.ok, true);
    assert.equal(moveArchRes.mode, 'move');
    assert.equal(moveArchRes.checkpointStatus, 'created');
    assert.ok(moveArchRes.checkpointTag, 'move 模式归档应返回 checkpointTag');
    run('git', ['rev-parse', '--verify', moveArchRes.checkpointTag], archiveMoveProj);
    assert.equal(moveArchRes.excludedGitIgnore, true);
    const gitExcludeRaw = fs.readFileSync(path.join(archiveMoveProj, '.git/info/exclude'), 'utf8');
    assert.ok(gitExcludeRaw.includes('.dev-coach/legacy-archive/'), '.git/info/exclude 必须包含 .dev-coach/legacy-archive/');
    assert.equal(moveArchRes.archivedCount, expectedMovePaths.length);
    assert.equal(moveArchRes.fileCount, expectedMovePaths.length);

    const moveManifest = JSON.parse(fs.readFileSync(path.join(archiveMoveProj, moveArchRes.manifestPath), 'utf8'));
    assert.equal(moveManifest.files.length, expectedMovePaths.length);
    for (const rel of expectedMovePaths) {
      assert.ok(!fs.existsSync(path.join(archiveMoveProj, rel)), `move 归档后原路径应已移走: ${rel}`);
      const mEntry = moveManifest.files.find((f) => f.originalPath === rel);
      assert.ok(mEntry, `manifest.json 缺少 ${rel}`);
      assert.equal(mEntry.sha256, preArchiveHashes.get(rel), `${rel} manifest SHA-256 必须匹配原文件`);
      assert.equal(
        sha256OfFile(path.join(archiveMoveProj, mEntry.archivePath)),
        preArchiveHashes.get(rel),
        `${rel} 归档副本 SHA-256 必须匹配`
      );
    }

    for (const removedDir of ['运维说明/嵌套', '运维说明', 'old_retired']) {
      assert.ok(!fs.existsSync(path.join(archiveMoveProj, removedDir)), `已移空的旧目录应自底向上清理: ${removedDir}`);
    }
    for (const keptPath of [
      'src/app.py',
      'src/runner.service',
      'src/config.json',
      'INDEX.md',
      'docs/api-guide.md',
      'docs/protected-sub/sub-doc.md',
      '网站说明/被引用说明.md',
      '网站说明/服务引用说明.md',
      '网站说明/escaped-guide.md',
      '网站说明/localhost-doc.md',
      '数据库说明/init.sql',
      'outputs/report.txt',
      'outputs/ignored.md',
      '.runtime/state.pid',
      'legacy_used/helper.txt',
    ]) {
      assert.ok(fs.existsSync(path.join(archiveMoveProj, keptPath)), `受保护/运行产物文件必须原位保留: ${keptPath}`);
    }
    assert.ok(fs.lstatSync(path.join(archiveMoveProj, 'shared')).isSymbolicLink(), '符号链接 shared 必须原位跳过不动');

    // checkpoint.mjs save 不得将 .dev-coach/legacy-archive/ 纳入 Git 追踪，且磁盘 manifest 保留
    run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'after legacy archive', '--json'], archiveMoveProj);
    assert.equal(
      run('git', ['-c', 'core.quotepath=false', 'ls-files', '--', '.dev-coach/legacy-archive/'], archiveMoveProj).trim(),
      '',
      'checkpoint.mjs save 不得暂存提交 .dev-coach/legacy-archive/'
    );
    assert.ok(
      fs.existsSync(path.join(archiveMoveProj, moveArchRes.manifestPath)),
      'checkpoint.mjs save 后归档 manifest.json 必须保留在磁盘'
    );

    const moveListRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/legacy-archive.mjs', 'list', '--json'], archiveMoveProj)
    );
    assert.equal(moveListRes.ok, true);
    assert.equal(moveListRes.batches.length, 1);
    assert.equal(moveListRes.batches[0].id, moveArchRes.id);
    assert.equal(moveListRes.batches[0].mode, 'move');
    assert.equal(moveListRes.batches[0].fileCount, expectedMovePaths.length);

    // 冲突检测：存在冲突目标且未加 --force 时必须中止且无部分写入
    fs.writeFileSync(path.join(archiveMoveProj, 'README.md'), '# Conflict README\n', 'utf8');
    const conflictOut = run(
      process.execPath,
      ['.dev-coach/scripts/legacy-archive.mjs', 'restore', '--id', moveArchRes.id, '--json'],
      archiveMoveProj,
      true
    );
    const conflictRes = JSON.parse(conflictOut);
    assert.equal(conflictRes.ok, false);
    assert.ok(
      conflictRes.error.includes('冲突') && conflictRes.error.includes('--force'),
      `冲突还原中止信息应包含 冲突 与 --force，实际: ${conflictRes.error}`
    );
    assert.ok(!fs.existsSync(path.join(archiveMoveProj, '旧总览.md')), '冲突中止时不得发生部分文件还原');
    assert.ok(!fs.existsSync(path.join(archiveMoveProj, 'docs/unused.md')), '冲突中止时不得发生部分文件还原');
    fs.rmSync(path.join(archiveMoveProj, 'README.md'));

    // 无冲突一键原路径无损还原
    const moveRestoreRes = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/legacy-archive.mjs', 'restore', '--id', moveArchRes.id, '--json'],
        archiveMoveProj
      )
    );
    assert.equal(moveRestoreRes.ok, true);
    assert.equal(moveRestoreRes.restoredCount, expectedMovePaths.length);
    assert.equal(moveRestoreRes.verifiedSha256, true);
    assert.equal(moveRestoreRes.cleanedBatchDir, true);
    for (const rel of expectedMovePaths) {
      const full = path.join(archiveMoveProj, rel);
      assert.ok(fs.existsSync(full), `还原后应恢复原文件: ${rel}`);
      assert.equal(sha256OfFile(full), preArchiveHashes.get(rel), `还原后 ${rel} SHA-256 必须与归档前一致`);
    }
    const moveListEmpty = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/legacy-archive.mjs', 'list', '--json'], archiveMoveProj)
    );
    assert.deepEqual(moveListEmpty.batches, [], 'move 模式还原并清理空批次目录后 list 应为空');

    // 12b. stealth copy 模式：自动识别 copy 模式、工作区零污染、restore --force 覆盖且保留快照
    const stealthCopyProj = path.join(tmpRoot, 'legacy-archive-copy-e2e');
    fs.mkdirSync(path.join(stealthCopyProj, 'src'), { recursive: true });
    fs.mkdirSync(path.join(stealthCopyProj, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(stealthCopyProj, 'src/index.js'), 'export const stealth = true;\n', 'utf8');
    fs.writeFileSync(path.join(stealthCopyProj, 'README.md'), '# Original Stealth Readme\n', 'utf8');
    fs.writeFileSync(path.join(stealthCopyProj, 'docs/guide.md'), '# Original Guide\n', 'utf8');
    fs.writeFileSync(path.join(stealthCopyProj, '.cursorrules'), 'stealth cursor rule\n', 'utf8');

    run('git', ['init'], stealthCopyProj);
    run('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], stealthCopyProj);
    run('git', ['add', '-A'], stealthCopyProj);
    run('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@local', 'commit', '-m', 'init stealth repo'], stealthCopyProj);

    const copyTrackedPaths = ['README.md', 'docs/guide.md', '.cursorrules'];
    const preCopyHashes = new Map(
      copyTrackedPaths.map((rel) => [rel, sha256OfFile(path.join(stealthCopyProj, rel))])
    );

    run(
      process.execPath,
      [
        path.join(REPO_ROOT, 'kit/tools/continue.mjs'),
        'takeover',
        '--source',
        stealthCopyProj,
        '--mode',
        'stealth',
        '--skip-probe',
        '--json',
      ],
      tmpRoot
    );
    assert.equal(
      run('git', ['-c', 'core.quotepath=false', 'status', '--porcelain'], stealthCopyProj).trim(),
      '',
      'stealth takeover 后工作区必须保持干净'
    );

    const copyScanRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/legacy-archive.mjs', 'scan', '--json'], stealthCopyProj)
    );
    assert.equal(copyScanRes.mode, 'copy');
    assert.equal(copyScanRes.recommendedMode, 'copy');

    const copyArchRes = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/legacy-archive.mjs', 'archive', '--mode', 'copy', '--json'],
        stealthCopyProj
      )
    );
    assert.equal(copyArchRes.ok, true);
    assert.equal(copyArchRes.mode, 'copy');
    assert.equal(copyArchRes.checkpointStatus, 'skipped_copy_mode');
    assert.equal(copyArchRes.excludedGitIgnore, true);
    assert.equal(copyArchRes.archivedCount, copyTrackedPaths.length);
    assert.equal(
      run('git', ['-c', 'core.quotepath=false', 'status', '--porcelain'], stealthCopyProj).trim(),
      '',
      'copy 模式归档不得污染工作区 git status'
    );
    for (const rel of copyTrackedPaths) {
      assert.equal(
        sha256OfFile(path.join(stealthCopyProj, rel)),
        preCopyHashes.get(rel),
        `copy 模式归档不得改动原文件 ${rel}`
      );
    }

    // 修改 README.md 验证无 --force 中止，--force 还原并保留 copy 快照
    fs.writeFileSync(path.join(stealthCopyProj, 'README.md'), '# Modified Locally\n', 'utf8');
    const copyConflictOut = run(
      process.execPath,
      ['.dev-coach/scripts/legacy-archive.mjs', 'restore', '--json'],
      stealthCopyProj,
      true
    );
    const copyConflictRes = JSON.parse(copyConflictOut);
    assert.equal(copyConflictRes.ok, false);
    assert.ok(copyConflictRes.error.includes('冲突'));
    assert.equal(
      fs.readFileSync(path.join(stealthCopyProj, 'README.md'), 'utf8').replace(/\r\n/g, '\n'),
      '# Modified Locally\n'
    );

    const copyForceRestoreRes = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/legacy-archive.mjs', 'restore', '--force', '--json'],
        stealthCopyProj
      )
    );
    assert.equal(copyForceRestoreRes.ok, true);
    assert.equal(copyForceRestoreRes.mode, 'copy');
    assert.equal(copyForceRestoreRes.restoredCount, copyTrackedPaths.length);
    assert.equal(copyForceRestoreRes.verifiedSha256, true);
    assert.equal(copyForceRestoreRes.cleanedBatchDir, false);
    assert.equal(
      sha256OfFile(path.join(stealthCopyProj, 'README.md')),
      preCopyHashes.get('README.md'),
      'copy 模式 --force 还原后 README.md 必须恢复原始 SHA-256'
    );
    assert.ok(
      fs.existsSync(path.join(stealthCopyProj, copyArchRes.manifestPath)),
      'copy 模式还原后应保留归档快照与 manifest.json'
    );

    // 12c. 回归断言：".\\README.md" 与 file://localhost / 小写盘符 file:///c:/... 保护根目录 README.md，而 (out_dir / "README.md") 不误保护
    const escapedReadmeProj = path.join(tmpRoot, 'legacy-archive-escaped-readme');
    fs.mkdirSync(path.join(escapedReadmeProj, 'src'), { recursive: true });
    fs.writeFileSync(path.join(escapedReadmeProj, 'README.md'), '# Root Readme\n', 'utf8');
    fs.writeFileSync(
      path.join(escapedReadmeProj, 'src/app.py'),
      'def emit(out_dir): (out_dir / "README.md").write_text("sub")\n',
      'utf8'
    );
    const scanOutDirOnly = JSON.parse(
      run(
        process.execPath,
        [path.join(REPO_ROOT, 'kit/tools/legacy-archive.mjs'), 'scan', '--target', escapedReadmeProj, '--json'],
        tmpRoot
      )
    );
    assert.ok(
      !scanOutDirOnly.protectedByReference.some((p) => p.path === 'README.md'),
      '(out_dir / "README.md") 单独出现时不得误保护根目录 README.md'
    );

    fs.writeFileSync(
      path.join(escapedReadmeProj, 'src/cfg.json'),
      JSON.stringify({ readme: '.\\README.md' }) + '\n',
      'utf8'
    );
    const scanEscapedBackslash = JSON.parse(
      run(
        process.execPath,
        [path.join(REPO_ROOT, 'kit/tools/legacy-archive.mjs'), 'scan', '--target', escapedReadmeProj, '--json'],
        tmpRoot
      )
    );
    assert.ok(
      scanEscapedBackslash.protectedByReference.some((p) => p.path === 'README.md'),
      'JSON/JS/Python 转义相对路径 ".\\\\README.md" 必须保护根目录 README.md'
    );

    fs.rmSync(path.join(escapedReadmeProj, 'src/cfg.json'));
    const resolvedEscapedRoot = fs.realpathSync(escapedReadmeProj).replace(/\\/g, '/');
    const localhostUrl = resolvedEscapedRoot.startsWith('/')
      ? `file://localhost${resolvedEscapedRoot}/README.md`
      : `file://localhost/${resolvedEscapedRoot}/README.md`;
    fs.writeFileSync(
      path.join(escapedReadmeProj, 'src/runner.service'),
      `[Unit]\nDocumentation=${localhostUrl}\n`,
      'utf8'
    );
    const scanLocalhostRoot = JSON.parse(
      run(
        process.execPath,
        [path.join(REPO_ROOT, 'kit/tools/legacy-archive.mjs'), 'scan', '--target', escapedReadmeProj, '--json'],
        tmpRoot
      )
    );
    assert.ok(
      scanLocalhostRoot.protectedByReference.some((p) => p.path === 'README.md'),
      `file://localhost URL (${localhostUrl}) 必须保护根目录 README.md`
    );

    if (process.platform === 'win32' && /^[A-Za-z]:/.test(resolvedEscapedRoot)) {
      const flippedDrive =
        resolvedEscapedRoot[0] === resolvedEscapedRoot[0].toUpperCase()
          ? resolvedEscapedRoot[0].toLowerCase()
          : resolvedEscapedRoot[0].toUpperCase();
      const flippedUrl = `file:///${flippedDrive}${resolvedEscapedRoot.slice(1)}/README.md`;
      fs.writeFileSync(
        path.join(escapedReadmeProj, 'src/runner.service'),
        `[Unit]\nDocumentation=${flippedUrl}\n`,
        'utf8'
      );
      const scanWinDriveCase = JSON.parse(
        run(
          process.execPath,
          [path.join(REPO_ROOT, 'kit/tools/legacy-archive.mjs'), 'scan', '--target', escapedReadmeProj, '--json'],
          tmpRoot
        )
      );
      assert.ok(
        scanWinDriveCase.protectedByReference.some((p) => p.path === 'README.md'),
        `Windows 盘符大小写不同的 file:/// URL (${flippedUrl}) 必须保护根目录 README.md`
      );
    }

    // 12d. 回归断言：managed 模式下显式 --mode copy 时返回推荐与降级告警，改用 --mode move 后真正移走旧文件
    const managedDowngradeProj = path.join(tmpRoot, 'legacy-archive-managed-downgrade');
    fs.mkdirSync(path.join(managedDowngradeProj, '.dev-coach'), { recursive: true });
    fs.writeFileSync(
      path.join(managedDowngradeProj, '.dev-coach/config.json'),
      JSON.stringify({ mode: 'managed' }, null, 2) + '\n',
      'utf8'
    );
    fs.writeFileSync(path.join(managedDowngradeProj, 'OLD_NOTES.md'), '# Old Notes\n', 'utf8');

    const copyDowngradeRes = JSON.parse(
      run(
        process.execPath,
        [path.join(REPO_ROOT, 'kit/tools/legacy-archive.mjs'), 'archive', '--target', managedDowngradeProj, '--mode', 'copy', '--json'],
        tmpRoot
      )
    );
    assert.equal(copyDowngradeRes.ok, true);
    assert.equal(copyDowngradeRes.mode, 'copy');
    assert.equal(copyDowngradeRes.recommendedMode, 'move');
    assert.equal(copyDowngradeRes.downgradedFromRecommended, true);
    assert.ok(
      typeof copyDowngradeRes.warning === 'string' && copyDowngradeRes.warning.includes('--mode move'),
      `managed 降级 copy 必须输出清晰告警，实际: ${JSON.stringify(copyDowngradeRes)}`
    );
    assert.ok(fs.existsSync(path.join(managedDowngradeProj, 'OLD_NOTES.md')), 'copy 模式不应移走原文件');

    const moveNormalRes = JSON.parse(
      run(
        process.execPath,
        [path.join(REPO_ROOT, 'kit/tools/legacy-archive.mjs'), 'archive', '--target', managedDowngradeProj, '--mode', 'move', '--json'],
        tmpRoot
      )
    );
    assert.equal(moveNormalRes.ok, true);
    assert.equal(moveNormalRes.mode, 'move');
    assert.equal(moveNormalRes.recommendedMode, 'move');
    assert.equal(moveNormalRes.downgradedFromRecommended, false);
    assert.equal(moveNormalRes.warning, undefined);
    assert.ok(!fs.existsSync(path.join(managedDowngradeProj, 'OLD_NOTES.md')), 'move 模式必须移走原旧文件');

    // 12e. 回归断言：--layout-style en/zh 持久化与校验 + --include-retired 支持目录与单文件（0 残留旧说明目录）及无损还原
    const layoutAndRetiredProj = path.join(tmpRoot, 'layout-and-retired-proj');
    fs.mkdirSync(path.join(layoutAndRetiredProj, '旧说明'), { recursive: true });
    fs.mkdirSync(path.join(layoutAndRetiredProj, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(layoutAndRetiredProj, 'temp_tasks/old-run'), { recursive: true });
    fs.writeFileSync(path.join(layoutAndRetiredProj, '旧说明/README.md'), '# Legacy Dir Readme\n', 'utf8');
    fs.writeFileSync(path.join(layoutAndRetiredProj, '旧说明/25-wsl.md'), '# WSL Legacy Doc\n', 'utf8');
    fs.writeFileSync(
      path.join(layoutAndRetiredProj, 'scripts/wsl-dev.json'),
      JSON.stringify({ guide: '旧说明/25-wsl.md' }, null, 2) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(layoutAndRetiredProj, 'temp_tasks/old-run/check.py'),
      'DOC = "旧说明/README.md"\nprint(DOC)\n',
      'utf8'
    );

    run(process.execPath, [path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), '--target', layoutAndRetiredProj, '--agents', 'codex'], tmpRoot);

    const zhCfgRes = JSON.parse(
      run(
        process.execPath,
        [
          '.dev-coach/scripts/progress.mjs',
          'init-config',
          '--mode',
          'managed',
          '--category',
          'non-ui',
          '--layout-style',
          'zh',
          '--agents',
          'codex',
          '--command-style',
          'pinyin',
          '--project-type',
          'existing',
          '--json',
        ],
        layoutAndRetiredProj
      )
    );
    assert.equal(zhCfgRes.ok, true);
    assert.equal(zhCfgRes.layoutStyle, 'zh');

    const enCfgRes = JSON.parse(
      run(
        process.execPath,
        ['.dev-coach/scripts/progress.mjs', 'init-config', '--layout-style', 'en', '--json'],
        layoutAndRetiredProj
      )
    );
    assert.equal(enCfgRes.ok, true);
    assert.equal(enCfgRes.layoutStyle, 'en');
    const persistedCfg = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/progress.mjs', 'get-config', '--json'], layoutAndRetiredProj)
    );
    assert.equal(persistedCfg.layoutStyle, 'en');

    const badLayoutOut = run(
      process.execPath,
      ['.dev-coach/scripts/progress.mjs', 'init-config', '--layout-style', 'jp', '--json'],
      layoutAndRetiredProj,
      true
    );
    assert.ok(badLayoutOut.includes('--layout-style'), `非法 --layout-style 应被拒绝，实际: ${badLayoutOut}`);

    const preRetiredScan = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/legacy-archive.mjs', 'scan', '--json'], layoutAndRetiredProj)
    );
    assert.ok(
      preRetiredScan.protectedByReference.some((p) => p.path === '旧说明/25-wsl.md') &&
        preRetiredScan.protectedByReference.some((p) => p.path === '旧说明/README.md'),
      '未传入 --include-retired 时，退役脚本引用的旧文档应出现在 protectedByReference'
    );

    const zeroLeftoverRes = JSON.parse(
      run(
        process.execPath,
        [
          '.dev-coach/scripts/legacy-archive.mjs',
          'archive',
          '--mode',
          'move',
          '--include-retired',
          'scripts/wsl-dev.json,temp_tasks/old-run',
          '--json',
        ],
        layoutAndRetiredProj
      )
    );
    assert.equal(zeroLeftoverRes.ok, true);
    assert.equal(zeroLeftoverRes.mode, 'move');
    assert.equal(zeroLeftoverRes.downgradedFromRecommended, false);
    assert.equal(zeroLeftoverRes.zeroLeftoverDocDirs, true);
    assert.deepEqual(zeroLeftoverRes.remainingDocDirs, []);
    assert.ok(!fs.existsSync(path.join(layoutAndRetiredProj, '旧说明')), '旧说明目录应被完全清空并删除');
    assert.ok(!fs.existsSync(path.join(layoutAndRetiredProj, 'scripts/wsl-dev.json')), '退役单文件应一并移入归档');
    assert.ok(!fs.existsSync(path.join(layoutAndRetiredProj, 'temp_tasks/old-run')), '退役目录应一并移入归档');

    const restoreRetiredRes = JSON.parse(
      run(process.execPath, ['.dev-coach/scripts/legacy-archive.mjs', 'restore', '--json'], layoutAndRetiredProj)
    );
    assert.equal(restoreRetiredRes.ok, true);
    assert.equal(restoreRetiredRes.verifiedSha256, true);
    assert.ok(fs.existsSync(path.join(layoutAndRetiredProj, '旧说明/README.md')));
    assert.ok(fs.existsSync(path.join(layoutAndRetiredProj, '旧说明/25-wsl.md')));
    assert.ok(fs.existsSync(path.join(layoutAndRetiredProj, 'scripts/wsl-dev.json')));
    assert.ok(fs.existsSync(path.join(layoutAndRetiredProj, 'temp_tasks/old-run/check.py')));

    console.log('✅ 12. 旧文档安全归档 (legacy-archive.mjs) 扫描/引用拦截/移动复制/排除/还原 E2E 测试通过');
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
