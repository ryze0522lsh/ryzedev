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
import {
  REQUIRED_TOOL_LIB_FILES,
  EXPORT_TARGET_HOSTS,
} from '../kit/tools/lib/constants.mjs';
import {
  HOST_CAPABILITY_PROFILES,
  renderSkillForHost,
} from '../kit/tools/lib/host-render.mjs';
import { escapeRegExp } from '../kit/tools/lib/fs-git.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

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

const MANUAL_DEV_SKILLS = ['dc-init', 'dc-jiexufenxi', 'dc-jiexukaifa', 'dc-tongbu', 'dc-gengxin'];
const MANUAL_QA_SKILLS = ['dc-ceshijiaofu'];
const MANUAL_SKILLS_SET = new Set([...MANUAL_DEV_SKILLS, ...MANUAL_QA_SKILLS]);
const SLIMMED_SKILLS_SET = new Set([
  'dc-init',
  '00-auto-router',
  '02-spec-propose',
  '03-spec-apply',
  'dc-jiexukaifa',
  'dc-ceshijiaofu',
]);

const QA_REQUIRED_SKILLS = ['dc-ceshijiaofu'];

const REQUIRED_FILES = [
  'README.md',
  'BOOTSTRAP.md',
  'package.json',
  '.gitignore',
  '.gitattributes',
  'docs/architecture.md',
  'scripts/bootstrap.mjs',
  'scripts/install.mjs',
  'scripts/repo-check.mjs',
  'scripts/e2e-test.mjs',
  'scripts/e2e-continue.mjs',
  'scripts/e2e-workflow-suite.mjs',
  'scripts/test-runner.mjs',
  'scripts/tests/helpers/e2e-helpers.mjs',
  'scripts/tests/smoke.test.mjs',
  'scripts/tests/bootstrap-deploy.test.mjs',
  'scripts/tests/dc-init-and-style.test.mjs',
  'scripts/tests/spec-gates-and-lanes.test.mjs',
  'scripts/tests/spec-scope-guard.test.mjs',
  'scripts/tests/checkpoint-and-secrets.test.mjs',
  'scripts/tests/progress-and-worktree.test.mjs',
  'scripts/tests/board-server.test.mjs',
  'scripts/tests/doc-sync-and-archive.test.mjs',
  'scripts/tests/qa-delivery.test.mjs',
  'scripts/tests/update-and-shared-lib.test.mjs',
  'scripts/tests/workflow-scenarios.test.mjs',
  'scripts/tests/continue-analyze-takeover.test.mjs',
  'scripts/tests/continue-stealth-shelloff.test.mjs',
  'scripts/tests/continue-scenarios-adversarial.test.mjs',
  'scripts/tests/install-and-agents-adapter.test.mjs',
  'scripts/tests/hub-and-pet.test.mjs',
  'scripts/tests/adapters-and-steward.test.mjs',
  'scripts/tests/pain-points-mvp.test.mjs',
  'scripts/tests/pain-points-p1-p2.test.mjs',
  'scripts/tests/multi-host-export-and-skills.test.mjs',
  'scripts/tests/mcp-server-and-gates.test.mjs',
  'scripts/tests/focus-guard.test.mjs',
  'scripts/tests/global-setup-and-pet.test.mjs',
  'scripts/eval-skills.mjs',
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
  'kit/specs-init/glossary.md',
  'kit/specs-init/adr.md',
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
  'kit/tools/hub.mjs',
  'kit/tools/steward.mjs',
  'kit/tools/deploy-gate.mjs',
  'kit/tools/db-guard.mjs',
  'kit/tools/ui-lint.mjs',
  'kit/tools/version-guard.mjs',
  'kit/tools/packaging-gate.mjs',
  'kit/tools/perf-and-arch-check.mjs',
  'kit/tools/mcp-server.mjs',
  'kit/tools/export-plugin.mjs',
  'kit/tools/git-hook.mjs',
  'kit/tools/adapters/base.mjs',
  'kit/tools/adapters/lifecycle.mjs',
  'kit/tools/adapters/antigravity.mjs',
  'kit/tools/adapters/claudecode.mjs',
  'kit/tools/adapters/clineext.mjs',
  'kit/tools/adapters/codex.mjs',
  'kit/tools/adapters/copilotcli.mjs',
  'kit/tools/adapters/cursor.mjs',
  'kit/tools/adapters/deepseekharness.mjs',
  'kit/tools/adapters/generic-fs.mjs',
  'kit/tools/adapters/hermes.mjs',
  'kit/tools/adapters/opencodecli.mjs',
  'kit/tools/adapters/registry.mjs',
  'kit/tools/adapters/windsurfide.mjs',
  'kit/tools/adapters/workbuddy.mjs',
  'kit/tools/pet-widget/widget.mjs',
  ...REQUIRED_TOOL_LIB_FILES.map((f) => `kit/tools/lib/${f}`),
  ...REQUIRED_SKILLS.map((s) => `kit/skills/${s}/SKILL.md`),
  'kit/skills/dc-init/references/preview-and-reshape-templates.md',
  'kit/skills/00-auto-router/references/routing-examples.md',
  'kit/skills/02-spec-propose/references/gate-templates.md',
  'kit/skills/03-spec-apply/references/orchestration-and-breaker.md',
  'kit/skills/dc-jiexukaifa/references/takeover-and-lifecycle.md',
  ...MANUAL_DEV_SKILLS.map((s) => `kit/skills/${s}/agents/openai.yaml`),
  'qa-kit/rules/qa-agents-entry.md',
  'qa-kit/rules/qa-cursor-rule.mdc',
  'qa-kit/commands/dc-ceshijiaofu.md',
  'qa-kit/qa-init/reports-readme.md',
  'qa-kit/tools/qa-check.mjs',
  'qa-kit/tools/security-gate.mjs',
  'qa-kit/tools/visual-audit.mjs',
  ...QA_REQUIRED_SKILLS.map((s) => `qa-kit/skills/${s}/SKILL.md`),
  'qa-kit/skills/dc-ceshijiaofu/references/report-and-probe-templates.md',
  ...MANUAL_QA_SKILLS.map((s) => `qa-kit/skills/${s}/agents/openai.yaml`),
  'clients/pet-shell/bridge.mjs',
  'clients/pet-shell/index.html',
  'clients/pet-shell/launcher.mjs',
  'clients/pet-shell/linux-gtk-pet.py',
  'clients/pet-shell/README.md',
  'clients/pet-shell/src-tauri/tauri.conf.json',
];

const CLI_TARGETS = [
  'scripts/bootstrap.mjs',
  'scripts/install.mjs',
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
  'kit/tools/hub.mjs',
  'kit/tools/steward.mjs',
  'kit/tools/deploy-gate.mjs',
  'kit/tools/db-guard.mjs',
  'kit/tools/ui-lint.mjs',
  'kit/tools/version-guard.mjs',
  'kit/tools/packaging-gate.mjs',
  'kit/tools/perf-and-arch-check.mjs',
  'kit/tools/mcp-server.mjs',
  'kit/tools/export-plugin.mjs',
  'kit/tools/git-hook.mjs',
  'kit/tools/pet-widget/widget.mjs',
  'qa-kit/tools/qa-check.mjs',
  'qa-kit/tools/security-gate.mjs',
  'qa-kit/tools/visual-audit.mjs',
  'clients/pet-shell/bridge.mjs',
  'clients/pet-shell/launcher.mjs',
  'scripts/eval-skills.mjs',
  'scripts/test-runner.mjs',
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
  const forbiddenRootEntries = ['.dev-coach', '.cursor', '.codex', '.agents', 'AGENTS.md', 'specs', '.dev-coach-tmp'];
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

function extractModuleSpecifiers(code) {
  const specs = [];
  const len = code.length;
  let i = 0;
  let lastNonWs = '';
  let lastWord = '';
  const modeStack = [{ type: 'code', braceDepth: 0 }];
  let codeBuf = '';

  const isIdentChar = (ch) => /[A-Za-z0-9_$]/.test(ch);
  const canStartRegex = () => {
    if (!lastNonWs) return true;
    if ('([,;=!&|?:{~+-*%^<>'.includes(lastNonWs)) return true;
    if (lastNonWs === '}') return false;
    return /^(?:return|throw|case|in|of|typeof|void|delete|await|yield|else|do)$/.test(lastWord);
  };

  while (i < len) {
    const top = modeStack[modeStack.length - 1];
    const ch = code[i];

    if (top.type === 'template') {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '`') {
        modeStack.pop();
        lastNonWs = '`';
        lastWord = '';
        codeBuf += '""';
        i += 1;
        continue;
      }
      if (ch === '$' && code[i + 1] === '{') {
        modeStack.push({ type: 'code', braceDepth: 0 });
        lastNonWs = '{';
        lastWord = '';
        codeBuf += '${';
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    if (ch === '/' && code[i + 1] === '/') {
      i += 2;
      while (i < len && code[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === '/' && canStartRegex()) {
      i += 1;
      let inClass = false;
      while (i < len) {
        const rc = code[i];
        if (rc === '\\') {
          i += 2;
          continue;
        }
        if (rc === '[') inClass = true;
        else if (rc === ']' && inClass) inClass = false;
        else if (rc === '/' && !inClass) {
          i += 1;
          break;
        } else if (rc === '\n') {
          break;
        }
        i += 1;
      }
      while (i < len && /[a-z]/i.test(code[i])) i += 1;
      lastNonWs = '/';
      lastWord = '';
      codeBuf += '/re/';
      continue;
    }
    if (ch === '`') {
      modeStack.push({ type: 'template' });
      i += 1;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      const before = codeBuf.slice(-240);
      i += 1;
      let strVal = '';
      while (i < len) {
        const sc = code[i];
        if (sc === '\\') {
          strVal += code.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (sc === quote) {
          i += 1;
          break;
        }
        strVal += sc;
        i += 1;
      }
      if (
        /(?:^|[;{}\n])\s*(?:import|export)\s*(?:\*\s+as\s+[A-Za-z0-9_$]+\s+from|(?:\*|\{[^}]*\}|[A-Za-z0-9_$]+(?:\s*,\s*(?:\*\s+as\s+[A-Za-z0-9_$]+|\{[^}]*\}))?)\s+from)?\s*$/m.test(
          before
        ) ||
        /(?:^|[^A-Za-z0-9_$.])(?:import|require)\s*\(\s*$/.test(before)
      ) {
        specs.push(strVal);
      }
      lastNonWs = quote;
      lastWord = '';
      codeBuf += '""';
      continue;
    }

    if (ch === '{') {
      top.braceDepth += 1;
    } else if (ch === '}') {
      if (top.braceDepth === 0 && modeStack.length > 1) {
        modeStack.pop();
        lastNonWs = '}';
        lastWord = '';
        codeBuf += '}';
        i += 1;
        continue;
      }
      top.braceDepth = Math.max(0, top.braceDepth - 1);
    }

    if (!/\s/.test(ch)) {
      lastNonWs = ch;
      if (isIdentChar(ch)) {
        const prev = i > 0 ? code[i - 1] : '';
        if (isIdentChar(prev)) lastWord += ch;
        else lastWord = ch;
      } else {
        lastWord = '';
      }
    }
    codeBuf += ch;
    if (codeBuf.length > 512) codeBuf = codeBuf.slice(-256);
    i += 1;
  }
  return specs;
}

check('JS 模块内置导入与语法校验 (node --check)', () => {
  const mjsFiles = collectFiles(REPO_ROOT).filter((f) => f.endsWith('.mjs'));
  if (mjsFiles.length === 0) {
    throw new Error('未找到任何 .mjs 文件');
  }
  for (const file of mjsFiles) {
    execFileSync(process.execPath, ['--check', file], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, '/');
    const content = fs.readFileSync(file, 'utf8');
    for (const spec of extractModuleSpecifiers(content)) {
      if (!spec.startsWith('node:') && !spec.startsWith('./') && !spec.startsWith('../')) {
        throw new Error(`${rel} 包含非内置依赖导入: ${spec}`);
      }
      if (rel.startsWith('qa-kit/tools/') && !spec.startsWith('node:')) {
        throw new Error(`${rel} 必须保持自包含，仅允许导入 node:* 内置模块（发现: ${spec}）`);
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

  const hubRaw = fs.readFileSync(path.join(REPO_ROOT, 'kit', 'tools', 'hub.mjs'), 'utf8');
  for (const [varName, scriptName] of [
    ['HUB_DASHBOARD_HTML', 'hub-dashboard-inline.js'],
    ['PET_WIDGET_FALLBACK_HTML', 'hub-pet-fallback-inline.js'],
  ]) {
    const hubHtmlMatch = new RegExp(`const ${varName} = (\`[\\s\\S]*?\`);\\r?\\n`, 'm').exec(hubRaw);
    if (!hubHtmlMatch) {
      throw new Error(`kit/tools/hub.mjs 未找到 ${varName} 模板定义`);
    }
    const hubHtml = vm.runInNewContext(hubHtmlMatch[1]);
    const hubScriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(hubHtml);
    if (!hubScriptMatch) {
      throw new Error(`kit/tools/hub.mjs ${varName} 未找到内嵌 <script>`);
    }
    new vm.Script(hubScriptMatch[1], { filename: scriptName });
  }

  const petWidgetHtml = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import { renderPetWidgetHtml } from './kit/tools/pet-widget/widget.mjs'; process.stdout.write(renderPetWidgetHtml());",
    ],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  const petWidgetScriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(petWidgetHtml);
  if (!petWidgetScriptMatch) {
    throw new Error('kit/tools/pet-widget/widget.mjs renderPetWidgetHtml() 未找到内嵌 <script>');
  }
  new vm.Script(petWidgetScriptMatch[1], { filename: 'pet-widget-inline.js' });

  const petShellHtml = fs.readFileSync(path.join(REPO_ROOT, 'clients', 'pet-shell', 'index.html'), 'utf8');
  const petShellScriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(petShellHtml);
  if (!petShellScriptMatch) {
    throw new Error('clients/pet-shell/index.html 未找到内嵌 <script>');
  }
  new vm.Script(petShellScriptMatch[1], { filename: 'pet-shell-inline.js' });

  return `${mjsFiles.length} 个 .mjs 文件语法、内置导入、qa-kit 自包含及 4 端前端内嵌脚本校验通过`;
});

function readSkillBundle(skillDirRel) {
  const skillDirAbs = path.join(REPO_ROOT, skillDirRel);
  const parts = [fs.readFileSync(path.join(skillDirAbs, 'SKILL.md'), 'utf8')];
  const refsDir = path.join(skillDirAbs, 'references');
  if (fs.existsSync(refsDir)) {
    for (const entry of fs.readdirSync(refsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        parts.push(fs.readFileSync(path.join(refsDir, entry.name), 'utf8'));
      }
    }
  }
  return parts.join('\n\n');
}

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
    const skillDir = path.join(skillsRoot, skill);
    const file = path.join(skillDir, 'SKILL.md');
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

    const refsDir = path.join(skillDir, 'references');
    let refMdFiles = [];
    if (fs.existsSync(refsDir)) {
      const entries = fs.readdirSync(refsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) {
          throw new Error(`${skillsRootRel}/${skill}/references/${entry.name} 仅允许放置非空 .md 文件`);
        }
        const refContent = fs.readFileSync(path.join(refsDir, entry.name), 'utf8');
        if (!refContent.trim()) {
          throw new Error(`${skillsRootRel}/${skill}/references/${entry.name} 内容为空`);
        }
        refMdFiles.push(entry.name);
      }
    }

    const refLinkRe = /\breferences\/([A-Za-z0-9._-]+\.md)\b/g;
    const linkedRefs = [];
    let refMatch;
    while ((refMatch = refLinkRe.exec(body)) !== null) {
      const refTarget = path.join(refsDir, refMatch[1]);
      if (!fs.existsSync(refTarget) || !fs.readFileSync(refTarget, 'utf8').trim()) {
        throw new Error(`${skillsRootRel}/${skill}/SKILL.md 引用了缺失或空的 references/${refMatch[1]}`);
      }
      linkedRefs.push(refMatch[1]);
    }

    if (SLIMMED_SKILLS_SET.has(skill)) {
      const lineCount = raw.split(/\r?\n/).length;
      const byteCount = Buffer.byteLength(raw, 'utf8');
      if (lineCount > 110 || byteCount > 10000) {
        throw new Error(
          `${skillsRootRel}/${skill}/SKILL.md 瘦身超限（${lineCount} lines, ${byteCount} bytes；需 <= 110 lines 且 <= 10000 bytes）`
        );
      }
      if (refMdFiles.length === 0 || linkedRefs.length === 0) {
        throw new Error(`${skillsRootRel}/${skill} 必须包含并在 SKILL.md 中引用 references/*.md`);
      }
    }

    const yamlPath = path.join(skillDir, 'agents', 'openai.yaml');
    if (MANUAL_SKILLS_SET.has(skill)) {
      if (!fs.existsSync(yamlPath)) {
        throw new Error(`手动触发型技能缺少 ${skillsRootRel}/${skill}/agents/openai.yaml`);
      }
      const yamlRaw = fs.readFileSync(yamlPath, 'utf8');
      if (
        !/^interface:\s*$/m.test(yamlRaw) ||
        !/^\s+display_name:\s*\S+/m.test(yamlRaw) ||
        !/^\s+short_description:\s*\S+/m.test(yamlRaw)
      ) {
        throw new Error(`${skillsRootRel}/${skill}/agents/openai.yaml 缺少 interface 元数据字段`);
      }
      const promptMatch = /^\s+default_prompt:\s*(.+)$/m.exec(yamlRaw);
      if (!promptMatch || !promptMatch[1].includes(`$${skill}`)) {
        throw new Error(`${skillsRootRel}/${skill}/agents/openai.yaml default_prompt 必须包含 $${skill}`);
      }
      if (!/^policy:\s*$/m.test(yamlRaw) || !/^\s+allow_implicit_invocation:\s*false\s*$/m.test(yamlRaw)) {
        throw new Error(`${skillsRootRel}/${skill}/agents/openai.yaml 必须设置 policy.allow_implicit_invocation: false`);
      }
    } else if (fs.existsSync(yamlPath)) {
      throw new Error(`自动路由技能 ${skillsRootRel}/${skill} 不得设置 agents/openai.yaml (禁止禁用隐式触发)`);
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
  for (const token of ['重复踩坑', '机械检查', '回归测试']) {
    if (!projectRulesTpl.includes(token)) {
      throw new Error(`kit/rules/project-rules-template.md 缺少 P2 复盘约束: ${token}`);
    }
  }
  const cursorManager = fs.readFileSync(path.join(REPO_ROOT, 'kit/agents/cursor/coach-manager.md'), 'utf8');
  const codexManager = fs.readFileSync(path.join(REPO_ROOT, 'kit/agents/codex/coach-manager.toml'), 'utf8');
  for (const token of ['spec-check.mjs', '--check-scope', 'progress.mjs', 'flat-fallback', 'attack-the-premise', 'Axis 1', 'Axis 2', '实证']) {
    if (!cursorManager.includes(token)) {
      throw new Error(`kit/agents/cursor/coach-manager.md 缺少关键契约引用: ${token}`);
    }
    if (!codexManager.includes(token)) {
      throw new Error(`kit/agents/codex/coach-manager.toml 缺少关键契约引用: ${token}`);
    }
  }
  const cursorWorker = fs.readFileSync(path.join(REPO_ROOT, 'kit/agents/cursor/coach-worker.md'), 'utf8');
  const codexWorker = fs.readFileSync(path.join(REPO_ROOT, 'kit/agents/codex/coach-worker.toml'), 'utf8');
  for (const token of ['attack-the-premise', '<REDACTED>', '--check-scope']) {
    if (!cursorWorker.includes(token)) {
      throw new Error(`kit/agents/cursor/coach-worker.md 缺少关键契约引用: ${token}`);
    }
    if (!codexWorker.includes(token)) {
      throw new Error(`kit/agents/codex/coach-worker.toml 缺少关键契约引用: ${token}`);
    }
  }
  const cursorVerifier = fs.readFileSync(path.join(REPO_ROOT, 'kit/agents/cursor/coach-verifier.md'), 'utf8');
  const codexVerifier = fs.readFileSync(path.join(REPO_ROOT, 'kit/agents/codex/coach-verifier.toml'), 'utf8');
  for (const token of ['doc-sync.mjs check --json', '--check-scope', '只读', 'Axis 1', 'Axis 2', 'Spec', 'Standards', '实证']) {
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
  const skillFirstLines = skillFirst.split(/\r?\n/).length;
  const skillFirstBytes = Buffer.byteLength(skillFirst, 'utf8');
  if (skillFirstLines > 72 || skillFirstBytes > 8200) {
    throw new Error(`kit/skills/dc-init/SKILL.md 核心体积超限（${skillFirstLines} lines, ${skillFirstBytes} bytes；需 <= 72 lines 且 <= 8200 bytes）`);
  }
  const skillFirstBundle = readSkillBundle('kit/skills/dc-init');
  for (const token of [
    'dc-init',
    'dc-tongbu',
    'dc-sync',
    'command-style.mjs',
    'doctor.mjs',
    'progress.mjs',
    'init-config',
    '--agents',
    '--command-style',
    '推荐',
    'continue.mjs analyze',
    'doc-sync.mjs scan-legacy',
    'legacy-archive.mjs',
    '.dev-coach/legacy-archive/',
    '重塑',
    'project-rules:start',
    '.dev-coach/AGENTS.dev-coach.md',
    '反跳过红线',
    '宿主自带工程初始化',
    '自动探测',
    '预览确认卡',
    '05-understand-first',
    'dc-jiexufenxi',
    'dc-jiexukaifa',
  ]) {
    if (!skillFirst.includes(token)) {
      throw new Error(`kit/skills/dc-init/SKILL.md 缺少关键引用: ${token}`);
    }
  }
  for (const token of ['共 6 个', '共 11 个', 'before-reshape', '功能模块与标准目录结构', 'env-wizard', '<REDACTED>', 'qa/verify-', 'specs/glossary.md', 'specs/adr.md']) {
    if (!skillFirstBundle.includes(token)) {
      throw new Error(`kit/skills/dc-init 技能包 (SKILL + references) 缺少模板引用: ${token}`);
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
    'dc-tongbu',
    'dc-sync',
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
    'specs/glossary.md',
    'specs/adr.md',
    'hotspots',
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
  for (const token of ['dc-gengxin', 'dc-update', 'update.mjs', '--check', '--source', 'doctor.mjs']) {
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
    'dc-jiexufenxi',
    'dc-analyze',
    'continue.mjs',
    'analyze',
    '推荐',
    'legacyDocs',
    'truthSources',
    'specs/current/legacy-docs-index.md',
    'dc-tongbu',
    'dc-sync',
    '1A/2A/3A',
    'gitHistory',
    'envWizard',
    '<REDACTED>',
  ]) {
    if (!skillFenxi.includes(token)) {
      throw new Error(`kit/skills/dc-jiexufenxi/SKILL.md 缺少关键引用: ${token}`);
    }
  }
  if (!/只读|不改/.test(skillFenxi)) {
    throw new Error('kit/skills/dc-jiexufenxi/SKILL.md 缺少只读/不改约束');
  }
  const skillKaifa = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/dc-jiexukaifa/SKILL.md'), 'utf8');
  const skillKaifaBundle = readSkillBundle('kit/skills/dc-jiexukaifa');
  for (const token of ['env-wizard', '<REDACTED>', 'gitHistory']) {
    if (!skillKaifaBundle.includes(token)) {
      throw new Error(`kit/skills/dc-jiexukaifa 技能包缺少 P2 向导/动机引用: ${token}`);
    }
  }
  for (const token of [
    'dc-jiexukaifa',
    'dc-takeover',
    'continue.mjs',
    'takeover',
    '接盘交底报告',
    'specs/',
    'legacyDocs',
    'truthSources',
    'specs/current/legacy-docs-index.md',
    'specs/backlog.md',
    'dc-tongbu',
    'dc-sync',
    '1A/2A/3A',
  ]) {
    if (!skillKaifa.includes(token)) {
      throw new Error(`kit/skills/dc-jiexukaifa/SKILL.md 缺少关键引用: ${token}`);
    }
  }
  const autoRouter = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/00-auto-router/SKILL.md'), 'utf8');
  for (const token of [
    'dc-init',
    'prototype.md',
    'architecture.md',
    'milestone.md',
    'dc-jiexufenxi',
    'dc-analyze',
    'dc-jiexukaifa',
    'dc-takeover',
    'dc-tongbu',
    'dc-sync',
    'doc-sync.mjs',
    'list-milestones',
    'in_progress',
    'worktree.mjs create --slug',
    'specs/backlog.md',
    'specs/active/<新slug>/',
    'dc-gengxin',
    'dc-update',
    'dc-ceshijiaofu',
    'dc-qa',
  ]) {
    if (!autoRouter.includes(token)) {
      throw new Error(`kit/skills/00-auto-router/SKILL.md 缺少路由引用: ${token}`);
    }
  }
  const skillRouter = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/00-auto-router/SKILL.md'), 'utf8');
  for (const token of ['S 级', 'M 级', 'L 级', 'specs/active/']) {
    if (!skillRouter.includes(token)) {
      throw new Error(`kit/skills/00-auto-router/SKILL.md 缺少 S/M/L 车道引用: ${token}`);
    }
  }
  const skillGrill = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/01-grill-beginner/SKILL.md'), 'utf8');
  for (const token of ['S 级', 'M 级', 'L 级', 'checkpoint.mjs save']) {
    if (!skillGrill.includes(token)) {
      throw new Error(`kit/skills/01-grill-beginner/SKILL.md 缺少 S/M/L 车道引用: ${token}`);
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
    '风险等级',
    '预计新增/修改的文件',
    '明确不触碰的既有文件/模块',
    '--check-scope',
    'specs/glossary.md',
    'specs/adr.md',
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
    'attack-the-premise',
    'S 级',
    'M 级',
    'L 级',
    '--check-scope',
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
    'dc-ceshijiaofu',
    'dc-qa',
    'S 级',
    'M 级',
    'L 级',
    'specs/glossary.md',
    'specs/adr.md',
    'qa/verify-',
    'hotspots',
    '机械检查',
    '回归测试',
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
    'dc-tongbu',
    'dc-sync',
    'git log',
    '设计动机',
    'specs/glossary.md',
    'specs/adr.md',
    'hotspots',
  ]) {
    if (!skillUnderstand.includes(token)) {
      throw new Error(`kit/skills/05-understand-first/SKILL.md 缺少存量核真引用: ${token}`);
    }
  }
  const skillBugFix = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/06-bug-fix/SKILL.md'), 'utf8');
  for (const token of [
    '3 轮熔断',
    'attack-the-premise',
    '7 级复现反馈环',
    '<REDACTED>',
    'checkpoint.mjs save',
    'specs/current/',
    'specs/project.md',
    'doc-sync.mjs check --json',
    'dc-ceshijiaofu',
    'dc-qa',
    '机械检查',
    '回归测试',
    'sandboxReadonlyGit',
    '--fallback-backup',
  ]) {
    if (!skillBugFix.includes(token)) {
      throw new Error(`kit/skills/06-bug-fix/SKILL.md 缺少回归/同步引用: ${token}`);
    }
  }
  const skillDispatch = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/08-subagent-dispatch/SKILL.md'), 'utf8');
  for (const token of ['coach-manager', 'coach-explorer', 'coach-worker', 'coach-verifier', 'progress.mjs', 'manager-nested', 'flat-fallback', 'Axis 1', 'Axis 2', '实证']) {
    if (!skillDispatch.includes(token)) {
      throw new Error(`kit/skills/08-subagent-dispatch/SKILL.md 缺少分身编排/降级契约引用: ${token}`);
    }
  }
  const glossaryInit = fs.readFileSync(path.join(REPO_ROOT, 'kit/specs-init/glossary.md'), 'utf8');
  if (!glossaryInit.includes('术语') || !glossaryInit.includes('禁用别名')) {
    throw new Error('kit/specs-init/glossary.md 缺少术语表结构');
  }
  const adrInit = fs.readFileSync(path.join(REPO_ROOT, 'kit/specs-init/adr.md'), 'utf8');
  if (!adrInit.includes('ADR-001') || !adrInit.includes('背景与动机')) {
    throw new Error('kit/specs-init/adr.md 缺少简明 ADR 结构');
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
  const qaSkillBundle = readSkillBundle('qa-kit/skills/dc-ceshijiaofu');
  for (const token of ['doc-sync.mjs check --json', 'deadPaths', 'commandDrift', 'qa/verify-']) {
    if (!qaSkill.includes(token)) {
      throw new Error(`qa-kit/skills/dc-ceshijiaofu/SKILL.md 缺少文档同步/剧本引用: ${token}`);
    }
  }
  if (!qaSkillBundle.includes('verify-<app>')) {
    throw new Error('qa-kit/skills/dc-ceshijiaofu 技能包缺少 verify-<app> 剧本模板');
  }
  return 'Cursor/Codex 配套规则、命令、配置与模板校验通过';
});

check('R3 核心 SKILL.md 宿主无关性审计 (零宿主硬编码)', () => {
  const coreSkillFiles = [
    ...REQUIRED_SKILLS.map((s) => `kit/skills/${s}/SKILL.md`),
    ...QA_REQUIRED_SKILLS.map((s) => `qa-kit/skills/${s}/SKILL.md`),
  ];
  const forbiddenCoreRules = [
    {
      label: '宿主专有名词',
      re: /\b(?:Cursor|Codex|Claude\s*Code|ClaudeCode|Antigravity|WorkBuddy|DeepSeek\s*Harness|Hermes)\b/i,
    },
    {
      label: '宿主点目录路径',
      re: /(?:\.cursor|\.codex|\.claude|\.agent|\.antigravity|\.workbuddy|\.deepseek|\.hermes)\//i,
    },
    {
      label: 'Codex 专属 openai.yaml',
      re: /\bopenai\.yaml\b/i,
    },
    {
      label: '宿主指令前缀 (/dc- 或 $dc-)',
      re: /(?:^|[^A-Za-z0-9_.\-/\\])(?:\/dc-|\$dc-)/,
    },
    {
      label: 'Codex 专属子分身参数',
      re: /\b(?:max_depth|max_concurrent_threads_per_session|resume_agent|send_input)\b/,
    },
    {
      label: 'Cursor Task 工具名',
      re: /Task\s*工具|\bTask\s+tool\b/i,
    },
    {
      label: 'Codex 沙箱 CLI 参数',
      re: /-s\s+(?:workspace-write|danger-full-access)/,
    },
  ];
  for (const rel of coreSkillFiles) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    for (const rule of forbiddenCoreRules) {
      const m = rule.re.exec(content);
      if (m) {
        throw new Error(`${rel} 违反核心 SKILL.md 宿主无关规范 (${rule.label}): ${m[0]}`);
      }
    }
  }
  return `${coreSkillFiles.length} 个核心 SKILL.md 零宿主硬编码`;
});

check('反发散与主路径收敛契约完整性审计', () => {
  const grillSkill = fs.readFileSync(path.join(REPO_ROOT, 'kit/skills/01-grill-beginner/SKILL.md'), 'utf8');
  for (const token of ['Fail-Fast', '数据永久丢失', '安全/凭据泄密', '资金/计费错误', 'specs/backlog.md']) {
    if (!grillSkill.includes(token)) {
      throw new Error(`kit/skills/01-grill-beginner/SKILL.md 缺少反发散契约: ${token}`);
    }
  }
  const gateTpl = fs.readFileSync(
    path.join(REPO_ROOT, 'kit/skills/02-spec-propose/references/gate-templates.md'),
    'utf8'
  );
  for (const token of ['目标使用场景', '明确不管的场景与异常', 'Fail-Fast']) {
    if (!gateTpl.includes(token)) {
      throw new Error(`kit/skills/02-spec-propose/references/gate-templates.md 缺少反发散模板: ${token}`);
    }
  }
  const verifier = fs.readFileSync(path.join(REPO_ROOT, 'kit/agents/cursor/coach-verifier.md'), 'utf8');
  for (const token of ['--check-focus', 'EXCLUDED_SCENARIO_VIOLATION', '吹毛求疵']) {
    if (!verifier.includes(token)) {
      throw new Error(`kit/agents/cursor/coach-verifier.md 缺少反发散审查契约: ${token}`);
    }
  }
  return '反发散提问、brief 排除契约与双轴防吹毛求疵规则校验通过';
});

check('R3 六宿主能力协商渲染与体积预算审计', () => {
  const allCoreSkills = [
    ...REQUIRED_SKILLS.map((s) => ({ skill: s, rel: `kit/skills/${s}/SKILL.md` })),
    ...QA_REQUIRED_SKILLS.map((s) => ({ skill: s, rel: `qa-kit/skills/${s}/SKILL.md` })),
  ];
  const expectedHostTokens = {
    cursor: ['/dc-init', '/dc-jiexufenxi', '/dc-tongbu', 'Task', 'Cursor 速查'],
    codex: ['$dc-init', '$dc-jiexufenxi', '$dc-tongbu', '--fix-codex', '内置 `/init`', 'max_depth=2', 'Codex CLI 速查'],
    antigravity: ['/dc-init', '.agent/workflows/', 'MCP pre-gate + Git pre-commit', 'Antigravity 速查'],
    workbuddy: ['/dc-init', 'MCP pre-gate + Git pre-commit', 'WorkBuddy 速查'],
    deepseekharness: ['自然语言/MCP 触发', 'flat-fallback(depth=0)', 'DeepSeek Harness 速查'],
    hermes: ['/dc-init', 'MCP pre-gate + Git pre-commit', 'Hermes 速查'],
  };
  for (const hostId of EXPORT_TARGET_HOSTS) {
    if (!HOST_CAPABILITY_PROFILES[hostId]) {
      throw new Error(`HOST_CAPABILITY_PROFILES 缺少目标宿主: ${hostId}`);
    }
    for (const { skill, rel } of allCoreSkills) {
      const raw = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      const rendered = renderSkillForHost(raw, {
        hostId,
        skillName: skill,
        commandStyle: 'both',
      });
      if (SLIMMED_SKILLS_SET.has(skill)) {
        const lineCount = rendered.split(/\r?\n/).length;
        const byteCount = Buffer.byteLength(rendered, 'utf8');
        if (lineCount > 110 || byteCount > 10000) {
          throw new Error(
            `${hostId} 渲染后 ${skill}/SKILL.md 超出瘦身预算 (${lineCount} lines, ${byteCount} bytes; 需 <= 110L 且 <= 10000B)`
          );
        }
      }
      if (skill === 'dc-init') {
        for (const token of expectedHostTokens[hostId] || []) {
          if (!rendered.includes(token)) {
            throw new Error(`${hostId} 渲染后 dc-init/SKILL.md 缺少宿主速查契约: ${token}`);
          }
        }
      }
    }
  }
  return `${EXPORT_TARGET_HOSTS.length} 个目标宿主 × ${allCoreSkills.length} 个技能渲染与体积预算校验通过`;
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

check('禁用词与定位约束全仓审计 (纯新手 / 禁外部框架与高阶模式)', () => {
  const wA = ['op', 'en', 'sp', 'ec'].join('');
  const forbiddenFrameworkRe = new RegExp(
    `${wA}|${['op', 'en', '-sp', 'ec'].join('')}|${['op', 'en', '_sp', 'ec'].join('')}`,
    'i'
  );
  const wModeCn = String.fromCharCode(0x4e13, 0x5bb6);
  const wModeEn = ['ex', 'pert'].join('');
  const forbiddenModeRe = new RegExp(`${wModeCn}|\\b${wModeEn}\\b`, 'i');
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
    if (file.endsWith('.mjs') && stubRe.test(content)) {
      throw new Error(`${rel} 存在未清理的占位注释`);
    }
  }
  return `已审计 ${allFiles.length} 个文件，零违规内容`;
});

check('工具脚本 --help CLI 冒烟检查', () => {
  const discoveredDevTools = fs
    .readdirSync(path.join(REPO_ROOT, 'kit', 'tools'))
    .filter((f) => f.endsWith('.mjs'))
    .sort()
    .map((f) => `kit/tools/${f}`);
  const discoveredQaTools = fs
    .readdirSync(path.join(REPO_ROOT, 'qa-kit', 'tools'))
    .filter((f) => f.endsWith('.mjs'))
    .sort()
    .map((f) => `qa-kit/tools/${f}`);
  const cliTargets = [...new Set([...CLI_TARGETS, ...discoveredDevTools, ...discoveredQaTools])];
  for (const rel of cliTargets) {
    const out = execFileSync(process.execPath, [path.join(REPO_ROOT, rel), '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (rel === 'scripts/bootstrap.mjs') {
      for (const flag of ['--command-style', '--engine-mode', '--export', '--install-git-hook']) {
        if (!out.includes(flag)) {
          throw new Error(`scripts/bootstrap.mjs --help 缺少 ${flag} 说明`);
        }
      }
    }
    if (rel === 'kit/tools/mcp-server.mjs') {
      for (const flag of ['--project', '--target', '--engine-root', '--version']) {
        if (!out.includes(flag)) {
          throw new Error(`kit/tools/mcp-server.mjs --help 缺少 ${flag} 说明`);
        }
      }
    }
    if (rel === 'kit/tools/export-plugin.mjs') {
      for (const flag of ['--host', '--out', '--command-style', '--engine-root']) {
        if (!out.includes(flag)) {
          throw new Error(`kit/tools/export-plugin.mjs --help 缺少 ${flag} 说明`);
        }
      }
    }
    if (rel === 'kit/tools/git-hook.mjs') {
      for (const sub of ['install', 'uninstall', 'run', 'status']) {
        if (!out.includes(sub)) {
          throw new Error(`kit/tools/git-hook.mjs --help 缺少 ${sub} 子命令说明`);
        }
      }
    }
    if (rel === 'kit/tools/doctor.mjs') {
      for (const flag of ['--target', '--json', '--fix-codex']) {
        if (!out.includes(flag)) {
          throw new Error(`kit/tools/doctor.mjs --help 缺少参数说明: ${flag}`);
        }
      }
    }
    if (
      rel === 'kit/tools/spec-check.mjs' &&
      (!out.includes('--stage') ||
        !out.includes('--lane') ||
        !out.includes('--check-scope') ||
        !out.includes('--check-focus') ||
        !out.includes('--strict-focus'))
    ) {
      throw new Error(
        'kit/tools/spec-check.mjs --help 缺少 --stage、--lane、--check-scope、--check-focus 或 --strict-focus 说明'
      );
    }
    if (rel === 'kit/tools/progress.mjs') {
      for (const sub of [
        'init-config',
        '--scope-profile',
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
      for (const sub of ['analyze', 'takeover', 'mode', 'env-wizard', 'clean-check', 'shell-off']) {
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
      for (const token of ['check', 'scan-legacy', 'hotspots', '--strict', '--commits', '--limit', '--target', '--json']) {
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
    if (rel === 'kit/tools/hub.mjs') {
      for (const token of ['--port', '--project', '--no-register', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`kit/tools/hub.mjs --help 缺少参数说明: ${token}`);
        }
      }
    }
    if (rel === 'kit/tools/steward.mjs') {
      for (const token of ['emit', 'hook', 'phase', 'premise', 'eval', 'action', 'status', '--target', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`kit/tools/steward.mjs --help 缺少子命令/参数说明: ${token}`);
        }
      }
    }
    if (rel === 'kit/tools/deploy-gate.mjs') {
      for (const token of ['--check-storage', '--check-cors-tls', '--target-platform', '--probe-url', '--logs-file', '--logs-scrub', '--target', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`kit/tools/deploy-gate.mjs --help 缺少参数说明: ${token}`);
        }
      }
    }
    if (rel === 'kit/tools/db-guard.mjs') {
      for (const token of ['snapshot', 'verify-migration', 'staging-dry-run', 'inspect-command', '--target', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`kit/tools/db-guard.mjs --help 缺少子命令/参数说明: ${token}`);
        }
      }
    }
    if (rel === 'kit/tools/ui-lint.mjs') {
      for (const token of ['--file', '--target', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`kit/tools/ui-lint.mjs --help 缺少参数说明: ${token}`);
        }
      }
    }
    if (rel === 'kit/tools/version-guard.mjs') {
      for (const token of ['snapshot', 'check-imports', 'live-docs', '--pkg', '--registry-url', '--target', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`kit/tools/version-guard.mjs --help 缺少子命令/参数说明: ${token}`);
        }
      }
    }
    if (rel === 'kit/tools/packaging-gate.mjs') {
      for (const token of ['--platform', '--target', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`kit/tools/packaging-gate.mjs --help 缺少参数说明: ${token}`);
        }
      }
    }
    if (rel === 'kit/tools/perf-and-arch-check.mjs') {
      for (const token of ['--check-budgets', '--check-bundle', '--probe-n-plus-one', '--probe-memory', '--baseline', '--target', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`kit/tools/perf-and-arch-check.mjs --help 缺少参数说明: ${token}`);
        }
      }
    }
    if (rel === 'qa-kit/tools/qa-check.mjs') {
      for (const token of ['--require-pass', '--security', '--deploy-audit', '--target', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`qa-kit/tools/qa-check.mjs --help 缺少参数说明: ${token}`);
        }
      }
    }
    if (rel === 'qa-kit/tools/security-gate.mjs') {
      for (const token of ['--probe-url', '--routes', '--target', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`qa-kit/tools/security-gate.mjs --help 缺少参数说明: ${token}`);
        }
      }
    }
    if (rel === 'qa-kit/tools/visual-audit.mjs') {
      for (const token of ['--url', '--html', '--viewports', '--mock-report', '--target', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`qa-kit/tools/visual-audit.mjs --help 缺少参数说明: ${token}`);
        }
      }
    }
    if (rel === 'clients/pet-shell/bridge.mjs') {
      for (const token of ['status', 'focus', 'action', '--hub-url', '--watch', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`clients/pet-shell/bridge.mjs --help 缺少子命令/参数说明: ${token}`);
        }
      }
    }
    if (rel === 'scripts/eval-skills.mjs') {
      for (const token of [
        '--scenario',
        '--layer',
        '--list',
        '--json',
        '--report-out',
        '--live',
        '--live-provider',
        '--live-model',
        '--live-timeout-ms',
      ]) {
        if (!out.includes(token)) {
          throw new Error(`scripts/eval-skills.mjs --help 缺少参数说明: ${token}`);
        }
      }
    }
    if (rel === 'scripts/test-runner.mjs') {
      for (const token of ['--suite', '--concurrency', '--files', '--json']) {
        if (!out.includes(token)) {
          throw new Error(`scripts/test-runner.mjs --help 缺少参数说明: ${token}`);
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

  // 2. REQUIRED_FILES 中的 kit/tools/*.mjs、qa-kit/tools/*.mjs 与 REQUIRED_TOOL_LIB_FILES 覆盖校验，及 kit/tools/lib/*.mjs 无环 DAG 检查
  const requiredDevToolFiles = REQUIRED_FILES
    .map((rel) => /^kit\/tools\/([^/]+\.mjs)$/.exec(rel))
    .filter(Boolean)
    .map((m) => m[1])
    .sort();
  const requiredQaToolFiles = REQUIRED_FILES
    .map((rel) => /^qa-kit\/tools\/([^/]+\.mjs)$/.exec(rel))
    .filter(Boolean)
    .map((m) => m[1])
    .sort();

  for (const f of requiredDevToolFiles) {
    const rel = `kit/tools/${f}`;
    if (!fs.existsSync(path.join(REPO_ROOT, rel))) {
      throw new Error(`REQUIRED_FILES 工具脚本缺失: ${rel}`);
    }
    if (!CLI_TARGETS.includes(rel)) {
      throw new Error(`CLI_TARGETS 缺少工具脚本: ${rel}`);
    }
  }
  for (const f of requiredQaToolFiles) {
    const rel = `qa-kit/tools/${f}`;
    if (!fs.existsSync(path.join(REPO_ROOT, rel))) {
      throw new Error(`REQUIRED_FILES 工具脚本缺失: ${rel}`);
    }
    if (!CLI_TARGETS.includes(rel)) {
      throw new Error(`CLI_TARGETS 缺少工具脚本: ${rel}`);
    }
  }
  const doctorSrc = fs.readFileSync(path.join(REPO_ROOT, 'kit', 'tools', 'doctor.mjs'), 'utf8');
  if (!doctorSrc.includes('legacy-archive.mjs') || !doctorSrc.includes('REQUIRED_TOOL_LIB_FILES')) {
    throw new Error('kit/tools/doctor.mjs 未将 legacy-archive.mjs 或 REQUIRED_TOOL_LIB_FILES 纳入开发工具校验清单');
  }
  const libDir = path.join(REPO_ROOT, 'kit', 'tools', 'lib');
  const libFiles = fs.existsSync(libDir)
    ? fs.readdirSync(libDir).filter((f) => f.endsWith('.mjs')).sort()
    : [];
  const libFileSet = new Set(libFiles);
  const expectedLibFiles = [...REQUIRED_TOOL_LIB_FILES].sort();
  const missingLibFiles = expectedLibFiles.filter((f) => !libFileSet.has(f));
  if (missingLibFiles.length > 0) {
    throw new Error(`kit/tools/lib 缺少 REQUIRED_TOOL_LIB_FILES 声明模块: ${missingLibFiles.join(', ')}`);
  }
  for (const reqLib of expectedLibFiles) {
    const rel = `kit/tools/lib/${reqLib}`;
    if (!REQUIRED_FILES.includes(rel)) {
      throw new Error(`REQUIRED_FILES 缺少共享库模块: ${rel}`);
    }
  }

  const libImportRe = /(?:import\s+(?:[^'"]+\s+from\s+)?|import\s*\(|require\s*\()\s*['"]([^'"]+)['"]/g;
  const libGraph = new Map();
  for (const libFile of libFiles) {
    const rel = `kit/tools/lib/${libFile}`;
    if (CLI_TARGETS.includes(rel)) {
      throw new Error(`CLI_TARGETS 不应包含共享库模块: ${rel}`);
    }
    const deps = [];
    const libContent = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    libImportRe.lastIndex = 0;
    let libMatch;
    while ((libMatch = libImportRe.exec(libContent)) !== null) {
      const spec = libMatch[1];
      if (spec.startsWith('../')) {
        throw new Error(`${rel} 禁止向上引用父目录模块: ${spec}`);
      }
      if (!spec.startsWith('node:')) {
        if (!spec.startsWith('./') || spec.slice(2).includes('/')) {
          throw new Error(`${rel} 仅允许同级 ./ 共享库导入或 node: 内置模块: ${spec}`);
        }
        const depName = spec.slice(2);
        if (!libFileSet.has(depName)) {
          throw new Error(`${rel} 引用了不存在的共享库模块: ${spec}`);
        }
        deps.push(depName);
      }
    }
    libGraph.set(libFile, deps);
  }

  // DFS cycle detection across kit/tools/lib/*.mjs ./ DAG
  const visitState = new Map(); // 0/undefined = unvisited, 1 = visiting, 2 = done
  const dfsStack = [];
  const visitLib = (node) => {
    const state = visitState.get(node) || 0;
    if (state === 1) {
      const cycleStart = dfsStack.indexOf(node);
      const cyclePath = [...dfsStack.slice(cycleStart), node].join(' -> ');
      throw new Error(`kit/tools/lib/ 存在循环依赖: ${cyclePath}`);
    }
    if (state === 2) return;
    visitState.set(node, 1);
    dfsStack.push(node);
    for (const dep of libGraph.get(node) || []) {
      visitLib(dep);
    }
    dfsStack.pop();
    visitState.set(node, 2);
  };
  for (const libFile of libFiles) {
    visitLib(libFile);
  }

  const requiredAdapterFiles = REQUIRED_FILES
    .map((rel) => /^kit\/tools\/adapters\/([^/]+\.mjs)$/.exec(rel))
    .filter(Boolean)
    .map((m) => m[1])
    .sort();
  for (const f of requiredAdapterFiles) {
    const rel = `kit/tools/adapters/${f}`;
    if (!fs.existsSync(path.join(REPO_ROOT, rel))) {
      throw new Error(`REQUIRED_FILES 适配器模块缺失: ${rel}`);
    }
  }

  const toolFiles = [...requiredDevToolFiles, ...requiredQaToolFiles].sort();
  for (const rel of ['BOOTSTRAP.md', 'docs/architecture.md']) {
    const content = docContents.get(rel);
    for (const toolFile of toolFiles) {
      const toolRe = new RegExp(`(?<![A-Za-z0-9_.-])${escapeRegExp(toolFile)}(?![A-Za-z0-9_.-])`);
      if (!toolRe.test(content)) {
        throw new Error(`${rel} 缺少工具脚本说明: ${toolFile}`);
      }
    }
    if (!content.includes('kit/tools/lib/') || !content.includes('.dev-coach/scripts/lib/')) {
      throw new Error(`${rel} 缺少 kit/tools/lib/ -> .dev-coach/scripts/lib/ 共享模块说明`);
    }
    for (const libFile of expectedLibFiles) {
      const libRe = new RegExp(`(?<![A-Za-z0-9_.-])${escapeRegExp(libFile)}(?![A-Za-z0-9_.-])`);
      if (!libRe.test(content)) {
        throw new Error(`${rel} 缺少共享库模块说明: ${libFile}`);
      }
    }
    for (const adapterFile of requiredAdapterFiles) {
      const adapterRe = new RegExp(`(?<![A-Za-z0-9_.-])${escapeRegExp(adapterFile)}(?![A-Za-z0-9_.-])`);
      if (!adapterRe.test(content)) {
        throw new Error(`${rel} 缺少适配器模块说明: ${adapterFile}`);
      }
    }
    for (const extraToken of ['clients/pet-shell/bridge.mjs', 'pet-widget/widget.mjs', 'PP-01', 'PP-09', 'G1', 'G5']) {
      if (!content.includes(extraToken)) {
        throw new Error(`${rel} 缺少 v2.2.0 核心能力索引: ${extraToken}`);
      }
    }
  }

  // 3. 三份文档中显式引用的仓库路径（排除 * 与 <...> 占位符）在磁盘上均存在
  const repoPathRe =
    /(?:^|[^A-Za-z0-9_.\-\/\\])((?:kit|qa-kit|scripts|docs|clients)[\/\\](?:(?!<\/?(?:br|hr|img|p|div|span|code|strong|em|li|td|th)(?=[\s/>]))<[^>\s]+>|\{[^}\s]+\}|[^\s`'"\)\]\>,;，。、：）】”」』|(\[【<#（])*)/g;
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
