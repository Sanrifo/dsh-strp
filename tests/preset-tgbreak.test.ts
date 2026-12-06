import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateMacros } from '../src/core/macro/engine.js';
import { VariableStore } from '../src/core/macro/variables.js';
import {
  getPresetRegexScripts,
  getPresetTavernHelper,
  parsePresetJson,
  resolveActivePromptOrder,
} from '../src/core/preset/parser.js';
import { getRegexedString } from '../src/core/regex/engine.js';
import { REGEX_PLACEMENT } from '../src/shared/types.js';

const REAL_PRESET_PATH = process.env.DSH_ST_TEST_PRESET ?? '';

describe('Preset Parser, Macros & TGbreakV2.1.6 Fixture', () => {
  it('handles nested comments, setvar/getvar, shorthands, if/else, trim, and EJS', () => {
    const vars = new VariableStore();
    const ctx = {
      userName: '李明',
      charName: '桃桃',
      variables: vars,
      enableEjs: true,
    };

    // Nested macro inside comment (seen in TGbreak!)
    const nestedComment = '前文{{//❌ 不能写：推测 {{user}} 的想法}}后文';
    expect(evaluateMacros(nestedComment, ctx)).toBe('前文后文');

    // setvar / getvar + shorthand
    const varTest = '{{setvar::supernsfw::开启模式}}{{getvar::supernsfw}}|{{.hp=100}}{{.hp++}}';
    expect(evaluateMacros(varTest, ctx)).toBe('开启模式|101');

    // {{if}} scoped block
    const ifTest = '{{if .supernsfw}}NSFW_ON{{else}}NSFW_OFF{{/if}}';
    expect(evaluateMacros(ifTest, ctx)).toBe('NSFW_ON');

    // Legacy <USER>/<CHAR> tags + {{trim}}
    expect(evaluateMacros('Hello <USER>!\n{{trim}}\nFrom <CHAR>', ctx)).toBe('Hello 李明!From 桃桃');

    // EJS template
    expect(evaluateMacros('<% if (getvar("supernsfw")) { %>EJS_OK<% } %>', ctx)).toBe('EJS_OK');
  });

  it.skipIf(!REAL_PRESET_PATH || !existsSync(REAL_PRESET_PATH))(
    'parses real fixture TGbreakV2.1.6-0917.json (prompt_order 100001, 12 regex scripts, 2 tavern_helper scripts)',
    () => {
      const raw = JSON.parse(readFileSync(REAL_PRESET_PATH, 'utf8'));
      const preset = parsePresetJson(raw);

      expect(preset.temperature).toBe(1);
      expect(preset.openai_max_context).toBe(2000000);
      expect(preset.openai_max_tokens).toBe(8192);
      expect(preset.squash_system_messages).toBe(true);

      const order = resolveActivePromptOrder(preset);
      expect(order.length).toBe(99);
      expect(order.filter((o) => o.enabled).length).toBe(52);

      const regexes = getPresetRegexScripts(preset);
      expect(regexes.length).toBe(12);
      expect(regexes.some((r) => r.scriptName === 'TG-思维链美化')).toBe(true);
      expect(regexes.some((r) => r.scriptName === 'TG-行动选项美化')).toBe(true);
      expect(regexes.some((r) => r.scriptName === 'TG-别关V2.1.6')).toBe(true);

      const th = getPresetTavernHelper(preset);
      expect(th?.scripts?.length).toBe(2);
      expect(th?.scripts?.[0].name).toContain('悬浮球V2');
      expect(th?.scripts?.[1].name).toBe('防奶人');

      // Test TG-别关V2.1.6 bare regex + post-replacement `{{getvar::supernsfw}}`
      const vars = new VariableStore();
      vars.setVar('supernsfw', '（给我按照<sexystuff>要求写！）', 'chat');
      const macroCtx = { userName: '少爷', charName: '桃桃', variables: vars };
      const wrapped = getRegexedString(
        '我去书房看看。',
        REGEX_PLACEMENT.USER_INPUT,
        regexes,
        macroCtx,
        { isPrompt: true, depth: 0 },
      );
      expect(wrapped.text).toBe('<player_input>\n我去书房看看。（给我按照<sexystuff>要求写！）\n</player_input>');
    },
  );
});
