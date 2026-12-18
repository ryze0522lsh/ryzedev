import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  KIT_SOURCE_ROOT,
  bootstrapRepoAsync,
  parseJsonStrict,
  runToolAsync,
  verifyCommonFiles,
  withTempDir,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';

describe('QA Delivery & qa-check.mjs Gates', { concurrency: 3 }, () => {
  it('Step 7a: paired /dc-ceshijiaofu deploy and qa-check.mjs all gate branches', async () => {
    await withTempDir('dck-qa-7a-', async (tmp) => {
      const qaProj = path.join(tmp, 'paired-qa-proj');
      fs.mkdirSync(qaProj, { recursive: true });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, qaProj);
      verifyCommonFiles(qaProj, ['cursor', 'codex']);
      const qaProjState = JSON.parse(fs.readFileSync(path.join(qaProj, '.dev-coach/state.json'), 'utf8'));
      assert.deepEqual(qaProjState.modules, ['dev', 'qa']);
      await runToolAsync(qaProj, 'doctor.mjs', []);

      // Without report: default qa-check passes, --require-pass fails
      await runToolAsync(qaProj, 'qa-check.mjs', []);
      await runToolAsync(qaProj, 'qa-check.mjs', ['--require-pass'], { expectFailure: true });

      // Defects sheet alone must not be mistaken for release report
      writeTextFile(
        path.join(qaProj, 'qa/reports/2026-12-13-defects.md'),
        [
          '# 缺陷单（2026-12-13）',
          '',
          '- [ ] [P0] DEF-001 点击登录按钮直接白屏',
          '  - **状态**：待用户确认',
          '',
        ].join('\n')
      );
      const noReportJson = parseJsonStrict(
        (await runToolAsync(qaProj, 'qa-check.mjs', ['--json'])).stdout,
        'qa-check defects only'
      );
      assert.equal(noReportJson.hasReport, false, 'findLatestReport 不得将 YYYY-MM-DD-defects.md 误认为交付测试报告');
      assert.equal(noReportJson.ok, true);
      await runToolAsync(qaProj, 'qa-check.mjs', ['--require-pass'], { expectFailure: true });

      // Passing report
      writeTextFile(
        path.join(qaProj, 'qa/reports/2026-12-13-release-test.md'),
        [
          '# 交付整体测试报告（demo）',
          '',
          '- 测试日期: 2026-12-13',
          '- 结论: 建议交付',
          '',
          '## 测试基准与范围',
          '- 全量功能正常',
          '',
          '## 自动验证证据',
          '- npm test 通过',
          '',
          '## 缺陷清单（缺陷单）',
          '无',
          '',
          '## 人工终检清单',
          '1. 打开首页确认显示正常',
          '',
        ].join('\n')
      );
      await runToolAsync(qaProj, 'qa-check.mjs', ['--require-pass']);
      const passJson = parseJsonStrict(
        (await runToolAsync(qaProj, 'qa-check.mjs', ['--require-pass', '--json'])).stdout,
        'qa-check pass'
      );
      assert.equal(passJson.ok, true);
      assert.equal(passJson.report.conclusion, '建议交付');

      // Conflicting 建议交付 + P0 -> fail
      writeTextFile(
        path.join(qaProj, 'qa/reports/2026-12-13-release-test-2.md'),
        [
          '# 交付整体测试报告（demo）',
          '',
          '- 结论: 建议交付',
          '',
          '## 测试基准与范围',
          '- 测试登录',
          '',
          '## 自动验证证据',
          '- 构建成功',
          '',
          '## 缺陷清单（缺陷单）',
          '- [ ] [P0] DEF-001 点击登录按钮直接白屏',
          '',
          '## 人工终检清单',
          '1. 点击登录按钮',
          '',
        ].join('\n')
      );
      await runToolAsync(qaProj, 'qa-check.mjs', [], { expectFailure: true });

      // Conflicting 带条件交付 + P0 -> fail
      writeTextFile(
        path.join(qaProj, 'qa/reports/2026-12-13-release-test-3.md'),
        [
          '# 交付整体测试报告（demo）',
          '',
          '- 结论: 带条件交付',
          '',
          '## 测试基准与范围',
          '- 测试登录',
          '',
          '## 自动验证证据',
          '- 构建成功',
          '',
          '## 缺陷清单（缺陷单）',
          '- [ ] [P0] DEF-001 点击登录按钮直接白屏',
          '',
          '## 人工终检清单',
          '1. 点击登录按钮',
          '',
        ].join('\n')
      );
      await runToolAsync(qaProj, 'qa-check.mjs', [], { expectFailure: true });

      // 带条件交付 + P1 -> default pass, --require-pass fail
      writeTextFile(
        path.join(qaProj, 'qa/reports/2026-12-13-release-test-4.md'),
        [
          '# 交付整体测试报告（demo）',
          '',
          '- 结论: 带条件交付',
          '',
          '## 测试基准与范围',
          '- 测试登录',
          '',
          '## 自动验证证据',
          '- 构建成功',
          '',
          '## 缺陷清单（缺陷单）',
          '- [ ] [P1] DEF-002 输入超长昵称页面错位',
          '',
          '## 人工终检清单',
          '1. 输入超长昵称确认提示',
          '',
        ].join('\n')
      );
      await runToolAsync(qaProj, 'qa-check.mjs', []);
      await runToolAsync(qaProj, 'qa-check.mjs', ['--require-pass'], { expectFailure: true });

      // 暂不建议交付 + P0 -> default pass, --require-pass fail
      writeTextFile(
        path.join(qaProj, 'qa/reports/2026-12-13-release-test-5.md'),
        [
          '# 交付整体测试报告（demo）',
          '',
          '- 结论: 暂不建议交付',
          '',
          '## 测试基准与范围',
          '- 测试登录',
          '',
          '## 自动验证证据',
          '- 构建成功',
          '',
          '## 缺陷清单（缺陷单）',
          '- [ ] [P0] DEF-001 点击登录按钮直接白屏',
          '',
          '## 人工终检清单',
          '1. 点击登录按钮',
          '',
        ].join('\n')
      );
      await runToolAsync(qaProj, 'qa-check.mjs', []);
      await runToolAsync(qaProj, 'qa-check.mjs', ['--require-pass'], { expectFailure: true });

      // Explicit report path + --json + invalid flags / nonexistent path
      const explicitJson = parseJsonStrict(
        (
          await runToolAsync(qaProj, 'qa-check.mjs', [
            'qa/reports/2026-12-13-release-test.md',
            '--require-pass',
            '--json',
          ])
        ).stdout,
        'explicit report path'
      );
      assert.equal(explicitJson.ok, true);
      assert.equal(explicitJson.reportPath, 'qa/reports/2026-12-13-release-test.md');
      await runToolAsync(qaProj, 'qa-check.mjs', ['--bad-flag'], { expectFailure: true });
      await runToolAsync(qaProj, 'qa-check.mjs', ['qa/reports/not-exist.md'], { expectFailure: true });
    });
  });

  it('Step 7b: doctor.mjs negative checks for legacy qa-only state.json & missing dc-ceshijiaofu command', async () => {
    await withTempDir('dck-qa-7b-', async (tmp) => {
      const qaProj = path.join(tmp, 'paired-qa-neg');
      fs.mkdirSync(qaProj, { recursive: true });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, qaProj);

      const origStateRaw = fs.readFileSync(path.join(qaProj, '.dev-coach/state.json'), 'utf8');
      const legacyQaOnlyState = { ...JSON.parse(origStateRaw), modules: ['qa'] };
      writeTextFile(path.join(qaProj, '.dev-coach/state.json'), JSON.stringify(legacyQaOnlyState, null, 2));
      await runToolAsync(qaProj, 'doctor.mjs', [], { expectFailure: true });

      writeTextFile(path.join(qaProj, '.dev-coach/state.json'), origStateRaw);
      await runToolAsync(qaProj, 'doctor.mjs', []);

      fs.rmSync(path.join(qaProj, '.cursor/commands/dc-ceshijiaofu.md'));
      await runToolAsync(qaProj, 'doctor.mjs', [], { expectFailure: true });
    });
  });
});
