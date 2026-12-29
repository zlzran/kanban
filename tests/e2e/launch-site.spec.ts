import { test, expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

test.use({ video: 'off', channel: existsSync('/Applications/Google Chrome.app') ? 'chrome' : undefined })

for (const width of [375, 1440]) {
  test('bilingual support and policy at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 820 })
    await page.context().setOffline(true)
    await page.goto(pathToFileURL(resolve('docs/launch/index.html')).href)
    for (const lang of ['zh', 'en']) {
      if (lang === 'en') await page.locator('#lang').click()
      const checkWidth = async () => expect(await page.evaluate(() =>
        document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await checkWidth()
      await page.locator('a[href="privacy-' + lang + '.html"]').click()
      await expect(page.locator('h1')).toHaveText(lang === 'zh' ? '移山看板隐私政策' : 'Yishan Kanban Privacy Policy')
      await expect(page.locator('h2')).toHaveCount(6)
      await checkWidth()
      await page.locator('nav a').first().click()
      await expect(page.locator('html')).toHaveAttribute('lang', lang === 'en' ? 'en' : 'zh-CN')
      await expect(page.locator('#help')).toBeVisible()
    }
  })
}
