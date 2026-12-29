// Run the same regression cases separately without retries.
import { defineConfig } from '@playwright/test'
import base from '../../playwright.config'
export default defineConfig({
  ...base,
  testDir: '../e2e/data-settings-regressions',
  retries: 0,
  outputDir: '../../test-results/data-settings-defects',
  reporter: 'list'
})
