import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'client');
mkdirSync(outDir, { recursive: true });

// 1. DSH Client Plugin Bundle wrapped in window.__ModuleLoader__.load(...)
const dshResult = await build({
  entryPoints: [resolve(root, 'src/client/index.tsx')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: ['es2022'],
  jsx: 'automatic',
  external: [
    'react',
    'react-dom',
    'react-dom/client',
    'react/jsx-runtime',
    '@deepseek-ai/*',
  ],
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  loader: {
    '.css': 'text',
  },
  logLevel: 'info',
});

const rawDshCode = dshResult.outputFiles[0].text;
const wrappedDshClient = `window.__ModuleLoader__.load({
  id: "dsh-sillytavern",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${rawDshCode}
    return module.exports;
  }
});
`;
writeFileSync(resolve(outDir, 'client.js'), wrappedDshClient, 'utf8');

// 2. Standalone Browser Preview Bundle (bundles React for npm run dev:standalone)
await build({
  entryPoints: [resolve(root, 'src/client/standalone-entry.tsx')],
  outfile: resolve(outDir, 'standalone.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  jsx: 'automatic',
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  loader: {
    '.css': 'text',
  },
  logLevel: 'info',
});

// 3. TavernHelper Iframe Runtime Bundle (jQuery, lodash, YAML, Zod, marked + bridge)
await build({
  entryPoints: [resolve(root, 'src/client/tavern-helper/iframe-runtime.ts')],
  outfile: resolve(outDir, 'th-iframe-runtime.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  logLevel: 'info',
});

console.log('[build-client] Built client/client.js, client/standalone.js, and client/th-iframe-runtime.js');
