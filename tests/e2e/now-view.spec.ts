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
  await mainPage.locator('.nav-button[aria-label="现在"]').click()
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

async function createTask(mainPage: import('@playwright/test').Page, title: string): Promise<void> {
  await mainPage.locator('.add-card').click()
  const titleInput = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await titleInput.fill(title)
  await titleInput.press('Enter')
  await expect(mainPage.getByText(title, { exact: true })).toBeVisible()
}

test('Today kanban stays first while other kanban order persists', async ({ mainPage }) => {
  await mainPage.evaluate(async () => {
    await window.api.patchPageFilterSettings({
      nowBoardOrder: ['backlog', 'recent-notes', 'urgent-important', 'recently-active', 'long-term', 'urgent']
    })
  })
  await mainPage.reload()
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const headers = mainPage.locator('.now-boards-row > .now-reused-board > .board-header')
  await expect(headers.first()).toContainText('今天')
  await expect(headers.nth(1)).toContainText('积压')
  await expect(headers.first()).toHaveAttribute('draggable', 'false')
  await expect(headers.nth(1)).toHaveAttribute('draggable', 'true')

  await headers.nth(1).dragTo(headers.nth(3))
  await expect.poll(async () => mainPage.evaluate(async () =>
    (await window.api.loadBoards()).pageFilterSettings.nowBoardOrder
  )).toEqual(['recent-notes', 'urgent-important', 'backlog', 'recently-active', 'long-term', 'urgent'])

  await mainPage.reload()
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const restored = mainPage.locator('.now-boards-row > .now-reused-board > .board-header')
  await expect(restored.first()).toContainText('今天')
  await expect(restored.nth(3)).toContainText('积压')
})

test('recent notes stay clipped to their Today-page kanban', async ({ mainPage }) => {
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const recent = mainPage.locator('.now-reused-board').filter({ has: mainPage.locator('.board-title', { hasText: '最近编辑的笔记' }) })
  await expect(recent).toBeVisible()
  await recent.locator('.cards-list').evaluate((list) => {
    for (let index = 0; index < 12; index += 1) {
      const card = document.createElement('article')
      card.className = 'card-item note-card'
      card.innerHTML = `<div class="card-main-row"><span class="card-kind-status"></span><div class="card-copy"><button class="card-inline-display title">${'不会撑破看板的超长笔记标题'.repeat(18)}</button></div></div>
        <div class="card-content-row"><div class="card-content-wrap"><div class="card-inline-display content expanded"><div class="note-card-markdown"><table><tbody><tr><td>${'很长的表格内容'.repeat(30)}</td></tr></tbody></table><p>${'纵向内容不能覆盖下一张卡片。'.repeat(12)}</p></div></div></div></div>`
      list.appendChild(card)
    }
  })
  await expect(recent.getByText(/不会撑破看板的超长笔记标题/).first()).toBeVisible()
  const bounds = await recent.evaluate((element) => {
    const board = element.getBoundingClientRect()
    const card = element.querySelector('.card-item')!.getBoundingClientRect()
    const content = element.querySelector('.card-content-wrap')!.getBoundingClientRect()
    return { boardLeft: board.left, boardRight: board.right, cardLeft: card.left, cardRight: card.right,
      contentLeft: content.left, contentRight: content.right, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }
  })
  expect(bounds.cardLeft).toBeGreaterThanOrEqual(bounds.boardLeft)
  expect(bounds.cardRight).toBeLessThanOrEqual(bounds.boardRight)
  expect(bounds.contentLeft).toBeGreaterThanOrEqual(bounds.boardLeft)
  expect(bounds.contentRight).toBeLessThanOrEqual(bounds.boardRight)
  expect(bounds.scrollWidth).toBe(bounds.clientWidth)
  const verticalLayout = await recent.locator('.card-item').evaluateAll((cards) => cards.map((card, index) => {
    const rect = card.getBoundingClientRect()
    const content = card.querySelector('.card-content-row')!.getBoundingClientRect()
    const next = cards[index + 1]?.getBoundingClientRect()
    return { cardBottom: rect.bottom, contentBottom: content.bottom, nextTop: next?.top ?? null }
  }))
  for (const item of verticalLayout) {
    expect(item.cardBottom).toBeGreaterThanOrEqual(item.contentBottom)
    if (item.nextTop !== null) expect(item.nextTop).toBeGreaterThanOrEqual(item.cardBottom)
  }
  expect(await recent.locator('.cards-list').evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
})

test('Now separates review queues and keeps a persistent Today list', async ({ mainPage }) => {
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

  await mainPage.getByRole('button', { name: '现在', exact: true }).click()
  await expect(mainPage.locator('.project-tab').filter({ hasText: '现在' })).toHaveClass(/active/)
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
  await expect(mainPage.getByRole('heading', { name: '第二象限' })).toBeVisible()
  await expect(mainPage.getByRole('heading', { name: '第三象限' })).toBeVisible()
  await expect(mainPage.locator('.priority-backlog').getByText('七天积压任务', { exact: true })).toBeVisible()
  await expect(mainPage.locator('.quadrant-later').getByText('长期未处理任务', { exact: true })).toBeVisible()
  const suggestions = mainPage.locator('.now-card.suggestion')
  await expect(suggestions).toHaveCount(5)
  await expect(mainPage.getByText('正在确认执行条件…')).toHaveCount(0)
  await expect(mainPage.locator('.priority-focus').getByText('继续上次专注', { exact: true })).toBeVisible()
  await expect(mainPage.getByText('标准卡片内容保持可见', { exact: true })).toBeVisible()
  await expect(mainPage.locator('.now-card.suggestion').getByRole('button', { name: '重要' }).first()).toBeVisible()
  await expect(suggestions.first().locator('.now-card-reasons em').first()).toBeVisible()

  const todayTitle = await suggestions.first().locator('.card-inline-display.title').innerText()
  await suggestions.first().getByRole('button', { name: '加入今天' }).click()
  const todayCard = mainPage.locator('.now-card.today')
  await expect(todayCard.getByText(todayTitle, { exact: true })).toBeVisible()
  await expect(todayCard.getByRole('button', { name: '上移' })).toHaveCSS('opacity', '0')
  await todayCard.hover()
  await expect(todayCard.getByRole('button', { name: '上移' })).toHaveCSS('opacity', '1')
  await expect.poll(async () => mainPage.evaluate(async () =>
    (await window.api.loadBoards()).pageFilterSettings.nowTodayCardIds.length
  )).toBe(1)

  const skippedTitle = await suggestions.first().locator('.card-inline-display.title').innerText()
  await suggestions.first().locator('.now-card-actions button').filter({ hasText: '跳过' }).click()
  await expect(mainPage.getByText(skippedTitle, { exact: true })).toHaveCount(0)
  await expect(mainPage.getByRole('button', { name: '撤销' })).toBeVisible()
  await expect.poll(async () => mainPage.evaluate(async () =>
    Object.keys((await window.api.loadBoards()).pageFilterSettings.nowSkippedUntil).length
  )).toBe(1)

  await mainPage.reload()
  await mainPage.getByRole('button', { name: '现在', exact: true }).click()
  await expect(mainPage.locator('.now-card.today').getByText(todayTitle, { exact: true })).toBeVisible()
  await expect(mainPage.getByText(skippedTitle, { exact: true })).toHaveCount(0)
  await mainPage.locator('.now-card.today .now-card-actions button').filter({ hasText: '完成' }).click()
  await expect(mainPage.getByText(todayTitle, { exact: true })).toHaveCount(0)
  await expect(mainPage.getByText('移山看板渲染时出现错误')).toHaveCount(0)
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
  const recentNotes = mainPage.locator('.now-reused-board').filter({ has: mainPage.locator('.board-title', { hasText: '最近编辑的笔记' }) })
  await recentNotes.getByText('最近笔记 1', { exact: true }).click()
  await expect(mainPage.getByRole('dialog', { name: '编辑笔记' })).toHaveCount(0)
  await expect(mainPage.locator('.notes-title-row.active')).toContainText('最近笔记 1')
  await expect(mainPage.locator('.note-editor-host')).toBeVisible()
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
  const recentNotes = mainPage.locator('.now-reused-board').filter({ has: mainPage.locator('.board-title', { hasText: '最近编辑的笔记' }) })
  await recentNotes.getByText('跨项目最近笔记', { exact: true }).click()

  await expect(mainPage.locator('.project-bar .project-tab.active')).toContainText('笔记来源项目')
  await expect(mainPage.locator('.notes-title-row.active')).toContainText('跨项目最近笔记')
  await expect(mainPage.locator('.note-editor-host')).toBeVisible()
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
  const recentNotes = mainPage.locator('.now-reused-board').filter({ has: mainPage.locator('.board-title', { hasText: '最近编辑的笔记' }) })
  const recentNote = recentNotes.getByText('刚被删除的最近笔记', { exact: true })
  await expect(recentNote).toBeVisible()
  await recentNote.evaluate((element) => {
    element.addEventListener('click', () => {
      void window.api.patchCard('deleted-recent-note', { status: 'deleted', lifecycleStatus: 'deleted' })
    }, { capture: true, once: true })
  })
  await recentNote.click()

  await expect(mainPage.getByText('正在数据管理中定位“刚被删除的最近笔记”')).toBeVisible()
  await expect(mainPage.getByRole('button', { name: '返回原位置' })).toBeVisible()
})
