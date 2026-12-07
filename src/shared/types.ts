// ============================================================================
// SillyTavern v1.19.1 + TavernHelper + DSH RP Shared Contracts
// ============================================================================

export const INJECTION_POSITION = {
  RELATIVE: 0,
  ABSOLUTE: 1,
} as const;

export const NAMES_BEHAVIOR = {
  NONE: -1,
  DEFAULT: 0,
  COMPLETION: 1,
  CONTENT: 2,
} as const;

export const WI_POSITION = {
  before: 0,
  after: 1,
  ANTop: 2,
  ANBottom: 3,
  atDepth: 4,
  EMTop: 5,
  EMBottom: 6,
  outlet: 7,
} as const;

export const WI_LOGIC = {
  AND_ANY: 0,
  NOT_ALL: 1,
  NOT_ANY: 2,
  AND_ALL: 3,
} as const;

export const WI_ROLE = {
  SYSTEM: 0,
  USER: 1,
  ASSISTANT: 2,
} as const;

export const WI_INSERTION_STRATEGY = {
  evenly: 0,
  character_first: 1,
  global_first: 2,
} as const;

export const REGEX_SCRIPT_TYPE = {
  GLOBAL: 0,
  SCOPED: 1,
  PRESET: 2,
} as const;

export const REGEX_PLACEMENT = {
  MD_DISPLAY: 0,
  USER_INPUT: 1,
  AI_OUTPUT: 2,
  SLASH_COMMAND: 3,
  WORLD_INFO: 5,
  REASONING: 6,
} as const;

export const SUBSTITUTE_FIND_REGEX = {
  NONE: 0,
  RAW: 1,
  ESCAPED: 2,
} as const;

export const PERSONA_POSITION = {
  IN_PROMPT: 0,
  AFTER_CHAR: 1,
  TOP_AN: 2,
  BOTTOM_AN: 3,
  AT_DEPTH: 4,
  NONE: 9,
} as const;

export const EXTENSION_PROMPT_TYPE = {
  NONE: -1,
  IN_PROMPT: 0,
  IN_CHAT: 1,
  BEFORE_PROMPT: 2,
} as const;

export type PromptRole = 'system' | 'user' | 'assistant';

export type GenerationType =
  | 'normal'
  | 'continue'
  | 'impersonate'
  | 'swipe'
  | 'regenerate'
  | 'quiet';

export type PostProcessingMode =
  | ''
  | 'claude'
  | 'merge'
  | 'merge_tools'
  | 'semi'
  | 'semi_tools'
  | 'strict'
  | 'strict_tools'
  | 'single';

// ----------------------------------------------------------------------------
// TavernHelper (JS-Slash-Runner) Extensions
// ----------------------------------------------------------------------------

export interface TavernHelperScriptButton {
  name: string;
  visible: boolean;
}

export interface TavernHelperScript {
  type?: 'script';
  id: string;
  name: string;
  enabled: boolean;
  content: string;
  info?: string;
  button?: {
    enabled: boolean;
    buttons: TavernHelperScriptButton[];
  };
  data?: Record<string, unknown>;
}

export interface TavernHelperExtension {
  scripts?: TavernHelperScript[];
  variables?: Record<string, unknown>;
  [key: string]: unknown;
}

// ----------------------------------------------------------------------------
// Regex Extension
// ----------------------------------------------------------------------------

export interface RegexScriptData {
  id: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  trimStrings: string[];
  placement: number[];
  disabled: boolean;
  markdownOnly: boolean;
  promptOnly: boolean;
  runOnEdit: boolean;
  substituteRegex: number;
  minDepth: number | null;
  maxDepth: number | null;
}

// ----------------------------------------------------------------------------
// World Info / Lorebook
// ----------------------------------------------------------------------------

export interface CharacterBookEntry {
  id?: number;
  keys: string[];
  secondary_keys?: string[];
  comment?: string;
  name?: string;
  content: string;
  constant?: boolean;
  selective?: boolean;
  insertion_order?: number;
  priority?: number;
  enabled?: boolean;
  position?: 'before_char' | 'after_char' | number;
  use_regex?: boolean;
  case_sensitive?: boolean;
  extensions?: Record<string, unknown>;
}

export interface CharacterBook {
  name?: string;
  description?: string;
  scan_depth?: number;
  token_budget?: number;
  recursive_scanning?: boolean;
  extensions?: Record<string, unknown>;
  entries: CharacterBookEntry[] | Record<string, CharacterBookEntry>;
}

export interface WorldInfoCharacterFilter {
  isExclude: boolean;
  names: string[];
  tags: string[];
}

export interface WorldInfoEntry {
  uid: number;
  key: string[];
  keysecondary: string[];
  comment: string;
  content: string;
  constant: boolean;
  vectorized: boolean;
  selective: boolean;
  selectiveLogic: number;
  addMemo: boolean;
  order: number;
  position: number;
  disable: boolean;
  ignoreBudget: boolean;
  excludeRecursion: boolean;
  preventRecursion: boolean;
  delayUntilRecursion: number | boolean;
  matchPersonaDescription: boolean;
  matchCharacterDescription: boolean;
  matchCharacterPersonality: boolean;
  matchCharacterDepthPrompt: boolean;
  matchScenario: boolean;
  matchCreatorNotes: boolean;
  probability: number;
  useProbability: boolean;
  depth: number;
  role: number;
  outletName: string;
  group: string;
  groupOverride: boolean;
  groupWeight: number;
  scanDepth: number | null;
  caseSensitive: boolean | null;
  matchWholeWords: boolean | null;
  useGroupScoring: boolean | null;
  automationId: string;
  sticky: number | null;
  cooldown: number | null;
  delay: number | null;
  triggers: string[];
  characterFilter?: WorldInfoCharacterFilter;
  displayIndex?: number;
  extensions?: Record<string, unknown>;
}

export interface WorldInfoBook {
  id: string;
  name: string;
  entries: Record<string, WorldInfoEntry>;
  originalData?: Record<string, unknown>;
  updatedAt?: string;
}

export interface TimedEffectEntry {
  hash: number;
  start: number;
  end: number;
  protected?: boolean;
}

export interface TimedWorldInfoState {
  sticky: Record<string, TimedEffectEntry>;
  cooldown: Record<string, TimedEffectEntry>;
}

export interface WorldInfoActivationTrace {
  world: string;
  uid: number;
  comment: string;
  position: number;
  depth: number;
  role: number;
  order: number;
  reason: string;
  tokens: number;
  outletName?: string;
}

// ----------------------------------------------------------------------------
// Character Cards (V1 / V2 / V3)
// ----------------------------------------------------------------------------

export interface CharacterDepthPrompt {
  prompt: string;
  depth: number;
  role: PromptRole;
}

export interface CharacterCardAsset {
  type: string;
  uri: string;
  name: string;
  ext: string;
}

export interface TavernCardData {
  name: string;
  description: string;
  personality: string;
  scenario: string;
  first_mes: string;
  mes_example: string;
  creator_notes: string;
  system_prompt: string;
  post_history_instructions: string;
  alternate_greetings: string[];
  group_only_greetings?: string[];
  tags: string[];
  creator: string;
  character_version: string;
  character_book?: CharacterBook;
  assets?: CharacterCardAsset[];
  extensions: {
    talkativeness?: number | string;
    fav?: boolean;
    world?: string;
    depth_prompt?: CharacterDepthPrompt;
    regex_scripts?: RegexScriptData[];
    tavern_helper?: TavernHelperExtension;
    [key: string]: unknown;
  };
}

export interface TavernCardV2OrV3 {
  spec: 'chara_card_v2' | 'chara_card_v3';
  spec_version: string;
  name: string;
  description: string;
  personality: string;
  scenario: string;
  first_mes: string;
  mes_example: string;
  creatorcomment?: string;
  tags?: string[];
  talkativeness?: number | string;
  fav?: boolean;
  avatar?: string;
  create_date?: string;
  data: TavernCardData;
}

export interface CharacterRecord {
  id: string;
  name: string;
  avatarFile?: string;
  linkedWorldbookId?: string;
  auxWorldbookIds?: string[];
  card: TavernCardV2OrV3;
  createdAt: string;
  updatedAt: string;
}

// ----------------------------------------------------------------------------
// Chat Completion Preset & Prompt Manager
// ----------------------------------------------------------------------------

export interface PresetPromptEntry {
  identifier: string;
  name: string;
  role?: PromptRole;
  content?: string;
  system_prompt?: boolean;
  marker?: boolean;
  enabled?: boolean;
  injection_position?: number;
  injection_depth?: number;
  injection_order?: number;
  injection_trigger?: string[];
  forbid_overrides?: boolean;
  extension?: boolean;
}

export interface PresetPromptUpdatePatch {
  name?: string;
  role?: PromptRole;
  content?: string;
  enabled?: boolean;
  injection_position?: number;
  injection_depth?: number;
  injection_order?: number;
  forbid_overrides?: boolean;
}

export interface PresetContinueSettingsPatch {
  continue_nudge_prompt?: string;
  continue_prefill?: boolean;
}

export interface ContinueQuickPrompt {
  id: string;
  label: string;
  content: string;
}

export const DEFAULT_CONTINUE_QUICK_PROMPTS: ReadonlyArray<ContinueQuickPrompt> = [
  {
    id: 'default-novel',
    label: '小说视角推进（代演 {{user}}）',
    content:
      '[请以小说叙事视角自然承接上一轮剧情继续往下推进，可根据情节需要自然描写{{user}}的反应、心理与对话，不要重复前文已写过的内容，保持原有文风与输出格式。]',
  },
  {
    id: 'default-solo',
    label: '单人对话（不代演 {{user}}）',
    content:
      '[{{user}}暂未行动或发言。请聚焦环境变化与其他角色的反应继续推进剧情，不要重复前文已写过的内容，不要代替{{user}}说话或做决定，保持原有文风与输出格式。]',
  },
  {
    id: 'default-minimal',
    label: '精简推进（通用）',
    content: '[请自然承接上一轮内容继续推进剧情，不要重复前文，保持原有文风与输出格式。]',
  },
  {
    id: 'default-en',
    label: '原版英文（ST 默认）',
    content: '[Continue your last message without repeating its original content.]',
  },
];

export function createDefaultContinueQuickPrompts(): ContinueQuickPrompt[] {
  return DEFAULT_CONTINUE_QUICK_PROMPTS.map((item) => ({ ...item }));
}

export interface PromptOrderItem {
  identifier: string;
  enabled: boolean;
}

export interface PromptOrderList {
  character_id: number | string;
  order: PromptOrderItem[];
}

export interface ChatCompletionPreset {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  top_a?: number;
  min_p?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  repetition_penalty?: number;
  openai_max_context?: number;
  openai_max_tokens?: number;
  max_context_unlocked?: boolean;
  seed?: number;
  n?: number;
  stream_openai?: boolean;
  names_behavior?: number;
  squash_system_messages?: boolean;
  continue_prefill?: boolean;
  continue_postfix?: string;
  assistant_prefill?: string;
  assistant_impersonation?: string;
  use_sysprompt?: boolean;
  send_if_empty?: string;
  impersonation_prompt?: string;
  new_chat_prompt?: string;
  new_group_chat_prompt?: string;
  new_example_chat_prompt?: string;
  continue_nudge_prompt?: string;
  group_nudge_prompt?: string;
  wi_format?: string;
  scenario_format?: string;
  personality_format?: string;
  custom_prompt_post_processing?: PostProcessingMode;
  show_thoughts?: boolean;
  reasoning_effort?: string;
  verbosity?: string;
  stop?: string[];
  prompts: PresetPromptEntry[];
  prompt_order: PromptOrderList[];
  extensions?: {
    regex_scripts?: RegexScriptData[];
    tavern_helper?: TavernHelperExtension;
    SPreset?: Record<string, unknown>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface PresetRecord {
  id: string;
  name: string;
  preset: ChatCompletionPreset;
  updatedAt: string;
}

// ----------------------------------------------------------------------------
// Persona, Author's Note, Variables & Chat (.jsonl)
// ----------------------------------------------------------------------------

export interface PersonaRecord {
  id: string;
  name: string;
  title?: string;
  description: string;
  position: number;
  depth: number;
  role: number;
  lorebookId?: string;
}

export interface AuthorsNoteConfig {
  prompt: string;
  depth: number;
  interval: number;
  position: number;
  role: number;
  allowWIScan: boolean;
}

export type VariableScope = 'global' | 'preset' | 'character' | 'chat' | 'message';

export interface ChatMessageExtra {
  api?: string;
  model?: string;
  type?: string;
  reasoning?: string;
  reasoning_type?: 'model' | 'parsed' | 'manual' | 'edited';
  reasoning_duration?: number | null;
  reasoning_signature?: string | null;
  token_count?: number;
  display_text?: string;
  branches?: string[];
  bias?: string | null;
  isSmallSys?: boolean;
  swipeable?: boolean;
  [key: string]: unknown;
}

export interface ChatSwipeInfo {
  send_date?: string | number;
  gen_started?: string | number;
  gen_finished?: string | number;
  extra?: ChatMessageExtra;
}

export interface ChatMessage {
  name: string;
  mes: string;
  is_user: boolean;
  is_system?: boolean;
  send_date?: string | number;
  gen_started?: string | number;
  gen_finished?: string | number;
  force_avatar?: string;
  original_avatar?: string;
  swipes?: string[];
  swipe_id?: number;
  swipe_info?: ChatSwipeInfo[];
  /** Per-swipe message variables (JS-Slash-Runner / MVU bedrock) */
  variables?: Array<Record<string, unknown>>;
  extra?: ChatMessageExtra;
}

export interface ChatMetadata {
  integrity?: string;
  tainted?: boolean;
  main_chat?: string;
  world_info?: string;
  variables?: Record<string, unknown>;
  timedWorldInfo?: TimedWorldInfoState;
  note_prompt?: string;
  note_depth?: number;
  note_interval?: number;
  note_position?: number;
  note_role?: number;
  persona?: string;
  scenario?: string;
  chat_id_hash?: number;
  pick_reroll_seed?: number;
  [key: string]: unknown;
}

export interface ChatHeader {
  user_name: string;
  character_name: string;
  create_date?: string;
  chat_metadata: ChatMetadata;
}

export interface ChatDocument {
  id: string;
  cardId: string;
  title: string;
  header: ChatHeader;
  messages: ChatMessage[];
  updatedAt: string;
}

export interface ChatSummary {
  id: string;
  cardId: string;
  title: string;
  messageCount: number;
  lastMessagePreview: string;
  updatedAt: string;
  mainChat?: string;
}

// ----------------------------------------------------------------------------
// LLM Channels & Streaming
// ----------------------------------------------------------------------------

export type LlmProtocol =
  | 'openai-completions'
  | 'anthropic-messages'
  | 'gemini'
  | 'dsh-native';

export type LlmChannelSource =
  | 'dsh-pi-ai'
  | 'dsh-deepseek-official'
  | 'custom';

export interface LlmModelEntry {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
}

export interface LlmChannelProfile {
  id: string;
  name: string;
  source: LlmChannelSource;
  protocol: LlmProtocol;
  baseURL?: string;
  /** Stored only on host; never returned in public DTOs */
  apiKey?: string;
  /** DSH credential reference (e.g. SILICONFLOW_API_KEY) */
  apiKeyEnv?: string;
  /** Underlying DSH provider id when backed by DSH */
  dshProviderId?: string;
  headers?: Record<string, string>;
  models: LlmModelEntry[];
  defaultModel?: string;
  customIncludeBody?: Record<string, unknown>;
}

export interface LlmChannelPublicDTO {
  id: string;
  name: string;
  source: LlmChannelSource;
  protocol: LlmProtocol;
  baseURL?: string;
  apiKeyEnv?: string;
  dshProviderId?: string;
  hasCredential: boolean;
  models: LlmModelEntry[];
  defaultModel?: string;
  customIncludeBody?: Record<string, unknown>;
}

export interface NormalizedMessage {
  role: PromptRole;
  content: string;
  name?: string;
  identifier?: string;
}

export interface DynamicPromptInjection {
  id: string;
  content: string;
  position: 'in_chat' | 'none' | 'before_prompt' | 'in_prompt';
  depth: number;
  role: PromptRole;
  order?: number;
  scan?: boolean;
}

export interface SamplingParameters {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  top_a?: number;
  min_p?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  repetition_penalty?: number;
  max_tokens?: number;
  seed?: number;
  stop?: string[];
  show_thoughts?: boolean;
  reasoning_effort?: string;
  custom_include_body?: Record<string, unknown>;
}

export interface DryRunResult {
  messages: NormalizedMessage[];
  sampling: SamplingParameters;
  estimatedTokens: number;
  maxContext: number;
  maxTokens: number;
  activatedWorldInfo: WorldInfoActivationTrace[];
  appliedRegexCount: number;
  warnings: string[];
  variablesSnapshot: {
    global: Record<string, unknown>;
    chat: Record<string, unknown>;
    latestMessage: Record<string, unknown>;
  };
}

export type StreamEvent =
  | { type: 'meta'; dryRun: DryRunResult; targetMessageIndex: number; swipeId: number }
  | { type: 'reasoning_delta'; delta: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'done'; message: ChatMessage; messageIndex: number; chat: ChatDocument }
  | { type: 'error'; error: string; code?: string };

// ----------------------------------------------------------------------------
// App Settings, Trust & Bootstrap
// ----------------------------------------------------------------------------

export interface WorldInfoSettings {
  depth: number;
  budgetPercent: number;
  budgetCap: number;
  recursive: boolean;
  maxRecursionSteps: number;
  minActivations: number;
  minActivationsDepthMax: number;
  caseSensitive: boolean;
  matchWholeWords: boolean;
  useGroupScoring: boolean;
  insertionStrategy: number;
  includeNames: boolean;
  globalBookIds: string[];
}

export interface AppSettings {
  activeCardId?: string;
  activeChatId?: string;
  activePresetId?: string;
  activePersonaId: string;
  activeChannelId?: string;
  activeModel?: string;
  postProcessingOverride?: PostProcessingMode | 'preset';
  enableEjs: boolean;
  worldInfo: WorldInfoSettings;
  authorsNote: AuthorsNoteConfig;
  globalScripts: TavernHelperScript[];
  continueQuickPrompts?: ContinueQuickPrompt[];
}

export interface TrustState {
  trustedCards: Record<string, { trustedAt: string; name: string }>;
  trustedPresets: Record<string, { trustedAt: string; name: string }>;
}

export interface BootstrapPayload {
  settings: AppSettings;
  cards: CharacterRecord[];
  presets: PresetRecord[];
  worldbooks: WorldInfoBook[];
  globalRegex: RegexScriptData[];
  personas: PersonaRecord[];
  channels: LlmChannelPublicDTO[];
  globalVariables: Record<string, unknown>;
  trust: TrustState;
  chatsByCard: Record<string, ChatSummary[]>;
  activeChat?: ChatDocument;
}
