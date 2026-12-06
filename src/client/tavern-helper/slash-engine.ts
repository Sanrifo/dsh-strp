// Compact STscript Slash Command runner supporting pipe `|`, `{{pipe}}`,
// and the most widely used TavernHelper / interactive-card commands.

export interface SlashCommandContext {
  setInput: (text: string) => void;
  sendMessage: (text: string) => Promise<void>;
  sendAs: (name: string, text: string, isUser?: boolean) => Promise<void>;
  triggerGeneration: () => Promise<void>;
  echo: (text: string, severity?: 'info' | 'success' | 'warning' | 'error') => void;
  getVar: (key: string, scope: 'chat' | 'global') => string;
  setVar: (key: string, value: string, scope: 'chat' | 'global') => void;
  addVar: (key: string, value: string, scope: 'chat' | 'global') => string;
  hideMessage: (range: string, hide: boolean) => Promise<void>;
  deleteMessages: (count: number) => Promise<void>;
  substituteMacros: (text: string) => string;
}

function splitPipeCommands(script: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let braceDepth = 0;

  for (let i = 0; i < script.length; i++) {
    const ch = script[i];
    if (ch === '\\' && i + 1 < script.length) {
      cur += ch + script[i + 1];
      i++;
      continue;
    }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '{' && script[i + 1] === '{') {
      braceDepth++;
      cur += '{{';
      i++;
      continue;
    }
    if (ch === '}' && script[i + 1] === '}' && braceDepth > 0) {
      braceDepth--;
      cur += '}}';
      i++;
      continue;
    }
    if (ch === '|' && braceDepth === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function parseNamedArgs(
  raw: string,
  allowedKeys: ReadonlySet<string>,
): { named: Record<string, string>; positional: string } {
  const named: Record<string, string> = {};
  if (allowedKeys.size === 0) return { named, positional: raw.trim() };

  const restTokens: string[] = [];
  const regex = /(\w+)=(?:"([^"]*)"|'([^']*)'|(\S+))/g;
  let lastEnd = 0;
  let m: RegExpExecArray | null;

  while ((m = regex.exec(raw)) !== null) {
    const key = m[1];
    if (!allowedKeys.has(key)) continue;
    const before = raw.slice(lastEnd, m.index).trim();
    if (before) restTokens.push(before);
    named[key] = m[2] ?? m[3] ?? m[4] ?? '';
    lastEnd = m.index + m[0].length;
  }
  const tail = raw.slice(lastEnd).trim();
  if (tail) restTokens.push(tail);

  return { named, positional: restTokens.join(' ').trim() };
}

const COMMAND_NAMED_KEYS: Record<string, ReadonlySet<string>> = {
  echo: new Set(['severity', 'title', 'timeout']),
  sendas: new Set(['name', 'at', 'compact']),
  getvar: new Set(['key', 'index']),
  setvar: new Set(['key', 'index']),
  addvar: new Set(['key']),
  getglobalvar: new Set(['key', 'index']),
  setglobalvar: new Set(['key', 'index']),
};
const EMPTY_KEYS = new Set<string>();

export async function executeSlashCommand(
  rawScript: string,
  ctx: SlashCommandContext,
): Promise<string> {
  if (!rawScript || !rawScript.trim()) return '';
  const stages = splitPipeCommands(rawScript);
  let pipe = '';

  for (const stage of stages) {
    const expandedStage = ctx.substituteMacros(stage.replace(/\{\{pipe\}\}/gi, pipe)).trim();
    if (!expandedStage.startsWith('/')) {
      pipe = expandedStage;
      continue;
    }

    const spaceIdx = expandedStage.search(/\s/);
    const cmd = (spaceIdx === -1 ? expandedStage.slice(1) : expandedStage.slice(1, spaceIdx)).toLowerCase();
    const argStr = spaceIdx === -1 ? '' : expandedStage.slice(spaceIdx + 1).trim();
    const { named, positional } = parseNamedArgs(argStr, COMMAND_NAMED_KEYS[cmd] ?? EMPTY_KEYS);
    const effectiveArg = positional || pipe;

    switch (cmd) {
      case 'pass':
        pipe = effectiveArg;
        break;
      case 'setinput':
        ctx.setInput(argStr || pipe);
        pipe = argStr || pipe;
        break;
      case 'send':
        await ctx.sendMessage(argStr || pipe);
        pipe = '';
        break;
      case 'sendas':
        await ctx.sendAs(named.name || 'Character', effectiveArg, false);
        pipe = '';
        break;
      case 'sys':
      case 'comment':
        await ctx.sendAs('System', effectiveArg, false);
        pipe = '';
        break;
      case 'trigger':
        await ctx.triggerGeneration();
        pipe = '';
        break;
      case 'echo': {
        const sev = (named.severity as 'info' | 'success' | 'warning' | 'error') || 'info';
        ctx.echo(effectiveArg, sev);
        pipe = effectiveArg;
        break;
      }
      case 'getvar':
        pipe = ctx.getVar(named.key || effectiveArg, 'chat');
        break;
      case 'setvar': {
        const key = named.key || effectiveArg.split(/\s+/)[0] || '';
        const val = named.key ? effectiveArg : effectiveArg.slice(key.length).trim();
        ctx.setVar(key, val, 'chat');
        pipe = val;
        break;
      }
      case 'addvar': {
        const key = named.key || effectiveArg.split(/\s+/)[0] || '';
        const val = named.key ? effectiveArg : effectiveArg.slice(key.length).trim();
        pipe = ctx.addVar(key, val, 'chat');
        break;
      }
      case 'getglobalvar':
        pipe = ctx.getVar(named.key || effectiveArg, 'global');
        break;
      case 'setglobalvar': {
        const key = named.key || effectiveArg.split(/\s+/)[0] || '';
        const val = named.key ? effectiveArg : effectiveArg.slice(key.length).trim();
        ctx.setVar(key, val, 'global');
        pipe = val;
        break;
      }
      case 'hide':
        await ctx.hideMessage(effectiveArg, true);
        break;
      case 'unhide':
        await ctx.hideMessage(effectiveArg, false);
        break;
      case 'del':
        await ctx.deleteMessages(Math.max(1, Number(effectiveArg) || 1));
        break;
      default:
        // Unknown slash command: pass through cleanly
        break;
    }
  }

  return pipe;
}
