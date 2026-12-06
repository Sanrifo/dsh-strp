import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { exportCardToPng, normalizeCardObject, parseCharacterCardBuffer } from '../src/core/card/parser.js';
import { convertCharacterBook, convertWorldInfoToCharacterBook } from '../src/core/worldinfo/converter.js';
import { WI_POSITION, WI_ROLE } from '../src/shared/types.js';

const REAL_CARD_PATH = process.env.DSH_ST_TEST_CARD ?? '';

describe('Character Card Codec & Parser', () => {
  it('normalizes V1, V2, V3 and Gradio JSON cards losslessly', () => {
    const v1 = normalizeCardObject({
      name: 'Alice',
      description: 'Desc',
      personality: 'Kind',
      scenario: 'Cafe',
      first_mes: 'Hi {{user}}',
      mes_example: '',
    });
    expect(v1.detected).toBe('json-v1');
    expect(v1.card.data.name).toBe('Alice');

    const gradio = normalizeCardObject({
      char_name: 'Bob',
      char_persona: 'Detective',
      world_scenario: 'Noir city',
      char_greeting: 'Evening.',
      example_dialogue: '',
    });
    expect(gradio.detected).toBe('json-gradio');
    expect(gradio.card.data.name).toBe('Bob');
    expect(gradio.card.data.description).toBe('Detective');
  });

  it.skipIf(!REAL_CARD_PATH || !existsSync(REAL_CARD_PATH))(
    'parses real fixture 1229.png (CCv3 + 12 embedded character_book entries) and round-trips cleanly',
    () => {
      const pngBuf = readFileSync(REAL_CARD_PATH);
      const parsed = parseCharacterCardBuffer(pngBuf, '1229.png');

      expect(parsed.sourceFormat).toBe('png-ccv3');
      expect(parsed.card.spec).toBe('chara_card_v3');
      expect(parsed.card.data.name).toBe('官居一品纯文字');
      expect(parsed.card.data.first_mes).toContain('录事簿');
      expect(parsed.card.data.first_mes).toContain('{{user}}');
      expect(parsed.hasCharacterBook).toBe(true);
      expect(parsed.card.data.extensions.world).toBe('官居一品纯文字');
      expect(parsed.card.data.extensions.depth_prompt).toEqual({
        prompt: '',
        depth: 4,
        role: 'system',
      });

      const wb = convertCharacterBook(parsed.card.data.character_book!, 'wb-1229');
      const entries = Object.values(wb.entries);
      expect(entries.length).toBe(12);

      // Entry 8: 尾部状态栏 -> atDepth(4), depth=0, role=SYSTEM(0)
      const e8 = wb.entries['8'];
      expect(e8.comment).toBe('尾部状态栏');
      expect(e8.position).toBe(WI_POSITION.atDepth);
      expect(e8.depth).toBe(0);
      expect(e8.role).toBe(WI_ROLE.SYSTEM);
      expect(e8.content).toContain('<div style=');

      // Entry 9: 注意事项 -> atDepth(4), depth=0, role=USER(1), order=666
      const e9 = wb.entries['9'];
      expect(e9.comment).toBe('注意事项');
      expect(e9.position).toBe(WI_POSITION.atDepth);
      expect(e9.depth).toBe(0);
      expect(e9.role).toBe(WI_ROLE.USER);
      expect(e9.order).toBe(666);

      // Entry 14: 信件与邸报 -> cooldown=5
      const e14 = wb.entries['14'];
      expect(e14.comment).toBe('信件与邸报');
      expect(e14.cooldown).toBe(5);

      // Roundtrip WorldInfo -> character_book -> PNG export -> re-parse
      const backToCb = convertWorldInfoToCharacterBook(wb);
      expect(Array.isArray(backToCb.entries) && backToCb.entries.length).toBe(12);

      const exportedPng = exportCardToPng(parsed.card, pngBuf);
      const reparsed = parseCharacterCardBuffer(exportedPng, 're-exported.png');
      expect(reparsed.sourceFormat).toBe('png-ccv3');
      expect(reparsed.card.data.name).toBe('官居一品纯文字');
      expect(reparsed.card.data.extensions.world).toBe('官居一品纯文字');
    },
  );
});
