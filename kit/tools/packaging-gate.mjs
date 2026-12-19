#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { expandEqualsArgs, normalizePathSlashes } from './lib/fs-git.mjs';
import { SKIP_FILE_SCAN_DIRS, findMatchingFiles } from './lib/continue-detect.mjs';
import { scrubText, scrubObject, containsSecret } from './lib/secret-scrub.mjs';

const VALID_PLATFORMS = new Set(['miniprogram', 'desktop', 'extension-mv3', 'mobile']);
const PLATFORM_ORDER = ['miniprogram', 'desktop', 'extension-mv3', 'mobile'];
const TEST_PATH_RE =
  /(?:^|\/)(?:test|tests|__tests__|spec|specs|e2e|fixtures|mocks?)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$|\btest_[^/]+\.py$|_test\.py$/i;

const MAIN_PKG_LIMIT_BYTES = 2 * 1024 * 1024;
const MAIN_PKG_WARN_BYTES = Math.floor(1.6 * 1024 * 1024);
const TOTAL_PKG_LIMIT_BYTES = 20 * 1024 * 1024;

const PLACEHOLDER_APPID_RE =
  /^(?:touristappid|wx0{16}|test[-_a-z0-9]*|demo[-_a-z0-9]*|placeholder[-_a-z0-9]*|your[-_a-z0-9]*appid|xxx+|<[^>]+>)$/i;

const PLACEHOLDER_BUNDLE_ID_RE =
  /(?:^|\.)(?:example|mycompany|company|demo|test|placeholder|starter|ionic\.starter|capacitorjs\.app|reactjs\.native\.example)(?:\.|$)|^your\./i;

const PLACEHOLDER_TEXT_RE = /^(?:todo|tbd|placeholder|test|demo|xxx+|need\s+\w+|description|\.\.\.)$/i;

const BROAD_HOST_PATTERNS = new Set(['<all_urls>', '*://*/*', 'http://*/*', 'https://*/*']);
const EXCESSIVE_MV3_PERMISSIONS = new Set(['debugger', 'webRequestBlocking']);
const HIGH_RISK_MV3_PERMISSIONS = new Set([
  'cookies',
  'history',
  'bookmarks',
  'browsingData',
  'management',
  'nativeMessaging',
  'proxy',
  'privacy',
  'geolocation',
  'clipboardRead',
  'tabs',
]);

function printHelp() {
  console.log(
    '用法: node .dev-coach/scripts/packaging-gate.mjs [--platform miniprogram|desktop|extension-mv3|mobile] [--target <目录>] [--json] [--help]'
  );
  console.log(
    '非 Web 多端分发打包门禁 (PP-04)：校验小程序、桌面端 (Electron/Tauri)、浏览器插件 (MV3) 与移动端 (Capacitor/RN/Expo/Flutter/iOS/Android) 的打包合规性、权限最小化、隐私声明与安全配置。'
  );
  console.log('');
  console.log('选项:');
  console.log(
    '  --platform <type>   指定目标形态 (miniprogram | desktop | extension-mv3 | mobile，支持逗号分隔；省略时自动探测)'
  );
  console.log('  --target <目录>     指定待检查项目根目录（默认当前目录）');
  console.log('  --json              以 JSON 格式输出结构化 { ok, platform, findings, summary } 结果');
  console.log('  --help, -h          显示帮助说明');
}

function parseCliArgs(argv) {
  const args = expandEqualsArgs(argv);
  const opts = {
    platforms: [],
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
    } else if (arg === '--platform') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--platform 缺少平台名称 (miniprogram | desktop | extension-mv3 | mobile)');
      }
      const parts = next
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (parts.length === 0) {
        throw new Error('--platform 不能为空');
      }
      for (const p of parts) {
        if (p === 'auto') continue;
        if (!VALID_PLATFORMS.has(p)) {
          throw new Error(
            `不支持的 --platform: ${p}（支持 miniprogram, desktop, extension-mv3, mobile）`
          );
        }
        if (!opts.platforms.includes(p)) {
          opts.platforms.push(p);
        }
      }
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
    } else {
      throw new Error(`不支持的位置参数: ${arg}（使用 --help 查看用法）`);
    }
  }

  return opts;
}

function readTextSafe(fullPath, maxBytes = 1024 * 1024) {
  try {
    if (!fs.existsSync(fullPath)) return null;
    const st = fs.statSync(fullPath);
    if (!st.isFile() || st.size > maxBytes) return null;
    return fs.readFileSync(fullPath, 'utf8');
  } catch {
    return null;
  }
}

function parseJsonBomSafe(filePath) {
  const raw = readTextSafe(filePath);
  if (raw === null) return { exists: false, valid: false, data: null, raw: null, error: null };
  try {
    const cleaned = raw.replace(/^\uFEFF/, '');
    const parsed = JSON.parse(cleaned);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, valid: false, data: null, raw: cleaned, error: 'JSON 根节点必须是对象' };
    }
    return { exists: true, valid: true, data: parsed, raw: cleaned, error: null };
  } catch (err) {
    return { exists: true, valid: false, data: null, raw, error: err.message };
  }
}

function collectProjectFiles(targetDir) {
  const all = findMatchingFiles(targetDir, 6);
  return all.filter((rel) => {
    const segs = normalizePathSlashes(rel).split('/');
    if (segs.some((s) => SKIP_FILE_SCAN_DIRS.has(s) || s === 'qa' || s === 'specs')) {
      return false;
    }
    return true;
  });
}

function collectAllFilesWithSizes(rootDir, skipRelPrefixes = []) {
  const out = [];
  const skipDirNames = new Set([
    '.git',
    'node_modules',
    '.dev-coach',
    '.dev-coach-tmp',
    'qa',
    'specs',
    'docs',
    'tests',
    'test',
    '__tests__',
    'cloudfunctions',
  ]);
  const skipBaseNames = new Set(['project.private.config.json']);
  const normalizedPrefixes = skipRelPrefixes
    .map((p) => normalizePathSlashes(p).replace(/^\/+|\/+$/g, ''))
    .filter(Boolean);
  const visited = new Set();

  function walk(dir) {
    let real;
    try {
      real = fs.realpathSync(dir);
    } catch {
      return;
    }
    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    if (visited.has(key)) return;
    visited.add(key);

    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const rel = normalizePathSlashes(path.relative(rootDir, full));
      if (entry.isDirectory()) {
        if (skipDirNames.has(entry.name)) continue;
        walk(full);
      } else if (entry.isFile()) {
        if (skipBaseNames.has(entry.name) || entry.name.startsWith('.env')) continue;
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          size = 0;
        }
        const inExcludedPrefix = normalizedPrefixes.some(
          (pref) => rel === pref || rel.startsWith(`${pref}/`)
        );
        out.push({ rel, full, size, inExcludedPrefix });
      }
    }
  }

  walk(rootDir);
  return out;
}

function findLineNumber(text, pattern) {
  if (!text) return 1;
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (pattern instanceof RegExp) {
      pattern.lastIndex = 0;
      if (pattern.test(lines[i])) return i + 1;
    } else if (lines[i].includes(pattern)) {
      return i + 1;
    }
  }
  return 1;
}

function makeFinding({
  id,
  severity,
  platform,
  category,
  file,
  line = 1,
  title,
  detail,
  recommendation = '',
}) {
  return {
    id,
    severity,
    platform,
    category,
    file: normalizePathSlashes(file || '.'),
    line: Number.isInteger(line) && line > 0 ? line : 1,
    title: scrubText(title),
    detail: scrubText(detail),
    ...(recommendation ? { recommendation: scrubText(recommendation) } : {}),
  };
}

function detectPlatforms(targetDir, files) {
  const detected = new Set();
  const rootPkg = parseJsonBomSafe(path.join(targetDir, 'package.json')).data;
  const rootDeps = {
    ...(rootPkg?.dependencies && typeof rootPkg.dependencies === 'object' ? rootPkg.dependencies : {}),
    ...(rootPkg?.devDependencies && typeof rootPkg.devDependencies === 'object' ? rootPkg.devDependencies : {}),
  };

  // 1. miniprogram
  const mpProjectCfg =
    fs.existsSync(path.join(targetDir, 'project.config.json')) ||
    fs.existsSync(path.join(targetDir, 'miniprogram', 'project.config.json'));
  const rootAppJson = parseJsonBomSafe(path.join(targetDir, 'app.json')).data;
  const mpAppJson = parseJsonBomSafe(path.join(targetDir, 'miniprogram', 'app.json')).data;
  const isMpAppJson = (obj) =>
    Boolean(
      obj &&
        !obj.expo &&
        (Array.isArray(obj.pages) ||
          Array.isArray(obj.subpackages) ||
          Array.isArray(obj.subPackages) ||
          obj.tabBar ||
          obj.usingComponents)
    );
  if (mpProjectCfg || isMpAppJson(rootAppJson) || isMpAppJson(mpAppJson)) {
    detected.add('miniprogram');
  }

  // 2. desktop (Electron / Tauri)
  const hasTauriConf =
    fs.existsSync(path.join(targetDir, 'tauri.conf.json')) ||
    fs.existsSync(path.join(targetDir, 'src-tauri', 'tauri.conf.json'));
  const cargoText = readTextSafe(path.join(targetDir, 'src-tauri', 'Cargo.toml')) || '';
  const hasTauriCargo = /\btauri\b/.test(cargoText);
  const hasElectronDep =
    Boolean(rootDeps.electron || rootDeps['electron-builder'] || rootDeps['@electron-forge/cli']);
  const hasElectronBuild = Boolean(
    rootPkg?.build &&
      typeof rootPkg.build === 'object' &&
      (rootPkg.build.appId ||
        rootPkg.build.electronVersion ||
        rootPkg.build.win ||
        rootPkg.build.mac ||
        rootPkg.build.linux ||
        rootPkg.build.nsis ||
        rootPkg.build.dmg)
  );
  const hasElectronFiles =
    fs.existsSync(path.join(targetDir, 'electron-builder.yml')) ||
    fs.existsSync(path.join(targetDir, 'electron-builder.yaml')) ||
    fs.existsSync(path.join(targetDir, 'electron-builder.json')) ||
    fs.existsSync(path.join(targetDir, 'forge.config.js')) ||
    fs.existsSync(path.join(targetDir, 'forge.config.mjs')) ||
    fs.existsSync(path.join(targetDir, 'forge.config.cjs'));
  let hasElectronMain = false;
  for (const cand of ['main.js', 'main.mjs', 'main.cjs', 'electron/main.js', 'src/main.js', 'src/main.ts']) {
    const txt = readTextSafe(path.join(targetDir, cand));
    if (txt && /(?:from\s+['"]electron['"]|require\s*\(\s*['"]electron['"]\s*\))/.test(txt)) {
      hasElectronMain = true;
      break;
    }
  }
  if (hasTauriConf || hasTauriCargo || hasElectronDep || hasElectronBuild || hasElectronFiles || hasElectronMain) {
    detected.add('desktop');
  }

  // 3. extension-mv3
  for (const rel of ['manifest.json', 'public/manifest.json', 'src/manifest.json', 'extension/manifest.json']) {
    const parsed = parseJsonBomSafe(path.join(targetDir, rel)).data;
    if (
      parsed &&
      (parsed.manifest_version !== undefined ||
        parsed.action !== undefined ||
        parsed.browser_action !== undefined ||
        parsed.page_action !== undefined ||
        parsed.content_scripts !== undefined ||
        parsed.host_permissions !== undefined ||
        (parsed.background && parsed.background.service_worker !== undefined))
    ) {
      detected.add('extension-mv3');
      break;
    }
  }

  // 4. mobile (Capacitor / React Native / Expo / Flutter / iOS / Android)
  const hasCapacitor =
    fs.existsSync(path.join(targetDir, 'capacitor.config.json')) ||
    fs.existsSync(path.join(targetDir, 'capacitor.config.ts')) ||
    fs.existsSync(path.join(targetDir, 'capacitor.config.js')) ||
    Boolean(rootDeps['@capacitor/core']);
  const hasExpoOrRn =
    Boolean(rootAppJson?.expo) ||
    Boolean(parseJsonBomSafe(path.join(targetDir, 'app.config.json')).data?.expo) ||
    Boolean(rootDeps.expo || rootDeps['react-native']);
  const pubspecText = readTextSafe(path.join(targetDir, 'pubspec.yaml')) || '';
  const hasFlutter = /\bflutter\s*:/i.test(pubspecText);
  const hasNativeMobileManifest = files.some((rel) =>
    /(?:^|\/)(?:AndroidManifest\.xml|Info\.plist)$/i.test(rel)
  );
  if (hasCapacitor || hasExpoOrRn || hasFlutter || hasNativeMobileManifest) {
    detected.add('mobile');
  }

  return PLATFORM_ORDER.filter((p) => detected.has(p));
}

function checkEmbeddedSecrets(targetDir, relPath, rawText, platform, findings) {
  if (!rawText) return;
  if (containsSecret(rawText)) {
    findings.push(
      makeFinding({
        id: `PKG-${platform.toUpperCase().replace(/[^A-Z0-9]/g, '')}-SECRET-LEAK`,
        severity: 'P0',
        platform,
        category: 'secret',
        file: relPath,
        line: 1,
        title: `打包配置或清单文件 ${relPath} 疑似包含硬编码密钥`,
        detail: `检测到 ${relPath} 含有高置信度密钥或敏感凭据（已脱敏 <REDACTED>），客户端包体会直接暴露源码与配置，严禁内嵌任何密钥。`,
        recommendation: '立即移除客户端配置中的私钥/Secret，改由后端或安全构建环境注入。',
      })
    );
  }
}

// ============================================================================
// 1. Miniprogram Audit
// ============================================================================
function auditMiniprogram(targetDir, files) {
  const findings = [];
  const platform = 'miniprogram';

  const projCfgCandidates = ['project.config.json', 'miniprogram/project.config.json'];
  const projCfgRel = projCfgCandidates.find((rel) => fs.existsSync(path.join(targetDir, rel))) || null;
  const projCfgRes = projCfgRel ? parseJsonBomSafe(path.join(targetDir, projCfgRel)) : null;

  const miniprogramRootSetting =
    projCfgRes?.valid && typeof projCfgRes.data.miniprogramRoot === 'string'
      ? normalizePathSlashes(projCfgRes.data.miniprogramRoot).replace(/^\/+|\/+$/g, '')
      : '';

  const appJsonCandidates = [
    miniprogramRootSetting ? `${miniprogramRootSetting}/app.json` : null,
    'app.json',
    'miniprogram/app.json',
    'src/app.json',
  ].filter(Boolean);
  const appJsonRel = appJsonCandidates.find((rel) => fs.existsSync(path.join(targetDir, rel))) || null;
  const appJsonRes = appJsonRel ? parseJsonBomSafe(path.join(targetDir, appJsonRel)) : null;

  if (!projCfgRel && !appJsonRel) {
    findings.push(
      makeFinding({
        id: 'PKG-MP-MANIFEST-MISSING',
        severity: 'P0',
        platform,
        category: 'manifest',
        file: 'project.config.json',
        title: '缺少小程序核心配置文件 (project.config.json / app.json)',
        detail: '未在项目根目录或 miniprogram/ 下检测到 project.config.json 或 app.json。',
        recommendation: '确认是否在正确的项目根目录执行，或补齐 project.config.json 与 app.json。',
      })
    );
    return {
      platform,
      findings,
      metrics: { appid: null, mainPackageBytes: 0, subpackagesCount: 0, requestDomains: [] },
    };
  }

  if (projCfgRes && !projCfgRes.valid) {
    findings.push(
      makeFinding({
        id: 'PKG-MP-MANIFEST-INVALID',
        severity: 'P0',
        platform,
        category: 'manifest',
        file: projCfgRel,
        title: `${projCfgRel} JSON 格式无效`,
        detail: `无法解析 ${projCfgRel}: ${projCfgRes.error}`,
      })
    );
  } else if (projCfgRes?.raw) {
    checkEmbeddedSecrets(targetDir, projCfgRel, projCfgRes.raw, platform, findings);
  }

  if (appJsonRes && !appJsonRes.valid) {
    findings.push(
      makeFinding({
        id: 'PKG-MP-APPJSON-INVALID',
        severity: 'P0',
        platform,
        category: 'manifest',
        file: appJsonRel,
        title: `${appJsonRel} JSON 格式无效`,
        detail: `无法解析 ${appJsonRel}: ${appJsonRes.error}`,
      })
    );
  } else if (appJsonRes?.raw) {
    checkEmbeddedSecrets(targetDir, appJsonRel, appJsonRes.raw, platform, findings);
  }

  // Check project.private.config.json for leaked secrets
  const privCfgRel = files.find((rel) => path.posix.basename(rel) === 'project.private.config.json');
  if (privCfgRel) {
    const privRaw = readTextSafe(path.join(targetDir, privCfgRel));
    if (privRaw) checkEmbeddedSecrets(targetDir, privCfgRel, privRaw, platform, findings);
  }

  const projCfg = projCfgRes?.valid ? projCfgRes.data : {};
  const appJson = appJsonRes?.valid ? appJsonRes.data : {};

  // appid check
  const rawAppId = String(projCfg.appid || projCfg.appId || appJson.appid || '').trim();
  const appidFile = projCfgRel || appJsonRel || 'project.config.json';
  if (!rawAppId) {
    findings.push(
      makeFinding({
        id: 'PKG-MP-APPID-MISSING',
        severity: 'P0',
        platform,
        category: 'appid',
        file: appidFile,
        title: '小程序配置缺少有效 appid',
        detail: `${appidFile} 未声明 appid，无法打包上传或提审。`,
        recommendation: '在 project.config.json 中配置正式微信小程序 AppID。',
      })
    );
  } else if (PLACEHOLDER_APPID_RE.test(rawAppId)) {
    findings.push(
      makeFinding({
        id: 'PKG-MP-APPID-PLACEHOLDER',
        severity: 'P0',
        platform,
        category: 'appid',
        file: appidFile,
        line: findLineNumber(projCfgRes?.raw || appJsonRes?.raw, rawAppId),
        title: `检测到测试号或占位 appid (${rawAppId})`,
        detail: `${appidFile} 中的 appid="${rawAppId}" 属于测试号或占位值，正式发布前必须替换为真实 AppID。`,
        recommendation: '在微信公众平台获取正式 AppID 并更新 project.config.json。',
      })
    );
  } else if (rawAppId.startsWith('wx') && !/^wx[0-9a-f]{16}$/i.test(rawAppId)) {
    findings.push(
      makeFinding({
        id: 'PKG-MP-APPID-FORMAT',
        severity: 'P1',
        platform,
        category: 'appid',
        file: appidFile,
        title: `微信 appid 格式异常 (${rawAppId})`,
        detail: `标准微信 AppID 为 wx + 16 位十六进制字符，当前值为 "${rawAppId}"。`,
      })
    );
  }

  if (projCfg.setting && projCfg.setting.urlCheck === false) {
    findings.push(
      makeFinding({
        id: 'PKG-MP-URLCHECK-OFF',
        severity: 'P1',
        platform,
        category: 'domain',
        file: projCfgRel,
        line: findLineNumber(projCfgRes?.raw, 'urlCheck'),
        title: 'project.config.json 关闭了合法域名校验 (urlCheck: false)',
        detail: '开发期关闭 urlCheck 容易掩盖未配置的合法域名，真机/线上正式版会直接拦截网络请求。',
        recommendation: '提审前将 setting.urlCheck 设为 true 并验证所有线上接口走 HTTPS 合法域名。',
      })
    );
  }

  // Subpackages & package size calculation
  const subpkgs = Array.isArray(appJson.subpackages)
    ? appJson.subpackages
    : Array.isArray(appJson.subPackages)
      ? appJson.subPackages
      : [];

  const subpkgRoots = [];
  const seenSubRoots = new Set();
  for (let idx = 0; idx < subpkgs.length; idx += 1) {
    const sub = subpkgs[idx];
    if (!sub || typeof sub !== 'object' || typeof sub.root !== 'string' || !sub.root.trim() || !Array.isArray(sub.pages)) {
      findings.push(
        makeFinding({
          id: 'PKG-MP-SUBPKG-INVALID',
          severity: 'P0',
          platform,
          category: 'subpackage',
          file: appJsonRel || 'app.json',
          title: `分包配置 subPackages[${idx}] 结构不合法`,
          detail: '每个分包必须包含非空字符串 root 与 pages 数组。',
        })
      );
      continue;
    }
    const cleanRoot = normalizePathSlashes(sub.root).replace(/^\/+|\/+$/g, '');
    if (seenSubRoots.has(cleanRoot)) {
      findings.push(
        makeFinding({
          id: 'PKG-MP-SUBPKG-DUPLICATE',
          severity: 'P0',
          platform,
          category: 'subpackage',
          file: appJsonRel || 'app.json',
          title: `分包目录重复 (${cleanRoot})`,
          detail: `app.json 中存在重复的分包 root="${cleanRoot}"。`,
        })
      );
    }
    seenSubRoots.add(cleanRoot);
    subpkgRoots.push(cleanRoot);
  }

  let pkgBaseDir = targetDir;
  if (miniprogramRootSetting && fs.existsSync(path.join(targetDir, miniprogramRootSetting))) {
    pkgBaseDir = path.join(targetDir, miniprogramRootSetting);
  } else if (!fs.existsSync(path.join(targetDir, 'app.json')) && fs.existsSync(path.join(targetDir, 'miniprogram', 'app.json'))) {
    pkgBaseDir = path.join(targetDir, 'miniprogram');
  }

  const pkgFiles = collectAllFilesWithSizes(pkgBaseDir, subpkgRoots);
  let mainPackageBytes = 0;
  let subpackageBytes = 0;
  for (const f of pkgFiles) {
    if (f.inExcludedPrefix) {
      subpackageBytes += f.size;
    } else {
      mainPackageBytes += f.size;
    }
  }
  const totalPackageBytes = mainPackageBytes + subpackageBytes;
  const mainMb = (mainPackageBytes / (1024 * 1024)).toFixed(2);

  if (mainPackageBytes >= MAIN_PKG_LIMIT_BYTES) {
    findings.push(
      makeFinding({
        id: 'PKG-MP-MAIN-SIZE-EXCEEDED',
        severity: 'P0',
        platform,
        category: 'bundle-size',
        file: appJsonRel || projCfgRel || '.',
        title: `小程序主包体积超出 2MB 限制 (${mainMb} MB / 2.00 MB)`,
        detail: `主包统计体积 ${mainPackageBytes} bytes (>= ${MAIN_PKG_LIMIT_BYTES} bytes)，微信开发者工具将拒绝预览与上传。`,
        recommendation: '使用 app.json subPackages 拆分非首屏页面，将大图/音视频迁移至 CDN/OSS，并开启 lazyCodeLoading: "requiredComponents"。',
      })
    );
  } else if (mainPackageBytes >= MAIN_PKG_WARN_BYTES) {
    findings.push(
      makeFinding({
        id: 'PKG-MP-MAIN-SIZE-WARN',
        severity: 'P1',
        platform,
        category: 'bundle-size',
        file: appJsonRel || projCfgRel || '.',
        title: `小程序主包体积接近 2MB 红线 (${mainMb} MB / 2.00 MB)`,
        detail: `主包体积已达 ${(mainPackageBytes / MAIN_PKG_LIMIT_BYTES * 100).toFixed(1)}%，后续迭代易触发超限阻断。`,
        recommendation: subpkgs.length === 0 ? '建议提前规划 subPackages 分包与按需注入。' : '建议检查主包内静态图片与公共依赖大小。',
      })
    );
  }

  if (totalPackageBytes >= TOTAL_PKG_LIMIT_BYTES) {
    findings.push(
      makeFinding({
        id: 'PKG-MP-TOTAL-SIZE-EXCEEDED',
        severity: 'P0',
        platform,
        category: 'bundle-size',
        file: appJsonRel || '.',
        title: `小程序总包体积超出 20MB 上限 (${(totalPackageBytes / (1024 * 1024)).toFixed(2)} MB)`,
        detail: `主包+分包总体积 ${totalPackageBytes} bytes 超出平台总包体积限制。`,
      })
    );
  }

  // Domain allowlist & network URL checks
  const declaredDomains = [];
  const collectDomainList = (val, sourceFile, fieldName) => {
    if (!Array.isArray(val)) return;
    for (const entry of val) {
      if (typeof entry !== 'string' || !entry.trim()) continue;
      const dom = entry.trim();
      declaredDomains.push({ value: dom, file: sourceFile, field: fieldName });
    }
  };

  for (const [srcObj, srcFile] of [
    [projCfg, projCfgRel || 'project.config.json'],
    [appJson, appJsonRel || 'app.json'],
  ]) {
    for (const field of ['requestDomains', 'uploadDomains', 'downloadDomains', 'socketDomains', 'networkDomains', 'legalDomains']) {
      collectDomainList(srcObj[field], srcFile, field);
      if (srcObj.network && typeof srcObj.network === 'object') {
        collectDomainList(srcObj.network[field], srcFile, `network.${field}`);
      }
      if (srcObj.domains && typeof srcObj.domains === 'object') {
        collectDomainList(srcObj.domains[field], srcFile, `domains.${field}`);
      }
    }
  }

  for (const d of declaredDomains) {
    if (/^(?:http|ws):\/\//i.test(d.value)) {
      findings.push(
        makeFinding({
          id: 'PKG-MP-INSECURE-DOMAIN',
          severity: 'P0',
          platform,
          category: 'domain',
          file: d.file,
          title: `合法域名配置包含非 HTTPS/WSS 明文协议 (${d.value})`,
          detail: `${d.field} 中的 "${d.value}" 使用明文协议，小程序正式版仅允许 https:// 与 wss://。`,
          recommendation: '升级为有效 TLS 证书的 https:// 或 wss:// 域名。',
        })
      );
    }
    if (d.value.includes('*')) {
      findings.push(
        makeFinding({
          id: 'PKG-MP-WILDCARD-DOMAIN',
          severity: 'P0',
          platform,
          category: 'domain',
          file: d.file,
          title: `合法域名配置禁止使用通配符 * (${d.value})`,
          detail: `${d.field} 中的 "${d.value}" 含通配符 *，小程序平台不支持泛域名白名单。`,
          recommendation: '列出具体精确子域名（如 https://api.example.com）。',
        })
      );
    }
  }

  const normalizedDeclaredHosts = new Set(
    declaredDomains
      .map((d) => {
        try {
          const u = d.value.includes('://') ? new URL(d.value) : new URL(`https://${d.value}`);
          return `${u.protocol}//${u.host}`.toLowerCase();
        } catch {
          return d.value.toLowerCase();
        }
      })
  );

  const discoveredNetworkUrls = [];
  const mpCodeFiles = files.filter((rel) => !TEST_PATH_RE.test(rel) && /\.(?:[cm]?[jt]s|wxs)$/i.test(rel));
  const usedPrivacySignals = new Set();
  const usedLocationSignals = new Set();

  for (const rel of mpCodeFiles) {
    const content = readTextSafe(path.join(targetDir, rel));
    if (!content) continue;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) continue;

      const netCall = /\b(?:wx|uni|Taro)\.(?:request|uploadFile|downloadFile|connectSocket)\b/.test(line);
      const urlRe = /(['"`])((?:https?|wss?):\/\/[^'"`\s]+)\1/gi;
      let m;
      while ((m = urlRe.exec(line)) !== null) {
        const urlStr = m[2];
        if (netCall || /\/api\b|request|upload|download|socket/i.test(content)) {
          discoveredNetworkUrls.push({ url: urlStr, file: rel, line: i + 1 });
        }
        if (/^(?:http|ws):\/\//i.test(urlStr)) {
          findings.push(
            makeFinding({
              id: 'PKG-MP-INSECURE-HTTP',
              severity: 'P0',
              platform,
              category: 'domain',
              file: rel,
              line: i + 1,
              title: `源码检测到明文 HTTP/WS 请求地址 (${scrubText(urlStr)})`,
              detail: `${rel}:${i + 1} 使用了非加密协议地址，小程序真机与线上环境将被强制拦截。`,
              recommendation: '改用已备案并配置 HTTPS/WSS 证书的域名地址。',
            })
          );
        }
        if (urlStr.includes('*')) {
          findings.push(
            makeFinding({
              id: 'PKG-MP-WILDCARD-URL',
              severity: 'P0',
              platform,
              category: 'domain',
              file: rel,
              line: i + 1,
              title: `网络请求包含通配符域名 (${urlStr})`,
              detail: `${rel}:${i + 1} 的请求地址包含通配符 *。`,
            })
          );
        }
      }

      const privMatch =
        /\b(?:wx|uni|Taro)\.(getUserProfile|getPhoneNumber|chooseMedia|chooseImage|getClipboardData|setClipboardData|onNeedPrivacyAuthorization|authorize)\b/.exec(
          line
        );
      if (privMatch) usedPrivacySignals.add(privMatch[1]);

      const locMatch =
        /\b(?:wx|uni|Taro)\.(getLocation|chooseLocation|chooseAddress|choosePoi|onLocationChange|startLocationUpdate)\b/.exec(
          line
        );
      if (locMatch) {
        usedLocationSignals.add(locMatch[1]);
        usedPrivacySignals.add(locMatch[1]);
      }
    }
  }

  if (declaredDomains.length > 0) {
    for (const call of discoveredNetworkUrls) {
      if (!/^(?:https|wss):\/\//i.test(call.url)) continue;
      try {
        const u = new URL(call.url);
        const origin = `${u.protocol}//${u.host}`.toLowerCase();
        if (!normalizedDeclaredHosts.has(origin)) {
          findings.push(
            makeFinding({
              id: 'PKG-MP-DOMAIN-UNLISTED',
              severity: 'P0',
              platform,
              category: 'domain',
              file: call.file,
              line: call.line,
              title: `请求域名未列入小程序合法域名清单 (${origin})`,
              detail: `${call.file}:${call.line} 请求 ${origin}，但本地合法域名清单中未包含该域名。`,
              recommendation: '将该 HTTPS/WSS 域名同步添加到小程序后台与配置允许列表中。',
            })
          );
        }
      } catch {
        // ignore template url like https://${host}
      }
    }
  } else if (discoveredNetworkUrls.length > 0) {
    findings.push(
      makeFinding({
        id: 'PKG-MP-DOMAIN-ALLOWLIST-CHECK',
        severity: 'P1',
        platform,
        category: 'domain',
        file: projCfgRel || appJsonRel || '.',
        title: `检测到 ${discoveredNetworkUrls.length} 处网络请求，请核对小程序后台合法域名清单`,
        detail: '提审前须在小程序管理后台「开发管理 -> 服务器域名」配置 request / uploadFile / downloadFile / socket 合法域名。',
      })
    );
  }

  // Privacy compliance flags
  if (appJsonRel && appJsonRes?.valid) {
    if (appJson.__usePrivacyCheck__ === false) {
      findings.push(
        makeFinding({
          id: 'PKG-MP-PRIVACY-DISABLED',
          severity: 'P0',
          platform,
          category: 'privacy',
          file: appJsonRel,
          line: findLineNumber(appJsonRes.raw, '__usePrivacyCheck__'),
          title: 'app.json 显式禁用了隐私合规授权弹窗 (__usePrivacyCheck__: false)',
          detail: '微信审核要求启用隐私授权弹窗校验，禁用会导致隐私接口被平台拦截并驳回审核。',
          recommendation: '在 app.json 中设置 "__usePrivacyCheck__": true 并完善用户隐私保护指引。',
        })
      );
    } else if (appJson.__usePrivacyCheck__ !== true) {
      const hasPermissionField = Boolean(appJson.permission && Object.keys(appJson.permission).length > 0);
      if (usedPrivacySignals.size > 0 || hasPermissionField) {
        findings.push(
          makeFinding({
            id: 'PKG-MP-PRIVACY-FLAG-MISSING',
            severity: 'P0',
            platform,
            category: 'privacy',
            file: appJsonRel,
            title: '使用敏感隐私接口但 app.json 缺少 __usePrivacyCheck__: true',
            detail: `检测到隐私相关能力 (${[...usedPrivacySignals].slice(0, 4).join(', ') || 'app.json permission'})，但未开启 __usePrivacyCheck__: true。`,
            recommendation: '在 app.json 添加 "__usePrivacyCheck__": true 并在小程序后台签署《用户隐私保护指引》。',
          })
        );
      } else {
        findings.push(
          makeFinding({
            id: 'PKG-MP-PRIVACY-FLAG-RECOMMEND',
            severity: 'P1',
            platform,
            category: 'privacy',
            file: appJsonRel,
            title: '建议在 app.json 显式声明 "__usePrivacyCheck__": true',
            detail: '开启隐私合规标志可提前发现潜在隐私接口调用拦截问题。',
          })
        );
      }
    }

    if (usedLocationSignals.size > 0) {
      const rpi = appJson.requiredPrivateInfos;
      if (!Array.isArray(rpi) || rpi.length === 0) {
        findings.push(
          makeFinding({
            id: 'PKG-MP-REQUIRED-PRIVATE-INFOS',
            severity: 'P0',
            platform,
            category: 'privacy',
            file: appJsonRel,
            title: '调用定位/地址接口但 app.json 缺少 requiredPrivateInfos 声明',
            detail: `源码调用了 ${[...usedLocationSignals].join(', ')}，微信强制要求在 app.json 中声明 requiredPrivateInfos 白名单。`,
            recommendation: '在 app.json 中补充 "requiredPrivateInfos": ["getLocation", ...] 并提交后台类目审核。',
          })
        );
      }
    }

    if (appJson.permission && typeof appJson.permission === 'object') {
      for (const [scope, cfg] of Object.entries(appJson.permission)) {
        const desc = cfg && typeof cfg === 'object' ? String(cfg.desc || '').trim() : '';
        if (!desc || PLACEHOLDER_TEXT_RE.test(desc)) {
          findings.push(
            makeFinding({
              id: 'PKG-MP-PERMISSION-DESC',
              severity: 'P0',
              platform,
              category: 'privacy',
              file: appJsonRel,
              line: findLineNumber(appJsonRes.raw, scope),
              title: `app.json permission.${scope} 缺少有效的用户用途说明 (desc)`,
              detail: `权限 "${scope}" 的 desc 为空或占位文案，提审将被拒。`,
            })
          );
        }
      }
    }
  }

  return {
    platform,
    findings,
    metrics: {
      appid: rawAppId || null,
      mainPackageBytes,
      subpackageBytes,
      totalPackageBytes,
      mainPackageLimitBytes: MAIN_PKG_LIMIT_BYTES,
      subpackagesCount: subpkgs.length,
      privacyCheckEnabled: appJson.__usePrivacyCheck__ === true,
      declaredDomainsCount: declaredDomains.length,
      discoveredNetworkUrlsCount: discoveredNetworkUrls.length,
    },
  };
}

// ============================================================================
// 2. Desktop Audit (Electron / Tauri)
// ============================================================================
function auditDesktop(targetDir, files) {
  const findings = [];
  const platform = 'desktop';

  const pkgRes = parseJsonBomSafe(path.join(targetDir, 'package.json'));
  const pkg = pkgRes.valid ? pkgRes.data : null;
  const allDeps = {
    ...(pkg?.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}),
    ...(pkg?.devDependencies && typeof pkg.devDependencies === 'object' ? pkg.devDependencies : {}),
  };

  const tauriConfRel =
    ['src-tauri/tauri.conf.json', 'tauri.conf.json'].find((rel) =>
      fs.existsSync(path.join(targetDir, rel))
    ) || null;
  const tauriRes = tauriConfRel ? parseJsonBomSafe(path.join(targetDir, tauriConfRel)) : null;
  const cargoRel = fs.existsSync(path.join(targetDir, 'src-tauri', 'Cargo.toml'))
    ? 'src-tauri/Cargo.toml'
    : fs.existsSync(path.join(targetDir, 'Cargo.toml'))
      ? 'Cargo.toml'
      : null;
  const cargoText = cargoRel ? readTextSafe(path.join(targetDir, cargoRel)) : null;
  const isTauri = Boolean(tauriConfRel || (cargoText && /\btauri\b/.test(cargoText)));

  const ebCfgRel =
    ['electron-builder.json', 'electron-builder.yml', 'electron-builder.yaml'].find((rel) =>
      fs.existsSync(path.join(targetDir, rel))
    ) || null;
  const forgeCfgRel =
    ['forge.config.js', 'forge.config.mjs', 'forge.config.cjs', 'forge.config.ts'].find((rel) =>
      fs.existsSync(path.join(targetDir, rel))
    ) || null;

  const desktopCodeFiles = files.filter(
    (rel) => !TEST_PATH_RE.test(rel) && /\.(?:[cm]?[jt]sx?|rs)$/i.test(rel)
  );
  const electronMainFiles = [];
  for (const rel of desktopCodeFiles) {
    if (!/\.(?:[cm]?[jt]s)$/i.test(rel)) continue;
    const content = readTextSafe(path.join(targetDir, rel));
    if (!content) continue;
    if (
      /(?:from\s+['"]electron['"]|require\s*\(\s*['"]electron['"]\s*\)|new\s+BrowserWindow\s*\()/.test(
        content
      )
    ) {
      electronMainFiles.push({ rel, content });
    }
  }

  const isElectron = Boolean(
    allDeps.electron ||
      allDeps['electron-builder'] ||
      allDeps['@electron-forge/cli'] ||
      pkg?.build ||
      ebCfgRel ||
      forgeCfgRel ||
      electronMainFiles.length > 0
  );

  if (!isElectron && !isTauri) {
    findings.push(
      makeFinding({
        id: 'PKG-DESKTOP-MANIFEST-MISSING',
        severity: 'P0',
        platform,
        category: 'manifest',
        file: 'package.json',
        title: '未检测到 Electron 或 Tauri 桌面应用配置',
        detail: '未找到 package.json (electron/build)、main.js、tauri.conf.json 或 Cargo.toml (tauri)。',
      })
    );
    return { platform, findings, metrics: { runtime: null } };
  }

  const runtime = isElectron && isTauri ? 'electron+tauri' : isTauri ? 'tauri' : 'electron';

  // Check persistent data path vs read-only install/resources directory
  let usesUserDataApi = false;
  let hasWriteOrDbOps = false;
  const readonlyWriteHits = [];

  for (const rel of desktopCodeFiles) {
    const content = readTextSafe(path.join(targetDir, rel));
    if (!content) continue;
    const lines = content.split(/\r?\n/);

    if (
      /app\.getPath\s*\(\s*['"](?:userData|appData)['"]\s*\)|app_data_dir|app_local_data_dir|app_config_dir|BaseDirectory\.(?:AppData|AppLocalData|AppConfig)/.test(
        content
      )
    ) {
      usesUserDataApi = true;
    }

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:\/\/|\/\*|\*|#)/.test(line)) continue;

      const isWriteOrDb =
        /\b(?:writeFileSync|writeFile|appendFileSync|appendFile|mkdirSync|createWriteStream|writeTextFile|writeBinaryFile)\b/.test(
          line
        ) ||
        /\b(?:new\s+Database|sqlite3\.Database|OpenOptions|File::create|fs::write|rusqlite::Connection::open|sqlite:\/\/)/i.test(
          line
        );

      if (isWriteOrDb) {
        hasWriteOrDbOps = true;
        const win = lines.slice(Math.max(0, i - 3), Math.min(lines.length, i + 4)).join('\n');
        const touchesReadonlyElectron =
          isElectron &&
          (/\bprocess\.resourcesPath\b|\bapp\.getAppPath\s*\(\s*\)|\bapp\.getPath\s*\(\s*['"]exe['"]\s*\)/.test(
            win
          ) ||
            (/\b__dirname\b|\bimport\.meta\.dirname\b/.test(win) &&
              /(?:\.db|\.sqlite|data|config|settings|storage|state|logs?)/i.test(win)) ||
            /['"]\.\/[^'"]*(?:\.db|\.sqlite3?|config\.json|user\.json|data\.json)['"]/i.test(line));
        const touchesReadonlyTauri =
          isTauri &&
          (/\bresource_dir\b|\bcurrent_exe\b|BaseDirectory\.(?:Resource|Executable)/.test(win) ||
            /['"]\.\/[^'"]*(?:\.db|\.sqlite3?|config\.json|data\.json)['"]/i.test(line));

        if (touchesReadonlyElectron || touchesReadonlyTauri) {
          readonlyWriteHits.push({ rel, line: i + 1, snippet: line.trim().slice(0, 120) });
        }
      }
    }
  }

  for (const hit of readonlyWriteHits) {
    findings.push(
      makeFinding({
        id: 'PKG-DESKTOP-READONLY-DIR-WRITE',
        severity: 'P0',
        platform,
        category: 'storage-path',
        file: hit.rel,
        line: hit.line,
        title: '禁止将用户数据/数据库写入只读安装目录或 resources 目录',
        detail: `${hit.rel}:${hit.line} 疑似向程序安装目录/资源目录或相对工作目录写入持久化文件 (${hit.snippet})，打包签名安装后在 Windows Program Files / macOS .app 内会因权限只读崩溃。`,
        recommendation: isElectron
          ? "改用 app.getPath('userData') 拼接用户数据与数据库路径。"
          : '改用 Tauri app.path().app_data_dir() / BaseDirectory.AppData 存储用户数据。',
      })
    );
  }

  if (hasWriteOrDbOps && !usesUserDataApi && readonlyWriteHits.length === 0) {
    findings.push(
      makeFinding({
        id: 'PKG-DESKTOP-USERDATA-UNVERIFIED',
        severity: 'P0',
        platform,
        category: 'storage-path',
        file: electronMainFiles[0]?.rel || tauriConfRel || 'package.json',
        title: '检测到本地文件写入或数据库操作，但未使用 userData / appDataDir 持久化目录',
        detail: '桌面端主进程/后端存在写入或数据库初始化逻辑，但未检测到 app.getPath("userData") 或 app_data_dir / BaseDirectory.AppData 调用。',
        recommendation: isElectron
          ? "请显式使用 app.getPath('userData') 存放用户数据、SQLite 数据库与配置。"
          : '请显式使用 app_data_dir() / BaseDirectory.AppData 存放用户数据。',
      })
    );
  }

  // Electron-specific security & signing & CSP
  let electronHasSigning = false;
  let electronHasUpdater = false;
  let electronHasCsp = false;

  if (isElectron) {
    const buildCfg = pkg?.build && typeof pkg.build === 'object' ? pkg.build : {};
    const ebRaw = ebCfgRel ? readTextSafe(path.join(targetDir, ebCfgRel)) || '' : '';
    const forgeRaw = forgeCfgRel ? readTextSafe(path.join(targetDir, forgeCfgRel)) || '' : '';
    const buildText = `${JSON.stringify(buildCfg)}\n${ebRaw}\n${forgeRaw}`;

    const publisherName = buildCfg.win?.publisherName || buildCfg.appx?.publisher;
    const certificateFile = buildCfg.win?.certificateFile;
    const hasSigningKeys =
      Boolean(
        publisherName ||
          certificateFile ||
          buildCfg.win?.certificateSubjectName ||
          buildCfg.win?.cscLink ||
          buildCfg.mac?.identity ||
          buildCfg.mac?.hardenedRuntime ||
          /\b(?:publisherName|certificateFile|certificateSubjectName|cscLink|osxSign|signingIdentity)\b/.test(
            buildText
          )
      );
    electronHasSigning = hasSigningKeys;

    const hasUpdaterConfig =
      Boolean(buildCfg.publish) ||
      Boolean(allDeps['electron-updater'] || allDeps['update-electron-app']) ||
      /\b(?:publish|autoUpdater|electron-updater)\b/.test(buildText) ||
      electronMainFiles.some((f) => /\bautoUpdater\b/.test(f.content));
    electronHasUpdater = hasUpdaterConfig;

    if (typeof certificateFile === 'string' && (!certificateFile.trim() || /placeholder|todo/i.test(certificateFile))) {
      findings.push(
        makeFinding({
          id: 'PKG-DESKTOP-SIGNING-INVALID',
          severity: 'P0',
          platform,
          category: 'signing',
          file: ebCfgRel || 'package.json',
          title: 'Electron 代码签名 certificateFile 配置为空或占位值',
          detail: 'win.certificateFile 配置无效会导致打包签名失败。',
        })
      );
    }

    if (hasUpdaterConfig && !hasSigningKeys) {
      findings.push(
        makeFinding({
          id: 'PKG-DESKTOP-UPDATER-UNSIGNED',
          severity: 'P0',
          platform,
          category: 'signing',
          file: ebCfgRel || 'package.json',
          title: '配置了 Electron 自动更新但缺少代码签名配置 (publisherName / certificateFile / identity)',
          detail: '未签名应用的自动更新在 macOS Squirrel/Windows SmartScreen 会直接验签失败或被系统拦截。',
          recommendation: '补充 publisherName / certificateFile (Windows) 与 mac.identity (macOS) 签名配置。',
        })
      );
    } else if (!hasSigningKeys && !hasUpdaterConfig && (pkg?.build || ebCfgRel || forgeCfgRel)) {
      findings.push(
        makeFinding({
          id: 'PKG-DESKTOP-SIGNING-MISSING',
          severity: 'P1',
          platform,
          category: 'signing',
          file: ebCfgRel || forgeCfgRel || 'package.json',
          title: '桌面构建配置缺少代码签名与自动更新声明',
          detail: '未检测到 publisherName / certificateFile / mac.identity 或 publish 更新配置，分发安装包可能被系统提示“已损坏”或未知发布者警告。',
        })
      );
    }

    // Electron BrowserWindow webPreferences security
    for (const mf of electronMainFiles) {
      const { rel, content } = mf;
      const lines = content.split(/\r?\n/);
      if (/\bnodeIntegration\s*:\s*true\b/.test(content)) {
        findings.push(
          makeFinding({
            id: 'PKG-DESKTOP-NODE-INTEGRATION',
            severity: 'P0',
            platform,
            category: 'security',
            file: rel,
            line: findLineNumber(content, /\bnodeIntegration\s*:\s*true\b/),
            title: 'Electron 禁止在渲染进程启用 nodeIntegration: true',
            detail: `${rel} 开启了 nodeIntegration: true，渲染层任何 XSS 均可直接读写本地文件与执行系统命令。`,
            recommendation: '设置 nodeIntegration: false 并通过 preload + contextBridge 暴露最小白名单接口。',
          })
        );
      }
      if (/\bcontextIsolation\s*:\s*false\b/.test(content)) {
        findings.push(
          makeFinding({
            id: 'PKG-DESKTOP-CONTEXT-ISOLATION',
            severity: 'P0',
            platform,
            category: 'security',
            file: rel,
            line: findLineNumber(content, /\bcontextIsolation\s*:\s*false\b/),
            title: 'Electron 禁止关闭 contextIsolation (contextIsolation: false)',
            detail: `${rel} 关闭了上下文隔离，页面脚本可直接篡改 preload 原型链与特权对象。`,
            recommendation: '设置 contextIsolation: true。',
          })
        );
      }
      if (/\bwebSecurity\s*:\s*false\b/.test(content)) {
        findings.push(
          makeFinding({
            id: 'PKG-DESKTOP-WEB-SECURITY',
            severity: 'P0',
            platform,
            category: 'security',
            file: rel,
            line: findLineNumber(content, /\bwebSecurity\s*:\s*false\b/),
            title: 'Electron 禁止禁用 webSecurity: false',
            detail: `${rel} 禁用了同源策略 (webSecurity: false)。`,
          })
        );
      }
      if (/\ballowRunningInsecureContent\s*:\s*true\b/.test(content)) {
        findings.push(
          makeFinding({
            id: 'PKG-DESKTOP-INSECURE-CONTENT',
            severity: 'P0',
            platform,
            category: 'security',
            file: rel,
            line: findLineNumber(content, /\ballowRunningInsecureContent\s*:\s*true\b/),
            title: 'Electron 禁止启用 allowRunningInsecureContent: true',
            detail: `${rel} 允许 HTTPS 页面加载 HTTP 不安全内容。`,
          })
        );
      }
      if (/\benableRemoteModule\s*:\s*true\b/.test(content)) {
        findings.push(
          makeFinding({
            id: 'PKG-DESKTOP-REMOTE-MODULE',
            severity: 'P0',
            platform,
            category: 'security',
            file: rel,
            line: findLineNumber(content, /\benableRemoteModule\s*:\s*true\b/),
            title: 'Electron 禁止启用已废弃的 enableRemoteModule: true',
            detail: `${rel} 启用了高危 remote 模块，请改用 ipcMain/ipcRenderer。`,
          })
        );
      }
      if (/\bnew\s+BrowserWindow\s*\(/.test(content)) {
        const hasExplicitContextIsolationTrue = /\bcontextIsolation\s*:\s*true\b/.test(content);
        const hasExplicitNodeIntegrationFalse = /\bnodeIntegration\s*:\s*false\b/.test(content);
        if (!hasExplicitContextIsolationTrue && !/\bcontextIsolation\s*:\s*false\b/.test(content)) {
          findings.push(
            makeFinding({
              id: 'PKG-DESKTOP-CONTEXT-ISOLATION-EXPLICIT',
              severity: 'P0',
              platform,
              category: 'security',
              file: rel,
              line: findLineNumber(content, /\bnew\s+BrowserWindow\b/),
              title: 'BrowserWindow webPreferences 必须显式声明 contextIsolation: true',
              detail: `${rel} 创建 BrowserWindow 时未显式设置 contextIsolation: true。`,
              recommendation: '在 webPreferences 中显式设置 contextIsolation: true 与 nodeIntegration: false。',
            })
          );
        }
        if (!hasExplicitNodeIntegrationFalse && !/\bnodeIntegration\s*:\s*true\b/.test(content)) {
          findings.push(
            makeFinding({
              id: 'PKG-DESKTOP-NODE-INTEGRATION-EXPLICIT',
              severity: 'P0',
              platform,
              category: 'security',
              file: rel,
              line: findLineNumber(content, /\bnew\s+BrowserWindow\b/),
              title: 'BrowserWindow webPreferences 必须显式声明 nodeIntegration: false',
              detail: `${rel} 创建 BrowserWindow 时未显式设置 nodeIntegration: false。`,
              recommendation: '在 webPreferences 中显式设置 nodeIntegration: false。',
            })
          );
        }
      }
      if (/Content-Security-Policy/i.test(content)) {
        electronHasCsp = true;
        if (/'unsafe-eval'/i.test(content)) {
          findings.push(
            makeFinding({
              id: 'PKG-DESKTOP-CSP-UNSAFE',
              severity: 'P0',
              platform,
              category: 'csp',
              file: rel,
              line: findLineNumber(content, /unsafe-eval/i),
              title: "Electron CSP 包含高危 'unsafe-eval'",
              detail: `${rel} 的 Content-Security-Policy 包含 'unsafe-eval'，显著扩大 XSS 代码执行风险。`,
            })
          );
        }
      }
    }

    // Check HTML CSP for Electron renderer
    const htmlFiles = files.filter((rel) => !TEST_PATH_RE.test(rel) && /\.html?$/i.test(rel));
    for (const htmlRel of htmlFiles) {
      const htmlRaw = readTextSafe(path.join(targetDir, htmlRel));
      if (!htmlRaw) continue;
      const cspMeta =
        /<meta\b[^>]*http-equiv\s*=\s*['"]Content-Security-Policy['"][^>]*content\s*=\s*(['"])([\s\S]*?)\1/i.exec(
          htmlRaw
        ) ||
        /<meta\b[^>]*content\s*=\s*(['"])([\s\S]*?)\1[^>]*http-equiv\s*=\s*['"]Content-Security-Policy['"]/i.exec(
          htmlRaw
        );
      if (cspMeta) {
        electronHasCsp = true;
        const cspVal = cspMeta[2];
        if (/'unsafe-eval'/i.test(cspVal) || /\bhttp:\/\//i.test(cspVal)) {
          findings.push(
            makeFinding({
              id: 'PKG-DESKTOP-CSP-UNSAFE',
              severity: 'P0',
              platform,
              category: 'csp',
              file: htmlRel,
              line: findLineNumber(htmlRaw, /Content-Security-Policy/i),
              title: `${htmlRel} 的 Content-Security-Policy 包含 'unsafe-eval' 或明文 http:// 源`,
              detail: `检测到不安全的桌面应用 CSP 指令: ${cspVal.slice(0, 140)}`,
            })
          );
        }
      }
    }

    if (!electronHasCsp) {
      findings.push(
        makeFinding({
          id: 'PKG-DESKTOP-CSP-MISSING',
          severity: htmlFiles.length > 0 ? 'P0' : 'P1',
          platform,
          category: 'csp',
          file: htmlFiles[0] || electronMainFiles[0]?.rel || 'package.json',
          title: 'Electron 应用缺少 Content-Security-Policy (CSP) 策略',
          detail: '未在 HTML <meta> 或主进程 onHeadersReceived 中检测到 CSP 声明。',
          recommendation: "添加严格 CSP，例如 <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'; script-src 'self'\">。",
        })
      );
    }
  }

  // Tauri-specific security, CSP, updater & signing
  let tauriHasSigning = false;
  let tauriHasUpdater = false;
  let tauriHasCsp = false;

  if (isTauri && tauriRes) {
    if (!tauriRes.valid) {
      findings.push(
        makeFinding({
          id: 'PKG-DESKTOP-TAURI-INVALID',
          severity: 'P0',
          platform,
          category: 'manifest',
          file: tauriConfRel,
          title: `${tauriConfRel} JSON 格式无效`,
          detail: `无法解析 ${tauriConfRel}: ${tauriRes.error}`,
        })
      );
    } else {
      checkEmbeddedSecrets(targetDir, tauriConfRel, tauriRes.raw, platform, findings);
      const tc = tauriRes.data;
      const identifier = tc.identifier || tc.tauri?.bundle?.identifier || '';
      if (!identifier || PLACEHOLDER_BUNDLE_ID_RE.test(identifier) || identifier === 'com.tauri.dev') {
        findings.push(
          makeFinding({
            id: 'PKG-DESKTOP-TAURI-ID',
            severity: 'P1',
            platform,
            category: 'manifest',
            file: tauriConfRel,
            title: `Tauri 应用 identifier 为默认/占位标识 (${identifier || '缺失'})`,
            detail: '打包发布前需设置唯一的反向域名应用 identifier。',
          })
        );
      }

      const csp = tc.app?.security?.csp !== undefined ? tc.app.security.csp : tc.tauri?.security?.csp;
      if (csp === null || csp === undefined || (typeof csp === 'string' && !csp.trim())) {
        findings.push(
          makeFinding({
            id: 'PKG-DESKTOP-TAURI-CSP-MISSING',
            severity: 'P0',
            platform,
            category: 'csp',
            file: tauriConfRel,
            title: 'Tauri 配置禁用或缺少安全策略 (security.csp)',
            detail: `${tauriConfRel} 未配置非空 security.csp（或显式设为 null），无法限制脚本与外连资源。`,
            recommendation: "设置 app.security.csp，例如 \"default-src 'self'; script-src 'self'\"。",
          })
        );
      } else {
        tauriHasCsp = true;
        const cspStr = typeof csp === 'string' ? csp : JSON.stringify(csp);
        if (/'unsafe-eval'/i.test(cspStr)) {
          findings.push(
            makeFinding({
              id: 'PKG-DESKTOP-TAURI-CSP-UNSAFE',
              severity: 'P0',
              platform,
              category: 'csp',
              file: tauriConfRel,
              line: findLineNumber(tauriRes.raw, 'unsafe-eval'),
              title: "Tauri security.csp 包含高危 'unsafe-eval'",
              detail: '请移除 Tauri CSP 中的 unsafe-eval。',
            })
          );
        }
      }

      const updater = tc.plugins?.updater || tc.tauri?.updater;
      if (updater && typeof updater === 'object' && updater.active !== false) {
        tauriHasUpdater = true;
        const pubkey = String(updater.pubkey || '').trim();
        if (!pubkey || PLACEHOLDER_TEXT_RE.test(pubkey) || pubkey.length < 16) {
          findings.push(
            makeFinding({
              id: 'PKG-DESKTOP-TAURI-UPDATER-PUBKEY',
              severity: 'P0',
              platform,
              category: 'updater',
              file: tauriConfRel,
              line: findLineNumber(tauriRes.raw, 'updater'),
              title: 'Tauri 自动更新 (updater) 缺少有效的公钥 (pubkey)',
              detail: 'Tauri updater 必须配置签名公钥 pubkey，否则无法校验更新包完整性。',
              recommendation: '使用 tauri signer generate 生成密钥对并在 updater.pubkey 填入公钥。',
            })
          );
        }
      }

      const bundle = tc.bundle || tc.tauri?.bundle;
      if (bundle && typeof bundle === 'object') {
        const hasWinSign = Boolean(bundle.windows?.certificateThumbprint || bundle.windows?.signCommand);
        const hasMacSign = Boolean(bundle.macOS?.signingIdentity || bundle.macOS?.providerShortName);
        tauriHasSigning = hasWinSign || hasMacSign;
        if (bundle.active !== false && !tauriHasSigning && !tauriHasUpdater) {
          findings.push(
            makeFinding({
              id: 'PKG-DESKTOP-TAURI-SIGNING-MISSING',
              severity: 'P1',
              platform,
              category: 'signing',
              file: tauriConfRel,
              title: 'Tauri bundle 未配置代码签名或 updater 公钥',
              detail: '建议配置 macOS signingIdentity / Windows certificateThumbprint 或自动更新 pubkey。',
            })
          );
        }
      }
    }
  }

  return {
    platform,
    findings,
    metrics: {
      runtime,
      usesUserDataApi,
      readonlyWriteHitsCount: readonlyWriteHits.length,
      electronHasSigning,
      electronHasUpdater,
      electronHasCsp,
      tauriHasSigning,
      tauriHasUpdater,
      tauriHasCsp,
    },
  };
}

// ============================================================================
// 3. Browser Extension MV3 Audit
// ============================================================================
function auditExtensionMv3(targetDir, files) {
  const findings = [];
  const platform = 'extension-mv3';

  const manifestCandidates = [
    'manifest.json',
    'public/manifest.json',
    'src/manifest.json',
    'extension/manifest.json',
  ];
  const manifestRel =
    manifestCandidates.find((rel) => fs.existsSync(path.join(targetDir, rel))) ||
    files.find((rel) => path.posix.basename(rel) === 'manifest.json') ||
    null;

  if (!manifestRel) {
    findings.push(
      makeFinding({
        id: 'PKG-MV3-MANIFEST-MISSING',
        severity: 'P0',
        platform,
        category: 'manifest',
        file: 'manifest.json',
        title: '缺少浏览器扩展 manifest.json',
        detail: '未在项目根目录、public/、src/ 或 extension/ 下找到 manifest.json。',
      })
    );
    return {
      platform,
      findings,
      metrics: { manifestVersion: null, permissions: [], hostPermissions: [] },
    };
  }

  const mRes = parseJsonBomSafe(path.join(targetDir, manifestRel));
  if (!mRes.valid) {
    findings.push(
      makeFinding({
        id: 'PKG-MV3-MANIFEST-INVALID',
        severity: 'P0',
        platform,
        category: 'manifest',
        file: manifestRel,
        title: `${manifestRel} JSON 格式无效`,
        detail: `无法解析 ${manifestRel}: ${mRes.error}`,
      })
    );
    return {
      platform,
      findings,
      metrics: { manifestVersion: null, permissions: [], hostPermissions: [] },
    };
  }

  checkEmbeddedSecrets(targetDir, manifestRel, mRes.raw, platform, findings);
  const manifest = mRes.data;

  // manifest_version === 3
  if (manifest.manifest_version !== 3) {
    findings.push(
      makeFinding({
        id: 'PKG-MV3-VERSION',
        severity: 'P0',
        platform,
        category: 'manifest-version',
        file: manifestRel,
        line: findLineNumber(mRes.raw, 'manifest_version'),
        title: `浏览器扩展必须使用 manifest_version: 3（当前为 ${manifest.manifest_version ?? '未声明'}）`,
        detail: 'Chrome Web Store 与主流浏览器已淘汰 MV2，非 MV3 扩展无法通过审核上架。',
        recommendation: '升级至 manifest_version: 3，使用 action、background.service_worker 与 host_permissions。',
      })
    );
  }

  // Legacy MV2 keys check
  const legacyKeys = [];
  if (manifest.browser_action !== undefined) legacyKeys.push('browser_action');
  if (manifest.page_action !== undefined) legacyKeys.push('page_action');
  if (manifest.background && Array.isArray(manifest.background.scripts) && !manifest.background.service_worker) {
    legacyKeys.push('background.scripts');
  }
  if (manifest.background && manifest.background.persistent !== undefined) {
    legacyKeys.push('background.persistent');
  }
  if (legacyKeys.length > 0) {
    findings.push(
      makeFinding({
        id: 'PKG-MV3-LEGACY-KEYS',
        severity: 'P0',
        platform,
        category: 'manifest-version',
        file: manifestRel,
        title: `存在不兼容 MV3 的 MV2 遗留字段 (${legacyKeys.join(', ')})`,
        detail: 'MV3 要求将 browser_action/page_action 替换为 action，将 background.scripts/persistent 替换为 background.service_worker。',
      })
    );
  }

  // Content Security Policy checks
  const csp = manifest.content_security_policy;
  if (typeof csp === 'string') {
    findings.push(
      makeFinding({
        id: 'PKG-MV3-CSP-FORMAT',
        severity: 'P0',
        platform,
        category: 'csp',
        file: manifestRel,
        line: findLineNumber(mRes.raw, 'content_security_policy'),
        title: 'MV3 content_security_policy 不可使用 MV2 字符串格式',
        detail: 'MV3 要求 content_security_policy 为对象格式，如 { "extension_pages": "script-src \'self\'; object-src \'self\'" }。',
      })
    );
    if (/'unsafe-eval'|https?:\/\//i.test(csp)) {
      findings.push(
        makeFinding({
          id: 'PKG-MV3-CSP-UNSAFE',
          severity: 'P0',
          platform,
          category: 'csp',
          file: manifestRel,
          title: "CSP 包含 MV3 禁止的 'unsafe-eval' 或远程脚本地址",
          detail: 'MV3 严格禁止任何远程托管代码或 unsafe-eval。',
        })
      );
    }
  } else if (csp && typeof csp === 'object') {
    const extPages = String(csp.extension_pages || '');
    const sandboxCsp = String(csp.sandbox || '');
    if (/'unsafe-eval'|'unsafe-inline'|https?:\/\/|\bscript-src[^;]*\*/i.test(extPages)) {
      findings.push(
        makeFinding({
          id: 'PKG-MV3-CSP-UNSAFE',
          severity: 'P0',
          platform,
          category: 'csp',
          file: manifestRel,
          line: findLineNumber(mRes.raw, 'extension_pages'),
          title: 'MV3 content_security_policy.extension_pages 包含不安全指令',
          detail: `extension_pages="${extPages}" 含有 'unsafe-eval'、'unsafe-inline'、远程 http(s):// 或通配符 *，MV3 将直接拒绝加载。`,
          recommendation: "设置为 \"script-src 'self'; object-src 'self'\"。",
        })
      );
    }
    if (sandboxCsp && /https?:\/\//i.test(sandboxCsp)) {
      findings.push(
        makeFinding({
          id: 'PKG-MV3-CSP-REMOTE',
          severity: 'P0',
          platform,
          category: 'csp',
          file: manifestRel,
          title: 'MV3 sandbox CSP 禁止引用远程脚本源',
          detail: `sandbox="${sandboxCsp}" 包含远程 http(s):// 地址。`,
        })
      );
    }
  } else {
    findings.push(
      makeFinding({
        id: 'PKG-MV3-CSP-RECOMMEND',
        severity: 'P1',
        platform,
        category: 'csp',
        file: manifestRel,
        title: '建议显式声明 content_security_policy.extension_pages',
        detail: '显式声明 { "extension_pages": "script-src \'self\'; object-src \'self\'" } 可明确锁定 MV3 沙盒策略。',
      })
    );
  }

  // Scan extension source files for remote scripts / eval / new Function and API usage
  const extSourceFiles = files.filter(
    (rel) => !TEST_PATH_RE.test(rel) && /\.(?:[cm]?[jt]sx?|html?)$/i.test(rel)
  );
  const extJsFiles = extSourceFiles.filter((rel) => /\.(?:[cm]?[jt]sx?)$/i.test(rel));
  let combinedExtCode = '';

  for (const rel of extSourceFiles) {
    const content = readTextSafe(path.join(targetDir, rel));
    if (!content) continue;
    if (/\.(?:[cm]?[jt]sx?)$/i.test(rel)) {
      combinedExtCode += `\n${content}`;
    }
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/\.html?$/i.test(rel)) {
        const remoteScript = /<script\b[^>]*\bsrc\s*=\s*(['"])\s*(?:https?:)?\/\/[^'"]+\1/i.exec(line);
        if (remoteScript) {
          findings.push(
            makeFinding({
              id: 'PKG-MV3-REMOTE-SCRIPT',
              severity: 'P0',
              platform,
              category: 'csp',
              file: rel,
              line: i + 1,
              title: 'MV3 禁止加载远程 <script> 脚本',
              detail: `${rel}:${i + 1} 引入了外部脚本 (${remoteScript[0].slice(0, 100)})，MV3 商店审核必拒。`,
              recommendation: '将所需逻辑打包进本地扩展包中，禁止从远程 CDN 动态拉取可执行代码。',
            })
          );
        }
      } else {
        if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) continue;
        if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(line)) {
          findings.push(
            makeFinding({
              id: 'PKG-MV3-EVAL-FORBIDDEN',
              severity: 'P0',
              platform,
              category: 'csp',
              file: rel,
              line: i + 1,
              title: 'MV3 禁止使用 eval() 或 new Function() 动态执行代码',
              detail: `${rel}:${i + 1} 检测到动态代码求值调用，违反 MV3 CSP 规范。`,
            })
          );
        }
      }
    }
  }

  // Permissions & host_permissions checks
  const permissions = Array.isArray(manifest.permissions) ? manifest.permissions.map(String) : [];
  const hostPermissions = Array.isArray(manifest.host_permissions)
    ? manifest.host_permissions.map(String)
    : [];

  const hasHostJustification = Boolean(
    (typeof manifest.host_permissions_justification === 'string' && manifest.host_permissions_justification.trim()) ||
      (typeof manifest.x_host_justification === 'string' && manifest.x_host_justification.trim()) ||
      (typeof manifest.justification === 'string' && manifest.justification.trim())
  );

  for (const perm of permissions) {
    if (/^(?:<all_urls>|https?:\/\/|\*:\/\/)/.test(perm)) {
      findings.push(
        makeFinding({
          id: 'PKG-MV3-HOST-IN-PERMISSIONS',
          severity: 'P0',
          platform,
          category: 'permissions',
          file: manifestRel,
          line: findLineNumber(mRes.raw, perm),
          title: `MV3 中 URL 匹配模式 (${perm}) 必须移至 host_permissions`,
          detail: 'MV3 不允许将主机 URL 规则放在 permissions 数组中。',
        })
      );
    }
    if (EXCESSIVE_MV3_PERMISSIONS.has(perm)) {
      findings.push(
        makeFinding({
          id: 'PKG-MV3-EXCESSIVE-PERMISSION',
          severity: 'P0',
          platform,
          category: 'permissions',
          file: manifestRel,
          line: findLineNumber(mRes.raw, perm),
          title: `声明了高危或不兼容 MV3 的过度权限 (${perm})`,
          detail:
            perm === 'webRequestBlocking'
              ? 'MV3 非企业策略扩展禁止使用 webRequestBlocking，请迁移至 declarativeNetRequest。'
              : 'debugger 权限权限极高，商店审核将严格拦截非开发者工具类扩展。',
        })
      );
    }
  }

  for (const hp of hostPermissions) {
    if (BROAD_HOST_PATTERNS.has(hp)) {
      if (!hasHostJustification) {
        findings.push(
          makeFinding({
            id: 'PKG-MV3-BROAD-HOST-PERMS',
            severity: 'P0',
            platform,
            category: 'permissions',
            file: manifestRel,
            line: findLineNumber(mRes.raw, hp),
            title: `host_permissions 包含过宽全站权限 (${hp}) 且缺少合理性说明`,
            detail: `声明 ${hp} 可访问用户所有网站数据，极易触发 Chrome Web Store 人工复审拒审。`,
            recommendation: '收缩为具体目标域名；若核心功能确实需要全站权限，请在 manifest.json 添加 host_permissions_justification 说明理由或改用 activeTab。',
          })
        );
      } else {
        findings.push(
          makeFinding({
            id: 'PKG-MV3-BROAD-HOST-JUSTIFIED',
            severity: 'P1',
            platform,
            category: 'permissions',
            file: manifestRel,
            title: `已声明宽泛 host_permissions (${hp})（附有理由说明）`,
            detail: '上架提交商店时请务必同步在开发者后台填写一致的单一用途与权限说明。',
          })
        );
      }
    }
  }

  // Unused permissions check when JS source files exist
  const unusedPermissions = [];
  if (extJsFiles.length > 0 && permissions.length > 0) {
    const apiUsageMap = {
      tabs: /\b(?:chrome|browser)\.tabs\b/,
      cookies: /\b(?:chrome|browser)\.cookies\b/,
      history: /\b(?:chrome|browser)\.history\b/,
      bookmarks: /\b(?:chrome|browser)\.bookmarks\b/,
      browsingData: /\b(?:chrome|browser)\.browsingData\b/,
      management: /\b(?:chrome|browser)\.management\b/,
      nativeMessaging: /\b(?:chrome|browser)\.runtime\.(?:connectNative|sendNativeMessage)\b/,
      proxy: /\b(?:chrome|browser)\.proxy\b/,
      privacy: /\b(?:chrome|browser)\.privacy\b/,
      storage: /\b(?:chrome|browser)\.storage\b/,
      alarms: /\b(?:chrome|browser)\.alarms\b/,
      scripting: /\b(?:chrome|browser)\.scripting\b/,
      notifications: /\b(?:chrome|browser)\.notifications\b/,
      contextMenus: /\b(?:chrome|browser)\.contextMenus\b/,
      identity: /\b(?:chrome|browser)\.identity\b/,
      downloads: /\b(?:chrome|browser)\.downloads\b/,
      sidePanel: /\b(?:chrome|browser)\.sidePanel\b/,
      declarativeNetRequest: /\b(?:chrome|browser)\.declarativeNetRequest\b/,
      webNavigation: /\b(?:chrome|browser)\.webNavigation\b/,
      clipboardRead: /\bnavigator\.clipboard\.read|execCommand\s*\(\s*['"]paste['"]\s*\)/,
      clipboardWrite: /\bnavigator\.clipboard\.write|execCommand\s*\(\s*['"]copy['"]\s*\)/,
      geolocation: /\bnavigator\.geolocation\b/,
    };

    for (const perm of permissions) {
      if (perm === 'activeTab' || EXCESSIVE_MV3_PERMISSIONS.has(perm)) continue;
      const usageRe = apiUsageMap[perm];
      if (usageRe && !usageRe.test(combinedExtCode)) {
        unusedPermissions.push(perm);
      }
    }

    if (unusedPermissions.length > 0) {
      const hasUnusedHighRisk = unusedPermissions.some((p) => HIGH_RISK_MV3_PERMISSIONS.has(p));
      findings.push(
        makeFinding({
          id: 'PKG-MV3-UNUSED-PERMISSIONS',
          severity: hasUnusedHighRisk ? 'P0' : 'P1',
          platform,
          category: 'permissions',
          file: manifestRel,
          line: findLineNumber(mRes.raw, unusedPermissions[0]),
          title: `检测到未在源码中使用的高冗余权限: ${unusedPermissions.join(', ')}`,
          detail: `manifest.json 声明了 [${unusedPermissions.join(', ')}]，但在扩展源码中未检测到对应 API 调用，违反最小权限原则。`,
          recommendation: '移除未实际使用的权限声明以降低拒审风险。',
        })
      );
    }
  }

  return {
    platform,
    findings,
    metrics: {
      manifestVersion: manifest.manifest_version ?? null,
      permissions,
      hostPermissions,
      unusedPermissions,
      hasCspObject: Boolean(csp && typeof csp === 'object'),
    },
  };
}

// ============================================================================
// 4. Mobile Audit (Capacitor / React Native / Expo / Flutter / iOS / Android)
// ============================================================================
function parsePlistDictKeys(plistText) {
  const map = new Map();
  if (!plistText) return map;
  const pairRe = /<key>\s*([^<\s]+)\s*<\/key>\s*<(string|integer|true|false)\b[^>]*>([\s\S]*?)<\/\2>|<key>\s*([^<\s]+)\s*<\/key>\s*<(true|false)\s*\/>/gi;
  let m;
  while ((m = pairRe.exec(plistText)) !== null) {
    if (m[1]) {
      map.set(m[1].trim(), m[3].trim());
    } else if (m[4]) {
      map.set(m[4].trim(), m[5].trim());
    }
  }
  return map;
}

function parseCapacitorConfigText(rawText) {
  const out = { appId: null, appName: null, iosInfoPlist: {} };
  if (!rawText) return out;
  const appIdMatch = /\bappId\s*:\s*(['"])([^'"]+)\1/.exec(rawText);
  if (appIdMatch) out.appId = appIdMatch[2].trim();
  const appNameMatch = /\bappName\s*:\s*(['"])([^'"]+)\1/.exec(rawText);
  if (appNameMatch) out.appName = appNameMatch[2].trim();
  return out;
}

function auditMobile(targetDir, files) {
  const findings = [];
  const platform = 'mobile';

  const pkgRes = parseJsonBomSafe(path.join(targetDir, 'package.json'));
  const pkg = pkgRes.valid ? pkgRes.data : null;
  const allDeps = {
    ...(pkg?.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}),
    ...(pkg?.devDependencies && typeof pkg.devDependencies === 'object' ? pkg.devDependencies : {}),
  };

  const capJsonRes = fs.existsSync(path.join(targetDir, 'capacitor.config.json'))
    ? parseJsonBomSafe(path.join(targetDir, 'capacitor.config.json'))
    : null;
  const capScriptRel = ['capacitor.config.ts', 'capacitor.config.js'].find((rel) =>
    fs.existsSync(path.join(targetDir, rel))
  );
  const capScriptText = capScriptRel ? readTextSafe(path.join(targetDir, capScriptRel)) : null;

  const appJsonRel = ['app.json', 'app.config.json'].find((rel) =>
    fs.existsSync(path.join(targetDir, rel))
  );
  const appJsonRes = appJsonRel ? parseJsonBomSafe(path.join(targetDir, appJsonRel)) : null;

  const pubspecText = readTextSafe(path.join(targetDir, 'pubspec.yaml'));
  const androidManifestRel =
    files.find((rel) => /(?:^|\/)AndroidManifest\.xml$/i.test(rel)) || null;
  const androidManifestText = androidManifestRel
    ? readTextSafe(path.join(targetDir, androidManifestRel))
    : null;
  const buildGradleRel =
    files.find((rel) => /(?:^|\/)app\/build\.gradle(?:\.kts)?$/i.test(rel)) ||
    files.find((rel) => /(?:^|\/)build\.gradle(?:\.kts)?$/i.test(rel)) ||
    null;
  const buildGradleText = buildGradleRel ? readTextSafe(path.join(targetDir, buildGradleRel)) : null;

  const infoPlistRel =
    files.find((rel) => /(?:^|\/)Info\.plist$/i.test(rel) && !/Tests\//i.test(rel)) || null;
  const infoPlistText = infoPlistRel ? readTextSafe(path.join(targetDir, infoPlistRel)) : null;
  const plistMap = parsePlistDictKeys(infoPlistText);

  const pbxprojRel = files.find((rel) => /project\.pbxproj$/i.test(rel)) || null;
  const pbxprojText = pbxprojRel ? readTextSafe(path.join(targetDir, pbxprojRel)) : null;

  let framework = null;
  if (capJsonRes || capScriptRel || allDeps['@capacitor/core']) framework = 'capacitor';
  else if (appJsonRes?.valid && appJsonRes.data.expo) framework = 'expo';
  else if (allDeps['react-native'] || (appJsonRes?.valid && (appJsonRes.data.name || appJsonRes.data.displayName))) {
    framework = 'react-native';
  } else if (pubspecText && /\bflutter\s*:/i.test(pubspecText)) framework = 'flutter';
  else if (infoPlistRel && androidManifestRel) framework = 'ios+android';
  else if (infoPlistRel) framework = 'ios';
  else if (androidManifestRel) framework = 'android';

  if (!framework) {
    findings.push(
      makeFinding({
        id: 'PKG-MOBILE-MANIFEST-MISSING',
        severity: 'P0',
        platform,
        category: 'manifest',
        file: 'app.json',
        title: '未检测到移动端工程配置 (Capacitor / React Native / Expo / Flutter / iOS / Android)',
        detail: '未发现 capacitor.config.*、app.json、pubspec.yaml、AndroidManifest.xml 或 Info.plist。',
      })
    );
    return { platform, findings, metrics: { framework: null } };
  }

  if (capJsonRes && !capJsonRes.valid) {
    findings.push(
      makeFinding({
        id: 'PKG-MOBILE-CAP-INVALID',
        severity: 'P0',
        platform,
        category: 'manifest',
        file: 'capacitor.config.json',
        title: 'capacitor.config.json JSON 格式无效',
        detail: capJsonRes.error,
      })
    );
  } else if (capJsonRes?.raw) {
    checkEmbeddedSecrets(targetDir, 'capacitor.config.json', capJsonRes.raw, platform, findings);
  }
  if (appJsonRes && !appJsonRes.valid) {
    findings.push(
      makeFinding({
        id: 'PKG-MOBILE-APPJSON-INVALID',
        severity: 'P0',
        platform,
        category: 'manifest',
        file: appJsonRel,
        title: `${appJsonRel} JSON 格式无效`,
        detail: appJsonRes.error,
      })
    );
  } else if (appJsonRes?.raw) {
    checkEmbeddedSecrets(targetDir, appJsonRel, appJsonRes.raw, platform, findings);
  }

  // 1. Extract bundleId / applicationId / package
  const appObj = appJsonRes?.valid ? appJsonRes.data : {};
  const expoObj = appObj.expo && typeof appObj.expo === 'object' ? appObj.expo : {};
  const capObj = capJsonRes?.valid ? capJsonRes.data : parseCapacitorConfigText(capScriptText);

  const bundleCandidates = [];
  if (capObj?.appId) {
    bundleCandidates.push({ id: String(capObj.appId).trim(), file: capScriptRel || 'capacitor.config.json', kind: 'appId' });
  }
  if (expoObj.ios?.bundleIdentifier) {
    bundleCandidates.push({ id: String(expoObj.ios.bundleIdentifier).trim(), file: appJsonRel, kind: 'ios.bundleIdentifier' });
  }
  if (expoObj.android?.package) {
    bundleCandidates.push({ id: String(expoObj.android.package).trim(), file: appJsonRel, kind: 'android.package' });
  }
  for (const field of ['bundleId', 'bundleIdentifier', 'applicationId', 'package']) {
    if (typeof appObj[field] === 'string' && appObj[field].trim()) {
      bundleCandidates.push({ id: appObj[field].trim(), file: appJsonRel, kind: field });
    }
  }
  if (buildGradleText) {
    const appIdM = /\bapplicationId\s*(?:=|\s)\s*['"]([^'"]+)['"]/.exec(buildGradleText);
    if (appIdM) {
      bundleCandidates.push({ id: appIdM[1].trim(), file: buildGradleRel, kind: 'applicationId' });
    } else {
      const nsM = /\bnamespace\s*(?:=|\s)\s*['"]([^'"]+)['"]/.exec(buildGradleText);
      if (nsM) {
        bundleCandidates.push({ id: nsM[1].trim(), file: buildGradleRel, kind: 'namespace' });
      }
    }
  }
  if (androidManifestText) {
    const pkgM = /\bpackage\s*=\s*['"]([^'"]+)['"]/.exec(androidManifestText);
    if (pkgM) {
      bundleCandidates.push({ id: pkgM[1].trim(), file: androidManifestRel, kind: 'package' });
    }
  }
  if (plistMap.has('CFBundleIdentifier')) {
    let cfId = plistMap.get('CFBundleIdentifier');
    if (cfId === '$(PRODUCT_BUNDLE_IDENTIFIER)' && pbxprojText) {
      const pbxM = /\bPRODUCT_BUNDLE_IDENTIFIER\s*=\s*([^;\r\n]+);/.exec(pbxprojText);
      if (pbxM) {
        cfId = pbxM[1].replace(/^["']|["']$/g, '').trim();
      }
    }
    if (cfId && !cfId.startsWith('$(')) {
      bundleCandidates.push({ id: cfId, file: infoPlistRel, kind: 'CFBundleIdentifier' });
    }
  }

  const primaryBundleId = bundleCandidates[0]?.id || null;
  if (bundleCandidates.length === 0) {
    findings.push(
      makeFinding({
        id: 'PKG-MOBILE-BUNDLE-ID-MISSING',
        severity: 'P0',
        platform,
        category: 'identity',
        file: appJsonRel || capScriptRel || androidManifestRel || infoPlistRel || 'package.json',
        title: '移动端工程缺少 bundleId / applicationId / package 标识',
        detail: '未检测到有效的 iOS bundleIdentifier / CFBundleIdentifier 或 Android applicationId / package。',
        recommendation: '配置唯一反向域名应用标识（如 com.yourbrand.appname）。',
      })
    );
  } else {
    for (const cand of bundleCandidates) {
      if (PLACEHOLDER_BUNDLE_ID_RE.test(cand.id)) {
        findings.push(
          makeFinding({
            id: 'PKG-MOBILE-BUNDLE-ID-PLACEHOLDER',
            severity: 'P0',
            platform,
            category: 'identity',
            file: cand.file,
            title: `应用包名/Bundle ID 为默认示例占位值 (${cand.id})`,
            detail: `${cand.file} 中的 ${cand.kind}="${cand.id}" 属于示例/模板占位值，无法通过 App Store 或 Google Play 审核。`,
            recommendation: '修改为自有唯一反向域名标识（如 com.acme.myapp）。',
          })
        );
      } else if (!/^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_-]+)+$/.test(cand.id)) {
        findings.push(
          makeFinding({
            id: 'PKG-MOBILE-BUNDLE-ID-INVALID',
            severity: 'P0',
            platform,
            category: 'identity',
            file: cand.file,
            title: `应用包名/Bundle ID 格式无效 (${cand.id})`,
            detail: `${cand.kind}="${cand.id}" 不符合反向域名格式要求（需至少两段点分标识符）。`,
          })
        );
      }
    }
  }

  // 2. Version & Build Number validation
  let versionStr = null;
  let versionFile = appJsonRel || 'package.json';
  let buildNumRaw = null;
  let buildNumFile = appJsonRel || 'package.json';

  if (expoObj.version || appObj.version) {
    versionStr = String(expoObj.version || appObj.version).trim();
    versionFile = appJsonRel;
  } else if (plistMap.has('CFBundleShortVersionString') && !plistMap.get('CFBundleShortVersionString').startsWith('$(')) {
    versionStr = plistMap.get('CFBundleShortVersionString');
    versionFile = infoPlistRel;
  } else if (buildGradleText && /\bversionName\s*(?:=|\s)\s*['"]([^'"]+)['"]/.test(buildGradleText)) {
    versionStr = /\bversionName\s*(?:=|\s)\s*['"]([^'"]+)['"]/.exec(buildGradleText)[1];
    versionFile = buildGradleRel;
  } else if (androidManifestText && /\bandroid:versionName\s*=\s*['"]([^'"]+)['"]/.test(androidManifestText)) {
    versionStr = /\bandroid:versionName\s*=\s*['"]([^'"]+)['"]/.exec(androidManifestText)[1];
    versionFile = androidManifestRel;
  } else if (pubspecText && /^version\s*:\s*([^\s+#]+)/m.test(pubspecText)) {
    const pubVerM = /^version\s*:\s*([^\s+#]+)/m.exec(pubspecText);
    const fullVer = pubVerM[1].trim();
    const plusIdx = fullVer.indexOf('+');
    if (plusIdx > 0) {
      versionStr = fullVer.slice(0, plusIdx);
      buildNumRaw = fullVer.slice(plusIdx + 1);
      buildNumFile = 'pubspec.yaml';
    } else {
      versionStr = fullVer;
    }
    versionFile = 'pubspec.yaml';
  } else if (pkg?.version) {
    versionStr = String(pkg.version).trim();
    versionFile = 'package.json';
  }

  if (!versionStr || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(versionStr)) {
    findings.push(
      makeFinding({
        id: 'PKG-MOBILE-VERSION-INVALID',
        severity: 'P0',
        platform,
        category: 'version',
        file: versionFile,
        title: `移动端版本号缺失或不符合语义化版本规范 (${versionStr || '缺失'})`,
        detail: 'App Store / Google Play 要求提供标准数字语义化版本（如 1.0.0）。',
      })
    );
  }

  // Extract build number / versionCode
  const buildCandidates = [];
  if (buildNumRaw !== null) {
    buildCandidates.push({ val: buildNumRaw, file: buildNumFile, kind: 'pubspec +build' });
  }
  if (expoObj.ios?.buildNumber !== undefined) {
    buildCandidates.push({ val: String(expoObj.ios.buildNumber).trim(), file: appJsonRel, kind: 'ios.buildNumber' });
  }
  if (expoObj.android?.versionCode !== undefined) {
    buildCandidates.push({ val: String(expoObj.android.versionCode).trim(), file: appJsonRel, kind: 'android.versionCode' });
  }
  for (const bf of ['buildNumber', 'versionCode']) {
    if (appObj[bf] !== undefined) {
      buildCandidates.push({ val: String(appObj[bf]).trim(), file: appJsonRel, kind: bf });
    }
  }
  if (plistMap.has('CFBundleVersion') && !plistMap.get('CFBundleVersion').startsWith('$(')) {
    buildCandidates.push({ val: plistMap.get('CFBundleVersion'), file: infoPlistRel, kind: 'CFBundleVersion' });
  }
  if (buildGradleText && /\bversionCode\s*(?:=|\s)\s*([^\s\r\n]+)/.test(buildGradleText)) {
    buildCandidates.push({
      val: /\bversionCode\s*(?:=|\s)\s*([^\s\r\n]+)/.exec(buildGradleText)[1].replace(/['"]/g, ''),
      file: buildGradleRel,
      kind: 'versionCode',
    });
  }
  if (androidManifestText && /\bandroid:versionCode\s*=\s*['"]([^'"]+)['"]/.test(androidManifestText)) {
    buildCandidates.push({
      val: /\bandroid:versionCode\s*=\s*['"]([^'"]+)['"]/.exec(androidManifestText)[1],
      file: androidManifestRel,
      kind: 'android:versionCode',
    });
  }

  if (buildCandidates.length === 0) {
    findings.push(
      makeFinding({
        id: 'PKG-MOBILE-BUILD-NUMBER-MISSING',
        severity: 'P0',
        platform,
        category: 'version',
        file: appJsonRel || infoPlistRel || buildGradleRel || 'package.json',
        title: '缺少移动端构建号 (buildNumber / versionCode / CFBundleVersion)',
        detail: '每次提交商店审核都必须携带且递增数字构建号，未显式声明会导致重复版本上传被拒。',
        recommendation: '配置 ios.buildNumber / android.versionCode、CFBundleVersion 或 pubspec.yaml version: x.y.z+N。',
      })
    );
  } else {
    for (const bc of buildCandidates) {
      const isAndroidCode = bc.kind.toLowerCase().includes('versioncode');
      const validFormat = isAndroidCode ? /^[1-9]\d*$/.test(bc.val) : /^\d+(?:\.\d+)*$/.test(bc.val) && Number.parseFloat(bc.val) > 0;
      if (!validFormat) {
        findings.push(
          makeFinding({
            id: 'PKG-MOBILE-BUILD-NUMBER-INVALID',
            severity: 'P0',
            platform,
            category: 'version',
            file: bc.file,
            title: `移动端构建号无效 (${bc.kind}=${bc.val})`,
            detail: `${bc.kind} 必须为正整数或数字构建号（>= 1）。`,
          })
        );
      }
    }
  }

  // 3. Privacy usage descriptions (NS*UsageDescription)
  const requiredUsageKeys = new Map(); // key -> Set<reason>
  const addRequiredUsage = (key, reason) => {
    if (!requiredUsageKeys.has(key)) requiredUsageKeys.set(key, new Set());
    requiredUsageKeys.get(key).add(reason);
  };

  // Detect from dependencies / expo plugins / app.json permissions
  const depNames = Object.keys(allDeps);
  const expoPluginsText = JSON.stringify(expoObj.plugins || []);
  const appPermsText = JSON.stringify([...(expoObj.android?.permissions || []), ...(appObj.permissions || [])]);
  const combinedConfigText = `${depNames.join(' ')}\n${expoPluginsText}\n${appPermsText}\n${pubspecText || ''}\n${androidManifestText || ''}`;

  const capabilityRules = [
    {
      usageKey: 'NSCameraUsageDescription',
      pattern: /\b(?:CAMERA|expo-camera|react-native-camera|react-native-vision-camera|@capacitor\/camera|image_picker|camera)\b/i,
      reason: '相机权限/SDK',
    },
    {
      usageKey: 'NSPhotoLibraryUsageDescription',
      pattern: /\b(?:READ_MEDIA_IMAGES|READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE|PHOTO_LIBRARY|expo-image-picker|expo-media-library|react-native-image-picker|@capacitor\/camera|image_picker|photo_manager)\b/i,
      reason: '相册/媒体库权限/SDK',
    },
    {
      usageKey: 'NSLocationWhenInUseUsageDescription',
      pattern: /\b(?:ACCESS_FINE_LOCATION|ACCESS_COARSE_LOCATION|LOCATION|expo-location|@capacitor\/geolocation|@react-native-community\/geolocation|react-native-geolocation-service|geolocator)\b/i,
      reason: '定位权限/SDK',
    },
    {
      usageKey: 'NSMicrophoneUsageDescription',
      pattern: /\b(?:RECORD_AUDIO|MICROPHONE|expo-av|expo-audio|react-native-audio|record)\b/i,
      reason: '麦克风录音权限/SDK',
    },
    {
      usageKey: 'NSContactsUsageDescription',
      pattern: /\b(?:READ_CONTACTS|expo-contacts|react-native-contacts|flutter_contacts)\b/i,
      reason: '通讯录权限/SDK',
    },
    {
      usageKey: 'NSBluetoothAlwaysUsageDescription',
      pattern: /\b(?:BLUETOOTH_SCAN|BLUETOOTH_CONNECT|react-native-ble|flutter_blue)\b/i,
      reason: '蓝牙权限/SDK',
    },
    {
      usageKey: 'NSFaceIDUsageDescription',
      pattern: /\b(?:USE_BIOMETRIC|USE_FINGERPRINT|expo-local-authentication|react-native-biometrics|local_auth)\b/i,
      reason: '生物识别/FaceID SDK',
    },
  ];

  for (const rule of capabilityRules) {
    if (rule.pattern.test(combinedConfigText)) {
      addRequiredUsage(rule.usageKey, rule.reason);
    }
  }

  // Also scan source files for camera/geolocation/image-picker calls
  const mobileSrcFiles = files.filter(
    (rel) => !TEST_PATH_RE.test(rel) && /\.(?:[cm]?[jt]sx?|dart|swift|kt|java)$/i.test(rel)
  );
  for (const rel of mobileSrcFiles) {
    const content = readTextSafe(path.join(targetDir, rel));
    if (!content) continue;
    if (/\b(?:Camera\.getPhoto|launchCamera|getCameraPermissions|getUserMedia)\b/.test(content)) {
      addRequiredUsage('NSCameraUsageDescription', `源码调用 (${rel})`);
    }
    if (/\b(?:launchImageLibrary|pickImages|ImagePicker)\b/.test(content)) {
      addRequiredUsage('NSPhotoLibraryUsageDescription', `源码调用 (${rel})`);
    }
    if (/\b(?:Geolocation\.getCurrentPosition|getCurrentPositionAsync|requestForegroundPermissionsAsync)\b/.test(content)) {
      addRequiredUsage('NSLocationWhenInUseUsageDescription', `源码调用 (${rel})`);
    }
  }

  // Collect declared NS*UsageDescription strings from Info.plist and app.json expo.ios.infoPlist
  const declaredUsage = new Map();
  for (const [k, v] of plistMap.entries()) {
    if (/^NS.+UsageDescription$/.test(k)) {
      declaredUsage.set(k, { value: v, file: infoPlistRel });
    }
  }
  const expoIosPlist = expoObj.ios?.infoPlist;
  if (expoIosPlist && typeof expoIosPlist === 'object') {
    for (const [k, v] of Object.entries(expoIosPlist)) {
      if (/^NS.+UsageDescription$/.test(k)) {
        declaredUsage.set(k, { value: String(v ?? '').trim(), file: appJsonRel });
      }
    }
  }
  if (appObj.iosInfoPlist && typeof appObj.iosInfoPlist === 'object') {
    for (const [k, v] of Object.entries(appObj.iosInfoPlist)) {
      if (/^NS.+UsageDescription$/.test(k)) {
        declaredUsage.set(k, { value: String(v ?? '').trim(), file: appJsonRel });
      }
    }
  }

  const isPureNativeAndroidOnly =
    framework === 'android' && !infoPlistRel && !appJsonRel && !capJsonRes && !capScriptRel && !pubspecText;

  if (!isPureNativeAndroidOnly) {
    const usageTargetFile = infoPlistRel || appJsonRel || capScriptRel || 'ios/App/Info.plist';
    for (const [usageKey, reasons] of requiredUsageKeys.entries()) {
      const entry = declaredUsage.get(usageKey);
      if (!entry) {
        findings.push(
          makeFinding({
            id: 'PKG-MOBILE-PRIVACY-USAGE-MISSING',
            severity: 'P0',
            platform,
            category: 'privacy',
            file: usageTargetFile,
            title: `缺少必填隐私权限用途描述 ${usageKey}`,
            detail: `检测到 ${[...reasons].join('、')}，但未在 Info.plist 或 expo.ios.infoPlist 中声明 ${usageKey}，App Store 审核将被自动拒审 (ITMS-90683)。`,
            recommendation: `补充清晰的 ${usageKey} 中文/英文场景说明（如“用于拍摄头像或扫码上传”）。`,
          })
        );
      } else if (!entry.value || entry.value.length < 4 || PLACEHOLDER_TEXT_RE.test(entry.value)) {
        findings.push(
          makeFinding({
            id: 'PKG-MOBILE-PRIVACY-USAGE-EMPTY',
            severity: 'P0',
            platform,
            category: 'privacy',
            file: entry.file,
            title: `隐私权限用途描述 ${usageKey} 为空或过于简略`,
            detail: `${entry.file} 中的 ${usageKey}="${entry.value}" 无实际业务用途说明，易被商店审核驳回。`,
          })
        );
      }
    }
  }

  // Validate any declared usage strings aren't empty placeholders
  for (const [usageKey, entry] of declaredUsage.entries()) {
    if (requiredUsageKeys.has(usageKey)) continue;
    if (!entry.value || PLACEHOLDER_TEXT_RE.test(entry.value)) {
      findings.push(
        makeFinding({
          id: 'PKG-MOBILE-PRIVACY-USAGE-EMPTY',
          severity: 'P0',
          platform,
          category: 'privacy',
          file: entry.file,
          title: `已声明的隐私描述 ${usageKey} 为空或占位文案`,
          detail: `${entry.file} 中的 ${usageKey} 不能为空或占位符。`,
        })
      );
    }
  }

  if (androidManifestText && /android:usesCleartextTraffic\s*=\s*['"]true['"]/i.test(androidManifestText)) {
    findings.push(
      makeFinding({
        id: 'PKG-MOBILE-ANDROID-CLEARTEXT',
        severity: 'P1',
        platform,
        category: 'security',
        file: androidManifestRel,
        line: findLineNumber(androidManifestText, 'usesCleartextTraffic'),
        title: 'AndroidManifest.xml 开启了明文 HTTP 流量 (usesCleartextTraffic="true")',
        detail: '正式上架建议关闭明文 HTTP 允许并强制全站 HTTPS。',
      })
    );
  }

  return {
    platform,
    findings,
    metrics: {
      framework,
      bundleId: primaryBundleId,
      version: versionStr,
      buildNumber: buildCandidates[0]?.val || null,
      requiredUsageDescriptions: [...requiredUsageKeys.keys()],
      declaredUsageDescriptions: [...declaredUsage.keys()],
    },
  };
}

function runPlatformAudit(platform, targetDir, files) {
  if (platform === 'miniprogram') return auditMiniprogram(targetDir, files);
  if (platform === 'desktop') return auditDesktop(targetDir, files);
  if (platform === 'extension-mv3') return auditExtensionMv3(targetDir, files);
  if (platform === 'mobile') return auditMobile(targetDir, files);
  throw new Error(`未知打包平台: ${platform}`);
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
      console.log(
        JSON.stringify(
          {
            ok: false,
            platform: opts.platforms.length === 1 ? opts.platforms[0] : opts.platforms.join(',') || null,
            findings: [
              makeFinding({
                id: 'PKG-TARGET-INVALID',
                severity: 'P0',
                platform: opts.platforms[0] || 'unknown',
                category: 'target',
                file: opts.target,
                title: msg,
                detail: msg,
              }),
            ],
            summary: { totalFindings: 1, p0Count: 1, p1Count: 0, p2Count: 0, blockers: 1, warnings: 0 },
          },
          null,
          2
        )
      );
    } else {
      console.error(`❌ ${msg}`);
    }
    process.exit(1);
  }

  const files = collectProjectFiles(opts.target);
  const detectedPlatforms = detectPlatforms(opts.target, files);
  const platformsToRun = opts.platforms.length > 0 ? opts.platforms : detectedPlatforms;

  if (platformsToRun.length === 0) {
    const result = {
      ok: true,
      platform: null,
      platforms: [],
      detectedPlatforms: [],
      targetDir: normalizePathSlashes(opts.target),
      findings: [],
      summary: {
        status: 'not-applicable',
        message: '未在目标目录检测到非 Web 端打包清单（miniprogram / desktop / extension-mv3 / mobile）',
        totalFindings: 0,
        p0Count: 0,
        p1Count: 0,
        p2Count: 0,
        blockers: 0,
        warnings: 0,
        platformsChecked: [],
        platformReports: {},
      },
    };
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log('=== Dev Coach 非 Web 多端分发打包门禁 (packaging-gate) ===');
      console.log(`目标目录: ${result.targetDir}`);
      console.log('ℹ️ 未检测到小程序、桌面端、浏览器插件 MV3 或移动端工程清单（跳过）。');
    }
    process.exit(0);
  }

  const reports = platformsToRun.map((p) => runPlatformAudit(p, opts.target, files));
  const allFindings = reports.flatMap((r) => r.findings);
  const p0Count = allFindings.filter((f) => f.severity === 'P0').length;
  const p1Count = allFindings.filter((f) => f.severity === 'P1').length;
  const p2Count = allFindings.filter((f) => f.severity === 'P2').length;
  const ok = p0Count === 0;

  const platformReports = {};
  for (const r of reports) {
    const rP0 = r.findings.filter((f) => f.severity === 'P0').length;
    const rP1 = r.findings.filter((f) => f.severity === 'P1').length;
    platformReports[r.platform] = {
      ok: rP0 === 0,
      p0Count: rP0,
      p1Count: rP1,
      ...r.metrics,
    };
  }

  const rawResult = {
    ok,
    platform: platformsToRun.length === 1 ? platformsToRun[0] : platformsToRun.join(','),
    platforms: platformsToRun,
    detectedPlatforms,
    targetDir: normalizePathSlashes(opts.target),
    findings: allFindings,
    summary: {
      status: ok ? 'passed' : 'blocked',
      totalFindings: allFindings.length,
      p0Count,
      p1Count,
      p2Count,
      blockers: p0Count,
      warnings: p1Count + p2Count,
      platformsChecked: platformsToRun,
      platformReports,
    },
  };

  const result = scrubObject(rawResult);

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    process.exit(ok ? 0 : 1);
  }

  console.log('=== Dev Coach 非 Web 多端分发打包门禁 (packaging-gate) ===');
  console.log(`目标目录: ${result.targetDir} | 平台: ${platformsToRun.join(', ')}`);
  if (allFindings.length === 0) {
    console.log('✅ 所有非 Web 端打包、权限、隐私与签名基线检查均已通过。');
    process.exit(0);
  }

  for (const f of result.findings) {
    const icon = f.severity === 'P0' ? '❌' : '⚠️';
    console.log(`${icon} [${f.severity}] ${f.id} (${f.platform} · ${f.file}:${f.line}) ${f.title}`);
    console.log(`   ${f.detail}`);
    if (f.recommendation) {
      console.log(`   建议: ${f.recommendation}`);
    }
  }
  console.log(`\n汇总: P0 阻断=${p0Count}, P1 提醒=${p1Count}, P2 建议=${p2Count}`);
  process.exit(ok ? 0 : 1);
}

main();
