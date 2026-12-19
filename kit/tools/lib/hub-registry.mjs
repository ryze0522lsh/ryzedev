import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  SUPPORTED_AGENTS,
  SUPPORTED_MODES,
} from './constants.mjs';
import {
  normalizeCanonicalPath,
  resolveCanonicalProjectRoot,
  readJsonSafe,
  sha256Buffer,
  tryGit,
} from './fs-git.mjs';

export const HUB_SCHEMA_VERSION = 2;
export const HUB_PROTOCOL_VERSION = 2;
export const HUB_DEFAULT_PORT = 4174;
export const EVENT_LOG_MAX_BYTES = 2 * 1024 * 1024;
export const EVENT_LOG_MAX_LINES = 2000;
export const VALID_PET_STATES = new Set([
  'sleeping',
  'guarding',
  'warning',
  'blocked',
  'celebrating',
]);

const TRANSIENT_FS_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES']);
const READONLY_FS_ERRORS = new Set(['EROFS', 'EACCES', 'EPERM', 'ROFS']);
const SLEEP_VIEW = new Int32Array(new SharedArrayBuffer(4));
const PROJECT_ID_RE = /^[a-f0-9]{12}$/i;

function sleepSync(ms) {
  Atomics.wait(SLEEP_VIEW, 0, 0, Math.max(1, ms));
}

function sleepAsync(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(1, ms)));
}

export function isReadonlyFsError(err) {
  if (!err) return false;
  const code = typeof err.code === 'string' ? err.code.toUpperCase() : '';
  if (READONLY_FS_ERRORS.has(code)) return true;
  const msg = String(err.message || '');
  if (/(?:EROFS|EACCES|EPERM|read-only file system|permission denied|operation not permitted)/i.test(msg)) {
    return true;
  }
  if (err.cause && err.cause !== err && isReadonlyFsError(err.cause)) {
    return true;
  }
  return false;
}

export function resolveHubDir(overrideDir) {
  if (typeof overrideDir === 'string' && overrideDir.trim()) {
    return path.resolve(overrideDir.trim());
  }
  const envDir = process.env.DEV_COACH_HUB_DIR;
  if (typeof envDir === 'string' && envDir.trim()) {
    return path.resolve(envDir.trim());
  }
  return path.join(os.homedir(), '.dev-coach-hub');
}

export function defaultPersonaForCategory(category) {
  return category === 'ui' ? 'coach-ui-atlas' : 'coach-core-spark';
}

export function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const serialized = JSON.stringify(data, null, 2) + '\n';
  try {
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    let renamed = false;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        fs.renameSync(tmpPath, filePath);
        renamed = true;
        break;
      } catch (err) {
        if (!err || !TRANSIENT_FS_ERRORS.has(err.code) || attempt === 5) {
          break;
        }
        sleepSync(20 * (attempt + 1));
      }
    }
    if (!renamed) {
      fs.writeFileSync(filePath, serialized, 'utf8');
    }
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore temp cleanup failure
      }
    }
  }
}

export function withFileLock(lockPath, fn, options = {}) {
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 10000;
  const staleMs = Number.isInteger(options.staleMs) && options.staleMs > 0 ? options.staleMs : 30000;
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
        const detail = lastErr && lastErr.message
          ? ` (${lastErr.code ? `${lastErr.code}: ` : ''}${lastErr.message})`
          : '';
        const timeoutErr = new Error(`等待 Hub 锁超时: ${path.basename(lockPath)}${detail}`);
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

export function withRegistryLock(hubDirOrFn, maybeFn, options = {}) {
  const hubDir = typeof hubDirOrFn === 'function' ? resolveHubDir() : resolveHubDir(hubDirOrFn);
  const fn = typeof hubDirOrFn === 'function' ? hubDirOrFn : maybeFn;
  if (typeof fn !== 'function') {
    throw new TypeError('withRegistryLock requires a callback function');
  }
  return withFileLock(path.join(hubDir, 'registry.lock'), fn, options);
}

function emptyRegistry() {
  return {
    schemaVersion: HUB_SCHEMA_VERSION,
    updatedAt: null,
    projects: [],
  };
}

function sanitizeWorktreeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const canonicalPath = typeof entry.canonicalPath === 'string' && entry.canonicalPath.trim()
    ? normalizeCanonicalPath(entry.canonicalPath)
    : '';
  if (!canonicalPath) return null;
  const worktreeId = typeof entry.worktreeId === 'string' && entry.worktreeId.trim()
    ? entry.worktreeId.trim()
    : sha256Buffer(canonicalPath).slice(0, 8);
  return {
    worktreeId,
    slug: typeof entry.slug === 'string' ? entry.slug : '',
    branch: typeof entry.branch === 'string' ? entry.branch : '',
    canonicalPath,
    isMain: Boolean(entry.isMain),
    lastSeenAt: typeof entry.lastSeenAt === 'string' ? entry.lastSeenAt : new Date().toISOString(),
  };
}

function sanitizeProjectEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.projectId !== 'string' || !entry.projectId.trim()) return null;
  const canonicalPath = typeof entry.canonicalPath === 'string' && entry.canonicalPath.trim()
    ? normalizeCanonicalPath(entry.canonicalPath)
    : '';
  if (!canonicalPath) return null;
  const category = entry.category === 'ui' || entry.category === 'non-ui' ? entry.category : 'non-ui';
  const rawMode = entry.mode === 'managed' || entry.mode === 'stealth' ? entry.mode : 'managed';
  const adapters = Array.isArray(entry.adapters)
    ? [...new Set(entry.adapters.map((a) => String(a).trim().toLowerCase()).filter(Boolean))]
    : [];
  const rawPet = entry.pet && typeof entry.pet === 'object' ? entry.pet : {};
  const petState = VALID_PET_STATES.has(rawPet.state) ? rawPet.state : 'sleeping';
  const personaId = typeof rawPet.personaId === 'string' && rawPet.personaId.trim()
    ? rawPet.personaId.trim()
    : defaultPersonaForCategory(category);
  const activeWorktrees = Array.isArray(entry.activeWorktrees)
    ? entry.activeWorktrees.map(sanitizeWorktreeEntry).filter(Boolean)
    : [];

  return {
    projectId: entry.projectId.trim().toLowerCase(),
    name: typeof entry.name === 'string' && entry.name.trim()
      ? entry.name.trim()
      : path.basename(canonicalPath) || entry.projectId,
    canonicalPath,
    mode: rawMode,
    adapters,
    category,
    activeSlug: typeof entry.activeSlug === 'string' ? entry.activeSlug : '',
    activeWorktrees,
    pet: {
      personaId,
      state: petState,
      lastSeenAt: typeof rawPet.lastSeenAt === 'string' ? rawPet.lastSeenAt : null,
    },
    registeredAt: typeof entry.registeredAt === 'string' ? entry.registeredAt : new Date().toISOString(),
    updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date().toISOString(),
  };
}

export function readRegistry(hubDir = resolveHubDir()) {
  const dir = resolveHubDir(hubDir);
  const regPath = path.join(dir, 'registry.json');
  const raw = readJsonSafe(regPath, { rejectSymlink: true });
  if (!raw || typeof raw !== 'object') {
    return emptyRegistry();
  }
  const projects = Array.isArray(raw.projects)
    ? raw.projects.map(sanitizeProjectEntry).filter(Boolean)
    : [];
  return {
    schemaVersion: HUB_SCHEMA_VERSION,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    projects,
  };
}

function readLocalProjectHints(projectRoot) {
  const devCoachDir = path.join(projectRoot, '.dev-coach');
  const cfg = readJsonSafe(path.join(devCoachDir, 'config.json'), { rejectSymlink: true }) || {};
  const st = readJsonSafe(path.join(devCoachDir, 'state.json'), { rejectSymlink: true }) || {};
  const mp = readJsonSafe(path.join(devCoachDir, 'milestone-progress.json'), { rejectSymlink: true }) || {};

  const modeCandidate = cfg.mode || st.mode || st.hostingMode || 'managed';
  const mode = SUPPORTED_MODES.has(modeCandidate) ? modeCandidate : 'managed';
  const category = cfg.projectCategory === 'ui' || cfg.projectCategory === 'non-ui' ? cfg.projectCategory : 'non-ui';
  const name =
    (typeof cfg.projectName === 'string' && cfg.projectName.trim()) ||
    (typeof st.projectName === 'string' && st.projectName.trim()) ||
    path.basename(projectRoot) ||
    'project';

  const rawAdapters = Array.isArray(cfg.adapters)
    ? cfg.adapters
    : Array.isArray(st.adapters)
      ? st.adapters
      : [];
  const adapters = [...new Set(
    rawAdapters
      .map((a) => String(a).trim().toLowerCase())
      .filter((a) => a && (SUPPORTED_AGENTS.has(a) || /^[a-z0-9_-]+$/.test(a)))
  )];

  const activeSlug = typeof mp.slug === 'string' ? mp.slug.trim() : '';
  const petPersonaPref = cfg.pet && typeof cfg.pet.persona === 'string' ? cfg.pet.persona.trim() : 'auto';

  return {
    name,
    mode,
    category,
    adapters,
    activeSlug,
    petPersonaPref,
  };
}

function detectGitBranch(dirPath) {
  const branchRes = tryGit(dirPath, ['symbolic-ref', '--short', 'HEAD']);
  if (branchRes.ok && branchRes.out.trim()) {
    return branchRes.out.trim();
  }
  return '';
}

function runWithBestEffort(bestEffort, label, fn) {
  try {
    return fn();
  } catch (err) {
    if (bestEffort || isReadonlyFsError(err)) {
      return {
        ok: false,
        degraded: true,
        warning: `${label} 降级跳过: ${err && err.message ? err.message : String(err)}`,
      };
    }
    throw err;
  }
}

export function registerProject(projectDir, metadata = {}, options = {}) {
  const hubDir = resolveHubDir(options.hubDir);
  const bestEffort = Boolean(options.bestEffort);

  return runWithBestEffort(bestEffort, 'Hub 注册项目', () => {
    const resolved = resolveCanonicalProjectRoot(projectDir || process.cwd());
    const hints = readLocalProjectHints(resolved.canonicalPath);
    const now = new Date().toISOString();

    return withRegistryLock(hubDir, () => {
      const reg = readRegistry(hubDir);
      const existingIdx = reg.projects.findIndex((p) => p.projectId === resolved.projectId);
      const existing = existingIdx >= 0 ? reg.projects[existingIdx] : null;

      const category =
        metadata.category === 'ui' || metadata.category === 'non-ui'
          ? metadata.category
          : hints.category || (existing && existing.category) || 'non-ui';

      const mode =
        metadata.mode && SUPPORTED_MODES.has(metadata.mode)
          ? metadata.mode
          : hints.mode || (existing && existing.mode) || 'managed';

      const name =
        (typeof metadata.name === 'string' && metadata.name.trim()) ||
        hints.name ||
        (existing && existing.name) ||
        path.basename(resolved.canonicalPath);

      const adapters = Array.isArray(metadata.adapters) && metadata.adapters.length > 0
        ? [...new Set(metadata.adapters.map((a) => String(a).trim().toLowerCase()).filter(Boolean))]
        : hints.adapters.length > 0
          ? hints.adapters
          : existing
            ? existing.adapters
            : [];

      const activeSlug =
        typeof metadata.activeSlug === 'string'
          ? metadata.activeSlug
          : hints.activeSlug || (existing && existing.activeSlug) || '';

      const defaultPersona =
        hints.petPersonaPref && hints.petPersonaPref !== 'auto'
          ? hints.petPersonaPref
          : defaultPersonaForCategory(category);

      const existingPersona = existing && existing.pet && existing.pet.personaId;
      const isDefaultPersona =
        !existingPersona ||
        existingPersona === 'coach-ui-atlas' ||
        existingPersona === 'coach-core-spark';

      const personaId =
        (typeof metadata.personaId === 'string' && metadata.personaId.trim()) ||
        (isDefaultPersona ? defaultPersona : existingPersona);

      const petState =
        metadata.petState && VALID_PET_STATES.has(metadata.petState)
          ? metadata.petState
          : (existing && existing.pet && VALID_PET_STATES.has(existing.pet.state)
            ? existing.pet.state
            : 'sleeping');

      const activeWorktrees = existing ? [...existing.activeWorktrees] : [];
      if (!resolved.isMainWorktree || resolved.worktreeRoot !== resolved.canonicalPath) {
        const wtHints = readLocalProjectHints(resolved.worktreeRoot);
        const wtEntry = {
          worktreeId: resolved.worktreeId,
          slug: metadata.worktreeSlug || wtHints.activeSlug || path.basename(resolved.worktreeRoot),
          branch: metadata.branch || detectGitBranch(resolved.worktreeRoot),
          canonicalPath: resolved.worktreeRoot,
          isMain: false,
          lastSeenAt: now,
        };
        const wtIdx = activeWorktrees.findIndex(
          (w) => w.worktreeId === wtEntry.worktreeId || w.canonicalPath === wtEntry.canonicalPath
        );
        if (wtIdx >= 0) {
          activeWorktrees[wtIdx] = { ...activeWorktrees[wtIdx], ...wtEntry };
        } else {
          activeWorktrees.push(wtEntry);
        }
      }

      const nextProject = {
        projectId: resolved.projectId,
        name,
        canonicalPath: resolved.canonicalPath,
        mode,
        adapters,
        category,
        activeSlug,
        activeWorktrees,
        pet: {
          personaId,
          state: petState,
          lastSeenAt: (existing && existing.pet && existing.pet.lastSeenAt) || now,
        },
        registeredAt: (existing && existing.registeredAt) || now,
        updatedAt: now,
      };

      if (existingIdx >= 0) {
        reg.projects[existingIdx] = nextProject;
      } else {
        reg.projects.push(nextProject);
      }
      reg.updatedAt = now;
      writeJsonAtomic(path.join(hubDir, 'registry.json'), reg);

      return {
        ok: true,
        projectId: resolved.projectId,
        worktreeId: resolved.worktreeId,
        isMainWorktree: resolved.isMainWorktree,
        project: nextProject,
        hubDir,
      };
    });
  });
}

export function unregisterProject(projectIdOrDir, options = {}) {
  const hubDir = resolveHubDir(options.hubDir);
  const bestEffort = Boolean(options.bestEffort);

  return runWithBestEffort(bestEffort, 'Hub 注销项目', () => {
    const raw = String(projectIdOrDir || '').trim();
    if (!raw) {
      throw new Error('unregisterProject 需要 projectId 或项目目录');
    }
    const targetId = PROJECT_ID_RE.test(raw)
      ? raw.toLowerCase()
      : resolveCanonicalProjectRoot(raw).projectId;

    return withRegistryLock(hubDir, () => {
      const reg = readRegistry(hubDir);
      const before = reg.projects.length;
      reg.projects = reg.projects.filter((p) => p.projectId !== targetId);
      const removed = reg.projects.length < before;
      if (removed) {
        reg.updatedAt = new Date().toISOString();
        writeJsonAtomic(path.join(hubDir, 'registry.json'), reg);
      }
      return { ok: true, removed, projectId: targetId, hubDir };
    });
  });
}

export function upsertWorktree(projectDirOrId, worktreeInfo = {}, options = {}) {
  const hubDir = resolveHubDir(options.hubDir);
  const bestEffort = Boolean(options.bestEffort);

  return runWithBestEffort(bestEffort, 'Hub 挂载 Worktree', () => {
    const raw = String(projectDirOrId || '').trim();
    const isId = PROJECT_ID_RE.test(raw);
    const resolvedParent = isId ? null : resolveCanonicalProjectRoot(raw || process.cwd());
    const targetProjectId = isId ? raw.toLowerCase() : resolvedParent.projectId;

    const wtRawPath = worktreeInfo.canonicalPath || worktreeInfo.dir || worktreeInfo.worktreePath;
    if (!wtRawPath || typeof wtRawPath !== 'string') {
      throw new Error('upsertWorktree 缺少 worktree canonicalPath');
    }
    const normWtPath = normalizeCanonicalPath(wtRawPath);
    const worktreeId = (typeof worktreeInfo.worktreeId === 'string' && worktreeInfo.worktreeId.trim())
      ? worktreeInfo.worktreeId.trim()
      : sha256Buffer(normWtPath).slice(0, 8);
    const now = new Date().toISOString();

    return withRegistryLock(hubDir, () => {
      const reg = readRegistry(hubDir);
      let idx = reg.projects.findIndex((p) => p.projectId === targetProjectId);
      if (idx < 0) {
        if (!resolvedParent) {
          throw new Error(`未找到已注册项目: ${targetProjectId}`);
        }
        const hints = readLocalProjectHints(resolvedParent.canonicalPath);
        reg.projects.push({
          projectId: targetProjectId,
          name: hints.name,
          canonicalPath: resolvedParent.canonicalPath,
          mode: hints.mode,
          adapters: hints.adapters,
          category: hints.category,
          activeSlug: hints.activeSlug,
          activeWorktrees: [],
          pet: {
            personaId: defaultPersonaForCategory(hints.category),
            state: 'sleeping',
            lastSeenAt: now,
          },
          registeredAt: now,
          updatedAt: now,
        });
        idx = reg.projects.length - 1;
      }

      const project = reg.projects[idx];
      const nextEntry = {
        worktreeId,
        slug: typeof worktreeInfo.slug === 'string' ? worktreeInfo.slug : '',
        branch: typeof worktreeInfo.branch === 'string' ? worktreeInfo.branch : detectGitBranch(normWtPath),
        canonicalPath: normWtPath,
        isMain: Boolean(worktreeInfo.isMain),
        lastSeenAt: now,
      };
      const existingWtIdx = project.activeWorktrees.findIndex(
        (w) => w.worktreeId === worktreeId || w.canonicalPath === normWtPath
      );
      if (existingWtIdx >= 0) {
        project.activeWorktrees[existingWtIdx] = {
          ...project.activeWorktrees[existingWtIdx],
          ...nextEntry,
        };
      } else {
        project.activeWorktrees.push(nextEntry);
      }
      project.updatedAt = now;
      reg.updatedAt = now;
      writeJsonAtomic(path.join(hubDir, 'registry.json'), reg);

      return {
        ok: true,
        projectId: targetProjectId,
        worktreeId,
        worktree: nextEntry,
        hubDir,
      };
    });
  });
}

export function removeWorktree(projectDirOrId, worktreeIdentifier = {}, options = {}) {
  const hubDir = resolveHubDir(options.hubDir);
  const bestEffort = Boolean(options.bestEffort);

  return runWithBestEffort(bestEffort, 'Hub 卸载 Worktree', () => {
    const raw = String(projectDirOrId || '').trim();
    const targetProjectId = PROJECT_ID_RE.test(raw)
      ? raw.toLowerCase()
      : resolveCanonicalProjectRoot(raw || process.cwd()).projectId;

    const idObj = typeof worktreeIdentifier === 'string'
      ? { value: worktreeIdentifier }
      : (worktreeIdentifier && typeof worktreeIdentifier === 'object' ? worktreeIdentifier : {});

    const targetWtId = typeof idObj.worktreeId === 'string' ? idObj.worktreeId.trim() : '';
    const targetPathRaw = idObj.canonicalPath || idObj.dir || idObj.worktreePath || '';
    const targetNormPath = targetPathRaw ? normalizeCanonicalPath(targetPathRaw) : '';
    const targetSlug = typeof idObj.slug === 'string' ? idObj.slug.trim() : '';
    const rawVal = typeof idObj.value === 'string' ? idObj.value.trim() : '';
    const rawValNormPath = rawVal && (rawVal.includes('/') || rawVal.includes('\\'))
      ? normalizeCanonicalPath(rawVal)
      : '';

    return withRegistryLock(hubDir, () => {
      const reg = readRegistry(hubDir);
      const project = reg.projects.find((p) => p.projectId === targetProjectId);
      if (!project) {
        return { ok: true, removed: false, projectId: targetProjectId, hubDir };
      }
      const before = project.activeWorktrees.length;
      project.activeWorktrees = project.activeWorktrees.filter((w) => {
        if (targetWtId && w.worktreeId === targetWtId) return false;
        if (targetNormPath && w.canonicalPath === targetNormPath) return false;
        if (targetSlug && !targetWtId && !targetNormPath && w.slug === targetSlug) return false;
        if (rawVal) {
          if (w.worktreeId === rawVal || w.slug === rawVal) return false;
          if (rawValNormPath && w.canonicalPath === rawValNormPath) return false;
        }
        return true;
      });
      const removed = project.activeWorktrees.length < before;
      if (removed) {
        const now = new Date().toISOString();
        project.updatedAt = now;
        reg.updatedAt = now;
        writeJsonAtomic(path.join(hubDir, 'registry.json'), reg);
      }
      return { ok: true, removed, projectId: targetProjectId, hubDir };
    });
  });
}

export function updatePetState(projectId, petUpdate = {}, options = {}) {
  const hubDir = resolveHubDir(options.hubDir);
  const bestEffort = Boolean(options.bestEffort);

  return runWithBestEffort(bestEffort, 'Hub 更新桌宠状态', () => {
    const id = String(projectId || '').trim().toLowerCase();
    if (!id) throw new Error('updatePetState 缺少 projectId');
    if (petUpdate.state !== undefined && !VALID_PET_STATES.has(petUpdate.state)) {
      throw new Error(`无效的 pet.state: ${petUpdate.state}`);
    }
    const now = new Date().toISOString();

    return withRegistryLock(hubDir, () => {
      const reg = readRegistry(hubDir);
      const project = reg.projects.find((p) => p.projectId === id);
      if (!project) {
        return { ok: false, notFound: true, projectId: id };
      }
      if (typeof petUpdate.personaId === 'string' && petUpdate.personaId.trim()) {
        project.pet.personaId = petUpdate.personaId.trim();
      }
      if (petUpdate.state !== undefined) {
        project.pet.state = petUpdate.state;
      }
      project.pet.lastSeenAt = typeof petUpdate.lastSeenAt === 'string' ? petUpdate.lastSeenAt : now;
      project.updatedAt = now;
      reg.updatedAt = now;
      writeJsonAtomic(path.join(hubDir, 'registry.json'), reg);
      return { ok: true, projectId: id, pet: project.pet };
    });
  });
}

export function appendHubEvent(projectId, coachEvent, options = {}) {
  const hubDir = resolveHubDir(options.hubDir);
  const bestEffort = Boolean(options.bestEffort);

  return runWithBestEffort(bestEffort, 'Hub 写入事件日志', () => {
    const id = String(projectId || '').trim().toLowerCase();
    if (!id || !/^[a-z0-9_-]{4,64}$/i.test(id)) {
      throw new Error(`无效的 projectId: ${projectId}`);
    }
    if (!coachEvent || typeof coachEvent !== 'object' || Array.isArray(coachEvent)) {
      throw new Error('appendHubEvent 需要有效的事件对象');
    }
    if (coachEvent.sanitized !== true) {
      throw new Error('安全策略拒绝未脱敏事件写入（sanitized 必须为 true）');
    }

    const eventsDir = path.join(hubDir, 'events');
    const logPath = path.join(eventsDir, `${id}.ndjson`);
    const archivePath = path.join(eventsDir, `${id}.ndjson.1`);
    const lockPath = path.join(eventsDir, `${id}.lock`);
    const line = `${JSON.stringify(coachEvent)}\n`;
    const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0
      ? options.maxBytes
      : EVENT_LOG_MAX_BYTES;
    const maxLines = Number.isInteger(options.maxLines) && options.maxLines > 0
      ? options.maxLines
      : EVENT_LOG_MAX_LINES;

    return withFileLock(lockPath, () => {
      fs.mkdirSync(eventsDir, { recursive: true });
      let rotated = false;
      if (fs.existsSync(logPath)) {
        let shouldRotate = false;
        try {
          const st = fs.lstatSync(logPath);
          if (st.isSymbolicLink()) {
            fs.unlinkSync(logPath);
          } else if (st.isFile()) {
            if (st.size >= maxBytes) {
              shouldRotate = true;
            } else {
              const content = fs.readFileSync(logPath, 'utf8');
              const lines = content.split(/\r?\n/).filter(Boolean).length;
              if (lines >= maxLines) {
                shouldRotate = true;
              }
            }
          }
        } catch {
          shouldRotate = false;
        }
        if (shouldRotate) {
          if (fs.existsSync(archivePath)) {
            fs.rmSync(archivePath, { force: true });
          }
          fs.renameSync(logPath, archivePath);
          rotated = true;
        }
      }
      fs.appendFileSync(logPath, line, 'utf8');
      return { ok: true, projectId: id, logPath, rotated };
    });
  });
}

function parseNdjsonFile(filePath) {
  if (!fs.existsSync(filePath)) return [];
  try {
    const lst = fs.lstatSync(filePath);
    if (lst.isSymbolicLink() || !lst.isFile()) return [];
    const content = fs.readFileSync(filePath, 'utf8');
    const out = [];
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          out.push(parsed);
        }
      } catch {
        // skip malformed line
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function readHubEvents(projectId, { limit = 100, hubDir } = {}) {
  const dir = resolveHubDir(hubDir);
  const id = String(projectId || '').trim().toLowerCase();
  if (!id || !/^[a-z0-9_-]{4,64}$/i.test(id)) return [];
  const cap = Number.isInteger(limit) && limit > 0 ? limit : 100;
  const eventsDir = path.join(dir, 'events');
  const current = parseNdjsonFile(path.join(eventsDir, `${id}.ndjson`));
  if (current.length >= cap) {
    return current.slice(-cap);
  }
  const archived = parseNdjsonFile(path.join(eventsDir, `${id}.ndjson.1`));
  const combined = archived.concat(current);
  return combined.slice(-cap);
}

export function tryRegisterProject(projectDir, metadata = {}, options = {}) {
  return registerProject(projectDir, metadata, { ...options, bestEffort: true });
}

export function tryUnregisterProject(projectIdOrDir, options = {}) {
  return unregisterProject(projectIdOrDir, { ...options, bestEffort: true });
}

export function tryUpsertWorktree(projectDirOrId, worktreeInfo = {}, options = {}) {
  return upsertWorktree(projectDirOrId, worktreeInfo, { ...options, bestEffort: true });
}

export function tryRemoveWorktree(projectDirOrId, worktreeIdentifier = {}, options = {}) {
  return removeWorktree(projectDirOrId, worktreeIdentifier, { ...options, bestEffort: true });
}

export function tryUpdatePetState(projectId, petUpdate = {}, options = {}) {
  return updatePetState(projectId, petUpdate, { ...options, bestEffort: true });
}

export function tryAppendHubEvent(projectId, coachEvent, options = {}) {
  return appendHubEvent(projectId, coachEvent, { ...options, bestEffort: true });
}

export function readHubInfo(hubDir = resolveHubDir()) {
  const dir = resolveHubDir(hubDir);
  const raw = readJsonSafe(path.join(dir, 'hub.json'), { rejectSymlink: true });
  if (!raw || typeof raw !== 'object') return null;
  if (!Number.isInteger(raw.pid) || !Number.isInteger(raw.port)) return null;
  return {
    pid: raw.pid,
    port: raw.port,
    focusedProjectId: typeof raw.focusedProjectId === 'string' ? raw.focusedProjectId : null,
    focusedWorktreeId: typeof raw.focusedWorktreeId === 'string' ? raw.focusedWorktreeId : null,
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : null,
    protocolVersion: raw.protocolVersion || HUB_PROTOCOL_VERSION,
  };
}

export function writeHubInfo(hubDir, info) {
  const dir = resolveHubDir(hubDir);
  writeJsonAtomic(path.join(dir, 'hub.json'), {
    pid: info.pid,
    port: info.port,
    focusedProjectId: info.focusedProjectId || null,
    focusedWorktreeId: info.focusedWorktreeId || null,
    startedAt: info.startedAt || new Date().toISOString(),
    protocolVersion: HUB_PROTOCOL_VERSION,
  });
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err && err.code === 'ESRCH') return false;
    if (err && err.code === 'EPERM') return true;
    return false;
  }
}

export function probeHubHealth(port, timeoutMs = 500) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return Promise.resolve({ alive: false, summary: null });
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = http.get(
      {
        host: '127.0.0.1',
        port,
        path: '/api/hub/summary',
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            finish({ alive: false, summary: null });
            return;
          }
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (parsed && parsed.ok === true && parsed.protocolVersion === HUB_PROTOCOL_VERSION) {
              finish({ alive: true, summary: parsed });
              return;
            }
          } catch {
            // invalid json
          }
          finish({ alive: false, summary: null });
        });
        res.on('error', () => finish({ alive: false, summary: null }));
      }
    );

    req.on('timeout', () => {
      req.destroy();
      finish({ alive: false, summary: null });
    });
    req.on('error', () => finish({ alive: false, summary: null }));
  });
}

export async function checkLiveHub(hubDir = resolveHubDir(), timeoutMs = 500) {
  const dir = resolveHubDir(hubDir);
  const hubJson = readHubInfo(dir);
  if (!hubJson) {
    return {
      alive: false,
      pidAlive: false,
      httpAlive: false,
      hubJson: null,
      summary: null,
    };
  }
  const pidAlive = isPidAlive(hubJson.pid);
  const httpProbe = await probeHubHealth(hubJson.port, timeoutMs);
  return {
    alive: pidAlive || httpProbe.alive,
    pidAlive,
    httpAlive: httpProbe.alive,
    hubJson,
    summary: httpProbe.summary,
  };
}

function readLockPid(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    const pid = Number.parseInt(raw, 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export async function acquireHubLock(hubDir = resolveHubDir(), options = {}) {
  const dir = resolveHubDir(hubDir);
  const probeTimeoutMs = Number.isInteger(options.probeTimeoutMs) ? options.probeTimeoutMs : 500;
  const waitTimeoutMs = Number.isInteger(options.waitTimeoutMs) ? options.waitTimeoutMs : 3000;
  const hubLockPath = path.join(dir, 'hub.lock');
  const hubJsonPath = path.join(dir, 'hub.json');

  fs.mkdirSync(dir, { recursive: true });
  const deadline = Date.now() + waitTimeoutMs;
  let lastErr = null;
  let permErrCount = 0;

  while (true) {
    const existingLive = await checkLiveHub(dir, probeTimeoutMs);
    if (existingLive.alive) {
      return {
        acquired: false,
        reused: true,
        hubJson: existingLive.hubJson,
        summary: existingLive.summary,
      };
    }

    try {
      const fd = fs.openSync(hubLockPath, 'wx');
      try {
        fs.writeFileSync(fd, `${process.pid}\n`);
      } finally {
        fs.closeSync(fd);
      }

      // Re-check hub.json after lock acquisition; if dead residue remained, clean it up
      const postLockCheck = await checkLiveHub(dir, probeTimeoutMs);
      if (postLockCheck.alive) {
        try {
          fs.rmSync(hubLockPath, { force: true });
        } catch {
          // ignore
        }
        return {
          acquired: false,
          reused: true,
          hubJson: postLockCheck.hubJson,
          summary: postLockCheck.summary,
        };
      }
      if (fs.existsSync(hubJsonPath)) {
        try {
          fs.rmSync(hubJsonPath, { force: true });
        } catch {
          // ignore
        }
      }
      return {
        acquired: true,
        reused: false,
        lockPath: hubLockPath,
      };
    } catch (err) {
      lastErr = err;
      if (err && (err.code === 'EEXIST' || err.code === 'EISDIR')) {
        permErrCount = 0;
        let shouldEvict = false;
        try {
          const stat = fs.lstatSync(hubLockPath);
          if (stat.isSymbolicLink() || err.code === 'EISDIR') {
            shouldEvict = true;
          } else {
            const liveCheck = await checkLiveHub(dir, probeTimeoutMs);
            if (liveCheck.alive) {
              return {
                acquired: false,
                reused: true,
                hubJson: liveCheck.hubJson,
                summary: liveCheck.summary,
              };
            }
            if (liveCheck.hubJson) {
              // Dual probe confirmed BOTH PID dead AND HTTP dead -> safe to evict
              shouldEvict = true;
            } else {
              const lockPid = readLockPid(hubLockPath);
              if ((lockPid && !isPidAlive(lockPid)) || Date.now() - stat.mtimeMs > 30000) {
                shouldEvict = true;
              }
            }
          }
        } catch {
          // lock file disappeared between openSync and lstatSync
        }

        if (shouldEvict) {
          let evicted = false;
          try {
            fs.rmSync(hubLockPath, { recursive: true, force: true });
            evicted = true;
          } catch (rmErr) {
            lastErr = rmErr;
            if (isReadonlyFsError(rmErr)) {
              throw rmErr;
            }
          }
          try {
            fs.rmSync(hubJsonPath, { force: true });
          } catch {
            // ignore
          }
          if (evicted && Date.now() < deadline) {
            continue;
          }
        }
      } else if (!err || !TRANSIENT_FS_ERRORS.has(err.code)) {
        throw err;
      } else if (err.code === 'EACCES' || err.code === 'EPERM') {
        try {
          fs.accessSync(dir, fs.constants.W_OK);
        } catch (accessErr) {
          if (accessErr && READONLY_FS_ERRORS.has(accessErr.code)) {
            throw accessErr;
          }
        }
        permErrCount += 1;
        if (permErrCount >= 5 && !fs.existsSync(hubLockPath)) {
          throw err;
        }
      } else {
        permErrCount = 0;
      }

      if (Date.now() >= deadline) {
        // One last check for live hub before giving up
        const finalCheck = await checkLiveHub(dir, probeTimeoutMs);
        if (finalCheck.alive) {
          return {
            acquired: false,
            reused: true,
            hubJson: finalCheck.hubJson,
            summary: finalCheck.summary,
          };
        }
        const detail = lastErr && lastErr.message
          ? ` (${lastErr.code ? `${lastErr.code}: ` : ''}${lastErr.message})`
          : '';
        const timeoutErr = new Error(`获取 hub.lock 超时${detail}`);
        if (lastErr) {
          if (typeof lastErr.code === 'string') timeoutErr.code = lastErr.code;
          timeoutErr.cause = lastErr;
        }
        throw timeoutErr;
      }
      await sleepAsync(40);
    }
  }
}

export function releaseHubLock(hubDir = resolveHubDir(), pid = process.pid) {
  const dir = resolveHubDir(hubDir);
  const hubLockPath = path.join(dir, 'hub.lock');
  const hubJsonPath = path.join(dir, 'hub.json');
  try {
    const lockPid = readLockPid(hubLockPath);
    if (!lockPid || lockPid === pid) {
      fs.rmSync(hubLockPath, { force: true });
    }
  } catch {
    // ignore
  }
  try {
    const info = readHubInfo(dir);
    if (info && info.pid === pid) {
      fs.rmSync(hubJsonPath, { force: true });
    }
  } catch {
    // ignore
  }
}
