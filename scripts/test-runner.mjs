#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  REPO_ROOT,
  baseProcessEnv,
  makeTempDir,
  prepareCloneSource,
  rmDirRobust,
} from './tests/helpers/e2e-helpers.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TESTS_DIR_REL = 'scripts/tests';

export const DOMAIN_TEST_FILES = [
  'scripts/tests/smoke.test.mjs',
  'scripts/tests/bootstrap-deploy.test.mjs',
  'scripts/tests/dc-init-and-style.test.mjs',
  'scripts/tests/spec-gates-and-lanes.test.mjs',
  'scripts/tests/spec-scope-guard.test.mjs',
  'scripts/tests/checkpoint-and-secrets.test.mjs',
  'scripts/tests/progress-and-worktree.test.mjs',
  'scripts/tests/board-server.test.mjs',
  'scripts/tests/doc-sync-and-archive.test.mjs',
  'scripts/tests/qa-delivery.test.mjs',
  'scripts/tests/update-and-shared-lib.test.mjs',
  'scripts/tests/workflow-scenarios.test.mjs',
  'scripts/tests/continue-analyze-takeover.test.mjs',
  'scripts/tests/continue-stealth-shelloff.test.mjs',
  'scripts/tests/continue-scenarios-adversarial.test.mjs',
  'scripts/tests/install-and-agents-adapter.test.mjs',
  'scripts/tests/hub-and-pet.test.mjs',
  'scripts/tests/adapters-and-steward.test.mjs',
  'scripts/tests/pain-points-mvp.test.mjs',
  'scripts/tests/pain-points-p1-p2.test.mjs',
  'scripts/tests/multi-host-export-and-skills.test.mjs',
  'scripts/tests/mcp-server-and-gates.test.mjs',
  'scripts/tests/focus-guard.test.mjs',
  'scripts/tests/global-setup-and-pet.test.mjs',
];

export const SUITE_FILES = {
  fast: ['scripts/tests/smoke.test.mjs'],
  existing: [
    'scripts/tests/bootstrap-deploy.test.mjs',
    'scripts/tests/dc-init-and-style.test.mjs',
    'scripts/tests/spec-gates-and-lanes.test.mjs',
    'scripts/tests/spec-scope-guard.test.mjs',
    'scripts/tests/checkpoint-and-secrets.test.mjs',
    'scripts/tests/progress-and-worktree.test.mjs',
    'scripts/tests/board-server.test.mjs',
    'scripts/tests/doc-sync-and-archive.test.mjs',
    'scripts/tests/qa-delivery.test.mjs',
    'scripts/tests/update-and-shared-lib.test.mjs',
    'scripts/tests/install-and-agents-adapter.test.mjs',
  ],
  continue: [
    'scripts/tests/continue-analyze-takeover.test.mjs',
    'scripts/tests/continue-stealth-shelloff.test.mjs',
    'scripts/tests/continue-scenarios-adversarial.test.mjs',
    'scripts/tests/board-server.test.mjs',
  ],
  workflow: [
    'scripts/tests/bootstrap-deploy.test.mjs',
    'scripts/tests/dc-init-and-style.test.mjs',
    'scripts/tests/spec-gates-and-lanes.test.mjs',
    'scripts/tests/checkpoint-and-secrets.test.mjs',
    'scripts/tests/progress-and-worktree.test.mjs',
    'scripts/tests/board-server.test.mjs',
    'scripts/tests/update-and-shared-lib.test.mjs',
    'scripts/tests/workflow-scenarios.test.mjs',
    'scripts/tests/continue-analyze-takeover.test.mjs',
    'scripts/tests/continue-stealth-shelloff.test.mjs',
  ],
  all: [...DOMAIN_TEST_FILES],
};

function defaultConcurrency() {
  const envRaw = process.env.DEV_COACH_TEST_CONCURRENCY;
  if (envRaw && /^\d+$/.test(envRaw.trim())) {
    const parsed = Number.parseInt(envRaw.trim(), 10);
    if (parsed >= 1) return parsed;
  }
  const cpuCount = typeof os.availableParallelism === 'function'
    ? os.availableParallelism()
    : (os.cpus() || []).length || 4;
  return Math.min(10, Math.max(4, cpuCount - 2));
}

function printUsage() {
  console.log('用法: node scripts/test-runner.mjs [选项]');
  console.log('');
  console.log('选项:');
  console.log('  --suite=<all|existing|continue|workflow|fast>  选择测试集（默认 all）');
  console.log('  --concurrency=<N>                              并发测试进程数（可通过 DEV_COACH_TEST_CONCURRENCY 覆盖）');
  console.log('  --files=<file1,file2,...>                      仅运行指定的测试文件（逗号分隔）');
  console.log('  --json                                         输出机器可读 JSON 汇总');
  console.log('  --help, -h                                     显示帮助并退出');
}

function expandArgs(rawArgv) {
  const out = [];
  for (const arg of rawArgv) {
    if (arg.startsWith('--') && arg.includes('=')) {
      const idx = arg.indexOf('=');
      out.push(arg.slice(0, idx), arg.slice(idx + 1));
    } else {
      out.push(arg);
    }
  }
  return out;
}

export function parseCliArgs(rawArgv) {
  const argv = expandArgs(rawArgv);
  const opts = {
    help: false,
    suite: 'all',
    concurrency: defaultConcurrency(),
    files: [],
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--suite') {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) {
        throw new Error('--suite 缺少参数值（支持 all, existing, continue, workflow, fast）');
      }
      const norm = val.trim().toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(SUITE_FILES, norm)) {
        throw new Error(`未知测试集: ${val}（支持 all, existing, continue, workflow, fast）`);
      }
      opts.suite = norm;
      i += 1;
    } else if (arg === '--concurrency') {
      const val = argv[i + 1];
      if (!val || !/^\d+$/.test(val.trim()) || Number.parseInt(val.trim(), 10) < 1) {
        throw new Error(`无效 --concurrency 参数值: ${val || '(空)'}（须为正整数）`);
      }
      opts.concurrency = Number.parseInt(val.trim(), 10);
      i += 1;
    } else if (arg === '--files') {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) {
        throw new Error('--files 缺少文件列表参数');
      }
      opts.files = val
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      i += 1;
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }

  return opts;
}

function resolveTargetFiles(opts) {
  if (opts.files.length > 0) {
    const resolved = [];
    for (const rawFile of opts.files) {
      const norm = rawFile.replace(/\\/g, '/');
      const candidates = [
        path.isAbsolute(rawFile) ? rawFile : path.join(REPO_ROOT, norm),
        path.join(REPO_ROOT, TESTS_DIR_REL, norm),
      ];
      const found = candidates.find((p) => fs.existsSync(p));
      if (!found) {
        throw new Error(`指定的测试文件不存在: ${rawFile}`);
      }
      resolved.push(path.relative(REPO_ROOT, found).replace(/\\/g, '/'));
    }
    return {
      files: [...new Set(resolved)],
      missingDomainFiles: [],
      fallbackUsed: false,
    };
  }

  const candidateList = SUITE_FILES[opts.suite] || SUITE_FILES.all;
  const existing = [];
  const missing = [];
  for (const rel of candidateList) {
    if (fs.existsSync(path.join(REPO_ROOT, rel))) {
      existing.push(rel);
    } else {
      missing.push(rel);
    }
  }

  if (existing.length === 0 && fs.existsSync(path.join(REPO_ROOT, 'scripts/tests/smoke.test.mjs'))) {
    return {
      files: ['scripts/tests/smoke.test.mjs'],
      missingDomainFiles: missing,
      fallbackUsed: true,
    };
  }

  return {
    files: existing,
    missingDomainFiles: missing,
    fallbackUsed: false,
  };
}

function parseTapSummary(tapText, exitCode) {
  const text = String(tapText || '');
  const passMatch = /^#\s*pass\s+(\d+)\s*$/m.exec(text);
  const failMatch = /^#\s*fail\s+(\d+)\s*$/m.exec(text);
  if (passMatch || failMatch) {
    return {
      passed: passMatch ? Number.parseInt(passMatch[1], 10) : 0,
      failed: failMatch ? Number.parseInt(failMatch[1], 10) : 0,
    };
  }
  const okLines = (text.match(/^ok\s+\d+\s+-/gm) || []).length;
  const notOkLines = (text.match(/^not ok\s+\d+\s+-/gm) || []).length;
  if (okLines > 0 || notOkLines > 0) {
    return { passed: okLines, failed: notOkLines };
  }
  return {
    passed: exitCode === 0 ? 1 : 0,
    failed: exitCode === 0 ? 0 : 1,
  };
}

function runNodeTestProcess(absFiles, concurrency, cloneSource, captureTap, hubDir, engineDir) {
  return new Promise((resolve, reject) => {
    const reporter = captureTap ? 'tap' : 'spec';
    const args = [
      '--test',
      `--test-concurrency=${concurrency}`,
      `--test-reporter=${reporter}`,
      ...absFiles,
    ];
    const child = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      env: baseProcessEnv({
        DEV_COACH_E2E_CLONE_SOURCE: cloneSource,
        ...(hubDir ? { DEV_COACH_HUB_DIR: hubDir } : {}),
        ...(engineDir ? { DEV_COACH_ENGINE_DIR: engineDir } : {}),
      }),
      stdio: captureTap ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      windowsHide: true,
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    if (captureTap) {
      child.stdout.on('data', (c) => stdoutChunks.push(c));
      child.stderr.on('data', (c) => stderrChunks.push(c));
    }
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        exitCode: typeof code === 'number' ? code : 1,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });
  });
}

export async function runTestRunner(rawArgv = process.argv.slice(2)) {
  const opts = parseCliArgs(rawArgv);
  if (opts.help) {
    printUsage();
    return { exitCode: 0, summary: null };
  }

  if (!fs.existsSync(path.join(REPO_ROOT, '.git'))) {
    throw new Error(`源仓库 ${REPO_ROOT} 尚未初始化 Git (.git 不存在)`);
  }

  const { files, missingDomainFiles, fallbackUsed } = resolveTargetFiles(opts);
  if (files.length === 0) {
    throw new Error(`未找到可运行的测试文件（suite=${opts.suite}）`);
  }

  const testConcurrency = opts.concurrency;
  const startedAt = Date.now();
  let snapshotScratch = null;
  let hubScratch = null;
  let engineScratch = null;
  let cloneSource = process.env.DEV_COACH_E2E_CLONE_SOURCE;
  let hubDir = process.env.DEV_COACH_HUB_DIR && process.env.DEV_COACH_HUB_DIR.trim()
    ? process.env.DEV_COACH_HUB_DIR
    : null;
  let engineDir = process.env.DEV_COACH_ENGINE_DIR && process.env.DEV_COACH_ENGINE_DIR.trim()
    ? process.env.DEV_COACH_ENGINE_DIR
    : null;

  try {
    if (!cloneSource || !fs.existsSync(cloneSource)) {
      snapshotScratch = makeTempDir('dck-kit-snapshot-');
      cloneSource = prepareCloneSource(snapshotScratch);
      process.env.DEV_COACH_E2E_CLONE_SOURCE = cloneSource;
    }
    if (!hubDir) {
      hubScratch = makeTempDir('dck-hub-runner-');
      hubDir = hubScratch;
      process.env.DEV_COACH_HUB_DIR = hubDir;
    }
    if (!engineDir) {
      engineScratch = makeTempDir('dck-engine-runner-');
      engineDir = engineScratch;
      process.env.DEV_COACH_ENGINE_DIR = engineDir;
    }

    if (!opts.json) {
      console.log(`🧪 Dev Coach 测试执行器 (suite=${opts.suite}, files=${files.length}, concurrency=${testConcurrency})`);
      console.log(`📦 共享套件快照: ${cloneSource}`);
      if (fallbackUsed) {
        console.log('⚠️ 域测试文件尚未全部创建，当前回退执行 smoke.test.mjs');
      } else if (missingDomainFiles.length > 0) {
        console.log(`ℹ️ 跳过尚未创建的域测试文件 (${missingDomainFiles.length} 个)`);
      }
    }

    const absFiles = files.map((rel) => path.join(REPO_ROOT, rel));
    const runRes = await runNodeTestProcess(absFiles, testConcurrency, cloneSource, opts.json, hubDir, engineDir);
    const durationMs = Date.now() - startedAt;

    let passed = 0;
    let failed = 0;
    if (opts.json) {
      const counts = parseTapSummary(runRes.stdout, runRes.exitCode);
      passed = counts.passed;
      failed = counts.failed;
    } else {
      passed = runRes.exitCode === 0 ? files.length : 0;
      failed = runRes.exitCode === 0 ? 0 : 1;
    }

    const summary = {
      ok: runRes.exitCode === 0 && failed === 0,
      suite: opts.suite,
      concurrency: testConcurrency,
      durationMs,
      files,
      passed,
      failed,
    };

    if (opts.json) {
      if (!summary.ok && runRes.stderr.trim()) {
        summary.stderr = runRes.stderr.trim();
      }
      console.log(JSON.stringify(summary, null, 2));
    }

    return { exitCode: summary.ok ? 0 : 1, summary };
  } finally {
    if (snapshotScratch) {
      delete process.env.DEV_COACH_E2E_CLONE_SOURCE;
      rmDirRobust(snapshotScratch);
    }
    if (hubScratch) {
      delete process.env.DEV_COACH_HUB_DIR;
      rmDirRobust(hubScratch);
    }
    if (engineScratch) {
      delete process.env.DEV_COACH_ENGINE_DIR;
      rmDirRobust(engineScratch);
    }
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

if (isMainModule()) {
  runTestRunner()
    .then(({ exitCode }) => {
      process.exit(exitCode);
    })
    .catch((err) => {
      console.error(`❌ ${err && err.message ? err.message : String(err)}`);
      process.exit(1);
    });
}
