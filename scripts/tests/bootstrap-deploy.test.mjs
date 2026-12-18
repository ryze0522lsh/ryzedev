import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  KIT_SOURCE_ROOT,
  REPO_ROOT,
  bootstrapRepoAsync,
  createGitRepoAsync,
  normLf,
  parseJsonStrict,
  readTextFile,
  runGitAsync,
  runNodeAsync,
  runToolAsync,
  verifyCommonFiles,
  withTempDir,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';
import { REQUIRED_TOOL_LIB_FILES } from '../../kit/tools/lib/constants.mjs';

describe('Bootstrap & Deploy Suite', { concurrency: 3 }, () => {
  it('Step 0: Self-deploy guard (including cloned kit repo) and CLI argument validation', async () => {
    await withTempDir('dck-step0-', async (tmpRoot) => {
      const selfRes = await runNodeAsync(
        path.join(REPO_ROOT, 'scripts/bootstrap.mjs'),
        ['--target', REPO_ROOT],
        { cwd: REPO_ROOT, expectFailure: true }
      );
      assert.notEqual(selfRes.status, 0);

      const kitTarget = path.join(tmpRoot, 'kit-target');
      const kitRunner = path.join(tmpRoot, 'kit-runner');
      await runGitAsync(['clone', '--depth', '1', KIT_SOURCE_ROOT, kitTarget], tmpRoot);
      await runGitAsync(['clone', '--depth', '1', KIT_SOURCE_ROOT, kitRunner], tmpRoot);

      await runNodeAsync(
        path.join(kitRunner, 'scripts/bootstrap.mjs'),
        ['--target', kitTarget],
        { cwd: tmpRoot, expectFailure: true }
      );
      assert.equal(
        (await runGitAsync(['status', '--porcelain'], kitTarget)).stdout.trim(),
        '',
        '克隆套件目录被自部署拦截后必须保持干净'
      );
      assert.ok(!fs.existsSync(path.join(kitTarget, '.dev-coach')), '禁止在源套件克隆目录生成 .dev-coach');
      assert.ok(!fs.existsSync(path.join(kitTarget, 'AGENTS.md')), '禁止在源套件克隆目录生成 AGENTS.md');

      await runNodeAsync(
        path.join(kitRunner, 'scripts/bootstrap.mjs'),
        ['--target', path.join(kitRunner, 'kit')],
        { cwd: tmpRoot, expectFailure: true }
      );

      await runNodeAsync(
        path.join(REPO_ROOT, 'scripts/bootstrap.mjs'),
        ['--unknown-flag'],
        { cwd: tmpRoot, expectFailure: true }
      );
      await runNodeAsync(
        path.join(REPO_ROOT, 'scripts/bootstrap.mjs'),
        ['--target'],
        { cwd: tmpRoot, expectFailure: true }
      );
      await runNodeAsync(
        path.join(REPO_ROOT, 'scripts/bootstrap.mjs'),
        ['--agents', 'unknown'],
        { cwd: tmpRoot, expectFailure: true }
      );
      const modQaErr = await runNodeAsync(
        path.join(REPO_ROOT, 'scripts/bootstrap.mjs'),
        ['--modules', 'qa'],
        { cwd: tmpRoot, expectFailure: true }
      );
      assert.ok(modQaErr.combined.includes('未知参数'), `预期拒绝 --modules qa，实际:\n${modQaErr.combined}`);
      await runNodeAsync(
        path.join(REPO_ROOT, 'scripts/bootstrap.mjs'),
        ['--modules', 'dev'],
        { cwd: tmpRoot, expectFailure: true }
      );
    });
  });

  it('Step 1: Brand-new project BOOTSTRAP.md clone deploy, idempotency, README.md nav, /dc-init config & doctor checks', async () => {
    await withTempDir('dck-step1-', async (tmpRoot) => {
      const newProj = path.join(tmpRoot, 'new-project');
      fs.mkdirSync(newProj, { recursive: true });
      await runGitAsync(['clone', '--depth', '1', KIT_SOURCE_ROOT, '.dev-coach-tmp'], newProj);
      await runNodeAsync('.dev-coach-tmp/scripts/bootstrap.mjs', ['--target', '.'], { cwd: newProj });
      // 二次幂等部署仍应判定为 new 项目
      await runNodeAsync('.dev-coach-tmp/scripts/bootstrap.mjs', ['--target', '.'], { cwd: newProj });
      fs.rmSync(path.join(newProj, '.dev-coach-tmp'), { recursive: true, force: true });
      assert.ok(!fs.existsSync(path.join(newProj, '.dev-coach-tmp')), '.dev-coach-tmp 清理失败');

      verifyCommonFiles(newProj, ['cursor', 'codex']);
      const newAgentsContent = readTextFile(path.join(newProj, 'AGENTS.md'));
      assert.ok(newAgentsContent.includes('<!-- project-rules:start -->'), '新项目 AGENTS.md 应生成 <!-- project-rules:start --> 区块');
      assert.ok(newAgentsContent.includes('<!-- project-rules:end -->'), '新项目 AGENTS.md 应生成 <!-- project-rules:end --> 区块');
      assert.ok(newAgentsContent.includes('# new-project 项目自身规则'), '新项目 AGENTS.md 应包含项目名项目自身规则标题');

      const codexCfg = readTextFile(path.join(newProj, '.codex/config.toml'));
      assert.ok(codexCfg.includes('multi_agent_v2 = true'), '全新部署的 .codex/config.toml 应启用 multi_agent_v2 = true');
      assert.ok(
        codexCfg.includes('config_file = "agents/coach-manager.toml"'),
        '全新部署的 .codex/config.toml 应使用相对 .codex/ 的 config_file 路径'
      );
      assert.ok(codexCfg.includes('max_depth = 2'), '全新部署的 .codex/config.toml 应配置 max_depth = 2');
      assert.ok(
        codexCfg.includes('max_concurrent_threads_per_session = 6'),
        '全新部署的 .codex/config.toml 应配置 max_concurrent_threads_per_session = 6'
      );
      assert.ok(codexCfg.includes('[agents.coach-manager]'), '全新部署的 .codex/config.toml 应包含 coach-manager');
      assert.ok(codexCfg.includes('[agents.coach-explorer]'), '全新部署的 .codex/config.toml 应包含 coach-explorer');

      const newState = parseJsonStrict(readTextFile(path.join(newProj, '.dev-coach/state.json')), 'new state.json');
      assert.equal(newState.projectType, 'new');
      assert.deepEqual(newState.adapters, ['cursor', 'codex']);
      assert.deepEqual(newState.modules, ['dev', 'qa']);

      const newReadmePath = path.join(newProj, 'README.md');
      assert.ok(fs.existsSync(newReadmePath), '全新 managed 项目应从 readme-nav.md 生成根目录 README.md');
      const newReadmeRaw = readTextFile(newReadmePath);
      assert.ok(newReadmeRaw.includes('# new-project'), '新项目 README.md 应替换 {{PROJECT_NAME}} 为项目名');
      assert.ok(newReadmeRaw.includes('specs/project.md'), '新项目 README.md 应包含 specs/project.md 导航');
      assert.ok(newReadmeRaw.includes('.dev-coach/legacy-archive/'), '新项目 README.md 应包含 .dev-coach/legacy-archive/ 说明');
      assert.ok(newReadmeRaw.includes('legacy-archive.mjs restore'), '新项目 README.md 应包含 legacy-archive.mjs restore 指引');
      assert.ok(newReadmeRaw.trimEnd().split(/\r?\n/).length <= 35, '新项目 README.md 应保持极简 (<= 35 行)');
      assert.equal(newState.createdReadmeMd, true, '新项目 state.json 应记录 createdReadmeMd: true');
      assert.match(newState.readmeNavSha256 || '', /^[a-f0-9]{64}$/, '新项目 state.json 应记录 64 位十六进制 readmeNavSha256');
      assert.equal(
        newState.readmeNavSha256,
        crypto.createHash('sha256').update(fs.readFileSync(newReadmePath)).digest('hex'),
        'state.readmeNavSha256 应与生成的 README.md SHA-256 一致'
      );

      const docBeforeFirst = parseJsonStrict(
        (await runToolAsync(newProj, 'doctor.mjs', ['--json'])).stdout,
        'doctor before init'
      );
      assert.equal(docBeforeFirst.ok, true);
      assert.equal(docBeforeFirst.codexNesting.nestingReady, true);
      assert.equal(docBeforeFirst.config.exists, false);
      assert.ok(docBeforeFirst.warnings >= 1, '未执行 /dc-init 初始化前 doctor 应给出 config 提示告警');

      const initCfgRes = parseJsonStrict(
        (
          await runToolAsync(newProj, 'progress.mjs', [
            'init-config',
            '--mode', 'managed',
            '--category', 'ui',
            '--manager', 'true',
            '--sync', 'wave',
            '--project-name', 'DemoApp',
            '--project-type', 'new',
            '--json',
          ])
        ).stdout,
        'init-config'
      );
      assert.equal(initCfgRes.ok, true);
      assert.equal(initCfgRes.initialized, true);
      assert.equal(initCfgRes.projectCategory, 'ui');
      assert.equal(initCfgRes.codexNesting.maxDepth, 2);

      const getCfgRes = parseJsonStrict(
        (await runToolAsync(newProj, 'progress.mjs', ['get-config', '--json'])).stdout,
        'get-config'
      );
      assert.equal(getCfgRes.ok, true);
      assert.equal(getCfgRes.exists, true);
      assert.equal(getCfgRes.projectName, 'DemoApp');

      const docAfterFirst = parseJsonStrict(
        (await runToolAsync(newProj, 'doctor.mjs', ['--json'])).stdout,
        'doctor after init'
      );
      assert.equal(docAfterFirst.ok, true);
      assert.equal(docAfterFirst.config.exists, true);
      assert.equal(docAfterFirst.config.initialized, true);
      assert.equal(docAfterFirst.warnings, 0);
      const devToolsCheck = (docAfterFirst.checks || []).find((c) => c.label === '开发工具脚本 (.dev-coach/scripts/)');
      assert.ok(
        devToolsCheck &&
          devToolsCheck.ok &&
          devToolsCheck.detail.includes('11 个零依赖开发工具') &&
          devToolsCheck.detail.includes(`${REQUIRED_TOOL_LIB_FILES.length} 个共享库模块全部就绪`),
        `doctor.mjs 应校验 11 个开发工具与 ${REQUIRED_TOOL_LIB_FILES.length} 个共享库模块就绪，实际: ${JSON.stringify(devToolsCheck)}`
      );
      const qaToolsCheck = (docAfterFirst.checks || []).find((c) => c.label === '交付测试工具脚本 (.dev-coach/scripts/)');
      assert.ok(
        qaToolsCheck && qaToolsCheck.ok && qaToolsCheck.detail.includes('qa-check.mjs'),
        `doctor.mjs 应校验 qa-check.mjs 就绪，实际: ${JSON.stringify(qaToolsCheck)}`
      );

      // doctor --target：从项目外目录指定 --target 校验应通过，非法目标目录应失败
      const docByTarget = parseJsonStrict(
        (
          await runNodeAsync(
            path.join(newProj, '.dev-coach/scripts/doctor.mjs'),
            ['--target', newProj, '--json'],
            { cwd: tmpRoot }
          )
        ).stdout,
        'doctor --target'
      );
      assert.equal(docByTarget.ok, true);
      assert.equal(docByTarget.warnings, 0);

      await runNodeAsync(
        path.join(newProj, '.dev-coach/scripts/doctor.mjs'),
        ['--target', path.join(tmpRoot, 'missing-dir'), '--json'],
        { cwd: tmpRoot, expectFailure: true }
      );
      await runNodeAsync(
        path.join(newProj, '.dev-coach/scripts/doctor.mjs'),
        ['--target'],
        { cwd: tmpRoot, expectFailure: true }
      );

      // doctor 负向校验：缺失 dc-init 命令、coach-manager 或 legacy-archive.mjs 必须报错，恢复后通过
      const savedFirstCmd = fs.readFileSync(path.join(newProj, '.cursor/commands/dc-init.md'));
      fs.rmSync(path.join(newProj, '.cursor/commands/dc-init.md'));
      await runToolAsync(newProj, 'doctor.mjs', [], { expectFailure: true });
      fs.writeFileSync(path.join(newProj, '.cursor/commands/dc-init.md'), savedFirstCmd);

      const savedManagerMd = fs.readFileSync(path.join(newProj, '.cursor/agents/coach-manager.md'));
      fs.rmSync(path.join(newProj, '.cursor/agents/coach-manager.md'));
      await runToolAsync(newProj, 'doctor.mjs', [], { expectFailure: true });
      fs.writeFileSync(path.join(newProj, '.cursor/agents/coach-manager.md'), savedManagerMd);

      const savedLegacyArchiveTool = fs.readFileSync(path.join(newProj, '.dev-coach/scripts/legacy-archive.mjs'));
      fs.rmSync(path.join(newProj, '.dev-coach/scripts/legacy-archive.mjs'));
      await runToolAsync(newProj, 'doctor.mjs', [], { expectFailure: true });
      fs.writeFileSync(path.join(newProj, '.dev-coach/scripts/legacy-archive.mjs'), savedLegacyArchiveTool);

      await runToolAsync(newProj, 'doctor.mjs');
      await runToolAsync(newProj, 'spec-check.mjs');
      await runToolAsync(newProj, 'spec-check.mjs', ['--require-approved'], { expectFailure: true });
    });
  });

  it('Step 1b: User-edited README.md is preserved & marked existing; lowercase readme.md stays intact', async () => {
    await withTempDir('dck-step1b-', async (tmpRoot) => {
      const readmeEditedProj = path.join(tmpRoot, 'new-readme-edited');
      fs.mkdirSync(readmeEditedProj, { recursive: true });
      await bootstrapRepoAsync(readmeEditedProj, ['cursor', 'codex']);
      const editedReadmePath = path.join(readmeEditedProj, 'README.md');
      assert.ok(fs.existsSync(editedReadmePath));
      fs.appendFileSync(editedReadmePath, '\nCustom user section\n', 'utf8');
      await bootstrapRepoAsync(readmeEditedProj, ['cursor', 'codex']);
      assert.ok(
        readTextFile(editedReadmePath).includes('Custom user section'),
        '用户编辑后的 README.md 不得被二次 bootstrap 覆盖'
      );
      assert.equal(
        parseJsonStrict(readTextFile(path.join(readmeEditedProj, '.dev-coach/state.json'))).projectType,
        'existing',
        '用户编辑 README.md 后二次 bootstrap 应判定为 existing'
      );

      const readmeLowerProj = path.join(tmpRoot, 'new-readme-lower');
      writeTextFile(path.join(readmeLowerProj, 'readme.md'), '# Lower\n');
      await bootstrapRepoAsync(readmeLowerProj, ['cursor', 'codex']);
      assert.deepEqual(
        fs.readdirSync(readmeLowerProj).filter((n) => n.toLowerCase() === 'readme.md'),
        ['readme.md'],
        '已有小写 readme.md 时不得再生成重复 README.md'
      );
      assert.equal(
        normLf(readTextFile(path.join(readmeLowerProj, 'readme.md'))),
        '# Lower\n',
        '已有小写 readme.md 内容必须保持原样'
      );
    });
  });

  it('Step 5: Existing project idempotent deploy, --fix-codex upgrade & .gitignore ignored .dev-coach/ checkpoint stability', async () => {
    await withTempDir('dck-step5-', async (tmpRoot) => {
      const existingProj = path.join(tmpRoot, 'existing-project');
      writeTextFile(path.join(existingProj, 'src/index.js'), 'console.log("ok");\n');
      writeTextFile(path.join(existingProj, '.gitignore'), '.dev-coach/\nnode_modules/\n');
      writeTextFile(path.join(existingProj, 'AGENTS.md'), '# Existing Rules\nKeep me intact.\n');
      writeTextFile(path.join(existingProj, '.codex/config.toml'), 'model = "o3"\n');

      await runGitAsync(['clone', '--depth', '1', KIT_SOURCE_ROOT, '.dev-coach-tmp'], existingProj);
      await runNodeAsync('.dev-coach-tmp/scripts/bootstrap.mjs', ['--target', '.'], { cwd: existingProj });
      await runNodeAsync('.dev-coach-tmp/scripts/bootstrap.mjs', ['--target', '.'], { cwd: existingProj });
      fs.rmSync(path.join(existingProj, '.dev-coach-tmp'), { recursive: true, force: true });

      const existingState = parseJsonStrict(readTextFile(path.join(existingProj, '.dev-coach/state.json')));
      assert.equal(existingState.projectType, 'existing');
      assert.ok(!fs.existsSync(path.join(existingProj, 'README.md')), '存量项目 bootstrap 不应自动新建根目录 README.md');
      const existingAgents = readTextFile(path.join(existingProj, 'AGENTS.md'));
      assert.ok(existingAgents.includes('# Existing Rules') && existingAgents.includes('Keep me intact.'));
      assert.ok(
        !existingAgents.includes('<!-- project-rules:end -->') && !existingAgents.includes('# existing-project 项目自身规则'),
        '已有 AGENTS.md 不得被 bootstrap.mjs 覆盖写入 project-rules 模板'
      );
      assert.equal(existingAgents.split('<!-- dev-coach:start -->').length - 1, 1, 'AGENTS.md dev-coach 注入必须幂等');
      assert.equal(existingAgents.split('<!-- qa-coach:start -->').length - 1, 1, 'AGENTS.md qa-coach 注入必须幂等');
      assert.equal(normLf(readTextFile(path.join(existingProj, '.codex/config.toml'))), 'model = "o3"\n');

      const legacyDoc = parseJsonStrict((await runToolAsync(existingProj, 'doctor.mjs', ['--json'])).stdout);
      assert.equal(legacyDoc.ok, true);
      assert.equal(legacyDoc.codexNesting.nestingReady, false);
      assert.equal(legacyDoc.codexNesting.fallbackMode, 'flat-fallback');

      const fixCodexRes = parseJsonStrict(
        (await runToolAsync(existingProj, 'doctor.mjs', ['--fix-codex', '--json'])).stdout
      );
      assert.equal(fixCodexRes.ok, true);
      assert.equal(fixCodexRes.fixCodex.changed, true);
      assert.equal(fixCodexRes.codexNesting.nestingReady, true);
      assert.equal(fixCodexRes.codexNesting.fallbackMode, 'manager-nested');
      const upgradedToml = readTextFile(path.join(existingProj, '.codex/config.toml'));
      assert.ok(upgradedToml.includes('model = "o3"'), '--fix-codex 必须保留原有自定义配置');
      assert.ok(upgradedToml.includes('max_depth = 2') && upgradedToml.includes('[agents.coach-manager]'));

      await runToolAsync(existingProj, 'checkpoint.mjs', ['save', 'Ignored dev-coach save 1']);
      writeTextFile(path.join(existingProj, 'src/index.js'), 'console.log("v2");\n');
      await runToolAsync(existingProj, 'checkpoint.mjs', ['save', 'Ignored dev-coach save 2']);
      await runToolAsync(existingProj, 'checkpoint.mjs', ['restore', 'devcoach-cp-001']);
      assert.equal(normLf(readTextFile(path.join(existingProj, 'src/index.js'))), 'console.log("ok");\n');

      const ignoredList = parseJsonStrict((await runToolAsync(existingProj, 'checkpoint.mjs', ['list', '--json'])).stdout);
      for (const cp of ignoredList) {
        const tagCommit = (await runGitAsync(existingProj, ['rev-parse', cp.tag])).stdout.trim();
        assert.equal(cp.commit, tagCommit);
      }
    });
  });

  it('Step 6: Single-adapter deployment (--agents cursor / --agents codex) & doctor checks', async () => {
    await withTempDir('dck-step6-', async (tmpRoot) => {
      const cursorOnly = path.join(tmpRoot, 'cursor-only');
      fs.mkdirSync(cursorOnly, { recursive: true });
      await bootstrapRepoAsync(cursorOnly, ['cursor']);
      verifyCommonFiles(cursorOnly, ['cursor']);
      await runToolAsync(cursorOnly, 'doctor.mjs');

      const codexOnly = path.join(tmpRoot, 'codex-only');
      fs.mkdirSync(codexOnly, { recursive: true });
      await bootstrapRepoAsync(codexOnly, ['codex']);
      verifyCommonFiles(codexOnly, ['codex']);
      await runToolAsync(codexOnly, 'doctor.mjs');
    });
  });

  it('T1-F6-01: bootstrap.mjs deploys full dual-platform kit cleanly into a git project', async () => {
    await withTempDir('dck-t1f601-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# empty\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex'], { projectName: 'DualDeploy' });

      const requiredRelPaths = [
        'AGENTS.md',
        '.dev-coach/state.json',
        '.dev-coach/manifest.json',
        '.dev-coach/AGENTS.dev-coach.md',
        '.dev-coach/scripts/progress.mjs',
        '.dev-coach/scripts/doctor.mjs',
        '.dev-coach/scripts/spec-check.mjs',
        '.dev-coach/scripts/board.mjs',
        '.dev-coach/scripts/checkpoint.mjs',
        '.dev-coach/scripts/update.mjs',
        '.dev-coach/scripts/continue.mjs',
        '.dev-coach/scripts/qa-check.mjs',
        '.cursor/rules/dev-coach.mdc',
        '.cursor/rules/qa-coach.mdc',
        '.cursor/commands/dc-init.md',
        '.cursor/skills/dc-init/SKILL.md',
        '.cursor/agents/coach-manager.md',
        '.codex/config.toml',
        '.codex/skills/dc-init/SKILL.md',
        '.codex/agents/coach-manager.toml',
        'specs/project.md',
        'qa/reports/README.md',
      ];
      for (const rel of requiredRelPaths) {
        assert.ok(fs.existsSync(path.join(proj, rel)), `Missing deployed file: ${rel}`);
      }
    });
  });

  it('T1-F6-02: bootstrap.mjs --agents cursor and --agents codex isolate platform artifacts', async () => {
    await withTempDir('dck-t1f602-', async (tmp) => {
      const cursorProj = await createGitRepoAsync(path.join(tmp, 'cursor-only'), { 'README.md': '# c\n' });
      await bootstrapRepoAsync(cursorProj, ['cursor'], { projectName: 'CursorOnly' });
      assert.ok(fs.existsSync(path.join(cursorProj, '.cursor', 'agents', 'coach-manager.md')));
      assert.ok(fs.existsSync(path.join(cursorProj, '.cursor', 'commands', 'dc-init.md')));
      assert.equal(fs.existsSync(path.join(cursorProj, '.codex')), false, 'Cursor-only deploy must not create .codex');
      const cState = parseJsonStrict(readTextFile(path.join(cursorProj, '.dev-coach', 'state.json')));
      assert.deepEqual(cState.adapters, ['cursor']);

      const codexProj = await createGitRepoAsync(path.join(tmp, 'codex-only'), { 'README.md': '# x\n' });
      await bootstrapRepoAsync(codexProj, ['codex'], { projectName: 'CodexOnly' });
      assert.ok(fs.existsSync(path.join(codexProj, '.codex', 'agents', 'coach-manager.toml')));
      assert.ok(fs.existsSync(path.join(codexProj, '.codex', 'config.toml')));
      assert.ok(fs.existsSync(path.join(codexProj, '.codex', 'skills', 'dc-init', 'SKILL.md')));
      assert.equal(fs.existsSync(path.join(codexProj, '.cursor')), false, 'Codex-only deploy must not create .cursor');
      const xState = parseJsonStrict(readTextFile(path.join(codexProj, '.dev-coach', 'state.json')));
      assert.deepEqual(xState.adapters, ['codex']);
    });
  });
});
