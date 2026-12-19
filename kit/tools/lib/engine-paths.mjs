import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as constants from './constants.mjs';
import { isSameDir, readJsonSafe, rmDirRobust } from './fs-git.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_ENGINE_DIR_NAME = constants.DEFAULT_ENGINE_DIR_NAME || '.dev-coach-engine';
export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

export const GLOBAL_ENGINE_ASSETS = Object.freeze([
  'package.json',
  'scripts',
  'clients/pet-shell',
  'kit/tools',
  'kit/skills',
  'kit/rules',
  'kit/commands',
  'kit/agents',
  'kit/adapters',
  'kit/specs-init',
  'qa-kit/tools',
  'qa-kit/skills',
  'qa-kit/rules',
  'qa-kit/commands',
  'qa-kit/qa-init',
]);

const TRANSIENT_FS_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES']);
const READONLY_FS_ERRORS = new Set(['EROFS', 'EACCES', 'EPERM', 'ROFS']);
const SLEEP_VIEW = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(SLEEP_VIEW, 0, 0, Math.max(1, ms));
}

function renameWithRetry(fromPath, toPath, maxAttempts = 8) {
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      fs.renameSync(fromPath, toPath);
      return;
    } catch (err) {
      lastErr = err;
      if (!err || !TRANSIENT_FS_ERRORS.has(err.code) || attempt === maxAttempts - 1) {
        throw err;
      }
      sleepSync(25 * (attempt + 1));
    }
  }
  throw lastErr;
}

function withEngineLock(lockPath, fn, options = {}) {
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 15000;
  const staleMs = Number.isInteger(options.staleMs) && options.staleMs > 0 ? options.staleMs : 60000;
  const lockDir = path.dirname(lockPath);
  fs.mkdirSync(lockDir, { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let acquired = false;
  let lastErr = null;
  let permErrCount = 0;

  while (!acquired) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(fd, `${process.pid}\n`);
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
    } catch (err) {
      lastErr = err;
      if (err && (err.code === 'EEXIST' || err.code === 'EISDIR')) {
        permErrCount = 0;
        let handled = false;
        try {
          const stat = fs.lstatSync(lockPath);
          if (stat.isSymbolicLink() || (err.code === 'EEXIST' && Date.now() - stat.mtimeMs > staleMs)) {
            handled = true;
            try {
              fs.unlinkSync(lockPath);
            } catch {
              fs.rmSync(lockPath, { recursive: true, force: true });
            }
          }
        } catch {
          // lock vanished or cannot be lstat'd
        }
        if (err.code === 'EISDIR' && !handled) {
          throw err;
        }
      } else if (!err || !TRANSIENT_FS_ERRORS.has(err.code)) {
        throw err;
      } else if (err.code === 'EACCES' || err.code === 'EPERM') {
        try {
          fs.accessSync(lockDir, fs.constants.W_OK);
        } catch (accessErr) {
          if (accessErr && READONLY_FS_ERRORS.has(accessErr.code)) {
            throw accessErr;
          }
        }
        permErrCount += 1;
        if (permErrCount >= 5 && !fs.existsSync(lockPath)) {
          throw err;
        }
      } else {
        permErrCount = 0;
      }

      if (Date.now() >= deadline) {
        const detail =
          lastErr && lastErr.message
            ? ` (${lastErr.code ? `${lastErr.code}: ` : ''}${lastErr.message})`
            : '';
        const timeoutErr = new Error(`等待全局引擎锁超时: ${path.basename(lockPath)}${detail}`);
        if (lastErr) {
          if (typeof lastErr.code === 'string') timeoutErr.code = lastErr.code;
          timeoutErr.cause = lastErr;
        }
        throw timeoutErr;
      }
      sleepSync(15 + Math.floor(Math.random() * 25));
    }
  }

  try {
    return fn();
  } finally {
    try {
      fs.rmSync(lockPath, { force: true });
    } catch {
      // ignore lock cleanup failure
    }
  }
}

function parseEngineModeFlag(rawMode) {
  if (typeof rawMode !== 'string') return null;
  const normalized = rawMode.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'global' || normalized === 'lightweight') return true;
  if (normalized === 'full' || normalized === 'full-copy') return false;
  return null;
}

export function resolveDefaultGlobalEngineDir() {
  const envDir = process.env.DEV_COACH_ENGINE_DIR;
  if (typeof envDir === 'string' && envDir.trim()) {
    return path.resolve(envDir.trim());
  }
  return path.join(os.homedir(), DEFAULT_ENGINE_DIR_NAME);
}

export function resolveEngineRoot(projectRoot, explicitEngineRoot) {
  if (typeof explicitEngineRoot === 'string' && explicitEngineRoot.trim()) {
    return path.resolve(explicitEngineRoot.trim());
  }

  const envDir = process.env.DEV_COACH_ENGINE_DIR;
  if (typeof envDir === 'string' && envDir.trim()) {
    return path.resolve(envDir.trim());
  }

  if (typeof projectRoot === 'string' && projectRoot.trim()) {
    const resolvedProjectRoot = path.resolve(projectRoot.trim());
    const state = readJsonSafe(path.join(resolvedProjectRoot, '.dev-coach', 'state.json'));
    if (state && typeof state.engineRoot === 'string' && state.engineRoot.trim()) {
      const rawEngineRoot = state.engineRoot.trim();
      const stateEngineRoot = path.isAbsolute(rawEngineRoot)
        ? path.resolve(rawEngineRoot)
        : path.resolve(resolvedProjectRoot, rawEngineRoot);
      if (fs.existsSync(stateEngineRoot)) {
        return stateEngineRoot;
      }
    }
  }

  const homeEngineDir = path.join(os.homedir(), DEFAULT_ENGINE_DIR_NAME);
  if (fs.existsSync(homeEngineDir)) {
    return homeEngineDir;
  }

  return REPO_ROOT;
}

export function isGlobalEngineMode(projectRoot, explicitMode) {
  const fromExplicit = parseEngineModeFlag(explicitMode);
  if (fromExplicit !== null) return fromExplicit;

  const fromEnv = parseEngineModeFlag(process.env.DEV_COACH_ENGINE_MODE);
  if (fromEnv !== null) return fromEnv;

  if (typeof projectRoot === 'string' && projectRoot.trim()) {
    const statePath = path.join(path.resolve(projectRoot.trim()), '.dev-coach', 'state.json');
    const state = readJsonSafe(statePath);
    const fromState = parseEngineModeFlag(state?.engineMode);
    if (fromState !== null) return fromState;
  }

  return false;
}

export function resolveToolPath(projectRoot, toolRelName, engineRoot) {
  const rawRel = String(toolRelName || '').trim().replace(/^[./\\]+/, '');
  const rel = rawRel && !path.extname(rawRel) ? `${rawRel}.mjs` : rawRel;
  if (!rel) {
    throw new Error('resolveToolPath 需要非空的 toolRelName');
  }

  const resolvedProjectRoot =
    typeof projectRoot === 'string' && projectRoot.trim()
      ? path.resolve(projectRoot.trim())
      : null;

  if (resolvedProjectRoot) {
    const localOverride = path.join(resolvedProjectRoot, '.dev-coach', 'scripts', rel);
    if (fs.existsSync(localOverride)) {
      return localOverride;
    }
  }

  const resolvedEngineRoot = resolveEngineRoot(resolvedProjectRoot, engineRoot);
  const engineKitTool = path.join(resolvedEngineRoot, 'kit', 'tools', rel);
  if (fs.existsSync(engineKitTool)) {
    return engineKitTool;
  }

  const engineQaTool = path.join(resolvedEngineRoot, 'qa-kit', 'tools', rel);
  if (fs.existsSync(engineQaTool)) {
    return engineQaTool;
  }

  const fallbackKitTool = path.join(REPO_ROOT, 'kit', 'tools', rel);
  if (fs.existsSync(fallbackKitTool)) {
    return fallbackKitTool;
  }

  const fallbackQaTool = path.join(REPO_ROOT, 'qa-kit', 'tools', rel);
  if (fs.existsSync(fallbackQaTool)) {
    return fallbackQaTool;
  }

  return fallbackKitTool;
}

export function readGlobalEngineMeta(engineRoot = resolveDefaultGlobalEngineDir()) {
  const resolvedEngine = path.resolve(
    typeof engineRoot === 'string' && engineRoot.trim()
      ? engineRoot.trim()
      : resolveDefaultGlobalEngineDir()
  );
  return readJsonSafe(path.join(resolvedEngine, '.engine-meta.json'));
}

export function syncGlobalEngine(sourceRoot = REPO_ROOT, engineRoot = resolveDefaultGlobalEngineDir(), options = {}) {
  const resolvedSource = path.resolve(
    typeof sourceRoot === 'string' && sourceRoot.trim() ? sourceRoot.trim() : REPO_ROOT
  );
  const resolvedEngine = path.resolve(
    typeof engineRoot === 'string' && engineRoot.trim()
      ? engineRoot.trim()
      : resolveDefaultGlobalEngineDir()
  );

  if (!fs.existsSync(resolvedSource)) {
    throw new Error(`全局引擎源目录不存在: ${resolvedSource}`);
  }

  if (isSameDir(resolvedSource, resolvedEngine)) {
    return {
      ok: true,
      skipped: true,
      reason: 'same-dir',
      engineRoot: resolvedEngine,
      sourceRoot: resolvedSource,
    };
  }

  const parentDir = path.dirname(resolvedEngine);
  const baseName = path.basename(resolvedEngine) || DEFAULT_ENGINE_DIR_NAME;
  const lockPath = path.join(parentDir, `.${baseName}.sync.lock`);

  return withEngineLock(
    lockPath,
    () => {
      fs.mkdirSync(parentDir, { recursive: true });
      const uniqueSuffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const stagingDir = path.join(parentDir, `.${baseName}.staging-${uniqueSuffix}`);
      const backupDir = path.join(parentDir, `.${baseName}.backup-${uniqueSuffix}`);
      const syncedAssets = [];

      try {
        fs.mkdirSync(stagingDir, { recursive: true });
        for (const relAsset of GLOBAL_ENGINE_ASSETS) {
          const srcPath = path.join(resolvedSource, relAsset);
          if (!fs.existsSync(srcPath)) continue;
          const dstPath = path.join(stagingDir, relAsset);
          fs.mkdirSync(path.dirname(dstPath), { recursive: true });
          fs.cpSync(srcPath, dstPath, { recursive: true, force: true });
          syncedAssets.push(relAsset);
        }

        const pkg = readJsonSafe(path.join(resolvedSource, 'package.json'));
        const version =
          pkg && typeof pkg.version === 'string' && pkg.version.trim()
            ? pkg.version.trim()
            : '0.0.0';
        const syncedAt = new Date().toISOString();
        const existingMeta = readJsonSafe(path.join(resolvedEngine, '.engine-meta.json')) || {};
        const pickMetaStr = (val, fallback = null) =>
          typeof val === 'string' && val.trim() ? val.trim() : fallback;
        const meta = {
          schemaVersion: 1,
          version,
          syncedAt,
          sourceRoot: resolvedSource,
          sourceRepo: pickMetaStr(options.sourceRepo, pickMetaStr(existingMeta.sourceRepo, null)),
          sourceBranch: pickMetaStr(options.sourceBranch, pickMetaStr(existingMeta.sourceBranch, null)),
          sourceCommit: pickMetaStr(options.sourceCommit, pickMetaStr(existingMeta.sourceCommit, null)),
        };
        fs.writeFileSync(
          path.join(stagingDir, '.engine-meta.json'),
          JSON.stringify(meta, null, 2) + '\n',
          'utf8'
        );

        const existingGlobalStatePath = path.join(resolvedEngine, 'global-state.json');
        if (fs.existsSync(existingGlobalStatePath)) {
          fs.copyFileSync(existingGlobalStatePath, path.join(stagingDir, 'global-state.json'));
        }
        const hadExisting = fs.existsSync(resolvedEngine);
        if (hadExisting) {
          renameWithRetry(resolvedEngine, backupDir);
          try {
            renameWithRetry(stagingDir, resolvedEngine);
          } catch (swapErr) {
            try {
              if (!fs.existsSync(resolvedEngine) && fs.existsSync(backupDir)) {
                renameWithRetry(backupDir, resolvedEngine);
              }
            } catch {
              // preserve backupDir if rollback also fails
            }
            throw swapErr;
          }
          try {
            rmDirRobust(backupDir);
          } catch {
            // ignore transient backup cleanup failure after successful swap
          }
        } else {
          renameWithRetry(stagingDir, resolvedEngine);
        }

        return {
          ok: true,
          skipped: false,
          engineRoot: resolvedEngine,
          sourceRoot: resolvedSource,
          version,
          syncedAt,
          syncedAssets,
        };
      } finally {
        if (fs.existsSync(stagingDir)) {
          try {
            rmDirRobust(stagingDir);
          } catch {
            // ignore staging cleanup failure
          }
        }
      }
    },
    options
  );
}

export function getProjectStateDirs(projectRoot) {
  const root = path.resolve(
    typeof projectRoot === 'string' && projectRoot.trim() ? projectRoot.trim() : process.cwd()
  );
  return {
    specsDir: path.join(root, 'specs'),
    qaDir: path.join(root, 'qa'),
    devCoachDir: path.join(root, '.dev-coach'),
  };
}
