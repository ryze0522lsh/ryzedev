import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SUPPORTED_AGENTS,
  EXPORT_TARGET_HOSTS,
  COMMAND_PAIRS,
  UNIFIED_INIT_COMMAND,
  VALID_COMMAND_STYLES,
  DEFAULT_COMMAND_STYLE,
  PROJECT_RULES_START_MARKER,
  PROJECT_RULES_END_MARKER,
  DEV_START_MARKER,
  DEV_END_MARKER,
  QA_START_MARKER,
  QA_END_MARKER,
  CLAU_WORD,
  CLAU_RULE_FILE,
  CLAU_LOCAL_RULE_FILE,
  WIND_WORD,
  CLINE_WORD,
  COPILOT_RULE_NAME,
} from '../lib/constants.mjs';
import {
  sha256Buffer,
  normalizePathSlashes as normalizeRel,
  readJsonSafe,
  buildProtectedPaths,
  listRelativeFilesSorted,
  pruneEmptyDirsUpTo,
  hasAgentsKitMarkers,
  stripAgentsBlocks,
  injectAgentsBlock,
} from '../lib/fs-git.mjs';
import {
  HOST_CAPABILITY_PROFILES,
  CHEAT_SHEET_SKILL_SET,
  getHostCapabilityProfile,
  renderSkillForHost,
  renderCommandForHost,
  renderOpenAiYamlForHost,
} from '../lib/host-render.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_SOURCE_ROOT = path.resolve(__dirname, '..', '..', '..');
const PAIR_BY_PINYIN = new Map(COMMAND_PAIRS.map((p) => [p.pinyin, p]));
const CLAUDE_DIR_NAME = `.${CLAU_WORD}`;

export function normalizeAdapterId(rawId) {
  const id = String(rawId || '').trim().toLowerCase();
  if (id === 'agents-generic') return 'agents';
  return id;
}

export function getActiveVariants(style) {
  const norm = typeof style === 'string' && VALID_COMMAND_STYLES.has(style.trim().toLowerCase())
    ? style.trim().toLowerCase()
    : DEFAULT_COMMAND_STYLE;
  if (norm === 'pinyin') return ['pinyin'];
  if (norm === 'en') return ['en'];
  return ['pinyin', 'en'];
}

export function resolveSourceRoot(ctx = {}) {
  const candidates = [
    ctx.sourceRoot,
    ctx.kitRoot,
    ctx.engineRoot,
    DEFAULT_SOURCE_ROOT,
  ].filter((c) => typeof c === 'string' && c.trim());

  for (const candidate of candidates) {
    const abs = path.resolve(candidate);
    if (fs.existsSync(path.join(abs, 'kit', 'skills'))) {
      return abs;
    }
  }
  return DEFAULT_SOURCE_ROOT;
}

export function readKitVersionFromRoot(sourceRoot) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'package.json'), 'utf8'));
    if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    // ignore
  }
  return '2.2.0';
}

function toForwardSlash(p) {
  return String(p || '').replace(/\\/g, '/');
}

function resolveMcpServerArgs(ctx = {}, { exportMode = false } = {}) {
  const engineRoot = ctx.engineRoot ? path.resolve(ctx.engineRoot) : null;
  if (exportMode) {
    const serverPath = engineRoot
      ? `${toForwardSlash(engineRoot)}/kit/tools/mcp-server.mjs`
      : '<DEV_COACH_ENGINE_ROOT>/kit/tools/mcp-server.mjs';
    return [serverPath, '--project', '.'];
  }
  if (ctx.engineMode === 'global' && engineRoot) {
    return [`${toForwardSlash(engineRoot)}/kit/tools/mcp-server.mjs`, '--project', '.'];
  }
  if (engineRoot) {
    return [`${toForwardSlash(engineRoot)}/kit/tools/mcp-server.mjs`, '--project', '.'];
  }
  return ['.dev-coach/scripts/mcp-server.mjs', '--project', '.'];
}

function resolveStewardScriptCmd(ctx = {}, agentId, eventFlag, eventValue, { exportMode = false } = {}) {
  const engineRoot = ctx.engineRoot ? path.resolve(ctx.engineRoot) : null;
  let scriptPath;
  if (exportMode) {
    scriptPath = engineRoot
      ? `"${toForwardSlash(engineRoot)}/kit/tools/steward.mjs"`
      : '"<DEV_COACH_ENGINE_ROOT>/kit/tools/steward.mjs"';
  } else {
    scriptPath =
      ctx.engineMode === 'global' && engineRoot
        ? `"${toForwardSlash(engineRoot)}/kit/tools/steward.mjs"`
        : '.dev-coach/scripts/steward.mjs';
  }
  return `node ${scriptPath} ${eventFlag} --agent ${agentId} ${eventValue}`.trim();
}

export function buildMcpConfigObject(ctx = {}, options = {}) {
  return {
    mcpServers: {
      'dev-coach': {
        command: 'node',
        args: resolveMcpServerArgs(ctx, options),
      },
    },
  };
}

function isKitGeneratedCodexNotifyLine(trimmedLine) {
  const m = /^notify\s*=\s*(\[[\s\S]*\])\s*(?:#.*)?$/.exec(trimmedLine);
  if (!m) return false;
  try {
    const parsed = JSON.parse(m[1]);
    return (
      Array.isArray(parsed) &&
      parsed.length === 5 &&
      parsed[0] === 'node' &&
      typeof parsed[1] === 'string' &&
      parsed[1].replace(/\\/g, '/').endsWith('steward.mjs') &&
      parsed[2] === 'emit' &&
      parsed[3] === '--agent' &&
      parsed[4] === 'codex'
    );
  } catch {
    return false;
  }
}

function isKitGeneratedCodexMcpKey(trimmedLine) {
  const cmdMatch = /^command\s*=\s*"([^"]+)"\s*(?:#.*)?$/.exec(trimmedLine);
  if (cmdMatch) {
    return cmdMatch[1] === 'node';
  }
  const argsMatch = /^args\s*=\s*(\[[\s\S]*\])\s*(?:#.*)?$/.exec(trimmedLine);
  if (argsMatch) {
    try {
      const parsed = JSON.parse(argsMatch[1]);
      return (
        Array.isArray(parsed) &&
        parsed.length >= 1 &&
        typeof parsed[0] === 'string' &&
        parsed[0].replace(/\\/g, '/').endsWith('mcp-server.mjs')
      );
    } catch {
      return false;
    }
  }
  return false;
}

export function isDefaultKitCodexConfig(content) {
  if (!content.includes('multi_agent_v2 = true') || !content.includes('agents/coach-manager.toml')) {
    return false;
  }
  const allowedSections = new Set([
    'features',
    'agents',
    'agents.coach-manager',
    'agents.coach-explorer',
    'agents.coach-worker',
    'agents.coach-verifier',
    'mcp_servers.dev-coach',
  ]);
  const lines = String(content).split(/\r?\n/);
  let currentSection = '';
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const secMatch = /^\[([^\]]+)\]\s*(?:#.*)?$/.exec(trimmed);
    if (secMatch) {
      currentSection = secMatch[1].trim();
      if (!allowedSections.has(currentSection)) {
        return false;
      }
      continue;
    }
    if (!currentSection) {
      const keyMatch = /^([a-zA-Z0-9_]+)\s*=/.exec(trimmed);
      if (!keyMatch) return false;
      if (keyMatch[1] === 'notify') {
        if (!isKitGeneratedCodexNotifyLine(trimmed)) {
          return false;
        }
        continue;
      }
      if (keyMatch[1] !== 'approval_policy' && keyMatch[1] !== 'sandbox_mode') {
        return false;
      }
    } else if (currentSection === 'mcp_servers.dev-coach') {
      if (!isKitGeneratedCodexMcpKey(trimmed)) {
        return false;
      }
    }
  }
  return true;
}

export function renderCodexConfigToml(rawToml, ctx = {}, options = {}) {
  let text = String(rawToml || '');
  const includeMcp = Boolean(options.includeMcp || ctx.engineMode === 'global' || ctx.includeMcp);
  const engineRoot = ctx.engineRoot ? path.resolve(ctx.engineRoot) : null;

  if (ctx.engineMode === 'global' && engineRoot) {
    const stewardPath = `${toForwardSlash(engineRoot)}/kit/tools/steward.mjs`;
    const notifyLine = `notify = ["node", "${stewardPath}", "emit", "--agent", "codex"]`;
    if (!/^\s*notify\s*=/m.test(text)) {
      text = `${notifyLine}\n\n${text}`;
    }
  }

  if (includeMcp && !/^\[mcp_servers\.dev-coach\]/m.test(text)) {
    const args = resolveMcpServerArgs(ctx, { exportMode: Boolean(options.exportMode) });
    const argsLiteral = args.map((a) => JSON.stringify(a)).join(', ');
    text = [
      text.trimEnd(),
      '',
      '[mcp_servers.dev-coach]',
      'command = "node"',
      `args = [${argsLiteral}]`,
      '',
    ].join('\n');
  }
  return text.endsWith('\n') ? text : `${text}\n`;
}

function buildHostRuleDocument(hostId, devEntry, qaEntry, modules = ['dev', 'qa']) {
  const profile = getHostCapabilityProfile(hostId);
  const modSet = new Set(Array.isArray(modules) && modules.length > 0 ? modules : ['dev', 'qa']);
  const sections = [
    `# Dev Coach 规则（${profile.displayName} 适配）`,
    '',
    '> 规则优先级：项目根目录 `AGENTS.md` 顶部的 `<!-- project-rules:start -->` 项目自身规则永远最高，其次遵守本通用守则。',
    '',
    `- 宿主标识：\`${profile.hostId}\``,
    `- 子分身能力：\`${profile.subagentMechanism}\`（\`depth=${profile.subagentNestingDepth}\`）`,
    `- 门禁层：${profile.supportsNativeHooks ? `Native Hooks (${profile.hookKind}) + ` : ''}MCP Pre-Execution Gate + Git pre-commit`,
    `- 技能目录：\`${profile.paths.skillsDir || '.agents/skills'}\``,
    '',
  ];
  if (modSet.has('dev') && devEntry) {
    sections.push(devEntry.trim(), '');
  }
  if (modSet.has('qa') && qaEntry) {
    sections.push(qaEntry.trim(), '');
  }
  return sections.join('\n');
}

function buildExportAgentsDocument(devEntry, qaEntry, modules = ['dev', 'qa']) {
  const modSet = new Set(Array.isArray(modules) && modules.length > 0 ? modules : ['dev', 'qa']);
  const parts = [
    '# Dev Coach & QA Coach Agent Instructions',
    '',
  ];
  if (modSet.has('dev') && devEntry) {
    parts.push(DEV_START_MARKER, devEntry.trimEnd(), DEV_END_MARKER, '');
  }
  if (modSet.has('qa') && qaEntry) {
    parts.push(QA_START_MARKER, qaEntry.trimEnd(), QA_END_MARKER, '');
  }
  return parts.join('\n');
}

function buildGeminiEntryDocument(devEntry, qaEntry, modules = ['dev', 'qa']) {
  const modSet = new Set(Array.isArray(modules) && modules.length > 0 ? modules : ['dev', 'qa']);
  const parts = [
    '# Gemini / Antigravity Workspace Instructions',
    '',
    '> 与 `AGENTS.md` 及 `.agent/rules/dev-coach.md` 保持一致；项目自身规则优先级最高。',
    '',
  ];
  if (modSet.has('dev') && devEntry) {
    parts.push(DEV_START_MARKER, devEntry.trimEnd(), DEV_END_MARKER, '');
  }
  if (modSet.has('qa') && qaEntry) {
    parts.push(QA_START_MARKER, qaEntry.trimEnd(), QA_END_MARKER, '');
  }
  return parts.join('\n');
}

function writeManagedTextFile(targetRoot, relPath, content, manifest, options = {}) {
  const norm = normalizeRel(relPath);
  if (options.protectedPaths && options.protectedPaths.has(norm)) {
    return false;
  }
  const fullPath = path.join(targetRoot, ...norm.split('/'));
  const existed = fs.existsSync(fullPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  if (manifest) {
    manifest[norm] = sha256Buffer(Buffer.from(content, 'utf8'));
  }
  if (!existed && options.createdFiles) {
    if (options.createdFiles instanceof Set) {
      options.createdFiles.add(norm);
    } else if (Array.isArray(options.createdFiles) && !options.createdFiles.includes(norm)) {
      options.createdFiles.push(norm);
    }
  }
  return true;
}

function copyManagedFile(srcPath, targetRoot, relPath, manifest, options = {}) {
  const norm = normalizeRel(relPath);
  if (options.protectedPaths && options.protectedPaths.has(norm)) {
    return false;
  }
  const content = fs.readFileSync(srcPath);
  const fullPath = path.join(targetRoot, ...norm.split('/'));
  const existed = fs.existsSync(fullPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content);
  if (manifest) {
    manifest[norm] = sha256Buffer(content);
  }
  if (!existed && options.createdFiles) {
    if (options.createdFiles instanceof Set) {
      options.createdFiles.add(norm);
    } else if (Array.isArray(options.createdFiles) && !options.createdFiles.includes(norm)) {
      options.createdFiles.push(norm);
    }
  }
  return true;
}

function copyIfMissingFile(srcPath, targetRoot, relPath, transformFn, options = {}) {
  const norm = normalizeRel(relPath);
  const destPath = path.join(targetRoot, ...norm.split('/'));
  if ((options.protectedPaths && options.protectedPaths.has(norm)) || fs.existsSync(destPath)) {
    return false;
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  if (transformFn) {
    const raw = fs.readFileSync(srcPath, 'utf8');
    fs.writeFileSync(destPath, transformFn(raw), 'utf8');
  } else {
    fs.copyFileSync(srcPath, destPath);
  }
  if (options.createdFiles) {
    if (options.createdFiles instanceof Set) {
      options.createdFiles.add(norm);
    } else if (Array.isArray(options.createdFiles) && !options.createdFiles.includes(norm)) {
      options.createdFiles.push(norm);
    }
  }
  return true;
}

function deploySkillsForHost(skillsSrcDir, targetRoot, destSkillsRelDir, hostId, manifest, options = {}) {
  if (!fs.existsSync(skillsSrcDir)) return [];
  const commandStyle = options.commandStyle || DEFAULT_COMMAND_STYLE;
  const engineMode = options.engineMode || 'full';
  const variants = getActiveVariants(commandStyle);
  const isCodexDest = normalizeRel(destSkillsRelDir).startsWith('.codex/') || Boolean(options.includeOpenAiYaml);
  const writtenFiles = [];

  const skillDirs = fs
    .readdirSync(skillsSrcDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const dir of skillDirs) {
    const srcSkillDir = path.join(skillsSrcDir, dir.name);
    const srcSkillFile = path.join(srcSkillDir, 'SKILL.md');
    if (!fs.existsSync(srcSkillFile)) continue;

    const pair = PAIR_BY_PINYIN.get(dir.name) || null;
    const targetNames = pair
      ? variants.map((v) => ({ variant: v, name: pair[v] }))
      : [{ variant: null, name: dir.name }];

    const rawSkill = fs.readFileSync(srcSkillFile, 'utf8');
    for (const { variant, name } of targetNames) {
      const rendered = renderSkillForHost(rawSkill, {
        hostId,
        skillName: name,
        pair,
        variant,
        commandStyle,
        engineMode,
      });
      const rel = normalizeRel(path.posix.join(normalizeRel(destSkillsRelDir), name, 'SKILL.md'));
      if (writeManagedTextFile(targetRoot, rel, rendered, manifest, options)) {
        writtenFiles.push(rel);
      }
    }

    const srcRefsDir = path.join(srcSkillDir, 'references');
    const refFiles = listRelativeFilesSorted(srcRefsDir).filter((r) => r.toLowerCase().endsWith('.md'));
    for (const refRel of refFiles) {
      const srcRefFile = path.join(srcRefsDir, refRel);
      for (const { name } of targetNames) {
        const destRefRel = normalizeRel(path.posix.join(normalizeRel(destSkillsRelDir), name, 'references', refRel));
        if (copyManagedFile(srcRefFile, targetRoot, destRefRel, manifest, options)) {
          writtenFiles.push(destRefRel);
        }
      }
    }

    if (isCodexDest) {
      const srcYamlFile = path.join(srcSkillDir, 'agents', 'openai.yaml');
      if (fs.existsSync(srcYamlFile)) {
        const rawYaml = fs.readFileSync(srcYamlFile, 'utf8');
        for (const { variant, name } of targetNames) {
          const renderedYaml = pair
            ? renderOpenAiYamlForHost(rawYaml, pair, variant)
            : rawYaml;
          const destYamlRel = normalizeRel(
            path.posix.join(normalizeRel(destSkillsRelDir), name, 'agents', 'openai.yaml')
          );
          if (writeManagedTextFile(targetRoot, destYamlRel, renderedYaml, manifest, options)) {
            writtenFiles.push(destYamlRel);
          }
        }
      }
    }
  }
  return writtenFiles;
}

function deployCommandsForHost(
  commandsSrcDir,
  targetRoot,
  destCommandsRelDir,
  hostId,
  skillsRelDir,
  manifest,
  options = {}
) {
  if (!fs.existsSync(commandsSrcDir)) return [];
  const commandStyle = options.commandStyle || DEFAULT_COMMAND_STYLE;
  const variants = getActiveVariants(commandStyle);
  const writtenFiles = [];
  const files = fs
    .readdirSync(commandsSrcDir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.md'))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const file of files) {
    const baseName = file.name.replace(/\.md$/i, '');
    const pair = PAIR_BY_PINYIN.get(baseName) || null;
    const srcFile = path.join(commandsSrcDir, file.name);
    const raw = fs.readFileSync(srcFile, 'utf8');

    if (pair) {
      for (const variant of variants) {
        const targetName = pair[variant];
        const rendered = renderCommandForHost(raw, {
          hostId,
          pair,
          variant,
          skillsRelDir,
        });
        const rel = normalizeRel(path.posix.join(normalizeRel(destCommandsRelDir), `${targetName}.md`));
        if (writeManagedTextFile(targetRoot, rel, rendered, manifest, options)) {
          writtenFiles.push(rel);
        }
      }
    } else {
      const rendered = renderCommandForHost(raw, {
        hostId,
        pair: null,
        variant: null,
        skillsRelDir,
      });
      const rel = normalizeRel(path.posix.join(normalizeRel(destCommandsRelDir), file.name));
      if (writeManagedTextFile(targetRoot, rel, rendered, manifest, options)) {
        writtenFiles.push(rel);
      }
    }
  }
  return writtenFiles;
}

function deploySubagentsForHost(agentsSrcDir, targetRoot, destAgentsRelDir, ext, manifest, options = {}) {
  if (!fs.existsSync(agentsSrcDir)) return [];
  const writtenFiles = [];
  const files = fs
    .readdirSync(agentsSrcDir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.toLowerCase().endsWith(ext))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const file of files) {
    const rel = normalizeRel(path.posix.join(normalizeRel(destAgentsRelDir), file.name));
    if (copyManagedFile(path.join(agentsSrcDir, file.name), targetRoot, rel, manifest, options)) {
      writtenFiles.push(rel);
    }
  }
  return writtenFiles;
}

function readKitRuleTemplates(sourceRoot) {
  const devEntryPath = path.join(sourceRoot, 'kit', 'rules', 'agents-entry.md');
  const qaEntryPath = path.join(sourceRoot, 'qa-kit', 'rules', 'qa-agents-entry.md');
  const devEntry = fs.existsSync(devEntryPath) ? fs.readFileSync(devEntryPath, 'utf8') : '';
  const qaEntry = fs.existsSync(qaEntryPath) ? fs.readFileSync(qaEntryPath, 'utf8') : '';
  return { devEntry, qaEntry };
}

function configureCursorHooksForDeploy(targetRoot, manifest, ctx, trackOpts) {
  if (trackOpts.protectedPaths && trackOpts.protectedPaths.has('.cursor/hooks.json')) {
    return;
  }
  const cursorHooksRel = '.cursor/hooks.json';
  const cursorHooksPath = path.join(targetRoot, '.cursor', 'hooks.json');
  const hooksExistedBefore = fs.existsSync(cursorHooksPath);
  let prevManifestOwnedHooks = false;
  if (hooksExistedBefore) {
    const prevManifest = readJsonSafe(path.join(targetRoot, '.dev-coach', 'manifest.json'));
    prevManifestOwnedHooks = Boolean(
      prevManifest &&
      prevManifest.files &&
      Object.prototype.hasOwnProperty.call(prevManifest.files, cursorHooksRel)
    );
  }

  const events = ['beforeShellExecution', 'afterFileEdit', 'stop'];
  const existing = readJsonSafe(cursorHooksPath) || {};
  const next = {
    version: typeof existing.version === 'number' ? existing.version : 1,
    ...existing,
    hooks:
      existing.hooks && typeof existing.hooks === 'object' && !Array.isArray(existing.hooks)
        ? { ...existing.hooks }
        : {},
  };

  for (const ev of events) {
    const cmd = resolveStewardScriptCmd(ctx, 'cursor', 'hook', `--event ${ev}`);
    const curArr = Array.isArray(next.hooks[ev]) ? next.hooks[ev].slice() : [];
    const idx = curArr.findIndex(
      (entry) => entry && typeof entry.command === 'string' && entry.command.includes('steward.mjs') && entry.command.includes(ev)
    );
    if (idx === -1) {
      curArr.push({ command: cmd });
    } else if (curArr[idx].command !== cmd) {
      curArr[idx] = { ...curArr[idx], command: cmd };
    }
    next.hooks[ev] = curArr;
  }

  fs.mkdirSync(path.dirname(cursorHooksPath), { recursive: true });
  const serialized = JSON.stringify(next, null, 2) + '\n';
  fs.writeFileSync(cursorHooksPath, serialized, 'utf8');

  if (manifest) {
    const hash = sha256Buffer(Buffer.from(serialized, 'utf8'));
    if (!hooksExistedBefore || prevManifestOwnedHooks) {
      manifest[cursorHooksRel] = hash;
    } else {
      manifest['.cursor/hooks.json#dev-coach'] = hash;
    }
  }
  if (!hooksExistedBefore && trackOpts.createdFiles) {
    if (trackOpts.createdFiles instanceof Set) {
      trackOpts.createdFiles.add(cursorHooksRel);
    } else if (Array.isArray(trackOpts.createdFiles) && !trackOpts.createdFiles.includes(cursorHooksRel)) {
      trackOpts.createdFiles.push(cursorHooksRel);
    }
  }
}

export async function deployAdapter(adapterId, ctx = {}) {
  const id = normalizeAdapterId(adapterId);
  if (!SUPPORTED_AGENTS.has(id)) {
    throw new Error(`不支持的适配器类型: ${adapterId}`);
  }
  const targetRoot = path.resolve(ctx.targetRoot || ctx.target || ctx.workspaceRoot || process.cwd());
  const sourceRoot = resolveSourceRoot(ctx);
  const kitDir = path.join(sourceRoot, 'kit');
  const qaKitDir = path.join(sourceRoot, 'qa-kit');
  const mode = String(ctx.mode || 'managed').trim().toLowerCase();
  const commandStyle = ctx.commandStyle || DEFAULT_COMMAND_STYLE;
  const engineMode = ctx.engineMode === 'global' ? 'global' : 'full';
  const modules = Array.isArray(ctx.modules) && ctx.modules.length > 0 ? ctx.modules : ['dev', 'qa'];
  const modSet = new Set(modules);
  const manifest = ctx.manifest && typeof ctx.manifest === 'object' ? ctx.manifest : {};
  const createdFiles = ctx.createdFiles || new Set();
  const protectedPaths = ctx.protectedPaths instanceof Set
    ? ctx.protectedPaths
    : new Set(Array.isArray(ctx.protectedPaths) ? ctx.protectedPaths.map(normalizeRel) : []);
  const trackOpts = {
    protectedPaths,
    createdFiles,
    commandStyle,
    engineMode,
  };
  const { devEntry, qaEntry } = readKitRuleTemplates(sourceRoot);
  const kitVersion = readKitVersionFromRoot(sourceRoot);

  if (id === 'cursor') {
    if (modSet.has('dev')) {
      copyManagedFile(
        path.join(kitDir, 'rules', 'cursor-rule.mdc'),
        targetRoot,
        '.cursor/rules/dev-coach.mdc',
        manifest,
        trackOpts
      );
      deployCommandsForHost(
        path.join(kitDir, 'commands'),
        targetRoot,
        '.cursor/commands',
        'cursor',
        '.cursor/skills',
        manifest,
        trackOpts
      );
      deploySkillsForHost(
        path.join(kitDir, 'skills'),
        targetRoot,
        '.cursor/skills',
        'cursor',
        manifest,
        trackOpts
      );
      deploySubagentsForHost(
        path.join(kitDir, 'agents', 'cursor'),
        targetRoot,
        '.cursor/agents',
        '.md',
        manifest,
        trackOpts
      );
      configureCursorHooksForDeploy(targetRoot, manifest, ctx, trackOpts);
    }
    if (modSet.has('qa')) {
      copyManagedFile(
        path.join(qaKitDir, 'rules', 'qa-cursor-rule.mdc'),
        targetRoot,
        '.cursor/rules/qa-coach.mdc',
        manifest,
        trackOpts
      );
      deployCommandsForHost(
        path.join(qaKitDir, 'commands'),
        targetRoot,
        '.cursor/commands',
        'cursor',
        '.cursor/skills',
        manifest,
        trackOpts
      );
      deploySkillsForHost(
        path.join(qaKitDir, 'skills'),
        targetRoot,
        '.cursor/skills',
        'cursor',
        manifest,
        trackOpts
      );
    }
    if (engineMode === 'global' || ctx.includeMcp) {
      writeManagedTextFile(
        targetRoot,
        '.cursor/mcp.json',
        JSON.stringify(buildMcpConfigObject(ctx), null, 2) + '\n',
        manifest,
        trackOpts
      );
    }
  } else if (id === 'codex') {
    if (modSet.has('dev')) {
      deploySkillsForHost(
        path.join(kitDir, 'skills'),
        targetRoot,
        '.codex/skills',
        'codex',
        manifest,
        trackOpts
      );
      deploySubagentsForHost(
        path.join(kitDir, 'agents', 'codex'),
        targetRoot,
        '.codex/agents',
        '.toml',
        manifest,
        trackOpts
      );
      copyIfMissingFile(
        path.join(kitDir, 'adapters', 'codex-config.toml'),
        targetRoot,
        '.codex/config.toml',
        (raw) => renderCodexConfigToml(raw, ctx, { includeMcp: engineMode === 'global' || Boolean(ctx.includeMcp) }),
        trackOpts
      );
    }
    if (modSet.has('qa')) {
      deploySkillsForHost(
        path.join(qaKitDir, 'skills'),
        targetRoot,
        '.codex/skills',
        'codex',
        manifest,
        trackOpts
      );
    }
  } else if (id === 'agents') {
    if (modSet.has('dev')) {
      deploySkillsForHost(
        path.join(kitDir, 'skills'),
        targetRoot,
        '.agents/skills',
        'agents',
        manifest,
        trackOpts
      );
    }
    if (modSet.has('qa')) {
      deploySkillsForHost(
        path.join(qaKitDir, 'skills'),
        targetRoot,
        '.agents/skills',
        'agents',
        manifest,
        trackOpts
      );
    }
  } else if (id === 'claudecode') {
    if (mode === 'managed' && !protectedPaths.has(CLAU_RULE_FILE)) {
      const claudeRulePath = path.join(targetRoot, CLAU_RULE_FILE);
      const claudeExistedBefore = fs.existsSync(claudeRulePath);
      if (claudeExistedBefore) {
        const backupClaudePath = path.join(targetRoot, '.dev-coach', 'backups', `${CLAU_RULE_FILE}.orig`);
        if (!fs.existsSync(backupClaudePath)) {
          const currentClaude = fs.readFileSync(claudeRulePath, 'utf8');
          if (!hasAgentsKitMarkers(currentClaude)) {
            fs.mkdirSync(path.dirname(backupClaudePath), { recursive: true });
            fs.copyFileSync(claudeRulePath, backupClaudePath);
          }
        }
      }
      if (modSet.has('dev')) {
        injectAgentsBlock(
          targetRoot,
          DEV_START_MARKER,
          DEV_END_MARKER,
          devEntry,
          `${CLAU_RULE_FILE}#dev-coach`,
          manifest,
          { targetFile: CLAU_RULE_FILE }
        );
      }
      if (modSet.has('qa')) {
        injectAgentsBlock(
          targetRoot,
          QA_START_MARKER,
          QA_END_MARKER,
          qaEntry,
          `${CLAU_RULE_FILE}#qa-coach`,
          manifest,
          { targetFile: CLAU_RULE_FILE }
        );
      }
      if (!claudeExistedBefore) {
        if (createdFiles instanceof Set) createdFiles.add(CLAU_RULE_FILE);
        else if (Array.isArray(createdFiles) && !createdFiles.includes(CLAU_RULE_FILE)) createdFiles.push(CLAU_RULE_FILE);
      }
    }
    if (ctx.configureHooks) {
      const { configureClaudeCodeHooks } = await import('./claudecode.mjs');
      configureClaudeCodeHooks(targetRoot, { local: true });
    }
  } else if (id === 'antigravity') {
    writeManagedTextFile(
      targetRoot,
      '.agent/rules/dev-coach.md',
      buildHostRuleDocument('antigravity', devEntry, qaEntry, modules),
      manifest,
      trackOpts
    );
    if (modSet.has('dev')) {
      deployCommandsForHost(
        path.join(kitDir, 'commands'),
        targetRoot,
        '.agent/workflows',
        'antigravity',
        '.agent/skills',
        manifest,
        trackOpts
      );
      deploySkillsForHost(
        path.join(kitDir, 'skills'),
        targetRoot,
        '.agent/skills',
        'antigravity',
        manifest,
        trackOpts
      );
    }
    if (modSet.has('qa')) {
      deployCommandsForHost(
        path.join(qaKitDir, 'commands'),
        targetRoot,
        '.agent/workflows',
        'antigravity',
        '.agent/skills',
        manifest,
        trackOpts
      );
      deploySkillsForHost(
        path.join(qaKitDir, 'skills'),
        targetRoot,
        '.agent/skills',
        'antigravity',
        manifest,
        trackOpts
      );
    }
    writeManagedTextFile(
      targetRoot,
      '.antigravity/mcp.json',
      JSON.stringify(buildMcpConfigObject(ctx), null, 2) + '\n',
      manifest,
      trackOpts
    );
    if (mode === 'managed' && ctx.withGeminiMd === true && !protectedPaths.has('GEMINI.md')) {
      const geminiPath = path.join(targetRoot, 'GEMINI.md');
      const geminiExisted = fs.existsSync(geminiPath);
      if (geminiExisted) {
        const backupGeminiPath = path.join(targetRoot, '.dev-coach', 'backups', 'GEMINI.md.orig');
        if (!fs.existsSync(backupGeminiPath)) {
          const currentGemini = fs.readFileSync(geminiPath, 'utf8');
          if (!hasAgentsKitMarkers(currentGemini)) {
            fs.mkdirSync(path.dirname(backupGeminiPath), { recursive: true });
            fs.copyFileSync(geminiPath, backupGeminiPath);
          }
        }
      }
      if (modSet.has('dev')) {
        injectAgentsBlock(
          targetRoot,
          DEV_START_MARKER,
          DEV_END_MARKER,
          devEntry,
          'GEMINI.md#dev-coach',
          manifest,
          { targetFile: 'GEMINI.md' }
        );
      }
      if (modSet.has('qa')) {
        injectAgentsBlock(
          targetRoot,
          QA_START_MARKER,
          QA_END_MARKER,
          qaEntry,
          'GEMINI.md#qa-coach',
          manifest,
          { targetFile: 'GEMINI.md' }
        );
      }
      if (!geminiExisted) {
        if (createdFiles instanceof Set) createdFiles.add('GEMINI.md');
        else if (Array.isArray(createdFiles) && !createdFiles.includes('GEMINI.md')) createdFiles.push('GEMINI.md');
      }
    }
  } else if (id === 'workbuddy') {
    writeManagedTextFile(
      targetRoot,
      '.workbuddy/rules/dev-coach.md',
      buildHostRuleDocument('workbuddy', devEntry, qaEntry, modules),
      manifest,
      trackOpts
    );
    if (modSet.has('dev')) {
      deploySkillsForHost(
        path.join(kitDir, 'skills'),
        targetRoot,
        '.workbuddy/skills',
        'workbuddy',
        manifest,
        trackOpts
      );
    }
    if (modSet.has('qa')) {
      deploySkillsForHost(
        path.join(qaKitDir, 'skills'),
        targetRoot,
        '.workbuddy/skills',
        'workbuddy',
        manifest,
        trackOpts
      );
    }
    writeManagedTextFile(
      targetRoot,
      '.workbuddy/mcp.json',
      JSON.stringify(buildMcpConfigObject(ctx), null, 2) + '\n',
      manifest,
      trackOpts
    );
  } else if (id === 'deepseekharness') {
    writeManagedTextFile(
      targetRoot,
      '.deepseek/rules/dev-coach.md',
      buildHostRuleDocument('deepseekharness', devEntry, qaEntry, modules),
      manifest,
      trackOpts
    );
    if (modSet.has('dev')) {
      deploySkillsForHost(
        path.join(kitDir, 'skills'),
        targetRoot,
        '.deepseek/skills',
        'deepseekharness',
        manifest,
        trackOpts
      );
    }
    if (modSet.has('qa')) {
      deploySkillsForHost(
        path.join(qaKitDir, 'skills'),
        targetRoot,
        '.deepseek/skills',
        'deepseekharness',
        manifest,
        trackOpts
      );
    }
    const harnessPayload = {
      schemaVersion: 1,
      name: 'dev-coach-deepseekharness',
      version: kitVersion,
      host: 'deepseekharness',
      policy: {
        subagents: false,
        subagentNestingDepth: 0,
        fallbackMode: 'flat-fallback',
        nativeHooks: false,
        preToolUse: false,
        hardGates: ['mcp-pre-execution-gate', 'git-pre-commit'],
      },
      rules: ['.deepseek/rules/dev-coach.md'],
      skillsDir: '.deepseek/skills',
      ...buildMcpConfigObject(ctx),
    };
    writeManagedTextFile(
      targetRoot,
      '.deepseek/harness.json',
      JSON.stringify(harnessPayload, null, 2) + '\n',
      manifest,
      trackOpts
    );
  } else if (id === 'hermes') {
    writeManagedTextFile(
      targetRoot,
      '.hermes/rules/dev-coach.md',
      buildHostRuleDocument('hermes', devEntry, qaEntry, modules),
      manifest,
      trackOpts
    );
    if (modSet.has('dev')) {
      deploySkillsForHost(
        path.join(kitDir, 'skills'),
        targetRoot,
        '.hermes/skills',
        'hermes',
        manifest,
        trackOpts
      );
    }
    if (modSet.has('qa')) {
      deploySkillsForHost(
        path.join(qaKitDir, 'skills'),
        targetRoot,
        '.hermes/skills',
        'hermes',
        manifest,
        trackOpts
      );
    }
    const hermesPayload = {
      schemaVersion: 1,
      name: 'dev-coach-hermes',
      version: kitVersion,
      host: 'hermes',
      capabilities: {
        commands: true,
        subagents: true,
        subagentNestingDepth: 1,
        nativeHooks: false,
        preToolUse: false,
        mcp: true,
      },
      rules: ['.hermes/rules/dev-coach.md'],
      skillsDir: '.hermes/skills',
      ...buildMcpConfigObject(ctx),
    };
    writeManagedTextFile(
      targetRoot,
      '.hermes/hermes.json',
      JSON.stringify(hermesPayload, null, 2) + '\n',
      manifest,
      trackOpts
    );
  } else if (id === 'windsurfide') {
    const dir = `.${WIND_WORD}/rules`;
    writeManagedTextFile(
      targetRoot,
      `${dir}/dev-coach.md`,
      buildHostRuleDocument('windsurfide', devEntry, qaEntry, modules),
      manifest,
      trackOpts
    );
    if (modSet.has('dev')) {
      deploySkillsForHost(path.join(kitDir, 'skills'), targetRoot, '.agents/skills', 'windsurfide', manifest, trackOpts);
    }
    if (modSet.has('qa')) {
      deploySkillsForHost(path.join(qaKitDir, 'skills'), targetRoot, '.agents/skills', 'windsurfide', manifest, trackOpts);
    }
  } else if (id === 'clineext') {
    const ruleFile = `.${CLINE_WORD}rules`;
    copyIfMissingFile(
      path.join(kitDir, 'rules', 'agents-entry.md'),
      targetRoot,
      ruleFile,
      () => buildHostRuleDocument('clineext', devEntry, qaEntry, modules),
      trackOpts
    );
    if (modSet.has('dev')) {
      deploySkillsForHost(path.join(kitDir, 'skills'), targetRoot, '.agents/skills', 'clineext', manifest, trackOpts);
    }
    if (modSet.has('qa')) {
      deploySkillsForHost(path.join(qaKitDir, 'skills'), targetRoot, '.agents/skills', 'clineext', manifest, trackOpts);
    }
  } else if (id === 'copilotcli') {
    writeManagedTextFile(
      targetRoot,
      `.github/${COPILOT_RULE_NAME}`,
      buildHostRuleDocument('copilotcli', devEntry, qaEntry, modules),
      manifest,
      trackOpts
    );
    if (modSet.has('dev')) {
      deploySkillsForHost(path.join(kitDir, 'skills'), targetRoot, '.agents/skills', 'copilotcli', manifest, trackOpts);
    }
    if (modSet.has('qa')) {
      deploySkillsForHost(path.join(qaKitDir, 'skills'), targetRoot, '.agents/skills', 'copilotcli', manifest, trackOpts);
    }
  } else if (id === 'opencodecli') {
    if (modSet.has('dev')) {
      deploySkillsForHost(path.join(kitDir, 'skills'), targetRoot, '.agents/skills', 'opencodecli', manifest, trackOpts);
    }
    if (modSet.has('qa')) {
      deploySkillsForHost(path.join(qaKitDir, 'skills'), targetRoot, '.agents/skills', 'opencodecli', manifest, trackOpts);
    }
    copyIfMissingFile(
      path.join(kitDir, 'rules', 'agents-entry.md'),
      targetRoot,
      'opencode.json',
      () => JSON.stringify(buildMcpConfigObject(ctx), null, 2) + '\n',
      trackOpts
    );
  }

  return {
    ok: true,
    adapterId: id,
    targetRoot,
    manifest,
    createdFiles: createdFiles instanceof Set ? [...createdFiles].sort() : createdFiles,
  };
}

export async function deploySelectedAdapters(ctx = {}) {
  const adapters = Array.isArray(ctx.adapters) && ctx.adapters.length > 0
    ? [...new Set(ctx.adapters.map(normalizeAdapterId).filter((a) => SUPPORTED_AGENTS.has(a)))]
    : ['cursor', 'codex'];
  const manifest = ctx.manifest && typeof ctx.manifest === 'object' ? ctx.manifest : {};
  const createdFiles = ctx.createdFiles instanceof Set
    ? ctx.createdFiles
    : new Set(Array.isArray(ctx.createdFiles) ? ctx.createdFiles.map(normalizeRel) : []);

  for (const adapterId of adapters) {
    await deployAdapter(adapterId, {
      ...ctx,
      manifest,
      createdFiles,
    });
  }

  return {
    ok: true,
    adapters,
    manifest,
    createdFiles: [...createdFiles].sort(),
  };
}

export function adapterOwnedPrefixes(adapterId) {
  switch (normalizeAdapterId(adapterId)) {
    case 'cursor':
      return ['.cursor/'];
    case 'codex':
      return ['.codex/'];
    case 'agents':
      return ['.agents/'];
    case 'claudecode':
      return [`${CLAUDE_DIR_NAME}/`];
    case 'antigravity':
      return ['.agent/', '.antigravity/'];
    case 'workbuddy':
      return ['.workbuddy/'];
    case 'deepseekharness':
      return ['.deepseek/'];
    case 'hermes':
      return ['.hermes/'];
    case 'windsurfide':
      return [`.${WIND_WORD}/`];
    case 'clineext':
      return [`.${CLINE_WORD}/`];
    case 'copilotcli':
      return [`.github/${COPILOT_RULE_NAME}`, '.github/agents/', '.github/instructions/'];
    case 'opencodecli':
      return ['.opencode/', 'opencode.json'];
    default:
      return [`.${adapterId}/`];
  }
}

function adapterStopDirForPrune(adapterId, normRel) {
  if (adapterId === 'antigravity') {
    if (normRel.startsWith('.antigravity/')) return '.antigravity';
    return '.agent';
  }
  if (adapterId === 'claudecode') return CLAUDE_DIR_NAME;
  if (adapterId === 'workbuddy') return '.workbuddy';
  if (adapterId === 'deepseekharness') return '.deepseek';
  if (adapterId === 'hermes') return '.hermes';
  if (adapterId === 'windsurfide') return `.${WIND_WORD}`;
  if (adapterId === 'clineext') return `.${CLINE_WORD}`;
  if (adapterId === 'copilotcli') return '.github';
  if (adapterId === 'opencodecli') return '.opencode';
  return `.${adapterId}`;
}

function stripMarkerFileWithBackup(targetRoot, ruleRel, manifestFiles, protectedPaths, removed, preservedCustomFiles) {
  const devKey = `${ruleRel}#dev-coach`;
  const qaKey = `${ruleRel}#qa-coach`;
  let dirty = false;
  if (Object.prototype.hasOwnProperty.call(manifestFiles, devKey)) {
    delete manifestFiles[devKey];
    dirty = true;
  }
  if (Object.prototype.hasOwnProperty.call(manifestFiles, qaKey)) {
    delete manifestFiles[qaKey];
    dirty = true;
  }
  if (protectedPaths.has(ruleRel)) return dirty;
  const ruleFullPath = path.join(targetRoot, ruleRel);
  if (!fs.existsSync(ruleFullPath)) return dirty;
  const rawRule = fs.readFileSync(ruleFullPath, 'utf8');
  if (!hasAgentsKitMarkers(rawRule)) {
    preservedCustomFiles.push(ruleRel);
    return dirty;
  }
  const stripped = stripAgentsBlocks(rawRule, { stripProjectRules: true });
  if (!stripped.trim()) {
    const backupPath = path.join(targetRoot, '.dev-coach', 'backups', `${ruleRel}.orig`);
    if (fs.existsSync(backupPath)) {
      fs.copyFileSync(backupPath, ruleFullPath);
      preservedCustomFiles.push(ruleRel);
    } else {
      fs.rmSync(ruleFullPath, { force: true });
      removed.push(ruleRel);
    }
  } else {
    fs.writeFileSync(ruleFullPath, stripped, 'utf8');
    preservedCustomFiles.push(ruleRel);
  }
  return dirty;
}

export function uninstallAdapterSync(adapterId, ctx = {}) {
  const id = normalizeAdapterId(adapterId);
  const targetRoot = path.resolve(ctx.targetRoot || ctx.target || ctx.workspaceRoot || process.cwd());
  const manifestPath = path.join(targetRoot, '.dev-coach', 'manifest.json');
  const continueStatePath = path.join(targetRoot, '.dev-coach', 'continue-state.json');

  const manifestObj = ctx.manifestObj || readJsonSafe(manifestPath);
  const continueState = ctx.continueState || readJsonSafe(continueStatePath);
  const protectedPaths = ctx.protectedPaths instanceof Set
    ? ctx.protectedPaths
    : buildProtectedPaths(continueState);

  const hasDiskManifest = Boolean(manifestObj && manifestObj.files && typeof manifestObj.files === 'object');
  const manifestFiles = ctx.manifest && typeof ctx.manifest === 'object'
    ? ctx.manifest
    : hasDiskManifest
      ? { ...manifestObj.files }
      : {};
  let manifestDirty = false;
  const removed = [];
  const preservedCustomFiles = [];
  const prefixes = adapterOwnedPrefixes(id);

  for (const [rel, recordedHash] of Object.entries(manifestFiles)) {
    const norm = normalizeRel(rel);
    const matchesPrefix = prefixes.some((p) => (p.endsWith('/') ? norm.startsWith(p) : norm === p));
    if (!matchesPrefix) continue;

    if (norm === '.cursor/hooks.json#dev-coach') {
      const hooksFullPath = path.join(targetRoot, '.cursor', 'hooks.json');
      if (!protectedPaths.has('.cursor/hooks.json') && fs.existsSync(hooksFullPath)) {
        const parsed = readJsonSafe(hooksFullPath);
        if (parsed && parsed.hooks && typeof parsed.hooks === 'object') {
          let changedHooks = false;
          for (const ev of Object.keys(parsed.hooks)) {
            if (!Array.isArray(parsed.hooks[ev])) continue;
            const filtered = parsed.hooks[ev].filter(
              (entry) => !(entry && typeof entry.command === 'string' && entry.command.includes('steward.mjs'))
            );
            if (filtered.length !== parsed.hooks[ev].length) {
              changedHooks = true;
              if (filtered.length === 0) delete parsed.hooks[ev];
              else parsed.hooks[ev] = filtered;
            }
          }
          if (changedHooks) {
            if (Object.keys(parsed.hooks).length === 0) {
              fs.rmSync(hooksFullPath, { force: true });
              removed.push('.cursor/hooks.json');
            } else {
              fs.writeFileSync(hooksFullPath, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
              preservedCustomFiles.push('.cursor/hooks.json');
            }
          }
        }
      }
      delete manifestFiles[rel];
      manifestDirty = true;
      continue;
    }

    if (norm.includes('#')) continue;
    if (protectedPaths.has(norm)) continue;

    const fullPath = path.join(targetRoot, ...norm.split('/'));
    if (!fs.existsSync(fullPath)) {
      delete manifestFiles[rel];
      manifestDirty = true;
      continue;
    }

    const diskHash = sha256Buffer(fs.readFileSync(fullPath));
    if (diskHash === recordedHash) {
      fs.rmSync(fullPath, { force: true });
      const stopDir = adapterStopDirForPrune(id, norm);
      pruneEmptyDirsUpTo(targetRoot, fullPath, stopDir);
      delete manifestFiles[rel];
      removed.push(norm);
      manifestDirty = true;
    } else {
      preservedCustomFiles.push(norm);
    }
  }

  if (id === 'codex') {
    const codexCfgRel = '.codex/config.toml';
    const codexCfgPath = path.join(targetRoot, codexCfgRel);
    if (fs.existsSync(codexCfgPath) && !protectedPaths.has(codexCfgRel)) {
      const cfgText = fs.readFileSync(codexCfgPath, 'utf8');
      if (isDefaultKitCodexConfig(cfgText)) {
        fs.rmSync(codexCfgPath, { force: true });
        pruneEmptyDirsUpTo(targetRoot, codexCfgPath, '.codex');
        if (!removed.includes(codexCfgRel)) removed.push(codexCfgRel);
      } else {
        if (!preservedCustomFiles.includes(codexCfgRel)) preservedCustomFiles.push(codexCfgRel);
      }
    }
  }

  if (id === 'claudecode') {
    for (const ruleRel of [CLAU_RULE_FILE, CLAU_LOCAL_RULE_FILE]) {
      if (stripMarkerFileWithBackup(targetRoot, ruleRel, manifestFiles, protectedPaths, removed, preservedCustomFiles)) {
        manifestDirty = true;
      }
    }
  }

  if (id === 'antigravity') {
    if (stripMarkerFileWithBackup(targetRoot, 'GEMINI.md', manifestFiles, protectedPaths, removed, preservedCustomFiles)) {
      manifestDirty = true;
    }
  }

  if (ctx.persistManifest !== false && hasDiskManifest && manifestDirty) {
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ ...manifestObj, files: manifestFiles }, null, 2) + '\n',
      'utf8'
    );
  }

  removed.sort();
  preservedCustomFiles.sort();

  return {
    ok: true,
    adapterId: id,
    removed,
    preservedCustomFiles,
    manifestDirty,
  };
}

export async function uninstallAdapter(adapterId, ctx = {}) {
  return uninstallAdapterSync(adapterId, ctx);
}

export function getStyleAreasForAdapter(adapterId) {
  const id = normalizeAdapterId(adapterId);
  const profile = getHostCapabilityProfile(id);
  const areas = [];
  if (id === 'cursor') {
    areas.push({
      kind: 'command',
      hostId: 'cursor',
      skillsRelDir: '.cursor/skills',
      relForName: (name) => `.cursor/commands/${name}.md`,
    });
    areas.push({
      kind: 'skill',
      hostId: 'cursor',
      skillRootRel: '.cursor/skills',
      hasOpenAiYaml: false,
    });
  } else if (id === 'codex') {
    areas.push({
      kind: 'skill',
      hostId: 'codex',
      skillRootRel: '.codex/skills',
      hasOpenAiYaml: true,
    });
  } else if (id === 'antigravity') {
    areas.push({
      kind: 'command',
      hostId: 'antigravity',
      skillsRelDir: '.agent/skills',
      relForName: (name) => `.agent/workflows/${name}.md`,
    });
    areas.push({
      kind: 'skill',
      hostId: 'antigravity',
      skillRootRel: '.agent/skills',
      hasOpenAiYaml: false,
    });
  } else if (id === 'workbuddy' || id === 'deepseekharness' || id === 'hermes') {
    areas.push({
      kind: 'skill',
      hostId: id,
      skillRootRel: profile.paths.skillsDir,
      hasOpenAiYaml: false,
    });
  } else if (id === 'agents' || id === 'windsurfide' || id === 'clineext' || id === 'copilotcli' || id === 'opencodecli') {
    areas.push({
      kind: 'skill',
      hostId: id,
      skillRootRel: '.agents/skills',
      hasOpenAiYaml: false,
    });
  }
  return areas;
}

function pruneEmptySkillDir(projectRoot, relPath) {
  const norm = normalizeRel(relPath);
  const roots = [
    '.cursor/skills',
    '.codex/skills',
    '.agents/skills',
    '.agent/skills',
    '.workbuddy/skills',
    '.deepseek/skills',
    '.hermes/skills',
  ];
  for (const skillRoot of roots) {
    if (norm.startsWith(`${skillRoot}/`)) {
      pruneEmptyDirsUpTo(projectRoot, path.join(projectRoot, norm), skillRoot, true);
      return;
    }
  }
}

export function syncAdapterStyleSync(adapterId, ctx = {}) {
  const id = normalizeAdapterId(adapterId);
  const targetStyle = ctx.commandStyle || ctx.targetStyle || DEFAULT_COMMAND_STYLE;
  if (typeof targetStyle !== 'string' || !VALID_COMMAND_STYLES.has(targetStyle.trim().toLowerCase())) {
    throw new Error('--command-style 必须为 pinyin、en 或 both');
  }
  const style = targetStyle.trim().toLowerCase();
  const resolvedRoot = path.resolve(ctx.targetRoot || ctx.target || ctx.workspaceRoot || process.cwd());

  const statePath = path.join(resolvedRoot, '.dev-coach', 'state.json');
  const manifestPath = path.join(resolvedRoot, '.dev-coach', 'manifest.json');
  const continueStatePath = path.join(resolvedRoot, '.dev-coach', 'continue-state.json');

  const stateObj = ctx.stateObj || readJsonSafe(statePath);
  const manifestObj = ctx.manifestObj || readJsonSafe(manifestPath);
  const continueState = ctx.continueState || readJsonSafe(continueStatePath);

  const modules =
    Array.isArray(ctx.modules) && ctx.modules.length > 0
      ? ctx.modules
      : stateObj && Array.isArray(stateObj.modules) && stateObj.modules.length > 0
        ? stateObj.modules
        : ['dev', 'qa'];
  const modSet = new Set(modules);
  const engineMode = ctx.engineMode || (stateObj && stateObj.engineMode) || 'full';
  const protectedPaths = ctx.protectedPaths instanceof Set
    ? ctx.protectedPaths
    : buildProtectedPaths(continueState);

  const hasDiskManifest = Boolean(manifestObj && manifestObj.files && typeof manifestObj.files === 'object');
  const manifestFiles = ctx.manifest && typeof ctx.manifest === 'object'
    ? ctx.manifest
    : hasDiskManifest
      ? { ...manifestObj.files }
      : {};

  const areas = getStyleAreasForAdapter(id);
  const activeVariants = getActiveVariants(style);
  const added = [];
  const removed = [];
  const preservedCustomFiles = [];
  let manifestDirty = false;

  const recordPreservedCustomFile = (norm) => {
    if (!preservedCustomFiles.includes(norm)) {
      preservedCustomFiles.push(norm);
    }
  };

  const pickBestCandidateFile = (candidates, relForCandidate) => {
    let firstExisting = null;
    for (const candidateName of candidates) {
      const rel = normalizeRel(relForCandidate(candidateName));
      const fullPath = path.join(resolvedRoot, rel);
      if (!fs.existsSync(fullPath)) continue;
      if (firstExisting === null) {
        firstExisting = fullPath;
      }
      const recordedHash = manifestFiles[rel];
      if (recordedHash) {
        const diskHash = sha256Buffer(fs.readFileSync(fullPath));
        if (diskHash === recordedHash) {
          return fullPath;
        }
      }
    }
    return firstExisting;
  };

  const syncManagedTextFile = (rel, contentText) => {
    const norm = normalizeRel(rel);
    if (protectedPaths.has(norm)) return;
    const fullPath = path.join(resolvedRoot, norm);
    const existed = fs.existsSync(fullPath);
    if (existed) {
      const recordedHash = manifestFiles[norm];
      const diskHash = sha256Buffer(fs.readFileSync(fullPath));
      if (recordedHash && diskHash !== recordedHash) {
        recordPreservedCustomFile(norm);
        return;
      }
      const existingText = fs.readFileSync(fullPath, 'utf8');
      if (existingText !== contentText) {
        fs.writeFileSync(fullPath, contentText, 'utf8');
      }
    } else {
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, contentText, 'utf8');
      added.push(norm);
    }
    const nextHash = sha256Buffer(Buffer.from(contentText, 'utf8'));
    if (manifestFiles[norm] !== nextHash) {
      manifestFiles[norm] = nextHash;
      manifestDirty = true;
    }
  };

  const cleanupManagedFileIfUnmodified = (rel) => {
    const norm = normalizeRel(rel);
    if (protectedPaths.has(norm)) return;
    const fullPath = path.join(resolvedRoot, norm);
    if (!fs.existsSync(fullPath)) {
      if (Object.prototype.hasOwnProperty.call(manifestFiles, norm)) {
        delete manifestFiles[norm];
        manifestDirty = true;
      }
      return;
    }
    const recordedHash = manifestFiles[norm];
    if (!recordedHash) {
      return;
    }
    const diskHash = sha256Buffer(fs.readFileSync(fullPath));
    if (diskHash === recordedHash) {
      fs.rmSync(fullPath, { force: true });
      pruneEmptySkillDir(resolvedRoot, norm);
      delete manifestFiles[norm];
      removed.push(norm);
      manifestDirty = true;
    } else {
      recordPreservedCustomFile(norm);
    }
  };

  for (const pair of COMMAND_PAIRS) {
    if (!modSet.has(pair.module)) continue;
    const candidates = [pair.pinyin, pair.en, pair.legacy].filter(Boolean);
    const activeNames = new Set(activeVariants.map((v) => pair[v]));

    for (const area of areas) {
      if (area.kind === 'command') {
        const sourcePath = pickBestCandidateFile(candidates, area.relForName);
        if (sourcePath !== null) {
          const sourceContent = fs.readFileSync(sourcePath, 'utf8');
          for (const variant of activeVariants) {
            const targetName = pair[variant];
            const rendered = renderCommandForHost(sourceContent, {
              hostId: area.hostId,
              pair,
              variant,
              skillsRelDir: area.skillsRelDir,
            });
            syncManagedTextFile(area.relForName(targetName), rendered);
          }
        }
        for (const candidateName of candidates) {
          if (activeNames.has(candidateName)) continue;
          cleanupManagedFileIfUnmodified(area.relForName(candidateName));
        }
        continue;
      }

      const skillRootRel = area.skillRootRel;
      const skillSourcePath = pickBestCandidateFile(candidates, (c) => `${skillRootRel}/${c}/SKILL.md`);
      if (skillSourcePath !== null) {
        const skillSource = fs.readFileSync(skillSourcePath, 'utf8');
        for (const variant of activeVariants) {
          const targetName = pair[variant];
          const rendered = renderSkillForHost(skillSource, {
            hostId: area.hostId,
            skillName: targetName,
            pair,
            variant,
            commandStyle: style,
            engineMode,
          });
          syncManagedTextFile(`${skillRootRel}/${targetName}/SKILL.md`, rendered);
        }
      }

      const refEntriesSet = new Set();
      for (const candidateName of candidates) {
        const candRefsDir = path.join(resolvedRoot, skillRootRel, candidateName, 'references');
        const foundRefs = listRelativeFilesSorted(candRefsDir).filter((r) => r.toLowerCase().endsWith('.md'));
        for (const r of foundRefs) {
          refEntriesSet.add(r);
        }
      }
      if (refEntriesSet.size > 0) {
        for (const refRel of [...refEntriesSet].sort()) {
          const refSourcePath = pickBestCandidateFile(candidates, (c) => `${skillRootRel}/${c}/references/${refRel}`);
          if (!refSourcePath) continue;
          const refText = fs.readFileSync(refSourcePath, 'utf8');
          for (const variant of activeVariants) {
            const targetName = pair[variant];
            syncManagedTextFile(`${skillRootRel}/${targetName}/references/${refRel}`, refText);
          }
        }
      }

      if (area.hasOpenAiYaml) {
        const yamlSourcePath = pickBestCandidateFile(candidates, (c) => `${skillRootRel}/${c}/agents/openai.yaml`);
        if (yamlSourcePath !== null) {
          const yamlSource = fs.readFileSync(yamlSourcePath, 'utf8');
          for (const variant of activeVariants) {
            const targetName = pair[variant];
            const renderedYaml = renderOpenAiYamlForHost(yamlSource, pair, variant);
            syncManagedTextFile(`${skillRootRel}/${targetName}/agents/openai.yaml`, renderedYaml);
          }
        }
      }

      for (const candidateName of candidates) {
        if (activeNames.has(candidateName)) continue;
        const inactivePrefix = `${skillRootRel}/${candidateName}/`;
        const targetsToClean = new Set([`${inactivePrefix}SKILL.md`]);
        if (area.hasOpenAiYaml) {
          targetsToClean.add(`${inactivePrefix}agents/openai.yaml`);
        }
        const diskSubFiles = listRelativeFilesSorted(path.join(resolvedRoot, skillRootRel, candidateName));
        for (const subRel of diskSubFiles) {
          targetsToClean.add(`${inactivePrefix}${subRel}`);
        }
        for (const relKey of Object.keys(manifestFiles)) {
          const normKey = normalizeRel(relKey);
          if (normKey.startsWith(inactivePrefix)) {
            targetsToClean.add(normKey);
          }
        }
        for (const relToClean of [...targetsToClean].sort()) {
          cleanupManagedFileIfUnmodified(relToClean);
        }
      }
    }
  }

  // Re-render always-on / non-pair skills on disk (e.g., dc-init, 00-auto-router, 03-spec-apply, 08-subagent-dispatch)
  if (ctx.includeStaticSkills !== false) {
    const pairNames = new Set(
      COMMAND_PAIRS.flatMap((p) => [p.pinyin, p.en, p.legacy].filter(Boolean))
    );
    for (const area of areas) {
      if (area.kind !== 'skill') continue;
      for (const staticSkillName of CHEAT_SHEET_SKILL_SET) {
        if (pairNames.has(staticSkillName)) continue;
        const rel = `${area.skillRootRel}/${staticSkillName}/SKILL.md`;
        const fullPath = path.join(resolvedRoot, ...rel.split('/'));
        if (!fs.existsSync(fullPath)) continue;
        const rawSkill = fs.readFileSync(fullPath, 'utf8');
        const rendered = renderSkillForHost(rawSkill, {
          hostId: area.hostId,
          skillName: staticSkillName,
          pair: null,
          variant: null,
          commandStyle: style,
          engineMode,
        });
        syncManagedTextFile(rel, rendered);
      }
    }
  }

  if (ctx.persistManifest !== false && hasDiskManifest && manifestDirty) {
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ ...manifestObj, files: manifestFiles }, null, 2) + '\n',
      'utf8'
    );
  }

  added.sort();
  removed.sort();
  preservedCustomFiles.sort();

  return {
    ok: true,
    adapterId: id,
    commandStyle: style,
    added,
    removed,
    preservedCustomFiles,
    manifestDirty,
  };
}

export async function syncAdapterStyle(adapterId, ctx = {}) {
  return syncAdapterStyleSync(adapterId, ctx);
}

export function parseAdaptersList(raw) {
  const validList = [...SUPPORTED_AGENTS];
  const validDesc = validList.join(', ');
  const arr = Array.isArray(raw)
    ? raw.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    : String(raw || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
  if (arr.length === 0) {
    throw new Error(`--agents 不能为空（支持 ${validList.join('、')} 或其组合）`);
  }
  const set = new Set();
  for (const item of arr) {
    const norm = normalizeAdapterId(item);
    if (!SUPPORTED_AGENTS.has(norm)) {
      throw new Error(`不支持的 --agents 类型: ${item}（当前仅支持 ${validDesc}）`);
    }
    set.add(norm);
  }
  return validList.filter((a) => set.has(a));
}

export function resolveInstalledAdapters(projectRoot, stateObj = null, explicitAdapters = null) {
  if (Array.isArray(explicitAdapters) && explicitAdapters.length > 0) {
    return [
      ...new Set(
        explicitAdapters.map(normalizeAdapterId).filter((a) => SUPPORTED_AGENTS.has(a))
      ),
    ];
  }
  if (stateObj && Array.isArray(stateObj.adapters) && stateObj.adapters.length > 0) {
    const filtered = stateObj.adapters
      .map(normalizeAdapterId)
      .filter((a) => SUPPORTED_AGENTS.has(a));
    if (filtered.length > 0) {
      return [...new Set(filtered)];
    }
  }
  const detected = [];
  if (fs.existsSync(path.join(projectRoot, '.cursor'))) detected.push('cursor');
  if (fs.existsSync(path.join(projectRoot, '.codex'))) detected.push('codex');
  if (fs.existsSync(path.join(projectRoot, '.agents'))) detected.push('agents');
  const claudeDirExists = fs.existsSync(path.join(projectRoot, CLAUDE_DIR_NAME));
  const claudeRulePath = path.join(projectRoot, CLAU_RULE_FILE);
  const hasClaudeKitRule =
    fs.existsSync(claudeRulePath) && hasAgentsKitMarkers(fs.readFileSync(claudeRulePath, 'utf8'));
  if (claudeDirExists || hasClaudeKitRule) {
    detected.push('claudecode');
  }
  if (fs.existsSync(path.join(projectRoot, '.agent')) || fs.existsSync(path.join(projectRoot, '.antigravity'))) {
    detected.push('antigravity');
  }
  if (fs.existsSync(path.join(projectRoot, '.workbuddy'))) detected.push('workbuddy');
  if (fs.existsSync(path.join(projectRoot, '.deepseek'))) detected.push('deepseekharness');
  if (fs.existsSync(path.join(projectRoot, '.hermes'))) detected.push('hermes');
  if (fs.existsSync(path.join(projectRoot, `.${WIND_WORD}`))) detected.push('windsurfide');
  if (fs.existsSync(path.join(projectRoot, `.${CLINE_WORD}`)) || fs.existsSync(path.join(projectRoot, `.${CLINE_WORD}rules`))) {
    detected.push('clineext');
  }
  if (fs.existsSync(path.join(projectRoot, '.github', COPILOT_RULE_NAME))) detected.push('copilotcli');
  if (fs.existsSync(path.join(projectRoot, '.opencode')) || fs.existsSync(path.join(projectRoot, 'opencode.json'))) {
    detected.push('opencodecli');
  }
  return detected;
}

export function getActiveCommandNames(style, modules = ['dev', 'qa']) {
  const norm = typeof style === 'string' && VALID_COMMAND_STYLES.has(style.trim().toLowerCase())
    ? style.trim().toLowerCase()
    : DEFAULT_COMMAND_STYLE;
  const variants = getActiveVariants(norm);
  const modSet = new Set(Array.isArray(modules) && modules.length > 0 ? modules : ['dev', 'qa']);
  const init = [UNIFIED_INIT_COMMAND];
  const dev = [];
  const qa = [];
  const pairs = {};

  for (const pair of COMMAND_PAIRS) {
    const list = modSet.has(pair.module) ? variants.map((v) => pair[v]) : [];
    pairs[pair.id] = list;
    if (pair.module === 'dev') {
      dev.push(...list);
    } else if (pair.module === 'qa') {
      qa.push(...list);
    }
  }

  return {
    init,
    dev,
    qa,
    pairs,
    all: [...init, ...dev, ...qa],
  };
}

function isAdapterArtifactMissing(projectRoot, adapterId) {
  switch (adapterId) {
    case 'cursor':
      return !fs.existsSync(path.join(projectRoot, '.cursor', 'rules', 'dev-coach.mdc'));
    case 'codex':
      return !fs.existsSync(path.join(projectRoot, '.codex', 'skills', 'dc-init', 'SKILL.md'));
    case 'agents':
      return !fs.existsSync(path.join(projectRoot, '.agents', 'skills', 'dc-init', 'SKILL.md'));
    case 'claudecode': {
      const claudeSettings = path.join(projectRoot, CLAUDE_DIR_NAME, 'settings.json');
      const claudeLocalSettings = path.join(projectRoot, CLAUDE_DIR_NAME, 'settings.local.json');
      const claudeRule = path.join(projectRoot, CLAU_RULE_FILE);
      const hasClaudeRuleMarkers =
        fs.existsSync(claudeRule) && hasAgentsKitMarkers(fs.readFileSync(claudeRule, 'utf8'));
      return !fs.existsSync(claudeSettings) && !fs.existsSync(claudeLocalSettings) && !hasClaudeRuleMarkers;
    }
    case 'antigravity':
      return !fs.existsSync(path.join(projectRoot, '.agent', 'rules', 'dev-coach.md'));
    case 'workbuddy':
      return !fs.existsSync(path.join(projectRoot, '.workbuddy', 'rules', 'dev-coach.md'));
    case 'deepseekharness':
      return !fs.existsSync(path.join(projectRoot, '.deepseek', 'rules', 'dev-coach.md'));
    case 'hermes':
      return !fs.existsSync(path.join(projectRoot, '.hermes', 'rules', 'dev-coach.md'));
    case 'windsurfide':
      return !fs.existsSync(path.join(projectRoot, `.${WIND_WORD}`, 'rules', 'dev-coach.md'));
    case 'clineext':
      return !fs.existsSync(path.join(projectRoot, `.${CLINE_WORD}rules`));
    case 'copilotcli':
      return !fs.existsSync(path.join(projectRoot, '.github', COPILOT_RULE_NAME));
    case 'opencodecli':
      return !fs.existsSync(path.join(projectRoot, 'opencode.json'));
    default:
      return false;
  }
}

export function syncProjectStyleThroughLifecycle(projectRoot, targetStyle, options = {}) {
  if (typeof targetStyle !== 'string' || !VALID_COMMAND_STYLES.has(targetStyle.trim().toLowerCase())) {
    throw new Error('--command-style 必须为 pinyin、en 或 both');
  }
  const style = targetStyle.trim().toLowerCase();
  const resolvedRoot = path.resolve(projectRoot || process.cwd());

  const statePath = path.join(resolvedRoot, '.dev-coach', 'state.json');
  const manifestPath = path.join(resolvedRoot, '.dev-coach', 'manifest.json');
  const continueStatePath = path.join(resolvedRoot, '.dev-coach', 'continue-state.json');

  const stateObj = readJsonSafe(statePath);
  const manifestObj = readJsonSafe(manifestPath);
  const continueState = readJsonSafe(continueStatePath);

  const modules =
    stateObj && Array.isArray(stateObj.modules) && stateObj.modules.length > 0
      ? stateObj.modules
      : ['dev', 'qa'];
  const activeCommands = getActiveCommandNames(style, modules);
  const adapters = resolveInstalledAdapters(resolvedRoot, stateObj, options.adapters);

  if (adapters.length === 0) {
    return {
      ok: true,
      skipped: true,
      changed: false,
      commandStyle: style,
      adapters: [],
      activeCommands,
      added: [],
      removed: [],
      preservedCustomFiles: [],
    };
  }

  const protectedPaths = buildProtectedPaths(continueState);
  const hasManifest = Boolean(manifestObj && manifestObj.files && typeof manifestObj.files === 'object');
  const manifestFiles = hasManifest ? { ...manifestObj.files } : {};
  const addedSet = new Set();
  const removedSet = new Set();
  const preservedSet = new Set();
  let manifestDirty = false;
  const seenSkillRoots = new Set();

  // Order adapters so explicit 'agents' owns .agents/skills rendering ahead of fallback hosts
  const orderedAdapters = [...adapters].sort((a, b) => (a === 'agents' ? -1 : b === 'agents' ? 1 : 0));

  for (const adapterId of orderedAdapters) {
    const areas = getStyleAreasForAdapter(adapterId);
    const skillArea = areas.find((a) => a.kind === 'skill');
    if (skillArea && seenSkillRoots.has(skillArea.skillRootRel) && !areas.some((a) => a.kind === 'command')) {
      continue;
    }
    if (skillArea) seenSkillRoots.add(skillArea.skillRootRel);

    const res = syncAdapterStyleSync(adapterId, {
      targetRoot: resolvedRoot,
      commandStyle: style,
      modules,
      engineMode: (stateObj && stateObj.engineMode) || 'full',
      stateObj,
      manifestObj,
      manifest: manifestFiles,
      continueState,
      protectedPaths,
      persistManifest: false,
      includeStaticSkills: options.includeStaticSkills,
    });
    for (const item of res.added) addedSet.add(item);
    for (const item of res.removed) removedSet.add(item);
    for (const item of res.preservedCustomFiles) preservedSet.add(item);
    if (res.manifestDirty) manifestDirty = true;
  }

  const added = [...addedSet].sort();
  const removed = [...removedSet].sort();
  const preservedCustomFiles = [...preservedSet].sort();

  let stateChanged = false;
  if (stateObj && stateObj.commandStyle !== style) {
    const nextState = {
      ...stateObj,
      commandStyle: style,
      updatedAt: new Date().toISOString(),
    };
    const serializedState = JSON.stringify(nextState, null, 2) + '\n';
    fs.writeFileSync(statePath, serializedState, 'utf8');
    if (hasManifest) {
      manifestFiles['.dev-coach/state.json'] = sha256Buffer(Buffer.from(serializedState, 'utf8'));
      manifestDirty = true;
    }
    stateChanged = true;
  }

  if (hasManifest && manifestDirty) {
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ ...manifestObj, files: manifestFiles }, null, 2) + '\n',
      'utf8'
    );
  }

  if (continueState && (added.length > 0 || removed.length > 0)) {
    const removedLookup = new Set(removed);
    const merged = new Set(
      (Array.isArray(continueState.createdFiles) ? continueState.createdFiles : [])
        .map(normalizeRel)
        .filter((p) => !removedLookup.has(p))
    );
    for (const rel of added) {
      merged.add(normalizeRel(rel));
    }
    const nextContinueState = {
      ...continueState,
      createdFiles: [...merged].sort(),
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(continueStatePath, JSON.stringify(nextContinueState, null, 2) + '\n', 'utf8');
  }

  return {
    ok: true,
    skipped: false,
    changed: added.length > 0 || removed.length > 0 || stateChanged,
    commandStyle: style,
    adapters,
    activeCommands,
    added,
    removed,
    preservedCustomFiles,
  };
}

export function syncProjectAdaptersThroughLifecycle(projectRoot, targetAdapters) {
  const normalizedAdapters = parseAdaptersList(targetAdapters);
  const targetSet = new Set(normalizedAdapters);
  const resolvedRoot = path.resolve(projectRoot || process.cwd());

  const statePath = path.join(resolvedRoot, '.dev-coach', 'state.json');
  const manifestPath = path.join(resolvedRoot, '.dev-coach', 'manifest.json');
  const continueStatePath = path.join(resolvedRoot, '.dev-coach', 'continue-state.json');

  const stateObj = readJsonSafe(statePath);
  const manifestObj = readJsonSafe(manifestPath);
  const continueState = readJsonSafe(continueStatePath);
  const protectedPaths = buildProtectedPaths(continueState);

  const hasManifest = Boolean(manifestObj && manifestObj.files && typeof manifestObj.files === 'object');
  const manifestFiles = hasManifest ? { ...manifestObj.files } : {};
  let manifestDirty = false;

  const removedSet = new Set();
  const preservedSet = new Set();

  // Do not clean .agents/ if another kept fallback adapter (windsurfide/clineext/copilotcli/opencodecli) uses .agents/skills
  const sharedAgentsSkillKeepers = new Set(['agents', 'windsurfide', 'clineext', 'copilotcli', 'opencodecli']);
  const keepSharedAgentsDir = normalizedAdapters.some((a) => sharedAgentsSkillKeepers.has(a));

  for (const adapter of SUPPORTED_AGENTS) {
    if (targetSet.has(adapter)) continue;
    if (adapter === 'agents' && keepSharedAgentsDir) continue;
    const res = uninstallAdapterSync(adapter, {
      targetRoot: resolvedRoot,
      manifestObj,
      manifest: manifestFiles,
      continueState,
      protectedPaths,
      persistManifest: false,
    });
    for (const item of res.removed) removedSet.add(item);
    for (const item of res.preservedCustomFiles) preservedSet.add(item);
    if (res.manifestDirty) manifestDirty = true;
  }

  const missingAdapters = [];
  for (const adapter of normalizedAdapters) {
    if (isAdapterArtifactMissing(resolvedRoot, adapter)) {
      missingAdapters.push(adapter);
    }
  }

  const removed = [...removedSet].sort();
  const preservedCustomFiles = [...preservedSet].sort();

  let stateChanged = false;
  if (stateObj) {
    const validList = [...SUPPORTED_AGENTS];
    const prevAdapters = Array.isArray(stateObj.adapters)
      ? stateObj.adapters.map(normalizeAdapterId).filter((a) => SUPPORTED_AGENTS.has(a))
      : [];
    const prevSorted = validList.filter((a) => prevAdapters.includes(a));
    if (JSON.stringify(prevSorted) !== JSON.stringify(normalizedAdapters)) {
      const nextState = {
        ...stateObj,
        adapters: normalizedAdapters,
        updatedAt: new Date().toISOString(),
      };
      const serializedState = JSON.stringify(nextState, null, 2) + '\n';
      fs.writeFileSync(statePath, serializedState, 'utf8');
      if (hasManifest) {
        manifestFiles['.dev-coach/state.json'] = sha256Buffer(Buffer.from(serializedState, 'utf8'));
        manifestDirty = true;
      }
      stateChanged = true;
    }
  }

  if (hasManifest && manifestDirty) {
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ ...manifestObj, files: manifestFiles }, null, 2) + '\n',
      'utf8'
    );
  }

  if (continueState && (removed.length > 0 || stateChanged)) {
    const removedLookup = new Set(removed);
    const nextCreatedFiles = (Array.isArray(continueState.createdFiles) ? continueState.createdFiles : [])
      .map(normalizeRel)
      .filter((p) => !removedLookup.has(p));
    const nextContinueState = {
      ...continueState,
      adapters: normalizedAdapters,
      createdFiles: nextCreatedFiles,
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(continueStatePath, JSON.stringify(nextContinueState, null, 2) + '\n', 'utf8');
  }

  return {
    ok: true,
    adapters: normalizedAdapters,
    removed,
    preservedCustomFiles,
    missingAdapters,
    needsAdapterSync: missingAdapters.length > 0,
    changed: removed.length > 0 || stateChanged,
  };
}

export async function exportAdapterPlugin(adapterId, ctx = {}) {
  const id = normalizeAdapterId(adapterId);
  if (!EXPORT_TARGET_HOSTS.includes(id) && !SUPPORTED_AGENTS.has(id)) {
    throw new Error(`不支持导出插件的宿主类型: ${adapterId}`);
  }
  const outDir = path.resolve(ctx.outDir || ctx.out || '');
  if (!ctx.outDir && !ctx.out) {
    throw new Error('exportAdapterPlugin 缺少 outDir 输出目录');
  }
  const sourceRoot = resolveSourceRoot(ctx);
  const kitDir = path.join(sourceRoot, 'kit');
  const qaKitDir = path.join(sourceRoot, 'qa-kit');
  const commandStyle = ctx.commandStyle || DEFAULT_COMMAND_STYLE;
  const modules = Array.isArray(ctx.modules) && ctx.modules.length > 0 ? ctx.modules : ['dev', 'qa'];
  const modSet = new Set(modules);
  const kitVersion = readKitVersionFromRoot(sourceRoot);
  const profile = getHostCapabilityProfile(id);
  const { devEntry, qaEntry } = readKitRuleTemplates(sourceRoot);

  fs.mkdirSync(outDir, { recursive: true });
  const exportedFiles = new Set();
  const writeRel = (relPath, content) => {
    const norm = normalizeRel(relPath);
    const full = path.join(outDir, ...norm.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
    exportedFiles.add(norm);
  };
  const copyRel = (srcPath, relPath) => {
    const norm = normalizeRel(relPath);
    const full = path.join(outDir, ...norm.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.copyFileSync(srcPath, full);
    exportedFiles.add(norm);
  };

  // Common AGENTS.md
  writeRel('AGENTS.md', buildExportAgentsDocument(devEntry, qaEntry, modules));

  // Common skills/ (+ openai.yaml for codex)
  const includeOpenAiYaml = id === 'codex';
  const skillOpts = {
    commandStyle,
    engineMode: 'global',
    includeOpenAiYaml,
    createdFiles: exportedFiles,
  };
  if (modSet.has('dev')) {
    deploySkillsForHost(path.join(kitDir, 'skills'), outDir, 'skills', id, null, skillOpts);
  }
  if (modSet.has('qa')) {
    deploySkillsForHost(path.join(qaKitDir, 'skills'), outDir, 'skills', id, null, skillOpts);
  }

  let commandsDir = null;
  let mcpConfigFile = null;

  if (id === 'cursor') {
    commandsDir = '.cursor/commands';
    mcpConfigFile = '.cursor/mcp.json';
    if (modSet.has('dev')) {
      copyRel(path.join(kitDir, 'rules', 'cursor-rule.mdc'), '.cursor/rules/dev-coach.mdc');
      deployCommandsForHost(
        path.join(kitDir, 'commands'),
        outDir,
        '.cursor/commands',
        'cursor',
        'skills',
        null,
        { commandStyle, createdFiles: exportedFiles }
      );
      deploySubagentsForHost(
        path.join(kitDir, 'agents', 'cursor'),
        outDir,
        '.cursor/agents',
        '.md',
        null,
        { createdFiles: exportedFiles }
      );
    }
    if (modSet.has('qa')) {
      copyRel(path.join(qaKitDir, 'rules', 'qa-cursor-rule.mdc'), '.cursor/rules/qa-coach.mdc');
      deployCommandsForHost(
        path.join(qaKitDir, 'commands'),
        outDir,
        '.cursor/commands',
        'cursor',
        'skills',
        null,
        { commandStyle, createdFiles: exportedFiles }
      );
    }
    const cursorHooks = {
      version: 1,
      hooks: {
        beforeShellExecution: [
          { command: resolveStewardScriptCmd(ctx, 'cursor', 'hook', '--event beforeShellExecution', { exportMode: true }) },
        ],
        afterFileEdit: [
          { command: resolveStewardScriptCmd(ctx, 'cursor', 'hook', '--event afterFileEdit', { exportMode: true }) },
        ],
        stop: [
          { command: resolveStewardScriptCmd(ctx, 'cursor', 'hook', '--event stop', { exportMode: true }) },
        ],
      },
    };
    writeRel('.cursor/hooks.json', JSON.stringify(cursorHooks, null, 2) + '\n');
    writeRel('.cursor/mcp.json', JSON.stringify(buildMcpConfigObject(ctx, { exportMode: true }), null, 2) + '\n');
  } else if (id === 'codex') {
    commandsDir = null;
    mcpConfigFile = '.codex/config.toml';
    deploySubagentsForHost(
      path.join(kitDir, 'agents', 'codex'),
      outDir,
      '.codex/agents',
      '.toml',
      null,
      { createdFiles: exportedFiles }
    );
    const rawToml = fs.readFileSync(path.join(kitDir, 'adapters', 'codex-config.toml'), 'utf8');
    writeRel('.codex/config.toml', renderCodexConfigToml(rawToml, ctx, { includeMcp: true, exportMode: true }));
  } else if (id === 'antigravity') {
    commandsDir = '.agent/workflows';
    mcpConfigFile = 'mcp_config.json';
    writeRel('GEMINI.md', buildGeminiEntryDocument(devEntry, qaEntry, modules));
    writeRel('.agent/rules/dev-coach.md', buildHostRuleDocument('antigravity', devEntry, qaEntry, modules));
    if (modSet.has('dev')) {
      deployCommandsForHost(
        path.join(kitDir, 'commands'),
        outDir,
        '.agent/workflows',
        'antigravity',
        'skills',
        null,
        { commandStyle, createdFiles: exportedFiles }
      );
    }
    if (modSet.has('qa')) {
      deployCommandsForHost(
        path.join(qaKitDir, 'commands'),
        outDir,
        '.agent/workflows',
        'antigravity',
        'skills',
        null,
        { commandStyle, createdFiles: exportedFiles }
      );
    }
    writeRel('mcp_config.json', JSON.stringify(buildMcpConfigObject(ctx, { exportMode: true }), null, 2) + '\n');
  } else if (id === 'workbuddy') {
    commandsDir = null;
    mcpConfigFile = 'mcp.json';
    writeRel(
      'workbuddy.plugin.json',
      JSON.stringify(
        {
          schemaVersion: 1,
          name: 'dev-coach-workbuddy',
          version: kitVersion,
          host: 'workbuddy',
          entrypoint: 'AGENTS.md',
          skillsDir: 'skills',
          mcpConfig: 'mcp.json',
          hooksConfig: 'hooks.json',
        },
        null,
        2
      ) + '\n'
    );
    writeRel('mcp.json', JSON.stringify(buildMcpConfigObject(ctx, { exportMode: true }), null, 2) + '\n');
    writeRel(
      'hooks.json',
      JSON.stringify(
        {
          version: 1,
          advisory: true,
          note: 'WorkBuddy delegates hard gates to dev-coach MCP pre-execution policy gate and Git pre-commit hook.',
          fallbackGates: ['mcp-pre-execution-gate', 'git-pre-commit'],
        },
        null,
        2
      ) + '\n'
    );
  } else if (id === 'deepseekharness') {
    commandsDir = null;
    mcpConfigFile = 'harness.json';
    writeRel(
      'harness.json',
      JSON.stringify(
        {
          schemaVersion: 1,
          name: 'dev-coach-deepseekharness',
          version: kitVersion,
          host: 'deepseekharness',
          policy: {
            subagents: false,
            subagentNestingDepth: 0,
            fallbackMode: 'flat-fallback',
            nativeHooks: false,
            preToolUse: false,
            hardGates: ['mcp-pre-execution-gate', 'git-pre-commit'],
          },
          skillsDir: 'skills',
          ...buildMcpConfigObject(ctx, { exportMode: true }),
        },
        null,
        2
      ) + '\n'
    );
  } else if (id === 'hermes') {
    commandsDir = null;
    mcpConfigFile = 'hermes.json';
    writeRel(
      'hermes.json',
      JSON.stringify(
        {
          schemaVersion: 1,
          name: 'dev-coach-hermes',
          version: kitVersion,
          host: 'hermes',
          capabilities: { ...profile.capabilities },
          skillsDir: 'skills',
          ...buildMcpConfigObject(ctx, { exportMode: true }),
        },
        null,
        2
      ) + '\n'
    );
  } else {
    mcpConfigFile = 'mcp.json';
    writeRel('mcp.json', JSON.stringify(buildMcpConfigObject(ctx, { exportMode: true }), null, 2) + '\n');
  }

  exportedFiles.add('plugin.json');
  const filesList = [...exportedFiles].sort();
  const pluginManifest = {
    schemaVersion: 1,
    name: `dev-coach-${id}`,
    version: kitVersion,
    host: id,
    displayName: profile.displayName,
    description: `Dev Coach & QA Coach plugin package for ${profile.displayName}`,
    capabilities: { ...profile.capabilities },
    entrypoint: 'AGENTS.md',
    skillsDir: 'skills',
    commandsDir,
    mcpConfigFile,
    mcpServers: buildMcpConfigObject(ctx, { exportMode: true }).mcpServers,
    files: filesList,
  };
  writeRel('plugin.json', JSON.stringify(pluginManifest, null, 2) + '\n');

  return {
    ok: true,
    host: id,
    outDir,
    pluginManifest,
    files: [...exportedFiles].sort(),
  };
}

export async function resolveAdapterInstance(adapterId, options = {}) {
  const id = normalizeAdapterId(adapterId);
  switch (id) {
    case 'cursor': {
      const { CursorAdapter } = await import('./cursor.mjs');
      return new CursorAdapter(options);
    }
    case 'codex': {
      const { CodexAdapter } = await import('./codex.mjs');
      return new CodexAdapter(options);
    }
    case 'agents': {
      const { GenericFsAdapter } = await import('./generic-fs.mjs');
      return new GenericFsAdapter(options);
    }
    case 'claudecode': {
      const { ClaudeCodeAdapter } = await import('./claudecode.mjs');
      return new ClaudeCodeAdapter(options);
    }
    case 'antigravity': {
      const { AntigravityAdapter } = await import('./antigravity.mjs');
      return new AntigravityAdapter(options);
    }
    case 'workbuddy': {
      const { WorkBuddyAdapter } = await import('./workbuddy.mjs');
      return new WorkBuddyAdapter(options);
    }
    case 'deepseekharness': {
      const { DeepSeekHarnessAdapter } = await import('./deepseekharness.mjs');
      return new DeepSeekHarnessAdapter(options);
    }
    case 'hermes': {
      const { HermesAdapter } = await import('./hermes.mjs');
      return new HermesAdapter(options);
    }
    case 'windsurfide': {
      const { WindsurfIDEAdapter } = await import('./windsurfide.mjs');
      return new WindsurfIDEAdapter(options);
    }
    case 'clineext': {
      const { ClineExtAdapter } = await import('./clineext.mjs');
      return new ClineExtAdapter(options);
    }
    case 'copilotcli': {
      const { CopilotCLIAdapter } = await import('./copilotcli.mjs');
      return new CopilotCLIAdapter(options);
    }
    case 'opencodecli': {
      const { OpenCodeCLIAdapter } = await import('./opencodecli.mjs');
      return new OpenCodeCLIAdapter(options);
    }
    default:
      throw new Error(`未知适配器 ID: ${adapterId}（当前支持 ${[...SUPPORTED_AGENTS].join(', ')}）`);
  }
}

export { HOST_CAPABILITY_PROFILES };
