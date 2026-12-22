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

  const statsCenterOffset = await weekHabitRow.evaluate((row) => {
    const bounds = row.getBoundingClientRect()
    const progress = row.querySelector('.habit-stats-progress')!.getBoundingClientRect()
    return Math.abs((progress.top + progress.bottom - bounds.top - bounds.bottom) / 2)
  })
  expect(statsCenterOffset).toBeLessThanOrEqual(1)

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

test('Habit totals appear on hover or focus without resizing the row', async ({ mainPage }) => {
  await mainPage.keyboard.press('Control+Shift+H')
  const add = mainPage.getByRole('button', { name: '添加习惯' })
  await add.click()
  await mainPage.getByPlaceholder('习惯名称').fill('计数详情测试')
  await mainPage.locator('.habit-editor select').first().selectOption('count')
  await mainPage.getByRole('button', { name: '保存', exact: true }).click()

  const row = mainPage.locator('.habit-row').filter({ hasText: '计数详情测试' })
  const details = row.locator('.habit-stats-details')
  await add.hover()
  await expect(row.getByRole('progressbar')).toBeVisible()
  await expect(details).toBeHidden()
  const days = row.locator('.habit-stats-days')
  await expect(days).toBeHidden()
  await expect(row.locator('.habit-stats-rate')).toBeVisible()
  const layout = () => row.evaluate(element => ({
    row: element.getBoundingClientRect().height,
    table: element.closest('.habit-grid')!.getBoundingClientRect().height,
    bar: element.querySelector('.habit-stats-progress')!.getBoundingClientRect().top
  }))
  const initial = await layout()
  await row.locator('.habit-name').hover()
  for (const detail of [days, details]) {
    await expect(detail).toBeVisible()
    await expect(detail).toHaveCSS('opacity', '0.68')
  }
  expect(await layout()).toEqual(initial)
  await add.hover()
  await expect(days).toBeHidden()
  await expect(details).toBeHidden()
  expect(await layout()).toEqual(initial)
  await mainPage.keyboard.press('Tab')
  await row.locator('button.habit-checkin:not(:disabled)').first().focus()
  await expect(details).toBeVisible()
})

test('An unscheduled week shows the monthly plan without blocking scheduled dates', async ({ mainPage }) => {
  await mainPage.keyboard.press('Control+Shift+H')
  const dates = await mainPage.locator('.habit-grid.week time small').allTextContents()
  const day = dates.some(date => date.endsWith('/5')) ? 18 : 5
  await mainPage.getByRole('button', { name: '添加习惯' }).click()
  await mainPage.getByPlaceholder('习惯名称').fill('跑步提醒')
  await mainPage.locator('.habit-editor select').first().selectOption('duration')
  await mainPage.getByPlaceholder('计量单位').fill('分钟')
  await mainPage.locator('.habit-date-field input').first().fill('2020-01-01')
  await mainPage.locator('.habit-monthday-picker').getByRole('button', { name: String(day), exact: true }).click()
  await mainPage.getByRole('button', { name: '保存', exact: true }).click()
  const row = mainPage.locator('.habit-row').filter({ hasText: '跑步提醒' })
  await expect(row.locator('.habit-schedule-hint')).toHaveText(`本周无打卡安排 · 每月 ${day} 日打卡`)
  expect((await row.boundingBox())?.height).toBeLessThanOrEqual(54)
  await mainPage.getByRole('navigation', { name: '习惯范围' }).getByRole('button', { name: '本月' }).click()
  await expect(row.locator('.habit-schedule-hint')).toHaveCount(0)
  await expect(row.locator('input:enabled')).toBeVisible()
})
