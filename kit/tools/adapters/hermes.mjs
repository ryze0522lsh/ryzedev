import fs from 'node:fs';
import path from 'node:path';
import { BaseAgentAdapter } from './base.mjs';
import {
  createProbeStateCache,
  probeGitFsChanges,
} from './generic-fs.mjs';
import { readJsonSafe } from '../lib/fs-git.mjs';

export const HERMES_ADAPTER_DESCRIPTOR = Object.freeze({
  id: 'hermes',
  displayName: 'Hermes',
  module: './hermes.mjs',
  ruleTargets: ['.hermes/rules/dev-coach.md', '.hermes/hermes.json'],
  markerDirs: ['.hermes'],
  skillDirs: ['.hermes/skills', '.agents/skills'],
  defaultCapabilities: Object.freeze({
    nativeHooks: false,
    logTail: false,
    usageMetrics: false,
    preToolIntercept: false,
  }),
});

export class HermesAdapter extends BaseAgentAdapter {
  constructor(options = {}) {
    super({
      id: 'hermes',
      displayName: 'Hermes',
      capabilities: {
        nativeHooks: false,
        logTail: false,
        usageMetrics: false,
        preToolIntercept: false,
      },
    });
    this.descriptor = options.descriptor || HERMES_ADAPTER_DESCRIPTOR;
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

    const hermesDir = path.join(targetDir, '.hermes');
    const rulesPath = path.join(hermesDir, 'rules', 'dev-coach.md');
    const hermesJsonPath = path.join(hermesDir, 'hermes.json');
    const skillsDir = path.join(hermesDir, 'skills');

    const hasHermesDir = fs.existsSync(hermesDir);
    if (hasHermesDir) evidence.push('.hermes');
    if (fs.existsSync(rulesPath)) evidence.push('.hermes/rules/dev-coach.md');
    if (fs.existsSync(hermesJsonPath)) evidence.push('.hermes/hermes.json');
    if (fs.existsSync(skillsDir)) evidence.push('.hermes/skills');

    const cfg = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'));
    const configuredInProject = Array.isArray(cfg?.adapters) && cfg.adapters.includes(this.id);
    if (configuredInProject) evidence.push(`config.json:${this.id}`);

    const detected = hasHermesDir || configuredInProject;

    this.capabilities = {
      nativeHooks: false,
      logTail: false,
      usageMetrics: false,
      preToolIntercept: false,
    };

    return {
      detected,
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

export { HermesAdapter as Hermes };
