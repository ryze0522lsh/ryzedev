#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTestRunner } from './test-runner.mjs';
import { assertStealthKitCleanInGitStatus } from './tests/helpers/e2e-helpers.mjs';

const __filename = fileURLToPath(import.meta.url);

const CONTINUE_FILES = [
  'scripts/tests/continue-analyze-takeover.test.mjs',
  'scripts/tests/continue-stealth-shelloff.test.mjs',
  'scripts/tests/continue-scenarios-adversarial.test.mjs',
  'scripts/tests/board-server.test.mjs',
];

const TIER_FILE_MAP = {
  all: CONTINUE_FILES,
  1: [
    'scripts/tests/continue-analyze-takeover.test.mjs',
    'scripts/tests/continue-stealth-shelloff.test.mjs',
    'scripts/tests/board-server.test.mjs',
  ],
  2: [
    'scripts/tests/continue-analyze-takeover.test.mjs',
    'scripts/tests/continue-stealth-shelloff.test.mjs',
  ],
  3: [
    'scripts/tests/continue-scenarios-adversarial.test.mjs',
    'scripts/tests/board-server.test.mjs',
  ],
  4: ['scripts/tests/continue-scenarios-adversarial.test.mjs'],
  5: ['scripts/tests/continue-scenarios-adversarial.test.mjs'],
};

function printUsage() {
  console.log('用法: node scripts/e2e-continue.mjs [--tier <1|2|3|4|5|all>] [--concurrency=<N>] [--json] [--help]');
  console.log('选项:');
  console.log('  --tier <1|2|3|4|5|all>  仅运行指定层级的接续开发域测试（默认 all）');
  console.log('  --concurrency=<N>       并发测试进程数（透传至 scripts/test-runner.mjs）');
  console.log('  --json                  输出机器可读 JSON 汇总');
  console.log('  --help, -h              显示帮助并退出');
}

function parseCliArgs(argv) {
  const opts = {
    help: false,
    json: false,
    tier: 'all',
    concurrency: null,
  };
  const validTiers = new Set(['1', '2', '3', '4', '5', 'all']);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--tier') {
      const val = argv[i + 1];
      if (!val || !validTiers.has(val)) {
        throw new Error(`无效 --tier 参数值: ${val || '(空)'}（支持 1, 2, 3, 4, 5, all）`);
      }
      opts.tier = val;
      i += 1;
    } else if (arg.startsWith('--tier=')) {
      const val = arg.slice('--tier='.length);
      if (!validTiers.has(val)) {
        throw new Error(`无效 --tier 参数值: ${val || '(空)'}（支持 1, 2, 3, 4, 5, all）`);
      }
      opts.tier = val;
    } else if (arg === '--concurrency') {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) {
        throw new Error('--concurrency 缺少参数值');
      }
      opts.concurrency = val;
      i += 1;
    } else if (arg.startsWith('--concurrency=')) {
      opts.concurrency = arg.slice('--concurrency='.length);
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return opts;
}

async function delegateRunner(args, ctx) {
  const prevCloneSource = process.env.DEV_COACH_E2E_CLONE_SOURCE;
  const hasCtxCloneSource = Boolean(ctx && typeof ctx.cloneSource === 'string' && ctx.cloneSource);
  if (hasCtxCloneSource) {
    process.env.DEV_COACH_E2E_CLONE_SOURCE = ctx.cloneSource;
  }
  try {
    const { exitCode, summary } = await runTestRunner(args);
    if (exitCode !== 0) {
      throw new Error(`接续开发端到端测试失败（exitCode=${exitCode}）`);
    }
    return summary;
  } finally {
    if (hasCtxCloneSource) {
      if (prevCloneSource === undefined) {
        delete process.env.DEV_COACH_E2E_CLONE_SOURCE;
      } else {
        process.env.DEV_COACH_E2E_CLONE_SOURCE = prevCloneSource;
      }
    }
  }
}

export { assertStealthKitCleanInGitStatus };

export async function runTier1FeatureCoverage(ctx) {
  return delegateRunner([`--files=${TIER_FILE_MAP[1].join(',')}`], ctx);
}

export async function runTier2BoundaryCases(ctx) {
  return delegateRunner([`--files=${TIER_FILE_MAP[2].join(',')}`], ctx);
}

export async function runTier3CrossFeatureCombinations(ctx) {
  return delegateRunner([`--files=${TIER_FILE_MAP[3].join(',')}`], ctx);
}

export async function runTier4RealWorldScenarios(ctx) {
  return delegateRunner([`--files=${TIER_FILE_MAP[4].join(',')}`], ctx);
}

export async function runTier5AdversarialHardening(ctx) {
  return delegateRunner([`--files=${TIER_FILE_MAP[5].join(',')}`], ctx);
}

export async function runContinuationE2E(ctx) {
  return delegateRunner(['--suite=continue'], ctx);
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    process.exit(0);
  }
  const runnerArgs =
    opts.tier === 'all'
      ? ['--suite=continue']
      : [`--files=${TIER_FILE_MAP[opts.tier].join(',')}`];
  if (opts.concurrency !== null) {
    runnerArgs.push(`--concurrency=${opts.concurrency}`);
  }
  if (opts.json) {
    runnerArgs.push('--json');
  }
  const { exitCode } = await runTestRunner(runnerArgs);
  process.exit(exitCode);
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
  main().catch((err) => {
    console.error(`❌ ${err && err.message ? err.message : String(err)}`);
    process.exit(1);
  });
}
