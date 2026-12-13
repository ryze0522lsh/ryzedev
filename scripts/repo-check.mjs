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
  '00-auto-router',
  '01-grill-beginner',
  '02-spec-propose',
  '03-spec-apply',
  '04-spec-archive',
  '05-understand-first',
  '06-bug-fix',
  '07-time-machine',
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
  'kit/adapters/codex-config.toml',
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
  ...REQUIRED_SKILLS.map((s) => `kit/skills/${s}/SKILL.md`),
  'qa-kit/adapters/codex-config.toml',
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
  const codexToml = fs.readFileSync(path.join(REPO_ROOT, 'kit/adapters/codex-config.toml'), 'utf8');
  if (!codexToml.includes('approval_policy') || !codexToml.includes('sandbox_mode')) {
    throw new Error('kit/adapters/codex-config.toml 缺少关键安全配置项');
  }
  const agentsEntry = fs.readFileSync(path.join(REPO_ROOT, 'kit/rules/agents-entry.md'), 'utf8');
  for (const skill of REQUIRED_SKILLS) {
    if (!agentsEntry.includes(skill)) {
      throw new Error(`kit/rules/agents-entry.md 未索引技能 ${skill}`);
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
  const qaCodexToml = fs.readFileSync(path.join(REPO_ROOT, 'qa-kit/adapters/codex-config.toml'), 'utf8');
  if (!qaCodexToml.includes('approval_policy') || !qaCodexToml.includes('sandbox_mode')) {
    throw new Error('qa-kit/adapters/codex-config.toml 缺少关键安全配置项');
  }
  const qaCmd = fs.readFileSync(path.join(REPO_ROOT, 'qa-kit/commands/ceshijiaofu.md'), 'utf8');
  if (!qaCmd.trim() || !qaCmd.includes('ceshijiaofu')) {
    throw new Error('qa-kit/commands/ceshijiaofu.md 内容缺失或未引用 ceshijiaofu');
  }
  const qaAgentsEntry = fs.readFileSync(path.join(REPO_ROOT, 'qa-kit/rules/qa-agents-entry.md'), 'utf8');
  if (!qaAgentsEntry.includes('/ceshijiaofu') || !qaAgentsEntry.includes('qa-check.mjs')) {
    throw new Error('qa-kit/rules/qa-agents-entry.md 缺少 /ceshijiaofu 或 qa-check.mjs 引用');
  }
  return 'Cursor/Codex 双模块规则、命令、配置与模板校验通过';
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
    'qa-kit/tools/qa-check.mjs',
  ];
  for (const rel of cliTargets) {
    execFileSync(process.execPath, [path.join(REPO_ROOT, rel), '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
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
