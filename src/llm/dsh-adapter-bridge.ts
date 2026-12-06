import { randomUUID } from 'node:crypto';
import type { LlmChannelProfile, NormalizedMessage, SamplingParameters } from '../shared/types.js';
import { normalizeForDshDeepSeek } from '../core/preset/post-process.js';
import type { LlmStreamChunk } from './direct-client.js';
import type { DshLlmServiceLike } from './dsh-channels.js';

function mapReasoningEffort(sampling: SamplingParameters): string | undefined {
  if (sampling.show_thoughts === false) return 'off';
  const raw = sampling.reasoning_effort;
  if (!raw || raw === 'auto') return undefined;
  if (raw === 'min' || raw === 'low') return 'low';
  if (raw === 'max') return 'max';
  if (raw === 'off' || raw === 'none') return 'off';
  return 'high';
}

/**
 * Bridge into DSH's managed `ctx.llm.stream(...)` for `deepseek-official` or other DSH-only providers.
 * Runs `normalizeForDshDeepSeek` so multi-system & mid-history `@D0 system` injections never crash
 * with `UNSUPPORTED_CONTENT`.
 */
export async function* streamViaDshNative(params: {
  dshLlm: DshLlmServiceLike;
  channel: LlmChannelProfile;
  model: string;
  messages: NormalizedMessage[];
  sampling: SamplingParameters;
  signal?: AbortSignal;
}): AsyncGenerator<LlmStreamChunk> {
  const { dshLlm, channel, model, messages, sampling, signal } = params;
  if (!dshLlm?.stream) {
    yield { type: 'error', error: 'DSH ctx.llm.stream service is unavailable', code: 'NO_DSH_LLM' };
    return;
  }

  const provider = channel.dshProviderId ?? channel.id.replace(/^dsh:/, '');
  const normalized = normalizeForDshDeepSeek(messages);

  const dshMessages = normalized.messages.map((m) => ({
    id: randomUUID(),
    role: m.role,
    content: [{ type: 'text', text: m.content }],
    source:
      m.role === 'assistant'
        ? { kind: 'model', provider, model }
        : { kind: 'user' },
  }));

  const effort = mapReasoningEffort(sampling);
  const options: Record<string, unknown> = {
    provider,
    model,
    ...(normalized.system ? { system: normalized.system } : {}),
    messages: dshMessages,
    ...(sampling.temperature !== undefined ? { temperature: sampling.temperature } : {}),
    ...(sampling.max_tokens !== undefined ? { maxTokens: sampling.max_tokens } : {}),
    ...(sampling.stop && sampling.stop.length > 0 ? { stop: sampling.stop } : {}),
    ...(effort !== undefined ? { reasoningEffort: effort } : {}),
    ...(signal ? { signal } : {}),
  };

  try {
    for await (const chunk of dshLlm.stream(options)) {
      if (signal?.aborted) {
        yield { type: 'finish', stopReason: 'aborted' };
        return;
      }
      const type = String(chunk.type ?? '');
      if (type === 'text-delta' || type === 'text_delta') {
        const delta = String(chunk.delta ?? chunk.text ?? '');
        if (delta) yield { type: 'text_delta', delta };
      } else if (type === 'reasoning-delta' || type === 'reasoning_delta' || type === 'thinking-delta') {
        const delta = String(chunk.delta ?? chunk.text ?? '');
        if (delta) yield { type: 'reasoning_delta', delta };
      } else if (type === 'finish') {
        const reason = chunk.reason as Record<string, unknown> | undefined;
        if (reason?.kind === 'error') {
          const fail = reason.failure as Record<string, unknown> | undefined;
          yield {
            type: 'error',
            error: String(fail?.message ?? 'DSH LLM error'),
            code: String(fail?.code ?? 'DSH_LLM_ERROR'),
          };
          return;
        }
        yield { type: 'finish', stopReason: String(reason?.kind ?? 'stop') };
        return;
      }
    }
    yield { type: 'finish', stopReason: 'stop' };
  } catch (err) {
    if (signal?.aborted) {
      yield { type: 'finish', stopReason: 'aborted' };
      return;
    }
    yield { type: 'error', error: (err as Error).message, code: 'DSH_LLM_EXCEPTION' };
  }
}
