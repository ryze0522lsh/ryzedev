import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  KIT_SOURCE_ROOT,
  TRACKED_KIT_PATHS,
  assertSnapshotsEqual,
  assertStealthKitCleanInGitStatus,
  bootstrapRepoAsync,
  cleanupTrackedCacheKeys,
  countSourceSkills,
  createBareRemoteFixture,
  createGitRepoAsync,
  createGitRepoFixture,
  normLf,
  parseFrontmatter,
  parseJsonStrict,
  runGitAsync,
  runNodeAsync,
  runToolAsync,
  sha256File,
  snapshotTree,
  trackContinueCacheKey,
  withTempDir,
  writeTreeFiles,
} from './helpers/e2e-helpers.mjs';
import { stripAdapterCheatSheet } from '../../kit/tools/lib/host-render.mjs';

function getContinueKitPaths(repoRoot = KIT_SOURCE_ROOT) {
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

function parseSkillFrontmatter(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const { fm, body } = parseFrontmatter(raw);
  const nameMatch = /^name:\s*(.+)$/m.exec(fm);
  const descMatch = /^description:\s*(.+)$/m.exec(fm);
  return {
    name: nameMatch ? nameMatch[1].trim() : '',
    description: descMatch ? descMatch[1].trim() : '',
    body: body.trim(),
    raw,
  };
}

async function runContinue(scriptPath, args, cwd, options = {}) {
  const res = await runNodeAsync(scriptPath, args, { cwd, ...options });
  if (options.expectFailure) {
    return res.stdout.trim() ? res.stdout : res.combined;
  }
  return res.stdout;
}

describe('Continue: Analyze & Takeover Suite', { concurrency: 3 }, () => {
  it('T1-F2-01..03, T1-F2-05, T1-F4-01..04: dual-platform continuation deployment, parity, --help & doctor', async () => {
    await withTempDir('dck-cont-grpA1-', async (tmp) => {
      const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);
      const p = path.join(tmp, 'T1-F2-01');
      fs.mkdirSync(p, { recursive: true });
      await bootstrapRepoAsync(p, ['cursor', 'codex']);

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
      for (const key of [
        '.dev-coach/scripts/progress.mjs',
        '.dev-coach/scripts/command-style.mjs',
        '.dev-coach/scripts/continue.mjs',
        '.dev-coach/scripts/doc-sync.mjs',
        '.dev-coach/scripts/worktree.mjs',
        '.cursor/commands/dc-init.md',
        '.cursor/commands/dc-jiexufenxi.md',
        '.cursor/commands/dc-analyze.md',
        '.cursor/commands/dc-jiexukaifa.md',
        '.cursor/commands/dc-takeover.md',
        '.cursor/commands/dc-tongbu.md',
        '.cursor/commands/dc-sync.md',
        '.cursor/skills/dc-tongbu/SKILL.md',
        '.codex/skills/dc-sync/SKILL.md',
        '.cursor/agents/coach-manager.md',
        '.codex/agents/coach-manager.toml',
      ]) {
        assert.ok(manifest.files[key], `T1-F2-01: manifest 未记录 ${key}`);
      }

      const cFirst = parseSkillFrontmatter(path.join(p, '.cursor/skills/dc-init/SKILL.md'));
      const xFirst = parseSkillFrontmatter(path.join(p, '.codex/skills/dc-init/SKILL.md'));
      assert.equal(
        normLf(stripAdapterCheatSheet(cFirst.raw)),
        normLf(stripAdapterCheatSheet(xFirst.raw)),
        'T1-F2-01: Cursor/Codex dc-init SKILL.md 核心正文必须一致'
      );
      assert.ok(cFirst.raw.includes('Cursor 速查') && cFirst.raw.includes('/dc-init'), 'T1-F2-01: Cursor dc-init 缺少宿主速查');
      assert.ok(xFirst.raw.includes('Codex CLI 速查') && xFirst.raw.includes('$dc-init'), 'T1-F2-01: Codex dc-init 缺少宿主速查');
      assert.equal(cFirst.name, 'dc-init', 'T1-F2-01: name 必须为 dc-init');

      const expectedSkillCount = countSourceSkills(KIT_SOURCE_ROOT) + 5;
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
      assert.equal(
        normLf(stripAdapterCheatSheet(cFenxi.raw)),
        normLf(stripAdapterCheatSheet(xFenxi.raw)),
        'T1-F2-02: Cursor/Codex dc-jiexufenxi SKILL.md 核心正文必须一致'
      );
      assert.ok(cFenxi.raw.includes('Cursor 速查') && cFenxi.raw.includes('/dc-jiexufenxi'), 'T1-F2-02: Cursor dc-jiexufenxi 缺少宿主速查');
      assert.ok(xFenxi.raw.includes('Codex CLI 速查') && xFenxi.raw.includes('$dc-jiexufenxi'), 'T1-F2-02: Codex dc-jiexufenxi 缺少宿主速查');
      assert.equal(cFenxi.name, 'dc-jiexufenxi', 'T1-F2-02: name 必须为 dc-jiexufenxi');
      assert.ok(cFenxi.description.includes('dc-jiexufenxi') && cFenxi.description.includes('dc-analyze'));
      assert.ok(cFenxi.body.includes('continue.mjs') && cFenxi.body.includes('analyze'));
      assert.ok(cFenxi.body.includes('推荐') && (cFenxi.body.includes('只读') || cFenxi.body.includes('不改')));
      const cAnalyze = parseSkillFrontmatter(path.join(p, '.cursor/skills/dc-analyze/SKILL.md'));
      assert.equal(cAnalyze.name, 'dc-analyze', 'T1-F2-02: 英文变体 name 必须为 dc-analyze');

      // T1-F2-03: dc-jiexukaifa & dc-takeover skill parity & frontmatter
      const cKaifa = parseSkillFrontmatter(path.join(p, '.cursor/skills/dc-jiexukaifa/SKILL.md'));
      const xKaifa = parseSkillFrontmatter(path.join(p, '.codex/skills/dc-jiexukaifa/SKILL.md'));
      assert.equal(
        normLf(stripAdapterCheatSheet(cKaifa.raw)),
        normLf(stripAdapterCheatSheet(xKaifa.raw)),
        'T1-F2-03: Cursor/Codex dc-jiexukaifa SKILL.md 核心正文必须一致'
      );
      assert.ok(cKaifa.raw.includes('Cursor 速查') && cKaifa.raw.includes('/dc-init'), 'T1-F2-03: Cursor dc-jiexukaifa 缺少宿主速查');
      assert.ok(xKaifa.raw.includes('Codex CLI 速查') && xKaifa.raw.includes('$dc-init'), 'T1-F2-03: Codex dc-jiexukaifa 缺少宿主速查');
      assert.equal(cKaifa.name, 'dc-jiexukaifa', 'T1-F2-03: name 必须为 dc-jiexukaifa');
      assert.ok(cKaifa.description.includes('dc-jiexukaifa') && cKaifa.description.includes('dc-takeover'));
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

      // T1-F4-02: Core body parity vs source templates (ignoring host-rendered cheat sheets) & qa-kit intact
      assert.equal(sha256File(kitPaths.cmdFenxi), sha256File(path.join(p, '.cursor/commands/dc-jiexufenxi.md')));
      assert.equal(sha256File(kitPaths.cmdKaifa), sha256File(path.join(p, '.cursor/commands/dc-jiexukaifa.md')));
      assert.equal(
        normLf(fs.readFileSync(kitPaths.skillFenxi, 'utf8')),
        normLf(stripAdapterCheatSheet(fs.readFileSync(path.join(p, '.cursor/skills/dc-jiexufenxi/SKILL.md'), 'utf8')))
      );
      assert.equal(
        normLf(fs.readFileSync(kitPaths.skillKaifa, 'utf8')),
        normLf(stripAdapterCheatSheet(fs.readFileSync(path.join(p, '.cursor/skills/dc-jiexukaifa/SKILL.md'), 'utf8')))
      );
      assert.ok(fs.existsSync(path.join(KIT_SOURCE_ROOT, 'qa-kit/commands/dc-ceshijiaofu.md')));
      assert.ok(fs.existsSync(path.join(KIT_SOURCE_ROOT, 'qa-kit/skills/dc-ceshijiaofu/SKILL.md')));

      // T1-F4-04: installed continue.mjs --help
      const helpOut = await runContinue(path.join(p, '.dev-coach/scripts/continue.mjs'), ['--help'], p);
      for (const sub of ['analyze', 'takeover', 'mode', 'clean-check', 'shell-off']) {
        assert.ok(helpOut.includes(sub), `T1-F4-04: --help 缺少子命令 ${sub}`);
      }

      // T1-F4-03: doctor.mjs detects missing continuation command/skill
      const savedCmd = fs.readFileSync(path.join(p, '.cursor/commands/dc-jiexufenxi.md'));
      fs.rmSync(path.join(p, '.cursor/commands/dc-jiexufenxi.md'));
      await runToolAsync(p, 'doctor.mjs', [], { expectFailure: true });
      fs.writeFileSync(path.join(p, '.cursor/commands/dc-jiexufenxi.md'), savedCmd);
      await runToolAsync(p, 'doctor.mjs', []);

      const savedCodexSkill = fs.readFileSync(path.join(p, '.codex/skills/dc-jiexukaifa/SKILL.md'));
      fs.rmSync(path.join(p, '.codex/skills/dc-jiexukaifa/SKILL.md'));
      await runToolAsync(p, 'doctor.mjs', [], { expectFailure: true });
      fs.writeFileSync(path.join(p, '.codex/skills/dc-jiexukaifa/SKILL.md'), savedCodexSkill);
      await runToolAsync(p, 'doctor.mjs', []);

      const savedFirstCmd = fs.readFileSync(path.join(p, '.cursor/commands/dc-init.md'));
      fs.rmSync(path.join(p, '.cursor/commands/dc-init.md'));
      await runToolAsync(p, 'doctor.mjs', [], { expectFailure: true });
      fs.writeFileSync(path.join(p, '.cursor/commands/dc-init.md'), savedFirstCmd);

      const savedCodexManager = fs.readFileSync(path.join(p, '.codex/agents/coach-manager.toml'));
      fs.rmSync(path.join(p, '.codex/agents/coach-manager.toml'));
      await runToolAsync(p, 'doctor.mjs', [], { expectFailure: true });
      fs.writeFileSync(path.join(p, '.codex/agents/coach-manager.toml'), savedCodexManager);
      await runToolAsync(p, 'doctor.mjs', []);
    });
  });

  it('T1-F2-04, T1-F4-05, T1-F13-01..02: single-adapter cursor/codex deploy, doctor & repo-check parity', async () => {
    await withTempDir('dck-cont-grpA2-', async (tmp) => {
      const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);
      const pCur = path.join(tmp, 'T1-F2-04-cursor');
      const pCod = path.join(tmp, 'T1-F2-04-codex');
      fs.mkdirSync(pCur, { recursive: true });
      fs.mkdirSync(pCod, { recursive: true });

      await bootstrapRepoAsync(pCur, ['cursor']);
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
      await runToolAsync(pCur, 'doctor.mjs', []);

      await bootstrapRepoAsync(pCod, ['codex']);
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
      await runToolAsync(pCod, 'doctor.mjs', []);

      // T1-F4-05 & T1-F13-01 & T1-F13-02: repo-check.mjs & qa-kit parity
      await runNodeAsync(kitPaths.repoCheckScript, [], { cwd: KIT_SOURCE_ROOT });
      assert.ok(!fs.existsSync(path.join(KIT_SOURCE_ROOT, 'qa-kit/adapters/codex-config.toml')));
    });
  });

  it('T1-F1-01..06: continue.mjs analyze read-only probing (remote, local git, non-git py, tracked AGENTS, gapped, plain text)', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-grpB-', async (tmp) => {
        const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);
        const neutralCwd = path.join(tmp, 'T1-F1-01-cwd');
        fs.mkdirSync(neutralCwd, { recursive: true });

        // T1-F1-01: bare remote URL analyze from neutral cwd
        const remoteBox = path.join(tmp, 'T1-F1-remotes');
        const { bareUrl } = await createBareRemoteFixture(remoteBox, 'demo-node', {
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
        const res1 = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['analyze', '--source', bareUrl, '--json'], neutralCwd),
          'T1-F1-01'
        );
        trackContinueCacheKey(res1, cacheKeys);
        assert.equal(res1.ok, true);
        assert.equal(res1.repoName, 'demo-node');
        assert.equal(res1.defaultBranch, 'main');
        assert.equal(res1.isGit, true);
        assert.equal(res1.hasCommits, true);
        assert.ok(res1.purpose && res1.techStack && res1.layout && res1.commands && res1.cacheKey);
        assert.deepEqual(fs.readdirSync(neutralCwd), [], 'T1-F1-01: analyze 严禁污染 cwd');

        // T1-F1-02: local Git repo read-only analyze
        const localGit = path.join(tmp, 'T1-F1-02-local-git');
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
          await runContinue(kitPaths.continueScript, ['analyze', '--source', localGit, '--json'], neutralCwd),
          'T1-F1-02'
        );
        trackContinueCacheKey(res2, cacheKeys);
        assert.equal(res2.ok, true);
        assert.equal(res2.isGit, true);
        assert.equal(res2.hasCommits, true);
        assert.equal(res2.hasDirtyChanges, false);
        assert.equal(res2.hasTrackedAgents, false);
        assert.ok(res2.commands.build && res2.commands.test);
        assertSnapshotsEqual(beforeSnap, snapshotTree(localGit, new Set(['.git'])), 'T1-F1-02');
        assert.equal((await runGitAsync(localGit, ['status', '--porcelain'])).stdout.trim(), '');

        // T1-F1-03: local non-Git Python folder
        const legacyPy = path.join(tmp, 'T1-F1-03-legacy-py');
        fs.mkdirSync(legacyPy, { recursive: true });
        writeTreeFiles(legacyPy, {
          'app.py': 'print("hello")\n',
          'requirements.txt': 'flask==3.0.0\n',
          'README.md': '# Legacy Portal\nPython app.\n',
        });
        const beforePy = snapshotTree(legacyPy);
        const res3 = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['analyze', '--source', legacyPy, '--json'], neutralCwd),
          'T1-F1-03'
        );
        trackContinueCacheKey(res3, cacheKeys);
        assert.equal(res3.ok, true);
        assert.equal(res3.isGit, false);
        assert.equal(res3.hasCommits, false);
        assert.equal(res3.hasDirtyChanges, false);
        assert.equal(res3.hasTrackedAgents, false);
        assert.ok(!fs.existsSync(path.join(legacyPy, '.git')), 'T1-F1-03: analyze 不得初始化 .git');
        assert.ok(JSON.stringify(res3.techStack).toLowerCase().includes('python'));
        assertSnapshotsEqual(beforePy, snapshotTree(legacyPy), 'T1-F1-03');

        // T1-F1-04: local Git repo with tracked AGENTS.md
        const trackedAgentsRepo = path.join(tmp, 'T1-F1-04-tracked-agents');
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
          await runContinue(kitPaths.continueScript, ['analyze', '--source', trackedAgentsRepo, '--json'], neutralCwd),
          'T1-F1-04'
        );
        trackContinueCacheKey(res4, cacheKeys);
        assert.equal(res4.ok, true);
        assert.equal(res4.hasTrackedAgents, true);
        assert.equal(res4.repoName, 'T1-F1-04-tracked-agents');
        assert.equal(sha256File(path.join(trackedAgentsRepo, 'AGENTS.md')), origAgentsHash);
        assert.equal(sha256File(path.join(trackedAgentsRepo, '.gitignore')), origIgnoreHash);
        assert.equal((await runGitAsync(trackedAgentsRepo, ['status', '--porcelain'])).stdout.trim(), '');

        // T1-F1-05: gapped app + --direction + external cache
        const gappedApp = path.join(tmp, 'T1-F1-05-gapped');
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
          await runContinue(
            kitPaths.continueScript,
            ['analyze', '--source', gappedApp, '--direction', '补充导出CSV功能', '--json'],
            neutralCwd
          ),
          'T1-F1-05'
        );
        trackContinueCacheKey(res5, cacheKeys);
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
          trackContinueCacheKey(src, cacheKeys);
          const plainOut = await runContinue(kitPaths.continueScript, ['analyze', '--source', src], neutralCwd);
          assert.ok(plainOut.includes('用途'), `T1-F1-06 (${label}): 纯文本输出缺少 "用途"`);
          assert.ok(plainOut.includes('技术栈'), `T1-F1-06 (${label}): 纯文本输出缺少 "技术栈"`);
          assert.match(plainOut, /(命令|启动|测试)/, `T1-F1-06 (${label}): 纯文本输出缺少命令/启动/测试信息`);
        }
        assertSnapshotsEqual(beforeSnap, snapshotTree(localGit, new Set(['.git'])), 'T1-F1-06');
        assert.deepEqual(fs.readdirSync(neutralCwd), [], 'T1-F1-06: plain analyze 严禁污染 cwd');
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T1-F3-01..07: takeover dual-entry acquire & attach (--base-dir, cwd, --target, local git, non-git, tracked AGENTS, local copy)', async () => {
    await withTempDir('dck-cont-grpC-', async (tmp) => {
      const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);
      const remoteRoot = path.join(tmp, 'T1-F3-remotes');
      const { bareUrl } = await createBareRemoteFixture(remoteRoot, 'my-service', {
        branch: 'main',
        files: {
          'package.json': JSON.stringify({ name: 'my-service', scripts: { test: 'node -e "process.exit(0)"' } }),
          'src/server.js': 'console.log("service");\n',
        },
      });

      // T1-F3-01: --base-dir
      const ws1 = path.join(tmp, 'T1-F3-01-ws');
      fs.mkdirSync(ws1, { recursive: true });
      const tk1 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', bareUrl, '--base-dir', ws1, '--json'], tmp),
        'T1-F3-01'
      );
      assert.equal(tk1.ok, true);
      assert.equal(path.resolve(tk1.targetDir), path.resolve(path.join(ws1, 'my-service')));
      assert.equal(tk1.mode, 'stealth');
      assert.equal(tk1.gitStatusClean, true);
      assert.ok(fs.existsSync(path.join(ws1, 'my-service', 'src/server.js')));
      assertStealthKitCleanInGitStatus(path.join(ws1, 'my-service'));

      // T1-F3-02: cwd default base-dir
      const ws2 = path.join(tmp, 'T1-F3-02-ws');
      fs.mkdirSync(ws2, { recursive: true });
      const tk2 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', bareUrl, '--json'], ws2),
        'T1-F3-02'
      );
      assert.equal(tk2.ok, true);
      assert.equal(path.resolve(tk2.targetDir), path.resolve(path.join(ws2, 'my-service')));

      // T1-F3-03: explicit nested --target
      const ws3 = path.join(tmp, 'T1-F3-03-cwd');
      fs.mkdirSync(ws3, { recursive: true });
      const explicitTarget = path.join(tmp, 'T1-F3-03-custom', 'nested', 'app-target');
      const tk3 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', bareUrl, '--target', explicitTarget, '--json'], ws3),
        'T1-F3-03'
      );
      assert.equal(tk3.ok, true);
      assert.equal(path.resolve(tk3.targetDir), path.resolve(explicitTarget));
      assert.ok(fs.existsSync(path.join(explicitTarget, 'src/server.js')));
      assert.ok(!fs.existsSync(path.join(ws3, 'my-service')));

      // T1-F3-04: local existing Git repo
      const localRepo = path.join(tmp, 'T1-F3-04-local');
      createGitRepoFixture(localRepo, {
        files: { 'src/app.js': 'export const v = 1;\n' },
      });
      const tk4 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', localRepo, '--json'], tmp),
        'T1-F3-04'
      );
      assert.equal(tk4.ok, true);
      assert.equal(path.resolve(tk4.targetDir), path.resolve(localRepo));
      assert.equal(fs.readFileSync(path.join(localRepo, 'src/app.js'), 'utf8'), 'export const v = 1;\n');
      assert.equal(tk4.gitStatusClean, true);

      // T1-F3-05: local non-Git folder
      const plainFolder = path.join(tmp, 'T1-F3-05-plain');
      fs.mkdirSync(plainFolder, { recursive: true });
      writeTreeFiles(plainFolder, {
        'index.html': '<h1>Hi</h1>\n',
        'app.js': 'console.log("plain");\n',
      });
      const h1 = sha256File(path.join(plainFolder, 'index.html'));
      const h2 = sha256File(path.join(plainFolder, 'app.js'));
      const tk5 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', plainFolder, '--json'], tmp),
        'T1-F3-05'
      );
      assert.equal(tk5.ok, true);
      assert.ok(fs.existsSync(path.join(plainFolder, '.git')));
      assert.equal(sha256File(path.join(plainFolder, 'index.html')), h1);
      assert.equal(sha256File(path.join(plainFolder, 'app.js')), h2);
      assert.equal(tk5.gitStatusClean, true);

      // T1-F3-06: tracked AGENTS.md & .gitignore preserved
      const trackedRepo = path.join(tmp, 'T1-F3-06-tracked');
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
        await runContinue(kitPaths.continueScript, ['takeover', '--source', trackedRepo, '--json'], tmp),
        'T1-F3-06'
      );
      assert.equal(tk6.ok, true);
      assert.equal(tk6.trackedAgentsPreserved, true);
      assert.equal(sha256File(path.join(trackedRepo, 'AGENTS.md')), origA);
      assert.equal(sha256File(path.join(trackedRepo, '.gitignore')), origG);
      assertStealthKitCleanInGitStatus(trackedRepo);

      // T1-F3-07: takeover --source <localDir> --target <otherDir> (copies to target, leaves source intact)
      const localSrc = path.join(tmp, 'T1-F3-07-local-src');
      const localTarget = path.join(tmp, 'T1-F3-07-other-target');
      createGitRepoFixture(localSrc, {
        files: {
          'src/app.js': 'export const localCopy = true;\n',
          'README.md': '# Local Source\n',
        },
      });
      const localSrcBefore = snapshotTree(localSrc, new Set(['.git']));
      const tk7 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', localSrc, '--target', localTarget, '--json'], tmp),
        'T1-F3-07'
      );
      assert.equal(tk7.ok, true);
      assert.equal(path.resolve(tk7.targetDir), path.resolve(localTarget));
      assert.ok(fs.existsSync(path.join(localTarget, 'src/app.js')));
      assert.ok(fs.existsSync(path.join(localTarget, '.dev-coach/reports/takeover-report.md')));
      assert.ok((await runGitAsync(localTarget, ['rev-parse', '--verify', 'refs/tags/devcoach-orig-snapshot'])).stdout.trim());
      assert.ok((await runGitAsync(localTarget, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim().startsWith('devcoach/continue-'));
      assertStealthKitCleanInGitStatus(localTarget);
      assertSnapshotsEqual(localSrcBefore, snapshotTree(localSrc, new Set(['.git'])), 'T1-F3-07-src-intact');
      assert.ok(!fs.existsSync(path.join(localSrc, '.dev-coach')), 'T1-F3-07: 指定 --target 时不得修改原 --source 目录');
      assert.equal((await runGitAsync(localSrc, ['status', '--porcelain'])).stdout.trim(), '');
    });
  });

  it('T1-F5-01..05: original snapshot tag & isolated working branch (main, master, non-git, commits, dirty preserved)', async () => {
    await withTempDir('dck-cont-grpD-', async (tmp) => {
      const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);

      // T1-F5-01: main branch SHA0
      const r1 = path.join(tmp, 'T1-F5-01');
      const { headSha: sha0 } = createGitRepoFixture(r1, { branch: 'main', files: { 'a.txt': 'v0\n' } });
      const res1 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', r1, '--json'], tmp),
        'T1-F5-01'
      );
      assert.equal(res1.snapshotTag, 'devcoach-orig-snapshot');
      assert.equal(res1.originalBranch, 'main');
      assert.ok(res1.workingBranch.startsWith('devcoach/continue-'));
      assert.equal((await runGitAsync(r1, ['rev-parse', 'devcoach-orig-snapshot'])).stdout.trim(), sha0);
      assert.equal((await runGitAsync(r1, ['rev-parse', 'main'])).stdout.trim(), sha0);
      assert.equal((await runGitAsync(r1, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim(), res1.workingBranch);

      // T1-F5-02: master default branch
      const r2 = path.join(tmp, 'T1-F5-02');
      const { headSha: shaM } = createGitRepoFixture(r2, { branch: 'master', files: { 'm.txt': 'm\n' } });
      const res2 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', r2, '--json'], tmp),
        'T1-F5-02'
      );
      assert.equal(res2.originalBranch, 'master');
      assert.equal((await runGitAsync(r2, ['rev-parse', 'master'])).stdout.trim(), shaM);
      assert.ok((await runGitAsync(r2, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim().startsWith('devcoach/continue-'));

      // T1-F5-03: non-Git folder snapshot tree check
      const r3 = path.join(tmp, 'T1-F5-03');
      fs.mkdirSync(r3, { recursive: true });
      writeTreeFiles(r3, { 'a.txt': 'alpha\n', 'b.txt': 'beta\n' });
      const res3 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', r3, '--json'], tmp),
        'T1-F5-03'
      );
      assert.equal((await runGitAsync(r3, ['show', `${res3.snapshotTag}:a.txt`])).stdout, 'alpha\n');
      assert.equal((await runGitAsync(r3, ['show', `${res3.snapshotTag}:b.txt`])).stdout, 'beta\n');
      assert.notEqual(res3.workingBranch, res3.originalBranch);

      // T1-F5-04: new commit only on workingBranch, main & snapshot untouched
      fs.writeFileSync(path.join(r1, 'a.txt'), 'v1\n', 'utf8');
      await runGitAsync(r1, ['add', 'a.txt']);
      await runGitAsync(r1, ['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'feat']);
      assert.equal((await runGitAsync(r1, ['rev-parse', 'main'])).stdout.trim(), sha0);
      assert.equal((await runGitAsync(r1, ['rev-parse', 'devcoach-orig-snapshot'])).stdout.trim(), sha0);
      const diffText = (await runGitAsync(r1, ['diff', '--name-only', 'devcoach-orig-snapshot..HEAD'])).stdout.trim();
      assert.equal(diffText, 'a.txt');

      // T1-F5-05: dirty repo preserved
      const r5 = path.join(tmp, 'T1-F5-05');
      const { headSha: sha5 } = createGitRepoFixture(r5, {
        branch: 'main',
        files: { 'src/app.js': 'orig\n' },
        dirtyFiles: { 'src/app.js': 'user-dirty-edit\n' },
        untrackedFiles: { 'notes.txt': 'user-untracked\n' },
      });
      const res5 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', r5, '--json'], tmp),
        'T1-F5-05'
      );
      assert.equal((await runGitAsync(r5, ['rev-parse', 'devcoach-orig-snapshot'])).stdout.trim(), sha5);
      assert.ok(res5.workingBranch.startsWith('devcoach/continue-'));
      assert.equal(normLf(fs.readFileSync(path.join(r5, 'src/app.js'), 'utf8')), 'user-dirty-edit\n');
      assert.equal(normLf(fs.readFileSync(path.join(r5, 'notes.txt'), 'utf8')), 'user-untracked\n');
      assertStealthKitCleanInGitStatus(r5, ['src/app.js', 'notes.txt']);
    });
  });

  it('T1-F6-01..05: baseline probe (passing, failing, .env gap, --skip-probe, build+test)', async () => {
    await withTempDir('dck-cont-grpE1-', async (tmp) => {
      const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);

      // T1-F6-01: passing test probe
      const p1 = path.join(tmp, 'T1-F6-01');
      createGitRepoFixture(p1, {
        files: { 'package.json': JSON.stringify({ name: 'p1', scripts: { test: 'node -e "process.exit(0)"' } }) },
      });
      const r1 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', p1, '--json'], tmp),
        'T1-F6-01'
      );
      assert.ok(r1.baselineProbe && typeof r1.baselineProbe === 'object');
      assert.notEqual(r1.baselineProbe.skipped, true, 'T1-F6-01: 默认不应跳过 baselineProbe');
      assert.notEqual(r1.baselineProbe.status, 'failed', 'T1-F6-01: 通过的 test 不应标记 failed');

      // T1-F6-02: failing test probe does not crash takeover
      const p2 = path.join(tmp, 'T1-F6-02');
      createGitRepoFixture(p2, {
        files: {
          'package.json': JSON.stringify({
            name: 'p2',
            scripts: { test: 'node -e "console.error(\'boom\'); process.exit(1)"' },
          }),
        },
      });
      const r2 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', p2, '--json'], tmp),
        'T1-F6-02'
      );
      assert.equal(r2.ok, true);
      const report2 = fs.readFileSync(path.join(p2, '.dev-coach/reports/takeover-report.md'), 'utf8');
      assert.ok(report2.includes('失败') || report2.includes('boom') || report2.includes('未通过'));

      // T1-F6-03: .env.example gap
      const p3 = path.join(tmp, 'T1-F6-03');
      createGitRepoFixture(p3, {
        files: { '.env.example': 'API_KEY=\n', 'index.js': 'console.log(1);\n' },
      });
      const r3 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', p3, '--json'], tmp),
        'T1-F6-03'
      );
      const report3 = fs.readFileSync(path.join(p3, '.dev-coach/reports/takeover-report.md'), 'utf8');
      assert.ok(
        JSON.stringify(r3.baselineProbe).includes('.env') || report3.includes('.env') || report3.includes('API_KEY'),
        'T1-F6-03: 必须记录 .env 缺失缺口'
      );

      // T1-F6-04: --skip-probe skips execution
      const p4 = path.join(tmp, 'T1-F6-04');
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
        await runContinue(kitPaths.continueScript, ['takeover', '--source', p4, '--skip-probe', '--json'], tmp),
        'T1-F6-04'
      );
      assert.equal(r4.ok, true);
      assert.ok(!fs.existsSync(path.join(p4, 'probe-ran.txt')), 'T1-F6-04: --skip-probe 不得运行测试脚本');

      // T1-F6-05: build + test both probed
      const p5 = path.join(tmp, 'T1-F6-05');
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
        await runContinue(kitPaths.continueScript, ['takeover', '--source', p5, '--json'], tmp),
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
    });
  });

  it('T1-F7-01..05: specs/ conversion & sequential spec-check.mjs gates in stealth mode', async () => {
    await withTempDir('dck-cont-grpE2-', async (tmp) => {
      const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);
      const p7 = path.join(tmp, 'T1-F7');
      createGitRepoFixture(p7, {
        files: {
          'package.json': JSON.stringify({ name: 'search-app', scripts: { test: 'node -e "process.exit(0)"' } }),
          'src/index.js': 'console.log("search");\n',
        },
      });
      await runContinue(
        kitPaths.continueScript,
        ['takeover', '--source', p7, '--direction', '修复登录超时并补单元测试', '--json'],
        tmp
      );
      const specRes = parseJsonStrict((await runToolAsync(p7, 'spec-check.mjs', ['--json'])).stdout, 'T1-F7-01');
      assert.equal(specRes.ok, true);
      assert.ok(fs.existsSync(path.join(p7, 'specs/project.md')));
      assert.ok(fs.readdirSync(path.join(p7, 'specs/current')).length >= 1);
      assert.ok(fs.existsSync(path.join(p7, 'specs/archive')));
      assert.ok(specRes.features.length >= 1);

      // T1-F7-02: --require-approved blocks initially
      await runToolAsync(p7, 'spec-check.mjs', ['--require-approved'], { expectFailure: true });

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
      await runToolAsync(p7, 'spec-check.mjs', [slug, '--stage', 'brief']);
      await runToolAsync(p7, 'spec-check.mjs', ['--require-approved'], { expectFailure: true });

      approveSpecFile('prototype.md');
      await runToolAsync(p7, 'spec-check.mjs', [slug, '--stage', 'prototype']);
      await runToolAsync(p7, 'spec-check.mjs', ['--require-approved'], { expectFailure: true });

      approveSpecFile('architecture.md');
      await runToolAsync(p7, 'spec-check.mjs', [slug, '--stage', 'architecture']);
      await runToolAsync(p7, 'spec-check.mjs', ['--require-approved'], { expectFailure: true });

      approveSpecFile('milestone.md');
      const approvedJson = parseJsonStrict(
        (await runToolAsync(p7, 'spec-check.mjs', ['--require-approved', '--json'])).stdout,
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
    });
  });

  it('T1-F6-04 (workflow): continue.mjs takeover creates and recognizes prototype, architecture, and milestone specs', async () => {
    await withTempDir('dck-wf-f6-04-', async (tmp) => {
      const continueScript = getContinueKitPaths(KIT_SOURCE_ROOT).continueScript;
      const legacy = await createGitRepoAsync(path.join(tmp, 'legacy-repo'), {
        'package.json': JSON.stringify({ name: 'legacy-app', version: '1.0.0', scripts: { test: 'node -e "process.exit(0)"' } }, null, 2),
        'src/index.js': 'export function hello() { return "hi"; }\n',
      });
      const outDir = path.join(tmp, 'taken-over');

      const res = await runNodeAsync(
        continueScript,
        ['takeover', '--source', legacy, '--target', outDir, '--direction', '增加导出功能', '--skip-probe', '--json'],
        { cwd: KIT_SOURCE_ROOT }
      );
      const json = parseJsonStrict(res.stdout, 'continue.mjs takeover');
      assert.equal(json.ok, true);
      const activeDir = path.join(outDir, 'specs', 'active', json.specsSlug);
      assert.ok(fs.existsSync(activeDir), 'Missing active spec dir from takeover');
      for (const f of ['brief.md', 'prototype.md', 'architecture.md', 'milestone.md', 'plan.md', 'changes.md']) {
        assert.ok(fs.existsSync(path.join(activeDir, f)), `takeover missing ${f}`);
      }
      const cleanRes = await runNodeAsync(continueScript, ['clean-check', '--target', outDir, '--json'], {
        cwd: KIT_SOURCE_ROOT,
        expectFailure: true,
      });
      const cleanJson = parseJsonStrict(cleanRes.stdout, 'clean-check after takeover');
      assert.equal(cleanJson.clean, false);
    });
  });

  it('T1-F8-01..05: plain-Chinese takeover-report.md sections, dirty files, plain stdout & --skip-probe honesty', async () => {
    await withTempDir('dck-cont-grpF-', async (tmp) => {
      const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);
      const p = path.join(tmp, 'T1-F8-01');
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
        await runContinue(kitPaths.continueScript, ['takeover', '--source', p, '--json'], tmp),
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
      const p4 = path.join(tmp, 'T1-F8-04');
      createGitRepoFixture(p4, { files: { 'index.js': 'console.log(1);\n' } });
      const plainTakeover = await runContinue(kitPaths.continueScript, ['takeover', '--source', p4], tmp);
      assert.ok(plainTakeover.includes('devcoach-orig-snapshot'));
      assert.ok(plainTakeover.includes('devcoach/continue-'));
      assert.ok(plainTakeover.includes('takeover-report.md'));

      // T1-F8-05: --skip-probe report honesty
      const p5 = path.join(tmp, 'T1-F8-05');
      createGitRepoFixture(p5, {
        files: { 'package.json': JSON.stringify({ name: 'skip', scripts: { test: 'node -e "process.exit(0)"' } }) },
      });
      await runContinue(kitPaths.continueScript, ['takeover', '--source', p5, '--skip-probe', '--json'], tmp);
      const r5Text = fs.readFileSync(path.join(p5, '.dev-coach/reports/takeover-report.md'), 'utf8');
      assert.ok(r5Text.includes('跳过') || r5Text.includes('未执行'), 'T1-F8-05: 跳过试跑时报告必须如实说明');
    });
  });

  it('T1-F9-01..05: default stealth hosting, exclude markers, continue-state.json & leading-space status regression', async () => {
    await withTempDir('dck-cont-grpG-', async (tmp) => {
      const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);
      const p = path.join(tmp, 'T1-F9');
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
        await runContinue(kitPaths.continueScript, ['takeover', '--source', p, '--json'], tmp),
        'T1-F9-01'
      );
      assert.equal(res.gitStatusClean, true);
      assertStealthKitCleanInGitStatus(p);
      assert.equal(sha256File(path.join(p, '.gitignore')), origIgnore, 'T1-F9-02: .gitignore 不得被改动');
      assert.equal((await runGitAsync(p, ['diff', '.gitignore'])).stdout.trim(), '');
      assert.equal(sha256File(path.join(p, 'AGENTS.md')), origAgents, 'T1-F9-03: 已跟踪 AGENTS.md 不得被改动');
      assert.equal((await runGitAsync(p, ['diff', 'AGENTS.md'])).stdout.trim(), '');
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
      const pStatusCheck = path.join(tmp, 'T1-F9-status-leading-space');
      createGitRepoFixture(pStatusCheck, {
        files: { 'AGENTS.md': '# Orig\n', 'user.js': 'const a = 1;\n' },
        dirtyFiles: { 'AGENTS.md': '# Modified\n', 'user.js': 'const a = 2;\n' },
      });
      assert.throws(
        () => assertStealthKitCleanInGitStatus(pStatusCheck, ['user.js']),
        /AGENTS\.md/,
        'assertStealthKitCleanInGitStatus 必须捕获首行前导空格修改的 AGENTS.md'
      );
    });
  });

  it('T1-F12-01..02: doctor, checkpoint save/restore & commandStyle switching in stealth mode', async () => {
    await withTempDir('dck-cont-grpJ-', async (tmp) => {
      const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);
      const p = path.join(tmp, 'T1-F12');
      createGitRepoFixture(p, {
        files: {
          'AGENTS.md': '# Team\n',
          'src/v1.js': 'export const v = 1;\n',
        },
      });
      await runContinue(kitPaths.continueScript, ['takeover', '--source', p, '--direction', '增量升级', '--json'], tmp);

      // T1-F12-01: doctor.mjs in stealth mode
      await runToolAsync(p, 'doctor.mjs', []);

      // T1-F12-02: checkpoint save & restore preserves stealth harness
      await runToolAsync(p, 'checkpoint.mjs', ['save', 'v1']);
      fs.writeFileSync(path.join(p, 'src/v1.js'), 'export const v = 999;\n', 'utf8');
      await runToolAsync(p, 'checkpoint.mjs', ['restore', 'devcoach-cp-001']);
      assert.equal(normLf(fs.readFileSync(path.join(p, 'src/v1.js'), 'utf8')), 'export const v = 1;\n');
      for (const rel of [
        '.dev-coach/continue-state.json',
        '.cursor/commands/dc-jiexufenxi.md',
        '.codex/skills/dc-jiexukaifa/SKILL.md',
        'specs/project.md',
        'qa/reports',
      ]) {
        assert.ok(fs.existsSync(path.join(p, rel)), `T1-F12-02: restore 后隐身套件文件 ${rel} 丢失`);
      }
      assertStealthKitCleanInGitStatus(p);

      // 隐身模式下切换 commandStyle 为 en -> pinyin，git status 仍必须干净且 doctor 通过
      await runToolAsync(p, 'progress.mjs', ['init-config', '--mode', 'stealth', '--command-style', 'en', '--json']);
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-analyze.md')));
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-sync.md')));
      assert.ok(!fs.existsSync(path.join(p, '.cursor/commands/dc-jiexufenxi.md')));
      assert.ok(!fs.existsSync(path.join(p, '.cursor/commands/dc-tongbu.md')));
      assert.equal(fs.readdirSync(path.join(p, '.cursor/commands')).length, 6);
      assert.equal(fs.readdirSync(path.join(p, '.cursor/skills')).length, 15);
      await runToolAsync(p, 'doctor.mjs', []);
      assertStealthKitCleanInGitStatus(p);

      await runToolAsync(p, 'command-style.mjs', ['--set', 'pinyin', '--json']);
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-jiexufenxi.md')));
      assert.ok(fs.existsSync(path.join(p, '.cursor/commands/dc-tongbu.md')));
      assert.ok(!fs.existsSync(path.join(p, '.cursor/commands/dc-analyze.md')));
      assert.ok(!fs.existsSync(path.join(p, '.cursor/commands/dc-sync.md')));
      assert.equal(fs.readdirSync(path.join(p, '.cursor/commands')).length, 6);
      assert.equal(fs.readdirSync(path.join(p, '.cursor/skills')).length, 15);
      await runToolAsync(p, 'doctor.mjs', []);
      assertStealthKitCleanInGitStatus(p);
    });
  });

  it('T2-INP-01..06: analyze & takeover input and acquire boundaries', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t2inp-', async (tmp) => {
        const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);
        const neutralCwd = path.join(tmp, 'inp-cwd');
        fs.mkdirSync(neutralCwd, { recursive: true });

        // T2-INP-01: unreachable Git URL
        const badUrl = 'https://127.0.0.1:1/nonexistent/repo.git';
        const aErr = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['analyze', '--source', badUrl, '--json'], neutralCwd, {
            expectFailure: true,
          }),
          'T2-INP-01-analyze'
        );
        assert.equal(aErr.ok, false);
        const tErr = parseJsonStrict(
          await runContinue(
            kitPaths.continueScript,
            ['takeover', '--source', badUrl, '--base-dir', neutralCwd, '--json'],
            neutralCwd,
            { expectFailure: true }
          ),
          'T2-INP-01-takeover'
        );
        assert.equal(tErr.ok, false);
        assert.deepEqual(fs.readdirSync(neutralCwd), [], 'T2-INP-01: 失败后不得残留目标目录');

        // T2-INP-02: nonexistent local path
        const missingPath = path.join(tmp, 'does-not-exist');
        await runContinue(kitPaths.continueScript, ['analyze', '--source', missingPath], neutralCwd, { expectFailure: true });
        await runContinue(kitPaths.continueScript, ['takeover', '--source', missingPath], neutralCwd, { expectFailure: true });
        assert.ok(!fs.existsSync(missingPath));

        // T2-INP-03: file path instead of directory
        const someFile = path.join(tmp, 'some-file.txt');
        fs.writeFileSync(someFile, 'hello\n', 'utf8');
        await runContinue(kitPaths.continueScript, ['analyze', '--source', someFile], neutralCwd, { expectFailure: true });
        await runContinue(kitPaths.continueScript, ['takeover', '--source', someFile], neutralCwd, { expectFailure: true });

        // T2-INP-04: URL normalization (.git, /, .git/)
        const remoteBox = path.join(tmp, 'T2-INP-04-remotes');
        const { bareUrl } = await createBareRemoteFixture(remoteBox, 'cool-app', {
          branch: 'main',
          files: { 'app.js': 'console.log(1);\n' },
        });
        const baseBare = bareUrl.replace(/\.git$/, '');
        for (const [idx, u] of [bareUrl, `${baseBare}/`, `${bareUrl}/`].entries()) {
          const an = parseJsonStrict(
            await runContinue(kitPaths.continueScript, ['analyze', '--source', u, '--json'], neutralCwd),
            `T2-INP-04-analyze-${idx}`
          );
          trackContinueCacheKey(an, cacheKeys);
          assert.equal(an.repoName, 'cool-app', `T2-INP-04: URL ${u} 应解析为 cool-app`);
          const ws = path.join(tmp, `T2-INP-04-ws-${idx}`);
          fs.mkdirSync(ws, { recursive: true });
          const tk = parseJsonStrict(
            await runContinue(kitPaths.continueScript, ['takeover', '--source', u, '--base-dir', ws, '--json'], neutralCwd),
            `T2-INP-04-takeover-${idx}`
          );
          assert.equal(path.resolve(tk.targetDir), path.resolve(path.join(ws, 'cool-app')));
        }

        // T2-INP-05: non-empty unrelated target directory refusal
        const collisionWs = path.join(tmp, 'T2-INP-05-ws');
        const existingNonEmpty = path.join(collisionWs, 'cool-app');
        fs.mkdirSync(existingNonEmpty, { recursive: true });
        fs.writeFileSync(path.join(existingNonEmpty, 'important.txt'), 'do-not-clobber\n', 'utf8');
        const hImp = sha256File(path.join(existingNonEmpty, 'important.txt'));
        await runContinue(
          kitPaths.continueScript,
          ['takeover', '--source', bareUrl, '--base-dir', collisionWs],
          neutralCwd,
          { expectFailure: true }
        );
        assert.equal(sha256File(path.join(existingNonEmpty, 'important.txt')), hImp);

        // T2-INP-06: self-protection against KIT_ROOT
        const selfCopy = path.join(tmp, 'T2-INP-06-self-kit');
        fs.cpSync(KIT_SOURCE_ROOT, selfCopy, { recursive: true });
        await runContinue(
          kitPaths.continueScript,
          ['takeover', '--source', selfCopy, '--target', selfCopy],
          tmp,
          { expectFailure: true }
        );
        assert.ok(!fs.existsSync(path.join(selfCopy, '.dev-coach')), 'T2-INP-06: 禁止接管套件源仓库自身');
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T2-GIT-01..06: Git state (0-commit, dirty, detached, no-id, Chinese/CRLF, existing tag/branch) boundaries', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t2git-', async (tmp) => {
        const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);

        // T2-GIT-01: 0-commit empty Git repo with untracked README.md
        const g1 = path.join(tmp, 'T2-GIT-01');
        createGitRepoFixture(g1, {
          branch: 'main',
          commits: false,
          files: { 'README.md': '# Zero Commit\n' },
        });
        const an1 = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['analyze', '--source', g1, '--json'], tmp),
          'T2-GIT-01-an'
        );
        trackContinueCacheKey(an1, cacheKeys);
        assert.equal(an1.isGit, true);
        assert.equal(an1.hasCommits, false);
        const tk1 = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['takeover', '--source', g1, '--json'], tmp),
          'T2-GIT-01-tk'
        );
        assert.equal(tk1.ok, true);
        assert.ok((await runGitAsync(g1, ['rev-parse', '--verify', 'refs/tags/devcoach-orig-snapshot'])).stdout.trim());
        assert.ok((await runGitAsync(g1, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim().startsWith('devcoach/continue-'));
        assert.equal(normLf(fs.readFileSync(path.join(g1, 'README.md'), 'utf8')), '# Zero Commit\n');

        // T2-GIT-02: staged + unstaged + untracked dirty files preserved
        const g2 = path.join(tmp, 'T2-GIT-02');
        createGitRepoFixture(g2, {
          branch: 'main',
          files: { 'staged.js': 'v0\n', 'unstaged.js': 'v0\n' },
        });
        fs.writeFileSync(path.join(g2, 'staged.js'), 'v1-staged\n', 'utf8');
        await runGitAsync(g2, ['add', 'staged.js']);
        fs.writeFileSync(path.join(g2, 'unstaged.js'), 'v1-unstaged\n', 'utf8');
        fs.writeFileSync(path.join(g2, 'wip.txt'), 'untracked-wip\n', 'utf8');
        const tk2 = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['takeover', '--source', g2, '--json'], tmp),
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
        const g3 = path.join(tmp, 'T2-GIT-03');
        const { headSha: detSha } = createGitRepoFixture(g3, {
          branch: 'main',
          files: { 'app.js': '1\n' },
          detached: true,
        });
        const tk3 = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['takeover', '--source', g3, '--json'], tmp),
          'T2-GIT-03'
        );
        assert.equal(tk3.ok, true);
        assert.equal((await runGitAsync(g3, ['rev-parse', 'devcoach-orig-snapshot'])).stdout.trim(), detSha);
        assert.ok((await runGitAsync(g3, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim().startsWith('devcoach/continue-'));

        // T2-GIT-04: missing global git identity
        const cfgPath = path.join(tmp, '.empty-gitconfig');
        fs.writeFileSync(cfgPath, '', 'utf8');
        const emptyGitEnv = { GIT_CONFIG_GLOBAL: cfgPath, GIT_CONFIG_SYSTEM: cfgPath };
        const g4 = path.join(tmp, 'T2-GIT-04-non-git');
        fs.mkdirSync(g4, { recursive: true });
        fs.writeFileSync(path.join(g4, 'app.js'), 'console.log(1);\n', 'utf8');
        const tk4 = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['takeover', '--source', g4, '--json'], tmp, { env: emptyGitEnv }),
          'T2-GIT-04-tk'
        );
        assert.equal(tk4.ok, true);
        await runToolAsync(g4, 'checkpoint.mjs', ['save', 'no global id'], { env: emptyGitEnv });

        // T2-GIT-05: Chinese directory & filenames + CRLF
        const g5 = path.join(tmp, '测试老项目');
        createGitRepoFixture(g5, {
          branch: 'main',
          files: { '源码/核心逻辑.js': 'const x = 1;\r\nconsole.log(x);\r\n' },
        });
        const an5 = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['analyze', '--source', g5, '--json'], tmp),
          'T2-GIT-05-an'
        );
        trackContinueCacheKey(an5, cacheKeys);
        assert.equal(an5.ok, true);
        const tk5 = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['takeover', '--source', g5, '--json'], tmp),
          'T2-GIT-05-tk'
        );
        assert.equal(tk5.ok, true);
        assert.ok(fs.existsSync(path.join(g5, '源码/核心逻辑.js')));
        assertStealthKitCleanInGitStatus(g5);

        // T2-GIT-06: pre-existing devcoach-orig-snapshot or devcoach/continue-* branch
        const g6 = path.join(tmp, 'T2-GIT-06');
        createGitRepoFixture(g6, { branch: 'main', files: { 'a.js': '1\n' } });
        await runGitAsync(g6, ['tag', 'devcoach-orig-snapshot']);
        await runGitAsync(g6, ['branch', 'devcoach/continue-existing']);
        const tk6 = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['takeover', '--source', g6, '--json'], tmp),
          'T2-GIT-06'
        );
        assert.equal(tk6.ok, true);
        assert.ok((await runGitAsync(g6, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim().startsWith('devcoach/continue-'));
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T2-PRB-01..05: baseline probe & slug sanitization boundaries (incl. watch-command fast skip)', async () => {
    await withTempDir('dck-cont-t2prb-', async (tmp) => {
      const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);

      // T2-PRB-01: static HTML with no package.json/pyproject.toml/Makefile
      const b1 = path.join(tmp, 'T2-PRB-01');
      createGitRepoFixture(b1, { files: { 'index.html': '<h1>Static</h1>\n' } });
      const r1 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', b1, '--json'], tmp),
        'T2-PRB-01'
      );
      assert.equal(r1.ok, true);

      // T2-PRB-02: failing test script recorded in baselineProbe & report
      const b2 = path.join(tmp, 'T2-PRB-02');
      createGitRepoFixture(b2, {
        files: {
          'package.json': JSON.stringify({
            name: 'b2',
            scripts: { test: 'node -e "console.error(\'ERR_ASSERT_FAIL\'); process.exit(1)"' },
          }),
        },
      });
      const r2 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', b2, '--json'], tmp),
        'T2-PRB-02'
      );
      assert.equal(r2.ok, true);
      const rep2 = fs.readFileSync(path.join(b2, '.dev-coach/reports/takeover-report.md'), 'utf8');
      assert.ok(rep2.includes('原项目') && (rep2.includes('失败') || rep2.includes('ERR_ASSERT_FAIL')));

      // T2-PRB-03: unbounded watch/dev commands in test/build/dev/start must be skipped without hanging
      const b3 = path.join(tmp, 'T2-PRB-03');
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
        await runContinue(kitPaths.continueScript, ['takeover', '--source', b3, '--json'], tmp, { timeout: 10000 }),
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
      const b4 = path.join(tmp, 'T2-PRB-04');
      createGitRepoFixture(b4, {
        files: {
          'package.json': JSON.stringify({
            name: 'b4',
            dependencies: { express: '^4.18.0' },
          }),
        },
      });
      const r4 = parseJsonStrict(
        await runContinue(kitPaths.continueScript, ['takeover', '--source', b4, '--json'], tmp),
        'T2-PRB-04'
      );
      const rep4 = fs.readFileSync(path.join(b4, '.dev-coach/reports/takeover-report.md'), 'utf8');
      assert.ok(
        JSON.stringify(r4.baselineProbe).includes('node_modules') || rep4.includes('node_modules') || rep4.includes('依赖'),
        'T2-PRB-04: 必须识别缺失 node_modules 依赖'
      );

      // T2-PRB-05: special/Chinese multi-line --direction slug sanitization
      const b5 = path.join(tmp, 'T2-PRB-05');
      createGitRepoFixture(b5, { files: { 'app.js': '1\n' } });
      await runContinue(
        kitPaths.continueScript,
        ['takeover', '--source', b5, '--direction', '增加导出?!\n支持 Excel & CSV / 修复 bug #12', '--json'],
        tmp
      );
      const sc5 = parseJsonStrict((await runToolAsync(b5, 'spec-check.mjs', ['--json'])).stdout, 'T2-PRB-05');
      assert.equal(sc5.ok, true);
      assert.ok(/^[a-zA-Z0-9._-]+$/.test(sc5.features[0].slug));
    });
  });

  it('T2-CLI-01..05: CLI --help, --json, invalid args, repo-check mutation & bootstrap --modules rejection', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t2cli-', async (tmp) => {
        const kitPaths = getContinueKitPaths(KIT_SOURCE_ROOT);

        // T2-CLI-01: --help across root + all 5 subcommands
        const rootHelp = await runContinue(kitPaths.continueScript, ['--help'], tmp);
        for (const sub of ['analyze', 'takeover', 'mode', 'clean-check', 'shell-off']) {
          assert.ok(rootHelp.includes(sub));
          const subHelp = await runContinue(kitPaths.continueScript, [sub, '--help'], tmp);
          assert.ok(subHelp.trim().length > 0, `T2-CLI-01: ${sub} --help 输出为空`);
        }

        // T2-CLI-02: --json strict parse across all 5 subcommands
        const cliRepo = path.join(tmp, 'T2-CLI-02');
        createGitRepoFixture(cliRepo, { files: { 'a.js': '1\n' } });
        const jAn = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['analyze', '--source', cliRepo, '--json'], tmp),
          'CLI-02-analyze'
        );
        trackContinueCacheKey(jAn, cacheKeys);
        assert.equal(typeof jAn.ok, 'boolean');
        const jTk = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['takeover', '--source', cliRepo, '--json'], tmp),
          'CLI-02-takeover'
        );
        assert.equal(typeof jTk.ok, 'boolean');
        const jMd = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['mode', '--target', cliRepo, '--set', 'managed', '--json'], tmp),
          'CLI-02-mode'
        );
        assert.equal(typeof jMd.ok, 'boolean');
        const jCcFail = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['clean-check', '--target', cliRepo, '--json'], tmp, {
            expectFailure: true,
          }),
          'CLI-02-cc-fail'
        );
        assert.equal(jCcFail.ok, false);
        const jSo = parseJsonStrict(
          await runContinue(kitPaths.continueScript, ['shell-off', '--target', cliRepo, '--json'], tmp),
          'CLI-02-shell-off'
        );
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
          const plainErr = await runContinue(kitPaths.continueScript, badArgs, tmp, { expectFailure: true });
          assert.ok(plainErr.trim().length > 0, `T2-CLI-03: ${badArgs.join(' ')} 应输出错误信息`);
          assert.ok(!/TypeError:|ReferenceError:|SyntaxError:/.test(plainErr), `T2-CLI-03: 不得抛出未捕获异常:\n${plainErr}`);

          const jsonOrErr = await runContinue(kitPaths.continueScript, [...badArgs, '--json'], tmp, {
            expectFailure: true,
          });
          const parsed = parseJsonStrict(jsonOrErr, `T2-CLI-03-${badArgs.join('_')}`);
          assert.equal(parsed.ok, false, `T2-CLI-03: ${badArgs.join(' ')} --json 必须返回 ok: false`);
        }

        // T2-CLI-04: repo-check.mjs mutation test on isolated temp copy
        const rcCopy = path.join(tmp, 'T2-CLI-04-repo-copy');
        fs.mkdirSync(rcCopy, { recursive: true });
        for (const rel of TRACKED_KIT_PATHS) {
          const src = path.join(KIT_SOURCE_ROOT, rel);
          if (fs.existsSync(src)) {
            fs.cpSync(src, path.join(rcCopy, rel), { recursive: true });
          }
        }
        await runNodeAsync(path.join(rcCopy, 'scripts/repo-check.mjs'), [], { cwd: rcCopy });

        // Mutation 1: delete kit/commands/dc-jiexufenxi.md
        const savedFenxiCmd = fs.readFileSync(path.join(rcCopy, 'kit/commands/dc-jiexufenxi.md'));
        fs.rmSync(path.join(rcCopy, 'kit/commands/dc-jiexufenxi.md'));
        const mut1Out = (
          await runNodeAsync(path.join(rcCopy, 'scripts/repo-check.mjs'), [], { cwd: rcCopy, expectFailure: true })
        ).combined;
        assert.ok(mut1Out.includes('dc-jiexufenxi.md'), `T2-CLI-04 Mutation 1 应报错缺少 dc-jiexufenxi.md，实际:\n${mut1Out}`);
        fs.writeFileSync(path.join(rcCopy, 'kit/commands/dc-jiexufenxi.md'), savedFenxiCmd);

        // Mutation 2: break SKILL.md frontmatter
        const savedSkill = fs.readFileSync(path.join(rcCopy, 'kit/skills/dc-jiexufenxi/SKILL.md'));
        fs.writeFileSync(path.join(rcCopy, 'kit/skills/dc-jiexufenxi/SKILL.md'), '# broken\n', 'utf8');
        const mut2Out = (
          await runNodeAsync(path.join(rcCopy, 'scripts/repo-check.mjs'), [], { cwd: rcCopy, expectFailure: true })
        ).combined;
        assert.ok(
          mut2Out.includes('dc-jiexufenxi/SKILL.md') && /(?:frontmatter|name)/i.test(mut2Out),
          `T2-CLI-04 Mutation 2 应报错 SKILL.md frontmatter/name，实际:\n${mut2Out}`
        );
        fs.writeFileSync(path.join(rcCopy, 'kit/skills/dc-jiexufenxi/SKILL.md'), savedSkill);

        // Mutation 3: runtime-assembled forbidden token in temp copy
        const badToken = ['op', 'en', 'sp', 'ec'].join('');
        fs.writeFileSync(path.join(rcCopy, 'scripts/_bad_token_test.mjs'), `export const x = '${badToken}';\n`, 'utf8');
        const mut3Out = (
          await runNodeAsync(path.join(rcCopy, 'scripts/repo-check.mjs'), [], { cwd: rcCopy, expectFailure: true })
        ).combined;
        assert.ok(
          mut3Out.includes('_bad_token_test.mjs') && mut3Out.includes('命中禁止的外部框架词'),
          `T2-CLI-04 Mutation 3 应报错命中禁止的外部框架词，实际:\n${mut3Out}`
        );
        fs.rmSync(path.join(rcCopy, 'scripts/_bad_token_test.mjs'), { force: true });

        // T2-CLI-05: bootstrap.mjs rejects --modules & qa-kit/adapters/codex-config.toml absent
        await runNodeAsync(kitPaths.bootstrapScript, ['--modules', 'qa'], { cwd: tmp, expectFailure: true });
        await runNodeAsync(kitPaths.bootstrapScript, ['--modules', 'dev'], { cwd: tmp, expectFailure: true });
        assert.ok(!fs.existsSync(path.join(KIT_SOURCE_ROOT, 'qa-kit/adapters/codex-config.toml')));
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });
});
