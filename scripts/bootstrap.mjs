#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  VALID_COMMAND_STYLES,
  DEFAULT_COMMAND_STYLE,
  resolveProjectCommandStyle,
} from '../kit/tools/command-style.mjs';
import {
  PROJECT_RULES_START_MARKER,
  PROJECT_RULES_END_MARKER,
  DEV_START_MARKER,
  DEV_END_MARKER,
  QA_START_MARKER,
  QA_END_MARKER,
  SUPPORTED_AGENTS,
  SUPPORTED_MODES,
  EXPORT_TARGET_HOSTS,
  CLAU_RULE_FILE,
} from '../kit/tools/lib/constants.mjs';
import {
  isSameDir,
  isSubDir,
  isKitSourceRepo,
  sha256Buffer as sha256,
  normalizePathSlashes as normalizeRel,
  hasAgentsKitMarkers,
  injectAgentsBlock,
  stripAgentsBlocks,
  listRelativeFilesSorted,
  readJsonSafe,
  tryGit,
  expandEqualsArgs,
} from '../kit/tools/lib/fs-git.mjs';
import { tryRegisterProject } from '../kit/tools/lib/hub-registry.mjs';
import {
  deploySelectedAdapters,
  normalizeAdapterId,
} from '../kit/tools/adapters/lifecycle.mjs';
import {
  resolveToolPath,
  syncGlobalEngine,
  resolveDefaultGlobalEngineDir,
} from '../kit/tools/lib/engine-paths.mjs';
import { runExportPlugin } from '../kit/tools/export-plugin.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const KIT_DIR = path.join(REPO_ROOT, 'kit');
const QA_KIT_DIR = path.join(REPO_ROOT, 'qa-kit');

export {
  PROJECT_RULES_START_MARKER,
  PROJECT_RULES_END_MARKER,
  DEV_START_MARKER,
  DEV_END_MARKER,
  QA_START_MARKER,
  QA_END_MARKER,
  SUPPORTED_AGENTS,
  SUPPORTED_MODES,
  isSameDir,
  isSubDir,
  isKitSourceRepo,
  injectAgentsBlock,
  stripAgentsBlocks,
};

export const PAIRED_MODULES = ['dev', 'qa'];
const VALID_ENGINE_MODES = new Set(['global', 'lightweight', 'full', 'full-copy']);
const IGNORED_ENTRIES = new Set([
  '.git',
  '.gitignore',
  '.gitattributes',
  '.cursor',
  '.codex',
  '.agents',
  '.agent',
  '.antigravity',
  '.workbuddy',
  '.deepseek',
  '.hermes',
  '.claude',
  '.dev-coach',
  '.dev-coach-tmp',
  'specs',
  'qa',
  'AGENTS.md',
  '.DS_Store',
  'Thumbs.db',
]);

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
  const runGitQuery = (args) => {
    const res = tryGit(repoDir, args);
    return res.ok ? res.out.trim() : '';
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

function readFlagValue(argv, index, flag) {
  const val = argv[index + 1];
  if (val === undefined || val === '' || val.startsWith('-')) {
    throw new Error(`${flag} 缺少有效参数值`);
  }
  return val;
}

function normalizeEngineModeValue(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return '';
  }
  const norm = String(raw).trim().toLowerCase();
  if (!VALID_ENGINE_MODES.has(norm)) {
    throw new Error(`不支持的 --engine-mode 类型: ${raw}（当前仅支持 global, full）`);
  }
  return norm === 'global' || norm === 'lightweight' ? 'global' : 'full';
}

function parseListFlag(raw, flagName, validSet, validDesc, { allowAll = false } = {}) {
  const parsed = raw
    .split(',')
    .map((s) => normalizeAdapterId(s))
    .filter(Boolean);
  if (parsed.length === 0) {
    throw new Error(`${flagName} 不能为空（支持 ${validDesc}）`);
  }
  const unique = [...new Set(parsed)];
  if (allowAll && unique.length === 1 && unique[0] === 'all') {
    return ['all'];
  }
  for (const item of unique) {
    if (!validSet.has(item)) {
      throw new Error(`不支持的 ${flagName} 类型: ${item}（当前仅支持 ${validDesc}）`);
    }
  }
  return unique;
}

function parseArgs(rawArgv) {
  const argv = expandEqualsArgs(rawArgv);
  const opts = {
    target: process.cwd(),
    agents: ['cursor', 'codex'],
    agentsExplicit: false,
    rawAgents: '',
    projectName: '',
    source: '',
    branch: '',
    commandStyle: '',
    mode: 'managed',
    engineMode: '',
    engineRoot: '',
    exportDir: '',
    installGitHook: false,
    withGeminiMd: false,
    noHub: false,
    skipDoctor: false,
  };
  const validAgentsDesc = [...SUPPORTED_AGENTS].join(', ');
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target') {
      opts.target = path.resolve(readFlagValue(argv, i, '--target'));
      i += 1;
    } else if (arg === '--agents') {
      opts.rawAgents = readFlagValue(argv, i, '--agents');
      opts.agentsExplicit = true;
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
    } else if (arg === '--mode') {
      const raw = readFlagValue(argv, i, '--mode').trim().toLowerCase();
      if (!SUPPORTED_MODES.has(raw)) {
        throw new Error(`不支持的 --mode 类型: ${raw}（当前仅支持 managed, stealth）`);
      }
      opts.mode = raw;
      i += 1;
    } else if (arg === '--engine-mode') {
      opts.engineMode = normalizeEngineModeValue(readFlagValue(argv, i, '--engine-mode'));
      i += 1;
    } else if (arg === '--lightweight') {
      opts.engineMode = 'global';
    } else if (arg === '--full-copy') {
      opts.engineMode = 'full';
    } else if (arg === '--engine-root') {
      opts.engineRoot = path.resolve(readFlagValue(argv, i, '--engine-root'));
      i += 1;
    } else if (arg === '--export') {
      opts.exportDir = path.resolve(readFlagValue(argv, i, '--export'));
      i += 1;
    } else if (arg === '--install-git-hook') {
      opts.installGitHook = true;
    } else if (arg === '--with-gemini-md') {
      opts.withGeminiMd = true;
    } else if (arg === '--no-hub') {
      opts.noHub = true;
    } else if (arg === '--skip-doctor') {
      opts.skipDoctor = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        `用法: node scripts/bootstrap.mjs [--target <目录>] [--agents ${validAgentsDesc}] [--project-name <名称>] [--source <仓库地址>] [--branch <分支名>] [--command-style pinyin|en|both] [--mode managed|stealth] [--engine-mode global|full] [--lightweight|--full-copy] [--engine-root <目录>] [--install-git-hook] [--with-gemini-md] [--export <目录>] [--no-hub] [--skip-doctor] [--help]`
      );
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }

  if (opts.agentsExplicit) {
    opts.agents = parseListFlag(
      opts.rawAgents,
      '--agents',
      SUPPORTED_AGENTS,
      validAgentsDesc,
      { allowAll: Boolean(opts.exportDir) }
    );
  }
  return opts;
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
      name === CLAU_RULE_FILE &&
      existingState &&
      existingState.createdClaudeMd === true
    ) {
      continue;
    }
    if (
      name === 'GEMINI.md' &&
      existingState &&
      existingState.createdGeminiMd === true
    ) {
      continue;
    }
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

function deployTools(toolsSrcDir, targetRoot, manifest, options) {
  if (!fs.existsSync(toolsSrcDir)) return;
  const files = listRelativeFilesSorted(toolsSrcDir)
    .filter((rel) => rel.endsWith('.mjs'))
    .sort();
  for (const rel of files) {
    const relParts = rel.split('/');
    copyManagedFile(
      path.join(toolsSrcDir, ...relParts),
      targetRoot,
      path.join('.dev-coach', 'scripts', ...relParts),
      manifest,
      options
    );
  }
}

export async function deployKit(rawOptions = {}) {
  const targetRoot = path.resolve(rawOptions.target || process.cwd());
  if (isSameDir(targetRoot, REPO_ROOT) || isSubDir(targetRoot, REPO_ROOT) || isKitSourceRepo(targetRoot)) {
    throw new Error(`禁止将开发助手部署到源套件仓库目录（${targetRoot}），请使用 --target <目标项目目录>`);
  }

  const agentsInput = Array.isArray(rawOptions.agents) && rawOptions.agents.length > 0
    ? rawOptions.agents.map((a) => normalizeAdapterId(a)).filter(Boolean)
    : ['cursor', 'codex'];
  const agents = [...new Set(agentsInput)];
  const validAgentsDesc = [...SUPPORTED_AGENTS].join(', ');
  for (const agent of agents) {
    if (!SUPPORTED_AGENTS.has(agent)) {
      throw new Error(`不支持的 --agents 类型: ${agent}（当前仅支持 ${validAgentsDesc}）`);
    }
  }

  const mode = String(rawOptions.mode || 'managed').trim().toLowerCase();
  if (!SUPPORTED_MODES.has(mode)) {
    throw new Error(`不支持的托管模式: ${mode}（仅支持 managed 或 stealth）`);
  }

  const envEngineMode = normalizeEngineModeValue(process.env.DEV_COACH_ENGINE_MODE);
  const explicitEngineMode = normalizeEngineModeValue(rawOptions.engineMode);
  const engineMode = explicitEngineMode || envEngineMode || 'full';
  const resolvedEngineRoot =
    engineMode === 'global'
      ? path.resolve(
          rawOptions.engineRoot && String(rawOptions.engineRoot).trim()
            ? String(rawOptions.engineRoot).trim()
            : resolveDefaultGlobalEngineDir()
        )
      : rawOptions.engineRoot && String(rawOptions.engineRoot).trim()
        ? path.resolve(String(rawOptions.engineRoot).trim())
        : null;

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
  const noHub = Boolean(rawOptions.noHub);
  const installGitHook = Boolean(rawOptions.installGitHook);
  const withGeminiMd = Boolean(rawOptions.withGeminiMd);
  const protectedPaths = rawOptions.protectedPaths instanceof Set
    ? rawOptions.protectedPaths
    : new Set(Array.isArray(rawOptions.protectedPaths) ? rawOptions.protectedPaths.map(normalizeRel) : []);
  const createdFiles = new Set();
  const trackOpts = { protectedPaths, createdFiles, commandStyle };

  fs.mkdirSync(targetRoot, { recursive: true });

  if (engineMode === 'global') {
    syncGlobalEngine(REPO_ROOT, resolvedEngineRoot);
  }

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
    console.log(
      `📦 配套模块：${PAIRED_MODULES.join(', ')} | 适配端：${agents.join(', ')} | 引擎模式：${engineMode}${resolvedEngineRoot ? ` (${resolvedEngineRoot})` : ''}`
    );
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

  const claudeRulePath = path.join(targetRoot, CLAU_RULE_FILE);
  const claudeExistedBefore = fs.existsSync(claudeRulePath);
  const prevCreatedClaudeMd = Boolean(existingState && existingState.createdClaudeMd);
  const createdClaudeMd =
    mode === 'managed' && agents.includes('claudecode')
      ? prevCreatedClaudeMd || !claudeExistedBefore
      : prevCreatedClaudeMd && claudeExistedBefore;

  const geminiRulePath = path.join(targetRoot, 'GEMINI.md');
  const geminiExistedBefore = fs.existsSync(geminiRulePath);
  const prevCreatedGeminiMd = Boolean(existingState && existingState.createdGeminiMd);
  const createdGeminiMd =
    mode === 'managed' && withGeminiMd && agents.includes('antigravity')
      ? prevCreatedGeminiMd || !geminiExistedBefore
      : prevCreatedGeminiMd && geminiExistedBefore;

  // 1. 部署根目录 AGENTS.md 守则与 specs/ 骨架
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
  copyIfMissing(
    path.join(KIT_DIR, 'specs-init', 'glossary.md'),
    targetRoot,
    path.join('specs', 'glossary.md'),
    null,
    trackOpts
  );
  copyIfMissing(
    path.join(KIT_DIR, 'specs-init', 'adr.md'),
    targetRoot,
    path.join('specs', 'adr.md'),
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

  writeManagedFile(
    targetRoot,
    path.join('.dev-coach', 'AGENTS.dev-coach.md'),
    buildAgentsDevCoachContent(devEntry, qaEntry),
    manifest,
    trackOpts
  );

  fs.mkdirSync(path.join(targetRoot, 'qa', 'reports'), { recursive: true });
  copyIfMissing(
    path.join(QA_KIT_DIR, 'qa-init', 'reports-readme.md'),
    targetRoot,
    path.join('qa', 'reports', 'README.md'),
    null,
    trackOpts
  );

  // 2. 委托 adapters/lifecycle.mjs 统一部署所选宿主适配器
  await deploySelectedAdapters({
    targetRoot,
    sourceRoot: REPO_ROOT,
    adapters: agents,
    mode,
    commandStyle,
    engineMode,
    engineRoot: resolvedEngineRoot,
    modules: [...PAIRED_MODULES],
    manifest,
    createdFiles,
    protectedPaths,
    withGeminiMd,
  });

  // 3. 仅在 full 模式下复制工具脚本到 .dev-coach/scripts/
  if (engineMode !== 'global') {
    deployTools(path.join(KIT_DIR, 'tools'), targetRoot, manifest, trackOpts);
    deployTools(path.join(QA_KIT_DIR, 'tools'), targetRoot, manifest, trackOpts);
  }

  // 4. 写入状态与文件清单
  const devCoachDir = path.join(targetRoot, '.dev-coach');
  fs.mkdirSync(devCoachDir, { recursive: true });

  const nowIso = new Date().toISOString();
  const resolveMetaStr = (val) => (typeof val === 'string' && val.trim() ? val.trim() : null);
  const statePayload = {
    version: readKitVersion(),
    projectName,
    projectType,
    mode,
    engineMode,
    ...(engineMode === 'global' ? { engineRoot: resolvedEngineRoot } : {}),
    commandStyle,
    createdAgentsMd,
    createdClaudeMd,
    ...(createdGeminiMd ? { createdGeminiMd: true } : {}),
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

  let gitHookInstalled = false;
  if (installGitHook) {
    const insideGit = tryGit(targetRoot, ['rev-parse', '--is-inside-work-tree']);
    if (insideGit.ok && insideGit.out.trim() === 'true') {
      const gitHookScript = resolveToolPath(targetRoot, 'git-hook.mjs', resolvedEngineRoot || REPO_ROOT);
      if (fs.existsSync(gitHookScript)) {
        const hookArgs = [
          gitHookScript,
          'install',
          '--target',
          targetRoot,
          ...(resolvedEngineRoot ? ['--engine-root', resolvedEngineRoot] : []),
        ];
        execFileSync(process.execPath, hookArgs, {
          cwd: targetRoot,
          stdio: quiet ? 'ignore' : 'inherit',
        });
        gitHookInstalled = true;
      }
    }
  }

  // Best-effort lazy Hub registration (NEVER creates config.json when absent)
  let hubRegRes = null;
  if (!noHub) {
    hubRegRes = tryRegisterProject(targetRoot, {
      name: projectName,
      mode,
      adapters: agents,
    });
    if (hubRegRes && hubRegRes.ok && hubRegRes.projectId) {
      const configPath = path.join(devCoachDir, 'config.json');
      if (fs.existsSync(configPath)) {
        const existingCfg = readJsonSafe(configPath);
        if (existingCfg) {
          const curHubId =
            existingCfg.hub && typeof existingCfg.hub === 'object' ? existingCfg.hub.projectId : null;
          if (curHubId !== hubRegRes.projectId) {
            const nextCfg = {
              ...existingCfg,
              hub: {
                enabled: true,
                ...(existingCfg.hub && typeof existingCfg.hub === 'object' ? existingCfg.hub : {}),
                projectId: hubRegRes.projectId,
              },
            };
            fs.writeFileSync(configPath, JSON.stringify(nextCfg, null, 2) + '\n', 'utf8');
          }
        }
      }
    } else if (hubRegRes && hubRegRes.degraded && !quiet) {
      console.warn(`⚠️ ${hubRegRes.warning}`);
    }
  }

  // 5. 自动执行体检
  if (!skipDoctor) {
    if (mode === 'stealth' && fs.existsSync(path.join(targetRoot, '.git'))) {
      const continueScript = resolveToolPath(targetRoot, 'continue.mjs', resolvedEngineRoot || REPO_ROOT);
      if (fs.existsSync(continueScript)) {
        execFileSync(process.execPath, [continueScript, 'mode', '--target', targetRoot, '--set', 'stealth'], {
          cwd: targetRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      }
    }
    if (!quiet) console.log('');
    const doctorScript = resolveToolPath(targetRoot, 'doctor.mjs', resolvedEngineRoot || REPO_ROOT);
    const doctorArgs = [doctorScript, '--target', targetRoot, ...(noHub ? ['--no-hub'] : [])];
    execFileSync(process.execPath, doctorArgs, {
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
    engineMode,
    ...(engineMode === 'global' ? { engineRoot: resolvedEngineRoot } : {}),
    commandStyle,
    createdAgentsMd,
    createdClaudeMd,
    ...(createdGeminiMd ? { createdGeminiMd: true } : {}),
    createdReadmeMd,
    readmeNavSha256,
    adapters: agents,
    modules: [...PAIRED_MODULES],
    gitHookInstalled,
    hubRegistered: Boolean(hubRegRes && hubRegRes.ok),
    projectId: (hubRegRes && hubRegRes.projectId) || null,
    state: statePayload,
    manifest,
    createdFiles: [...createdFiles].sort(),
  };
}

async function runExportFromBootstrap(opts) {
  const validExportHosts = new Set(EXPORT_TARGET_HOSTS);
  let targetHosts;
  if (!opts.agentsExplicit) {
    targetHosts = ['all'];
  } else if (opts.agents.length === 1 && opts.agents[0] === 'all') {
    targetHosts = ['all'];
  } else {
    for (const host of opts.agents) {
      if (!validExportHosts.has(host)) {
        throw new Error(`不支持导出插件的宿主: ${host}（支持 ${EXPORT_TARGET_HOSTS.join(', ')} 或 all）`);
      }
    }
    targetHosts = opts.agents;
  }

  const commandStyle = opts.commandStyle || DEFAULT_COMMAND_STYLE;
  const engineRoot = opts.engineRoot || null;
  if (targetHosts.length === 1) {
    const res = await runExportPlugin({
      host: targetHosts[0],
      out: opts.exportDir,
      commandStyle,
      engineRoot,
    });
    console.log(`✅ 插件导出完成（宿主: ${res.hosts.join(', ')}）-> ${res.outDir}`);
    return res;
  }

  const results = [];
  for (const host of targetHosts) {
    const hostOut = path.join(opts.exportDir, host);
    const res = await runExportPlugin({
      host,
      out: hostOut,
      commandStyle,
      engineRoot,
    });
    results.push(res);
  }
  console.log(`✅ 插件导出完成（宿主: ${targetHosts.join(', ')}）-> ${opts.exportDir}`);
  return { ok: true, outDir: opts.exportDir, hosts: targetHosts, exports: results };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.exportDir) {
    await runExportFromBootstrap(opts);
    return;
  }
  await deployKit({
    target: opts.target,
    agents: opts.agents,
    projectName: opts.projectName,
    sourceRepo: opts.source,
    sourceBranch: opts.branch,
    commandStyle: opts.commandStyle || undefined,
    mode: opts.mode || 'managed',
    engineMode: opts.engineMode || undefined,
    engineRoot: opts.engineRoot || undefined,
    installGitHook: opts.installGitHook,
    withGeminiMd: opts.withGeminiMd,
    noHub: opts.noHub,
    skipDoctor: opts.skipDoctor,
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
  main().catch((err) => {
    console.error(`❌ 部署失败：${err.message}`);
    process.exit(1);
  });
}
