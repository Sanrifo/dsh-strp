import type {
  LlmChannelProfile,
  NormalizedMessage,
  SamplingParameters,
} from '../shared/types.js';
import {
  streamAnthropicMessages,
  streamGemini,
  streamOpenAICompatible,
  type LlmStreamChunk,
} from './direct-client.js';
import { streamViaDshNative } from './dsh-adapter-bridge.js';
import { resolveChannelApiKey, type DshHostServices } from './dsh-channels.js';

export interface RouteLlmStreamParams {
  channel: LlmChannelProfile;
  model: string;
  messages: NormalizedMessage[];
  sampling: SamplingParameters;
  services: DshHostServices;
  signal?: AbortSignal;
}

export async function* routeLlmStream(params: RouteLlmStreamParams): AsyncGenerator<LlmStreamChunk> {
  const { channel, model, messages, sampling, services, signal } = params;

  if (channel.protocol === 'dsh-native') {
    if (!services.llm) {
      yield { type: 'error', error: 'DSH native LLM service is not available in standalone mode', code: 'NO_DSH_LLM' };
      return;
    }
    yield* streamViaDshNative({
      dshLlm: services.llm,
      channel,
      model,
      messages,
      sampling,
      signal,
    });
    return;
  }

  const apiKey = await resolveChannelApiKey(channel, services);
  const directReq = { channel, model, apiKey, messages, sampling, signal };

  switch (channel.protocol) {
    case 'anthropic-messages':
      yield* streamAnthropicMessages(directReq);
      break;
    case 'gemini':
      yield* streamGemini(directReq);
      break;
    case 'openai-completions':
    default:
      yield* streamOpenAICompatible(directReq);
      break;
  }
}

export async function testChannelConnection(
  channel: LlmChannelProfile,
  model: string,
  services: DshHostServices,
): Promise<{ ok: boolean; reply?: string; error?: string; latencyMs: number }> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);

  let text = '';
  try {
    for await (const chunk of routeLlmStream({
      channel,
      model,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      sampling: { max_tokens: 16, temperature: 0, show_thoughts: false },
      services,
      signal: controller.signal,
    })) {
      if (chunk.type === 'error') {
        return { ok: false, error: chunk.error, latencyMs: Date.now() - started };
      }
      if (chunk.type === 'text_delta') {
        text += chunk.delta;
        if (text.length >= 16) controller.abort();
      }
    }
    return { ok: true, reply: text.trim() || 'OK', latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, error: (err as Error).message, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}
