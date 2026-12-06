import {
  REGEX_PLACEMENT,
  SUBSTITUTE_FIND_REGEX,
  type RegexScriptData,
} from '../../shared/types.js';
import { evaluateMacros, type MacroContext } from '../macro/engine.js';
import { escapeRegExp, regexFromString } from '../utils/tokens.js';

export interface RegexScopeBundle {
  global: RegexScriptData[];
  preset: RegexScriptData[];
  scoped: RegexScriptData[];
}

export interface RunRegexOptions {
  isMarkdown?: boolean;
  isPrompt?: boolean;
  isEdit?: boolean;
  depth?: number | null;
  characterOverride?: string;
}

export function normalizeRegexScript(raw: unknown, fallbackId = ''): RegexScriptData {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  let placement = Array.isArray(obj.placement)
    ? obj.placement.map((n) => Number(n)).filter((n) => !Number.isNaN(n))
    : [REGEX_PLACEMENT.AI_OUTPUT];

  let markdownOnly = Boolean(obj.markdownOnly ?? obj.markdown_only ?? false);
  let promptOnly = Boolean(obj.promptOnly ?? obj.prompt_only ?? false);

  // Legacy MD_DISPLAY(0) migration matching SillyTavern engine.js
  if (placement.includes(REGEX_PLACEMENT.MD_DISPLAY)) {
    placement = [
      REGEX_PLACEMENT.USER_INPUT,
      REGEX_PLACEMENT.AI_OUTPUT,
      REGEX_PLACEMENT.SLASH_COMMAND,
      REGEX_PLACEMENT.WORLD_INFO,
      REGEX_PLACEMENT.REASONING,
    ];
    markdownOnly = true;
    promptOnly = true;
  }
  // Legacy sendAs (4) -> SLASH_COMMAND (3)
  placement = placement.map((p) => (p === 4 ? REGEX_PLACEMENT.SLASH_COMMAND : p));

  const parseDepth = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isNaN(n) ? null : n;
  };

  return {
    id: String(obj.id ?? fallbackId),
    scriptName: String(obj.scriptName ?? obj.script_name ?? obj.name ?? 'Unnamed Regex'),
    findRegex: String(obj.findRegex ?? obj.find_regex ?? ''),
    replaceString: String(obj.replaceString ?? obj.replace_string ?? ''),
    trimStrings: Array.isArray(obj.trimStrings ?? obj.trim_strings)
      ? ((obj.trimStrings ?? obj.trim_strings) as unknown[]).map((s) => String(s))
      : [],
    placement,
    disabled: Boolean(obj.disabled ?? false),
    markdownOnly,
    promptOnly,
    runOnEdit: Boolean(obj.runOnEdit ?? obj.run_on_edit ?? false),
    substituteRegex: Number(obj.substituteRegex ?? obj.substitute_regex ?? SUBSTITUTE_FIND_REGEX.NONE) || 0,
    minDepth: parseDepth(obj.minDepth ?? obj.min_depth),
    maxDepth: parseDepth(obj.maxDepth ?? obj.max_depth),
  };
}

/**
 * Collect active regex scripts in SillyTavern's exact execution order:
 * 1. GLOBAL (0)
 * 2. PRESET (2)
 * 3. SCOPED (1 - character card)
 */
export function collectOrderedRegexScripts(bundle: RegexScopeBundle): RegexScriptData[] {
  return [
    ...(bundle.global ?? []),
    ...(bundle.preset ?? []),
    ...(bundle.scoped ?? []),
  ];
}

function filterStringTrim(raw: string, trimStrings: string[], macroCtx: MacroContext): string {
  let out = raw;
  for (const t of trimStrings) {
    if (!t) continue;
    const resolved = evaluateMacros(t, macroCtx);
    if (!resolved) continue;
    out = out.replaceAll(resolved, '');
  }
  return out;
}

export function runRegexScript(
  script: RegexScriptData,
  rawString: string,
  macroCtx: MacroContext,
  characterOverride?: string,
): string {
  if (!script || script.disabled || !script.findRegex || !rawString) {
    return rawString;
  }

  const effectiveCtx: MacroContext = characterOverride
    ? { ...macroCtx, charName: characterOverride }
    : macroCtx;

  let findPattern = script.findRegex;
  if (script.substituteRegex === SUBSTITUTE_FIND_REGEX.RAW) {
    findPattern = evaluateMacros(findPattern, effectiveCtx);
  } else if (script.substituteRegex === SUBSTITUTE_FIND_REGEX.ESCAPED) {
    findPattern = evaluateMacros(findPattern, effectiveCtx, escapeRegExp);
  }

  const regex = regexFromString(findPattern);
  if (!regex) return rawString;

  const replaceTemplate = script.replaceString.replace(/\{\{match\}\}/gi, '$0');

  return rawString.replace(regex, (...args) => {
    const fullMatch = String(args[0] ?? '');
    // Determine if last argument is named capture groups object
    const lastArg = args[args.length - 1];
    const hasGroups = lastArg !== null && typeof lastArg === 'object';
    const groups: Record<string, string | undefined> = hasGroups ? (lastArg as Record<string, string | undefined>) : {};
    const captureEnd = hasGroups ? args.length - 3 : args.length - 2;

    const getTrimmedCapture = (raw: string | undefined): string => {
      if (raw === undefined) return '';
      return filterStringTrim(raw, script.trimStrings ?? [], effectiveCtx);
    };

    const replacedWithCaptures = replaceTemplate.replace(
      /\$(?:(\d+)|<([^>]+)>)/g,
      (token, numStr: string | undefined, groupName: string | undefined) => {
        if (numStr !== undefined) {
          const idx = Number(numStr);
          if (idx === 0) return getTrimmedCapture(fullMatch);
          if (idx > 0 && idx < captureEnd) {
            return getTrimmedCapture(args[idx] as string | undefined);
          }
          return '';
        }
        if (groupName !== undefined) {
          return getTrimmedCapture(groups[groupName]);
        }
        return token;
      },
    );

    // Post-replacement macro evaluation (critical for e.g. TG-别关V2.1.6's `{{getvar::supernsfw}}`)
    return evaluateMacros(replacedWithCaptures, effectiveCtx);
  });
}

export function getRegexedString(
  rawString: string,
  placement: number,
  scripts: RegexScriptData[],
  macroCtx: MacroContext,
  options: RunRegexOptions = {},
): { text: string; appliedCount: number } {
  if (!rawString || scripts.length === 0) {
    return { text: rawString, appliedCount: 0 };
  }

  const { isMarkdown = false, isPrompt = false, isEdit = false, depth = null, characterOverride } = options;
  let current = rawString;
  let appliedCount = 0;

  for (const script of scripts) {
    if (script.disabled) continue;
    if (!script.placement.includes(placement)) continue;

    // Mode gate matching SillyTavern engine.js:348-355
    if (isEdit && !script.runOnEdit) continue;
    if (isMarkdown && !script.markdownOnly) continue;
    if (isPrompt && !script.promptOnly) continue;
    if (!isMarkdown && !isPrompt && (script.markdownOnly || script.promptOnly)) continue;

    // Depth check
    if (typeof depth === 'number' && !Number.isNaN(depth)) {
      if (script.minDepth !== null && script.minDepth >= -1 && depth < script.minDepth) continue;
      if (script.maxDepth !== null && script.maxDepth >= 0 && depth > script.maxDepth) continue;
    }

    const next = runRegexScript(script, current, macroCtx, characterOverride);
    if (next !== current) {
      appliedCount++;
      current = next;
    }
  }

  return { text: current, appliedCount };
}
