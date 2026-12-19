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
  cleanupTrackedCacheKeys,
  createCopySourceAndBareRemote,
  createGitRepoAsync,
  killProcessTree,
  makeTempDir,
  normLf,
  parseJsonStrict,
  pushCommitToBareRemote,
  readTextFile,
  rmDirRobust,
  runGitAsync,
  runNodeAsync,
  trackContinueCacheKey,
  writeSpecStages,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';

const suiteTempDirs = [];
function trackTempDir(prefix) {
  const dir = makeTempDir(prefix);
  suiteTempDirs.push(dir);
  return dir;
}

function createMcpClient(projectRoot, engineRoot, extraArgs = []) {
  const serverPath = path.join(KIT_SOURCE_ROOT, 'kit/tools/mcp-server.mjs');
  const child = spawn(
    process.execPath,
    [serverPath, '--project', projectRoot, '--engine-root', engineRoot, ...extraArgs],
    {
      cwd: projectRoot,
      env: baseProcessEnv({ DEV_COACH_ENGINE_DIR: engineRoot }),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );

  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let stderr = '';
  const pending = new Map();
  const unexpectedResponses = [];

  const rejectAll = (err) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  };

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
      } catch (err) {
        rejectAll(new Error(`Invalid JSON-RPC line from MCP server: ${trimmed} (${err.message})`));
        continue;
      }
      const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
      if (hasId && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      } else {
        unexpectedResponses.push(msg);
      }
    }
  });

  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  child.on('exit', (code) => {
    if (pending.size > 0) {
      rejectAll(new Error(`MCP server exited prematurely (code=${code})\nstderr:\n${stderr}`));
    }
  });

  function request(id, method, params = undefined, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP request timeout (${timeoutMs}ms): id=${String(id)} method=${method}\nstderr:\n${stderr}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      const payload = { jsonrpc: '2.0', id, method };
      if (params !== undefined) payload.params = params;
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  function notify(method, params = undefined) {
    const payload = { jsonrpc: '2.0', method };
    if (params !== undefined) payload.params = params;
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  async function close() {
    try {
      child.stdin.end();
    } catch {
      // ignore
    }
    await killProcessTree(child);
  }

  return { request, notify, close, unexpectedResponses, getStderr: () => stderr };
}

function parseToolContentJson(mcpResponse, label = 'tools/call') {
  assert.ok(mcpResponse && mcpResponse.result, `${label}: expected result, got ${JSON.stringify(mcpResponse)}`);
  const { content } = mcpResponse.result;
  assert.ok(Array.isArray(content) && content.length > 0 && content[0].type === 'text', `${label}: missing text content`);
  return {
    isError: Boolean(mcpResponse.result.isError),
    data: parseJsonStrict(content[0].text, `${label} content[0].text`),
    rawText: content[0].text,
  };
}

describe('Stdio MCP Server, Global/Project Separation & Host-Independent Gates (R2 & R4)', { concurrency: 2 }, () => {
  after(() => {
    while (suiteTempDirs.length > 0) {
      rmDirRobust(suiteTempDirs.pop());
    }
  });

  it('R2.1: Stdio JSON-RPC 2.0 MCP Server handles initialize (id:0), ping, 7 tools, resources & prompts', async () => {
    const tmp = trackTempDir('dck-mcp-stdio-');
    const engineDir = path.join(tmp, 'engine');
    const projDir = await createGitRepoAsync(path.join(tmp, 'proj'), {
      'src/app.js': 'export const version = 1;\n',
    });

    // Quick CLI --help & --version checks
    const helpRes = await runNodeAsync(
      path.join(KIT_SOURCE_ROOT, 'kit/tools/mcp-server.mjs'),
      ['--help'],
      { cwd: projDir, env: { DEV_COACH_ENGINE_DIR: engineDir } }
    );
    assert.ok(helpRes.stdout.includes('--project') && helpRes.stdout.includes('--engine-root'));

    const verRes = await runNodeAsync(
      path.join(KIT_SOURCE_ROOT, 'kit/tools/mcp-server.mjs'),
      ['--version'],
      { cwd: projDir, env: { DEV_COACH_ENGINE_DIR: engineDir } }
    );
    assert.ok(verRes.stdout.trim().length > 0);

    // Bootstrap in global mode
    await runNodeAsync(
      path.join(KIT_SOURCE_ROOT, 'scripts/bootstrap.mjs'),
      ['--target', projDir, '--agents', 'cursor', '--engine-mode', 'global', '--engine-root', engineDir, '--no-hub'],
      { cwd: KIT_SOURCE_ROOT, env: { DEV_COACH_ENGINE_DIR: engineDir } }
    );
    await runGitAsync(projDir, ['add', '-A']);
    await runGitAsync(projDir, ['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'init kit']);

    const client = createMcpClient(projDir, engineDir);
    try {
      // 1. initialize with id: 0
      const initRes = await client.request(0, 'initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'e2e-test', version: '1.0.0' },
      });
      assert.equal(initRes.id, 0, 'Response must preserve numeric id: 0');
      assert.equal(initRes.result.protocolVersion, '2024-11-05');
      assert.equal(initRes.result.serverInfo.name, 'dev-coach-mcp');
      assert.ok(initRes.result.capabilities.tools);
      assert.ok(initRes.result.capabilities.resources);
      assert.ok(initRes.result.capabilities.prompts);

      // 2. notifications/initialized must emit NO response; ping responds {}
      client.notify('notifications/initialized', {});
      const pingRes = await client.request(1, 'ping');
      assert.equal(pingRes.id, 1);
      assert.deepEqual(pingRes.result, {});
      assert.equal(client.unexpectedResponses.length, 0, 'Notifications must not emit responses');

      // 3. tools/list verifies all 7 tools
      const toolsListRes = await client.request(2, 'tools/list');
      const toolNames = toolsListRes.result.tools.map((t) => t.name);
      assert.deepEqual(
        [...toolNames].sort(),
        [
          'checkpoint_restore',
          'checkpoint_save',
          'doc_sync',
          'progress_update',
          'qa_check',
          'spec_check',
          'steward_eval',
        ]
      );

      // 4. tools/call: progress_update (with UTF-8 CJK characters)
      const cfgRes = parseToolContentJson(
        await client.request(3, 'tools/call', {
          name: 'progress_update',
          arguments: {
            action: 'init-config',
            mode: 'managed',
            category: 'non-ui',
            projectName: '中文UTF8项目测试',
            commandStyle: 'both',
          },
        }),
        'progress_update init-config'
      );
      assert.equal(cfgRes.isError, false);
      assert.equal(cfgRes.data.projectName, '中文UTF8项目测试');

      writeSpecStages(projDir, 'mcp-feat', { category: 'non-ui', createPrototypeHtml: false });
      const initMsRes = parseToolContentJson(
        await client.request(4, 'tools/call', {
          name: 'progress_update',
          arguments: {
            action: 'init-milestone',
            slug: 'mcp-feat',
            id: 'M1',
            title: '里程碑中文标题',
            tasks: [{ id: 'T1', title: '任务一', wave: 1 }],
          },
        }),
        'progress_update init-milestone'
      );
      assert.equal(initMsRes.isError, false);

      const updTaskRes = parseToolContentJson(
        await client.request(5, 'tools/call', {
          name: 'progress_update',
          arguments: {
            action: 'update-task',
            slug: 'mcp-feat',
            id: 'T1',
            status: 'done',
            notes: '完成中文备注',
          },
        }),
        'progress_update update-task'
      );
      assert.equal(updTaskRes.isError, false);

      // 5. tools/call: spec_check (pass + non-zero JSON extraction)
      const specPass = parseToolContentJson(
        await client.request(6, 'tools/call', {
          name: 'spec_check',
          arguments: { slug: 'mcp-feat', stage: 'apply', requireApproved: true },
        }),
        'spec_check pass'
      );
      assert.equal(specPass.isError, false);
      assert.equal(specPass.data.ok, true);

      writeSpecStages(projDir, 'mcp-draft', {
        category: 'non-ui',
        createPrototypeHtml: false,
        architectureApproved: false,
        milestoneApproved: false,
      });
      const specFail = parseToolContentJson(
        await client.request(7, 'tools/call', {
          name: 'spec_check',
          arguments: { slug: 'mcp-draft', stage: 'apply', requireApproved: true },
        }),
        'spec_check non-zero exit extraction'
      );
      assert.equal(specFail.isError, true);
      assert.equal(specFail.data.ok, false);
      assert.ok(specFail.data.exitCode !== 0 || Array.isArray(specFail.data.errors));

      // Clean draft spec & scope plan so checkpoint_save passes clean scope
      rmDirRobust(path.join(projDir, 'specs/active/mcp-draft'));
      writeTextFile(
        path.join(projDir, 'specs/active/mcp-feat/plan.md'),
        [
          '# 开发任务拆解: mcp-feat',
          '',
          '- 状态: 已确认',
          '- 风险等级: M',
          '',
          '## 影响范围（爆炸半径控制）',
          '- **预计新增/修改的文件**：',
          '  - `src/app.js`',
          '- **明确不触碰的既有文件/模块**：',
          '  - `config/`',
          '',
          '## 切片清单',
          '- [x] T1: 完成开发',
          '',
        ].join('\n')
      );

      // 6. tools/call: checkpoint_save & checkpoint_restore
      writeTextFile(path.join(projDir, 'src/app.js'), 'export const version = 2;\n');
      const cpSave = parseToolContentJson(
        await client.request(8, 'tools/call', {
          name: 'checkpoint_save',
          arguments: { label: '阶段检查点-中文标签', slug: 'mcp-feat' },
        }),
        'checkpoint_save'
      );
      assert.equal(cpSave.isError, false);
      const cpId = cpSave.data.id || cpSave.data.tag;
      assert.ok(cpId && cpId.startsWith('devcoach-cp-'), `Expected checkpoint tag, got ${cpId}`);
      assert.equal(cpSave.data.label, '阶段检查点-中文标签');

      writeTextFile(path.join(projDir, 'src/app.js'), 'export const version = 999;\n');
      const cpRestore = parseToolContentJson(
        await client.request(9, 'tools/call', {
          name: 'checkpoint_restore',
          arguments: { id: cpId },
        }),
        'checkpoint_restore'
      );
      assert.equal(cpRestore.isError, false);
      assert.equal(cpRestore.data.ok, true);
      assert.equal(normLf(readTextFile(path.join(projDir, 'src/app.js'))), 'export const version = 2;\n');

      // 7. tools/call: steward_eval (status + QA phase exit-code-2 block normalization)
      const stStatus = parseToolContentJson(
        await client.request(10, 'tools/call', {
          name: 'steward_eval',
          arguments: { subcommand: 'status' },
        }),
        'steward_eval status'
      );
      assert.equal(stStatus.isError, false);

      await client.request(11, 'tools/call', {
        name: 'steward_eval',
        arguments: { subcommand: 'phase', enter: 'qa', reason: '进入交付测试只读锁' },
      });

      const stewardStateObj = parseJsonStrict(
        readTextFile(path.join(projDir, '.dev-coach/steward-state.json')),
        'steward-state.json'
      );
      const stBlock = parseToolContentJson(
        await client.request(12, 'tools/call', {
          name: 'steward_eval',
          arguments: {
            subcommand: 'hook',
            agent: 'claudecode',
            preTool: true,
            event: {
              eventId: 'evt-mcp-qa-block-1',
              schemaVersion: 2,
              timestamp: new Date().toISOString(),
              projectId: stewardStateObj.projectId || 'mcp-proj',
              workspaceRoot: projDir,
              agentType: 'claudecode',
              sourceTier: 'native_hook',
              eventType: 'tool.before',
              payload: { toolName: 'Edit', filePath: 'src/app.js' },
            },
          },
        }),
        'steward_eval exit-code-2 normalization'
      );
      assert.equal(stBlock.isError, true);
      assert.equal(stBlock.data.blocked, true);
      assert.equal(stBlock.data.exitCode, 2);

      // Unlock phase back to apply
      await client.request(13, 'tools/call', {
        name: 'steward_eval',
        arguments: { subcommand: 'phase', enter: 'apply', reason: '测试恢复' },
      });

      // 8. tools/call: doc_sync
      const docSyncRes = parseToolContentJson(
        await client.request(14, 'tools/call', {
          name: 'doc_sync',
          arguments: { subcommand: 'check' },
        }),
        'doc_sync check'
      );
      assert.equal(docSyncRes.isError, false);
      assert.equal(docSyncRes.data.ok, true);

      // 9. tools/call: qa_check
      writeTextFile(
        path.join(projDir, 'qa/reports/2026-12-18-release-test.md'),
        [
          '# 交付整体测试报告（mcp-proj）',
          '',
          '- 测试日期: 2026-12-18',
          '- 结论: 建议交付',
          '',
          '## 测试基准与范围',
          '- 核心功能验收通过',
          '',
          '## 自动验证证据',
          '- npm test 通过',
          '',
          '## 缺陷清单（缺陷单）',
          '无',
          '',
          '## 人工终检清单',
          '1. 确认启动无误',
          '',
        ].join('\n')
      );
      const qaRes = parseToolContentJson(
        await client.request(15, 'tools/call', {
          name: 'qa_check',
          arguments: { requirePass: true },
        }),
        'qa_check'
      );
      assert.equal(qaRes.isError, false);
      assert.equal(qaRes.data.ok, true);

      // 10. resources/list & resources/read (including -32002 unknown URI)
      const resList = await client.request(16, 'resources/list');
      const uris = resList.result.resources.map((r) => r.uri);
      assert.ok(uris.includes('devcoach://specs/project.md'));
      assert.ok(uris.includes('devcoach://milestone/status'));
      assert.ok(uris.includes('devcoach://steward-inbox'));

      const readSpec = await client.request(17, 'resources/read', { uri: 'devcoach://specs/project.md' });
      assert.equal(readSpec.result.contents[0].mimeType, 'text/markdown');
      assert.ok(readSpec.result.contents[0].text.length > 0);

      const readMs = await client.request(18, 'resources/read', { uri: 'devcoach://milestone/status' });
      assert.equal(readMs.result.contents[0].mimeType, 'application/json');
      const msData = parseJsonStrict(readMs.result.contents[0].text, 'milestone resource');
      assert.equal(msData.initialized, true);
      assert.equal(msData.slug, 'mcp-feat');

      const readInbox = await client.request(19, 'resources/read', { uri: 'devcoach://steward-inbox' });
      assert.equal(readInbox.result.contents[0].mimeType, 'application/json');
      const inboxData = parseJsonStrict(readInbox.result.contents[0].text, 'steward-inbox resource');
      assert.equal(inboxData.purityState, 'APPLY_UNLOCKED');

      const unknownRes = await client.request(20, 'resources/read', { uri: 'devcoach://does/not/exist' });
      assert.ok(unknownRes.error && unknownRes.error.code === -32002, `Expected -32002, got ${JSON.stringify(unknownRes)}`);

      // 11. prompts/list & prompts/get rendered per host
      const promptsList = await client.request(21, 'prompts/list');
      const promptNames = promptsList.result.prompts.map((p) => p.name);
      assert.ok(promptNames.includes('dc-init'));
      assert.ok(promptNames.includes('dc-analyze'));
      assert.ok(promptNames.includes('dc-qa'));

      const pCursor = await client.request(22, 'prompts/get', {
        name: 'dc-init',
        arguments: { host: 'cursor' },
      });
      const pCodex = await client.request(23, 'prompts/get', {
        name: 'dc-init',
        arguments: { host: 'codex' },
      });
      const pDeepSeek = await client.request(24, 'prompts/get', {
        name: 'dc-init',
        arguments: { host: 'deepseekharness' },
      });
      const txtCursor = pCursor.result.messages[0].content.text;
      const txtCodex = pCodex.result.messages[0].content.text;
      const txtDeepSeek = pDeepSeek.result.messages[0].content.text;

      assert.ok(txtCursor.includes('Cursor 速查') && txtCursor.includes('/dc-init'));
      assert.ok(txtCodex.includes('Codex CLI 速查') && txtCodex.includes('$dc-init'));
      assert.ok(txtDeepSeek.includes('DeepSeek Harness 速查') && txtDeepSeek.includes('flat-fallback(depth=0)'));
    } finally {
      await client.close();
    }
  });

  it('R2.2: Global engine + project state separation vs full-copy mode, update.mjs preservation & shell-off isolation', async () => {
    const tmp = trackTempDir('dck-global-sep-');
    const engineDir = path.join(tmp, 'global-engine');
    const { workCopy, bareUrl } = createCopySourceAndBareRemote(KIT_SOURCE_ROOT, tmp);
    const cacheKeys = new Set();
    const env = { DEV_COACH_ENGINE_DIR: engineDir };

    try {
      const globalProj = await createGitRepoAsync(path.join(tmp, 'global-proj'), {
        'src/main.js': 'export const m = 1;\n',
      });

      await runNodeAsync(
        path.join(KIT_SOURCE_ROOT, 'scripts/bootstrap.mjs'),
        [
          '--target',
          globalProj,
          '--agents',
          'cursor,antigravity',
          '--engine-mode',
          'global',
          '--engine-root',
          engineDir,
          '--source',
          bareUrl,
          '--branch',
          'main',
          '--no-hub',
        ],
        { cwd: KIT_SOURCE_ROOT, env }
      );

      assert.ok(fs.existsSync(path.join(globalProj, 'specs/project.md')));
      assert.ok(fs.existsSync(path.join(globalProj, 'qa/reports/README.md')));
      assert.ok(fs.existsSync(path.join(globalProj, '.dev-coach/state.json')));
      assert.equal(
        fs.existsSync(path.join(globalProj, '.dev-coach/scripts')),
        false,
        'global engine mode must NOT copy .dev-coach/scripts/ into project'
      );

      const state = parseJsonStrict(readTextFile(path.join(globalProj, '.dev-coach/state.json')), 'global state.json');
      assert.equal(state.engineMode, 'global');
      assert.equal(path.resolve(state.engineRoot), path.resolve(engineDir));

      const expectedMcpServer = path.join(engineDir, 'kit/tools/mcp-server.mjs').replace(/\\/g, '/');
      assert.ok(fs.existsSync(path.join(engineDir, 'kit/tools/mcp-server.mjs')));

      const cursorMcp = parseJsonStrict(readTextFile(path.join(globalProj, '.cursor/mcp.json')), '.cursor/mcp.json');
      const antiMcp = parseJsonStrict(readTextFile(path.join(globalProj, '.antigravity/mcp.json')), '.antigravity/mcp.json');
      assert.equal(cursorMcp.mcpServers['dev-coach'].args[0].replace(/\\/g, '/'), expectedMcpServer);
      assert.equal(antiMcp.mcpServers['dev-coach'].args[0].replace(/\\/g, '/'), expectedMcpServer);

      // doctor.mjs from global engine passes with 0 failures
      const docRes = await runNodeAsync(
        path.join(engineDir, 'kit/tools/doctor.mjs'),
        ['--target', globalProj, '--no-hub', '--json'],
        { cwd: globalProj, env }
      );
      const docJson = parseJsonStrict(docRes.stdout, 'global doctor.mjs --json');
      assert.equal(docJson.ok, true);
      assert.equal(docJson.failed, 0);
      assert.equal(docJson.engineMode, 'global');

      // update.mjs preserves global mode & does not copy .dev-coach/scripts/
      pushCommitToBareRemote(workCopy, 'kit/specs-init/backlog.md', '# 更新后的需求池\n\n## 待展开需求\n', 'update backlog');
      const updRes = await runNodeAsync(
        path.join(engineDir, 'kit/tools/update.mjs'),
        ['apply', '--target', globalProj, '--source', bareUrl, '--branch', 'main', '--no-hub', '--json'],
        { cwd: globalProj, env }
      );
      const updJson = parseJsonStrict(updRes.stdout, 'global update.mjs --json');
      assert.equal(updJson.ok, true);
      assert.equal(updJson.engineMode, 'global');
      assert.equal(fs.existsSync(path.join(globalProj, '.dev-coach/scripts')), false);
      const postUpdState = parseJsonStrict(readTextFile(path.join(globalProj, '.dev-coach/state.json')), 'post-update state');
      assert.equal(postUpdState.engineMode, 'global');

      // continue.mjs shell-off removes .dev-coach/ without deleting global engineDir
      trackContinueCacheKey(globalProj, cacheKeys);
      const shellOffRes = await runNodeAsync(
        path.join(engineDir, 'kit/tools/continue.mjs'),
        ['shell-off', '--target', globalProj, '--json'],
        { cwd: globalProj, env }
      );
      const shellOffJson = parseJsonStrict(shellOffRes.stdout, 'shell-off --json');
      assert.equal(shellOffJson.ok, true);
      assert.equal(shellOffJson.clean, true);
      assert.equal(fs.existsSync(path.join(globalProj, '.dev-coach')), false);
      assert.ok(fs.existsSync(path.join(engineDir, 'kit/tools/mcp-server.mjs')), 'shell-off must NOT delete global engineDir');

      // Optional full-copy mode (--engine-mode full / --full-copy) populates .dev-coach/scripts/
      const fullProj = await createGitRepoAsync(path.join(tmp, 'full-proj'), {
        'src/main.js': 'export const f = 1;\n',
      });
      await runNodeAsync(
        path.join(KIT_SOURCE_ROOT, 'scripts/bootstrap.mjs'),
        ['--target', fullProj, '--agents', 'cursor', '--full-copy', '--no-hub'],
        { cwd: KIT_SOURCE_ROOT, env }
      );
      assert.ok(fs.existsSync(path.join(fullProj, '.dev-coach/scripts/mcp-server.mjs')));
      assert.ok(fs.existsSync(path.join(fullProj, '.dev-coach/scripts/spec-check.mjs')));
      const fullState = parseJsonStrict(readTextFile(path.join(fullProj, '.dev-coach/state.json')), 'full state.json');
      assert.equal(fullState.engineMode, 'full');
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('R4.1: MCP pre-execution policy gates block G3 locked phases, G5 breaker/premise, secrets, destructive commands & blast-radius violations', async () => {
    const tmp = trackTempDir('dck-mcp-gates-');
    const engineDir = path.join(tmp, 'engine');
    const projDir = await createGitRepoAsync(path.join(tmp, 'proj'), {
      'src/allowed.js': 'export const a = 1;\n',
      'src/outside.js': 'export const o = 1;\n',
      'config/secret.js': 'export const s = 1;\n',
    });

    await runNodeAsync(
      path.join(KIT_SOURCE_ROOT, 'scripts/bootstrap.mjs'),
      ['--target', projDir, '--agents', 'cursor', '--engine-mode', 'global', '--engine-root', engineDir, '--no-hub'],
      { cwd: KIT_SOURCE_ROOT, env: { DEV_COACH_ENGINE_DIR: engineDir } }
    );
    await runGitAsync(projDir, ['add', '-A']);
    await runGitAsync(projDir, ['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'init']);

    const client = createMcpClient(projDir, engineDir);
    const fakeSk = ['sk', 'proj', 'AbCdEfGhIjKlMnOpQrStUvWx123456'].join('-');
    const fakeGhp = ['ghp', 'AbCdEfGhIjKlMnOpQrStUvWxYz1234567890'].join('_');

    try {
      await client.request(0, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'gate-test', version: '1.0' } });
      await client.request(1, 'tools/call', {
        name: 'progress_update',
        arguments: { action: 'init-config', mode: 'managed', category: 'non-ui' },
      });
      await client.request(2, 'tools/call', {
        name: 'progress_update',
        arguments: {
          action: 'init-milestone',
          slug: 'gate-feat',
          id: 'M1',
          title: 'Gate Test',
          tasks: [{ id: 'T1', title: 'Task 1', wave: 1 }],
        },
      });

      // (a) G3 GRILL_SPEC_LOCKED blocks checkpoint_save and progress_update; cannot be bypassed via lane: 's' or target: '.'
      await client.request(3, 'tools/call', {
        name: 'steward_eval',
        arguments: { subcommand: 'phase', enter: 'grill', reason: '规格讨论锁定' },
      });

      for (const [reqId, toolName, args] of [
        [4, 'checkpoint_save', { label: 'blocked-g3' }],
        [5, 'checkpoint_save', { label: 'bypass-attempt-lane', lane: 's' }],
        [6, 'checkpoint_save', { label: 'bypass-attempt-target', target: '.' }],
        [7, 'checkpoint_save', { label: 'bypass-attempt-subdir', target: 'src' }],
        [8, 'progress_update', { action: 'update-task', id: 'T1', status: 'done', lane: 's', target: './src/..' }],
      ]) {
        const res = parseToolContentJson(
          await client.request(reqId, 'tools/call', { name: toolName, arguments: args }),
          `G3 lock ${toolName}`
        );
        assert.equal(res.isError, true);
        assert.equal(res.data.blocked, true);
        assert.equal(res.data.code, 'POLICY_GATE_BLOCKED');
        assert.equal(res.data.guardId, 'G3_PHASE_PURITY');
      }

      // Unlock phase
      await client.request(9, 'tools/call', {
        name: 'steward_eval',
        arguments: { subcommand: 'phase', enter: 'apply', reason: '解锁进入开发' },
      });

      // (b) G5 breakerOpen & premiseCheckPending block checkpoint_save and progress_update(done)
      const stPath = path.join(projDir, '.dev-coach/steward-state.json');
      const stObj = parseJsonStrict(readTextFile(stPath), 'steward-state.json');
      writeTextFile(stPath, JSON.stringify({ ...stObj, breakerOpen: true, breakerReason: '3轮未过熔断' }, null, 2) + '\n');

      const g5BreakerCp = parseToolContentJson(
        await client.request(9, 'tools/call', { name: 'checkpoint_save', arguments: { label: 'blocked-breaker' } }),
        'G5 breaker checkpoint_save'
      );
      assert.equal(g5BreakerCp.isError, true);
      assert.equal(g5BreakerCp.data.guardId, 'G5_LOOP_SCOPE_BREAKER');

      const g5BreakerTask = parseToolContentJson(
        await client.request(10, 'tools/call', {
          name: 'progress_update',
          arguments: { action: 'update-task', id: 'T1', status: 'done' },
        }),
        'G5 breaker update-task'
      );
      assert.equal(g5BreakerTask.isError, true);
      assert.equal(g5BreakerTask.data.guardId, 'G5_LOOP_SCOPE_BREAKER');

      writeTextFile(stPath, JSON.stringify({ ...stObj, breakerOpen: false, premiseCheckPending: true }, null, 2) + '\n');
      const g5PremiseCp = parseToolContentJson(
        await client.request(11, 'tools/call', { name: 'checkpoint_save', arguments: { label: 'blocked-premise' } }),
        'G5 premise checkpoint_save'
      );
      assert.equal(g5PremiseCp.isError, true);
      assert.equal(g5PremiseCp.data.guardId, 'G5_LOOP_SCOPE_BREAKER');

      // Clear premiseCheckPending via steward_eval premise
      await client.request(12, 'tools/call', {
        name: 'steward_eval',
        arguments: { subcommand: 'premise', note: '已核查前提假设，确认根因' },
      });

      // (c) Secret in args + .env in workspace
      const argSecretRes = parseToolContentJson(
        await client.request(13, 'tools/call', {
          name: 'progress_update',
          arguments: { action: 'update-task', id: 'T1', status: 'in_progress', notes: `token=${fakeSk}` },
        }),
        'secret in args'
      );
      assert.equal(argSecretRes.isError, true);
      assert.equal(argSecretRes.data.guardId, 'SECRET_LEAK_GUARD');
      assert.equal(argSecretRes.rawText.includes(fakeSk), false, 'Secret must not leak in response');

      writeTextFile(path.join(projDir, '.env'), `API_KEY=${fakeGhp}\n`);
      const envCpRes = parseToolContentJson(
        await client.request(14, 'tools/call', { name: 'checkpoint_save', arguments: { label: 'with-env' } }),
        '.env blocks checkpoint_save'
      );
      assert.equal(envCpRes.isError, true);
      assert.equal(envCpRes.data.guardId, 'SECRET_LEAK_GUARD');
      fs.rmSync(path.join(projDir, '.env'), { force: true });

      // (d) Destructive command in steward_eval
      for (const [reqId, cmd] of [
        [15, 'git reset --hard HEAD~1'],
        [16, 'DROP TABLE users;'],
        [17, 'rm -rf /tmp/workspace'],
      ]) {
        const destRes = parseToolContentJson(
          await client.request(reqId, 'tools/call', {
            name: 'steward_eval',
            arguments: {
              subcommand: 'eval',
              event: {
                eventId: `evt-dest-${reqId}`,
                schemaVersion: 2,
                timestamp: new Date().toISOString(),
                projectId: stObj.projectId || 'gate-proj',
                workspaceRoot: projDir,
                agentType: 'cursor',
                sourceTier: 'native_hook',
                eventType: 'tool.before',
                payload: { toolName: 'Shell', command: cmd },
              },
            },
          }),
          `destructive command: ${cmd}`
        );
        assert.equal(destRes.isError, true);
        assert.equal(destRes.data.blocked, true);
        assert.equal(destRes.data.guardId, 'G5_LOOP_SCOPE_BREAKER');
      }

      // (e) Blast-radius scope violation on checkpoint_save with active plan.md
      writeSpecStages(projDir, 'gate-feat', { category: 'non-ui', createPrototypeHtml: false });
      writeTextFile(
        path.join(projDir, 'specs/active/gate-feat/plan.md'),
        [
          '# 开发任务拆解: gate-feat',
          '',
          '- 状态: 已确认',
          '- 风险等级: M',
          '',
          '## 影响范围（爆炸半径控制）',
          '- **预计新增/修改的文件**：',
          '  - `src/allowed.js`',
          '- **明确不触碰的既有文件/模块**：',
          '  - `config/secret.js`',
          '',
          '## 切片清单',
          '- [ ] T1: 改动 allowed.js',
          '',
        ].join('\n')
      );
      writeTextFile(path.join(projDir, 'src/outside.js'), 'export const o = 2;\n');
      const scopeBlock = parseToolContentJson(
        await client.request(18, 'tools/call', {
          name: 'checkpoint_save',
          arguments: { label: 'oob-scope', slug: 'gate-feat' },
        }),
        'blast-radius out-of-scope'
      );
      assert.equal(scopeBlock.isError, true);
      assert.equal(scopeBlock.data.blocked, true);
      assert.equal(scopeBlock.data.guardId, 'G2_SPEC_DRIFT');

      // Touching forbidden file triggers G5_LOOP_SCOPE_BREAKER
      writeTextFile(path.join(projDir, 'src/outside.js'), 'export const o = 1;\n');
      writeTextFile(path.join(projDir, 'config/secret.js'), 'export const s = 2;\n');
      const forbidBlock = parseToolContentJson(
        await client.request(19, 'tools/call', {
          name: 'checkpoint_save',
          arguments: { label: 'forbidden-scope', slug: 'gate-feat' },
        }),
        'blast-radius forbidden'
      );
      assert.equal(forbidBlock.isError, true);
      assert.equal(forbidBlock.data.blocked, true);
      assert.equal(forbidBlock.data.guardId, 'G5_LOOP_SCOPE_BREAKER');

      // Unknown args.slug must NOT bypass active plan.md scope gate
      writeTextFile(path.join(projDir, 'config/secret.js'), 'export const s = 1;\n');
      writeTextFile(path.join(projDir, 'src/outside.js'), 'export const o = 3;\n');
      const unknownSlugBlock = parseToolContentJson(
        await client.request(20, 'tools/call', {
          name: 'checkpoint_save',
          arguments: { label: 'unknown-slug-bypass', slug: 'nonexistent' },
        }),
        'unknown slug bypass regression'
      );
      assert.equal(unknownSlugBlock.isError, true);
      assert.equal(unknownSlugBlock.data.blocked, true);
      assert.equal(unknownSlugBlock.data.code, 'POLICY_GATE_BLOCKED');
      assert.equal(unknownSlugBlock.data.guardId, 'G2_SPEC_DRIFT');

      // Multi-proposal: one valid plan.md + one malformed plan.md (<待补充>) must still block out-of-scope file
      fs.rmSync(path.join(projDir, '.dev-coach/milestone-progress.json'), { force: true });
      writeSpecStages(projDir, 'gate-malformed', { category: 'non-ui', createPrototypeHtml: false });
      writeTextFile(
        path.join(projDir, 'specs/active/gate-malformed/plan.md'),
        [
          '# 开发任务拆解: gate-malformed',
          '',
          '- 状态: 已确认',
          '- 风险等级: M',
          '',
          '## 影响范围（爆炸半径控制）',
          '- **预计新增/修改的文件**：',
          '  - `<待补充>`',
          '- **明确不触碰的既有文件/模块**：',
          '  - `<待补充>`',
          '',
          '## 切片清单',
          '- [ ] T1: 占位任务',
          '',
        ].join('\n')
      );
      writeTextFile(path.join(projDir, 'src/evil.js'), 'export const evil = 1;\n');
      const multiMalformedBlock = parseToolContentJson(
        await client.request(21, 'tools/call', {
          name: 'checkpoint_save',
          arguments: { label: 'multi-malformed-bypass' },
        }),
        'multi-proposal malformed plan.md regression'
      );
      assert.equal(multiMalformedBlock.isError, true);
      assert.equal(multiMalformedBlock.data.blocked, true);
      assert.equal(multiMalformedBlock.data.code, 'POLICY_GATE_BLOCKED');
    } finally {
      await client.close();
    }
  });

  it('R4.2: Git pre-commit hook preserves user hooks, blocks staged out-of-scope & TOCTOU secrets, and allows clean in-scope commits from subdirs', async () => {
    const tmp = trackTempDir('dck-git-hook-');
    const engineDir = path.join(tmp, 'engine');
    const env = { DEV_COACH_ENGINE_DIR: engineDir };
    const repoDir = await createGitRepoAsync(path.join(tmp, 'repo'), {
      'src/in-scope.js': 'export const ok = 1;\n',
      'src/out-of-scope.js': 'export const other = 1;\n',
      'src/forbidden.js': 'export const locked = 1;\n',
      'src/auth.js': 'export const auth = 1;\n',
    });

    // 1. Pre-existing user hook preservation + git-hook.mjs install / status / uninstall
    const userHookMarkerFile = path.join(tmp, 'user-hook-ran.txt');
    const hookPath = path.join(repoDir, '.git/hooks/pre-commit');
    writeTextFile(
      hookPath,
      `#!/bin/sh\necho "user-ok" > "${userHookMarkerFile.replace(/\\/g, '/')}"\n`
    );
    try {
      fs.chmodSync(hookPath, 0o755);
    } catch {
      // ignore chmod failures on Windows
    }

    const instRes = parseJsonStrict(
      (
        await runNodeAsync(
          path.join(KIT_SOURCE_ROOT, 'kit/tools/git-hook.mjs'),
          ['install', '--target', repoDir, '--engine-root', engineDir, '--json'],
          { cwd: repoDir, env }
        )
      ).stdout,
      'git-hook install'
    );
    assert.equal(instRes.ok, true);
    assert.equal(instRes.installed, true);
    assert.equal(instRes.preservedUserHook, true);

    const statusRes = parseJsonStrict(
      (
        await runNodeAsync(
          path.join(KIT_SOURCE_ROOT, 'kit/tools/git-hook.mjs'),
          ['status', '--target', repoDir, '--json'],
          { cwd: repoDir, env }
        )
      ).stdout,
      'git-hook status'
    );
    assert.equal(statusRes.installed, true);
    assert.equal(statusRes.validMarkers, true);

    const uninstRes = parseJsonStrict(
      (
        await runNodeAsync(
          path.join(KIT_SOURCE_ROOT, 'kit/tools/git-hook.mjs'),
          ['uninstall', '--target', repoDir, '--json'],
          { cwd: repoDir, env }
        )
      ).stdout,
      'git-hook uninstall'
    );
    assert.equal(uninstRes.uninstalled, true);
    assert.equal(uninstRes.preservedUserHook, true);
    assert.ok(readTextFile(hookPath).includes('user-ok'));
    assert.equal(readTextFile(hookPath).includes('# dev-coach-pre-commit:start'), false);

    // 2. Re-install via bootstrap.mjs --install-git-hook
    await runNodeAsync(
      path.join(KIT_SOURCE_ROOT, 'scripts/bootstrap.mjs'),
      [
        '--target',
        repoDir,
        '--agents',
        'cursor',
        '--engine-mode',
        'global',
        '--engine-root',
        engineDir,
        '--install-git-hook',
        '--no-hub',
      ],
      { cwd: KIT_SOURCE_ROOT, env }
    );
    assert.ok(readTextFile(hookPath).includes('# dev-coach-pre-commit:start'));
    assert.ok(readTextFile(hookPath).includes('user-ok'));

    await runGitAsync(repoDir, ['add', 'AGENTS.md']);
    await runGitAsync(
      repoDir,
      ['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'commit kit managed files']
    );
    assert.ok(fs.existsSync(userHookMarkerFile), 'Preserved user pre-commit hook must execute');

    // Create active plan.md
    writeSpecStages(repoDir, 'hook-scope', { category: 'non-ui', createPrototypeHtml: false });
    writeTextFile(
      path.join(repoDir, 'specs/active/hook-scope/plan.md'),
      [
        '# 开发任务拆解: hook-scope',
        '',
        '- 状态: 已确认',
        '- 风险等级: M',
        '',
        '## 影响范围（爆炸半径控制）',
        '- **预计新增/修改的文件**：',
        '  - `src/in-scope.js`',
        '- **明确不触碰的既有文件/模块**：',
        '  - `src/forbidden.js`',
        '',
        '## 切片清单',
        '- [ ] T1: 更新 src/in-scope.js',
        '',
      ].join('\n')
    );

    // (a) Staged out-of-scope file must block git commit
    writeTextFile(path.join(repoDir, 'src/out-of-scope.js'), 'export const other = 2;\n');
    await runGitAsync(repoDir, ['add', 'src/out-of-scope.js']);
    const oobCommit = await runGitAsync(
      repoDir,
      ['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'should block oob'],
      { expectFailure: true }
    );
    assert.ok(oobCommit.combined.includes('pre-commit') || oobCommit.combined.includes('hook-scope'));
    await runGitAsync(repoDir, ['reset', 'HEAD', '--', 'src/out-of-scope.js']);
    writeTextFile(path.join(repoDir, 'src/out-of-scope.js'), 'export const other = 1;\n');

    // (b) TOCTOU secret test: stage secret into Git index, then clean working tree without re-staging
    const fakeSk = ['sk', 'proj', 'ToctouTestSecret1234567890abcd'].join('-');
    writeTextFile(path.join(repoDir, 'src/in-scope.js'), `export const key = "${fakeSk}";\n`);
    await runGitAsync(repoDir, ['add', 'src/in-scope.js']);
    // Clean working tree WITHOUT git add -> staged blob still holds fakeSk!
    writeTextFile(path.join(repoDir, 'src/in-scope.js'), 'export const ok = 2;\n');

    await runGitAsync(
      repoDir,
      ['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'should block toctou secret'],
      { expectFailure: true }
    );

    // Also block staged .env
    writeTextFile(path.join(repoDir, '.env'), 'SECRET=123\n');
    await runGitAsync(repoDir, ['add', '-f', '.env']);
    await runGitAsync(
      repoDir,
      ['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'should block staged env'],
      { expectFailure: true }
    );
    await runGitAsync(repoDir, ['reset', 'HEAD', '--', '.env']);
    fs.rmSync(path.join(repoDir, '.env'), { force: true });

    // (c) Clean in-scope staged commit succeeds even when invoked from a subdirectory
    await runGitAsync(repoDir, ['add', 'src/in-scope.js']);
    const subCommitRes = await runGitAsync(
      path.join(repoDir, 'src'),
      ['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'clean in-scope from subdir']
    );
    assert.equal(subCommitRes.status, 0);

    // (d) Multi-proposal all-forbidden regression: 2 active proposals both forbid src/auth.js -> staging ONLY src/auth.js must block
    writeTextFile(
      path.join(repoDir, 'specs/active/hook-scope/plan.md'),
      [
        '# 开发任务拆解: hook-scope',
        '',
        '- 状态: 已确认',
        '- 风险等级: M',
        '',
        '## 影响范围（爆炸半径控制）',
        '- **预计新增/修改的文件**：',
        '  - `src/in-scope.js`',
        '- **明确不触碰的既有文件/模块**：',
        '  - `src/auth.js`',
        '',
        '## 切片清单',
        '- [ ] T1: 更新 src/in-scope.js',
        '',
      ].join('\n')
    );
    writeSpecStages(repoDir, 'hook-scope-b', { category: 'non-ui', createPrototypeHtml: false });
    writeTextFile(
      path.join(repoDir, 'specs/active/hook-scope-b/plan.md'),
      [
        '# 开发任务拆解: hook-scope-b',
        '',
        '- 状态: 已确认',
        '- 风险等级: M',
        '',
        '## 影响范围（爆炸半径控制）',
        '- **预计新增/修改的文件**：',
        '  - `src/out-of-scope.js`',
        '- **明确不触碰的既有文件/模块**：',
        '  - `src/auth.js`',
        '',
        '## 切片清单',
        '- [ ] T1: 更新 src/out-of-scope.js',
        '',
      ].join('\n')
    );
    writeTextFile(path.join(repoDir, 'src/auth.js'), 'export const auth = 2;\n');
    await runGitAsync(repoDir, ['add', 'src/auth.js']);
    const multiForbidCommit = await runGitAsync(
      repoDir,
      ['-c', 'user.name=Dev', '-c', 'user.email=dev@local', 'commit', '-m', 'should block all-forbidden'],
      { expectFailure: true }
    );
    assert.ok(
      multiForbidCommit.combined.includes('src/auth.js') || multiForbidCommit.combined.includes('pre-commit'),
      'Expected pre-commit to report blocked src/auth.js'
    );
  });
});
