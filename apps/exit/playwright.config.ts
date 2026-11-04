import { defineConfig } from '@playwright/test';

/**
 * The exit tool as it ships: the built file opened straight from disk (file://), with every
 * network answered by the test chain. It runs `pnpm build` first so the file under test is
 * the one whose fingerprint is published.
 */
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 2,
  retries: 0,
  reporter: [['list']],
  /* Installed Chrome locally; the bundled Chromium in CI. */
  use: { channel: process.env.CI ? undefined : 'chrome', viewport: { width: 430, height: 900 } },
  webServer: { command: 'pnpm build && node -e "require(\'http\').createServer((q,s)=>s.end(\'ok\')).listen(5189)"', url: 'http://localhost:5189', reuseExistingServer: false, timeout: 120_000 },
});
