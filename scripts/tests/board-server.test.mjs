import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import {
  KIT_SOURCE_ROOT,
  assertStealthKitCleanInGitStatus,
  baseProcessEnv,
  bootstrapRepoAsync,
  cleanupTrackedCacheKeys,
  closeServers,
  createGitRepoAsync,
  httpRequest,
  killProcessTree,
  normLf,
  parseJsonStrict,
  probeFreePort,
  reserveConsecutivePorts,
  runGitAsync,
  runNodeAsync,
  runToolAsync,
  startBoardServer,
  stopProcess,
  toolPath,
  trackContinueCacheKey,
  tryOccupyPort,
  withBoardServer,
  withTempDir,
  writeSpecStages,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';

describe('Board Server — Fixed-Port & Port-Fallback Tests', { concurrency: 1 }, () => {
  it('Step 4: board.mjs port fallback, 6-stage dashboard, HTTP API, error codes, tag sync, and --port 65535', async () => {
    await withTempDir('dck-board-step4-', async (tmp) => {
      const proj = path.join(tmp, 'board-step4');
      fs.mkdirSync(proj, { recursive: true });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj, { agents: ['cursor', 'codex'] });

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
        'DemoApp',
        '--project-type',
        'new',
        '--json',
      ]);

      writeSpecStages(proj, 'hello-btn', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });

      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug',
        'hello-btn',
        '--id',
        'M1',
        '--title',
        '首页按钮里程碑',
        '--mode',
        'manager-nested',
        '--waves',
        '1',
        '--tasks-json',
        JSON.stringify([{ id: 'T1', title: '添加按钮', wave: 1, files: ['app.txt'] }]),
        '--json',
      ]);

      writeTextFile(path.join(proj, 'app.txt'), 'version-1\n');
      await runToolAsync(proj, 'checkpoint.mjs', ['save', 'First v1']);
      writeTextFile(path.join(proj, 'app.txt'), 'version-2\n');
      writeTextFile(path.join(proj, 'extra.txt'), 'unwanted\n');
      await runToolAsync(proj, 'checkpoint.mjs', ['save', 'Second v2']);
      await runToolAsync(proj, 'checkpoint.mjs', ['restore', 'devcoach-cp-001']);

      await runToolAsync(proj, 'progress.mjs', [
        'update-task',
        '--id',
        'T1',
        '--status',
        'in_progress',
        '--owner',
        'coach-worker-1',
        '--notes',
        '实现按钮',
        '--json',
      ]);
      await runToolAsync(proj, 'progress.mjs', [
        'subagent',
        '--id',
        'mgr-1',
        '--role',
        'coach-manager',
        '--status',
        'running',
        '--task-id',
        'T1',
        '--json',
      ]);
      await runToolAsync(proj, 'progress.mjs', [
        'checkpoint',
        '--label',
        '波次 1 开始',
        '--task-id',
        'T1',
        '--json',
      ]);
      await runToolAsync(proj, 'progress.mjs', [
        'alert',
        '--level',
        'info',
        '--message',
        '进展顺利',
        '--json',
      ]);

      await runToolAsync(proj, 'board.mjs', ['--help']);

      const seedPort = 43000 + Math.floor(Math.random() * 1000);
      const reserved = await reserveConsecutivePorts(seedPort, 3);
      const basePort = reserved[0].port;
      await closeServers([reserved[2].server]);
      let boardProc = null;
      try {
        const started = await startBoardServer(proj, basePort);
        boardProc = started.child;
        const port = started.port;
        assert.equal(started.bannerCount, 1, `端口顺延后仅允许输出一条启动地址，实际输出:\n${started.output}`);
        assert.equal(port, basePort + 2, `期望顺延绑定到 ${basePort + 2}，实际绑定到 ${port}`);
        await closeServers([reserved[0].server, reserved[1].server]);

        const home = await httpRequest(port, 'GET', '/');
        assert.equal(home.status, 200);
        assert.ok(home.body.includes('Dev Coach 科学开发面板'));
        assert.ok(home.body.includes('&#39;') && home.body.includes('&quot;'), 'escapeHtml 应转义单双引号');
        assert.ok(
          home.body.includes('setInterval') && home.body.includes('togglePolling') && home.body.includes('/api/status'),
          '看板必须包含自动轮询脚本'
        );

        const statusRes = await httpRequest(port, 'GET', '/api/status');
        assert.equal(statusRes.status, 200);
        const statusJson = parseJsonStrict(statusRes.body, '/api/status');
        assert.equal(statusJson.stage, 5);
        assert.equal(statusJson.stageLabel, '5: 推进开发');
        assert.equal(statusJson.stages.length, 6);
        assert.deepEqual(statusJson.gates, {
          brief: true,
          prototype: true,
          architecture: true,
          milestone: true,
          apply: true,
        });
        assert.equal(statusJson.config.initialized, true);
        assert.equal(statusJson.milestoneProgress.slug, 'hello-btn');
        assert.equal(statusJson.milestoneProgress.executionMode, 'manager-nested');
        assert.equal(statusJson.milestoneProgress.subagents.length, 1);
        assert.equal(statusJson.milestoneProgress.checkpoints.length, 1);
        assert.equal(statusJson.milestoneProgress.alerts.length, 1);
        assert.equal(statusJson.active.length, 1);
        assert.equal(statusJson.active[0].approved, true);

        const saveRes = await httpRequest(port, 'POST', '/api/checkpoint/save', { label: 'Board HTTP save' });
        assert.equal(saveRes.status, 200);
        assert.equal(parseJsonStrict(saveRes.body, 'save').ok, true);

        const restoreRes = await httpRequest(port, 'POST', '/api/checkpoint/restore', { id: 'devcoach-cp-002' });
        assert.equal(restoreRes.status, 200);
        assert.equal(parseJsonStrict(restoreRes.body, 'restore').ok, true);
        assert.equal(normLf(fs.readFileSync(path.join(proj, 'app.txt'), 'utf8')), 'version-2\n');

        // HTTP 400 / 404 / 413 error path assertions
        assert.equal((await httpRequest(port, 'POST', '/api/checkpoint/save', '{bad')).status, 400);
        assert.equal((await httpRequest(port, 'POST', '/api/checkpoint/save', 'null')).status, 400);
        assert.equal((await httpRequest(port, 'POST', '/api/checkpoint/save', { label: '   ' })).status, 400);
        assert.equal(
          (await httpRequest(port, 'POST', '/api/checkpoint/save', `{"label":"${'a'.repeat(17 * 1024)}"}`)).status,
          413
        );
        assert.equal((await httpRequest(port, 'POST', '/api/checkpoint/restore', '{bad')).status, 400);
        assert.equal((await httpRequest(port, 'POST', '/api/checkpoint/restore', 'null')).status, 400);
        assert.equal((await httpRequest(port, 'POST', '/api/checkpoint/restore', { id: 'bad-tag' })).status, 400);

        const missingCpRes = await httpRequest(port, 'POST', '/api/checkpoint/restore', { id: 'devcoach-cp-999' });
        assert.equal(missingCpRes.status, 404);
        assert.ok(!missingCpRes.body.includes('Command failed:'), '404 错误不得泄露底层命令行路径');

        assert.equal((await httpRequest(port, 'GET', '/nonexistent')).status, 404);
        assert.equal((await httpRequest(port, 'DELETE', '/api/status')).status, 404);

        await runGitAsync(proj, ['tag', '-d', 'devcoach-cp-002']);
        const statusAfterTagDelete = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body, 'tag delete');
        assert.ok(
          !statusAfterTagDelete.checkpoints.some((c) => c.id === 'devcoach-cp-002'),
          'board.mjs /api/status 必须同步过滤已删除的检查点标签'
        );
      } finally {
        await closeServers([reserved[0].server, reserved[1].server]);
        await stopProcess(boardProc);
      }

      // --port 65535 occupied -> graceful failure, no ERR_SOCKET_BAD_PORT
      const occ65535 = await tryOccupyPort(65535);
      try {
        const portMaxRes = await runToolAsync(proj, 'board.mjs', ['--port', '65535'], { expectFailure: true });
        assert.ok(portMaxRes.combined.includes('面板启动失败'), `预期输出面板启动失败，实际:\n${portMaxRes.combined}`);
        assert.ok(!portMaxRes.combined.includes('ERR_SOCKET_BAD_PORT'), `禁止抛出 ERR_SOCKET_BAD_PORT:\n${portMaxRes.combined}`);
      } finally {
        if (occ65535.server) {
          await closeServers([occ65535.server]);
        }
      }
    });
  });
});

describe('Board Server — Ephemeral-Port Tests', { concurrency: 3 }, () => {
  it('T1-F5-04: board.mjs GET /api/status returns 6 workflow stages, gates, milestoneProgress, config', async () => {
    await withTempDir('dck-board-f504-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj, { projectName: 'BoardApiTest' });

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
        '--poll-ms',
        '1500',
        '--json',
      ]);
      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug',
        'board-feat',
        '--id',
        'M1',
        '--title',
        'Board Integration',
        '--waves',
        '1',
        '--tasks-json',
        JSON.stringify([{ id: 'T1', title: 'Panel', wave: 1 }]),
        '--json',
      ]);

      await withBoardServer(proj, async ({ port }) => {
        const res = await httpRequest(port, 'GET', '/api/status');
        assert.equal(res.status, 200);
        const snap = parseJsonStrict(res.body, '/api/status');
        assert.ok(snap.stage >= 1 && snap.stage <= 6, `Unexpected stage: ${snap.stage}`);
        assert.equal(typeof snap.stageLabel, 'string');
        assert.ok(Array.isArray(snap.stages) && snap.stages.length === 6, 'Expected 6 workflow stages');
        const stagesText = JSON.stringify(snap.stages);
        for (const label of ['需求讨论', '原型确认', '架构确认', '里程碑确认', '推进开发', '验收归档']) {
          assert.ok(stagesText.includes(label), `Missing stage label ${label}`);
        }
        assert.ok(snap.gates && typeof snap.gates === 'object', 'Missing gates object');
        assert.ok(snap.milestoneProgress && snap.milestoneProgress.milestoneId === 'M1', 'Missing milestoneProgress');
        assert.ok(snap.config && snap.config.mode === 'managed', 'Missing config');
        assert.equal(snap.config.boardAutoPollMs, 1500, 'Expected boardAutoPollMs === 1500 in /api/status config');
      });
    });
  });

  it('T1-F5-05: board.mjs GET / serves valid inline <script> with setInterval polling and pause/resume', async () => {
    await withTempDir('dck-board-f505-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj);

      await withBoardServer(proj, async ({ port }) => {
        const res = await httpRequest(port, 'GET', '/');
        assert.equal(res.status, 200);
        const m = /<script>([\s\S]*?)<\/script>/i.exec(res.body);
        assert.ok(m, 'board HTML missing inline <script>');
        const scriptCode = m[1];
        new vm.Script(scriptCode, { filename: 'e2e-board-inline.js' });
        assert.ok(scriptCode.includes('setInterval'), 'board inline script missing setInterval polling');
        assert.ok(scriptCode.includes('/api/status'), 'board inline script missing /api/status fetch');
        assert.ok(scriptCode.includes('boardAutoPollMs'), 'board inline script missing boardAutoPollMs wiring');
        assert.ok(/暂停|pause/i.test(res.body) && /恢复|继续|resume/i.test(res.body), 'board UI missing pause/resume controls');
      });
    });
  });

  it('T2-F5-05: board.mjs /api/status handles missing config.json & milestone-progress.json gracefully', async () => {
    await withTempDir('dck-board-t2f505-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj);

      assert.equal(fs.existsSync(path.join(proj, '.dev-coach', 'config.json')), false);
      assert.equal(fs.existsSync(path.join(proj, '.dev-coach', 'milestone-progress.json')), false);

      await withBoardServer(proj, async ({ port }) => {
        const res = await httpRequest(port, 'GET', '/api/status');
        assert.equal(res.status, 200);
        const snap = parseJsonStrict(res.body, '/api/status defaults');
        assert.ok(Array.isArray(snap.stages) && snap.stages.length === 6);
        assert.ok(snap.stage >= 1 && snap.stage <= 6);
        assert.ok('milestoneProgress' in snap);
        assert.ok('config' in snap);
      });
    });
  });

  it('T3-02: board.mjs stage progression tracks spec-check stages & progress.mjs from 1 to 6', async () => {
    await withTempDir('dck-board-t302-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# board-stages\n' });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj);
      await runToolAsync(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);

      const activeDir = writeSpecStages(proj, 'staged-feat', {
        briefApproved: false,
        category: 'non-ui',
        includePrototype: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });

      await withBoardServer(proj, async ({ port }) => {
        const fetchStatus = async () => parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body);

        const s0 = await fetchStatus();
        assert.equal(s0.stage, 1, 'Expected exact stage 1 when brief.md is pending');
        assert.deepEqual(s0.gates, {
          brief: false,
          prototype: false,
          architecture: false,
          milestone: false,
          apply: false,
        });

        writeSpecStages(proj, 'staged-feat', {
          briefApproved: true,
          category: 'non-ui',
          includePrototype: false,
          includeArchitecture: false,
          includeMilestone: false,
          includePlan: false,
          createChanges: false,
        });
        const s1 = await fetchStatus();
        assert.equal(s1.stage, 2, 'Expected exact stage 2 when brief is approved and prototype is missing');
        assert.deepEqual(s1.gates, {
          brief: true,
          prototype: false,
          architecture: false,
          milestone: false,
          apply: false,
        });

        writeSpecStages(proj, 'staged-feat', {
          briefApproved: true,
          category: 'non-ui',
          prototypeApproved: true,
          includeArchitecture: false,
          includeMilestone: false,
          includePlan: false,
          createChanges: false,
        });
        const s2 = await fetchStatus();
        assert.equal(s2.stage, 3, 'Expected exact stage 3 when prototype is approved and architecture is missing');
        assert.deepEqual(s2.gates, {
          brief: true,
          prototype: true,
          architecture: false,
          milestone: false,
          apply: false,
        });

        writeSpecStages(proj, 'staged-feat', {
          briefApproved: true,
          category: 'non-ui',
          prototypeApproved: true,
          architectureApproved: true,
          includeMilestone: false,
          includePlan: false,
          createChanges: false,
        });
        const s3 = await fetchStatus();
        assert.equal(s3.stage, 4, 'Expected exact stage 4 when architecture is approved and milestone is missing');
        assert.deepEqual(s3.gates, {
          brief: true,
          prototype: true,
          architecture: true,
          milestone: false,
          apply: false,
        });

        writeSpecStages(proj, 'staged-feat', {
          briefApproved: true,
          category: 'non-ui',
          prototypeApproved: true,
          architectureApproved: true,
          milestoneApproved: true,
          planWithSlices: true,
          createChanges: true,
        });
        await runToolAsync(proj, 'progress.mjs', [
          'init-milestone',
          '--slug',
          'staged-feat',
          '--id',
          'M1',
          '--title',
          'Dev Stage',
          '--tasks-json',
          JSON.stringify([{ id: 'T1', title: 'Impl', wave: 1 }]),
          '--json',
        ]);
        await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'in_progress', '--json']);
        const s5 = await fetchStatus();
        assert.equal(s5.stage, 5, 'Expected exact stage 5 during active milestone execution');
        assert.deepEqual(s5.gates, {
          brief: true,
          prototype: true,
          architecture: true,
          milestone: true,
          apply: true,
        });

        await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
        const archiveDest = path.join(proj, 'specs', 'archive', 'staged-feat');
        fs.mkdirSync(path.dirname(archiveDest), { recursive: true });
        fs.renameSync(activeDir, archiveDest);
        const s6 = await fetchStatus();
        assert.equal(s6.stage, 6, 'Expected exact stage 6 after archiving completed milestone');
      });
    });
  });

  it('T3-06: spec-check + flat-fallback + breaker alert exposed accurately via board.mjs /api/status', async () => {
    await withTempDir('dck-board-t306-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# fallback-board\n' });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj);

      writeSpecStages(proj, 'fb-board', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });
      const scRes = await runToolAsync(proj, 'spec-check.mjs', ['fb-board', '--stage', 'apply', '--json']);
      assert.equal(parseJsonStrict(scRes.stdout).ok, true);

      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug',
        'fb-board',
        '--id',
        'M1',
        '--title',
        'Fallback Board',
        '--mode',
        'flat-fallback',
        '--fallback-reason',
        'host depth limit',
        '--tasks-json',
        JSON.stringify([{ id: 'T1', title: 'Login UI', wave: 1 }]),
        '--json',
      ]);
      await runToolAsync(proj, 'progress.mjs', [
        'update-task',
        '--id',
        'T1',
        '--status',
        'blocked',
        '--notes',
        '3 rounds failed',
        '--json',
      ]);
      await runToolAsync(proj, 'progress.mjs', ['alert', '--level', 'breaker', '--message', 'wave 1 halted', '--json']);

      await withBoardServer(proj, async ({ port }) => {
        const snap = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body);
        assert.equal(snap.milestoneProgress.executionMode, 'flat-fallback');
        assert.ok(snap.milestoneProgress.alerts.some((a) => a.level === 'breaker' && a.message === 'wave 1 halted'));
        assert.ok(snap.milestoneProgress.tasks.some((t) => t.id === 'T1' && t.status === 'blocked'));
      });
    });
  });

  it('T5-02 (parts 2 & 4): board.mjs fenced status check, --port=invalid, --port=<N>, multi-active slug match & clamped progress', async () => {
    await withTempDir('dck-board-t502-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# gates-adv\n' });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj);

      // Part 2 (board portion): Fenced markdown code block bypass (``` and ~~~)
      const featConflict = writeSpecStages(proj, 'adv-conflict', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      writeTextFile(
        path.join(featConflict, 'prototype.md'),
        [
          '# 原型',
          '',
          '- 项目类型: 非界面类',
          '- 状态: 待确认',
          '',
          '```markdown',
          '- 状态: 已确认',
          '```',
          '',
          '~~~markdown',
          '- 状态: 已确认',
          '~~~',
          '',
        ].join('\n')
      );
      await withBoardServer(proj, async ({ port }) => {
        const snap = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body, 'board fenced check');
        assert.equal(snap.gates.prototype, false, 'board.mjs must not treat fenced 已确认 as approved');
        assert.equal(snap.stage, 2, 'board.mjs stage must stay at 2');
      });

      // Part 4: board.mjs --port=invalid, --port=<N>, multi-active slug match & clamped progress bar
      const badPortRes = await runToolAsync(proj, 'board.mjs', ['--port=invalid'], { expectFailure: true });
      assert.ok(
        badPortRes.combined.includes('无效端口号'),
        `Expected 无效端口号 error for --port=invalid, got: ${badPortRes.combined}`
      );
      assert.ok(!badPortRes.combined.includes('未知参数'));

      writeSpecStages(proj, 'z-target-slug', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });
      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug',
        'z-target-slug',
        '--id',
        'M1',
        '--title',
        'Target Slug',
        '--tasks-json',
        JSON.stringify([{ id: 'T1', title: 'X', wave: 1 }]),
        '--json',
      ]);
      const mpPath = path.join(proj, '.dev-coach', 'milestone-progress.json');
      const mpObj = JSON.parse(fs.readFileSync(mpPath, 'utf8'));
      mpObj.completionPercent = 250;
      mpObj.totalWaves = 2;
      mpObj.currentWave = 99;
      writeTextFile(mpPath, JSON.stringify(mpObj, null, 2));

      const eqPort = await probeFreePort();
      const boardChild = spawn(process.execPath, [toolPath(proj, 'board.mjs'), `--port=${eqPort}`], {
        cwd: proj,
        env: baseProcessEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      try {
        await new Promise((resolve, reject) => {
          let out = '';
          const timer = setTimeout(() => reject(new Error(`--port=${eqPort} startup timeout:\n${out}`)), 8000);
          boardChild.stdout.on('data', (c) => {
            out += c.toString('utf8');
            if (out.includes('按 Ctrl+C 可关闭面板。')) {
              clearTimeout(timer);
              resolve();
            }
          });
          boardChild.stderr.on('data', (c) => {
            out += c.toString('utf8');
          });
          boardChild.on('exit', (code) => {
            clearTimeout(timer);
            reject(new Error(`board --port=${eqPort} exited early (${code}):\n${out}`));
          });
        });

        const snapRes = await httpRequest(eqPort, 'GET', '/api/status');
        assert.equal(snapRes.status, 200);
        const snap = parseJsonStrict(snapRes.body, '--port=N status');
        assert.equal(snap.activeChange.slug, 'z-target-slug', 'Primary activeChange should match milestoneProgress.slug');
        assert.equal(snap.stage, 5, 'Primary stage should follow matched z-target-slug');
        assert.equal(snap.milestoneProgress.completionPercent, 100, 'completionPercent must be clamped to [0, 100]');
        assert.equal(snap.milestoneProgress.totalWaves, 2, 'totalWaves should remain 2');
        assert.equal(snap.milestoneProgress.currentWave, 2, 'currentWave 99 must be clamped to totalWaves (2)');
      } finally {
        await killProcessTree(boardChild);
      }
    });
  });

  it('T1-F12-03 (continue): board.mjs serves stealth-continued repo', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-board-f1203-', async (tmp) => {
        const proj = path.join(tmp, 'T1-F12-03');
        await createGitRepoAsync(proj, {
          'AGENTS.md': '# Team\n',
          'src/v1.js': 'export const v = 1;\n',
        });
        trackContinueCacheKey(proj, cacheKeys);
        const continueScript = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'continue.mjs');
        await runNodeAsync(continueScript, ['takeover', '--source', proj, '--direction', '增量升级', '--json'], {
          cwd: tmp,
        });
        await runToolAsync(proj, 'checkpoint.mjs', ['save', 'v1']);

        await withBoardServer(proj, async ({ port }) => {
          const home = await httpRequest(port, 'GET', '/');
          assert.equal(home.status, 200);
          const st = await httpRequest(port, 'GET', '/api/status');
          assert.equal(st.status, 200);
          const stJson = parseJsonStrict(st.body, 'T1-F12-03');
          assert.ok(stJson.projectName);
          assert.ok(Array.isArray(stJson.active) && stJson.active.length >= 1);
          assert.ok(Array.isArray(stJson.checkpoints) && stJson.checkpoints.length >= 1);
        });
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T3-04 (continue): board.mjs + checkpoint save/restore in stealth repo', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-board-cont-t304-', async (tmp) => {
        const proj = path.join(tmp, 'T3-04');
        await createGitRepoAsync(proj, { 'main.js': 'export const s = 1;\n' });
        trackContinueCacheKey(proj, cacheKeys);
        const continueScript = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'continue.mjs');
        await runNodeAsync(continueScript, ['takeover', '--source', proj, '--direction', '可视化测试', '--json'], {
          cwd: tmp,
        });
        await runToolAsync(proj, 'checkpoint.mjs', ['save', 'baseline']);

        await withBoardServer(proj, async ({ port }) => {
          assert.equal((await httpRequest(port, 'GET', '/')).status, 200);
          const st = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body, 'T3-04-status');
          assert.ok(st.active.length >= 1 && st.checkpoints.length >= 1);
          writeTextFile(path.join(proj, 'main.js'), 'export const s = 2;\n');
          const sv = await httpRequest(port, 'POST', '/api/checkpoint/save', { label: 's2' });
          assert.equal(sv.status, 200);
          const rs = await httpRequest(port, 'POST', '/api/checkpoint/restore', { id: 'devcoach-cp-001' });
          assert.equal(rs.status, 200);
          assert.equal(normLf(fs.readFileSync(path.join(proj, 'main.js'), 'utf8')), 'export const s = 1;\n');
          assertStealthKitCleanInGitStatus(proj);
        });
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });
});
