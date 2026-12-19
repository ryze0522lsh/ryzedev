import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  KIT_SOURCE_ROOT,
  createGitRepoAsync,
  makeTempDir,
  parseFrontmatter,
  parseJsonStrict,
  parseTomlViaPython,
  readTextFile,
  rmDirRobust,
  runNodeAsync,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';

const PRIMARY_TARGET_HOSTS = [
  'antigravity',
  'codex',
  'cursor',
  'workbuddy',
  'deepseekharness',
  'hermes',
];

const SLIMMED_SKILLS_SET = new Set([
  'dc-init',
  '00-auto-router',
  '02-spec-propose',
  '03-spec-apply',
  'dc-jiexukaifa',
  'dc-ceshijiaofu',
]);

const baseAdapterMod = await import(
  pathToFileURL(path.join(KIT_SOURCE_ROOT, 'kit/tools/adapters/base.mjs')).href
);
const lifecycleMod = await import(
  pathToFileURL(path.join(KIT_SOURCE_ROOT, 'kit/tools/adapters/lifecycle.mjs')).href
);
const hostRenderMod = await import(
  pathToFileURL(path.join(KIT_SOURCE_ROOT, 'kit/tools/lib/host-render.mjs')).href
);
const constantsMod = await import(
  pathToFileURL(path.join(KIT_SOURCE_ROOT, 'kit/tools/lib/constants.mjs')).href
);

const suiteTempDirs = [];
function trackTempDir(prefix) {
  const dir = makeTempDir(prefix);
  suiteTempDirs.push(dir);
  return dir;
}

describe('Multi-Host Adapter Lifecycle, Plugin Export & Host-Agnostic Skills (R1 & R3)', { concurrency: 2 }, () => {
  after(() => {
    while (suiteTempDirs.length > 0) {
      rmDirRobust(suiteTempDirs.pop());
    }
  });

  it('R1.1: loadRegisteredAdapters & lifecycle.mjs deploy, syncStyle and uninstall across all 6 primary hosts', async () => {
    const tmp = trackTempDir('dck-mh-life-');
    const engineDir = path.join(tmp, 'engine');
    const projDir = await createGitRepoAsync(path.join(tmp, 'proj'), {
      'src/app.js': 'export const ok = true;\n',
    });
    const prevEngineEnv = process.env.DEV_COACH_ENGINE_DIR;
    process.env.DEV_COACH_ENGINE_DIR = engineDir;

    try {
      const registered = await baseAdapterMod.loadRegisteredAdapters({ pollIntervalMs: 500 });
      const registeredIds = new Set(registered.map((a) => a.id));
      for (const hostId of PRIMARY_TARGET_HOSTS) {
        assert.ok(registeredIds.has(hostId), `loadRegisteredAdapters missing primary host: ${hostId}`);
        const inst = registered.find((a) => a.id === hostId);
        assert.equal(inst.getHostProfile().hostId, hostId);
      }

      const manifest = {};
      const createdFiles = new Set();
      const deployRes = await lifecycleMod.deploySelectedAdapters({
        targetRoot: projDir,
        sourceRoot: KIT_SOURCE_ROOT,
        adapters: PRIMARY_TARGET_HOSTS,
        mode: 'managed',
        commandStyle: 'both',
        engineMode: 'global',
        engineRoot: engineDir,
        modules: ['dev', 'qa'],
        manifest,
        createdFiles,
        withGeminiMd: true,
      });
      assert.equal(deployRes.ok, true);
      assert.deepEqual([...deployRes.adapters].sort(), [...PRIMARY_TARGET_HOSTS].sort());

      const expectedHostFiles = [
        '.cursor/rules/dev-coach.mdc',
        '.cursor/rules/qa-coach.mdc',
        '.cursor/commands/dc-init.md',
        '.cursor/commands/dc-analyze.md',
        '.cursor/commands/dc-jiexufenxi.md',
        '.cursor/skills/dc-init/SKILL.md',
        '.cursor/agents/coach-manager.md',
        '.cursor/hooks.json',
        '.cursor/mcp.json',
        '.codex/config.toml',
        '.codex/agents/coach-manager.toml',
        '.codex/skills/dc-init/SKILL.md',
        '.codex/skills/dc-init/agents/openai.yaml',
        '.agent/rules/dev-coach.md',
        '.agent/workflows/dc-init.md',
        '.agent/workflows/dc-analyze.md',
        '.agent/skills/dc-init/SKILL.md',
        '.antigravity/mcp.json',
        'GEMINI.md',
        '.workbuddy/rules/dev-coach.md',
        '.workbuddy/skills/dc-init/SKILL.md',
        '.workbuddy/mcp.json',
        '.deepseek/rules/dev-coach.md',
        '.deepseek/skills/dc-init/SKILL.md',
        '.deepseek/harness.json',
        '.hermes/rules/dev-coach.md',
        '.hermes/skills/dc-init/SKILL.md',
        '.hermes/hermes.json',
      ];
      for (const rel of expectedHostFiles) {
        assert.ok(fs.existsSync(path.join(projDir, rel)), `Missing deployed host artifact: ${rel}`);
      }

      // Check MCP config in global engine mode points to engineDir
      const cursorMcp = parseJsonStrict(readTextFile(path.join(projDir, '.cursor/mcp.json')), '.cursor/mcp.json');
      assert.equal(cursorMcp.mcpServers['dev-coach'].command, 'node');
      assert.ok(
        cursorMcp.mcpServers['dev-coach'].args[0].replace(/\\/g, '/').endsWith('/kit/tools/mcp-server.mjs')
      );

      // Persist manifest & state so syncStyle / uninstall operate on full disk state
      writeTextFile(
        path.join(projDir, '.dev-coach/state.json'),
        JSON.stringify({
          version: '2.2.0',
          mode: 'managed',
          engineMode: 'global',
          engineRoot: engineDir,
          commandStyle: 'both',
          adapters: PRIMARY_TARGET_HOSTS,
          modules: ['dev', 'qa'],
        }, null, 2) + '\n'
      );
      writeTextFile(
        path.join(projDir, '.dev-coach/manifest.json'),
        JSON.stringify({ generatedAt: new Date().toISOString(), files: manifest }, null, 2) + '\n'
      );

      // Modify custom-edited files before switching style both -> pinyin -> en -> both
      const customCursorCmd = path.join(projDir, '.cursor/commands/dc-analyze.md');
      const customWbSkill = path.join(projDir, '.workbuddy/skills/dc-analyze/SKILL.md');
      writeTextFile(customCursorCmd, '# Custom user dc-analyze command\n');
      writeTextFile(customWbSkill, '---\nname: dc-analyze\ndescription: custom\n---\n# Custom WorkBuddy\n');

      const toPinyin = lifecycleMod.syncProjectStyleThroughLifecycle(projDir, 'pinyin');
      assert.equal(toPinyin.ok, true);
      assert.equal(toPinyin.commandStyle, 'pinyin');
      assert.ok(toPinyin.preservedCustomFiles.includes('.cursor/commands/dc-analyze.md'));
      assert.ok(toPinyin.preservedCustomFiles.includes('.workbuddy/skills/dc-analyze/SKILL.md'));
      assert.equal(readTextFile(customCursorCmd), '# Custom user dc-analyze command\n');
      assert.equal(
        fs.existsSync(path.join(projDir, '.cursor/commands/dc-sync.md')),
        false,
        'Inactive en command should be removed on pinyin switch'
      );
      assert.equal(
        fs.existsSync(path.join(projDir, '.agent/workflows/dc-sync.md')),
        false,
        'Inactive Antigravity workflow should be removed on pinyin switch'
      );
      assert.ok(fs.existsSync(path.join(projDir, '.deepseek/skills/dc-jiexufenxi/SKILL.md')));
      assert.equal(fs.existsSync(path.join(projDir, '.deepseek/skills/dc-analyze/SKILL.md')), false);

      const toEn = lifecycleMod.syncProjectStyleThroughLifecycle(projDir, 'en');
      assert.equal(toEn.ok, true);
      assert.equal(toEn.commandStyle, 'en');
      assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands/dc-sync.md')));
      assert.equal(fs.existsSync(path.join(projDir, '.cursor/commands/dc-tongbu.md')), false);
      assert.ok(fs.existsSync(path.join(projDir, '.hermes/skills/dc-analyze/SKILL.md')));
      assert.equal(fs.existsSync(path.join(projDir, '.hermes/skills/dc-jiexufenxi/SKILL.md')), false);
      assert.ok(fs.existsSync(path.join(projDir, '.codex/skills/dc-analyze/agents/openai.yaml')));

      const toBoth = lifecycleMod.syncProjectStyleThroughLifecycle(projDir, 'both');
      assert.equal(toBoth.ok, true);
      assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands/dc-tongbu.md')));
      assert.ok(fs.existsSync(path.join(projDir, '.cursor/commands/dc-sync.md')));
      // Custom file must still be untouched after round-trip
      assert.equal(readTextFile(customCursorCmd), '# Custom user dc-analyze command\n');

      // Uninstall: modify one manifest-tracked file per host and verify only unmodified files are removed
      const customCursorRule = path.join(projDir, '.cursor/rules/dev-coach.mdc');
      const customHermesRule = path.join(projDir, '.hermes/rules/dev-coach.md');
      writeTextFile(customCursorRule, '---\nalwaysApply: true\n---\n# User edited cursor rule\n');
      writeTextFile(customHermesRule, '# User edited hermes rule\n');

      for (const hostId of PRIMARY_TARGET_HOSTS) {
        const unRes = await lifecycleMod.uninstallAdapter(hostId, { targetRoot: projDir });
        assert.equal(unRes.ok, true);
        assert.ok(unRes.removed.length > 0, `Expected ${hostId} uninstall to remove tracked files`);
      }

      assert.equal(readTextFile(customCursorRule), '---\nalwaysApply: true\n---\n# User edited cursor rule\n');
      assert.equal(readTextFile(customHermesRule), '# User edited hermes rule\n');
      assert.equal(fs.existsSync(path.join(projDir, '.cursor/rules/qa-coach.mdc')), false);
      assert.equal(fs.existsSync(path.join(projDir, '.workbuddy/mcp.json')), false);
      assert.equal(fs.existsSync(path.join(projDir, '.deepseek/harness.json')), false);
      assert.equal(fs.existsSync(path.join(projDir, '.antigravity/mcp.json')), false);
      assert.equal(fs.existsSync(path.join(projDir, 'GEMINI.md')), false);
      assert.equal(fs.existsSync(path.join(projDir, '.codex/config.toml')), false);
    } finally {
      if (prevEngineEnv === undefined) delete process.env.DEV_COACH_ENGINE_DIR;
      else process.env.DEV_COACH_ENGINE_DIR = prevEngineEnv;
    }
  });

  it('R1.2: export-plugin.mjs --host all and bootstrap.mjs --export generate valid native plugin packages for all 6 hosts', async () => {
    const tmp = trackTempDir('dck-mh-export-');
    const engineDir = path.join(tmp, 'engine');
    const outAll = path.join(tmp, 'export-all');
    const outBoot = path.join(tmp, 'export-bootstrap');
    const env = { DEV_COACH_ENGINE_DIR: engineDir };

    // 1. export-plugin.mjs --host all --out <tmpDir> --json
    const exportCliRes = await runNodeAsync(
      path.join(KIT_SOURCE_ROOT, 'kit/tools/export-plugin.mjs'),
      ['--host', 'all', '--out', outAll, '--engine-root', engineDir, '--json'],
      { cwd: KIT_SOURCE_ROOT, env }
    );
    const parsedAll = parseJsonStrict(exportCliRes.stdout, 'export-plugin.mjs --host all --json');
    assert.equal(parsedAll.ok, true);
    assert.equal(parsedAll.host, 'all');
    assert.deepEqual([...parsedAll.hosts].sort(), [...PRIMARY_TARGET_HOSTS].sort());

    const assertExportedHostPkg = (baseDir, hostId) => {
      const pkgDir = path.join(baseDir, hostId);
      const pluginJsonPath = path.join(pkgDir, 'plugin.json');
      assert.ok(fs.existsSync(pluginJsonPath), `${hostId}: missing plugin.json`);
      const manifest = parseJsonStrict(readTextFile(pluginJsonPath), `${hostId}/plugin.json`);

      assert.equal(manifest.schemaVersion, 1);
      assert.equal(manifest.host, hostId);
      assert.equal(manifest.entrypoint, 'AGENTS.md');
      assert.equal(manifest.skillsDir, 'skills');
      assert.ok(manifest.capabilities && typeof manifest.capabilities === 'object');
      assert.ok(manifest.mcpServers && manifest.mcpServers['dev-coach'], `${hostId}: missing mcpServers.dev-coach`);
      assert.equal(manifest.mcpServers['dev-coach'].command, 'node');
      assert.ok(
        Array.isArray(manifest.mcpServers['dev-coach'].args) &&
          manifest.mcpServers['dev-coach'].args[0].replace(/\\/g, '/').endsWith('/kit/tools/mcp-server.mjs')
      );
      assert.ok(Array.isArray(manifest.files) && manifest.files.includes('plugin.json'));

      const agentsMd = readTextFile(path.join(pkgDir, 'AGENTS.md'));
      assert.ok(agentsMd.includes('<!-- dev-coach:start -->') && agentsMd.includes('<!-- qa-coach:start -->'));

      // Core skills & references
      for (const rel of [
        'skills/dc-init/SKILL.md',
        'skills/dc-init/references/preview-and-reshape-templates.md',
        'skills/00-auto-router/SKILL.md',
        'skills/02-spec-propose/SKILL.md',
        'skills/02-spec-propose/references/gate-templates.md',
        'skills/03-spec-apply/SKILL.md',
        'skills/dc-ceshijiaofu/SKILL.md',
        'skills/dc-qa/SKILL.md',
        'skills/dc-ceshijiaofu/references/report-and-probe-templates.md',
      ]) {
        assert.ok(fs.existsSync(path.join(pkgDir, rel)), `${hostId}: missing ${rel}`);
      }

      // Host-specific artifacts
      if (hostId === 'cursor') {
        assert.equal(manifest.capabilities.subagents, true);
        assert.equal(manifest.capabilities.hooks, true);
        assert.equal(manifest.capabilities.preToolUse, true);
        assert.equal(manifest.capabilities.commands, true);
        for (const rel of [
          '.cursor/rules/dev-coach.mdc',
          '.cursor/rules/qa-coach.mdc',
          '.cursor/commands/dc-init.md',
          '.cursor/agents/coach-manager.md',
          '.cursor/hooks.json',
          '.cursor/mcp.json',
        ]) {
          assert.ok(fs.existsSync(path.join(pkgDir, rel)), `cursor export missing ${rel}`);
        }
      } else if (hostId === 'codex') {
        assert.equal(manifest.capabilities.subagents, true);
        assert.equal(manifest.capabilities.subagentNestingDepth, 2);
        assert.equal(manifest.capabilities.commands, false);
        const tomlPath = path.join(pkgDir, '.codex/config.toml');
        assert.ok(fs.existsSync(tomlPath));
        const tomlText = readTextFile(tomlPath);
        assert.ok(tomlText.includes('[mcp_servers.dev-coach]'));
        const parsedToml = parseTomlViaPython(tomlPath, 'codex export config.toml');
        if (parsedToml) {
          assert.ok(parsedToml.mcp_servers && parsedToml.mcp_servers['dev-coach']);
        }
        assert.ok(fs.existsSync(path.join(pkgDir, '.codex/agents/coach-manager.toml')));
        assert.ok(fs.existsSync(path.join(pkgDir, 'skills/dc-init/agents/openai.yaml')));
      } else if (hostId === 'antigravity') {
        assert.equal(manifest.capabilities.commands, true);
        assert.equal(manifest.capabilities.hooks, false);
        for (const rel of [
          'GEMINI.md',
          '.agent/rules/dev-coach.md',
          '.agent/workflows/dc-init.md',
          'mcp_config.json',
        ]) {
          assert.ok(fs.existsSync(path.join(pkgDir, rel)), `antigravity export missing ${rel}`);
        }
        const mcpCfg = parseJsonStrict(readTextFile(path.join(pkgDir, 'mcp_config.json')), 'antigravity mcp_config.json');
        assert.ok(mcpCfg.mcpServers['dev-coach']);
      } else if (hostId === 'workbuddy') {
        for (const rel of ['workbuddy.plugin.json', 'mcp.json', 'hooks.json']) {
          assert.ok(fs.existsSync(path.join(pkgDir, rel)), `workbuddy export missing ${rel}`);
        }
        const wbJson = parseJsonStrict(readTextFile(path.join(pkgDir, 'workbuddy.plugin.json')), 'workbuddy.plugin.json');
        const hooksJson = parseJsonStrict(readTextFile(path.join(pkgDir, 'hooks.json')), 'workbuddy hooks.json');
        assert.equal(wbJson.host, 'workbuddy');
        assert.equal(hooksJson.advisory, true);
        assert.ok(hooksJson.fallbackGates.includes('mcp-pre-execution-gate'));
      } else if (hostId === 'deepseekharness') {
        assert.equal(manifest.capabilities.subagents, false);
        assert.equal(manifest.capabilities.subagentNestingDepth, 0);
        assert.equal(manifest.capabilities.hooks, false);
        const harness = parseJsonStrict(readTextFile(path.join(pkgDir, 'harness.json')), 'harness.json');
        assert.equal(harness.host, 'deepseekharness');
        assert.equal(harness.policy.fallbackMode, 'flat-fallback');
        assert.ok(harness.mcpServers['dev-coach']);
      } else if (hostId === 'hermes') {
        const hermes = parseJsonStrict(readTextFile(path.join(pkgDir, 'hermes.json')), 'hermes.json');
        assert.equal(hermes.host, 'hermes');
        assert.equal(hermes.capabilities.mcp, true);
        assert.ok(hermes.mcpServers['dev-coach']);
      }
    };

    for (const hostId of PRIMARY_TARGET_HOSTS) {
      assertExportedHostPkg(outAll, hostId);
    }

    // 2. Exported Cursor .cursor/hooks.json engine path regression (with & without --engine-root)
    const cursorHooksWithEngine = parseJsonStrict(
      readTextFile(path.join(outAll, 'cursor/.cursor/hooks.json')),
      'cursor/.cursor/hooks.json (with --engine-root)'
    );
    const expectedEngineSteward = `${engineDir.replace(/\\/g, '/')}/kit/tools/steward.mjs`;
    for (const ev of ['beforeShellExecution', 'afterFileEdit', 'stop']) {
      const cmd = cursorHooksWithEngine.hooks[ev][0].command;
      assert.ok(
        cmd.includes(expectedEngineSteward),
        `Cursor hooks.json (${ev}) must point to custom engineRoot steward.mjs, got: ${cmd}`
      );
      assert.equal(cmd.includes('.dev-coach/scripts/steward.mjs'), false);
    }

    const outCursorNoEngine = path.join(tmp, 'export-cursor-no-engine');
    await runNodeAsync(
      path.join(KIT_SOURCE_ROOT, 'kit/tools/export-plugin.mjs'),
      ['--host', 'cursor', '--out', outCursorNoEngine, '--json'],
      { cwd: KIT_SOURCE_ROOT, env }
    );
    const cursorHooksNoEngine = parseJsonStrict(
      readTextFile(path.join(outCursorNoEngine, '.cursor/hooks.json')),
      'cursor/.cursor/hooks.json (without --engine-root)'
    );
    for (const ev of ['beforeShellExecution', 'afterFileEdit', 'stop']) {
      const cmd = cursorHooksNoEngine.hooks[ev][0].command;
      assert.ok(
        cmd.includes('<DEV_COACH_ENGINE_ROOT>/kit/tools/steward.mjs'),
        `Cursor hooks.json (${ev}) without --engine-root must use <DEV_COACH_ENGINE_ROOT>/kit/tools/steward.mjs, got: ${cmd}`
      );
      assert.equal(cmd.includes('.dev-coach/scripts/steward.mjs'), false);
    }

    // 3. scripts/bootstrap.mjs --export <tmpDir> --agents all
    await runNodeAsync(
      path.join(KIT_SOURCE_ROOT, 'scripts/bootstrap.mjs'),
      ['--export', outBoot, '--agents', PRIMARY_TARGET_HOSTS.join(','), '--engine-root', engineDir],
      { cwd: KIT_SOURCE_ROOT, env }
    );
    for (const hostId of PRIMARY_TARGET_HOSTS) {
      assertExportedHostPkg(outBoot, hostId);
    }

    // 3. Reject exporting into KIT_SOURCE_ROOT itself
    await runNodeAsync(
      path.join(KIT_SOURCE_ROOT, 'kit/tools/export-plugin.mjs'),
      ['--host', 'cursor', '--out', path.join(KIT_SOURCE_ROOT, '.tmp-bad-export')],
      { cwd: KIT_SOURCE_ROOT, env, expectFailure: true }
    );
  });

  it('R3: Core SKILL.md files are host-agnostic and renderSkillForHost renders idempotent capability cheat sheets within slim limits', () => {
    const devSkillDirs = fs
      .readdirSync(path.join(KIT_SOURCE_ROOT, 'kit/skills'), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => ({ name: d.name, path: path.join(KIT_SOURCE_ROOT, 'kit/skills', d.name, 'SKILL.md') }));
    const qaSkillDirs = [
      {
        name: 'dc-ceshijiaofu',
        path: path.join(KIT_SOURCE_ROOT, 'qa-kit/skills/dc-ceshijiaofu/SKILL.md'),
      },
    ];
    const allCoreSkills = [...devSkillDirs, ...qaSkillDirs];
    assert.equal(allCoreSkills.length, 15, 'Expected 14 dev skills + 1 QA skill');

    const forbiddenPatterns = [
      { label: 'Cursor proper noun', re: /\bCursor\b/ },
      { label: 'Codex proper noun', re: /\bCodex\b/ },
      { label: 'ClaudeCode proper noun', re: /\bClaude\s*Code\b/i },
      { label: 'Antigravity proper noun', re: /\bAntigravity\b/ },
      { label: 'WorkBuddy proper noun', re: /\bWorkBuddy\b/ },
      { label: 'DeepSeek Harness proper noun', re: /\bDeepSeek\s*Harness\b/i },
      { label: 'Hermes proper noun', re: /\bHermes\b/ },
      { label: 'dot-dir .cursor', re: /\.cursor\b/ },
      { label: 'dot-dir .codex', re: /\.codex\b/ },
      { label: 'dot-dir .agent', re: /\.agent\b/ },
      { label: 'dot-dir .antigravity', re: /\.antigravity\b/ },
      { label: 'dot-dir .workbuddy', re: /\.workbuddy\b/ },
      { label: 'dot-dir .deepseek', re: /\.deepseek\b/ },
      { label: 'dot-dir .hermes', re: /\.hermes\b/ },
      { label: 'dot-dir .claude', re: /\.claude\b/ },
      { label: 'hardcoded $dc- prefix', re: /\$dc-/ },
      { label: 'hardcoded /dc- prefix', re: /\/dc-/ },
      { label: 'hardcoded max_depth', re: /\bmax_depth\b/ },
      { label: 'hardcoded Task 工具', re: /Task\s*工具/ },
    ];

    for (const skill of allCoreSkills) {
      const raw = readTextFile(skill.path);
      parseFrontmatter(raw);
      for (const { label, re } of forbiddenPatterns) {
        assert.equal(
          re.test(raw),
          false,
          `Core SKILL.md (${skill.name}) must not contain hardcoded host reference [${label}]`
        );
      }
    }

    // Capability-negotiated rendering across all 6 hosts
    const pairByPinyin = new Map(constantsMod.COMMAND_PAIRS.map((p) => [p.pinyin, p]));
    const hostExpectations = {
      cursor: ['Cursor 速查', '/dc-init', 'manager-nested(Task)', 'native(beforeShellExecution)'],
      codex: ['Codex CLI 速查', '$dc-init', 'manager-nested(max_depth=2)', 'native(notify)'],
      antigravity: ['Antigravity 速查', '.agent/workflows/', 'MCP pre-gate + Git pre-commit'],
      workbuddy: ['WorkBuddy 速查', 'manager-nested(subagent)', 'MCP pre-gate + Git pre-commit'],
      deepseekharness: ['DeepSeek Harness 速查', 'flat-fallback(depth=0)', '自然语言/MCP 触发', 'MCP pre-gate + Git pre-commit'],
      hermes: ['Hermes 速查', 'manager-nested(subagent)', 'MCP pre-gate + Git pre-commit'],
    };

    const dcInitRaw = readTextFile(path.join(KIT_SOURCE_ROOT, 'kit/skills/dc-init/SKILL.md'));
    for (const hostId of PRIMARY_TARGET_HOSTS) {
      const renderedOnce = hostRenderMod.renderSkillForHost(dcInitRaw, {
        hostId,
        skillName: 'dc-init',
        commandStyle: 'both',
        engineMode: 'global',
      });
      const renderedTwice = hostRenderMod.renderSkillForHost(renderedOnce, {
        hostId,
        skillName: 'dc-init',
        commandStyle: 'both',
        engineMode: 'global',
      });
      assert.equal(renderedTwice, renderedOnce, `renderSkillForHost must be idempotent for ${hostId}`);
      assert.ok(renderedOnce.includes('dev-coach(global)'), `${hostId}: global engineMode should appear in cheat sheet`);
      for (const token of hostExpectations[hostId]) {
        assert.ok(
          renderedOnce.includes(token),
          `${hostId}: expected cheat sheet token "${token}" in rendered dc-init`
        );
      }

      // Verify all SLIMMED_SKILLS_SET skills stay <= 110 lines and <= 10000 bytes after rendering
      for (const skill of allCoreSkills) {
        if (!SLIMMED_SKILLS_SET.has(skill.name)) continue;
        const raw = readTextFile(skill.path);
        const pair = pairByPinyin.get(skill.name) || null;
        const rendered = hostRenderMod.renderSkillForHost(raw, {
          hostId,
          skillName: pair ? pair.en : skill.name,
          pair,
          variant: pair ? 'en' : null,
          commandStyle: 'both',
          engineMode: 'global',
        });
        const lineCount = rendered.split(/\r?\n/).length;
        const byteCount = Buffer.byteLength(rendered, 'utf8');
        assert.ok(
          lineCount <= 110,
          `${hostId}/${skill.name}: rendered lineCount ${lineCount} > 110`
        );
        assert.ok(
          byteCount <= 10000,
          `${hostId}/${skill.name}: rendered byteCount ${byteCount} > 10000`
        );
      }
    }
  });
});
