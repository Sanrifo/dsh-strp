import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  INJECTION_POSITION,
  REGEX_PLACEMENT,
  type AppSettings,
  type BootstrapPayload,
  type CharacterRecord,
  type ChatDocument,
  type ChatMessage,
  type ChatSummary,
  type DynamicPromptInjection,
  type GenerationType,
  type LlmChannelProfile,
  type LlmChannelPublicDTO,
  type NormalizedMessage,
  type PersonaRecord,
  type PresetContinueSettingsPatch,
  type PresetPromptEntry,
  type PresetPromptUpdatePatch,
  type PresetRecord,
  type RegexScriptData,
  type StreamEvent,
  type WorldInfoBook,
} from '../shared/types.js';
import { exportCardToPng, parseCharacterCardBuffer } from '../core/card/parser.js';
import {
  createChatBranch,
  createNewChatFromCard,
  parseJsonlToChat,
  serializeChatToJsonl,
  switchMessageSwipe,
} from '../core/chat/jsonl.js';
import { evaluateMacros, type MacroContext } from '../core/macro/engine.js';
import { VariableStore } from '../core/macro/variables.js';
import { assembleGenerationPipeline } from '../core/pipeline/orchestrator.js';
import {
  createDefaultPreset,
  getPresetRegexScripts,
  parsePresetJson,
  resolveActivePromptOrder,
} from '../core/preset/parser.js';
import {
  collectOrderedRegexScripts,
  getRegexedString,
  normalizeRegexScript,
} from '../core/regex/engine.js';
import { convertCharacterBook, parseWorldInfoJson } from '../core/worldinfo/converter.js';
import {
  discoverDshChannels,
  toPublicChannelDTO,
  type DshHostServices,
} from '../llm/dsh-channels.js';
import { routeLlmStream, testChannelConnection } from '../llm/router.js';
import { TavernStorage } from './storage.js';

const MAX_BODY_BYTES = 32 * 1024 * 1024; // 32 MB for large PNG cards
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message });
}

async function readRawBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error(`Request body exceeded ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  const raw = await readRawBody(req);
  if (raw.length === 0) return {} as T;
  return JSON.parse(raw.toString('utf8')) as T;
}

interface MultipartPart {
  name: string;
  filename?: string;
  contentType?: string;
  data: Buffer;
}

function parseMultipart(raw: Buffer, contentType: string): MultipartPart[] {
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!match) throw new Error('Missing multipart boundary');
  const boundary = `--${match[1] ?? match[2]}`;
  const boundaryBuf = Buffer.from(boundary, 'latin1');
  const headerSep = Buffer.from('\r\n\r\n', 'latin1');

  const parts: MultipartPart[] = [];
  let pos = raw.indexOf(boundaryBuf);
  while (pos !== -1) {
    const start = pos + boundaryBuf.length;
    if (raw[start] === 0x2d && raw[start + 1] === 0x2d) break; // closing `--`
    const nextPos = raw.indexOf(boundaryBuf, start);
    if (nextPos === -1) break;

    let partStart = start;
    if (raw[partStart] === 0x0d && raw[partStart + 1] === 0x0a) partStart += 2;
    let partEnd = nextPos;
    if (raw[partEnd - 2] === 0x0d && raw[partEnd - 1] === 0x0a) partEnd -= 2;

    const sepIdx = raw.indexOf(headerSep, partStart);
    if (sepIdx !== -1 && sepIdx < partEnd) {
      const headerStr = raw.subarray(partStart, sepIdx).toString('utf8');
      const data = raw.subarray(sepIdx + 4, partEnd);
      const disp = headerStr.match(/content-disposition:[^\r\n]*/i)?.[0] ?? '';
      const name = disp.match(/name="([^"]+)"/i)?.[1] ?? 'file';
      const filename = disp.match(/filename="([^"]*)"/i)?.[1];
      const ct = headerStr.match(/content-type:\s*([^\r\n]+)/i)?.[1]?.trim();
      parts.push({ name, filename, contentType: ct, data });
    }
    pos = nextPos;
  }
  return parts;
}

export class TavernApiController {
  private activeStreams = new Map<string, AbortController>();

  constructor(
    public readonly storage: TavernStorage,
    public readonly services: DshHostServices = {},
  ) {}

  private async getMergedChannels(): Promise<{
    profiles: LlmChannelProfile[];
    publicDTOs: LlmChannelPublicDTO[];
  }> {
    const discovered = await discoverDshChannels(this.services);
    const custom = this.storage.listCustomChannels();

    const byId = new Map<string, { profile: LlmChannelProfile; dto: LlmChannelPublicDTO }>();
    for (let i = 0; i < discovered.profiles.length; i++) {
      byId.set(discovered.profiles[i].id, {
        profile: discovered.profiles[i],
        dto: discovered.publicDTOs[i],
      });
    }
    for (const c of custom) {
      const hasCred = Boolean(c.apiKey?.trim() || (c.apiKeyEnv && process.env[c.apiKeyEnv]));
      byId.set(c.id, {
        profile: c,
        dto: toPublicChannelDTO(c, hasCred),
      });
    }

    const profiles: LlmChannelProfile[] = [];
    const publicDTOs: LlmChannelPublicDTO[] = [];
    for (const entry of byId.values()) {
      profiles.push(entry.profile);
      publicDTOs.push(entry.dto);
    }
    return { profiles, publicDTOs };
  }

  private resolveWorldbooksForContext(
    settings: AppSettings,
    card?: CharacterRecord,
    persona?: PersonaRecord,
    chat?: ChatDocument,
  ): {
    chat: WorldInfoBook[];
    persona: WorldInfoBook[];
    character: WorldInfoBook[];
    global: WorldInfoBook[];
  } {
    const all = this.storage.listWorldbooks();
    const byIdOrName = (ref?: string): WorldInfoBook | undefined => {
      if (!ref) return undefined;
      return all.find((b) => b.id === ref || b.name === ref);
    };

    const chatBooks: WorldInfoBook[] = [];
    const chatWb = byIdOrName(chat?.header.chat_metadata.world_info);
    if (chatWb) chatBooks.push(chatWb);

    const personaBooks: WorldInfoBook[] = [];
    const personaWb = byIdOrName(persona?.lorebookId);
    if (personaWb) personaBooks.push(personaWb);

    const charBooks: WorldInfoBook[] = [];
    const primaryCharWb = byIdOrName(card?.linkedWorldbookId ?? card?.card.data.extensions?.world);
    if (primaryCharWb) charBooks.push(primaryCharWb);
    for (const auxId of card?.auxWorldbookIds ?? []) {
      const b = byIdOrName(auxId);
      if (b && !charBooks.some((x) => x.id === b.id)) charBooks.push(b);
    }

    const globalBooks: WorldInfoBook[] = [];
    for (const gid of settings.worldInfo.globalBookIds ?? []) {
      const b = byIdOrName(gid);
      if (b) globalBooks.push(b);
    }

    return {
      chat: chatBooks,
      persona: personaBooks,
      character: charBooks,
      global: globalBooks,
    };
  }

  async buildBootstrap(): Promise<BootstrapPayload> {
    const settings = this.storage.getSettings();
    const cards = this.storage.listCards();
    const presets = this.storage.listPresets();
    const worldbooks = this.storage.listWorldbooks();
    const globalRegex = this.storage.getGlobalRegex();
    const personas = this.storage.listPersonas();
    const { publicDTOs: channels } = await this.getMergedChannels();
    const globalVariables = this.storage.getGlobalVariables();
    const trust = this.storage.getTrustState();

    const chatsByCard: Record<string, ChatSummary[]> = {};
    for (const card of cards) {
      chatsByCard[card.id] = this.storage.listChats(card.id);
    }

    // Ensure active selections point to valid records
    if (!settings.activePresetId || !presets.some((p) => p.id === settings.activePresetId)) {
      settings.activePresetId = presets[0]?.id;
    }
    if (!settings.activeChannelId || !channels.some((c) => c.id === settings.activeChannelId)) {
      settings.activeChannelId = channels[0]?.id;
      settings.activeModel = channels[0]?.defaultModel ?? channels[0]?.models[0]?.id;
    }
    if (!settings.activeCardId || !cards.some((c) => c.id === settings.activeCardId)) {
      settings.activeCardId = cards[0]?.id;
    }

    let activeChat: ChatDocument | undefined;
    if (settings.activeCardId) {
      if (settings.activeChatId) {
        activeChat = this.storage.getChat(settings.activeCardId, settings.activeChatId);
      }
      if (!activeChat) {
        const list = chatsByCard[settings.activeCardId] ?? [];
        if (list[0]) {
          activeChat = this.storage.getChat(settings.activeCardId, list[0].id);
          settings.activeChatId = list[0].id;
        } else {
          settings.activeChatId = undefined;
        }
      }
    }

    return {
      settings,
      cards,
      presets,
      worldbooks,
      globalRegex,
      personas,
      channels,
      globalVariables,
      trust,
      chatsByCard,
      activeChat,
    };
  }

  /**
   * Handle any HTTP request under `/sillytavern/api`.
   */
  async handle(req: IncomingMessage, res: ServerResponse, prefix = '/sillytavern/api'): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    let path = url.pathname;
    if (path.startsWith(prefix)) {
      path = path.slice(prefix.length) || '/';
    }

    try {
      // Static iframe runtime script
      if (method === 'GET' && path === '/runtime/th-iframe-runtime.js') {
        const scriptPath = resolve(PACKAGE_ROOT, 'client/th-iframe-runtime.js');
        if (!existsSync(scriptPath)) {
          sendError(res, 404, 'th-iframe-runtime.js not built yet');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.end(readFileSync(scriptPath));
        return;
      }

      if (method === 'GET' && path === '/health') {
        sendJson(res, 200, { ok: true, dataDir: this.storage.rootDir });
        return;
      }

      if (method === 'GET' && path === '/bootstrap') {
        sendJson(res, 200, await this.buildBootstrap());
        return;
      }

      if (method === 'PUT' && path === '/settings') {
        const body = await readJsonBody<Partial<AppSettings>>(req);
        const cur = this.storage.getSettings();
        const next: AppSettings = {
          ...cur,
          ...body,
          worldInfo: { ...cur.worldInfo, ...(body.worldInfo ?? {}) },
          authorsNote: { ...cur.authorsNote, ...(body.authorsNote ?? {}) },
        };
        sendJson(res, 200, this.storage.saveSettings(next));
        return;
      }

      // --- Import Card (PNG / JSON) ---
      if (method === 'POST' && path === '/import/card') {
        const contentType = req.headers['content-type'] ?? '';
        let fileBuf: Buffer;
        let filename = 'card.png';

        if (contentType.includes('multipart/form-data')) {
          const raw = await readRawBody(req);
          const parts = parseMultipart(raw, contentType);
          const filePart = parts.find((p) => p.filename) ?? parts[0];
          if (!filePart) {
            sendError(res, 400, 'No file uploaded');
            return;
          }
          fileBuf = filePart.data;
          filename = filePart.filename ?? filename;
        } else {
          fileBuf = await readRawBody(req);
          filename = url.searchParams.get('filename') ?? 'card.json';
        }

        const parsed = parseCharacterCardBuffer(fileBuf, filename);
        const cardId = `card-${Date.now()}-${randomUUID().slice(0, 6)}`;
        let linkedWorldbookId: string | undefined;

        if (parsed.hasCharacterBook && parsed.card.data.character_book) {
          const wbId = `wb-${cardId}`;
          const wb = convertCharacterBook(
            parsed.card.data.character_book,
            wbId,
            parsed.card.data.extensions?.world || `${parsed.card.data.name} 世界书`,
          );
          this.storage.saveWorldbook(wb);
          linkedWorldbookId = wb.id;
        }

        const now = new Date().toISOString();
        const record: CharacterRecord = {
          id: cardId,
          name: parsed.card.data.name,
          linkedWorldbookId,
          card: parsed.card,
          createdAt: now,
          updatedAt: now,
        };
        this.storage.saveCard(record, parsed.avatarBuffer);

        // Auto-create initial chat with first_mes + alternate_greetings
        const settings = this.storage.getSettings();
        const persona = this.storage.listPersonas().find((p) => p.id === settings.activePersonaId);
        const chat = createNewChatFromCard(record.id, record.card, persona?.name ?? 'User');
        this.storage.saveChat(chat);

        settings.activeCardId = record.id;
        settings.activeChatId = chat.id;
        this.storage.saveSettings(settings);

        sendJson(res, 200, {
          card: record,
          chat,
          linkedWorldbookId,
          sourceFormat: parsed.sourceFormat,
        });
        return;
      }

      // Card routes: /cards/:id, /cards/:id/avatar, /cards/:id/export
      const cardMatch = path.match(/^\/cards\/([^/]+)(?:\/(avatar|export))?$/);
      if (cardMatch) {
        const cardId = decodeURIComponent(cardMatch[1]);
        const sub = cardMatch[2];
        if (method === 'GET' && sub === 'avatar') {
          const png = this.storage.getCardAvatar(cardId);
          if (!png) {
            sendError(res, 404, 'Avatar not found');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' });
          res.end(png);
          return;
        }
        if (method === 'GET' && sub === 'export') {
          const rec = this.storage.getCard(cardId);
          if (!rec) {
            sendError(res, 404, 'Card not found');
            return;
          }
          const format = url.searchParams.get('format') ?? 'png';
          const avatar = this.storage.getCardAvatar(cardId);
          if (format === 'png' && avatar) {
            const out = exportCardToPng(rec.card, avatar);
            res.writeHead(200, {
              'Content-Type': 'image/png',
              'Content-Disposition': `attachment; filename="${encodeURIComponent(rec.name)}.png"`,
            });
            res.end(out);
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="${encodeURIComponent(rec.name)}.json"`,
          });
          res.end(JSON.stringify(rec.card, null, 2));
          return;
        }
        if (method === 'PUT' && !sub) {
          const existing = this.storage.getCard(cardId);
          if (!existing) {
            sendError(res, 404, 'Card not found');
            return;
          }
          const body = await readJsonBody<Partial<CharacterRecord>>(req);
          const updated: CharacterRecord = {
            ...existing,
            ...body,
            id: existing.id,
            name: body.card?.data?.name ?? body.name ?? existing.name,
          };
          sendJson(res, 200, this.storage.saveCard(updated));
          return;
        }
        if (method === 'DELETE' && !sub) {
          const ok = this.storage.deleteCard(cardId);
          sendJson(res, ok ? 200 : 404, { ok });
          return;
        }
      }

      // --- Presets ---
      if (method === 'POST' && path === '/import/preset') {
        const contentType = req.headers['content-type'] ?? '';
        let jsonStr = '';
        let name = 'Imported Preset';

        if (contentType.includes('multipart/form-data')) {
          const raw = await readRawBody(req);
          const parts = parseMultipart(raw, contentType);
          const filePart = parts.find((p) => p.filename) ?? parts[0];
          if (!filePart) {
            sendError(res, 400, 'No preset file uploaded');
            return;
          }
          jsonStr = filePart.data.toString('utf8');
          name = (filePart.filename ?? name).replace(/\.json$/i, '');
        } else {
          const body = await readJsonBody<{ name?: string; preset?: unknown }>(req);
          if (body.preset && typeof body.preset === 'object') {
            jsonStr = JSON.stringify(body.preset);
            name = body.name || name;
          } else {
            jsonStr = JSON.stringify(body);
            name = url.searchParams.get('name') || name;
          }
        }

        const preset = parsePresetJson(JSON.parse(jsonStr));
        const id = `preset-${Date.now()}-${randomUUID().slice(0, 6)}`;
        const record: PresetRecord = {
          id,
          name,
          preset,
          updatedAt: new Date().toISOString(),
        };
        this.storage.savePreset(record);

        const settings = this.storage.getSettings();
        settings.activePresetId = record.id;
        this.storage.saveSettings(settings);

        sendJson(res, 200, record);
        return;
      }

      const presetPromptMatch = path.match(/^\/presets\/([^/]+)\/prompts\/([^/]+)$/);
      if (presetPromptMatch && method === 'PUT') {
        const presetId = decodeURIComponent(presetPromptMatch[1]);
        const identifier = decodeURIComponent(presetPromptMatch[2]);
        const existing = this.storage.getPreset(presetId);
        if (!existing) {
          sendError(res, 404, 'Preset not found');
          return;
        }

        const body = await readJsonBody<PresetPromptUpdatePatch>(req);
        if (!Array.isArray(existing.preset.prompts)) {
          existing.preset.prompts = [];
        }
        const order = resolveActivePromptOrder(existing.preset);
        const orderItem = order.find((o) => o.identifier === identifier);
        let target = existing.preset.prompts.find((p) => p.identifier === identifier);

        if (!target && !orderItem) {
          sendError(res, 404, 'Prompt entry not found');
          return;
        }

        if (target?.marker && body.content !== undefined) {
          sendError(res, 400, 'Cannot edit content of built-in marker prompt');
          return;
        }

        if (!target) {
          const created: PresetPromptEntry = {
            identifier,
            name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : identifier,
            role: 'system',
            content: '',
            enabled: orderItem?.enabled ?? true,
            injection_position: INJECTION_POSITION.RELATIVE,
            injection_depth: 4,
            injection_order: 100,
          };
          existing.preset.prompts.push(created);
          target = created;
        }

        if (typeof body.name === 'string') {
          const trimmed = body.name.trim();
          if (trimmed) target.name = trimmed;
        }
        if (body.role === 'system' || body.role === 'user' || body.role === 'assistant') {
          target.role = body.role;
        }
        if (typeof body.content === 'string' && !target.marker) {
          target.content = body.content;
        }
        if (
          body.injection_position === INJECTION_POSITION.RELATIVE ||
          body.injection_position === INJECTION_POSITION.ABSOLUTE
        ) {
          target.injection_position = body.injection_position;
        }
        if (typeof body.injection_depth === 'number' && Number.isFinite(body.injection_depth)) {
          target.injection_depth = Math.max(0, Math.floor(body.injection_depth));
        }
        if (typeof body.injection_order === 'number' && Number.isFinite(body.injection_order)) {
          target.injection_order = Math.floor(body.injection_order);
        }
        if (typeof body.forbid_overrides === 'boolean') {
          target.forbid_overrides = body.forbid_overrides;
        }
        if (typeof body.enabled === 'boolean') {
          target.enabled = body.enabled;
          if (orderItem) {
            orderItem.enabled = body.enabled;
          }
        }

        const saved = this.storage.savePreset(existing);
        sendJson(res, 200, saved);
        return;
      }

      const presetContinueMatch = path.match(/^\/presets\/([^/]+)\/continue$/);
      if (presetContinueMatch && method === 'PUT') {
        const presetId = decodeURIComponent(presetContinueMatch[1]);
        const existing = this.storage.getPreset(presetId);
        if (!existing) {
          sendError(res, 404, 'Preset not found');
          return;
        }
        const body = await readJsonBody<PresetContinueSettingsPatch>(req);
        if (typeof body.continue_nudge_prompt === 'string') {
          existing.preset.continue_nudge_prompt = body.continue_nudge_prompt;
        }
        if (typeof body.continue_prefill === 'boolean') {
          existing.preset.continue_prefill = body.continue_prefill;
        }
        const saved = this.storage.savePreset(existing);
        sendJson(res, 200, saved);
        return;
      }

      const presetMatch = path.match(/^\/presets\/([^/]+)(?:\/(toggle-prompt|export))?$/);
      if (presetMatch) {
        const presetId = decodeURIComponent(presetMatch[1]);
        const sub = presetMatch[2];
        const existing = this.storage.getPreset(presetId);
        if (!existing) {
          sendError(res, 404, 'Preset not found');
          return;
        }
        if (method === 'GET' && sub === 'export') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="${encodeURIComponent(existing.name)}.json"`,
          });
          res.end(JSON.stringify(existing.preset, null, 2));
          return;
        }
        if (method === 'POST' && sub === 'toggle-prompt') {
          const { identifier, enabled } = await readJsonBody<{ identifier: string; enabled?: boolean }>(req);
          const order = resolveActivePromptOrder(existing.preset);
          const item = order.find((o) => o.identifier === identifier);
          if (item) {
            item.enabled = enabled !== undefined ? Boolean(enabled) : !item.enabled;
          }
          const saved = this.storage.savePreset(existing);
          sendJson(res, 200, saved);
          return;
        }
        if (method === 'PUT' && !sub) {
          const body = await readJsonBody<Partial<PresetRecord>>(req);
          const next: PresetRecord = {
            ...existing,
            ...body,
            id: existing.id,
          };
          sendJson(res, 200, this.storage.savePreset(next));
          return;
        }
        if (method === 'DELETE' && !sub) {
          this.storage.deletePreset(presetId);
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      // --- Worldbooks ---
      if (method === 'POST' && (path === '/import/worldbook' || path === '/worldbooks')) {
        const contentType = req.headers['content-type'] ?? '';
        let rawObj: unknown;
        let name = 'Imported Worldbook';

        if (contentType.includes('multipart/form-data')) {
          const raw = await readRawBody(req);
          const parts = parseMultipart(raw, contentType);
          const filePart = parts.find((p) => p.filename) ?? parts[0];
          if (!filePart) {
            sendError(res, 400, 'No worldbook file uploaded');
            return;
          }
          rawObj = JSON.parse(filePart.data.toString('utf8'));
          name = (filePart.filename ?? name).replace(/\.json$/i, '');
        } else {
          const body = await readJsonBody<Record<string, unknown>>(req);
          rawObj = body.book ?? body;
          if (typeof body.name === 'string' && body.name.trim()) name = body.name.trim();
        }

        const id = `wb-${Date.now()}-${randomUUID().slice(0, 6)}`;
        const book = parseWorldInfoJson(rawObj, id, name);
        sendJson(res, 200, this.storage.saveWorldbook(book));
        return;
      }

      const wbMatch = path.match(/^\/worldbooks\/([^/]+)(?:\/(export))?$/);
      if (wbMatch) {
        const wbId = decodeURIComponent(wbMatch[1]);
        const sub = wbMatch[2];
        const existing = this.storage.getWorldbook(wbId);
        if (!existing) {
          sendError(res, 404, 'Worldbook not found');
          return;
        }
        if (method === 'GET' && sub === 'export') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="${encodeURIComponent(existing.name)}.json"`,
          });
          res.end(JSON.stringify({ entries: existing.entries }, null, 2));
          return;
        }
        if (method === 'PUT' && !sub) {
          const body = await readJsonBody<Partial<WorldInfoBook>>(req);
          const next: WorldInfoBook = { ...existing, ...body, id: existing.id };
          sendJson(res, 200, this.storage.saveWorldbook(next));
          return;
        }
        if (method === 'DELETE' && !sub) {
          this.storage.deleteWorldbook(wbId);
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      // --- Regex ---
      if (method === 'POST' && path === '/import/regex') {
        const contentType = req.headers['content-type'] ?? '';
        let rawObj: unknown;
        if (contentType.includes('multipart/form-data')) {
          const raw = await readRawBody(req);
          const parts = parseMultipart(raw, contentType);
          const filePart = parts.find((p) => p.filename) ?? parts[0];
          if (!filePart) {
            sendError(res, 400, 'No regex file uploaded');
            return;
          }
          rawObj = JSON.parse(filePart.data.toString('utf8'));
        } else {
          rawObj = await readJsonBody(req);
        }

        const list = Array.isArray(rawObj) ? rawObj : [rawObj];
        const normalized = list.map((item) => normalizeRegexScript(item, randomUUID()));
        const cur = this.storage.getGlobalRegex();
        const merged = [...cur, ...normalized];
        this.storage.saveGlobalRegex(merged);
        sendJson(res, 200, merged);
        return;
      }

      if (method === 'PUT' && path === '/regex/global') {
        const scripts = await readJsonBody<RegexScriptData[]>(req);
        const normalized = (Array.isArray(scripts) ? scripts : []).map((s) =>
          normalizeRegexScript(s, s.id || randomUUID()),
        );
        sendJson(res, 200, this.storage.saveGlobalRegex(normalized));
        return;
      }

      const presetRegexMatch = path.match(/^\/regex\/preset\/([^/]+)$/);
      if (method === 'PUT' && presetRegexMatch) {
        const preset = this.storage.getPreset(decodeURIComponent(presetRegexMatch[1]));
        if (!preset) {
          sendError(res, 404, 'Preset not found');
          return;
        }
        const scripts = await readJsonBody<RegexScriptData[]>(req);
        if (!preset.preset.extensions) preset.preset.extensions = {};
        preset.preset.extensions.regex_scripts = (Array.isArray(scripts) ? scripts : []).map((s) =>
          normalizeRegexScript(s, s.id || randomUUID()),
        );
        this.storage.savePreset(preset);
        sendJson(res, 200, preset.preset.extensions.regex_scripts);
        return;
      }

      const cardRegexMatch = path.match(/^\/regex\/card\/([^/]+)$/);
      if (method === 'PUT' && cardRegexMatch) {
        const card = this.storage.getCard(decodeURIComponent(cardRegexMatch[1]));
        if (!card) {
          sendError(res, 404, 'Card not found');
          return;
        }
        const scripts = await readJsonBody<RegexScriptData[]>(req);
        card.card.data.extensions.regex_scripts = (Array.isArray(scripts) ? scripts : []).map((s) =>
          normalizeRegexScript(s, s.id || randomUUID()),
        );
        this.storage.saveCard(card);
        sendJson(res, 200, card.card.data.extensions.regex_scripts);
        return;
      }

      // --- Personas ---
      if (method === 'PUT' && path === '/personas') {
        const personas = await readJsonBody<PersonaRecord[]>(req);
        sendJson(res, 200, this.storage.savePersonas(Array.isArray(personas) ? personas : []));
        return;
      }

      // --- Global Variables ---
      if (method === 'GET' && path === '/variables/global') {
        sendJson(res, 200, this.storage.getGlobalVariables());
        return;
      }
      if (method === 'PUT' && path === '/variables/global') {
        const vars = await readJsonBody<Record<string, unknown>>(req);
        sendJson(res, 200, this.storage.saveGlobalVariables(vars));
        return;
      }

      // --- Trust State ---
      if (method === 'POST' && path === '/trust') {
        const { kind, id, name, trusted } = await readJsonBody<{
          kind: 'card' | 'preset';
          id: string;
          name?: string;
          trusted: boolean;
        }>(req);
        const state = this.storage.getTrustState();
        const target = kind === 'card' ? state.trustedCards : state.trustedPresets;
        if (trusted) {
          target[id] = { trustedAt: new Date().toISOString(), name: name ?? id };
        } else {
          delete target[id];
        }
        sendJson(res, 200, this.storage.saveTrustState(state));
        return;
      }

      // --- Channels ---
      if (method === 'GET' && path === '/channels') {
        const { publicDTOs } = await this.getMergedChannels();
        sendJson(res, 200, publicDTOs);
        return;
      }

      if (method === 'POST' && path === '/channels') {
        const body = await readJsonBody<Partial<LlmChannelProfile>>(req);
        const custom = this.storage.listCustomChannels();
        const profile: LlmChannelProfile = {
          id: body.id || `custom-${Date.now()}-${randomUUID().slice(0, 6)}`,
          name: body.name || 'Custom Channel',
          source: 'custom',
          protocol: body.protocol || 'openai-completions',
          baseURL: body.baseURL,
          apiKey: body.apiKey,
          apiKeyEnv: body.apiKeyEnv,
          headers: body.headers,
          models: Array.isArray(body.models) ? body.models : [],
          defaultModel: body.defaultModel ?? body.models?.[0]?.id,
          customIncludeBody: body.customIncludeBody,
        };
        const idx = custom.findIndex((c) => c.id === profile.id);
        if (idx >= 0) {
          // Preserve existing apiKey if frontend sends empty string on edit
          if (!profile.apiKey && custom[idx].apiKey) profile.apiKey = custom[idx].apiKey;
          custom[idx] = profile;
        } else {
          custom.push(profile);
        }
        this.storage.saveCustomChannels(custom);
        const { publicDTOs } = await this.getMergedChannels();
        sendJson(res, 200, publicDTOs);
        return;
      }

      const chanDelMatch = path.match(/^\/channels\/([^/]+)$/);
      if (method === 'DELETE' && chanDelMatch) {
        const id = decodeURIComponent(chanDelMatch[1]);
        const custom = this.storage.listCustomChannels().filter((c) => c.id !== id);
        this.storage.saveCustomChannels(custom);
        const { publicDTOs } = await this.getMergedChannels();
        sendJson(res, 200, publicDTOs);
        return;
      }

      if (method === 'POST' && path === '/channels/test') {
        const { channelId, model } = await readJsonBody<{ channelId: string; model: string }>(req);
        const { profiles } = await this.getMergedChannels();
        const channel = profiles.find((c) => c.id === channelId);
        if (!channel) {
          sendError(res, 404, 'Channel not found');
          return;
        }
        const targetModel = model || channel.defaultModel || channel.models[0]?.id;
        if (!targetModel) {
          sendError(res, 400, 'No model selected');
          return;
        }
        const result = await testChannelConnection(channel, targetModel, this.services);
        sendJson(res, 200, result);
        return;
      }

      // --- Chats ---
      const importChatMatch = path.match(/^\/import\/chat\/([^/]+)$/);
      if (method === 'POST' && importChatMatch) {
        const cardId = decodeURIComponent(importChatMatch[1]);
        const card = this.storage.getCard(cardId);
        if (!card) {
          sendError(res, 404, 'Card not found');
          return;
        }
        const contentType = req.headers['content-type'] ?? '';
        let jsonl = '';
        if (contentType.includes('multipart/form-data')) {
          const raw = await readRawBody(req);
          const parts = parseMultipart(raw, contentType);
          const filePart = parts.find((p) => p.filename) ?? parts[0];
          if (!filePart) {
            sendError(res, 400, 'No jsonl file uploaded');
            return;
          }
          jsonl = filePart.data.toString('utf8');
        } else {
          jsonl = (await readRawBody(req)).toString('utf8');
        }
        const chatId = `chat-${Date.now()}-${randomUUID().slice(0, 6)}`;
        const doc = parseJsonlToChat(jsonl, cardId, chatId, card.name);
        this.storage.saveChat(doc);
        sendJson(res, 200, doc);
        return;
      }

      const chatListMatch = path.match(/^\/chats\/([^/]+)$/);
      if (chatListMatch) {
        const cardId = decodeURIComponent(chatListMatch[1]);
        if (method === 'GET') {
          sendJson(res, 200, this.storage.listChats(cardId));
          return;
        }
        if (method === 'POST') {
          const card = this.storage.getCard(cardId);
          if (!card) {
            sendError(res, 404, 'Card not found');
            return;
          }
          const body = await readJsonBody<{ title?: string }>(req);
          const settings = this.storage.getSettings();
          const persona = this.storage.listPersonas().find((p) => p.id === settings.activePersonaId);
          const doc = createNewChatFromCard(card.id, card.card, persona?.name ?? 'User', body.title);
          this.storage.saveChat(doc);
          settings.activeCardId = card.id;
          settings.activeChatId = doc.id;
          this.storage.saveSettings(settings);
          sendJson(res, 200, doc);
          return;
        }
      }

      const chatItemMatch = path.match(/^\/chats\/([^/]+)\/([^/]+)(?:\/(branch|export))?$/);
      if (chatItemMatch) {
        const cardId = decodeURIComponent(chatItemMatch[1]);
        const chatId = decodeURIComponent(chatItemMatch[2]);
        const sub = chatItemMatch[3];
        const existing = this.storage.getChat(cardId, chatId);
        if (!existing) {
          sendError(res, 404, 'Chat not found');
          return;
        }
        if (method === 'GET' && !sub) {
          sendJson(res, 200, existing);
          return;
        }
        if (method === 'GET' && sub === 'export') {
          const jsonl = serializeChatToJsonl(existing);
          res.writeHead(200, {
            'Content-Type': 'application/x-ndjson; charset=utf-8',
            'Content-Disposition': `attachment; filename="${encodeURIComponent(existing.title)}.jsonl"`,
          });
          res.end(jsonl);
          return;
        }
        if (method === 'POST' && sub === 'branch') {
          const { messageIndex, swipeId } = await readJsonBody<{ messageIndex: number; swipeId?: number }>(req);
          const branch = createChatBranch(existing, messageIndex, swipeId);
          this.storage.saveChat(existing);
          this.storage.saveChat(branch);
          sendJson(res, 200, branch);
          return;
        }
        if (method === 'PUT' && !sub) {
          const body = await readJsonBody<Partial<ChatDocument>>(req);
          const updated: ChatDocument = {
            ...existing,
            ...body,
            id: existing.id,
            cardId: existing.cardId,
          };
          sendJson(res, 200, this.storage.saveChat(updated));
          return;
        }
        if (method === 'DELETE' && !sub) {
          this.storage.deleteChat(cardId, chatId);
          const settings = this.storage.getSettings();
          if (settings.activeCardId === cardId && settings.activeChatId === chatId) {
            const remaining = this.storage.listChats(cardId);
            settings.activeChatId = remaining[0]?.id;
            this.storage.saveSettings(settings);
          }
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      // --- Generation: Dry-Run / Stream / Stop ---
      if (method === 'POST' && path === '/generate/stop') {
        const { requestId } = await readJsonBody<{ requestId?: string }>(req);
        if (requestId && this.activeStreams.has(requestId)) {
          this.activeStreams.get(requestId)?.abort();
          this.activeStreams.delete(requestId);
        } else {
          for (const ctrl of this.activeStreams.values()) ctrl.abort();
          this.activeStreams.clear();
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'POST' && path === '/generate/dry-run') {
        const body = await readJsonBody<{
          cardId: string;
          chatId: string;
          presetId?: string;
          generationType?: GenerationType;
          userInput?: string;
          quietPrompt?: string;
          dynamicInjections?: DynamicPromptInjection[];
        }>(req);

        const assembled = this.prepareAssembly(body, true);
        sendJson(res, 200, assembled.dryRun);
        return;
      }

      if (method === 'POST' && path === '/generate/stream') {
        await this.handleGenerateStream(req, res);
        return;
      }

      sendError(res, 404, `Unknown Tavern API route: ${method} ${path}`);
    } catch (err) {
      if (!res.headersSent) {
        sendError(res, 500, (err as Error).message || 'Internal server error');
      } else {
        res.end();
      }
    }
  }

  private prepareAssembly(
    body: {
      cardId: string;
      chatId: string;
      presetId?: string;
      generationType?: GenerationType;
      userInput?: string;
      quietPrompt?: string;
      dynamicInjections?: DynamicPromptInjection[];
      modelName?: string;
    },
    isDryRun: boolean,
  ) {
    const settings = this.storage.getSettings();
    const card = this.storage.getCard(body.cardId);
    if (!card) throw new Error(`Character card "${body.cardId}" not found`);

    const rawChat = this.storage.getChat(body.cardId, body.chatId);
    if (!rawChat) throw new Error(`Chat "${body.chatId}" not found`);
    const chat = isDryRun ? structuredClone(rawChat) : rawChat;

    const presetRec =
      this.storage.getPreset(body.presetId || settings.activePresetId || '') ??
      this.storage.listPresets()[0];
    const preset = presetRec?.preset ?? createDefaultPreset();

    const persona = this.storage.listPersonas().find((p) => p.id === settings.activePersonaId);
    const globalRegex = this.storage.getGlobalRegex();
    const globalVariables = this.storage.getGlobalVariables();

    // If userInput supplied for normal send, run mutation USER_INPUT regex & append to chat
    if (body.userInput !== undefined && (body.generationType ?? 'normal') === 'normal') {
      const cardRegex = Array.isArray(card.card.data.extensions?.regex_scripts)
        ? card.card.data.extensions.regex_scripts.map((r, i) => normalizeRegexScript(r, `c-${i}`))
        : [];
      const orderedRegex = collectOrderedRegexScripts({
        global: globalRegex,
        preset: getPresetRegexScripts(preset),
        scoped: cardRegex,
      });
      const vStore = new VariableStore({
        global: structuredClone(globalVariables),
        chat: chat.header.chat_metadata.variables ?? {},
        messages: chat.messages,
      });
      const macroCtx: MacroContext = {
        userName: persona?.name ?? 'User',
        charName: card.name,
        card: card.card,
        personaDescription: persona?.description ?? '',
        messages: chat.messages,
        variables: vStore,
      };
      const mutated = getRegexedString(
        body.userInput,
        REGEX_PLACEMENT.USER_INPUT,
        orderedRegex,
        macroCtx,
        { isMarkdown: false, isPrompt: false },
      ).text;
      const expanded = evaluateMacros(mutated, macroCtx);
      const userMsg: ChatMessage = {
        name: persona?.name ?? 'User',
        mes: expanded,
        is_user: true,
        is_system: false,
        send_date: new Date().toISOString(),
        variables: [{}],
        extra: {},
      };
      chat.messages.push(userMsg);
    }

    const worldbooks = this.resolveWorldbooksForContext(settings, card, persona, chat);
    const authorsNote = {
      ...settings.authorsNote,
      ...(chat.header.chat_metadata.note_prompt !== undefined
        ? { prompt: String(chat.header.chat_metadata.note_prompt) }
        : {}),
      ...(typeof chat.header.chat_metadata.note_depth === 'number'
        ? { depth: chat.header.chat_metadata.note_depth }
        : {}),
      ...(typeof chat.header.chat_metadata.note_interval === 'number'
        ? { interval: chat.header.chat_metadata.note_interval }
        : {}),
      ...(typeof chat.header.chat_metadata.note_position === 'number'
        ? { position: chat.header.chat_metadata.note_position }
        : {}),
      ...(typeof chat.header.chat_metadata.note_role === 'number'
        ? { role: chat.header.chat_metadata.note_role }
        : {}),
    };

    const result = assembleGenerationPipeline({
      card: card.card,
      preset,
      chat,
      persona,
      authorsNote,
      worldbooks,
      globalRegex,
      globalVariables,
      wiSettings: settings.worldInfo,
      generationType: body.generationType ?? 'normal',
      modelName: body.modelName ?? settings.activeModel,
      quietPrompt: body.quietPrompt,
      dynamicInjections: body.dynamicInjections,
      postProcessingOverride: settings.postProcessingOverride,
      enableEjs: settings.enableEjs,
      isDryRun,
    });

    return {
      ...result,
      card,
      chat,
      preset,
      persona,
      settings,
    };
  }

  private async handleGenerateStream(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody<{
      requestId?: string;
      cardId: string;
      chatId: string;
      presetId?: string;
      channelId?: string;
      model?: string;
      generationType?: GenerationType;
      userInput?: string;
      quietPrompt?: string;
      rawMessages?: NormalizedMessage[];
      dynamicInjections?: DynamicPromptInjection[];
      saveToChat?: boolean;
    }>(req);

    const settings = this.storage.getSettings();
    const { profiles } = await this.getMergedChannels();
    const channelId = body.channelId || settings.activeChannelId || profiles[0]?.id;
    const channel = profiles.find((c) => c.id === channelId);
    if (!channel) {
      sendError(res, 400, '未找到可用的模型渠道，请先在「API 渠道」面板中选择或添加渠道');
      return;
    }

    const model = body.model || settings.activeModel || channel.defaultModel || channel.models[0]?.id;
    if (!model) {
      sendError(res, 400, '未选择模型，请先指定模型 ID');
      return;
    }

    const requestId = body.requestId || randomUUID();
    const abortCtrl = new AbortController();
    this.activeStreams.set(requestId, abortCtrl);
    req.on('close', () => {
      abortCtrl.abort();
      this.activeStreams.delete(requestId);
    });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });

    const emit = (evt: StreamEvent) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(evt)}\n\n`);
      }
    };

    try {
      // Raw generation mode (for TavernHelper.generateRaw)
      if (Array.isArray(body.rawMessages)) {
        const presetRec = this.storage.getPreset(body.presetId || settings.activePresetId || '');
        const sampling = {
          temperature: presetRec?.preset.temperature ?? 1,
          max_tokens: presetRec?.preset.openai_max_tokens ?? 4096,
          show_thoughts: presetRec?.preset.show_thoughts,
          reasoning_effort: presetRec?.preset.reasoning_effort,
        };
        let fullText = '';
        let fullReasoning = '';
        for await (const chunk of routeLlmStream({
          channel,
          model,
          messages: body.rawMessages,
          sampling,
          services: this.services,
          signal: abortCtrl.signal,
        })) {
          if (chunk.type === 'reasoning_delta') {
            fullReasoning += chunk.delta;
            emit({ type: 'reasoning_delta', delta: chunk.delta });
          } else if (chunk.type === 'text_delta') {
            fullText += chunk.delta;
            emit({ type: 'text_delta', delta: chunk.delta });
          } else if (chunk.type === 'error') {
            emit({ type: 'error', error: chunk.error, code: chunk.code });
            res.end();
            return;
          }
        }
        const synthetic: ChatMessage = {
          name: 'Assistant',
          mes: fullText,
          is_user: false,
          extra: { reasoning: fullReasoning || undefined, model, api: channel.id },
        };
        const chat = body.cardId && body.chatId ? this.storage.getChat(body.cardId, body.chatId) : undefined;
        emit({
          type: 'done',
          message: synthetic,
          messageIndex: -1,
          chat: chat ?? ({ id: '', cardId: '', title: '', header: { user_name: '', character_name: '', chat_metadata: {} }, messages: [], updatedAt: '' }),
        });
        res.end();
        return;
      }

      const genType = body.generationType ?? 'normal';
      const assembled = this.prepareAssembly({ ...body, modelName: model }, false);
      const { chat, card, persona, dryRun, nextTimedWorldInfo, variableStore, orderedRegex } = assembled;

      // Persist user message immediately if normal send
      if (body.userInput !== undefined && genType === 'normal') {
        this.storage.saveChat(chat);
      }

      // Compute target message slot & swipeId
      // Note: `continue` intentionally appends a brand-new AI floor instead of mutating the previous floor.
      let targetIdx = chat.messages.length;
      let swipeId = 0;
      if (genType === 'swipe' && chat.messages.length > 0 && !chat.messages.at(-1)!.is_user) {
        targetIdx = chat.messages.length - 1;
        const target = chat.messages[targetIdx];
        if (!Array.isArray(target.swipes)) target.swipes = [target.mes];
        swipeId = target.swipes.length;
      } else if (genType === 'regenerate' && chat.messages.length > 0 && !chat.messages.at(-1)!.is_user) {
        targetIdx = chat.messages.length - 1;
        swipeId = chat.messages[targetIdx].swipe_id ?? 0;
      }

      emit({ type: 'meta', dryRun, targetMessageIndex: targetIdx, swipeId });

      const genStarted = new Date().toISOString();
      let fullText = '';
      let fullReasoning = '';

      for await (const chunk of routeLlmStream({
        channel,
        model,
        messages: dryRun.messages,
        sampling: dryRun.sampling,
        services: this.services,
        signal: abortCtrl.signal,
      })) {
        if (chunk.type === 'reasoning_delta') {
          fullReasoning += chunk.delta;
          emit({ type: 'reasoning_delta', delta: chunk.delta });
        } else if (chunk.type === 'text_delta') {
          fullText += chunk.delta;
          emit({ type: 'text_delta', delta: chunk.delta });
        } else if (chunk.type === 'error') {
          emit({ type: 'error', error: chunk.error, code: chunk.code });
          res.end();
          return;
        }
      }

      const genFinished = new Date().toISOString();

      // Apply mutation AI_OUTPUT / USER_INPUT & REASONING regex
      const macroCtx: MacroContext = {
        userName: persona?.name ?? 'User',
        charName: card.name,
        card: card.card,
        personaDescription: persona?.description ?? '',
        modelName: model,
        messages: chat.messages,
        variables: variableStore,
      };
      const outPlacement = genType === 'impersonate' ? REGEX_PLACEMENT.USER_INPUT : REGEX_PLACEMENT.AI_OUTPUT;
      fullText = getRegexedString(fullText, outPlacement, orderedRegex, macroCtx, {
        isMarkdown: false,
        isPrompt: false,
      }).text;
      if (fullReasoning) {
        fullReasoning = getRegexedString(fullReasoning, REGEX_PLACEMENT.REASONING, orderedRegex, macroCtx, {
          isMarkdown: false,
          isPrompt: false,
        }).text;
      }

      // Persist into chat document unless saveToChat === false or quiet/impersonate
      let finalMsg: ChatMessage;
      const shouldSave = body.saveToChat !== false && genType !== 'quiet' && genType !== 'impersonate';

      if (shouldSave) {
        chat.header.chat_metadata.timedWorldInfo = nextTimedWorldInfo;
        chat.header.chat_metadata.variables = variableStore.getVariables({ type: 'chat' });
        this.storage.saveGlobalVariables(variableStore.getVariables({ type: 'global' }));

        if (genType === 'swipe' && targetIdx < chat.messages.length) {
          const target = chat.messages[targetIdx];
          if (!Array.isArray(target.swipes)) target.swipes = [target.mes];
          if (!Array.isArray(target.swipe_info)) target.swipe_info = target.swipes.map(() => ({ extra: {} }));
          if (!Array.isArray(target.variables)) target.variables = target.swipes.map(() => ({}));

          target.swipes.push(fullText);
          target.swipe_info.push({
            send_date: genFinished,
            gen_started: genStarted,
            gen_finished: genFinished,
            extra: {
              api: channel.id,
              model,
              ...(fullReasoning ? { reasoning: fullReasoning, reasoning_type: 'model' } : {}),
            },
          });
          // Clone previous floor's variables as clean starting snapshot for new swipe
          const prevFloorVars = targetIdx > 0
            ? structuredClone(chat.messages[targetIdx - 1].variables?.[chat.messages[targetIdx - 1].swipe_id ?? 0] ?? {})
            : {};
          target.variables.push(prevFloorVars);
          switchMessageSwipe(target, target.swipes.length - 1);
          finalMsg = target;
        } else if (genType === 'regenerate' && targetIdx < chat.messages.length) {
          const target = chat.messages[targetIdx];
          target.mes = fullText;
          target.send_date = genFinished;
          target.gen_started = genStarted;
          target.gen_finished = genFinished;
          target.extra = {
            ...(target.extra ?? {}),
            api: channel.id,
            model,
            reasoning: fullReasoning || undefined,
            reasoning_type: fullReasoning ? 'model' : undefined,
          };
          if (Array.isArray(target.swipes)) {
            const sid = target.swipe_id ?? 0;
            target.swipes[sid] = fullText;
            if (target.swipe_info?.[sid]) {
              target.swipe_info[sid] = { send_date: genFinished, gen_started: genStarted, gen_finished: genFinished, extra: structuredClone(target.extra) };
            }
          }
          finalMsg = target;
        } else {
          // Inherit latest message variables for MVU continuity across turns
          const inheritedVars = chat.messages.length > 0
            ? structuredClone(chat.messages[chat.messages.length - 1].variables?.[chat.messages[chat.messages.length - 1].swipe_id ?? 0] ?? {})
            : {};
          finalMsg = {
            name: card.name,
            mes: fullText,
            is_user: false,
            is_system: false,
            send_date: genFinished,
            gen_started: genStarted,
            gen_finished: genFinished,
            swipes: [fullText],
            swipe_id: 0,
            swipe_info: [
              {
                send_date: genFinished,
                gen_started: genStarted,
                gen_finished: genFinished,
                extra: {
                  api: channel.id,
                  model,
                  ...(fullReasoning ? { reasoning: fullReasoning, reasoning_type: 'model' } : {}),
                },
              },
            ],
            variables: [inheritedVars],
            extra: {
              api: channel.id,
              model,
              ...(fullReasoning ? { reasoning: fullReasoning, reasoning_type: 'model' } : {}),
            },
          };
          chat.messages.push(finalMsg);
          targetIdx = chat.messages.length - 1;
        }

        this.storage.saveChat(chat);
      } else {
        finalMsg = {
          name: genType === 'impersonate' ? (persona?.name ?? 'User') : card.name,
          mes: fullText,
          is_user: genType === 'impersonate',
          extra: {
            api: channel.id,
            model,
            ...(fullReasoning ? { reasoning: fullReasoning, reasoning_type: 'model' } : {}),
          },
        };
      }

      emit({ type: 'done', message: finalMsg, messageIndex: targetIdx, chat });
      res.end();
    } catch (err) {
      emit({ type: 'error', error: (err as Error).message || 'Generation failed' });
      res.end();
    } finally {
      this.activeStreams.delete(requestId);
    }
  }
}
