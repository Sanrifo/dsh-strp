import type {
  CharacterDepthPrompt,
  RegexScriptData,
  TavernCardData,
  TavernCardV2OrV3,
  TavernHelperExtension,
} from '../../shared/types.js';
import { isPngBuffer, readCardJsonFromPng, writeCardJsonToPng } from './png-codec.js';

export interface ParsedCardImport {
  card: TavernCardV2OrV3;
  sourceFormat: 'png-ccv3' | 'png-chara' | 'json-v3' | 'json-v2' | 'json-v1' | 'json-gradio';
  avatarBuffer?: Buffer;
  embeddedRegexScripts: RegexScriptData[];
  embeddedTavernHelper?: TavernHelperExtension;
  hasCharacterBook: boolean;
}

function asString(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.map((v) => String(v));
}

function normalizeDepthPrompt(raw: unknown): CharacterDepthPrompt | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const roleRaw = obj.role;
  const role: 'system' | 'user' | 'assistant' =
    roleRaw === 'user' || roleRaw === 'assistant' || roleRaw === 'system'
      ? roleRaw
      : roleRaw === 1
        ? 'user'
        : roleRaw === 2
          ? 'assistant'
          : 'system';
  const depth = typeof obj.depth === 'number' && Number.isFinite(obj.depth) ? obj.depth : 4;
  return {
    prompt: asString(obj.prompt),
    depth,
    role,
  };
}

/**
 * Normalize V1 / V2 / V3 / Gradio JSON into canonical hybrid TavernCardV2OrV3
 * preserving all unknown `data.extensions` keys losslessly.
 */
export function normalizeCardObject(rawInput: unknown): {
  card: TavernCardV2OrV3;
  detected: 'json-v3' | 'json-v2' | 'json-v1' | 'json-gradio';
} {
  if (!rawInput || typeof rawInput !== 'object') {
    throw new Error('Character card JSON must be an object');
  }
  const raw = rawInput as Record<string, unknown>;

  // V2 / V3 format
  if (typeof raw.spec === 'string' && raw.data && typeof raw.data === 'object') {
    const isV3 = raw.spec === 'chara_card_v3';
    const d = raw.data as Record<string, unknown>;
    const rawExt = (d.extensions && typeof d.extensions === 'object'
      ? { ...(d.extensions as Record<string, unknown>) }
      : {}) as TavernCardData['extensions'];

    if (rawExt.depth_prompt !== undefined) {
      rawExt.depth_prompt = normalizeDepthPrompt(rawExt.depth_prompt);
    }

    const data: TavernCardData = {
      name: asString(d.name ?? raw.name, 'Unnamed Character'),
      description: asString(d.description ?? raw.description),
      personality: asString(d.personality ?? raw.personality),
      scenario: asString(d.scenario ?? raw.scenario),
      first_mes: asString(d.first_mes ?? raw.first_mes),
      mes_example: asString(d.mes_example ?? raw.mes_example),
      creator_notes: asString(d.creator_notes ?? raw.creatorcomment),
      system_prompt: asString(d.system_prompt),
      post_history_instructions: asString(d.post_history_instructions),
      alternate_greetings: asStringArray(d.alternate_greetings),
      group_only_greetings: d.group_only_greetings !== undefined ? asStringArray(d.group_only_greetings) : undefined,
      tags: asStringArray(d.tags ?? raw.tags),
      creator: asString(d.creator),
      character_version: asString(d.character_version),
      character_book: d.character_book && typeof d.character_book === 'object'
        ? (d.character_book as TavernCardData['character_book'])
        : undefined,
      assets: Array.isArray(d.assets) ? (d.assets as TavernCardData['assets']) : undefined,
      extensions: rawExt,
    };

    const card: TavernCardV2OrV3 = {
      spec: isV3 ? 'chara_card_v3' : 'chara_card_v2',
      spec_version: asString(raw.spec_version, isV3 ? '3.0' : '2.0'),
      name: data.name,
      description: data.description,
      personality: data.personality,
      scenario: data.scenario,
      first_mes: data.first_mes,
      mes_example: data.mes_example,
      creatorcomment: data.creator_notes,
      tags: [...data.tags],
      talkativeness: rawExt.talkativeness ?? (raw.talkativeness as number | string | undefined),
      fav: typeof rawExt.fav === 'boolean' ? rawExt.fav : Boolean(raw.fav),
      avatar: asString(raw.avatar) || undefined,
      create_date: asString(raw.create_date) || undefined,
      data,
    };

    return { card, detected: isV3 ? 'json-v3' : 'json-v2' };
  }

  // Gradio / Pygmalion notepad format
  if (typeof raw.char_name === 'string') {
    const name = asString(raw.char_name, 'Unnamed Character');
    const description = asString(raw.char_persona);
    const scenario = asString(raw.world_scenario);
    const first_mes = asString(raw.char_greeting);
    const mes_example = asString(raw.example_dialogue);
    return {
      detected: 'json-gradio',
      card: {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        name,
        description,
        personality: '',
        scenario,
        first_mes,
        mes_example,
        tags: [],
        data: {
          name,
          description,
          personality: '',
          scenario,
          first_mes,
          mes_example,
          creator_notes: '',
          system_prompt: '',
          post_history_instructions: '',
          alternate_greetings: [],
          tags: [],
          creator: '',
          character_version: '',
          extensions: {},
        },
      },
    };
  }

  // V1 format
  if (typeof raw.name === 'string') {
    const name = asString(raw.name, 'Unnamed Character');
    const description = asString(raw.description);
    const personality = asString(raw.personality);
    const scenario = asString(raw.scenario);
    const first_mes = asString(raw.first_mes);
    const mes_example = asString(raw.mes_example);
    const tags = asStringArray(raw.tags);
    const creator_notes = asString(raw.creatorcomment);
    return {
      detected: 'json-v1',
      card: {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        name,
        description,
        personality,
        scenario,
        first_mes,
        mes_example,
        creatorcomment: creator_notes,
        tags,
        data: {
          name,
          description,
          personality,
          scenario,
          first_mes,
          mes_example,
          creator_notes,
          system_prompt: '',
          post_history_instructions: '',
          alternate_greetings: [],
          tags,
          creator: '',
          character_version: '',
          extensions: {},
        },
      },
    };
  }

  throw new Error('Unrecognized character card format');
}

export function parseCharacterCardBuffer(buf: Buffer, filename?: string): ParsedCardImport {
  if (isPngBuffer(buf)) {
    const { json, sourceChunk } = readCardJsonFromPng(buf);
    const parsed = JSON.parse(json);
    const { card } = normalizeCardObject(parsed);
    return buildImportResult(card, sourceChunk === 'ccv3' ? 'png-ccv3' : 'png-chara', buf);
  }

  // JSON fallback
  const text = buf.toString('utf8').trim();
  if (!text.startsWith('{')) {
    throw new Error(`Unsupported character card file "${filename ?? 'unknown'}": expected PNG or JSON`);
  }
  const parsed = JSON.parse(text);
  const { card, detected } = normalizeCardObject(parsed);
  return buildImportResult(card, detected);
}

function buildImportResult(
  card: TavernCardV2OrV3,
  sourceFormat: ParsedCardImport['sourceFormat'],
  avatarBuffer?: Buffer,
): ParsedCardImport {
  const ext = card.data.extensions ?? {};
  const embeddedRegexScripts = Array.isArray(ext.regex_scripts) ? ext.regex_scripts : [];
  const embeddedTavernHelper = extractTavernHelperFromExtension(ext.tavern_helper);
  const cb = card.data.character_book;
  const hasCharacterBook = Boolean(
    cb && (Array.isArray(cb.entries) ? cb.entries.length > 0 : Object.keys(cb.entries ?? {}).length > 0),
  );
  return {
    card,
    sourceFormat,
    avatarBuffer,
    embeddedRegexScripts,
    embeddedTavernHelper,
    hasCharacterBook,
  };
}

/**
 * TavernHelper stores extension data either as `{ scripts: [...], variables: {...} }`
 * OR as legacy tuple array `[["scripts", [...]], ["variables", {...}]]`.
 */
export function extractTavernHelperFromExtension(raw: unknown): TavernHelperExtension | undefined {
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    const obj: TavernHelperExtension = {};
    for (const item of raw) {
      if (Array.isArray(item) && typeof item[0] === 'string') {
        obj[item[0]] = item[1];
      }
    }
    return obj;
  }
  if (typeof raw === 'object') {
    return raw as TavernHelperExtension;
  }
  return undefined;
}

export function exportCardToPng(card: TavernCardV2OrV3, avatarPng: Buffer): Buffer {
  const clean: Record<string, unknown> = structuredClone(card) as unknown as Record<string, unknown>;
  delete clean.chat;
  clean.fav = false;
  return writeCardJsonToPng(avatarPng, clean);
}

/**
 * Reserved URI resolver hook for future CHARX `embeded://` / `embedded://` / `__asset:` assets.
 */
export function resolveCardAssetUri(cardId: string, uri: string): string {
  for (const prefix of ['embeded://', 'embedded://', '__asset:']) {
    if (uri.startsWith(prefix)) {
      const rel = uri.slice(prefix.length).replace(/^\/+/, '');
      return `/sillytavern/api/cards/${encodeURIComponent(cardId)}/assets/${rel}`;
    }
  }
  return uri;
}
