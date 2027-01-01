import { cardFixture } from '../contracts/cardFixture'
import { expect, test, createTestProject } from './fixtures'
import { DatabaseSync } from 'node:sqlite'

test('enabling recurrence from a query-backed Today card saves the rule before its instances', async ({ mainPage, electronApp }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await projectTitle.fill('现在重复测试')
  await projectTitle.press('Enter')

  await mainPage.locator('.add-card').click()
  const titleInput = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await titleInput.fill('从现在开启重复')
  await titleInput.press('Enter')

  const cardId = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    const card = state.boards.flatMap((kanban) => kanban.cards).find((candidate) => candidate.title === '从现在开启重复')
    if (!card) throw new Error('Test card was not persisted')
    await window.api.patchCard(card.id, {
      flagged: true,
      dueAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }, card.recordVersion)
    return card.id
  })

  await mainPage.getByRole('button', { name: '今天', exact: true }).click()
  const suggestion = mainPage.locator('.now-card.suggestion', { hasText: '从现在开启重复' })
  await suggestion.getByRole('button', { name: '加入今天' }).click()
  const nowCard = mainPage.locator('.now-today-list .card-item', { hasText: '从现在开启重复' })
  await expect(nowCard).toBeVisible()

  // Simulate an update that advances SQLite without refreshing Now's bounded
  // query cache. Structural edits must rebase on this authoritative row.
  const databasePath = await mainPage.evaluate(async () => (await window.api.getDatabaseInfo()).path)
  const database = new DatabaseSync(databasePath)
  database.prepare(`
    UPDATE cards
    SET content = ?, record_version = record_version + 1
    WHERE id = ?
  `).run('并发写入后仍应保留', cardId)
  database.close()

  await nowCard.hover()
  await nowCard.getByRole('button', { name: '编辑卡片', exact: true }).click()
  const editor = mainPage.getByRole('menu', { name: '卡片管理' })
  const repeat = editor.getByRole('checkbox', { name: '重复' })
  await expect(repeat).not.toBeChecked()
  await repeat.click()
  await expect(repeat).toBeChecked()
  await mainPage.locator('.repeat-preview summary').click()
  await expect(mainPage.locator('.repeat-preview > div')).toHaveCount(4)
  await expect(mainPage.getByText('过期自动暂停', { exact: true })).toBeVisible()

  await editor.locator('.repeat-row select').selectOption('minute')
  await editor.locator('.repeat-row select').selectOption('day')
  await editor.getByLabel('重复次数').fill('3')
  await expect(editor.getByLabel('错过时')).toHaveCount(0)
  await editor.getByLabel('结束日期').fill('2099-12-31')
  await mainPage.waitForTimeout(1600)
  const draft = await mainPage.evaluate(async id => (await window.api.loadCardEntities([id]))[0], cardId)
  expect(draft.repeatEnabled).toBe(false)
  await mainPage.keyboard.press('Escape')
  await expect(editor).toBeHidden()
  await expect.poll(() => mainPage.evaluate(async (id) => {
    const [card] = await window.api.loadCardEntities([id])
    return card ? { repeatEnabled: card.repeatEnabled, cardType: card.cardType, content: card.content } : null
  }, cardId)).toEqual({
    repeatEnabled: true,
    cardType: 'recurrence_rule',
    content: '并发写入后仍应保留'
  })
  await expect(mainPage.getByText('卡片保存失败，请重试', { exact: true })).toHaveCount(0)

  await expect.poll(() => mainPage.evaluate(async (id) => {
    const context = await window.api.loadCardContext(id)
    return context?.board.cards.filter((card) => card.generatedByRuleId === id).length || 0
  }, cardId)).toBeGreaterThan(0)
  await expect.poll(() => mainPage.evaluate(async id => {
    const [rule] = await window.api.loadCardEntities([id])
    return JSON.parse(rule.repeatPolicy || '{}')
  }, cardId)).toEqual({ count: 3, date: '2099-12-31' })
  // This regression intentionally mutates the live SQLite file from a second
  // connection to simulate an unseen concurrent writer. Dispose the isolated
  // window directly after verification instead of invoking the normal draft
  // flush handshake against that artificial version skew.
  await electronApp.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.destroy()
  })
})

test('pinned details are read-only and normal deletion affects only this occurrence', async ({ mainPage }) => {
  await createTestProject(mainPage)
  const boardId = await mainPage.evaluate(async () => {
    const state = await window.api.loadBoards()
    return state.boards.find(board => board.projectId === state.lastProjectId)!.id
  })
  const start = new Date(Date.now() - 60000).toISOString()
  await mainPage.evaluate(cards => window.api.createCards(cards), [
    cardFixture({ id: 'rule', boardId, repeatEnabled: true, repeatStart: start, repeatUnit: 'day', cardType: 'recurrence_rule', isDirectory: true }),
    cardFixture({ id: 'once', boardId, parentId: 'rule', generatedByRuleId: 'rule', repeatInstance: true, triggerAt: start, title: '本次任务' })
  ])
  await mainPage.reload()
  const badge = mainPage.locator('[data-page-focus-id="once"]').getByRole('button', { name: '重复任务子卡片详情' })
  await badge.click()
  const skip = mainPage.getByRole('button', { name: '跳过本次' })
  await expect(mainPage.getByText('该卡片为重复任务子卡片')).toBeVisible()
  await expect(mainPage.locator('.repeat-instance-popover p').filter({ hasText: '重复规则 ID' }).locator('b')).toHaveText('rule')
  await expect(skip).toHaveCount(0)
  await mainPage.keyboard.press('Escape')
  const row = mainPage.locator('[data-page-focus-id="once"]')
  await row.hover()
  await row.getByRole('button', { name: '删除', exact: true }).click()
  const dialog = mainPage.getByRole('dialog', { name: '确认删除卡片' })
  await expect(dialog).toContainText('后续任务不受影响')
  await dialog.getByRole('button', { name: '确认删除' }).click()
  const read = () => mainPage.evaluate(async () => {
    // A rule's visible child page omits deleted occurrences.
    const cards = await window.api.loadCardEntities(['rule', 'once'])
    return [cards.find(c => c.id === 'rule')?.repeatEnabled, cards.find(c => c.id === 'once')?.status]
  })
  await expect.poll(read).toEqual([true, 'deleted'])
  await mainPage.keyboard.press('ControlOrMeta+Z')
  await expect.poll(read).toEqual([true, 'in_progress'])
  await mainPage.keyboard.press('ControlOrMeta+Shift+Z')
  await expect.poll(read).toEqual([true, 'deleted'])
})

test('repeat configuration only commits on menu exit, including trigger toggle and outside click', async ({ mainPage: page }) => {
  await createTestProject(page)
  await page.locator('.add-card').first().click()
  const input = page.getByRole('textbox', { name: '编辑卡片标题' })
  await input.fill('规则预览')
  await input.press('Enter')
  const card = page.locator('.card-item', { hasText: '规则预览' }).first()
  const id = (await card.getAttribute('data-page-focus-id'))!
  const read = () => page.evaluate(async id => (await window.api.loadCardEntities([id]))[0], id)
  const edit = card.locator('.card-edit-button').first()
  const menu = page.locator('.card-management-popover')
  const repeat = menu.locator('.repeat-enabled-toggle input')
  const interval = menu.locator('.repeat-row input')
  const open = async () => {
    await card.hover()
    await edit.click()
    await expect(menu).toBeVisible()
  }
  await open()
  const initial = await read()
  await repeat.check()
  await interval.fill('17')
  await repeat.uncheck()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  expect((await read()).recordVersion).toBe(initial.recordVersion)

  await open()
  await repeat.check()
  await menu.locator('.repeat-row select').selectOption('minute')
  await interval.fill('11')
  await menu.getByLabel('触发后的秒数').fill('45')
  expect((await read()).repeatEnabled).toBe(false)
  await edit.click({ force: true })
  await expect(menu).toBeHidden()
  await expect.poll(async () => (await read()).repeatInterval).toBe(11)
  const saved = await read()
  expect(saved.repeatEnabled).toBe(true)
  expect(new Date(saved.repeatStart!).getSeconds()).toBe(45)

  await open()
  await interval.fill('2')
  await interval.fill('15')
  expect((await read()).repeatInterval).toBe(11)
  await page.mouse.click(3, 3)
  await expect(menu).toBeHidden()
  await expect.poll(async () => (await read()).repeatInterval).toBe(15)
})

test('failed repeat commit leaves the task untouched and retry uses only the final settings', async ({ mainPage: page, electronApp }) => {
  await createTestProject(page)
  await page.locator('.add-card').first().click()
  const input = page.getByRole('textbox', { name: '编辑卡片标题' })
  await input.fill('规则重试')
  await input.press('Enter')
  const card = page.locator('.card-item', { hasText: '规则重试' }).first()
  const id = (await card.getAttribute('data-page-focus-id'))!
  const read = () => page.evaluate(async id => (await window.api.loadCardEntities([id]))[0], id)
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const channel = 'cards:apply-mutation-batch'
    const save = handlers.get(channel)!
    handlers.set(channel, (...args) => {
      const batch = args[1] as { patches: Array<{ patch: { repeatEnabled?: boolean } }> }
      if (!batch.patches.some(item => item.patch.repeatEnabled)) return save(...args)
      handlers.set(channel, save)
      throw new Error('Simulated repeat write failure')
    })
  })
  for (const count of [6, 9]) {
    await card.hover()
    await card.locator('.card-edit-button').first().click()
    const menu = page.locator('.card-management-popover')
    await menu.locator('.repeat-enabled-toggle input').check()
    await menu.locator('.repeat-row input').fill(String(count))
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    if (count === 6) {
      await expect(page.getByText('卡片保存失败，请重试', { exact: true }).first()).toBeVisible()
      expect((await read()).repeatEnabled).toBe(false)
    }
  }
  await expect.poll(async () => (await read()).repeatInterval).toBe(9)
})

for (const initial of ['in_progress', 'staged', 'abandoned'] as const) test(`rule status control confirms completion from ${initial} and reopens without completing its occurrence`, async ({ mainPage: page }) => {
  await createTestProject(page)
  const boardId = await page.evaluate(async () => {
    const state = await window.api.loadBoards()
    const board = state.boards.find(b => b.projectId === state.lastProjectId)!
    await window.api.patchBoard(board.id, { filter: { ...board.filter, done: true, staged: true, abandoned: true } })
    return board.id
  })
  const start = new Date(Date.now() - 60_000).toISOString()
  await page.evaluate(cards => window.api.createCards(cards), [
    cardFixture({ id: 'rule', title: '每日复盘', boardId, repeatEnabled: true, repeatStart: start, repeatUnit: 'day', cardType: 'recurrence_rule', isDirectory: true }),
    cardFixture({ id: 'once', boardId, parentId: 'rule', generatedByRuleId: 'rule', repeatInstance: true, triggerAt: start, title: '本次复盘' })
  ])
  if (initial !== 'in_progress') {
    await page.evaluate(async status => {
      await window.api.loadCardEntities(['rule'])
      await window.api.patchCard('rule', { status, executionStatus: status === 'abandoned' ? 'paused' : 'staged' })
    }, initial)
  }
  await page.reload()
  const control = page.locator('[data-page-focus-id="rule"] .card-kind-status.recurrence-rule').first()
  const toggle = async () => {
    await control.hover()
    await expect(control).toHaveRole('button')
    await expect(control.locator('svg')).toHaveCount(1)
    await expect(control.locator('.card-kind-symbol')).toHaveCSS('opacity', '1')
    await control.click()
  }
  const read = () => page.evaluate(async () => Object.fromEntries(
    (await window.api.loadCardEntities(['rule', 'once'])).map(row => [row.id, row.status])))
  const dialog = page.getByRole('dialog', { name: '仍有未完成的子卡片' })
  await toggle()
  await dialog.getByRole('button', { name: '取消' }).click()
  expect(await read()).toEqual({ rule: initial, once: 'in_progress' })
  await toggle()
  await dialog.getByRole('button', { name: '仍然完成' }).click()
  await expect.poll(read).toEqual({ rule: 'done', once: 'in_progress' })
  await expect(page.locator('[data-page-focus-id="once"]')).toHaveCount(0)
  await toggle()
  await expect.poll(read).toEqual({ rule: 'in_progress', once: 'in_progress' })
})
