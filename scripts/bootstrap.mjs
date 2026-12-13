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

const START_MARKER = '<!-- dev-coach:start -->';
const END_MARKER = '<!-- dev-coach:end -->';
const SUPPORTED_AGENTS = new Set(['cursor', 'codex']);
const IGNORED_ENTRIES = new Set([
  '.git',
  '.gitignore',
  '.gitattributes',
  '.cursor',
  '.codex',
  '.dev-coach',
  '.dev-coach-tmp',
  'specs',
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

function readFlagValue(argv, index, flag) {
  const val = argv[index + 1];
  if (val === undefined || val === '' || val.startsWith('-')) {
    throw new Error(`${flag} 缺少有效参数值`);
  }
  return val;
}

function parseArgs(argv) {
  const opts = {
    target: process.cwd(),
    agents: ['cursor', 'codex'],
    projectName: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target') {
      opts.target = path.resolve(readFlagValue(argv, i, '--target'));
      i += 1;
    } else if (arg === '--agents') {
      const raw = readFlagValue(argv, i, '--agents');
      const parsed = raw
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (parsed.length === 0) {
        throw new Error('--agents 不能为空（支持 cursor, codex）');
      }
      opts.agents = [...new Set(parsed)];
      i += 1;
    } else if (arg === '--project-name') {
      const raw = readFlagValue(argv, i, '--project-name').trim();
      if (!raw) {
        throw new Error('--project-name 不能为空');
      }
      opts.projectName = raw;
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log('用法: node scripts/bootstrap.mjs [--target <目录>] [--agents cursor,codex] [--project-name <名称>] [--help]');
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  for (const agent of opts.agents) {
    if (!SUPPORTED_AGENTS.has(agent)) {
      throw new Error(`不支持的 Agent 类型: ${agent}（当前仅支持 cursor, codex）`);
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

function injectAgentsMd(targetRoot, entryContent, manifest) {
  const agentsPath = path.join(targetRoot, 'AGENTS.md');
  const block = `${START_MARKER}\n${entryContent.trimEnd()}\n${END_MARKER}`;

  let nextContent = '';
  if (!fs.existsSync(agentsPath)) {
    nextContent = `${block}\n`;
  } else {
    const existing = fs.readFileSync(agentsPath, 'utf8');
    const startIdx = existing.indexOf(START_MARKER);
    const endIdx = existing.indexOf(END_MARKER);
    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      const before = existing.slice(0, startIdx).trimEnd();
      const after = existing.slice(endIdx + END_MARKER.length).trimStart();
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
  manifest['AGENTS.md'] = sha256(block);
}

function deploySkills(targetRoot, destSkillsRelDir, manifest) {
  const skillsSrcDir = path.join(KIT_DIR, 'skills');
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

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targetRoot = opts.target;
  if (isSameDir(targetRoot, REPO_ROOT)) {
    throw new Error(`禁止将开发助手部署到源套件仓库自身目录（${REPO_ROOT}），请使用 --target <目标项目目录>`);
  }
  fs.mkdirSync(targetRoot, { recursive: true });

  const projectName = opts.projectName || path.basename(targetRoot) || 'my-project';
  const projectType = detectProjectType(targetRoot);
  const manifest = {};

  console.log(`🚀 开始自动部署 Dev Coach 到项目空间：${targetRoot}`);
  console.log(`📌 识别项目类型：${projectType === 'existing' ? '存量已有项目（接管保护模式）' : '全新空白项目'}`);

  // 1. 注入共享 AGENTS.md
  const entryContent = fs.readFileSync(path.join(KIT_DIR, 'rules', 'agents-entry.md'), 'utf8');
  injectAgentsMd(targetRoot, entryContent, manifest);

  // 2. 适配 Cursor
  if (opts.agents.includes('cursor')) {
    copyManagedFile(
      path.join(KIT_DIR, 'rules', 'cursor-rule.mdc'),
      targetRoot,
      path.join('.cursor', 'rules', 'dev-coach.mdc'),
      manifest
    );
    deploySkills(targetRoot, path.join('.cursor', 'skills'), manifest);
  }

  // 3. 适配 Codex
  if (opts.agents.includes('codex')) {
    deploySkills(targetRoot, path.join('.codex', 'skills'), manifest);
    copyIfMissing(
      path.join(KIT_DIR, 'adapters', 'codex-config.toml'),
      path.join(targetRoot, '.codex', 'config.toml')
    );
  }

  // 4. 初始化轻量 specs/ 文档驱动骨架（非破坏式：已有文件不覆盖）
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

  // 5. 部署本地零依赖工具脚本
  const toolsDir = path.join(KIT_DIR, 'tools');
  for (const file of fs.readdirSync(toolsDir)) {
    if (file.endsWith('.mjs')) {
      copyManagedFile(
        path.join(toolsDir, file),
        targetRoot,
        path.join('.dev-coach', 'scripts', file),
        manifest
      );
    }
  }

  // 6. 写入状态与文件清单
  const devCoachDir = path.join(targetRoot, '.dev-coach');
  fs.mkdirSync(devCoachDir, { recursive: true });

  const statePayload = {
    version: '1.0.0',
    projectName,
    projectType,
    adapters: opts.agents,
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

  // 7. 自动执行体检
  console.log('');
  execFileSync(process.execPath, [path.join(devCoachDir, 'scripts', 'doctor.mjs')], {
    cwd: targetRoot,
    stdio: 'inherit',
  });

  console.log('\n👉 下一步引导建议：');
  if (projectType === 'existing') {
    console.log('   这是一个已有代码的项目，请先按 05-understand-first 只读摸底并更新 specs/project.md，再用白话向用户汇报现状。');
  } else {
    console.log('   这是一个全新项目，请立即按 01-grill-beginner 用最多 3 道带推荐项的白话选择题开始需求澄清。');
  }
}

try {
  main();
} catch (err) {
  console.error(`❌ 部署失败：${err.message}`);
  process.exit(1);
}
