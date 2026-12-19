import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  IS_WIN,
  KIT_SOURCE_ROOT,
  baseProcessEnv,
  bootstrapRepoAsync,
  createGitRepoAsync,
  httpRequest,
  killProcessTree,
  parseJsonStrict,
  probeFreePort,
  runGitAsync,
  runNodeAsync,
  runToolAsync,
  withBoardServer,
  withTempDir,
  writeSpecStages,
  writeTextFile,
  writeTreeFiles,
} from './helpers/e2e-helpers.mjs';

const fsGitMod = await import(pathToFileURL(path.join(KIT_SOURCE_ROOT, 'kit/tools/lib/fs-git.mjs')).href);
const hubRegistryMod = await import(pathToFileURL(path.join(KIT_SOURCE_ROOT, 'kit/tools/lib/hub-registry.mjs')).href);
const { PetShellBridge } = await import(pathToFileURL(path.join(KIT_SOURCE_ROOT, 'clients/pet-shell/bridge.mjs')).href);

function startHubServer(hubDir, opts = {}) {
  const hubScript = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'hub.mjs');
  return new Promise(async (resolve, reject) => {
    const port = opts.port || (await probeFreePort());
    const args = ['--port', String(port)];
    if (opts.projectDir) args.push('--project', opts.projectDir);
    if (opts.noRegister) args.push('--no-register');
    const child = spawn(process.execPath, [hubScript, ...args], {
      cwd: KIT_SOURCE_ROOT,
      env: baseProcessEnv({ DEV_COACH_HUB_DIR: hubDir, ...(opts.env || {}) }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    let settled = false;
    const timeoutTimer = setTimeout(async () => {
      if (settled) return;
      settled = true;
      await killProcessTree(child);
      reject(new Error(`hub.mjs startup timed out\nOutput:\n${output}`));
    }, 15000);

    const checkReady = () => {
      if (settled) return;
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
      if (m && output.includes('Ctrl+C')) {
        settled = true;
        clearTimeout(timeoutTimer);
        const boundPort = Number.parseInt(m[1], 10);
        resolve({ child, port: boundPort, url: `http://127.0.0.1:${boundPort}`, output });
      }
    };
    child.stdout.on('data', (c) => {
      output += c.toString('utf8');
      checkReady();
    });
    child.stderr.on('data', (c) => {
      output += c.toString('utf8');
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      reject(new Error(`hub.mjs exited prematurely (${code})\nOutput:\n${output}`));
    });
  });
}

function openSseCollector(urlStr) {
  return new Promise((resolveReady, rejectReady) => {
    const parsed = new URL(urlStr);
    const events = [];
    let buffer = '';
    let curEvent = 'message';
    let curData = [];
    let ready = false;
    let waiter = null;

    const checkWaiter = () => {
      if (waiter && waiter.matchFn(events)) {
        const w = waiter;
        waiter = null;
        clearTimeout(w.timer);
        req.destroy();
        w.resolve(events.slice());
      }
    };

    const req = http.get(
      {
        hostname: parsed.hostname,
        port: Number.parseInt(parsed.port, 10),
        path: `${parsed.pathname}${parsed.search}`,
        headers: { Accept: 'text/event-stream' },
      },
      (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          let idx;
          while ((idx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, idx).replace(/\r$/, '');
            buffer = buffer.slice(idx + 1);
            if (line === '') {
              if (curData.length > 0 || curEvent !== 'message') {
                let data;
                const raw = curData.join('\n');
                try {
                  data = JSON.parse(raw);
                } catch {
                  data = raw;
                }
                events.push({ event: curEvent, data });
                curEvent = 'message';
                curData = [];
                if (!ready && events.some((e) => e.event === 'connected')) {
                  ready = true;
                  resolveReady({
                    waitFor(matchFn, timeoutMs = 10000) {
                      if (matchFn(events)) {
                        req.destroy();
                        return Promise.resolve(events.slice());
                      }
                      return new Promise((resolve, reject) => {
                        const timer = setTimeout(() => {
                          waiter = null;
                          req.destroy();
                          reject(new Error(`SSE timed out; collected events=${JSON.stringify(events)}`));
                        }, timeoutMs);
                        waiter = { matchFn, resolve, reject, timer };
                      });
                    },
                    close() {
                      req.destroy();
                    },
                  });
                }
                checkWaiter();
              }
            } else if (line.startsWith('event:')) {
              curEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              curData.push(line.slice(5).trimStart());
            }
          }
        });
      }
    );
    req.on('error', (err) => {
      if (!ready) rejectReady(err);
      else if (waiter) {
        clearTimeout(waiter.timer);
        waiter.reject(err);
        waiter = null;
      }
    });
  });
}

describe('Hub, Project/Worktree Isolation, Locks, Pet Widget & Bridge', { concurrency: 2 }, () => {
  it('MVP-R1.1: projectId/worktreeId isolation, win32 path normalization & concurrent registry.lock race', async () => {
    await withTempDir('dck-hub-r1-', async (tmp) => {
      const hubDir = path.join(tmp, 'hub');
      const repoA = await createGitRepoAsync(path.join(tmp, 'repo-a'), { 'src/a.js': 'export const a = 1;\n' });
      const repoB = await createGitRepoAsync(path.join(tmp, 'repo-b'), { 'src/b.js': 'export const b = 2;\n' });
      const wtA = path.join(tmp, 'repo-a-wt-feat');
      await runGitAsync(repoA, ['worktree', 'add', '-b', 'feat-auth', wtA, 'HEAD']);

      const canonMain = fsGitMod.resolveCanonicalProjectRoot(repoA);
      const canonWt = fsGitMod.resolveCanonicalProjectRoot(wtA);
      const canonB = fsGitMod.resolveCanonicalProjectRoot(repoB);

      assert.equal(canonMain.projectId, canonWt.projectId, 'Main repo and linked worktree must share projectId');
      assert.notEqual(canonMain.worktreeId, canonWt.worktreeId, 'Linked worktree must have distinct worktreeId');
      assert.equal(canonMain.isMainWorktree, true);
      assert.equal(canonWt.isMainWorktree, false);
      assert.notEqual(canonMain.projectId, canonB.projectId, 'Distinct repos must have distinct projectIds');

      if (IS_WIN) {
        const normUpper = fsGitMod.normalizeCanonicalPath('D:\\App');
        const normLowerSlash = fsGitMod.normalizeCanonicalPath('d:/app/');
        assert.equal(normUpper, normLowerSlash);
        assert.equal(
          fsGitMod.sha256Buffer(normUpper).slice(0, 12),
          fsGitMod.sha256Buffer(normLowerSlash).slice(0, 12)
        );
      }

      // Concurrent registry.lock race across 6 worker processes
      const raceProjects = [];
      for (let i = 0; i < 6; i += 1) {
        const d = path.join(tmp, `race-proj-${i}`);
        fs.mkdirSync(d, { recursive: true });
        raceProjects.push(d);
      }
      const regModUrl = pathToFileURL(path.join(KIT_SOURCE_ROOT, 'kit/tools/lib/hub-registry.mjs')).href;
      await Promise.all(
        raceProjects.map((dir, idx) => {
          const code = `import { registerProject } from ${JSON.stringify(regModUrl)}; registerProject(${JSON.stringify(dir)}, { name: "race-${idx}" }, { hubDir: ${JSON.stringify(hubDir)} });`;
          return new Promise((resolve, reject) => {
            const c = spawn(process.execPath, ['--input-type=module', '-e', code], {
              cwd: KIT_SOURCE_ROOT,
              env: baseProcessEnv({ DEV_COACH_HUB_DIR: hubDir }),
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true,
            });
            let errOut = '';
            c.stderr.on('data', (d) => { errOut += d.toString('utf8'); });
            c.on('close', (status) => (status === 0 ? resolve() : reject(new Error(errOut))));
          });
        })
      );

      const reg = hubRegistryMod.readRegistry(hubDir);
      assert.equal(reg.schemaVersion, 2);
      assert.equal(reg.projects.length, 6, 'All 6 concurrent registrations must survive registry.lock');

      // Graceful read-only / unwritable hubDir fallback
      const blockerFile = path.join(tmp, 'not-a-dir');
      writeTextFile(blockerFile, 'readonly-blocker');
      const degRes = hubRegistryMod.tryRegisterProject(repoA, { name: 'a' }, { hubDir: blockerFile });
      assert.equal(degRes.ok, false);
      assert.equal(degRes.degraded, true);
    });
  });

  it('MVP-R1.2: hub.lock stale dead-PID/dead-HTTP recovery vs live-Hub non-eviction', async () => {
    await withTempDir('dck-hub-lock-', async (tmp) => {
      const hubDir = path.join(tmp, 'hub-lock');
      fs.mkdirSync(hubDir, { recursive: true });
      const deadPort = await probeFreePort();

      // 1. Stale dead-PID + dead-HTTP lock is evicted and recovered
      writeTextFile(path.join(hubDir, 'hub.lock'), '999999\n');
      hubRegistryMod.writeHubInfo(hubDir, {
        pid: 999999,
        port: deadPort,
        focusedProjectId: null,
        focusedWorktreeId: null,
      });
      const acq = await hubRegistryMod.acquireHubLock(hubDir, { probeTimeoutMs: 200, waitTimeoutMs: 2000 });
      assert.equal(acq.acquired, true, 'Stale dead-PID + dead-HTTP lock must be evicted');
      hubRegistryMod.releaseHubLock(hubDir, process.pid);

      // 2. Live Hub is NOT evicted; second hub.mjs without --port reuses live Hub
      const repo = await createGitRepoAsync(path.join(tmp, 'repo-live'), { 'index.js': '1\n' });
      const hub = await startHubServer(hubDir, { projectDir: repo });
      try {
        const check = await hubRegistryMod.checkLiveHub(hubDir, 500);
        assert.equal(check.alive, true);
        assert.equal(check.httpAlive, true);

        const secondLock = await hubRegistryMod.acquireHubLock(hubDir, { probeTimeoutMs: 300, waitTimeoutMs: 1500 });
        assert.equal(secondLock.acquired, false);
        assert.equal(secondLock.reused, true);
        assert.equal(secondLock.hubJson.port, hub.port);

        const hubScript = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'hub.mjs');
        const reuseCli = await runNodeAsync(hubScript, ['--json'], {
          cwd: KIT_SOURCE_ROOT,
          env: { DEV_COACH_HUB_DIR: hubDir },
        });
        const reuseJson = parseJsonStrict(reuseCli.stdout, 'hub.mjs reuse live hub');
        assert.equal(reuseJson.ok, true);
        assert.equal(reuseJson.reused, true);
        assert.equal(reuseJson.port, hub.port);
      } finally {
        await killProcessTree(hub.child);
      }
    });
  });

  it('MVP-R1.3 + P1-M4 + P2-M3: Hub HTTP/SSE APIs, focus switch, worktree action routing, Pet Widget, Bridge & cost budgets', async () => {
    await withTempDir('dck-hub-api-', async (tmp) => {
      const hubDir = path.join(tmp, 'hub-api');
      const repoA = await createGitRepoAsync(path.join(tmp, 'app-alpha'), { 'src/a.js': 'export const a = 1;\n' });
      const repoB = await createGitRepoAsync(path.join(tmp, 'app-beta'), { 'src/b.js': 'export const b = 2;\n' });
      await bootstrapRepoAsync(repoA, ['cursor', 'codex']);
      await bootstrapRepoAsync(repoB, ['cursor', 'codex']);
      await runToolAsync(repoA, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'ui', '--project-name', 'alpha', '--json']);
      await runToolAsync(repoB, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--project-name', 'beta', '--json']);
      await runToolAsync(repoA, 'progress.mjs', ['init-milestone', '--slug', 'm-alpha', '--id', 'M1', '--title', 'Alpha', '--tasks-json', '[]', '--json']);
      await runToolAsync(repoB, 'progress.mjs', ['init-milestone', '--slug', 'm-beta', '--id', 'M1', '--title', 'Beta', '--tasks-json', '[]', '--json']);

      const wtBRes = parseJsonStrict(
        (await runToolAsync(repoB, 'worktree.mjs', ['create', '--slug', 'wt-pay', '--json'])).stdout,
        'worktree create wt-pay'
      );
      assert.equal(wtBRes.ok, true);
      const wtBDir = wtBRes.worktreeDir || wtBRes.worktreePath || wtBRes.canonicalPath;

      const regA = hubRegistryMod.registerProject(repoA, { name: 'alpha', category: 'ui' }, { hubDir });
      const regB = hubRegistryMod.registerProject(repoB, { name: 'beta', category: 'non-ui' }, { hubDir });
      const regWt = hubRegistryMod.upsertWorktree(regB.projectId, {
        canonicalPath: wtBDir,
        slug: 'wt-pay',
        branch: wtBRes.branch,
      }, { hubDir });

      const hub = await startHubServer(hubDir, { noRegister: true });
      const bridge = new PetShellBridge({ hubUrl: hub.url, autoReconnect: false });
      try {
        // 1. UI & Pet Widget routes
        const rootHtml = await httpRequest(`${hub.url}/`);
        assert.equal(rootHtml.status, 200);
        assert.ok(rootHtml.body.includes('Dev Coach') && rootHtml.body.includes('dcPetWidget'));

        const widgetHtml = await httpRequest(`${hub.url}/pet-widget`);
        assert.equal(widgetHtml.status, 200);
        assert.ok(widgetHtml.body.includes('pet') || widgetHtml.body.includes('桌宠'));

        // 2. Summary, Projects, Status, Dynamic focus switch
        const sum = parseJsonStrict((await httpRequest(`${hub.url}/api/hub/summary`)).body, 'hub summary');
        assert.equal(sum.ok, true);
        assert.equal(sum.protocolVersion, 2);
        assert.equal(sum.totalProjects, 2);
        assert.equal(sum.contextCapacity.confidence, 'estimated');

        const projList = parseJsonStrict((await httpRequest(`${hub.url}/api/projects`)).body, 'api/projects');
        assert.equal(projList.projects.length, 2);

        const stA = parseJsonStrict((await httpRequest(`${hub.url}/api/projects/${regA.projectId}/state`)).body, 'project A state');
        assert.equal(stA.ok, true);
        assert.equal(stA.projectId, regA.projectId);

        const hlA = parseJsonStrict((await httpRequest(`${hub.url}/api/hub/projects/${regA.projectId}/health`)).body, 'project A health');
        assert.equal(hlA.ok, true);

        // Dynamic legacy /api/status tracks focused project
        await httpRequest(`${hub.url}/api/hub/projects/${regA.projectId}/focus`, { method: 'POST', body: {} });
        const legacyA = parseJsonStrict((await httpRequest(`${hub.url}/api/status`)).body, 'legacy status A');
        assert.equal(legacyA.hub.focusedProjectId, regA.projectId);
        assert.equal(legacyA.milestoneProgress.slug, 'm-alpha');

        const legacyHealthA = parseJsonStrict((await httpRequest(`${hub.url}/api/health`)).body, 'legacy health A');
        assert.equal(legacyHealthA.hub.focusedProjectId, regA.projectId);

        // 3. SSE stream + PetShellBridge live sync + focus switch
        await bridge.connect({ subscribeSse: true });
        assert.equal(bridge.getState().connected, true);
        assert.equal(bridge.getState().focusedProjectId, regA.projectId);

        const sse = await openSseCollector(`${hub.url}/api/hub/events`);
        const ssePromise = sse.waitFor(
          (evts) => evts.some((e) => e.event === 'focus.changed') && evts.some((e) => e.event === 'coach.event')
        );
        await bridge.focusProject(regB.projectId, regWt.worktreeId);
        assert.equal(bridge.getState().focusedProjectId, regB.projectId);
        assert.equal(bridge.getState().focusedWorktreeId, regWt.worktreeId);

        const legacyB = parseJsonStrict((await httpRequest(`${hub.url}/api/status`)).body, 'legacy status B');
        assert.equal(legacyB.hub.focusedProjectId, regB.projectId);
        assert.equal(legacyB.hub.focusedWorktreeId, regWt.worktreeId);

        // Post an event (secret scrubbed!)
        await httpRequest(`${hub.url}/api/hub/events`, {
          method: 'POST',
          body: {
            eventId: 'evt_hub_test_1',
            projectId: regB.projectId,
            agentType: 'codex',
            eventType: 'model.usage',
            sourceTier: 'session_log_tail',
            payload: {
              confidence: 'metered',
              tokensUsed: 750,
              tokenLimit: 1000,
              secretLeak: 'sk-proj-1234567890abcdefghij123456',
            },
          },
        });
        const sseEvents = await ssePromise;
        const coachEvt = sseEvents.find((e) => e.event === 'coach.event');
        assert.ok(coachEvt, 'SSE must emit coach.event');
        assert.equal(coachEvt.data.payload.secretLeak, '<REDACTED>');

        // 4. Steward action with worktree CWD routing via PetShellBridge
        const guidanceId = 'gd_wt_route_test';
        writeTextFile(
          path.join(wtBDir, '.dev-coach', 'steward-inbox.json'),
          JSON.stringify({
            schemaVersion: 2,
            projectId: regB.projectId,
            worktreeId: regWt.worktreeId,
            pending: [
              {
                guidanceId,
                guardId: 'G2_SPEC_DRIFT',
                status: 'unread',
                choices: [{ key: 'A', label: 'Backlog', action: 'append_backlog' }],
              },
            ],
          })
        );
        const actRes = await bridge.dispatchStewardAction(regB.projectId, {
          guidanceId,
          guardId: 'G2_SPEC_DRIFT',
          choiceKey: 'A',
          actionId: 'append_backlog',
          worktreeId: regWt.worktreeId,
          params: { note: 'worktree scoped note' },
        });
        assert.equal(actRes.ok, true);
        assert.ok(fs.readFileSync(path.join(wtBDir, 'specs', 'backlog.md'), 'utf8').includes('worktree scoped note'));

        // 5. P2-M3: cost budget + /api/cost/summary + /api/hub/summary alert aggregation
        const budgetRes = parseJsonStrict(
          (
            await httpRequest(`${hub.url}/api/hub/projects/${regB.projectId}/cost-budget`, {
              method: 'POST',
              body: { monthlyTokenBudget: 1000, softWarnRatio: 0.7, hardLimitRatio: 0.85 },
            })
          ).body,
          'set cost budget'
        );
        assert.equal(budgetRes.ok, true);
        assert.equal(budgetRes.projectTelemetry.budgetAlert, 'SOFT_WARN');

        await httpRequest(`${hub.url}/api/hub/events`, {
          method: 'POST',
          body: {
            eventId: 'evt_hub_cost_2',
            projectId: regB.projectId,
            agentType: 'codex',
            eventType: 'model.usage',
            sourceTier: 'session_log_tail',
            payload: { confidence: 'metered', deltaTokens: 200, tokensUsed: 950, tokenLimit: 1000 },
          },
        });
        const costSum = parseJsonStrict((await httpRequest(`${hub.url}/api/cost/summary`)).body, 'cost summary');
        assert.equal(costSum.ok, true);
        assert.ok(costSum.costTelemetry.budgetAlertsCount >= 1);
        const bProjCost = costSum.costTelemetry.projects[regB.projectId];
        assert.equal(bProjCost.budgetAlert, 'HARD_LIMIT');
      } finally {
        await bridge.disconnect();
        await killProcessTree(hub.child);
      }

      // Offline PetShellBridge graceful fallback
      const offlinePort = await probeFreePort();
      const offlineBridge = new PetShellBridge({ hubUrl: `http://127.0.0.1:${offlinePort}`, requestTimeoutMs: 300, autoReconnect: false });
      const offSnap = await offlineBridge.connect({ subscribeSse: false });
      assert.equal(offSnap.connected, false);
      assert.equal(offSnap.petState, 'sleeping');
      await offlineBridge.disconnect();
    });
  });

  it('MVP-R1.4 + R4: standalone board.mjs (4173 compat) and v1.1 config/milestone switch-milestone G4 handoff', async () => {
    await withTempDir('dck-board-compat-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'compat-proj'), { 'src/app.js': 'export const ok = 1;\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);
      // Legacy v1.1 config without hub/pet/steward nested blocks
      writeTextFile(
        path.join(proj, '.dev-coach', 'config.json'),
        JSON.stringify({ version: 1, mode: 'managed', projectCategory: 'non-ui', projectName: 'compat', adapters: ['cursor', 'codex'] }, null, 2)
      );
      await runToolAsync(proj, 'progress.mjs', ['init-milestone', '--slug', 'm1', '--id', 'M1', '--title', 'First', '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Step 1', status: 'in_progress' }]), '--json']);
      await runToolAsync(proj, 'progress.mjs', ['init-milestone', '--slug', 'm2', '--id', 'M2', '--title', 'Second', '--tasks-json', JSON.stringify([{ id: 'T2', title: 'Step 2', status: 'in_progress' }]), '--json']);

      const switchRes = parseJsonStrict(
        (await runToolAsync(proj, 'progress.mjs', ['switch-milestone', '--slug', 'm1', '--json'])).stdout,
        'switch-milestone G4'
      );
      assert.equal(switchRes.ok, true);
      const g4Handoff = switchRes.g4Handoff || switchRes.handoff;
      assert.ok(g4Handoff && g4Handoff.handoffPath, 'switch-milestone with other in-progress milestone should create G4 handoff');
      assert.ok(fs.existsSync(path.join(proj, g4Handoff.handoffPath)));

      // Standalone board.mjs backward compatibility
      await withBoardServer(proj, async (srv) => {
        const st = parseJsonStrict((await httpRequest(`${srv.url}/api/status`)).body, 'board /api/status');
        assert.equal(st.milestoneProgress.slug, 'm1');
        const hl = parseJsonStrict((await httpRequest(`${srv.url}/api/health`)).body, 'board /api/health');
        assert.equal(hl.ok, true);
      });
    });
  });

  it('G2-REG: readonly hubDir fast degrade, worktree remove unmount, alreadyEvaluated telemetry dedup & dead-Hub focus preservation', async () => {
    await withTempDir('dck-hub-g2reg-', async (tmp) => {
      // 1. isReadonlyFsError & hub.mjs fast degrade without 10s hub.lock hang
      assert.equal(hubRegistryMod.isReadonlyFsError({ code: 'EROFS', message: 'read-only fs' }), true);
      assert.equal(hubRegistryMod.isReadonlyFsError({ code: 'EACCES', message: 'permission denied' }), true);
      assert.equal(
        hubRegistryMod.isReadonlyFsError(Object.assign(new Error('outer'), { cause: { code: 'EPERM' } })),
        true
      );
      const roHubDir = path.join(tmp, 'readonly-hub');
      fs.mkdirSync(roHubDir, { recursive: true });
      const repoRo = await createGitRepoAsync(path.join(tmp, 'repo-ro'), { 'src/app.js': 'export const r = 1;\n' });
      const roPort = await probeFreePort();
      const roPreload = `data:text/javascript,${encodeURIComponent(
        `import fs from 'node:fs'; const origOpen = fs.openSync; fs.openSync = function(p, ...rest) { if (typeof p === 'string' && p.endsWith('hub.lock')) { const e = new Error('EROFS: read-only file system'); e.code = 'EROFS'; throw e; } return origOpen.call(this, p, ...rest); };`
      )}`;
      const roStartedAt = Date.now();
      const roChild = spawn(
        process.execPath,
        ['--import', roPreload, path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'hub.mjs'), '--port', String(roPort), '--no-register'],
        {
          cwd: repoRo,
          env: baseProcessEnv({ DEV_COACH_HUB_DIR: roHubDir }),
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        }
      );
      let roOut = '';
      roChild.stdout.on('data', (c) => { roOut += c.toString('utf8'); });
      roChild.stderr.on('data', (c) => { roOut += c.toString('utf8'); });
      try {
        for (let i = 0; i < 60; i += 1) {
          if (roChild.exitCode !== null) {
            throw new Error(`Readonly hub exited prematurely (${roChild.exitCode}): ${roOut}`);
          }
          try {
            const ping = await httpRequest(`http://127.0.0.1:${roPort}/api/hub/summary`);
            if (ping.status === 200) break;
          } catch {}
          await new Promise((r) => setTimeout(r, 80));
        }
        const elapsed = Date.now() - roStartedAt;
        assert.ok(elapsed < 8000, `readonly hubDir must degrade rapidly without 10s lock hang (took ${elapsed}ms)`);
        const sumRes = await httpRequest(`http://127.0.0.1:${roPort}/api/hub/summary`);
        assert.equal(sumRes.status, 200);
        assert.ok(roOut.includes('只读') || roOut.includes('无锁内存模式'), `expected readonly warning in hub output, got: ${roOut}`);
      } finally {
        await killProcessTree(roChild);
      }

      // 2. worktree.mjs remove deletes dir & unmounts from registry.json; 3. alreadyEvaluated avoids double count; 4. dead-Hub focus preserved
      const hubDir = path.join(tmp, 'hub-reg');
      const repoA = await createGitRepoAsync(path.join(tmp, 'repo-a'), { 'src/a.js': 'export const a = 1;\n' });
      const repoB = await createGitRepoAsync(path.join(tmp, 'repo-b'), { 'src/b.js': 'export const b = 2;\n' });
      await bootstrapRepoAsync(repoA, ['cursor', 'codex']);
      await bootstrapRepoAsync(repoB, ['cursor', 'codex']);

      const regA = hubRegistryMod.registerProject(repoA, { name: 'alpha', category: 'non-ui' }, { hubDir });
      const regB = hubRegistryMod.registerProject(repoB, { name: 'beta', category: 'non-ui' }, { hubDir });

      const wtCreate = parseJsonStrict(
        (await runToolAsync(repoB, 'worktree.mjs', ['create', '--slug', 'wt-unmount', '--json'], { env: { DEV_COACH_HUB_DIR: hubDir } })).stdout,
        'create wt-unmount'
      );
      const wtDir = wtCreate.worktreeDir || wtCreate.canonicalPath;
      assert.ok(wtDir && fs.existsSync(wtDir));
      const wtUpserted = hubRegistryMod.upsertWorktree(regB.projectId, { canonicalPath: wtDir, slug: 'wt-unmount', branch: wtCreate.branch }, { hubDir });
      const wtId = wtUpserted.worktreeId || (wtUpserted.worktree && wtUpserted.worktree.worktreeId);
      assert.ok(wtId);

      // Seed dead Hub lock + dead hub.json pointing focus at regB + wtId
      const deadPort = await probeFreePort();
      writeTextFile(path.join(hubDir, 'hub.lock'), '999999\n');
      hubRegistryMod.writeHubInfo(hubDir, {
        pid: 999999,
        port: deadPort,
        focusedProjectId: regB.projectId,
        focusedWorktreeId: wtId,
      });

      const liveHub = await startHubServer(hubDir, { noRegister: true });
      try {
        // 4. Dead-Hub focus preservation
        const summaryAfterRecovery = parseJsonStrict((await httpRequest(`${liveHub.url}/api/hub/summary`)).body, 'recovered summary');
        assert.equal(summaryAfterRecovery.focusedProjectId, regB.projectId, 'Must preserve focusedProjectId across dead-Hub recovery');
        assert.equal(summaryAfterRecovery.focusedWorktreeId, wtId, 'Must preserve focusedWorktreeId across dead-Hub recovery');

        // 3. steward.mjs forwards alreadyEvaluated: true -> cost-telemetry records once without double counting
        const stOut = parseJsonStrict(
          (
            await runToolAsync(
              repoA,
              'steward.mjs',
              [
                'eval',
                '--event-json',
                JSON.stringify({
                  eventId: 'evt_steward_once_1',
                  eventType: 'model.usage',
                  payload: { confidence: 'metered', deltaTokens: 150, tokensUsed: 300, tokenLimit: 1000 },
                }),
                '--target',
                repoA,
                '--json',
              ],
              { env: { DEV_COACH_HUB_DIR: hubDir } }
            )
          ).stdout,
          'steward eval with live hub'
        );
        assert.equal(stOut.ok, true);
        const costSum = parseJsonStrict((await httpRequest(`${liveHub.url}/api/cost/summary`)).body, 'cost summary');
        const aCost = costSum.costTelemetry.projects[regA.projectId];
        assert.equal(aCost.meteredTokens, 300, 'alreadyEvaluated Hub sync must record meteredTokens once without double counting');
        const stewardState = JSON.parse(fs.readFileSync(path.join(repoA, '.dev-coach', 'steward-state.json'), 'utf8'));
        assert.equal(stewardState.proxyMetrics.turns, 0, 'model.usage alreadyEvaluated must not double-count proxy turns');

        // 2. worktree.mjs remove deletes dir & unmounts from registry.json even after deletion
        const rmRes = parseJsonStrict(
          (await runToolAsync(repoB, 'worktree.mjs', ['remove', '--slug', 'wt-unmount', '--force', '--json'], { env: { DEV_COACH_HUB_DIR: hubDir } })).stdout,
          'worktree remove'
        );
        assert.equal(rmRes.ok, true);
        assert.equal(fs.existsSync(wtDir), false, 'worktree directory must be removed');
        const regAfter = hubRegistryMod.readRegistry(hubDir);
        const regBEntry = regAfter.projects.find((p) => p.projectId === regB.projectId);
        assert.equal(
          (regBEntry.activeWorktrees || []).some((w) => w.slug === 'wt-unmount'),
          false,
          'worktree must be unmounted from registry.json after directory removal'
        );
      } finally {
        await killProcessTree(liveHub.child);
      }
    });
  });
});
