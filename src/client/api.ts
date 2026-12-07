import type {
  AppSettings,
  BootstrapPayload,
  CharacterRecord,
  ChatDocument,
  ChatSummary,
  DryRunResult,
  DynamicPromptInjection,
  GenerationType,
  LlmChannelProfile,
  LlmChannelPublicDTO,
  NormalizedMessage,
  PersonaRecord,
  PresetContinueSettingsPatch,
  PresetPromptUpdatePatch,
  PresetRecord,
  RegexScriptData,
  StreamEvent,
  TrustState,
  WorldInfoBook,
} from '../shared/types.js';

export function resolveTavernApiUrl(path: string): string {
  const clean = path.startsWith('/') ? path : `/${path}`;
  const full = clean.startsWith('/sillytavern/api') ? clean : `/sillytavern/api${clean}`;
  if (typeof document !== 'undefined' && typeof document.baseURI === 'string' && document.baseURI) {
    try {
      return new URL(full.replace(/^\/+/, ''), document.baseURI).href;
    } catch {
      // fall back to root-relative path
    }
  }
  return full;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(resolveTavernApiUrl(path), {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
    }
  }
  if (!res.ok) {
    const msg = (data as { error?: string })?.error ?? `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export const tavernApi = {
  bootstrap: () => requestJson<BootstrapPayload>('/bootstrap'),

  saveSettings: (patch: Partial<AppSettings>) =>
    requestJson<AppSettings>('/settings', { method: 'PUT', body: JSON.stringify(patch) }),

  // Cards
  importCardFile: (file: File) => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    return requestJson<{
      card: CharacterRecord;
      chat: ChatDocument;
      linkedWorldbookId?: string;
      sourceFormat: string;
    }>('/import/card', { method: 'POST', body: fd });
  },
  updateCard: (id: string, patch: Partial<CharacterRecord>) =>
    requestJson<CharacterRecord>(`/cards/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  deleteCard: (id: string) =>
    requestJson<{ ok: boolean }>(`/cards/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  avatarUrl: (id: string) => resolveTavernApiUrl(`/cards/${encodeURIComponent(id)}/avatar`),
  exportCardUrl: (id: string, format: 'png' | 'json' = 'png') =>
    resolveTavernApiUrl(`/cards/${encodeURIComponent(id)}/export?format=${format}`),

  // Presets
  importPresetFile: (file: File) => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    return requestJson<PresetRecord>('/import/preset', { method: 'POST', body: fd });
  },
  updatePreset: (id: string, patch: Partial<PresetRecord>) =>
    requestJson<PresetRecord>(`/presets/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  togglePresetPrompt: (id: string, identifier: string, enabled?: boolean) =>
    requestJson<PresetRecord>(`/presets/${encodeURIComponent(id)}/toggle-prompt`, {
      method: 'POST',
      body: JSON.stringify({ identifier, enabled }),
    }),
  updatePresetPrompt: (id: string, identifier: string, patch: PresetPromptUpdatePatch) =>
    requestJson<PresetRecord>(
      `/presets/${encodeURIComponent(id)}/prompts/${encodeURIComponent(identifier)}`,
      {
        method: 'PUT',
        body: JSON.stringify(patch),
      },
    ),
  updatePresetContinue: (id: string, patch: PresetContinueSettingsPatch) =>
    requestJson<PresetRecord>(`/presets/${encodeURIComponent(id)}/continue`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  deletePreset: (id: string) =>
    requestJson<{ ok: boolean }>(`/presets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  exportPresetUrl: (id: string) => resolveTavernApiUrl(`/presets/${encodeURIComponent(id)}/export`),

  // Worldbooks
  importWorldbookFile: (file: File) => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    return requestJson<WorldInfoBook>('/import/worldbook', { method: 'POST', body: fd });
  },
  createWorldbook: (name: string, entries: WorldInfoBook['entries'] = {}) =>
    requestJson<WorldInfoBook>('/worldbooks', {
      method: 'POST',
      body: JSON.stringify({ name, book: { entries } }),
    }),
  updateWorldbook: (id: string, patch: Partial<WorldInfoBook>) =>
    requestJson<WorldInfoBook>(`/worldbooks/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  deleteWorldbook: (id: string) =>
    requestJson<{ ok: boolean }>(`/worldbooks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  exportWorldbookUrl: (id: string) => resolveTavernApiUrl(`/worldbooks/${encodeURIComponent(id)}/export`),

  // Regex
  importRegexFile: (file: File) => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    return requestJson<RegexScriptData[]>('/import/regex', { method: 'POST', body: fd });
  },
  saveGlobalRegex: (scripts: RegexScriptData[]) =>
    requestJson<RegexScriptData[]>('/regex/global', { method: 'PUT', body: JSON.stringify(scripts) }),
  savePresetRegex: (presetId: string, scripts: RegexScriptData[]) =>
    requestJson<RegexScriptData[]>(`/regex/preset/${encodeURIComponent(presetId)}`, {
      method: 'PUT',
      body: JSON.stringify(scripts),
    }),
  saveCardRegex: (cardId: string, scripts: RegexScriptData[]) =>
    requestJson<RegexScriptData[]>(`/regex/card/${encodeURIComponent(cardId)}`, {
      method: 'PUT',
      body: JSON.stringify(scripts),
    }),

  // Personas & Global Vars & Trust
  savePersonas: (personas: PersonaRecord[]) =>
    requestJson<PersonaRecord[]>('/personas', { method: 'PUT', body: JSON.stringify(personas) }),
  saveGlobalVariables: (vars: Record<string, unknown>) =>
    requestJson<Record<string, unknown>>('/variables/global', {
      method: 'PUT',
      body: JSON.stringify(vars),
    }),
  setTrust: (kind: 'card' | 'preset', id: string, name: string, trusted: boolean) =>
    requestJson<TrustState>('/trust', {
      method: 'POST',
      body: JSON.stringify({ kind, id, name, trusted }),
    }),

  // Channels
  listChannels: () => requestJson<LlmChannelPublicDTO[]>('/channels'),
  saveChannel: (profile: Partial<LlmChannelProfile>) =>
    requestJson<LlmChannelPublicDTO[]>('/channels', { method: 'POST', body: JSON.stringify(profile) }),
  deleteChannel: (id: string) =>
    requestJson<LlmChannelPublicDTO[]>(`/channels/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testChannel: (channelId: string, model: string) =>
    requestJson<{ ok: boolean; reply?: string; error?: string; latencyMs: number }>('/channels/test', {
      method: 'POST',
      body: JSON.stringify({ channelId, model }),
    }),

  // Chats
  listChats: (cardId: string) => requestJson<ChatSummary[]>(`/chats/${encodeURIComponent(cardId)}`),
  createChat: (cardId: string, title?: string) =>
    requestJson<ChatDocument>(`/chats/${encodeURIComponent(cardId)}`, {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),
  getChat: (cardId: string, chatId: string) =>
    requestJson<ChatDocument>(`/chats/${encodeURIComponent(cardId)}/${encodeURIComponent(chatId)}`),
  saveChat: (doc: ChatDocument) =>
    requestJson<ChatDocument>(`/chats/${encodeURIComponent(doc.cardId)}/${encodeURIComponent(doc.id)}`, {
      method: 'PUT',
      body: JSON.stringify(doc),
    }),
  deleteChat: (cardId: string, chatId: string) =>
    requestJson<{ ok: boolean }>(`/chats/${encodeURIComponent(cardId)}/${encodeURIComponent(chatId)}`, {
      method: 'DELETE',
    }),
  branchChat: (cardId: string, chatId: string, messageIndex: number, swipeId?: number) =>
    requestJson<ChatDocument>(
      `/chats/${encodeURIComponent(cardId)}/${encodeURIComponent(chatId)}/branch`,
      { method: 'POST', body: JSON.stringify({ messageIndex, swipeId }) },
    ),
  importChatFile: (cardId: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    return requestJson<ChatDocument>(`/import/chat/${encodeURIComponent(cardId)}`, {
      method: 'POST',
      body: fd,
    });
  },
  exportChatUrl: (cardId: string, chatId: string) =>
    resolveTavernApiUrl(`/chats/${encodeURIComponent(cardId)}/${encodeURIComponent(chatId)}/export`),

  // Generation
  dryRun: (params: {
    cardId: string;
    chatId: string;
    presetId?: string;
    generationType?: GenerationType;
    userInput?: string;
    quietPrompt?: string;
    dynamicInjections?: DynamicPromptInjection[];
  }) =>
    requestJson<DryRunResult>('/generate/dry-run', { method: 'POST', body: JSON.stringify(params) }),

  stopGeneration: (requestId?: string) =>
    requestJson<{ ok: boolean }>('/generate/stop', {
      method: 'POST',
      body: JSON.stringify({ requestId }),
    }),

  async streamGenerate(
    params: {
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
    },
    onEvent: (evt: StreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const res = await fetch(resolveTavernApiUrl('/generate/stream'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(params),
      signal,
    });

    if (!res.ok || !res.body) {
      const txt = await res.text().catch(() => '');
      let msg = `HTTP ${res.status}`;
      try {
        msg = (JSON.parse(txt) as { error?: string }).error || msg;
      } catch {
        if (txt) msg = txt.slice(0, 300);
      }
      onEvent({ type: 'error', error: msg });
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let idx: number;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            const jsonStr = line.slice(5).trim();
            if (!jsonStr) continue;
            try {
              onEvent(JSON.parse(jsonStr) as StreamEvent);
            } catch {
              // ignore malformed SSE chunk
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  },
};
