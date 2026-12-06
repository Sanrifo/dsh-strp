import type { ChatMessage, TavernCardV2OrV3 } from '../../shared/types.js';
import { getStringHash, seededRandom } from '../utils/tokens.js';
import { VariableStore } from './variables.js';

export interface MacroContext {
  userName: string;
  charName: string;
  card?: TavernCardV2OrV3;
  personaDescription?: string;
  modelName?: string;
  original?: string;
  input?: string;
  messages?: ChatMessage[];
  outlets?: Record<string, string>;
  variables: VariableStore;
  chatIdHash?: number;
  pickRerollSeed?: number;
  maxContext?: number;
  maxResponse?: number;
  lastGenerationType?: string;
  enableEjs?: boolean;
  dynamicMacros?: Record<string, string | (() => string)>;
  getWorldInfoEntry?: (commentOrKey: string) => string;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function isFalsyMacroValue(val: string): boolean {
  const s = val.trim().toLowerCase();
  return s === '' || s === 'false' || s === 'off' || s === '0';
}

function rollDice(expr: string): string {
  const trimmed = expr.trim().toLowerCase();
  if (/^\d+$/.test(trimmed)) {
    const sides = Math.max(1, Number(trimmed));
    return String(Math.floor(Math.random() * sides) + 1);
  }
  const m = trimmed.match(/^(\d*)d(\d+)([+-]\d+)?$/);
  if (!m) return '';
  const count = Math.min(1000, Math.max(1, m[1] ? Number(m[1]) : 1));
  const sides = Math.max(1, Number(m[2]));
  const mod = m[3] ? Number(m[3]) : 0;
  let total = mod;
  for (let i = 0; i < count; i++) {
    total += Math.floor(Math.random() * sides) + 1;
  }
  return String(total);
}

function formatTimeOffset(offsetStr?: string): Date {
  const now = new Date();
  if (!offsetStr) return now;
  const m = offsetStr.trim().match(/^utc([+-]\d+(?:\.\d+)?)$/i);
  if (!m) return now;
  const hours = Number(m[1]);
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000;
  return new Date(utcMs + hours * 3_600_000);
}

function splitMacroList(args: string[]): string[] {
  if (args.length > 1) return args;
  if (args.length === 0) return [];
  const raw = args[0];
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && raw[i + 1] === ',') {
      cur += ',';
      i++;
    } else if (raw[i] === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += raw[i];
    }
  }
  out.push(cur);
  return out;
}

/**
 * Balanced-brace macro evaluator matching SillyTavern v1.19 semantics:
 * - Handles nested macros inside comments (`{{//❌ 不能写：推测 {{user}}}}`)
 * - Handles `{{if cond}}...{{else}}...{{/if}}` scoped blocks
 * - Handles `{{setvar}}/{{getvar}}/{{addvar}}/{{incvar}}/{{decvar}}` & global variants
 * - Handles `{{.localVar}}` / `{{$globalVar}}` shorthands
 * - Handles `<USER>`, `<BOT>`, `<CHAR>`, `<GROUP>` legacy tags
 * - Handles `{{trim}}` surrounding newline removal
 */
export function evaluateMacros(
  input: string,
  ctx: MacroContext,
  postTransform?: (val: string) => string,
): string {
  if (!input) return '';

  // Optional EJS pass (when explicitly enabled and template markers present)
  let text = input;
  if (ctx.enableEjs && text.includes('<%')) {
    text = evaluateEjsTemplate(text, ctx);
  }

  // Legacy pre-processing (SillyTavern MacroEngine pre-processors)
  text = text
    .replace(/\{\{time_UTC([+-]\d+(?:\.\d+)?)\}\}/gi, '{{time::UTC$1}}')
    .replace(/<USER>/gi, '{{user}}')
    .replace(/<BOT>/gi, '{{char}}')
    .replace(/<CHAR>/gi, '{{char}}')
    .replace(/<GROUP>/gi, '{{group}}')
    .replace(/<CHARIFNOTGROUP>/gi, '{{char}}');

  const rawContentHash = getStringHash(text);
  let result = walkBalancedMacros(text, ctx, rawContentHash, postTransform, 0);

  // Post-processors: unescape \{ / \} and apply {{trim}}
  result = result
    .replace(/(?:\r?\n)*\u0000TRIM\u0000(?:\r?\n)*/g, '')
    .replace(/\\([{}])/g, '$1');

  return result;
}

function escapeHtmlSimple(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Pure browser+Node-safe EJS template evaluator (zero `fs`/`path` dependency, no file `include`).
 * Supports `<% code %>`, `<%- raw %>`, `<%= escaped %>`, `<%# comment %>`, and `-`/`_` trim flags.
 */
function evaluateEjsTemplate(template: string, ctx: MacroContext): string {
  try {
    const tokens = template.split(/(<%[\s\S]*?%>)/g);
    let body = 'let __out = "";\n';
    for (const tok of tokens) {
      if (!tok) continue;
      if (tok.startsWith('<%') && tok.endsWith('%>')) {
        const inner = tok.slice(2, -2);
        if (inner.startsWith('#')) continue; // comment
        const cleaned = inner.replace(/[-_]$/, '');
        if (cleaned.startsWith('=')) {
          body += `__out += __esc(${cleaned.slice(1)});\n`;
        } else if (cleaned.startsWith('-')) {
          body += `__out += String((${cleaned.slice(1)}) ?? "");\n`;
        } else {
          const code = cleaned.startsWith('_') ? cleaned.slice(1) : cleaned;
          body += `${code}\n`;
        }
      } else {
        body += `__out += ${JSON.stringify(tok)};\n`;
      }
    }
    body += 'return __out;';

    const scope: Record<string, unknown> = {
      __esc: escapeHtmlSimple,
      user: ctx.userName,
      char: ctx.charName,
      getvar: (name: string) => ctx.variables.getVar(name, 'chat'),
      setvar: (name: string, val: unknown) => {
        ctx.variables.setVar(name, val, 'chat');
        return '';
      },
      getglobalvar: (name: string) => ctx.variables.getVar(name, 'global'),
      setglobalvar: (name: string, val: unknown) => {
        ctx.variables.setVar(name, val, 'global');
        return '';
      },
      getMessageVar: (msgId: number | 'latest' = 'latest') =>
        ctx.variables.getVariables({ type: 'message', message_id: msgId }),
      getwi: (key: string) => ctx.getWorldInfoEntry?.(key) ?? '',
      chat_history: ctx.messages ?? [],
    };

    const keys = Object.keys(scope);
    const fn = new Function(...keys, body);
    return String(fn(...keys.map((k) => scope[k])) ?? '');
  } catch {
    return template;
  }
}

function findMatchingMacroEnd(text: string, openIndex: number): number {
  let depth = 0;
  let i = openIndex;
  while (i < text.length - 1) {
    if (text[i] === '\\' && (text[i + 1] === '{' || text[i + 1] === '}')) {
      i += 2;
      continue;
    }
    if (text[i] === '{' && text[i + 1] === '{') {
      depth++;
      i += 2;
      continue;
    }
    if (text[i] === '}' && text[i + 1] === '}') {
      depth--;
      if (depth === 0) return i;
      i += 2;
      continue;
    }
    i++;
  }
  return -1;
}

function findScopedClose(text: string, startAfterOpen: number, tagName: string): {
  bodyEnd: number;
  closeEnd: number;
  elsePos: number;
} | null {
  const lowerTag = tagName.toLowerCase();
  let depth = 1;
  let elsePos = -1;
  let i = startAfterOpen;

  while (i < text.length - 1) {
    if (text[i] === '\\' && (text[i + 1] === '{' || text[i + 1] === '}')) {
      i += 2;
      continue;
    }
    if (text[i] === '{' && text[i + 1] === '{') {
      const end = findMatchingMacroEnd(text, i);
      if (end === -1) return null;
      const inner = text.slice(i + 2, end).trim();
      const lower = inner.toLowerCase();
      if (lowerTag === '//') {
        if (inner === '///') {
          depth--;
          if (depth === 0) return { bodyEnd: i, closeEnd: end + 2, elsePos: -1 };
        }
      } else {
        if (lower === `/${lowerTag}`) {
          depth--;
          if (depth === 0) return { bodyEnd: i, closeEnd: end + 2, elsePos };
        } else if (lower === lowerTag || lower.startsWith(`${lowerTag}::`) || lower.startsWith(`${lowerTag} `)) {
          depth++;
        } else if (depth === 1 && lowerTag === 'if' && lower === 'else' && elsePos === -1) {
          elsePos = i;
        }
      }
      i = end + 2;
      continue;
    }
    i++;
  }
  return null;
}

function walkBalancedMacros(
  text: string,
  ctx: MacroContext,
  rawContentHash: number,
  postTransform: ((val: string) => string) | undefined,
  recursionDepth: number,
): string {
  if (recursionDepth > 12 || !text.includes('{{')) return text;

  let out = '';
  let i = 0;

  while (i < text.length) {
    if (text[i] === '\\' && (text[i + 1] === '{' || text[i + 1] === '}')) {
      out += text[i] + text[i + 1];
      i += 2;
      continue;
    }

    if (text[i] === '{' && text[i + 1] === '{') {
      // Handle odd brace runs like `${{{user}}...}` where a literal `{` immediately precedes `{{macro}}`
      let braceRun = 0;
      while (i + braceRun < text.length && text[i + braceRun] === '{') braceRun++;
      if (braceRun >= 3 && braceRun % 2 === 1) {
        out += '{';
        i++;
        continue;
      }

      const closeIdx = findMatchingMacroEnd(text, i);
      if (closeIdx === -1) {
        out += text.slice(i);
        break;
      }

      const rawInner = text.slice(i + 2, closeIdx);
      const trimmed = rawInner.trim();

      // 1. Comment macro: {{//...}} (handles arbitrary nested {{user}} inside!) and scoped {{//}}...{{///}}
      if (trimmed === '//') {
        const scoped = findScopedClose(text, closeIdx + 2, '//');
        if (scoped) {
          i = scoped.closeEnd;
          continue;
        }
        i = closeIdx + 2;
        continue;
      }
      if (trimmed.startsWith('//')) {
        i = closeIdx + 2;
        continue;
      }

      // 2. Scoped {{if cond}}...{{else}}...{{/if}} (delayed branch resolution)
      if (/^if(?:::|\s+)/i.test(trimmed)) {
        const scoped = findScopedClose(text, closeIdx + 2, 'if');
        if (scoped) {
          const condRaw = trimmed.replace(/^if(?:::|\s+)/i, '').trim();
          const condEval = evaluateCondition(condRaw, ctx, rawContentHash, recursionDepth);
          let branch = '';
          if (scoped.elsePos !== -1) {
            const elseClose = findMatchingMacroEnd(text, scoped.elsePos);
            branch = condEval
              ? text.slice(closeIdx + 2, scoped.elsePos)
              : text.slice((elseClose !== -1 ? elseClose + 2 : scoped.elsePos + 8), scoped.bodyEnd);
          } else {
            branch = condEval ? text.slice(closeIdx + 2, scoped.bodyEnd) : '';
          }
          const rendered = walkBalancedMacros(branch.trim(), ctx, rawContentHash, postTransform, recursionDepth + 1);
          out += rendered;
          i = scoped.closeEnd;
          continue;
        }
      }

      // 3. Scoped {{trim}}...{{/trim}}
      if (trimmed.toLowerCase() === 'trim') {
        const scoped = findScopedClose(text, closeIdx + 2, 'trim');
        if (scoped) {
          const body = walkBalancedMacros(
            text.slice(closeIdx + 2, scoped.bodyEnd),
            ctx,
            rawContentHash,
            postTransform,
            recursionDepth + 1,
          );
          out += body.trim();
          i = scoped.closeEnd;
          continue;
        }
        out += '\u0000TRIM\u0000';
        i = closeIdx + 2;
        continue;
      }

      // 4. Evaluate inner nested macros inside arguments first (inside-out)
      const resolvedInner = rawInner.includes('{{')
        ? walkBalancedMacros(rawInner, ctx, rawContentHash, undefined, recursionDepth + 1)
        : rawInner;

      const evaluated = evaluateSingleMacro(resolvedInner, ctx, rawContentHash, i);
      if (evaluated !== null) {
        const finalVal = postTransform ? postTransform(evaluated) : evaluated;
        out += finalVal;
      } else {
        // Unknown macro stays literal
        out += `{{${resolvedInner}}}`;
      }
      i = closeIdx + 2;
      continue;
    }

    out += text[i];
    i++;
  }

  return out;
}

function evaluateCondition(
  condRaw: string,
  ctx: MacroContext,
  rawContentHash: number,
  recursionDepth: number,
): boolean {
  let expr = condRaw.trim();
  let negate = false;
  if (expr.startsWith('!')) {
    negate = true;
    expr = expr.slice(1).trim();
  }
  const expanded = expr.includes('{{')
    ? walkBalancedMacros(expr, ctx, rawContentHash, undefined, recursionDepth + 1).trim()
    : expr;

  // Check shorthand variable or 0-arg macro
  let val = expanded;
  if (expanded.startsWith('.')) {
    val = ctx.variables.getVar(expanded.slice(1), 'chat');
  } else if (expanded.startsWith('$')) {
    val = ctx.variables.getVar(expanded.slice(1), 'global');
  } else {
    const asMacro = evaluateSingleMacro(expanded, ctx, rawContentHash, 0);
    if (asMacro !== null) val = asMacro;
  }

  const truthy = !isFalsyMacroValue(val);
  return negate ? !truthy : truthy;
}

function evaluateShorthandVariable(expr: string, ctx: MacroContext): string | null {
  const m = expr.match(/^([.$])([a-zA-Z0-9_\-\u4e00-\u9fff]+)\s*(?:(\+=|-=|\?\?=|\|\|=|==|!=|<=|>=|<|>|=|\+\+|--)\s*([\s\S]*))?$/);
  if (!m) return null;
  const scope: 'chat' | 'global' = m[1] === '$' ? 'global' : 'chat';
  const name = m[2];
  const op = m[3];
  const rhs = m[4] ?? '';

  if (!op) return ctx.variables.getVar(name, scope);
  const cur = ctx.variables.getVar(name, scope);
  switch (op) {
    case '=':
      ctx.variables.setVar(name, rhs, scope);
      return '';
    case '+=':
      ctx.variables.addVar(name, rhs, scope);
      return '';
    case '-=': {
      const diff = Number(cur || 0) - Number(rhs || 0);
      ctx.variables.setVar(name, String(Number.isNaN(diff) ? 0 : diff), scope);
      return '';
    }
    case '++': {
      const next = String((Number(cur || 0) || 0) + 1);
      ctx.variables.setVar(name, next, scope);
      return next;
    }
    case '--': {
      const next = String((Number(cur || 0) || 0) - 1);
      ctx.variables.setVar(name, next, scope);
      return next;
    }
    case '??=':
      if (!ctx.variables.hasVar(name, scope)) ctx.variables.setVar(name, rhs, scope);
      return ctx.variables.getVar(name, scope);
    case '||=':
      if (isFalsyMacroValue(cur)) ctx.variables.setVar(name, rhs, scope);
      return ctx.variables.getVar(name, scope);
    case '==':
      return String(cur === rhs);
    case '!=':
      return String(cur !== rhs);
    case '<':
      return String(Number(cur) < Number(rhs));
    case '<=':
      return String(Number(cur) <= Number(rhs));
    case '>':
      return String(Number(cur) > Number(rhs));
    case '>=':
      return String(Number(cur) >= Number(rhs));
    default:
      return null;
  }
}

function evaluateSingleMacro(
  rawInner: string,
  ctx: MacroContext,
  rawContentHash: number,
  offset: number,
): string | null {
  const trimmed = rawInner.trim();
  if (!trimmed) return null;

  // Variable shorthands: {{.localVar}} / {{$globalVar}}
  if (trimmed.startsWith('.') || trimmed.startsWith('$')) {
    const res = evaluateShorthandVariable(trimmed, ctx);
    if (res !== null) return res;
  }

  // Split by `::` first; fallback to space separator for `{{roll 20}}` / `{{getvar foo}}`
  let name: string;
  let args: string[];
  if (trimmed.includes('::')) {
    const parts = rawInner.split('::');
    name = parts[0].trim();
    args = parts.slice(1);
  } else if (/^(?:roll|getvar|setvar|addvar|incvar|decvar|getglobalvar|setglobalvar|addglobalvar|incglobalvar|decglobalvar|random|pick|outlet|reverse|newline|space)\s+/i.test(trimmed)) {
    const idx = trimmed.search(/\s+/);
    name = trimmed.slice(0, idx).trim();
    args = [trimmed.slice(idx + 1).trim()];
  } else {
    name = trimmed;
    args = [];
  }

  const lower = name.toLowerCase();

  // Dynamic macros (case-insensitive) take precedence
  if (ctx.dynamicMacros) {
    for (const [k, v] of Object.entries(ctx.dynamicMacros)) {
      if (k.toLowerCase() === lower) {
        return typeof v === 'function' ? v() : v;
      }
    }
  }

  const cardData = ctx.card?.data;
  const msgs = ctx.messages ?? [];
  const activeMsgs = msgs.filter((m) => !m.is_system);

  switch (lower) {
    // Identity
    case 'user':
      return ctx.userName;
    case 'char':
    case 'group':
    case 'charifnotgroup':
    case 'groupnotmuted':
      return ctx.charName;
    case 'notchar':
      return ctx.userName;
    case 'model':
      return ctx.modelName ?? '';
    case 'original':
      return ctx.original ?? '';
    case 'input':
      return ctx.input ?? '';
    case 'ismobile':
      return 'false';

    // Character card fields (expand nested {{user}}/{{char}} inside fields)
    case 'description':
    case 'chardescription':
      return evaluateMacros(cardData?.description ?? '', ctx);
    case 'personality':
    case 'charpersonality':
      return evaluateMacros(cardData?.personality ?? '', ctx);
    case 'scenario':
    case 'charscenario':
      return evaluateMacros(cardData?.scenario ?? '', ctx);
    case 'persona':
      return evaluateMacros(ctx.personaDescription ?? '', ctx);
    case 'charprompt':
      return evaluateMacros(cardData?.system_prompt ?? '', ctx);
    case 'charinstruction':
    case 'charjailbreak':
      return evaluateMacros(cardData?.post_history_instructions ?? '', ctx);
    case 'chardepthprompt':
      return evaluateMacros(cardData?.extensions?.depth_prompt?.prompt ?? '', ctx);
    case 'creatornotes':
    case 'charcreatornotes':
      return evaluateMacros(cardData?.creator_notes ?? '', ctx);
    case 'mesexamples':
    case 'mesexamplesraw':
      return evaluateMacros(cardData?.mes_example ?? '', ctx);
    case 'charversion':
    case 'version':
    case 'char_version':
      return cardData?.character_version ?? '';
    case 'charfirstmessage':
    case 'greeting': {
      const idx = args[0] ? Number(args[0]) : 0;
      const all = [cardData?.first_mes ?? '', ...(cardData?.alternate_greetings ?? [])];
      return evaluateMacros(all[idx] ?? '', ctx);
    }

    // Local (chat) variables
    case 'getvar':
      return ctx.variables.getVar((args[0] ?? '').trim(), 'chat');
    case 'setvar':
      ctx.variables.setVar((args[0] ?? '').trim(), args.slice(1).join('::'), 'chat');
      return '';
    case 'addvar':
      ctx.variables.addVar((args[0] ?? '').trim(), args.slice(1).join('::'), 'chat');
      return '';
    case 'incvar':
      return ctx.variables.addVar((args[0] ?? '').trim(), '1', 'chat');
    case 'decvar':
      return ctx.variables.addVar((args[0] ?? '').trim(), '-1', 'chat');
    case 'hasvar':
    case 'varexists':
      return String(ctx.variables.hasVar((args[0] ?? '').trim(), 'chat'));
    case 'deletevar':
    case 'flushvar':
      ctx.variables.deleteVariable((args[0] ?? '').trim(), { type: 'chat' });
      return '';
    case 'getvarkey':
    case 'getvarindex':
      return ctx.variables.getVarKey((args[0] ?? '').trim(), (args[1] ?? '').trim(), 'chat');
    case 'setvarkey':
    case 'setvarindex':
      ctx.variables.setVarKey((args[0] ?? '').trim(), (args[1] ?? '').trim(), args.slice(2).join('::'), 'chat');
      return '';

    // Global variables
    case 'getglobalvar':
      return ctx.variables.getVar((args[0] ?? '').trim(), 'global');
    case 'setglobalvar':
      ctx.variables.setVar((args[0] ?? '').trim(), args.slice(1).join('::'), 'global');
      return '';
    case 'addglobalvar':
      ctx.variables.addVar((args[0] ?? '').trim(), args.slice(1).join('::'), 'global');
      return '';
    case 'incglobalvar':
      return ctx.variables.addVar((args[0] ?? '').trim(), '1', 'global');
    case 'decglobalvar':
      return ctx.variables.addVar((args[0] ?? '').trim(), '-1', 'global');
    case 'hasglobalvar':
      return String(ctx.variables.hasVar((args[0] ?? '').trim(), 'global'));
    case 'deleteglobalvar':
    case 'flushglobalvar':
      ctx.variables.deleteVariable((args[0] ?? '').trim(), { type: 'global' });
      return '';
    case 'getglobalvarkey':
    case 'getglobalvarindex':
      return ctx.variables.getVarKey((args[0] ?? '').trim(), (args[1] ?? '').trim(), 'global');
    case 'setglobalvarkey':
    case 'setglobalvarindex':
      ctx.variables.setVarKey((args[0] ?? '').trim(), (args[1] ?? '').trim(), args.slice(2).join('::'), 'global');
      return '';

    // Random / Pick / Roll
    case 'random': {
      const items = splitMacroList(args);
      if (items.length === 0) return '';
      return items[Math.floor(Math.random() * items.length)];
    }
    case 'pick': {
      const items = splitMacroList(args);
      if (items.length === 0) return '';
      const seedStr = `${ctx.chatIdHash ?? 0}-${rawContentHash}-${offset}-${ctx.pickRerollSeed ?? 0}`;
      const r = seededRandom(getStringHash(seedStr));
      return items[Math.floor(r * items.length)];
    }
    case 'roll':
      return rollDice(args[0] ?? '1d20');

    // Time & Date
    case 'time': {
      const d = formatTimeOffset(args[0]);
      return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    }
    case 'date': {
      const d = formatTimeOffset(args[0]);
      return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    }
    case 'isotime': {
      const d = formatTimeOffset(args[0]);
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
    case 'isodate': {
      const d = formatTimeOffset(args[0]);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    case 'weekday': {
      const d = formatTimeOffset(args[0]);
      return WEEKDAYS[d.getDay()];
    }

    // Chat & State
    case 'lastmessage':
      return activeMsgs.at(-1)?.mes ?? '';
    case 'lastmessageid':
      return msgs.length > 0 ? String(msgs.length - 1) : '';
    case 'lastusermessage':
      return [...activeMsgs].reverse().find((m) => m.is_user)?.mes ?? '';
    case 'lastcharmessage':
      return [...activeMsgs].reverse().find((m) => !m.is_user)?.mes ?? '';
    case 'lastgenerationtype':
      return ctx.lastGenerationType ?? 'normal';
    case 'maxprompt':
    case 'maxcontext':
      return String(ctx.maxContext ?? 4095);
    case 'maxresponse':
      return String(ctx.maxResponse ?? 300);
    case 'lastswipeid': {
      const last = msgs.at(-1);
      return String(last?.swipes?.length ?? 1);
    }
    case 'currentswipeid': {
      const last = msgs.at(-1);
      return String((last?.swipe_id ?? 0) + 1);
    }

    // Formatting & Utility
    case 'newline': {
      const n = Math.min(100, Math.max(1, args[0] ? Number(args[0]) || 1 : 1));
      return '\n'.repeat(n);
    }
    case 'space': {
      const n = Math.min(100, Math.max(1, args[0] ? Number(args[0]) || 1 : 1));
      return ' '.repeat(n);
    }
    case 'noop':
      return '';
    case 'reverse':
      return [...(args[0] ?? '')].reverse().join('');
    case 'outlet': {
      const key = (args[0] ?? '').trim();
      return ctx.outlets?.[key] ?? '';
    }
    case 'banned':
      return '';
    default:
      return null;
  }
}
