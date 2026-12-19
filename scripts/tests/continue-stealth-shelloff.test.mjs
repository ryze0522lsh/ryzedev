import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  KIT_SOURCE_ROOT,
  assertSnapshotsEqual,
  assertStealthKitCleanInGitStatus,
  bootstrapRepoAsync,
  cleanupTrackedCacheKeys,
  createGitRepoAsync,
  createGitRepoFixture,
  createBareRemoteFixture,
  normLf,
  normalizeSlash,
  parseJsonStrict,
  runGitAsync,
  runNodeAsync,
  runToolAsync,
  sha256File,
  snapshotTree,
  trackContinueCacheKey,
  withTempDir,
  writeSpecStages,
  writeTextFile,
  writeTreeFiles,
} from './helpers/e2e-helpers.mjs';

function getContinueScript(repoRoot = KIT_SOURCE_ROOT) {
  return path.join(repoRoot, 'kit', 'tools', 'continue.mjs');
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

async function runContinue(scriptPath, args, cwd, options = {}) {
  const res = await runNodeAsync(scriptPath, args, { cwd, ...options });
  if (options.expectFailure) {
    return res.stdout.trim() ? res.stdout : res.combined;
  }
  return res.stdout;
}

describe('Continue: Stealth, Mode Switching & Shell-off Suite', { concurrency: 3 }, () => {
  it('T1-F10-01..05: mode switching stealth <-> managed, tracked AGENTS round-trip, positional & idempotent', async () => {
    await withTempDir('dck-cont-grpH-', async (tmp) => {
      const continueScript = getContinueScript();

      // T1-F10-01: stealth -> managed without pre-existing AGENTS.md
      const p1 = path.join(tmp, 'T1-F10-01');
      createGitRepoFixture(p1, { files: { 'index.js': 'console.log(1);\n' } });
      await runContinue(continueScript, ['takeover', '--source', p1, '--json'], tmp);
      const m1 = parseJsonStrict(
        await runContinue(continueScript, ['mode', '--target', p1, '--set', 'managed', '--json'], tmp),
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
      const p2 = path.join(tmp, 'T1-F10-02');
      createGitRepoFixture(p2, { files: { 'AGENTS.md': '# Keep Me\nTeam rule.\n', 'app.js': '1\n' } });
      const origHash2 = sha256File(path.join(p2, 'AGENTS.md'));
      await runContinue(continueScript, ['takeover', '--source', p2, '--json'], tmp);
      const m2 = parseJsonStrict(
        await runContinue(continueScript, ['mode', '--target', p2, '--set', 'managed', '--json'], tmp),
        'T1-F10-02'
      );
      assert.equal(m2.mode, 'managed');
      const agents2 = fs.readFileSync(path.join(p2, 'AGENTS.md'), 'utf8');
      assert.ok(
        agents2.includes('# Keep Me') &&
          agents2.includes('<!-- dev-coach:start -->') &&
          agents2.includes('<!-- qa-coach:start -->')
      );

      const m3 = parseJsonStrict(
        await runContinue(continueScript, ['mode', '--target', p2, '--set', 'stealth', '--json'], tmp),
        'T1-F10-03'
      );
      assert.equal(m3.mode, 'stealth');
      assert.equal(sha256File(path.join(p2, 'AGENTS.md')), origHash2, 'T1-F10-03: 切回隐身模式后 AGENTS.md 必须字节还原');
      assert.ok(fs.existsSync(path.join(p2, '.dev-coach/AGENTS.dev-coach.md')));
      assert.ok(fs.readFileSync(path.join(p2, '.git/info/exclude'), 'utf8').includes('# dev-coach-stealth:start'));
      assertStealthKitCleanInGitStatus(p2);

      // T1-F10-04: positional mode syntax & T1-F10-05: idempotent stealth
      const m4a = parseJsonStrict(
        await runContinue(continueScript, ['mode', '--target', p1, 'stealth', '--json'], tmp),
        'T1-F10-04-stealth'
      );
      assert.equal(m4a.mode, 'stealth');
      const m4b = parseJsonStrict(
        await runContinue(continueScript, ['mode', '--target', p1, 'managed', '--json'], tmp),
        'T1-F10-04-managed'
      );
      assert.equal(m4b.mode, 'managed');
      const m5a = parseJsonStrict(
        await runContinue(continueScript, ['mode', '--target', p2, '--set', 'stealth', '--json'], tmp),
        'T1-F10-05'
      );
      assert.equal(m5a.mode, 'stealth');
      const exclCount =
        fs.readFileSync(path.join(p2, '.git/info/exclude'), 'utf8').split('# dev-coach-stealth:start').length - 1;
      assert.equal(exclCount, 1, 'T1-F10-05: 重复切 stealth 不得产生重复 exclude 块');
    });
  });

  it('T1-F11A-01..05 (incl. 04b/04c): clean-check detection of kit files, markers, exclude, specs & nested skill leftovers', async () => {
    await withTempDir('dck-cont-grpI-A-', async (tmp) => {
      const continueScript = getContinueScript();

      // T1-F11A-01: untouched repo passes clean-check
      const cleanRepo = path.join(tmp, 'T1-F11A-01');
      createGitRepoFixture(cleanRepo, { files: { 'main.js': 'console.log(0);\n' } });
      const cc1 = parseJsonStrict(
        await runContinue(continueScript, ['clean-check', '--target', cleanRepo, '--json'], tmp),
        'T1-F11A-01'
      );
      assert.equal(cc1.ok, true);
      assert.equal(cc1.clean, true);
      assert.deepEqual(cc1.findings, []);

      // T1-F11A-02: stealth repo fails clean-check with findings
      const dirtyKitRepo = path.join(tmp, 'T1-F11A-02');
      createGitRepoFixture(dirtyKitRepo, { files: { 'main.js': 'console.log(0);\n' } });
      await runContinue(continueScript, ['takeover', '--source', dirtyKitRepo, '--json'], tmp);
      const cc2Text = await runContinue(continueScript, ['clean-check', '--target', dirtyKitRepo, '--json'], tmp, {
        expectFailure: true,
      });
      const cc2 = parseJsonStrict(cc2Text, 'T1-F11A-02');
      assert.equal(cc2.ok, false);
      assert.equal(cc2.clean, false);
      assert.ok(Array.isArray(cc2.findings) && cc2.findings.length >= 4);
      const cc2Plain = await runContinue(continueScript, ['clean-check', '--target', dirtyKitRepo], tmp, {
        expectFailure: true,
      });
      assert.ok(cc2Plain.includes('.dev-coach'));

      // T1-F11A-03: ONLY AGENTS.md marker
      const rAgents = path.join(tmp, 'T1-F11A-03');
      createGitRepoFixture(rAgents, { files: { 'AGENTS.md': '# X\n<!-- dev-coach:start -->\nhi\n<!-- dev-coach:end -->\n' } });
      const cc3 = parseJsonStrict(
        await runContinue(continueScript, ['clean-check', '--target', rAgents, '--json'], tmp, { expectFailure: true }),
        'T1-F11A-03'
      );
      assert.equal(cc3.clean, false);
      assert.ok(JSON.stringify(cc3.findings).includes('AGENTS.md'));

      // T1-F11A-04: ONLY .git/info/exclude marker / runtime exclude rules
      const rExcl = path.join(tmp, 'T1-F11A-04');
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
        await runContinue(continueScript, ['clean-check', '--target', rExcl, '--json'], tmp, { expectFailure: true }),
        'T1-F11A-04'
      );
      assert.equal(cc4.clean, false);
      const cc4Str = JSON.stringify(cc4.findings);
      assert.ok(cc4Str.includes('exclude'));
      assert.ok(cc4Str.includes('config.json') && cc4Str.includes('milestone-progress.json'));

      // T1-F11A-04b: ONLY leftover prototype/architecture/milestone spec files without .dev-coach
      const rSpecsLeft = path.join(tmp, 'T1-F11A-04b');
      createGitRepoFixture(rSpecsLeft, { files: { 'a.js': '1\n' } });
      writeTreeFiles(rSpecsLeft, {
        'specs/active/feat-x/prototype.md': '# p\n',
        'specs/active/feat-x/architecture.md': '# a\n',
        'specs/active/feat-x/milestone.md': '# m\n',
      });
      const cc4b = parseJsonStrict(
        await runContinue(continueScript, ['clean-check', '--target', rSpecsLeft, '--json'], tmp, { expectFailure: true }),
        'T1-F11A-04b'
      );
      assert.equal(cc4b.clean, false);
      const cc4bStr = JSON.stringify(cc4b.findings);
      assert.ok(
        cc4bStr.includes('prototype.md') && cc4bStr.includes('architecture.md') && cc4bStr.includes('milestone.md'),
        `T1-F11A-04b: 应检出残留阶段规格文件，实际=${cc4bStr}`
      );
      const so4b = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', rSpecsLeft, '--json'], tmp),
        'T1-F11A-04b-so'
      );
      assert.equal(so4b.ok, true);
      assert.equal(so4b.clean, true);

      // T1-F11A-04c: leftover references/*.md & agents/openai.yaml without .dev-coach
      const rNestedSkillLeft = path.join(tmp, 'T1-F11A-04c');
      createGitRepoFixture(rNestedSkillLeft, { files: { 'a.js': '1\n' } });
      writeTreeFiles(rNestedSkillLeft, {
        '.cursor/skills/dc-init/references/preview-and-reshape-templates.md': '# ref\n',
        '.codex/skills/dc-init/agents/openai.yaml': 'policy:\n  allow_implicit_invocation: false\n',
      });
      const cc4c = parseJsonStrict(
        await runContinue(continueScript, ['clean-check', '--target', rNestedSkillLeft, '--json'], tmp, {
          expectFailure: true,
        }),
        'T1-F11A-04c'
      );
      assert.equal(cc4c.clean, false);
      const cc4cStr = JSON.stringify(cc4c.findings);
      assert.ok(
        cc4cStr.includes('preview-and-reshape-templates.md') && cc4cStr.includes('openai.yaml'),
        `T1-F11A-04c: 应检出残留 references/*.md 与 agents/openai.yaml，实际=${cc4cStr}`
      );
      const so4c = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', rNestedSkillLeft, '--json'], tmp),
        'T1-F11A-04c-so'
      );
      assert.equal(so4c.ok, true);
      assert.equal(so4c.clean, true);
      assert.ok(!fs.existsSync(path.join(rNestedSkillLeft, '.cursor')), 'T1-F11A-04c: shell-off 后应清理空 .cursor');
      assert.ok(!fs.existsSync(path.join(rNestedSkillLeft, '.codex')), 'T1-F11A-04c: shell-off 后应清理空 .codex');

      // T1-F11A-05: ONLY .dev-coach-tmp/
      const rTmp = path.join(tmp, 'T1-F11A-05');
      createGitRepoFixture(rTmp, { files: { 'a.js': '1\n' } });
      fs.mkdirSync(path.join(rTmp, '.dev-coach-tmp'), { recursive: true });
      const cc5 = parseJsonStrict(
        await runContinue(continueScript, ['clean-check', '--target', rTmp, '--json'], tmp, { expectFailure: true }),
        'T1-F11A-05'
      );
      assert.equal(cc5.clean, false);
      assert.ok(JSON.stringify(cc5.findings).includes('.dev-coach-tmp'));
    });
  });

  it('T1-F11B-01..05: shell-off cleanup preserving user code, tracked AGENTS SHA-256, user exclude & --archive-dir', async () => {
    await withTempDir('dck-cont-grpI-B-', async (tmp) => {
      const continueScript = getContinueScript();

      // T1-F11B-01: shell-off preserves new user business file & removes kit shell
      const dirtyKitRepo = path.join(tmp, 'T1-F11B-01');
      createGitRepoFixture(dirtyKitRepo, { files: { 'main.js': 'console.log(0);\n' } });
      await runContinue(continueScript, ['takeover', '--source', dirtyKitRepo, '--json'], tmp);
      fs.mkdirSync(path.join(dirtyKitRepo, 'src'), { recursive: true });
      fs.writeFileSync(path.join(dirtyKitRepo, 'src/new-feature.js'), 'export const x = 42;\n', 'utf8');
      const so1 = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', dirtyKitRepo, '--json'], tmp),
        'T1-F11B-01'
      );
      assert.equal(so1.ok, true);
      assert.ok(fs.existsSync(path.join(dirtyKitRepo, 'src/new-feature.js')));
      for (const dirName of ['.dev-coach', '.cursor', '.codex', 'specs', 'qa', '.dev-coach-tmp']) {
        assert.ok(!fs.existsSync(path.join(dirtyKitRepo, dirName)), `T1-F11B-01: 脱壳后不应残留 ${dirName}`);
      }
      const ccAfter1 = parseJsonStrict(
        await runContinue(continueScript, ['clean-check', '--target', dirtyKitRepo, '--json'], tmp),
        'T1-F11B-01-cc'
      );
      assert.equal(ccAfter1.clean, true);

      // T1-F11B-02: managed with originally tracked AGENTS.md -> shell-off restores exact SHA-256
      const rTrack = path.join(tmp, 'T1-F11B-02');
      createGitRepoFixture(rTrack, { files: { 'AGENTS.md': '# Team\nKeep.\n', 'app.js': '1\n' } });
      const origTrackHash = sha256File(path.join(rTrack, 'AGENTS.md'));
      await runContinue(continueScript, ['takeover', '--source', rTrack, '--mode', 'managed', '--json'], tmp);
      const so2 = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', rTrack, '--json'], tmp),
        'T1-F11B-02'
      );
      assert.equal(so2.ok, true);
      assert.equal(sha256File(path.join(rTrack, 'AGENTS.md')), origTrackHash);
      assert.equal((await runGitAsync(rTrack, ['diff', 'AGENTS.md'])).stdout.trim(), '');
      await runContinue(continueScript, ['clean-check', '--target', rTrack, '--json'], tmp);

      // T1-F11B-03: managed where AGENTS.md did not exist -> shell-off deletes AGENTS.md
      const rNoAgents = path.join(tmp, 'T1-F11B-03');
      createGitRepoFixture(rNoAgents, { files: { 'app.js': '1\n' } });
      await runContinue(continueScript, ['takeover', '--source', rNoAgents, '--mode', 'managed', '--json'], tmp);
      assert.ok(fs.existsSync(path.join(rNoAgents, 'AGENTS.md')));
      await runContinue(continueScript, ['shell-off', '--target', rNoAgents, '--json'], tmp);
      assert.ok(!fs.existsSync(path.join(rNoAgents, 'AGENTS.md')), 'T1-F11B-03: 新建 AGENTS.md 脱壳后应删除');
      await runContinue(continueScript, ['clean-check', '--target', rNoAgents, '--json'], tmp);

      // T1-F11B-04: preserve pre-existing user line in .git/info/exclude
      const rUserExcl = path.join(tmp, 'T1-F11B-04');
      createGitRepoFixture(rUserExcl, {
        files: { 'app.js': '1\n' },
        excludeLines: ['*.local'],
      });
      await runContinue(continueScript, ['takeover', '--source', rUserExcl, '--json'], tmp);
      await runContinue(continueScript, ['shell-off', '--target', rUserExcl, '--json'], tmp);
      const finalExcl = fs.readFileSync(path.join(rUserExcl, '.git/info/exclude'), 'utf8');
      assert.ok(finalExcl.includes('*.local'), 'T1-F11B-04: 必须保留原有用户 exclude 规则');
      assert.ok(!finalExcl.includes('# dev-coach-stealth:start'));

      // T1-F11B-05: --archive-dir preserves archived report & specs
      const rArch = path.join(tmp, 'T1-F11B-05');
      const archOut = path.join(tmp, 'T1-F11B-05-archive');
      fs.mkdirSync(archOut, { recursive: true });
      createGitRepoFixture(rArch, { files: { 'app.js': '1\n' } });
      await runContinue(continueScript, ['takeover', '--source', rArch, '--json'], tmp);
      await runContinue(continueScript, ['shell-off', '--target', rArch, '--archive-dir', archOut, '--json'], tmp);
      await runContinue(continueScript, ['clean-check', '--target', rArch, '--json'], tmp);
      assert.ok(hasFileNamed(archOut, 'takeover-report.md'), 'T1-F11B-05: 归档目录缺少 takeover-report.md');
      assert.ok(hasFileNamed(archOut, 'project.md'), 'T1-F11B-05: 归档目录缺少 specs/project.md');
    });
  });

  it('T1-F18-01: legacy doc conversion, dead-path detection, stealth zero-write & shell-off cleanup', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-grpK-', async (tmp) => {
        const continueScript = getContinueScript();
        const r = path.join(tmp, 'T1-F18-01');
        const neutralCwd = path.join(tmp, 'T1-F18-01-cwd');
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
        const anOut = await runContinue(continueScript, ['analyze', '--source', r, '--json'], neutralCwd);
        const an = parseJsonStrict(anOut, 'T1-F18-01-analyze');
        trackContinueCacheKey(an, cacheKeys);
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
        assert.equal((await runGitAsync(r, ['status', '--porcelain'])).stdout.trim(), '', 'T1-F18-01: analyze 不得改动工作区');
        assert.equal(fs.readdirSync(neutralCwd).length, 0, 'T1-F18-01: analyze 不得污染当前工作目录');

        // 2. takeover --json
        const tkOut = await runContinue(continueScript, ['takeover', '--source', r, '--json'], tmp);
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

        // 3. shell-off + clean-check
        const soOut = await runContinue(continueScript, ['shell-off', '--target', r, '--json'], tmp);
        const so = parseJsonStrict(soOut, 'T1-F18-01-shell-off');
        assert.equal(so.ok, true);
        assert.equal(so.clean, true);

        const ccOut = await runContinue(continueScript, ['clean-check', '--target', r, '--json'], tmp);
        const cc = parseJsonStrict(ccOut, 'T1-F18-01-clean-check');
        assert.equal(cc.ok, true);
        assert.equal(cc.clean, true);
        assert.deepEqual(cc.findings, []);

        for (const dirName of ['specs', '.dev-coach', '.cursor', '.codex', 'qa']) {
          assert.ok(!fs.existsSync(path.join(r, dirName)), `T1-F18-01: shell-off 后不应残留 ${dirName}`);
        }
        assert.equal(sha256File(path.join(r, 'README.md')), origReadmeHash, 'T1-F18-01: shell-off 后 README.md 必须保持不变');
        assert.equal(sha256File(path.join(r, 'docs/design.md')), origDesignHash, 'T1-F18-01: shell-off 后 docs/design.md 必须保持不变');
        assert.equal((await runGitAsync(r, ['status', '--porcelain'])).stdout.trim(), '', 'T1-F18-01: shell-off 后 git status 必须完全干净');
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T1-P2-01: local & bare remote multi-commit history (--depth 20) + takeover + qa/verify-* shell-off cleanup', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-p2-01-', async (tmp) => {
        const continueScript = getContinueScript();
        const p2Local = path.join(tmp, 'T1-P2-01-local');
        createGitRepoFixture(p2Local, {
          branch: 'main',
          files: {
            'package.json': JSON.stringify({ name: 'p2-hist', private: true, scripts: { test: 'node -e "process.exit(0)"' } }, null, 2),
            'src/engine.js': 'export function calc(x) { return x + 1; }\n',
          },
        });
        for (let i = 1; i <= 3; i += 1) {
          fs.appendFileSync(path.join(p2Local, 'src/engine.js'), `// safeguard ${i}\n`, 'utf8');
          await runGitAsync(p2Local, ['add', '-A']);
          await runGitAsync(p2Local, [
            '-c',
            'user.name=Author',
            '-c',
            'user.email=author@local',
            'commit',
            '-m',
            `fix(engine): keep guard #${i} for rounding`,
          ]);
        }

        const p2Bare = path.join(tmp, 'T1-P2-01-remote.git');
        fs.mkdirSync(p2Bare, { recursive: true });
        await runGitAsync(p2Bare, ['init', '--bare']);
        await runGitAsync(p2Bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
        await runGitAsync(p2Local, ['remote', 'add', 'origin', pathToFileURL(p2Bare).href]);
        await runGitAsync(p2Local, ['push', 'origin', 'main:main']);

        const anLocal = parseJsonStrict(
          await runContinue(continueScript, ['analyze', '--source', p2Local, '--json'], tmp),
          'T1-P2-01-local-analyze'
        );
        trackContinueCacheKey(anLocal, cacheKeys);
        assert.equal(anLocal.gitHistory.available, true);
        assert.ok(anLocal.gitHistory.recentCommits.length >= 4, '本地 analyze 应保留全部 4 条提交');
        assert.ok(
          anLocal.gitHistory.moduleMotives.some(
            (m) => m.path === 'src/engine.js' && m.recentReasons.some((r) => r.subject.includes('rounding'))
          ),
          '本地 analyze moduleMotives 应包含 src/engine.js 设计动机'
        );

        const anRemote = parseJsonStrict(
          await runContinue(continueScript, ['analyze', '--source', pathToFileURL(p2Bare).href, '--json'], tmp),
          'T1-P2-01-remote-analyze'
        );
        trackContinueCacheKey(anRemote, cacheKeys);
        assert.equal(anRemote.gitHistory.available, true);
        assert.ok(anRemote.gitHistory.recentCommits.length >= 4, '远程 analyze (--depth 20) 应保留 4 条历史提交');
        assert.ok(
          anRemote.gitHistory.moduleMotives.some((m) => m.path === 'src/engine.js'),
          '远程 analyze 应识别 src/engine.js 历史动机'
        );

        const tkP2 = parseJsonStrict(
          await runContinue(continueScript, ['takeover', '--source', p2Local, '--json'], tmp),
          'T1-P2-01-takeover'
        );
        assert.equal(tkP2.ok, true);
        assert.ok(fs.existsSync(path.join(p2Local, 'specs/glossary.md')), 'takeover 应部署 specs/glossary.md');
        assert.ok(fs.existsSync(path.join(p2Local, 'specs/adr.md')), 'takeover 应部署 specs/adr.md');
        const reportTxt = fs.readFileSync(path.join(p2Local, '.dev-coach/reports/takeover-report.md'), 'utf8');
        const baselineTxt = fs.readFileSync(path.join(p2Local, 'specs/current/baseline.md'), 'utf8');
        assert.ok(reportTxt.includes('Git 历史脉络与关键设计动机') && reportTxt.includes('rounding'));
        assert.ok(baselineTxt.includes('Git 历史脉络与关键设计动机') && baselineTxt.includes('src/engine.js'));

        // Simulate verify-<app>.md written during project lifecycle, ensure shell-off + clean-check cleans it completely
        fs.mkdirSync(path.join(p2Local, 'qa'), { recursive: true });
        fs.writeFileSync(path.join(p2Local, 'qa/verify-engine.md'), '# verify engine\n', 'utf8');
        const soP2 = parseJsonStrict(
          await runContinue(continueScript, ['shell-off', '--target', p2Local, '--json'], tmp),
          'T1-P2-01-shell-off'
        );
        assert.equal(soP2.ok, true);
        assert.equal(soP2.clean, true);
        const ccP2 = parseJsonStrict(
          await runContinue(continueScript, ['clean-check', '--target', p2Local, '--json'], tmp),
          'T1-P2-01-clean-check'
        );
        assert.equal(ccP2.ok, true);
        assert.equal(ccP2.clean, true);
        assert.equal(fs.existsSync(path.join(p2Local, 'qa/verify-engine.md')), false, 'shell-off 后不应残留 qa/verify-engine.md');
        assert.equal(fs.existsSync(path.join(p2Local, 'specs')), false, 'shell-off 后不应残留 specs/');
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T1-P2-02 (Cases A-E): env-wizard <REDACTED> zero secret leakage, .gitignore rules & deep py/dev verify discovery', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-p2-02-', async (tmp) => {
        const continueScript = getContinueScript();

        // Case A: missing .env, missing node_modules, .gitignore missing .env
        const p2EnvA = path.join(tmp, 'T1-P2-02-A');
        createGitRepoFixture(p2EnvA, {
          branch: 'main',
          files: {
            'package.json': JSON.stringify(
              { name: 'env-a', private: true, dependencies: { express: '^4.0.0' }, scripts: { test: 'node -e "process.exit(0)"' } },
              null,
              2
            ),
            '.env.example': 'PORT=3000\nAPI_KEY=demo\nDB_PASSWORD=demo\n',
            '.gitignore': 'node_modules/\n',
            'src/index.js': 'console.log(1);\n',
          },
        });
        const anEnvA = parseJsonStrict(
          await runContinue(continueScript, ['analyze', '--source', p2EnvA, '--json'], tmp),
          'T1-P2-02-A-analyze'
        );
        trackContinueCacheKey(anEnvA, cacheKeys);
        assert.equal(anEnvA.envWizard.needed, true);
        const wizA = parseJsonStrict(
          await runContinue(continueScript, ['env-wizard', '--target', p2EnvA, '--json'], tmp),
          'T1-P2-02-A-wizard'
        );
        assert.equal(wizA.ok, true);
        assert.equal(wizA.envWizard.needed, true);
        const kindsA = wizA.envWizard.steps.map((s) => s.kind);
        for (const k of ['gitignore', 'env', 'dependency', 'verify']) {
          assert.ok(kindsA.includes(k), `Case A 向导应包含 ${k} 步骤，实际: ${kindsA.join(',')}`);
        }
        const envStepA = wizA.envWizard.steps.find((s) => s.kind === 'env');
        const apiKeyEntryA = envStepA.keysToFill.find((x) => x.key === 'API_KEY');
        assert.equal(apiKeyEntryA.suggestedPlaceholder, '<REDACTED>');

        // Case B: .env exists with REAL secrets -> zero leakage in analyze, env-wizard, cache JSON, and takeover-report.md
        const realSecret1 = ['sk', 'real', '99887766554433221100'].join('-');
        const realSecret2 = 'TopSecretValue123!';
        const p2EnvB = path.join(tmp, 'T1-P2-02-B');
        createGitRepoFixture(p2EnvB, {
          branch: 'main',
          files: {
            'package.json': JSON.stringify({ name: 'env-b', private: true, scripts: { test: 'node -e "process.exit(0)"' } }, null, 2),
            '.env.example': 'PORT=3000\nAPI_KEY=demo\nDB_PASSWORD=demo\nREDIS_URL=redis://localhost:6379\nJWT_SECRET=changeme\n',
            '.gitignore': 'node_modules/\n.env\n',
            'src/index.js': 'console.log(1);\n',
          },
          untrackedFiles: {
            '.env': `PORT=8080\nAPI_KEY=${realSecret1}\nDB_PASSWORD=${realSecret2}\nJWT_SECRET=changeme\n`,
          },
        });
        const anEnvBOut = await runContinue(continueScript, ['analyze', '--source', p2EnvB, '--json'], tmp);
        const anEnvB = parseJsonStrict(anEnvBOut, 'T1-P2-02-B-analyze');
        trackContinueCacheKey(anEnvB, cacheKeys);
        assert.ok(anEnvB.envWizard.missingEnvKeys.includes('REDIS_URL'), '应检出缺失变量 REDIS_URL');
        assert.ok(anEnvB.envWizard.placeholderEnvKeys.includes('JWT_SECRET'), '应检出占位变量 JWT_SECRET');
        assert.equal(anEnvB.envWizard.gitignoreCoversEnv, true);

        const wizBOut = await runContinue(continueScript, ['env-wizard', '--target', p2EnvB, '--json'], tmp);
        const wizB = parseJsonStrict(wizBOut, 'T1-P2-02-B-wizard');
        assert.equal(wizB.envWizard.needed, true);

        const tkEnvBOut = await runContinue(continueScript, ['takeover', '--source', p2EnvB, '--json'], tmp);
        const tkEnvB = parseJsonStrict(tkEnvBOut, 'T1-P2-02-B-takeover');
        assert.equal(tkEnvB.ok, true);

        const cacheFileB = path.join(os.tmpdir(), 'dev-coach-continue-cache', `${anEnvB.cacheKey}.json`);
        const cacheTxtB = fs.existsSync(cacheFileB) ? fs.readFileSync(cacheFileB, 'utf8') : '';
        const reportTxtB = fs.readFileSync(path.join(p2EnvB, '.dev-coach/reports/takeover-report.md'), 'utf8');
        for (const [label, blob] of [
          ['analyze JSON', anEnvBOut],
          ['env-wizard JSON', wizBOut],
          ['cache JSON', cacheTxtB],
          ['takeover-report.md', reportTxtB],
        ]) {
          assert.equal(blob.includes(realSecret1), false, `${label} 绝不得泄露真实 API_KEY`);
          assert.equal(blob.includes(realSecret2), false, `${label} 绝不得泄露真实 DB_PASSWORD`);
        }
        assert.ok(reportTxtB.includes('<REDACTED>'), 'takeover-report.md 应包含 <REDACTED> 脱敏提示');

        const soEnvB = parseJsonStrict(
          await runContinue(continueScript, ['shell-off', '--target', p2EnvB, '--json'], tmp),
          'T1-P2-02-B-shell-off'
        );
        assert.equal(soEnvB.ok, true);
        assert.equal(soEnvB.clean, true);

        // Case C: inline comments + quotes, embedded URI credentials masking, and .gitignore **/.env / !.env* rules
        const p2EnvC = path.join(tmp, 'T1-P2-02-C');
        createGitRepoFixture(p2EnvC, {
          branch: 'main',
          files: {
            'package.json': JSON.stringify({ name: 'env-c', private: true, scripts: { test: 'node -e "process.exit(0)"' } }, null, 2),
            '.env.example':
              [
                'API_KEY="changeme" # inline comment after quote',
                "SINGLE_KEY='changeme' # single quote comment",
                'EMPTY_WITH_COMMENT= # fill this in',
                'PLAIN_CFG=hello # trailing comment',
                'APP_URL=https://example.com',
                'DATABASE_URL="postgres://admin:ProdPass123!@db.internal:5432/prod"',
              ].join('\n') + '\n',
            '.gitignore': '**/.env\n',
            'src/index.js': 'console.log(1);\n',
          },
          untrackedFiles: {
            '.env':
              [
                'API_KEY="changeme" # inline comment after quote',
                "SINGLE_KEY='changeme' # single quote comment",
                'EMPTY_WITH_COMMENT= # fill this in',
                'PLAIN_CFG=hello # trailing comment',
              ].join('\n') + '\n',
          },
        });
        const anEnvCOut = await runContinue(continueScript, ['analyze', '--source', p2EnvC, '--json'], tmp);
        const anEnvC = parseJsonStrict(anEnvCOut, 'T1-P2-02-C-analyze');
        trackContinueCacheKey(anEnvC, cacheKeys);
        const wizCOut = await runContinue(continueScript, ['env-wizard', '--target', p2EnvC, '--json'], tmp);
        const wizC = parseJsonStrict(wizCOut, 'T1-P2-02-C-wizard');
        assert.equal(wizC.ok, true);
        assert.equal(wizC.envWizard.gitignoreCoversEnv, true, '**/.env 应识别为已覆盖 .env');
        assert.equal(wizC.envWizard.configuredEnvCount, 1, '仅 PLAIN_CFG 应计为已配置，带注释的占位/空值不得计入');
        for (const pk of ['API_KEY', 'SINGLE_KEY', 'EMPTY_WITH_COMMENT']) {
          assert.ok(wizC.envWizard.placeholderEnvKeys.includes(pk), `placeholderEnvKeys 应包含 ${pk}`);
        }
        assert.ok(wizC.envWizard.missingEnvKeys.includes('DATABASE_URL'));
        assert.ok(wizC.envWizard.missingEnvKeys.includes('APP_URL'));
        const envStepC = wizC.envWizard.steps.find((s) => s.kind === 'env');
        const dbEntryC = envStepC.keysToFill.find((x) => x.key === 'DATABASE_URL');
        const appUrlEntryC = envStepC.keysToFill.find((x) => x.key === 'APP_URL');
        assert.equal(dbEntryC.isSecret, true, '含账密 URI 的 DATABASE_URL 必须标记为 isSecret');
        assert.equal(dbEntryC.suggestedPlaceholder, '<REDACTED>', '含账密 URI 不得回显密码');
        assert.equal(appUrlEntryC.isSecret, false, '普通 URL 不应误报为 secret');
        assert.equal(appUrlEntryC.suggestedPlaceholder, 'https://example.com');
        const cacheFileC = path.join(os.tmpdir(), 'dev-coach-continue-cache', `${anEnvC.cacheKey}.json`);
        const cacheTxtC = fs.existsSync(cacheFileC) ? fs.readFileSync(cacheFileC, 'utf8') : '';
        for (const [label, blob] of [
          ['analyze JSON', anEnvCOut],
          ['env-wizard JSON', wizCOut],
          ['cache JSON', cacheTxtC],
        ]) {
          assert.equal(blob.includes('ProdPass123!'), false, `${label} 绝不得回显 .env.example 中的数据库密码`);
        }

        for (const [giContent, expectedCovered, desc] of [
          ['.env*\n!.env*\n', false, '.env* 后接 !.env* 应取消忽略'],
          ['.env*\n!/.env*\n', false, '.env* 后接 !/.env* 应取消忽略'],
          ['**/.env*\n!**/.env*\n', false, '**/.env* 后接 !**/.env* 应取消忽略'],
          ['**/.env*\n!.env.example\n', true, '**/.env* 后接 !.env.example 仍覆盖 .env'],
          ['/.env*\n!.env.sample\n', true, '/.env* 后接 !.env.sample 仍覆盖 .env'],
        ]) {
          fs.writeFileSync(path.join(p2EnvC, '.gitignore'), giContent, 'utf8');
          const wizGi = parseJsonStrict(
            await runContinue(continueScript, ['env-wizard', '--target', p2EnvC, '--json'], tmp),
            `T1-P2-02-C-gi-${desc}`
          );
          assert.equal(wizGi.envWizard.gitignoreCoversEnv, expectedCovered, desc);
        }

        // Case D: requirements.in/.lock missing .venv + depth-3+ test verify command discovery (not bare node -v)
        const p2EnvPy = path.join(tmp, 'T1-P2-02-D-py-depth');
        createGitRepoFixture(p2EnvPy, {
          branch: 'main',
          files: {
            'requirements.in': 'requests>=2.31\n',
            'requirements.lock': 'requests==2.32.3\n',
            '.env.example': 'API_TOKEN=demo\n',
            'apps/web/tests/test_filters.cjs': 'const assert = require("node:assert/strict");\nassert.equal(1, 1);\n',
            'apps/db/unit/test_orders.py':
              'import unittest\nclass T(unittest.TestCase):\n    def test_ok(self):\n        self.assertEqual(1, 1)\n',
            'outputs/ignored.test.mjs': 'throw new Error("outputs dir must be skipped");\n',
          },
        });
        const wizPyOut = await runContinue(continueScript, ['env-wizard', '--target', p2EnvPy, '--json'], tmp);
        const wizPy = parseJsonStrict(wizPyOut, 'T1-P2-02-D-py');
        assert.equal(wizPy.ok, true);
        assert.equal(wizPy.envWizard.needed, true);
        assert.ok(
          wizPy.envGaps.some((g) => g.includes('虚拟环境')),
          `requirements.in/.lock 缺失 .venv 必须进入 envGaps，实际: ${JSON.stringify(wizPy.envGaps)}`
        );
        const depPy = wizPy.envWizard.steps.find((s) => s.kind === 'dependency');
        assert.ok(
          depPy && depPy.command.includes('requirements.'),
          `Python 依赖安装命令应引用 requirements.*，实际: ${depPy?.command}`
        );
        const verifyPy = wizPy.envWizard.steps.find((s) => s.kind === 'verify');
        assert.ok(verifyPy, 'env-wizard 应生成 verify 步骤');
        assert.notEqual(verifyPy.command, 'node -v', '存在真实深层测试时 verify 不得退化为 bare node -v');
        assert.ok(
          verifyPy.command.includes('test_filters.cjs') && !verifyPy.command.includes('outputs/'),
          `verify 应探测到 depth-3 test_filters.cjs 并跳过 outputs/，实际: ${verifyPy.command}`
        );

        // Case E: ./dev wrapper + requirements.lock + depth-3 Python tests
        const p2EnvDev = path.join(tmp, 'T1-P2-02-E-dev-wrapper');
        createGitRepoFixture(p2EnvDev, {
          branch: 'main',
          files: {
            dev: '#!/usr/bin/env python3\n# usage: ./dev check --plan\nprint("ok")\n',
            'requirements.lock': 'flask==3.0.0\n',
            'pkg/sub/tests/test_item.py': 'import unittest\n',
          },
        });
        const wizDev = parseJsonStrict(
          await runContinue(continueScript, ['env-wizard', '--target', p2EnvDev, '--json'], tmp),
          'T1-P2-02-E-dev'
        );
        assert.ok(wizDev.envGaps.some((g) => g.includes('虚拟环境')));
        const verifyDev = wizDev.envWizard.steps.find((s) => s.kind === 'verify');
        assert.equal(verifyDev.command, './dev check --plan', '存在 ./dev check --plan 时 verify 应优先推荐 ./dev check --plan');
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T2-SHL-01..05: CRLF/untracked AGENTS round-trip, qa-coach marker, idempotent shell-off, tracked .cursor/specs & status helper regressions', async () => {
    await withTempDir('dck-cont-t2shl1-', async (tmp) => {
      const continueScript = getContinueScript();

      // T2-SHL-01: CRLF tracked AGENTS.md round-trip stealth -> managed -> stealth
      const s1 = path.join(tmp, 'T2-SHL-01');
      createGitRepoFixture(s1, {
        files: { 'AGENTS.md': '# Team CRLF\r\n<!-- custom-note -->\r\nRule 1\r\n', 'app.js': '1\n' },
      });
      const h1 = sha256File(path.join(s1, 'AGENTS.md'));
      await runContinue(continueScript, ['takeover', '--source', s1, '--json'], tmp);
      await runContinue(continueScript, ['mode', '--target', s1, '--set', 'managed', '--json'], tmp);
      await runContinue(continueScript, ['mode', '--target', s1, '--set', 'stealth', '--json'], tmp);
      assert.equal(sha256File(path.join(s1, 'AGENTS.md')), h1, 'T2-SHL-01: CRLF tracked AGENTS.md 往返后必须字节级一致');
      assert.equal((await runGitAsync(s1, ['diff', 'AGENTS.md'])).stdout.trim(), '');

      // T2-SHL-02: untracked pre-existing AGENTS.md preserved after shell-off & bootstrap -> stealth
      const s2 = path.join(tmp, 'T2-SHL-02');
      createGitRepoFixture(s2, {
        files: { 'app.js': '1\n' },
        untrackedFiles: { 'AGENTS.md': '# My Draft\nUser private notes.\n' },
      });
      await runContinue(continueScript, ['takeover', '--source', s2, '--json'], tmp);
      await runContinue(continueScript, ['mode', '--target', s2, '--set', 'managed', '--json'], tmp);
      await runContinue(continueScript, ['shell-off', '--target', s2, '--json'], tmp);
      const afterDraft = fs.readFileSync(path.join(s2, 'AGENTS.md'), 'utf8');
      assert.ok(afterDraft.includes('# My Draft') && afterDraft.includes('User private notes.'));
      assert.ok(!afterDraft.includes('<!-- dev-coach:start -->') && !afterDraft.includes('<!-- qa-coach:start -->'));
      await runContinue(continueScript, ['clean-check', '--target', s2, '--json'], tmp);

      const s2Boot = path.join(tmp, 'T2-SHL-02-bootstrap-stealth');
      createGitRepoFixture(s2Boot, {
        files: { 'app.js': '1\n' },
        untrackedFiles: { 'AGENTS.md': '# My Draft\nUser private notes.\n' },
      });
      const origDraftHash = sha256File(path.join(s2Boot, 'AGENTS.md'));
      await bootstrapRepoAsync(s2Boot, ['cursor', 'codex']);
      const s2ModeRes = parseJsonStrict(
        await runContinue(
          path.join(s2Boot, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s2Boot, '--set', 'stealth', '--json'],
          tmp
        ),
        'T2-SHL-02-bootstrap-stealth'
      );
      assert.equal(s2ModeRes.ok, true);
      assert.equal(s2ModeRes.mode, 'stealth');
      assert.equal(s2ModeRes.kitStatusClean, true, 'T2-SHL-02: 预存未跟踪 AGENTS.md 在 bootstrap -> stealth 后必须返回 kitStatusClean: true');
      assert.equal(sha256File(path.join(s2Boot, 'AGENTS.md')), origDraftHash, 'T2-SHL-02: 预存未跟踪 AGENTS.md 必须字节级原样保留');

      // T2-SHL-03: clean-check catches lone qa-coach marker
      const s3 = path.join(tmp, 'T2-SHL-03');
      createGitRepoFixture(s3, {
        files: { 'AGENTS.md': '# Keep\n<!-- qa-coach:start -->\ntest\n<!-- qa-coach:end -->\n' },
      });
      const cc3 = parseJsonStrict(
        await runContinue(continueScript, ['clean-check', '--target', s3, '--json'], tmp, { expectFailure: true }),
        'T2-SHL-03'
      );
      assert.equal(cc3.clean, false);
      assert.ok(JSON.stringify(cc3.findings).includes('AGENTS.md'));

      // T2-SHL-04: shell-off idempotent (running twice)
      const s4 = path.join(tmp, 'T2-SHL-04');
      createGitRepoFixture(s4, { files: { 'main.js': 'export const ok = 1;\n' } });
      await runContinue(continueScript, ['takeover', '--source', s4, '--json'], tmp);
      await runContinue(continueScript, ['shell-off', '--target', s4, '--json'], tmp);
      const soSecond = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', s4, '--json'], tmp),
        'T2-SHL-04'
      );
      assert.equal(soSecond.ok, true);
      await runContinue(continueScript, ['clean-check', '--target', s4, '--json'], tmp);
      assert.equal(normLf(fs.readFileSync(path.join(s4, 'main.js'), 'utf8')), 'export const ok = 1;\n');

      // T2-SHL-05: pre-existing tracked .cursor/ and specs/ protected across takeover/mode/shell-off
      const s5 = path.join(tmp, 'T2-SHL-05');
      createGitRepoFixture(s5, {
        files: {
          '.cursor/rules/team.mdc': '---\nalwaysApply: true\n---\n# Team Rule\n',
          'specs/legacy.md': '# Legacy Spec\n',
        },
      });
      const hTeam = sha256File(path.join(s5, '.cursor/rules/team.mdc'));
      const hLeg = sha256File(path.join(s5, 'specs/legacy.md'));
      await runContinue(continueScript, ['takeover', '--source', s5, '--json'], tmp);
      assert.equal(sha256File(path.join(s5, '.cursor/rules/team.mdc')), hTeam);
      assert.equal(sha256File(path.join(s5, 'specs/legacy.md')), hLeg);
      await runContinue(continueScript, ['mode', '--target', s5, '--set', 'managed', '--json'], tmp);
      await runContinue(continueScript, ['shell-off', '--target', s5, '--json'], tmp);
      assert.equal(sha256File(path.join(s5, '.cursor/rules/team.mdc')), hTeam);
      assert.equal(sha256File(path.join(s5, 'specs/legacy.md')), hLeg);
      assert.equal((await runGitAsync(s5, ['diff', '--', '.cursor/rules/team.mdc', 'specs/legacy.md'])).stdout.trim(), '');
      await runContinue(continueScript, ['clean-check', '--target', s5, '--json'], tmp);

      // Regression sub-checks: assertStealthKitCleanInGitStatus catches renames involving AGENTS.md and rejects substring traps
      const sRenameToAgents = path.join(tmp, 'T2-SHL-rename-to-agents');
      createGitRepoFixture(sRenameToAgents, { files: { 'foo.txt': 'hello\n' } });
      await runGitAsync(sRenameToAgents, ['mv', 'foo.txt', 'AGENTS.md']);
      assert.throws(
        () => assertStealthKitCleanInGitStatus(sRenameToAgents, ['foo.txt']),
        /AGENTS\.md/,
        'assertStealthKitCleanInGitStatus 必须拒绝 R foo.txt -> AGENTS.md'
      );

      const sRenameFromAgents = path.join(tmp, 'T2-SHL-rename-from-agents');
      createGitRepoFixture(sRenameFromAgents, { files: { 'AGENTS.md': '# Team\n' } });
      await runGitAsync(sRenameFromAgents, ['mv', 'AGENTS.md', 'foo.txt']);
      assert.throws(
        () => assertStealthKitCleanInGitStatus(sRenameFromAgents, ['foo.txt']),
        /AGENTS\.md/,
        'assertStealthKitCleanInGitStatus 必须拒绝 R AGENTS.md -> foo.txt'
      );

      const sSubTrap = path.join(tmp, 'T2-SHL-substring-trap');
      createGitRepoFixture(sSubTrap, {
        files: { 'app.js': '1\n', 'src/other-app.js': '2\n' },
        dirtyFiles: { 'src/other-app.js': '3\n' },
      });
      assert.throws(
        () => assertStealthKitCleanInGitStatus(sSubTrap, ['app.js']),
        /app\.js/,
        'assertStealthKitCleanInGitStatus 不得把 src/other-app.js 子串误匹配为 app.js'
      );
    });
  });

  it('T2-SHL-06..09: autocrlf remote CRLF, non-git no-NL, bootstrap->stealth AGENTS edge cases & git mv AGENTS clean-check', async () => {
    await withTempDir('dck-cont-t2shl2-', async (tmp) => {
      const continueScript = getContinueScript();

      // T2-SHL-06: bare file:// remote with tracked AGENTS.md under core.autocrlf=true -> takeover -> shell-off preserves exact bytes
      const autocrlfCfg = path.join(tmp, '.autocrlf-gitconfig');
      fs.writeFileSync(autocrlfCfg, '[core]\n\tautocrlf = true\n', 'utf8');
      const autocrlfEnv = {
        GIT_CONFIG_GLOBAL: autocrlfCfg,
        GIT_CONFIG_SYSTEM: autocrlfCfg,
      };
      const remoteBox6 = path.join(tmp, 'T2-SHL-06-remotes');
      const { bareUrl: bareUrl6 } = await createBareRemoteFixture(remoteBox6, 'crlf-agents-remote', {
        branch: 'main',
        files: {
          'AGENTS.md': '# Upstream Agents\nDo not alter.\n',
          'app.js': 'console.log(1);\n',
        },
      });
      const base6 = path.join(tmp, 'T2-SHL-06-ws');
      fs.mkdirSync(base6, { recursive: true });
      await runContinue(continueScript, ['takeover', '--source', bareUrl6, '--base-dir', base6, '--json'], tmp, {
        env: autocrlfEnv,
      });
      const repo6 = path.join(base6, 'crlf-agents-remote');
      const origCheckoutHash6 = sha256File(path.join(repo6, 'AGENTS.md'));
      assertStealthKitCleanInGitStatus(repo6);
      const so6 = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', repo6, '--json'], tmp, { env: autocrlfEnv }),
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

      // T2-SHL-07: Non-Git repo with AGENTS.md lacking trailing newline -> takeover -> shell-off preserves exact bytes
      const nonGitNoNl = path.join(tmp, 'T2-SHL-07-nongit-no-nl');
      fs.mkdirSync(nonGitNoNl, { recursive: true });
      const noNlContent = '# Existing NonGit Agents\nNo trailing nl';
      fs.writeFileSync(path.join(nonGitNoNl, 'AGENTS.md'), noNlContent, 'utf8');
      fs.writeFileSync(path.join(nonGitNoNl, 'main.py'), 'print(1)\n', 'utf8');
      const noNlHash7 = sha256File(path.join(nonGitNoNl, 'AGENTS.md'));
      await runContinue(continueScript, ['takeover', '--source', nonGitNoNl, '--json'], tmp);
      assert.equal(sha256File(path.join(nonGitNoNl, 'AGENTS.md')), noNlHash7);
      const so7 = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', nonGitNoNl, '--json'], tmp),
        'T2-SHL-07-shell-off'
      );
      assert.equal(so7.ok, true);
      assert.equal(so7.clean, true);
      assert.equal(
        sha256File(path.join(nonGitNoNl, 'AGENTS.md')),
        noNlHash7,
        'T2-SHL-07: 非 Git 项目无尾换行 AGENTS.md 在 shell-off 后必须字节级原样保留'
      );

      // T2-SHL-08: bootstrap -> deployed continue.mjs mode --set stealth
      const s8Crlf = path.join(tmp, 'T2-SHL-08-crlf');
      createGitRepoFixture(s8Crlf, {
        files: { 'AGENTS.md': '# Tracked Team Agents\r\nLine 2\r\n', 'app.js': '1\n' },
      });
      const h8Crlf = sha256File(path.join(s8Crlf, 'AGENTS.md'));
      await bootstrapRepoAsync(s8Crlf, ['cursor', 'codex']);
      const m8Crlf = parseJsonStrict(
        await runContinue(
          path.join(s8Crlf, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s8Crlf, '--set', 'stealth', '--json'],
          tmp
        ),
        'T2-SHL-08-crlf'
      );
      assert.equal(m8Crlf.ok, true);
      assert.equal(m8Crlf.kitStatusClean, true);
      assert.equal(sha256File(path.join(s8Crlf, 'AGENTS.md')), h8Crlf);
      assertStealthKitCleanInGitStatus(s8Crlf);

      const s8NoNl = path.join(tmp, 'T2-SHL-08-no-nl');
      createGitRepoFixture(s8NoNl, {
        files: { 'AGENTS.md': '# Tracked Team Agents\nNo trailing newline', 'app.js': '1\n' },
      });
      const h8NoNl = sha256File(path.join(s8NoNl, 'AGENTS.md'));
      await bootstrapRepoAsync(s8NoNl, ['cursor', 'codex']);
      const m8NoNl = parseJsonStrict(
        await runContinue(
          path.join(s8NoNl, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s8NoNl, '--set', 'stealth', '--json'],
          tmp
        ),
        'T2-SHL-08-no-nl'
      );
      assert.equal(m8NoNl.ok, true);
      assert.equal(m8NoNl.kitStatusClean, true);
      assert.equal(sha256File(path.join(s8NoNl, 'AGENTS.md')), h8NoNl);
      assertStealthKitCleanInGitStatus(s8NoNl);

      const s8Empty = path.join(tmp, 'T2-SHL-08-empty');
      createGitRepoFixture(s8Empty, {
        files: { 'app.js': '1\n' },
        untrackedFiles: { 'AGENTS.md': '' },
      });
      await bootstrapRepoAsync(s8Empty, ['cursor', 'codex']);
      const m8Empty = parseJsonStrict(
        await runContinue(
          path.join(s8Empty, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s8Empty, '--set', 'stealth', '--json'],
          tmp
        ),
        'T2-SHL-08-empty'
      );
      assert.equal(m8Empty.ok, true);
      assert.equal(m8Empty.kitStatusClean, true);
      assert.ok(fs.existsSync(path.join(s8Empty, 'AGENTS.md')), 'T2-SHL-08: 预存空未跟踪 AGENTS.md 不得被删除');
      assert.equal(fs.readFileSync(path.join(s8Empty, 'AGENTS.md'), 'utf8'), '');

      const s8Partial = path.join(tmp, 'T2-SHL-08-partial');
      createGitRepoFixture(s8Partial, { files: { 'app.js': '1\n' } });
      await bootstrapRepoAsync(s8Partial, ['cursor', 'codex']);
      const partialRaw = fs
        .readFileSync(path.join(s8Partial, 'AGENTS.md'), 'utf8')
        .replace(/<!-- qa-coach:start -->[\s\S]*?<!-- qa-coach:end -->\s*/m, '');
      fs.writeFileSync(path.join(s8Partial, 'AGENTS.md'), partialRaw, 'utf8');
      const m8Partial = parseJsonStrict(
        await runContinue(
          path.join(s8Partial, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s8Partial, '--set', 'stealth', '--json'],
          tmp
        ),
        'T2-SHL-08-partial'
      );
      assert.equal(m8Partial.ok, true);
      assert.equal(m8Partial.kitStatusClean, true);

      const s8PartialNoFile = path.join(tmp, 'T2-SHL-08-partial-nofile');
      createGitRepoFixture(s8PartialNoFile, { files: { 'app.js': '1\n' } });
      await bootstrapRepoAsync(s8PartialNoFile, ['cursor', 'codex']);
      fs.rmSync(path.join(s8PartialNoFile, '.dev-coach', 'AGENTS.dev-coach.md'), { force: true });
      const partialRaw2 = fs
        .readFileSync(path.join(s8PartialNoFile, 'AGENTS.md'), 'utf8')
        .replace(/<!-- qa-coach:start -->[\s\S]*?<!-- qa-coach:end -->\s*/m, '');
      fs.writeFileSync(path.join(s8PartialNoFile, 'AGENTS.md'), partialRaw2, 'utf8');
      const m8PartialNoFile = parseJsonStrict(
        await runContinue(
          path.join(s8PartialNoFile, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s8PartialNoFile, '--set', 'stealth', '--json'],
          tmp
        ),
        'T2-SHL-08-partial-nofile'
      );
      assert.equal(m8PartialNoFile.ok, true);
      assert.equal(m8PartialNoFile.kitStatusClean, true);

      // Dirty worktree AGENTS.md must report kitStatusClean: false & clean: false
      fs.writeFileSync(path.join(s8Crlf, 'AGENTS.md'), '# Dirty Modification\n', 'utf8');
      const m8Dirty = parseJsonStrict(
        await runContinue(
          path.join(s8Crlf, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', s8Crlf, '--set', 'stealth', '--json'],
          tmp
        ),
        'T2-SHL-08-dirty'
      );
      assert.equal(m8Dirty.kitStatusClean, false, 'T2-SHL-08: 工作区存在 M AGENTS.md 时 kitStatusClean 必须为 false');
      const cc8Dirty = parseJsonStrict(
        await runContinue(continueScript, ['clean-check', '--target', s8Crlf, '--json'], tmp, { expectFailure: true }),
        'T2-SHL-08-dirty-cc'
      );
      assert.equal(cc8Dirty.clean, false);

      // T2-SHL-09: clean-check catches git mv AGENTS.md foo.txt (R source path)
      const s9Rename = path.join(tmp, 'T2-SHL-09-rename');
      createGitRepoFixture(s9Rename, {
        files: { 'AGENTS.md': '# Team\n<!-- dev-coach:start -->\nx\n<!-- dev-coach:end -->\n' },
      });
      await runGitAsync(s9Rename, ['mv', 'AGENTS.md', 'foo.txt']);
      const cc9 = parseJsonStrict(
        await runContinue(continueScript, ['clean-check', '--target', s9Rename, '--json'], tmp, { expectFailure: true }),
        'T2-SHL-09'
      );
      assert.equal(cc9.clean, false, 'T2-SHL-09: clean-check 必须拦截 git mv AGENTS.md foo.txt');
      assert.ok(JSON.stringify(cc9.findings).includes('AGENTS.md'));
    });
  });

  it('T1-F6-05 (workflow): continue.mjs clean-check and shell-off cover .dev-coach/, coach-manager, and dc-init files', async () => {
    await withTempDir('dck-wf-f6-05-', async (tmp) => {
      const continueScript = getContinueScript();
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'src/app.js': 'console.log(1);\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);
      await runToolAsync(proj, 'continue.mjs', ['mode', '--target', proj, '--set', 'stealth', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['init-config', '--mode', 'stealth', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['init-milestone', '--slug', 's1', '--id', 'M1', '--title', 'T', '--tasks-json', '[]', '--json']);

      const ccBefore = await runToolAsync(proj, 'continue.mjs', ['clean-check', '--target', proj, '--json'], {
        expectFailure: true,
      });
      const ccBeforeJson = parseJsonStrict(ccBefore.stdout, 'clean-check before shell-off');
      assert.equal(ccBeforeJson.clean, false);

      const shellRes = await runNodeAsync(continueScript, ['shell-off', '--target', proj, '--json'], {
        cwd: KIT_SOURCE_ROOT,
      });
      const shellJson = parseJsonStrict(shellRes.stdout, 'shell-off');
      assert.equal(shellJson.ok, true);
      assert.equal(shellJson.clean, true);

      for (const gone of [
        '.dev-coach',
        '.cursor/agents/coach-manager.md',
        '.codex/agents/coach-manager.toml',
        '.cursor/commands/dc-init.md',
        '.cursor/skills/dc-init/SKILL.md',
        '.codex/skills/dc-init/SKILL.md',
      ]) {
        assert.equal(fs.existsSync(path.join(proj, gone)), false, `shell-off left behind ${gone}`);
      }
      assert.ok(fs.existsSync(path.join(proj, 'src/app.js')), 'User code must remain intact');
    });
  });

  it('T2-F6-01 (workflow): stealth mode configures .git/info/exclude and keeps git status clean of kit files', async () => {
    await withTempDir('dck-wf-f6-01-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'src/main.js': 'console.log(1);\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      const modeRes = await runToolAsync(proj, 'continue.mjs', ['mode', '--target', proj, '--set', 'stealth', '--json']);
      assert.equal(parseJsonStrict(modeRes.stdout).ok, true);

      const excludeText = fs.readFileSync(path.join(proj, '.git', 'info', 'exclude'), 'utf8');
      assert.ok(excludeText.includes('# dev-coach-stealth:start'));
      assert.ok(excludeText.includes('# dev-coach-stealth:end'));
      assert.ok(fs.existsSync(path.join(proj, '.dev-coach', 'AGENTS.dev-coach.md')));
      assert.equal(fs.existsSync(path.join(proj, 'AGENTS.md')), false);

      const status = (await runGitAsync(proj, ['status', '--porcelain'])).stdout.trim();
      assert.equal(status, '', `Expected clean git status in stealth mode, got:\n${status}`);
    });
  });

  it('T2-F6-04 (workflow): continue.mjs clean-check detects leftover kit files and exits 1', async () => {
    await withTempDir('dck-wf-f6-04-', async (tmp) => {
      const continueScript = getContinueScript();
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'src/index.js': 'export const a = 1;\n' });

      writeTextFile(path.join(proj, '.dev-coach', 'config.json'), '{"version":1}\n');
      writeTextFile(path.join(proj, '.cursor', 'agents', 'coach-manager.md'), '# leftover\n');
      writeTextFile(path.join(proj, '.codex', 'agents', 'coach-manager.toml'), 'developer_instructions = "x"\n');
      writeTextFile(path.join(proj, 'specs', 'active', 'f1', 'milestone.md'), '# m\n');

      const res = await runNodeAsync(continueScript, ['clean-check', '--target', proj, '--json'], {
        cwd: KIT_SOURCE_ROOT,
        expectFailure: true,
      });
      const json = parseJsonStrict(res.stdout, 'clean-check leftover detection');
      assert.equal(json.clean, false);
      assert.ok(Array.isArray(json.findings) && json.findings.length >= 4);
      const findingStrings = json.findings.map((f) =>
        normalizeSlash(typeof f === 'string' ? f : (f && (f.path || f.file)) || JSON.stringify(f))
      );
      for (const expectedRef of ['coach-manager.md', 'coach-manager.toml', 'milestone.md']) {
        assert.ok(
          findingStrings.some((s) => s.includes(expectedRef)),
          `Expected clean-check findings to reference ${expectedRef}, got: ${JSON.stringify(findingStrings)}`
        );
      }
    });
  });

  it('T2-F6-05 (workflow): continue.mjs shell-off --archive-dir cleanly removes kit and archives specs/.dev-coach', async () => {
    await withTempDir('dck-wf-f6-05-', async (tmp) => {
      const continueScript = getContinueScript();
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'src/main.js': 'export const ok = true;\n' });
      const archiveDir = path.join(tmp, 'external-archive');

      await bootstrapRepoAsync(proj, ['cursor', 'codex']);
      await runToolAsync(proj, 'continue.mjs', ['mode', '--target', proj, '--set', 'stealth', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['init-config', '--mode', 'stealth', '--json']);
      writeSpecStages(proj, 'archived-work', { briefApproved: true, category: 'non-ui', prototypeApproved: true });

      const shellRes = await runNodeAsync(
        continueScript,
        ['shell-off', '--target', proj, '--archive-dir', archiveDir, '--json'],
        { cwd: KIT_SOURCE_ROOT }
      );
      const json = parseJsonStrict(shellRes.stdout, 'shell-off --archive-dir');
      assert.equal(json.ok, true);
      assert.equal(json.clean, true);
      assert.ok(fs.existsSync(archiveDir), 'Archive dir must exist');
      assert.ok(fs.existsSync(path.join(proj, 'src', 'main.js')), 'User source must survive');

      const verifyClean = await runNodeAsync(continueScript, ['clean-check', '--target', proj, '--json'], {
        cwd: KIT_SOURCE_ROOT,
      });
      assert.equal(parseJsonStrict(verifyClean.stdout).clean, true);
    });
  });

  it('v2-clean-check: strictly read-only and detects v2 runtime paths, .cursor/hooks.json & CLAUDE.md markers', async () => {
    await withTempDir('dck-cont-v2-cc-', async (tmp) => {
      const continueScript = getContinueScript();
      const proj = await createGitRepoAsync(
        path.join(tmp, 'proj-v2-cc'),
        {
          'src/index.js': 'export const ok = true;\n',
          'CLAUDE.md': '# Team Rule\n<!-- dev-coach:start -->\nkit\n<!-- dev-coach:end -->\n',
        },
        {
          excludeLines: [
            '# dev-coach-stealth:start',
            '.dev-coach/',
            '# dev-coach-stealth:end',
            '.dev-coach/steward-inbox.json',
            '.dev-coach/steward-inbox.md',
            '.dev-coach/steward-state.json',
            '.dev-coach/handoffs/',
            '.dev-coach/db-snapshots/',
            '.dev-coach/version-lock-summary.json',
          ],
          untrackedFiles: {
            '.dev-coach/steward-inbox.json': '{"schemaVersion":2,"pending":[]}\n',
            '.dev-coach/steward-inbox.md': '# Steward Inbox\n',
            '.dev-coach/steward-state.json': '{"schemaVersion":2}\n',
            '.dev-coach/handoffs/m1-2026.md': '# Handoff\n',
            '.dev-coach/db-snapshots/app.sqlite.bak': 'SQLite format 3\0',
            '.dev-coach/version-lock-summary.json': '{"schemaVersion":1}\n',
            '.cursor/hooks.json': JSON.stringify(
              {
                version: 1,
                hooks: {
                  beforeShellExecution: [{ command: 'node .dev-coach/scripts/steward.mjs emit --agent cursor' }],
                },
              },
              null,
              2
            ),
          },
        }
      );

      const snapshotHashes = snapshotTree(proj, new Set(['.git']));
      const mtimeBefore = new Map();
      for (const rel of snapshotHashes.keys()) {
        mtimeBefore.set(rel, fs.statSync(path.join(proj, rel)).mtimeMs);
      }

      const ccRes = await runNodeAsync(continueScript, ['clean-check', '--target', proj, '--json'], {
        cwd: KIT_SOURCE_ROOT,
        expectFailure: true,
      });
      assert.equal(ccRes.status, 1);
      const cc = parseJsonStrict(ccRes.stdout, 'v2 clean-check');
      assert.equal(cc.ok, false);
      assert.equal(cc.clean, false);

      const findingsStr = JSON.stringify(cc.findings);
      for (const expected of [
        '.dev-coach/steward-inbox.json',
        '.dev-coach/steward-inbox.md',
        '.dev-coach/steward-state.json',
        '.dev-coach/handoffs/',
        '.dev-coach/db-snapshots/',
        '.dev-coach/version-lock-summary.json',
        '.cursor/hooks.json',
        'CLAUDE.md',
      ]) {
        assert.ok(findingsStr.includes(expected), `clean-check findings must include ${expected}, got: ${findingsStr}`);
      }

      // Strictly read-only: hashes & mtimes unchanged
      assertSnapshotsEqual(snapshotHashes, snapshotTree(proj, new Set(['.git'])), 'v2 clean-check read-only');
      for (const [rel, prevMtime] of mtimeBefore.entries()) {
        assert.equal(fs.statSync(path.join(proj, rel)).mtimeMs, prevMtime, `clean-check modified mtime of ${rel}`);
      }
    });
  });

  it('v2-shell-off: cleans v2 artifacts, restores/strips CLAUDE.md, strips .cursor/hooks.json & unregisters Hub registry', async () => {
    await withTempDir('dck-cont-v2-so-', async (tmp) => {
      const continueScript = getContinueScript();
      const bootstrapScript = path.join(KIT_SOURCE_ROOT, 'scripts', 'bootstrap.mjs');
      const hubDir = path.join(tmp, 'isolated-hub');
      const hubEnv = { DEV_COACH_HUB_DIR: hubDir };

      // Case A: pre-existing tracked CLAUDE.md + bootstrap cursor,codex,claudecode -> Hub registered -> shell-off restores & unregisters
      const projA = await createGitRepoAsync(path.join(tmp, 'proj-v2-a'), {
        'CLAUDE.md': '# Team Claude Rules\nDo not delete.\n',
        'src/app.js': 'export const a = 1;\n',
      });
      const origClaudeHash = sha256File(path.join(projA, 'CLAUDE.md'));

      await runNodeAsync(
        bootstrapScript,
        ['--target', projA, '--agents', 'cursor,codex,claudecode'],
        { cwd: KIT_SOURCE_ROOT, env: hubEnv }
      );
      assert.ok(fs.existsSync(path.join(projA, '.dev-coach/backups/CLAUDE.md.orig')));
      assert.ok(fs.readFileSync(path.join(projA, 'CLAUDE.md'), 'utf8').includes('<!-- dev-coach:start -->'));
      assert.ok(fs.existsSync(path.join(projA, '.cursor/hooks.json')));

      const regBefore = JSON.parse(fs.readFileSync(path.join(hubDir, 'registry.json'), 'utf8'));
      assert.equal(regBefore.projects.length, 1, 'bootstrap should register project in isolated Hub registry.json');

      // Write v2 runtime artifacts before shell-off
      writeTreeFiles(projA, {
        '.dev-coach/steward-inbox.json': '{"schemaVersion":2,"pending":[]}\n',
        '.dev-coach/steward-inbox.md': '# Inbox\n',
        '.dev-coach/steward-state.json': '{"schemaVersion":2}\n',
        '.dev-coach/handoffs/m1-handoff.md': '# Handoff\n',
        '.dev-coach/db-snapshots/app.sqlite.bak': 'SQLite format 3\0',
        '.dev-coach/version-lock-summary.json': '{"schemaVersion":1}\n',
      });

      const soResA = await runNodeAsync(continueScript, ['shell-off', '--target', projA, '--json'], {
        cwd: KIT_SOURCE_ROOT,
        env: hubEnv,
      });
      const soA = parseJsonStrict(soResA.stdout, 'v2 shell-off A');
      assert.equal(soA.ok, true);
      assert.equal(soA.clean, true);
      assert.equal(soA.hubUnregistered, true);

      assert.equal(sha256File(path.join(projA, 'CLAUDE.md')), origClaudeHash, 'CLAUDE.md backup must be restored byte-for-byte');
      assert.equal(fs.existsSync(path.join(projA, '.cursor/hooks.json')), false, 'kit-created .cursor/hooks.json must be removed');
      assert.equal(fs.existsSync(path.join(projA, '.dev-coach')), false, '.dev-coach/ and all v2 artifacts must be removed');

      const regAfter = JSON.parse(fs.readFileSync(path.join(hubDir, 'registry.json'), 'utf8'));
      assert.equal(regAfter.projects.length, 0, 'shell-off must unregister project from Hub registry.json');

      const ccAfterA = parseJsonStrict(
        (await runNodeAsync(continueScript, ['clean-check', '--target', projA, '--json'], { cwd: KIT_SOURCE_ROOT, env: hubEnv })).stdout,
        'v2 clean-check A'
      );
      assert.equal(ccAfterA.clean, true);

      // Case B: untracked CLAUDE.md with kit markers (no backup) + mixed user/kit .cursor/hooks.json -> strips markers & kit hooks only
      const projB = await createGitRepoAsync(
        path.join(tmp, 'proj-v2-b'),
        { 'src/app.js': 'export const b = 2;\n' },
        {
          untrackedFiles: {
            'CLAUDE.md': '# Local Notes\nKeep me.\n\n<!-- dev-coach:start -->\nkit rule\n<!-- dev-coach:end -->\n',
            '.cursor/hooks.json': JSON.stringify(
              {
                version: 1,
                hooks: {
                  stop: [
                    { command: 'echo user-stop-hook' },
                    { command: 'node .dev-coach/scripts/steward.mjs hook --agent cursor' },
                  ],
                },
              },
              null,
              2
            ),
          },
        }
      );

      const soResB = await runNodeAsync(continueScript, ['shell-off', '--target', projB, '--json'], {
        cwd: KIT_SOURCE_ROOT,
        env: hubEnv,
      });
      const soB = parseJsonStrict(soResB.stdout, 'v2 shell-off B');
      assert.equal(soB.ok, true);
      assert.equal(soB.clean, true);

      const claudeAfterB = fs.readFileSync(path.join(projB, 'CLAUDE.md'), 'utf8');
      assert.ok(claudeAfterB.includes('# Local Notes') && claudeAfterB.includes('Keep me.'));
      assert.ok(!claudeAfterB.includes('<!-- dev-coach:start -->') && !claudeAfterB.includes('<!-- dev-coach:end -->'));

      const hooksAfterB = JSON.parse(fs.readFileSync(path.join(projB, '.cursor/hooks.json'), 'utf8'));
      assert.equal(hooksAfterB.hooks.stop.length, 1);
      assert.equal(hooksAfterB.hooks.stop[0].command, 'echo user-stop-hook');

      const ccAfterB = parseJsonStrict(
        (await runNodeAsync(continueScript, ['clean-check', '--target', projB, '--json'], { cwd: KIT_SOURCE_ROOT, env: hubEnv })).stdout,
        'v2 clean-check B'
      );
      assert.equal(ccAfterB.clean, true);
    });
  });

  it('G2-REG: continue.mjs env-wizard prints Day-0 labels without undefined and --check-3p returns scrubbed 3P checklist in JSON & human', async () => {
    await withTempDir('dck-env-wizard-3p-', async (tmp) => {
      const continueScript = getContinueScript();
      const proj = path.join(tmp, 'env3p-app');
      const akRaw = `LTAI5t${'K'.repeat(16)}`;
      const stripeRaw = `sk_test_${'M'.repeat(24)}`;
      writeTreeFiles(proj, {
        'package.json': JSON.stringify({ name: 'env3p-app', version: '1.0.0', dependencies: { stripe: '^14.0.0' } }),
        '.env': `NEXT_PUBLIC_OSS_ACCESS_KEY_SECRET=${akRaw}\nSTRIPE_SECRET_KEY=${stripeRaw}\n`,
        'src/api/webhooks/stripe.js': [
          'export async function handleWebhook(req, res) {',
          '  const payload = JSON.parse(req.body);',
          '  return res.json({ ok: Boolean(payload) });',
          '}',
        ].join('\n'),
      });

      const humanOut = await runContinue(
        continueScript,
        ['env-wizard', '--target', proj, '--check-3p', '--skip-net'],
        KIT_SOURCE_ROOT
      );
      assert.equal(humanOut.includes('undefined'), false, 'env-wizard human output must not print undefined');
      assert.equal(humanOut.includes(akRaw), false, 'raw AK must be scrubbed in env-wizard human output');
      assert.equal(humanOut.includes(stripeRaw), false, 'raw Stripe secret must be scrubbed in env-wizard human output');
      assert.ok(humanOut.includes('Day-0'));
      assert.ok(humanOut.includes('Node.js'));
      assert.ok(humanOut.includes('3P-STORAGE-FRONTEND-AKSK'));
      assert.ok(humanOut.includes('3P-WEBHOOK-SIG'));

      const jsonOut = await runContinue(
        continueScript,
        ['env-wizard', '--target', proj, '--check-3p', '--skip-net', '--json'],
        KIT_SOURCE_ROOT
      );
      assert.equal(jsonOut.includes(akRaw), false);
      assert.equal(jsonOut.includes(stripeRaw), false);
      const parsed = parseJsonStrict(jsonOut, 'continue env-wizard --check-3p --json');
      assert.equal(parsed.ok, true);
      assert.ok(parsed.day0 && Array.isArray(parsed.day0.day0Diagnostics) && parsed.day0.day0Diagnostics.length >= 6);
      assert.ok(parsed.thirdParty && parsed.thirdParty.hasThirdPartyIntegrations === true);
      const findingIds = parsed.thirdParty.findings.map((f) => f.id);
      assert.ok(findingIds.includes('3P-STORAGE-FRONTEND-AKSK'));
      assert.ok(findingIds.includes('3P-WEBHOOK-SIG'));
      assert.ok(findingIds.includes('3P-WEBHOOK-IDEMPOTENCY'));
      assert.ok(jsonOut.includes('<REDACTED>'));
    });
  });
});
