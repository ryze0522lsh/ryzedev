import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  KIT_SOURCE_ROOT,
  assertStealthKitCleanInGitStatus,
  bootstrapRepoAsync,
  cleanupTrackedCacheKeys,
  createBareRemoteFixture,
  createGitRepoFixture,
  normLf,
  parseJsonStrict,
  runGitAsync,
  runNodeAsync,
  runToolAsync,
  sha256File,
  trackContinueCacheKey,
  withTempDir,
  writeTreeFiles,
} from './helpers/e2e-helpers.mjs';

function getContinueKitPaths(repoRoot = KIT_SOURCE_ROOT) {
  return {
    continueScript: path.join(repoRoot, 'kit', 'tools', 'continue.mjs'),
    bootstrapScript: path.join(repoRoot, 'scripts', 'bootstrap.mjs'),
  };
}

async function runContinue(scriptPath, args, cwd, options = {}) {
  const res = await runNodeAsync(scriptPath, args, { cwd, ...options });
  if (options.expectFailure) {
    return res.stdout.trim() ? res.stdout : res.combined;
  }
  return res.stdout;
}

describe('Continue: Cross-Feature Scenarios & Adversarial Hardening Suite', { concurrency: 3 }, () => {
  // ============================================================================
  // Tier 3: Cross-Feature Combinations (T3-01..03, T3-05..07; T3-04 in board-server.test.mjs)
  // ============================================================================
  it('T3-01: analyze -> takeover -> spec-check -> checkpoint save & restore stealth preservation', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t301-', async (tmp) => {
        const { continueScript } = getContinueKitPaths();
        const r = path.join(tmp, 'T3-01');
        createGitRepoFixture(r, {
          files: { 'package.json': JSON.stringify({ name: 't301', scripts: { test: 'node -e "process.exit(0)"' } }) },
        });
        const an = parseJsonStrict(
          await runContinue(continueScript, ['analyze', '--source', r, '--direction', '增加缓存', '--json'], tmp),
          'T3-01-an'
        );
        trackContinueCacheKey(an, cacheKeys);
        assert.ok(an.cacheKey);
        await runContinue(continueScript, ['takeover', '--source', r, '--direction', '增加缓存', '--json'], tmp);
        await runToolAsync(r, 'spec-check.mjs', []);
        fs.mkdirSync(path.join(r, 'src'), { recursive: true });
        fs.writeFileSync(path.join(r, 'src/feat.js'), 'export const v = 1;\n', 'utf8');
        await runToolAsync(r, 'checkpoint.mjs', ['save', 'v1']);
        fs.writeFileSync(path.join(r, 'src/feat.js'), 'export const v = 2;\n', 'utf8');
        await runToolAsync(r, 'checkpoint.mjs', ['restore', 'devcoach-cp-001']);
        assert.equal(normLf(fs.readFileSync(path.join(r, 'src/feat.js'), 'utf8')), 'export const v = 1;\n');
        for (const dirName of ['.dev-coach', '.cursor', '.codex', 'specs', 'qa']) {
          assert.ok(fs.existsSync(path.join(r, dirName)), `T3-01: checkpoint restore 不得删除隐身目录 ${dirName}`);
        }
        assertStealthKitCleanInGitStatus(r);
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T3-02: takeover -> doctor -> mode managed -> doctor -> mode stealth -> doctor -> clean-check -> shell-off -> clean-check', async () => {
    await withTempDir('dck-cont-t302-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();
      const r = path.join(tmp, 'T3-02');
      createGitRepoFixture(r, {
        files: {
          'AGENTS.md': '# Team\nRule.\n',
          '.gitignore': 'dist/\n',
          'app.js': 'console.log(1);\n',
        },
      });
      const hA = sha256File(path.join(r, 'AGENTS.md'));
      const hG = sha256File(path.join(r, '.gitignore'));
      await runContinue(continueScript, ['takeover', '--source', r, '--json'], tmp);
      await runToolAsync(r, 'doctor.mjs', []);
      await runContinue(continueScript, ['mode', '--target', r, '--set', 'managed', '--json'], tmp);
      await runToolAsync(r, 'doctor.mjs', []);
      await runContinue(continueScript, ['mode', '--target', r, '--set', 'stealth', '--json'], tmp);
      await runToolAsync(r, 'doctor.mjs', []);
      assert.equal(sha256File(path.join(r, 'AGENTS.md')), hA);
      assert.equal(sha256File(path.join(r, '.gitignore')), hG);
      await runContinue(continueScript, ['clean-check', '--target', r], tmp, { expectFailure: true });
      await runContinue(continueScript, ['shell-off', '--target', r, '--json'], tmp);
      await runContinue(continueScript, ['clean-check', '--target', r, '--json'], tmp);
      assert.equal(sha256File(path.join(r, 'AGENTS.md')), hA);
      assert.equal(sha256File(path.join(r, '.gitignore')), hG);
    });
  });

  it('T3-03: stealth + qa-kit qa-check.mjs coexistence + shell-off', async () => {
    await withTempDir('dck-cont-t303-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();
      const r = path.join(tmp, 'T3-03');
      createGitRepoFixture(r, { files: { 'index.js': 'console.log(1);\n' } });
      await runContinue(continueScript, ['takeover', '--source', r, '--json'], tmp);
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
        (await runToolAsync(r, 'qa-check.mjs', ['--require-pass', '--json'])).stdout,
        'T3-03-qa'
      );
      assert.equal(qaRes.ok, true);
      assert.equal(qaRes.report.conclusion, '建议交付');
      assertStealthKitCleanInGitStatus(r);
      await runContinue(continueScript, ['shell-off', '--target', r, '--json'], tmp);
      await runContinue(continueScript, ['clean-check', '--target', r, '--json'], tmp);
    });
  });

  it('T3-05: pre-existing tracked .cursor/ and specs/ across full lifecycle', async () => {
    await withTempDir('dck-cont-t305-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();
      const r = path.join(tmp, 'T3-05');
      createGitRepoFixture(r, {
        files: {
          '.cursor/rules/team.mdc': '---\nalwaysApply: true\n---\n# Team Cursor Rule\n',
          'specs/legacy-api.md': '# Legacy API\n',
          'app.js': '1\n',
        },
      });
      const hCur = sha256File(path.join(r, '.cursor/rules/team.mdc'));
      const hSpec = sha256File(path.join(r, 'specs/legacy-api.md'));
      await runContinue(continueScript, ['takeover', '--source', r, '--json'], tmp);
      await runContinue(continueScript, ['mode', '--target', r, '--set', 'managed', '--json'], tmp);
      await runContinue(continueScript, ['mode', '--target', r, '--set', 'stealth', '--json'], tmp);
      await runContinue(continueScript, ['shell-off', '--target', r, '--json'], tmp);
      assert.equal(sha256File(path.join(r, '.cursor/rules/team.mdc')), hCur);
      assert.equal(sha256File(path.join(r, 'specs/legacy-api.md')), hSpec);
      await runContinue(continueScript, ['clean-check', '--target', r, '--json'], tmp);
    });
  });

  it('T3-06: single-adapter takeover (--agents cursor / --agents codex) full lifecycle', async () => {
    await withTempDir('dck-cont-t306-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();
      for (const adapter of ['cursor', 'codex']) {
        const r = path.join(tmp, `T3-06-${adapter}`);
        createGitRepoFixture(r, { files: { 'app.js': '1\n' } });
        await runContinue(continueScript, ['takeover', '--source', r, '--agents', adapter, '--json'], tmp);
        assert.equal(fs.existsSync(path.join(r, '.cursor')), adapter === 'cursor');
        assert.equal(fs.existsSync(path.join(r, '.codex')), adapter === 'codex');
        await runToolAsync(r, 'doctor.mjs', []);
        await runContinue(continueScript, ['mode', '--target', r, '--set', 'managed', '--json'], tmp);
        await runToolAsync(r, 'doctor.mjs', []);
        await runContinue(continueScript, ['shell-off', '--target', r, '--json'], tmp);
        await runContinue(continueScript, ['clean-check', '--target', r, '--json'], tmp);
      }
    });
  });

  it('T3-07: analyze --direction cached -> takeover (without repeating --direction) -> spec-check gate', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t307-', async (tmp) => {
        const { continueScript } = getContinueKitPaths();
        const r = path.join(tmp, 'T3-07');
        createGitRepoFixture(r, { files: { 'app.js': 'console.log(1);\n' } });
        const an7 = parseJsonStrict(
          await runContinue(continueScript, ['analyze', '--source', r, '--direction', '增加分页查询', '--json'], tmp),
          'T3-07-an'
        );
        trackContinueCacheKey(an7, cacheKeys);
        await runContinue(continueScript, ['takeover', '--source', r, '--json'], tmp);
        const sc1 = parseJsonStrict((await runToolAsync(r, 'spec-check.mjs', ['--json'])).stdout, 'T3-07-sc1');
        assert.equal(sc1.ok, true);
        await runToolAsync(r, 'spec-check.mjs', ['--require-approved'], { expectFailure: true });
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
          await runToolAsync(r, 'spec-check.mjs', [slug, '--stage', stageName]);
        }
        await runToolAsync(r, 'spec-check.mjs', ['--require-approved']);
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  // ============================================================================
  // Tier 4: Real-World Application Scenarios (T4-S1..S5)
  // ============================================================================
  it('T4-S1: Node.js CLI/HTTP service from local bare Git remote (order-api.git)', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t4s1-', async (tmp) => {
        const { continueScript } = getContinueKitPaths();
        const remoteBox = path.join(tmp, 'S1-remotes');
        const { bareUrl, headSha: sha0 } = await createBareRemoteFixture(remoteBox, 'order-api', {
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
        const neutralCwd = path.join(tmp, 'S1-cwd');
        const ws = path.join(tmp, 'S1-ws');
        fs.mkdirSync(neutralCwd, { recursive: true });
        fs.mkdirSync(ws, { recursive: true });

        // 1. analyze
        const an = parseJsonStrict(
          await runContinue(
            continueScript,
            ['analyze', '--source', bareUrl, '--direction', '修复订单测试并补健康检查', '--json'],
            neutralCwd
          ),
          'T4-S1-analyze'
        );
        trackContinueCacheKey(an, cacheKeys);
        assert.equal(an.ok, true);
        assert.equal(an.repoName, 'order-api');
        assert.deepEqual(fs.readdirSync(neutralCwd), []);

        // 2. takeover
        const tk = parseJsonStrict(
          await runContinue(continueScript, ['takeover', '--source', bareUrl, '--base-dir', ws, '--json'], neutralCwd),
          'T4-S1-takeover'
        );
        const repoDir = path.join(ws, 'order-api');
        assert.equal(path.resolve(tk.targetDir), path.resolve(repoDir));
        assert.equal((await runGitAsync(repoDir, ['rev-parse', 'devcoach-orig-snapshot'])).stdout.trim(), sha0);
        assert.equal((await runGitAsync(repoDir, ['rev-parse', 'main'])).stdout.trim(), sha0);
        assert.ok((await runGitAsync(repoDir, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim().startsWith('devcoach/continue-'));
        assertStealthKitCleanInGitStatus(repoDir);
        assert.equal(
          normLf(fs.readFileSync(path.join(repoDir, 'AGENTS.md'), 'utf8')),
          '# Order API Rules\nKeep existing team workflow.\n'
        );
        assert.equal(normLf(fs.readFileSync(path.join(repoDir, '.gitignore'), 'utf8')), 'node_modules/\n');
        const report = fs.readFileSync(path.join(repoDir, '.dev-coach/reports/takeover-report.md'), 'utf8');
        assert.ok(report.includes('.env') && report.includes('原项目') && report.includes('后续'));

        // 3. spec-check + sequential confirm
        const sc = parseJsonStrict((await runToolAsync(repoDir, 'spec-check.mjs', ['--json'])).stdout, 'T4-S1-spec');
        assert.equal(sc.ok, true);
        for (const [stageName, filename] of [
          ['brief', 'brief.md'],
          ['prototype', 'prototype.md'],
          ['architecture', 'architecture.md'],
          ['milestone', 'milestone.md'],
        ]) {
          const fp = path.join(repoDir, 'specs/active', sc.features[0].slug, filename);
          fs.writeFileSync(
            fp,
            fs.readFileSync(fp, 'utf8').replace(/(?:状态\s*[:：]\s*\S+|status\s*:\s*\S+)/im, '状态: 已确认'),
            'utf8'
          );
          await runToolAsync(repoDir, 'spec-check.mjs', [sc.features[0].slug, '--stage', stageName]);
        }
        await runToolAsync(repoDir, 'spec-check.mjs', ['--require-approved']);

        // 4. fix test + checkpoint save
        fs.writeFileSync(
          path.join(repoDir, 'test/server.test.js'),
          'import assert from "node:assert/strict";\nimport { createOrder } from "../src/server.js";\nassert.equal(createOrder(1).ok, true);\n',
          'utf8'
        );
        await runNodeAsync(path.join(repoDir, 'test/server.test.js'), [], { cwd: repoDir });
        await runToolAsync(repoDir, 'checkpoint.mjs', ['save', 'fix order test']);

        // 5. clean-check (fail) -> shell-off -> clean-check (pass)
        await runContinue(continueScript, ['clean-check', '--target', repoDir], tmp, { expectFailure: true });
        await runContinue(continueScript, ['shell-off', '--target', repoDir, '--json'], tmp);
        await runContinue(continueScript, ['clean-check', '--target', repoDir, '--json'], tmp);
        assert.equal((await runGitAsync(repoDir, ['rev-parse', 'main'])).stdout.trim(), sha0);
        assert.ok(fs.readFileSync(path.join(repoDir, 'test/server.test.js'), 'utf8').includes('createOrder(1).ok'));
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T4-S2: Legacy Python/static multi-file project (no .git, no package.json)', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t4s2-', async (tmp) => {
        const { continueScript } = getContinueKitPaths();
        const legacyDir = path.join(tmp, 'legacy-portal');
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

        const an = parseJsonStrict(
          await runContinue(continueScript, ['analyze', '--source', legacyDir, '--json'], tmp),
          'T4-S2-analyze'
        );
        trackContinueCacheKey(an, cacheKeys);
        assert.equal(an.isGit, false);
        assert.ok(!fs.existsSync(path.join(legacyDir, '.git')));

        const tk = parseJsonStrict(
          await runContinue(continueScript, ['takeover', '--source', legacyDir, '--json'], tmp),
          'T4-S2-takeover'
        );
        assert.equal(tk.ok, true);
        assert.ok(fs.existsSync(path.join(legacyDir, '.git')));
        assert.ok((await runGitAsync(legacyDir, ['rev-parse', '--verify', 'refs/tags/devcoach-orig-snapshot'])).stdout.trim());
        assert.equal(sha256File(path.join(legacyDir, 'app.py')), hPy);
        assert.equal(sha256File(path.join(legacyDir, 'static/index.html')), hHtml);
        assertStealthKitCleanInGitStatus(legacyDir);

        await runContinue(continueScript, ['mode', '--target', legacyDir, '--set', 'managed', '--json'], tmp);
        await runToolAsync(legacyDir, 'doctor.mjs', []);
        await runContinue(continueScript, ['mode', '--target', legacyDir, '--set', 'stealth', '--json'], tmp);
        await runToolAsync(legacyDir, 'doctor.mjs', []);

        await runContinue(continueScript, ['shell-off', '--target', legacyDir, '--json'], tmp);
        await runContinue(continueScript, ['clean-check', '--target', legacyDir, '--json'], tmp);
        assert.equal(sha256File(path.join(legacyDir, 'app.py')), hPy);
        assert.equal(sha256File(path.join(legacyDir, 'static/index.html')), hHtml);
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T4-S3: Pre-dirty Git repo + Chinese filenames + missing global Git identity', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t4s3-', async (tmp) => {
        const { continueScript } = getContinueKitPaths();
        const cfgPath = path.join(tmp, '.empty-gitconfig');
        fs.writeFileSync(cfgPath, '', 'utf8');
        const emptyGitEnv = { GIT_CONFIG_GLOBAL: cfgPath, GIT_CONFIG_SYSTEM: cfgPath };

        const cnRepo = path.join(tmp, '中文老项目');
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
          await runContinue(continueScript, ['analyze', '--source', cnRepo, '--json'], tmp, { env: emptyGitEnv }),
          'T4-S3-analyze'
        );
        trackContinueCacheKey(an, cacheKeys);
        assert.equal(an.hasDirtyChanges, true);

        const tk = parseJsonStrict(
          await runContinue(continueScript, ['takeover', '--source', cnRepo, '--json'], tmp, { env: emptyGitEnv }),
          'T4-S3-takeover'
        );
        assert.equal(tk.ok, true);
        assert.equal(normLf(fs.readFileSync(path.join(cnRepo, 'src/功能模块.js'), 'utf8')), 'export const step = 2; // wip\n');
        assert.equal(normLf(fs.readFileSync(path.join(cnRepo, '文档/临时笔记.md'), 'utf8')), '# 临时笔记\n尚未提交的思路。\n');
        const rep = fs.readFileSync(path.join(cnRepo, '.dev-coach/reports/takeover-report.md'), 'utf8');
        assert.ok(rep.includes('功能模块.js') || rep.includes('临时笔记.md'));

        await runToolAsync(cnRepo, 'checkpoint.mjs', ['save', '保留未提交功能并建档'], { env: emptyGitEnv });
        const cpList = parseJsonStrict(
          (await runToolAsync(cnRepo, 'checkpoint.mjs', ['list', '--json'], { env: emptyGitEnv })).stdout,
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
        await runToolAsync(cnRepo, 'qa-check.mjs', ['--require-pass']);
        await runContinue(continueScript, ['shell-off', '--target', cnRepo, '--json'], tmp, { env: emptyGitEnv });
        await runContinue(continueScript, ['clean-check', '--target', cnRepo, '--json'], tmp, { env: emptyGitEnv });
        assert.ok(fs.existsSync(path.join(cnRepo, 'src/功能模块.js')));
        assert.ok(fs.existsSync(path.join(cnRepo, '文档/临时笔记.md')));
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T4-S4: 0-commit fresh Git repo with untracked README.md & .gitignore', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t4s4-', async (tmp) => {
        const { continueScript } = getContinueKitPaths();
        const freshRepo = path.join(tmp, 'fresh-git');
        createGitRepoFixture(freshRepo, {
          branch: 'main',
          commits: false,
          files: {
            'README.md': '# Fresh\n',
            '.gitignore': '*.log\n',
          },
        });
        const an = parseJsonStrict(
          await runContinue(continueScript, ['analyze', '--source', freshRepo, '--json'], tmp),
          'T4-S4-analyze'
        );
        trackContinueCacheKey(an, cacheKeys);
        assert.equal(an.isGit, true);
        assert.equal(an.hasCommits, false);

        const tk = parseJsonStrict(
          await runContinue(continueScript, ['takeover', '--source', freshRepo, '--json'], tmp),
          'T4-S4-takeover'
        );
        assert.equal(tk.ok, true);
        assert.ok((await runGitAsync(freshRepo, ['rev-parse', '--verify', 'refs/tags/devcoach-orig-snapshot'])).stdout.trim());
        assert.ok((await runGitAsync(freshRepo, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim().startsWith('devcoach/continue-'));
        assert.equal(normLf(fs.readFileSync(path.join(freshRepo, '.gitignore'), 'utf8')), '*.log\n');
        assertStealthKitCleanInGitStatus(freshRepo);

        await runToolAsync(freshRepo, 'spec-check.mjs', []);
        fs.writeFileSync(path.join(freshRepo, 'index.js'), 'console.log("fresh");\n', 'utf8');
        await runToolAsync(freshRepo, 'checkpoint.mjs', ['save', 'init app']);
        await runContinue(continueScript, ['shell-off', '--target', freshRepo, '--json'], tmp);
        await runContinue(continueScript, ['clean-check', '--target', freshRepo, '--json'], tmp);
        assert.ok(fs.existsSync(path.join(freshRepo, 'README.md')) && fs.existsSync(path.join(freshRepo, 'index.js')));
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T4-S5: Multi-module monorepo with explicit --target, managed mode, qa-check --require-pass & clean delivery', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t4s5-', async (tmp) => {
        const { continueScript } = getContinueKitPaths();
        const remoteBox = path.join(tmp, 'S5-remotes');
        const { bareUrl, headSha: sha0 } = await createBareRemoteFixture(remoteBox, 'shop-monorepo', {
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
        const customTarget = path.join(tmp, 'deliverables', 'shop-custom');
        const an5 = parseJsonStrict(
          await runContinue(continueScript, ['analyze', '--source', bareUrl, '--json'], tmp),
          'T4-S5-analyze'
        );
        trackContinueCacheKey(an5, cacheKeys);
        const tk = parseJsonStrict(
          await runContinue(continueScript, ['takeover', '--source', bareUrl, '--target', customTarget, '--json'], tmp),
          'T4-S5-takeover'
        );
        assert.equal(path.resolve(tk.targetDir), path.resolve(customTarget));
        await runContinue(continueScript, ['mode', '--target', customTarget, '--set', 'managed', '--json'], tmp);
        await runToolAsync(customTarget, 'doctor.mjs', []);

        fs.writeFileSync(
          path.join(customTarget, 'shared/format.mjs'),
          'export const fmt = (v) => String(v).trim();\n',
          'utf8'
        );
        await runGitAsync(customTarget, ['add', 'shared/format.mjs']);
        await runGitAsync(customTarget, ['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'feat: trim fmt']);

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
          (await runToolAsync(customTarget, 'qa-check.mjs', ['--require-pass', '--json'])).stdout,
          'T4-S5-qa'
        );
        assert.equal(qaOut.ok, true);

        await runContinue(continueScript, ['shell-off', '--target', customTarget, '--json'], tmp);
        await runContinue(continueScript, ['clean-check', '--target', customTarget, '--json'], tmp);
        for (const dirName of ['.dev-coach', '.cursor', '.codex', 'specs', 'qa', 'AGENTS.md']) {
          assert.ok(!fs.existsSync(path.join(customTarget, dirName)), `T4-S5: 脱壳后不应残留 ${dirName}`);
        }
        assert.equal((await runGitAsync(customTarget, ['rev-parse', 'main'])).stdout.trim(), sha0);
        assert.ok(fs.readFileSync(path.join(customTarget, 'shared/format.mjs'), 'utf8').includes('trim()'));
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  // ============================================================================
  // Tier 5: Adversarial Coverage Hardening (T5-01..18)
  // ============================================================================
  it('T5-01: managed mode + checkpoint.mjs save -> shell-off -> clean-check (with and without pre-existing AGENTS.md)', async () => {
    await withTempDir('dck-cont-t501-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();

      // T5-01a: without pre-existing AGENTS.md
      const r1 = path.join(tmp, 'T5-01a');
      const { headSha: sha0 } = createGitRepoFixture(r1, {
        branch: 'main',
        files: { 'app.js': 'export const v = 1;\n' },
      });
      const tk1 = parseJsonStrict(
        await runContinue(continueScript, ['takeover', '--source', r1, '--mode', 'managed', '--json'], tmp),
        'T5-01a-tk'
      );
      assert.equal(tk1.ok, true);
      fs.writeFileSync(path.join(r1, 'app.js'), 'export const v = 2;\n', 'utf8');
      await runToolAsync(r1, 'checkpoint.mjs', ['save', 'slice 1']);
      const so1 = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', r1, '--json'], tmp),
        'T5-01a-so'
      );
      assert.equal(so1.ok, true);
      assert.equal(so1.clean, true);
      const cc1 = parseJsonStrict(
        await runContinue(continueScript, ['clean-check', '--target', r1, '--json'], tmp),
        'T5-01a-cc'
      );
      assert.equal(cc1.ok, true);
      assert.equal(cc1.clean, true);
      assert.equal((await runGitAsync(r1, ['status', '--porcelain'])).stdout.trim(), '');
      assert.equal(normLf(fs.readFileSync(path.join(r1, 'app.js'), 'utf8')), 'export const v = 2;\n');
      assert.equal((await runGitAsync(r1, ['rev-parse', 'main'])).stdout.trim(), sha0);
      assert.equal((await runGitAsync(r1, ['rev-parse', 'devcoach-orig-snapshot'])).stdout.trim(), sha0);

      // T5-01b: with pre-existing tracked AGENTS.md
      const r2 = path.join(tmp, 'T5-01b');
      const { headSha: sha0b } = createGitRepoFixture(r2, {
        branch: 'main',
        files: { 'AGENTS.md': '# Team\r\nKeep intact.\r\n', 'app.js': '1\n' },
      });
      const origAgentsHash = sha256File(path.join(r2, 'AGENTS.md'));
      await runContinue(continueScript, ['takeover', '--source', r2, '--mode', 'managed', '--json'], tmp);
      fs.writeFileSync(path.join(r2, 'app.js'), '2\n', 'utf8');
      await runToolAsync(r2, 'checkpoint.mjs', ['save', 'slice 1']);
      const so2 = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', r2, '--json'], tmp),
        'T5-01b-so'
      );
      assert.equal(so2.ok, true);
      assert.equal(so2.clean, true);
      await runContinue(continueScript, ['clean-check', '--target', r2, '--json'], tmp);
      assert.equal(sha256File(path.join(r2, 'AGENTS.md')), origAgentsHash);
      assert.equal((await runGitAsync(r2, ['status', '--porcelain'])).stdout.trim(), '');
      assert.equal(normLf(fs.readFileSync(path.join(r2, 'app.js'), 'utf8')), '2\n');
      assert.equal((await runGitAsync(r2, ['rev-parse', 'main'])).stdout.trim(), sha0b);
      assert.equal((await runGitAsync(r2, ['rev-parse', 'devcoach-orig-snapshot'])).stdout.trim(), sha0b);
    });
  });

  it('T5-02: pre-existing untracked user files inside .cursor/ and specs/ preserved across takeover & shell-off', async () => {
    await withTempDir('dck-cont-t502-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();
      const r = path.join(tmp, 'T5-02');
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
        await runContinue(continueScript, ['takeover', '--source', r, '--json'], tmp),
        'T5-02-tk'
      );
      assert.equal(tk.ok, true);
      const so = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', r, '--json'], tmp),
        'T5-02-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      const cc = parseJsonStrict(
        await runContinue(continueScript, ['clean-check', '--target', r, '--json'], tmp),
        'T5-02-cc'
      );
      assert.equal(cc.ok, true);
      assert.equal(cc.clean, true);
      assert.equal(sha256File(path.join(r, '.cursor/mcp.json')), mcpHash);
      assert.equal(sha256File(path.join(r, 'specs/user-notes.md')), notesHash);
    });
  });

  it('T5-03: percent-encoded file:// URL segment decoded in deriveRepoName', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t503-', async (tmp) => {
        const { continueScript } = getContinueKitPaths();
        const remoteBox = path.join(tmp, 'T5-03-remotes');
        const ws = path.join(tmp, 'T5-03-ws');
        fs.mkdirSync(ws, { recursive: true });
        const { bareUrl } = await createBareRemoteFixture(remoteBox, 'My 中文 Repo', {
          branch: 'main',
          files: { 'index.js': 'console.log("cn");\n' },
        });
        const an = parseJsonStrict(
          await runContinue(continueScript, ['analyze', '--source', bareUrl, '--json'], tmp),
          'T5-03-an'
        );
        trackContinueCacheKey(an, cacheKeys);
        assert.equal(an.ok, true);
        assert.equal(an.repoName, 'My 中文 Repo');
        const tk = parseJsonStrict(
          await runContinue(continueScript, ['takeover', '--source', bareUrl, '--base-dir', ws, '--json'], tmp),
          'T5-03-tk'
        );
        assert.equal(tk.ok, true);
        assert.equal(path.resolve(tk.targetDir), path.resolve(path.join(ws, 'My 中文 Repo')));
        assert.ok(fs.existsSync(path.join(ws, 'My 中文 Repo', 'index.js')));
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T5-04: relative bare repo path ./rel-bare.git works in analyze & takeover', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t504-', async (tmp) => {
        const { continueScript } = getContinueKitPaths();
        const { bareDir } = await createBareRemoteFixture(tmp, 'rel-bare', {
          branch: 'main',
          files: { 'main.js': 'export const ok = true;\n' },
        });
        assert.ok(fs.existsSync(bareDir));
        const wsRel = path.join(tmp, 'T5-04-ws');
        fs.mkdirSync(wsRel, { recursive: true });
        const an = parseJsonStrict(
          await runContinue(continueScript, ['analyze', '--source', './rel-bare.git', '--json'], tmp),
          'T5-04-an'
        );
        trackContinueCacheKey(an, cacheKeys);
        assert.equal(an.ok, true);
        assert.equal(an.repoName, 'rel-bare');
        const tk = parseJsonStrict(
          await runContinue(continueScript, ['takeover', '--source', './rel-bare.git', '--base-dir', './T5-04-ws', '--json'], tmp),
          'T5-04-tk'
        );
        assert.equal(tk.ok, true);
        const cloned = path.join(wsRel, 'rel-bare');
        assert.equal(path.resolve(tk.targetDir), path.resolve(cloned));
        assert.ok((await runGitAsync(cloned, ['rev-parse', '--verify', 'refs/tags/devcoach-orig-snapshot'])).stdout.trim());
        assert.ok((await runGitAsync(cloned, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim().startsWith('devcoach/continue-'));
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T5-05: JS test file path containing spaces executes cleanly in baselineProbe', async () => {
    await withTempDir('dck-cont-t505-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();
      const r = path.join(tmp, 'T5-05');
      createGitRepoFixture(r, {
        branch: 'main',
        files: {
          'package.json': JSON.stringify({ name: 'space-test', type: 'module' }),
          'test/my feature.test.mjs':
            "import assert from 'node:assert/strict';\nimport test from 'node:test';\ntest('space path', () => { assert.equal(1, 1); });\n",
        },
      });
      const tk = parseJsonStrict(
        await runContinue(continueScript, ['takeover', '--source', r, '--json'], tmp),
        'T5-05-tk'
      );
      assert.equal(tk.ok, true);
      assert.equal(tk.baselineProbe.status, 'passed');
      assert.ok(Array.isArray(tk.baselineProbe.executed) && tk.baselineProbe.executed.length === 1);
      assert.equal(tk.baselineProbe.executed[0].ok, true);
    });
  });

  it('T5-06: mode --set stealth self-heals after standalone bootstrap.mjs overwrite', async () => {
    await withTempDir('dck-cont-t506-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();
      const r = path.join(tmp, 'T5-06');
      createGitRepoFixture(r, {
        branch: 'main',
        files: {
          'AGENTS.md': '# Tracked CRLF\r\nDo not modify.\r\n',
          'app.js': 'console.log(1);\n',
        },
      });
      const origAgentsHash = sha256File(path.join(r, 'AGENTS.md'));
      await runContinue(continueScript, ['takeover', '--source', r, '--mode', 'stealth', '--json'], tmp);
      await bootstrapRepoAsync(r, ['cursor', 'codex']);
      const md = parseJsonStrict(
        await runContinue(
          path.join(r, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', r, '--set', 'stealth', '--json'],
          tmp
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
    });
  });

  it('T5-07: colon-namespaced watch script (npm run test:watch) skipped without 15s timeout', async () => {
    await withTempDir('dck-cont-t507-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();
      const r = path.join(tmp, 'T5-07');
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
        await runContinue(continueScript, ['takeover', '--source', r, '--json'], tmp, { timeout: 10000 }),
        'T5-07-tk'
      );
      const elapsed = Date.now() - start;
      assert.equal(tk.ok, true);
      assert.ok(elapsed < 10000, `T5-07: watch 脚本应立即跳过而非超时（实际 ${elapsed}ms）`);
      assert.notEqual(tk.baselineProbe.status, 'failed');
      assert.equal((tk.baselineProbe.executed || []).length, 0);
    });
  });

  it('T5-08: installed .dev-coach/scripts/continue.mjs takeover fails fast without mutating non-Git dir', async () => {
    await withTempDir('dck-cont-t508-', async (tmp) => {
      const host = path.join(tmp, 'T5-08-host');
      const victim = path.join(tmp, 'T5-08-victim');
      fs.mkdirSync(host, { recursive: true });
      fs.mkdirSync(victim, { recursive: true });
      fs.writeFileSync(path.join(victim, 'app.js'), 'console.log(1);\n', 'utf8');
      await bootstrapRepoAsync(host, ['cursor', 'codex']);
      const errOut = await runContinue(
        path.join(host, '.dev-coach', 'scripts', 'continue.mjs'),
        ['takeover', '--source', victim, '--json'],
        tmp,
        { expectFailure: true }
      );
      const errJson = parseJsonStrict(errOut, 'T5-08');
      assert.equal(errJson.ok, false);
      assert.ok(errJson.error.includes('bootstrap.mjs'));
      assert.ok(!fs.existsSync(path.join(victim, '.git')), 'T5-08: fail-fast 失败后不得创建 .git');
      assert.ok(!fs.existsSync(path.join(victim, '.dev-coach')), 'T5-08: fail-fast 失败后不得创建 .dev-coach');
    });
  });

  it('T5-09: Git worktree (.git file) across analyze -> takeover -> shell-off -> clean-check', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t509-', async (tmp) => {
        const { continueScript } = getContinueKitPaths();
        const wtMain = path.join(tmp, 'T5-09-main');
        const wtFeat = path.join(tmp, 'T5-09-worktree');
        createGitRepoFixture(wtMain, {
          branch: 'main',
          files: { 'index.js': 'console.log("wt");\n' },
        });
        await runGitAsync(wtMain, ['worktree', 'add', '-b', 'feat/wt', wtFeat]);
        assert.ok(fs.statSync(path.join(wtFeat, '.git')).isFile(), 'T5-09: worktree .git 应为文件');
        const an = parseJsonStrict(
          await runContinue(continueScript, ['analyze', '--source', wtFeat, '--json'], tmp),
          'T5-09-an'
        );
        trackContinueCacheKey(an, cacheKeys);
        assert.equal(an.ok, true);
        assert.equal(an.isGit, true);
        const tk = parseJsonStrict(
          await runContinue(continueScript, ['takeover', '--source', wtFeat, '--json'], tmp),
          'T5-09-tk'
        );
        assert.equal(tk.ok, true);
        assert.equal(tk.gitStatusClean, true);
        const so = parseJsonStrict(
          await runContinue(continueScript, ['shell-off', '--target', wtFeat, '--json'], tmp),
          'T5-09-so'
        );
        assert.equal(so.ok, true);
        assert.equal(so.clean, true);
        await runContinue(continueScript, ['clean-check', '--target', wtFeat, '--json'], tmp);
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T5-10: special path characters App (v2) & Test across analyze -> takeover -> shell-off', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t510-', async (tmp) => {
        const { continueScript } = getContinueKitPaths();
        const spDir = path.join(tmp, 'App (v2) & Test');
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
          await runContinue(continueScript, ['analyze', '--source', spDir, '--json'], tmp),
          'T5-10-an'
        );
        trackContinueCacheKey(an, cacheKeys);
        assert.equal(an.ok, true);
        const tk = parseJsonStrict(
          await runContinue(continueScript, ['takeover', '--source', spDir, '--json'], tmp),
          'T5-10-tk'
        );
        assert.equal(tk.ok, true);
        assert.equal(tk.baselineProbe.status, 'passed');
        const so = parseJsonStrict(
          await runContinue(continueScript, ['shell-off', '--target', spDir, '--json'], tmp),
          'T5-10-so'
        );
        assert.equal(so.ok, true);
        assert.equal(so.clean, true);
        await runContinue(continueScript, ['clean-check', '--target', spDir, '--json'], tmp);
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T5-11: managed mode + checkpoint save + archive specs/active/<slug>/ & delete dev-coach.mdc -> shell-off', async () => {
    await withTempDir('dck-cont-t511-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();
      const r = path.join(tmp, 'T5-11');
      createGitRepoFixture(r, {
        branch: 'main',
        files: { 'app.js': 'export const ok = true;\n' },
      });
      const tk = parseJsonStrict(
        await runContinue(
          continueScript,
          ['takeover', '--source', r, '--mode', 'managed', '--direction', 'add auth', '--json'],
          tmp
        ),
        'T5-11-tk'
      );
      assert.equal(tk.ok, true);
      await runToolAsync(r, 'checkpoint.mjs', ['save', 'impl auth']);

      const activeSlug = tk.specsSlug;
      const activeDir = path.join(r, 'specs', 'active', activeSlug);
      const archiveDir = path.join(r, 'specs', 'archive', `2026-12-13-${activeSlug}`);
      assert.ok(fs.existsSync(activeDir), `T5-11: 缺少 specs/active/${activeSlug}`);
      fs.mkdirSync(path.dirname(archiveDir), { recursive: true });
      fs.renameSync(activeDir, archiveDir);
      fs.writeFileSync(path.join(r, 'specs', 'current', 'auth.md'), '# Auth Spec\n', 'utf8');
      fs.rmSync(path.join(r, '.cursor', 'rules', 'dev-coach.mdc'), { force: true });

      const so = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', r, '--json'], tmp),
        'T5-11-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      const cc = parseJsonStrict(
        await runContinue(continueScript, ['clean-check', '--target', r, '--json'], tmp),
        'T5-11-cc'
      );
      assert.equal(cc.ok, true);
      assert.equal(cc.clean, true);
      assert.equal((await runGitAsync(r, ['status', '--porcelain'])).stdout.trim(), '', 'T5-11: 脱壳后 git status 必须为空');
    });
  });

  it('T5-12: takeover --source <git-worktree> --target <copyDir> isolates .git & leaves source worktree/main untouched', async () => {
    await withTempDir('dck-cont-t512-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();
      const wtMain = path.join(tmp, 'T5-12-main');
      const wtFeat = path.join(tmp, 'T5-12-wt-feat');
      const copyDir = path.join(tmp, 'T5-12-copy');
      createGitRepoFixture(wtMain, {
        branch: 'main',
        files: { 'index.js': 'console.log("main");\n' },
      });
      await runGitAsync(wtMain, ['worktree', 'add', '-b', 'feat', wtFeat]);
      fs.writeFileSync(path.join(wtFeat, 'feat.js'), 'export const feat = 1;\n', 'utf8');
      await runGitAsync(wtFeat, ['add', 'feat.js']);
      await runGitAsync(wtFeat, ['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-m', 'feat commit']);
      fs.writeFileSync(path.join(wtFeat, 'wip.txt'), 'uncommitted wip\n', 'utf8');

      const tk = parseJsonStrict(
        await runContinue(continueScript, ['takeover', '--source', wtFeat, '--target', copyDir, '--json'], tmp),
        'T5-12-tk'
      );
      assert.equal(tk.ok, true);
      assert.equal((await runGitAsync(wtFeat, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim(), 'feat', 'T5-12: --source worktree 分支不得被篡改');
      assert.equal((await runGitAsync(wtMain, ['tag', '-l', 'devcoach-orig-snapshot'])).stdout.trim(), '', 'T5-12: 主仓库不得被写入快照 tag');
      assert.ok(fs.statSync(path.join(copyDir, '.git')).isDirectory(), 'T5-12: targetDir/.git 必须为独立目录');
      assert.equal(normLf(fs.readFileSync(path.join(copyDir, 'wip.txt'), 'utf8')), 'uncommitted wip\n');
      assert.ok((await runGitAsync(copyDir, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim().startsWith('devcoach/continue-'));

      const so = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', copyDir, '--json'], tmp),
        'T5-12-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      await runContinue(continueScript, ['clean-check', '--target', copyDir, '--json'], tmp);
    });
  });

  it('T5-13: standalone bootstrap.mjs (no pre-existing AGENTS.md) + checkpoint.mjs save -> mode --set stealth & shell-off', async () => {
    await withTempDir('dck-cont-t513-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();

      // T5-13a: mode --set stealth deletes AGENTS.md with kitStatusClean: true
      const rMode = path.join(tmp, 'T5-13a');
      createGitRepoFixture(rMode, {
        branch: 'main',
        files: { 'app.js': 'console.log(1);\n' },
      });
      await bootstrapRepoAsync(rMode, ['cursor', 'codex']);
      assert.equal(JSON.parse(fs.readFileSync(path.join(rMode, '.dev-coach', 'state.json'), 'utf8')).createdAgentsMd, true);
      // Idempotent re-run must preserve createdAgentsMd: true
      await bootstrapRepoAsync(rMode, ['cursor', 'codex']);
      assert.equal(JSON.parse(fs.readFileSync(path.join(rMode, '.dev-coach', 'state.json'), 'utf8')).createdAgentsMd, true);
      await runToolAsync(rMode, 'checkpoint.mjs', ['save', 'c1']);
      const md = parseJsonStrict(
        await runContinue(
          path.join(rMode, '.dev-coach', 'scripts', 'continue.mjs'),
          ['mode', '--target', rMode, '--set', 'stealth', '--json'],
          tmp
        ),
        'T5-13a-mode'
      );
      assert.equal(md.ok, true);
      assert.equal(md.mode, 'stealth');
      assert.equal(md.kitStatusClean, true, 'T5-13a: mode --set stealth 必须返回 kitStatusClean: true');
      assert.ok(!fs.existsSync(path.join(rMode, 'AGENTS.md')), 'T5-13a: mode --set stealth 应删除套件新建的 AGENTS.md');
      assert.equal((await runGitAsync(rMode, ['status', '--porcelain'])).stdout.trim(), '');

      // T5-13b: shell-off deletes AGENTS.md and passes clean-check with empty git status
      const rShell = path.join(tmp, 'T5-13b');
      createGitRepoFixture(rShell, {
        branch: 'main',
        files: { 'app.js': 'console.log(1);\n' },
      });
      await bootstrapRepoAsync(rShell, ['cursor', 'codex']);
      await runToolAsync(rShell, 'checkpoint.mjs', ['save', 'c1']);
      const so = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', rShell, '--json'], tmp),
        'T5-13b-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      assert.ok(!fs.existsSync(path.join(rShell, 'AGENTS.md')), 'T5-13b: shell-off 应删除套件新建的 AGENTS.md');
      const cc = parseJsonStrict(
        await runContinue(continueScript, ['clean-check', '--target', rShell, '--json'], tmp),
        'T5-13b-cc'
      );
      assert.equal(cc.ok, true);
      assert.equal(cc.clean, true);
      assert.equal((await runGitAsync(rShell, ['status', '--porcelain'])).stdout.trim(), '', 'T5-13b: shell-off 后 git status 必须为空');
    });
  });

  it('T5-14: npm --prefix sub run test:watch skipped immediately without 15s timeout', async () => {
    await withTempDir('dck-cont-t514-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();
      const r = path.join(tmp, 'T5-14');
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
        await runContinue(continueScript, ['takeover', '--source', r, '--json'], tmp, { timeout: 10000 }),
        'T5-14-tk'
      );
      const elapsed = Date.now() - start;
      assert.equal(tk.ok, true);
      assert.ok(elapsed < 10000, `T5-14: --prefix 后的 watch 脚本应立即跳过而非超时（实际 ${elapsed}ms）`);
      assert.notEqual(tk.baselineProbe.status, 'failed');
      assert.equal((tk.baselineProbe.executed || []).length, 0);
    });
  });

  it('T5-15: standalone bootstrap.mjs + qa/reports/2026-12-13-release-test.md -> shell-off deletes report & leaves git status empty', async () => {
    await withTempDir('dck-cont-t515-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();
      const r = path.join(tmp, 'T5-15');
      createGitRepoFixture(r, {
        branch: 'main',
        files: { 'app.js': 'console.log(1);\n' },
      });
      await bootstrapRepoAsync(r, ['cursor', 'codex']);
      const reportPath = path.join(r, 'qa', 'reports', '2026-12-13-release-test.md');
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, '# Release Test Report\n- 结论: 建议交付\n', 'utf8');
      const so = parseJsonStrict(
        await runContinue(continueScript, ['shell-off', '--target', r, '--json'], tmp),
        'T5-15-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      assert.ok(!fs.existsSync(reportPath), 'T5-15: shell-off 必须清理独立部署后的 qa/reports/*.md');
      assert.equal((await runGitAsync(r, ['status', '--porcelain'])).stdout.trim(), '', 'T5-15: shell-off 后 git status 必须为空');
    });
  });

  it('T5-16: takeover --source <repo> --target <copy> with mutual symlink/junction loop & broken link must not crash', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t516-', async (tmp) => {
        const { continueScript } = getContinueKitPaths();
        const rLoop = path.join(tmp, 'T5-16-src');
        const rLoopCopy = path.join(tmp, 'T5-16-copy');
        fs.mkdirSync(rLoop, { recursive: true });
        fs.writeFileSync(path.join(rLoop, 'app.js'), 'export const loopSafe = true;\n', 'utf8');
        fs.writeFileSync(path.join(rLoop, 'README.md'), '# Loop Test\n', 'utf8');
        const linkType = process.platform === 'win32' ? 'junction' : 'dir';
        fs.symlinkSync(path.join(rLoop, 'loopB'), path.join(rLoop, 'loopA'), linkType);
        fs.symlinkSync(path.join(rLoop, 'loopA'), path.join(rLoop, 'loopB'), linkType);
        fs.symlinkSync(path.join(rLoop, 'nonexistent-shared'), path.join(rLoop, 'shared'), linkType);

        const an = parseJsonStrict(
          await runContinue(continueScript, ['analyze', '--source', rLoop, '--json'], tmp),
          'T5-16-an'
        );
        trackContinueCacheKey(an, cacheKeys);
        assert.equal(an.ok, true);

        const tk = parseJsonStrict(
          await runContinue(continueScript, ['takeover', '--source', rLoop, '--target', rLoopCopy, '--skip-probe', '--json'], tmp),
          'T5-16-tk'
        );
        assert.equal(tk.ok, true);
        assert.ok(fs.existsSync(path.join(rLoopCopy, 'app.js')), 'T5-16: 副本应保留业务源码');
        assert.ok(fs.lstatSync(path.join(rLoopCopy, 'loopA')).isSymbolicLink(), 'T5-16: 副本应保留符号链接/联接而不递归展开');

        const so = parseJsonStrict(
          await runContinue(continueScript, ['shell-off', '--target', rLoopCopy, '--json'], tmp),
          'T5-16-so'
        );
        assert.equal(so.ok, true);
        assert.equal(so.clean, true);
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T5-17: dangling symlink/junction inside specs/active/ must be detected by clean-check and removed by shell-off', async () => {
    await withTempDir('dck-cont-t517-', async (tmp) => {
      const { continueScript } = getContinueKitPaths();
      const rDangle = path.join(tmp, 'T5-17');
      createGitRepoFixture(rDangle, {
        branch: 'main',
        files: { 'app.js': 'export const ok = true;\n' },
      });
      const tk = parseJsonStrict(
        await runContinue(continueScript, ['takeover', '--source', rDangle, '--skip-probe', '--json'], tmp),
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
        await runContinue(continueScript, ['clean-check', '--target', rDangle, '--json'], tmp, {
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
        await runContinue(continueScript, ['shell-off', '--target', rDangle, '--json'], tmp),
        'T5-17-so'
      );
      assert.equal(so.ok, true);
      assert.equal(so.clean, true);
      assert.throws(() => fs.lstatSync(brokenSub), 'T5-17: shell-off 后不得残留 specs/active/s1/broken-sub');
      assert.ok(!fs.existsSync(path.join(rDangle, 'specs')), 'T5-17: shell-off 后 specs/ 应已彻底清空');
    });
  });

  it('T5-18: continue.mjs analyze + takeover on Chinese root docs & subdirs', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-cont-t518-', async (tmp) => {
        const { continueScript } = getContinueKitPaths();
        const rCn = path.join(tmp, 'T5-18-cn');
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
          await runContinue(continueScript, ['analyze', '--source', rCn, '--json'], tmp),
          'T5-18-an'
        );
        trackContinueCacheKey(an, cacheKeys);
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
          await runContinue(continueScript, ['takeover', '--source', rCn, '--skip-probe', '--json'], tmp),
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
          await runContinue(continueScript, ['shell-off', '--target', rCn, '--json'], tmp),
          'T5-18-so'
        );
        assert.equal(so.ok, true);
        assert.equal(so.clean, true);
        assert.equal((await runGitAsync(rCn, ['status', '--porcelain'])).stdout.trim(), '');
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });
});
