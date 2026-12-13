#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const PROJECT_ROOT = process.cwd();
const SPECS_DIR = path.join(PROJECT_ROOT, 'specs');
const APPROVED_RE = /^\s*(?:[-*]\s*)?(?:状态\s*[:：]\s*已确认|status\s*:\s*approved)\s*$/im;
const STATUS_LINE_RE = /^\s*(?:[-*]\s*)?(?:状态\s*[:：]|status\s*:)\s*\S+/im;

function printHelp() {
  console.log('用法: node .dev-coach/scripts/spec-check.mjs [slug] [--require-approved] [--json] [--help]');
  console.log('检查 specs/ 目录骨架、活跃提案三件套完整性、切片清单与用户确认门禁。');
}

function inspectFeature(slug) {
  const dir = path.join(SPECS_DIR, 'active', slug);
  const briefPath = path.join(dir, 'brief.md');
  const planPath = path.join(dir, 'plan.md');
  const changesPath = path.join(dir, 'changes.md');

  const errors = [];
  const checkFile = (filePath, label) => {
    if (!fs.existsSync(filePath)) {
      errors.push(`缺少 ${label} (${path.relative(PROJECT_ROOT, filePath)})`);
      return '';
    }
    const content = fs.readFileSync(filePath, 'utf8');
    if (!content.trim()) {
      errors.push(`${label} 内容为空`);
    }
    return content;
  };

  const brief = checkFile(briefPath, 'brief.md');
  const plan = checkFile(planPath, 'plan.md');
  checkFile(changesPath, 'changes.md');

  if (brief.trim() && !STATUS_LINE_RE.test(brief)) {
    errors.push('brief.md 缺少状态标记行（如：- 状态: 待确认）');
  }

  const approved = APPROVED_RE.test(brief);

  let doneCount = 0;
  let todoCount = 0;
  for (const line of plan.split(/\r?\n/)) {
    if (/^\s*-\s*\[[xX]\]\s+/.test(line)) {
      doneCount += 1;
    } else if (/^\s*-\s*\[\s\]\s+/.test(line)) {
      todoCount += 1;
    }
  }

  if (plan.trim() && doneCount + todoCount === 0) {
    errors.push('plan.md 缺少至少 1 条切片任务清单（- [ ] ...）');
  }

  return {
    slug,
    valid: errors.length === 0,
    approved,
    tasks: {
      done: doneCount,
      pending: todoCount,
      total: doneCount + todoCount,
    },
    errors,
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    process.exit(0);
  }

  let asJson = false;
  let requireApproved = false;
  const positional = [];

  for (const arg of args) {
    if (arg === '--json') {
      asJson = true;
    } else if (arg === '--require-approved') {
      requireApproved = true;
    } else if (arg.startsWith('-')) {
      console.error(`❌ 未知参数: ${arg}（使用 --help 查看用法）`);
      process.exit(1);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length > 1) {
    console.error(`❌ 仅支持指定单个功能标识，收到多余参数: ${positional.slice(1).join(' ')}`);
    process.exit(1);
  }

  const targetSlug = positional[0];

  if (targetSlug && !/^[a-zA-Z0-9._-]+$/.test(targetSlug)) {
    console.error(`❌ 非法的功能标识：${targetSlug}`);
    process.exit(1);
  }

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

  const features = slugs.map(inspectFeature);
  const allStructurallyValid =
    skeletonErrors.length === 0 && features.every((f) => f.valid);
  const approvalOk = !requireApproved || (features.length > 0 && features.every((f) => f.approved));
  const ok = allStructurallyValid && approvalOk;

  const result = {
    ok,
    requireApproved,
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
      requireApproved
        ? '❌ 当前没有任何待执行的已确认提案，请先完成需求追问与方案确认。'
        : 'ℹ️ 当前 specs/active/ 下没有进行中的功能提案。'
    );
  } else {
    for (const feat of features) {
      const statusText = feat.approved ? '已确认' : '待确认';
      const structText = feat.valid ? '结构完整' : '结构缺失';
      console.log(
        `- [${feat.slug}] ${structText} | 状态: ${statusText} | 切片进度: ${feat.tasks.done}/${feat.tasks.total}`
      );
      for (const err of feat.errors) {
        console.log(`    ! ${err}`);
      }
      if (requireApproved && !feat.approved) {
        console.log(`    ! 门禁拦截：${feat.slug} 尚未获得用户确认（brief.md 需标记“状态: 已确认”）`);
      }
    }
  }

  process.exit(ok ? 0 : 1);
}

main();
