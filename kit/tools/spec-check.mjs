#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const PROJECT_ROOT = process.cwd();
const SPECS_DIR = path.join(PROJECT_ROOT, 'specs');
const STATUS_LINE_RE = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:状态|status)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
const APPROVED_VALUE_RE = /^(?:\*\*)?(?:已确认|approved)(?:\*\*)?$/i;
const BRIEF_PROTO_MODE_LINE_RE = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:原型需求|原型形态|变更类型|prototype\s*mode|prototype\s*type)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
const PROTO_CATEGORY_LINE_RE = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:项目类型|变更类型|原型需求|原型形态|project\s*category|category|prototype\s*mode|prototype\s*type)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
const SKIP_REASON_LINE_RE = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:免原型原因|跳过原型原因|skip\s*reason)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
const MILESTONE_REQ_HEADING_RE = /^#{1,6}\s+.*(?:本里程碑解决的需求|需求范围)/;
const MILESTONE_TASK_HEADING_RE = /^#{1,6}\s+.*(?:本里程碑开启的开发任务|开发任务)/;
const VALID_STAGES = ['brief', 'prototype', 'architecture', 'milestone', 'apply'];
const VALID_STAGE_SET = new Set(VALID_STAGES);

function stripMarkdownFences(content) {
  const lines = String(content || '').split(/\r?\n/);
  const out = [];
  let activeFence = null;
  for (const line of lines) {
    if (!activeFence) {
      const openMatch = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (openMatch) {
        const marker = openMatch[1];
        const info = openMatch[2] || '';
        if (!(marker[0] === '`' && info.includes('`'))) {
          activeFence = { char: marker[0], len: marker.length };
          out.push('');
          continue;
        }
      }
      out.push(line);
    } else {
      const closeMatch = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (closeMatch && closeMatch[1][0] === activeFence.char && closeMatch[1].length >= activeFence.len) {
        activeFence = null;
      }
      out.push('');
    }
  }
  return out.join('\n');
}

function analyzeStatusLines(content) {
  const stripped = stripMarkdownFences(content);
  const statuses = [];
  for (const line of stripped.split(/\r?\n/)) {
    const match = STATUS_LINE_RE.exec(line);
    if (!match) continue;
    const rawVal = match[1].trim();
    statuses.push({
      raw: rawVal,
      isApproved: APPROVED_VALUE_RE.test(rawVal),
    });
  }
  const hasStatus = statuses.length > 0;
  const approvedCount = statuses.filter((s) => s.isApproved).length;
  const unapprovedCount = statuses.length - approvedCount;
  const conflicting = hasStatus && approvedCount > 0 && unapprovedCount > 0;
  const approved = hasStatus && unapprovedCount === 0;
  return { hasStatus, approved, conflicting, count: statuses.length };
}

function hasNonEmptyMarkdownSection(content, headingRe) {
  const stripped = stripMarkdownFences(content);
  const lines = stripped.split(/\r?\n/);
  let hasHeading = false;
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(#{1,6})\s+/.exec(lines[i]);
    if (!m || !headingRe.test(lines[i])) continue;
    hasHeading = true;
    const level = m[1].length;
    for (let j = i + 1; j < lines.length; j += 1) {
      const sub = /^(#{1,6})\s+/.exec(lines[j]);
      if (sub) {
        if (sub[1].length <= level) break;
        continue;
      }
      if (lines[j].trim().length > 0) {
        return { hasHeading: true, hasBody: true };
      }
    }
  }
  return { hasHeading, hasBody: false };
}

function printHelp() {
  console.log('用法: node .dev-coach/scripts/spec-check.mjs [slug] [--require-approved] [--stage brief|prototype|architecture|milestone|apply] [--json] [--help]');
  console.log('检查 specs/ 目录骨架、阶段顺序（brief -> prototype[支持免原型跳过] -> architecture -> milestone -> apply）、原型形态与确认门禁。');
}

function expandEqualsArgs(argv) {
  const out = [];
  for (const arg of argv) {
    if (arg.startsWith('--') && arg.includes('=')) {
      const idx = arg.indexOf('=');
      out.push(arg.slice(0, idx), arg.slice(idx + 1));
    } else {
      out.push(arg);
    }
  }
  return out;
}

function normalizePrototypeMode(raw) {
  const cleaned = String(raw || '').trim().replace(/^\*\*|\*\*$/g, '').trim();
  if (/^(?:界面类|界面变更|界面原型|网页原型|ui)(?:\s*[（(].*[)）])?$/i.test(cleaned)) {
    return 'ui';
  }
  if (/^(?:非界面类|非界面变更|文字原型|流程原型|non-ui|text)(?:\s*[（(].*[)）])?$/i.test(cleaned)) {
    return 'non-ui';
  }
  if (/^(?:免原型|无需原型|跳过原型|不适用|无原型|跳过|none|skip|no-prototype|n\/a)(?:\s*[（(].*[)）])?$/i.test(cleaned)) {
    return 'none';
  }
  return 'invalid';
}

function parseModeLines(content, lineRe) {
  const stripped = stripMarkdownFences(content);
  const matches = [];
  for (const line of stripped.split(/\r?\n/)) {
    const match = lineRe.exec(line);
    if (!match) continue;
    const raw = match[1].trim().replace(/^\*\*|\*\*$/g, '').trim();
    matches.push({
      raw,
      mode: normalizePrototypeMode(raw),
    });
  }
  if (matches.length === 0) {
    return { raw: '', mode: null, conflicting: false };
  }
  const distinctModes = new Set(matches.map((m) => m.mode));
  if (distinctModes.size > 1) {
    return {
      raw: matches.map((m) => m.raw).join(' / '),
      mode: 'conflict',
      conflicting: true,
    };
  }
  return {
    raw: matches[0].raw,
    mode: matches[0].mode,
    conflicting: false,
  };
}

function parseSkipReason(content) {
  const stripped = stripMarkdownFences(content);
  for (const line of stripped.split(/\r?\n/)) {
    const match = SKIP_REASON_LINE_RE.exec(line);
    if (match) {
      const val = match[1].trim().replace(/^\*\*|\*\*$/g, '').trim();
      if (val) return val;
    }
  }
  for (const line of stripped.split(/\r?\n/)) {
    const modeMatch = BRIEF_PROTO_MODE_LINE_RE.exec(line) || PROTO_CATEGORY_LINE_RE.exec(line);
    if (!modeMatch) continue;
    const raw = modeMatch[1].trim().replace(/^\*\*|\*\*$/g, '').trim();
    if (normalizePrototypeMode(raw) === 'none') {
      const paren = /[（(]([^()（）]+)[)）]\s*$/.exec(raw);
      if (paren && paren[1].trim()) {
        return paren[1].trim();
      }
    }
  }
  return '';
}

function countPlanTasks(planContent) {
  let doneCount = 0;
  let todoCount = 0;
  const stripped = stripMarkdownFences(planContent);
  for (const line of stripped.split(/\r?\n/)) {
    if (/^\s*-\s*\[[xX]\]\s+/.test(line)) {
      doneCount += 1;
    } else if (/^\s*-\s*\[\s\]\s+/.test(line)) {
      todoCount += 1;
    }
  }
  return {
    done: doneCount,
    pending: todoCount,
    total: doneCount + todoCount,
  };
}

function readStageFile(dir, filename) {
  const filePath = path.join(dir, filename);
  const relPath = path.relative(PROJECT_ROOT, filePath);
  if (!fs.existsSync(filePath)) {
    return {
      filename,
      relPath,
      exists: false,
      isDirectory: false,
      notFile: false,
      nonEmpty: false,
      content: '',
    };
  }
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return {
      filename,
      relPath,
      exists: false,
      isDirectory: false,
      notFile: false,
      nonEmpty: false,
      content: '',
    };
  }
  if (!stat.isFile()) {
    return {
      filename,
      relPath,
      exists: true,
      isDirectory: stat.isDirectory(),
      notFile: true,
      nonEmpty: false,
      content: '',
    };
  }
  const content = fs.readFileSync(filePath, 'utf8');
  return {
    filename,
    relPath,
    exists: true,
    isDirectory: false,
    notFile: false,
    nonEmpty: content.trim().length > 0,
    content,
  };
}

function inspectFeature(slug, effectiveStage) {
  const dir = path.join(SPECS_DIR, 'active', slug);
  const briefFile = readStageFile(dir, 'brief.md');
  const protoFile = readStageFile(dir, 'prototype.md');
  const protoHtmlFile = readStageFile(dir, 'prototype.html');
  const archFile = readStageFile(dir, 'architecture.md');
  const milestoneFile = readStageFile(dir, 'milestone.md');
  const planFile = readStageFile(dir, 'plan.md');
  const changesFile = readStageFile(dir, 'changes.md');

  const errors = [];
  const orderViolations = [];

  const stageIndex = effectiveStage ? VALID_STAGES.indexOf(effectiveStage) : -1;
  const requireBrief = stageIndex >= 0 || effectiveStage === null;
  const requirePrototype = stageIndex >= 1;
  const requireArchitecture = stageIndex >= 2;
  const requireMilestone = stageIndex >= 3;
  const requireApply = stageIndex >= 4;

  const briefStatus = briefFile.nonEmpty
    ? analyzeStatusLines(briefFile.content)
    : { hasStatus: false, approved: false, conflicting: false };
  const briefHasStatus = briefStatus.hasStatus;
  const briefApproved = briefStatus.approved;

  const briefProto = briefFile.nonEmpty
    ? parseModeLines(briefFile.content, BRIEF_PROTO_MODE_LINE_RE)
    : { raw: '', mode: null, conflicting: false };
  const protoCat = protoFile.nonEmpty
    ? parseModeLines(protoFile.content, PROTO_CATEGORY_LINE_RE)
    : { raw: '', mode: null, conflicting: false };
  const protoStatus = protoFile.nonEmpty
    ? analyzeStatusLines(protoFile.content)
    : { hasStatus: false, approved: false, conflicting: false };
  const protoHasStatus = protoStatus.hasStatus;
  const protoApproved = protoStatus.approved;

  const briefSkipsPrototype = briefProto.mode === 'none';
  const protoDeclaresSkip = protoCat.mode === 'none';
  const prototypeSkipped = briefSkipsPrototype || protoDeclaresSkip;
  const prototypeMode = briefSkipsPrototype
    ? 'none'
    : protoCat.mode === 'ui' || protoCat.mode === 'non-ui' || protoCat.mode === 'none'
      ? protoCat.mode
      : briefProto.mode === 'ui' || briefProto.mode === 'non-ui'
        ? briefProto.mode
        : null;
  const prototypeSkipReason = parseSkipReason(briefFile.content) || parseSkipReason(protoFile.content);

  const archStatus = archFile.nonEmpty
    ? analyzeStatusLines(archFile.content)
    : { hasStatus: false, approved: false, conflicting: false };
  const archHasStatus = archStatus.hasStatus;
  const archApproved = archStatus.approved;

  const milestoneReqSection = milestoneFile.nonEmpty
    ? hasNonEmptyMarkdownSection(milestoneFile.content, MILESTONE_REQ_HEADING_RE)
    : { hasHeading: false, hasBody: false };
  const milestoneTaskSection = milestoneFile.nonEmpty
    ? hasNonEmptyMarkdownSection(milestoneFile.content, MILESTONE_TASK_HEADING_RE)
    : { hasHeading: false, hasBody: false };
  const milestoneHasReq = milestoneReqSection.hasHeading && milestoneReqSection.hasBody;
  const milestoneHasTasks = milestoneTaskSection.hasHeading && milestoneTaskSection.hasBody;
  const milestoneStatus = milestoneFile.nonEmpty
    ? analyzeStatusLines(milestoneFile.content)
    : { hasStatus: false, approved: false, conflicting: false };
  const milestoneHasStatus = milestoneStatus.hasStatus;
  const milestoneApproved = milestoneStatus.approved;

  const tasks = planFile.nonEmpty ? countPlanTasks(planFile.content) : { done: 0, pending: 0, total: 0 };

  const briefGateReady =
    briefFile.nonEmpty && briefApproved && !briefProto.conflicting && briefProto.mode !== 'invalid';
  const protoGateReady = briefSkipsPrototype
    ? briefGateReady &&
      !protoHtmlFile.exists &&
      !(protoFile.exists && (protoFile.notFile || protoCat.conflicting || protoCat.mode === 'ui' || protoStatus.conflicting))
    : protoFile.nonEmpty &&
      protoApproved &&
      ((protoCat.mode === 'non-ui' && !protoHtmlFile.exists) ||
        (protoCat.mode === 'none' && !protoHtmlFile.exists) ||
        (protoCat.mode === 'ui' && protoHtmlFile.nonEmpty));

  // Always enforce stage-order confirmation invariants
  if (protoApproved && !briefGateReady) {
    orderViolations.push('阶段顺序违规：prototype.md 已标记已确认，但 brief.md 尚未确认');
  }
  if (archApproved && (!briefGateReady || !protoGateReady)) {
    orderViolations.push('阶段顺序违规：architecture.md 已标记已确认，但前置需求（brief.md）或原型（prototype.md / prototype.html）尚未确认');
  }
  if (milestoneApproved && (!briefGateReady || !protoGateReady || !archApproved)) {
    orderViolations.push('阶段顺序违规：milestone.md 已标记已确认，但前置原型或架构尚未确认');
  }
  for (const v of orderViolations) {
    errors.push(v);
  }

  // Validate brief.md
  if (requireBrief || briefFile.exists) {
    if (!briefFile.exists) {
      errors.push(`缺少 brief.md (${briefFile.relPath})`);
    } else if (briefFile.notFile) {
      errors.push(`brief.md 是目录而非文件 (${briefFile.relPath})`);
    } else if (!briefFile.nonEmpty) {
      errors.push('brief.md 内容为空');
    } else {
      if (briefProto.conflicting) {
        errors.push('brief.md 存在相互冲突的原型需求声明（不能同时指定多种原型形态）');
      } else if (briefProto.mode === 'invalid') {
        errors.push(`brief.md 的原型需求无效 (${briefProto.raw})，须为“界面原型/ui”、“文字原型/non-ui”或“免原型/none”`);
      }
      if (briefStatus.conflicting) {
        errors.push('brief.md 存在相互冲突的状态标记行（不能同时包含已确认与未确认状态）');
      } else if (!briefHasStatus) {
        errors.push('brief.md 缺少状态标记行（如：- 状态: 待确认）');
      }
      if (stageIndex >= 0 && briefHasStatus && !briefApproved && !briefStatus.conflicting) {
        errors.push(`门禁拦截：${slug} 的 brief.md 尚未获得用户确认（需标记“状态: 已确认”）`);
      }
    }
  }

  // Validate prototype.md (+ prototype.html for ui)
  if (briefSkipsPrototype) {
    if (protoHtmlFile.exists) {
      errors.push(`免原型变更不应生成网页原型 prototype.html (${protoHtmlFile.relPath})，请删除多余的 prototype.html 或调整原型需求`);
    }
    if (protoFile.exists) {
      if (protoFile.notFile) {
        errors.push(`prototype.md 是目录而非文件 (${protoFile.relPath})`);
      } else if (protoCat.conflicting) {
        errors.push('prototype.md 存在相互冲突的变更/项目类型声明');
      } else if (protoCat.mode === 'ui') {
        errors.push('brief.md 已声明免原型，但 prototype.md 声明为界面类，请保持一致');
      } else if (protoStatus.conflicting) {
        errors.push('prototype.md 存在相互冲突的状态标记行（不能同时包含已确认与未确认状态）');
      }
    }
  } else if (requirePrototype || protoFile.exists) {
    if (!protoFile.exists) {
      errors.push(`缺少 prototype.md (${protoFile.relPath})`);
    } else if (protoFile.notFile) {
      errors.push(`prototype.md 是目录而非文件 (${protoFile.relPath})`);
    } else if (!protoFile.nonEmpty) {
      errors.push('prototype.md 内容为空');
    } else {
      if (protoCat.conflicting) {
        errors.push('prototype.md 存在相互冲突的变更/项目类型声明（不能同时指定多种类型）');
      } else if (protoCat.mode === null) {
        errors.push('prototype.md 缺少变更/项目类型声明（需包含“变更类型/项目类型: 界面类|非界面类|免原型”）');
      } else if (protoCat.mode === 'invalid') {
        errors.push(`prototype.md 的变更/项目类型无效 (${protoCat.raw})，须为“界面类/界面原型/ui”、“非界面类/文字原型/non-ui”或“免原型/none”`);
      } else if (protoCat.mode === 'ui') {
        if (!protoHtmlFile.exists) {
          errors.push(`界面类项目缺少可预览页面原型 prototype.html (${protoHtmlFile.relPath})`);
        } else if (protoHtmlFile.notFile) {
          errors.push(`prototype.html 是目录而非文件 (${protoHtmlFile.relPath})`);
        } else if (!protoHtmlFile.nonEmpty) {
          errors.push('界面类项目的 prototype.html 内容为空');
        }
      } else if (protoCat.mode === 'non-ui' || protoCat.mode === 'none') {
        if (protoHtmlFile.exists) {
          errors.push(
            `${protoCat.mode === 'none' ? '免原型' : '非界面类/文字原型'}变更不应生成网页原型 prototype.html (${protoHtmlFile.relPath})，请删除多余的 prototype.html 或调整变更类型`
          );
        }
      }
      if (protoStatus.conflicting) {
        errors.push('prototype.md 存在相互冲突的状态标记行（不能同时包含已确认与未确认状态）');
      } else if (!protoHasStatus) {
        errors.push('prototype.md 缺少状态标记行（如：- 状态: 待确认）');
      }
      if (requirePrototype && protoHasStatus && !protoApproved && !protoStatus.conflicting) {
        errors.push(`门禁拦截：${slug} 的 prototype.md 尚未获得用户确认（需标记“状态: 已确认”）`);
      }
    }
  }

  // Validate architecture.md
  if (requireArchitecture || archFile.exists) {
    if (!archFile.exists) {
      errors.push(`缺少 architecture.md (${archFile.relPath})`);
    } else if (archFile.notFile) {
      errors.push(`architecture.md 是目录而非文件 (${archFile.relPath})`);
    } else if (!archFile.nonEmpty) {
      errors.push('architecture.md 内容为空');
    } else {
      if (archStatus.conflicting) {
        errors.push('architecture.md 存在相互冲突的状态标记行（不能同时包含已确认与未确认状态）');
      } else if (!archHasStatus) {
        errors.push('architecture.md 缺少状态标记行（如：- 状态: 待确认）');
      }
      if (requireArchitecture && archHasStatus && !archApproved && !archStatus.conflicting) {
        errors.push(`门禁拦截：${slug} 的 architecture.md 尚未获得用户确认（需标记“状态: 已确认”）`);
      }
    }
  }

  // Validate milestone.md
  if (requireMilestone || milestoneFile.exists) {
    if (!milestoneFile.exists) {
      errors.push(`缺少 milestone.md (${milestoneFile.relPath})`);
    } else if (milestoneFile.notFile) {
      errors.push(`milestone.md 是目录而非文件 (${milestoneFile.relPath})`);
    } else if (!milestoneFile.nonEmpty) {
      errors.push('milestone.md 内容为空');
    } else {
      if (!milestoneReqSection.hasHeading) {
        errors.push('milestone.md 缺少需求范围章节（需包含标题“本里程碑解决的需求”或“需求范围”）');
      } else if (!milestoneReqSection.hasBody) {
        errors.push('milestone.md 的需求范围章节内容为空');
      }
      if (!milestoneTaskSection.hasHeading) {
        errors.push('milestone.md 缺少开发任务清单章节（需包含标题“本里程碑开启的开发任务”或“开发任务”）');
      } else if (!milestoneTaskSection.hasBody) {
        errors.push('milestone.md 的开发任务清单章节内容为空');
      }
      if (milestoneStatus.conflicting) {
        errors.push('milestone.md 存在相互冲突的状态标记行（不能同时包含已确认与未确认状态）');
      } else if (!milestoneHasStatus) {
        errors.push('milestone.md 缺少状态标记行（如：- 状态: 待确认）');
      }
      if (requireMilestone && milestoneHasStatus && !milestoneApproved && !milestoneStatus.conflicting) {
        errors.push(`门禁拦截：${slug} 的 milestone.md 尚未获得用户确认（需标记“状态: 已确认”）`);
      }
    }
  }

  // Validate plan.md & changes.md
  if (requireApply || planFile.exists) {
    if (!planFile.exists) {
      errors.push(`缺少 plan.md (${planFile.relPath})`);
    } else if (planFile.notFile) {
      errors.push(`plan.md 是目录而非文件 (${planFile.relPath})`);
    } else if (!planFile.nonEmpty) {
      errors.push('plan.md 内容为空');
    } else if (tasks.total === 0) {
      errors.push('plan.md 缺少至少 1 条切片任务清单（- [ ] ...）');
    }
  }
  if (requireApply || changesFile.exists) {
    if (!changesFile.exists) {
      errors.push(`缺少 changes.md (${changesFile.relPath})`);
    } else if (changesFile.notFile) {
      errors.push(`changes.md 是目录而非文件 (${changesFile.relPath})`);
    } else if (!changesFile.nonEmpty) {
      errors.push('changes.md 内容为空');
    }
  }

  const gates = {
    brief: briefGateReady,
    prototype: false,
    architecture: false,
    milestone: false,
    apply: false,
  };
  gates.prototype = gates.brief && protoGateReady;
  gates.architecture = gates.prototype && archFile.nonEmpty && archHasStatus && archApproved;
  gates.milestone =
    gates.architecture &&
    milestoneFile.nonEmpty &&
    milestoneHasReq &&
    milestoneHasTasks &&
    milestoneHasStatus &&
    milestoneApproved;
  gates.apply = gates.milestone && planFile.nonEmpty && tasks.total > 0 && changesFile.nonEmpty;

  const stageApproved = effectiveStage ? Boolean(gates[effectiveStage]) : briefApproved;
  const valid = errors.length === 0;

  return {
    slug,
    valid,
    approved: briefApproved,
    stage: effectiveStage || 'structural',
    stageApproved,
    projectCategory: protoCat.mode === 'ui' || protoCat.mode === 'non-ui' ? protoCat.mode : null,
    prototypeMode,
    prototypeSkipped,
    prototypeSkipReason,
    gates,
    orderViolations,
    tasks,
    errors,
  };
}

function main() {
  const args = expandEqualsArgs(process.argv.slice(2));
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    process.exit(0);
  }

  const asJson = args.includes('--json');
  let requireApproved = false;
  let stageArg = null;
  const positional = [];

  try {
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === '--json') {
        continue;
      } else if (arg === '--require-approved') {
        requireApproved = true;
      } else if (arg === '--stage') {
        const nextVal = args[i + 1];
        if (!nextVal || nextVal.startsWith('-')) {
          throw new Error('--stage 缺少阶段名称（可选: brief, prototype, architecture, milestone, apply）');
        }
        if (!VALID_STAGE_SET.has(nextVal)) {
          throw new Error(`无效阶段: ${nextVal}（可选: ${VALID_STAGES.join(', ')}）`);
        }
        stageArg = nextVal;
        i += 1;
      } else if (arg.startsWith('-')) {
        throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
      } else {
        positional.push(arg);
      }
    }

    if (positional.length > 1) {
      throw new Error(`仅支持指定单个功能标识，收到多余参数: ${positional.slice(1).join(' ')}`);
    }

    const targetSlug = positional[0];
    if (
      targetSlug !== undefined &&
      (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(targetSlug) ||
        targetSlug === '.' ||
        targetSlug === '..' ||
        targetSlug.includes('..') ||
        targetSlug.endsWith('.'))
    ) {
      throw new Error(`非法的功能标识：${targetSlug}`);
    }

    const effectiveStage = stageArg || (requireApproved ? 'apply' : null);

    const skeletonErrors = [];
    for (const rel of ['project.md', 'current', 'active', 'archive']) {
      if (!fs.existsSync(path.join(SPECS_DIR, rel))) {
        skeletonErrors.push(`缺少 specs/${rel}`);
      }
    }

    const activeDir = path.join(SPECS_DIR, 'active');
    let slugs = [];
    if (fs.existsSync(activeDir)) {
      slugs = fs
        .readdirSync(activeDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();
    }

    if (targetSlug) {
      if (!slugs.includes(targetSlug)) {
        skeletonErrors.push(`未找到活跃功能提案 specs/active/${targetSlug}/`);
        slugs = [];
      } else {
        slugs = [targetSlug];
      }
    }

    const features = slugs.map((s) => inspectFeature(s, effectiveStage));
    const allStructurallyValid = skeletonErrors.length === 0 && features.every((f) => f.valid);
    const gateSatisfied =
      !effectiveStage || (features.length > 0 && features.every((f) => f.stageApproved));
    const ok = allStructurallyValid && gateSatisfied;

    const result = {
      ok,
      requireApproved: Boolean(requireApproved || effectiveStage !== null),
      stage: effectiveStage,
      skeletonErrors,
      features,
    };

    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
      process.exit(ok ? 0 : 1);
    }

    if (skeletonErrors.length > 0) {
      console.log('❌ 文档骨架检查未通过：');
      for (const err of skeletonErrors) {
        console.log(`  - ${err}`);
      }
    } else {
      console.log('✅ specs/ 文档骨架完整');
    }

    if (features.length === 0 && skeletonErrors.length === 0) {
      console.log(
        effectiveStage
          ? `❌ 当前没有任何可通过 [${effectiveStage}] 门禁的活跃提案，请先完成对应阶段确认。`
          : 'ℹ️ 当前 specs/active/ 下没有进行中的功能提案。'
      );
    } else {
      for (const feat of features) {
        const statusText = feat.stageApproved ? '门禁已通过' : '待确认/未通过';
        const structText = feat.valid ? '结构完整' : '检查未通过';
        const stageText = effectiveStage ? ` | 目标阶段: ${effectiveStage}` : '';
        const protoText = feat.prototypeSkipped ? ' | 原型: 免原型(已跳过)' : '';
        console.log(
          `- [${feat.slug}] ${structText}${stageText}${protoText} | ${statusText} | 切片进度: ${feat.tasks.done}/${feat.tasks.total}`
        );
        for (const err of feat.errors) {
          console.log(`    ! ${err}`);
        }
      }
    }

    process.exit(ok ? 0 : 1);
  } catch (err) {
    if (asJson) {
      console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
    } else {
      console.error(`❌ ${err.message}`);
    }
    process.exit(1);
  }
}

main();
