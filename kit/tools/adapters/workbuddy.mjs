import fs from 'node:fs';
import path from 'node:path';
import { BaseAgentAdapter } from './base.mjs';
import {
  createProbeStateCache,
  probeGitFsChanges,
} from './generic-fs.mjs';
import { readJsonSafe } from '../lib/fs-git.mjs';

export const WORKBUDDY_ADAPTER_DESCRIPTOR = Object.freeze({
  id: 'workbuddy',
  displayName: 'WorkBuddy',
  module: './workbuddy.mjs',
  ruleTargets: ['.workbuddy/rules/dev-coach.md'],
  markerDirs: ['.workbuddy'],
  skillDirs: ['.workbuddy/skills', '.agents/skills'],
  defaultCapabilities: Object.freeze({
    nativeHooks: false,
    logTail: false,
    usageMetrics: false,
    preToolIntercept: false,
  }),
});

export class WorkBuddyAdapter extends BaseAgentAdapter {
  constructor(options = {}) {
    super({
      id: 'workbuddy',
      displayName: 'WorkBuddy',
      capabilities: {
        nativeHooks: false,
        logTail: false,
        usageMetrics: false,
        preToolIntercept: false,
      },
    });
    this.descriptor = options.descriptor || WORKBUDDY_ADAPTER_DESCRIPTOR;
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

    const wbDir = path.join(targetDir, '.workbuddy');
    const rulesPath = path.join(wbDir, 'rules', 'dev-coach.md');
    const mcpPath = path.join(wbDir, 'mcp.json');
    const skillsDir = path.join(wbDir, 'skills');

    const hasWbDir = fs.existsSync(wbDir);
    if (hasWbDir) evidence.push('.workbuddy');
    if (fs.existsSync(rulesPath)) evidence.push('.workbuddy/rules/dev-coach.md');
    if (fs.existsSync(mcpPath)) evidence.push('.workbuddy/mcp.json');
    if (fs.existsSync(skillsDir)) evidence.push('.workbuddy/skills');

    const cfg = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'));
    const configuredInProject = Array.isArray(cfg?.adapters) && cfg.adapters.includes(this.id);
    if (configuredInProject) evidence.push(`config.json:${this.id}`);

    const detected = hasWbDir || configuredInProject;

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

export { WorkBuddyAdapter as WorkBuddy };
