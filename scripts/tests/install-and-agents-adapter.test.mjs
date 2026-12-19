import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  REPO_ROOT,
  KIT_SOURCE_ROOT,
  withTempDir,
  createGitRepoAsync,
  createCopySourceAndBareRemote,
  bootstrapRepoAsync,
  runToolAsync,
  runNodeAsync,
  parseJsonStrict,
  trackContinueCacheKey,
  cleanupTrackedCacheKeys,
  assertStealthKitCleanInGitStatus,
} from './helpers/e2e-helpers.mjs';
import { REQUIRED_TOOL_LIB_FILES } from '../../kit/tools/lib/constants.mjs';
import { parseEnvKeysSafe, checkGitignoreCoversEnv } from '../../kit/tools/lib/env-wizard.mjs';
import { classifySource, tokenizeCommandArgs } from '../../kit/tools/lib/continue-detect.mjs';
import { stripCodeComments, buildFileRefRegexes } from '../../kit/tools/lib/code-refs.mjs';

const INSTALL_SCRIPT = path.join(KIT_SOURCE_ROOT, 'scripts', 'install.mjs');
const CONTINUE_SCRIPT = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'continue.mjs');

describe('一键安装器 (install.mjs)、开放 Agent Skills (.agents/skills/) 与共享库模块', { concurrency: true }, () => {
  it('install.mjs 支持 --help、--dry-run --json 与自部署防护', async () => {
    const helpRes = await runNodeAsync(INSTALL_SCRIPT, ['--help'], { cwd: REPO_ROOT });
    assert.equal(helpRes.status, 0, `--help 失败: ${helpRes.stderr}`);
    assert.ok(helpRes.stdout.includes('--agents'), '--help 应说明 --agents');
    assert.ok(helpRes.stdout.includes('--mode'), '--help 应说明 --mode');

    const selfGuardRes = await runNodeAsync(
      INSTALL_SCRIPT,
      ['--target', REPO_ROOT, '--dry-run', '--json'],
      { cwd: REPO_ROOT, expectFailure: true }
    );
    assert.notEqual(selfGuardRes.status, 0, '不允许向源仓库目录安装');
    const selfErr = parseJsonStrict(selfGuardRes.stdout, 'install self-guard JSON');
    assert.equal(selfErr.ok, false);

    await withTempDir('dck-install-dry-', async (tmp) => {
      const targetDir = path.join(tmp, 'sample-app');
      fs.mkdirSync(targetDir, { recursive: true });
      const dryRes = await runNodeAsync(
        INSTALL_SCRIPT,
        [
          '--target',
          targetDir,
          '--agents',
          'cursor,agents',
          '--style',
          'en',
          '--mode',
          'stealth',
          '--dry-run',
          '--json',
        ],
        { cwd: KIT_SOURCE_ROOT }
      );
      assert.equal(dryRes.status, 0, `--dry-run 失败: ${dryRes.stderr}`);
      const dryJson = parseJsonStrict(dryRes.stdout, 'install --dry-run JSON');
      assert.equal(dryJson.ok, true);
      assert.equal(dryJson.dryRun, true);
      assert.deepEqual(dryJson.agents, ['cursor', 'agents']);
      assert.equal(dryJson.commandStyle, 'en');
      assert.equal(dryJson.mode, 'stealth');
      assert.ok(dryJson.plannedArtifacts.includes('.agents/skills/'));
      assert.ok(dryJson.plannedArtifacts.includes('.dev-coach/AGENTS.dev-coach.md'));
      assert.equal(fs.existsSync(path.join(targetDir, '.dev-coach')), false, '--dry-run 不应写入文件');
      assert.equal(fs.existsSync(path.join(targetDir, '.agents')), false, '--dry-run 不应创建 .agents');
    });
  });

  it('install.mjs 本地与裸仓库克隆安装 (.agents/skills/ + stealth + doctor 自检)', async () => {
    await withTempDir('dck-install-local-', async (tmp) => {
      const targetDir = path.join(tmp, 'local-target');
      await createGitRepoAsync(targetDir, {
        'package.json': JSON.stringify({ name: 'local-target', version: '1.0.0' }, null, 2),
        'README.md': '# Local Target\n',
      });

      const res = await runNodeAsync(
        INSTALL_SCRIPT,
        ['--target', targetDir, '--agents', 'agents', '--style', 'en', '--json'],
        { cwd: KIT_SOURCE_ROOT }
      );
      assert.equal(res.status, 0, `本地 install 失败: ${res.stderr}\n${res.stdout}`);
      const payload = parseJsonStrict(res.stdout, 'install local JSON');
      assert.equal(payload.ok, true);
      assert.deepEqual(payload.agents, ['agents']);
      assert.equal(payload.doctor.ok, true);

      assert.equal(fs.existsSync(path.join(targetDir, '.cursor')), false, '只选 agents 时不应生成 .cursor');
      assert.equal(fs.existsSync(path.join(targetDir, '.codex')), false, '只选 agents 时不应生成 .codex');
      assert.equal(fs.existsSync(path.join(targetDir, '.dev-coach-tmp')), false, '不应残留 .dev-coach-tmp');
      assert.ok(fs.existsSync(path.join(targetDir, '.agents', 'skills', 'dc-init', 'SKILL.md')));
      assert.ok(fs.existsSync(path.join(targetDir, '.agents', 'skills', 'dc-analyze', 'SKILL.md')));
      assert.equal(
        fs.existsSync(path.join(targetDir, '.agents', 'skills', 'dc-jiexufenxi')),
        false,
        'en 风格下不应保留 pinyin 目录'
      );
      assert.equal(
        fs.existsSync(path.join(targetDir, '.agents', 'skills', 'dc-init', 'agents', 'openai.yaml')),
        false,
        '.agents/skills/ 不应生成 openai.yaml'
      );

      for (const libFile of REQUIRED_TOOL_LIB_FILES) {
        assert.ok(
          fs.existsSync(path.join(targetDir, '.dev-coach', 'scripts', 'lib', libFile)),
          `部署产物缺少 lib/${libFile}`
        );
      }
    });

    await withTempDir('dck-install-remote-', async (tmp) => {
      const { bareUrl } = createCopySourceAndBareRemote(KIT_SOURCE_ROOT, tmp);
      const targetDir = path.join(tmp, 'remote-target');
      await createGitRepoAsync(targetDir, {
        'app.py': 'print("hello")\n',
        'README.md': '# Remote Target\n',
      });

      const res = await runNodeAsync(
        INSTALL_SCRIPT,
        [
          '--source',
          bareUrl,
          '--target',
          targetDir,
          '--agents',
          'codex,agents',
          '--mode',
          'stealth',
          '--json',
        ],
        { cwd: REPO_ROOT }
      );
      assert.equal(res.status, 0, `远端 install 失败: ${res.stderr}\n${res.stdout}`);
      const payload = parseJsonStrict(res.stdout, 'install remote JSON');
      assert.equal(payload.ok, true);
      assert.equal(payload.sourceStrategy, 'git-clone');
      assert.equal(payload.mode, 'stealth');
      assert.equal(payload.doctor.ok, true);
      assert.ok(fs.existsSync(path.join(targetDir, '.codex', 'skills', 'dc-init', 'agents', 'openai.yaml')));
      assert.ok(fs.existsSync(path.join(targetDir, '.agents', 'skills', 'dc-init', 'SKILL.md')));
      assert.equal(fs.existsSync(path.join(targetDir, '.agents', 'skills', 'dc-init', 'agents', 'openai.yaml')), false);
      assert.equal(fs.existsSync(path.join(targetDir, '.dev-coach-tmp')), false, '远端克隆临时目录必须在系统 tmp 清理');

      const excludeText = fs.readFileSync(path.join(targetDir, '.git', 'info', 'exclude'), 'utf8');
      assert.ok(excludeText.includes('.agents/'), '.git/info/exclude 应包含 .agents/');
      assertStealthKitCleanInGitStatus(targetDir);
    });
  });

  it('.agents/skills/ 完整生命周期：样式切换、端裁剪保护自定义文件、隐身接管与一键脱壳', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-agents-lifecycle-', async (tmp) => {
        const projDir = path.join(tmp, 'proj');
        await createGitRepoAsync(projDir, {
          'index.js': 'export const ok = true;\n',
        });

        await bootstrapRepoAsync(KIT_SOURCE_ROOT, projDir, {
          agents: ['codex', 'agents'],
        });

        const docBefore = await runToolAsync(projDir, 'doctor.mjs', ['--json']);
        assert.equal(docBefore.status, 0, docBefore.stderr);
        const docBeforeJson = parseJsonStrict(docBefore.stdout, 'doctor before');
        assert.equal(docBeforeJson.ok, true);

        const toPinyin = await runToolAsync(projDir, 'command-style.mjs', ['--set', 'pinyin', '--json']);
        assert.equal(toPinyin.status, 0, toPinyin.stderr);
        assert.ok(fs.existsSync(path.join(projDir, '.agents', 'skills', 'dc-jiexufenxi', 'SKILL.md')));
        assert.equal(fs.existsSync(path.join(projDir, '.agents', 'skills', 'dc-analyze')), false);

        // 自定义改动后的 .agents 技能应在端裁剪时保留
        const customSkillPath = path.join(projDir, '.agents', 'skills', 'dc-init', 'SKILL.md');
        fs.writeFileSync(customSkillPath, '# custom modified dc-init\n', 'utf8');

        const pruneRes = await runToolAsync(projDir, 'progress.mjs', [
          'init-config',
          '--project-type',
          'existing',
          '--agents',
          'codex',
          '--command-style',
          'en',
          '--json',
        ]);
        assert.equal(pruneRes.status, 0, `progress init-config 裁剪失败: ${pruneRes.stderr}`);
        assert.ok(fs.existsSync(customSkillPath), '自定义修改的 .agents 技能应保留');
        assert.equal(
          fs.existsSync(path.join(projDir, '.agents', 'skills', '00-auto-router')),
          false,
          '未修改的 .agents 技能应随端裁剪清理'
        );

        const docAfterPrune = await runToolAsync(projDir, 'doctor.mjs', ['--json']);
        assert.equal(docAfterPrune.status, 0, docAfterPrune.stderr);
        assert.equal(parseJsonStrict(docAfterPrune.stdout, 'doctor after prune').ok, true);

        // continue.mjs takeover --agents agents --mode stealth -> clean-check -> shell-off
        const legacySrc = path.join(tmp, 'legacy-src');
        await createGitRepoAsync(legacySrc, {
          'package.json': JSON.stringify({ name: 'legacy-src', scripts: { test: 'node -e "process.exit(0)"' } }),
          'src/main.js': 'console.log("ok");\n',
        });
        const archiveOut = path.join(tmp, 'shell-off-archive');

        const takeRes = await runNodeAsync(
          CONTINUE_SCRIPT,
          [
            'takeover',
            '--source',
            legacySrc,
            '--mode',
            'stealth',
            '--agents',
            'agents',
            '--skip-probe',
            '--json',
          ],
          { cwd: REPO_ROOT }
        );
        assert.equal(takeRes.status, 0, `takeover 失败: ${takeRes.stderr}\n${takeRes.stdout}`);
        const takeJson = parseJsonStrict(takeRes.stdout, 'takeover agents stealth');
        trackContinueCacheKey(takeJson, cacheKeys);
        assert.equal(takeJson.ok, true);
        assert.ok(fs.existsSync(path.join(legacySrc, '.agents', 'skills', 'dc-init', 'SKILL.md')));
        assert.equal(fs.existsSync(path.join(legacySrc, '.cursor')), false);
        assert.equal(fs.existsSync(path.join(legacySrc, '.codex')), false);
        assertStealthKitCleanInGitStatus(legacySrc);

        const cleanBefore = await runNodeAsync(
          CONTINUE_SCRIPT,
          ['clean-check', '--target', legacySrc, '--json'],
          { cwd: legacySrc, expectFailure: true }
        );
        const cleanBeforeJson = parseJsonStrict(cleanBefore.stdout, 'clean-check before shell-off');
        assert.equal(cleanBeforeJson.clean, false);
        assert.ok(
          cleanBeforeJson.findings.some((f) => String(f.path || '').includes('.agents')),
          '脱壳前 clean-check 应检测到 .agents 套件产物'
        );

        const shellOffRes = await runNodeAsync(
          CONTINUE_SCRIPT,
          ['shell-off', '--target', legacySrc, '--archive-dir', archiveOut, '--json'],
          { cwd: legacySrc }
        );
        assert.equal(shellOffRes.status, 0, `shell-off 失败: ${shellOffRes.stderr}\n${shellOffRes.stdout}`);
        const shellOffJson = parseJsonStrict(shellOffRes.stdout, 'shell-off JSON');
        assert.equal(shellOffJson.ok, true);
        assert.equal(fs.existsSync(path.join(legacySrc, '.agents')), false, 'shell-off 后不应残留 .agents');

        const cleanAfter = await runNodeAsync(
          CONTINUE_SCRIPT,
          ['clean-check', '--target', legacySrc, '--json'],
          { cwd: legacySrc }
        );
        assert.equal(cleanAfter.status, 0, cleanAfter.stderr);
        assert.equal(parseJsonStrict(cleanAfter.stdout, 'clean-check after shell-off').clean, true);
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('kit/tools/lib/ 拆出模块基础行为校验 (env-wizard, continue-detect, code-refs)', async () => {
    assert.ok(REQUIRED_TOOL_LIB_FILES.length >= 7, '应至少包含 7 个共享 lib 模块');

    const envEntries = parseEnvKeysSafe(
      'PORT=3000 # app port\nOPENAI_API_KEY="sk-1234567890abcdef12345678"\nDB_URL=postgres://user:pass@localhost/db\nEMPTY_KEY=\n',
      { keepNonSecretExample: true }
    );
    const byKey = new Map(envEntries.map((e) => [e.key, e]));
    assert.equal(byKey.get('PORT').isSecret, false);
    assert.equal(byKey.get('PORT').safeExample, '3000');
    assert.equal(byKey.get('OPENAI_API_KEY').isSecret, true);
    assert.equal(byKey.get('OPENAI_API_KEY').safeExample, null);
    assert.equal(byKey.get('DB_URL').isSecret, true);
    assert.equal(byKey.get('EMPTY_KEY').isEmpty, true);

    await withTempDir('dck-lib-unit-', async (tmp) => {
      fs.writeFileSync(path.join(tmp, '.gitignore'), 'node_modules/\n.env\n', 'utf8');
      assert.equal(checkGitignoreCoversEnv(tmp), true);
      fs.writeFileSync(path.join(tmp, '.gitignore'), '.env\n!.env\n', 'utf8');
      assert.equal(checkGitignoreCoversEnv(tmp), false);

      const remoteInfo = classifySource('https://github.com/example/my-app.git');
      assert.equal(remoteInfo.sourceType, 'remote');
      assert.equal(remoteInfo.repoName, 'my-app');

      const tokens = tokenizeCommandArgs('node "my script.mjs" --flag \'val with space\'');
      assert.deepEqual(tokens, ['node', 'my script.mjs', '--flag', 'val with space']);

      const stripped = stripCodeComments(
        '// legacy/old-doc.md\nconst a = "docs/guide.md"; /* ignore/me.md */\nconst u = "https://example.com/a";',
        'app.js'
      );
      assert.equal(stripped.includes('old-doc.md'), false);
      assert.equal(stripped.includes('ignore/me.md'), false);
      assert.equal(stripped.includes('docs/guide.md'), true);
      assert.equal(stripped.includes('https://example.com/a'), true);

      const regexes = buildFileRefRegexes('docs/guide.md', tmp);
      assert.ok(regexes.some((re) => re.test(stripped)));
    });
  });
});
