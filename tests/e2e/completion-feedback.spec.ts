import { expect, test } from './fixtures'
import { cardFixture } from '../contracts/cardFixture'

async function createTestProject(page: import('@playwright/test').Page): Promise<void> {
  await page.getByRole('button', { name: '添加项目' }).click()
  const title = page.getByRole('textbox', { name: /项目名称|重命名项目/ })
  await title.fill('完成反馈测试')
  await title.press('Enter')
}

test('completion feedback ends promptly without a second hierarchy read', async ({ mainPage: page, electronApp }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(b => b.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(cards => window.api.createCards(cards), Array.from({ length: 100 }, (_, i) =>
    cardFixture({ id: 'finish-' + i, title: '完成测试' + i, boardId, sort: i })))
  await page.reload()
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const reads: string[] = []
    Object.assign(globalThis, { completionReads: reads })
    for (const channel of ['cards:load-execution-context', 'cards:load-hierarchy-summary', 'cards:patch']) {
      const handle = handlers.get(channel)!
      handlers.set(channel, async (...args) => {
        const start = Date.now()
        const value = await handle(...args)
        reads.push(channel + ' ' + (Date.now() - start))
        return value
      })
    }
  })
  const times: number[] = []
  for (let i = 0; i < 3; i++) {
    const card = page.locator('[data-page-focus-id="finish-' + i + '"]')
    await expect(card.locator('.status-check')).toBeEnabled()
    const elapsed = await card.evaluate(element => new Promise<number>(resolve => {
      const start = performance.now()
      const observer = new MutationObserver(() => {
        if (element.isConnected) return
        observer.disconnect()
        resolve(performance.now() - start)
      })
      observer.observe(document.body, { childList: true, subtree: true })
      element.querySelector<HTMLButtonElement>('.status-check')!.click()
    }))
    times.push(Math.round(elapsed))
  }
  const reads: string[] = await electronApp.evaluate(() => Reflect.get(globalThis, 'completionReads'))
  console.log({ times, reads })
  expect(reads.filter(r => r.startsWith('cards:load-hierarchy-summary'))).toHaveLength(0)
  console.log('PERF mac.completion n=3 max=' + Math.max(...times))
  expect(Math.max(...times)).toBeLessThanOrEqual(400)
})

test('both delete surfaces open with neutral focus and retain keyboard navigation', async ({ mainPage: page }) => {
  await createTestProject(page)
  await page.locator('.add-card').first().click()
  const input = page.getByRole('textbox', { name: '编辑卡片标题' })
  await input.fill('测试删除焦点')
  await input.press('Enter')
  const card = page.locator('.card-item', { hasText: '测试删除焦点' })
  for (const viaMenu of [true, false]) {
    await card.hover()
    if (viaMenu) {
      await card.locator('.card-edit-button').click()
      await page.locator('.card-management-popover').getByRole('button', { name: '删除卡片' }).click()
    } else await card.locator('.delete-card-action > button').click()
    const dialog = page.getByRole('dialog', { name: '确认删除卡片' })
    await expect(dialog).toBeFocused()
    await expect(dialog).toHaveCSS('outline-style', 'none')
    await page.keyboard.press('Enter')
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(card).toBeVisible()
    await page.keyboard.press('Escape')
  }
})

test('completion still checks unfinished descendants and cancelling keeps the task', async ({ mainPage: page }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(cards => window.api.createCards(cards), [
    cardFixture({ id: 'parent', boardId }), cardFixture({ id: 'child', parentId: 'parent', boardId })
  ])
  await page.reload()
  const parent = page.locator('.card-item[data-page-focus-id="parent"]')
  await parent.locator('.status-check').first().click()
  const dialog = page.getByRole('dialog', { name: '仍有未完成的子卡片' })
  await expect(dialog).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(parent).toHaveClass(/status-in_progress/)
  expect(await page.evaluate(async () => (await window.api.loadCardEntities(['parent']))[0].status)).toBe('in_progress')
})

test('slow completion hides a filtered leaf temporarily and restores it on failure', async ({ mainPage: page, electronApp }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(b => b.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(cards => window.api.createCards(cards), [
    cardFixture({ id: 'stable-parent', boardId, sort: 1 }),
    cardFixture({ id: 'pending-leaf', boardId, sort: 2 })
  ])
  await page.evaluate(card => window.api.createCards([card]), cardFixture({
    id: 'stable-child', boardId, parentId: 'stable-parent', sort: 1
  }))
  await page.reload()
  const row = page.locator('[data-page-focus-id="pending-leaf"]')
  await expect(row.locator('.status-check.in_progress')).toBeEnabled()
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const gate = new Promise<void>(resolve => Object.assign(globalThis, { releaseCompletion: resolve }))
    handlers.set('cards:patch', async () => {
      await gate
      throw new Error('simulated write failure')
    })
  })
  const parent = page.locator('[data-page-focus-id="stable-parent"]')
  const child = page.locator('[data-page-focus-id="stable-child"]')
  await expect(child).toBeVisible()
  await row.locator('.status-check').click()
  try {
    await expect(row).toHaveCount(0, { timeout: 1000 })
    // User actions taken after the optimistic removal must survive rollback.
    await parent.locator('.child-collapse-toggle').first().click()
    await expect(child).toBeHidden()
    await parent.click({ position: { x: 42, y: 2 } })
    await expect(parent).toHaveAttribute('aria-current', 'true')
  } finally {
    await electronApp.evaluate(() => Reflect.get(globalThis, 'releaseCompletion')())
  }
  await expect(row.locator('.status-check.in_progress')).toBeEnabled()
  await expect(parent).toHaveAttribute('aria-current', 'true')
  await expect(child).toBeHidden()
  await expect(parent.locator('.child-collapse-toggle').first()).not.toHaveClass(/expanded/)
})

test('continuous completion keeps adjacent rows mounted on every sampled frame', async ({ mainPage: page, electronApp }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(b => b.projectId === state.lastProjectId)!.id
  })
  await page.evaluate(cards => window.api.createCards(cards), Array.from({ length: 180 }, (_, i) =>
    cardFixture({ id: 'stable-' + i, title: '稳定性测试' + i, boardId, sort: i })))
  await page.reload()
  const anchor = page.locator('[data-page-focus-id="stable-4"]')
  await expect(anchor.locator('.status-check.in_progress')).toBeEnabled()
  await anchor.evaluate(row => {
    const list = row.closest<HTMLElement>('.cards-list')!
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 8
  })
  await expect(anchor).toBeInViewport()
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const counts = { writes: 0, hierarchy: 0, shells: 0, pages: 0 }
    Object.assign(globalThis, { stabilityCounts: counts })
    for (const [op, key] of [['cards:patch', 'writes'], ['cards:load-hierarchy-summary', 'hierarchy'],
      ['boards:load-project-board-shells', 'shells'], ['boards:load-card-page', 'pages']] as const) {
      const handler = handlers.get(op)
      if (!handler) throw Error('Missing ' + op)
      handlers.set(op, async (...args) => {
        counts[key]++
        if (key === 'writes') await new Promise(resolve => setTimeout(resolve, 180))
        return handler(...args)
      })
    }
  })
  const sample = await anchor.evaluate(async row => {
    const list = row.closest<HTMLElement>('.cards-list')!
    const scroll = list.scrollTop
    const initial = row.getBoundingClientRect()
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const stats = { frames: 0, blank: 0, busy: 0, remount: 0, drift: 0, scroll, responses: [] as number[], removals: [] as number[] }
    function inspect(): void {
      stats.frames++
      if (!row.isConnected || !list.isConnected) stats.remount++
      const rect = row.getBoundingClientRect()
      if (!rect.height || !row.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) stats.blank++
      if (document.querySelector('.project-switch-status, .boards-stage[aria-busy="true"]')) stats.busy++
      stats.drift = Math.max(stats.drift, Math.abs(scroll - list.scrollTop), Math.abs(rect.top - initial.top),
        Math.abs(rect.left - initial.left), Math.abs(rect.width - initial.width), Math.abs(rect.height - initial.height))
    }
    for (const id of [5, 6, 7]) {
      const target = list.querySelector<HTMLElement>('[data-page-focus-id="stable-' + id + '"]')!
      const button = target.querySelector<HTMLButtonElement>('.status-check.in_progress')!
      const start = performance.now()
      button.click()
      let responded = false
      do {
        await frame()
        inspect()
        if (button.classList.contains('done') && !responded) {
          stats.responses.push(Math.round(performance.now() - start))
          responded = true
        }
        if (performance.now() - start > 3000) throw Error('Completion did not settle')
      } while (target.isConnected)
      stats.removals.push(Math.round(performance.now() - start))
    }
    const until = performance.now() + 300
    do { await frame(); inspect() } while (performance.now() < until)
    return stats
  })
  const counts = await electronApp.evaluate(() => Reflect.get(globalThis, 'stabilityCounts'))
  console.log('PERF mac.stability n=3 frames=' + sample.frames + ' firstMS=' + sample.responses.join(',')
    + ' removedMS=' + sample.removals.join(',') + ' drift=' + sample.drift + ' blank=' + sample.blank
    + ' remount=' + sample.remount + ' busy=' + sample.busy + ' writes=' + counts.writes + ' pages=' + counts.pages)
  expect(sample.scroll).toBeGreaterThan(0)
  expect(sample.frames).toBeGreaterThan(3)
  expect(sample).toMatchObject({ blank: 0, busy: 0, remount: 0 })
  expect(sample.drift).toBeLessThanOrEqual(1)
  expect(sample.responses).toHaveLength(3)
  expect(sample.removals).toHaveLength(3)
  expect(Math.max(...sample.removals)).toBeLessThanOrEqual(400)
  expect(Math.max(...sample.responses)).toBeLessThanOrEqual(100)
  expect(counts).toEqual({ writes: 3, hierarchy: 0, shells: 0, pages: 0 })
  await expect.poll(() => page.evaluate(async () => {
    const cards = (await window.api.loadBoards()).boards.flatMap(b => b.cards)
    return cards.filter(c => ['stable-5', 'stable-6', 'stable-7'].includes(c.id) && c.status === 'done').length
  })).toBe(3)
})
