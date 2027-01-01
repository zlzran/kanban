import { macWindowRestoreArgs } from './fixtures'
import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('legal choices before storage, offline language, failure and restart', async () => {
  test.setTimeout(90000)
  const dir = await mkdtemp(join(tmpdir(), 'ys-legal-'))
  const record = join(dir, 'legal-acceptance.json')
  const launch = () => electron.launch({ args: ['.', '--user-data-dir=' + dir, ...macWindowRestoreArgs],
    env: { ...process.env, YISHANKANBAN_E2E: '1', YISHANKANBAN_TEST_FREE: '1' } })
  let app = await launch()
  try {
    const initial = await app.firstWindow()
    await expect(initial.locator('input[type=checkbox]')).not.toBeChecked()
    await expect(initial.locator('footer button').last()).toBeDisabled()
    await expect(readFile(join(dir, 'workspaces.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    const exited = app.waitForEvent('close')
    await initial.locator('footer button').first().click()
    await exited
    await expect(readFile(record)).rejects.toMatchObject({ code: 'ENOENT' })
    await writeFile(record, JSON.stringify({ version: '1.0', acceptedAt: new Date().toISOString() }))
    app = await launch()
    const page = await app.firstWindow()
    const box = page.getByRole('checkbox')
    await expect(box).not.toBeChecked()
    await page.locator('#settings-terms summary').click()
    const chinese = await page.locator('#settings-terms summary').innerText() === '用户服务协议'
    const welcome = await app.browserWindow(page)
    for (let i = 0; i < 2; i++) {
      for (const width of [380, 600, 800]) {
        await welcome.evaluate((win, w) => win.setContentSize(w, 740), width)
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
        expect(await page.evaluate(() => {
          const main = document.querySelector('main')!
          return document.documentElement.scrollWidth <= innerWidth && main.scrollWidth <= main.clientWidth &&
            [...main.querySelectorAll('header, button, label, summary, aside, details[open] div')].every(el => {
              const rect = el.getBoundingClientRect()
              return rect.left >= 0 && rect.right <= innerWidth
            })
        })).toBe(true)
      }
      await expect(page.locator('#settings-terms strong').filter({ hasText: chinese === (i === 0) ? '重大过失' : 'gross negligence' })).toBeVisible()
      await box.check()
      await page.locator('header button').click()
      await expect(box).not.toBeChecked()
    }
    await page.locator('#settings-terms summary').click()
    await rename(record, record + '.old')
    await mkdir(record)
    await box.check()
    const agree = page.locator('footer button').last()
    for (let i = 0; i < 2; i++) {
      await agree.click()
      await expect(page.getByRole('alert')).toBeVisible()
      await expect(agree).toBeEnabled()
    }
    await rm(record, { recursive: true })
    await agree.click()
    await expect.poll(async () => JSON.parse(await readFile(record, 'utf8')).version).toBe('1.1')
    await expect.poll(() => app.windows().some(p => p.url().includes('index.html') && !p.url().includes('mode='))).toBe(true)
    await app.close()
    app = await launch()
    await expect.poll(() => app.windows().some(p => p.url().includes('index.html') && !p.url().includes('mode='))).toBe(true)
    expect(app.windows().some(p => p.url().includes('mode=legal'))).toBe(false)
  } finally {
    await app.close().catch(() => {})
    await rm(dir, { recursive: true, force: true, maxRetries: 4 })
  }
})
