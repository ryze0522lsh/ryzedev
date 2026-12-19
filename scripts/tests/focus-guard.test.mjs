import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  KIT_SOURCE_ROOT,
  baseProcessEnv,
  createGitRepoAsync,
  killProcessTree,
  makeTempDir,
  parseJsonStrict,
  rmDirRobust,
  runGitAsync,
  runNodeAsync,
  writeSpecStages,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';

const suiteTempDirs = [];
function trackTempDir(prefix) {
  const dir = makeTempDir(prefix);
  suiteTempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of suiteTempDirs) {
    try {
      rmDirRobust(dir);
    } catch {
      // ignore Windows delayed file handle release
    }
  }
});

function createMcpClient(projectRoot, engineRoot) {
  const serverPath = path.join(KIT_SOURCE_ROOT, 'kit/tools/mcp-server.mjs');
  const child = spawn(
    process.execPath,
    [serverPath, '--project', projectRoot, '--engine-root', engineRoot],
    {
      cwd: projectRoot,
      env: baseProcessEnv({ DEV_COACH_ENGINE_DIR: engineRoot }),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  const pending = new Map();

  child.stdout.on('data', (chunk) => {
    buffer += decoder.write(chunk);
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      }
    }
  });

  let nextId = 1;
  const request = (method, params = {}, timeoutMs = 15000) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP timeout waiting for ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  };
  const close = async () => {
    const exitPromise =
      child.exitCode === null
        ? new Promise((resolve) => child.once('exit', resolve))
        : Promise.resolve();
    try {
      child.stdin.end();
    } catch {
      // ignore
    }
    await killProcessTree(child.pid);
    await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 1500))]);
  };
  return { request, close };
}

describe('Anti-divergence & focus-guard', () => {
  it('supports scopeProfile in progress.mjs with default personal and validation', async () => {
    const target = trackTempDir('dc-focus-profile-');
    const progressCli = path.join(KIT_SOURCE_ROOT, 'kit/tools/progress.mjs');

    const defRes = await runNodeAsync(progressCli, ['get-config', '--target', target, '--json']);
    assert.equal(defRes.status, 0, defRes.stderr);
    const defJson = parseJsonStrict(defRes.stdout);
    assert.equal(defJson.scopeProfile, 'personal');

    for (const profile of ['personal', 'internal', 'production']) {
      const setRes = await runNodeAsync(progressCli, [
        'init-config',
        '--scope-profile',
        profile,
        '--agents',
        'cursor',
        '--target',
        target,
        '--json',
      ]);
      assert.equal(setRes.status, 0, setRes.stderr);
      const setJson = parseJsonStrict(setRes.stdout);
      assert.equal(setJson.scopeProfile, profile);

      const getRes = await runNodeAsync(progressCli, ['get-config', '--target', target, '--json']);
      assert.equal(getRes.status, 0);
      assert.equal(parseJsonStrict(getRes.stdout).scopeProfile, profile);
    }

    const badRes = await runNodeAsync(
      progressCli,
      [
        'init-config',
        '--scope-profile',
        'enterprise-ultra',
        '--target',
        target,
        '--json',
      ],
      { expectFailure: true }
    );
    assert.notEqual(badRes.status, 0);
    assert.match(`${badRes.stdout}\n${badRes.stderr}`, /personal|internal|production/);
  });

  it('parses brief target/excluded scenarios and category tags via parseBriefScopeContract', async () => {
    const specMod = await import(pathToFileURL(path.join(KIT_SOURCE_ROOT, 'kit/tools/lib/spec.mjs')).href);
    const brief = [
      '# 导入脚本',
      '',
      '- 状态: 已确认',
      '',
      '## 目标使用场景（只服务这些）',
      '- 本地读取 CSV 并输出 JSON',
      '',
      '## 明确不管的场景与异常（禁止脑补防御，默认 Fail-Fast）',
      '- 并发锁与多实例竞态',
      '- 断网重试与指数退避',
      '- 旧版格式兼容垫片',
      '- 手工改坏配置文件',
      '',
    ].join('\n');

    const parsed = specMod.parseBriefScopeContract(brief);
    assert.equal(parsed.hasExplicitExclusions, true);
    assert.deepEqual(parsed.targetScenarios, ['本地读取 CSV 并输出 JSON']);
    assert.equal(parsed.excludedScenarios.length, 4);
    assert.ok(parsed.ignoredCategories.includes('concurrency'));
    assert.ok(parsed.ignoredCategories.includes('offline_retry'));
    assert.ok(parsed.ignoredCategories.includes('legacy_compat'));
    assert.ok(parsed.ignoredCategories.includes('malformed_manual_edit'));
  });

  it('enforces --check-focus and --strict-focus in an isolated git repo while staying backward-compatible', async () => {
    const repo = trackTempDir('dc-focus-repo-');
    await createGitRepoAsync(repo, {
      'specs/project.md': '# Project\n',
      '.dev-coach/config.json': JSON.stringify({ initialized: true, scopeProfile: 'personal' }, null, 2),
      'src/app.js': 'export function main() { return 1; }\n',
    });
    const specCheckCli = path.join(KIT_SOURCE_ROOT, 'kit/tools/spec-check.mjs');

    fs.mkdirSync(path.join(repo, 'specs/current'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'specs/archive'), { recursive: true });

    // Legacy brief without exclusion section still passes apply gate with non-blocking warning
    writeSpecStages(repo, 'legacy-feat', {
      briefStatus: '已确认',
      protoStatus: '已确认',
      archStatus: '已确认',
      milestoneStatus: '已确认',
    });
    const legacyRes = await runNodeAsync(specCheckCli, [
      'legacy-feat',
      '--stage',
      'apply',
      '--require-approved',
      '--target',
      repo,
      '--json',
    ]);
    assert.equal(legacyRes.status, 0, legacyRes.stdout);
    const legacyJson = parseJsonStrict(legacyRes.stdout);
    assert.equal(legacyJson.ok, true);
    assert.ok(Array.isArray(legacyJson.features[0].warnings));
    assert.ok(legacyJson.features[0].warnings.some((w) => w.includes('明确不管的场景与异常')));

    // Add brief with explicit exclusions
    writeTextFile(
      path.join(repo, 'specs/active/focus-feat/brief.md'),
      [
        '# 专注导出',
        '',
        '- 状态: 已确认',
        '- 风险等级: M',
        '- 原型需求: 免原型',
        '- 免原型原因: 纯 CLI 函数',
        '',
        '## 目标使用场景（只服务这些）',
        '- 导出简单 JSON',
        '',
        '## 明确不管的场景与异常（禁止脑补防御，默认 Fail-Fast）',
        '- 并发锁控制',
        '- 断网重试与退避',
        '',
      ].join('\n')
    );

    // 1. Clean happy-path edit passes
    writeTextFile(
      path.join(repo, 'src/app.js'),
      'export function main() { return { ok: true }; }\n'
    );
    await runGitAsync(repo, ['add', 'src/app.js']);
    const cleanRes = await runNodeAsync(specCheckCli, [
      'focus-feat',
      '--check-focus',
      '--staged',
      '--target',
      repo,
      '--json',
    ]);
    assert.equal(cleanRes.status, 0, cleanRes.stdout);
    assert.equal(parseJsonStrict(cleanRes.stdout).focusCheck.findings.length, 0);

    // 2. Excluded scenario violation fails immediately
    writeTextFile(
      path.join(repo, 'src/app.js'),
      [
        'export function main() {',
        '  const retryWithBackoff = () => {};',
        '  const acquireLock = () => {};',
        '  return { retryWithBackoff, acquireLock };',
        '}',
        '',
      ].join('\n')
    );
    await runGitAsync(repo, ['add', 'src/app.js']);
    const violRes = await runNodeAsync(
      specCheckCli,
      [
        'focus-feat',
        '--check-focus',
        '--staged',
        '--target',
        repo,
        '--json',
      ],
      { expectFailure: true }
    );
    assert.equal(violRes.status, 1, violRes.stdout);
    const violJson = parseJsonStrict(violRes.stdout);
    assert.equal(violJson.ok, false);
    assert.ok(
      violJson.focusCheck.findings.some((f) => f.ruleId === 'EXCLUDED_SCENARIO_VIOLATION')
    );

    // 3. Silent catch triggers warn (pass default, fail --strict-focus)
    writeTextFile(
      path.join(repo, 'src/app.js'),
      [
        'export function main() {',
        '  try { return JSON.parse("{}"); } catch (err) {}',
        '}',
        '',
      ].join('\n')
    );
    await runGitAsync(repo, ['add', 'src/app.js']);
    const warnRes = await runNodeAsync(specCheckCli, [
      'focus-feat',
      '--check-focus',
      '--staged',
      '--target',
      repo,
      '--json',
    ]);
    assert.equal(warnRes.status, 0, warnRes.stdout);
    const warnJson = parseJsonStrict(warnRes.stdout);
    assert.ok(
      warnJson.focusCheck.findings.some((f) => f.ruleId === 'OVER_DEFENSIVE_TRY_CATCH')
    );

    const strictRes = await runNodeAsync(
      specCheckCli,
      [
        'focus-feat',
        '--strict-focus',
        '--staged',
        '--target',
        repo,
        '--json',
      ],
      { expectFailure: true }
    );
    assert.equal(strictRes.status, 1, strictRes.stdout);
    assert.equal(parseJsonStrict(strictRes.stdout).focusCheck.strictBlocked, true);
  });

  it('emits G2_SPEC_DRIFT DIVERGENCE_DETECTED in steward-engine and exposes flags via MCP server', async () => {
    const stewardMod = await import(
      pathToFileURL(path.join(KIT_SOURCE_ROOT, 'kit/tools/lib/steward-engine.mjs')).href
    );
    const state = stewardMod.normalizeStewardState({ projectId: 'demo', activeSlug: 'focus-feat' });
    const evalOut = stewardMod.evaluateStewardEvent(
      {
        eventId: 'evt-focus-1',
        eventType: 'tool.after',
        sourceTier: 'git_fs_probe',
        projectId: 'demo',
        payload: {},
      },
      state,
      {
        focusCheck: {
          findings: [
            {
              ruleId: 'EXCLUDED_SCENARIO_VIOLATION',
              severity: 'error',
              file: 'src/app.js',
            },
          ],
        },
      }
    );
    const cards = evalOut.guidanceCards || [];
    const divCard = cards.find((c) => c.guardId === 'G2_SPEC_DRIFT' && c.code === 'DIVERGENCE_DETECTED');
    assert.ok(divCard, `Expected G2_SPEC_DRIFT DIVERGENCE_DETECTED card, got ${JSON.stringify(cards)}`);
    assert.equal(divCard.blocked, true);

    const repo = trackTempDir('dc-focus-mcp-');
    await createGitRepoAsync(repo, {
      'src/app.js': 'export const x = 1;\n',
    });

    const client = createMcpClient(repo, KIT_SOURCE_ROOT);
    try {
      const init = await client.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'focus-test', version: '1.0.0' },
      });
      assert.ok(init.result?.serverInfo?.name);

      const progCall = await client.request('tools/call', {
        name: 'progress_update',
        arguments: {
          action: 'init-config',
          scopeProfile: 'personal',
          agents: 'cursor',
        },
      });
      assert.equal(Boolean(progCall.result?.isError), false, JSON.stringify(progCall));
      const progPayload = parseJsonStrict(progCall.result.content[0].text);
      assert.equal(progPayload.scopeProfile, 'personal');

      writeTextFile(
        path.join(repo, 'src/app.js'),
        'export const x = (() => { try { return 1; } catch {} })();\n'
      );
      await runGitAsync(repo, ['add', 'src/app.js']);

      const specCall = await client.request('tools/call', {
        name: 'spec_check',
        arguments: {
          checkFocus: true,
          strictFocus: true,
          staged: true,
        },
      });
      assert.equal(specCall.result?.isError, true, JSON.stringify(specCall));
      const specPayload = parseJsonStrict(specCall.result.content[0].text);
      assert.equal(specPayload.focusCheck.strictBlocked, true);
    } finally {
      await client.close();
    }
  });
});
