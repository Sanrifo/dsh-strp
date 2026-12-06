import type {
  LlmChannelProfile,
  LlmChannelPublicDTO,
  LlmModelEntry,
  LlmProtocol,
} from '../shared/types.js';

export interface DshLlmServiceLike {
  listProviders?: () => string[];
  listModels?: (provider: string) => Promise<Array<{ id: string; name?: string; contextWindow?: number; maxTokens?: number }>>;
  stream?: (options: Record<string, unknown>) => AsyncIterable<Record<string, unknown>>;
}

export interface DshCredentialsServiceLike {
  resolve?: (ref: string) => Promise<{ value: string; source: string } | undefined>;
  describe?: (ref: string) => Promise<{ configured: boolean; source?: string } | undefined>;
}

export interface DshSettingsServiceLike {
  describe?: (options?: Record<string, unknown>) => {
    sections?: Array<{ ns?: string; id?: string; value?: Record<string, unknown> }>;
  } | Array<{ ns?: string; id?: string; value?: Record<string, unknown> }>;
}

export interface DshHostServices {
  llm?: DshLlmServiceLike;
  credentials?: DshCredentialsServiceLike;
  settings?: DshSettingsServiceLike;
}

function mapPiAiApiToProtocol(api?: string): LlmProtocol {
  if (!api) return 'openai-completions';
  const lower = api.toLowerCase();
  if (lower.includes('anthropic')) return 'anthropic-messages';
  if (lower.includes('google') || lower.includes('gemini')) return 'gemini';
  return 'openai-completions';
}

export function toPublicChannelDTO(
  profile: LlmChannelProfile,
  hasCredential: boolean,
): LlmChannelPublicDTO {
  return {
    id: profile.id,
    name: profile.name,
    source: profile.source,
    protocol: profile.protocol,
    baseURL: profile.baseURL,
    apiKeyEnv: profile.apiKeyEnv,
    dshProviderId: profile.dshProviderId,
    hasCredential,
    models: profile.models,
    defaultModel: profile.defaultModel,
    customIncludeBody: profile.customIncludeBody,
  };
}

/**
 * Discover LLM providers already configured inside DSH (`llm-pi-ai` providers via `ctx.settings`
 * plus `deepseek-official` and any other providers registered on `ctx.llm`).
 * Raw secrets are NEVER returned in channel listings — only `apiKeyEnv` reference names.
 */
export async function discoverDshChannels(services: DshHostServices): Promise<{
  profiles: LlmChannelProfile[];
  publicDTOs: LlmChannelPublicDTO[];
}> {
  const profiles: LlmChannelProfile[] = [];
  const publicDTOs: LlmChannelPublicDTO[] = [];
  const seenProviders = new Set<string>();

  // 1. Inspect `llm-pi-ai` providers declared in DSH settings
  try {
    const described = services.settings?.describe?.();
    const sections = Array.isArray(described)
      ? described
      : Array.isArray(described?.sections)
        ? described.sections
        : [];

    const piAiSection = sections.find(
      (s) => s.ns === 'llm-pi-ai' || s.id === 'llm-pi-ai',
    );
    const rawProviders = piAiSection?.value?.providers;

    if (rawProviders && typeof rawProviders === 'object') {
      for (const [providerId, rawCfg] of Object.entries(rawProviders as Record<string, unknown>)) {
        if (!rawCfg || typeof rawCfg !== 'object') continue;
        const cfg = rawCfg as Record<string, unknown>;
        seenProviders.add(providerId);

        const api = typeof cfg.api === 'string' ? cfg.api : 'openai-completions';
        const baseURL = typeof cfg.baseURL === 'string' ? cfg.baseURL : undefined;
        const apiKeyEnv = typeof cfg.apiKeyEnv === 'string' ? cfg.apiKeyEnv : undefined;
        const headers =
          cfg.headers && typeof cfg.headers === 'object'
            ? (cfg.headers as Record<string, string>)
            : undefined;

        const models: LlmModelEntry[] = Array.isArray(cfg.models)
          ? (cfg.models as Array<Record<string, unknown>>)
              .filter((m) => typeof m?.id === 'string')
              .map((m) => ({
                id: String(m.id),
                name: typeof m.name === 'string' ? m.name : String(m.id),
                contextWindow: typeof m.contextWindow === 'number' ? m.contextWindow : undefined,
                maxTokens: typeof m.maxTokens === 'number' ? m.maxTokens : undefined,
              }))
          : [];

        // If settings didn't list explicit models, ask ctx.llm.listModels(providerId)
        if (models.length === 0 && services.llm?.listModels) {
          try {
            const listed = await services.llm.listModels(providerId);
            for (const m of listed ?? []) {
              models.push({
                id: m.id,
                name: m.name ?? m.id,
                contextWindow: m.contextWindow,
                maxTokens: m.maxTokens,
              });
            }
          } catch {
            // ignore discovery error for individual provider
          }
        }

        let hasCred = false;
        if (apiKeyEnv) {
          try {
            const desc = await services.credentials?.describe?.(apiKeyEnv);
            hasCred = Boolean(desc?.configured || process.env[apiKeyEnv]);
          } catch {
            hasCred = Boolean(process.env[apiKeyEnv]);
          }
        }

        const profile: LlmChannelProfile = {
          id: `dsh:${providerId}`,
          name: `DSH · ${providerId}`,
          source: 'dsh-pi-ai',
          protocol: baseURL ? mapPiAiApiToProtocol(api) : 'dsh-native',
          baseURL,
          apiKeyEnv,
          dshProviderId: providerId,
          headers,
          models,
          defaultModel: models[0]?.id,
        };

        profiles.push(profile);
        publicDTOs.push(toPublicChannelDTO(profile, hasCred));
      }
    }
  } catch {
    // Graceful fallback if settings service has a different shape
  }

  // 2. Discover remaining providers registered on ctx.llm (e.g. deepseek-official)
  if (services.llm?.listProviders) {
    try {
      const registered = services.llm.listProviders();
      for (const providerId of registered) {
        if (seenProviders.has(providerId)) continue;
        seenProviders.add(providerId);

        let models: LlmModelEntry[] = [];
        if (services.llm.listModels) {
          try {
            const listed = await services.llm.listModels(providerId);
            models = (listed ?? []).map((m) => ({
              id: m.id,
              name: m.name ?? m.id,
              contextWindow: m.contextWindow,
              maxTokens: m.maxTokens,
            }));
          } catch {
            // ignore
          }
        }

        const isDeepSeekOfficial = providerId === 'deepseek-official';
        const profile: LlmChannelProfile = {
          id: `dsh:${providerId}`,
          name: isDeepSeekOfficial ? 'DSH · DeepSeek Official' : `DSH · ${providerId}`,
          source: isDeepSeekOfficial ? 'dsh-deepseek-official' : 'dsh-pi-ai',
          protocol: 'dsh-native',
          dshProviderId: providerId,
          models,
          defaultModel: models[0]?.id,
        };
        profiles.push(profile);
        publicDTOs.push(toPublicChannelDTO(profile, models.length > 0));
      }
    } catch {
      // ignore
    }
  }

  return { profiles, publicDTOs };
}

/**
 * Resolve API key at dispatch time on Host only.
 */
export async function resolveChannelApiKey(
  profile: LlmChannelProfile,
  services: DshHostServices,
): Promise<string | undefined> {
  if (profile.apiKey && profile.apiKey.trim().length > 0) {
    return profile.apiKey.trim();
  }
  if (profile.apiKeyEnv) {
    try {
      const res = await services.credentials?.resolve?.(profile.apiKeyEnv);
      if (res?.value) return res.value;
    } catch {
      // fall back to process.env
    }
    const envVal = process.env[profile.apiKeyEnv];
    if (envVal && envVal.trim().length > 0) return envVal.trim();
  }
  return undefined;
}
