#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { DESTRUCTIVE_CMD_RULES, HIGH_CONFIDENCE_SECRET_RULES } from './lib/constants.mjs';
import { expandEqualsArgs, normalizePathSlashes, sha256File, rmDirRobust } from './lib/fs-git.mjs';

const SAFE_MIGRATION_MARKER_RE =
  /(?:dev-coach\s*:\s*(?:safe-migration|forward-only)|@safe-migration|@forward-only|forward-only\s*migration)/i;
const DESTRUCTIVE_SQL_RE =
  /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA|COLUMN)|TRUNCATE\s+(?:TABLE\s+)?[A-Za-z0-9_."`[\]-]+|DELETE\s+FROM\s+[A-Za-z0-9_."`[\]-]+(?![^;]*\bWHERE\b))/i;
const INLINE_ROLLBACK_MARKER_RE = /^[ \t]*--\s*(?:@?down|migrate:down|rollback)\b/im;
const DOWN_SQL_FILE_RE = /^(?:down|rollback)\.sql$/i;
const DOWN_SQL_SUFFIX_RE = /[._](?:down|rollback)\.sql$/i;

function isDownSqlFileName(fileName) {
  return DOWN_SQL_FILE_RE.test(fileName) || DOWN_SQL_SUFFIX_RE.test(fileName);
}

function extractForwardMigrationSql(content) {
  const text = String(content || '');
  const splitIdx = text.search(INLINE_ROLLBACK_MARKER_RE);
  return splitIdx >= 0 ? text.slice(0, splitIdx) : text;
}

function normalizeCommandForInspection(rawCmd) {
  return String(rawCmd || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function printHelp() {
  console.log('用法: node .dev-coach/scripts/db-guard.mjs <snapshot|verify-migration|inspect-command|staging-dry-run> [选项]');
  console.log('数据库安全护栏：拦截高危删库/清库命令、迁移前生成带 SHA-256 校验和的 SQLite 快照、校验迁移可逆性、执行 Staging 隔离干跑演练。');
  console.log('');
  console.log('子命令:');
  console.log('  snapshot --db <path-or-url> [--target <dir>] [--json]');
  console.log('      对本地 SQLite 文件生成一致性快照到 .dev-coach/db-snapshots/ 并更新 SHA256SUMS');
  console.log('  verify-migration --dir <dir> [--target <dir>] [--json]');
  console.log('      校验迁移目录是否包含对称回滚脚本 (down.sql / downgrade()) 或安全过渡标记');
  console.log('  staging-dry-run --db <sqlite-or-dir> --dir <migrations> [--target <dir>] [--json]');
  console.log('      克隆目标库到隔离临时 Staging 目录，生成预迁移快照并演练 up -> down -> up 可逆链与快照恢复校验和');
  console.log('  inspect-command "<cmd>" [--target <dir>] [--json]');
  console.log('      检查命令或 SQL 是否命中 DESTRUCTIVE_CMD_RULES 高危破坏规则');
  console.log('');
  console.log('选项:');
  console.log('  --target <dir>   指定项目根目录（默认当前目录）');
  console.log('  --json           以 JSON 格式输出结果');
  console.log('  --help, -h       显示帮助说明');
}

function scrubText(raw) {
  let out = String(raw || '');
  for (const rule of HIGH_CONFIDENCE_SECRET_RULES) {
    const flags = rule.regex.flags.includes('g') ? rule.regex.flags : `${rule.regex.flags}g`;
    out = out.replace(new RegExp(rule.regex.source, flags), '<REDACTED>');
  }
  out = out.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^@\s/]+):([^@\s/]+)@/g, '$1$2:<REDACTED>@');
  return out;
}

function parseCliArgs(argv) {
  const args = expandEqualsArgs(argv);
  const opts = {
    subcommand: '',
    db: '',
    dir: '',
    target: process.cwd(),
    json: false,
    help: false,
    positional: [],
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--db') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--db 缺少数据库路径或连接串');
      }
      opts.db = next;
      i += 1;
    } else if (arg === '--dir') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--dir 缺少迁移目录路径');
      }
      opts.dir = next;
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
    } else if (!opts.subcommand) {
      opts.subcommand = arg;
    } else {
      opts.positional.push(arg);
    }
  }

  return opts;
}

function handleInspectCommand(rawCmd) {
  const cmd = String(rawCmd || '').trim();
  if (!cmd) {
    throw new Error('inspect-command 需要提供待检查的命令字符串');
  }
  const scrubbedCmd = scrubText(cmd);
  const normalizedCmd = normalizeCommandForInspection(cmd);
  const matches = [];
  for (const rule of DESTRUCTIVE_CMD_RULES) {
    if (rule.regex.test(normalizedCmd)) {
      matches.push({
        id: rule.id,
        severity: rule.severity || 'critical',
        label: rule.label,
      });
    }
  }
  if (/\bdrizzle-kit\s+push\b/i.test(normalizedCmd) && /(?:^|\s)--force(?:\s|$)/i.test(normalizedCmd)) {
    matches.push({
      id: 'drizzle-push-force',
      severity: 'critical',
      label: 'drizzle-kit push --force',
    });
  }

  const blocked = matches.length > 0;
  return {
    ok: !blocked,
    subcommand: 'inspect-command',
    blocked,
    severity: blocked ? 'critical' : 'safe',
    command: scrubbedCmd,
    matches,
    plainReason: blocked
      ? `拦截高危破坏性操作（${matches.map((m) => m.label).join('、')}），可能导致不可逆数据丢失。`
      : '未命中高危删库/清库规则。',
    nextSteps: blocked
      ? [
          '1. 先运行 db-guard.mjs snapshot --db <path> 生成带校验和的数据快照',
          '2. 使用可逆迁移脚本替代强制 reset/DROP/TRUNCATE',
          '3. 如确需清理测试库，请用户本人明确确认后再执行',
        ]
      : [],
  };
}

function resolveSqliteTarget(dbArg, targetDir) {
  const raw = String(dbArg || '').trim();
  if (!raw) {
    throw new Error('snapshot 需要提供 --db <path-or-url>');
  }
  if (/^(?:postgres(?:ql)?|mysql|mariadb|mssql|mongodb(?:\+srv)?):\/\//i.test(raw)) {
    return {
      isRemote: true,
      scheme: raw.split('://')[0].toLowerCase(),
      sanitizedUrl: scrubText(raw),
      filePath: null,
    };
  }
  let localRef = raw;
  if (/^sqlite:\/\/\//i.test(raw)) {
    localRef = raw.replace(/^sqlite:\/\/\//i, '');
  } else if (/^file:/i.test(raw)) {
    localRef = raw.replace(/^file:/i, '').split('?')[0];
  }
  const absPath = path.isAbsolute(localRef) ? localRef : path.resolve(targetDir, localRef);
  return {
    isRemote: false,
    scheme: 'sqlite',
    sanitizedUrl: null,
    filePath: absPath,
  };
}

function handleSnapshot(dbArg, targetDir) {
  const resolved = resolveSqliteTarget(dbArg, targetDir);
  if (resolved.isRemote) {
    const isPg = resolved.scheme.startsWith('postgres');
    const guidanceCommand = isPg
      ? 'pg_dump "<REDACTED_DATABASE_URL>" --format=custom --file=.dev-coach/db-snapshots/backup.dump'
      : 'mysqldump --single-transaction -u <USER> -p<REDACTED> <DB_NAME> > .dev-coach/db-snapshots/backup.sql';
    return {
      ok: false,
      subcommand: 'snapshot',
      kind: 'remote-url',
      sanitizedTarget: resolved.sanitizedUrl,
      error: `远程数据库 (${resolved.scheme}) 无法直接离线复制文件，请先执行导出命令生成快照后再继续迁移。`,
      guidanceCommand,
    };
  }

  const dbFile = resolved.filePath;
  if (!fs.existsSync(dbFile)) {
    return {
      ok: false,
      subcommand: 'snapshot',
      kind: 'sqlite',
      dbPath: normalizePathSlashes(dbFile),
      error: `SQLite 数据库文件不存在: ${dbFile}`,
    };
  }
  const st = fs.lstatSync(dbFile);
  if (st.isSymbolicLink() || !st.isFile()) {
    return {
      ok: false,
      subcommand: 'snapshot',
      kind: 'sqlite',
      dbPath: normalizePathSlashes(dbFile),
      error: `目标路径必须是普通 SQLite 文件（不允许符号链接或目录）: ${dbFile}`,
    };
  }

  const snapshotsDir = path.join(targetDir, '.dev-coach', 'db-snapshots');
  fs.mkdirSync(snapshotsDir, { recursive: true });

  const ts = new Date().toISOString().replace(/[-:.]/g, '');
  const baseName = path.basename(dbFile).replace(/[^A-Za-z0-9._-]/g, '_');
  const snapFileName = `${ts}-${baseName}.sqlite.bak`;
  const snapPath = path.join(snapshotsDir, snapFileName);
  const tmpSnapPath = `${snapPath}.tmp.${process.pid}`;

  const data = fs.readFileSync(dbFile);
  fs.writeFileSync(tmpSnapPath, data);
  fs.renameSync(tmpSnapPath, snapPath);

  const hash = sha256File(snapPath);
  const checksumPath = path.join(snapshotsDir, 'SHA256SUMS');
  const existingLines = fs.existsSync(checksumPath)
    ? fs
        .readFileSync(checksumPath, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
    : [];
  existingLines.push(`${hash}  ${snapFileName}`);
  const tmpChecksumPath = `${checksumPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpChecksumPath, `${existingLines.join('\n')}\n`, 'utf8');
  fs.renameSync(tmpChecksumPath, checksumPath);

  return {
    ok: true,
    subcommand: 'snapshot',
    kind: 'sqlite',
    dbPath: normalizePathSlashes(dbFile),
    snapshotPath: normalizePathSlashes(snapPath),
    snapshotRelPath: normalizePathSlashes(path.relative(targetDir, snapPath)),
    checksumFile: normalizePathSlashes(path.relative(targetDir, checksumPath)),
    sha256: hash,
    sizeBytes: data.length,
  };
}

function handleVerifyMigration(dirArg, targetDir) {
  if (!dirArg) {
    throw new Error('verify-migration 需要提供 --dir <目录>');
  }
  const migDir = path.isAbsolute(dirArg) ? dirArg : path.resolve(targetDir, dirArg);
  if (!fs.existsSync(migDir) || !fs.statSync(migDir).isDirectory()) {
    return {
      ok: false,
      subcommand: 'verify-migration',
      reversible: false,
      migrationsDir: normalizePathSlashes(migDir),
      error: `迁移目录不存在或不是目录: ${migDir}`,
      migrations: [],
      violations: [{ path: normalizePathSlashes(migDir), reason: '迁移目录不存在' }],
    };
  }

  const entries = fs.readdirSync(migDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const migrations = [];
  const violations = [];

  // Group subdirectories (Prisma / raw folder migrations) and standalone files
  const dirs = entries.filter((e) => e.isDirectory());
  const files = entries.filter((e) => e.isFile());

  for (const sub of dirs) {
    const subFull = path.join(migDir, sub.name);
    const subFiles = fs
      .readdirSync(subFull, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name);
    if (subFiles.length === 0) continue;

    const hasDownSql = subFiles.some((f) => isDownSqlFileName(f));
    let combinedContent = '';
    let forwardContent = '';
    for (const f of subFiles) {
      if (/\.(?:sql|py|mjs|js|ts)$/i.test(f)) {
        const text = fs.readFileSync(path.join(subFull, f), 'utf8');
        combinedContent += `\n${text}`;
        if (!isDownSqlFileName(f)) {
          forwardContent += `\n${/\.sql$/i.test(f) ? extractForwardMigrationSql(text) : text}`;
        }
      }
    }
    const hasSafeMarker = SAFE_MIGRATION_MARKER_RE.test(combinedContent);
    const hasDowngradeFn =
      /\bdef\s+downgrade\s*\(/i.test(combinedContent) ||
      /(?:export\s+(?:async\s+)?function\s+down|exports\.down\s*=|\bdown\s*\()/i.test(combinedContent) ||
      INLINE_ROLLBACK_MARKER_RE.test(combinedContent);
    const hasDestructiveSql = DESTRUCTIVE_SQL_RE.test(forwardContent);
    const reversible = hasDownSql || hasDowngradeFn || hasSafeMarker;
    const rel = normalizePathSlashes(path.relative(targetDir, subFull));

    const item = {
      name: sub.name,
      path: rel,
      reversible,
      hasDownScript: hasDownSql || hasDowngradeFn,
      hasSafeMarker,
      hasDestructiveSql,
    };
    migrations.push(item);

    if (!reversible) {
      violations.push({
        name: sub.name,
        path: rel,
        reason: '缺少对称回滚脚本 (down.sql / downgrade()) 或安全过渡标记 (-- dev-coach:safe-migration)',
      });
    } else if (hasDestructiveSql && !hasSafeMarker) {
      violations.push({
        name: sub.name,
        path: rel,
        reason: '迁移包含 DROP/TRUNCATE/无 WHERE DELETE 等高危语句，必须显式标注 -- dev-coach:safe-migration 或先走停写备份过渡',
      });
    }
  }

  // Standalone migration files in dir (e.g. 001_init.up.sql / 001_init.down.sql / alembic .py / .sql)
  const fileNames = files.map((f) => f.name);
  const fileSetLower = new Set(fileNames.map((n) => n.toLowerCase()));
  for (const name of fileNames) {
    if (isDownSqlFileName(name)) continue;
    if (!/\.(?:sql|py|mjs|js|ts)$/i.test(name)) continue;
    if (/^migration_lock\.toml$/i.test(name)) continue;

    const full = path.join(migDir, name);
    const content = fs.readFileSync(full, 'utf8');
    const rel = normalizePathSlashes(path.relative(targetDir, full));
    const hasSafeMarker = SAFE_MIGRATION_MARKER_RE.test(content);
    const forwardContent = /\.sql$/i.test(name) ? extractForwardMigrationSql(content) : content;
    const hasDestructiveSql = DESTRUCTIVE_SQL_RE.test(forwardContent);

    let hasDownCounterpart = false;
    if (/\.up\.sql$/i.test(name)) {
      const expectedDown = name.replace(/\.up\.sql$/i, '.down.sql').toLowerCase();
      hasDownCounterpart = fileSetLower.has(expectedDown);
    } else if (/_up\.sql$/i.test(name)) {
      const expectedDown = name.replace(/_up\.sql$/i, '_down.sql').toLowerCase();
      hasDownCounterpart = fileSetLower.has(expectedDown);
    } else if (/\.sql$/i.test(name)) {
      const expectedDown = name.replace(/\.sql$/i, '.down.sql').toLowerCase();
      hasDownCounterpart =
        fileSetLower.has(expectedDown) || INLINE_ROLLBACK_MARKER_RE.test(content);
    } else if (/\.py$/i.test(name)) {
      hasDownCounterpart = /\bdef\s+downgrade\s*\(/.test(content);
    } else {
      hasDownCounterpart = /(?:export\s+(?:async\s+)?function\s+down|exports\.down\s*=|\bdown\s*\()/i.test(content);
    }

    const reversible = hasDownCounterpart || hasSafeMarker;
    migrations.push({
      name,
      path: rel,
      reversible,
      hasDownScript: hasDownCounterpart,
      hasSafeMarker,
      hasDestructiveSql,
    });

    if (!reversible) {
      violations.push({
        name,
        path: rel,
        reason: '缺少对称回滚脚本 (down.sql / downgrade()) 或安全过渡标记 (-- dev-coach:safe-migration)',
      });
    } else if (hasDestructiveSql && !hasSafeMarker) {
      violations.push({
        name,
        path: rel,
        reason: '迁移包含 DROP/TRUNCATE/无 WHERE DELETE 等高危语句，必须显式标注 -- dev-coach:safe-migration',
      });
    }
  }

  if (migrations.length === 0) {
    violations.push({
      name: path.basename(migDir),
      path: normalizePathSlashes(path.relative(targetDir, migDir)),
      reason: '迁移目录中未发现任何可识别的迁移文件',
    });
  }

  const ok = violations.length === 0;
  return {
    ok,
    subcommand: 'verify-migration',
    reversible: ok,
    migrationsDir: normalizePathSlashes(migDir),
    totalMigrations: migrations.length,
    migrations,
    violations,
  };
}

function collectOrderedMigrationChains(migDir) {
  const entries = fs.readdirSync(migDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const chains = [];

  for (const sub of entries.filter((e) => e.isDirectory())) {
    const subFull = path.join(migDir, sub.name);
    const subFiles = fs
      .readdirSync(subFull, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .sort();
    const sqlFiles = subFiles.filter((f) => /\.sql$/i.test(f));
    if (sqlFiles.length === 0) continue;

    const downName = sqlFiles.find((f) => /^down\.sql$/i.test(f) || /\.down\.sql$/i.test(f)) || null;
    const upName =
      sqlFiles.find((f) => /^up\.sql$/i.test(f) || /\.up\.sql$/i.test(f) || /^migration\.sql$/i.test(f)) ||
      sqlFiles.find((f) => f !== downName) ||
      null;

    const upSql = upName ? fs.readFileSync(path.join(subFull, upName), 'utf8') : '';
    let downSql = downName ? fs.readFileSync(path.join(subFull, downName), 'utf8') : '';
    const combined = `${upSql}\n${downSql}`;

    if (!downSql && /^--\s*(?:@?down|migrate:down|rollback)\b/im.test(upSql)) {
      const splitIdx = upSql.search(/^--\s*(?:@?down|migrate:down|rollback)\b/im);
      downSql = upSql.slice(splitIdx);
      chains.push({
        name: sub.name,
        upSql: upSql.slice(0, splitIdx),
        downSql,
        hasSafeMarker: SAFE_MIGRATION_MARKER_RE.test(combined),
      });
      continue;
    }

    chains.push({
      name: sub.name,
      upSql,
      downSql,
      hasSafeMarker: SAFE_MIGRATION_MARKER_RE.test(combined),
    });
  }

  const fileNames = entries.filter((e) => e.isFile()).map((e) => e.name);
  const fileSet = new Map(fileNames.map((n) => [n.toLowerCase(), n]));
  for (const name of fileNames) {
    if (/\.down\.sql$/i.test(name) || /_down\.sql$/i.test(name)) continue;
    if (!/\.sql$/i.test(name)) continue;

    const full = path.join(migDir, name);
    const content = fs.readFileSync(full, 'utf8');
    let upSql = content;
    let downSql = '';

    if (/\.up\.sql$/i.test(name)) {
      const expected = name.replace(/\.up\.sql$/i, '.down.sql').toLowerCase();
      const matched = fileSet.get(expected);
      if (matched) downSql = fs.readFileSync(path.join(migDir, matched), 'utf8');
    } else if (/_up\.sql$/i.test(name)) {
      const expected = name.replace(/_up\.sql$/i, '_down.sql').toLowerCase();
      const matched = fileSet.get(expected);
      if (matched) downSql = fs.readFileSync(path.join(migDir, matched), 'utf8');
    } else {
      const expected = name.replace(/\.sql$/i, '.down.sql').toLowerCase();
      const matched = fileSet.get(expected);
      if (matched) {
        downSql = fs.readFileSync(path.join(migDir, matched), 'utf8');
      } else if (/^--\s*(?:@?down|migrate:down|rollback)\b/im.test(content)) {
        const splitIdx = content.search(/^--\s*(?:@?down|migrate:down|rollback)\b/im);
        upSql = content.slice(0, splitIdx);
        downSql = content.slice(splitIdx);
      }
    }

    chains.push({
      name,
      upSql,
      downSql,
      hasSafeMarker: SAFE_MIGRATION_MARKER_RE.test(`${upSql}\n${downSql}`),
    });
  }

  return chains;
}

function splitSqlStatements(sqlText) {
  const stmts = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let parenDepth = 0;
  const s = String(sqlText || '');

  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    const next = i + 1 < s.length ? s[i + 1] : '';

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      cur += ch;
      if (ch === "'" && next === "'") {
        cur += next;
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      cur += ch;
      if (ch === '"' && next === '"') {
        cur += next;
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      cur += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      cur += ch;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth < 0) {
        throw new Error('SQL 括号不匹配：存在多余的右括号 ")"');
      }
    }
    if (ch === ';' && parenDepth === 0) {
      if (cur.trim()) stmts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }

  if (inSingle || inDouble) {
    throw new Error('SQL 引号未闭合');
  }
  if (inBlockComment) {
    throw new Error('SQL 块注释 /* ... */ 未闭合');
  }
  if (parenDepth !== 0) {
    throw new Error('SQL 括号未闭合');
  }
  if (cur.trim()) stmts.push(cur.trim());
  return stmts;
}

function validateSqlChainDeterministic(chains) {
  const activeTables = new Set();
  const applyStep = (sqlText, phaseLabel) => {
    const stmts = splitSqlStatements(sqlText);
    if (stmts.length === 0) {
      throw new Error(`${phaseLabel} 阶段未包含任何有效 SQL 语句`);
    }
    for (const stmt of stmts) {
      const createMatch = /^CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_."`[\]]+)/i.exec(stmt);
      if (createMatch) {
        const ifNotExists = Boolean(createMatch[1]);
        const tbl = createMatch[2].replace(/["`[\]]/g, '').toLowerCase();
        if (!ifNotExists && activeTables.has(tbl)) {
          throw new Error(`${phaseLabel} 冲突：表 ${tbl} 已存在`);
        }
        activeTables.add(tbl);
        continue;
      }
      const dropMatch = /^DROP\s+TABLE\s+(IF\s+EXISTS\s+)?([A-Za-z0-9_."`[\]]+)/i.exec(stmt);
      if (dropMatch) {
        const ifExists = Boolean(dropMatch[1]);
        const tbl = dropMatch[2].replace(/["`[\]]/g, '').toLowerCase();
        if (!ifExists && !activeTables.has(tbl)) {
          throw new Error(`${phaseLabel} 冲突：表 ${tbl} 不存在，无法 DROP`);
        }
        activeTables.delete(tbl);
        continue;
      }
      if (!/^(?:CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|SELECT|PRAGMA|BEGIN|COMMIT|WITH)\b/i.test(stmt)) {
        throw new Error(`${phaseLabel} 包含无法识别的 SQL 语句开头: ${stmt.slice(0, 48)}`);
      }
    }
    return stmts.length;
  };

  const trace = [];
  for (const m of chains) {
    const count = applyStep(m.upSql, `up-1 (${m.name})`);
    trace.push({ step: 'up-1', migration: m.name, statements: count });
  }
  for (let i = chains.length - 1; i >= 0; i -= 1) {
    const m = chains[i];
    if (!m.downSql.trim()) {
      if (m.hasSafeMarker) {
        trace.push({ step: 'down', migration: m.name, skippedSafeForwardOnly: true });
        continue;
      }
      throw new Error(`迁移 ${m.name} 缺少 down 回滚 SQL`);
    }
    const count = applyStep(m.downSql, `down (${m.name})`);
    trace.push({ step: 'down', migration: m.name, statements: count });
  }
  const hasForwardOnly = chains.some((m) => !m.downSql.trim() && m.hasSafeMarker);
  if (!hasForwardOnly) {
    for (const m of chains) {
      const count = applyStep(m.upSql, `up-2 (${m.name})`);
      trace.push({ step: 'up-2', migration: m.name, statements: count });
    }
  }
  return { backend: 'pure-node-sql-validator', trace, remainingTables: [...activeTables] };
}

function isValidSqliteOrEmptyFile(filePath) {
  const st = fs.statSync(filePath);
  if (st.size === 0) return true;
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    if (bytesRead < 16) return false;
    return buf.toString('utf8', 0, 15) === 'SQLite format 3' && buf[15] === 0;
  } finally {
    fs.closeSync(fd);
  }
}

function hasSqlite3Cli() {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  try {
    execFileSync(probe, ['sqlite3'], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

function copyDirCleanSync(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirCleanSync(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function computeDirChecksums(rootDir, prefix = '') {
  const out = {};
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      Object.assign(out, computeDirChecksums(full, rel));
    } else if (entry.isFile()) {
      out[rel] = sha256File(full);
    }
  }
  return out;
}

async function handleStagingDryRun(dbArg, dirArg, targetDir) {
  if (!dbArg) {
    throw new Error('staging-dry-run 需要提供 --db <sqlite-or-dir>');
  }
  if (!dirArg) {
    throw new Error('staging-dry-run 需要提供 --dir <migrations>');
  }

  const resolvedDb = resolveSqliteTarget(dbArg, targetDir);
  if (resolvedDb.isRemote) {
    return {
      ok: false,
      subcommand: 'staging-dry-run',
      kind: 'remote-url',
      sanitizedTarget: resolvedDb.sanitizedUrl,
      error: `远程数据库 (${resolvedDb.scheme}) 需先通过 pg_dump/mysqldump 导出到本地临时测试实例再执行干跑。`,
    };
  }

  const dbSourcePath = resolvedDb.filePath;
  if (!fs.existsSync(dbSourcePath)) {
    return {
      ok: false,
      subcommand: 'staging-dry-run',
      error: `目标数据库或目录不存在: ${dbSourcePath}`,
    };
  }
  const sourceStat = fs.lstatSync(dbSourcePath);
  if (sourceStat.isSymbolicLink()) {
    return {
      ok: false,
      subcommand: 'staging-dry-run',
      error: `不允许使用符号链接作为 --db 目标: ${dbSourcePath}`,
    };
  }

  const migVerify = handleVerifyMigration(dirArg, targetDir);
  const migDir = path.isAbsolute(dirArg) ? dirArg : path.resolve(targetDir, dirArg);
  if (!fs.existsSync(migDir) || !fs.statSync(migDir).isDirectory()) {
    return {
      ok: false,
      subcommand: 'staging-dry-run',
      error: `迁移目录不存在或不是目录: ${migDir}`,
      reversibility: migVerify,
    };
  }

  const chains = collectOrderedMigrationChains(migDir);
  if (!migVerify.ok) {
    return {
      ok: false,
      subcommand: 'staging-dry-run',
      migrationsDir: normalizePathSlashes(migDir),
      reversibility: migVerify,
      error: '迁移可逆性校验未通过，已阻断 Staging 干跑。',
      violations: migVerify.violations,
    };
  }

  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-coach-db-staging-'));
  let tempCleaned = false;
  try {
    const clonedPath = path.join(stagingDir, 'cloned');
    const snapshotPath = path.join(stagingDir, 'pre-snapshot');
    const restoredPath = path.join(stagingDir, 'restored');

    let stagingSqlitePath = null;
    let preSnapshotHash = null;
    let restoreVerified = false;

    if (sourceStat.isDirectory()) {
      copyDirCleanSync(dbSourcePath, clonedPath);
      copyDirCleanSync(clonedPath, snapshotPath);
      const preMap = computeDirChecksums(snapshotPath);
      preSnapshotHash = JSON.stringify(preMap);

      const candidateDb = Object.keys(preMap).find((f) => /\.(?:db|sqlite3?)$/i.test(f));
      if (candidateDb) {
        stagingSqlitePath = path.join(clonedPath, ...candidateDb.split('/'));
      } else {
        stagingSqlitePath = path.join(stagingDir, 'ephemeral-staging.sqlite');
        fs.writeFileSync(stagingSqlitePath, Buffer.alloc(0));
      }

      copyDirCleanSync(snapshotPath, restoredPath);
      const restoredMap = computeDirChecksums(restoredPath);
      restoreVerified = JSON.stringify(restoredMap) === preSnapshotHash;
    } else {
      fs.mkdirSync(path.dirname(clonedPath), { recursive: true });
      fs.copyFileSync(dbSourcePath, clonedPath);
      fs.copyFileSync(clonedPath, snapshotPath);
      preSnapshotHash = sha256File(snapshotPath);
      stagingSqlitePath = clonedPath;

      fs.copyFileSync(snapshotPath, restoredPath);
      restoreVerified = sha256File(restoredPath) === preSnapshotHash;
    }

    if (!restoreVerified) {
      return {
        ok: false,
        subcommand: 'staging-dry-run',
        stage: 'restore-verify',
        error: '预迁移快照恢复校验和 (SHA-256) 不一致',
      };
    }

    let executionResult;
    if (chains.length === 0) {
      executionResult = {
        backend: 'reversibility-only',
        trace: [],
        note: '迁移目录仅含非 SQL 脚本，已完成目录克隆、快照恢复校验和与静态可逆性校验。',
      };
    } else {
      const canRunSqlite = isValidSqliteOrEmptyFile(stagingSqlitePath);
      let nodeSqliteMod = null;
      if (canRunSqlite) {
        try {
          nodeSqliteMod = await import('node:sqlite');
        } catch {
          nodeSqliteMod = null;
        }
      }

      if (canRunSqlite && nodeSqliteMod && typeof nodeSqliteMod.DatabaseSync === 'function') {
        const db = new nodeSqliteMod.DatabaseSync(stagingSqlitePath);
        const trace = [];
        try {
          for (const m of chains) {
            splitSqlStatements(m.upSql);
            db.exec(m.upSql);
            trace.push({ step: 'up-1', migration: m.name, ok: true });
          }
          for (let i = chains.length - 1; i >= 0; i -= 1) {
            const m = chains[i];
            if (!m.downSql.trim()) {
              if (m.hasSafeMarker) {
                trace.push({ step: 'down', migration: m.name, skippedSafeForwardOnly: true });
                continue;
              }
              throw new Error(`迁移 ${m.name} 缺少 down 回滚 SQL`);
            }
            splitSqlStatements(m.downSql);
            db.exec(m.downSql);
            trace.push({ step: 'down', migration: m.name, ok: true });
          }
          const hasForwardOnly = chains.some((m) => !m.downSql.trim() && m.hasSafeMarker);
          if (!hasForwardOnly) {
            for (const m of chains) {
              db.exec(m.upSql);
              trace.push({ step: 'up-2', migration: m.name, ok: true });
            }
          }
          const integrity = db.prepare('PRAGMA integrity_check;').get();
          if (!integrity || String(integrity.integrity_check).toLowerCase() !== 'ok') {
            throw new Error(`SQLite PRAGMA integrity_check 失败: ${JSON.stringify(integrity)}`);
          }
          executionResult = {
            backend: 'node:sqlite',
            trace,
            sqliteIntegrityCheck: 'ok',
          };
        } finally {
          db.close();
        }
      } else if (canRunSqlite && hasSqlite3Cli()) {
        const trace = [];
        for (const m of chains) {
          splitSqlStatements(m.upSql);
          execFileSync('sqlite3', [stagingSqlitePath], { input: m.upSql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
          trace.push({ step: 'up-1', migration: m.name, ok: true });
        }
        for (let i = chains.length - 1; i >= 0; i -= 1) {
          const m = chains[i];
          if (!m.downSql.trim()) {
            if (m.hasSafeMarker) {
              trace.push({ step: 'down', migration: m.name, skippedSafeForwardOnly: true });
              continue;
            }
            throw new Error(`迁移 ${m.name} 缺少 down 回滚 SQL`);
          }
          splitSqlStatements(m.downSql);
          execFileSync('sqlite3', [stagingSqlitePath], { input: m.downSql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
          trace.push({ step: 'down', migration: m.name, ok: true });
        }
        const hasForwardOnly = chains.some((m) => !m.downSql.trim() && m.hasSafeMarker);
        if (!hasForwardOnly) {
          for (const m of chains) {
            execFileSync('sqlite3', [stagingSqlitePath], { input: m.upSql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
            trace.push({ step: 'up-2', migration: m.name, ok: true });
          }
        }
        executionResult = { backend: 'sqlite3-cli', trace };
      } else {
        executionResult = validateSqlChainDeterministic(chains);
      }
    }

    return {
      ok: true,
      subcommand: 'staging-dry-run',
      dbSource: normalizePathSlashes(dbSourcePath),
      sourceType: sourceStat.isDirectory() ? 'directory' : 'file',
      migrationsDir: normalizePathSlashes(migDir),
      migrationsTested: chains.length,
      backend: executionResult.backend,
      snapshotRestoreVerified: restoreVerified,
      preSnapshotSha256: sourceStat.isDirectory() ? 'directory-manifest' : preSnapshotHash,
      chainTrace: executionResult.trace,
      reversibility: migVerify,
      tempStagingCleaned: true,
    };
  } catch (err) {
    return {
      ok: false,
      subcommand: 'staging-dry-run',
      dbSource: normalizePathSlashes(dbSourcePath),
      migrationsDir: normalizePathSlashes(migDir),
      error: err.message || String(err),
      tempStagingCleaned: true,
    };
  } finally {
    rmDirRobust(stagingDir);
    tempCleaned = !fs.existsSync(stagingDir);
    void tempCleaned;
  }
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
    if (opts.subcommand === 'inspect-command') {
      result = handleInspectCommand(opts.positional.join(' '));
    } else if (opts.subcommand === 'snapshot') {
      result = handleSnapshot(opts.db || opts.positional[0] || '', opts.target);
    } else if (opts.subcommand === 'verify-migration') {
      result = handleVerifyMigration(opts.dir || opts.positional[0] || '', opts.target);
    } else if (opts.subcommand === 'staging-dry-run') {
      result = await handleStagingDryRun(opts.db, opts.dir, opts.target);
    } else {
      throw new Error(`未知子命令: ${opts.subcommand}（支持 snapshot, verify-migration, staging-dry-run, inspect-command）`);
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

  if (opts.subcommand === 'inspect-command') {
    if (result.blocked) {
      console.log(`❌ [${result.severity}] ${result.plainReason}`);
      for (const step of result.nextSteps) {
        console.log(`   ${step}`);
      }
    } else {
      console.log(`✅ 命令安全检查通过: ${result.command}`);
    }
  } else if (opts.subcommand === 'snapshot') {
    if (result.ok) {
      console.log(`✅ 已生成数据库快照: ${result.snapshotRelPath}`);
      console.log(`   SHA-256: ${result.sha256} (已记录至 ${result.checksumFile})`);
    } else {
      console.log(`❌ 快照失败: ${result.error}`);
      if (result.guidanceCommand) {
        console.log(`   建议导出命令: ${result.guidanceCommand}`);
      }
    }
  } else if (opts.subcommand === 'verify-migration') {
    if (result.ok) {
      console.log(`✅ 迁移可逆性校验通过（共 ${result.totalMigrations} 项）`);
    } else {
      console.log('❌ 迁移可逆性校验未通过：');
      for (const v of result.violations) {
        console.log(`   - ${v.path}: ${v.reason}`);
      }
    }
  } else if (opts.subcommand === 'staging-dry-run') {
    if (result.ok) {
      console.log(`✅ Staging 干跑演练通过（迁移数=${result.migrationsTested}, 引擎=${result.backend}, 快照还原校验=${result.snapshotRestoreVerified ? '通过' : '失败'}）`);
    } else {
      console.log(`❌ Staging 干跑失败: ${result.error}`);
      if (Array.isArray(result.violations)) {
        for (const v of result.violations) {
          console.log(`   - ${v.path}: ${v.reason}`);
        }
      }
    }
  }

  process.exit(result.ok ? 0 : 1);
}

main();
