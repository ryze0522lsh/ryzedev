#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const REQUIRED_SKILLS = [
  'first',
  '00-auto-router',
  '01-grill-beginner',
  '02-spec-propose',
  '03-spec-apply',
  '04-spec-archive',
  '05-understand-first',
  '06-bug-fix',
  '07-time-machine',
  '08-subagent-dispatch',
  'jiexufenxi',
  'jiexukaifa',
  'gengxin',
];

const SUBAGENT_ROLES = [
  { name: 'coach-manager', readonly: false },
  { name: 'coach-explorer', readonly: true },
  { name: 'coach-worker', readonly: false },
  { name: 'coach-verifier', readonly: true },
];

const QA_REQUIRED_SKILLS = ['ceshijiaofu'];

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
  'kit/commands/first.md',
  'kit/commands/gengxin.md',
  'kit/commands/jiexufenxi.md',
  'kit/commands/jiexukaifa.md',
  'kit/rules/agents-entry.md',
  'kit/rules/cursor-rule.mdc',
  'kit/specs-init/project.md',
  'kit/specs-init/current-readme.md',
  'kit/specs-init/active-readme.md',
  'kit/specs-init/archive-readme.md',
  'kit/tools/doctor.mjs',
  'kit/tools/spec-check.mjs',
  'kit/tools/checkpoint.mjs',
  'kit/tools/board.mjs',
  'kit/tools/progress.mjs',
  'kit/tools/continue.mjs',
  'kit/tools/update.mjs',
  ...REQUIRED_SKILLS.map((s) => `kit/skills/${s}/SKILL.md`),
  'qa-kit/rules/qa-agents-entry.md',
  'qa-kit/rules/qa-cursor-rule.mdc',
  'qa-kit/commands/ceshijiaofu.md',
  'qa-kit/qa-init/reports-readme.md',
  'qa-kit/tools/qa-check.mjs',
  ...QA_REQUIRED_SKILLS.map((s) => `qa-kit/skills/${s}/SKILL.md`),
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
    '/first',
    '$first',
    'prototype.md',
    'prototype.html',
    'architecture.md',
    'milestone.md',
    'coach-manager',
    'progress.mjs',
    'spec-check.mjs',
    '08-subagent-dispatch',
    '扁平',
    '/ceshijiaofu',
  ]) {
    if (!cursorRule.includes(token)) {
      throw new Error(`kit/rules/cursor-rule.mdc 缺少 R1-R5 关键契约引用: ${token}`);
    }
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
  for (const token of ['/jiexufenxi', '$jiexufenxi', '/jiexukaifa', '$jiexukaifa', 'continue.mjs']) {
    if (!agentsEntry.includes(token)) {
      throw new Error(`kit/rules/agents-entry.md 缺少接续索引引用: ${token}`);
    }
  }
  for (const token of ['/gengxin', '$gengxin', 'update.mjs']) {
    if (!agentsEntry.includes(token)) {
      throw new Error(`kit/rules/agents-entry.md 缺少更新索引引用: ${token}`);
    }
  }
  for (const token of [
    '/first',
    '$first',
    'progress.mjs',
    'coach-manager',
    'prototype.md',
    'architecture.md',
    'milestone.md',
  ]) {
    if (!agentsEntry.includes(token)) {
      throw new Error(`kit/rules/agents-entry.md 缺少新工作流/初始化引用: ${token}`);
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
  const cmdFirst = fs.readFileSync(path.join(REPO_ROOT, 'kit/commands/first.md'), 'utf8');
  for (const token of ['.cursor/skills/first/SKILL.md', 'doctor.mjs', 'progress.mjs']) {
    if (!cmdFirst.includes(token)) {
      throw new Error(`kit/commands/first.md 缺少关键引用: ${token}`);
    }
  }
  const skillFirst = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/first/SKILL.md'), 'utf8');
  for (const token of ['/first', '$first', 'doctor.mjs', 'progress.mjs', 'init-config', '--fix-codex', '推荐']) {
    if (!skillFirst.includes(token)) {
      throw new Error(`kit/skills/first/SKILL.md 缺少关键引用: ${token}`);
    }
  }
  const cmdGengxin = fs.readFileSync(path.join(REPO_ROOT, 'kit/commands/gengxin.md'), 'utf8');
  if (!cmdGengxin.trim() || !cmdGengxin.includes('.cursor/skills/gengxin/SKILL.md') || !cmdGengxin.includes('update.mjs')) {
    throw new Error('kit/commands/gengxin.md 缺少 .cursor/skills/gengxin/SKILL.md 或 update.mjs 引用');
  }
  const skillGengxin = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/gengxin/SKILL.md'), 'utf8');
  for (const token of ['/gengxin', '$gengxin', 'update.mjs', '--check', '--source', 'doctor.mjs']) {
    if (!skillGengxin.includes(token)) {
      throw new Error(`kit/skills/gengxin/SKILL.md 缺少关键引用: ${token}`);
    }
  }
  const cmdFenxi = fs.readFileSync(path.join(REPO_ROOT, 'kit/commands/jiexufenxi.md'), 'utf8');
  if (!cmdFenxi.trim() || !cmdFenxi.includes('.cursor/skills/jiexufenxi/SKILL.md') || !/严禁|禁止/.test(cmdFenxi)) {
    throw new Error('kit/commands/jiexufenxi.md 缺少 .cursor/skills/jiexufenxi/SKILL.md 引用或只读禁令');
  }
  const cmdKaifa = fs.readFileSync(path.join(REPO_ROOT, 'kit/commands/jiexukaifa.md'), 'utf8');
  if (
    !cmdKaifa.trim() ||
    !cmdKaifa.includes('.cursor/skills/jiexukaifa/SKILL.md') ||
    !cmdKaifa.includes('接盘交底报告') ||
    !cmdKaifa.includes('隐身')
  ) {
    throw new Error('kit/commands/jiexukaifa.md 缺少 .cursor/skills/jiexukaifa/SKILL.md 引用、接盘交底报告或隐身说明');
  }
  const skillFenxi = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/jiexufenxi/SKILL.md'), 'utf8');
  for (const token of ['/jiexufenxi', '$jiexufenxi', 'continue.mjs', 'analyze', '推荐']) {
    if (!skillFenxi.includes(token)) {
      throw new Error(`kit/skills/jiexufenxi/SKILL.md 缺少关键引用: ${token}`);
    }
  }
  if (!/只读|不改/.test(skillFenxi)) {
    throw new Error('kit/skills/jiexufenxi/SKILL.md 缺少只读/不改约束');
  }
  const skillKaifa = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/jiexukaifa/SKILL.md'), 'utf8');
  for (const token of ['/jiexukaifa', '$jiexukaifa', 'continue.mjs', 'takeover', '接盘交底报告', 'specs/']) {
    if (!skillKaifa.includes(token)) {
      throw new Error(`kit/skills/jiexukaifa/SKILL.md 缺少关键引用: ${token}`);
    }
  }
  const autoRouter = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/00-auto-router/SKILL.md'), 'utf8');
  for (const token of [
    'first',
    '/first',
    '$first',
    'prototype.md',
    'architecture.md',
    'milestone.md',
    'jiexufenxi',
    '/jiexufenxi',
    '$jiexufenxi',
    'jiexukaifa',
    '/jiexukaifa',
    '$jiexukaifa',
    'gengxin',
    '/gengxin',
    '$gengxin',
  ]) {
    if (!autoRouter.includes(token)) {
      throw new Error(`kit/skills/00-auto-router/SKILL.md 缺少路由引用: ${token}`);
    }
  }
  const skillPropose = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/02-spec-propose/SKILL.md'), 'utf8');
  for (const token of ['prototype.html', '本里程碑解决的需求', '本里程碑开启的开发任务', 'spec-check.mjs']) {
    if (!skillPropose.includes(token)) {
      throw new Error(`kit/skills/02-spec-propose/SKILL.md 缺少新工作流门禁引用: ${token}`);
    }
  }
  const skillApply = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/03-spec-apply/SKILL.md'), 'utf8');
  for (const token of ['coach-manager', 'progress.mjs', 'flat-fallback']) {
    if (!skillApply.includes(token)) {
      throw new Error(`kit/skills/03-spec-apply/SKILL.md 缺少编排/进度引用: ${token}`);
    }
  }
  const skillArchive = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/04-spec-archive/SKILL.md'), 'utf8');
  for (const token of ['里程碑', 'progress.mjs', 'specs/current/', 'specs/archive/', 'checkpoint.mjs', '/ceshijiaofu', '$ceshijiaofu']) {
    if (!skillArchive.includes(token)) {
      throw new Error(`kit/skills/04-spec-archive/SKILL.md 缺少里程碑验收与衔接引用: ${token}`);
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

  const qaCursorRule = fs.readFileSync(path.join(REPO_ROOT, 'qa-kit/rules/qa-cursor-rule.mdc'), 'utf8');
  if (!/^---\r?\n[\s\S]*alwaysApply:\s*true[\s\S]*\r?\n---/m.test(qaCursorRule)) {
    throw new Error('qa-kit/rules/qa-cursor-rule.mdc 缺少 alwaysApply: true frontmatter');
  }
  const qaCmd = fs.readFileSync(path.join(REPO_ROOT, 'qa-kit/commands/ceshijiaofu.md'), 'utf8');
  if (!qaCmd.trim() || !qaCmd.includes('.cursor/skills/ceshijiaofu/SKILL.md')) {
    throw new Error('qa-kit/commands/ceshijiaofu.md 内容缺失或未引用 .cursor/skills/ceshijiaofu/SKILL.md');
  }
  const qaAgentsEntry = fs.readFileSync(path.join(REPO_ROOT, 'qa-kit/rules/qa-agents-entry.md'), 'utf8');
  if (
    !qaAgentsEntry.includes('/ceshijiaofu') ||
    !qaAgentsEntry.includes('.cursor/skills/ceshijiaofu/SKILL.md') ||
    !qaAgentsEntry.includes('.codex/skills/ceshijiaofu/SKILL.md')
  ) {
    throw new Error('qa-kit/rules/qa-agents-entry.md 缺少 Cursor/Codex ceshijiaofu 触发引用');
  }
  const qaReportsReadme = fs.readFileSync(path.join(REPO_ROOT, 'qa-kit/qa-init/reports-readme.md'), 'utf8');
  for (const token of ['YYYY-MM-DD-release-test.md', 'YYYY-MM-DD-defects.md', 'P0', 'P1', 'P2', 'qa-check.mjs']) {
    if (!qaReportsReadme.includes(token)) {
      throw new Error(`qa-kit/qa-init/reports-readme.md 缺少关键说明: ${token}`);
    }
  }
  return 'Cursor/Codex 配套规则、命令、配置与模板校验通过';
});

check('/ceshijiaofu 核心约束与范围边界校验 (AC1 / AC2)', () => {
  const ac1Targets = [
    'qa-kit/commands/ceshijiaofu.md',
    'qa-kit/skills/ceshijiaofu/SKILL.md',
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
  for (const rel of ['qa-kit/skills/ceshijiaofu/SKILL.md', 'qa-kit/rules/qa-agents-entry.md']) {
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
  const cliTargets = [
    'scripts/bootstrap.mjs',
    'kit/tools/doctor.mjs',
    'kit/tools/spec-check.mjs',
    'kit/tools/checkpoint.mjs',
    'kit/tools/board.mjs',
    'kit/tools/progress.mjs',
    'kit/tools/continue.mjs',
    'kit/tools/update.mjs',
    'qa-kit/tools/qa-check.mjs',
  ];
  for (const rel of cliTargets) {
    const out = execFileSync(process.execPath, [path.join(REPO_ROOT, rel), '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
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
        'get-config',
        'init-milestone',
        'update-task',
        'subagent',
        'checkpoint',
        'alert',
        'status',
      ]) {
        if (!out.includes(sub)) {
          throw new Error(`kit/tools/progress.mjs --help 缺少子命令说明: ${sub}`);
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
  }
  return `${cliTargets.length} 个脚本 --help 全部退出 0`;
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
