import { HIGH_CONFIDENCE_SECRET_RULES } from './constants.mjs';
import {
  SECRET_KEY_NAME_RE,
  CREDENTIAL_URI_VAL_RE,
  PLACEHOLDER_VAL_RE,
} from './env-wizard.mjs';

export const REDACTED_TOKEN = '<REDACTED>';

const GLOBAL_HIGH_CONFIDENCE_RULES = HIGH_CONFIDENCE_SECRET_RULES.map((rule) => {
  const flags = rule.regex.flags.includes('g') ? rule.regex.flags : `${rule.regex.flags}g`;
  return {
    id: rule.id,
    label: rule.label,
    regex: new RegExp(rule.regex.source, flags),
  };
});

const PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY-----|(?=\r?\n\r?\n)|$)/g;

const PREFIXED_SK_SECRET_RE =
  /(^|[^A-Za-z0-9-])(?:[A-Za-z0-9]+_)+(?:sk-(?:proj-|live-|test-|svcacct-)?[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9_]{16,})\b/g;

const AUTH_HEADER_RE =
  /(^|[\s,{(\['"`])((?:Proxy[-_]?|HTTP_)?Authorization)(["']?)(\s*[:=]\s*)(?:("(?:Bearer|Basic|Token|ApiKey|Digest|AWS4-HMAC-SHA256)\b[^"\r\n]*")|('(?:Bearer|Basic|Token|ApiKey|Digest|AWS4-HMAC-SHA256)\b[^'\r\n]*')|(`(?:Bearer|Basic|Token|ApiKey|Digest|AWS4-HMAC-SHA256)\b[^`\r\n]*`)|(?:Digest|AWS4-HMAC-SHA256)\s+[^\r\n}\]]+|(?:Bearer|Basic|Token|ApiKey)\s+[^\s'"`,;}\]\r\n]+)/gim;

const AUTH_SCHEME_VALUE_RE =
  /(\b(Bearer|Basic|Token|ApiKey)\s+)([A-Za-z0-9._~+/-]{6,}=*)/gi;

const STANDALONE_AWS4_RE =
  /(\bAWS4-HMAC-SHA256\s+)Credential=[^\r\n'"}]+/gi;

const STANDALONE_DIGEST_RE =
  /(\bDigest\s+)(?:username|realm|nonce|uri|response)\s*=(?:[^\r\n;'"}]+|"[^"\r\n]*")+/gi;

const CREDENTIAL_URI_SCRUB_RE =
  /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^\s/@'"`<>]+@)/g;

const ENV_ASSIGN_RE =
  /(^|[\s,{;(\[])((?:export\s+)?)([A-Za-z_][A-Za-z0-9_.-]{1,80})(\s*=\s*)("([^"\r\n]*)"|'([^'\r\n]*)'|`([^`\r\n]*)`|([^\s#;,)\]}\r\n]+))/gm;

const COLON_ASSIGN_RE =
  /(^|[\s,{(\[])(["']?)([A-Za-z_][A-Za-z0-9_.-]{1,80})\2(\s*:\s*)("([^"\r\n]*)"|'([^'\r\n]*)'|`([^`\r\n]*)`|([^\s,}\]\r\n]+))/gm;

const TOKEN_METRIC_KEY_RE =
  /^(?:(?:input|output|total|cached|reasoning|prompt|completion|context_?window|max)_?tokens?(?:_?(?:used|limit|count|total))?|tokens?_?(?:used|limit|count|total))$/i;

const NON_SECRET_LITERALS_RE = /^(?:null|undefined|true|false|nan|infinity)$/i;

export function isSecretKeyName(keyName) {
  const key = String(keyName || '').trim();
  if (!key) return false;
  if (TOKEN_METRIC_KEY_RE.test(key)) return false;
  return SECRET_KEY_NAME_RE.test(key);
}

function isAlreadyRedactedOrSafePlaceholder(rawVal) {
  const trimmed = String(rawVal || '').trim();
  if (!trimmed) return true;
  if (trimmed === REDACTED_TOKEN || trimmed === '[REDACTED]') return true;
  if (NON_SECRET_LITERALS_RE.test(trimmed)) return true;
  if (/^\$\{[^}]+\}$/.test(trimmed) || /^\{\{[^}]+\}\}$/.test(trimmed)) return true;
  if (/(?:process\.env|os\.environ|os\.getenv|import\.meta\.env|\bENV\[)/i.test(trimmed)) {
    return true;
  }
  if (PLACEHOLDER_VAL_RE.test(trimmed)) return true;
  return false;
}

function looksLikeAuthSchemeSecret(scheme, token) {
  if (!token || token === REDACTED_TOKEN) return false;
  if (isAlreadyRedactedOrSafePlaceholder(token)) return false;
  if (/[0-9._~+/=-]/.test(token)) return true;
  if (/(?:[a-z][A-Z]|[A-Z]{2,}[a-z])/.test(token)) return true;
  if (
    String(scheme || '').toLowerCase() === 'bearer' &&
    token.length >= 12 &&
    !/^(?:authentication|authorization|credentials?)$/i.test(token)
  ) {
    return true;
  }
  return false;
}

export function scrubText(text) {
  if (text === null || text === undefined) return '';
  let out = typeof text === 'string' ? text : String(text);
  if (!out) return '';

  out = out.replace(PRIVATE_KEY_BLOCK_RE, REDACTED_TOKEN);

  for (const rule of GLOBAL_HIGH_CONFIDENCE_RULES) {
    rule.regex.lastIndex = 0;
    out = out.replace(rule.regex, REDACTED_TOKEN);
  }

  out = out.replace(PREFIXED_SK_SECRET_RE, (_, lead) => `${lead}${REDACTED_TOKEN}`);

  out = out.replace(
    AUTH_HEADER_RE,
    (_, lead, key, closeKeyQuote, sep, dqVal, sqVal, bqVal) => {
      if (dqVal !== undefined) return `${lead}${key}${closeKeyQuote}${sep}"${REDACTED_TOKEN}"`;
      if (sqVal !== undefined) return `${lead}${key}${closeKeyQuote}${sep}'${REDACTED_TOKEN}'`;
      if (bqVal !== undefined) return `${lead}${key}${closeKeyQuote}${sep}\`${REDACTED_TOKEN}\``;
      return `${lead}${key}${closeKeyQuote}${sep}${REDACTED_TOKEN}`;
    }
  );
  out = out.replace(AUTH_SCHEME_VALUE_RE, (full, prefix, scheme, token) => {
    if (!looksLikeAuthSchemeSecret(scheme, token)) return full;
    return `${prefix}${REDACTED_TOKEN}`;
  });
  out = out.replace(STANDALONE_AWS4_RE, (_, prefix) => `${prefix}${REDACTED_TOKEN}`);
  out = out.replace(STANDALONE_DIGEST_RE, (_, prefix) => `${prefix}${REDACTED_TOKEN}`);

  out = out.replace(CREDENTIAL_URI_SCRUB_RE, (full, scheme, creds) => {
    if (creds === `${REDACTED_TOKEN}@`) return full;
    return `${scheme}${REDACTED_TOKEN}@`;
  });

  out = out.replace(
    ENV_ASSIGN_RE,
    (full, lead, exp, key, eq, rawVal, dq, sq, bq, uq) => {
      if (!isSecretKeyName(key)) return full;
      const inner = dq ?? sq ?? bq ?? uq ?? '';
      if (isAlreadyRedactedOrSafePlaceholder(inner)) return full;
      if (dq !== undefined) return `${lead}${exp}${key}${eq}"${REDACTED_TOKEN}"`;
      if (sq !== undefined) return `${lead}${exp}${key}${eq}'${REDACTED_TOKEN}'`;
      if (bq !== undefined) return `${lead}${exp}${key}${eq}\`${REDACTED_TOKEN}\``;
      return `${lead}${exp}${key}${eq}${REDACTED_TOKEN}`;
    }
  );

  out = out.replace(
    COLON_ASSIGN_RE,
    (full, lead, keyQuote, key, sep, rawVal, dq, sq, bq, uq) => {
      if (!isSecretKeyName(key)) return full;
      const inner = dq ?? sq ?? bq ?? uq ?? '';
      if (/^\/\//.test(inner)) return full;
      if (isAlreadyRedactedOrSafePlaceholder(inner)) return full;
      if (dq !== undefined) return `${lead}${keyQuote}${key}${keyQuote}${sep}"${REDACTED_TOKEN}"`;
      if (sq !== undefined) return `${lead}${keyQuote}${key}${keyQuote}${sep}'${REDACTED_TOKEN}'`;
      if (bq !== undefined) return `${lead}${keyQuote}${key}${keyQuote}${sep}\`${REDACTED_TOKEN}\``;
      return `${lead}${keyQuote}${key}${keyQuote}${sep}${REDACTED_TOKEN}`;
    }
  );

  return out;
}

function scrubValueInternal(value, keyHint, activeAncestors) {
  if (value === null || value === undefined) return value;

  const t = typeof value;
  if (t === 'string') {
    if (keyHint && isSecretKeyName(keyHint) && !isAlreadyRedactedOrSafePlaceholder(value)) {
      return REDACTED_TOKEN;
    }
    return scrubText(value);
  }
  if (t === 'number' || t === 'boolean') return value;
  if (t === 'bigint') return value.toString();
  if (t === 'function' || t === 'symbol') return undefined;

  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (value instanceof RegExp) {
    return new RegExp(value.source, value.flags);
  }
  if (Buffer.isBuffer(value)) {
    return scrubText(value.toString('utf8'));
  }

  if (activeAncestors.has(value)) {
    return '[Circular]';
  }
  activeAncestors.add(value);

  try {
    if (Array.isArray(value)) {
      return value.map((item) => scrubValueInternal(item, null, activeAncestors));
    }
    if (value instanceof Set) {
      const out = [];
      for (const item of value) {
        out.push(scrubValueInternal(item, null, activeAncestors));
      }
      return out;
    }
    if (value instanceof Map) {
      const out = {};
      for (const [k, v] of value.entries()) {
        const cleanKey = scrubText(String(k));
        out[cleanKey] = scrubValueInternal(v, String(k), activeAncestors);
      }
      return out;
    }
    if (value instanceof Error) {
      const errObj = {
        name: value.name,
        message: scrubText(value.message),
      };
      if (value.code !== undefined) errObj.code = value.code;
      if (value.stack) errObj.stack = scrubText(value.stack);
      return errObj;
    }

    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'function' || typeof v === 'symbol') continue;
      out[k] = scrubValueInternal(v, k, activeAncestors);
    }
    return out;
  } finally {
    activeAncestors.delete(value);
  }
}

export function scrubObject(value) {
  return scrubValueInternal(value, null, new WeakSet());
}

export function containsSecret(input, activeAncestors = new WeakSet()) {
  if (input === null || input === undefined) return false;
  if (typeof input === 'string') {
    if (scrubText(input) !== input) return true;
    for (const rule of HIGH_CONFIDENCE_SECRET_RULES) {
      rule.regex.lastIndex = 0;
      if (rule.regex.test(input)) return true;
    }
    if (CREDENTIAL_URI_VAL_RE.test(input) && !input.includes(`${REDACTED_TOKEN}@`)) {
      return true;
    }
    return false;
  }
  if (typeof input !== 'object') return false;
  if (activeAncestors.has(input)) return false;
  activeAncestors.add(input);
  try {
    if (Array.isArray(input)) {
      return input.some((item) => containsSecret(item, activeAncestors));
    }
    for (const [k, v] of Object.entries(input)) {
      if (typeof v === 'string' && isSecretKeyName(k) && !isAlreadyRedactedOrSafePlaceholder(v)) {
        return true;
      }
      if (containsSecret(v, activeAncestors)) return true;
    }
    return false;
  } finally {
    activeAncestors.delete(input);
  }
}
