#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SUPPORTED_AGENTS as VALID_ADAPTERS,
  UNIFIED_INIT_COMMAND,
  LEGACY_INIT_COMMAND,
  VALID_COMMAND_STYLES,
  DEFAULT_COMMAND_STYLE,
  COMMAND_PAIRS,
  CLAU_WORD,
} from './lib/constants.mjs';
import { readJsonSafe } from './lib/fs-git.mjs';
import {
  renderSkillForHost,
  renderCommandForHost,
  renderOpenAiYamlForHost,
} from './lib/host-render.mjs';
import {
  parseAdaptersList,
  resolveInstalledAdapters,
  getActiveCommandNames,
  syncProjectStyleThroughLifecycle,
  syncProjectAdaptersThroughLifecycle,
} from './adapters/lifecycle.mjs';

const __filename = fileURLToPath(import.meta.url);

export {
  VALID_ADAPTERS,
  UNIFIED_INIT_COMMAND,
  LEGACY_INIT_COMMAND,
  VALID_COMMAND_STYLES,
  DEFAULT_COMMAND_STYLE,
  COMMAND_PAIRS,
  parseAdaptersList,
  resolveInstalledAdapters,
  getActiveCommandNames,
};

export function normalizeCommandStyle(raw, fallback = DEFAULT_COMMAND_STYLE) {
  if (typeof raw === 'string') {
    const norm = raw.trim().toLowerCase();
    if (VALID_COMMAND_STYLES.has(norm)) {
      return norm;
    }
  }
  return fallback;
}

export function getActiveVariants(style) {
  const norm = normalizeCommandStyle(style);
  if (norm === 'pinyin') return ['pinyin'];
  if (norm === 'en') return ['en'];
  return ['pinyin', 'en'];
}

export function getAllKnownCommandFilePaths() {
  const paths = new Set();
  const allInitNames = [UNIFIED_INIT_COMMAND, LEGACY_INIT_COMMAND];
  const addCommandNamePaths = (name) => {
    paths.add(`.cursor/commands/${name}.md`);
    paths.add(`.cursor/skills/${name}/SKILL.md`);
    paths.add(`.codex/skills/${name}/SKILL.md`);
    paths.add(`.codex/skills/${name}/agents/openai.yaml`);
    paths.add(`.agents/skills/${name}/SKILL.md`);
    paths.add(`.agent/workflows/${name}.md`);
    paths.add(`.agent/skills/${name}/SKILL.md`);
    paths.add(`.workbuddy/skills/${name}/SKILL.md`);
    paths.add(`.deepseek/skills/${name}/SKILL.md`);
    paths.add(`.hermes/skills/${name}/SKILL.md`);
    paths.add(`.${CLAU_WORD}/skills/${name}/SKILL.md`);
  };
  for (const name of allInitNames) {
    addCommandNamePaths(name);
  }
  for (const pair of COMMAND_PAIRS) {
    for (const name of [pair.pinyin, pair.en, pair.legacy].filter(Boolean)) {
      addCommandNamePaths(name);
    }
  }
  return [...paths].sort();
}

export function renderCommandContent(rawContent, pair, targetVariant, options = {}) {
  return renderCommandForHost(rawContent, {
    hostId: options.hostId || 'cursor',
    pair,
    variant: targetVariant,
    skillsRelDir: options.skillsRelDir || '.cursor/skills',
  });
}

export function renderSkillContent(rawContent, pair, targetVariant, options = {}) {
  const hasHost = Boolean(options && options.hostId);
  return renderSkillForHost(rawContent, {
    hostId: hasHost ? options.hostId : 'agents',
    pair,
    variant: targetVariant,
    commandStyle: options.commandStyle || DEFAULT_COMMAND_STYLE,
    engineMode: options.engineMode || 'full',
    includeCheatSheet: hasHost ? options.includeCheatSheet : false,
  });
}

export function renderOpenAiYamlContent(rawContent, pair, targetVariant) {
  return renderOpenAiYamlForHost(rawContent, pair, targetVariant);
}

export function resolveProjectCommandStyle(projectRoot, explicitStyle = null) {
  if (typeof explicitStyle === 'string' && explicitStyle.trim()) {
    const norm = explicitStyle.trim().toLowerCase();
    if (VALID_COMMAND_STYLES.has(norm)) {
      return norm;
    }
  }
  const configObj = readJsonSafe(path.join(projectRoot, '.dev-coach', 'config.json'));
  if (configObj && typeof configObj.commandStyle === 'string') {
    const norm = configObj.commandStyle.trim().toLowerCase();
    if (VALID_COMMAND_STYLES.has(norm)) {
      return norm;
    }
  }
  const stateObj = readJsonSafe(path.join(projectRoot, '.dev-coach', 'state.json'));
  if (stateObj && typeof stateObj.commandStyle === 'string') {
    const norm = stateObj.commandStyle.trim().toLowerCase();
    if (VALID_COMMAND_STYLES.has(norm)) {
      return norm;
    }
  }
  return DEFAULT_COMMAND_STYLE;
}

export function syncProjectCommandStyle(projectRoot, targetStyle, options = {}) {
  return syncProjectStyleThroughLifecycle(projectRoot, targetStyle, options);
}

export function syncProjectAdapters(projectRoot, targetAdapters) {
  return syncProjectAdaptersThroughLifecycle(projectRoot, targetAdapters);
}

export async function syncProjectCommandStyleAsync(projectRoot, targetStyle, options = {}) {
  return syncProjectStyleThroughLifecycle(projectRoot, targetStyle, options);
}

export async function syncProjectAdaptersAsync(projectRoot, targetAdapters) {
  return syncProjectAdaptersThroughLifecycle(projectRoot, targetAdapters);
}

function printHelp() {
  console.log('用法: node .dev-coach/scripts/command-style.mjs [--get | --set <pinyin|en|both>] [--target <目录>] [--json] [--help]');
  console.log('');
  console.log('离线查询或切换 Dev/QA Coach 的 dc- 指令风格（统一保留 /dc-init）：');
  console.log('  --get                     查看当前生效的指令风格与命令列表（默认）');
  console.log('  --set <pinyin|en|both>    切换指令风格并同步 Cursor/Codex 命令与技能文件');
  console.log('  --target <目录>           指定目标项目根目录（默认当前目录）');
  console.log('  --json                    输出 JSON 格式结果');
  console.log('  --help, -h                显示帮助并退出');
}

function parseCliArgs(argv) {
  const opts = {
    action: 'get',
    style: '',
    target: process.cwd(),
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--get') {
      opts.action = 'get';
    } else if (arg === '--set') {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) {
        throw new Error('--set 缺少参数值（支持 pinyin、en 或 both）');
      }
      opts.action = 'set';
      opts.style = val.trim().toLowerCase();
      i += 1;
    } else if (arg.startsWith('--set=')) {
      opts.action = 'set';
      opts.style = arg.slice('--set='.length).trim().toLowerCase();
    } else if (arg === '--target') {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) {
        throw new Error('--target 缺少目录路径');
      }
      opts.target = path.resolve(val);
      i += 1;
    } else if (arg.startsWith('--target=')) {
      opts.target = path.resolve(arg.slice('--target='.length));
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (opts.action === 'get') {
    const style = resolveProjectCommandStyle(opts.target);
    const stateObj = readJsonSafe(path.join(opts.target, '.dev-coach', 'state.json'));
    const modules =
      stateObj && Array.isArray(stateObj.modules) && stateObj.modules.length > 0
        ? stateObj.modules
        : ['dev', 'qa'];
    const activeCommands = getActiveCommandNames(style, modules);
    const payload = { ok: true, commandStyle: style, activeCommands };
    if (opts.json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(`当前指令风格: ${style}`);
      console.log(`生效指令: ${activeCommands.all.map((c) => `/${c}`).join('  ')}`);
    }
    process.exit(0);
  }

  if (!VALID_COMMAND_STYLES.has(opts.style)) {
    throw new Error('--set 必须为 pinyin、en 或 both');
  }

  const cfgPath = path.join(opts.target, '.dev-coach', 'config.json');
  const existingCfg = readJsonSafe(cfgPath);
  if (existingCfg) {
    const nextCfg = {
      ...existingCfg,
      commandStyle: opts.style,
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(cfgPath, JSON.stringify(nextCfg, null, 2) + '\n', 'utf8');
  }

  const res = syncProjectCommandStyle(opts.target, opts.style);
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`✅ 已切换指令风格为 ${res.commandStyle}`);
    console.log(`- 生效指令: ${res.activeCommands.all.map((c) => `/${c}`).join('  ')}`);
    console.log(`- 文件同步: 新增 ${res.added.length} 项 | 清理 ${res.removed.length} 项`);
  }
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
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
    } else {
      console.error(`❌ ${err.message}`);
    }
    process.exit(1);
  }
}
