import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  REGEX_PLACEMENT,
  type AppSettings,
  type BootstrapPayload,
  type CharacterRecord,
  type ChatDocument,
  type ChatMessage,
  type DryRunResult,
  type DynamicPromptInjection,
  type GenerationType,
  type LlmChannelProfile,
  type PersonaRecord,
  type PresetRecord,
  type RegexScriptData,
  type TavernHelperScript,
  type WorldInfoBook,
} from '../../shared/types.js';
import { extractTavernHelperFromExtension } from '../../core/card/parser.js';
import { switchMessageSwipe } from '../../core/chat/jsonl.js';
import { evaluateMacros, type MacroContext } from '../../core/macro/engine.js';
import { VariableStore } from '../../core/macro/variables.js';
import { getPresetRegexScripts, getPresetTavernHelper } from '../../core/preset/parser.js';
import {
  collectOrderedRegexScripts,
  getRegexedString,
  normalizeRegexScript,
} from '../../core/regex/engine.js';
import { tavernApi } from '../api.js';
import { MessageContent } from '../renderer/MessageContent.js';
import { TAVERN_EVENTS, TavernHelperBridge } from '../tavern-helper/bridge.js';
import { ScriptHost } from '../tavern-helper/ScriptHost.js';
import { PromptInspectorModal } from './PromptInspectorModal.js';
import { ModelPickerPopover } from './ModelPickerPopover.js';
import { RightDrawer, type DrawerTab } from './RightDrawer.js';

interface ToastItem {
  id: number;
  level: 'success' | 'info' | 'warning' | 'error';
  title?: string;
  message: string;
}

export interface TavernWorkspaceProps {
  hostMode?: 'dsh' | 'standalone';
}

/**
 * Compute horizontal left inset (px) needed by the unified topbar so it never collides with
 * macOS window traffic lights or DSH's floating sidebar controls (`[|]` + new-chat button)
 * when DSH's outer sidebar is collapsed or animating shut.
 * Pure geometry on `rootEl` only (zero DOM scans, zero React re-renders).
 */
export function computeHostTopLeftInset(params: {
  rootEl: HTMLElement;
  hostMode: 'dsh' | 'standalone';
  isMac: boolean;
}): number {
  const { rootEl, hostMode, isMac } = params;
  if (hostMode !== 'dsh') return 0;

  const rootRect = rootEl.getBoundingClientRect();
  // No overlap if the plugin starts below a host titlebar.
  if (rootRect.top >= 44) return 0;

  // macOS Desktop: traffic lights (~0..80) + sidebar toggle + new-chat button (~88..160) + 16px gap = 176px.
  // Non-macOS DSH: sidebar toggle + new-chat button (~0..82) + 14px gap = 96px.
  const safeRight = isMac ? 176 : 96;
  if (rootRect.left >= safeRight) return 0;

  return Math.max(0, Math.ceil(safeRight - rootRect.left));
}

export const TavernWorkspace: React.FC<TavernWorkspaceProps> = ({ hostMode = 'standalone' }) => {
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [leftOpen, setLeftOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('preset');
  const [inputText, setInputText] = useState('');
  const [generating, setGenerating] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingReasoning, setStreamingReasoning] = useState('');
  const [streamingTargetIdx, setStreamingTargetIdx] = useState<number | null>(null);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editingText, setEditingText] = useState('');
  const [confirmDeleteChatId, setConfirmDeleteChatId] = useState<string | null>(null);
  const [inspectorResult, setInspectorResult] = useState<DryRunResult | null>(null);
  const [dynamicInjections, setDynamicInjections] = useState<DynamicPromptInjection[]>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const rootRef = useRef<HTMLDivElement>(null);
  const cardFileRef = useRef<HTMLInputElement>(null);
  const chatImportRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef<string | null>(null);
  const toastIdRef = useRef(1);
  const confirmDeleteTimerRef = useRef<number | null>(null);

  const pushToast = useCallback(
    (level: 'success' | 'info' | 'warning' | 'error', message: string, title?: string) => {
      const id = toastIdRef.current++;
      setToasts((prev) => [...prev, { id, level, title, message }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, level === 'error' ? 7000 : 4000);
    },
    [],
  );

  const refreshBootstrap = useCallback(async (): Promise<BootstrapPayload | undefined> => {
    try {
      const boot = await tavernApi.bootstrap();
      setData(boot);
      return boot;
    } catch (err) {
      pushToast('error', `初始化加载失败：${(err as Error).message}`);
      return undefined;
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void refreshBootstrap();
    return () => {
      if (confirmDeleteTimerRef.current !== null) {
        window.clearTimeout(confirmDeleteTimerRef.current);
      }
    };
  }, [refreshBootstrap]);

  // Synchronously update `--st-safe-left` directly on the root DOM node (before paint & on every
  // ResizeObserver tick) with zero React state updates and zero transition lag, so the topbar
  // tracks DSH sidebar collapse pixel-for-pixel without flicker or main-thread jank.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    if (hostMode !== 'dsh') {
      el.style.removeProperty('--st-safe-left');
      return;
    }

    const isMac =
      typeof navigator !== 'undefined' &&
      /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

    let lastInset = -1;
    const applyInset = () => {
      const next = computeHostTopLeftInset({ rootEl: el, hostMode, isMac });
      if (next !== lastInset) {
        lastInset = next;
        el.style.setProperty('--st-safe-left', next > 0 ? `${next}px` : '0px');
      }
    };

    applyInset();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(applyInset) : null;
    ro?.observe(el);
    window.addEventListener('resize', applyInset);

    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', applyInset);
    };
  }, [hostMode, loading]);

  // Derived active records
  const settings = data?.settings;
  const activeCard = useMemo(
    () => data?.cards.find((c) => c.id === settings?.activeCardId),
    [data?.cards, settings?.activeCardId],
  );
  const activePreset = useMemo(
    () => data?.presets.find((p) => p.id === settings?.activePresetId) ?? data?.presets[0],
    [data?.presets, settings?.activePresetId],
  );
  const activePersona = useMemo(
    () => data?.personas.find((p) => p.id === settings?.activePersonaId) ?? data?.personas[0],
    [data?.personas, settings?.activePersonaId],
  );
  const activeChannel = useMemo(
    () => data?.channels.find((c) => c.id === settings?.activeChannelId) ?? data?.channels[0],
    [data?.channels, settings?.activeChannelId],
  );
  const activeChat = data?.activeChat;

  // Compute ordered display regex scripts
  const orderedRegex = useMemo(() => {
    if (!data) return [];
    const presetRx = activePreset ? getPresetRegexScripts(activePreset.preset) : [];
    const cardRx = Array.isArray(activeCard?.card.data.extensions?.regex_scripts)
      ? activeCard!.card.data.extensions.regex_scripts.map((r, i) => normalizeRegexScript(r, `card-rx-${i}`))
      : [];
    return collectOrderedRegexScripts({
      global: data.globalRegex,
      preset: presetRx,
      scoped: cardRx,
    });
  }, [data, activePreset, activeCard]);

  // Trust checks
  const presetTrusted = Boolean(activePreset && data?.trust.trustedPresets[activePreset.id]);
  const cardTrusted = Boolean(activeCard && data?.trust.trustedCards[activeCard.id]);
  const scriptsTrusted = presetTrusted || cardTrusted;

  const presetThScripts = useMemo(
    () => (activePreset ? getPresetTavernHelper(activePreset.preset)?.scripts ?? [] : []),
    [activePreset],
  );
  const cardThScripts = useMemo(
    () =>
      activeCard
        ? extractTavernHelperFromExtension(activeCard.card.data.extensions?.tavern_helper)?.scripts ?? []
        : [],
    [activeCard],
  );

  const hasUntrustedScripts =
    (presetThScripts.some((s) => s.enabled) && !presetTrusted) ||
    (cardThScripts.some((s) => s.enabled) && !cardTrusted);

  const activeBackgroundScripts = useMemo(() => {
    const list: Array<{ script: TavernHelperScript; scopeKey: string }> = [];
    if (activePreset && presetTrusted) {
      for (const s of presetThScripts) list.push({ script: s, scopeKey: `preset:${activePreset.id}` });
    }
    if (activeCard && cardTrusted) {
      for (const s of cardThScripts) list.push({ script: s, scopeKey: `card:${activeCard.id}` });
    }
    for (const s of settings?.globalScripts ?? []) {
      list.push({ script: s, scopeKey: 'global' });
    }
    return list;
  }, [activePreset, presetTrusted, presetThScripts, activeCard, cardTrusted, cardThScripts, settings?.globalScripts]);

  // Sync synthetic DOM `input` event on `#send_textarea` (dispatched by TavernHelper scripts like
  // `TG-行动选项美化`), while ignoring trusted real-user IME events so CJK composition is never disrupted.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const onNativeInput = (evt: Event) => {
      if (evt.isTrusted) return;
      setInputText(el.value);
    };
    el.addEventListener('input', onNativeInput);
    return () => el.removeEventListener('input', onNativeInput);
  }, [loading]);

  // Ref for latest state consumed by TavernHelperBridge
  const stateRef = useRef({
    data,
    activeCard,
    activeChat,
    activePreset,
    activePersona,
    dynamicInjections,
  });
  stateRef.current = {
    data,
    activeCard,
    activeChat,
    activePreset,
    activePersona,
    dynamicInjections,
  };

  // --- Core Actions ---
  const handleUpdateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    const saved = await tavernApi.saveSettings(patch);
    setData((prev) => (prev ? { ...prev, settings: saved } : prev));
  }, []);

  const handleSaveChat = useCallback(async (chat: ChatDocument) => {
    const saved = await tavernApi.saveChat(chat);
    setData((prev) => {
      if (!prev) return prev;
      const summaries = prev.chatsByCard[saved.cardId] ?? [];
      const last = saved.messages.at(-1);
      const nextSummary = {
        id: saved.id,
        cardId: saved.cardId,
        title: saved.title,
        messageCount: saved.messages.length,
        lastMessagePreview: (last?.mes ?? '').slice(0, 120),
        updatedAt: saved.updatedAt,
        mainChat: saved.header.chat_metadata.main_chat,
      };
      const exists = summaries.some((s) => s.id === saved.id);
      return {
        ...prev,
        activeChat: prev.activeChat?.id === saved.id ? saved : prev.activeChat,
        chatsByCard: {
          ...prev.chatsByCard,
          [saved.cardId]: exists
            ? summaries.map((s) => (s.id === saved.id ? nextSummary : s))
            : [nextSummary, ...summaries],
        },
      };
    });
  }, []);

  const bridgeRef = useRef<TavernHelperBridge | null>(null);

  const runGeneration = useCallback(
    async (genType: GenerationType, userInput?: string) => {
      const cur = stateRef.current;
      if (!cur.activeCard || !cur.activeChat || !cur.data) {
        pushToast('warning', '请先导入并选择一个角色卡');
        return;
      }
      if (generating) return;

      const reqId = `req-${Date.now()}`;
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      requestIdRef.current = reqId;
      setGenerating(true);
      setStreamingText('');
      setStreamingReasoning('');
      setStreamingTargetIdx(null);

      await bridgeRef.current?.eventEmit(TAVERN_EVENTS.GENERATION_STARTED, genType);

      let accText = '';
      let accReason = '';
      let flushTimer: number | null = null;
      let throttleMs = 90;

      const flushStreamUi = () => {
        flushTimer = null;
        setStreamingText(accText);
        setStreamingReasoning(accReason);
      };

      const scheduleStreamUi = () => {
        if (flushTimer !== null) return;
        flushTimer = window.setTimeout(flushStreamUi, throttleMs);
      };

      try {
        await tavernApi.streamGenerate(
          {
            requestId: reqId,
            cardId: cur.activeCard.id,
            chatId: cur.activeChat.id,
            presetId: cur.activePreset?.id,
            channelId: cur.data.settings.activeChannelId,
            model: cur.data.settings.activeModel,
            generationType: genType,
            userInput,
            dynamicInjections: cur.dynamicInjections,
          },
          (evt) => {
            if (evt.type === 'meta') {
              setStreamingTargetIdx(evt.targetMessageIndex);
              if (userInput !== undefined && genType === 'normal') {
                // Optimistically show user message in chat immediately
                setData((prev) => {
                  if (!prev?.activeChat) return prev;
                  const last = prev.activeChat.messages.at(-1);
                  if (last?.is_user && last.mes === userInput) return prev;
                  return {
                    ...prev,
                    activeChat: {
                      ...prev.activeChat,
                      messages: [
                        ...prev.activeChat.messages,
                        {
                          name: cur.activePersona?.name ?? 'User',
                          mes: userInput,
                          is_user: true,
                          send_date: new Date().toISOString(),
                        },
                      ],
                    },
                  };
                });
              }
            } else if (evt.type === 'reasoning_delta') {
              accReason += evt.delta;
              scheduleStreamUi();
            } else if (evt.type === 'text_delta') {
              accText += evt.delta;
              // Adaptive throttle for very long streaming replies (>6k chars) to keep CPU negligible
              if (accText.length > 6000 && throttleMs < 180) throttleMs = 180;
              scheduleStreamUi();
            } else if (evt.type === 'done') {
              if (flushTimer !== null) {
                window.clearTimeout(flushTimer);
                flushTimer = null;
              }
              setData((prev) => {
                if (!prev) return prev;
                if (!evt.chat?.id) return { ...prev, activeChat: evt.chat };
                const summaries = prev.chatsByCard[evt.chat.cardId] ?? [];
                const last = evt.chat.messages.at(-1);
                const nextSummary = {
                  id: evt.chat.id,
                  cardId: evt.chat.cardId,
                  title: evt.chat.title,
                  messageCount: evt.chat.messages.length,
                  lastMessagePreview: (last?.mes ?? '').slice(0, 120),
                  updatedAt: evt.chat.updatedAt,
                  mainChat: evt.chat.header.chat_metadata.main_chat,
                };
                const exists = summaries.some((s) => s.id === evt.chat.id);
                return {
                  ...prev,
                  activeChat: evt.chat,
                  chatsByCard: {
                    ...prev.chatsByCard,
                    [evt.chat.cardId]: exists
                      ? summaries.map((s) => (s.id === evt.chat.id ? nextSummary : s))
                      : [nextSummary, ...summaries],
                  },
                };
              });
              void bridgeRef.current?.eventEmit(TAVERN_EVENTS.MESSAGE_RECEIVED, evt.messageIndex);
              void bridgeRef.current?.eventEmit(TAVERN_EVENTS.GENERATION_ENDED, evt.messageIndex);
            } else if (evt.type === 'error') {
              pushToast('error', evt.error, '生成失败');
            }
          },
          ctrl.signal,
        );
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          pushToast('error', (err as Error).message, '请求异常');
        }
      } finally {
        if (flushTimer !== null) {
          window.clearTimeout(flushTimer);
          flushTimer = null;
        }
        setGenerating(false);
        setStreamingText('');
        setStreamingReasoning('');
        setStreamingTargetIdx(null);
        abortRef.current = null;
        requestIdRef.current = null;
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }
    },
    [generating, pushToast],
  );

  // Mount TavernHelperBridge onto window while RP Workspace is active
  useEffect(() => {
    const bridge = new TavernHelperBridge({
      getState: () => {
        const s = stateRef.current;
        return {
          card: s.activeCard,
          chat: s.activeChat,
          preset: s.activePreset,
          presets: s.data?.presets ?? [],
          worldbooks: s.data?.worldbooks ?? [],
          globalRegex: s.data?.globalRegex ?? [],
          globalVariables: s.data?.globalVariables ?? {},
          persona: s.activePersona,
          modelName: s.data?.settings.activeModel,
          dynamicInjections: s.dynamicInjections,
        };
      },
      onSaveGlobalVariables: async (vars) => {
        const saved = await tavernApi.saveGlobalVariables(vars);
        setData((prev) => (prev ? { ...prev, globalVariables: saved } : prev));
      },
      onSaveChat: handleSaveChat,
      onSavePreset: async (rec) => {
        const saved = await tavernApi.updatePreset(rec.id, rec);
        setData((prev) =>
          prev ? { ...prev, presets: prev.presets.map((p) => (p.id === saved.id ? saved : p)) } : prev,
        );
      },
      onSaveCard: async (rec) => {
        const saved = await tavernApi.updateCard(rec.id, rec);
        setData((prev) =>
          prev ? { ...prev, cards: prev.cards.map((c) => (c.id === saved.id ? saved : c)) } : prev,
        );
      },
      onSaveWorldbook: async (book) => {
        const saved = await tavernApi.updateWorldbook(book.id, book);
        setData((prev) =>
          prev
            ? { ...prev, worldbooks: prev.worldbooks.map((w) => (w.id === saved.id ? saved : w)) }
            : prev,
        );
      },
      onCreateWorldbook: async (name) => {
        const created = await tavernApi.createWorldbook(name);
        setData((prev) => (prev ? { ...prev, worldbooks: [created, ...prev.worldbooks] } : prev));
        return created;
      },
      onDeleteWorldbook: async (id) => {
        await tavernApi.deleteWorldbook(id);
        setData((prev) =>
          prev ? { ...prev, worldbooks: prev.worldbooks.filter((w) => w.id !== id) } : prev,
        );
      },
      onSaveGlobalRegex: async (scripts) => {
        const saved = await tavernApi.saveGlobalRegex(scripts);
        setData((prev) => (prev ? { ...prev, globalRegex: saved } : prev));
      },
      onUpdateDynamicInjections: setDynamicInjections,
      onSetInput: (text) => {
        setInputText(text);
        if (textareaRef.current) textareaRef.current.value = text;
      },
      onSendMessage: async (text) => {
        setInputText('');
        await runGeneration('normal', text);
      },
      onTriggerGeneration: async () => {
        await runGeneration('normal');
      },
      onGenerateRaw: async (messages, signal) => {
        const s = stateRef.current;
        let out = '';
        await tavernApi.streamGenerate(
          {
            cardId: s.activeCard?.id ?? '',
            chatId: s.activeChat?.id ?? '',
            presetId: s.activePreset?.id,
            channelId: s.data?.settings.activeChannelId,
            model: s.data?.settings.activeModel,
            rawMessages: messages,
            saveToChat: false,
          },
          (evt) => {
            if (evt.type === 'text_delta') out += evt.delta;
          },
          signal,
        );
        return out;
      },
      onStopGeneration: async (id) => {
        abortRef.current?.abort();
        await tavernApi.stopGeneration(id ?? requestIdRef.current ?? undefined);
      },
      onToast: pushToast,
    });

    bridgeRef.current = bridge;
    const detach = bridge.attachToHostWindow(window as unknown as Window & Record<string, unknown>);
    return () => {
      detach();
      bridgeRef.current = null;
    };
  }, [handleSaveChat, pushToast, runGeneration]);

  // --- UI Event Handlers ---
  const handleSend = async () => {
    const text = (textareaRef.current?.value ?? inputText).trim();
    if (!text && !activeChat) return;
    setInputText('');
    if (textareaRef.current) textareaRef.current.value = '';
    await runGeneration('normal', text || undefined);
  };

  const handleStop = async () => {
    abortRef.current?.abort();
    await tavernApi.stopGeneration(requestIdRef.current ?? undefined);
  };

  const handleImportCard = async (file: File) => {
    try {
      const res = await tavernApi.importCardFile(file);
      pushToast('success', `已导入角色卡「${res.card.name}」(${res.sourceFormat})`);
      await refreshBootstrap();
    } catch (err) {
      pushToast('error', `导入角色卡失败：${(err as Error).message}`);
    }
  };

  const handleSelectCard = async (card: CharacterRecord) => {
    if (!data) return;
    const chats = data.chatsByCard[card.id] ?? [];
    let chat: ChatDocument;
    if (chats[0]) {
      chat = await tavernApi.getChat(card.id, chats[0].id);
    } else {
      chat = await tavernApi.createChat(card.id);
    }
    const nextSettings = await tavernApi.saveSettings({
      activeCardId: card.id,
      activeChatId: chat.id,
    });
    setData((prev) => (prev ? { ...prev, settings: nextSettings, activeChat: chat } : prev));
    void bridgeRef.current?.eventEmit(TAVERN_EVENTS.CHAT_CHANGED, chat.id);
  };

  const handleSelectChat = async (cardId: string, chatId: string) => {
    const chat = await tavernApi.getChat(cardId, chatId);
    const nextSettings = await tavernApi.saveSettings({ activeCardId: cardId, activeChatId: chat.id });
    setData((prev) => (prev ? { ...prev, settings: nextSettings, activeChat: chat } : prev));
    void bridgeRef.current?.eventEmit(TAVERN_EVENTS.CHAT_CHANGED, chat.id);
  };

  const handleNewChat = async () => {
    if (!activeCard) return;
    const chat = await tavernApi.createChat(activeCard.id);
    await refreshBootstrap();
    setData((prev) => (prev ? { ...prev, activeChat: chat } : prev));
    pushToast('info', '已新建对话');
  };

  const handleRequestDeleteChat = (chatId: string) => {
    if (confirmDeleteTimerRef.current !== null) {
      window.clearTimeout(confirmDeleteTimerRef.current);
      confirmDeleteTimerRef.current = null;
    }
    setConfirmDeleteChatId(chatId);
    confirmDeleteTimerRef.current = window.setTimeout(() => {
      setConfirmDeleteChatId((cur) => (cur === chatId ? null : cur));
      confirmDeleteTimerRef.current = null;
    }, 3500);
  };

  const handleDeleteChat = async (cardId: string, chatId: string, title: string) => {
    if (confirmDeleteTimerRef.current !== null) {
      window.clearTimeout(confirmDeleteTimerRef.current);
      confirmDeleteTimerRef.current = null;
    }
    setConfirmDeleteChatId(null);

    const deletingActive = activeChat?.id === chatId;
    if (deletingActive && generating) {
      abortRef.current?.abort();
      if (requestIdRef.current) {
        void tavernApi.stopGeneration(requestIdRef.current).catch(() => {});
      }
    }

    try {
      await tavernApi.deleteChat(cardId, chatId);
      if (deletingActive) {
        setEditingIdx(null);
      }
      const fresh = await refreshBootstrap();
      if (deletingActive) {
        void bridgeRef.current?.eventEmit(TAVERN_EVENTS.CHAT_CHANGED, fresh?.activeChat?.id ?? '');
      }
      pushToast('info', `已删除对话「${title}」`);
    } catch (err) {
      pushToast('error', `删除对话失败：${(err as Error).message}`);
    }
  };

  const handleSwipe = async (msgIdx: number, delta: number) => {
    if (!activeChat) return;
    const msg = activeChat.messages[msgIdx];
    if (!msg) return;
    const swipes = msg.swipes ?? [msg.mes];
    const curSwipe = msg.swipe_id ?? 0;
    const nextSwipe = curSwipe + delta;

    // Swiping right past last swipe on the final AI message generates a new swipe!
    if (nextSwipe >= swipes.length && msgIdx === activeChat.messages.length - 1 && !msg.is_user) {
      await runGeneration('swipe');
      return;
    }

    if (nextSwipe < 0 || nextSwipe >= swipes.length) return;
    const clone = structuredClone(activeChat);
    switchMessageSwipe(clone.messages[msgIdx], nextSwipe);
    await handleSaveChat(clone);
    void bridgeRef.current?.eventEmit(TAVERN_EVENTS.MESSAGE_SWIPED, msgIdx);
  };

  const handleCommitEdit = async (msgIdx: number) => {
    if (!activeChat) return;
    const clone = structuredClone(activeChat);
    const msg = clone.messages[msgIdx];
    if (!msg) return;
    msg.mes = editingText;
    if (Array.isArray(msg.swipes)) msg.swipes[msg.swipe_id ?? 0] = editingText;
    clone.header.chat_metadata.tainted = true;
    await handleSaveChat(clone);
    setEditingIdx(null);
    void bridgeRef.current?.eventEmit(TAVERN_EVENTS.MESSAGE_EDITED, msgIdx);
  };

  const handleDeleteFrom = async (msgIdx: number) => {
    if (!activeChat) return;
    const clone = structuredClone(activeChat);
    clone.messages = clone.messages.slice(0, msgIdx);
    await handleSaveChat(clone);
    void bridgeRef.current?.eventEmit(TAVERN_EVENTS.MESSAGE_DELETED, msgIdx);
  };

  const handleBranch = async (msgIdx: number) => {
    if (!activeChat) return;
    const branch = await tavernApi.branchChat(activeChat.cardId, activeChat.id, msgIdx);
    await refreshBootstrap();
    setData((prev) => (prev ? { ...prev, activeChat: branch } : prev));
    pushToast('success', `已在 #${msgIdx + 1} 楼创建新分支`);
  };

  const handleOpenInspector = async () => {
    if (!activeCard || !activeChat) return;
    try {
      const res = await tavernApi.dryRun({
        cardId: activeCard.id,
        chatId: activeChat.id,
        presetId: activePreset?.id,
        userInput: inputText.trim() || undefined,
        dynamicInjections,
      });
      setInspectorResult(res);
    } catch (err) {
      pushToast('error', `Dry-Run 失败：${(err as Error).message}`);
    }
  };

  const handleTrustBothActive = useCallback(async () => {
    if (activePreset && presetThScripts.length > 0 && !presetTrusted) {
      const t = await tavernApi.setTrust('preset', activePreset.id, activePreset.name, true);
      setData((prev) => (prev ? { ...prev, trust: t } : prev));
    }
    if (activeCard && !cardTrusted) {
      const t = await tavernApi.setTrust('card', activeCard.id, activeCard.name, true);
      setData((prev) => (prev ? { ...prev, trust: t } : prev));
    }
    pushToast('success', '已授予当前角色卡/预设酒馆助手脚本运行权限');
  }, [activePreset, presetThScripts.length, presetTrusted, activeCard, cardTrusted, pushToast]);

  const handleRequestTrust = useCallback(() => {
    void handleTrustBothActive();
  }, [handleTrustBothActive]);

  // Memoize formatted display text for all chat floors so typing, drawer toggles, or streaming
  // never re-run regexes & macros across historical messages.
  const formattedMessages = useMemo(() => {
    if (!data || !activeChat) return [];
    const allMessages = activeChat.messages;
    const store = new VariableStore({
      global: data.globalVariables,
      chat: activeChat.header.chat_metadata.variables ?? {},
      messages: allMessages,
    });
    const macroCtx: MacroContext = {
      userName: activePersona?.name ?? 'User',
      charName: activeCard?.name ?? 'Character',
      card: activeCard?.card,
      personaDescription: activePersona?.description ?? '',
      modelName: settings?.activeModel,
      messages: allMessages,
      variables: store,
    };
    const usable = allMessages.filter((m) => !m.is_system);
    const usableDepth = new Map<ChatMessage, number>();
    for (let i = 0; i < usable.length; i++) {
      usableDepth.set(usable[i], usable.length - i - 1);
    }

    return allMessages.map((msg, msgIdx) => {
      let text = msg.mes;
      if (msgIdx === 0 && !msg.is_user) {
        text = evaluateMacros(text, { ...macroCtx, charName: activeCard?.name ?? msg.name });
      }
      const depth = usableDepth.get(msg) ?? 0;
      const placement =
        msg.extra?.type === 'narrator'
          ? REGEX_PLACEMENT.SLASH_COMMAND
          : msg.is_user
            ? REGEX_PLACEMENT.USER_INPUT
            : REGEX_PLACEMENT.AI_OUTPUT;

      return getRegexedString(text, placement, orderedRegex, macroCtx, {
        isMarkdown: true,
        isPrompt: false,
        depth,
        characterOverride: msg.is_user ? undefined : msg.name,
      }).text;
    });
  }, [data, activeChat, activePersona, activeCard, settings?.activeModel, orderedRegex]);

  // Format live streaming AI output with Display Regex (`markdownOnly`, depth=0)
  // Enables streaming-aware regexes like TGbreak's `TG-一拳超人` (unclosed `<draft_notes>`)
  // and immediate collapse via `TG-思维链美化` the moment `</draft_notes>` arrives!
  const formattedStreamingText = useMemo(() => {
    if (!generating || !streamingText || !data) return streamingText;
    const store = new VariableStore({
      global: data.globalVariables,
      chat: activeChat?.header.chat_metadata.variables ?? {},
      messages: activeChat?.messages ?? [],
    });
    const macroCtx: MacroContext = {
      userName: activePersona?.name ?? 'User',
      charName: activeCard?.name ?? 'Character',
      card: activeCard?.card,
      personaDescription: activePersona?.description ?? '',
      modelName: settings?.activeModel,
      messages: activeChat?.messages ?? [],
      variables: store,
    };
    return getRegexedString(streamingText, REGEX_PLACEMENT.AI_OUTPUT, orderedRegex, macroCtx, {
      isMarkdown: true,
      isPrompt: false,
      depth: 0,
      characterOverride: activeCard?.name,
    }).text;
  }, [generating, streamingText, data, activeChat, activePersona, activeCard, settings?.activeModel, orderedRegex]);

  if (loading || !data || !settings) {
    return (
      <div className="dsh-st-root" ref={rootRef}>
        <div className="dsh-st-empty">正在加载酒馆 RP 工作台...</div>
      </div>
    );
  }

  const cardChats = activeCard ? data.chatsByCard[activeCard.id] ?? [] : [];

  return (
    <div className="dsh-st-root" ref={rootRef}>
      {/* Background TavernHelper Script Host */}
      <ScriptHost scripts={activeBackgroundScripts} />

      {/* Always-mounted file pickers (accessible even when left sidebar is collapsed) */}
      <input
        ref={cardFileRef}
        type="file"
        accept=".png,.json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImportCard(f);
          e.target.value = '';
        }}
      />
      <input
        ref={chatImportRef}
        type="file"
        accept=".jsonl"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f && activeCard) {
            void tavernApi.importChatFile(activeCard.id, f).then(async (doc) => {
              await refreshBootstrap();
              setData((prev) => (prev ? { ...prev, activeChat: doc } : prev));
              pushToast('success', '已导入 .jsonl 聊天记录');
            });
          }
          e.target.value = '';
        }}
      />

      {/* Toast Stack (bridged from window.toastr) */}
      <div className="dsh-st-toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`dsh-st-toast ${t.level}`}>
            {t.title && <div style={{ fontWeight: 700, marginBottom: 2 }}>{t.title}</div>}
            <div>{t.message}</div>
          </div>
        ))}
      </div>

      {/* UNIFIED FULL-WIDTH TOPBAR (automatically clears macOS traffic lights & DSH collapsed sidebar toggle) */}
      <header className="dsh-st-topbar">
        <div className="dsh-st-topbar-group" style={{ minWidth: 0 }}>
          <button
            type="button"
            className="dsh-st-btn dsh-st-btn-xs"
            title={leftOpen ? '收起角色与对话栏' : '展开角色与对话栏'}
            aria-label={leftOpen ? '收起角色与对话栏' : '展开角色与对话栏'}
            onClick={() => setLeftOpen(!leftOpen)}
          >
            {leftOpen ? '◧' : '☰'}
          </button>
          <span className="dsh-st-topbar-title" title={activeCard?.name ?? '酒馆 RP'}>
            <span aria-hidden="true">🍺</span>
            <span>{activeCard?.name ?? '酒馆 RP'}</span>
          </span>
          {activePreset && (
            <button
              type="button"
              className="dsh-st-badge accent dsh-st-preset-pill"
              title={`点击打开预设管理：${activePreset.name}`}
              onClick={() => {
                setDrawerTab('preset');
                setDrawerOpen(true);
              }}
            >
              预设: {activePreset.name}
            </button>
          )}
        </div>

        <div className="dsh-st-topbar-group">
          {activeChat && activeCard && (
            <a
              className="dsh-st-btn dsh-st-btn-xs"
              href={tavernApi.exportChatUrl(activeCard.id, activeChat.id)}
              download
            >
              导出 JSONL
            </a>
          )}
          <button
            type="button"
            className="dsh-st-btn dsh-st-btn-xs"
            disabled={!activeCard || !activeChat}
            onClick={() => void handleOpenInspector()}
          >
            🔍 Prompt 透视
          </button>
          <button
            type="button"
            className="dsh-st-btn dsh-st-btn-xs"
            onClick={() => setDrawerOpen(!drawerOpen)}
          >
            {drawerOpen ? '收起管理栏' : '展开管理栏'}
          </button>
        </div>
      </header>

      {/* MAIN WORKSPACE BODY */}
      <div className="dsh-st-body">
        {/* LEFT SIDEBAR: Character Cards & Chats */}
        {leftOpen && (
          <aside className="dsh-st-left">
            <div className="dsh-st-scroll">
              <div className="dsh-st-section-label">
                <span>角色卡 ({data.cards.length})</span>
                <button
                  type="button"
                  className="dsh-st-btn dsh-st-btn-primary dsh-st-btn-xs"
                  onClick={() => cardFileRef.current?.click()}
                >
                  + 导入
                </button>
              </div>
              {data.cards.length === 0 && (
                <div className="dsh-st-left-empty">暂无角色卡，点击上方导入</div>
              )}
              {data.cards.map((card) => (
                <div
                  key={card.id}
                  className={`dsh-st-card-item ${activeCard?.id === card.id ? 'active' : ''}`}
                  onClick={() => void handleSelectCard(card)}
                >
                  {card.avatarFile ? (
                    <img className="dsh-st-avatar" src={tavernApi.avatarUrl(card.id)} alt={card.name} />
                  ) : (
                    <div className="dsh-st-avatar">{card.name.slice(0, 1)}</div>
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontWeight: 600,
                        fontSize: 13,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {card.name}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--st-muted)' }}>
                      {card.card.spec === 'chara_card_v3' ? 'CCv3' : 'CCv2'}
                      {card.linkedWorldbookId ? ' · 含世界书' : ''}
                    </div>
                  </div>
                </div>
              ))}

              {activeCard && (
                <>
                  <div className="dsh-st-section-label" style={{ marginTop: 10 }}>
                    <span>对话记录 ({cardChats.length})</span>
                    <div className="dsh-st-topbar-group">
                      <button
                        type="button"
                        className="dsh-st-btn dsh-st-btn-xs"
                        onClick={() => void handleNewChat()}
                      >
                        新建
                      </button>
                      <button
                        type="button"
                        className="dsh-st-btn dsh-st-btn-xs"
                        onClick={() => chatImportRef.current?.click()}
                      >
                        导入
                      </button>
                    </div>
                  </div>
                  {cardChats.map((c) => {
                    const isConfirming = confirmDeleteChatId === c.id;
                    return (
                      <div
                        key={c.id}
                        className={`dsh-st-chat-item ${activeChat?.id === c.id ? 'active' : ''}`}
                        onClick={() => void handleSelectChat(activeCard.id, c.id)}
                      >
                        <span
                          style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}
                          title={c.title}
                        >
                          {c.mainChat ? '🌿 ' : ''}
                          {c.title}
                        </span>
                        <span className="dsh-st-chat-item-right">
                          {!isConfirming && <span className="dsh-st-badge">{c.messageCount}</span>}
                          <button
                            type="button"
                            className={`dsh-st-chat-del ${isConfirming ? 'confirming' : ''}`}
                            title={isConfirming ? '再次点击确认删除该对话记录' : '删除对话记录'}
                            aria-label={isConfirming ? `确认删除对话 ${c.title}` : `删除对话 ${c.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (isConfirming) {
                                void handleDeleteChat(activeCard.id, c.id, c.title);
                              } else {
                                handleRequestDeleteChat(c.id);
                              }
                            }}
                          >
                            {isConfirming ? '确认删除' : '×'}
                          </button>
                        </span>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          </aside>
        )}

        {/* CENTER STAGE: Chat Flow & Composer */}
        <main className="dsh-st-center">

        {hasUntrustedScripts && (
          <div className="dsh-st-trust-banner">
            <span>
              当前预设或角色卡包含 <strong>酒馆助手 (TavernHelper)</strong> 脚本（如悬浮球/前端选项），当前未授权运行。
            </span>
            <button
              type="button"
              className="dsh-st-btn dsh-st-btn-primary dsh-st-btn-xs"
              onClick={() => void handleTrustBothActive()}
            >
              信任并启用脚本
            </button>
          </div>
        )}

        {!activeCard ? (
          <div className="dsh-st-empty">
            <div style={{ fontSize: 36 }}>🍺</div>
            <div>导入一张 SillyTavern PNG / JSON 角色卡开始 RP</div>
            <button
              type="button"
              className="dsh-st-btn dsh-st-btn-primary"
              onClick={() => cardFileRef.current?.click()}
            >
              导入角色卡
            </button>
          </div>
        ) : !activeChat ? (
          <div className="dsh-st-empty">
            <div style={{ fontSize: 32 }}>💬</div>
            <div>当前角色「{activeCard.name}」暂无对话记录</div>
            <div className="dsh-st-topbar-group">
              <button
                type="button"
                className="dsh-st-btn dsh-st-btn-primary"
                onClick={() => void handleNewChat()}
              >
                新建对话
              </button>
              <button
                type="button"
                className="dsh-st-btn"
                onClick={() => chatImportRef.current?.click()}
              >
                导入 .jsonl
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="dsh-st-messages">
              {activeChat.messages.map((msg, idx) => {
                const isStreamingHere = generating && streamingTargetIdx === idx;
                const displayRaw = isStreamingHere
                  ? formattedStreamingText
                  : (formattedMessages[idx] ?? msg.mes);
                const reasoningText = isStreamingHere ? streamingReasoning : msg.extra?.reasoning;
                const swipes = msg.swipes ?? [msg.mes];
                const swipeId = msg.swipe_id ?? 0;
                const msgVars = msg.variables?.[swipeId];
                const hasVars = msgVars && Object.keys(msgVars).length > 0;

                return (
                  <article key={idx} className={`dsh-st-mes ${msg.is_user ? 'is-user' : ''}`}>
                    <div className="dsh-st-mes-header">
                      <div className="dsh-st-mes-author">
                        <span>{msg.is_user ? (activePersona?.name ?? msg.name) : msg.name}</span>
                        <span className="dsh-st-mes-floor">#{idx}</span>
                        {msg.extra?.model && <span className="dsh-st-badge">{msg.extra.model}</span>}
                        {hasVars && (
                          <span
                            className="dsh-st-badge ok"
                            title={JSON.stringify(msgVars, null, 2)}
                          >
                            变量 ({Object.keys(msgVars).length})
                          </span>
                        )}
                      </div>

                      <div className="dsh-st-mes-actions">
                        <button
                          type="button"
                          className="dsh-st-btn dsh-st-btn-xs"
                          onClick={() => {
                            setEditingIdx(idx);
                            setEditingText(msg.mes);
                          }}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="dsh-st-btn dsh-st-btn-xs"
                          onClick={() => void handleBranch(idx)}
                        >
                          分支
                        </button>
                        {idx === activeChat.messages.length - 1 && !msg.is_user && (
                          <>
                            <button
                              type="button"
                              className="dsh-st-btn dsh-st-btn-xs"
                              disabled={generating}
                              onClick={() => void runGeneration('regenerate')}
                            >
                              重写
                            </button>
                            <button
                              type="button"
                              className="dsh-st-btn dsh-st-btn-xs"
                              disabled={generating}
                              onClick={() => void runGeneration('continue')}
                            >
                              续写
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="dsh-st-btn dsh-st-btn-xs dsh-st-btn-danger"
                          onClick={() => void handleDeleteFrom(idx)}
                        >
                          删至此楼
                        </button>
                      </div>
                    </div>

                    {reasoningText && (
                      <details className="dsh-st-reasoning">
                        <summary>思考过程 ({reasoningText.length} 字)</summary>
                        <pre>{reasoningText}</pre>
                      </details>
                    )}

                    {editingIdx === idx ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <textarea
                          className="dsh-st-textarea"
                          style={{ minHeight: 140 }}
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                        />
                        <div className="dsh-st-topbar-group">
                          <button
                            type="button"
                            className="dsh-st-btn dsh-st-btn-primary dsh-st-btn-xs"
                            onClick={() => void handleCommitEdit(idx)}
                          >
                            保存修改
                          </button>
                          <button
                            type="button"
                            className="dsh-st-btn dsh-st-btn-xs"
                            onClick={() => setEditingIdx(null)}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <MessageContent
                        text={displayRaw}
                        messageId={idx}
                        scriptsTrusted={scriptsTrusted}
                        streaming={isStreamingHere}
                        onRequestTrust={handleRequestTrust}
                      />
                    )}

                    {!msg.is_user && (swipes.length > 1 || idx === activeChat.messages.length - 1) && (
                      <div className="dsh-st-swipe-bar">
                        <div className="dsh-st-topbar-group">
                          <button
                            type="button"
                            className="dsh-st-btn dsh-st-btn-xs"
                            disabled={swipeId <= 0 || generating}
                            onClick={() => void handleSwipe(idx, -1)}
                          >
                            ◀
                          </button>
                          <span>
                            {swipeId + 1} / {swipes.length}
                          </span>
                          <button
                            type="button"
                            className="dsh-st-btn dsh-st-btn-xs"
                            disabled={
                              generating ||
                              (swipeId >= swipes.length - 1 && idx !== activeChat.messages.length - 1)
                            }
                            onClick={() => void handleSwipe(idx, 1)}
                          >
                            ▶{swipeId >= swipes.length - 1 && idx === activeChat.messages.length - 1 ? '+' : ''}
                          </button>
                        </div>
                        <span>{msg.send_date ? String(msg.send_date).slice(0, 19).replace('T', ' ') : ''}</span>
                      </div>
                    )}
                  </article>
                );
              })}

              {/* Streaming bubble for brand-new AI message */}
              {generating &&
                (streamingTargetIdx === null || streamingTargetIdx >= activeChat.messages.length) && (
                  <article className="dsh-st-mes">
                    <div className="dsh-st-mes-header">
                      <div className="dsh-st-mes-author">
                        <span>{activeCard.name}</span>
                        <span className="dsh-st-mes-floor">#{activeChat.messages.length}</span>
                        <span className="dsh-st-badge accent">生成中...</span>
                      </div>
                    </div>
                    {streamingReasoning && (
                      <details className="dsh-st-reasoning" open>
                        <summary>思考过程 ({streamingReasoning.length} 字)</summary>
                        <pre>{streamingReasoning}</pre>
                      </details>
                    )}
                    <MessageContent
                      text={formattedStreamingText || '...'}
                      messageId={activeChat.messages.length}
                      scriptsTrusted={scriptsTrusted}
                      streaming={true}
                    />
                  </article>
                )}

              <div ref={messagesEndRef} />
            </div>

            {/* Composer (implements `#send_textarea` and `#send_but` ST DOM contract) */}
            <footer className="dsh-st-composer">
              <div className="dsh-st-composer-inner">
                <textarea
                  ref={textareaRef}
                  id="send_textarea"
                  className="dsh-st-textarea"
                  placeholder="输入你的行动或台词... (Ctrl+Enter 发送)"
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      void handleSend();
                    }
                  }}
                />
                <div className="dsh-st-composer-footer">
                  <div className="dsh-st-topbar-group">
                    <button
                      type="button"
                      className="dsh-st-btn dsh-st-btn-xs"
                      disabled={generating}
                      onClick={() => void runGeneration('continue')}
                    >
                      续写
                    </button>
                    <button
                      type="button"
                      className="dsh-st-btn dsh-st-btn-xs"
                      disabled={generating}
                      onClick={() => void runGeneration('impersonate')}
                    >
                      帮我回复
                    </button>
                  </div>
                  <div className="dsh-st-topbar-group">
                    <ModelPickerPopover
                      channels={data.channels}
                      activeChannelId={activeChannel?.id}
                      activeModel={settings.activeModel}
                      activePreset={activePreset}
                      onSelectModel={async (cid, modelId) => {
                        await handleUpdateSettings({ activeChannelId: cid, activeModel: modelId });
                      }}
                      onChangeReasoning={async (showThoughts, effort) => {
                        if (!activePreset) return;
                        const updated: PresetRecord = {
                          ...activePreset,
                          preset: {
                            ...activePreset.preset,
                            show_thoughts: showThoughts,
                            reasoning_effort: effort,
                          },
                        };
                        const saved = await tavernApi.updatePreset(updated.id, updated);
                        setData((prev) =>
                          prev
                            ? { ...prev, presets: prev.presets.map((p) => (p.id === saved.id ? saved : p)) }
                            : prev,
                        );
                      }}
                      onManageChannels={() => {
                        setDrawerTab('channels');
                        setDrawerOpen(true);
                      }}
                    />
                    {generating ? (
                      <button
                        type="button"
                        className="dsh-st-btn dsh-st-btn-danger"
                        onClick={() => void handleStop()}
                      >
                        停止生成
                      </button>
                    ) : (
                      <button
                        type="button"
                        id="send_but"
                        className="dsh-st-btn dsh-st-btn-primary"
                        onClick={() => void handleSend()}
                      >
                        发送
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </footer>
          </>
        )}
      </main>

      {/* RIGHT MANAGEMENT DRAWER */}
      <RightDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        tab={drawerTab}
        onTabChange={setDrawerTab}
        settings={settings}
        activeCard={activeCard}
        activePreset={activePreset}
        presets={data.presets}
        worldbooks={data.worldbooks}
        globalRegex={data.globalRegex}
        personas={data.personas}
        channels={data.channels}
        trust={data.trust}
        onUpdateSettings={handleUpdateSettings}
        onImportPreset={async (file) => {
          try {
            const rec = await tavernApi.importPresetFile(file);
            pushToast('success', `已导入预设「${rec.name}」`);
            await refreshBootstrap();
          } catch (err) {
            pushToast('error', `导入预设失败：${(err as Error).message}`);
          }
        }}
        onSelectPreset={async (id) => {
          await handleUpdateSettings({ activePresetId: id });
          void bridgeRef.current?.eventEmit(TAVERN_EVENTS.PRESET_CHANGED, id);
        }}
        onUpdatePreset={async (rec: PresetRecord) => {
          const saved = await tavernApi.updatePreset(rec.id, rec);
          setData((prev) =>
            prev ? { ...prev, presets: prev.presets.map((p) => (p.id === saved.id ? saved : p)) } : prev,
          );
        }}
        onTogglePresetPrompt={async (identifier, enabled) => {
          if (!activePreset) return;
          const saved = await tavernApi.togglePresetPrompt(activePreset.id, identifier, enabled);
          setData((prev) =>
            prev ? { ...prev, presets: prev.presets.map((p) => (p.id === saved.id ? saved : p)) } : prev,
          );
        }}
        onUpdatePresetPrompt={async (identifier, patch) => {
          if (!activePreset) return;
          try {
            const saved = await tavernApi.updatePresetPrompt(activePreset.id, identifier, patch);
            setData((prev) =>
              prev ? { ...prev, presets: prev.presets.map((p) => (p.id === saved.id ? saved : p)) } : prev,
            );
            const updatedEntry = saved.preset.prompts.find((p) => p.identifier === identifier);
            pushToast('success', `已保存预设条目「${updatedEntry?.name ?? identifier}」`);
          } catch (err) {
            pushToast('error', `保存预设条目失败：${(err as Error).message}`);
            throw err;
          }
        }}
        onUpdatePresetContinue={async (patch) => {
          if (!activePreset) return;
          try {
            const saved = await tavernApi.updatePresetContinue(activePreset.id, patch);
            setData((prev) =>
              prev ? { ...prev, presets: prev.presets.map((p) => (p.id === saved.id ? saved : p)) } : prev,
            );
            pushToast('success', `已保存预设「${saved.name}」的续写设置`);
          } catch (err) {
            pushToast('error', `保存续写设置失败：${(err as Error).message}`);
            throw err;
          }
        }}
        onDeletePreset={async (id) => {
          await tavernApi.deletePreset(id);
          await refreshBootstrap();
        }}
        onImportWorldbook={async (file) => {
          try {
            const wb = await tavernApi.importWorldbookFile(file);
            pushToast('success', `已导入世界书「${wb.name}」`);
            await refreshBootstrap();
          } catch (err) {
            pushToast('error', `导入世界书失败：${(err as Error).message}`);
          }
        }}
        onUpdateWorldbook={async (book: WorldInfoBook) => {
          const saved = await tavernApi.updateWorldbook(book.id, book);
          setData((prev) =>
            prev
              ? { ...prev, worldbooks: prev.worldbooks.map((w) => (w.id === saved.id ? saved : w)) }
              : prev,
          );
        }}
        onDeleteWorldbook={async (id) => {
          await tavernApi.deleteWorldbook(id);
          await refreshBootstrap();
        }}
        onImportRegex={async (file) => {
          try {
            const list = await tavernApi.importRegexFile(file);
            setData((prev) => (prev ? { ...prev, globalRegex: list } : prev));
            pushToast('success', '已导入全局正则');
          } catch (err) {
            pushToast('error', `导入正则失败：${(err as Error).message}`);
          }
        }}
        onSaveRegexScope={async (scope, scripts: RegexScriptData[]) => {
          const applyLocalRegexState = (nextScripts: RegexScriptData[]) => {
            if (scope === 'global') {
              setData((prev) => (prev ? { ...prev, globalRegex: nextScripts } : prev));
            } else if (scope === 'preset' && activePreset) {
              setData((prev) =>
                prev
                  ? {
                      ...prev,
                      presets: prev.presets.map((p) =>
                        p.id === activePreset.id
                          ? {
                              ...p,
                              preset: {
                                ...p.preset,
                                extensions: { ...(p.preset.extensions ?? {}), regex_scripts: nextScripts },
                              },
                            }
                          : p,
                      ),
                    }
                  : prev,
              );
            } else if (scope === 'card' && activeCard) {
              setData((prev) =>
                prev
                  ? {
                      ...prev,
                      cards: prev.cards.map((c) =>
                        c.id === activeCard.id
                          ? {
                              ...c,
                              card: {
                                ...c.card,
                                data: {
                                  ...c.card.data,
                                  extensions: { ...c.card.data.extensions, regex_scripts: nextScripts },
                                },
                              },
                            }
                          : c,
                      ),
                    }
                  : prev,
              );
            }
          };

          // Optimistic update so toggling regex styles re-renders chat messages immediately
          applyLocalRegexState(scripts);

          try {
            if (scope === 'global') {
              const saved = await tavernApi.saveGlobalRegex(scripts);
              applyLocalRegexState(saved);
            } else if (scope === 'preset' && activePreset) {
              const saved = await tavernApi.savePresetRegex(activePreset.id, scripts);
              applyLocalRegexState(saved);
            } else if (scope === 'card' && activeCard) {
              const saved = await tavernApi.saveCardRegex(activeCard.id, scripts);
              applyLocalRegexState(saved);
            }
          } catch (err) {
            pushToast('error', `保存正则状态失败：${(err as Error).message}`);
            void refreshBootstrap();
          }
        }}
        onSavePersonas={async (personas: PersonaRecord[]) => {
          const saved = await tavernApi.savePersonas(personas);
          setData((prev) => (prev ? { ...prev, personas: saved } : prev));
        }}
        onSaveChannel={async (profile: Partial<LlmChannelProfile>) => {
          const next = await tavernApi.saveChannel(profile);
          setData((prev) => (prev ? { ...prev, channels: next } : prev));
          pushToast('success', '已保存 API 渠道');
        }}
        onDeleteChannel={async (id) => {
          const next = await tavernApi.deleteChannel(id);
          setData((prev) => (prev ? { ...prev, channels: next } : prev));
        }}
        onTestChannel={async (channelId, model) => {
          pushToast('info', `正在测试 ${model || channelId}...`);
          const res = await tavernApi.testChannel(channelId, model);
          if (res.ok) pushToast('success', `连通正常 (${res.latencyMs}ms): ${res.reply}`);
          else pushToast('error', `连接失败：${res.error}`);
        }}
        onToggleTrust={async (kind, id, name, trusted) => {
          const next = await tavernApi.setTrust(kind, id, name, trusted);
          setData((prev) => (prev ? { ...prev, trust: next } : prev));
          pushToast(trusted ? 'success' : 'info', trusted ? `已信任 ${name} 脚本` : `已撤销 ${name} 脚本权限`);
        }}
        onToggleEmbeddedScript={async (scope, scriptId) => {
          if (scope === 'preset' && activePreset) {
            const clone = structuredClone(activePreset);
            const th = getPresetTavernHelper(clone.preset);
            if (th?.scripts) {
              const target = th.scripts.find((s) => s.id === scriptId);
              if (target) target.enabled = !target.enabled;
              if (!clone.preset.extensions) clone.preset.extensions = {};
              clone.preset.extensions.tavern_helper = th;
              const saved = await tavernApi.updatePreset(clone.id, clone);
              setData((prev) =>
                prev ? { ...prev, presets: prev.presets.map((p) => (p.id === saved.id ? saved : p)) } : prev,
              );
            }
          } else if (scope === 'card' && activeCard) {
            const clone = structuredClone(activeCard);
            const th = extractTavernHelperFromExtension(clone.card.data.extensions?.tavern_helper);
            if (th?.scripts) {
              const target = th.scripts.find((s) => s.id === scriptId);
              if (target) target.enabled = !target.enabled;
              clone.card.data.extensions.tavern_helper = th;
              const saved = await tavernApi.updateCard(clone.id, clone);
              setData((prev) =>
                prev ? { ...prev, cards: prev.cards.map((c) => (c.id === saved.id ? saved : c)) } : prev,
              );
            }
          }
        }}
      />
      </div>

      {inspectorResult && (
        <PromptInspectorModal result={inspectorResult} onClose={() => setInspectorResult(null)} />
      )}
    </div>
  );
};
