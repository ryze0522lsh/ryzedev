#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const PROJECT_ROOT = process.cwd();
const DEV_COACH_DIR = path.join(PROJECT_ROOT, '.dev-coach');
const STORE_PATH = path.join(DEV_COACH_DIR, 'checkpoints.json');
const TAG_PREFIX = 'devcoach-cp-';
const RUNTIME_EXCLUDE_FILES = [
  '.dev-coach/checkpoints.json',
  '.dev-coach/config.json',
  '.dev-coach/milestone-progress.json',
  '.dev-coach/milestones/',
  '.dev-coach/.state.lock',
  '.dev-coach/legacy-archive/',
];

function runGit(args, options = {}) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...options,
    }).trimEnd();
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    const stdout = err.stdout ? String(err.stdout).trim() : '';
    const detail = stderr || stdout || err.message;
    throw new Error(`Git 执行失败 (${args.join(' ')}): ${detail}`);
  }
}

function tryGit(args) {
  try {
    return {
      ok: true,
      out: execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
        cwd: PROJECT_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trimEnd(),
    };
  } catch (err) {
    return {
      ok: false,
      out: err.stderr ? String(err.stderr).trim() : '',
    };
  }
}

function isStealthMode() {
  for (const rel of ['continue-state.json', 'state.json']) {
    const filePath = path.join(DEV_COACH_DIR, rel);
    if (!fs.existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && (parsed.mode === 'stealth' || parsed.hostingMode === 'stealth')) {
        return true;
      }
      if (rel === 'continue-state.json' && parsed && parsed.mode) {
        return false;
      }
    } catch {
      // ignore malformed state file
    }
  }
  return false;
}

function ensureStoreExcluded() {
  const excludeRelRes = tryGit(['rev-parse', '--git-path', 'info/exclude']);
  if (excludeRelRes.ok && excludeRelRes.out) {
    const excludePath = path.isAbsolute(excludeRelRes.out)
      ? excludeRelRes.out
      : path.join(PROJECT_ROOT, excludeRelRes.out);
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    let existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    const lines = existing.split(/\r?\n/).map((line) => line.trim());
    if (!lines.includes('.dev-coach/')) {
      const toAdd = [];
      for (const rel of RUNTIME_EXCLUDE_FILES) {
        if (!lines.includes(rel)) {
          toAdd.push(rel);
          lines.push(rel);
        }
      }
      if (toAdd.length > 0) {
        const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
        existing = `${existing}${prefix}${toAdd.join('\n')}\n`;
        fs.writeFileSync(excludePath, existing, 'utf8');
      }
    }
  }
  for (const rel of RUNTIME_EXCLUDE_FILES) {
    const tracked = tryGit(['ls-files', '--error-unmatch', '--', rel]);
    if (tracked.ok) {
      tryGit(['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', rel]);
    }
  }
}

function ensureGitRepo() {
  const inside = tryGit(['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.out !== 'true') {
    runGit(['init']);
    const gitignorePath = path.join(PROJECT_ROOT, '.gitignore');
    if (!fs.existsSync(gitignorePath)) {
      fs.writeFileSync(
        gitignorePath,
        ['node_modules/', '.DS_Store', 'Thumbs.db', '.dev-coach-tmp/', 'dist/', '.next/'].join('\n') + '\n',
        'utf8'
      );
    }
  }
  ensureStoreExcluded();
}

function getCommitIdentityArgs() {
  const nameRes = tryGit(['config', 'user.name']);
  const emailRes = tryGit(['config', 'user.email']);
  const args = [];
  if (!nameRes.ok || !nameRes.out) {
    args.push('-c', 'user.name=Dev Coach');
  }
  if (!emailRes.ok || !emailRes.out) {
    args.push('-c', 'user.email=dev-coach@local');
  }
  return args;
}

function hasHeadCommit() {
  return tryGit(['rev-parse', '--verify', 'HEAD']).ok;
}

function loadStore() {
  if (!fs.existsSync(STORE_PATH)) {
    return [];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveStore(entries) {
  fs.mkdirSync(DEV_COACH_DIR, { recursive: true });
  fs.writeFileSync(STORE_PATH, JSON.stringify(entries, null, 2) + '\n', 'utf8');
}

function nextTagId(entries) {
  let maxNum = 0;
  for (const item of entries) {
    const m = /^devcoach-cp-(\d+)$/.exec(item.tag || item.id || '');
    if (m) {
      maxNum = Math.max(maxNum, Number.parseInt(m[1], 10));
    }
  }
  const existingTagsRes = tryGit(['tag', '-l', `${TAG_PREFIX}*`]);
  if (existingTagsRes.ok && existingTagsRes.out) {
    for (const line of existingTagsRes.out.split(/\r?\n/)) {
      const m = /^devcoach-cp-(\d+)$/.exec(line.trim());
      if (m) {
        maxNum = Math.max(maxNum, Number.parseInt(m[1], 10));
      }
    }
  }
  const next = String(maxNum + 1).padStart(3, '0');
  return `${TAG_PREFIX}${next}`;
}

function cmdSave(labelRaw, options = {}) {
  const label = (labelRaw || '').trim() || '阶段自动存档';
  ensureGitRepo();

  const entries = loadStore();
  const tag = nextTagId(entries);
  const now = new Date().toISOString();
  const idArgs = getCommitIdentityArgs();

  const unignoredExcludes = RUNTIME_EXCLUDE_FILES.filter((rel) => {
    const cleanRel = rel.replace(/\/+$/, '');
    return fs.existsSync(path.join(PROJECT_ROOT, cleanRel)) && !tryGit(['check-ignore', '-q', '--', rel]).ok;
  });
  if (unignoredExcludes.length > 0) {
    runGit([
      'add',
      '-A',
      '--',
      '.',
      ...unignoredExcludes.map((rel) => `:(exclude)${rel}`),
    ]);
  } else {
    runGit(['add', '-A']);
  }
  for (const rel of RUNTIME_EXCLUDE_FILES) {
    if (tryGit(['ls-files', '--error-unmatch', '--', rel]).ok) {
      tryGit(['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', rel]);
    }
  }
  const status = runGit(['status', '--porcelain']);
  const headExists = hasHeadCommit();

  if (status.length > 0 || !headExists) {
    runGit([...idArgs, 'commit', '--allow-empty', '-m', `dev-coach: ${label}`]);
  }

  const commitHash = runGit(['rev-parse', 'HEAD']);
  runGit(['tag', '-f', tag, commitHash]);

  const entry = {
    id: tag,
    tag,
    label,
    commit: commitHash,
    createdAt: now,
    type: options.type || 'checkpoint',
  };
  entries.push(entry);
  saveStore(entries);

  if (options.json) {
    console.log(JSON.stringify(entry, null, 2));
  } else {
    console.log(`✅ 已保存检查点 [${tag}]：${label}`);
  }
  return entry;
}

function getCheckpoints() {
  const entries = loadStore();
  const tagsRes = tryGit(['tag', '-l', `${TAG_PREFIX}*`]);
  if (!tagsRes.ok) {
    return [];
  }
  const tagSet = new Set();
  if (tagsRes.out) {
    for (const line of tagsRes.out.split(/\r?\n/)) {
      if (line.trim()) tagSet.add(line.trim());
    }
  }
  return entries
    .filter((item) => Boolean(item && item.tag) && tagSet.has(item.tag))
    .slice()
    .reverse();
}

function cmdList(asJson) {
  const items = getCheckpoints();
  if (asJson) {
    console.log(JSON.stringify(items, null, 2));
    return;
  }
  if (items.length === 0) {
    console.log('暂无保存的检查点。可以使用 `node .dev-coach/scripts/checkpoint.mjs save "说明"` 创建第一个存档。');
    return;
  }
  console.log(`共有 ${items.length} 个历史检查点（从新到旧）：`);
  for (const item of items) {
    const timeText = item.createdAt ? item.createdAt.replace('T', ' ').slice(0, 19) : '';
    const tagType = item.type === 'backup' ? ' [自动备份]' : item.type === 'restore' ? ' [回退记录]' : '';
    console.log(`- ${item.id} | ${timeText} | ${item.label}${tagType}`);
  }
}

function cmdRestore(targetIdRaw) {
  const targetId = (targetIdRaw || '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(targetId)) {
    throw new Error(`非法的检查点编号格式：${targetId}`);
  }
  ensureGitRepo();
  if (!hasHeadCommit()) {
    throw new Error('当前仓库还没有任何历史提交，无法回退。');
  }

  const verify = tryGit(['rev-parse', '--verify', `refs/tags/${targetId}`]);
  if (!verify.ok) {
    throw new Error(`找不到检查点 ${targetId}，请先运行 list 查看可用编号。`);
  }

  const entriesBefore = loadStore();
  const targetMeta = entriesBefore.find((e) => e.id === targetId || e.tag === targetId);
  const targetLabel = targetMeta ? targetMeta.label : targetId;

  // Auto safety backup if working tree has unsaved changes
  const dirty = runGit(['status', '--porcelain']);
  if (dirty.length > 0) {
    cmdSave(`自动备份(回退到 ${targetId} 前)`, { type: 'backup' });
  }

  // Re-read store after potential backup so timeline is never lost
  const fullTimeline = loadStore();

  // Non-destructive reset of tracked index & working tree to target tag (keeps HEAD attached to branch)
  runGit(['read-tree', '--reset', '-u', targetId]);
  ensureStoreExcluded();

  // Remove any leftover untracked non-ignored files outside .dev-coach (and stealth paths)
  const cleanArgs = ['clean', '-fd', '--exclude=.dev-coach'];
  if (isStealthMode()) {
    cleanArgs.push(
      '--exclude=.cursor',
      '--exclude=.codex',
      '--exclude=specs',
      '--exclude=qa',
      '--exclude=.dev-coach-tmp',
      '--exclude=AGENTS.md'
    );
  }
  const cleanRes = tryGit(cleanArgs);
  if (!cleanRes.ok) {
    throw new Error(`清理临时文件失败: ${cleanRes.out}`);
  }

  const restoreTag = nextTagId(fullTimeline);
  const idArgs = getCommitIdentityArgs();
  runGit([...idArgs, 'commit', '--allow-empty', '-m', `dev-coach: 回退到检查点 ${targetId} (${targetLabel})`]);
  const commitHash = runGit(['rev-parse', 'HEAD']);
  runGit(['tag', '-f', restoreTag, commitHash]);

  const restoreEntry = {
    id: restoreTag,
    tag: restoreTag,
    label: `已回退到 [${targetId}] ${targetLabel}`,
    commit: commitHash,
    createdAt: new Date().toISOString(),
    type: 'restore',
    restoredFrom: targetId,
  };
  fullTimeline.push(restoreEntry);
  saveStore(fullTimeline);

  console.log(`✅ 已安全回退到 [${targetId}]：${targetLabel}（当前分支历史完整保留，新记录为 ${restoreTag}）`);
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const rest = args.slice(1);
  let asJson = false;
  let afterDoubleDash = false;
  const positional = [];
  for (const arg of rest) {
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg === '--json') {
      asJson = true;
      continue;
    }
    positional.push(arg);
  }

  try {
    if (cmd === '--help' || cmd === '-h' || !cmd) {
      console.log('用法:');
      console.log('  node .dev-coach/scripts/checkpoint.mjs save "<白话说明>" [--json]');
      console.log('  node .dev-coach/scripts/checkpoint.mjs list [--json]');
      console.log('  node .dev-coach/scripts/checkpoint.mjs restore <检查点编号>');
      process.exit(0);
    } else if (cmd === 'save') {
      cmdSave(positional.join(' '), { json: asJson });
    } else if (cmd === 'list') {
      cmdList(asJson);
    } else if (cmd === 'restore') {
      if (!positional[0]) {
        throw new Error('请指定要回退的检查点编号，例如：restore devcoach-cp-001');
      }
      cmdRestore(positional[0]);
    } else {
      console.error(`❌ 未知子命令: ${cmd}`);
      console.log('用法:');
      console.log('  node .dev-coach/scripts/checkpoint.mjs save "<白话说明>" [--json]');
      console.log('  node .dev-coach/scripts/checkpoint.mjs list [--json]');
      console.log('  node .dev-coach/scripts/checkpoint.mjs restore <检查点编号>');
      process.exit(1);
    }
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }
}

main();
