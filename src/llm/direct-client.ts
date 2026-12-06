import type {
  LlmChannelProfile,
  NormalizedMessage,
  SamplingParameters,
} from '../shared/types.js';

export type LlmStreamChunk =
  | { type: 'reasoning_delta'; delta: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'finish'; stopReason?: string }
  | { type: 'error'; error: string; code?: string };

export interface DirectLlmRequest {
  channel: LlmChannelProfile;
  model: string;
  apiKey?: string;
  messages: NormalizedMessage[];
  sampling: SamplingParameters;
  signal?: AbortSignal;
}

function normalizeUrl(base: string, suffix: string): string {
  const clean = base.replace(/\/+$/, '');
  if (clean.endsWith(suffix)) return clean;
  return `${clean}${suffix}`;
}

async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<{ event?: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent: string | undefined;
  let dataLines: string[] = [];

  const flush = (): { event?: string; data: string } | null => {
    if (dataLines.length === 0) return null;
    const item = { event: currentEvent, data: dataLines.join('\n') };
    currentEvent = undefined;
    dataLines = [];
    return item;
  };

  try {
    while (true) {
      if (signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newlineIdx).replace(/\r$/, '');
        buffer = buffer.slice(newlineIdx + 1);

        if (line === '') {
          const item = flush();
          if (item) yield item;
          continue;
        }
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
    }
    const tail = flush();
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Direct OpenAI Chat Completions streaming client (OpenAI / DeepSeek API / SiliconFlow / OpenRouter / proxies).
 * Forwards FULL SillyTavern sampling parameters (`top_p`, `top_k`, `min_p`, `frequency_penalty`,
 * `presence_penalty`, `repetition_penalty`, `seed`, `stop`, `custom_include_body`) and multi-system messages.
 */
export async function* streamOpenAICompatible(req: DirectLlmRequest): AsyncGenerator<LlmStreamChunk> {
  if (!req.channel.baseURL) {
    yield { type: 'error', error: 'OpenAI-compatible channel missing baseURL', code: 'MISSING_BASE_URL' };
    return;
  }

  const endpoint = normalizeUrl(req.channel.baseURL, '/chat/completions');
  const s = req.sampling;

  const wireMessages = req.messages.map((m) => ({
    role: m.role,
    content: m.content,
    ...(m.name ? { name: m.name } : {}),
  }));

  const payload: Record<string, unknown> = {
    model: req.model,
    messages: wireMessages,
    stream: true,
    ...(s.temperature !== undefined ? { temperature: s.temperature } : {}),
    ...(s.top_p !== undefined ? { top_p: s.top_p } : {}),
    ...(s.top_k !== undefined ? { top_k: s.top_k } : {}),
    ...(s.min_p !== undefined ? { min_p: s.min_p } : {}),
    ...(s.frequency_penalty !== undefined ? { frequency_penalty: s.frequency_penalty } : {}),
    ...(s.presence_penalty !== undefined ? { presence_penalty: s.presence_penalty } : {}),
    ...(s.repetition_penalty !== undefined ? { repetition_penalty: s.repetition_penalty } : {}),
    ...(s.max_tokens !== undefined ? { max_tokens: s.max_tokens } : {}),
    ...(s.seed !== undefined ? { seed: s.seed } : {}),
    ...(s.stop && s.stop.length > 0 ? { stop: s.stop } : {}),
    ...(req.channel.customIncludeBody ?? {}),
    ...(s.custom_include_body ?? {}),
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    ...(req.channel.headers ?? {}),
  };
  if (req.apiKey) {
    headers.Authorization = `Bearer ${req.apiKey}`;
  }

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: req.signal,
    });
  } catch (err) {
    if (req.signal?.aborted) {
      yield { type: 'finish', stopReason: 'aborted' };
      return;
    }
    yield { type: 'error', error: `Network error: ${(err as Error).message}`, code: 'NETWORK_ERROR' };
    return;
  }

  if (!response.ok || !response.body) {
    const errText = await response.text().catch(() => '');
    yield {
      type: 'error',
      error: `HTTP ${response.status}: ${errText.slice(0, 600)}`,
      code: `HTTP_${response.status}`,
    };
    return;
  }

  let stopReason: string | undefined;
  for await (const evt of parseSseStream(response.body, req.signal)) {
    if (evt.data === '[DONE]') {
      yield { type: 'finish', stopReason: stopReason ?? 'stop' };
      return;
    }
    try {
      const json = JSON.parse(evt.data) as Record<string, unknown>;
      if (json.error) {
        const errObj = json.error as Record<string, unknown>;
        yield { type: 'error', error: String(errObj.message ?? JSON.stringify(errObj)), code: 'API_ERROR' };
        return;
      }
      const choice = (json.choices as Array<Record<string, unknown>> | undefined)?.[0];
      if (!choice) continue;
      if (typeof choice.finish_reason === 'string') {
        stopReason = choice.finish_reason;
      }
      const delta = choice.delta as Record<string, unknown> | undefined;
      if (!delta) continue;

      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === 'string' && reasoning.length > 0) {
        yield { type: 'reasoning_delta', delta: reasoning };
      }
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        yield { type: 'text_delta', delta: delta.content };
      }
    } catch {
      // ignore non-JSON keepalive lines
    }
  }

  yield { type: 'finish', stopReason: stopReason ?? 'stop' };
}

/**
 * Direct Anthropic Messages API streaming client (supports Claude + Anthropic-compatible DeepSeek endpoints + Prefill).
 */
export async function* streamAnthropicMessages(req: DirectLlmRequest): AsyncGenerator<LlmStreamChunk> {
  if (!req.channel.baseURL) {
    yield { type: 'error', error: 'Anthropic channel missing baseURL', code: 'MISSING_BASE_URL' };
    return;
  }

  const base = req.channel.baseURL.replace(/\/+$/, '');
  const endpoint = base.endsWith('/messages')
    ? base
    : base.endsWith('/v1')
      ? `${base}/messages`
      : `${base}/v1/messages`;

  // Split leading system messages into top-level `system`
  const systemParts: string[] = [];
  let start = 0;
  while (start < req.messages.length && req.messages[start].role === 'system') {
    if (req.messages[start].content) systemParts.push(req.messages[start].content);
    start++;
  }

  const wireMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (let i = start; i < req.messages.length; i++) {
    const m = req.messages[i];
    if (!m.content) continue;
    const role: 'user' | 'assistant' = m.role === 'assistant' ? 'assistant' : 'user';
    const prev = wireMessages.at(-1);
    if (prev && prev.role === role) {
      prev.content = `${prev.content}\n\n${m.content}`;
    } else {
      wireMessages.push({ role, content: m.content });
    }
  }
  if (wireMessages.length === 0) {
    wireMessages.push({ role: 'user', content: 'Continue.' });
  } else if (wireMessages[0].role === 'assistant') {
    wireMessages.unshift({ role: 'user', content: '[Start]' });
  }

  const s = req.sampling;
  const payload: Record<string, unknown> = {
    model: req.model,
    stream: true,
    max_tokens: s.max_tokens ?? 4096,
    messages: wireMessages,
    ...(systemParts.length > 0 ? { system: systemParts.join('\n\n') } : {}),
    ...(s.temperature !== undefined ? { temperature: s.temperature } : {}),
    ...(s.top_p !== undefined ? { top_p: s.top_p } : {}),
    ...(s.top_k !== undefined ? { top_k: s.top_k } : {}),
    ...(s.stop && s.stop.length > 0 ? { stop_sequences: s.stop } : {}),
    ...(req.channel.customIncludeBody ?? {}),
    ...(s.custom_include_body ?? {}),
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
    Accept: 'text/event-stream',
    ...(req.channel.headers ?? {}),
  };
  if (req.apiKey) {
    headers['x-api-key'] = req.apiKey;
  }

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: req.signal,
    });
  } catch (err) {
    if (req.signal?.aborted) {
      yield { type: 'finish', stopReason: 'aborted' };
      return;
    }
    yield { type: 'error', error: `Network error: ${(err as Error).message}`, code: 'NETWORK_ERROR' };
    return;
  }

  if (!response.ok || !response.body) {
    const errText = await response.text().catch(() => '');
    yield {
      type: 'error',
      error: `HTTP ${response.status}: ${errText.slice(0, 600)}`,
      code: `HTTP_${response.status}`,
    };
    return;
  }

  for await (const evt of parseSseStream(response.body, req.signal)) {
    try {
      const json = JSON.parse(evt.data) as Record<string, unknown>;
      const type = String(json.type ?? evt.event ?? '');
      if (type === 'content_block_delta') {
        const delta = json.delta as Record<string, unknown> | undefined;
        if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          yield { type: 'reasoning_delta', delta: delta.thinking };
        } else if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
          yield { type: 'text_delta', delta: delta.text };
        }
      } else if (type === 'error') {
        const err = json.error as Record<string, unknown> | undefined;
        yield { type: 'error', error: String(err?.message ?? JSON.stringify(json)), code: 'API_ERROR' };
        return;
      } else if (type === 'message_stop') {
        yield { type: 'finish', stopReason: 'stop' };
        return;
      }
    } catch {
      // ignore
    }
  }

  yield { type: 'finish', stopReason: 'stop' };
}

/**
 * Direct Google Gemini Generative Language API streaming client.
 */
export async function* streamGemini(req: DirectLlmRequest): AsyncGenerator<LlmStreamChunk> {
  const base = (req.channel.baseURL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const endpoint = `${base}/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`;

  const systemParts: string[] = [];
  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

  for (const m of req.messages) {
    if (!m.content) continue;
    if (m.role === 'system' && contents.length === 0) {
      systemParts.push(m.content);
      continue;
    }
    const role: 'user' | 'model' = m.role === 'assistant' ? 'model' : 'user';
    const prev = contents.at(-1);
    if (prev && prev.role === role) {
      prev.parts.push({ text: m.content });
    } else {
      contents.push({ role, parts: [{ text: m.content }] });
    }
  }
  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: 'Continue.' }] });
  }

  const s = req.sampling;
  const generationConfig: Record<string, unknown> = {
    ...(s.temperature !== undefined ? { temperature: s.temperature } : {}),
    ...(s.top_p !== undefined ? { topP: s.top_p } : {}),
    ...(s.top_k !== undefined ? { topK: s.top_k } : {}),
    ...(s.max_tokens !== undefined ? { maxOutputTokens: s.max_tokens } : {}),
    ...(s.stop && s.stop.length > 0 ? { stopSequences: s.stop } : {}),
  };

  const payload: Record<string, unknown> = {
    contents,
    generationConfig,
    ...(systemParts.length > 0
      ? { systemInstruction: { parts: [{ text: systemParts.join('\n\n') }] } }
      : {}),
    ...(req.channel.customIncludeBody ?? {}),
    ...(s.custom_include_body ?? {}),
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(req.channel.headers ?? {}),
  };
  if (req.apiKey) headers['x-goog-api-key'] = req.apiKey;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: req.signal,
    });
  } catch (err) {
    if (req.signal?.aborted) {
      yield { type: 'finish', stopReason: 'aborted' };
      return;
    }
    yield { type: 'error', error: `Network error: ${(err as Error).message}`, code: 'NETWORK_ERROR' };
    return;
  }

  if (!response.ok || !response.body) {
    const errText = await response.text().catch(() => '');
    yield {
      type: 'error',
      error: `HTTP ${response.status}: ${errText.slice(0, 600)}`,
      code: `HTTP_${response.status}`,
    };
    return;
  }

  for await (const evt of parseSseStream(response.body, req.signal)) {
    try {
      const json = JSON.parse(evt.data) as Record<string, unknown>;
      const cand = (json.candidates as Array<Record<string, unknown>> | undefined)?.[0];
      const parts = (cand?.content as Record<string, unknown> | undefined)?.parts as Array<Record<string, unknown>> | undefined;
      if (!Array.isArray(parts)) continue;
      for (const part of parts) {
        if (typeof part.text !== 'string' || !part.text) continue;
        if (part.thought === true) {
          yield { type: 'reasoning_delta', delta: part.text };
        } else {
          yield { type: 'text_delta', delta: part.text };
        }
      }
    } catch {
      // ignore
    }
  }

  yield { type: 'finish', stopReason: 'stop' };
}
