#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { expandEqualsArgs, normalizePathSlashes } from './lib/fs-git.mjs';

const EXTERNAL_SCRIPT_RE = /<script\b[^>]*\bsrc\s*=\s*(['"])\s*(?:https?:)?\/\/[^'"]+\1/gi;
const EXTERNAL_LINK_RE = /<link\b[^>]*\bhref\s*=\s*(['"])\s*(?:https?:)?\/\/[^'"]+\1/gi;
const EXTERNAL_CSS_IMPORT_RE = /@import\s+(?:url\(\s*)?(['"]?)\s*(?:https?:)?\/\/[^)'"\s]+\1\s*\)?/gi;

const LOREM_RE = /\blorem\s+ipsum\b|\bdolor\s+sit\s+amet\b|\bconsectetur\s+adipiscing\b/i;
const EMOJI_ONLY_BUTTON_RE = /<button\b[^>]*>\s*(?:[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D\s]+)\s*<\/button>/giu;
const PURPLE_BLUE_GRADIENT_RE =
  /(?:linear|radial)-gradient\([^)]*(?:#(?:6366f1|8b5cf6|a855f7|7c3aed|4f46e5|9333ea|6d28d9|5b21b6|3b82f6|2563eb|818cf8)|purple|violet|indigo|rebeccapurple)[^)]*\)/gi;

function printHelp() {
  console.log('用法: node .dev-coach/scripts/ui-lint.mjs [--file <prototype.html>] [--target <目录>] [--json] [--help]');
  console.log('检验 prototype.html 是否满足零外部 CDN、:root Design Token 契约及防 AI 味（Anti-AI-Slop）规范。');
  console.log('');
  console.log('选项:');
  console.log('  --file <path>    指定待校验的 HTML 原型文件路径（默认自动查找 specs/active/*/prototype.html）');
  console.log('  --target <dir>   指定项目根目录（默认当前目录）');
  console.log('  --json           以 JSON 格式输出检查结果');
  console.log('  --help, -h       显示帮助说明');
}

function parseCliArgs(argv) {
  const args = expandEqualsArgs(argv);
  const opts = {
    file: '',
    target: process.cwd(),
    json: false,
    help: false,
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--file') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--file 缺少 HTML 文件路径');
      }
      opts.file = next;
      i += 1;
    } else if (arg === '--target') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--target 缺少目标项目目录路径');
      }
      opts.target = path.resolve(next);
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else if (!opts.file) {
      opts.file = arg;
    } else {
      throw new Error(`不支持的多余参数: ${arg}`);
    }
  }
  return opts;
}

function discoverPrototypeFiles(targetDir) {
  const activeDir = path.join(targetDir, 'specs', 'active');
  if (!fs.existsSync(activeDir)) return [];
  const found = [];
  for (const entry of fs.readdirSync(activeDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(activeDir, entry.name, 'prototype.html');
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      found.push(candidate);
    }
  }
  return found;
}

function extractRootTokens(html) {
  const tokens = [];
  const rootRe = /:root\s*\{([\s\S]*?)\}/gi;
  let m;
  while ((m = rootRe.exec(html)) !== null) {
    const block = m[1];
    const propRe = /(--[A-Za-z0-9_-]+)\s*:\s*([^;}\r\n]+)/g;
    let p;
    while ((p = propRe.exec(block)) !== null) {
      tokens.push({ name: p[1], value: p[2].trim() });
    }
  }
  const names = tokens.map((t) => t.name.toLowerCase());
  const hasColor = names.some((n) => /(?:color|bg|surface|primary|secondary|accent|text|border|ink)/.test(n));
  const hasFont = names.some((n) => /(?:font|type|family|leading)/.test(n));
  const hasSpacing = names.some((n) => /(?:space|spacing|gap|pad|margin)/.test(n));
  const hasRadius = names.some((n) => /(?:radius|rounded)/.test(n));

  const missingCategories = [];
  if (!hasColor) missingCategories.push('color');
  if (!hasFont) missingCategories.push('font');
  if (!hasSpacing) missingCategories.push('spacing');
  if (!hasRadius) missingCategories.push('radius');

  return {
    hasRootBlock: /:root\s*\{[\s\S]*?\}/i.test(html),
    tokenCount: tokens.length,
    tokens: names,
    categories: { color: hasColor, font: hasFont, spacing: hasSpacing, radius: hasRadius },
    missingCategories,
  };
}

function hasRealInteractivity(html) {
  const scriptBlocks = [];
  const scriptRe = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = scriptRe.exec(html)) !== null) {
    if (m[1].trim()) scriptBlocks.push(m[1]);
  }
  const inlineJs = scriptBlocks.join('\n');
  const hasJsHandler =
    /\baddEventListener\s*\(/i.test(inlineJs) ||
    /\bon(?:click|submit|change|input)\s*=/i.test(html) ||
    /<form\b[^>]*>/i.test(html) && /<input\b/i.test(html);
  return hasJsHandler;
}

export function lintPrototypeHtml(filePath, targetDir) {
  const rel = normalizePathSlashes(path.relative(targetDir, filePath) || path.basename(filePath));
  const html = fs.readFileSync(filePath, 'utf8');
  const violations = [];

  if (!html.trim()) {
    violations.push({
      rule: 'UI-EMPTY',
      severity: 'error',
      file: rel,
      detail: 'prototype.html 内容为空',
    });
    return { ok: false, file: rel, tokens: null, violations };
  }

  // 1. Reject external CDN <script> / <link> / @import
  const externalRefs = [];
  for (const re of [EXTERNAL_SCRIPT_RE, EXTERNAL_LINK_RE, EXTERNAL_CSS_IMPORT_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(html)) !== null) {
      externalRefs.push(m[0].slice(0, 120));
    }
  }
  if (externalRefs.length > 0) {
    violations.push({
      rule: 'UI-NO-CDN',
      severity: 'error',
      file: rel,
      refs: externalRefs,
      detail: `禁止引入外部 HTTP/CDN 资源（共 ${externalRefs.length} 处，如 ${externalRefs[0]}），prototype.html 必须纯本地自包含运行。`,
    });
  }

  // 2. Require :root Design Tokens (color, font, spacing, radius)
  const tokenInfo = extractRootTokens(html);
  if (!tokenInfo.hasRootBlock || tokenInfo.tokenCount === 0) {
    violations.push({
      rule: 'UI-DESIGN-TOKENS',
      severity: 'error',
      file: rel,
      missingCategories: ['color', 'font', 'spacing', 'radius'],
      detail: '缺少 :root CSS Design Token 变量声明（需至少包含 color / font / spacing / radius 四类变量）。',
    });
  } else if (tokenInfo.missingCategories.length > 0) {
    violations.push({
      rule: 'UI-DESIGN-TOKENS',
      severity: 'error',
      file: rel,
      missingCategories: tokenInfo.missingCategories,
      detail: `:root Design Token 缺少以下类别变量: ${tokenInfo.missingCategories.join(', ')}。`,
    });
  }

  // 3. Anti-AI-Slop checks
  if (LOREM_RE.test(html)) {
    violations.push({
      rule: 'UI-ANTI-SLOP-LOREM',
      severity: 'error',
      file: rel,
      detail: '检测到 Lorem ipsum 假占位文案，请替换为贴合真实业务场景的中文或英文文案。',
    });
  }

  EMOJI_ONLY_BUTTON_RE.lastIndex = 0;
  const emojiButtons = [];
  let eb;
  while ((eb = EMOJI_ONLY_BUTTON_RE.exec(html)) !== null) {
    emojiButtons.push(eb[0]);
  }
  if (emojiButtons.length > 0) {
    violations.push({
      rule: 'UI-ANTI-SLOP-EMOJI-BTN',
      severity: 'error',
      file: rel,
      count: emojiButtons.length,
      detail: `检测到 ${emojiButtons.length} 个仅使用 Emoji 而无明确文字/无障碍标签的按钮，核心按钮须有清晰文字或 SVG 图标。`,
    });
  }

  const interactive = hasRealInteractivity(html);

  PURPLE_BLUE_GRADIENT_RE.lastIndex = 0;
  const gradients = html.match(PURPLE_BLUE_GRADIENT_RE) || [];
  if (gradients.length >= 2 || (gradients.length >= 1 && !interactive)) {
    violations.push({
      rule: 'UI-ANTI-SLOP-GRADIENT',
      severity: 'error',
      file: rel,
      gradientCount: gradients.length,
      interactive,
      detail: `检测到典型的 AI 模板紫蓝渐变堆砌 (${gradients.length} 处${interactive ? '' : '，且缺乏真实交互脚本'})，请采用克制的 :root 色彩体系与可交互控件。`,
    });
  }

  const kpiCardMatches = html.match(/<(?:div|section|article)\b[^>]*class\s*=\s*['"][^'"]*(?:kpi|stat|metric)[^'"]*['"]/gi) || [];
  const hasFakeContacts = /example@example\.com|123-456-7890|555-0199/i.test(html);
  if ((kpiCardMatches.length >= 3 && !interactive) || hasFakeContacts) {
    violations.push({
      rule: 'UI-ANTI-SLOP-FAKE-KPI',
      severity: 'error',
      file: rel,
      detail: hasFakeContacts
        ? '检测到明显假占位联系信息 (example@example.com / 123-456-7890)，请替换为真实业务示例数据。'
        : `检测到 ${kpiCardMatches.length} 个无真实交互脚本绑定的静态 KPI 装饰卡片，请补充真实筛选/交互逻辑或精简为业务核心视图。`,
    });
  }

  return {
    ok: violations.length === 0,
    file: rel,
    interactive,
    tokens: tokenInfo,
    violations,
  };
}

function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (!fs.existsSync(opts.target) || !fs.statSync(opts.target).isDirectory()) {
    const msg = `目标项目目录不存在或不是有效目录: ${opts.target}`;
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
    } else {
      console.error(`❌ ${msg}`);
    }
    process.exit(1);
  }

  let filesToLint = [];
  if (opts.file) {
    const resolved = path.isAbsolute(opts.file) ? opts.file : path.resolve(opts.target, opts.file);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      const msg = `未找到指定的 HTML 原型文件: ${opts.file}`;
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
      } else {
        console.error(`❌ ${msg}`);
      }
      process.exit(1);
    }
    filesToLint = [resolved];
  } else {
    filesToLint = discoverPrototypeFiles(opts.target);
    if (filesToLint.length === 0) {
      const msg = '未找到待检查的 prototype.html（请使用 --file <prototype.html> 指定）';
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: msg, files: [] }, null, 2));
      } else {
        console.error(`❌ ${msg}`);
      }
      process.exit(1);
    }
  }

  const reports = filesToLint.map((f) => lintPrototypeHtml(f, opts.target));
  const ok = reports.every((r) => r.ok);
  const totalViolations = reports.reduce((sum, r) => sum + r.violations.length, 0);

  const output =
    reports.length === 1
      ? {
          ok,
          file: reports[0].file,
          interactive: reports[0].interactive,
          tokens: reports[0].tokens,
          violations: reports[0].violations,
          reports,
        }
      : {
          ok,
          totalFiles: reports.length,
          totalViolations,
          violations: reports.flatMap((r) => r.violations),
          reports,
        };

  if (opts.json) {
    console.log(JSON.stringify(output, null, 2));
    process.exit(ok ? 0 : 1);
  }

  console.log('=== Dev Coach 原型视觉与防 AI 味门禁 (ui-lint) ===');
  for (const r of reports) {
    if (r.ok) {
      console.log(`✅ ${r.file} 通过（:root Tokens=${r.tokens.tokenCount}, 零外部 CDN, 零 AI 味违规）`);
    } else {
      console.log(`❌ ${r.file} 未通过（共 ${r.violations.length} 项违规）：`);
      for (const v of r.violations) {
        console.log(`   - [${v.rule}] ${v.detail}`);
      }
    }
  }
  process.exit(ok ? 0 : 1);
}

main();
