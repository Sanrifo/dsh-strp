// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseCharacterCardBuffer } from '../src/core/card/parser.js';
import { getPresetRegexScripts, getPresetTavernHelper, parsePresetJson } from '../src/core/preset/parser.js';
import { getRegexedString } from '../src/core/regex/engine.js';
import { VariableStore } from '../src/core/macro/variables.js';
import { scopeMessageCss } from '../src/client/renderer/css-scoper.js';
import {
  buildIframeSrcDoc,
  renderSafeMessageHtml,
  segmentMessageForRendering,
} from '../src/client/renderer/message-renderer.js';
import { TavernHelperBridge } from '../src/client/tavern-helper/bridge.js';
import { computeHostTopLeftInset } from '../src/client/components/TavernWorkspace.js';
import { REGEX_PLACEMENT, type ChatDocument, type PresetRecord } from '../src/shared/types.js';

const REAL_CARD_PATH = process.env.DSH_ST_TEST_CARD ?? '';
const REAL_PRESET_PATH = process.env.DSH_ST_TEST_PRESET ?? '';
const MINIMAL_PRESET_PATH = process.env.DSH_ST_TEST_MINIMAL_PRESET ?? '';

describe('Safe HTML/CSS Renderer & TavernHelper Runtime (jsdom)', () => {
  it('scopes card CSS, strips @import, preserves @keyframes & custom props', () => {
    const rawCss = `
      @import url("https://evil.example/a.css");
      .thinking-description { border: 1px solid red; }
      @keyframes jump { 0% { transform: translateY(0); } 100% { transform: translateY(-4px); } }
    `;
    const scoped = scopeMessageCss(rawCss, '.dsh-st-mes-text ');
    expect(scoped).not.toContain('@import');
    expect(scoped).toContain('.dsh-st-mes-text .custom-thinking-description');
    expect(scoped).toContain('@keyframes jump');
  });

  it.skipIf(!REAL_CARD_PATH || !existsSync(REAL_CARD_PATH))(
    'renders 1229.png inline HTML 录事簿 status bar safely (with malformed trailing </div>)',
    () => {
      const parsed = parseCharacterCardBuffer(readFileSync(REAL_CARD_PATH), '1229.png');
      const firstMes = parsed.card.data.first_mes.replaceAll('{{user}}', '李明') + '<script>window.pwned=1</script>';
      const html = renderSafeMessageHtml(firstMes, { scopeClass: 'dsh-st-mes-text', window });

      expect(html).toContain('录事簿');
      expect(html).toContain('background-color: #f2e6ce');
      expect(html).toContain('李明');
      expect(html).toContain('<b>时间:</b>');
      expect(html).not.toContain('<pre');
      expect(html).not.toContain('<code');
      expect(html).not.toContain('&lt;b&gt;');
      expect(html).not.toContain('<br><br>');
      expect(html).not.toContain('<script');
      expect(html).not.toContain('pwned');
    },
  );

  it.skipIf(!REAL_PRESET_PATH || !existsSync(REAL_PRESET_PATH))(
    'extracts TG-行动选项美化 fenced HTML into iframe_frontend and runs real 防奶人 script via TavernHelperBridge',
    async () => {
      const preset = parsePresetJson(JSON.parse(readFileSync(REAL_PRESET_PATH, 'utf8')));
      const presetRegex = getPresetRegexScripts(preset);
      const macroCtx = { userName: '少爷', charName: '桃桃', variables: new VariableStore() };

      // 1. Display regex for <w2g> produces fenced <!DOCTYPE html> -> segmented as iframe_frontend
      const w2gOut = getRegexedString(
        '正文回复。\n<w2g>\nA：赴约：去茶楼见严非\nB：读书：留在书房备考\n</w2g>',
        REGEX_PLACEMENT.AI_OUTPUT,
        presetRegex,
        macroCtx,
        { isMarkdown: true, depth: 0 },
      ).text;
      const segs = segmentMessageForRendering(w2gOut);
      expect(segs.some((s) => s.kind === 'html_markdown' && s.text.includes('正文回复'))).toBe(true);
      expect(segs.some((s) => s.kind === 'iframe_frontend' && s.html.includes('<!DOCTYPE html>'))).toBe(true);

      // 2a. Mid-stream unclosed <draft_notes> activates TG-一拳超人 live thinking banner!
      const streamingCotOut = getRegexedString(
        '<draft_notes>正在梳理剧情与时间线...',
        REGEX_PLACEMENT.AI_OUTPUT,
        presetRegex,
        macroCtx,
        { isMarkdown: true, depth: 0 },
      ).text;
      expect(streamingCotOut).toContain('本咪正在思考，没有卡住哦');

      // 2b. Once </draft_notes> closes mid-stream, TG-思维链美化 immediately collapses it!
      const cotOut = getRegexedString(
        '<draft_notes>测试思考内容</draft_notes>正文',
        REGEX_PLACEMENT.AI_OUTPUT,
        presetRegex,
        macroCtx,
        { isMarkdown: true, depth: 0 },
      ).text;
      const safeCot = renderSafeMessageHtml(cotOut, { scopeClass: 'dsh-st-mes-text', window });
      expect(safeCot).toContain('custom-thinking-description');
      expect(safeCot).toContain('.dsh-st-mes-text .custom-');
      expect(safeCot).toContain('--i:0');

      // 3. Execute real `防奶人` script from TGbreakV2.1.6-0917.json against TavernHelperBridge!
      const toastSpy = vi.fn();
      const presetRecord: PresetRecord = {
        id: 'preset-tg',
        name: 'TGbreakV2.1.6-0917',
        preset,
        updatedAt: new Date().toISOString(),
      };
      const chatDoc: ChatDocument = {
        id: 'chat-1',
        cardId: 'card-1',
        title: 'Test',
        header: { user_name: '少爷', character_name: '桃桃', chat_metadata: { variables: {} } },
        messages: [
          {
            name: '桃桃',
            mes: '少爷早安！',
            is_user: false,
            swipes: ['少爷早安！'],
            swipe_id: 0,
            variables: [{ affection: 10 }],
          },
        ],
        updatedAt: new Date().toISOString(),
      };

      const bridge = new TavernHelperBridge({
        getState: () => ({
          preset: presetRecord,
          presets: [presetRecord],
          chat: chatDoc,
          worldbooks: [],
          globalRegex: [],
          globalVariables: {},
          dynamicInjections: [],
        }),
        onSaveGlobalVariables: async () => {},
        onSaveChat: async () => {},
        onSavePreset: async () => {},
        onSaveCard: async () => {},
        onSaveWorldbook: async () => {},
        onCreateWorldbook: async (name) => ({ id: 'wb-new', name, entries: {} }),
        onDeleteWorldbook: async () => {},
        onSaveGlobalRegex: async () => {},
        onUpdateDynamicInjections: () => {},
        onSetInput: () => {},
        onSendMessage: async () => {},
        onTriggerGeneration: async () => {},
        onGenerateRaw: async () => 'raw reply',
        onStopGeneration: async () => {},
        onToast: toastSpy,
      });

      const api = bridge.toPublicApi();
      // Verify 5-scope message variables & Slash pipe
      await api.updateVariablesWith(
        (v) => {
          v.affection = Number(v.affection ?? 0) + 5;
        },
        { type: 'message', message_id: -1 },
      );
      expect(api.getVariables({ type: 'message', message_id: 'latest' })).toEqual({ affection: 15 });

      await api.triggerSlash('/setvar hp 100 | /getvar hp | /echo HP={{pipe}}');
      expect(toastSpy).toHaveBeenCalledWith('info', 'HP=100');

      // Execute actual `防奶人` script!
      const thScripts = getPresetTavernHelper(preset)?.scripts ?? [];
      const antiScript = thScripts.find((s) => s.name === '防奶人')!;
      expect(antiScript).toBeDefined();

      const runner = new Function(
        '$',
        'errorCatched',
        'getTavernRegexes',
        'getPreset',
        'toastr',
        antiScript.content,
      );
      let readyPromise: Promise<unknown> | undefined;
      const fakeJquery = (fn: () => Promise<unknown>) => {
        readyPromise = Promise.resolve(fn());
      };
      runner(fakeJquery, api.errorCatched, api.getTavernRegexes, api.getPreset, api.toastr);
      await readyPromise;

      expect(toastSpy).toHaveBeenCalledWith('success', '感谢使用，正则版本正确。', '');
    },
  );

  it('injects matching color-scheme and auto-height overrides in buildIframeSrcDoc to prevent white canvas and height loops', () => {
    const rawDoc = `<!DOCTYPE html><html><head><style>html, body { min-height: 100vh; }</style></head><body><div>Card</div></body></html>`;
    const srcDoc = buildIframeSrcDoc(rawDoc, 'frame-1', 2, 'blob:runtime', 'dark');

    expect(srcDoc).toContain('<meta name="color-scheme" content="dark">');
    expect(srcDoc).toContain('color-scheme: dark !important;');
    expect(srcDoc).toContain('background: transparent !important;');
    expect(srcDoc).toContain('height: auto !important;');
    expect(srcDoc).toContain('min-height: 0 !important;');
    // Override style must appear AFTER card's own style block
    expect(srcDoc.indexOf('data-dsh-iframe-override')).toBeGreaterThan(srcDoc.indexOf('min-height: 100vh'));
  });

  it.skipIf(!MINIMAL_PRESET_PATH || !existsSync(MINIMAL_PRESET_PATH))(
    'renders DSH minimal TGbreak preset cleanly (no draft_notes leak, minimalist options & intact 防奶人)',
    () => {
      const preset = parsePresetJson(JSON.parse(readFileSync(MINIMAL_PRESET_PATH, 'utf8')));
      const presetRegex = getPresetRegexScripts(preset);
      const macroCtx = { userName: '李清乐', charName: '桃桃', variables: new VariableStore() };

      // 1. Completed <draft_notes> should NOT leak literal "draft_notes" text
      const cotWithOpen = getRegexedString(
        '<draft_notes>\n剧情设计：\n- 梳理书房对话\n\n人物心理：\n- 桃桃很急切\n</draft_notes>\n正文开始。',
        REGEX_PLACEMENT.AI_OUTPUT,
        presetRegex,
        macroCtx,
        { isMarkdown: true, depth: 0 },
      ).text;
      const safeCotWithOpen = renderSafeMessageHtml(cotWithOpen, { scopeClass: 'dsh-st-mes-text', window });
      expect(safeCotWithOpen).toContain('custom-tg-cot-box');
      expect(safeCotWithOpen).toContain('剧情推演');
      expect(safeCotWithOpen).toContain('梳理书房对话');
      expect(safeCotWithOpen).not.toContain('draft_notes');
      expect(safeCotWithOpen).not.toContain('😽');

      // 1b. Prefill-style missing opening <draft_notes> still collapses cleanly
      const cotWithoutOpen = getRegexedString(
        '仅无开头标签的思考\n</draft_notes>\n正文。',
        REGEX_PLACEMENT.AI_OUTPUT,
        presetRegex,
        macroCtx,
        { isMarkdown: true, depth: 0 },
      ).text;
      const safeCotWithoutOpen = renderSafeMessageHtml(cotWithoutOpen, { scopeClass: 'dsh-st-mes-text', window });
      expect(safeCotWithoutOpen).toContain('custom-tg-cot-box');
      expect(safeCotWithoutOpen).toContain('仅无开头标签的思考');

      // 2. Streaming unclosed <draft_notes> shows calm minimalist bar
      const streamingOut = getRegexedString(
        '<draft_notes>仍在推演中...',
        REGEX_PLACEMENT.AI_OUTPUT,
        presetRegex,
        macroCtx,
        { isMarkdown: true, depth: 0 },
      ).text;
      expect(streamingOut).toContain('tg-cot-streaming');
      expect(streamingOut).toContain('剧情推演中...');
      expect(streamingOut).not.toContain('本咪');

      // 3. Minimalist <w2g> options block renders clean iframe HTML with no external fonts & handles "A. 标题：内容"
      const w2gOut = getRegexedString(
        '正文。\n<w2g>\nA. 尝尝参片：让桃桃拿来高丽参，含一片试试。\nB：谈罗龙文：接过话头打听严党的事。\nD. 跳过：继续温书。\n</w2g>',
        REGEX_PLACEMENT.AI_OUTPUT,
        presetRegex,
        macroCtx,
        { isMarkdown: true, depth: 0 },
      ).text;
      const segs = segmentMessageForRendering(w2gOut);
      const iframeSeg = segs.find((s) => s.kind === 'iframe_frontend');
      expect(iframeSeg).toBeDefined();
      expect(iframeSeg!.kind === 'iframe_frontend' && iframeSeg.html).not.toContain('fonts.googleapis.com');
      expect(iframeSeg!.kind === 'iframe_frontend' && iframeSeg.html).not.toContain('mousemove');
      expect(iframeSeg!.kind === 'iframe_frontend' && iframeSeg.html).toContain('color-scheme');

      // Verify script inside minimal <w2g> parses both "A. 标题：内容" and "B：标题：内容"
      const html = iframeSeg!.kind === 'iframe_frontend' ? iframeSeg.html : '';
      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      expect(scriptMatch).toBeTruthy();

      const container = document.createElement('div');
      container.innerHTML = html.replace(/<script>[\s\S]*?<\/script>/g, '');
      document.body.innerHTML = '';
      document.body.appendChild(container);
      // Add mock #send_textarea on parent (window === window.parent in jsdom)
      const textarea = document.createElement('textarea');
      textarea.id = 'send_textarea';
      document.body.appendChild(textarea);

      new Function(scriptMatch![1])();
      document.dispatchEvent(new Event('DOMContentLoaded'));

      const rows = Array.from(document.querySelectorAll('.tg-opt-row'));
      expect(rows.length).toBe(3);
      expect(rows[0].querySelector('.tg-opt-key')?.textContent).toBe('A.');
      expect(rows[0].querySelector('.tg-opt-title')?.textContent).toBe('尝尝参片');
      expect(rows[0].querySelector('.tg-opt-desc')?.textContent).toBe('让桃桃拿来高丽参，含一片试试。');
      expect(rows[1].querySelector('.tg-opt-key')?.textContent).toBe('B.');
      expect(rows[1].querySelector('.tg-opt-title')?.textContent).toBe('谈罗龙文');

      // Clicking option in default append mode fills #send_textarea cleanly
      (rows[0] as HTMLButtonElement).click();
      expect(textarea.value).toBe('让桃桃拿来高丽参，含一片试试。');

      // 4. `TG-别关V2.1.6` remains intact so `防奶人` still passes!
      expect(presetRegex.some((r) => r.scriptName.includes('V2.1.6'))).toBe(true);
    },
  );

  it('loads built client/client.js through DSH __ModuleLoader__ and registers sidebar.panellist + main slots', async () => {
    const clientBundlePath = resolve(process.cwd(), 'client/client.js');
    expect(existsSync(clientBundlePath)).toBe(true);
    const code = readFileSync(clientBundlePath, 'utf8');

    let registeredModule: { id: string; factory: (req: (id: string) => unknown) => Record<string, unknown> } | undefined;
    (window as unknown as Record<string, unknown>).__ModuleLoader__ = {
      load: (mod: typeof registeredModule) => {
        registeredModule = mod;
      },
    };

    new Function(code)();
    expect(registeredModule?.id).toBe('dsh-sillytavern');

    const React = await import('react');
    const JsxRuntime = await import('react/jsx-runtime');
    const exportsObj = registeredModule!.factory((spec: string) => {
      if (spec === 'react') return React;
      if (spec === 'react/jsx-runtime') return JsxRuntime;
      throw new Error(`Unexpected external require: ${spec}`);
    });

    expect(exportsObj.name).toBe('dsh-sillytavern');
    expect(exportsObj.inject).toEqual(['slots']);
    expect(typeof exportsObj.apply).toBe('function');

    const registeredSlots: Array<Record<string, unknown>> = [];
    const mockCtx = {
      slots: {
        register: (meta: Record<string, unknown>) => {
          registeredSlots.push(meta);
          return () => {};
        },
      },
      effect: (fn: () => void) => fn(),
      inject: () => {},
    };

    (exportsObj.apply as (ctx: unknown) => void)(mockCtx);
    expect(registeredSlots.some((s) => s.name === 'main' && s.key === 'dsh-sillytavern')).toBe(true);
    const sidebarSlot = registeredSlots.find((s) => s.name === 'sidebar.panellist' && s.id === 'dsh-sillytavern');
    expect(sidebarSlot).toBeDefined();
    expect((sidebarSlot?.label as (() => string) | undefined)?.()).toBe('STRP');
  });

  it('preserves paragraph breaks and Markdown when lines start with HTML comments (e.g. TGbreak anti-slop)', () => {
    const raw = [
      '<details><summary>剧情推演</summary>思考内容</details>',
      '<!-- 反八股：起手 -->第一段正文，带**加粗**与“对白”。',
      '',
      '<!-- 反八股：承接 -->第二段正文，<!-- 句中注释 -->继续叙述。',
      '',
      '行内代码示例 `<!-- keep-inline -->` 与下方代码块：',
      '',
      '```html',
      '<!-- keep-fenced -->',
      '```',
      '',
      '<!-- 未闭合尾部注释',
    ].join('\n');

    const html = renderSafeMessageHtml(raw, { scopeClass: 'dsh-st-mes-text', window });

    expect(html).toContain('<p>第一段正文，带<strong>加粗</strong>与<q>“对白”</q>。</p>');
    expect(html).toContain('<p>第二段正文，继续叙述。</p>');
    expect(html).not.toContain('反八股');
    expect(html).not.toContain('未闭合尾部注释');
    expect(html).toContain('&lt;!-- keep-inline --&gt;');
    expect(html).toContain('&lt;!-- keep-fenced --&gt;');
  });

  it('computes continuous zero-scan top-left safe inset across DSH sidebar expand/collapse states', () => {
    const rootEl = document.createElement('div');
    document.body.appendChild(rootEl);

    const mockRect = (el: HTMLElement, r: Partial<DOMRect>) => {
      el.getBoundingClientRect = () =>
        ({
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          width: 0,
          height: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
          ...r,
        }) as DOMRect;
    };

    try {
      // 1. Standalone mode never adds host inset
      mockRect(rootEl, { top: 0, left: 0, width: 1200, height: 800, right: 1200, bottom: 800 });
      expect(computeHostTopLeftInset({ rootEl, hostMode: 'standalone', isMac: true })).toBe(0);

      // 2. DSH macOS with outer sidebar EXPANDED (left >= 176) -> 0
      mockRect(rootEl, { top: 0, left: 240, width: 960, height: 800, right: 1200, bottom: 800 });
      expect(computeHostTopLeftInset({ rootEl, hostMode: 'dsh', isMac: true })).toBe(0);

      // 3. DSH macOS mid-collapse animation (left=100) -> pins topbar content cleanly at viewport x=176
      mockRect(rootEl, { top: 0, left: 100, width: 1100, height: 800, right: 1200, bottom: 800 });
      expect(computeHostTopLeftInset({ rootEl, hostMode: 'dsh', isMac: true })).toBe(76);

      // 4. DSH macOS fully collapsed (left=0) -> clears traffic lights + sidebar toggle + new-chat button (176px)
      mockRect(rootEl, { top: 0, left: 0, width: 1200, height: 800, right: 1200, bottom: 800 });
      expect(computeHostTopLeftInset({ rootEl, hostMode: 'dsh', isMac: true })).toBe(176);

      // 5. Non-macOS DSH collapsed (left=0) -> clears sidebar toggle + new-chat button (96px)
      expect(computeHostTopLeftInset({ rootEl, hostMode: 'dsh', isMac: false })).toBe(96);

      // 6. Below a dedicated host titlebar (top >= 44) -> 0
      mockRect(rootEl, { top: 48, left: 0, width: 1200, height: 752, right: 1200, bottom: 800 });
      expect(computeHostTopLeftInset({ rootEl, hostMode: 'dsh', isMac: true })).toBe(0);
    } finally {
      rootEl.remove();
    }
  });
});
