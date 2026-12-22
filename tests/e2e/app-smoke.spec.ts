import { test, expect } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'

test('macOS runtime exposes the product name instead of Electron', async ({ electronApp }) => {
  const identity = await electronApp.evaluate(({ app }) => ({ name: app.getName(), processTitle: process.title }))
  expect(identity).toEqual({ name: '移山看板', processTitle: '移山看板' })
})

test('starts in an isolated workspace and survives a renderer reload', async ({ mainPage }) => {
  await expect(mainPage.locator('.app-shell')).toBeVisible()
  await expect(mainPage.getByRole('button', { name: '添加项目' })).toBeVisible()

  await mainPage.reload()

  await expect(mainPage.locator('.app-shell')).toBeVisible()
  await expect(mainPage.getByText('移山看板渲染时出现错误')).toHaveCount(0)
})

test('new project title is immediately visible and persists after reload', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const titleInput = mainPage.getByRole('textbox', { name: '重命名项目' })
  await expect(titleInput).toBeFocused()
  await titleInput.fill('端到端测试项目')
  await titleInput.press('Enter')

  const projectTab = mainPage.locator('.project-tab', { hasText: '端到端测试项目' })
  await expect(projectTab).toBeVisible()
  await expect(projectTab).toHaveJSProperty('tagName', 'BUTTON')
  expect(await projectTab.evaluate((element) => (
    element.getAttribute('title') || (element as HTMLElement).dataset.hoverTooltipTitle || ''
  ))).toContain('1')
  await mainPage.reload()
  await expect(mainPage.locator('.project-tab', { hasText: '端到端测试项目' })).toBeVisible()
})

test('kanban execution mode icon switches directly between parallel and sequential', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  await mainPage.getByRole('button', { name: /添加看板/ }).click()

  const mode = mainPage.getByRole('button', { name: '切换为顺序执行' })
  await expect(mode).toBeVisible()
  await mode.click()
  await expect(mainPage.getByRole('button', { name: '切换为并行执行' })).toBeVisible()
  await mainPage.getByRole('button', { name: '切换为并行执行' }).click()
  await expect(mainPage.getByRole('button', { name: '切换为顺序执行' })).toBeVisible()
})

test('calendar week keeps the created card in its visible time slot after reload', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '本周' }).click()
  const column = mainPage.locator('.view-week .calendar-time-column').nth(5)
  const event = column.getByText('日历持久化回归测试')
  const slot = column.locator('.calendar-grid-add-slots button').nth(new Date().getHours() < 12 ? 44 : 2)
  await expect(slot).toBeVisible()
  await slot.click()
  const dialog = mainPage.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('日历持久化回归测试')
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(event).toBeVisible()
  await expect(event).toBeInViewport()

  await mainPage.reload()
  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  await expect(event).toBeVisible()
  await expect(event).toBeInViewport()
})

for (const tomorrow of [false, true]) test(`calendar-created card remains after a renderer reload (${tomorrow ? 'tomorrow' : 'today'})`, async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  if (tomorrow) await mainPage.getByRole('button', { name: '后一天' }).click()
  const slot = mainPage.locator('.calendar-grid-add-slots button').first()
  await expect(slot).toBeVisible()
  await slot.click()
  const dialog = mainPage.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('日历持久化回归测试')
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(mainPage.getByText('日历持久化回归测试')).toBeVisible()

  await mainPage.reload()
  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  if (!tomorrow) await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await expect(mainPage.getByText('日历持久化回归测试')).toBeVisible()
})

test('calendar creation stays visible when active filters would otherwise hide the new card', async ({ mainPage }) => {
  await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    await window.api.patchPageFilterSettings({
      calendarFilter: { ...state.pageFilterSettings.calendarFilter, waiting: false, in_progress: false },
      calendarFlaggedOnly: true
    })
  })
  await mainPage.reload()
  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await mainPage.locator('.calendar-grid-add-slots button').first().click()
  const dialog = mainPage.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('日历筛选创建回归测试')
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(mainPage.getByText('日历筛选创建回归测试')).toBeVisible()

  await expect.poll(async () => mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    const card = state.boards.flatMap((board) => board.cards).find((item) => item.title === '日历筛选创建回归测试')
    return {
      flagged: card?.flagged,
      waiting: state.pageFilterSettings.calendarFilter.waiting,
      inProgress: state.pageFilterSettings.calendarFilter.in_progress
    }
  })).toEqual({ flagged: true, waiting: true, inProgress: true })

  // Keep the assertion beyond the old-query handoff window. Previously the
  // optimistic row was released after the narrow read, then an older range
  // query could overwrite the list and make the card disappear.
  await mainPage.waitForTimeout(2_000)
  await expect(mainPage.getByText('日历筛选创建回归测试')).toBeVisible()
  await mainPage.reload()
  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await expect(mainPage.getByText('日历筛选创建回归测试')).toBeVisible()
})

test('calendar range card remains visible after reload beside dense point events', async ({ mainPage }) => {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const timestamp = new Date().toISOString()
  await mainPage.evaluate((cards) => window.api.createCards(cards), Array.from({ length: 5 }, (_, index) => cardFixture({
    id: `calendar-point-${index + 1}`,
    boardId: '__yishankanban_inbox__',
    title: `日历截止点 ${index + 1}`,
    availableAt: null,
    dueAt: new Date(start.getTime() + (31 + index) * 60_000).toISOString(),
    createdAt: timestamp,
    updatedAt: timestamp
  })))
  await mainPage.reload()
  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await mainPage.locator('.calendar-grid-add-slots button').first().click()
  const dialog = mainPage.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('日历区间刷新回归测试')
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(mainPage.getByText('日历区间刷新回归测试')).toBeVisible()

  await mainPage.reload()
  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await expect(mainPage.getByText('日历区间刷新回归测试')).toBeVisible()
})

test('project-filtered calendar creation waits for and persists to the project inbox', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const titleInput = mainPage.getByRole('textbox', { name: '重命名项目' })
  await titleInput.fill('日历目标项目')
  await titleInput.press('Enter')
  await mainPage.reload()
  await expect(mainPage.locator('.project-tab', { hasText: '日历目标项目' })).toBeVisible()

  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await mainPage.getByRole('button', { name: '项目筛选' }).click()
  await mainPage.getByLabel('日历目标项目').check()

  await mainPage.locator('.calendar-grid-add-slots button').first().click()
  const dialog = mainPage.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('项目日历持久化回归测试')
  const submit = dialog.getByRole('button', { name: '确认添加' })
  await expect(submit).toBeEnabled()
  await submit.click()
  await expect(mainPage.getByText('项目日历持久化回归测试')).toBeVisible()

  await mainPage.reload()
  await mainPage.getByRole('button', { name: '计划' }).click()
  await mainPage.getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await expect(mainPage.getByText('项目日历持久化回归测试')).toBeVisible()
})
