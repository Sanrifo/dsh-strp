import {
  EXTENSION_PROMPT_TYPE,
  INJECTION_POSITION,
  NAMES_BEHAVIOR,
  PERSONA_POSITION,
  REGEX_PLACEMENT,
  type AuthorsNoteConfig,
  type ChatCompletionPreset,
  type ChatMessage,
  type DynamicPromptInjection,
  type GenerationType,
  type NormalizedMessage,
  type PersonaRecord,
  type PostProcessingMode,
  type PresetPromptEntry,
  type PromptRole,
  type RegexScriptData,
  type SamplingParameters,
  type TavernCardV2OrV3,
  type WorldInfoSettings,
} from '../../shared/types.js';
import { evaluateMacros, type MacroContext } from '../macro/engine.js';
import { getRegexedString } from '../regex/engine.js';
import { estimateMessageTokens, sanitizeOpenAIName, stringFormat } from '../utils/tokens.js';
import type { WorldInfoEvaluationResult } from '../worldinfo/engine.js';
import { resolveActivePromptOrder } from './parser.js';
import { applyPromptPostProcessing, squashSystemMessages } from './post-process.js';

export interface PromptAssemblyInput {
  preset: ChatCompletionPreset;
  card: TavernCardV2OrV3;
  messages: ChatMessage[];
  persona?: PersonaRecord;
  authorsNote?: AuthorsNoteConfig;
  worldInfo: WorldInfoEvaluationResult;
  regexScripts: RegexScriptData[];
  macroCtx: MacroContext;
  generationType: GenerationType;
  quietPrompt?: string;
  dynamicInjections?: DynamicPromptInjection[];
  postProcessingOverride?: PostProcessingMode | 'preset';
  wiSettings?: WorldInfoSettings;
  isDryRun?: boolean;
}

export interface PromptAssemblyOutput {
  messages: NormalizedMessage[];
  sampling: SamplingParameters;
  estimatedTokens: number;
  maxContext: number;
  maxTokens: number;
  regexAppliedCount: number;
  warnings: string[];
}

function roleFromNum(role: number): PromptRole {
  if (role === 1) return 'user';
  if (role === 2) return 'assistant';
  return 'system';
}

function parseDialogueExamples(
  rawExamples: string,
  emTop: string,
  emBottom: string,
  newExamplePrompt: string,
  macroCtx: MacroContext,
): NormalizedMessage[] {
  const blocks: string[] = [];
  if (emTop) blocks.push(emTop);
  if (rawExamples.trim()) {
    const parts = rawExamples
      .split(/<START>/i)
      .map((s) => s.trim())
      .filter(Boolean);
    blocks.push(...parts);
  }
  if (emBottom) blocks.push(emBottom);

  const out: NormalizedMessage[] = [];
  for (const block of blocks) {
    if (newExamplePrompt) {
      out.push({
        role: 'system',
        content: evaluateMacros(newExamplePrompt, macroCtx),
        identifier: 'newChat',
      });
    }
    const expanded = evaluateMacros(block, macroCtx);
    const lines = expanded.split(/\r?\n/);
    let curRole: 'example_user' | 'example_assistant' | null = null;
    let curBuf: string[] = [];

    const flush = () => {
      if (curRole && curBuf.length > 0) {
        out.push({
          role: 'system',
          name: curRole,
          content: curBuf.join('\n').trim(),
          identifier: 'dialogueExamples',
        });
      }
      curBuf = [];
    };

    const userPrefix = `${macroCtx.userName}:`;
    const charPrefix = `${macroCtx.charName}:`;
    for (const line of lines) {
      if (line.startsWith(userPrefix)) {
        flush();
        curRole = 'example_user';
        curBuf.push(line.slice(userPrefix.length).trim());
      } else if (line.startsWith(charPrefix)) {
        flush();
        curRole = 'example_assistant';
        curBuf.push(line.slice(charPrefix.length).trim());
      } else if (curRole) {
        curBuf.push(line);
      } else {
        out.push({ role: 'system', content: line, identifier: 'dialogueExamples' });
      }
    }
    flush();
  }
  return out;
}

export function extractSamplingParameters(preset: ChatCompletionPreset): SamplingParameters {
  const s: SamplingParameters = {};
  if (typeof preset.temperature === 'number') s.temperature = preset.temperature;
  if (typeof preset.top_p === 'number') s.top_p = preset.top_p;
  if (typeof preset.top_k === 'number' && preset.top_k > 0) s.top_k = preset.top_k;
  if (typeof preset.top_a === 'number' && preset.top_a > 0) s.top_a = preset.top_a;
  if (typeof preset.min_p === 'number' && preset.min_p > 0) s.min_p = preset.min_p;
  if (typeof preset.frequency_penalty === 'number' && preset.frequency_penalty !== 0) {
    s.frequency_penalty = preset.frequency_penalty;
  }
  if (typeof preset.presence_penalty === 'number' && preset.presence_penalty !== 0) {
    s.presence_penalty = preset.presence_penalty;
  }
  if (typeof preset.repetition_penalty === 'number' && preset.repetition_penalty !== 1) {
    s.repetition_penalty = preset.repetition_penalty;
  }
  if (typeof preset.openai_max_tokens === 'number' && preset.openai_max_tokens > 0) {
    s.max_tokens = preset.openai_max_tokens;
  }
  if (typeof preset.seed === 'number' && preset.seed >= 0) {
    s.seed = preset.seed;
  }
  if (Array.isArray(preset.stop) && preset.stop.length > 0) {
    s.stop = [...preset.stop];
  }
  if (typeof preset.show_thoughts === 'boolean') s.show_thoughts = preset.show_thoughts;
  if (typeof preset.reasoning_effort === 'string') s.reasoning_effort = preset.reasoning_effort;
  return s;
}

function shouldTriggerPrompt(prompt: PresetPromptEntry, genType: GenerationType): boolean {
  if (!Array.isArray(prompt.injection_trigger) || prompt.injection_trigger.length === 0) {
    return true;
  }
  return prompt.injection_trigger.includes(genType);
}

/**
 * Full SillyTavern Chat Completion Prompt Manager pipeline:
 * 1. Evaluates enabled prompts in exact `prompt_order` (ensuring `{{setvar}}` runs before `{{getvar}}`)
 * 2. Populates all 12 built-in markers & card system_prompt/post_history_instructions overrides
 * 3. Runs `promptOnly` regex over chat history (so `{{getvar}}` set in preset prompts works!)
 * 4. Injects ABSOLUTE (`injection_position === 1`) prompts + IN_CHAT extensions (WI atDepth, depth_prompt, AN, Persona, TavernHelper)
 * 5. Applies token budget trimming, control prompts, `squash_system_messages`, and `custom_prompt_post_processing`.
 */
export function assembleChatCompletionPrompt(input: PromptAssemblyInput): PromptAssemblyOutput {
  const {
    preset,
    card,
    messages: rawMessages,
    persona,
    authorsNote,
    worldInfo,
    regexScripts,
    macroCtx,
    generationType,
    quietPrompt,
    dynamicInjections = [],
    isDryRun = false,
  } = input;

  const warnings: string[] = [];
  let regexAppliedCount = worldInfo.regexAppliedCount;

  const maxContext = Math.max(512, preset.openai_max_context ?? 65536);
  const maxTokens = Math.max(64, preset.openai_max_tokens ?? 4096);
  const tokenBudget = Math.max(256, maxContext - maxTokens - 3);

  // Attach outlets to macroCtx for `{{outlet::name}}`
  const effectiveMacroCtx: MacroContext = {
    ...macroCtx,
    outlets: { ...(macroCtx.outlets ?? {}), ...worldInfo.outlets },
    maxContext,
    maxResponse: maxTokens,
    lastGenerationType: generationType,
  };

  // Resolve Author's Note (with WI ANTop / ANBottom + Persona TOP_AN / BOTTOM_AN)
  const userMessageCount = rawMessages.filter((m) => m.is_user && !m.is_system).length;
  let effectiveAnText = '';
  const anInterval = authorsNote?.interval ?? 1;
  const anActive = Boolean(
    authorsNote &&
    anInterval > 0 &&
    (anInterval === 1 || userMessageCount % anInterval === 0),
  );
  if (anActive && authorsNote) {
    const parts: string[] = [];
    if (persona?.description && persona.position === PERSONA_POSITION.TOP_AN) {
      parts.push(evaluateMacros(persona.description, effectiveMacroCtx));
    }
    if (worldInfo.anTop) parts.push(worldInfo.anTop);
    if (authorsNote.prompt.trim()) parts.push(evaluateMacros(authorsNote.prompt, effectiveMacroCtx));
    if (worldInfo.anBottom) parts.push(worldInfo.anBottom);
    if (persona?.description && persona.position === PERSONA_POSITION.BOTTOM_AN) {
      parts.push(evaluateMacros(persona.description, effectiveMacroCtx));
    }
    effectiveAnText = parts.filter(Boolean).join('\n');
  } else if (worldInfo.anTop || worldInfo.anBottom) {
    effectiveAnText = [worldInfo.anTop, worldInfo.anBottom].filter(Boolean).join('\n');
  }

  // Collect IN_CHAT & relative extension prompts
  interface InChatExt {
    depth: number;
    role: PromptRole;
    order: number;
    content: string;
    id: string;
  }
  const inChatExts: InChatExt[] = [];
  const relativeBeforeMain: string[] = [];
  const relativeAfterMain: string[] = [];

  if (effectiveAnText) {
    const anPos = authorsNote?.position ?? EXTENSION_PROMPT_TYPE.IN_CHAT;
    if (anPos === EXTENSION_PROMPT_TYPE.BEFORE_PROMPT) relativeBeforeMain.push(effectiveAnText);
    else if (anPos === EXTENSION_PROMPT_TYPE.IN_PROMPT) relativeAfterMain.push(effectiveAnText);
    else if (anPos === EXTENSION_PROMPT_TYPE.IN_CHAT) {
      inChatExts.push({
        id: '2_floating_prompt',
        depth: authorsNote?.depth ?? 4,
        role: roleFromNum(authorsNote?.role ?? 0),
        order: 100,
        content: effectiveAnText,
      });
    }
  }

  // Character depth_prompt
  const charDepthPrompt = card.data.extensions?.depth_prompt;
  if (charDepthPrompt?.prompt?.trim()) {
    inChatExts.push({
      id: 'DEPTH_PROMPT',
      depth: charDepthPrompt.depth ?? 4,
      role: charDepthPrompt.role ?? 'system',
      order: 100,
      content: evaluateMacros(charDepthPrompt.prompt, effectiveMacroCtx),
    });
  }

  // Persona AT_DEPTH
  if (persona?.description && persona.position === PERSONA_POSITION.AT_DEPTH) {
    inChatExts.push({
      id: 'PERSONA_DESCRIPTION',
      depth: persona.depth ?? 2,
      role: roleFromNum(persona.role ?? 0),
      order: 100,
      content: evaluateMacros(persona.description, effectiveMacroCtx),
    });
  }

  // World Info atDepth
  for (const wiDepth of worldInfo.atDepth) {
    if (!wiDepth.content) continue;
    inChatExts.push({
      id: `customDepthWI_${wiDepth.depth}_${wiDepth.role}`,
      depth: wiDepth.depth,
      role: wiDepth.role,
      order: 100,
      content: wiDepth.content,
    });
  }

  // TavernHelper dynamic injections
  for (const inj of dynamicInjections) {
    if (!inj.content) continue;
    const expanded = evaluateMacros(inj.content, effectiveMacroCtx);
    if (inj.position === 'before_prompt') relativeBeforeMain.push(expanded);
    else if (inj.position === 'in_prompt') relativeAfterMain.push(expanded);
    else if (inj.position === 'in_chat') {
      inChatExts.push({
        id: inj.id,
        depth: inj.depth,
        role: inj.role,
        order: inj.order ?? 100,
        content: expanded,
      });
    }
  }

  // Build lookup map of preset prompts & resolve active prompt_order
  const promptMap = new Map<string, PresetPromptEntry>();
  for (const p of preset.prompts) {
    promptMap.set(p.identifier, p);
  }
  const activeOrder = resolveActivePromptOrder(preset);

  const markerContent = (id: string): string => {
    switch (id) {
      case 'worldInfoBefore':
        return worldInfo.before ? stringFormat(preset.wi_format || '{0}', worldInfo.before) : '';
      case 'worldInfoAfter':
        return worldInfo.after ? stringFormat(preset.wi_format || '{0}', worldInfo.after) : '';
      case 'charDescription':
        return evaluateMacros(card.data.description, effectiveMacroCtx);
      case 'charPersonality': {
        const raw = evaluateMacros(card.data.personality, effectiveMacroCtx);
        return raw ? evaluateMacros(preset.personality_format || '{{personality}}', { ...effectiveMacroCtx, dynamicMacros: { personality: raw } }) : '';
      }
      case 'scenario': {
        const raw = evaluateMacros(card.data.scenario, effectiveMacroCtx);
        return raw ? evaluateMacros(preset.scenario_format || '{{scenario}}', { ...effectiveMacroCtx, dynamicMacros: { scenario: raw } }) : '';
      }
      case 'personaDescription':
        if (!persona?.description) return '';
        if (persona.position !== PERSONA_POSITION.IN_PROMPT) return '';
        return evaluateMacros(persona.description, effectiveMacroCtx);
      default:
        return '';
    }
  };

  // Phase 1: Walk activeOrder in exact order to evaluate macros (so `{{setvar}}` runs BEFORE chat regex & later `{{getvar}}`!)
  interface ResolvedSlot {
    kind: 'message' | 'chatHistory' | 'dialogueExamples';
    identifier: string;
    message?: NormalizedMessage;
    isAbsolute?: boolean;
    depth?: number;
    order?: number;
  }

  const relativeSlots: ResolvedSlot[] = [];
  const absolutePrompts: Array<{
    identifier: string;
    role: PromptRole;
    content: string;
    depth: number;
    order: number;
  }> = [];

  for (const ordItem of activeOrder) {
    const prompt = promptMap.get(ordItem.identifier);
    if (!prompt) continue;

    if (!ordItem.enabled) {
      // Preserve empty `main` anchor if relative extensions exist
      if (prompt.identifier === 'main' && (relativeBeforeMain.length > 0 || relativeAfterMain.length > 0)) {
        for (const ext of relativeBeforeMain) {
          relativeSlots.push({ kind: 'message', identifier: 'ext_before', message: { role: 'system', content: ext } });
        }
        for (const ext of relativeAfterMain) {
          relativeSlots.push({ kind: 'message', identifier: 'ext_after', message: { role: 'system', content: ext } });
        }
      }
      continue;
    }

    if (!shouldTriggerPrompt(prompt, generationType)) continue;

    if (prompt.identifier === 'chatHistory') {
      relativeSlots.push({ kind: 'chatHistory', identifier: 'chatHistory' });
      continue;
    }
    if (prompt.identifier === 'dialogueExamples') {
      relativeSlots.push({ kind: 'dialogueExamples', identifier: 'dialogueExamples' });
      continue;
    }

    let content = '';
    if (prompt.marker) {
      content = markerContent(prompt.identifier);
    } else {
      let rawText = prompt.content ?? '';
      // Card overrides for `main` and `jailbreak`
      if (prompt.identifier === 'main' && !prompt.forbid_overrides && card.data.system_prompt?.trim()) {
        const origEval = evaluateMacros(rawText, effectiveMacroCtx);
        content = evaluateMacros(card.data.system_prompt, { ...effectiveMacroCtx, original: origEval });
      } else if (prompt.identifier === 'jailbreak' && !prompt.forbid_overrides && card.data.post_history_instructions?.trim()) {
        const origEval = evaluateMacros(rawText, effectiveMacroCtx);
        content = evaluateMacros(card.data.post_history_instructions, { ...effectiveMacroCtx, original: origEval });
      } else {
        content = evaluateMacros(rawText, effectiveMacroCtx);
      }
    }

    const role: PromptRole = prompt.role ?? 'system';
    const isAbsolute = prompt.injection_position === INJECTION_POSITION.ABSOLUTE;

    if (prompt.identifier === 'main' && !isAbsolute && relativeBeforeMain.length > 0) {
      for (const ext of relativeBeforeMain) {
        relativeSlots.push({ kind: 'message', identifier: 'ext_before', message: { role: 'system', content: ext } });
      }
    }

    if (isAbsolute) {
      if (content.trim()) {
        absolutePrompts.push({
          identifier: prompt.identifier,
          role,
          content,
          depth: prompt.injection_depth ?? 4,
          order: prompt.injection_order ?? 100,
        });
      }
    } else if (content.length > 0) {
      relativeSlots.push({
        kind: 'message',
        identifier: prompt.identifier,
        message: { role, content, identifier: prompt.identifier },
      });
    }

    if (prompt.identifier === 'main' && !isAbsolute && relativeAfterMain.length > 0) {
      for (const ext of relativeAfterMain) {
        relativeSlots.push({ kind: 'message', identifier: 'ext_after', message: { role: 'system', content: ext } });
      }
    }
  }

  // Phase 2: Prepare coreChat messages with `promptOnly` regex & `names_behavior`
  // Now that preset `{{setvar}}` macros have run, `TG-别关V2.1.6` can read `{{getvar::supernsfw}}`!
  const coreChat = rawMessages.filter((m) => !m.is_system);
  const isContinue = generationType === 'continue';
  const lastCore = coreChat.at(-1);
  const lastCoreIsAssistant =
    Boolean(lastCore) && !lastCore!.is_user && lastCore!.extra?.type !== 'narrator';
  // When regenerating/swiping an AI floor that directly follows another assistant floor
  // (e.g. a floor created by `continue`), reuse continue control prompts so strict APIs
  // do not receive a bare trailing assistant message.
  const applyContinueControl =
    lastCoreIsAssistant &&
    (isContinue || generationType === 'regenerate' || generationType === 'swipe');
  const willContinuePrefill = applyContinueControl && Boolean(preset.continue_prefill);
  const namesBehavior = preset.names_behavior ?? NAMES_BEHAVIOR.DEFAULT;

  const formattedHistory: NormalizedMessage[] = [];
  for (let idx = 0; idx < coreChat.length; idx++) {
    const m = coreChat[idx];
    const depth = coreChat.length - idx - (willContinuePrefill ? 2 : 1);
    const isNarrator = m.extra?.type === 'narrator';
    const placement = isNarrator
      ? REGEX_PLACEMENT.SLASH_COMMAND
      : m.is_user
        ? REGEX_PLACEMENT.USER_INPUT
        : REGEX_PLACEMENT.AI_OUTPUT;

    const regRes = getRegexedString(m.mes, placement, regexScripts, effectiveMacroCtx, {
      isMarkdown: false,
      isPrompt: true,
      depth,
      characterOverride: m.is_user ? undefined : m.name,
    });
    regexAppliedCount += regRes.appliedCount;

    let text = regRes.text;
    // Substitute macros on greeting (index 0)
    if (idx === 0 && !m.is_user) {
      text = evaluateMacros(text, effectiveMacroCtx);
    }

    const role: PromptRole = isNarrator ? 'system' : m.is_user ? 'user' : 'assistant';
    let name: string | undefined;

    if (!isNarrator) {
      if (namesBehavior === NAMES_BEHAVIOR.CONTENT && m.name) {
        text = `${m.name}: ${text}`;
      } else if (namesBehavior === NAMES_BEHAVIOR.COMPLETION && m.name) {
        name = sanitizeOpenAIName(m.name);
      } else if (namesBehavior === NAMES_BEHAVIOR.DEFAULT && m.force_avatar && !m.is_user && m.name) {
        text = `${m.name}: ${text}`;
      }
    }

    formattedHistory.push({ role, content: text, ...(name ? { name } : {}) });
  }

  // Control prompts (continue prefill / continue nudge / impersonate / quiet / assistant_prefill)
  const controlPrompts: NormalizedMessage[] = [];
  let poppedForContinuePrefill: NormalizedMessage | undefined;

  if (willContinuePrefill && formattedHistory.length > 0) {
    poppedForContinuePrefill = formattedHistory.pop();
    if (poppedForContinuePrefill) {
      const prefillText = `${preset.assistant_prefill ?? ''}${poppedForContinuePrefill.content}`;
      controlPrompts.push({
        role: 'assistant',
        content: prefillText,
        identifier: 'continuePrefill',
      });
    }
  } else if (applyContinueControl && !preset.continue_prefill) {
    const nudge = evaluateMacros(
      preset.continue_nudge_prompt || '[Continue your last message without repeating its original content.]',
      effectiveMacroCtx,
    );
    if (nudge) controlPrompts.push({ role: 'system', content: nudge, identifier: 'continueNudge' });
  }

  if (generationType === 'impersonate') {
    const imp = evaluateMacros(preset.impersonation_prompt || '', effectiveMacroCtx);
    if (imp) controlPrompts.push({ role: 'system', content: imp, identifier: 'impersonate' });
    if (preset.assistant_impersonation) {
      controlPrompts.push({
        role: 'assistant',
        content: evaluateMacros(preset.assistant_impersonation, effectiveMacroCtx),
        identifier: 'assistantImpersonation',
      });
    }
  } else if (generationType === 'quiet' && quietPrompt) {
    controlPrompts.push({
      role: 'system',
      content: evaluateMacros(quietPrompt, effectiveMacroCtx),
      identifier: 'quietPrompt',
    });
  } else if (!applyContinueControl && preset.assistant_prefill?.trim()) {
    controlPrompts.push({
      role: 'assistant',
      content: evaluateMacros(preset.assistant_prefill, effectiveMacroCtx),
      identifier: 'assistantPrefill',
    });
  }

  // Phase 3: Inject ABSOLUTE prompts + IN_CHAT extensions into reversed history (SillyTavern openai.js:810-875)
  const reversedHistory = [...formattedHistory].reverse(); // index 0 = newest
  const maxDepth = Math.max(
    0,
    ...absolutePrompts.map((p) => p.depth),
    ...inChatExts.map((p) => p.depth),
  );

  let totalInserted = 0;
  for (let depth = 0; depth <= maxDepth; depth++) {
    const atThisDepthAbs = absolutePrompts.filter((p) => p.depth === depth);
    const atThisDepthExt = inChatExts.filter((p) => p.depth === depth);
    if (atThisDepthAbs.length === 0 && atThisDepthExt.length === 0) continue;

    // Group by order
    const byOrder = new Map<number, Array<{ role: PromptRole; content: string; id: string }>>();
    const pushItem = (order: number, role: PromptRole, content: string, id: string) => {
      const list = byOrder.get(order) ?? [];
      list.push({ role, content, id });
      byOrder.set(order, list);
    };

    for (const p of atThisDepthAbs) pushItem(p.order, p.role, p.content, p.identifier);
    for (const e of atThisDepthExt) pushItem(e.order, e.role, e.content, e.id);

    // Order keys descending (higher order inserted earlier -> ends up higher/earlier in chronological chat)
    const orderKeys = [...byOrder.keys()].sort((a, b) => b - a);
    const roleOrder: PromptRole[] = ['system', 'user', 'assistant'];

    const splicedHere: NormalizedMessage[] = [];
    for (const ord of orderKeys) {
      const items = byOrder.get(ord)!;
      for (const role of roleOrder) {
        const joined = items
          .filter((it) => it.role === role)
          .map((it) => it.content)
          .filter(Boolean)
          .join('\n');
        if (joined) {
          splicedHere.push({ role, content: joined, identifier: `inchat_d${depth}_o${ord}_${role}` });
        }
      }
    }

    if (splicedHere.length > 0) {
      const insertAt = Math.min(reversedHistory.length, depth + totalInserted);
      reversedHistory.splice(insertAt, 0, ...splicedHere);
      totalInserted += splicedHere.length;
    }
  }

  const chronologicalHistory = reversedHistory.reverse();

  // Phase 4: Token budget accounting (fixed relative + control prompts first, then chatHistory, then dialogueExamples)
  let fixedTokens = 0;
  for (const s of relativeSlots) {
    if (s.kind === 'message' && s.message) fixedTokens += estimateMessageTokens(s.message);
  }
  for (const c of controlPrompts) {
    fixedTokens += estimateMessageTokens(c);
  }

  const newChatMsg: NormalizedMessage | null = preset.new_chat_prompt?.trim()
    ? {
        role: 'system',
        content: evaluateMacros(preset.new_chat_prompt, effectiveMacroCtx),
        identifier: 'newMainChat',
      }
    : null;
  if (newChatMsg) fixedTokens += estimateMessageTokens(newChatMsg);

  let remainingTokens = Math.max(0, tokenBudget - fixedTokens);

  // Fill chatHistory newest -> oldest
  const budgetedHistory: NormalizedMessage[] = [];
  for (let i = chronologicalHistory.length - 1; i >= 0; i--) {
    const msg = chronologicalHistory[i];
    const t = estimateMessageTokens(msg);
    if (t <= remainingTokens || budgetedHistory.length === 0) {
      budgetedHistory.unshift(msg);
      remainingTokens = Math.max(0, remainingTokens - t);
    } else {
      warnings.push(`聊天历史超出上下文预算 (${maxContext} tokens)，已裁剪更早的 ${i + 1} 条消息`);
      break;
    }
  }

  // Fill dialogueExamples with leftover budget
  const allExamples = parseDialogueExamples(
    card.data.mes_example,
    worldInfo.emTop,
    worldInfo.emBottom,
    preset.new_example_chat_prompt ?? '[Example Chat]',
    effectiveMacroCtx,
  );
  const budgetedExamples: NormalizedMessage[] = [];
  for (const ex of allExamples) {
    const t = estimateMessageTokens(ex);
    if (t <= remainingTokens) {
      budgetedExamples.push(ex);
      remainingTokens -= t;
    } else {
      break;
    }
  }

  // Phase 5: Materialize final ordered messages
  let finalMessages: NormalizedMessage[] = [];
  for (const slot of relativeSlots) {
    if (slot.kind === 'message' && slot.message) {
      finalMessages.push(slot.message);
    } else if (slot.kind === 'dialogueExamples') {
      finalMessages.push(...budgetedExamples);
    } else if (slot.kind === 'chatHistory') {
      if (newChatMsg && budgetedHistory.length > 0) finalMessages.push(newChatMsg);
      finalMessages.push(...budgetedHistory);
    }
  }
  finalMessages.push(...controlPrompts);

  // If chatHistory marker was absent from preset order, append history defensively
  if (!relativeSlots.some((s) => s.kind === 'chatHistory') && budgetedHistory.length > 0) {
    finalMessages.push(...budgetedHistory);
  }

  // Empty chat fallback (`send_if_empty`)
  if (finalMessages.every((m) => m.role === 'system') && preset.send_if_empty?.trim()) {
    finalMessages.push({
      role: 'user',
      content: evaluateMacros(preset.send_if_empty, effectiveMacroCtx),
    });
  }

  // Phase 6: Squash system messages & custom_prompt_post_processing
  if (!isDryRun || preset.squash_system_messages) {
    if (preset.squash_system_messages) {
      finalMessages = squashSystemMessages(finalMessages);
    }
  }

  const effectivePostMode: PostProcessingMode | undefined =
    input.postProcessingOverride && input.postProcessingOverride !== 'preset'
      ? input.postProcessingOverride
      : preset.custom_prompt_post_processing;

  if (effectivePostMode) {
    finalMessages = applyPromptPostProcessing(finalMessages, effectivePostMode);
  }

  const estimatedTokens = finalMessages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);

  return {
    messages: finalMessages,
    sampling: extractSamplingParameters(preset),
    estimatedTokens,
    maxContext,
    maxTokens,
    regexAppliedCount,
    warnings,
  };
}
