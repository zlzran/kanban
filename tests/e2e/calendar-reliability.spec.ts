import { expect, test, createTestProject } from './fixtures'
import type { Page } from '@playwright/test'
import { cardFixture } from '../contracts/cardFixture'

const stamp = (offset: number, time: string): string => {
  const day = new Date()
  day.setDate(day.getDate() + offset)
  return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-') + 'T' + time
}

async function openCalendar(page: Page, view = '今天'): Promise<void> {
  await page.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await page.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  await page.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: view }).click()
}

async function seed(page: Page, rows: [string, string | null, string | null][]): Promise<void> {
  const timestamp = new Date().toISOString()
  await page.evaluate(cards => window.api.createCards(cards), rows.map(([title, availableAt, dueAt], index) =>
    cardFixture({ id: 'calendar-test-' + index, boardId: '__yishankanban_inbox__', title, availableAt, dueAt,
      createdAt: timestamp, updatedAt: timestamp })))
  await page.reload()
}

test('calendar keeps UTC, midnight, cross-date and late tasks at their actual time after reload', async ({ mainPage: page }) => {
  await seed(page, [
    ['两夜后截止', stamp(-2, '10:00'), stamp(0, '00:00')],
    ['跨夜截止', stamp(-1, '21:00'), stamp(0, '08:00')],
    ['本地凌晨', new Date(stamp(0, '01:00')).toISOString(), null],
    ['最后一秒', null, stamp(0, '23:59:59')],
    ['次日零点', null, stamp(1, '00:00')]
  ])
  await openCalendar(page)
  const range = page.getByRole('navigation', { name: '日历范围' })
  for (const view of ['今天', '本周']) {
    await range.getByRole('button', { name: view }).click()
    const today = page.locator('.calendar-time-column.today')
    await expect(today.locator('.calendar-event-summary')).toHaveCount(4)
    for (const [name, minute] of [['两夜后截止', 0], ['跨夜截止', 480], ['本地凌晨', 60], ['最后一秒', 1439 + 59 / 60]] as const) {
      const event = today.locator('.calendar-time-event').filter({ hasText: name })
      await expect(event).toHaveCount(1)
      expect(await event.evaluate(node => parseFloat(node.style.top))).toBeCloseTo(minute * 80 / 60, 1)
      await event.scrollIntoViewIfNeeded()
      await expect(event).toBeInViewport()
    }
    await expect(today.getByText('次日零点')).toHaveCount(0)
    await expect(page.getByText('两夜后截止', { exact: true })).toHaveCount(1)
    await expect(today).toHaveCSS('background-size', '100% 80px')
  }
  await range.getByRole('button', { name: '本月' }).click()
  await expect(page.locator('.calendar-day.today').getByText('两夜后截止')).toBeVisible()
  await expect(page.getByText('两夜后截止')).toHaveCount(1)
})

test('calendar separates intersecting tasks, makes overflow reachable and creates from both the Today grid and axis', async ({ mainPage: page }) => {
  await seed(page, [
    ['长会', stamp(0, '09:00'), stamp(0, '11:00')],
    ['短会', stamp(0, '09:30'), stamp(0, '10:00')],
    ['同时甲', stamp(0, '12:00'), stamp(0, '13:00')],
    ['同时乙', stamp(0, '12:00'), stamp(0, '13:00')]
  ])
  await openCalendar(page)
  const axis = page.locator('.calendar-time-axis button')
  await expect(axis).toHaveCount(48)
  const column = page.locator('.calendar-time-column.today')
  const slots = column.locator('.calendar-grid-add-slots button')
  await expect(slots).toHaveCount(48)
  const slot = slots.nth(15)
  await slot.hover()
  await expect(slot.locator('.calendar-slot-add-hint')).toHaveText('＋')
  await expect(slot.locator('.calendar-slot-add-hint')).toHaveCSS('opacity', '1')
  await slot.click()
  await expect(page.locator('.calendar-add-card-times input').first()).toHaveValue(stamp(0, '07:30').replace('T', ' '))
  await page.keyboard.press('Escape')
  for (const [first, second] of [['长会', '短会'], ['同时甲', '同时乙']]) {
    const left = column.locator('.calendar-event-summary').filter({ hasText: first })
    const right = column.locator('.calendar-event-summary').filter({ hasText: second })
    await expect(left).toBeVisible()
    await expect(right).toBeVisible()
    const a = (await left.boundingBox())!, b = (await right.boundingBox())!
    expect(a.x + a.width <= b.x || b.x + b.width <= a.x).toBe(true)
    for (const card of [left, right]) {
      await card.click()
      await expect(page.locator('.calendar-card-detail-popover')).toBeVisible()
      await page.keyboard.press('Escape')
    }
  }
  await axis.nth(19).click()
  await expect(page.locator('.calendar-add-card-times input').first()).toHaveValue(/09:30$/)
  await page.keyboard.press('Escape')
  await page.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '本周' }).click()
  await expect(column.locator('.calendar-time-overlap-count').first()).toBeVisible()
  await column.locator('.calendar-time-overlap-count').first().click()
  await expect(page.locator('.calendar-overlap-list-popover')).toContainText('短会')
})

test('calendar stops rejected queries and offers a working retry', async ({ mainPage: page, electronApp }) => {
  await electronApp.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('global-cards:load-calendar')
    let failed = false
    ipcMain.handle('global-cards:load-calendar', () => {
      if (!failed) { failed = true; throw new Error('Invalid calendar query') }
      return { cards: [], boards: [], nextCursor: null, total: 0 }
    })
  })
  await page.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await page.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  const alert = page.locator('.calendar-load-error')
  await expect(alert).toBeVisible()
  await alert.getByRole('button', { name: '重试' }).click()
  await expect(alert).toHaveCount(0)
})

test('calendar planning moves, warns, resizes, undoes and schedules an existing task', async ({ mainPage: page }) => {
  await seed(page, [
    ['排期甲', stamp(0, '09:00'), stamp(0, '10:00')],
    ['排期乙', stamp(0, '10:30'), stamp(0, '11:00')],
    ['尚未安排', null, null]
  ])
  await openCalendar(page)
  const row = page.locator('.calendar-event').filter({ hasText: '排期甲' })
  const times = (index: number) => page.evaluate(async id => {
    const cards = (await window.api.loadBoards()).boards.flatMap(b => b.cards).filter(c => c.id === id)
    return cards.map(c => [c.availableAt, c.dueAt, c.boardId])
  }, 'calendar-test-' + index)
  const check = (index: number, start: string, due: string) => expect.poll(() => times(index)).toEqual([[stamp(0, start), stamp(0, due), '__yishankanban_inbox__']])
  await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const drag = async (target: typeof row, dy: number) => {
    const box = (await target.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + dy, { steps: 8 })
  }
  await drag(row, 55)
  await expect(page.locator('.calendar-time-column.today .calendar-drop-preview')).toContainText('10:00')
  await check(0, '09:00', '10:00')
  await expect(page.locator('.calendar-drop-preview')).toContainText('重叠')
  await page.mouse.up()
  await check(0, '10:00', '11:00')
  await expect(row).toContainText('10:00')
  await drag(row.locator('.calendar-resize'), 40)
  await page.mouse.up()
  await check(0, '10:00', '11:30')
  await page.keyboard.press('ControlOrMeta+z')
  await check(0, '10:00', '11:00')
  await page.keyboard.press('ControlOrMeta+z')
  await check(0, '09:00', '10:00')
  await page.getByRole('button', { name: '待排期', exact: true }).click()
  const backlog = page.locator('.calendar-backlog-item').filter({ hasText: '尚未安排' })
  await expect(backlog).toBeVisible()
  await expect(backlog).toContainText('系统收件箱')
  await backlog.hover()
  await page.mouse.down()
  const column = (await page.locator('.calendar-time-column').boundingBox())!
  await page.mouse.move(column.x + 50, column.y + 8 * 80 + 3, { steps: 12 })
  await page.mouse.up()
  await check(2, '08:00', '08:30')
  await expect(backlog).toHaveCount(0)
  await page.reload()
  await openCalendar(page)
  await expect(page.locator('.calendar-event').filter({ hasText: '尚未安排' })).toHaveCount(1)
})

test('calendar week and month move across dates without losing duration and Escape cancels', async ({ mainPage: page }) => {
  await seed(page, [['跨列测试', stamp(0, '09:07'), stamp(0, '10:17')]])
  await openCalendar(page, '本周')
  const row = page.locator('.calendar-event').filter({ hasText: '跨列测试' })
  await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const offset = new Date().getDay() === 6 ? -1 : 1
  const move = async (selector: string, day: number) => {
    const target = page.locator(selector + '[data-plan-day="' + stamp(day, '').slice(0, 10) + '"]')
    await row.hover()
    const box = (await row.boundingBox())!
    const to = (await target.boundingBox())!
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, selector === '.calendar-day' ? to.y + to.height / 2 : box.y + box.height / 2, { steps: 8 })
    await expect(target.locator('.calendar-drop-preview')).toBeVisible()
    await expect(target.locator('.calendar-drop-preview')).toContainText('09:30')
    await expect(target.locator('.calendar-drop-preview')).toContainText('10:40')
  }
  const check = (day: number, moved = true) => expect.poll(() => page.evaluate(async () => {
    const card = (await window.api.loadBoards()).boards.flatMap(b => b.cards).find(c => c.title === '跨列测试')
    return [card?.availableAt, card?.dueAt]
  })).toEqual([stamp(day, moved ? '09:30' : '09:07'), stamp(day, moved ? '10:40' : '10:17')])
  await move('.calendar-time-column', offset)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(page.locator('.calendar-drop-preview')).toHaveCount(0)
  await check(0, false)
  await move('.calendar-time-column', offset)
  await page.mouse.up()
  await check(offset)
  await page.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '本月' }).click()
  await expect(page.locator('.calendar-day .calendar-event')).toBeVisible()
  await move('.calendar-day', 0)
  await page.mouse.up()
  await check(0)
})

test('calendar backlog pages, schedules by keyboard and restores the original task on undo', async ({ mainPage: page }) => {
  await seed(page, Array.from({ length: 61 }, (_, index) => ['待排任务' + index, null, null]))
  await openCalendar(page)
  await page.getByRole('button', { name: '待排期', exact: true }).click()
  const panel = page.locator('.calendar-backlog')
  const items = panel.locator('.calendar-backlog-item')
  await expect(items).toHaveCount(60)
  await panel.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(items).toHaveCount(61)
  const item = items.filter({ hasText: '待排任务60' })
  await item.press('Enter')
  await panel.locator('input[type=datetime-local]').fill(stamp(0, '11:15'))
  await panel.getByRole('button', { name: '安排 30 分钟' }).click()
  const row = page.locator('.calendar-event').filter({ hasText: '待排任务60' })
  await expect(row).toContainText('11:15')
  await expect(row).toContainText('11:45')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(row).toHaveCount(0)
  await expect(item).toBeVisible()
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(row).toContainText('11:15')
  await expect(item).toHaveCount(0)
})

test('calendar blocks month creation without an available project', async ({ mainPage: page }) => {
  await openCalendar(page, '本月')
  await page.locator('.calendar-day-add').first().click()
  const dialog = page.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('不能落入系统收件箱')
  await expect(dialog.getByRole('combobox').first()).toHaveValue('')
  await expect(dialog.getByRole('combobox').first().locator('option:enabled')).toHaveCount(0)
  await expect(dialog.getByRole('combobox').last()).toBeDisabled()
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(dialog.page().getByRole('alert')).toHaveText('没有可选项目，请先创建项目或调整筛选范围')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toBeHidden()
})

test('calendar all-day creation persists separately from a midnight deadline', async ({ mainPage: page }) => {
  await createTestProject(page)
  await seed(page, [['仅零点截止', null, stamp(0, '00:00')]])
  await openCalendar(page)
  await page.locator('.calendar-all-add').click()
  const dialog = page.getByRole('dialog', { name: '添加日历卡片' })
  await expect(dialog.getByLabel('全天')).toBeChecked()
  await dialog.getByPlaceholder('输入卡片标题').fill('全天安排')
  await dialog.getByRole('combobox').first().selectOption({ label: '测试项目' })
  await dialog.getByRole('button', { name: '确认添加' }).click()
  const strip = page.locator('.calendar-all-day')
  await expect(strip).toContainText('全天安排')
  await page.reload()
  await openCalendar(page, '本周')
  await expect(strip).toContainText('全天安排')
  await expect(page.locator('.calendar-time-columns')).not.toContainText('全天安排')
  await expect(page.locator('.calendar-time-columns')).toContainText('仅零点截止')
  await strip.getByText('全天安排').click()
  await expect(page.locator('.calendar-card-detail-popover')).toBeVisible()
})

test('calendar display persists work hours and visible weekdays, shortcuts navigate without changing tasks', async ({ mainPage: page }) => {
  await openCalendar(page, '本周')
  await page.getByRole('button', { name: '日历显示设置' }).click()
  const display = page.locator('#calendar-display')
  await display.getByRole('combobox').selectOption('1')
  await display.getByLabel('工作开始时间').fill('08:30')
  await display.getByLabel('工作结束时间').fill('08:00')
  await expect(display.getByRole('alert')).toBeVisible()
  await display.getByLabel('工作结束时间').fill('17:00')
  await display.getByLabel('周视图和月视图隐藏周末').check()
  await page.keyboard.press('Escape')
  const columns = page.locator('.calendar-time-column')
  await expect(columns).toHaveCount(5)
  await expect(page.locator('.calendar-time-header > div').first()).toContainText('周一')
  await expect(page.locator('.calendar-off-hours').first()).toHaveCSS('--work-start', '680px')
  const before = await columns.first().getAttribute('data-plan-day')
  await page.keyboard.press('Alt+ArrowRight')
  await expect(columns.first()).not.toHaveAttribute('data-plan-day', before!)
  await page.keyboard.press('Alt+ArrowLeft')
  await expect(columns.first()).toHaveAttribute('data-plan-day', before!)
  await page.keyboard.press('Alt+3')
  await expect(page.locator('.calendar-day')).toHaveCount(30)
  await page.reload()
  await openCalendar(page, '本周')
  await expect(columns).toHaveCount(5)
  await expect(page.locator('.calendar-off-hours').first()).toHaveCSS('--work-end', '1360px')
  await page.keyboard.press('Alt+1')
  await expect(columns).toHaveCount(1)
  await page.keyboard.press('Alt+ArrowRight')
  await page.keyboard.press('Alt+t')
  await expect(page.locator('.calendar-current-time')).toBeInViewport()
})

test('calendar month prioritizes important tasks and groups overflow by time', async ({ mainPage: page }) => {
  const timestamp = new Date().toISOString()
  await page.evaluate(cards => window.api.createCards(cards), Array.from({ length: 10 }, (_, index) =>
    cardFixture({ id: 'month-rank-' + index, boardId: '__yishankanban_inbox__', title: '日历排序' + index,
      flagged: index === 9, availableAt: stamp(0, String(index + 9).padStart(2, '0') + ':00'), dueAt: null,
      createdAt: timestamp, updatedAt: timestamp })))
  await page.reload()
  await openCalendar(page, '本月')
  const cell = page.locator('.calendar-day.today')
  await expect(cell.locator('.calendar-event').first()).toContainText('日历排序9')
  await cell.locator('.calendar-month-overflow-count').click()
  await expect(page.locator('.calendar-period')).toHaveText(['上午', '下午', '晚上'])
  await expect(page.locator('.calendar-overlap-list-popover .schedule-agenda-row')).toHaveCount(10)
})

test('calendar display uses the active dark palette and keeps narrow week columns aligned', async ({ mainPage: page }) => {
  await page.evaluate(async () => {
    const { themeSettings } = await window.api.loadBoards()
    await window.api.patchAppSetting('theme_settings', {
      ...themeSettings, activeThemeId: 'custom',
      customDraft: { ...themeSettings.customDraft, color: '#a5a1f5', appearance: { mode: 'dark', adjustments: {} } }
    })
  })
  await page.reload()
  await page.setViewportSize({ width: 960, height: 720 })
  await openCalendar(page, '本周')
  await page.getByRole('button', { name: '待排期', exact: true }).click()
  await page.locator('.calendar-time-scroll').evaluate(el => { el.scrollLeft = el.scrollWidth })
  await expect.poll(() => page.evaluate(() => {
    const x = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().x
    return Math.abs(x('.calendar-all-day-cell') - x('.calendar-time-column')) + Math.abs(x('.calendar-time-header > div') - x('.calendar-time-column'))
  })).toBeLessThan(2)
  await page.getByRole('button', { name: '日历显示设置' }).click()
  await expect(page.locator('#calendar-display')).toBeVisible()
  await expect(page.locator('.calendar-time-axis')).toBeInViewport()
  await expect(page.locator('.calendar-time-zone')).toBeInViewport()
  await expect(page.locator('.calendar-all-day > span')).toBeInViewport()
  await expect.poll(() => page.locator('#calendar-display').evaluate(panel => {
    const rgb = getComputedStyle(panel).backgroundColor.match(/\d+/g)?.map(Number)
    return rgb && rgb.slice(0, 3).every(value => value < 130)
  })).toBe(true)
  await expect(page.locator('#calendar-display')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
})

test('calendar breaks repeated cursor loops with retry instead of querying continuously', async ({ mainPage: page, electronApp }) => {
  await electronApp.evaluate(({ ipcMain }, task) => {
    ipcMain.removeHandler('global-cards:load-calendar')
    ipcMain.handle('global-cards:load-calendar', () =>
      ({ cards: [task], boards: [], nextCursor: { time: task.updatedAt, id: task.id }, total: 2 }))
  }, cardFixture({ id: 'loop', boardId: '__yishankanban_inbox__', availableAt: stamp(0, '10:00') }))
  await openCalendar(page)
  await expect(page.locator('.calendar-load-error')).toBeVisible()
  await electronApp.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('global-cards:load-calendar')
    ipcMain.handle('global-cards:load-calendar', () => ({ cards: [], boards: [], nextCursor: null, total: 0 }))
  })
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.locator('.calendar-load-error')).toHaveCount(0)
})

test('calendar does not let a delayed previous day replace the new range', async ({ mainPage: page, electronApp }) => {
  const cards = ['迟到旧任务', '切换后任务'].map((title, n) => cardFixture({
    id: 'delay-' + n, boardId: '__yishankanban_inbox__', title, availableAt: stamp(n, '11:00')
  }))
  await electronApp.evaluate(({ ipcMain }, rows) => {
    ipcMain.removeHandler('global-cards:load-calendar')
    ipcMain.handle('global-cards:load-calendar', async (_, query) => {
      const visible = rows.filter(c => Date.parse(c.availableAt!) >= Date.parse(query.rangeStart) && Date.parse(c.availableAt!) <= Date.parse(query.rangeEnd))
      if (visible.includes(rows[0])) await new Promise(r => setTimeout(r, 900))
      return { cards: visible, boards: [], total: visible.length, nextCursor: null }
    })
  }, cards)
  await openCalendar(page)
  await page.getByRole('button', { name: '后一天' }).click()
  await expect(page.locator('.calendar-event')).toContainText('切换后任务')
  await page.waitForTimeout(1100)
  await expect(page.locator('.calendar-event')).toHaveCount(1)
  await expect(page.locator('.calendar-event')).toContainText('切换后任务')
})

test('calendar previews all slots on a future minute rule day without changing the rule', async ({ mainPage: page }) => {
  await page.evaluate(rule => window.api.createCards([rule]), cardFixture({ id: 'preview-rule', title: '每分钟预览',
    boardId: '__yishankanban_inbox__', cardType: 'recurrence_rule', isDirectory: true, repeatEnabled: true,
    repeatStart: stamp(1, '00:00'), repeatUnit: 'minute', repeatInterval: 1 }))
  await page.reload()
  await openCalendar(page, '本月')
  await expect(page.locator('.calendar-preview-limit:not([role=status])')).toBeVisible()
  await page.locator('.calendar-day[data-plan-day="' + stamp(1, '').slice(0,10) + '"] .calendar-preview-date').click()
  await expect.poll(() => page.evaluate(() => document.querySelectorAll('.calendar-time-event').length +
    Array.from(document.querySelectorAll('.calendar-time-overlap-count')).reduce((n, el) => n + Number(el.textContent?.match(/\d+/)?.[0]), 0))).toBe(
    (Date.parse(stamp(2, '00:00')) - Date.parse(stamp(1, '00:00'))) / 60000)
  await expect(page.locator('.calendar-event.virtual').first()).toContainText('每分钟预览')
})

test('calendar preplaces in the all-day strip and refuses a misleading cross-midnight target', async ({ mainPage: page }) => {
  await seed(page, [['投放检查', stamp(0, '20:00'), stamp(0, '22:00')]])
  await openCalendar(page)
  const item = page.locator('.calendar-time-event').filter({ hasText: '投放检查' })
  await item.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const scroll = page.locator('.calendar-time-scroll')
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight })
  const col = (await page.locator('.calendar-time-column').boundingBox())!
  await item.hover()
  await page.mouse.down()
  await page.mouse.move(col.x + 130, col.y + 23 * 80 + 5)
  await expect(page.locator('body')).toHaveClass(/calendar-invalid-drop/)
  await page.mouse.up()
  await expect(item).toContainText('20:00')
  await item.hover()
  await page.mouse.down()
  await page.locator('.calendar-all-day-cell').hover()
  await expect(page.locator('.calendar-all-day-cell .calendar-drop-preview')).toContainText('投放检查')
  await page.mouse.up()
  await expect.poll(async () => page.evaluate(async () => (await window.api.loadCardEntities(['calendar-test-0']))[0].dueAt))
    .toBe(stamp(0, '23:59:59.999'))
  await expect(page.locator('.calendar-all-day .calendar-event')).toContainText('投放检查')
  await expect(item).toHaveCount(0)
})

test('calendar open overflow follows late pages for the same date', async ({ mainPage: page, electronApp }) => {
  const rows = Array.from({ length: 14 }, (_, i) => cardFixture({
    id: 'slow-' + i, boardId: '__yishankanban_inbox__', title: '慢页' + i, availableAt: stamp(0, '10:00')
  }))
  await electronApp.evaluate(({ ipcMain }, rows) => {
    ipcMain.removeHandler('global-cards:load-calendar')
    ipcMain.handle('global-cards:load-calendar', async (_, query, cursor) => {
      if (cursor) await new Promise(resolve => setTimeout(resolve, 1400))
      return { cards: cursor ? rows.slice(10) : rows.slice(0, 10), boards: [], total: 14,
        nextCursor: cursor ? null : { time: rows[9].updatedAt, id: rows[9].id } }
    })
  }, rows)
  await openCalendar(page, '本月')
  await page.locator('.calendar-day.today .calendar-month-overflow-count').click()
  const popover = page.locator('.calendar-overlap-list-popover')
  await expect(popover.locator('header').first()).toContainText('10 项')
  await expect(popover.locator('header').first()).toContainText('14 项')
  await expect.poll(() => popover.evaluate(el => {
    el.scrollTop = el.scrollHeight
    return el.querySelectorAll('.schedule-agenda-row').length
  })).toBe(14)
})

test('week reload restores hidden repeats and shows ordinary tasks immediately', async ({ mainPage: page }) => {
  await seed(page, [['本周普通任务', stamp(0, '10:00'), null]])
  await openCalendar(page, '本周')
  const toggle = page.locator('.merge-repeats-button:visible')
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  const task = page.locator('.calendar-time-event').filter({ hasText: '本周普通任务' })
  await expect(task).toBeVisible()
  const start = Date.now()
  await page.reload()
  await expect(task).toBeVisible()
  console.log('week reload to ordinary task ms', Date.now() - start)
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '本周' })).toHaveClass(/selected|active/)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(task).toBeVisible()
})

test('calendar reload with a strict older kernel still shows ordinary tasks', async ({ mainPage: page, electronApp }) => {
  const rows = ['普通日历任务', '重复日历任务'].map((title, n) => cardFixture({
    id: 'old-kernel-' + n, boardId: '__yishankanban_inbox__', title, availableAt: stamp(0, n ? '14:00' : '10:00'), repeatInstance: n === 1
  }))
  await electronApp.evaluate(({ ipcMain }, cards) => {
    ipcMain.removeHandler('global-cards:load-calendar')
    ipcMain.handle('global-cards:load-calendar', (_, query) => {
      if ('excludeRepeats' in query) throw new Error('The request information is invalid.')
      return { cards, boards: [], total: cards.length, nextCursor: null }
    })
  }, rows)
  await openCalendar(page, '本月')
  const toggle = page.locator('.merge-repeats-button:visible')
  const ordinary = page.locator('.calendar-event').filter({ hasText: '普通日历任务' })
  const repeating = page.locator('.calendar-event').filter({ hasText: '重复日历任务' })
  await expect(repeating).toBeVisible()
  await toggle.click()
  await expect(ordinary).toBeVisible()
  await expect(repeating).toHaveCount(0)
  await page.reload()
  await expect(ordinary).toBeVisible()
  await expect(repeating).toHaveCount(0)
  await toggle.click()
  await expect(repeating).toBeVisible()
})

test('week calendar resumes the failed cursor on smaller pages after a temporary read failure', async ({ mainPage: page, electronApp }) => {
  const cards = ['月历首项', '月历中项', '月历末项'].map((title, index) => cardFixture({
    id: 'month-recover-' + index, boardId: '__yishankanban_inbox__', title, availableAt: stamp(0, (10 + index) + ':00')
  }))
  await electronApp.evaluate(({ ipcMain }, rows) => {
    ipcMain.removeHandler('global-cards:load-calendar')
    let interrupted = false
    ipcMain.handle('global-cards:load-calendar', (_, query, cursor, limit) => {
      const index = cursor ? rows.findIndex(card => card.id === cursor.id) + 1 : 0
      if (limit > 120) throw new Error('The request information is invalid.')
      if (index === 1 && !interrupted) {
        interrupted = true
        throw new Error('Calendar temporarily unavailable. Please retry.')
      }
      const task = rows[index]
      return { cards: [task], boards: [], total: rows.length,
        nextCursor: index < rows.length - 1 ? { time: task.updatedAt, id: task.id } : null }
    })
  }, cards)
  await openCalendar(page, '本周')
  const today = page.locator('.calendar-time-column.today')
  for (const card of cards) await expect(today.getByText(card.title, { exact: true })).toHaveCount(1)
  await expect(page.locator('.calendar-load-error')).toHaveCount(0)
})

test('calendar fetches only the opened slot after showing bounded previews', async ({ mainPage: page, electronApp }) => {
  const day = stamp(0, '').slice(0, 10)
  const rows = Array.from({ length: 40 }, (_, i) => cardFixture({
    id: 'lazy-' + String(i).padStart(2, '0'), boardId: '__yishankanban_inbox__', title: '窗口任务' + i, availableAt: stamp(0, '10:00')
  }))
  await electronApp.evaluate(({ ipcMain }, { day, rows }) => {
    ipcMain.removeHandler('global-cards:load-calendar')
    const reads: string[] = []
    Object.assign(globalThis, { calendarDetailReads: reads })
    ipcMain.handle('global-cards:load-calendar', (_, query) => {
      const slot = query.slotMode === 'month' ? day : day + '/20'
      if (query.detailSlot) reads.push(query.detailSlot)
      return { cards: query.detailSlot === slot ? rows : rows.slice(0, query.slotLimit), boards: [],
        total: rows.length, calendarSlotCounts: { [slot]: rows.length }, nextCursor: null }
    })
  }, { day, rows })
  const reads = () => electronApp.evaluate(() => (globalThis as typeof globalThis & { calendarDetailReads: string[] }).calendarDetailReads)
  await openCalendar(page, '本月')
  const cell = page.locator('.calendar-day.today')
  await expect(cell.locator('.calendar-event')).toHaveCount(3)
  expect(await cell.locator('.calendar-events').evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true)
  await expect(cell.locator('.calendar-month-overflow-count')).toContainText('+37')
  expect(await reads()).toEqual([])
  await cell.locator('.calendar-month-overflow-count').click()
  const popup = page.locator('.calendar-overlap-list-popover')
  await expect(popup.locator('header')).toContainText('40')
  await expect.poll(reads).toEqual([day])
  await page.keyboard.press('Escape')
  for (const view of ['本周', '今天']) {
    await page.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: view }).click()
    const column = page.locator('.calendar-time-column.today')
    const overflow = column.locator('.calendar-time-overlap-count')
    await expect(overflow).toBeVisible()
    const hidden = Number((await overflow.innerText()).match(/\d+/)?.[0])
    expect(hidden + await column.locator('.calendar-time-event').count()).toBe(40)
    await overflow.click()
    await expect(popup.locator('header')).toContainText(String(hidden))
    await expect(popup.locator('.schedule-agenda-row').first()).toBeVisible()
    await page.keyboard.press('Escape')
  }
  expect(await reads()).toEqual([day, day + '/20', day + '/20'])
})

test('calendar overflow recounts when a late task fits a freed lane', async ({ mainPage: page, electronApp }) => {
  const day = stamp(0, '').slice(0, 10)
  const make = (minute: string, id: string) => cardFixture({
    id, boardId: '__yishankanban_inbox__', title: id, availableAt: stamp(0, '04:' + minute), dueAt: null
  })
  const first = Array.from({ length: 32 }, (_, i) => make('30', 'first-' + i))
  const rest = ['38', '41', '43', '59'].map(m => make(m, 'late-' + m))
  await electronApp.evaluate(({ ipcMain }, { day, first, rest }) => {
    ipcMain.removeHandler('global-cards:load-calendar')
    ipcMain.handle('global-cards:load-calendar', (_, query) => {
      const preview = first.slice(0, query.slotLimit)
      const total = preview.length + rest.length
      return { cards: query.detailSlot ? preview.concat(rest) : preview, boards: [], total,
        calendarSlotCounts: { [day + '/9']: total }, nextCursor: null }
    })
  }, { day, first, rest })
  await openCalendar(page, '本周')
  const column = page.locator('.calendar-time-column.today')
  await column.locator('.calendar-time-overlap-count').click()
  const popup = page.locator('.calendar-overlap-list-popover')
  await expect(popup.locator('.schedule-agenda-row')).toHaveCount(3)
  await expect(popup.locator('header')).toContainText('共 3 项')
  await expect(column.locator('.calendar-time-event').filter({ hasText: 'late-59' })).toHaveCount(1)
})

test('calendar backlog searches beyond the first page and filters independently by project', async ({ mainPage: page }) => {
  await page.getByRole('button', { name: '添加项目' }).click()
  const input = page.getByRole('textbox', { name: '项目名称' })
  await input.fill('待排期测试项目')
  await input.press('Enter')
  await expect(page.locator('.project-tab', { hasText: '待排期测试项目' })).toBeVisible()
  const project = await page.evaluate(async () => (await window.api.loadBoards()).projects.find(p => p.title === '待排期测试项目')!.id)
  const rows = Array.from({ length: 68 }, (_, i) => cardFixture({
    id: 'backlog-query-' + i, boardId: i === 67 ? '__yishankanban_project_inbox__:' + project : '__yishankanban_inbox__',
    title: i === 66 ? '收件箱 Alpha%_ 测试' : i === 67 ? '正文匹配' : '其他待排期' + i,
    content: i === 67 ? '关键字 ALPHA%_' : '', availableAt: null, dueAt: null,
    updatedAt: new Date(Date.now() - i * 60000).toISOString()
  }))
  await page.evaluate(cards => window.api.createCards(cards), rows)
  await page.reload()
  await openCalendar(page)
  await page.getByRole('button', { name: '待排期', exact: true }).click()
  const panel = page.locator('.calendar-backlog')
  const items = panel.locator('.calendar-backlog-item')
  const search = panel.getByRole('searchbox')
  await expect(items).toHaveCount(60)
  await search.fill('alpha%_')
  await expect(items).toHaveCount(2)
  await panel.getByRole('button', { name: '项目筛选' }).click()
  const menu = page.locator('.tag-project-filter-popover')
  await menu.getByLabel('待排期测试项目').check()
  await expect(items).toHaveCount(1)
  await expect(items).toContainText('正文匹配')
  await expect(page.locator('.calendar-toolbar .tag-project-filter-button')).toHaveAttribute('aria-pressed', 'false')
  await menu.getByLabel('系统收件箱').check()
  await expect(items).toHaveCount(2)
  await menu.getByRole('button', { name: '全部取消' }).click()
  await search.fill('没有对应任务')
  await expect(items).toHaveCount(0)
  await search.clear()
  await expect(items).toHaveCount(60)
})

test('calendar drag, undo, redo and reload keep relative and fixed reminders consistent', async ({ mainPage: page }) => {
  await seed(page, [['改期提醒核对', stamp(1, '09:00'), stamp(1, '10:00')]])
  const iso = (time: string) => new Date(stamp(1, time)).toISOString()
  await page.evaluate(at => window.api.saveCardReminderSettings('calendar-test-0', [
    { anchor: 'start', offsetMinutes: 10 }, { anchor: 'due', offsetMinutes: 15 },
    { anchor: 'at', offsetMinutes: 0, at }
  ]), iso('15:00'))
  const check = (start: string, due: string) => expect.poll(() => page.evaluate(async () =>
    (await window.api.loadUpcomingReminders()).items.filter(r => r.cardId === 'calendar-test-0')
      .map(r => [r.anchor, r.triggerAt])
  )).toEqual([['start', iso(start)], ['due', iso(due)], ['at', iso('15:00')]])
  await openCalendar(page)
  await page.keyboard.press('Alt+ArrowRight')
  const row = page.locator('.calendar-event').filter({ hasText: '改期提醒核对' })
  await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await check('08:50', '09:45')
  await row.hover()
  const box = (await row.boundingBox())!
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 55, { steps: 8 })
  await expect(page.locator('.calendar-drop-preview')).toContainText('10:00')
  await page.mouse.up()
  await check('09:50', '10:45')
  await page.keyboard.press('ControlOrMeta+z')
  await check('08:50', '09:45')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await check('09:50', '10:45')
  await page.reload()
  await check('09:50', '10:45')
})
