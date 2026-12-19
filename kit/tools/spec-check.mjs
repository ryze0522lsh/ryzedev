#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  isValidSlug,
  expandEqualsArgs,
  tryGitRaw,
} from './lib/fs-git.mjs';
import {
  BRIEF_PROTO_MODE_LINE_RE,
  PROTO_CATEGORY_LINE_RE,
  MILESTONE_REQ_HEADING_RE,
  MILESTONE_TASK_HEADING_RE,
  stripMarkdownFences as stripMarkdownFencesBase,
  analyzeStatusLines as analyzeStatusLinesBase,
  hasNonEmptyMarkdownSection as hasNonEmptyMarkdownSectionBase,
  parseLaneLines as parseLaneLinesBase,
  parseModeLines as parseModeLinesBase,
  parseSkipReason as parseSkipReasonBase,
  countPlanTasks as countPlanTasksBase,
  parseBriefScopeContract as parseBriefScopeContractBase,
} from './lib/spec.mjs';
import { evaluateFocusGate } from './lib/focus-guard.mjs';

const VALID_STAGES = ['brief', 'prototype', 'architecture', 'milestone', 'apply'];
const VALID_STAGE_SET = new Set(VALID_STAGES);
const VALID_LANES = ['auto', 's', 'm', 'l'];
const VALID_LANE_SET = new Set(VALID_LANES);
const META_EXCLUDE_PREFIXES = [
  '.dev-coach/',
  '.dev-coach-tmp/',
  'specs/',
  'qa/reports/',
  '.agent/',
  '.antigravity/',
  '.workbuddy/',
  '.deepseek/',
  '.hermes/',
  '.claude/',
];
const ALLOW_LABEL_CORE =
  '(?:预计新增\\s*[\\/或]\\s*修改的文件|允许新增\\s*[\\/或]\\s*修改的文件|允许修改的文件|白名单文件|变更白名单|allowed\\s*files?|allowlist)(?:\\s*[（(][^()（）]*[)）])?';
const FORBID_LABEL_CORE =
  '(?:明确不触碰的既有文件\\s*[\\/或]\\s*模块|明确不触碰的文件\\s*[\\/或]\\s*模块|明确不触碰的既有文件|明确不触碰的文件|禁止触碰的文件\\s*[\\/或]\\s*模块|禁止修改的文件|禁止清单|forbidden\\s*files?|do\\s*not\\s*touch)(?:\\s*[（(][^()（）]*[)）])?';
const ALLOW_LABEL_RE = new RegExp(`^${ALLOW_LABEL_CORE}$`, 'i');
const FORBID_LABEL_RE = new RegExp(`^${FORBID_LABEL_CORE}$`, 'i');
const EMPTY_SCOPE_RE = /^(?:\(无\)|（无）|无|none|n\/a|暂无)[。.]?$/i;
const PLACEHOLDER_TOKEN_RE = /^<[^>]+>$/;
const PLACEHOLDER_TEXT_RE = /待确认|待补充|待定|按接续范围待定/;

function stripMarkdownFences(content) {
  return stripMarkdownFencesBase(content, { allowIndented: true });
}

function analyzeStatusLines(content) {
  return analyzeStatusLinesBase(content, { allowIndented: true });
}

function hasNonEmptyMarkdownSection(content, headingRe) {
  return hasNonEmptyMarkdownSectionBase(content, headingRe, { allowIndented: true });
}

function printHelp() {
  console.log(
    '用法: node .dev-coach/scripts/spec-check.mjs [slug] [--require-approved] [--stage brief|prototype|architecture|milestone|apply] [--lane auto|s|m|l] [--check-scope] [--check-focus] [--strict-focus] [--staged] [--base <ref>] [--ui-lint] [--deploy-check] [--db-check] [--target <dir>] [--json] [--help]'
  );
  console.log(
    '检查 specs/ 目录骨架、S/M/L 风险分级车道、阶段顺序（brief -> prototype[支持免原型跳过] -> architecture -> milestone -> apply）、原型形态、确认门禁、基于 git diff --name-only 的 plan.md 爆炸半径硬门禁（--check-scope）、反发散与过度防御静态审计（--check-focus / --strict-focus）及可选 PP-01/PP-02/PP-05 门禁钩子。'
  );
}

function parseLaneLines(content) {
  return parseLaneLinesBase(content, { allowIndented: true });
}

function parseModeLines(content, lineRe) {
  return parseModeLinesBase(content, lineRe, { allowIndented: true });
}

function parseSkipReason(content) {
  return parseSkipReasonBase(content, { allowIndented: true });
}

function countPlanTasks(planContent) {
  return countPlanTasksBase(planContent, { allowIndented: true });
}

function readStageFile(dir, filename, projectRoot = process.cwd()) {
  const filePath = path.join(dir, filename);
  const relPath = path.relative(projectRoot, filePath);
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

function inspectFeature(slug, effectiveStage, cliLane = 'auto', projectRoot = process.cwd()) {
  const specsDir = path.join(projectRoot, 'specs');
  const dir = path.join(specsDir, 'active', slug);
  const briefFile = readStageFile(dir, 'brief.md', projectRoot);
  const focusContract = briefFile.nonEmpty
    ? parseBriefScopeContractBase(briefFile.content, { allowIndented: true })
    : { targetScenarios: [], excludedScenarios: [], hasExplicitExclusions: false, ignoredCategories: [] };
  const warnings = [];
  if (briefFile.nonEmpty && !focusContract.hasExplicitExclusions) {
    warnings.push('建议在 brief.md 补充「明确不管的场景与异常」，防止编码发散');
  }
  const protoFile = readStageFile(dir, 'prototype.md', projectRoot);
  const protoHtmlFile = readStageFile(dir, 'prototype.html', projectRoot);
  const archFile = readStageFile(dir, 'architecture.md', projectRoot);
  const milestoneFile = readStageFile(dir, 'milestone.md', projectRoot);
  const planFile = readStageFile(dir, 'plan.md', projectRoot);
  const changesFile = readStageFile(dir, 'changes.md', projectRoot);

  const errors = [];
  const orderViolations = [];

  const stageIndex = effectiveStage ? VALID_STAGES.indexOf(effectiveStage) : -1;
  const requireBrief = stageIndex >= 0 || effectiveStage === null;
  const requirePrototype = stageIndex >= 1;
  const requireArchitecture = stageIndex >= 2;
  const requireMilestone = stageIndex >= 3;
  const requireApply = stageIndex >= 4;

  const briefLane = briefFile.nonEmpty
    ? parseLaneLines(briefFile.content)
    : { raw: '', mode: null, conflicting: false };
  const effectiveLane =
    cliLane !== 'auto'
      ? cliLane
      : briefLane.mode && briefLane.mode !== 'invalid' && briefLane.mode !== 'conflict'
        ? briefLane.mode
        : 'l';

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

  const briefLaneInvalid = briefLane.conflicting || briefLane.mode === 'invalid';
  const briefGateReady =
    briefFile.nonEmpty &&
    briefApproved &&
    !briefProto.conflicting &&
    briefProto.mode !== 'invalid' &&
    !briefLaneInvalid;

  const validateBriefFile = () => {
    if (!briefFile.exists) {
      errors.push(`缺少 brief.md (${briefFile.relPath})`);
    } else if (briefFile.notFile) {
      errors.push(`brief.md 是目录而非文件 (${briefFile.relPath})`);
    } else if (!briefFile.nonEmpty) {
      errors.push('brief.md 内容为空');
    } else {
      if (briefLane.conflicting) {
        errors.push('brief.md 存在相互冲突的风险等级/开发车道声明（不能同时指定多种车道）');
      } else if (briefLane.mode === 'invalid') {
        errors.push(`brief.md 的风险等级/开发车道无效 (${briefLane.raw})，须为“S”、“M”或“L”`);
      }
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
  };

  if (effectiveLane === 's') {
    if (briefFile.exists) {
      validateBriefFile();
    }
    const sTasks = planFile.nonEmpty
      ? countPlanTasks(planFile.content)
      : briefFile.nonEmpty
        ? countPlanTasks(briefFile.content)
        : { done: 0, pending: 0, total: 0 };
    const sReady = briefFile.exists ? briefGateReady : cliLane === 's';
    const sGates = {
      brief: sReady,
      prototype: sReady,
      architecture: sReady,
      milestone: sReady,
      apply: sReady,
    };
    const stageApproved = effectiveStage ? Boolean(sGates[effectiveStage]) : (briefFile.exists ? briefApproved : true);
    return {
      slug,
      lane: effectiveLane,
      valid: errors.length === 0,
      approved: briefFile.exists ? briefApproved : true,
      stage: effectiveStage || 'structural',
      stageApproved,
      projectCategory: null,
      prototypeMode: 'none',
      prototypeSkipped: true,
      prototypeSkipReason: 'S 级微改动免建完整原型与架构方案',
      gates: sGates,
      orderViolations,
      tasks: sTasks,
      focusContract,
      warnings,
      errors,
    };
  }

  if (effectiveLane === 'm') {
    const mPrototypeSkipped =
      briefProto.mode === 'none' ||
      protoCat.mode === 'none' ||
      (briefProto.mode !== 'ui' && !protoFile.exists);
    const mPrototypeMode = mPrototypeSkipped
      ? 'none'
      : protoCat.mode === 'ui' || protoCat.mode === 'non-ui' || protoCat.mode === 'none'
        ? protoCat.mode
        : briefProto.mode === 'ui' || briefProto.mode === 'non-ui'
          ? briefProto.mode
          : null;
    const mPrototypeSkipReason =
      parseSkipReason(briefFile.content) ||
      parseSkipReason(protoFile.content) ||
      (mPrototypeSkipped ? 'M 级非界面单模块变更，跳过原型阶段' : '');

    const mProtoGateReady = mPrototypeSkipped
      ? briefGateReady &&
        !protoHtmlFile.exists &&
        !(protoFile.exists && (protoFile.notFile || protoCat.conflicting || protoCat.mode === 'ui' || protoStatus.conflicting))
      : protoFile.nonEmpty &&
        protoApproved &&
        ((protoCat.mode === 'non-ui' && !protoHtmlFile.exists) ||
          (protoCat.mode === 'none' && !protoHtmlFile.exists) ||
          (protoCat.mode === 'ui' && protoHtmlFile.nonEmpty));

    const planStatus = planFile.nonEmpty
      ? analyzeStatusLines(planFile.content)
      : { hasStatus: false, approved: false, conflicting: false };
    const planTasks = planFile.nonEmpty
      ? countPlanTasks(planFile.content)
      : briefFile.nonEmpty
        ? countPlanTasks(briefFile.content)
        : { done: 0, pending: 0, total: 0 };

    if (protoApproved && !briefGateReady) {
      orderViolations.push('阶段顺序违规：prototype.md 已标记已确认，但 brief.md 尚未确认');
    }
    if (planStatus.approved && (!briefGateReady || !mProtoGateReady)) {
      orderViolations.push('阶段顺序违规：plan.md 已标记已确认，但前置需求（brief.md）或原型（prototype.md / prototype.html）尚未确认');
    }
    for (const v of orderViolations) {
      errors.push(v);
    }

    if (requireBrief || briefFile.exists) {
      validateBriefFile();
    }

    if (mPrototypeSkipped) {
      if (protoHtmlFile.exists) {
        errors.push(`免原型/M 级非界面变更不应生成网页原型 prototype.html (${protoHtmlFile.relPath})，请删除多余的 prototype.html 或调整原型需求`);
      }
      if (protoFile.exists) {
        if (protoFile.notFile) {
          errors.push(`prototype.md 是目录而非文件 (${protoFile.relPath})`);
        } else if (protoCat.conflicting) {
          errors.push('prototype.md 存在相互冲突的变更/项目类型声明');
        } else if (protoCat.mode === 'ui') {
          errors.push('brief.md 未声明界面原型，但 prototype.md 声明为界面类，请保持一致');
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

    if (planFile.exists) {
      if (planFile.notFile) {
        errors.push(`plan.md 是目录而非文件 (${planFile.relPath})`);
      } else if (!planFile.nonEmpty) {
        errors.push('plan.md 内容为空');
      } else {
        if (planTasks.total === 0) {
          errors.push('plan.md 缺少至少 1 条切片任务清单（- [ ] ...）');
        }
        if (planStatus.conflicting) {
          errors.push('plan.md 存在相互冲突的状态标记行（不能同时包含已确认与未确认状态）');
        } else if (
          (requireMilestone || requireApply) &&
          planStatus.hasStatus &&
          !planStatus.approved
        ) {
          errors.push(`门禁拦截：${slug} 的 plan.md 尚未获得用户确认（需标记“状态: 已确认”）`);
        }
      }
    } else if (requireMilestone || requireApply) {
      if (planTasks.total === 0) {
        errors.push(`缺少 plan.md (${planFile.relPath})，且 brief.md 中未包含切片任务清单（- [ ] ...）`);
      }
    }

    if (changesFile.exists && changesFile.notFile) {
      errors.push(`changes.md 是目录而非文件 (${changesFile.relPath})`);
    }

    const planGateReady = planFile.exists
      ? planFile.nonEmpty && planTasks.total > 0 && !planStatus.conflicting && (!planStatus.hasStatus || planStatus.approved)
      : planTasks.total > 0;

    const mGates = {
      brief: briefGateReady,
      prototype: false,
      architecture: false,
      milestone: false,
      apply: false,
    };
    mGates.prototype = mGates.brief && mProtoGateReady;
    mGates.architecture = mGates.prototype;
    mGates.milestone = mGates.prototype;
    mGates.apply = mGates.milestone && planGateReady;

    const stageApproved = effectiveStage ? Boolean(mGates[effectiveStage]) : briefApproved;
    return {
      slug,
      lane: effectiveLane,
      valid: errors.length === 0,
      approved: briefApproved,
      stage: effectiveStage || 'structural',
      stageApproved,
      projectCategory: protoCat.mode === 'ui' || protoCat.mode === 'non-ui' ? protoCat.mode : null,
      prototypeMode: mPrototypeMode,
      prototypeSkipped: mPrototypeSkipped,
      prototypeSkipReason: mPrototypeSkipReason,
      gates: mGates,
      orderViolations,
      tasks: planTasks,
      focusContract,
      warnings,
      errors,
    };
  }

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
    validateBriefFile();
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
    lane: effectiveLane,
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
    focusContract,
    warnings,
    errors,
  };
}

function normalizeScopeRelPath(raw) {
  return String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/');
}

function stripPairedBoldWrappers(text) {
  return String(text || '').replace(
    /(^|[\s,，、;；(（])(?:\*\*)(?!\*|\/)([^\r\n]+?)(?<!\/|\*)(?:\*\*)(?=$|[\s,，、;；)）:：—-])/g,
    '$1$2'
  );
}

function matchScopeLabel(rawText, labelRe) {
  const text = String(rawText || '').trim();
  const colonMatch = /^([^:：\r\n]+?)\s*([:：])([\s\S]*)$/.exec(text);
  if (colonMatch) {
    const cleanLabel = colonMatch[1].replace(/\*\*/g, '').trim();
    if (!labelRe.test(cleanLabel)) return null;
    let postColon = colonMatch[3];
    if (colonMatch[1].includes('**') && !colonMatch[1].trim().endsWith('**') && /^\s*\*\*(?![/*])/.test(postColon)) {
      postColon = postColon.replace(/^\s*\*\*/, '');
    }
    return { inlineValue: postColon.trim() };
  }
  const cleanLabel = text.replace(/\*\*/g, '').trim();
  if (!labelRe.test(cleanLabel)) return null;
  return { inlineValue: '' };
}

function extractScopeTokens(lineText) {
  const items = [];
  const placeholders = [];
  const emptyMarkers = [];
  const raw = String(lineText || '').trim();
  if (!raw) {
    return { items, placeholders, emptyMarkers };
  }

  const backtickMatches = [];
  const btRe = /`([^`\r\n]+)`/g;
  let btMatch;
  while ((btMatch = btRe.exec(raw)) !== null) {
    const val = btMatch[1].trim();
    if (val) backtickMatches.push(val);
  }

  if (backtickMatches.length > 0) {
    for (const tok of backtickMatches) {
      if (EMPTY_SCOPE_RE.test(tok)) {
        emptyMarkers.push(tok);
      } else if (PLACEHOLDER_TOKEN_RE.test(tok) || PLACEHOLDER_TEXT_RE.test(tok)) {
        placeholders.push(tok);
      } else {
        items.push(tok);
      }
    }
    const outsideBackticks = raw.replace(/`[^`\r\n]+`/g, ' ').trim();
    const outsidePh = PLACEHOLDER_TEXT_RE.exec(outsideBackticks);
    if (outsidePh) {
      placeholders.push(outsidePh[0]);
    }
    const outsideAnglePh = /<[^>\r\n]+>/.exec(outsideBackticks);
    if (outsideAnglePh && !/^<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>$/i.test(outsideAnglePh[0])) {
      placeholders.push(outsideAnglePh[0]);
    }
    return { items, placeholders, emptyMarkers };
  }

  const unbolded = stripPairedBoldWrappers(raw).trim();
  if (EMPTY_SCOPE_RE.test(unbolded)) {
    emptyMarkers.push(unbolded);
    return { items, placeholders, emptyMarkers };
  }
  if (PLACEHOLDER_TOKEN_RE.test(unbolded) || PLACEHOLDER_TEXT_RE.test(unbolded)) {
    placeholders.push(unbolded);
    return { items, placeholders, emptyMarkers };
  }
  if (/[:：]\s*$/.test(unbolded)) {
    return { items, placeholders, emptyMarkers };
  }

  const headPart = unbolded
    .split(/\s+(?:—|--|-)\s+|[：]|:\s+|[（(]/)[0]
    .trim();
  if (!headPart) {
    return { items, placeholders, emptyMarkers };
  }
  if (EMPTY_SCOPE_RE.test(headPart)) {
    emptyMarkers.push(headPart);
    return { items, placeholders, emptyMarkers };
  }
  if (/[:：]\s*$/.test(headPart)) {
    return { items, placeholders, emptyMarkers };
  }

  for (const part of headPart.split(/[、,，]/)) {
    const tok = stripPairedBoldWrappers(part).trim();
    if (!tok) continue;
    if (EMPTY_SCOPE_RE.test(tok)) {
      emptyMarkers.push(tok);
    } else if (PLACEHOLDER_TOKEN_RE.test(tok) || PLACEHOLDER_TEXT_RE.test(tok)) {
      placeholders.push(tok);
    } else if (!/\s/.test(tok)) {
      items.push(tok);
    }
  }
  return { items, placeholders, emptyMarkers };
}

function parsePlanScope(content) {
  const withoutFences = stripMarkdownFences(content);
  const stripped = withoutFences.replace(/<!--[\s\S]*?-->/g, '');
  const lines = stripped.split(/\r?\n/);

  const allowlist = [];
  const forbidden = [];
  const placeholders = [];
  let hasAllowSection = false;
  let hasForbidSection = false;
  let section = null;
  let sectionKind = null;
  let sectionLevel = 0;
  let labelIndent = 0;

  const pushTokens = (targetSection, text) => {
    const parsed = extractScopeTokens(text);
    for (const p of parsed.placeholders) {
      if (!placeholders.includes(p)) placeholders.push(p);
    }
    const bucket = targetSection === 'allow' ? allowlist : forbidden;
    for (const item of parsed.items) {
      if (!bucket.includes(item)) bucket.push(item);
    }
  };

  for (const line of lines) {
    const hMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (hMatch) {
      const level = hMatch[1].length;
      const headingText = hMatch[2].trim();
      const allowHit = matchScopeLabel(headingText, ALLOW_LABEL_RE);
      const forbidHit = matchScopeLabel(headingText, FORBID_LABEL_RE);
      if (allowHit) {
        section = 'allow';
        sectionKind = 'heading';
        sectionLevel = level;
        labelIndent = 0;
        hasAllowSection = true;
        if (allowHit.inlineValue) {
          pushTokens('allow', allowHit.inlineValue);
        }
      } else if (forbidHit) {
        section = 'forbid';
        sectionKind = 'heading';
        sectionLevel = level;
        labelIndent = 0;
        hasForbidSection = true;
        if (forbidHit.inlineValue) {
          pushTokens('forbid', forbidHit.inlineValue);
        }
      } else if (sectionKind !== 'heading' || level <= sectionLevel) {
        section = null;
        sectionKind = null;
      }
      continue;
    }

    const bMatch = /^(\s*)(?:[-*+]|\d+\.)\s+(.*)$/.exec(line);
    if (bMatch) {
      const indent = bMatch[1].length;
      const rawText = bMatch[2].trim();
      const allowHit = matchScopeLabel(rawText, ALLOW_LABEL_RE);
      const forbidHit = matchScopeLabel(rawText, FORBID_LABEL_RE);
      if (allowHit) {
        section = 'allow';
        sectionKind = 'bullet';
        labelIndent = indent;
        hasAllowSection = true;
        if (allowHit.inlineValue) {
          pushTokens('allow', allowHit.inlineValue);
        }
        continue;
      }
      if (forbidHit) {
        section = 'forbid';
        sectionKind = 'bullet';
        labelIndent = indent;
        hasForbidSection = true;
        if (forbidHit.inlineValue) {
          pushTokens('forbid', forbidHit.inlineValue);
        }
        continue;
      }
      if (section !== null) {
        if (sectionKind === 'bullet' && indent <= labelIndent) {
          section = null;
          sectionKind = null;
        } else {
          pushTokens(section, rawText);
        }
      }
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) continue;
    const allowHit = matchScopeLabel(trimmed, ALLOW_LABEL_RE);
    const forbidHit = matchScopeLabel(trimmed, FORBID_LABEL_RE);
    if (allowHit) {
      section = 'allow';
      sectionKind = 'label';
      labelIndent = 0;
      hasAllowSection = true;
      if (allowHit.inlineValue) {
        pushTokens('allow', allowHit.inlineValue);
      }
      continue;
    }
    if (forbidHit) {
      section = 'forbid';
      sectionKind = 'label';
      labelIndent = 0;
      hasForbidSection = true;
      if (forbidHit.inlineValue) {
        pushTokens('forbid', forbidHit.inlineValue);
      }
      continue;
    }
    if (section !== null && (sectionKind === 'heading' || sectionKind === 'label')) {
      pushTokens(section, trimmed);
    }
  }

  return {
    hasAllowSection,
    hasForbidSection,
    allowlist,
    forbidden,
    placeholders,
  };
}

function isExistingDirectory(repoRoot, relPath) {
  if (!relPath) return false;
  try {
    const full = path.join(repoRoot, relPath);
    return fs.existsSync(full) && fs.statSync(full).isDirectory();
  } catch {
    return false;
  }
}

function compileScopeMatcher(rawPattern, repoRoot) {
  let p = normalizeScopeRelPath(rawPattern);
  if (!p) {
    throw new Error(`空的范围路径规则: ${rawPattern}`);
  }
  const hasTrailingSlash = p.endsWith('/');
  p = p.replace(/\/+$/, '');
  const segments = p.split('/');
  if (!p || p === '.' || segments.includes('.') || segments.includes('..')) {
    throw new Error(`非法的范围路径规则: ${rawPattern}`);
  }

  const caseInsensitive = process.platform === 'win32';
  const normCase = (s) => (caseInsensitive ? s.toLowerCase() : s);

  if (p.includes('*') || p.includes('?')) {
    const globPattern = hasTrailingSlash ? `${p}/` : p;
    let reSrc = '';
    for (let i = 0; i < globPattern.length; ) {
      if (globPattern.startsWith('**/', i)) {
        reSrc += '(?:.+/)?';
        i += 3;
      } else if (!hasTrailingSlash && globPattern.slice(i) === '/**') {
        reSrc += '(?:/.*)?';
        i += 3;
      } else if (globPattern.startsWith('**', i)) {
        reSrc += '.*';
        i += 2;
      } else if (globPattern[i] === '*') {
        reSrc += '[^/]*';
        i += 1;
      } else if (globPattern[i] === '?') {
        reSrc += '[^/]';
        i += 1;
      } else {
        reSrc += globPattern[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        i += 1;
      }
    }
    if (hasTrailingSlash) {
      reSrc += '.+';
    }
    const re = new RegExp(`^${reSrc}$`, caseInsensitive ? 'i' : '');
    return {
      raw: rawPattern,
      test(fileRel) {
        return re.test(normalizeScopeRelPath(fileRel));
      },
    };
  }

  if (hasTrailingSlash || isExistingDirectory(repoRoot, p)) {
    const prefix = normCase(p);
    return {
      raw: rawPattern,
      test(fileRel) {
        const f = normCase(normalizeScopeRelPath(fileRel));
        return f === prefix || f.startsWith(`${prefix}/`);
      },
    };
  }

  const exact = normCase(p);
  return {
    raw: rawPattern,
    test(fileRel) {
      return normCase(normalizeScopeRelPath(fileRel)) === exact;
    },
  };
}

function tryGit(repoRoot, args) {
  const res = tryGitRaw(repoRoot, args);
  return res.ok ? { ok: true, out: res.out } : { ok: false, out: '', error: res.stderr };
}

function splitNulPaths(raw) {
  if (!raw) return [];
  return String(raw)
    .split('\0')
    .filter((item) => item.length > 0)
    .map(normalizeScopeRelPath)
    .filter(Boolean);
}

function isMetaScopePath(relPath) {
  const norm = normalizeScopeRelPath(relPath);
  return META_EXCLUDE_PREFIXES.some((prefix) => norm === prefix.slice(0, -1) || norm.startsWith(prefix));
}

function collectGitChangedFiles(repoRoot, options = {}) {
  const inside = tryGit(repoRoot, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.out.trim() !== 'true') {
    return {
      ok: false,
      error: `当前目录不是有效的 Git 仓库 (${repoRoot})，无法执行 --check-scope 变更范围校验`,
      files: [],
    };
  }

  const hasHead = tryGit(repoRoot, ['rev-parse', '--verify', 'HEAD']).ok;
  const changedSet = new Set();

  if (options.staged) {
    if (hasHead) {
      const cachedRes = tryGit(repoRoot, ['diff', '--cached', '--name-only', '--no-renames', '-z']);
      if (!cachedRes.ok) {
        return { ok: false, error: `读取暂存区改动失败: ${cachedRes.error}`, files: [] };
      }
      for (const f of splitNulPaths(cachedRes.out)) changedSet.add(f);
    } else {
      const indexRes = tryGit(repoRoot, ['ls-files', '-z']);
      if (!indexRes.ok) {
        return { ok: false, error: `读取暂存区文件失败: ${indexRes.error}`, files: [] };
      }
      for (const f of splitNulPaths(indexRes.out)) changedSet.add(f);
    }
  } else if (hasHead) {
    const unstagedRes = tryGit(repoRoot, ['diff', '--name-only', '--no-renames', '-z']);
    if (!unstagedRes.ok) {
      return { ok: false, error: `读取工作区改动失败: ${unstagedRes.error}`, files: [] };
    }
    for (const f of splitNulPaths(unstagedRes.out)) changedSet.add(f);

    const stagedRes = tryGit(repoRoot, ['diff', '--cached', '--name-only', '--no-renames', '-z']);
    if (!stagedRes.ok) {
      return { ok: false, error: `读取暂存区改动失败: ${stagedRes.error}`, files: [] };
    }
    for (const f of splitNulPaths(stagedRes.out)) changedSet.add(f);

    const untrackedRes = tryGit(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z']);
    if (!untrackedRes.ok) {
      return { ok: false, error: `读取未跟踪文件失败: ${untrackedRes.error}`, files: [] };
    }
    for (const f of splitNulPaths(untrackedRes.out)) changedSet.add(f);
  } else {
    const statusRes = tryGit(repoRoot, ['status', '--porcelain=v1', '-uall', '-z']);
    if (!statusRes.ok) {
      return { ok: false, error: `读取仓库状态失败: ${statusRes.error}`, files: [] };
    }
    const entries = String(statusRes.out || '').split('\0');
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (!entry || entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const filePath = normalizeScopeRelPath(entry.slice(3));
      if (filePath) changedSet.add(filePath);
      if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
        const origPath = normalizeScopeRelPath(entries[i + 1] || '');
        if (origPath) changedSet.add(origPath);
        i += 1;
      }
    }
  }

  if (options.base) {
    if (!hasHead) {
      return { ok: false, error: '--base 需要仓库至少有一次提交 (HEAD)', files: [] };
    }
    const baseVerify = tryGit(repoRoot, ['rev-parse', '--verify', options.base]);
    if (!baseVerify.ok) {
      return { ok: false, error: `无效的 --base 引用 (${options.base}): ${baseVerify.error}`, files: [] };
    }
    const baseDiffRes = tryGit(repoRoot, ['diff', '--name-only', '--no-renames', `${options.base}...HEAD`, '-z']);
    if (!baseDiffRes.ok) {
      return { ok: false, error: `对比 --base ${options.base}...HEAD 失败: ${baseDiffRes.error}`, files: [] };
    }
    for (const f of splitNulPaths(baseDiffRes.out)) changedSet.add(f);
  }

  return {
    ok: true,
    error: '',
    files: [...changedSet].sort(),
  };
}

function resolveActiveSlugForScope(targetRoot, explicitSlug) {
  const activeDir = path.join(targetRoot, 'specs', 'active');
  const activeSlugs = fs.existsSync(activeDir)
    ? fs
        .readdirSync(activeDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
    : [];

  if (explicitSlug) {
    if (!activeSlugs.includes(explicitSlug)) {
      return { slug: explicitSlug, found: false, activeSlugs, error: `未找到活跃功能提案 specs/active/${explicitSlug}/` };
    }
    return { slug: explicitSlug, found: true, activeSlugs, error: '' };
  }

  const mpPath = path.join(targetRoot, '.dev-coach', 'milestone-progress.json');
  if (fs.existsSync(mpPath)) {
    try {
      const mp = JSON.parse(fs.readFileSync(mpPath, 'utf8'));
      if (mp && typeof mp.slug === 'string' && activeSlugs.includes(mp.slug.trim())) {
        return { slug: mp.slug.trim(), found: true, activeSlugs, error: '' };
      }
    } catch {
      // ignore invalid milestone-progress.json
    }
  }

  if (activeSlugs.length === 1) {
    return { slug: activeSlugs[0], found: true, activeSlugs, error: '' };
  }
  if (activeSlugs.length > 1) {
    return {
      slug: null,
      found: false,
      activeSlugs,
      error: `存在多个活跃提案 (${activeSlugs.join(', ')})，请显式指定 <slug> 后再运行 --check-scope`,
    };
  }
  return {
    slug: null,
    found: false,
    activeSlugs,
    error: '未找到活跃功能提案 specs/active/<slug>/，无法执行爆炸半径门禁校验（如为 S 级微改动请附加 --lane s）',
  };
}

function readMilestoneBaseCommit(targetRoot, slug) {
  const candidates = [];
  if (slug) {
    candidates.push(path.join(targetRoot, '.dev-coach', 'milestones', `${slug}.json`));
  }
  candidates.push(path.join(targetRoot, '.dev-coach', 'milestone-progress.json'));

  for (const mpPath of candidates) {
    if (!fs.existsSync(mpPath)) continue;
    try {
      const mp = JSON.parse(fs.readFileSync(mpPath, 'utf8'));
      if (!mp || typeof mp !== 'object' || Array.isArray(mp)) continue;
      if (slug && typeof mp.slug === 'string' && mp.slug.trim() && mp.slug.trim() !== slug) {
        continue;
      }
      if (typeof mp.baseCommit === 'string' && mp.baseCommit.trim()) {
        return mp.baseCommit.trim();
      }
    } catch {
      // ignore malformed milestone progress file
    }
  }
  return null;
}

function evaluateScopeGate(targetRoot, explicitSlug, cliLane = 'auto', scopeOpts = {}) {
  const baseReport = {
    ok: false,
    skipped: false,
    skipReason: '',
    slug: explicitSlug || null,
    lane: cliLane,
    planSource: null,
    stagedOnly: Boolean(scopeOpts.staged),
    baseRef: scopeOpts.base || null,
    scopeBaseSource: scopeOpts.base ? 'cli' : scopeOpts.staged ? 'staged' : 'working-tree',
    allowlist: [],
    forbidden: [],
    changedFiles: [],
    excludedMetaFiles: [],
    checkedFiles: [],
    outOfScopeFiles: [],
    forbiddenViolations: [],
    warnings: [],
    errors: [],
  };

  let gitRes = collectGitChangedFiles(targetRoot, scopeOpts);
  if (!gitRes.ok) {
    baseReport.errors.push(gitRes.error);
    return baseReport;
  }

  const resolved = resolveActiveSlugForScope(targetRoot, explicitSlug);
  if (!scopeOpts.base && !scopeOpts.staged && gitRes.files.length === 0) {
    const candidateSlug = resolved.found ? resolved.slug : explicitSlug || null;
    const autoBase = readMilestoneBaseCommit(targetRoot, candidateSlug);
    if (autoBase) {
      const verifyBase = tryGit(targetRoot, ['rev-parse', '--verify', autoBase]);
      if (verifyBase.ok) {
        const autoGitRes = collectGitChangedFiles(targetRoot, { ...scopeOpts, base: autoBase });
        if (autoGitRes.ok) {
          gitRes = autoGitRes;
          baseReport.baseRef = autoBase;
          baseReport.scopeBaseSource = 'milestone-progress';
        }
      }
    }
  }
  baseReport.changedFiles = gitRes.files;

  if (!resolved.found) {
    if (!explicitSlug && resolved.activeSlugs.length === 0 && cliLane === 's') {
      return {
        ...baseReport,
        ok: true,
        skipped: true,
        skipReason: 'S 级微改动免建 specs/active/ 提案，已跳过 plan.md 爆炸半径校验',
      };
    }
    baseReport.errors.push(resolved.error);
    return baseReport;
  }

  const slug = resolved.slug;
  baseReport.slug = slug;
  const dir = path.join(targetRoot, 'specs', 'active', slug);
  const briefFile = readStageFile(dir, 'brief.md', targetRoot);
  const planFile = readStageFile(dir, 'plan.md', targetRoot);

  const briefLane = briefFile.nonEmpty ? parseLaneLines(briefFile.content) : { raw: '', mode: null, conflicting: false };
  const effectiveLane =
    cliLane !== 'auto'
      ? cliLane
      : briefLane.mode && briefLane.mode !== 'invalid' && briefLane.mode !== 'conflict'
        ? briefLane.mode
        : 'l';
  baseReport.lane = effectiveLane;

  if (effectiveLane === 's' && !planFile.exists) {
    return {
      ...baseReport,
      ok: true,
      skipped: true,
      skipReason: 'S 级微改动未建 plan.md，已跳过爆炸半径校验',
    };
  }

  let scopeFile = null;
  if (planFile.exists) {
    scopeFile = planFile;
  } else if (effectiveLane === 'm' && briefFile.exists) {
    scopeFile = briefFile;
  } else {
    baseReport.errors.push(`缺少 plan.md (${planFile.relPath})，无法校验爆炸半径`);
    return baseReport;
  }

  baseReport.planSource = normalizeScopeRelPath(scopeFile.relPath);
  if (scopeFile.notFile) {
    baseReport.errors.push(`${scopeFile.filename} 是目录而非文件 (${baseReport.planSource})`);
    return baseReport;
  }
  if (!scopeFile.nonEmpty) {
    baseReport.errors.push(`${scopeFile.filename} 内容为空 (${baseReport.planSource})`);
    return baseReport;
  }

  const parsed = parsePlanScope(scopeFile.content);
  baseReport.allowlist = parsed.allowlist;
  baseReport.forbidden = parsed.forbidden;

  if (parsed.placeholders.length > 0) {
    baseReport.errors.push(
      `${scopeFile.filename} 的白名单/禁止清单仍包含未填写占位符: ${parsed.placeholders.join(', ')}`
    );
  }
  if (!parsed.hasAllowSection || parsed.allowlist.length === 0) {
    baseReport.errors.push(
      `${scopeFile.filename} 缺少有效的“预计新增/修改的文件”白名单清单，无法放行 --check-scope`
    );
  }

  const allowMatchers = [];
  for (const rawPat of parsed.allowlist) {
    try {
      allowMatchers.push(compileScopeMatcher(rawPat, targetRoot));
    } catch (err) {
      baseReport.errors.push(err.message);
    }
  }
  const forbiddenMatchers = [];
  for (const rawPat of parsed.forbidden) {
    try {
      forbiddenMatchers.push(compileScopeMatcher(rawPat, targetRoot));
    } catch (err) {
      baseReport.errors.push(err.message);
    }
  }

  if (baseReport.errors.length > 0) {
    return baseReport;
  }

  for (const file of gitRes.files) {
    const forbiddenHit = forbiddenMatchers.find((m) => m.test(file));
    if (forbiddenHit) {
      baseReport.forbiddenViolations.push({ file, matchedRule: forbiddenHit.raw });
      continue;
    }
    if (isMetaScopePath(file)) {
      baseReport.excludedMetaFiles.push(file);
      continue;
    }
    baseReport.checkedFiles.push(file);
    if (!allowMatchers.some((m) => m.test(file))) {
      baseReport.outOfScopeFiles.push(file);
    }
  }

  baseReport.ok =
    baseReport.errors.length === 0 &&
    baseReport.forbiddenViolations.length === 0 &&
    baseReport.outOfScopeFiles.length === 0;
  if (baseReport.ok && gitRes.files.length === 0) {
    baseReport.warnings.push(
      '工作区与基准提交之间暂无变更文件（若已执行 checkpoint.mjs save 提交波次，请确认 milestone-progress.json 已记录 baseCommit 或显式传入 --base <commit>）'
    );
  }
  return baseReport;
}

function invokeSiblingGuardJson(scriptName, cliArgs, cwd) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const scriptPath = path.join(__dirname, scriptName);
  if (!fs.existsSync(scriptPath)) {
    return {
      ok: false,
      missingScript: true,
      error: `未找到同级守卫脚本: ${scriptName}`,
    };
  }
  try {
    const out = execFileSync(process.execPath, [scriptPath, ...cliArgs], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(out);
  } catch (err) {
    const stdout = err && err.stdout ? String(err.stdout).trim() : '';
    if (stdout) {
      try {
        return JSON.parse(stdout);
      } catch {
        // fall through
      }
    }
    return {
      ok: false,
      error: (err && err.stderr ? String(err.stderr).trim() : '') || (err && err.message) || `${scriptName} 执行失败`,
    };
  }
}

function runOptionalPainPointHooks(targetDir, features, hookOpts) {
  const results = {};
  let hooksOk = true;
  const hookErrors = [];

  if (hookOpts.uiLint) {
    const uiReports = [];
    for (const feat of features) {
      const protoHtmlPath = path.join(targetDir, 'specs', 'active', feat.slug, 'prototype.html');
      if (fs.existsSync(protoHtmlPath) && fs.statSync(protoHtmlPath).isFile()) {
        const res = invokeSiblingGuardJson(
          'ui-lint.mjs',
          ['--file', protoHtmlPath, '--target', targetDir, '--json'],
          targetDir
        );
        feat.uiLint = res;
        uiReports.push({ slug: feat.slug, ...res });
        if (!res.ok) {
          hooksOk = false;
          const summary = Array.isArray(res.violations)
            ? res.violations.map((v) => v.detail || v.rule).join('；')
            : res.error || 'ui-lint 校验未通过';
          hookErrors.push(`[${feat.slug}] ui-lint 拦截: ${summary}`);
        }
      }
    }
    results.uiLint = {
      ok: uiReports.every((r) => r.ok),
      checkedCount: uiReports.length,
      reports: uiReports,
    };
  }

  if (hookOpts.deployCheck) {
    const deployRes = invokeSiblingGuardJson(
      'deploy-gate.mjs',
      ['--target', targetDir, '--json'],
      targetDir
    );
    results.deployCheck = deployRes;
    if (!deployRes.ok) {
      hooksOk = false;
      hookErrors.push(
        `deploy-gate 拦截 (P0=${deployRes.p0Count || 1}): ${deployRes.storageTrap || deployRes.error || '存在上线阻断风险'}`
      );
    }
  }

  if (hookOpts.dbCheck) {
    const candidateDirs = ['migrations', 'prisma/migrations', 'db/migrations', 'alembic/versions'].filter((rel) => {
      const full = path.join(targetDir, rel);
      return fs.existsSync(full) && fs.statSync(full).isDirectory();
    });
    const dbReports = [];
    for (const rel of candidateDirs) {
      const dbRes = invokeSiblingGuardJson(
        'db-guard.mjs',
        ['verify-migration', '--dir', rel, '--target', targetDir, '--json'],
        targetDir
      );
      dbReports.push({ dir: rel, ...dbRes });
      if (!dbRes.ok) {
        hooksOk = false;
        hookErrors.push(`db-guard (${rel}) 迁移可逆性校验未通过`);
      }
    }
    results.dbCheck = {
      ok: dbReports.every((r) => r.ok),
      checkedDirs: candidateDirs,
      reports: dbReports,
    };
  }

  return { hooksOk, hookErrors, results };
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
  let laneArg = 'auto';
  let checkScope = false;
  let checkFocus = false;
  let strictFocus = false;
  let stagedOnly = false;
  let baseRef = null;
  let uiLintFlag = false;
  let deployCheckFlag = false;
  let dbCheckFlag = false;
  let targetDir = process.cwd();
  const positional = [];

  try {
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === '--json') {
        continue;
      } else if (arg === '--require-approved') {
        requireApproved = true;
      } else if (arg === '--check-scope') {
        checkScope = true;
      } else if (arg === '--check-focus') {
        checkFocus = true;
      } else if (arg === '--strict-focus') {
        checkFocus = true;
        strictFocus = true;
      } else if (arg === '--staged') {
        stagedOnly = true;
      } else if (arg === '--ui-lint') {
        uiLintFlag = true;
      } else if (arg === '--deploy-check') {
        deployCheckFlag = true;
      } else if (arg === '--db-check') {
        dbCheckFlag = true;
      } else if (arg === '--base') {
        const nextVal = args[i + 1];
        if (!nextVal || nextVal.startsWith('-')) {
          throw new Error('--base 缺少基准 Git 引用（如 HEAD~1 或 main）');
        }
        baseRef = nextVal;
        i += 1;
      } else if (arg === '--target') {
        const nextVal = args[i + 1];
        if (!nextVal || nextVal.startsWith('-')) {
          throw new Error('--target 缺少目标项目目录路径');
        }
        targetDir = path.resolve(nextVal);
        i += 1;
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
      } else if (arg === '--lane') {
        const nextVal = args[i + 1];
        if (!nextVal || nextVal.startsWith('-')) {
          throw new Error('--lane 缺少车道名称（可选: auto, s, m, l）');
        }
        const lowerVal = nextVal.toLowerCase();
        if (!VALID_LANE_SET.has(lowerVal)) {
          throw new Error(`无效车道: ${nextVal}（可选: ${VALID_LANES.join(', ')}）`);
        }
        laneArg = lowerVal;
        i += 1;
      } else if (arg.startsWith('-')) {
        throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
      } else {
        positional.push(arg);
      }
    }

    if ((stagedOnly || baseRef) && !checkScope && !checkFocus) {
      throw new Error('--staged 与 --base 仅支持与 --check-scope 或 --check-focus 配合使用');
    }

    if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
      throw new Error(`目标项目目录不存在或不是有效目录: ${targetDir}`);
    }

    if (positional.length > 1) {
      throw new Error(`仅支持指定单个功能标识，收到多余参数: ${positional.slice(1).join(' ')}`);
    }

    const targetSlug = positional[0];
    if (targetSlug !== undefined && !isValidSlug(targetSlug)) {
      throw new Error(`非法的功能标识：${targetSlug}`);
    }

    const effectiveStage = stageArg || (requireApproved ? 'apply' : null);

    // Standalone --check-focus mode (without --stage, --require-approved, or --check-scope)
    if (checkFocus && !checkScope && !effectiveStage) {
      const focusReport = evaluateFocusGate(targetDir, targetSlug, laneArg, {
        staged: stagedOnly,
        base: baseRef,
        strict: strictFocus,
      });
      const standaloneFocusRes = {
        ok: focusReport.ok,
        mode: 'focus-check',
        slug: focusReport.slug,
        lane: focusReport.lane,
        scopeProfile: focusReport.scopeProfile,
        focusCheck: focusReport,
      };
      if (asJson) {
        console.log(JSON.stringify(standaloneFocusRes, null, 2));
        process.exit(focusReport.ok ? 0 : 1);
      }
      if (focusReport.ok) {
        console.log(
          `✅ [${focusReport.slug || 'focus-check'}] 反发散审计通过（画像: ${focusReport.scopeProfile}，校验文件: ${focusReport.checkedFiles.length}，新增代码行: ${focusReport.addedCodeLines}，告警: ${focusReport.summary.warnings}）`
        );
        for (const f of focusReport.findings) {
          console.log(`  ⚠️ [${f.ruleId}] ${f.file}:${f.line} ${f.message}`);
        }
        process.exit(0);
      }
      console.log(`❌ [${focusReport.slug || 'focus-check'}] 反发散与过度防御门禁拦截：`);
      for (const f of focusReport.findings) {
        console.log(`  - [${f.severity}/${f.ruleId}] ${f.file}:${f.line} ${f.message}`);
      }
      process.exit(1);
    }

    // Standalone --check-scope mode (without --stage or --require-approved)
    if (checkScope && !effectiveStage) {
      const scopeReport = evaluateScopeGate(targetDir, targetSlug, laneArg, {
        staged: stagedOnly,
        base: baseRef,
      });
      const standaloneRes = {
        ok: scopeReport.ok,
        mode: 'scope-check',
        slug: scopeReport.slug,
        lane: scopeReport.lane,
        scopeCheck: scopeReport,
      };
      if (asJson) {
        console.log(JSON.stringify(standaloneRes, null, 2));
        process.exit(scopeReport.ok ? 0 : 1);
      }
      if (scopeReport.skipped) {
        console.log(`✅ 爆炸半径校验已跳过：${scopeReport.skipReason}`);
        process.exit(0);
      }
      if (scopeReport.ok) {
        console.log(
          `✅ [${scopeReport.slug}] 爆炸半径门禁通过（校验文件: ${scopeReport.checkedFiles.length}，排除元数据: ${scopeReport.excludedMetaFiles.length}，对比基准: ${scopeReport.scopeBaseSource}）`
        );
        for (const w of scopeReport.warnings || []) {
          console.log(`⚠️ ${w}`);
        }
        process.exit(0);
      }
      console.log(`❌ [${scopeReport.slug || 'scope-check'}] 爆炸半径门禁拦截：`);
      for (const err of scopeReport.errors) {
        console.log(`  - ${err}`);
      }
      for (const v of scopeReport.forbiddenViolations) {
        console.log(`  - 触碰禁止清单 [${v.matchedRule}]: ${v.file}`);
      }
      for (const f of scopeReport.outOfScopeFiles) {
        console.log(`  - 超出白名单范围: ${f}`);
      }
      process.exit(1);
    }

    const specsDir = path.join(targetDir, 'specs');
    const skeletonErrors = [];
    for (const rel of ['project.md', 'current', 'active', 'archive']) {
      if (!fs.existsSync(path.join(specsDir, rel))) {
        skeletonErrors.push(`缺少 specs/${rel}`);
      }
    }

    const activeDir = path.join(specsDir, 'active');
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

    const features = slugs.map((s) => inspectFeature(s, effectiveStage, laneArg, targetDir));
    let scopeCheck = null;
    if (checkScope) {
      scopeCheck = evaluateScopeGate(targetDir, targetSlug, laneArg, {
        staged: stagedOnly,
        base: baseRef,
      });
      if (features.length > 0 && scopeCheck.slug) {
        const matchedFeat = features.find((f) => f.slug === scopeCheck.slug);
        if (matchedFeat) {
          matchedFeat.scopeCheck = scopeCheck;
        }
      }
    }
    let focusCheck = null;
    if (checkFocus) {
      focusCheck = evaluateFocusGate(targetDir, targetSlug, laneArg, {
        staged: stagedOnly,
        base: baseRef,
        strict: strictFocus,
      });
    }

    const hookEvaluation =
      uiLintFlag || deployCheckFlag || dbCheckFlag
        ? runOptionalPainPointHooks(targetDir, features, {
            uiLint: uiLintFlag,
            deployCheck: deployCheckFlag,
            dbCheck: dbCheckFlag,
          })
        : { hooksOk: true, hookErrors: [], results: {} };

    const allStructurallyValid = skeletonErrors.length === 0 && features.every((f) => f.valid);
    const gateSatisfied =
      !effectiveStage ||
      (laneArg === 's' && !targetSlug && features.length === 0) ||
      (features.length > 0 && features.every((f) => f.stageApproved));
    const scopeSatisfied = !checkScope || Boolean(scopeCheck && scopeCheck.ok);
    const focusSatisfied = !checkFocus || Boolean(focusCheck && focusCheck.ok);
    const ok = allStructurallyValid && gateSatisfied && scopeSatisfied && focusSatisfied && hookEvaluation.hooksOk;

    const result = {
      ok,
      requireApproved: Boolean(requireApproved || effectiveStage !== null),
      stage: effectiveStage,
      lane: laneArg,
      skeletonErrors,
      features,
      ...(checkScope ? { scopeCheck } : {}),
      ...(checkFocus ? { focusCheck } : {}),
      ...hookEvaluation.results,
      ...(hookEvaluation.hookErrors.length > 0 ? { hookErrors: hookEvaluation.hookErrors } : {}),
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
      if (effectiveStage && laneArg === 's') {
        console.log('✅ S 级微改动免建 specs/active/ 提案，骨架检查通过。');
      } else {
        console.log(
          effectiveStage
            ? `❌ 当前没有任何可通过 [${effectiveStage}] 门禁的活跃提案，请先完成对应阶段确认。`
            : 'ℹ️ 当前 specs/active/ 下没有进行中的功能提案。'
        );
      }
    } else {
      for (const feat of features) {
        const statusText = feat.stageApproved ? '门禁已通过' : '待确认/未通过';
        const structText = feat.valid ? '结构完整' : '检查未通过';
        const stageText = effectiveStage ? ` | 目标阶段: ${effectiveStage}` : '';
        const protoText = feat.prototypeSkipped ? ' | 原型: 免原型(已跳过)' : '';
        console.log(
          `- [${feat.slug}] [lane=${feat.lane}] ${structText}${stageText}${protoText} | ${statusText} | 切片进度: ${feat.tasks.done}/${feat.tasks.total}`
        );
        for (const err of feat.errors) {
          console.log(`    ! ${err}`);
        }
      }
    }

    if (checkScope && scopeCheck) {
      if (scopeCheck.skipped) {
        console.log(`✅ 爆炸半径校验已跳过：${scopeCheck.skipReason}`);
      } else if (scopeCheck.ok) {
        console.log(
          `✅ [${scopeCheck.slug}] 爆炸半径门禁通过（校验文件: ${scopeCheck.checkedFiles.length}，对比基准: ${scopeCheck.scopeBaseSource}）`
        );
        for (const w of scopeCheck.warnings || []) {
          console.log(`⚠️ ${w}`);
        }
      } else {
        console.log(`❌ [${scopeCheck.slug || 'scope-check'}] 爆炸半径门禁拦截：`);
        for (const err of scopeCheck.errors) {
          console.log(`  - ${err}`);
        }
        for (const v of scopeCheck.forbiddenViolations) {
          console.log(`  - 触碰禁止清单 [${v.matchedRule}]: ${v.file}`);
        }
      for (const f of scopeCheck.outOfScopeFiles) {
        console.log(`  - 超出白名单范围: ${f}`);
      }
      }
    }

    if (checkFocus && focusCheck) {
      if (focusCheck.ok) {
        console.log(
          `✅ [${focusCheck.slug || 'focus-check'}] 反发散审计通过（画像: ${focusCheck.scopeProfile}，校验文件: ${focusCheck.checkedFiles.length}，告警: ${focusCheck.summary.warnings}）`
        );
      } else {
        console.log(`❌ [${focusCheck.slug || 'focus-check'}] 反发散与过度防御门禁拦截：`);
      }
      for (const f of focusCheck.findings) {
        console.log(`  - [${f.severity}/${f.ruleId}] ${f.file}:${f.line} ${f.message}`);
      }
    }

    for (const hErr of hookEvaluation.hookErrors) {
      console.log(`❌ ${hErr}`);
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
