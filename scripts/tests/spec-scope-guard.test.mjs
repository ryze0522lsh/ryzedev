import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  KIT_SOURCE_ROOT,
  bootstrapRepoAsync,
  createGitRepoAsync,
  parseJsonStrict,
  readTextFile,
  runGitAsync,
  runNodeAsync,
  runToolAsync,
  withTempDir,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';

describe('Spec Scope Guard Suite (Step 14a-14i)', { concurrency: 3 }, () => {
  it('Step 14 (14a-14e): Allowlist/forbidden precedence, --staged, spoof/placeholder guard, combined gates & S/M lanes', async () => {
    await withTempDir('dck-step14ae-', async (tmpRoot) => {
      const scopeProj = await createGitRepoAsync(path.join(tmpRoot, 'scope-gate-e2e'), {
        'README.md': '# Scope E2E\n',
        'src/app.js': 'export const app = 1;\n',
        'src/utils/helper.js': 'export const h = 1;\n',
        'src/auth.js': 'export const auth = 1;\n',
        'src/auth/login.js': 'export const login = () => true;\n',
        'config/db.json': '{}\n',
      });
      fs.mkdirSync(path.join(scopeProj, 'tests'), { recursive: true });
      await bootstrapRepoAsync(scopeProj, ['cursor', 'codex']);
      await runGitAsync(['add', '-A'], scopeProj);
      await runGitAsync(['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'bootstrap kit'], scopeProj);

      // 14a. 白名单精确路径 + 目录前缀 + glob + 元数据排除全部放行
      const scopeSlug = 'export-scope';
      const scopeSpecDir = path.join(scopeProj, `specs/active/${scopeSlug}`);
      writeTextFile(
        path.join(scopeSpecDir, 'brief.md'),
        '# 导出范围控制\n\n- 风险等级: M\n- 原型需求: 免原型\n- 状态: 已确认\n'
      );
      writeTextFile(
        path.join(scopeSpecDir, 'plan.md'),
        [
          '# 切片计划：导出范围控制',
          '',
          '- 状态: 已确认',
          '- 风险等级: M',
          '',
          '## 影响范围（爆炸半径控制）',
          '- **预计新增/修改的文件**：',
          '  - `src/app.js`',
          '  - `src/utils/`',
          '  - `tests/*.test.mjs`',
          '- **明确不触碰的既有文件/模块**：',
          '  - `src/auth.js`',
          '  - `config/`',
          '',
          '## 切片清单',
          '- [ ] T1：完成导出与单测',
          '',
        ].join('\n')
      );
      writeTextFile(path.join(scopeProj, 'src/app.js'), 'export const app = 2;\n');
      writeTextFile(path.join(scopeProj, 'src/utils/helper.js'), 'export const h = 2;\n');
      await runGitAsync(['add', 'src/utils/helper.js'], scopeProj);
      writeTextFile(path.join(scopeProj, 'tests/app.test.mjs'), 'console.log("ok");\n');
      writeTextFile(path.join(scopeProj, '.dev-coach/milestone-progress.json'), `{"slug":"${scopeSlug}"}\n`);
      writeTextFile(path.join(scopeProj, `.dev-coach/milestones/${scopeSlug}.json`), '{"status":"in_progress"}\n');
      writeTextFile(path.join(scopeProj, 'qa/reports/2026-12-17-note.md'), '# note\n');

      const passScopeRes = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [scopeSlug, '--check-scope', '--json'])).stdout
      );
      assert.equal(passScopeRes.ok, true);
      assert.equal(passScopeRes.scopeCheck.ok, true);
      assert.deepEqual(passScopeRes.scopeCheck.outOfScopeFiles, []);
      assert.deepEqual(passScopeRes.scopeCheck.forbiddenViolations, []);
      assert.ok(passScopeRes.scopeCheck.checkedFiles.includes('src/app.js'));
      assert.ok(passScopeRes.scopeCheck.checkedFiles.includes('src/utils/helper.js'));
      assert.ok(passScopeRes.scopeCheck.checkedFiles.includes('tests/app.test.mjs'));
      assert.ok(
        passScopeRes.scopeCheck.excludedMetaFiles.some((f) => f.startsWith('specs/active/')),
        'specs/ 元数据变更应自动排除出白名单拦截'
      );
      assert.ok(
        passScopeRes.scopeCheck.excludedMetaFiles.some((f) => f.startsWith('.dev-coach/')),
        '.dev-coach/ 元数据变更应自动排除出白名单拦截'
      );

      // 14b. 越界修改阻断 + --staged 隔离验证
      writeTextFile(path.join(scopeProj, 'src/unplanned.js'), 'export const bad = 1;\n');
      const outOfBoundsRes = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [scopeSlug, '--check-scope', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(outOfBoundsRes.ok, false, '未在白名单内的改动必须非 0 阻断');
      assert.ok(outOfBoundsRes.scopeCheck.outOfScopeFiles.includes('src/unplanned.js'));

      const stagedOnlyPass = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [scopeSlug, '--check-scope', '--staged', '--json'])).stdout
      );
      assert.equal(stagedOnlyPass.ok, true, '--staged 仅检查暂存区时不应受未暂存越界文件影响');

      await runGitAsync(['add', 'src/unplanned.js'], scopeProj);
      const stagedBlocked = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [scopeSlug, '--check-scope', '--staged', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(stagedBlocked.ok, false, '越界文件一旦暂存，--staged 也必须非 0 阻断');
      await runGitAsync(['reset', 'HEAD', 'src/unplanned.js'], scopeProj);
      fs.rmSync(path.join(scopeProj, 'src/unplanned.js'));

      // 14c. 禁止清单优先于宽泛白名单 + (无) 空禁止清单放行
      writeTextFile(
        path.join(scopeSpecDir, 'plan.md'),
        [
          '# 切片计划：宽泛白名单与禁止清单优先测试',
          '',
          '- 状态: 已确认',
          '',
          '## 影响范围（爆炸半径控制）',
          '- **预计新增/修改的文件**：',
          '  - `src/**`',
          '- **明确不触碰的既有文件/模块**：',
          '  - `src/auth/`',
          '  - `src/secret.js`',
          '',
          '- [ ] T1：仅改业务代码',
          '',
        ].join('\n')
      );
      writeTextFile(path.join(scopeProj, 'src/auth/login.js'), 'export const login = () => false;\n');
      const forbidBlocked = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [scopeSlug, '--check-scope', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(forbidBlocked.ok, false, '禁止清单必须覆盖宽泛白名单 src/**');
      assert.ok(
        forbidBlocked.scopeCheck.forbiddenViolations.some((v) => v.file === 'src/auth/login.js'),
        `应精确捕获 src/auth/login.js 违规，实际=${JSON.stringify(forbidBlocked.scopeCheck)}`
      );

      await runGitAsync(['checkout', '--', 'src/auth/login.js'], scopeProj);
      writeTextFile(
        path.join(scopeSpecDir, 'plan.md'),
        [
          '# 切片计划：空禁止清单测试',
          '',
          '- 状态: 已确认',
          '',
          '## 影响范围（爆炸半径控制）',
          '- **预计新增/修改的文件**： `src/app.js`, `src/utils/`, `tests/*.test.mjs`',
          '- **明确不触碰的既有文件/模块**： (无)',
          '',
          '- [ ] T1：合规任务',
          '',
        ].join('\n')
      );
      const emptyForbidPass = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [scopeSlug, '--check-scope', '--json'])).stdout
      );
      assert.equal(emptyForbidPass.ok, true, '显式声明 (无) 禁止清单时合规修改应放行');

      // 14d. 代码块防伪造、未填占位符拦截、缺失白名单拦截
      writeTextFile(
        path.join(scopeSpecDir, 'plan.md'),
        [
          '# 切片计划：代码块伪造测试',
          '',
          '- 状态: 已确认',
          '',
          '```markdown',
          '- **预计新增/修改的文件**：',
          '  - `src/spoof.js`',
          '```',
          '',
          '## 影响范围（爆炸半径控制）',
          '- **预计新增/修改的文件**：',
          '  - `src/app.js`',
          '',
          '- [ ] T1：任务',
          '',
        ].join('\n')
      );
      writeTextFile(path.join(scopeProj, 'src/spoof.js'), 'export const spoof = true;\n');
      const spoofBlocked = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [scopeSlug, '--check-scope', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(spoofBlocked.ok, false, '代码块内伪造的白名单不得生效');
      assert.ok(spoofBlocked.scopeCheck.outOfScopeFiles.includes('src/spoof.js'));
      fs.rmSync(path.join(scopeProj, 'src/spoof.js'));

      writeTextFile(
        path.join(scopeSpecDir, 'plan.md'),
        '# 占位符\n\n## 影响范围（爆炸半径控制）\n- **预计新增/修改的文件**：\n  - `<path/to/target-file>`\n\n- [ ] T1\n'
      );
      const placeholderBlocked = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [scopeSlug, '--check-scope', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(placeholderBlocked.ok, false, '未填写的 <...> 占位符必须被阻断');
      assert.ok(placeholderBlocked.scopeCheck.errors.some((e) => e.includes('占位符')));

      writeTextFile(path.join(scopeSpecDir, 'plan.md'), '# 无白名单\n\n- 状态: 已确认\n\n- [ ] T1\n');
      const missingAllowBlocked = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [scopeSlug, '--check-scope', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(missingAllowBlocked.ok, false, '缺少预计新增/修改的文件白名单必须阻断');

      // 14e. 联合 --stage apply --require-approved --check-scope + M 级内联 brief.md + S 级跳过
      writeTextFile(
        path.join(scopeSpecDir, 'plan.md'),
        [
          '# 联合门禁测试',
          '',
          '- 状态: 已确认',
          '',
          '## 影响范围（爆炸半径控制）',
          '- **预计新增/修改的文件**：',
          '  - `src/app.js`',
          '  - `src/utils/`',
          '  - `tests/*.test.mjs`',
          '- **明确不触碰的既有文件/模块**： 无',
          '',
          '- [ ] T1：联合校验',
          '',
        ].join('\n')
      );
      const combinedPass = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [scopeSlug, '--stage', 'apply', '--require-approved', '--check-scope', '--json'])).stdout
      );
      assert.equal(combinedPass.ok, true);
      assert.equal(combinedPass.scopeCheck.ok, true);

      writeTextFile(path.join(scopeProj, 'src/leak.js'), 'export const leak = 1;\n');
      const combinedFail = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [scopeSlug, '--stage', 'apply', '--require-approved', '--check-scope', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(combinedFail.ok, false, '联合门禁下越界改动必须阻断');
      fs.rmSync(path.join(scopeProj, 'src/leak.js'));

      // M 级内联（无 plan.md，仅 brief.md）
      const inlineMSlug = 'inline-scope-m';
      const inlineMDir = path.join(scopeProj, `specs/active/${inlineMSlug}`);
      writeTextFile(
        path.join(inlineMDir, 'brief.md'),
        [
          '# M 级内联范围',
          '',
          '- 风险等级: M',
          '- 状态: 已确认',
          '',
          '### 预计新增/修改的文件',
          '- `src/app.js`',
          '- `src/utils/`',
          '- `tests/*.test.mjs`',
          '',
          '### 明确不触碰的既有文件/模块',
          '- `config/`',
          '',
          '- [ ] T1：内联切片',
          '',
        ].join('\n')
      );
      const inlineMRes = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [inlineMSlug, '--check-scope', '--json'])).stdout
      );
      assert.equal(inlineMRes.ok, true, 'M 级内联 brief.md 范围声明应支持 --check-scope');
      fs.rmSync(inlineMDir, { recursive: true, force: true });

      const sSkipRes = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', ['--lane', 's', '--check-scope', '--json'])).stdout
      );
      assert.ok(sSkipRes.scopeCheck !== undefined);

      // S 级无 active 提案自动跳过
      const sOnlyProj = await createGitRepoAsync(path.join(tmpRoot, 'scope-s-only'), { 'a.js': '1\n' });
      await bootstrapRepoAsync(sOnlyProj, ['cursor', 'codex']);
      const sCleanSkip = parseJsonStrict(
        (await runToolAsync(sOnlyProj, 'spec-check.mjs', ['--lane', 's', '--check-scope', '--json'])).stdout
      );
      assert.equal(sCleanSkip.ok, true);
      assert.equal(sCleanSkip.scopeCheck.skipped, true);
    });
  });

  it('Step 14 (14f-14g): --base <ref>, external --target, 0-commit repo, non-git rejection & F07 contract parity', async () => {
    await withTempDir('dck-step14fg-', async (tmpRoot) => {
      const scopeProj = await createGitRepoAsync(path.join(tmpRoot, 'scope-base-e2e'), {
        'README.md': '# Scope E2E\n',
        'src/app.js': 'export const app = 1;\n',
      });
      await bootstrapRepoAsync(scopeProj, ['cursor', 'codex']);
      await runGitAsync(['add', '-A'], scopeProj);
      await runGitAsync(['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'bootstrap'], scopeProj);

      const scopeSlug = 'export-scope';
      writeTextFile(
        path.join(scopeProj, `specs/active/${scopeSlug}/plan.md`),
        '# Plan\n\n- **预计新增/修改的文件**： `src/app.js`\n- **明确不触碰的既有文件/模块**： (无)\n\n- [ ] T1\n'
      );

      writeTextFile(path.join(scopeProj, 'README.md'), '# Scope E2E Updated\n');
      await runGitAsync(['add', 'README.md'], scopeProj);
      await runGitAsync(['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'out-of-scope commit'], scopeProj);

      const cleanTreeRes = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [scopeSlug, '--check-scope', '--json'])).stdout
      );
      assert.equal(cleanTreeRes.ok, true, '干净工作区不带 --base 应放行');

      const baseBlocked = parseJsonStrict(
        (await runToolAsync(scopeProj, 'spec-check.mjs', [scopeSlug, '--check-scope', '--base', 'HEAD~1', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(baseBlocked.ok, false, '--base HEAD~1 应捕获已提交的越界文件 README.md');
      assert.ok(baseBlocked.scopeCheck.outOfScopeFiles.includes('README.md'));

      const targetFlagRes = parseJsonStrict(
        (
          await runNodeAsync(
            path.join(scopeProj, '.dev-coach/scripts/spec-check.mjs'),
            [scopeSlug, '--check-scope', '--target', scopeProj, '--json'],
            { cwd: tmpRoot }
          )
        ).stdout
      );
      assert.equal(targetFlagRes.ok, true);

      // 0 提交仓库支持
      const zeroCommitProj = await createGitRepoAsync(path.join(tmpRoot, 'scope-zero-commit'), {}, { initialCommit: false });
      writeTextFile(
        path.join(zeroCommitProj, 'specs/active/zero/plan.md'),
        '# Zero Commit\n\n## 影响范围（爆炸半径控制）\n- **预计新增/修改的文件**： `src/ok.js`\n- **明确不触碰的既有文件/模块**： (无)\n\n- [ ] T1\n'
      );
      writeTextFile(path.join(zeroCommitProj, 'src/ok.js'), 'export const ok = 1;\n');
      await runGitAsync(['add', 'src/ok.js'], zeroCommitProj);
      const zeroPass = parseJsonStrict(
        (
          await runNodeAsync(
            path.join(KIT_SOURCE_ROOT, 'kit/tools/spec-check.mjs'),
            ['zero', '--check-scope', '--target', zeroCommitProj, '--json'],
            { cwd: tmpRoot }
          )
        ).stdout
      );
      assert.equal(zeroPass.ok, true, '0 提交 Git 仓库应正常校验暂存与未跟踪文件');

      // 非 Git 目录必须明确拦截
      const nonGitDir = path.join(tmpRoot, 'scope-non-git');
      fs.mkdirSync(nonGitDir, { recursive: true });
      const nonGitBlocked = parseJsonStrict(
        (
          await runNodeAsync(
            path.join(KIT_SOURCE_ROOT, 'kit/tools/spec-check.mjs'),
            ['--check-scope', '--target', nonGitDir, '--json'],
            { cwd: tmpRoot, expectFailure: true }
          )
        ).stdout
      );
      assert.equal(nonGitBlocked.ok, false, '非 Git 目录执行 --check-scope 必须返回非 0');

      // 14g. 双端部署产物 F07 契约一致性检查
      for (const rel of [
        '.cursor/agents/coach-verifier.md',
        '.codex/agents/coach-verifier.toml',
        '.cursor/agents/coach-manager.md',
        '.codex/agents/coach-manager.toml',
        '.cursor/agents/coach-worker.md',
        '.codex/agents/coach-worker.toml',
        '.cursor/skills/03-spec-apply/SKILL.md',
        '.codex/skills/03-spec-apply/SKILL.md',
      ]) {
        const text = readTextFile(path.join(scopeProj, rel));
        assert.ok(text.includes('--check-scope'), `${rel} 缺少 --check-scope 硬门禁指令`);
      }
    });
  });

  it('Step 14 (14h): Glob **, trailing slash */, **/, standalone dot, 4-space fences, cross-fence comments & mixed placeholders', async () => {
    await withTempDir('dck-step14h-', async (tmpRoot) => {
      const regProj = await createGitRepoAsync(path.join(tmpRoot, 'scope-regression-e2e'), {
        'src/app.js': 'export const app = 1;\n',
        'src/utils/helper.js': 'export const h = 1;\n',
        'src/auth/deep/secret.js': 'export const s = 1;\n',
        'src/sub/deep/mod.js': 'export const m = 1;\n',
        'src/foo/bar.js': 'export const b = 1;\n',
      });
      const regPlanPath = path.join(regProj, 'specs/active/reg/plan.md');
      const specCheckBin = path.join(KIT_SOURCE_ROOT, 'kit/tools/spec-check.mjs');

      // (1) 内联禁止清单 ** glob
      writeTextFile(
        regPlanPath,
        [
          '# Plan',
          '',
          '- **预计新增/修改的文件**：',
          '  - `src/**`',
          '- **明确不触碰的既有文件/模块**： `src/auth/**/*.js`',
          '',
          '- [ ] T1',
          '',
        ].join('\n')
      );
      writeTextFile(path.join(regProj, 'src/auth/deep/secret.js'), 'export const s = 2;\n');
      const inlineForbidStarRes = parseJsonStrict(
        (await runNodeAsync(specCheckBin, ['reg', '--check-scope', '--target', regProj, '--json'], { cwd: tmpRoot, expectFailure: true })).stdout
      );
      assert.equal(inlineForbidStarRes.ok, false, '内联禁止规则 src/auth/**/*.js 必须阻断 src/auth/deep/secret.js');
      assert.ok(inlineForbidStarRes.scopeCheck.forbidden.includes('src/auth/**/*.js'));
      assert.ok(inlineForbidStarRes.scopeCheck.forbiddenViolations.some((v) => v.file === 'src/auth/deep/secret.js'));
      await runGitAsync(['checkout', '--', 'src/auth/deep/secret.js'], regProj);

      // (2) 内联白名单与无反引号 ** glob
      writeTextFile(path.join(regProj, 'src/sub/deep/mod.js'), 'export const m = 2;\n');
      for (const allowLine of [
        '- **预计新增/修改的文件**： `src/**/*.js`',
        '- **预计新增/修改的文件**：\n  - src/**/*.js',
      ]) {
        writeTextFile(
          regPlanPath,
          `# Plan\n\n${allowLine}\n- **明确不触碰的既有文件/模块**： (无)\n\n- [ ] T1\n`
        );
        const allowStarRes = parseJsonStrict(
          (await runNodeAsync(specCheckBin, ['reg', '--check-scope', '--target', regProj, '--json'], { cwd: tmpRoot })).stdout
        );
        assert.equal(allowStarRes.ok, true, `白名单应保留 ** 并放行深层文件: ${allowLine}`);
        assert.ok(allowStarRes.scopeCheck.allowlist.includes('src/**/*.js'));
      }
      await runGitAsync(['checkout', '--', 'src/sub/deep/mod.js'], regProj);

      // (3) 尾部斜杠 glob: src/*/ 与 src/**/
      writeTextFile(path.join(regProj, 'src/foo/bar.js'), 'export const b = 2;\n');
      writeTextFile(
        regPlanPath,
        '# Plan\n\n- **预计新增/修改的文件**： `src/*/`\n- **明确不触碰的既有文件/模块**： 无。\n\n- [ ] T1\n'
      );
      const trailingSingleRes = parseJsonStrict(
        (await runNodeAsync(specCheckBin, ['reg', '--check-scope', '--target', regProj, '--json'], { cwd: tmpRoot })).stdout
      );
      assert.equal(trailingSingleRes.ok, true, 'src/*/ 应放行 src/foo/bar.js');
      assert.deepEqual(trailingSingleRes.scopeCheck.forbidden, []);
      writeTextFile(path.join(regProj, 'src/app.js'), 'export const app = 2;\n');
      const trailingSingleRejectTop = parseJsonStrict(
        (await runNodeAsync(specCheckBin, ['reg', '--check-scope', '--target', regProj, '--json'], { cwd: tmpRoot, expectFailure: true })).stdout
      );
      assert.equal(trailingSingleRejectTop.ok, false, 'src/*/ 不得放行顶层文件 src/app.js');
      assert.ok(trailingSingleRejectTop.scopeCheck.outOfScopeFiles.includes('src/app.js'));
      await runGitAsync(['checkout', '--', 'src/app.js'], regProj);

      writeTextFile(path.join(regProj, 'src/sub/deep/mod.js'), 'export const m = 3;\n');
      writeTextFile(
        regPlanPath,
        '# Plan\n\n- **预计新增/修改的文件**： `src/**/`\n- **明确不触碰的既有文件/模块**： (无)。\n\n- [ ] T1\n'
      );
      const trailingDoubleRes = parseJsonStrict(
        (await runNodeAsync(specCheckBin, ['reg', '--check-scope', '--target', regProj, '--json'], { cwd: tmpRoot })).stdout
      );
      assert.equal(trailingDoubleRes.ok, true, 'src/**/ 应放行 src/foo/bar.js 与 src/sub/deep/mod.js');
      await runGitAsync(['checkout', '--', 'src/foo/bar.js', 'src/sub/deep/mod.js'], regProj);

      // (4) 独立 . 规则在干净工作区也必须明确报错阻断
      writeTextFile(regPlanPath, '# Plan\n\n- **预计新增/修改的文件**： `.`\n\n- [ ] T1\n');
      const dotRuleBlocked = parseJsonStrict(
        (await runNodeAsync(specCheckBin, ['reg', '--check-scope', '--target', regProj, '--json'], { cwd: tmpRoot, expectFailure: true })).stdout
      );
      assert.equal(dotRuleBlocked.ok, false, '独立 . 路径规则必须被拒绝');
      assert.ok(dotRuleBlocked.scopeCheck.errors.some((e) => e.includes('非法的范围路径规则')));

      // (5) 4 空格缩进围栏伪造拦截 + 跨围栏 HTML 注释不得吞掉真实白名单
      writeTextFile(
        regPlanPath,
        [
          '# Plan',
          '',
          '- 示例说明：',
          '    ```markdown',
          '    - **预计新增/修改的文件**： `src/fake4.js`',
          '    <!-- open comment in fence 1',
          '    ```',
          '',
          '### 预计新增/修改的文件',
          '以下文件会改动：',
          '- src/app.js，src/utils/helper.js',
          '',
          '### 明确不触碰的既有文件/模块',
          '- 无。',
          '',
          '```html',
          'close comment in fence 2 -->',
          '```',
          '',
          '- [ ] T1',
          '',
        ].join('\n')
      );
      writeTextFile(path.join(regProj, 'src/app.js'), 'export const app = 2;\n');
      writeTextFile(path.join(regProj, 'src/utils/helper.js'), 'export const h = 2;\n');
      const fenceAndCnRes = parseJsonStrict(
        (await runNodeAsync(specCheckBin, ['reg', '--check-scope', '--target', regProj, '--json'], { cwd: tmpRoot })).stdout
      );
      assert.equal(fenceAndCnRes.ok, true, '4 空格围栏与跨围栏注释不得破坏真实中文逗号白名单');
      assert.deepEqual(fenceAndCnRes.scopeCheck.allowlist, ['src/app.js', 'src/utils/helper.js']);
      assert.deepEqual(fenceAndCnRes.scopeCheck.forbidden, []);
      writeTextFile(path.join(regProj, 'src/fake4.js'), 'export const f = 1;\n');
      const fake4Blocked = parseJsonStrict(
        (await runNodeAsync(specCheckBin, ['reg', '--check-scope', '--target', regProj, '--json'], { cwd: tmpRoot, expectFailure: true })).stdout
      );
      assert.equal(fake4Blocked.ok, false, '4 空格缩进代码块内的伪造白名单不得生效');
      assert.ok(fake4Blocked.scopeCheck.outOfScopeFiles.includes('src/fake4.js'));
      fs.rmSync(path.join(regProj, 'src/fake4.js'));
      await runGitAsync(['checkout', '--', 'src/app.js', 'src/utils/helper.js'], regProj);

      // (6) 反引号路径 + 外部待补充混合行必须被占位符门禁阻断
      writeTextFile(
        regPlanPath,
        '# Plan\n\n- **预计新增/修改的文件**：\n  - `src/app.js`（待补充）\n\n- [ ] T1\n'
      );
      const mixedPlaceholderBlocked = parseJsonStrict(
        (await runNodeAsync(specCheckBin, ['reg', '--check-scope', '--target', regProj, '--json'], { cwd: tmpRoot, expectFailure: true })).stdout
      );
      assert.equal(mixedPlaceholderBlocked.ok, false, '反引号路径附带（待补充）必须被占位符拦截');
      assert.ok(mixedPlaceholderBlocked.scopeCheck.errors.some((e) => e.includes('占位符')));
    });
  });

  it('Step 14 (14i - M2 Regression): init-milestone baseCommit auto-backtrack after checkpoint save & update-task --files', async () => {
    await withTempDir('dck-step14i-', async (tmpRoot) => {
      const autoBaseProj = path.join(tmpRoot, 'scope-auto-base');
      writeTextFile(path.join(autoBaseProj, 'src/app.js'), 'export const app = 1;\n');
      writeTextFile(path.join(autoBaseProj, 'src/utils/helper.js'), 'export const h = 1;\n');
      await bootstrapRepoAsync(autoBaseProj, ['codex']);
      writeTextFile(
        path.join(autoBaseProj, 'specs/active/auto-base/plan.md'),
        '# Plan\n\n- **预计新增/修改的文件**： `src/app.js`\n- **明确不触碰的既有文件/模块**： (无)\n\n- [ ] T1\n'
      );
      await runGitAsync(['init', '-b', 'main'], autoBaseProj);
      await runGitAsync(['config', 'user.name', 'Scope Tester'], autoBaseProj);
      await runGitAsync(['config', 'user.email', 'scope@local'], autoBaseProj);
      await runGitAsync(['add', '-A'], autoBaseProj);
      await runGitAsync(['commit', '-m', 'init auto-base'], autoBaseProj);
      const baselineCommit = (await runGitAsync(['rev-parse', 'HEAD'], autoBaseProj)).stdout.trim();

      const initAutoRes = parseJsonStrict(
        (
          await runToolAsync(autoBaseProj, 'progress.mjs', [
            'init-milestone',
            '--slug', 'auto-base',
            '--id', 'M1',
            '--title', '自动基准回溯测试',
            '--tasks-json', JSON.stringify([{ id: 'T1', title: '修改 app.js', wave: 1 }]),
            '--json',
          ])
        ).stdout
      );
      assert.equal(initAutoRes.baseCommit, baselineCommit, 'init-milestone 必须记录当前 HEAD 为 baseCommit');

      // 提交白名单内改动后，工作区变干净，不传 --base 也必须回溯到 baseCommit 校验
      writeTextFile(path.join(autoBaseProj, 'src/app.js'), 'export const app = 2;\n');
      await runToolAsync(autoBaseProj, 'checkpoint.mjs', ['save', 'wave 1 in scope', '--json']);
      assert.equal((await runGitAsync(['status', '--porcelain'], autoBaseProj)).stdout.trim(), '');
      const autoBasePass = parseJsonStrict(
        (await runToolAsync(autoBaseProj, 'spec-check.mjs', ['auto-base', '--check-scope', '--json'])).stdout
      );
      assert.equal(autoBasePass.ok, true);
      assert.equal(autoBasePass.scopeCheck.scopeBaseSource, 'milestone-progress');
      assert.equal(autoBasePass.scopeCheck.baseRef, baselineCommit);
      assert.ok(autoBasePass.scopeCheck.checkedFiles.includes('src/app.js'));

      // 再提交一个白名单外文件，不传 --base 仍必须拦截越界文件
      writeTextFile(path.join(autoBaseProj, 'src/utils/helper.js'), 'export const h = 2;\n');
      await runToolAsync(autoBaseProj, 'checkpoint.mjs', ['save', 'wave 2 out of scope', '--json']);
      const autoBaseFail = parseJsonStrict(
        (await runToolAsync(autoBaseProj, 'spec-check.mjs', ['auto-base', '--check-scope', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(autoBaseFail.ok, false, 'commit 后工作区干净时 --check-scope 自动回溯 baseCommit 仍必须拦截越界文件');
      assert.equal(autoBaseFail.scopeCheck.scopeBaseSource, 'milestone-progress');
      assert.ok(autoBaseFail.scopeCheck.outOfScopeFiles.includes('src/utils/helper.js'));

      // update-task --files 支持逗号分隔与 JSON 数组并落盘 milestone-progress.json
      const updCsvRes = parseJsonStrict(
        (
          await runToolAsync(autoBaseProj, 'progress.mjs', [
            'update-task', '--slug', 'auto-base', '--id', 'T1', '--status', 'done', '--files', 'src/app.js, tests/app.test.mjs', '--json',
          ])
        ).stdout
      );
      assert.deepEqual(updCsvRes.task.files, ['src/app.js', 'tests/app.test.mjs']);
      const updJsonRes = parseJsonStrict(
        (
          await runToolAsync(autoBaseProj, 'progress.mjs', [
            'update-task', '--slug', 'auto-base', '--id', 'T1', '--status', 'done', '--files', '["./src/app.js","src\\\\extra.js"]', '--json',
          ])
        ).stdout
      );
      assert.deepEqual(updJsonRes.task.files, ['src/app.js', 'src/extra.js']);
      const mpSaved = parseJsonStrict(readTextFile(path.join(autoBaseProj, '.dev-coach/milestone-progress.json')));
      assert.deepEqual(mpSaved.tasks[0].files, ['src/app.js', 'src/extra.js']);
    });
  });
});
