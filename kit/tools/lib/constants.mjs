export const SUPPORTED_AGENTS = new Set(['cursor', 'codex', 'agents']);
export const SUPPORTED_MODES = new Set(['managed', 'stealth']);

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
]);

export const KIT_META_PREFIXES = [
  '.dev-coach/',
  '.cursor/',
  '.codex/',
  '.agents/',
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
export const WIND_WORD = ['wind', 'surf'].join('');
export const CLINE_WORD = ['cl', 'ine'].join('');
export const COPILOT_WORD = ['co', 'pilot'].join('');
export const COPILOT_RULE_NAME = `${COPILOT_WORD}-instructions.md`;

export const ROOT_CONFLICT_RULE_MAP = new Map([
  ['.cursorrules', { kind: 'cursorrules', reason: '旧版 Cursor 单文件规则' }],
  ['.cursorrules.md', { kind: 'cursorrules', reason: '旧版 Cursor 单文件规则' }],
  ['gemini.md', { kind: 'legacy-rule', reason: '非 Dev Coach 遗留 AI 规则文件' }],
  [`${CLAU_WORD}.md`, { kind: 'legacy-rule', reason: '非 Dev Coach 遗留 AI 规则文件' }],
  [`${CLAU_WORD}.local.md`, { kind: 'legacy-rule', reason: '非 Dev Coach 遗留 AI 规则文件' }],
  [`.${WIND_WORD}rules`, { kind: 'legacy-rule', reason: '非 Dev Coach 遗留 AI 规则文件' }],
  [`.${CLINE_WORD}rules`, { kind: 'legacy-rule', reason: '非 Dev Coach 遗留 AI 规则文件' }],
]);

export const SUBDIR_CONFLICT_RULE_MAP = new Map([
  ['agents.md', { kind: 'subdir-agents', reason: '子目录 AGENTS.md 与根规范冲突' }],
  ['agents.override.md', { kind: 'subdir-agents', reason: '子目录 AGENTS.override.md 与根规范冲突' }],
  ['.cursorrules', { kind: 'cursorrules', reason: '子目录旧版 Cursor 规则' }],
  ['.cursorrules.md', { kind: 'cursorrules', reason: '子目录旧版 Cursor 规则' }],
  ['gemini.md', { kind: 'legacy-rule', reason: '子目录遗留 AI 规则文件' }],
  [`${CLAU_WORD}.md`, { kind: 'legacy-rule', reason: '子目录遗留 AI 规则文件' }],
  [`${CLAU_WORD}.local.md`, { kind: 'legacy-rule', reason: '子目录遗留 AI 规则文件' }],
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

export const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export const REQUIRED_TOOL_LIB_FILES = [
  'constants.mjs',
  'fs-git.mjs',
  'toml.mjs',
  'spec.mjs',
  'env-wizard.mjs',
  'continue-detect.mjs',
  'code-refs.mjs',
];
