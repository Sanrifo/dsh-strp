import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { parseCharacterCardBuffer } from '../src/core/card/parser.js';
import {
  createChatBranch,
  createNewChatFromCard,
  parseJsonlToChat,
  serializeChatToJsonl,
  switchMessageSwipe,
} from '../src/core/chat/jsonl.js';
import { assembleGenerationPipeline } from '../src/core/pipeline/orchestrator.js';
import { parsePresetJson } from '../src/core/preset/parser.js';
import { normalizeForDshDeepSeek } from '../src/core/preset/post-process.js';
import { convertCharacterBook } from '../src/core/worldinfo/converter.js';
import { TavernApiController } from '../src/host/routes.js';
import { TavernStorage } from '../src/host/storage.js';
import type { BootstrapPayload, DryRunResult } from '../src/shared/types.js';

const REAL_CARD_PATH = process.env.DSH_ST_TEST_CARD ?? '';
const REAL_PRESET_PATH = process.env.DSH_ST_TEST_PRESET ?? '';

function invokeMockRoute(
  controller: TavernApiController,
  method: string,
  url: string,
  body?: Buffer | string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolvePromise, reject) => {
    const req = new EventEmitter() as unknown as IncomingMessage & {
      [Symbol.asyncIterator]: () => AsyncGenerator<Buffer>;
    };
    req.method = method;
    req.url = url;
    req.headers = headers;
    const chunks = body ? [Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')] : [];
    req[Symbol.asyncIterator] = async function* () {
      for (const c of chunks) yield c;
    };

    let status = 200;
    let respHeaders: Record<string, unknown> = {};
    const outChunks: Buffer[] = [];

    const res = {
      headersSent: false,
      writableEnded: false,
      writeHead(code: number, h?: Record<string, unknown>) {
        status = code;
        respHeaders = h ?? {};
        res.headersSent = true;
      },
      write(chunk: Buffer | string) {
        outChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        return true;
      },
      end(chunk?: Buffer | string) {
        if (chunk) outChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        res.writableEnded = true;
        resolvePromise({ status, headers: respHeaders, body: Buffer.concat(outChunks).toString('utf8') });
      },
    } as unknown as ServerResponse;

    controller.handle(req, res, '/sillytavern/api').catch(reject);
  });
}

describe('E2E Pipeline (1229.png + TGbreakV2.1.6) & Host API', () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it.skipIf(!existsSync(REAL_CARD_PATH) || !existsSync(REAL_PRESET_PATH))(
    'assembles 1229.png + TGbreakV2.1.6 with @D0 injections, DeepSeek normalizer, JSONL & swipe variable rollback',
    () => {
      const cardParsed = parseCharacterCardBuffer(readFileSync(REAL_CARD_PATH), '1229.png');
      const preset = parsePresetJson(JSON.parse(readFileSync(REAL_PRESET_PATH, 'utf8')));
      const wb = convertCharacterBook(cardParsed.card.data.character_book!, 'wb-1229');
      const chat = createNewChatFromCard('card-1', cardParsed.card, '李明');

      // Append a user turn + simulate message-level MVU variable snapshot on swipe 0 vs swipe 1
      chat.messages.push({
        name: '李明',
        mes: '叔父放心，这次乡试我必尽力而为。',
        is_user: true,
        variables: [{ silver: 5 }],
      });

      const out = assembleGenerationPipeline({
        card: cardParsed.card,
        preset,
        chat,
        worldbooks: { chat: [], persona: [], character: [wb], global: [] },
        globalRegex: [],
        globalVariables: {},
        generationType: 'normal',
        isDryRun: true,
      });

      const { messages, activatedWorldInfo } = out.dryRun;
      expect(messages.length).toBeGreaterThan(3);
      expect(activatedWorldInfo.length).toBe(12);

      // Verify Entry 8 (@D0 system 录事簿) and Entry 9 (@D0 user 注意事项) are present in assembled messages
      const joinedAll = messages.map((m) => m.content).join('\n');
      expect(joinedAll).toContain('录事簿');
      expect(joinedAll).toContain('严格写实古代');
      expect(joinedAll).toContain('<player_input>'); // TG-别关V2.1.6 ran!
      expect(joinedAll).not.toContain('{{//'); // nested comments stripped!
      expect(joinedAll).not.toContain('{{user}}'); // user macro expanded to 李明!
      expect(joinedAll).toContain('李明');

      // Verify DeepSeek DSH adapter normalizer produces valid non-crashing structure
      const dsNorm = normalizeForDshDeepSeek(messages);
      expect(dsNorm.system.length).toBeGreaterThan(0);
      expect(dsNorm.messages.every((m) => m.role === 'user' || m.role === 'assistant')).toBe(true);
      expect(dsNorm.messages[0].role).toBe('user');

      // Verify JSONL roundtrip + Branching + Swipe variable rollback
      chat.messages[0].swipes = ['开场白A', '开场白B'];
      chat.messages[0].variables = [{ mood: 'happy' }, { mood: 'angry' }];
      switchMessageSwipe(chat.messages[0], 1);
      expect(chat.messages[0].mes).toBe('开场白B');
      expect(chat.messages[0].variables[chat.messages[0].swipe_id!]).toEqual({ mood: 'angry' });
      switchMessageSwipe(chat.messages[0], 0);
      expect(chat.messages[0].variables[chat.messages[0].swipe_id!]).toEqual({ mood: 'happy' });

      const jsonl = serializeChatToJsonl(chat);
      const reparsed = parseJsonlToChat(jsonl, 'card-1', chat.id);
      expect(reparsed.messages.length).toBe(chat.messages.length);
      expect(reparsed.messages[0].swipes).toEqual(['开场白A', '开场白B']);

      const branch = createChatBranch(chat, 0);
      expect(branch.messages.length).toBe(1);
      expect(branch.header.chat_metadata.main_chat).toBe(chat.id);
      expect(chat.messages[0].extra?.branches).toContain(branch.id);
    },
  );

  it.skipIf(!existsSync(REAL_CARD_PATH) || !existsSync(REAL_PRESET_PATH))(
    'handles HTTP import, DSH channel discovery (without leaking secrets), toggle-prompt, and dry-run',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'dsh-st-test-'));
      tempDirs.push(dir);
      const storage = new TavernStorage(dir);

      const mockDshServices = {
        settings: {
          describe: () => ({
            sections: [
              {
                ns: 'llm-pi-ai',
                value: {
                  providers: {
                    siliconflow: {
                      api: 'openai-completions',
                      baseURL: 'https://api.siliconflow.cn/v1',
                      apiKeyEnv: 'SILICONFLOW_API_KEY',
                      models: [{ id: 'deepseek-ai/DeepSeek-V4.1-Flash', name: 'DeepSeek-V4.1-Flash' }],
                    },
                  },
                },
              },
            ],
          }),
        },
        llm: {
          listProviders: () => ['deepseek-official', 'siliconflow'],
          listModels: async (p: string) =>
            p === 'deepseek-official' ? [{ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }] : [],
        },
        credentials: {
          describe: async (ref: string) => ({ configured: ref === 'SILICONFLOW_API_KEY', source: 'file' }),
          resolve: async () => ({ value: 'sk-SUPER-SECRET-NEVER-EXPOSE', source: 'file' }),
        },
      };

      const ctrl = new TavernApiController(storage, mockDshServices);

      // 1. Upload 1229.png
      const cardResp = await invokeMockRoute(
        ctrl,
        'POST',
        '/sillytavern/api/import/card?filename=1229.png',
        readFileSync(REAL_CARD_PATH),
        { 'content-type': 'application/octet-stream' },
      );
      expect(cardResp.status).toBe(200);
      const importedCard = JSON.parse(cardResp.body);
      expect(importedCard.card.name).toBe('官居一品纯文字');

      // 2. Upload TGbreakV2.1.6-0917.json
      const presetResp = await invokeMockRoute(
        ctrl,
        'POST',
        '/sillytavern/api/import/preset?name=TGbreakV2.1.6',
        readFileSync(REAL_PRESET_PATH, 'utf8'),
        { 'content-type': 'application/json' },
      );
      expect(presetResp.status).toBe(200);
      const importedPreset = JSON.parse(presetResp.body);

      // 3. Bootstrap checks DSH channels & confirms zero secret leak
      const bootResp = await invokeMockRoute(ctrl, 'GET', '/sillytavern/api/bootstrap');
      expect(bootResp.status).toBe(200);
      expect(bootResp.body).not.toContain('sk-SUPER-SECRET-NEVER-EXPOSE');
      const boot = JSON.parse(bootResp.body) as BootstrapPayload;
      expect(boot.channels.some((c) => c.id === 'dsh:siliconflow' && c.hasCredential)).toBe(true);
      expect(boot.channels.some((c) => c.id === 'dsh:deepseek-official' && c.protocol === 'dsh-native')).toBe(true);

      // 4. Toggle prompt via API
      const toggleResp = await invokeMockRoute(
        ctrl,
        'POST',
        `/sillytavern/api/presets/${importedPreset.id}/toggle-prompt`,
        JSON.stringify({ identifier: 'jailbreak', enabled: false }),
        { 'content-type': 'application/json' },
      );
      expect(toggleResp.status).toBe(200);

      // 5. Dry-Run inspector
      const dryResp = await invokeMockRoute(
        ctrl,
        'POST',
        '/sillytavern/api/generate/dry-run',
        JSON.stringify({
          cardId: importedCard.card.id,
          chatId: importedCard.chat.id,
          presetId: importedPreset.id,
          userInput: '我起身向叔叔行礼。',
        }),
        { 'content-type': 'application/json' },
      );
      expect(dryResp.status).toBe(200);
      const dry = JSON.parse(dryResp.body) as DryRunResult;
      expect(dry.activatedWorldInfo.length).toBe(12);
      expect(dry.estimatedTokens).toBeGreaterThan(500);
    },
  );

  it('deletes chat records via DELETE /chats/:cardId/:chatId and updates activeChatId fallback cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-st-del-chat-'));
    tempDirs.push(dir);
    const storage = new TavernStorage(dir);
    const ctrl = new TavernApiController(storage);

    // 1. Import a synthetic JSON character card (auto-creates chat1)
    const cardResp = await invokeMockRoute(
      ctrl,
      'POST',
      '/sillytavern/api/import/card?filename=alice.json',
      JSON.stringify({
        name: 'Alice',
        description: 'Helpful tester',
        first_mes: 'Hello {{user}}!',
      }),
      { 'content-type': 'application/json' },
    );
    expect(cardResp.status).toBe(200);
    const { card, chat: chat1 } = JSON.parse(cardResp.body);

    // 2. Create a second chat (becomes active)
    const chat2Resp = await invokeMockRoute(
      ctrl,
      'POST',
      `/sillytavern/api/chats/${card.id}`,
      JSON.stringify({ title: 'Second Chat' }),
      { 'content-type': 'application/json' },
    );
    expect(chat2Resp.status).toBe(200);
    const chat2 = JSON.parse(chat2Resp.body);

    // 3. Delete active chat2 -> activeChatId falls back to chat1
    const del2 = await invokeMockRoute(ctrl, 'DELETE', `/sillytavern/api/chats/${card.id}/${chat2.id}`);
    expect(del2.status).toBe(200);

    const bootAfterDel2 = JSON.parse(
      (await invokeMockRoute(ctrl, 'GET', '/sillytavern/api/bootstrap')).body,
    ) as BootstrapPayload;
    expect(bootAfterDel2.chatsByCard[card.id].map((c) => c.id)).toEqual([chat1.id]);
    expect(bootAfterDel2.activeChat?.id).toBe(chat1.id);
    expect(bootAfterDel2.settings.activeChatId).toBe(chat1.id);

    // 4. Delete the last remaining chat1 -> activeChat becomes undefined cleanly
    const del1 = await invokeMockRoute(ctrl, 'DELETE', `/sillytavern/api/chats/${card.id}/${chat1.id}`);
    expect(del1.status).toBe(200);

    const bootAfterDel1 = JSON.parse(
      (await invokeMockRoute(ctrl, 'GET', '/sillytavern/api/bootstrap')).body,
    ) as BootstrapPayload;
    expect(bootAfterDel1.chatsByCard[card.id]).toEqual([]);
    expect(bootAfterDel1.activeChat).toBeUndefined();
    expect(bootAfterDel1.settings.activeChatId).toBeUndefined();
  });

  it('updates preset prompt content via PUT /presets/:id/prompts/:identifier and reflects in dry-run without clobbering other fields', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-st-edit-preset-'));
    tempDirs.push(dir);
    const storage = new TavernStorage(dir);
    const ctrl = new TavernApiController(storage);

    // 1. Import a synthetic card
    const cardResp = await invokeMockRoute(
      ctrl,
      'POST',
      '/sillytavern/api/import/card?filename=bob.json',
      JSON.stringify({
        name: 'Bob',
        description: 'A calm archivist',
        first_mes: 'Welcome, {{user}}.',
      }),
      { 'content-type': 'application/json' },
    );
    expect(cardResp.status).toBe(200);
    const { card, chat } = JSON.parse(cardResp.body);

    // 2. Seed a preset with regex extensions to verify they stay intact
    const presetResp = await invokeMockRoute(
      ctrl,
      'POST',
      '/sillytavern/api/import/preset?name=EditablePreset',
      JSON.stringify({
        prompts: [
          {
            identifier: 'main',
            name: 'Main Prompt',
            role: 'system',
            content: 'ORIGINAL_MAIN_PROMPT',
            system_prompt: true,
          },
          {
            identifier: 'chatHistory',
            name: 'Chat History',
            marker: true,
            system_prompt: true,
          },
          {
            identifier: 'custom_rule',
            name: 'Custom Rule',
            role: 'system',
            content: 'OLD_RULE_CONTENT',
            injection_position: 0,
            injection_depth: 4,
            injection_order: 100,
          },
        ],
        prompt_order: [
          {
            character_id: 100001,
            order: [
              { identifier: 'main', enabled: true },
              { identifier: 'chatHistory', enabled: true },
              { identifier: 'custom_rule', enabled: false },
            ],
          },
        ],
        extensions: {
          regex_scripts: [
            {
              id: 'rx-keep',
              scriptName: 'KeepMe',
              findRegex: 'foo',
              replaceString: 'bar',
              placement: [2],
              disabled: false,
            },
          ],
        },
      }),
      { 'content-type': 'application/json' },
    );
    expect(presetResp.status).toBe(200);
    const preset = JSON.parse(presetResp.body);

    // 3. Dry-run before editing still uses ORIGINAL_MAIN_PROMPT and excludes disabled custom_rule
    const dryBefore = JSON.parse(
      (
        await invokeMockRoute(
          ctrl,
          'POST',
          '/sillytavern/api/generate/dry-run',
          JSON.stringify({ cardId: card.id, chatId: chat.id, presetId: preset.id, userInput: 'Hi' }),
          { 'content-type': 'application/json' },
        )
      ).body,
    ) as DryRunResult;
    const joinedBefore = dryBefore.messages.map((m) => m.content).join('\n');
    expect(joinedBefore).toContain('ORIGINAL_MAIN_PROMPT');
    expect(joinedBefore).not.toContain('UPDATED_RULE_CONTENT');

    // 4. Reject editing content of built-in marker prompt
    const markerResp = await invokeMockRoute(
      ctrl,
      'PUT',
      `/sillytavern/api/presets/${preset.id}/prompts/chatHistory`,
      JSON.stringify({ content: 'SHOULD_FAIL' }),
      { 'content-type': 'application/json' },
    );
    expect(markerResp.status).toBe(400);

    // 5. Return 404 for unknown prompt identifier
    const notFoundResp = await invokeMockRoute(
      ctrl,
      'PUT',
      `/sillytavern/api/presets/${preset.id}/prompts/nonexistent`,
      JSON.stringify({ content: 'NOPE' }),
      { 'content-type': 'application/json' },
    );
    expect(notFoundResp.status).toBe(404);

    // 6. Explicitly update custom_rule content, role, name, absolute depth, and enable it
    const updateResp = await invokeMockRoute(
      ctrl,
      'PUT',
      `/sillytavern/api/presets/${preset.id}/prompts/custom_rule`,
      JSON.stringify({
        name: 'Custom Rule v2',
        role: 'user',
        content: 'UPDATED_RULE_CONTENT for {{char}}',
        enabled: true,
        injection_position: 1,
        injection_depth: 0,
        injection_order: 200,
        forbid_overrides: true,
      }),
      { 'content-type': 'application/json' },
    );
    expect(updateResp.status).toBe(200);
    const savedPreset = JSON.parse(updateResp.body);
    const updatedEntry = savedPreset.preset.prompts.find((p: { identifier: string }) => p.identifier === 'custom_rule');
    expect(updatedEntry).toMatchObject({
      identifier: 'custom_rule',
      name: 'Custom Rule v2',
      role: 'user',
      content: 'UPDATED_RULE_CONTENT for {{char}}',
      enabled: true,
      injection_position: 1,
      injection_depth: 0,
      injection_order: 200,
      forbid_overrides: true,
    });
    // Other prompts and extensions must remain untouched
    expect(savedPreset.preset.prompts.find((p: { identifier: string }) => p.identifier === 'main')?.content).toBe(
      'ORIGINAL_MAIN_PROMPT',
    );
    expect(savedPreset.preset.extensions?.regex_scripts?.[0]?.scriptName).toBe('KeepMe');

    // 7. Dry-run after explicit save reflects the new prompt content and macro expansion
    const dryAfter = JSON.parse(
      (
        await invokeMockRoute(
          ctrl,
          'POST',
          '/sillytavern/api/generate/dry-run',
          JSON.stringify({ cardId: card.id, chatId: chat.id, presetId: preset.id, userInput: 'Hi' }),
          { 'content-type': 'application/json' },
        )
      ).body,
    ) as DryRunResult;
    const joinedAfter = dryAfter.messages.map((m) => m.content).join('\n');
    expect(joinedAfter).toContain('ORIGINAL_MAIN_PROMPT');
    expect(joinedAfter).toContain('UPDATED_RULE_CONTENT for Bob');
  });

  it('appends a new AI floor on continue without overwriting previous floor, and preserves continue nudge on regenerate/swipe', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-st-continue-floor-'));
    tempDirs.push(dir);
    const storage = new TavernStorage(dir);

    const replies = [
      '第一段剧情内容。',
      '紧接上文的第二段剧情。',
      '重写后的续写剧情。',
      '第二版续写剧情。',
      '收到用户新指令后的回复。',
    ];
    let replyCursor = 0;
    const capturedRequests: Array<Record<string, unknown>> = [];

    const mockDshServices = {
      llm: {
        listProviders: () => ['deepseek-official'],
        listModels: async () => [{ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }],
        async *stream(options: Record<string, unknown>) {
          capturedRequests.push(options);
          const text = replies[replyCursor++] ?? 'fallback';
          yield { type: 'text-delta', delta: text };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      },
    };

    const ctrl = new TavernApiController(storage, mockDshServices);

    const parseSseEvents = (raw: string) =>
      raw
        .split('\n\n')
        .map((frame) => frame.trim())
        .filter(Boolean)
        .flatMap((frame) =>
          frame
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => JSON.parse(line.slice(5).trim()) as Record<string, unknown>),
        );

    // 1. Import a synthetic card (Floor #0 = greeting)
    const cardResp = await invokeMockRoute(
      ctrl,
      'POST',
      '/sillytavern/api/import/card?filename=claire.json',
      JSON.stringify({
        name: 'Claire',
        description: 'Storyteller',
        first_mes: '开场白：故事开始了。',
      }),
      { 'content-type': 'application/json' },
    );
    expect(cardResp.status).toBe(200);
    const { card, chat } = JSON.parse(cardResp.body);

    // 2. Normal user turn -> Floor #1 (user) + Floor #2 (AI)
    const normalResp = await invokeMockRoute(
      ctrl,
      'POST',
      '/sillytavern/api/generate/stream',
      JSON.stringify({
        cardId: card.id,
        chatId: chat.id,
        channelId: 'dsh:deepseek-official',
        model: 'deepseek-v4-pro',
        generationType: 'normal',
        userInput: '我们进城看看。',
      }),
      { 'content-type': 'application/json' },
    );
    expect(normalResp.status).toBe(200);
    const normalEvents = parseSseEvents(normalResp.body);
    const normalDone = normalEvents.find((e) => e.type === 'done') as {
      messageIndex: number;
      chat: { messages: Array<{ mes: string; is_user: boolean; swipes?: string[]; variables?: Array<Record<string, unknown>> }> };
    };
    expect(normalDone.messageIndex).toBe(2);
    expect(normalDone.chat.messages).toHaveLength(3);
    expect(normalDone.chat.messages[2].mes).toBe('第一段剧情内容。');

    // Seed MVU variables on AI Floor #2 to verify the continued Floor #3 inherits them
    const chatAfterTurn1 = storage.getChat(card.id, chat.id)!;
    chatAfterTurn1.messages[2].variables = [{ gold: 42 }];
    storage.saveChat(chatAfterTurn1);

    // 3. Continue -> MUST append brand-new Floor #3 without mutating Floor #2
    const contResp = await invokeMockRoute(
      ctrl,
      'POST',
      '/sillytavern/api/generate/stream',
      JSON.stringify({
        cardId: card.id,
        chatId: chat.id,
        channelId: 'dsh:deepseek-official',
        model: 'deepseek-v4-pro',
        generationType: 'continue',
      }),
      { 'content-type': 'application/json' },
    );
    expect(contResp.status).toBe(200);
    const contEvents = parseSseEvents(contResp.body);
    const contMeta = contEvents.find((e) => e.type === 'meta') as {
      targetMessageIndex: number;
      swipeId: number;
      dryRun: DryRunResult;
    };
    const contDone = contEvents.find((e) => e.type === 'done') as {
      messageIndex: number;
      chat: { messages: Array<{ mes: string; is_user: boolean; swipes?: string[]; variables?: Array<Record<string, unknown>> }> };
    };

    expect(contMeta.targetMessageIndex).toBe(3);
    expect(contMeta.swipeId).toBe(0);
    expect(contMeta.dryRun.messages.some((m) => m.identifier === 'continueNudge')).toBe(true);
    expect(contDone.messageIndex).toBe(3);
    expect(contDone.chat.messages).toHaveLength(4);
    expect(contDone.chat.messages[2].mes).toBe('第一段剧情内容。');
    expect(contDone.chat.messages[2].swipes).toEqual(['第一段剧情内容。']);
    expect(contDone.chat.messages[3].mes).toBe('紧接上文的第二段剧情。');
    expect(contDone.chat.messages[3].swipes).toEqual(['紧接上文的第二段剧情。']);
    expect(contDone.chat.messages[3].variables?.[0]).toEqual({ gold: 42 });

    // Verify persisted chat on disk also has 4 separate floors
    const persistedAfterCont = storage.getChat(card.id, chat.id)!;
    expect(persistedAfterCont.messages).toHaveLength(4);
    expect(persistedAfterCont.messages[2].mes).toBe('第一段剧情内容。');
    expect(persistedAfterCont.messages[3].mes).toBe('紧接上文的第二段剧情。');

    // 4. Regenerate Floor #3 -> replaces only Floor #3, keeps Floor #2 intact, and re-applies continueNudge
    const regenResp = await invokeMockRoute(
      ctrl,
      'POST',
      '/sillytavern/api/generate/stream',
      JSON.stringify({
        cardId: card.id,
        chatId: chat.id,
        channelId: 'dsh:deepseek-official',
        model: 'deepseek-v4-pro',
        generationType: 'regenerate',
      }),
      { 'content-type': 'application/json' },
    );
    expect(regenResp.status).toBe(200);
    const regenEvents = parseSseEvents(regenResp.body);
    const regenMeta = regenEvents.find((e) => e.type === 'meta') as {
      targetMessageIndex: number;
      dryRun: DryRunResult;
    };
    const regenDone = regenEvents.find((e) => e.type === 'done') as {
      messageIndex: number;
      chat: { messages: Array<{ mes: string; swipes?: string[] }> };
    };
    expect(regenMeta.targetMessageIndex).toBe(3);
    expect(regenMeta.dryRun.messages.some((m) => m.identifier === 'continueNudge')).toBe(true);
    expect(regenDone.chat.messages).toHaveLength(4);
    expect(regenDone.chat.messages[2].mes).toBe('第一段剧情内容。');
    expect(regenDone.chat.messages[3].mes).toBe('重写后的续写剧情。');

    // 5. Swipe Floor #3 -> adds a second swipe on Floor #3 only, still keeping Floor #2 intact
    const swipeResp = await invokeMockRoute(
      ctrl,
      'POST',
      '/sillytavern/api/generate/stream',
      JSON.stringify({
        cardId: card.id,
        chatId: chat.id,
        channelId: 'dsh:deepseek-official',
        model: 'deepseek-v4-pro',
        generationType: 'swipe',
      }),
      { 'content-type': 'application/json' },
    );
    expect(swipeResp.status).toBe(200);
    const swipeEvents = parseSseEvents(swipeResp.body);
    const swipeMeta = swipeEvents.find((e) => e.type === 'meta') as {
      targetMessageIndex: number;
      swipeId: number;
      dryRun: DryRunResult;
    };
    const swipeDone = swipeEvents.find((e) => e.type === 'done') as {
      chat: { messages: Array<{ mes: string; swipes?: string[] }> };
    };
    expect(swipeMeta.targetMessageIndex).toBe(3);
    expect(swipeMeta.swipeId).toBe(1);
    expect(swipeMeta.dryRun.messages.some((m) => m.identifier === 'continueNudge')).toBe(true);
    expect(swipeDone.chat.messages).toHaveLength(4);
    expect(swipeDone.chat.messages[2].mes).toBe('第一段剧情内容。');
    expect(swipeDone.chat.messages[3].mes).toBe('第二版续写剧情。');
    expect(swipeDone.chat.messages[3].swipes).toEqual(['重写后的续写剧情。', '第二版续写剧情。']);

    // 6. Next normal user message after two consecutive AI floors merges cleanly for DeepSeek DSH adapter
    const nextUserResp = await invokeMockRoute(
      ctrl,
      'POST',
      '/sillytavern/api/generate/stream',
      JSON.stringify({
        cardId: card.id,
        chatId: chat.id,
        channelId: 'dsh:deepseek-official',
        model: 'deepseek-v4-pro',
        generationType: 'normal',
        userInput: '接着去酒馆。',
      }),
      { 'content-type': 'application/json' },
    );
    expect(nextUserResp.status).toBe(200);
    const lastDshMessages = (capturedRequests.at(-1)?.messages ?? []) as Array<{
      role: string;
      content: Array<{ text: string }>;
    }>;
    // Consecutive assistant floors (#2 + #3) must be merged into one assistant turn before the new user message
    const mergedAssistant = lastDshMessages.find(
      (m) => m.role === 'assistant' && m.content[0]?.text.includes('第一段剧情内容。'),
    );
    expect(mergedAssistant?.content[0]?.text).toContain('第二版续写剧情。');
    expect(lastDshMessages.at(-1)?.role).toBe('user');
  });

  it('updates preset continue prompt via PUT /presets/:id/continue and persists custom quick templates in settings', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-st-continue-cfg-'));
    tempDirs.push(dir);
    const storage = new TavernStorage(dir);
    const ctrl = new TavernApiController(storage);

    // Default settings include built-in quick prompts
    const initialBoot = JSON.parse(
      (await invokeMockRoute(ctrl, 'GET', '/sillytavern/api/bootstrap')).body,
    ) as BootstrapPayload;
    expect(initialBoot.settings.continueQuickPrompts?.length).toBe(4);
    expect(initialBoot.settings.continueQuickPrompts?.[0].id).toBe('default-novel');

    // Import a synthetic card
    const cardResp = await invokeMockRoute(
      ctrl,
      'POST',
      '/sillytavern/api/import/card?filename=dana.json',
      JSON.stringify({
        name: 'Dana',
        description: 'Novelist',
        first_mes: '第一章，雨夜来客。',
      }),
      { 'content-type': 'application/json' },
    );
    expect(cardResp.status).toBe(200);
    const { card, chat } = JSON.parse(cardResp.body);

    const presetId = initialBoot.presets[0].id;
    const novelPrompt = '[小说视角推进：自然描写{{user}}与{{char}}的互动与对话，不复述前文。]';

    // Update preset continue settings via dedicated endpoint
    const updResp = await invokeMockRoute(
      ctrl,
      'PUT',
      `/sillytavern/api/presets/${presetId}/continue`,
      JSON.stringify({
        continue_nudge_prompt: novelPrompt,
        continue_prefill: false,
      }),
      { 'content-type': 'application/json' },
    );
    expect(updResp.status).toBe(200);
    const savedPreset = JSON.parse(updResp.body);
    expect(savedPreset.preset.continue_nudge_prompt).toBe(novelPrompt);
    expect(savedPreset.preset.continue_prefill).toBe(false);
    // Existing prompts remain untouched
    expect(savedPreset.preset.prompts.length).toBeGreaterThan(0);

    // Dry-run with generationType='continue' uses the updated continue_nudge_prompt with macros expanded
    const dryResp = await invokeMockRoute(
      ctrl,
      'POST',
      '/sillytavern/api/generate/dry-run',
      JSON.stringify({
        cardId: card.id,
        chatId: chat.id,
        presetId,
        generationType: 'continue',
      }),
      { 'content-type': 'application/json' },
    );
    expect(dryResp.status).toBe(200);
    const dry = JSON.parse(dryResp.body) as DryRunResult;
    const nudgeMsg = dry.messages.find((m) => m.identifier === 'continueNudge');
    expect(nudgeMsg?.content).toBe('[小说视角推进：自然描写User与Dana的互动与对话，不复述前文。]');

    // Persist custom quick prompts via PUT /settings
    const customList = [
      ...(initialBoot.settings.continueQuickPrompts ?? []),
      { id: 'custom-1', label: '群像视角', content: '[切换群像视角推进。]' },
    ];
    const saveSetResp = await invokeMockRoute(
      ctrl,
      'PUT',
      '/sillytavern/api/settings',
      JSON.stringify({ continueQuickPrompts: customList }),
      { 'content-type': 'application/json' },
    );
    expect(saveSetResp.status).toBe(200);
    expect(storage.getSettings().continueQuickPrompts?.some((q) => q.id === 'custom-1')).toBe(true);
  });
});
