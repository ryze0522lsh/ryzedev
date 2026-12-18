#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTestRunner } from './test-runner.mjs';

const __filename = fileURLToPath(import.meta.url);

const WORKFLOW_TEST_METADATA = [
  { id: 'T1-F1-01', tier: 1, feature: 'F1', title: 'Deploy /dc-init command and Cursor/Codex SKILL.md with parity' },
  { id: 'T1-F1-02', tier: 1, feature: 'F1', title: '00-auto-router, agents-entry, BOOTSTRAP.md, README.md route /dc-init & $dc-init' },
  { id: 'T1-F1-03', tier: 1, feature: 'F1', title: 'doctor.mjs --help exits 0 and --json outputs structured upgrade checks' },
  { id: 'T1-F1-04', tier: 1, feature: 'F1', title: 'progress.mjs init-config creates valid .dev-coach/config.json schema' },
  { id: 'T1-F1-05', tier: 1, feature: 'F1', title: 'progress.mjs get-config --json returns persisted config accurately' },
  { id: 'T1-F2-01', tier: 1, feature: 'F2', title: 'spec-check.mjs --help exits 0 and --stage brief --json passes on approved brief' },
  { id: 'T1-F2-02', tier: 1, feature: 'F2', title: 'UI prototype with 项目类型: 界面类 and non-empty prototype.html passes --stage prototype' },
  { id: 'T1-F2-03', tier: 1, feature: 'F2', title: 'Non-UI prototype with 项目类型: 非界面类 passes --stage prototype without prototype.html' },
  { id: 'T1-F2-04', tier: 1, feature: 'F2', title: 'Multi-round prototype iteration transitions cleanly from 待确认 to 已确认' },
  { id: 'T1-F2-05', tier: 1, feature: 'F2', title: 'specs/project.md & specs-init templates reflect prototype, architecture, and milestone stages' },
  { id: 'T1-F2-06', tier: 1, feature: 'F2', title: 'brief.md 原型需求: 免原型 skips prototype gate in UI project, syncs board.mjs stage=3, and rejects spoof/conflict' },
  { id: 'T1-F3-01', tier: 1, feature: 'F3', title: 'architecture.md with 状态: 已确认 passes --stage architecture after prototype approval' },
  { id: 'T1-F3-02', tier: 1, feature: 'F3', title: 'milestone.md with required sections & 状态: 已确认 passes --stage milestone' },
  { id: 'T1-F3-03', tier: 1, feature: 'F3', title: 'Full apply stage (--stage apply & --require-approved) passes when all artifacts valid' },
  { id: 'T1-F3-04', tier: 1, feature: 'F3', title: 'milestone.md supports multi-wave dependencies and file blast-radius definitions' },
  { id: 'T1-F3-05', tier: 1, feature: 'F3', title: '04-spec-archive skill covers milestone acceptance, next-milestone, and /dc-ceshijiaofu' },
  { id: 'T1-F4-01', tier: 1, feature: 'F4', title: 'Cursor coach-manager deployed with readonly: false and Task delegation' },
  { id: 'T1-F4-02', tier: 1, feature: 'F4', title: 'Codex coach-manager deployed alongside explorer, worker, verifier' },
  { id: 'T1-F4-03', tier: 1, feature: 'F4', title: '.codex/config.toml configures max_depth=2, max_concurrent_threads_per_session=6, coach-manager' },
  { id: 'T1-F4-04', tier: 1, feature: 'F4', title: 'Both Cursor & Codex coach-manager encode waves, TDD, checkpoints, 3-round breaker, progress.mjs, fallback' },
  { id: 'T1-F4-05', tier: 1, feature: 'F4', title: '03-spec-apply & 08-subagent-dispatch route milestones to coach-manager with clean main chat' },
  { id: 'T1-F5-01', tier: 1, feature: 'F5', title: 'progress.mjs init-milestone creates valid milestone-progress.json with 0%' },
  { id: 'T1-F5-02', tier: 1, feature: 'F5', title: 'progress.mjs update-task transitions status and auto-computes completionPercent' },
  { id: 'T1-F5-03', tier: 1, feature: 'F5', title: 'progress.mjs subagent, checkpoint, alert, and status --json record & report state' },
  { id: 'T1-F5-04', tier: 1, feature: 'F5', title: 'board.mjs GET /api/status returns 6 workflow stages, gates, milestoneProgress, config' },
  { id: 'T1-F5-05', tier: 1, feature: 'F5', title: 'board.mjs GET / serves valid inline <script> with setInterval polling and pause/resume' },
  { id: 'T1-F6-01', tier: 1, feature: 'F6', title: 'bootstrap.mjs deploys full dual-platform kit cleanly into a git project' },
  { id: 'T1-F6-02', tier: 1, feature: 'F6', title: 'bootstrap.mjs --agents cursor and --agents codex isolate platform artifacts' },
  { id: 'T1-F6-03', tier: 1, feature: 'F6', title: 'update.mjs syncs updated kit files (coach-manager, /dc-init, tools) from bare remote' },
  { id: 'T1-F6-04', tier: 1, feature: 'F6', title: 'continue.mjs takeover creates and recognizes prototype, architecture, and milestone specs' },
  { id: 'T1-F6-05', tier: 1, feature: 'F6', title: 'continue.mjs clean-check and shell-off cover .dev-coach/, coach-manager, and dc-init files' },
  { id: 'T1-F8-01', tier: 1, feature: 'F8', title: 'coach-verifier enforces dual-axis independent review (Spec vs Standards) and empirical defect bar' },
  { id: 'T1-F9-01', tier: 1, feature: 'F9', title: 'verify-<app> playbook, glossary.md, adr.md, and gitHistory motives work cleanly across doc-sync, qa-check, and continue.mjs' },
  { id: 'T1-F10-01', tier: 1, feature: 'F10', title: 'env-wizard (<REDACTED> secret safety), doc-sync hotspots, and mechanical-check-first retro rules work end-to-end' },
  { id: 'T2-F1-01', tier: 2, feature: 'F1', title: 'doctor.mjs --json detects legacy .codex/config.toml lacking max_depth=2 and coach-manager' },
  { id: 'T2-F1-02', tier: 2, feature: 'F1', title: 'doctor.mjs --fix-codex non-destructively upgrades legacy .codex/config.toml preserving custom settings' },
  { id: 'T2-F1-03', tier: 2, feature: 'F1', title: 'progress.mjs init-config rejects invalid --mode, --category, --sync, and unknown flags' },
  { id: 'T2-F1-04', tier: 2, feature: 'F1', title: 'progress.mjs get-config handles uninitialized state cleanly with exists: false and initialized: false' },
  { id: 'T2-F1-05', tier: 2, feature: 'F1', title: 'doctor.mjs --json passes in stealth mode and reports stealth status' },
  { id: 'T2-F2-01', tier: 2, feature: 'F2', title: 'Unconfirmed prototype, unconfirmed brief, and invalid 项目类型 block later stages' },
  { id: 'T2-F2-02', tier: 2, feature: 'F2', title: 'UI prototype missing prototype.html fails --stage prototype' },
  { id: 'T2-F2-03', tier: 2, feature: 'F2', title: 'UI prototype with empty/whitespace prototype.html fails --stage prototype' },
  { id: 'T2-F2-04', tier: 2, feature: 'F2', title: 'Out-of-order prototype/architecture approved before predecessor fails even without --stage' },
  { id: 'T2-F2-05', tier: 2, feature: 'F2', title: 'Out-of-order milestone approved before architecture fails even without --stage' },
  { id: 'T2-F3-01', tier: 2, feature: 'F3', title: 'Unconfirmed architecture blocks milestone and apply stages' },
  { id: 'T2-F3-02', tier: 2, feature: 'F3', title: 'Unconfirmed milestone blocks milestone, apply, and --require-approved' },
  { id: 'T2-F3-03', tier: 2, feature: 'F3', title: 'milestone.md missing requirements section fails --stage milestone' },
  { id: 'T2-F3-04', tier: 2, feature: 'F3', title: 'milestone.md missing tasks section fails --stage milestone' },
  { id: 'T2-F3-05', tier: 2, feature: 'F3', title: 'plan.md without checkbox slices or missing changes.md fails --stage apply' },
  { id: 'T2-F4-01', tier: 2, feature: 'F4', title: 'max_depth = 1 in .codex/config.toml is flagged by doctor.mjs --json' },
  { id: 'T2-F4-02', tier: 2, feature: 'F4', title: 'max_concurrent_threads_per_session < 6 in .codex/config.toml is flagged by doctor.mjs --json' },
  { id: 'T2-F4-03', tier: 2, feature: 'F4', title: 'flat-fallback executionMode and fallbackReason persist accurately' },
  { id: 'T2-F4-04', tier: 2, feature: 'F4', title: 'progress.mjs alert records breaker level alerts cleanly' },
  { id: 'T2-F4-05', tier: 2, feature: 'F4', title: 'progress.mjs subagent rejects invalid role and invalid status values' },
  { id: 'T2-F5-01', tier: 2, feature: 'F5', title: '0 tasks in milestone yields completionPercent: 0 without NaN' },
  { id: 'T2-F5-02', tier: 2, feature: 'F5', title: 'All 3 tasks done yields exact completionPercent: 100' },
  { id: 'T2-F5-03', tier: 2, feature: 'F5', title: 'blocked task does not increment completionPercent and persists notes' },
  { id: 'T2-F5-04', tier: 2, feature: 'F5', title: 'checkpoint.mjs excludes runtime .dev-coach JSONs from commits and preserves .dev-coach on restore' },
  { id: 'T2-F5-05', tier: 2, feature: 'F5', title: 'board.mjs /api/status handles missing config.json & milestone-progress.json gracefully' },
  { id: 'T2-F6-01', tier: 2, feature: 'F6', title: 'stealth mode configures .git/info/exclude and keeps git status clean of kit files' },
  { id: 'T2-F6-02', tier: 2, feature: 'F6', title: 'update.mjs preserves user specs/ and .dev-coach/config.json across update' },
  { id: 'T2-F6-03', tier: 2, feature: 'F6', title: 'update.mjs handles legacy .codex/config.toml non-destructively and surfaces notice' },
  { id: 'T2-F6-04', tier: 2, feature: 'F6', title: 'continue.mjs clean-check detects leftover kit files and exits 1' },
  { id: 'T2-F6-05', tier: 2, feature: 'F6', title: 'continue.mjs shell-off --archive-dir cleanly removes kit and archives specs/.dev-coach' },
  { id: 'T3-01', tier: 3, feature: 'Pairwise', title: 'Full deployed lifecycle chain: bootstrap -> doctor -> config -> brief..apply -> progress' },
  { id: 'T3-02', tier: 3, feature: 'Pairwise', title: 'board.mjs stage progression tracks spec-check stages & progress.mjs from 1 to 6' },
  { id: 'T3-03', tier: 3, feature: 'Pairwise', title: 'Legacy .codex/config.toml + update.mjs + doctor.mjs --fix-codex + doctor.mjs --json chain' },
  { id: 'T3-04', tier: 3, feature: 'Pairwise', title: 'checkpoint.mjs interleaved with progress.mjs preserves runtime JSON across rollback' },
  { id: 'T3-05', tier: 3, feature: 'Pairwise', title: 'Cursor-only vs Codex-only deployment functional parity across doctor, spec-check, progress' },
  { id: 'T3-06', tier: 3, feature: 'Pairwise', title: 'spec-check + flat-fallback + breaker alert exposed accurately via board.mjs /api/status' },
  { id: 'T4-01', tier: 4, feature: 'Scenario', title: 'Scenario A: Brand-new UI web app (/dc-init -> UI prototype iteration -> arch -> milestone -> multi-wave -> archive)' },
  { id: 'T4-02', tier: 4, feature: 'Scenario', title: 'Scenario B: Existing backend CLI project + legacy .codex/config.toml upgrade -> non-UI -> flat-fallback' },
  { id: 'T4-03', tier: 4, feature: 'Scenario', title: 'Scenario C: Cursor-only deployment + stealth mode workflow + clean shell-off' },
  { id: 'T4-04', tier: 4, feature: 'Scenario', title: 'Scenario D: Codex-only deployment + 3-round circuit breaker + checkpoint rollback recovery' },
  { id: 'T4-05', tier: 4, feature: 'Scenario', title: 'Scenario E: continue.mjs takeover + mid-milestone update.mjs upgrade + milestone resumption' },
  { id: 'T5-01', tier: 5, feature: 'F5', title: 'Concurrent progress.mjs updates (10x update-task + subagent + checkpoint) preserve all state without lost updates' },
  { id: 'T5-02', tier: 5, feature: 'F2', title: 'spec-check.mjs & board.mjs block conflicting/fenced status, empty milestone sections, EISDIR, UI order violation, and support --port=N' },
  { id: 'T5-03', tier: 5, feature: 'F1', title: 'doctor.mjs & progress.mjs handle TOML multiline strings, non-strict ints, quoted headers, inline tables, dotted keys, and \\" # comments' },
  { id: 'T5-04', tier: 5, feature: 'F5', title: 'checkpoint.mjs excludes runtime files & .state.lock, untracks committed runtime files, preserves --json labels, and shell-off cleans exclude rules' },
  { id: 'T5-05', tier: 5, feature: 'F5', title: 'progress.mjs rejects array/corrupt config pollution, enforces wave bounds against totalWaves, and board.mjs clamps non-positive wave values' },
];

const TIER_DOMAIN_FILES = {
  1: [
    'scripts/tests/bootstrap-deploy.test.mjs',
    'scripts/tests/dc-init-and-style.test.mjs',
    'scripts/tests/spec-gates-and-lanes.test.mjs',
    'scripts/tests/progress-and-worktree.test.mjs',
    'scripts/tests/board-server.test.mjs',
    'scripts/tests/update-and-shared-lib.test.mjs',
    'scripts/tests/workflow-scenarios.test.mjs',
    'scripts/tests/continue-analyze-takeover.test.mjs',
    'scripts/tests/continue-stealth-shelloff.test.mjs',
  ],
  2: [
    'scripts/tests/dc-init-and-style.test.mjs',
    'scripts/tests/spec-gates-and-lanes.test.mjs',
    'scripts/tests/checkpoint-and-secrets.test.mjs',
    'scripts/tests/progress-and-worktree.test.mjs',
    'scripts/tests/board-server.test.mjs',
    'scripts/tests/update-and-shared-lib.test.mjs',
    'scripts/tests/continue-stealth-shelloff.test.mjs',
  ],
  3: [
    'scripts/tests/workflow-scenarios.test.mjs',
    'scripts/tests/board-server.test.mjs',
    'scripts/tests/update-and-shared-lib.test.mjs',
  ],
  4: ['scripts/tests/workflow-scenarios.test.mjs'],
  5: [
    'scripts/tests/progress-and-worktree.test.mjs',
    'scripts/tests/spec-gates-and-lanes.test.mjs',
    'scripts/tests/board-server.test.mjs',
    'scripts/tests/dc-init-and-style.test.mjs',
    'scripts/tests/checkpoint-and-secrets.test.mjs',
  ],
};

function printHelp() {
  console.log('用法: node scripts/e2e-workflow-suite.mjs [--tier <1|2|3|4|5|all>] [--list] [--json] [--concurrency=<N>] [--help]');
  console.log('');
  console.log('选项:');
  console.log('  --tier <1|2|3|4|5|all>  仅运行指定层级（默认 all）');
  console.log('  --list                  列出全部 80 个测试用例（不创建临时目录，不执行）');
  console.log('  --json                  输出机器可读 JSON 结果');
  console.log('  --concurrency=<N>       并发测试进程数（透传至 scripts/test-runner.mjs）');
  console.log('  --help, -h              显示帮助并退出');
}

function parseCliArgs(argv) {
  const opts = {
    help: false,
    list: false,
    json: false,
    tier: 'all',
    concurrency: null,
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

export async function runSuite(rawArgs = process.argv.slice(2)) {
  const opts = parseCliArgs(rawArgs);
  if (opts.help) {
    printHelp();
    return 0;
  }

  const selected =
    opts.tier === 'all'
      ? WORKFLOW_TEST_METADATA
      : WORKFLOW_TEST_METADATA.filter((t) => String(t.tier) === opts.tier);

  if (opts.list) {
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, tier: opts.tier, total: selected.length, tests: selected }, null, 2));
    } else {
      console.log(`Total tests: ${selected.length} (tier: ${opts.tier})`);
      for (const t of selected) {
        console.log(`[Tier ${t.tier}] ${t.id} (${t.feature}) — ${t.title}`);
      }
    }
    return 0;
  }

  const runnerArgs =
    opts.tier === 'all'
      ? ['--suite=workflow']
      : [`--files=${TIER_DOMAIN_FILES[opts.tier].join(',')}`];
  if (opts.concurrency !== null) {
    runnerArgs.push(`--concurrency=${opts.concurrency}`);
  }
  if (opts.json) {
    runnerArgs.push('--json');
  }

  const { exitCode } = await runTestRunner(runnerArgs);
  return exitCode;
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
