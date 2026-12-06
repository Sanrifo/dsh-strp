import { get as lodashGet, set as lodashSet, unset as lodashUnset, merge as lodashMerge } from 'lodash-es';
import type { ChatMessage, VariableScope } from '../../shared/types.js';

export interface VariableScopeSelector {
  type: VariableScope;
  message_id?: number | 'latest';
}

export interface VariableStoreState {
  global: Record<string, unknown>;
  preset: Record<string, unknown>;
  character: Record<string, unknown>;
  chat: Record<string, unknown>;
  messages: ChatMessage[];
}

/**
 * 5-scope Variable Store supporting SillyTavern + JS-Slash-Runner (TavernHelper / MVU):
 * - global: persisted globally across all chats
 * - preset: stored in preset.extensions.tavern_helper.variables
 * - character: stored in card.data.extensions.tavern_helper.variables
 * - chat: stored in chat.header.chat_metadata.variables
 * - message: stored in chat.messages[idx].variables[swipeId] (rolls back on swipe/delete!)
 */
export class VariableStore {
  public state: VariableStoreState;

  constructor(initial?: Partial<VariableStoreState>) {
    this.state = {
      global: initial?.global ?? {},
      preset: initial?.preset ?? {},
      character: initial?.character ?? {},
      chat: initial?.chat ?? {},
      messages: initial?.messages ?? [],
    };
  }

  resolveMessageIndex(messageId: number | 'latest' = 'latest'): number {
    const len = this.state.messages.length;
    if (len === 0) return -1;
    if (messageId === 'latest') return len - 1;
    const idx = messageId < 0 ? len + messageId : messageId;
    if (idx < 0 || idx >= len) {
      throw new RangeError(`message_id ${String(messageId)} out of range for ${len} messages`);
    }
    return idx;
  }

  getScopeObject(selector: VariableScopeSelector): Record<string, unknown> {
    switch (selector.type) {
      case 'global':
        return this.state.global;
      case 'preset':
        return this.state.preset;
      case 'character':
        return this.state.character;
      case 'chat':
        return this.state.chat;
      case 'message': {
        const idx = this.resolveMessageIndex(selector.message_id ?? 'latest');
        if (idx === -1) return {};
        const msg = this.state.messages[idx];
        const swipeId = msg.swipe_id ?? 0;
        if (!Array.isArray(msg.variables)) msg.variables = [];
        while (msg.variables.length <= swipeId) msg.variables.push({});
        if (!msg.variables[swipeId] || typeof msg.variables[swipeId] !== 'object') {
          msg.variables[swipeId] = {};
        }
        return msg.variables[swipeId];
      }
    }
  }

  getVariables(selector: VariableScopeSelector = { type: 'chat' }): Record<string, unknown> {
    return structuredClone(this.getScopeObject(selector));
  }

  replaceVariables(
    vars: Record<string, unknown>,
    selector: VariableScopeSelector = { type: 'chat' },
  ): Record<string, unknown> {
    const copy = structuredClone(vars ?? {});
    switch (selector.type) {
      case 'global':
        this.state.global = copy;
        break;
      case 'preset':
        this.state.preset = copy;
        break;
      case 'character':
        this.state.character = copy;
        break;
      case 'chat':
        this.state.chat = copy;
        break;
      case 'message': {
        const idx = this.resolveMessageIndex(selector.message_id ?? 'latest');
        if (idx !== -1) {
          const msg = this.state.messages[idx];
          const swipeId = msg.swipe_id ?? 0;
          if (!Array.isArray(msg.variables)) msg.variables = [];
          while (msg.variables.length <= swipeId) msg.variables.push({});
          msg.variables[swipeId] = copy;
        }
        break;
      }
    }
    return structuredClone(copy);
  }

  insertOrAssignVariables(
    patch: Record<string, unknown>,
    selector: VariableScopeSelector = { type: 'chat' },
  ): Record<string, unknown> {
    const current = this.getScopeObject(selector);
    lodashMerge(current, structuredClone(patch));
    return structuredClone(current);
  }

  updateVariablesWith(
    updater: (vars: Record<string, unknown>) => Record<string, unknown> | void,
    selector: VariableScopeSelector = { type: 'chat' },
  ): Record<string, unknown> {
    const draft = this.getVariables(selector);
    const returned = updater(draft);
    const next = returned && typeof returned === 'object' ? returned : draft;
    return this.replaceVariables(next, selector);
  }

  deleteVariable(path: string, selector: VariableScopeSelector = { type: 'chat' }): boolean {
    const obj = this.getScopeObject(selector);
    if (Object.prototype.hasOwnProperty.call(obj, path)) {
      delete obj[path];
      return true;
    }
    return lodashUnset(obj, path);
  }

  // --- SillyTavern Macro convenience helpers ---

  getVar(name: string, scope: 'chat' | 'global' = 'chat'): string {
    const obj = scope === 'global' ? this.state.global : this.state.chat;
    const val = Object.prototype.hasOwnProperty.call(obj, name) ? obj[name] : lodashGet(obj, name);
    if (val === undefined || val === null) return '';
    return typeof val === 'string' ? val : JSON.stringify(val);
  }

  setVar(name: string, value: unknown, scope: 'chat' | 'global' = 'chat'): void {
    const obj = scope === 'global' ? this.state.global : this.state.chat;
    obj[name] = value;
  }

  hasVar(name: string, scope: 'chat' | 'global' = 'chat'): boolean {
    const obj = scope === 'global' ? this.state.global : this.state.chat;
    return Object.prototype.hasOwnProperty.call(obj, name) && obj[name] !== undefined;
  }

  addVar(name: string, increment: string, scope: 'chat' | 'global' = 'chat'): string {
    const obj = scope === 'global' ? this.state.global : this.state.chat;
    const current = obj[name];
    // JSON array push
    if (typeof current === 'string' && current.trim().startsWith('[')) {
      try {
        const arr = JSON.parse(current);
        if (Array.isArray(arr)) {
          let parsedInc: unknown = increment;
          try {
            parsedInc = JSON.parse(increment);
          } catch {
            // keep string
          }
          arr.push(parsedInc);
          const next = JSON.stringify(arr);
          obj[name] = next;
          return next;
        }
      } catch {
        // fall through
      }
    }
    if (Array.isArray(current)) {
      current.push(increment);
      return JSON.stringify(current);
    }
    const curNum = Number(current ?? 0);
    const incNum = Number(increment);
    if (current !== '' && increment !== '' && !Number.isNaN(curNum) && !Number.isNaN(incNum)) {
      const sum = String(curNum + incNum);
      obj[name] = sum;
      return sum;
    }
    const concat = String(current ?? '') + increment;
    obj[name] = concat;
    return concat;
  }

  getVarKey(name: string, key: string, scope: 'chat' | 'global' = 'chat'): string {
    const obj = scope === 'global' ? this.state.global : this.state.chat;
    let container = obj[name];
    if (typeof container === 'string') {
      try {
        container = JSON.parse(container);
      } catch {
        return '';
      }
    }
    if (!container || typeof container !== 'object') return '';
    const val = lodashGet(container, key);
    if (val === undefined || val === null) return '';
    return typeof val === 'string' ? val : JSON.stringify(val);
  }

  setVarKey(name: string, key: string, value: string, scope: 'chat' | 'global' = 'chat'): void {
    const obj = scope === 'global' ? this.state.global : this.state.chat;
    let container = obj[name];
    let wasString = false;
    if (typeof container === 'string') {
      try {
        container = JSON.parse(container);
        wasString = true;
      } catch {
        container = {};
      }
    }
    if (!container || typeof container !== 'object') container = {};
    let parsedVal: unknown = value;
    try {
      parsedVal = JSON.parse(value);
    } catch {
      // string
    }
    lodashSet(container as Record<string, unknown>, key, parsedVal);
    obj[name] = wasString ? JSON.stringify(container) : container;
  }
}
