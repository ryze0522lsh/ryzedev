#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  UNIFIED_INIT_COMMAND,
  COMMAND_PAIRS,
  getActiveVariants,
  getActiveCommandNames,
  resolveProjectCommandStyle,
} from './command-style.mjs';
import { checkDocSync } from './doc-sync.mjs';
import {
  SUPPORTED_AGENTS as VALID_ADAPTERS,
  REQUIRED_TOOL_LIB_FILES,
  PRE_COMMIT_START_MARKER,
  PRE_COMMIT_END_MARKER,
  CLAU_WORD,
  CLAU_RULE_FILE,
  WIND_WORD,
  CLINE_WORD,
  COPILOT_RULE_NAME,
} from './lib/constants.mjs';
import {
  tryGit as tryGitBase,
  readJsonSafe as readJsonSafeBase,
  expandEqualsArgs,
} from './lib/fs-git.mjs';
import {
  resolveEngineRoot,
  resolveToolPath,
  isGlobalEngineMode,
} from './lib/engine-paths.mjs';
import { inspectDay0Environment, buildThirdPartyChecklist } from './lib/env-wizard.mjs';
import { tryRegisterProject } from './lib/hub-registry.mjs';
import {
  isEscapedAt,
  scanTomlLine,
  buildTomlLineRecords,
  parseTomlKeySegments,
  parseTomlHeader,
  findTopLevelEqIndex,
  splitTomlKeyValue,
  parseStrictTomlInt,
  parseTomlInlineTable,
  collectTomlStatements,
} from './lib/toml.mjs';

let PROJECT_ROOT = process.cwd();
const VALID_MODULES = new Set(['dev', 'qa']);

const DEV_REQUIRED_SKILLS = [
  '00-auto-router',
  '01-grill-beginner',
  '02-spec-propose',
  '03-spec-apply',
  '04-spec-archive',
  '05-understand-first',
  '06-bug-fix',
  '07-time-machine',
  '08-subagent-dispatch',
];

const SUBAGENT_ROLES = [
  { name: 'coach-manager', readonly: false },
  { name: 'coach-explorer', readonly: true },
  { name: 'coach-worker', readonly: false },
  { name: 'coach-verifier', readonly: true },
];

const FIRST_REQUIRED_SKILLS = [UNIFIED_INIT_COMMAND];
const FIRST_REQUIRED_COMMANDS = [`${UNIFIED_INIT_COMMAND}.md`];
const PAIR_BY_ID = new Map(COMMAND_PAIRS.map((p) => [p.id, p]));

const DEFAULT_CODEX_AGENTS = [
  {
    name: 'coach-manager',
    description: '里程碑编排管理分身：围绕已确认的里程碑统筹调度侦察/实现/验证分身按波次推进开发、把控 TDD 与 3 轮熔断并同步进度',
    configFile: 'agents/coach-manager.toml',
  },
  {
    name: 'coach-explorer',
    description: '只读代码侦察分身：并行排查目录结构、入口、依赖与影响范围，不修改任何文件',
    configFile: 'agents/coach-explorer.toml',
  },
  {
    name: 'coach-worker',
    description: '隔离切片实现分身：在主助手分配的互不重叠文件范围内按垂直切片 TDD 实现并自测',
    configFile: 'agents/coach-worker.toml',
  },
  {
    name: 'coach-verifier',
    description: '只读验证审查分身：独立执行构建测试验证与爆炸半径、反垃圾代码审查，不修改业务源码',
    configFile: 'agents/coach-verifier.toml',
  },
];

function tryGit(args) {
  return tryGitBase(PROJECT_ROOT, args);
}

function readJsonSafe(relPath) {
  return readJsonSafeBase(path.join(PROJECT_ROOT, relPath), { allowArray: true });
}

function unquoteTomlString(val) {
  const trimmed = String(val || '').trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function isPrefixedAgentConfigPath(val) {
  return /^\.codex[\\/]agents[\\/]/i.test(unquoteTomlString(val));
}

function stripCodexPrefixFromAgentPath(val) {
  const trimmed = String(val || '').trim();
  const quote = trimmed.startsWith("'") ? "'" : '"';
  const unquoted = unquoteTomlString(trimmed);
  const normalized = unquoted.replace(/^\.codex[\\/]+/i, '').replace(/\\/g, '/');
  return `${quote}${normalized}${quote}`;
}

function parseCodexTomlMeta(content) {
  const meta = {
    multiAgent: false,
    multiAgentV2: false,
    hasLegacyMultiAgent: false,
    hasPrefixedConfigFile: false,
    maxConcurrentThreads: null,
    maxDepth: null,
    hasCoachManager: false,
    hasCoachExplorer: false,
    hasCoachWorker: false,
    hasCoachVerifier: false,
    hasAllCoachAgents: false,
  };
  if (!content || !content.trim()) {
    return meta;
  }
  const lines = String(content).replace(/^\uFEFF/, '').split(/\r?\n/);
  let section = '';
  for (const stmt of collectTomlStatements(lines)) {
    const header = parseTomlHeader(stmt.text);
    if (header) {
      if (header.kind === 'array-table') {
        section = `[[${header.name}]]`;
      } else {
        section = header.name;
        if (section === 'agents.coach-manager') meta.hasCoachManager = true;
        if (section === 'agents.coach-explorer') meta.hasCoachExplorer = true;
        if (section === 'agents.coach-worker') meta.hasCoachWorker = true;
        if (section === 'agents.coach-verifier') meta.hasCoachVerifier = true;
      }
      continue;
    }
    if (section.startsWith('[[')) continue;
    const kv = splitTomlKeyValue(stmt.text);
    if (!kv) continue;

    if (section === '' && kv.key === 'features' && kv.val.startsWith('{')) {
      const tbl = parseTomlInlineTable(kv.val);
      if (tbl) {
        if (tbl.multi_agent_v2 === 'true') meta.multiAgentV2 = true;
        if (tbl.multi_agent !== undefined) meta.hasLegacyMultiAgent = true;
      }
      continue;
    }
    if (section === '' && kv.key === 'agents' && kv.val.startsWith('{')) {
      const tbl = parseTomlInlineTable(kv.val);
      if (tbl) {
        const t = parseStrictTomlInt(tbl.max_concurrent_threads_per_session);
        if (t !== null) meta.maxConcurrentThreads = t;
        const d = parseStrictTomlInt(tbl.max_depth);
        if (d !== null) meta.maxDepth = d;
        for (const roleName of ['coach-manager', 'coach-explorer', 'coach-worker', 'coach-verifier']) {
          if (tbl[roleName] && typeof tbl[roleName] === 'object') {
            if (roleName === 'coach-manager') meta.hasCoachManager = true;
            if (roleName === 'coach-explorer') meta.hasCoachExplorer = true;
            if (roleName === 'coach-worker') meta.hasCoachWorker = true;
            if (roleName === 'coach-verifier') meta.hasCoachVerifier = true;
            if (tbl[roleName].config_file && isPrefixedAgentConfigPath(tbl[roleName].config_file)) {
              meta.hasPrefixedConfigFile = true;
            }
          }
        }
      }
      continue;
    }

    const fullSegments = section ? [...section.split('.'), ...kv.segments] : kv.segments;
    if (fullSegments.length === 2 && fullSegments[0] === 'features' && fullSegments[1] === 'multi_agent_v2') {
      meta.multiAgentV2 = kv.val === 'true';
    } else if (fullSegments.length === 2 && fullSegments[0] === 'features' && fullSegments[1] === 'multi_agent') {
      meta.hasLegacyMultiAgent = true;
    } else if (
      fullSegments.length === 2 &&
      fullSegments[0] === 'agents' &&
      fullSegments[1] === 'max_concurrent_threads_per_session'
    ) {
      const n = parseStrictTomlInt(kv.val);
      if (n !== null) meta.maxConcurrentThreads = n;
    } else if (fullSegments.length === 2 && fullSegments[0] === 'agents' && fullSegments[1] === 'max_depth') {
      const n = parseStrictTomlInt(kv.val);
      if (n !== null) meta.maxDepth = n;
    } else if (fullSegments.length >= 2 && fullSegments[0] === 'agents') {
      if (fullSegments[1] === 'coach-manager') meta.hasCoachManager = true;
      if (fullSegments[1] === 'coach-explorer') meta.hasCoachExplorer = true;
      if (fullSegments[1] === 'coach-worker') meta.hasCoachWorker = true;
      if (fullSegments[1] === 'coach-verifier') meta.hasCoachVerifier = true;
      if (fullSegments[2] === 'config_file' && isPrefixedAgentConfigPath(kv.val)) {
        meta.hasPrefixedConfigFile = true;
      }
    }
  }
  meta.multiAgent = meta.multiAgentV2 || meta.hasLegacyMultiAgent;
  meta.hasAllCoachAgents =
    meta.hasCoachManager && meta.hasCoachExplorer && meta.hasCoachWorker && meta.hasCoachVerifier;
  return meta;
}

function buildDefaultCodexToml(eol) {
  const lines = [
    'approval_policy = "on-request"',
    'sandbox_mode = "workspace-write"',
    '',
    '[features]',
    'multi_agent_v2 = true',
    '',
    '[agents]',
    'max_concurrent_threads_per_session = 6',
    'max_depth = 2',
  ];
  for (const agent of DEFAULT_CODEX_AGENTS) {
    lines.push(
      '',
      `[agents.${agent.name}]`,
      `description = "${agent.description}"`,
      `config_file = "${agent.configFile}"`
    );
  }
  return lines.join(eol) + eol;
}

function findSectionRange(lines, sectionName) {
  let start = -1;
  let end = lines.length;
  for (const stmt of collectTomlStatements(lines)) {
    const header = parseTomlHeader(stmt.text);
    if (!header) continue;
    if (start === -1) {
      if (header.kind === 'table' && header.name === sectionName) {
        start = stmt.startIndex;
      }
    } else {
      end = stmt.startIndex;
      break;
    }
  }
  return start === -1 ? null : { start, end };
}

function findKeyInRange(lines, range, keyName) {
  const records = buildTomlLineRecords(lines);
  for (const stmt of collectTomlStatements(lines, records)) {
    if (stmt.startIndex <= range.start) continue;
    if (stmt.startIndex >= range.end) break;
    const kv = splitTomlKeyValue(stmt.text);
    if (kv && kv.key === keyName) {
      const endRec = records[stmt.endIndex];
      const commentRaw =
        endRec && endRec.commentIdx >= 0 ? lines[stmt.endIndex].slice(endRec.commentIdx).trimStart() : '';
      return {
        index: stmt.startIndex,
        startIndex: stmt.startIndex,
        endIndex: stmt.endIndex,
        value: kv.val,
        raw: lines[stmt.startIndex],
        commentRaw,
      };
    }
  }
  return null;
}

function findAgentDeclarationInRange(lines, range, agentName) {
  for (const stmt of collectTomlStatements(lines)) {
    if (stmt.startIndex <= range.start) continue;
    if (stmt.startIndex >= range.end) break;
    const kv = splitTomlKeyValue(stmt.text);
    if (kv && kv.segments && kv.segments[0] === agentName) {
      return {
        index: stmt.startIndex,
        startIndex: stmt.startIndex,
        endIndex: stmt.endIndex,
        value: kv.val,
        raw: lines[stmt.startIndex],
      };
    }
  }
  return null;
}

function findTopLevelInlineTable(lines, keyName) {
  let section = '';
  for (const stmt of collectTomlStatements(lines)) {
    const header = parseTomlHeader(stmt.text);
    if (header) {
      section = header.kind === 'array-table' ? `[[${header.name}]]` : header.name;
      continue;
    }
    if (section !== '') continue;
    const kv = splitTomlKeyValue(stmt.text);
    if (kv && kv.key === keyName && kv.val.startsWith('{')) {
      const parsed = parseTomlInlineTable(kv.val);
      if (parsed) {
        return {
          startIndex: stmt.startIndex,
          endIndex: stmt.endIndex,
          table: parsed,
        };
      }
    }
  }
  return null;
}

function findTopLevelDottedStatements(lines, prefix) {
  let section = '';
  const matched = [];
  for (const stmt of collectTomlStatements(lines)) {
    const header = parseTomlHeader(stmt.text);
    if (header) {
      section = header.kind === 'array-table' ? `[[${header.name}]]` : header.name;
      continue;
    }
    if (section !== '') continue;
    const kv = splitTomlKeyValue(stmt.text);
    if (kv && kv.segments && kv.segments.length >= 2 && kv.segments[0] === prefix) {
      matched.push({
        startIndex: stmt.startIndex,
        endIndex: stmt.endIndex,
        segments: kv.segments,
      });
    }
  }
  return matched;
}

function hasTopLevelDottedAgent(lines, agentName) {
  let section = '';
  for (const stmt of collectTomlStatements(lines)) {
    const header = parseTomlHeader(stmt.text);
    if (header) {
      section = header.kind === 'array-table' ? `[[${header.name}]]` : header.name;
      continue;
    }
    if (section !== '') continue;
    const kv = splitTomlKeyValue(stmt.text);
    if (kv && kv.segments && kv.segments.length >= 2 && kv.segments[0] === 'agents' && kv.segments[1] === agentName) {
      return true;
    }
  }
  return false;
}

function stripFirstTomlKeySegment(rawLine) {
  const cleanRaw = String(rawLine || '').replace(/^\uFEFF/, '');
  const indentMatch = /^(\s*)/.exec(cleanRaw);
  const indent = indentMatch ? indentMatch[1] : '';
  let i = indent.length;
  if (i >= cleanRaw.length) return null;
  if (cleanRaw[i] === '"') {
    i += 1;
    while (i < cleanRaw.length && !(cleanRaw[i] === '"' && !isEscapedAt(cleanRaw, i))) i += 1;
    if (i >= cleanRaw.length || cleanRaw[i] !== '"') return null;
    i += 1;
  } else if (cleanRaw[i] === "'") {
    i += 1;
    while (i < cleanRaw.length && cleanRaw[i] !== "'") i += 1;
    if (i >= cleanRaw.length || cleanRaw[i] !== "'") return null;
    i += 1;
  } else {
    const start = i;
    while (i < cleanRaw.length && /[A-Za-z0-9_-]/.test(cleanRaw[i])) i += 1;
    if (i === start) return null;
  }
  while (i < cleanRaw.length && /\s/.test(cleanRaw[i])) i += 1;
  if (i >= cleanRaw.length || cleanRaw[i] !== '.') return null;
  i += 1;
  while (i < cleanRaw.length && /\s/.test(cleanRaw[i])) i += 1;
  return `${indent}${cleanRaw.slice(i)}`;
}

function removeLineRange(lines, startIndex, endIndex) {
  lines.splice(startIndex, endIndex - startIndex + 1);
  if (startIndex === 0) {
    while (lines.length > 0 && lines[0].trim() === '') {
      lines.shift();
    }
  } else if (
    startIndex < lines.length &&
    lines[startIndex].trim() === '' &&
    lines[startIndex - 1].trim() === ''
  ) {
    lines.splice(startIndex, 1);
  }
}

function appendTomlBlock(lines, blockLines) {
  if (lines.length > 0 && lines[lines.length - 1].trim() !== '') {
    lines.push('');
  }
  lines.push(...blockLines);
}

function formatTomlKey(k) {
  return /^[A-Za-z0-9_-]+$/.test(k) ? k : `"${k.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function expandInlineTableToLines(sectionName, tableObj) {
  const out = [`[${sectionName}]`];
  const nested = [];
  for (const [k, v] of Object.entries(tableObj)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      nested.push([k, v]);
    } else {
      out.push(`${formatTomlKey(k)} = ${v}`);
    }
  }
  for (const [subKey, subObj] of nested) {
    out.push('');
    out.push(...expandInlineTableToLines(`${sectionName}.${formatTomlKey(subKey)}`, subObj));
  }
  return out;
}

function insertLinesAtSectionEnd(lines, sectionName, newLines) {
  const range = findSectionRange(lines, sectionName);
  if (!range) return false;
  let insertAt = range.end;
  while (insertAt > range.start + 1 && lines[insertAt - 1].trim() === '') {
    insertAt -= 1;
  }
  lines.splice(insertAt, 0, ...newLines);
  return true;
}

function formatUpdatedTomlLine(match, keyName, newValue) {
  const commentPart = match.commentRaw ? ` ${match.commentRaw}` : '';
  const indentMatch = /^(\s*)/.exec(String(match.raw || '').replace(/^\uFEFF/, ''));
  const indent = indentMatch ? indentMatch[1] : '';
  return `${indent}${keyName} = ${newValue}${commentPart}`;
}

function replaceKeySpan(lines, match, keyName, newValue) {
  lines[match.startIndex] = formatUpdatedTomlLine(match, keyName, newValue);
  if (match.endIndex > match.startIndex) {
    lines.splice(match.startIndex + 1, match.endIndex - match.startIndex);
  }
}

function extractTopLevelDottedToSection(lines, prefix, sectionName) {
  const dotted = findTopLevelDottedStatements(lines, prefix);
  if (dotted.length === 0) return false;

  const extracted = [];
  for (const stmt of dotted) {
    const firstStripped = stripFirstTomlKeySegment(lines[stmt.startIndex]);
    if (firstStripped !== null) {
      extracted.push(firstStripped);
      for (let idx = stmt.startIndex + 1; idx <= stmt.endIndex; idx += 1) {
        extracted.push(lines[idx]);
      }
    }
  }
  if (extracted.length === 0) return false;

  for (let i = dotted.length - 1; i >= 0; i -= 1) {
    removeLineRange(lines, dotted[i].startIndex, dotted[i].endIndex);
  }
  appendTomlBlock(lines, [`[${sectionName}]`, ...extracted]);
  return true;
}

function patchCodexConfigToml() {
  const relPath = path.join('.codex', 'config.toml');
  const fullPath = path.join(PROJECT_ROOT, relPath);
  const exists = fs.existsSync(fullPath);
  const changes = [];

  if (!exists || !fs.readFileSync(fullPath, 'utf8').trim()) {
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, buildDefaultCodexToml('\n'), 'utf8');
    changes.push('已创建包含 2 层嵌套与 coach-manager 的默认 .codex/config.toml');
    return {
      applied: true,
      changed: true,
      path: '.codex/config.toml',
      changes,
    };
  }

  const rawWithBom = fs.readFileSync(fullPath, 'utf8');
  const hadBom = rawWithBom.startsWith('\uFEFF');
  const raw = hadBom ? rawWithBom.slice(1) : rawWithBom;
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  if (hadBom) {
    changes.push('移除 .codex/config.toml 开头 UTF-8 BOM');
  }

  // 1. Ensure [features] multi_agent_v2 = true (and upgrade deprecated multi_agent without corrupting root scope)
  if (!findSectionRange(lines, 'features')) {
    const inlineFeatures = findTopLevelInlineTable(lines, 'features');
    if (inlineFeatures) {
      const expanded = expandInlineTableToLines('features', inlineFeatures.table);
      removeLineRange(lines, inlineFeatures.startIndex, inlineFeatures.endIndex);
      appendTomlBlock(lines, expanded);
      changes.push('将内联 features 表规范化为 [features] 区块');
    } else if (extractTopLevelDottedToSection(lines, 'features', 'features')) {
      changes.push('将根级 features.* 键规范化为 [features] 区块');
    }
  }
  const featRange = findSectionRange(lines, 'features');
  if (!featRange) {
    appendTomlBlock(lines, ['[features]', 'multi_agent_v2 = true']);
    changes.push('新增 [features] multi_agent_v2 = true');
  } else {
    const maLegacy = findKeyInRange(lines, featRange, 'multi_agent');
    const ma2 = findKeyInRange(lines, featRange, 'multi_agent_v2');
    if (maLegacy && !ma2) {
      replaceKeySpan(lines, maLegacy, 'multi_agent_v2', 'true');
      changes.push('将已弃用 [features] multi_agent 升级为 multi_agent_v2 = true');
    } else {
      if (!ma2) {
        insertLinesAtSectionEnd(lines, 'features', ['multi_agent_v2 = true']);
        changes.push('在 [features] 中补齐 multi_agent_v2 = true');
      } else if (ma2.value !== 'true') {
        replaceKeySpan(lines, ma2, 'multi_agent_v2', 'true');
        changes.push('将 [features] multi_agent_v2 更新为 true');
      }
      if (maLegacy) {
        const latestFeatRange = findSectionRange(lines, 'features');
        const legacyNow = findKeyInRange(lines, latestFeatRange, 'multi_agent');
        if (legacyNow) {
          removeLineRange(lines, legacyNow.startIndex, legacyNow.endIndex);
          changes.push('移除已弃用 [features] multi_agent');
        }
      }
    }
  }

  // 2. Ensure [agents] max_concurrent_threads_per_session >= 6 and max_depth >= 2 (avoid scope corruption & duplicates)
  if (!findSectionRange(lines, 'agents')) {
    const inlineAgents = findTopLevelInlineTable(lines, 'agents');
    if (inlineAgents) {
      const expanded = expandInlineTableToLines('agents', inlineAgents.table);
      removeLineRange(lines, inlineAgents.startIndex, inlineAgents.endIndex);
      appendTomlBlock(lines, expanded);
      changes.push('将内联 agents 表规范化为 [agents] 区块');
    } else if (extractTopLevelDottedToSection(lines, 'agents', 'agents')) {
      changes.push('将根级 agents.* 键规范化为 [agents] 区块');
    }
  }
  const agentsRange = findSectionRange(lines, 'agents');
  if (!agentsRange) {
    appendTomlBlock(lines, ['[agents]', 'max_concurrent_threads_per_session = 6', 'max_depth = 2']);
    changes.push('新增 [agents] max_concurrent_threads_per_session = 6 与 max_depth = 2');
  } else {
    const maxThreads = findKeyInRange(lines, agentsRange, 'max_concurrent_threads_per_session');
    if (!maxThreads) {
      insertLinesAtSectionEnd(lines, 'agents', ['max_concurrent_threads_per_session = 6']);
      changes.push('在 [agents] 中补齐 max_concurrent_threads_per_session = 6');
    } else {
      const parsed = parseStrictTomlInt(maxThreads.value);
      if (parsed === null || parsed < 6) {
        replaceKeySpan(lines, maxThreads, 'max_concurrent_threads_per_session', '6');
        changes.push('将 [agents] max_concurrent_threads_per_session 提升至 6');
      }
    }

    const updatedAgentsRange = findSectionRange(lines, 'agents');
    const maxDepth = findKeyInRange(lines, updatedAgentsRange, 'max_depth');
    if (!maxDepth) {
      insertLinesAtSectionEnd(lines, 'agents', ['max_depth = 2']);
      changes.push('在 [agents] 中补齐 max_depth = 2');
    } else {
      const parsed = parseStrictTomlInt(maxDepth.value);
      if (parsed === null || parsed < 2) {
        replaceKeySpan(lines, maxDepth, 'max_depth', '2');
        changes.push('将 [agents] max_depth 提升至 2');
      }
    }
  }

  // 3. Ensure [agents.coach-*] blocks exist and fix erroneous ".codex/agents/" relative paths
  const finalAgentsRange = findSectionRange(lines, 'agents');
  for (const agent of DEFAULT_CODEX_AGENTS) {
    const secName = `agents.${agent.name}`;
    const secRange = findSectionRange(lines, secName);
    const hasSection = Boolean(secRange);
    const inAgentsDecl = finalAgentsRange
      ? findAgentDeclarationInRange(lines, finalAgentsRange, agent.name)
      : null;
    const hasInAgents = Boolean(inAgentsDecl);
    const hasDottedRoot = hasTopLevelDottedAgent(lines, agent.name);

    if (secRange) {
      const cfgMatch = findKeyInRange(lines, secRange, 'config_file');
      if (cfgMatch && isPrefixedAgentConfigPath(cfgMatch.value)) {
        replaceKeySpan(lines, cfgMatch, 'config_file', stripCodexPrefixFromAgentPath(cfgMatch.value));
        changes.push(`修正 [${secName}] config_file 相对路径为 agents/${agent.name}.toml`);
      }
    }
    if (finalAgentsRange) {
      for (const stmt of collectTomlStatements(lines)) {
        if (stmt.startIndex <= finalAgentsRange.start) continue;
        if (stmt.startIndex >= finalAgentsRange.end) break;
        const kv = splitTomlKeyValue(stmt.text);
        if (kv && kv.segments && kv.segments[0] === agent.name) {
          for (let idx = stmt.startIndex; idx <= stmt.endIndex; idx += 1) {
            const replaced = lines[idx].replace(/(['"])\.codex[\\/]+agents[\\/]/gi, '$1agents/');
            if (replaced !== lines[idx]) {
              lines[idx] = replaced;
              changes.push(`修正 [agents].${agent.name} config_file 相对路径为 agents/${agent.name}.toml`);
            }
          }
        }
      }
    }
    if (!hasSection && !hasInAgents && !hasDottedRoot) {
      appendTomlBlock(lines, [
        `[${secName}]`,
        `description = "${agent.description}"`,
        `config_file = "${agent.configFile}"`,
      ]);
      changes.push(`补充 [${secName}] 注册区块`);
    }
  }

  if (changes.length > 0) {
    fs.writeFileSync(fullPath, lines.join(eol) + eol, 'utf8');
  }

  return {
    applied: true,
    changed: changes.length > 0,
    path: '.codex/config.toml',
    changes,
  };
}

function detectStealthMode(stateObj) {
  const contState = readJsonSafe(path.join('.dev-coach', 'continue-state.json'));
  if (contState && typeof contState.mode === 'string') {
    return contState.mode === 'stealth';
  }
  if (stateObj && (stateObj.mode === 'stealth' || stateObj.hostingMode === 'stealth')) {
    return true;
  }
  const stealthRulesPath = path.join(PROJECT_ROOT, '.dev-coach', 'AGENTS.dev-coach.md');
  const rootAgentsPath = path.join(PROJECT_ROOT, 'AGENTS.md');
  if (fs.existsSync(stealthRulesPath)) {
    if (!fs.existsSync(rootAgentsPath)) {
      return true;
    }
    const rootContent = fs.readFileSync(rootAgentsPath, 'utf8');
    const isTracked = tryGit(['ls-files', '--error-unmatch', '--', 'AGENTS.md']).ok;
    if (isTracked && !rootContent.includes('<!-- dev-coach:start -->')) {
      return true;
    }
  }
  return false;
}

function printHelp() {
  console.log('用法: node .dev-coach/scripts/doctor.mjs [--target <目录>] [--json] [--fix-codex] [--install-git-hook] [--day0] [--check-3p] [--probe-host <url>] [--skip-net] [--no-hub] [--help]');
  console.log('检查指定项目空间的 Node.js、Git、配置状态、多 Agent 嵌套就绪度、多宿主适配完整性、全局/本地引擎路径、Git pre-commit 钩子、Day 0 环境诊断及三方服务集成核对。');
  console.log('');
  console.log('选项:');
  console.log('  --target <目录>      指定待体检的项目根目录（默认为当前工作目录）');
  console.log('  --json               以机器可读 JSON 格式输出体检结果');
  console.log('  --fix-codex          无损补齐 .codex/config.toml 的 2 层嵌套与 coach-manager 配置（保留现有自定义项）');
  console.log('  --install-git-hook   安装 Git pre-commit 硬门禁守卫钩子');
  console.log('  --day0               运行 Day 0 环境诊断（Node/Git/Python/镜像连通/Windows 执行策略/BOM-CRLF/端口占用）');
  console.log('  --check-3p           运行三方服务集成核对（OAuth/支付/Webhook 验签幂等/OSS-S3 ACL 与 CORS 清单，密钥统一 <REDACTED>）');
  console.log('  --probe-host <url>   覆盖 --day0 默认联网探测地址（离线测试可用本地 HTTP 服务）');
  console.log('  --skip-net           在 --day0 检查中跳过外网探测');
  console.log('  --no-hub             跳过向全局 ~/.dev-coach-hub/ 惰性注册当前项目');
  console.log('  --help               显示帮助说明');
}

function parseCliArgs(argv) {
  const args = expandEqualsArgs(argv);
  let asJson = false;
  let fixCodex = false;
  let installGitHook = false;
  let day0 = false;
  let check3p = false;
  let skipNet = false;
  let noHub = false;
  let probeHost = '';
  let help = false;
  let target = '';
  let error = '';
  const unknown = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--json') {
      asJson = true;
    } else if (arg === '--fix-codex') {
      fixCodex = true;
    } else if (arg === '--install-git-hook') {
      installGitHook = true;
    } else if (arg === '--day0') {
      day0 = true;
    } else if (arg === '--check-3p') {
      check3p = true;
    } else if (arg === '--skip-net') {
      skipNet = true;
    } else if (arg === '--no-hub') {
      noHub = true;
    } else if (arg === '--probe-host') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        error = '--probe-host 缺少探测 URL';
      } else {
        probeHost = next;
        i += 1;
      }
    } else if (arg === '--target') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        error = '--target 缺少有效目录路径';
      } else {
        target = next;
        i += 1;
      }
    } else {
      unknown.push(arg);
    }
  }
  return { asJson, fixCodex, installGitHook, day0, check3p, skipNet, noHub, probeHost, help, target, error, unknown };
}

function assertExists(relPath) {
  const full = path.join(PROJECT_ROOT, relPath);
  if (!fs.existsSync(full)) {
    throw new Error(`缺少 ${relPath}`);
  }
  return full;
}

function assertNonEmptyFile(relPath) {
  const full = assertExists(relPath);
  const content = fs.readFileSync(full, 'utf8');
  if (!content.trim()) {
    throw new Error(`${relPath} 内容为空`);
  }
  return content;
}

function assertValidSkill(relPath, expectedName) {
  const content = assertNonEmptyFile(relPath);
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(content);
  if (!fmMatch) {
    throw new Error(`${relPath} 缺少有效的 YAML frontmatter`);
  }
  const frontmatter = fmMatch[1];
  const body = fmMatch[2];
  const nameMatch = /^name:\s*(.+)$/m.exec(frontmatter);
  const descMatch = /^description:\s*(.+)$/m.exec(frontmatter);
  if (!nameMatch || !nameMatch[1].trim()) {
    throw new Error(`${relPath} frontmatter 缺少 name 字段`);
  }
  if (nameMatch[1].trim() !== expectedName) {
    throw new Error(`${relPath} 的 name (${nameMatch[1].trim()}) 与目录名 (${expectedName}) 不一致`);
  }
  if (!descMatch || !descMatch[1].trim()) {
    throw new Error(`${relPath} frontmatter 缺少 description 字段`);
  }
  if (!body.trim()) {
    throw new Error(`${relPath} 正文内容为空`);
  }

  const skillDirRel = path.dirname(relPath);
  const refsDirFull = path.join(PROJECT_ROOT, skillDirRel, 'references');
  if (fs.existsSync(refsDirFull)) {
    const refEntries = fs.readdirSync(refsDirFull, { withFileTypes: true });
    for (const entry of refEntries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        assertNonEmptyFile(path.join(skillDirRel, 'references', entry.name));
      }
    }
  }
  const refLinkRe = /\breferences\/([A-Za-z0-9._-]+\.md)\b/g;
  let refMatch;
  while ((refMatch = refLinkRe.exec(body)) !== null) {
    assertNonEmptyFile(path.join(skillDirRel, 'references', refMatch[1]));
  }
}

function assertValidCodexOpenAiYaml(relPath, expectedSkillName) {
  const content = assertNonEmptyFile(relPath);
  if (!/^interface:\s*$/m.test(content)) {
    throw new Error(`${relPath} 缺少 interface: 区块`);
  }
  if (!/^\s+display_name:\s*\S+/m.test(content)) {
    throw new Error(`${relPath} 缺少 interface.display_name`);
  }
  if (!/^\s+short_description:\s*\S+/m.test(content)) {
    throw new Error(`${relPath} 缺少 interface.short_description`);
  }
  const promptMatch = /^\s+default_prompt:\s*(.+)$/m.exec(content);
  if (!promptMatch || !promptMatch[1].includes(`$${expectedSkillName}`)) {
    throw new Error(`${relPath} 的 interface.default_prompt 必须包含 $${expectedSkillName}`);
  }
  if (!/^policy:\s*$/m.test(content) || !/^\s+allow_implicit_invocation:\s*false\s*$/m.test(content)) {
    throw new Error(`${relPath} 必须设置 policy.allow_implicit_invocation: false`);
  }
}

function assertValidCursorSubagent(relPath, role) {
  const content = assertNonEmptyFile(relPath);
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(content);
  if (!fmMatch) {
    throw new Error(`${relPath} 缺少有效的 YAML frontmatter`);
  }
  const frontmatter = fmMatch[1];
  const body = fmMatch[2];
  const nameMatch = /^name:\s*(.+)$/m.exec(frontmatter);
  const descMatch = /^description:\s*(.+)$/m.exec(frontmatter);
  const readonlyMatch = /^readonly:\s*(true|false)\s*$/m.exec(frontmatter);
  if (!nameMatch || nameMatch[1].trim() !== role.name) {
    throw new Error(`${relPath} frontmatter 缺少匹配的 name (${role.name})`);
  }
  if (!descMatch || !descMatch[1].trim()) {
    throw new Error(`${relPath} frontmatter 缺少 description 字段`);
  }
  if (!readonlyMatch || readonlyMatch[1] !== String(role.readonly)) {
    throw new Error(`${relPath} readonly 必须为 ${role.readonly}`);
  }
  if (!body.trim()) {
    throw new Error(`${relPath} 正文内容为空`);
  }
}

function assertValidCodexSubagent(relPath) {
  const content = assertNonEmptyFile(relPath);
  if (!/^name\s*=\s*["'][^"']+["']/m.test(content)) {
    throw new Error(`${relPath} 缺少非空 name 字段`);
  }
  if (!content.includes('developer_instructions')) {
    throw new Error(`${relPath} 缺少 developer_instructions`);
  }
}

function assertValidMcpConfig(relPath, options = {}) {
  const raw = assertNonEmptyFile(relPath);
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`${relPath} JSON 解析失败: ${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${relPath} 必须为 JSON 对象`);
  }
  const server = parsed.mcpServers && parsed.mcpServers['dev-coach'];
  if (!server || typeof server !== 'object' || typeof server.command !== 'string' || !Array.isArray(server.args)) {
    throw new Error(`${relPath} 缺少有效的 mcpServers.dev-coach 配置`);
  }
  const entryArg = server.args[0];
  if (typeof entryArg === 'string' && entryArg.includes('mcp-server.mjs') && !entryArg.startsWith('<')) {
    const resolvedEntry = path.isAbsolute(entryArg) ? entryArg : path.resolve(PROJECT_ROOT, entryArg);
    if (!fs.existsSync(resolvedEntry)) {
      throw new Error(`${relPath} 引用的 MCP 服务脚本不存在: ${entryArg}`);
    }
  }
  if (options.expectedFallbackMode && (!parsed.policy || parsed.policy.fallbackMode !== options.expectedFallbackMode)) {
    throw new Error(`${relPath} 缺少 policy.fallbackMode="${options.expectedFallbackMode}"`);
  }
  if (options.requireCapabilities && (!parsed.capabilities || typeof parsed.capabilities !== 'object')) {
    throw new Error(`${relPath} 缺少 capabilities 声明`);
  }
  return parsed;
}

function inspectGitPreCommitHook() {
  const inside = tryGit(['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.out.trim() !== 'true') {
    return { isGitRepo: false, installed: false, hookPath: null, scriptPath: null, scriptExists: false };
  }
  const hookRes = tryGit(['rev-parse', '--git-path', 'hooks/pre-commit']);
  if (!hookRes.ok || !hookRes.out.trim()) {
    return { isGitRepo: true, installed: false, hookPath: null, scriptPath: null, scriptExists: false };
  }
  const rawHookPath = hookRes.out.trim();
  const hookPath = path.isAbsolute(rawHookPath) ? path.normalize(rawHookPath) : path.resolve(PROJECT_ROOT, rawHookPath);
  if (!fs.existsSync(hookPath)) {
    return { isGitRepo: true, installed: false, hookPath, scriptPath: null, scriptExists: false };
  }
  const raw = fs.readFileSync(hookPath, 'utf8').replace(/\r\n/g, '\n');
  const startIdx = raw.indexOf(PRE_COMMIT_START_MARKER);
  const endIdx = raw.indexOf(PRE_COMMIT_END_MARKER);
  const validMarkers = startIdx !== -1 && endIdx !== -1 && endIdx > startIdx;
  if (!validMarkers) {
    return { isGitRepo: true, installed: false, hookPath, scriptPath: null, scriptExists: false };
  }
  const block = raw.slice(startIdx, endIdx + PRE_COMMIT_END_MARKER.length);
  const m = /node\s+'([^']+)'\s+run/.exec(block);
  const scriptPath = m ? m[1] : null;
  const scriptExists = Boolean(scriptPath && fs.existsSync(scriptPath));
  return { isGitRepo: true, installed: true, hookPath, scriptPath, scriptExists };
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.help) {
    printHelp();
    process.exit(0);
  }
  if (cli.error) {
    if (cli.asJson) {
      console.log(JSON.stringify({ ok: false, error: cli.error }, null, 2));
    } else {
      console.error(`❌ ${cli.error}`);
    }
    process.exit(1);
  }
  if (cli.unknown.length > 0) {
    const errMsg = `未知参数: ${cli.unknown.join(' ')}（使用 --help 查看用法）`;
    if (cli.asJson) {
      console.log(JSON.stringify({ ok: false, error: errMsg }, null, 2));
    } else {
      console.error(`❌ ${errMsg}`);
    }
    process.exit(1);
  }
  if (cli.target) {
    const resolvedTarget = path.resolve(cli.target);
    if (!fs.existsSync(resolvedTarget) || !fs.statSync(resolvedTarget).isDirectory()) {
      const errMsg = `目标项目目录不存在或不是有效目录: ${resolvedTarget}`;
      if (cli.asJson) {
        console.log(JSON.stringify({ ok: false, error: errMsg }, null, 2));
      } else {
        console.error(`❌ ${errMsg}`);
      }
      process.exit(1);
    }
    PROJECT_ROOT = resolvedTarget;
  }

  let fixCodexResult = null;
  if (cli.fixCodex) {
    try {
      fixCodexResult = patchCodexConfigToml();
    } catch (err) {
      const errMsg = `修补 .codex/config.toml 失败: ${err.message}`;
      if (cli.asJson) {
        console.log(JSON.stringify({ ok: false, error: errMsg }, null, 2));
      } else {
        console.error(`❌ ${errMsg}`);
      }
      process.exit(1);
    }
  }

  const results = [];

  function check(label, fn) {
    try {
      const res = fn();
      if (res && typeof res === 'object' && !Array.isArray(res) && res.status) {
        results.push({
          ok: res.status !== 'fail',
          status: res.status,
          label,
          detail: res.detail || '通过',
        });
      } else {
        results.push({
          ok: true,
          status: 'pass',
          label,
          detail: typeof res === 'string' && res ? res : '通过',
        });
      }
    } catch (err) {
      results.push({ ok: false, status: 'fail', label, detail: err.message });
    }
  }

  check('Node.js 版本 (>= 18)', () => {
    const major = Number.parseInt(process.versions.node.split('.')[0], 10);
    if (major < 18) {
      throw new Error(`当前 Node.js v${process.versions.node}，需要 >= 18`);
    }
    return `v${process.versions.node}`;
  });

  check('Git 可用性', () => {
    const out = execFileSync('git', ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    return out;
  });

  let configuredAdapters = ['cursor', 'codex'];
  let configuredModules = ['dev', 'qa'];
  let stateObj = null;
  const stateRelPath = path.join('.dev-coach', 'state.json');
  const stateFullPath = path.join(PROJECT_ROOT, stateRelPath);
  const hasBootstrappedState = fs.existsSync(stateFullPath);

  if ((cli.day0 || cli.check3p) && !hasBootstrappedState) {
    let day0Result = null;
    if (cli.day0) {
      day0Result = await inspectDay0Environment(PROJECT_ROOT, {
        probeHost: cli.probeHost || undefined,
        skipNet: cli.skipNet,
      });
      for (const item of day0Result.day0Diagnostics) {
        results.push({
          ok: item.status !== 'fail',
          status: item.status,
          label: `Day0: ${item.label}`,
          detail: item.detail,
        });
      }
    }

    let thirdPartyResult = null;
    if (cli.check3p) {
      thirdPartyResult = buildThirdPartyChecklist(PROJECT_ROOT);
      for (const f of thirdPartyResult.findings) {
        results.push({
          ok: f.severity !== 'P0',
          status: f.severity === 'P0' ? 'fail' : 'warn',
          label: `3P [${f.id}] (${f.file}:${f.line})`,
          detail: f.title,
        });
      }
      if (thirdPartyResult.findings.length === 0) {
        results.push({
          ok: true,
          status: 'pass',
          label: '3P 三方服务集成核对',
          detail: thirdPartyResult.hasThirdPartyIntegrations
            ? '已核对检测到的 OAuth/支付/Webhook/OSS 配置，未发现 P0/P1 阻断'
            : '未检测到 OAuth/支付/Webhook/OSS 三方集成风险',
        });
      }
    }

    const failed = results.filter((r) => !r.ok).length;
    const warnings = results.filter((r) => r.status === 'warn').length;
    const ok = failed === 0;
    const mode = cli.day0 && cli.check3p ? 'day0+check-3p' : cli.check3p ? 'check-3p' : 'day0';
    if (cli.asJson) {
      console.log(
        JSON.stringify(
          {
            ok,
            mode,
            bootstrapped: false,
            failed,
            warnings,
            ...(day0Result ? { day0: day0Result } : {}),
            ...(thirdPartyResult ? { thirdParty: thirdPartyResult } : {}),
            checks: results,
          },
          null,
          2
        )
      );
      process.exit(ok ? 0 : 1);
    }
    if (day0Result) {
      console.log('=== Dev Coach Day 0 环境前置诊断 ===');
      for (const item of day0Result.day0Diagnostics) {
        const icon = item.status === 'fail' ? '❌' : item.status === 'warn' ? '⚠️' : '✅';
        console.log(`${icon} ${item.label}：${item.detail}`);
        if (item.status !== 'pass') {
          console.log(`   原因: ${item.plainSymptom}`);
          if (item.fixCommand) {
            console.log(`   建议修复: ${item.fixCommand}${item.requiresAdmin === false ? ' (无需管理员权限)' : ''}`);
          }
        }
      }
    }
    if (thirdPartyResult) {
      console.log('=== Dev Coach 三方服务集成核对清单 (--check-3p) ===');
      if (thirdPartyResult.findings.length === 0) {
        console.log('✅ 未发现三方服务回调/验签/OSS 安全阻断。');
      } else {
        for (const f of thirdPartyResult.findings) {
          const icon = f.severity === 'P0' ? '❌' : '⚠️';
          console.log(`${icon} [${f.severity}] ${f.id} (${f.file}:${f.line}) ${f.title}`);
          console.log(`   ${f.detail}`);
          if (f.fix) console.log(`   建议: ${f.fix}`);
        }
      }
      for (const cat of thirdPartyResult.checklist) {
        if (cat.detected) {
          console.log(`📋 ${cat.label}:`);
          for (const item of cat.items) {
            console.log(`   - ${item}`);
          }
        }
      }
    }
    process.exit(ok ? 0 : 1);
  }

  if (hasBootstrappedState) {
    check('部署状态 (.dev-coach/state.json)', () => {
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(stateFullPath, 'utf8'));
      } catch (err) {
        throw new Error(`JSON 解析失败: ${err.message}`);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('state.json 必须为 JSON 对象');
      }
      stateObj = parsed;
      if (parsed.adapters !== undefined) {
        if (!Array.isArray(parsed.adapters) || parsed.adapters.length === 0) {
          throw new Error('state.json 中的 adapters 必须为非空数组');
        }
        for (const adapter of parsed.adapters) {
          if (typeof adapter !== 'string' || !VALID_ADAPTERS.has(adapter)) {
            throw new Error(`state.json 包含不支持的适配器: ${adapter}`);
          }
        }
        configuredAdapters = [...new Set(parsed.adapters)];
      }
      if (parsed.modules !== undefined) {
        if (!Array.isArray(parsed.modules) || parsed.modules.length === 0) {
          throw new Error('state.json 中的 modules 必须为非空数组');
        }
        for (const mod of parsed.modules) {
          if (typeof mod !== 'string' || !VALID_MODULES.has(mod)) {
            throw new Error(`state.json 包含不支持的模块: ${mod}`);
          }
        }
        const normalizedModules = [...new Set(parsed.modules)];
        if (!normalizedModules.includes('dev') || !normalizedModules.includes('qa')) {
          throw new Error('当前阶段交付测试助手仅支持与开发助手配套使用，modules 必须同时包含 dev 与 qa');
        }
        configuredModules = normalizedModules;
      }
      return `有效 (模块: ${configuredModules.join(', ')} | 适配端: ${configuredAdapters.join(', ')})`;
    });
  }

  const isGlobalEngine = isGlobalEngineMode(PROJECT_ROOT, stateObj && stateObj.engineMode);
  const resolvedEngineRoot = isGlobalEngine
    ? resolveEngineRoot(PROJECT_ROOT, stateObj && stateObj.engineRoot)
    : null;

  let installGitHookResult = null;
  if (cli.installGitHook) {
    try {
      const hookTool = resolveToolPath(PROJECT_ROOT, 'git-hook.mjs', resolvedEngineRoot);
      const out = execFileSync(
        process.execPath,
        [
          hookTool,
          'install',
          '--target',
          PROJECT_ROOT,
          ...(resolvedEngineRoot ? ['--engine-root', resolvedEngineRoot] : []),
          '--json',
        ],
        {
          cwd: PROJECT_ROOT,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      installGitHookResult = JSON.parse(out);
    } catch (err) {
      const errMsg = `安装 Git pre-commit 钩子失败: ${err.message}`;
      if (cli.asJson) {
        console.log(JSON.stringify({ ok: false, error: errMsg }, null, 2));
      } else {
        console.error(`❌ ${errMsg}`);
      }
      process.exit(1);
    }
  }

  const commandStyle = resolveProjectCommandStyle(PROJECT_ROOT);
  const activeVariants = getActiveVariants(commandStyle);
  const activeCommandSet = getActiveCommandNames(commandStyle, configuredModules);
  const CONT_REQUIRED_SKILLS = [
    ...activeVariants.map((v) => PAIR_BY_ID.get('analyze')[v]),
    ...activeVariants.map((v) => PAIR_BY_ID.get('takeover')[v]),
  ];
  const CONT_REQUIRED_COMMANDS = CONT_REQUIRED_SKILLS.map((s) => `${s}.md`);
  const UPDATE_REQUIRED_SKILLS = activeVariants.map((v) => PAIR_BY_ID.get('update')[v]);
  const UPDATE_REQUIRED_COMMANDS = UPDATE_REQUIRED_SKILLS.map((s) => `${s}.md`);
  const SYNC_REQUIRED_SKILLS = activeVariants.map((v) => PAIR_BY_ID.get('sync')[v]);
  const SYNC_REQUIRED_COMMANDS = SYNC_REQUIRED_SKILLS.map((s) => `${s}.md`);
  const QA_REQUIRED_SKILLS = activeVariants.map((v) => PAIR_BY_ID.get('qa')[v]);
  const QA_REQUIRED_COMMANDS = QA_REQUIRED_SKILLS.map((s) => `${s}.md`);

  let configInfo = { exists: false, initialized: false, data: null };
  check('初始配置 (.dev-coach/config.json)', () => {
    const cfgFull = path.join(PROJECT_ROOT, '.dev-coach', 'config.json');
    if (!fs.existsSync(cfgFull)) {
      return {
        status: 'warn',
        detail: '尚未执行 /dc-init 初始化配置（可输入 /dc-init 或 $dc-init 完成白话初始配置）',
      };
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(cfgFull, 'utf8'));
    } catch (err) {
      throw new Error(`.dev-coach/config.json JSON 解析失败: ${err.message}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('.dev-coach/config.json 必须为 JSON 对象');
    }
    configInfo = {
      exists: true,
      initialized: Boolean(parsed.initialized),
      data: parsed,
    };
    return `模式: ${parsed.mode || 'managed'}, 类型: ${parsed.projectCategory || 'non-ui'}, 目录风格: ${parsed.layoutStyle || 'en'}, 指令风格: ${parsed.commandStyle || commandStyle}, 管理分身: ${parsed.managerEnabled === false ? '关闭' : '开启'}`;
  });

  const isStealth = detectStealthMode(stateObj);
  const rulesTargetRel = isStealth ? path.join('.dev-coach', 'AGENTS.dev-coach.md') : 'AGENTS.md';
  const manifestObj = readJsonSafe(path.join(PROJECT_ROOT, '.dev-coach', 'manifest.json'));
  const manifestFiles =
    manifestObj && manifestObj.files && typeof manifestObj.files === 'object' ? manifestObj.files : {};

  const hasDev = configuredModules.includes('dev');
  const hasQa = configuredModules.includes('qa');

  let codexNesting = {
    exists: false,
    multiAgent: false,
    maxDepth: null,
    maxConcurrentThreads: null,
    hasCoachManager: false,
    nestingReady: false,
    fallbackMode: 'flat-fallback',
  };

  if (hasDev) {
    check(isStealth ? '隐身托管守则 (.dev-coach/AGENTS.dev-coach.md)' : 'AGENTS.md 开发守则注入', () => {
      const content = assertNonEmptyFile(rulesTargetRel);
      if (
        !content.includes('<!-- dev-coach:start -->') ||
        !content.includes('<!-- dev-coach:end -->')
      ) {
        throw new Error(`${rulesTargetRel} 缺少 dev-coach 标记区块`);
      }
      return isStealth
        ? '已使用隐身托管守则副本，原项目 AGENTS.md 保持未污染'
        : '已注入并保留 dev-coach 标记区块';
    });

    if (isStealth) {
      check('隐身托管 Git 排除区块 (.git/info/exclude)', () => {
        const inside = tryGit(['rev-parse', '--is-inside-work-tree']);
        if (!inside.ok || inside.out !== 'true') {
          return '当前目录尚未处于 Git 工作区，已跳过排除区块校验';
        }
        const excludeRes = tryGit(['rev-parse', '--git-path', 'info/exclude']);
        if (!excludeRes.ok || !excludeRes.out) {
          throw new Error('无法定位 .git/info/exclude');
        }
        const excludePath = path.isAbsolute(excludeRes.out)
          ? excludeRes.out
          : path.join(PROJECT_ROOT, excludeRes.out);
        const excludeContent = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
        if (
          !excludeContent.includes('# dev-coach-stealth:start') ||
          !excludeContent.includes('# dev-coach-stealth:end')
        ) {
          throw new Error('.git/info/exclude 缺少 # dev-coach-stealth 排除区块');
        }
        return '已在 .git/info/exclude 生效（不修改原仓库 .gitignore）';
      });
    }

    if (configuredAdapters.includes('cursor')) {
      check(`Cursor 开发适配 (.cursor/rules、${DEV_REQUIRED_SKILLS.length} 个技能与 ${SUBAGENT_ROLES.length} 个子分身)`, () => {
        assertNonEmptyFile(path.join('.cursor', 'rules', 'dev-coach.mdc'));
        for (const skill of DEV_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.cursor', 'skills', skill, 'SKILL.md'), skill);
        }
        for (const role of SUBAGENT_ROLES) {
          assertValidCursorSubagent(path.join('.cursor', 'agents', `${role.name}.md`), role);
        }
        return `dev-coach 规则 + ${DEV_REQUIRED_SKILLS.length} 个技能 + ${SUBAGENT_ROLES.length} 个子分身就绪`;
      });
    }

    if (configuredAdapters.includes('codex')) {
      check(`Codex 开发适配 (.codex/config.toml、${DEV_REQUIRED_SKILLS.length} 个技能与 ${SUBAGENT_ROLES.length} 个子分身)`, () => {
        assertNonEmptyFile(path.join('.codex', 'config.toml'));
        for (const skill of DEV_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.codex', 'skills', skill, 'SKILL.md'), skill);
        }
        for (const role of SUBAGENT_ROLES) {
          assertValidCodexSubagent(path.join('.codex', 'agents', `${role.name}.toml`));
        }
        return `config.toml + ${DEV_REQUIRED_SKILLS.length} 个技能 + ${SUBAGENT_ROLES.length} 个子分身就绪`;
      });

      check('Codex 多 Agent 嵌套就绪度 (.codex/config.toml)', () => {
        const rawToml = assertNonEmptyFile(path.join('.codex', 'config.toml'));
        const meta = parseCodexTomlMeta(rawToml);
        const ready = Boolean(
          meta.multiAgentV2 &&
          !meta.hasLegacyMultiAgent &&
          !meta.hasPrefixedConfigFile &&
          meta.maxDepth !== null && meta.maxDepth >= 2 &&
          meta.maxConcurrentThreads !== null && meta.maxConcurrentThreads >= 6 &&
          meta.hasCoachManager
        );
        codexNesting = {
          exists: true,
          multiAgent: meta.multiAgent,
          multiAgentV2: meta.multiAgentV2,
          hasLegacyMultiAgent: meta.hasLegacyMultiAgent,
          hasPrefixedConfigFile: meta.hasPrefixedConfigFile,
          maxDepth: meta.maxDepth,
          maxConcurrentThreads: meta.maxConcurrentThreads,
          hasCoachManager: meta.hasCoachManager,
          nestingReady: ready,
          fallbackMode: ready ? 'manager-nested' : 'flat-fallback',
        };
        if (ready) {
          return `multi_agent_v2=true, max_depth=${meta.maxDepth}, max_concurrent_threads_per_session=${meta.maxConcurrentThreads}, [agents.coach-manager] 已就绪`;
        }
        const missing = [];
        if (!meta.multiAgentV2) missing.push('multi_agent_v2=true');
        if (meta.hasLegacyMultiAgent) missing.push('已弃用 multi_agent 需升级为 multi_agent_v2=true');
        if (meta.hasPrefixedConfigFile) missing.push('config_file 需移除多余 .codex/ 前缀');
        if (meta.maxDepth === null || meta.maxDepth < 2) missing.push('max_depth>=2');
        if (meta.maxConcurrentThreads === null || meta.maxConcurrentThreads < 6) {
          missing.push('max_concurrent_threads_per_session>=6');
        }
        if (!meta.hasCoachManager) missing.push('[agents.coach-manager]');
        return {
          status: 'warn',
          detail: `当前缺少/需修正 ${missing.join('、')}（将自动降级为扁平编排；可运行 node .dev-coach/scripts/doctor.mjs --fix-codex 无损补齐）`,
        };
      });
    }

    if (configuredAdapters.includes('agents')) {
      check(`开放标准技能适配 (.agents/skills/ 共 ${DEV_REQUIRED_SKILLS.length} 个核心技能)`, () => {
        for (const skill of DEV_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.agents', 'skills', skill, 'SKILL.md'), skill);
        }
        return `.agents/skills/ ${DEV_REQUIRED_SKILLS.length} 个核心技能就绪`;
      });
    }

    if (configuredAdapters.includes('claudecode')) {
      check(`ClaudeCode 开发适配 (${CLAU_RULE_FILE} 与 .${CLAU_WORD}/)`, () => {
        const claudeDirRel = `.${CLAU_WORD}`;
        const claudeSettingsRel = path.join(claudeDirRel, 'settings.json');
        const claudeRuleTarget = isStealth ? path.join('.dev-coach', 'AGENTS.dev-coach.md') : CLAU_RULE_FILE;
        const ruleContent = assertNonEmptyFile(claudeRuleTarget);
        if (
          !ruleContent.includes('<!-- dev-coach:start -->') ||
          !ruleContent.includes('<!-- dev-coach:end -->')
        ) {
          throw new Error(`${claudeRuleTarget} 缺少 dev-coach 标记区块`);
        }
        const settingsFull = path.join(PROJECT_ROOT, claudeSettingsRel);
        let settingsStatus = '未配置 hooks settings.json';
        if (fs.existsSync(settingsFull)) {
          const parsed = readJsonSafe(claudeSettingsRel);
          if (!parsed || Array.isArray(parsed)) {
            throw new Error(`${claudeSettingsRel} 必须为有效 JSON 对象`);
          }
          settingsStatus = `${claudeSettingsRel} 就绪`;
        }
        return `${claudeRuleTarget} dev-coach 区块就绪 (${settingsStatus})`;
      });
    }

    if (configuredAdapters.includes('antigravity')) {
      check(`Antigravity 开发适配 (.agent/rules、${DEV_REQUIRED_SKILLS.length} 个技能与 .antigravity/mcp.json)`, () => {
        assertNonEmptyFile(path.join('.agent', 'rules', 'dev-coach.md'));
        for (const skill of DEV_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.agent', 'skills', skill, 'SKILL.md'), skill);
        }
        assertValidMcpConfig(path.join('.antigravity', 'mcp.json'));
        if (!isStealth && stateObj && stateObj.createdGeminiMd) {
          const gContent = assertNonEmptyFile('GEMINI.md');
          if (!gContent.includes('<!-- dev-coach:start -->')) {
            throw new Error('GEMINI.md 缺少 dev-coach 标记区块');
          }
        }
        return `dev-coach.md + ${DEV_REQUIRED_SKILLS.length} 个技能 + .antigravity/mcp.json 就绪`;
      });
    }

    if (configuredAdapters.includes('workbuddy')) {
      check(`WorkBuddy 开发适配 (.workbuddy/rules、${DEV_REQUIRED_SKILLS.length} 个技能与 mcp.json)`, () => {
        assertNonEmptyFile(path.join('.workbuddy', 'rules', 'dev-coach.md'));
        for (const skill of DEV_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.workbuddy', 'skills', skill, 'SKILL.md'), skill);
        }
        assertValidMcpConfig(path.join('.workbuddy', 'mcp.json'));
        return `dev-coach.md + ${DEV_REQUIRED_SKILLS.length} 个技能 + .workbuddy/mcp.json 就绪`;
      });
    }

    if (configuredAdapters.includes('deepseekharness')) {
      check(`DeepSeek Harness 开发适配 (.deepseek/rules、${DEV_REQUIRED_SKILLS.length} 个技能与 harness.json)`, () => {
        assertNonEmptyFile(path.join('.deepseek', 'rules', 'dev-coach.md'));
        for (const skill of DEV_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.deepseek', 'skills', skill, 'SKILL.md'), skill);
        }
        assertValidMcpConfig(path.join('.deepseek', 'harness.json'), { expectedFallbackMode: 'flat-fallback' });
        return `dev-coach.md + ${DEV_REQUIRED_SKILLS.length} 个技能 + .deepseek/harness.json 就绪`;
      });
    }

    if (configuredAdapters.includes('hermes')) {
      check(`Hermes 开发适配 (.hermes/rules、${DEV_REQUIRED_SKILLS.length} 个技能与 hermes.json)`, () => {
        assertNonEmptyFile(path.join('.hermes', 'rules', 'dev-coach.md'));
        for (const skill of DEV_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.hermes', 'skills', skill, 'SKILL.md'), skill);
        }
        assertValidMcpConfig(path.join('.hermes', 'hermes.json'), { requireCapabilities: true });
        return `dev-coach.md + ${DEV_REQUIRED_SKILLS.length} 个技能 + .hermes/hermes.json 就绪`;
      });
    }

    if (configuredAdapters.includes('windsurfide')) {
      check(`WindsurfIDE 开发适配 (.${WIND_WORD}/rules)`, () => {
        assertNonEmptyFile(path.join(`.${WIND_WORD}`, 'rules', 'dev-coach.md'));
        return `.${WIND_WORD}/rules/dev-coach.md 就绪`;
      });
    }

    if (configuredAdapters.includes('clineext')) {
      check(`ClineExt 开发适配 (.${CLINE_WORD}rules)`, () => {
        assertNonEmptyFile(`.${CLINE_WORD}rules`);
        return `.${CLINE_WORD}rules 就绪`;
      });
    }

    if (configuredAdapters.includes('copilotcli')) {
      check(`CopilotCLI 开发适配 (.github/${COPILOT_RULE_NAME})`, () => {
        assertNonEmptyFile(path.join('.github', COPILOT_RULE_NAME));
        return `.github/${COPILOT_RULE_NAME} 就绪`;
      });
    }

    if (configuredAdapters.includes('opencodecli')) {
      check('OpenCodeCLI 开发适配 (opencode.json)', () => {
        assertValidMcpConfig('opencode.json');
        return 'opencode.json MCP 配置就绪';
      });
    }

    check('首次初始化命令与技能 (dc-init)', () => {
      const candidatePaths = [
        ...FIRST_REQUIRED_COMMANDS.map((c) => `.cursor/commands/${c}`),
        ...FIRST_REQUIRED_SKILLS.map((s) => `.cursor/skills/${s}/SKILL.md`),
        ...FIRST_REQUIRED_SKILLS.map((s) => `.codex/skills/${s}/SKILL.md`),
        ...FIRST_REQUIRED_SKILLS.map((s) => `.agents/skills/${s}/SKILL.md`),
        ...FIRST_REQUIRED_COMMANDS.map((c) => `.agent/workflows/${c}`),
        ...FIRST_REQUIRED_SKILLS.map((s) => `.agent/skills/${s}/SKILL.md`),
        ...FIRST_REQUIRED_SKILLS.map((s) => `.workbuddy/skills/${s}/SKILL.md`),
        ...FIRST_REQUIRED_SKILLS.map((s) => `.deepseek/skills/${s}/SKILL.md`),
        ...FIRST_REQUIRED_SKILLS.map((s) => `.hermes/skills/${s}/SKILL.md`),
      ];
      const hasInManifest = candidatePaths.some((p) => Object.prototype.hasOwnProperty.call(manifestFiles, p));
      const hasOnDisk = candidatePaths.some((p) => fs.existsSync(path.join(PROJECT_ROOT, p)));
      if (!hasInManifest && !hasOnDisk) {
        return '尚未安装（兼容旧版或待配套模板补充）';
      }
      if (configuredAdapters.includes('cursor')) {
        for (const cmdFile of FIRST_REQUIRED_COMMANDS) {
          assertNonEmptyFile(path.join('.cursor', 'commands', cmdFile));
        }
        for (const skill of FIRST_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.cursor', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('codex')) {
        for (const skill of FIRST_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.codex', 'skills', skill, 'SKILL.md'), skill);
          assertValidCodexOpenAiYaml(path.join('.codex', 'skills', skill, 'agents', 'openai.yaml'), skill);
        }
      }
      if (configuredAdapters.includes('agents')) {
        for (const skill of FIRST_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.agents', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('antigravity')) {
        for (const cmdFile of FIRST_REQUIRED_COMMANDS) {
          assertNonEmptyFile(path.join('.agent', 'workflows', cmdFile));
        }
        for (const skill of FIRST_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.agent', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('workbuddy')) {
        for (const skill of FIRST_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.workbuddy', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('deepseekharness')) {
        for (const skill of FIRST_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.deepseek', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('hermes')) {
        for (const skill of FIRST_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.hermes', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      return '首次初始化命令与技能 (/dc-init / $dc-init) 完整就绪';
    });

    check(`接续命令与技能 (${CONT_REQUIRED_SKILLS.join(' / ')})`, () => {
      const candidatePaths = [
        ...CONT_REQUIRED_COMMANDS.map((c) => `.cursor/commands/${c}`),
        ...CONT_REQUIRED_SKILLS.map((s) => `.cursor/skills/${s}/SKILL.md`),
        ...CONT_REQUIRED_SKILLS.map((s) => `.codex/skills/${s}/SKILL.md`),
        ...CONT_REQUIRED_SKILLS.map((s) => `.agents/skills/${s}/SKILL.md`),
        ...CONT_REQUIRED_COMMANDS.map((c) => `.agent/workflows/${c}`),
        ...CONT_REQUIRED_SKILLS.map((s) => `.agent/skills/${s}/SKILL.md`),
        ...CONT_REQUIRED_SKILLS.map((s) => `.workbuddy/skills/${s}/SKILL.md`),
        ...CONT_REQUIRED_SKILLS.map((s) => `.deepseek/skills/${s}/SKILL.md`),
        ...CONT_REQUIRED_SKILLS.map((s) => `.hermes/skills/${s}/SKILL.md`),
      ];
      const hasInManifest = candidatePaths.some((p) => Object.prototype.hasOwnProperty.call(manifestFiles, p));
      const hasOnDisk = candidatePaths.some((p) => fs.existsSync(path.join(PROJECT_ROOT, p)));
      if (!hasInManifest && !hasOnDisk) {
        return '尚未安装（兼容旧版或待配套模板补充）';
      }
      if (configuredAdapters.includes('cursor')) {
        for (const cmdFile of CONT_REQUIRED_COMMANDS) {
          assertNonEmptyFile(path.join('.cursor', 'commands', cmdFile));
        }
        for (const skill of CONT_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.cursor', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('codex')) {
        for (const skill of CONT_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.codex', 'skills', skill, 'SKILL.md'), skill);
          assertValidCodexOpenAiYaml(path.join('.codex', 'skills', skill, 'agents', 'openai.yaml'), skill);
        }
      }
      if (configuredAdapters.includes('agents')) {
        for (const skill of CONT_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.agents', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('antigravity')) {
        for (const cmdFile of CONT_REQUIRED_COMMANDS) {
          assertNonEmptyFile(path.join('.agent', 'workflows', cmdFile));
        }
        for (const skill of CONT_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.agent', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('workbuddy')) {
        for (const skill of CONT_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.workbuddy', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('deepseekharness')) {
        for (const skill of CONT_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.deepseek', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('hermes')) {
        for (const skill of CONT_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.hermes', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      return `两阶段接续命令与技能 (${CONT_REQUIRED_SKILLS.map((s) => `/${s}`).join(' / ')}) 完整就绪`;
    });

    check(`更新命令与技能 (${UPDATE_REQUIRED_SKILLS.join(' / ')})`, () => {
      const candidatePaths = [
        ...UPDATE_REQUIRED_COMMANDS.map((c) => `.cursor/commands/${c}`),
        ...UPDATE_REQUIRED_SKILLS.map((s) => `.cursor/skills/${s}/SKILL.md`),
        ...UPDATE_REQUIRED_SKILLS.map((s) => `.codex/skills/${s}/SKILL.md`),
        ...UPDATE_REQUIRED_SKILLS.map((s) => `.agents/skills/${s}/SKILL.md`),
        ...UPDATE_REQUIRED_COMMANDS.map((c) => `.agent/workflows/${c}`),
        ...UPDATE_REQUIRED_SKILLS.map((s) => `.agent/skills/${s}/SKILL.md`),
        ...UPDATE_REQUIRED_SKILLS.map((s) => `.workbuddy/skills/${s}/SKILL.md`),
        ...UPDATE_REQUIRED_SKILLS.map((s) => `.deepseek/skills/${s}/SKILL.md`),
        ...UPDATE_REQUIRED_SKILLS.map((s) => `.hermes/skills/${s}/SKILL.md`),
      ];
      const hasInManifest = candidatePaths.some((p) => Object.prototype.hasOwnProperty.call(manifestFiles, p));
      const hasOnDisk = candidatePaths.some((p) => fs.existsSync(path.join(PROJECT_ROOT, p)));
      if (!hasInManifest && !hasOnDisk) {
        return '尚未安装（兼容旧版或待配套模板补充）';
      }
      if (configuredAdapters.includes('cursor')) {
        for (const cmdFile of UPDATE_REQUIRED_COMMANDS) {
          assertNonEmptyFile(path.join('.cursor', 'commands', cmdFile));
        }
        for (const skill of UPDATE_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.cursor', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('codex')) {
        for (const skill of UPDATE_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.codex', 'skills', skill, 'SKILL.md'), skill);
          assertValidCodexOpenAiYaml(path.join('.codex', 'skills', skill, 'agents', 'openai.yaml'), skill);
        }
      }
      if (configuredAdapters.includes('agents')) {
        for (const skill of UPDATE_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.agents', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('antigravity')) {
        for (const cmdFile of UPDATE_REQUIRED_COMMANDS) {
          assertNonEmptyFile(path.join('.agent', 'workflows', cmdFile));
        }
        for (const skill of UPDATE_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.agent', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('workbuddy')) {
        for (const skill of UPDATE_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.workbuddy', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('deepseekharness')) {
        for (const skill of UPDATE_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.deepseek', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('hermes')) {
        for (const skill of UPDATE_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.hermes', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      return `更新命令与技能 (${UPDATE_REQUIRED_SKILLS.map((s) => `/${s}`).join(' / ')}) 完整就绪`;
    });

    check(`文档同步命令与技能 (${SYNC_REQUIRED_SKILLS.join(' / ')})`, () => {
      const candidatePaths = [
        ...SYNC_REQUIRED_COMMANDS.map((c) => `.cursor/commands/${c}`),
        ...SYNC_REQUIRED_SKILLS.map((s) => `.cursor/skills/${s}/SKILL.md`),
        ...SYNC_REQUIRED_SKILLS.map((s) => `.codex/skills/${s}/SKILL.md`),
        ...SYNC_REQUIRED_SKILLS.map((s) => `.agents/skills/${s}/SKILL.md`),
        ...SYNC_REQUIRED_COMMANDS.map((c) => `.agent/workflows/${c}`),
        ...SYNC_REQUIRED_SKILLS.map((s) => `.agent/skills/${s}/SKILL.md`),
        ...SYNC_REQUIRED_SKILLS.map((s) => `.workbuddy/skills/${s}/SKILL.md`),
        ...SYNC_REQUIRED_SKILLS.map((s) => `.deepseek/skills/${s}/SKILL.md`),
        ...SYNC_REQUIRED_SKILLS.map((s) => `.hermes/skills/${s}/SKILL.md`),
      ];
      const hasInManifest = candidatePaths.some((p) => Object.prototype.hasOwnProperty.call(manifestFiles, p));
      const hasOnDisk = candidatePaths.some((p) => fs.existsSync(path.join(PROJECT_ROOT, p)));
      if (!hasInManifest && !hasOnDisk) {
        return '尚未安装（兼容旧版或待配套模板补充）';
      }
      if (configuredAdapters.includes('cursor')) {
        for (const cmdFile of SYNC_REQUIRED_COMMANDS) {
          assertNonEmptyFile(path.join('.cursor', 'commands', cmdFile));
        }
        for (const skill of SYNC_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.cursor', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('codex')) {
        for (const skill of SYNC_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.codex', 'skills', skill, 'SKILL.md'), skill);
          assertValidCodexOpenAiYaml(path.join('.codex', 'skills', skill, 'agents', 'openai.yaml'), skill);
        }
      }
      if (configuredAdapters.includes('agents')) {
        for (const skill of SYNC_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.agents', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('antigravity')) {
        for (const cmdFile of SYNC_REQUIRED_COMMANDS) {
          assertNonEmptyFile(path.join('.agent', 'workflows', cmdFile));
        }
        for (const skill of SYNC_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.agent', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('workbuddy')) {
        for (const skill of SYNC_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.workbuddy', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('deepseekharness')) {
        for (const skill of SYNC_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.deepseek', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      if (configuredAdapters.includes('hermes')) {
        for (const skill of SYNC_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.hermes', 'skills', skill, 'SKILL.md'), skill);
        }
      }
      return `文档同步命令与技能 (${SYNC_REQUIRED_SKILLS.map((s) => `/${s}`).join(' / ')}) 完整就绪`;
    });

    check('specs/ 文档驱动目录骨架', () => {
      assertExists('specs/project.md');
      assertExists('specs/current');
      assertExists('specs/active');
      assertExists('specs/archive');
      return 'project.md / current / active / archive 完备';
    });

    check(isGlobalEngine ? '全局引擎工具脚本 (engineRoot)' : '开发工具脚本 (.dev-coach/scripts/)', () => {
      const devTools = [
        'checkpoint.mjs',
        'spec-check.mjs',
        'doctor.mjs',
        'board.mjs',
        'hub.mjs',
        'steward.mjs',
        'deploy-gate.mjs',
        'db-guard.mjs',
        'ui-lint.mjs',
        'version-guard.mjs',
        'progress.mjs',
        'continue.mjs',
        'update.mjs',
        'command-style.mjs',
        'doc-sync.mjs',
        'worktree.mjs',
        'legacy-archive.mjs',
      ];
      if (isGlobalEngine) {
        const globalTools = [...new Set([...devTools, 'mcp-server.mjs', 'git-hook.mjs', 'export-plugin.mjs'])];
        for (const name of globalTools) {
          const resolvedTool = resolveToolPath(PROJECT_ROOT, name, resolvedEngineRoot);
          if (!fs.existsSync(resolvedTool) || !fs.readFileSync(resolvedTool, 'utf8').trim()) {
            throw new Error(`全局引擎缺少或为空: ${resolvedTool}`);
          }
        }
        for (const libFile of REQUIRED_TOOL_LIB_FILES) {
          const libFull = path.join(resolvedEngineRoot, 'kit', 'tools', 'lib', libFile);
          if (!fs.existsSync(libFull) || !fs.readFileSync(libFull, 'utf8').trim()) {
            throw new Error(`全局引擎缺少共享库模块: ${libFull}`);
          }
        }
        for (const adapterFile of [
          'base.mjs',
          'lifecycle.mjs',
          'codex.mjs',
          'claudecode.mjs',
          'cursor.mjs',
          'generic-fs.mjs',
          'antigravity.mjs',
          'workbuddy.mjs',
          'deepseekharness.mjs',
          'hermes.mjs',
        ]) {
          const adapterFull = path.join(resolvedEngineRoot, 'kit', 'tools', 'adapters', adapterFile);
          if (!fs.existsSync(adapterFull) || !fs.readFileSync(adapterFull, 'utf8').trim()) {
            throw new Error(`全局引擎缺少适配器模块: ${adapterFull}`);
          }
        }
        return `global 模式就绪 (${resolvedEngineRoot}): ${globalTools.length} 个引擎工具 + ${REQUIRED_TOOL_LIB_FILES.length} 个共享库模块`;
      }

      const manifestScripts = Object.keys(manifestFiles)
        .filter((k) => /^\.dev-coach\/scripts\/[^/]+\.mjs$/.test(k))
        .map((k) => k.slice('.dev-coach/scripts/'.length));
      const allExpectedTools = [...new Set([...devTools, ...manifestScripts])];
      for (const name of allExpectedTools) {
        assertExists(path.join('.dev-coach', 'scripts', name));
      }
      for (const libFile of REQUIRED_TOOL_LIB_FILES) {
        assertNonEmptyFile(path.join('.dev-coach', 'scripts', 'lib', libFile));
      }
      for (const adapterFile of ['base.mjs', 'codex.mjs', 'claudecode.mjs', 'cursor.mjs', 'generic-fs.mjs']) {
        assertNonEmptyFile(path.join('.dev-coach', 'scripts', 'adapters', adapterFile));
      }
      assertNonEmptyFile(path.join('.dev-coach', 'scripts', 'pet-widget', 'widget.mjs'));
      return `${allExpectedTools.length} 个零依赖开发工具 + ${REQUIRED_TOOL_LIB_FILES.length} 个共享库模块全部就绪`;
    });
  }

  if (hasQa) {
    check(isStealth ? '隐身托管交付测试守则 (.dev-coach/AGENTS.dev-coach.md)' : 'AGENTS.md 交付测试守则注入', () => {
      const content = assertNonEmptyFile(rulesTargetRel);
      if (
        !content.includes('<!-- qa-coach:start -->') ||
        !content.includes('<!-- qa-coach:end -->')
      ) {
        throw new Error(`${rulesTargetRel} 缺少 qa-coach 标记区块`);
      }
      return isStealth
        ? '已包含 qa-coach 标记区块（隐身托管副本）'
        : '已注入并保留 qa-coach 标记区块';
    });

    if (configuredAdapters.includes('cursor')) {
      check('Cursor 交付测试适配 (.cursor/commands 与规则/技能)', () => {
        assertNonEmptyFile(path.join('.cursor', 'rules', 'qa-coach.mdc'));
        for (const cmdFile of QA_REQUIRED_COMMANDS) {
          assertNonEmptyFile(path.join('.cursor', 'commands', cmdFile));
        }
        for (const skill of QA_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.cursor', 'skills', skill, 'SKILL.md'), skill);
        }
        return `qa-coach 规则 + ${QA_REQUIRED_SKILLS.map((s) => `/${s}`).join(' / ')} 命令 + ${QA_REQUIRED_SKILLS.length} 个技能就绪`;
      });
    }

    if (configuredAdapters.includes('codex')) {
      check('Codex 交付测试适配 (.codex/config.toml 与技能)', () => {
        assertNonEmptyFile(path.join('.codex', 'config.toml'));
        for (const skill of QA_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.codex', 'skills', skill, 'SKILL.md'), skill);
          assertValidCodexOpenAiYaml(path.join('.codex', 'skills', skill, 'agents', 'openai.yaml'), skill);
        }
        return `config.toml + ${QA_REQUIRED_SKILLS.length} 个交付测试技能 (${QA_REQUIRED_SKILLS.map((s) => `$${s}`).join(' / ')}) 就绪`;
      });
    }

    if (configuredAdapters.includes('agents')) {
      check('开放标准交付测试适配 (.agents/skills/)', () => {
        for (const skill of QA_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.agents', 'skills', skill, 'SKILL.md'), skill);
        }
        return `.agents/skills/ ${QA_REQUIRED_SKILLS.length} 个交付测试技能 (${QA_REQUIRED_SKILLS.map((s) => `/${s}`).join(' / ')}) 就绪`;
      });
    }

    if (configuredAdapters.includes('antigravity')) {
      check('Antigravity 交付测试适配 (.agent/workflows 与技能)', () => {
        for (const cmdFile of QA_REQUIRED_COMMANDS) {
          assertNonEmptyFile(path.join('.agent', 'workflows', cmdFile));
        }
        for (const skill of QA_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.agent', 'skills', skill, 'SKILL.md'), skill);
        }
        return `.agent/workflows + ${QA_REQUIRED_SKILLS.length} 个交付测试技能就绪`;
      });
    }

    if (configuredAdapters.includes('workbuddy')) {
      check('WorkBuddy 交付测试适配 (.workbuddy/skills/)', () => {
        for (const skill of QA_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.workbuddy', 'skills', skill, 'SKILL.md'), skill);
        }
        return `.workbuddy/skills/ ${QA_REQUIRED_SKILLS.length} 个交付测试技能就绪`;
      });
    }

    if (configuredAdapters.includes('deepseekharness')) {
      check('DeepSeek Harness 交付测试适配 (.deepseek/skills/)', () => {
        for (const skill of QA_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.deepseek', 'skills', skill, 'SKILL.md'), skill);
        }
        return `.deepseek/skills/ ${QA_REQUIRED_SKILLS.length} 个交付测试技能就绪`;
      });
    }

    if (configuredAdapters.includes('hermes')) {
      check('Hermes 交付测试适配 (.hermes/skills/)', () => {
        for (const skill of QA_REQUIRED_SKILLS) {
          assertValidSkill(path.join('.hermes', 'skills', skill, 'SKILL.md'), skill);
        }
        return `.hermes/skills/ ${QA_REQUIRED_SKILLS.length} 个交付测试技能就绪`;
      });
    }

    if (configuredAdapters.includes('claudecode')) {
      check(`ClaudeCode 交付测试适配 (${CLAU_RULE_FILE})`, () => {
        const claudeRuleTarget = isStealth ? path.join('.dev-coach', 'AGENTS.dev-coach.md') : CLAU_RULE_FILE;
        const ruleContent = assertNonEmptyFile(claudeRuleTarget);
        if (
          !ruleContent.includes('<!-- qa-coach:start -->') ||
          !ruleContent.includes('<!-- qa-coach:end -->')
        ) {
          throw new Error(`${claudeRuleTarget} 缺少 qa-coach 标记区块`);
        }
        return `${claudeRuleTarget} qa-coach 区块就绪`;
      });
    }

    check('qa/reports/ 交付测试报告目录', () => {
      assertExists(path.join('qa', 'reports'));
      return 'qa/reports 目录就绪';
    });

    check(isGlobalEngine ? '全局交付测试工具脚本 (engineRoot)' : '交付测试工具脚本 (.dev-coach/scripts/)', () => {
      for (const name of ['qa-check.mjs', 'security-gate.mjs', 'doctor.mjs']) {
        if (isGlobalEngine) {
          const resolvedTool = resolveToolPath(PROJECT_ROOT, name, resolvedEngineRoot);
          if (!fs.existsSync(resolvedTool) || !fs.readFileSync(resolvedTool, 'utf8').trim()) {
            throw new Error(`全局引擎缺少 ${name}: ${resolvedTool}`);
          }
        } else {
          assertExists(path.join('.dev-coach', 'scripts', name));
        }
      }
      return 'qa-check.mjs、security-gate.mjs 与 doctor.mjs 就绪';
    });
  }

  let gitHookInfo = inspectGitPreCommitHook();
  check('Git pre-commit 守卫钩子', () => {
    if (!gitHookInfo.isGitRepo) {
      return '当前目录尚未处于 Git 工作区，已跳过 pre-commit 钩子检查';
    }
    if (!gitHookInfo.installed) {
      return '未安装（可选第三层硬门禁，可用 --install-git-hook 启用）';
    }
    if (!gitHookInfo.scriptExists) {
      return {
        status: 'warn',
        detail: `已检测到 pre-commit 守卫区块，但引用的脚本不存在 (${gitHookInfo.scriptPath || 'unknown'})；可重新运行 --install-git-hook 修复`,
      };
    }
    return `已安装 (${gitHookInfo.scriptPath})`;
  });

  let docSyncInfo = null;
  if (hasDev) {
    check('文档与代码同步状态 (doc-sync.mjs)', () => {
      const syncRes = checkDocSync(PROJECT_ROOT);
      docSyncInfo = {
        status: syncRes.status,
        hasHardDrift: syncRes.hasHardDrift,
        deadPathsCount: syncRes.deadPaths.length,
        commandDriftCount: syncRes.commandDrift.length,
        gitDriftModules: syncRes.gitDrift.staleModules,
        legacyDocsCount: syncRes.legacyDocs.count,
        legacyDocsTotalDiscovered: syncRes.legacyDocs.totalDiscovered,
        legacyDocsTruncated: Boolean(syncRes.legacyDocs.truncated),
        legacyDocsOmittedCount: syncRes.legacyDocs.omittedCount || 0,
        truthSourcesCount: syncRes.legacyDocs.truthSources.length,
      };
      const legacyCountText = syncRes.legacyDocs.truncated
        ? `${syncRes.legacyDocs.count}/${syncRes.legacyDocs.totalDiscovered} 份（截断省略 ${syncRes.legacyDocs.omittedCount} 份）`
        : `${syncRes.legacyDocs.count} 份`;
      if (syncRes.hasHardDrift) {
        const reasons = [];
        if (syncRes.deadPaths.length > 0) reasons.push(`${syncRes.deadPaths.length} 处死路径`);
        if (syncRes.commandDrift.length > 0) reasons.push(`${syncRes.commandDrift.length} 处命令漂移`);
        if (syncRes.gitDrift.hasDrift) {
          reasons.push(`源码改动未同步 (${syncRes.gitDrift.staleModules.join('、')})`);
        }
        return {
          status: 'warn',
          detail: `检测到文档漂移（${reasons.join('、')}），可输入 /dc-tongbu 或 /dc-sync 对齐`,
        };
      }
      return `status=${syncRes.status} | 模块文档 ${syncRes.moduleDocsCount} 份 | 存量文档 ${legacyCountText} / 真相源 ${syncRes.legacyDocs.truthSources.length} 个`;
    });
  }

  const summaryParts = [];
  if (configuredAdapters.includes('cursor')) {
    summaryParts.push('Cursor IDE 桌面端支持主会话 -> coach-manager -> 子开发分身（Cursor CLI 受限时自动切换扁平编排）');
  }
  if (configuredAdapters.includes('codex')) {
    summaryParts.push(
      codexNesting.nestingReady
        ? `Codex 已开启 2 层嵌套 (max_depth=${codexNesting.maxDepth}, 并发=${codexNesting.maxConcurrentThreads})，支持 coach-manager`
        : 'Codex 当前未开启 2 层嵌套，将自动降级为扁平编排（可用 --fix-codex 补齐）'
    );
  }
  if (configuredAdapters.includes('agents')) {
    summaryParts.push('开放 Agent Skills 标准 (.agents/skills/) 已就绪，兼容标准技能加载器');
  }
  if (configuredAdapters.includes('claudecode')) {
    summaryParts.push(`ClaudeCode 适配 (${CLAU_RULE_FILE} / .${CLAU_WORD}/) 已纳入检查`);
  }
  if (configuredAdapters.includes('antigravity')) {
    summaryParts.push('Antigravity (.agent/workflows + .antigravity/mcp.json) 已就绪');
  }
  if (configuredAdapters.includes('workbuddy')) {
    summaryParts.push('WorkBuddy (.workbuddy/skills + .workbuddy/mcp.json) 已就绪');
  }
  if (configuredAdapters.includes('deepseekharness')) {
    summaryParts.push('DeepSeek Harness (.deepseek/harness.json, flat-fallback) 已就绪');
  }
  if (configuredAdapters.includes('hermes')) {
    summaryParts.push('Hermes (.hermes/hermes.json) 已就绪');
  }
  const nestingSummary = summaryParts.join('；') || '未配置开发端适配器';

  let day0Result = null;
  if (cli.day0) {
    day0Result = await inspectDay0Environment(PROJECT_ROOT, {
      probeHost: cli.probeHost || undefined,
      skipNet: cli.skipNet,
    });
    for (const item of day0Result.day0Diagnostics) {
      results.push({
        ok: item.status !== 'fail',
        status: item.status,
        label: `Day0: ${item.label}`,
        detail: item.detail,
      });
    }
  }

  let thirdPartyResult = null;
  if (cli.check3p) {
    thirdPartyResult = buildThirdPartyChecklist(PROJECT_ROOT);
    for (const f of thirdPartyResult.findings) {
      results.push({
        ok: f.severity !== 'P0',
        status: f.severity === 'P0' ? 'fail' : 'warn',
        label: `3P [${f.id}] (${f.file}:${f.line})`,
        detail: f.title,
      });
    }
    if (thirdPartyResult.findings.length === 0) {
      results.push({
        ok: true,
        status: 'pass',
        label: '3P 三方服务集成核对',
        detail: thirdPartyResult.hasThirdPartyIntegrations
          ? '已核对检测到的 OAuth/支付/Webhook/OSS 配置，未发现 P0/P1 阻断'
          : '未检测到 OAuth/支付/Webhook/OSS 三方集成风险',
      });
    }
  }

  let hubInfo = null;
  if (!cli.noHub && (hasBootstrappedState || configInfo.exists)) {
    const regRes = tryRegisterProject(PROJECT_ROOT, {
      ...(stateObj && typeof stateObj.projectName === 'string' ? { name: stateObj.projectName } : {}),
      mode: isStealth ? 'stealth' : 'managed',
      adapters: configuredAdapters,
    });
    hubInfo = {
      registered: Boolean(regRes && regRes.ok),
      projectId: (regRes && regRes.projectId) || null,
      ...(regRes && regRes.degraded ? { degraded: true, warning: regRes.warning } : {}),
    };
  }

  const failed = results.filter((r) => !r.ok).length;
  const warnings = results.filter((r) => r.status === 'warn').length;
  const ok = failed === 0;

  if (cli.asJson) {
    console.log(
      JSON.stringify(
        {
          ok,
          failed,
          warnings,
          adapters: configuredAdapters,
          modules: configuredModules,
          commandStyle,
          activeCommands: activeCommandSet.all,
          isStealth,
          engineMode: isGlobalEngine ? 'global' : 'full',
          ...(resolvedEngineRoot ? { engineRoot: resolvedEngineRoot } : {}),
          gitHook: gitHookInfo,
          ...(installGitHookResult ? { installGitHook: installGitHookResult } : {}),
          config: configInfo,
          codexNesting,
          docSync: docSyncInfo,
          nestingSummary,
          fixCodex: fixCodexResult,
          ...(hubInfo ? { hub: hubInfo } : {}),
          ...(day0Result ? { day0: day0Result } : {}),
          ...(thirdPartyResult ? { thirdParty: thirdPartyResult } : {}),
          checks: results,
        },
        null,
        2
      )
    );
    process.exit(ok ? 0 : 1);
  }

  console.log('=== Dev/QA Coach 环境与适配体检 ===');
  if (fixCodexResult) {
    if (fixCodexResult.changed) {
      console.log(`🛠️ 已无损更新 ${fixCodexResult.path}：${fixCodexResult.changes.join('；')}`);
    } else {
      console.log(`ℹ️ ${fixCodexResult.path} 已包含完整 2 层嵌套配置，无需修改。`);
    }
  }
  for (const item of results) {
    const icon = item.status === 'fail' ? '❌' : item.status === 'warn' ? '⚠️' : '✅';
    console.log(`${icon} ${item.label}：${item.detail}`);
  }
  console.log(`\n🧭 多 Agent 嵌套能力摘要：${nestingSummary}`);
  if (day0Result) {
    const day0Issues = day0Result.day0Diagnostics.filter((d) => d.status !== 'pass');
    if (day0Issues.length > 0) {
      console.log('\n🩺 Day 0 环境修复建议：');
      for (const item of day0Issues) {
        console.log(`  - [${item.status}] ${item.label}: ${item.plainSymptom}`);
        if (item.fixCommand) {
          console.log(`    建议修复: ${item.fixCommand}`);
        }
      }
    }
  }
  if (thirdPartyResult && thirdPartyResult.findings.length > 0) {
    console.log('\n🔌 三方服务集成核对建议 (--check-3p)：');
    for (const f of thirdPartyResult.findings) {
      console.log(`  - [${f.severity}] ${f.id} (${f.file}:${f.line}): ${f.detail}`);
      if (f.fix) console.log(`    建议: ${f.fix}`);
    }
  }
  if (configuredAdapters.includes('codex')) {
    console.log(
      'ℹ️ Codex 沙箱提示：默认 -s workspace-write 会将 .git/ 挂载为只读；执行 checkpoint.mjs save / git commit / worktree 请使用 -s danger-full-access（或宿主终端），应急仅文件备份可加 --fallback-backup。'
    );
  }

  if (failed > 0) {
    console.log(`\n体检未通过（共 ${failed} 项异常），请重新运行 bootstrap.mjs 修复。`);
    process.exit(1);
  }

  console.log(`\n🎉 所有核心检查全部通过！已启用模块 [${configuredModules.join(', ')}] 在本项目空间准备就绪。`);
}

main();
