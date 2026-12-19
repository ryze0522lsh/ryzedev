import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  assertDoctorFlaggedIssue,
  bootstrapRepoAsync,
  createGitRepoAsync,
  httpRequest,
  normLf,
  parseFrontmatter,
  parseJsonStrict,
  readTextFile,
  runGitAsync,
  runToolAsync,
  runToolRaw,
  withBoardServer,
  withTempDir,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';
import { stripAdapterCheatSheet } from '../../kit/tools/lib/host-render.mjs';

const normFsPath = (p) => {
  const rp = fs.realpathSync(p);
  return process.platform === 'win32' ? rp.toLowerCase() : rp;
};

describe('Progress & Worktree Suite', { concurrency: 3 }, () => {
  it('Step 11 (11a-11c): Multi-session milestone isolation, checkpoint exclusion & Git Worktree create/list/remove', async () => {
    await withTempDir('dck-step11abc-', async (wtParent) => {
      const wtProj = path.join(wtParent, 'main-proj');
      writeTextFile(path.join(wtProj, 'src/index.js'), 'export const ready = true;\n');
      writeTextFile(path.join(wtProj, 'specs/active/feat-alpha/brief.md'), '# Alpha\n\n- 状态: 已确认\n');

      await bootstrapRepoAsync(wtProj, ['cursor', 'codex']);
      await runToolAsync(wtProj, 'progress.mjs', [
        'init-config', '--mode', 'managed', '--category', 'non-ui', '--project-name', 'MultiSess', '--project-type', 'new', '--json',
      ]);

      // 11a. 多里程碑文件隔离
      await runToolAsync(wtProj, 'progress.mjs', [
        'init-milestone', '--slug', 'feat-alpha', '--id', 'M1', '--title', 'Alpha', '--tasks-json', '[{"id":"T1","title":"Alpha task","wave":1}]', '--json',
      ]);
      await runToolAsync(wtProj, 'progress.mjs', [
        'init-milestone', '--slug', 'feat-beta', '--id', 'M2', '--title', 'Beta', '--tasks-json', '[{"id":"T1","title":"Beta task","wave":1}]', '--json',
      ]);
      const alphaFile = path.join(wtProj, '.dev-coach/milestones/feat-alpha.json');
      const betaFile = path.join(wtProj, '.dev-coach/milestones/feat-beta.json');
      const primaryFile = path.join(wtProj, '.dev-coach/milestone-progress.json');
      assert.ok(fs.existsSync(alphaFile), '缺少 .dev-coach/milestones/feat-alpha.json');
      assert.ok(fs.existsSync(betaFile), '缺少 .dev-coach/milestones/feat-beta.json');
      assert.equal(parseJsonStrict(readTextFile(primaryFile)).slug, 'feat-beta');

      await runToolAsync(wtProj, 'progress.mjs', [
        'update-task', '--slug', 'feat-alpha', '--id', 'T1', '--status', 'done', '--json',
      ]);
      const alphaAfterDone = parseJsonStrict(readTextFile(alphaFile));
      const primaryAfterAlphaDone = parseJsonStrict(readTextFile(primaryFile));
      assert.equal(alphaAfterDone.status, 'completed');
      assert.equal(alphaAfterDone.completionPercent, 100);
      assert.equal(primaryAfterAlphaDone.slug, 'feat-beta');
      assert.equal(primaryAfterAlphaDone.status, 'planned');
      assert.equal(primaryAfterAlphaDone.completionPercent, 0);

      await runToolAsync(wtProj, 'progress.mjs', [
        'update-task', '--slug', 'feat-beta', '--id', 'T1', '--status', 'in_progress', '--json',
      ]);
      assert.equal(parseJsonStrict(readTextFile(betaFile)).status, 'in_progress');

      const listMilestonesRes = parseJsonStrict((await runToolAsync(wtProj, 'progress.mjs', ['list-milestones', '--json'])).stdout);
      assert.equal(listMilestonesRes.ok, true);
      assert.equal(listMilestonesRes.currentSlug, 'feat-beta');
      assert.equal(listMilestonesRes.milestones.length, 2);

      const switchRes = parseJsonStrict(
        (await runToolAsync(wtProj, 'progress.mjs', ['switch-milestone', '--slug', 'feat-alpha', '--json'])).stdout
      );
      assert.equal(switchRes.ok, true);
      assert.equal(switchRes.switchedTo, 'feat-alpha');

      const statusAfterSwitch = parseJsonStrict((await runToolAsync(wtProj, 'progress.mjs', ['status', '--json'])).stdout);
      assert.equal(statusAfterSwitch.slug, 'feat-alpha');
      assert.ok(
        statusAfterSwitch.otherInProgressMilestones.some((m) => m.slug === 'feat-beta'),
        'status --json 应提示其他进行中里程碑 feat-beta'
      );

      // 11b. checkpoint.mjs save 排除 .dev-coach/milestones/
      const cpSaveRes = parseJsonStrict(
        (await runToolAsync(wtProj, 'checkpoint.mjs', ['save', 'Init multi-session baseline', '--json'])).stdout
      );
      assert.equal(cpSaveRes.id, 'devcoach-cp-001');
      assert.equal(cpSaveRes.tag, 'devcoach-cp-001');
      assert.equal(
        (
          await runGitAsync(
            [
              'ls-files',
              '--',
              '.dev-coach/milestones/',
              '.dev-coach/milestone-progress.json',
              '.dev-coach/config.json',
              '.dev-coach/checkpoints.json',
            ],
            wtProj
          )
        ).stdout.trim(),
        '',
        'checkpoint.mjs save 不得把 .dev-coach/milestones/ 或运行态文件纳入 Git 追踪'
      );
      assert.ok(fs.existsSync(alphaFile) && fs.existsSync(betaFile), 'checkpoint.mjs save 后里程碑进度文件必须保留在磁盘');

      // 11c. worktree.mjs create / list / 脏工作树 remove 拒绝 / --force --delete-branch 彻底清理
      writeTextFile(path.join(wtProj, 'specs/active/feat-beta/brief.md'), '# Beta\n\n- 状态: 已确认\n');
      writeTextFile(path.join(wtProj, 'specs/active/feat-beta/plan.md'), '# Beta Plan\n\n- T1: Beta task\n');
      const wtCreateRes = parseJsonStrict(
        (await runToolAsync(wtProj, 'worktree.mjs', ['create', '--slug', 'feat-beta', '--json'])).stdout
      );
      assert.equal(wtCreateRes.ok, true);
      assert.equal(wtCreateRes.action, 'create');
      assert.equal(wtCreateRes.slug, 'feat-beta');
      assert.equal(wtCreateRes.branch, 'devcoach/feat-feat-beta');
      assert.equal(wtCreateRes.copiedActiveSpec, true);
      assert.ok(fs.existsSync(wtCreateRes.worktreeDir), 'worktree 目录必须创建成功');
      assert.ok(fs.existsSync(path.join(wtCreateRes.worktreeDir, 'specs/active/feat-beta/brief.md')));
      assert.ok(fs.existsSync(path.join(wtCreateRes.worktreeDir, 'specs/active/feat-beta/plan.md')));
      assert.ok(fs.existsSync(path.join(wtCreateRes.worktreeDir, '.dev-coach/scripts/progress.mjs')));
      assert.ok(normFsPath(wtCreateRes.worktreeDir).startsWith(normFsPath(wtParent)), '新建 worktree 必须位于隔离测试父目录下');

      const wtListRes = parseJsonStrict((await runToolAsync(wtProj, 'worktree.mjs', ['list', '--json'])).stdout);
      assert.equal(wtListRes.ok, true);
      assert.equal(wtListRes.worktrees.length, 2);
      const betaWtEntry = wtListRes.worktrees.find((w) => w.branch === 'devcoach/feat-feat-beta');
      assert.ok(betaWtEntry, 'worktree list 应包含 devcoach/feat-feat-beta');
      assert.equal(normFsPath(betaWtEntry.dir), normFsPath(wtCreateRes.worktreeDir));

      writeTextFile(path.join(wtCreateRes.worktreeDir, 'src/dirty-wt.js'), 'export const dirty = true;\n');
      const wtRemoveRejectRes = parseJsonStrict(
        (await runToolAsync(wtProj, 'worktree.mjs', ['remove', '--slug', 'feat-beta', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(wtRemoveRejectRes.ok, false);
      assert.ok(wtRemoveRejectRes.error.includes('未提交改动'), '脏工作树 remove 必须被拦截并提示未提交改动');
      assert.ok(fs.existsSync(wtCreateRes.worktreeDir), '被拦截的 worktree 目录不得被删除');

      const wtRemoveForceRes = parseJsonStrict(
        (await runToolAsync(wtProj, 'worktree.mjs', ['remove', '--slug', 'feat-beta', '--force', '--delete-branch', '--json'])).stdout
      );
      assert.equal(wtRemoveForceRes.ok, true);
      assert.equal(wtRemoveForceRes.action, 'remove');
      assert.equal(wtRemoveForceRes.deletedBranch, true);
      assert.equal(wtRemoveForceRes.forced, true);
      assert.ok(!fs.existsSync(wtCreateRes.worktreeDir), '强制移除后 worktree 目录应已删除');

      const wtListAfterRemove = parseJsonStrict((await runToolAsync(wtProj, 'worktree.mjs', ['list', '--json'])).stdout);
      assert.equal(wtListAfterRemove.worktrees.length, 1);
      assert.equal(
        (await runGitAsync(['branch', '--list', 'devcoach/feat-feat-beta'], wtProj)).stdout.trim(),
        '',
        'devcoach/feat-feat-beta 分支应已删除'
      );
    });
  });

  it('Step 11 (11d): Adversarial boundaries — invalid/empty --slug, dangling lock self-heal, file --dir & suffix collision', async () => {
    await withTempDir('dck-step11d-', async (wtParent) => {
      const wtProj = await createGitRepoAsync(path.join(wtParent, 'main-proj'), { 'src/index.js': 'export const ok = 1;\n' });
      await bootstrapRepoAsync(wtProj, ['cursor', 'codex']);
      await runToolAsync(wtProj, 'progress.mjs', [
        'init-milestone', '--slug', 'feat-alpha', '--id', 'M1', '--title', 'Alpha', '--tasks-json', '[{"id":"T1","title":"Alpha task","wave":1}]', '--json',
      ]);
      const alphaFile = path.join(wtProj, '.dev-coach/milestones/feat-alpha.json');

      for (const badSlug of ['.', '..', '-bad', 'a..b', 'foo.']) {
        const badInit = parseJsonStrict(
          (await runToolAsync(wtProj, 'progress.mjs', ['init-milestone', '--slug', badSlug, '--id', 'M9', '--title', 'Bad', '--json'], { expectFailure: true })).stdout
        );
        assert.equal(badInit.ok, false, `progress init-milestone 应拒绝非法 slug: ${badSlug}`);

        const badWt = parseJsonStrict(
          (await runToolAsync(wtProj, 'worktree.mjs', ['create', `--slug=${badSlug}`, '--json'], { expectFailure: true })).stdout
        );
        assert.equal(badWt.ok, false, `worktree create 应拒绝非法 slug: ${badSlug}`);

        const badSpec = parseJsonStrict(
          (await runToolAsync(wtProj, 'spec-check.mjs', [badSlug, '--json'], { expectFailure: true })).stdout
        );
        assert.equal(badSpec.ok, false, `spec-check 应拒绝非法 slug: ${badSlug}`);
      }

      // 空白或空字符串 --slug 不得静默回退修改主里程碑
      const beforeWhitespaceAlpha = parseJsonStrict(readTextFile(alphaFile));
      const wsUpdate = parseJsonStrict(
        (await runToolAsync(wtProj, 'progress.mjs', ['update-task', '--slug', '   ', '--id', 'T1', '--status', 'planned', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(wsUpdate.ok, false, 'update-task --slug "   " 必须报错而非静默回退');
      const wsStatus = parseJsonStrict(
        (await runToolAsync(wtProj, 'progress.mjs', ['status', '--slug', '', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(wsStatus.ok, false, 'status --slug "" 必须报错而非静默回退');
      const wsSwitch = parseJsonStrict(
        (await runToolAsync(wtProj, 'progress.mjs', ['switch-milestone', '--slug', '   ', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(wsSwitch.ok, false, 'switch-milestone --slug "   " 必须报错');
      assert.equal(parseJsonStrict(readTextFile(alphaFile)).status, beforeWhitespaceAlpha.status);

      // 悬空符号链接/目录联接状态锁自愈（T5-BUG-5）
      const lockPath = path.join(wtProj, '.dev-coach', '.state.lock');
      const danglingLockTarget = path.join(wtProj, 'nonexistent-lock-target');
      if (process.platform === 'win32') {
        fs.symlinkSync(danglingLockTarget, lockPath, 'junction');
      } else {
        fs.symlinkSync(danglingLockTarget, lockPath, 'file');
      }
      const lockRecoverRes = parseJsonStrict(
        (await runToolAsync(wtProj, 'progress.mjs', ['update-task', '--slug', 'feat-alpha', '--id', 'T1', '--status', 'done', '--json'])).stdout
      );
      assert.equal(lockRecoverRes.ok, true, '存在悬空状态锁符号链接/联接时 progress.mjs 应自愈并完成更新');

      // worktree create --dir 指向已存在普通文件应返回明确中文错误（而非 ENOTDIR）
      const existingFileTarget = path.join(wtParent, 'occupied-file.txt');
      writeTextFile(existingFileTarget, 'occupied\n');
      const fileDirWtRes = parseJsonStrict(
        (await runToolAsync(wtProj, 'worktree.mjs', ['create', '--slug', 'file-dir-case', '--dir', existingFileTarget, '--json'], { expectFailure: true })).stdout
      );
      assert.equal(fileDirWtRes.ok, false);
      assert.ok(
        fileDirWtRes.error.includes('不是目录'),
        `worktree create --dir 为文件时应报明确提示，实际: ${fileDirWtRes.error}`
      );

      // worktree remove --slug 后缀碰撞防护
      const suffixParent = path.join(wtParent, 'wt-suffix-e2e');
      const suffixMain = await createGitRepoAsync(path.join(suffixParent, 'proj-alpha'), { 'index.js': 'export const a = 1;\n' });
      await bootstrapRepoAsync(suffixMain, ['cursor', 'codex']);

      const fooBarCreate = parseJsonStrict(
        (await runToolAsync(suffixMain, 'worktree.mjs', ['create', '--slug', 'foo-bar', '--branch', 'custom/fb', '--json'])).stdout
      );
      assert.equal(fooBarCreate.ok, true);
      const removeAlphaRes = parseJsonStrict(
        (await runToolAsync(suffixMain, 'worktree.mjs', ['remove', '--slug', 'alpha', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(removeAlphaRes.ok, false, 'remove --slug alpha 不得误命中主目录 proj-alpha');
      const removeBarRes = parseJsonStrict(
        (await runToolAsync(suffixMain, 'worktree.mjs', ['remove', '--slug', 'bar', '--force', '--delete-branch', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(removeBarRes.ok, false, 'remove --slug bar 不得按 endsWith 误删 proj-alpha-foo-bar');
      assert.ok(fs.existsSync(fooBarCreate.worktreeDir), 'proj-alpha-foo-bar 必须保持完好');
      assert.ok((await runGitAsync(['branch', '--list', 'custom/fb'], suffixMain)).stdout.includes('custom/fb'), 'custom/fb 分支不得被误删');

      const removeFooBarRes = parseJsonStrict(
        (await runToolAsync(suffixMain, 'worktree.mjs', ['remove', '--slug', 'foo-bar', '--force', '--delete-branch', '--json'])).stdout
      );
      assert.equal(removeFooBarRes.ok, true);
    });
  });

  it('T1-F4-01..05: coach-manager parity, .codex/config.toml nesting & 03-spec-apply/08-subagent-dispatch routing', async () => {
    await withTempDir('dck-t1f4-', async (tmp) => {
      // T1-F4-01
      const cProj = await createGitRepoAsync(path.join(tmp, 'c-proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(cProj, ['cursor']);
      const mgrPath = path.join(cProj, '.cursor', 'agents', 'coach-manager.md');
      assert.ok(fs.existsSync(mgrPath), 'Missing .cursor/agents/coach-manager.md');
      const { fm, body } = parseFrontmatter(readTextFile(mgrPath));
      assert.match(fm, /^name:\s*coach-manager\s*$/m);
      assert.match(fm, /^description:\s*\S+/m);
      assert.match(fm, /^readonly:\s*false\s*$/m);
      assert.ok(body.includes('Task'), 'Cursor coach-manager must describe Task delegation');

      // T1-F4-02 & T1-F4-03
      const xProj = await createGitRepoAsync(path.join(tmp, 'x-proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(xProj, ['codex']);
      for (const role of ['coach-manager', 'coach-explorer', 'coach-worker', 'coach-verifier']) {
        const p = path.join(xProj, '.codex', 'agents', `${role}.toml`);
        assert.ok(fs.existsSync(p), `Missing .codex/agents/${role}.toml`);
        assert.ok(readTextFile(p).includes('developer_instructions'), `${role}.toml missing developer_instructions`);
      }
      const cfg = readTextFile(path.join(xProj, '.codex', 'config.toml'));
      assert.match(cfg, /approval_policy\s*=\s*["']on-request["']/);
      assert.match(cfg, /sandbox_mode\s*=\s*["']workspace-write["']/);
      assert.match(cfg, /multi_agent_v2\s*=\s*true/);
      assert.match(cfg, /max_depth\s*=\s*2\b/);
      assert.match(cfg, /max_concurrent_threads_per_session\s*=\s*6\b/);
      assert.match(cfg, /config_file\s*=\s*["']agents\/coach-manager\.toml["']/);
      for (const sec of [
        '[agents.coach-manager]',
        '[agents.coach-explorer]',
        '[agents.coach-worker]',
        '[agents.coach-verifier]',
      ]) {
        assert.ok(cfg.includes(sec), `.codex/config.toml missing ${sec}`);
      }

      // T1-F4-04 & T1-F4-05
      const dualProj = await createGitRepoAsync(path.join(tmp, 'dual-proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(dualProj, ['cursor', 'codex']);
      const cursorMgr = readTextFile(path.join(dualProj, '.cursor', 'agents', 'coach-manager.md'));
      const codexMgr = readTextFile(path.join(dualProj, '.codex', 'agents', 'coach-manager.toml'));
      for (const [label, text] of [
        ['Cursor coach-manager.md', cursorMgr],
        ['Codex coach-manager.toml', codexMgr],
      ]) {
        assert.ok(/波次|wave/i.test(text), `${label} missing wave orchestration`);
        assert.ok(/TDD|测试先行/i.test(text), `${label} missing TDD discipline`);
        assert.ok(text.includes('checkpoint'), `${label} missing checkpointing`);
        assert.ok(/3\s*轮|熔断/.test(text), `${label} missing 3-round breaker`);
        assert.ok(text.includes('progress.mjs'), `${label} missing progress.mjs sync`);
        assert.ok(/降级|扁平|fallback/i.test(text), `${label} missing flat fallback guidance`);
        for (const workerRole of ['coach-explorer', 'coach-worker', 'coach-verifier']) {
          assert.ok(text.includes(workerRole), `${label} missing worker role reference: ${workerRole}`);
        }
      }
      for (const skill of ['03-spec-apply', '08-subagent-dispatch']) {
        const cText = normLf(readTextFile(path.join(dualProj, '.cursor', 'skills', skill, 'SKILL.md')));
        const xText = normLf(readTextFile(path.join(dualProj, '.codex', 'skills', skill, 'SKILL.md')));
        assert.equal(
          normLf(stripAdapterCheatSheet(cText)),
          normLf(stripAdapterCheatSheet(xText)),
          `${skill} Cursor/Codex core body parity`
        );
        assert.ok(cText.includes('Cursor 速查') && cText.includes('/dc-init'), `${skill} Cursor missing cheat sheet`);
        assert.ok(xText.includes('Codex CLI 速查') && xText.includes('$dc-init'), `${skill} Codex missing cheat sheet`);
        assert.ok(cText.includes('coach-manager'), `${skill} must route to coach-manager`);
        assert.ok(/降级|扁平|fallback/i.test(cText), `${skill} must describe flat fallback`);
      }
      const applySkill = readTextFile(path.join(dualProj, '.cursor', 'skills', '03-spec-apply', 'SKILL.md'));
      assert.ok(applySkill.includes('spec-check.mjs'), '03-spec-apply must enforce spec-check.mjs');
      assert.ok(/主会话|清爽|精简/.test(applySkill), '03-spec-apply must protect main chat cleanliness');
    });
  });

  it('T1-F5-01..03: progress.mjs init-milestone, update-task completionPercent, subagent, checkpoint, alert & status', async () => {
    await withTempDir('dck-t1f5-', async (tmp) => {
      // T1-F5-01
      const p1 = await createGitRepoAsync(path.join(tmp, 'p1'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(p1, ['cursor', 'codex']);
      const tasks = JSON.stringify([
        { id: 'T1', title: 'Setup DB', wave: 1, files: ['src/db.js'] },
        { id: 'T2', title: 'Add API', wave: 2, files: ['src/api.js'] },
      ]);
      parseJsonStrict(
        (
          await runToolAsync(p1, 'progress.mjs', [
            'init-milestone', '--slug', 'demo-app', '--id', 'M1', '--title', 'Core MVP', '--mode', 'manager-nested', '--waves', '2', '--tasks-json', tasks, '--json',
          ])
        ).stdout,
        'init-milestone'
      );
      const mpPath = path.join(p1, '.dev-coach', 'milestone-progress.json');
      assert.ok(fs.existsSync(mpPath), 'Missing .dev-coach/milestone-progress.json');
      const mp1 = parseJsonStrict(readTextFile(mpPath), 'milestone-progress.json');
      assert.equal(mp1.version, 1);
      assert.equal(mp1.slug, 'demo-app');
      assert.equal(mp1.milestoneId, 'M1');
      assert.equal(mp1.milestoneTitle, 'Core MVP');
      assert.equal(mp1.executionMode, 'manager-nested');
      assert.equal(mp1.totalWaves, 2);
      assert.equal(mp1.completionPercent, 0);
      assert.equal(mp1.tasks.length, 2);
      assert.ok(Array.isArray(mp1.subagents));
      assert.ok(Array.isArray(mp1.checkpoints));
      assert.ok(Array.isArray(mp1.alerts));

      // T1-F5-02
      const p2 = await createGitRepoAsync(path.join(tmp, 'p2'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(p2, ['cursor', 'codex']);
      await runToolAsync(p2, 'progress.mjs', [
        'init-milestone', '--slug', 'calc-app', '--id', 'M1', '--title', 'Calc', '--waves', '1',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'A', wave: 1 }, { id: 'T2', title: 'B', wave: 1 }]), '--json',
      ]);
      await runToolAsync(p2, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'in_progress', '--owner', 'coach-worker', '--wave', '1', '--json']);
      let mp2 = parseJsonStrict(readTextFile(path.join(p2, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp2.completionPercent, 0);
      assert.equal(mp2.tasks.find((t) => t.id === 'T1').status, 'in_progress');
      assert.equal(mp2.tasks.find((t) => t.id === 'T1').owner, 'coach-worker');

      await runToolAsync(p2, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--notes', 'unit tests green', '--json']);
      mp2 = parseJsonStrict(readTextFile(path.join(p2, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp2.completionPercent, 50);

      await runToolAsync(p2, 'progress.mjs', ['update-task', '--id', 'T2', '--status', 'done', '--json']);
      mp2 = parseJsonStrict(readTextFile(path.join(p2, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp2.completionPercent, 100);

      // T1-F5-03
      const p3 = await createGitRepoAsync(path.join(tmp, 'p3'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(p3, ['cursor', 'codex']);
      await runToolAsync(p3, 'progress.mjs', [
        'init-milestone', '--slug', 'obs-app', '--id', 'M1', '--title', 'Obs', '--waves', '1',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Build', wave: 1 }]), '--json',
      ]);
      await runToolAsync(p3, 'progress.mjs', ['subagent', '--id', 'sa-worker-1', '--role', 'coach-worker', '--status', 'running', '--task-id', 'T1', '--json']);
      await runToolAsync(p3, 'progress.mjs', ['checkpoint', '--label', 'T1 green', '--task-id', 'T1', '--json']);
      await runToolAsync(p3, 'progress.mjs', ['alert', '--level', 'warn', '--message', 'slow test run', '--json']);

      const status = parseJsonStrict((await runToolAsync(p3, 'progress.mjs', ['status', '--json'])).stdout, 'progress.mjs status --json');
      const mp3 = status.milestoneProgress && typeof status.milestoneProgress === 'object' ? status.milestoneProgress : status;
      assert.ok(mp3.subagents.some((s) => s.id === 'sa-worker-1' && s.role === 'coach-worker' && s.status === 'running'));
      assert.ok(mp3.checkpoints.some((c) => c.label === 'T1 green' && c.taskId === 'T1'));
      assert.ok(mp3.alerts.some((a) => a.level === 'warn' && a.message === 'slow test run'));
    });
  });

  it('T2-F4-01..05: F4 boundaries — max_depth, threads < 6, flat-fallback, breaker alert & invalid subagent', async () => {
    await withTempDir('dck-t2f4-', async (tmp) => {
      // T2-F4-01 & T2-F4-02
      const p1 = await createGitRepoAsync(path.join(tmp, 'p1'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(p1, ['codex']);
      await runToolAsync(p1, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);
      const tomlPath1 = path.join(p1, '.codex', 'config.toml');
      const patched1 = readTextFile(tomlPath1).replace(/max_depth\s*=\s*\d+/, 'max_depth = 1');
      assert.ok(patched1.includes('max_depth = 1'));
      writeTextFile(tomlPath1, patched1);
      assertDoctorFlaggedIssue(runToolRaw(p1, 'doctor.mjs', ['--json']), ['max_depth'], { expectCodexNestingNotReady: true });

      const p2 = await createGitRepoAsync(path.join(tmp, 'p2'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(p2, ['codex']);
      await runToolAsync(p2, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);
      const tomlPath2 = path.join(p2, '.codex', 'config.toml');
      const patched2 = readTextFile(tomlPath2).replace(/max_concurrent_threads_per_session\s*=\s*\d+/, 'max_concurrent_threads_per_session = 3');
      assert.ok(patched2.includes('max_concurrent_threads_per_session = 3'));
      writeTextFile(tomlPath2, patched2);
      assertDoctorFlaggedIssue(runToolRaw(p2, 'doctor.mjs', ['--json']), ['max_concurrent_threads_per_session'], { expectCodexNestingNotReady: true });

      // T2-F4-03, T2-F4-04, T2-F4-05
      const p3 = await createGitRepoAsync(path.join(tmp, 'p3'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(p3, ['cursor', 'codex']);
      await runToolAsync(p3, 'progress.mjs', [
        'init-milestone',
        '--slug', 'cli-host',
        '--id', 'M1',
        '--title', 'Fallback Run',
        '--mode', 'flat-fallback',
        '--fallback-reason', 'Cursor CLI lacks nested Task',
        '--waves', '1',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Core', wave: 1 }]),
        '--json',
      ]);
      const st3 = parseJsonStrict((await runToolAsync(p3, 'progress.mjs', ['status', '--json'])).stdout);
      const mp3 = st3.milestoneProgress && typeof st3.milestoneProgress === 'object' ? st3.milestoneProgress : st3;
      assert.equal(mp3.executionMode, 'flat-fallback');
      assert.equal(mp3.fallbackReason, 'Cursor CLI lacks nested Task');

      await runToolAsync(p3, 'progress.mjs', ['alert', '--level', 'breaker', '--message', '3 rounds failed on T1', '--json']);
      const st4 = parseJsonStrict((await runToolAsync(p3, 'progress.mjs', ['status', '--json'])).stdout);
      const mp4 = st4.milestoneProgress && typeof st4.milestoneProgress === 'object' ? st4.milestoneProgress : st4;
      assert.ok(mp4.alerts.some((a) => a.level === 'breaker' && a.message === '3 rounds failed on T1'));

      await runToolAsync(p3, 'progress.mjs', ['subagent', '--id', 's1', '--role', 'unknown-role', '--status', 'running'], { expectFailure: true });
      await runToolAsync(p3, 'progress.mjs', ['subagent', '--id', 's1', '--role', 'coach-worker', '--status', 'crashed'], { expectFailure: true });
    });
  });

  it('T2-F5-01..03: F5 boundaries — 0 tasks completionPercent=0, 3 tasks=100, blocked task keeps notes', async () => {
    await withTempDir('dck-t2f5-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      // T2-F5-01
      await runToolAsync(proj, 'progress.mjs', ['init-milestone', '--slug', 'empty-tasks', '--id', 'M1', '--title', 'Empty', '--tasks-json', '[]', '--json']);
      let mp = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp.completionPercent, 0);
      assert.ok(Number.isFinite(mp.completionPercent));

      // T2-F5-02
      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'three-tasks',
        '--id', 'M1',
        '--title', 'Three',
        '--tasks-json', JSON.stringify([
          { id: 'T1', title: '1', wave: 1 },
          { id: 'T2', title: '2', wave: 1 },
          { id: 'T3', title: '3', wave: 2 },
        ]),
        '--json',
      ]);
      for (const id of ['T1', 'T2', 'T3']) {
        await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', id, '--status', 'done', '--json']);
      }
      mp = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp.completionPercent, 100);

      // T2-F5-03
      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'blk',
        '--id', 'M1',
        '--title', 'Blocked',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: '1', wave: 1 }, { id: 'T2', title: '2', wave: 1 }]),
        '--json',
      ]);
      await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T2', '--status', 'blocked', '--notes', 'missing env', '--json']);
      mp = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp.completionPercent, 50);
      const t2 = mp.tasks.find((t) => t.id === 'T2');
      assert.equal(t2.status, 'blocked');
      assert.equal(t2.notes, 'missing env');
    });
  });

  it('T5-01: Concurrent progress.mjs updates (10x update-task + 5x subagent + 5x checkpoint) preserve all state', async () => {
    await withTempDir('dck-t501-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# concurrent\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      const tasks = Array.from({ length: 10 }, (_, idx) => ({
        id: `T${idx + 1}`,
        title: `Concurrent task ${idx + 1}`,
        wave: 1,
      }));
      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'concurrent-m1',
        '--id', 'M1',
        '--title', 'Concurrency Hardening',
        '--waves', '1',
        '--tasks-json', JSON.stringify(tasks),
        '--json',
      ]);

      const jobs = [];
      for (let i = 1; i <= 10; i += 1) {
        jobs.push(runToolAsync(proj, 'progress.mjs', ['update-task', '--id', `T${i}`, '--status', 'done', '--json']));
      }
      for (let i = 1; i <= 5; i += 1) {
        jobs.push(
          runToolAsync(proj, 'progress.mjs', [
            'subagent', '--id', `wk-${i}`, '--role', 'coach-worker', '--status', 'completed', '--task-id', `T${i}`, '--json',
          ])
        );
        jobs.push(
          runToolAsync(proj, 'progress.mjs', ['checkpoint', '--label', `cp-${i}`, '--task-id', `T${i}`, '--json'])
        );
      }

      const outcomes = await Promise.all(jobs);
      for (const out of outcomes) {
        assert.equal(out.status, 0, `Concurrent progress.mjs failed: ${out.combined}`);
        const parsed = parseJsonStrict(out.stdout, 'concurrent progress.mjs');
        assert.equal(parsed.ok, true);
      }

      const st = parseJsonStrict((await runToolAsync(proj, 'progress.mjs', ['status', '--json'])).stdout, 'final concurrent status');
      const doneCount = st.tasks.filter((t) => t && t.status === 'done').length;
      assert.equal(doneCount, 10, `Expected 10/10 done tasks, got ${doneCount}`);
      assert.equal(st.completionPercent, 100);
      assert.equal(st.subagents.length, 5, `Expected 5 subagents, got ${st.subagents.length}`);
      assert.equal(st.checkpoints.length, 5, `Expected 5 checkpoints, got ${st.checkpoints.length}`);
    });
  });

  it('T5-05: progress.mjs rejects array/corrupt config pollution, enforces wave bounds & board.mjs clamps non-positive wave values', async () => {
    await withTempDir('dck-t505-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# sanitize\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      // 1. Array config.json treated as non-existent
      const cfgPath = path.join(proj, '.dev-coach', 'config.json');
      writeTextFile(cfgPath, '[1, 2, 3]\n');
      const arrRes = parseJsonStrict((await runToolAsync(proj, 'progress.mjs', ['get-config', '--json'])).stdout, 'array config');
      assert.equal(arrRes.exists, false);
      assert.equal(Object.prototype.hasOwnProperty.call(arrRes, '0'), false);

      // 2. Corrupt enum/number fields sanitized in get-config & init-config
      writeTextFile(
        cfgPath,
        JSON.stringify({
          mode: 'bogus',
          projectCategory: 'bogus',
          progressSync: 'bogus',
          projectType: 'bogus',
          boardAutoPollMs: -50,
        })
      );
      const stateObj = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'state.json')));
      const getSanitized = parseJsonStrict((await runToolAsync(proj, 'progress.mjs', ['get-config', '--json'])).stdout, 'sanitized get-config');
      assert.equal(getSanitized.mode, 'managed');
      assert.equal(getSanitized.projectCategory, 'non-ui');
      assert.equal(getSanitized.progressSync, 'wave');
      assert.equal(getSanitized.projectType, stateObj.projectType);
      assert.equal(getSanitized.boardAutoPollMs, 2000);

      const initSanitized = parseJsonStrict(
        (await runToolAsync(proj, 'progress.mjs', ['init-config', '--project-name', 'CleanApp', '--json'])).stdout,
        'sanitized init-config'
      );
      assert.equal(initSanitized.mode, 'managed');
      assert.equal(initSanitized.projectCategory, 'non-ui');
      assert.equal(initSanitized.progressSync, 'wave');
      assert.equal(initSanitized.projectType, stateObj.projectType);
      assert.equal(initSanitized.boardAutoPollMs, 2000);

      // 3. Wave bound enforcement in init-milestone and update-task
      await runToolAsync(
        proj,
        'progress.mjs',
        ['init-milestone', '--slug', 'wave-bad', '--id', 'M1', '--title', 'Bad Wave', '--waves', '1', '--tasks-json', JSON.stringify([{ id: 'T1', wave: 3 }]), '--json'],
        { expectFailure: true }
      );
      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'wave-ok',
        '--id', 'M1',
        '--title', 'OK Wave',
        '--waves', '2',
        '--tasks-json', JSON.stringify([{ id: 'T1', wave: 1 }]),
        '--json',
      ]);
      await runToolAsync(
        proj,
        'progress.mjs',
        ['update-task', '--id', 'T1', '--status', 'in_progress', '--wave', '5', '--json'],
        { expectFailure: true }
      );

      // 4. P2.5: board.mjs /api/status clamps invalid/out-of-range wave numbers like progress.mjs
      const mpPath = path.join(proj, '.dev-coach', 'milestone-progress.json');
      const mpRaw = parseJsonStrict(readTextFile(mpPath));
      mpRaw.totalWaves = 0;
      mpRaw.currentWave = -5;
      writeTextFile(mpPath, JSON.stringify(mpRaw, null, 2));

      await withBoardServer(proj, async ({ port }) => {
        const snap = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body, 'board wave clamp');
        assert.equal(snap.milestoneProgress.totalWaves, 1);
        assert.equal(snap.milestoneProgress.currentWave, 1);
      });
    });
  });
});
