import fs from 'node:fs';
import path from 'node:path';
import {
  BaseAgentAdapter,
  createAdapterEvent,
} from './base.mjs';
import {
  CODE_FILE_EXT_RE,
  CODE_MANIFEST_NAME_RE,
  KIT_META_PREFIXES,
  RUNTIME_ARTIFACT_DIRS,
} from '../lib/constants.mjs';
import {
  tryGit,
  sha256Buffer,
  readJsonSafe,
} from '../lib/fs-git.mjs';

function isMetaOrIgnoredPath(rel) {
  const norm = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return true;
  if (KIT_META_PREFIXES.some((prefix) => norm === prefix.slice(0, -1) || norm.startsWith(prefix))) {
    return true;
  }
  const firstSeg = norm.split('/')[0];
  return RUNTIME_ARTIFACT_DIRS.has(firstSeg);
}

function isCodeTargetFile(rel) {
  const base = path.posix.basename(String(rel || '').replace(/\\/g, '/'));
  return CODE_FILE_EXT_RE.test(base) || CODE_MANIFEST_NAME_RE.test(base);
}

function collectNumstatMap(workspaceRoot) {
  const churnMap = new Map();
  for (const args of [['diff', '--numstat'], ['diff', '--cached', '--numstat']]) {
    const res = tryGit(workspaceRoot, args);
    if (!res.ok || !res.out) continue;
    for (const line of res.out.split(/\r?\n/)) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
      if (!m) continue;
      const added = m[1] === '-' ? 0 : Number.parseInt(m[1], 10);
      const deleted = m[2] === '-' ? 0 : Number.parseInt(m[2], 10);
      const file = m[3].replace(/\\/g, '/');
      churnMap.set(file, (churnMap.get(file) || 0) + added + deleted);
    }
  }
  return churnMap;
}

function collectWorkspaceFallbackFiles(dirAbs, baseAbs, out, limit = 500) {
  if (out.length >= limit) return;
  let entries;
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= limit) break;
    if (entry.isSymbolicLink()) continue;
    if (entry.name === '.git' || RUNTIME_ARTIFACT_DIRS.has(entry.name)) continue;
    const full = path.join(dirAbs, entry.name);
    const rel = path.relative(baseAbs, full).replace(/\\/g, '/');
    if (isMetaOrIgnoredPath(rel)) continue;
    if (entry.isDirectory()) {
      collectWorkspaceFallbackFiles(full, baseAbs, out, limit);
    } else if (entry.isFile()) {
      try {
        const st = fs.statSync(full);
        out.push({ rel, sig: `${st.mtimeMs}:${st.size}` });
      } catch {
        // ignore stat failure
      }
    }
  }
}

export function createProbeStateCache() {
  return {
    fileSignatures: new Map(),
    milestoneHashes: new Map(),
    initializedNonGit: false,
  };
}

export function probeGitFsChanges(
  workspaceRoot,
  stateCache,
  { agentType = 'agents-generic', sourceTier = 'git_fs_probe', sessionId = null } = {}
) {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) return [];
  const cache = stateCache || createProbeStateCache();
  const events = [];

  const insideGit = tryGit(workspaceRoot, ['rev-parse', '--is-inside-work-tree']);
  if (insideGit.ok && insideGit.out.trim() === 'true') {
    const statusRes = tryGit(workspaceRoot, ['status', '--porcelain=v1', '-uall', '-z'], { raw: true });
    if (statusRes.ok) {
      const churnMap = collectNumstatMap(workspaceRoot);
      const tokens = statusRes.out.split('\0');
      const currentSeen = new Map();

      for (let i = 0; i < tokens.length; i += 1) {
        const entry = tokens[i];
        if (!entry) continue;
        const x = entry[0];
        const y = entry[1];
        const rel = entry.slice(3).replace(/\\/g, '/');
        if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
          i += 1;
        }
        if (!rel || isMetaOrIgnoredPath(rel)) continue;

        let changeKind = 'modify';
        if (x === '?' || x === 'A') changeKind = 'create';
        else if (x === 'D' || y === 'D') changeKind = 'delete';

        const absPath = path.join(workspaceRoot, rel);
        let fileSig = `${x}${y}:${changeKind}`;
        if (changeKind !== 'delete') {
          try {
            const st = fs.statSync(absPath);
            fileSig = `${x}${y}:${st.mtimeMs}:${st.size}:${churnMap.get(rel) || 0}`;
          } catch {
            fileSig = `${x}${y}:missing`;
          }
        }
        currentSeen.set(rel, fileSig);

        if (cache.fileSignatures.get(rel) !== fileSig) {
          cache.fileSignatures.set(rel, fileSig);
          events.push(
            createAdapterEvent({
              workspaceRoot,
              agentType,
              sessionId,
              sourceTier,
              eventType: 'file.edited',
              payload: {
                targetFiles: [rel],
                diffChurnLines: churnMap.get(rel) || 0,
                changeKind,
                isCodeFile: isCodeTargetFile(rel),
              },
            })
          );
        }
      }

      for (const prevRel of [...cache.fileSignatures.keys()]) {
        if (!currentSeen.has(prevRel)) {
          cache.fileSignatures.delete(prevRel);
        }
      }
    }
  } else {
    const files = [];
    collectWorkspaceFallbackFiles(workspaceRoot, workspaceRoot, files);
    const currentSeen = new Map(files.map((f) => [f.rel, f.sig]));
    if (!cache.initializedNonGit) {
      cache.initializedNonGit = true;
      for (const [rel, sig] of currentSeen.entries()) {
        cache.fileSignatures.set(rel, sig);
      }
    } else {
      for (const [rel, sig] of currentSeen.entries()) {
        const prev = cache.fileSignatures.get(rel);
        if (prev !== sig) {
          cache.fileSignatures.set(rel, sig);
          events.push(
            createAdapterEvent({
              workspaceRoot,
              agentType,
              sessionId,
              sourceTier,
              eventType: 'file.edited',
              payload: {
                targetFiles: [rel],
                diffChurnLines: 0,
                changeKind: prev === undefined ? 'create' : 'modify',
                isCodeFile: isCodeTargetFile(rel),
              },
            })
          );
        }
      }
      for (const prevRel of [...cache.fileSignatures.keys()]) {
        if (!currentSeen.has(prevRel)) {
          cache.fileSignatures.delete(prevRel);
          events.push(
            createAdapterEvent({
              workspaceRoot,
              agentType,
              sessionId,
              sourceTier,
              eventType: 'file.edited',
              payload: {
                targetFiles: [prevRel],
                diffChurnLines: 0,
                changeKind: 'delete',
                isCodeFile: isCodeTargetFile(prevRel),
              },
            })
          );
        }
      }
    }
  }

  // Poll .dev-coach/milestones/*.json and .dev-coach/milestone-progress.json
  const milestoneFiles = [];
  const mainProgress = path.join(workspaceRoot, '.dev-coach', 'milestone-progress.json');
  if (fs.existsSync(mainProgress)) {
    milestoneFiles.push(mainProgress);
  }
  const milestonesDir = path.join(workspaceRoot, '.dev-coach', 'milestones');
  if (fs.existsSync(milestonesDir)) {
    try {
      for (const entry of fs.readdirSync(milestonesDir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.json')) {
          milestoneFiles.push(path.join(milestonesDir, entry.name));
        }
      }
    } catch {
      // ignore unreadable milestones dir
    }
  }

  for (const mf of milestoneFiles) {
    try {
      const raw = fs.readFileSync(mf);
      const hash = sha256Buffer(raw);
      const prevHash = cache.milestoneHashes.get(mf);
      if (prevHash !== hash) {
        cache.milestoneHashes.set(mf, hash);
        if (prevHash !== undefined) {
          const parsed = readJsonSafe(mf);
          events.push(
            createAdapterEvent({
              workspaceRoot,
              agentType,
              sessionId,
              sourceTier,
              eventType: 'session.idle',
              payload: {
                cwd: workspaceRoot,
                activeSlug: parsed?.slug || parsed?.activeSlug || null,
                milestoneId: parsed?.id || parsed?.milestoneId || null,
                stage: parsed?.stage || parsed?.status || null,
                sourceFile: path.relative(workspaceRoot, mf).replace(/\\/g, '/'),
              },
            })
          );
        }
      }
    } catch {
      // ignore transient read error
    }
  }

  return events;
}

export class GenericFsAdapter extends BaseAgentAdapter {
  constructor(options = {}) {
    super({
      id: 'agents-generic',
      displayName: 'Generic FS / Agents',
      capabilities: {
        nativeHooks: false,
        logTail: false,
        usageMetrics: false,
        preToolIntercept: false,
      },
    });
    this._pollIntervalMs = options.pollIntervalMs || 1500;
    this._debounceMs = options.debounceMs || 150;
    this._probeState = createProbeStateCache();
    this._debounceTimer = null;
  }

  async getCapabilities(_workspaceRoot) {
    this.capabilities = {
      nativeHooks: false,
      logTail: false,
      usageMetrics: false,
      preToolIntercept: false,
    };
    return { ...this.capabilities };
  }

  async detect(workspaceRoot) {
    const targetDir = path.resolve(workspaceRoot || process.cwd());
    const evidence = [];
    if (fs.existsSync(path.join(targetDir, '.agents', 'skills'))) {
      evidence.push('.agents/skills');
    }
    if (fs.existsSync(path.join(targetDir, '.dev-coach'))) {
      evidence.push('.dev-coach');
    }
    if (fs.existsSync(path.join(targetDir, '.git'))) {
      evidence.push('.git');
    }
    if (fs.existsSync(path.join(targetDir, 'AGENTS.md'))) {
      evidence.push('AGENTS.md');
    }
    await this.getCapabilities(targetDir);
    return {
      detected: fs.existsSync(targetDir),
      activeTier: 'git_fs_probe',
      evidence,
      hookConfigured: false,
    };
  }

  async probeFallback(workspaceRoot) {
    const targetDir = path.resolve(workspaceRoot || this._lastWorkspaceRoot || process.cwd());
    return probeGitFsChanges(targetDir, this._probeState, {
      agentType: this.id,
      sourceTier: 'git_fs_probe',
    });
  }

  async startWatch(workspaceRoot, onEvent) {
    await this.stopWatch();
    const targetDir = path.resolve(workspaceRoot || process.cwd());
    await super.startWatch(targetDir, onEvent);
    await this.getCapabilities(targetDir);

    // Seed baseline state without re-emitting pre-existing files unless changed later
    probeGitFsChanges(targetDir, this._probeState, {
      agentType: this.id,
      sourceTier: 'git_fs_probe',
    });

    const flush = async () => {
      if (!this._watching || typeof onEvent !== 'function') return;
      const events = await this.probeFallback(targetDir);
      for (const evt of events) {
        await onEvent(evt);
      }
    };

    const scheduleFlush = () => {
      if (this._debounceTimer) clearTimeout(this._debounceTimer);
      this._debounceTimer = setTimeout(() => {
        this._debounceTimer = null;
        flush().catch(() => {});
      }, this._debounceMs);
      if (typeof this._debounceTimer.unref === 'function') {
        this._debounceTimer.unref();
      }
    };

    const watchDirs = [targetDir, path.join(targetDir, '.dev-coach', 'milestones')];
    for (const dir of watchDirs) {
      if (!fs.existsSync(dir)) continue;
      let watcher = null;
      try {
        watcher = fs.watch(dir, { recursive: dir === targetDir }, () => scheduleFlush());
      } catch {
        try {
          watcher = fs.watch(dir, () => scheduleFlush());
        } catch {
          watcher = null;
        }
      }
      if (watcher) {
        watcher.on('error', () => {});
        this._watchers.push(watcher);
      }
    }

    const timer = setInterval(() => {
      flush().catch(() => {});
    }, this._pollIntervalMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    this._timers.push(timer);
  }

  async stopWatch() {
    if (this._debounceTimer) {
      clearTimeout(this._debounceTimer);
      this._debounceTimer = null;
    }
    await super.stopWatch();
  }
}

export { GenericFsAdapter as AgentsAdapter };
