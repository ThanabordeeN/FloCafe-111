import { defineConfig } from '@playwright/test';
import baseConfig from './playwright.config';

const server = baseConfig.webServer;
if (!server || Array.isArray(server)) throw new Error('Expected one FloCafe E2E server');

export default defineConfig({
  ...baseConfig,
  testMatch: '**/android-tablet-lan-print.e2e.ts',
  webServer: {
    ...server,
    reuseExistingServer: false,
    env: { ...server.env, E2E_LAN_PRINT_ASCII: '1' },
  },
});
