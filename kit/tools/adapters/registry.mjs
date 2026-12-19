import fs from 'node:fs';
import path from 'node:path';
import { BaseAgentAdapter } from './base.mjs';
import { createProbeStateCache, probeGitFsChanges } from './generic-fs.mjs';
import {
  WindsurfIDEAdapter,
  WINDSURF_ADAPTER_DESCRIPTOR,
} from './windsurfide.mjs';
import {
  ClineExtAdapter,
  CLINE_ADAPTER_DESCRIPTOR,
} from './clineext.mjs';
import {
  CopilotCLIAdapter,
  COPILOT_ADAPTER_DESCRIPTOR,
} from './copilotcli.mjs';
import {
  OpenCodeCLIAdapter,
  OPENCODE_ADAPTER_DESCRIPTOR,
} from './opencodecli.mjs';
import { ANTIGRAVITY_ADAPTER_DESCRIPTOR } from './antigravity.mjs';
import { WORKBUDDY_ADAPTER_DESCRIPTOR } from './workbuddy.mjs';
import { DEEPSEEK_HARNESS_ADAPTER_DESCRIPTOR } from './deepseekharness.mjs';
import { HERMES_ADAPTER_DESCRIPTOR } from './hermes.mjs';
import { readJsonSafe } from '../lib/fs-git.mjs';
import { HOST_CAPABILITY_PROFILES, getHostCapabilityProfile } from '../lib/host-render.mjs';

export const PRIMARY_HOST_DESCRIPTORS = Object.freeze([
  ANTIGRAVITY_ADAPTER_DESCRIPTOR,
  WORKBUDDY_ADAPTER_DESCRIPTOR,
  DEEPSEEK_HARNESS_ADAPTER_DESCRIPTOR,
  HERMES_ADAPTER_DESCRIPTOR,
]);

export const EXTENSIBLE_ADAPTER_DESCRIPTORS = Object.freeze([
  WINDSURF_ADAPTER_DESCRIPTOR,
  CLINE_ADAPTER_DESCRIPTOR,
  COPILOT_ADAPTER_DESCRIPTOR,
  OPENCODE_ADAPTER_DESCRIPTOR,
]);

const ADAPTER_CLASS_BY_ID = new Map([
  ['windsurfide', WindsurfIDEAdapter],
  ['clineext', ClineExtAdapter],
  ['copilotcli', CopilotCLIAdapter],
  ['opencodecli', OpenCodeCLIAdapter],
]);

function extractSkillFrontmatterDescription(skillFileAbs) {
  try {
    const raw = fs.readFileSync(skillFileAbs, 'utf8').slice(0, 2048);
    const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
    if (!fmMatch) return null;
    const descMatch = /^description:\s*(.+)$/m.exec(fmMatch[1]);
    if (!descMatch) return null;
    return descMatch[1].trim().replace(/^['"]|['"]$/g, '');
  } catch {
    return null;
  }
}

export function discoverAgentSkills(workspaceRoot, skillDirs = ['.agents/skills']) {
  const targetDir = path.resolve(workspaceRoot || process.cwd());
  const normalizedDirs = Array.isArray(skillDirs) && skillDirs.length > 0
    ? skillDirs
    : ['.agents/skills'];
  const discovered = [];
  const seenPaths = new Set();
  let exists = false;

  for (const relDir of normalizedDirs) {
    const cleanRel = String(relDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!cleanRel) continue;
    const absDir = path.join(targetDir, ...cleanRel.split('/'));
    if (!fs.existsSync(absDir)) continue;
    exists = true;

    let entries = [];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        const skillMdAbs = path.join(absDir, entry.name, 'SKILL.md');
        if (fs.existsSync(skillMdAbs)) {
          const relPath = `${cleanRel}/${entry.name}/SKILL.md`;
          if (!seenPaths.has(relPath)) {
            seenPaths.add(relPath);
            discovered.push({
              name: entry.name,
              dir: cleanRel,
              path: relPath,
              description: extractSkillFrontmatterDescription(skillMdAbs),
            });
          }
        }
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const relPath = `${cleanRel}/${entry.name}`;
        if (!seenPaths.has(relPath)) {
          seenPaths.add(relPath);
          discovered.push({
            name: entry.name.replace(/\.md$/i, ''),
            dir: cleanRel,
            path: relPath,
            description: extractSkillFrontmatterDescription(path.join(absDir, entry.name)),
          });
        }
      }
    }
  }

  discovered.sort((a, b) => a.path.localeCompare(b.path));
  return {
    root: '.agents/skills',
    exists,
    dirs: normalizedDirs,
    count: discovered.length,
    skills: discovered,
  };
}

export class DeclarativeAdapter extends BaseAgentAdapter {
  constructor(descriptor, options = {}) {
    if (!descriptor || typeof descriptor.id !== 'string' || !descriptor.id.trim()) {
      throw new Error('DeclarativeAdapter 需要有效的 descriptor.id');
    }
    super({
      id: descriptor.id.trim(),
      displayName: descriptor.displayName || descriptor.id.trim(),
      capabilities: descriptor.defaultCapabilities || {
        nativeHooks: false,
        logTail: false,
        usageMetrics: false,
        preToolIntercept: false,
      },
    });
    this.descriptor = { ...descriptor };
    this._pollIntervalMs = options.pollIntervalMs || 1500;
    this._probeState = createProbeStateCache();
  }

  async getCapabilities(workspaceRoot) {
    await this.detect(workspaceRoot);
    return { ...this.capabilities };
  }

  async detect(workspaceRoot) {
    const targetDir = path.resolve(workspaceRoot || process.cwd());
    this._lastWorkspaceRoot = targetDir;
    const evidence = [];

    const targets = [
      ...(Array.isArray(this.descriptor.ruleTargets) ? this.descriptor.ruleTargets : []),
      ...(Array.isArray(this.descriptor.markerDirs) ? this.descriptor.markerDirs : []),
    ];
    let hasMarker = false;
    for (const rel of targets) {
      const cleanRel = String(rel || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (!cleanRel) continue;
      if (fs.existsSync(path.join(targetDir, ...cleanRel.split('/')))) {
        if (!evidence.includes(cleanRel)) evidence.push(cleanRel);
        hasMarker = true;
      }
    }

    const cfg = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'));
    const configuredInProject = Array.isArray(cfg?.adapters) && cfg.adapters.includes(this.id);
    if (configuredInProject) evidence.push(`config.json:${this.id}`);

    const skillDiscovery = discoverAgentSkills(targetDir, this.descriptor.skillDirs || ['.agents/skills']);
    if (skillDiscovery.exists && !evidence.includes('.agents/skills')) {
      evidence.push('.agents/skills');
    }

    this.capabilities = {
      nativeHooks: Boolean(this.descriptor.defaultCapabilities?.nativeHooks),
      logTail: Boolean(this.descriptor.defaultCapabilities?.logTail),
      usageMetrics: Boolean(this.descriptor.defaultCapabilities?.usageMetrics),
      preToolIntercept: Boolean(this.descriptor.defaultCapabilities?.preToolIntercept),
    };

    return {
      detected: hasMarker || configuredInProject,
      activeTier: 'git_fs_probe',
      evidence,
      hookConfigured: false,
      skills: skillDiscovery.skills,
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
    await this.detect(targetDir);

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

    const timer = setInterval(() => {
      flush().catch(() => {});
    }, this._pollIntervalMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    this._timers.push(timer);
  }
}

export function getDescriptorById(id) {
  return (
    EXTENSIBLE_ADAPTER_DESCRIPTORS.find((d) => d.id === id) ||
    PRIMARY_HOST_DESCRIPTORS.find((d) => d.id === id) ||
    null
  );
}

export function getHostProfile(id) {
  return getHostCapabilityProfile(id);
}

export async function resolveRegisteredAdapter(id, options = {}) {
  const { resolveAdapterInstance } = await import('./lifecycle.mjs');
  return resolveAdapterInstance(id, options);
}

export function createAdapterFromDescriptor(descriptor, options = {}) {
  if (!descriptor || typeof descriptor.id !== 'string') {
    throw new Error('createAdapterFromDescriptor 需要包含 id 的 descriptor');
  }
  const AdapterClass = ADAPTER_CLASS_BY_ID.get(descriptor.id);
  if (AdapterClass) {
    return new AdapterClass({ ...options, descriptor });
  }
  return new DeclarativeAdapter(descriptor, options);
}

export function createExtensibleAdapters(options = {}) {
  const descriptors = Array.isArray(options.descriptors) && options.descriptors.length > 0
    ? options.descriptors
    : EXTENSIBLE_ADAPTER_DESCRIPTORS;
  const seen = new Set();
  const adapters = [];
  for (const descriptor of descriptors) {
    if (!descriptor || typeof descriptor.id !== 'string' || seen.has(descriptor.id)) {
      continue;
    }
    seen.add(descriptor.id);
    adapters.push(createAdapterFromDescriptor(descriptor, options));
  }
  return adapters;
}

export function getAdapterRegistryMetadata(workspaceRoot) {
  return {
    schemaVersion: 2,
    primaryDescriptors: PRIMARY_HOST_DESCRIPTORS,
    descriptors: EXTENSIBLE_ADAPTER_DESCRIPTORS,
    hostProfiles: HOST_CAPABILITY_PROFILES,
    agentSkills: discoverAgentSkills(workspaceRoot, ['.agents/skills']),
  };
}

export const loadAdapters = createExtensibleAdapters;
export const getAdapters = createExtensibleAdapters;
export default EXTENSIBLE_ADAPTER_DESCRIPTORS;
