#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXPORT_TARGET_HOSTS,
  VALID_COMMAND_STYLES,
  DEFAULT_COMMAND_STYLE,
} from './lib/constants.mjs';
import {
  expandEqualsArgs,
  isSameDir,
  isSubDir,
  isKitSourceRepo,
} from './lib/fs-git.mjs';
import { exportAdapterPlugin } from './adapters/lifecycle.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CANDIDATE_REPO_ROOT = path.resolve(__dirname, '..', '..');

function resolveKitSourceRoot(explicitEngineRoot = null) {
  if (explicitEngineRoot) {
    const abs = path.resolve(explicitEngineRoot);
    if (fs.existsSync(path.join(abs, 'kit', 'skills'))) {
      return abs;
    }
  }
  if (fs.existsSync(path.join(CANDIDATE_REPO_ROOT, 'kit', 'skills'))) {
    return CANDIDATE_REPO_ROOT;
  }
  throw new Error('未找到 kit/skills 源模板目录，请通过 --engine-root 指定 dev-coach-kit 引擎目录');
}

function assertSafeOutDir(outDir, sourceRoot) {
  if (isKitSourceRepo(outDir)) {
    throw new Error(`禁止导出到 dev-coach-kit 源套件仓库目录（${outDir}），请指定外部输出目录`);
  }
  if (sourceRoot && isKitSourceRepo(sourceRoot) && (isSameDir(outDir, sourceRoot) || isSubDir(outDir, sourceRoot))) {
    throw new Error(`禁止将插件导出到源套件仓库内部（${outDir}），请使用 --out 指定仓库外部目录`);
  }
}

function printHelp() {
  const hosts = [...EXPORT_TARGET_HOSTS, 'all'].join('|');
  console.log(`用法: node kit/tools/export-plugin.mjs --host <${hosts}> --out <目录> [--command-style pinyin|en|both] [--engine-root <目录>] [--json] [--help]`);
  console.log('');
  console.log('导出面向多宿主的独立插件包（含 plugin.json、AGENTS.md、skills/ 与宿主专属配置）：');
  console.log(`  --host <host|all>          目标宿主（${EXPORT_TARGET_HOSTS.join(', ')} 或 all）`);
  console.log('  --out <目录>               输出目录（单宿主直接写入该目录；all 写入 <目录>/<host>/）');
  console.log('  --command-style <style>    指令风格：pinyin | en | both（默认 both）');
  console.log('  --engine-root <目录>       可选：写入 MCP Server args 的引擎根目录');
  console.log('  --json                     输出 JSON 格式结果');
  console.log('  --help, -h                 显示帮助并退出');
}

function readFlagValue(argv, index, flag) {
  const val = argv[index + 1];
  if (val === undefined || val === '' || val.startsWith('-')) {
    throw new Error(`${flag} 缺少有效参数值`);
  }
  return val;
}

export function parseCliArgs(rawArgv) {
  const argv = expandEqualsArgs(rawArgv);
  const opts = {
    host: '',
    out: '',
    commandStyle: DEFAULT_COMMAND_STYLE,
    engineRoot: '',
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--host') {
      opts.host = readFlagValue(argv, i, '--host').trim().toLowerCase();
      i += 1;
    } else if (arg === '--out') {
      opts.out = path.resolve(readFlagValue(argv, i, '--out'));
      i += 1;
    } else if (arg === '--command-style') {
      const style = readFlagValue(argv, i, '--command-style').trim().toLowerCase();
      if (!VALID_COMMAND_STYLES.has(style)) {
        throw new Error(`不支持的 --command-style: ${style}（仅支持 pinyin, en, both）`);
      }
      opts.commandStyle = style;
      i += 1;
    } else if (arg === '--engine-root') {
      opts.engineRoot = path.resolve(readFlagValue(argv, i, '--engine-root'));
      i += 1;
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return opts;
}

export async function runExportPlugin(options = {}) {
  const host = String(options.host || '').trim().toLowerCase();
  if (!host) {
    throw new Error(`缺少 --host 参数（支持 ${[...EXPORT_TARGET_HOSTS, 'all'].join(', ')}）`);
  }
  const validHosts = new Set(EXPORT_TARGET_HOSTS);
  if (host !== 'all' && !validHosts.has(host)) {
    throw new Error(`不支持的导出宿主: ${host}（支持 ${[...EXPORT_TARGET_HOSTS, 'all'].join(', ')}）`);
  }
  if (!options.out) {
    throw new Error('缺少 --out <目录> 参数');
  }

  const outDir = path.resolve(options.out);
  const sourceRoot = resolveKitSourceRoot(options.engineRoot || null);
  assertSafeOutDir(outDir, sourceRoot);

  const commandStyle = options.commandStyle || DEFAULT_COMMAND_STYLE;
  const engineRoot = options.engineRoot ? path.resolve(options.engineRoot) : null;

  if (host === 'all') {
    const exportsList = [];
    for (const targetHost of EXPORT_TARGET_HOSTS) {
      const hostOutDir = path.join(outDir, targetHost);
      const res = await exportAdapterPlugin(targetHost, {
        outDir: hostOutDir,
        sourceRoot,
        engineRoot,
        commandStyle,
      });
      exportsList.push(res);
    }
    return {
      ok: true,
      host: 'all',
      outDir,
      commandStyle,
      hosts: [...EXPORT_TARGET_HOSTS],
      exports: exportsList,
    };
  }

  const res = await exportAdapterPlugin(host, {
    outDir,
    sourceRoot,
    engineRoot,
    commandStyle,
  });
  return {
    ok: true,
    host,
    outDir,
    commandStyle,
    hosts: [host],
    exports: [res],
    pluginManifest: res.pluginManifest,
    files: res.files,
  };
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  const res = await runExportPlugin(opts);
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`✅ 插件导出完成（宿主: ${res.hosts.join(', ')}）-> ${res.outDir}`);
    for (const item of res.exports) {
      console.log(`  - ${item.host}: ${item.files.length} 个文件 -> ${item.outDir}`);
    }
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
  main().catch((err) => {
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
    } else {
      console.error(`❌ 插件导出失败: ${err.message}`);
    }
    process.exit(1);
  });
}
