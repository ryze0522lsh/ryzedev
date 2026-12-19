import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import {
  KIT_SOURCE_ROOT,
  baseProcessEnv,
  createGitRepoAsync,
  httpRequest,
  killProcessTree,
  parseJsonStrict,
  probeFreePort,
  runNodeAsync,
  withTempDir,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';

const INSTALL_SCRIPT = path.join(KIT_SOURCE_ROOT, 'scripts', 'install.mjs');
const LAUNCHER_SCRIPT = path.join(KIT_SOURCE_ROOT, 'clients', 'pet-shell', 'launcher.mjs');
const HUB_SCRIPT = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'hub.mjs');

function makeIsolatedEnv(tmp, extra = {}) {
  const homeDir = path.join(tmp, 'home');
  const engineDir = path.join(tmp, 'engine');
  const hubDir = path.join(tmp, 'hub');
  fs.mkdirSync(homeDir, { recursive: true });
  return {
    homeDir,
    engineDir,
    hubDir,
    env: baseProcessEnv({
      HOME: homeDir,
      USERPROFILE: homeDir,
      LOCALAPPDATA: path.join(homeDir, 'AppData', 'Local'),
      APPDATA: path.join(homeDir, 'AppData', 'Roaming'),
      DEV_COACH_ENGINE_DIR: engineDir,
      DEV_COACH_HUB_DIR: hubDir,
      DEV_COACH_SKIP_SYSTEM_INTEGRATION: '1',
      DEV_COACH_NO_HUB_AUTOSTART: '1',
      ...extra,
    }),
  };
}

describe('全局引擎安装 (dev-coach setup/init/update)、旧项目瘦身与桌面桌宠壳', { concurrency: true }, () => {
  it('dev-coach setup 仅向已探测宿主安装手动入口，不泄露 00-auto-router', async () => {
    await withTempDir('dck-global-setup-', async (tmp) => {
      const { homeDir, engineDir, hubDir, env } = makeIsolatedEnv(tmp);
      fs.mkdirSync(path.join(homeDir, '.codex'), { recursive: true });
      fs.mkdirSync(path.join(homeDir, '.agents'), { recursive: true });

      const dryRes = await runNodeAsync(
        INSTALL_SCRIPT,
        ['setup', '--dry-run', '--no-hub', '--no-pet', '--json'],
        { cwd: KIT_SOURCE_ROOT, env }
      );
      assert.equal(dryRes.status, 0, dryRes.stderr);
      const dryJson = parseJsonStrict(dryRes.stdout, 'setup dry-run');
      assert.equal(dryJson.ok, true);
      assert.deepEqual(dryJson.detectedHosts.sort(), ['agents', 'codex']);
      assert.equal(fs.existsSync(engineDir), false);

      const setupRes = await runNodeAsync(
        INSTALL_SCRIPT,
        ['setup', '--no-hub', '--no-pet', '--no-autostart', '--style', 'pinyin', '--json'],
        { cwd: KIT_SOURCE_ROOT, env }
      );
      assert.equal(setupRes.status, 0, `${setupRes.stderr}\n${setupRes.stdout}`);
      const setupJson = parseJsonStrict(setupRes.stdout, 'setup real');
      assert.equal(setupJson.ok, true);
      assert.ok(fs.existsSync(path.join(engineDir, 'scripts', 'install.mjs')));
      assert.ok(fs.existsSync(path.join(engineDir, 'clients', 'pet-shell', 'launcher.mjs')));
      assert.ok(fs.existsSync(path.join(engineDir, '.engine-meta.json')));
      assert.ok(fs.existsSync(path.join(homeDir, '.codex', 'skills', 'dc-init', 'SKILL.md')));
      assert.ok(fs.existsSync(path.join(homeDir, '.codex', 'skills', 'dc-gengxin', 'SKILL.md')));
      assert.ok(fs.existsSync(path.join(homeDir, '.agents', 'skills', 'dc-init', 'SKILL.md')));
      assert.equal(
        fs.existsSync(path.join(homeDir, '.codex', 'skills', '00-auto-router')),
        false,
        '全局目录不应安装 00-auto-router'
      );
      assert.equal(
        fs.existsSync(path.join(homeDir, '.cursor')),
        false,
        '未安装的 .cursor 不应被创建'
      );
      const codexYaml = fs.readFileSync(
        path.join(homeDir, '.codex', 'skills', 'dc-init', 'agents', 'openai.yaml'),
        'utf8'
      );
      assert.ok(codexYaml.includes('allow_implicit_invocation: false'));
      const globalInitMd = fs.readFileSync(
        path.join(homeDir, '.codex', 'skills', 'dc-init', 'SKILL.md'),
        'utf8'
      );
      assert.ok(globalInitMd.includes('dev-coach init --target . --agents codex'));
      assert.ok(globalInitMd.includes('dev-coach run '));
      assert.equal(fs.existsSync(hubDir), false);
    });
  });

  it('dev-coach init 默认走轻量 global 模式且 dev-coach run 可调用工具', async () => {
    await withTempDir('dck-global-init-', async (tmp) => {
      const { homeDir, engineDir, hubDir, env } = makeIsolatedEnv(tmp);
      fs.mkdirSync(path.join(homeDir, '.codex'), { recursive: true });
      const projDir = path.join(tmp, 'my-global-proj');
      await createGitRepoAsync(projDir, {
        'package.json': JSON.stringify({ name: 'my-global-proj', version: '1.0.0' }, null, 2),
      });

      const initRes = await runNodeAsync(
        INSTALL_SCRIPT,
        ['init', '--target', projDir, '--agents', 'codex', '--no-hub', '--json'],
        { cwd: KIT_SOURCE_ROOT, env }
      );
      assert.equal(initRes.status, 0, `${initRes.stderr}\n${initRes.stdout}`);
      const initJson = parseJsonStrict(initRes.stdout, 'init JSON');
      assert.equal(initJson.ok, true);
      assert.equal(initJson.engineMode, 'global');
      assert.equal(fs.existsSync(path.join(projDir, '.dev-coach', 'scripts')), false);
      assert.ok(fs.existsSync(path.join(engineDir, 'kit', 'tools', 'doctor.mjs')));
      const projSkill = fs.readFileSync(path.join(projDir, '.codex', 'skills', 'dc-init', 'SKILL.md'), 'utf8');
      assert.ok(projSkill.includes('dev-coach run '));

      const runRes = await runNodeAsync(
        INSTALL_SCRIPT,
        ['run', 'doctor', '--target', projDir, '--no-hub', '--json'],
        { cwd: projDir, env }
      );
      assert.equal(runRes.status, 0, runRes.stderr);
      const docJson = parseJsonStrict(runRes.stdout, 'run doctor JSON');
      assert.equal(docJson.ok, true);
      assert.equal(docJson.engineMode, 'global');
      void hubDir;
    });
  });

  it('dev-coach update 更新全局引擎并将旧 full 项目自动瘦身为 global', async () => {
    await withTempDir('dck-global-slim-', async (tmp) => {
      const { homeDir, engineDir, hubDir, env } = makeIsolatedEnv(tmp);
      fs.mkdirSync(path.join(homeDir, '.codex'), { recursive: true });
      const projDir = path.join(tmp, 'legacy-full-proj');
      await createGitRepoAsync(projDir, {
        'package.json': JSON.stringify({ name: 'legacy-full-proj', version: '1.0.0' }, null, 2),
      });

      const setupRes = await runNodeAsync(
        INSTALL_SCRIPT,
        ['setup', '--no-hub', '--no-pet', '--no-autostart', '--source', KIT_SOURCE_ROOT, '--json'],
        { cwd: KIT_SOURCE_ROOT, env }
      );
      assert.equal(setupRes.status, 0, setupRes.stderr);

      // Install project in legacy full mode (registers into isolated hubDir)
      const fullRes = await runNodeAsync(
        INSTALL_SCRIPT,
        ['--target', projDir, '--agents', 'codex', '--engine-mode', 'full', '--source', KIT_SOURCE_ROOT, '--json'],
        { cwd: KIT_SOURCE_ROOT, env }
      );
      assert.equal(fullRes.status, 0, `${fullRes.stderr}\n${fullRes.stdout}`);
      assert.ok(fs.existsSync(path.join(projDir, '.dev-coach', 'scripts', 'doctor.mjs')));
      assert.ok(fs.existsSync(path.join(hubDir, 'registry.json')));
      writeTextFile(path.join(projDir, 'specs', 'project.md'), '# Keep Me\n');
      writeTextFile(
        path.join(projDir, '.dev-coach', 'config.json'),
        JSON.stringify({ version: 1, initialized: true, commandStyle: 'pinyin' }, null, 2)
      );

      const updRes = await runNodeAsync(
        INSTALL_SCRIPT,
        ['update', '--source', KIT_SOURCE_ROOT, '--no-restart', '--json'],
        { cwd: KIT_SOURCE_ROOT, env }
      );
      assert.equal(updRes.status, 0, `${updRes.stderr}\n${updRes.stdout}`);
      const updJson = parseJsonStrict(updRes.stdout, 'global update JSON');
      assert.equal(updJson.ok, true);
      assert.equal(updJson.scope, 'global');
      assert.equal(updJson.syncedProjects.length, 1);
      assert.equal(updJson.syncedProjects[0].slimmedFromFull, true);
      assert.ok(updJson.syncedProjects[0].removedScriptsCount > 0);
      assert.equal(fs.existsSync(path.join(projDir, '.dev-coach', 'scripts', 'doctor.mjs')), false);
      const nextState = JSON.parse(fs.readFileSync(path.join(projDir, '.dev-coach', 'state.json'), 'utf8'));
      assert.equal(nextState.engineMode, 'global');
      assert.ok(fs.readFileSync(path.join(projDir, 'specs', 'project.md'), 'utf8').includes('Keep Me'));
      void engineDir;
    });
  });

  it('Hub GET /pet-shell 提供迷你球与总看板入口，且 launcher 支持 --help/--dry-run', async () => {
    const helpRes = await runNodeAsync(LAUNCHER_SCRIPT, ['--help'], { cwd: KIT_SOURCE_ROOT });
    assert.equal(helpRes.status, 0, helpRes.stderr);
    assert.ok(helpRes.stdout.includes('start'));
    assert.ok(helpRes.stdout.includes('--mode'));

    await withTempDir('dck-pet-shell-', async (tmp) => {
      const { hubDir, env } = makeIsolatedEnv(tmp);
      const dryRes = await runNodeAsync(
        LAUNCHER_SCRIPT,
        ['start', '--dry-run', '--hub-dir', hubDir, '--json'],
        { cwd: KIT_SOURCE_ROOT, env }
      );
      assert.equal(dryRes.status, 0, dryRes.stderr);
      const dryJson = parseJsonStrict(dryRes.stdout, 'launcher dry-run');
      assert.equal(dryJson.ok, true);
      assert.ok(dryJson.url.endsWith('/pet-shell'));

      const port = await probeFreePort();
      const child = spawn(process.execPath, [HUB_SCRIPT, '--port', String(port), '--no-register'], {
        cwd: KIT_SOURCE_ROOT,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      try {
        let output = '';
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`hub timeout\n${output}`)), 10000);
          const onData = (chunk) => {
            output += chunk.toString('utf8');
            if (output.includes('Ctrl+C')) {
              clearTimeout(timer);
              resolve();
            }
          };
          child.stdout.on('data', onData);
          child.stderr.on('data', onData);
          child.once('exit', (code) => {
            clearTimeout(timer);
            reject(new Error(`hub exited ${code}\n${output}`));
          });
        });

        const res = await httpRequest(`http://127.0.0.1:${port}/pet-shell`);
        assert.equal(res.status, 200);
        assert.ok(res.body.includes('miniOrb'));
        assert.ok(res.body.includes('openBoardBtn'));
        assert.ok(res.body.includes('toggleMiniBtn'));
      } finally {
        await killProcessTree(child);
      }
    });
  });
});
