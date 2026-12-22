import { expect, test } from './fixtures'
import type { BoardCard, BoardState } from '../../src/shared/types'
import { cardFixture } from '../contracts/cardFixture'

test('Today displays project cards directly and persists inline edits', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  await createTask(mainPage, '卡片选中后 hover 按钮不能遮住这一段很长的标题文字')
  await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    const card = state.boards.flatMap((board) => board.cards).find((card) => card.title.startsWith('卡片选中后'))!
    const date = new Date()
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    await window.api.patchPageFilterSettings({ nowTodayDate: key, nowTodayCardIds: [card.id] })
  })
  await mainPage.reload()
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const card = mainPage.locator('.now-today-list > .card-item')
  await expect(card).toBeVisible()
  await expect(card.locator('.card-inline-display.title')).toBeVisible()
  await expect(card.locator('.status-check')).toBeVisible()
  for (const width of [420, 260, 210]) {
    await card.evaluate((element, width) => { element.style.width = `${width}px`; element.style.maxWidth = '100%' }, width)
    const before = await card.boundingBox()
    await card.hover()
    await expect(mainPage.locator('.today-card-preview')).toHaveCount(0)
    expect(await card.boundingBox()).toEqual(before)
    await expect(card.locator('.flag-button')).toBeVisible()
  }
  await card.locator('.flag-button').click()
  await expect(card.locator('.flag-button')).toHaveClass(/active/)
  await card.locator('.card-inline-display.title').click()
  await expect(card.locator('.card-inline-input.title')).toBeVisible()
  const input = card.locator('.card-inline-input.title')
  await input.fill('直接修改后的标题')
  await input.press('Enter')
  await expect(card.locator('.card-inline-display.title')).toHaveText('直接修改后的标题')
  await expect.poll(() => mainPage.evaluate(async () => (await window.api.loadBoards()).boards
    .some(board => board.cards.some(task => task.title === '直接修改后的标题' && task.flagged)))).toBe(true)
  await card.hover()
  await card.locator('.due-button').click({ timeout: 3000 })
  const menu = mainPage.locator('.card-time-popover')
  await menu.hover()
  await expect(card).toBeVisible()
  await card.hover()
  await card.locator('.due-button').click({ timeout: 3000 })
  await expect(menu).toHaveCount(0)
  await mainPage.mouse.move(0, 0)
  await expect(card).toBeVisible()
})

test('Today suggestion card omits task-start and project-location actions while its menu still toggles', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  await createTask(mainPage, '推荐菜单开关测试')
  await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    const card = state.boards.flatMap((board) => board.cards).find((item) => item.title === '推荐菜单开关测试')
    if (!card) throw new Error('Recommendation menu test card was not persisted')
    await window.api.patchCard(card.id, { flagged: true, dueAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() })
  })
  await mainPage.reload()
  await mainPage.locator('.nav-button[aria-label="今天"]').click()

  const suggestion = mainPage.locator('.now-card.suggestion').filter({ hasText: '推荐菜单开关测试' })
  await expect(suggestion).toBeVisible()
  await suggestion.hover()
  await expect(suggestion.getByRole('button', { name: '开始任务推进' })).toHaveCount(0)
  await expect(suggestion.getByRole('button', { name: '在项目中定位' })).toHaveCount(0)
  const trigger = suggestion.getByRole('button', { name: '更多', exact: true })
  await trigger.click()
  await expect(mainPage.getByRole('menu', { name: '卡片管理' })).toBeVisible()
  await expect(mainPage.getByRole('menu', { name: '卡片管理' }).getByRole('button', { name: '在项目中定位' })).toHaveCount(0)
  await trigger.click()
  await expect(mainPage.getByRole('menu', { name: '卡片管理' })).toHaveCount(0)
  await suggestion.getByRole('button', { name: '删除', exact: true }).click()
  const cancelDialog = mainPage.getByRole('dialog', { name: '确认删除卡片' })
  await expect(cancelDialog).toBeVisible()
  await cancelDialog.getByRole('button', { name: '确认删除' }).click()
  await expect(mainPage.getByRole('status').filter({ hasText: '卡片“推荐菜单开关测试”已删除' })).toBeVisible()
})

async function createTask(mainPage: import('@playwright/test').Page, title: string): Promise<void> {
  await mainPage.locator('.add-card').click()
  const titleInput = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await titleInput.fill(title)
  await titleInput.press('Enter')
  await expect(mainPage.getByText(title, { exact: true })).toBeVisible()
}

test('Today stays before Important and shows recent notes below suggestions', async ({ mainPage }) => {
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const tabs = mainPage.getByRole('navigation', { name: '今天与重要' }).getByRole('button')
  await expect(tabs).toHaveCount(2)
  await expect(tabs.nth(0)).toHaveText('今天')
  await expect(tabs.nth(1)).toHaveText('重要')
  const taskHeading = mainPage.getByRole('heading', { name: '今天要做' })
  const notesHeading = mainPage.getByRole('heading', { name: '最近编辑的笔记' })
  await expect(taskHeading).toBeVisible()
  await expect(notesHeading).toBeVisible()
  expect((await notesHeading.boundingBox())!.y).toBeGreaterThan((await taskHeading.boundingBox())!.y)
})

test('recent notes form two columns below suggestions alongside a full-height task list', async ({ mainPage }) => {
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const recent = mainPage.locator('.now-recent-notes')
  await expect(recent).toBeVisible()
  await recent.evaluate(panel => {
    const grid = document.createElement('div')
    for (let index = 0; index < 5; index++) {
      const note = document.createElement('button')
      note.className = 'now-recent-note'
      note.innerHTML = '<i></i><span><strong>' + '超长笔记标题'.repeat(18) + '</strong></span>'
      grid.append(note)
    }
    panel.replaceChildren(grid)
  })
  for (const width of [1100, 860]) {
    await mainPage.setViewportSize({ width, height: 720 })
    const bounds = await mainPage.locator('.now-layout').evaluate(el => {
      const left = el.querySelector('.now-today-panel')!.getBoundingClientRect()
      const right = el.querySelector('.now-suggestions-panel')!.getBoundingClientRect()
      const notes = el.querySelector('.now-recent-notes')!
      const [first, second, third] = Array.from(notes.querySelectorAll('button'), b => b.getBoundingClientRect())
      return [left.bottom === el.getBoundingClientRect().bottom, left.right < right.left,
        right.bottom < notes.getBoundingClientRect().top, first.top === second.top, first.right < second.left,
        third.left === first.left, third.top > first.top, notes.scrollWidth === notes.clientWidth]
    })
    expect(bounds.every(Boolean)).toBe(true)
  }
})

test('Smart picks distinguish failed queries from older category-only responses', async ({ mainPage, electronApp }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  await createTask(mainPage, '兼容推荐')
  const legacy = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    const card = state.boards.flatMap(b => b.cards).find(c => c.title === '兼容推荐')!
    await window.api.patchCard(card.id, { flagged: true })
    const page = await window.api.loadNowCards({ projectIds: [], now: new Date().toISOString() }, 36)
    delete page.smartIds
    return page
  })
  await electronApp.evaluate(({ ipcMain }, page) => {
    ipcMain.removeHandler('global-cards:load-now')
    let failed = false
    ipcMain.handle('global-cards:load-now', () => {
      if (!failed) { failed = true; throw new Error('simulated query failure') }
      return page
    })
  }, legacy)
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  await mainPage.locator('.now-suggestions-panel').getByRole('button', { name: '重试' }).click()
  await expect(mainPage.locator('.now-card-title').filter({hasText:'兼容推荐'})).toBeVisible()
  await expect(mainPage.getByText(/暂按分类顺序显示/)).toBeVisible()
})

test('Smart picks rotate, survive reload and respect extended skips', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  await createTask(mainPage, '普通任务')
  await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    const template = state.boards.flatMap(b => b.cards).find(c => c.title === '普通任务')!
    await window.api.createCards(Array.from({length: 12}, (_,i) => ({
      ...template, id: crypto.randomUUID(), title: '普通任务 ' + i, sort: i + 10
    })))
  })
  const open = mainPage.locator('.nav-button[aria-label="今天"]')
  await open.click()
  const titles = mainPage.locator('.now-card.suggestion .now-card-title')
  await expect(titles).toHaveCount(6)
  const first = await titles.allInnerTexts()
  await titles.first().hover()
  await mainPage.locator('.now-skip-action').first().click()
  await mainPage.getByRole('button', {name:'本次跳过'}).click()
  await expect(titles).not.toContainText([first[0]])
  await expect(titles).toHaveCount(6)
  await mainPage.getByRole('button', { name: '撤销', exact:true }).click()
  await expect(titles).toHaveText(first)
  await mainPage.getByRole('button', {name:'换一批'}).click()
  await expect.poll(async () => (await titles.allInnerTexts()).filter(t => first.includes(t))).toHaveLength(0)
  const second = await titles.allInnerTexts()
  await mainPage.reload()
  await open.click()
  await expect(titles).toHaveText(second)
  for (const label of ['跳过 7 天','不再推荐']) {
    await titles.first().hover()
    await mainPage.locator('.now-skip-action').first().click()
    await mainPage.getByRole('button', {name:label, exact:true}).click()
    await expect.poll(async () => mainPage.evaluate(async () =>
      Object.keys((await window.api.loadBoards()).pageFilterSettings.nowSkippedUntil).length
    )).toBe(label === '不再推荐' ? 2 : 1)
    await expect(titles).toHaveCount(6)
  }
  const dates = await mainPage.evaluate(async () => Object.values((await window.api.loadBoards()).pageFilterSettings.nowSkippedUntil).sort())
  expect(Date.parse(dates[0]) - Date.now()).toBeGreaterThan(6 * 86400000)
  expect(dates[1]).toMatch(/^9999/)
  await mainPage.getByRole('button', {name:'恢复全部跳过项'}).click()
  await expect(mainPage.getByRole('button', {name:'恢复全部跳过项'})).toHaveCount(0)
})

test('Now separates review queues and keeps a persistent Today list', async ({ mainPage, electronApp }) => {
  test.setTimeout(60_000)
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '重命名项目' })
  await projectTitle.fill('现在测试')
  await projectTitle.press('Enter')
  await createTask(mainPage, '继续上次专注')
  await createTask(mainPage, '保持推荐稳定')
  await createTask(mainPage, '完成查询任务')

  await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards() as BoardState
    const cards = state.boards.flatMap((board) => board.cards)
    const focused = cards.find((card) => card.title === '继续上次专注')
    const important = cards.find((card) => card.title === '保持推荐稳定')
    const urgent = cards.find((card) => card.title === '完成查询任务')
    if (!focused || !important || !urgent) throw new Error('Now test cards were not persisted')
    await window.api.recordFocusCredit({
      id: crypto.randomUUID(), targetType: 'card', targetId: focused.id,
      projectId: null, completedAt: new Date().toISOString(), minutes: 1, pomodoros: 0
    })
    await window.api.patchCard(important.id, { flagged: true, content: '标准卡片内容保持可见' })
    await window.api.patchCard(urgent.id, { dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() })
    const template = cards[0]
    const notes: BoardCard[] = Array.from({ length: 6 }, (_, index) => ({
      ...template,
      id: crypto.randomUUID(), parentId: null, title: `最近笔记 ${index + 1}`, titleAutoGenerated: false,
      content: '', kind: 'note', cardType: 'note', contentMode: 'note', executionStatus: 'in_progress',
      lifecycleStatus: 'normal', generatedByRuleId: null, sourceNoteId: null, sourceNoteBlockId: null,
      sourceNoteMissing: false, noteArchivedAt: null, status: 'in_progress', flagged: false,
      dueAt: null, triggerAt: null, availableAt: null, startedAt: null, repeatEnabled: false,
      repeatPaused: false, repeatPausedAt: null, repeatInstance: false, isDirectory: false, tagIds: [],
      sort: 100 + index, focusMinutes: 0, pomodoroCount: 0,
      createdAt: new Date(Date.now() - index * 60_000).toISOString(),
      updatedAt: new Date(Date.now() - index * 60_000).toISOString()
    }))
    const oldTasks: BoardCard[] = [
      { title: '七天积压任务', idleDays: 10 },
      { title: '长期未处理任务', idleDays: 40 }
    ].map(({ title, idleDays }, index) => ({
      ...template,
      id: crypto.randomUUID(), parentId: null, title, titleAutoGenerated: false, content: '',
      kind: 'task', cardType: 'task', contentMode: 'standard', executionStatus: 'staged',
      lifecycleStatus: 'normal', generatedByRuleId: null, sourceNoteId: null, sourceNoteBlockId: null,
      sourceNoteMissing: false, noteArchivedAt: null, status: 'staged', flagged: false,
      dueAt: null, triggerAt: null, availableAt: null, startedAt: null, repeatEnabled: false,
      repeatPaused: false, repeatPausedAt: null, repeatInstance: false, isDirectory: false, tagIds: [],
      sort: 200 + index, focusMinutes: 0, pomodoroCount: 0,
      createdAt: new Date(Date.now() - idleDays * 24 * 60 * 60 * 1000).toISOString(),
      updatedAt: new Date(Date.now() - idleDays * 24 * 60 * 60 * 1000).toISOString()
    }))
    await window.api.createCards([...notes, ...oldTasks])
  })

  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  await expect(mainPage.locator('.project-tab').filter({ hasText: '今天' })).toHaveClass(/active/)
  await expect(mainPage.getByRole('heading', { name: '今天要做' })).toBeVisible()
  await expect(mainPage.getByRole('heading', { name: '为你推荐' })).toBeVisible()
  const suggestionTabs = mainPage.getByRole('navigation', { name: '选择任务类型' }).getByRole('button')
  await expect(suggestionTabs.first()).toContainText('智能推荐')
  await expect(suggestionTabs.first()).toHaveAttribute('aria-pressed', 'true')
  await expect(mainPage.getByRole('navigation', { name: '选择任务类型' }).getByRole('button', { name: /全部/ })).toHaveCount(0)
  await expect(mainPage.getByRole('button', { name: /最近进行/ })).toBeVisible()
  await expect(mainPage.getByRole('heading', { name: '最近编辑的笔记' })).toBeVisible()
  await expect(mainPage.locator('.now-recent-note')).toHaveCount(5)
  await expect(mainPage.locator('.now-recent-notes').getByText('最近笔记 1', { exact: true })).toBeVisible()
  await expect(mainPage.locator('.now-recent-notes').getByText('最近笔记 6', { exact: true })).toHaveCount(0)
  await mainPage.getByRole('button', { name: /最近进行/ }).click()
  const suggestions = mainPage.locator('.now-card.suggestion')
  await expect(suggestions.getByText('继续上次专注', { exact: true })).toBeVisible()
  await mainPage.getByRole('button', { name: /长期规划/ }).click()
  await expect(suggestions.getByText('保持推荐稳定', { exact: true })).toBeVisible()
  await expect(suggestions.first().locator('.now-card-reasons em').first()).toBeVisible()

  const todayTitle = await suggestions.first().locator('.now-card-title').innerText()
  await suggestions.first().getByRole('button', { name: '加入今天' }).click()
  const todayCard = mainPage.locator('.now-today-list > .card-item')
  await expect(todayCard.getByText(todayTitle, { exact: true })).toBeVisible()
  await expect(mainPage.locator('.today-card-preview')).toHaveCount(0)
  await todayCard.hover()
  await expect(todayCard.getByRole('button', { name: '上移' })).toBeVisible()
  await expect.poll(async () => mainPage.evaluate(async () =>
    (await window.api.loadBoards()).pageFilterSettings.nowTodayCardIds.length
  )).toBe(1)

  await mainPage.getByRole('button', { name: /临时急事/ }).click()
  const skippedTitle = await suggestions.first().locator('.now-card-title').innerText()
  await suggestions.first().hover()
  await suggestions.first().getByRole('button', { name: '跳过' }).click()
  await mainPage.getByRole('button', { name: '今天跳过' }).click()
  await expect(mainPage.getByText(skippedTitle, { exact: true })).toHaveCount(0)
  await expect(mainPage.getByRole('button', { name: '撤销' })).toBeVisible()
  await expect.poll(async () => mainPage.evaluate(async () =>
    Object.keys((await window.api.loadBoards()).pageFilterSettings.nowSkippedUntil).length
  )).toBe(1)

  await mainPage.reload()
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const restoredTodayCard = mainPage.locator('.now-today-list > .card-item')
  await expect(restoredTodayCard.getByText(todayTitle, { exact: true })).toBeVisible()
  await expect(mainPage.getByText(skippedTitle, { exact: true })).toHaveCount(0)
  await restoredTodayCard.hover()
  await restoredTodayCard.locator('.status-check').click()
  await expect(mainPage.getByText(todayTitle, { exact: true })).toHaveCount(0)
  await expect(mainPage.getByText('移山看板渲染时出现错误')).toHaveCount(0)
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().forEach((window) => window.destroy())
  })
})

test('clicking a recent note in the current project opens it directly in Notes view', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).fill('笔记跳转测试')
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  const boardId = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find((board) => board.projectId === state.lastProjectId)!.id
  })
  await mainPage.evaluate((note) => window.api.createCards([note]), cardFixture({
    id: 'recent-navigation-note', boardId, title: '最近笔记 1', kind: 'note', cardType: 'note', contentMode: 'note',
    updatedAt: new Date().toISOString()
  }))
  await mainPage.reload()
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  await expect(mainPage.locator('.now-recent-note')).toHaveCount(1)
  await mainPage.locator('.now-recent-notes').getByText('最近笔记 1', { exact: true }).click()
  const noteDialog = mainPage.getByRole('dialog', { name: '编辑笔记' })
  await expect(noteDialog).toHaveCount(0)
  await expect(mainPage.locator('.notes-title-row.active')).toContainText('最近笔记 1')
  await expect(mainPage.locator('.note-editor-host')).toBeVisible()
  await expect(mainPage.getByRole('button', { name: '返回原位置' })).toHaveCount(0)
  await expect(mainPage.getByRole('button', { name: '留在当前位置' })).toHaveCount(0)
})

test('clicking a recent note switches to its owning project and selects it', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '重命名项目' })
  await projectTitle.fill('笔记来源项目')
  await projectTitle.press('Enter')
  const sourceBoardId = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find((board) => board.projectId === state.lastProjectId)!.id
  })
  await mainPage.evaluate((note) => window.api.createCards([note]), cardFixture({
    id: 'cross-project-recent-note', boardId: sourceBoardId, title: '跨项目最近笔记',
    kind: 'note', cardType: 'note', contentMode: 'note', updatedAt: new Date().toISOString()
  }))
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await projectTitle.fill('当前项目')
  await projectTitle.press('Enter')

  await mainPage.reload()
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const recentNotes = mainPage.locator('.now-recent-notes')
  await recentNotes.getByText('跨项目最近笔记', { exact: true }).click()

  await expect(mainPage.locator('.project-bar .project-tab.active')).toContainText('笔记来源项目')
  await expect(mainPage.locator('.notes-title-row.active')).toContainText('跨项目最近笔记')
  await expect(mainPage.locator('.note-editor-host')).toBeVisible()
  await expect(mainPage.getByRole('button', { name: '返回原位置' })).toHaveCount(0)
  await expect(mainPage.getByRole('button', { name: '留在当前位置' })).toHaveCount(0)
})

test('clicking a recent note that became deleted locates it in Data Management', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  const boardId = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find((board) => board.projectId === state.lastProjectId)!.id
  })
  await mainPage.evaluate((note) => window.api.createCards([note]), cardFixture({
    id: 'deleted-recent-note', boardId, title: '刚被删除的最近笔记',
    kind: 'note', cardType: 'note', contentMode: 'note', updatedAt: new Date().toISOString()
  }))
  await mainPage.reload()
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const recentNotes = mainPage.locator('.now-recent-notes')
  const recentNote = recentNotes.getByText('刚被删除的最近笔记', { exact: true })
  await expect(recentNote).toBeVisible()
  await recentNote.evaluate((element) => {
    element.addEventListener('click', () => {
      void window.api.patchCard('deleted-recent-note', { status: 'deleted', lifecycleStatus: 'deleted' })
    }, { capture: true, once: true })
  })
  await recentNote.click()

  await expect(mainPage.getByText('正在数据管理中定位“刚被删除的最近笔记”')).toBeVisible()
  await expect(mainPage.getByRole('button', { name: '返回原位置' })).toHaveCount(0)
  await expect(mainPage.getByRole('button', { name: '留在当前位置' })).toHaveCount(0)
})

test('Today explains collapsed children and offers to locate the parent', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  await createTask(mainPage, '今天的父任务')
  await mainPage.evaluate(async child => {
    const state = await window.api.loadBoards()
    const parent = state.boards.flatMap(board => board.cards).find(card => card.title === '今天的父任务')!
    await window.api.createCards([{ ...child, parentId: parent.id, boardId: parent.boardId }])
    const date = new Date()
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    await window.api.patchPageFilterSettings({ nowTodayDate: key, nowTodayCardIds: [parent.id] })
  }, cardFixture({ id: 'today-child', title: '项目里的子任务' }))
  await mainPage.reload()
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const expand = mainPage.locator('.now-today-list').getByRole('button', { name: '展开子卡片' })
  const dialog = mainPage.getByRole('dialog', { name: '这里无法展开子卡片' })
  await expand.click()
  await expect(dialog).toContainText('只显示加入今天的卡片')
  await dialog.getByRole('button', { name: '留在今天' }).click()
  await expect(dialog).toBeHidden()
  await expand.click()
  await dialog.getByRole('button', { name: '在项目中定位' }).click()
  await expect(mainPage.locator('.boards-stage').getByText('今天的父任务', { exact: true })).toBeVisible()
})

test('Today drag order persists and list actions share the lower icon row', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '重命名项目' }).press('Enter')
  const titles = ['整理记录', '复盘计划', '更新清单']
  for (const title of titles) await createTask(mainPage, title)
  const ids = await mainPage.evaluate(async titles => {
    const cards = (await window.api.loadBoards()).boards.flatMap(board => board.cards)
    const ids = titles.map(title => cards.find(card => card.title === title)!.id)
    const date = new Date()
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    await window.api.patchPageFilterSettings({ nowTodayDate: key, nowTodayCardIds: ids })
    return ids
  }, titles)
  const open = async () => {
    await mainPage.reload()
    await mainPage.locator('.nav-button[aria-label="今天"]').click()
  }
  await open()
  const rows = mainPage.locator('.now-today-list > .card-item')
  const labels = rows.locator('.card-inline-display.title')
  await expect(labels).toHaveText(titles)
  await rows.first().dragTo(rows.last())
  await expect(labels).toHaveText([titles[1], titles[2], titles[0]])
  await rows.nth(1).dragTo(rows.first(), { targetPosition: { x: 20, y: 5 } })
  await expect(labels).toHaveText([titles[2], titles[1], titles[0]])
  await expect.poll(() => mainPage.evaluate(async () =>
    (await window.api.loadBoards()).pageFilterSettings.nowTodayCardIds)).toEqual([...ids].reverse())
  await open()
  await expect(labels).toHaveText([...titles].reverse())
  await rows.first().evaluate(row => { row.style.width = '210px' })
  await rows.first().hover()
  const actions = rows.first().locator('.card-actions')
  await expect(actions.getByRole('button', { name: '在项目中定位' })).toBeVisible()
  await actions.getByRole('button', { name: '移出今天' }).click()
  await expect(labels).toHaveText([titles[1], titles[0]])
  await rows.first().evaluate(row => { row.style.width = '210px' })
  await rows.first().hover()
  await actions.getByRole('button', { name: '在项目中定位' }).click()
  await expect(mainPage.locator('.boards-stage').getByText(titles[1], { exact: true })).toBeVisible()
})
