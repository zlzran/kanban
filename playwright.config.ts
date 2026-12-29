import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI
    ? [['line'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  outputDir: 'test-results/playwright',
  use: {
    trace: process.env.YS_UI_TIMINGS ? 'off' : 'on-first-retry',
    screenshot: process.env.YS_UI_TIMINGS ? 'off' : 'only-on-failure',
    video: process.env.YS_UI_TIMINGS ? 'off' : 'retain-on-failure'
  }
})
