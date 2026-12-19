import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  KIT_SOURCE_ROOT,
  REPO_ROOT,
  bootstrapRepoAsync,
  cleanupTrackedCacheKeys,
  createCopySourceAndBareRemote,
  createGitRepoAsync,
  normLf,
  parseJsonStrict,
  pushCommitToBareRemote,
  readTextFile,
  runGitAsync,
  runNodeAsync,
  runToolAsync,
  trackContinueCacheKey,
  withTempDir,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';

describe('Update & Shared Library (kit/tools/lib/)', { concurrency: 3 }, () => {
  it('Step 8 (8a-8d): update.mjs remote sync across managed/cursor/stealth, prune/preserve, --force, recovery, self-guard', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-upd-step8-', async (tmp) => {
        const bareKitDir = path.join(tmp, 'remote-kit.git');
        const workKitDir = path.join(tmp, 'work-kit');
        fs.mkdirSync(bareKitDir, { recursive: true });
        await runGitAsync(bareKitDir, ['init', '--bare']);
        await runGitAsync(bareKitDir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);

        const bareKitUrl = pathToFileURL(bareKitDir).href;
        await runGitAsync(tmp, ['clone', KIT_SOURCE_ROOT, workKitDir]);
        await runGitAsync(workKitDir, ['checkout', '-B', 'main']);
        await runGitAsync(workKitDir, ['remote', 'set-url', 'origin', bareKitUrl]);
        await runGitAsync(workKitDir, ['push', '-u', 'origin', 'main']);
        const commitV1 = (await runGitAsync(workKitDir, ['rev-parse', 'HEAD'])).stdout.trim();

        // 8a. 3 deployed target projects: managed dual / cursor-only / stealth
        const managedProj = path.join(tmp, 'proj-managed');
        writeTextFile(path.join(managedProj, 'src/app.js'), 'export const v = 1;\n');
        writeTextFile(path.join(managedProj, 'AGENTS.md'), '# User Custom Header\nKeep my custom rules.\n');
        writeTextFile(path.join(managedProj, '.codex/config.toml'), 'model = "custom-keep"\n');

        await runGitAsync(managedProj, ['clone', '--depth', '1', bareKitUrl, '.dev-coach-tmp']);
        await runNodeAsync('.dev-coach-tmp/scripts/bootstrap.mjs', ['--target', '.'], { cwd: managedProj });
        fs.rmSync(path.join(managedProj, '.dev-coach-tmp'), { recursive: true, force: true });

        writeTextFile(path.join(managedProj, 'specs/active/user-feat/brief.md'), '# 用户提案\n\n- 状态: 已确认\n');
        writeTextFile(path.join(managedProj, 'qa/reports/2026-12-14-release-test.md'), '# 历史测试报告\n- 结论: 建议交付\n');
        await runToolAsync(managedProj, 'progress.mjs', [
          'init-config',
          '--mode',
          'managed',
          '--category',
          'non-ui',
          '--project-name',
          'KeepManaged',
          '--json',
        ]);
        await runToolAsync(managedProj, 'progress.mjs', [
          'init-milestone',
          '--slug',
          'user-feat',
          '--id',
          'M1',
          '--title',
          '保留里程碑进度',
          '--tasks-json',
          JSON.stringify([{ id: 'T1', title: 'Keep task', wave: 1 }]),
          '--json',
        ]);

        const managedStateV1 = JSON.parse(fs.readFileSync(path.join(managedProj, '.dev-coach/state.json'), 'utf8'));
        assert.equal(managedStateV1.sourceRepo, bareKitUrl);
        assert.equal(managedStateV1.sourceBranch, 'main');
        assert.equal(managedStateV1.sourceCommit, commitV1);

        const checkNoUpdate = parseJsonStrict(
          (await runToolAsync(managedProj, 'update.mjs', ['--check', '--json'])).stdout,
          'check no update'
        );
        assert.equal(checkNoUpdate.ok, true);
        assert.equal(checkNoUpdate.hasUpdate, false);

        const applyNoUpdate = parseJsonStrict(
          (await runToolAsync(managedProj, 'update.mjs', ['apply', '--json'])).stdout,
          'apply no update'
        );
        assert.equal(applyNoUpdate.ok, true);
        assert.equal(applyNoUpdate.alreadyUpToDate, true);
        assert.equal(applyNoUpdate.updated, false);
        assert.equal(applyNoUpdate.doctorPassed, true);
        assert.equal(applyNoUpdate.codexNesting?.exists, true);
        assert.equal(applyNoUpdate.codexNesting?.nestingReady, false);
        assert.ok(
          Array.isArray(applyNoUpdate.notices) &&
            applyNoUpdate.notices.some(
              (n) => n.includes('.codex/config.toml') && n.includes('--fix-codex') && n.includes('/dc-init')
            ),
          `alreadyUpToDate 时旧版 .codex/config.toml 仍应输出升级提示，实际=${JSON.stringify(applyNoUpdate.notices)}`
        );
        assert.equal(
          normLf(fs.readFileSync(path.join(managedProj, '.codex/config.toml'), 'utf8')),
          'model = "custom-keep"\n'
        );

        const applyNoUpdateHuman = (await runToolAsync(managedProj, 'update.mjs', ['apply'])).stdout;
        assert.ok(
          applyNoUpdateHuman.includes('当前已是最新版本') &&
            applyNoUpdateHuman.includes('💡 升级提示') &&
            applyNoUpdateHuman.includes('--fix-codex'),
          `alreadyUpToDate 人类输出应包含升级提示，实际:\n${applyNoUpdateHuman}`
        );
        assert.equal(
          normLf(fs.readFileSync(path.join(managedProj, '.codex/config.toml'), 'utf8')),
          'model = "custom-keep"\n'
        );

        // alreadyUpToDate with missing required managed file -> doctorPassed: false / ok: false
        const noUpdFirstCmdPath = path.join(managedProj, '.cursor/commands/dc-init.md');
        const savedNoUpdFirstCmd = fs.readFileSync(noUpdFirstCmdPath);
        fs.rmSync(noUpdFirstCmdPath);
        try {
          const brokenNoUpdate = parseJsonStrict(
            (await runToolAsync(managedProj, 'update.mjs', ['apply', '--json'], { expectFailure: true })).stdout,
            'broken no update'
          );
          assert.equal(brokenNoUpdate.ok, false);
          assert.equal(brokenNoUpdate.alreadyUpToDate, true);
          assert.equal(brokenNoUpdate.doctorPassed, false);
          assert.ok(
            Array.isArray(brokenNoUpdate.notices) && brokenNoUpdate.notices.some((n) => n.includes('--fix-codex')),
            `alreadyUpToDate 体检失败时仍应保留升级提示，实际=${JSON.stringify(brokenNoUpdate.notices)}`
          );
          const brokenNoUpdateHuman = (
            await runToolAsync(managedProj, 'update.mjs', ['apply'], { expectFailure: true })
          ).combined;
          assert.ok(
            brokenNoUpdateHuman.includes('💡 升级提示') && brokenNoUpdateHuman.includes('❌'),
            `alreadyUpToDate 体检失败人类输出应含提示与错误，实际:\n${brokenNoUpdateHuman}`
          );
        } finally {
          fs.writeFileSync(noUpdFirstCmdPath, savedNoUpdFirstCmd);
        }

        // Cursor-only project
        const cursorUpdProj = path.join(tmp, 'proj-cursor-only');
        fs.mkdirSync(cursorUpdProj, { recursive: true });
        await runGitAsync(cursorUpdProj, ['clone', '--depth', '1', bareKitUrl, '.dev-coach-tmp']);
        await runNodeAsync('.dev-coach-tmp/scripts/bootstrap.mjs', ['--target', '.', '--agents', 'cursor'], {
          cwd: cursorUpdProj,
        });
        fs.rmSync(path.join(cursorUpdProj, '.dev-coach-tmp'), { recursive: true, force: true });

        // Stealth project (tracked AGENTS.md & .gitignore)
        const stealthProj = path.join(tmp, 'proj-stealth');
        await createGitRepoAsync(stealthProj, {
          'AGENTS.md': '# Repo Original Agents\nDo not modify me.\n',
          '.gitignore': 'node_modules/\n',
          'src/main.js': 'console.log("stealth");\n',
        });
        const origStealthAgents = fs.readFileSync(path.join(stealthProj, 'AGENTS.md'), 'utf8');
        const origStealthGitignore = fs.readFileSync(path.join(stealthProj, '.gitignore'), 'utf8');
        trackContinueCacheKey(stealthProj, cacheKeys);

        const kitRunnerForTakeover = path.join(tmp, 'kit-runner-takeover');
        await runGitAsync(tmp, ['clone', '--depth', '1', bareKitUrl, kitRunnerForTakeover]);
        await runNodeAsync(
          path.join(kitRunnerForTakeover, 'kit/tools/continue.mjs'),
          ['takeover', '--source', stealthProj, '--mode', 'stealth', '--skip-probe', '--json'],
          { cwd: tmp }
        );
        const stealthStateV1 = JSON.parse(fs.readFileSync(path.join(stealthProj, '.dev-coach/state.json'), 'utf8'));
        assert.equal(stealthStateV1.sourceRepo, bareKitUrl);
        assert.equal(stealthStateV1.mode, 'stealth');
        assert.ok(!fs.existsSync(path.join(stealthProj, 'README.md')), 'stealth 模式接管不得生成根目录 README.md');

        // 8b. Push v1.2.0 update (new skill, agents-entry change, update.mjs self-update, demo agents)
        const pkgV2 = JSON.parse(fs.readFileSync(path.join(workKitDir, 'package.json'), 'utf8'));
        pkgV2.version = '1.2.0';
        writeTextFile(path.join(workKitDir, 'package.json'), JSON.stringify(pkgV2, null, 2) + '\n');
        const agentsEntryV2Path = path.join(workKitDir, 'kit/rules/agents-entry.md');
        writeTextFile(
          agentsEntryV2Path,
          fs.readFileSync(agentsEntryV2Path, 'utf8') + '\n<!-- release-marker-v1.2.0 -->\n'
        );
        const updateToolV2Path = path.join(workKitDir, 'kit/tools/update.mjs');
        writeTextFile(
          updateToolV2Path,
          fs.readFileSync(updateToolV2Path, 'utf8') + '\n// self-updated-v1.2.0\n'
        );
        const demoSkillDir = path.join(workKitDir, 'kit/skills/99-update-demo');
        writeTextFile(
          path.join(demoSkillDir, 'SKILL.md'),
          '---\nname: 99-update-demo\ndescription: 更新测试示例技能\n---\n\n# 示例技能 v1.2.0\n\n见 references/guide.md。\n'
        );
        writeTextFile(path.join(demoSkillDir, 'references/guide.md'), '# Guide\nDemo reference.\n');
        writeTextFile(
          path.join(demoSkillDir, 'agents/openai.yaml'),
          'interface:\n  display_name: "99-update-demo"\n  short_description: "demo"\n  default_prompt: "run $99-update-demo"\n\npolicy:\n  allow_implicit_invocation: false\n'
        );
        const demoCursorAgent = path.join(workKitDir, 'kit/agents/cursor/coach-demo.md');
        const demoCodexAgent = path.join(workKitDir, 'kit/agents/codex/coach-demo.toml');
        writeTextFile(
          demoCursorAgent,
          '---\nname: coach-demo\ndescription: 更新测试示例子分身\nreadonly: true\n---\n\n# Demo Agent\n'
        );
        writeTextFile(demoCodexAgent, 'developer_instructions = "demo agent"\n');
        await runGitAsync(workKitDir, ['add', '-A']);
        await runGitAsync(workKitDir, [
          '-c',
          'user.name=Maintainer',
          '-c',
          'user.email=maintainer@local',
          'commit',
          '-m',
          'release v1.2.0',
        ]);
        await runGitAsync(workKitDir, ['push', 'origin', 'main']);
        const commitV2 = (await runGitAsync(workKitDir, ['rev-parse', 'HEAD'])).stdout.trim();

        // --check detects update without modifying local files
        const checkHasUpdate = parseJsonStrict(
          (await runToolAsync(managedProj, 'update.mjs', ['--check', '--json'])).stdout,
          'check has update'
        );
        assert.equal(checkHasUpdate.hasUpdate, true);
        assert.equal(checkHasUpdate.remoteCommit, commitV2);
        assert.ok(!fs.existsSync(path.join(managedProj, '.cursor/skills/99-update-demo/SKILL.md')), '--check 不得修改本地文件');

        // Apply in managed project
        const expectedPrevVersion = JSON.parse(
          fs.readFileSync(path.join(KIT_SOURCE_ROOT, 'package.json'), 'utf8')
        ).version;
        const updManagedRes = parseJsonStrict(
          (await runToolAsync(managedProj, 'update.mjs', ['--json'])).stdout,
          'update managed'
        );
        assert.equal(updManagedRes.ok, true);
        assert.equal(updManagedRes.updated, true);
        assert.equal(updManagedRes.previousVersion, expectedPrevVersion);
        assert.equal(updManagedRes.newVersion, '1.2.0');
        assert.equal(updManagedRes.newCommit, commitV2);
        assert.equal(updManagedRes.latestCommitMessage, 'release v1.2.0');
        assert.ok(updManagedRes.added.includes('.cursor/skills/99-update-demo/SKILL.md'));
        assert.ok(updManagedRes.added.includes('.codex/skills/99-update-demo/SKILL.md'));
        assert.ok(updManagedRes.added.includes('.cursor/skills/99-update-demo/references/guide.md'));
        assert.ok(updManagedRes.added.includes('.codex/skills/99-update-demo/references/guide.md'));
        assert.ok(updManagedRes.added.includes('.codex/skills/99-update-demo/agents/openai.yaml'));
        assert.ok(
          !fs.existsSync(path.join(managedProj, '.cursor/skills/99-update-demo/agents')),
          'agents/openai.yaml 不得部署到 .cursor/skills/'
        );
        assert.ok(updManagedRes.added.includes('.cursor/agents/coach-demo.md'));
        assert.ok(updManagedRes.added.includes('.codex/agents/coach-demo.toml'));
        assert.ok(updManagedRes.updatedFiles.includes('.dev-coach/scripts/update.mjs'));
        assert.ok(updManagedRes.doctorPassed);
        assert.ok(Array.isArray(updManagedRes.notices) && updManagedRes.notices.length >= 1, '旧版 .codex/config.toml 应输出非破坏性升级提示');
        assert.ok(
          updManagedRes.notices.some((n) => n.includes('.codex/config.toml') && n.includes('--fix-codex')),
          `升级提示应包含 --fix-codex 指引，实际=${JSON.stringify(updManagedRes.notices)}`
        );

        const managedAgentsV2 = fs.readFileSync(path.join(managedProj, 'AGENTS.md'), 'utf8');
        assert.ok(managedAgentsV2.includes('# User Custom Header') && managedAgentsV2.includes('Keep my custom rules.'));
        assert.ok(managedAgentsV2.includes('<!-- release-marker-v1.2.0 -->'));
        assert.equal(normLf(fs.readFileSync(path.join(managedProj, 'src/app.js'), 'utf8')), 'export const v = 1;\n');
        assert.equal(normLf(fs.readFileSync(path.join(managedProj, '.codex/config.toml'), 'utf8')), 'model = "custom-keep"\n');
        assert.ok(fs.existsSync(path.join(managedProj, 'specs/active/user-feat/brief.md')));
        assert.ok(fs.existsSync(path.join(managedProj, 'qa/reports/2026-12-14-release-test.md')));
        assert.equal(JSON.parse(fs.readFileSync(path.join(managedProj, '.dev-coach/config.json'), 'utf8')).projectName, 'KeepManaged');
        assert.equal(
          JSON.parse(fs.readFileSync(path.join(managedProj, '.dev-coach/milestone-progress.json'), 'utf8')).milestoneTitle,
          '保留里程碑进度'
        );
        assert.ok(fs.readFileSync(path.join(managedProj, '.dev-coach/scripts/update.mjs'), 'utf8').includes('self-updated-v1.2.0'));
        await runToolAsync(managedProj, 'doctor.mjs', []);

        // Apply in cursor-only project: must not create .codex
        const updCursorRes = parseJsonStrict(
          (await runToolAsync(cursorUpdProj, 'update.mjs', ['--json'])).stdout,
          'update cursor-only'
        );
        assert.equal(updCursorRes.ok, true);
        assert.equal(updCursorRes.updated, true);
        assert.ok(fs.existsSync(path.join(cursorUpdProj, '.cursor/skills/99-update-demo/SKILL.md')));
        assert.ok(!fs.existsSync(path.join(cursorUpdProj, '.codex')), 'cursor 单端项目更新后不得生成 .codex');
        await runToolAsync(cursorUpdProj, 'doctor.mjs', []);

        // Apply in stealth project: AGENTS.md, .gitignore, git status stay clean
        const updStealthRes = parseJsonStrict(
          (await runToolAsync(stealthProj, 'update.mjs', ['--json'])).stdout,
          'update stealth'
        );
        assert.equal(updStealthRes.ok, true);
        assert.equal(updStealthRes.updated, true);
        assert.equal(updStealthRes.mode, 'stealth');
        assert.equal(fs.readFileSync(path.join(stealthProj, 'AGENTS.md'), 'utf8'), origStealthAgents);
        assert.equal(fs.readFileSync(path.join(stealthProj, '.gitignore'), 'utf8'), origStealthGitignore);
        assert.ok(
          fs.readFileSync(path.join(stealthProj, '.dev-coach/AGENTS.dev-coach.md'), 'utf8').includes('<!-- release-marker-v1.2.0 -->')
        );
        assert.equal((await runGitAsync(stealthProj, ['status', '--porcelain'])).stdout.trim(), '', 'stealth 项目更新后 git status 必须干净');
        const stealthContState = JSON.parse(fs.readFileSync(path.join(stealthProj, '.dev-coach/continue-state.json'), 'utf8'));
        assert.ok(stealthContState.createdFiles.includes('.cursor/skills/99-update-demo/SKILL.md'));
        await runToolAsync(stealthProj, 'doctor.mjs', []);

        // 8c. Push v1.3.0 removing demo skill & agents: unmodified files cleaned, customized preserved
        pkgV2.version = '1.3.0';
        writeTextFile(path.join(workKitDir, 'package.json'), JSON.stringify(pkgV2, null, 2) + '\n');
        fs.rmSync(demoSkillDir, { recursive: true, force: true });
        fs.rmSync(demoCursorAgent, { force: true });
        fs.rmSync(demoCodexAgent, { force: true });
        await runGitAsync(workKitDir, ['add', '-A']);
        await runGitAsync(workKitDir, [
          '-c',
          'user.name=Maintainer',
          '-c',
          'user.email=maintainer@local',
          'commit',
          '-m',
          'release v1.3.0 remove demo',
        ]);
        await runGitAsync(workKitDir, ['push', 'origin', 'main']);

        const customCodexSkill = path.join(managedProj, '.codex/skills/99-update-demo/SKILL.md');
        writeTextFile(customCodexSkill, '# 用户本地魔改的旧技能\n');
        const customCodexAgent = path.join(managedProj, '.codex/agents/coach-demo.toml');
        writeTextFile(customCodexAgent, 'developer_instructions = "user custom agent"\n');

        const updV3Res = parseJsonStrict(
          (await runToolAsync(managedProj, 'update.mjs', ['--json'])).stdout,
          'update v1.3.0'
        );
        assert.equal(updV3Res.ok, true);
        assert.equal(updV3Res.newVersion, '1.3.0');
        assert.ok(updV3Res.removed.includes('.cursor/skills/99-update-demo/SKILL.md'));
        assert.ok(updV3Res.removed.includes('.cursor/skills/99-update-demo/references/guide.md'));
        assert.ok(updV3Res.removed.includes('.codex/skills/99-update-demo/references/guide.md'));
        assert.ok(updV3Res.removed.includes('.codex/skills/99-update-demo/agents/openai.yaml'));
        assert.ok(updV3Res.removed.includes('.cursor/agents/coach-demo.md'));
        assert.ok(!fs.existsSync(path.join(managedProj, '.cursor/skills/99-update-demo')), '清理后应移除空技能目录');
        assert.ok(!fs.existsSync(path.join(managedProj, '.codex/skills/99-update-demo/references')), '清理后应移除空 references/ 子目录');
        assert.ok(!fs.existsSync(path.join(managedProj, '.codex/skills/99-update-demo/agents')), '清理后应移除空 agents/ 子目录');
        assert.ok(!fs.existsSync(path.join(managedProj, '.cursor/agents/coach-demo.md')), '清理后应移除未修改的旧受管 Cursor 子分身');
        assert.ok(updV3Res.preservedCustomFiles.includes('.codex/skills/99-update-demo/SKILL.md'));
        assert.ok(updV3Res.preservedCustomFiles.includes('.codex/agents/coach-demo.toml'));
        assert.ok(fs.existsSync(customCodexSkill), '用户本地修改过的旧受管文件必须保留');
        assert.ok(fs.existsSync(customCodexAgent), '用户本地修改过的旧受管 Codex 子分身必须保留');

        // 8d. --force recovery, missing sourceRepo fallback, invalid repo rejection, self-update guard
        fs.rmSync(path.join(managedProj, '.cursor/commands/dc-gengxin.md'));
        await runToolAsync(managedProj, 'doctor.mjs', [], { expectFailure: true });
        const forcedRes = parseJsonStrict(
          (await runToolAsync(managedProj, 'update.mjs', ['--force', '--json'])).stdout,
          'update --force'
        );
        assert.equal(forcedRes.ok, true);
        assert.equal(forcedRes.forced, true);
        assert.ok(fs.existsSync(path.join(managedProj, '.cursor/commands/dc-gengxin.md')));
        await runToolAsync(managedProj, 'doctor.mjs', []);

        const mStatePath = path.join(managedProj, '.dev-coach/state.json');
        const mStateBefore = JSON.parse(fs.readFileSync(mStatePath, 'utf8'));
        delete mStateBefore.sourceRepo;
        delete mStateBefore.sourceCommit;
        writeTextFile(mStatePath, JSON.stringify(mStateBefore, null, 2) + '\n');
        await runToolAsync(managedProj, 'update.mjs', ['--check'], { expectFailure: true });
        const recoverRes = parseJsonStrict(
          (await runToolAsync(managedProj, 'update.mjs', ['--source', bareKitUrl, '--json'])).stdout,
          'update --source recover'
        );
        assert.equal(recoverRes.ok, true);
        const mStateAfterRecover = JSON.parse(fs.readFileSync(mStatePath, 'utf8'));
        assert.equal(mStateAfterRecover.sourceRepo, bareKitUrl);

        // Invalid non-kit repo rejected
        const invalidBare = path.join(tmp, 'invalid-repo.git');
        const invalidSeed = path.join(tmp, 'invalid-seed');
        fs.mkdirSync(invalidBare, { recursive: true });
        await runGitAsync(invalidBare, ['init', '--bare']);
        await createGitRepoAsync(invalidSeed, { 'README.md': 'not a kit\n' });
        await runGitAsync(invalidSeed, ['remote', 'add', 'origin', pathToFileURL(invalidBare).href]);
        await runGitAsync(invalidSeed, ['push', 'origin', 'HEAD:main']);
        await runToolAsync(
          managedProj,
          'update.mjs',
          ['--source', pathToFileURL(invalidBare).href, '--force'],
          { expectFailure: true }
        );
        assert.equal(JSON.parse(fs.readFileSync(mStatePath, 'utf8')).sourceRepo, bareKitUrl);

        // Self-update guard on REPO_ROOT
        await runNodeAsync(
          path.join(REPO_ROOT, 'kit/tools/update.mjs'),
          ['--target', REPO_ROOT, '--check'],
          { cwd: tmp, expectFailure: true }
        );
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('Step 16 (16a-16c): P3 F11 kit/tools/lib/ packaging, remote sync/prune, worktree & continue cleanup', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-lib-step16-', async (tmp) => {
        const p3Proj = path.join(tmp, 'proj');
        await createGitRepoAsync(p3Proj, { 'src/index.js': 'export const ok = true;\n' });

        // 16a: bootstrap deploys lib/*.mjs & manifest.json; doctor detects missing lib/spec.mjs
        await bootstrapRepoAsync(KIT_SOURCE_ROOT, p3Proj, { agents: ['cursor'] });
        const p3Manifest = JSON.parse(fs.readFileSync(path.join(p3Proj, '.dev-coach/manifest.json'), 'utf8'));
        for (const libName of ['constants.mjs', 'fs-git.mjs', 'toml.mjs', 'spec.mjs']) {
          const libRel = `.dev-coach/scripts/lib/${libName}`;
          assert.ok(fs.existsSync(path.join(p3Proj, libRel)), `bootstrap 应部署 ${libRel}`);
          assert.ok(p3Manifest.files[libRel], `manifest 应记录 ${libRel}`);
        }
        const p3DocOk = parseJsonStrict((await runToolAsync(p3Proj, 'doctor.mjs', ['--json'])).stdout);
        assert.equal(p3DocOk.ok, true, '初始部署后 doctor.mjs 应通过');

        const libSpecPath = path.join(p3Proj, '.dev-coach/scripts/lib/spec.mjs');
        const savedLibSpec = fs.readFileSync(libSpecPath);
        fs.rmSync(libSpecPath);
        const p3DocFail = await runToolAsync(p3Proj, 'doctor.mjs', ['--json'], { expectFailure: true });
        assert.ok(
          p3DocFail.combined.includes('spec.mjs'),
          `删除 .dev-coach/scripts/lib/spec.mjs 后 doctor.mjs 必须退出非零并指明缺失模块，实际=${p3DocFail.combined}`
        );
        fs.writeFileSync(libSpecPath, savedLibSpec);
        const p3DocRestored = parseJsonStrict((await runToolAsync(p3Proj, 'doctor.mjs', ['--json'])).stdout);
        assert.equal(p3DocRestored.ok, true, '恢复 lib/spec.mjs 后 doctor.mjs 应重新通过');

        // 16b: remote update.mjs add, update, preserve custom edit & prune removed lib/ + empty nested dirs
        const p3BareKit = path.join(tmp, 'remote-kit-f11.git');
        const p3WorkKit = path.join(tmp, 'work-kit-f11');
        fs.mkdirSync(p3BareKit, { recursive: true });
        await runGitAsync(p3BareKit, ['init', '--bare']);
        await runGitAsync(p3BareKit, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
        const p3BareUrl = pathToFileURL(p3BareKit).href;
        await runGitAsync(tmp, ['clone', KIT_SOURCE_ROOT, p3WorkKit]);
        await runGitAsync(p3WorkKit, ['config', 'user.name', 'P3 Kit Maintainer']);
        await runGitAsync(p3WorkKit, ['config', 'user.email', 'p3kit@local']);
        await runGitAsync(p3WorkKit, ['checkout', '-B', 'main']);
        await runGitAsync(p3WorkKit, ['remote', 'set-url', 'origin', p3BareUrl]);
        await runGitAsync(p3WorkKit, ['push', '-u', 'origin', 'main']);

        const p3UpdProj = path.join(tmp, 'proj-update');
        writeTextFile(path.join(p3UpdProj, 'src/app.js'), 'export const a = 1;\n');
        await runGitAsync(p3UpdProj, ['clone', '--depth', '1', p3BareUrl, '.dev-coach-tmp']);
        await runNodeAsync('.dev-coach-tmp/scripts/bootstrap.mjs', ['--target', '.', '--agents', 'cursor'], {
          cwd: p3UpdProj,
        });
        fs.rmSync(path.join(p3UpdProj, '.dev-coach-tmp'), { recursive: true, force: true });

        writeTextFile(path.join(p3WorkKit, 'kit/tools/lib/extra-helper.mjs'), 'export const EXTRA_VER = 1;\n');
        writeTextFile(path.join(p3WorkKit, 'kit/tools/lib/nested/sub.mjs'), 'export const SUB_VER = 1;\n');
        await runGitAsync(p3WorkKit, ['add', '-A']);
        await runGitAsync(p3WorkKit, ['commit', '-m', 'feat: add extra lib helpers']);
        await runGitAsync(p3WorkKit, ['push', 'origin', 'main']);

        const updAddRes = parseJsonStrict((await runToolAsync(p3UpdProj, 'update.mjs', ['apply', '--json'])).stdout);
        assert.equal(updAddRes.ok, true);
        assert.ok(updAddRes.added.includes('.dev-coach/scripts/lib/extra-helper.mjs'));
        assert.ok(updAddRes.added.includes('.dev-coach/scripts/lib/nested/sub.mjs'));
        const manifestV2 = JSON.parse(fs.readFileSync(path.join(p3UpdProj, '.dev-coach/manifest.json'), 'utf8'));
        assert.ok(manifestV2.files['.dev-coach/scripts/lib/extra-helper.mjs']);
        assert.ok(manifestV2.files['.dev-coach/scripts/lib/nested/sub.mjs']);

        writeTextFile(path.join(p3WorkKit, 'kit/tools/lib/nested/sub.mjs'), 'export const SUB_VER = 2;\n');
        await runGitAsync(p3WorkKit, ['add', '-A']);
        await runGitAsync(p3WorkKit, ['commit', '-m', 'chore: bump nested sub helper']);
        await runGitAsync(p3WorkKit, ['push', 'origin', 'main']);
        const updModRes = parseJsonStrict((await runToolAsync(p3UpdProj, 'update.mjs', ['apply', '--json'])).stdout);
        assert.equal(updModRes.ok, true);
        assert.ok(updModRes.updatedFiles.includes('.dev-coach/scripts/lib/nested/sub.mjs'));

        const localExtraPath = path.join(p3UpdProj, '.dev-coach/scripts/lib/extra-helper.mjs');
        writeTextFile(localExtraPath, 'export const EXTRA_VER = 999; // user edit\n');
        fs.rmSync(path.join(p3WorkKit, 'kit/tools/lib/extra-helper.mjs'));
        fs.rmSync(path.join(p3WorkKit, 'kit/tools/lib/nested'), { recursive: true, force: true });
        await runGitAsync(p3WorkKit, ['add', '-A']);
        await runGitAsync(p3WorkKit, ['commit', '-m', 'chore: remove extra lib helpers']);
        await runGitAsync(p3WorkKit, ['push', 'origin', 'main']);

        const updPruneRes = parseJsonStrict((await runToolAsync(p3UpdProj, 'update.mjs', ['apply', '--json'])).stdout);
        assert.equal(updPruneRes.ok, true);
        assert.ok(updPruneRes.removed.includes('.dev-coach/scripts/lib/nested/sub.mjs'));
        assert.ok(updPruneRes.preservedCustomFiles.includes('.dev-coach/scripts/lib/extra-helper.mjs'));
        assert.ok(fs.existsSync(localExtraPath));
        assert.equal(fs.existsSync(path.join(p3UpdProj, '.dev-coach/scripts/lib/nested')), false);
        assert.ok(fs.existsSync(path.join(p3UpdProj, '.dev-coach/scripts')));

        // 16c: worktree.mjs create copies lib/*.mjs; continue takeover/clean-check/shell-off cleans lib/*.mjs
        const p3WtCreateRes = parseJsonStrict(
          (await runToolAsync(p3Proj, 'worktree.mjs', ['create', '--slug', 'p3-wt', '--json'])).stdout
        );
        assert.equal(p3WtCreateRes.ok, true);
        for (const libName of ['constants.mjs', 'fs-git.mjs', 'toml.mjs', 'spec.mjs']) {
          assert.ok(
            fs.existsSync(path.join(p3WtCreateRes.worktreeDir, '.dev-coach/scripts/lib', libName)),
            `worktree create 应复制 .dev-coach/scripts/lib/${libName}`
          );
        }
        await runToolAsync(p3Proj, 'worktree.mjs', [
          'remove',
          '--slug',
          'p3-wt',
          '--delete-branch',
          '--force',
          '--json',
        ]);

        const p3ContDir = path.join(tmp, 'cont-proj');
        await createGitRepoAsync(p3ContDir, { 'src/main.js': 'console.log("hi");\n' });
        trackContinueCacheKey(p3ContDir, cacheKeys);
        const contTakeRes = parseJsonStrict(
          (
            await runNodeAsync(
              path.join(KIT_SOURCE_ROOT, 'kit/tools/continue.mjs'),
              ['takeover', '--source', p3ContDir, '--mode', 'stealth', '--agents', 'cursor', '--skip-probe', '--json'],
              { cwd: tmp }
            )
          ).stdout
        );
        assert.equal(contTakeRes.ok, true);
        const contState = JSON.parse(fs.readFileSync(path.join(p3ContDir, '.dev-coach/continue-state.json'), 'utf8'));
        assert.ok(
          contState.createdFiles.includes('.dev-coach/scripts/lib/constants.mjs') &&
            contState.createdFiles.includes('.dev-coach/scripts/lib/fs-git.mjs')
        );
        const cleanBefore = parseJsonStrict(
          (await runToolAsync(p3ContDir, 'continue.mjs', ['clean-check', '--target', p3ContDir, '--json'], { expectFailure: true })).stdout
        );
        assert.equal(cleanBefore.clean, false);

        const shellOffRes = parseJsonStrict(
          (
            await runToolAsync(p3ContDir, 'continue.mjs', [
              'shell-off',
              '--target',
              p3ContDir,
              '--archive-dir',
              path.join(tmp, 'cont-archive'),
              '--json',
            ])
          ).stdout
        );
        assert.equal(shellOffRes.ok, true);
        assert.equal(shellOffRes.clean, true);
        assert.equal(fs.existsSync(path.join(p3ContDir, '.dev-coach/scripts/lib')), false);
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('T1-F6-03: update.mjs syncs updated kit files (coach-manager, /dc-init, tools) from bare remote', async () => {
    await withTempDir('dck-upd-f603-', async (tmp) => {
      const { workCopy, bareUrl } = createCopySourceAndBareRemote(KIT_SOURCE_ROOT, tmp);
      const proj = await createGitRepoAsync(path.join(tmp, 'target'), { 'README.md': '# target\n' });

      await bootstrapRepoAsync(workCopy, proj, {
        agents: ['cursor', 'codex'],
        projectName: 'UpdatableApp',
        source: bareUrl,
        branch: 'main',
      });

      const markerMd = '<!-- e2e-update-marker-v2 -->';
      const markerToml = '# e2e-update-marker-v2';
      writeTextFile(
        path.join(workCopy, 'kit', 'commands', 'dc-init.md'),
        `${readTextFile(path.join(workCopy, 'kit', 'commands', 'dc-init.md'))}\n${markerMd}\n`
      );
      pushCommitToBareRemote(
        workCopy,
        'kit/agents/codex/coach-manager.toml',
        `${readTextFile(path.join(workCopy, 'kit', 'agents', 'codex', 'coach-manager.toml'))}\n${markerToml}\n`,
        'v2 kit files bump'
      );

      const checkRes = await runToolAsync(proj, 'update.mjs', ['--check', '--json']);
      const checkJson = parseJsonStrict(checkRes.stdout, 'update.mjs --check');
      assert.equal(checkJson.hasUpdate, true);

      const applyRes = await runToolAsync(proj, 'update.mjs', ['apply', '--json']);
      const applyJson = parseJsonStrict(applyRes.stdout, 'update.mjs apply');
      assert.equal(applyJson.ok, true);
      assert.equal(applyJson.updated, true);

      const changedList = [
        ...(Array.isArray(applyJson.updatedFiles) ? applyJson.updatedFiles : []),
        ...(Array.isArray(applyJson.added) ? applyJson.added : []),
      ];
      assert.ok(changedList.includes('.cursor/commands/dc-init.md'));
      assert.ok(changedList.includes('.codex/agents/coach-manager.toml'));
      assert.ok(readTextFile(path.join(proj, '.cursor', 'commands', 'dc-init.md')).includes(markerMd));
      assert.ok(readTextFile(path.join(proj, '.codex', 'agents', 'coach-manager.toml')).includes(markerToml));
      assert.ok(fs.existsSync(path.join(proj, '.dev-coach', 'scripts', 'progress.mjs')));
      assert.ok(fs.existsSync(path.join(proj, '.cursor', 'agents', 'coach-manager.md')));
    });
  });

  it('T2-F6-02: update.mjs preserves user specs/ and .dev-coach/config.json across update', async () => {
    await withTempDir('dck-upd-f602-', async (tmp) => {
      const { workCopy, bareUrl } = createCopySourceAndBareRemote(KIT_SOURCE_ROOT, tmp);
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(workCopy, proj, { projectName: 'PreserveTest', source: bareUrl, branch: 'main' });

      await runToolAsync(proj, 'progress.mjs', [
        'init-config',
        '--mode',
        'managed',
        '--category',
        'ui',
        '--project-name',
        'KeepMe',
        '--json',
      ]);
      writeTextFile(path.join(proj, 'specs', 'project.md'), '# KeepMyProject\n自定义项目说明\n');
      writeTextFile(
        path.join(proj, 'specs', 'active', 'my-feat', 'prototype.md'),
        '# Custom Prototype\n项目类型: 非界面类\n状态: 已确认\n'
      );

      pushCommitToBareRemote(
        workCopy,
        'README.md',
        `${readTextFile(path.join(workCopy, 'README.md'))}\n<!-- update2 -->\n`,
        'v2'
      );
      const up = await runToolAsync(proj, 'update.mjs', ['apply', '--json']);
      assert.equal(parseJsonStrict(up.stdout).ok, true);

      assert.ok(readTextFile(path.join(proj, 'specs', 'project.md')).includes('自定义项目说明'));
      assert.ok(readTextFile(path.join(proj, 'specs', 'active', 'my-feat', 'prototype.md')).includes('Custom Prototype'));
      const cfg = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'config.json')));
      assert.equal(cfg.projectName, 'KeepMe');
    });
  });

  it('T2-F6-03: update.mjs handles legacy .codex/config.toml non-destructively and surfaces notice', async () => {
    await withTempDir('dck-upd-t2f603-', async (tmp) => {
      const { workCopy, bareUrl } = createCopySourceAndBareRemote(KIT_SOURCE_ROOT, tmp);
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(workCopy, proj, { agents: ['codex'], source: bareUrl, branch: 'main' });

      const customLegacyToml = [
        '# keep-me',
        'approval_policy = "on-request"',
        'sandbox_mode = "workspace-write"',
        '[features]',
        'multi_agent = true',
        '[agents]',
        'max_concurrent_threads_per_session = 4',
        '',
      ].join('\n');
      writeTextFile(path.join(proj, '.codex', 'config.toml'), customLegacyToml);

      pushCommitToBareRemote(
        workCopy,
        'README.md',
        `${readTextFile(path.join(workCopy, 'README.md'))}\n<!-- update3 -->\n`,
        'v3'
      );
      const raw = await runToolAsync(proj, 'update.mjs', ['apply', '--json'], { raw: true });
      const json = parseJsonStrict(raw.stdout, 'update.mjs apply with legacy codex toml');

      assert.equal(json.updated, true, 'update.mjs should still apply kit file updates');
      const afterToml = readTextFile(path.join(proj, '.codex', 'config.toml'));
      assert.ok(afterToml.includes('# keep-me'), 'update.mjs must never overwrite user .codex/config.toml');
      assert.match(afterToml, /max_concurrent_threads_per_session\s*=\s*4/);

      const serialized = JSON.stringify(json).toLowerCase();
      assert.ok(
        serialized.includes('config.toml') ||
          serialized.includes('max_depth') ||
          serialized.includes('fix-codex') ||
          json.doctorPassed === false,
        'update.mjs should surface legacy .codex/config.toml upgrade notice or doctor warning'
      );
    });
  });

  it('T3-03: Legacy .codex/config.toml + update.mjs + doctor.mjs --fix-codex + doctor.mjs --json chain', async () => {
    await withTempDir('dck-upd-t303-', async (tmp) => {
      const { workCopy, bareUrl } = createCopySourceAndBareRemote(KIT_SOURCE_ROOT, tmp);
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(workCopy, proj, { agents: ['codex'], source: bareUrl, branch: 'main' });

      writeTextFile(
        path.join(proj, '.codex', 'config.toml'),
        'model = "gpt-5.4"\napproval_policy = "on-request"\nsandbox_mode = "workspace-write"\n[features]\nmulti_agent = true\n[agents]\nmax_concurrent_threads_per_session = 4\n'
      );

      pushCommitToBareRemote(
        workCopy,
        'README.md',
        `${readTextFile(path.join(workCopy, 'README.md'))}\n<!-- v2 -->\n`,
        'v2'
      );
      await runToolAsync(proj, 'update.mjs', ['apply', '--json'], { raw: true });
      await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const finalDoc = parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout);
      assert.equal(finalDoc.ok, true);
      const toml = readTextFile(path.join(proj, '.codex', 'config.toml'));
      assert.ok(toml.includes('model = "gpt-5.4"'));
      assert.match(toml, /max_depth\s*=\s*2\b/);
    });
  });
});
