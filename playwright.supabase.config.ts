import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/supabase-e2e', fullyParallel: false, workers: 1, timeout: 30000,
  use: { baseURL: 'http://127.0.0.1:28648', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: {
    command: 'npm run build:standalone && node scripts/run-supabase-test.mjs',
    url: 'http://127.0.0.1:28648/api/auth/session', reuseExistingServer: false, timeout: 60000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
});
