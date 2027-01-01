import { expect, test } from './fixtures'

test('calendar lunar labels follow the chosen language without restarting', async ({ mainPage: page }) => {
  const heading = page.locator('.calendar-lunar-months')
  const expectMonths = async (selector: string) => {
    const months = await page.locator(selector).evaluateAll(nodes =>
      nodes.map(node => node.getAttribute('aria-label')!.slice(2, -2)))
    await expect(heading).toHaveText('农历' + [...new Set(months)].join(' · '))
  }
  const labels = page.locator('.calendar-lunar')
  const openCalendar = async (english = false) => {
    await page.locator('.sidebar').getByRole('button', { name: english ? 'Calendar' : '日历', exact: true }).click()
    await page.locator('.schedule-tabs').getByRole('button', { name: english ? 'Calendar' : '日历', exact: true }).click()
  }
  const changeLanguage = async (english: boolean) => {
    await page.getByRole('button', { name: english ? '设置' : 'Settings', exact: true }).click()
    await page.locator('.settings-tabs').getByRole('button', { name: english ? '系统' : 'System' }).click()
    await page.locator('select.settings-select').filter({ hasText: 'English' }).selectOption(english ? 'en' : 'zh-CN')
  }
  await openCalendar()
  const range = page.getByRole('navigation', { name: '日历范围' })
  await range.getByRole('button', { name: '今天' }).click()
  await expect(heading).toHaveCount(0)
  await expect(labels).toHaveText(/^农历.+月.+/)
  await range.getByRole('button', { name: '本周' }).click()
  await expect(labels).toHaveCount(7)
  await expectMonths('.calendar-time-header .calendar-lunar')
  await range.getByRole('button', { name: '本月' }).click()
  await expect(labels).toHaveCount(42)
  await expect(labels.filter({ hasText: /月$/ }).first()).toBeVisible()
  await expectMonths('.calendar-day:not(.outside) .calendar-lunar')
  await page.getByRole('button', { name: '下个月' }).click()
  await expectMonths('.calendar-day:not(.outside) .calendar-lunar')
  await changeLanguage(true)
  await openCalendar(true)
  await expect(page.locator('.calendar-day')).toHaveCount(42)
  await expect(labels).toHaveCount(0)
  await expect(heading).toHaveCount(0)
  await changeLanguage(false)
  await openCalendar()
  await expect(labels).toHaveCount(42)
  await expectMonths('.calendar-day:not(.outside) .calendar-lunar')
})
