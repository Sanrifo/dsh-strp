import type {
  ChatDocument,
  ChatHeader,
  ChatMessage,
  ChatMetadata,
  TavernCardV2OrV3,
} from '../../shared/types.js';
import { getStringHash } from '../utils/tokens.js';

function generateUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function createNewChatFromCard(
  cardId: string,
  card: TavernCardV2OrV3,
  userName: string,
  title?: string,
): ChatDocument {
  const id = `chat-${Date.now()}-${generateUuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  const greetings = [
    card.data.first_mes ?? '',
    ...(card.data.alternate_greetings ?? []),
  ].filter((g, idx) => idx === 0 || g.length > 0);

  const messages: ChatMessage[] = [];
  if (greetings.length > 0 && greetings[0].length > 0) {
    messages.push({
      name: card.data.name,
      mes: greetings[0],
      is_user: false,
      is_system: false,
      send_date: now,
      swipes: greetings,
      swipe_id: 0,
      swipe_info: greetings.map(() => ({ send_date: now, extra: {} })),
      variables: greetings.map(() => ({})),
      extra: {},
    });
  }

  const metadata: ChatMetadata = {
    integrity: generateUuid(),
    tainted: false,
    variables: {},
    timedWorldInfo: { sticky: {}, cooldown: {} },
    chat_id_hash: getStringHash(id),
    pick_reroll_seed: 0,
  };

  const header: ChatHeader = {
    user_name: userName,
    character_name: card.data.name,
    create_date: now,
    chat_metadata: metadata,
  };

  return {
    id,
    cardId,
    title: title ?? `${card.data.name} - ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    header,
    messages,
    updatedAt: now,
  };
}

/**
 * Serialize ChatDocument to SillyTavern `.jsonl` format (100% compatible).
 */
export function serializeChatToJsonl(doc: ChatDocument): string {
  const lines: string[] = [
    JSON.stringify({
      user_name: doc.header.user_name,
      character_name: doc.header.character_name,
      create_date: doc.header.create_date,
      chat_metadata: doc.header.chat_metadata ?? {},
      dsh_title: doc.title,
    }),
  ];
  for (const msg of doc.messages) {
    lines.push(JSON.stringify(msg));
  }
  return lines.join('\n') + '\n';
}

/**
 * Parse SillyTavern `.jsonl` text into ChatDocument.
 */
export function parseJsonlToChat(
  jsonl: string,
  cardId: string,
  id: string,
  fallbackCharName = 'Character',
  fallbackUserName = 'User',
): ChatDocument {
  const rawLines = jsonl
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (rawLines.length === 0) {
    throw new Error('Empty JSONL chat file');
  }

  const first = JSON.parse(rawLines[0]) as Record<string, unknown>;
  let header: ChatHeader;
  let title = `${fallbackCharName} (Imported)`;
  let startIdx = 1;

  if ('chat_metadata' in first || 'user_name' in first || 'character_name' in first) {
    header = {
      user_name: String(first.user_name ?? fallbackUserName),
      character_name: String(first.character_name ?? fallbackCharName),
      create_date: typeof first.create_date === 'string' ? first.create_date : new Date().toISOString(),
      chat_metadata: (first.chat_metadata && typeof first.chat_metadata === 'object'
        ? first.chat_metadata
        : {}) as ChatMetadata,
    };
    if (typeof first.dsh_title === 'string' && first.dsh_title) {
      title = first.dsh_title;
    } else {
      title = `${header.character_name} - ${id}`;
    }
  } else {
    startIdx = 0;
    header = {
      user_name: fallbackUserName,
      character_name: fallbackCharName,
      create_date: new Date().toISOString(),
      chat_metadata: { integrity: generateUuid(), variables: {}, timedWorldInfo: { sticky: {}, cooldown: {} } },
    };
  }

  if (!header.chat_metadata.variables) header.chat_metadata.variables = {};
  if (!header.chat_metadata.timedWorldInfo) header.chat_metadata.timedWorldInfo = { sticky: {}, cooldown: {} };
  if (!header.chat_metadata.chat_id_hash) header.chat_metadata.chat_id_hash = getStringHash(id);

  const messages: ChatMessage[] = [];
  for (let i = startIdx; i < rawLines.length; i++) {
    const m = JSON.parse(rawLines[i]) as ChatMessage;
    // Normalize swipes & per-swipe variables arrays
    if (Array.isArray(m.swipes) && m.swipes.length > 0) {
      const sid = typeof m.swipe_id === 'number' ? Math.max(0, Math.min(m.swipe_id, m.swipes.length - 1)) : 0;
      m.swipe_id = sid;
      if (!Array.isArray(m.variables)) {
        m.variables = m.swipes.map(() => ({}));
      }
    }
    messages.push(m);
  }

  return {
    id,
    cardId,
    title,
    header,
    messages,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Sync active swipe text & swipe_info onto a message (SillyTavern `syncSwipeToMes`).
 */
export function switchMessageSwipe(msg: ChatMessage, swipeId: number): ChatMessage {
  if (!Array.isArray(msg.swipes) || msg.swipes.length === 0) return msg;
  const clamped = Math.max(0, Math.min(swipeId, msg.swipes.length - 1));
  msg.swipe_id = clamped;
  msg.mes = msg.swipes[clamped] ?? '';
  const info = msg.swipe_info?.[clamped];
  if (info) {
    if (info.send_date !== undefined) msg.send_date = info.send_date;
    if (info.gen_started !== undefined) msg.gen_started = info.gen_started;
    if (info.gen_finished !== undefined) msg.gen_finished = info.gen_finished;
    if (info.extra) msg.extra = structuredClone(info.extra);
  }
  if (!Array.isArray(msg.variables)) msg.variables = [];
  while (msg.variables.length <= clamped) msg.variables.push({});
  return msg;
}

/**
 * Create a branch chat cloned up to `mesId` (inclusive), matching SillyTavern `bookmarks.js#createBranch`.
 */
export function createChatBranch(
  parent: ChatDocument,
  mesId: number,
  swipeId?: number,
): ChatDocument {
  if (mesId < 0 || mesId >= parent.messages.length) {
    throw new RangeError(`Cannot branch at message index ${mesId}`);
  }
  const branchId = `branch-${Date.now()}-${generateUuid().slice(0, 6)}`;
  const clonedMessages = structuredClone(parent.messages.slice(0, mesId + 1));
  if (swipeId !== undefined) {
    switchMessageSwipe(clonedMessages[mesId], swipeId);
  }

  const branchHeader = structuredClone(parent.header);
  branchHeader.chat_metadata.main_chat = parent.id;
  branchHeader.chat_metadata.integrity = generateUuid();
  branchHeader.chat_metadata.chat_id_hash = getStringHash(branchId);

  // Record child branch link on parent message
  const targetMsg = parent.messages[mesId];
  if (!targetMsg.extra) targetMsg.extra = {};
  if (!Array.isArray(targetMsg.extra.branches)) targetMsg.extra.branches = [];
  targetMsg.extra.branches.push(branchId);

  return {
    id: branchId,
    cardId: parent.cardId,
    title: `${parent.title} [分支 #${mesId + 1}]`,
    header: branchHeader,
    messages: clonedMessages,
    updatedAt: new Date().toISOString(),
  };
}
