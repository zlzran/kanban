import { expect, test } from './fixtures'

test('Habit week stays compact and month shows the full current month', async ({ mainPage }) => {
  await mainPage.keyboard.press('Control+Shift+H')
  await expect(mainPage.getByRole('heading', { name: '习惯' })).toBeVisible()

  const rangeSwitch = mainPage.getByRole('navigation', { name: '习惯范围' })
  await expect(rangeSwitch.getByRole('button', { name: '本周' })).toHaveAttribute('aria-pressed', 'true')
  await expect(mainPage.locator('.habit-grid.week > header time')).toHaveCount(7)

  await mainPage.getByRole('button', { name: '添加习惯' }).click()
  await mainPage.getByPlaceholder('习惯名称').fill('整月打卡测试')
  await mainPage.getByRole('button', { name: '保存', exact: true }).click()
  const weekHabitRow = mainPage.locator('.habit-grid.week .habit-row').filter({ hasText: '整月打卡测试' })
  await expect(weekHabitRow).toBeVisible()
  const weekHeaderBox = await mainPage.locator('.habit-grid.week > header').boundingBox()
  const weekRowBox = await weekHabitRow.boundingBox()
  const weekCheckinBox = await weekHabitRow.locator('.habit-checkin-visual').first().boundingBox()
  expect(weekHeaderBox?.height).toBeLessThanOrEqual(42)
  expect(weekRowBox?.height).toBeLessThanOrEqual(54)
  expect(weekCheckinBox?.height).toBeLessThanOrEqual(24)

  await rangeSwitch.getByRole('button', { name: '本月' }).click()
  const daysInCurrentMonth = await mainPage.evaluate(() => {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  })
  await expect(mainPage.locator('.habit-grid.month > header .habit-weekday-heading')).toHaveCount(7)
  const monthHabitRow = mainPage.locator('.habit-grid.month .habit-row').filter({ hasText: '整月打卡测试' })
  await expect(monthHabitRow.locator('.habit-checkin')).toHaveCount(daysInCurrentMonth)
  await expect(monthHabitRow.locator('.habit-day-number')).toHaveCount(daysInCurrentMonth)
  await expect(mainPage.getByRole('button', { name: '统计时间范围' })).toContainText('历史累计')
  await expect(monthHabitRow.locator('.habit-stats')).toContainText(/完成 \d+\/\d+ 天/)
  const activeCheckin = monthHabitRow.locator('button.habit-checkin:not(:disabled)').first()
  const activeDateLabel = activeCheckin.locator('xpath=..').locator('.habit-day-number')
  const dateColorBeforeCheckin = await activeDateLabel.evaluate((element) => getComputedStyle(element).color)
  await activeCheckin.click()
  await expect(activeCheckin).toHaveClass(/done/)
  await expect.poll(() => activeDateLabel.evaluate((element) => getComputedStyle(element).color)).toBe(dateColorBeforeCheckin)
  await expect.poll(async () => mainPage.evaluate(async () =>
    (await window.api.loadBoards()).pageFilterSettings.habitView
  )).toBe('month')

  await mainPage.reload()
  await expect(mainPage.locator('.habit-grid.month')).toBeVisible()
  await expect(mainPage.getByRole('navigation', { name: '习惯范围' }).getByRole('button', { name: '本月' })).toHaveAttribute('aria-pressed', 'true')
})
