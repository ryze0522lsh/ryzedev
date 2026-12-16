#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  UNIFIED_INIT_COMMAND,
  LEGACY_INIT_COMMAND,
  COMMAND_PAIRS,
} from '../kit/tools/command-style.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ALL_DC_COMMANDS = [
  UNIFIED_INIT_COMMAND,
  ...COMMAND_PAIRS.flatMap((pair) => [pair.pinyin, pair.en]).filter(Boolean),
];

const LEGACY_COMMAND_NAMES = [
  LEGACY_INIT_COMMAND,
  ...COMMAND_PAIRS.map((pair) => pair.legacy).filter(Boolean),
];

const REQUIRED_SKILLS = [
  'dc-init',
  '00-auto-router',
  '01-grill-beginner',
  '02-spec-propose',
  '03-spec-apply',
  '04-spec-archive',
  '05-understand-first',
  '06-bug-fix',
  '07-time-machine',
  '08-subagent-dispatch',
  'dc-jiexufenxi',
  'dc-jiexukaifa',
  'dc-tongbu',
  'dc-gengxin',
];

const SUBAGENT_ROLES = [
  { name: 'coach-manager', readonly: false },
  { name: 'coach-explorer', readonly: true },
  { name: 'coach-worker', readonly: false },
  { name: 'coach-verifier', readonly: true },
];

const QA_REQUIRED_SKILLS = ['dc-ceshijiaofu'];

const REQUIRED_FILES = [
  'README.md',
  'BOOTSTRAP.md',
  'package.json',
  '.gitignore',
  '.gitattributes',
  'docs/architecture.md',
  'scripts/bootstrap.mjs',
  'scripts/repo-check.mjs',
  'scripts/e2e-test.mjs',
  'scripts/e2e-continue.mjs',
  'scripts/e2e-workflow-suite.mjs',
  'kit/adapters/codex-config.toml',
  ...SUBAGENT_ROLES.map((r) => `kit/agents/cursor/${r.name}.md`),
  ...SUBAGENT_ROLES.map((r) => `kit/agents/codex/${r.name}.toml`),
  'kit/commands/dc-init.md',
  'kit/commands/dc-gengxin.md',
  'kit/commands/dc-jiexufenxi.md',
  'kit/commands/dc-jiexukaifa.md',
  'kit/commands/dc-tongbu.md',
  'kit/rules/agents-entry.md',
  'kit/rules/project-rules-template.md',
  'kit/rules/cursor-rule.mdc',
  'kit/specs-init/project.md',
  'kit/specs-init/current-readme.md',
  'kit/specs-init/active-readme.md',
  'kit/specs-init/archive-readme.md',
  'kit/specs-init/backlog.md',
  'kit/specs-init/readme-nav.md',
  'kit/tools/doctor.mjs',
  'kit/tools/spec-check.mjs',
  'kit/tools/checkpoint.mjs',
  'kit/tools/board.mjs',
  'kit/tools/progress.mjs',
  'kit/tools/continue.mjs',
  'kit/tools/update.mjs',
  'kit/tools/command-style.mjs',
  'kit/tools/doc-sync.mjs',
  'kit/tools/worktree.mjs',
  'kit/tools/legacy-archive.mjs',
  ...REQUIRED_SKILLS.map((s) => `kit/skills/${s}/SKILL.md`),
  'qa-kit/rules/qa-agents-entry.md',
  'qa-kit/rules/qa-cursor-rule.mdc',
  'qa-kit/commands/dc-ceshijiaofu.md',
  'qa-kit/qa-init/reports-readme.md',
  'qa-kit/tools/qa-check.mjs',
  ...QA_REQUIRED_SKILLS.map((s) => `qa-kit/skills/${s}/SKILL.md`),
];

const CLI_TARGETS = [
  'scripts/bootstrap.mjs',
  'kit/tools/doctor.mjs',
  'kit/tools/spec-check.mjs',
  'kit/tools/checkpoint.mjs',
  'kit/tools/board.mjs',
  'kit/tools/progress.mjs',
  'kit/tools/continue.mjs',
  'kit/tools/update.mjs',
  'kit/tools/command-style.mjs',
  'kit/tools/doc-sync.mjs',
  'kit/tools/worktree.mjs',
  'kit/tools/legacy-archive.mjs',
  'qa-kit/tools/qa-check.mjs',
];

const checks = [];

function check(label, fn) {
  try {
    const detail = fn();
    checks.push({ ok: true, label, detail: detail || '通过' });
  } catch (err) {
    checks.push({ ok: false, label, detail: err.message });
  }
}

function collectFiles(dir, skipDirs = new Set(['.git', 'node_modules', '.dev-coach-tmp'])) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, skipDirs));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

check('源仓库根目录整洁校验 (无自部署污染)', () => {
  const forbiddenRootEntries = ['.dev-coach', '.cursor', '.codex', 'AGENTS.md', 'specs', '.dev-coach-tmp'];
  const found = forbiddenRootEntries.filter((name) => fs.existsSync(path.join(REPO_ROOT, name)));
  if (found.length > 0) {
    throw new Error(`源仓库根目录存在自部署或临时残留: ${found.join(', ')}`);
  }
  return '根目录整洁，无自部署或临时残留';
});

check('必需文件与目录结构完整性', () => {
  const missing = REQUIRED_FILES.filter((rel) => !fs.existsSync(path.join(REPO_ROOT, rel)));
  if (missing.length > 0) {
    throw new Error(`缺少必需文件: ${missing.join(', ')}`);
  }
  return `${REQUIRED_FILES.length} 个核心文件全部存在`;
});

check('零外部依赖校验 (package.json 与 node_modules)', () => {
  const pkgPath = path.join(REPO_ROOT, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  if (pkg.type !== 'module') {
    throw new Error('package.json 必须设置 "type": "module"');
  }
  for (const depField of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const obj = pkg[depField];
    if (obj && Object.keys(obj).length > 0) {
      throw new Error(`package.json 不允许声明 ${depField}`);
    }
  }
  if (fs.existsSync(path.join(REPO_ROOT, 'node_modules'))) {
    throw new Error('仓库内不允许存在 node_modules 目录');
  }
  return '无任何第三方依赖与 node_modules';
});

check('JS 模块内置导入与语法校验 (node --check)', () => {
  const mjsFiles = collectFiles(REPO_ROOT).filter((f) => f.endsWith('.mjs'));
  if (mjsFiles.length === 0) {
    throw new Error('未找到任何 .mjs 文件');
  }
  const importRe = /(?:import\s+(?:[^'"]+\s+from\s+)?|import\s*\(|require\s*\()\s*['"]([^'"]+)['"]/g;
  for (const file of mjsFiles) {
    execFileSync(process.execPath, ['--check', file], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const content = fs.readFileSync(file, 'utf8');
    let match;
    while ((match = importRe.exec(content)) !== null) {
      const spec = match[1];
      if (!spec.startsWith('node:') && !spec.startsWith('./') && !spec.startsWith('../')) {
        throw new Error(`${path.relative(REPO_ROOT, file)} 包含非内置依赖导入: ${spec}`);
      }
    }
  }
  const boardRaw = fs.readFileSync(path.join(REPO_ROOT, 'kit', 'tools', 'board.mjs'), 'utf8');
  const htmlMatch = /const DASHBOARD_HTML = (`[\s\S]*?`);\r?\n\r?\nconst server =/m.exec(boardRaw);
  if (!htmlMatch) {
    throw new Error('kit/tools/board.mjs 未找到 DASHBOARD_HTML 模板定义');
  }
  const boardHtml = vm.runInNewContext(htmlMatch[1]);
  const scriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(boardHtml);
  if (!scriptMatch) {
    throw new Error('kit/tools/board.mjs DASHBOARD_HTML 未找到内嵌 <script>');
  }
  new vm.Script(scriptMatch[1], { filename: 'board-dashboard-inline.js' });
  return `${mjsFiles.length} 个 .mjs 文件语法、内置导入及看板前端脚本校验通过`;
});

function assertSkillsValid(skillsRootRel, expectedSkills) {
  const skillsRoot = path.join(REPO_ROOT, skillsRootRel);
  const actualDirs = fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  if (JSON.stringify(actualDirs) !== JSON.stringify(expectedSkills.slice().sort())) {
    throw new Error(`${skillsRootRel} 技能目录列表不匹配: ${actualDirs.join(', ')}`);
  }
  for (const skill of expectedSkills) {
    const file = path.join(skillsRoot, skill, 'SKILL.md');
    const raw = fs.readFileSync(file, 'utf8');
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
    if (!m) {
      throw new Error(`${skillsRootRel}/${skill}/SKILL.md 缺少 YAML frontmatter`);
    }
    const fm = m[1];
    const body = m[2];
    const nameMatch = /^name:\s*(.+)$/m.exec(fm);
    const descMatch = /^description:\s*(.+)$/m.exec(fm);
    if (!nameMatch || nameMatch[1].trim() !== skill) {
      throw new Error(`${skillsRootRel}/${skill}/SKILL.md name 与目录名不一致`);
    }
    if (!descMatch || !descMatch[1].trim()) {
      throw new Error(`${skillsRootRel}/${skill}/SKILL.md 缺少 description`);
    }
    if (!body.trim()) {
      throw new Error(`${skillsRootRel}/${skill}/SKILL.md 正文为空`);
    }
  }
}

check('开发与测试技能 SKILL.md frontmatter 与正文完整性', () => {
  assertSkillsValid('kit/skills', REQUIRED_SKILLS);
  assertSkillsValid('qa-kit/skills', QA_REQUIRED_SKILLS);
  return `${REQUIRED_SKILLS.length} 个开发技能 + ${QA_REQUIRED_SKILLS.length} 个交付测试技能格式与内容完备`;
});

check('Cursor/Codex 适配模板、QA 命令与规格模板完整性', () => {
  const cursorRule = fs.readFileSync(path.join(REPO_ROOT, 'kit/rules/cursor-rule.mdc'), 'utf8');
  if (!/^---\r?\n[\s\S]*alwaysApply:\s*true[\s\S]*\r?\n---/m.test(cursorRule)) {
    throw new Error('kit/rules/cursor-rule.mdc 缺少 alwaysApply: true frontmatter');
  }
  for (const token of [
    '/dc-init',
    '/dc-tongbu',
    '/dc-sync',
    'prototype.md',
    'prototype.html',
    'architecture.md',
    'milestone.md',
    'coach-manager',
    'progress.mjs',
    'spec-check.mjs',
    'doc-sync.mjs',
    'worktree.mjs',
    'legacy-archive.mjs',
    'specs/backlog.md',
    '08-subagent-dispatch',
    '扁平',
    '/dc-ceshijiaofu',
    '/dc-qa',
    'project-rules:start',
    '沿用现有真实技术栈',
  ]) {
    if (!cursorRule.includes(token)) {
      throw new Error(`kit/rules/cursor-rule.mdc 缺少精简契约引用: ${token}`);
    }
  }
  const cursorRuleBytes = Buffer.byteLength(cursorRule, 'utf8');
  if (cursorRuleBytes >= 3000) {
    throw new Error(`kit/rules/cursor-rule.mdc 过长（${cursorRuleBytes} bytes），须保持精简常驻规则 (< 3000 bytes)`);
  }
  const codexToml = fs.readFileSync(path.join(REPO_ROOT, 'kit/adapters/codex-config.toml'), 'utf8');
  if (!codexToml.includes('approval_policy') || !codexToml.includes('sandbox_mode')) {
    throw new Error('kit/adapters/codex-config.toml 缺少关键安全配置项');
  }
  for (const token of [
    'multi_agent_v2 = true',
    'max_concurrent_threads_per_session = 6',
    'max_depth = 2',
    '[agents.coach-manager]',
    '[agents.coach-explorer]',
    '[agents.coach-worker]',
    '[agents.coach-verifier]',
    'config_file = "agents/coach-manager.toml"',
  ]) {
    if (!codexToml.includes(token)) {
      throw new Error(`kit/adapters/codex-config.toml 缺少多 Agent 子分身配置: ${token}`);
    }
  }
  if (/config_file\s*=\s*["']\.codex[\\/]/i.test(codexToml)) {
    throw new Error('kit/adapters/codex-config.toml 的 config_file 必须相对 .codex/ 目录（使用 agents/... 而非 .codex/agents/...）');
  }
  for (const role of SUBAGENT_ROLES) {
    const cursorAgentPath = path.join(REPO_ROOT, `kit/agents/cursor/${role.name}.md`);
    const cursorAgentRaw = fs.readFileSync(cursorAgentPath, 'utf8');
    const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(cursorAgentRaw);
    if (!fm) {
      throw new Error(`kit/agents/cursor/${role.name}.md 缺少 YAML frontmatter`);
    }
    const nameMatch = /^name:\s*(.+)$/m.exec(fm[1]);
    const descMatch = /^description:\s*(.+)$/m.exec(fm[1]);
    const roMatch = /^readonly:\s*(true|false)\s*$/m.exec(fm[1]);
    if (!nameMatch || nameMatch[1].trim() !== role.name) {
      throw new Error(`kit/agents/cursor/${role.name}.md name 与文件名不一致`);
    }
    if (!descMatch || !descMatch[1].trim()) {
      throw new Error(`kit/agents/cursor/${role.name}.md 缺少 description`);
    }
    if (!roMatch || roMatch[1] !== String(role.readonly)) {
      throw new Error(`kit/agents/cursor/${role.name}.md readonly 必须为 ${role.readonly}`);
    }
    if (!fm[2].trim()) {
      throw new Error(`kit/agents/cursor/${role.name}.md 正文为空`);
    }
    const codexAgentRaw = fs.readFileSync(path.join(REPO_ROOT, `kit/agents/codex/${role.name}.toml`), 'utf8');
    if (!new RegExp(`^name\\s*=\\s*["']${role.name}["']`, 'm').test(codexAgentRaw)) {
      throw new Error(`kit/agents/codex/${role.name}.toml 缺少匹配的 name = "${role.name}"`);
    }
    if (!codexAgentRaw.includes('developer_instructions')) {
      throw new Error(`kit/agents/codex/${role.name}.toml 缺少 developer_instructions`);
    }
  }
  const agentsEntry = fs.readFileSync(path.join(REPO_ROOT, 'kit/rules/agents-entry.md'), 'utf8');
  for (const skill of REQUIRED_SKILLS) {
    if (!agentsEntry.includes(skill)) {
      throw new Error(`kit/rules/agents-entry.md 未索引技能 ${skill}`);
    }
  }
  for (const token of [
    '/dc-jiexufenxi',
    '$dc-jiexufenxi',
    '/dc-analyze',
    '$dc-analyze',
    '/dc-jiexukaifa',
    '$dc-jiexukaifa',
    '/dc-takeover',
    '$dc-takeover',
    'continue.mjs',
  ]) {
    if (!agentsEntry.includes(token)) {
      throw new Error(`kit/rules/agents-entry.md 缺少接续索引引用: ${token}`);
    }
  }
  for (const token of ['/dc-gengxin', '$dc-gengxin', '/dc-update', '$dc-update', 'update.mjs']) {
    if (!agentsEntry.includes(token)) {
      throw new Error(`kit/rules/agents-entry.md 缺少更新索引引用: ${token}`);
    }
  }
  for (const token of [
    '/dc-init',
    '$dc-init',
    '/dc-tongbu',
    '$dc-tongbu',
    '/dc-sync',
    '$dc-sync',
    'command-style.mjs',
    'progress.mjs',
    'doc-sync.mjs',
    'worktree.mjs',
    'legacy-archive.mjs',
    '.dev-coach/legacy-archive/',
    'specs/backlog.md',
    'coach-manager',
    'prototype.md',
    'architecture.md',
    'milestone.md',
    '沿用项目现有技术栈',
    'project-rules:start',
  ]) {
    if (!agentsEntry.includes(token)) {
      throw new Error(`kit/rules/agents-entry.md 缺少新工作流/初始化引用: ${token}`);
    }
  }
  const agentsEntryBytes = Buffer.byteLength(agentsEntry, 'utf8');
  if (agentsEntryBytes >= 5000) {
    throw new Error(`kit/rules/agents-entry.md 过长（${agentsEntryBytes} bytes），须保持精简宪法与路由 (< 5000 bytes)`);
  }
  const projectRulesTpl = fs.readFileSync(path.join(REPO_ROOT, 'kit/rules/project-rules-template.md'), 'utf8');
  for (const token of [
    '{{PROJECT_NAME}}',
    '最高优先级',
    '项目定位与绝对红线',
    '技术栈与唯一运行',
    '核心目录与权威文档路由',
    '本项目避坑约定',
    '沿用真实技术栈',
  ]) {
    if (!projectRulesTpl.includes(token)) {
      throw new Error(`kit/rules/project-rules-template.md 缺少关键章节/占位: ${token}`);
    }
  }
  const cursorManager = fs.readFileSync(path.join(REPO_ROOT, 'kit/agents/cursor/coach-manager.md'), 'utf8');
  const codexManager = fs.readFileSync(path.join(REPO_ROOT, 'kit/agents/codex/coach-manager.toml'), 'utf8');
  for (const token of ['spec-check.mjs', 'progress.mjs', 'flat-fallback']) {
    if (!cursorManager.includes(token)) {
      throw new Error(`kit/agents/cursor/coach-manager.md 缺少关键契约引用: ${token}`);
    }
    if (!codexManager.includes(token)) {
      throw new Error(`kit/agents/codex/coach-manager.toml 缺少关键契约引用: ${token}`);
    }
  }
  const cursorVerifier = fs.readFileSync(path.join(REPO_ROOT, 'kit/agents/cursor/coach-verifier.md'), 'utf8');
  const codexVerifier = fs.readFileSync(path.join(REPO_ROOT, 'kit/agents/codex/coach-verifier.toml'), 'utf8');
  for (const token of ['doc-sync.mjs check --json', '只读']) {
    if (!cursorVerifier.includes(token)) {
      throw new Error(`kit/agents/cursor/coach-verifier.md 缺少关键契约引用: ${token}`);
    }
    if (!codexVerifier.includes(token)) {
      throw new Error(`kit/agents/codex/coach-verifier.toml 缺少关键契约引用: ${token}`);
    }
  }
  const cmdFirst = fs.readFileSync(path.join(REPO_ROOT, 'kit/commands/dc-init.md'), 'utf8');
  for (const token of ['.cursor/skills/dc-init/SKILL.md', 'doctor.mjs', 'progress.mjs', 'legacy-archive.mjs', '--agents', '--command-style', '重塑', 'project-rules:start']) {
    if (!cmdFirst.includes(token)) {
      throw new Error(`kit/commands/dc-init.md 缺少关键引用: ${token}`);
    }
  }
  const skillFirst = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/dc-init/SKILL.md'), 'utf8');
  for (const token of [
    '/dc-init',
    '$dc-init',
    '/dc-tongbu',
    '/dc-sync',
    '共 6 个',
    '共 11 个',
    'command-style.mjs',
    'doctor.mjs',
    'progress.mjs',
    'init-config',
    '--agents',
    '--command-style',
    '--fix-codex',
    '推荐',
    'continue.mjs analyze',
    'doc-sync.mjs scan-legacy',
    'legacy-archive.mjs',
    '.dev-coach/legacy-archive/',
    '重塑',
    'project-rules:start',
    'before-reshape',
    '.dev-coach/AGENTS.dev-coach.md',
    '反跳过红线',
    '内置 `/init`',
  ]) {
    if (!skillFirst.includes(token)) {
      throw new Error(`kit/skills/dc-init/SKILL.md 缺少关键引用: ${token}`);
    }
  }
  const cmdTongbu = fs.readFileSync(path.join(REPO_ROOT, 'kit/commands/dc-tongbu.md'), 'utf8');
  for (const token of [
    '.cursor/skills/dc-tongbu/SKILL.md',
    'doc-sync.mjs',
    'check --json',
    'scan-legacy --json',
    'spec-check.mjs',
    'specs/current/legacy-docs-index.md',
    '严禁修改业务源码',
  ]) {
    if (!cmdTongbu.includes(token)) {
      throw new Error(`kit/commands/dc-tongbu.md 缺少关键引用: ${token}`);
    }
  }
  const skillTongbu = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/dc-tongbu/SKILL.md'), 'utf8');
  for (const token of [
    '/dc-tongbu',
    '$dc-tongbu',
    '/dc-sync',
    '$dc-sync',
    'doc-sync.mjs',
    'check --json',
    'check --strict --json',
    'scan-legacy --json',
    'spec-check.mjs',
    'specs/current/legacy-docs-index.md',
    'specs/backlog.md',
    '只改规格文档',
    '默认只读不改原项目文档',
    '3~8 份',
  ]) {
    if (!skillTongbu.includes(token)) {
      throw new Error(`kit/skills/dc-tongbu/SKILL.md 缺少关键引用: ${token}`);
    }
  }
  const cmdGengxin = fs.readFileSync(path.join(REPO_ROOT, 'kit/commands/dc-gengxin.md'), 'utf8');
  if (!cmdGengxin.trim() || !cmdGengxin.includes('.cursor/skills/dc-gengxin/SKILL.md') || !cmdGengxin.includes('update.mjs')) {
    throw new Error('kit/commands/dc-gengxin.md 缺少 .cursor/skills/dc-gengxin/SKILL.md 或 update.mjs 引用');
  }
  const skillGengxin = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/dc-gengxin/SKILL.md'), 'utf8');
  for (const token of ['/dc-gengxin', '$dc-gengxin', '/dc-update', '$dc-update', 'update.mjs', '--check', '--source', 'doctor.mjs']) {
    if (!skillGengxin.includes(token)) {
      throw new Error(`kit/skills/dc-gengxin/SKILL.md 缺少关键引用: ${token}`);
    }
  }
  const cmdFenxi = fs.readFileSync(path.join(REPO_ROOT, 'kit/commands/dc-jiexufenxi.md'), 'utf8');
  if (!cmdFenxi.trim() || !cmdFenxi.includes('.cursor/skills/dc-jiexufenxi/SKILL.md') || !/严禁|禁止/.test(cmdFenxi)) {
    throw new Error('kit/commands/dc-jiexufenxi.md 缺少 .cursor/skills/dc-jiexufenxi/SKILL.md 引用或只读禁令');
  }
  const cmdKaifa = fs.readFileSync(path.join(REPO_ROOT, 'kit/commands/dc-jiexukaifa.md'), 'utf8');
  if (
    !cmdKaifa.trim() ||
    !cmdKaifa.includes('.cursor/skills/dc-jiexukaifa/SKILL.md') ||
    !cmdKaifa.includes('接盘交底报告') ||
    !cmdKaifa.includes('隐身')
  ) {
    throw new Error('kit/commands/dc-jiexukaifa.md 缺少 .cursor/skills/dc-jiexukaifa/SKILL.md 引用、接盘交底报告或隐身说明');
  }
  const skillFenxi = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/dc-jiexufenxi/SKILL.md'), 'utf8');
  for (const token of [
    '/dc-jiexufenxi',
    '$dc-jiexufenxi',
    '/dc-analyze',
    '$dc-analyze',
    'continue.mjs',
    'analyze',
    '推荐',
    'legacyDocs',
    'truthSources',
    'specs/current/legacy-docs-index.md',
    '/dc-tongbu',
    '/dc-sync',
    '1A/2A/3A',
  ]) {
    if (!skillFenxi.includes(token)) {
      throw new Error(`kit/skills/dc-jiexufenxi/SKILL.md 缺少关键引用: ${token}`);
    }
  }
  if (!/只读|不改/.test(skillFenxi)) {
    throw new Error('kit/skills/dc-jiexufenxi/SKILL.md 缺少只读/不改约束');
  }
  const skillKaifa = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/dc-jiexukaifa/SKILL.md'), 'utf8');
  for (const token of [
    '/dc-jiexukaifa',
    '$dc-jiexukaifa',
    '/dc-takeover',
    '$dc-takeover',
    'continue.mjs',
    'takeover',
    '接盘交底报告',
    'specs/',
    'legacyDocs',
    'truthSources',
    'specs/current/legacy-docs-index.md',
    'specs/backlog.md',
    '/dc-tongbu',
    '/dc-sync',
    '$dc-tongbu',
    '$dc-sync',
    '1A/2A/3A',
  ]) {
    if (!skillKaifa.includes(token)) {
      throw new Error(`kit/skills/dc-jiexukaifa/SKILL.md 缺少关键引用: ${token}`);
    }
  }
  const autoRouter = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/00-auto-router/SKILL.md'), 'utf8');
  for (const token of [
    'dc-init',
    '/dc-init',
    '$dc-init',
    'prototype.md',
    'architecture.md',
    'milestone.md',
    'dc-jiexufenxi',
    '/dc-jiexufenxi',
    '$dc-jiexufenxi',
    'dc-analyze',
    '/dc-analyze',
    '$dc-analyze',
    'dc-jiexukaifa',
    '/dc-jiexukaifa',
    '$dc-jiexukaifa',
    'dc-takeover',
    '/dc-takeover',
    '$dc-takeover',
    'dc-tongbu',
    '/dc-tongbu',
    '$dc-tongbu',
    'dc-sync',
    '/dc-sync',
    '$dc-sync',
    'doc-sync.mjs',
    'list-milestones',
    'in_progress',
    'worktree.mjs create --slug',
    'specs/backlog.md',
    'specs/active/<新slug>/',
    'dc-gengxin',
    '/dc-gengxin',
    '$dc-gengxin',
    'dc-update',
    '/dc-update',
    '$dc-update',
    'dc-ceshijiaofu',
    '/dc-ceshijiaofu',
    '$dc-ceshijiaofu',
    'dc-qa',
    '/dc-qa',
    '$dc-qa',
  ]) {
    if (!autoRouter.includes(token)) {
      throw new Error(`kit/skills/00-auto-router/SKILL.md 缺少路由引用: ${token}`);
    }
  }
  const skillPropose = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/02-spec-propose/SKILL.md'), 'utf8');
  for (const token of [
    'prototype.html',
    '原型需求',
    '免原型',
    '本里程碑解决的需求',
    '本里程碑开启的开发任务',
    'spec-check.mjs',
    'specs/active/*/plan.md',
    'list-milestones',
    '绝不修改任何业务源码',
    'worktree.mjs create --slug',
    'specs/backlog.md',
    '先改文档再改代码',
    '沿用项目当前真实技术栈',
    '严禁套用全新项目黄金技术栈',
  ]) {
    if (!skillPropose.includes(token)) {
      throw new Error(`kit/skills/02-spec-propose/SKILL.md 缺少新工作流门禁引用: ${token}`);
    }
  }
  const skillApply = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/03-spec-apply/SKILL.md'), 'utf8');
  for (const token of [
    'coach-manager',
    'progress.mjs',
    'flat-fallback',
    '同目录并发写代码护栏',
    'otherInProgressMilestones',
    'list-milestones',
    'switch-milestone',
    'worktree.mjs create --slug',
    '--slug <slug>',
    '.dev-coach/milestones/<slug>.json',
  ]) {
    if (!skillApply.includes(token)) {
      throw new Error(`kit/skills/03-spec-apply/SKILL.md 缺少编排/进度引用: ${token}`);
    }
  }
  const skillArchive = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/04-spec-archive/SKILL.md'), 'utf8');
  for (const token of [
    '里程碑',
    'progress.mjs',
    'specs/current/',
    'specs/archive/',
    'checkpoint.mjs',
    'doc-sync.mjs check --json',
    'specs/backlog.md',
    'list-milestones',
    'switch-milestone',
    'worktree.mjs remove',
    '--slug <slug>',
    '/dc-ceshijiaofu',
    '$dc-ceshijiaofu',
    '/dc-qa',
    '$dc-qa',
  ]) {
    if (!skillArchive.includes(token)) {
      throw new Error(`kit/skills/04-spec-archive/SKILL.md 缺少里程碑验收与衔接引用: ${token}`);
    }
  }
  const skillUnderstand = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/05-understand-first/SKILL.md'), 'utf8');
  for (const token of [
    'doc-sync.mjs scan-legacy --json',
    '1A',
    '2A',
    '3A',
    '3~8 份',
    'specs/current/legacy-docs-index.md',
    '只读不改',
    '代码永远优先于旧文档',
    '/dc-tongbu',
    '/dc-sync',
  ]) {
    if (!skillUnderstand.includes(token)) {
      throw new Error(`kit/skills/05-understand-first/SKILL.md 缺少存量核真引用: ${token}`);
    }
  }
  const skillBugFix = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/06-bug-fix/SKILL.md'), 'utf8');
  for (const token of [
    '3 轮熔断',
    'checkpoint.mjs save',
    'specs/current/',
    'specs/project.md',
    'doc-sync.mjs check --json',
    '/dc-ceshijiaofu',
    '/dc-qa',
  ]) {
    if (!skillBugFix.includes(token)) {
      throw new Error(`kit/skills/06-bug-fix/SKILL.md 缺少回归/同步引用: ${token}`);
    }
  }
  const skillDispatch = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/08-subagent-dispatch/SKILL.md'), 'utf8');
  for (const token of ['coach-manager', 'coach-explorer', 'coach-worker', 'coach-verifier', 'progress.mjs', 'flat-fallback', 'max_depth', 'Task']) {
    if (!skillDispatch.includes(token)) {
      throw new Error(`kit/skills/08-subagent-dispatch/SKILL.md 缺少分身编排/降级契约引用: ${token}`);
    }
  }
  const projectInit = fs.readFileSync(path.join(REPO_ROOT, 'kit/specs-init/project.md'), 'utf8');
  if (!projectInit.includes('{{PROJECT_NAME}}')) {
    throw new Error('kit/specs-init/project.md 缺少 {{PROJECT_NAME}} 占位符');
  }
  const backlogInit = fs.readFileSync(path.join(REPO_ROOT, 'kit/specs-init/backlog.md'), 'utf8');
  if (!backlogInit.includes('需求池') || !backlogInit.includes('待展开需求')) {
    throw new Error('kit/specs-init/backlog.md 缺少需求池或待展开需求模板结构');
  }
  const readmeNavInit = fs.readFileSync(path.join(REPO_ROOT, 'kit/specs-init/readme-nav.md'), 'utf8');
  for (const token of ['{{PROJECT_NAME}}', '.dev-coach/legacy-archive/', 'legacy-archive.mjs restore', 'specs/current/', 'qa/reports/']) {
    if (!readmeNavInit.includes(token)) {
      throw new Error(`kit/specs-init/readme-nav.md 缺少关键模板结构: ${token}`);
    }
  }

  const qaCursorRule = fs.readFileSync(path.join(REPO_ROOT, 'qa-kit/rules/qa-cursor-rule.mdc'), 'utf8');
  if (!/^---\r?\n[\s\S]*alwaysApply:\s*true[\s\S]*\r?\n---/m.test(qaCursorRule)) {
    throw new Error('qa-kit/rules/qa-cursor-rule.mdc 缺少 alwaysApply: true frontmatter');
  }
  const qaCmd = fs.readFileSync(path.join(REPO_ROOT, 'qa-kit/commands/dc-ceshijiaofu.md'), 'utf8');
  if (!qaCmd.trim() || !qaCmd.includes('.cursor/skills/dc-ceshijiaofu/SKILL.md')) {
    throw new Error('qa-kit/commands/dc-ceshijiaofu.md 内容缺失或未引用 .cursor/skills/dc-ceshijiaofu/SKILL.md');
  }
  const qaAgentsEntry = fs.readFileSync(path.join(REPO_ROOT, 'qa-kit/rules/qa-agents-entry.md'), 'utf8');
  if (
    !qaAgentsEntry.includes('/dc-ceshijiaofu') ||
    !qaAgentsEntry.includes('/dc-qa') ||
    !qaAgentsEntry.includes('.cursor/skills/dc-ceshijiaofu/SKILL.md') ||
    !qaAgentsEntry.includes('.codex/skills/dc-ceshijiaofu/SKILL.md')
  ) {
    throw new Error('qa-kit/rules/qa-agents-entry.md 缺少 Cursor/Codex dc-ceshijiaofu / dc-qa 触发引用');
  }
  const qaAgentsEntryBytes = Buffer.byteLength(qaAgentsEntry, 'utf8');
  if (qaAgentsEntryBytes >= 1500) {
    throw new Error(`qa-kit/rules/qa-agents-entry.md 过长（${qaAgentsEntryBytes} bytes），须保持精简静默触发 (< 1500 bytes)`);
  }
  const qaReportsReadme = fs.readFileSync(path.join(REPO_ROOT, 'qa-kit/qa-init/reports-readme.md'), 'utf8');
  for (const token of ['YYYY-MM-DD-release-test.md', 'YYYY-MM-DD-defects.md', 'P0', 'P1', 'P2', 'qa-check.mjs']) {
    if (!qaReportsReadme.includes(token)) {
      throw new Error(`qa-kit/qa-init/reports-readme.md 缺少关键说明: ${token}`);
    }
  }
  const qaSkill = fs.readFileSync(path.join(REPO_ROOT, 'qa-kit/skills/dc-ceshijiaofu/SKILL.md'), 'utf8');
  for (const token of ['doc-sync.mjs check --json', 'deadPaths', 'commandDrift']) {
    if (!qaSkill.includes(token)) {
      throw new Error(`qa-kit/skills/dc-ceshijiaofu/SKILL.md 缺少文档同步只读核验引用: ${token}`);
    }
  }
  return 'Cursor/Codex 配套规则、命令、配置与模板校验通过';
});

check('/dc-ceshijiaofu 核心约束与范围边界校验 (AC1 / AC2)', () => {
  const ac1Targets = [
    'qa-kit/commands/dc-ceshijiaofu.md',
    'qa-kit/skills/dc-ceshijiaofu/SKILL.md',
    'qa-kit/rules/qa-cursor-rule.mdc',
    'qa-kit/rules/qa-agents-entry.md',
    'kit/skills/00-auto-router/SKILL.md',
  ];
  const confirmRe = /确认后再.*修|确认前.*严禁/;
  for (const rel of ac1Targets) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    for (const kw of ['只测不改', 'qa/reports/', '缺陷单']) {
      if (!content.includes(kw)) {
        throw new Error(`${rel} 缺少 AC1 约束关键字: ${kw}`);
      }
    }
    if (!confirmRe.test(content)) {
      throw new Error(`${rel} 缺少“用户确认后再切去修复”的明确约束`);
    }
  }
  for (const rel of ac1Targets.slice(0, 4)) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    for (const kw of ['qa-check.mjs', '06-bug-fix']) {
      if (!content.includes(kw)) {
        throw new Error(`${rel} 缺少关键引用: ${kw}`);
      }
    }
  }

  if (fs.existsSync(path.join(REPO_ROOT, 'qa-kit/adapters/codex-config.toml'))) {
    throw new Error('不应保留冗余的 qa-kit/adapters/codex-config.toml');
  }
  const bootstrapSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts/bootstrap.mjs'), 'utf8');
  for (const banned of ['SUPPORTED_MODULES', '--modules']) {
    if (bootstrapSrc.includes(banned)) {
      throw new Error(`scripts/bootstrap.mjs 不应保留独立模块部署参数: ${banned}`);
    }
  }
  for (const rel of ['README.md', 'BOOTSTRAP.md', 'docs/architecture.md']) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    for (const banned of ['--modules qa', '--modules dev', '独立部署模式']) {
      if (content.includes(banned)) {
        throw new Error(`${rel} 不应包含独立部署流程说明: ${banned}`);
      }
    }
  }
  for (const rel of ['qa-kit/skills/dc-ceshijiaofu/SKILL.md', 'qa-kit/rules/qa-agents-entry.md']) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    if (content.includes('外部独立项目')) {
      throw new Error(`${rel} 不应包含“外部独立项目”定位`);
    }
  }
  return 'AC1（只测不改/报告与缺陷单/确认后再修）与 AC2（无独立部署流程）校验通过';
});

check('禁用词与定位约束全仓审计 (纯新手 / 仅 Cursor+Codex)', () => {
  const wA = ['op', 'en', 'sp', 'ec'].join('');
  const forbiddenFrameworkRe = new RegExp(
    `${wA}|${['op', 'en', '-sp', 'ec'].join('')}|${['op', 'en', '_sp', 'ec'].join('')}`,
    'i'
  );
  const wModeCn = String.fromCharCode(0x4e13, 0x5bb6);
  const wModeEn = ['ex', 'pert'].join('');
  const forbiddenModeRe = new RegExp(`${wModeCn}|\\b${wModeEn}\\b`, 'i');
  const otherIdes = [
    ['clau', 'de'].join(''),
    ['wind', 'surf'].join(''),
    ['cl', 'ine'].join(''),
    ['co', 'pilot'].join(''),
    ['anti', 'gravity'].join(''),
    ['op', 'en', 'co', 'de'].join(''),
  ];
  const forbiddenIdeRe = new RegExp(`\\b(?:${otherIdes.join('|')})\\b`, 'i');
  const stubRe = new RegExp(`\\b(?:FIX${'ME'}|T${'BD'})\\b|//\\s*TO${'DO'}\\b`);

  const allFiles = collectFiles(REPO_ROOT);
  for (const file of allFiles) {
    const rel = path.relative(REPO_ROOT, file);
    const content = fs.readFileSync(file, 'utf8');
    if (forbiddenFrameworkRe.test(content)) {
      throw new Error(`${rel} 命中禁止的外部框架词`);
    }
    if (forbiddenModeRe.test(content)) {
      throw new Error(`${rel} 命中非纯新手模式词`);
    }
    if (forbiddenIdeRe.test(content)) {
      throw new Error(`${rel} 命中非 Cursor/Codex 适配器词`);
    }
    if (file.endsWith('.mjs') && stubRe.test(content)) {
      throw new Error(`${rel} 存在未清理的占位注释`);
    }
  }
  return `已审计 ${allFiles.length} 个文件，零违规内容`;
});

check('工具脚本 --help CLI 冒烟检查', () => {
  const cliTargets = CLI_TARGETS;
  for (const rel of cliTargets) {
    const out = execFileSync(process.execPath, [path.join(REPO_ROOT, rel), '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (rel === 'scripts/bootstrap.mjs' && !out.includes('--command-style')) {
      throw new Error('scripts/bootstrap.mjs --help 缺少 --command-style 说明');
    }
    if (rel === 'kit/tools/doctor.mjs') {
      for (const flag of ['--target', '--json', '--fix-codex']) {
        if (!out.includes(flag)) {
          throw new Error(`kit/tools/doctor.mjs --help 缺少参数说明: ${flag}`);
        }
      }
    }
    if (rel === 'kit/tools/spec-check.mjs' && !out.includes('--stage')) {
      throw new Error('kit/tools/spec-check.mjs --help 缺少 --stage 说明');
    }
    if (rel === 'kit/tools/progress.mjs') {
      for (const sub of [
        'init-config',
        '--agents',
        '--command-style',
        '--slug',
        'get-config',
        'init-milestone',
        'update-task',
        'subagent',
        'checkpoint',
        'alert',
        'list-milestones',
        'switch-milestone',
        'status',
      ]) {
        if (!out.includes(sub)) {
          throw new Error(`kit/tools/progress.mjs --help 缺少子命令/参数说明: ${sub}`);
        }
      }
    }
    if (rel === 'kit/tools/command-style.mjs') {
      for (const flag of ['--get', '--set', '--target', '--json']) {
        if (!out.includes(flag)) {
          throw new Error(`kit/tools/command-style.mjs --help 缺少参数说明: ${flag}`);
        }
      }
    }
    if (rel === 'kit/tools/continue.mjs') {
      for (const sub of ['analyze', 'takeover', 'mode', 'clean-check', 'shell-off']) {
        if (!out.includes(sub)) {
          throw new Error(`kit/tools/continue.mjs --help 缺少子命令说明: ${sub}`);
        }
      }
    }
    if (rel === 'kit/tools/update.mjs') {
      for (const flag of ['--check', '--source', '--force', '--json']) {
        if (!out.includes(flag)) {
          throw new Error(`kit/tools/update.mjs --help 缺少参数说明: ${flag}`);
        }
      }
    }
    if (rel === 'kit/tools/doc-sync.mjs') {
      for (const token of ['check', 'scan-legacy', '--strict', '--target', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`kit/tools/doc-sync.mjs --help 缺少子命令/参数说明: ${token}`);
        }
      }
    }
    if (rel === 'kit/tools/worktree.mjs') {
      for (const token of ['create', 'list', 'remove', '--slug', '--delete-branch', '--force', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`kit/tools/worktree.mjs --help 缺少子命令/参数说明: ${token}`);
        }
      }
    }
    if (rel === 'kit/tools/legacy-archive.mjs') {
      for (const token of ['scan', 'archive', 'list', 'restore', '--mode', '--target', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`kit/tools/legacy-archive.mjs --help 缺少子命令/参数说明: ${token}`);
        }
      }
    }
  }
  return `${cliTargets.length} 个脚本 --help 全部退出 0`;
});

function expandBraceSegments(pattern) {
  const results = [pattern];
  let idx = 0;
  while (idx < results.length) {
    const cur = results[idx];
    const m = /^(.*?)\{([^{},]+(?:,[^{},]+)*)\}(.*)$/.exec(cur);
    if (!m) {
      idx += 1;
      continue;
    }
    results.splice(idx, 1, ...m[2].split(',').map((opt) => `${m[1]}${opt}${m[3]}`));
  }
  return results;
}

check('源仓库文档与代码一致性交叉审计 (README / BOOTSTRAP / architecture)', () => {
  const docFiles = ['README.md', 'BOOTSTRAP.md', 'docs/architecture.md'];
  const docContents = new Map(
    docFiles.map((rel) => [rel, fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')])
  );

  // 1. 全部有效 dc-* 指令均出现在 README.md、BOOTSTRAP.md、docs/architecture.md
  for (const rel of docFiles) {
    const content = docContents.get(rel);
    for (const cmd of ALL_DC_COMMANDS) {
      const cmdRe = new RegExp(`(?:^|[^A-Za-z0-9_./-])(?:\\/|\\$)${escapeRegExp(cmd)}(?=$|[^A-Za-z0-9_.-])`);
      if (!cmdRe.test(content)) {
        throw new Error(`${rel} 缺少有效指令说明: /${cmd} (或 $${cmd})`);
      }
    }
  }

  // 2. kit/tools/*.mjs 与 qa-kit/tools/*.mjs 全部工具脚本名均出现在 BOOTSTRAP.md 与 docs/architecture.md，并校验 12 工具全覆盖
  const devToolFiles = fs.readdirSync(path.join(REPO_ROOT, 'kit', 'tools')).filter((f) => f.endsWith('.mjs')).sort();
  const qaToolFiles = fs.readdirSync(path.join(REPO_ROOT, 'qa-kit', 'tools')).filter((f) => f.endsWith('.mjs')).sort();
  if (devToolFiles.length !== 11 || qaToolFiles.length !== 1) {
    throw new Error(`工具脚本数量异常: kit/tools=${devToolFiles.length} (期望 11), qa-kit/tools=${qaToolFiles.length} (期望 1)`);
  }
  for (const f of devToolFiles) {
    const rel = `kit/tools/${f}`;
    if (!REQUIRED_FILES.includes(rel)) {
      throw new Error(`REQUIRED_FILES 缺少工具脚本: ${rel}`);
    }
    if (!CLI_TARGETS.includes(rel)) {
      throw new Error(`CLI_TARGETS 缺少工具脚本: ${rel}`);
    }
  }
  for (const f of qaToolFiles) {
    const rel = `qa-kit/tools/${f}`;
    if (!REQUIRED_FILES.includes(rel)) {
      throw new Error(`REQUIRED_FILES 缺少工具脚本: ${rel}`);
    }
    if (!CLI_TARGETS.includes(rel)) {
      throw new Error(`CLI_TARGETS 缺少工具脚本: ${rel}`);
    }
  }
  const doctorSrc = fs.readFileSync(path.join(REPO_ROOT, 'kit', 'tools', 'doctor.mjs'), 'utf8');
  if (!doctorSrc.includes('legacy-archive.mjs')) {
    throw new Error('kit/tools/doctor.mjs 未将 legacy-archive.mjs 纳入开发工具校验清单');
  }
  const toolFiles = [...devToolFiles, ...qaToolFiles].sort();
  for (const rel of ['BOOTSTRAP.md', 'docs/architecture.md']) {
    const content = docContents.get(rel);
    for (const toolFile of toolFiles) {
      const toolRe = new RegExp(`(?<![A-Za-z0-9_.-])${escapeRegExp(toolFile)}(?![A-Za-z0-9_.-])`);
      if (!toolRe.test(content)) {
        throw new Error(`${rel} 缺少工具脚本说明: ${toolFile}`);
      }
    }
  }

  // 3. 三份文档中显式引用的仓库路径（排除 * 与 <...> 占位符）在磁盘上均存在
  const repoPathRe =
    /(?:^|[^A-Za-z0-9_.\-\/\\])((?:kit|qa-kit|scripts|docs)[\/\\](?:(?!<\/?(?:br|hr|img|p|div|span|code|strong|em|li|td|th)(?=[\s/>]))<[^>\s]+>|\{[^}\s]+\}|[^\s`'"\)\]\>,;，。、：）】”」』|(\[【<#（])*)/g;
  let checkedPathsCount = 0;
  for (const rel of docFiles) {
    const content = docContents.get(rel);
    repoPathRe.lastIndex = 0;
    let m;
    while ((m = repoPathRe.exec(content)) !== null) {
      const candidate = m[1]
        .replace(/\\/g, '/')
        .replace(/[.,:;!?]+$/, '')
        .replace(/(?<![\/\\*-])\*{2,}$|(?<![\/\\*.-])\*$/, '')
        .replace(/[.,:;!?]+$/, '');
      if (!candidate || candidate.includes('*') || candidate.includes('<') || candidate.includes('>')) {
        continue;
      }
      for (const targetRel of expandBraceSegments(candidate)) {
        const targetAbs = path.join(REPO_ROOT, ...targetRel.split('/').filter(Boolean));
        if (!fs.existsSync(targetAbs)) {
          throw new Error(`${rel} 引用了不存在的仓库路径: ${targetRel}`);
        }
        checkedPathsCount += 1;
      }
    }
  }

  // 4. 文档、规则、指令、技能与工具中彻底零残留旧无前缀指令
  const legacyCmdRe = new RegExp(
    `(?:^|[^A-Za-z0-9_.\\-\\/\\\\])([/$](?:${LEGACY_COMMAND_NAMES.map(escapeRegExp).join('|')}))(?=$|[^A-Za-z0-9_.\\-\\/\\\\])`,
    'g'
  );
  const legacyScanRoots = ['README.md', 'BOOTSTRAP.md', 'docs', 'kit', 'qa-kit'];
  let legacyScannedFiles = 0;
  for (const rootRel of legacyScanRoots) {
    const rootAbs = path.join(REPO_ROOT, rootRel);
    const targets = fs.statSync(rootAbs).isDirectory() ? collectFiles(rootAbs) : [rootAbs];
    for (const file of targets) {
      legacyScannedFiles += 1;
      const content = fs.readFileSync(file, 'utf8');
      legacyCmdRe.lastIndex = 0;
      const m = legacyCmdRe.exec(content);
      if (m) {
        throw new Error(`${path.relative(REPO_ROOT, file)} 仍残留旧无前缀指令: ${m[1]}`);
      }
    }
  }

  return `${ALL_DC_COMMANDS.length} 个有效指令、${toolFiles.length} 个工具脚本、${checkedPathsCount} 处文档仓库路径及 ${legacyScannedFiles} 个文件零旧指令残留全部通过`;
});

let failed = 0;
console.log('=== Dev Coach 套件源仓库自检与审计 ===');
for (const item of checks) {
  const icon = item.ok ? '✅' : '❌';
  if (!item.ok) failed += 1;
  console.log(`${icon} ${item.label}：${item.detail}`);
}

if (failed > 0) {
  console.error(`\n❌ 仓库检查未通过（共 ${failed} 项失败）`);
  process.exit(1);
}

console.log('\n🎉 仓库完整性、语法、规范与禁词审计全部通过！');
