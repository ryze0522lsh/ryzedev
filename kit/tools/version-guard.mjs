#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { expandEqualsArgs, normalizePathSlashes } from './lib/fs-git.mjs';
import { SKIP_FILE_SCAN_DIRS, findMatchingFiles } from './lib/continue-detect.mjs';
import { scrubText, scrubObject } from './lib/secret-scrub.mjs';

const NODE_BUILTINS = new Set(builtinModules.map((m) => m.replace(/^node:/, '')));

const PY_STDLIB = new Set([
  'abc', 'argparse', 'array', 'ast', 'asyncio', 'base64', 'bisect', 'builtins', 'calendar', 'cgi',
  'cmath', 'cmd', 'code', 'codecs', 'collections', 'colorsys', 'compileall', 'concurrent', 'configparser',
  'contextlib', 'contextvars', 'copy', 'copyreg', 'cprofile', 'csv', 'ctypes', 'curses', 'dataclasses',
  'datetime', 'dbm', 'decimal', 'difflib', 'dis', 'doctest', 'email', 'encodings', 'enum', 'errno',
  'faulthandler', 'fcntl', 'filecmp', 'fileinput', 'fnmatch', 'fractions', 'ftplib', 'functools', 'gc',
  'getopt', 'getpass', 'gettext', 'glob', 'graphlib', 'grp', 'gzip', 'hashlib', 'heapq', 'hmac', 'html',
  'http', 'imaplib', 'imghdr', 'importlib', 'inspect', 'io', 'ipaddress', 'itertools', 'json', 'keyword',
  'lib2to3', 'linecache', 'locale', 'logging', 'lzma', 'mailbox', 'mailcap', 'marshal', 'math',
  'mimetypes', 'mmap', 'modulefinder', 'multiprocessing', 'netrc', 'nis', 'nntplib', 'numbers', 'operator',
  'optparse', 'os', 'ossaudiodev', 'pathlib', 'pdb', 'pickle', 'pickletools', 'pipes', 'pkgutil',
  'platform', 'plistlib', 'poplib', 'posix', 'posixpath', 'pprint', 'profile', 'pstats', 'pty', 'pwd',
  'py_compile', 'pyclbr', 'pydoc', 'queue', 'quopri', 'random', 're', 'readline', 'reprlib', 'resource',
  'rlcompleter', 'runpy', 'sched', 'secrets', 'select', 'selectors', 'shelve', 'shlex', 'shutil', 'signal',
  'site', 'smtpd', 'smtplib', 'sndhdr', 'socket', 'socketserver', 'spwd', 'sqlite3', 'ssl', 'stat',
  'statistics', 'string', 'stringprep', 'struct', 'subprocess', 'sunau', 'symtable', 'sys', 'sysconfig',
  'syslog', 'tabnanny', 'tarfile', 'telnetlib', 'tempfile', 'termios', 'test', 'textwrap', 'threading',
  'time', 'timeit', 'tkinter', 'token', 'tokenize', 'tomllib', 'trace', 'traceback', 'tracemalloc', 'tty',
  'turtle', 'turtledemo', 'types', 'typing', 'unicodedata', 'unittest', 'urllib', 'uu', 'uuid', 'venv',
  'warnings', 'wave', 'weakref', 'webbrowser', 'winreg', 'winsound', 'wsgiref', 'xdrlib', 'xml', 'xmlrpc',
  'zipapp', 'zipfile', 'zipimport', 'zlib', 'zoneinfo',
]);

function printHelp() {
  console.log('用法: node .dev-coach/scripts/version-guard.mjs <snapshot|check-imports|live-docs> [选项]');
  console.log('版本锁定与防幻觉守卫：提取真实 Manifest/锁文件版本至 .dev-coach/version-lock-summary.json，校验导入包、子路径导出、跨大版本反模式及实时文档签名。');
  console.log('');
  console.log('子命令:');
  console.log('  snapshot [--target <dir>] [--json]');
  console.log('      解析 package.json + lockfile / pyproject.toml + requirements*.lock 并写入 .dev-coach/version-lock-summary.json');
  console.log('  check-imports [--files <f1,f2...>] [--target <dir>] [--json]');
  console.log('      验证源码导入包是否在 Manifest 声明、node_modules 子路径导出是否存在，并拦截跨大版本 API 幻觉');
  console.log('  live-docs --pkg <name> [--version <ver>] [--registry-url <url>] [--ecosystem <npm|pypi>] [--target <dir>] [--json]');
  console.log('      从包注册表（支持本地 Mock 服务 --registry-url）拉取导出入口、版本、peerDeps 与废弃声明，脱敏后缓存至 specs/current/');
  console.log('');
  console.log('选项:');
  console.log('  --target <dir>         指定项目根目录（默认当前目录）');
  console.log('  --files <list>         指定待检查文件（逗号或空格分隔）');
  console.log('  --pkg <name>           live-docs 目标包名');
  console.log('  --version <ver>        live-docs 目标版本号（默认优先本地锁版本或 latest）');
  console.log('  --registry-url <url>   live-docs 自定义注册表或文档服务地址（如 http://127.0.0.1:...）');
  console.log('  --ecosystem <type>     指定包生态（npm 或 pypi，默认自动识别）');
  console.log('  --json                 以 JSON 格式输出结果');
  console.log('  --help, -h             显示帮助说明');
}

function parseCliArgs(argv) {
  const args = expandEqualsArgs(argv);
  const opts = {
    subcommand: '',
    target: process.cwd(),
    files: [],
    pkg: '',
    version: '',
    registryUrl: '',
    ecosystem: '',
    json: false,
    help: false,
  };
  let collectingFiles = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      collectingFiles = false;
    } else if (arg === '--json') {
      opts.json = true;
      collectingFiles = false;
    } else if (arg === '--live-docs') {
      opts.subcommand = 'live-docs';
      collectingFiles = false;
    } else if (arg === '--target') {
      collectingFiles = false;
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--target 缺少目标项目目录路径');
      }
      opts.target = path.resolve(next);
      i += 1;
    } else if (arg === '--pkg') {
      collectingFiles = false;
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--pkg 缺少包名参数');
      }
      opts.pkg = next.trim();
      i += 1;
    } else if (arg === '--version') {
      collectingFiles = false;
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--version 缺少版本号参数');
      }
      opts.version = next.trim();
      i += 1;
    } else if (arg === '--registry-url') {
      collectingFiles = false;
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--registry-url 缺少服务地址参数');
      }
      opts.registryUrl = next.trim();
      i += 1;
    } else if (arg === '--ecosystem') {
      collectingFiles = false;
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--ecosystem 缺少生态类型参数（npm 或 pypi）');
      }
      opts.ecosystem = next.trim().toLowerCase();
      i += 1;
    } else if (arg === '--files') {
      collectingFiles = true;
      const next = args[i + 1];
      if (next && !next.startsWith('-')) {
        for (const p of next.split(',').map((s) => s.trim()).filter(Boolean)) {
          opts.files.push(p);
        }
        i += 1;
      }
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else if (!opts.subcommand) {
      opts.subcommand = arg;
    } else if (collectingFiles) {
      for (const p of arg.split(',').map((s) => s.trim()).filter(Boolean)) {
        opts.files.push(p);
      }
    } else if (opts.subcommand === 'live-docs' && !opts.pkg) {
      opts.pkg = arg.trim();
    } else {
      opts.files.push(arg);
    }
  }
  return opts;
}

function readJsonBomSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseMajorVersion(verStr) {
  if (!verStr || typeof verStr !== 'string') return null;
  const m = /(\d+)(?:\.\d+)?(?:\.\d+)?/.exec(verStr.trim());
  return m ? Number.parseInt(m[1], 10) : null;
}

function normPyName(name) {
  return String(name || '').trim().toLowerCase().replace(/[-_.]+/g, '-');
}

function parseLockfiles(targetDir) {
  const lockfiles = [];
  const lockedNode = {};
  const lockedPython = {};

  // 1. package-lock.json
  const pkgLockPath = path.join(targetDir, 'package-lock.json');
  if (fs.existsSync(pkgLockPath)) {
    lockfiles.push('package-lock.json');
    const lockObj = readJsonBomSafe(pkgLockPath);
    if (lockObj && lockObj.packages && typeof lockObj.packages === 'object') {
      for (const [k, v] of Object.entries(lockObj.packages)) {
        if (!k.startsWith('node_modules/') || !v || typeof v.version !== 'string') continue;
        const rest = k.slice('node_modules/'.length);
        if (rest.includes('node_modules/')) continue;
        lockedNode[rest] = v.version;
      }
    } else if (lockObj && lockObj.dependencies && typeof lockObj.dependencies === 'object') {
      for (const [k, v] of Object.entries(lockObj.dependencies)) {
        if (v && typeof v.version === 'string') {
          lockedNode[k] = v.version;
        }
      }
    }
  }

  // 2. pnpm-lock.yaml
  const pnpmLockPath = path.join(targetDir, 'pnpm-lock.yaml');
  if (fs.existsSync(pnpmLockPath)) {
    lockfiles.push('pnpm-lock.yaml');
    try {
      const raw = fs.readFileSync(pnpmLockPath, 'utf8');
      const depLineRe = /^\s{4,8}['"]?(@?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?)['"]?\s*:\s*['"]?([0-9]+\.[0-9]+\.[0-9]+[^'"\s(]*)/gm;
      let m;
      while ((m = depLineRe.exec(raw)) !== null) {
        if (!lockedNode[m[1]]) {
          lockedNode[m[1]] = m[2];
        }
      }
      const pkgHeaderRe = /^\s{2,4}['"]?\/?(@?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?)@([0-9]+\.[0-9]+\.[0-9]+[^:'"\s(]*)['"]?\s*:/gm;
      while ((m = pkgHeaderRe.exec(raw)) !== null) {
        if (!lockedNode[m[1]]) {
          lockedNode[m[1]] = m[2];
        }
      }
    } catch {
      // ignore
    }
  }

  // 3. yarn.lock
  const yarnLockPath = path.join(targetDir, 'yarn.lock');
  if (fs.existsSync(yarnLockPath)) {
    lockfiles.push('yarn.lock');
    try {
      const raw = fs.readFileSync(yarnLockPath, 'utf8');
      const blocks = raw.split(/\r?\n\r?\n/);
      for (const block of blocks) {
        const header = /^['"]?(@?[^@\s:,"']+(?:\/[^@\s:,"']+)?)@[^:\r\n]+['"]?:/m.exec(block);
        const ver = /^\s+version(?:\s+|:)['"]?([0-9]+\.[0-9]+\.[0-9]+[^'"\s]*)['"]?/m.exec(block);
        if (header && ver && !lockedNode[header[1]]) {
          lockedNode[header[1]] = ver[1];
        }
      }
    } catch {
      // ignore
    }
  }

  // 4. requirements*.txt / requirements*.lock
  try {
    for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (!/^requirements(?:[._-][A-Za-z0-9._-]+)?\.(?:txt|lock)$/i.test(entry.name)) continue;
      lockfiles.push(entry.name);
      const raw = fs.readFileSync(path.join(targetDir, entry.name), 'utf8');
      for (const line of raw.split(/\r?\n/)) {
        const clean = line.replace(/#.*$/, '').trim();
        if (!clean || clean.startsWith('-')) continue;
        const m = /^([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?\s*(?:==|>=|<=|~=|!=|>|<)?\s*([0-9][A-Za-z0-9.*+-]*)?/.exec(clean);
        if (m) {
          lockedPython[normPyName(m[1])] = m[2] || '*';
        }
      }
    }
  } catch {
    // ignore
  }

  return { lockfiles, lockedNode, lockedPython };
}

function parseManifests(targetDir) {
  const { lockfiles, lockedNode, lockedPython } = parseLockfiles(targetDir);
  const nodeDeps = {};
  const pyDeps = {};
  const manifests = [];

  const pkgPath = path.join(targetDir, 'package.json');
  const pkg = readJsonBomSafe(pkgPath);
  if (pkg) {
    manifests.push('package.json');
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      if (pkg[field] && typeof pkg[field] === 'object') {
        for (const [name, range] of Object.entries(pkg[field])) {
          if (typeof range !== 'string') continue;
          const resolved = lockedNode[name] || range;
          nodeDeps[name] = {
            declared: range,
            resolved,
            major: parseMajorVersion(resolved) ?? parseMajorVersion(range),
            section: field,
          };
        }
      }
    }
  }
  for (const [name, ver] of Object.entries(lockedNode)) {
    if (!nodeDeps[name]) {
      nodeDeps[name] = {
        declared: null,
        resolved: ver,
        major: parseMajorVersion(ver),
        section: 'lockfile',
      };
    }
  }

  const pyprojPath = path.join(targetDir, 'pyproject.toml');
  if (fs.existsSync(pyprojPath)) {
    manifests.push('pyproject.toml');
    try {
      const raw = fs.readFileSync(pyprojPath, 'utf8');
      const depStrRe = /['"]([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?\s*(?:==|>=|<=|~=|!=|>|<|\^)?\s*([0-9][^'"]*)?['"]/g;
      let m;
      while ((m = depStrRe.exec(raw)) !== null) {
        const norm = normPyName(m[1]);
        if (norm === 'python') continue;
        const resolved = lockedPython[norm] || m[2] || '*';
        pyDeps[norm] = {
          declared: m[2] || '*',
          resolved,
          major: parseMajorVersion(resolved),
        };
      }
      const poetryDepRe = /^([A-Za-z0-9_.-]+)\s*=\s*(?:['"]([^'"]+)['"]|\{[^}]*version\s*=\s*['"]([^'"]+)['"])/gm;
      while ((m = poetryDepRe.exec(raw)) !== null) {
        const norm = normPyName(m[1]);
        if (['name', 'version', 'description', 'readme', 'requires-python', 'python', 'license'].includes(norm)) continue;
        const ver = m[2] || m[3] || '*';
        const resolved = lockedPython[norm] || ver;
        pyDeps[norm] = {
          declared: ver,
          resolved,
          major: parseMajorVersion(resolved),
        };
      }
    } catch {
      // ignore
    }
  }

  for (const [name, ver] of Object.entries(lockedPython)) {
    if (!pyDeps[name]) {
      pyDeps[name] = {
        declared: ver,
        resolved: ver,
        major: parseMajorVersion(ver),
      };
    }
  }

  const keyStacks = {};
  for (const k of ['react', 'react-dom', 'next', 'tailwindcss', 'express', 'zod', 'prisma', '@prisma/client']) {
    if (nodeDeps[k]) keyStacks[k] = nodeDeps[k];
  }
  for (const k of ['pydantic', 'sqlalchemy', 'fastapi', 'django', 'flask']) {
    if (pyDeps[k]) keyStacks[k] = pyDeps[k];
  }

  return {
    manifests,
    lockfiles,
    nodeDeps,
    pyDeps,
    keyStacks,
    pkgJson: pkg,
  };
}

function buildSnapshot(targetDir) {
  const info = parseManifests(targetDir);
  const summary = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    targetDir: normalizePathSlashes(targetDir),
    manifests: info.manifests,
    lockfiles: info.lockfiles,
    keyStacks: info.keyStacks,
    nodePackages: Object.fromEntries(
      Object.entries(info.nodeDeps)
        .filter(([, v]) => v.section !== 'lockfile')
        .map(([k, v]) => [k, { declared: v.declared, resolved: v.resolved, major: v.major }])
    ),
    pythonPackages: info.pyDeps,
  };

  const outPath = path.join(targetDir, '.dev-coach', 'version-lock-summary.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmpPath = `${outPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, outPath);

  return {
    ok: true,
    subcommand: 'snapshot',
    summaryPath: '.dev-coach/version-lock-summary.json',
    manifests: info.manifests,
    lockfiles: info.lockfiles,
    nodePackageCount: Object.keys(summary.nodePackages).length,
    pythonPackageCount: Object.keys(summary.pythonPackages).length,
    keyStacks: info.keyStacks,
  };
}

function splitNpmSpecifier(spec) {
  if (spec.startsWith('@')) {
    const parts = spec.split('/');
    if (parts.length < 2) return { pkgName: spec, subpath: '' };
    const pkgName = `${parts[0]}/${parts[1]}`;
    const subpath = parts.slice(2).join('/');
    return { pkgName, subpath };
  }
  const idx = spec.indexOf('/');
  if (idx === -1) return { pkgName: spec, subpath: '' };
  return { pkgName: spec.slice(0, idx), subpath: spec.slice(idx + 1) };
}

function matchExportPattern(patternKey, targetSubpathKey) {
  if (patternKey === targetSubpathKey) return true;
  const starIdx = patternKey.indexOf('*');
  if (starIdx === -1) return false;
  const prefix = patternKey.slice(0, starIdx);
  const suffix = patternKey.slice(starIdx + 1);
  return (
    targetSubpathKey.startsWith(prefix) &&
    targetSubpathKey.endsWith(suffix) &&
    targetSubpathKey.length >= prefix.length + suffix.length
  );
}

function exportTargetNotNull(val) {
  if (val === null) return false;
  if (typeof val === 'string') return true;
  if (Array.isArray(val)) return val.some(exportTargetNotNull);
  if (typeof val === 'object') {
    return Object.values(val).some(exportTargetNotNull);
  }
  return false;
}

function verifyNodeSubpathExport(targetDir, pkgName, subpath) {
  const pkgRoot = path.join(targetDir, 'node_modules', ...pkgName.split('/'));
  const pkgJsonPath = path.join(pkgRoot, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) {
    return { checked: false, exists: true };
  }
  const pkgMeta = readJsonBomSafe(pkgJsonPath);
  if (!pkgMeta) return { checked: false, exists: true };

  if (pkgMeta.exports && typeof pkgMeta.exports === 'object' && !Array.isArray(pkgMeta.exports)) {
    const keys = Object.keys(pkgMeta.exports);
    const hasSubpathKeys = keys.some((k) => k === '.' || k.startsWith('./'));
    if (hasSubpathKeys) {
      const targetKey = `./${subpath}`;
      const matched = keys.some((k) => {
        if (!matchExportPattern(k, targetKey)) return false;
        return exportTargetNotNull(pkgMeta.exports[k]);
      });
      return { checked: true, exists: matched, source: 'package.json#exports' };
    }
  }

  const candidates = [
    path.join(pkgRoot, subpath),
    path.join(pkgRoot, `${subpath}.js`),
    path.join(pkgRoot, `${subpath}.mjs`),
    path.join(pkgRoot, `${subpath}.cjs`),
    path.join(pkgRoot, `${subpath}.ts`),
    path.join(pkgRoot, `${subpath}.d.ts`),
    path.join(pkgRoot, subpath, 'index.js'),
    path.join(pkgRoot, subpath, 'index.mjs'),
    path.join(pkgRoot, subpath, 'index.d.ts'),
  ];
  const exists = candidates.some((c) => fs.existsSync(c));
  return { checked: true, exists, source: 'node_modules' };
}

function collectTsAliasPrefixes(targetDir) {
  const prefixes = [];
  for (const cfgName of ['tsconfig.json', 'jsconfig.json']) {
    const cfg = readJsonBomSafe(path.join(targetDir, cfgName));
    const paths = cfg?.compilerOptions?.paths;
    if (paths && typeof paths === 'object') {
      for (const k of Object.keys(paths)) {
        prefixes.push(k.replace(/\*.*$/, ''));
      }
    }
  }
  return prefixes;
}

function checkImports(targetDir, explicitFiles) {
  const info = parseManifests(targetDir);
  const aliasPrefixes = collectTsAliasPrefixes(targetDir);
  const pkgImports = info.pkgJson?.imports && typeof info.pkgJson.imports === 'object' ? info.pkgJson.imports : {};

  let files = [];
  if (explicitFiles.length > 0) {
    files = explicitFiles
      .map((f) => (path.isAbsolute(f) ? f : path.resolve(targetDir, f)))
      .filter((f) => fs.existsSync(f) && fs.statSync(f).isFile())
      .map((f) => normalizePathSlashes(path.relative(targetDir, f)));
  } else {
    files = findMatchingFiles(targetDir, 6).filter((rel) => {
      const segs = rel.split('/');
      if (segs.some((s) => SKIP_FILE_SCAN_DIRS.has(s) || s === 'qa' || s === 'specs')) return false;
      return /\.(?:[cm]?[jt]sx?|py|css)$/i.test(rel);
    });
  }

  const missingPackages = [];
  const invalidSubpaths = [];
  const antiPatterns = [];

  const reactMajor = info.keyStacks.react?.major ?? null;
  const nextMajor = info.keyStacks.next?.major ?? null;
  const tailwindMajor = info.keyStacks.tailwindcss?.major ?? null;
  const expressMajor = info.keyStacks.express?.major ?? null;
  const pydanticMajor = info.keyStacks.pydantic?.major ?? null;
  const sqlalchemyMajor = info.keyStacks.sqlalchemy?.major ?? null;

  const hasNodeManifest = Boolean(info.pkgJson);
  const hasPyManifest = info.manifests.includes('pyproject.toml') || info.lockfiles.some((l) => l.startsWith('requirements'));

  const localPyModules = new Set(
    files
      .filter((f) => f.endsWith('.py') || f.endsWith('/__init__.py'))
      .flatMap((f) => {
        const seg = f.split('/')[0];
        return [seg.replace(/\.py$/i, ''), path.posix.basename(f, '.py')];
      })
  );

  for (const rel of files) {
    const full = path.join(targetDir, rel);
    let content;
    try {
      const st = fs.statSync(full);
      if (st.size > 512 * 1024) continue;
      content = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/);

    if (/\.(?:[cm]?[jt]sx?)$/i.test(rel)) {
      const importSpecs = [];
      const esImportRe = /(?:^|[;\r\n])\s*(?:import|export)\s+(?:[^;'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
      let m;
      while ((m = esImportRe.exec(content)) !== null) {
        const lineNum = content.slice(0, m.index).split(/\r?\n/).length;
        importSpecs.push({ spec: m[1], line: lineNum });
      }
      const dynRe = /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
      while ((m = dynRe.exec(content)) !== null) {
        const lineNum = content.slice(0, m.index).split(/\r?\n/).length;
        importSpecs.push({ spec: m[1], line: lineNum });
      }

      for (const { spec, line } of importSpecs) {
        if (!spec || spec.startsWith('.') || spec.startsWith('/')) continue;
        if (spec.startsWith('node:') || NODE_BUILTINS.has(spec.split('/')[0])) continue;
        if (spec.startsWith('#') && Object.keys(pkgImports).length > 0) continue;
        if (aliasPrefixes.some((p) => p && spec.startsWith(p))) continue;

        const { pkgName, subpath } = splitNpmSpecifier(spec);
        if (hasNodeManifest && !info.nodeDeps[pkgName]) {
          missingPackages.push({
            file: rel,
            line,
            package: pkgName,
            specifier: spec,
            detail: `导入了未在 package.json 声明的包 "${pkgName}"`,
          });
          continue;
        }
        if (subpath) {
          const subCheck = verifyNodeSubpathExport(targetDir, pkgName, subpath);
          if (subCheck.checked && !subCheck.exists) {
            invalidSubpaths.push({
              file: rel,
              line,
              package: pkgName,
              specifier: spec,
              source: subCheck.source,
              detail: `包 "${pkgName}" (${info.nodeDeps[pkgName]?.resolved || 'unknown'}) 不存在子路径导出 "${spec}"`,
            });
          }
        }
      }

      // Cross-major-version anti-patterns (JS/TS)
      for (let i = 0; i < lines.length; i += 1) {
        const l = lines[i];
        const lineNum = i + 1;
        if (reactMajor !== null && reactMajor >= 19) {
          if (/\bReactDOM\.render\s*\(/.test(l) || /\buseFormState\b/.test(l)) {
            antiPatterns.push({
              file: rel,
              line: lineNum,
              stack: `react@${reactMajor}`,
              detail: 'React 19 已移除 ReactDOM.render / useFormState（请使用 createRoot / useActionState）',
            });
          }
        }
        if (nextMajor !== null && nextMajor >= 15) {
          if (/\b(?:cookies|headers)\s*\(\s*\)/.test(l) && !/\bawait\s+(?:cookies|headers)\s*\(/.test(l) && !/\basync\b.*\b(?:cookies|headers)/.test(l)) {
            antiPatterns.push({
              file: rel,
              line: lineNum,
              stack: `next@${nextMajor}`,
              detail: 'Next.js 15/16 中 cookies() 与 headers() 为异步函数，必须使用 await cookies() / await headers()',
            });
          }
          if (/(?:^|\/)app\//.test(rel) && (/from\s+['"]next\/router['"]/.test(l) || /\bgetServerSideProps\b/.test(l))) {
            antiPatterns.push({
              file: rel,
              line: lineNum,
              stack: `next@${nextMajor}`,
              detail: '禁止在 App Router (app/) 目录混用 Pages Router 的 next/router 或 getServerSideProps',
            });
          }
        }
        if (expressMajor !== null && expressMajor >= 5) {
          if (/\bapp\.del\s*\(/.test(l) || /\bres\.(?:send|json)\s*\(\s*\d{3}\s*,/.test(l)) {
            antiPatterns.push({
              file: rel,
              line: lineNum,
              stack: `express@${expressMajor}`,
              detail: 'Express 5 已移除 app.del() 与 res.send(status, body) 双参数写法，请使用 app.delete() 与 res.status(code).json(...)',
            });
          }
        }
      }
    }

    if (/\.css$/i.test(rel) && tailwindMajor !== null && tailwindMajor >= 4) {
      if (/@tailwind\s+(?:base|components|utilities)\s*;/.test(content)) {
        antiPatterns.push({
          file: rel,
          line: 1,
          stack: `tailwindcss@${tailwindMajor}`,
          detail: 'Tailwind CSS v4 已改用 CSS @import（tailwindcss），请勿混用 v3 @tailwind base/components/utilities 指令',
        });
      }
    }

    if (/\.py$/i.test(rel)) {
      for (let i = 0; i < lines.length; i += 1) {
        const l = lines[i];
        const lineNum = i + 1;
        const pyImp = /^\s*(?:from\s+([A-Za-z0-9_]+)(?:\.[A-Za-z0-9_.]+)?\s+import|import\s+([A-Za-z0-9_]+))/.exec(l);
        if (pyImp) {
          const mod = pyImp[1] || pyImp[2];
          const norm = normPyName(mod);
          if (
            hasPyManifest &&
            !PY_STDLIB.has(mod) &&
            !localPyModules.has(mod) &&
            !mod.startsWith('_') &&
            !info.pyDeps[norm]
          ) {
            missingPackages.push({
              file: rel,
              line: lineNum,
              package: mod,
              specifier: mod,
              detail: `Python 导入了未在 pyproject.toml / requirements 中声明的包 "${mod}"`,
            });
          }
        }

        if (pydanticMajor !== null && pydanticMajor >= 2) {
          if (/\.dict\s*\(\s*\)|\.json\s*\(\s*\)|^\s*class\s+Config\s*:|@validator\s*\(/.test(l)) {
            antiPatterns.push({
              file: rel,
              line: lineNum,
              stack: `pydantic@${pydanticMajor}`,
              detail: 'Pydantic v2 已废弃 .dict() / .json() / class Config / @validator，请使用 model_dump() / model_config / @field_validator',
            });
          }
        }
        if (sqlalchemyMajor !== null && sqlalchemyMajor >= 2) {
          if (/from\s+sqlalchemy\.ext\.declarative\s+import\s+declarative_base/.test(l)) {
            antiPatterns.push({
              file: rel,
              line: lineNum,
              stack: `sqlalchemy@${sqlalchemyMajor}`,
              detail: 'SQLAlchemy 2.x 请使用 from sqlalchemy.orm import DeclarativeBase 替代 legacy declarative_base()',
            });
          }
        }
      }
    }
  }

  const ok = missingPackages.length === 0 && invalidSubpaths.length === 0 && antiPatterns.length === 0;
  return {
    ok,
    subcommand: 'check-imports',
    scannedFiles: files.length,
    keyStacks: info.keyStacks,
    missingPackages,
    invalidSubpaths,
    antiPatterns,
  };
}

function scrubLiveDocString(input) {
  if (input === null || input === undefined) return '';
  let out = scrubText(String(input));
  out = out.replace(/(?:git\+)?(?:https?|ssh|ftp):\/\/[^\s"'`)<>]+/gi, '<REDACTED>');
  out = out.replace(
    /([?&](?:token|key|secret|auth|password|passwd|access_token|api_key|sig|signature)=)[^&\s"'`<>]+/gi,
    '$1<REDACTED>'
  );
  out = out.replace(
    /\b((?:access_?|auth_?|api_?|refresh_?|session_?|oauth_?)?token\s*[:=]\s*)(?![0-9]+(?:\b|$)|<REDACTED>)([^\s"'`,;<>]+)/gi,
    '$1<REDACTED>'
  );
  return out;
}

function scrubLiveDocValue(value, seen = new WeakSet()) {
  const preScrubbed = scrubObject(value);
  function walk(node) {
    if (typeof node === 'string') return scrubLiveDocString(node);
    if (node === null || typeof node !== 'object') return node;
    if (seen.has(node)) return '[Circular]';
    seen.add(node);
    if (Array.isArray(node)) return node.map((item) => walk(item));
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = walk(v);
    }
    return out;
  }
  return walk(preScrubbed);
}

function toSafePkgSlug(pkgName) {
  const cleaned = String(pkgName || '')
    .trim()
    .replace(/^@/, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'package';
}

function summarizeExportTarget(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) {
    const parts = val.map((item) => summarizeExportTarget(item)).filter(Boolean);
    return parts.join(' | ') || null;
  }
  if (typeof val === 'object') {
    const entries = Object.entries(val)
      .map(([cond, target]) => {
        const sub = summarizeExportTarget(target);
        return sub ? `${cond}:${sub}` : null;
      })
      .filter(Boolean);
    return entries.join(', ') || null;
  }
  return String(val);
}

function extractNpmExports(manifest) {
  const exportsMap = {};
  const entrypoints = new Set();

  if (manifest.exports && typeof manifest.exports === 'object' && !Array.isArray(manifest.exports)) {
    const keys = Object.keys(manifest.exports);
    const hasSubpaths = keys.some((k) => k === '.' || k.startsWith('./'));
    if (hasSubpaths) {
      for (const [subKey, target] of Object.entries(manifest.exports)) {
        const summary = summarizeExportTarget(target);
        if (summary !== null) {
          exportsMap[subKey] = summary;
          entrypoints.add(subKey);
        }
      }
    } else {
      const summary = summarizeExportTarget(manifest.exports);
      if (summary !== null) {
        exportsMap['.'] = summary;
        entrypoints.add('.');
      }
    }
  } else if (typeof manifest.exports === 'string') {
    exportsMap['.'] = manifest.exports;
    entrypoints.add('.');
  }

  if (typeof manifest.main === 'string' && manifest.main.trim()) {
    entrypoints.add('.');
    if (!exportsMap['.']) exportsMap['.'] = manifest.main.trim();
  }
  if (typeof manifest.module === 'string' && manifest.module.trim()) {
    entrypoints.add('.');
    if (!exportsMap['.']) exportsMap['.'] = manifest.module.trim();
  }
  if (typeof manifest.bin === 'string' && manifest.bin.trim()) {
    entrypoints.add(`bin:${manifest.bin.trim()}`);
  } else if (manifest.bin && typeof manifest.bin === 'object') {
    for (const binName of Object.keys(manifest.bin)) {
      entrypoints.add(`bin:${binName}`);
    }
  }

  return {
    entrypoints: [...entrypoints],
    exports: exportsMap,
  };
}

function buildRegistryCandidateUrls(pkg, ecosystem, registryUrl, requestedVersion) {
  const base = registryUrl.replace(/\/+$/, '');
  const candidates = [];
  if (ecosystem === 'pypi') {
    const encodedPkg = encodeURIComponent(pkg);
    const hasPypiSuffix = /\/pypi$/i.test(base);
    if (requestedVersion && requestedVersion !== 'latest') {
      const encodedVer = encodeURIComponent(requestedVersion);
      candidates.push(`${base}/${encodedPkg}/${encodedVer}/json`);
      if (!hasPypiSuffix) candidates.push(`${base}/pypi/${encodedPkg}/${encodedVer}/json`);
    }
    candidates.push(`${base}/${encodedPkg}/json`);
    if (!hasPypiSuffix) candidates.push(`${base}/pypi/${encodedPkg}/json`);
    candidates.push(`${base}/${encodedPkg}`);
  } else {
    let encodedNpm = encodeURIComponent(pkg);
    if (pkg.startsWith('@') && pkg.includes('/')) {
      const [scope, ...rest] = pkg.split('/');
      encodedNpm = `${scope}%2f${encodeURIComponent(rest.join('/'))}`;
    }
    if (requestedVersion && requestedVersion !== 'latest') {
      candidates.push(`${base}/${encodedNpm}`);
      if (encodedNpm !== pkg) candidates.push(`${base}/${pkg}`);
      candidates.push(`${base}/${encodedNpm}/${encodeURIComponent(requestedVersion)}`);
      if (encodedNpm !== pkg) candidates.push(`${base}/${pkg}/${encodeURIComponent(requestedVersion)}`);
    } else {
      candidates.push(`${base}/${encodedNpm}`);
      if (encodedNpm !== pkg) candidates.push(`${base}/${pkg}`);
    }
  }
  return [...new Set(candidates)];
}

async function fetchRegistryMetadata(candidates) {
  let lastError = '未收到有效的注册表响应';
  let lastStatus = 0;
  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'dev-coach-version-guard/2.1',
        },
        signal: AbortSignal.timeout(8000),
      });
      lastStatus = res.status;
      if (!res.ok) {
        lastError = `HTTP ${res.status}`;
        continue;
      }
      const text = await res.text();
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ok: true, url, data: parsed };
      }
      lastError = '响应不是有效的 JSON 对象';
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
    }
  }
  return { ok: false, status: lastStatus, error: lastError };
}

async function runLiveDocs(targetDir, opts) {
  const pkg = String(opts.pkg || '').trim();
  if (!pkg) {
    throw new Error('live-docs 需要通过 --pkg <name> 指定包名');
  }
  if (opts.ecosystem && opts.ecosystem !== 'npm' && opts.ecosystem !== 'pypi') {
    throw new Error(`不支持的 --ecosystem 类型: ${opts.ecosystem}（仅支持 npm 或 pypi）`);
  }

  const info = parseManifests(targetDir);
  const normPy = normPyName(pkg);
  const localNode = info.nodeDeps[pkg] || null;
  const localPy = info.pyDeps[normPy] || null;

  let ecosystem = opts.ecosystem;
  if (!ecosystem) {
    if (opts.registryUrl && /pypi/i.test(opts.registryUrl)) {
      ecosystem = 'pypi';
    } else if (pkg.startsWith('@') || localNode) {
      ecosystem = 'npm';
    } else if (localPy) {
      ecosystem = 'pypi';
    } else if (!info.pkgJson && (info.manifests.includes('pyproject.toml') || info.lockfiles.some((l) => l.startsWith('requirements')))) {
      ecosystem = 'pypi';
    } else {
      ecosystem = 'npm';
    }
  }

  const localEntry = ecosystem === 'pypi' ? localPy : localNode;
  const localVersion = localEntry ? localEntry.resolved : null;
  const defaultRegistry = ecosystem === 'pypi' ? 'https://pypi.org/pypi' : 'https://registry.npmjs.org';
  const registryUrl = opts.registryUrl || defaultRegistry;

  let parsedRegistryUrl;
  try {
    parsedRegistryUrl = new URL(registryUrl);
  } catch {
    throw new Error(`无效的 --registry-url 地址: ${registryUrl}`);
  }
  if (parsedRegistryUrl.protocol !== 'http:' && parsedRegistryUrl.protocol !== 'https:') {
    throw new Error(`--registry-url 仅支持 http/https 协议: ${parsedRegistryUrl.protocol}`);
  }

  const requestedVersion = opts.version || (localVersion && /^\d+\.\d+\.\d+/.test(localVersion) ? localVersion : 'latest');
  const candidates = buildRegistryCandidateUrls(pkg, ecosystem, registryUrl, opts.version || '');
  const fetched = await fetchRegistryMetadata(candidates);
  if (!fetched.ok) {
    throw new Error(`无法拉取 "${pkg}" 的实时注册表文档: ${fetched.error}`);
  }

  const data = fetched.data;
  let resolvedVersion = null;
  let latestVersion = null;
  let entrypoints = [];
  let exportsMap = {};
  let typesPath = null;
  let peerDependencies = {};
  const deprecations = [];
  let signatures = [];
  let description = '';

  if (ecosystem === 'pypi' || (data.info && typeof data.info === 'object' && !data.versions)) {
    const pyInfo = data.info && typeof data.info === 'object' ? data.info : data;
    latestVersion = typeof pyInfo.version === 'string' ? pyInfo.version : null;
    if (opts.version && data.releases && typeof data.releases === 'object' && !data.releases[opts.version] && pyInfo.version !== opts.version) {
      throw new Error(`PyPI 包 "${pkg}" 中未找到指定版本: ${opts.version}`);
    }
    resolvedVersion = opts.version || latestVersion || 'unknown';
    description = typeof pyInfo.summary === 'string' ? pyInfo.summary : '';
    const modName = String(pyInfo.name || pkg).replace(/-/g, '_');
    entrypoints = [modName];
    if (Array.isArray(pyInfo.entrypoints)) {
      entrypoints = [...new Set([...entrypoints, ...pyInfo.entrypoints.map(String)])];
    }
    if (Array.isArray(pyInfo.requires_dist)) {
      for (const reqItem of pyInfo.requires_dist) {
        if (typeof reqItem !== 'string') continue;
        const m = /^([A-Za-z0-9_.-]+(?:\[[^\]]+\])?)\s*(.*)$/.exec(reqItem.trim());
        if (m) {
          peerDependencies[m[1]] = m[2] || '*';
        }
      }
    }
    if (pyInfo.yanked) {
      deprecations.push(
        typeof pyInfo.yanked_reason === 'string' && pyInfo.yanked_reason.trim()
          ? `Yanked: ${pyInfo.yanked_reason.trim()}`
          : '该版本已被 PyPI 标记为 yanked'
      );
    }
    if (Array.isArray(pyInfo.deprecations)) {
      deprecations.push(...pyInfo.deprecations.map(String));
    }
    if (Array.isArray(data.signatures || pyInfo.signatures)) {
      signatures = (data.signatures || pyInfo.signatures).slice(0, 50);
    }
  } else {
    const distTags = data['dist-tags'] && typeof data['dist-tags'] === 'object' ? data['dist-tags'] : {};
    latestVersion = typeof distTags.latest === 'string' ? distTags.latest : (typeof data.version === 'string' ? data.version : null);
    let versionManifest = null;
    if (data.versions && typeof data.versions === 'object') {
      const targetKey = opts.version && opts.version !== 'latest'
        ? (distTags[opts.version] || opts.version)
        : (localVersion && data.versions[localVersion] ? localVersion : latestVersion);
      if (targetKey && data.versions[targetKey]) {
        versionManifest = data.versions[targetKey];
      } else if (opts.version && opts.version !== 'latest') {
        throw new Error(`注册表包 "${pkg}" 中未找到版本: ${opts.version}`);
      } else {
        const versionKeys = Object.keys(data.versions);
        if (versionKeys.length > 0) {
          versionManifest = data.versions[versionKeys[versionKeys.length - 1]];
        }
      }
    } else if (typeof data.version === 'string' || data.exports || data.main || data.name) {
      versionManifest = data;
    }

    if (!versionManifest) {
      throw new Error(`包 "${pkg}" 的注册表响应缺少版本清单`);
    }

    resolvedVersion = typeof versionManifest.version === 'string' ? versionManifest.version : (latestVersion || requestedVersion);
    description = typeof versionManifest.description === 'string'
      ? versionManifest.description
      : (typeof data.description === 'string' ? data.description : '');
    const extracted = extractNpmExports(versionManifest);
    entrypoints = extracted.entrypoints;
    exportsMap = extracted.exports;
    typesPath = typeof versionManifest.types === 'string'
      ? versionManifest.types
      : (typeof versionManifest.typings === 'string' ? versionManifest.typings : null);
    if (versionManifest.peerDependencies && typeof versionManifest.peerDependencies === 'object') {
      peerDependencies = { ...versionManifest.peerDependencies };
    }
    if (typeof versionManifest.deprecated === 'string' && versionManifest.deprecated.trim()) {
      deprecations.push(versionManifest.deprecated.trim());
    } else if (versionManifest.deprecated === true) {
      deprecations.push('该版本已标记为 deprecated');
    }
    if (Array.isArray(versionManifest.deprecations)) {
      deprecations.push(...versionManifest.deprecations.map(String));
    }
    const rawSigs = versionManifest.signatures || data.signatures || versionManifest.apis || data.apis;
    if (Array.isArray(rawSigs)) {
      signatures = rawSigs.slice(0, 50);
    } else if (rawSigs && typeof rawSigs === 'object') {
      signatures = Object.entries(rawSigs).map(([name, sig]) => `${name}: ${typeof sig === 'string' ? sig : JSON.stringify(sig)}`);
    }
  }

  const localMajor = parseMajorVersion(localVersion || '');
  const resolvedMajor = parseMajorVersion(resolvedVersion || '');
  const majorMismatch = localMajor !== null && resolvedMajor !== null && localMajor !== resolvedMajor;

  const scrubbedPayload = scrubLiveDocValue({
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    package: pkg,
    ecosystem,
    requestedVersion,
    resolvedVersion,
    latestVersion,
    localVersion,
    majorMismatch,
    description,
    entrypoints,
    exports: exportsMap,
    types: typesPath,
    peerDependencies,
    deprecations,
    signatures,
    registrySource: '<REDACTED>',
    scrubbed: true,
  });

  const safePkg = toSafePkgSlug(pkg);
  const cacheRel = `specs/current/api-docs-${safePkg}.md`;
  const cacheAbs = path.join(targetDir, 'specs', 'current', `api-docs-${safePkg}.md`);

  const mdLines = [
    `# API Signature Cache: ${scrubbedPayload.package}`,
    '',
    `- Ecosystem: \`${scrubbedPayload.ecosystem}\``,
    `- Resolved Version: \`${scrubbedPayload.resolvedVersion}\``,
    `- Latest Version: \`${scrubbedPayload.latestVersion || scrubbedPayload.resolvedVersion}\``,
    `- Local Locked Version: \`${scrubbedPayload.localVersion || 'not-declared'}\``,
    `- Major Mismatch: \`${scrubbedPayload.majorMismatch}\``,
    `- Registry Source: ${scrubbedPayload.registrySource}`,
    `- Generated At: ${scrubbedPayload.generatedAt}`,
    '',
  ];
  if (scrubbedPayload.description) {
    mdLines.push('## Summary', '', scrubbedPayload.description, '');
  }
  mdLines.push('## Exported Entrypoints', '');
  if (scrubbedPayload.entrypoints.length > 0) {
    for (const ep of scrubbedPayload.entrypoints) {
      const target = scrubbedPayload.exports[ep];
      mdLines.push(target ? `- \`${ep}\` -> \`${target}\`` : `- \`${ep}\``);
    }
  } else {
    mdLines.push('- (none declared)');
  }
  if (scrubbedPayload.types) {
    mdLines.push(`- types: \`${scrubbedPayload.types}\``);
  }
  mdLines.push('', '## Peer Dependencies', '');
  const peerEntries = Object.entries(scrubbedPayload.peerDependencies || {});
  if (peerEntries.length > 0) {
    for (const [dep, ver] of peerEntries) {
      mdLines.push(`- \`${dep}\`: \`${ver}\``);
    }
  } else {
    mdLines.push('- (none)');
  }
  mdLines.push('', '## Deprecations', '');
  if (scrubbedPayload.deprecations.length > 0) {
    for (const depMsg of scrubbedPayload.deprecations) {
      mdLines.push(`- ⚠️ ${depMsg}`);
    }
  } else {
    mdLines.push('- (none)');
  }
  if (scrubbedPayload.signatures.length > 0) {
    mdLines.push('', '## Verified API Signatures', '');
    for (const sig of scrubbedPayload.signatures) {
      mdLines.push(`- \`${typeof sig === 'string' ? sig : JSON.stringify(sig)}\``);
    }
  }
  mdLines.push('', '## Cached JSON Snapshot', '', '```json', JSON.stringify(scrubbedPayload, null, 2), '```', '');

  const finalMarkdown = scrubLiveDocString(mdLines.join('\n'));
  fs.mkdirSync(path.dirname(cacheAbs), { recursive: true });
  const tmpPath = `${cacheAbs}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, finalMarkdown, 'utf8');
  fs.renameSync(tmpPath, cacheAbs);

  return {
    ok: true,
    subcommand: 'live-docs',
    safePkg,
    cachePath: cacheRel,
    cacheAbsPath: normalizePathSlashes(cacheAbs),
    ...scrubbedPayload,
  };
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }

  if (opts.help || !opts.subcommand) {
    printHelp();
    process.exit(opts.help ? 0 : 1);
  }

  if (!fs.existsSync(opts.target) || !fs.statSync(opts.target).isDirectory()) {
    const msg = `目标项目目录不存在或不是有效目录: ${opts.target}`;
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
    } else {
      console.error(`❌ ${msg}`);
    }
    process.exit(1);
  }

  let result;
  try {
    if (opts.subcommand === 'snapshot') {
      result = buildSnapshot(opts.target);
    } else if (opts.subcommand === 'check-imports') {
      result = checkImports(opts.target, opts.files);
    } else if (opts.subcommand === 'live-docs') {
      result = await runLiveDocs(opts.target, opts);
    } else {
      throw new Error(`未知子命令: ${opts.subcommand}（支持 snapshot, check-imports, live-docs）`);
    }
  } catch (err) {
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
    } else {
      console.error(`❌ ${err.message}`);
    }
    process.exit(1);
  }

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.ok ? 0 : 1);
  }

  if (opts.subcommand === 'snapshot') {
    console.log(`✅ 已生成版本锁定摘要: ${result.summaryPath}`);
    console.log(`   Manifest: ${result.manifests.join(', ') || '无'} | Lockfile: ${result.lockfiles.join(', ') || '无'}`);
  } else if (opts.subcommand === 'live-docs') {
    console.log(`✅ 已拉取并缓存 ${result.package}@${result.resolvedVersion} 签名文档: ${result.cachePath}`);
    console.log(`   导出入口: ${result.entrypoints.join(', ') || '无'} | 废弃提醒: ${result.deprecations.length} 条`);
  } else {
    if (result.ok) {
      console.log(`✅ 导入与版本校验通过（扫描 ${result.scannedFiles} 个文件，零幻觉包与跨大版本违规）`);
    } else {
      console.log('❌ 导入或版本校验未通过：');
      for (const m of result.missingPackages) {
        console.log(`   - [缺失依赖] ${m.file}:${m.line} ${m.detail}`);
      }
      for (const s of result.invalidSubpaths) {
        console.log(`   - [无效子路径] ${s.file}:${s.line} ${s.detail}`);
      }
      for (const a of result.antiPatterns) {
        console.log(`   - [跨版本反模式 ${a.stack}] ${a.file}:${a.line} ${a.detail}`);
      }
    }
  }
  process.exit(result.ok ? 0 : 1);
}

main();
