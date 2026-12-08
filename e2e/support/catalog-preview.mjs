import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const requireFromFrontend = createRequire(resolve('package.json'));
const { preview } = await import(pathToFileURL(requireFromFrontend.resolve('vite/package.json'))
  .href.replace(/package\.json$/, 'dist/node/index.js'));
const name = process.env.E2E_PREVIEW_NAME ?? 'catalog';
const runtimeDir = new URL(`../.tmp/${name}/`, import.meta.url);
const backend = process.env.E2E_API_URL ?? 'http://127.0.0.1:8001';
const server = await preview({
  build: { outDir: `../e2e/.tmp/${name}/preview` },
  preview: {
    host: '127.0.0.1',
    port: Number(process.env.E2E_PREVIEW_PORT ?? 4174),
    strictPort: true,
    https: {
      key: readFileSync(new URL('tls-key.pem', runtimeDir)),
      cert: readFileSync(new URL('tls-cert.pem', runtimeDir)),
    },
    proxy: { '/api/': { target: backend, changeOrigin: false }, '/health/live': backend },
  },
});
server.printUrls();
