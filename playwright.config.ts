import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/e2e', fullyParallel: false, workers: 1, timeout: 30000,
  use: { baseURL: 'http://127.0.0.1:28647', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: {
    command: 'npm run dev', url: 'http://127.0.0.1:28647/api/ledger', timeout: 120000,
    reuseExistingServer: false, env: { LEDGER_PERSIST_PATH: '.wrangler/e2e', WRANGLER_SEND_METRICS: 'false' },
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
});
