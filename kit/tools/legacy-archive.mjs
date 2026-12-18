#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  KIT_INFRA_DIRS,
  RUNTIME_ARTIFACT_DIRS,
  DOC_SUBDIR_RE,
  CODE_FILE_EXT_RE,
  CODE_MANIFEST_NAME_RE,
  TRUTH_REQUIREMENTS_RE,
  TRUTH_API_RE,
  SAFE_ENV_TEMPLATE_RE,
  COPILOT_WORD,
  ROOT_CONFLICT_RULE_MAP,
  SUBDIR_CONFLICT_RULE_MAP,
} from './lib/constants.mjs';
import {
  normalizeRel as normalizeRelBase,
  escapeRegExp,
  readJsonSafe as readJsonSafeBase,
  realDirKey,
  sha256File,
  isTextBuffer,
  tryGit,
  expandEqualsArgs,
  isReadonlyGitError,
} from './lib/fs-git.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SKIP_ROOT_META_RE =
  /^(?:agents|license|licence|changelog|code_of_conduct|security|pull_request_template|issue_template|funding)(?:[._-].+)?\.mdx?$/i;

const DOC_CN_SUFFIX_RE =
  /(?:文档|说明|手册|指南|规范|笔记|资料|教程|参考|概述|总览|汇总|表结构|架构|规划|设计)/;

const RETIRED_HINT_RE =
  /(?:调整|临时任务|废弃|历史|归档|旧版?|deprecated|retired|legacy|archive|old|backup|bak)/i;

const TRUTH_EXT_RE = /\.sql$/i;
const TRUTH_SCHEMA_CFG_RE = /^(?:schema\.prisma|drizzle\.config\.(?:ts|js|mjs))$/i;
const TRUTH_ENV_RE = SAFE_ENV_TEMPLATE_RE;

const CODE_SCAN_EXT_RE =
  /\.(?:py|[cm]?[jt]sx?|ps1|sh|bash|zsh|bat|cmd|json|ya?ml|toml|ini|cfg|conf|service|sql|go|rs|java|rb|php|cs)$/i;

const EXEC_CODE_EXT_RE =
  /\.(?:py|[cm]?[jt]sx?|ps1|sh|bash|zsh|bat|cmd|go|rs|java|rb|php|cs)$/i;

const CODE_SCAN_BASENAMES = new Set([
  'makefile',
  'dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
  '.env',
]);

const GENERIC_DOC_BASENAMES = new Set([
  'readme.md',
  'index.md',
  'agents.md',
  'changelog.md',
  'license.md',
  'licence.md',
]);

const MAX_CODE_SCAN_BYTES = 2 * 1024 * 1024;
const MAX_ROOT_LAUNCHER_BYTES = 512 * 1024;
const MAX_SUBDIR_DEPTH = 6;
const MAX_WALK_DIRS = 3000;

function normalizeRel(relPath) {
  return normalizeRelBase(relPath, { stripTrailingSlash: true });
}

function readJsonSafe(filePath) {
  return readJsonSafeBase(filePath, { rejectSymlink: true });
}

function inspectSymlink(fullPath, relPath) {
  let linkTarget = '';
  try {
    linkTarget = fs.readlinkSync(fullPath);
  } catch {
    linkTarget = '';
  }
  let broken = false;
  let linkType = 'other';
  try {
    const st = fs.statSync(fullPath);
    if (st.isDirectory()) linkType = 'dir';
    else if (st.isFile()) linkType = 'file';
  } catch {
    broken = true;
    linkType = 'broken';
  }
  return {
    path: normalizeRel(relPath),
    linkTarget,
    broken,
    linkType,
  };
}

function isTruthFileName(name) {
  const lower = name.toLowerCase();
  return (
    TRUTH_EXT_RE.test(lower) ||
    TRUTH_REQUIREMENTS_RE.test(lower) ||
    TRUTH_API_RE.test(lower) ||
    TRUTH_SCHEMA_CFG_RE.test(lower) ||
    TRUTH_ENV_RE.test(lower)
  );
}

function isCodeFileName(name) {
  return CODE_FILE_EXT_RE.test(name) || CODE_MANIFEST_NAME_RE.test(name);
}

function isDocDirName(name) {
  return DOC_SUBDIR_RE.test(name) || DOC_CN_SUFFIX_RE.test(name);
}

export function detectArchiveMode(targetDir) {
  const resolvedRoot = path.resolve(targetDir || process.cwd());
  const continueState = readJsonSafe(path.join(resolvedRoot, '.dev-coach', 'continue-state.json'));
  if (continueState) {
    if (continueState.mode === 'stealth' || continueState.hostingMode === 'stealth') {
      return 'copy';
    }
    if (continueState.mode === 'managed' || continueState.hostingMode === 'managed') {
      return 'move';
    }
  }
  const config = readJsonSafe(path.join(resolvedRoot, '.dev-coach', 'config.json'));
  if (config) {
    if (config.mode === 'stealth') return 'copy';
    if (config.mode === 'managed') return 'move';
  }
  const state = readJsonSafe(path.join(resolvedRoot, '.dev-coach', 'state.json'));
  if (state) {
    if (state.mode === 'stealth' || state.hostingMode === 'stealth') return 'copy';
    if (state.mode === 'managed' || state.hostingMode === 'managed') return 'move';
  }
  return 'move';
}

const SLASH_COMMENT_EXT_RE =
  /\.(?:[cm]?[jt]sx?|go|rs|java|kt|cs|c|cpp|h|hpp|php|vue|svelte)$/i;
const JS_TS_EXT_RE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i;
const HASH_COMMENT_EXT_RE = /\.(?:py|sh|bash|zsh|ps1|rb|ya?ml|toml|ini|cfg|conf)$/i;
const HASH_COMMENT_BASENAMES = new Set([
  'dockerfile',
  'makefile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
]);
const REGEX_PRECEDING_KW_RE =
  /^(?:return|case|throw|typeof|void|delete|await|yield|in|of|else)$/;

function stripCodeComments(text, fileName) {
  const lower = String(fileName || '').toLowerCase();
  const isSlashLang = SLASH_COMMENT_EXT_RE.test(lower);
  const isHashLang =
    HASH_COMMENT_EXT_RE.test(lower) ||
    HASH_COMMENT_BASENAMES.has(lower) ||
    /^\.env(?:\..+)?$/i.test(lower) ||
    lower.endsWith('.php');
  if (!isSlashLang && !isHashLang) {
    return text;
  }

  const isJsTs = JS_TS_EXT_RE.test(lower);
  const isPy = lower.endsWith('.py');
  const out = [];
  const len = text.length;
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
    const ch = text[i];
    const next = i + 1 < len ? text[i + 1] : '';

    if (state === 'sq' || state === 'dq') {
      out.push(ch);
      if (ch === '\\' && i + 1 < len) {
        out.push(next);
        i += 1;
        continue;
      }
      const q = state === 'sq' ? "'" : '"';
      if (ch === q || ch === '\n') {
        state = 'code';
        lastTokenChar = ch === '\n' ? '\n' : q;
      }
      continue;
    }

    if (state === 'bt') {
      out.push(ch);
      if (ch === '\\' && i + 1 < len) {
        out.push(next);
        i += 1;
        continue;
      }
      if (ch === '`') {
        state = 'code';
        lastTokenChar = '`';
      }
      continue;
    }

    if (state === 'tsq' || state === 'tdq') {
      out.push(ch);
      if (ch === '\\' && i + 1 < len) {
        out.push(next);
        i += 1;
        continue;
      }
      const q = state === 'tsq' ? "'" : '"';
      if (ch === q && text[i + 1] === q && text[i + 2] === q) {
        out.push(q, q);
        i += 2;
        state = 'code';
        lastTokenChar = q;
      }
      continue;
    }

    if (state === 'regex') {
      out.push(ch);
      if (ch === '\\' && i + 1 < len) {
        out.push(next);
        i += 1;
        continue;
      }
      if (ch === '[') {
        inRegexClass = true;
      } else if (ch === ']' && inRegexClass) {
        inRegexClass = false;
      } else if ((ch === '/' && !inRegexClass) || ch === '\n') {
        state = 'code';
        inRegexClass = false;
        lastTokenChar = ch === '\n' ? '\n' : '/';
      }
      continue;
    }

    // state === 'code'
    if (isSlashLang && ch === '/' && next === '/' && (i === 0 || text[i - 1] !== ':')) {
      flushWord();
      out.push(' ');
      i += 1;
      while (i + 1 < len && text[i + 1] !== '\n') {
        i += 1;
      }
      continue;
    }

    if (isSlashLang && ch === '/' && next === '*') {
      flushWord();
      out.push(' ');
      i += 2;
      while (i < len) {
        if (text[i] === '*' && text[i + 1] === '/') {
          i += 1;
          break;
        }
        if (text[i] === '\n') {
          out.push('\n');
        }
        i += 1;
      }
      continue;
    }

    if (
      isHashLang &&
      ch === '#' &&
      (isPy || i === 0 || /[\s;(]/.test(text[i - 1]))
    ) {
      flushWord();
      out.push(' ');
      while (i + 1 < len && text[i + 1] !== '\n') {
        i += 1;
      }
      continue;
    }

    if (isJsTs && ch === '/') {
      flushWord();
      const canStartRegex =
        lastTokenChar === '' ||
        '=(,[!:;&|?{}~^+-*%<>\n'.includes(lastTokenChar) ||
        REGEX_PRECEDING_KW_RE.test(lastIdent);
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

    if (isPy && (ch === "'" || ch === '"') && next === ch && text[i + 2] === ch) {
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

function collectCodeCorpus(resolvedRoot, excludePaths = []) {
  const corpus = [];
  const visitedDirs = new Set();
  const excludeNorms = [...new Set((excludePaths || []).map(normalizeRel).filter(Boolean))];
  const isExcludedFromCorpus = (relPath) => {
    const norm = normalizeRel(relPath);
    if (!norm || excludeNorms.length === 0) return false;
    return excludeNorms.some((ex) => norm === ex || norm.startsWith(`${ex}/`));
  };

  function walk(dirAbs, depth) {
    if (depth > MAX_SUBDIR_DEPTH || visitedDirs.size >= MAX_WALK_DIRS) return;
    let dirLstat;
    try {
      dirLstat = fs.lstatSync(dirAbs);
    } catch {
      return;
    }
    if (dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) return;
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
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dirAbs, entry.name);
      let lst;
      try {
        lst = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;

      const rel = normalizeRel(path.relative(resolvedRoot, full));
      if (isExcludedFromCorpus(rel)) continue;

      if (lst.isDirectory()) {
        if (KIT_INFRA_DIRS.has(entry.name) || RUNTIME_ARTIFACT_DIRS.has(entry.name)) continue;
        if (entry.name.startsWith('.') && entry.name !== '.github') continue;
        walk(full, depth + 1);
        continue;
      }

      if (!lst.isFile()) continue;
      if (/\.mdx?$/i.test(entry.name)) continue;

      const lower = entry.name.toLowerCase();
      const isRootLauncher = depth === 0 && !entry.name.includes('.') && !lower.startsWith('.');
      const isCodeOrCfg =
        CODE_SCAN_EXT_RE.test(entry.name) ||
        CODE_SCAN_BASENAMES.has(lower) ||
        /^\.env\..+/i.test(lower);

      if (!isCodeOrCfg && !isRootLauncher) continue;

      const maxBytes = isRootLauncher && !isCodeOrCfg ? MAX_ROOT_LAUNCHER_BYTES : MAX_CODE_SCAN_BYTES;
      if (lst.size === 0 || lst.size > maxBytes) continue;

      let buf;
      try {
        buf = fs.readFileSync(full);
      } catch {
        continue;
      }
      if (!isTextBuffer(buf)) continue;

      const isExec = EXEC_CODE_EXT_RE.test(entry.name) || isRootLauncher;
      const rawText = buf.toString('utf8');
      corpus.push({
        rel,
        isExec,
        text: stripCodeComments(rawText, entry.name),
      });
    }
  }

  walk(resolvedRoot, 0);
  return corpus;
}

function buildFileRefRegexes(relPath, resolvedRoot = '') {
  const norm = normalizeRel(relPath);
  const variants = [norm];
  if (norm.includes('/')) {
    variants.push(norm.replace(/\//g, '\\'));
    variants.push(norm.replace(/\//g, '\\\\'));
  }
  const preDelim = `(?:^|[\\s'"\`=:(,\\[{;])`;
  const pre = `${preDelim}(?:\\.\\/|\\.\\\\\\\\|\\.\\\\)?`;
  const post = `(?:$|[\\s'"\`),\\]};#?\\r\\n])`;

  const base = path.posix.basename(norm);
  const isGenericBasename = GENERIC_DOC_BASENAMES.has(base.toLowerCase());
  const isRootGeneric = !norm.includes('/') && isGenericBasename;

  const regexes = isRootGeneric
    ? variants.map((v) => new RegExp(`${preDelim}(?:\\.\\/|\\.\\\\\\\\|\\.\\\\)${escapeRegExp(v)}${post}`, 'u'))
    : variants.map((v) => new RegExp(`${pre}${escapeRegExp(v)}${post}`, 'u'));

  if (isRootGeneric) {
    if (resolvedRoot) {
      const normRoot = resolvedRoot.replace(/\\/g, '/').replace(/\/+$/, '');
      const rootVariants = [
        ...new Set([
          normRoot,
          normRoot.replace(/\//g, '\\'),
          normRoot.replace(/\//g, '\\\\'),
        ]),
      ].filter(Boolean);
      for (const rv of rootVariants) {
        const escapedRv = /^[A-Za-z]:/.test(rv)
          ? `[${rv[0].toUpperCase()}${rv[0].toLowerCase()}]:${escapeRegExp(rv.slice(2))}`
          : escapeRegExp(rv);
        for (const v of variants) {
          regexes.push(
            new RegExp(`${preDelim}(?:file:\\/\\/(?:localhost)?\\/?)?${escapedRv}(?:\\/|\\\\\\\\|\\\\)${escapeRegExp(v)}${post}`, 'u')
          );
        }
      }
      const repoBase = path.basename(resolvedRoot);
      if (repoBase && repoBase !== '.' && repoBase !== '/' && repoBase !== '\\') {
        for (const v of variants) {
          regexes.push(
            new RegExp(`${pre}${escapeRegExp(repoBase)}(?:\\/|\\\\\\\\|\\\\)${escapeRegExp(v)}${post}`, 'u')
          );
        }
      }
    }
  } else {
    const absPrefix = `(?:(?:file:\\/\\/(?:localhost)?)?\\/(?!\\/)(?:[^\\s'"\`]+(?:\\/|\\\\\\\\|\\\\))?|(?:file:\\/\\/(?:localhost)?\\/?)?[A-Za-z]:(?:\\/|\\\\\\\\|\\\\)(?:[^\\s'"\`]+(?:\\/|\\\\\\\\|\\\\))?)`;
    for (const v of variants) {
      regexes.push(new RegExp(`${preDelim}${absPrefix}${escapeRegExp(v)}${post}`, 'u'));
    }
  }

  if (
    !isGenericBasename &&
    (base.length >= 5 || /\p{Script=Han}/u.test(base))
  ) {
    regexes.push(new RegExp(`['"\`]${escapeRegExp(base)}['"\`]`, 'u'));
  }
  return regexes;
}

function buildDirRefRegexes(dirRel) {
  const norm = normalizeRel(dirRel);
  if (!norm) return [];
  const preDelim = `(?:^|[\\s'"\`=:(,\\[{;])`;
  const post = `(?:$|[\\s'"\`),\\]};#?\\r\\n])`;
  if (norm.includes('/')) {
    const variants = [
      norm,
      norm.replace(/\//g, '\\'),
      norm.replace(/\//g, '\\\\'),
    ];
    const list = variants.map((v) => ({
      regex: new RegExp(
        `${preDelim}(?:\\.\\/|\\.\\\\\\\\|\\.\\\\)?${escapeRegExp(v)}(?:\\/|\\\\\\\\|\\\\)?${post}`,
        'u'
      ),
      execOnly: false,
    }));
    for (const v of variants) {
      list.push({
        regex: new RegExp(
          `(?<![:A-Za-z0-9_/-])(?:\\.\\/|\\.\\\\\\\\|\\.\\\\|\\.\\.\\/|\\.\\.\\\\\\\\|\\.\\.\\\\)?${escapeRegExp(v)}(?:\\/|\\\\\\\\|\\\\)(?:[^\\r\\n'"\`]*?(?:\\$\\{|\\{|\\*)|[^\\r\\n'"\`]*['"\`]\\s*\\+)`,
          'u'
        ),
        execOnly: true,
      });
      list.push({
        regex: new RegExp(
          `['"\`](?:\\.\\/|\\.\\\\\\\\|\\.\\\\)?${escapeRegExp(v)}(?:\\/|\\\\\\\\|\\\\)[^\\r\\n'"\`]*\\*[^\\r\\n'"\`]*['"\`]`,
          'u'
        ),
        execOnly: false,
      });
    }
    return list;
  }
  const esc = escapeRegExp(norm);
  return [
    {
      regex: new RegExp(
        `${preDelim}(?:(?:\\.\\/|\\.\\\\\\\\|\\.\\\\)${esc}(?:\\/|\\\\\\\\|\\\\)?|${esc}(?:\\/|\\\\\\\\|\\\\))${post}`,
        'u'
      ),
      execOnly: false,
    },
    {
      regex: new RegExp(
        `(?:path(?:\\.(?:posix|win32))?\\.(?:join|resolve|relative)|os\\.path\\.join|filepath\\.Join|File\\.join|(?:pathlib\\.)?(?:Pure)?Path|os\\.(?:listdir|scandir|walk|stat|ReadDir|Stat)|fs(?:\\.promises)?\\.(?:readFile(?:Sync)?|readdir(?:Sync)?|existsSync|stat(?:Sync)?|lstat(?:Sync)?|access(?:Sync)?|open(?:Sync)?)|glob(?:Sync)?|iglob|scandir|listdir|readdir|open|serveStatic|express\\.static|StaticFiles|send_from_directory)\\s*\\((?:[^()\\r\\n]|\\([^()\\r\\n]*\\)){0,200}['"\`]${esc}['"\`]`,
        'u'
      ),
      execOnly: true,
    },
    {
      regex: new RegExp(
        `(?:^|[\\s,{;])(?:(?:const|let|var|export)\\s+)?(?:[A-Za-z0-9_]{0,48}(?:_dir|_DIR|_path|_PATH|_root|_ROOT|_folder|_FOLDER)|[a-z][A-Za-z0-9]{0,48}(?:Dir|Path|Root|Folder)|dir|DIR)\\s*[:=]\\s*['"\`]${esc}['"\`]`,
        'u'
      ),
      execOnly: true,
    },
    {
      regex: new RegExp(
        `(?<![:A-Za-z0-9_/-])(?:\\.\\/|\\.\\\\\\\\|\\.\\\\|\\.\\.\\/|\\.\\.\\\\\\\\|\\.\\.\\\\)?${esc}(?:\\/|\\\\\\\\|\\\\)(?:[^\\r\\n'"\`]*?(?:\\$\\{|\\{|\\*)|[^\\r\\n'"\`]*['"\`]\\s*\\+)`,
        'u'
      ),
      execOnly: true,
    },
    {
      regex: new RegExp(
        `(?:\\$\\{[^}\\r\\n]+\\}|\\{[^}\\r\\n]+\\})(?:\\/|\\\\\\\\|\\\\)${esc}(?:\\/|\\\\\\\\|\\\\|$|['"\`\\s])`,
        'u'
      ),
      execOnly: true,
    },
    {
      regex: new RegExp(
        `['"\`](?:\\.\\.\\/|\\.\\.\\\\\\\\|\\.\\.\\\\)+${esc}(?:\\/|\\\\\\\\|\\\\)?['"\`]`,
        'u'
      ),
      execOnly: true,
    },
    {
      regex: new RegExp(
        `(?:^|[\\r\\n])\\s*(?:COPY|ADD)\\s+(?:--[^\\s]+\\s+)*${esc}(?:[\\s/\\\\]|$)`,
        'u'
      ),
      execOnly: false,
    },
    {
      regex: new RegExp(
        `(?:docs_dir|doc_dir|docsDir|docDir|documentation_dir)\\s*[:=]\\s*['"]?${esc}['"]?`,
        'u'
      ),
      execOnly: false,
    },
    {
      regex: new RegExp(
        `['"\`](?:\\.\\/|\\.\\\\\\\\|\\.\\\\)?${esc}(?:\\/|\\\\\\\\|\\\\)[^\\r\\n'"\`]*\\*[^\\r\\n'"\`]*['"\`]`,
        'u'
      ),
      execOnly: false,
    },
  ];
}

function findReferencingFiles(regexes, corpus, execOnly = false) {
  const hits = [];
  for (const doc of corpus) {
    for (const entry of regexes) {
      const re = entry instanceof RegExp ? entry : entry.regex;
      const requireExec = entry instanceof RegExp ? execOnly : Boolean(execOnly || entry.execOnly);
      if (requireExec && !doc.isExec) continue;
      if (re.test(doc.text)) {
        hits.push(doc.rel);
        break;
      }
    }
  }
  return [...new Set(hits)].sort((a, b) => a.localeCompare(b));
}

function scanTopSubdir(topDirAbs, resolvedRoot, symlinks, runtimeArtifactDirs) {
  const allFiles = [];
  const mdFiles = [];
  const codeFiles = [];
  const truthFiles = [];
  const subdirRuleFiles = [];
  const subDirNodeMap = new Map();
  const visitedDirs = new Set();

  function walk(dirAbs, depth) {
    if (depth > MAX_SUBDIR_DEPTH || visitedDirs.size >= MAX_WALK_DIRS) return;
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

    const dirRel = normalizeRel(path.relative(resolvedRoot, dirAbs));
    if (!subDirNodeMap.has(dirRel)) {
      subDirNodeMap.set(dirRel, {
        rel: dirRel,
        depth,
        fileCount: 0,
        mdCount: 0,
        codeCount: 0,
        truthCount: 0,
      });
    }

    let entries = [];
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }

    for (const entry of entries) {
      const full = path.join(dirAbs, entry.name);
      const rel = normalizeRel(path.relative(resolvedRoot, full));
      let lst;
      try {
        lst = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (entry.isSymbolicLink() || lst.isSymbolicLink()) {
        symlinks.push(inspectSymlink(full, rel));
        continue;
      }

      if (lst.isDirectory()) {
        if (KIT_INFRA_DIRS.has(entry.name)) continue;
        if (RUNTIME_ARTIFACT_DIRS.has(entry.name)) {
          runtimeArtifactDirs.push({
            path: rel,
            reason: `运行产物/环境目录 (${entry.name})`,
          });
          continue;
        }
        if (entry.name.startsWith('.')) continue;
        walk(full, depth + 1);
        continue;
      }

      if (!lst.isFile()) continue;

      const lower = entry.name.toLowerCase();
      const ruleMeta = SUBDIR_CONFLICT_RULE_MAP.get(lower);
      if (ruleMeta) {
        subdirRuleFiles.push({
          rel,
          parentRel: dirRel,
          kind: ruleMeta.kind,
          baseReason: ruleMeta.reason,
        });
      }

      const fileRec = {
        rel,
        name: entry.name,
        parentRel: dirRel,
        bytes: lst.size,
      };
      allFiles.push(fileRec);

      const isCode = isCodeFileName(entry.name);
      const isTruth = isTruthFileName(entry.name);
      const isMd = /\.mdx?$/i.test(entry.name) && !ruleMeta;

      if (isCode) codeFiles.push(fileRec);
      if (isTruth) truthFiles.push(fileRec);
      if (isMd) mdFiles.push(fileRec);

      // Propagate stats up to ancestor subdirs inside this topDir
      let cur = dirRel;
      while (cur && subDirNodeMap.has(cur)) {
        const node = subDirNodeMap.get(cur);
        node.fileCount += 1;
        if (isMd) node.mdCount += 1;
        if (isCode) node.codeCount += 1;
        if (isTruth) node.truthCount += 1;
        const slashIdx = cur.lastIndexOf('/');
        cur = slashIdx > 0 ? cur.slice(0, slashIdx) : '';
      }
    }
  }

  walk(topDirAbs, 1);

  return {
    allFiles,
    mdFiles,
    codeFiles,
    truthFiles,
    subdirRuleFiles,
    subDirNodeMap,
  };
}

export function scanLegacy(targetDir, options = {}) {
  const resolvedRoot = path.resolve(targetDir || process.cwd());
  let rootStat;
  try {
    rootStat = fs.lstatSync(resolvedRoot);
  } catch {
    throw new Error(`目标目录不存在: ${resolvedRoot}`);
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`目标路径不是目录: ${resolvedRoot}`);
  }

  const recommendedMode = detectArchiveMode(resolvedRoot);
  const mode = options.mode || recommendedMode;
  const ignoreRefsFrom = Array.isArray(options.ignoreRefsFrom)
    ? options.ignoreRefsFrom.map(normalizeRel).filter(Boolean)
    : [];

  const conflictRules = [];
  const legacyDocs = [];
  const pureDocDirs = [];
  const retiredCandidates = [];
  const runtimeArtifactDirs = [];
  const symlinks = [];
  const extraPureDocFiles = [];

  let rootAgentsContent = '';
  try {
    const agentsAbs = path.join(resolvedRoot, 'AGENTS.md');
    const agentsLst = fs.lstatSync(agentsAbs);
    if (!agentsLst.isSymbolicLink() && agentsLst.isFile()) {
      rootAgentsContent = fs.readFileSync(agentsAbs, 'utf8');
    }
  } catch {
    rootAgentsContent = '';
  }

  const rootEntries = fs
    .readdirSync(resolvedRoot, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));

  // Check .cursor/rules/*.mdc and .github legacy instructions
  const cursorRulesDir = path.join(resolvedRoot, '.cursor', 'rules');
  try {
    const crLst = fs.lstatSync(cursorRulesDir);
    if (!crLst.isSymbolicLink() && crLst.isDirectory()) {
      const ruleEntries = fs
        .readdirSync(cursorRulesDir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const re of ruleEntries) {
        const full = path.join(cursorRulesDir, re.name);
        const rel = normalizeRel(path.relative(resolvedRoot, full));
        let lst;
        try {
          lst = fs.lstatSync(full);
        } catch {
          continue;
        }
        if (re.isSymbolicLink() || lst.isSymbolicLink()) {
          symlinks.push(inspectSymlink(full, rel));
          continue;
        }
        if (lst.isFile() && /\.mdc$/i.test(re.name) && re.name !== 'dev-coach.mdc' && re.name !== 'qa-coach.mdc') {
          conflictRules.push({
            path: rel,
            kind: 'legacy-rule',
            reason: '非 Dev Coach 的历史 Cursor 规则',
            activeContext: true,
            referencedByCode: false,
            referencedFrom: [],
          });
        }
      }
    }
  } catch {
    // ignore missing .cursor/rules
  }

  const copilotPath = path.join(resolvedRoot, '.github', `${COPILOT_WORD}-instructions.md`);
  try {
    const cpLst = fs.lstatSync(copilotPath);
    const cpRel = `.github/${COPILOT_WORD}-instructions.md`;
    if (cpLst.isSymbolicLink()) {
      symlinks.push(inspectSymlink(copilotPath, cpRel));
    } else if (cpLst.isFile()) {
      conflictRules.push({
        path: cpRel,
        kind: 'legacy-rule',
        reason: '其他 AI 助手遗留规则文件',
        activeContext: false,
        referencedByCode: false,
        referencedFrom: [],
      });
    }
  } catch {
    // ignore missing
  }

  for (const entry of rootEntries) {
    const full = path.join(resolvedRoot, entry.name);
    let lst;
    try {
      lst = fs.lstatSync(full);
    } catch {
      continue;
    }

    if (entry.isSymbolicLink() || lst.isSymbolicLink()) {
      symlinks.push(inspectSymlink(full, entry.name));
      continue;
    }

    if (lst.isDirectory()) {
      if (KIT_INFRA_DIRS.has(entry.name)) continue;
      if (RUNTIME_ARTIFACT_DIRS.has(entry.name)) {
        runtimeArtifactDirs.push({
          path: entry.name,
          reason: `运行产物/环境目录 (${entry.name})`,
        });
        continue;
      }
      if (entry.name.startsWith('.')) continue;

      const sub = scanTopSubdir(full, resolvedRoot, symlinks, runtimeArtifactDirs);

      for (const r of sub.subdirRuleFiles) {
        const parentNode = sub.subDirNodeMap.get(r.parentRel);
        const mentionedInRootAgents =
          rootAgentsContent.length > 0 && rootAgentsContent.includes(r.rel);
        const activeContext = Boolean((parentNode && parentNode.codeCount > 0) || mentionedInRootAgents);
        conflictRules.push({
          path: r.rel,
          kind: r.kind,
          reason: activeContext
            ? `${r.baseReason}（所在目录含活跃代码或被根 AGENTS.md 引用）`
            : r.baseReason,
          activeContext,
          referencedByCode: false,
          referencedFrom: [],
        });
      }

      if (sub.codeFiles.length > 0) {
        // Active code directory: never classify as pureDocDir.
        // Surface doc-only retired sub-directories inside mixed workspaces (e.g. 任务工作区/临时任务/).
        for (const node of sub.subDirNodeMap.values()) {
          if (node.depth === 1) continue;
          const baseName = path.posix.basename(node.rel);
          if (
            node.codeCount === 0 &&
            node.truthCount === 0 &&
            node.fileCount > 0 &&
            RETIRED_HINT_RE.test(baseName)
          ) {
            // Only surface highest ancestor retired subdir (skip descendants of already-added retired subdir)
            const hasRetiredAncestor = retiredCandidates.some((c) => node.rel.startsWith(`${c.path}/`));
            if (!hasRetiredAncestor) {
              retiredCandidates.push({
                path: node.rel,
                fileCount: node.fileCount,
                reason: '混合工作区下的无代码疑似退役子目录',
                referencedByCode: false,
                referencedFrom: [],
              });
            }
          }
        }
        continue;
      }

      if (sub.truthFiles.length === 0 && sub.mdFiles.length >= 1) {
        if (isDocDirName(entry.name)) {
          pureDocDirs.push({
            path: entry.name,
            fileCount: sub.allFiles.length,
            mdCount: sub.mdFiles.length,
            referencedFileCount: 0,
            referencedByCode: false,
            referencedFrom: [],
          });
          const mdSet = new Set(sub.mdFiles.map((f) => f.rel));
          const ruleSet = new Set(sub.subdirRuleFiles.map((r) => r.rel));
          for (const f of sub.mdFiles) {
            legacyDocs.push({
              path: f.rel,
              kind: 'doc-dir-file',
              bytes: f.bytes,
              parentDocDir: entry.name,
              referencedByCode: false,
              referencedFrom: [],
            });
          }
          for (const f of sub.allFiles) {
            if (!mdSet.has(f.rel) && !ruleSet.has(f.rel)) {
              extraPureDocFiles.push({
                path: f.rel,
                kind: 'doc-dir-asset',
                bytes: f.bytes,
                parentDocDir: entry.name,
                referencedByCode: false,
                referencedFrom: [],
              });
            }
          }
        } else if (RETIRED_HINT_RE.test(entry.name)) {
          retiredCandidates.push({
            path: entry.name,
            fileCount: sub.allFiles.length,
            reason: '疑似退役目录（不含代码与真相源，名称匹配历史/调整/临时特征）',
            referencedByCode: false,
            referencedFrom: [],
          });
        } else if (sub.allFiles.length === sub.mdFiles.length) {
          retiredCandidates.push({
            path: entry.name,
            fileCount: sub.allFiles.length,
            reason: '仅含 Markdown 文档的非代码目录',
            referencedByCode: false,
            referencedFrom: [],
          });
        }
      } else if (sub.truthFiles.length > 0 && sub.mdFiles.length >= 1 && isDocDirName(entry.name)) {
        // E.g. 数据库说明/ containing init.sql + *.md: keep truthFiles in place, surface *.md in legacyDocs
        for (const f of sub.mdFiles) {
          legacyDocs.push({
            path: f.rel,
            kind: 'doc-dir-file',
            bytes: f.bytes,
            parentDocDir: entry.name,
            referencedByCode: false,
            referencedFrom: [],
          });
        }
      } else if (sub.truthFiles.length === 0 && sub.mdFiles.length === 0 && sub.allFiles.length > 0) {
        if (RETIRED_HINT_RE.test(entry.name)) {
          retiredCandidates.push({
            path: entry.name,
            fileCount: sub.allFiles.length,
            reason: '疑似退役目录（不含源码与真相源）',
            referencedByCode: false,
            referencedFrom: [],
          });
        }
      }
      continue;
    }

    if (!lst.isFile()) continue;

    const lower = entry.name.toLowerCase();
    const rootRule = ROOT_CONFLICT_RULE_MAP.get(lower);
    if (rootRule) {
      conflictRules.push({
        path: entry.name,
        kind: rootRule.kind,
        reason: rootRule.reason,
        activeContext: false,
        referencedByCode: false,
        referencedFrom: [],
      });
      continue;
    }

    if (/\.mdx?$/i.test(entry.name) && !SKIP_ROOT_META_RE.test(entry.name)) {
      const isReadme = /^readme(?:\.[a-z0-9_-]+)?\.mdx?$/i.test(entry.name);
      legacyDocs.push({
        path: entry.name,
        kind: isReadme ? 'root-readme' : 'root-doc',
        bytes: lst.size,
        referencedByCode: false,
        referencedFrom: [],
      });
    }
  }

  // Hardcoded code reference scan
  const corpus = collectCodeCorpus(resolvedRoot, ignoreRefsFrom);
  const protectedByReference = [];
  const protectedSeen = new Set();

  const addProtected = (itemPath, kind, referencedFrom) => {
    if (protectedSeen.has(itemPath)) return;
    protectedSeen.add(itemPath);
    protectedByReference.push({
      path: itemPath,
      kind,
      referencedFrom,
    });
  };

  for (const dirItem of pureDocDirs) {
    const refs = findReferencingFiles(buildDirRefRegexes(dirItem.path), corpus, false);
    if (refs.length > 0) {
      dirItem.referencedByCode = true;
      dirItem.referencedFrom = refs;
      addProtected(dirItem.path, 'pure-doc-dir', refs);
    }
  }

  for (const retItem of retiredCandidates) {
    const refs = findReferencingFiles(buildDirRefRegexes(retItem.path), corpus, false);
    if (refs.length > 0) {
      retItem.referencedByCode = true;
      retItem.referencedFrom = refs;
      addProtected(retItem.path, 'retired-candidate', refs);
    }
  }

  const protectedDirMap = new Map();
  for (const d of pureDocDirs) {
    if (d.referencedByCode) protectedDirMap.set(d.path, d.referencedFrom);
  }

  const subdirRefCache = new Map();
  const getParentDocSubdirRefs = (item) => {
    if (!item.parentDocDir) return [];
    const subRefs = [];
    let curSubdir = path.posix.dirname(item.path);
    while (
      curSubdir &&
      curSubdir !== '.' &&
      curSubdir !== item.parentDocDir &&
      curSubdir.startsWith(`${item.parentDocDir}/`)
    ) {
      let cached = subdirRefCache.get(curSubdir);
      if (!cached) {
        cached = findReferencingFiles(buildDirRefRegexes(curSubdir), corpus, false);
        subdirRefCache.set(curSubdir, cached);
      }
      if (cached.length > 0) subRefs.push(...cached);
      curSubdir = path.posix.dirname(curSubdir);
    }
    return subRefs;
  };

  for (const ruleItem of conflictRules) {
    const refs = findReferencingFiles(buildFileRefRegexes(ruleItem.path, resolvedRoot), corpus, false);
    if (refs.length > 0) {
      ruleItem.referencedByCode = true;
      ruleItem.referencedFrom = refs;
      addProtected(ruleItem.path, ruleItem.kind, refs);
    }
  }

  for (const docItem of legacyDocs) {
    const directRefs = findReferencingFiles(buildFileRefRegexes(docItem.path, resolvedRoot), corpus, false);
    const dirRefs = docItem.parentDocDir && protectedDirMap.has(docItem.parentDocDir)
      ? protectedDirMap.get(docItem.parentDocDir)
      : [];
    const subdirRefs = getParentDocSubdirRefs(docItem);
    const mergedRefs = [...new Set([...directRefs, ...dirRefs, ...subdirRefs])].sort((a, b) => a.localeCompare(b));
    if (mergedRefs.length > 0) {
      docItem.referencedByCode = true;
      docItem.referencedFrom = mergedRefs;
      addProtected(docItem.path, docItem.kind, mergedRefs);
    }
  }

  for (const extraItem of extraPureDocFiles) {
    const directRefs = findReferencingFiles(buildFileRefRegexes(extraItem.path, resolvedRoot), corpus, false);
    const dirRefs = extraItem.parentDocDir && protectedDirMap.has(extraItem.parentDocDir)
      ? protectedDirMap.get(extraItem.parentDocDir)
      : [];
    const subdirRefs = getParentDocSubdirRefs(extraItem);
    const mergedRefs = [...new Set([...directRefs, ...dirRefs, ...subdirRefs])].sort((a, b) => a.localeCompare(b));
    if (mergedRefs.length > 0) {
      extraItem.referencedByCode = true;
      extraItem.referencedFrom = mergedRefs;
      addProtected(extraItem.path, extraItem.kind, mergedRefs);
    }
  }

  // Update referencedFileCount on pureDocDirs
  const pureDocDirLookup = new Map(pureDocDirs.map((d) => [d.path, d]));
  for (const docItem of legacyDocs) {
    if (docItem.parentDocDir && docItem.referencedByCode && pureDocDirLookup.has(docItem.parentDocDir)) {
      pureDocDirLookup.get(docItem.parentDocDir).referencedFileCount += 1;
    }
  }
  for (const extraItem of extraPureDocFiles) {
    if (extraItem.parentDocDir && extraItem.referencedByCode && pureDocDirLookup.has(extraItem.parentDocDir)) {
      pureDocDirLookup.get(extraItem.parentDocDir).referencedFileCount += 1;
    }
  }

  // Deduplicate and sort outputs deterministically
  const sortByPath = (a, b) => a.path.localeCompare(b.path);
  conflictRules.sort(sortByPath);
  legacyDocs.sort(sortByPath);
  pureDocDirs.sort(sortByPath);
  retiredCandidates.sort(sortByPath);
  runtimeArtifactDirs.sort(sortByPath);
  protectedByReference.sort(sortByPath);
  symlinks.sort(sortByPath);

  const archivableRules = conflictRules.filter((r) => !r.referencedByCode).length;
  const archivableDocs = legacyDocs.filter((d) => !d.referencedByCode).length;
  const archivableExtra = extraPureDocFiles.filter((f) => !f.referencedByCode).length;

  return {
    ok: true,
    target: resolvedRoot,
    mode,
    recommendedMode,
    conflictRules: conflictRules.map((r) => ({
      path: r.path,
      kind: r.kind,
      reason: r.reason,
      activeContext: r.activeContext,
      referencedByCode: r.referencedByCode,
      referencedFrom: r.referencedFrom,
    })),
    legacyDocs: legacyDocs.map((d) => ({
      path: d.path,
      kind: d.kind,
      bytes: d.bytes,
      referencedByCode: d.referencedByCode,
      referencedFrom: d.referencedFrom,
    })),
    pureDocDirs,
    retiredCandidates,
    runtimeArtifactDirs,
    protectedByReference,
    symlinks,
    summary: {
      conflictRulesCount: conflictRules.length,
      legacyDocsCount: legacyDocs.length,
      pureDocDirsCount: pureDocDirs.length,
      retiredCandidatesCount: retiredCandidates.length,
      runtimeArtifactDirsCount: runtimeArtifactDirs.length,
      symlinksCount: symlinks.length,
      brokenSymlinksCount: symlinks.filter((s) => s.broken).length,
      archivableCount: archivableRules + archivableDocs + archivableExtra,
      protectedCount: protectedByReference.length,
    },
    _extraPureDocFiles: extraPureDocFiles,
  };
}

function stripInternalScanFields(scan) {
  const { _extraPureDocFiles, ...pub } = scan;
  return pub;
}

function tryGitCmd(cwd, args) {
  const res = tryGit(cwd, args);
  return res.ok ? res : { ok: false, out: res.stdout || '', stderr: res.stderr };
}

function ensureArchiveGitExcluded(resolvedRoot) {
  const gitRes = tryGitCmd(resolvedRoot, ['rev-parse', '--git-path', 'info/exclude']);
  let excludePath = null;
  if (gitRes.ok && gitRes.out) {
    excludePath = path.isAbsolute(gitRes.out)
      ? gitRes.out
      : path.join(resolvedRoot, gitRes.out);
  } else if (fs.existsSync(path.join(resolvedRoot, '.git'))) {
    excludePath = path.join(resolvedRoot, '.git', 'info', 'exclude');
  }
  if (!excludePath) return false;

  try {
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    let existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    const lines = existing.split(/\r?\n/).map((line) => line.trim());
    const rule = '.dev-coach/legacy-archive/';
    if (!lines.includes('.dev-coach/') && !lines.includes(rule)) {
      const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
      existing = `${existing}${prefix}${rule}\n`;
      fs.writeFileSync(excludePath, existing, 'utf8');
    }
    return true;
  } catch (err) {
    if (isReadonlyGitError(err)) {
      return false;
    }
    throw err;
  }
}

function createPreArchiveCheckpoint(resolvedRoot) {
  const inside = tryGitCmd(resolvedRoot, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok) {
    if (/dubious ownership/i.test(inside.stderr)) {
      return { checkpointStatus: 'skipped_dubious_ownership', checkpointTag: null, checkpointError: null };
    }
    return { checkpointStatus: 'skipped_non_git', checkpointTag: null, checkpointError: null };
  }
  if (inside.out.trim() !== 'true') {
    return { checkpointStatus: 'skipped_non_git', checkpointTag: null, checkpointError: null };
  }

  const localScript = path.join(resolvedRoot, '.dev-coach', 'scripts', 'checkpoint.mjs');
  const siblingScript = path.join(__dirname, 'checkpoint.mjs');
  const cpScript = fs.existsSync(localScript)
    ? localScript
    : fs.existsSync(siblingScript)
      ? siblingScript
      : null;

  if (!cpScript) {
    return { checkpointStatus: 'skipped_no_script', checkpointTag: null, checkpointError: null };
  }

  try {
    const raw = execFileSync(
      process.execPath,
      [cpScript, 'save', 'legacy-archive: 归档前保护检查点', '--json'],
      {
        cwd: resolvedRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    const parsed = JSON.parse(raw);
    return {
      checkpointStatus: 'created',
      checkpointTag: parsed.tag || parsed.id || null,
      checkpointError: null,
    };
  } catch (err) {
    let detail = err.stderr ? String(err.stderr).trim() : '';
    if (!detail && err.stdout) {
      const stdoutText = String(err.stdout).trim();
      try {
        const parsedErr = JSON.parse(stdoutText);
        detail = (parsedErr && parsedErr.error) ? parsedErr.error : stdoutText;
      } catch {
        detail = stdoutText;
      }
    }
    if (!detail) detail = err.message;
    return {
      checkpointStatus: 'failed',
      checkpointTag: null,
      checkpointError: detail,
    };
  }
}

function makeBatchId(archiveRoot) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const base =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
    `T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
  if (!fs.existsSync(path.join(archiveRoot, base))) return base;
  let seq = 1;
  while (fs.existsSync(path.join(archiveRoot, `${base}-${seq}`))) {
    seq += 1;
  }
  return `${base}-${seq}`;
}

function isSkippedPath(relPath, skipList) {
  const norm = normalizeRel(relPath);
  for (const s of skipList) {
    const clean = normalizeRel(s);
    if (!clean) continue;
    if (norm === clean || norm.startsWith(`${clean}/`)) return true;
  }
  return false;
}

function isSafeRelativeTarget(relPath) {
  if (!relPath || typeof relPath !== 'string') return false;
  if (relPath.includes('\0')) return false;
  if (relPath.includes(':')) return false;
  if (relPath.startsWith('/') || relPath.startsWith('\\')) return false;
  if (path.isAbsolute(relPath)) return false;
  const rawSegs = relPath.replace(/\\/g, '/').split('/');
  if (rawSegs.some((s) => s === '' || s === '.' || s === '..')) return false;
  const norm = normalizeRel(relPath);
  if (!norm) return false;
  const segs = norm.split('/');
  return !segs.some((s) => s === '' || s === '.' || s === '..');
}

function isInsideDir(targetAbs, parentAbs) {
  const t = process.platform === 'win32' ? path.resolve(targetAbs).toLowerCase() : path.resolve(targetAbs);
  const p = process.platform === 'win32' ? path.resolve(parentAbs).toLowerCase() : path.resolve(parentAbs);
  return t !== p && t.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

function collectFilesInRetiredDir(dirAbs, resolvedRoot, corpus, referencedRetiredSet = new Set()) {
  const out = [];
  const visited = new Set();

  function walk(curAbs, depth) {
    if (depth > MAX_SUBDIR_DEPTH || visited.size >= MAX_WALK_DIRS) return;
    let lst;
    try {
      lst = fs.lstatSync(curAbs);
    } catch {
      return;
    }
    if (lst.isSymbolicLink() || !lst.isDirectory()) return;
    const key = realDirKey(curAbs);
    if (!key || visited.has(key)) return;
    visited.add(key);

    let entries = [];
    try {
      entries = fs.readdirSync(curAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(curAbs, entry.name);
      const rel = normalizeRel(path.relative(resolvedRoot, full));
      let elst;
      try {
        elst = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (entry.isSymbolicLink() || elst.isSymbolicLink()) continue;
      if (elst.isDirectory()) {
        if (KIT_INFRA_DIRS.has(entry.name) || RUNTIME_ARTIFACT_DIRS.has(entry.name) || entry.name.startsWith('.')) {
          continue;
        }
        if (
          referencedRetiredSet.has(rel) ||
          findReferencingFiles(buildDirRefRegexes(rel), corpus, false).length > 0
        ) {
          continue;
        }
        walk(full, depth + 1);
        continue;
      }
      if (!elst.isFile()) continue;
      const refs = findReferencingFiles(buildFileRefRegexes(rel, resolvedRoot), corpus, false);
      if (refs.length === 0) {
        out.push({ originalPath: rel, category: 'retired' });
      }
    }
  }

  walk(dirAbs, 0);
  return out;
}

function assertSafeArchiveRoot(resolvedRoot) {
  let realRoot;
  try {
    realRoot = fs.realpathSync(resolvedRoot);
  } catch {
    throw new Error(`无法解析目标仓库真实路径: ${resolvedRoot}`);
  }

  for (const rel of ['.dev-coach', '.dev-coach/legacy-archive']) {
    const dirAbs = path.join(resolvedRoot, ...rel.split('/'));
    let lst;
    try {
      lst = fs.lstatSync(dirAbs);
    } catch (err) {
      if (err && err.code === 'ENOENT') break;
      throw new Error(`无法检查归档目录状态: ${rel}`);
    }
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new Error(`归档目录包含非法符号链接或非目录: ${rel}`);
    }
    let realDir;
    try {
      realDir = fs.realpathSync(dirAbs);
    } catch {
      throw new Error(`无法解析归档目录真实路径: ${rel}`);
    }
    if (!isInsideDir(realDir, realRoot)) {
      throw new Error(`归档目录真实位置越界: ${rel}`);
    }
  }
}

function collectRemainingRegularFiles(dirAbs, resolvedRoot) {
  const files = [];
  function walk(curAbs) {
    let entries;
    try {
      entries = fs.readdirSync(curAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(curAbs, ent.name);
      let lst;
      try {
        lst = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;
      if (lst.isDirectory()) {
        walk(full);
      } else if (lst.isFile()) {
        files.push(normalizeRel(path.relative(resolvedRoot, full)));
      }
    }
  }
  walk(dirAbs);
  return files;
}

function computeRemainingDocDirs(resolvedRoot, pureDocDirs, scan = null) {
  const remainingDocDirs = [];
  const preservedDocDirs = [];

  const protectedFileSet = new Set();
  const protectedDirSet = new Set();
  if (scan) {
    for (const item of [
      ...(scan.legacyDocs || []),
      ...(scan._extraPureDocFiles || []),
      ...(scan.conflictRules || []),
    ]) {
      if (item && item.referencedByCode && item.path) {
        protectedFileSet.add(normalizeRel(item.path));
      }
    }
    for (const d of scan.pureDocDirs || []) {
      if (d && d.referencedByCode && d.path) {
        protectedDirSet.add(normalizeRel(d.path));
      }
    }
  }

  const isProtectedRel = (rel) => {
    const norm = normalizeRel(rel);
    if (protectedFileSet.has(norm)) return true;
    for (const pDir of protectedDirSet) {
      if (norm === pDir || norm.startsWith(`${pDir}/`)) return true;
    }
    return false;
  };

  for (const d of pureDocDirs || []) {
    const dirAbs = path.join(resolvedRoot, d.path);
    try {
      const lst = fs.lstatSync(dirAbs);
      if (!lst.isSymbolicLink() && lst.isDirectory()) {
        const remainingFiles = collectRemainingRegularFiles(dirAbs, resolvedRoot);
        const totalRemaining = remainingFiles.length;
        const unreferencedRemaining = remainingFiles.filter((rel) => !isProtectedRel(rel)).length;

        if (d.referencedByCode || (totalRemaining > 0 && unreferencedRemaining === 0)) {
          preservedDocDirs.push({
            path: d.path,
            remainingCount: totalRemaining,
            reason: d.referencedByCode ? 'dir-referenced' : 'files-referenced',
          });
        } else {
          const entries = fs.readdirSync(dirAbs);
          remainingDocDirs.push({
            path: d.path,
            remainingCount: totalRemaining > 0 ? totalRemaining : entries.length,
            unreferencedCount: unreferencedRemaining,
          });
        }
      }
    } catch {
      // already removed
    }
  }
  return { remainingDocDirs, preservedDocDirs };
}

export function archiveLegacy(targetDir, options = {}) {
  const resolvedRoot = path.resolve(targetDir || process.cwd());
  assertSafeArchiveRoot(resolvedRoot);
  const recommendedMode = detectArchiveMode(resolvedRoot);
  const mode = options.mode || recommendedMode;
  if (mode !== 'move' && mode !== 'copy') {
    throw new Error(`不支持的归档模式: ${mode}（仅支持 move 或 copy）`);
  }
  const downgradedFromRecommended = recommendedMode === 'move' && mode === 'copy';
  const warning = downgradedFromRecommended
    ? '当前项目为 managed 模式（自动推荐 move），但本次显式使用了 --mode copy，原路径旧文件未被移动整理；如需真正整理旧文件，请改用 --mode move。'
    : null;

  const skipList = (options.skip || []).map(normalizeRel).filter(Boolean);
  const includeRetired = (options.includeRetired || []).map(normalizeRel).filter(Boolean);
  const ignoreRefsFrom = includeRetired.filter((p) => p !== 'all' && p !== '*');
  const scan = scanLegacy(resolvedRoot, { mode, ignoreRefsFrom });

  const selectedMap = new Map();
  const addCandidate = (relPath, category) => {
    const norm = normalizeRel(relPath);
    if (!norm || selectedMap.has(norm)) return;
    selectedMap.set(norm, { originalPath: norm, category });
  };

  for (const r of scan.conflictRules) {
    if (!r.referencedByCode) addCandidate(r.path, 'conflict-rule');
  }
  for (const d of scan.legacyDocs) {
    if (!d.referencedByCode) addCandidate(d.path, 'legacy-doc');
  }
  for (const e of scan._extraPureDocFiles || []) {
    if (!e.referencedByCode) addCandidate(e.path, 'doc-dir-asset');
  }

  if (includeRetired.length > 0) {
    const corpus = collectCodeCorpus(resolvedRoot, ignoreRefsFrom);
    const referencedRetiredSet = new Set(
      scan.retiredCandidates.filter((c) => c.referencedByCode).map((c) => c.path)
    );
    for (const req of includeRetired) {
      if (req === 'all' || req === '*') {
        for (const c of scan.retiredCandidates) {
          if (c.referencedByCode) continue;
          const files = collectFilesInRetiredDir(
            path.join(resolvedRoot, c.path),
            resolvedRoot,
            corpus,
            referencedRetiredSet
          );
          for (const f of files) {
            addCandidate(f.originalPath, f.category);
          }
        }
        continue;
      }

      const exactCandidate = scan.retiredCandidates.find((c) => c.path === req);
      if (exactCandidate) {
        if (!exactCandidate.referencedByCode) {
          const files = collectFilesInRetiredDir(
            path.join(resolvedRoot, exactCandidate.path),
            resolvedRoot,
            corpus,
            referencedRetiredSet
          );
          for (const f of files) {
            addCandidate(f.originalPath, f.category);
          }
        }
        continue;
      }

      if (!isSafeRelativeTarget(req)) {
        throw new Error(`非法的 --include-retired 路径: ${req}`);
      }
      const segs = req.split('/');
      if (segs.some((s) => KIT_INFRA_DIRS.has(s) || RUNTIME_ARTIFACT_DIRS.has(s) || s.startsWith('.'))) {
        continue;
      }
      const reqAbs = path.resolve(resolvedRoot, req);
      if (!isInsideDir(reqAbs, resolvedRoot)) {
        throw new Error(`--include-retired 路径越界: ${req}`);
      }
      let reqLst;
      try {
        reqLst = fs.lstatSync(reqAbs);
      } catch {
        continue;
      }
      if (reqLst.isSymbolicLink() || isSkippedPath(req, skipList)) continue;
      if (reqLst.isDirectory()) {
        const dirRefs = findReferencingFiles(buildDirRefRegexes(req), corpus, false);
        if (dirRefs.length > 0) continue;
        const files = collectFilesInRetiredDir(reqAbs, resolvedRoot, corpus, referencedRetiredSet);
        for (const f of files) {
          addCandidate(f.originalPath, f.category);
        }
      } else if (reqLst.isFile()) {
        const fileRefs = findReferencingFiles(buildFileRefRegexes(req, resolvedRoot), corpus, false);
        if (fileRefs.length === 0) {
          addCandidate(req, 'retired');
        }
      }
    }
  }

  let skippedCount = 0;
  const selected = [];
  for (const item of selectedMap.values()) {
    if (isSkippedPath(item.originalPath, skipList)) {
      skippedCount += 1;
      continue;
    }
    const srcAbs = path.join(resolvedRoot, item.originalPath);
    let lst;
    try {
      lst = fs.lstatSync(srcAbs);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink() || !lst.isFile()) continue;
    selected.push({ ...item, srcAbs, bytes: lst.size });
  }
  selected.sort((a, b) => a.originalPath.localeCompare(b.originalPath));

  if (selected.length === 0) {
    const { remainingDocDirs, preservedDocDirs } = computeRemainingDocDirs(
      resolvedRoot,
      scan.pureDocDirs,
      scan
    );
    const zeroLeftoverDocDirs = remainingDocDirs.length === 0;
    return {
      ok: true,
      target: resolvedRoot,
      mode,
      recommendedMode,
      downgradedFromRecommended,
      ...(warning ? { warning } : {}),
      id: null,
      createdAt: null,
      checkpointTag: null,
      checkpointStatus: 'skipped_empty',
      excludedGitIgnore: false,
      fileCount: 0,
      archivedCount: 0,
      totalBytes: 0,
      skippedCount,
      protectedCount: scan.protectedByReference.length,
      removedEmptyDirs: [],
      remainingDocDirs,
      preservedDocDirs,
      zeroLeftoverDocDirs,
      manifestPath: null,
    };
  }

  const excludedGitIgnore = ensureArchiveGitExcluded(resolvedRoot);

  let checkpointTag = null;
  let checkpointStatus = mode === 'copy' ? 'skipped_copy_mode' : 'skipped_no_checkpoint';
  let checkpointError = null;
  if (mode === 'move' && !options.noCheckpoint) {
    const cpRes = createPreArchiveCheckpoint(resolvedRoot);
    checkpointStatus = cpRes.checkpointStatus;
    checkpointTag = cpRes.checkpointTag;
    checkpointError = cpRes.checkpointError;
  }

  const archiveRoot = path.join(resolvedRoot, '.dev-coach', 'legacy-archive');
  fs.mkdirSync(archiveRoot, { recursive: true });
  const id = makeBatchId(archiveRoot);
  const batchDir = path.join(archiveRoot, id);
  fs.mkdirSync(batchDir, { recursive: true });

  const manifestFiles = [];
  const candidateEmptyDirs = new Set();
  let totalBytes = 0;

  for (const item of selected) {
    const sha256 = sha256File(item.srcAbs);
    const destAbs = path.join(batchDir, item.originalPath);
    fs.mkdirSync(path.dirname(destAbs), { recursive: true });

    if (mode === 'copy') {
      fs.copyFileSync(item.srcAbs, destAbs);
      const destHash = sha256File(destAbs);
      if (destHash !== sha256) {
        throw new Error(`复制校验失败 (SHA-256 不一致): ${item.originalPath}`);
      }
    } else {
      try {
        fs.renameSync(item.srcAbs, destAbs);
      } catch (err) {
        if (err && (err.code === 'EXDEV' || err.code === 'EPERM')) {
          fs.copyFileSync(item.srcAbs, destAbs);
          const destHash = sha256File(destAbs);
          if (destHash !== sha256) {
            throw new Error(`跨卷移动校验失败 (SHA-256 不一致): ${item.originalPath}`);
          }
          fs.unlinkSync(item.srcAbs);
        } else {
          throw err;
        }
      }

      // Collect ancestor dirs between file parent and immediate child of resolvedRoot
      let curDir = path.dirname(item.srcAbs);
      while (curDir && curDir !== resolvedRoot && curDir.startsWith(resolvedRoot + path.sep)) {
        const relDir = normalizeRel(path.relative(resolvedRoot, curDir));
        const topSeg = relDir.split('/')[0];
        if (KIT_INFRA_DIRS.has(topSeg) || RUNTIME_ARTIFACT_DIRS.has(topSeg)) break;
        candidateEmptyDirs.add(curDir);
        curDir = path.dirname(curDir);
      }
    }

    totalBytes += item.bytes;
    manifestFiles.push({
      originalPath: item.originalPath,
      archivePath: normalizeRel(path.join('.dev-coach', 'legacy-archive', id, item.originalPath)),
      sha256,
      bytes: item.bytes,
      category: item.category,
    });
  }

  const removedEmptyDirs = [];
  if (mode === 'move' && candidateEmptyDirs.size > 0) {
    const sortedDirs = [...candidateEmptyDirs].sort((a, b) => {
      const da = a.split(path.sep).length;
      const db = b.split(path.sep).length;
      if (db !== da) return db - da;
      return b.length - a.length;
    });
    for (const dirAbs of sortedDirs) {
      let lst;
      try {
        lst = fs.lstatSync(dirAbs);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink() || !lst.isDirectory()) continue;
      try {
        if (fs.readdirSync(dirAbs).length === 0) {
          fs.rmdirSync(dirAbs);
          removedEmptyDirs.push(normalizeRel(path.relative(resolvedRoot, dirAbs)));
        }
      } catch {
        // skip if non-empty or inaccessible
      }
    }
  }

  const createdAt = new Date().toISOString();
  const manifest = {
    id,
    createdAt,
    mode,
    checkpointTag,
    checkpointStatus,
    ...(checkpointError ? { checkpointError } : {}),
    fileCount: manifestFiles.length,
    totalBytes,
    files: manifestFiles,
    removedEmptyDirs,
  };
  const manifestAbs = path.join(batchDir, 'manifest.json');
  fs.writeFileSync(manifestAbs, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const { remainingDocDirs, preservedDocDirs } = computeRemainingDocDirs(
    resolvedRoot,
    scan.pureDocDirs,
    scan
  );
  const zeroLeftoverDocDirs = remainingDocDirs.length === 0;

  return {
    ok: true,
    target: resolvedRoot,
    mode,
    recommendedMode,
    downgradedFromRecommended,
    ...(warning ? { warning } : {}),
    id,
    createdAt,
    checkpointTag,
    checkpointStatus,
    ...(checkpointError ? { checkpointError } : {}),
    excludedGitIgnore,
    fileCount: manifestFiles.length,
    archivedCount: manifestFiles.length,
    totalBytes,
    skippedCount,
    protectedCount: scan.protectedByReference.length,
    removedEmptyDirs,
    remainingDocDirs,
    preservedDocDirs,
    zeroLeftoverDocDirs,
    manifestPath: normalizeRel(path.relative(resolvedRoot, manifestAbs)),
  };
}

export function listArchives(targetDir) {
  const resolvedRoot = path.resolve(targetDir || process.cwd());
  const archiveRoot = path.join(resolvedRoot, '.dev-coach', 'legacy-archive');
  const batches = [];

  if (fs.existsSync(archiveRoot)) {
    let entries = [];
    try {
      entries = fs.readdirSync(archiveRoot, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      const batchDir = path.join(archiveRoot, entry.name);
      let lst;
      try {
        lst = fs.lstatSync(batchDir);
      } catch {
        continue;
      }
      if (entry.isSymbolicLink() || lst.isSymbolicLink() || !lst.isDirectory()) continue;
      const manifestAbs = path.join(batchDir, 'manifest.json');
      const manifest = readJsonSafe(manifestAbs);
      if (!manifest) continue;
      batches.push({
        id: manifest.id || entry.name,
        createdAt: manifest.createdAt || '',
        mode: manifest.mode || 'move',
        checkpointTag: manifest.checkpointTag || null,
        checkpointStatus: manifest.checkpointStatus || null,
        fileCount: Number.isFinite(manifest.fileCount)
          ? manifest.fileCount
          : Array.isArray(manifest.files)
            ? manifest.files.length
            : 0,
        totalBytes: Number.isFinite(manifest.totalBytes) ? manifest.totalBytes : 0,
        manifestPath: normalizeRel(path.relative(resolvedRoot, manifestAbs)),
      });
    }
  }

  batches.sort((a, b) => {
    const timeCmp = String(b.createdAt).localeCompare(String(a.createdAt));
    if (timeCmp !== 0) return timeCmp;
    return String(b.id).localeCompare(String(a.id));
  });

  return {
    ok: true,
    target: resolvedRoot,
    batches,
  };
}

export function restoreArchive(targetDir, options = {}) {
  const resolvedRoot = path.resolve(targetDir || process.cwd());
  const listed = listArchives(resolvedRoot);
  if (listed.batches.length === 0) {
    throw new Error('未找到任何历史归档批次（.dev-coach/legacy-archive/ 为空）');
  }

  const batch = options.id
    ? listed.batches.find((b) => b.id === options.id)
    : listed.batches[0];

  if (!batch) {
    throw new Error(`未找到指定归档批次: ${options.id}`);
  }

  const manifestAbs = path.resolve(resolvedRoot, batch.manifestPath);
  const batchDir = path.dirname(manifestAbs);

  let realRoot;
  try {
    realRoot = fs.realpathSync(resolvedRoot);
  } catch {
    throw new Error(`无法解析目标仓库真实路径: ${resolvedRoot}`);
  }

  const relBatchFromRoot = normalizeRel(path.relative(resolvedRoot, batchDir));
  if (!isSafeRelativeTarget(relBatchFromRoot) || !isInsideDir(batchDir, resolvedRoot)) {
    throw new Error(`归档批次目录越界: ${batch.manifestPath}`);
  }
  let curBatchCheck = resolvedRoot;
  for (const seg of relBatchFromRoot.split('/')) {
    curBatchCheck = path.join(curBatchCheck, seg);
    let segLst;
    try {
      segLst = fs.lstatSync(curBatchCheck);
    } catch {
      throw new Error(`归档批次目录不存在: ${batch.manifestPath}`);
    }
    if (segLst.isSymbolicLink() || !segLst.isDirectory()) {
      throw new Error(`归档批次目录包含非法符号链接或非目录: ${batch.manifestPath}`);
    }
  }

  let realBatchDir;
  try {
    realBatchDir = fs.realpathSync(batchDir);
  } catch {
    throw new Error(`无法解析归档批次目录真实路径: ${batch.manifestPath}`);
  }
  if (!isInsideDir(realBatchDir, realRoot)) {
    throw new Error(`归档批次目录真实位置越界: ${batch.manifestPath}`);
  }

  let manifestLst;
  try {
    manifestLst = fs.lstatSync(manifestAbs);
  } catch {
    throw new Error(`归档清单不存在: ${batch.manifestPath}`);
  }
  if (manifestLst.isSymbolicLink() || !manifestLst.isFile()) {
    throw new Error(`归档清单包含非法符号链接或非普通文件: ${batch.manifestPath}`);
  }
  let realManifestAbs;
  try {
    realManifestAbs = fs.realpathSync(manifestAbs);
  } catch {
    throw new Error(`无法解析归档清单真实路径: ${batch.manifestPath}`);
  }
  if (!isInsideDir(realManifestAbs, realBatchDir)) {
    throw new Error(`归档清单真实位置越界: ${batch.manifestPath}`);
  }

  const manifest = readJsonSafe(manifestAbs);
  if (!manifest || !Array.isArray(manifest.files)) {
    throw new Error(`归档清单无效或已损坏: ${batch.manifestPath}`);
  }

  const conflicts = [];
  const plan = [];

  for (const entry of manifest.files) {
    if (!entry || typeof entry !== 'object') {
      throw new Error('归档清单包含无效文件条目');
    }
    if (!isSafeRelativeTarget(entry.originalPath)) {
      throw new Error(`归档清单包含非法还原路径: ${entry.originalPath}`);
    }
    if (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(entry.sha256)) {
      throw new Error(`归档清单缺少或包含无效 SHA-256 校验值: ${entry.originalPath}`);
    }
    const expectedSha256 = entry.sha256.toLowerCase();
    const normOrig = normalizeRel(entry.originalPath);

    let archiveAbs;
    if (entry.archivePath !== undefined && entry.archivePath !== null) {
      if (typeof entry.archivePath !== 'string' || !isSafeRelativeTarget(entry.archivePath)) {
        throw new Error(`归档清单包含非法归档路径: ${entry.archivePath}`);
      }
      archiveAbs = path.resolve(resolvedRoot, entry.archivePath);
    } else {
      archiveAbs = path.resolve(batchDir, normOrig);
    }

    if (!isInsideDir(archiveAbs, batchDir)) {
      throw new Error(`归档源路径越界: ${entry.archivePath || normOrig}`);
    }

    const manifestKey = process.platform === 'win32' ? manifestAbs.toLowerCase() : manifestAbs;
    const archiveKey = process.platform === 'win32' ? archiveAbs.toLowerCase() : archiveAbs;
    if (archiveKey === manifestKey) {
      throw new Error(`归档源路径非法指向清单文件: ${entry.archivePath || normOrig}`);
    }

    const relFromBatch = normalizeRel(path.relative(batchDir, archiveAbs));
    if (!isSafeRelativeTarget(relFromBatch)) {
      throw new Error(`归档源路径相对批次目录非法: ${entry.archivePath || normOrig}`);
    }
    const archSegs = relFromBatch.split('/');
    let curArch = batchDir;
    let archLst;
    for (let i = 0; i < archSegs.length; i += 1) {
      curArch = path.join(curArch, archSegs[i]);
      let segLst;
      try {
        segLst = fs.lstatSync(curArch);
      } catch {
        throw new Error(`归档文件缺失: ${entry.archivePath || normOrig}`);
      }
      if (segLst.isSymbolicLink()) {
        throw new Error(`归档源路径包含非法符号链接: ${entry.archivePath || normOrig}`);
      }
      if (i < archSegs.length - 1) {
        if (!segLst.isDirectory()) {
          throw new Error(`归档源路径中间节点不是目录: ${entry.archivePath || normOrig}`);
        }
      } else {
        archLst = segLst;
      }
    }
    if (!archLst || !archLst.isFile()) {
      throw new Error(`归档文件不是普通文件: ${entry.archivePath || normOrig}`);
    }
    let realArchiveAbs;
    try {
      realArchiveAbs = fs.realpathSync(archiveAbs);
    } catch {
      throw new Error(`无法解析归档源文件真实路径: ${entry.archivePath || normOrig}`);
    }
    if (!isInsideDir(realArchiveAbs, realBatchDir)) {
      throw new Error(`归档源路径真实位置越界: ${entry.archivePath || normOrig}`);
    }

    const actualHash = sha256File(archiveAbs);
    if (actualHash !== expectedSha256) {
      throw new Error(`归档源文件 SHA-256 校验失败: ${normOrig}`);
    }

    const destAbs = path.join(resolvedRoot, normOrig);
    const resolvedDest = path.resolve(destAbs);
    if (!isInsideDir(resolvedDest, resolvedRoot)) {
      throw new Error(`归档路径越界: ${entry.originalPath}`);
    }

    const origSegs = normOrig.split('/');
    let curDestParent = resolvedRoot;
    let deepestExistingAncestor = resolvedRoot;
    for (let i = 0; i < origSegs.length - 1; i += 1) {
      curDestParent = path.join(curDestParent, origSegs[i]);
      let ancLst;
      try {
        ancLst = fs.lstatSync(curDestParent);
      } catch (err) {
        if (err && err.code === 'ENOENT') break;
        throw new Error(`无法检查还原目标父目录: ${entry.originalPath}`);
      }
      if (ancLst.isSymbolicLink() || !ancLst.isDirectory()) {
        throw new Error(`还原目标父目录包含非法符号链接或非目录: ${entry.originalPath}`);
      }
      deepestExistingAncestor = curDestParent;
    }

    let realAncestor;
    try {
      realAncestor = fs.realpathSync(deepestExistingAncestor);
    } catch {
      throw new Error(`无法解析还原目标父目录真实路径: ${entry.originalPath}`);
    }
    const normAnc = process.platform === 'win32' ? realAncestor.toLowerCase() : realAncestor;
    const normRealRoot = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
    if (normAnc !== normRealRoot && !isInsideDir(realAncestor, realRoot)) {
      throw new Error(`还原目标父目录真实位置越界: ${entry.originalPath}`);
    }

    let destExists = false;
    try {
      fs.lstatSync(destAbs);
      destExists = true;
    } catch {
      destExists = false;
    }
    if (destExists) {
      conflicts.push(normOrig);
    }

    plan.push({
      originalPath: normOrig,
      archiveAbs,
      destAbs,
      expectedSha256,
    });
  }

  if (conflicts.length > 0 && !options.force) {
    const preview = conflicts.slice(0, 5).join(', ');
    const more = conflicts.length > 5 ? ` 等共 ${conflicts.length} 项` : '';
    throw new Error(`还原中止：目标路径已存在冲突 (${preview}${more})，请使用 --force 覆盖`);
  }

  for (const item of plan) {
    fs.mkdirSync(path.dirname(item.destAbs), { recursive: true });
    if (options.force) {
      let existingLst = null;
      try {
        existingLst = fs.lstatSync(item.destAbs);
      } catch {
        existingLst = null;
      }
      if (existingLst) {
        if (existingLst.isSymbolicLink() || existingLst.isFile()) {
          fs.unlinkSync(item.destAbs);
        } else if (existingLst.isDirectory()) {
          fs.rmSync(item.destAbs, { recursive: true, force: true });
        }
      }
    }
    fs.copyFileSync(item.archiveAbs, item.destAbs);
    const restoredHash = sha256File(item.destAbs);
    if (restoredHash !== item.expectedSha256) {
      throw new Error(`还原后 SHA-256 校验失败: ${item.originalPath}`);
    }
  }

  let cleanedBatchDir = false;
  if (manifest.mode === 'move') {
    for (const item of plan) {
      try {
        fs.unlinkSync(item.archiveAbs);
      } catch {
        // ignore
      }
    }
    try {
      fs.unlinkSync(manifestAbs);
    } catch {
      // ignore
    }
    const cleanEmptyBottomUp = (dirAbs) => {
      let entries;
      try {
        entries = fs.readdirSync(dirAbs, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const sub = path.join(dirAbs, e.name);
        try {
          const st = fs.lstatSync(sub);
          if (!st.isSymbolicLink() && st.isDirectory()) {
            cleanEmptyBottomUp(sub);
          }
        } catch {
          // ignore
        }
      }
      try {
        if (fs.readdirSync(dirAbs).length === 0) {
          fs.rmdirSync(dirAbs);
        }
      } catch {
        // ignore
      }
    };
    cleanEmptyBottomUp(batchDir);
    cleanedBatchDir = !fs.existsSync(batchDir);
  }

  return {
    ok: true,
    target: resolvedRoot,
    id: batch.id,
    mode: manifest.mode || 'move',
    restoredCount: plan.length,
    verifiedSha256: true,
    cleanedBatchDir,
  };
}

function printHelp() {
  console.log('用法: node .dev-coach/scripts/legacy-archive.mjs <scan|archive|list|restore> [选项]');
  console.log('');
  console.log('子命令:');
  console.log('  scan                     只读盘点旧文档、冲突旧规则、纯文档目录、疑似退役目录、运行产物与代码硬编码引用');
  console.log('  archive                  安全归档旧文档与冲突规则（move 原子移动 + 保护检查点；copy 隐身快照）');
  console.log('  list                     按时间倒序列出 .dev-coach/legacy-archive/ 下的归档批次');
  console.log('  restore                  按 manifest.json 一键原路径无损还原并校验 SHA-256');
  console.log('');
  console.log('选项:');
  console.log('  --target <dir>           指定项目根目录（默认当前工作目录）');
  console.log('  --mode <move|copy>       显式指定归档模式（默认自动检测 stealth->copy / managed->move）');
  console.log('  --id <timestamp>         restore 时指定要还原的批次 ID（默认最新批次）');
  console.log('  --force                  restore 时允许覆盖已存在的冲突目标文件');
  console.log('  --include-retired <path> archive 时额外纳入已确认退役的目录或单文件并忽略其自身引用（可多次传入或逗号分隔）');
  console.log('  --skip <path>            archive 时跳过指定相对路径或目录前缀（可多次传入或逗号分隔）');
  console.log('  --no-checkpoint          move 模式下跳过归档前 Git 保护检查点');
  console.log('  --json                   输出机器可读 JSON');
  console.log('  --help, -h               显示帮助并退出');
}

function parseListFlagValue(raw) {
  return String(raw || '')
    .split(',')
    .map((s) => normalizeRel(s.trim()))
    .filter(Boolean);
}

function parseCliArgs(argv) {
  const args = expandEqualsArgs(argv);
  const opts = {
    subcommand: null,
    target: process.cwd(),
    mode: null,
    id: null,
    force: false,
    includeRetired: [],
    skip: [],
    noCheckpoint: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--no-checkpoint') {
      opts.noCheckpoint = true;
    } else if (arg === '--target') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--target 缺少有效目录路径');
      opts.target = path.resolve(next);
      i += 1;
    } else if (arg === '--mode') {
      const next = args[i + 1];
      if (next !== 'move' && next !== 'copy') {
        throw new Error('--mode 仅支持 move 或 copy');
      }
      opts.mode = next;
      i += 1;
    } else if (arg === '--id') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--id 缺少有效批次 ID');
      opts.id = next.trim();
      i += 1;
    } else if (arg === '--include-retired') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--include-retired 缺少路径参数');
      opts.includeRetired.push(...parseListFlagValue(next));
      i += 1;
    } else if (arg === '--skip') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--skip 缺少路径参数');
      opts.skip.push(...parseListFlagValue(next));
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else if (!opts.subcommand && (arg === 'scan' || arg === 'archive' || arg === 'list' || arg === 'restore')) {
      opts.subcommand = arg;
    } else {
      throw new Error(`未知子命令或多余参数: ${arg}（使用 --help 查看用法）`);
    }
  }

  return opts;
}

function formatHumanScan(res) {
  console.log('=== 旧文档与规则归档扫描 ===');
  console.log(`- 目标目录：${res.target}`);
  console.log(`- 归档模式：${res.mode}（自动推荐：${res.recommendedMode}）`);
  console.log(
    `- 盘点汇总：冲突规则 ${res.summary.conflictRulesCount} 项 | 旧文档 ${res.summary.legacyDocsCount} 份 | 纯文档目录 ${res.summary.pureDocDirsCount} 个 | 疑似退役目录 ${res.summary.retiredCandidatesCount} 个 | 代码引用保护 ${res.summary.protectedCount} 项 | 可安全归档 ${res.summary.archivableCount} 项`
  );
  if (res.runtimeArtifactDirs.length > 0) {
    console.log(`- 运行产物/跳过目录：${res.runtimeArtifactDirs.map((d) => d.path).join(', ')}`);
  }
  if (res.symlinks.length > 0) {
    console.log(
      `- 符号链接（只读跳过）：${res.symlinks.length} 个（失效 ${res.summary.brokenSymlinksCount} 个）`
    );
  }
  if (res.protectedByReference.length > 0) {
    console.log('- 受代码引用保护（禁止移动）：');
    for (const p of res.protectedByReference) {
      console.log(`  * ${p.path} <- 引用自 ${p.referencedFrom.join(', ')}`);
    }
  }
}

function formatHumanArchive(res) {
  console.log('=== 旧文档归档执行结果 ===');
  if (res.warning) {
    console.log(`- ⚠️ 警告：${res.warning}`);
  }
  const leftoverText = res.zeroLeftoverDocDirs
    ? '已全部清空（0 残留）'
    : `仍有残留：${(res.remainingDocDirs || []).map((d) => `${d.path}(${d.remainingCount})`).join(', ')}`;
  if (res.archivedCount === 0) {
    console.log(`- 模式：${res.mode} | 无需归档的可移动文件（已保护 ${res.protectedCount} 项，跳过 ${res.skippedCount} 项）`);
    console.log(`- 旧说明目录状态：${leftoverText}`);
    return;
  }
  console.log(`- 批次 ID：${res.id} | 模式：${res.mode} | 已归档：${res.archivedCount} 个文件（${res.totalBytes} B）`);
  console.log(`- 保护检查点：${res.checkpointStatus}${res.checkpointTag ? ` (${res.checkpointTag})` : ''}`);
  console.log(`- Git 忽略规则：${res.excludedGitIgnore ? '已写入 .git/info/exclude' : '非 Git 仓库，跳过'}`);
  console.log(`- 清单文件：${res.manifestPath}`);
  if (res.removedEmptyDirs.length > 0) {
    console.log(`- 已清理空目录：${res.removedEmptyDirs.join(', ')}`);
  }
  console.log(`- 旧说明目录状态：${leftoverText}`);
  if (Array.isArray(res.preservedDocDirs) && res.preservedDocDirs.length > 0) {
    console.log(
      `- 受代码引用原位保留的说明目录：${res.preservedDocDirs.map((d) => `${d.path}(${d.remainingCount})`).join(', ')}`
    );
  }
}

function formatHumanList(res) {
  console.log('=== 历史归档批次列表 ===');
  if (res.batches.length === 0) {
    console.log('- 暂无归档批次');
    return;
  }
  for (const b of res.batches) {
    console.log(`- ${b.id} [${b.mode}] ${b.fileCount} 个文件 (${b.totalBytes} B) @ ${b.createdAt}`);
  }
}

function formatHumanRestore(res) {
  console.log('=== 归档原路径还原完成 ===');
  console.log(`- 批次 ID：${res.id} | 模式：${res.mode} | 已还原：${res.restoredCount} 个文件`);
  console.log(`- SHA-256 校验：${res.verifiedSha256 ? '全部通过' : '未校验'} | 清理归档目录：${res.cleanedBatchDir ? '是' : '否（保留 copy 快照）'}`);
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  if (!opts.subcommand) {
    throw new Error('缺少子命令，请使用 scan / archive / list / restore（或 --help 查看用法）');
  }

  if (opts.subcommand === 'scan') {
    const res = stripInternalScanFields(scanLegacy(opts.target, { mode: opts.mode }));
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else formatHumanScan(res);
    return;
  }

  if (opts.subcommand === 'archive') {
    const res = archiveLegacy(opts.target, {
      mode: opts.mode,
      includeRetired: opts.includeRetired,
      skip: opts.skip,
      noCheckpoint: opts.noCheckpoint,
    });
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else formatHumanArchive(res);
    return;
  }

  if (opts.subcommand === 'list') {
    const res = listArchives(opts.target);
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else formatHumanList(res);
    return;
  }

  if (opts.subcommand === 'restore') {
    const res = restoreArchive(opts.target, {
      id: opts.id,
      force: opts.force,
    });
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else formatHumanRestore(res);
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
