import {
  INJECTION_POSITION,
  NAMES_BEHAVIOR,
  type ChatCompletionPreset,
  type PresetPromptEntry,
  type PromptOrderItem,
  type RegexScriptData,
  type TavernHelperExtension,
} from '../../shared/types.js';
import { extractTavernHelperFromExtension } from '../card/parser.js';
import { normalizeRegexScript } from '../regex/engine.js';

export const BUILTIN_PROMPT_ORDER_IDS = [100001, 100000];

export function createDefaultPreset(): ChatCompletionPreset {
  const prompts: PresetPromptEntry[] = [
    {
      identifier: 'main',
      name: 'Main Prompt',
      role: 'system',
      system_prompt: true,
      content: "Write {{char}}'s next reply in a fictional chat between {{char}} and {{user}}.",
    },
    { identifier: 'worldInfoBefore', name: 'World Info (before)', system_prompt: true, marker: true },
    { identifier: 'personaDescription', name: 'Persona Description', system_prompt: true, marker: true },
    { identifier: 'charDescription', name: 'Char Description', system_prompt: true, marker: true },
    { identifier: 'charPersonality', name: 'Char Personality', system_prompt: true, marker: true },
    { identifier: 'scenario', name: 'Scenario', system_prompt: true, marker: true },
    { identifier: 'enhanceDefinitions', name: 'Enhance Definitions', role: 'system', system_prompt: true, content: '' },
    { identifier: 'nsfw', name: 'Auxiliary Prompt', role: 'system', system_prompt: true, content: '' },
    { identifier: 'worldInfoAfter', name: 'World Info (after)', system_prompt: true, marker: true },
    { identifier: 'dialogueExamples', name: 'Chat Examples', system_prompt: true, marker: true },
    { identifier: 'chatHistory', name: 'Chat History', system_prompt: true, marker: true },
    { identifier: 'jailbreak', name: 'Post-History Instructions', role: 'system', system_prompt: true, content: '' },
  ];

  const order: PromptOrderItem[] = prompts.map((p) => ({
    identifier: p.identifier,
    enabled: p.identifier !== 'enhanceDefinitions',
  }));

  return {
    temperature: 1.0,
    top_p: 1.0,
    top_k: 0,
    top_a: 0,
    min_p: 0,
    frequency_penalty: 0,
    presence_penalty: 0,
    repetition_penalty: 1,
    openai_max_context: 65536,
    openai_max_tokens: 4096,
    max_context_unlocked: true,
    seed: -1,
    n: 1,
    stream_openai: true,
    names_behavior: NAMES_BEHAVIOR.DEFAULT,
    squash_system_messages: false,
    continue_prefill: false,
    continue_postfix: ' ',
    assistant_prefill: '',
    assistant_impersonation: '',
    use_sysprompt: false,
    send_if_empty: '',
    impersonation_prompt: "[Write your next reply from the point of view of {{user}}, using the chat history so far as a guideline for the writing style of {{user}}. Don't write as {{char}} or system. Don't describe actions of {{char}}.]",
    new_chat_prompt: '[Start a new Chat]',
    new_group_chat_prompt: '[Start a new group chat. Group members: {{group}}]',
    new_example_chat_prompt: '[Example Chat]',
    continue_nudge_prompt: '[Continue your last message without repeating its original content.]',
    group_nudge_prompt: '[Write the next reply only as {{char}}.]',
    wi_format: '{0}',
    scenario_format: '{{scenario}}',
    personality_format: '{{personality}}',
    custom_prompt_post_processing: '',
    show_thoughts: true,
    reasoning_effort: 'auto',
    prompts,
    prompt_order: [{ character_id: 100001, order }],
    extensions: {},
  };
}

/**
 * Resolve active prompt_order list following SillyTavern's `100001 -> 100000 -> last` rule.
 */
export function resolveActivePromptOrder(preset: ChatCompletionPreset): PromptOrderItem[] {
  const lists = preset.prompt_order ?? [];
  for (const preferredId of BUILTIN_PROMPT_ORDER_IDS) {
    const found = lists.find((l) => String(l.character_id) === String(preferredId));
    if (found && Array.isArray(found.order)) return found.order;
  }
  const last = lists.at(-1);
  if (last && Array.isArray(last.order)) return last.order;
  return (preset.prompts ?? []).map((p) => ({
    identifier: p.identifier,
    enabled: p.enabled !== false,
  }));
}

export function getPresetRegexScripts(preset: ChatCompletionPreset): RegexScriptData[] {
  const raw = preset.extensions?.regex_scripts;
  if (!Array.isArray(raw)) return [];
  return raw.map((r, i) => normalizeRegexScript(r, `preset-regex-${i}`));
}

export function getPresetTavernHelper(preset: ChatCompletionPreset): TavernHelperExtension | undefined {
  return extractTavernHelperFromExtension(preset.extensions?.tavern_helper);
}

export function parsePresetJson(rawInput: unknown): ChatCompletionPreset {
  if (!rawInput || typeof rawInput !== 'object') {
    throw new Error('Preset JSON must be an object');
  }
  const raw = rawInput as Record<string, unknown>;
  const defaults = createDefaultPreset();

  const prompts: PresetPromptEntry[] = Array.isArray(raw.prompts)
    ? (raw.prompts as PresetPromptEntry[]).map((p) => ({
        ...p,
        identifier: String(p.identifier),
        name: String(p.name ?? p.identifier),
        role: p.role === 'user' || p.role === 'assistant' || p.role === 'system' ? p.role : 'system',
        injection_position: p.injection_position ?? INJECTION_POSITION.RELATIVE,
        injection_depth: p.injection_depth ?? 4,
        injection_order: p.injection_order ?? 100,
      }))
    : defaults.prompts;

  const prompt_order = Array.isArray(raw.prompt_order) && raw.prompt_order.length > 0
    ? (raw.prompt_order as ChatCompletionPreset['prompt_order'])
    : [{
        character_id: 100001,
        order: prompts.map((p) => ({ identifier: p.identifier, enabled: p.enabled !== false })),
      }];

  const ext = (raw.extensions && typeof raw.extensions === 'object'
    ? structuredClone(raw.extensions as Record<string, unknown>)
    : {}) as ChatCompletionPreset['extensions'];

  if (ext && Array.isArray(ext.regex_scripts)) {
    ext.regex_scripts = ext.regex_scripts.map((r, i) => normalizeRegexScript(r, `preset-regex-${i}`));
  }

  return {
    ...defaults,
    ...(raw as Partial<ChatCompletionPreset>),
    prompts,
    prompt_order,
    extensions: ext,
  };
}
