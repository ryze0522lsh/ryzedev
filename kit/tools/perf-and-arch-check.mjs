#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RUNTIME_ARTIFACT_DIRS, KIT_INFRA_DIRS } from './lib/constants.mjs';
import { expandEqualsArgs, normalizePathSlashes, realDirKey, isTextBuffer } from './lib/fs-git.mjs';
import { stripCodeComments } from './lib/code-refs.mjs';

const __filename = fileURLToPath(import.meta.url);

const SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?|py)$/i;
const JS_TS_EXT_RE = /\.(?:[cm]?[jt]sx?)$/i;
const PY_EXT_RE = /\.py$/i;
const SKIP_SCAN_DIRS = new Set([
  ...KIT_INFRA_DIRS,
  ...RUNTIME_ARTIFACT_DIRS,
  '.git',
  'node_modules',
  'specs',
  'qa',
  '.dev-coach',
  '.dev-coach-tmp',
]);

const DEFAULT_MAX_COMPLEXITY = 15;
const DEFAULT_MAX_FAN_OUT = 12;
const DEFAULT_MAX_LOC = 500;
const DEFAULT_MAX_BUNDLE_KB = 500;
const BUNDLE_REGRESSION_RATIO = 0.15;
const MAX_SOURCE_FILE_BYTES = 1024 * 1024;
const MAX_SCAN_FILES = 3000;

const CONTROL_KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'while',
  'switch',
  'catch',
  'with',
  'try',
  'finally',
  'do',
  'return',
  'throw',
  'new',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
  'case',
  'default',
  'import',
  'export',
]);

const REQUEST_OR_PER_CALL_RECEIVERS = new Set([
  'req',
  'res',
  'request',
  'response',
  'stream',
  'rl',
  'readline',
  'child',
  'proc',
]);

function printHelp() {
  console.log(
    '用法: node .dev-coach/scripts/perf-and-arch-check.mjs [--check-budgets] [--check-bundle] [--probe-n-plus-one] [--probe-memory] [--probe-script <file>] [--baseline <file>] [--max-complexity <n>] [--max-fan-out <n>] [--max-loc <n>] [--max-bundle-kb <n>] [--target <目录>] [--json] [--help]'
  );
  console.log('PP-09 架构耦合度/复杂度预算门禁、构建产物体积回归检查与 N+1 / 内存泄漏性能探针。');
  console.log('');
  console.log('选项:');
  console.log('  --check-budgets           检查循环依赖、模块扇出（fan-out）、单文件行数与函数圈复杂度预算');
  console.log('  --check-bundle            检查构建产物（dist/、build/、.next/static/、out/）体积预算与基线回归');
  console.log('  --probe-n-plus-one        静态探测循环体（for/while/.map/.forEach）内的 await DB/ORM/HTTP 查询（N+1）');
  console.log('  --probe-memory            静态检测定时器/事件监听/无界缓存泄漏，并支持可选运行时内存探针');
  console.log('  --probe-script <file>     配合 --probe-memory 运行指定脚本并检测实时堆内存/活跃句柄增量');
  console.log('  --baseline <file>         指定基线 JSON 文件（用于比较 Bundle 体积 > +15% 回归或预算基线）');
  console.log(`  --max-complexity <n>      单个函数最大圈复杂度预算（默认 ${DEFAULT_MAX_COMPLEXITY}）`);
  console.log(`  --max-fan-out <n>         单文件最大模块依赖扇出数（默认 ${DEFAULT_MAX_FAN_OUT}）`);
  console.log(`  --max-loc <n>             单文件最大代码行数预算（默认 ${DEFAULT_MAX_LOC}）`);
  console.log(`  --max-bundle-kb <n>       构建产物总大小/单块预算上限 KB（默认 ${DEFAULT_MAX_BUNDLE_KB}）`);
  console.log('  --target <dir>            指定待检查的项目根目录（默认当前工作目录）');
  console.log('  --json                    以 JSON 格式输出结果');
  console.log('  --help, -h                显示帮助说明');
}

function parsePositiveInt(raw, flagName) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${flagName} 需要正整数`);
  }
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error(`${flagName} 需要正整数`);
  }
  return n;
}

function parseCliArgs(argv) {
  const args = expandEqualsArgs(argv);
  const opts = {
    checkBudgets: false,
    checkBundle: false,
    probeNPlusOne: false,
    probeMemory: false,
    probeScript: '',
    baseline: '',
    maxComplexity: DEFAULT_MAX_COMPLEXITY,
    maxFanOut: DEFAULT_MAX_FAN_OUT,
    maxLoc: DEFAULT_MAX_LOC,
    maxBundleKb: DEFAULT_MAX_BUNDLE_KB,
    target: process.cwd(),
    json: false,
    help: false,
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--check-budgets') {
      opts.checkBudgets = true;
    } else if (arg === '--check-bundle') {
      opts.checkBundle = true;
    } else if (arg === '--probe-n-plus-one') {
      opts.probeNPlusOne = true;
    } else if (arg === '--probe-memory') {
      opts.probeMemory = true;
    } else if (arg === '--probe-script') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--probe-script 缺少脚本文件路径');
      }
      opts.probeScript = next.trim();
      i += 1;
    } else if (arg === '--baseline') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--baseline 缺少基线文件路径');
      }
      opts.baseline = next.trim();
      i += 1;
    } else if (arg === '--max-complexity') {
      opts.maxComplexity = parsePositiveInt(args[i + 1], '--max-complexity');
      i += 1;
    } else if (arg === '--max-fan-out') {
      opts.maxFanOut = parsePositiveInt(args[i + 1], '--max-fan-out');
      i += 1;
    } else if (arg === '--max-loc') {
      opts.maxLoc = parsePositiveInt(args[i + 1], '--max-loc');
      i += 1;
    } else if (arg === '--max-bundle-kb') {
      opts.maxBundleKb = parsePositiveInt(args[i + 1], '--max-bundle-kb');
      i += 1;
    } else if (arg === '--target') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--target 缺少目标项目目录路径');
      }
      opts.target = path.resolve(next);
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else {
      throw new Error(`不支持的位置参数: ${arg}（使用 --help 查看用法）`);
    }
  }

  const anyExplicit = opts.checkBudgets || opts.checkBundle || opts.probeNPlusOne || opts.probeMemory;
  if (!anyExplicit) {
    opts.checkBudgets = true;
    opts.checkBundle = true;
    opts.probeNPlusOne = true;
    opts.probeMemory = true;
    opts.autoBundleOptional = true;
  } else {
    opts.autoBundleOptional = false;
  }

  return opts;
}

export function collectSourceFiles(targetDir) {
  const resolvedRoot = path.resolve(targetDir || process.cwd());
  const out = [];
  const visitedDirs = new Set();

  function walk(dirAbs, depth) {
    if (depth > 10 || out.length >= MAX_SCAN_FILES || visitedDirs.size >= 2500) return;
    let dirLst;
    try {
      dirLst = fs.lstatSync(dirAbs);
    } catch {
      return;
    }
    if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) return;
    const key = realDirKey(dirAbs);
    if (!key || visitedDirs.has(key)) return;
    visitedDirs.add(key);

    let entries = [];
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }

    for (const entry of entries) {
      if (out.length >= MAX_SCAN_FILES) break;
      if (entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.') || SKIP_SCAN_DIRS.has(entry.name)) continue;

      const full = path.join(dirAbs, entry.name);
      let lst;
      try {
        lst = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;
      if (lst.isDirectory()) {
        walk(full, depth + 1);
      } else if (lst.isFile()) {
        if (!SOURCE_EXT_RE.test(entry.name)) continue;
        if (/\.min\.[cm]?js$/i.test(entry.name) || /\.d\.[cm]?ts$/i.test(entry.name)) continue;
        if (lst.size > MAX_SOURCE_FILE_BYTES) continue;
        let buf;
        try {
          buf = fs.readFileSync(full);
        } catch {
          continue;
        }
        if (!isTextBuffer(buf)) continue;
        const rel = normalizePathSlashes(path.relative(resolvedRoot, full));
        const rawText = buf.toString('utf8');
        const commentStripped = stripCodeComments(rawText, entry.name);
        out.push({
          rel,
          full,
          name: entry.name,
          isPy: PY_EXT_RE.test(entry.name),
          isJsTs: JS_TS_EXT_RE.test(entry.name),
          rawText,
          commentStripped,
        });
      }
    }
  }

  walk(resolvedRoot, 0);
  return out;
}

export function maskLiteralsPreservingLines(commentStripped, fileName) {
  const lower = String(fileName || '').toLowerCase();
  const isPy = lower.endsWith('.py');
  const isJsTs = JS_TS_EXT_RE.test(lower);
  const len = commentStripped.length;
  const out = [];
  const tplBraceStack = [];
  let state = 'code'; // 'code' | 'sq' | 'dq' | 'bt' | 'tsq' | 'tdq' | 'regex'
  let inRegexClass = false;
  let lastTokenChar = '';
  let wordBuf = '';
  let lastIdent = '';

  const flushWord = () => {
    if (wordBuf) {
      lastIdent = wordBuf;
      lastTokenChar = 'W';
      wordBuf = '';
    }
  };

  for (let i = 0; i < len; i += 1) {
    const ch = commentStripped[i];
    const next = i + 1 < len ? commentStripped[i + 1] : '';

    if (state === 'sq' || state === 'dq') {
      if (ch === '\\' && i + 1 < len) {
        out.push(next === '\n' ? '\n' : ' ');
        i += 1;
        continue;
      }
      const q = state === 'sq' ? "'" : '"';
      if (ch === q || ch === '\n') {
        out.push(ch);
        state = 'code';
        lastTokenChar = ch === '\n' ? '\n' : q;
      } else {
        out.push(' ');
      }
      continue;
    }

    if (state === 'tsq' || state === 'tdq') {
      if (ch === '\\' && i + 1 < len) {
        out.push(next === '\n' ? '\n' : ' ');
        i += 1;
        continue;
      }
      const q = state === 'tsq' ? "'" : '"';
      if (ch === q && commentStripped[i + 1] === q && commentStripped[i + 2] === q) {
        out.push(q, q, q);
        i += 2;
        state = 'code';
        lastTokenChar = q;
      } else {
        out.push(ch === '\n' ? '\n' : ' ');
      }
      continue;
    }

    if (state === 'bt') {
      if (ch === '\\' && i + 1 < len) {
        out.push(next === '\n' ? '\n' : ' ');
        i += 1;
        continue;
      }
      if (ch === '$' && next === '{') {
        out.push('${');
        i += 1;
        state = 'code';
        tplBraceStack.push(1);
        lastTokenChar = '{';
        lastIdent = '';
        continue;
      }
      if (ch === '`') {
        out.push('`');
        state = 'code';
        lastTokenChar = '`';
      } else {
        out.push(ch === '\n' ? '\n' : ' ');
      }
      continue;
    }

    if (state === 'regex') {
      if (ch === '\\' && i + 1 < len) {
        out.push(' ');
        i += 1;
        continue;
      }
      if (ch === '[') {
        inRegexClass = true;
        out.push(' ');
      } else if (ch === ']' && inRegexClass) {
        inRegexClass = false;
        out.push(' ');
      } else if ((ch === '/' && !inRegexClass) || ch === '\n') {
        out.push(ch);
        state = 'code';
        inRegexClass = false;
        lastTokenChar = ch === '\n' ? '\n' : '/';
      } else {
        out.push(' ');
      }
      continue;
    }

    // state === 'code'
    if (tplBraceStack.length > 0) {
      if (ch === '{') {
        tplBraceStack[tplBraceStack.length - 1] += 1;
      } else if (ch === '}') {
        tplBraceStack[tplBraceStack.length - 1] -= 1;
        if (tplBraceStack[tplBraceStack.length - 1] === 0) {
          tplBraceStack.pop();
          flushWord();
          out.push('}');
          state = 'bt';
          continue;
        }
      }
    }

    if (isJsTs && ch === '/') {
      flushWord();
      const canStartRegex =
        lastTokenChar === '' ||
        '=(,[!:;&|?{}~^+-*%<>\n'.includes(lastTokenChar) ||
        /^(?:return|case|throw|typeof|void|delete|await|yield|in|of|else)$/.test(lastIdent);
      if (canStartRegex) {
        state = 'regex';
        inRegexClass = false;
        out.push(ch);
        lastIdent = '';
        continue;
      }
      out.push(ch);
      lastTokenChar = ch;
      lastIdent = '';
      continue;
    }

    if (isPy && (ch === "'" || ch === '"') && next === ch && commentStripped[i + 2] === ch) {
      flushWord();
      state = ch === "'" ? 'tsq' : 'tdq';
      out.push(ch, ch, ch);
      i += 2;
      lastIdent = '';
      continue;
    }

    if (ch === "'" || ch === '"') {
      flushWord();
      state = ch === "'" ? 'sq' : 'dq';
      out.push(ch);
      lastIdent = '';
      continue;
    }

    if (isJsTs && ch === '`') {
      flushWord();
      state = 'bt';
      out.push(ch);
      lastIdent = '';
      continue;
    }

    out.push(ch);
    if (/[A-Za-z0-9_$]/.test(ch)) {
      wordBuf += ch;
    } else {
      flushWord();
      if (ch === '\n' || !/\s/.test(ch)) {
        lastTokenChar = ch;
        if (ch !== '\n' && !/\s/.test(ch)) {
          lastIdent = '';
        }
      }
    }
  }

  return out.join('');
}

function extractImportsFromSource(fileObj) {
  const imports = [];
  const text = fileObj.commentStripped;
  if (fileObj.isJsTs) {
    const patterns = [
      /\b(?:import|export)\s+(?:type\s+)?(?:\*\s+as\s+[A-Za-z0-9_$]+|\{[^;{}]*\}|[A-Za-z0-9_$]+(?:\s*,\s*(?:\*\s+as\s+[A-Za-z0-9_$]+|\{[^;{}]*\}))?)\s+from\s*['"]([^'"\r\n]+)['"]/g,
      /^\s*import\s+['"]([^'"\r\n]+)['"]/gm,
      /\bimport\s*\(\s*['"]([^'"\r\n]+)['"]\s*\)/g,
      /\brequire\s*\(\s*['"]([^'"\r\n]+)['"]\s*\)/g,
    ];
    for (const re of patterns) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        const spec = m[1].trim();
        if (spec) imports.push(spec);
      }
    }
  } else if (fileObj.isPy) {
    const fromRe = /^\s*from\s+(\.+[A-Za-z0-9_.]*|[A-Za-z0-9_.]+)\s+import\b/gm;
    let m;
    while ((m = fromRe.exec(text)) !== null) {
      const spec = m[1].trim();
      if (spec) imports.push(spec);
    }
    const impRe = /^\s*import\s+([A-Za-z0-9_.,\s]+?)(?:\s+as\s+[A-Za-z0-9_]+)?\s*(?:;|$)/gm;
    while ((m = impRe.exec(text)) !== null) {
      for (const part of m[1].split(',')) {
        const mod = part.trim().split(/\s+as\s+/i)[0].trim();
        if (mod) imports.push(mod);
      }
    }
  }
  return imports;
}

function normalizePackageKey(spec) {
  if (spec.startsWith('node:')) return spec;
  if (spec.startsWith('@')) {
    const segs = spec.split('/');
    return segs.length >= 2 ? `${segs[0]}/${segs[1]}` : spec;
  }
  return spec.split('/')[0];
}

function resolveInternalModule(fromRel, spec, relSet, isPy) {
  if (isPy) {
    const fromDir = path.posix.dirname(fromRel);
    if (spec.startsWith('.')) {
      const dotMatch = /^(\.+)(.*)$/.exec(spec);
      if (!dotMatch) return null;
      const upLevels = dotMatch[1].length - 1;
      let baseDir = fromDir === '.' ? '' : fromDir;
      for (let i = 0; i < upLevels; i += 1) {
        baseDir = path.posix.dirname(baseDir);
        if (baseDir === '.') baseDir = '';
      }
      const modPart = dotMatch[2].replace(/\./g, '/');
      const candBase = modPart ? (baseDir ? `${baseDir}/${modPart}` : modPart) : baseDir;
      for (const cand of [`${candBase}.py`, `${candBase}/__init__.py`]) {
        const norm = normalizePathSlashes(cand).replace(/^\/+/, '');
        if (relSet.has(norm)) return norm;
      }
      return null;
    }
    const modPath = spec.replace(/\./g, '/');
    for (const prefix of ['', 'src/']) {
      for (const cand of [`${prefix}${modPath}.py`, `${prefix}${modPath}/__init__.py`]) {
        if (relSet.has(cand)) return cand;
      }
    }
    return null;
  }

  if (!spec.startsWith('./') && !spec.startsWith('../')) {
    return null;
  }
  const fromDir = path.posix.dirname(fromRel);
  const joined = path.posix.normalize(fromDir === '.' ? spec : `${fromDir}/${spec}`);
  if (relSet.has(joined)) return joined;

  // Handle TS importing .js/.mjs/.cjs that maps to .ts/.tsx/.mts/.cts
  const extMapped = joined
    .replace(/\.js$/i, '.ts')
    .replace(/\.mjs$/i, '.mts')
    .replace(/\.cjs$/i, '.cts');
  if (extMapped !== joined && relSet.has(extMapped)) return extMapped;
  const jsxMapped = joined.replace(/\.js$/i, '.tsx');
  if (jsxMapped !== joined && relSet.has(jsxMapped)) return jsxMapped;

  for (const ext of ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx']) {
    if (relSet.has(`${joined}${ext}`)) return `${joined}${ext}`;
  }
  for (const idx of ['index.js', 'index.mjs', 'index.ts', 'index.tsx']) {
    if (relSet.has(`${joined}/${idx}`)) return `${joined}/${idx}`;
  }
  return null;
}

function findCircularDependencies(adjMap) {
  const nodes = [...adjMap.keys()].sort();
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const stack = [];
  const onStack = new Set();
  const sccs = [];

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = [...(adjMap.get(v) || [])].sort();
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc = [];
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      scc.sort();
      if (scc.length > 1 || (scc.length === 1 && (adjMap.get(scc[0]) || new Set()).has(scc[0]))) {
        sccs.push(scc);
      }
    }
  }

  for (const node of nodes) {
    if (!indices.has(node)) {
      strongConnect(node);
    }
  }

  const cycles = [];
  for (const scc of sccs) {
    if (scc.length === 1) {
      cycles.push([scc[0], scc[0]]);
      continue;
    }
    const sccSet = new Set(scc);
    const start = scc[0];
    const queue = [[start]];
    const visited = new Set();
    let foundPath = null;
    while (queue.length > 0 && !foundPath) {
      const curPath = queue.shift();
      const tail = curPath[curPath.length - 1];
      const neighbors = [...(adjMap.get(tail) || [])].filter((n) => sccSet.has(n)).sort();
      for (const nxt of neighbors) {
        if (nxt === start) {
          foundPath = [...curPath, start];
          break;
        }
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push([...curPath, nxt]);
        }
      }
    }
    cycles.push(foundPath || [...scc, start]);
  }

  cycles.sort((a, b) => a.join(' -> ').localeCompare(b.join(' -> ')));
  return cycles;
}

function tokenizeJsTs(maskedCode) {
  const tokens = [];
  const len = maskedCode.length;
  let line = 1;
  let i = 0;

  while (i < len) {
    const ch = maskedCode[i];
    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_$]/.test(maskedCode[j])) j += 1;
      tokens.push({ type: 'word', value: maskedCode.slice(i, j), line, pos: i });
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[0-9A-Za-z_.]/.test(maskedCode[j])) j += 1;
      tokens.push({ type: 'num', value: maskedCode.slice(i, j), line, pos: i });
      i = j;
      continue;
    }
    const two = maskedCode.slice(i, i + 2);
    if (two === '=>' || two === '&&' || two === '||' || two === '??' || two === '?.' || two === '?:') {
      tokens.push({ type: 'punct', value: two, line, pos: i });
      i += 2;
      continue;
    }
    tokens.push({ type: 'punct', value: ch, line, pos: i });
    i += 1;
  }
  return tokens;
}

function findMatchingParenBackward(tokens, closeIdx) {
  let depth = 0;
  for (let i = closeIdx; i >= 0; i -= 1) {
    if (tokens[i].value === ')') depth += 1;
    else if (tokens[i].value === '(') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function detectJsTsFunctionAtBrace(tokens, braceIdx) {
  const prev = braceIdx > 0 ? tokens[braceIdx - 1] : null;
  if (!prev) return null;

  // Arrow function: ... => {
  if (prev.value === '=>') {
    let name = '';
    let scanIdx = braceIdx - 2;
    if (scanIdx >= 0 && tokens[scanIdx].value === ')') {
      const openIdx = findMatchingParenBackward(tokens, scanIdx);
      if (openIdx >= 0) scanIdx = openIdx - 1;
    } else if (scanIdx >= 0 && tokens[scanIdx].type === 'word') {
      scanIdx -= 1;
    }
    if (scanIdx >= 0 && tokens[scanIdx].value === 'async') {
      scanIdx -= 1;
    }
    if (scanIdx >= 1 && (tokens[scanIdx].value === '=' || tokens[scanIdx].value === ':')) {
      const cand = tokens[scanIdx - 1];
      if (cand.type === 'word') name = cand.value;
    }
    return { name: name || `<arrow>@L${tokens[braceIdx].line}`, line: tokens[braceIdx].line };
  }

  // Regular function or method: (...) [: ReturnType] {
  let rparenIdx = -1;
  if (prev.value === ')') {
    rparenIdx = braceIdx - 1;
  } else {
    // Allow TS return type annotation between ) and {
    for (let j = braceIdx - 1; j >= 0 && braceIdx - j <= 30; j -= 1) {
      const v = tokens[j].value;
      if (v === ';' || v === '{' || v === '}' || v === '=' || v === '=>') break;
      if (v === ')') {
        const hasColon = tokens.slice(j + 1, braceIdx).some((t) => t.value === ':');
        if (hasColon) rparenIdx = j;
        break;
      }
    }
  }
  if (rparenIdx < 0) return null;

  const lparenIdx = findMatchingParenBackward(tokens, rparenIdx);
  if (lparenIdx <= 0) return null;

  const before = tokens[lparenIdx - 1];
  const before2 = lparenIdx >= 2 ? tokens[lparenIdx - 2] : null;
  const before3 = lparenIdx >= 3 ? tokens[lparenIdx - 3] : null;

  // `function name(` or `function* name(` or `function (`
  if (before.value === 'function' || (before.value === '*' && before2 && before2.value === 'function')) {
    return { name: `<anonymous>@L${tokens[lparenIdx].line}`, line: tokens[lparenIdx].line };
  }
  if (before.type === 'word') {
    if (CONTROL_KEYWORDS.has(before.value)) return null;
    if (before.value === 'await' && before2 && before2.value === 'for') return null;

    if (
      (before2 && before2.value === 'function') ||
      (before2 && before2.value === '*' && before3 && before3.value === 'function')
    ) {
      return { name: before.value, line: before.line };
    }

    // Method declaration in class or object literal (preceded by class/obj delimiter or async/static/get/set/public/private/protected)
    const modOrDelim = before2 ? before2.value : '';
    const isMethodContext =
      !before2 ||
      modOrDelim === '{' ||
      modOrDelim === '}' ||
      modOrDelim === ';' ||
      modOrDelim === ',' ||
      modOrDelim === 'async' ||
      modOrDelim === 'static' ||
      modOrDelim === 'get' ||
      modOrDelim === 'set' ||
      modOrDelim === 'public' ||
      modOrDelim === 'private' ||
      modOrDelim === 'protected' ||
      modOrDelim === 'override';
    if (isMethodContext) {
      return { name: before.value, line: before.line };
    }
  }
  return null;
}

export function analyzeFileComplexity(fileObj, maskedCode) {
  const codeLines = fileObj.commentStripped
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0).length;
  const totalLines = fileObj.rawText
    ? fileObj.rawText.replace(/\r?\n$/, '').split(/\r?\n/).length
    : 0;

  const functions = [];
  let topLevelComplexity = 1;

  if (fileObj.isPy) {
    const lines = maskedCode.split(/\r?\n/);
    const fnStack = [];
    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineStr = lines[idx];
      if (!lineStr.trim()) continue;
      const indent = lineStr.search(/\S/);
      while (fnStack.length > 0 && indent <= fnStack[fnStack.length - 1].indent) {
        functions.push(fnStack.pop());
      }
      const defMatch = /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(lineStr);
      if (defMatch) {
        fnStack.push({ name: defMatch[1], line: idx + 1, indent, complexity: 1 });
        continue;
      }
      const branchMatches = lineStr.match(/\b(?:if|elif|for|while|except|and|or)\b/g);
      const inc = branchMatches ? branchMatches.length : 0;
      if (inc > 0) {
        if (fnStack.length > 0) {
          fnStack[fnStack.length - 1].complexity += inc;
        } else {
          topLevelComplexity += inc;
        }
      }
    }
    while (fnStack.length > 0) {
      functions.push(fnStack.pop());
    }
  } else {
    const tokens = tokenizeJsTs(maskedCode);
    const braceStack = [];
    const activeFns = [];

    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (tok.value === '{') {
        const fnMeta = detectJsTsFunctionAtBrace(tokens, i);
        if (fnMeta) {
          const fnRecord = { name: fnMeta.name, line: fnMeta.line, complexity: 1 };
          functions.push(fnRecord);
          activeFns.push(fnRecord);
          braceStack.push({ fnRecord });
        } else {
          braceStack.push({ fnRecord: null });
        }
        continue;
      }
      if (tok.value === '}') {
        const popped = braceStack.pop();
        if (popped && popped.fnRecord) {
          activeFns.pop();
        }
        continue;
      }

      let isBranch = false;
      if (
        tok.type === 'word' &&
        (tok.value === 'if' || tok.value === 'for' || tok.value === 'while' || tok.value === 'case' || tok.value === 'catch')
      ) {
        isBranch = true;
      } else if (tok.type === 'punct' && (tok.value === '&&' || tok.value === '||' || tok.value === '?')) {
        isBranch = true;
      }

      if (isBranch) {
        if (activeFns.length > 0) {
          activeFns[activeFns.length - 1].complexity += 1;
        } else {
          topLevelComplexity += 1;
        }
      }
    }
  }

  let maxComplexity = topLevelComplexity;
  let mostComplexFunction = functions.length > 0 ? null : '<module>';
  for (const fn of functions) {
    if (fn.complexity >= maxComplexity) {
      maxComplexity = fn.complexity;
      mostComplexFunction = fn.name;
    }
  }
  if (!mostComplexFunction && functions.length > 0) {
    mostComplexFunction = functions[0].name;
  }

  return {
    totalLines,
    codeLoc: codeLines,
    maxComplexity,
    topLevelComplexity,
    mostComplexFunction,
    functions: functions.map((f) => ({ name: f.name, line: f.line, complexity: f.complexity })),
  };
}

export function analyzeArchitectureBudgets(targetDir, options = {}) {
  const maxComplexity =
    Number.isInteger(options.maxComplexity) && options.maxComplexity > 0
      ? options.maxComplexity
      : DEFAULT_MAX_COMPLEXITY;
  const maxFanOut =
    Number.isInteger(options.maxFanOut) && options.maxFanOut > 0 ? options.maxFanOut : DEFAULT_MAX_FAN_OUT;
  const maxLoc =
    Number.isInteger(options.maxLoc) && options.maxLoc > 0 ? options.maxLoc : DEFAULT_MAX_LOC;

  const sourceFiles = options.sourceFiles || collectSourceFiles(targetDir);
  const relSet = new Set(sourceFiles.map((f) => f.rel));
  const adjMap = new Map(sourceFiles.map((f) => [f.rel, new Set()]));
  const fileMetrics = [];

  for (const fileObj of sourceFiles) {
    const rawImports = extractImportsFromSource(fileObj);
    const fanOutSet = new Set();
    const internalDeps = new Set();

    for (const spec of rawImports) {
      const resolvedInternal = resolveInternalModule(fileObj.rel, spec, relSet, fileObj.isPy);
      if (resolvedInternal) {
        internalDeps.add(resolvedInternal);
        adjMap.get(fileObj.rel).add(resolvedInternal);
        fanOutSet.add(`internal:${resolvedInternal}`);
      } else if (!spec.startsWith('node:')) {
        fanOutSet.add(`ext:${normalizePackageKey(spec)}`);
      }
    }

    const maskedCode =
      fileObj.maskedCode || maskLiteralsPreservingLines(fileObj.commentStripped, fileObj.name);
    fileObj.maskedCode = maskedCode;
    const comp = analyzeFileComplexity(fileObj, maskedCode);

    fileMetrics.push({
      path: fileObj.rel,
      totalLines: comp.totalLines,
      codeLoc: comp.codeLoc,
      fanOut: fanOutSet.size,
      totalImports: rawImports.length,
      internalDeps: [...internalDeps].sort(),
      maxComplexity: comp.maxComplexity,
      mostComplexFunction: comp.mostComplexFunction,
      functions: comp.functions,
    });
  }

  const cycles = findCircularDependencies(adjMap);
  const cycleFileSet = new Set(cycles.flat());
  const findings = [];
  const fanOutBreaches = [];
  const complexityBreaches = [];
  const locBreaches = [];

  for (const cycle of cycles) {
    findings.push({
      id: 'ARCH-CIRCULAR-DEPENDENCY',
      severity: 'P0',
      file: cycle[0],
      line: 1,
      cycle,
      title: `检测到循环依赖 (${cycle.join(' -> ')})`,
      detail: `模块之间存在循环引用：${cycle.join(' -> ')}，请提取公共接口/类型下沉或使用事件解耦。`,
    });
  }

  let maxFanOutObserved = 0;
  let maxComplexityObserved = 0;

  for (const fm of fileMetrics) {
    fm.inCycle = cycleFileSet.has(fm.path);
    if (fm.fanOut > maxFanOutObserved) maxFanOutObserved = fm.fanOut;
    if (fm.maxComplexity > maxComplexityObserved) maxComplexityObserved = fm.maxComplexity;

    if (fm.fanOut > maxFanOut) {
      fanOutBreaches.push({ path: fm.path, fanOut: fm.fanOut, limit: maxFanOut });
      findings.push({
        id: 'ARCH-FANOUT-BUDGET',
        severity: 'P0',
        file: fm.path,
        line: 1,
        fanOut: fm.fanOut,
        limit: maxFanOut,
        title: `模块扇出超预算 (${fm.fanOut} > ${maxFanOut})`,
        detail: `${fm.path} 依赖了 ${fm.fanOut} 个独立模块（上限 ${maxFanOut}），耦合度过高，建议按职责拆分或引入门面封装。`,
      });
    }

    if (fm.codeLoc > maxLoc) {
      locBreaches.push({ path: fm.path, codeLoc: fm.codeLoc, totalLines: fm.totalLines, limit: maxLoc });
      findings.push({
        id: 'ARCH-LOC-BUDGET',
        severity: 'P0',
        file: fm.path,
        line: 1,
        codeLoc: fm.codeLoc,
        limit: maxLoc,
        title: `单文件代码行数超预算 (${fm.codeLoc} > ${maxLoc})`,
        detail: `${fm.path} 有效代码行数为 ${fm.codeLoc} 行（上限 ${maxLoc} 行），建议按 Strangler-Fig 车道渐进拆分。`,
      });
    }

    const overFns = fm.functions.filter((fn) => fn.complexity > maxComplexity);
    if (overFns.length > 0) {
      for (const fn of overFns) {
        complexityBreaches.push({
          path: fm.path,
          functionName: fn.name,
          line: fn.line,
          complexity: fn.complexity,
          limit: maxComplexity,
        });
        findings.push({
          id: 'ARCH-COMPLEXITY-BUDGET',
          severity: 'P0',
          file: fm.path,
          line: fn.line,
          functionName: fn.name,
          complexity: fn.complexity,
          limit: maxComplexity,
          title: `函数圈复杂度超预算 (${fn.name}: ${fn.complexity} > ${maxComplexity})`,
          detail: `${fm.path}:${fn.line} 函数 ${fn.name} 圈复杂度为 ${fn.complexity}（上限 ${maxComplexity}），建议拆分子函数或用卫语句扁平化。`,
        });
      }
    } else if (fm.maxComplexity > maxComplexity) {
      complexityBreaches.push({
        path: fm.path,
        functionName: fm.mostComplexFunction,
        line: 1,
        complexity: fm.maxComplexity,
        limit: maxComplexity,
      });
      findings.push({
        id: 'ARCH-COMPLEXITY-BUDGET',
        severity: 'P0',
        file: fm.path,
        line: 1,
        functionName: fm.mostComplexFunction,
        complexity: fm.maxComplexity,
        limit: maxComplexity,
        title: `模块圈复杂度超预算 (${fm.mostComplexFunction}: ${fm.maxComplexity} > ${maxComplexity})`,
        detail: `${fm.path} 模块级条件分支圈复杂度为 ${fm.maxComplexity}（上限 ${maxComplexity}），建议封装拆分。`,
      });
    }
  }

  return {
    ok: findings.length === 0,
    thresholds: { maxComplexity, maxFanOut, maxLoc },
    scannedFiles: sourceFiles.length,
    cycles,
    fanOutBreaches,
    complexityBreaches,
    locBreaches,
    files: fileMetrics,
    summary: {
      cycleCount: cycles.length,
      fanOutBreachCount: fanOutBreaches.length,
      complexityBreachCount: complexityBreaches.length,
      locBreachCount: locBreaches.length,
      maxFanOutObserved,
      maxComplexityObserved,
    },
    findings,
  };
}

function readBundleBaselineBytes(baselinePath, targetDir) {
  if (!baselinePath) return null;
  const resolved = path.isAbsolute(baselinePath) ? baselinePath : path.resolve(targetDir, baselinePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`基线文件不存在: ${resolved}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (err) {
    throw new Error(`基线文件 JSON 解析失败 (${resolved}): ${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`基线文件格式无效: ${resolved}`);
  }
  if (parsed.bundle && Number.isFinite(parsed.bundle.totalBytes)) {
    return parsed.bundle.totalBytes;
  }
  if (parsed.bundle && Number.isFinite(parsed.bundle.totalKb)) {
    return Math.round(parsed.bundle.totalKb * 1024);
  }
  if (Number.isFinite(parsed.totalBytes)) return parsed.totalBytes;
  if (Number.isFinite(parsed.totalKb)) return Math.round(parsed.totalKb * 1024);
  if (Number.isFinite(parsed.bundleKb)) return Math.round(parsed.bundleKb * 1024);
  throw new Error(`基线文件缺少 totalBytes / totalKb / bundleKb 字段: ${resolved}`);
}

export function checkBundleBudgets(targetDir, options = {}) {
  const resolvedRoot = path.resolve(targetDir || process.cwd());
  const maxBundleKb =
    Number.isInteger(options.maxBundleKb) && options.maxBundleKb > 0
      ? options.maxBundleKb
      : DEFAULT_MAX_BUNDLE_KB;
  const baselineBytes = readBundleBaselineBytes(options.baseline || '', resolvedRoot);

  const candidateDirs = ['dist', 'build', '.next/static', 'out'];
  const detectedDirs = [];
  const chunks = [];
  let totalBytes = 0;

  for (const relDir of candidateDirs) {
    const absDir = path.join(resolvedRoot, ...relDir.split('/'));
    if (!fs.existsSync(absDir)) continue;
    let st;
    try {
      st = fs.lstatSync(absDir);
    } catch {
      continue;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) continue;
    detectedDirs.push(relDir);

    const walkBundle = (curAbs) => {
      let entries = [];
      try {
        entries = fs.readdirSync(curAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(curAbs, entry.name);
        let lst;
        try {
          lst = fs.lstatSync(full);
        } catch {
          continue;
        }
        if (lst.isSymbolicLink()) continue;
        if (lst.isDirectory()) {
          walkBundle(full);
        } else if (lst.isFile()) {
          if (/\.map$/i.test(entry.name)) continue;
          const rel = normalizePathSlashes(path.relative(resolvedRoot, full));
          totalBytes += lst.size;
          chunks.push({
            file: rel,
            bytes: lst.size,
            kb: Number((lst.size / 1024).toFixed(2)),
          });
        }
      }
    };
    walkBundle(absDir);
  }

  chunks.sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file));
  const totalKb = Number((totalBytes / 1024).toFixed(2));
  const largestChunk = chunks.length > 0 ? chunks[0] : null;
  const findings = [];

  if (detectedDirs.length === 0) {
    return {
      ok: true,
      found: false,
      skipped: true,
      detectedDirs: [],
      maxBundleKb,
      totalBytes: 0,
      totalKb: 0,
      largestChunk: null,
      chunks: [],
      baselineBytes,
      deltaRatio: null,
      deltaPercent: null,
      note: '未检测到构建产物目录 (dist/build/.next/static/out)，跳过体积检查',
      findings,
    };
  }

  if (totalKb > maxBundleKb) {
    findings.push({
      id: 'BUNDLE-BUDGET-EXCEEDED',
      severity: 'P0',
      file: largestChunk ? largestChunk.file : detectedDirs[0],
      line: 1,
      totalKb,
      maxBundleKb,
      title: `构建产物总体积超预算 (${totalKb} KB > ${maxBundleKb} KB)`,
      detail: `构建产物（${detectedDirs.join(', ')}）未压缩总体积为 ${totalKb} KB，超过上限 ${maxBundleKb} KB；最大分块为 ${largestChunk ? `${largestChunk.file} (${largestChunk.kb} KB)` : '无'}。`,
    });
  }

  let deltaRatio = null;
  let deltaPercent = null;
  if (baselineBytes !== null) {
    if (baselineBytes > 0) {
      deltaRatio = (totalBytes - baselineBytes) / baselineBytes;
      deltaPercent = Number((deltaRatio * 100).toFixed(2));
      if (deltaRatio > BUNDLE_REGRESSION_RATIO) {
        findings.push({
          id: 'BUNDLE-BASELINE-REGRESSION',
          severity: 'P0',
          file: largestChunk ? largestChunk.file : detectedDirs[0],
          line: 1,
          totalBytes,
          baselineBytes,
          deltaPercent,
          title: `构建产物体积较基线膨胀 +${deltaPercent}%（超过 +15% 阈值）`,
          detail: `当前产物 ${totalKb} KB 相比基线 ${(baselineBytes / 1024).toFixed(2)} KB 增长 ${deltaPercent}%，请排查新增重型依赖或未开启代码分割。`,
        });
      }
    } else if (totalBytes > 0) {
      deltaRatio = 1;
      deltaPercent = 100;
    } else {
      deltaRatio = 0;
      deltaPercent = 0;
    }
  }

  return {
    ok: findings.length === 0,
    found: true,
    skipped: false,
    detectedDirs,
    maxBundleKb,
    totalBytes,
    totalKb,
    largestChunk,
    chunks: chunks.slice(0, 20),
    baselineBytes,
    deltaRatio,
    deltaPercent,
    findings,
  };
}

const DB_HTTP_CALL_RE =
  /\b(?:fetch|axios(?:\.[A-Za-z0-9_]+)?|prisma\.[A-Za-z0-9_$.]+|db\.[A-Za-z0-9_$.]+|sequelize\.[A-Za-z0-9_$.]+|knex(?:\.[A-Za-z0-9_$.]+)?|mongoose\.[A-Za-z0-9_$.]+)\s*\(|(?:\.|^|\s)(?:query|execute)\s*\(/;
const AWAIT_DB_HTTP_RE =
  /\bawait\b[^;{}]*?(?:\b(?:fetch|axios(?:\.[A-Za-z0-9_]+)?|prisma\.[A-Za-z0-9_$.]+|db\.[A-Za-z0-9_$.]+|sequelize\.[A-Za-z0-9_$.]+|knex(?:\.[A-Za-z0-9_$.]+)?|mongoose\.[A-Za-z0-9_$.]+)\s*\(|(?:\.|\s)(?:query|execute)\s*\()/;
const PY_DB_HTTP_CALL_RE =
  /\b(?:requests|httpx|aiohttp)\.[A-Za-z0-9_.]+\s*\(|\b(?:cursor|session|conn|db|prisma)\.[A-Za-z0-9_$.]+\s*\(|\.(?:query|execute)\s*\(/;
const BATCH_EXEMPTION_RE = /\bPromise\.(?:all|allSettled)\s*\(|\bwhereIn\s*\(|\bin\s*:/;

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

function extractBalancedBlock(text, openIndex, openChar, closeChar) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return { endIndex: i, body: text.slice(openIndex, i + 1) };
      }
    }
  }
  return null;
}

function isWrappedByPromiseAll(text, dotMapIndex) {
  const lookbackStart = Math.max(0, dotMapIndex - 240);
  const prefix = text.slice(lookbackStart, dotMapIndex);
  const promiseAllMatch = /\bPromise\.(?:all|allSettled)\s*\(([^;]*)$/.exec(prefix);
  if (!promiseAllMatch) return false;
  const between = promiseAllMatch[1];
  let balance = 1;
  for (let i = 0; i < between.length; i += 1) {
    if (between[i] === '(') balance += 1;
    else if (between[i] === ')') balance -= 1;
  }
  return balance >= 1;
}

export function probeNPlusOne(targetDir, options = {}) {
  const sourceFiles = options.sourceFiles || collectSourceFiles(targetDir);
  const findings = [];
  const seenKeys = new Set();

  const recordFinding = (fileRel, line, loopKind, snippet) => {
    const key = `${fileRel}:${line}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    findings.push({
      id: 'PERF-N-PLUS-ONE',
      severity: 'P0',
      file: fileRel,
      line,
      loopKind,
      title: `检测到疑似 N+1 循环查询 (${loopKind} 内含 await DB/HTTP 调用)`,
      detail: `${fileRel}:${line} 在 ${loopKind} 循环内逐条 await DB/ORM/HTTP 调用且未使用 Promise.all 并发批处理或 in:/whereIn 批量查询：${snippet}`,
    });
  };

  for (const fileObj of sourceFiles) {
    const maskedCode =
      fileObj.maskedCode || maskLiteralsPreservingLines(fileObj.commentStripped, fileObj.name);
    fileObj.maskedCode = maskedCode;

    if (fileObj.isPy) {
      const lines = maskedCode.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const loopMatch = /^(\s*)(?:async\s+)?(for|while)\b.*:\s*$/.exec(lines[i]);
        if (!loopMatch) continue;
        const loopIndent = loopMatch[1].length;
        const loopKind = loopMatch[2];
        const bodyLines = [];
        for (let j = i + 1; j < lines.length; j += 1) {
          const cur = lines[j];
          if (!cur.trim()) {
            bodyLines.push({ text: cur, lineNo: j + 1 });
            continue;
          }
          const curIndent = cur.search(/\S/);
          if (curIndent <= loopIndent) break;
          bodyLines.push({ text: cur, lineNo: j + 1 });
        }
        const bodyText = bodyLines.map((b) => b.text).join('\n');
        if (/\basyncio\.gather\s*\(|\bin_\s*\(/.test(bodyText)) continue;
        for (const bl of bodyLines) {
          if (PY_DB_HTTP_CALL_RE.test(bl.text)) {
            recordFinding(fileObj.rel, bl.lineNo, loopKind, bl.text.trim().slice(0, 120));
          }
        }
      }
      continue;
    }

    // JS/TS: 1. for (...) { ... } / while (...) { ... }
    const loopHeaderRe = /\b(for(?:\s+await)?|while)\s*\(/g;
    let m;
    while ((m = loopHeaderRe.exec(maskedCode)) !== null) {
      const loopKind = m[1].replace(/\s+/g, ' ');
      const parenStart = m.index + m[0].length - 1;
      const parenBlock = extractBalancedBlock(maskedCode, parenStart, '(', ')');
      if (!parenBlock) continue;

      let cursor = parenBlock.endIndex + 1;
      while (cursor < maskedCode.length && /\s/.test(maskedCode[cursor])) cursor += 1;
      if (maskedCode[cursor] !== '{') continue;

      const bodyBlock = extractBalancedBlock(maskedCode, cursor, '{', '}');
      if (!bodyBlock) continue;
      if (BATCH_EXEMPTION_RE.test(bodyBlock.body)) continue;

      const bodyLines = bodyBlock.body.split(/\r?\n/);
      const bodyStartLine = lineNumberAt(maskedCode, cursor);
      for (let li = 0; li < bodyLines.length; li += 1) {
        const lineText = bodyLines[li];
        if (/\bawait\b/.test(lineText) && DB_HTTP_CALL_RE.test(lineText)) {
          recordFinding(fileObj.rel, bodyStartLine + li, loopKind, lineText.trim().slice(0, 120));
        }
      }
      // Handle multi-line `await prisma.user.findUnique({\n  where: { id }\n})` inside the loop body
      const multiMatch = AWAIT_DB_HTTP_RE.exec(bodyBlock.body);
      if (multiMatch) {
        const hitLine = lineNumberAt(maskedCode, cursor + multiMatch.index);
        recordFinding(
          fileObj.rel,
          hitLine,
          loopKind,
          multiMatch[0].replace(/\s+/g, ' ').trim().slice(0, 120)
        );
      }
    }

    // JS/TS: 2. .map(...) and .forEach(...)
    const iterRe = /\.(map|forEach)\s*\(/g;
    while ((m = iterRe.exec(maskedCode)) !== null) {
      const methodName = `.${m[1]}`;
      const parenStart = m.index + m[0].length - 1;
      const callBlock = extractBalancedBlock(maskedCode, parenStart, '(', ')');
      if (!callBlock) continue;

      if (m[1] === 'map' && isWrappedByPromiseAll(maskedCode, m.index)) {
        continue;
      }
      if (BATCH_EXEMPTION_RE.test(callBlock.body)) {
        continue;
      }
      const iterMatch = AWAIT_DB_HTTP_RE.exec(callBlock.body);
      if (iterMatch) {
        const hitLine = lineNumberAt(maskedCode, parenStart + iterMatch.index);
        recordFinding(
          fileObj.rel,
          hitLine,
          methodName,
          callBlock.body.replace(/\s+/g, ' ').trim().slice(0, 120)
        );
      }
    }
  }

  return {
    ok: findings.length === 0,
    scannedFiles: sourceFiles.length,
    findings,
  };
}

function findBraceDepthMap(maskedCode) {
  const lines = maskedCode.split(/\r?\n/);
  const lineDepths = new Array(lines.length).fill(0);
  let depth = 0;
  for (let i = 0; i < lines.length; i += 1) {
    lineDepths[i] = depth;
    for (const ch of lines[i]) {
      if (ch === '{') depth += 1;
      else if (ch === '}') depth = Math.max(0, depth - 1);
    }
  }
  return { lines, lineDepths };
}

function runRuntimeMemoryProbe(probeScript, targetDir) {
  if (!probeScript) {
    const mem = process.memoryUsage();
    return {
      executed: true,
      mode: 'default-baseline',
      leaked: false,
      heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(2)),
      rssMb: Number((mem.rss / (1024 * 1024)).toFixed(2)),
      findings: [],
    };
  }

  const resolvedScript = path.isAbsolute(probeScript)
    ? probeScript
    : path.resolve(targetDir, probeScript);
  if (!fs.existsSync(resolvedScript)) {
    throw new Error(`--probe-script 文件不存在: ${resolvedScript}`);
  }

  const harnessCode = [
    "import { pathToFileURL } from 'node:url';",
    'const targetUrl = pathToFileURL(process.argv[1]).href;',
    'const getActiveCount = () => {',
    "  if (typeof process.getActiveResourcesInfo === 'function') {",
    '    return process.getActiveResourcesInfo().length;',
    '  }',
    '  return 0;',
    '};',
    'if (typeof global.gc === "function") global.gc();',
    'const beforeHeap = process.memoryUsage().heapUsed;',
    'const beforeHandles = getActiveCount();',
    'const mod = await import(targetUrl);',
    'const fn = typeof mod.run === "function" ? mod.run : typeof mod.probe === "function" ? mod.probe : typeof mod.default === "function" ? mod.default : null;',
    'if (fn) {',
    '  for (let i = 0; i < 5; i += 1) { await fn(i); }',
    '}',
    'if (typeof global.gc === "function") global.gc();',
    'const afterHeap = process.memoryUsage().heapUsed;',
    'const afterHandles = getActiveCount();',
    'const heapDeltaMb = Number(((afterHeap - beforeHeap) / (1024 * 1024)).toFixed(2));',
    'const activeResourceDelta = afterHandles - beforeHandles;',
    'console.log(JSON.stringify({ beforeHeap, afterHeap, heapDeltaMb, beforeHandles, afterHandles, activeResourceDelta }));',
    'process.exit(0);',
  ].join('\n');

  let out = '';
  try {
    out = execFileSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', harnessCode, resolvedScript], {
      cwd: targetDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    });
  } catch (err) {
    return {
      executed: true,
      mode: 'probe-script',
      script: normalizePathSlashes(path.relative(targetDir, resolvedScript)),
      leaked: true,
      error: err.stderr ? String(err.stderr).trim() : err.message,
      findings: [
        {
          id: 'MEM-RUNTIME-PROBE-ERROR',
          severity: 'P0',
          file: normalizePathSlashes(path.relative(targetDir, resolvedScript)),
          line: 1,
          title: '运行时内存探针执行失败',
          detail: err.stderr ? String(err.stderr).trim() : err.message,
        },
      ],
    };
  }

  const lastLine = out.trim().split(/\r?\n/).pop() || '{}';
  const metrics = JSON.parse(lastLine);
  const findings = [];
  if (metrics.activeResourceDelta > 0) {
    findings.push({
      id: 'MEM-RUNTIME-HANDLE-LEAK',
      severity: 'P0',
      file: normalizePathSlashes(path.relative(targetDir, resolvedScript)),
      line: 1,
      activeResourceDelta: metrics.activeResourceDelta,
      title: `运行时检测到未释放活跃句柄/定时器 (+${metrics.activeResourceDelta})`,
      detail: `执行探针脚本后仍有 ${metrics.activeResourceDelta} 个新增活跃定时器或事件句柄未清理。`,
    });
  }
  if (metrics.heapDeltaMb > 10) {
    findings.push({
      id: 'MEM-RUNTIME-HEAP-GROWTH',
      severity: 'P0',
      file: normalizePathSlashes(path.relative(targetDir, resolvedScript)),
      line: 1,
      heapDeltaMb: metrics.heapDeltaMb,
      title: `运行时检测到堆内存异常增长 (+${metrics.heapDeltaMb} MB)`,
      detail: `GC 后堆内存仍净增长 ${metrics.heapDeltaMb} MB（阈值 10 MB），疑似存在未释放缓存或闭包引用。`,
    });
  }

  return {
    executed: true,
    mode: 'probe-script',
    script: normalizePathSlashes(path.relative(targetDir, resolvedScript)),
    leaked: findings.length > 0,
    ...metrics,
    findings,
  };
}

export function probeMemoryLeaks(targetDir, options = {}) {
  const resolvedRoot = path.resolve(targetDir || process.cwd());
  const sourceFiles = options.sourceFiles || collectSourceFiles(resolvedRoot);
  const findings = [];

  for (const fileObj of sourceFiles) {
    if (!fileObj.isJsTs) continue;
    const maskedCode =
      fileObj.maskedCode || maskLiteralsPreservingLines(fileObj.commentStripped, fileObj.name);
    fileObj.maskedCode = maskedCode;
    const { lines, lineDepths } = findBraceDepthMap(maskedCode);

    // 1. setInterval without clearInterval
    const setIntervalLines = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (/\bsetInterval\s*\(/.test(lines[i])) {
        setIntervalLines.push(i + 1);
      }
    }
    if (setIntervalLines.length > 0 && !/\bclearInterval\b/.test(maskedCode)) {
      findings.push({
        id: 'MEM-TIMER-LEAK',
        severity: 'P0',
        file: fileObj.rel,
        line: setIntervalLines[0],
        title: '检测到 setInterval 未配对 clearInterval 清理',
        detail: `${fileObj.rel}:${setIntervalLines[0]} 创建了 setInterval 定时器，但同模块内未发现 clearInterval 释放逻辑，易导致定时器和闭包内存泄漏。`,
      });
    }

    // 2. Unbounded module-level Array / Map / Set growth inside functions
    const topCollections = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (lineDepths[i] !== 0) continue;
      const declMatch =
        /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(\[\s*\]|new\s+(?:Array|Map|Set)\s*\()/.exec(
          lines[i]
        );
      if (declMatch) {
        topCollections.push({ name: declMatch[1], line: i + 1 });
      }
    }
    for (const col of topCollections) {
      const escName = col.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const mutateRe = new RegExp(`\\b${escName}\\.(?:push|unshift|set|add)\\s*\\(`);
      let mutatedLine = 0;
      for (let i = 0; i < lines.length; i += 1) {
        if (lineDepths[i] >= 1 && mutateRe.test(lines[i])) {
          mutatedLine = i + 1;
          break;
        }
      }
      if (mutatedLine === 0) continue;

      const evictionMethodOrCheckRe = new RegExp(
        `\\b${escName}\\.(?:clear|delete|shift|pop|splice|slice)\\s*\\(|\\b${escName}\\.(?:length|size)\\s*(?:>=|>|===|==|<|<=)`
      );
      const resetAssignRe = new RegExp(
        `(?<!\\b(?:const|let|var)\\s+)\\b${escName}\\s*=\\s*(?:\\[\\s*\\]|new\\s+(?:Array|Map|Set)\\s*\\()`
      );
      const hasEviction = lines.some(
        (ln, idx) =>
          evictionMethodOrCheckRe.test(ln) ||
          (idx !== col.line - 1 && resetAssignRe.test(ln))
      );
      if (!hasEviction) {
        findings.push({
          id: 'MEM-UNBOUNDED-CACHE',
          severity: 'P0',
          file: fileObj.rel,
          line: mutatedLine,
          variable: col.name,
          title: `检测到模块级集合 ${col.name} 无界增长（缺少淘汰或清理机制）`,
          detail: `${fileObj.rel}:${mutatedLine} 在函数作用域内向模块级集合 ${col.name} 持续写入，但未检测到容量上限校验、LRU 淘汰或 .clear()/.delete()/.shift() 清理。`,
        });
      }
    }

    // 3. addEventListener / .on( in request/render/function scopes without cleanup
    const hasRemoveEventListener =
      /\bremoveEventListener\b/.test(maskedCode) || /\bonce\s*:\s*true\b/.test(maskedCode) || /\bAbortController\b/.test(maskedCode);
    const hasEmitterOff =
      /\.(?:off|removeListener|removeAllListeners)\s*\(/.test(maskedCode) || /\bonce\s*\(/.test(maskedCode);

    const requestOrRenderLineSet = new Set();
    let inScopedBlockDepth = null;
    for (let i = 0; i < lines.length; i += 1) {
      const lineStr = lines[i];
      if (
        /\buseEffect\s*\(|\bonMounted\s*\(|\bcreateServer\s*\(|\.\s*(?:get|post|put|patch|delete|use)\s*\(/.test(lineStr) ||
        /\(\s*(?:req|request|ctx)\b/.test(lineStr)
      ) {
        if (inScopedBlockDepth === null) {
          inScopedBlockDepth = lineDepths[i];
        }
      }
      if (inScopedBlockDepth !== null) {
        requestOrRenderLineSet.add(i);
        const opens = (lineStr.match(/\{/g) || []).length;
        const closes = (lineStr.match(/\}/g) || []).length;
        const nextDepth = lineDepths[i] + opens - closes;
        if (closes > 0 && nextDepth <= inScopedBlockDepth) {
          inScopedBlockDepth = null;
        }
      }
    }

    let flaggedListenerInFile = false;
    for (let i = 0; i < lines.length && !flaggedListenerInFile; i += 1) {
      if (lineDepths[i] === 0 && !requestOrRenderLineSet.has(i)) continue;
      const lineStr = lines[i];
      if (/\baddEventListener\s*\(/.test(lineStr) && !hasRemoveEventListener) {
        findings.push({
          id: 'MEM-LISTENER-LEAK',
          severity: 'P0',
          file: fileObj.rel,
          line: i + 1,
          title: '检测到作用域内 addEventListener 未配对 removeEventListener 清理',
          detail: `${fileObj.rel}:${i + 1} 在函数/组件/请求作用域内注册了 addEventListener，但缺少 removeEventListener、{ once: true } 或 AbortController 清理。`,
        });
        flaggedListenerInFile = true;
        break;
      }

      const onMatch = /\b([A-Za-z_$][A-Za-z0-9_$.]*)\.on\s*\(/.exec(lineStr);
      if (onMatch && !hasEmitterOff) {
        const receiverRoot = onMatch[1].split('.')[0];
        const isScopedOrProcess =
          requestOrRenderLineSet.has(i) || receiverRoot === 'process';
        if (isScopedOrProcess && !REQUEST_OR_PER_CALL_RECEIVERS.has(receiverRoot)) {
          findings.push({
            id: 'MEM-LISTENER-LEAK',
            severity: 'P0',
            file: fileObj.rel,
            line: i + 1,
            title: `检测到作用域内 ${onMatch[1]}.on() 未配对移除监听器`,
            detail: `${fileObj.rel}:${i + 1} 在请求/渲染或函数作用域内对 ${onMatch[1]} 注册了 .on() 监听，但缺少 .off() / .removeListener() / .removeAllListeners() 清理。`,
          });
          flaggedListenerInFile = true;
          break;
        }
      }
    }
  }

  const runtimeProbe = runRuntimeMemoryProbe(options.probeScript || '', resolvedRoot);
  for (const rf of runtimeProbe.findings) {
    findings.push(rf);
  }

  return {
    ok: findings.length === 0,
    scannedFiles: sourceFiles.length,
    runtimeProbe,
    findings,
  };
}

export function runPerfAndArchCheck(opts) {
  const resolvedRoot = path.resolve(opts.target || process.cwd());
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    throw new Error(`目标目录不存在或不是有效目录: ${resolvedRoot}`);
  }

  const sourceFiles =
    opts.checkBudgets || opts.probeNPlusOne || opts.probeMemory
      ? collectSourceFiles(resolvedRoot)
      : [];

  const result = {
    ok: true,
    targetDir: resolvedRoot,
    checks: {
      budgets: Boolean(opts.checkBudgets),
      bundle: Boolean(opts.checkBundle),
      nPlusOne: Boolean(opts.probeNPlusOne),
      memory: Boolean(opts.probeMemory),
    },
    budgets: null,
    bundle: null,
    nPlusOne: null,
    memory: null,
    findings: [],
  };

  if (opts.checkBudgets) {
    result.budgets = analyzeArchitectureBudgets(resolvedRoot, {
      maxComplexity: opts.maxComplexity,
      maxFanOut: opts.maxFanOut,
      maxLoc: opts.maxLoc,
      sourceFiles,
    });
    result.findings.push(...result.budgets.findings);
  }

  if (opts.checkBundle) {
    const bundleRes = checkBundleBudgets(resolvedRoot, {
      maxBundleKb: opts.maxBundleKb,
      baseline: opts.baseline,
    });
    if (!opts.autoBundleOptional || bundleRes.found || opts.baseline) {
      result.bundle = bundleRes;
      result.findings.push(...bundleRes.findings);
    } else {
      result.bundle = bundleRes;
    }
  }

  if (opts.probeNPlusOne) {
    result.nPlusOne = probeNPlusOne(resolvedRoot, { sourceFiles });
    result.findings.push(...result.nPlusOne.findings);
  }

  if (opts.probeMemory) {
    result.memory = probeMemoryLeaks(resolvedRoot, {
      sourceFiles,
      probeScript: opts.probeScript,
    });
    result.findings.push(...result.memory.findings);
  }

  result.ok = result.findings.length === 0;
  return result;
}

function formatHuman(res) {
  console.log('=== Dev Coach PP-09 架构耦合度与性能探针体检 ===');
  console.log(`- 目标目录：${res.targetDir}`);
  if (res.budgets) {
    const s = res.budgets.summary;
    console.log(
      `- 架构预算（${res.budgets.scannedFiles} 文件）：循环依赖 ${s.cycleCount} 个 | 扇出超标 ${s.fanOutBreachCount} 处（峰值 ${s.maxFanOutObserved}/${res.budgets.thresholds.maxFanOut}）| 圈复杂度超标 ${s.complexityBreachCount} 处（峰值 ${s.maxComplexityObserved}/${res.budgets.thresholds.maxComplexity}）| 行数超标 ${s.locBreachCount} 处`
    );
  }
  if (res.bundle) {
    if (!res.bundle.found) {
      console.log(`- 构建产物：${res.bundle.note}`);
    } else {
      const deltaStr = res.bundle.deltaPercent !== null ? ` | 基线变化 ${res.bundle.deltaPercent >= 0 ? '+' : ''}${res.bundle.deltaPercent}%` : '';
      console.log(
        `- 构建产物（${res.bundle.detectedDirs.join(', ')}）：总计 ${res.bundle.totalKb} KB / 上限 ${res.bundle.maxBundleKb} KB${deltaStr}`
      );
    }
  }
  if (res.nPlusOne) {
    console.log(`- N+1 查询探针：检出 ${res.nPlusOne.findings.length} 处循环内 await DB/HTTP 调用`);
  }
  if (res.memory) {
    console.log(
      `- 内存/定时器/监听泄漏探针：静态检出 ${res.memory.findings.length} 处 | 运行时模式 ${res.memory.runtimeProbe.mode}`
    );
  }

  if (res.findings.length === 0) {
    console.log('✅ 所有架构预算与性能探针检查全部通过');
    return;
  }

  console.log('');
  console.log(`❌ 发现 ${res.findings.length} 项违规/退化：`);
  for (const f of res.findings) {
    console.log(`  - [${f.severity}] ${f.id} (${f.file}:${f.line}): ${f.title}`);
    console.log(`    说明：${f.detail}`);
  }
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  const res = runPerfAndArchCheck(opts);
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    formatHuman(res);
  }
  process.exit(res.ok ? 0 : 1);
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
