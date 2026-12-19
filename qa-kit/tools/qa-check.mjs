#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let PROJECT_ROOT = process.cwd();
let REPORTS_DIR = path.join(PROJECT_ROOT, 'qa', 'reports');

const CONCLUSION_RE =
  /^\s*(?:[-*]\s*)?(?:结论|交付结论)\s*[:：]\s*(?:[✅⚠️❌]\s*)?(建议交付|带条件交付|暂不建议交付)\s*$/m;
const RELEASE_REPORT_NAME_RE = /^(\d{4}-\d{2}-\d{2})-release-test(?:-(\d+))?\.md$/i;
const DEFECT_SHEET_NAME_RE = /-defects(?:-\d+)?\.md$/i;
const VERIFY_PLAYBOOK_NAME_RE = /^verify-.+\.md$/i;
const OPEN_DEFECT_RE = /^\s*-\s*\[\s\]\s*\[(P0|P1|P2)\]\s+(.+)$/i;
const CLOSED_DEFECT_RE = /^\s*-\s*\[[xX]\]\s*\[(P0|P1|P2)\]\s+(.+)$/i;

function printHelp() {
  console.log('用法: node .dev-coach/scripts/qa-check.mjs [report-path] [--require-pass] [--security] [--deploy-audit] [--target <dir>] [--json] [--help]');
  console.log('检查 qa/reports/ 目录结构、交付测试报告完整性、结论一致性、P0/P1 阻断门禁，以及可选应用安全 (--security) 与部署门禁 (--deploy-audit)。');
}

function parseArgs(argv) {
  let asJson = false;
  let requirePass = false;
  let security = false;
  let deployAudit = false;
  let targetDir = '';
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--json') {
      asJson = true;
    } else if (arg === '--require-pass') {
      requirePass = true;
    } else if (arg === '--security') {
      security = true;
    } else if (arg === '--deploy-audit') {
      deployAudit = true;
    } else if (arg === '--target') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--target 缺少目标项目目录路径');
      }
      targetDir = path.resolve(next);
      i += 1;
    } else if (arg.startsWith('--target=')) {
      const val = arg.slice('--target='.length).trim();
      if (!val) {
        throw new Error('--target 缺少目标项目目录路径');
      }
      targetDir = path.resolve(val);
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length > 1) {
    throw new Error(`仅支持指定单个报告路径，收到多余参数: ${positional.slice(1).join(' ')}`);
  }

  return {
    asJson,
    requirePass,
    security,
    deployAudit,
    targetDir,
    reportArg: positional[0] || '',
  };
}

function resolveGateScript(toolName, fallbackRelParts = null) {
  const siblingPath = path.join(__dirname, toolName);
  if (fs.existsSync(siblingPath) && fs.statSync(siblingPath).isFile()) {
    return siblingPath;
  }
  if (Array.isArray(fallbackRelParts) && fallbackRelParts.length > 0) {
    const fallbackPath = path.resolve(__dirname, ...fallbackRelParts);
    if (fs.existsSync(fallbackPath) && fs.statSync(fallbackPath).isFile()) {
      return fallbackPath;
    }
  }
  return null;
}

function runDelegatedGate(toolName, fallbackRelParts, targetRoot) {
  const scriptPath = resolveGateScript(toolName, fallbackRelParts);
  if (!scriptPath) {
    return {
      ok: false,
      p0Count: 1,
      error: `未找到门禁脚本 ${toolName}`,
      findings: [],
    };
  }
  try {
    const out = execFileSync(process.execPath, [scriptPath, '--target', targetRoot, '--json'], {
      cwd: targetRoot,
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
      p0Count: 1,
      error: (err && err.stderr ? String(err.stderr).trim() : '') || (err && err.message) || `${toolName} 执行失败`,
      findings: [],
    };
  }
}

function findLatestReport() {
  if (!fs.existsSync(REPORTS_DIR)) {
    return null;
  }
  const entries = fs
    .readdirSync(REPORTS_DIR, { withFileTypes: true })
    .filter(
      (d) =>
        d.isFile() &&
        d.name.toLowerCase().endsWith('.md') &&
        d.name.toLowerCase() !== 'readme.md' &&
        !DEFECT_SHEET_NAME_RE.test(d.name) &&
        !VERIFY_PLAYBOOK_NAME_RE.test(d.name)
    );

  if (entries.length === 0) {
    return null;
  }

  const releaseReports = [];
  for (const entry of entries) {
    const match = RELEASE_REPORT_NAME_RE.exec(entry.name);
    if (match) {
      releaseReports.push({
        name: entry.name,
        date: match[1],
        seq: match[2] ? Number.parseInt(match[2], 10) : 1,
      });
    }
  }

  if (releaseReports.length > 0) {
    releaseReports.sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      if (a.seq !== b.seq) return b.seq - a.seq;
      return b.name.localeCompare(a.name);
    });
    return path.join(REPORTS_DIR, releaseReports[0].name);
  }

  const byMtime = entries
    .map((entry) => {
      const fullPath = path.join(REPORTS_DIR, entry.name);
      return {
        fullPath,
        name: entry.name,
        mtimeMs: fs.statSync(fullPath).mtimeMs,
      };
    })
    .sort((a, b) => (b.mtimeMs !== a.mtimeMs ? b.mtimeMs - a.mtimeMs : b.name.localeCompare(a.name)));

  return byMtime[0].fullPath;
}

function hasHeading(headings, keywords) {
  return headings.some((h) => keywords.some((kw) => h.includes(kw)));
}

function inspectReport(reportPath) {
  const errors = [];
  const raw = fs.readFileSync(reportPath, 'utf8');
  if (!raw.trim()) {
    errors.push('测试报告内容为空');
  }

  const conclusionMatch = CONCLUSION_RE.exec(raw);
  const conclusion = conclusionMatch ? conclusionMatch[1] : null;
  if (!conclusion) {
    errors.push('缺少交付结论行（如：- 结论: 建议交付 | 带条件交付 | 暂不建议交付）');
  }

  const headings = [];
  const openDefects = { P0: 0, P1: 0, P2: 0 };
  const closedDefects = { P0: 0, P1: 0, P2: 0 };

  for (const line of raw.split(/\r?\n/)) {
    const headingMatch = /^\s*#{1,6}\s+(.+)$/.exec(line);
    if (headingMatch) {
      headings.push(headingMatch[1].trim());
    }

    const openMatch = OPEN_DEFECT_RE.exec(line);
    if (openMatch) {
      const level = openMatch[1].toUpperCase();
      openDefects[level] += 1;
      continue;
    }

    const closedMatch = CLOSED_DEFECT_RE.exec(line);
    if (closedMatch) {
      const level = closedMatch[1].toUpperCase();
      closedDefects[level] += 1;
    }
  }

  if (raw.trim()) {
    if (!hasHeading(headings, ['测试基准', '测试范围'])) {
      errors.push('缺少“测试基准与范围”章节');
    }
    if (!hasHeading(headings, ['验证证据'])) {
      errors.push('缺少“自动验证证据”章节');
    }
    if (!hasHeading(headings, ['缺陷清单', '缺陷单'])) {
      errors.push('缺少“缺陷清单（缺陷单）”章节');
    }
    if (!hasHeading(headings, ['人工终检', '人工验收'])) {
      errors.push('缺少“人工终检清单”章节');
    }
  }

  if (openDefects.P0 > 0 && conclusion && conclusion !== '暂不建议交付') {
    errors.push(
      `结论冲突：存在 ${openDefects.P0} 个未关闭 P0 阻断缺陷，结论必须为“暂不建议交付”（当前为“${conclusion}”）`
    );
  }
  if (conclusion === '建议交付' && openDefects.P1 > 0) {
    errors.push(`结论冲突：存在 ${openDefects.P1} 个未关闭 P1 严重缺陷，不得标记为“建议交付”`);
  }

  return {
    valid: errors.length === 0,
    conclusion,
    openDefects,
    closedDefects,
    errors,
  };
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }

  if (opts.targetDir) {
    if (!fs.existsSync(opts.targetDir) || !fs.statSync(opts.targetDir).isDirectory()) {
      console.error(`❌ 目标项目目录不存在或不是有效目录: ${opts.targetDir}`);
      process.exit(1);
    }
    PROJECT_ROOT = opts.targetDir;
    REPORTS_DIR = path.join(PROJECT_ROOT, 'qa', 'reports');
  }

  const skeletonErrors = [];
  if (!fs.existsSync(REPORTS_DIR)) {
    skeletonErrors.push('缺少 qa/reports/ 目录');
  }

  let reportPath = null;
  if (opts.reportArg) {
    const resolved = path.resolve(PROJECT_ROOT, opts.reportArg);
    if (!fs.existsSync(resolved)) {
      skeletonErrors.push(`未找到指定测试报告：${opts.reportArg}`);
    } else if (!fs.statSync(resolved).isFile()) {
      skeletonErrors.push(`指定路径不是文件：${opts.reportArg}`);
    } else {
      reportPath = resolved;
    }
  } else if (skeletonErrors.length === 0) {
    reportPath = findLatestReport();
  }

  const hasReport = Boolean(reportPath);
  const reportRelPath = reportPath ? path.relative(PROJECT_ROOT, reportPath).replace(/\\/g, '/') : null;
  const inspection = hasReport ? inspectReport(reportPath) : null;

  const securityResult = opts.security
    ? runDelegatedGate('security-gate.mjs', null, PROJECT_ROOT)
    : null;
  const deployAuditResult = opts.deployAudit
    ? runDelegatedGate('deploy-gate.mjs', ['..', '..', 'kit', 'tools', 'deploy-gate.mjs'], PROJECT_ROOT)
    : null;

  const passErrors = [];
  if (opts.requirePass) {
    if (!hasReport && skeletonErrors.length === 0) {
      passErrors.push('门禁拦截：尚未生成任何交付测试报告，请先执行 /dc-ceshijiaofu（或 /dc-qa）');
    } else if (inspection) {
      if (inspection.conclusion && inspection.conclusion !== '建议交付') {
        passErrors.push(`门禁拦截：当前结论为“${inspection.conclusion}”，未达到“建议交付”标准`);
      }
      if (inspection.openDefects.P0 > 0) {
        passErrors.push(`门禁拦截：仍有 ${inspection.openDefects.P0} 个未关闭 P0 阻断缺陷`);
      }
      if (inspection.openDefects.P1 > 0) {
        passErrors.push(`门禁拦截：仍有 ${inspection.openDefects.P1} 个未关闭 P1 严重缺陷`);
      }
    }
    if (securityResult && (securityResult.p0Count > 0 || !securityResult.ok)) {
      const p0s = Number.isFinite(securityResult.p0Count) ? securityResult.p0Count : 1;
      passErrors.push(`安全门禁拦截 (security-gate)：检出 ${p0s} 个 P0 高危漏洞`);
    }
    if (deployAuditResult && (deployAuditResult.p0Count > 0 || !deployAuditResult.ok)) {
      const trapLabel = deployAuditResult.storageTrap ? ` [${deployAuditResult.storageTrap}]` : '';
      const p0s = Number.isFinite(deployAuditResult.p0Count) ? deployAuditResult.p0Count : 1;
      passErrors.push(`部署门禁拦截 (deploy-gate)${trapLabel}：检出 ${p0s} 个 P0 上线阻断项`);
    }
  }

  if (inspection && inspection.conclusion === '建议交付') {
    if (securityResult && securityResult.p0Count > 0) {
      inspection.errors.push(`结论冲突：security-gate 检出 ${securityResult.p0Count} 个 P0 安全缺陷，不得标记为“建议交付”`);
      inspection.valid = false;
    }
    if (deployAuditResult && deployAuditResult.p0Count > 0) {
      inspection.errors.push(`结论冲突：deploy-gate 检出 ${deployAuditResult.p0Count} 个 P0 部署陷阱，不得标记为“建议交付”`);
      inspection.valid = false;
    }
  }

  const ok =
    skeletonErrors.length === 0 &&
    (!hasReport || inspection.valid) &&
    passErrors.length === 0;

  const result = {
    ok,
    requirePass: opts.requirePass,
    hasReport,
    reportPath: reportRelPath,
    skeletonErrors,
    report: inspection,
    passErrors,
    ...(securityResult ? { security: securityResult } : {}),
    ...(deployAuditResult ? { deployAudit: deployAuditResult } : {}),
  };

  if (opts.asJson) {
    console.log(JSON.stringify(result, null, 2));
    process.exit(ok ? 0 : 1);
  }

  if (skeletonErrors.length > 0) {
    console.log('❌ 交付测试目录检查未通过：');
    for (const err of skeletonErrors) {
      console.log(`  - ${err}`);
    }
  } else {
    console.log('✅ qa/reports/ 目录骨架完整');
  }

  if (!hasReport && skeletonErrors.length === 0) {
    console.log(
      opts.requirePass
        ? '❌ 当前尚未生成交付测试报告，门禁未通过（请先输入 /dc-ceshijiaofu 或 /dc-qa 运行交付测试）。'
        : 'ℹ️ 当前 qa/reports/ 下还没有交付测试报告，输入 /dc-ceshijiaofu 或 /dc-qa 即可生成首份报告。'
    );
  } else if (hasReport && inspection) {
    const structText = inspection.valid ? '结构完整' : '结构/结论异常';
    const conclusionText = inspection.conclusion || '未标注';
    const { P0, P1, P2 } = inspection.openDefects;
    console.log(
      `- [${reportRelPath}] ${structText} | 结论: ${conclusionText} | 未关闭缺陷: P0=${P0}, P1=${P1}, P2=${P2}`
    );
    for (const err of inspection.errors) {
      console.log(`    ! ${err}`);
    }
  }

  for (const err of passErrors) {
    console.log(`    ! ${err}`);
  }
  if (securityResult) {
    const secIcon = securityResult.ok ? '✅' : '❌';
    console.log(
      `${secIcon} security-gate: P0=${securityResult.p0Count || 0}, P1=${securityResult.p1Count || 0}`
    );
  }
  if (deployAuditResult) {
    const depIcon = deployAuditResult.ok ? '✅' : '❌';
    console.log(
      `${depIcon} deploy-gate: P0=${deployAuditResult.p0Count || 0}, P1=${deployAuditResult.p1Count || 0}${deployAuditResult.storageTrap ? ` (${deployAuditResult.storageTrap})` : ''}`
    );
  }

  process.exit(ok ? 0 : 1);
}

main();
