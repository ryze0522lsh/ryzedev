#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const KIT_DIR = path.join(REPO_ROOT, 'kit');
const QA_KIT_DIR = path.join(REPO_ROOT, 'qa-kit');

const DEV_START_MARKER = '<!-- dev-coach:start -->';
const DEV_END_MARKER = '<!-- dev-coach:end -->';
const QA_START_MARKER = '<!-- qa-coach:start -->';
const QA_END_MARKER = '<!-- qa-coach:end -->';

const SUPPORTED_AGENTS = new Set(['cursor', 'codex']);
const SUPPORTED_MODULES = new Set(['dev', 'qa']);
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

function isSameDir(a, b) {
  const normalizeDir = (p) => {
    const resolved = fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return normalizeDir(a) === normalizeDir(b);
}

function isSubDir(targetPath, parentPath) {
  const normalizeDir = (p) => {
    const resolved = fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const targetNorm = normalizeDir(targetPath);
  const parentNorm = normalizeDir(parentPath);
  const rel = path.relative(parentNorm, targetNorm);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isKitSourceRepo(dir) {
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
    modules: ['dev', 'qa'],
    projectName: '',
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
    } else if (arg === '--modules') {
      opts.modules = parseListFlag(
        readFlagValue(argv, i, '--modules'),
        '--modules',
        SUPPORTED_MODULES,
        'dev, qa'
      );
      i += 1;
    } else if (arg === '--project-name') {
      const raw = readFlagValue(argv, i, '--project-name').trim();
      if (!raw) {
        throw new Error('--project-name 不能为空');
      }
      opts.projectName = raw;
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        '用法: node scripts/bootstrap.mjs [--target <目录>] [--agents cursor,codex] [--modules dev,qa] [--project-name <名称>] [--help]'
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

function writeManagedFile(targetRoot, relPath, content, manifest) {
  const fullPath = path.join(targetRoot, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  manifest[relPath.replace(/\\/g, '/')] = sha256(content);
}

function copyManagedFile(srcPath, targetRoot, relPath, manifest) {
  const content = fs.readFileSync(srcPath);
  const fullPath = path.join(targetRoot, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content);
  manifest[relPath.replace(/\\/g, '/')] = sha256(content);
}

function copyIfMissing(srcPath, destPath, transformFn) {
  if (fs.existsSync(destPath)) {
    return false;
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  if (transformFn) {
    const raw = fs.readFileSync(srcPath, 'utf8');
    fs.writeFileSync(destPath, transformFn(raw), 'utf8');
  } else {
    fs.copyFileSync(srcPath, destPath);
  }
  return true;
}

function detectProjectType(targetRoot) {
  if (!fs.existsSync(targetRoot)) return 'new';
  const entries = fs.readdirSync(targetRoot);
  const hasExistingCode = entries.some((name) => !IGNORED_ENTRIES.has(name));
  return hasExistingCode ? 'existing' : 'new';
}

function injectAgentsBlock(targetRoot, startMarker, endMarker, entryContent, manifestKey, manifest) {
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
  manifest[manifestKey] = sha256(block);
}

function deploySkills(skillsSrcDir, targetRoot, destSkillsRelDir, manifest) {
  if (!fs.existsSync(skillsSrcDir)) return;
  const skillDirs = fs
    .readdirSync(skillsSrcDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const dir of skillDirs) {
    const srcSkillFile = path.join(skillsSrcDir, dir.name, 'SKILL.md');
    if (fs.existsSync(srcSkillFile)) {
      const rel = path.join(destSkillsRelDir, dir.name, 'SKILL.md');
      copyManagedFile(srcSkillFile, targetRoot, rel, manifest);
    }
  }
}

function deployCommands(commandsSrcDir, targetRoot, destCommandsRelDir, manifest) {
  if (!fs.existsSync(commandsSrcDir)) return;
  const files = fs
    .readdirSync(commandsSrcDir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.md'))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const file of files) {
    const rel = path.join(destCommandsRelDir, file.name);
    copyManagedFile(path.join(commandsSrcDir, file.name), targetRoot, rel, manifest);
  }
}

function deployTools(toolsSrcDir, targetRoot, manifest) {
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
      manifest
    );
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targetRoot = opts.target;
  if (isSameDir(targetRoot, REPO_ROOT) || isSubDir(targetRoot, REPO_ROOT) || isKitSourceRepo(targetRoot)) {
    throw new Error(`禁止将开发助手部署到源套件仓库目录（${targetRoot}），请使用 --target <目标项目目录>`);
  }
  fs.mkdirSync(targetRoot, { recursive: true });

  const hasDev = opts.modules.includes('dev');
  const hasQa = opts.modules.includes('qa');
  const projectName = opts.projectName || path.basename(targetRoot) || 'my-project';
  const projectType = detectProjectType(targetRoot);
  const manifest = {};

  console.log(`🚀 开始自动部署 Dev/QA Coach 到项目空间：${targetRoot}`);
  console.log(`📦 启用模块：${opts.modules.join(', ')} | 适配端：${opts.agents.join(', ')}`);
  console.log(`📌 识别项目类型：${projectType === 'existing' ? '存量已有项目（接管保护模式）' : '全新空白项目'}`);

  // 1. 部署开发助手模块 (dev)
  if (hasDev) {
    const devEntry = fs.readFileSync(path.join(KIT_DIR, 'rules', 'agents-entry.md'), 'utf8');
    injectAgentsBlock(
      targetRoot,
      DEV_START_MARKER,
      DEV_END_MARKER,
      devEntry,
      'AGENTS.md#dev-coach',
      manifest
    );

    if (opts.agents.includes('cursor')) {
      copyManagedFile(
        path.join(KIT_DIR, 'rules', 'cursor-rule.mdc'),
        targetRoot,
        path.join('.cursor', 'rules', 'dev-coach.mdc'),
        manifest
      );
      deploySkills(path.join(KIT_DIR, 'skills'), targetRoot, path.join('.cursor', 'skills'), manifest);
    }

    if (opts.agents.includes('codex')) {
      deploySkills(path.join(KIT_DIR, 'skills'), targetRoot, path.join('.codex', 'skills'), manifest);
      copyIfMissing(
        path.join(KIT_DIR, 'adapters', 'codex-config.toml'),
        path.join(targetRoot, '.codex', 'config.toml')
      );
    }

    fs.mkdirSync(path.join(targetRoot, 'specs', 'current'), { recursive: true });
    fs.mkdirSync(path.join(targetRoot, 'specs', 'active'), { recursive: true });
    fs.mkdirSync(path.join(targetRoot, 'specs', 'archive'), { recursive: true });

    copyIfMissing(
      path.join(KIT_DIR, 'specs-init', 'project.md'),
      path.join(targetRoot, 'specs', 'project.md'),
      (raw) => raw.replace(/\{\{PROJECT_NAME\}\}/g, projectName)
    );
    copyIfMissing(
      path.join(KIT_DIR, 'specs-init', 'current-readme.md'),
      path.join(targetRoot, 'specs', 'current', 'README.md')
    );
    copyIfMissing(
      path.join(KIT_DIR, 'specs-init', 'active-readme.md'),
      path.join(targetRoot, 'specs', 'active', 'README.md')
    );
    copyIfMissing(
      path.join(KIT_DIR, 'specs-init', 'archive-readme.md'),
      path.join(targetRoot, 'specs', 'archive', 'README.md')
    );

    deployTools(path.join(KIT_DIR, 'tools'), targetRoot, manifest);
  }

  // 2. 部署交付测试助手模块 (qa)
  if (hasQa) {
    const qaEntry = fs.readFileSync(path.join(QA_KIT_DIR, 'rules', 'qa-agents-entry.md'), 'utf8');
    injectAgentsBlock(
      targetRoot,
      QA_START_MARKER,
      QA_END_MARKER,
      qaEntry,
      'AGENTS.md#qa-coach',
      manifest
    );

    if (opts.agents.includes('cursor')) {
      copyManagedFile(
        path.join(QA_KIT_DIR, 'rules', 'qa-cursor-rule.mdc'),
        targetRoot,
        path.join('.cursor', 'rules', 'qa-coach.mdc'),
        manifest
      );
      deployCommands(path.join(QA_KIT_DIR, 'commands'), targetRoot, path.join('.cursor', 'commands'), manifest);
      deploySkills(path.join(QA_KIT_DIR, 'skills'), targetRoot, path.join('.cursor', 'skills'), manifest);
    }

    if (opts.agents.includes('codex')) {
      deploySkills(path.join(QA_KIT_DIR, 'skills'), targetRoot, path.join('.codex', 'skills'), manifest);
      copyIfMissing(
        path.join(QA_KIT_DIR, 'adapters', 'codex-config.toml'),
        path.join(targetRoot, '.codex', 'config.toml')
      );
    }

    fs.mkdirSync(path.join(targetRoot, 'qa', 'reports'), { recursive: true });
    copyIfMissing(
      path.join(QA_KIT_DIR, 'qa-init', 'reports-readme.md'),
      path.join(targetRoot, 'qa', 'reports', 'README.md')
    );

    deployTools(path.join(QA_KIT_DIR, 'tools'), targetRoot, manifest);
    if (!hasDev) {
      copyManagedFile(
        path.join(KIT_DIR, 'tools', 'doctor.mjs'),
        targetRoot,
        path.join('.dev-coach', 'scripts', 'doctor.mjs'),
        manifest
      );
    }
  }

  // 3. 写入状态与文件清单
  const devCoachDir = path.join(targetRoot, '.dev-coach');
  fs.mkdirSync(devCoachDir, { recursive: true });

  const statePayload = {
    version: '1.1.0',
    projectName,
    projectType,
    adapters: opts.agents,
    modules: opts.modules,
    deployedAt: new Date().toISOString(),
  };
  writeManagedFile(
    targetRoot,
    path.join('.dev-coach', 'state.json'),
    JSON.stringify(statePayload, null, 2) + '\n',
    manifest
  );
  fs.writeFileSync(
    path.join(devCoachDir, 'manifest.json'),
    JSON.stringify({ generatedAt: statePayload.deployedAt, files: manifest }, null, 2) + '\n',
    'utf8'
  );

  // 4. 自动执行体检
  console.log('');
  execFileSync(process.execPath, [path.join(devCoachDir, 'scripts', 'doctor.mjs')], {
    cwd: targetRoot,
    stdio: 'inherit',
  });

  console.log('\n👉 下一步引导建议：');
  if (!hasDev && hasQa) {
    console.log('   交付测试助手已就绪！需要做整体测试时，直接输入 /ceshijiaofu（Codex 也可用 $ceshijiaofu）即可开启交付测试。');
  } else if (projectType === 'existing') {
    console.log('   这是一个已有代码的项目，请先按 05-understand-first 只读摸底并更新 specs/project.md，再用白话向用户汇报现状。');
    if (hasQa) {
      console.log('   后续开发完成准备交付时，可直接输入 /ceshijiaofu 开启交付整体测试。');
    }
  } else {
    console.log('   这是一个全新项目，请立即按 01-grill-beginner 用最多 3 道带推荐项的白话选择题开始需求澄清。');
    if (hasQa) {
      console.log('   后续开发完成准备交付时，可直接输入 /ceshijiaofu 开启交付整体测试。');
    }
  }
}

try {
  main();
} catch (err) {
  console.error(`❌ 部署失败：${err.message}`);
  process.exit(1);
}
