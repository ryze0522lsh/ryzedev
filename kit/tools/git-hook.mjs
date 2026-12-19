#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  tryGit,
  tryGitRaw,
  expandEqualsArgs,
  buildGitEnv,
  readJsonSafe,
  normalizeRel,
  isKitSourceRepo,
} from './lib/fs-git.mjs';
import {
  scanBufferForSecrets,
  isBlockedEnvFile,
  resolveMaxFileBytes,
  isRuntimeExcluded,
  formatBytes,
} from './lib/secret-scan.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PRE_COMMIT_START_MARKER = '# dev-coach-pre-commit:start';
const PRE_COMMIT_END_MARKER = '# dev-coach-pre-commit:end';

function printHelp() {
  console.log('用法:');
  console.log('  node kit/tools/git-hook.mjs install [--target <dir>] [--engine-root <dir>] [--force] [--json]');
  console.log('  node kit/tools/git-hook.mjs uninstall [--target <dir>] [--json]');
  console.log('  node kit/tools/git-hook.mjs run [--target <dir>] [--engine-root <dir>] [--json]');
  console.log('  node kit/tools/git-hook.mjs status [--target <dir>] [--json]');
}

function resolveEngineRoot(projectRoot, explicitEngineRoot) {
  const candidates = [];
  if (explicitEngineRoot) {
    candidates.push(path.resolve(explicitEngineRoot));
  }
  if (process.env.DEV_COACH_ENGINE_DIR && process.env.DEV_COACH_ENGINE_DIR.trim()) {
    candidates.push(path.resolve(process.env.DEV_COACH_ENGINE_DIR.trim()));
  }
  const state = readJsonSafe(path.join(projectRoot, '.dev-coach', 'state.json'));
  if (state && typeof state.engineRoot === 'string' && state.engineRoot.trim()) {
    candidates.push(path.resolve(state.engineRoot.trim()));
  }
  candidates.push(path.join(os.homedir(), '.dev-coach-engine'));
  const parentRepo = path.resolve(__dirname, '../..');
  if (isKitSourceRepo(parentRepo) || fs.existsSync(path.join(parentRepo, 'kit', 'tools', 'spec-check.mjs'))) {
    candidates.push(parentRepo);
  }

  for (const dir of candidates) {
    if (dir && fs.existsSync(dir)) {
      return dir;
    }
  }
  return explicitEngineRoot ? path.resolve(explicitEngineRoot) : parentRepo;
}

function resolveHookScriptPath(projectRoot, explicitEngineRoot) {
  if (explicitEngineRoot) {
    const explicitScript = path.join(path.resolve(explicitEngineRoot), 'kit', 'tools', 'git-hook.mjs');
    if (fs.existsSync(explicitScript)) {
      return explicitScript;
    }
  }
  const state = readJsonSafe(path.join(projectRoot, '.dev-coach', 'state.json'));
  if (!state || state.engineMode !== 'global') {
    const localScript = path.join(projectRoot, '.dev-coach', 'scripts', 'git-hook.mjs');
    if (fs.existsSync(localScript)) {
      return localScript;
    }
  }
  const engineRoot = resolveEngineRoot(projectRoot, explicitEngineRoot);
  const engineScript = path.join(engineRoot, 'kit', 'tools', 'git-hook.mjs');
  if (fs.existsSync(engineScript)) {
    return engineScript;
  }
  return __filename;
}

function resolveSpecCheckPath(projectRoot, explicitEngineRoot) {
  const state = readJsonSafe(path.join(projectRoot, '.dev-coach', 'state.json'));
  const candidates = [];
  if (!state || state.engineMode !== 'global') {
    candidates.push(path.join(projectRoot, '.dev-coach', 'scripts', 'spec-check.mjs'));
  }
  const engineRoot = resolveEngineRoot(projectRoot, explicitEngineRoot);
  candidates.push(path.join(engineRoot, 'kit', 'tools', 'spec-check.mjs'));
  candidates.push(path.join(__dirname, 'spec-check.mjs'));
  candidates.push(path.join(projectRoot, '.dev-coach', 'scripts', 'spec-check.mjs'));

  for (const p of candidates) {
    if (p && fs.existsSync(p)) {
      return p;
    }
  }
  return null;
}

function resolveHooksDir(projectRoot) {
  const inside = tryGit(projectRoot, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.out.trim() !== 'true') {
    return {
      ok: false,
      isGitRepo: false,
      error: `当前目录不是有效的 Git 仓库 (${projectRoot})`,
    };
  }
  const res = tryGit(projectRoot, ['rev-parse', '--git-path', 'hooks']);
  if (!res.ok || !res.out.trim()) {
    return {
      ok: false,
      isGitRepo: true,
      error: `无法解析 Git hooks 目录: ${res.stderr || res.out}`,
    };
  }
  const raw = res.out.trim();
  const hooksDir = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(projectRoot, raw);
  return {
    ok: true,
    isGitRepo: true,
    hooksDir,
    hookPath: path.join(hooksDir, 'pre-commit'),
  };
}

function buildHookBlock(scriptPath) {
  const forwardSlash = String(scriptPath).replace(/\\/g, '/').replace(/'/g, "'\\''");
  return [
    PRE_COMMIT_START_MARKER,
    `node '${forwardSlash}' run || exit $?`,
    PRE_COMMIT_END_MARKER,
  ].join('\n');
}

function extractInstalledScriptPath(blockText) {
  const m = /node\s+'([^']+)'\s+run/.exec(blockText);
  return m ? m[1] : null;
}

function inspectHookFile(hookPath) {
  if (!fs.existsSync(hookPath)) {
    return {
      exists: false,
      isSymlink: false,
      installed: false,
      validMarkers: false,
      scriptPath: null,
      executable: false,
      content: '',
    };
  }
  const lst = fs.lstatSync(hookPath);
  const isSymlink = lst.isSymbolicLink();
  let executable = process.platform === 'win32';
  if (!executable) {
    try {
      fs.accessSync(hookPath, fs.constants.X_OK);
      executable = true;
    } catch {
      executable = false;
    }
  }
  const raw = fs.readFileSync(hookPath, 'utf8').replace(/\r\n/g, '\n');
  const startIdx = raw.indexOf(PRE_COMMIT_START_MARKER);
  const endIdx = raw.indexOf(PRE_COMMIT_END_MARKER);
  const hasStart = startIdx !== -1;
  const hasEnd = endIdx !== -1;
  const validMarkers = hasStart && hasEnd && endIdx > startIdx;
  const installed = validMarkers;
  const scriptPath = validMarkers
    ? extractInstalledScriptPath(raw.slice(startIdx, endIdx + PRE_COMMIT_END_MARKER.length))
    : null;

  return {
    exists: true,
    isSymlink,
    installed,
    hasStart,
    hasEnd,
    validMarkers,
    scriptPath,
    executable,
    content: raw,
  };
}

function stripMarkerBlock(rawContent) {
  let out = rawContent.replace(/\r\n/g, '\n');
  while (true) {
    const startIdx = out.indexOf(PRE_COMMIT_START_MARKER);
    if (startIdx === -1) break;
    const endIdx = out.indexOf(PRE_COMMIT_END_MARKER, startIdx + PRE_COMMIT_START_MARKER.length);
    if (endIdx === -1) break;
    const before = out.slice(0, startIdx).replace(/\n+$/, '');
    const after = out.slice(endIdx + PRE_COMMIT_END_MARKER.length).replace(/^\n+/, '');
    if (before && after) {
      out = `${before}\n\n${after}`;
    } else if (before) {
      out = before;
    } else {
      out = after;
    }
  }
  return out;
}

function cmdInstall(projectRoot, options = {}) {
  const resolved = resolveHooksDir(projectRoot);
  if (!resolved.ok) {
    throw new Error(resolved.error);
  }
  const { hooksDir, hookPath } = resolved;
  const scriptPath = resolveHookScriptPath(projectRoot, options.engineRoot);
  const block = buildHookBlock(scriptPath);

  fs.mkdirSync(hooksDir, { recursive: true });

  const info = inspectHookFile(hookPath);
  if (info.isSymlink && !options.force) {
    throw new Error(`pre-commit 是符号链接 (${hookPath})，如需覆盖请附加 --force`);
  }

  let nextContent = '';
  let preservedUserHook = false;

  if (!info.exists) {
    nextContent = `#!/bin/sh\n${block}\n`;
  } else {
    let existing = info.content;
    if ((info.hasStart || info.hasEnd) && !info.validMarkers) {
      if (!options.force) {
        throw new Error(`检测到不完整的 pre-commit 标记块 (${hookPath})，请使用 --force 修复`);
      }
      existing = existing
        .split('\n')
        .filter((line) => line.trim() !== PRE_COMMIT_START_MARKER && line.trim() !== PRE_COMMIT_END_MARKER)
        .join('\n');
    }

    if (info.validMarkers) {
      const startIdx = existing.indexOf(PRE_COMMIT_START_MARKER);
      const endIdx = existing.indexOf(PRE_COMMIT_END_MARKER, startIdx + PRE_COMMIT_START_MARKER.length);
      const before = existing.slice(0, startIdx);
      const after = existing.slice(endIdx + PRE_COMMIT_END_MARKER.length);
      const combined = `${before}${block}${after}`;
      nextContent = combined.startsWith('#!') ? combined : `#!/bin/sh\n${combined}`;
      const stripped = stripMarkerBlock(nextContent)
        .split('\n')
        .filter((line) => line.trim() && !line.trim().startsWith('#!'));
      preservedUserHook = stripped.length > 0;
    } else {
      const trimmed = existing.trim();
      if (!trimmed) {
        nextContent = `#!/bin/sh\n${block}\n`;
      } else if (existing.startsWith('#!')) {
        const firstNewline = existing.indexOf('\n');
        if (firstNewline === -1) {
          nextContent = `${existing}\n${block}\n`;
        } else {
          const shebang = existing.slice(0, firstNewline);
          const body = existing.slice(firstNewline + 1).replace(/^\n+/, '');
          preservedUserHook = body.trim().length > 0;
          nextContent = body.trim()
            ? `${shebang}\n${block}\n\n${body.replace(/\n+$/, '')}\n`
            : `${shebang}\n${block}\n`;
        }
      } else {
        preservedUserHook = true;
        nextContent = `#!/bin/sh\n${block}\n\n${existing.replace(/^\n+/, '').replace(/\n+$/, '')}\n`;
      }
    }
  }

  nextContent = nextContent.replace(/\r\n/g, '\n');
  if (!nextContent.endsWith('\n')) {
    nextContent += '\n';
  }
  if (info.isSymlink && options.force) {
    fs.unlinkSync(hookPath);
  }
  fs.writeFileSync(hookPath, nextContent, 'utf8');
  try {
    fs.chmodSync(hookPath, 0o755);
  } catch {
    // ignore on filesystems that reject chmod
  }

  const result = {
    ok: true,
    installed: true,
    projectRoot,
    hooksDir,
    hookPath,
    scriptPath: scriptPath.replace(/\\/g, '/'),
    preservedUserHook,
  };
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`✅ 已安装 Git pre-commit 守卫钩子：${hookPath}`);
    console.log(`   执行脚本：${result.scriptPath}`);
  }
  return result;
}

function cmdUninstall(projectRoot, options = {}) {
  const resolved = resolveHooksDir(projectRoot);
  if (!resolved.ok) {
    throw new Error(resolved.error);
  }
  const { hooksDir, hookPath } = resolved;
  const info = inspectHookFile(hookPath);

  if (!info.exists || (!info.hasStart && !info.hasEnd)) {
    const result = {
      ok: true,
      uninstalled: false,
      reason: 'not-installed',
      projectRoot,
      hooksDir,
      hookPath,
      removedFile: false,
      preservedUserHook: info.exists,
    };
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`ℹ️ 未检测到 dev-coach pre-commit 守卫钩子 (${hookPath})。`);
    }
    return result;
  }

  let remaining = stripMarkerBlock(info.content);
  if (remaining.includes(PRE_COMMIT_START_MARKER) || remaining.includes(PRE_COMMIT_END_MARKER)) {
    remaining = remaining
      .split('\n')
      .filter((line) => line.trim() !== PRE_COMMIT_START_MARKER && line.trim() !== PRE_COMMIT_END_MARKER)
      .join('\n');
  }

  const meaningfulLines = remaining
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^#!/.test(line));

  let removedFile = false;
  let preservedUserHook = false;

  if (meaningfulLines.length === 0) {
    fs.rmSync(hookPath, { force: true });
    removedFile = true;
  } else {
    const clean = remaining.replace(/\r\n/g, '\n').replace(/\n+$/, '') + '\n';
    fs.writeFileSync(hookPath, clean, 'utf8');
    try {
      fs.chmodSync(hookPath, 0o755);
    } catch {
      // ignore
    }
    preservedUserHook = true;
  }

  const result = {
    ok: true,
    uninstalled: true,
    projectRoot,
    hooksDir,
    hookPath,
    removedFile,
    preservedUserHook,
  };
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (removedFile) {
    console.log(`✅ 已卸载 Git pre-commit 守卫钩子并移除空钩子文件：${hookPath}`);
  } else {
    console.log(`✅ 已从 Git pre-commit 中移除 dev-coach 守卫区块（保留既有用户钩子）：${hookPath}`);
  }
  return result;
}

function cmdStatus(projectRoot, options = {}) {
  const resolved = resolveHooksDir(projectRoot);
  if (!resolved.ok) {
    const result = {
      ok: true,
      isGitRepo: resolved.isGitRepo,
      installed: false,
      projectRoot,
      hooksDir: null,
      hookPath: null,
      exists: false,
      executable: false,
      scriptPath: null,
      error: resolved.error,
    };
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`ℹ️ ${resolved.error}`);
    }
    return result;
  }

  const { hooksDir, hookPath } = resolved;
  const info = inspectHookFile(hookPath);
  const result = {
    ok: true,
    isGitRepo: true,
    installed: info.installed,
    projectRoot,
    hooksDir,
    hookPath,
    exists: info.exists,
    executable: info.executable,
    validMarkers: info.validMarkers,
    scriptPath: info.scriptPath,
  };
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (info.installed) {
    console.log(`✅ Git pre-commit 守卫已安装：${hookPath}`);
    if (info.scriptPath) {
      console.log(`   脚本路径：${info.scriptPath}`);
    }
  } else {
    console.log(`ℹ️ Git pre-commit 守卫未安装（钩子路径：${hookPath}）。`);
  }
  return result;
}

function listStagedFiles(projectRoot) {
  const hasHead = tryGit(projectRoot, ['rev-parse', '--verify', 'HEAD']).ok;
  const res = hasHead
    ? tryGitRaw(projectRoot, ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'])
    : tryGitRaw(projectRoot, ['ls-files', '-z']);
  if (!res.ok) {
    return {
      ok: false,
      hasHead,
      error: `读取 Git 暂存区文件失败: ${res.stderr || res.out}`,
      files: [],
    };
  }
  const seen = new Set();
  const files = [];
  for (const raw of String(res.out || '').split('\0')) {
    if (!raw) continue;
    const rel = normalizeRel(raw);
    if (!rel || isRuntimeExcluded(rel) || seen.has(rel)) continue;
    seen.add(rel);
    files.push(rel);
  }
  return { ok: true, hasHead, files: files.sort() };
}

function getStagedEntryMode(projectRoot, rel) {
  const res = tryGitRaw(projectRoot, ['ls-files', '--stage', '-z', '--', rel]);
  if (!res.ok || !res.out) return null;
  const first = String(res.out).split('\0')[0];
  if (!first) return null;
  const m = /^(\d{6})\s+/.exec(first);
  return m ? m[1] : null;
}

function getStagedBlobSize(projectRoot, rel) {
  const res = tryGit(projectRoot, ['cat-file', '-s', `:${rel}`]);
  if (!res.ok) return null;
  const parsed = Number.parseInt(res.out.trim(), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function readStagedBlobBuffer(projectRoot, rel, maxBytes) {
  try {
    const buf = execFileSync('git', ['-c', 'core.quotepath=false', 'show', `:${rel}`], {
      cwd: projectRoot,
      encoding: 'buffer',
      maxBuffer: Math.max(maxBytes + 1024 * 1024, 16 * 1024 * 1024),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildGitEnv(),
    });
    return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  } catch {
    return null;
  }
}

function discoverActivePlanSlugs(projectRoot) {
  const activeDir = path.join(projectRoot, 'specs', 'active');
  if (!fs.existsSync(activeDir)) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(activeDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((slug) => {
      const planPath = path.join(activeDir, slug, 'plan.md');
      try {
        return fs.existsSync(planPath) && fs.statSync(planPath).isFile();
      } catch {
        return false;
      }
    })
    .sort();
}

function invokeSpecCheckStaged(specCheckPath, projectRoot, slug) {
  const cliArgs = [specCheckPath, slug, '--check-scope', '--staged', '--target', projectRoot, '--json'];
  try {
    const out = execFileSync(process.execPath, cliArgs, {
      cwd: projectRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    return JSON.parse(out);
  } catch (err) {
    const stdout = err && err.stdout ? String(err.stdout).trim() : '';
    if (stdout) {
      try {
        return JSON.parse(stdout);
      } catch {
        // fall through
      }
    }
    return {
      ok: false,
      slug,
      scopeCheck: {
        ok: false,
        slug,
        errors: [
          (err && err.stderr ? String(err.stderr).trim() : '') ||
            (err && err.message) ||
            'spec-check.mjs 执行失败',
        ],
        outOfScopeFiles: [],
        forbiddenViolations: [],
        checkedFiles: [],
      },
    };
  }
}

function evaluateStagedScope(projectRoot, explicitEngineRoot) {
  const activePlanSlugs = discoverActivePlanSlugs(projectRoot);
  if (activePlanSlugs.length === 0) {
    return {
      ok: true,
      skipped: true,
      reason: '没有活跃的 specs/active/<slug>/plan.md 提案，已跳过爆炸半径校验',
      blocked: [],
    };
  }

  const specCheckPath = resolveSpecCheckPath(projectRoot, explicitEngineRoot);
  if (!specCheckPath) {
    return {
      ok: false,
      skipped: false,
      error: '检测到活跃 plan.md，但未找到 spec-check.mjs 脚本',
      blocked: [
        {
          path: 'specs/active',
          reason: 'scope-check-missing',
          detail: '未找到 spec-check.mjs 脚本，无法执行暂存区爆炸半径校验',
          staged: true,
        },
      ],
    };
  }

  const mp = readJsonSafe(path.join(projectRoot, '.dev-coach', 'milestone-progress.json'));
  const mpSlug = mp && typeof mp.slug === 'string' ? mp.slug.trim() : '';

  if ((mpSlug && activePlanSlugs.includes(mpSlug)) || activePlanSlugs.length === 1) {
    const targetSlug = mpSlug && activePlanSlugs.includes(mpSlug) ? mpSlug : activePlanSlugs[0];
    const res = invokeSpecCheckStaged(specCheckPath, projectRoot, targetSlug);
    const sc = res.scopeCheck || {};
    if (res.ok || sc.skipped) {
      return {
        ok: true,
        skipped: Boolean(sc.skipped),
        slug: targetSlug,
        scopeCheck: sc,
        blocked: [],
      };
    }

    const blocked = [];
    for (const v of sc.forbiddenViolations || []) {
      blocked.push({
        path: v.file,
        reason: 'scope-forbidden',
        slug: targetSlug,
        matchedRule: v.matchedRule,
        detail: `触碰 [${targetSlug}] plan.md 禁止清单 (${v.matchedRule})`,
        staged: true,
      });
    }
    for (const f of sc.outOfScopeFiles || []) {
      blocked.push({
        path: f,
        reason: 'out-of-scope',
        slug: targetSlug,
        detail: `超出 [${targetSlug}] plan.md 预计新增/修改的文件白名单`,
        staged: true,
      });
    }
    for (const errMsg of sc.errors || []) {
      blocked.push({
        path: `specs/active/${targetSlug}/plan.md`,
        reason: 'scope-config-error',
        slug: targetSlug,
        detail: errMsg,
        staged: true,
      });
    }
    if (blocked.length === 0) {
      blocked.push({
        path: `specs/active/${targetSlug}/plan.md`,
        reason: 'scope-rejected',
        slug: targetSlug,
        detail: `[${targetSlug}] 暂存区爆炸半径校验未通过`,
        staged: true,
      });
    }

    return {
      ok: false,
      skipped: false,
      slug: targetSlug,
      scopeCheck: sc,
      blocked,
    };
  }

  // Multiple active plan.md proposals without an active milestone-progress.json match:
  // allow if staged files satisfy at least one valid active plan.md proposal without violating scope.
  const reports = activePlanSlugs.map((slug) => ({
    slug,
    res: invokeSpecCheckStaged(specCheckPath, projectRoot, slug),
  }));

  const passing = reports.find((r) => r.res.ok || r.res.scopeCheck?.skipped);
  if (passing) {
    return {
      ok: true,
      skipped: Boolean(passing.res.scopeCheck?.skipped),
      slug: passing.slug,
      evaluatedSlugs: activePlanSlugs,
      scopeCheck: passing.res.scopeCheck,
      blocked: [],
    };
  }

  const validReports = reports.filter(
    (r) => r.res.scopeCheck && (!Array.isArray(r.res.scopeCheck.errors) || r.res.scopeCheck.errors.length === 0)
  );
  if (validReports.length === 0) {
    const blocked = [];
    for (const r of reports) {
      for (const errMsg of r.res.scopeCheck?.errors || []) {
        blocked.push({
          path: `specs/active/${r.slug}/plan.md`,
          reason: 'scope-config-error',
          slug: r.slug,
          detail: errMsg,
          staged: true,
        });
      }
    }
    return {
      ok: false,
      skipped: false,
      evaluatedSlugs: activePlanSlugs,
      blocked,
    };
  }

  const allCheckedFiles = new Set();
  for (const r of validReports) {
    for (const f of r.res.scopeCheck.checkedFiles || []) {
      allCheckedFiles.add(f);
    }
    for (const v of r.res.scopeCheck.forbiddenViolations || []) {
      if (v && v.file) {
        allCheckedFiles.add(v.file);
      }
    }
  }

  const blocked = [];
  for (const file of [...allCheckedFiles].sort()) {
    const acceptedByAny = validReports.some((r) => {
      const sc = r.res.scopeCheck;
      const inChecked = (sc.checkedFiles || []).includes(file);
      const isOut = (sc.outOfScopeFiles || []).includes(file);
      const isForbid = (sc.forbiddenViolations || []).some((v) => v.file === file);
      return inChecked && !isOut && !isForbid;
    });
    if (acceptedByAny) continue;

    const forbidHits = [];
    for (const r of validReports) {
      for (const v of r.res.scopeCheck.forbiddenViolations || []) {
        if (v.file === file) {
          forbidHits.push(`[${r.slug}] ${v.matchedRule}`);
        }
      }
    }
    if (forbidHits.length > 0) {
      blocked.push({
        path: file,
        reason: 'scope-forbidden',
        detail: `触碰活跃提案禁止清单: ${forbidHits.join('；')}`,
        staged: true,
      });
    } else {
      blocked.push({
        path: file,
        reason: 'out-of-scope',
        detail: `未命中任何活跃提案 (${activePlanSlugs.join(', ')}) 的 plan.md 白名单`,
        staged: true,
      });
    }
  }

  return {
    ok: blocked.length === 0,
    skipped: false,
    evaluatedSlugs: activePlanSlugs,
    blocked,
  };
}

function cmdRun(projectRoot, options = {}) {
  const inside = tryGit(projectRoot, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.out.trim() !== 'true') {
    throw new Error(`当前目录不是有效的 Git 仓库 (${projectRoot})`);
  }

  const stagedRes = listStagedFiles(projectRoot);
  if (!stagedRes.ok) {
    throw new Error(stagedRes.error);
  }

  const maxFileBytes = resolveMaxFileBytes();
  const securityBlocked = [];

  for (const rel of stagedRes.files) {
    if (isBlockedEnvFile(rel)) {
      securityBlocked.push({
        path: rel,
        reason: 'env-file',
        detail: '敏感环境配置文件 (.env*) 禁止提交进 Git 历史',
        staged: true,
      });
      continue;
    }

    const mode = getStagedEntryMode(projectRoot, rel);
    if (mode === '160000' || mode === '120000') {
      continue;
    }

    const blobSize = getStagedBlobSize(projectRoot, rel);
    if (blobSize === null) continue;
    if (blobSize > maxFileBytes) {
      securityBlocked.push({
        path: rel,
        reason: 'large-file',
        detail: `暂存文件体积 ${formatBytes(blobSize)} 超过上限 ${formatBytes(maxFileBytes)}`,
        bytes: blobSize,
        maxBytes: maxFileBytes,
        staged: true,
      });
      continue;
    }

    const buf = readStagedBlobBuffer(projectRoot, rel, maxFileBytes);
    if (!buf) continue;
    const secretHits = scanBufferForSecrets(buf, rel);
    if (secretHits.length > 0) {
      const first = secretHits[0];
      securityBlocked.push({
        path: rel,
        reason: 'hardcoded-secret',
        line: first.line,
        rule: first.rule,
        sample: first.sample,
        detail: `第 ${first.line} 行检测到${first.detail}`,
        staged: true,
      });
    }
  }

  const scopeEval = evaluateStagedScope(projectRoot, options.engineRoot);
  const allBlocked = [...securityBlocked, ...(scopeEval.blocked || [])];
  const ok = allBlocked.length === 0;

  const guidance = [];
  if (securityBlocked.some((b) => b.reason === 'env-file')) {
    guidance.push('请执行 git reset HEAD <file> 取消暂存敏感 .env* 文件，并将其加入 .gitignore');
  }
  if (securityBlocked.some((b) => b.reason === 'large-file')) {
    guidance.push('请取消暂存超限大文件并将其加入 .gitignore（或改用 Git LFS / 调整 DEV_COACH_CHECKPOINT_MAX_BYTES）');
  }
  if (securityBlocked.some((b) => b.reason === 'hardcoded-secret')) {
    guidance.push('请移除暂存内容中的硬编码密钥/密码并重新 git add（改用环境变量读取）');
  }
  if ((scopeEval.blocked || []).length > 0) {
    guidance.push('请仅暂存当前活跃 plan.md 白名单内的文件，或先更新并确认 plan.md 影响范围后再提交');
  }

  const result = {
    ok,
    projectRoot,
    stagedCount: stagedRes.files.length,
    blocked: allBlocked,
    securityBlocked,
    scopeCheck: scopeEval,
    guidance,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    if (!ok) process.exit(1);
    return result;
  }

  if (!ok) {
    console.error(`❌ dev-coach pre-commit 拦截：发现 ${allBlocked.length} 项违规，已阻止本次 git commit：`);
    for (const item of allBlocked) {
      console.error(`  - ${item.path}${item.line ? `:${item.line}` : ''} [${item.reason}]: ${item.detail}`);
    }
    if (guidance.length > 0) {
      console.error('处理建议：');
      for (const g of guidance) {
        console.error(`  * ${g}`);
      }
    }
    process.exit(1);
  }

  console.log(`✅ dev-coach pre-commit 检查通过（已校验暂存文件: ${stagedRes.files.length}）`);
  return result;
}

function parseCliArgs(rawArgs) {
  const args = expandEqualsArgs(rawArgs);
  let cmd = null;
  let targetDir = null;
  let engineRoot = null;
  let force = false;
  let asJson = false;
  let help = false;
  const positional = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--json') {
      asJson = true;
      continue;
    }
    if (arg === '--force') {
      force = true;
      continue;
    }
    if (arg === '--target') {
      const nextVal = args[i + 1];
      if (!nextVal || nextVal.startsWith('-')) {
        throw new Error('--target 缺少目标项目目录路径');
      }
      targetDir = path.resolve(nextVal);
      i += 1;
      continue;
    }
    if (arg === '--engine-root') {
      const nextVal = args[i + 1];
      if (!nextVal || nextVal.startsWith('-')) {
        throw new Error('--engine-root 缺少引擎根目录路径');
      }
      engineRoot = path.resolve(nextVal);
      i += 1;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
    if (!cmd) {
      cmd = arg;
    } else {
      positional.push(arg);
    }
  }

  return { cmd, targetDir, engineRoot, force, asJson, help, positional };
}

function resolveRunProjectRoot(explicitTargetDir) {
  if (explicitTargetDir) {
    return explicitTargetDir;
  }
  const topRes = tryGit(process.cwd(), ['rev-parse', '--show-toplevel']);
  if (topRes.ok && topRes.out.trim()) {
    return path.resolve(topRes.out.trim());
  }
  return path.resolve(process.cwd());
}

function main() {
  const rawArgs = process.argv.slice(2);
  let fallbackAsJson = rawArgs.includes('--json');

  try {
    const { cmd, targetDir, engineRoot, force, asJson, help, positional } = parseCliArgs(rawArgs);
    fallbackAsJson = asJson;

    if (help || !cmd) {
      printHelp();
      process.exit(0);
    }

    if (positional.length > 0) {
      throw new Error(`存在未识别的多余参数: ${positional.join(' ')}`);
    }

    const projectRoot = cmd === 'run' ? resolveRunProjectRoot(targetDir) : path.resolve(targetDir || process.cwd());
    if (!fs.existsSync(projectRoot) || !fs.statSync(projectRoot).isDirectory()) {
      throw new Error(`目标项目目录不存在或不是有效目录: ${projectRoot}`);
    }

    if (cmd === 'install') {
      cmdInstall(projectRoot, { engineRoot, force, json: asJson });
    } else if (cmd === 'uninstall') {
      cmdUninstall(projectRoot, { json: asJson });
    } else if (cmd === 'status') {
      cmdStatus(projectRoot, { json: asJson });
    } else if (cmd === 'run') {
      cmdRun(projectRoot, { engineRoot, json: asJson });
    } else {
      throw new Error(`未知子命令: ${cmd}（支持: install, uninstall, run, status）`);
    }
  } catch (err) {
    if (fallbackAsJson) {
      console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
    } else {
      console.error(`❌ ${err.message}`);
    }
    process.exit(1);
  }
}

main();
