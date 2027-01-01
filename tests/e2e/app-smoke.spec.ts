import { projectInboxBoardId } from '../../src/shared/constants/specialIds'
import { test, expect, createTestProject } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'

test.use({ freeEdition: false })

test('desktop runtime exposes the product name instead of Electron', async ({ electronApp }) => {
  const identity = await electronApp.evaluate(({ app }) => ({ name: app.getName(), processTitle: process.title }))
  const expected = process.platform === 'darwin' ? '移山看板（测试版）' : '移山看板'
  expect(identity.name).toBe(expected)
  // Windows reports the image path for process.title in a development launch.
  if (process.platform === 'darwin') expect(identity.processTitle).toBe(expected)
})

test('starts in an isolated workspace and survives a renderer reload', async ({ mainPage }) => {
  await expect(mainPage.locator('.app-shell')).toBeVisible()
  await expect(mainPage.getByRole('button', { name: '添加项目' })).toBeVisible()

  await mainPage.reload()

  await expect(mainPage.locator('.app-shell')).toBeVisible()
  await expect(mainPage.getByText('移山看板渲染时出现错误')).toHaveCount(0)
})

test('project creation only saves a confirmed nonblank name', async ({ mainPage: page }) => {
  const add = page.getByRole('button', { name: '添加项目' })
  const dialog = page.getByRole('dialog', { name: '添加项目' })
  const name = dialog.getByRole('textbox', { name: '项目名称' })
  const confirm = dialog.getByRole('button', { name: '确认' })
  const count = () => page.evaluate(async () => (await window.api.loadWorkspaceSummary()).projectCount)
  await add.click()
  await expect(name).toBeFocused()
  await name.fill('   ')
  await expect(confirm).toBeDisabled()
  await name.press('Enter')
  await expect(dialog).toBeVisible()
  await name.fill('取消项目')
  await dialog.getByRole('button', { name: '取消' }).click()
  await add.click()
  await expect(name).toHaveValue('')
  await name.fill('退出项目')
  await name.press('Escape')
  await expect(dialog).toBeHidden()
  expect(await count()).toBe(0)
  await add.click()
  await name.fill('  正式项目  ')
  await confirm.click()
  await expect(page.locator('.project-tab.active')).toContainText('正式项目')
  await expect.poll(count).toBe(1)
})

test('new project title is immediately visible and persists after reload', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const titleInput = mainPage.getByRole('textbox', { name: '项目名称' })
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

test('task kanban title offers inline rename and menu only moves via explicit confirmation', async ({ mainPage }) => {
  await createTestProject(mainPage)
  await mainPage.getByRole('button', { name: /添加看板/ }).click()
  const input = mainPage.getByRole('textbox', { name: '重命名看板' })
  await input.fill('标题测试')
  await input.press('Enter')
  const title = mainPage.locator('button.board-title', { hasText: '标题测试' })
  await title.hover()
  await expect(mainPage.getByRole('tooltip')).toContainText('点击编辑')
  await title.click()
  await expect(input).toHaveValue('标题测试')
  await input.press('Enter')
  await mainPage.getByRole('button', { name: '看板管理' }).first().click()
  const menu = mainPage.locator('.kanban-actions')
  await expect(menu.getByText('移动到项目')).toBeVisible()
  await expect(menu.getByText(/重命名看板|执行方式|归属项目/)).toHaveCount(0)
  await expect(menu.locator('select')).toHaveCount(0)
  await menu.getByText('移动到项目').click()
  await expect(menu.locator('select')).toBeVisible()
  await expect(menu.getByRole('button', { name: '移动', exact: true })).toBeVisible()
})

test('kanban execution mode icon switches directly between parallel and sequential', async ({ mainPage }) => {
  await createTestProject(mainPage)
  await mainPage.getByRole('button', { name: /添加看板/ }).click()

  const mode = mainPage.getByRole('button', { name: '切换为顺序执行' })
  await expect(mode).toBeVisible()
  await mode.click()
  await expect(mainPage.getByRole('button', { name: '切换为并行执行' })).toBeVisible()
  await mainPage.getByRole('button', { name: '切换为并行执行' }).click()
  await expect(mainPage.getByRole('button', { name: '切换为顺序执行' })).toBeVisible()
})

for (const scope of ['ordinary', 'locked', 'focused']) test(`calendar week keeps the created card in its visible time slot after reload (${scope})`, async ({ mainPage }) => {
  if (scope !== 'focused') await createTestProject(mainPage)
  if (scope === 'focused') {
    await mainPage.getByRole('button', { name: '添加项目' }).click()
    const title = mainPage.getByRole('textbox', { name: '项目名称' })
    await title.fill('聚焦日历')
    await title.press('Enter')
    await mainPage.evaluate(async () => {
      const project = (await window.api.loadBoards()).projects.find(item => item.title === '聚焦日历')!
      await window.api.patchPageFilterSettings({ projectFocusEnabled: true, projectFocusIds: [project.id] })
    })
    await mainPage.reload()
  }
  if (scope === 'locked') {
    await mainPage.evaluate(async () => {
      await window.api.setupProjectPrivacy('calendar-fixture', [
        { questionId: 'first_school', answer: 'school' },
        { questionId: 'first_pet', answer: 'rabbit' }
      ])
      await window.api.lockProjectPrivacy()
    })
    await mainPage.reload()
  }
  await mainPage.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '本周' }).click()
  const column = mainPage.locator('.view-week .calendar-time-column').nth(5)
  const event = column.getByText('日历持久化回归测试')
  const slot = column.locator('.calendar-grid-add-slots button').nth(new Date().getHours() < 12 ? 44 : 2)
  await expect(slot).toBeVisible()
  await slot.click()
  const dialog = mainPage.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('日历持久化回归测试')
  await expect(dialog.getByRole('combobox').first()).toHaveValue('')
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(dialog.page().getByRole('alert')).toHaveText('请选择项目')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox').first().selectOption({ label: scope === 'focused' ? '聚焦日历' : '测试项目' })
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(event).toBeVisible()
  await expect(event).toBeInViewport()

  await mainPage.reload()
  await mainPage.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  await expect(event).toBeVisible()
  await expect(event).toBeInViewport()
})

for (const tomorrow of [false, true]) test(`calendar-created card remains after a renderer reload (${tomorrow ? 'tomorrow' : 'today'})`, async ({ mainPage }) => {
  await createTestProject(mainPage)
  await mainPage.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  if (tomorrow) await mainPage.getByRole('button', { name: '后一天' }).click()
  const slot = mainPage.locator('.calendar-grid-add-slots button').first()
  await expect(slot).toBeVisible()
  await slot.click()
  const dialog = mainPage.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('日历持久化回归测试')
  await expect(dialog.getByRole('combobox').first()).toHaveValue('')
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(dialog.page().getByRole('alert')).toHaveText('请选择项目')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox').first().selectOption({ label: '测试项目' })
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(mainPage.getByText('日历持久化回归测试')).toBeVisible()

  await mainPage.reload()
  await mainPage.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  if (!tomorrow) await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await expect(mainPage.getByText('日历持久化回归测试')).toBeVisible()
})

test('calendar creation temporarily reveals a task without changing filters or importance', async ({ mainPage }) => {
  await createTestProject(mainPage)
  await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    await window.api.patchPageFilterSettings({
      calendarFilter: { ...state.pageFilterSettings.calendarFilter, waiting: false, in_progress: false },
      calendarFlaggedOnly: true
    })
  })
  await mainPage.reload()
  await mainPage.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await mainPage.locator('.calendar-grid-add-slots button').first().click()
  const dialog = mainPage.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('日历筛选创建回归测试')
  await expect(dialog.getByRole('combobox').first()).toHaveValue('')
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(dialog.page().getByRole('alert')).toHaveText('请选择项目')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox').first().selectOption({ label: '测试项目' })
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
  })).toEqual({ flagged: false, waiting: false, inProgress: false })

  // Keep the assertion beyond the old-query handoff window. Previously the
  // optimistic row was released after the narrow read, then an older range
  // query could overwrite the list and make the card disappear.
  await mainPage.waitForTimeout(2_000)
  await expect(mainPage.getByText('日历筛选创建回归测试')).toBeVisible()
  await mainPage.reload()
  await mainPage.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await expect(mainPage.getByText('日历筛选创建回归测试')).toHaveCount(0)
})

test('calendar range card remains visible after reload beside dense point events', async ({ mainPage }) => {
  await createTestProject(mainPage)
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
  await mainPage.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await mainPage.locator('.calendar-grid-add-slots button').first().click()
  const dialog = mainPage.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('日历区间刷新回归测试')
  await expect(dialog.getByRole('combobox').first()).toHaveValue('')
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(dialog.page().getByRole('alert')).toHaveText('请选择项目')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox').first().selectOption({ label: '测试项目' })
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(mainPage.getByText('日历区间刷新回归测试')).toBeVisible()

  await mainPage.reload()
  await mainPage.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await expect(mainPage.getByText('日历区间刷新回归测试')).toBeVisible()
})

test('project-filtered calendar creation waits for and persists to the project inbox', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const titleInput = mainPage.getByRole('textbox', { name: '项目名称' })
  await titleInput.fill('日历目标项目')
  await titleInput.press('Enter')
  await mainPage.reload()
  await expect(mainPage.locator('.project-tab', { hasText: '日历目标项目' })).toBeVisible()

  await mainPage.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await mainPage.getByRole('button', { name: '项目筛选' }).click()
  await mainPage.getByLabel('日历目标项目').check()

  await mainPage.locator('.calendar-grid-add-slots button').first().click()
  const dialog = mainPage.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('   ')
  await expect(dialog.getByRole('combobox').first()).toHaveValue('')
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(dialog.page().getByRole('alert')).toHaveText('请选择项目')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox').first().selectOption({ label: '日历目标项目' })
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(mainPage.getByRole('alert')).toHaveText('请输入卡片标题')
  await dialog.getByPlaceholder('输入卡片标题').fill('项目日历持久化回归测试')
  const submit = dialog.getByRole('button', { name: '确认添加' })
  await expect(submit).toBeEnabled()
  await submit.click()
  await expect(mainPage.getByText('项目日历持久化回归测试')).toBeVisible()

  await mainPage.reload()
  await mainPage.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  await mainPage.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '今天' }).click()
  await expect(mainPage.getByText('项目日历持久化回归测试')).toBeVisible()
})

test('calendar requires a destination within multiple selected projects and preserves the filter', async ({ mainPage: page }) => {
  const names = ['日历甲', '日历乙', '日历丙']
  for (const name of names) {
    await page.getByRole('button', { name: '添加项目' }).click()
    const title = page.getByRole('textbox', { name: '项目名称' })
    await title.fill(name)
    await title.press('Enter')
    await expect(page.locator('.project-tab', { hasText: name })).toBeVisible()
  }
  const ids = await page.evaluate(async names => {
    const state = await window.api.loadBoards()
    const ids = names.map(name => state.projects.find(project => project.title === name)!.id)
    await window.api.patchPageFilterSettings({ calendarProjectIds: ids })
    return ids
  }, names.slice(0, 2))
  await page.reload()
  await page.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await page.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  await page.getByRole('navigation', { name: '日历范围' }).getByRole('button', { name: '本周' }).click()
  await page.locator('.view-week .calendar-grid-add-slots button').first().click()
  const dialog = page.getByRole('dialog', { name: '添加日历卡片' })
  const project = dialog.getByRole('combobox').first()
  const kanban = dialog.getByRole('combobox').last()
  const submit = dialog.getByRole('button', { name: '确认添加' })
  await dialog.getByPlaceholder('输入卡片标题').fill('多项目日历测试')
  await expect(project).toHaveValue('')
  await expect(project.locator('option')).toHaveCount(3)
  await expect(project.locator('option:enabled')).toHaveCount(2)
  await expect(kanban).toBeDisabled()
  await submit.click()
  await expect(page.getByRole('alert')).toHaveText('请选择项目')
  for (const id of ids) {
    await project.selectOption(id)
    await expect(kanban).toHaveValue(projectInboxBoardId(id))
    await expect(submit).toBeEnabled()
  }
  await submit.click()
  await expect(page.getByText('多项目日历测试')).toBeVisible()
  await page.reload()
  await page.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await page.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  await expect(page.getByText('多项目日历测试')).toBeInViewport()
  const saved = await page.evaluate(async () => (await window.api.loadBoards()).pageFilterSettings.calendarProjectIds)
  expect(saved.sort()).toEqual(ids.sort())
})

test('calendar summaries keep title and time on separate lines in all views', async ({ mainPage: page }) => {
  await createTestProject(page)
  await page.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await page.locator('.schedule-tabs').getByRole('button', { name: '日历', exact: true }).click()
  const range = page.getByRole('navigation', { name: '日历范围' })
  await range.getByRole('button', { name: '本周' }).click()
  const column = page.locator('.calendar-time-column.today')
  await column.locator('.calendar-grid-add-slots button').nth(20).click()
  const dialog = page.getByRole('dialog', { name: '添加日历卡片' })
  await dialog.getByPlaceholder('输入卡片标题').fill('产品设计评审')
  await expect(dialog.getByRole('combobox').first()).toHaveValue('')
  await dialog.getByRole('button', { name: '确认添加' }).click()
  await expect(dialog.page().getByRole('alert')).toHaveText('请选择项目')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox').first().selectOption({ label: '测试项目' })
  await dialog.getByRole('button', { name: '确认添加' }).click()
  for (const view of ['本周', '今天', '本月']) {
    if (view !== '本周') await range.getByRole('button', { name: view }).click()
    const card = page.locator('.calendar-event-summary').filter({ hasText: '产品设计评审' })
    await expect(card).toBeVisible()
    await page.mouse.move(0, 0)
    await card.evaluate(node => {
      node.style.transition = 'none'
      node.style.setProperty('--area-card', '#f4f8f6')
      node.style.setProperty('--board-surface', '#ffffff')
      node.style.setProperty('--card-over', '#e2ede9')
      node.style.setProperty('--calendar-source-color', '#5064ff')
    })
    const colors = () => card.evaluate(node => {
      const ctx = document.createElement('canvas').getContext('2d')!
      const rgb = (color: string) => {
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 1, 1)
        return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3)
      }
      return { base: rgb(getComputedStyle(node).backgroundColor), stripe: rgb(getComputedStyle(node, '::before').backgroundColor) }
    })
    const initial = await colors()
    expect(initial.base).toEqual([248, 250, 249])
    const border = await card.evaluate(node => getComputedStyle(node).boxShadow)
    await card.evaluate(node => node.style.setProperty('--calendar-source-color', '#ee6611'))
    const changed = await colors()
    expect(changed.base).toEqual(initial.base)
    expect(changed.stripe).not.toEqual(initial.stripe)
    expect(changed.stripe[2]).toBeGreaterThan(100)
    expect(changed.stripe[2]).toBeLessThan(120)
    await expect(card).toHaveCSS('box-shadow', border)
    await card.hover()
    await expect(card).toHaveCSS('background-color', 'rgb(226, 237, 233)')
    await card.scrollIntoViewIfNeeded()
    expect(await card.evaluate(node => {
      const title = node.querySelector('.calendar-event-title-text')!.getBoundingClientRect()
      const time = node.querySelector('.calendar-event-time')!.getBoundingClientRect()
      const label = node.querySelector('.calendar-event-title-text')!
      return label.scrollWidth <= label.clientWidth && time.width >= 60 && title.bottom <= time.top && time.bottom <= node.getBoundingClientRect().bottom + 1
    })).toBe(true)
  }
})

test('overdue ignores saved status filters and counts only active and waiting tasks', async ({ mainPage: page }) => {
  const base = { boardId: '__yishankanban_inbox__', dueAt: '2020-01-01T00:00:00.000Z' }
  await page.evaluate(async cards => {
    await window.api.createCards(cards)
    await window.api.patchPageFilterSettings({
      overdueFilter: { waiting: false, in_progress: false, staged: true, done: true, abandoned: true, deleted: false }
    })
  }, [
    cardFixture({ ...base, id: 'late-active', title: '到期进行中', flagged: true }),
    cardFixture({ ...base, id: 'late-parent-block', title: '暂停父任务', status: 'abandoned', executionStatus: 'paused', dueAt: null }),
    cardFixture({ ...base, id: 'late-waiting', title: '到期等待中', parentId: 'late-parent-block', flagged: false }),
    cardFixture({ ...base, id: 'late-staged', title: '到期暂存', status: 'staged', executionStatus: 'staged' }),
    cardFixture({ ...base, id: 'late-done', title: '到期已完成', status: 'done', executionStatus: 'done' }),
    cardFixture({ ...base, id: 'late-paused', title: '到期暂停', status: 'abandoned', executionStatus: 'paused' })
  ])
  await page.reload()
  await page.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await page.locator('.overdue-tab').click()
  const badge = page.locator('.overdue-tab em')
  const list = page.locator('.overdue-view')
  await expect(badge).toHaveText('2')
  await expect(list).toContainText('到期进行中')
  await expect(list).toContainText('到期等待中')
  await expect(list).not.toContainText(/到期暂存|到期已完成|到期暂停/)
  await expect(page.locator('.plan-filter-region .board-display-button')).toHaveCount(0)
  await page.getByRole('button', { name: '只显示重要的过期任务' }).click()
  await expect(badge).toHaveText('1')
  await expect(list).not.toContainText('到期等待中')
})

test('overdue parents show undated children and allow collapsing them', async ({ mainPage: page }) => {
  const boardId = '__yishankanban_inbox__'
  await page.evaluate(cards => window.api.createCards(cards), [
    cardFixture({ boardId, id: 'late-parent', title: '已过期父任务', dueAt: '2020-01-01T00:00:00.000Z' }),
    cardFixture({ boardId, id: 'no-date-child', parentId: 'late-parent', title: '无日期子任务' })
  ])
  await page.reload()
  await page.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await page.getByRole('button', { name: /^过期/ }).first().click()
  const list = page.locator('.overdue-view')
  const child = list.getByText('无日期子任务', { exact: true })
  await expect(child).toBeVisible()
  await list.getByLabel('折叠子卡片').click()
  await expect(child).toBeHidden()
  await list.getByLabel('展开子卡片').click()
  await expect(child).toBeVisible()
})

test('overdue badge shows the full total before and after loading another page', async ({ mainPage: page }) => {
  await page.evaluate(cards => window.api.createCards(cards), Array.from({ length: 75 }, (_, index) => cardFixture({
    boardId: '__yishankanban_inbox__', id: 'late-' + index, title: '分页任务' + index,
    dueAt: new Date(Date.UTC(2020, 0, 1, 0, index)).toISOString()
  })))
  await page.reload()
  await page.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
  await page.locator('.overdue-tab').click()
  const badge = page.locator('.overdue-tab em')
  const last = page.locator('.overdue-view').getByText('分页任务74', { exact: true })
  await expect(badge).toHaveText('75')
  await expect(last).toHaveCount(0)
  await expect.poll(async () => {
    await page.locator('.overdue-view .cards-load-more').evaluateAll(markers => markers.at(-1)?.scrollIntoView())
    return last.count()
  }).toBe(1)
  await expect(badge).toHaveText('75')
})

test('overdue keeps tasks on both sides of midnight across reloads', async ({ mainPage: page }) => {
  await page.evaluate(cards => window.api.createCards(cards), [
    '2020-01-01T23:59', '2020-01-02T00:00', '2020-01-02T23:59', '2020-01-03T00:00'
  ].map((dueAt, index) => cardFixture({ id: 'range-' + index, boardId: '__yishankanban_inbox__', title: '范围' + index, dueAt })))
  const open = async () => {
    await page.reload()
    await page.locator('.sidebar').getByRole('button', { name: '日历', exact: true }).click()
    await page.locator('.overdue-tab').click()
  }
  await open()
  const badge = page.locator('.overdue-tab em')
  const list = page.locator('.overdue-view')
  for (let pass = 0; pass < 2; pass++) {
    if (pass) await open()
    await expect(badge).toHaveText('4')
    await expect(page.locator('.plan-filter-region input[type=date]')).toHaveCount(0)
    for (let i = 0; i < 4; i++) await expect(list.getByText('范围' + i, { exact: true })).toBeVisible()
  }
})

test('window drag strip reaches the header without covering project controls', async ({ mainPage: page }) => {
  const strip = page.locator('.window-top-drag')
  await expect(strip).toHaveCSS('-webkit-app-region', 'drag')
  const bounds = await strip.boundingBox()
  const header = await page.locator('.page-top-region').boundingBox()
  expect(bounds?.y).toBe(0)
  expect(bounds?.height).toBe(header?.y)
  expect(bounds?.width).toBe(await page.evaluate(() => window.innerWidth))
  await expect(page.locator('button.project-add-inline')).toHaveCSS('-webkit-app-region', 'no-drag')
  await expect(page.locator('.global-search-trigger')).toHaveCSS('-webkit-app-region', 'no-drag')
})
