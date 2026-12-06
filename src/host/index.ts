import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DshHostServices } from '../llm/dsh-channels.js';
import { TavernApiController } from './routes.js';
import { TavernStorage } from './storage.js';

export const name = 'dsh-sillytavern';

export interface DshWebServerLike {
  register: (route: {
    kind: 'prefix' | 'exact';
    path: string;
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;
  }) => () => void;
}

export interface DshContextLike {
  inject: (deps: string[], callback: (ctx: DshContextLike) => void) => void;
  effect?: (callback: () => (() => void) | void, label?: string) => void;
  get?: (name: string) => unknown;
  logger?: { info?: (...args: unknown[]) => void; warn?: (...args: unknown[]) => void };
  webServer?: DshWebServerLike;
}

export interface PluginConfig {
  dataDir?: string;
}

/**
 * DeepSeek Harness (Cordis) Host Plugin Entrypoint.
 * Mounts `/sillytavern/api/*` on DSH's `webServer` and discovers configured DSH LLM providers
 * (`llm`, `settings`, `credentials`) without coupling to the coding `agent-loop`.
 */
export function apply(ctx: DshContextLike, config?: PluginConfig): void {
  ctx.inject(['webServer'], (hostCtx) => {
    const webServer = hostCtx.webServer ?? (hostCtx.get?.('webServer') as DshWebServerLike | undefined);
    if (!webServer) return;

    const storage = new TavernStorage(config?.dataDir);

    // Lazy accessor so DSH services mounted after us are still discovered dynamically
    const services: DshHostServices = {
      get llm() {
        return hostCtx.get?.('llm') as DshHostServices['llm'];
      },
      get credentials() {
        return hostCtx.get?.('credentials') as DshHostServices['credentials'];
      },
      get settings() {
        return hostCtx.get?.('settings') as DshHostServices['settings'];
      },
    };

    const controller = new TavernApiController(storage, services);

    const mount = () => {
      const dispose = webServer.register({
        kind: 'prefix',
        path: '/sillytavern/api',
        handler: (req, res) => controller.handle(req, res, '/sillytavern/api'),
      });
      hostCtx.logger?.info?.(`[dsh-sillytavern] Mounted RP API at /sillytavern/api (dataDir=${storage.rootDir})`);
      return dispose;
    };

    if (typeof hostCtx.effect === 'function') {
      hostCtx.effect(mount, 'dsh-sillytavern: http api routes');
    } else {
      mount();
    }
  });
}

export { TavernApiController } from './routes.js';
export { TavernStorage } from './storage.js';
