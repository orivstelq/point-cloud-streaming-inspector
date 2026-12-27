import { defineConfig } from '@playwright/test';

const testUrl = process.env.INSPECTOR_TEST_URL;

export default defineConfig({
  testDir: './browser',
  workers: 1,
  timeout: 35_000,
  use: {
    baseURL: testUrl ?? 'http://127.0.0.1:4178',
    browserName: process.env.ENGINE === 'webkit' ? 'webkit' : process.env.ENGINE === 'firefox' ? 'firefox' : 'chromium',
    channel: process.env.CHROME_CHANNEL || undefined,
    viewport: { width: 1440, height: 900 },
    launchOptions: process.env.ENGINE ? {} : { args: ['--enable-unsafe-swiftshader'] },
  },
  webServer: testUrl ? undefined : {
    command: 'node scripts/serve.mjs --port 4178',
    url: 'http://127.0.0.1:4178',
    reuseExistingServer: false,
  },
});
