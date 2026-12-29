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
  await expect(row.locator('.habit-schedule-hint')).toHaveText(`本周无需打卡 · 每月 ${day} 日打卡`)
  expect((await row.boundingBox())?.height).toBeLessThanOrEqual(54)
  await mainPage.getByRole('navigation', { name: '习惯范围' }).getByRole('button', { name: '本月' }).click()
  await expect(row.locator('.habit-schedule-hint')).toHaveCount(0)
  await expect(row.locator('input:not(.off)')).toBeVisible()
  await mainPage.getByRole('button', { name: '上个月' }).click()
  await expect(row.locator('input:enabled')).toBeVisible()
})

test('Measurements ignore blank blur, retain targets and disable future days', async ({ mainPage }) => {
  await mainPage.keyboard.press('Control+Shift+H')
  const title = '跑'.repeat(34)
  await mainPage.getByRole('button', { name: '添加习惯' }).click()
  await mainPage.getByPlaceholder('习惯名称').fill(title)
  await mainPage.locator('.habit-editor select').first().selectOption('duration')
  await mainPage.getByPlaceholder('计量单位').fill('分钟')
  await mainPage.locator('.habit-editor input[type=number]').fill('10')
  const date = await mainPage.locator('.habit-date-field input').first().inputValue()
  await mainPage.getByPlaceholder('习惯名称').press('Enter')
  const row = mainPage.locator('.habit-row').filter({ hasText: title })
  const input = row.locator('input.today')
  await input.focus()
  await input.blur()
  const read = () => mainPage.evaluate(async ({ date, title }) => {
    const page = await window.api.loadHabitPage(date, date)
    const id = page.habits.find(h => h.title === title)?.id
    return page.checkins.filter(c => c.habitId === id)
  }, { date, title })
  expect(await read()).toEqual([])
  await input.fill('12')
  await input.press('Enter')
  await expect(input).toHaveClass(/done/)
  await expect(row.locator('.habit-stats-rate')).toHaveText('100%')
  await row.hover()
  await row.locator('.habit-management-trigger').click()
  await mainPage.getByText('编辑习惯', { exact: true }).click()
  await mainPage.locator('.habit-editor input[type=number]').fill('30')
  await mainPage.getByPlaceholder('习惯名称').press('Enter')
  await expect(input).toHaveAttribute('data-tooltip', /10.*30/)
  await expect.poll(read).toMatchObject([{ value: 12, completed: true, targetAtCheckin: 10 }])
  await mainPage.getByRole('button', { name: '下一周' }).click()
  await expect(row.locator('input:disabled.future')).toHaveCount(7)
  await row.locator('input:disabled.future').first().click({ force: true })
  await expect(mainPage.locator('.habit-future-notice')).toContainText('暂时不能打卡')
  await expect(mainPage.locator('.habit-future-notice')).toHaveCount(0)
  const futureSetting = mainPage.getByRole('checkbox', { name: '允许未来打卡' })
  await expect(futureSetting).not.toBeChecked()
  await futureSetting.check()
  const nextWeek = row.locator('input.habit-duration-input').first()
  await nextWeek.fill('30')
  await nextWeek.press('Enter')
  await expect(nextWeek).toHaveClass(/done/)
  await futureSetting.uncheck()
  await expect(nextWeek).toBeDisabled()
  await expect(nextWeek).toHaveValue('30')
  await expect(row.locator('.habit-stats-rate')).toHaveText('100%')
  await expect.poll(read).toMatchObject([{ value: 12, completed: true, targetAtCheckin: 10 }])
})

test('Count correction, status filters and local drag order survive navigation', async ({ mainPage }) => {
  await mainPage.keyboard.press('Control+Shift+H')
  const add = mainPage.getByRole('button', { name: '添加习惯' })
  const name = mainPage.getByPlaceholder('习惯名称')
  await add.click()
  await name.press('Escape')
  await expect(name).toBeHidden()
  for (const title of ['计数甲', '计数乙']) {
    await add.click()
    await name.fill(title)
    await mainPage.locator('.habit-editor select').first().selectOption('count')
    await mainPage.locator('.habit-editor input[type=number]').fill('5')
    await name.press('Enter')
    await expect(mainPage.locator('.habit-name strong').filter({ hasText: title })).toBeVisible()
  }
  const rows = mainPage.locator('.habit-row').filter({ hasText: /计数[甲乙]/ })
  const button = rows.first().locator('button.today')
  await button.click({ button: 'right' })
  await mainPage.getByLabel('修改次数').fill('4')
  await mainPage.getByLabel('修改次数').press('Enter')
  await expect(button).toHaveText('4')
  await button.click({ button: 'right' })
  await mainPage.getByText('减少一次', { exact: true }).click()
  await expect(button).toHaveText('3')
  await rows.last().locator('[draggable=true]').dragTo(rows.first())
  await expect(rows.first()).toContainText('计数乙')
  await mainPage.getByLabel('习惯状态').selectOption('ended')
  await expect(rows).toHaveCount(0)
  await mainPage.reload()
  await expect(mainPage.getByLabel('习惯状态')).toHaveValue('ended')
  await mainPage.getByLabel('习惯状态').selectOption('all')
  await expect(rows.first()).toContainText('计数乙')
})

test('Failed check-ins revert the field and failed reads offer retry', async ({ mainPage, electronApp }) => {
  await mainPage.keyboard.press('Control+Shift+H')
  await mainPage.getByRole('button', { name: '添加习惯' }).click()
  await mainPage.getByPlaceholder('习惯名称').fill('保存失败测试')
  await mainPage.locator('.habit-editor select').first().selectOption('duration')
  await mainPage.getByPlaceholder('计量单位').fill('分钟')
  await mainPage.getByPlaceholder('习惯名称').press('Enter')
  const input = mainPage.locator('.habit-row').filter({ hasText: '保存失败测试' }).locator('input.today')
  await expect(input).toBeVisible()
  await electronApp.evaluate(({ ipcMain }) => {
    for (const channel of ['habits:set-checkin', 'habits:load-page']) {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, () => { throw new Error('deliberate failure') })
    }
  })
  await input.fill('12')
  await input.press('Enter')
  await expect(mainPage.locator('.habit-notice')).toContainText('打卡未保存')
  await expect(input).toHaveValue('')
  await mainPage.getByRole('button', { name: '下一周' }).click()
  await expect(mainPage.getByRole('button', { name: '重试' })).toBeVisible()
})

test('Week dates use local calendar days across a fall-back transition', async ({ mainPage }) => {
  const session = await mainPage.context().newCDPSession(mainPage)
  await session.send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' })
  await mainPage.clock.setFixedTime(new Date('2026-11-03T18:00:00Z'))
  await mainPage.keyboard.press('Control+Shift+H')
  const dates = mainPage.locator('.habit-grid.week time small')
  await expect(dates).toHaveText(['11/1', '11/2', '11/3', '11/4', '11/5', '11/6', '11/7'])
  await mainPage.getByRole('button', { name: '下一周' }).click()
  await expect(dates.first()).toHaveText('11/8')
})

test('Stale editor cannot replace another edit', async ({ mainPage }) => {
  await mainPage.keyboard.press('Control+Shift+H')
  await mainPage.getByRole('button', { name: '添加习惯' }).click()
  const name = mainPage.getByPlaceholder('习惯名称')
  await name.fill('原始计划')
  await name.press('Enter')
  const row = mainPage.locator('.habit-row').filter({ hasText: '原始计划' })
  await row.hover()
  await row.locator('.habit-management-trigger').click()
  await mainPage.getByText('编辑习惯', { exact: true }).click()
  await name.fill('本机草稿')
  await mainPage.evaluate(async () => {
    const page = await window.api.loadHabitPage('2024-01-01', '2024-01-02')
    const h = page.habits.find(h => h.title === '原始计划')!
    await window.api.updateHabit(h.id, { title: '外部更新', kind: h.kind, weekdays: h.weekdays, monthDays: h.monthDays,
      color: h.color, startDate: h.startDate, targetValue: h.targetValue, unit: h.unit }, h.recordVersion)
  })
  await name.press('Enter')
  await expect(mainPage.locator('.habit-save-error')).toBeVisible()
  await expect(name).toHaveValue('本机草稿')
  await expect(mainPage.locator('.habit-name strong').filter({ hasText: '外部更新' })).toBeVisible()
})

test('Drag rectangles select and deselect weekly and wrapped monthly dates', async ({ mainPage }) => {
  await mainPage.keyboard.press('Control+Shift+H')
  await mainPage.getByRole('button', { name: '添加习惯' }).click()
  await mainPage.getByPlaceholder('习惯名称').fill('框选练习')
  const week = mainPage.locator('.habit-weekday-picker')
  const month = mainPage.locator('.habit-monthday-picker')
  const drag = async (picker: typeof week, from: number, to: number) => {
    const buttons = picker.locator('button')
    const a = (await buttons.nth(from).boundingBox())!
    const b = (await buttons.nth(to).boundingBox())!
    await mainPage.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
    await mainPage.mouse.down()
    await mainPage.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 })
    await expect(picker.locator('.habit-selection-box')).toBeVisible()
    await mainPage.mouse.up()
    await expect(picker.locator('.habit-selection-box')).toHaveCount(0)
  }
  const pressed = 'button[aria-pressed=true]'
  await drag(week, 1, 5)
  await expect(week.locator(pressed)).toHaveText(['日', '六'])
  await drag(week, 4, 2)
  await expect(week.locator(pressed)).toHaveText(['日', '二', '三', '四', '六'])
  await mainPage.addStyleTag({ content: '.habit-editor .habit-monthday-picker { width: 232px; } .habit-monthday-picker button { width: 27px; }' })
  await drag(month, 0, 8)
  await expect(month.locator(pressed)).toHaveText(['1', '2', '8', '9'])
  await expect(week.locator(pressed)).toHaveCount(0)
  await drag(month, 8, 7)
  await month.getByRole('button', { name: '5', exact: true }).click()
  await expect(month.locator(pressed)).toHaveText(['1', '2', '5'])
  await mainPage.getByRole('button', { name: '保存', exact: true }).click()
  const row = mainPage.locator('.habit-row').filter({ hasText: '框选练习' })
  await row.hover()
  await row.locator('.habit-management-trigger').click()
  await mainPage.getByText('编辑习惯', { exact: true }).click()
  await expect(month.locator(pressed)).toHaveText(['1', '2', '5'])
})

test.describe('Pro habit list with more than three active habits', () => {
  test.use({ freeEdition: false })

  test('Habit dates stick to the scroll area while rows move underneath', async ({ mainPage }) => {
    await mainPage.keyboard.press('Control+Shift+H')
    for (let index = 0; index < 5; index++) {
      await mainPage.getByRole('button', { name: '添加习惯' }).click()
      await mainPage.getByPlaceholder('习惯名称').fill('固定日期测试' + index)
      await mainPage.getByPlaceholder('习惯名称').press('Enter')
      await expect(mainPage.locator('.habit-row').filter({ hasText: '固定日期测试' + index })).toBeVisible()
    }
    const content = mainPage.locator('.habit-content')
    await content.evaluate(element => { element.style.maxHeight = '160px' })
    for (const mode of ['本周', '本月']) {
      await mainPage.getByRole('navigation', { name: '习惯范围' }).getByRole('button', { name: mode }).click()
      await expect(mainPage.locator('.habit-row').first()).toBeVisible()
      await expect.poll(() => content.evaluate(element => {
        element.scrollTop = 100
        const top = element.getBoundingClientRect().top
        const header = element.querySelector('.habit-grid > header')!.getBoundingClientRect()
        return element.scrollTop > 50 && Math.abs(header.top - top) <= 1
      })).toBe(true)
    }
  })
})
