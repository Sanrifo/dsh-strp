import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  createDefaultContinueQuickPrompts,
  EXTENSION_PROMPT_TYPE,
  PERSONA_POSITION,
  type AppSettings,
  type CharacterRecord,
  type ChatDocument,
  type ChatSummary,
  type ContinueQuickPrompt,
  type LlmChannelProfile,
  type PersonaRecord,
  type PresetRecord,
  type RegexScriptData,
  type TrustState,
  type WorldInfoBook,
} from '../shared/types.js';
import { parseJsonlToChat, serializeChatToJsonl } from '../core/chat/jsonl.js';
import { createDefaultPreset } from '../core/preset/parser.js';
import { DEFAULT_WI_SETTINGS } from '../core/worldinfo/engine.js';

export function resolveDataDir(overrideDir?: string): string {
  if (overrideDir) return resolve(overrideDir);
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(dshHome, 'sillytavern');
}

export function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error(`Invalid resource identifier: ${raw}`);
  }
  return cleaned;
}

function atomicWriteFile(filePath: string, data: string | Buffer): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, filePath);
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export const DEFAULT_PERSONA: PersonaRecord = {
  id: 'default-user',
  name: 'User',
  title: '默认玩家人设',
  description: '',
  position: PERSONA_POSITION.IN_PROMPT,
  depth: 2,
  role: 0,
};

export function createDefaultSettings(): AppSettings {
  return {
    activePersonaId: DEFAULT_PERSONA.id,
    activePresetId: 'default-preset',
    postProcessingOverride: 'preset',
    enableEjs: true,
    worldInfo: { ...DEFAULT_WI_SETTINGS },
    authorsNote: {
      prompt: '',
      depth: 4,
      interval: 1,
      position: EXTENSION_PROMPT_TYPE.IN_CHAT,
      role: 0,
      allowWIScan: false,
    },
    globalScripts: [],
    continueQuickPrompts: createDefaultContinueQuickPrompts(),
  };
}

export class TavernStorage {
  public readonly rootDir: string;

  constructor(rootDir?: string) {
    this.rootDir = resolveDataDir(rootDir);
    this.ensureInitialized();
  }

  private dir(...parts: string[]): string {
    return join(this.rootDir, ...parts);
  }

  private ensureInitialized(): void {
    for (const sub of ['cards', 'presets', 'worldbooks', 'regex', 'personas', 'chats', 'channels', 'state']) {
      mkdirSync(this.dir(sub), { recursive: true });
    }
    // Seed default preset if none exists
    const defaultPresetPath = this.dir('presets', 'default-preset.json');
    if (!existsSync(defaultPresetPath) && this.listPresets().length === 0) {
      const rec: PresetRecord = {
        id: 'default-preset',
        name: 'Default (SillyTavern)',
        preset: createDefaultPreset(),
        updatedAt: new Date().toISOString(),
      };
      this.savePreset(rec);
    }
    // Seed default persona if none exists
    const personasPath = this.dir('personas', 'personas.json');
    if (!existsSync(personasPath)) {
      atomicWriteFile(personasPath, JSON.stringify([DEFAULT_PERSONA], null, 2));
    }
  }

  // --- Settings ---
  getSettings(): AppSettings {
    const defaults = createDefaultSettings();
    const stored = readJsonSafe<Partial<AppSettings>>(this.dir('state', 'settings.json'), {});
    return {
      ...defaults,
      ...stored,
      worldInfo: { ...defaults.worldInfo, ...(stored.worldInfo ?? {}) },
      authorsNote: { ...defaults.authorsNote, ...(stored.authorsNote ?? {}) },
      globalScripts: Array.isArray(stored.globalScripts) ? stored.globalScripts : [],
      continueQuickPrompts: Array.isArray(stored.continueQuickPrompts)
        ? stored.continueQuickPrompts.filter(
            (q): q is ContinueQuickPrompt =>
              Boolean(
                q &&
                  typeof q === 'object' &&
                  typeof q.id === 'string' &&
                  typeof q.label === 'string' &&
                  typeof q.content === 'string',
              ),
          )
        : createDefaultContinueQuickPrompts(),
    };
  }

  saveSettings(next: AppSettings): AppSettings {
    atomicWriteFile(this.dir('state', 'settings.json'), JSON.stringify(next, null, 2));
    return next;
  }

  // --- Trust State ---
  getTrustState(): TrustState {
    const raw = readJsonSafe<Partial<TrustState>>(this.dir('state', 'trust.json'), {});
    return {
      trustedCards: raw.trustedCards ?? {},
      trustedPresets: raw.trustedPresets ?? {},
    };
  }

  saveTrustState(state: TrustState): TrustState {
    atomicWriteFile(this.dir('state', 'trust.json'), JSON.stringify(state, null, 2));
    return state;
  }

  // --- Global Variables ---
  getGlobalVariables(): Record<string, unknown> {
    return readJsonSafe<Record<string, unknown>>(this.dir('state', 'global-vars.json'), {});
  }

  saveGlobalVariables(vars: Record<string, unknown>): Record<string, unknown> {
    atomicWriteFile(this.dir('state', 'global-vars.json'), JSON.stringify(vars, null, 2));
    return vars;
  }

  // --- Personas ---
  listPersonas(): PersonaRecord[] {
    const list = readJsonSafe<PersonaRecord[]>(this.dir('personas', 'personas.json'), [DEFAULT_PERSONA]);
    return list.length > 0 ? list : [DEFAULT_PERSONA];
  }

  savePersonas(personas: PersonaRecord[]): PersonaRecord[] {
    const list = personas.length > 0 ? personas : [DEFAULT_PERSONA];
    atomicWriteFile(this.dir('personas', 'personas.json'), JSON.stringify(list, null, 2));
    return list;
  }

  // --- Global Regex ---
  getGlobalRegex(): RegexScriptData[] {
    return readJsonSafe<RegexScriptData[]>(this.dir('regex', 'global.json'), []);
  }

  saveGlobalRegex(scripts: RegexScriptData[]): RegexScriptData[] {
    atomicWriteFile(this.dir('regex', 'global.json'), JSON.stringify(scripts, null, 2));
    return scripts;
  }

  // --- Custom Channels ---
  listCustomChannels(): LlmChannelProfile[] {
    return readJsonSafe<LlmChannelProfile[]>(this.dir('channels', 'profiles.json'), []);
  }

  saveCustomChannels(profiles: LlmChannelProfile[]): LlmChannelProfile[] {
    atomicWriteFile(this.dir('channels', 'profiles.json'), JSON.stringify(profiles, null, 2));
    return profiles;
  }

  // --- Character Cards ---
  listCards(): CharacterRecord[] {
    const cardsRoot = this.dir('cards');
    if (!existsSync(cardsRoot)) return [];
    const results: CharacterRecord[] = [];
    for (const ent of readdirSync(cardsRoot, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const metaPath = join(cardsRoot, ent.name, 'card.json');
      if (!existsSync(metaPath)) continue;
      try {
        results.push(JSON.parse(readFileSync(metaPath, 'utf8')) as CharacterRecord);
      } catch {
        // skip corrupted entry
      }
    }
    return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getCard(cardId: string): CharacterRecord | undefined {
    const safeId = sanitizeId(cardId);
    const metaPath = this.dir('cards', safeId, 'card.json');
    if (!existsSync(metaPath)) return undefined;
    return readJsonSafe<CharacterRecord | undefined>(metaPath, undefined);
  }

  saveCard(record: CharacterRecord, avatarBuffer?: Buffer): CharacterRecord {
    const safeId = sanitizeId(record.id);
    const folder = this.dir('cards', safeId);
    mkdirSync(folder, { recursive: true });
    if (avatarBuffer) {
      atomicWriteFile(join(folder, 'avatar.png'), avatarBuffer);
      record.avatarFile = 'avatar.png';
    }
    record.updatedAt = new Date().toISOString();
    atomicWriteFile(join(folder, 'card.json'), JSON.stringify(record, null, 2));
    return record;
  }

  getCardAvatar(cardId: string): Buffer | undefined {
    const safeId = sanitizeId(cardId);
    const avatarPath = this.dir('cards', safeId, 'avatar.png');
    if (!existsSync(avatarPath)) return undefined;
    return readFileSync(avatarPath);
  }

  deleteCard(cardId: string): boolean {
    const safeId = sanitizeId(cardId);
    const folder = this.dir('cards', safeId);
    if (!existsSync(folder)) return false;
    rmSync(folder, { recursive: true, force: true });
    return true;
  }

  // --- Presets ---
  listPresets(): PresetRecord[] {
    const root = this.dir('presets');
    if (!existsSync(root)) return [];
    const out: PresetRecord[] = [];
    for (const f of readdirSync(root)) {
      if (!f.endsWith('.json')) continue;
      try {
        out.push(JSON.parse(readFileSync(join(root, f), 'utf8')) as PresetRecord);
      } catch {
        // skip
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getPreset(presetId: string): PresetRecord | undefined {
    const safeId = sanitizeId(presetId);
    return readJsonSafe<PresetRecord | undefined>(this.dir('presets', `${safeId}.json`), undefined);
  }

  savePreset(record: PresetRecord): PresetRecord {
    const safeId = sanitizeId(record.id);
    record.updatedAt = new Date().toISOString();
    atomicWriteFile(this.dir('presets', `${safeId}.json`), JSON.stringify(record, null, 2));
    return record;
  }

  deletePreset(presetId: string): boolean {
    const safeId = sanitizeId(presetId);
    const p = this.dir('presets', `${safeId}.json`);
    if (!existsSync(p)) return false;
    rmSync(p, { force: true });
    return true;
  }

  // --- Worldbooks ---
  listWorldbooks(): WorldInfoBook[] {
    const root = this.dir('worldbooks');
    if (!existsSync(root)) return [];
    const out: WorldInfoBook[] = [];
    for (const f of readdirSync(root)) {
      if (!f.endsWith('.json')) continue;
      try {
        out.push(JSON.parse(readFileSync(join(root, f), 'utf8')) as WorldInfoBook);
      } catch {
        // skip
      }
    }
    return out.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  }

  getWorldbook(wbId: string): WorldInfoBook | undefined {
    const safeId = sanitizeId(wbId);
    return readJsonSafe<WorldInfoBook | undefined>(this.dir('worldbooks', `${safeId}.json`), undefined);
  }

  saveWorldbook(book: WorldInfoBook): WorldInfoBook {
    const safeId = sanitizeId(book.id);
    book.updatedAt = new Date().toISOString();
    atomicWriteFile(this.dir('worldbooks', `${safeId}.json`), JSON.stringify(book, null, 2));
    return book;
  }

  deleteWorldbook(wbId: string): boolean {
    const safeId = sanitizeId(wbId);
    const p = this.dir('worldbooks', `${safeId}.json`);
    if (!existsSync(p)) return false;
    rmSync(p, { force: true });
    return true;
  }

  // --- Chats (.jsonl) ---
  listChats(cardId: string): ChatSummary[] {
    const safeCard = sanitizeId(cardId);
    const folder = this.dir('chats', safeCard);
    if (!existsSync(folder)) return [];
    const out: ChatSummary[] = [];
    for (const f of readdirSync(folder)) {
      if (!f.endsWith('.jsonl')) continue;
      const chatId = f.slice(0, -6);
      try {
        const doc = this.getChat(safeCard, chatId);
        if (!doc) continue;
        const last = doc.messages.at(-1);
        out.push({
          id: doc.id,
          cardId: doc.cardId,
          title: doc.title,
          messageCount: doc.messages.length,
          lastMessagePreview: (last?.mes ?? '').slice(0, 120),
          updatedAt: doc.updatedAt,
          mainChat: doc.header.chat_metadata.main_chat,
        });
      } catch {
        // skip
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getChat(cardId: string, chatId: string): ChatDocument | undefined {
    const safeCard = sanitizeId(cardId);
    const safeChat = sanitizeId(chatId);
    const file = this.dir('chats', safeCard, `${safeChat}.jsonl`);
    if (!existsSync(file)) return undefined;
    const raw = readFileSync(file, 'utf8');
    const card = this.getCard(safeCard);
    return parseJsonlToChat(raw, safeCard, safeChat, card?.name ?? 'Character');
  }

  saveChat(doc: ChatDocument): ChatDocument {
    const safeCard = sanitizeId(doc.cardId);
    const safeChat = sanitizeId(doc.id);
    doc.updatedAt = new Date().toISOString();
    const jsonl = serializeChatToJsonl(doc);
    atomicWriteFile(this.dir('chats', safeCard, `${safeChat}.jsonl`), jsonl);
    return doc;
  }

  deleteChat(cardId: string, chatId: string): boolean {
    const safeCard = sanitizeId(cardId);
    const safeChat = sanitizeId(chatId);
    const file = this.dir('chats', safeCard, `${safeChat}.jsonl`);
    if (!existsSync(file)) return false;
    rmSync(file, { force: true });
    return true;
  }
}
