#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RUNTIME_ARTIFACT_DIRS as RUNTIME_ARTIFACT_DIR_NAMES,
  CODE_FILE_EXT_RE,
  CODE_MANIFEST_NAME_RE,
  CLAU_WORD,
  COPILOT_WORD,
  COPILOT_RULE_NAME,
  ROOT_CONFLICT_RULE_MAP,
  SUBDIR_CONFLICT_RULE_MAP,
  DOC_SUBDIR_RE,
  TRUTH_REQUIREMENTS_RE as REQUIREMENTS_MANIFEST_RE,
  TRUTH_API_RE,
  KIT_META_PREFIXES,
  DEV_START_MARKER,
  QA_START_MARKER,
  PROJECT_RULES_START_MARKER,
} from './lib/constants.mjs';
import { normalizeRel, tryGit, readJsonSafe, realDirKey } from './lib/fs-git.mjs';
import { stripMarkdownFences } from './lib/spec.mjs';
import { analyzeArchitectureBudgets } from './perf-and-arch-check.mjs';

const __filename = fileURLToPath(import.meta.url);

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'specs',
  'qa',
  '.dev-coach',
  '.dev-coach-tmp',
  '.cursor',
  '.codex',
  '.agents',
  '.agent',
  '.antigravity',
  '.workbuddy',
  '.deepseek',
  '.hermes',
  `.${CLAU_WORD}`,
  'dist',
  'build',
  'target',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
]);

const TRUTH_SKIP_DIRS = new Set([
  ...SKIP_DIRS,
  'outputs',
  'logs',
  'tmp',
  'temp',
  'coverage',
  'site-packages',
  '__pypackages__',
]);

const LEGACY_DOC_MAX_SCAN = 500;
const LEGACY_DOC_DISCOVERY_CAP = 5000;
const LEGACY_DOC_MAX_DIRS = 2000;

const SKIP_ROOT_DOC_RE = new RegExp(
  `^(?:agents|${CLAU_WORD}|gemini|license|licence|changelog|code_of_conduct|security|pull_request_template|issue_template|funding|${COPILOT_WORD}-instructions)(?:[._-].+)?\\.mdx?$`,
  'i'
);

const NON_ASCII_DOC_SUBDIR_RE =
  /(?:文档|说明|架构|规划|设计|指南|规范|手册|规则|运维|数据库|接口|资料|方案|笔记|参考|表结构|教程|概述|总览|汇总)/;

const CHINESE_DIR_HINT_RE =
  /(?:目录|文件夹|路径|源码|代码|脚本|文档|说明|模块|配置|测试|数据|服务|接口|工具|仓库|报告|工作区|归档)/;

const SQL_SUBDIR_RE = /^(?:db|sql|schema|migrations|database)$/i;

const KNOWN_ROOT_FILES = new Set([
  'package.json',
  'readme.md',
  'tsconfig.json',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'cargo.toml',
  'makefile',
  'dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
]);

const KNOWN_DIR_PREFIXES = new Set([
  'src',
  'lib',
  'app',
  'docs',
  'doc',
  'wiki',
  'test',
  'tests',
  'scripts',
  'public',
  'assets',
  'components',
  'pages',
  'api',
  'server',
  'client',
  'packages',
  'modules',
  'db',
  'sql',
  'schema',
  'migrations',
  'prisma',
]);

const PATH_EXT_RE =
  /\.(?:[cm]?[jt]sx?|json|ya?ml|toml|md|mdx|py|go|rs|java|kt|rb|php|cs|c|cpp|h|hpp|html?|css|scss|less|sql|sh|ps1|bat|txt|env|vue|svelte|cfg|ini|xml)$/i;

const MIME_PREFIX_RE = /^(?:application|text|image|audio|video|multipart|font)\//i;

const NON_CODE_FILES = new Set([
  'AGENTS.md',
  '.gitignore',
  '.gitattributes',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  '.DS_Store',
  'Thumbs.db',
]);

function isPlausibleProjectPath(rawToken) {
  let tok = String(rawToken || '').trim();
  if (!tok || tok.length > 160) return null;
  if (/[\s"'`<>|*?()\[\]{}=$]/.test(tok)) return null;
  if (/^(?:\/|-|@|~|#|!)/.test(tok)) return null;
  if (/^(?:https?:|file:|mailto:|ws:|wss:|data:)/i.test(tok)) return null;
  if (MIME_PREFIX_RE.test(tok)) return null;

  tok = tok.replace(/^\.\//, '');
  if (!tok || tok.startsWith('..') || tok.split('/').some((seg) => seg === '..')) return null;

  const lower = tok.toLowerCase();
  if (KIT_META_PREFIXES.some((p) => lower === p.slice(0, -1) || lower.startsWith(p))) {
    return null;
  }
  if (/yyyy|mm-dd|feature-slug|<slug>/i.test(tok)) return null;
  if (/:/.test(tok)) return null;

  if (KNOWN_ROOT_FILES.has(lower)) {
    return tok;
  }
  if (!tok.includes('/')) {
    return null;
  }

  const firstSeg = tok.split('/')[0].toLowerCase();
  if (tok.endsWith('/')) {
    const cleanDir = tok.slice(0, -1);
    const segs = cleanDir.split('/');
    if (segs.some((s) => !s)) return null;
    if (KNOWN_DIR_PREFIXES.has(firstSeg)) return cleanDir;
    if (!/\p{Script=Han}/u.test(cleanDir)) return null;
    if (segs.length >= 2) return cleanDir;
    if (/[A-Za-z0-9_.-]/.test(cleanDir) || cleanDir.length >= 4 || CHINESE_DIR_HINT_RE.test(cleanDir)) {
      return cleanDir;
    }
    return null;
  }
  if (PATH_EXT_RE.test(tok)) {
    return tok;
  }
  return null;
}

function extractInlineBackticks(strippedText) {
  const tokens = [];
  const re = /`([^`\r\n]+)`/g;
  let m;
  while ((m = re.exec(strippedText)) !== null) {
    tokens.push(m[1].trim());
  }
  return tokens;
}

function extractCommandRefs(rawText) {
  const refs = [];
  const seen = new Set();
  const addRef = (kind, raw, scriptName = null, filePath = null) => {
    const key = `${kind}:${scriptName || filePath || raw}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ kind, raw, scriptName, filePath });
  };

  const npmRunRe = /\b(npm|pnpm|yarn)\s+run\s+([A-Za-z0-9:_-]+)/g;
  let m;
  while ((m = npmRunRe.exec(rawText)) !== null) {
    addRef('script', `${m[1]} run ${m[2]}`, m[2], null);
  }

  const npmDirectRe = /\bnpm\s+(test|start)\b/g;
  while ((m = npmDirectRe.exec(rawText)) !== null) {
    addRef('script', `npm ${m[1]}`, m[1], null);
  }

  const pnpmYarnDirectRe = /\b(pnpm|yarn)\s+([A-Za-z0-9:_-]+)/g;
  const nonScriptSub = new Set(['install', 'i', 'add', 'remove', 'rm', 'exec', 'dlx', 'create', 'init', 'run', 'why', 'list', 'ls']);
  while ((m = pnpmYarnDirectRe.exec(rawText)) !== null) {
    if (!nonScriptSub.has(m[2].toLowerCase())) {
      addRef('script', `${m[1]} ${m[2]}`, m[2], null);
    }
  }

  const nodeFileRe = /\bnode\s+(?:\.[\\/])?([^\s"'`<>|*?()\[\]{}=$]+\.(?:mjs|js|cjs))\b/g;
  while ((m = nodeFileRe.exec(rawText)) !== null) {
    const rel = normalizeRel(m[1]);
    if (!rel.startsWith('-') && !rel.startsWith('.dev-coach/') && !rel.includes('dev-coach-tmp')) {
      addRef('node-file', `node ${rel}`, null, rel);
    }
  }

  return refs;
}

function resolveEntryKind(fullPath, dirent) {
  if (dirent && dirent.isSymbolicLink()) return 'symlink';
  let lst;
  try {
    lst = fs.lstatSync(fullPath);
  } catch {
    return 'broken';
  }
  if (lst.isSymbolicLink()) return 'symlink';
  if (lst.isDirectory()) return 'dir';
  if (lst.isFile()) return 'file';
  return 'other';
}

function isDocSubdirName(name) {
  return DOC_SUBDIR_RE.test(name) || NON_ASCII_DOC_SUBDIR_RE.test(name);
}

function inspectDirClassification(dirAbs, projectRoot) {
  let fileCount = 0;
  let mdCount = 0;
  let hasCodeFiles = false;
  const subdirRules = [];

  let rootLst;
  try {
    rootLst = fs.lstatSync(dirAbs);
  } catch {
    return { fileCount, mdCount, hasCodeFiles, subdirRules };
  }
  if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) {
    return { fileCount, mdCount, hasCodeFiles, subdirRules };
  }

  const visitedDirs = new Set();
  const queue = [{ abs: dirAbs, depth: 0 }];
  let inspectedEntries = 0;
  const maxEntries = 2000;
  const maxDepth = 6;

  for (let qi = 0; qi < queue.length; qi += 1) {
    if (inspectedEntries >= maxEntries || visitedDirs.size >= 500) break;
    const { abs, depth } = queue[qi];
    if (depth > maxDepth) continue;
    const key = realDirKey(abs);
    if (!key || visitedDirs.has(key)) continue;
    visitedDirs.add(key);

    let entries = [];
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      continue;
    }

    for (const entry of entries) {
      inspectedEntries += 1;
      if (inspectedEntries > maxEntries) break;
      if (entry.isSymbolicLink()) continue;

      const full = path.join(abs, entry.name);
      let lst;
      try {
        lst = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;

      if (lst.isDirectory()) {
        if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name) || RUNTIME_ARTIFACT_DIR_NAMES.has(entry.name)) {
          continue;
        }
        if (depth < maxDepth) {
          queue.push({ abs: full, depth: depth + 1 });
        }
        continue;
      }

      if (!lst.isFile()) continue;
      fileCount += 1;
      const lower = entry.name.toLowerCase();
      const ruleMeta = SUBDIR_CONFLICT_RULE_MAP.get(lower);
      const ruleKind = ruleMeta ? ruleMeta.kind : null;
      if (ruleKind) {
        subdirRules.push({
          path: normalizeRel(path.relative(projectRoot, full)),
          kind: ruleKind,
        });
      }
      if (/\.mdx?$/i.test(entry.name) && !ruleKind) {
        mdCount += 1;
      }
      if (CODE_FILE_EXT_RE.test(entry.name) || CODE_MANIFEST_NAME_RE.test(entry.name)) {
        hasCodeFiles = true;
      }
    }
  }

  return { fileCount, mdCount, hasCodeFiles, subdirRules };
}

function walkMarkdownFiles(dirAbs, projectRoot, state, visitedDirs = new Set(), depth = 0) {
  if (
    depth > 8 ||
    state.totalDiscovered >= state.maxDiscoveryCount ||
    visitedDirs.size >= state.maxVisitedDirs
  ) {
    if (state.totalDiscovered >= state.maxDiscoveryCount || visitedDirs.size >= state.maxVisitedDirs) {
      state.discoveryCapHit = true;
    }
    return;
  }
  let dirLst;
  try {
    dirLst = fs.lstatSync(dirAbs);
  } catch {
    return;
  }
  if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) return;
  const dirKey = realDirKey(dirAbs);
  if (!dirKey || visitedDirs.has(dirKey)) return;
  visitedDirs.add(dirKey);

  let entries;
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return;
  }
  for (const entry of entries) {
    if (state.totalDiscovered >= state.maxDiscoveryCount) {
      state.discoveryCapHit = true;
      break;
    }
    if (entry.isSymbolicLink()) continue;
    if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dirAbs, entry.name);
    let lst;
    try {
      lst = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink()) continue;
    const kind = resolveEntryKind(full, entry);
    if (kind === 'dir') {
      walkMarkdownFiles(full, projectRoot, state, visitedDirs, depth + 1);
    } else if (kind === 'file' && /\.mdx?$/i.test(entry.name)) {
      const rel = normalizeRel(path.relative(projectRoot, full));
      if (!state.seenRel.has(rel)) {
        state.seenRel.add(rel);
        state.totalDiscovered += 1;
        if (state.docEntries.length < state.maxDocs) {
          state.docEntries.push({ rel, full });
        }
      }
    }
  }
}

function classifyManifestSummary(fileName) {
  const lower = fileName.toLowerCase();
  if (lower === 'package.json') return 'Node.js 包清单与脚本';
  if (lower === 'pyproject.toml') return 'Python 项目清单';
  if (lower === 'go.mod') return 'Go 模块清单';
  if (lower === 'cargo.toml') return 'Rust 包清单';
  if (REQUIREMENTS_MANIFEST_RE.test(lower)) {
    if (lower.endsWith('.lock')) return 'Python 依赖锁定清单';
    if (lower.endsWith('.in')) return 'Python 依赖定义';
    return 'Python 依赖清单';
  }
  return null;
}

function classifyRuntimeSummary(fileName) {
  const lower = fileName.toLowerCase();
  if (lower === 'docker-compose.yml' || lower === 'docker-compose.yaml' || lower === 'compose.yml' || lower === 'compose.yaml') {
    return '容器编排配置';
  }
  if (lower === 'dockerfile') return '容器构建定义';
  if (lower === 'makefile') return '构建与任务脚本';
  return null;
}

function collectTruthSources(projectRoot) {
  const sources = [];
  const seen = new Set();
  const realRoot = realDirKey(projectRoot);
  if (!realRoot) return sources;
  const realRootPrefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;

  const addSource = (relPath, kind, summary) => {
    const norm = normalizeRel(relPath);
    if (!norm || seen.has(norm)) return false;
    const segs = norm.split('/');
    let cur = projectRoot;
    for (let i = 0; i < segs.length - 1; i += 1) {
      if (!segs[i] || segs[i] === '.' || segs[i] === '..') return false;
      cur = path.join(cur, segs[i]);
      let dirLst;
      try {
        dirLst = fs.lstatSync(cur);
      } catch {
        return false;
      }
      if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) return false;
    }
    const full = path.join(projectRoot, norm);
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch {
      return false;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) return false;
    const realFull = realDirKey(full);
    if (!realFull || realFull === realRoot || !realFull.startsWith(realRootPrefix)) {
      return false;
    }
    seen.add(norm);
    sources.push({
      relPath: norm,
      kind,
      bytes: stat.size,
      summary,
    });
    return true;
  };

  // API contracts at standard roots
  for (const base of ['', 'docs/', 'api/', 'openapi/']) {
    for (const name of ['openapi.yaml', 'openapi.yml', 'openapi.json', 'swagger.yaml', 'swagger.yml', 'swagger.json']) {
      addSource(`${base}${name}`, 'api', 'OpenAPI/Swagger 接口契约');
    }
  }

  // Database ORM schemas at standard roots
  addSource('prisma/schema.prisma', 'schema', 'Prisma 数据模型定义');
  for (const cfg of ['drizzle.config.ts', 'drizzle.config.js', 'drizzle.config.mjs']) {
    addSource(cfg, 'schema', 'Drizzle 数据库配置');
  }

  // Environment templates (dot-files at root)
  for (const envName of ['.env.example', '.env.sample', '.env.template']) {
    addSource(envName, 'env', '环境变量模板');
  }

  // Bounded BFS walk across non-skipped project subdirectories for SQL schemas, Python/Node/Go/Rust manifests, API specs & runtime configs
  let sqlCount = 0;
  let manifestCount = 0;
  let apiCount = 0;
  let runtimeCount = 0;
  const sqlMax = 40;
  const manifestMax = 40;
  const apiMax = 20;
  const runtimeMax = 20;
  const maxDepth = 4;
  const maxVisitedDirs = 1000;

  const visitedDirs = new Set();
  const queue = [{ dirAbs: projectRoot, depth: 0 }];

  for (let qi = 0; qi < queue.length; qi += 1) {
    if (visitedDirs.size >= maxVisitedDirs) break;
    const { dirAbs, depth } = queue[qi];
    if (depth > maxDepth) continue;
    let dirLst;
    try {
      dirLst = fs.lstatSync(dirAbs);
    } catch {
      continue;
    }
    if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) continue;
    const key = realDirKey(dirAbs);
    if (!key || visitedDirs.has(key)) continue;
    visitedDirs.add(key);

    let entries = [];
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.') || TRUTH_SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dirAbs, entry.name);
      let lst;
      try {
        lst = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;
      const kind = resolveEntryKind(full, entry);
      if (kind === 'dir') {
        if (depth < maxDepth && visitedDirs.size + queue.length < maxVisitedDirs * 2) {
          queue.push({ dirAbs: full, depth: depth + 1 });
        }
        continue;
      }
      if (kind !== 'file') continue;

      const rel = normalizeRel(path.relative(projectRoot, full));
      if (/\.sql$/i.test(entry.name)) {
        if (sqlCount < sqlMax && addSource(rel, 'schema', 'SQL 结构或迁移脚本')) {
          sqlCount += 1;
        }
        continue;
      }

      const manifestSummary = classifyManifestSummary(entry.name);
      if (manifestSummary) {
        if (manifestCount < manifestMax && addSource(rel, 'manifest', manifestSummary)) {
          manifestCount += 1;
        }
        continue;
      }

      if (TRUTH_API_RE.test(entry.name)) {
        if (apiCount < apiMax && addSource(rel, 'api', 'OpenAPI/Swagger 接口契约')) {
          apiCount += 1;
        }
        continue;
      }

      const runtimeSummary = classifyRuntimeSummary(entry.name);
      if (runtimeSummary) {
        if (runtimeCount < runtimeMax && addSource(rel, 'runtime', runtimeSummary)) {
          runtimeCount += 1;
        }
      }
    }
  }

  return sources.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function suggestTargetForLegacyDoc(relPath) {
  const lower = normalizeRel(relPath).toLowerCase();
  const base = path.posix.basename(lower, path.posix.extname(lower));
  if (base.startsWith('readme') || base.startsWith('install') || base.startsWith('contributing') || base.startsWith('usage')) {
    return 'specs/project.md';
  }
  if (base.startsWith('changelog')) {
    return 'reference-only';
  }
  const slug = base.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '') || 'legacy-module';
  return `specs/current/${slug}.md`;
}

function evaluateCommands(cmdRefs, pkgScripts, projectRoot) {
  const validCommands = [];
  const staleCommands = [];
  const hasPkgScripts = pkgScripts && typeof pkgScripts === 'object';

  for (const ref of cmdRefs) {
    if (ref.kind === 'script') {
      if (!hasPkgScripts) continue;
      if (Object.prototype.hasOwnProperty.call(pkgScripts, ref.scriptName)) {
        validCommands.push(ref.raw);
      } else {
        staleCommands.push({
          command: ref.raw,
          reason: `package.json 中不存在脚本 "${ref.scriptName}"`,
        });
      }
    } else if (ref.kind === 'node-file') {
      if (fs.existsSync(path.join(projectRoot, ref.filePath))) {
        validCommands.push(ref.raw);
      } else {
        staleCommands.push({
          command: ref.raw,
          reason: `入口文件不存在: ${ref.filePath}`,
        });
      }
    }
  }
  return { validCommands, staleCommands };
}

const HOTSPOT_MAX_FILE_BYTES = 1024 * 1024;
const HOTSPOT_BRANCH_RE = /\b(?:if|else\s+if|for|while|switch|case|catch|elif|except)\b|&&|\|\||(?<!\?)\?(?![.?:])/g;

export function collectGitHistoryMotives(projectRoot, options = {}) {
  const resolvedRoot = path.resolve(projectRoot || process.cwd());
  const maxCommits = Number.isInteger(options?.maxCommits) && options.maxCommits > 0 ? options.maxCommits : 15;
  const scanCommits = Number.isInteger(options?.scanCommits) && options.scanCommits > 0 ? options.scanCommits : 30;
  const maxHotspots = Number.isInteger(options?.maxHotspots) && options.maxHotspots > 0 ? options.maxHotspots : 8;
  const maxModuleMotives =
    Number.isInteger(options?.maxModuleMotives) && options.maxModuleMotives > 0 ? options.maxModuleMotives : 5;

  const inside = tryGit(resolvedRoot, ['rev-parse', '--is-inside-work-tree']);
  const head = inside.ok && inside.out === 'true' ? tryGit(resolvedRoot, ['rev-parse', '--verify', 'HEAD']) : { ok: false, out: '' };
  if (!head.ok || !head.out) {
    return {
      available: false,
      isShallow: false,
      commitCount: 0,
      recentCommits: [],
      hotspotFiles: [],
      moduleMotives: [],
      designMotiveHints: [],
    };
  }

  const shallowRes = tryGit(resolvedRoot, ['rev-parse', '--is-shallow-repository']);
  const isShallow = shallowRes.ok && shallowRes.out.trim() === 'true';
  const countRes = tryGit(resolvedRoot, ['rev-list', '--count', 'HEAD']);
  const parsedCount = countRes.ok ? Number.parseInt(countRes.out.trim(), 10) : 0;
  const commitCount = Number.isFinite(parsedCount) && parsedCount >= 0 ? parsedCount : 0;

  let logRes = tryGit(resolvedRoot, ['log', '-n', String(maxCommits), '--no-merges', '--date=short', '--format=%h%x09%ad%x09%an%x09%s']);
  if (!logRes.ok || !logRes.out.trim()) {
    logRes = tryGit(resolvedRoot, ['log', '-n', String(maxCommits), '--date=short', '--format=%h%x09%ad%x09%an%x09%s']);
  }

  const recentCommits = [];
  if (logRes.ok && logRes.out) {
    for (const line of logRes.out.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      if (parts.length < 4) continue;
      recentCommits.push({
        hash: parts[0].trim(),
        date: parts[1].trim(),
        author: parts[2].trim(),
        subject: parts.slice(3).join('\t').trim(),
      });
    }
  }

  const churnCounts = new Map();
  const filesLog = tryGit(resolvedRoot, ['log', '-n', String(scanCommits), '--name-only', '--format=']);
  if (filesLog.ok && filesLog.out) {
    for (const rawLine of filesLog.out.split(/\r?\n/)) {
      const rel = normalizeRel(rawLine.trim());
      if (!rel || !isBusinessCodeChange(rel)) continue;
      const firstSeg = rel.split('/')[0];
      if (RUNTIME_ARTIFACT_DIR_NAMES.has(firstSeg) || /\.min\.[^.]+$/i.test(rel)) continue;
      churnCounts.set(rel, (churnCounts.get(rel) || 0) + 1);
    }
  }

  const hotspotFiles = [...churnCounts.entries()]
    .map(([filePath, commits]) => ({ path: filePath, commits }))
    .sort((a, b) => {
      const aCode = CODE_FILE_EXT_RE.test(a.path) ? 1 : 0;
      const bCode = CODE_FILE_EXT_RE.test(b.path) ? 1 : 0;
      if (b.commits !== a.commits) return b.commits - a.commits;
      if (bCode !== aCode) return bCode - aCode;
      return a.path.localeCompare(b.path);
    })
    .slice(0, maxHotspots);

  const moduleMotives = [];
  for (const item of hotspotFiles.slice(0, maxModuleMotives)) {
    const modLog = tryGit(resolvedRoot, ['log', '-n', '5', '--date=short', '--format=%h%x09%ad%x09%s', '--', item.path]);
    const reasons = [];
    if (modLog.ok && modLog.out) {
      for (const line of modLog.out.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const parts = line.split('\t');
        if (parts.length < 3) continue;
        reasons.push({
          hash: parts[0].trim(),
          date: parts[1].trim(),
          subject: parts.slice(2).join('\t').trim(),
        });
      }
    }
    const nonKitReasons = reasons.filter((r) => !/^dev-coach:/i.test(r.subject));
    const selectedReasons = (nonKitReasons.length > 0 ? nonKitReasons : reasons).slice(0, 3);
    if (selectedReasons.length > 0) {
      moduleMotives.push({
        path: item.path,
        commits: item.commits,
        recentReasons: selectedReasons,
      });
    }
  }

  const designMotiveHints = [];
  for (const mod of moduleMotives) {
    const first = mod.recentReasons[0];
    if (first) {
      designMotiveHints.push(`${mod.path}（近 ${mod.commits} 次变更）: [${first.hash}] ${first.subject}`);
    }
  }
  if (designMotiveHints.length === 0) {
    for (const c of recentCommits.filter((x) => !/^dev-coach:/i.test(x.subject)).slice(0, 5)) {
      designMotiveHints.push(`[${c.hash}] ${c.date} ${c.subject}`);
    }
  }

  return {
    available: true,
    isShallow,
    commitCount,
    recentCommits,
    hotspotFiles,
    moduleMotives,
    designMotiveHints,
  };
}

export function scanLegacyDocs(projectRoot, options = {}) {
  const resolvedRoot = path.resolve(projectRoot || process.cwd());
  const maxDocs =
    Number.isInteger(options?.maxDocs) && options.maxDocs > 0 ? options.maxDocs : LEGACY_DOC_MAX_SCAN;
  const maxDiscoveryCount = Math.max(maxDocs, LEGACY_DOC_DISCOVERY_CAP);
  const pkg = readJsonSafe(path.join(resolvedRoot, 'package.json'));
  const pkgScripts = pkg && pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : null;

  const scanState = {
    docEntries: [],
    seenRel: new Set(),
    totalDiscovered: 0,
    maxDocs,
    maxDiscoveryCount,
    maxVisitedDirs: LEGACY_DOC_MAX_DIRS,
    discoveryCapHit: false,
  };
  const rootDirsToScan = [];
  const conflictRules = [];
  const docDirs = [];
  const runtimeArtifactDirs = [];

  if (fs.existsSync(resolvedRoot)) {
    const cursorRulesDir = path.join(resolvedRoot, '.cursor', 'rules');
    try {
      const crLst = fs.lstatSync(cursorRulesDir);
      if (!crLst.isSymbolicLink() && crLst.isDirectory()) {
        const ruleFiles = fs.readdirSync(cursorRulesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        for (const rf of ruleFiles) {
          if (rf.isSymbolicLink()) continue;
          const rfFull = path.join(cursorRulesDir, rf.name);
          try {
            const rfLst = fs.lstatSync(rfFull);
            if (rfLst.isSymbolicLink() || !rfLst.isFile()) continue;
          } catch {
            continue;
          }
          if (/\.mdc$/i.test(rf.name) && rf.name !== 'dev-coach.mdc' && rf.name !== 'qa-coach.mdc') {
            conflictRules.push({ path: `.cursor/rules/${rf.name}`, kind: 'legacy-rule' });
          }
        }
      }
    } catch {
      // ignore missing .cursor/rules
    }

    const copilotRulePath = path.join(resolvedRoot, '.github', COPILOT_RULE_NAME);
    try {
      const cpLst = fs.lstatSync(copilotRulePath);
      if (!cpLst.isSymbolicLink() && cpLst.isFile()) {
        conflictRules.push({ path: `.github/${COPILOT_RULE_NAME}`, kind: 'legacy-rule' });
      }
    } catch {
      // ignore missing
    }

    let rootEntries = [];
    try {
      rootEntries = fs.readdirSync(resolvedRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      rootEntries = [];
    }
    for (const entry of rootEntries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(resolvedRoot, entry.name);
      let lst;
      try {
        lst = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;
      const kind = resolveEntryKind(full, entry);

      if (kind === 'dir' && RUNTIME_ARTIFACT_DIR_NAMES.has(entry.name)) {
        runtimeArtifactDirs.push(entry.name);
        continue;
      }
      if (kind === 'file') {
        const lowerName = entry.name.toLowerCase();
        if (lowerName === 'gemini.md') {
          try {
            const rawGemini = fs.readFileSync(full, 'utf8');
            if (
              rawGemini.includes(DEV_START_MARKER) ||
              rawGemini.includes(QA_START_MARKER) ||
              rawGemini.includes(PROJECT_RULES_START_MARKER)
            ) {
              continue;
            }
          } catch {
            // fall through to conflict rule check if unreadable
          }
        }
        const rootRuleMeta = ROOT_CONFLICT_RULE_MAP.get(lowerName);
        const rootRuleKind = rootRuleMeta ? rootRuleMeta.kind : null;
        if (rootRuleKind) {
          conflictRules.push({ path: entry.name, kind: rootRuleKind });
          continue;
        }
      }

      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;

      if (kind === 'file') {
        if (/\.mdx?$/i.test(entry.name) && !SKIP_ROOT_DOC_RE.test(entry.name)) {
          if (!scanState.seenRel.has(entry.name)) {
            scanState.seenRel.add(entry.name);
            scanState.totalDiscovered += 1;
            if (scanState.docEntries.length < maxDocs) {
              scanState.docEntries.push({ rel: entry.name, full });
            }
          }
        }
      } else if (kind === 'dir') {
        const info = inspectDirClassification(full, resolvedRoot);
        for (const r of info.subdirRules) {
          conflictRules.push(r);
        }
        if (isDocSubdirName(entry.name) && !info.hasCodeFiles) {
          rootDirsToScan.push(full);
          if (info.mdCount > 0) {
            docDirs.push({
              path: entry.name,
              fileCount: info.fileCount,
              mdCount: info.mdCount,
            });
          }
        }
      }
    }
  }

  const visitedDocDirs = new Set();
  for (const subAbs of rootDirsToScan) {
    if (scanState.totalDiscovered >= maxDiscoveryCount || visitedDocDirs.size >= LEGACY_DOC_MAX_DIRS) {
      scanState.discoveryCapHit = true;
      break;
    }
    walkMarkdownFiles(subAbs, resolvedRoot, scanState, visitedDocDirs, 0);
  }

  const docs = [];
  let verifiedCount = 0;
  let partialCount = 0;
  let staleCount = 0;
  let totalDeadPaths = 0;
  let totalStaleCommands = 0;

  for (const entry of scanState.docEntries) {
    let raw = '';
    try {
      raw = fs.readFileSync(entry.full, 'utf8');
    } catch {
      continue;
    }
    const stripped = stripMarkdownFences(raw);
    const h1Match = /^#\s+(.+?)\s*$/m.exec(stripped);
    const title = h1Match ? h1Match[1].trim() : path.posix.basename(entry.rel);

    const headings = [];
    const headingRe = /^#{2,3}\s+(.+?)\s*$/gm;
    let hm;
    while ((hm = headingRe.exec(stripped)) !== null && headings.length < 8) {
      headings.push(hm[1].trim());
    }

    const candidatePaths = new Set();
    for (const tok of extractInlineBackticks(stripped)) {
      const candidate = isPlausibleProjectPath(tok);
      if (candidate) {
        candidatePaths.add(candidate);
      }
    }

    const validPaths = [];
    const deadPaths = [];
    for (const rel of candidatePaths) {
      if (fs.existsSync(path.join(resolvedRoot, rel))) {
        validPaths.push(rel);
      } else {
        deadPaths.push(rel);
      }
    }

    const cmdRefs = extractCommandRefs(raw);
    const { validCommands, staleCommands } = evaluateCommands(cmdRefs, pkgScripts, resolvedRoot);

    const validCount = validPaths.length + validCommands.length;
    const badCount = deadPaths.length + staleCommands.length;
    let trustLevel = 'verified';
    if (badCount > 0) {
      trustLevel = validCount > 0 && badCount <= validCount ? 'partial' : 'stale';
    }

    if (trustLevel === 'verified') verifiedCount += 1;
    else if (trustLevel === 'partial') partialCount += 1;
    else staleCount += 1;

    totalDeadPaths += deadPaths.length;
    totalStaleCommands += staleCommands.length;

    docs.push({
      relPath: entry.rel,
      bytes: Buffer.byteLength(raw, 'utf8'),
      title,
      headings,
      validPaths: validPaths.sort(),
      deadPaths: deadPaths.sort(),
      validCommands,
      staleCommands,
      trustLevel,
      suggestedTarget: suggestTargetForLegacyDoc(entry.rel),
    });
  }

  const truthSources = collectTruthSources(resolvedRoot);
  const gitHistory = collectGitHistoryMotives(resolvedRoot);
  const omittedCount = Math.max(0, scanState.totalDiscovered - docs.length);
  const truncated = scanState.discoveryCapHit || scanState.totalDiscovered > scanState.docEntries.length;

  const dedupRulesMap = new Map();
  for (const r of conflictRules) {
    if (!dedupRulesMap.has(r.path)) dedupRulesMap.set(r.path, r);
  }
  const dedupConflictRules = [...dedupRulesMap.values()].sort((a, b) => a.path.localeCompare(b.path));
  const sortedDocDirs = [...docDirs].sort((a, b) => a.path.localeCompare(b.path));
  const sortedRuntimeArtifactDirs = [...new Set(runtimeArtifactDirs)].sort((a, b) => a.localeCompare(b));

  return {
    count: docs.length,
    totalDiscovered: scanState.totalDiscovered,
    omittedCount,
    truncated,
    verifiedCount,
    partialCount,
    staleCount,
    totalDeadPaths,
    totalStaleCommands,
    docs,
    truthSources,
    gitHistory,
    conflictRules: dedupConflictRules,
    docDirs: sortedDocDirs,
    runtimeArtifactDirs: sortedRuntimeArtifactDirs,
  };
}

function isBusinessCodeChange(relPath) {
  const norm = normalizeRel(relPath);
  if (!norm) return false;
  if (KIT_META_PREFIXES.some((p) => norm === p.slice(0, -1) || norm.startsWith(p))) {
    return false;
  }
  if (NON_CODE_FILES.has(norm) || NON_CODE_FILES.has(path.posix.basename(norm))) {
    return false;
  }
  return true;
}

function parseDirtyPathsFromPorcelain(projectRoot) {
  const res = tryGit(projectRoot, ['status', '--porcelain', '-uall', '-z']);
  if (!res.ok || !res.out) return [];
  const tokens = res.out.split('\0');
  const paths = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok || tok.length < 4) continue;
    const status = tok.slice(0, 2);
    paths.push(normalizeRel(tok.slice(3)));
    if (status[0] === 'R' || status[0] === 'C') {
      i += 1;
      if (tokens[i]) paths.push(normalizeRel(tokens[i]));
    }
  }
  return paths;
}

export function checkDocSync(projectRoot) {
  const resolvedRoot = path.resolve(projectRoot || process.cwd());
  const projectSpecPath = path.join(resolvedRoot, 'specs', 'project.md');
  const currentDir = path.join(resolvedRoot, 'specs', 'current');
  const pkg = readJsonSafe(path.join(resolvedRoot, 'package.json'));
  const pkgScripts = pkg && pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : null;

  const hasProjectSpec = fs.existsSync(projectSpecPath);
  const projectSpecRaw = hasProjectSpec ? fs.readFileSync(projectSpecPath, 'utf8') : '';
  const unfilledPlaceholders = [];
  if (hasProjectSpec) {
    if (projectSpecRaw.includes('（待第 1 轮需求追问后补充）')) {
      unfilledPlaceholders.push('一句话目标');
    }
    if (projectSpecRaw.includes('（待项目初始化后填写）')) {
      unfilledPlaceholders.push('启动/验证命令');
    }
  }

  let currentDocs = [];
  if (fs.existsSync(currentDir)) {
    try {
      currentDocs = fs
        .readdirSync(currentDir, { withFileTypes: true })
        .filter((d) => d.isFile() && /\.md$/i.test(d.name) && d.name !== 'README.md')
        .map((d) => d.name)
        .sort();
    } catch {
      currentDocs = [];
    }
  }
  const moduleDocsCount = currentDocs.filter((n) => n !== 'legacy-docs-index.md' && n !== 'baseline.md').length;

  const deadPaths = [];
  const scanSpecFileForDeadPaths = (relSpec, absSpec) => {
    if (!fs.existsSync(absSpec)) return;
    const raw = fs.readFileSync(absSpec, 'utf8');
    const stripped = stripMarkdownFences(raw);
    const seen = new Set();
    for (const tok of extractInlineBackticks(stripped)) {
      const candidate = isPlausibleProjectPath(tok);
      if (!candidate || seen.has(candidate)) continue;
      seen.add(candidate);
      if (!fs.existsSync(path.join(resolvedRoot, candidate))) {
        deadPaths.push({ specFile: relSpec, path: candidate });
      }
    }
  };

  scanSpecFileForDeadPaths('specs/project.md', projectSpecPath);
  for (const docName of currentDocs) {
    if (docName === 'legacy-docs-index.md') continue;
    scanSpecFileForDeadPaths(`specs/current/${docName}`, path.join(currentDir, docName));
  }

  const commandDrift = [];
  if (hasProjectSpec) {
    const cmdRefs = extractCommandRefs(projectSpecRaw);
    const { staleCommands } = evaluateCommands(cmdRefs, pkgScripts, resolvedRoot);
    for (const stale of staleCommands) {
      commandDrift.push({
        specFile: 'specs/project.md',
        command: stale.command,
        reason: stale.reason,
      });
    }
    if (pkgScripts) {
      const hasRunScript = Boolean(pkgScripts.dev || pkgScripts.start || pkgScripts.build);
      const hasTestScript = Boolean(pkgScripts.test);
      if (hasRunScript && /启动\s*\/\s*运行命令[^`\r\n]*（待项目初始化后填写）/.test(projectSpecRaw)) {
        commandDrift.push({
          specFile: 'specs/project.md',
          command: '启动 / 运行命令',
          reason: 'package.json 已有 dev/start/build 脚本，但 specs/project.md 仍为待填写占位符',
        });
      }
      if (hasTestScript && /验证\s*\/\s*测试命令[^`\r\n]*（待项目初始化后填写）/.test(projectSpecRaw)) {
        commandDrift.push({
          specFile: 'specs/project.md',
          command: '验证 / 测试命令',
          reason: 'package.json 已有 test 脚本，但 specs/project.md 仍为待填写占位符',
        });
      }
    }
  }

  const gitDrift = {
    available: false,
    lastDocCommit: null,
    changedCodeFiles: [],
    staleModules: [],
    hasDrift: false,
  };

  const insideGit = tryGit(resolvedRoot, ['rev-parse', '--is-inside-work-tree']);
  const headRes = insideGit.ok && insideGit.out === 'true' ? tryGit(resolvedRoot, ['rev-parse', '--verify', 'HEAD']) : { ok: false };
  if (headRes.ok && headRes.out) {
    gitDrift.available = true;
    const lastDocRes = tryGit(resolvedRoot, ['log', '-1', '--format=%H', '--', 'specs/current', 'specs/project.md']);
    const lastDocCommit = lastDocRes.ok && lastDocRes.out ? lastDocRes.out.trim() : '';
    if (lastDocCommit) {
      gitDrift.lastDocCommit = lastDocCommit;
      const dirtyPaths = parseDirtyPathsFromPorcelain(resolvedRoot);
      const docsDirtyNow = dirtyPaths.some(
        (p) => p === 'specs/project.md' || p.startsWith('specs/current/')
      );
      if (!docsDirtyNow) {
        const changedSet = new Set();
        if (lastDocCommit !== headRes.out.trim()) {
          const diffRes = tryGit(resolvedRoot, ['diff', '--name-only', `${lastDocCommit}..HEAD`]);
          if (diffRes.ok && diffRes.out) {
            for (const line of diffRes.out.split(/\r?\n/)) {
              const p = normalizeRel(line.trim());
              if (isBusinessCodeChange(p)) changedSet.add(p);
            }
          }
        }
        for (const p of dirtyPaths) {
          if (isBusinessCodeChange(p)) changedSet.add(p);
        }
        const changedList = [...changedSet].sort();
        if (changedList.length > 0) {
          gitDrift.changedCodeFiles = changedList;
          const moduleSet = new Set();
          for (const rel of changedList) {
            const parts = rel.split('/');
            moduleSet.add(parts.length > 1 ? parts[0] : rel);
          }
          gitDrift.staleModules = [...moduleSet].sort();
          gitDrift.hasDrift = true;
        }
      }
    }
  }

  const legacyDocs = scanLegacyDocs(resolvedRoot);
  const hasHardDrift = deadPaths.length > 0 || commandDrift.length > 0 || gitDrift.hasDrift;
  const status = hasHardDrift ? 'drift' : hasProjectSpec ? 'synced' : 'uninitialized';

  const suggestions = [];
  if (deadPaths.length > 0) {
    suggestions.push(`发现 ${deadPaths.length} 处规格文档引用的文件路径已不存在，请运行 /dc-tongbu（或 /dc-sync）核对刷新。`);
  }
  if (commandDrift.length > 0) {
    suggestions.push(`specs/project.md 中的启动或测试命令与当前项目配置不一致（${commandDrift.length} 项），建议同步更新。`);
  }
  if (gitDrift.hasDrift) {
    suggestions.push(
      `最近更新 specs/ 后，业务代码（${gitDrift.staleModules.join('、')}）已有 ${gitDrift.changedCodeFiles.length} 个文件改动，建议用 /dc-tongbu（或 /dc-sync）对齐文档。`
    );
  }
  if ((legacyDocs.count > 0 || legacyDocs.truthSources.length > 0) && moduleDocsCount === 0) {
    const truncNote = legacyDocs.truncated
      ? `（共发现 ${legacyDocs.totalDiscovered} 份，已按上限收录前 ${legacyDocs.count} 份）`
      : '';
    suggestions.push(
      `检测到 ${legacyDocs.count} 份原始文档${truncNote}与 ${legacyDocs.truthSources.length} 个准文档真相源尚未按模块转化到 specs/current/，可用 /dc-tongbu（或 /dc-sync）一键核真转化。`
    );
  }
  if (legacyDocs.truncated) {
    suggestions.push(
      `存量文档盘点触及单次上限（共发现 ${legacyDocs.totalDiscovered} 份，已收录 ${legacyDocs.count} 份，省略 ${legacyDocs.omittedCount} 份），建议分业务目录补充核查。`
    );
  }

  return {
    ok: true,
    status,
    hasHardDrift,
    projectSpec: {
      exists: hasProjectSpec,
      unfilledPlaceholders,
    },
    currentDocsCount: currentDocs.length,
    moduleDocsCount,
    deadPaths,
    commandDrift,
    gitDrift,
    legacyDocs,
    suggestions,
  };
}

function walkSourceFilesForHotspots(dirAbs, projectRoot, out, visitedDirs = new Set(), depth = 0) {
  if (depth > 10 || out.length >= 2000 || visitedDirs.size >= 2000) return;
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
    if (out.length >= 2000) break;
    if (entry.isSymbolicLink()) continue;
    if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name) || RUNTIME_ARTIFACT_DIR_NAMES.has(entry.name)) continue;
    const full = path.join(dirAbs, entry.name);
    let lst;
    try {
      lst = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink()) continue;
    if (lst.isDirectory()) {
      walkSourceFilesForHotspots(full, projectRoot, out, visitedDirs, depth + 1);
    } else if (lst.isFile()) {
      if (!CODE_FILE_EXT_RE.test(entry.name) || /\.min\.[^.]+$/i.test(entry.name)) continue;
      if (lst.size > HOTSPOT_MAX_FILE_BYTES) continue;
      const rel = normalizeRel(path.relative(projectRoot, full));
      if (!isBusinessCodeChange(rel)) continue;
      out.push({ rel, full, bytes: lst.size });
    }
  }
}

export function inspectHotspots(projectRoot, options = {}) {
  const resolvedRoot = path.resolve(projectRoot || process.cwd());
  const maxCommits = Number.isInteger(options?.maxCommits) && options.maxCommits > 0 ? options.maxCommits : 100;
  const limit = Number.isInteger(options?.limit) && options.limit > 0 ? options.limit : 10;
  const thresholds = { minLines: 450, churnLines: 250, minChurn: 3, minBranches: 40 };

  const sourceFiles = [];
  walkSourceFilesForHotspots(resolvedRoot, resolvedRoot, sourceFiles);

  const inside = tryGit(resolvedRoot, ['rev-parse', '--is-inside-work-tree']);
  const head = inside.ok && inside.out === 'true' ? tryGit(resolvedRoot, ['rev-parse', '--verify', 'HEAD']) : { ok: false, out: '' };
  const gitAvailable = Boolean(head.ok && head.out);
  const churnMap = new Map();
  if (gitAvailable) {
    const logRes = tryGit(resolvedRoot, ['log', '-n', String(maxCommits), '--name-only', '--format=']);
    if (logRes.ok && logRes.out) {
      for (const rawLine of logRes.out.split(/\r?\n/)) {
        const rel = normalizeRel(rawLine.trim());
        if (!rel || !isBusinessCodeChange(rel)) continue;
        churnMap.set(rel, (churnMap.get(rel) || 0) + 1);
      }
    }
  }

  let archReport = null;
  const archByPath = new Map();
  try {
    archReport = analyzeArchitectureBudgets(resolvedRoot);
    if (archReport && Array.isArray(archReport.files)) {
      for (const fm of archReport.files) {
        archByPath.set(fm.path, fm);
      }
    }
  } catch {
    archReport = null;
  }

  const archThresholds = archReport && archReport.thresholds
    ? archReport.thresholds
    : { maxComplexity: 15, maxFanOut: 12, maxLoc: 500 };

  const hotspots = [];
  for (const item of sourceFiles) {
    let raw = '';
    try {
      raw = fs.readFileSync(item.full, 'utf8');
    } catch {
      continue;
    }
    const lines = raw ? raw.replace(/\r?\n$/, '').split(/\r?\n/).length : 0;
    const bytes = Buffer.byteLength(raw, 'utf8');
    const branchMatches = raw.match(HOTSPOT_BRANCH_RE);
    const branchCount = branchMatches ? branchMatches.length : 0;
    const churn = churnMap.get(item.rel) || 0;
    const archInfo = archByPath.get(item.rel) || null;
    const fanOut = archInfo ? archInfo.fanOut : 0;
    const maxComplexity = archInfo ? archInfo.maxComplexity : 1;
    const inCycle = Boolean(archInfo && archInfo.inCycle);

    const hotspotScore =
      churn * 10 +
      Math.floor(lines / 20) +
      branchCount +
      (inCycle ? 25 : 0) +
      (fanOut > archThresholds.maxFanOut ? (fanOut - archThresholds.maxFanOut) * 3 : 0) +
      (maxComplexity > archThresholds.maxComplexity ? (maxComplexity - archThresholds.maxComplexity) * 2 : 0);

    const reasons = [];
    if (churn >= thresholds.minChurn && lines >= thresholds.churnLines) {
      reasons.push(`高频修改 (${churn} 次) 且体积较大 (${lines} 行)`);
    }
    if (lines >= thresholds.minLines) {
      reasons.push(`单文件偏大 (${lines} 行)`);
    }
    if (branchCount >= thresholds.minBranches) {
      reasons.push(`条件分支密集 (${branchCount} 处)`);
    }
    if (inCycle) {
      reasons.push('存在模块循环依赖');
    }
    if (fanOut > archThresholds.maxFanOut) {
      reasons.push(`模块扇出超预算 (${fanOut} > ${archThresholds.maxFanOut})`);
    }
    if (maxComplexity > archThresholds.maxComplexity) {
      reasons.push(`函数圈复杂度超预算 (${maxComplexity} > ${archThresholds.maxComplexity})`);
    }

    if (reasons.length > 0) {
      hotspots.push({
        path: item.rel,
        churn,
        lines,
        bytes,
        branchCount,
        fanOut,
        maxComplexity,
        inCycle,
        hotspotScore,
        reasons,
        advice: inCycle
          ? '建议按 Strangler-Fig 车道抽出公共接口打破循环依赖，并下沉纯函数（可先记入 specs/backlog.md）'
          : '建议评估按职责拆分为内聚深模块或下沉纯函数以缩小改动爆炸半径（可先记入 specs/backlog.md）',
      });
    }
  }

  hotspots.sort((a, b) => {
    if (b.hotspotScore !== a.hotspotScore) return b.hotspotScore - a.hotspotScore;
    if (b.lines !== a.lines) return b.lines - a.lines;
    return a.path.localeCompare(b.path);
  });

  const architectureSummary = archReport
    ? {
        available: true,
        thresholds: archReport.thresholds,
        circularDependencies: archReport.cycles,
        cycleCount: archReport.summary.cycleCount,
        fanOutBreaches: archReport.fanOutBreaches,
        complexityBreaches: archReport.complexityBreaches,
        locBreaches: archReport.locBreaches,
        maxFanOutObserved: archReport.summary.maxFanOutObserved,
        maxComplexityObserved: archReport.summary.maxComplexityObserved,
      }
    : {
        available: false,
        thresholds: archThresholds,
        circularDependencies: [],
        cycleCount: 0,
        fanOutBreaches: [],
        complexityBreaches: [],
        locBreaches: [],
        maxFanOutObserved: 0,
        maxComplexityObserved: 0,
      };

  return {
    ok: true,
    targetDir: resolvedRoot,
    gitAvailable,
    sampledCommits: gitAvailable ? maxCommits : 0,
    totalSourceFilesScanned: sourceFiles.length,
    thresholds,
    architectureSummary,
    hotspots: hotspots.slice(0, limit),
  };
}

function printHelp() {
  console.log('用法: node .dev-coach/scripts/doc-sync.mjs [check|scan-legacy|hotspots] [--strict] [--commits <N>] [--limit <N>] [--target <目录>] [--json] [--help]');
  console.log('');
  console.log('检查业务项目规格文档与真实代码/配置的同步状态，并只读盘点已有项目的原始文档与真相源：');
  console.log('  check          检查 specs/project.md 与 specs/current/ 的死路径、命令漂移及 Git 源码漂移（默认）');
  console.log('  scan-legacy    只读扫描项目原有 Markdown 文档及 OpenAPI/Schema/环境等准文档真相源并核真评级');
  console.log('  hotspots       只读巡检高频修改且体积偏大/分支密集的热点深模块重构候选');
  console.log('  --strict       仅用于 check：若检测到硬漂移（死路径/命令漂移/Git源码漂移）则以退出码 1 返回');
  console.log('  --commits <N>  仅用于 hotspots：采样最近 N 次 Git 提交（默认 100）');
  console.log('  --limit <N>    仅用于 hotspots：最多返回 N 条热点候选（默认 10）');
  console.log('  --target <dir> 指定待检查的项目根目录（默认当前工作目录）');
  console.log('  --json         输出机器可读 JSON 结果');
  console.log('  --help, -h     显示帮助并退出');
}

function parsePositiveIntFlag(raw, flagName) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${flagName} 需要正整数`);
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new Error(`${flagName} 需要正整数`);
  }
  return num;
}

function parseCliArgs(argv) {
  const opts = {
    subcommand: 'check',
    strict: false,
    commits: 100,
    limit: 10,
    target: process.cwd(),
    json: false,
    help: false,
  };
  let subSet = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--strict') {
      opts.strict = true;
    } else if (arg === '--commits') {
      opts.commits = parsePositiveIntFlag(argv[i + 1], '--commits');
      i += 1;
    } else if (arg.startsWith('--commits=')) {
      opts.commits = parsePositiveIntFlag(arg.slice('--commits='.length), '--commits');
    } else if (arg === '--limit') {
      opts.limit = parsePositiveIntFlag(argv[i + 1], '--limit');
      i += 1;
    } else if (arg.startsWith('--limit=')) {
      opts.limit = parsePositiveIntFlag(arg.slice('--limit='.length), '--limit');
    } else if (arg === '--target') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--target 缺少有效目录路径');
      }
      opts.target = path.resolve(next);
      i += 1;
    } else if (arg.startsWith('--target=')) {
      const val = arg.slice('--target='.length).trim();
      if (!val) throw new Error('--target 缺少有效目录路径');
      opts.target = path.resolve(val);
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else if (!subSet && (arg === 'check' || arg === 'scan-legacy' || arg === 'hotspots')) {
      opts.subcommand = arg;
      subSet = true;
    } else {
      throw new Error(`未知子命令或参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return opts;
}

function formatHumanCheck(res) {
  console.log('=== Dev Coach 文档与代码同步体检 ===');
  console.log(`- 同步状态：${res.status === 'synced' ? '✅ 已同步' : res.status === 'drift' ? '⚠️ 发现漂移' : 'ℹ️ 尚未初始化 specs/project.md'}`);
  console.log(`- 当前规格：specs/project.md (${res.projectSpec.exists ? '已存在' : '缺失'}) | specs/current 模块文档 ${res.moduleDocsCount} 份`);
  console.log(`- 死路径：${res.deadPaths.length} 项 | 命令漂移：${res.commandDrift.length} 项 | Git 源码漂移：${res.gitDrift.hasDrift ? `${res.gitDrift.changedCodeFiles.length} 个文件 (${res.gitDrift.staleModules.join(', ')})` : '无'}`);
  const legacyTruncSuffix = res.legacyDocs.truncated
    ? `（共发现 ${res.legacyDocs.totalDiscovered} 份，已截断省略 ${res.legacyDocs.omittedCount} 份）`
    : '';
  console.log(`- 存量文档盘点：${res.legacyDocs.count} 份 Markdown 文档${legacyTruncSuffix}（已核实 ${res.legacyDocs.verifiedCount} / 部分过时 ${res.legacyDocs.partialCount} / 严重过时 ${res.legacyDocs.staleCount}），${res.legacyDocs.truthSources.length} 个准文档真相源`);
  for (const item of res.deadPaths) {
    console.log(`  ! [死路径] ${item.specFile} -> ${item.path}`);
  }
  for (const item of res.commandDrift) {
    console.log(`  ! [命令漂移] ${item.specFile} -> ${item.command} (${item.reason})`);
  }
  for (const tip of res.suggestions) {
    console.log(`💡 建议：${tip}`);
  }
}

function formatHumanScanLegacy(res) {
  console.log('=== 存量文档与准文档真相源核真盘点 ===');
  const truncSuffix = res.truncated
    ? `（共发现 ${res.totalDiscovered} 份，因上限已省略 ${res.omittedCount} 份）`
    : '';
  console.log(`- Markdown 文档：${res.count} 份${truncSuffix}（已核实 ${res.verifiedCount} | 部分过时 ${res.partialCount} | 严重过时 ${res.staleCount}）`);
  for (const doc of res.docs) {
    console.log(`  * [${doc.trustLevel}] ${doc.relPath} -> 建议归入 ${doc.suggestedTarget}（死路径 ${doc.deadPaths.length} / 失效命令 ${doc.staleCommands.length}）`);
  }
  console.log(`- 准文档真相源：${res.truthSources.length} 个`);
  for (const ts of res.truthSources) {
    console.log(`  * [${ts.kind}] ${ts.relPath} — ${ts.summary}`);
  }
  if (Array.isArray(res.conflictRules) && res.conflictRules.length > 0) {
    console.log(`- 历史冲突规则：${res.conflictRules.length} 项 (${res.conflictRules.map((r) => r.path).join(', ')})`);
  }
  if (Array.isArray(res.docDirs) && res.docDirs.length > 0) {
    console.log(`- 纯文档目录：${res.docDirs.length} 个 (${res.docDirs.map((d) => `${d.path}[${d.mdCount}md/${d.fileCount}文件]`).join(', ')})`);
  }
  if (Array.isArray(res.runtimeArtifactDirs) && res.runtimeArtifactDirs.length > 0) {
    console.log(`- 运行产物/跳过目录：${res.runtimeArtifactDirs.join(', ')}`);
  }
  if (res.gitHistory && res.gitHistory.available) {
    const topMods = res.gitHistory.hotspotFiles.slice(0, 3).map((h) => `${h.path}(${h.commits})`).join(', ') || '无';
    console.log(
      `- Git 历史脉络：累计 ${res.gitHistory.commitCount} 次提交${res.gitHistory.isShallow ? '（浅克隆）' : ''}，近 ${res.gitHistory.recentCommits.length} 条提交，高频模块 ${topMods}`
    );
  }
}

function formatHumanHotspots(res) {
  console.log('=== 周期性热点深模块重构巡检 ===');
  console.log(
    `- 扫描业务源码：${res.totalSourceFilesScanned} 个文件 | Git 提交采样：${res.gitAvailable ? `最近 ${res.sampledCommits} 次` : '非 Git 仓库（仅静态规模/分支分析）'}`
  );
  if (res.architectureSummary && res.architectureSummary.available) {
    const s = res.architectureSummary;
    const t = s.thresholds;
    console.log(
      `- 架构耦合与复杂度汇总：循环依赖 ${s.cycleCount} 组 | 扇出超预算 ${s.fanOutBreaches.length} 处（峰值 ${s.maxFanOutObserved}/${t.maxFanOut}）| 圈复杂度超预算 ${s.complexityBreaches.length} 处（峰值 ${s.maxComplexityObserved}/${t.maxComplexity}）`
    );
  }
  if (!res.hotspots || res.hotspots.length === 0) {
    console.log('✅ 暂未发现超过阈值的热点深模块候选');
    return;
  }
  for (const h of res.hotspots) {
    const cycleTag = h.inCycle ? ' / 循环依赖' : '';
    console.log(
      `- [score=${h.hotspotScore}] ${h.path}（${h.lines} 行 / ${h.branchCount} 分支 / 复杂度 ${h.maxComplexity ?? '-'} / 扇出 ${h.fanOut ?? '-'}${cycleTag} / ${h.churn} 次提交）`
    );
    console.log(`  原因：${h.reasons.join('；')}`);
    console.log(`  建议：${h.advice}`);
  }
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  if (!fs.existsSync(opts.target) || !fs.statSync(opts.target).isDirectory()) {
    throw new Error(`目标目录不存在或不是有效目录: ${opts.target}`);
  }

  if (opts.subcommand === 'scan-legacy') {
    const res = { ok: true, ...scanLegacyDocs(opts.target) };
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      formatHumanScanLegacy(res);
    }
    process.exit(0);
  }

  if (opts.subcommand === 'hotspots') {
    const res = inspectHotspots(opts.target, { maxCommits: opts.commits, limit: opts.limit });
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      formatHumanHotspots(res);
    }
    process.exit(0);
  }

  const res = checkDocSync(opts.target);
  const exitOk = !(opts.strict && res.hasHardDrift);
  const payload = { ...res, ok: exitOk };
  if (opts.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    formatHumanCheck(payload);
  }
  process.exit(exitOk ? 0 : 1);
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
