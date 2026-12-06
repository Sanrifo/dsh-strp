import { get as lodashGet, merge as lodashMerge, set as lodashSet, unset as lodashUnset } from 'lodash-es';
import {
  REGEX_PLACEMENT,
  type CharacterRecord,
  type ChatDocument,
  type ChatMessage,
  type DynamicPromptInjection,
  type NormalizedMessage,
  type PersonaRecord,
  type PresetRecord,
  type RegexScriptData,
  type VariableScope,
  type WorldInfoBook,
  type WorldInfoEntry,
} from '../../shared/types.js';
import { evaluateMacros, type MacroContext } from '../../core/macro/engine.js';
import { VariableStore } from '../../core/macro/variables.js';
import { getPresetRegexScripts } from '../../core/preset/parser.js';
import { collectOrderedRegexScripts, getRegexedString, normalizeRegexScript } from '../../core/regex/engine.js';
import { executeSlashCommand } from './slash-engine.js';

export const TAVERN_EVENTS = {
  APP_READY: 'app_ready',
  CHAT_CHANGED: 'chat_id_changed',
  MESSAGE_SENT: 'message_sent',
  MESSAGE_RECEIVED: 'message_received',
  MESSAGE_EDITED: 'message_edited',
  MESSAGE_DELETED: 'message_deleted',
  MESSAGE_SWIPED: 'message_swiped',
  MESSAGE_UPDATED: 'message_updated',
  GENERATION_STARTED: 'generation_started',
  GENERATION_STOPPED: 'generation_stopped',
  GENERATION_ENDED: 'generation_ended',
  STREAM_TOKEN_RECEIVED: 'stream_token_received',
  WORLDINFO_UPDATED: 'worldinfo_updated',
  PRESET_CHANGED: 'oai_preset_changed_after',
} as const;

export const IFRAME_EVENTS = {
  MESSAGE_IFRAME_RENDER_STARTED: 'message_iframe_render_started',
  MESSAGE_IFRAME_RENDER_ENDED: 'message_iframe_render_ended',
  GENERATION_STARTED: 'iframe_generation_started',
  STREAM_TOKEN_RECEIVED_FULLY: 'iframe_stream_token_received_fully',
  STREAM_TOKEN_RECEIVED_INCREMENTALLY: 'iframe_stream_token_received_incrementally',
  GENERATION_ENDED: 'iframe_generation_ended',
} as const;

export interface TavernHelperHostCallbacks {
  getState: () => {
    card?: CharacterRecord;
    chat?: ChatDocument;
    preset?: PresetRecord;
    presets: PresetRecord[];
    worldbooks: WorldInfoBook[];
    globalRegex: RegexScriptData[];
    globalVariables: Record<string, unknown>;
    persona?: PersonaRecord;
    modelName?: string;
    dynamicInjections: DynamicPromptInjection[];
  };
  onSaveGlobalVariables: (vars: Record<string, unknown>) => Promise<void>;
  onSaveChat: (chat: ChatDocument) => Promise<void>;
  onSavePreset: (preset: PresetRecord) => Promise<void>;
  onSaveCard: (card: CharacterRecord) => Promise<void>;
  onSaveWorldbook: (book: WorldInfoBook) => Promise<void>;
  onCreateWorldbook: (name: string) => Promise<WorldInfoBook>;
  onDeleteWorldbook: (id: string) => Promise<void>;
  onSaveGlobalRegex: (scripts: RegexScriptData[]) => Promise<void>;
  onUpdateDynamicInjections: (injections: DynamicPromptInjection[]) => void;
  onSetInput: (text: string) => void;
  onSendMessage: (text: string) => Promise<void>;
  onTriggerGeneration: () => Promise<void>;
  onGenerateRaw: (messages: NormalizedMessage[], signal?: AbortSignal) => Promise<string>;
  onStopGeneration: (id?: string) => Promise<void>;
  onToast: (level: 'success' | 'info' | 'warning' | 'error', message: string, title?: string) => void;
}

type ListenerFn = (...args: unknown[]) => unknown;

/**
 * Normalize RegexScriptData to dual camelCase + snake_case shape so BOTH TavernHelper v2 & v3
 * scripts (including `防奶人`'s `script.script_name ?? script.scriptName`) work seamlessly.
 */
function toTavernHelperRegex(s: RegexScriptData) {
  return {
    ...s,
    id: s.id,
    script_name: s.scriptName,
    enabled: !s.disabled,
    find_regex: s.findRegex,
    replace_string: s.replaceString,
    trim_strings: s.trimStrings,
    min_depth: s.minDepth,
    max_depth: s.maxDepth,
    source: {
      user_input: s.placement.includes(REGEX_PLACEMENT.USER_INPUT),
      ai_output: s.placement.includes(REGEX_PLACEMENT.AI_OUTPUT),
      slash_command: s.placement.includes(REGEX_PLACEMENT.SLASH_COMMAND),
      world_info: s.placement.includes(REGEX_PLACEMENT.WORLD_INFO),
      reasoning: s.placement.includes(REGEX_PLACEMENT.REASONING),
    },
    destination: {
      display: s.markdownOnly,
      prompt: s.promptOnly,
    },
  };
}

export class TavernHelperBridge {
  private listeners = new Map<string, Set<ListenerFn>>();
  private activeControllers = new Map<string, AbortController>();

  constructor(private readonly host: TavernHelperHostCallbacks) {}

  // --- Event Bus ---
  eventOn = (event: string, listener: ListenerFn) => {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return { stop: () => set?.delete(listener) };
  };

  eventOnce = (event: string, listener: ListenerFn) => {
    const wrapper: ListenerFn = (...args) => {
      this.eventRemoveListener(event, wrapper);
      return listener(...args);
    };
    return this.eventOn(event, wrapper);
  };

  eventEmit = async (event: string, ...args: unknown[]) => {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        await fn(...args);
      } catch (err) {
        console.warn(`[TavernHelper] event listener error for "${event}":`, err);
      }
    }
  };

  eventRemoveListener = (event: string, listener: ListenerFn) => {
    this.listeners.get(event)?.delete(listener);
  };

  eventClearEvent = (event: string) => {
    this.listeners.delete(event);
  };

  eventClearAll = () => {
    this.listeners.clear();
  };

  // --- Variable Store Adapter ---
  private buildVarStore(): VariableStore {
    const st = this.host.getState();
    const presetVars = ((st.preset?.preset.extensions?.tavern_helper as Record<string, unknown> | undefined)?.variables ??
      {}) as Record<string, unknown>;
    const cardVars = ((st.card?.card.data.extensions?.tavern_helper as Record<string, unknown> | undefined)?.variables ??
      {}) as Record<string, unknown>;
    return new VariableStore({
      global: st.globalVariables,
      preset: presetVars,
      character: cardVars,
      chat: st.chat?.header.chat_metadata.variables ?? {},
      messages: st.chat?.messages ?? [],
    });
  }

  private async persistVarScope(scope: VariableScope, store: VariableStore): Promise<void> {
    const st = this.host.getState();
    if (scope === 'global') {
      await this.host.onSaveGlobalVariables(store.state.global);
    } else if (scope === 'chat' || scope === 'message') {
      if (st.chat) {
        st.chat.header.chat_metadata.variables = store.state.chat;
        await this.host.onSaveChat(st.chat);
      }
    } else if (scope === 'preset' && st.preset) {
      if (!st.preset.preset.extensions) st.preset.preset.extensions = {};
      const th = (st.preset.preset.extensions.tavern_helper ?? {}) as Record<string, unknown>;
      th.variables = store.state.preset;
      st.preset.preset.extensions.tavern_helper = th;
      await this.host.onSavePreset(st.preset);
    } else if (scope === 'character' && st.card) {
      const th = (st.card.card.data.extensions.tavern_helper ?? {}) as Record<string, unknown>;
      th.variables = store.state.character;
      st.card.card.data.extensions.tavern_helper = th;
      await this.host.onSaveCard(st.card);
    }
  }

  getVariables = (option: { type?: VariableScope; message_id?: number | 'latest' } = { type: 'chat' }) => {
    const store = this.buildVarStore();
    return store.getVariables({ type: option.type ?? 'chat', message_id: option.message_id });
  };

  replaceVariables = async (
    vars: Record<string, unknown>,
    option: { type?: VariableScope; message_id?: number | 'latest' } = { type: 'chat' },
  ) => {
    const store = this.buildVarStore();
    const type = option.type ?? 'chat';
    const next = store.replaceVariables(vars, { type, message_id: option.message_id });
    await this.persistVarScope(type, store);
    return next;
  };

  insertOrAssignVariables = async (
    patch: Record<string, unknown>,
    option: { type?: VariableScope; message_id?: number | 'latest' } = { type: 'chat' },
  ) => {
    const store = this.buildVarStore();
    const type = option.type ?? 'chat';
    const next = store.insertOrAssignVariables(patch, { type, message_id: option.message_id });
    await this.persistVarScope(type, store);
    return next;
  };

  updateVariablesWith = async (
    updater: (vars: Record<string, unknown>) => Record<string, unknown> | void,
    option: { type?: VariableScope; message_id?: number | 'latest' } = { type: 'chat' },
  ) => {
    const store = this.buildVarStore();
    const type = option.type ?? 'chat';
    const next = store.updateVariablesWith(updater, { type, message_id: option.message_id });
    await this.persistVarScope(type, store);
    return next;
  };

  deleteVariable = async (
    path: string,
    option: { type?: VariableScope; message_id?: number | 'latest' } = { type: 'chat' },
  ) => {
    const store = this.buildVarStore();
    const type = option.type ?? 'chat';
    const ok = store.deleteVariable(path, { type, message_id: option.message_id });
    await this.persistVarScope(type, store);
    return { delete_occurred: ok, variables: store.getVariables({ type, message_id: option.message_id }) };
  };

  // --- Chat Messages API ---
  getLastMessageId = (): number => {
    const msgs = this.host.getState().chat?.messages ?? [];
    return Math.max(-1, msgs.length - 1);
  };

  getChatMessages = (
    range: string | number = '0-{{lastMessageId}}',
    options: { role?: 'all' | 'system' | 'assistant' | 'user'; hide_state?: 'all' | 'hidden' | 'unhidden'; include_swipes?: boolean } = {},
  ) => {
    const msgs = this.host.getState().chat?.messages ?? [];
    if (msgs.length === 0) return [];
    const lastId = msgs.length - 1;

    let start = 0;
    let end = lastId;
    if (typeof range === 'number') {
      const idx = range < 0 ? msgs.length + range : range;
      start = end = idx;
    } else {
      const resolved = String(range).replace(/\{\{lastMessageId\}\}/gi, String(lastId)).trim();
      const m = resolved.match(/^(-?\d+)\s*-\s*(-?\d+)$/);
      if (m) {
        start = Number(m[1]) < 0 ? msgs.length + Number(m[1]) : Number(m[1]);
        end = Number(m[2]) < 0 ? msgs.length + Number(m[2]) : Number(m[2]);
      } else {
        const single = Number(resolved);
        if (!Number.isNaN(single)) {
          const idx = single < 0 ? msgs.length + single : single;
          start = end = idx;
        }
      }
    }

    const out: Array<Record<string, unknown>> = [];
    for (let i = Math.max(0, start); i <= Math.min(lastId, end); i++) {
      const m = msgs[i];
      const role = m.is_system ? 'system' : m.is_user ? 'user' : 'assistant';
      if (options.role && options.role !== 'all' && options.role !== role) continue;
      if (options.hide_state === 'hidden' && !m.is_system) continue;
      if (options.hide_state === 'unhidden' && m.is_system) continue;

      out.push({
        message_id: i,
        name: m.name,
        role,
        is_hidden: Boolean(m.is_system),
        message: m.mes,
        data: structuredClone(m.variables?.[m.swipe_id ?? 0] ?? {}),
        extra: structuredClone(m.extra ?? {}),
        ...(options.include_swipes
          ? {
              swipe_id: m.swipe_id ?? 0,
              swipes: [...(m.swipes ?? [m.mes])],
              swipes_data: structuredClone(m.variables ?? [{}]),
            }
          : {}),
      });
    }
    return out;
  };

  setChatMessages = async (
    updates: Array<{ message_id: number; message?: string; name?: string; is_hidden?: boolean; data?: Record<string, unknown> }>,
  ) => {
    const chat = this.host.getState().chat;
    if (!chat) return;
    for (const u of updates) {
      const idx = u.message_id < 0 ? chat.messages.length + u.message_id : u.message_id;
      const target = chat.messages[idx];
      if (!target) continue;
      if (u.message !== undefined) {
        target.mes = u.message;
        if (Array.isArray(target.swipes)) target.swipes[target.swipe_id ?? 0] = u.message;
      }
      if (u.name !== undefined) target.name = u.name;
      if (u.is_hidden !== undefined) target.is_system = u.is_hidden;
      if (u.data !== undefined) {
        const sid = target.swipe_id ?? 0;
        if (!Array.isArray(target.variables)) target.variables = [];
        while (target.variables.length <= sid) target.variables.push({});
        target.variables[sid] = structuredClone(u.data);
      }
    }
    await this.host.onSaveChat(chat);
  };

  createChatMessages = async (
    items: Array<{ role: 'user' | 'assistant' | 'system'; message: string; name?: string; data?: Record<string, unknown> }>,
  ) => {
    const st = this.host.getState();
    if (!st.chat) return;
    for (const item of items) {
      const msg: ChatMessage = {
        name: item.name ?? (item.role === 'user' ? (st.persona?.name ?? 'User') : (st.card?.name ?? 'Character')),
        mes: item.message,
        is_user: item.role === 'user',
        is_system: item.role === 'system',
        send_date: new Date().toISOString(),
        swipes: [item.message],
        swipe_id: 0,
        variables: [structuredClone(item.data ?? {})],
        extra: {},
      };
      st.chat.messages.push(msg);
    }
    await this.host.onSaveChat(st.chat);
  };

  deleteChatMessages = async (ids: number[]) => {
    const chat = this.host.getState().chat;
    if (!chat) return;
    const toDelete = new Set(ids.map((id) => (id < 0 ? chat.messages.length + id : id)));
    chat.messages = chat.messages.filter((_, idx) => !toDelete.has(idx));
    await this.host.onSaveChat(chat);
  };

  // --- Preset API ---
  getPresetNames = (): string[] => this.host.getState().presets.map((p) => p.name);
  getLoadedPresetName = (): string => this.host.getState().preset?.name ?? '';

  getPreset = (nameOrInUse = 'in_use') => {
    const st = this.host.getState();
    const rec =
      nameOrInUse === 'in_use'
        ? st.preset
        : st.presets.find((p) => p.name === nameOrInUse || p.id === nameOrInUse);
    if (!rec) return null;
    return structuredClone(rec.preset);
  };

  replacePreset = async (nameOrInUse: string, presetData: Record<string, unknown>) => {
    const st = this.host.getState();
    const rec =
      nameOrInUse === 'in_use'
        ? st.preset
        : st.presets.find((p) => p.name === nameOrInUse || p.id === nameOrInUse);
    if (!rec) return false;
    rec.preset = { ...rec.preset, ...structuredClone(presetData) };
    await this.host.onSavePreset(rec);
    return true;
  };

  updatePresetWith = async (
    nameOrInUse: string,
    updater: (preset: Record<string, unknown>) => Record<string, unknown> | void,
  ) => {
    const current = this.getPreset(nameOrInUse);
    if (!current) return null;
    const returned = updater(current as unknown as Record<string, unknown>);
    const next = (returned && typeof returned === 'object' ? returned : current) as Record<string, unknown>;
    await this.replacePreset(nameOrInUse, next);
    return next;
  };

  // --- Worldbook API ---
  getWorldbookNames = (): string[] => this.host.getState().worldbooks.map((w) => w.name);

  getCharWorldbookNames = () => {
    const st = this.host.getState();
    const primary = st.worldbooks.find((w) => w.id === st.card?.linkedWorldbookId)?.name ?? null;
    const additional = (st.card?.auxWorldbookIds ?? [])
      .map((id) => st.worldbooks.find((w) => w.id === id)?.name)
      .filter((n): n is string => Boolean(n));
    return { primary, additional };
  };

  getChatWorldbookName = (): string | null => {
    const st = this.host.getState();
    const ref = st.chat?.header.chat_metadata.world_info;
    if (!ref) return null;
    return st.worldbooks.find((w) => w.id === ref || w.name === ref)?.name ?? ref;
  };

  getWorldbook = async (name: string): Promise<WorldInfoEntry[]> => {
    const book = this.host.getState().worldbooks.find((w) => w.name === name || w.id === name);
    if (!book) return [];
    return Object.values(book.entries).map((e) => structuredClone(e));
  };

  replaceWorldbook = async (name: string, entries: WorldInfoEntry[]) => {
    const book = this.host.getState().worldbooks.find((w) => w.name === name || w.id === name);
    if (!book) return false;
    const map: Record<string, WorldInfoEntry> = {};
    entries.forEach((e, idx) => {
      const uid = typeof e.uid === 'number' ? e.uid : idx;
      map[String(uid)] = { ...e, uid };
    });
    book.entries = map;
    await this.host.onSaveWorldbook(book);
    await this.eventEmit(TAVERN_EVENTS.WORLDINFO_UPDATED, name, book);
    return true;
  };

  updateWorldbookWith = async (
    name: string,
    updater: (entries: WorldInfoEntry[]) => WorldInfoEntry[] | void,
  ) => {
    const entries = await this.getWorldbook(name);
    const returned = updater(entries);
    const next = Array.isArray(returned) ? returned : entries;
    await this.replaceWorldbook(name, next);
    return next;
  };

  createWorldbook = async (name: string) => {
    return this.host.onCreateWorldbook(name);
  };

  deleteWorldbook = async (name: string) => {
    const book = this.host.getState().worldbooks.find((w) => w.name === name || w.id === name);
    if (!book) return false;
    await this.host.onDeleteWorldbook(book.id);
    return true;
  };

  // --- Regex API ---
  getTavernRegexes = (
    option: { type?: 'all' | 'global' | 'preset' | 'character'; name?: string } = { type: 'all' },
  ) => {
    const st = this.host.getState();
    const globalList = st.globalRegex.map(toTavernHelperRegex);
    const presetList = st.preset ? getPresetRegexScripts(st.preset.preset).map(toTavernHelperRegex) : [];
    const cardList = Array.isArray(st.card?.card.data.extensions?.regex_scripts)
      ? st.card!.card.data.extensions.regex_scripts.map((r, i) => toTavernHelperRegex(normalizeRegexScript(r, `c-${i}`)))
      : [];

    if (option.type === 'global') return globalList;
    if (option.type === 'preset') return presetList;
    if (option.type === 'character') return cardList;
    return [...globalList, ...presetList, ...cardList];
  };

  replaceTavernRegexes = async (
    scripts: unknown[],
    option: { type?: 'global' | 'preset' | 'character' } = { type: 'global' },
  ) => {
    const normalized = scripts.map((s, i) => normalizeRegexScript(s, `th-rx-${i}`));
    const st = this.host.getState();
    if (option.type === 'preset' && st.preset) {
      if (!st.preset.preset.extensions) st.preset.preset.extensions = {};
      st.preset.preset.extensions.regex_scripts = normalized;
      await this.host.onSavePreset(st.preset);
    } else if (option.type === 'character' && st.card) {
      st.card.card.data.extensions.regex_scripts = normalized;
      await this.host.onSaveCard(st.card);
    } else {
      await this.host.onSaveGlobalRegex(normalized);
    }
    return true;
  };

  formatAsTavernRegexedString = (
    text: string,
    placement: 'user_input' | 'ai_output' | 'slash_command' | 'world_info' | 'reasoning' | number,
    destination: 'display' | 'prompt',
    options?: { depth?: number },
  ): string => {
    const st = this.host.getState();
    const pMap: Record<string, number> = {
      user_input: REGEX_PLACEMENT.USER_INPUT,
      ai_output: REGEX_PLACEMENT.AI_OUTPUT,
      slash_command: REGEX_PLACEMENT.SLASH_COMMAND,
      world_info: REGEX_PLACEMENT.WORLD_INFO,
      reasoning: REGEX_PLACEMENT.REASONING,
    };
    const numPlacement = typeof placement === 'number' ? placement : (pMap[placement] ?? REGEX_PLACEMENT.AI_OUTPUT);
    const ordered = collectOrderedRegexScripts({
      global: st.globalRegex,
      preset: st.preset ? getPresetRegexScripts(st.preset.preset) : [],
      scoped: Array.isArray(st.card?.card.data.extensions?.regex_scripts)
        ? st.card!.card.data.extensions.regex_scripts.map((r, i) => normalizeRegexScript(r, `c-${i}`))
        : [],
    });
    const macroCtx = this.buildMacroContext();
    return getRegexedString(text, numPlacement, ordered, macroCtx, {
      isMarkdown: destination === 'display',
      isPrompt: destination === 'prompt',
      depth: options?.depth ?? null,
    }).text;
  };

  // --- Macros & Prompt Injection & Generation ---
  private buildMacroContext(): MacroContext {
    const st = this.host.getState();
    return {
      userName: st.persona?.name ?? 'User',
      charName: st.card?.name ?? 'Character',
      card: st.card?.card,
      personaDescription: st.persona?.description ?? '',
      modelName: st.modelName,
      messages: st.chat?.messages ?? [],
      variables: this.buildVarStore(),
    };
  }

  substitudeMacros = (text: string): string => evaluateMacros(text, this.buildMacroContext());
  substituteMacros = this.substitudeMacros;

  injectPrompts = (
    prompts: Array<{ id: string; content: string; position?: 'in_chat' | 'none' | 'before_prompt' | 'in_prompt'; depth?: number; role?: 'system' | 'user' | 'assistant'; order?: number; should_scan?: boolean }>,
  ) => {
    const existing = [...this.host.getState().dynamicInjections];
    for (const p of prompts) {
      const idx = existing.findIndex((x) => x.id === p.id);
      const item: DynamicPromptInjection = {
        id: p.id,
        content: p.content,
        position: p.position ?? 'in_chat',
        depth: p.depth ?? 0,
        role: p.role ?? 'system',
        order: p.order ?? 100,
        scan: p.should_scan,
      };
      if (idx >= 0) existing[idx] = item;
      else existing.push(item);
    }
    this.host.onUpdateDynamicInjections(existing);
  };

  uninjectPrompts = (ids: string[]) => {
    const removeSet = new Set(ids);
    const next = this.host.getState().dynamicInjections.filter((x) => !removeSet.has(x.id));
    this.host.onUpdateDynamicInjections(next);
  };

  generateRaw = async (config: {
    user_input?: string;
    ordered_prompts?: Array<string | { role: 'system' | 'user' | 'assistant'; content: string }>;
    generation_id?: string;
  }): Promise<string> => {
    const id = config.generation_id ?? `gen-${Date.now()}`;
    const ctrl = new AbortController();
    this.activeControllers.set(id, ctrl);
    try {
      const msgs: NormalizedMessage[] = [];
      if (Array.isArray(config.ordered_prompts)) {
        for (const p of config.ordered_prompts) {
          if (typeof p === 'object' && p && typeof p.content === 'string') {
            msgs.push({ role: p.role ?? 'system', content: this.substitudeMacros(p.content) });
          }
        }
      }
      if (config.user_input) {
        msgs.push({ role: 'user', content: this.substitudeMacros(config.user_input) });
      }
      if (msgs.length === 0) msgs.push({ role: 'user', content: 'Continue.' });
      return await this.host.onGenerateRaw(msgs, ctrl.signal);
    } finally {
      this.activeControllers.delete(id);
    }
  };

  generate = async (config: { user_input?: string } = {}): Promise<string> => {
    if (config.user_input) {
      await this.host.onSendMessage(config.user_input);
    } else {
      await this.host.onTriggerGeneration();
    }
    const msgs = this.host.getState().chat?.messages ?? [];
    return msgs.at(-1)?.mes ?? '';
  };

  stopGenerationById = async (id?: string) => {
    if (id && this.activeControllers.has(id)) {
      this.activeControllers.get(id)?.abort();
      this.activeControllers.delete(id);
    }
    await this.host.onStopGeneration(id);
  };

  // --- Slash Commands ---
  triggerSlash = async (command: string): Promise<string> => {
    const store = this.buildVarStore();
    return executeSlashCommand(command, {
      setInput: (text) => this.host.onSetInput(text),
      sendMessage: (text) => this.host.onSendMessage(text),
      sendAs: async (name, text, isUser) => {
        await this.createChatMessages([{ role: isUser ? 'user' : 'assistant', name, message: text }]);
      },
      triggerGeneration: () => this.host.onTriggerGeneration(),
      echo: (text, sev) => this.host.onToast(sev ?? 'info', text),
      getVar: (key, scope) => store.getVar(key, scope),
      setVar: (key, val, scope) => {
        store.setVar(key, val, scope);
        void this.persistVarScope(scope, store);
      },
      addVar: (key, val, scope) => {
        const res = store.addVar(key, val, scope);
        void this.persistVarScope(scope, store);
        return res;
      },
      hideMessage: async (range, hide) => {
        const list = this.getChatMessages(range);
        await this.setChatMessages(
          list.map((m) => ({ message_id: Number(m.message_id), is_hidden: hide })),
        );
      },
      deleteMessages: async (count) => {
        const chat = this.host.getState().chat;
        if (!chat) return;
        chat.messages = chat.messages.slice(0, Math.max(0, chat.messages.length - count));
        await this.host.onSaveChat(chat);
      },
      substituteMacros: (t) => this.substitudeMacros(t),
    });
  };

  // --- Toastr & Helpers ---
  toastr = {
    success: (msg: string, title?: string) => this.host.onToast('success', msg, title),
    info: (msg: string, title?: string) => this.host.onToast('info', msg, title),
    warning: (msg: string, title?: string) => this.host.onToast('warning', msg, title),
    error: (msg: string, title?: string) => this.host.onToast('error', msg, title),
    clear: () => {},
  };

  errorCatched = <T extends (...args: unknown[]) => unknown>(fn: T): T => {
    return (async (...args: unknown[]) => {
      try {
        return await fn(...args);
      } catch (err) {
        console.error('[TavernHelper] Script error:', err);
        this.toastr.error((err as Error)?.message ?? String(err), '酒馆助手脚本错误');
        return undefined;
      }
    }) as unknown as T;
  };

  /** Build SillyTavern.getContext() compatibility object */
  getSillyTavernContext = () => {
    const st = this.host.getState();
    return {
      chat: st.chat?.messages ?? [],
      chatId: st.chat?.id ?? '',
      chatMetadata: st.chat?.header.chat_metadata ?? {},
      name1: st.persona?.name ?? 'User',
      name2: st.card?.name ?? 'Character',
      characters: st.card ? [st.card.card] : [],
      characterId: st.card ? 0 : undefined,
      substituteParams: (text: string) => this.substitudeMacros(text),
      executeSlashCommandsWithOptions: (cmd: string) => this.triggerSlash(cmd),
      eventSource: {
        on: this.eventOn,
        once: this.eventOnce,
        emit: this.eventEmit,
        removeListener: this.eventRemoveListener,
      },
      event_types: TAVERN_EVENTS,
      saveChat: async () => {
        if (st.chat) await this.host.onSaveChat(st.chat);
      },
      lodash: { get: lodashGet, set: lodashSet, unset: lodashUnset, merge: lodashMerge },
    };
  };

  /** Export complete bridge API surface consumed by host window & iframe runtimes */
  toPublicApi() {
    return {
      // Event bus
      eventOn: this.eventOn,
      eventOnce: this.eventOnce,
      eventEmit: this.eventEmit,
      eventRemoveListener: this.eventRemoveListener,
      eventClearEvent: this.eventClearEvent,
      eventClearAll: this.eventClearAll,
      tavern_events: TAVERN_EVENTS,
      iframe_events: IFRAME_EVENTS,

      // Variables
      getVariables: this.getVariables,
      replaceVariables: this.replaceVariables,
      insertOrAssignVariables: this.insertOrAssignVariables,
      updateVariablesWith: this.updateVariablesWith,
      deleteVariable: this.deleteVariable,

      // Chat
      getLastMessageId: this.getLastMessageId,
      getCurrentMessageId: this.getLastMessageId,
      getChatMessages: this.getChatMessages,
      setChatMessages: this.setChatMessages,
      createChatMessages: this.createChatMessages,
      deleteChatMessages: this.deleteChatMessages,

      // Presets
      getPreset: this.getPreset,
      getPresetNames: this.getPresetNames,
      getLoadedPresetName: this.getLoadedPresetName,
      replacePreset: this.replacePreset,
      updatePresetWith: this.updatePresetWith,

      // Worldbook
      getWorldbookNames: this.getWorldbookNames,
      getWorldbook: this.getWorldbook,
      replaceWorldbook: this.replaceWorldbook,
      updateWorldbookWith: this.updateWorldbookWith,
      createWorldbook: this.createWorldbook,
      deleteWorldbook: this.deleteWorldbook,
      getCharWorldbookNames: this.getCharWorldbookNames,
      getChatWorldbookName: this.getChatWorldbookName,

      // Regex
      getTavernRegexes: this.getTavernRegexes,
      replaceTavernRegexes: this.replaceTavernRegexes,
      formatAsTavernRegexedString: this.formatAsTavernRegexedString,

      // Generation & Macros & Slash
      substitudeMacros: this.substitudeMacros,
      substituteMacros: this.substituteMacros,
      injectPrompts: this.injectPrompts,
      uninjectPrompts: this.uninjectPrompts,
      generate: this.generate,
      generateRaw: this.generateRaw,
      stopGenerationById: this.stopGenerationById,
      triggerSlash: this.triggerSlash,

      // UI Helpers
      toastr: this.toastr,
      errorCatched: this.errorCatched,
      SillyTavern: { getContext: this.getSillyTavernContext },
    };
  }

  /** Attach globals onto host window while RP panel is mounted; returns clean disposer */
  attachToHostWindow(win: Window & Record<string, unknown>): () => void {
    const api = this.toPublicApi();
    const prevBridge = win.__DSH_TAVERN_BRIDGE__;
    const prevHelper = win.TavernHelper;
    const prevSlash = win.triggerSlash;
    const prevST = win.SillyTavern;
    const prevToastr = win.toastr;

    win.__DSH_TAVERN_BRIDGE__ = api;
    win.TavernHelper = api;
    win.triggerSlash = api.triggerSlash;
    win.SillyTavern = api.SillyTavern;
    win.toastr = api.toastr;

    return () => {
      this.eventClearAll();
      win.__DSH_TAVERN_BRIDGE__ = prevBridge;
      win.TavernHelper = prevHelper;
      win.triggerSlash = prevSlash;
      win.SillyTavern = prevST;
      win.toastr = prevToastr;
    };
  }
}
