import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { HIGH_CONFIDENCE_SECRET_RULES } from './constants.mjs';

export const SECRET_KEY_NAME_RE =
  /(?:password|passwd|secret|api_?key|access_?token|auth_?token|private_?key|client_secret|secret_key|db_pass|token|credential|dsn|proxy_?authorization|authorization)/i;
export const CREDENTIAL_URI_VAL_RE = /:\/\/[^@\s]+@/;
export const PLACEHOLDER_VAL_RE =
  /^(?:<[^>]+>|your[_-]?.*|changeme|replace[_-]?me|placeholder|todo|example|dummy|test[_-]?(?:key|secret|token)|xxx+|0{6,})$/i;

export function stripInlineEnvCommentAndQuotes(rawVal) {
  const s = String(rawVal || '').trim();
  if (!s) return '';
  let inSingle = false;
  let inDouble = false;
  let closedQuoteAt = -1;
  let cutAt = -1;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (inDouble) {
      if (ch === '\\' && i + 1 < s.length) {
        i += 1;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
        closedQuoteAt = i;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
        closedQuoteAt = i;
      }
      continue;
    }
    if (ch === '"' && (i === 0 || /\s/.test(s[i - 1]))) {
      inDouble = true;
      continue;
    }
    if (ch === "'" && (i === 0 || /\s/.test(s[i - 1]))) {
      inSingle = true;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(s[i - 1]) || closedQuoteAt === i - 1)) {
      cutAt = i;
      break;
    }
  }
  let val = (cutAt >= 0 ? s.slice(0, cutAt) : s).trim();
  if (
    (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
    (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
  ) {
    val = val.slice(1, -1).trim();
  }
  return val;
}

export function parseEnvKeysSafe(rawText, { keepNonSecretExample = false } = {}) {
  const entries = [];
  const seen = new Set();
  for (const rawLine of String(rawText || '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const trimmed = rawLine.replace(/^\uFEFF/, '').trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!m) continue;
    const key = m[1];
    const val = stripInlineEnvCommentAndQuotes(m[2]);
    const isSecret =
      SECRET_KEY_NAME_RE.test(key) ||
      CREDENTIAL_URI_VAL_RE.test(val) ||
      HIGH_CONFIDENCE_SECRET_RULES.some((rule) => rule.regex.test(val));
    const isEmpty = val.length === 0;
    const isPlaceholder = !isEmpty && PLACEHOLDER_VAL_RE.test(val);
    const item = {
      key,
      isSecret,
      isEmpty,
      isPlaceholder,
      safeExample:
        keepNonSecretExample && !isSecret && !isEmpty && !isPlaceholder && val.length <= 64
          ? val
          : null,
    };
    if (!seen.has(key)) {
      seen.add(key);
      entries.push(item);
    }
  }
  return entries;
}

export function checkGitignoreCoversEnv(inspectDir) {
  const giPath = path.join(inspectDir, '.gitignore');
  if (!fs.existsSync(giPath)) return false;
  try {
    const lines = fs.readFileSync(giPath, 'utf8').split(/\r?\n/);
    let covered = false;
    for (const rawLine of lines) {
      const line = rawLine.replace(/^\uFEFF/, '').trim();
      if (!line || line.startsWith('#')) continue;
      if (/^!(?:\*\*\/|\/)?\.env\*?$/.test(line)) {
        covered = false;
        continue;
      }
      if (/^(?:\*\*\/|\/)?\.env\*?$/.test(line)) {
        covered = true;
      }
    }
    return covered;
  } catch {
    return false;
  }
}

export function inspectEnvFileDiff(inspectDir) {
  const envTemplates = ['.env.example', '.env.sample', '.env.template'];
  const templatePath = envTemplates.find((f) => fs.existsSync(path.join(inspectDir, f))) || null;
  const envExists = fs.existsSync(path.join(inspectDir, '.env'));
  const gitignoreCoversEnv = checkGitignoreCoversEnv(inspectDir);

  let templateEntries = [];
  if (templatePath) {
    try {
      templateEntries = parseEnvKeysSafe(fs.readFileSync(path.join(inspectDir, templatePath), 'utf8'), {
        keepNonSecretExample: true,
      });
    } catch {
      templateEntries = [];
    }
  }

  const envMap = new Map();
  if (envExists) {
    try {
      const envEntries = parseEnvKeysSafe(fs.readFileSync(path.join(inspectDir, '.env'), 'utf8'), {
        keepNonSecretExample: false,
      });
      for (const entry of envEntries) {
        envMap.set(entry.key, { isEmpty: entry.isEmpty, isPlaceholder: entry.isPlaceholder });
      }
    } catch {
      // ignore unreadable .env
    }
  }

  const missingKeys = [];
  const placeholderKeys = [];
  let configuredCount = 0;

  for (const tpl of templateEntries) {
    if (!envExists) {
      missingKeys.push(tpl.key);
      continue;
    }
    if (!envMap.has(tpl.key)) {
      missingKeys.push(tpl.key);
    } else {
      const cur = envMap.get(tpl.key);
      if (cur.isEmpty || cur.isPlaceholder) {
        placeholderKeys.push(tpl.key);
      } else {
        configuredCount += 1;
      }
    }
  }
  if (envExists && templateEntries.length === 0) {
    for (const [key, cur] of envMap.entries()) {
      if (cur.isEmpty || cur.isPlaceholder) {
        placeholderKeys.push(key);
      } else {
        configuredCount += 1;
      }
    }
  }

  return {
    templatePath,
    envExists,
    gitignoreCoversEnv,
    templateEntries,
    missingKeys,
    placeholderKeys,
    configuredCount,
  };
}

export function buildEnvWizard({
  techStack,
  commands,
  envGaps,
  envDiff,
  pyInstallCmd = null,
  nodeInstallCmd = null,
}) {
  const secretSafetyRule =
    '所有敏感凭据值统一使用 <REDACTED> 脱敏，严禁在对话、日志、缓存、报告或 Git 提交中回显/保存真实密钥';
  const steps = [];

  const runtimeGaps = envGaps.filter((g) => g.includes('PATH 中未检测到'));
  if (runtimeGaps.length > 0) {
    const verifyCmds = [];
    if (techStack.includes('Node.js')) verifyCmds.push('node -v');
    if (techStack.includes('Python')) verifyCmds.push('python --version');
    if (techStack.includes('Go')) verifyCmds.push('go version');
    if (techStack.includes('Rust')) verifyCmds.push('cargo --version');
    steps.push({
      step: steps.length + 1,
      kind: 'runtime',
      title: '补齐本机运行环境',
      detail: runtimeGaps.join('；'),
      command: verifyCmds.join(' && ') || 'node -v',
      requiresConfirm: true,
    });
  }

  if ((envDiff.templatePath || envDiff.envExists) && !envDiff.gitignoreCoversEnv) {
    steps.push({
      step: steps.length + 1,
      kind: 'gitignore',
      title: '先在 .gitignore 中忽略 .env（防密钥误提交）',
      detail: '填写或生成任何真实密钥前，必须确保 .env 已被 .gitignore 忽略（不覆盖已有规则）',
      command: 'echo ".env" >> .gitignore',
      requiresConfirm: true,
    });
  }

  const needsEnvAction =
    (envDiff.templatePath && !envDiff.envExists) ||
    envDiff.missingKeys.length > 0 ||
    envDiff.placeholderKeys.length > 0;
  if (needsEnvAction) {
    const keysToFill = [];
    const tplMap = new Map(envDiff.templateEntries.map((e) => [e.key, e]));
    for (const k of envDiff.missingKeys) {
      const info = tplMap.get(k);
      const isSecret = info ? info.isSecret : SECRET_KEY_NAME_RE.test(k);
      keysToFill.push({
        key: k,
        reason: 'missing',
        isSecret,
        suggestedPlaceholder: isSecret ? '<REDACTED>' : info?.safeExample || '<待填写>',
      });
    }
    for (const k of envDiff.placeholderKeys) {
      const info = tplMap.get(k);
      const isSecret = info ? info.isSecret : SECRET_KEY_NAME_RE.test(k);
      keysToFill.push({
        key: k,
        reason: 'placeholder',
        isSecret,
        suggestedPlaceholder: isSecret ? '<REDACTED>' : info?.safeExample || '<待填写>',
      });
    }
    steps.push({
      step: steps.length + 1,
      kind: 'env',
      title: envDiff.envExists ? '补全本地 .env 缺失或占位变量' : `从 ${envDiff.templatePath} 初始化本地 .env`,
      detail: `涉及 ${keysToFill.length} 个变量（敏感项请用户在本地 .env 自行填入真实值，向导内统一显示为 <REDACTED>）`,
      templatePath: envDiff.templatePath,
      targetPath: '.env',
      action: envDiff.envExists ? 'complete-keys' : 'create-from-template',
      keysToFill,
      requiresConfirm: true,
    });
  }

  const missingNodeModules = envGaps.some((g) => g.includes('node_modules'));
  const missingVenv = envGaps.some((g) => g.includes('虚拟环境'));
  const depGaps = envGaps.filter((g) => g.includes('node_modules') || g.includes('虚拟环境'));
  if (depGaps.length > 0) {
    const installParts = [];
    if (missingNodeModules && nodeInstallCmd) {
      installParts.push(nodeInstallCmd);
    }
    if (missingVenv) {
      installParts.push(pyInstallCmd || 'python -m venv .venv && pip install -r requirements.txt');
    }
    const installCmd =
      installParts.join(' && ') ||
      commands.install ||
      (techStack.includes('Python') ? 'python -m venv .venv && pip install -r requirements.txt' : 'npm install');
    steps.push({
      step: steps.length + 1,
      kind: 'dependency',
      title: '安装项目本地依赖',
      detail: depGaps.join('；'),
      command: installCmd,
      requiresConfirm: true,
    });
  }

  if (steps.length > 0) {
    const fallbackRuntimeCheck = techStack.includes('Python') ? 'python --version' : 'node -v';
    steps.push({
      step: steps.length + 1,
      kind: 'verify',
      title: '运行冒烟 / 基线验证确认环境已通',
      detail: '上述环境与配置补齐后，运行项目自带验证命令确认可正常启动或测试',
      command: commands.test || commands.build || commands.dev || fallbackRuntimeCheck,
      requiresConfirm: false,
    });
  }

  return {
    needed: steps.length > 0,
    totalSteps: steps.length,
    secretSafetyRule,
    envTemplate: envDiff.templatePath,
    envFileExists: envDiff.envExists,
    gitignoreCoversEnv: envDiff.gitignoreCoversEnv,
    configuredEnvCount: envDiff.configuredCount,
    missingEnvKeys: envDiff.missingKeys,
    placeholderEnvKeys: envDiff.placeholderKeys,
    steps,
  };
}

function tryExecOutput(cmd, args, opts = {}) {
  try {
    const out = execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: opts.timeout || 3000,
      cwd: opts.cwd || process.cwd(),
      windowsHide: true,
    });
    return { ok: true, out: String(out || '').trim() };
  } catch (err) {
    return {
      ok: false,
      out: err && err.stdout ? String(err.stdout).trim() : '',
      err: err && err.message ? err.message : String(err),
    };
  }
}

function probeRegistryConnectivity(probeHost, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let targetUrl;
    try {
      const normalized = /^https?:\/\//i.test(probeHost) ? probeHost : `https://${probeHost}`;
      targetUrl = new URL(normalized);
    } catch (err) {
      resolve({ ok: false, error: `无效探测地址: ${err.message}` });
      return;
    }

    const client = targetUrl.protocol === 'http:' ? http : https;
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const req = client.request(
      targetUrl,
      {
        method: 'GET',
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        finish({
          ok: res.statusCode >= 200 && res.statusCode < 500,
          statusCode: res.statusCode,
          url: targetUrl.href,
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`连接超时 (${timeoutMs}ms)`));
    });
    req.on('error', (err) => {
      finish({ ok: false, url: targetUrl.href, error: err.message });
    });
    req.end();
  });
}

function probePortOccupied(port, timeoutMs = 250) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (occupied) => {
      if (settled) return;
      settled = true;
      resolve(occupied);
    };
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => {
      socket.destroy();
      finish(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      finish(false);
    });
    socket.on('error', () => {
      finish(false);
    });
  });
}

function getWin32PortPids(ports) {
  const pidMap = new Map();
  const netstatRes = tryExecOutput('netstat', ['-ano'], { timeout: 3000 });
  if (!netstatRes.ok || !netstatRes.out) return pidMap;
  const portSet = new Set(ports);
  for (const line of netstatRes.out.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!/^TCP\b/i.test(trimmed)) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 5) continue;
    const localAddr = parts[1];
    const state = parts[3];
    const pid = Number.parseInt(parts[4], 10);
    if (!/LISTENING/i.test(state) || !Number.isFinite(pid)) continue;
    const portMatch = /:(\d+)$/.exec(localAddr);
    if (!portMatch) continue;
    const port = Number.parseInt(portMatch[1], 10);
    if (portSet.has(port) && !pidMap.has(port)) {
      let processName = null;
      const taskRes = tryExecOutput('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeout: 2000 });
      if (taskRes.ok && taskRes.out) {
        const csvMatch = /^"([^"]+)"/.exec(taskRes.out);
        if (csvMatch && !csvMatch[1].startsWith('INFO:')) {
          processName = csvMatch[1];
        }
      }
      pidMap.set(port, { pid, processName });
    }
  }
  return pidMap;
}

export async function inspectDay0Environment(targetDir = process.cwd(), opts = {}) {
  const resolvedDir = path.resolve(targetDir || process.cwd());
  const day0Diagnostics = [];

  // 1. Node.js >= 18
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
  const nodeOk = Number.isFinite(nodeMajor) && nodeMajor >= 18;
  day0Diagnostics.push({
    id: 'node',
    label: 'Node.js 运行时 (>= 18)',
    status: nodeOk ? 'pass' : 'fail',
    detail: `v${process.versions.node}`,
    plainSymptom: nodeOk ? 'Node.js 版本满足要求。' : `当前 Node.js v${process.versions.node} 低于 18，无法正常运行现代前端工具链与 Dev Coach。`,
    fixCommand: nodeOk ? null : '请安装 Node.js >= 18 LTS（推荐 v20/v22）',
    requiresAdmin: false,
  });

  // 2. Git + user.name / user.email
  const gitVer = tryExecOutput('git', ['--version'], { cwd: resolvedDir });
  const gitName = gitVer.ok ? tryExecOutput('git', ['config', 'user.name'], { cwd: resolvedDir }) : { ok: false, out: '' };
  const gitEmail = gitVer.ok ? tryExecOutput('git', ['config', 'user.email'], { cwd: resolvedDir }) : { ok: false, out: '' };
  if (!gitVer.ok) {
    day0Diagnostics.push({
      id: 'git',
      label: 'Git 与提交身份',
      status: 'fail',
      detail: '未检测到 git 命令',
      plainSymptom: '系统 PATH 中未找到 Git，无法执行代码版本控制与时间机器检查点。',
      fixCommand: process.platform === 'win32' ? 'winget install Git.Git' : '请安装 Git 并重新打开终端',
      requiresAdmin: false,
    });
  } else if (!gitName.ok || !gitName.out || !gitEmail.ok || !gitEmail.out) {
    const missingIdentity = [];
    if (!gitName.ok || !gitName.out) missingIdentity.push('user.name');
    if (!gitEmail.ok || !gitEmail.out) missingIdentity.push('user.email');
    day0Diagnostics.push({
      id: 'git',
      label: 'Git 与提交身份',
      status: 'warn',
      detail: `${gitVer.out}（缺少 ${missingIdentity.join('、')}）`,
      plainSymptom: `Git 已安装，但尚未设置 ${missingIdentity.join(' 与 ')}，首次保存检查点或提交代码时会报错。`,
      fixCommand: 'git config --global user.name "Your Name" && git config --global user.email "you@example.com"',
      requiresAdmin: false,
    });
  } else {
    day0Diagnostics.push({
      id: 'git',
      label: 'Git 与提交身份',
      status: 'pass',
      detail: `${gitVer.out} (${gitName.out} <${gitEmail.out}>)`,
      plainSymptom: 'Git 与提交身份配置完整。',
      fixCommand: null,
      requiresAdmin: false,
    });
  }

  // 3. Python / pip / uv
  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  const hasPy = tryExecOutput(whichCmd, ['python']).ok || tryExecOutput(whichCmd, ['python3']).ok;
  const hasPip = tryExecOutput(whichCmd, ['pip']).ok || tryExecOutput(whichCmd, ['pip3']).ok;
  const hasUv = tryExecOutput(whichCmd, ['uv']).ok;
  const projectUsesPython =
    fs.existsSync(path.join(resolvedDir, 'pyproject.toml')) ||
    fs.existsSync(path.join(resolvedDir, 'requirements.txt'));
  const pyStatus = projectUsesPython && !hasPy ? 'warn' : 'pass';
  day0Diagnostics.push({
    id: 'python',
    label: 'Python / pip / uv 工具链',
    status: pyStatus,
    detail: `python=${hasPy ? '有' : '无'}, pip=${hasPip ? '有' : '无'}, uv=${hasUv ? '有' : '无'}`,
    plainSymptom:
      pyStatus === 'warn'
        ? '项目包含 Python 依赖清单，但本机未检测到 python，无法创建 .venv 虚拟环境。'
        : 'Python / 包管理可用性检查完成。',
    fixCommand: pyStatus === 'warn' ? '请安装 Python >= 3.10 或 uv（https://docs.astral.sh/uv/）' : null,
    requiresAdmin: false,
  });

  // 4. Network & registry connectivity (3000ms timeout, skippable via DEV_COACH_SKIP_NET=1 or opts.skipNet)
  const skipNet = Boolean(opts.skipNet || process.env.DEV_COACH_SKIP_NET === '1');
  const probeHost = opts.probeHost || 'https://registry.npmjs.org';
  if (skipNet) {
    day0Diagnostics.push({
      id: 'networkMirror',
      label: '包仓库网络连通性',
      status: 'pass',
      skipped: true,
      detail: '已跳过联网探测 (DEV_COACH_SKIP_NET=1)',
      plainSymptom: '离线测试模式已跳过外部网络探测。',
      fixCommand: null,
      requiresAdmin: false,
    });
  } else {
    const netRes = await probeRegistryConnectivity(probeHost, opts.timeoutMs || 3000);
    day0Diagnostics.push({
      id: 'networkMirror',
      label: '包仓库网络连通性',
      status: netRes.ok ? 'pass' : 'warn',
      probeHost: netRes.url || probeHost,
      detail: netRes.ok
        ? `连通正常 (${netRes.url}, HTTP ${netRes.statusCode})`
        : `探测超时或失败 (${netRes.url || probeHost}: ${netRes.error || `HTTP ${netRes.statusCode}`})`,
      plainSymptom: netRes.ok
        ? '默认包仓库网络连通正常。'
        : '访问官方包仓库较慢或不通，执行 npm/pip 安装可能长时间卡死（不会擅自修改全局镜像配置）。',
      fixCommand: netRes.ok
        ? null
        : 'npm config set registry https://registry.npmmirror.com（或 pip install -i https://pypi.tuna.tsinghua.edu.cn/simple ...）',
      requiresAdmin: false,
    });
  }

  // 5. Windows PowerShell ExecutionPolicy (CurrentUser, no admin required)
  if (process.platform === 'win32') {
    const psRes = tryExecOutput(
      'powershell',
      ['-NoProfile', '-Command', 'Get-ExecutionPolicy -Scope CurrentUser'],
      { timeout: 3000 }
    );
    const policy = psRes.ok ? psRes.out.split(/\r?\n/)[0].trim() : 'Unknown';
    const blockedPolicy = /^(?:Restricted|Undefined)$/i.test(policy);
    day0Diagnostics.push({
      id: 'windowsExecutionPolicy',
      label: 'Windows PowerShell 执行策略 (CurrentUser)',
      status: blockedPolicy ? 'warn' : 'pass',
      policy,
      detail: `CurrentUser=${policy}`,
      plainSymptom: blockedPolicy
        ? `当前用户脚本执行策略为 ${policy}，PowerShell 中运行 npm / .ps1 脚本可能被“在此系统上禁止运行脚本”拦截。`
        : `PowerShell CurrentUser 策略 (${policy}) 允许运行本地签名与 npm 脚本。`,
      fixCommand: blockedPolicy ? 'Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned' : null,
      requiresAdmin: false,
    });
  } else {
    day0Diagnostics.push({
      id: 'windowsExecutionPolicy',
      label: 'Windows PowerShell 执行策略',
      status: 'pass',
      policy: 'N/A',
      detail: `非 Windows 平台 (${process.platform})，无需检查`,
      plainSymptom: '当前系统无需配置 PowerShell ExecutionPolicy。',
      fixCommand: null,
      requiresAdmin: false,
    });
  }

  // 6. UTF-8 BOM / CRLF / .gitattributes check
  const gitattributesPath = path.join(resolvedDir, '.gitattributes');
  const hasGitattributes = fs.existsSync(gitattributesPath);
  let gitattributesHealthy = false;
  if (hasGitattributes) {
    try {
      const gaText = fs.readFileSync(gitattributesPath, 'utf8');
      gitattributesHealthy = /text=auto|eol=lf/i.test(gaText);
    } catch {
      gitattributesHealthy = false;
    }
  }
  const bomFiles = [];
  const crlfShellFiles = [];
  try {
    for (const entry of fs.readdirSync(resolvedDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (!/\.(?:json|mjs|js|ts|py|sh|ya?ml|env(?:\.[a-z]+)?)$/i.test(entry.name) && !entry.name.startsWith('.env')) {
        continue;
      }
      const full = path.join(resolvedDir, entry.name);
      const buf = fs.readFileSync(full);
      if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
        bomFiles.push(entry.name);
      }
      if (/\.sh$/i.test(entry.name) && buf.toString('utf8').includes('\r\n')) {
        crlfShellFiles.push(entry.name);
      }
    }
  } catch {
    // ignore unreadable directory
  }
  const encodingIssues = [];
  if (!hasGitattributes || !gitattributesHealthy) {
    encodingIssues.push(hasGitattributes ? '.gitattributes 缺少 text=auto / eol=lf 规范' : '根目录缺少 .gitattributes');
  }
  if (bomFiles.length > 0) {
    encodingIssues.push(`检测到 UTF-8 BOM 文件: ${bomFiles.join(', ')}`);
  }
  if (crlfShellFiles.length > 0) {
    encodingIssues.push(`检测到 .sh 脚本含 CRLF 换行: ${crlfShellFiles.join(', ')}`);
  }
  day0Diagnostics.push({
    id: 'encodingAndLineEndings',
    label: 'UTF-8 BOM / CRLF 换行与 .gitattributes',
    status: encodingIssues.length > 0 ? 'warn' : 'pass',
    hasGitattributes,
    bomFiles,
    crlfShellFiles,
    detail: encodingIssues.length > 0 ? encodingIssues.join('；') : '.gitattributes 已规范 LF/UTF-8，未发现 BOM 与脚本 CRLF 异常',
    plainSymptom:
      encodingIssues.length > 0
        ? 'UTF-8 BOM 或 CRLF 换行会导致 .env 解析、JSON 读取或 Shell 脚本在容器/Linux 上报错。'
        : '文件编码与换行符健康。',
    fixCommand:
      encodingIssues.length > 0
        ? '在 .gitattributes 声明 "* text=auto eol=lf" 并将报错文件保存为无 BOM 的 UTF-8 + LF'
        : null,
    requiresAdmin: false,
  });

  // 7. Port conflicts (4173/4174/3000/5173/8000/8080) with win32 netstat -ano PID hints
  const targetPorts = Array.isArray(opts.ports) && opts.ports.length > 0 ? opts.ports : [4173, 4174, 3000, 5173, 8000, 8080];
  const probeResults = await Promise.all(
    targetPorts.map(async (port) => ({ port, occupied: await probePortOccupied(port, 250) }))
  );
  const occupiedPorts = probeResults.filter((r) => r.occupied).map((r) => r.port);
  const winPids = occupiedPorts.length > 0 && process.platform === 'win32' ? getWin32PortPids(occupiedPorts) : new Map();
  const portConflicts = occupiedPorts.map((port) => {
    const procInfo = winPids.get(port) || null;
    return {
      port,
      pid: procInfo ? procInfo.pid : null,
      processName: procInfo ? procInfo.processName : null,
      hint:
        procInfo && procInfo.pid
          ? `端口 ${port} 被 PID ${procInfo.pid}${procInfo.processName ? ` (${procInfo.processName})` : ''} 占用；可换端口运行或确认关闭旧进程 (taskkill /PID ${procInfo.pid} /F)`
          : `端口 ${port} 已被占用；可换用其他端口或先关闭占用进程`,
    };
  });

  day0Diagnostics.push({
    id: 'portConflicts',
    label: '本地常用端口占用探测',
    status: portConflicts.length > 0 ? 'warn' : 'pass',
    checkedPorts: targetPorts,
    conflicts: portConflicts,
    detail:
      portConflicts.length > 0
        ? `检测到 ${portConflicts.length} 个端口被占用: ${portConflicts.map((c) => (c.pid ? `${c.port}(PID ${c.pid})` : `${c.port}`)).join(', ')}`
        : `常用端口 (${targetPorts.join('/')}) 全部空闲可用`,
    plainSymptom:
      portConflicts.length > 0
        ? '开发服务器或看板端口已被旧进程占用，直接启动会报 EADDRINUSE。'
        : '所有常用本地端口均空闲。',
    fixCommand:
      portConflicts.length > 0
        ? portConflicts.map((c) => c.hint).join('；')
        : null,
    requiresAdmin: false,
  });

  const failed = day0Diagnostics.filter((d) => d.status === 'fail').length;
  const warnings = day0Diagnostics.filter((d) => d.status === 'warn').length;
  return {
    ok: failed === 0,
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    failed,
    warnings,
    day0Diagnostics,
  };
}

const SKIP_3P_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'out',
  'target',
  '.dev-coach',
  '.dev-coach-tmp',
  'qa',
  'specs',
  'coverage',
]);

const TEST_3P_PATH_RE =
  /(?:^|\/)(?:test|tests|__tests__|spec|specs|e2e|fixtures|mocks?)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$|\btest_[^/]+\.py$|_test\.(?:py|go)$/i;

const CODE_3P_EXT_RE = /\.(?:[cm]?[jt]sx?|py|go|rb|php|java|json|ya?ml|toml|env(?:\.[a-z]+)?)$/i;

const FRONTEND_ENV_PREFIX_RE = /^(?:NEXT_PUBLIC_|VITE_|REACT_APP_|PUBLIC_|NUXT_PUBLIC_|EXPO_PUBLIC_)/;
const FRONTEND_FILE_PATH_RE = /(?:^|\/)(?:src\/(?:app|pages|components|views|client|hooks)|app|pages|components|public|client|frontend)\//i;

function scrub3pText(rawText) {
  let out = String(rawText || '');
  out = out.replace(
    /-----BEGIN (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY-----|$)/g,
    '<REDACTED>'
  );
  for (const rule of HIGH_CONFIDENCE_SECRET_RULES) {
    const flags = rule.regex.flags.includes('g') ? rule.regex.flags : `${rule.regex.flags}g`;
    out = out.replace(new RegExp(rule.regex.source, flags), '<REDACTED>');
  }
  out = out.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^\s/@'"`<>]+@)/g, '$1<REDACTED>@');
  out = out.replace(
    /\b([A-Za-z_][A-Za-z0-9_]*)\s*([:=])\s*(['"]?)([^\s'"`#,;]{4,})\3/g,
    (full, key, sep, quote, val) => {
      if (PLACEHOLDER_VAL_RE.test(val) || val === '<REDACTED>') return full;
      if (SECRET_KEY_NAME_RE.test(key) || CREDENTIAL_URI_VAL_RE.test(val)) {
        return `${key}${sep}${quote}<REDACTED>${quote}`;
      }
      return full;
    }
  );
  return out;
}

function collect3pInspectFiles(rootDir, maxDepth = 5) {
  const files = [];
  const visited = new Set();

  function walk(dir, depth) {
    if (depth > maxDepth || files.length >= 1500) return;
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
      if (files.length >= 1500) break;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIP_3P_SCAN_DIRS.has(entry.name)) {
          walk(path.join(dir, entry.name), depth + 1);
        }
      } else if (entry.isFile()) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(rootDir, full).replace(/\\/g, '/');
        if (TEST_3P_PATH_RE.test(rel)) continue;
        if (!CODE_3P_EXT_RE.test(entry.name) && !entry.name.startsWith('.env')) continue;
        files.push(rel);
      }
    }
  }

  walk(rootDir, 0);
  return files;
}

function read3pTextSafe(fullPath) {
  try {
    const st = fs.statSync(fullPath);
    if (!st.isFile() || st.size > 512 * 1024) return null;
    return fs.readFileSync(fullPath, 'utf8');
  } catch {
    return null;
  }
}

export function buildThirdPartyChecklist(targetDir = process.cwd()) {
  const resolvedDir = path.resolve(targetDir || process.cwd());
  const files = fs.existsSync(resolvedDir) ? collect3pInspectFiles(resolvedDir) : [];

  const envEntriesAll = [];
  const envFilesChecked = [];
  for (const envName of ['.env', '.env.local', '.env.example', '.env.sample', '.env.template']) {
    const envPath = path.join(resolvedDir, envName);
    if (!fs.existsSync(envPath)) continue;
    const raw = read3pTextSafe(envPath);
    if (raw === null) continue;
    envFilesChecked.push(envName);
    for (const entry of parseEnvKeysSafe(raw, { keepNonSecretExample: true })) {
      envEntriesAll.push({ ...entry, file: envName });
    }
  }

  const envKeys = new Set(envEntriesAll.map((e) => e.key));
  const oauthProviders = new Set();
  const paymentProviders = new Set();
  const storageProviders = new Set();
  const webhookHandlers = [];

  let hasOauthStateSignal = false;
  let hasOauthCallbackSignal = false;
  let hasPaymentAmountServerSignal = false;
  let hasPresignedUrlSignal = false;

  const findings = [];
  const findingKeys = new Set();
  const pushFinding = (item) => {
    const dedupKey = `${item.id}:${item.file}:${item.line}`;
    if (findingKeys.has(dedupKey)) return;
    findingKeys.add(dedupKey);
    findings.push({
      ...item,
      title: scrub3pText(item.title),
      detail: scrub3pText(item.detail),
      fix: item.fix ? scrub3pText(item.fix) : undefined,
    });
  };

  // Scan env keys for 3rd-party signals & frontend secret leaks
  for (const entry of envEntriesAll) {
    const k = entry.key;
    if (/^(?:GOOGLE|GITHUB|DISCORD|APPLE|AUTH0|OAUTH|NEXTAUTH|WECHAT_OAUTH)/i.test(k) || /_CLIENT_(?:ID|SECRET)$|_REDIRECT_URI$/i.test(k)) {
      const m = /^([A-Z0-9]+?)_(?:CLIENT_ID|CLIENT_SECRET|OAUTH|REDIRECT)/i.exec(k);
      oauthProviders.add(m ? m[1].toLowerCase() : 'oauth');
    }
    if (/^(?:STRIPE|WECHAT_PAY|WXPAY|ALIPAY|PAYPAL|LEMONSQUEEZY|PADDLE)/i.test(k)) {
      const m = /^([A-Z0-9]+?)_/i.exec(k);
      paymentProviders.add(m ? m[1].toLowerCase() : 'payment');
    }
    if (/^(?:AWS_S3|S3|R2|OSS|ALI_OSS|COS|MINIO|QINIU)_/i.test(k) || /_BUCKET(?:_NAME)?$/i.test(k)) {
      if (/^(?:ALI_?OSS|OSS_)/i.test(k)) storageProviders.add('aliyun-oss');
      else if (/^R2_/i.test(k)) storageProviders.add('cloudflare-r2');
      else if (/^COS_/i.test(k)) storageProviders.add('tencent-cos');
      else storageProviders.add('s3');
    }
    if (/REDIRECT_URI|CALLBACK_URL/i.test(k)) {
      hasOauthCallbackSignal = true;
    }

    if (
      FRONTEND_ENV_PREFIX_RE.test(k) &&
      (SECRET_KEY_NAME_RE.test(k) || /(?:SECRET_KEY|ACCESS_KEY_SECRET|PRIVATE_KEY|WEBHOOK_SECRET|CLIENT_SECRET|APIV3_KEY)/i.test(k))
    ) {
      const isStorageAkSk = /(?:OSS|S3|R2|COS|AWS).*(?:ACCESS_KEY|SECRET_KEY)|(?:ACCESS_KEY_ID|ACCESS_KEY_SECRET|SECRET_ACCESS_KEY)/i.test(k);
      pushFinding({
        id: isStorageAkSk ? '3P-STORAGE-FRONTEND-AKSK' : '3P-SECRET-FRONTEND-EXPOSURE',
        severity: 'P0',
        category: isStorageAkSk ? 'storage' : 'oauth',
        file: entry.file,
        line: 1,
        title: `前端公开环境变量 ${k} 暴露服务端永久密钥/AK-SK`,
        detail: `检测到带前端公开前缀的敏感变量 ${k}=<REDACTED>，构建时会打包进浏览器代码导致密钥被盗刷。`,
        fix: isStorageAkSk
          ? '改用后端签发临时 STS / 预签名直传 URL（getSignedUrl），严禁前端暴露永久 AK/SK。'
          : '移除 NEXT_PUBLIC_/VITE_/REACT_APP_ 前缀，仅在后端读取该密钥。',
      });
    }
  }

  // Scan package.json / manifests
  const pkgPath = path.join(resolvedDir, 'package.json');
  const pkgRaw = fs.existsSync(pkgPath) ? read3pTextSafe(pkgPath) : null;
  if (pkgRaw) {
    if (/"(?:next-auth|@auth\/|passport|arctic|oslo|simple-oauth2)"/i.test(pkgRaw)) {
      oauthProviders.add('oauth');
    }
    if (/"stripe"/i.test(pkgRaw)) paymentProviders.add('stripe');
    if (/"(?:wechatpay-node-v3|tenpay)"/i.test(pkgRaw)) paymentProviders.add('wechatpay');
    if (/"alipay-sdk"/i.test(pkgRaw)) paymentProviders.add('alipay');
    if (/"(?:@aws-sdk\/client-s3|aws-sdk)"/i.test(pkgRaw)) storageProviders.add('s3');
    if (/"ali-oss"/i.test(pkgRaw)) storageProviders.add('aliyun-oss');
    if (/"cos-nodejs-sdk-v5"/i.test(pkgRaw)) storageProviders.add('tencent-cos');
  }

  // Scan code/config files
  for (const rel of files) {
    if (rel === 'package-lock.json' || rel === 'pnpm-lock.yaml' || rel === 'yarn.lock') continue;
    if (path.posix.basename(rel).startsWith('.env')) continue;
    const content = read3pTextSafe(path.join(resolvedDir, rel));
    if (!content) continue;
    const lines = content.split(/\r?\n/);

    // OAuth signals
    if (/(?:oauth2?|next-auth|passport\.authenticate|\/api\/auth\/callback|\/auth\/callback|redirect_uri|GITHUB_CLIENT_ID|GOOGLE_CLIENT_ID)/i.test(content)) {
      if (/google/i.test(content) && /oauth|client_id|callback/i.test(content)) oauthProviders.add('google');
      if (/github/i.test(content) && /oauth|client_id|callback/i.test(content)) oauthProviders.add('github');
      if (/wechat/i.test(content) && /oauth|appid|redirect_uri/i.test(content)) oauthProviders.add('wechat');
      if (oauthProviders.size === 0) oauthProviders.add('oauth');
    }
    if (/redirect_uri|callbackUrl|\/auth\/callback/i.test(content)) {
      hasOauthCallbackSignal = true;
    }
    if (/\bstate\b.*(?:oauth|csrf|cookie|verify|check)|searchParams\.get\(['"]state['"]\)|query\.state\b/i.test(content)) {
      hasOauthStateSignal = true;
    }

    // Payment signals
    if (/\bstripe\b|checkout\.sessions\.create|paymentIntents/i.test(content)) paymentProviders.add('stripe');
    if (/wechatpay|wxpay|unifiedorder|transactions\/jsapi|wechatpay-signature/i.test(content)) paymentProviders.add('wechatpay');
    if (/alipay|alipay-sdk|trade\.page\.pay|checkNotifySign/i.test(content)) paymentProviders.add('alipay');
    if (/(?:server|db|product)\.(?:price|amount)|unit_amount\s*:|total_fee\s*:/i.test(content)) {
      hasPaymentAmountServerSignal = true;
    }

    // Storage / OSS / S3 signals
    if (/S3Client|PutObjectCommand|ali-oss|OSS\s*\(|cos-nodejs-sdk|getSignedUrl|createPresignedPost/i.test(content)) {
      if (/ali-oss/i.test(content)) storageProviders.add('aliyun-oss');
      else if (/cos-nodejs-sdk/i.test(content)) storageProviders.add('tencent-cos');
      else storageProviders.add('s3');
    }
    if (/getSignedUrl|createPresignedPost|signatureUrl|presign/i.test(content)) {
      hasPresignedUrlSignal = true;
    }

    // Check public-read-write ACL or wildcard PutObject policy
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/public-read-write/i.test(line)) {
        pushFinding({
          id: '3P-STORAGE-PUBLIC-WRITE',
          severity: 'P0',
          category: 'storage',
          file: rel,
          line: i + 1,
          title: '对象存储 ACL 配置为公有读写 (public-read-write)',
          detail: `${rel}:${i + 1} 检测到 public-read-write，任何人均可匿名覆盖或删除存储桶文件，必须改为 private + 预签名直传。`,
          fix: '将 Bucket/Object ACL 改为 private，前端上传仅通过后端签发限时预签名 URL。',
        });
      }
      if (
        FRONTEND_FILE_PATH_RE.test(rel) &&
        /\b(?:AWS_SECRET_ACCESS_KEY|OSS_ACCESS_KEY_SECRET|accessKeySecret|secretAccessKey)\b/i.test(line) &&
        !/process\.env\./.test(line)
      ) {
        pushFinding({
          id: '3P-STORAGE-FRONTEND-AKSK',
          severity: 'P0',
          category: 'storage',
          file: rel,
          line: i + 1,
          title: '前端源码疑似包含对象存储永久 AK/SK 引用',
          detail: `${rel}:${i + 1} 在前端目录引用了永久凭据字段 (${scrub3pText(line.trim().slice(0, 100))})。`,
          fix: '仅在后端 API 中使用 AK/SK 签发 STS 临时凭据或预签名 URL。',
        });
      }
    }

    if (
      /["']Principal["']\s*:\s*["']\*["']/i.test(content) &&
      /["']Effect["']\s*:\s*["']Allow["']/i.test(content) &&
      /s3:(?:PutObject|\*)/i.test(content)
    ) {
      const idx = lines.findIndex((l) => /s3:(?:PutObject|\*)|Principal/i.test(l));
      pushFinding({
        id: '3P-STORAGE-PUBLIC-WRITE',
        severity: 'P0',
        category: 'storage',
        file: rel,
        line: idx >= 0 ? idx + 1 : 1,
        title: 'S3/OSS Bucket Policy 允许匿名公开写入 (Principal: * + PutObject)',
        detail: `${rel} 策略允许任意匿名主体执行 s3:PutObject，存在被恶意上传与刷爆账单风险。`,
        fix: '收紧 Bucket Policy 的 Principal，仅允许特定 IAM 角色写入。',
      });
    }

    // Webhook handler detection & verification
    const webhookRouteLineIdx = lines.findIndex((l) =>
      /(?:app|router)\.(?:post|all)\s*\(\s*['"][^'"]*webhook[^'"]*['"]|export\s+(?:async\s+)?function\s+POST\b|@(?:app|router)\.post\s*\(\s*['"][^'"]*webhook/i.test(
        l
      )
    );
    const isWebhookFile =
      /(?:^|\/)webhooks?(?:\/|\.|$)/i.test(rel) ||
      webhookRouteLineIdx >= 0 ||
      /stripe-signature|wechatpay-signature|x-hub-signature|svix-signature/i.test(content);

    if (isWebhookFile && !/\.json$/i.test(rel)) {
      const hasSigCheck =
        /(?:stripe-signature|wechatpay-signature|x-hub-signature(?:-256)?|svix-signature|x-alipay-signature|webhooks\.constructEvent|constructEvent|verifyWebhook|checkNotifySign|verifySign|createHmac|timingSafeEqual)/i.test(
          content
        );
      const hasIdempotencyCheck =
        /(?:idempotency|idempotent|eventId|event_id|event\.id|out_trade_no|notify_id|processedEvents|webhookEvent|dedup|replay|alreadyProcessed)/i.test(
          content
        );

      webhookHandlers.push({
        file: rel,
        line: webhookRouteLineIdx >= 0 ? webhookRouteLineIdx + 1 : 1,
        hasSignatureCheck: hasSigCheck,
        hasIdempotencyCheck: hasIdempotencyCheck,
      });

      if (!hasSigCheck) {
        pushFinding({
          id: '3P-WEBHOOK-SIG',
          severity: 'P0',
          category: 'webhook',
          file: rel,
          line: webhookRouteLineIdx >= 0 ? webhookRouteLineIdx + 1 : 1,
          title: 'Webhook 回调处理缺少签名 Header 校验',
          detail: `${rel} 处理第三方 Webhook 回调但未检测到签名校验（如 stripe-signature / x-hub-signature-256 / wechatpay-signature / HMAC + timingSafeEqual），攻击者可伪造支付成功或状态变更回调。`,
          fix: '读取原始请求体 (rawBody)，校验平台签名头与时间戳后才可处理业务逻辑。',
        });
      }
      if (!hasIdempotencyCheck) {
        pushFinding({
          id: '3P-WEBHOOK-IDEMPOTENCY',
          severity: 'P1',
          category: 'webhook',
          file: rel,
          line: webhookRouteLineIdx >= 0 ? webhookRouteLineIdx + 1 : 1,
          title: 'Webhook 回调缺少幂等去重键或防重放校验',
          detail: `${rel} 未检测到基于 eventId / out_trade_no / idempotencyKey 的去重记录或重放校验，第三方超时重试时可能导致重复发货/重复扣款。`,
          fix: '对事件唯一 ID (event.id / out_trade_no) 建立唯一索引或幂等状态机，已处理事件直接返回 200。',
        });
      }
    }
  }

  // Cross-file checks
  if (oauthProviders.size > 0 && !hasOauthStateSignal) {
    pushFinding({
      id: '3P-OAUTH-STATE',
      severity: 'P1',
      category: 'oauth',
      file: '.env',
      line: 1,
      title: 'OAuth 登录流程未检测到 state 防 CSRF 参数校验',
      detail: `检测到 OAuth 集成 (${[...oauthProviders].join(', ')})，但源码中未明显检测到 state 参数生成与校验逻辑（若使用成熟库内置托管可忽略）。`,
      fix: '在发起授权时生成随机 state 存入 HttpOnly Cookie/Session，回调时严格比对。',
    });
  }
  if (oauthProviders.size > 0 && !hasOauthCallbackSignal) {
    pushFinding({
      id: '3P-OAUTH-CALLBACK',
      severity: 'P1',
      category: 'oauth',
      file: envFilesChecked[0] || '.env',
      line: 1,
      title: '未检测到显式 OAuth Redirect URI / Callback 环境变量配置',
      detail: '上线绑定正式域名后，需在第三方平台控制台同步登记 https://<正式域名>/api/auth/callback/... 回调地址。',
      fix: '在 .env.example 与生产环境变量中显式声明 OAUTH_REDIRECT_URI，并同步到平台后台白名单。',
    });
  }
  if (paymentProviders.size > 0 && webhookHandlers.length === 0) {
    pushFinding({
      id: '3P-PAYMENT-NO-WEBHOOK',
      severity: 'P1',
      category: 'payment',
      file: envFilesChecked[0] || 'package.json',
      line: 1,
      title: '检测到支付集成但未发现服务端 Webhook 异步通知路由',
      detail: `检测到支付接入 (${[...paymentProviders].join(', ')})，若仅依赖前端跳转回跳页判断支付成功，用户关页面或篡改 URL 将导致掉单或假支付。`,
      fix: '补充服务端 Webhook 异步回调接口，并在回调中完成验签与幂等入账。',
    });
  }
  if (storageProviders.size > 0 && !hasPresignedUrlSignal) {
    pushFinding({
      id: '3P-STORAGE-PRESIGN',
      severity: 'P1',
      category: 'storage',
      file: envFilesChecked[0] || 'package.json',
      line: 1,
      title: '检测到对象存储接入但未检测到预签名直传 (Presigned URL) 信号',
      detail: `检测到对象存储 (${[...storageProviders].join(', ')})，建议使用后端签发限时预签名 URL 供前端直传，并配合最小权限 CORS 白名单。`,
      fix: '使用 getSignedUrl / signatureUrl 生成短时直传链接，并禁止在前端配置永久密钥。',
    });
  }

  const corsTemplate = {
    AllowedOrigins: ['https://your-production-domain.com'],
    AllowedMethods: ['GET', 'PUT', 'POST', 'HEAD'],
    AllowedHeaders: ['Content-Type', 'Authorization', 'x-amz-*'],
    ExposeHeaders: ['ETag'],
    MaxAgeSeconds: 3600,
  };

  const checklist = [
    {
      category: 'oauth',
      label: 'OAuth 第三方登录',
      detected: oauthProviders.size > 0,
      providers: [...oauthProviders],
      items: [
        '核对第三方平台控制台 Redirect URI（本地 http://127.0.0.1 与线上 https:// 正式域名分开登记）',
        '确保授权请求携带并校验随机 state（防 CSRF），CLIENT_SECRET 仅存后端（禁止 NEXT_PUBLIC_/VITE_ 前缀）',
      ],
    },
    {
      category: 'payment',
      label: '支付与异步回调',
      detected: paymentProviders.size > 0,
      providers: [...paymentProviders],
      items: [
        '订单金额与商品单价在服务端按数据库查价创建，严禁直接信任前端传入金额',
        `测试环境与生产环境密钥隔离（所有密钥统一用 <REDACTED> 脱敏，${hasPaymentAmountServerSignal ? '已检测到服务端金额字段' : '请确认服务端查价'}）`,
      ],
    },
    {
      category: 'webhook',
      label: 'Webhook 验签与幂等',
      detected: webhookHandlers.length > 0,
      handlers: webhookHandlers,
      items: [
        '验证平台签名头（stripe-signature / x-hub-signature-256 / wechatpay-signature）与原始请求体 rawBody',
        '按唯一事件 ID（event.id / out_trade_no）做数据库幂等去重，防止重复回调重复发货',
        '本地调试可使用 cloudflared tunnel / ngrok 穿透后用平台 CLI 触发真实签名回调自测',
      ],
    },
    {
      category: 'storage',
      label: '对象存储 OSS / S3 / R2',
      detected: storageProviders.size > 0,
      providers: [...storageProviders],
      items: [
        '存储桶保持 private 私有权限（严禁 public-read-write 或 Principal: * PutObject）',
        '前端直传仅限后端签发限时预签名 URL，严禁前端暴露永久 AK/SK',
        '按最小权限配置 Bucket CORS AllowedOrigins（仅填正式域名与必要本地端口，不用 *）',
      ],
    },
  ];

  const p0Count = findings.filter((f) => f.severity === 'P0').length;
  const p1Count = findings.filter((f) => f.severity === 'P1').length;

  return {
    ok: p0Count === 0,
    targetDir: resolvedDir.replace(/\\/g, '/'),
    envFilesChecked,
    envKeyCount: envKeys.size,
    hasThirdPartyIntegrations:
      oauthProviders.size > 0 ||
      paymentProviders.size > 0 ||
      webhookHandlers.length > 0 ||
      storageProviders.size > 0,
    detectedProviders: {
      oauth: [...oauthProviders],
      payment: [...paymentProviders],
      webhook: webhookHandlers.map((h) => h.file),
      storage: [...storageProviders],
    },
    p0Count,
    p1Count,
    findings,
    checklist,
    corsTemplate,
    secretSafetyRule:
      '所有敏感凭据值统一使用 <REDACTED> 脱敏，严禁在对话、日志、缓存、报告或 Git 提交中回显/保存真实密钥',
  };
}


