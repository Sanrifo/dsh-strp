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
});
