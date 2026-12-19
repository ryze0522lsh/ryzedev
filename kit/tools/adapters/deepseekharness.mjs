import fs from 'node:fs';
import path from 'node:path';
import { BaseAgentAdapter } from './base.mjs';
import {
  createProbeStateCache,
  probeGitFsChanges,
} from './generic-fs.mjs';
import { readJsonSafe } from '../lib/fs-git.mjs';

export const DEEPSEEK_HARNESS_ADAPTER_DESCRIPTOR = Object.freeze({
  id: 'deepseekharness',
  displayName: 'DeepSeek Harness',
  module: './deepseekharness.mjs',
  ruleTargets: ['.deepseek/rules/dev-coach.md', '.deepseek/harness.json'],
  markerDirs: ['.deepseek'],
  skillDirs: ['.deepseek/skills', '.agents/skills'],
  defaultCapabilities: Object.freeze({
    nativeHooks: false,
    logTail: false,
    usageMetrics: false,
    preToolIntercept: false,
  }),
});

export class DeepSeekHarnessAdapter extends BaseAgentAdapter {
  constructor(options = {}) {
    super({
      id: 'deepseekharness',
      displayName: 'DeepSeek Harness',
      capabilities: {
        nativeHooks: false,
        logTail: false,
        usageMetrics: false,
        preToolIntercept: false,
      },
    });
    this.descriptor = options.descriptor || DEEPSEEK_HARNESS_ADAPTER_DESCRIPTOR;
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

    const dsDir = path.join(targetDir, '.deepseek');
    const rulesPath = path.join(dsDir, 'rules', 'dev-coach.md');
    const harnessPath = path.join(dsDir, 'harness.json');
    const skillsDir = path.join(dsDir, 'skills');

    const hasDsDir = fs.existsSync(dsDir);
    if (hasDsDir) evidence.push('.deepseek');
    if (fs.existsSync(rulesPath)) evidence.push('.deepseek/rules/dev-coach.md');
    if (fs.existsSync(harnessPath)) evidence.push('.deepseek/harness.json');
    if (fs.existsSync(skillsDir)) evidence.push('.deepseek/skills');

    const cfg = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'));
    const configuredInProject = Array.isArray(cfg?.adapters) && cfg.adapters.includes(this.id);
    if (configuredInProject) evidence.push(`config.json:${this.id}`);

    const detected = hasDsDir || configuredInProject;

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

export { DeepSeekHarnessAdapter as DeepSeekHarness };
