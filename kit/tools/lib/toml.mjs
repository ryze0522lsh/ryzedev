export function isEscapedAt(str, idx) {
  let backslashes = 0;
  for (let j = idx - 1; j >= 0 && str[j] === '\\'; j -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

export function scanTomlLine(rawLine, state) {
  const startedInMultiline = state.multilineDelim !== null;
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let commentIdx = -1;
  let braceDelta = 0;
  let bracketDelta = 0;

  while (i < rawLine.length) {
    if (state.multilineDelim === '"""') {
      if (rawLine.startsWith('"""', i) && !isEscapedAt(rawLine, i)) {
        state.multilineDelim = null;
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }
    if (state.multilineDelim === "'''") {
      if (rawLine.startsWith("'''", i)) {
        state.multilineDelim = null;
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }

    const ch = rawLine[i];
    if (!inSingle && !inDouble) {
      if (rawLine.startsWith('"""', i)) {
        state.multilineDelim = '"""';
        i += 3;
        continue;
      }
      if (rawLine.startsWith("'''", i)) {
        state.multilineDelim = "'''";
        i += 3;
        continue;
      }
      if (ch === '#') {
        commentIdx = i;
        break;
      }
      if (ch === '"') {
        inDouble = true;
        i += 1;
        continue;
      }
      if (ch === "'") {
        inSingle = true;
        i += 1;
        continue;
      }
      if (ch === '{') braceDelta += 1;
      else if (ch === '}') braceDelta -= 1;
      else if (ch === '[') bracketDelta += 1;
      else if (ch === ']') bracketDelta -= 1;
      i += 1;
    } else if (inDouble) {
      if (ch === '"' && !isEscapedAt(rawLine, i)) {
        inDouble = false;
      }
      i += 1;
    } else if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
      i += 1;
    }
  }

  return {
    clean: commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine,
    commentIdx,
    startedInMultiline,
    endedInMultiline: state.multilineDelim !== null,
    braceDelta,
    bracketDelta,
  };
}

export function buildTomlLineRecords(lines) {
  const state = { multilineDelim: null };
  return lines.map((raw, index) => {
    const source = index === 0 ? raw.replace(/^\uFEFF/, '') : raw;
    const scanned = scanTomlLine(source, state);
    return {
      index,
      raw,
      clean: scanned.clean,
      commentIdx: scanned.commentIdx,
      startedInMultiline: scanned.startedInMultiline,
      endedInMultiline: scanned.endedInMultiline,
      braceDelta: scanned.braceDelta,
      bracketDelta: scanned.bracketDelta,
    };
  });
}

export function parseTomlKeySegments(rawKey) {
  const inner = String(rawKey || '').trim();
  if (!inner) return null;
  const parts = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /\s/.test(inner[i])) i += 1;
    if (i >= inner.length) return null;
    let part = '';
    if (inner[i] === '"') {
      i += 1;
      while (i < inner.length && !(inner[i] === '"' && !isEscapedAt(inner, i))) {
        part += inner[i];
        i += 1;
      }
      if (i >= inner.length || inner[i] !== '"') return null;
      i += 1;
    } else if (inner[i] === "'") {
      i += 1;
      while (i < inner.length && inner[i] !== "'") {
        part += inner[i];
        i += 1;
      }
      if (i >= inner.length || inner[i] !== "'") return null;
      i += 1;
    } else {
      const start = i;
      while (i < inner.length && /[A-Za-z0-9_-]/.test(inner[i])) i += 1;
      if (i === start) return null;
      part = inner.slice(start, i);
    }
    parts.push(part);
    while (i < inner.length && /\s/.test(inner[i])) i += 1;
    if (i < inner.length) {
      if (inner[i] !== '.') return null;
      i += 1;
    }
  }
  return parts;
}

export function parseTomlHeader(cleanTrimmed) {
  if (cleanTrimmed.startsWith('[[')) {
    if (!cleanTrimmed.endsWith(']]')) return null;
    const segments = parseTomlKeySegments(cleanTrimmed.slice(2, -2));
    return segments ? { kind: 'array-table', name: segments.join('.') } : null;
  }
  if (cleanTrimmed.startsWith('[') && cleanTrimmed.endsWith(']')) {
    const segments = parseTomlKeySegments(cleanTrimmed.slice(1, -1));
    return segments ? { kind: 'table', name: segments.join('.') } : null;
  }
  return null;
}

export function findTopLevelEqIndex(str) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (!inSingle && !inDouble) {
      if (ch === '"') inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === '=') return i;
    } else if (inDouble && ch === '"' && !isEscapedAt(str, i)) {
      inDouble = false;
    } else if (inSingle && ch === "'") {
      inSingle = false;
    }
  }
  return -1;
}

export function splitTomlKeyValue(cleanTrimmed) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < cleanTrimmed.length; i += 1) {
    const ch = cleanTrimmed[i];
    if (!inSingle && !inDouble) {
      if (ch === '"') inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === '=') {
        const keyPart = cleanTrimmed.slice(0, i).trim();
        const valPart = cleanTrimmed.slice(i + 1).trim();
        const segments = parseTomlKeySegments(keyPart);
        if (!segments || segments.length === 0 || !valPart) return null;
        return { key: segments.join('.'), segments, val: valPart };
      }
    } else if (inDouble && ch === '"' && !isEscapedAt(cleanTrimmed, i)) {
      inDouble = false;
    } else if (inSingle && ch === "'") {
      inSingle = false;
    }
  }
  return null;
}

export function parseStrictTomlInt(val) {
  const trimmed = String(val || '').trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(n) ? n : null;
}

export function parseTomlInlineTable(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  const obj = {};
  let i = 1;
  const end = trimmed.length - 1;

  const skipWs = () => {
    while (i < end && /\s/.test(trimmed[i])) i += 1;
  };

  while (i < end) {
    skipWs();
    if (i >= end) break;
    if (trimmed[i] === ',') {
      i += 1;
      continue;
    }
    const keyStart = i;
    let inS = false;
    let inD = false;
    while (i < end) {
      const ch = trimmed[i];
      if (!inS && !inD) {
        if (ch === '"') inD = true;
        else if (ch === "'") inS = true;
        else if (ch === '=') break;
      } else if (inD && ch === '"' && !isEscapedAt(trimmed, i)) {
        inD = false;
      } else if (inS && ch === "'") {
        inS = false;
      }
      i += 1;
    }
    if (i >= end || trimmed[i] !== '=') return null;
    const keySegs = parseTomlKeySegments(trimmed.slice(keyStart, i));
    if (!keySegs) return null;
    i += 1;
    skipWs();
    if (i >= end) return null;

    let val;
    if (trimmed[i] === '{') {
      const valStart = i;
      let depth = 0;
      let vInS = false;
      let vInD = false;
      while (i < end) {
        const ch = trimmed[i];
        if (!vInS && !vInD) {
          if (ch === '"') vInD = true;
          else if (ch === "'") vInS = true;
          else if (ch === '{') depth += 1;
          else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
              i += 1;
              break;
            }
          }
        } else if (vInD && ch === '"' && !isEscapedAt(trimmed, i)) {
          vInD = false;
        } else if (vInS && ch === "'") {
          vInS = false;
        }
        i += 1;
      }
      if (depth !== 0) return null;
      val = parseTomlInlineTable(trimmed.slice(valStart, i));
      if (!val) return null;
    } else {
      const valStart = i;
      let bDepth = 0;
      let vInS = false;
      let vInD = false;
      while (i < end) {
        const ch = trimmed[i];
        if (!vInS && !vInD) {
          if (ch === '"') vInD = true;
          else if (ch === "'") vInS = true;
          else if (ch === '[') bDepth += 1;
          else if (ch === ']') bDepth = Math.max(0, bDepth - 1);
          else if (ch === ',' && bDepth === 0) break;
        } else if (vInD && ch === '"' && !isEscapedAt(trimmed, i)) {
          vInD = false;
        } else if (vInS && ch === "'") {
          vInS = false;
        }
        i += 1;
      }
      val = trimmed.slice(valStart, i).trim();
    }

    let cursor = obj;
    for (let s = 0; s < keySegs.length - 1; s += 1) {
      if (!cursor[keySegs[s]] || typeof cursor[keySegs[s]] !== 'object') {
        cursor[keySegs[s]] = {};
      }
      cursor = cursor[keySegs[s]];
    }
    cursor[keySegs[keySegs.length - 1]] = val;
    skipWs();
    if (i < end && trimmed[i] === ',') i += 1;
  }
  return obj;
}

export function collectTomlStatements(lines, prebuiltRecords = null) {
  const records = prebuiltRecords || buildTomlLineRecords(lines);
  const statements = [];
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    if (rec.startedInMultiline) continue;
    const trimmed = rec.clean.trim();
    if (!trimmed) continue;

    const eqIdx = findTopLevelEqIndex(trimmed);
    const rhsTrimmed = eqIdx > 0 ? trimmed.slice(eqIdx + 1).trim() : '';
    const isContainerRhs = eqIdx > 0 && (rhsTrimmed.startsWith('{') || rhsTrimmed.startsWith('['));

    let endIndex = rec.index;
    let combined = trimmed;
    let braceDepth = isContainerRhs ? Math.max(0, rec.braceDelta) : 0;
    let bracketDepth = isContainerRhs ? Math.max(0, rec.bracketDelta) : 0;
    let inMultilineStr = rec.endedInMultiline;

    while ((braceDepth > 0 || bracketDepth > 0 || inMultilineStr) && i + 1 < records.length) {
      i += 1;
      const nextRec = records[i];
      endIndex = nextRec.index;
      if (isContainerRhs) {
        braceDepth += nextRec.braceDelta;
        bracketDepth += nextRec.bracketDelta;
      }
      inMultilineStr = nextRec.endedInMultiline;
      if (!nextRec.startedInMultiline) {
        const nextPart = nextRec.clean.trim();
        if (nextPart) {
          combined += ` ${nextPart}`;
        }
      }
    }

    statements.push({ text: combined, startIndex: rec.index, endIndex });
  }
  return statements;
}
