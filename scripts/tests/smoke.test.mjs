import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  KIT_SOURCE_ROOT,
  REPO_ROOT,
  bootstrapRepoAsync,
  cleanupTrackedCacheKeys,
  createGitRepoAsync,
  parseJsonStrict,
  runNodeAsync,
  runToolAsync,
  trackContinueCacheKey,
  verifyCommonFiles,
  withTempDir,
  writeSpecStages,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';

describe('Smoke Suite (Fast Core Gates)', { concurrency: 3 }, () => {
  it('1. Self-deploy guard refuses to bootstrap into REPO_ROOT', async () => {
    const res = await runNodeAsync(
      path.join(REPO_ROOT, 'scripts', 'bootstrap.mjs'),
      ['--target', REPO_ROOT],
      { cwd: REPO_ROOT, expectFailure: true }
    );
    assert.notEqual(res.status, 0);
    assert.ok(!fs.existsSync(path.join(REPO_ROOT, '.dev-coach')), '禁止在源仓库生成 .dev-coach');
    assert.ok(!fs.existsSync(path.join(REPO_ROOT, 'AGENTS.md')), '禁止在源仓库生成 AGENTS.md');
  });

  it('2. Fresh Cursor+Codex bootstrap + doctor.mjs + init-config + qa-check.mjs', async () => {
    await withTempDir('dck-smoke-boot-', async (tmp) => {
      const proj = path.join(tmp, 'smoke-app');
      fs.mkdirSync(proj, { recursive: true });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);
      verifyCommonFiles(proj, ['cursor', 'codex']);

      const initRes = parseJsonStrict(
        (
          await runToolAsync(proj, 'progress.mjs', [
            'init-config',
            '--mode',
            'managed',
            '--category',
            'ui',
            '--manager',
            'true',
            '--sync',
            'wave',
            '--project-name',
            'SmokeApp',
            '--project-type',
            'new',
            '--json',
          ])
        ).stdout,
        'progress.mjs init-config'
      );
      assert.equal(initRes.ok, true);
      assert.equal(initRes.codexNesting.maxDepth, 2);

      const docRes = parseJsonStrict(
        (await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout,
        'doctor.mjs --json'
      );
      assert.equal(docRes.ok, true);
      assert.equal(docRes.warnings, 0);
      assert.equal(docRes.codexNesting.nestingReady, true);

      const reportPath = path.join(proj, 'qa', 'reports', '2026-12-18-release-test.md');
      writeTextFile(
        reportPath,
        [
          '# 交付测试报告',
          '',
          '- 结论: 建议交付',
          '',
          '## 测试基准与范围',
          '- 覆盖核心冒烟路径',
          '',
          '## 自动验证证据',
          '- `node .dev-coach/scripts/doctor.mjs --json` -> ok: true',
          '',
          '## 缺陷清单（缺陷单）',
          '- 无未关闭 P0/P1 缺陷',
          '',
          '## 人工终检清单',
          '- [x] 核心路径可用',
          '',
        ].join('\n')
      );
      const qaRes = parseJsonStrict(
        (await runToolAsync(proj, 'qa-check.mjs', ['--require-pass', '--json'])).stdout,
        'qa-check.mjs --require-pass'
      );
      assert.equal(qaRes.ok, true);
      assert.equal(qaRes.hasReport, true);
      assert.equal(qaRes.report.conclusion, '建议交付');
    });
  });

  it('3. S / M / L spec-check.mjs lane checks on shared temp fixture', async () => {
    await withTempDir('dck-smoke-lanes-', async (tmp) => {
      const proj = path.join(tmp, 'lanes-app');
      fs.mkdirSync(proj, { recursive: true });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      // S lane: passes without specs/active/
      const sRes = parseJsonStrict(
        (await runToolAsync(proj, 'spec-check.mjs', ['--lane', 's', '--require-approved', '--json'])).stdout,
        'S-lane spec-check'
      );
      assert.equal(sRes.ok, true);
      assert.equal(sRes.lane, 's');

      // M lane: single-module no-prototype gate
      const mDir = path.join(proj, 'specs', 'active', 'm-smoke');
      writeTextFile(
        path.join(mDir, 'brief.md'),
        '# M级冒烟\n\n- 风险等级: M\n- 原型需求: 免原型\n- 免原型原因: 纯工具函数调整\n- 状态: 已确认\n'
      );
      writeTextFile(
        path.join(mDir, 'plan.md'),
        '# 计划\n\n- 状态: 已确认\n\n## 影响范围（爆炸半径控制）\n- 预计新增/修改的文件: `src/core.js`\n- 明确不触碰的既有文件/模块: `src/ui/`\n\n## 任务清单\n- [ ] 更新核心逻辑\n'
      );
      const mRes = parseJsonStrict(
        (await runToolAsync(proj, 'spec-check.mjs', ['m-smoke', '--stage', 'apply', '--require-approved', '--json'])).stdout,
        'M-lane spec-check'
      );
      assert.equal(mRes.ok, true);
      assert.equal(mRes.features[0].lane, 'm');
      assert.equal(mRes.features[0].prototypeSkipped, true);

      // L lane: unapproved blocks, approved passes
      writeSpecStages(proj, 'l-smoke', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: false,
      });
      const lBlocked = parseJsonStrict(
        (
          await runToolAsync(proj, 'spec-check.mjs', ['l-smoke', '--stage', 'apply', '--require-approved', '--json'], {
            expectFailure: true,
          })
        ).stdout,
        'L-lane blocked'
      );
      assert.equal(lBlocked.ok, false);

      writeSpecStages(proj, 'l-smoke', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
      });
      const lPassed = parseJsonStrict(
        (await runToolAsync(proj, 'spec-check.mjs', ['l-smoke', '--require-approved', '--json'])).stdout,
        'L-lane passed'
      );
      assert.equal(lPassed.ok, true);
      assert.equal(lPassed.features[0].lane, 'l');
    });
  });

  it('4. checkpoint.mjs save + secret/.env guard', async () => {
    await withTempDir('dck-smoke-cp-', async (tmp) => {
      const proj = path.join(tmp, 'cp-app');
      await createGitRepoAsync(proj, { 'src/app.js': 'export const ver = 1;\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      writeTextFile(path.join(proj, 'src/app.js'), 'export const ver = 2;\n');
      const cpOk = parseJsonStrict(
        (await runToolAsync(proj, 'checkpoint.mjs', ['save', 'smoke checkpoint', '--json'])).stdout,
        'checkpoint save ok'
      );
      assert.equal(cpOk.id, 'devcoach-cp-001');
      assert.equal(cpOk.tag, 'devcoach-cp-001');
      assert.match(cpOk.commit || '', /^[a-f0-9]{40}$/);

      const dynSecret = ['sk', 'live', 'SmokeSecretKey9876543210'].join('_');
      writeTextFile(path.join(proj, '.env'), `API_KEY=${dynSecret}\n`);
      writeTextFile(path.join(proj, 'src/leak.js'), `export const token = "${dynSecret}";\n`);

      const cpBlocked = await runToolAsync(proj, 'checkpoint.mjs', ['save', 'blocked leak', '--json'], {
        expectFailure: true,
      });
      const blockedJson = parseJsonStrict(cpBlocked.stdout, 'checkpoint secret guard');
      assert.equal(blockedJson.ok, false);
      assert.ok(Array.isArray(blockedJson.blocked), '应返回 blocked 清单');
      const reasons = blockedJson.blocked.map((b) => b.reason);
      assert.ok(reasons.includes('env-file'), '应拦截 .env 文件');
      assert.ok(reasons.includes('hardcoded-secret'), '应拦截硬编码密钥');
      assert.equal(cpBlocked.combined.includes(dynSecret), false, '拦截输出不得泄露原始密钥');
    });
  });

  it('5. continue.mjs analyze + env-wizard with tracked cacheKey cleanup', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-smoke-cont-', async (tmp) => {
        const proj = path.join(tmp, 'cont-app');
        const dynSecret = ['sk', 'live', 'SmokeEnvWizardSecret123456'].join('_');
        await createGitRepoAsync(proj, {
          'package.json': JSON.stringify({
            name: 'smoke-cont-app',
            scripts: { test: 'node -e "process.exit(0)"' },
          }),
          '.env.example': 'API_KEY=<待填写>\nPORT=3000\n',
          '.env': `API_KEY=${dynSecret}\nPORT=3000\n`,
          'src/index.js': 'console.log("ok");\n',
        });

        const continueScript = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'continue.mjs');
        const anaRes = parseJsonStrict(
          (await runNodeAsync(continueScript, ['analyze', '--source', proj, '--json'], { cwd: tmp })).stdout,
          'continue analyze'
        );
        trackContinueCacheKey(anaRes, cacheKeys);
        trackContinueCacheKey(proj, cacheKeys);
        assert.equal(anaRes.ok, true);
        assert.ok(anaRes.cacheKey, 'analyze 应返回 cacheKey');
        assert.equal(JSON.stringify(anaRes).includes(dynSecret), false, 'analyze 不得泄露真实密钥');

        const wizRes = parseJsonStrict(
          (await runNodeAsync(continueScript, ['env-wizard', '--target', proj, '--json'], { cwd: tmp })).stdout,
          'continue env-wizard'
        );
        assert.equal(wizRes.ok, true);
        assert.equal(wizRes.envWizard.needed, true);
        const kinds = wizRes.envWizard.steps.map((s) => s.kind);
        assert.ok(kinds.includes('gitignore'), 'env-wizard 应提示 .gitignore 缺少 .env 规则');
        assert.equal(JSON.stringify(wizRes).includes(dynSecret), false, 'env-wizard 不得泄露真实密钥');
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });
});
