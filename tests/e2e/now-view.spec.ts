import { expect, test } from './fixtures'
import type { BoardCard, BoardState } from '../../src/shared/types'
import { cardFixture } from '../contracts/cardFixture'

test('Today hover actions do not overlap long titles or reasons in narrow cards', async ({ mainPage }) => {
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
  const card = mainPage.locator('.now-card.today')
  await expect(card).toBeVisible()
  for (const width of [420, 260]) {
    await card.evaluate((element, width) => { element.style.width = `${width}px`; element.style.maxWidth = '100%' }, width)
    await card.hover()
    await expect(card.getByRole('button', { name: '更多', exact: true })).toHaveCSS('opacity', '1')
    const bounds = await card.evaluate((element) => {
      const title = element.querySelector('.now-card-title')!.getBoundingClientRect()
      const reasons = element.querySelector('.now-card-reasons')!.getBoundingClientRect()
      const actions = element.querySelector('.now-card-actions')!.getBoundingClientRect()
      return { contentBottom: Math.max(title.bottom, reasons.bottom), actionsTop: actions.top, actionsRight: actions.right, right: element.getBoundingClientRect().right }
    })
    expect(bounds.actionsTop).toBeGreaterThanOrEqual(bounds.contentBottom)
    expect(bounds.actionsRight).toBeLessThanOrEqual(bounds.right)
  }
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

test('Today stays before Important and keeps recent notes below its task list', async ({ mainPage }) => {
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

test('recent notes stay inside the Today left column without overlapping suggestions', async ({ mainPage }) => {
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const recent = mainPage.locator('.now-recent-notes')
  await expect(recent).toBeVisible()
  await recent.evaluate((list) => {
    for (let index = 0; index < 12; index += 1) {
      const note = document.createElement('button')
      note.className = 'now-recent-note'
      note.textContent = '不会撑破左栏的超长笔记标题'.repeat(18)
      list.appendChild(note)
    }
  })
  const bounds = await mainPage.locator('.now-layout').evaluate((element) => {
    const left = element.querySelector('.now-today-panel')!.getBoundingClientRect()
    const right = element.querySelector('.now-suggestions-panel')!.getBoundingClientRect()
    const note = element.querySelector('.now-recent-note')!.getBoundingClientRect()
    return { leftRight: left.right, rightLeft: right.left, noteLeft: note.left, noteRight: note.right,
      scrollWidth: element.querySelector('.now-today-panel')!.scrollWidth,
      clientWidth: element.querySelector('.now-today-panel')!.clientWidth }
  })
  expect(bounds.noteRight).toBeLessThanOrEqual(bounds.leftRight)
  expect(bounds.leftRight).toBeLessThanOrEqual(bounds.rightLeft)
  expect(bounds.scrollWidth).toBe(bounds.clientWidth)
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

  await mainPage.getByRole('button', { name: '今天', exact: true }).click()
  await expect(mainPage.locator('.project-tab').filter({ hasText: '今天' })).toHaveClass(/active/)
  await expect(mainPage.getByRole('heading', { name: '今天要做' })).toBeVisible()
  await expect(mainPage.getByRole('heading', { name: '为你推荐' })).toBeVisible()
  const suggestionTabs = mainPage.getByRole('navigation', { name: '选择任务类型' }).getByRole('button')
  await expect(suggestionTabs.first()).toContainText('紧急重要')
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
  await suggestions.first().getByRole('button', { name: '添加到今天' }).click()
  const todayCard = mainPage.locator('.now-card.today')
  await expect(todayCard.getByText(todayTitle, { exact: true })).toBeVisible()
  await expect(todayCard.getByRole('button', { name: '上移' })).toHaveCSS('opacity', '0')
  await todayCard.hover()
  await expect(todayCard.getByRole('button', { name: '上移' })).toHaveCSS('opacity', '1')
  await expect.poll(async () => mainPage.evaluate(async () =>
    (await window.api.loadBoards()).pageFilterSettings.nowTodayCardIds.length
  )).toBe(1)

  await mainPage.getByRole('button', { name: /临时急事/ }).click()
  const skippedTitle = await suggestions.first().locator('.now-card-title').innerText()
  await suggestions.first().getByRole('button', { name: '跳过' }).click()
  await expect(mainPage.getByText(skippedTitle, { exact: true })).toHaveCount(0)
  await expect(mainPage.getByRole('button', { name: '撤销' })).toBeVisible()
  await expect.poll(async () => mainPage.evaluate(async () =>
    Object.keys((await window.api.loadBoards()).pageFilterSettings.nowSkippedUntil).length
  )).toBe(1)

  await mainPage.reload()
  await mainPage.getByRole('button', { name: '今天', exact: true }).click()
  const restoredTodayCard = mainPage.locator('.now-card.today')
  await expect(restoredTodayCard.getByText(todayTitle, { exact: true })).toBeVisible()
  await expect(mainPage.getByText(skippedTitle, { exact: true })).toHaveCount(0)
  await restoredTodayCard.hover()
  await restoredTodayCard.getByRole('button', { name: '完成' }).click()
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
  await expect(mainPage.locator('.now-recent-note')).toHaveCount(5)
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
