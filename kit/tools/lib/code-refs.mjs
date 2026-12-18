import fs from 'node:fs';
import path from 'node:path';
import { KIT_INFRA_DIRS, RUNTIME_ARTIFACT_DIRS } from './constants.mjs';
import { normalizeRel as normalizeRelBase, escapeRegExp, realDirKey, isTextBuffer } from './fs-git.mjs';

export const CODE_SCAN_EXT_RE =
  /\.(?:py|[cm]?[jt]sx?|ps1|sh|bash|zsh|bat|cmd|json|ya?ml|toml|ini|cfg|conf|service|sql|go|rs|java|rb|php|cs)$/i;

export const EXEC_CODE_EXT_RE =
  /\.(?:py|[cm]?[jt]sx?|ps1|sh|bash|zsh|bat|cmd|go|rs|java|rb|php|cs)$/i;

export const CODE_SCAN_BASENAMES = new Set([
  'makefile',
  'dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
  '.env',
]);

export const GENERIC_DOC_BASENAMES = new Set([
  'readme.md',
  'index.md',
  'agents.md',
  'changelog.md',
  'license.md',
  'licence.md',
]);

export const MAX_CODE_SCAN_BYTES = 2 * 1024 * 1024;
export const MAX_ROOT_LAUNCHER_BYTES = 512 * 1024;
export const MAX_SUBDIR_DEPTH = 6;
export const MAX_WALK_DIRS = 3000;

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

function normalizeRel(relPath) {
  return normalizeRelBase(relPath, { stripTrailingSlash: true });
}

export function stripCodeComments(text, fileName) {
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

export function collectCodeCorpus(resolvedRoot, excludePaths = []) {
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

export function buildFileRefRegexes(relPath, resolvedRoot = '') {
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

export function buildDirRefRegexes(dirRel) {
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

export function findReferencingFiles(regexes, corpus, execOnly = false) {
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
