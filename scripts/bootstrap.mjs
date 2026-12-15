#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  COMMAND_PAIRS,
  VALID_COMMAND_STYLES,
  DEFAULT_COMMAND_STYLE,
  getActiveVariants,
  renderCommandContent,
  renderSkillContent,
  resolveProjectCommandStyle,
} from '../kit/tools/command-style.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const KIT_DIR = path.join(REPO_ROOT, 'kit');
const QA_KIT_DIR = path.join(REPO_ROOT, 'qa-kit');
const PAIR_BY_PINYIN = new Map(COMMAND_PAIRS.map((p) => [p.pinyin, p]));

export const PROJECT_RULES_START_MARKER = '<!-- project-rules:start -->';
export const PROJECT_RULES_END_MARKER = '<!-- project-rules:end -->';
export const DEV_START_MARKER = '<!-- dev-coach:start -->';
export const DEV_END_MARKER = '<!-- dev-coach:end -->';
export const QA_START_MARKER = '<!-- qa-coach:start -->';
export const QA_END_MARKER = '<!-- qa-coach:end -->';

export const SUPPORTED_AGENTS = new Set(['cursor', 'codex']);
export const PAIRED_MODULES = ['dev', 'qa'];
export const SUPPORTED_MODES = new Set(['managed', 'stealth']);
const IGNORED_ENTRIES = new Set([
  '.git',
  '.gitignore',
  '.gitattributes',
  '.cursor',
  '.codex',
  '.dev-coach',
  '.dev-coach-tmp',
  'specs',
  'qa',
  'AGENTS.md',
  '.DS_Store',
  'Thumbs.db',
]);

export function isSameDir(a, b) {
  const normalizeDir = (p) => {
    const resolved = fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return normalizeDir(a) === normalizeDir(b);
}

export function isSubDir(targetPath, parentPath) {
  const normalizeDir = (p) => {
    const resolved = fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const targetNorm = normalizeDir(targetPath);
  const parentNorm = normalizeDir(parentPath);
  const rel = path.relative(parentNorm, targetNorm);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function readKitVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    // ignore
  }
  return '1.1.0';
}

export function detectRepoGitMeta(repoDir) {
  const meta = {
    sourceRepo: null,
    sourceBranch: null,
    sourceCommit: null,
  };
  if (!repoDir || !fs.existsSync(path.join(repoDir, '.git'))) {
    return meta;
  }
  const gitEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
  };
  const runGitQuery = (args) => {
    try {
      return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
        cwd: repoDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: gitEnv,
      }).trim();
    } catch {
      return '';
    }
  };
  const remoteUrl = runGitQuery(['config', '--get', 'remote.origin.url']);
  if (remoteUrl) meta.sourceRepo = remoteUrl;
  const branch = runGitQuery(['symbolic-ref', '--short', 'HEAD']);
  if (branch) meta.sourceBranch = branch;
  const commit = runGitQuery(['rev-parse', 'HEAD']);
  if (commit) meta.sourceCommit = commit;
  return meta;
}

function readExistingStateSafe(targetRoot) {
  const statePath = path.join(targetRoot, '.dev-coach', 'state.json');
  if (!fs.existsSync(statePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isKitSourceRepo(dir) {
  const pkgPath = path.join(dir, 'package.json');
  const bootstrapPath = path.join(dir, 'scripts', 'bootstrap.mjs');
  const doctorSrcPath = path.join(dir, 'kit', 'tools', 'doctor.mjs');
  const entrySrcPath = path.join(dir, 'kit', 'rules', 'agents-entry.md');
  if (
    !fs.existsSync(pkgPath) ||
    !fs.existsSync(bootstrapPath) ||
    !fs.existsSync(doctorSrcPath) ||
    !fs.existsSync(entrySrcPath)
  ) {
    return false;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return Boolean(pkg && pkg.name === 'dev-coach-kit');
  } catch {
    return false;
  }
}

function readFlagValue(argv, index, flag) {
  const val = argv[index + 1];
  if (val === undefined || val === '' || val.startsWith('-')) {
    throw new Error(`${flag} 缺少有效参数值`);
  }
  return val;
}

function parseListFlag(raw, flagName, validSet, validDesc) {
  const parsed = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parsed.length === 0) {
    throw new Error(`${flagName} 不能为空（支持 ${validDesc}）`);
  }
  const unique = [...new Set(parsed)];
  for (const item of unique) {
    if (!validSet.has(item)) {
      throw new Error(`不支持的 ${flagName} 类型: ${item}（当前仅支持 ${validDesc}）`);
    }
  }
  return unique;
}

function parseArgs(argv) {
  const opts = {
    target: process.cwd(),
    agents: ['cursor', 'codex'],
    projectName: '',
    source: '',
    branch: '',
    commandStyle: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target') {
      opts.target = path.resolve(readFlagValue(argv, i, '--target'));
      i += 1;
    } else if (arg === '--agents') {
      opts.agents = parseListFlag(
        readFlagValue(argv, i, '--agents'),
        '--agents',
        SUPPORTED_AGENTS,
        'cursor, codex'
      );
      i += 1;
    } else if (arg === '--project-name') {
      const raw = readFlagValue(argv, i, '--project-name').trim();
      if (!raw) {
        throw new Error('--project-name 不能为空');
      }
      opts.projectName = raw;
      i += 1;
    } else if (arg === '--source') {
      const raw = readFlagValue(argv, i, '--source').trim();
      if (!raw) {
        throw new Error('--source 不能为空');
      }
      opts.source = raw;
      i += 1;
    } else if (arg === '--branch') {
      const raw = readFlagValue(argv, i, '--branch').trim();
      if (!raw) {
        throw new Error('--branch 不能为空');
      }
      opts.branch = raw;
      i += 1;
    } else if (arg === '--command-style') {
      const raw = readFlagValue(argv, i, '--command-style').trim().toLowerCase();
      if (!VALID_COMMAND_STYLES.has(raw)) {
        throw new Error(`不支持的 --command-style 类型: ${raw}（当前仅支持 pinyin, en, both）`);
      }
      opts.commandStyle = raw;
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        '用法: node scripts/bootstrap.mjs [--target <目录>] [--agents cursor,codex] [--project-name <名称>] [--source <仓库地址>] [--branch <分支名>] [--command-style pinyin|en|both] [--help]'
      );
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return opts;
}

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function normalizeRel(relPath) {
  return relPath.replace(/\\/g, '/');
}

function writeManagedFile(targetRoot, relPath, content, manifest, options = {}) {
  const norm = normalizeRel(relPath);
  if (options.protectedPaths && options.protectedPaths.has(norm)) {
    return false;
  }
  const fullPath = path.join(targetRoot, relPath);
  const existed = fs.existsSync(fullPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  manifest[norm] = sha256(content);
  if (!existed && options.createdFiles) {
    options.createdFiles.add(norm);
  }
  return true;
}

function copyManagedFile(srcPath, targetRoot, relPath, manifest, options = {}) {
  const norm = normalizeRel(relPath);
  if (options.protectedPaths && options.protectedPaths.has(norm)) {
    return false;
  }
  const content = fs.readFileSync(srcPath);
  const fullPath = path.join(targetRoot, relPath);
  const existed = fs.existsSync(fullPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content);
  manifest[norm] = sha256(content);
  if (!existed && options.createdFiles) {
    options.createdFiles.add(norm);
  }
  return true;
}

function copyIfMissing(srcPath, targetRoot, relPath, transformFn, options = {}) {
  const norm = normalizeRel(relPath);
  const destPath = path.join(targetRoot, relPath);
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
    options.createdFiles.add(norm);
  }
  return true;
}

function findRootReadmeName(targetRoot) {
  if (!fs.existsSync(targetRoot)) return null;
  return fs.readdirSync(targetRoot).find((name) => name.toLowerCase() === 'readme.md') || null;
}

function detectProjectType(targetRoot, existingState = null) {
  if (!fs.existsSync(targetRoot)) return 'new';
  const entries = fs.readdirSync(targetRoot);
  for (const name of entries) {
    if (IGNORED_ENTRIES.has(name)) continue;
    if (
      name.toLowerCase() === 'readme.md' &&
      existingState &&
      existingState.createdReadmeMd === true &&
      typeof existingState.readmeNavSha256 === 'string'
    ) {
      const full = path.join(targetRoot, name);
      if (fs.lstatSync(full).isFile() && sha256(fs.readFileSync(full)) === existingState.readmeNavSha256) {
        continue;
      }
    }
    return 'existing';
  }
  return 'new';
}

function hasAgentsKitMarkers(content) {
  if (!content || typeof content !== 'string') return false;
  return (
    content.includes(DEV_START_MARKER) ||
    content.includes(DEV_END_MARKER) ||
    content.includes(QA_START_MARKER) ||
    content.includes(QA_END_MARKER)
  );
}

export function injectAgentsBlock(targetRoot, startMarker, endMarker, entryContent, manifestKey, manifest) {
  const agentsPath = path.join(targetRoot, 'AGENTS.md');
  const block = `${startMarker}\n${entryContent.trimEnd()}\n${endMarker}`;

  let nextContent = '';
  if (!fs.existsSync(agentsPath)) {
    nextContent = `${block}\n`;
  } else {
    const existing = fs.readFileSync(agentsPath, 'utf8');
    const startIdx = existing.indexOf(startMarker);
    const endIdx = existing.indexOf(endMarker);
    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      const before = existing.slice(0, startIdx).trimEnd();
      const after = existing.slice(endIdx + endMarker.length).trimStart();
      const parts = [];
      if (before) parts.push(before);
      parts.push(block);
      if (after) parts.push(after);
      nextContent = parts.join('\n\n') + '\n';
    } else {
      const trimmed = existing.trimEnd();
      nextContent = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
    }
  }

  fs.writeFileSync(agentsPath, nextContent, 'utf8');
  if (manifest && manifestKey) {
    manifest[manifestKey] = sha256(block);
  }
}

export function stripAgentsBlocks(content, options = {}) {
  const { stripProjectRules = false } = options;
  let out = content;
  const markerPairs = [
    [DEV_START_MARKER, DEV_END_MARKER],
    [QA_START_MARKER, QA_END_MARKER],
  ];
  if (stripProjectRules) {
    markerPairs.unshift([PROJECT_RULES_START_MARKER, PROJECT_RULES_END_MARKER]);
  }
  for (const [startMarker, endMarker] of markerPairs) {
    while (true) {
      const startIdx = out.indexOf(startMarker);
      if (startIdx === -1) break;
      const endIdx = out.indexOf(endMarker, startIdx + startMarker.length);
      if (endIdx === -1) break;
      const before = out.slice(0, startIdx).trimEnd();
      const after = out.slice(endIdx + endMarker.length).trimStart();
      if (before && after) {
        out = `${before}\n\n${after}`;
      } else if (before) {
        out = before;
      } else if (after) {
        out = after;
      } else {
        out = '';
      }
    }
  }
  return out.trim() ? `${out.trimEnd()}\n` : '';
}

export function readEntryTemplates() {
  const devEntry = fs.readFileSync(path.join(KIT_DIR, 'rules', 'agents-entry.md'), 'utf8');
  const qaEntry = fs.readFileSync(path.join(QA_KIT_DIR, 'rules', 'qa-agents-entry.md'), 'utf8');
  const projectRulesPath = path.join(KIT_DIR, 'rules', 'project-rules-template.md');
  const projectRulesTemplate = fs.existsSync(projectRulesPath)
    ? fs.readFileSync(projectRulesPath, 'utf8')
    : '';
  return { devEntry, qaEntry, projectRulesTemplate };
}

export function renderProjectRulesBlock(projectName, projectRulesTemplate = '') {
  const raw =
    projectRulesTemplate ||
    fs.readFileSync(path.join(KIT_DIR, 'rules', 'project-rules-template.md'), 'utf8');
  return raw.replace(/\{\{PROJECT_NAME\}\}/g, () => projectName || 'my-project');
}

export function buildAgentsDevCoachContent(devEntry, qaEntry) {
  return [
    '# Dev Coach & QA Coach 接续运行守则（隐身托管副本）',
    '',
    DEV_START_MARKER,
    devEntry.trimEnd(),
    DEV_END_MARKER,
    '',
    QA_START_MARKER,
    qaEntry.trimEnd(),
    QA_END_MARKER,
    '',
  ].join('\n');
}

function deploySkills(skillsSrcDir, targetRoot, destSkillsRelDir, manifest, options) {
  if (!fs.existsSync(skillsSrcDir)) return;
  const commandStyle = options && options.commandStyle ? options.commandStyle : DEFAULT_COMMAND_STYLE;
  const variants = getActiveVariants(commandStyle);
  const skillDirs = fs
    .readdirSync(skillsSrcDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const dir of skillDirs) {
    const srcSkillFile = path.join(skillsSrcDir, dir.name, 'SKILL.md');
    if (!fs.existsSync(srcSkillFile)) continue;
    const pair = PAIR_BY_PINYIN.get(dir.name);
    if (pair) {
      const raw = fs.readFileSync(srcSkillFile, 'utf8');
      for (const variant of variants) {
        const targetName = pair[variant];
        const rendered = renderSkillContent(raw, pair, variant);
        const rel = path.join(destSkillsRelDir, targetName, 'SKILL.md');
        writeManagedFile(targetRoot, rel, rendered, manifest, options);
      }
    } else {
      const rel = path.join(destSkillsRelDir, dir.name, 'SKILL.md');
      copyManagedFile(srcSkillFile, targetRoot, rel, manifest, options);
    }
  }
}

function deployCommands(commandsSrcDir, targetRoot, destCommandsRelDir, manifest, options) {
  if (!fs.existsSync(commandsSrcDir)) return;
  const commandStyle = options && options.commandStyle ? options.commandStyle : DEFAULT_COMMAND_STYLE;
  const variants = getActiveVariants(commandStyle);
  const files = fs
    .readdirSync(commandsSrcDir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.md'))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const file of files) {
    const baseName = file.name.replace(/\.md$/i, '');
    const pair = PAIR_BY_PINYIN.get(baseName);
    const srcFile = path.join(commandsSrcDir, file.name);
    if (pair) {
      const raw = fs.readFileSync(srcFile, 'utf8');
      for (const variant of variants) {
        const targetName = pair[variant];
        const rendered = renderCommandContent(raw, pair, variant);
        const rel = path.join(destCommandsRelDir, `${targetName}.md`);
        writeManagedFile(targetRoot, rel, rendered, manifest, options);
      }
    } else {
      const rel = path.join(destCommandsRelDir, file.name);
      copyManagedFile(srcFile, targetRoot, rel, manifest, options);
    }
  }
}

function deploySubagents(agentsSrcDir, targetRoot, destAgentsRelDir, ext, manifest, options) {
  if (!fs.existsSync(agentsSrcDir)) return;
  const files = fs
    .readdirSync(agentsSrcDir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.toLowerCase().endsWith(ext))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const file of files) {
    const rel = path.join(destAgentsRelDir, file.name);
    copyManagedFile(path.join(agentsSrcDir, file.name), targetRoot, rel, manifest, options);
  }
}

function deployTools(toolsSrcDir, targetRoot, manifest, options) {
  if (!fs.existsSync(toolsSrcDir)) return;
  const files = fs
    .readdirSync(toolsSrcDir)
    .filter((file) => file.endsWith('.mjs'))
    .sort();
  for (const file of files) {
    copyManagedFile(
      path.join(toolsSrcDir, file),
      targetRoot,
      path.join('.dev-coach', 'scripts', file),
      manifest,
      options
    );
  }
}

export function deployKit(rawOptions = {}) {
  const targetRoot = path.resolve(rawOptions.target || process.cwd());
  if (isSameDir(targetRoot, REPO_ROOT) || isSubDir(targetRoot, REPO_ROOT) || isKitSourceRepo(targetRoot)) {
    throw new Error(`禁止将开发助手部署到源套件仓库目录（${targetRoot}），请使用 --target <目标项目目录>`);
  }

  const agentsInput = Array.isArray(rawOptions.agents) && rawOptions.agents.length > 0
    ? rawOptions.agents.map((a) => String(a).trim().toLowerCase()).filter(Boolean)
    : ['cursor', 'codex'];
  const agents = [...new Set(agentsInput)];
  for (const agent of agents) {
    if (!SUPPORTED_AGENTS.has(agent)) {
      throw new Error(`不支持的 --agents 类型: ${agent}（当前仅支持 cursor, codex）`);
    }
  }

  const mode = String(rawOptions.mode || 'managed').trim().toLowerCase();
  if (!SUPPORTED_MODES.has(mode)) {
    throw new Error(`不支持的托管模式: ${mode}（仅支持 managed 或 stealth）`);
  }

  let commandStyle;
  if (
    rawOptions.commandStyle !== undefined &&
    rawOptions.commandStyle !== null &&
    String(rawOptions.commandStyle).trim() !== ''
  ) {
    const normStyle = String(rawOptions.commandStyle).trim().toLowerCase();
    if (!VALID_COMMAND_STYLES.has(normStyle)) {
      throw new Error(`不支持的指令风格: ${rawOptions.commandStyle}（仅支持 pinyin、en 或 both）`);
    }
    commandStyle = normStyle;
  } else {
    commandStyle = resolveProjectCommandStyle(targetRoot);
  }

  const quiet = Boolean(rawOptions.quiet);
  const skipDoctor = Boolean(rawOptions.skipDoctor);
  const protectedPaths = rawOptions.protectedPaths instanceof Set
    ? rawOptions.protectedPaths
    : new Set(Array.isArray(rawOptions.protectedPaths) ? rawOptions.protectedPaths.map(normalizeRel) : []);
  const createdFiles = new Set();
  const trackOpts = { protectedPaths, createdFiles, commandStyle };

  fs.mkdirSync(targetRoot, { recursive: true });

  const existingState = readExistingStateSafe(targetRoot);
  const gitMeta = detectRepoGitMeta(REPO_ROOT);
  const projectName =
    (rawOptions.projectName || '').trim() ||
    (existingState && typeof existingState.projectName === 'string' && existingState.projectName.trim()) ||
    path.basename(targetRoot) ||
    'my-project';
  const projectType = detectProjectType(targetRoot, existingState);
  const manifest = {};

  if (!quiet) {
    console.log(`🚀 开始自动部署 Dev/QA Coach 配套套件到项目空间：${targetRoot}`);
    console.log(`📦 配套模块：${PAIRED_MODULES.join(', ')} | 适配端：${agents.join(', ')}`);
    console.log(`📌 识别项目类型：${projectType === 'existing' ? '存量已有项目（接管保护模式）' : '全新空白项目'}`);
  }

  const { devEntry, qaEntry, projectRulesTemplate } = readEntryTemplates();

  const agentsPath = path.join(targetRoot, 'AGENTS.md');
  const agentsExistedBefore = fs.existsSync(agentsPath);
  const prevCreatedAgentsMd = Boolean(existingState && existingState.createdAgentsMd);
  const createdAgentsMd =
    mode === 'managed'
      ? prevCreatedAgentsMd || !agentsExistedBefore
      : prevCreatedAgentsMd && agentsExistedBefore;

  // 1. 部署开发助手模块 (dev)
  if (mode === 'managed') {
    const agentsExisted = fs.existsSync(agentsPath);
    if (agentsExisted) {
      const backupAgentsPath = path.join(targetRoot, '.dev-coach', 'backups', 'AGENTS.md.orig');
      if (!fs.existsSync(backupAgentsPath)) {
        const currentAgents = fs.readFileSync(agentsPath, 'utf8');
        if (!hasAgentsKitMarkers(currentAgents)) {
          fs.mkdirSync(path.dirname(backupAgentsPath), { recursive: true });
          fs.copyFileSync(agentsPath, backupAgentsPath);
        }
      }
    } else if (projectRulesTemplate) {
      injectAgentsBlock(
        targetRoot,
        PROJECT_RULES_START_MARKER,
        PROJECT_RULES_END_MARKER,
        renderProjectRulesBlock(projectName, projectRulesTemplate),
        null,
        null
      );
      createdFiles.add('AGENTS.md');
    }
    injectAgentsBlock(
      targetRoot,
      DEV_START_MARKER,
      DEV_END_MARKER,
      devEntry,
      'AGENTS.md#dev-coach',
      manifest
    );
    if (!agentsExisted) {
      createdFiles.add('AGENTS.md');
    }
  }

  if (agents.includes('cursor')) {
    copyManagedFile(
      path.join(KIT_DIR, 'rules', 'cursor-rule.mdc'),
      targetRoot,
      path.join('.cursor', 'rules', 'dev-coach.mdc'),
      manifest,
      trackOpts
    );
    deployCommands(path.join(KIT_DIR, 'commands'), targetRoot, path.join('.cursor', 'commands'), manifest, trackOpts);
    deploySkills(path.join(KIT_DIR, 'skills'), targetRoot, path.join('.cursor', 'skills'), manifest, trackOpts);
    deploySubagents(
      path.join(KIT_DIR, 'agents', 'cursor'),
      targetRoot,
      path.join('.cursor', 'agents'),
      '.md',
      manifest,
      trackOpts
    );
  }

  if (agents.includes('codex')) {
    deploySkills(path.join(KIT_DIR, 'skills'), targetRoot, path.join('.codex', 'skills'), manifest, trackOpts);
    deploySubagents(
      path.join(KIT_DIR, 'agents', 'codex'),
      targetRoot,
      path.join('.codex', 'agents'),
      '.toml',
      manifest,
      trackOpts
    );
    copyIfMissing(
      path.join(KIT_DIR, 'adapters', 'codex-config.toml'),
      targetRoot,
      path.join('.codex', 'config.toml'),
      null,
      trackOpts
    );
  }

  fs.mkdirSync(path.join(targetRoot, 'specs', 'current'), { recursive: true });
  fs.mkdirSync(path.join(targetRoot, 'specs', 'active'), { recursive: true });
  fs.mkdirSync(path.join(targetRoot, 'specs', 'archive'), { recursive: true });

  copyIfMissing(
    path.join(KIT_DIR, 'specs-init', 'project.md'),
    targetRoot,
    path.join('specs', 'project.md'),
    (raw) => raw.replace(/\{\{PROJECT_NAME\}\}/g, () => projectName),
    trackOpts
  );
  copyIfMissing(
    path.join(KIT_DIR, 'specs-init', 'current-readme.md'),
    targetRoot,
    path.join('specs', 'current', 'README.md'),
    null,
    trackOpts
  );
  copyIfMissing(
    path.join(KIT_DIR, 'specs-init', 'active-readme.md'),
    targetRoot,
    path.join('specs', 'active', 'README.md'),
    null,
    trackOpts
  );
  copyIfMissing(
    path.join(KIT_DIR, 'specs-init', 'archive-readme.md'),
    targetRoot,
    path.join('specs', 'archive', 'README.md'),
    null,
    trackOpts
  );
  copyIfMissing(
    path.join(KIT_DIR, 'specs-init', 'backlog.md'),
    targetRoot,
    path.join('specs', 'backlog.md'),
    null,
    trackOpts
  );

  const existingReadmeName = findRootReadmeName(targetRoot);
  const prevCreatedReadmeMd = Boolean(existingState && existingState.createdReadmeMd);
  const prevReadmeNavSha256 =
    existingState && typeof existingState.readmeNavSha256 === 'string'
      ? existingState.readmeNavSha256
      : null;
  let createdReadmeMd = prevCreatedReadmeMd && Boolean(existingReadmeName);
  let readmeNavSha256 = createdReadmeMd ? prevReadmeNavSha256 : null;

  const readmeNavSrc = path.join(KIT_DIR, 'specs-init', 'readme-nav.md');
  if (
    mode === 'managed' &&
    projectType === 'new' &&
    !existingReadmeName &&
    !protectedPaths.has('README.md') &&
    fs.existsSync(readmeNavSrc)
  ) {
    const renderedReadme = fs
      .readFileSync(readmeNavSrc, 'utf8')
      .replace(/\{\{PROJECT_NAME\}\}/g, () => projectName);
    fs.writeFileSync(path.join(targetRoot, 'README.md'), renderedReadme, 'utf8');
    createdFiles.add('README.md');
    createdReadmeMd = true;
    readmeNavSha256 = sha256(renderedReadme);
  }

  deployTools(path.join(KIT_DIR, 'tools'), targetRoot, manifest, trackOpts);

  // 2. 部署配套交付测试助手模块 (qa)
  if (mode === 'managed') {
    const agentsExisted = fs.existsSync(path.join(targetRoot, 'AGENTS.md'));
    injectAgentsBlock(
      targetRoot,
      QA_START_MARKER,
      QA_END_MARKER,
      qaEntry,
      'AGENTS.md#qa-coach',
      manifest
    );
    if (!agentsExisted) {
      createdFiles.add('AGENTS.md');
    }
  }
  writeManagedFile(
    targetRoot,
    path.join('.dev-coach', 'AGENTS.dev-coach.md'),
    buildAgentsDevCoachContent(devEntry, qaEntry),
    manifest,
    trackOpts
  );

  if (agents.includes('cursor')) {
    copyManagedFile(
      path.join(QA_KIT_DIR, 'rules', 'qa-cursor-rule.mdc'),
      targetRoot,
      path.join('.cursor', 'rules', 'qa-coach.mdc'),
      manifest,
      trackOpts
    );
    deployCommands(path.join(QA_KIT_DIR, 'commands'), targetRoot, path.join('.cursor', 'commands'), manifest, trackOpts);
    deploySkills(path.join(QA_KIT_DIR, 'skills'), targetRoot, path.join('.cursor', 'skills'), manifest, trackOpts);
  }

  if (agents.includes('codex')) {
    deploySkills(path.join(QA_KIT_DIR, 'skills'), targetRoot, path.join('.codex', 'skills'), manifest, trackOpts);
  }

  fs.mkdirSync(path.join(targetRoot, 'qa', 'reports'), { recursive: true });
  copyIfMissing(
    path.join(QA_KIT_DIR, 'qa-init', 'reports-readme.md'),
    targetRoot,
    path.join('qa', 'reports', 'README.md'),
    null,
    trackOpts
  );

  deployTools(path.join(QA_KIT_DIR, 'tools'), targetRoot, manifest, trackOpts);

  // 3. 写入状态与文件清单
  const devCoachDir = path.join(targetRoot, '.dev-coach');
  fs.mkdirSync(devCoachDir, { recursive: true });

  const nowIso = new Date().toISOString();
  const resolveMetaStr = (val) => (typeof val === 'string' && val.trim() ? val.trim() : null);
  const statePayload = {
    version: readKitVersion(),
    projectName,
    projectType,
    mode,
    commandStyle,
    createdAgentsMd,
    createdReadmeMd,
    readmeNavSha256,
    adapters: agents,
    modules: [...PAIRED_MODULES],
    sourceRepo:
      resolveMetaStr(rawOptions.sourceRepo) ||
      gitMeta.sourceRepo ||
      resolveMetaStr(existingState && existingState.sourceRepo) ||
      null,
    sourceBranch:
      resolveMetaStr(rawOptions.sourceBranch) ||
      gitMeta.sourceBranch ||
      resolveMetaStr(existingState && existingState.sourceBranch) ||
      null,
    sourceCommit: resolveMetaStr(rawOptions.sourceCommit) || gitMeta.sourceCommit || null,
    deployedAt:
      resolveMetaStr(existingState && existingState.deployedAt) || nowIso,
    updatedAt: nowIso,
  };
  writeManagedFile(
    targetRoot,
    path.join('.dev-coach', 'state.json'),
    JSON.stringify(statePayload, null, 2) + '\n',
    manifest,
    trackOpts
  );
  const manifestPath = path.join(devCoachDir, 'manifest.json');
  const manifestExisted = fs.existsSync(manifestPath);
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ generatedAt: statePayload.deployedAt, files: manifest }, null, 2) + '\n',
    'utf8'
  );
  if (!manifestExisted) {
    createdFiles.add('.dev-coach/manifest.json');
  }

  // 4. 自动执行体检
  if (!skipDoctor) {
    if (!quiet) console.log('');
    execFileSync(process.execPath, [path.join(devCoachDir, 'scripts', 'doctor.mjs')], {
      cwd: targetRoot,
      stdio: quiet ? 'ignore' : 'inherit',
    });
  }

  if (!quiet) {
    console.log('\n👉 下一步引导建议：');
    console.log('   1. 建议先输入 /dc-init（Codex 可用 $dc-init）执行一键环境体检并完成白话初始配置（含指令风格选择、托管模式、项目形态与里程碑分身协作）。');
    if (projectType === 'existing') {
      console.log('   2. 这是一个已有代码的项目，初始化后将先按 05-understand-first 只读摸底并更新 specs/project.md，再按“需求 → 原型 → 架构 → 里程碑”顺序推进。');
    } else {
      console.log('   2. 这是一个全新项目，初始化后将按 01-grill-beginner 用最多 3 道带推荐项的白话选择题开始需求澄清，再按“需求 → 原型 → 架构 → 里程碑”顺序推进。');
    }
    console.log('   3. 后续开发完成准备交付时，可直接输入 /dc-ceshijiaofu 或 /dc-qa（Codex 也可用 $dc-ceshijiaofu / $dc-qa）开启交付整体测试。');
  }

  return {
    targetRoot,
    projectName,
    projectType,
    mode,
    commandStyle,
    createdAgentsMd,
    createdReadmeMd,
    readmeNavSha256,
    adapters: agents,
    modules: [...PAIRED_MODULES],
    state: statePayload,
    manifest,
    createdFiles: [...createdFiles].sort(),
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  deployKit({
    target: opts.target,
    agents: opts.agents,
    projectName: opts.projectName,
    sourceRepo: opts.source,
    sourceBranch: opts.branch,
    commandStyle: opts.commandStyle || undefined,
    mode: 'managed',
  });
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    const entry = fs.realpathSync(path.resolve(process.argv[1]));
    const self = fs.realpathSync(__filename);
    return process.platform === 'win32'
      ? entry.toLowerCase() === self.toLowerCase()
      : entry === self;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    main();
  } catch (err) {
    console.error(`❌ 部署失败：${err.message}`);
    process.exit(1);
  }
}
