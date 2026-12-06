import {
  REGEX_PLACEMENT,
  WI_INSERTION_STRATEGY,
  WI_LOGIC,
  WI_POSITION,
  WI_ROLE,
  type ChatMessage,
  type GenerationType,
  type PromptRole,
  type RegexScriptData,
  type TavernCardV2OrV3,
  type TimedWorldInfoState,
  type WorldInfoActivationTrace,
  type WorldInfoBook,
  type WorldInfoEntry,
  type WorldInfoSettings,
} from '../../shared/types.js';
import { evaluateMacros, type MacroContext } from '../macro/engine.js';
import { getRegexedString } from '../regex/engine.js';
import { escapeRegExp, estimateTokens, getStringHash, parseDelimitedRegex } from '../utils/tokens.js';

export const DEFAULT_WI_SETTINGS: WorldInfoSettings = {
  depth: 2,
  budgetPercent: 25,
  budgetCap: 0,
  recursive: true,
  maxRecursionSteps: 0,
  minActivations: 0,
  minActivationsDepthMax: 0,
  caseSensitive: false,
  matchWholeWords: true,
  useGroupScoring: false,
  insertionStrategy: WI_INSERTION_STRATEGY.character_first,
  includeNames: true,
  globalBookIds: [],
};

interface DecoratedEntry extends WorldInfoEntry {
  world: string;
  hash: number;
  decorators: Set<string>;
}

export interface WorldInfoDepthInjection {
  depth: number;
  role: PromptRole;
  content: string;
  order: number;
}

export interface WorldInfoEvaluationInput {
  chatBooks: WorldInfoBook[];
  personaBooks: WorldInfoBook[];
  characterBooks: WorldInfoBook[];
  globalBooks: WorldInfoBook[];
  messages: ChatMessage[];
  maxContext: number;
  settings: WorldInfoSettings;
  macroCtx: MacroContext;
  regexScripts: RegexScriptData[];
  generationType: GenerationType;
  card?: TavernCardV2OrV3;
  personaDescription?: string;
  injectScanTexts?: string[];
  timedState?: TimedWorldInfoState;
  isDryRun?: boolean;
}

export interface WorldInfoEvaluationResult {
  before: string;
  after: string;
  anTop: string;
  anBottom: string;
  emTop: string;
  emBottom: string;
  atDepth: WorldInfoDepthInjection[];
  outlets: Record<string, string>;
  traces: WorldInfoActivationTrace[];
  timedState: TimedWorldInfoState;
  regexAppliedCount: number;
}

const SCAN_STATE = {
  NONE: 0,
  INITIAL: 1,
  RECURSION: 2,
  MIN_ACTIVATIONS: 3,
} as const;

function parseLeadingDecorators(content: string): { cleanContent: string; decorators: Set<string> } {
  const decorators = new Set<string>();
  const lines = content.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed === '@@activate' || trimmed === '@@dont_activate') {
      decorators.add(trimmed);
      i++;
    } else {
      break;
    }
  }
  return {
    cleanContent: i > 0 ? lines.slice(i).join('\n') : content,
    decorators,
  };
}

function roleNumberToPromptRole(role: number): PromptRole {
  if (role === WI_ROLE.USER) return 'user';
  if (role === WI_ROLE.ASSISTANT) return 'assistant';
  return 'system';
}

function sortDescByOrder(a: DecoratedEntry, b: DecoratedEntry): number {
  return (b.order ?? 100) - (a.order ?? 100);
}

function decorateBook(book: WorldInfoBook): DecoratedEntry[] {
  return Object.values(book.entries).map((entry) => {
    const { cleanContent, decorators } = parseLeadingDecorators(entry.content);
    const hash = getStringHash(JSON.stringify(entry));
    return {
      ...entry,
      content: cleanContent,
      world: book.name,
      hash,
      decorators,
    };
  });
}

function collectSortedEntries(
  input: WorldInfoEvaluationInput,
): DecoratedEntry[] {
  const seenBookIds = new Set<string>();
  const takeUnique = (books: WorldInfoBook[]): DecoratedEntry[] => {
    const res: DecoratedEntry[] = [];
    for (const b of books) {
      if (seenBookIds.has(b.id)) continue;
      seenBookIds.add(b.id);
      res.push(...decorateBook(b));
    }
    return res;
  };

  // Deduplication precedence matching SillyTavern getSortedEntries:
  // global first in dedup set, or chat/persona/char ordered by strategy
  const globalEntries = takeUnique(input.globalBooks);
  const chatEntries = takeUnique(input.chatBooks).sort(sortDescByOrder);
  const personaEntries = takeUnique(input.personaBooks).sort(sortDescByOrder);
  const charEntries = takeUnique(input.characterBooks);

  let charAndGlobal: DecoratedEntry[];
  switch (input.settings.insertionStrategy) {
    case WI_INSERTION_STRATEGY.evenly:
      charAndGlobal = [...charEntries, ...globalEntries].sort(sortDescByOrder);
      break;
    case WI_INSERTION_STRATEGY.global_first:
      charAndGlobal = [...globalEntries.sort(sortDescByOrder), ...charEntries.sort(sortDescByOrder)];
      break;
    case WI_INSERTION_STRATEGY.character_first:
    default:
      charAndGlobal = [...charEntries.sort(sortDescByOrder), ...globalEntries.sort(sortDescByOrder)];
      break;
  }

  return [...chatEntries, ...personaEntries, ...charAndGlobal];
}

function matchSingleKey(
  haystack: string,
  rawKey: string,
  entry: DecoratedEntry,
  settings: WorldInfoSettings,
  macroCtx: MacroContext,
): boolean {
  const needle = evaluateMacros(rawKey, macroCtx).trim();
  if (!needle) return false;

  const regex = parseDelimitedRegex(needle);
  if (regex) {
    return regex.test(haystack);
  }

  const caseSensitive = entry.caseSensitive ?? settings.caseSensitive;
  const matchWholeWords = entry.matchWholeWords ?? settings.matchWholeWords;
  const hay = caseSensitive ? haystack : haystack.toLowerCase();
  const ndl = caseSensitive ? needle : needle.toLowerCase();

  if (matchWholeWords) {
    const words = ndl.split(/\s+/);
    if (words.length > 1) {
      return hay.includes(ndl);
    }
    const wordRegex = new RegExp(`(?:^|\\W)(${escapeRegExp(ndl)})(?:$|\\W)`, caseSensitive ? '' : 'i');
    return wordRegex.test(haystack);
  }

  return hay.includes(ndl);
}

function evaluateEntryMatch(
  haystack: string,
  entry: DecoratedEntry,
  settings: WorldInfoSettings,
  macroCtx: MacroContext,
): { matched: boolean; score: number } {
  const primaryMatches = entry.key.filter((k) => matchSingleKey(haystack, k, entry, settings, macroCtx));
  if (primaryMatches.length === 0) return { matched: false, score: 0 };

  if (!entry.selective || entry.keysecondary.length === 0) {
    return { matched: true, score: primaryMatches.length };
  }

  const secMatches = entry.keysecondary.filter((k) => matchSingleKey(haystack, k, entry, settings, macroCtx));
  const totalSec = entry.keysecondary.filter((k) => k.trim().length > 0).length;
  if (totalSec === 0) return { matched: true, score: primaryMatches.length };

  switch (entry.selectiveLogic) {
    case WI_LOGIC.AND_ANY:
      return { matched: secMatches.length > 0, score: primaryMatches.length + secMatches.length };
    case WI_LOGIC.NOT_ALL:
      return { matched: secMatches.length < totalSec, score: primaryMatches.length };
    case WI_LOGIC.NOT_ANY:
      return { matched: secMatches.length === 0, score: primaryMatches.length };
    case WI_LOGIC.AND_ALL:
      return { matched: secMatches.length === totalSec, score: primaryMatches.length + secMatches.length };
    default:
      return { matched: secMatches.length > 0, score: primaryMatches.length + secMatches.length };
  }
}

function passesCharacterFilter(entry: DecoratedEntry, card?: TavernCardV2OrV3): boolean {
  const filter = entry.characterFilter;
  if (!filter) return true;
  const names = filter.names ?? [];
  const tags = filter.tags ?? [];
  if (names.length === 0 && tags.length === 0) return true;

  const cardName = card?.data.name ?? '';
  const cardTags = card?.data.tags ?? [];
  const matched = names.includes(cardName) || tags.some((t) => cardTags.includes(t));
  return filter.isExclude ? !matched : matched;
}

export function evaluateWorldInfo(input: WorldInfoEvaluationInput): WorldInfoEvaluationResult {
  const { settings, macroCtx, messages, maxContext, generationType, card, isDryRun = false } = input;
  const sortedEntries = collectSortedEntries(input);

  // Clone timed effects state so dryRun never mutates durable metadata
  const timedState: TimedWorldInfoState = {
    sticky: structuredClone(input.timedState?.sticky ?? {}),
    cooldown: structuredClone(input.timedState?.cooldown ?? {}),
  };

  const chatLen = messages.length;

  // Rollback cleanup: drop non-protected timed effects created at or after current chat length
  for (const map of [timedState.sticky, timedState.cooldown]) {
    for (const [k, eff] of Object.entries(map)) {
      if (!eff.protected && chatLen <= eff.start) {
        delete map[k];
      } else if (chatLen >= eff.end) {
        delete map[k];
      }
    }
  }

  const timedKey = (e: DecoratedEntry) => `${e.world}.${e.uid}`;
  const isEntrySticky = (e: DecoratedEntry): boolean => {
    const eff = timedState.sticky[timedKey(e)];
    return Boolean(eff && chatLen > eff.start && chatLen < eff.end);
  };
  const isEntryCooldown = (e: DecoratedEntry): boolean => {
    const eff = timedState.cooldown[timedKey(e)];
    return Boolean(eff && chatLen > eff.start && chatLen < eff.end);
  };
  const isEntryDelay = (e: DecoratedEntry): boolean => {
    return typeof e.delay === 'number' && e.delay > 0 && chatLen < e.delay;
  };

  // Build reversed scan depth buffer (index 0 = newest message)
  const depthBuffer = messages
    .filter((m) => !m.is_system)
    .map((m) => (settings.includeNames && m.name ? `${m.name}: ${m.mes}` : m.mes))
    .reverse();

  const recurseBuffer: string[] = [];
  let skew = 0;

  const getHaystack = (entry: DecoratedEntry, scanState: number): string => {
    const depth = entry.scanDepth ?? (settings.depth + skew);
    const sliced = depth > 0 ? depthBuffer.slice(0, depth) : [];
    const parts: string[] = ['\x01', ...sliced];

    if (entry.matchPersonaDescription && input.personaDescription) parts.push(input.personaDescription);
    if (entry.matchCharacterDescription && card?.data.description) parts.push(card.data.description);
    if (entry.matchCharacterPersonality && card?.data.personality) parts.push(card.data.personality);
    if (entry.matchCharacterDepthPrompt && card?.data.extensions?.depth_prompt?.prompt) {
      parts.push(card.data.extensions.depth_prompt.prompt);
    }
    if (entry.matchScenario && card?.data.scenario) parts.push(card.data.scenario);
    if (entry.matchCreatorNotes && card?.data.creator_notes) parts.push(card.data.creator_notes);
    if (input.injectScanTexts?.length) parts.push(...input.injectScanTexts);
    if (scanState !== SCAN_STATE.MIN_ACTIVATIONS && recurseBuffer.length > 0) {
      parts.push(...recurseBuffer);
    }
    return parts.join('\n\x01');
  };

  // Token budget calculation
  let budget = Math.round((settings.budgetPercent * maxContext) / 100) || 1;
  if (settings.budgetCap > 0 && budget > settings.budgetCap) {
    budget = settings.budgetCap;
  }

  const activated = new Map<string, { entry: DecoratedEntry; reason: string; substituted: string; tokens: number }>();
  const activatedGroups = new Set<string>();
  const failedProbability = new Set<string>();

  // Gather numeric delayUntilRecursion levels
  const delayLevels = [
    ...new Set(
      sortedEntries
        .map((e) => (e.delayUntilRecursion === true ? 1 : typeof e.delayUntilRecursion === 'number' ? e.delayUntilRecursion : 0))
        .filter((n) => n > 0),
    ),
  ].sort((a, b) => a - b);

  let currentDelayLevel = 0;
  let scanState: number = SCAN_STATE.INITIAL;
  let stepCount = 0;
  let budgetOverflowed = false;
  let usedTokens = 0;

  while (scanState !== SCAN_STATE.NONE) {
    if (settings.maxRecursionSteps > 0 && stepCount >= settings.maxRecursionSteps) {
      break;
    }
    stepCount++;

    const candidates: Array<{ entry: DecoratedEntry; reason: string; score: number; sticky: boolean }> = [];

    for (const entry of sortedEntries) {
      const idKey = timedKey(entry);
      if (activated.has(idKey) || failedProbability.has(idKey)) continue;
      if (entry.disable) continue;
      if (entry.triggers.length > 0 && !entry.triggers.includes(generationType)) continue;
      if (!passesCharacterFilter(entry, card)) continue;
      if (isEntryDelay(entry)) continue;

      const sticky = isEntrySticky(entry);
      if (isEntryCooldown(entry) && !sticky) continue;

      const entryDelayLevel = entry.delayUntilRecursion === true
        ? 1
        : typeof entry.delayUntilRecursion === 'number'
          ? entry.delayUntilRecursion
          : 0;
      if (entryDelayLevel > 0) {
        if (scanState !== SCAN_STATE.RECURSION || currentDelayLevel < entryDelayLevel) continue;
      }

      if (scanState === SCAN_STATE.RECURSION && settings.recursive && entry.excludeRecursion) continue;

      if (entry.decorators.has('@@dont_activate')) continue;

      if (entry.decorators.has('@@activate')) {
        candidates.push({ entry, reason: '@@activate', score: 1, sticky });
        continue;
      }
      if (entry.constant) {
        candidates.push({ entry, reason: 'constant', score: 1, sticky });
        continue;
      }
      if (sticky) {
        candidates.push({ entry, reason: 'sticky', score: 1, sticky: true });
        continue;
      }

      const haystack = getHaystack(entry, scanState);
      const { matched, score } = evaluateEntryMatch(haystack, entry, settings, macroCtx);
      if (matched) {
        candidates.push({ entry, reason: scanState === SCAN_STATE.RECURSION ? 'recursion' : 'keyword', score, sticky: false });
      }
    }

    // Sticky entries sorted ahead of non-sticky while preserving order
    candidates.sort((a, b) => Number(b.sticky) - Number(a.sticky));

    // Resolve inclusion groups
    const filtered = filterByInclusionGroups(candidates, activatedGroups, settings);

    const newlyActivatedForRecursion: string[] = [];

    for (const cand of filtered) {
      const { entry, reason, sticky } = cand;
      const idKey = timedKey(entry);

      if (entry.useProbability && entry.probability < 100 && !sticky) {
        if (Math.random() * 100 > entry.probability) {
          failedProbability.add(idKey);
          continue;
        }
      }

      const substituted = evaluateMacros(entry.content, macroCtx);
      const tokens = estimateTokens(substituted);

      if (!entry.ignoreBudget && usedTokens + tokens > budget) {
        budgetOverflowed = true;
        continue;
      }

      if (!entry.ignoreBudget) usedTokens += tokens;
      activated.set(idKey, { entry, reason, substituted, tokens });

      if (entry.group) {
        for (const g of entry.group.split(/,\s*/).filter(Boolean)) {
          activatedGroups.add(g);
        }
      }

      if (!entry.preventRecursion && substituted.trim()) {
        newlyActivatedForRecursion.push(substituted);
      }

      // Register timed effects (when not dryRun)
      if (!isDryRun) {
        if (typeof entry.sticky === 'number' && entry.sticky > 0 && !sticky) {
          timedState.sticky[idKey] = {
            hash: entry.hash,
            start: chatLen,
            end: chatLen + entry.sticky,
          };
        }
        if (typeof entry.cooldown === 'number' && entry.cooldown > 0 && !sticky) {
          timedState.cooldown[idKey] = {
            hash: entry.hash,
            start: chatLen,
            end: chatLen + entry.cooldown,
          };
        }
      }
    }

    if (newlyActivatedForRecursion.length > 0) {
      recurseBuffer.push(...newlyActivatedForRecursion);
    }

    // Determine next scan state
    if (settings.recursive && !budgetOverflowed && newlyActivatedForRecursion.length > 0) {
      scanState = SCAN_STATE.RECURSION;
    } else if (
      settings.minActivations > 0 &&
      activated.size < settings.minActivations &&
      !budgetOverflowed &&
      skew < (settings.minActivationsDepthMax || depthBuffer.length)
    ) {
      skew++;
      scanState = SCAN_STATE.MIN_ACTIVATIONS;
    } else if (settings.recursive && !budgetOverflowed && delayLevels.length > 0) {
      currentDelayLevel = delayLevels.shift()!;
      scanState = SCAN_STATE.RECURSION;
    } else {
      scanState = SCAN_STATE.NONE;
    }
  }

  // Transition expiring sticky entries that also declare cooldown into protected cooldown
  if (!isDryRun) {
    for (const entry of sortedEntries) {
      const idKey = timedKey(entry);
      const stickyEff = timedState.sticky[idKey];
      if (stickyEff && chatLen + 1 >= stickyEff.end && typeof entry.cooldown === 'number' && entry.cooldown > 0) {
        timedState.cooldown[idKey] = {
          hash: entry.hash,
          start: stickyEff.end - 1,
          end: stickyEff.end - 1 + entry.cooldown,
          protected: true,
        };
      }
    }
  }

  // Final output assembly matching SillyTavern world-info.js:5203-5281
  const orderedActivated = [...activated.values()].sort((a, b) => sortDescByOrder(a.entry, b.entry));

  const beforeList: string[] = [];
  const afterList: string[] = [];
  const anTopList: string[] = [];
  const anBottomList: string[] = [];
  const emTopList: string[] = [];
  const emBottomList: string[] = [];
  const depthBuckets = new Map<string, { depth: number; role: PromptRole; order: number; parts: string[] }>();
  const outletBuckets = new Map<string, string[]>();
  const traces: WorldInfoActivationTrace[] = [];
  let regexAppliedCount = 0;

  for (const item of orderedActivated) {
    const { entry, reason, substituted, tokens } = item;
    const regexDepth = entry.position === WI_POSITION.atDepth ? entry.depth : null;
    const regResult = getRegexedString(
      substituted,
      REGEX_PLACEMENT.WORLD_INFO,
      input.regexScripts,
      macroCtx,
      { isMarkdown: false, isPrompt: true, depth: regexDepth },
    );
    regexAppliedCount += regResult.appliedCount;
    const text = regResult.text;
    if (!text) continue;

    traces.push({
      world: entry.world,
      uid: entry.uid,
      comment: entry.comment,
      position: entry.position,
      depth: entry.depth,
      role: entry.role,
      order: entry.order,
      reason,
      tokens,
      outletName: entry.outletName || undefined,
    });

    // SillyTavern uses `unshift` for before/after/AN/EM/atDepth (so higher `order` ends up later/closer to bottom)
    // and `push` for outlets.
    switch (entry.position) {
      case WI_POSITION.before:
        beforeList.unshift(text);
        break;
      case WI_POSITION.after:
        afterList.unshift(text);
        break;
      case WI_POSITION.ANTop:
        anTopList.unshift(text);
        break;
      case WI_POSITION.ANBottom:
        anBottomList.unshift(text);
        break;
      case WI_POSITION.EMTop:
        emTopList.unshift(text);
        break;
      case WI_POSITION.EMBottom:
        emBottomList.unshift(text);
        break;
      case WI_POSITION.atDepth: {
        const role = roleNumberToPromptRole(entry.role);
        const key = `${entry.depth}:${role}`;
        let bucket = depthBuckets.get(key);
        if (!bucket) {
          bucket = { depth: entry.depth, role, order: entry.order, parts: [] };
          depthBuckets.set(key, bucket);
        }
        bucket.parts.unshift(text);
        break;
      }
      case WI_POSITION.outlet: {
        if (entry.outletName) {
          const arr = outletBuckets.get(entry.outletName) ?? [];
          arr.push(text);
          outletBuckets.set(entry.outletName, arr);
        }
        break;
      }
      default:
        beforeList.unshift(text);
        break;
    }
  }

  const atDepth: WorldInfoDepthInjection[] = [...depthBuckets.values()].map((b) => ({
    depth: b.depth,
    role: b.role,
    order: b.order,
    content: b.parts.join('\n'),
  }));

  const outlets: Record<string, string> = {};
  for (const [k, arr] of outletBuckets.entries()) {
    outlets[k] = arr.join('\n');
  }

  return {
    before: beforeList.join('\n'),
    after: afterList.join('\n'),
    anTop: anTopList.join('\n'),
    anBottom: anBottomList.join('\n'),
    emTop: emTopList.join('\n'),
    emBottom: emBottomList.join('\n'),
    atDepth,
    outlets,
    traces,
    timedState,
    regexAppliedCount,
  };
}

function filterByInclusionGroups<T extends { entry: DecoratedEntry; score: number; sticky: boolean }>(
  candidates: T[],
  alreadyActivatedGroups: Set<string>,
  settings: WorldInfoSettings,
): T[] {
  const ungrouped: T[] = [];
  const grouped = new Map<string, T[]>();

  for (const c of candidates) {
    const groups = c.entry.group ? c.entry.group.split(/,\s*/).filter(Boolean) : [];
    if (groups.length === 0) {
      ungrouped.push(c);
      continue;
    }
    if (groups.some((g) => alreadyActivatedGroups.has(g))) continue;
    const primaryGroup = groups[0];
    const list = grouped.get(primaryGroup) ?? [];
    list.push(c);
    grouped.set(primaryGroup, list);
  }

  const winners: T[] = [...ungrouped];

  for (const groupMembers of grouped.values()) {
    let pool = groupMembers;

    // 1. Sticky beats non-sticky
    const stickies = pool.filter((c) => c.sticky);
    if (stickies.length > 0) pool = stickies;

    // 2. Group scoring
    if (settings.useGroupScoring || pool.some((c) => c.entry.useGroupScoring)) {
      const maxScore = Math.max(...pool.map((c) => c.score));
      pool = pool.filter((c) => c.score === maxScore);
    }

    // 3. groupOverride wins (ties broken by highest order)
    const overrides = pool.filter((c) => c.entry.groupOverride);
    if (overrides.length > 0) {
      overrides.sort((a, b) => sortDescByOrder(a.entry, b.entry));
      winners.push(overrides[0]);
      continue;
    }

    // 4. Weighted random selection
    const totalWeight = pool.reduce((sum, c) => sum + (c.entry.groupWeight ?? 100), 0);
    let roll = Math.random() * totalWeight;
    let picked = pool[0];
    for (const c of pool) {
      roll -= c.entry.groupWeight ?? 100;
      if (roll <= 0) {
        picked = c;
        break;
      }
    }
    if (picked) winners.push(picked);
  }

  return winners;
}
