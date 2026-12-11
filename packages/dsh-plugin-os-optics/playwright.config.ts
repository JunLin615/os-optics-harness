import { defineConfig, devices } from '@playwright/test'

/**
 * Browser tests against a real, pinned `dsh web` runtime. Every test file
 * starts its own runtime (fresh DSH home, mock model and Viewer stub on
 * OS-assigned ports), so files run in parallel without sharing state.
 */
export default defineConfig({
  testDir: 'test/e2e',
  globalSetup: './test/e2e/global-setup.ts',
  fullyParallel: false,
  workers: process.env.CI ? 2 : 3,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1400, height: 860 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
})
