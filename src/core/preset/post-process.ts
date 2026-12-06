import type { NormalizedMessage, PostProcessingMode } from '../../shared/types.js';

const NO_SQUASH_IDENTIFIERS = new Set(['newMainChat', 'newChat', 'groupNudge']);

/**
 * SillyTavern `ChatCompletion.squashSystemMessages` (openai.js:3922):
 * Drops empty system messages and joins consecutive system messages with `\n`
 * unless the message has a `name` or a protected identifier.
 */
export function squashSystemMessages(messages: NormalizedMessage[]): NormalizedMessage[] {
  const result: NormalizedMessage[] = [];
  for (const msg of messages) {
    if (msg.role === 'system' && !msg.content) continue;
    const prev = result.at(-1);
    const canSquash =
      prev &&
      prev.role === 'system' &&
      msg.role === 'system' &&
      !prev.name &&
      !msg.name &&
      (!prev.identifier || !NO_SQUASH_IDENTIFIERS.has(prev.identifier)) &&
      (!msg.identifier || !NO_SQUASH_IDENTIFIERS.has(msg.identifier));

    if (canSquash) {
      prev.content = `${prev.content}\n${msg.content}`;
    } else {
      result.push({ ...msg });
    }
  }
  return result;
}

/**
 * SillyTavern `custom_prompt_post_processing` modes (`merge`, `semi`, `strict`, `claude`, `single`).
 */
export function applyPromptPostProcessing(
  messages: NormalizedMessage[],
  mode: PostProcessingMode | undefined,
): NormalizedMessage[] {
  if (!mode) return messages.map((m) => ({ ...m }));

  const filtered = messages.filter((m) => m.content.length > 0).map((m) => ({ ...m }));
  if (filtered.length === 0) return [];

  if (mode === 'single') {
    const merged = filtered.map((m) => `${m.role}: ${m.content}`).join('\n\n');
    return [{ role: 'user', content: merged }];
  }

  const mergeConsecutive = (list: NormalizedMessage[]): NormalizedMessage[] => {
    const out: NormalizedMessage[] = [];
    for (const msg of list) {
      const prev = out.at(-1);
      if (prev && prev.role === msg.role && !prev.name && !msg.name) {
        prev.content = `${prev.content}\n\n${msg.content}`;
      } else {
        out.push({ ...msg });
      }
    }
    return out;
  };

  if (mode === 'merge' || mode === 'merge_tools') {
    return mergeConsecutive(filtered);
  }

  // `semi`, `strict`, `claude`: convert mid-history `system` messages into `user` role,
  // keep leading system messages at top (merged into one for strict/claude), and ensure alternation.
  const leadingSystem: string[] = [];
  let idx = 0;
  while (idx < filtered.length && filtered[idx].role === 'system') {
    leadingSystem.push(filtered[idx].content);
    idx++;
  }

  const rest: NormalizedMessage[] = [];
  for (let i = idx; i < filtered.length; i++) {
    const m = filtered[i];
    if (m.role === 'system') {
      rest.push({ role: 'user', content: m.content });
    } else {
      rest.push({ ...m });
    }
  }

  let body = mergeConsecutive(rest);

  // Strict / Claude: first non-system message must be `user`
  if ((mode === 'strict' || mode === 'strict_tools' || mode === 'claude') && body.length > 0 && body[0].role === 'assistant') {
    body = [{ role: 'user', content: '[Start]' }, ...body];
  }

  const out: NormalizedMessage[] = [];
  if (leadingSystem.length > 0) {
    out.push({ role: 'system', content: leadingSystem.join('\n\n') });
  }
  out.push(...body);
  return out;
}

/**
 * Adapter Normalizer for DSH `dsh-llm-deepseek` (Anthropic-Messages-like wire protocol).
 * Verified from `dsh-llm-deepseek/lib/index.js`:
 * 1. Multiple leading `system` messages overwrite `historySystem = text`, so we MUST merge them into `system`.
 * 2. Mid-history `system` messages throw `UNSUPPORTED_CONTENT` unless immediately preceded by a `user` turn.
 * 3. History cannot be empty and must contain at least one `user` turn.
 */
export function normalizeForDshDeepSeek(messages: NormalizedMessage[]): {
  system: string;
  messages: NormalizedMessage[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const leadingSystem: string[] = [];
  let i = 0;
  while (i < messages.length && messages[i].role === 'system') {
    if (messages[i].content) leadingSystem.push(messages[i].content);
    i++;
  }

  const body: NormalizedMessage[] = [];
  let demotedMidSystem = 0;

  for (; i < messages.length; i++) {
    const m = messages[i];
    if (!m.content) continue;
    if (m.role === 'system') {
      // Safe cross-provider normalization: convert mid-history system injection (e.g. @D0 status bar)
      // into user-role block (or append to preceding user turn) so DeepSeek Messages API never rejects it.
      const prev = body.at(-1);
      if (prev && prev.role === 'user') {
        prev.content = `${prev.content}\n\n${m.content}`;
      } else {
        body.push({ role: 'user', content: m.content });
      }
      demotedMidSystem++;
      continue;
    }

    const prev = body.at(-1);
    if (prev && prev.role === m.role) {
      prev.content = `${prev.content}\n\n${m.content}`;
    } else {
      body.push({ role: m.role, content: m.content });
    }
  }

  if (demotedMidSystem > 0) {
    warnings.push(
      `DSH DeepSeek 适配器归一化：已将 ${demotedMidSystem} 条对话内 system 深度注入并入 user 轮次以避免 UNSUPPORTED_CONTENT 错误`,
    );
  }

  if (body.length === 0) {
    body.push({ role: 'user', content: '继续' });
  } else if (body[0].role === 'assistant') {
    body.unshift({ role: 'user', content: '[Start]' });
  }

  return {
    system: leadingSystem.join('\n\n'),
    messages: body,
    warnings,
  };
}
