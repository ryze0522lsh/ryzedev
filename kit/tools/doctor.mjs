#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const PROJECT_ROOT = process.cwd();
const VALID_ADAPTERS = new Set(['cursor', 'codex']);
const VALID_MODULES = new Set(['dev', 'qa']);

const DEV_REQUIRED_SKILLS = [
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

function printHelp() {
  console.log('用法: node .dev-coach/scripts/doctor.mjs [--help]');
  console.log('检查当前项目空间的 Node.js、Git、AGENTS.md、配套模块（dev + qa）与适配工具完整性。');
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  printHelp();
  process.exit(0);
}
if (args.length > 0) {
  console.error(`❌ 未知参数: ${args.join(' ')}（使用 --help 查看用法）`);
  process.exit(1);
}

const results = [];

function check(label, fn) {
  try {
    const detail = fn();
    results.push({ ok: true, label, detail: detail || '通过' });
  } catch (err) {
    results.push({ ok: false, label, detail: err.message });
  }
}

function assertExists(relPath) {
  const full = path.join(PROJECT_ROOT, relPath);
  if (!fs.existsSync(full)) {
    throw new Error(`缺少 ${relPath}`);
  }
  return full;
}

function assertNonEmptyFile(relPath) {
  const full = assertExists(relPath);
  const content = fs.readFileSync(full, 'utf8');
  if (!content.trim()) {
    throw new Error(`${relPath} 内容为空`);
  }
  return content;
}

function assertValidSkill(relPath, expectedName) {
  const content = assertNonEmptyFile(relPath);
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(content);
  if (!fmMatch) {
    throw new Error(`${relPath} 缺少有效的 YAML frontmatter`);
  }
  const frontmatter = fmMatch[1];
  const body = fmMatch[2];
  const nameMatch = /^name:\s*(.+)$/m.exec(frontmatter);
  const descMatch = /^description:\s*(.+)$/m.exec(frontmatter);
  if (!nameMatch || !nameMatch[1].trim()) {
    throw new Error(`${relPath} frontmatter 缺少 name 字段`);
  }
  if (nameMatch[1].trim() !== expectedName) {
    throw new Error(`${relPath} 的 name (${nameMatch[1].trim()}) 与目录名 (${expectedName}) 不一致`);
  }
  if (!descMatch || !descMatch[1].trim()) {
    throw new Error(`${relPath} frontmatter 缺少 description 字段`);
  }
  if (!body.trim()) {
    throw new Error(`${relPath} 正文内容为空`);
  }
}

check('Node.js 版本 (>= 18)', () => {
  const major = Number.parseInt(process.versions.node.split('.')[0], 10);
  if (major < 18) {
    throw new Error(`当前 Node.js v${process.versions.node}，需要 >= 18`);
  }
  return `v${process.versions.node}`;
});

check('Git 可用性', () => {
  const out = execFileSync('git', ['--version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  return out;
});

let configuredAdapters = ['cursor', 'codex'];
let configuredModules = ['dev', 'qa'];
const stateRelPath = path.join('.dev-coach', 'state.json');
const stateFullPath = path.join(PROJECT_ROOT, stateRelPath);
if (fs.existsSync(stateFullPath)) {
  check('部署状态 (.dev-coach/state.json)', () => {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(stateFullPath, 'utf8'));
    } catch (err) {
      throw new Error(`JSON 解析失败: ${err.message}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('state.json 必须为 JSON 对象');
    }
    if (parsed.adapters !== undefined) {
      if (!Array.isArray(parsed.adapters) || parsed.adapters.length === 0) {
        throw new Error('state.json 中的 adapters 必须为非空数组');
      }
      for (const adapter of parsed.adapters) {
        if (typeof adapter !== 'string' || !VALID_ADAPTERS.has(adapter)) {
          throw new Error(`state.json 包含不支持的适配器: ${adapter}`);
        }
      }
      configuredAdapters = [...new Set(parsed.adapters)];
    }
    if (parsed.modules !== undefined) {
      if (!Array.isArray(parsed.modules) || parsed.modules.length === 0) {
        throw new Error('state.json 中的 modules 必须为非空数组');
      }
      for (const mod of parsed.modules) {
        if (typeof mod !== 'string' || !VALID_MODULES.has(mod)) {
          throw new Error(`state.json 包含不支持的模块: ${mod}`);
        }
      }
      const normalizedModules = [...new Set(parsed.modules)];
      if (!normalizedModules.includes('dev') || !normalizedModules.includes('qa')) {
        throw new Error('当前阶段交付测试助手仅支持与开发助手配套使用，modules 必须同时包含 dev 与 qa');
      }
      configuredModules = normalizedModules;
    }
    return `有效 (模块: ${configuredModules.join(', ')} | 适配端: ${configuredAdapters.join(', ')})`;
  });
}

const hasDev = configuredModules.includes('dev');
const hasQa = configuredModules.includes('qa');

if (hasDev) {
  check('AGENTS.md 开发守则注入', () => {
    const content = assertNonEmptyFile('AGENTS.md');
    if (
      !content.includes('<!-- dev-coach:start -->') ||
      !content.includes('<!-- dev-coach:end -->')
    ) {
      throw new Error('AGENTS.md 缺少 dev-coach 标记区块');
    }
    return '已注入并保留 dev-coach 标记区块';
  });

  if (configuredAdapters.includes('cursor')) {
    check('Cursor 开发适配 (.cursor/rules 与 8 个技能)', () => {
      assertNonEmptyFile(path.join('.cursor', 'rules', 'dev-coach.mdc'));
      for (const skill of DEV_REQUIRED_SKILLS) {
        assertValidSkill(path.join('.cursor', 'skills', skill, 'SKILL.md'), skill);
      }
      return `dev-coach 规则 + ${DEV_REQUIRED_SKILLS.length} 个技能就绪`;
    });
  }

  if (configuredAdapters.includes('codex')) {
    check('Codex 开发适配 (.codex/config.toml 与 8 个技能)', () => {
      assertNonEmptyFile(path.join('.codex', 'config.toml'));
      for (const skill of DEV_REQUIRED_SKILLS) {
        assertValidSkill(path.join('.codex', 'skills', skill, 'SKILL.md'), skill);
      }
      return `config.toml + ${DEV_REQUIRED_SKILLS.length} 个技能就绪`;
    });
  }

  check('specs/ 文档驱动目录骨架', () => {
    assertExists('specs/project.md');
    assertExists('specs/current');
    assertExists('specs/active');
    assertExists('specs/archive');
    return 'project.md / current / active / archive 完备';
  });

  check('开发工具脚本 (.dev-coach/scripts/)', () => {
    for (const name of ['checkpoint.mjs', 'spec-check.mjs', 'doctor.mjs', 'board.mjs']) {
      assertExists(path.join('.dev-coach', 'scripts', name));
    }
    return '4 个零依赖开发工具全部就绪';
  });
}

if (hasQa) {
  check('AGENTS.md 交付测试守则注入', () => {
    const content = assertNonEmptyFile('AGENTS.md');
    if (
      !content.includes('<!-- qa-coach:start -->') ||
      !content.includes('<!-- qa-coach:end -->')
    ) {
      throw new Error('AGENTS.md 缺少 qa-coach 标记区块');
    }
    return '已注入并保留 qa-coach 标记区块';
  });

  if (configuredAdapters.includes('cursor')) {
    check('Cursor 交付测试适配 (.cursor/commands 与规则/技能)', () => {
      assertNonEmptyFile(path.join('.cursor', 'rules', 'qa-coach.mdc'));
      assertNonEmptyFile(path.join('.cursor', 'commands', 'ceshijiaofu.md'));
      for (const skill of QA_REQUIRED_SKILLS) {
        assertValidSkill(path.join('.cursor', 'skills', skill, 'SKILL.md'), skill);
      }
      return `qa-coach 规则 + /ceshijiaofu 命令 + ${QA_REQUIRED_SKILLS.length} 个技能就绪`;
    });
  }

  if (configuredAdapters.includes('codex')) {
    check('Codex 交付测试适配 (.codex/config.toml 与技能)', () => {
      assertNonEmptyFile(path.join('.codex', 'config.toml'));
      for (const skill of QA_REQUIRED_SKILLS) {
        assertValidSkill(path.join('.codex', 'skills', skill, 'SKILL.md'), skill);
      }
      return `config.toml + ${QA_REQUIRED_SKILLS.length} 个交付测试技能就绪`;
    });
  }

  check('qa/reports/ 交付测试报告目录', () => {
    assertExists(path.join('qa', 'reports'));
    return 'qa/reports 目录就绪';
  });

  check('交付测试工具脚本 (.dev-coach/scripts/)', () => {
    for (const name of ['qa-check.mjs', 'doctor.mjs']) {
      assertExists(path.join('.dev-coach', 'scripts', name));
    }
    return 'qa-check.mjs 与 doctor.mjs 就绪';
  });
}

let failed = 0;
console.log('=== Dev/QA Coach 环境与适配体检 ===');
for (const item of results) {
  const icon = item.ok ? '✅' : '❌';
  if (!item.ok) failed += 1;
  console.log(`${icon} ${item.label}：${item.detail}`);
}

if (failed > 0) {
  console.log(`\n体检未通过（共 ${failed} 项异常），请重新运行 bootstrap.mjs 修复。`);
  process.exit(1);
}

console.log(`\n🎉 所有检查全部通过！已启用模块 [${configuredModules.join(', ')}] 在本项目空间准备就绪。`);
