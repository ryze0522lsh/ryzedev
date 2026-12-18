#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUPPORTED_AGENTS as VALID_ADAPTERS } from './lib/constants.mjs';
import {
  escapeRegExp,
  sha256Buffer,
  normalizePathSlashes as normalizeRel,
  readJsonSafe,
  buildProtectedPaths,
  listRelativeFilesSorted as listFilesRecursivelyRel,
  pruneEmptyDirsUpTo,
} from './lib/fs-git.mjs';

const __filename = fileURLToPath(import.meta.url);

export const UNIFIED_INIT_COMMAND = 'dc-init';
export const LEGACY_INIT_COMMAND = 'first';
export const VALID_COMMAND_STYLES = new Set(['pinyin', 'en', 'both']);
export const DEFAULT_COMMAND_STYLE = 'both';
export { VALID_ADAPTERS };

export function parseAdaptersList(raw) {
  const arr = Array.isArray(raw)
    ? raw.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    : String(raw || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
  if (arr.length === 0) {
    throw new Error('--agents 不能为空（支持 cursor、codex、agents 或其组合）');
  }
  const set = new Set();
  for (const item of arr) {
    if (!VALID_ADAPTERS.has(item)) {
      throw new Error(`不支持的 --agents 类型: ${item}（当前仅支持 cursor, codex, agents）`);
    }
    set.add(item);
  }
  return ['cursor', 'codex', 'agents'].filter((a) => set.has(a));
}

export const COMMAND_PAIRS = [
  { id: 'analyze', module: 'dev', pinyin: 'dc-jiexufenxi', en: 'dc-analyze', legacy: 'jiexufenxi' },
  { id: 'takeover', module: 'dev', pinyin: 'dc-jiexukaifa', en: 'dc-takeover', legacy: 'jiexukaifa' },
  { id: 'sync', module: 'dev', pinyin: 'dc-tongbu', en: 'dc-sync', legacy: null },
  { id: 'update', module: 'dev', pinyin: 'dc-gengxin', en: 'dc-update', legacy: 'gengxin' },
  { id: 'qa', module: 'qa', pinyin: 'dc-ceshijiaofu', en: 'dc-qa', legacy: 'ceshijiaofu' },
];

export function normalizeCommandStyle(raw, fallback = DEFAULT_COMMAND_STYLE) {
  if (typeof raw === 'string') {
    const norm = raw.trim().toLowerCase();
    if (VALID_COMMAND_STYLES.has(norm)) {
      return norm;
    }
  }
  return fallback;
}

export function getActiveVariants(style) {
  const norm = normalizeCommandStyle(style);
  if (norm === 'pinyin') return ['pinyin'];
  if (norm === 'en') return ['en'];
  return ['pinyin', 'en'];
}

export function getActiveCommandNames(style, modules = ['dev', 'qa']) {
  const norm = normalizeCommandStyle(style);
  const variants = getActiveVariants(norm);
  const modSet = new Set(Array.isArray(modules) && modules.length > 0 ? modules : ['dev', 'qa']);
  const init = [UNIFIED_INIT_COMMAND];
  const dev = [];
  const qa = [];
  const pairs = {};

  for (const pair of COMMAND_PAIRS) {
    const list = modSet.has(pair.module) ? variants.map((v) => pair[v]) : [];
    pairs[pair.id] = list;
    if (pair.module === 'dev') {
      dev.push(...list);
    } else if (pair.module === 'qa') {
      qa.push(...list);
    }
  }

  return {
    init,
    dev,
    qa,
    pairs,
    all: [...init, ...dev, ...qa],
  };
}

export function getAllKnownCommandFilePaths() {
  const paths = new Set();
  const allInitNames = [UNIFIED_INIT_COMMAND, LEGACY_INIT_COMMAND];
  for (const name of allInitNames) {
    paths.add(`.cursor/commands/${name}.md`);
    paths.add(`.cursor/skills/${name}/SKILL.md`);
    paths.add(`.codex/skills/${name}/SKILL.md`);
    paths.add(`.codex/skills/${name}/agents/openai.yaml`);
    paths.add(`.agents/skills/${name}/SKILL.md`);
  }
  for (const pair of COMMAND_PAIRS) {
    for (const name of [pair.pinyin, pair.en, pair.legacy].filter(Boolean)) {
      paths.add(`.cursor/commands/${name}.md`);
      paths.add(`.cursor/skills/${name}/SKILL.md`);
      paths.add(`.codex/skills/${name}/SKILL.md`);
      paths.add(`.codex/skills/${name}/agents/openai.yaml`);
      paths.add(`.agents/skills/${name}/SKILL.md`);
    }
  }
  return [...paths].sort();
}

export function renderCommandContent(rawContent, pair, targetVariant) {
  const targetName = pair && pair[targetVariant];
  if (!targetName) {
    throw new Error(`无效的目标指令变体: ${targetVariant}`);
  }
  const candidates = [pair.pinyin, pair.en, pair.legacy].filter(Boolean).map(escapeRegExp);
  const alternation = candidates.join('|');
  const h1Re = new RegExp(`^(#\\s*\\/)(?:${alternation})(?=[\\s—\\-]|$)`, 'm');
  const skillRefRe = new RegExp(`(\\.cursor\\/skills\\/)(?:${alternation})(\\/SKILL\\.md)`, 'g');

  return String(rawContent)
    .replace(h1Re, `$1${targetName}`)
    .replace(skillRefRe, `$1${targetName}$2`);
}

export function renderSkillContent(rawContent, pair, targetVariant) {
  const targetName = pair && pair[targetVariant];
  if (!targetName) {
    throw new Error(`无效的目标技能变体: ${targetVariant}`);
  }
  const text = String(rawContent);
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!fmMatch) {
    return text;
  }

  const lineEnding = text.includes('\r\n') ? '\r\n' : '\n';
  const candidates = [pair.pinyin, pair.en, pair.legacy].filter(Boolean).map(escapeRegExp);
  const alternation = candidates.join('|');

  const nameRe = new RegExp(`^(name:\\s*)(?:${alternation})(\\s*)$`, 'm');
  const nextFm = fmMatch[1].replace(nameRe, `$1${targetName}$2`);

  const h1Re = new RegExp(`^(#\\s*)(?:${alternation})(?=[:：\\s]|$)`, 'm');
  const nextBody = fmMatch[2].replace(h1Re, `$1${targetName}`);

  return `---${lineEnding}${nextFm}${lineEnding}---${lineEnding}${nextBody}`;
}

export function renderOpenAiYamlContent(rawContent, pair, targetVariant) {
  const targetName = pair && pair[targetVariant];
  if (!targetName) {
    throw new Error(`无效的目标技能变体: ${targetVariant}`);
  }
  const candidates = [pair.pinyin, pair.en, pair.legacy].filter(Boolean).map(escapeRegExp);
  const alternation = candidates.join('|');
  const tokenRe = new RegExp(`(^|[^A-Za-z0-9_.-])([$/]?)(?:${alternation})(?=$|[^A-Za-z0-9_.-])`, 'g');
  return String(rawContent).replace(tokenRe, `$1$2${targetName}`);
}

export function resolveProjectCommandStyle(projectRoot, explicitStyle = null) {
  if (typeof explicitStyle === 'string' && explicitStyle.trim()) {
    const norm = explicitStyle.trim().toLowerCase();
    if (VALID_COMMAND_STYLES.has(norm)) {
      return norm;
    }
  }
  const configObj = readJsonSafe(path.join(projectRoot, '.dev-coach', 'config.json'));
  if (configObj && typeof configObj.commandStyle === 'string') {
    const norm = configObj.commandStyle.trim().toLowerCase();
    if (VALID_COMMAND_STYLES.has(norm)) {
      return norm;
    }
  }
  const stateObj = readJsonSafe(path.join(projectRoot, '.dev-coach', 'state.json'));
  if (stateObj && typeof stateObj.commandStyle === 'string') {
    const norm = stateObj.commandStyle.trim().toLowerCase();
    if (VALID_COMMAND_STYLES.has(norm)) {
      return norm;
    }
  }
  return DEFAULT_COMMAND_STYLE;
}

function resolveInstalledAdapters(projectRoot, stateObj, explicitAdapters) {
  if (Array.isArray(explicitAdapters) && explicitAdapters.length > 0) {
    return [
      ...new Set(
        explicitAdapters.map((a) => String(a).trim().toLowerCase()).filter((a) => VALID_ADAPTERS.has(a))
      ),
    ];
  }
  if (stateObj && Array.isArray(stateObj.adapters) && stateObj.adapters.length > 0) {
    const filtered = stateObj.adapters
      .map((a) => String(a).trim().toLowerCase())
      .filter((a) => VALID_ADAPTERS.has(a));
    if (filtered.length > 0) {
      return [...new Set(filtered)];
    }
  }
  const detected = [];
  if (fs.existsSync(path.join(projectRoot, '.cursor'))) detected.push('cursor');
  if (fs.existsSync(path.join(projectRoot, '.codex'))) detected.push('codex');
  if (fs.existsSync(path.join(projectRoot, '.agents'))) detected.push('agents');
  return detected;
}

function pruneEmptySkillDir(projectRoot, relPath) {
  const norm = normalizeRel(relPath);
  if (norm.startsWith('.cursor/skills/')) {
    pruneEmptyDirsUpTo(projectRoot, path.join(projectRoot, norm), '.cursor/skills', true);
  } else if (norm.startsWith('.codex/skills/')) {
    pruneEmptyDirsUpTo(projectRoot, path.join(projectRoot, norm), '.codex/skills', true);
  } else if (norm.startsWith('.agents/skills/')) {
    pruneEmptyDirsUpTo(projectRoot, path.join(projectRoot, norm), '.agents/skills', true);
  }
}

export function syncProjectCommandStyle(projectRoot, targetStyle, options = {}) {
  if (typeof targetStyle !== 'string' || !VALID_COMMAND_STYLES.has(targetStyle.trim().toLowerCase())) {
    throw new Error('--command-style 必须为 pinyin、en 或 both');
  }
  const style = targetStyle.trim().toLowerCase();
  const resolvedRoot = path.resolve(projectRoot || process.cwd());

  const statePath = path.join(resolvedRoot, '.dev-coach', 'state.json');
  const manifestPath = path.join(resolvedRoot, '.dev-coach', 'manifest.json');
  const continueStatePath = path.join(resolvedRoot, '.dev-coach', 'continue-state.json');

  const stateObj = readJsonSafe(statePath);
  const manifestObj = readJsonSafe(manifestPath);
  const continueState = readJsonSafe(continueStatePath);

  const modules =
    stateObj && Array.isArray(stateObj.modules) && stateObj.modules.length > 0
      ? stateObj.modules
      : ['dev', 'qa'];
  const activeCommands = getActiveCommandNames(style, modules);
  const adapters = resolveInstalledAdapters(resolvedRoot, stateObj, options.adapters);

  if (adapters.length === 0) {
    return {
      ok: true,
      skipped: true,
      changed: false,
      commandStyle: style,
      adapters: [],
      activeCommands,
      added: [],
      removed: [],
      preservedCustomFiles: [],
    };
  }

  const modSet = new Set(modules);
  const protectedPaths = buildProtectedPaths(continueState);
  const manifestFiles =
    manifestObj && manifestObj.files && typeof manifestObj.files === 'object'
      ? { ...manifestObj.files }
      : {};
  const hasManifest = Boolean(manifestObj && manifestObj.files && typeof manifestObj.files === 'object');

  const areas = [];
  if (adapters.includes('cursor')) {
    areas.push({
      kind: 'command',
      relForName: (name) => `.cursor/commands/${name}.md`,
    });
    areas.push({
      kind: 'skill',
      skillRootRel: '.cursor/skills',
    });
  }
  if (adapters.includes('codex')) {
    areas.push({
      kind: 'skill',
      skillRootRel: '.codex/skills',
    });
  }
  if (adapters.includes('agents')) {
    areas.push({
      kind: 'skill',
      skillRootRel: '.agents/skills',
    });
  }

  const activeVariants = getActiveVariants(style);
  const added = [];
  const removed = [];
  const preservedCustomFiles = [];
  let manifestDirty = false;

  const recordPreservedCustomFile = (norm) => {
    if (!preservedCustomFiles.includes(norm)) {
      preservedCustomFiles.push(norm);
    }
  };

  const pickBestCandidateFile = (candidates, relForCandidate) => {
    let firstExisting = null;
    for (const candidateName of candidates) {
      const rel = normalizeRel(relForCandidate(candidateName));
      const fullPath = path.join(resolvedRoot, rel);
      if (!fs.existsSync(fullPath)) continue;
      if (firstExisting === null) {
        firstExisting = fullPath;
      }
      const recordedHash = manifestFiles[rel];
      if (recordedHash) {
        const diskHash = sha256Buffer(fs.readFileSync(fullPath));
        if (diskHash === recordedHash) {
          return fullPath;
        }
      }
    }
    return firstExisting;
  };

  const syncManagedTextFile = (rel, contentText) => {
    const norm = normalizeRel(rel);
    if (protectedPaths.has(norm)) return;
    const fullPath = path.join(resolvedRoot, norm);
    const existed = fs.existsSync(fullPath);
    if (existed) {
      const recordedHash = manifestFiles[norm];
      const diskHash = sha256Buffer(fs.readFileSync(fullPath));
      if (recordedHash && diskHash !== recordedHash) {
        recordPreservedCustomFile(norm);
        return;
      }
      const existingText = fs.readFileSync(fullPath, 'utf8');
      if (existingText !== contentText) {
        fs.writeFileSync(fullPath, contentText, 'utf8');
      }
    } else {
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, contentText, 'utf8');
      added.push(norm);
    }
    const nextHash = sha256Buffer(Buffer.from(contentText, 'utf8'));
    if (manifestFiles[norm] !== nextHash) {
      manifestFiles[norm] = nextHash;
      manifestDirty = true;
    }
  };

  const cleanupManagedFileIfUnmodified = (rel) => {
    const norm = normalizeRel(rel);
    if (protectedPaths.has(norm)) return;
    const fullPath = path.join(resolvedRoot, norm);
    if (!fs.existsSync(fullPath)) {
      if (Object.prototype.hasOwnProperty.call(manifestFiles, norm)) {
        delete manifestFiles[norm];
        manifestDirty = true;
      }
      return;
    }
    const recordedHash = manifestFiles[norm];
    if (!recordedHash) {
      return;
    }
    const diskHash = sha256Buffer(fs.readFileSync(fullPath));
    if (diskHash === recordedHash) {
      fs.rmSync(fullPath, { force: true });
      pruneEmptySkillDir(resolvedRoot, norm);
      delete manifestFiles[norm];
      removed.push(norm);
      manifestDirty = true;
    } else {
      recordPreservedCustomFile(norm);
    }
  };

  for (const pair of COMMAND_PAIRS) {
    if (!modSet.has(pair.module)) continue;
    const candidates = [pair.pinyin, pair.en, pair.legacy].filter(Boolean);
    const activeNames = new Set(activeVariants.map((v) => pair[v]));

    for (const area of areas) {
      if (area.kind === 'command') {
        const sourcePath = pickBestCandidateFile(candidates, area.relForName);
        if (sourcePath !== null) {
          const sourceContent = fs.readFileSync(sourcePath, 'utf8');
          for (const variant of activeVariants) {
            const targetName = pair[variant];
            const rendered = renderCommandContent(sourceContent, pair, variant);
            syncManagedTextFile(area.relForName(targetName), rendered);
          }
        }
        for (const candidateName of candidates) {
          if (activeNames.has(candidateName)) continue;
          cleanupManagedFileIfUnmodified(area.relForName(candidateName));
        }
        continue;
      }

      // skill area (.cursor/skills or .codex/skills)
      const skillRootRel = area.skillRootRel;
      const isCodexArea = skillRootRel === '.codex/skills';

      const skillSourcePath = pickBestCandidateFile(candidates, (c) => `${skillRootRel}/${c}/SKILL.md`);
      if (skillSourcePath !== null) {
        const skillSource = fs.readFileSync(skillSourcePath, 'utf8');
        for (const variant of activeVariants) {
          const targetName = pair[variant];
          const rendered = renderSkillContent(skillSource, pair, variant);
          syncManagedTextFile(`${skillRootRel}/${targetName}/SKILL.md`, rendered);
        }
      }

      const refEntriesSet = new Set();
      for (const candidateName of candidates) {
        const candRefsDir = path.join(resolvedRoot, skillRootRel, candidateName, 'references');
        const foundRefs = listFilesRecursivelyRel(candRefsDir).filter((r) => r.toLowerCase().endsWith('.md'));
        for (const r of foundRefs) {
          refEntriesSet.add(r);
        }
      }
      if (refEntriesSet.size > 0) {
        for (const refRel of [...refEntriesSet].sort()) {
          const refSourcePath = pickBestCandidateFile(candidates, (c) => `${skillRootRel}/${c}/references/${refRel}`);
          if (!refSourcePath) continue;
          const refText = fs.readFileSync(refSourcePath, 'utf8');
          for (const variant of activeVariants) {
            const targetName = pair[variant];
            syncManagedTextFile(`${skillRootRel}/${targetName}/references/${refRel}`, refText);
          }
        }
      }

      if (isCodexArea) {
        const yamlSourcePath = pickBestCandidateFile(candidates, (c) => `${skillRootRel}/${c}/agents/openai.yaml`);
        if (yamlSourcePath !== null) {
          const yamlSource = fs.readFileSync(yamlSourcePath, 'utf8');
          for (const variant of activeVariants) {
            const targetName = pair[variant];
            const renderedYaml = renderOpenAiYamlContent(yamlSource, pair, variant);
            syncManagedTextFile(`${skillRootRel}/${targetName}/agents/openai.yaml`, renderedYaml);
          }
        }
      }

      for (const candidateName of candidates) {
        if (activeNames.has(candidateName)) continue;
        const inactivePrefix = `${skillRootRel}/${candidateName}/`;
        const targetsToClean = new Set([`${inactivePrefix}SKILL.md`]);
        if (isCodexArea) {
          targetsToClean.add(`${inactivePrefix}agents/openai.yaml`);
        }
        const diskSubFiles = listFilesRecursivelyRel(path.join(resolvedRoot, skillRootRel, candidateName));
        for (const subRel of diskSubFiles) {
          targetsToClean.add(`${inactivePrefix}${subRel}`);
        }
        for (const relKey of Object.keys(manifestFiles)) {
          const normKey = normalizeRel(relKey);
          if (normKey.startsWith(inactivePrefix)) {
            targetsToClean.add(normKey);
          }
        }
        for (const relToClean of [...targetsToClean].sort()) {
          cleanupManagedFileIfUnmodified(relToClean);
        }
      }
    }
  }

  let stateChanged = false;
  if (stateObj && stateObj.commandStyle !== style) {
    const nextState = {
      ...stateObj,
      commandStyle: style,
      updatedAt: new Date().toISOString(),
    };
    const serializedState = JSON.stringify(nextState, null, 2) + '\n';
    fs.writeFileSync(statePath, serializedState, 'utf8');
    if (hasManifest) {
      manifestFiles['.dev-coach/state.json'] = sha256Buffer(Buffer.from(serializedState, 'utf8'));
      manifestDirty = true;
    }
    stateChanged = true;
  }

  if (hasManifest && manifestDirty) {
    const nextManifest = {
      ...manifestObj,
      files: manifestFiles,
    };
    fs.writeFileSync(manifestPath, JSON.stringify(nextManifest, null, 2) + '\n', 'utf8');
  }

  if (continueState && (added.length > 0 || removed.length > 0)) {
    const removedSet = new Set(removed);
    const merged = new Set(
      (Array.isArray(continueState.createdFiles) ? continueState.createdFiles : [])
        .map(normalizeRel)
        .filter((p) => !removedSet.has(p))
    );
    for (const rel of added) {
      merged.add(normalizeRel(rel));
    }
    const nextContinueState = {
      ...continueState,
      createdFiles: [...merged].sort(),
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(continueStatePath, JSON.stringify(nextContinueState, null, 2) + '\n', 'utf8');
  }

  added.sort();
  removed.sort();
  preservedCustomFiles.sort();

  return {
    ok: true,
    skipped: false,
    changed: added.length > 0 || removed.length > 0 || stateChanged,
    commandStyle: style,
    adapters,
    activeCommands,
    added,
    removed,
    preservedCustomFiles,
  };
}

function isDefaultKitCodexConfig(content) {
  if (!content.includes('multi_agent_v2 = true') || !content.includes('agents/coach-manager.toml')) {
    return false;
  }
  const allowedSections = new Set([
    'features',
    'agents',
    'agents.coach-manager',
    'agents.coach-explorer',
    'agents.coach-worker',
    'agents.coach-verifier',
  ]);
  const lines = String(content).split(/\r?\n/);
  let currentSection = '';
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const secMatch = /^\[([^\]]+)\]\s*(?:#.*)?$/.exec(trimmed);
    if (secMatch) {
      currentSection = secMatch[1].trim();
      if (!allowedSections.has(currentSection)) {
        return false;
      }
      continue;
    }
    if (!currentSection) {
      const keyMatch = /^([a-zA-Z0-9_]+)\s*=/.exec(trimmed);
      if (!keyMatch || (keyMatch[1] !== 'approval_policy' && keyMatch[1] !== 'sandbox_mode')) {
        return false;
      }
    }
  }
  return true;
}

export function syncProjectAdapters(projectRoot, targetAdapters) {
  const normalizedAdapters = parseAdaptersList(targetAdapters);
  const targetSet = new Set(normalizedAdapters);
  const resolvedRoot = path.resolve(projectRoot || process.cwd());

  const statePath = path.join(resolvedRoot, '.dev-coach', 'state.json');
  const manifestPath = path.join(resolvedRoot, '.dev-coach', 'manifest.json');
  const continueStatePath = path.join(resolvedRoot, '.dev-coach', 'continue-state.json');

  const stateObj = readJsonSafe(statePath);
  const manifestObj = readJsonSafe(manifestPath);
  const continueState = readJsonSafe(continueStatePath);
  const protectedPaths = buildProtectedPaths(continueState);

  const hasManifest = Boolean(manifestObj && manifestObj.files && typeof manifestObj.files === 'object');
  const manifestFiles = hasManifest ? { ...manifestObj.files } : {};
  let manifestDirty = false;

  const removed = [];
  const preservedCustomFiles = [];

  for (const adapter of ['cursor', 'codex', 'agents']) {
    if (targetSet.has(adapter)) continue;
    const prefix = `.${adapter}/`;
    for (const [rel, recordedHash] of Object.entries(manifestFiles)) {
      const norm = normalizeRel(rel);
      if (!norm.startsWith(prefix)) continue;
      if (protectedPaths.has(norm)) continue;
      const fullPath = path.join(resolvedRoot, norm);
      if (!fs.existsSync(fullPath)) {
        delete manifestFiles[rel];
        manifestDirty = true;
        continue;
      }
      const diskHash = sha256Buffer(fs.readFileSync(fullPath));
      if (diskHash === recordedHash) {
        fs.rmSync(fullPath, { force: true });
        pruneEmptyDirsUpTo(resolvedRoot, fullPath, `.${adapter}`);
        delete manifestFiles[rel];
        removed.push(norm);
        manifestDirty = true;
      } else {
        preservedCustomFiles.push(norm);
      }
    }

    if (adapter === 'codex') {
      const codexCfgRel = '.codex/config.toml';
      const codexCfgPath = path.join(resolvedRoot, codexCfgRel);
      if (fs.existsSync(codexCfgPath) && !protectedPaths.has(codexCfgRel)) {
        const cfgText = fs.readFileSync(codexCfgPath, 'utf8');
        if (isDefaultKitCodexConfig(cfgText)) {
          fs.rmSync(codexCfgPath, { force: true });
          pruneEmptyDirsUpTo(resolvedRoot, codexCfgPath, '.codex');
          removed.push(codexCfgRel);
        } else {
          preservedCustomFiles.push(codexCfgRel);
        }
      }
    }
  }

  const missingAdapters = [];
  if (targetSet.has('cursor') && !fs.existsSync(path.join(resolvedRoot, '.cursor', 'rules', 'dev-coach.mdc'))) {
    missingAdapters.push('cursor');
  }
  if (targetSet.has('codex') && !fs.existsSync(path.join(resolvedRoot, '.codex', 'skills', 'dc-init', 'SKILL.md'))) {
    missingAdapters.push('codex');
  }
  if (targetSet.has('agents') && !fs.existsSync(path.join(resolvedRoot, '.agents', 'skills', 'dc-init', 'SKILL.md'))) {
    missingAdapters.push('agents');
  }

  let stateChanged = false;
  if (stateObj) {
    const prevAdapters = Array.isArray(stateObj.adapters)
      ? stateObj.adapters.map((a) => String(a).trim().toLowerCase()).filter((a) => VALID_ADAPTERS.has(a))
      : [];
    const prevSorted = ['cursor', 'codex', 'agents'].filter((a) => prevAdapters.includes(a));
    if (JSON.stringify(prevSorted) !== JSON.stringify(normalizedAdapters)) {
      const nextState = {
        ...stateObj,
        adapters: normalizedAdapters,
        updatedAt: new Date().toISOString(),
      };
      const serializedState = JSON.stringify(nextState, null, 2) + '\n';
      fs.writeFileSync(statePath, serializedState, 'utf8');
      if (hasManifest) {
        manifestFiles['.dev-coach/state.json'] = sha256Buffer(Buffer.from(serializedState, 'utf8'));
        manifestDirty = true;
      }
      stateChanged = true;
    }
  }

  if (hasManifest && manifestDirty) {
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ ...manifestObj, files: manifestFiles }, null, 2) + '\n',
      'utf8'
    );
  }

  if (continueState && (removed.length > 0 || stateChanged)) {
    const removedSet = new Set(removed);
    const nextCreatedFiles = (Array.isArray(continueState.createdFiles) ? continueState.createdFiles : [])
      .map(normalizeRel)
      .filter((p) => !removedSet.has(p));
    const nextContinueState = {
      ...continueState,
      adapters: normalizedAdapters,
      createdFiles: nextCreatedFiles,
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(continueStatePath, JSON.stringify(nextContinueState, null, 2) + '\n', 'utf8');
  }

  removed.sort();
  preservedCustomFiles.sort();

  return {
    ok: true,
    adapters: normalizedAdapters,
    removed,
    preservedCustomFiles,
    missingAdapters,
    needsAdapterSync: missingAdapters.length > 0,
    changed: removed.length > 0 || stateChanged,
  };
}

function printHelp() {
  console.log('用法: node .dev-coach/scripts/command-style.mjs [--get | --set <pinyin|en|both>] [--target <目录>] [--json] [--help]');
  console.log('');
  console.log('离线查询或切换 Dev/QA Coach 的 dc- 指令风格（统一保留 /dc-init）：');
  console.log('  --get                     查看当前生效的指令风格与命令列表（默认）');
  console.log('  --set <pinyin|en|both>    切换指令风格并同步 Cursor/Codex 命令与技能文件');
  console.log('  --target <目录>           指定目标项目根目录（默认当前目录）');
  console.log('  --json                    输出 JSON 格式结果');
  console.log('  --help, -h                显示帮助并退出');
}

function parseCliArgs(argv) {
  const opts = {
    action: 'get',
    style: '',
    target: process.cwd(),
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--get') {
      opts.action = 'get';
    } else if (arg === '--set') {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) {
        throw new Error('--set 缺少参数值（支持 pinyin、en 或 both）');
      }
      opts.action = 'set';
      opts.style = val.trim().toLowerCase();
      i += 1;
    } else if (arg.startsWith('--set=')) {
      opts.action = 'set';
      opts.style = arg.slice('--set='.length).trim().toLowerCase();
    } else if (arg === '--target') {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) {
        throw new Error('--target 缺少目录路径');
      }
      opts.target = path.resolve(val);
      i += 1;
    } else if (arg.startsWith('--target=')) {
      opts.target = path.resolve(arg.slice('--target='.length));
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (opts.action === 'get') {
    const style = resolveProjectCommandStyle(opts.target);
    const stateObj = readJsonSafe(path.join(opts.target, '.dev-coach', 'state.json'));
    const modules =
      stateObj && Array.isArray(stateObj.modules) && stateObj.modules.length > 0
        ? stateObj.modules
        : ['dev', 'qa'];
    const activeCommands = getActiveCommandNames(style, modules);
    const payload = { ok: true, commandStyle: style, activeCommands };
    if (opts.json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(`当前指令风格: ${style}`);
      console.log(`生效指令: ${activeCommands.all.map((c) => `/${c}`).join('  ')}`);
    }
    process.exit(0);
  }

  if (!VALID_COMMAND_STYLES.has(opts.style)) {
    throw new Error('--set 必须为 pinyin、en 或 both');
  }

  const cfgPath = path.join(opts.target, '.dev-coach', 'config.json');
  const existingCfg = readJsonSafe(cfgPath);
  if (existingCfg) {
    const nextCfg = {
      ...existingCfg,
      commandStyle: opts.style,
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(cfgPath, JSON.stringify(nextCfg, null, 2) + '\n', 'utf8');
  }

  const res = syncProjectCommandStyle(opts.target, opts.style);
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`✅ 已切换指令风格为 ${res.commandStyle}`);
    console.log(`- 生效指令: ${res.activeCommands.all.map((c) => `/${c}`).join('  ')}`);
    console.log(`- 文件同步: 新增 ${res.added.length} 项 | 清理 ${res.removed.length} 项`);
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    const entry = fs.realpathSync(path.resolve(process.argv[1]));
    const self = fs.realpathSync(__filename);
    return process.platform === 'win32'
      ? entry.toLowerCase() === self.toLowerCase()
      : entry === self;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    main();
  } catch (err) {
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
    } else {
      console.error(`❌ ${err.message}`);
    }
    process.exit(1);
  }
}
