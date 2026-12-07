import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import { scopeMessageCss } from './css-scoper.js';

// Custom Marked instance matching SillyTavern/Showdown RP rendering:
// - Disables 4-space indented code blocks (which corrupt indented HTML status bars like 1229.png!)
// - Preserves triple-backtick fenced code blocks (`fences`) and GFM tables/line breaks.
const rpMarked = new Marked({
  gfm: true,
  breaks: true,
  tokenizer: {
    code() {
      return undefined;
    },
  },
});

export type MessageSegment =
  | { kind: 'html_markdown'; text: string }
  | { kind: 'iframe_frontend'; html: string };

const PRESERVED_CLASS_PREFIXES = ['fa-', 'note-', 'monospace', 'dsh-st-', 'custom-'];

function isFrontendHtmlPayload(code: string): boolean {
  const trimmed = code.trim();
  if (!trimmed) return false;
  return (
    /<!doctype\s+html/i.test(trimmed) ||
    /<html[\s>]/i.test(trimmed) ||
    (/<script[\s>]/i.test(trimmed) && (/<div|<style|<body|<head|<button|<ul|<section/i.test(trimmed)))
  );
}

/**
 * Split a post-display-regex message into standard Markdown/HTML segments and
 * JS-Slash-Runner interactive frontend iframe segments.
 * Handles BOTH fenced blocks (like `TG-行动选项美化`'s ```` ```\n<!DOCTYPE html>...\n``` ````)
 * AND bare `<!DOCTYPE html>...</html>` / `<html>...</html>` documents.
 */
export function segmentMessageForRendering(text: string): MessageSegment[] {
  if (!text) return [];
  const segments: MessageSegment[] = [];

  // 1. Match fenced code blocks OR standalone full HTML documents
  const pattern = /```(?:html|htm)?[ \t]*\r?\n([\s\S]*?)```|(<!DOCTYPE\s+html[\s\S]*?<\/html>|<html[\s>][\s\S]*?<\/html>)/gi;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    const fencedInner = match[1];
    const bareDoc = match[2];
    const candidate = fencedInner !== undefined ? fencedInner : bareDoc;

    if (candidate && isFrontendHtmlPayload(candidate)) {
      if (match.index > lastIndex) {
        const before = text.slice(lastIndex, match.index);
        if (before.trim()) segments.push({ kind: 'html_markdown', text: before });
      }
      segments.push({ kind: 'iframe_frontend', html: candidate.trim() });
      lastIndex = match.index + match[0].length;
    }
  }

  if (lastIndex < text.length) {
    const rest = text.slice(lastIndex);
    if (rest.trim()) segments.push({ kind: 'html_markdown', text: rest });
  }

  return segments.length > 0 ? segments : [{ kind: 'html_markdown', text }];
}

/**
 * Wrap an HTML/JS frontend card for sandboxed `iframe[srcDoc]` rendering:
 * - Injects TavernHelper runtime script & frame/message IDs
 * - Synchronizes `color-scheme` with the host iframe element so Chromium honors
 *   `background: transparent` instead of painting an opaque white canvas
 * - Forces `html`/`body` to `height: auto; min-height: 0` so auto-resize never enters
 *   a viewport-height growth feedback loop.
 */
export function buildIframeSrcDoc(
  rawHtml: string,
  frameId: string,
  messageId: number,
  runtimeUrl: string,
  colorScheme: 'dark' | 'light' = 'dark',
): string {
  const bootstrapHead = `
<meta name="color-scheme" content="${colorScheme}">
<script>
window.__TH_FRAME_ID__ = ${JSON.stringify(frameId)};
window.__TH_MESSAGE_ID__ = ${JSON.stringify(messageId)};
</script>
<script src=${JSON.stringify(runtimeUrl)}></script>
<style data-dsh-iframe-base>
  html, body { margin: 0; padding: 0; background: transparent; overflow-x: hidden; }
</style>
`;

  const overrideTail = `
<style data-dsh-iframe-override>
  html {
    color-scheme: ${colorScheme} !important;
    background: transparent !important;
    height: auto !important;
    min-height: 0 !important;
  }
  body {
    height: auto !important;
    min-height: 0 !important;
    overflow-x: hidden;
  }
</style>
`;

  let doc = rawHtml;
  if (/<head[\s>]/i.test(doc)) {
    doc = doc.replace(/<head([^>]*)>/i, `<head$1>${bootstrapHead}`);
  } else if (/<html[\s>]/i.test(doc)) {
    doc = doc.replace(/<html([^>]*)>/i, `<html$1><head>${bootstrapHead}</head>`);
  } else {
    return `<!DOCTYPE html><html><head><meta charset="UTF-8">${bootstrapHead}${overrideTail}</head><body>${doc}</body></html>`;
  }

  if (/<\/head>/i.test(doc)) {
    return doc.replace(/<\/head>/i, `${overrideTail}</head>`);
  }
  if (/<\/body>/i.test(doc)) {
    return doc.replace(/<\/body>/i, `${overrideTail}</body>`);
  }
  return `${doc}${overrideTail}`;
}

function stripHtmlCommentsOutsideCode(input: string): string {
  // Protect <custom-style>, fenced code blocks, and inline code spans before stripping HTML comments.
  // CommonMark treats any line starting with `<!--` as a Type 2 HTML block (skipping `<p>` wrapping
  // and inline Markdown). Presets like TGbreak's Anti-Slop prepend `<!-- 反八股：... -->` to every
  // paragraph; once DOMPurify strips those comments, all paragraphs collapse into one wall of text.
  const placeholders: string[] = [];
  const protect = (s: string) => {
    const idx = placeholders.length;
    placeholders.push(s);
    return `\uE002${idx}\uE003`;
  };

  let text = input
    .replace(/<custom-style>[\s\S]*?<\/custom-style>/gi, protect)
    .replace(/```[\s\S]*?```/g, protect)
    .replace(/`[^`\n]+`/g, protect);

  // Strip closed HTML comments and any trailing unclosed comment (e.g. mid-stream or max_tokens cutoff)
  text = text.replace(/<!--[\s\S]*?(?:-->|$)/g, '');

  return text.replace(/\uE002(\d+)\uE003/g, (_, idx) => placeholders[Number(idx)] ?? '');
}

function wrapDialogueQuotes(input: string): string {
  // Protect <style>, <custom-style>, fenced code, inline code, and HTML tags before wrapping quotes
  const placeholders: string[] = [];
  const protect = (s: string) => {
    const idx = placeholders.length;
    placeholders.push(s);
    return `\uE000${idx}\uE001`;
  };

  let text = input
    .replace(/<custom-style>[\s\S]*?<\/custom-style>/gi, protect)
    .replace(/<style[\s\S]*?<\/style>/gi, protect)
    .replace(/```[\s\S]*?```/g, protect)
    .replace(/`[^`\n]+`/g, protect)
    .replace(/<[^>]+>/g, protect);

  // Wrap CJK & double quotes in <q>...</q>
  text = text
    .replace(/“([^“”\n]+)”/g, '<q>“$1”</q>')
    .replace(/「([^「」\n]+)」/g, '<q>「$1」</q>')
    .replace(/『([^『』\n]+)』/g, '<q>『$1』</q>');

  return text.replace(/\uE000(\d+)\uE001/g, (_, idx) => placeholders[Number(idx)] ?? '');
}

function createScopedPurifier(win?: Window & typeof globalThis) {
  const purify = win ? DOMPurify(win) : DOMPurify;
  return purify;
}

/**
 * Full SillyTavern-compatible safe HTML/Markdown renderer:
 * 1. Encodes `<style>` tags as `<custom-style>` so DOMPurify preserves them
 * 2. Renders Markdown + GFM tables + `<q>` dialogue highlights
 * 3. Runs DOMPurify (prefixing custom class names with `custom-*`, preserving inline `style` & `--*` CSS vars)
 * 4. Decodes `<custom-style>` through AST CSS scoper (`.dsh-st-mes-text ` + `.custom-*`)
 */
export function renderSafeMessageHtml(
  rawText: string,
  options?: { scopeClass?: string; window?: Window & typeof globalThis },
): string {
  if (!rawText) return '';
  const scopeClass = options?.scopeClass ?? 'dsh-st-mes-text';

  // 1. Protect <style> blocks
  let html = rawText.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_, css: string) => {
    return `<custom-style>${encodeURIComponent(css)}</custom-style>`;
  });

  // 2. Strip HTML comments outside code/<style> so leading `<!-- ... -->` annotations
  // (e.g. TGbreak anti-slop comments) do not trigger CommonMark HTML-block paragraph collapse.
  html = stripHtmlCommentsOutsideCode(html);

  // 3. Normalize indented HTML lines, `<br>\n`, and prose immediately following `</details>`
  // (prevents CommonMark Type 6 HTML blocks from swallowing the first paragraph after `</details>`)
  html = html
    .replace(/^[ \t]+(?=<\/?(?:div|details|summary|table|thead|tbody|tfoot|tr|th|td|section|article|header|footer|nav|aside|ul|ol|li|span|b|i|strong|em|p|hr|style|custom-style|h[1-6]|blockquote)\b)/gim, '')
    .replace(/(<br\s*\/?>)[ \t]*\r?\n/gi, '$1')
    .replace(/(<\/details>)[ \t]*\r?\n(?![ \t]*(?:\r?\n|<))/gi, '$1\n\n');

  // 4. Dialogue quotes + Marked GFM (without 4-space indented code blocks)
  html = wrapDialogueQuotes(html);
  html = rpMarked.parse(html, { async: false }) as string;

  // Clean spurious `<br>` injected by `breaks: true` immediately inside block HTML boundaries
  html = html
    .replace(/(<(?:div|details|summary|table|thead|tbody|tr|th|td|ul|ol|li|section|article|header|footer)\b[^>]*>)\s*<br\s*\/?>/gi, '$1')
    .replace(/<br\s*\/?>\s*(<\/(?:div|details|summary|table|thead|tbody|tr|th|td|ul|ol|li|section|article|header|footer)>)/gi, '$1');

  // 3. Preserve CSS custom properties (`--i:0;`) that older DOMPurify configs might touch,
  // and prefix custom CSS classes with `custom-` to prevent clashing with DSH host UI.
  const purify = createScopedPurifier(options?.window);
  const customStyleMap = new Map<string, string>();
  let styleIdx = 0;

  // Extract inline `style="..."` custom vars check & register temporary hook
  const onAttr = (_node: Element, data: { attrName: string; attrValue: string }) => {
    if (data.attrName === 'class' && data.attrValue) {
      data.attrValue = data.attrValue
        .split(/\s+/)
        .filter(Boolean)
        .map((cls) =>
          PRESERVED_CLASS_PREFIXES.some((p) => cls.startsWith(p) || cls === p) ? cls : `custom-${cls}`,
        )
        .join(' ');
    }
    if (data.attrName === 'style' && data.attrValue) {
      // Strip javascript: / expression( while preserving safe CSS custom properties (--i:0 etc.)
      data.attrValue = data.attrValue
        .replace(/expression\s*\([^)]*\)/gi, '')
        .replace(/javascript:/gi, '');
    }
  };

  const onAfterAttr = (node: Element) => {
    if (node.tagName === 'A' && node.hasAttribute('href')) {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  };

  purify.addHook('uponSanitizeAttribute', onAttr);
  purify.addHook('afterSanitizeAttributes', onAfterAttr);

  let sanitized: string;
  try {
    sanitized = purify.sanitize(html, {
      ADD_TAGS: ['custom-style', 'details', 'summary', 'q'],
      ADD_ATTR: ['open', 'style', 'target', 'rel'],
      FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form'],
      FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus'],
    });
  } finally {
    purify.removeHook('uponSanitizeAttribute');
    purify.removeHook('afterSanitizeAttributes');
  }

  // 4. Decode `<custom-style>` through CSS scoper
  sanitized = sanitized.replace(/<custom-style>([\s\S]*?)<\/custom-style>/gi, (_, encoded: string) => {
    try {
      const decoded = decodeURIComponent(encoded);
      const scoped = scopeMessageCss(decoded, `.${scopeClass} `);
      const key = `__S${styleIdx++}__`;
      customStyleMap.set(key, `<style>${scoped}</style>`);
      return key;
    } catch {
      return '';
    }
  });

  for (const [k, v] of customStyleMap.entries()) {
    sanitized = sanitized.replace(k, v);
  }

  return sanitized;
}
