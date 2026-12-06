import type {
  AuthorsNoteConfig,
  ChatCompletionPreset,
  ChatDocument,
  DynamicPromptInjection,
  DryRunResult,
  GenerationType,
  PersonaRecord,
  PostProcessingMode,
  RegexScriptData,
  TavernCardV2OrV3,
  TimedWorldInfoState,
  WorldInfoBook,
  WorldInfoSettings,
} from '../../shared/types.js';
import type { MacroContext } from '../macro/engine.js';
import { VariableStore } from '../macro/variables.js';
import { getPresetRegexScripts, getPresetTavernHelper } from '../preset/parser.js';
import { assembleChatCompletionPrompt } from '../preset/prompt-manager.js';
import { collectOrderedRegexScripts, normalizeRegexScript } from '../regex/engine.js';
import { DEFAULT_WI_SETTINGS, evaluateWorldInfo } from '../worldinfo/engine.js';
import { extractTavernHelperFromExtension } from '../card/parser.js';

export interface PipelineAssembleParams {
  card: TavernCardV2OrV3;
  preset: ChatCompletionPreset;
  chat: ChatDocument;
  persona?: PersonaRecord;
  authorsNote?: AuthorsNoteConfig;
  worldbooks: {
    chat: WorldInfoBook[];
    persona: WorldInfoBook[];
    character: WorldInfoBook[];
    global: WorldInfoBook[];
  };
  globalRegex: RegexScriptData[];
  globalVariables: Record<string, unknown>;
  wiSettings?: WorldInfoSettings;
  generationType: GenerationType;
  modelName?: string;
  quietPrompt?: string;
  dynamicInjections?: DynamicPromptInjection[];
  postProcessingOverride?: PostProcessingMode | 'preset';
  enableEjs?: boolean;
  isDryRun?: boolean;
}

export interface PipelineAssembleOutput {
  dryRun: DryRunResult;
  nextTimedWorldInfo: TimedWorldInfoState;
  variableStore: VariableStore;
  orderedRegex: RegexScriptData[];
}

export function assembleGenerationPipeline(params: PipelineAssembleParams): PipelineAssembleOutput {
  const {
    card,
    preset,
    chat,
    persona,
    authorsNote,
    worldbooks,
    globalRegex,
    globalVariables,
    wiSettings = DEFAULT_WI_SETTINGS,
    generationType,
    modelName,
    quietPrompt,
    dynamicInjections,
    postProcessingOverride,
    enableEjs = false,
    isDryRun = false,
  } = params;

  // For swipe / regenerate, exclude the last non-user message from the prompt history
  let promptMessages = chat.messages;
  if ((generationType === 'swipe' || generationType === 'regenerate') && promptMessages.length > 0) {
    const last = promptMessages[promptMessages.length - 1];
    if (!last.is_user) {
      promptMessages = promptMessages.slice(0, -1);
    }
  }

  const presetTh = getPresetTavernHelper(preset);
  const cardTh = extractTavernHelperFromExtension(card.data.extensions?.tavern_helper);

  const variableStore = new VariableStore({
    global: structuredClone(globalVariables),
    preset: structuredClone((presetTh?.variables as Record<string, unknown>) ?? {}),
    character: structuredClone((cardTh?.variables as Record<string, unknown>) ?? {}),
    chat: structuredClone(chat.header.chat_metadata.variables ?? {}),
    messages: isDryRun ? structuredClone(chat.messages) : chat.messages,
  });

  const userName = persona?.name || chat.header.user_name || 'User';
  const charName = card.data.name || chat.header.character_name || 'Character';

  // All entries lookup for EJS `getwi(key)`
  const allBooks = [
    ...worldbooks.chat,
    ...worldbooks.persona,
    ...worldbooks.character,
    ...worldbooks.global,
  ];
  const getWorldInfoEntry = (keyOrComment: string): string => {
    for (const book of allBooks) {
      for (const e of Object.values(book.entries)) {
        if (e.comment === keyOrComment || e.key.includes(keyOrComment)) {
          return e.content;
        }
      }
    }
    return '';
  };

  const macroCtx: MacroContext = {
    userName,
    charName,
    card,
    personaDescription: persona?.description ?? '',
    modelName,
    messages: promptMessages,
    variables: variableStore,
    chatIdHash: chat.header.chat_metadata.chat_id_hash,
    pickRerollSeed: chat.header.chat_metadata.pick_reroll_seed,
    enableEjs,
    getWorldInfoEntry,
  };

  const cardRegex = Array.isArray(card.data.extensions?.regex_scripts)
    ? card.data.extensions.regex_scripts.map((r, i) => normalizeRegexScript(r, `card-regex-${i}`))
    : [];
  const presetRegex = getPresetRegexScripts(preset);
  const orderedRegex = collectOrderedRegexScripts({
    global: globalRegex,
    preset: presetRegex,
    scoped: cardRegex,
  });

  // Collect extra scan texts when `allowWIScan` is enabled
  const injectScanTexts: string[] = [];
  if (authorsNote?.allowWIScan) {
    if (authorsNote.prompt) injectScanTexts.push(authorsNote.prompt);
    if (card.data.extensions?.depth_prompt?.prompt) {
      injectScanTexts.push(card.data.extensions.depth_prompt.prompt);
    }
  }
  if (quietPrompt) injectScanTexts.push(quietPrompt);
  for (const inj of dynamicInjections ?? []) {
    if (inj.scan && inj.content) injectScanTexts.push(inj.content);
  }

  // Evaluate World Info
  const maxContext = Math.max(512, preset.openai_max_context ?? 65536);
  const wiResult = evaluateWorldInfo({
    chatBooks: worldbooks.chat,
    personaBooks: worldbooks.persona,
    characterBooks: worldbooks.character,
    globalBooks: worldbooks.global,
    messages: promptMessages,
    maxContext,
    settings: wiSettings,
    macroCtx,
    regexScripts: orderedRegex,
    generationType,
    card,
    personaDescription: persona?.description,
    injectScanTexts,
    timedState: chat.header.chat_metadata.timedWorldInfo,
    isDryRun,
  });

  // Assemble full Chat Completion prompt
  const assembled = assembleChatCompletionPrompt({
    preset,
    card,
    messages: promptMessages,
    persona,
    authorsNote,
    worldInfo: wiResult,
    regexScripts: orderedRegex,
    macroCtx,
    generationType,
    quietPrompt,
    dynamicInjections,
    postProcessingOverride,
    wiSettings,
    isDryRun,
  });

  const latestMsgVars =
    chat.messages.length > 0 ? variableStore.getVariables({ type: 'message', message_id: 'latest' }) : {};

  return {
    dryRun: {
      messages: assembled.messages,
      sampling: assembled.sampling,
      estimatedTokens: assembled.estimatedTokens,
      maxContext: assembled.maxContext,
      maxTokens: assembled.maxTokens,
      activatedWorldInfo: wiResult.traces,
      appliedRegexCount: assembled.regexAppliedCount,
      warnings: assembled.warnings,
      variablesSnapshot: {
        global: variableStore.getVariables({ type: 'global' }),
        chat: variableStore.getVariables({ type: 'chat' }),
        latestMessage: latestMsgVars,
      },
    },
    nextTimedWorldInfo: wiResult.timedState,
    variableStore,
    orderedRegex,
  };
}
