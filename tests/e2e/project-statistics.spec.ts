import { test, expect, createTestProject } from './fixtures'

test('project and kanban headers share a scoped statistics refresh after creation', async ({ electronApp, mainPage: page }) => {
  await createTestProject(page)
  await page.getByRole('button', { name: '＋ 添加看板' }).click()
  await page.getByRole('textbox', { name: '重命名看板' }).press('Enter')
  const columns = page.locator('.board-column')
  await expect.poll(() => columns.count()).toBeGreaterThan(1)
  const target = columns.last()
  const id = await target.getAttribute('data-page-focus-id')
  // Replace only the aggregate read in this disposable Electron process.
  // Real creation, IPC notifications and focus still run end to end.
  await electronApp.evaluate(({ ipcMain }) => {
    const requests: string[][] = []
    Object.assign(globalThis, { statisticsRequests: requests })
    ipcMain.removeHandler('boards:load-statistics')
    ipcMain.handle('boards:load-statistics', async (_, ids: string[]) => {
      requests.push(ids)
      const sequence = requests.length
      if (sequence === 3) await new Promise<void>(resolve => Object.assign(globalThis, { releaseStatistics: resolve }))
      return Object.fromEntries(ids.map(key => [key, {
        cardCount: 100 + sequence, noteCardCount: 0, cardFocusMinutes: 0, cardPomodoroCount: 0
      }]))
    })
  })
  const requests = () => electronApp.evaluate(() => Reflect.get(globalThis, 'statisticsRequests') as string[][])
  await page.reload()
  await expect(target.locator('.board-count')).toHaveText(/^10\d$/)
  await expect(columns.first().locator('.board-count')).toHaveText(/^10\d$/)
  const previous = await columns.first().locator('.board-count').innerText()
  const before = (await requests()).length
  await page.evaluate(() => {
    const changes: string[] = []
    Object.assign(window, { createdBoardChanges: changes })
    window.addEventListener('yishankanban:entities-changed', event => {
      for (const change of (event as CustomEvent).detail) {
        if (change.entityType === 'board' && change.operation === 'patch' && change.fields?.includes('filter')) changes.push(change.entityId)
      }
    })
  })
  await target.locator('.add-card').click()
  await expect(page.locator('input.card-inline-input')).toBeFocused()
  await expect(target.locator('.board-count')).toHaveText(String(101 + before))
  expect((await requests()).slice(before)).toEqual([[id]])
  await expect(columns.first().locator('.board-count')).toHaveText(previous)
  expect(before).toBe(1)
  expect(await page.evaluate(() => Reflect.get(window, 'createdBoardChanges'))).toEqual([])

  // Invalidate again while a read is stalled. The obsolete count must never paint.
  await page.evaluate(boardId => {
    const count = document.querySelectorAll('.board-column .board-count')
    const seen: string[] = []
    const node = count[count.length - 1]
    new MutationObserver(() => seen.push(node.textContent || '')).observe(node, { subtree: true, childList: true, characterData: true })
    const invalidate = () => window.dispatchEvent(new CustomEvent('yishankanban:entities-changed', {
      detail: [{ entityType: 'board', entityId: boardId, operation: 'patch', fields: ['status'] }]
    }))
    Object.assign(window, { seen, invalidate })
    invalidate()
  }, id)
  await expect.poll(async () => (await requests()).length).toBe(3)
  await page.evaluate(() => { Reflect.get(window, 'invalidate')(); Reflect.get(window, 'invalidate')() })
  await electronApp.evaluate(() => Reflect.get(globalThis, 'releaseStatistics')())
  await expect(target.locator('.board-count')).toHaveText('104')
  expect(await page.evaluate(() => Reflect.get(window, 'seen'))).not.toContain('103')
  expect((await requests()).slice(2)).toEqual([[id], [id]])
})

test('creation still reveals a hidden task without changing unrelated filters', async ({ mainPage: page }) => {
  await createTestProject(page)
  await page.getByRole('button', { name: '＋ 添加看板' }).click()
  await page.getByRole('textbox', { name: '重命名看板' }).press('Enter')
  const target = page.locator('.board-column').last()
  const id = await target.getAttribute('data-page-focus-id')
  const filter = await page.evaluate(async boardId => {
    const board = (await window.api.loadBoards()).boards.find(item => item.id === boardId)!
    const next = { ...board.filter, waiting: false, in_progress: false, done: true }
    await window.api.patchBoard(board.id, { filter: next })
    return next
  }, id)
  await page.reload()
  await target.locator('.add-card').click()
  await expect(target.locator('input.card-inline-input')).toBeFocused()
  expect(await page.evaluate(async boardId => (await window.api.loadBoards()).boards
    .find(board => board.id === boardId)?.filter, id)).toEqual({ ...filter, waiting: true, in_progress: true })
})

test('creating a card leaves the other kanban committed props and note groups intact', async ({ mainPage: page, electronApp }) => {
  await createTestProject(page)
  await page.getByRole('button', { name: '＋ 添加看板' }).click()
  await page.getByRole('textbox', { name: '重命名看板' }).press('Enter')
  const columns = page.locator('.board-column')
  await expect(columns).toHaveCount(2)
  const other = columns.first()
  const target = columns.last()
  await other.locator('.add-card').click()
  const sibling = page.locator('input.card-inline-input')
  await sibling.fill('不应刷新')
  await sibling.press('Enter')
  await expect(other.locator('.card-item')).toContainText('不应刷新')
  const id = await other.getAttribute('data-page-focus-id')
  await electronApp.evaluate(({ ipcMain }) => {
    const reads: string[] = []
    Object.assign(globalThis, { groupReads: reads })
    ipcMain.removeHandler('notes:load-task-groups')
    ipcMain.handle('notes:load-task-groups', (_, id) => { reads.push(id); return [] })
  })
  await page.reload()
  await expect.poll(() => electronApp.evaluate(() => Reflect.get(globalThis, 'groupReads').length)).toBeGreaterThanOrEqual(2)
  await expect(other.locator('.card-item')).toContainText('不应刷新')
  await expect(other.locator('.board-count')).toHaveText('1')
  await expect(target.locator('.board-count')).toHaveText('0')
  const before = await electronApp.evaluate(() => Reflect.get(globalThis, 'groupReads').length)
  // React updates the host props pointer on a commit even when the DOM text is identical.
  await other.evaluate(element => {
    const key = Object.keys(element).find(name => name.startsWith('__reactProps$'))
    if (!key) throw Error('React host props unavailable')
    const saved = Reflect.get(element, key)
    Object.assign(window, { otherUnchanged: () => element.isConnected && saved === Reflect.get(element, key) })
  })
  await target.locator('.add-card').click()
  await expect(page.locator('input.card-inline-input')).toBeFocused()
  await expect(target.locator('.board-count')).toHaveText('1')
  expect(await electronApp.evaluate((_, n) => Reflect.get(globalThis, 'groupReads').slice(n), before)).not.toContain(id)
  expect(await page.evaluate(() => Reflect.get(window, 'otherUnchanged')())).toBe(true)
})
