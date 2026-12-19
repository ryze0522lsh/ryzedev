#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import {
  COMMAND_PAIRS,
  UNIFIED_INIT_COMMAND,
  VALID_COMMAND_STYLES,
  DEFAULT_COMMAND_STYLE,
} from './lib/constants.mjs';
import {
  REPO_ROOT,
  resolveEngineRoot,
  resolveToolPath,
  isGlobalEngineMode,
} from './lib/engine-paths.mjs';
import {
  expandEqualsArgs,
  isSameDir,
  isSubDir,
  isValidSlug,
  readJsonSafe,
  tryGit,
} from './lib/fs-git.mjs';
import {
  renderSkillForHost,
} from './lib/host-render.mjs';
import {
  inspectPreCommitGuard,
} from './lib/secret-scan.mjs';
import {
  containsSecret,
  scrubObject,
  scrubText,
} from './lib/secret-scrub.mjs';
import {
  detectDestructiveCommand,
  normalizeStewardState,
} from './lib/steward-engine.mjs';

const __filename = fileURLToPath(import.meta.url);
const PROTOCOL_VERSION = '2024-11-05';
const SERVER_NAME = 'dev-coach-mcp';

const PAIR_BY_ID = new Map(COMMAND_PAIRS.map((p) => [p.id, p]));

class JsonRpcError extends Error {
  constructor(code, message, data = undefined) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

export const TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'spec_check',
    description: '检查 specs/ 规格骨架、S/M/L 车道、阶段门禁与 plan.md 爆炸半径 (--check-scope)。',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: '可选：功能提案标识' },
        stage: {
          type: 'string',
          enum: ['brief', 'prototype', 'architecture', 'milestone', 'apply'],
          description: '可选：目标门禁阶段',
        },
        lane: {
          type: 'string',
          enum: ['auto', 's', 'm', 'l'],
          description: '可选：风险车道',
        },
        requireApproved: { type: 'boolean', description: '是否要求达到 apply 已确认门禁' },
        checkScope: { type: 'boolean', description: '是否校验 plan.md 爆炸半径白名单/禁止清单' },
        checkFocus: { type: 'boolean', description: '是否执行反发散与过度防御静态审计 (--check-focus)' },
        strictFocus: { type: 'boolean', description: '严格模式：任何发散/过度防御告警均拦截 (--strict-focus)' },
        staged: { type: 'boolean', description: '仅检查 Git 暂存区文件（需配合 checkScope 或 checkFocus）' },
        base: { type: 'string', description: '基准 Git 引用（需配合 checkScope 或 checkFocus）' },
        uiLint: { type: 'boolean', description: '是否附带执行 UI 静态合规检查' },
        deployCheck: { type: 'boolean', description: '是否附带执行部署红线门禁' },
        dbCheck: { type: 'boolean', description: '是否附带执行数据库迁移可逆性门禁' },
        target: { type: 'string', description: '可选：目标项目目录' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'checkpoint_save',
    description: '在通过门禁与提交前安全扫描后，保存 Git 检查点快照（或 --fallback-backup 本地备份）。',
    inputSchema: {
      type: 'object',
      properties: {
        label: { type: 'string', description: '检查点说明（白话描述）' },
        slug: { type: 'string', description: '可选：关联的功能提案标识' },
        fallbackBackup: { type: 'boolean', description: '只读 .git 沙箱下仅保存本地备份快照' },
        target: { type: 'string', description: '可选：目标项目目录' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'checkpoint_restore',
    description: '安全回退到指定的历史检查点编号（保留分支完整历史）。',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: '检查点编号，如 devcoach-cp-001' },
        target: { type: 'string', description: '可选：目标项目目录' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'progress_update',
    description: '读写 .dev-coach/config.json 与里程碑任务/分身/告警/成本进度（progress.mjs）。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: [
            'status',
            'init-config',
            'get-config',
            'init-milestone',
            'update-task',
            'subagent',
            'checkpoint',
            'alert',
            'record-cost',
            'list-milestones',
            'switch-milestone',
            'resume-milestone',
          ],
          description: 'progress.mjs 子命令',
        },
        slug: { type: 'string' },
        id: { type: 'string' },
        title: { type: 'string' },
        status: { type: 'string' },
        owner: { type: 'string' },
        files: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' } },
          ],
        },
        notes: { type: 'string' },
        wave: { type: 'integer', minimum: 1 },
        waves: { type: 'integer', minimum: 1 },
        tasksJson: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'object' } },
          ],
        },
        tasks: { type: 'array', items: { type: 'object' } },
        mode: { type: 'string' },
        fallbackReason: { type: 'string' },
        tier: { type: 'string', enum: ['S', 'M', 'L', 's', 'm', 'l'] },
        role: {
          type: 'string',
          enum: ['coach-manager', 'coach-explorer', 'coach-worker', 'coach-verifier'],
        },
        taskId: { type: 'string' },
        label: { type: 'string' },
        level: { type: 'string', enum: ['info', 'warn', 'breaker'] },
        message: { type: 'string' },
        category: { type: 'string', enum: ['ui', 'non-ui'] },
        scopeProfile: { type: 'string', enum: ['personal', 'internal', 'production'], description: '可选：目标使用画像（init-config 生效）' },
        layoutStyle: { type: 'string', enum: ['en', 'zh'] },
        commandStyle: { type: 'string', enum: ['pinyin', 'en', 'both'] },
        agents: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' } },
          ],
        },
        manager: { type: ['boolean', 'string'] },
        sync: { type: 'string', enum: ['wave', 'manual', 'off'] },
        projectName: { type: 'string' },
        projectType: { type: 'string', enum: ['new', 'existing'] },
        pollMs: { type: 'integer', minimum: 1 },
        meteredTokens: { type: 'integer', minimum: 0 },
        estimatedTurns: { type: 'integer', minimum: 0 },
        reworkCount: { type: 'integer', minimum: 0 },
        reworkTokens: { type: 'integer', minimum: 0 },
        reworkTurns: { type: 'integer', minimum: 0 },
        target: { type: 'string', description: '可选：目标项目目录' },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'steward_eval',
    description: '调用 Context Steward G1–G5 状态机（eval/status/phase/premise/action/emit）。',
    inputSchema: {
      type: 'object',
      properties: {
        subcommand: {
          type: 'string',
          enum: ['eval', 'status', 'phase', 'premise', 'action', 'emit', 'hook'],
          description: 'steward.mjs 子命令（默认 eval）',
        },
        event: {
          oneOf: [{ type: 'object' }, { type: 'string' }],
          description: 'CoachEvent 对象或事件类型字符串',
        },
        eventJson: { type: 'string', description: '可选：原始事件 JSON 字符串' },
        agent: { type: 'string', description: '可选：宿主标识' },
        enter: {
          type: 'string',
          enum: ['idle', 'grill', 'apply', 's-lane', 's_lane', 'bugfix', 'qa', 'IDLE_UNBOUND', 'GRILL_SPEC_LOCKED', 'APPLY_UNLOCKED', 'S_LANE_OR_BUGFIX_UNLOCKED', 'QA_READONLY_LOCKED'],
          description: 'phase 子命令目标阶段',
        },
        reason: { type: 'string', description: 'phase 切换说明' },
        note: { type: 'string', description: 'premise 证伪前提说明' },
        guidanceId: { type: 'string', description: 'action 目标指导卡 ID' },
        choice: {
          type: 'string',
          enum: ['A', 'B', 'C', 'OVERRIDE', 'DISMISS'],
          description: 'action 用户选择',
        },
        guard: { type: 'string', description: '可选：关联守卫 ID' },
        actionId: { type: 'string', description: '可选：动作 ID' },
        params: { oneOf: [{ type: 'object' }, { type: 'string' }] },
        slug: { type: 'string' },
        preTool: { type: 'boolean', description: '是否启用 pre-tool 拦截通道' },
        target: { type: 'string', description: '可选：目标项目目录' },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'doc_sync',
    description: '执行文档与代码同步体检、存量文档盘点或热点深模块巡检（doc-sync.mjs）。',
    inputSchema: {
      type: 'object',
      properties: {
        subcommand: {
          type: 'string',
          enum: ['check', 'scan-legacy', 'hotspots'],
          description: '子命令（默认 check）',
        },
        strict: { type: 'boolean', description: '发现硬漂移时返回非零状态（check）' },
        commits: { type: 'integer', minimum: 1, description: '采样 Git 提交数（hotspots）' },
        limit: { type: 'integer', minimum: 1, description: '返回热点数量上限（hotspots）' },
        target: { type: 'string', description: '可选：目标项目目录' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'qa_check',
    description: '校验 qa/reports/ 交付测试报告完整性、P0/P1 阻断门禁及可选安全/部署审计。',
    inputSchema: {
      type: 'object',
      properties: {
        reportPath: { type: 'string', description: '可选：指定报告路径' },
        requirePass: { type: 'boolean', description: '是否要求结论为“建议交付”且无未关闭 P0/P1' },
        security: { type: 'boolean', description: '是否附带执行应用安全扫描' },
        deployAudit: { type: 'boolean', description: '是否附带执行部署红线门禁' },
        target: { type: 'string', description: '可选：目标项目目录' },
      },
      additionalProperties: false,
    },
  },
]);

const TOOL_MAP = new Map(TOOL_DEFINITIONS.map((t) => [t.name, t]));

export const RESOURCE_DEFINITIONS = Object.freeze([
  {
    uri: 'devcoach://specs/project.md',
    name: 'Project Spec',
    description: '当前项目总体规格与范围说明 (specs/project.md)',
    mimeType: 'text/markdown',
  },
  {
    uri: 'devcoach://milestone/status',
    name: 'Current Milestone Status',
    description: '当前里程碑实时进度与多里程碑状态摘要 (.dev-coach/milestone-progress.json)',
    mimeType: 'application/json',
  },
  {
    uri: 'devcoach://steward-inbox',
    name: 'Context Steward Inbox',
    description: '上下文管家待处理指导卡与门禁摘要 (.dev-coach/steward-inbox.json)',
    mimeType: 'application/json',
  },
]);

const PROMPT_SPECS = Object.freeze([
  {
    name: UNIFIED_INIT_COMMAND,
    description: '新手统一入口：自动盘点/初始化项目并同步配置与多端宿主规则',
    relSkillPath: 'kit/skills/dc-init/SKILL.md',
    pairId: null,
    defaultVariant: null,
  },
  {
    name: 'dc-analyze',
    description: '只读分析项目现状、存量文档、核心链路与技术债（不改代码）',
    relSkillPath: 'kit/skills/dc-jiexufenxi/SKILL.md',
    pairId: 'analyze',
    defaultVariant: 'en',
  },
  {
    name: 'dc-takeover',
    description: '接续已有项目的规格沉淀、门禁对齐与波次开发',
    relSkillPath: 'kit/skills/dc-jiexukaifa/SKILL.md',
    pairId: 'takeover',
    defaultVariant: 'en',
  },
  {
    name: 'dc-sync',
    description: '双向核对并同步代码变更与 specs/ 规格文档',
    relSkillPath: 'kit/skills/dc-tongbu/SKILL.md',
    pairId: 'sync',
    defaultVariant: 'en',
  },
  {
    name: 'dc-qa',
    description: '独立只读 QA 裁判视角交付测试与缺陷单沉淀',
    relSkillPath: 'qa-kit/skills/dc-ceshijiaofu/SKILL.md',
    pairId: 'qa',
    defaultVariant: 'en',
  },
  {
    name: 'dc-update',
    description: '安全升级项目内的 Dev Coach / QA Coach 套件文件',
    relSkillPath: 'kit/skills/dc-gengxin/SKILL.md',
    pairId: 'update',
    defaultVariant: 'en',
  },
  {
    name: '00-auto-router',
    description: '自动路由：按 S/M/L 风险分级车道分发需求、修 Bug 或交付测试',
    relSkillPath: 'kit/skills/00-auto-router/SKILL.md',
    pairId: null,
    defaultVariant: null,
  },
  {
    name: '02-spec-propose',
    description: 'L/M 级提案规格对齐：brief、prototype、architecture 与 milestone/plan',
    relSkillPath: 'kit/skills/02-spec-propose/SKILL.md',
    pairId: null,
    defaultVariant: null,
  },
  {
    name: '03-spec-apply',
    description: '波次受控开发执行：严格按 plan.md 白名单切片推进并留存检查点',
    relSkillPath: 'kit/skills/03-spec-apply/SKILL.md',
    pairId: null,
    defaultVariant: null,
  },
  {
    name: '04-spec-archive',
    description: '功能验收完成后的 specs/current 同步与归档收口',
    relSkillPath: 'kit/skills/04-spec-archive/SKILL.md',
    pairId: null,
    defaultVariant: null,
  },
  {
    name: '06-bug-fix',
    description: '定位并修复缺陷（含根因核查、回归测试与最小爆炸半径修复）',
    relSkillPath: 'kit/skills/06-bug-fix/SKILL.md',
    pairId: null,
    defaultVariant: null,
  },
]);

const PROMPT_MAP = new Map(PROMPT_SPECS.map((p) => [p.name, p]));
const PROMPT_ALIASES = new Map([
  ['dc-jiexufenxi', { ...PROMPT_MAP.get('dc-analyze'), name: 'dc-jiexufenxi', defaultVariant: 'pinyin' }],
  ['dc-jiexukaifa', { ...PROMPT_MAP.get('dc-takeover'), name: 'dc-jiexukaifa', defaultVariant: 'pinyin' }],
  ['dc-tongbu', { ...PROMPT_MAP.get('dc-sync'), name: 'dc-tongbu', defaultVariant: 'pinyin' }],
  ['dc-ceshijiaofu', { ...PROMPT_MAP.get('dc-qa'), name: 'dc-ceshijiaofu', defaultVariant: 'pinyin' }],
  ['dc-gengxin', { ...PROMPT_MAP.get('dc-update'), name: 'dc-gengxin', defaultVariant: 'pinyin' }],
]);

export const PROMPT_DEFINITIONS = Object.freeze(
  PROMPT_SPECS.map((p) => ({
    name: p.name,
    description: p.description,
    arguments: [
      { name: 'host', description: '目标宿主标识（如 cursor, codex, antigravity, workbuddy, deepseekharness, hermes, agents）', required: false },
      { name: 'commandStyle', description: '指令命名风格（pinyin | en | both）', required: false },
    ],
  }))
);

function readPackageVersion(engineRoot) {
  for (const candidateRoot of [engineRoot, REPO_ROOT]) {
    if (!candidateRoot) continue;
    const pkg = readJsonSafe(path.join(candidateRoot, 'package.json'));
    if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  }
  return '2.2.0';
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

function runScopeCheckJson(specCheckPath, projectRoot, slug) {
  if (!specCheckPath || !fs.existsSync(specCheckPath)) return null;
  const cliArgs = [specCheckPath, slug, '--check-scope', '--target', projectRoot, '--json'];
  try {
    const out = execFileSync(process.execPath, cliArgs, {
      cwd: projectRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    });
    return JSON.parse(out);
  } catch (err) {
    const stdout = err && err.stdout ? String(err.stdout).trim() : '';
    if (stdout) {
      try {
        return JSON.parse(stdout);
      } catch {
        return null;
      }
    }
    return null;
  }
}

function makePolicyBlock(guardId, reason, remediation) {
  return {
    allowed: false,
    gateError: scrubObject({
      ok: false,
      blocked: true,
      code: 'POLICY_GATE_BLOCKED',
      guardId,
      reason,
      remediation,
    }),
  };
}

function collectCommandCandidates(args) {
  const out = [];
  if (!args || typeof args !== 'object') return out;
  if (typeof args.command === 'string' && args.command.trim()) {
    out.push(args.command);
  }
  if (args.event && typeof args.event === 'object') {
    if (typeof args.event.command === 'string' && args.event.command.trim()) {
      out.push(args.event.command);
    }
    if (args.event.payload && typeof args.event.payload.command === 'string' && args.event.payload.command.trim()) {
      out.push(args.event.payload.command);
    }
  }
  for (const rawJson of [args.eventJson, typeof args.event === 'string' ? args.event : null]) {
    if (typeof rawJson === 'string' && rawJson.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(rawJson);
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.command === 'string' && parsed.command.trim()) {
            out.push(parsed.command);
          }
          if (parsed.payload && typeof parsed.payload.command === 'string' && parsed.payload.command.trim()) {
            out.push(parsed.payload.command);
          }
        }
      } catch {
        // ignore non-JSON strings
      }
    }
  }
  return out;
}

function findNearestExistingDir(targetPath) {
  let cur = path.resolve(targetPath);
  while (cur) {
    try {
      if (fs.existsSync(cur) && fs.statSync(cur).isDirectory()) {
        return cur;
      }
    } catch {
      // keep walking up
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function resolveGitTopLevel(dirPath) {
  const existing = findNearestExistingDir(dirPath);
  if (!existing) return null;
  const res = tryGit(existing, ['rev-parse', '--show-toplevel']);
  if (!res.ok || !res.out.trim()) return null;
  return path.resolve(res.out.trim());
}

function resolveCandidatePolicyRoots(baseRoot, effectiveTarget) {
  const targetGitTopLevel = resolveGitTopLevel(effectiveTarget);
  const baseGitTopLevel = isSameDir(baseRoot, effectiveTarget)
    ? targetGitTopLevel
    : resolveGitTopLevel(baseRoot);
  const isInsideOrSameGit =
    isSameDir(effectiveTarget, baseRoot) ||
    isSubDir(effectiveTarget, baseRoot) ||
    Boolean(targetGitTopLevel && baseGitTopLevel && isSameDir(targetGitTopLevel, baseGitTopLevel));

  const rawCandidates = [
    effectiveTarget,
    ...(isInsideOrSameGit ? [baseRoot] : []),
    ...(targetGitTopLevel ? [targetGitTopLevel] : []),
  ];

  const unique = [];
  for (const candidate of rawCandidates) {
    if (!candidate) continue;
    const resolved = path.resolve(candidate);
    if (!unique.some((existing) => isSameDir(existing, resolved))) {
      unique.push(resolved);
    }
  }
  return unique;
}

export function evaluateMcpPolicyGate({ toolName, args = {}, projectRoot, engineRoot = null } = {}) {
  const safeArgs = args && typeof args === 'object' ? args : {};
  const baseRoot = path.resolve(
    typeof projectRoot === 'string' && projectRoot.trim() ? projectRoot.trim() : process.cwd()
  );
  const effectiveTarget =
    typeof safeArgs.target === 'string' && safeArgs.target.trim()
      ? path.resolve(baseRoot, safeArgs.target.trim())
      : baseRoot;
  const resolvedEngineRoot = resolveEngineRoot(effectiveTarget, engineRoot);
  const candidateRoots = resolveCandidatePolicyRoots(baseRoot, effectiveTarget);

  // 1. Secret-leak pre-check on all string arguments
  if (containsSecret(safeArgs)) {
    return makePolicyBlock(
      'SECRET_LEAK_GUARD',
      '检测到工具调用参数包含疑似明文密钥或高危凭据，已阻止执行。',
      '请移除参数中的明文凭据（改用环境变量引用或 <REDACTED> 脱敏占位符）后重试。'
    );
  }

  // 2. Destructive command pre-check
  for (const cmdText of collectCommandCandidates(safeArgs)) {
    const destructive = detectDestructiveCommand(cmdText);
    if (destructive.blocked) {
      const labels = destructive.matches.map((m) => m.label).join('、');
      return makePolicyBlock(
        'G5_LOOP_SCOPE_BREAKER',
        `拦截到高危破坏性命令（${labels}），未做快照与确认前禁止放行。`,
        '请先执行 checkpoint_save 或 db-guard snapshot 做好保护，再确认安全的替代命令。'
      );
    }
  }

  // 3. Pre-commit guard before checkpoint_save across all candidate roots
  if (toolName === 'checkpoint_save') {
    for (const root of candidateRoots) {
      if (!fs.existsSync(root)) continue;
      const preCommitReport = inspectPreCommitGuard(root);
      if (!preCommitReport.ok) {
        return makePolicyBlock(
          'SECRET_LEAK_GUARD',
          `提交前安全检查拦截：发现 ${preCommitReport.blocked.length} 项高风险文件或敏感凭据（${preCommitReport.issues.join('；')}）`,
          preCommitReport.guidance.join('；') || '请清理敏感 .env* 文件、超限大文件或硬编码密钥后再保存检查点。'
        );
      }
    }
  }

  // 4. Read steward-state.json across all candidate roots for G3 and G5 gates
  const rootStates = [];
  for (const root of candidateRoots) {
    const statePath = path.join(root, '.dev-coach', 'steward-state.json');
    const rawState = readJsonSafe(statePath, { rejectSymlink: true });
    if (rawState) {
      rootStates.push({ root, state: normalizeStewardState(rawState) });
    }
  }
  const progressAction = typeof safeArgs.action === 'string' ? safeArgs.action.trim() : '';
  const taskStatus = typeof safeArgs.status === 'string' ? safeArgs.status.trim() : '';

  // G3 Phase Purity Gate (NEVER allow args.lane === 's' override to bypass a locked phase)
  const lockedG3Entry = rootStates.find(
    ({ state }) => state.purityState === 'GRILL_SPEC_LOCKED' || state.purityState === 'QA_READONLY_LOCKED'
  );
  if (lockedG3Entry) {
    const lockedPurity = lockedG3Entry.state.purityState;
    const isG3MutatingCall =
      toolName === 'checkpoint_save' ||
      (toolName === 'progress_update' &&
        (progressAction === 'update-task' || progressAction === 'init-milestone'));
    if (isG3MutatingCall) {
      return makePolicyBlock(
        'G3_PHASE_PURITY',
        `阶段纯度门禁已锁定 (${lockedPurity})，禁止执行 ${toolName}${progressAction ? ` (${progressAction})` : ''}（不允许通过调用参数 lane=s 绕过）。`,
        lockedPurity === 'QA_READONLY_LOCKED'
          ? '当前处于 QA 只读裁判阶段，禁止推进开发或存档检查点；如需返修请先通过 steward_eval (subcommand: phase) 显式解锁。'
          : '当前处于需求/规格对齐锁定阶段，请先完成 specs/ 确认并运行 spec_check，再通过 steward_eval (subcommand: phase) 解锁。'
      );
    }
  }

  // G5 Breaker / Premise Gate
  const g5BlockedEntry = rootStates.find(
    ({ state }) => state.breakerOpen === true || state.premiseCheckPending === true
  );
  if (g5BlockedEntry) {
    const stewardState = g5BlockedEntry.state;
    const isG5BlockedCall =
      toolName === 'checkpoint_save' ||
      (toolName === 'progress_update' && progressAction === 'update-task' && taskStatus === 'done');
    if (isG5BlockedCall) {
      const reasons = [];
      if (stewardState.breakerOpen) {
        reasons.push(`breakerOpen=${stewardState.breakerReason || 'true'}`);
      }
      if (stewardState.premiseCheckPending) {
        reasons.push('premiseCheckPending=true');
      }
      return makePolicyBlock(
        'G5_LOOP_SCOPE_BREAKER',
        `G5 熔断/前提证伪门禁未解除（${reasons.join(', ')}），已阻止 ${toolName}${progressAction ? ` (${progressAction})` : ''}。`,
        '请先通过 steward_eval (subcommand: premise 提交 --note 证伪说明，或 subcommand: action 解除熔断) 后再继续。'
      );
    }
  }

  // 5. Blast-Radius Scope Gate before checkpoint_save across candidate roots
  const isSLaneUnlocked =
    rootStates.length > 0 &&
    rootStates.every(({ state }) => state.purityState === 'S_LANE_OR_BUGFIX_UNLOCKED');
  if (toolName === 'checkpoint_save' && !isSLaneUnlocked) {
    const explicitSlug = typeof safeArgs.slug === 'string' && safeArgs.slug.trim() ? safeArgs.slug.trim() : '';

    for (const scopeRoot of candidateRoots) {
      if (!fs.existsSync(scopeRoot)) continue;
      const activePlanSlugs = discoverActivePlanSlugs(scopeRoot);
      if (activePlanSlugs.length === 0) continue;

      const scopeEngineRoot = resolveEngineRoot(scopeRoot, engineRoot || resolvedEngineRoot);
      const specCheckPath = resolveToolPath(scopeRoot, 'spec-check.mjs', scopeEngineRoot);
      let targetSlugs = [];
      if (explicitSlug) {
        if (!activePlanSlugs.includes(explicitSlug)) {
          return makePolicyBlock(
            'G2_SPEC_DRIFT',
            `指定的提案标识 [${explicitSlug}] 未在活跃 specs/active/<slug>/plan.md 中找到（当前活跃提案: ${activePlanSlugs.join(', ')}），已阻止 checkpoint_save。`,
            `请使用有效的活跃提案 slug（${activePlanSlugs.join(', ')}），或先为 ${explicitSlug} 建立并确认 plan.md。`
          );
        }
        targetSlugs = [explicitSlug];
      } else {
        const mp = readJsonSafe(path.join(scopeRoot, '.dev-coach', 'milestone-progress.json'));
        const mpSlug = mp && typeof mp.slug === 'string' ? mp.slug.trim() : '';
        if (mpSlug && activePlanSlugs.includes(mpSlug)) {
          targetSlugs = [mpSlug];
        } else if (activePlanSlugs.length === 1) {
          targetSlugs = [activePlanSlugs[0]];
        } else {
          targetSlugs = activePlanSlugs;
        }
      }

      if (targetSlugs.length === 1) {
        const res = runScopeCheckJson(specCheckPath, scopeRoot, targetSlugs[0]);
        const sc = res && res.scopeCheck ? res.scopeCheck : null;
        if (sc) {
          const outOfScope = Array.isArray(sc.outOfScopeFiles) ? sc.outOfScopeFiles : [];
          const forbidden = Array.isArray(sc.forbiddenViolations) ? sc.forbiddenViolations : [];
          if (outOfScope.length > 0 || forbidden.length > 0) {
            const parts = [];
            if (forbidden.length > 0) {
              parts.push(`触碰禁止清单: ${forbidden.map((v) => v.file || String(v)).join(', ')}`);
            }
            if (outOfScope.length > 0) {
              parts.push(`超出白名单范围: ${outOfScope.join(', ')}`);
            }
            return makePolicyBlock(
              forbidden.length > 0 ? 'G5_LOOP_SCOPE_BREAKER' : 'G2_SPEC_DRIFT',
              `[${targetSlugs[0]}] 爆炸半径范围门禁拦截：${parts.join('；')}`,
              `请回退越界修改，或更新 specs/active/${targetSlugs[0]}/plan.md 白名单并重过门禁后再保存检查点。`
            );
          }
        }
      } else if (targetSlugs.length > 1) {
        const reports = targetSlugs
          .map((s) => ({ slug: s, res: runScopeCheckJson(specCheckPath, scopeRoot, s) }))
          .filter((r) => r.res && r.res.scopeCheck);
        if (reports.length > 0) {
          const hasPassing = reports.some((r) => {
            const sc = r.res.scopeCheck;
            const scErrors = Array.isArray(sc.errors) ? sc.errors : [];
            return (r.res.ok || Boolean(sc.skipped)) && scErrors.length === 0;
          });
          if (!hasPassing) {
            const allForbidden = [];
            const allOutOfScope = [];
            const allErrors = [];
            for (const r of reports) {
              const sc = r.res.scopeCheck;
              if (Array.isArray(sc.forbiddenViolations)) {
                allForbidden.push(...sc.forbiddenViolations);
              }
              if (Array.isArray(sc.outOfScopeFiles)) {
                allOutOfScope.push(...sc.outOfScopeFiles);
              }
              if (Array.isArray(sc.errors)) {
                allErrors.push(...sc.errors);
              }
            }
            if (allOutOfScope.length > 0 || allForbidden.length > 0) {
              return makePolicyBlock(
                allForbidden.length > 0 ? 'G5_LOOP_SCOPE_BREAKER' : 'G2_SPEC_DRIFT',
                `多提案爆炸半径范围门禁拦截（${targetSlugs.join(', ')}）：存在超出白名单或触碰禁止清单的文件`,
                '请显式指定 --slug 或清理越界改动后再保存检查点。'
              );
            }
            if (allErrors.length > 0) {
              return makePolicyBlock(
                'G2_SPEC_DRIFT',
                `多提案 plan.md 范围配置校验未通过（${targetSlugs.join(', ')}）：${allErrors[0]}`,
                '请补全或修正活跃提案的 plan.md 白名单后再保存检查点。'
              );
            }
          }
        }
      }
    }
  }

  return { allowed: true };
}

function assertPlainObject(val, errMsg) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw new JsonRpcError(-32602, errMsg);
  }
}

function buildToolInvocation(toolName, args, effectiveTarget, serverEngineRoot) {
  const safeArgs = args && typeof args === 'object' ? args : {};

  if (toolName === 'spec_check') {
    const cliArgs = [];
    if (safeArgs.slug !== undefined) {
      if (typeof safeArgs.slug !== 'string' || !safeArgs.slug.trim() || !isValidSlug(safeArgs.slug.trim())) {
        throw new JsonRpcError(-32602, 'Invalid params: slug must be a valid slug');
      }
      cliArgs.push(safeArgs.slug.trim());
    }
    if (safeArgs.stage !== undefined) {
      cliArgs.push('--stage', String(safeArgs.stage));
    }
    if (safeArgs.lane !== undefined) {
      cliArgs.push('--lane', String(safeArgs.lane));
    }
    if (safeArgs.requireApproved) cliArgs.push('--require-approved');
    if (safeArgs.checkScope) cliArgs.push('--check-scope');
    if (safeArgs.checkFocus) cliArgs.push('--check-focus');
    if (safeArgs.strictFocus) cliArgs.push('--strict-focus');
    if (safeArgs.staged) cliArgs.push('--staged');
    if (safeArgs.base !== undefined && String(safeArgs.base).trim()) {
      cliArgs.push('--base', String(safeArgs.base).trim());
    }
    if (safeArgs.uiLint) cliArgs.push('--ui-lint');
    if (safeArgs.deployCheck) cliArgs.push('--deploy-check');
    if (safeArgs.dbCheck) cliArgs.push('--db-check');
    cliArgs.push('--target', effectiveTarget, '--json');
    return {
      toolPath: resolveToolPath(effectiveTarget, 'spec-check.mjs', serverEngineRoot),
      cliArgs,
    };
  }

  if (toolName === 'checkpoint_save') {
    const label = typeof safeArgs.label === 'string' && safeArgs.label.trim()
      ? safeArgs.label.trim()
      : 'MCP 检查点';
    const cliArgs = ['save', '--target', effectiveTarget, '--json'];
    if (safeArgs.fallbackBackup) cliArgs.push('--fallback-backup');
    if (typeof safeArgs.slug === 'string' && safeArgs.slug.trim()) {
      cliArgs.push('--slug', safeArgs.slug.trim());
    }
    cliArgs.push('--', label);
    return {
      toolPath: resolveToolPath(effectiveTarget, 'checkpoint.mjs', serverEngineRoot),
      cliArgs,
    };
  }

  if (toolName === 'checkpoint_restore') {
    if (typeof safeArgs.id !== 'string' || !safeArgs.id.trim()) {
      throw new JsonRpcError(-32602, 'Invalid params: id is required for checkpoint_restore');
    }
    return {
      toolPath: resolveToolPath(effectiveTarget, 'checkpoint.mjs', serverEngineRoot),
      cliArgs: ['restore', safeArgs.id.trim(), '--target', effectiveTarget, '--json'],
    };
  }

  if (toolName === 'progress_update') {
    const allowedActions = new Set([
      'status',
      'init-config',
      'get-config',
      'init-milestone',
      'update-task',
      'subagent',
      'checkpoint',
      'alert',
      'record-cost',
      'list-milestones',
      'switch-milestone',
      'resume-milestone',
    ]);
    if (typeof safeArgs.action !== 'string' || !allowedActions.has(safeArgs.action.trim())) {
      throw new JsonRpcError(-32602, 'Invalid params: valid action is required for progress_update');
    }
    const action = safeArgs.action.trim();
    const cliArgs = [action, '--target', effectiveTarget, '--json'];

    if (action === 'init-config') {
      if (safeArgs.mode !== undefined) cliArgs.push('--mode', String(safeArgs.mode));
      if (safeArgs.category !== undefined) cliArgs.push('--category', String(safeArgs.category));
      if (safeArgs.scopeProfile !== undefined) cliArgs.push('--scope-profile', String(safeArgs.scopeProfile));
      if (safeArgs.layoutStyle !== undefined) cliArgs.push('--layout-style', String(safeArgs.layoutStyle));
      if (safeArgs.commandStyle !== undefined) cliArgs.push('--command-style', String(safeArgs.commandStyle));
      if (safeArgs.agents !== undefined) {
        const val = Array.isArray(safeArgs.agents) ? safeArgs.agents.join(',') : String(safeArgs.agents);
        cliArgs.push('--agents', val);
      }
      if (safeArgs.manager !== undefined) cliArgs.push('--manager', String(safeArgs.manager));
      if (safeArgs.sync !== undefined) cliArgs.push('--sync', String(safeArgs.sync));
      if (safeArgs.projectName !== undefined) cliArgs.push('--project-name', String(safeArgs.projectName));
      if (safeArgs.projectType !== undefined) cliArgs.push('--project-type', String(safeArgs.projectType));
      if (safeArgs.pollMs !== undefined) cliArgs.push('--poll-ms', String(safeArgs.pollMs));
    } else if (action === 'init-milestone') {
      if (safeArgs.slug !== undefined) cliArgs.push('--slug', String(safeArgs.slug));
      if (safeArgs.id !== undefined) cliArgs.push('--id', String(safeArgs.id));
      if (safeArgs.title !== undefined) cliArgs.push('--title', String(safeArgs.title));
      if (safeArgs.mode !== undefined) cliArgs.push('--mode', String(safeArgs.mode));
      if (safeArgs.fallbackReason !== undefined) cliArgs.push('--fallback-reason', String(safeArgs.fallbackReason));
      if (safeArgs.waves !== undefined) cliArgs.push('--waves', String(safeArgs.waves));
      if (safeArgs.tier !== undefined) cliArgs.push('--tier', String(safeArgs.tier));
      const tasksPayload = safeArgs.tasksJson !== undefined ? safeArgs.tasksJson : safeArgs.tasks;
      if (tasksPayload !== undefined) {
        cliArgs.push(
          '--tasks-json',
          typeof tasksPayload === 'string' ? tasksPayload : JSON.stringify(tasksPayload)
        );
      }
    } else if (action === 'update-task') {
      if (safeArgs.id !== undefined) cliArgs.push('--id', String(safeArgs.id));
      if (safeArgs.status !== undefined) cliArgs.push('--status', String(safeArgs.status));
      if (safeArgs.slug !== undefined) cliArgs.push('--slug', String(safeArgs.slug));
      if (safeArgs.owner !== undefined) cliArgs.push('--owner', String(safeArgs.owner));
      if (safeArgs.files !== undefined) {
        cliArgs.push(
          '--files',
          Array.isArray(safeArgs.files) ? JSON.stringify(safeArgs.files) : String(safeArgs.files)
        );
      }
      if (safeArgs.notes !== undefined) cliArgs.push('--notes', String(safeArgs.notes));
      if (safeArgs.wave !== undefined) cliArgs.push('--wave', String(safeArgs.wave));
    } else if (action === 'subagent') {
      if (safeArgs.id !== undefined) cliArgs.push('--id', String(safeArgs.id));
      if (safeArgs.role !== undefined) cliArgs.push('--role', String(safeArgs.role));
      if (safeArgs.status !== undefined) cliArgs.push('--status', String(safeArgs.status));
      if (safeArgs.taskId !== undefined) cliArgs.push('--task-id', String(safeArgs.taskId));
      if (safeArgs.slug !== undefined) cliArgs.push('--slug', String(safeArgs.slug));
    } else if (action === 'checkpoint') {
      if (safeArgs.label !== undefined) cliArgs.push('--label', String(safeArgs.label));
      if (safeArgs.taskId !== undefined) cliArgs.push('--task-id', String(safeArgs.taskId));
      if (safeArgs.slug !== undefined) cliArgs.push('--slug', String(safeArgs.slug));
    } else if (action === 'alert') {
      if (safeArgs.level !== undefined) cliArgs.push('--level', String(safeArgs.level));
      if (safeArgs.message !== undefined) cliArgs.push('--message', String(safeArgs.message));
      if (safeArgs.slug !== undefined) cliArgs.push('--slug', String(safeArgs.slug));
    } else if (action === 'record-cost') {
      if (safeArgs.slug !== undefined) cliArgs.push('--slug', String(safeArgs.slug));
      if (safeArgs.tier !== undefined) cliArgs.push('--tier', String(safeArgs.tier));
      if (safeArgs.meteredTokens !== undefined) cliArgs.push('--metered-tokens', String(safeArgs.meteredTokens));
      if (safeArgs.estimatedTurns !== undefined) cliArgs.push('--estimated-turns', String(safeArgs.estimatedTurns));
      if (safeArgs.reworkCount !== undefined) cliArgs.push('--rework-count', String(safeArgs.reworkCount));
      if (safeArgs.reworkTokens !== undefined) cliArgs.push('--rework-tokens', String(safeArgs.reworkTokens));
      if (safeArgs.reworkTurns !== undefined) cliArgs.push('--rework-turns', String(safeArgs.reworkTurns));
      if (safeArgs.mode !== undefined) cliArgs.push('--mode', String(safeArgs.mode));
    } else if (action === 'switch-milestone' || action === 'resume-milestone' || action === 'status') {
      if (safeArgs.slug !== undefined) cliArgs.push('--slug', String(safeArgs.slug));
    }

    return {
      toolPath: resolveToolPath(effectiveTarget, 'progress.mjs', serverEngineRoot),
      cliArgs,
    };
  }

  if (toolName === 'steward_eval') {
    const allowedSubs = new Set(['eval', 'status', 'phase', 'premise', 'action', 'emit', 'hook']);
    const subcommand = typeof safeArgs.subcommand === 'string' && safeArgs.subcommand.trim()
      ? safeArgs.subcommand.trim()
      : 'eval';
    if (!allowedSubs.has(subcommand)) {
      throw new JsonRpcError(-32602, `Invalid params: unsupported steward subcommand ${subcommand}`);
    }
    const cliArgs = [subcommand, '--target', effectiveTarget, '--json'];
    if (safeArgs.agent !== undefined) cliArgs.push('--agent', String(safeArgs.agent));
    if (safeArgs.enter !== undefined) cliArgs.push('--enter', String(safeArgs.enter));
    if (safeArgs.reason !== undefined) cliArgs.push('--reason', String(safeArgs.reason));
    if (safeArgs.note !== undefined) cliArgs.push('--note', String(safeArgs.note));
    if (safeArgs.guidanceId !== undefined) cliArgs.push('--guidance-id', String(safeArgs.guidanceId));
    if (safeArgs.choice !== undefined) cliArgs.push('--choice', String(safeArgs.choice));
    if (safeArgs.guard !== undefined) cliArgs.push('--guard', String(safeArgs.guard));
    if (safeArgs.actionId !== undefined) cliArgs.push('--action-id', String(safeArgs.actionId));
    if (safeArgs.slug !== undefined) cliArgs.push('--slug', String(safeArgs.slug));
    if (safeArgs.preTool) cliArgs.push('--pre-tool');
    if (safeArgs.params !== undefined) {
      cliArgs.push(
        '--params',
        typeof safeArgs.params === 'string' ? safeArgs.params : JSON.stringify(safeArgs.params)
      );
    }
    if (safeArgs.eventJson !== undefined) {
      cliArgs.push('--event-json', String(safeArgs.eventJson));
    } else if (safeArgs.event !== undefined) {
      if (typeof safeArgs.event === 'string') {
        const trimmed = safeArgs.event.trim();
        if (trimmed.startsWith('{')) {
          cliArgs.push('--event-json', trimmed);
        } else {
          cliArgs.push('--event', trimmed);
        }
      } else if (safeArgs.event && typeof safeArgs.event === 'object') {
        cliArgs.push('--event-json', JSON.stringify(safeArgs.event));
      }
    }
    return {
      toolPath: resolveToolPath(effectiveTarget, 'steward.mjs', serverEngineRoot),
      cliArgs,
    };
  }

  if (toolName === 'doc_sync') {
    const allowedSubs = new Set(['check', 'scan-legacy', 'hotspots']);
    const subcommand = typeof safeArgs.subcommand === 'string' && safeArgs.subcommand.trim()
      ? safeArgs.subcommand.trim()
      : 'check';
    if (!allowedSubs.has(subcommand)) {
      throw new JsonRpcError(-32602, `Invalid params: unsupported doc_sync subcommand ${subcommand}`);
    }
    const cliArgs = [subcommand, '--target', effectiveTarget, '--json'];
    if (safeArgs.strict && subcommand === 'check') cliArgs.push('--strict');
    if (safeArgs.commits !== undefined && subcommand === 'hotspots') {
      cliArgs.push('--commits', String(safeArgs.commits));
    }
    if (safeArgs.limit !== undefined && subcommand === 'hotspots') {
      cliArgs.push('--limit', String(safeArgs.limit));
    }
    return {
      toolPath: resolveToolPath(effectiveTarget, 'doc-sync.mjs', serverEngineRoot),
      cliArgs,
    };
  }

  if (toolName === 'qa_check') {
    const cliArgs = [];
    if (typeof safeArgs.reportPath === 'string' && safeArgs.reportPath.trim()) {
      cliArgs.push(safeArgs.reportPath.trim());
    }
    if (safeArgs.requirePass) cliArgs.push('--require-pass');
    if (safeArgs.security) cliArgs.push('--security');
    if (safeArgs.deployAudit) cliArgs.push('--deploy-audit');
    cliArgs.push('--target', effectiveTarget, '--json');
    return {
      toolPath: resolveToolPath(effectiveTarget, 'qa-check.mjs', serverEngineRoot),
      cliArgs,
    };
  }

  throw new JsonRpcError(-32601, `Unknown tool: ${toolName}`);
}

function invokeDelegatedCli(toolName, toolPath, cliArgs, effectiveTarget) {
  try {
    const stdout = execFileSync(process.execPath, [toolPath, ...cliArgs], {
      cwd: effectiveTarget,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60000,
    });
    let parsed = null;
    try {
      parsed = JSON.parse(stdout || '{}');
    } catch {
      parsed = { ok: true, output: stdout.trim() };
    }
    const scrubbed = scrubObject(parsed);
    const isErr = Boolean(scrubbed && typeof scrubbed === 'object' && scrubbed.ok === false);
    return {
      content: [{ type: 'text', text: JSON.stringify(scrubbed, null, 2) }],
      isError: isErr,
    };
  } catch (err) {
    const exitCode = Number.isInteger(err && err.status) ? err.status : 1;
    const stdout = err && err.stdout ? String(err.stdout).trim() : '';
    const stderr = err && err.stderr ? String(err.stderr).trim() : '';
    let parsed = null;
    if (stdout) {
      try {
        parsed = JSON.parse(stdout);
      } catch {
        parsed = null;
      }
    }

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      let normalized = parsed;
      if (toolName === 'steward_eval' && (exitCode === 2 || parsed.decision === 'block')) {
        normalized = {
          ok: false,
          blocked: true,
          exitCode,
          ...parsed,
        };
      } else if (normalized.ok === undefined) {
        normalized = {
          ok: false,
          exitCode,
          ...parsed,
        };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(scrubObject(normalized), null, 2) }],
        isError: true,
      };
    }

    const fallbackPayload = scrubObject({
      ok: false,
      blocked: toolName === 'steward_eval' && exitCode === 2,
      exitCode,
      error: stderr || (err && err.message) || `${path.basename(toolPath)} 执行失败`,
      ...(stdout ? { output: stdout } : {}),
    });
    return {
      content: [{ type: 'text', text: JSON.stringify(fallbackPayload, null, 2) }],
      isError: true,
    };
  }
}

function readMilestoneResource(projectRoot) {
  const devCoachDir = path.join(projectRoot, '.dev-coach');
  const primaryPath = path.join(devCoachDir, 'milestone-progress.json');
  const milestonesDir = path.join(devCoachDir, 'milestones');
  const primary = readJsonSafe(primaryPath, { rejectSymlink: true });

  const milestones = [];
  if (fs.existsSync(milestonesDir)) {
    try {
      for (const entry of fs.readdirSync(milestonesDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const parsed = readJsonSafe(path.join(milestonesDir, entry.name));
        if (parsed && parsed.slug) {
          milestones.push({
            slug: parsed.slug,
            milestoneId: parsed.milestoneId || '',
            milestoneTitle: parsed.milestoneTitle || '',
            status: parsed.status || 'planned',
            completionPercent: Number.isFinite(parsed.completionPercent) ? parsed.completionPercent : 0,
            currentWave: parsed.currentWave || 1,
            totalWaves: parsed.totalWaves || 1,
            isCurrent: Boolean(primary && primary.slug === parsed.slug),
            updatedAt: parsed.updatedAt || null,
          });
        }
      }
    } catch {
      // ignore unreadable milestones dir
    }
  }
  milestones.sort((a, b) => String(a.slug).localeCompare(String(b.slug)));

  if (!primary && milestones.length === 0) {
    return {
      initialized: false,
      slug: null,
      status: 'uninitialized',
      completionPercent: 0,
      currentWave: 1,
      totalWaves: 1,
      tasks: [],
      milestones: [],
    };
  }

  return scrubObject({
    initialized: true,
    ...(primary || {}),
    milestones,
  });
}

function readStewardInboxResource(projectRoot) {
  const devCoachDir = path.join(projectRoot, '.dev-coach');
  const inboxPath = path.join(devCoachDir, 'steward-inbox.json');
  const statePath = path.join(devCoachDir, 'steward-state.json');
  const inbox = readJsonSafe(inboxPath, { rejectSymlink: true });
  const state = readJsonSafe(statePath, { rejectSymlink: true });

  if (!inbox && !state) {
    return {
      initialized: false,
      schemaVersion: 2,
      purityState: 'IDLE_UNBOUND',
      breakerOpen: false,
      premiseCheckPending: false,
      pendingCount: 0,
      pending: [],
    };
  }

  const normState = state ? normalizeStewardState(state) : null;
  const pending = Array.isArray(inbox?.pending) ? inbox.pending : [];
  return scrubObject({
    initialized: true,
    schemaVersion: inbox?.schemaVersion || 2,
    projectId: inbox?.projectId || normState?.projectId || '',
    purityState: normState ? normState.purityState : 'IDLE_UNBOUND',
    breakerOpen: normState ? normState.breakerOpen : false,
    premiseCheckPending: normState ? normState.premiseCheckPending : false,
    pendingCount: pending.filter((c) => c && c.status !== 'resolved').length,
    pending,
  });
}

function loadSkillSource(engineRoot, relSkillPath) {
  for (const base of [engineRoot, REPO_ROOT]) {
    if (!base) continue;
    const candidate = path.join(base, ...relSkillPath.split('/'));
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf8');
    }
  }
  return null;
}

function extractFrontmatterDescription(rawMd, fallbackDesc) {
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(rawMd || ''));
  if (fmMatch) {
    const descMatch = /^description:\s*(.+)$/m.exec(fmMatch[1]);
    if (descMatch) {
      return descMatch[1].trim().replace(/^['"]|['"]$/g, '');
    }
  }
  return fallbackDesc;
}

export function createMcpRequestHandler(serverContext = {}) {
  const serverProjectRoot = path.resolve(serverContext.projectRoot || process.cwd());
  const serverEngineRoot = resolveEngineRoot(serverProjectRoot, serverContext.engineRoot || null);
  const version = serverContext.version || readPackageVersion(serverEngineRoot);

  function handleRequest(msg) {
    const method = msg.method;
    const params = msg.params || {};

    if (method === 'initialize') {
      return {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: {
          name: SERVER_NAME,
          version,
        },
      };
    }

    if (method === 'ping') {
      return {};
    }

    if (method === 'tools/list') {
      return { tools: TOOL_DEFINITIONS };
    }

    if (method === 'tools/call') {
      assertPlainObject(params, 'Invalid params: expected object for tools/call');
      if (typeof params.name !== 'string' || !params.name.trim()) {
        throw new JsonRpcError(-32602, 'Invalid params: tool name is required');
      }
      const toolName = params.name.trim();
      if (!TOOL_MAP.has(toolName)) {
        throw new JsonRpcError(-32601, `Unknown tool: ${toolName}`);
      }
      if (
        params.arguments !== undefined &&
        (params.arguments === null || typeof params.arguments !== 'object' || Array.isArray(params.arguments))
      ) {
        throw new JsonRpcError(-32602, 'Invalid params: arguments must be an object');
      }
      const args = params.arguments || {};
      if (args.target !== undefined && (typeof args.target !== 'string' || !args.target.trim())) {
        throw new JsonRpcError(-32602, 'Invalid params: target must be a non-empty string');
      }
      const effectiveTarget = args.target
        ? path.resolve(serverProjectRoot, String(args.target))
        : serverProjectRoot;

      // Validate CLI arg construction / required params first
      const { toolPath, cliArgs } = buildToolInvocation(toolName, args, effectiveTarget, serverEngineRoot);

      // Enforce R4 pre-execution policy gates against effectiveTarget
      const gate = evaluateMcpPolicyGate({
        toolName,
        args,
        projectRoot: serverProjectRoot,
        engineRoot: serverEngineRoot,
      });
      if (!gate.allowed) {
        return {
          content: [{ type: 'text', text: JSON.stringify(scrubObject(gate.gateError), null, 2) }],
          isError: true,
        };
      }

      if (!fs.existsSync(effectiveTarget) || !fs.statSync(effectiveTarget).isDirectory()) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                scrubObject({ ok: false, error: `目标项目目录不存在或不是有效目录: ${effectiveTarget}` }),
                null,
                2
              ),
            },
          ],
          isError: true,
        };
      }

      if (!toolPath || !fs.existsSync(toolPath)) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                scrubObject({ ok: false, error: `未找到工具脚本: ${toolPath || toolName}` }),
                null,
                2
              ),
            },
          ],
          isError: true,
        };
      }

      return invokeDelegatedCli(toolName, toolPath, cliArgs, effectiveTarget);
    }

    if (method === 'resources/list') {
      return { resources: RESOURCE_DEFINITIONS };
    }

    if (method === 'resources/read') {
      assertPlainObject(params, 'Invalid params: expected object for resources/read');
      if (typeof params.uri !== 'string' || !params.uri.trim()) {
        throw new JsonRpcError(-32602, 'Invalid params: resource uri is required');
      }
      const uri = params.uri.trim();

      if (uri === 'devcoach://specs/project.md') {
        const specPath = path.join(serverProjectRoot, 'specs', 'project.md');
        const text = fs.existsSync(specPath)
          ? scrubText(fs.readFileSync(specPath, 'utf8'))
          : '# Project Spec\n\n> 尚未初始化 specs/project.md（可运行 dc-init 初始化）。\n';
        return {
          contents: [{ uri, mimeType: 'text/markdown', text }],
        };
      }

      if (uri === 'devcoach://milestone/status') {
        const data = readMilestoneResource(serverProjectRoot);
        return {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
        };
      }

      if (uri === 'devcoach://steward-inbox' || uri === 'devcoach://steward/inbox') {
        const data = readStewardInboxResource(serverProjectRoot);
        return {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
        };
      }

      throw new JsonRpcError(-32002, `Resource not found: ${uri}`, { uri });
    }

    if (method === 'prompts/list') {
      return { prompts: PROMPT_DEFINITIONS };
    }

    if (method === 'prompts/get') {
      assertPlainObject(params, 'Invalid params: expected object for prompts/get');
      if (typeof params.name !== 'string' || !params.name.trim()) {
        throw new JsonRpcError(-32602, 'Invalid params: prompt name is required');
      }
      const promptName = params.name.trim();
      const spec = PROMPT_MAP.get(promptName) || PROMPT_ALIASES.get(promptName);
      if (!spec) {
        throw new JsonRpcError(-32602, `Unknown prompt: ${promptName}`);
      }

      const promptArgs = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? params.arguments
        : {};
      const host = typeof promptArgs.host === 'string' && promptArgs.host.trim()
        ? promptArgs.host.trim().toLowerCase()
        : 'agents';

      const projectConfig = readJsonSafe(path.join(serverProjectRoot, '.dev-coach', 'config.json'));
      const rawStyle = promptArgs.commandStyle !== undefined
        ? String(promptArgs.commandStyle).trim().toLowerCase()
        : typeof projectConfig?.commandStyle === 'string'
          ? projectConfig.commandStyle.trim().toLowerCase()
          : DEFAULT_COMMAND_STYLE;
      if (!VALID_COMMAND_STYLES.has(rawStyle)) {
        throw new JsonRpcError(-32602, `Invalid commandStyle: ${rawStyle}`);
      }

      const rawSkillMd = loadSkillSource(serverEngineRoot, spec.relSkillPath);
      if (!rawSkillMd) {
        throw new JsonRpcError(-32603, `Skill template not found: ${spec.relSkillPath}`);
      }

      const pair = spec.pairId ? PAIR_BY_ID.get(spec.pairId) || null : null;
      const variant = pair
        ? rawStyle === 'pinyin'
          ? 'pinyin'
          : rawStyle === 'en'
            ? 'en'
            : spec.defaultVariant || 'en'
        : null;
      const engineMode = isGlobalEngineMode(serverProjectRoot) ? 'global' : 'full';
      const rendered = scrubText(
        renderSkillForHost(rawSkillMd, {
          hostId: host,
          skillName: spec.name,
          pair,
          variant,
          commandStyle: rawStyle,
          engineMode,
        })
      );
      const description = extractFrontmatterDescription(rawSkillMd, spec.description);

      return {
        description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: rendered,
            },
          },
        ],
      };
    }

    throw new JsonRpcError(-32601, `Method not found: ${method}`);
  }

  return function dispatchMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return {
        isNotification: false,
        response: {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request' },
        },
      };
    }

    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
    const validId =
      msg.id === null ||
      typeof msg.id === 'string' ||
      (typeof msg.id === 'number' && Number.isFinite(msg.id));

    if (hasId && !validId) {
      return {
        isNotification: false,
        response: {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request: invalid id' },
        },
      };
    }

    const responseId = hasId ? msg.id : null;

    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || !msg.method.trim()) {
      return {
        isNotification: false,
        response: {
          jsonrpc: '2.0',
          id: responseId,
          error: { code: -32600, message: 'Invalid Request' },
        },
      };
    }

    if (
      msg.params !== undefined &&
      (msg.params === null || typeof msg.params !== 'object' || Array.isArray(msg.params))
    ) {
      if (!hasId) {
        return { isNotification: true, response: null };
      }
      return {
        isNotification: false,
        response: {
          jsonrpc: '2.0',
          id: responseId,
          error: { code: -32602, message: 'Invalid params: expected object' },
        },
      };
    }

    // Notifications (no id property / id === undefined) must never emit a response
    if (!hasId) {
      return { isNotification: true, response: null };
    }

    try {
      const result = handleRequest(msg);
      return {
        isNotification: false,
        response: {
          jsonrpc: '2.0',
          id: responseId,
          result,
        },
      };
    } catch (err) {
      if (err instanceof JsonRpcError) {
        const errorObj = { code: err.code, message: scrubText(err.message) };
        if (err.data !== undefined) {
          errorObj.data = scrubObject(err.data);
        }
        return {
          isNotification: false,
          response: {
            jsonrpc: '2.0',
            id: responseId,
            error: errorObj,
          },
        };
      }
      return {
        isNotification: false,
        response: {
          jsonrpc: '2.0',
          id: responseId,
          error: {
            code: -32603,
            message: scrubText(err && err.message ? err.message : 'Internal error'),
          },
        },
      };
    }
  };
}

function printHelp() {
  console.log('用法: node kit/tools/mcp-server.mjs [--project <dir>] [--target <dir>] [--engine-root <dir>] [--help] [--version]');
  console.log('');
  console.log('Dev Coach 零外部依赖 Stdio JSON-RPC 2.0 MCP Server：');
  console.log('  --project <dir>      绑定默认项目根目录（默认当前工作目录）');
  console.log('  --target <dir>       --project 的别名');
  console.log('  --engine-root <dir>  显式指定全局引擎目录（默认按 DEV_COACH_ENGINE_DIR / state.json / ~/.dev-coach-engine 解析）');
  console.log('  --version, -v        显示版本号并退出');
  console.log('  --help, -h           显示帮助并退出');
}

export function parseCliArgs(rawArgv) {
  const argv = expandEqualsArgs(rawArgv);
  const opts = {
    project: '',
    engineRoot: '',
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--version' || arg === '-v') {
      opts.version = true;
    } else if (arg === '--project' || arg === '--target') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error(`${arg} 缺少目标目录路径`);
      }
      opts.project = path.resolve(next);
      i += 1;
    } else if (arg === '--engine-root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--engine-root 缺少引擎目录路径');
      }
      opts.engineRoot = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return opts;
}

function startStdioServer(opts) {
  const projectRoot = opts.project || process.cwd();
  const engineRoot = resolveEngineRoot(projectRoot, opts.engineRoot || null);
  const version = readPackageVersion(engineRoot);
  const dispatchMessage = createMcpRequestHandler({
    projectRoot,
    engineRoot,
    version,
  });

  function writeJsonRpc(payload) {
    try {
      process.stdout.write(`${JSON.stringify(payload)}\n`);
    } catch (err) {
      if (err && err.code === 'EPIPE') {
        process.exit(0);
      }
      process.stderr.write(`[dev-coach-mcp] stdout write error: ${err?.message || err}\n`);
    }
  }

  process.stdout.on('error', (err) => {
    if (err && err.code === 'EPIPE') {
      process.exit(0);
    }
    process.stderr.write(`[dev-coach-mcp] stdout error: ${err?.message || err}\n`);
  });

  const decoder = new StringDecoder('utf8');
  let buffer = '';

  function processLine(rawLine) {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      writeJsonRpc({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      });
      return;
    }

    const { isNotification, response } = dispatchMessage(msg);
    if (!isNotification && response) {
      writeJsonRpc(response);
    }
  }

  process.stdin.on('data', (chunk) => {
    buffer += Buffer.isBuffer(chunk) ? decoder.write(chunk) : String(chunk);
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      processLine(line);
    }
  });

  process.stdin.on('end', () => {
    buffer += decoder.end();
    if (buffer.trim()) {
      processLine(buffer);
      buffer = '';
    }
  });

  process.stdin.on('error', (err) => {
    process.stderr.write(`[dev-coach-mcp] stdin error: ${err?.message || err}\n`);
  });

  process.stdin.resume();
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    const entry = fs.realpathSync(path.resolve(process.argv[1]));
    const self = fs.realpathSync(__filename);
    return process.platform === 'win32'
      ? entry.toLowerCase() === self.toLowerCase()
      : entry === self;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      printHelp();
      process.exit(0);
    }
    if (opts.version) {
      const projectRoot = opts.project || process.cwd();
      const engineRoot = resolveEngineRoot(projectRoot, opts.engineRoot || null);
      console.log(readPackageVersion(engineRoot));
      process.exit(0);
    }
    startStdioServer(opts);
  } catch (err) {
    process.stderr.write(`❌ ${err && err.message ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
