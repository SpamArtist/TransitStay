import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/smoke',
  testIgnore: '**/checkpoint.spec.ts',
  fullyParallel: false,
  workers: 1,
  reporter: 'line',
  use: {
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node tests/fixtures/serve.mjs',
    url: 'http://127.0.0.1:47831',
    reuseExistingServer: false,
  },
});
