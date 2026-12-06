import type { NormalizedMessage } from '../../shared/types.js';

/**
 * Fast, zero-dependency, CJK-aware token estimator.
 * Matches o200k/DeepSeek BPE ratios closely enough for World Info & chat context budgets:
 * - CJK ideographs/kana/hangul: ~1.35 chars per token (0.75 tokens/char)
 * - ASCII words/spaces: ~3.8 chars per token
 * - Punctuation/symbols: ~1.5 chars per token
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let asciiWord = 0;
  let other = 0;

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    } else if (
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x20 ||
      code === 0x0a ||
      code === 0x09
    ) {
      asciiWord++;
    } else {
      other++;
    }
  }

  return Math.ceil(cjk * 0.78 + asciiWord / 3.8 + other * 0.55);
}

export function estimateMessageTokens(msg: Pick<NormalizedMessage, 'role' | 'content' | 'name'>): number {
  const base = 4; // OpenAI chat message framing overhead
  const nameOverhead = msg.name ? estimateTokens(msg.name) + 1 : 0;
  return base + nameOverhead + estimateTokens(msg.content);
}

/**
 * SillyTavern-compatible 32-bit FNV/DJB-style deterministic string hash.
 */
export function getStringHash(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * Parse a `/pattern/flags` string into RegExp, returning null if not delimited or invalid.
 * Mirrors SillyTavern `parseRegexFromString` (used by World Info).
 */
export function parseDelimitedRegex(input: string): RegExp | null {
  const match = input.match(/^\/([\w\W]+?)\/([gimsuy]*)$/);
  if (!match) return null;
  const [, pattern, flags] = match;
  // Reject unescaped forward slashes inside pattern body
  if (/(^|[^\\])(\\\\)*\//.test(pattern)) return null;
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

/**
 * Parse `/pattern/flags` OR bare regex pattern into RegExp.
 * Mirrors SillyTavern `regexFromString` (used by Regex Extension).
 */
export function regexFromString(input: string): RegExp | null {
  if (!input) return null;
  const delimited = parseDelimitedRegex(input);
  if (delimited) return delimited;
  // Try `/pattern/flags` even when pattern has `/` (some ST regexes omit escaping `/` like `</draft_notes>`)
  const loose = input.match(/^\/([\s\S]+)\/([gimsuydv]*)$/);
  if (loose) {
    try {
      return new RegExp(loose[1], loose[2]);
    } catch {
      // fall through
    }
  }
  try {
    return new RegExp(input);
  } catch {
    return null;
  }
}

export function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function stringFormat(template: string, ...args: string[]): string {
  return template.replace(/\{(\d+)\}/g, (match, idx) => {
    const n = Number(idx);
    return args[n] !== undefined ? args[n] : match;
  });
}

export function sanitizeOpenAIName(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return cleaned || 'user';
}

export function seededRandom(seed: number): number {
  let t = (seed + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
