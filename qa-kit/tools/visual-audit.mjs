#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { execFileSync } from 'node:child_process';

const DEFAULT_VIEWPORTS = [
  { name: 'mobile', width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 900 },
];

const NAMED_COLORS = new Map([
  ['black', [0, 0, 0, 1]],
  ['white', [255, 255, 255, 1]],
  ['red', [255, 0, 0, 1]],
  ['green', [0, 128, 0, 1]],
  ['blue', [0, 0, 255, 1]],
  ['yellow', [255, 255, 0, 1]],
  ['cyan', [0, 255, 255, 1]],
  ['magenta', [255, 0, 255, 1]],
  ['gray', [128, 128, 128, 1]],
  ['grey', [128, 128, 128, 1]],
  ['silver', [192, 192, 192, 1]],
  ['darkgray', [169, 169, 169, 1]],
  ['darkgrey', [169, 169, 169, 1]],
  ['lightgray', [211, 211, 211, 1]],
  ['lightgrey', [211, 211, 211, 1]],
  ['dimgray', [105, 105, 105, 1]],
  ['dimgrey', [105, 105, 105, 1]],
  ['whitesmoke', [245, 245, 245, 1]],
  ['navy', [0, 0, 128, 1]],
  ['teal', [0, 128, 128, 1]],
  ['purple', [128, 0, 128, 1]],
  ['orange', [255, 165, 0, 1]],
  ['pink', [255, 192, 203, 1]],
  ['brown', [165, 42, 42, 1]],
  ['lime', [0, 255, 0, 1]],
  ['indigo', [75, 0, 130, 1]],
  ['violet', [238, 130, 238, 1]],
  ['rebeccapurple', [102, 51, 153, 1]],
  ['transparent', [0, 0, 0, 0]],
]);

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const INTERACTIVE_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea']);

function printHelp() {
  console.log(
    '用法: node .dev-coach/scripts/visual-audit.mjs [--url <url> | --html <file> | --mock-report <json>] [--viewports 375,768,1440] [--target <dir>] [--json] [--help]'
  );
  console.log(
    '视觉与响应式门禁 (PP-05)：检测 375x812 / 768x1024 / 1440x900 视口横向溢出、交互点击热区尺寸与 WCAG 文本对比度，并在 qa/reports/artifacts/ 输出验收报告与视口快照。'
  );
  console.log('');
  console.log('选项:');
  console.log('  --url <url>            指定待验收的本地或在线 HTTP(S) 页面 URL');
  console.log('  --html <file>          指定待验收的本地 HTML 文件（默认自动查找 specs/active/*/prototype.html）');
  console.log('  --viewports <list>     指定视口断点列表（默认 375,768,1440，支持 W 或 WxH）');
  console.log('  --mock-report <json>   读取结构化视口检测 JSON 夹具运行门禁评估');
  console.log('  --target <dir>         指定项目根目录（默认当前目录，产物写入 qa/reports/artifacts/）');
  console.log('  --no-playwright        禁用外部 Playwright/CDP 自动探测，仅使用离线 DOM/CSS 分析器');
  console.log('  --json                 以 JSON 格式输出结构化结果');
  console.log('  --help, -h             显示帮助说明');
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

function parseViewports(raw) {
  if (!raw || !String(raw).trim()) {
    return DEFAULT_VIEWPORTS.map((v) => ({ ...v }));
  }
  const items = String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (items.length === 0) {
    throw new Error('--viewports 不能为空');
  }
  const out = [];
  for (const item of items) {
    const m = /^(\d{2,4})(?:x(\d{2,4}))?$/i.exec(item);
    if (!m) {
      throw new Error(`无效的视口规格: ${item}（示例: 375,768,1440 或 375x812）`);
    }
    const width = Number.parseInt(m[1], 10);
    let height = m[2] ? Number.parseInt(m[2], 10) : 0;
    let name = `${width}`;
    if (!height) {
      if (width === 375) {
        height = 812;
        name = 'mobile';
      } else if (width === 768) {
        height = 1024;
        name = 'tablet';
      } else if (width === 1440) {
        height = 900;
        name = 'desktop';
      } else {
        height = width <= 480 ? 812 : width <= 1024 ? 1024 : 900;
      }
    } else {
      name = width === 375 ? 'mobile' : width === 768 ? 'tablet' : width === 1440 ? 'desktop' : `${width}x${height}`;
    }
    out.push({ name, width, height });
  }
  return out;
}

function parseCliArgs(argv) {
  const args = expandEqualsArgs(argv);
  const opts = {
    url: '',
    html: '',
    mockReport: '',
    viewportsRaw: '375,768,1440',
    target: process.cwd(),
    noPlaywright: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--no-playwright') {
      opts.noPlaywright = true;
    } else if (arg === '--url') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--url 缺少目标 URL');
      opts.url = next.trim();
      i += 1;
    } else if (arg === '--html') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--html 缺少 HTML 文件路径');
      opts.html = next.trim();
      i += 1;
    } else if (arg === '--mock-report') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--mock-report 缺少 JSON 文件路径');
      opts.mockReport = next.trim();
      i += 1;
    } else if (arg === '--viewports') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--viewports 缺少断点列表');
      opts.viewportsRaw = next.trim();
      i += 1;
    } else if (arg === '--target') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--target 缺少目标项目目录路径');
      opts.target = path.resolve(next);
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    } else if (!opts.html && !opts.url) {
      opts.html = arg.trim();
    } else {
      throw new Error(`不支持的位置参数: ${arg}`);
    }
  }

  opts.viewports = parseViewports(opts.viewportsRaw);
  return opts;
}

function fetchTextUrl(targetUrl, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      reject(new Error(`无效 URL: ${targetUrl}`));
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      reject(new Error(`仅支持 http/https URL: ${targetUrl}`));
      return;
    }
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(parsed, { timeout: timeoutMs }, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        res.resume();
        reject(new Error(`获取页面失败: ${targetUrl} (HTTP ${res.statusCode})`));
        return;
      }
      const chunks = [];
      let bytes = 0;
      res.on('data', (chunk) => {
        if (bytes < 4 * 1024 * 1024) {
          chunks.push(chunk);
          bytes += chunk.length;
        }
      });
      res.on('end', () => {
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error(`获取页面超时 (${timeoutMs}ms): ${targetUrl}`));
    });
    req.on('error', (err) => reject(err));
  });
}

function discoverDefaultHtml(targetDir) {
  const activeDir = path.join(targetDir, 'specs', 'active');
  if (!fs.existsSync(activeDir)) return '';
  try {
    const entries = fs
      .readdirSync(activeDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const d of entries) {
      const candidate = path.join(activeDir, d.name, 'prototype.html');
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
  } catch {
    return '';
  }
  return '';
}

function stripCssComments(css) {
  return String(css || '').replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseDeclarations(block) {
  const decls = {};
  const parts = String(block || '').split(';');
  for (const part of parts) {
    const colon = part.indexOf(':');
    if (colon <= 0) continue;
    const prop = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1).trim();
    if (prop && val) {
      decls[prop] = val;
    }
  }
  return decls;
}

function parseCssBlocks(rawCss) {
  const css = stripCssComments(rawCss);
  const rootVars = {};
  const baseRules = [];
  const mediaBlocks = [];

  let i = 0;
  const len = css.length;
  while (i < len) {
    while (i < len && /\s/.test(css[i])) i += 1;
    if (i >= len) break;

    const braceStart = css.indexOf('{', i);
    if (braceStart < 0) break;
    const header = css.slice(i, braceStart).trim();

    let depth = 1;
    let j = braceStart + 1;
    while (j < len && depth > 0) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') depth -= 1;
      j += 1;
    }
    const body = css.slice(braceStart + 1, j - 1);
    i = j;

    if (header.toLowerCase().startsWith('@media')) {
      const inner = parseCssBlocks(body);
      mediaBlocks.push({
        query: header.slice(6).trim(),
        rules: inner.baseRules,
        vars: inner.rootVars,
      });
      continue;
    }
    if (header.startsWith('@')) {
      continue;
    }

    const decls = parseDeclarations(body);
    if (header.split(',').some((s) => s.trim() === ':root')) {
      for (const [k, v] of Object.entries(decls)) {
        if (k.startsWith('--')) rootVars[k] = v;
      }
    }
    for (const sel of header.split(',')) {
      const trimmed = sel.trim();
      if (!trimmed) continue;
      baseRules.push({ selector: trimmed, decls });
      for (const [k, v] of Object.entries(decls)) {
        if (k.startsWith('--') && (trimmed === ':root' || trimmed === 'html' || trimmed === 'body' || trimmed === '*')) {
          rootVars[k] = v;
        }
      }
    }
  }

  return { rootVars, baseRules, mediaBlocks };
}

function mediaMatchesViewport(query, vpWidth) {
  const q = String(query || '').toLowerCase();
  const minMatches = [...q.matchAll(/\(\s*min-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)/g)];
  for (const m of minMatches) {
    if (vpWidth < Number.parseFloat(m[1])) return false;
  }
  const maxMatches = [...q.matchAll(/\(\s*max-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)/g)];
  for (const m of maxMatches) {
    if (vpWidth > Number.parseFloat(m[1])) return false;
  }
  return true;
}

function resolveCssVars(value, vars, depth = 0) {
  if (!value || depth > 5) return String(value || '').trim();
  const str = String(value).trim();
  return str.replace(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g, (_, varName, fallback) => {
    const resolved = vars[varName] !== undefined ? vars[varName] : fallback || '';
    return resolveCssVars(resolved, vars, depth + 1);
  });
}

function hslToRgb(h, s, l) {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hue < 60) [r1, g1, b1] = [c, x, 0];
  else if (hue < 120) [r1, g1, b1] = [x, c, 0];
  else if (hue < 180) [r1, g1, b1] = [0, c, x];
  else if (hue < 240) [r1, g1, b1] = [0, x, c];
  else if (hue < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

function parseColor(raw, vars = {}) {
  const resolved = resolveCssVars(raw, vars)
    .replace(/!important/gi, '')
    .trim()
    .toLowerCase();
  if (!resolved) return null;
  if (NAMED_COLORS.has(resolved)) {
    return NAMED_COLORS.get(resolved).slice();
  }
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(resolved);
  if (hexMatch) {
    const h = hexMatch[1];
    if (h.length === 3 || h.length === 4) {
      const r = Number.parseInt(h[0] + h[0], 16);
      const g = Number.parseInt(h[1] + h[1], 16);
      const b = Number.parseInt(h[2] + h[2], 16);
      const a = h.length === 4 ? Number.parseInt(h[3] + h[3], 16) / 255 : 1;
      return [r, g, b, a];
    }
    const r = Number.parseInt(h.slice(0, 2), 16);
    const g = Number.parseInt(h.slice(2, 4), 16);
    const b = Number.parseInt(h.slice(4, 6), 16);
    const a = h.length === 8 ? Number.parseInt(h.slice(6, 8), 16) / 255 : 1;
    return [r, g, b, a];
  }
  const rgbMatch = /^rgba?\(\s*([^)]+)\s*\)$/i.exec(resolved);
  if (rgbMatch) {
    const parts = rgbMatch[1].replace(/\//g, ',').split(/[\s,]+/).filter(Boolean);
    if (parts.length >= 3) {
      const toChan = (v) => (v.endsWith('%') ? Math.round((Number.parseFloat(v) / 100) * 255) : Number.parseFloat(v));
      const r = Math.max(0, Math.min(255, toChan(parts[0])));
      const g = Math.max(0, Math.min(255, toChan(parts[1])));
      const b = Math.max(0, Math.min(255, toChan(parts[2])));
      const a = parts[3] !== undefined ? Math.max(0, Math.min(1, Number.parseFloat(parts[3]))) : 1;
      if ([r, g, b, a].every((n) => Number.isFinite(n))) return [r, g, b, a];
    }
  }
  const hslMatch = /^hsla?\(\s*([^)]+)\s*\)$/i.exec(resolved);
  if (hslMatch) {
    const parts = hslMatch[1].replace(/\//g, ',').split(/[\s,]+/).filter(Boolean);
    if (parts.length >= 3) {
      const h = Number.parseFloat(parts[0]);
      const s = Number.parseFloat(parts[1]) / 100;
      const l = Number.parseFloat(parts[2]) / 100;
      const a = parts[3] !== undefined ? Math.max(0, Math.min(1, Number.parseFloat(parts[3]))) : 1;
      if ([h, s, l, a].every((n) => Number.isFinite(n))) {
        const [r, g, b] = hslToRgb(h, s, l);
        return [r, g, b, a];
      }
    }
  }
  return null;
}

function compositeOver(fg, bg) {
  const a = fg[3] ?? 1;
  if (a >= 0.999) return [fg[0], fg[1], fg[2], 1];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
    1,
  ];
}

function relativeLuminance(rgb) {
  const norm = [rgb[0], rgb[1], rgb[2]].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * norm[0] + 0.7152 * norm[1] + 0.0722 * norm[2];
}

function computeContrastRatio(fgRgba, bgRgba) {
  const bg = bgRgba[3] < 1 ? compositeOver(bgRgba, [255, 255, 255, 1]) : bgRgba;
  const fg = fgRgba[3] < 1 ? compositeOver(fgRgba, bg) : fgRgba;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function parseLengthPx(raw, vars, vpWidth, baseFontPx = 16) {
  if (raw === undefined || raw === null) return null;
  const str = resolveCssVars(raw, vars).replace(/!important/gi, '').trim().toLowerCase();
  if (!str || str === 'auto' || str === 'none' || str === 'fit-content' || str === 'max-content' || str === 'min-content') {
    return null;
  }
  const pxMatch = /^(-?\d+(?:\.\d+)?)px$/.exec(str);
  if (pxMatch) return Number.parseFloat(pxMatch[1]);
  const vwMatch = /^(-?\d+(?:\.\d+)?)vw$/.exec(str);
  if (vwMatch) return (Number.parseFloat(vwMatch[1]) / 100) * vpWidth;
  const remMatch = /^(-?\d+(?:\.\d+)?)rem$/.exec(str);
  if (remMatch) return Number.parseFloat(remMatch[1]) * 16;
  const emMatch = /^(-?\d+(?:\.\d+)?)em$/.exec(str);
  if (emMatch) return Number.parseFloat(emMatch[1]) * baseFontPx;
  const ptMatch = /^(-?\d+(?:\.\d+)?)pt$/.exec(str);
  if (ptMatch) return Number.parseFloat(ptMatch[1]) * (96 / 72);
  const pctMatch = /^(-?\d+(?:\.\d+)?)%$/.exec(str);
  if (pctMatch) return (Number.parseFloat(pctMatch[1]) / 100) * vpWidth;
  if (/^\d+(?:\.\d+)?$/.test(str)) return Number.parseFloat(str);
  return null;
}

function parsePaddingBox(decls, vars, vpWidth, fontPx) {
  let top = 0;
  let right = 0;
  let bottom = 0;
  let left = 0;
  if (decls.padding) {
    const tokens = resolveCssVars(decls.padding, vars).trim().split(/\s+/);
    const vals = tokens.map((t) => parseLengthPx(t, vars, vpWidth, fontPx) ?? 0);
    if (vals.length === 1) {
      top = right = bottom = left = vals[0];
    } else if (vals.length === 2) {
      top = bottom = vals[0];
      right = left = vals[1];
    } else if (vals.length === 3) {
      top = vals[0];
      right = left = vals[1];
      bottom = vals[2];
    } else if (vals.length >= 4) {
      [top, right, bottom, left] = vals;
    }
  }
  if (decls['padding-top']) top = parseLengthPx(decls['padding-top'], vars, vpWidth, fontPx) ?? top;
  if (decls['padding-right']) right = parseLengthPx(decls['padding-right'], vars, vpWidth, fontPx) ?? right;
  if (decls['padding-bottom']) bottom = parseLengthPx(decls['padding-bottom'], vars, vpWidth, fontPx) ?? bottom;
  if (decls['padding-left']) left = parseLengthPx(decls['padding-left'], vars, vpWidth, fontPx) ?? left;
  return {
    top,
    right,
    bottom,
    left,
    hasExplicitPadding: Boolean(
      decls.padding || decls['padding-top'] || decls['padding-right'] || decls['padding-bottom'] || decls['padding-left']
    ),
  };
}

function parseHtmlAttributes(attrText) {
  const attrs = {};
  const attrRe = /([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = attrRe.exec(attrText)) !== null) {
    const name = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[name] = val;
  }
  return attrs;
}

function selectorMatchesElement(selector, el) {
  const parts = String(selector || '').trim().split(/\s+/);
  const last = parts[parts.length - 1];
  if (!last || last.startsWith(':')) return false;
  if (last === '*') return true;

  // Strip pseudo-classes like :hover, :focus, :disabled for static matching; skip :hover/:active/:focus-visible
  if (/:(?:hover|active|focus|focus-visible|before|after|placeholder)/i.test(last)) {
    return false;
  }
  const clean = last.replace(/:[A-Za-z0-9_-]+(?:\([^)]*\))?/g, '');
  if (!clean) return false;

  const attrMatch = clean.match(/\[([A-Za-z0-9_-]+)(?:=["']?([^"'\]]+)["']?)?\]/g);
  let core = clean.replace(/\[[^\]]+\]/g, '');

  let reqTag = null;
  let reqId = null;
  const reqClasses = [];

  const idMatch = /#([A-Za-z0-9_-]+)/.exec(core);
  if (idMatch) {
    reqId = idMatch[1];
    core = core.replace(/#[A-Za-z0-9_-]+/, '');
  }
  const clsMatches = [...core.matchAll(/\.([A-Za-z0-9_-]+)/g)];
  for (const cm of clsMatches) {
    reqClasses.push(cm[1]);
  }
  core = core.replace(/\.[A-Za-z0-9_-]+/g, '');
  if (core && core !== '*') {
    reqTag = core.toLowerCase();
  }

  if (reqTag && el.tag !== reqTag) return false;
  if (reqId && el.id !== reqId) return false;
  for (const cls of reqClasses) {
    if (!el.classes.has(cls)) return false;
  }
  if (attrMatch) {
    for (const am of attrMatch) {
      const m = /^\[([A-Za-z0-9_-]+)(?:=["']?([^"'\]]+)["']?)?\]$/.exec(am);
      if (!m) continue;
      const aName = m[1].toLowerCase();
      const aVal = m[2];
      if (!(aName in el.attrs)) return false;
      if (aVal !== undefined && el.attrs[aName] !== aVal) return false;
    }
  }
  return Boolean(reqTag || reqId || reqClasses.length > 0 || attrMatch);
}

function tokenizeHtmlElements(html) {
  const cleaned = String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  const elements = [];
  const stack = [];
  const tagRe = /<\/?([A-Za-z][A-Za-z0-9-]*)([^>]*)>|([^<]+)/g;
  let m;
  let seq = 0;
  while ((m = tagRe.exec(cleaned)) !== null) {
    if (m[3] !== undefined) {
      const txt = m[3].replace(/\s+/g, ' ').trim();
      if (txt && stack.length > 0) {
        const top = stack[stack.length - 1];
        top.text = top.text ? `${top.text} ${txt}` : txt;
      }
      continue;
    }
    const isClosing = m[0].startsWith('</');
    const tag = m[1].toLowerCase();
    if (isClosing) {
      for (let k = stack.length - 1; k >= 0; k -= 1) {
        if (stack[k].tag === tag) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const attrText = m[2] || '';
    const selfClosing = attrText.trim().endsWith('/') || VOID_TAGS.has(tag);
    const attrs = parseHtmlAttributes(attrText);
    const classes = new Set(String(attrs.class || '').split(/\s+/).filter(Boolean));
    const el = {
      index: seq,
      tag,
      id: attrs.id || '',
      classes,
      attrs,
      inlineStyle: attrs.style ? parseDeclarations(attrs.style) : {},
      text: attrs.value || attrs['aria-label'] || '',
      parentIndex: stack.length > 0 ? stack[stack.length - 1].index : -1,
    };
    seq += 1;
    elements.push(el);
    if (!selfClosing) {
      stack.push(el);
    }
  }
  return elements;
}

function buildElementSelector(el) {
  let s = el.tag;
  if (el.id) s += `#${el.id}`;
  else if (el.classes.size > 0) s += `.${[...el.classes].slice(0, 2).join('.')}`;
  return s;
}

function extractCssFromHtml(html, baseFilePath = '') {
  const blocks = [];
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let m;
  while ((m = styleRe.exec(html)) !== null) {
    if (m[1]) blocks.push(m[1]);
  }
  if (baseFilePath) {
    const dir = path.dirname(baseFilePath);
    const linkRe = /<link\b[^>]*rel\s*=\s*['"]stylesheet['"][^>]*href\s*=\s*['"]([^'"]+)['"][^>]*>/gi;
    let lm;
    while ((lm = linkRe.exec(html)) !== null) {
      const href = lm[1].trim();
      if (!href || /^(?:https?:)?\/\//i.test(href)) continue;
      const cssFile = path.resolve(dir, href);
      if (fs.existsSync(cssFile) && fs.statSync(cssFile).isFile()) {
        try {
          blocks.push(fs.readFileSync(cssFile, 'utf8'));
        } catch {
          // ignore unreadable linked css
        }
      }
    }
  }
  return parseCssBlocks(blocks.join('\n'));
}

function computeElementDeclarations(el, rules) {
  const decls = {};
  for (const r of rules) {
    if (selectorMatchesElement(r.selector, el)) {
      Object.assign(decls, r.decls);
    }
  }
  Object.assign(decls, el.inlineStyle);
  return decls;
}

function analyzeHtmlAtViewport(html, cssAst, elements, viewport) {
  const vpVars = { ...cssAst.rootVars };
  const activeRules = [...cssAst.baseRules];
  for (const mb of cssAst.mediaBlocks) {
    if (mediaMatchesViewport(mb.query, viewport.width)) {
      Object.assign(vpVars, mb.vars);
      activeRules.push(...mb.rules);
    }
  }

  const declMap = new Map();
  const bgStackMap = new Map();
  const fgMap = new Map();
  const fontPxMap = new Map();

  const defaultBg = [255, 255, 255, 1];
  const defaultFg = [0, 0, 0, 1];

  let rootClipsOverflowX = false;
  let maxContentWidth = viewport.width;
  const overflowCulprits = [];
  const hitTargets = [];
  const contrastChecks = [];

  for (const el of elements) {
    const decls = computeElementDeclarations(el, activeRules);
    declMap.set(el.index, decls);

    const parentFont = el.parentIndex >= 0 ? fontPxMap.get(el.parentIndex) || 16 : 16;
    const rawFontSize = decls['font-size'];
    let fontPx = parseLengthPx(rawFontSize, vpVars, viewport.width, parentFont);
    if (!fontPx) {
      if (el.tag === 'h1') fontPx = 32;
      else if (el.tag === 'h2') fontPx = 24;
      else if (el.tag === 'h3') fontPx = 18.72;
      else fontPx = parentFont;
    }
    fontPxMap.set(el.index, fontPx);

    const parentBg = el.parentIndex >= 0 ? bgStackMap.get(el.parentIndex) || defaultBg : defaultBg;
    let ownBg = null;
    if (decls['background-color']) {
      ownBg = parseColor(decls['background-color'], vpVars);
    } else if (decls.background && !/gradient|url\(/i.test(decls.background)) {
      ownBg = parseColor(decls.background.split(/\s+/)[0], vpVars);
    }
    const effectiveBg = ownBg && ownBg[3] > 0 ? compositeOver(ownBg, parentBg) : parentBg;
    bgStackMap.set(el.index, effectiveBg);

    const parentFg = el.parentIndex >= 0 ? fgMap.get(el.parentIndex) || defaultFg : defaultFg;
    const ownFg = decls.color ? parseColor(decls.color, vpVars) : null;
    const effectiveFg = ownFg || parentFg;
    fgMap.set(el.index, effectiveFg);

    if (el.tag === 'html' || el.tag === 'body') {
      const ovx = (decls['overflow-x'] || decls.overflow || '').toLowerCase();
      if (ovx.includes('hidden') || ovx.includes('clip')) {
        rootClipsOverflowX = true;
      }
    }

    // 1. Check horizontal overflow for element
    const elOverflowX = (decls['overflow-x'] || decls.overflow || '').toLowerCase();
    const elClips = elOverflowX.includes('hidden') || elOverflowX.includes('auto') || elOverflowX.includes('scroll') || elOverflowX.includes('clip');
    const maxW = parseLengthPx(decls['max-width'], vpVars, viewport.width, fontPx);
    const minW = parseLengthPx(decls['min-width'], vpVars, viewport.width, fontPx);
    const rawW = parseLengthPx(decls.width, vpVars, viewport.width, fontPx);
    const attrW = el.attrs.width && /^\d+(?:\.\d+)?$/.test(el.attrs.width.trim())
      ? Number.parseFloat(el.attrs.width.trim())
      : null;

    let effectiveW = rawW ?? attrW ?? 0;
    if (minW !== null && minW > effectiveW) effectiveW = minW;
    if (maxW !== null && effectiveW > maxW) effectiveW = maxW;

    const leftOffset = parseLengthPx(decls.left, vpVars, viewport.width, fontPx) || 0;
    const rightSpan = leftOffset > 0 && effectiveW > 0 ? leftOffset + effectiveW : effectiveW;

    if (!elClips && !rootClipsOverflowX && rightSpan > viewport.width + 1) {
      if (rightSpan > maxContentWidth) maxContentWidth = Math.ceil(rightSpan);
      overflowCulprits.push({
        selector: buildElementSelector(el),
        width: Math.ceil(rightSpan),
        viewportWidth: viewport.width,
      });
    }

    if (
      !elClips &&
      !rootClipsOverflowX &&
      (decls['white-space'] || '').toLowerCase() === 'nowrap' &&
      el.text &&
      el.text.length * fontPx * 0.6 > viewport.width
    ) {
      const estW = Math.ceil(el.text.length * fontPx * 0.62);
      if (estW > maxContentWidth) maxContentWidth = estW;
      overflowCulprits.push({
        selector: buildElementSelector(el),
        width: estW,
        viewportWidth: viewport.width,
        reason: 'white-space: nowrap 导致文本横向撑破视口',
      });
    }

    // 2. Check interactive hit-target dimensions
    const isInteractive =
      (INTERACTIVE_TAGS.has(el.tag) && !(el.tag === 'input' && (el.attrs.type || '').toLowerCase() === 'hidden')) ||
      (el.attrs.role || '').toLowerCase() === 'button' ||
      'onclick' in el.attrs;

    if (isInteractive && (decls.display || '').toLowerCase() !== 'none') {
      const pad = parsePaddingBox(decls, vpVars, viewport.width, fontPx);
      const explicitW = parseLengthPx(decls.width, vpVars, viewport.width, fontPx);
      const explicitMinW = parseLengthPx(decls['min-width'], vpVars, viewport.width, fontPx);
      const explicitH = parseLengthPx(decls.height, vpVars, viewport.width, fontPx);
      const explicitMinH = parseLengthPx(decls['min-height'], vpVars, viewport.width, fontPx);

      const hasAnySizeRule = Boolean(
        explicitW !== null ||
          explicitMinW !== null ||
          explicitH !== null ||
          explicitMinH !== null ||
          pad.hasExplicitPadding ||
          decls['font-size']
      );

      if (hasAnySizeRule) {
        const textLen = Math.max(1, (el.text || '').length);
        const estContentW = Math.max(fontPx, textLen * fontPx * 0.62);
        const estContentH = fontPx * 1.25;
        const boxW = Math.round(Math.max(explicitW ?? 0, explicitMinW ?? 0) || estContentW + pad.left + pad.right);
        const boxH = Math.round(Math.max(explicitH ?? 0, explicitMinH ?? 0) || estContentH + pad.top + pad.bottom);

        hitTargets.push({
          selector: buildElementSelector(el),
          text: (el.text || '').slice(0, 40),
          width: boxW,
          height: boxH,
        });
      }
    }

    // 3. Check WCAG contrast ratio on visible text elements
    if (
      el.text &&
      el.tag !== 'head' &&
      el.tag !== 'title' &&
      el.tag !== 'meta' &&
      (decls.display || '').toLowerCase() !== 'none' &&
      (ownFg !== null || (ownBg !== null && ownBg[3] > 0))
    ) {
      const fwRaw = String(decls['font-weight'] || '').toLowerCase();
      const fwNum = fwRaw === 'bold' || fwRaw === 'bolder' ? 700 : Number.parseInt(fwRaw, 10) || (el.tag.startsWith('h') ? 700 : 400);
      const isLargeText = fontPx >= 24 || (fontPx >= 18.66 && fwNum >= 700);
      const ratio = Number(computeContrastRatio(effectiveFg, effectiveBg).toFixed(2));
      contrastChecks.push({
        selector: buildElementSelector(el),
        text: el.text.slice(0, 40),
        fg: `rgba(${Math.round(effectiveFg[0])},${Math.round(effectiveFg[1])},${Math.round(effectiveFg[2])},${effectiveFg[3]})`,
        bg: `rgba(${Math.round(effectiveBg[0])},${Math.round(effectiveBg[1])},${Math.round(effectiveBg[2])},${effectiveBg[3]})`,
        fontSizePx: Number(fontPx.toFixed(1)),
        isLargeText,
        ratio,
        requiredRatio: isLargeText ? 3.0 : 4.5,
      });
    }
  }

  return {
    name: viewport.name,
    width: viewport.width,
    height: viewport.height,
    scrollWidth: maxContentWidth,
    innerWidth: viewport.width,
    overflowCulprits,
    hitTargets,
    contrastChecks,
  };
}

function evaluateViewportReports(viewportReports, sourceLabel) {
  const findings = [];
  const advisories = [];
  const evaluatedViewports = [];

  for (const vp of viewportReports) {
    const innerWidth = Number.isFinite(vp.innerWidth) ? vp.innerWidth : vp.width;
    const scrollWidth = Number.isFinite(vp.scrollWidth) ? vp.scrollWidth : innerWidth;
    const hasOverflow = scrollWidth > innerWidth;

    if (hasOverflow) {
      const culpritText = Array.isArray(vp.overflowCulprits) && vp.overflowCulprits.length > 0
        ? `（越界元素: ${vp.overflowCulprits.slice(0, 3).map((c) => `${c.selector}:${c.width}px`).join(', ')}）`
        : '';
      findings.push({
        rule: 'VIS-OVERFLOW',
        severity: 'P0',
        viewport: `${vp.width}x${vp.height}`,
        scrollWidth,
        innerWidth,
        title: `视口 ${vp.width}x${vp.height} 存在横向溢出 (scrollWidth=${scrollWidth} > innerWidth=${innerWidth})`,
        detail: `在 ${vp.width}x${vp.height} (${vp.name || 'custom'}) 断点下页面横向撑破视口 ${scrollWidth - innerWidth}px${culpritText}。`,
        recommendation: '检查固定宽度/min-width/nowrap 元素，改用 max-width: 100%、响应式布局或 @media 断点适配。',
      });
    }

    const hitWarnings = [];
    const hitAdvisories = [];
    for (const ht of Array.isArray(vp.hitTargets) ? vp.hitTargets : []) {
      const w = Number(ht.width);
      const h = Number(ht.height);
      if (!Number.isFinite(w) || !Number.isFinite(h)) continue;
      if (w < 32 || h < 32) {
        const item = {
          rule: 'VIS-HIT-TARGET',
          severity: 'P1',
          viewport: `${vp.width}x${vp.height}`,
          selector: ht.selector || 'interactive',
          width: w,
          height: h,
          title: `交互热区过小 (< 32px): ${ht.selector || 'button'} (${w}x${h}px @ ${vp.width}px)`,
          detail: `元素 ${ht.selector || 'interactive'} 在 ${vp.width}px 视口下的可点击区域仅 ${w}x${h}px（推荐 >= 44x44px，低于 32px 易误触）。`,
          recommendation: '增大按钮/链接的 padding 或设置 min-width: 44px; min-height: 44px。',
        };
        hitWarnings.push(item);
        findings.push(item);
      } else if (w < 44 || h < 44) {
        const adv = {
          rule: 'VIS-HIT-TARGET-ADVISORY',
          severity: 'P2',
          viewport: `${vp.width}x${vp.height}`,
          selector: ht.selector || 'interactive',
          width: w,
          height: h,
          detail: `元素 ${ht.selector || 'interactive'} 尺寸为 ${w}x${h}px，建议提升至 >= 44x44px。`,
        };
        hitAdvisories.push(adv);
        advisories.push(adv);
      }
    }

    const contrastFailures = [];
    for (const cc of Array.isArray(vp.contrastChecks) ? vp.contrastChecks : []) {
      let ratio = Number(cc.ratio);
      if (!Number.isFinite(ratio) && cc.fg && cc.bg) {
        const fg = parseColor(cc.fg);
        const bg = parseColor(cc.bg);
        if (fg && bg) {
          ratio = Number(computeContrastRatio(fg, bg).toFixed(2));
        }
      }
      if (!Number.isFinite(ratio)) continue;
      const isLarge = Boolean(cc.isLargeText);
      const required = Number.isFinite(cc.requiredRatio) ? cc.requiredRatio : (isLarge ? 3.0 : 4.5);
      if (ratio < required) {
        const item = {
          rule: 'VIS-CONTRAST',
          severity: 'P0',
          viewport: `${vp.width}x${vp.height}`,
          selector: cc.selector || 'text',
          ratio,
          requiredRatio: required,
          isLargeText: isLarge,
          title: `WCAG 文本对比度不达标 (${ratio}:1 < ${required}:1): ${cc.selector || 'text'}`,
          detail: `元素 ${cc.selector || 'text'} 在 ${vp.width}x${vp.height} 下对比度为 ${ratio}:1（${isLarge ? '大字号' : '常规正文'}最低要求 ${required}:1）。`,
          recommendation: '加深文字颜色或提升背景明度差，确保常规正文 >= 4.5:1、大字号 >= 3.0:1。',
        };
        contrastFailures.push(item);
        findings.push(item);
      }
    }

    evaluatedViewports.push({
      name: vp.name || `${vp.width}x${vp.height}`,
      width: vp.width,
      height: vp.height,
      scrollWidth,
      innerWidth,
      horizontalOverflow: hasOverflow,
      hitTargetCount: Array.isArray(vp.hitTargets) ? vp.hitTargets.length : 0,
      hitTargetWarnings: hitWarnings.length,
      hitTargetAdvisories: hitAdvisories.length,
      contrastCheckCount: Array.isArray(vp.contrastChecks) ? vp.contrastChecks.length : 0,
      contrastFailures: contrastFailures.length,
      screenshotArtifact: vp.screenshotArtifact || null,
    });
  }

  const p0Count = findings.filter((f) => f.severity === 'P0').length;
  const p1Count = findings.filter((f) => f.severity === 'P1').length;
  const defectLines = findings.map(
    (f) => `- [ ] [${f.severity}] VIS-${String(findings.indexOf(f) + 1).padStart(3, '0')} (${f.rule}) ${f.title} [${f.viewport}]`
  );

  return {
    ok: p0Count === 0,
    source: sourceLabel,
    p0Count,
    p1Count,
    totalFindings: findings.length,
    viewports: evaluatedViewports,
    findings,
    advisories,
    defectLines,
  };
}

function renderViewportSvgArtifact(vpReport, vpFindings) {
  const statusColor = vpFindings.some((f) => f.severity === 'P0')
    ? '#dc2626'
    : vpFindings.some((f) => f.severity === 'P1')
      ? '#d97706'
      : '#16a34a';
  const statusText = vpFindings.some((f) => f.severity === 'P0')
    ? 'FAIL (P0)'
    : vpFindings.some((f) => f.severity === 'P1')
      ? 'WARN (P1)'
      : 'PASS';
  const esc = (s) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="220" viewBox="0 0 480 220">`,
    `  <rect width="480" height="220" rx="10" fill="#f8fafc" stroke="#cbd5e1" />`,
    `  <rect x="16" y="16" width="448" height="36" rx="6" fill="#ffffff" stroke="#e2e8f0" />`,
    `  <text x="28" y="39" font-family="sans-serif" font-size="14" font-weight="700" fill="#0f172a">Visual Audit · ${esc(vpReport.width)}x${esc(vpReport.height)} (${esc(vpReport.name)})</text>`,
    `  <rect x="372" y="23" width="80" height="22" rx="11" fill="${statusColor}" />`,
    `  <text x="412" y="38" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="700" fill="#ffffff">${statusText}</text>`,
    `  <text x="24" y="80" font-family="sans-serif" font-size="12" fill="#334155">scrollWidth: ${vpReport.scrollWidth}px / innerWidth: ${vpReport.innerWidth}px (${vpReport.horizontalOverflow ? 'OVERFLOW' : 'OK'})</text>`,
    `  <text x="24" y="104" font-family="sans-serif" font-size="12" fill="#334155">Hit targets checked: ${vpReport.hitTargetCount} (warnings &lt;32px: ${vpReport.hitTargetWarnings})</text>`,
    `  <text x="24" y="128" font-family="sans-serif" font-size="12" fill="#334155">WCAG contrast checks: ${vpReport.contrastCheckCount} (failures: ${vpReport.contrastFailures})</text>`,
    `  <text x="24" y="162" font-family="sans-serif" font-size="11" fill="#64748b">${esc(vpFindings[0] ? vpFindings[0].title : 'No layout, hit-target, or contrast violations detected.')}</text>`,
    `</svg>`,
  ].join('\n');
}

function writeArtifacts(targetDir, auditResult) {
  const artifactsDir = path.join(targetDir, 'qa', 'reports', 'artifacts');
  fs.mkdirSync(artifactsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const createdFiles = [];

  for (const vp of auditResult.viewports) {
    const vpKey = `${vp.width}x${vp.height}`;
    const vpFindings = auditResult.findings.filter((f) => f.viewport === vpKey);
    const svgName = `visual-audit-${vpKey}.svg`;
    const svgPath = path.join(artifactsDir, svgName);
    fs.writeFileSync(svgPath, renderViewportSvgArtifact(vp, vpFindings), 'utf8');
    const relSvg = path.relative(targetDir, svgPath).replace(/\\/g, '/');
    vp.snapshotArtifact = relSvg;
    createdFiles.push(relSvg);
  }

  const latestPath = path.join(artifactsDir, 'visual-audit-latest.json');
  const stampedPath = path.join(artifactsDir, `visual-audit-${stamp}.json`);
  const payload = JSON.stringify(auditResult, null, 2);
  fs.writeFileSync(latestPath, payload, 'utf8');
  fs.writeFileSync(stampedPath, payload, 'utf8');
  createdFiles.push(
    path.relative(targetDir, latestPath).replace(/\\/g, '/'),
    path.relative(targetDir, stampedPath).replace(/\\/g, '/')
  );

  return {
    artifactsDir: path.relative(targetDir, artifactsDir).replace(/\\/g, '/'),
    latestReport: path.relative(targetDir, latestPath).replace(/\\/g, '/'),
    files: createdFiles,
  };
}

function detectExternalPlaywright(targetDir) {
  const candidate = path.join(targetDir, 'node_modules', 'playwright');
  const coreCandidate = path.join(targetDir, 'node_modules', 'playwright-core');
  if (fs.existsSync(candidate)) return { available: true, pkgPath: candidate };
  if (fs.existsSync(coreCandidate)) return { available: true, pkgPath: coreCandidate };
  return { available: false, pkgPath: '' };
}

function tryPlaywrightAudit({ pkgPath, targetUrlOrFile, viewports, artifactsDir, targetDir }) {
  try {
    const probeScript = [
      "import { pathToFileURL } from 'node:url';",
      'const modUrl = pathToFileURL(process.env.PW_PKG_INDEX).href;',
      'const pw = await import(modUrl);',
      'const chromium = pw.chromium || (pw.default && pw.default.chromium);',
      'if (!chromium) process.exit(2);',
      'const browser = await chromium.launch({ headless: true });',
      'const viewports = JSON.parse(process.env.PW_VIEWPORTS);',
      'const out = [];',
      'try {',
      '  for (const vp of viewports) {',
      '    const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });',
      '    await page.goto(process.env.PW_TARGET_URL, { waitUntil: "load", timeout: 10000 });',
      '    const metrics = await page.evaluate(() => {',
      '      const hitTargets = [];',
      '      for (const el of document.querySelectorAll("button,a[href],input:not([type=hidden]),select,textarea,[role=button]")) {',
      '        const r = el.getBoundingClientRect();',
      '        if (r.width === 0 && r.height === 0) continue;',
      '        hitTargets.push({ selector: el.tagName.toLowerCase() + (el.id ? "#" + el.id : ""), width: Math.round(r.width), height: Math.round(r.height) });',
      '      }',
      '      return { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, hitTargets };',
      '    });',
      '    const shotPath = process.env.PW_ARTIFACTS_DIR + "/visual-audit-" + vp.width + "x" + vp.height + ".png";',
      '    await page.screenshot({ path: shotPath, fullPage: true });',
      '    out.push({ ...vp, ...metrics, screenshotArtifact: shotPath });',
      '    await page.close();',
      '  }',
      '} finally { await browser.close(); }',
      'console.log(JSON.stringify(out));',
    ].join('\n');

    const indexPath = fs.existsSync(path.join(pkgPath, 'index.mjs'))
      ? path.join(pkgPath, 'index.mjs')
      : path.join(pkgPath, 'index.js');
    if (!fs.existsSync(indexPath)) return null;

    fs.mkdirSync(artifactsDir, { recursive: true });
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', probeScript], {
      cwd: targetDir,
      encoding: 'utf8',
      timeout: 30000,
      env: {
        ...process.env,
        PW_PKG_INDEX: indexPath,
        PW_VIEWPORTS: JSON.stringify(viewports),
        PW_TARGET_URL: targetUrlOrFile,
        PW_ARTIFACTS_DIR: artifactsDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const parsed = JSON.parse(stdout || '[]');
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

async function main() {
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
    if (opts.json) console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
    else console.error(`❌ ${msg}`);
    process.exit(1);
  }

  let engine = 'offline-dom-analyzer';
  let viewportReports = [];
  let sourceLabel = '';

  try {
    if (opts.mockReport) {
      const mockPath = path.isAbsolute(opts.mockReport)
        ? opts.mockReport
        : path.resolve(opts.target, opts.mockReport);
      if (!fs.existsSync(mockPath) || !fs.statSync(mockPath).isFile()) {
        throw new Error(`未找到 --mock-report 文件: ${opts.mockReport}`);
      }
      const mockData = JSON.parse(fs.readFileSync(mockPath, 'utf8').replace(/^\uFEFF/, ''));
      engine = 'mock-report';
      sourceLabel = path.relative(opts.target, mockPath).replace(/\\/g, '/') || path.basename(mockPath);
      const rawVps = Array.isArray(mockData.viewports) ? mockData.viewports : [];
      if (rawVps.length > 0) {
        viewportReports = rawVps.map((vp) => ({
          name: vp.name || `${vp.width}x${vp.height || 900}`,
          width: vp.width,
          height: vp.height || (vp.width === 375 ? 812 : vp.width === 768 ? 1024 : 900),
          scrollWidth: vp.scrollWidth ?? vp.width,
          innerWidth: vp.innerWidth ?? vp.width,
          overflowCulprits: vp.overflowCulprits || [],
          hitTargets: vp.hitTargets || mockData.hitTargets || [],
          contrastChecks: vp.contrastChecks || mockData.contrastChecks || [],
        }));
      } else {
        viewportReports = opts.viewports.map((vp) => ({
          ...vp,
          scrollWidth: mockData.scrollWidth ?? vp.width,
          innerWidth: mockData.innerWidth ?? vp.width,
          overflowCulprits: mockData.overflowCulprits || [],
          hitTargets: mockData.hitTargets || [],
          contrastChecks: mockData.contrastChecks || [],
        }));
      }
    } else {
      let html = '';
      let htmlBaseFile = '';
      let pwTarget = '';

      if (opts.url) {
        sourceLabel = opts.url;
        pwTarget = opts.url;
        html = await fetchTextUrl(opts.url);
      } else {
        const htmlFile = opts.html
          ? (path.isAbsolute(opts.html) ? opts.html : path.resolve(opts.target, opts.html))
          : discoverDefaultHtml(opts.target);
        if (!htmlFile || !fs.existsSync(htmlFile) || !fs.statSync(htmlFile).isFile()) {
          throw new Error(
            opts.html
              ? `未找到 HTML 文件: ${opts.html}`
              : '未找到待验收页面（请指定 --url <url>、--html <file> 或 --mock-report <json>）'
          );
        }
        htmlBaseFile = htmlFile;
        sourceLabel = path.relative(opts.target, htmlFile).replace(/\\/g, '/') || path.basename(htmlFile);
        pwTarget = `file://${htmlFile.replace(/\\/g, '/')}`;
        html = fs.readFileSync(htmlFile, 'utf8');
      }

      const cssAst = extractCssFromHtml(html, htmlBaseFile);
      const elements = tokenizeHtmlElements(html);
      viewportReports = opts.viewports.map((vp) => analyzeHtmlAtViewport(html, cssAst, elements, vp));

      if (!opts.noPlaywright) {
        const pwInfo = detectExternalPlaywright(opts.target);
        if (pwInfo.available) {
          const artifactsDir = path.join(opts.target, 'qa', 'reports', 'artifacts');
          const pwResults = tryPlaywrightAudit({
            pkgPath: pwInfo.pkgPath,
            targetUrlOrFile: pwTarget,
            viewports: opts.viewports,
            artifactsDir,
            targetDir: opts.target,
          });
          if (pwResults) {
            engine = 'playwright+offline-dom';
            for (const pwVp of pwResults) {
              const targetVp = viewportReports.find((v) => v.width === pwVp.width && v.height === pwVp.height);
              if (targetVp) {
                targetVp.scrollWidth = pwVp.scrollWidth;
                targetVp.innerWidth = pwVp.innerWidth;
                if (Array.isArray(pwVp.hitTargets) && pwVp.hitTargets.length > 0) {
                  targetVp.hitTargets = pwVp.hitTargets;
                }
                if (pwVp.screenshotArtifact) {
                  targetVp.screenshotArtifact = path.relative(opts.target, pwVp.screenshotArtifact).replace(/\\/g, '/');
                }
              }
            }
          }
        }
      }
    }
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
    } else {
      console.error(`❌ ${msg}`);
    }
    process.exit(1);
  }

  const evaluation = evaluateViewportReports(viewportReports, sourceLabel);
  const result = {
    ok: evaluation.ok,
    engine,
    source: evaluation.source,
    checkedAt: new Date().toISOString(),
    p0Count: evaluation.p0Count,
    p1Count: evaluation.p1Count,
    totalFindings: evaluation.totalFindings,
    viewports: evaluation.viewports,
    findings: evaluation.findings,
    advisories: evaluation.advisories,
    defectLines: evaluation.defectLines,
  };

  const artifacts = writeArtifacts(opts.target, result);
  result.artifacts = artifacts;

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.ok ? 0 : 1);
  }

  console.log('=== QA Coach 视觉与响应式多断点门禁 (visual-audit) ===');
  console.log(`引擎: ${engine} | 目标: ${result.source} | 产物目录: ${artifacts.artifactsDir}`);
  for (const vp of result.viewports) {
    const icon = vp.horizontalOverflow || vp.contrastFailures > 0 ? '❌' : vp.hitTargetWarnings > 0 ? '⚠️' : '✅';
    console.log(
      `${icon} [${vp.width}x${vp.height} ${vp.name}] scrollWidth=${vp.scrollWidth}/${vp.innerWidth} | 热区警告=${vp.hitTargetWarnings} | 对比度失败=${vp.contrastFailures}`
    );
  }
  if (result.findings.length > 0) {
    console.log('');
    for (const line of result.defectLines) {
      console.log(line);
    }
  }
  console.log(`\n汇总: P0 阻断=${result.p0Count}, P1 警告=${result.p1Count}`);
  process.exit(result.ok ? 0 : 1);
}

main();
