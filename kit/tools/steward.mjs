#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CODE_FILE_EXT_RE,
  CODE_MANIFEST_NAME_RE,
} from './lib/constants.mjs';
import {
  expandEqualsArgs,
  isValidSlug,
  readJsonSafe,
  resolveCanonicalProjectRoot,
  tryGit,
} from './lib/fs-git.mjs';
import {
  resolveHubDir,
  withFileLock,
  writeJsonAtomic,
  tryUpdatePetState,
  tryAppendHubEvent,
} from './lib/hub-registry.mjs';
import { resolveEngineRoot } from './lib/engine-paths.mjs';
import { triggerHubAutostartDetached } from './lib/global-runtime.mjs';
import {
  scrubObject,
  scrubText,
} from './lib/secret-scrub.mjs';
import {
  STEWARD_SCHEMA_VERSION,
  createDefaultStewardState,
  normalizeStewardState,
  transitionPhase,
  recordPremiseNote,
  evaluateStewardEvent,
  buildHandoffDocument,
  applyActionToState,
  derivePetState,
} from './lib/steward-engine.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VALID_CHOICES = new Set(['A', 'B', 'C', 'OVERRIDE', 'DISMISS']);
const VALID_PHASES = new Set([
  'idle',
  'grill',
  'apply',
  's-lane',
  's_lane',
  'bugfix',
  'qa',
  'IDLE_UNBOUND',
  'GRILL_SPEC_LOCKED',
  'APPLY_UNLOCKED',
  'S_LANE_OR_BUGFIX_UNLOCKED',
  'QA_READONLY_LOCKED',
]);

function printHelp() {
  console.log('用法: node .dev-coach/scripts/steward.mjs <子命令> [选项] [--target <dir>] [--json] [--help]');
  console.log('Dev Coach v2 上下文管家引擎 CLI（G1–G5 状态机、双通道拦截、交接包与前提证伪）。');
  console.log('');
  console.log('子命令:');
  console.log('  emit     [--agent <id>] [--event <type>] [--event-json <json>] [--target <dir>] [--json]');
  console.log('           接收并评估一次标准化或宿主原始事件，写入本地状态并尽力同步 Hub');
  console.log('  hook     --agent <id> --event <name> [--event-json <json>] [--pre-tool] [--target <dir>] [--json]');
  console.log('           宿主原生 Hook 入口（ClaudeCode 5 阶段 / Cursor hooks / Codex notify）');
  console.log('  phase    --enter <grill|apply|s-lane|qa|idle> [--reason "..."] [--target <dir>] [--json]');
  console.log('           显式切换 G3 阶段纯度状态机（消除无 Hook 宿主首轮盲区）');
  console.log('  premise  --note "<text>" [--target <dir>] [--json]');
  console.log('           记录 G5 第 2 轮失败后的 attack-the-premise 前提证伪说明并解锁第 3 轮');
  console.log('  eval     --event-json <json> [--pre-tool] [--target <dir>] [--json]');
  console.log('           直接针对指定 CoachEvent JSON 运行 G1–G5 状态机评估');
  console.log('  action   --guidance-id <id> --choice <A|B|C|OVERRIDE|DISMISS> [--guard <id>] [--action-id <id>] [--params <json>] [--slug <slug>] [--target <dir>] [--json]');
  console.log('           执行或确认管家指导卡动作并更新 steward-inbox.json / steward-state.json');
  console.log('  status   [--target <dir>] [--json]');
  console.log('           查看当前项目或 worktree 的 G1–G5 上下文管家状态、脑容量水位与待处理提醒');
  console.log('');
  console.log('通用选项:');
  console.log('  --target <dir>   指定目标项目或 worktree 目录（默认当前工作目录）');
  console.log('  --json           以结构化 JSON 输出');
  console.log('  --help, -h       显示帮助并退出');
}

function parseArgs(rawArgv) {
  const argv = expandEqualsArgs(rawArgv);
  let subcommand = '';
  const opts = {
    agent: '',
    event: '',
    enter: '',
    note: '',
    reason: '',
    eventJson: '',
    guidanceId: '',
    choice: '',
    guard: '',
    actionId: '',
    params: '',
    slug: '',
    target: process.cwd(),
    preTool: false,
    json: false,
    help: false,
    positional: [],
  };

  const valueFlags = new Map([
    ['--agent', 'agent'],
    ['--event', 'event'],
    ['--enter', 'enter'],
    ['--note', 'note'],
    ['--reason', 'reason'],
    ['--event-json', 'eventJson'],
    ['--guidance-id', 'guidanceId'],
    ['--choice', 'choice'],
    ['--guard', 'guard'],
    ['--action-id', 'actionId'],
    ['--params', 'params'],
    ['--slug', 'slug'],
    ['--target', 'target'],
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--pre-tool') {
      opts.preTool = true;
    } else if (valueFlags.has(arg)) {
      const nextVal = argv[i + 1];
      if (nextVal === undefined) {
        throw new Error(`参数 ${arg} 缺少值`);
      }
      const key = valueFlags.get(arg);
      opts[key] = key === 'target' ? path.resolve(nextVal) : nextVal;
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else if (!subcommand) {
      subcommand = arg;
    } else {
      opts.positional.push(arg);
    }
  }

  return { subcommand, opts };
}

function resolveToolScript(projectRoot, name) {
  const root = path.resolve(projectRoot || process.cwd());
  const deployed = path.join(root, '.dev-coach', 'scripts', name);
  if (fs.existsSync(deployed)) return deployed;
  const kitSibling = path.join(__dirname, name);
  if (fs.existsSync(kitSibling)) return kitSibling;
  const qaSibling = path.resolve(__dirname, '..', '..', 'qa-kit', 'tools', name);
  if (fs.existsSync(qaSibling)) return qaSibling;
  return null;
}

function readStdinSafe() {
  try {
    if (process.stdin.isTTY) return '';
    const fd = fs.readFileSync(0, 'utf8');
    return fd ? fd.trim() : '';
  } catch {
    return '';
  }
}

function runJsonToolSafe(scriptPath, args, cwd) {
  if (!scriptPath || !fs.existsSync(scriptPath)) return null;
  try {
    const out = execFileSync(process.execPath, [scriptPath, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    });
    return { exitCode: 0, data: JSON.parse(out || '{}') };
  } catch (err) {
    let parsed = null;
    if (err && err.stdout) {
      try {
        parsed = JSON.parse(String(err.stdout));
      } catch {
        parsed = null;
      }
    }
    return {
      exitCode: Number.isInteger(err && err.status) ? err.status : 1,
      data: parsed,
      error: err && err.message ? err.message : 'CLI failed',
    };
  }
}

function renderStewardInboxMarkdown(inbox) {
  const pending = Array.isArray(inbox?.pending) ? inbox.pending : [];
  const activePending = pending.filter((c) => c && c.status !== 'resolved');
  const lines = [
    '# Dev Coach Context Steward Inbox',
    '',
    `- projectId: ${inbox?.projectId || 'unknown'}`,
    `- pendingCount: ${activePending.length}`,
    '',
  ];
  if (activePending.length === 0) {
    lines.push('当前暂无待处理的管家提醒。', '');
    return lines.join('\n');
  }
  for (const card of activePending) {
    lines.push(`## [${card.severity || 'info'}] ${card.title || card.guardId || 'Steward Guidance'}`);
    lines.push(`- guidanceId: ${card.guidanceId}`);
    lines.push(`- guardId: ${card.guardId}`);
    lines.push(`- status: ${card.status || 'unread'}`);
    if (card.plainReason) lines.push(`- reason: ${card.plainReason}`);
    if (Array.isArray(card.choices) && card.choices.length > 0) {
      lines.push('- choices:');
      for (const ch of card.choices) {
        lines.push(`  - ${ch.key}: ${ch.label}${ch.action ? ` (${ch.action})` : ''}`);
      }
    }
    if (card.resumePrompt) {
      lines.push(`- resumePrompt: ${card.resumePrompt}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function getActiveMilestoneSlug(targetDir) {
  const mp = readJsonSafe(path.join(targetDir, '.dev-coach', 'milestone-progress.json'), { rejectSymlink: true });
  if (mp && typeof mp.slug === 'string' && mp.slug.trim()) {
    return mp.slug.trim();
  }
  const activeDir = path.join(targetDir, 'specs', 'active');
  if (fs.existsSync(activeDir)) {
    try {
      const dirs = fs.readdirSync(activeDir, { withFileTypes: true }).filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
      if (dirs.length > 0) return dirs[0].name;
    } catch {
      // ignore
    }
  }
  return '';
}

function collectEvalContext(targetDir, event, state) {
  const devCoachDir = path.join(targetDir, '.dev-coach');
  const config = readJsonSafe(path.join(devCoachDir, 'config.json'), { rejectSymlink: true }) || null;
  const activeSlug = getActiveMilestoneSlug(targetDir);
  const context = {
    projectRoot: targetDir,
    projectId: state.projectId,
    worktreeId: state.worktreeId,
    config,
    activeSlug,
    lane: null,
    scopeCheck: null,
    dbGuardResult: null,
    qaCheck: null,
  };

  if (activeSlug) {
    const briefPath = path.join(targetDir, 'specs', 'active', activeSlug, 'brief.md');
    if (fs.existsSync(briefPath)) {
      try {
        const briefText = fs.readFileSync(briefPath, 'utf8');
        const laneMatch = /^\s*(?:[-*]\s*)?(?:风险等级|开发车道|lane)\s*[:：]\s*(S|M|L)\b/im.exec(briefText);
        if (laneMatch) {
          context.lane = laneMatch[1].toLowerCase();
        }
      } catch {
        // ignore
      }
    }
  }

  // Optional db-guard.mjs inspect-command delegation when present on disk
  const cmdText = event?.payload?.command;
  if (typeof cmdText === 'string' && cmdText.trim()) {
    const dbGuardScript = resolveToolScript(targetDir, 'db-guard.mjs');
    if (dbGuardScript) {
      const dbRes = runJsonToolSafe(
        dbGuardScript,
        ['inspect-command', cmdText, '--target', targetDir, '--json'],
        targetDir
      );
      if (dbRes && dbRes.data) {
        context.dbGuardResult = dbRes.data;
      }
    }
  }

  // Optional spec-check --check-scope when editing files under an active milestone
  if (
    activeSlug &&
    (event.eventType === 'file.edited' || event.eventType === 'tool.after') &&
    fs.existsSync(path.join(targetDir, 'specs', 'active', activeSlug, 'plan.md'))
  ) {
    const specCheckScript = resolveToolScript(targetDir, 'spec-check.mjs');
    if (specCheckScript) {
      const scRes = runJsonToolSafe(
        specCheckScript,
        [activeSlug, '--check-scope', '--target', targetDir, '--json'],
        targetDir
      );
      if (scRes && scRes.data) {
        const scPayload = scRes.data?.scopeCheck || scRes.data || {};
        context.scopeCheck = {
          outOfScopeFiles: Array.isArray(scPayload.outOfScopeFiles) ? scPayload.outOfScopeFiles : [],
          forbiddenViolations: Array.isArray(scPayload.forbiddenViolations) ? scPayload.forbiddenViolations : [],
        };
      }
    }
  }

  // Optional qa-check --require-pass when in QA_READONLY_LOCKED on Stop / session.idle
  if (state.purityState === 'QA_READONLY_LOCKED' && event.eventType === 'session.idle') {
    const qaScript = resolveToolScript(targetDir, 'qa-check.mjs');
    if (qaScript) {
      const qaRes = runJsonToolSafe(
        qaScript,
        ['--require-pass', '--target', targetDir, '--json'],
        targetDir
      );
      const passed = Boolean(qaRes && qaRes.exitCode === 0 && qaRes.data && qaRes.data.ok !== false);
      const openP0Count = Number.isFinite(qaRes?.data?.p0Count)
        ? qaRes.data.p0Count
        : Number.isFinite(qaRes?.data?.openP0Count)
          ? qaRes.data.openP0Count
          : passed
            ? 0
            : 1;
      context.qaCheck = { passed, openP0Count };
    } else {
      context.qaCheck = { passed: false, openP0Count: 1 };
    }
    if (activeSlug && context.qaCheck.passed && (Number(context.qaCheck.openP0Count) || 0) === 0) {
      const specCheckScript = resolveToolScript(targetDir, 'spec-check.mjs');
      if (specCheckScript) {
        const scRes = runJsonToolSafe(
          specCheckScript,
          [activeSlug, '--stage', 'apply', '--require-approved', '--target', targetDir, '--json'],
          targetDir
        );
        context.applyApproved = scRes?.exitCode === 0;
      }
    }
  }

  return context;
}

function createHandoffArtifact(targetDir, state, { slug = '', reason = '' } = {}) {
  const effectiveSlug = slug || getActiveMilestoneSlug(targetDir) || 'workspace';
  let checkpointTag = null;
  const cpScript = resolveToolScript(targetDir, 'checkpoint.mjs');
  if (cpScript) {
    let cpRes = runJsonToolSafe(cpScript, ['save', `交接前自动存档 (${effectiveSlug})`], targetDir);
    if (!cpRes || cpRes.exitCode !== 0) {
      cpRes = runJsonToolSafe(
        cpScript,
        ['save', `交接前自动存档 (${effectiveSlug})`, '--fallback-backup', '--json'],
        targetDir
      );
    }
    const cpData = readJsonSafe(path.join(targetDir, '.dev-coach', 'checkpoints.json'), { allowArray: true });
    if (Array.isArray(cpData) && cpData.length > 0) {
      checkpointTag = cpData[cpData.length - 1]?.tag || null;
    }
  }

  const mp =
    (effectiveSlug !== 'workspace' &&
      readJsonSafe(path.join(targetDir, '.dev-coach', 'milestones', `${effectiveSlug}.json`), { rejectSymlink: true })) ||
    readJsonSafe(path.join(targetDir, '.dev-coach', 'milestone-progress.json'), { rejectSymlink: true }) ||
    null;
  const cfg = readJsonSafe(path.join(targetDir, '.dev-coach', 'config.json'), { rejectSymlink: true }) || {};

  const completedTasks = [];
  const remainingTasks = [];
  const verifiedFiles = [...(state.touchedFiles || [])];

  if (mp && Array.isArray(mp.tasks)) {
    for (const t of mp.tasks) {
      if (!t) continue;
      const label = `${t.id || 'T'}: ${t.title || ''}`.trim();
      if (t.status === 'done') {
        completedTasks.push(label);
      } else {
        remainingTasks.push(label);
      }
      if (Array.isArray(t.files)) {
        for (const f of t.files) {
          if (typeof f === 'string' && !verifiedFiles.includes(f)) verifiedFiles.push(f);
        }
      }
    }
  }

  const waveInfo = mp
    ? `Wave ${mp.currentWave || 1}/${mp.totalWaves || 1} (${mp.completionPercent || 0}%)`
    : '当前切片阶段';

  const doc = buildHandoffDocument({
    slug: effectiveSlug,
    projectName: cfg.projectName || path.basename(targetDir),
    purityState: state.purityState,
    waveInfo,
    completedTasks,
    remainingTasks,
    verifiedFiles,
    nextCommand:
      effectiveSlug !== 'workspace'
        ? `node .dev-coach/scripts/progress.mjs status --slug ${effectiveSlug} --json`
        : 'node .dev-coach/scripts/steward.mjs status --json',
    checkpointTag,
    reason,
  });

  const safeSlug = effectiveSlug.replace(/[^a-zA-Z0-9._-]/g, '-');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const relPath = `.dev-coach/handoffs/${safeSlug}-${stamp}.md`;
  const absPath = path.join(targetDir, relPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, doc.markdown, 'utf8');

  return {
    handoffPath: relPath,
    absPath,
    starterPrompt: doc.starterPrompt,
    checkpointTag,
  };
}

function postEventToHubBestEffort(payload) {
  let hubInfo = null;
  try {
    hubInfo = readJsonSafe(path.join(resolveHubDir(), 'hub.json'), { rejectSymlink: true });
  } catch {
    hubInfo = null;
  }
  if (!hubInfo || typeof hubInfo.port !== 'number' || hubInfo.port <= 0) {
    return Promise.resolve(false);
  }
  const body = JSON.stringify(scrubObject(payload));
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };
    try {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: hubInfo.port,
          path: '/api/hub/events',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body, 'utf8'),
          },
          timeout: 250,
        },
        (res) => {
          res.resume();
          finish(res.statusCode >= 200 && res.statusCode < 300);
        }
      );
      req.on('timeout', () => {
        req.destroy();
        finish(false);
      });
      req.on('error', () => finish(false));
      req.write(body);
      req.end();
    } catch {
      finish(false);
    }
  });
}

function inferModelContextWindow(modelName) {
  const m = String(modelName || '').toLowerCase();
  if (!m) return 200000;
  if (m.includes('1m') || m.includes('[1m]')) return 1000000;
  return 200000;
}

function extractUsageMetrics(usage, modelName = '', fallbackLimit = 0) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
  const hasTokenField =
    Number.isFinite(usage.tokensUsed) ||
    Number.isFinite(usage.input_tokens) ||
    Number.isFinite(usage.inputTokens) ||
    Number.isFinite(usage.output_tokens) ||
    Number.isFinite(usage.outputTokens) ||
    Number.isFinite(usage.cache_creation_input_tokens) ||
    Number.isFinite(usage.cache_read_input_tokens);
  if (!hasTokenField) return null;

  const inputTokens =
    (Number(usage.input_tokens ?? usage.inputTokens ?? 0) || 0) +
    (Number(usage.cache_creation_input_tokens ?? 0) || 0) +
    (Number(usage.cache_read_input_tokens ?? 0) || 0);
  const outputTokens = Number(usage.output_tokens ?? usage.outputTokens ?? 0) || 0;
  const tokensUsed = Number.isFinite(usage.tokensUsed) ? usage.tokensUsed : inputTokens + outputTokens;
  const tokenLimit =
    Number(usage.tokenLimit ?? usage.contextWindowTokens ?? fallbackLimit ?? 0) ||
    inferModelContextWindow(usage.model || modelName);

  return {
    confidence: 'metered',
    inputTokens,
    outputTokens,
    tokensUsed,
    tokenLimit,
    contextWindowTokens: tokenLimit,
  };
}

function readLatestAssistantUsageFromTranscript(transcriptPath) {
  if (typeof transcriptPath !== 'string' || !transcriptPath.trim()) return null;
  const resolved = path.resolve(transcriptPath.trim());
  let st;
  try {
    st = fs.lstatSync(resolved);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size <= 0) return null;

  let text = '';
  try {
    const maxRead = 2 * 1024 * 1024;
    if (st.size <= maxRead) {
      text = fs.readFileSync(resolved, 'utf8');
    } else {
      const offset = st.size - maxRead;
      const buf = Buffer.allocUnsafe(maxRead);
      const fd = fs.openSync(resolved, 'r');
      try {
        const bytesRead = fs.readSync(fd, buf, 0, maxRead, offset);
        text = buf.subarray(0, bytesRead).toString('utf8');
        const firstNl = text.indexOf('\n');
        if (firstNl >= 0) text = text.slice(firstNl + 1);
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    return null;
  }

  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== 'object') continue;
    const msg = rec.message && typeof rec.message === 'object' ? rec.message : {};
    if (rec.type !== 'assistant' && msg.role !== 'assistant') continue;
    const usage = msg.usage || rec.usage;
    const metrics = extractUsageMetrics(
      usage,
      msg.model || rec.model || '',
      rec.contextWindowTokens || rec.tokenLimit || 0
    );
    if (metrics) return metrics;
  }
  return null;
}

function mapHookToCoachEvent(agentId, hookEventName, rawPayload, targetDir, canon) {
  const agent = (agentId || 'agents-generic').trim().toLowerCase();
  const rawName = String(hookEventName || '').trim();
  const data = rawPayload && typeof rawPayload === 'object' ? rawPayload : {};
  const toolInput = data.tool_input && typeof data.tool_input === 'object' ? data.tool_input : data.input || {};
  const toolName = data.tool_name || data.toolName || data.tool || '';

  const targetFiles = [];
  for (const src of [data, toolInput]) {
    if (Array.isArray(src.targetFiles)) {
      for (const f of src.targetFiles) if (typeof f === 'string' && f.trim()) targetFiles.push(f.trim());
    }
    for (const k of ['file_path', 'filePath', 'path', 'target_file']) {
      if (typeof src[k] === 'string' && src[k].trim()) targetFiles.push(src[k].trim());
    }
  }
  const command =
    typeof toolInput.command === 'string'
      ? toolInput.command
      : typeof data.command === 'string'
        ? data.command
        : typeof data.cmd === 'string'
          ? data.cmd
          : null;

  let eventType = data.eventType || '';
  let preToolIntercept = false;
  let sourceTier = 'native_hook';

  if (agent === 'claudecode') {
    if (rawName === 'SessionStart') eventType = 'session.start';
    else if (rawName === 'UserPromptSubmit') eventType = 'prompt.submitted';
    else if (rawName === 'PreToolUse') {
      eventType = 'tool.before';
      preToolIntercept = true;
    } else if (rawName === 'PostToolUse') {
      const isEdit = ['Edit', 'Write', 'MultiEdit'].includes(toolName) || targetFiles.length > 0;
      eventType = isEdit ? 'file.edited' : 'tool.after';
    } else if (rawName === 'Stop') {
      eventType = 'session.idle';
    }
  } else if (agent === 'cursor') {
    if (rawName === 'beforeShellExecution') {
      eventType = 'tool.before';
      preToolIntercept = true;
    } else if (rawName === 'afterFileEdit') {
      eventType = 'file.edited';
    } else if (rawName === 'stop') {
      eventType = 'session.idle';
    }
  }

  if (!eventType) {
    const known = new Set([
      'session.start',
      'prompt.submitted',
      'tool.before',
      'tool.after',
      'file.edited',
      'test.result',
      'model.usage',
      'session.idle',
      'session.end',
    ]);
    eventType = known.has(rawName) ? rawName : 'tool.after';
  }

  const eventId =
    typeof data.eventId === 'string' && data.eventId.trim()
      ? data.eventId.trim()
      : `evt_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

  const payload = {
    ...(data.payload && typeof data.payload === 'object' ? data.payload : {}),
    ...(toolName ? { toolName } : {}),
    ...(targetFiles.length > 0 ? { targetFiles: [...new Set(targetFiles)] } : {}),
    ...(command ? { command } : {}),
  };

  if (eventType === 'file.edited' && payload.isCodeFile === undefined && targetFiles.length > 0) {
    const base = path.basename(targetFiles[0]);
    payload.isCodeFile = CODE_FILE_EXT_RE.test(base) || CODE_MANIFEST_NAME_RE.test(base);
  }
  if (eventType === 'prompt.submitted' && typeof data.prompt === 'string' && !payload.promptDigest) {
    payload.promptDigest = scrubText(data.prompt).slice(0, 160);
    payload.charCount = data.prompt.length;
  }
  if (data.tool_response && typeof data.tool_response === 'object') {
    if (typeof data.tool_response.exitCode === 'number') payload.exitCode = data.tool_response.exitCode;
    if (typeof data.tool_response.stderr === 'string') payload.stderr = data.tool_response.stderr;
  }
  if (agent === 'claudecode' && rawName === 'Stop') {
    const metered =
      extractUsageMetrics(data.usage, data.model || '', data.tokenLimit || data.contextWindowTokens || 0) ||
      readLatestAssistantUsageFromTranscript(data.transcript_path);
    if (metered) {
      payload.confidence = 'metered';
      payload.inputTokens = metered.inputTokens;
      payload.outputTokens = metered.outputTokens;
      payload.tokensUsed = metered.tokensUsed;
      payload.tokenLimit = metered.tokenLimit;
      payload.contextWindowTokens = metered.contextWindowTokens;
      payload.meteredMetrics = {
        confidence: 'metered',
        tokensUsed: metered.tokensUsed,
        tokenLimit: metered.tokenLimit,
        inputTokens: metered.inputTokens,
        outputTokens: metered.outputTokens,
      };
    }
  }

  return {
    preToolIntercept,
    event: scrubObject({
      eventId,
      schemaVersion: 2,
      timestamp: data.timestamp || new Date().toISOString(),
      projectId: canon.projectId,
      workspaceRoot: canon.canonicalPath,
      worktreePath: canon.worktreeRoot,
      agentType: agent,
      sessionId: data.sessionId || data.session_id || 'cli-session',
      sourceTier,
      eventType,
      payload,
      sanitized: true,
    }),
  };
}

function appendInboxCards(targetDir, projectId, worktreeId, newCards) {
  if (!Array.isArray(newCards) || newCards.length === 0) {
    return null;
  }
  const inboxPath = path.join(targetDir, '.dev-coach', 'steward-inbox.json');
  const inboxMdPath = path.join(targetDir, '.dev-coach', 'steward-inbox.md');
  const existing = readJsonSafe(inboxPath, { rejectSymlink: true }) || {
    schemaVersion: STEWARD_SCHEMA_VERSION,
    projectId,
    worktreeId,
    pending: [],
  };
  const pending = Array.isArray(existing.pending) ? existing.pending.slice() : [];
  for (const card of newCards) {
    if (!card || !card.guidanceId) continue;
    const idx = pending.findIndex((item) => item && item.guidanceId === card.guidanceId);
    if (idx >= 0) pending[idx] = card;
    else pending.push(card);
  }
  const nextInbox = {
    schemaVersion: STEWARD_SCHEMA_VERSION,
    projectId: existing.projectId || projectId,
    worktreeId: existing.worktreeId ?? worktreeId,
    pending: pending.slice(-50),
  };
  writeJsonAtomic(inboxPath, nextInbox);
  fs.writeFileSync(inboxMdPath, renderStewardInboxMarkdown(nextInbox), 'utf8');
  return inboxPath;
}

async function processAndEmitEvent(targetDir, rawEvent, { preToolIntercept = false } = {}) {
  const canon = resolveCanonicalProjectRoot(targetDir);
  const devCoachDir = path.join(targetDir, '.dev-coach');
  const lockPath = path.join(devCoachDir, '.state.lock');
  const statePath = path.join(devCoachDir, 'steward-state.json');

  const event = scrubObject({
    eventId:
      typeof rawEvent.eventId === 'string' && rawEvent.eventId.trim()
        ? rawEvent.eventId.trim()
        : `evt_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    schemaVersion: 2,
    timestamp: rawEvent.timestamp || new Date().toISOString(),
    projectId: rawEvent.projectId || canon.projectId,
    workspaceRoot: rawEvent.workspaceRoot || canon.canonicalPath,
    worktreePath: rawEvent.worktreePath || canon.worktreeRoot,
    agentType: rawEvent.agentType || 'agents-generic',
    sessionId: rawEvent.sessionId || 'cli-session',
    sourceTier: rawEvent.sourceTier || 'native_hook',
    eventType: rawEvent.eventType || 'tool.after',
    payload: rawEvent.payload && typeof rawEvent.payload === 'object' ? rawEvent.payload : {},
    sanitized: true,
  });

  let evalRes = null;
  let handoffArtifact = null;
  let inboxPath = null;

  withFileLock(lockPath, () => {
    const existingRaw = readJsonSafe(statePath, { rejectSymlink: true });
    const state = normalizeStewardState(existingRaw, {
      projectId: canon.projectId,
      worktreeId: canon.isMainWorktree ? null : canon.worktreeId,
      sessionId: event.sessionId,
    });
    const context = collectEvalContext(targetDir, event, state);
    evalRes = evaluateStewardEvent(event, state, context);

    if (!evalRes.duplicate) {
      if (evalRes.handoffRequired) {
        handoffArtifact = createHandoffArtifact(targetDir, evalRes.nextState, {
          slug: context.activeSlug,
          reason: evalRes.handoffReason || 'G4 自动交接',
        });
        evalRes.nextState.latestHandoffPath = handoffArtifact.handoffPath;
        for (const card of evalRes.guidanceCards) {
          if (card.guardId === 'G4_SESSION_HANDOFF' || card.guardId === 'G1_CAPACITY_FOCUS') {
            card.resumePrompt = handoffArtifact.starterPrompt;
            card.metadata = {
              ...(card.metadata || {}),
              handoffPath: handoffArtifact.handoffPath,
              checkpointTag: handoffArtifact.checkpointTag,
            };
          }
        }
      }

      if (evalRes.breakerAlertMessage) {
        const progressScript = resolveToolScript(targetDir, 'progress.mjs');
        const hasMilestone =
          fs.existsSync(path.join(devCoachDir, 'milestone-progress.json')) ||
          (context.activeSlug && fs.existsSync(path.join(devCoachDir, 'milestones', `${context.activeSlug}.json`)));
        if (progressScript && hasMilestone) {
          const alertArgs = ['alert', '--level', 'breaker', '--message', evalRes.breakerAlertMessage, '--json'];
          if (context.activeSlug) {
            alertArgs.push('--slug', context.activeSlug);
          }
          runJsonToolSafe(progressScript, alertArgs, targetDir);
        }
      }

      writeJsonAtomic(statePath, evalRes.nextState);
      if (!preToolIntercept || !evalRes.blocked) {
        if (evalRes.guidanceCards.length > 0) {
          inboxPath = appendInboxCards(
            targetDir,
            canon.projectId,
            canon.isMainWorktree ? null : canon.worktreeId,
            evalRes.guidanceCards
          );
        }
      }
    }
  });

  // Best-effort Hub sync (with alreadyEvaluated: true so Hub never double-counts turns/retries)
  const hubSynced = await postEventToHubBestEffort({
    ...event,
    alreadyEvaluated: true,
    payload: {
      ...(event.payload || {}),
      petState: evalRes.petState,
      guidanceCard: evalRes.primaryGuidance || null,
    },
  });
  if (!hubSynced) {
    try {
      triggerHubAutostartDetached({
        engineRoot: resolveEngineRoot(canon.projectRoot),
        hubDir: resolveHubDir(),
      });
    } catch {
      // best-effort detached wake only
    }
    tryAppendHubEvent(
      canon.projectId,
      {
        ...event,
        sanitized: true,
      },
      { bestEffort: true }
    );
    if (evalRes && evalRes.petState) {
      tryUpdatePetState(canon.projectId, { state: evalRes.petState }, { bestEffort: true });
    }
  }

  return {
    ok: true,
    projectId: canon.projectId,
    worktreeId: canon.isMainWorktree ? null : canon.worktreeId,
    event,
    duplicate: evalRes.duplicate,
    blocked: evalRes.blocked,
    preToolIntercept,
    petState: evalRes.petState,
    purityState: evalRes.nextState.purityState,
    contextCapacity: evalRes.nextState.contextCapacity,
    guidanceCards: evalRes.guidanceCards,
    primaryGuidance: evalRes.primaryGuidance,
    handoff: handoffArtifact,
    inboxPath,
    resumePrompt: evalRes.primaryGuidance?.resumePrompt || handoffArtifact?.starterPrompt || null,
    state: evalRes.nextState,
  };
}

function executeActionCommand(targetDir, { guidanceId, guardId, choiceKey, actionId, params = {}, slug = '' }) {
  const act = String(actionId || '').trim();
  const effectiveSlug = slug || (typeof params.slug === 'string' ? params.slug.trim() : '') || getActiveMilestoneSlug(targetDir);

  if (act === 'append_backlog') {
    const backlogPath = path.join(targetDir, 'specs', 'backlog.md');
    fs.mkdirSync(path.dirname(backlogPath), { recursive: true });
    const note =
      typeof params.note === 'string' && params.note.trim()
        ? scrubText(params.note.trim())
        : `来自管家 ${guardId || 'Steward'} 记入待办 (${new Date().toISOString()})`;
    const existing = fs.existsSync(backlogPath) ? fs.readFileSync(backlogPath, 'utf8') : '# 需求池 (Backlog)\n\n';
    fs.writeFileSync(backlogPath, `${existing.trimEnd()}\n- [ ] ${note}\n`, 'utf8');
    return { action: 'append_backlog', backlogPath: 'specs/backlog.md' };
  }

  if (act === 'worktree_create' || act === 'create_worktree') {
    const newSlug =
      typeof params.slug === 'string' && isValidSlug(params.slug.trim())
        ? params.slug.trim()
        : `feat-${Date.now().toString(36)}`;
    const headCheck = tryGit(targetDir, ['rev-parse', '--verify', 'HEAD']);
    if (!headCheck.ok) {
      const cpScript = resolveToolScript(targetDir, 'checkpoint.mjs');
      if (cpScript) {
        runJsonToolSafe(cpScript, ['save', '创建并行分支前初始化基线'], targetDir);
      }
    }
    const wtScript = resolveToolScript(targetDir, 'worktree.mjs');
    if (!wtScript) {
      throw new Error('未找到 worktree.mjs');
    }
    const wtRes = runJsonToolSafe(wtScript, ['create', '--slug', newSlug, '--json'], targetDir);
    if (!wtRes || wtRes.exitCode !== 0) {
      throw new Error(wtRes?.error || '创建并行 worktree 失败');
    }
    return { action: 'worktree_create', slug: newSlug, output: wtRes.data };
  }

  if (act === 'checkpoint_save') {
    const cpScript = resolveToolScript(targetDir, 'checkpoint.mjs');
    const label = typeof params.label === 'string' && params.label.trim() ? scrubText(params.label.trim()) : '管家自动保护点';
    if (cpScript) {
      let res = runJsonToolSafe(cpScript, ['save', '--', label], targetDir);
      if (!res || res.exitCode !== 0) {
        res = runJsonToolSafe(cpScript, ['save', label, '--fallback-backup', '--json'], targetDir);
      }
      return { action: 'checkpoint_save', label, result: res };
    }
    return { action: 'checkpoint_save', label, skipped: true };
  }

  if (act === 'checkpoint_restore') {
    const cpScript = resolveToolScript(targetDir, 'checkpoint.mjs');
    let tag = typeof params.rollbackTag === 'string' ? params.rollbackTag.trim() : '';
    if (!tag) {
      const cps = readJsonSafe(path.join(targetDir, '.dev-coach', 'checkpoints.json'), { allowArray: true });
      if (Array.isArray(cps) && cps.length > 0) {
        tag = cps[cps.length - 1]?.tag || '';
      }
    }
    if (!/^devcoach-cp-\d+$/.test(tag)) {
      return { action: 'checkpoint_restore', skipped: true, reason: '无可用的 devcoach-cp-* 检查点' };
    }
    const res = runJsonToolSafe(cpScript, ['restore', tag], targetDir);
    if (!res || res.exitCode !== 0) {
      throw new Error(res?.error || `回退检查点 ${tag} 失败`);
    }
    return { action: 'checkpoint_restore', tag };
  }

  if (act === 'revert_to_grill_spec_locked') {
    let specValid = null;
    if (effectiveSlug) {
      const specScript = resolveToolScript(targetDir, 'spec-check.mjs');
      if (specScript) {
        specValid = runJsonToolSafe(
          specScript,
          [effectiveSlug, '--stage', 'apply', '--require-approved', '--target', targetDir, '--json'],
          targetDir
        );
      }
    }
    return {
      action: 'revert_to_grill_spec_locked',
      slug: effectiveSlug,
      specValid: specValid ? specValid.exitCode === 0 : null,
    };
  }

  return {
    action: act || choiceKey.toLowerCase(),
    guidanceId,
    applied: true,
  };
}

async function handleEmitOrEval(subcommand, opts) {
  const targetDir = opts.target;
  const canon = resolveCanonicalProjectRoot(targetDir);
  let rawInput = null;
  const rawJsonText = opts.eventJson || (opts.positional.length > 0 ? opts.positional[0] : '') || readStdinSafe();
  if (rawJsonText) {
    try {
      rawInput = JSON.parse(rawJsonText);
    } catch (err) {
      throw new Error(`--event-json / stdin JSON 解析失败: ${err.message}`);
    }
  } else {
    rawInput = {};
  }

  if (subcommand === 'eval' && opts.eventJson) {
    const preTool = Boolean(opts.preTool || rawInput.preToolIntercept === true);
    return processAndEmitEvent(targetDir, rawInput, { preToolIntercept: preTool });
  }

  const mapped = mapHookToCoachEvent(
    opts.agent || rawInput.agentType || 'agents-generic',
    opts.event || rawInput.eventType || 'tool.after',
    rawInput,
    targetDir,
    canon
  );
  const preTool = Boolean(opts.preTool || mapped.preToolIntercept);
  return processAndEmitEvent(targetDir, mapped.event, { preToolIntercept: preTool });
}

function handlePhase(opts) {
  if (!opts.enter || !VALID_PHASES.has(opts.enter)) {
    throw new Error('phase 需要有效参数 --enter <grill|apply|s-lane|qa|idle>');
  }
  const targetDir = opts.target;
  const canon = resolveCanonicalProjectRoot(targetDir);
  const devCoachDir = path.join(targetDir, '.dev-coach');
  const lockPath = path.join(devCoachDir, '.state.lock');
  const statePath = path.join(devCoachDir, 'steward-state.json');

  const activeSlug = getActiveMilestoneSlug(targetDir);
  let applyApproved = false;
  if ((opts.enter === 'idle' || opts.enter === 'IDLE_UNBOUND') && activeSlug) {
    const specCheckScript = resolveToolScript(targetDir, 'spec-check.mjs');
    if (specCheckScript) {
      const scRes = runJsonToolSafe(
        specCheckScript,
        [activeSlug, '--stage', 'apply', '--require-approved', '--target', targetDir, '--json'],
        targetDir
      );
      applyApproved = scRes?.exitCode === 0;
    }
  }

  const nextState = withFileLock(lockPath, () => {
    const cur = readJsonSafe(statePath, { rejectSymlink: true }) || createDefaultStewardState({
      projectId: canon.projectId,
      worktreeId: canon.isMainWorktree ? null : canon.worktreeId,
    });
    const updated = transitionPhase(cur, opts.enter, {
      projectId: canon.projectId,
      worktreeId: canon.isMainWorktree ? null : canon.worktreeId,
      reason: opts.reason,
      applyApproved,
    });
    writeJsonAtomic(statePath, updated);
    return updated;
  });

  const petState = derivePetState(nextState, []);
  tryUpdatePetState(canon.projectId, { state: petState }, { bestEffort: true });

  return {
    ok: true,
    subcommand: 'phase',
    projectId: canon.projectId,
    purityState: nextState.purityState,
    purityReason: nextState.purityReason,
    petState,
    state: nextState,
  };
}

function handlePremise(opts) {
  const note = String(opts.note || '').trim();
  if (!note) {
    throw new Error('premise 需要非空的 --note "<前提证伪说明>"');
  }
  const targetDir = opts.target;
  const canon = resolveCanonicalProjectRoot(targetDir);
  const devCoachDir = path.join(targetDir, '.dev-coach');
  const lockPath = path.join(devCoachDir, '.state.lock');
  const statePath = path.join(devCoachDir, 'steward-state.json');

  const nextState = withFileLock(lockPath, () => {
    const cur = readJsonSafe(statePath, { rejectSymlink: true }) || createDefaultStewardState({
      projectId: canon.projectId,
      worktreeId: canon.isMainWorktree ? null : canon.worktreeId,
    });
    const updated = recordPremiseNote(cur, note);
    writeJsonAtomic(statePath, updated);
    return updated;
  });

  const petState = derivePetState(nextState, []);
  tryUpdatePetState(canon.projectId, { state: petState }, { bestEffort: true });

  return {
    ok: true,
    subcommand: 'premise',
    projectId: canon.projectId,
    premiseCheckPending: nextState.premiseCheckPending,
    premiseNote: nextState.premiseNote,
    petState,
    state: nextState,
  };
}

function handleAction(opts) {
  const guidanceId = String(opts.guidanceId || '').trim();
  const choice = String(opts.choice || 'DISMISS').trim().toUpperCase();
  if (!guidanceId) {
    throw new Error('action 需要 --guidance-id <id>');
  }
  if (!VALID_CHOICES.has(choice)) {
    throw new Error(`无效的 --choice: ${choice}（支持 A|B|C|OVERRIDE|DISMISS）`);
  }
  let params = {};
  if (opts.params) {
    try {
      params = JSON.parse(opts.params);
    } catch (err) {
      throw new Error(`--params JSON 解析失败: ${err.message}`);
    }
  }

  const targetDir = opts.target;
  const canon = resolveCanonicalProjectRoot(targetDir);
  const devCoachDir = path.join(targetDir, '.dev-coach');
  const lockPath = path.join(devCoachDir, '.state.lock');
  const statePath = path.join(devCoachDir, 'steward-state.json');
  const inboxPath = path.join(devCoachDir, 'steward-inbox.json');
  const inboxMdPath = path.join(devCoachDir, 'steward-inbox.md');

  let resolvedCard = null;
  let guardId = opts.guard || '';
  let actionId = opts.actionId || '';
  let actionResult = null;
  let handoffArtifact = null;

  const nextState = withFileLock(lockPath, () => {
    const inbox = readJsonSafe(inboxPath, { rejectSymlink: true }) || {
      schemaVersion: STEWARD_SCHEMA_VERSION,
      projectId: canon.projectId,
      worktreeId: canon.isMainWorktree ? null : canon.worktreeId,
      pending: [],
    };
    if (Array.isArray(inbox.pending)) {
      for (const card of inbox.pending) {
        if (card && card.guidanceId === guidanceId) {
          card.status = 'resolved';
          card.resolvedChoice = choice;
          card.resolvedAt = new Date().toISOString();
          resolvedCard = card;
          if (!guardId && card.guardId) guardId = card.guardId;
          if (!actionId && Array.isArray(card.choices)) {
            const foundChoice = card.choices.find((c) => String(c.key).toUpperCase() === choice);
            if (foundChoice && foundChoice.action) actionId = foundChoice.action;
          }
        }
      }
      writeJsonAtomic(inboxPath, inbox);
      fs.writeFileSync(inboxMdPath, renderStewardInboxMarkdown(inbox), 'utf8');
    }

    const curState = normalizeStewardState(
      readJsonSafe(statePath, { rejectSymlink: true }),
      {
        projectId: canon.projectId,
        worktreeId: canon.isMainWorktree ? null : canon.worktreeId,
      }
    );

    const updatedState = applyActionToState(curState, { guardId, choiceKey: choice, actionId });

    if (actionId === 'handoff_create') {
      handoffArtifact = createHandoffArtifact(targetDir, updatedState, {
        slug: opts.slug || params.slug || '',
        reason: `用户选择交接 (${guardId || 'Steward'} ${choice})`,
      });
      updatedState.latestHandoffPath = handoffArtifact.handoffPath;
      actionResult = { action: 'handoff_create', ...handoffArtifact };
    } else {
      actionResult = executeActionCommand(targetDir, {
        guidanceId,
        guardId,
        choiceKey: choice,
        actionId,
        params,
        slug: opts.slug,
      });
    }

    writeJsonAtomic(statePath, updatedState);
    return updatedState;
  });

  const petState = derivePetState(nextState, []);
  tryUpdatePetState(canon.projectId, { state: petState }, { bestEffort: true });

  const resumePrompt =
    (handoffArtifact && handoffArtifact.starterPrompt) ||
    (resolvedCard && resolvedCard.resumePrompt) ||
    `已完成管家选项 [${choice}]（${guardId || 'Steward'}），请在 ${targetDir} 继续当前任务。`;

  return {
    ok: true,
    subcommand: 'action',
    projectId: canon.projectId,
    guidanceId,
    guardId: guardId || null,
    choiceKey: choice,
    actionId: actionId || null,
    actionResult,
    handoff: handoffArtifact,
    resumePrompt,
    petState,
    purityState: nextState.purityState,
    state: nextState,
  };
}

function handleStatus(opts) {
  const targetDir = opts.target;
  const canon = resolveCanonicalProjectRoot(targetDir);
  const devCoachDir = path.join(targetDir, '.dev-coach');
  const statePath = path.join(devCoachDir, 'steward-state.json');
  const inboxPath = path.join(devCoachDir, 'steward-inbox.json');

  const rawState = readJsonSafe(statePath, { rejectSymlink: true });
  const state = normalizeStewardState(rawState, {
    projectId: canon.projectId,
    worktreeId: canon.isMainWorktree ? null : canon.worktreeId,
  });
  const inbox = readJsonSafe(inboxPath, { rejectSymlink: true }) || {
    schemaVersion: STEWARD_SCHEMA_VERSION,
    projectId: canon.projectId,
    pending: [],
  };
  const pending = Array.isArray(inbox.pending) ? inbox.pending.filter((c) => c && c.status !== 'resolved') : [];
  const petState = derivePetState(state, pending);

  return {
    ok: true,
    subcommand: 'status',
    projectId: canon.projectId,
    worktreeId: canon.isMainWorktree ? null : canon.worktreeId,
    purityState: state.purityState,
    premiseCheckPending: state.premiseCheckPending,
    breakerOpen: state.breakerOpen,
    contextCapacity: state.contextCapacity,
    pendingCount: pending.length,
    pendingGuidance: pending,
    latestHandoffPath: state.latestHandoffPath,
    petState,
    state,
  };
}

async function main() {
  const { subcommand, opts } = parseArgs(process.argv.slice(2));
  if (opts.help || !subcommand) {
    printHelp();
    process.exit(0);
  }

  let result;
  if (subcommand === 'emit' || subcommand === 'hook' || subcommand === 'eval') {
    result = await handleEmitOrEval(subcommand, opts);
    if (result.preToolIntercept && result.blocked && result.primaryGuidance) {
      const blockOutput = {
        decision: 'block',
        reason: scrubText(result.primaryGuidance.plainReason || result.primaryGuidance.title),
        guidanceCard: result.primaryGuidance,
      };
      console.log(JSON.stringify(blockOutput));
      process.exit(2);
    }
  } else if (subcommand === 'phase') {
    result = handlePhase(opts);
  } else if (subcommand === 'premise') {
    result = handlePremise(opts);
  } else if (subcommand === 'action') {
    result = handleAction(opts);
  } else if (subcommand === 'status') {
    result = handleStatus(opts);
  } else {
    throw new Error(`未知子命令: ${subcommand}（使用 --help 查看用法）`);
  }

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    if (subcommand === 'status') {
      console.log(`🧭 Context Steward (${result.projectId})`);
      console.log(`- 阶段门禁 (G3): ${result.purityState} | 桌宠状态: ${result.petState}`);
      console.log(
        `- 脑容量 (G1): ${result.contextCapacity.badge} (${Math.round((result.contextCapacity.ratio || 0) * 100)}%, ${result.contextCapacity.confidence})`
      );
      console.log(`- 待处理提醒: ${result.pendingCount} 条`);
    } else {
      console.log(`✅ Steward ${subcommand} 执行完成 (petState=${result.petState || 'guarding'})`);
      if (result.resumePrompt) {
        console.log(`👉 Resume Prompt: ${result.resumePrompt}`);
      }
    }
  }
}

main().catch((err) => {
  console.error(`❌ ${err && err.message ? err.message : String(err)}`);
  process.exit(1);
});
