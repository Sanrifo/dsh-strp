// Zero-dependency browser-safe CSS scoper matching SillyTavern `chats.js#decodeStyleTags`:
// - Strips `@import` and dangerous `javascript:` / `expression(` declarations
// - Preserves `@keyframes` / `@-webkit-keyframes` / `@font-face`
// - Recurses into `@media` / `@supports` / `@container` / `@layer`
// - Prefixes every rule selector with `scopePrefix` (e.g. `.dsh-st-mes-text `)
// - Rewrites `.className` -> `.custom-className` (except `fa-*`, `note-*`, `monospace`, `dsh-st-*`)

const PRESERVED_CLASS_PREFIXES = ['fa-', 'note-', 'monospace', 'dsh-st-', 'custom-'];

function rewriteSelectorClasses(selector: string): string {
  return selector.replace(/\.(-?[a-zA-Z_][a-zA-Z0-9_-]*)/g, (match, cls: string) => {
    if (PRESERVED_CLASS_PREFIXES.some((p) => cls.startsWith(p) || cls === p)) {
      return match;
    }
    return `.custom-${cls}`;
  });
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let quote: string | null = null;
  let start = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depthParen++;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function sanitizeDeclarations(body: string): string {
  // Remove javascript: or expression( inside CSS values
  return body
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/url\s*\(\s*['"]?\s*javascript:[^)]*\)/gi, '');
}

function scopeSelectorList(rawSelector: string, prefix: string): string {
  const selectors = splitTopLevelCommas(rawSelector);
  return selectors
    .map((sel) => {
      const rewritten = rewriteSelectorClasses(sel);
      if (rewritten.startsWith(':root') || rewritten === 'html' || rewritten === 'body') {
        return prefix.trim();
      }
      return `${prefix}${rewritten}`;
    })
    .join(', ');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function scopeCssBlock(css: string, prefix: string): string {
  let out = '';
  let i = 0;
  const len = css.length;

  while (i < len) {
    // Skip whitespace
    while (i < len && /\s/.test(css[i])) i++;
    if (i >= len) break;

    // At-rule
    if (css[i] === '@') {
      const start = i;
      while (i < len && css[i] !== ';' && css[i] !== '{') i++;
      const prelude = css.slice(start, i).trim();

      if (i < len && css[i] === ';') {
        i++;
        // Strip @import rules for security
        if (/^@import\b/i.test(prelude)) continue;
        out += `${prelude};\n`;
        continue;
      }

      if (i < len && css[i] === '{') {
        const blockStart = i + 1;
        let depth = 1;
        i++;
        while (i < len && depth > 0) {
          if (css[i] === '{') depth++;
          else if (css[i] === '}') depth--;
          i++;
        }
        const inner = css.slice(blockStart, i - 1);

        if (/^@(?:media|supports|container|layer)\b/i.test(prelude)) {
          out += `${prelude} {\n${scopeCssBlock(inner, prefix)}}\n`;
        } else if (/^@(?:(?:-webkit-|-moz-)?keyframes|font-face|property)\b/i.test(prelude)) {
          out += `${prelude} {\n${sanitizeDeclarations(inner)}\n}\n`;
        }
        continue;
      }
      break;
    }

    // Standard rule: selector { declarations }
    const selStart = i;
    while (i < len && css[i] !== '{') i++;
    if (i >= len) break;
    const rawSelector = css.slice(selStart, i).trim();
    const bodyStart = i + 1;
    let depth = 1;
    i++;
    while (i < len && depth > 0) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') depth--;
      i++;
    }
    const body = sanitizeDeclarations(css.slice(bodyStart, i - 1));
    if (rawSelector) {
      const scopedSel = scopeSelectorList(rawSelector, prefix);
      out += `${scopedSel} {${body}}\n`;
    }
  }

  return out;
}

export function scopeMessageCss(rawCss: string, scopePrefix = '.dsh-st-mes-text '): string {
  if (!rawCss.trim()) return '';
  const cleaned = stripCssComments(rawCss);
  return scopeCssBlock(cleaned, scopePrefix).replace(/<\//g, '<\\/');
}
