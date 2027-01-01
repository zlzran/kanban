import { expect, test, createTestProject } from './fixtures'
import type { BoardCard, BoardState } from '../../src/shared/types'
import { cardFixture } from '../contracts/cardFixture'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'

test('Today persists through the protocol 2.1 outbox with legacy writes fenced', async ({ mainPage }) => {
  await createTestProject(mainPage)
  await createTask(mainPage, '跨设备今天')
  const path = await mainPage.evaluate(async () => (await window.api.getDatabaseInfo()).path)
  const db = new DatabaseSync(path)
  try {
    // Install only the Kernel's capture tables in the disposable Electron fixture.
    for (const [file, name] of [['store', 'schema'], ['receipts', 'receiptSchema']]) {
      const source = readFileSync('kernel/internal/syncv2/' + file + '.go', 'utf8')
      const ddl = source.split('const ' + name + ' = `')[1].split('`')[0]
      db.exec(ddl)
    }
    db.exec(`
      INSERT OR REPLACE INTO metadata(key,value) VALUES('sync_protocol','2.1');
      INSERT OR IGNORE INTO metadata(key,value) VALUES('workspace_sync_id','ea6acd31-c9b6-4375-b71f-10e1dc42381b'),('replica_id','mac-test');
      INSERT INTO v2_identity VALUES(1,(SELECT value FROM metadata WHERE key='workspace_sync_id'),'mac',
        (SELECT value FROM metadata WHERE key='replica_id'),0,0);
      CREATE TRIGGER v2_fence_v1_insert BEFORE INSERT ON sync_outbox BEGIN SELECT RAISE(ABORT,'sync_protocol'); END;
      CREATE TRIGGER v2_fence_v1_update BEFORE UPDATE ON sync_outbox BEGIN SELECT RAISE(ABORT,'sync_protocol'); END;
    `)
    const saved = () => JSON.parse(String(db.prepare("SELECT value_json FROM app_state WHERE key='page_filter_settings'").get()?.value_json ?? '{}'))
    const pending = () => db.prepare('SELECT COUNT(*) AS n FROM v2_outbox').get()?.n
    await mainPage.locator('.nav-button[aria-label="今天"]').click()
    const suggestion = mainPage.locator('.now-card.suggestion', { hasText: '跨设备今天' })
    await suggestion.locator('.now-add-today-action').click()
    await expect.poll(() => saved().nowTodayCardIds?.length).toBe(1)
    expect(pending()).toBe(1)
    const lastFields = () => JSON.parse(String(db.prepare(
      'SELECT CAST(body AS TEXT) AS payload FROM v2_outbox ORDER BY seq DESC LIMIT 1'
    ).get()?.payload)).fields
    expect(lastFields()['pref:nowTodayCardIds']).toEqual(saved().nowTodayCardIds)
    expect(lastFields()['pref:nowTodayDate']).toBe(saved().nowTodayDate)
    const row = mainPage.locator('.now-today-list > .card-item', { hasText: '跨设备今天' })
    await row.hover()
    await row.getByRole('button', { name: '移出今天' }).click()
    await expect.poll(() => saved().nowTodayCardIds).toEqual([])
    expect(pending()).toBe(2)
    expect(lastFields()['pref:nowTodayCardIds']).toEqual([])
    await suggestion.locator('.now-skip-action').click()
    await mainPage.getByRole('button', { name: '今天跳过' }).click()
    await expect.poll(() => Object.keys(saved().nowSkippedUntil ?? {}).length).toBe(1)
    expect(pending()).toBe(3)
    expect(lastFields()['pref:nowSkippedUntil']).toEqual(saved().nowSkippedUntil)
    await mainPage.evaluate(() => window.api.patchPageFilterSettings({ nowBoardHeights: { test: 240 } }))
    expect(pending()).toBe(3)
    await mainPage.evaluate(() => window.api.patchPageFilterSettings({
      nowBoardHeights: { test: 320 }, nowSkippedUntil: {}
    }))
    expect(saved().nowBoardHeights).toEqual({ test: 320 })
    expect(pending()).toBe(4)
    expect(lastFields()).toEqual({ 'pref:nowSkippedUntil': {} })
  } finally { db.close() }
})

test('Today displays project cards directly and persists inline edits', async ({ mainPage }) => {
  await createTestProject(mainPage)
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

for (const mode of ['正计时', '不计时']) {
  test('Recommendation focus labels follow the session ' + mode, async ({ mainPage: page }) => {
    await createTestProject(page)
    for (const title of ['普通任务样本', '推进任务样本']) await createTask(page, title)
    await page.evaluate(async () => {
      const cards = (await window.api.loadBoards()).boards.flatMap(board => board.cards)
      for (const card of cards.filter(c => c.title.endsWith('任务样本'))) {
        await window.api.patchCard(card.id, { flagged: true, status: 'in_progress' })
      }
    })
    await page.reload()
    const card = page.locator('.card-item').filter({ hasText: '推进任务样本' })
    await card.hover()
    await card.locator('.focus-action').click()
    const panel = page.locator('.card-focus-panel')
    await panel.getByText(mode, { exact: true }).click()
    await panel.locator('.focus-start-default').click()
    await expect.poll(() => page.evaluate(() => window.api.loadActiveFocus())).toBeTruthy()
    await page.locator('.nav-button[aria-label="今天"]').click()
    const reason = (title: string) => page.locator('.now-card.suggestion').filter({ hasText: title }).locator('.now-card-reasons')
    await expect(reason('普通任务样本')).toBeVisible()
    await expect(reason('普通任务样本')).not.toContainText('正在推进')
    await expect(reason('推进任务样本')).toContainText('正在推进')
    if (mode === '正计时') {
      await page.locator('.focus-panel').getByRole('button', { name: '暂停' }).click()
      await expect(reason('推进任务样本')).toContainText('已暂停')
      await expect(reason('推进任务样本')).not.toContainText('正在推进')
    }
  })
}

test('Recommendations expose only Add to Today and Skip', async ({ mainPage }) => {
  await createTestProject(mainPage)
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
  await mainPage.mouse.move(1, 1)
  await expect(suggestion.locator('button')).toHaveCount(2)
  await expect(suggestion.getByRole('button', { name: '加入今天' })).toBeVisible()
  const skip = suggestion.getByRole('button', { name: '跳过' })
  for (const action of [suggestion.getByRole('button', { name: '加入今天' }), skip]) {
    await expect(action).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await action.hover()
    await expect(action).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(suggestion).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  }
  await expect(skip).toHaveCSS('opacity', '1')
  await expect(skip).toHaveCSS('pointer-events', 'auto')
  await skip.click()
  await expect(mainPage.getByRole('button', { name: '今天跳过' })).toBeVisible()
  await skip.click()
  await expect(mainPage.locator('.now-skip-menu')).toHaveCount(0)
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
  await createTestProject(mainPage)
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
  await createTestProject(mainPage)
  await createTask(mainPage, '普通任务')
  await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    const template = state.boards.flatMap(b => b.cards).find(c => c.title === '普通任务')!
    await window.api.createCards(Array.from({length: 12}, (_,i) => ({
      ...template, id: crypto.randomUUID(), title: '普通任务 ' + i + (i % 2 ? '很长的标题'.repeat(12) : ''), sort: i + 10
    })))
  })
  const open = mainPage.locator('.nav-button[aria-label="今天"]')
  await open.click()
  const titles = mainPage.locator('.now-card.suggestion .now-card-title')
  await expect(titles).toHaveCount(6)
  const first = await titles.allInnerTexts()
  const trackLayout = () => mainPage.evaluateHandle(() => {
    const panel = document.querySelector('.now-suggestions-panel')!
    const frames = new Set<string>()
    const sample = () => {
      frames.add(JSON.stringify([panel.clientHeight, ...Array.from(panel.querySelectorAll('.now-card.suggestion'),
        row => [row.getBoundingClientRect().top - panel.getBoundingClientRect().top, row.clientHeight])]))
      return requestAnimationFrame(sample)
    }
    sample()
    return frames
  })
  const layout = await trackLayout()
  await titles.first().hover()
  await mainPage.locator('.now-skip-action').first().click()
  await mainPage.getByRole('button', {name:'本次跳过'}).click()
  await expect.poll(() => titles.allInnerTexts()).not.toContain(first[0])
  await expect(titles).toHaveCount(6)
  await mainPage.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
  expect(await layout.evaluate(frames => [...frames])).toHaveLength(1)
  await mainPage.getByRole('button', { name: '撤销', exact:true }).click()
  await expect(titles).toHaveText(first)
  await mainPage.getByRole('button', {name:'换一批'}).click()
  await expect.poll(async () => (await titles.allInnerTexts()).filter(t => first.includes(t))).toHaveLength(0)
  const second = await titles.allInnerTexts()
  expect(await layout.evaluate(frames => [...frames])).toHaveLength(1)
  await mainPage.reload()
  await open.click()
  await expect(titles).toHaveText(second)
  const refill = await trackLayout()
  for (const label of ['跳过 7 天','不再推荐']) {
    const removed = await titles.first().textContent()
    await titles.first().hover()
    await mainPage.locator('.now-skip-action').first().click()
    await mainPage.getByRole('button', {name:label, exact:true}).click()
    await expect.poll(async () => mainPage.evaluate(async () =>
      Object.keys((await window.api.loadBoards()).pageFilterSettings.nowSkippedUntil).length
    )).toBe(label === '不再推荐' ? 2 : 1)
    await expect.poll(() => titles.allTextContents()).not.toContain(removed)
    await expect(titles).toHaveCount(6)
  }
  const added = await titles.first().textContent()
  await mainPage.locator('.now-add-today-action').first().click()
  await expect.poll(() => titles.allTextContents()).not.toContain(added)
  await expect(titles).toHaveCount(6)
  await mainPage.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
  expect(await refill.evaluate(frames => [...frames])).toHaveLength(1)
  const dates = await mainPage.evaluate(async () => Object.values((await window.api.loadBoards()).pageFilterSettings.nowSkippedUntil).sort())
  expect(Date.parse(dates[0]) - Date.now()).toBeGreaterThan(6 * 86400000)
  expect(dates[1]).toMatch(/^9999/)
  await mainPage.getByRole('button', {name:'恢复全部跳过项'}).click()
  await expect(mainPage.getByRole('button', {name:'恢复全部跳过项'})).toHaveCount(0)
})

test('Now separates review queues and keeps a persistent Today list', async ({ mainPage }) => {
  test.setTimeout(60_000)
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await projectTitle.fill('现在测试')
  await projectTitle.press('Enter')
  await createTask(mainPage, '继续上次推进')
  await createTask(mainPage, '保持推荐稳定')
  await createTask(mainPage, '完成查询任务')

  await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards() as BoardState
    const cards = state.boards.flatMap((board) => board.cards)
    const focused = cards.find((card) => card.title === '继续上次推进')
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
    // Batch-created documents can share updated_at. Match the ID tie-break to recency.
    const notes: BoardCard[] = Array.from({ length: 6 }, (_, index) => ({
      ...template,
      id: `recent-note-${index}`, parentId: null, title: `最近笔记 ${index + 1}`, titleAutoGenerated: false,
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
    await window.api.createCards([...notes.reverse(), ...oldTasks])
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
  await expect(suggestions.getByText('继续上次推进', { exact: true })).toBeVisible()
  await mainPage.getByRole('button', { name: /长期规划/ }).click()
  await expect(suggestions.getByText('保持推荐稳定', { exact: true })).toBeVisible()
  await expect(suggestions.first().locator('.now-card-reasons em').first()).toBeVisible()

  const todayTitle = await suggestions.first().locator('.now-card-title').innerText()
  await suggestions.first().getByRole('button', { name: '加入今天' }).click()
  const todayCard = mainPage.locator('.now-today-list > .card-item')
  await expect(todayCard.getByText(todayTitle, { exact: true })).toBeVisible()
  await expect(mainPage.locator('.today-card-preview')).toHaveCount(0)
  await todayCard.hover()
  await expect(todayCard.getByRole('button', { name: '移出今天' })).toBeVisible()
  await expect(todayCard.locator('[aria-label="上移"], [aria-label="下移"]')).toHaveCount(0)
  await expect.poll(async () => mainPage.evaluate(async () =>
    (await window.api.loadBoards()).pageFilterSettings.nowTodayCardIds.length
  )).toBe(1)

  await mainPage.getByRole('button', { name: /临时急事/ }).click()
  const skippedTitle = await suggestions.first().locator('.now-card-title').innerText()
  await suggestions.first().hover()
  await suggestions.first().getByRole('button', { name: '跳过' }).click()
  await mainPage.getByRole('button', { name: '今天跳过' }).click()
  await expect(mainPage.getByText(skippedTitle, { exact: true })).toHaveCount(0)
  await expect(mainPage.getByRole('button', { name: '撤销', exact: true })).toBeVisible()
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
  // The isolated fixture collects timings before terminating Electron.
})

test('clicking a recent note in the current project opens its detail over Today', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  await mainPage.getByRole('textbox', { name: '项目名称' }).fill('笔记跳转测试')
  await mainPage.getByRole('textbox', { name: '项目名称' }).press('Enter')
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
  const detail = mainPage.locator('.note-card-edit-modal')
  await expect(detail.locator('.note-block-prosemirror')).toBeVisible()
  await expect(detail.getByRole('textbox', { name: '笔记标题' })).toHaveValue('最近笔记 1')
  await expect(mainPage.locator('.notes-title-row.active')).not.toBeVisible()
  await mainPage.keyboard.press('Escape')
  await expect(detail).toHaveCount(0)
  await expect(mainPage.locator('.now-recent-notes')).toBeVisible()
})

test('clicking a recent note from another project keeps Today open', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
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

  const detail = mainPage.locator('.note-card-edit-modal')
  await expect(detail.locator('.note-block-prosemirror')).toBeVisible()
  await expect(detail.getByRole('textbox', { name: '笔记标题' })).toHaveValue('跨项目最近笔记')
  await expect(mainPage.locator('.notes-title-row.active')).not.toBeVisible()
  await mainPage.keyboard.press('Escape')
  await expect(detail).toHaveCount(0)
  await expect(mainPage.locator('.now-recent-notes')).toBeVisible()
})

test('clicking a recent note that became deleted locates it in Data Management', async ({ mainPage }) => {
  await createTestProject(mainPage)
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
  await createTestProject(mainPage)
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
  await createTestProject(mainPage)
  const titles = ['整理记录', '复盘计划', '更新清单']
  for (const title of titles) await createTask(mainPage, title)
  const ids = await mainPage.evaluate(async titles => {
    const cards = (await window.api.loadBoards()).boards.flatMap(board => board.cards)
    const ids = titles.map(title => cards.find(card => card.title === title)!.id)
    await window.api.recordFocusCredit({
      id: crypto.randomUUID(), targetType: 'card', targetId: ids[0],
      projectId: null, completedAt: new Date().toISOString(), minutes: 5, pomodoros: 0
    })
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
  const focus = rows.first().locator('.focus-action.has-value')
  await expect(focus.locator('svg')).toBeVisible()
  await expect(focus).toHaveText('')
  await expect(rows.first().locator('.today-focus-value')).toHaveText('5m')
  await expect(rows.first().locator('.today-focus-value')).toBeVisible()
  await expect(focus).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await focus.hover()
  await expect(focus).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await focus.click()
  await expect(mainPage.locator('.card-focus-panel')).toBeVisible()
  await mainPage.keyboard.press('Escape')
  await expect(mainPage.locator('.card-focus-panel')).toHaveCount(0)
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
  await expect(rows.locator('[aria-label="上移"], [aria-label="下移"]')).toHaveCount(0)
  await expect(actions.getByRole('button', { name: '在项目中定位' })).toBeVisible()
  const remove = actions.getByRole('button', { name: '移出今天' })
  await expect(remove).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await remove.hover()
  await expect(remove).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await remove.click()
  await expect(labels).toHaveText([titles[1], titles[0]])
  await rows.first().evaluate(row => { row.style.width = '210px' })
  await rows.first().hover()
  await actions.getByRole('button', { name: '在项目中定位' }).click()
  await expect(mainPage.locator('.boards-stage').getByText(titles[1], { exact: true })).toBeVisible()
  await expect(mainPage.locator('.boards-stage .card-item.current-page-focus')).toHaveAttribute('data-page-focus-id', ids[1])
})

test('Today locates and selects a child outside the first page of a different project', async ({ mainPage, electronApp }) => {
  await createTestProject(mainPage)
  await createTask(mainPage, '第一张')
  await mainPage.evaluate(async () => {
    const first = (await window.api.loadBoards()).boards.flatMap(board => board.cards).find(c => c.title === '第一张')!
    const roots = Array.from({length: 82}, (_, i) => ({
      ...first, id: 'today-root-' + i, title: '任务' + i, sort: first.sort + i + 1
    }))
    await window.api.createCards(roots)
    await window.api.createCards([{ ...first, id: 'today-target', title: '目标子任务', parentId: roots[81].id }])
    const date = new Date()
    const key = [date.getFullYear(), date.getMonth()+1, date.getDate()].map(part => String(part).padStart(2,'0')).join('-')
    await window.api.patchPageFilterSettings({ nowTodayDate: key, nowTodayCardIds: ['today-target'] })
  })
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const title = mainPage.getByRole('textbox', { name: '项目名称' })
  await title.fill('当前项目')
  await title.press('Enter')
  await expect(mainPage.locator('.project-bar .project-tab.active')).toContainText('当前项目')
  await mainPage.reload()
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const today = mainPage.locator('.now-today-list > .card-item', { hasText: '目标子任务' })
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const key = 'cards:load-context'
    const load = handlers.get(key)!
    let attempts = 0
    handlers.set(key, (event, id) => {
      if (id === 'today-target') {
        if (++attempts === 1) throw new Error('simulated context failure')
        if (attempts === 2) return null
      }
      return load(event, id)
    })
  })
  for (let attempt = 0; attempt < 2; attempt++) {
    await today.hover()
    await today.getByRole('button', { name: '在项目中定位' }).click()
    const error = mainPage.getByText(attempt ? '目标已删除、归档或暂时不可访问。' : '无法定位卡片，请重试。')
    await expect(error).toBeVisible()
    await expect(today).toBeVisible()
    await expect(error).toBeHidden()
  }
  await today.hover()
  await today.getByRole('button', { name: '在项目中定位' }).click()
  const target = mainPage.locator('.boards-stage [data-page-focus-id="today-target"]')
  await expect(target).toHaveClass(/search-located-target/)
  await expect(target).not.toHaveClass(/search-located-target/)
  await expect(target).toBeInViewport()
  await expect(target).toHaveClass(/current-page-focus/)
  await expect(target).toHaveAttribute('aria-current', 'true')
  await mainPage.keyboard.press('ControlOrMeta+E')
  await expect(target.locator('textarea.card-inline-input')).toBeFocused()
})

test('Recommendations stay stable during Today additions and removals', async ({ mainPage }) => {
  await createTestProject(mainPage)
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
  const first = await titles.first().innerText()
  await mainPage.evaluate(() => {
    const samples: number[][] = []
    let frame = 0
    const measure = () => {
      const next = [document.querySelectorAll('.now-card.suggestion').length,
        document.querySelectorAll('.now-today-list > .card-item').length,
        document.querySelector('.now-recent-notes')?.getBoundingClientRect().top ?? -1]
      if (String(next) !== String(samples.at(-1))) samples.push(next)
      frame = requestAnimationFrame(measure)
    }
    measure()
    Reflect.set(window, 'readTodayFrames', () => { cancelAnimationFrame(frame); return samples })
  })
  await mainPage.locator('.now-add-today-action').first().click()
  const rows = mainPage.locator('.now-today-list > .card-item')
  await expect(rows).toHaveCount(1)
  await expect(titles.first()).not.toHaveText(first)
  await expect(titles).toHaveCount(6)
  await rows.first().hover()
  await rows.first().getByRole('button', { name: '移出今天' }).click()
  await expect(rows).toHaveCount(0)
  await expect.poll(() => mainPage.evaluate(async () =>
    (await window.api.loadBoards()).pageFilterSettings.nowTodayCardIds)).toEqual([])
  await expect(mainPage.locator('.now-suggestions-panel')).toHaveAttribute('aria-busy', 'false')
  const frames = await mainPage.evaluate(async () => {
    await new Promise(requestAnimationFrame)
    return Reflect.get(window, 'readTodayFrames')() as number[][]
  })
  expect(frames).toEqual([[6, 0, frames[0][2]], [6, 1, frames[0][2]], [6, 0, frames[0][2]]])
})

test('Today restores the suggestion after repeated failed writes and accepts a retry', async ({ mainPage, electronApp }) => {
  await createTestProject(mainPage)
  await createTask(mainPage, '重试任务')
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  const suggestion = mainPage.locator('.now-card.suggestion').filter({ hasText: '重试任务' })
  await expect(suggestion).toBeVisible()
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const key = 'boards:patch-page-filter-settings'
    const save = handlers.get(key)!
    let failures = 2
    handlers.set(key, (event, patch) => {
      if ((patch as { nowTodayCardIds?: string[] }).nowTodayCardIds && failures-- > 0) throw new Error('simulated write failure')
      return save(event, patch)
    })
  })
  const rows = mainPage.locator('.now-today-list > .card-item')
  for (let attempt = 0; attempt < 2; attempt++) {
    await suggestion.locator('.now-add-today-action').click()
    await expect(mainPage.getByText('今天要做未保存')).toBeVisible()
    await expect(rows).toHaveCount(0)
    await expect(suggestion).not.toHaveAttribute('inert', '')
    await mainPage.locator('.app-dialog-popover-actions button').last().click()
  }
  await suggestion.locator('.now-add-today-action').click()
  await expect(rows).toHaveCount(1)
  await expect(suggestion).toHaveCount(0)
  await expect(mainPage.getByText('今天要做未保存')).toHaveCount(0)
  await expect.poll(() => mainPage.evaluate(async () =>
    (await window.api.loadBoards()).pageFilterSettings.nowTodayCardIds)).toHaveLength(1)
})

for (const source of ['Reminder center', 'System reminder'] as const) test(`${source} locates and selects a child outside the first page of a different project`, async ({ mainPage, electronApp }) => {
  await createTestProject(mainPage)
  await createTask(mainPage, '第一张')
  await mainPage.evaluate(async () => {
    const first = (await window.api.loadBoards()).boards.flatMap(board => board.cards).find(c => c.title === '第一张')!
    const roots = Array.from({length: 82}, (_, i) => ({
      ...first, id: 'today-root-' + i, title: '任务' + i, sort: first.sort + i + 1
    }))
    await window.api.createCards(roots)
    await window.api.createCards([{ ...first, id: 'today-target', title: '目标子任务', parentId: roots[81].id }])
    await window.api.saveCardReminderSettings('today-target', [{ anchor: 'at', offsetMinutes: 0, at: '2099-01-01T08:00:00.000Z' }])
  })
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const title = mainPage.getByRole('textbox', { name: '项目名称' })
  await title.fill('当前项目')
  await title.press('Enter')
  await expect(mainPage.locator('.project-bar .project-tab.active')).toContainText('当前项目')
  await mainPage.reload()
  await mainPage.locator('.nav-button[aria-label="今天"]').click()
  if (source === 'Reminder center') {
    await mainPage.getByRole('button', { name: '提醒中心' }).click()
    await mainPage.getByRole('button', { name: '即将提醒' }).click()
    await mainPage.locator('.reminder-target', { hasText: '目标子任务' }).click()
  } else {
    const win = await electronApp.browserWindow(mainPage)
    await win.evaluate(w => w.webContents.send('reminder:open-card', 'missing', 'open'))
    await expect(mainPage.getByText('目标已删除、归档或暂时不可访问。')).toBeVisible()
    await win.evaluate(w => w.webContents.send('reminder:open-card', 'today-target', 'open', 'card'))
  }
  const target = mainPage.locator('.boards-stage [data-page-focus-id="today-target"]')
  await expect(target).toBeInViewport()
  await expect(target).toHaveClass(/current-page-focus/)
  await expect(target).toHaveAttribute('aria-current', 'true')
})
