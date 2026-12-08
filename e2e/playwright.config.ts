import { defineConfig, devices } from '@playwright/test';
import { resolve } from 'node:path';
import { apiURL, previewURL } from './support/foundation';
import { catalogApiURL, catalogURL } from './support/catalog';

export default defineConfig({
  testDir: './tests',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  use: {
    baseURL: previewURL,
    headless: true,
    trace: 'on',
    screenshot: 'on',
    video: 'on',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'bash ../e2e/support/start-foundation-api.sh',
      cwd: resolve(__dirname, '../backend'),
      url: `${apiURL}/health/live`,
      reuseExistingServer: false,
      timeout: 180000,
    },
    {
      command: [
        'bash ../e2e/support/install-frontend.sh',
        'npm run build -- --outDir ../e2e/.tmp/foundation-preview --emptyOutDir',
        'npm exec -- vite preview --outDir ../e2e/.tmp/foundation-preview --host 127.0.0.1 --port 4173 --strictPort',
      ].join(' && '),
      cwd: resolve(__dirname, '../frontend'),
      env: { API_PROXY_TARGET: apiURL },
      url: previewURL,
      reuseExistingServer: false,
      timeout: 180000,
    },
    {
      command: 'bash ../e2e/support/start-catalog-api.sh',
      cwd: resolve(__dirname, '../backend'),
      url: `${catalogApiURL}/health/live`,
      reuseExistingServer: false,
      timeout: 180000,
    },
    {
      command: 'bash ../e2e/support/start-catalog-preview.sh',
      cwd: resolve(__dirname, '../frontend'),
      url: catalogURL,
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
      timeout: 180000,
    },
    {
      command: 'bash ../e2e/support/start-stock-api.sh',
      cwd: resolve(__dirname, '../backend'),
      url: 'http://127.0.0.1:8002/health/live',
      reuseExistingServer: false,
      timeout: 180000,
    },
    {
      command: 'bash ../e2e/support/start-catalog-preview.sh',
      cwd: resolve(__dirname, '../frontend'),
      env: { E2E_PREVIEW_NAME: 'stock', E2E_PREVIEW_PORT: '4175', E2E_API_URL: 'http://127.0.0.1:8002' },
      url: 'https://127.0.0.1:4175',
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
      timeout: 180000,
    },
  ],
});
