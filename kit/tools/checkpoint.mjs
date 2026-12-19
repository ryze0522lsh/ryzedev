#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { RUNTIME_EXCLUDE_FILES } from './lib/constants.mjs';
import {
  sha256Buffer,
  runGit as runGitBase,
  tryGit as tryGitBase,
  hasHeadCommit as hasHeadCommitBase,
  getCommitIdentityArgs as getCommitIdentityArgsBase,
  isReadonlyGitError,
  buildReadonlyGitGuidance,
} from './lib/fs-git.mjs';
import {
  scanBufferForSecrets,
  inspectPreCommitGuard,
  isBlockedEnvFile,
  isRuntimeExcluded,
  resolveMaxFileBytes,
} from './lib/secret-scan.mjs';

const TAG_PREFIX = 'devcoach-cp-';

function getDevCoachDir(projectRoot) {
  return path.join(projectRoot, '.dev-coach');
}

function getStorePath(projectRoot) {
  return path.join(getDevCoachDir(projectRoot), 'checkpoints.json');
}

function runGit(projectRoot, args, options = {}) {
  return runGitBase(projectRoot, args, options);
}

function tryGit(projectRoot, args, options = {}) {
  return tryGitBase(projectRoot, args, options);
}

function assertPreCommitGuard(projectRoot) {
  const report = inspectPreCommitGuard(projectRoot);
  if (report.ok) return;

  const lines = [
    `提交前安全检查拦截：发现 ${report.blocked.length} 项高风险文件或敏感凭据，已阻止本次存档（Git 暂存区保持干净）：`,
    ...report.blocked.map((b) => `  - ${b.path}${b.line ? `:${b.line}` : ''} [${b.reason}]: ${b.detail}`),
    '处理建议：',
    ...report.guidance.map((g) => `  * ${g}`),
  ];
  const err = new Error(lines.join('\n'));
  err.blocked = report.blocked;
  err.guidance = report.guidance;
  throw err;
}

function isStealthMode(projectRoot) {
  const devCoachDir = getDevCoachDir(projectRoot);
  for (const rel of ['continue-state.json', 'state.json']) {
    const filePath = path.join(devCoachDir, rel);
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

function makeReadonlyGitError(actionLabel, cause) {
  const guidance = buildReadonlyGitGuidance(actionLabel);
  const detail = cause && cause.message ? cause.message : String(cause || '');
  const err = new Error(
    `检测到 .git/ 只读权限受限，无法${actionLabel}${detail ? `（${detail}）` : ''}。请改用 -s danger-full-access / 宿主 Git，或附加 --fallback-backup 仅保存本地文件备份。`
  );
  err.sandboxReadonlyGit = true;
  err.guidance = guidance;
  return err;
}

function ensureStoreExcluded(projectRoot) {
  const excludeRelRes = tryGit(projectRoot, ['rev-parse', '--git-path', 'info/exclude']);
  if (excludeRelRes.ok && excludeRelRes.out) {
    const excludePath = path.isAbsolute(excludeRelRes.out)
      ? excludeRelRes.out
      : path.join(projectRoot, excludeRelRes.out);
    try {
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
    } catch (err) {
      if (isReadonlyGitError(err)) {
        throw makeReadonlyGitError('写入 .git/info/exclude', err);
      }
      throw err;
    }
  }
  for (const rel of RUNTIME_EXCLUDE_FILES) {
    const tracked = tryGit(projectRoot, ['ls-files', '--error-unmatch', '--', rel]);
    if (tracked.ok) {
      const rmRes = tryGit(projectRoot, ['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', rel]);
      if (!rmRes.ok && isReadonlyGitError(rmRes.stderr || rmRes.out)) {
        throw makeReadonlyGitError('更新 Git 暂存索引', rmRes.stderr || rmRes.out);
      }
    }
  }
}

function ensureGitRepo(projectRoot) {
  const inside = tryGit(projectRoot, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.out !== 'true') {
    try {
      runGit(projectRoot, ['init']);
    } catch (err) {
      if (isReadonlyGitError(err)) {
        throw makeReadonlyGitError('初始化 .git 仓库', err);
      }
      throw err;
    }
    const gitignorePath = path.join(projectRoot, '.gitignore');
    if (!fs.existsSync(gitignorePath)) {
      fs.writeFileSync(
        gitignorePath,
        ['node_modules/', '.DS_Store', 'Thumbs.db', '.dev-coach-tmp/', 'dist/', '.next/'].join('\n') + '\n',
        'utf8'
      );
    }
  }
  ensureStoreExcluded(projectRoot);
}

function getCommitIdentityArgs(projectRoot) {
  return getCommitIdentityArgsBase(projectRoot);
}

function hasHeadCommit(projectRoot) {
  return hasHeadCommitBase(projectRoot);
}

function loadStore(projectRoot) {
  const storePath = getStorePath(projectRoot);
  if (!fs.existsSync(storePath)) {
    return [];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveStore(projectRoot, entries) {
  fs.mkdirSync(getDevCoachDir(projectRoot), { recursive: true });
  fs.writeFileSync(getStorePath(projectRoot), JSON.stringify(entries, null, 2) + '\n', 'utf8');
}

function nextTagId(projectRoot, entries) {
  let maxNum = 0;
  for (const item of entries) {
    const m = /^devcoach-cp-(\d+)$/.exec(item.tag || item.id || '');
    if (m) {
      maxNum = Math.max(maxNum, Number.parseInt(m[1], 10));
    }
  }
  const existingTagsRes = tryGit(projectRoot, ['tag', '-l', `${TAG_PREFIX}*`]);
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

function collectBackupCandidateFiles(projectRoot) {
  const inside = tryGit(projectRoot, ['rev-parse', '--is-inside-work-tree']);
  if (inside.ok && inside.out === 'true') {
    const rawStatus = tryGit(projectRoot, ['status', '--porcelain=v1', '-uall', '-z'], { raw: true });
    if (rawStatus.ok) {
      const files = [];
      const seen = new Set();
      const tokens = rawStatus.out.split('\0');
      for (let i = 0; i < tokens.length; i += 1) {
        const entry = tokens[i];
        if (!entry) continue;
        const x = entry[0];
        const y = entry[1];
        const rel = entry.slice(3).replace(/\\/g, '/');
        if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
          i += 1;
        }
        if (!rel || x === 'D' || y === 'D') continue;
        if (
          isRuntimeExcluded(rel) ||
          rel.startsWith('.dev-coach/backups/') ||
          rel.startsWith('.git/')
        ) {
          continue;
        }
        const abs = path.join(projectRoot, rel);
        try {
          const lst = fs.lstatSync(abs);
          if (!lst.isSymbolicLink() && lst.isFile() && !seen.has(rel)) {
            seen.add(rel);
            files.push(rel);
          }
        } catch {
          // ignore unreadable entry
        }
      }
      if (files.length > 0) {
        return files.sort();
      }
    }
  }

  const fallbackSkip = new Set([
    '.git',
    'node_modules',
    '.venv',
    'venv',
    'outputs',
    '.runtime',
    'dist',
    'build',
  ]);
  const out = [];
  function walk(dirAbs) {
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (fallbackSkip.has(entry.name)) continue;
      const full = path.join(dirAbs, entry.name);
      const rel = path.relative(projectRoot, full).replace(/\\/g, '/');
      if (rel === '.dev-coach/backups' || rel.startsWith('.dev-coach/backups/') || isRuntimeExcluded(rel)) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  }
  walk(projectRoot);
  return out;
}

function createFallbackBackup(projectRoot, label, options = {}) {
  const inside = tryGit(projectRoot, ['rev-parse', '--is-inside-work-tree']);
  if (inside.ok && inside.out === 'true') {
    assertPreCommitGuard(projectRoot);
  }

  const backupsRoot = path.join(getDevCoachDir(projectRoot), 'backups');
  fs.mkdirSync(backupsRoot, { recursive: true });
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  let backupId = `backup-cp-${stamp}`;
  let seq = 1;
  while (fs.existsSync(path.join(backupsRoot, backupId))) {
    backupId = `backup-cp-${stamp}-${seq}`;
    seq += 1;
  }
  const backupDirAbs = path.join(backupsRoot, backupId);
  fs.mkdirSync(backupDirAbs, { recursive: true });

  const candidates = collectBackupCandidateFiles(projectRoot);
  const maxBytes = resolveMaxFileBytes();
  const copied = [];
  const sumLines = [];

  for (const rel of candidates) {
    const srcAbs = path.join(projectRoot, rel);
    let lst;
    try {
      lst = fs.lstatSync(srcAbs);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size > maxBytes) continue;
    const buf = fs.readFileSync(srcAbs);
    if (scanBufferForSecrets(buf, rel).length > 0 || isBlockedEnvFile(rel)) {
      continue;
    }
    const destAbs = path.join(backupDirAbs, rel);
    fs.mkdirSync(path.dirname(destAbs), { recursive: true });
    fs.writeFileSync(destAbs, buf);
    const hash = sha256Buffer(buf);
    copied.push({ path: rel, bytes: buf.length, sha256: hash });
    sumLines.push(`${hash}  ${rel}`);
  }

  const relBackupDir = `.dev-coach/backups/${backupId}`;
  const sumsAbs = path.join(backupDirAbs, 'SHA256SUMS');
  fs.writeFileSync(sumsAbs, sumLines.length > 0 ? `${sumLines.join('\n')}\n` : '', 'utf8');
  const manifestPayload = {
    id: backupId,
    label,
    createdAt: now.toISOString(),
    fallbackBackup: true,
    sandboxReadonlyGit: Boolean(options.sandboxReadonlyGit),
    filesCount: copied.length,
    files: copied,
  };
  const manifestAbs = path.join(backupDirAbs, 'manifest.json');
  fs.writeFileSync(manifestAbs, JSON.stringify(manifestPayload, null, 2) + '\n', 'utf8');

  const result = {
    ok: true,
    id: backupId,
    label,
    fallbackBackup: true,
    sandboxReadonlyGit: Boolean(options.sandboxReadonlyGit),
    backupDir: relBackupDir,
    manifestPath: `${relBackupDir}/manifest.json`,
    sha256SumsPath: `${relBackupDir}/SHA256SUMS`,
    filesCount: copied.length,
    createdAt: manifestPayload.createdAt,
  };

  if (!options.silent) {
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`✅ 已创建只读 .git 应急文件备份 [${backupId}]：${label}（共 ${copied.length} 个文件 -> ${relBackupDir}）`);
    }
  }
  return result;
}

function cmdSave(projectRoot, labelRaw, options = {}) {
  const label = (labelRaw || '').trim() || '阶段自动存档';
  if (options.fallbackBackup) {
    return createFallbackBackup(projectRoot, label, options);
  }
  try {
    ensureGitRepo(projectRoot);
    assertPreCommitGuard(projectRoot);

    const entries = loadStore(projectRoot);
    const tag = nextTagId(projectRoot, entries);
    const now = new Date().toISOString();
    const idArgs = getCommitIdentityArgs(projectRoot);

    const unignoredExcludes = RUNTIME_EXCLUDE_FILES.filter((rel) => {
      const cleanRel = rel.replace(/\/+$/, '');
      return (
        fs.existsSync(path.join(projectRoot, cleanRel)) &&
        !tryGit(projectRoot, ['check-ignore', '-q', '--', rel]).ok
      );
    });
    if (unignoredExcludes.length > 0) {
      runGit(projectRoot, [
        'add',
        '-A',
        '--',
        '.',
        ...unignoredExcludes.map((rel) => `:(exclude)${rel}`),
      ]);
    } else {
      runGit(projectRoot, ['add', '-A']);
    }
    for (const rel of RUNTIME_EXCLUDE_FILES) {
      if (tryGit(projectRoot, ['ls-files', '--error-unmatch', '--', rel]).ok) {
        tryGit(projectRoot, ['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', rel]);
      }
    }
    const status = runGit(projectRoot, ['status', '--porcelain']);
    const headExists = hasHeadCommit(projectRoot);

    if (status.length > 0 || !headExists) {
      runGit(projectRoot, [...idArgs, 'commit', '--allow-empty', '-m', `dev-coach: ${label}`]);
    }

    const commitHash = runGit(projectRoot, ['rev-parse', 'HEAD']);
    runGit(projectRoot, ['tag', '-f', tag, commitHash]);

    const entry = {
      id: tag,
      tag,
      label,
      commit: commitHash,
      createdAt: now,
      type: options.type || 'checkpoint',
    };
    entries.push(entry);
    saveStore(projectRoot, entries);

    if (!options.silent) {
      if (options.json) {
        console.log(JSON.stringify(entry, null, 2));
      } else {
        console.log(`✅ 已保存检查点 [${tag}]：${label}`);
      }
    }
    return entry;
  } catch (err) {
    if (!err.blocked && !err.sandboxReadonlyGit && isReadonlyGitError(err)) {
      throw makeReadonlyGitError('保存 Git 检查点', err);
    }
    throw err;
  }
}

function getCheckpoints(projectRoot) {
  const entries = loadStore(projectRoot);
  const tagsRes = tryGit(projectRoot, ['tag', '-l', `${TAG_PREFIX}*`]);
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

function cmdList(projectRoot, asJson) {
  const items = getCheckpoints(projectRoot);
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

function cmdRestore(projectRoot, targetIdRaw, options = {}) {
  const targetId = (targetIdRaw || '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(targetId)) {
    throw new Error(`非法的检查点编号格式：${targetId}`);
  }
  try {
    ensureGitRepo(projectRoot);
    if (!hasHeadCommit(projectRoot)) {
      throw new Error('当前仓库还没有任何历史提交，无法回退。');
    }

    const verify = tryGit(projectRoot, ['rev-parse', '--verify', `refs/tags/${targetId}`]);
    if (!verify.ok) {
      throw new Error(`找不到检查点 ${targetId}，请先运行 list 查看可用编号。`);
    }

    const entriesBefore = loadStore(projectRoot);
    const targetMeta = entriesBefore.find((e) => e.id === targetId || e.tag === targetId);
    const targetLabel = targetMeta ? targetMeta.label : targetId;

    // Auto safety backup if working tree has unsaved changes
    const dirty = runGit(projectRoot, ['status', '--porcelain']);
    if (dirty.length > 0) {
      cmdSave(projectRoot, `自动备份(回退到 ${targetId} 前)`, {
        type: 'backup',
        silent: Boolean(options.json),
      });
    }

    // Re-read store after potential backup so timeline is never lost
    const fullTimeline = loadStore(projectRoot);

    // Non-destructive reset of tracked index & working tree to target tag (keeps HEAD attached to branch)
    runGit(projectRoot, ['read-tree', '--reset', '-u', targetId]);
    ensureStoreExcluded(projectRoot);

    // Remove any leftover untracked non-ignored files outside .dev-coach (and stealth paths)
    const cleanArgs = ['clean', '-fd', '--exclude=.dev-coach'];
    if (isStealthMode(projectRoot)) {
      cleanArgs.push(
        '--exclude=.cursor',
        '--exclude=.codex',
        '--exclude=specs',
        '--exclude=qa',
        '--exclude=.dev-coach-tmp',
        '--exclude=AGENTS.md'
      );
    }
    const cleanRes = tryGit(projectRoot, cleanArgs);
    if (!cleanRes.ok) {
      throw new Error(`清理临时文件失败: ${cleanRes.out}`);
    }

    const restoreTag = nextTagId(projectRoot, fullTimeline);
    const idArgs = getCommitIdentityArgs(projectRoot);
    runGit(projectRoot, [
      ...idArgs,
      'commit',
      '--allow-empty',
      '-m',
      `dev-coach: 回退到检查点 ${targetId} (${targetLabel})`,
    ]);
    const commitHash = runGit(projectRoot, ['rev-parse', 'HEAD']);
    runGit(projectRoot, ['tag', '-f', restoreTag, commitHash]);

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
    saveStore(projectRoot, fullTimeline);

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            restoredTo: targetId,
            targetId,
            targetLabel,
            restoreTag,
            commit: commitHash,
            entry: restoreEntry,
          },
          null,
          2
        )
      );
    } else {
      console.log(`✅ 已安全回退到 [${targetId}]：${targetLabel}（当前分支历史完整保留，新记录为 ${restoreTag}）`);
    }
  } catch (err) {
    if (!err.blocked && !err.sandboxReadonlyGit && isReadonlyGitError(err)) {
      throw makeReadonlyGitError('回退 Git 检查点', err);
    }
    throw err;
  }
}

function printHelp() {
  console.log('用法:');
  console.log('  node .dev-coach/scripts/checkpoint.mjs save "<白话说明>" [--target <dir>] [--fallback-backup] [--json]');
  console.log('  node .dev-coach/scripts/checkpoint.mjs list [--target <dir>] [--json]');
  console.log('  node .dev-coach/scripts/checkpoint.mjs restore <检查点编号> [--target <dir>] [--json]');
}

function parseCliArgs(rawArgs) {
  let cmd = null;
  let projectRoot = process.cwd();
  let asJson = false;
  let fallbackBackup = false;
  let help = false;
  let afterDoubleDash = false;
  const positional = [];

  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i];
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash) {
      if (arg === '--help' || arg === '-h') {
        help = true;
        continue;
      }
      if (arg === '--json') {
        asJson = true;
        continue;
      }
      if (arg === '--fallback-backup') {
        fallbackBackup = true;
        continue;
      }
      if (arg === '--target') {
        const nextVal = rawArgs[i + 1];
        if (!nextVal || nextVal.startsWith('-')) {
          throw new Error('--target 缺少目标项目目录路径');
        }
        projectRoot = path.resolve(nextVal);
        i += 1;
        continue;
      }
      if (arg.startsWith('--target=')) {
        const val = arg.slice('--target='.length);
        if (!val) {
          throw new Error('--target 缺少目标项目目录路径');
        }
        projectRoot = path.resolve(val);
        continue;
      }
      if (arg === '--slug') {
        const nextVal = rawArgs[i + 1];
        if (!nextVal || nextVal.startsWith('-')) {
          throw new Error('--slug 缺少功能标识');
        }
        i += 1;
        continue;
      }
      if (arg.startsWith('--slug=')) {
        continue;
      }
    }
    if (!cmd && !afterDoubleDash && !arg.startsWith('-')) {
      cmd = arg;
      continue;
    }
    positional.push(arg);
  }

  return { cmd, projectRoot, asJson, fallbackBackup, help, positional };
}

function main() {
  const rawArgs = process.argv.slice(2);
  const preDoubleDash = rawArgs.includes('--') ? rawArgs.slice(0, rawArgs.indexOf('--')) : rawArgs;
  let fallbackAsJson = preDoubleDash.includes('--json');

  try {
    const { cmd, projectRoot, asJson, fallbackBackup, help, positional } = parseCliArgs(rawArgs);
    fallbackAsJson = asJson;

    if (help || !cmd) {
      printHelp();
      process.exit(0);
    }

    if (!fs.existsSync(projectRoot) || !fs.statSync(projectRoot).isDirectory()) {
      throw new Error(`目标项目目录不存在或不是有效目录: ${projectRoot}`);
    }

    if (cmd === 'save') {
      cmdSave(projectRoot, positional.join(' '), { json: asJson, fallbackBackup });
    } else if (cmd === 'list') {
      cmdList(projectRoot, asJson);
    } else if (cmd === 'restore') {
      if (!positional[0]) {
        throw new Error('请指定要回退的检查点编号，例如：restore devcoach-cp-001');
      }
      cmdRestore(projectRoot, positional[0], { json: asJson });
    } else {
      console.error(`❌ 未知子命令: ${cmd}`);
      printHelp();
      process.exit(1);
    }
  } catch (err) {
    const isReadonlyGit = Boolean(err.sandboxReadonlyGit || isReadonlyGitError(err));
    const guidance = err.guidance || (isReadonlyGit ? buildReadonlyGitGuidance('检查点操作') : undefined);
    if (fallbackAsJson) {
      console.log(
        JSON.stringify(
          {
            ok: false,
            error: err.message,
            ...(isReadonlyGit ? { sandboxReadonlyGit: true } : {}),
            ...(err.blocked ? { blocked: err.blocked } : {}),
            ...(guidance ? { guidance } : {}),
          },
          null,
          2
        )
      );
    } else {
      console.error(`❌ ${err.message}`);
      if (guidance && guidance.length > 0 && !err.blocked) {
        console.error('处理建议：');
        for (const g of guidance) {
          console.error(`  * ${g}`);
        }
      }
    }
    process.exit(1);
  }
}

main();
