#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runTestRunner } from './test-runner.mjs';
import {
  rmDirRobust,
  prepareCloneSource,
  verifyCommonFiles,
  httpRequest,
  stopProcess,
  startBoardServer,
  reserveConsecutivePorts,
  closeServers,
} from './tests/helpers/e2e-helpers.mjs';

const __filename = fileURLToPath(import.meta.url);

function printUsage() {
  console.log('用法: node scripts/e2e-test.mjs [--suite=all|existing|continue] [--existing-only] [--json] [--concurrency=<N>] [--help]');
  console.log('选项:');
  console.log('  --suite=all         运行全部并发端到端域测试套件 (默认)');
  console.log('  --existing-only     等价于 --suite=existing，仅运行既有 Dev+QA 回归测试域');
  console.log('  --suite=existing    仅运行既有 Dev+QA 回归测试域');
  console.log('  --suite=continue    仅运行接续开发助手 (repo-continuation) 端到端测试域');
  console.log('  --concurrency=<N>   并发测试进程数（透传至 scripts/test-runner.mjs）');
  console.log('  --json              输出机器可读 JSON 汇总');
  console.log('  --help, -h          显示帮助并退出');
}

function parseCliArgs(argv) {
  let suite = 'all';
  let json = false;
  let concurrency = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      return { help: true, suite, json, concurrency };
    } else if (arg === '--existing-only' || arg === '--suite=existing') {
      suite = 'existing';
    } else if (arg === '--suite=all') {
      suite = 'all';
    } else if (arg === '--suite=continue') {
      suite = 'continue';
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = arg.slice('--concurrency='.length);
    } else if (arg === '--concurrency') {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) {
        throw new Error('--concurrency 缺少参数值');
      }
      concurrency = val;
      i += 1;
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return { help: false, suite, json, concurrency };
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

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.help) {
    printUsage();
    process.exit(0);
  }

  const runnerArgs = [`--suite=${cli.suite}`];
  if (cli.concurrency !== null) {
    runnerArgs.push(`--concurrency=${cli.concurrency}`);
  }
  if (cli.json) {
    runnerArgs.push('--json');
  }

  const { exitCode } = await runTestRunner(runnerArgs);
  if (exitCode !== 0) {
    process.exit(exitCode);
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
  rmDirRobust,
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
