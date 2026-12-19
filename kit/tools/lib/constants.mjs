export const SUPPORTED_AGENTS = new Set([
  'cursor',
  'codex',
  'agents',
  'claudecode',
  'antigravity',
  'workbuddy',
  'deepseekharness',
  'hermes',
  'windsurfide',
  'clineext',
  'copilotcli',
  'opencodecli',
]);
export const EXPORT_TARGET_HOSTS = Object.freeze([
  'antigravity',
  'codex',
  'cursor',
  'workbuddy',
  'deepseekharness',
  'hermes',
]);
export const SUPPORTED_MODES = new Set(['managed', 'stealth']);

export const UNIFIED_INIT_COMMAND = 'dc-init';
export const LEGACY_INIT_COMMAND = 'first';
export const VALID_COMMAND_STYLES = new Set(['pinyin', 'en', 'both']);
export const DEFAULT_COMMAND_STYLE = 'both';
export const COMMAND_PAIRS = [
  { id: 'analyze', module: 'dev', pinyin: 'dc-jiexufenxi', en: 'dc-analyze', legacy: 'jiexufenxi' },
  { id: 'takeover', module: 'dev', pinyin: 'dc-jiexukaifa', en: 'dc-takeover', legacy: 'jiexukaifa' },
  { id: 'sync', module: 'dev', pinyin: 'dc-tongbu', en: 'dc-sync', legacy: null },
  { id: 'update', module: 'dev', pinyin: 'dc-gengxin', en: 'dc-update', legacy: 'gengxin' },
  { id: 'qa', module: 'qa', pinyin: 'dc-ceshijiaofu', en: 'dc-qa', legacy: 'ceshijiaofu' },
];

export const PRE_COMMIT_START_MARKER = '# dev-coach-pre-commit:start';
export const PRE_COMMIT_END_MARKER = '# dev-coach-pre-commit:end';
export const DEFAULT_ENGINE_DIR_NAME = '.dev-coach-engine';

export const PROJECT_RULES_START_MARKER = '<!-- project-rules:start -->';
export const PROJECT_RULES_END_MARKER = '<!-- project-rules:end -->';
export const DEV_START_MARKER = '<!-- dev-coach:start -->';
export const DEV_END_MARKER = '<!-- dev-coach:end -->';
export const QA_START_MARKER = '<!-- qa-coach:start -->';
export const QA_END_MARKER = '<!-- qa-coach:end -->';

export const AGENTS_MARKERS = Object.freeze({
  PROJECT_RULES_START: PROJECT_RULES_START_MARKER,
  PROJECT_RULES_END: PROJECT_RULES_END_MARKER,
  DEV_START: DEV_START_MARKER,
  DEV_END: DEV_END_MARKER,
  QA_START: QA_START_MARKER,
  QA_END: QA_END_MARKER,
});

export const KIT_INFRA_DIRS = new Set([
  '.git',
  '.dev-coach',
  '.dev-coach-tmp',
  'specs',
  'qa',
  '.cursor',
  '.codex',
  '.agents',
  '.agent',
  '.antigravity',
  '.workbuddy',
  '.deepseek',
  '.hermes',
  '.claude',
]);

export const KIT_META_PREFIXES = [
  '.dev-coach/',
  '.cursor/',
  '.codex/',
  '.agents/',
  '.agent/',
  '.antigravity/',
  '.workbuddy/',
  '.deepseek/',
  '.hermes/',
  '.claude/',
  'specs/',
  'qa/',
  '.git/',
  '.dev-coach-tmp/',
];

export const STEALTH_EXCLUDE_RULES = [
  '.dev-coach/',
  '.cursor/',
  '.codex/',
  '.agents/',
  '.agent/',
  '.antigravity/',
  '.workbuddy/',
  '.deepseek/',
  '.hermes/',
  '.claude/',
  'specs/',
  'qa/',
  '.dev-coach-tmp/',
];

export const RUNTIME_EXCLUDE_FILES = [
  '.dev-coach/checkpoints.json',
  '.dev-coach/config.json',
  '.dev-coach/milestone-progress.json',
  '.dev-coach/milestones/',
  '.dev-coach/.state.lock',
  '.dev-coach/legacy-archive/',
  '.dev-coach/steward-inbox.json',
  '.dev-coach/steward-inbox.md',
  '.dev-coach/steward-state.json',
  '.dev-coach/handoffs/',
  '.dev-coach/db-snapshots/',
  '.dev-coach/version-lock-summary.json',
];

export const RUNTIME_ARTIFACT_DIRS = new Set([
  'outputs',
  'output',
  '.runtime',
  'dist',
  'build',
  'target',
  '.next',
  '.nuxt',
  'out',
  '.venv',
  'venv',
  'env',
  'node_modules',
  'logs',
  'log',
  'tmp',
  'temp',
  'coverage',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
  '.cache',
  'site-packages',
  '__pypackages__',
  '.turbo',
  '.parcel-cache',
]);

export const CLAU_WORD = ['clau', 'de'].join('');
export const CLAU_RULE_FILE = `${CLAU_WORD.toUpperCase()}.md`;
export const CLAU_LOCAL_RULE_FILE = `${CLAU_WORD.toUpperCase()}.local.md`;
export const WIND_WORD = ['wind', 'surf'].join('');
export const CLINE_WORD = ['cl', 'ine'].join('');
export const COPILOT_WORD = ['co', 'pilot'].join('');
export const COPILOT_RULE_NAME = `${COPILOT_WORD}-instructions.md`;

export const ROOT_CONFLICT_RULE_MAP = new Map([
  ['.cursorrules', { kind: 'cursorrules', reason: '旧版 Cursor 单文件规则' }],
  ['.cursorrules.md', { kind: 'cursorrules', reason: '旧版 Cursor 单文件规则' }],
  ['gemini.md', { kind: 'legacy-rule', reason: '非 Dev Coach 遗留 AI 规则文件' }],
  [`.${WIND_WORD}rules`, { kind: 'legacy-rule', reason: '非 Dev Coach 遗留 AI 规则文件' }],
  [`.${CLINE_WORD}rules`, { kind: 'legacy-rule', reason: '非 Dev Coach 遗留 AI 规则文件' }],
]);

export const SUBDIR_CONFLICT_RULE_MAP = new Map([
  ['agents.md', { kind: 'subdir-agents', reason: '子目录 AGENTS.md 与根规范冲突' }],
  ['agents.override.md', { kind: 'subdir-agents', reason: '子目录 AGENTS.override.md 与根规范冲突' }],
  ['.cursorrules', { kind: 'cursorrules', reason: '子目录旧版 Cursor 规则' }],
  ['.cursorrules.md', { kind: 'cursorrules', reason: '子目录旧版 Cursor 规则' }],
  ['gemini.md', { kind: 'legacy-rule', reason: '子目录遗留 AI 规则文件' }],
  [`.${WIND_WORD}rules`, { kind: 'legacy-rule', reason: '子目录遗留 AI 规则文件' }],
  [`.${CLINE_WORD}rules`, { kind: 'legacy-rule', reason: '子目录遗留 AI 规则文件' }],
]);

export const CODE_FILE_EXT_RE =
  /\.(?:py|[cm]?[jt]sx?|go|rs|java|kt|rb|php|cs|c|cpp|h|hpp|vue|svelte|sh|bash|zsh|ps1|bat|cmd)$/i;

export const CODE_MANIFEST_NAME_RE =
  /^(?:package\.json|pyproject\.toml|go\.mod|cargo\.toml|makefile|dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/i;

export const DOC_SUBDIR_RE =
  /^(?:docs?|wiki|guides?|manuals?|adrs?|rfcs?|notes?|documentation)$/i;

export const TRUTH_REQUIREMENTS_RE =
  /^requirements(?:[._-][A-Za-z0-9._-]+)?\.(?:txt|in|lock)$/i;

export const TRUTH_API_RE =
  /^(?:openapi|swagger)\.(?:ya?ml|json)$/i;

export const SAFE_ENV_TEMPLATE_RE =
  /^\.env\.(?:example|sample|template)$/i;

export const HIGH_CONFIDENCE_SECRET_RULES = [
  {
    id: 'private-key',
    label: '私钥内容 (PRIVATE KEY)',
    regex: /-----BEGIN (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY-----/,
  },
  {
    id: 'api-key-sk',
    label: 'API Key (sk-...)',
    regex: /\b(?:sk-(?:proj-|live-|test-|svcacct-)?[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9_]{16,})\b/,
  },
  {
    id: 'aws-access-key',
    label: 'AWS Access Key',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  },
  {
    id: 'github-token',
    label: 'GitHub Token',
    regex: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  },
  {
    id: 'slack-token',
    label: 'Slack Token',
    regex: /\bxox(?:b|p|a|r|s)-[0-9A-Za-z-]{10,}\b/,
  },
  {
    id: 'google-api-key',
    label: 'Google API Key',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
];

export const DESTRUCTIVE_CMD_RULES = [
  {
    id: 'sql-drop',
    severity: 'critical',
    label: 'SQL DROP DATABASE/TABLE/SCHEMA',
    regex: /\bDROP\s+(?:DATABASE|TABLE|SCHEMA)\b/i,
  },
  {
    id: 'sql-truncate',
    severity: 'critical',
    label: 'SQL TRUNCATE',
    regex: /\bTRUNCATE\s+(?:TABLE\s+)?[A-Za-z0-9_."`[\]-]+/i,
  },
  {
    id: 'sql-delete-no-where',
    severity: 'critical',
    label: 'SQL DELETE FROM without WHERE',
    regex: /\bDELETE\s+FROM\s+[A-Za-z0-9_."`[\]-]+(?![^;]*\bWHERE\b)/i,
  },
  {
    id: 'prisma-migrate-reset',
    severity: 'critical',
    label: 'Prisma migrate reset',
    regex: /\bprisma\s+migrate\s+reset\b/i,
  },
  {
    id: 'force-reset-flag',
    severity: 'critical',
    label: '--force-reset',
    regex: /(?:^|\s)--force-reset(?:\s|$|=)/i,
  },
  {
    id: 'accept-data-loss-flag',
    severity: 'critical',
    label: '--accept-data-loss',
    regex: /(?:^|\s)--accept-data-loss(?:\s|$|=)/i,
  },
  {
    id: 'rm-rf',
    severity: 'critical',
    label: 'rm -rf',
    regex: /(?:^|[;&|]\s*|\s)rm\s+(?:-[A-Za-z]*r[A-Za-z]*f|-[A-Za-z]*f[A-Za-z]*r|--recursive\s+--force|--force\s+--recursive)\b/i,
  },
  {
    id: 'git-reset-hard',
    severity: 'critical',
    label: 'git reset --hard',
    regex: /\bgit\s+reset\s+--hard\b/i,
  },
];

export const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export const VALID_SCOPE_PROFILES = new Set(['personal', 'internal', 'production']);
export const DEFAULT_SCOPE_PROFILE = 'personal';

export const REQUIRED_TOOL_LIB_FILES = [
  'constants.mjs',
  'fs-git.mjs',
  'toml.mjs',
  'spec.mjs',
  'env-wizard.mjs',
  'continue-detect.mjs',
  'code-refs.mjs',
  'board-snapshot.mjs',
  'hub-registry.mjs',
  'secret-scrub.mjs',
  'steward-engine.mjs',
  'engine-paths.mjs',
  'global-runtime.mjs',
  'host-render.mjs',
  'secret-scan.mjs',
  'focus-guard.mjs',
];
