import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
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
  runNodeRaw,
  runToolAsync,
  withTempDir,
  writeSpecStages,
  writeTextFile,
  writeTreeFiles,
} from './helpers/e2e-helpers.mjs';

const secretScrubMod = await import(pathToFileURL(path.join(KIT_SOURCE_ROOT, 'kit/tools/lib/secret-scrub.mjs')).href);
const baseAdapterMod = await import(pathToFileURL(path.join(KIT_SOURCE_ROOT, 'kit/tools/adapters/base.mjs')).href);
const stewardEngineMod = await import(pathToFileURL(path.join(KIT_SOURCE_ROOT, 'kit/tools/lib/steward-engine.mjs')).href);
const fsGitMod = await import(pathToFileURL(path.join(KIT_SOURCE_ROOT, 'kit/tools/lib/fs-git.mjs')).href);

function stewardScript(projDir) {
  const deployed = path.join(projDir, '.dev-coach', 'scripts', 'steward.mjs');
  return fs.existsSync(deployed) ? deployed : path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'steward.mjs');
}

describe('Cross-Agent Adapters, <REDACTED> Scrubbing & Context Steward G1-G5', { concurrency: 1 }, () => {
  it('MVP-R2.1: secret-scrub.mjs scrubs tokens, headers, URI creds, cycles & preserves numeric token metrics', () => {
    const skVal = ['sk', 'proj', '1234567890abcdefghij123456'].join('-');
    const ghpVal = ['ghp', '1234567890abcdefghij1234567890'].join('_');
    const akiaVal = ['AKIA', '1234567890ABCDEF'].join('');
    const rawText = [
      `OPENAI=${skVal}`,
      `OPENAI_${skVal}`,
      `GH=${ghpVal}`,
      `AWS=${akiaVal}`,
      'DB_PASSWORD=SuperSecretPass99!',
      'token=raw-tok-123456',
      '{"token":"raw-tok-json-789012"}',
      "Authorization: 'Bearer short123'",
      'Authorization: "Basic abcdef123"',
      'Authorization: Bearer my.jwt.token.payload.signature',
      'postgres://admin:ProdPass123!@db.internal:5432/prod',
    ].join('\n');

    const scrubbed = secretScrubMod.scrubText(rawText);
    assert.equal(scrubbed.includes(skVal), false);
    assert.equal(scrubbed.includes(ghpVal), false);
    assert.equal(scrubbed.includes(akiaVal), false);
    assert.equal(scrubbed.includes('SuperSecretPass99!'), false);
    assert.equal(scrubbed.includes('raw-tok-123456'), false);
    assert.equal(scrubbed.includes('raw-tok-json-789012'), false);
    assert.equal(scrubbed.includes('short123'), false);
    assert.equal(scrubbed.includes('abcdef123'), false);
    assert.equal(scrubbed.includes('my.jwt.token.payload.signature'), false);
    assert.equal(scrubbed.includes('ProdPass123!'), false);
    assert.ok(scrubbed.includes('<REDACTED>'));

    const cyclic = {
      inputTokens: 1200,
      tokens: 500,
      outputTokens: 300,
      tokensUsed: 1500,
      tokenLimit: 10000,
      token: 'bare-obj-token-secret',
      secretToken: skVal,
      headers: { Authorization: 'Basic dXNlcjpwYXNz' },
      nested: { dbPassword: 'MySecretDbPassword1!' },
    };
    cyclic.self = cyclic;
    const scrubbedObj = secretScrubMod.scrubObject(cyclic);
    assert.equal(scrubbedObj.inputTokens, 1200);
    assert.equal(scrubbedObj.tokens, 500);
    assert.equal(scrubbedObj.outputTokens, 300);
    assert.equal(scrubbedObj.tokensUsed, 1500);
    assert.equal(scrubbedObj.tokenLimit, 10000);
    assert.equal(scrubbedObj.token, '<REDACTED>');
    assert.equal(scrubbedObj.secretToken, '<REDACTED>');
    assert.equal(scrubbedObj.headers.Authorization, '<REDACTED>');
    assert.equal(scrubbedObj.nested.dbPassword, '<REDACTED>');
    assert.equal(scrubbedObj.self, '[Circular]');
  });

  it('MVP-R2.2 + P1-M1: MVP & extensible adapters (registry.mjs) detect native hooks, hookless fallbacks & .agents/skills/', async () => {
    await withTempDir('dck-adapters-', async (tmp) => {
      const ws = await createGitRepoAsync(path.join(tmp, 'ws'), { 'src/index.js': 'export const a = 1;\n' });
      const agentHome = path.join(tmp, 'agent-home');
      const prevAgentHome = process.env.DEV_COACH_AGENT_HOME;
      process.env.DEV_COACH_AGENT_HOME = agentHome;

      try {
        const adapters = await baseAdapterMod.loadRegisteredAdapters({ pollIntervalMs: 500 });
        const ids = adapters.map((a) => a.id);
        for (const expectedId of [
          'codex',
          'claudecode',
          'cursor',
          'agents-generic',
          'windsurfide',
          'clineext',
          'copilotcli',
          'opencodecli',
        ]) {
          assert.ok(ids.includes(expectedId), `loadRegisteredAdapters missing ${expectedId}`);
        }

        const byId = new Map(adapters.map((a) => [a.id, a]));
        const fakeSecret = ['sk', 'live', 'AdapterTestSecret12345678'].join('_');

        // 1. Codex: hookless session_log_tail fallback -> native_hook after configure
        const codexSession = path.join(agentHome, '.codex', 'sessions', '2026', 'rollout-1.jsonl');
        writeTextFile(
          codexSession,
          [
            JSON.stringify({ type: 'session_meta', timestamp: '2026-12-18T10:00:00Z', payload: { id: 'sess-c1', cwd: ws } }),
            JSON.stringify({ type: 'event_msg', timestamp: '2026-12-18T10:00:01Z', payload: { type: 'user_message', message: `Fix bug key=${fakeSecret}` } }),
            JSON.stringify({ type: 'event_msg', timestamp: '2026-12-18T10:00:02Z', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 400, output_tokens: 100 }, model_context_window: 1000 } } }),
          ].join('\n') + '\n'
        );
        const codexDet1 = await byId.get('codex').detect(ws);
        assert.equal(codexDet1.detected, true);
        assert.equal(codexDet1.activeTier, 'session_log_tail');
        const codexEvents = await byId.get('codex').probeFallback(ws);
        assert.ok(codexEvents.some((e) => e.eventType === 'prompt.submitted' && e.sanitized === true));
        assert.ok(!JSON.stringify(codexEvents).includes(fakeSecret), 'Codex fallback must scrub secrets');
        assert.ok(codexEvents.some((e) => e.eventType === 'model.usage' && e.payload.confidence === 'metered'));
        await byId.get('codex').ensureNotifyHook(ws);
        const codexDet2 = await byId.get('codex').detect(ws);
        assert.equal(codexDet2.activeTier, 'native_hook');

        // 2. ClaudeCode: hookless transcript_poll fallback -> native_hook after 5-stage configureHooks
        const claudeTranscript = path.join(agentHome, '.claude', 'projects', 'ws-proj', 'sess-cl1.jsonl');
        writeTextFile(
          claudeTranscript,
          [
            JSON.stringify({ type: 'user', cwd: ws, sessionId: 'sess-cl1', timestamp: '2026-12-18T10:01:00Z', message: { role: 'user', content: `Hello ${fakeSecret}` } }),
            JSON.stringify({ type: 'assistant', cwd: ws, sessionId: 'sess-cl1', timestamp: '2026-12-18T10:01:05Z', message: { role: 'assistant', model: 'claude-sonnet', usage: { input_tokens: 300, output_tokens: 200 }, stop_reason: 'end_turn', content: [] } }),
          ].join('\n') + '\n'
        );
        const clDet1 = await byId.get('claudecode').detect(ws);
        assert.equal(clDet1.detected, true);
        assert.equal(clDet1.activeTier, 'transcript_poll');
        const clEvents = await byId.get('claudecode').probeFallback(ws);
        assert.ok(clEvents.some((e) => e.eventType === 'prompt.submitted' && e.sanitized === true));
        assert.ok(!JSON.stringify(clEvents).includes(fakeSecret));
        await byId.get('claudecode').configureHooks(ws);
        const clDet2 = await byId.get('claudecode').detect(ws);
        assert.equal(clDet2.activeTier, 'native_hook');
        assert.equal((await byId.get('claudecode').getCapabilities(ws)).preToolIntercept, true);

        // 3. Cursor: hookless transcript_poll -> native_hook
        const cursorTranscript = path.join(agentHome, '.cursor', 'transcripts', 'cur-1.jsonl');
        writeTextFile(
          cursorTranscript,
          JSON.stringify({ type: 'user', cwd: ws, sessionId: 'cur-1', timestamp: '2026-12-18T10:02:00Z', text: `Cursor prompt ${fakeSecret}` }) + '\n'
        );
        const curDet1 = await byId.get('cursor').detect(ws);
        assert.equal(curDet1.detected, true);
        assert.equal(curDet1.activeTier, 'transcript_poll');
        const curEvents = await byId.get('cursor').probeFallback(ws);
        assert.ok(curEvents.some((e) => e.eventType === 'prompt.submitted'));
        assert.ok(!JSON.stringify(curEvents).includes(fakeSecret));
        await byId.get('cursor').configureHooks(ws);
        const curDet2 = await byId.get('cursor').detect(ws);
        assert.equal(curDet2.activeTier, 'native_hook');

        // 4. P1-M1 Extensible adapters: WindsurfIDE, ClineExt, CopilotCLI, OpenCodeCLI + .agents/skills/
        writeTreeFiles(ws, {
          '.windsurf/rules/app.md': '# windsurf rule\n',
          '.clinerules': '# cline rule\n',
          '.github/copilot-instructions.md': '# copilot rule\n',
          'opencode.json': '{"$schema":"https://opencode.ai/config.json"}\n',
          '.agents/skills/custom-skill/SKILL.md': '---\nname: custom-skill\ndescription: Custom workflow\n---\n# Custom\n',
        });
        writeTextFile(
          path.join(agentHome, '.windsurf', 'sessions', 'ws1.jsonl'),
          JSON.stringify({ type: 'user_message', cwd: ws, text: `Windsurf ${fakeSecret}` }) + '\n'
        );
        writeTextFile(
          path.join(agentHome, '.cline', 'tasks', 'task1', 'history.jsonl'),
          JSON.stringify({ type: 'user', cwd: ws, text: `Cline ${fakeSecret}` }) + '\n'
        );
        writeTextFile(
          path.join(agentHome, '.copilot', 'sessions', 'cop1.jsonl'),
          JSON.stringify({ type: 'user', cwd: ws, text: `Copilot ${fakeSecret}` }) + '\n'
        );
        writeTextFile(
          path.join(agentHome, '.opencode', 'sessions', 'oc1.jsonl'),
          JSON.stringify({ type: 'user', cwd: ws, text: `OpenCode ${fakeSecret}` }) + '\n'
        );

        for (const extId of ['windsurfide', 'clineext', 'copilotcli', 'opencodecli']) {
          const adapter = byId.get(extId);
          const det = await adapter.detect(ws);
          assert.equal(det.detected, true, `${extId} must detect workspace markers`);
          const evts = await adapter.probeFallback(ws);
          assert.ok(Array.isArray(evts) && evts.length >= 1, `${extId} probeFallback must emit events`);
          assert.ok(!JSON.stringify(evts).includes(fakeSecret), `${extId} must scrub secrets`);

          const watched = [];
          await adapter.startWatch(ws, (ev) => watched.push(ev));
          await adapter.stopWatch();

          const emitted = await adapter.emitGuidance('s-ext', {
            workspaceRoot: ws,
            guardId: 'G1_CAPACITY_FOCUS',
            title: `Tip for ${extId}`,
            plainReason: `Reason ${fakeSecret}`,
          });
          assert.equal(emitted.deliveredVia, 'async_inbox_and_hub');
          assert.ok(fs.existsSync(path.join(ws, '.dev-coach', 'steward-inbox.json')));
          assert.ok(!fs.readFileSync(path.join(ws, '.dev-coach', 'steward-inbox.json'), 'utf8').includes(fakeSecret));
        }

        const ocDet = await byId.get('opencodecli').detect(ws);
        assert.ok(ocDet.skills.some((s) => s.name === 'custom-skill'), 'OpenCodeCLI must discover .agents/skills/');
      } finally {
        if (prevAgentHome === undefined) delete process.env.DEV_COACH_AGENT_HOME;
        else process.env.DEV_COACH_AGENT_HOME = prevAgentHome;
      }
    });
  });

  it('MVP-R2.3: G1-G5 state machines, eventId dedup, preToolIntercept (exit 2) vs async inbox & QA_READONLY_LOCKED', async () => {
    await withTempDir('dck-steward-g1g5-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'src/app.js': 'export const x = 1;\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);
      await runToolAsync(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);
      const stScript = stewardScript(proj);

      // 1. eventId dedup prevents double-eval
      const canon = fsGitMod.resolveCanonicalProjectRoot(proj);
      const evt1 = {
        eventId: 'evt_dedup_001',
        schemaVersion: 2,
        timestamp: new Date().toISOString(),
        projectId: canon.projectId,
        workspaceRoot: canon.canonicalPath,
        agentType: 'codex',
        sessionId: 's1',
        sourceTier: 'native_hook',
        eventType: 'prompt.submitted',
        payload: { promptDigest: 'build auth' },
      };
      const eval1 = parseJsonStrict(
        (await runNodeAsync(stScript, ['eval', '--event-json', JSON.stringify(evt1), '--target', proj, '--json'], proj)).stdout,
        'eval1'
      );
      assert.equal(eval1.duplicate, false);
      assert.equal(eval1.state.proxyMetrics.turns, 1);

      const evalDup = parseJsonStrict(
        (await runNodeAsync(stScript, ['eval', '--event-json', JSON.stringify(evt1), '--target', proj, '--json'], proj)).stdout,
        'evalDup'
      );
      assert.equal(evalDup.duplicate, true);
      assert.equal(evalDup.state.proxyMetrics.turns, 1, 'Duplicate eventId must not double-count turns');

      // 2. G1_CAPACITY_FOCUS: estimated (70% / 85%) & metered (70% / 85% + G4 handoff)
      let st = stewardEngineMod.createDefaultStewardState({ projectId: canon.projectId });
      st.proxyMetrics = { turns: 17, filesTouched: 0, churnLines: 0, retries: 0 }; // 17/24 = 0.7083 >= 0.70
      const g1EstSoft = stewardEngineMod.evaluateStewardEvent(
        { eventId: 'g1_e1', eventType: 'session.idle', payload: {} },
        st
      );
      assert.equal(g1EstSoft.nextState.contextCapacity.confidence, 'estimated');
      assert.equal(g1EstSoft.nextState.contextCapacity.badge, 'SOFT_WARN');
      assert.ok(g1EstSoft.guidanceCards.some((c) => c.guardId === 'G1_CAPACITY_FOCUS' && c.code === 'SOFT_WARN'));

      const g1MeterHard = stewardEngineMod.evaluateStewardEvent(
        { eventId: 'g1_m1', eventType: 'model.usage', payload: { confidence: 'metered', tokensUsed: 860, tokenLimit: 1000 } },
        st
      );
      assert.equal(g1MeterHard.nextState.contextCapacity.confidence, 'metered');
      assert.equal(g1MeterHard.nextState.contextCapacity.badge, 'HARD_ROTATE');
      assert.equal(g1MeterHard.handoffRequired, true);
      assert.ok(g1MeterHard.guidanceCards.some((c) => c.guardId === 'G4_SESSION_HANDOFF'));

      // Trigger G4 handoff via CLI and verify <= 1200 char Starter Prompt + 6 sections + <REDACTED>
      const skLeak = ['sk', 'proj', 'HandoffSecret1234567890abcd'].join('-');
      const g4Cli = parseJsonStrict(
        (
          await runNodeAsync(
            stScript,
            [
              'eval',
              '--event-json',
              JSON.stringify({
                eventId: 'evt_g4_hard',
                eventType: 'model.usage',
                payload: { confidence: 'metered', tokensUsed: 900, tokenLimit: 1000, note: skLeak },
              }),
              '--target',
              proj,
              '--json',
            ],
            proj
          )
        ).stdout,
        'g4 cli handoff'
      );
      assert.ok(g4Cli.handoff && g4Cli.handoff.handoffPath);
      assert.ok(g4Cli.handoff.starterPrompt.length <= 1200);
      const handoffMd = fs.readFileSync(path.join(proj, g4Cli.handoff.handoffPath), 'utf8');
      assert.ok(!handoffMd.includes(skLeak));
      for (const sec of ['## 1. 当前目标', '## 2. 所处门禁与波次', '## 3. 已完成 vs 剩余任务', '## 4. 已验证关键文件', '## 5. 红线与 <REDACTED>', '## 6. 下一步唯一命令']) {
        assert.ok(handoffMd.includes(sec), `Handoff doc missing section ${sec}`);
      }

      // 3. G3_PHASE_PURITY 5 states & preToolIntercept exit 2 vs QA_READONLY_LOCKED Stop hook
      for (const ph of ['grill', 'apply', 's-lane', 'qa', 'idle']) {
        const phRes = parseJsonStrict(
          (await runNodeAsync(stScript, ['phase', '--enter', ph, '--target', proj, '--json'], proj)).stdout,
          `phase ${ph}`
        );
        assert.equal(phRes.ok, true);
      }
      await runNodeAsync(stScript, ['phase', '--enter', 'grill', '--target', proj, '--json'], proj);
      const preToolBlock = runNodeRaw(
        stScript,
        [
          'hook',
          '--agent',
          'claudecode',
          '--event',
          'PreToolUse',
          '--event-json',
          JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: 'src/app.js' } }),
          '--target',
          proj,
        ],
        proj
      );
      assert.equal(preToolBlock.status, 2, 'PreToolUse block in GRILL_SPEC_LOCKED must exit 2');
      const blockJson = parseJsonStrict(preToolBlock.stdout, 'preToolIntercept output');
      assert.equal(blockJson.decision, 'block');
      assert.equal(blockJson.guidanceCard.guardId, 'G3_PHASE_PURITY');

      // Writing specs/ in GRILL_SPEC_LOCKED is allowed
      const specAllowed = parseJsonStrict(
        (
          await runNodeAsync(
            stScript,
            [
              'hook',
              '--agent',
              'claudecode',
              '--event',
              'PreToolUse',
              '--event-json',
              JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: 'specs/active/feat/brief.md' } }),
              '--target',
              proj,
              '--json',
            ],
            proj
          )
        ).stdout,
        'spec edit allowed'
      );
      assert.equal(specAllowed.blocked, false);

      // QA_READONLY_LOCKED resists generic Stop hook when qa-check fails / no release report
      await runNodeAsync(stScript, ['phase', '--enter', 'qa', '--target', proj, '--json'], proj);
      const stopWhileFail = parseJsonStrict(
        (
          await runNodeAsync(
            stScript,
            ['hook', '--agent', 'claudecode', '--event', 'Stop', '--target', proj, '--json'],
            proj
          )
        ).stdout,
        'Stop while qa fails'
      );
      assert.equal(stopWhileFail.purityState, 'QA_READONLY_LOCKED', 'Stop hook must NOT unlock QA_READONLY_LOCKED when qa-check fails');

      // Add passing release report -> Stop hook unlocks QA_READONLY_LOCKED
      writeTextFile(
        path.join(proj, 'qa/reports/2026-12-18-release-test.md'),
        [
          '# 交付整体测试报告（proj）',
          '- 结论: 建议交付',
          '## 测试基准与范围',
          '- 核心',
          '## 自动验证证据',
          '- 通过',
          '## 缺陷清单（缺陷单）',
          '无',
          '## 人工终检清单',
          '1. 确认',
        ].join('\n')
      );
      const stopWhenPass = parseJsonStrict(
        (
          await runNodeAsync(
            stScript,
            ['hook', '--agent', 'claudecode', '--event', 'Stop', '--target', proj, '--json'],
            proj
          )
        ).stdout,
        'Stop when qa passes'
      );
      assert.notEqual(stopWhenPass.purityState, 'QA_READONLY_LOCKED');

      // 4. G5_LOOP_SCOPE_BREAKER: 2nd-round premise check -> premise unlock -> 3rd-round breaker + oscillation + destructive cmd
      await runNodeAsync(stScript, ['phase', '--enter', 'apply', '--target', proj, '--json'], proj);
      const failPayload = { passed: false, error: 'TypeError: Cannot read properties of undefined at 2026-12-18T10:00:00Z /tmp/a.js:12:3' };
      await runNodeAsync(
        stScript,
        ['eval', '--event-json', JSON.stringify({ eventId: 'g5_1', eventType: 'test.result', payload: failPayload }), '--target', proj, '--json'],
        proj
      );
      const g5Round2 = parseJsonStrict(
        (
          await runNodeAsync(
            stScript,
            ['eval', '--event-json', JSON.stringify({ eventId: 'g5_2', eventType: 'test.result', payload: failPayload }), '--target', proj, '--json'],
            proj
          )
        ).stdout,
        'g5 round 2'
      );
      assert.equal(g5Round2.blocked, true);
      assert.equal(g5Round2.state.premiseCheckPending, true);
      assert.equal(g5Round2.primaryGuidance.code, 'PREMISE_CHECK_REQUIRED');

      // 3rd edit blocked before premise --note
      const blocked3rdEdit = runNodeRaw(
        stScript,
        ['eval', '--pre-tool', '--event-json', JSON.stringify({ eventId: 'g5_edit_blk', eventType: 'tool.before', payload: { toolName: 'Edit', targetFiles: ['src/app.js'] } }), '--target', proj],
        proj
      );
      assert.equal(blocked3rdEdit.status, 2);

      // Record premise -> unlocks premiseCheckPending
      const premRes = parseJsonStrict(
        (await runNodeAsync(stScript, ['premise', '--note', 'Verified user object is null before login', '--target', proj, '--json'], proj)).stdout,
        'steward premise'
      );
      assert.equal(premRes.premiseCheckPending, false);

      // 3rd failure -> BREAKER_OPEN
      const g5Round3 = parseJsonStrict(
        (
          await runNodeAsync(
            stScript,
            ['eval', '--event-json', JSON.stringify({ eventId: 'g5_3', eventType: 'test.result', payload: failPayload }), '--target', proj, '--json'],
            proj
          )
        ).stdout,
        'g5 round 3'
      );
      assert.equal(g5Round3.blocked, true);
      assert.equal(g5Round3.state.breakerOpen, true);
      assert.equal(g5Round3.primaryGuidance.code, 'BREAKER_OPEN');

      // Pure unit checks for A<->B oscillation & destructive command
      let oscState = stewardEngineMod.createDefaultStewardState({ projectId: canon.projectId });
      for (let i = 0; i < 6; i += 1) {
        const f = i % 2 === 0 ? 'src/a.js' : 'src/b.js';
        const r = stewardEngineMod.evaluateStewardEvent(
          { eventId: `osc_${i}`, eventType: 'file.edited', payload: { targetFiles: [f] } },
          oscState
        );
        oscState = r.nextState;
        if (i === 5) {
          assert.equal(r.blocked, true);
          assert.equal(r.nextState.breakerReason, 'file_oscillation');
        }
      }
      const ddlBlock = runNodeRaw(
        stScript,
        [
          'hook',
          '--agent',
          'cursor',
          '--event',
          'beforeShellExecution',
          '--event-json',
          JSON.stringify({ command: 'psql -c "DROP TABLE users;"' }),
          '--target',
          proj,
        ],
        proj
      );
      assert.equal(ddlBlock.status, 2);
      assert.equal(parseJsonStrict(ddlBlock.stdout).guidanceCard.metadata.reason, 'destructive_command');
    });
  });

  it('MVP-R2.4: G2_SPEC_DRIFT 3 choices + empty-repo HEAD-safe worktree creation', async () => {
    await withTempDir('dck-steward-g2-', async (tmp) => {
      // 0-commit repo with git identity configured
      const emptyRepo = await createGitRepoAsync(path.join(tmp, 'empty-repo'), { 'README.md': '# Demo\n' }, { commits: false });
      const wtTool = path.join(KIT_SOURCE_ROOT, 'scripts', 'bootstrap.mjs');
      await runNodeAsync(wtTool, ['--target', emptyRepo, '--agents', 'cursor,codex'], { cwd: KIT_SOURCE_ROOT });
      await runToolAsync(emptyRepo, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);
      writeSpecStages(emptyRepo, 'core-feat', { briefApproved: true, category: 'non-ui', prototypeApproved: true, architectureApproved: true, milestoneApproved: true });
      await runToolAsync(emptyRepo, 'progress.mjs', ['init-milestone', '--slug', 'core-feat', '--id', 'M1', '--title', 'Core', '--tasks-json', '[]', '--json']);

      const stScript = stewardScript(emptyRepo);
      await runNodeAsync(stScript, ['phase', '--enter', 'apply', '--target', emptyRepo, '--json'], emptyRepo);

      // G2 drift prompt submitted -> creates async steward-inbox.json card with 3 choices
      const driftRes = parseJsonStrict(
        (
          await runNodeAsync(
            stScript,
            [
              'eval',
              '--event-json',
              JSON.stringify({
                eventId: 'evt_g2_drift',
                eventType: 'prompt.submitted',
                payload: { promptDigest: '顺便加一个后台管理页面', mentionsOutOfScopeTarget: true },
              }),
              '--target',
              emptyRepo,
              '--json',
            ],
            emptyRepo
          )
        ).stdout,
        'g2 drift'
      );
      const g2Card = driftRes.guidanceCards.find((c) => c.guardId === 'G2_SPEC_DRIFT');
      assert.ok(g2Card, 'Must emit G2_SPEC_DRIFT card');
      assert.equal(g2Card.choices.length, 3);

      // Choice A -> append_backlog
      const actA = parseJsonStrict(
        (
          await runNodeAsync(
            stScript,
            ['action', '--guidance-id', g2Card.guidanceId, '--choice', 'A', '--params', JSON.stringify({ note: 'G2 deferred item' }), '--target', emptyRepo, '--json'],
            emptyRepo
          )
        ).stdout,
        'g2 choice A'
      );
      assert.equal(actA.actionResult.action, 'append_backlog');
      assert.ok(fs.readFileSync(path.join(emptyRepo, 'specs', 'backlog.md'), 'utf8').includes('G2 deferred item'));

      // Choice B on 0-commit repo -> safely runs checkpoint.mjs save then worktree.mjs create
      const actB = parseJsonStrict(
        (
          await runNodeAsync(
            stScript,
            ['action', '--guidance-id', g2Card.guidanceId, '--choice', 'B', '--params', JSON.stringify({ slug: 'side-admin' }), '--target', emptyRepo, '--json'],
            emptyRepo
          )
        ).stdout,
        'g2 choice B empty repo'
      );
      assert.equal(actB.actionResult.action, 'worktree_create');
      const createdWtDir = actB.actionResult.output.worktreeDir || actB.actionResult.output.worktreePath || actB.actionResult.output.canonicalPath;
      assert.ok(createdWtDir && fs.existsSync(createdWtDir));

      // Choice C -> reverts G3 to GRILL_SPEC_LOCKED
      const actC = parseJsonStrict(
        (
          await runNodeAsync(
            stScript,
            ['action', '--guidance-id', g2Card.guidanceId, '--choice', 'C', '--target', emptyRepo, '--json'],
            emptyRepo
          )
        ).stdout,
        'g2 choice C'
      );
      assert.equal(actC.purityState, 'GRILL_SPEC_LOCKED');
    });
  });

  it('G2-REG: scopeCheck object formatting, breakerOpen PreToolUse blocks & clear, sneaky DDL, adapter SSE emitGuidance, QA->APPLY restore & Stop transcript usage', async () => {
    await withTempDir('dck-steward-g2reg-', async (tmp) => {
      const hubDir = path.join(tmp, 'hub');
      const proj = await createGitRepoAsync(path.join(tmp, 'scope-proj'), {
        'src/allowed.js': 'export const a = 1;\n',
        'src/forbidden.js': 'export const f = 1;\n',
        'src/extra.js': 'export const e = 1;\n',
      });
      await bootstrapRepoAsync(proj, ['cursor', 'codex', 'claudecode']);
      await runToolAsync(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);
      writeSpecStages(proj, 'scope-feat', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
      });
      writeTextFile(
        path.join(proj, 'specs/active/scope-feat/plan.md'),
        [
          '# 开发任务拆解: scope-feat',
          '',
          '- [ ] T1: 实现核心业务逻辑',
          '',
          '## 预计新增/修改的文件',
          '- `src/allowed.js`',
          '',
          '## 禁止修改的文件',
          '- `src/forbidden.js`',
          '',
        ].join('\n')
      );
      await runToolAsync(proj, 'progress.mjs', ['init-milestone', '--slug', 'scope-feat', '--id', 'M1', '--title', 'Scope', '--tasks-json', '[]', '--json']);
      await runGitAsync(proj, ['add', '-A']);
      await runGitAsync(proj, ['-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-m', 'spec baseline']);
      // Ensure baseline git dirty diff against HEAD for spec-check --check-scope
      writeTextFile(path.join(proj, 'src/forbidden.js'), 'export const f = 2;\n');
      writeTextFile(path.join(proj, 'src/extra.js'), 'export const e = 2;\n');

      const stScript = stewardScript(proj);
      await runNodeAsync(stScript, ['phase', '--enter', 'apply', '--target', proj, '--json'], { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } });

      // 1. Real git diff -> spec-check --check-scope triggers code-side G2 & G5 without [object Object]
      const scopeEval = parseJsonStrict(
        (
          await runNodeAsync(
            stScript,
            ['eval', '--event-json', JSON.stringify({ eventId: 'evt_scope_real', eventType: 'file.edited', payload: { targetFiles: ['src/forbidden.js'] } }), '--target', proj, '--json'],
            { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } }
          )
        ).stdout,
        'scopeCheck real diff'
      );
      const g5Scope = scopeEval.guidanceCards.find((c) => c.guardId === 'G5_LOOP_SCOPE_BREAKER');
      const g2Scope = scopeEval.guidanceCards.find((c) => c.guardId === 'G2_SPEC_DRIFT');
      assert.ok(g5Scope, 'Real git diff touching forbidden file must trigger G5_LOOP_SCOPE_BREAKER');
      assert.ok(g2Scope, 'Real git diff outside whitelist must trigger G2_SPEC_DRIFT');
      assert.equal(g5Scope.plainReason.includes('[object Object]'), false, 'forbiddenViolations must not stringify as [object Object]');
      assert.ok(g5Scope.plainReason.includes('src/forbidden.js'));
      assert.equal(g2Scope.plainReason.includes('[object Object]'), false);

      // Revert dirty forbidden/extra files & unlock override for next checks
      await runGitAsync(proj, ['checkout', '--', 'src/forbidden.js', 'src/extra.js']);
      await runNodeAsync(stScript, ['action', '--guidance-id', g5Scope.guidanceId, '--choice', 'C', '--target', proj, '--json'], { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } });

      // 2. Sneaky SQL comment DDL check: DROP /* sneaky */ TABLE users;
      const sneakyDdl = runNodeRaw(
        stScript,
        [
          'hook',
          '--agent',
          'cursor',
          '--event',
          'beforeShellExecution',
          '--event-json',
          JSON.stringify({ command: 'psql -c "DROP /* sneaky */ TABLE users;"' }),
          '--target',
          proj,
        ],
        { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } }
      );
      assert.equal(sneakyDdl.status, 2, 'DROP /* sneaky */ TABLE must be blocked with exit 2');
      assert.equal(parseJsonStrict(sneakyDdl.stdout).guidanceCard.metadata.reason, 'destructive_command');

      // 3. G5 breakerOpen blocks subsequent PreToolUse (Edit & Bash) with exit 2 until passing test.result clears it
      const failP = { passed: false, error: 'ERR_FAIL at line 1' };
      await runNodeAsync(stScript, ['eval', '--event-json', JSON.stringify({ eventId: 'brk_1', eventType: 'test.result', payload: failP }), '--target', proj, '--json'], { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } });
      await runNodeAsync(stScript, ['eval', '--event-json', JSON.stringify({ eventId: 'brk_2', eventType: 'test.result', payload: failP }), '--target', proj, '--json'], { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } });
      await runNodeAsync(stScript, ['premise', '--note', 'checked root cause', '--target', proj, '--json'], { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } });
      const brk3 = parseJsonStrict(
        (await runNodeAsync(stScript, ['eval', '--event-json', JSON.stringify({ eventId: 'brk_3', eventType: 'test.result', payload: failP }), '--target', proj, '--json'], { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } })).stdout,
        'breaker trip'
      );
      assert.equal(brk3.state.breakerOpen, true);

      const editBlocked = runNodeRaw(
        stScript,
        ['hook', '--agent', 'claudecode', '--event', 'PreToolUse', '--event-json', JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: 'src/allowed.js' } }), '--target', proj],
        { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } }
      );
      assert.equal(editBlocked.status, 2, 'breakerOpen must block PreToolUse Edit with exit 2');

      const bashBlocked = runNodeRaw(
        stScript,
        ['hook', '--agent', 'claudecode', '--event', 'PreToolUse', '--event-json', JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm test' } }), '--target', proj],
        { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } }
      );
      assert.equal(bashBlocked.status, 2, 'breakerOpen must block PreToolUse Bash with exit 2');

      // Passing test.result clears breakerOpen & unblocks Edit
      const cleared = parseJsonStrict(
        (await runNodeAsync(stScript, ['eval', '--event-json', JSON.stringify({ eventId: 'brk_pass', eventType: 'test.result', payload: { passed: true } }), '--target', proj, '--json'], { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } })).stdout,
        'breaker clear'
      );
      assert.equal(cleared.state.breakerOpen, false);
      const editAllowed = runNodeRaw(
        stScript,
        ['hook', '--agent', 'claudecode', '--event', 'PreToolUse', '--event-json', JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: 'src/allowed.js' } }), '--target', proj],
        { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } }
      );
      assert.equal(editAllowed.status, 0);

      // 4. QA_READONLY_LOCKED passing qa-check + phase --enter idle restores APPLY_UNLOCKED; ClaudeCode Stop extracts transcript usage
      writeTextFile(
        path.join(proj, 'qa/reports/2026-12-18-release-test.md'),
        ['# 交付整体测试报告', '- 结论: 建议交付', '## 测试基准与范围', '- ok', '## 自动验证证据', '- ok', '## 缺陷清单（缺陷单）', '无', '## 人工终检清单', '1. ok'].join('\n')
      );
      await runNodeAsync(stScript, ['phase', '--enter', 'qa', '--target', proj, '--json'], { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } });

      const transcriptPath = path.join(tmp, 'cc-transcript.jsonl');
      writeTextFile(
        transcriptPath,
        JSON.stringify({
          type: 'assistant',
          model: 'claude-sonnet-4-5',
          message: { role: 'assistant', model: 'claude-sonnet-4-5', usage: { input_tokens: 12000, output_tokens: 3000, cache_read_input_tokens: 5000 } },
        }) + '\n'
      );
      const stopRes = parseJsonStrict(
        (
          await runNodeAsync(
            stScript,
            ['hook', '--agent', 'claudecode', '--event', 'Stop', '--event-json', JSON.stringify({ transcript_path: transcriptPath }), '--target', proj, '--json'],
            { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } }
          )
        ).stdout,
        'Stop with transcript usage & passing QA'
      );
      assert.equal(stopRes.purityState, 'APPLY_UNLOCKED', 'Passing QA Stop hook must restore APPLY_UNLOCKED when apply spec is approved');
      assert.equal(stopRes.state.contextCapacity.mode, 'metered', 'ClaudeCode Stop hook must extract metered usage from transcript_path');

      await runNodeAsync(stScript, ['phase', '--enter', 'qa', '--target', proj, '--json'], { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } });
      const idleRes = parseJsonStrict(
        (await runNodeAsync(stScript, ['phase', '--enter', 'idle', '--target', proj, '--json'], { cwd: proj, env: { DEV_COACH_HUB_DIR: hubDir } })).stdout,
        'phase --enter idle'
      );
      assert.equal(idleRes.purityState, 'APPLY_UNLOCKED', 'phase --enter idle from QA_READONLY_LOCKED auto-restores APPLY_UNLOCKED when apply spec is approved');

      // 5. BaseAgentAdapter.emitGuidance() nests guidanceCard in payload -> Hub broadcasts guidance.created SSE
      const hubPort = await probeFreePort();
      const hubScript = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'hub.mjs');
      const hubChild = spawn(process.execPath, [hubScript, '--port', String(hubPort), '--project', proj], {
        cwd: proj,
        env: baseProcessEnv({ DEV_COACH_HUB_DIR: hubDir }),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const prevHubEnv = process.env.DEV_COACH_HUB_DIR;
      process.env.DEV_COACH_HUB_DIR = hubDir;
      try {
        for (let i = 0; i < 60; i += 1) {
          try {
            const ping = await httpRequest(`http://127.0.0.1:${hubPort}/api/hub/summary`);
            if (ping.status === 200) break;
          } catch {}
          await new Promise((r) => setTimeout(r, 120));
        }
        const sseEvents = [];
        const sseReady = await new Promise((resolveReady, rejectReady) => {
          const req = http.get({ hostname: '127.0.0.1', port: hubPort, path: '/api/hub/events', headers: { Accept: 'text/event-stream' } }, (res) => {
            let buf = '';
            let curEvt = 'message';
            let curData = [];
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
              buf += chunk;
              let idx;
              while ((idx = buf.indexOf('\n')) !== -1) {
                const line = buf.slice(0, idx).replace(/\r$/, '');
                buf = buf.slice(idx + 1);
                if (line === '') {
                  if (curData.length > 0 || curEvt !== 'message') {
                    let d = curData.join('\n');
                    try { d = JSON.parse(d); } catch {}
                    sseEvents.push({ event: curEvt, data: d });
                    curEvt = 'message';
                    curData = [];
                    if (sseEvents.some((e) => e.event === 'connected')) resolveReady(req);
                  }
                } else if (line.startsWith('event:')) curEvt = line.slice(6).trim();
                else if (line.startsWith('data:')) curData.push(line.slice(5).trimStart());
              }
            });
          });
          req.on('error', rejectReady);
        });
        try {
          const adapter = new baseAdapterMod.BaseAgentAdapter({ id: 'agents-generic', displayName: 'Generic' });
          const fakeCard = {
            guidanceId: 'gd_emit_sse_test',
            guardId: 'G1_CAPACITY_FOCUS',
            severity: 'warn',
            blocked: false,
            title: 'SSE Card Test',
            plainReason: 'nested payload test',
            choices: [{ key: 'A', label: 'ok', action: 'dismiss' }],
          };
          await adapter.emitGuidance('s1', { ...fakeCard, workspaceRoot: proj });
          for (let i = 0; i < 40 && !sseEvents.some((e) => e.event === 'guidance.created'); i += 1) {
            await new Promise((r) => setTimeout(r, 80));
          }
          const createdEvt = sseEvents.find((e) => e.event === 'guidance.created');
          assert.ok(createdEvt, 'BaseAgentAdapter.emitGuidance must trigger guidance.created SSE via Hub');
          assert.equal(createdEvt.data.guidanceCard.guidanceId, 'gd_emit_sse_test');
        } finally {
          sseReady.destroy();
        }
      } finally {
        if (prevHubEnv === undefined) delete process.env.DEV_COACH_HUB_DIR;
        else process.env.DEV_COACH_HUB_DIR = prevHubEnv;
        await killProcessTree(hubChild);
      }
    });
  });
});
