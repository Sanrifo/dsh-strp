import {
  WI_LOGIC,
  WI_POSITION,
  WI_ROLE,
  type CharacterBook,
  type CharacterBookEntry,
  type WorldInfoBook,
  type WorldInfoEntry,
} from '../../shared/types.js';

function toStrArr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x)).filter((s) => s.length > 0);
  if (typeof v === 'string' && v.trim()) {
    return v.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function toNullableNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isNaN(n) ? null : n;
}

function toNullableBool(v: unknown): boolean | null {
  if (v === null || v === undefined) return null;
  return Boolean(v);
}

export function createDefaultWorldInfoEntry(uid: number): WorldInfoEntry {
  return {
    uid,
    key: [],
    keysecondary: [],
    comment: '',
    content: '',
    constant: false,
    vectorized: false,
    selective: true,
    selectiveLogic: WI_LOGIC.AND_ANY,
    addMemo: false,
    order: 100,
    position: WI_POSITION.before,
    disable: false,
    ignoreBudget: false,
    excludeRecursion: false,
    preventRecursion: false,
    delayUntilRecursion: 0,
    matchPersonaDescription: false,
    matchCharacterDescription: false,
    matchCharacterPersonality: false,
    matchCharacterDepthPrompt: false,
    matchScenario: false,
    matchCreatorNotes: false,
    probability: 100,
    useProbability: true,
    depth: 4,
    role: WI_ROLE.SYSTEM,
    outletName: '',
    group: '',
    groupOverride: false,
    groupWeight: 100,
    scanDepth: null,
    caseSensitive: null,
    matchWholeWords: null,
    useGroupScoring: null,
    automationId: '',
    sticky: null,
    cooldown: null,
    delay: null,
    triggers: [],
  };
}

/**
 * Convert CCv2/CCv3 `character_book` into SillyTavern standalone WorldInfoBook.
 * Mirrors `SillyTavern/public/scripts/world-info.js#convertCharacterBook`.
 */
export function convertCharacterBook(
  characterBook: CharacterBook,
  id: string,
  fallbackName = 'Embedded Lorebook',
): WorldInfoBook {
  const rawEntries: CharacterBookEntry[] = Array.isArray(characterBook.entries)
    ? characterBook.entries
    : Object.values(characterBook.entries ?? {});

  const entries: Record<string, WorldInfoEntry> = {};

  rawEntries.forEach((raw, idx) => {
    const uid = typeof raw.id === 'number' && Number.isFinite(raw.id) ? raw.id : idx;
    const ext = (raw.extensions && typeof raw.extensions === 'object' ? raw.extensions : {}) as Record<string, unknown>;

    let position: number;
    if (typeof ext.position === 'number' && Number.isFinite(ext.position)) {
      position = ext.position;
    } else if (typeof raw.position === 'number' && Number.isFinite(raw.position)) {
      position = raw.position;
    } else if (raw.position === 'after_char') {
      position = WI_POSITION.after;
    } else {
      position = WI_POSITION.before;
    }

    const entry: WorldInfoEntry = {
      ...createDefaultWorldInfoEntry(uid),
      uid,
      key: toStrArr(raw.keys),
      keysecondary: toStrArr(raw.secondary_keys),
      comment: String(raw.comment ?? raw.name ?? ''),
      content: String(raw.content ?? ''),
      constant: Boolean(raw.constant ?? false),
      vectorized: Boolean(ext.vectorized ?? false),
      selective: raw.selective !== undefined ? Boolean(raw.selective) : true,
      selectiveLogic: typeof ext.selectiveLogic === 'number' ? ext.selectiveLogic : WI_LOGIC.AND_ANY,
      addMemo: Boolean(raw.comment || raw.name),
      order: typeof raw.insertion_order === 'number'
        ? raw.insertion_order
        : typeof raw.priority === 'number'
          ? raw.priority
          : 100,
      position,
      disable: raw.enabled === undefined ? false : !raw.enabled,
      ignoreBudget: Boolean(ext.ignore_budget ?? false),
      excludeRecursion: Boolean(ext.exclude_recursion ?? false),
      preventRecursion: Boolean(ext.prevent_recursion ?? false),
      delayUntilRecursion: (ext.delay_until_recursion as number | boolean) ?? 0,
      matchPersonaDescription: Boolean(ext.match_persona_description ?? false),
      matchCharacterDescription: Boolean(ext.match_character_description ?? false),
      matchCharacterPersonality: Boolean(ext.match_character_personality ?? false),
      matchCharacterDepthPrompt: Boolean(ext.match_character_depth_prompt ?? false),
      matchScenario: Boolean(ext.match_scenario ?? false),
      matchCreatorNotes: Boolean(ext.match_creator_notes ?? false),
      probability: typeof ext.probability === 'number' ? ext.probability : 100,
      useProbability: ext.useProbability !== undefined ? Boolean(ext.useProbability) : true,
      depth: typeof ext.depth === 'number' ? ext.depth : 4,
      role: typeof ext.role === 'number' ? ext.role : WI_ROLE.SYSTEM,
      outletName: String(ext.outlet_name ?? ''),
      group: String(ext.group ?? ''),
      groupOverride: Boolean(ext.group_override ?? false),
      groupWeight: typeof ext.group_weight === 'number' ? ext.group_weight : 100,
      scanDepth: toNullableNumber(ext.scan_depth),
      caseSensitive: toNullableBool(ext.case_sensitive ?? raw.case_sensitive),
      matchWholeWords: toNullableBool(ext.match_whole_words),
      useGroupScoring: toNullableBool(ext.use_group_scoring),
      automationId: String(ext.automation_id ?? ''),
      sticky: toNullableNumber(ext.sticky),
      cooldown: toNullableNumber(ext.cooldown),
      delay: toNullableNumber(ext.delay),
      triggers: Array.isArray(ext.triggers) ? ext.triggers.map(String) : [],
      displayIndex: typeof ext.display_index === 'number' ? ext.display_index : idx,
      extensions: ext,
    };

    entries[String(uid)] = entry;
  });

  return {
    id,
    name: characterBook.name?.trim() || fallbackName,
    entries,
    originalData: {
      name: characterBook.name,
      description: characterBook.description,
      scan_depth: characterBook.scan_depth,
      token_budget: characterBook.token_budget,
      recursive_scanning: characterBook.recursive_scanning,
      extensions: characterBook.extensions ?? {},
    },
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Convert standalone WorldInfoBook back to CCv2/CCv3 `character_book`.
 */
export function convertWorldInfoToCharacterBook(book: WorldInfoBook): CharacterBook {
  const entries: CharacterBookEntry[] = Object.values(book.entries).map((e, idx) => ({
    id: e.uid ?? idx,
    keys: [...e.key],
    secondary_keys: [...e.keysecondary],
    comment: e.comment,
    content: e.content,
    constant: e.constant,
    selective: e.selective,
    insertion_order: e.order,
    enabled: !e.disable,
    position: e.position === WI_POSITION.before ? 'before_char' : 'after_char',
    use_regex: true,
    extensions: {
      ...(e.extensions ?? {}),
      position: e.position,
      exclude_recursion: e.excludeRecursion,
      display_index: e.displayIndex ?? idx,
      probability: e.probability,
      useProbability: e.useProbability,
      depth: e.depth,
      selectiveLogic: e.selectiveLogic,
      group: e.group,
      group_override: e.groupOverride,
      group_weight: e.groupWeight,
      prevent_recursion: e.preventRecursion,
      delay_until_recursion: e.delayUntilRecursion,
      scan_depth: e.scanDepth,
      match_whole_words: e.matchWholeWords,
      use_group_scoring: e.useGroupScoring,
      case_sensitive: e.caseSensitive,
      automation_id: e.automationId,
      role: e.role,
      vectorized: e.vectorized,
      sticky: e.sticky ?? 0,
      cooldown: e.cooldown ?? 0,
      delay: e.delay ?? 0,
      match_persona_description: e.matchPersonaDescription,
      match_character_description: e.matchCharacterDescription,
      match_character_personality: e.matchCharacterPersonality,
      match_character_depth_prompt: e.matchCharacterDepthPrompt,
      match_scenario: e.matchScenario,
      match_creator_notes: e.matchCreatorNotes,
      triggers: e.triggers,
      ignore_budget: e.ignoreBudget,
      outlet_name: e.outletName,
    },
  }));

  return {
    name: book.name,
    ...(book.originalData ?? {}),
    entries,
  };
}

/**
 * Parse standalone World Info JSON (either `{ entries: { "0": ... } }` or CCv3 `character_book` format).
 */
export function parseWorldInfoJson(rawInput: unknown, id: string, fallbackName = 'Imported Worldbook'): WorldInfoBook {
  if (!rawInput || typeof rawInput !== 'object') {
    throw new Error('World Info JSON must be an object');
  }
  const raw = rawInput as Record<string, unknown>;

  // If `entries` is an array, treat as character_book
  if (Array.isArray(raw.entries)) {
    return convertCharacterBook(raw as unknown as CharacterBook, id, fallbackName);
  }

  // Standard ST World Info `{ entries: Record<string, entry> }`
  const rawEntriesMap = (raw.entries && typeof raw.entries === 'object'
    ? raw.entries
    : raw) as Record<string, unknown>;

  const entries: Record<string, WorldInfoEntry> = {};
  let fallbackUid = 0;

  for (const [key, val] of Object.entries(rawEntriesMap)) {
    if (!val || typeof val !== 'object') continue;
    const e = val as Record<string, unknown>;
    const uid = typeof e.uid === 'number'
      ? e.uid
      : typeof e.id === 'number'
        ? e.id
        : Number.isFinite(Number(key))
          ? Number(key)
          : fallbackUid++;

    // Detect CCv3-like entry inside object map (`keys` instead of `key`)
    if (Array.isArray(e.keys) && !Array.isArray(e.key)) {
      const converted = convertCharacterBook(
        { entries: [e as unknown as CharacterBookEntry] },
        id,
        fallbackName,
      );
      const first = Object.values(converted.entries)[0];
      if (first) {
        first.uid = uid;
        entries[String(uid)] = first;
      }
      continue;
    }

    entries[String(uid)] = {
      ...createDefaultWorldInfoEntry(uid),
      uid,
      key: toStrArr(e.key),
      keysecondary: toStrArr(e.keysecondary),
      comment: String(e.comment ?? ''),
      content: String(e.content ?? ''),
      constant: Boolean(e.constant ?? false),
      vectorized: Boolean(e.vectorized ?? false),
      selective: e.selective !== undefined ? Boolean(e.selective) : true,
      selectiveLogic: typeof e.selectiveLogic === 'number' ? e.selectiveLogic : WI_LOGIC.AND_ANY,
      addMemo: Boolean(e.addMemo ?? false),
      order: typeof e.order === 'number' ? e.order : 100,
      position: typeof e.position === 'number' ? e.position : WI_POSITION.before,
      disable: Boolean(e.disable ?? false),
      ignoreBudget: Boolean(e.ignoreBudget ?? false),
      excludeRecursion: Boolean(e.excludeRecursion ?? false),
      preventRecursion: Boolean(e.preventRecursion ?? false),
      delayUntilRecursion: (e.delayUntilRecursion as number | boolean) ?? 0,
      matchPersonaDescription: Boolean(e.matchPersonaDescription ?? false),
      matchCharacterDescription: Boolean(e.matchCharacterDescription ?? false),
      matchCharacterPersonality: Boolean(e.matchCharacterPersonality ?? false),
      matchCharacterDepthPrompt: Boolean(e.matchCharacterDepthPrompt ?? false),
      matchScenario: Boolean(e.matchScenario ?? false),
      matchCreatorNotes: Boolean(e.matchCreatorNotes ?? false),
      probability: typeof e.probability === 'number' ? e.probability : 100,
      useProbability: e.useProbability !== undefined ? Boolean(e.useProbability) : true,
      depth: typeof e.depth === 'number' ? e.depth : 4,
      role: typeof e.role === 'number' ? e.role : WI_ROLE.SYSTEM,
      outletName: String(e.outletName ?? ''),
      group: String(e.group ?? ''),
      groupOverride: Boolean(e.groupOverride ?? false),
      groupWeight: typeof e.groupWeight === 'number' ? e.groupWeight : 100,
      scanDepth: toNullableNumber(e.scanDepth),
      caseSensitive: toNullableBool(e.caseSensitive),
      matchWholeWords: toNullableBool(e.matchWholeWords),
      useGroupScoring: toNullableBool(e.useGroupScoring),
      automationId: String(e.automationId ?? ''),
      sticky: toNullableNumber(e.sticky),
      cooldown: toNullableNumber(e.cooldown),
      delay: toNullableNumber(e.delay),
      triggers: Array.isArray(e.triggers) ? e.triggers.map(String) : [],
      characterFilter: e.characterFilter as WorldInfoEntry['characterFilter'],
      displayIndex: typeof e.displayIndex === 'number' ? e.displayIndex : undefined,
      extensions: e.extensions as Record<string, unknown> | undefined,
    };
  }

  return {
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : fallbackName,
    entries,
    originalData: raw.originalData as Record<string, unknown> | undefined,
    updatedAt: new Date().toISOString(),
  };
}
