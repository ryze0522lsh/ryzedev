import fs from 'node:fs';
import path from 'node:path';
import { BaseAgentAdapter } from './base.mjs';
import {
  createProbeStateCache,
  probeGitFsChanges,
} from './generic-fs.mjs';
import {
  readJsonSafe,
  hasAgentsKitMarkers,
} from '../lib/fs-git.mjs';

export const ANTIGRAVITY_ADAPTER_DESCRIPTOR = Object.freeze({
  id: 'antigravity',
  displayName: 'Antigravity',
  module: './antigravity.mjs',
  ruleTargets: ['.agent/rules/dev-coach.md', 'GEMINI.md'],
  markerDirs: ['.agent', '.antigravity'],
  skillDirs: ['.agent/skills', '.agents/skills'],
  defaultCapabilities: Object.freeze({
    nativeHooks: false,
    logTail: false,
    usageMetrics: false,
    preToolIntercept: false,
  }),
});

export class AntigravityAdapter extends BaseAgentAdapter {
  constructor(options = {}) {
    super({
      id: 'antigravity',
      displayName: 'Antigravity',
      capabilities: {
        nativeHooks: false,
        logTail: false,
        usageMetrics: false,
        preToolIntercept: false,
      },
    });
    this.descriptor = options.descriptor || ANTIGRAVITY_ADAPTER_DESCRIPTOR;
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

    const agentDir = path.join(targetDir, '.agent');
    const antigravityDir = path.join(targetDir, '.antigravity');
    const rulesPath = path.join(agentDir, 'rules', 'dev-coach.md');
    const workflowsDir = path.join(agentDir, 'workflows');
    const mcpPath = path.join(antigravityDir, 'mcp.json');
    const geminiPath = path.join(targetDir, 'GEMINI.md');

    const hasAgentDir = fs.existsSync(agentDir);
    const hasAntigravityDir = fs.existsSync(antigravityDir);
    if (hasAgentDir) evidence.push('.agent');
    if (fs.existsSync(rulesPath)) evidence.push('.agent/rules/dev-coach.md');
    if (fs.existsSync(workflowsDir)) evidence.push('.agent/workflows');
    if (hasAntigravityDir) evidence.push('.antigravity');
    if (fs.existsSync(mcpPath)) evidence.push('.antigravity/mcp.json');

    let hasGeminiMarkers = false;
    if (fs.existsSync(geminiPath)) {
      try {
        if (hasAgentsKitMarkers(fs.readFileSync(geminiPath, 'utf8'))) {
          hasGeminiMarkers = true;
          evidence.push('GEMINI.md');
        }
      } catch {
        // ignore read failure
      }
    }

    const cfg = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'));
    const configuredInProject = Array.isArray(cfg?.adapters) && cfg.adapters.includes(this.id);
    if (configuredInProject) evidence.push(`config.json:${this.id}`);

    const detected =
      hasAgentDir ||
      hasAntigravityDir ||
      hasGeminiMarkers ||
      configuredInProject;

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

export { AntigravityAdapter as Antigravity };
