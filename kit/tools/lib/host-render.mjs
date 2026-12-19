import {
  DEFAULT_COMMAND_STYLE,
  UNIFIED_INIT_COMMAND,
} from './constants.mjs';

export const CHEAT_SHEET_START_MARKER = '<!-- adapter:cheat-sheet:start -->';
export const CHEAT_SHEET_END_MARKER = '<!-- adapter:cheat-sheet:end -->';

export const CHEAT_SHEET_SKILL_SET = new Set([
  UNIFIED_INIT_COMMAND,
  '00-auto-router',
  '03-spec-apply',
  '08-subagent-dispatch',
  'dc-jiexufenxi',
  'dc-analyze',
  'dc-jiexukaifa',
  'dc-takeover',
  'dc-tongbu',
  'dc-sync',
  'dc-gengxin',
  'dc-update',
  'dc-ceshijiaofu',
  'dc-qa',
]);

function freezeProfile(profile) {
  return Object.freeze({
    ...profile,
    paths: Object.freeze({ ...profile.paths }),
    capabilities: Object.freeze({
      subagents: Boolean(profile.supportsSubagents),
      subagentNestingDepth: Number(profile.subagentNestingDepth || 0),
      hooks: Boolean(profile.supportsNativeHooks),
      preToolUse: Boolean(profile.supportsPreToolUse),
      commands: Boolean(profile.supportsCommands),
      mcp: Boolean(profile.supportsMcp),
    }),
  });
}

export const HOST_CAPABILITY_PROFILES = Object.freeze({
  cursor: freezeProfile({
    hostId: 'cursor',
    displayName: 'Cursor',
    commandPrefix: '/',
    supportsCommands: true,
    supportsSubagents: true,
    subagentNestingDepth: 1,
    subagentMechanism: 'manager-nested',
    subagentToolHint: 'Task',
    supportsNativeHooks: true,
    supportsPreToolUse: true,
    hookKind: 'beforeShellExecution',
    supportsMcp: true,
    paths: {
      rootDir: '.cursor',
      rulesDir: '.cursor/rules',
      devRuleFile: '.cursor/rules/dev-coach.mdc',
      qaRuleFile: '.cursor/rules/qa-coach.mdc',
      commandsDir: '.cursor/commands',
      skillsDir: '.cursor/skills',
      agentsDir: '.cursor/agents',
      hooksFile: '.cursor/hooks.json',
      mcpFile: '.cursor/mcp.json',
      manifestFile: null,
    },
  }),
  codex: freezeProfile({
    hostId: 'codex',
    displayName: 'Codex CLI',
    commandPrefix: '$',
    supportsCommands: false,
    supportsSubagents: true,
    subagentNestingDepth: 2,
    subagentMechanism: 'manager-nested',
    subagentToolHint: 'max_depth=2',
    supportsNativeHooks: true,
    supportsPreToolUse: false,
    hookKind: 'notify',
    supportsMcp: true,
    paths: {
      rootDir: '.codex',
      rulesDir: null,
      devRuleFile: null,
      qaRuleFile: null,
      commandsDir: null,
      skillsDir: '.codex/skills',
      agentsDir: '.codex/agents',
      hooksFile: '.codex/config.toml',
      mcpFile: '.codex/config.toml',
      manifestFile: '.codex/config.toml',
    },
  }),
  antigravity: freezeProfile({
    hostId: 'antigravity',
    displayName: 'Antigravity',
    commandPrefix: '/',
    supportsCommands: true,
    supportsSubagents: true,
    subagentNestingDepth: 1,
    subagentMechanism: 'manager-nested',
    subagentToolHint: 'workflow/subagent',
    supportsNativeHooks: false,
    supportsPreToolUse: false,
    hookKind: 'mcp+pre-commit',
    supportsMcp: true,
    paths: {
      rootDir: '.agent',
      rulesDir: '.agent/rules',
      devRuleFile: '.agent/rules/dev-coach.md',
      qaRuleFile: null,
      commandsDir: '.agent/workflows',
      skillsDir: '.agent/skills',
      agentsDir: null,
      hooksFile: null,
      mcpFile: '.antigravity/mcp.json',
      manifestFile: 'mcp_config.json',
    },
  }),
  workbuddy: freezeProfile({
    hostId: 'workbuddy',
    displayName: 'WorkBuddy',
    commandPrefix: '/',
    supportsCommands: true,
    supportsSubagents: true,
    subagentNestingDepth: 1,
    subagentMechanism: 'manager-nested',
    subagentToolHint: 'subagent',
    supportsNativeHooks: false,
    supportsPreToolUse: false,
    hookKind: 'mcp+pre-commit',
    supportsMcp: true,
    paths: {
      rootDir: '.workbuddy',
      rulesDir: '.workbuddy/rules',
      devRuleFile: '.workbuddy/rules/dev-coach.md',
      qaRuleFile: null,
      commandsDir: null,
      skillsDir: '.workbuddy/skills',
      agentsDir: null,
      hooksFile: 'hooks.json',
      mcpFile: '.workbuddy/mcp.json',
      manifestFile: 'workbuddy.plugin.json',
    },
  }),
  deepseekharness: freezeProfile({
    hostId: 'deepseekharness',
    displayName: 'DeepSeek Harness',
    commandPrefix: '/',
    supportsCommands: false,
    supportsSubagents: false,
    subagentNestingDepth: 0,
    subagentMechanism: 'flat-fallback',
    subagentToolHint: 'flat-fallback',
    supportsNativeHooks: false,
    supportsPreToolUse: false,
    hookKind: 'mcp+pre-commit',
    supportsMcp: true,
    paths: {
      rootDir: '.deepseek',
      rulesDir: '.deepseek/rules',
      devRuleFile: '.deepseek/rules/dev-coach.md',
      qaRuleFile: null,
      commandsDir: null,
      skillsDir: '.deepseek/skills',
      agentsDir: null,
      hooksFile: null,
      mcpFile: '.deepseek/harness.json',
      manifestFile: 'harness.json',
    },
  }),
  hermes: freezeProfile({
    hostId: 'hermes',
    displayName: 'Hermes',
    commandPrefix: '/',
    supportsCommands: true,
    supportsSubagents: true,
    subagentNestingDepth: 1,
    subagentMechanism: 'manager-nested',
    subagentToolHint: 'subagent',
    supportsNativeHooks: false,
    supportsPreToolUse: false,
    hookKind: 'mcp+pre-commit',
    supportsMcp: true,
    paths: {
      rootDir: '.hermes',
      rulesDir: '.hermes/rules',
      devRuleFile: '.hermes/rules/dev-coach.md',
      qaRuleFile: null,
      commandsDir: null,
      skillsDir: '.hermes/skills',
      agentsDir: null,
      hooksFile: null,
      mcpFile: '.hermes/hermes.json',
      manifestFile: 'hermes.json',
    },
  }),
  agents: freezeProfile({
    hostId: 'agents',
    displayName: 'Generic Agents',
    commandPrefix: '/',
    supportsCommands: false,
    supportsSubagents: false,
    subagentNestingDepth: 0,
    subagentMechanism: 'flat-fallback',
    subagentToolHint: 'flat-fallback',
    supportsNativeHooks: false,
    supportsPreToolUse: false,
    hookKind: 'mcp+pre-commit',
    supportsMcp: true,
    paths: {
      rootDir: '.agents',
      rulesDir: null,
      devRuleFile: null,
      qaRuleFile: null,
      commandsDir: null,
      skillsDir: '.agents/skills',
      agentsDir: null,
      hooksFile: null,
      mcpFile: null,
      manifestFile: null,
    },
  }),
  claudecode: freezeProfile({
    hostId: 'claudecode',
    displayName: 'ClaudeCode',
    commandPrefix: '/',
    supportsCommands: false,
    supportsSubagents: true,
    subagentNestingDepth: 1,
    subagentMechanism: 'manager-nested',
    subagentToolHint: 'subagent',
    supportsNativeHooks: true,
    supportsPreToolUse: true,
    hookKind: 'PreToolUse',
    supportsMcp: true,
    paths: {
      rootDir: '.claude',
      rulesDir: null,
      devRuleFile: 'CLAUDE.md',
      qaRuleFile: null,
      commandsDir: null,
      skillsDir: '.claude/skills',
      agentsDir: null,
      hooksFile: '.claude/settings.local.json',
      mcpFile: '.mcp.json',
      manifestFile: null,
    },
  }),
  windsurfide: freezeProfile({
    hostId: 'windsurfide',
    displayName: 'WindsurfIDE',
    commandPrefix: '/',
    supportsCommands: false,
    supportsSubagents: false,
    subagentNestingDepth: 0,
    subagentMechanism: 'flat-fallback',
    subagentToolHint: 'flat-fallback',
    supportsNativeHooks: false,
    supportsPreToolUse: false,
    hookKind: 'mcp+pre-commit',
    supportsMcp: true,
    paths: {
      rootDir: '.windsurf',
      rulesDir: '.windsurf/rules',
      devRuleFile: '.windsurf/rules/dev-coach.md',
      qaRuleFile: null,
      commandsDir: null,
      skillsDir: '.agents/skills',
      agentsDir: null,
      hooksFile: null,
      mcpFile: null,
      manifestFile: null,
    },
  }),
  clineext: freezeProfile({
    hostId: 'clineext',
    displayName: 'ClineExt',
    commandPrefix: '/',
    supportsCommands: false,
    supportsSubagents: false,
    subagentNestingDepth: 0,
    subagentMechanism: 'flat-fallback',
    subagentToolHint: 'flat-fallback',
    supportsNativeHooks: false,
    supportsPreToolUse: false,
    hookKind: 'mcp+pre-commit',
    supportsMcp: true,
    paths: {
      rootDir: '.cline',
      rulesDir: null,
      devRuleFile: '.clinerules',
      qaRuleFile: null,
      commandsDir: null,
      skillsDir: '.agents/skills',
      agentsDir: null,
      hooksFile: null,
      mcpFile: null,
      manifestFile: null,
    },
  }),
  copilotcli: freezeProfile({
    hostId: 'copilotcli',
    displayName: 'CopilotCLI',
    commandPrefix: '/',
    supportsCommands: false,
    supportsSubagents: false,
    subagentNestingDepth: 0,
    subagentMechanism: 'flat-fallback',
    subagentToolHint: 'flat-fallback',
    supportsNativeHooks: false,
    supportsPreToolUse: false,
    hookKind: 'mcp+pre-commit',
    supportsMcp: true,
    paths: {
      rootDir: '.github',
      rulesDir: '.github/instructions',
      devRuleFile: '.github/copilot-instructions.md',
      qaRuleFile: null,
      commandsDir: null,
      skillsDir: '.agents/skills',
      agentsDir: '.github/agents',
      hooksFile: null,
      mcpFile: null,
      manifestFile: null,
    },
  }),
  opencodecli: freezeProfile({
    hostId: 'opencodecli',
    displayName: 'OpenCodeCLI',
    commandPrefix: '/',
    supportsCommands: false,
    supportsSubagents: false,
    subagentNestingDepth: 0,
    subagentMechanism: 'flat-fallback',
    subagentToolHint: 'flat-fallback',
    supportsNativeHooks: false,
    supportsPreToolUse: false,
    hookKind: 'mcp+pre-commit',
    supportsMcp: true,
    paths: {
      rootDir: '.opencode',
      rulesDir: null,
      devRuleFile: 'AGENTS.md',
      qaRuleFile: null,
      commandsDir: null,
      skillsDir: '.agents/skills',
      agentsDir: null,
      hooksFile: null,
      mcpFile: 'opencode.json',
      manifestFile: 'opencode.json',
    },
  }),
});

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function getHostCapabilityProfile(hostId) {
  const key = String(hostId || 'agents').trim().toLowerCase();
  if (key === 'agents-generic') {
    return HOST_CAPABILITY_PROFILES.agents;
  }
  return HOST_CAPABILITY_PROFILES[key] || HOST_CAPABILITY_PROFILES.agents;
}

export function stripAdapterCheatSheet(text) {
  const raw = String(text || '');
  const blockRe = /\r?\n?(?:\r?\n)?<!-- adapter:cheat-sheet:start -->[\s\S]*?<!-- adapter:cheat-sheet:end -->[ \t]*(?:\r?\n)?/g;
  const cleaned = raw.replace(blockRe, '\n');
  if (raw.endsWith('\n') && !cleaned.endsWith('\n')) {
    return `${cleaned}\n`;
  }
  return cleaned.replace(/\n{3,}$/, '\n');
}

function formatHostCommandTokens(profile, variant, commandStyle) {
  const useEn = variant === 'en' || commandStyle === 'en';
  const prefix = profile.commandPrefix || '/';
  const initCmd = `${prefix}dc-init`;
  const analyzeCmd = useEn ? `${prefix}dc-analyze` : `${prefix}dc-jiexufenxi`;
  const syncCmd = useEn ? `${prefix}dc-sync` : `${prefix}dc-tongbu`;
  const qaCmd = useEn ? `${prefix}dc-qa` : `${prefix}dc-ceshijiaofu`;

  if (profile.hostId === 'codex') {
    return `\`${initCmd}\`（非内置 \`/init\`）· \`${analyzeCmd}\` · \`${syncCmd}\` · \`--fix-codex\``;
  }
  if (!profile.supportsCommands) {
    return `自然语言/MCP 触发 \`dc-init\` · \`${useEn ? 'dc-analyze' : 'dc-jiexufenxi'}\` · \`${useEn ? 'dc-sync' : 'dc-tongbu'}\` · \`${useEn ? 'dc-qa' : 'dc-ceshijiaofu'}\``;
  }
  if (profile.hostId === 'antigravity') {
    return `工作流 \`${initCmd}\` · \`${analyzeCmd}\` · \`${syncCmd}\` · \`${qaCmd}\`（\`.agent/workflows/\`）`;
  }
  return `\`${initCmd}\` · \`${analyzeCmd}\` · \`${syncCmd}\` · \`${qaCmd}\``;
}

export function buildHostCheatSheet(hostProfileOrId, _skillName = '', options = {}) {
  const profile =
    typeof hostProfileOrId === 'string' || !hostProfileOrId
      ? getHostCapabilityProfile(hostProfileOrId)
      : hostProfileOrId;
  const variant = options.variant || null;
  const commandStyle = options.commandStyle || DEFAULT_COMMAND_STYLE;
  const engineMode = options.engineMode === 'global' ? 'global' : 'full';

  const cmdLine = formatHostCommandTokens(profile, variant, commandStyle);
  const subagentText = profile.supportsSubagents
    ? `${profile.subagentMechanism}(${profile.subagentToolHint})`
    : `flat-fallback(depth=0)`;
  const hookText = profile.supportsNativeHooks
    ? profile.supportsPreToolUse
      ? `native(${profile.hookKind})+MCP/pre-commit`
      : `native(${profile.hookKind})+MCP/pre-commit`
    : `MCP pre-gate + Git pre-commit`;
  const mcpText = profile.supportsMcp
    ? engineMode === 'global'
      ? `dev-coach(global)`
      : `dev-coach`
    : `cli`;

  const lines = [
    CHEAT_SHEET_START_MARKER,
    `> **${profile.displayName} 速查**：${cmdLine}`,
    `> 分身：\`${subagentText}\` | 门禁：${hookText} | MCP：\`${mcpText}\``,
    CHEAT_SHEET_END_MARKER,
  ];
  return lines.join('\n');
}

export function rewriteGlobalToolCommands(text) {
  return String(text || '').replace(
    /node\s+\.dev-coach\/scripts\/([A-Za-z0-9._-]+?)(?:\.mjs)?(?=\s|$|[`'")\]};,])/g,
    'dev-coach run $1'
  );
}

export function renderSkillForHost(rawSkillMd, options = {}) {
  const {
    hostId = 'agents',
    skillName = '',
    pair = null,
    variant = null,
    commandStyle = DEFAULT_COMMAND_STYLE,
    engineMode = 'full',
    includeCheatSheet,
  } = options;

  const profile = getHostCapabilityProfile(hostId);
  let text = stripAdapterCheatSheet(String(rawSkillMd || ''));
  const lineEnding = text.includes('\r\n') ? '\r\n' : '\n';

  let effectiveSkillName = String(skillName || '').trim();
  if (pair) {
    const targetVariant = variant || (commandStyle === 'en' ? 'en' : 'pinyin');
    const targetName = pair[targetVariant];
    if (!targetName) {
      throw new Error(`无效的目标技能变体: ${targetVariant}`);
    }
    effectiveSkillName = targetName;
    const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
    if (fmMatch) {
      const candidates = [pair.pinyin, pair.en, pair.legacy].filter(Boolean).map(escapeRegExp);
      const alternation = candidates.join('|');
      const nameRe = new RegExp(`^(name:\\s*)(?:${alternation})(\\s*)$`, 'm');
      const nextFm = fmMatch[1].replace(nameRe, `$1${targetName}$2`);
      const h1Re = new RegExp(`^(#\\s*)(?:${alternation})(?=[:：\\s]|$)`, 'm');
      const nextBody = fmMatch[2].replace(h1Re, `$1${targetName}`);
      text = `---${lineEnding}${nextFm}${lineEnding}---${lineEnding}${nextBody}`;
    }
  } else if (!effectiveSkillName) {
    const fmNameMatch = /^---\r?\n[\s\S]*?^name:\s*([^\r\n]+)\r?\n[\s\S]*?^---/m.exec(text);
    if (fmNameMatch) {
      effectiveSkillName = fmNameMatch[1].trim();
    }
  }

  const shouldInject =
    includeCheatSheet === true ||
    (includeCheatSheet !== false && CHEAT_SHEET_SKILL_SET.has(effectiveSkillName));

  if (engineMode === 'global') {
    text = rewriteGlobalToolCommands(text);
  }

  if (!shouldInject) {
    return text;
  }

  const cheatSheet = buildHostCheatSheet(profile, effectiveSkillName, {
    variant,
    commandStyle,
    engineMode,
  });
  const trimmedBody = text.replace(/[\r\n]+$/, '');
  const renderedCheatSheet = lineEnding === '\r\n'
    ? cheatSheet.replace(/\n/g, '\r\n')
    : cheatSheet;
  return `${trimmedBody}${lineEnding}${lineEnding}${renderedCheatSheet}${lineEnding}`;
}

export function renderCommandForHost(rawCommandMd, options = {}) {
  const {
    hostId = 'cursor',
    pair = null,
    variant = null,
    skillsRelDir = null,
    engineMode = 'full',
  } = options;
  const profile = getHostCapabilityProfile(hostId);
  let text = String(rawCommandMd || '');

  if (pair) {
    const targetVariant = variant || 'pinyin';
    const targetName = pair[targetVariant];
    if (!targetName) {
      throw new Error(`无效的目标指令变体: ${targetVariant}`);
    }
    const candidates = [pair.pinyin, pair.en, pair.legacy].filter(Boolean).map(escapeRegExp);
    const alternation = candidates.join('|');
    const h1Re = new RegExp(`^(#\\s*\\/)(?:${alternation})(?=[\\s—\\-]|$)`, 'm');
    const skillRefRe = new RegExp(`(\\.cursor\\/skills\\/)(?:${alternation})(\\/SKILL\\.md)`, 'g');
    text = text
      .replace(h1Re, `$1${targetName}`)
      .replace(skillRefRe, `$1${targetName}$2`);
  }

  const targetSkillsDir = skillsRelDir || profile.paths.skillsDir;
  if (targetSkillsDir && targetSkillsDir !== '.cursor/skills') {
    text = text.replace(/\.cursor\/skills\//g, `${targetSkillsDir}/`);
  }

  if (engineMode === 'global') {
    text = rewriteGlobalToolCommands(text);
  }

  return text;
}

export function renderOpenAiYamlForHost(rawYaml, pair, targetVariant) {
  const targetName = pair && pair[targetVariant];
  if (!targetName) {
    throw new Error(`无效的目标技能变体: ${targetVariant}`);
  }
  const candidates = [pair.pinyin, pair.en, pair.legacy].filter(Boolean).map(escapeRegExp);
  const alternation = candidates.join('|');
  const tokenRe = new RegExp(`(^|[^A-Za-z0-9_.-])([$/]?)(?:${alternation})(?=$|[^A-Za-z0-9_.-])`, 'g');
  return String(rawYaml || '').replace(tokenRe, `$1$2${targetName}`);
}
