import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TavernApiController } from './routes.js';
import { TavernStorage } from './storage.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.DSH_ST_PORT || 3890);

const storage = new TavernStorage(process.env.DSH_ST_DATA_DIR);
const controller = new TavernApiController(storage, {});

const HTML_SHELL = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>DSH 酒馆 RP 工作台 (Standalone Preview)</title>
  <style>
    html, body, #root {
      margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
      background: #141518; color: #e6e8ec;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    }
  </style>
</head>
<body>
  <div id="root"></div>
  <script src="/standalone.js"></script>
</body>
</html>`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  if (url.pathname.startsWith('/sillytavern/api')) {
    await controller.handle(req, res, '/sillytavern/api');
    return;
  }
  if (url.pathname === '/standalone.js') {
    const file = resolve(PACKAGE_ROOT, 'client/standalone.js');
    if (!existsSync(file)) {
      res.writeHead(404);
      res.end('client/standalone.js not built; run npm run build');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(readFileSync(file));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(HTML_SHELL);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[dsh-sillytavern] Standalone RP Workbench running at http://127.0.0.1:${PORT}`);
  console.log(`[dsh-sillytavern] Data directory: ${storage.rootDir}`);
});
