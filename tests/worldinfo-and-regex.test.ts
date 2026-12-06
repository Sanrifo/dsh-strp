import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCharacterCardBuffer } from '../src/core/card/parser.js';
import { VariableStore } from '../src/core/macro/variables.js';
import { getPresetRegexScripts, parsePresetJson } from '../src/core/preset/parser.js';
import { collectOrderedRegexScripts, getRegexedString, normalizeRegexScript } from '../src/core/regex/engine.js';
import { convertCharacterBook, createDefaultWorldInfoEntry } from '../src/core/worldinfo/converter.js';
import { DEFAULT_WI_SETTINGS, evaluateWorldInfo } from '../src/core/worldinfo/engine.js';
import {
  REGEX_PLACEMENT,
  WI_LOGIC,
  WI_POSITION,
  type ChatMessage,
  type WorldInfoBook,
} from '../src/shared/types.js';

const REAL_CARD_PATH = process.env.DSH_ST_TEST_CARD ?? '';
const REAL_PRESET_PATH = process.env.DSH_ST_TEST_PRESET ?? '';

describe('World Info Engine & 3-Scope Regex Engine', () => {
  it('supports selectiveLogic, /regex/ keys, recursion, outlets, and inclusion groups', () => {
    const e1 = {
      ...createDefaultWorldInfoEntry(1),
      comment: 'Primary Trigger',
      key: ['/剑法|刀法/'],
      keysecondary: ['江湖'],
      selective: true,
      selectiveLogic: WI_LOGIC.AND_ANY,
      content: '触发了秘籍：九阴真经',
      position: WI_POSITION.before,
      order: 100,
    };
    const e2 = {
      ...createDefaultWorldInfoEntry(2),
      comment: 'Recursive Child',
      key: ['九阴真经'],
      content: '递归命中：黄裳所著',
      position: WI_POSITION.outlet,
      outletName: 'secret_lore',
      order: 200,
    };
    const e3 = {
      ...createDefaultWorldInfoEntry(3),
      comment: 'Group Winner',
      key: ['江湖'],
      group: 'faction',
      groupOverride: true,
      order: 300,
      content: '互斥组胜出',
      position: WI_POSITION.after,
    };
    const e4 = {
      ...createDefaultWorldInfoEntry(4),
      comment: 'Group Loser',
      key: ['江湖'],
      group: 'faction',
      groupOverride: false,
      order: 50,
      content: '互斥组落败',
      position: WI_POSITION.after,
    };

    const book: WorldInfoBook = {
      id: 'wb-test',
      name: 'Wuxia',
      entries: { '1': e1, '2': e2, '3': e3, '4': e4 },
    };

    const messages: ChatMessage[] = [{ name: 'User', mes: '我想在江湖上学习剑法。', is_user: true }];
    const res = evaluateWorldInfo({
      chatBooks: [],
      personaBooks: [],
      characterBooks: [book],
      globalBooks: [],
      messages,
      maxContext: 8192,
      settings: { ...DEFAULT_WI_SETTINGS, recursive: true },
      macroCtx: { userName: 'User', charName: 'Char', variables: new VariableStore() },
      regexScripts: [],
      generationType: 'normal',
    });

    expect(res.before).toContain('触发了秘籍：九阴真经');
    expect(res.outlets.secret_lore).toContain('递归命中：黄裳所著');
    expect(res.after).toContain('互斥组胜出');
    expect(res.after).not.toContain('互斥组落败');
  });

  it.skipIf(!existsSync(REAL_CARD_PATH))(
    'enforces 1229.png Entry 14 cooldown=5 across turns and cleans up on rollback',
    () => {
      const parsed = parseCharacterCardBuffer(readFileSync(REAL_CARD_PATH), '1229.png');
      const wb = convertCharacterBook(parsed.card.data.character_book!, 'wb-1229');

      const makeMsgs = (n: number): ChatMessage[] =>
        Array.from({ length: n }, (_, i) => ({
          name: i % 2 === 0 ? 'Char' : 'User',
          mes: `turn ${i}`,
          is_user: i % 2 === 1,
        }));

      const macroCtx = { userName: '少爷', charName: '官居一品纯文字', variables: new VariableStore() };

      // Turn 1 (len=2): Entry 14 activates & registers cooldown [start=2, end=7]
      const r1 = evaluateWorldInfo({
        chatBooks: [],
        personaBooks: [],
        characterBooks: [wb],
        globalBooks: [],
        messages: makeMsgs(2),
        maxContext: 65536,
        settings: DEFAULT_WI_SETTINGS,
        macroCtx,
        regexScripts: [],
        generationType: 'normal',
        isDryRun: false,
      });
      expect(r1.traces.some((t) => t.uid === 14)).toBe(true);
      expect(r1.timedState.cooldown['官居一品纯文字.14']).toBeDefined();

      // Turn 2 (len=4): Entry 14 is on cooldown (2 < 4 < 7) -> suppressed!
      const r2 = evaluateWorldInfo({
        chatBooks: [],
        personaBooks: [],
        characterBooks: [wb],
        globalBooks: [],
        messages: makeMsgs(4),
        maxContext: 65536,
        settings: DEFAULT_WI_SETTINGS,
        macroCtx,
        regexScripts: [],
        generationType: 'normal',
        timedState: r1.timedState,
        isDryRun: false,
      });
      expect(r2.traces.some((t) => t.uid === 14)).toBe(false);

      // Turn 5 (len=7): cooldown expired -> Entry 14 activates again!
      const r3 = evaluateWorldInfo({
        chatBooks: [],
        personaBooks: [],
        characterBooks: [wb],
        globalBooks: [],
        messages: makeMsgs(7),
        maxContext: 65536,
        settings: DEFAULT_WI_SETTINGS,
        macroCtx,
        regexScripts: [],
        generationType: 'normal',
        timedState: r2.timedState,
        isDryRun: false,
      });
      expect(r3.traces.some((t) => t.uid === 14)).toBe(true);

      // Rollback back to len=2 clears cooldown created at start=2
      const rRollback = evaluateWorldInfo({
        chatBooks: [],
        personaBooks: [],
        characterBooks: [wb],
        globalBooks: [],
        messages: makeMsgs(2),
        maxContext: 65536,
        settings: DEFAULT_WI_SETTINGS,
        macroCtx,
        regexScripts: [],
        generationType: 'normal',
        timedState: r1.timedState,
        isDryRun: true,
      });
      expect(rRollback.traces.some((t) => t.uid === 14)).toBe(true);
    },
  );

  it.skipIf(!existsSync(REAL_PRESET_PATH))(
    'executes GLOBAL -> PRESET -> SCOPED regex order and TGbreak dual-mode depth regexes',
    () => {
      const preset = parsePresetJson(JSON.parse(readFileSync(REAL_PRESET_PATH, 'utf8')));
      const presetRegex = getPresetRegexScripts(preset);

      const ordered = collectOrderedRegexScripts({
        global: [
          normalizeRegexScript({
            id: 'g1',
            scriptName: 'global-first',
            findRegex: '/ALPHA/g',
            replaceString: 'BETA',
            placement: [REGEX_PLACEMENT.AI_OUTPUT],
            markdownOnly: true,
            promptOnly: false,
          }),
        ],
        preset: presetRegex,
        scoped: [
          normalizeRegexScript({
            id: 's1',
            scriptName: 'scoped-last',
            findRegex: '/BETA/g',
            replaceString: 'GAMMA',
            placement: [REGEX_PLACEMENT.AI_OUTPUT],
            markdownOnly: true,
            promptOnly: false,
          }),
        ],
      });

      const macroCtx = { userName: 'User', charName: 'Char', variables: new VariableStore() };

      // Scope order GLOBAL -> SCOPED
      expect(
        getRegexedString('ALPHA', REGEX_PLACEMENT.AI_OUTPUT, ordered, macroCtx, { isMarkdown: true, depth: 0 }).text,
      ).toBe('GAMMA');

      // TG-思维隐藏 (promptOnly) removes <draft_notes>...</draft_notes>
      const sampleAi = '<draft_notes>内部思考内容</draft_notes>正文内容<details><summary>摘要</summary>本轮大事记</details>';
      const forPromptRecent = getRegexedString(sampleAi, REGEX_PLACEMENT.AI_OUTPUT, presetRegex, macroCtx, {
        isPrompt: true,
        depth: 1,
      });
      expect(forPromptRecent.text).not.toContain('内部思考内容');
      expect(forPromptRecent.text).not.toContain('本轮大事记'); // hidden within depth <= 7
      expect(forPromptRecent.text).toContain('正文内容');

      // TG-7楼之前只显示摘要 (minDepth=7): keeps ONLY summary for older floors!
      const forPromptOld = getRegexedString(sampleAi, REGEX_PLACEMENT.AI_OUTPUT, presetRegex, macroCtx, {
        isPrompt: true,
        depth: 8,
      });
      expect(forPromptOld.text).toContain('本轮大事记');
      expect(forPromptOld.text).not.toContain('正文内容');

      // TG-思维链美化 (markdownOnly) turns <draft_notes> into styled <details>
      const forDisplay = getRegexedString('<draft_notes>【思考】</draft_notes>正文', REGEX_PLACEMENT.AI_OUTPUT, presetRegex, macroCtx, {
        isMarkdown: true,
        depth: 0,
      });
      expect(forDisplay.text).toContain('<details class="thinking-description">');
      expect(forDisplay.text).toContain('思考');
      expect(forDisplay.text).not.toContain('【'); // trimStrings stripped `【` `】`
    },
  );
});
