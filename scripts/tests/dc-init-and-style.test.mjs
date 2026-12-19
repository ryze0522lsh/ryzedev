import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  KIT_SOURCE_ROOT,
  assertDoctorFlaggedIssue,
  bootstrapRepoAsync,
  countSourceSkills,
  createCopySourceAndBareRemote,
  createGitRepoAsync,
  normLf,
  parseFrontmatter,
  parseJsonStrict,
  parseTomlViaPython,
  readTextFile,
  runToolAsync,
  runToolRaw,
  withTempDir,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';
import { stripAdapterCheatSheet } from '../../kit/tools/lib/host-render.mjs';

describe('dc-init, Command Style & Codex TOML Suite', { concurrency: 3 }, () => {
  it('Step 9 (9a-9d): Default both style, en switch, offline pinyin switch preserving custom commands, and back to both', async () => {
    await withTempDir('dck-step9abcd-', async (styleRoot) => {
      const styleProj = path.join(styleRoot, 'proj-dual');
      fs.mkdirSync(styleProj, { recursive: true });
      await bootstrapRepoAsync(styleProj, ['cursor', 'codex']);

      // 9a. 默认部署为 both
      const docBoth = parseJsonStrict((await runToolAsync(styleProj, 'doctor.mjs', ['--json'])).stdout);
      assert.equal(docBoth.ok, true);
      assert.equal(docBoth.commandStyle, 'both');
      assert.equal(fs.readdirSync(path.join(styleProj, '.cursor/commands')).length, 11);
      assert.equal(fs.readdirSync(path.join(styleProj, '.cursor/skills')).length, countSourceSkills(KIT_SOURCE_ROOT) + 5);
      assert.ok(
        fs.existsSync(path.join(styleProj, '.cursor/skills/dc-init/references/preview-and-reshape-templates.md')),
        'both 模式应部署 Cursor references/*.md'
      );
      assert.ok(
        fs.existsSync(path.join(styleProj, '.codex/skills/dc-init/references/preview-and-reshape-templates.md')),
        'both 模式应部署 Codex references/*.md'
      );
      assert.ok(
        fs.existsSync(path.join(styleProj, '.codex/skills/dc-init/agents/openai.yaml')),
        'Codex 手动技能 dc-init 应部署 agents/openai.yaml'
      );
      assert.ok(
        !fs.existsSync(path.join(styleProj, '.cursor/skills/dc-init/agents')),
        'Cursor 技能目录不应部署 agents/openai.yaml'
      );
      for (const implicitSkill of ['00-auto-router', '02-spec-propose', '03-spec-apply']) {
        assert.ok(
          !fs.existsSync(path.join(styleProj, `.codex/skills/${implicitSkill}/agents`)),
          `隐式自动路由技能 ${implicitSkill} 不得部署 agents/openai.yaml`
        );
      }
      const syncEnYaml = readTextFile(path.join(styleProj, '.codex/skills/dc-sync/agents/openai.yaml'));
      assert.ok(syncEnYaml.includes('$dc-sync') && syncEnYaml.includes('allow_implicit_invocation: false'));

      // 9b. 选定 en（英文短词版）
      const setEnRes = parseJsonStrict(
        (
          await runToolAsync(styleProj, 'progress.mjs', [
            'init-config',
            '--mode', 'managed',
            '--category', 'ui',
            '--command-style', 'en',
            '--project-name', 'StyleApp',
            '--project-type', 'new',
            '--json',
          ])
        ).stdout
      );
      assert.equal(setEnRes.ok, true);
      assert.equal(setEnRes.commandStyle, 'en');
      assert.deepEqual(setEnRes.activeCommands.all, ['dc-init', 'dc-analyze', 'dc-takeover', 'dc-sync', 'dc-update', 'dc-qa']);
      for (const kept of ['dc-init', 'dc-analyze', 'dc-takeover', 'dc-sync', 'dc-update', 'dc-qa']) {
        assert.ok(fs.existsSync(path.join(styleProj, `.cursor/commands/${kept}.md`)), `en 模式缺少命令 ${kept}`);
        assert.ok(fs.existsSync(path.join(styleProj, `.cursor/skills/${kept}/SKILL.md`)), `en 模式缺少 Cursor 技能 ${kept}`);
        assert.ok(fs.existsSync(path.join(styleProj, `.codex/skills/${kept}/SKILL.md`)), `en 模式缺少 Codex 技能 ${kept}`);
        const codexYamlPath = path.join(styleProj, `.codex/skills/${kept}/agents/openai.yaml`);
        assert.ok(fs.existsSync(codexYamlPath), `en 模式缺少 Codex openai.yaml ${kept}`);
        assert.ok(readTextFile(codexYamlPath).includes(`$${kept}`), `en 模式 openai.yaml 缺少 $${kept}`);
      }
      assert.ok(fs.existsSync(path.join(styleProj, '.cursor/skills/dc-takeover/references/takeover-and-lifecycle.md')));
      assert.ok(fs.existsSync(path.join(styleProj, '.codex/skills/dc-takeover/references/takeover-and-lifecycle.md')));
      assert.ok(fs.existsSync(path.join(styleProj, '.cursor/skills/dc-qa/references/report-and-probe-templates.md')));
      assert.ok(fs.existsSync(path.join(styleProj, '.codex/skills/dc-qa/references/report-and-probe-templates.md')));
      for (const gone of ['dc-jiexufenxi', 'dc-jiexukaifa', 'dc-tongbu', 'dc-gengxin', 'dc-ceshijiaofu']) {
        assert.ok(!fs.existsSync(path.join(styleProj, `.cursor/commands/${gone}.md`)), `en 模式应清理 ${gone}.md`);
        assert.ok(!fs.existsSync(path.join(styleProj, `.cursor/skills/${gone}`)), `en 模式应清理 Cursor 技能 ${gone}`);
        assert.ok(!fs.existsSync(path.join(styleProj, `.codex/skills/${gone}`)), `en 模式应清理 Codex 技能 ${gone}`);
      }
      const docEn = parseJsonStrict((await runToolAsync(styleProj, 'doctor.mjs', ['--json'])).stdout);
      assert.equal(docEn.ok, true);
      assert.equal(docEn.warnings, 0);
      assert.equal(docEn.commandStyle, 'en');

      // 9c. 离线切换为 pinyin（校验自定义修改文件不被误删）
      writeTextFile(path.join(styleProj, '.cursor/commands/dc-analyze.md'), '# 用户自定义保留文件\n');
      const setPinyinRes = parseJsonStrict(
        (await runToolAsync(styleProj, 'command-style.mjs', ['--set', 'pinyin', '--json'])).stdout
      );
      assert.equal(setPinyinRes.ok, true);
      assert.equal(setPinyinRes.commandStyle, 'pinyin');
      assert.ok(setPinyinRes.preservedCustomFiles.includes('.cursor/commands/dc-analyze.md'), '用户自定义命令文件必须保留');
      assert.ok(fs.existsSync(path.join(styleProj, '.cursor/commands/dc-analyze.md')));
      for (const kept of ['dc-init', 'dc-jiexufenxi', 'dc-jiexukaifa', 'dc-tongbu', 'dc-gengxin', 'dc-ceshijiaofu']) {
        assert.ok(fs.existsSync(path.join(styleProj, `.cursor/commands/${kept}.md`)));
        const skillRaw = readTextFile(path.join(styleProj, `.cursor/skills/${kept}/SKILL.md`));
        assert.match(skillRaw, new RegExp(`^name:\\s*${kept}\\s*$`, 'm'));
        assert.ok(fs.existsSync(path.join(styleProj, `.codex/skills/${kept}/SKILL.md`)));
        const codexYamlPath = path.join(styleProj, `.codex/skills/${kept}/agents/openai.yaml`);
        assert.ok(fs.existsSync(codexYamlPath), `pinyin 模式缺少 Codex openai.yaml ${kept}`);
        assert.ok(readTextFile(codexYamlPath).includes(`$${kept}`), `pinyin 模式 openai.yaml 缺少 $${kept}`);
      }
      assert.ok(fs.existsSync(path.join(styleProj, '.cursor/skills/dc-jiexukaifa/references/takeover-and-lifecycle.md')));
      assert.ok(fs.existsSync(path.join(styleProj, '.codex/skills/dc-jiexukaifa/references/takeover-and-lifecycle.md')));
      for (const gone of ['dc-takeover', 'dc-sync', 'dc-update', 'dc-qa']) {
        assert.ok(!fs.existsSync(path.join(styleProj, `.cursor/commands/${gone}.md`)));
        assert.ok(!fs.existsSync(path.join(styleProj, `.cursor/skills/${gone}`)));
        assert.ok(!fs.existsSync(path.join(styleProj, `.codex/skills/${gone}`)));
      }
      const docPinyin = parseJsonStrict((await runToolAsync(styleProj, 'doctor.mjs', ['--json'])).stdout);
      assert.equal(docPinyin.ok, true);
      assert.equal(docPinyin.warnings, 0);
      assert.equal(docPinyin.commandStyle, 'pinyin');

      // 9d. 离线切换回 both
      const setBothRes = parseJsonStrict(
        (await runToolAsync(styleProj, 'command-style.mjs', ['--set', 'both', '--json'])).stdout
      );
      assert.equal(setBothRes.ok, true);
      assert.equal(fs.readdirSync(path.join(styleProj, '.cursor/commands')).length, 11);
      assert.equal(fs.readdirSync(path.join(styleProj, '.cursor/skills')).length, countSourceSkills(KIT_SOURCE_ROOT) + 5);
      assert.ok(
        fs.existsSync(path.join(styleProj, '.cursor/skills/dc-init/references/preview-and-reshape-templates.md')),
        'both 模式应部署 Cursor references/*.md'
      );
      assert.ok(
        fs.existsSync(path.join(styleProj, '.codex/skills/dc-init/references/preview-and-reshape-templates.md')),
        'both 模式应部署 Codex references/*.md'
      );
      assert.ok(
        fs.existsSync(path.join(styleProj, '.codex/skills/dc-init/agents/openai.yaml')),
        'Codex 手动技能 dc-init 应部署 agents/openai.yaml'
      );
      assert.ok(
        !fs.existsSync(path.join(styleProj, '.cursor/skills/dc-init/agents')),
        'Cursor 技能目录不应部署 agents/openai.yaml'
      );
      for (const implicitSkill of ['00-auto-router', '02-spec-propose', '03-spec-apply']) {
        assert.ok(
          !fs.existsSync(path.join(styleProj, `.codex/skills/${implicitSkill}/agents`)),
          `隐式自动路由技能 ${implicitSkill} 不得部署 agents/openai.yaml`
        );
      }
      const syncBackBothYaml = readTextFile(path.join(styleProj, '.codex/skills/dc-sync/agents/openai.yaml'));
      assert.ok(syncBackBothYaml.includes('$dc-sync') && syncBackBothYaml.includes('allow_implicit_invocation: false'));
      const tongbuBackBothYaml = readTextFile(path.join(styleProj, '.codex/skills/dc-tongbu/agents/openai.yaml'));
      assert.ok(tongbuBackBothYaml.includes('$dc-tongbu') && tongbuBackBothYaml.includes('allow_implicit_invocation: false'));
      const docBackBoth = parseJsonStrict((await runToolAsync(styleProj, 'doctor.mjs', ['--json'])).stdout);
      assert.equal(docBackBoth.ok, true);
      assert.equal(docBackBoth.commandStyle, 'both');
    });
  });

  it('Step 9 (9e-9h): Single-adapter isolation, legacy unprefixed cleanup, --agents pruning, and active-variant custom preserve', async () => {
    await withTempDir('dck-step9efgh-', async (styleRoot) => {
      // 9e. 单端隔离
      const styleCursorOnly = path.join(styleRoot, 'proj-cursor-only');
      const styleCodexOnly = path.join(styleRoot, 'proj-codex-only');
      fs.mkdirSync(styleCursorOnly, { recursive: true });
      fs.mkdirSync(styleCodexOnly, { recursive: true });

      await bootstrapRepoAsync(styleCursorOnly, ['cursor'], { commandStyle: 'en' });
      assert.ok(!fs.existsSync(path.join(styleCursorOnly, '.codex')));
      assert.ok(fs.existsSync(path.join(styleCursorOnly, '.cursor/commands/dc-qa.md')));
      await runToolAsync(styleCursorOnly, 'command-style.mjs', ['--set', 'pinyin', '--json']);
      assert.ok(!fs.existsSync(path.join(styleCursorOnly, '.codex')), 'cursor 单端切换风格不得创建 .codex');
      assert.ok(fs.existsSync(path.join(styleCursorOnly, '.cursor/commands/dc-ceshijiaofu.md')));
      await runToolAsync(styleCursorOnly, 'doctor.mjs');

      await bootstrapRepoAsync(styleCodexOnly, ['codex'], { commandStyle: 'pinyin' });
      assert.ok(!fs.existsSync(path.join(styleCodexOnly, '.cursor')));
      await runToolAsync(styleCodexOnly, 'command-style.mjs', ['--set', 'en', '--json']);
      assert.ok(!fs.existsSync(path.join(styleCodexOnly, '.cursor')), 'codex 单端切换风格不得创建 .cursor');
      assert.ok(fs.existsSync(path.join(styleCodexOnly, '.codex/skills/dc-qa/SKILL.md')));
      assert.ok(!fs.existsSync(path.join(styleCodexOnly, '.codex/skills/dc-ceshijiaofu')));
      await runToolAsync(styleCodexOnly, 'doctor.mjs');

      // 9f. 老项目遗留无前缀命令升级清理
      const { bareUrl } = createCopySourceAndBareRemote(KIT_SOURCE_ROOT, styleRoot);
      const legacyProj = path.join(styleRoot, 'proj-legacy-upgrade');
      fs.mkdirSync(legacyProj, { recursive: true });
      await bootstrapRepoAsync(legacyProj, ['cursor', 'codex'], {
        source: bareUrl,
        branch: 'main',
        commandStyle: 'en',
      });
      await runToolAsync(legacyProj, 'progress.mjs', [
        'init-config', '--command-style', 'en', '--project-name', 'LegacyUpd', '--json',
      ]);

      const legacyManifestPath = path.join(legacyProj, '.dev-coach/manifest.json');
      const legacyManifest = parseJsonStrict(readTextFile(legacyManifestPath));
      const legacyDummyFiles = [
        '.cursor/commands/first.md',
        '.cursor/commands/gengxin.md',
        '.cursor/commands/ceshijiaofu.md',
        '.cursor/skills/first/SKILL.md',
        '.codex/skills/first/SKILL.md',
      ];
      for (const rel of legacyDummyFiles) {
        const full = path.join(legacyProj, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        const buf = Buffer.from(`# legacy ${rel}\n`, 'utf8');
        fs.writeFileSync(full, buf);
        legacyManifest.files[rel] = crypto.createHash('sha256').update(buf).digest('hex');
      }
      writeTextFile(legacyManifestPath, JSON.stringify(legacyManifest, null, 2) + '\n');
      const legacyStatePath = path.join(legacyProj, '.dev-coach/state.json');
      const legacyState = parseJsonStrict(readTextFile(legacyStatePath));
      legacyState.sourceCommit = '0000000000000000000000000000000000000000';
      writeTextFile(legacyStatePath, JSON.stringify(legacyState, null, 2) + '\n');

      const legacyUpdRes = parseJsonStrict((await runToolAsync(legacyProj, 'update.mjs', ['--json'])).stdout);
      assert.equal(legacyUpdRes.ok, true);
      assert.equal(legacyUpdRes.commandStyle, 'en');
      for (const rel of legacyDummyFiles) {
        assert.ok(legacyUpdRes.removed.includes(rel), `升级后应自动清理旧版遗留文件: ${rel}`);
        assert.ok(!fs.existsSync(path.join(legacyProj, rel)), `旧版遗留文件应已从磁盘移除: ${rel}`);
      }
      assert.ok(fs.existsSync(path.join(legacyProj, '.cursor/commands/dc-qa.md')));
      assert.ok(!fs.existsSync(path.join(legacyProj, '.cursor/commands/dc-ceshijiaofu.md')), '升级后应保持用户所选 en 风格');

      // 9g. /dc-init --agents 动态选端与多余端清理验证
      const adapterPruneProj = path.join(styleRoot, 'adapter-prune-e2e');
      fs.mkdirSync(adapterPruneProj, { recursive: true });
      await bootstrapRepoAsync(adapterPruneProj, ['cursor', 'codex']);
      assert.ok(fs.existsSync(path.join(adapterPruneProj, '.cursor/rules/dev-coach.mdc')));
      assert.ok(fs.existsSync(path.join(adapterPruneProj, '.codex/skills/dc-init/SKILL.md')));

      const pruneToCodexRes = parseJsonStrict(
        (
          await runToolAsync(adapterPruneProj, 'progress.mjs', [
            'init-config',
            '--agents', 'codex',
            '--command-style', 'pinyin',
            '--project-name', 'CodexOnlyProj',
            '--json',
          ])
        ).stdout
      );
      assert.equal(pruneToCodexRes.ok, true);
      assert.deepEqual(pruneToCodexRes.adapters, ['codex']);
      assert.ok(pruneToCodexRes.adapterSync && pruneToCodexRes.adapterSync.removed.length > 0, '切换到 codex 应清理多余 .cursor 文件');
      assert.equal(pruneToCodexRes.adapterSync.needsAdapterSync, false);
      assert.ok(!fs.existsSync(path.join(adapterPruneProj, '.cursor')), '未改动的 .cursor 目录应被彻底清理');
      assert.ok(fs.existsSync(path.join(adapterPruneProj, '.codex/skills/dc-init/SKILL.md')));
      assert.ok(fs.existsSync(path.join(adapterPruneProj, '.codex/skills/dc-tongbu/SKILL.md')));
      assert.ok(!fs.existsSync(path.join(adapterPruneProj, '.codex/skills/dc-sync/SKILL.md')), 'pinyin 风格不应保留英文技能');

      const prunedState = parseJsonStrict(readTextFile(path.join(adapterPruneProj, '.dev-coach/state.json')));
      assert.deepEqual(prunedState.adapters, ['codex']);
      const codexOnlyDoctor = parseJsonStrict((await runToolAsync(adapterPruneProj, 'doctor.mjs', ['--json'])).stdout);
      assert.equal(codexOnlyDoctor.ok, true);
      assert.equal(codexOnlyDoctor.failed, 0);
      assert.equal(codexOnlyDoctor.warnings, 0);
      assert.deepEqual(codexOnlyDoctor.adapters, ['codex']);

      // 9g-2: 切回 cursor,codex 检测缺失端
      const backToBothRes = parseJsonStrict(
        (await runToolAsync(adapterPruneProj, 'progress.mjs', ['init-config', '--agents', 'cursor,codex', '--json'])).stdout
      );
      assert.equal(backToBothRes.adapterSync.needsAdapterSync, true);
      assert.deepEqual(backToBothRes.adapterSync.missingAdapters, ['cursor']);

      // 9g-3: 清理端时保留用户手动修改过的文件
      const customPreserveProj = path.join(styleRoot, 'adapter-custom-preserve-e2e');
      fs.mkdirSync(customPreserveProj, { recursive: true });
      await bootstrapRepoAsync(customPreserveProj, ['cursor', 'codex']);
      const customCursorRule = path.join(customPreserveProj, '.cursor/rules/dev-coach.mdc');
      fs.appendFileSync(customCursorRule, '\n<!-- user custom cursor rule -->\n', 'utf8');
      const preserveRes = parseJsonStrict(
        (await runToolAsync(customPreserveProj, 'progress.mjs', ['init-config', '--agents', 'codex', '--json'])).stdout
      );
      assert.ok(
        preserveRes.adapterSync.preservedCustomFiles.includes('.cursor/rules/dev-coach.mdc'),
        '用户改过的 .cursor/rules/dev-coach.mdc 必须保留'
      );
      assert.ok(fs.existsSync(customCursorRule), '用户改过的 .cursor/rules/dev-coach.mdc 不应被删除');

      // 9h. both -> en -> pinyin -> both 切换保留活跃变体自定义文件
      const stylePreserveProj = path.join(styleRoot, 'proj-active-custom-preserve');
      fs.mkdirSync(stylePreserveProj, { recursive: true });
      await bootstrapRepoAsync(stylePreserveProj, ['cursor', 'codex']);
      const customTakeoverSkill = '.codex/skills/dc-takeover/SKILL.md';
      const customTakeoverRef = '.codex/skills/dc-takeover/references/takeover-and-lifecycle.md';
      const customSyncYaml = '.codex/skills/dc-sync/agents/openai.yaml';
      fs.appendFileSync(path.join(stylePreserveProj, customTakeoverSkill), '\n<!-- user custom takeover skill -->\n', 'utf8');
      fs.appendFileSync(path.join(stylePreserveProj, customTakeoverRef), '\n<!-- user custom takeover ref -->\n', 'utf8');
      fs.appendFileSync(path.join(stylePreserveProj, customSyncYaml), '\n# user custom sync yaml\n', 'utf8');

      const switchEnPreserve = parseJsonStrict(
        (await runToolAsync(stylePreserveProj, 'command-style.mjs', ['--set', 'en', '--json'])).stdout
      );
      assert.equal(switchEnPreserve.ok, true);
      for (const rel of [customTakeoverSkill, customTakeoverRef, customSyncYaml]) {
        assert.ok(
          switchEnPreserve.preservedCustomFiles.includes(rel),
          `both -> en 切换时活跃变体自定义文件应保留并记入 preservedCustomFiles: ${rel}`
        );
      }
      assert.ok(readTextFile(path.join(stylePreserveProj, customTakeoverSkill)).includes('user custom takeover skill'));
      assert.ok(readTextFile(path.join(stylePreserveProj, customTakeoverRef)).includes('user custom takeover ref'));
      assert.ok(readTextFile(path.join(stylePreserveProj, customSyncYaml)).includes('user custom sync yaml'));
      assert.ok(!fs.existsSync(path.join(stylePreserveProj, '.codex/skills/dc-jiexukaifa')));
      assert.ok(!fs.existsSync(path.join(stylePreserveProj, '.codex/skills/dc-tongbu')));
      assert.equal(parseJsonStrict((await runToolAsync(stylePreserveProj, 'doctor.mjs', ['--json'])).stdout).ok, true);

      const switchPinyinPreserve = parseJsonStrict(
        (await runToolAsync(stylePreserveProj, 'command-style.mjs', ['--set', 'pinyin', '--json'])).stdout
      );
      assert.equal(switchPinyinPreserve.ok, true);
      for (const rel of [customTakeoverSkill, customTakeoverRef, customSyncYaml]) {
        assert.ok(switchPinyinPreserve.preservedCustomFiles.includes(rel), `en -> pinyin 应继续保留 ${rel}`);
      }
      assert.ok(fs.existsSync(path.join(stylePreserveProj, '.codex/skills/dc-jiexukaifa/SKILL.md')));
      assert.ok(fs.existsSync(path.join(stylePreserveProj, '.codex/skills/dc-tongbu/agents/openai.yaml')));

      const switchBothPreserve = parseJsonStrict(
        (await runToolAsync(stylePreserveProj, 'command-style.mjs', ['--set', 'both', '--json'])).stdout
      );
      assert.equal(switchBothPreserve.ok, true);
      for (const rel of [customTakeoverSkill, customTakeoverRef, customSyncYaml]) {
        assert.ok(switchBothPreserve.preservedCustomFiles.includes(rel), `pinyin -> both 应继续保留 ${rel}`);
      }
      assert.ok(readTextFile(path.join(stylePreserveProj, customTakeoverSkill)).includes('user custom takeover skill'));
      assert.ok(readTextFile(path.join(stylePreserveProj, customTakeoverRef)).includes('user custom takeover ref'));
      assert.ok(readTextFile(path.join(stylePreserveProj, customSyncYaml)).includes('user custom sync yaml'));
      assert.equal(parseJsonStrict((await runToolAsync(stylePreserveProj, 'doctor.mjs', ['--json'])).stdout).ok, true);
    });
  });

  it('T1-F1-01: Deploy /dc-init command and Cursor/Codex SKILL.md with parity', async () => {
    await withTempDir('dck-t1f101-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex'], { projectName: 'FirstTest' });

      const cmdPath = path.join(proj, '.cursor', 'commands', 'dc-init.md');
      const cursorSkillPath = path.join(proj, '.cursor', 'skills', 'dc-init', 'SKILL.md');
      const codexSkillPath = path.join(proj, '.codex', 'skills', 'dc-init', 'SKILL.md');
      assert.ok(fs.existsSync(cmdPath), 'Missing .cursor/commands/dc-init.md');
      assert.ok(fs.existsSync(cursorSkillPath), 'Missing .cursor/skills/dc-init/SKILL.md');
      assert.ok(fs.existsSync(codexSkillPath), 'Missing .codex/skills/dc-init/SKILL.md');

      const cmdText = readTextFile(cmdPath);
      assert.ok(cmdText.includes('dc-init/SKILL.md'), 'dc-init.md command must point to dc-init/SKILL.md');

      const cursorSkill = normLf(readTextFile(cursorSkillPath));
      const codexSkill = normLf(readTextFile(codexSkillPath));
      assert.equal(
        normLf(stripAdapterCheatSheet(cursorSkill)),
        normLf(stripAdapterCheatSheet(codexSkill)),
        'Cursor and Codex dc-init/SKILL.md core body must match'
      );
      assert.ok(cursorSkill.includes('Cursor 速查') && cursorSkill.includes('/dc-init'), 'Cursor dc-init/SKILL.md missing Cursor cheat sheet');
      assert.ok(codexSkill.includes('Codex CLI 速查') && codexSkill.includes('$dc-init'), 'Codex dc-init/SKILL.md missing Codex cheat sheet');

      const { fm, body } = parseFrontmatter(cursorSkill);
      assert.match(fm, /^name:\s*dc-init\s*$/m);
      assert.match(fm, /^description:\s*\S+/m);
      assert.ok(body.includes('doctor.mjs'), 'dc-init skill must reference doctor.mjs');
      assert.ok(body.includes('progress.mjs') || body.includes('.dev-coach/config.json'), 'dc-init skill must persist .dev-coach/config.json');
      assert.ok(body.includes('--command-style'), 'dc-init skill must support --command-style');
      assert.ok(body.includes('推荐'), 'dc-init skill must include plain-language recommended choices');
    });
  });

  it('T1-F1-02: 00-auto-router, agents-entry, BOOTSTRAP.md, README.md route /dc-init & $dc-init', async () => {
    await withTempDir('dck-t1f102-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      const routerCursor = normLf(readTextFile(path.join(proj, '.cursor', 'skills', '00-auto-router', 'SKILL.md')));
      const routerCodex = normLf(readTextFile(path.join(proj, '.codex', 'skills', '00-auto-router', 'SKILL.md')));
      assert.equal(
        normLf(stripAdapterCheatSheet(routerCursor)),
        normLf(stripAdapterCheatSheet(routerCodex)),
        '00-auto-router Cursor/Codex core body parity'
      );
      assert.ok(routerCursor.includes('Cursor 速查') && routerCursor.includes('/dc-init'), 'Cursor 00-auto-router missing /dc-init');
      assert.ok(routerCodex.includes('Codex CLI 速查') && routerCodex.includes('$dc-init'), 'Codex 00-auto-router missing $dc-init');

      const agentsMd = readTextFile(path.join(proj, 'AGENTS.md'));
      assert.ok(agentsMd.includes('/dc-init') && agentsMd.includes('$dc-init'), 'AGENTS.md entry missing /dc-init or $dc-init');

      const bootstrapDoc = readTextFile(path.join(KIT_SOURCE_ROOT, 'BOOTSTRAP.md'));
      const readmeDoc = readTextFile(path.join(KIT_SOURCE_ROOT, 'README.md'));
      assert.ok(bootstrapDoc.includes('/dc-init'), 'BOOTSTRAP.md must guide users to /dc-init');
      assert.ok(readmeDoc.includes('/dc-init'), 'README.md must document /dc-init');
    });
  });

  it('T1-F1-03: doctor.mjs --help exits 0 and --json outputs structured upgrade checks', async () => {
    await withTempDir('dck-t1f103-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      const help = await runToolAsync(proj, 'doctor.mjs', ['--help']);
      assert.ok(help.stdout.trim().length > 0, 'doctor.mjs --help should print usage');

      const res = await runToolAsync(proj, 'doctor.mjs', ['--json']);
      const data = parseJsonStrict(res.stdout, 'doctor.mjs --json');
      assert.equal(data.ok, true, 'doctor.mjs --json should report ok: true on fresh deploy');
      assert.equal(data.commandStyle, 'both', 'doctor.mjs --json should report default commandStyle');
      const serialized = JSON.stringify(data).toLowerCase();
      for (const kw of ['node', 'git', 'dc-init', 'coach-manager', 'max_depth']) {
        assert.ok(serialized.includes(kw), `doctor.mjs --json missing check coverage for ${kw}`);
      }
    });
  });

  it('T1-F1-04: progress.mjs init-config creates valid .dev-coach/config.json schema', async () => {
    await withTempDir('dck-t1f104-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      const help = await runToolAsync(proj, 'progress.mjs', ['--help']);
      assert.ok(help.stdout.trim().length > 0, 'progress.mjs --help should print usage');

      const initRes = await runToolAsync(proj, 'progress.mjs', [
        'init-config',
        '--mode', 'managed',
        '--category', 'ui',
        '--manager', 'true',
        '--sync', 'wave',
        '--project-name', 'ShopApp',
        '--project-type', 'new',
        '--json',
      ]);
      parseJsonStrict(initRes.stdout, 'progress.mjs init-config --json');

      const cfgPath = path.join(proj, '.dev-coach', 'config.json');
      assert.ok(fs.existsSync(cfgPath), 'Missing .dev-coach/config.json');
      const cfg = parseJsonStrict(readTextFile(cfgPath), '.dev-coach/config.json');
      assert.equal(cfg.version, 1);
      assert.equal(cfg.initialized, true);
      assert.equal(cfg.mode, 'managed');
      assert.equal(cfg.projectName, 'ShopApp');
      assert.equal(cfg.projectType, 'new');
      assert.equal(cfg.projectCategory, 'ui');
      assert.equal(cfg.managerEnabled, true);
      assert.equal(cfg.progressSync, 'wave');
      assert.equal(typeof cfg.boardAutoPollMs, 'number');
      assert.ok(cfg.boardAutoPollMs > 0);
      assert.equal(typeof cfg.codexNesting, 'object');
      assert.ok(cfg.codexNesting !== null);
      assert.ok(!Number.isNaN(Date.parse(cfg.updatedAt)), 'updatedAt must be valid ISO timestamp');
    });
  });

  it('T1-F1-05: progress.mjs get-config --json returns persisted config accurately', async () => {
    await withTempDir('dck-t1f105-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      await runToolAsync(proj, 'progress.mjs', [
        'init-config',
        '--mode', 'stealth',
        '--category', 'non-ui',
        '--manager', 'false',
        '--sync', 'manual',
        '--project-name', 'CliDaemon',
        '--project-type', 'existing',
        '--json',
      ]);
      const getRes = await runToolAsync(proj, 'progress.mjs', ['get-config', '--json']);
      const data = parseJsonStrict(getRes.stdout, 'progress.mjs get-config --json');
      const cfg = data.config && typeof data.config === 'object' ? data.config : data;
      assert.equal(cfg.initialized, true);
      assert.equal(cfg.mode, 'stealth');
      assert.equal(cfg.projectCategory, 'non-ui');
      assert.equal(cfg.managerEnabled, false);
      assert.equal(cfg.progressSync, 'manual');
      assert.equal(cfg.projectName, 'CliDaemon');
      assert.equal(cfg.projectType, 'existing');
    });
  });

  it('T2-F1-01: doctor.mjs --json detects legacy .codex/config.toml lacking max_depth=2 and coach-manager', async () => {
    await withTempDir('dck-t2f101-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['codex']);
      await runToolAsync(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);

      writeTextFile(
        path.join(proj, '.codex', 'config.toml'),
        [
          'approval_policy = "on-request"',
          'sandbox_mode = "workspace-write"',
          '',
          '[features]',
          'multi_agent_v2 = true',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 4',
          '',
          '[agents.coach-explorer]',
          'description = "explorer"',
          'config_file = "agents/coach-explorer.toml"',
          '',
        ].join('\n')
      );

      const res = await runToolAsync(proj, 'doctor.mjs', ['--json'], { raw: true });
      assertDoctorFlaggedIssue(res, ['max_depth', 'coach-manager'], { expectCodexNestingNotReady: true });
    });
  });

  it('T2-F1-02: doctor.mjs --fix-codex non-destructively upgrades legacy .codex/config.toml preserving custom settings', async () => {
    await withTempDir('dck-t2f102-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['codex']);

      writeTextFile(
        path.join(proj, '.codex', 'config.toml'),
        [
          '# custom user header',
          'model = "gpt-5.4"',
          'approval_policy = "on-request"',
          'sandbox_mode = "workspace-write"',
          '',
          '[features]',
          'multi_agent = true',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 4',
          '',
          '[agents.coach-manager]',
          'config_file = ".codex/agents/coach-manager.toml"',
          '',
        ].join('\n')
      );

      const fixRes = await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      parseJsonStrict(fixRes.stdout, 'doctor.mjs --fix-codex --json');

      const updated = readTextFile(path.join(proj, '.codex', 'config.toml'));
      assert.ok(updated.includes('# custom user header'), '--fix-codex must preserve user comments');
      assert.ok(updated.includes('model = "gpt-5.4"'), '--fix-codex must preserve user keys');
      assert.match(updated, /multi_agent_v2\s*=\s*true/);
      assert.equal(/^\s*multi_agent\s*=/m.test(updated), false, '--fix-codex must upgrade deprecated multi_agent');
      assert.ok(updated.includes('config_file = "agents/coach-manager.toml"'), '--fix-codex must strip .codex/ prefix');
      assert.match(updated, /max_depth\s*=\s*2\b/);
      assert.match(updated, /max_concurrent_threads_per_session\s*=\s*[6-9]/);
      assert.ok(updated.includes('[agents.coach-manager]'));

      const recheck = await runToolAsync(proj, 'doctor.mjs', ['--json']);
      assert.equal(parseJsonStrict(recheck.stdout, 'doctor after fix').ok, true);
    });
  });

  it('T2-F1-03: progress.mjs init-config rejects invalid --mode, --category, --sync, and unknown flags', async () => {
    await withTempDir('dck-t2f103-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      await runToolAsync(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'ui', '--sync', 'wave', '--json']);
      const before = readTextFile(path.join(proj, '.dev-coach', 'config.json'));

      for (const badArgs of [
        ['init-config', '--mode', 'invalid-mode'],
        ['init-config', '--category', 'desktop'],
        ['init-config', '--sync', 'realtime'],
        ['init-config', '--bogus-flag', 'x'],
      ]) {
        await runToolAsync(proj, 'progress.mjs', badArgs, { expectFailure: true });
      }
      const after = readTextFile(path.join(proj, '.dev-coach', 'config.json'));
      assert.equal(after, before, 'Invalid init-config calls must not corrupt existing config.json');
    });
  });

  it('T2-F1-04: progress.mjs get-config handles uninitialized state cleanly with exists: false and initialized: false', async () => {
    await withTempDir('dck-t2f104-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      const cfgPath = path.join(proj, '.dev-coach', 'config.json');
      assert.equal(fs.existsSync(cfgPath), false);
      const raw = runToolRaw(proj, 'progress.mjs', ['get-config', '--json']);
      assert.equal(raw.status, 0, `Expected exit 0 for uninitialized get-config --json, got ${raw.status}: ${raw.combined}`);
      const parsed = parseJsonStrict(raw.stdout, 'uninitialized get-config');
      assert.equal(parsed.ok, true, 'Uninitialized get-config must return ok: true');
      assert.equal(parsed.exists, false, 'Uninitialized get-config must return exists: false');
      assert.equal(parsed.initialized, false, 'Uninitialized get-config must return initialized: false');
    });
  });

  it('T2-F1-05: doctor.mjs --json passes in stealth mode and reports stealth status', async () => {
    await withTempDir('dck-t2f105-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);
      await runToolAsync(proj, 'continue.mjs', ['mode', '--target', proj, '--set', 'stealth', '--json']);

      const res = await runToolAsync(proj, 'doctor.mjs', ['--json']);
      const data = parseJsonStrict(res.stdout, 'doctor stealth --json');
      assert.equal(data.ok, true);
      assert.ok(JSON.stringify(data).toLowerCase().includes('stealth'), 'doctor --json should reflect stealth mode');
    });
  });

  it('T5-03: doctor.mjs & progress.mjs handle TOML multiline strings, non-strict ints, quoted headers, inline tables, dotted keys, BOM & comments', async () => {
    await withTempDir('dck-t503-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# toml-adv\n' });
      await bootstrapRepoAsync(proj, ['codex']);
      const tomlPath = path.join(proj, '.codex', 'config.toml');

      // 1. Single-quoted multiline string shadowing
      writeTextFile(
        tomlPath,
        [
          "doc = '''",
          '[features]',
          'multi_agent_v2 = true',
          '[agents]',
          'max_depth = 2',
          'max_concurrent_threads_per_session = 6',
          '[agents.coach-manager]',
          "'''",
          '',
        ].join('\n')
      );
      const docSingle = parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'], { raw: true })).stdout, 'doctor multiline single');
      assert.equal(docSingle.codexNesting.nestingReady, false);
      assert.equal(docSingle.codexNesting.hasCoachManager, false);
      const cfgSingle = parseJsonStrict((await runToolAsync(proj, 'progress.mjs', ['get-config', '--json'])).stdout, 'progress multiline single');
      assert.equal(cfgSingle.codexNesting.managerConfigured, false);
      assert.equal(cfgSingle.codexNesting.maxDepth, null);

      // 2. Non-strict int rejection (2xyz, 6abc)
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'multi_agent_v2 = true',
          '[agents]',
          'max_concurrent_threads_per_session = 6abc',
          'max_depth = 2xyz',
          '[agents.coach-manager]',
          'config_file = ".codex/agents/coach-manager.toml"',
          '',
        ].join('\n')
      );
      const docBadInt = parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'], { raw: true })).stdout, 'doctor bad int');
      assert.equal(docBadInt.codexNesting.maxDepth, null);
      assert.equal(docBadInt.codexNesting.maxConcurrentThreads, null);
      assert.equal(docBadInt.codexNesting.nestingReady, false);

      // 3. Double-quoted multiline shadowing + escaped backslash comment preservation in --fix-codex
      writeTextFile(
        tomlPath,
        [
          'notes = """',
          '[agents]',
          'max_depth = 2',
          'max_concurrent_threads_per_session = 6',
          '"""',
          '',
          '[features]',
          'multi_agent = "bad\\\\" # keep comment',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 4',
          'max_depth = 1',
          '',
        ].join('\n')
      );
      await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedToml = readTextFile(tomlPath);
      assert.ok(fixedToml.includes('multi_agent_v2 = true # keep comment'), `Expected preserved comment in:\n${fixedToml}`);
      const docAfterFix = parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout, 'doctor after fix');
      assert.equal(docAfterFix.codexNesting.nestingReady, true);
      assert.equal(docAfterFix.codexNesting.maxDepth, 2);
      assert.equal(docAfterFix.codexNesting.maxConcurrentThreads, 6);
      parseTomlViaPython(tomlPath, 'T5-03 case 3');

      // 4. Quoted table header [agents."coach-manager"]
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'multi_agent_v2 = true',
          '[agents]',
          'max_concurrent_threads_per_session = 6',
          'max_depth = 2',
          '[agents."coach-manager"]',
          'config_file = "agents/coach-manager.toml"',
          '',
        ].join('\n')
      );
      const docQuoted = parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout, 'doctor quoted header');
      assert.equal(docQuoted.codexNesting.hasCoachManager, true);
      assert.equal(docQuoted.codexNesting.nestingReady, true);

      // 5. Top-level inline tables & --fix-codex avoiding duplicate [agents]
      writeTextFile(
        tomlPath,
        [
          'features = { multi_agent_v2 = true }',
          'agents = { max_depth = 2, max_concurrent_threads_per_session = 6, coach-manager = { config_file = "agents/coach-manager.toml" } }',
          '',
        ].join('\n')
      );
      const docInline = parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout, 'doctor inline table');
      assert.equal(docInline.codexNesting.nestingReady, true);
      assert.equal(docInline.codexNesting.maxDepth, 2);
      assert.equal(docInline.codexNesting.maxConcurrentThreads, 6);
      assert.equal(docInline.codexNesting.hasCoachManager, true);

      writeTextFile(tomlPath, 'agents = { max_depth = 1 }\n');
      await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedInline = readTextFile(tomlPath);
      assert.equal(fixedInline.includes('agents = {'), false, 'Inline agents table should be expanded cleanly');
      assert.equal((fixedInline.match(/^\[agents\]$/gm) || []).length, 1, 'Must not create duplicate [agents] sections');
      assert.equal(parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout).codexNesting.nestingReady, true);
      parseTomlViaPython(tomlPath, 'T5-03 case 5');

      // 6. P1.2b: Top-level inline agents before root keys preserves root scope
      writeTextFile(
        tomlPath,
        [
          'agents = { max_depth = 1 }',
          'approval_policy = "on-request"',
          'sandbox_mode = "workspace-write"',
          '[features]',
          'multi_agent = true',
          '',
        ].join('\n')
      );
      await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedP12b = readTextFile(tomlPath);
      const firstHeaderIdx = fixedP12b.search(/^\[/m);
      assert.ok(firstHeaderIdx > 0, `Expected root keys before first [table] in:\n${fixedP12b}`);
      const rootSlice = fixedP12b.slice(0, firstHeaderIdx);
      assert.ok(rootSlice.includes('approval_policy = "on-request"'), `approval_policy escaped root scope:\n${fixedP12b}`);
      assert.ok(rootSlice.includes('sandbox_mode = "workspace-write"'), `sandbox_mode escaped root scope:\n${fixedP12b}`);
      assert.equal(fixedP12b.includes('agents = {'), false);
      const parsedP12b = parseTomlViaPython(tomlPath, 'T5-03 P1.2b');
      if (parsedP12b) {
        assert.equal(parsedP12b.approval_policy, 'on-request');
        assert.equal(parsedP12b.sandbox_mode, 'workspace-write');
        assert.equal(parsedP12b.agents.max_depth, 2);
        assert.equal(parsedP12b.agents.max_concurrent_threads_per_session, 6);
        assert.equal(parsedP12b.features.multi_agent_v2, true);
      }
      assert.equal(parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout).codexNesting.nestingReady, true);

      // 7. P1.7: Adjacent multiline top-level inline tables
      writeTextFile(
        tomlPath,
        [
          'features = {',
          '  multi_agent = true, # ok',
          '}',
          'agents = {',
          '  max_depth = 1,',
          '  max_concurrent_threads_per_session = 4,',
          '  coach-manager = { config_file = ".codex/agents/coach-manager.toml" },',
          '}',
          '',
        ].join('\n')
      );
      await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedP17 = readTextFile(tomlPath);
      assert.equal(fixedP17.includes('features = {'), false);
      assert.equal(fixedP17.includes('agents = {'), false);
      assert.equal((fixedP17.match(/^\[features\]$/gm) || []).length, 1);
      assert.equal((fixedP17.match(/^\[agents\]$/gm) || []).length, 1);
      assert.equal((fixedP17.match(/^\[agents\.coach-manager\]$/gm) || []).length, 1);
      const parsedP17 = parseTomlViaPython(tomlPath, 'T5-03 P1.7');
      if (parsedP17) {
        assert.equal(parsedP17.features.multi_agent_v2, true);
        assert.equal(parsedP17.agents.max_depth, 2);
        assert.equal(parsedP17.agents.max_concurrent_threads_per_session, 6);
        assert.equal(parsedP17.agents['coach-manager'].config_file, 'agents/coach-manager.toml');
      }
      const docP17 = parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout);
      assert.equal(docP17.codexNesting.nestingReady, true);
      assert.equal(docP17.codexNesting.maxDepth, 2);

      // 8. P1.3: Inline coach-manager = { ... } inside [agents]
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'multi_agent = true',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 4',
          'max_depth = 1',
          'coach-manager = { config_file = ".codex/agents/coach-manager.toml" }',
          '',
        ].join('\n')
      );
      await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedP13 = readTextFile(tomlPath);
      assert.equal((fixedP13.match(/^\[agents\.coach-manager\]$/gm) || []).length, 0, `Unexpected duplicate [agents.coach-manager] in:\n${fixedP13}`);
      const parsedP13 = parseTomlViaPython(tomlPath, 'T5-03 P1.3');
      if (parsedP13) {
        assert.equal(parsedP13.agents.max_depth, 2);
        assert.equal(parsedP13.agents.max_concurrent_threads_per_session, 6);
        assert.equal(parsedP13.agents['coach-manager'].config_file, 'agents/coach-manager.toml');
      }
      const docP13 = parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout);
      assert.equal(docP13.codexNesting.nestingReady, true);
      assert.equal(docP13.codexNesting.hasCoachManager, true);

      // 9. P1.4: Root-level dotted keys
      writeTextFile(
        tomlPath,
        [
          'features.multi_agent = true',
          'agents.max_concurrent_threads_per_session = 6',
          'agents.max_depth = 1',
          'agents.coach-manager.config_file = ".codex/agents/coach-manager.toml"',
          '',
        ].join('\n')
      );
      await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedP14 = readTextFile(tomlPath);
      assert.equal((fixedP14.match(/^\[features\]$/gm) || []).length, 1);
      assert.equal((fixedP14.match(/^\[agents\]$/gm) || []).length, 1);
      assert.equal((fixedP14.match(/^\[agents\.coach-manager\]$/gm) || []).length, 0, `Unexpected duplicate [agents.coach-manager] in:\n${fixedP14}`);
      const parsedP14 = parseTomlViaPython(tomlPath, 'T5-03 P1.4');
      if (parsedP14) {
        assert.equal(parsedP14.features.multi_agent_v2, true);
        assert.equal(parsedP14.agents.max_depth, 2);
        assert.equal(parsedP14.agents.max_concurrent_threads_per_session, 6);
        assert.equal(parsedP14.agents['coach-manager'].config_file, 'agents/coach-manager.toml');
      }
      const docP14 = parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout);
      assert.equal(docP14.codexNesting.nestingReady, true);
      assert.equal(docP14.codexNesting.maxDepth, 2);
      assert.equal(docP14.codexNesting.hasCoachManager, true);
      const cfgP14 = parseJsonStrict((await runToolAsync(proj, 'progress.mjs', ['get-config', '--json'])).stdout);
      assert.equal(cfgP14.codexNesting.maxDepth, 2);
      assert.equal(cfgP14.codexNesting.managerConfigured, true);

      // 10. P1P: [[mcp_servers]] after [agents]
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'custom_flag = true',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 6',
          '',
          '[[mcp_servers]]',
          'name = "local"',
          'max_depth = 1',
          '',
        ].join('\n')
      );
      await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const parsedP1P = parseTomlViaPython(tomlPath, 'T5-03 P1P');
      if (parsedP1P) {
        assert.equal(parsedP1P.features.multi_agent_v2, true);
        assert.equal(parsedP1P.agents.max_depth, 2);
        assert.equal(parsedP1P.mcp_servers[0].max_depth, 1, '[[mcp_servers]].max_depth must remain untouched');
      }
      const docP1P = parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout);
      assert.equal(docP1P.codexNesting.nestingReady, true);
      assert.equal(docP1P.codexNesting.maxDepth, 2);
      const cfgP1P = parseJsonStrict((await runToolAsync(proj, 'progress.mjs', ['get-config', '--json'])).stdout);
      assert.equal(cfgP1P.codexNesting.maxDepth, 2);

      // 11. P1P3: [[mcp_servers]] after [features]
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'custom_flag = true',
          '',
          '[[mcp_servers]]',
          'name = "local"',
          '',
        ].join('\n')
      );
      await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const parsedP1P3 = parseTomlViaPython(tomlPath, 'T5-03 P1P3');
      if (parsedP1P3) {
        assert.equal(parsedP1P3.features.multi_agent_v2, true);
        assert.equal(parsedP1P3.mcp_servers[0].multi_agent_v2, undefined, 'multi_agent_v2 must not leak into [[mcp_servers]]');
      }

      // 12. P1P4b: [[mcp_servers]] with max_depth = 1 after valid [agents]
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'multi_agent_v2 = true',
          '',
          '[agents.coach-manager]',
          'config_file = "agents/coach-manager.toml"',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 6',
          'max_depth = 2',
          '',
          '[[mcp_servers]]',
          'name = "local"',
          'max_depth = 1',
          '',
        ].join('\n')
      );
      const docP1P4b = parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout);
      assert.equal(docP1P4b.codexNesting.nestingReady, true);
      assert.equal(docP1P4b.codexNesting.maxDepth, 2);
      const cfgP1P4b = parseJsonStrict((await runToolAsync(proj, 'progress.mjs', ['get-config', '--json'])).stdout);
      assert.equal(cfgP1P4b.codexNesting.maxDepth, 2);
      assert.equal(cfgP1P4b.codexNesting.managerConfigured, true);

      // 13. P1B & P1L: Multiline string and multiline array values
      writeTextFile(
        tomlPath,
        [
          '[features]',
          'multi_agent = """',
          'bad',
          '""" # keep-multiline',
          '',
          '[agents]',
          'max_concurrent_threads_per_session = 6',
          'max_depth = [',
          '  1,',
          '  2,',
          '] # keep-array',
          '',
        ].join('\n')
      );
      await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedP1BL = readTextFile(tomlPath);
      assert.equal((fixedP1BL.match(/^\[agents\]$/gm) || []).length, 1, `Duplicate [agents] in:\n${fixedP1BL}`);
      assert.ok(fixedP1BL.includes('multi_agent_v2 = true # keep-multiline'), `Missing preserved comment in:\n${fixedP1BL}`);
      assert.ok(fixedP1BL.includes('max_depth = 2 # keep-array'), `Missing preserved array comment in:\n${fixedP1BL}`);
      const parsedP1BL = parseTomlViaPython(tomlPath, 'T5-03 P1B/P1L');
      if (parsedP1BL) {
        assert.equal(parsedP1BL.features.multi_agent_v2, true);
        assert.equal(parsedP1BL.agents.max_depth, 2);
      }
      assert.equal(parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout).codexNesting.nestingReady, true);

      // 14. P1A: UTF-8 BOM on line-0 dotted keys
      writeTextFile(tomlPath, '\uFEFFagents.max_depth = 1\nfeatures.multi_agent = true\n');
      await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json']);
      const fixedP1A = readTextFile(tomlPath);
      assert.equal(fixedP1A.includes('\uFEFF'), false, `UTF-8 BOM remained after --fix-codex:\n${fixedP1A}`);
      const parsedP1A = parseTomlViaPython(tomlPath, 'T5-03 P1A');
      if (parsedP1A) {
        assert.equal(parsedP1A.features.multi_agent_v2, true);
        assert.equal(parsedP1A.agents.max_depth, 2);
        assert.equal(parsedP1A.agents.max_concurrent_threads_per_session, 6);
      }
      assert.equal(parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--json'])).stdout).codexNesting.nestingReady, true);
      const fixAgainP1A = parseJsonStrict((await runToolAsync(proj, 'doctor.mjs', ['--fix-codex', '--json'])).stdout);
      assert.equal(fixAgainP1A.fixCodex.changed, false, 'Second --fix-codex run after BOM cleanup must be idempotent');
    });
  });
});
