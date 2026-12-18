import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  KIT_SOURCE_ROOT,
  bootstrapRepoAsync,
  cleanupTrackedCacheKeys,
  createCopySourceAndBareRemote,
  createGitRepoAsync,
  httpRequest,
  normLf,
  parseJsonStrict,
  pushCommitToBareRemote,
  readTextFile,
  runGitAsync,
  runNodeAsync,
  runToolAsync,
  trackContinueCacheKey,
  withBoardServer,
  withTempDir,
  writeSpecStages,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';

describe('Workflow Scenarios & P2 Integrations', { concurrency: 3 }, () => {
  it('T1-F8-01: coach-verifier enforces dual-axis independent review (Spec vs Standards) and empirical defect bar', async () => {
    await withTempDir('dck-wf-f801-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj);

      for (const rel of [
        '.cursor/agents/coach-verifier.md',
        '.codex/agents/coach-verifier.toml',
        '.cursor/agents/coach-manager.md',
        '.codex/agents/coach-manager.toml',
        '.cursor/skills/08-subagent-dispatch/SKILL.md',
      ]) {
        const text = readTextFile(path.join(proj, rel));
        assert.ok(text.includes('Axis 1') && text.includes('Axis 2'), `${rel} missing Axis 1/Axis 2`);
        assert.ok(text.includes('Spec') && text.includes('Standards'), `${rel} missing Spec/Standards`);
        assert.ok(text.includes('实证'), `${rel} missing empirical defect bar`);
        assert.ok(text.includes('--check-scope'), `${rel} missing --check-scope`);
      }
      const cursorVer = readTextFile(path.join(proj, '.cursor', 'agents', 'coach-verifier.md'));
      const codexVer = readTextFile(path.join(proj, '.codex', 'agents', 'coach-verifier.toml'));
      assert.ok(cursorVer.includes('readonly: true') && cursorVer.includes('doc-sync.mjs check --json'));
      assert.ok(codexVer.includes('只读') && codexVer.includes('doc-sync.mjs check --json'));
    });
  });

  it('T1-F9-01: verify-<app> playbook, glossary.md, adr.md, and gitHistory motives work cleanly across doc-sync, qa-check, and continue.mjs', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-wf-f901-', async (tmp) => {
        const proj = await createGitRepoAsync(path.join(tmp, 'proj'), {
          'package.json': JSON.stringify({ name: 'f9-app', private: true, scripts: { test: 'node -e "process.exit(0)"' } }, null, 2),
          'src/core.js': 'export const ok = true;\n',
        });
        writeTextFile(path.join(proj, 'src', 'core.js'), 'export const ok = true;\nexport const shim = 1;\n');
        await runGitAsync(proj, ['add', '-A']);
        await runGitAsync(proj, [
          '-c',
          'user.name=Dev',
          '-c',
          'user.email=dev@local',
          'commit',
          '-m',
          'feat(core): keep compatibility shim',
        ]);
        await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj);

        assert.ok(fs.existsSync(path.join(proj, 'specs', 'glossary.md')));
        assert.ok(fs.existsSync(path.join(proj, 'specs', 'adr.md')));
        const projSpecPath = path.join(proj, 'specs', 'project.md');
        writeTextFile(
          projSpecPath,
          readTextFile(projSpecPath)
            .replace('（待项目初始化后填写）', '无')
            .replace('（待项目初始化后填写）', '`npm test`')
        );
        const docSync = parseJsonStrict(
          (await runToolAsync(proj, 'doc-sync.mjs', ['check', '--strict', '--json'])).stdout,
          'doc-sync check'
        );
        assert.equal(docSync.ok, true);
        assert.equal(docSync.moduleDocsCount, 0);

        writeTextFile(path.join(proj, 'qa', 'verify-f9.md'), '# verify f9\n- npm test\n');
        writeTextFile(path.join(proj, 'qa', 'reports', 'verify-inside.md'), '# accidental\n');
        const qaRes = parseJsonStrict(
          (await runToolAsync(proj, 'qa-check.mjs', ['--json'])).stdout,
          'qa-check ignores verify'
        );
        assert.equal(qaRes.ok, true);
        assert.equal(qaRes.hasReport, false);

        const scanRes = parseJsonStrict(
          (await runToolAsync(proj, 'doc-sync.mjs', ['scan-legacy', '--json'])).stdout,
          'scan-legacy gitHistory'
        );
        assert.equal(scanRes.gitHistory.available, true);
        assert.ok(scanRes.gitHistory.recentCommits.some((c) => c.subject.includes('compatibility shim')));

        const anOut = (
          await runNodeAsync(path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'continue.mjs'), ['analyze', '--source', proj, '--json'], {
            cwd: KIT_SOURCE_ROOT,
          })
        ).stdout;
        const anJson = parseJsonStrict(anOut, 'continue analyze gitHistory');
        trackContinueCacheKey(anJson, cacheKeys);
        trackContinueCacheKey(proj, cacheKeys);
        assert.equal(anJson.gitHistory.available, true);
        assert.ok(anJson.gitHistory.recentCommits.some((c) => c.subject.includes('compatibility shim')));
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T1-F10-01: env-wizard (<REDACTED> secret safety), doc-sync hotspots, and mechanical-check-first retro rules work end-to-end', async () => {
    await withTempDir('dck-wf-f1001-', async (tmp) => {
      const secretVal = ['sk', 'secret', 'workflow', 'test', '987654321'].join('-');
      const bigBody = [
        'export function processOrder(v) {',
        '  let r = 0;',
        ...Array.from({ length: 42 }, (_, i) => `  if (v === ${i}) { r += ${i}; }`),
        ...Array.from({ length: 240 }, (_, i) => `  r += ${i % 5};`),
        '  return r;',
        '}',
        '',
      ].join('\n');
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), {
        'package.json': JSON.stringify({ name: 'f10-app', private: true, scripts: { test: 'node -e "process.exit(0)"' } }, null, 2),
        '.env.example': 'PORT=3000\nAPI_KEY=demo\nMISSING_URL=http://localhost\n',
        '.gitignore': 'node_modules/\n',
        'src/small.js': 'export const s = 1;\n',
        'src/hotspot.js': bigBody,
      });
      for (let i = 1; i <= 3; i += 1) {
        fs.appendFileSync(path.join(proj, 'src', 'hotspot.js'), `// iter ${i}\n`, 'utf8');
        await runGitAsync(proj, ['add', '-A']);
        await runGitAsync(proj, [
          '-c',
          'user.name=Dev',
          '-c',
          'user.email=dev@local',
          'commit',
          '-m',
          `refactor(hotspot): step ${i}`,
        ]);
      }
      writeTextFile(path.join(proj, '.env'), `PORT=3000\nAPI_KEY=${secretVal}\n`);
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj);

      const wizRaw = (await runToolAsync(proj, 'continue.mjs', ['env-wizard', '--target', proj, '--json'])).stdout;
      assert.equal(wizRaw.includes(secretVal), false, 'env-wizard must never leak .env secret values');
      const wiz = parseJsonStrict(wizRaw, 'env-wizard');
      assert.equal(wiz.ok, true);
      assert.equal(wiz.envWizard.needed, true);
      assert.ok(wiz.envWizard.missingEnvKeys.includes('MISSING_URL'));
      assert.ok(wiz.envWizard.steps.some((s) => s.kind === 'gitignore'));

      const hs = parseJsonStrict(
        (await runToolAsync(proj, 'doc-sync.mjs', ['hotspots', '--json'])).stdout,
        'doc-sync hotspots'
      );
      assert.equal(hs.ok, true);
      assert.ok(hs.hotspots.some((h) => h.path === 'src/hotspot.js' && h.churn >= 3 && h.branchCount >= 40));
      assert.equal(hs.hotspots.some((h) => h.path === 'src/small.js'), false);

      const archiveSkill = readTextFile(path.join(proj, '.cursor', 'skills', '04-spec-archive', 'SKILL.md'));
      const bugFixSkill = readTextFile(path.join(proj, '.cursor', 'skills', '06-bug-fix', 'SKILL.md'));
      assert.ok(archiveSkill.includes('hotspots') && archiveSkill.includes('机械检查'));
      assert.ok(bugFixSkill.includes('机械检查') && bugFixSkill.includes('回归测试'));
    });
  });

  it('T3-01: Full deployed lifecycle chain: bootstrap -> doctor -> config -> brief..apply -> progress', async () => {
    await withTempDir('dck-wf-t301-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# lifecycle\n' });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj, { agents: ['cursor', 'codex'], projectName: 'ChainApp' });

      assert.equal(parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout).ok, true);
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
        'ChainApp',
        '--json',
      ]);

      writeSpecStages(proj, 'chain-feat', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });

      for (const stage of ['brief', 'prototype', 'architecture', 'milestone', 'apply']) {
        const res = await runToolAsync(proj, 'spec-check.mjs', ['chain-feat', '--stage', stage, '--json']);
        assert.equal(parseJsonStrict(res.stdout, `chain ${stage}`).ok, true);
      }

      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug',
        'chain-feat',
        '--id',
        'M1',
        '--title',
        'Chain Milestone',
        '--waves',
        '2',
        '--tasks-json',
        JSON.stringify([{ id: 'T1', title: 'UI', wave: 1 }, { id: 'T2', title: 'Wire', wave: 2 }]),
        '--json',
      ]);
      await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T2', '--status', 'done', '--json']);
      const st = parseJsonStrict((await runToolAsync(proj, 'progress.mjs', ['status', '--json'])).stdout);
      const mp = st.milestoneProgress && typeof st.milestoneProgress === 'object' ? st.milestoneProgress : st;
      assert.equal(mp.completionPercent, 100);
    });
  });

  it('T3-04: checkpoint.mjs interleaved with progress.mjs preserves runtime JSON across rollback + board HTTP save', async () => {
    await withTempDir('dck-wf-t304-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'src/calc.js': 'export const x = 1;\n' });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj);

      await runToolAsync(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);
      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug',
        'cp-pair',
        '--id',
        'M1',
        '--title',
        'Pair',
        '--tasks-json',
        JSON.stringify([{ id: 'T1', title: 'A', wave: 1 }, { id: 'T2', title: 'B', wave: 2 }]),
        '--json',
      ]);

      const cp1 = parseJsonStrict((await runToolAsync(proj, 'checkpoint.mjs', ['save', 'cp1', '--json'])).stdout);
      const cp1Id = cp1.checkpoint ? cp1.checkpoint.id : cp1.id;

      writeTextFile(path.join(proj, 'src/calc.js'), 'export const x = 2;\n');
      await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['checkpoint', '--label', 'cp1-progress', '--task-id', 'T1', '--json']);
      await runToolAsync(proj, 'checkpoint.mjs', ['save', 'cp2', '--json']);

      writeTextFile(path.join(proj, 'src/calc.js'), 'export const x = 999;\n');
      await runToolAsync(proj, 'progress.mjs', ['alert', '--level', 'breaker', '--message', 'bad branch', '--json']);
      await runToolAsync(proj, 'checkpoint.mjs', ['restore', cp1Id]);

      assert.equal(normLf(readTextFile(path.join(proj, 'src/calc.js'))), 'export const x = 1;\n');
      const st = parseJsonStrict((await runToolAsync(proj, 'progress.mjs', ['status', '--json'])).stdout);
      const mp = st.milestoneProgress && typeof st.milestoneProgress === 'object' ? st.milestoneProgress : st;
      assert.equal(mp.completionPercent, 50);
      assert.ok(mp.alerts.some((a) => a.level === 'breaker' && a.message === 'bad branch'));

      await withBoardServer(proj, async ({ port }) => {
        const badSave = await httpRequest(port, 'POST', '/api/checkpoint/save', { label: '   ' });
        assert.equal(badSave.status, 400, 'Empty checkpoint label via POST /api/checkpoint/save should return 400');

        writeTextFile(path.join(proj, 'src/calc.js'), 'export const x = 3;\n');
        const okSave = await httpRequest(port, 'POST', '/api/checkpoint/save', { label: 'board-api-cp' });
        assert.equal(okSave.status, 200, `Expected 200 from POST /api/checkpoint/save, got ${okSave.status}: ${okSave.body}`);
        const savedJson = parseJsonStrict(okSave.body, 'POST /api/checkpoint/save');
        assert.equal(savedJson.ok, true);
        assert.ok(
          savedJson.status &&
            Array.isArray(savedJson.status.checkpoints) &&
            savedJson.status.checkpoints.some((c) => c.label === 'board-api-cp'),
          'POST /api/checkpoint/save response missing newly saved checkpoint'
        );

        const afterStatus = parseJsonStrict(
          (await httpRequest(port, 'GET', '/api/status')).body,
          'GET /api/status after save'
        );
        assert.ok(afterStatus.checkpoints.some((c) => c.label === 'board-api-cp'));
      });
    });
  });

  it('T3-05: Cursor-only vs Codex-only deployment functional parity across doctor, spec-check, progress', async () => {
    await withTempDir('dck-wf-t305-', async (tmp) => {
      const cProj = await createGitRepoAsync(path.join(tmp, 'cursor-proj'), { 'README.md': '# c\n' });
      const xProj = await createGitRepoAsync(path.join(tmp, 'codex-proj'), { 'README.md': '# x\n' });

      await bootstrapRepoAsync(KIT_SOURCE_ROOT, cProj, { agents: ['cursor'], projectName: 'ParityApp' });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, xProj, { agents: ['codex'], projectName: 'ParityApp' });

      for (const dir of [cProj, xProj]) {
        assert.equal(parseJsonStrict((await runToolAsync(dir, 'doctor.mjs', ['--json'])).stdout).ok, true);
        await runToolAsync(dir, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);
        writeSpecStages(dir, 'parity-feat', {
          briefApproved: true,
          category: 'non-ui',
          prototypeApproved: true,
          architectureApproved: true,
          milestoneApproved: true,
          planWithSlices: true,
          createChanges: true,
        });
        assert.equal(
          parseJsonStrict((await runToolAsync(dir, 'spec-check.mjs', ['parity-feat', '--stage', 'apply', '--json'])).stdout).ok,
          true
        );
        await runToolAsync(dir, 'progress.mjs', [
          'init-milestone',
          '--slug',
          'parity-feat',
          '--id',
          'M1',
          '--title',
          'Parity',
          '--tasks-json',
          JSON.stringify([{ id: 'T1', title: 'Done', wave: 1 }]),
          '--json',
        ]);
        await runToolAsync(dir, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
        const mp = parseJsonStrict(readTextFile(path.join(dir, '.dev-coach', 'milestone-progress.json')));
        assert.equal(mp.completionPercent, 100);
      }
    });
  });

  it('T4-01: Scenario A: Brand-new UI web app (/dc-init -> UI prototype iteration -> arch -> milestone -> multi-wave -> archive)', async () => {
    await withTempDir('dck-wf-t401-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'ui-webapp'), { 'README.md': '# WebTodo\n' });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj, { agents: ['cursor', 'codex'], projectName: 'WebTodo' });

      assert.equal(parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout).ok, true);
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
        'WebTodo',
        '--project-type',
        'new',
        '--json',
      ]);

      const specDir = writeSpecStages(proj, 'todo-mvp', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: false,
        prototypeHtmlContent: '<!doctype html><html><body><h1>Todo v1</h1></body></html>',
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      assert.equal(
        parseJsonStrict(
          (await runToolAsync(proj, 'spec-check.mjs', ['todo-mvp', '--stage', 'prototype', '--json'], { expectFailure: true }))
            .stdout
        ).ok,
        false
      );

      writeTextFile(path.join(specDir, 'prototype.md'), '# 原型: todo-mvp\n\n项目类型: 界面类\n状态: 已确认\n\n- 确认版交互布局\n');
      writeTextFile(path.join(specDir, 'prototype.html'), '<!doctype html><html><body><h1>Todo v2</h1><button>Add</button></body></html>');
      assert.equal(
        parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['todo-mvp', '--stage', 'prototype', '--json'])).stdout)
          .ok,
        true
      );

      writeSpecStages(proj, 'todo-mvp', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        prototypeHtmlContent: '<!doctype html><html><body><h1>Todo v2</h1><button>Add</button></body></html>',
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });
      assert.equal(
        parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['todo-mvp', '--stage', 'apply', '--json'])).stdout).ok,
        true
      );

      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug',
        'todo-mvp',
        '--id',
        'M1',
        '--title',
        'Todo MVP',
        '--mode',
        'manager-nested',
        '--waves',
        '2',
        '--tasks-json',
        JSON.stringify([
          { id: 'T1', title: 'Store', wave: 1, files: ['src/store.js'] },
          { id: 'T2', title: 'Form', wave: 1, files: ['src/form.js'] },
          { id: 'T3', title: 'AppShell', wave: 2, files: ['src/app.js'] },
        ]),
        '--json',
      ]);

      await runToolAsync(proj, 'progress.mjs', ['subagent', '--id', 'mgr-1', '--role', 'coach-manager', '--status', 'running', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['subagent', '--id', 'exp-1', '--role', 'coach-explorer', '--status', 'completed', '--task-id', 'T1', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--owner', 'coach-worker', '--wave', '1', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T2', '--status', 'done', '--owner', 'coach-worker', '--wave', '1', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['checkpoint', '--label', 'wave-1-done', '--task-id', 'T2', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T3', '--status', 'done', '--owner', 'coach-worker', '--wave', '2', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['subagent', '--id', 'ver-1', '--role', 'coach-verifier', '--status', 'completed', '--task-id', 'T3', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['subagent', '--id', 'mgr-1', '--role', 'coach-manager', '--status', 'completed', '--json']);

      const archiveDir = path.join(proj, 'specs', 'archive', 'todo-mvp');
      fs.mkdirSync(path.dirname(archiveDir), { recursive: true });
      fs.renameSync(specDir, archiveDir);

      await withBoardServer(proj, async ({ port }) => {
        const snap = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body);
        assert.equal(snap.stage, 6);
        assert.equal(snap.milestoneProgress.completionPercent, 100);
        assert.equal(snap.config.projectCategory, 'ui');
      });
    });
  });

  it('T4-02: Scenario B: Existing backend CLI project + legacy .codex/config.toml upgrade -> non-UI -> flat-fallback', async () => {
    await withTempDir('dck-wf-t402-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'cli-backend'), {
        'package.json': JSON.stringify({ name: 'log-indexer', version: '0.2.0', type: 'module' }, null, 2),
        'src/cli.js': 'console.log("indexer");\n',
        '.codex/config.toml':
          'model = "gpt-5.4"\napproval_policy = "on-request"\nsandbox_mode = "workspace-write"\n[features]\nmulti_agent = true\n[agents]\nmax_concurrent_threads_per_session = 4\n',
      });

      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj, { agents: ['cursor', 'codex'], projectName: 'log-indexer' });
      const rawDoc = await runToolAsync(proj, 'doctor.mjs', ['--json'], { raw: true });
      const parsedDoc = parseJsonStrict(rawDoc.stdout, 'doctor legacy');
      assert.equal(parsedDoc.codexNesting.nestingReady, false);

      await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      assert.equal(parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout).ok, true);
      assert.ok(readTextFile(path.join(proj, '.codex', 'config.toml')).includes('model = "gpt-5.4"'));

      await runToolAsync(proj, 'progress.mjs', [
        'init-config',
        '--mode',
        'managed',
        '--category',
        'non-ui',
        '--manager',
        'true',
        '--sync',
        'wave',
        '--project-type',
        'existing',
        '--json',
      ]);
      writeSpecStages(proj, 'index-cmd', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        createPrototypeHtml: false,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });
      assert.equal(
        parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['index-cmd', '--stage', 'apply', '--json'])).stdout).ok,
        true
      );

      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug',
        'index-cmd',
        '--id',
        'M1',
        '--title',
        'CLI Subcommand',
        '--mode',
        'flat-fallback',
        '--fallback-reason',
        'Cursor CLI host',
        '--tasks-json',
        JSON.stringify([{ id: 'T1', title: 'Parser', wave: 1 }]),
        '--json',
      ]);
      await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
      const st = parseJsonStrict((await runToolAsync(proj, 'progress.mjs', ['status', '--json'])).stdout);
      const mp = st.milestoneProgress && typeof st.milestoneProgress === 'object' ? st.milestoneProgress : st;
      assert.equal(mp.executionMode, 'flat-fallback');
      assert.equal(mp.completionPercent, 100);
    });
  });

  it('T4-03: Scenario C: Cursor-only deployment + stealth mode workflow + clean shell-off', async () => {
    await withTempDir('dck-wf-t403-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'cursor-stealth'), { 'src/app.ts': 'export const app = 1;\n' });
      const archiveDir = path.join(tmp, 'cursor-archive');

      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj, { agents: ['cursor'], projectName: 'CursorStealth' });
      assert.equal(fs.existsSync(path.join(proj, '.codex')), false);

      await runToolAsync(proj, 'continue.mjs', ['mode', '--target', proj, '--set', 'stealth', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['init-config', '--mode', 'stealth', '--category', 'ui', '--json']);
      writeSpecStages(proj, 'ui-widget', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
      });

      assert.equal(parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout).ok, true);
      assert.equal((await runGitAsync(proj, ['status', '--porcelain'])).stdout.trim(), '');

      await runToolAsync(proj, 'continue.mjs', ['clean-check', '--target', proj, '--json'], { expectFailure: true });
      const off = await runNodeAsync(
        path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'continue.mjs'),
        ['shell-off', '--target', proj, '--archive-dir', archiveDir, '--json'],
        { cwd: KIT_SOURCE_ROOT }
      );
      assert.equal(parseJsonStrict(off.stdout).clean, true);
      assert.ok(fs.existsSync(path.join(proj, 'src', 'app.ts')));
    });
  });

  it('T4-04: Scenario D: Codex-only deployment + 3-round circuit breaker + checkpoint rollback recovery', async () => {
    await withTempDir('dck-wf-t404-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'codex-breaker'), { 'src/engine.js': 'export const stable = true;\n' });

      await bootstrapRepoAsync(KIT_SOURCE_ROOT, proj, { agents: ['codex'], projectName: 'CodexBreaker' });
      assert.equal(fs.existsSync(path.join(proj, '.cursor')), false);
      assert.match(readTextFile(path.join(proj, '.codex', 'config.toml')), /max_depth\s*=\s*2\b/);

      const cpBase = parseJsonStrict((await runToolAsync(proj, 'checkpoint.mjs', ['save', 'baseline-green', '--json'])).stdout);
      const cpId = cpBase.checkpoint ? cpBase.checkpoint.id : cpBase.id;

      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug',
        'engine-fix',
        '--id',
        'M1',
        '--title',
        'Engine Hardening',
        '--tasks-json',
        JSON.stringify([{ id: 'T1', title: 'Fix parser', wave: 1 }]),
        '--json',
      ]);

      writeTextFile(path.join(proj, 'src/engine.js'), 'export const stable = false; // broken attempt 3\n');
      for (let round = 1; round <= 3; round += 1) {
        await runToolAsync(proj, 'progress.mjs', [
          'subagent',
          '--id',
          `wk-${round}`,
          '--role',
          'coach-worker',
          '--status',
          'failed',
          '--task-id',
          'T1',
          '--json',
        ]);
      }
      await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'blocked', '--notes', '3 rounds failed', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['alert', '--level', 'breaker', '--message', '3-round breaker triggered for T1', '--json']);

      await runToolAsync(proj, 'checkpoint.mjs', ['restore', cpId]);
      assert.equal(normLf(readTextFile(path.join(proj, 'src/engine.js'))), 'export const stable = true;\n');

      writeTextFile(path.join(proj, 'src/engine.js'), 'export const stable = true; // fixed cleanly\n');
      await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--notes', 'resolved after user confirm', '--json']);
      const st = parseJsonStrict((await runToolAsync(proj, 'progress.mjs', ['status', '--json'])).stdout);
      const mp = st.milestoneProgress && typeof st.milestoneProgress === 'object' ? st.milestoneProgress : st;
      assert.equal(mp.completionPercent, 100);
      assert.ok(mp.alerts.some((a) => a.level === 'breaker'));
    });
  });

  it('T4-05: Scenario E: continue.mjs takeover + mid-milestone update.mjs upgrade + milestone resumption', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-wf-t405-', async (tmp) => {
        const { workCopy, bareUrl } = createCopySourceAndBareRemote(KIT_SOURCE_ROOT, tmp);
        const legacy = await createGitRepoAsync(path.join(tmp, 'legacy-srv'), {
          'package.json': JSON.stringify({ name: 'legacy-srv', version: '1.0.0' }, null, 2),
          'server.js': 'export function start() { return 42; }\n',
        });
        const proj = path.join(tmp, 'taken-srv');
        trackContinueCacheKey(legacy, cacheKeys);
        trackContinueCacheKey(proj, cacheKeys);

        const takeRes = await runNodeAsync(
          path.join(workCopy, 'kit', 'tools', 'continue.mjs'),
          ['takeover', '--source', legacy, '--target', proj, '--direction', '补齐日志导出', '--skip-probe', '--json'],
          { cwd: workCopy }
        );
        const takeJson = parseJsonStrict(takeRes.stdout, 'takeover');
        assert.equal(takeJson.ok, true);

        await runToolAsync(proj, 'progress.mjs', [
          'init-milestone',
          '--slug',
          takeJson.specsSlug,
          '--id',
          'M1',
          '--title',
          'Takeover M1',
          '--tasks-json',
          JSON.stringify([{ id: 'T1', title: 'Audit', wave: 1 }, { id: 'T2', title: 'Export', wave: 2 }]),
          '--json',
        ]);
        await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);

        pushCommitToBareRemote(
          workCopy,
          'README.md',
          `${readTextFile(path.join(workCopy, 'README.md'))}\n<!-- mid-milestone -->\n`,
          'mid-milestone patch'
        );
        const upRes = await runToolAsync(proj, 'update.mjs', ['apply', '--source', bareUrl, '--branch', 'main', '--json']);
        assert.equal(parseJsonStrict(upRes.stdout, 'mid-milestone update').ok, true);

        const midStatus = parseJsonStrict((await runToolAsync(proj, 'progress.mjs', ['status', '--json'])).stdout);
        const mpMid = midStatus.milestoneProgress && typeof midStatus.milestoneProgress === 'object' ? midStatus.milestoneProgress : midStatus;
        assert.equal(mpMid.completionPercent, 50, 'Mid-milestone progress must survive update.mjs');

        writeSpecStages(proj, takeJson.specsSlug, {
          briefApproved: true,
          category: 'non-ui',
          prototypeApproved: true,
          architectureApproved: true,
          milestoneApproved: true,
          planWithSlices: true,
          createChanges: true,
        });
        assert.equal(
          parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', [takeJson.specsSlug, '--stage', 'apply', '--json'])).stdout).ok,
          true
        );

        await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T2', '--status', 'done', '--json']);
        const endStatus = parseJsonStrict((await runToolAsync(proj, 'progress.mjs', ['status', '--json'])).stdout);
        const mpEnd = endStatus.milestoneProgress && typeof endStatus.milestoneProgress === 'object' ? endStatus.milestoneProgress : endStatus;
        assert.equal(mpEnd.completionPercent, 100);
        assert.equal(parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout).ok, true);
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });
});
