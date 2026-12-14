import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

function normLf(text) {
  return String(text).replace(/\r\n/g, '\n');
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function parseJsonStrict(raw, label) {
  const trimmed = String(raw || '').trim();
  assert.ok(trimmed.length > 0, `${label}: 预期输出 JSON，实际为空`);
  try {
    return JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`${label}: JSON 解析失败 (${err.message})\n原始输出:\n${raw}`);
  }
}

function runExec(cmd, args, cwd, options = {}) {
  const { expectFailure = false, env = {}, timeout = 45000 } = options;
  const mergedEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    ...env,
  };
  try {
    const out = execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: mergedEnv,
      timeout,
    });
    if (expectFailure) {
      throw new Error(`期望命令失败但实际成功: ${cmd} ${args.join(' ')}\n输出:\n${out}`);
    }
    return out;
  } catch (err) {
    if (expectFailure) {
      const combined = `${err.stdout || ''}\n${err.stderr || ''}`.trim();
      return combined || String(err.message || '');
    }
    const detail = [err.stdout, err.stderr, err.message].filter(Boolean).join('\n');
    throw new Error(`命令执行失败 (${cmd} ${args.join(' ')} in ${cwd}):\n${detail}`);
  }
}

function runGit(args, cwd, options = {}) {
  return runExec('git', ['-c', 'core.quotepath=false', ...args], cwd, options);
}

function runContinue(scriptPath, args, cwd, options = {}) {
  return runExec(process.execPath, [scriptPath, ...args], cwd, options);
}

function writeTreeFiles(baseDir, filesMap) {
  for (const [rel, content] of Object.entries(filesMap)) {
    const full = path.join(baseDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
}

function snapshotTree(rootDir, skipTopNames = new Set()) {
  const result = new Map();
  if (!fs.existsSync(rootDir)) return result;
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (dir === rootDir && skipTopNames.has(entry.name)) continue;
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        result.set(rel, sha256File(full));
      }
    }
  };
  walk(rootDir);
  return result;
}

function assertSnapshotsEqual(before, after, label) {
  assert.deepEqual([...after.entries()], [...before.entries()], `${label}: 目录文件集或内容发生非预期变化`);
}

function createGitRepoFixture(dir, opts = {}) {
  const {
    branch = 'main',
    files = { 'README.md': '# Demo\n' },
    commits = true,
    dirtyFiles = {},
    untrackedFiles = {},
    excludeLines = [],
    detached = false,
  } = opts;

  fs.mkdirSync(dir, { recursive: true });
  runGit(['init'], dir);
  runGit(['symbolic-ref', 'HEAD', `refs/heads/${branch}`], dir);
  writeTreeFiles(dir, files);

  let headSha = null;
  if (commits) {
    runGit(['add', '-A'], dir);
    runGit(
      ['-c', 'user.name=Fixture Author', '-c', 'user.email=fixture@local', 'commit', '-m', 'init fixture'],
      dir
    );
    headSha = runGit(['rev-parse', 'HEAD'], dir).trim();
  }

  if (Object.keys(dirtyFiles).length > 0) {
    writeTreeFiles(dir, dirtyFiles);
  }
  if (Object.keys(untrackedFiles).length > 0) {
    writeTreeFiles(dir, untrackedFiles);
  }
  if (excludeLines.length > 0) {
    const excludePath = path.join(dir, '.git', 'info', 'exclude');
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    const prev = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    const prefix = prev && !prev.endsWith('\n') ? '\n' : '';
    fs.writeFileSync(excludePath, `${prev}${prefix}${excludeLines.join('\n')}\n`, 'utf8');
  }
  if (detached && commits) {
    runGit(['checkout', '--detach', 'HEAD'], dir);
  }
  return { dir, headSha };
}

let remoteSeedSeq = 0;

function trackCacheKey(cacheKeys, payload) {
  if (cacheKeys && payload && typeof payload.cacheKey === 'string' && payload.cacheKey) {
    cacheKeys.add(payload.cacheKey);
  }
}

function cleanupTrackedCacheKeys(cacheKeys) {
  if (!cacheKeys || cacheKeys.size === 0) return;
  const cacheDir = path.join(os.tmpdir(), 'dev-coach-continue-cache');
  for (const key of cacheKeys) {
    const cacheFile = path.join(cacheDir, `${key}.json`);
    if (fs.existsSync(cacheFile)) {
      fs.rmSync(cacheFile, { force: true });
    }
  }
}

function createBareRemoteFixture(baseDir, name, opts = {}) {
  const { branch = 'main', files = { 'README.md': '# Remote Repo\n' } } = opts;
  remoteSeedSeq += 1;
  const seedDir = path.join(baseDir, `_seed_${name}_${remoteSeedSeq}`);
  const bareDir = path.join(baseDir, `${name}.git`);
  fs.mkdirSync(bareDir, { recursive: true });
  runGit(['init', '--bare'], bareDir);
  runGit(['symbolic-ref', 'HEAD', `refs/heads/${branch}`], bareDir);

  const { headSha } = createGitRepoFixture(seedDir, { branch, files, commits: true });
  runGit(['remote', 'add', 'origin', pathToFileURL(bareDir).href], seedDir);
  runGit(['push', 'origin', `${branch}:${branch}`], seedDir);

  return {
    bareDir,
    bareUrl: pathToFileURL(bareDir).href,
    branch,
    headSha,
  };
}

function parseSkillFrontmatter(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
  assert.ok(m, `${filePath} 缺少 YAML frontmatter`);
  const fm = m[1];
  const body = m[2];
  const nameMatch = /^name:\s*(.+)$/m.exec(fm);
  const descMatch = /^description:\s*(.+)$/m.exec(fm);
  return {
    name: nameMatch ? nameMatch[1].trim() : '',
    description: descMatch ? descMatch[1].trim() : '',
    body: body.trim(),
    raw,
  };
}

function hasFileNamed(rootDir, targetFileName) {
  if (!fs.existsSync(rootDir)) return false;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      if (hasFileNamed(full, targetFileName)) return true;
    } else if (entry.isFile() && entry.name === targetFileName) {
      return true;
    }
  }
  return false;
}

function getContinueKitPaths(repoRoot) {
  return {
    continueScript: path.join(repoRoot, 'kit', 'tools', 'continue.mjs'),
    bootstrapScript: path.join(repoRoot, 'scripts', 'bootstrap.mjs'),
    repoCheckScript: path.join(repoRoot, 'scripts', 'repo-check.mjs'),
    cmdFenxi: path.join(repoRoot, 'kit', 'commands', 'dc-jiexufenxi.md'),
    cmdKaifa: path.join(repoRoot, 'kit', 'commands', 'dc-jiexukaifa.md'),
    cmdTongbu: path.join(repoRoot, 'kit', 'commands', 'dc-tongbu.md'),
    skillFenxi: path.join(repoRoot, 'kit', 'skills', 'dc-jiexufenxi', 'SKILL.md'),
    skillKaifa: path.join(repoRoot, 'kit', 'skills', 'dc-jiexukaifa', 'SKILL.md'),
    skillTongbu: path.join(repoRoot, 'kit', 'skills', 'dc-tongbu', 'SKILL.md'),
    docSyncScript: path.join(repoRoot, 'kit', 'tools', 'doc-sync.mjs'),
    worktreeScript: path.join(repoRoot, 'kit', 'tools', 'worktree.mjs'),
  };
}

function assertContinuationArtifactsPresent(repoRoot) {
  const paths = getContinueKitPaths(repoRoot);
  const missing = Object.entries(paths)
    .filter(([, p]) => !fs.existsSync(p))
    .map(([, p]) => path.relative(repoRoot, p));
  if (missing.length > 0) {
    throw new Error(
      `缺少接续开发助手核心文件（拒绝静默跳过）: ${missing.join(', ')}`
    );
  }
  return paths;
}

export function assertStealthKitCleanInGitStatus(repoDir, allowedDirtyRelPaths = []) {
  const raw = runGit(['status', '--porcelain', '-uall', '-z'], repoDir);
  if (!raw) {
    assert.equal(allowedDirtyRelPaths.length, 0, '预期存在未提交用户文件，但 git status 为空');
    return;
  }
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const tokens = raw.split('\0');
  const dirtyPaths = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const status = token.slice(0, 2);
    dirtyPaths.push(norm(token.slice(3)));
    if (status[0] === 'R' || status[0] === 'C') {
      i += 1;
      if (tokens[i]) dirtyPaths.push(norm(tokens[i]));
    }
  }
  const kitPrefixes = ['.dev-coach', '.cursor', '.codex', 'specs', 'qa', '.dev-coach-tmp', 'AGENTS.md'];
  for (const filePath of dirtyPaths) {
    for (const kp of kitPrefixes) {
      if (filePath === kp || filePath.startsWith(`${kp}/`)) {
        throw new Error(`隐身托管模式下 git status 出现套件文件污染: ${filePath}`);
      }
    }
  }
  if (allowedDirtyRelPaths.length === 0) {
    throw new Error(`预期 git status 完全干净，实际存在:\n${dirtyPaths.join('\n')}`);
  }
  const dirtySet = new Set(dirtyPaths);
  const allowedSet = new Set(allowedDirtyRelPaths.map(norm));
  for (const rel of allowedSet) {
    assert.ok(
      dirtySet.has(rel),
      `预期保留的用户未提交改动 ${rel} 未出现在 git status:\n${dirtyPaths.join('\n')}`
    );
  }
  const unexpected = dirtyPaths.filter((p) => !allowedSet.has(p));
  assert.deepEqual(
    unexpected,
    [],
    `预期仅保留指定用户未提交改动，但存在额外未预期改动:\n${unexpected.join('\n')}`
  );
}

function makeEmptyGitConfigEnv(baseDir) {
  const cfgPath = path.join(baseDir, '.empty-gitconfig');
  fs.writeFileSync(cfgPath, '', 'utf8');
  return {
    GIT_CONFIG_GLOBAL: cfgPath,
    GIT_CONFIG_SYSTEM: cfgPath,
  };
}

// ============================================================================
// Tier 1: Feature Coverage (Isolated Happy-Path Tests across Groups A-K)
// ============================================================================
export async function runTier1FeatureCoverage(ctx) {
  const { cloneSource, tmpRoot, run, rmDirRobust, httpRequest, stopProcess, startBoardServer, reserveConsecutivePorts, closeServers } = ctx;
  const kitPaths = assertContinuationArtifactsPresent(cloneSource);
  const t1Root = path.join(tmpRoot, 'tier1');
  const createdCacheKeys = new Set();
  fs.mkdirSync(t1Root, { recursive: true });

  try {
    // --- Group A: Phase 1 & Phase 2 Commands, Skills & Deployment Parity ---
    {
      const p = path.join(t1Root, 'T1-F2-01');
      fs.mkdirSync(p, { recursive: true });
      run(process.execPath, [kitPaths.bootstrapScript, '--target', p], t1Root);

      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-init.md')), 'T1-F2-01: 缺少 /dc-init');
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-jiexufenxi.md')), 'T1-F2-01: 缺少 /dc-jiexufenxi');
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-analyze.md')), 'T1-F2-01: 缺少 /dc-analyze');
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-jiexukaifa.md')), 'T1-F2-01: 缺少 /dc-jiexukaifa');
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-takeover.md')), 'T1-F2-01: 缺少 /dc-takeover');
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-tongbu.md')), 'T1-F2-01: 缺少 /dc-tongbu');
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-sync.md')), 'T1-F2-01: 缺少 /dc-sync');
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-gengxin.md')), 'T1-F2-01: 缺少 /dc-gengxin');
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-update.md')), 'T1-F2-01: 缺少 /dc-update');
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-ceshijiaofu.md')), 'T1-F2-01: 缺少 /dc-ceshijiaofu');
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-qa.md')), 'T1-F2-01: 缺少 /dc-qa');
      assert.equal(fs.readdirSync(path.join(p, '.cursor/commands')).length, 11, 'T1-F2-01: both 模式 Cursor 命令数量必须为 11');
      assert.ok(fs.existsSync(path.join(p, '.cursor/agents/coach-manager.md')), 'T1-F2-01: 缺少 Cursor coach-manager');
      assert.ok(fs.existsSync(path.join(p, '.codex/agents/coach-manager.toml')), 'T1-F2-01: 缺少 Codex coach-manager');
      assert.ok(fs.existsSync(path.join(p, '.dev-coach/scripts/progress.mjs')), 'T1-F2-01: 缺少 progress.mjs');
      assert.ok(fs.existsSync(path.join(p, '.dev-coach/scripts/command-style.mjs')), 'T1-F2-01: 缺少 command-style.mjs');
      assert.ok(fs.existsSync(path.join(p, '.dev-coach/scripts/continue.mjs')), 'T1-F2-01: 缺少 continue.mjs');
      assert.ok(fs.existsSync(path.join(p, '.dev-coach/scripts/doc-sync.mjs')), 'T1-F2-01: 缺少 doc-sync.mjs');
      assert.ok(fs.existsSync(path.join(p, '.dev-coach/scripts/worktree.mjs')), 'T1-F2-01: 缺少 worktree.mjs');
      assert.ok(fs.existsSync(path.join(p, 'specs/backlog.md')), 'T1-F2-01: 缺少 specs/backlog.md');
      const manifest = JSON.parse(fs.readFileSync(path.join(p, '.dev-coach/manifest.json'), 'utf8'));
      assert.ok(manifest.files['.dev-coach/scripts/progress.mjs'], 'T1-F2-01: manifest 未记录 progress.mjs');
      assert.ok(manifest.files['.dev-coach/scripts/command-style.mjs'], 'T1-F2-01: manifest 未记录 command-style.mjs');
      assert.ok(manifest.files['.dev-coach/scripts/continue.mjs'], 'T1-F2-01: manifest 未记录 continue.mjs');
      assert.ok(manifest.files['.dev-coach/scripts/doc-sync.mjs'], 'T1-F2-01: manifest 未记录 doc-sync.mjs');
      assert.ok(manifest.files['.dev-coach/scripts/worktree.mjs'], 'T1-F2-01: manifest 未记录 worktree.mjs');
      assert.ok(manifest.files['.cursor/commands/dc-init.md'], 'T1-F2-01: manifest 未记录 dc-init.md');
      assert.ok(manifest.files['.cursor/commands/dc-jiexufenxi.md'], 'T1-F2-01: manifest 未记录 dc-jiexufenxi.md');
      assert.ok(manifest.files['.cursor/commands/dc-analyze.md'], 'T1-F2-01: manifest 未记录 dc-analyze.md');
      assert.ok(manifest.files['.cursor/commands/dc-jiexukaifa.md'], 'T1-F2-01: manifest 未记录 dc-jiexukaifa.md');
      assert.ok(manifest.files['.cursor/commands/dc-takeover.md'], 'T1-F2-01: manifest 未记录 dc-takeover.md');
      assert.ok(manifest.files['.cursor/commands/dc-tongbu.md'], 'T1-F2-01: manifest 未记录 dc-tongbu.md');
      assert.ok(manifest.files['.cursor/commands/dc-sync.md'], 'T1-F2-01: manifest 未记录 dc-sync.md');
      assert.ok(manifest.files['.cursor/skills/dc-tongbu/SKILL.md'], 'T1-F2-01: manifest 未记录 cursor dc-tongbu');
      assert.ok(manifest.files['.codex/skills/dc-sync/SKILL.md'], 'T1-F2-01: manifest 未记录 codex dc-sync');
      assert.ok(manifest.files['.cursor/agents/coach-manager.md'], 'T1-F2-01: manifest 未记录 cursor coach-manager.md');
      assert.ok(manifest.files['.codex/agents/coach-manager.toml'], 'T1-F2-01: manifest 未记录 codex coach-manager.toml');
      const cFirst = parseSkillFrontmatter(path.join(p, '.cursor/skills/dc-init/SKILL.md'));
      const xFirst = parseSkillFrontmatter(path.join(p, '.codex/skills/dc-init/SKILL.md'));
      assert.equal(cFirst.raw, xFirst.raw, 'T1-F2-01: Cursor/Codex dc-init SKILL.md 必须完全一致');
      assert.equal(cFirst.name, 'dc-init', 'T1-F2-01: name 必须为 dc-init');
      const expectedSkillCount =
        fs.readdirSync(path.join(cloneSource, 'kit/skills'), { withFileTypes: true }).filter((d) => d.isDirectory()).length +
        fs.readdirSync(path.join(cloneSource, 'qa-kit/skills'), { withFileTypes: true }).filter((d) => d.isDirectory()).length +
        5;
      assert.equal(
        fs.readdirSync(path.join(p, '.cursor/skills')).length,
        expectedSkillCount,
        `T1-F2-01: Cursor 技能数量必须为 ${expectedSkillCount}`
      );
      assert.equal(
        fs.readdirSync(path.join(p, '.codex/skills')).length,
        expectedSkillCount,
        `T1-F2-01: Codex 技能数量必须为 ${expectedSkillCount}`
      );

      // T1-F2-02: dc-jiexufenxi & dc-analyze skill parity & frontmatter
      const cFenxi = parseSkillFrontmatter(path.join(p, '.cursor/skills/dc-jiexufenxi/SKILL.md'));
      const xFenxi = parseSkillFrontmatter(path.join(p, '.codex/skills/dc-jiexufenxi/SKILL.md'));
      assert.equal(cFenxi.raw, xFenxi.raw, 'T1-F2-02: Cursor/Codex dc-jiexufenxi SKILL.md 必须完全一致');
      assert.equal(cFenxi.name, 'dc-jiexufenxi', 'T1-F2-02: name 必须为 dc-jiexufenxi');
      assert.ok(cFenxi.description.includes('/dc-jiexufenxi') && cFenxi.description.includes('$dc-jiexufenxi'));
      assert.ok(cFenxi.body.includes('continue.mjs') && cFenxi.body.includes('analyze'));
      assert.ok(cFenxi.body.includes('推荐') && (cFenxi.body.includes('只读') || cFenxi.body.includes('不改')));
      const cAnalyze = parseSkillFrontmatter(path.join(p, '.cursor/skills/dc-analyze/SKILL.md'));
      assert.equal(cAnalyze.name, 'dc-analyze', 'T1-F2-02: 英文变体 name 必须为 dc-analyze');

      // T1-F2-03: dc-jiexukaifa & dc-takeover skill parity & frontmatter
      const cKaifa = parseSkillFrontmatter(path.join(p, '.cursor/skills/dc-jiexukaifa/SKILL.md'));
      const xKaifa = parseSkillFrontmatter(path.join(p, '.codex/skills/dc-jiexukaifa/SKILL.md'));
      assert.equal(cKaifa.raw, xKaifa.raw, 'T1-F2-03: Cursor/Codex dc-jiexukaifa SKILL.md 必须完全一致');
      assert.equal(cKaifa.name, 'dc-jiexukaifa', 'T1-F2-03: name 必须为 dc-jiexukaifa');
      assert.ok(cKaifa.description.includes('/dc-jiexukaifa') && cKaifa.description.includes('$dc-jiexukaifa'));
      assert.ok(cKaifa.body.includes('continue.mjs') && cKaifa.body.includes('takeover'));
      assert.ok(cKaifa.body.includes('接盘交底报告') && cKaifa.body.includes('specs/'));
      const cTakeover = parseSkillFrontmatter(path.join(p, '.cursor/skills/dc-takeover/SKILL.md'));
      assert.equal(cTakeover.name, 'dc-takeover', 'T1-F2-03: 英文变体 name 必须为 dc-takeover');

      // T1-F2-05: AGENTS.md, 00-auto-router, dev-coach.mdc
      const agentsMd = fs.readFileSync(path.join(p, 'AGENTS.md'), 'utf8');
      assert.ok(agentsMd.includes('dc-jiexufenxi') && agentsMd.includes('dc-jiexukaifa') && agentsMd.includes('continue.mjs'));
      const routerMd = fs.readFileSync(path.join(p, '.cursor/skills/00-auto-router/SKILL.md'), 'utf8');
      assert.ok(
        routerMd.includes('dc-jiexufenxi') &&
          routerMd.includes('dc-jiexukaifa') &&
          routerMd.includes('dc-tongbu') &&
          routerMd.includes('dc-sync')
      );
      const cursorRule = fs.readFileSync(path.join(p, '.cursor/rules/dev-coach.mdc'), 'utf8');
      assert.ok(/alwaysApply:\s*true/.test(cursorRule));

      // T1-F4-01: Cursor command files
      const cmdFenxiText = fs.readFileSync(path.join(p, '.cursor/commands/dc-jiexufenxi.md'), 'utf8');
      const cmdKaifaText = fs.readFileSync(path.join(p, '.cursor/commands/dc-jiexukaifa.md'), 'utf8');
      assert.ok(cmdFenxiText.includes('.cursor/skills/dc-jiexufenxi/SKILL.md'));
      assert.ok(cmdFenxiText.includes('严禁') || cmdFenxiText.includes('禁止'));
      assert.ok(cmdKaifaText.includes('.cursor/skills/dc-jiexukaifa/SKILL.md'));
      assert.ok(cmdKaifaText.includes('接盘交底报告') && cmdKaifaText.includes('隐身'));

      // T1-F4-02: SHA-256 parity vs source templates & qa-kit intact
      assert.equal(sha256File(kitPaths.cmdFenxi), sha256File(path.join(p, '.cursor/commands/dc-jiexufenxi.md')));
      assert.equal(sha256File(kitPaths.cmdKaifa), sha256File(path.join(p, '.cursor/commands/dc-jiexukaifa.md')));
      assert.equal(sha256File(kitPaths.skillFenxi), sha256File(path.join(p, '.cursor/skills/dc-jiexufenxi/SKILL.md')));
      assert.equal(sha256File(kitPaths.skillKaifa), sha256File(path.join(p, '.cursor/skills/dc-jiexukaifa/SKILL.md')));
      assert.ok(fs.existsSync(path.join(cloneSource, 'qa-kit/commands/dc-ceshijiaofu.md')));
      assert.ok(fs.existsSync(path.join(cloneSource, 'qa-kit/skills/dc-ceshijiaofu/SKILL.md')));

      // T1-F4-04: installed continue.mjs --help
      const helpOut = runContinue(path.join(p, '.dev-coach/scripts/continue.mjs'), ['--help'], p);
      for (const sub of ['analyze', 'takeover', 'mode', 'clean-check', 'shell-off']) {
        assert.ok(helpOut.includes(sub), `T1-F4-04: --help 缺少子命令 ${sub}`);
      }

      // T1-F4-03: doctor.mjs detects missing continuation command/skill
      const savedCmd = fs.readFileSync(path.join(p, '.cursor/commands/dc-jiexufenxi.md'));
      fs.rmSync(path.join(p, '.cursor/commands/dc-jiexufenxi.md'));
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], p, true);
      fs.writeFileSync(path.join(p, '.cursor/commands/dc-jiexufenxi.md'), savedCmd);
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], p);

      const savedCodexSkill = fs.readFileSync(path.join(p, '.codex/skills/dc-jiexukaifa/SKILL.md'));
      fs.rmSync(path.join(p, '.codex/skills/dc-jiexukaifa/SKILL.md'));
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], p, true);
      fs.writeFileSync(path.join(p, '.codex/skills/dc-jiexukaifa/SKILL.md'), savedCodexSkill);
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], p);

      const savedFirstCmd = fs.readFileSync(path.join(p, '.cursor/commands/dc-init.md'));
      fs.rmSync(path.join(p, '.cursor/commands/dc-init.md'));
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], p, true);
      fs.writeFileSync(path.join(p, '.cursor/commands/dc-init.md'), savedFirstCmd);

      const savedCodexManager = fs.readFileSync(path.join(p, '.codex/agents/coach-manager.toml'));
      fs.rmSync(path.join(p, '.codex/agents/coach-manager.toml'));
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], p, true);
      fs.writeFileSync(path.join(p, '.codex/agents/coach-manager.toml'), savedCodexManager);
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], p);
    }

    // T1-F2-04: single-adapter --agents cursor / codex
    {
      const pCur = path.join(t1Root, 'T1-F2-04-cursor');
      const pCod = path.join(t1Root, 'T1-F2-04-codex');
      fs.mkdirSync(pCur, { recursive: true });
      fs.mkdirSync(pCod, { recursive: true });
      run(process.execPath, [kitPaths.bootstrapScript, '--target', pCur, '--agents', 'cursor'], t1Root);
      assert.ok(fs.existsSync(path.join(pCur, '.cursor/commands/dc-init.md')));
      assert.ok(fs.existsSync(path.join(pCur, '.cursor/commands/dc-jiexufenxi.md')));
      assert.ok(fs.existsSync(path.join(pCur, '.cursor/commands/dc-jiexukaifa.md')));
      assert.ok(fs.existsSync(path.join(pCur, '.cursor/commands/dc-analyze.md')));
      assert.ok(fs.existsSync(path.join(pCur, '.cursor/commands/dc-takeover.md')));
      assert.ok(fs.existsSync(path.join(pCur, '.cursor/commands/dc-tongbu.md')));
      assert.ok(fs.existsSync(path.join(pCur, '.cursor/commands/dc-sync.md')));
      assert.equal(fs.readdirSync(path.join(pCur, '.cursor/commands')).length, 11);
      assert.ok(fs.existsSync(path.join(pCur, '.cursor/agents/coach-manager.md')));
      assert.ok(!fs.existsSync(path.join(pCur, '.codex')));
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], pCur);

      run(process.execPath, [kitPaths.bootstrapScript, '--target', pCod, '--agents', 'codex'], t1Root);
      assert.ok(fs.existsSync(path.join(pCod, '.codex/skills/dc-init/SKILL.md')));
      assert.ok(fs.existsSync(path.join(pCod, '.codex/skills/dc-jiexufenxi/SKILL.md')));
      assert.ok(fs.existsSync(path.join(pCod, '.codex/skills/dc-jiexukaifa/SKILL.md')));
      assert.ok(fs.existsSync(path.join(pCod, '.codex/skills/dc-analyze/SKILL.md')));
      assert.ok(fs.existsSync(path.join(pCod, '.codex/skills/dc-takeover/SKILL.md')));
      assert.ok(fs.existsSync(path.join(pCod, '.codex/skills/dc-tongbu/SKILL.md')));
      assert.ok(fs.existsSync(path.join(pCod, '.codex/skills/dc-sync/SKILL.md')));
      assert.equal(fs.readdirSync(path.join(pCod, '.codex/skills')).length, 20);
      assert.ok(fs.existsSync(path.join(pCod, '.codex/agents/coach-manager.toml')));
      assert.ok(!fs.existsSync(path.join(pCod, '.cursor')));
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], pCod);
    }

    // T1-F4-05 & T1-F13-01 & T1-F13-02: repo-check.mjs & qa-kit parity
    {
      run(process.execPath, [kitPaths.repoCheckScript], cloneSource);
      assert.ok(!fs.existsSync(path.join(cloneSource, 'qa-kit/adapters/codex-config.toml')));
    }
    console.log('✅ Tier 1 Group A (命令/技能/部署/体检校验) 通过');

    // --- Group B: continue.mjs analyze (Feature #1) ---
    {
      // T1-F1-01: bare remote URL analyze from neutral cwd
      const remoteBox = path.join(t1Root, 'T1-F1-remotes');
      const { bareUrl } = createBareRemoteFixture(remoteBox, 'demo-node', {
        branch: 'main',
        files: {
          'package.json': JSON.stringify({
            name: 'demo-node',
            scripts: { dev: 'node src/index.js', test: 'node -e "process.exit(0)"' },
          }),
          'src/index.js': 'console.log("demo");\n',
          'README.md': '# Demo Node\nSimple service.\n',
        },
      });
      const neutralCwd = path.join(t1Root, 'T1-F1-01-cwd');
      fs.mkdirSync(neutralCwd, { recursive: true });
      const res1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', bareUrl, '--json'], neutralCwd),
        'T1-F1-01'
      );
      trackCacheKey(createdCacheKeys, res1);
      assert.equal(res1.ok, true);
      assert.equal(res1.repoName, 'demo-node');
      assert.equal(res1.defaultBranch, 'main');
      assert.equal(res1.isGit, true);
      assert.equal(res1.hasCommits, true);
      assert.ok(res1.purpose && res1.techStack && res1.layout && res1.commands && res1.cacheKey);
      assert.deepEqual(fs.readdirSync(neutralCwd), [], 'T1-F1-01: analyze 严禁污染 cwd');

      // T1-F1-02: local Git repo read-only analyze
      const localGit = path.join(t1Root, 'T1-F1-02-local-git');
      createGitRepoFixture(localGit, {
        files: {
          'package.json': JSON.stringify({
            name: 'local-git',
            scripts: { build: 'node -e "process.exit(0)"', test: 'node -e "process.exit(0)"' },
          }),
          'src/main.js': 'export const ok = true;\n',
        },
      });
      const beforeSnap = snapshotTree(localGit, new Set(['.git']));
      const res2 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', localGit, '--json'], neutralCwd),
        'T1-F1-02'
      );
      trackCacheKey(createdCacheKeys, res2);
      assert.equal(res2.ok, true);
      assert.equal(res2.isGit, true);
      assert.equal(res2.hasCommits, true);
      assert.equal(res2.hasDirtyChanges, false);
      assert.equal(res2.hasTrackedAgents, false);
      assert.ok(res2.commands.build && res2.commands.test);
      assertSnapshotsEqual(beforeSnap, snapshotTree(localGit, new Set(['.git'])), 'T1-F1-02');
      assert.equal(runGit(['status', '--porcelain'], localGit).trim(), '');

      // T1-F1-03: local non-Git Python folder
      const legacyPy = path.join(t1Root, 'T1-F1-03-legacy-py');
      fs.mkdirSync(legacyPy, { recursive: true });
      writeTreeFiles(legacyPy, {
        'app.py': 'print("hello")\n',
        'requirements.txt': 'flask==3.0.0\n',
        'README.md': '# Legacy Portal\nPython app.\n',
      });
      const beforePy = snapshotTree(legacyPy);
      const res3 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', legacyPy, '--json'], neutralCwd),
        'T1-F1-03'
      );
      trackCacheKey(createdCacheKeys, res3);
      assert.equal(res3.ok, true);
      assert.equal(res3.isGit, false);
      assert.equal(res3.hasCommits, false);
      assert.equal(res3.hasDirtyChanges, false);
      assert.equal(res3.hasTrackedAgents, false);
      assert.ok(!fs.existsSync(path.join(legacyPy, '.git')), 'T1-F1-03: analyze 不得初始化 .git');
      assert.ok(JSON.stringify(res3.techStack).toLowerCase().includes('python'));
      assertSnapshotsEqual(beforePy, snapshotTree(legacyPy), 'T1-F1-03');

      // T1-F1-04: local Git repo with tracked AGENTS.md
      const trackedAgentsRepo = path.join(t1Root, 'T1-F1-04-tracked-agents');
      createGitRepoFixture(trackedAgentsRepo, {
        files: {
          'AGENTS.md': '# Team Rules\nDo not alter.\n',
          '.gitignore': 'node_modules/\n',
          'index.js': 'console.log(1);\n',
        },
      });
      const origAgentsHash = sha256File(path.join(trackedAgentsRepo, 'AGENTS.md'));
      const origIgnoreHash = sha256File(path.join(trackedAgentsRepo, '.gitignore'));
      const res4 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', trackedAgentsRepo, '--json'], neutralCwd),
        'T1-F1-04'
      );
      trackCacheKey(createdCacheKeys, res4);
      assert.equal(res4.ok, true);
      assert.equal(res4.hasTrackedAgents, true);
      assert.equal(res4.repoName, 'T1-F1-04-tracked-agents');
      assert.equal(sha256File(path.join(trackedAgentsRepo, 'AGENTS.md')), origAgentsHash);
      assert.equal(sha256File(path.join(trackedAgentsRepo, '.gitignore')), origIgnoreHash);
      assert.equal(runGit(['status', '--porcelain'], trackedAgentsRepo).trim(), '');

      // T1-F1-05: gapped app + --direction + external cache
      const gappedApp = path.join(t1Root, 'T1-F1-05-gapped');
      createGitRepoFixture(gappedApp, {
        files: {
          'package.json': JSON.stringify({
            name: 'gapped-app',
            scripts: { test: 'node -e "process.exit(1)"' },
            dependencies: { 'fake-pkg': '^1.0.0' },
          }),
          '.env.example': 'API_KEY=demo\n',
        },
      });
      const beforeGapped = snapshotTree(gappedApp, new Set(['.git']));
      const res5 = parseJsonStrict(
        runContinue(
          kitPaths.continueScript,
          ['analyze', '--source', gappedApp, '--direction', '补充导出CSV功能', '--json'],
          neutralCwd
        ),
        'T1-F1-05'
      );
      trackCacheKey(createdCacheKeys, res5);
      assert.equal(res5.ok, true);
      assert.ok(Array.isArray(res5.envGaps) && res5.envGaps.length > 0, 'T1-F1-05: 必须识别 envGaps');
      assert.ok(Array.isArray(res5.existingIssues), 'T1-F1-05: 必须返回 existingIssues');
      assert.ok(Array.isArray(res5.suggestedDirections) && res5.suggestedDirections.length > 0);
      const cacheDir = path.join(os.tmpdir(), 'dev-coach-continue-cache');
      assert.ok(fs.existsSync(path.join(cacheDir, `${res5.cacheKey}.json`)), 'T1-F1-05: 必须写入外部缓存文件');
      assertSnapshotsEqual(beforeGapped, snapshotTree(gappedApp, new Set(['.git'])), 'T1-F1-05');

      // T1-F1-06: plain-text analyze output (both local Git and bare remote URL)
      for (const [label, src] of [
        ['localGit', localGit],
        ['bareRemote', bareUrl],
      ]) {
        const plainOut = runContinue(kitPaths.continueScript, ['analyze', '--source', src], neutralCwd);
        assert.ok(plainOut.includes('用途'), `T1-F1-06 (${label}): 纯文本输出缺少 "用途"`);
        assert.ok(plainOut.includes('技术栈'), `T1-F1-06 (${label}): 纯文本输出缺少 "技术栈"`);
        assert.match(plainOut, /(命令|启动|测试)/, `T1-F1-06 (${label}): 纯文本输出缺少命令/启动/测试信息`);
      }
      assertSnapshotsEqual(beforeSnap, snapshotTree(localGit, new Set(['.git'])), 'T1-F1-06');
      assert.deepEqual(fs.readdirSync(neutralCwd), [], 'T1-F1-06: plain analyze 严禁污染 cwd');
    }
    console.log('✅ Tier 1 Group B (analyze 只读探测) 通过');

    // --- Group C: takeover Dual-Entry Acquire & Attach (Feature #3) ---
    {
      const remoteRoot = path.join(t1Root, 'T1-F3-remotes');
      const { bareUrl } = createBareRemoteFixture(remoteRoot, 'my-service', {
        branch: 'main',
        files: {
          'package.json': JSON.stringify({ name: 'my-service', scripts: { test: 'node -e "process.exit(0)"' } }),
          'src/server.js': 'console.log("service");\n',
        },
      });

      // T1-F3-01: --base-dir
      const ws1 = path.join(t1Root, 'T1-F3-01-ws');
      fs.mkdirSync(ws1, { recursive: true });
      const tk1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', bareUrl, '--base-dir', ws1, '--json'], t1Root),
        'T1-F3-01'
      );
      assert.equal(tk1.ok, true);
      assert.equal(path.resolve(tk1.targetDir), path.resolve(path.join(ws1, 'my-service')));
      assert.equal(tk1.mode, 'stealth');
      assert.equal(tk1.gitStatusClean, true);
      assert.ok(fs.existsSync(path.join(ws1, 'my-service', 'src/server.js')));
      assertStealthKitCleanInGitStatus(path.join(ws1, 'my-service'));

      // T1-F3-02: cwd default base-dir
      const ws2 = path.join(t1Root, 'T1-F3-02-ws');
      fs.mkdirSync(ws2, { recursive: true });
      const tk2 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', bareUrl, '--json'], ws2),
        'T1-F3-02'
      );
      assert.equal(tk2.ok, true);
      assert.equal(path.resolve(tk2.targetDir), path.resolve(path.join(ws2, 'my-service')));

      // T1-F3-03: explicit nested --target
      const ws3 = path.join(t1Root, 'T1-F3-03-cwd');
      fs.mkdirSync(ws3, { recursive: true });
      const explicitTarget = path.join(t1Root, 'T1-F3-03-custom', 'nested', 'app-target');
      const tk3 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', bareUrl, '--target', explicitTarget, '--json'], ws3),
        'T1-F3-03'
      );
      assert.equal(tk3.ok, true);
      assert.equal(path.resolve(tk3.targetDir), path.resolve(explicitTarget));
      assert.ok(fs.existsSync(path.join(explicitTarget, 'src/server.js')));
      assert.ok(!fs.existsSync(path.join(ws3, 'my-service')));

      // T1-F3-04: local existing Git repo
      const localRepo = path.join(t1Root, 'T1-F3-04-local');
      createGitRepoFixture(localRepo, {
        files: { 'src/app.js': 'export const v = 1;\n' },
      });
      const tk4 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', localRepo, '--json'], t1Root),
        'T1-F3-04'
      );
      assert.equal(tk4.ok, true);
      assert.equal(path.resolve(tk4.targetDir), path.resolve(localRepo));
      assert.equal(fs.readFileSync(path.join(localRepo, 'src/app.js'), 'utf8'), 'export const v = 1;\n');
      assert.equal(tk4.gitStatusClean, true);

      // T1-F3-05: local non-Git folder
      const plainFolder = path.join(t1Root, 'T1-F3-05-plain');
      fs.mkdirSync(plainFolder, { recursive: true });
      writeTreeFiles(plainFolder, {
        'index.html': '<h1>Hi</h1>\n',
        'app.js': 'console.log("plain");\n',
      });
      const h1 = sha256File(path.join(plainFolder, 'index.html'));
      const h2 = sha256File(path.join(plainFolder, 'app.js'));
      const tk5 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', plainFolder, '--json'], t1Root),
        'T1-F3-05'
      );
      assert.equal(tk5.ok, true);
      assert.ok(fs.existsSync(path.join(plainFolder, '.git')));
      assert.equal(sha256File(path.join(plainFolder, 'index.html')), h1);
      assert.equal(sha256File(path.join(plainFolder, 'app.js')), h2);
      assert.equal(tk5.gitStatusClean, true);

      // T1-F3-06: tracked AGENTS.md & .gitignore preserved
      const trackedRepo = path.join(t1Root, 'T1-F3-06-tracked');
      createGitRepoFixture(trackedRepo, {
        files: {
          'AGENTS.md': '# Orig\nKeep intact.\n',
          '.gitignore': 'node_modules/\n',
          'app.js': 'console.log(1);\n',
        },
      });
      const origA = sha256File(path.join(trackedRepo, 'AGENTS.md'));
      const origG = sha256File(path.join(trackedRepo, '.gitignore'));
      const tk6 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', trackedRepo, '--json'], t1Root),
        'T1-F3-06'
      );
      assert.equal(tk6.ok, true);
      assert.equal(tk6.trackedAgentsPreserved, true);
      assert.equal(sha256File(path.join(trackedRepo, 'AGENTS.md')), origA);
      assert.equal(sha256File(path.join(trackedRepo, '.gitignore')), origG);
      assertStealthKitCleanInGitStatus(trackedRepo);

      // T1-F3-07: takeover --source <localDir> --target <otherDir> (copies to target, leaves source intact)
      const localSrc = path.join(t1Root, 'T1-F3-07-local-src');
      const localTarget = path.join(t1Root, 'T1-F3-07-other-target');
      createGitRepoFixture(localSrc, {
        files: {
          'src/app.js': 'export const localCopy = true;\n',
          'README.md': '# Local Source\n',
        },
      });
      const localSrcBefore = snapshotTree(localSrc, new Set(['.git']));
      const tk7 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', localSrc, '--target', localTarget, '--json'], t1Root),
        'T1-F3-07'
      );
      assert.equal(tk7.ok, true);
      assert.equal(path.resolve(tk7.targetDir), path.resolve(localTarget));
      assert.ok(fs.existsSync(path.join(localTarget, 'src/app.js')));
      assert.ok(fs.existsSync(path.join(localTarget, '.dev-coach/reports/takeover-report.md')));
      assert.ok(runGit(['rev-parse', '--verify', 'refs/tags/devcoach-orig-snapshot'], localTarget).trim());
      assert.ok(runGit(['symbolic-ref', '--short', 'HEAD'], localTarget).trim().startsWith('devcoach/continue-'));
      assertStealthKitCleanInGitStatus(localTarget);
      assertSnapshotsEqual(localSrcBefore, snapshotTree(localSrc, new Set(['.git'])), 'T1-F3-07-src-intact');
      assert.ok(!fs.existsSync(path.join(localSrc, '.dev-coach')), 'T1-F3-07: 指定 --target 时不得修改原 --source 目录');
      assert.equal(runGit(['status', '--porcelain'], localSrc).trim(), '');
    }
    console.log('✅ Tier 1 Group C (takeover 双入口获取与接管) 通过');

    // --- Group D: Original Snapshot & Isolated Working Branch (Feature #5) ---
    {
      // T1-F5-01: main branch SHA0
      const r1 = path.join(t1Root, 'T1-F5-01');
      const { headSha: sha0 } = createGitRepoFixture(r1, { branch: 'main', files: { 'a.txt': 'v0\n' } });
      const res1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', r1, '--json'], t1Root),
        'T1-F5-01'
      );
      assert.equal(res1.snapshotTag, 'devcoach-orig-snapshot');
      assert.equal(res1.originalBranch, 'main');
      assert.ok(res1.workingBranch.startsWith('devcoach/continue-'));
      assert.equal(runGit(['rev-parse', 'devcoach-orig-snapshot'], r1).trim(), sha0);
      assert.equal(runGit(['rev-parse', 'main'], r1).trim(), sha0);
      assert.equal(runGit(['symbolic-ref', '--short', 'HEAD'], r1).trim(), res1.workingBranch);

      // T1-F5-02: master default branch
      const r2 = path.join(t1Root, 'T1-F5-02');
      const { headSha: shaM } = createGitRepoFixture(r2, { branch: 'master', files: { 'm.txt': 'm\n' } });
      const res2 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', r2, '--json'], t1Root),
        'T1-F5-02'
      );
      assert.equal(res2.originalBranch, 'master');
      assert.equal(runGit(['rev-parse', 'master'], r2).trim(), shaM);
      assert.ok(runGit(['symbolic-ref', '--short', 'HEAD'], r2).trim().startsWith('devcoach/continue-'));

      // T1-F5-03: non-Git folder snapshot tree check
      const r3 = path.join(t1Root, 'T1-F5-03');
      fs.mkdirSync(r3, { recursive: true });
      writeTreeFiles(r3, { 'a.txt': 'alpha\n', 'b.txt': 'beta\n' });
      const res3 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', r3, '--json'], t1Root),
        'T1-F5-03'
      );
      assert.equal(runGit(['show', `${res3.snapshotTag}:a.txt`], r3), 'alpha\n');
      assert.equal(runGit(['show', `${res3.snapshotTag}:b.txt`], r3), 'beta\n');
      assert.notEqual(res3.workingBranch, res3.originalBranch);

      // T1-F5-04: new commit only on workingBranch, main & snapshot untouched
      fs.writeFileSync(path.join(r1, 'a.txt'), 'v1\n', 'utf8');
      runGit(['add', 'a.txt'], r1);
      runGit(['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'feat'], r1);
      assert.equal(runGit(['rev-parse', 'main'], r1).trim(), sha0);
      assert.equal(runGit(['rev-parse', 'devcoach-orig-snapshot'], r1).trim(), sha0);
      const diffText = runGit(['diff', '--name-only', 'devcoach-orig-snapshot..HEAD'], r1).trim();
      assert.equal(diffText, 'a.txt');

      // T1-F5-05: dirty repo preserved
      const r5 = path.join(t1Root, 'T1-F5-05');
      const { headSha: sha5 } = createGitRepoFixture(r5, {
        branch: 'main',
        files: { 'src/app.js': 'orig\n' },
        dirtyFiles: { 'src/app.js': 'user-dirty-edit\n' },
        untrackedFiles: { 'notes.txt': 'user-untracked\n' },
      });
      const res5 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', r5, '--json'], t1Root),
        'T1-F5-05'
      );
      assert.equal(runGit(['rev-parse', 'devcoach-orig-snapshot'], r5).trim(), sha5);
      assert.ok(res5.workingBranch.startsWith('devcoach/continue-'));
      assert.equal(normLf(fs.readFileSync(path.join(r5, 'src/app.js'), 'utf8')), 'user-dirty-edit\n');
      assert.equal(normLf(fs.readFileSync(path.join(r5, 'notes.txt'), 'utf8')), 'user-untracked\n');
      assertStealthKitCleanInGitStatus(r5, ['src/app.js', 'notes.txt']);
    }
    console.log('✅ Tier 1 Group D (原始底片快照与独立工作分支) 通过');

    // --- Group E: Baseline Probe & Usable Specs (Features #6, #7) ---
    {
      // T1-F6-01: passing test probe
      const p1 = path.join(t1Root, 'T1-F6-01');
      createGitRepoFixture(p1, {
        files: { 'package.json': JSON.stringify({ name: 'p1', scripts: { test: 'node -e "process.exit(0)"' } }) },
      });
      const r1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', p1, '--json'], t1Root),
        'T1-F6-01'
      );
      assert.ok(r1.baselineProbe && typeof r1.baselineProbe === 'object');
      assert.notEqual(r1.baselineProbe.skipped, true, 'T1-F6-01: 默认不应跳过 baselineProbe');
      assert.notEqual(r1.baselineProbe.status, 'failed', 'T1-F6-01: 通过的 test 不应标记 failed');

      // T1-F6-02: failing test probe does not crash takeover
      const p2 = path.join(t1Root, 'T1-F6-02');
      createGitRepoFixture(p2, {
        files: {
          'package.json': JSON.stringify({
            name: 'p2',
            scripts: { test: 'node -e "console.error(\'boom\'); process.exit(1)"' },
          }),
        },
      });
      const r2 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', p2, '--json'], t1Root),
        'T1-F6-02'
      );
      assert.equal(r2.ok, true);
      const report2 = fs.readFileSync(path.join(p2, '.dev-coach/reports/takeover-report.md'), 'utf8');
      assert.ok(report2.includes('失败') || report2.includes('boom') || report2.includes('未通过'));

      // T1-F6-03: .env.example gap
      const p3 = path.join(t1Root, 'T1-F6-03');
      createGitRepoFixture(p3, {
        files: { '.env.example': 'API_KEY=\n', 'index.js': 'console.log(1);\n' },
      });
      const r3 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', p3, '--json'], t1Root),
        'T1-F6-03'
      );
      const report3 = fs.readFileSync(path.join(p3, '.dev-coach/reports/takeover-report.md'), 'utf8');
      assert.ok(
        JSON.stringify(r3.baselineProbe).includes('.env') || report3.includes('.env') || report3.includes('API_KEY'),
        'T1-F6-03: 必须记录 .env 缺失缺口'
      );

      // T1-F6-04: --skip-probe skips execution
      const p4 = path.join(t1Root, 'T1-F6-04');
      createGitRepoFixture(p4, {
        files: {
          'package.json': JSON.stringify({
            name: 'p4',
            scripts: {
              test: 'node -e "require(\'node:fs\').writeFileSync(\'probe-ran.txt\', \'1\')"',
            },
          }),
        },
      });
      const r4 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', p4, '--skip-probe', '--json'], t1Root),
        'T1-F6-04'
      );
      assert.equal(r4.ok, true);
      assert.ok(!fs.existsSync(path.join(p4, 'probe-ran.txt')), 'T1-F6-04: --skip-probe 不得运行测试脚本');

      // T1-F6-05: build + test both probed
      const p5 = path.join(t1Root, 'T1-F6-05');
      createGitRepoFixture(p5, {
        files: {
          'package.json': JSON.stringify({
            name: 'p5',
            scripts: {
              build: 'node -e "require(\'node:fs\').writeFileSync(\'b.tmp\', \'1\'); process.exit(0)"',
              test: 'node -e "process.exit(0)"',
            },
          }),
        },
      });
      const r5 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', p5, '--json'], t1Root),
        'T1-F6-05'
      );
      assert.equal(r5.ok, true);
      assert.ok(r5.baselineProbe && typeof r5.baselineProbe === 'object');
      assert.notEqual(r5.baselineProbe.skipped, true, 'T1-F6-05: 默认不应跳过 baselineProbe');
      assert.notEqual(r5.baselineProbe.status, 'failed', 'T1-F6-05: build 与 test 均通过时 status 不应为 failed');
      assert.ok(
        Array.isArray(r5.baselineProbe.executed) && r5.baselineProbe.executed.length === 2,
        'T1-F6-05: 应执行 build 与 test 共 2 个探测命令'
      );
      assert.ok(fs.existsSync(path.join(p5, 'b.tmp')), 'T1-F6-05: build 探测命令必须实际执行并生成 b.tmp');
      fs.rmSync(path.join(p5, 'b.tmp'), { force: true });

      // T1-F7-01..05: specs/ conversion & spec-check.mjs gate
      const p7 = path.join(t1Root, 'T1-F7');
      createGitRepoFixture(p7, {
        files: {
          'package.json': JSON.stringify({ name: 'search-app', scripts: { test: 'node -e "process.exit(0)"' } }),
          'src/index.js': 'console.log("search");\n',
        },
      });
      runContinue(
        kitPaths.continueScript,
        ['takeover', '--source', p7, '--direction', '修复登录超时并补单元测试', '--json'],
        t1Root
      );
      const specRes = parseJsonStrict(run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--json'], p7), 'T1-F7-01');
      assert.equal(specRes.ok, true);
      assert.ok(fs.existsSync(path.join(p7, 'specs/project.md')));
      assert.ok(fs.readdirSync(path.join(p7, 'specs/current')).length >= 1);
      assert.ok(fs.existsSync(path.join(p7, 'specs/archive')));
      assert.ok(specRes.features.length >= 1);

      // T1-F7-02: --require-approved blocks initially
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--require-approved'], p7, true);

      // T1-F7-03: sequential approval (brief -> prototype -> architecture -> milestone) unlocks --require-approved
      const slug = specRes.features[0].slug;
      const specDir = path.join(p7, 'specs/active', slug);
      for (const reqSpec of ['brief.md', 'prototype.md', 'architecture.md', 'milestone.md', 'plan.md', 'changes.md']) {
        assert.ok(fs.existsSync(path.join(specDir, reqSpec)), `T1-F7-01: takeover 缺少 ${reqSpec}`);
      }
      const approveSpecFile = (filename) => {
        const fp = path.join(specDir, filename);
        const raw = fs.readFileSync(fp, 'utf8');
        fs.writeFileSync(fp, raw.replace(/(?:状态\s*[:：]\s*\S+|status\s*:\s*\S+)/im, '状态: 已确认'), 'utf8');
        return raw;
      };
      const briefRaw = approveSpecFile('brief.md');
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', slug, '--stage', 'brief'], p7);
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--require-approved'], p7, true);

      approveSpecFile('prototype.md');
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', slug, '--stage', 'prototype'], p7);
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--require-approved'], p7, true);

      approveSpecFile('architecture.md');
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', slug, '--stage', 'architecture'], p7);
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--require-approved'], p7, true);

      approveSpecFile('milestone.md');
      const approvedJson = parseJsonStrict(
        run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--require-approved', '--json'], p7),
        'T1-F7-03'
      );
      assert.equal(approvedJson.ok, true);
      assert.equal(approvedJson.features[0].approved, true);
      assert.equal(approvedJson.features[0].gates.apply, true);
      assert.ok(approvedJson.features[0].tasks.total >= 1);

      // T1-F7-04: direction & project info present
      const planRaw = fs.readFileSync(path.join(p7, 'specs/active', slug, 'plan.md'), 'utf8');
      const projRaw = fs.readFileSync(path.join(p7, 'specs/project.md'), 'utf8');
      assert.ok(briefRaw.includes('修复登录超时') || planRaw.includes('修复登录超时'));
      assert.ok(/-\s*\[\s\]\s+/.test(planRaw));
      assert.ok(projRaw.includes('search-app') || projRaw.includes('T1-F7'));

      // T1-F7-05: git status clean in stealth mode
      assertStealthKitCleanInGitStatus(p7);
    }
    console.log('✅ Tier 1 Group E (基线探测与可用规格转化) 通过');

    // --- Group F: Plain-Chinese 《接盘交底报告》 (Feature #8) ---
    {
      const p = path.join(t1Root, 'T1-F8-01');
      createGitRepoFixture(p, {
        files: {
          'package.json': JSON.stringify({ name: 'report-app', scripts: { test: 'node -e "process.exit(1)"' } }),
          'README.md': '# Report App\nInventory tool.\n',
          '.env.example': 'SECRET_KEY=\n',
          'src/main.js': 'console.log(1);\n',
        },
        dirtyFiles: { 'src/main.js': 'console.log(2);\n' },
      });
      const res = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', p, '--json'], t1Root),
        'T1-F8-01'
      );
      const reportFile = path.isAbsolute(res.reportPath) ? res.reportPath : path.join(p, res.reportPath);
      assert.ok(fs.existsSync(reportFile), 'T1-F8-01: 交底报告必须存在');
      const reportText = fs.readFileSync(reportFile, 'utf8');
      assert.ok(reportText.trim().length > 50);
      assertStealthKitCleanInGitStatus(p, ['src/main.js']);

      // T1-F8-02 & T1-F8-03: required sections & issue split
      for (const kw of ['用途', '技术栈', '目录', '启动', '环境缺口', '基线', '原项目', '后续', '快照', '分支', '下一步']) {
        assert.ok(reportText.includes(kw), `T1-F8-02: 交底报告缺少关键内容 "${kw}"`);
      }
      assert.ok(reportText.includes('src/main.js'), 'T1-F8-03: 交底报告应记录原项目未提交脏文件');

      // T1-F8-04: plain stdout summary without --json
      const p4 = path.join(t1Root, 'T1-F8-04');
      createGitRepoFixture(p4, { files: { 'index.js': 'console.log(1);\n' } });
      const plainTakeover = runContinue(kitPaths.continueScript, ['takeover', '--source', p4], t1Root);
      assert.ok(plainTakeover.includes('devcoach-orig-snapshot'));
      assert.ok(plainTakeover.includes('devcoach/continue-'));
      assert.ok(plainTakeover.includes('takeover-report.md'));

      // T1-F8-05: --skip-probe report honesty
      const p5 = path.join(t1Root, 'T1-F8-05');
      createGitRepoFixture(p5, {
        files: { 'package.json': JSON.stringify({ name: 'skip', scripts: { test: 'node -e "process.exit(0)"' } }) },
      });
      runContinue(kitPaths.continueScript, ['takeover', '--source', p5, '--skip-probe', '--json'], t1Root);
      const r5Text = fs.readFileSync(path.join(p5, '.dev-coach/reports/takeover-report.md'), 'utf8');
      assert.ok(r5Text.includes('跳过') || r5Text.includes('未执行'), 'T1-F8-05: 跳过试跑时报告必须如实说明');
    }
    console.log('✅ Tier 1 Group F (白话《接盘交底报告》) 通过');

    // --- Group G: Default Stealth Hosting (Feature #9) ---
    {
      const p = path.join(t1Root, 'T1-F9');
      createGitRepoFixture(p, {
        files: {
          'AGENTS.md': '# Original Team AGENTS\nKeep untouched.\n',
          '.gitignore': 'dist/\n*.log\n',
          'app.js': 'console.log("hi");\n',
        },
      });
      const origIgnore = sha256File(path.join(p, '.gitignore'));
      const origAgents = sha256File(path.join(p, 'AGENTS.md'));

      const res = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', p, '--json'], t1Root),
        'T1-F9-01'
      );
      assert.equal(res.gitStatusClean, true);
      assertStealthKitCleanInGitStatus(p);
      assert.equal(sha256File(path.join(p, '.gitignore')), origIgnore, 'T1-F9-02: .gitignore 不得被改动');
      assert.equal(runGit(['diff', '.gitignore'], p).trim(), '');
      assert.equal(sha256File(path.join(p, 'AGENTS.md')), origAgents, 'T1-F9-03: 已跟踪 AGENTS.md 不得被改动');
      assert.equal(runGit(['diff', 'AGENTS.md'], p).trim(), '');
      assert.equal(res.trackedAgentsPreserved, true);
      assert.ok(fs.existsSync(path.join(p, '.dev-coach/AGENTS.dev-coach.md')));
      const stealthAgents = fs.readFileSync(path.join(p, '.dev-coach/AGENTS.dev-coach.md'), 'utf8');
      assert.ok(stealthAgents.includes('dev-coach:start') && stealthAgents.includes('qa-coach:start'));

      // T1-F9-04: .git/info/exclude markers
      const excludeText = fs.readFileSync(path.join(p, '.git/info/exclude'), 'utf8');
      assert.ok(excludeText.includes('# dev-coach-stealth:start') && excludeText.includes('# dev-coach-stealth:end'));
      for (const item of ['.dev-coach/', '.cursor/', '.codex/', 'specs/', 'qa/', '.dev-coach-tmp/']) {
        assert.ok(excludeText.includes(item), `T1-F9-04: .git/info/exclude 缺少 ${item}`);
      }

      // T1-F9-05: continue-state.json fields
      const cState = JSON.parse(fs.readFileSync(path.join(p, '.dev-coach/continue-state.json'), 'utf8'));
      assert.equal(cState.mode, 'stealth');
      assert.equal(cState.snapshotTag, 'devcoach-orig-snapshot');
      assert.ok(cState.originalBranch && cState.workingBranch);
      assert.ok('trackedAgents' in cState && 'preExistingDirtyFiles' in cState && 'createdFiles' in cState);

      // Regression check: assertStealthKitCleanInGitStatus catches leading-space ' M AGENTS.md' on line 0
      const pStatusCheck = path.join(t1Root, 'T1-F9-status-leading-space');
      createGitRepoFixture(pStatusCheck, {
        files: { 'AGENTS.md': '# Orig\n', 'user.js': 'const a = 1;\n' },
        dirtyFiles: { 'AGENTS.md': '# Modified\n', 'user.js': 'const a = 2;\n' },
      });
      assert.throws(
        () => assertStealthKitCleanInGitStatus(pStatusCheck, ['user.js']),
        /AGENTS\.md/,
        'assertStealthKitCleanInGitStatus 必须捕获首行前导空格修改的 AGENTS.md'
      );
    }
    console.log('✅ Tier 1 Group G (本机隐身托管) 通过');

    // --- Group H: Mode Switching (Feature #10) ---
    {
      // T1-F10-01: stealth -> managed without pre-existing AGENTS.md
      const p1 = path.join(t1Root, 'T1-F10-01');
      createGitRepoFixture(p1, { files: { 'index.js': 'console.log(1);\n' } });
      runContinue(kitPaths.continueScript, ['takeover', '--source', p1, '--json'], t1Root);
      const m1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['mode', '--target', p1, '--set', 'managed', '--json'], t1Root),
        'T1-F10-01'
      );
      assert.equal(m1.ok, true);
      assert.equal(m1.mode, 'managed');
      const agents1 = fs.readFileSync(path.join(p1, 'AGENTS.md'), 'utf8');
      assert.ok(agents1.includes('<!-- dev-coach:start -->') && agents1.includes('<!-- qa-coach:start -->'));
      const excl1 = fs.readFileSync(path.join(p1, '.git/info/exclude'), 'utf8');
      assert.ok(!excl1.includes('# dev-coach-stealth:start'));
      assert.equal(JSON.parse(fs.readFileSync(path.join(p1, '.dev-coach/continue-state.json'), 'utf8')).mode, 'managed');

      // T1-F10-02 & T1-F10-03: tracked AGENTS.md stealth -> managed -> stealth
      const p2 = path.join(t1Root, 'T1-F10-02');
      createGitRepoFixture(p2, { files: { 'AGENTS.md': '# Keep Me\nTeam rule.\n', 'app.js': '1\n' } });
      const origHash2 = sha256File(path.join(p2, 'AGENTS.md'));
      runContinue(kitPaths.continueScript, ['takeover', '--source', p2, '--json'], t1Root);
      const m2 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['mode', '--target', p2, '--set', 'managed', '--json'], t1Root),
        'T1-F10-02'
      );
      assert.equal(m2.mode, 'managed');
      const agents2 = fs.readFileSync(path.join(p2, 'AGENTS.md'), 'utf8');
      assert.ok(agents2.includes('# Keep Me') && agents2.includes('<!-- dev-coach:start -->') && agents2.includes('<!-- qa-coach:start -->'));

      const m3 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['mode', '--target', p2, '--set', 'stealth', '--json'], t1Root),
        'T1-F10-03'
      );
      assert.equal(m3.mode, 'stealth');
      assert.equal(sha256File(path.join(p2, 'AGENTS.md')), origHash2, 'T1-F10-03: 切回隐身模式后 AGENTS.md 必须字节还原');
      assert.ok(fs.existsSync(path.join(p2, '.dev-coach/AGENTS.dev-coach.md')));
      assert.ok(fs.readFileSync(path.join(p2, '.git/info/exclude'), 'utf8').includes('# dev-coach-stealth:start'));
      assertStealthKitCleanInGitStatus(p2);

      // T1-F10-04: positional mode syntax & T1-F10-05: idempotent stealth
      const m4a = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['mode', '--target', p1, 'stealth', '--json'], t1Root),
        'T1-F10-04-stealth'
      );
      assert.equal(m4a.mode, 'stealth');
      const m4b = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['mode', '--target', p1, 'managed', '--json'], t1Root),
        'T1-F10-04-managed'
      );
      assert.equal(m4b.mode, 'managed');
      const m5a = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['mode', '--target', p2, '--set', 'stealth', '--json'], t1Root),
        'T1-F10-05'
      );
      assert.equal(m5a.mode, 'stealth');
      const exclCount = fs.readFileSync(path.join(p2, '.git/info/exclude'), 'utf8').split('# dev-coach-stealth:start').length - 1;
      assert.equal(exclCount, 1, 'T1-F10-05: 重复切 stealth 不得产生重复 exclude 块');
    }
    console.log('✅ Tier 1 Group H (隐身/完整纳管模式切换) 通过');

    // --- Group I: clean-check & shell-off (Feature #11) ---
    {
      // T1-F11A-01: untouched repo passes clean-check
      const cleanRepo = path.join(t1Root, 'T1-F11A-01');
      createGitRepoFixture(cleanRepo, { files: { 'main.js': 'console.log(0);\n' } });
      const cc1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', cleanRepo, '--json'], t1Root),
        'T1-F11A-01'
      );
      assert.equal(cc1.ok, true);
      assert.equal(cc1.clean, true);
      assert.deepEqual(cc1.findings, []);

      // T1-F11A-02: stealth repo fails clean-check with findings
      const dirtyKitRepo = path.join(t1Root, 'T1-F11A-02');
      createGitRepoFixture(dirtyKitRepo, { files: { 'main.js': 'console.log(0);\n' } });
      runContinue(kitPaths.continueScript, ['takeover', '--source', dirtyKitRepo, '--json'], t1Root);
      const cc2Text = runContinue(
        kitPaths.continueScript,
        ['clean-check', '--target', dirtyKitRepo, '--json'],
        t1Root,
        { expectFailure: true }
      );
      const cc2 = parseJsonStrict(cc2Text, 'T1-F11A-02');
      assert.equal(cc2.ok, false);
      assert.equal(cc2.clean, false);
      assert.ok(Array.isArray(cc2.findings) && cc2.findings.length >= 4);
      const cc2Plain = runContinue(kitPaths.continueScript, ['clean-check', '--target', dirtyKitRepo], t1Root, {
        expectFailure: true,
      });
      assert.ok(cc2Plain.includes('.dev-coach'));

      // T1-F11A-03: ONLY AGENTS.md marker
      const rAgents = path.join(t1Root, 'T1-F11A-03');
      createGitRepoFixture(rAgents, { files: { 'AGENTS.md': '# X\n<!-- dev-coach:start -->\nhi\n<!-- dev-coach:end -->\n' } });
      const cc3 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', rAgents, '--json'], t1Root, { expectFailure: true }),
        'T1-F11A-03'
      );
      assert.equal(cc3.clean, false);
      assert.ok(JSON.stringify(cc3.findings).includes('AGENTS.md'));

      // T1-F11A-04: ONLY .git/info/exclude marker / runtime exclude rules
      const rExcl = path.join(t1Root, 'T1-F11A-04');
      createGitRepoFixture(rExcl, {
        files: { 'a.js': '1\n' },
        excludeLines: [
          '# dev-coach-stealth:start',
          '.dev-coach/',
          '# dev-coach-stealth:end',
          '.dev-coach/config.json',
          '.dev-coach/milestone-progress.json',
        ],
      });
      const cc4 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', rExcl, '--json'], t1Root, { expectFailure: true }),
        'T1-F11A-04'
      );
      assert.equal(cc4.clean, false);
      const cc4Str = JSON.stringify(cc4.findings);
      assert.ok(cc4Str.includes('exclude'));
      assert.ok(cc4Str.includes('config.json') && cc4Str.includes('milestone-progress.json'));

      // T1-F11A-04b: ONLY leftover prototype/architecture/milestone spec files without .dev-coach
      const rSpecsLeft = path.join(t1Root, 'T1-F11A-04b');
      createGitRepoFixture(rSpecsLeft, { files: { 'a.js': '1\n' } });
      writeTreeFiles(rSpecsLeft, {
        'specs/active/feat-x/prototype.md': '# p\n',
        'specs/active/feat-x/architecture.md': '# a\n',
        'specs/active/feat-x/milestone.md': '# m\n',
      });
      const cc4b = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', rSpecsLeft, '--json'], t1Root, { expectFailure: true }),
        'T1-F11A-04b'
      );
      assert.equal(cc4b.clean, false);
      const cc4bStr = JSON.stringify(cc4b.findings);
      assert.ok(
        cc4bStr.includes('prototype.md') && cc4bStr.includes('architecture.md') && cc4bStr.includes('milestone.md'),
        `T1-F11A-04b: 应检出残留阶段规格文件，实际=${cc4bStr}`
      );
      const so4b = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', rSpecsLeft, '--json'], t1Root),
        'T1-F11A-04b-so'
      );
      assert.equal(so4b.ok, true);
      assert.equal(so4b.clean, true);

      // T1-F11A-05: ONLY .dev-coach-tmp/
      const rTmp = path.join(t1Root, 'T1-F11A-05');
      createGitRepoFixture(rTmp, { files: { 'a.js': '1\n' } });
      fs.mkdirSync(path.join(rTmp, '.dev-coach-tmp'), { recursive: true });
      const cc5 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', rTmp, '--json'], t1Root, { expectFailure: true }),
        'T1-F11A-05'
      );
      assert.equal(cc5.clean, false);
      assert.ok(JSON.stringify(cc5.findings).includes('.dev-coach-tmp'));

      // T1-F11B-01: shell-off preserves new user business file & removes kit shell
      fs.mkdirSync(path.join(dirtyKitRepo, 'src'), { recursive: true });
      fs.writeFileSync(path.join(dirtyKitRepo, 'src/new-feature.js'), 'export const x = 42;\n', 'utf8');
      const so1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', dirtyKitRepo, '--json'], t1Root),
        'T1-F11B-01'
      );
      assert.equal(so1.ok, true);
      assert.ok(fs.existsSync(path.join(dirtyKitRepo, 'src/new-feature.js')));
      for (const dirName of ['.dev-coach', '.cursor', '.codex', 'specs', 'qa', '.dev-coach-tmp']) {
        assert.ok(!fs.existsSync(path.join(dirtyKitRepo, dirName)), `T1-F11B-01: 脱壳后不应残留 ${dirName}`);
      }
      const ccAfter1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', dirtyKitRepo, '--json'], t1Root),
        'T1-F11B-01-cc'
      );
      assert.equal(ccAfter1.clean, true);

      // T1-F11B-02: managed with originally tracked AGENTS.md -> shell-off restores exact SHA-256
      const rTrack = path.join(t1Root, 'T1-F11B-02');
      createGitRepoFixture(rTrack, { files: { 'AGENTS.md': '# Team\nKeep.\n', 'app.js': '1\n' } });
      const origTrackHash = sha256File(path.join(rTrack, 'AGENTS.md'));
      runContinue(kitPaths.continueScript, ['takeover', '--source', rTrack, '--mode', 'managed', '--json'], t1Root);
      const so2 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', rTrack, '--json'], t1Root),
        'T1-F11B-02'
      );
      assert.equal(so2.ok, true);
      assert.equal(sha256File(path.join(rTrack, 'AGENTS.md')), origTrackHash);
      assert.equal(runGit(['diff', 'AGENTS.md'], rTrack).trim(), '');
      runContinue(kitPaths.continueScript, ['clean-check', '--target', rTrack, '--json'], t1Root);

      // T1-F11B-03: managed where AGENTS.md did not exist -> shell-off deletes AGENTS.md
      const rNoAgents = path.join(t1Root, 'T1-F11B-03');
      createGitRepoFixture(rNoAgents, { files: { 'app.js': '1\n' } });
      runContinue(kitPaths.continueScript, ['takeover', '--source', rNoAgents, '--mode', 'managed', '--json'], t1Root);
      assert.ok(fs.existsSync(path.join(rNoAgents, 'AGENTS.md')));
      runContinue(kitPaths.continueScript, ['shell-off', '--target', rNoAgents, '--json'], t1Root);
      assert.ok(!fs.existsSync(path.join(rNoAgents, 'AGENTS.md')), 'T1-F11B-03: 新建 AGENTS.md 脱壳后应删除');
      runContinue(kitPaths.continueScript, ['clean-check', '--target', rNoAgents, '--json'], t1Root);

      // T1-F11B-04: preserve pre-existing user line in .git/info/exclude
      const rUserExcl = path.join(t1Root, 'T1-F11B-04');
      createGitRepoFixture(rUserExcl, {
        files: { 'app.js': '1\n' },
        excludeLines: ['*.local'],
      });
      runContinue(kitPaths.continueScript, ['takeover', '--source', rUserExcl, '--json'], t1Root);
      runContinue(kitPaths.continueScript, ['shell-off', '--target', rUserExcl, '--json'], t1Root);
      const finalExcl = fs.readFileSync(path.join(rUserExcl, '.git/info/exclude'), 'utf8');
      assert.ok(finalExcl.includes('*.local'), 'T1-F11B-04: 必须保留原有用户 exclude 规则');
      assert.ok(!finalExcl.includes('# dev-coach-stealth:start'));

      // T1-F11B-05: --archive-dir preserves archived report & specs
      const rArch = path.join(t1Root, 'T1-F11B-05');
      const archOut = path.join(t1Root, 'T1-F11B-05-archive');
      fs.mkdirSync(archOut, { recursive: true });
      createGitRepoFixture(rArch, { files: { 'app.js': '1\n' } });
      runContinue(kitPaths.continueScript, ['takeover', '--source', rArch, '--json'], t1Root);
      runContinue(kitPaths.continueScript, ['shell-off', '--target', rArch, '--archive-dir', archOut, '--json'], t1Root);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', rArch, '--json'], t1Root);
      assert.ok(hasFileNamed(archOut, 'takeover-report.md'), 'T1-F11B-05: 归档目录缺少 takeover-report.md');
      assert.ok(hasFileNamed(archOut, 'project.md'), 'T1-F11B-05: 归档目录缺少 specs/project.md');
    }
    console.log('✅ Tier 1 Group I (clean-check 与 shell-off 清理) 通过');

    // --- Group J: Toolkit Integration (doctor, checkpoint, board) ---
    {
      const p = path.join(t1Root, 'T1-F12');
      createGitRepoFixture(p, {
        files: {
          'AGENTS.md': '# Team\n',
          'src/v1.js': 'export const v = 1;\n',
        },
      });
      runContinue(kitPaths.continueScript, ['takeover', '--source', p, '--direction', '增量升级', '--json'], t1Root);

      // T1-F12-01: doctor.mjs in stealth mode
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], p);

      // T1-F12-02: checkpoint save & restore preserves stealth harness
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'v1'], p);
      fs.writeFileSync(path.join(p, 'src/v1.js'), 'export const v = 999;\n', 'utf8');
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'restore', 'devcoach-cp-001'], p);
      assert.equal(normLf(fs.readFileSync(path.join(p, 'src/v1.js'), 'utf8')), 'export const v = 1;\n');
      for (const rel of ['.dev-coach/continue-state.json', '.cursor/commands/dc-jiexufenxi.md', '.codex/skills/dc-jiexukaifa/SKILL.md', 'specs/project.md', 'qa/reports']) {
        assert.ok(fs.existsSync(path.join(p, rel)), `T1-F12-02: restore 后隐身套件文件 ${rel} 丢失`);
      }
      assertStealthKitCleanInGitStatus(p);

      // 隐身模式下切换 commandStyle 为 en -> pinyin，git status 仍必须干净且 doctor 通过
      run(
        process.execPath,
        ['.dev-coach/scripts/progress.mjs', 'init-config', '--mode', 'stealth', '--command-style', 'en', '--json'],
        p
      );
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-analyze.md')));
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-sync.md')));
      assert.ok(!fs.existsSync(path.join(p, '.cursor/commands/dc-jiexufenxi.md')));
      assert.ok(!fs.existsSync(path.join(p, '.cursor/commands/dc-tongbu.md')));
      assert.equal(fs.readdirSync(path.join(p, '.cursor/commands')).length, 6);
      assert.equal(fs.readdirSync(path.join(p, '.cursor/skills')).length, 15);
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], p);
      assertStealthKitCleanInGitStatus(p);

      run(
        process.execPath,
        ['.dev-coach/scripts/command-style.mjs', '--set', 'pinyin', '--json'],
        p
      );
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-jiexufenxi.md')));
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-tongbu.md')));
      assert.ok(!fs.existsSync(path.join(p, '.cursor/commands/dc-analyze.md')));
      assert.ok(!fs.existsSync(path.join(p, '.cursor/commands/dc-sync.md')));
      assert.equal(fs.readdirSync(path.join(p, '.cursor/commands')).length, 6);
      assert.equal(fs.readdirSync(path.join(p, '.cursor/skills')).length, 15);
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], p);
      assertStealthKitCleanInGitStatus(p);

      // T1-F12-03: board.mjs serves stealth-continued repo
      const seedPort = 45000 + Math.floor(Math.random() * 1000);
      const reserved = await reserveConsecutivePorts(seedPort, 1);
      const port = reserved[0].port;
      await closeServers(reserved.map((r) => r.server));
      let boardProc = null;
      try {
        const started = await startBoardServer(p, port);
        boardProc = started.child;
        const home = await httpRequest(started.port, 'GET', '/');
        assert.equal(home.status, 200);
        const st = await httpRequest(started.port, 'GET', '/api/status');
        assert.equal(st.status, 200);
        const stJson = parseJsonStrict(st.body, 'T1-F12-03');
        assert.ok(stJson.projectName);
        assert.ok(Array.isArray(stJson.active) && stJson.active.length >= 1);
        assert.ok(Array.isArray(stJson.checkpoints) && stJson.checkpoints.length >= 1);
      } finally {
        await stopProcess(boardProc);
      }
    }
    console.log('✅ Tier 1 Group J (工具链集成 doctor/checkpoint/board) 通过');

    // --- Group K: Legacy Doc Conversion & Stealth Zero-Write (F18) ---
    {
      // T1-F18-01: README.md + docs/design.md + .env.example -> analyze -> takeover -> stealth clean -> shell-off + clean-check
      const r = path.join(t1Root, 'T1-F18-01');
      const neutralCwd = path.join(t1Root, 'T1-F18-01-cwd');
      fs.mkdirSync(neutralCwd, { recursive: true });
      createGitRepoFixture(r, {
        branch: 'main',
        files: {
          'README.md': '# Legacy Docs App\nLegacy overview for `src/app.js`.\n',
          'docs/design.md':
            '# Design Doc\n\n## Core Module\n- Active: `src/app.js`\n- Old removed: `src/deprecated.js`\n',
          '.env.example': 'API_KEY=demo\nPORT=3000\n',
          'src/app.js': 'export const ok = true;\n',
        },
      });
      const origReadmeHash = sha256File(path.join(r, 'README.md'));
      const origDesignHash = sha256File(path.join(r, 'docs/design.md'));
      const beforeSnap = snapshotTree(r, new Set(['.git']));

      // 1. analyze --json (零写入 + legacyDocs & truthSources)
      const anOut = runContinue(kitPaths.continueScript, ['analyze', '--source', r, '--json'], neutralCwd);
      const an = parseJsonStrict(anOut, 'T1-F18-01-analyze');
      trackCacheKey(createdCacheKeys, an);
      assert.equal(an.ok, true);
      assert.ok(an.legacyDocs && typeof an.legacyDocs === 'object', 'T1-F18-01: analyze 必须返回 legacyDocs');
      assert.equal(an.legacyDocs.count, 2, 'T1-F18-01: 应识别 2 份存量文档');
      assert.ok(an.legacyDocs.totalDeadPaths >= 1, 'T1-F18-01: 应识别至少 1 处死路径');
      assert.ok(
        an.legacyDocs.docs.some((d) => d.relPath === 'README.md' && d.suggestedTarget === 'specs/project.md'),
        'T1-F18-01: legacyDocs.docs 应包含 README.md -> specs/project.md'
      );
      assert.ok(
        an.legacyDocs.docs.some(
          (d) =>
            d.relPath === 'docs/design.md' &&
            d.suggestedTarget === 'specs/current/design.md' &&
            Array.isArray(d.deadPaths) &&
            d.deadPaths.includes('src/deprecated.js')
        ),
        'T1-F18-01: docs/design.md 应检出死路径 src/deprecated.js 与目标 specs/current/design.md'
      );
      assert.ok(
        Array.isArray(an.legacyDocs.truthSources) &&
          an.legacyDocs.truthSources.some((t) => t.relPath === '.env.example' && t.kind === 'env'),
        'T1-F18-01: truthSources 应包含 .env.example (env)'
      );
      assertSnapshotsEqual(beforeSnap, snapshotTree(r, new Set(['.git'])), 'T1-F18-01-analyze');
      assert.equal(runGit(['status', '--porcelain'], r).trim(), '', 'T1-F18-01: analyze 不得改动工作区');
      assert.equal(fs.readdirSync(neutralCwd).length, 0, 'T1-F18-01: analyze 不得污染当前工作目录');

      // 2. takeover --json (生成 legacy-docs-index.md / baseline.md / takeover-report.md，原文档字节不变，隐身干净)
      const tkOut = runContinue(kitPaths.continueScript, ['takeover', '--source', r, '--json'], t1Root);
      const tk = parseJsonStrict(tkOut, 'T1-F18-01-takeover');
      assert.equal(tk.ok, true);
      assert.equal(tk.mode, 'stealth');
      assert.equal(tk.gitStatusClean, true);

      const indexMdPath = path.join(r, 'specs/current/legacy-docs-index.md');
      const baselineMdPath = path.join(r, 'specs/current/baseline.md');
      const reportMdPath = path.join(r, '.dev-coach/reports/takeover-report.md');
      assert.ok(fs.existsSync(indexMdPath), 'T1-F18-01: 缺少 specs/current/legacy-docs-index.md');
      assert.ok(fs.existsSync(baselineMdPath), 'T1-F18-01: 缺少 specs/current/baseline.md');
      assert.ok(fs.existsSync(reportMdPath), 'T1-F18-01: 缺少 .dev-coach/reports/takeover-report.md');

      const indexMd = fs.readFileSync(indexMdPath, 'utf8');
      for (const token of ['README.md', 'docs/design.md', '.env.example', 'specs/current/design.md', 'src/deprecated.js']) {
        assert.ok(indexMd.includes(token), `T1-F18-01: legacy-docs-index.md 缺少 ${token}`);
      }
      const baselineMd = fs.readFileSync(baselineMdPath, 'utf8');
      assert.ok(
        baselineMd.includes('存量原始文档与准文档真相源盘点') && baselineMd.includes('原有 Markdown 文档：2 份'),
        'T1-F18-01: baseline.md 缺少存量文档盘点内容'
      );
      const reportMd = fs.readFileSync(reportMdPath, 'utf8');
      for (const token of ['存量文档盘点与转化建议', 'README.md', 'docs/design.md', '.env.example', '/dc-tongbu']) {
        assert.ok(reportMd.includes(token), `T1-F18-01: takeover-report.md 缺少 ${token}`);
      }
      assert.equal(sha256File(path.join(r, 'README.md')), origReadmeHash, 'T1-F18-01: README.md 必须保持只读字节不变');
      assert.equal(sha256File(path.join(r, 'docs/design.md')), origDesignHash, 'T1-F18-01: docs/design.md 必须保持只读字节不变');
      assertStealthKitCleanInGitStatus(r);

      // 3. shell-off + clean-check (彻底清理且原文档字节不变)
      const soOut = runContinue(kitPaths.continueScript, ['shell-off', '--target', r, '--json'], t1Root);
      const so = parseJsonStrict(soOut, 'T1-F18-01-shell-off');
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);

      const ccOut = runContinue(kitPaths.continueScript, ['clean-check', '--target', r, '--json'], t1Root);
      const cc = parseJsonStrict(ccOut, 'T1-F18-01-clean-check');
      assert.equal(cc.ok, true);
      assert.equal(cc.clean, true);
      assert.deepEqual(cc.findings, []);

      for (const dirName of ['specs', '.dev-coach', '.cursor', '.codex', 'qa']) {
        assert.ok(!fs.existsSync(path.join(r, dirName)), `T1-F18-01: shell-off 后不应残留 ${dirName}`);
      }
      assert.equal(sha256File(path.join(r, 'README.md')), origReadmeHash, 'T1-F18-01: shell-off 后 README.md 必须保持不变');
      assert.equal(sha256File(path.join(r, 'docs/design.md')), origDesignHash, 'T1-F18-01: shell-off 后 docs/design.md 必须保持不变');
      assert.equal(runGit(['status', '--porcelain'], r).trim(), '', 'T1-F18-01: shell-off 后 git status 必须完全干净');
    }
    console.log('✅ Tier 1 Group K (存量老文档盘点与核真索引转化) 通过');
  } finally {
    cleanupTrackedCacheKeys(createdCacheKeys);
    rmDirRobust(t1Root);
  }
}

// ============================================================================
// Tier 2: Boundary & Corner Cases
// ============================================================================
export async function runTier2BoundaryCases(ctx) {
  const { cloneSource, tmpRoot, run, rmDirRobust } = ctx;
  const kitPaths = getContinueKitPaths(cloneSource);
  const t2Root = path.join(tmpRoot, 'tier2');
  const createdCacheKeys = new Set();
  fs.mkdirSync(t2Root, { recursive: true });

  try {
    // --- Input & Acquire Boundaries (T2-INP-01..06) ---
    {
      const neutralCwd = path.join(t2Root, 'inp-cwd');
      fs.mkdirSync(neutralCwd, { recursive: true });

      // T2-INP-01: unreachable Git URL
      const badUrl = 'https://127.0.0.1:1/nonexistent/repo.git';
      const aErr = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', badUrl, '--json'], neutralCwd, { expectFailure: true }),
        'T2-INP-01-analyze'
      );
      assert.equal(aErr.ok, false);
      const tErr = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', badUrl, '--base-dir', neutralCwd, '--json'], neutralCwd, { expectFailure: true }),
        'T2-INP-01-takeover'
      );
      assert.equal(tErr.ok, false);
      assert.deepEqual(fs.readdirSync(neutralCwd), [], 'T2-INP-01: 失败后不得残留目标目录');

      // T2-INP-02: nonexistent local path
      const missingPath = path.join(t2Root, 'does-not-exist');
      runContinue(kitPaths.continueScript, ['analyze', '--source', missingPath], neutralCwd, { expectFailure: true });
      runContinue(kitPaths.continueScript, ['takeover', '--source', missingPath], neutralCwd, { expectFailure: true });
      assert.ok(!fs.existsSync(missingPath));

      // T2-INP-03: file path instead of directory
      const someFile = path.join(t2Root, 'some-file.txt');
      fs.writeFileSync(someFile, 'hello\n', 'utf8');
      runContinue(kitPaths.continueScript, ['analyze', '--source', someFile], neutralCwd, { expectFailure: true });
      runContinue(kitPaths.continueScript, ['takeover', '--source', someFile], neutralCwd, { expectFailure: true });

      // T2-INP-04: URL normalization (.git, /, .git/)
      const remoteBox = path.join(t2Root, 'T2-INP-04-remotes');
      const { bareUrl } = createBareRemoteFixture(remoteBox, 'cool-app', {
        branch: 'main',
        files: { 'app.js': 'console.log(1);\n' },
      });
      const baseBare = bareUrl.replace(/\.git$/, '');
      for (const [idx, u] of [bareUrl, `${baseBare}/`, `${bareUrl}/`].entries()) {
        const an = parseJsonStrict(
          runContinue(kitPaths.continueScript, ['analyze', '--source', u, '--json'], neutralCwd),
          `T2-INP-04-analyze-${idx}`
        );
        trackCacheKey(createdCacheKeys, an);
        assert.equal(an.repoName, 'cool-app', `T2-INP-04: URL ${u} 应解析为 cool-app`);
        const ws = path.join(t2Root, `T2-INP-04-ws-${idx}`);
        fs.mkdirSync(ws, { recursive: true });
        const tk = parseJsonStrict(
          runContinue(kitPaths.continueScript, ['takeover', '--source', u, '--base-dir', ws, '--json'], neutralCwd),
          `T2-INP-04-takeover-${idx}`
        );
        assert.equal(path.resolve(tk.targetDir), path.resolve(path.join(ws, 'cool-app')));
      }

      // T2-INP-05: non-empty unrelated target directory refusal
      const collisionWs = path.join(t2Root, 'T2-INP-05-ws');
      const existingNonEmpty = path.join(collisionWs, 'cool-app');
      fs.mkdirSync(existingNonEmpty, { recursive: true });
      fs.writeFileSync(path.join(existingNonEmpty, 'important.txt'), 'do-not-clobber\n', 'utf8');
      const hImp = sha256File(path.join(existingNonEmpty, 'important.txt'));
      runContinue(
        kitPaths.continueScript,
        ['takeover', '--source', bareUrl, '--base-dir', collisionWs],
        neutralCwd,
        { expectFailure: true }
      );
      assert.equal(sha256File(path.join(existingNonEmpty, 'important.txt')), hImp);

      // T2-INP-06: self-protection against KIT_ROOT
      const selfCopy = path.join(t2Root, 'T2-INP-06-self-kit');
      fs.cpSync(cloneSource, selfCopy, { recursive: true });
      runContinue(
        kitPaths.continueScript,
        ['takeover', '--source', selfCopy, '--target', selfCopy],
        t2Root,
        { expectFailure: true }
      );
      assert.ok(!fs.existsSync(path.join(selfCopy, '.dev-coach')), 'T2-INP-06: 禁止接管套件源仓库自身');
    }
    console.log('✅ Tier 2 T2-INP (输入与获取边界) 通过');

    // --- Git State & Windows/Encoding Boundaries (T2-GIT-01..06) ---
    {
      // T2-GIT-01: 0-commit empty Git repo with untracked README.md
      const g1 = path.join(t2Root, 'T2-GIT-01');
      createGitRepoFixture(g1, {
        branch: 'main',
        commits: false,
        files: { 'README.md': '# Zero Commit\n' },
      });
      const an1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', g1, '--json'], t2Root),
        'T2-GIT-01-an'
      );
      trackCacheKey(createdCacheKeys, an1);
      assert.equal(an1.isGit, true);
      assert.equal(an1.hasCommits, false);
      const tk1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', g1, '--json'], t2Root),
        'T2-GIT-01-tk'
      );
      assert.equal(tk1.ok, true);
      assert.ok(runGit(['rev-parse', '--verify', 'refs/tags/devcoach-orig-snapshot'], g1).trim());
      assert.ok(runGit(['symbolic-ref', '--short', 'HEAD'], g1).trim().startsWith('devcoach/continue-'));
      assert.equal(normLf(fs.readFileSync(path.join(g1, 'README.md'), 'utf8')), '# Zero Commit\n');

      // T2-GIT-02: staged + unstaged + untracked dirty files preserved
      const g2 = path.join(t2Root, 'T2-GIT-02');
      createGitRepoFixture(g2, {
        branch: 'main',
        files: { 'staged.js': 'v0\n', 'unstaged.js': 'v0\n' },
      });
      fs.writeFileSync(path.join(g2, 'staged.js'), 'v1-staged\n', 'utf8');
      runGit(['add', 'staged.js'], g2);
      fs.writeFileSync(path.join(g2, 'unstaged.js'), 'v1-unstaged\n', 'utf8');
      fs.writeFileSync(path.join(g2, 'wip.txt'), 'untracked-wip\n', 'utf8');
      const tk2 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', g2, '--json'], t2Root),
        'T2-GIT-02'
      );
      assert.equal(tk2.ok, true);
      assert.equal(normLf(fs.readFileSync(path.join(g2, 'staged.js'), 'utf8')), 'v1-staged\n');
      assert.equal(normLf(fs.readFileSync(path.join(g2, 'unstaged.js'), 'utf8')), 'v1-unstaged\n');
      assert.equal(normLf(fs.readFileSync(path.join(g2, 'wip.txt'), 'utf8')), 'untracked-wip\n');
      const cState2 = JSON.parse(fs.readFileSync(path.join(g2, '.dev-coach/continue-state.json'), 'utf8'));
      assert.ok(Array.isArray(cState2.preExistingDirtyFiles) && cState2.preExistingDirtyFiles.length >= 2);
      const rep2 = fs.readFileSync(path.join(g2, '.dev-coach/reports/takeover-report.md'), 'utf8');
      assert.ok(rep2.includes('wip.txt') || rep2.includes('unstaged.js'));

      // T2-GIT-03: detached HEAD
      const g3 = path.join(t2Root, 'T2-GIT-03');
      const { headSha: detSha } = createGitRepoFixture(g3, {
        branch: 'main',
        files: { 'app.js': '1\n' },
        detached: true,
      });
      const tk3 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', g3, '--json'], t2Root),
        'T2-GIT-03'
      );
      assert.equal(tk3.ok, true);
      assert.equal(runGit(['rev-parse', 'devcoach-orig-snapshot'], g3).trim(), detSha);
      assert.ok(runGit(['symbolic-ref', '--short', 'HEAD'], g3).trim().startsWith('devcoach/continue-'));

      // T2-GIT-04: missing global git identity
      const emptyGitEnv = makeEmptyGitConfigEnv(t2Root);
      const g4 = path.join(t2Root, 'T2-GIT-04-non-git');
      fs.mkdirSync(g4, { recursive: true });
      fs.writeFileSync(path.join(g4, 'app.js'), 'console.log(1);\n', 'utf8');
      const tk4 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', g4, '--json'], t2Root, { env: emptyGitEnv }),
        'T2-GIT-04-tk'
      );
      assert.equal(tk4.ok, true);
      runExec(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'no global id'], g4, { env: emptyGitEnv });

      // T2-GIT-05: Chinese directory & filenames + CRLF
      const g5 = path.join(t2Root, '测试老项目');
      createGitRepoFixture(g5, {
        branch: 'main',
        files: { '源码/核心逻辑.js': 'const x = 1;\r\nconsole.log(x);\r\n' },
      });
      const an5 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', g5, '--json'], t2Root),
        'T2-GIT-05-an'
      );
      trackCacheKey(createdCacheKeys, an5);
      assert.equal(an5.ok, true);
      const tk5 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', g5, '--json'], t2Root),
        'T2-GIT-05-tk'
      );
      assert.equal(tk5.ok, true);
      assert.ok(fs.existsSync(path.join(g5, '源码/核心逻辑.js')));
      assertStealthKitCleanInGitStatus(g5);

      // T2-GIT-06: pre-existing devcoach-orig-snapshot or devcoach/continue-* branch
      const g6 = path.join(t2Root, 'T2-GIT-06');
      createGitRepoFixture(g6, { branch: 'main', files: { 'a.js': '1\n' } });
      runGit(['tag', 'devcoach-orig-snapshot'], g6);
      runGit(['branch', 'devcoach/continue-existing'], g6);
      const tk6 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', g6, '--json'], t2Root),
        'T2-GIT-06'
      );
      assert.equal(tk6.ok, true);
      assert.ok(runGit(['symbolic-ref', '--short', 'HEAD'], g6).trim().startsWith('devcoach/continue-'));
    }
    console.log('✅ Tier 2 T2-GIT (Git 状态与中文编码边界) 通过');

    // --- Baseline Probe Boundaries (T2-PRB-01..05) ---
    {
      // T2-PRB-01: static HTML with no package.json/pyproject.toml/Makefile
      const b1 = path.join(t2Root, 'T2-PRB-01');
      createGitRepoFixture(b1, { files: { 'index.html': '<h1>Static</h1>\n' } });
      const r1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', b1, '--json'], t2Root),
        'T2-PRB-01'
      );
      assert.equal(r1.ok, true);

      // T2-PRB-02: failing test script recorded in baselineProbe & report
      const b2 = path.join(t2Root, 'T2-PRB-02');
      createGitRepoFixture(b2, {
        files: {
          'package.json': JSON.stringify({
            name: 'b2',
            scripts: { test: 'node -e "console.error(\'ERR_ASSERT_FAIL\'); process.exit(1)"' },
          }),
        },
      });
      const r2 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', b2, '--json'], t2Root),
        'T2-PRB-02'
      );
      assert.equal(r2.ok, true);
      const rep2 = fs.readFileSync(path.join(b2, '.dev-coach/reports/takeover-report.md'), 'utf8');
      assert.ok(rep2.includes('原项目') && (rep2.includes('失败') || rep2.includes('ERR_ASSERT_FAIL')));

      // T2-PRB-03: unbounded watch/dev commands in test/build/dev/start must be skipped without hanging
      const b3 = path.join(t2Root, 'T2-PRB-03');
      createGitRepoFixture(b3, {
        files: {
          'package.json': JSON.stringify({
            name: 'b3',
            scripts: {
              dev: 'node -e "setInterval(()=>{},1000)"',
              start: 'node -e "setInterval(()=>{},1000)"',
              test: 'vitest --watch',
              build: 'vite --port 5173',
            },
          }),
        },
      });
      const prb3Start = Date.now();
      const r3 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', b3, '--json'], t2Root, { timeout: 10000 }),
        'T2-PRB-03'
      );
      const prb3Elapsed = Date.now() - prb3Start;
      assert.equal(r3.ok, true);
      assert.ok(prb3Elapsed < 10000, `T2-PRB-03: 含 watch/dev 命令的 takeover 应快速跳过不阻塞（实际 ${prb3Elapsed}ms）`);
      assert.ok(r3.baselineProbe && typeof r3.baselineProbe === 'object');
      assert.notEqual(
        r3.baselineProbe.status,
        'failed',
        `T2-PRB-03: watch/dev 测试构建命令应被识别跳过而非失败执行（实际 status=${r3.baselineProbe.status}, executed=${JSON.stringify(r3.baselineProbe.executed)}）`
      );
      const executed3 = Array.isArray(r3.baselineProbe.executed) ? r3.baselineProbe.executed : [];
      assert.equal(
        executed3.filter((e) => !e.skipped).length,
        0,
        `T2-PRB-03: 不应实际执行 watch/dev 阻塞命令，实际 executed=${JSON.stringify(executed3)}`
      );
      assert.ok(
        r3.baselineProbe.status === 'no_command' ||
          r3.baselineProbe.skipped === true ||
          /跳过/.test(String(r3.baselineProbe.reason || '')),
        `T2-PRB-03: baselineProbe 应记录已跳过阻塞命令，实际=${JSON.stringify(r3.baselineProbe)}`
      );

      // T2-PRB-04: dependencies declared without node_modules
      const b4 = path.join(t2Root, 'T2-PRB-04');
      createGitRepoFixture(b4, {
        files: {
          'package.json': JSON.stringify({
            name: 'b4',
            dependencies: { express: '^4.18.0' },
          }),
        },
      });
      const r4 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', b4, '--json'], t2Root),
        'T2-PRB-04'
      );
      const rep4 = fs.readFileSync(path.join(b4, '.dev-coach/reports/takeover-report.md'), 'utf8');
      assert.ok(
        JSON.stringify(r4.baselineProbe).includes('node_modules') || rep4.includes('node_modules') || rep4.includes('依赖'),
        'T2-PRB-04: 必须识别缺失 node_modules 依赖'
      );

      // T2-PRB-05: special/Chinese multi-line --direction slug sanitization
      const b5 = path.join(t2Root, 'T2-PRB-05');
      createGitRepoFixture(b5, { files: { 'app.js': '1\n' } });
      runContinue(
        kitPaths.continueScript,
        ['takeover', '--source', b5, '--direction', '增加导出?!\n支持 Excel & CSV / 修复 bug #12', '--json'],
        t2Root
      );
      const sc5 = parseJsonStrict(run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--json'], b5), 'T2-PRB-05');
      assert.equal(sc5.ok, true);
      assert.ok(/^[a-zA-Z0-9._-]+$/.test(sc5.features[0].slug));
    }
    console.log('✅ Tier 2 T2-PRB (基线试跑与规格转化边界) 通过');

    // --- Mode Switching, clean-check & shell-off Boundaries (T2-SHL-01..05) ---
    {
      // T2-SHL-01: CRLF tracked AGENTS.md round-trip stealth -> managed -> stealth
      const s1 = path.join(t2Root, 'T2-SHL-01');
      createGitRepoFixture(s1, {
        files: { 'AGENTS.md': '# Team CRLF\r\n<!-- custom-note -->\r\nRule 1\r\n', 'app.js': '1\n' },
      });
      const h1 = sha256File(path.join(s1, 'AGENTS.md'));
      runContinue(kitPaths.continueScript, ['takeover', '--source', s1, '--json'], t2Root);
      runContinue(kitPaths.continueScript, ['mode', '--target', s1, '--set', 'managed', '--json'], t2Root);
      runContinue(kitPaths.continueScript, ['mode', '--target', s1, '--set', 'stealth', '--json'], t2Root);
      assert.equal(sha256File(path.join(s1, 'AGENTS.md')), h1, 'T2-SHL-01: CRLF tracked AGENTS.md 往返后必须字节级一致');
      assert.equal(runGit(['diff', 'AGENTS.md'], s1).trim(), '');

      // T2-SHL-02: untracked pre-existing AGENTS.md preserved after shell-off & bootstrap -> stealth
      const s2 = path.join(t2Root, 'T2-SHL-02');
      createGitRepoFixture(s2, {
        files: { 'app.js': '1\n' },
        untrackedFiles: { 'AGENTS.md': '# My Draft\nUser private notes.\n' },
      });
      runContinue(kitPaths.continueScript, ['takeover', '--source', s2, '--json'], t2Root);
      runContinue(kitPaths.continueScript, ['mode', '--target', s2, '--set', 'managed', '--json'], t2Root);
      runContinue(kitPaths.continueScript, ['shell-off', '--target', s2, '--json'], t2Root);
      const afterDraft = fs.readFileSync(path.join(s2, 'AGENTS.md'), 'utf8');
      assert.ok(afterDraft.includes('# My Draft') && afterDraft.includes('User private notes.'));
      assert.ok(!afterDraft.includes('<!-- dev-coach:start -->') && !afterDraft.includes('<!-- qa-coach:start -->'));
      runContinue(kitPaths.continueScript, ['clean-check', '--target', s2, '--json'], t2Root);

      const s2Boot = path.join(t2Root, 'T2-SHL-02-bootstrap-stealth');
      createGitRepoFixture(s2Boot, {
        files: { 'app.js': '1\n' },
        untrackedFiles: { 'AGENTS.md': '# My Draft\nUser private notes.\n' },
      });
      const origDraftHash = sha256File(path.join(s2Boot, 'AGENTS.md'));
      run(process.execPath, [kitPaths.bootstrapScript, '--target', s2Boot], t2Root);
      const s2ModeRes = parseJsonStrict(
        runContinue(
          path.join(s2Boot, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s2Boot, '--set', 'stealth', '--json'],
          t2Root
        ),
        'T2-SHL-02-bootstrap-stealth'
      );
      assert.equal(s2ModeRes.ok, true);
      assert.equal(s2ModeRes.mode, 'stealth');
      assert.equal(s2ModeRes.kitStatusClean, true, 'T2-SHL-02: 预存未跟踪 AGENTS.md 在 bootstrap -> stealth 后必须返回 kitStatusClean: true');
      assert.equal(sha256File(path.join(s2Boot, 'AGENTS.md')), origDraftHash, 'T2-SHL-02: 预存未跟踪 AGENTS.md 必须字节级原样保留');

      // T2-SHL-03: clean-check catches lone qa-coach marker
      const s3 = path.join(t2Root, 'T2-SHL-03');
      createGitRepoFixture(s3, {
        files: { 'AGENTS.md': '# Keep\n<!-- qa-coach:start -->\ntest\n<!-- qa-coach:end -->\n' },
      });
      const cc3 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', s3, '--json'], t2Root, { expectFailure: true }),
        'T2-SHL-03'
      );
      assert.equal(cc3.clean, false);
      assert.ok(JSON.stringify(cc3.findings).includes('AGENTS.md'));

      // T2-SHL-04: shell-off idempotent (running twice)
      const s4 = path.join(t2Root, 'T2-SHL-04');
      createGitRepoFixture(s4, { files: { 'main.js': 'export const ok = 1;\n' } });
      runContinue(kitPaths.continueScript, ['takeover', '--source', s4, '--json'], t2Root);
      runContinue(kitPaths.continueScript, ['shell-off', '--target', s4, '--json'], t2Root);
      const soSecond = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', s4, '--json'], t2Root),
        'T2-SHL-04'
      );
      assert.equal(soSecond.ok, true);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', s4, '--json'], t2Root);
      assert.equal(normLf(fs.readFileSync(path.join(s4, 'main.js'), 'utf8')), 'export const ok = 1;\n');

      // T2-SHL-05: pre-existing tracked .cursor/ and specs/ protected across takeover/mode/shell-off
      const s5 = path.join(t2Root, 'T2-SHL-05');
      createGitRepoFixture(s5, {
        files: {
          '.cursor/rules/team.mdc': '---\nalwaysApply: true\n---\n# Team Rule\n',
          'specs/legacy.md': '# Legacy Spec\n',
        },
      });
      const hTeam = sha256File(path.join(s5, '.cursor/rules/team.mdc'));
      const hLeg = sha256File(path.join(s5, 'specs/legacy.md'));
      runContinue(kitPaths.continueScript, ['takeover', '--source', s5, '--json'], t2Root);
      assert.equal(sha256File(path.join(s5, '.cursor/rules/team.mdc')), hTeam);
      assert.equal(sha256File(path.join(s5, 'specs/legacy.md')), hLeg);
      runContinue(kitPaths.continueScript, ['mode', '--target', s5, '--set', 'managed', '--json'], t2Root);
      runContinue(kitPaths.continueScript, ['shell-off', '--target', s5, '--json'], t2Root);
      assert.equal(sha256File(path.join(s5, '.cursor/rules/team.mdc')), hTeam);
      assert.equal(sha256File(path.join(s5, 'specs/legacy.md')), hLeg);
      assert.equal(runGit(['diff', '--', '.cursor/rules/team.mdc', 'specs/legacy.md'], s5).trim(), '');
      runContinue(kitPaths.continueScript, ['clean-check', '--target', s5, '--json'], t2Root);

      // Regression sub-check: assertStealthKitCleanInGitStatus catches renames involving AGENTS.md and rejects substring traps
      const sRenameToAgents = path.join(t2Root, 'T2-SHL-rename-to-agents');
      createGitRepoFixture(sRenameToAgents, { files: { 'foo.txt': 'hello\n' } });
      runGit(['mv', 'foo.txt', 'AGENTS.md'], sRenameToAgents);
      assert.throws(
        () => assertStealthKitCleanInGitStatus(sRenameToAgents, ['foo.txt']),
        /AGENTS\.md/,
        'assertStealthKitCleanInGitStatus 必须拒绝 R foo.txt -> AGENTS.md'
      );

      const sRenameFromAgents = path.join(t2Root, 'T2-SHL-rename-from-agents');
      createGitRepoFixture(sRenameFromAgents, { files: { 'AGENTS.md': '# Team\n' } });
      runGit(['mv', 'AGENTS.md', 'foo.txt'], sRenameFromAgents);
      assert.throws(
        () => assertStealthKitCleanInGitStatus(sRenameFromAgents, ['foo.txt']),
        /AGENTS\.md/,
        'assertStealthKitCleanInGitStatus 必须拒绝 R AGENTS.md -> foo.txt'
      );

      const sSubTrap = path.join(t2Root, 'T2-SHL-substring-trap');
      createGitRepoFixture(sSubTrap, {
        files: { 'app.js': '1\n', 'src/other-app.js': '2\n' },
        dirtyFiles: { 'src/other-app.js': '3\n' },
      });
      assert.throws(
        () => assertStealthKitCleanInGitStatus(sSubTrap, ['app.js']),
        /app\.js/,
        'assertStealthKitCleanInGitStatus 不得把 src/other-app.js 子串误匹配为 app.js'
      );

      // T2-SHL-06 (Regression): bare file:// remote with tracked AGENTS.md under core.autocrlf=true -> takeover -> shell-off preserves exact bytes
      const autocrlfCfg = path.join(t2Root, '.autocrlf-gitconfig');
      fs.writeFileSync(autocrlfCfg, '[core]\n\tautocrlf = true\n', 'utf8');
      const autocrlfEnv = {
        GIT_CONFIG_GLOBAL: autocrlfCfg,
        GIT_CONFIG_SYSTEM: autocrlfCfg,
      };
      const remoteBox6 = path.join(t2Root, 'T2-SHL-06-remotes');
      const { bareUrl: bareUrl6 } = createBareRemoteFixture(remoteBox6, 'crlf-agents-remote', {
        branch: 'main',
        files: {
          'AGENTS.md': '# Upstream Agents\nDo not alter.\n',
          'app.js': 'console.log(1);\n',
        },
      });
      const base6 = path.join(t2Root, 'T2-SHL-06-ws');
      fs.mkdirSync(base6, { recursive: true });
      runContinue(
        kitPaths.continueScript,
        ['takeover', '--source', bareUrl6, '--base-dir', base6, '--json'],
        t2Root,
        { env: autocrlfEnv }
      );
      const repo6 = path.join(base6, 'crlf-agents-remote');
      const origCheckoutHash6 = sha256File(path.join(repo6, 'AGENTS.md'));
      assertStealthKitCleanInGitStatus(repo6);
      const so6 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', repo6, '--json'], t2Root, { env: autocrlfEnv }),
        'T2-SHL-06-shell-off'
      );
      assert.equal(so6.ok, true);
      assert.equal(so6.clean, true);
      assert.equal(
        sha256File(path.join(repo6, 'AGENTS.md')),
        origCheckoutHash6,
        'T2-SHL-06: file:// 远端检出 CRLF AGENTS.md 在 shell-off 后必须字节级原样保留'
      );
      assertStealthKitCleanInGitStatus(repo6);

      // T2-SHL-07 (Regression): Non-Git repo with AGENTS.md lacking trailing newline -> takeover -> shell-off preserves exact bytes
      const nonGitNoNl = path.join(t2Root, 'T2-SHL-07-nongit-no-nl');
      fs.mkdirSync(nonGitNoNl, { recursive: true });
      const noNlContent = '# Existing NonGit Agents\nNo trailing nl';
      fs.writeFileSync(path.join(nonGitNoNl, 'AGENTS.md'), noNlContent, 'utf8');
      fs.writeFileSync(path.join(nonGitNoNl, 'main.py'), 'print(1)\n', 'utf8');
      const noNlHash7 = sha256File(path.join(nonGitNoNl, 'AGENTS.md'));
      runContinue(kitPaths.continueScript, ['takeover', '--source', nonGitNoNl, '--json'], t2Root);
      assert.equal(sha256File(path.join(nonGitNoNl, 'AGENTS.md')), noNlHash7);
      const so7 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', nonGitNoNl, '--json'], t2Root),
        'T2-SHL-07-shell-off'
      );
      assert.equal(so7.ok, true);
      assert.equal(so7.clean, true);
      assert.equal(
        sha256File(path.join(nonGitNoNl, 'AGENTS.md')),
        noNlHash7,
        'T2-SHL-07: 非 Git 项目无尾换行 AGENTS.md 在 shell-off 后必须字节级原样保留'
      );

      // T2-SHL-08 (Regression): bootstrap -> deployed continue.mjs mode --set stealth preserves CRLF / no-NL / empty AGENTS.md, handles partial markers, and flags dirty AGENTS.md
      const s8Crlf = path.join(t2Root, 'T2-SHL-08-crlf');
      createGitRepoFixture(s8Crlf, {
        files: { 'AGENTS.md': '# Tracked Team Agents\r\nLine 2\r\n', 'app.js': '1\n' },
      });
      const h8Crlf = sha256File(path.join(s8Crlf, 'AGENTS.md'));
      run(process.execPath, [kitPaths.bootstrapScript, '--target', s8Crlf], t2Root);
      const m8Crlf = parseJsonStrict(
        runContinue(
          path.join(s8Crlf, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s8Crlf, '--set', 'stealth', '--json'],
          t2Root
        ),
        'T2-SHL-08-crlf'
      );
      assert.equal(m8Crlf.ok, true);
      assert.equal(m8Crlf.kitStatusClean, true);
      assert.equal(sha256File(path.join(s8Crlf, 'AGENTS.md')), h8Crlf);
      assertStealthKitCleanInGitStatus(s8Crlf);

      const s8NoNl = path.join(t2Root, 'T2-SHL-08-no-nl');
      createGitRepoFixture(s8NoNl, {
        files: { 'AGENTS.md': '# Tracked Team Agents\nNo trailing newline', 'app.js': '1\n' },
      });
      const h8NoNl = sha256File(path.join(s8NoNl, 'AGENTS.md'));
      run(process.execPath, [kitPaths.bootstrapScript, '--target', s8NoNl], t2Root);
      const m8NoNl = parseJsonStrict(
        runContinue(
          path.join(s8NoNl, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s8NoNl, '--set', 'stealth', '--json'],
          t2Root
        ),
        'T2-SHL-08-no-nl'
      );
      assert.equal(m8NoNl.ok, true);
      assert.equal(m8NoNl.kitStatusClean, true);
      assert.equal(sha256File(path.join(s8NoNl, 'AGENTS.md')), h8NoNl);
      assertStealthKitCleanInGitStatus(s8NoNl);

      const s8Empty = path.join(t2Root, 'T2-SHL-08-empty');
      createGitRepoFixture(s8Empty, {
        files: { 'app.js': '1\n' },
        untrackedFiles: { 'AGENTS.md': '' },
      });
      run(process.execPath, [kitPaths.bootstrapScript, '--target', s8Empty], t2Root);
      const m8Empty = parseJsonStrict(
        runContinue(
          path.join(s8Empty, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s8Empty, '--set', 'stealth', '--json'],
          t2Root
        ),
        'T2-SHL-08-empty'
      );
      assert.equal(m8Empty.ok, true);
      assert.equal(m8Empty.kitStatusClean, true);
      assert.ok(fs.existsSync(path.join(s8Empty, 'AGENTS.md')), 'T2-SHL-08: 预存空未跟踪 AGENTS.md 不得被删除');
      assert.equal(fs.readFileSync(path.join(s8Empty, 'AGENTS.md'), 'utf8'), '');

      const s8Partial = path.join(t2Root, 'T2-SHL-08-partial');
      createGitRepoFixture(s8Partial, { files: { 'app.js': '1\n' } });
      run(process.execPath, [kitPaths.bootstrapScript, '--target', s8Partial], t2Root);
      const partialRaw = fs
        .readFileSync(path.join(s8Partial, 'AGENTS.md'), 'utf8')
        .replace(/<!-- qa-coach:start -->[\s\S]*?<!-- qa-coach:end -->\s*/m, '');
      fs.writeFileSync(path.join(s8Partial, 'AGENTS.md'), partialRaw, 'utf8');
      const m8Partial = parseJsonStrict(
        runContinue(
          path.join(s8Partial, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s8Partial, '--set', 'stealth', '--json'],
          t2Root
        ),
        'T2-SHL-08-partial'
      );
      assert.equal(m8Partial.ok, true);
      assert.equal(m8Partial.kitStatusClean, true);

      const s8PartialNoFile = path.join(t2Root, 'T2-SHL-08-partial-nofile');
      createGitRepoFixture(s8PartialNoFile, { files: { 'app.js': '1\n' } });
      run(process.execPath, [kitPaths.bootstrapScript, '--target', s8PartialNoFile], t2Root);
      fs.rmSync(path.join(s8PartialNoFile, '.dev-coach', 'AGENTS.dev-coach.md'), { force: true });
      const partialRaw2 = fs
        .readFileSync(path.join(s8PartialNoFile, 'AGENTS.md'), 'utf8')
        .replace(/<!-- qa-coach:start -->[\s\S]*?<!-- qa-coach:end -->\s*/m, '');
      fs.writeFileSync(path.join(s8PartialNoFile, 'AGENTS.md'), partialRaw2, 'utf8');
      const m8PartialNoFile = parseJsonStrict(
        runContinue(
          path.join(s8PartialNoFile, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s8PartialNoFile, '--set', 'stealth', '--json'],
          t2Root
        ),
        'T2-SHL-08-partial-nofile'
      );
      assert.equal(m8PartialNoFile.ok, true);
      assert.equal(m8PartialNoFile.kitStatusClean, true);

      // Dirty worktree AGENTS.md must report kitStatusClean: false & clean: false
      fs.writeFileSync(path.join(s8Crlf, 'AGENTS.md'), '# Dirty Modification\n', 'utf8');
      const m8Dirty = parseJsonStrict(
        runContinue(
          path.join(s8Crlf, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s8Crlf, '--set', 'stealth', '--json'],
          t2Root
        ),
        'T2-SHL-08-dirty'
      );
      assert.equal(m8Dirty.kitStatusClean, false, 'T2-SHL-08: 工作区存在 M AGENTS.md 时 kitStatusClean 必须为 false');
      const cc8Dirty = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', s8Crlf, '--json'], t2Root, { expectFailure: true }),
        'T2-SHL-08-dirty-cc'
      );
      assert.equal(cc8Dirty.clean, false);

      // T2-SHL-09 (Regression): clean-check catches git mv AGENTS.md foo.txt (R source path)
      const s9Rename = path.join(t2Root, 'T2-SHL-09-rename');
      createGitRepoFixture(s9Rename, {
        files: { 'AGENTS.md': '# Team\n<!-- dev-coach:start -->\nx\n<!-- dev-coach:end -->\n' },
      });
      runGit(['mv', 'AGENTS.md', 'foo.txt'], s9Rename);
      const cc9 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', s9Rename, '--json'], t2Root, { expectFailure: true }),
        'T2-SHL-09'
      );
      assert.equal(cc9.clean, false, 'T2-SHL-09: clean-check 必须拦截 git mv AGENTS.md foo.txt');
      assert.ok(JSON.stringify(cc9.findings).includes('AGENTS.md'));
    }
    console.log('✅ Tier 2 T2-SHL (模式切换与零污染脱壳边界) 通过');

    // --- CLI Flag, --help, --json & repo-check Mutation Boundaries (T2-CLI-01..05) ---
    {
      // T2-CLI-01: --help across root + all 5 subcommands
      const rootHelp = runContinue(kitPaths.continueScript, ['--help'], t2Root);
      for (const sub of ['analyze', 'takeover', 'mode', 'clean-check', 'shell-off']) {
        assert.ok(rootHelp.includes(sub));
        const subHelp = runContinue(kitPaths.continueScript, [sub, '--help'], t2Root);
        assert.ok(subHelp.trim().length > 0, `T2-CLI-01: ${sub} --help 输出为空`);
      }

      // T2-CLI-02: --json strict parse across all 5 subcommands
      const cliRepo = path.join(t2Root, 'T2-CLI-02');
      createGitRepoFixture(cliRepo, { files: { 'a.js': '1\n' } });
      const jAn = parseJsonStrict(runContinue(kitPaths.continueScript, ['analyze', '--source', cliRepo, '--json'], t2Root), 'CLI-02-analyze');
      trackCacheKey(createdCacheKeys, jAn);
      assert.equal(typeof jAn.ok, 'boolean');
      const jTk = parseJsonStrict(runContinue(kitPaths.continueScript, ['takeover', '--source', cliRepo, '--json'], t2Root), 'CLI-02-takeover');
      assert.equal(typeof jTk.ok, 'boolean');
      const jMd = parseJsonStrict(runContinue(kitPaths.continueScript, ['mode', '--target', cliRepo, '--set', 'managed', '--json'], t2Root), 'CLI-02-mode');
      assert.equal(typeof jMd.ok, 'boolean');
      const jCcFail = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', cliRepo, '--json'], t2Root, { expectFailure: true }),
        'CLI-02-cc-fail'
      );
      assert.equal(jCcFail.ok, false);
      const jSo = parseJsonStrict(runContinue(kitPaths.continueScript, ['shell-off', '--target', cliRepo, '--json'], t2Root), 'CLI-02-shell-off');
      assert.equal(jSo.ok, true);

      // T2-CLI-03: invalid args rejected cleanly
      for (const badArgs of [
        ['--unknown-flag'],
        ['analyze'],
        ['takeover'],
        ['takeover', '--source', cliRepo, '--mode', 'invalid-mode'],
        ['takeover', '--source', cliRepo, '--agents', 'unknown-adapter'],
        ['mode', '--set', 'stealth'],
        ['mode', '--target', cliRepo, '--set', 'bad'],
        ['clean-check'],
        ['shell-off'],
      ]) {
        const plainErr = runContinue(kitPaths.continueScript, badArgs, t2Root, { expectFailure: true });
        assert.ok(plainErr.trim().length > 0, `T2-CLI-03: ${badArgs.join(' ')} 应输出错误信息`);
        assert.ok(!/TypeError:|ReferenceError:|SyntaxError:/.test(plainErr), `T2-CLI-03: 不得抛出未捕获异常:\n${plainErr}`);

        const jsonOrErr = runContinue(kitPaths.continueScript, [...badArgs, '--json'], t2Root, { expectFailure: true });
        const parsed = parseJsonStrict(jsonOrErr, `T2-CLI-03-${badArgs.join('_')}`);
        assert.equal(parsed.ok, false, `T2-CLI-03: ${badArgs.join(' ')} --json 必须返回 ok: false`);
      }

      // T2-CLI-04: repo-check.mjs mutation test on isolated temp copy
      const rcCopy = path.join(t2Root, 'T2-CLI-04-repo-copy');
      fs.mkdirSync(rcCopy, { recursive: true });
      for (const rel of ['kit', 'qa-kit', 'scripts', 'docs', 'package.json', 'README.md', 'BOOTSTRAP.md', '.gitignore', '.gitattributes']) {
        const src = path.join(cloneSource, rel);
        if (fs.existsSync(src)) {
          fs.cpSync(src, path.join(rcCopy, rel), { recursive: true });
        }
      }
      run(process.execPath, [path.join(rcCopy, 'scripts/repo-check.mjs')], rcCopy);
      // Mutation 1: delete kit/commands/dc-jiexufenxi.md
      const savedFenxiCmd = fs.readFileSync(path.join(rcCopy, 'kit/commands/dc-jiexufenxi.md'));
      fs.rmSync(path.join(rcCopy, 'kit/commands/dc-jiexufenxi.md'));
      const mut1Out = run(process.execPath, [path.join(rcCopy, 'scripts/repo-check.mjs')], rcCopy, true);
      assert.ok(mut1Out.includes('dc-jiexufenxi.md'), `T2-CLI-04 Mutation 1 应报错缺少 dc-jiexufenxi.md，实际:\n${mut1Out}`);
      fs.writeFileSync(path.join(rcCopy, 'kit/commands/dc-jiexufenxi.md'), savedFenxiCmd);
      // Mutation 2: break SKILL.md frontmatter
      const savedSkill = fs.readFileSync(path.join(rcCopy, 'kit/skills/dc-jiexufenxi/SKILL.md'));
      fs.writeFileSync(path.join(rcCopy, 'kit/skills/dc-jiexufenxi/SKILL.md'), '# broken\n', 'utf8');
      const mut2Out = run(process.execPath, [path.join(rcCopy, 'scripts/repo-check.mjs')], rcCopy, true);
      assert.ok(
        mut2Out.includes('dc-jiexufenxi/SKILL.md') && /(?:frontmatter|name)/i.test(mut2Out),
        `T2-CLI-04 Mutation 2 应报错 SKILL.md frontmatter/name，实际:\n${mut2Out}`
      );
      fs.writeFileSync(path.join(rcCopy, 'kit/skills/dc-jiexufenxi/SKILL.md'), savedSkill);
      // Mutation 3: runtime-assembled forbidden token in temp copy
      const badToken = ['op', 'en', 'sp', 'ec'].join('');
      fs.writeFileSync(path.join(rcCopy, 'scripts/_bad_token_test.mjs'), `export const x = '${badToken}';\n`, 'utf8');
      const mut3Out = run(process.execPath, [path.join(rcCopy, 'scripts/repo-check.mjs')], rcCopy, true);
      assert.ok(
        mut3Out.includes('_bad_token_test.mjs') && mut3Out.includes('命中禁止的外部框架词'),
        `T2-CLI-04 Mutation 3 应报错命中禁止的外部框架词，实际:\n${mut3Out}`
      );
      fs.rmSync(path.join(rcCopy, 'scripts/_bad_token_test.mjs'), { force: true });

      // T2-CLI-05: bootstrap.mjs rejects --modules & qa-kit/adapters/codex-config.toml absent
      run(process.execPath, [kitPaths.bootstrapScript, '--modules', 'qa'], t2Root, true);
      run(process.execPath, [kitPaths.bootstrapScript, '--modules', 'dev'], t2Root, true);
      assert.ok(!fs.existsSync(path.join(cloneSource, 'qa-kit/adapters/codex-config.toml')));
    }
    console.log('✅ Tier 2 T2-CLI (CLI 契约与 repo-check 变异门禁) 通过');
  } finally {
    cleanupTrackedCacheKeys(createdCacheKeys);
    rmDirRobust(t2Root);
  }
}

// ============================================================================
// Tier 3: Cross-Feature Combinations (Pairwise Chains T3-01..07)
// ============================================================================
export async function runTier3CrossFeatureCombinations(ctx) {
  const { cloneSource, tmpRoot, run, rmDirRobust, httpRequest, stopProcess, startBoardServer, reserveConsecutivePorts, closeServers } = ctx;
  const kitPaths = getContinueKitPaths(cloneSource);
  const t3Root = path.join(tmpRoot, 'tier3');
  const createdCacheKeys = new Set();
  fs.mkdirSync(t3Root, { recursive: true });

  try {
    // T3-01: analyze -> takeover -> spec-check -> checkpoint save & restore stealth preservation
    {
      const r = path.join(t3Root, 'T3-01');
      createGitRepoFixture(r, {
        files: { 'package.json': JSON.stringify({ name: 't301', scripts: { test: 'node -e "process.exit(0)"' } }) },
      });
      const an = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', r, '--direction', '增加缓存', '--json'], t3Root),
        'T3-01-an'
      );
      trackCacheKey(createdCacheKeys, an);
      assert.ok(an.cacheKey);
      runContinue(kitPaths.continueScript, ['takeover', '--source', r, '--direction', '增加缓存', '--json'], t3Root);
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs'], r);
      fs.mkdirSync(path.join(r, 'src'), { recursive: true });
      fs.writeFileSync(path.join(r, 'src/feat.js'), 'export const v = 1;\n', 'utf8');
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'v1'], r);
      fs.writeFileSync(path.join(r, 'src/feat.js'), 'export const v = 2;\n', 'utf8');
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'restore', 'devcoach-cp-001'], r);
      assert.equal(normLf(fs.readFileSync(path.join(r, 'src/feat.js'), 'utf8')), 'export const v = 1;\n');
      for (const dirName of ['.dev-coach', '.cursor', '.codex', 'specs', 'qa']) {
        assert.ok(fs.existsSync(path.join(r, dirName)), `T3-01: checkpoint restore 不得删除隐身目录 ${dirName}`);
      }
      assertStealthKitCleanInGitStatus(r);
    }

    // T3-02: takeover -> doctor -> mode managed -> doctor -> mode stealth -> doctor -> clean-check (fail) -> shell-off -> clean-check (pass)
    {
      const r = path.join(t3Root, 'T3-02');
      createGitRepoFixture(r, {
        files: {
          'AGENTS.md': '# Team\nRule.\n',
          '.gitignore': 'dist/\n',
          'app.js': 'console.log(1);\n',
        },
      });
      const hA = sha256File(path.join(r, 'AGENTS.md'));
      const hG = sha256File(path.join(r, '.gitignore'));
      runContinue(kitPaths.continueScript, ['takeover', '--source', r, '--json'], t3Root);
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], r);
      runContinue(kitPaths.continueScript, ['mode', '--target', r, '--set', 'managed', '--json'], t3Root);
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], r);
      runContinue(kitPaths.continueScript, ['mode', '--target', r, '--set', 'stealth', '--json'], t3Root);
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], r);
      assert.equal(sha256File(path.join(r, 'AGENTS.md')), hA);
      assert.equal(sha256File(path.join(r, '.gitignore')), hG);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', r], t3Root, { expectFailure: true });
      runContinue(kitPaths.continueScript, ['shell-off', '--target', r, '--json'], t3Root);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', r, '--json'], t3Root);
      assert.equal(sha256File(path.join(r, 'AGENTS.md')), hA);
      assert.equal(sha256File(path.join(r, '.gitignore')), hG);
    }

    // T3-03: stealth + qa-kit qa-check.mjs coexistence + shell-off
    {
      const r = path.join(t3Root, 'T3-03');
      createGitRepoFixture(r, { files: { 'index.js': 'console.log(1);\n' } });
      runContinue(kitPaths.continueScript, ['takeover', '--source', r, '--json'], t3Root);
      fs.writeFileSync(
        path.join(r, 'qa/reports/2026-12-13-release-test.md'),
        [
          '# 交付整体测试报告',
          '',
          '- 结论: 建议交付',
          '',
          '## 测试基准与范围',
          '- 全量功能正常',
          '',
          '## 自动验证证据',
          '- 自动化测试全部通过',
          '',
          '## 缺陷清单（缺陷单）',
          '无',
          '',
          '## 人工终检清单',
          '1. 启动后核对主页面',
          '',
        ].join('\n'),
        'utf8'
      );
      fs.writeFileSync(path.join(r, 'qa/reports/2026-12-13-defects.md'), '# 缺陷单\n无未关闭缺陷\n', 'utf8');
      const qaRes = parseJsonStrict(
        run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--require-pass', '--json'], r),
        'T3-03-qa'
      );
      assert.equal(qaRes.ok, true);
      assert.equal(qaRes.report.conclusion, '建议交付');
      assertStealthKitCleanInGitStatus(r);
      runContinue(kitPaths.continueScript, ['shell-off', '--target', r, '--json'], t3Root);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', r, '--json'], t3Root);
    }

    // T3-04: board.mjs + checkpoint save/restore in stealth repo
    {
      const r = path.join(t3Root, 'T3-04');
      createGitRepoFixture(r, { files: { 'main.js': 'export const s = 1;\n' } });
      runContinue(kitPaths.continueScript, ['takeover', '--source', r, '--direction', '可视化测试', '--json'], t3Root);
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'baseline'], r);
      const seedPort = 47000 + Math.floor(Math.random() * 1000);
      const reserved = await reserveConsecutivePorts(seedPort, 1);
      const port = reserved[0].port;
      await closeServers(reserved.map((x) => x.server));
      let boardProc = null;
      try {
        const started = await startBoardServer(r, port);
        boardProc = started.child;
        assert.equal((await httpRequest(started.port, 'GET', '/')).status, 200);
        const st = parseJsonStrict((await httpRequest(started.port, 'GET', '/api/status')).body, 'T3-04-status');
        assert.ok(st.active.length >= 1 && st.checkpoints.length >= 1);
        fs.writeFileSync(path.join(r, 'main.js'), 'export const s = 2;\n', 'utf8');
        const sv = await httpRequest(started.port, 'POST', '/api/checkpoint/save', { label: 's2' });
        assert.equal(sv.status, 200);
        const rs = await httpRequest(started.port, 'POST', '/api/checkpoint/restore', { id: 'devcoach-cp-001' });
        assert.equal(rs.status, 200);
        assert.equal(normLf(fs.readFileSync(path.join(r, 'main.js'), 'utf8')), 'export const s = 1;\n');
        assertStealthKitCleanInGitStatus(r);
      } finally {
        await stopProcess(boardProc);
      }
    }

    // T3-05: Pre-existing tracked .cursor/ and specs/ across full lifecycle
    {
      const r = path.join(t3Root, 'T3-05');
      createGitRepoFixture(r, {
        files: {
          '.cursor/rules/team.mdc': '---\nalwaysApply: true\n---\n# Team Cursor Rule\n',
          'specs/legacy-api.md': '# Legacy API\n',
          'app.js': '1\n',
        },
      });
      const hCur = sha256File(path.join(r, '.cursor/rules/team.mdc'));
      const hSpec = sha256File(path.join(r, 'specs/legacy-api.md'));
      runContinue(kitPaths.continueScript, ['takeover', '--source', r, '--json'], t3Root);
      runContinue(kitPaths.continueScript, ['mode', '--target', r, '--set', 'managed', '--json'], t3Root);
      runContinue(kitPaths.continueScript, ['mode', '--target', r, '--set', 'stealth', '--json'], t3Root);
      runContinue(kitPaths.continueScript, ['shell-off', '--target', r, '--json'], t3Root);
      assert.equal(sha256File(path.join(r, '.cursor/rules/team.mdc')), hCur);
      assert.equal(sha256File(path.join(r, 'specs/legacy-api.md')), hSpec);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', r, '--json'], t3Root);
    }

    // T3-06: single-adapter takeover (--agents cursor / --agents codex) full lifecycle
    {
      for (const adapter of ['cursor', 'codex']) {
        const r = path.join(t3Root, `T3-06-${adapter}`);
        createGitRepoFixture(r, { files: { 'app.js': '1\n' } });
        runContinue(kitPaths.continueScript, ['takeover', '--source', r, '--agents', adapter, '--json'], t3Root);
        assert.equal(fs.existsSync(path.join(r, '.cursor')), adapter === 'cursor');
        assert.equal(fs.existsSync(path.join(r, '.codex')), adapter === 'codex');
        run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], r);
        runContinue(kitPaths.continueScript, ['mode', '--target', r, '--set', 'managed', '--json'], t3Root);
        run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], r);
        runContinue(kitPaths.continueScript, ['shell-off', '--target', r, '--json'], t3Root);
        runContinue(kitPaths.continueScript, ['clean-check', '--target', r, '--json'], t3Root);
      }
    }

    // T3-07: analyze --direction cached -> takeover (without repeating --direction) -> spec-check gate
    {
      const r = path.join(t3Root, 'T3-07');
      createGitRepoFixture(r, { files: { 'app.js': 'console.log(1);\n' } });
      const an7 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', r, '--direction', '增加分页查询', '--json'], t3Root),
        'T3-07-an'
      );
      trackCacheKey(createdCacheKeys, an7);
      runContinue(kitPaths.continueScript, ['takeover', '--source', r, '--json'], t3Root);
      const sc1 = parseJsonStrict(run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--json'], r), 'T3-07-sc1');
      assert.equal(sc1.ok, true);
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--require-approved'], r, true);
      const slug = sc1.features[0].slug;
      for (const [stageName, filename] of [
        ['brief', 'brief.md'],
        ['prototype', 'prototype.md'],
        ['architecture', 'architecture.md'],
        ['milestone', 'milestone.md'],
      ]) {
        const fp = path.join(r, 'specs/active', slug, filename);
        fs.writeFileSync(
          fp,
          fs.readFileSync(fp, 'utf8').replace(/(?:状态\s*[:：]\s*\S+|status\s*:\s*\S+)/im, '状态: 已确认'),
          'utf8'
        );
        run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', slug, '--stage', stageName], r);
      }
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--require-approved'], r);
    }
    console.log('✅ Tier 3 (跨特性组合测试 T3-01..07) 通过');
  } finally {
    cleanupTrackedCacheKeys(createdCacheKeys);
    rmDirRobust(t3Root);
  }
}

// ============================================================================
// Tier 4: Real-World Application Scenarios (T4-S1..S5)
// ============================================================================
export async function runTier4RealWorldScenarios(ctx) {
  const { cloneSource, tmpRoot, run, rmDirRobust } = ctx;
  const kitPaths = getContinueKitPaths(cloneSource);
  const t4Root = path.join(tmpRoot, 'tier4');
  const createdCacheKeys = new Set();
  fs.mkdirSync(t4Root, { recursive: true });

  try {
    // T4-S1: Node.js CLI/HTTP service from local bare Git remote (order-api.git)
    {
      const remoteBox = path.join(t4Root, 'S1-remotes');
      const { bareUrl, headSha: sha0 } = createBareRemoteFixture(remoteBox, 'order-api', {
        branch: 'main',
        files: {
          'package.json': JSON.stringify({
            name: 'order-api',
            type: 'module',
            scripts: {
              build: 'node -e "process.exit(0)"',
              test: 'node test/server.test.js',
            },
          }),
          'src/server.js': 'export function createOrder(id) { return { id, ok: true }; }\n',
          'test/server.test.js': 'import assert from "node:assert/strict";\nassert.equal(1, 2, "order test failed");\n',
          '.env.example': 'PORT=3000\nDB_URL=sqlite://local.db\n',
          'AGENTS.md': '# Order API Rules\nKeep existing team workflow.\n',
          '.gitignore': 'node_modules/\n',
          'README.md': '# Order API\nOrder processing HTTP service.\n',
        },
      });
      const neutralCwd = path.join(t4Root, 'S1-cwd');
      const ws = path.join(t4Root, 'S1-ws');
      fs.mkdirSync(neutralCwd, { recursive: true });
      fs.mkdirSync(ws, { recursive: true });

      // 1. analyze
      const an = parseJsonStrict(
        runContinue(
          kitPaths.continueScript,
          ['analyze', '--source', bareUrl, '--direction', '修复订单测试并补健康检查', '--json'],
          neutralCwd
        ),
        'T4-S1-analyze'
      );
      trackCacheKey(createdCacheKeys, an);
      assert.equal(an.ok, true);
      assert.equal(an.repoName, 'order-api');
      assert.deepEqual(fs.readdirSync(neutralCwd), []);

      // 2. takeover
      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', bareUrl, '--base-dir', ws, '--json'], neutralCwd),
        'T4-S1-takeover'
      );
      const repoDir = path.join(ws, 'order-api');
      assert.equal(path.resolve(tk.targetDir), path.resolve(repoDir));
      assert.equal(runGit(['rev-parse', 'devcoach-orig-snapshot'], repoDir).trim(), sha0);
      assert.equal(runGit(['rev-parse', 'main'], repoDir).trim(), sha0);
      assert.ok(runGit(['symbolic-ref', '--short', 'HEAD'], repoDir).trim().startsWith('devcoach/continue-'));
      assertStealthKitCleanInGitStatus(repoDir);
      assert.equal(normLf(fs.readFileSync(path.join(repoDir, 'AGENTS.md'), 'utf8')), '# Order API Rules\nKeep existing team workflow.\n');
      assert.equal(normLf(fs.readFileSync(path.join(repoDir, '.gitignore'), 'utf8')), 'node_modules/\n');
      const report = fs.readFileSync(path.join(repoDir, '.dev-coach/reports/takeover-report.md'), 'utf8');
      assert.ok(report.includes('.env') && report.includes('原项目') && report.includes('后续'));

      // 3. spec-check + sequential confirm
      const sc = parseJsonStrict(run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--json'], repoDir), 'T4-S1-spec');
      assert.equal(sc.ok, true);
      for (const [stageName, filename] of [
        ['brief', 'brief.md'],
        ['prototype', 'prototype.md'],
        ['architecture', 'architecture.md'],
        ['milestone', 'milestone.md'],
      ]) {
        const fp = path.join(repoDir, 'specs/active', sc.features[0].slug, filename);
        fs.writeFileSync(fp, fs.readFileSync(fp, 'utf8').replace(/(?:状态\s*[:：]\s*\S+|status\s*:\s*\S+)/im, '状态: 已确认'), 'utf8');
        run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', sc.features[0].slug, '--stage', stageName], repoDir);
      }
      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs', '--require-approved'], repoDir);

      // 4. fix test + checkpoint save
      fs.writeFileSync(
        path.join(repoDir, 'test/server.test.js'),
        'import assert from "node:assert/strict";\nimport { createOrder } from "../src/server.js";\nassert.equal(createOrder(1).ok, true);\n',
        'utf8'
      );
      run(process.execPath, [path.join(repoDir, 'test/server.test.js')], repoDir);
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'fix order test'], repoDir);

      // 5. clean-check (fail) -> shell-off -> clean-check (pass)
      runContinue(kitPaths.continueScript, ['clean-check', '--target', repoDir], t4Root, { expectFailure: true });
      runContinue(kitPaths.continueScript, ['shell-off', '--target', repoDir, '--json'], t4Root);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', repoDir, '--json'], t4Root);
      assert.equal(runGit(['rev-parse', 'main'], repoDir).trim(), sha0);
      assert.ok(fs.readFileSync(path.join(repoDir, 'test/server.test.js'), 'utf8').includes('createOrder(1).ok'));
    }
    console.log('✅ Tier 4 T4-S1 (Node.js 服务远端接管到脱壳交付) 通过');

    // T4-S2: Legacy Python/static multi-file project (no .git, no package.json)
    {
      const legacyDir = path.join(t4Root, 'legacy-portal');
      fs.mkdirSync(legacyDir, { recursive: true });
      writeTreeFiles(legacyDir, {
        'app.py': 'def main():\n    return "portal"\n',
        'requirements.txt': 'flask==3.0.0\n',
        'static/index.html': '<h1>Legacy Portal</h1>\n',
        'static/app.js': 'console.log("portal");\n',
        'README.md': '# Legacy Portal\n',
      });
      const hPy = sha256File(path.join(legacyDir, 'app.py'));
      const hHtml = sha256File(path.join(legacyDir, 'static/index.html'));

      // 1. analyze -> no .git
      const an = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', legacyDir, '--json'], t4Root),
        'T4-S2-analyze'
      );
      trackCacheKey(createdCacheKeys, an);
      assert.equal(an.isGit, false);
      assert.ok(!fs.existsSync(path.join(legacyDir, '.git')));

      // 2. takeover
      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', legacyDir, '--json'], t4Root),
        'T4-S2-takeover'
      );
      assert.equal(tk.ok, true);
      assert.ok(fs.existsSync(path.join(legacyDir, '.git')));
      assert.ok(runGit(['rev-parse', '--verify', 'refs/tags/devcoach-orig-snapshot'], legacyDir).trim());
      assert.equal(sha256File(path.join(legacyDir, 'app.py')), hPy);
      assert.equal(sha256File(path.join(legacyDir, 'static/index.html')), hHtml);
      assertStealthKitCleanInGitStatus(legacyDir);

      // 3-4. mode managed -> doctor -> mode stealth -> doctor
      runContinue(kitPaths.continueScript, ['mode', '--target', legacyDir, '--set', 'managed', '--json'], t4Root);
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], legacyDir);
      runContinue(kitPaths.continueScript, ['mode', '--target', legacyDir, '--set', 'stealth', '--json'], t4Root);
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], legacyDir);

      // 5. shell-off -> clean-check
      runContinue(kitPaths.continueScript, ['shell-off', '--target', legacyDir, '--json'], t4Root);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', legacyDir, '--json'], t4Root);
      assert.equal(sha256File(path.join(legacyDir, 'app.py')), hPy);
      assert.equal(sha256File(path.join(legacyDir, 'static/index.html')), hHtml);
    }
    console.log('✅ Tier 4 T4-S2 (无 Git 遗留 Python/静态项目接管) 通过');

    // T4-S3: Pre-dirty Git repo + Chinese filenames + missing global Git identity
    {
      const emptyGitEnv = makeEmptyGitConfigEnv(t4Root);
      const cnRepo = path.join(t4Root, '中文老项目');
      createGitRepoFixture(cnRepo, {
        branch: 'main',
        files: {
          'package.json': JSON.stringify({ name: 'cn-legacy', scripts: { test: 'node -e "process.exit(0)"' } }),
          'src/功能模块.js': 'export const step = 1;\n',
        },
        dirtyFiles: {
          'src/功能模块.js': 'export const step = 2; // wip\n',
        },
        untrackedFiles: {
          '文档/临时笔记.md': '# 临时笔记\n尚未提交的思路。\n',
        },
      });

      const an = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', cnRepo, '--json'], t4Root, { env: emptyGitEnv }),
        'T4-S3-analyze'
      );
      trackCacheKey(createdCacheKeys, an);
      assert.equal(an.hasDirtyChanges, true);

      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', cnRepo, '--json'], t4Root, { env: emptyGitEnv }),
        'T4-S3-takeover'
      );
      assert.equal(tk.ok, true);
      assert.equal(normLf(fs.readFileSync(path.join(cnRepo, 'src/功能模块.js'), 'utf8')), 'export const step = 2; // wip\n');
      assert.equal(normLf(fs.readFileSync(path.join(cnRepo, '文档/临时笔记.md'), 'utf8')), '# 临时笔记\n尚未提交的思路。\n');
      const rep = fs.readFileSync(path.join(cnRepo, '.dev-coach/reports/takeover-report.md'), 'utf8');
      assert.ok(rep.includes('功能模块.js') || rep.includes('临时笔记.md'));

      runExec(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', '保留未提交功能并建档'], cnRepo, {
        env: emptyGitEnv,
      });
      const cpList = parseJsonStrict(
        runExec(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'list', '--json'], cnRepo, { env: emptyGitEnv }),
        'T4-S3-cp'
      );
      assert.equal(cpList.length, 1);

      fs.writeFileSync(
        path.join(cnRepo, 'qa/reports/2026-12-13-release-test.md'),
        [
          '# 交付整体测试报告',
          '',
          '- 结论: 建议交付',
          '',
          '## 测试基准与范围',
          '- 中文模块测试',
          '',
          '## 自动验证证据',
          '- test 通过',
          '',
          '## 缺陷清单（缺陷单）',
          '无',
          '',
          '## 人工终检清单',
          '1. 确认功能模块正常',
          '',
        ].join('\n'),
        'utf8'
      );
      run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--require-pass'], cnRepo);
      runContinue(kitPaths.continueScript, ['shell-off', '--target', cnRepo, '--json'], t4Root, { env: emptyGitEnv });
      runContinue(kitPaths.continueScript, ['clean-check', '--target', cnRepo, '--json'], t4Root, { env: emptyGitEnv });
      assert.ok(fs.existsSync(path.join(cnRepo, 'src/功能模块.js')));
      assert.ok(fs.existsSync(path.join(cnRepo, '文档/临时笔记.md')));
    }
    console.log('✅ Tier 4 T4-S3 (中文脏工作区与无全局 Git 身份场景) 通过');

    // T4-S4: 0-commit fresh Git repo with untracked README.md & .gitignore
    {
      const freshRepo = path.join(t4Root, 'fresh-git');
      createGitRepoFixture(freshRepo, {
        branch: 'main',
        commits: false,
        files: {
          'README.md': '# Fresh\n',
          '.gitignore': '*.log\n',
        },
      });
      const an = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', freshRepo, '--json'], t4Root),
        'T4-S4-analyze'
      );
      trackCacheKey(createdCacheKeys, an);
      assert.equal(an.isGit, true);
      assert.equal(an.hasCommits, false);

      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', freshRepo, '--json'], t4Root),
        'T4-S4-takeover'
      );
      assert.equal(tk.ok, true);
      assert.ok(runGit(['rev-parse', '--verify', 'refs/tags/devcoach-orig-snapshot'], freshRepo).trim());
      assert.ok(runGit(['symbolic-ref', '--short', 'HEAD'], freshRepo).trim().startsWith('devcoach/continue-'));
      assert.equal(normLf(fs.readFileSync(path.join(freshRepo, '.gitignore'), 'utf8')), '*.log\n');
      assertStealthKitCleanInGitStatus(freshRepo);

      run(process.execPath, ['.dev-coach/scripts/spec-check.mjs'], freshRepo);
      fs.writeFileSync(path.join(freshRepo, 'index.js'), 'console.log("fresh");\n', 'utf8');
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'init app'], freshRepo);
      runContinue(kitPaths.continueScript, ['shell-off', '--target', freshRepo, '--json'], t4Root);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', freshRepo, '--json'], t4Root);
      assert.ok(fs.existsSync(path.join(freshRepo, 'README.md')) && fs.existsSync(path.join(freshRepo, 'index.js')));
    }
    console.log('✅ Tier 4 T4-S4 (0 提交空白 Git 仓库场景) 通过');

    // T4-S5: Multi-module monorepo with explicit --target, managed mode, qa-check --require-pass & clean delivery
    {
      const remoteBox = path.join(t4Root, 'S5-remotes');
      const { bareUrl, headSha: sha0 } = createBareRemoteFixture(remoteBox, 'shop-monorepo', {
        branch: 'main',
        files: {
          'package.json': JSON.stringify({
            name: 'shop-monorepo',
            type: 'module',
            scripts: {
              build: 'node -e "process.exit(0)"',
              test: 'node -e "process.exit(0)"',
            },
          }),
          'frontend/index.html': '<div id="app"></div>\n',
          'api/server.mjs': 'export const ok = true;\n',
          'shared/format.mjs': 'export const fmt = (v) => String(v);\n',
        },
      });
      const customTarget = path.join(t4Root, 'deliverables', 'shop-custom');
      const an5 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', bareUrl, '--json'], t4Root),
        'T4-S5-analyze'
      );
      trackCacheKey(createdCacheKeys, an5);
      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', bareUrl, '--target', customTarget, '--json'], t4Root),
        'T4-S5-takeover'
      );
      assert.equal(path.resolve(tk.targetDir), path.resolve(customTarget));
      runContinue(kitPaths.continueScript, ['mode', '--target', customTarget, '--set', 'managed', '--json'], t4Root);
      run(process.execPath, ['.dev-coach/scripts/doctor.mjs'], customTarget);

      fs.writeFileSync(
        path.join(customTarget, 'shared/format.mjs'),
        'export const fmt = (v) => String(v).trim();\n',
        'utf8'
      );
      runGit(['add', 'shared/format.mjs'], customTarget);
      runGit(['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'feat: trim fmt'], customTarget);

      fs.writeFileSync(
        path.join(customTarget, 'qa/reports/2026-12-13-release-test.md'),
        [
          '# 交付整体测试报告（shop-monorepo）',
          '',
          '- 结论: 建议交付',
          '',
          '## 测试基准与范围',
          '- 前端、API 与公共格式化模块',
          '',
          '## 自动验证证据',
          '- build 与 test 均通过',
          '',
          '## 缺陷清单（缺陷单）',
          '无',
          '',
          '## 人工终检清单',
          '1. 检查页面渲染',
          '',
        ].join('\n'),
        'utf8'
      );
      const qaOut = parseJsonStrict(
        run(process.execPath, ['.dev-coach/scripts/qa-check.mjs', '--require-pass', '--json'], customTarget),
        'T4-S5-qa'
      );
      assert.equal(qaOut.ok, true);

      runContinue(kitPaths.continueScript, ['shell-off', '--target', customTarget, '--json'], t4Root);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', customTarget, '--json'], t4Root);
      for (const dirName of ['.dev-coach', '.cursor', '.codex', 'specs', 'qa', 'AGENTS.md']) {
        assert.ok(!fs.existsSync(path.join(customTarget, dirName)), `T4-S5: 脱壳后不应残留 ${dirName}`);
      }
      assert.equal(runGit(['rev-parse', 'main'], customTarget).trim(), sha0);
      assert.ok(fs.readFileSync(path.join(customTarget, 'shared/format.mjs'), 'utf8').includes('trim()'));
    }
    console.log('✅ Tier 4 T4-S5 (多模块工作区显式目录+完整纳管+QA 门禁+脱壳交付) 通过');
  } finally {
    cleanupTrackedCacheKeys(createdCacheKeys);
    rmDirRobust(t4Root);
  }
}

// ============================================================================
// Tier 5: Adversarial Coverage Hardening (T5-01..15)
// ============================================================================
export async function runTier5AdversarialHardening(ctx) {
  const { cloneSource, tmpRoot, run, rmDirRobust } = ctx;
  const kitPaths = getContinueKitPaths(cloneSource);
  const t5Root = path.join(tmpRoot, 'tier5');
  const createdCacheKeys = new Set();
  fs.mkdirSync(t5Root, { recursive: true });

  try {
    // T5-01 (H1): managed mode + checkpoint.mjs save -> shell-off -> clean-check
    {
      // T5-01a: without pre-existing AGENTS.md
      const r1 = path.join(t5Root, 'T5-01a');
      const { headSha: sha0 } = createGitRepoFixture(r1, {
        branch: 'main',
        files: { 'app.js': 'export const v = 1;\n' },
      });
      const tk1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', r1, '--mode', 'managed', '--json'], t5Root),
        'T5-01a-tk'
      );
      assert.equal(tk1.ok, true);
      fs.writeFileSync(path.join(r1, 'app.js'), 'export const v = 2;\n', 'utf8');
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'slice 1'], r1);
      const so1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', r1, '--json'], t5Root),
        'T5-01a-so'
      );
      assert.equal(so1.ok, true);
      assert.equal(so1.clean, true);
      const cc1 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', r1, '--json'], t5Root),
        'T5-01a-cc'
      );
      assert.equal(cc1.ok, true);
      assert.equal(cc1.clean, true);
      assert.equal(runGit(['status', '--porcelain'], r1).trim(), '');
      assert.equal(normLf(fs.readFileSync(path.join(r1, 'app.js'), 'utf8')), 'export const v = 2;\n');
      assert.equal(runGit(['rev-parse', 'main'], r1).trim(), sha0);
      assert.equal(runGit(['rev-parse', 'devcoach-orig-snapshot'], r1).trim(), sha0);

      // T5-01b: with pre-existing tracked AGENTS.md
      const r2 = path.join(t5Root, 'T5-01b');
      const { headSha: sha0b } = createGitRepoFixture(r2, {
        branch: 'main',
        files: { 'AGENTS.md': '# Team\r\nKeep intact.\r\n', 'app.js': '1\n' },
      });
      const origAgentsHash = sha256File(path.join(r2, 'AGENTS.md'));
      runContinue(kitPaths.continueScript, ['takeover', '--source', r2, '--mode', 'managed', '--json'], t5Root);
      fs.writeFileSync(path.join(r2, 'app.js'), '2\n', 'utf8');
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'slice 1'], r2);
      const so2 = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', r2, '--json'], t5Root),
        'T5-01b-so'
      );
      assert.equal(so2.ok, true);
      assert.equal(so2.clean, true);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', r2, '--json'], t5Root);
      assert.equal(sha256File(path.join(r2, 'AGENTS.md')), origAgentsHash);
      assert.equal(runGit(['status', '--porcelain'], r2).trim(), '');
      assert.equal(normLf(fs.readFileSync(path.join(r2, 'app.js'), 'utf8')), '2\n');
      assert.equal(runGit(['rev-parse', 'main'], r2).trim(), sha0b);
      assert.equal(runGit(['rev-parse', 'devcoach-orig-snapshot'], r2).trim(), sha0b);
    }

    // T5-02 (H4): pre-existing untracked user files inside .cursor/ and specs/ preserved across takeover & shell-off
    {
      const r = path.join(t5Root, 'T5-02');
      createGitRepoFixture(r, {
        branch: 'main',
        files: { 'app.js': 'console.log(1);\n' },
        untrackedFiles: {
          '.cursor/mcp.json': '{"user":true}\n',
          'specs/user-notes.md': '# My Notes\nKeep me.\n',
        },
      });
      const mcpHash = sha256File(path.join(r, '.cursor/mcp.json'));
      const notesHash = sha256File(path.join(r, 'specs/user-notes.md'));
      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', r, '--json'], t5Root),
        'T5-02-tk'
      );
      assert.equal(tk.ok, true);
      const so = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', r, '--json'], t5Root),
        'T5-02-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      const cc = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', r, '--json'], t5Root),
        'T5-02-cc'
      );
      assert.equal(cc.ok, true);
      assert.equal(cc.clean, true);
      assert.equal(sha256File(path.join(r, '.cursor/mcp.json')), mcpHash);
      assert.equal(sha256File(path.join(r, 'specs/user-notes.md')), notesHash);
    }

    // T5-03 (H2): percent-encoded file:// URL segment decoded in deriveRepoName
    {
      const remoteBox = path.join(t5Root, 'T5-03-remotes');
      const ws = path.join(t5Root, 'T5-03-ws');
      fs.mkdirSync(ws, { recursive: true });
      const { bareUrl } = createBareRemoteFixture(remoteBox, 'My 中文 Repo', {
        branch: 'main',
        files: { 'index.js': 'console.log("cn");\n' },
      });
      const an = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', bareUrl, '--json'], t5Root),
        'T5-03-an'
      );
      trackCacheKey(createdCacheKeys, an);
      assert.equal(an.ok, true);
      assert.equal(an.repoName, 'My 中文 Repo');
      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', bareUrl, '--base-dir', ws, '--json'], t5Root),
        'T5-03-tk'
      );
      assert.equal(tk.ok, true);
      assert.equal(path.resolve(tk.targetDir), path.resolve(path.join(ws, 'My 中文 Repo')));
      assert.ok(fs.existsSync(path.join(ws, 'My 中文 Repo', 'index.js')));
    }

    // T5-04 (H3): relative bare repo path ./rel-bare.git works in analyze & takeover
    {
      const { bareDir } = createBareRemoteFixture(t5Root, 'rel-bare', {
        branch: 'main',
        files: { 'main.js': 'export const ok = true;\n' },
      });
      assert.ok(fs.existsSync(bareDir));
      const wsRel = path.join(t5Root, 'T5-04-ws');
      fs.mkdirSync(wsRel, { recursive: true });
      const an = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', './rel-bare.git', '--json'], t5Root),
        'T5-04-an'
      );
      trackCacheKey(createdCacheKeys, an);
      assert.equal(an.ok, true);
      assert.equal(an.repoName, 'rel-bare');
      const tk = parseJsonStrict(
        runContinue(
          kitPaths.continueScript,
          ['takeover', '--source', './rel-bare.git', '--base-dir', './T5-04-ws', '--json'],
          t5Root
        ),
        'T5-04-tk'
      );
      assert.equal(tk.ok, true);
      const cloned = path.join(wsRel, 'rel-bare');
      assert.equal(path.resolve(tk.targetDir), path.resolve(cloned));
      assert.ok(runGit(['rev-parse', '--verify', 'refs/tags/devcoach-orig-snapshot'], cloned).trim());
      assert.ok(runGit(['symbolic-ref', '--short', 'HEAD'], cloned).trim().startsWith('devcoach/continue-'));
    }

    // T5-05 (H5): JS test file path containing spaces executes cleanly in baselineProbe
    {
      const r = path.join(t5Root, 'T5-05');
      createGitRepoFixture(r, {
        branch: 'main',
        files: {
          'package.json': JSON.stringify({ name: 'space-test', type: 'module' }),
          'test/my feature.test.mjs':
            "import assert from 'node:assert/strict';\nimport test from 'node:test';\ntest('space path', () => { assert.equal(1, 1); });\n",
        },
      });
      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', r, '--json'], t5Root),
        'T5-05-tk'
      );
      assert.equal(tk.ok, true);
      assert.equal(tk.baselineProbe.status, 'passed');
      assert.ok(Array.isArray(tk.baselineProbe.executed) && tk.baselineProbe.executed.length === 1);
      assert.equal(tk.baselineProbe.executed[0].ok, true);
    }

    // T5-06 (H6): mode --set stealth self-heals after standalone bootstrap.mjs overwrite
    {
      const r = path.join(t5Root, 'T5-06');
      createGitRepoFixture(r, {
        branch: 'main',
        files: {
          'AGENTS.md': '# Tracked CRLF\r\nDo not modify.\r\n',
          'app.js': 'console.log(1);\n',
        },
      });
      const origAgentsHash = sha256File(path.join(r, 'AGENTS.md'));
      runContinue(kitPaths.continueScript, ['takeover', '--source', r, '--mode', 'stealth', '--json'], t5Root);
      run(process.execPath, [kitPaths.bootstrapScript, '--target', r], t5Root);
      const md = parseJsonStrict(
        runContinue(
          path.join(r, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', r, '--set', 'stealth', '--json'],
          t5Root
        ),
        'T5-06-mode'
      );
      assert.equal(md.ok, true);
      assert.equal(md.mode, 'stealth');
      assert.equal(md.kitStatusClean, true);
      assert.equal(sha256File(path.join(r, 'AGENTS.md')), origAgentsHash);
      const stateAfter = JSON.parse(fs.readFileSync(path.join(r, '.dev-coach', 'state.json'), 'utf8'));
      assert.equal(stateAfter.mode, 'stealth');
      assertStealthKitCleanInGitStatus(r);
    }

    // T5-07 (H8): colon-namespaced watch script (npm run test:watch) skipped without 15s timeout
    {
      const r = path.join(t5Root, 'T5-07');
      createGitRepoFixture(r, {
        branch: 'main',
        files: {
          'package.json': JSON.stringify({
            name: 'watch-colon',
            scripts: {
              test: 'npm run test:watch',
              'test:watch': 'node -e "setInterval(()=>{},1000)"',
            },
          }),
        },
      });
      const start = Date.now();
      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', r, '--json'], t5Root, { timeout: 10000 }),
        'T5-07-tk'
      );
      const elapsed = Date.now() - start;
      assert.equal(tk.ok, true);
      assert.ok(elapsed < 10000, `T5-07: watch 脚本应立即跳过而非超时（实际 ${elapsed}ms）`);
      assert.notEqual(tk.baselineProbe.status, 'failed');
      assert.equal((tk.baselineProbe.executed || []).length, 0);
    }

    // T5-08 (H13): installed .dev-coach/scripts/continue.mjs takeover fails fast without mutating non-Git dir
    {
      const host = path.join(t5Root, 'T5-08-host');
      const victim = path.join(t5Root, 'T5-08-victim');
      fs.mkdirSync(host, { recursive: true });
      fs.mkdirSync(victim, { recursive: true });
      fs.writeFileSync(path.join(victim, 'app.js'), 'console.log(1);\n', 'utf8');
      run(process.execPath, [kitPaths.bootstrapScript, '--target', host], t5Root);
      const errOut = runContinue(
        path.join(host, '.dev-coach', 'scripts', 'continue.mjs'),
        ['takeover', '--source', victim, '--json'],
        t5Root,
        { expectFailure: true }
      );
      const errJson = parseJsonStrict(errOut, 'T5-08');
      assert.equal(errJson.ok, false);
      assert.ok(errJson.error.includes('bootstrap.mjs'));
      assert.ok(!fs.existsSync(path.join(victim, '.git')), 'T5-08: fail-fast 失败后不得创建 .git');
      assert.ok(!fs.existsSync(path.join(victim, '.dev-coach')), 'T5-08: fail-fast 失败后不得创建 .dev-coach');
    }

    // T5-09 (H7): Git worktree (.git file) across analyze -> takeover -> shell-off -> clean-check
    {
      const wtMain = path.join(t5Root, 'T5-09-main');
      const wtFeat = path.join(t5Root, 'T5-09-worktree');
      createGitRepoFixture(wtMain, {
        branch: 'main',
        files: { 'index.js': 'console.log("wt");\n' },
      });
      runGit(['worktree', 'add', '-b', 'feat/wt', wtFeat], wtMain);
      assert.ok(fs.statSync(path.join(wtFeat, '.git')).isFile(), 'T5-09: worktree .git 应为文件');
      const an = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', wtFeat, '--json'], t5Root),
        'T5-09-an'
      );
      trackCacheKey(createdCacheKeys, an);
      assert.equal(an.ok, true);
      assert.equal(an.isGit, true);
      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', wtFeat, '--json'], t5Root),
        'T5-09-tk'
      );
      assert.equal(tk.ok, true);
      assert.equal(tk.gitStatusClean, true);
      const so = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', wtFeat, '--json'], t5Root),
        'T5-09-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', wtFeat, '--json'], t5Root);
    }

    // T5-10 (H9): special path characters App (v2) & Test across analyze -> takeover -> shell-off
    {
      const spDir = path.join(t5Root, 'App (v2) & Test');
      createGitRepoFixture(spDir, {
        branch: 'main',
        files: {
          'package.json': JSON.stringify({
            name: 'app-v2',
            scripts: { test: 'node -e "process.exit(0)"' },
          }),
          'index.js': 'console.log("special");\n',
        },
      });
      const an = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', spDir, '--json'], t5Root),
        'T5-10-an'
      );
      trackCacheKey(createdCacheKeys, an);
      assert.equal(an.ok, true);
      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', spDir, '--json'], t5Root),
        'T5-10-tk'
      );
      assert.equal(tk.ok, true);
      assert.equal(tk.baselineProbe.status, 'passed');
      const so = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', spDir, '--json'], t5Root),
        'T5-10-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', spDir, '--json'], t5Root);
    }

    // T5-11 (P2/P2b): managed mode + checkpoint save + archive specs/active/<slug>/ & delete .cursor/rules/dev-coach.mdc -> shell-off
    {
      const r = path.join(t5Root, 'T5-11');
      createGitRepoFixture(r, {
        branch: 'main',
        files: { 'app.js': 'export const ok = true;\n' },
      });
      const tk = parseJsonStrict(
        runContinue(
          kitPaths.continueScript,
          ['takeover', '--source', r, '--mode', 'managed', '--direction', 'add auth', '--json'],
          t5Root
        ),
        'T5-11-tk'
      );
      assert.equal(tk.ok, true);
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'impl auth'], r);

      const activeSlug = tk.specsSlug;
      const activeDir = path.join(r, 'specs', 'active', activeSlug);
      const archiveDir = path.join(r, 'specs', 'archive', `2026-12-13-${activeSlug}`);
      assert.ok(fs.existsSync(activeDir), `T5-11: 缺少 specs/active/${activeSlug}`);
      fs.mkdirSync(path.dirname(archiveDir), { recursive: true });
      fs.renameSync(activeDir, archiveDir);
      fs.writeFileSync(path.join(r, 'specs', 'current', 'auth.md'), '# Auth Spec\n', 'utf8');
      fs.rmSync(path.join(r, '.cursor', 'rules', 'dev-coach.mdc'), { force: true });

      const so = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', r, '--json'], t5Root),
        'T5-11-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      const cc = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', r, '--json'], t5Root),
        'T5-11-cc'
      );
      assert.equal(cc.ok, true);
      assert.equal(cc.clean, true);
      assert.equal(runGit(['status', '--porcelain'], r).trim(), '', 'T5-11: 脱壳后 git status 必须为空');
    }

    // T5-12 (P6): takeover --source <git-worktree> --target <copyDir> isolates .git & leaves source worktree/main untouched
    {
      const wtMain = path.join(t5Root, 'T5-12-main');
      const wtFeat = path.join(t5Root, 'T5-12-wt-feat');
      const copyDir = path.join(t5Root, 'T5-12-copy');
      createGitRepoFixture(wtMain, {
        branch: 'main',
        files: { 'index.js': 'console.log("main");\n' },
      });
      runGit(['worktree', 'add', '-b', 'feat', wtFeat], wtMain);
      fs.writeFileSync(path.join(wtFeat, 'feat.js'), 'export const feat = 1;\n', 'utf8');
      runGit(['add', 'feat.js'], wtFeat);
      runGit(['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-m', 'feat commit'], wtFeat);
      fs.writeFileSync(path.join(wtFeat, 'wip.txt'), 'uncommitted wip\n', 'utf8');

      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', wtFeat, '--target', copyDir, '--json'], t5Root),
        'T5-12-tk'
      );
      assert.equal(tk.ok, true);
      assert.equal(runGit(['symbolic-ref', '--short', 'HEAD'], wtFeat).trim(), 'feat', 'T5-12: --source worktree 分支不得被篡改');
      assert.equal(runGit(['tag', '-l', 'devcoach-orig-snapshot'], wtMain).trim(), '', 'T5-12: 主仓库不得被写入快照 tag');
      assert.ok(fs.statSync(path.join(copyDir, '.git')).isDirectory(), 'T5-12: targetDir/.git 必须为独立目录');
      assert.equal(normLf(fs.readFileSync(path.join(copyDir, 'wip.txt'), 'utf8')), 'uncommitted wip\n');
      assert.ok(runGit(['symbolic-ref', '--short', 'HEAD'], copyDir).trim().startsWith('devcoach/continue-'));

      const so = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', copyDir, '--json'], t5Root),
        'T5-12-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      runContinue(kitPaths.continueScript, ['clean-check', '--target', copyDir, '--json'], t5Root);
    }

    // T5-13 (P3a/P3b): standalone bootstrap.mjs (no pre-existing AGENTS.md) + checkpoint.mjs save -> mode --set stealth & shell-off
    {
      // T5-13a: mode --set stealth deletes AGENTS.md with kitStatusClean: true
      const rMode = path.join(t5Root, 'T5-13a');
      createGitRepoFixture(rMode, {
        branch: 'main',
        files: { 'app.js': 'console.log(1);\n' },
      });
      run(process.execPath, [kitPaths.bootstrapScript, '--target', rMode], t5Root);
      assert.equal(JSON.parse(fs.readFileSync(path.join(rMode, '.dev-coach', 'state.json'), 'utf8')).createdAgentsMd, true);
      // Idempotent re-run must preserve createdAgentsMd: true
      run(process.execPath, [kitPaths.bootstrapScript, '--target', rMode], t5Root);
      assert.equal(JSON.parse(fs.readFileSync(path.join(rMode, '.dev-coach', 'state.json'), 'utf8')).createdAgentsMd, true);
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'c1'], rMode);
      const md = parseJsonStrict(
        runContinue(
          path.join(rMode, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', rMode, '--set', 'stealth', '--json'],
          t5Root
        ),
        'T5-13a-mode'
      );
      assert.equal(md.ok, true);
      assert.equal(md.mode, 'stealth');
      assert.equal(md.kitStatusClean, true, 'T5-13a: mode --set stealth 必须返回 kitStatusClean: true');
      assert.ok(!fs.existsSync(path.join(rMode, 'AGENTS.md')), 'T5-13a: mode --set stealth 应删除套件新建的 AGENTS.md');
      assert.equal(runGit(['status', '--porcelain'], rMode).trim(), '');

      // T5-13b: shell-off deletes AGENTS.md and passes clean-check with empty git status
      const rShell = path.join(t5Root, 'T5-13b');
      createGitRepoFixture(rShell, {
        branch: 'main',
        files: { 'app.js': 'console.log(1);\n' },
      });
      run(process.execPath, [kitPaths.bootstrapScript, '--target', rShell], t5Root);
      run(process.execPath, ['.dev-coach/scripts/checkpoint.mjs', 'save', 'c1'], rShell);
      const so = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', rShell, '--json'], t5Root),
        'T5-13b-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      assert.ok(!fs.existsSync(path.join(rShell, 'AGENTS.md')), 'T5-13b: shell-off 应删除套件新建的 AGENTS.md');
      const cc = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', rShell, '--json'], t5Root),
        'T5-13b-cc'
      );
      assert.equal(cc.ok, true);
      assert.equal(cc.clean, true);
      assert.equal(runGit(['status', '--porcelain'], rShell).trim(), '', 'T5-13b: shell-off 后 git status 必须为空');
    }

    // T5-14 (P7): npm --prefix sub run test:watch skipped immediately without 15s timeout
    {
      const r = path.join(t5Root, 'T5-14');
      createGitRepoFixture(r, {
        branch: 'main',
        files: {
          'package.json': JSON.stringify({
            name: 'prefix-watch',
            scripts: {
              test: 'npm --prefix sub run test:watch',
            },
          }),
          'sub/package.json': JSON.stringify({
            name: 'sub-pkg',
            scripts: {
              'test:watch': 'node -e "setInterval(()=>{},1000)"',
            },
          }),
        },
      });
      const start = Date.now();
      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', r, '--json'], t5Root, { timeout: 10000 }),
        'T5-14-tk'
      );
      const elapsed = Date.now() - start;
      assert.equal(tk.ok, true);
      assert.ok(elapsed < 10000, `T5-14: --prefix 后的 watch 脚本应立即跳过而非超时（实际 ${elapsed}ms）`);
      assert.notEqual(tk.baselineProbe.status, 'failed');
      assert.equal((tk.baselineProbe.executed || []).length, 0);
    }

    // T5-15 (P5b): standalone bootstrap.mjs + qa/reports/2026-12-13-release-test.md -> shell-off deletes report & leaves git status empty
    {
      const r = path.join(t5Root, 'T5-15');
      createGitRepoFixture(r, {
        branch: 'main',
        files: { 'app.js': 'console.log(1);\n' },
      });
      run(process.execPath, [kitPaths.bootstrapScript, '--target', r], t5Root);
      const reportPath = path.join(r, 'qa', 'reports', '2026-12-13-release-test.md');
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, '# Release Test Report\n- 结论: 建议交付\n', 'utf8');
      const so = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', r, '--json'], t5Root),
        'T5-15-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      assert.ok(!fs.existsSync(reportPath), 'T5-15: shell-off 必须清理独立部署后的 qa/reports/*.md');
      assert.equal(runGit(['status', '--porcelain'], r).trim(), '', 'T5-15: shell-off 后 git status 必须为空');
    }

    // T5-16 (T5-BUG-3): takeover --source <repo> --target <copy> with mutual symlink/junction loop & broken link must not crash
    {
      const rLoop = path.join(t5Root, 'T5-16-src');
      const rLoopCopy = path.join(t5Root, 'T5-16-copy');
      fs.mkdirSync(rLoop, { recursive: true });
      fs.writeFileSync(path.join(rLoop, 'app.js'), 'export const loopSafe = true;\n', 'utf8');
      fs.writeFileSync(path.join(rLoop, 'README.md'), '# Loop Test\n', 'utf8');
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      fs.symlinkSync(path.join(rLoop, 'loopB'), path.join(rLoop, 'loopA'), linkType);
      fs.symlinkSync(path.join(rLoop, 'loopA'), path.join(rLoop, 'loopB'), linkType);
      fs.symlinkSync(path.join(rLoop, 'nonexistent-shared'), path.join(rLoop, 'shared'), linkType);

      const an = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', rLoop, '--json'], t5Root),
        'T5-16-an'
      );
      trackCacheKey(createdCacheKeys, an);
      assert.equal(an.ok, true);

      const tk = parseJsonStrict(
        runContinue(
          kitPaths.continueScript,
          ['takeover', '--source', rLoop, '--target', rLoopCopy, '--skip-probe', '--json'],
          t5Root
        ),
        'T5-16-tk'
      );
      assert.equal(tk.ok, true);
      assert.ok(fs.existsSync(path.join(rLoopCopy, 'app.js')), 'T5-16: 副本应保留业务源码');
      assert.ok(fs.lstatSync(path.join(rLoopCopy, 'loopA')).isSymbolicLink(), 'T5-16: 副本应保留符号链接/联接而不递归展开');

      const so = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', rLoopCopy, '--json'], t5Root),
        'T5-16-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
    }

    // T5-17 (T5-BUG-7): dangling symlink/junction inside specs/active/ must be detected by clean-check and removed by shell-off
    {
      const rDangle = path.join(t5Root, 'T5-17');
      createGitRepoFixture(rDangle, {
        branch: 'main',
        files: { 'app.js': 'export const ok = true;\n' },
      });
      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', rDangle, '--skip-probe', '--json'], t5Root),
        'T5-17-tk'
      );
      assert.equal(tk.ok, true);

      const activeS1 = path.join(rDangle, 'specs', 'active', 's1');
      fs.mkdirSync(activeS1, { recursive: true });
      const brokenSub = path.join(activeS1, 'broken-sub');
      fs.symlinkSync(
        path.join(rDangle, 'nonexistent-target'),
        brokenSub,
        process.platform === 'win32' ? 'junction' : 'dir'
      );

      const ccBefore = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['clean-check', '--target', rDangle, '--json'], t5Root, {
          expectFailure: true,
        }),
        'T5-17-cc-before'
      );
      assert.equal(ccBefore.clean, false);
      assert.ok(
        ccBefore.findings.some((f) => f.path === 'specs/active/s1/broken-sub'),
        'T5-17: clean-check 必须检出 specs/active/s1/broken-sub 悬空链接'
      );

      const so = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', rDangle, '--json'], t5Root),
        'T5-17-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      assert.throws(() => fs.lstatSync(brokenSub), 'T5-17: shell-off 后不得残留 specs/active/s1/broken-sub');
      assert.ok(!fs.existsSync(path.join(rDangle, 'specs')), 'T5-17: shell-off 后 specs/ 应已彻底清空');
    }

    // T5-18 (T5-BUG-1 & T5-BUG-2): continue.mjs analyze + takeover on Chinese root docs & subdirs
    {
      const rCn = path.join(t5Root, 'T5-18-cn');
      createGitRepoFixture(rCn, {
        branch: 'main',
        files: {
          'README.md': '# 电商系统\n\n入口 `源码/入口.mjs`。\n',
          '架构规划.md': '# 架构规划\n\n模块说明。\n',
          '备货规则.md': '# 备货规则\n\n旧脚本 `node 源码/失效脚本.mjs`。\n',
          '网站说明/商品详情.md': '# 商品详情\n\n目录 `不存在中文目录/`。\n',
          '数据库说明/init.sql': 'CREATE TABLE t (id INT);\n',
          '源码/入口.mjs': 'export const ready = true;\n',
        },
      });
      const hArch = sha256File(path.join(rCn, '架构规划.md'));
      const hRule = sha256File(path.join(rCn, '备货规则.md'));

      const an = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['analyze', '--source', rCn, '--json'], t5Root),
        'T5-18-an'
      );
      trackCacheKey(createdCacheKeys, an);
      assert.equal(an.ok, true);
      assert.equal(an.legacyDocs.count, 4, 'T5-18: analyze 应识别 4 份中文/常规文档');
      assert.ok(
        an.legacyDocs.docs.some((d) => d.relPath === '架构规划.md' && d.suggestedTarget === 'specs/current/架构规划.md'),
        'T5-18: 架构规划.md 目标应为 specs/current/架构规划.md'
      );
      assert.ok(
        an.legacyDocs.docs.some((d) => d.relPath === '备货规则.md' && d.suggestedTarget === 'specs/current/备货规则.md'),
        'T5-18: 备货规则.md 目标应为 specs/current/备货规则.md'
      );
      assert.ok(
        an.legacyDocs.truthSources.some((t) => t.relPath === '数据库说明/init.sql' && t.kind === 'schema'),
        'T5-18: truthSources 应识别 数据库说明/init.sql'
      );

      const tk = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['takeover', '--source', rCn, '--skip-probe', '--json'], t5Root),
        'T5-18-tk'
      );
      assert.equal(tk.ok, true);
      assert.equal(tk.gitStatusClean, true);
      const indexMd = fs.readFileSync(path.join(rCn, 'specs/current/legacy-docs-index.md'), 'utf8');
      for (const token of [
        '架构规划.md',
        '备货规则.md',
        '网站说明/商品详情.md',
        'specs/current/架构规划.md',
        'specs/current/备货规则.md',
        '数据库说明/init.sql',
      ]) {
        assert.ok(indexMd.includes(token), `T5-18: legacy-docs-index.md 缺少 ${token}`);
      }
      assert.equal(sha256File(path.join(rCn, '架构规划.md')), hArch);
      assert.equal(sha256File(path.join(rCn, '备货规则.md')), hRule);

      const so = parseJsonStrict(
        runContinue(kitPaths.continueScript, ['shell-off', '--target', rCn, '--json'], t5Root),
        'T5-18-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      assert.equal(runGit(['status', '--porcelain'], rCn).trim(), '');
    }

    console.log('✅ Tier 5 (对抗性边界加固测试 T5-01..18) 通过');
  } finally {
    cleanupTrackedCacheKeys(createdCacheKeys);
    rmDirRobust(t5Root);
  }
}

export async function runContinuationE2E(ctx) {
  console.log('\n=== 开始接续开发助手 (repo-continuation) 5 层端到端测试 ===');
  assertContinuationArtifactsPresent(ctx.cloneSource);
  await runTier1FeatureCoverage(ctx);
  await runTier2BoundaryCases(ctx);
  await runTier3CrossFeatureCombinations(ctx);
  await runTier4RealWorldScenarios(ctx);
  await runTier5AdversarialHardening(ctx);
  console.log('🎉 repo-continuation 5 层端到端测试全部通过！');
}
