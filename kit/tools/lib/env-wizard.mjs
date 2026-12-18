import fs from 'node:fs';
import path from 'node:path';
import { HIGH_CONFIDENCE_SECRET_RULES } from './constants.mjs';

export const SECRET_KEY_NAME_RE =
  /(?:password|passwd|secret|api_?key|access_?token|auth_?token|private_?key|client_secret|secret_key|db_pass|token|credential|dsn)/i;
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
