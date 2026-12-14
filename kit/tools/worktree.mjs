#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const PROJECT_ROOT = process.cwd();
const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

function isValidSlug(slug) {
  if (typeof slug !== 'string' || !slug) return false;
  if (slug === '.' || slug === '..' || slug.includes('..') || slug.endsWith('.')) return false;
  return SLUG_RE.test(slug);
}

function normalizeFsPath(p) {
  const resolved = fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function runGit(cwd, args) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trimEnd();
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    const stdout = err.stdout ? String(err.stdout).trim() : '';
    throw new Error(`Git 执行失败 (${args.join(' ')}): ${stderr || stdout || err.message}`);
  }
}

function tryGit(cwd, args) {
  try {
    return {
      ok: true,
      out: execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trimEnd(),
    };
  } catch {
    return { ok: false, out: '' };
  }
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function copyIfMissingRecursive(srcPath, destPath) {
  let lstat;
  try {
    lstat = fs.lstatSync(srcPath);
  } catch {
    return false;
  }
  if (lstat.isSymbolicLink()) {
    let targetStat;
    try {
      targetStat = fs.statSync(srcPath);
    } catch {
      return false;
    }
    if (targetStat.isDirectory()) {
      lstat = targetStat;
    } else if (targetStat.isFile()) {
      if (fs.existsSync(destPath)) return false;
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.copyFileSync(srcPath, destPath);
      return true;
    } else {
      return false;
    }
  }
  if (lstat.isDirectory()) {
    fs.mkdirSync(destPath, { recursive: true });
    let copiedAny = false;
    for (const entry of fs.readdirSync(srcPath, { withFileTypes: true })) {
      if (copyIfMissingRecursive(path.join(srcPath, entry.name), path.join(destPath, entry.name))) {
        copiedAny = true;
      }
    }
    return copiedAny;
  }
  if (fs.existsSync(destPath)) return false;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.copyFileSync(srcPath, destPath);
  return true;
}

function listWorktreesRaw(repoRoot) {
  const out = runGit(repoRoot, ['worktree', 'list', '--porcelain']);
  const entries = [];
  let current = null;
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) {
      if (current) {
        entries.push(current);
        current = null;
      }
      continue;
    }
    if (line.startsWith('worktree ')) {
      if (current) entries.push(current);
      current = {
        dir: path.resolve(line.slice('worktree '.length).trim()),
        head: '',
        branchRef: '',
        branch: '',
        bare: false,
        detached: false,
      };
    } else if (current) {
      if (line.startsWith('HEAD ')) {
        current.head = line.slice('HEAD '.length).trim();
      } else if (line.startsWith('branch ')) {
        current.branchRef = line.slice('branch '.length).trim();
        current.branch = current.branchRef.replace(/^refs\/heads\//, '');
      } else if (line === 'bare') {
        current.bare = true;
      } else if (line === 'detached') {
        current.detached = true;
      }
    }
  }
  if (current) entries.push(current);
  return entries;
}

function printHelp() {
  console.log('用法: node .dev-coach/scripts/worktree.mjs <create|list|remove> [选项] [--json] [--help]');
  console.log('');
  console.log('管理多会话并行开发的 Git 物理隔离工作目录（worktree）：');
  console.log('  create --slug <slug> [--dir <目录>] [--branch <分支>] [--from <基线>] [--json]');
  console.log('         创建并行独立工作目录与分支，并自动同步当前提案与本地助手工具');
  console.log('  list   [--json]');
  console.log('         列出当前仓库的全部工作目录、分支与里程碑进度状态');
  console.log('  remove --slug <slug> | --dir <目录> [--delete-branch] [--force] [--json]');
  console.log('         安全清理并行工作目录（默认拦截存在未提交改动的目录）');
  console.log('  --help, -h');
  console.log('         显示帮助并退出');
}

function expandEqualsArgs(argv) {
  const out = [];
  for (const arg of argv) {
    if (arg.startsWith('--') && arg.includes('=')) {
      const idx = arg.indexOf('=');
      out.push(arg.slice(0, idx), arg.slice(idx + 1));
    } else {
      out.push(arg);
    }
  }
  return out;
}

function parseFlags(argv, allowedFlags, booleanFlags = new Set()) {
  const opts = {};
  let json = false;
  let help = false;
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('-')) {
      if (!allowedFlags.has(arg)) {
        throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
      }
      if (booleanFlags.has(arg)) {
        opts[arg] = true;
      } else {
        const next = argv[i + 1];
        if (!next || next.startsWith('-')) {
          throw new Error(`参数 ${arg} 缺少有效值`);
        }
        opts[arg] = next;
        i += 1;
      }
    } else {
      positional.push(arg);
    }
  }
  return { opts, json, help, positional };
}

function assertGitRepoWithHead(repoRoot) {
  const inside = tryGit(repoRoot, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.out !== 'true') {
    throw new Error('当前目录尚未初始化 Git 仓库，无法创建并行 worktree（请先执行 checkpoint.mjs save 初始化仓库）');
  }
  const head = tryGit(repoRoot, ['rev-parse', '--verify', 'HEAD']);
  if (!head.ok || !head.out) {
    throw new Error('当前 Git 仓库尚无任何提交记录，请先保存一次检查点或提交后再创建并行 worktree');
  }
}

function handleCreate(args) {
  const allowed = new Set(['--slug', '--dir', '--branch', '--from']);
  const { opts, json, help, positional } = parseFlags(args, allowed);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`create 不接受位置参数: ${positional.join(' ')}`);
  }

  const slug = (opts['--slug'] || '').trim();
  if (!isValidSlug(slug)) {
    throw new Error('--slug 必填，且必须以字母或数字开头，只能包含字母、数字、点、下划线或连字符（不能包含 ".." 或以 "." 结尾）');
  }

  assertGitRepoWithHead(PROJECT_ROOT);

  const branch = (opts['--branch'] || '').trim() || `devcoach/feat-${slug}`;
  const worktreeDir = opts['--dir']
    ? path.resolve(opts['--dir'])
    : path.join(path.dirname(PROJECT_ROOT), `${path.basename(PROJECT_ROOT)}-${slug}`);

  let destLstat = null;
  try {
    destLstat = fs.lstatSync(worktreeDir);
  } catch {
    destLstat = null;
  }
  if (destLstat) {
    let isDir = destLstat.isDirectory();
    if (destLstat.isSymbolicLink()) {
      try {
        isDir = fs.statSync(worktreeDir).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) {
      throw new Error(`目标路径已存在且不是目录: ${worktreeDir}`);
    }
    if (fs.readdirSync(worktreeDir).length > 0) {
      throw new Error(`目标目录已存在且非空: ${worktreeDir}`);
    }
  }

  if (tryGit(PROJECT_ROOT, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).ok) {
    throw new Error(`分支 ${branch} 已存在，请通过 --branch 指定其他分支名或先清理旧分支`);
  }

  fs.mkdirSync(path.dirname(worktreeDir), { recursive: true });
  const gitArgs = ['worktree', 'add', '-b', branch, worktreeDir];
  if (opts['--from']) {
    gitArgs.push(opts['--from'].trim());
  }
  runGit(PROJECT_ROOT, gitArgs);

  let copiedActiveSpec = false;
  const srcActiveDir = path.join(PROJECT_ROOT, 'specs', 'active', slug);
  const destActiveDir = path.join(worktreeDir, 'specs', 'active', slug);
  if (fs.existsSync(srcActiveDir)) {
    copiedActiveSpec = copyIfMissingRecursive(srcActiveDir, destActiveDir);
  }

  const copiedRuntimePaths = [];
  for (const rel of [
    'specs/project.md',
    'specs/backlog.md',
    'specs/current',
    '.dev-coach/config.json',
    '.dev-coach/state.json',
    '.dev-coach/manifest.json',
    '.dev-coach/AGENTS.dev-coach.md',
    '.dev-coach/scripts',
    '.cursor',
    '.codex',
  ]) {
    const src = path.join(PROJECT_ROOT, rel);
    const dest = path.join(worktreeDir, rel);
    if (copyIfMissingRecursive(src, dest)) {
      copiedRuntimePaths.push(rel);
    }
  }

  const result = {
    ok: true,
    action: 'create',
    slug,
    branch,
    worktreeDir,
    copiedActiveSpec,
    copiedRuntimePaths,
  };

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`✅ 已创建并行开发工作树 [${slug}]`);
    console.log(`- 独立目录: ${worktreeDir}`);
    console.log(`- 独立分支: ${branch}`);
    console.log(`- 提示: 请在新会话中打开上述独立目录继续编码，与主目录完全物理隔离。`);
  }
}

function handleList(args) {
  const { json, help, positional } = parseFlags(args, new Set());
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`list 不接受位置参数: ${positional.join(' ')}`);
  }

  assertGitRepoWithHead(PROJECT_ROOT);
  const currentNorm = normalizeFsPath(PROJECT_ROOT);
  const rawList = listWorktreesRaw(PROJECT_ROOT);
  const worktrees = rawList.map((wt, idx) => {
    const mp = readJsonSafe(path.join(wt.dir, '.dev-coach', 'milestone-progress.json'));
    return {
      dir: wt.dir,
      branch: wt.branch || (wt.detached ? '(detached)' : ''),
      head: wt.head,
      isMain: idx === 0,
      isCurrent: normalizeFsPath(wt.dir) === currentNorm,
      activeSlug: mp && typeof mp.slug === 'string' ? mp.slug : '',
      milestoneStatus: mp && typeof mp.status === 'string' ? mp.status : '',
    };
  });

  if (json) {
    console.log(JSON.stringify({ ok: true, action: 'list', worktrees }, null, 2));
  } else {
    console.log(`=== 并行开发工作树列表（共 ${worktrees.length} 个） ===`);
    for (const wt of worktrees) {
      const tags = [];
      if (wt.isMain) tags.push('主目录');
      if (wt.isCurrent) tags.push('当前');
      if (wt.activeSlug) tags.push(`里程碑:${wt.activeSlug}(${wt.milestoneStatus || 'planned'})`);
      console.log(`- ${wt.dir} [${wt.branch || 'detached'}] ${tags.length > 0 ? `(${tags.join(', ')})` : ''}`);
    }
  }
}

function handleRemove(args) {
  const allowed = new Set(['--slug', '--dir', '--delete-branch', '--force']);
  const bools = new Set(['--delete-branch', '--force']);
  const { opts, json, help, positional } = parseFlags(args, allowed, bools);
  if (help) {
    printHelp();
    return;
  }
  if (positional.length > 0) {
    throw new Error(`remove 不接受位置参数: ${positional.join(' ')}`);
  }

  const hasSlugFlag = opts['--slug'] !== undefined;
  const slug = hasSlugFlag ? String(opts['--slug']).trim() : '';
  const explicitDir = opts['--dir'] ? path.resolve(opts['--dir']) : '';
  if (hasSlugFlag && !isValidSlug(slug)) {
    throw new Error('--slug 格式无效，必须以字母或数字开头，只能包含字母、数字、点、下划线或连字符（不能包含 ".." 或以 "." 结尾）');
  }
  if (!slug && !explicitDir) {
    throw new Error('remove 必须指定 --slug <slug> 或 --dir <目录>');
  }

  assertGitRepoWithHead(PROJECT_ROOT);
  const rawList = listWorktreesRaw(PROJECT_ROOT);
  const currentNorm = normalizeFsPath(PROJECT_ROOT);

  let targetWt = null;
  if (explicitDir) {
    const targetNorm = normalizeFsPath(explicitDir);
    targetWt = rawList.find((w) => normalizeFsPath(w.dir) === targetNorm) || null;
  } else {
    const mainBase = rawList.length > 0 ? path.basename(rawList[0].dir) : path.basename(PROJECT_ROOT);
    const expectedBasename = `${mainBase}-${slug}`;
    const nonMainWorktrees = rawList.slice(1);
    targetWt =
      nonMainWorktrees.find((w) => w.branch === `devcoach/feat-${slug}`) ||
      nonMainWorktrees.find((w) => path.basename(w.dir) === expectedBasename) ||
      null;
  }

  if (!targetWt) {
    throw new Error(`未找到匹配的并行工作树（slug=${slug || '-'} dir=${explicitDir || '-'}）`);
  }
  const wtIndex = rawList.indexOf(targetWt);
  if (wtIndex === 0 || normalizeFsPath(targetWt.dir) === currentNorm) {
    throw new Error(`禁止移除主工作目录或当前正在运行的工作目录: ${targetWt.dir}`);
  }

  const force = Boolean(opts['--force']);
  if (!force && fs.existsSync(targetWt.dir)) {
    const statusOut = runGit(targetWt.dir, ['status', '--porcelain']);
    if (statusOut.trim()) {
      throw new Error(
        `工作树 ${targetWt.dir} 存在未提交改动，已阻止删除；请先提交/存档或附加 --force 强制清理`
      );
    }
  }

  const rmArgs = ['worktree', 'remove'];
  if (force) rmArgs.push('--force');
  rmArgs.push(targetWt.dir);
  runGit(PROJECT_ROOT, rmArgs);

  let deletedBranch = false;
  if (opts['--delete-branch'] && targetWt.branch) {
    runGit(PROJECT_ROOT, ['branch', force ? '-D' : '-d', targetWt.branch]);
    deletedBranch = true;
  }

  const result = {
    ok: true,
    action: 'remove',
    worktreeDir: targetWt.dir,
    branch: targetWt.branch,
    deletedBranch,
    forced: force,
  };

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`✅ 已移除并行工作树：${targetWt.dir}${deletedBranch ? `（并清理分支 ${targetWt.branch}）` : ''}`);
  }
}

function main() {
  const rawArgs = expandEqualsArgs(process.argv.slice(2));
  const wantsJson = rawArgs.includes('--json');

  if (rawArgs.length === 0 || rawArgs[0] === '--help' || rawArgs[0] === '-h') {
    printHelp();
    process.exit(0);
  }

  const cmd = rawArgs[0];
  const rest = rawArgs.slice(1);
  if (cmd === 'create') {
    handleCreate(rest);
  } else if (cmd === 'list') {
    handleList(rest);
  } else if (cmd === 'remove') {
    handleRemove(rest);
  } else {
    throw new Error(`未知子命令: ${cmd}（支持 create、list、remove）`);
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
    return false;
  }
}

if (isMainModule()) {
  try {
    main();
  } catch (err) {
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
    } else {
      console.error(`❌ ${err.message}`);
    }
    process.exit(1);
  }
}
