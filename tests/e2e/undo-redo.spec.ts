import { _electron as electron } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, realpathSync } from 'node:fs'
import { sep } from 'node:path'
import { expect, test, createTestProject, macWindowRestoreArgs } from './fixtures'

test('card edits undo and redo through SQLite and survive reload', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await projectTitle.fill('撤回测试')
  await projectTitle.press('Enter')

  await mainPage.locator('.add-card').click()
  const titleInput = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await titleInput.fill('原始标题')
  await titleInput.press('Enter')
  await expect(mainPage.locator('.card-item', { hasText: '原始标题' })).toBeVisible()
  await mainPage.reload()
  const original = mainPage.locator('.card-item', { hasText: '原始标题' })
  await expect(original).toBeVisible()
  const titleButton = original.locator('.card-inline-display.title')
  await titleButton.click()
  if (!await titleInput.isVisible()) await titleButton.click()
  await titleInput.fill('修改后的标题')
  await titleInput.press('Enter')
  await expect(mainPage.getByText('修改后的标题', { exact: true })).toBeVisible()
  await mainPage.reload()
  await expect(mainPage.getByText('修改后的标题', { exact: true })).toBeVisible()

  await mainPage.keyboard.press('ControlOrMeta+Z')
  await expect(mainPage.getByText('原始标题', { exact: true })).toBeVisible()
  await mainPage.reload()
  await expect(mainPage.getByText('原始标题', { exact: true })).toBeVisible()
  await expect(mainPage.getByText('这个操作暂不支持安全撤回，数据未发生变化。')).toHaveCount(0)

  await mainPage.keyboard.press('ControlOrMeta+Shift+Z')
  await expect(mainPage.getByText('修改后的标题', { exact: true })).toBeVisible()

  await mainPage.reload()
  await expect(mainPage.getByText('修改后的标题', { exact: true })).toBeVisible()
})

test('new cards undo and redo without removing their project', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await projectTitle.fill('新增卡片撤回测试')
  await projectTitle.press('Enter')
  await mainPage.reload()

  await mainPage.locator('.add-card').click()
  const titleInput = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await titleInput.fill('临时卡片')
  await titleInput.press('Enter')
  await expect(mainPage.getByText('临时卡片', { exact: true })).toBeVisible()
  // The visible draft is optimistic. Force reload only after the title edit and
  // its undo record are both durable, or this simulates a crash mid-commit.
  await expect.poll(async () => (await mainPage.evaluate(() => window.api.loadLocalUndo())).data).toContain('临时卡片')
  await mainPage.reload()
  await expect(mainPage.getByText('临时卡片', { exact: true })).toBeVisible()

  await mainPage.keyboard.press('ControlOrMeta+Z')
  await expect(mainPage.getByText('临时卡片', { exact: true })).toHaveCount(0)
  await mainPage.reload()
  await expect(mainPage.getByRole('button', { name: '新增卡片撤回测试', exact: true })).toBeVisible()

  await mainPage.keyboard.press('ControlOrMeta+Shift+Z')
  await expect(mainPage.getByText('临时卡片', { exact: true })).toBeVisible()

  await mainPage.reload()
  await expect(mainPage.getByText('临时卡片', { exact: true })).toBeVisible()
})

for (const scenario of ['separate fields', 'rapid replay', 'history menu', 'display preference', 'write failure', 'batch preview', '100 commands']) {
  test('undo preserves user intent: ' + scenario, async ({ mainPage: page, userDataPath }) => {
    await createTestProject(page)
    await page.locator('.add-card').click()
    const input = page.getByRole('textbox', { name: '编辑卡片标题' })
    await input.fill('原始任务')
    await input.press('Enter')
    await page.reload()
    // Establish a clean baseline explicitly. Reload now preserves creation history.
    await page.getByRole('button', { name: '撤销历史' }).click()
    await page.getByRole('button', { name: '清空历史' }).click()
    await page.getByRole('button', { name: '确认清空' }).click()
    await page.reload()
    const card = page.locator('.card-item').first()
    const title = card.locator('.card-inline-display.title')
    await expect(title).toHaveText('原始任务')
    await title.click()
    if (!await input.isVisible()) await title.click()
    await input.fill('修改任务')
    await input.press('Enter')
    await expect(title).toHaveText('修改任务')
    const read = () => page.evaluate(async () => {
      const item = (await window.api.loadBoards()).boards.flatMap(b => b.cards).find(c => c.title.endsWith('任务'))
      return [item?.title, item?.flagged]
    })
    await expect.poll(read).toEqual(['修改任务', false])
    if (scenario === 'display preference') {
      await page.getByRole('button', { name: '设置', exact: true }).click()
      await page.locator('.settings-tabs').getByRole('button', { name: '显示' }).click()
      const height = page.locator('.settings-row').filter({ hasText: '看板最大高度' }).locator('select')
      await height.selectOption(await height.inputValue() === 'small' ? 'large' : 'small')
      await height.blur()
      await page.keyboard.press('ControlOrMeta+Z')
      await expect.poll(read).toEqual(['原始任务', false])
      return
    }
    // Keep the two steps separate even with the legacy time-only merge heuristic.
    if (scenario === 'rapid replay') await page.waitForTimeout(1050)
    await card.hover()
    await card.locator('.flag-button').click()
    await expect.poll(read).toEqual(['修改任务', true])
    if (scenario === 'separate fields') {
      await page.keyboard.press('ControlOrMeta+Z')
      await expect.poll(read).toEqual(['修改任务', false])
      return
    }
    if (scenario === 'batch preview') {
      for (let i = 0; i < 4; i++) {
        await card.locator('.flag-button').click()
        await expect.poll(read).toEqual(['修改任务', i % 2 === 1])
      }
      for (const undo of [true, false]) {
        const trigger = page.getByRole('button', { name: '撤销历史' })
        if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click()
        const menu = page.getByRole('menu', { name: '撤销历史' })
        const items = menu.getByRole('menuitem')
        const verb = undo ? '撤销' : '重做'
        const tab = menu.getByRole('tab', { name: verb + ' (6)' })
        if (!undo) await tab.click()
        await expect(tab).toHaveAttribute('aria-selected', 'true')
        await menu.getByRole('tab', { name: /\(0\)/ }).click()
        await expect(items).toHaveCount(0)
        await tab.click()
        await items.nth(2).hover()
        await expect(menu.locator('[data-in-range=true]')).toHaveCount(3)
        await expect(menu.getByRole('status')).toHaveText(verb + '以上 3 项操作')
        await items.nth(5).click()
        await expect(menu.locator('[data-in-range=true]')).toHaveCount(6)
        await menu.getByRole('button', { name: '取消' }).click()
        expect(await read()).toEqual(undo ? ['修改任务', true] : ['原始任务', false])
        await items.nth(5).click()
        await menu.getByRole('button', { name: '确认' + verb }).click()
        await expect.poll(read).toEqual(undo ? ['原始任务', false] : ['修改任务', true])
        await expect(menu).toBeVisible()
        await expect(items).toHaveCount(0)
      }
      return
    }
    if (scenario === '100 commands') {
      test.setTimeout(180_000)
      for (let i = 0; i < 98; i++) {
        await card.locator('.flag-button').click()
        await expect.poll(read).toEqual(['修改任务', i % 2 === 1])
      }
      const replay = (redo: boolean) => page.evaluate(({ shiftKey, windows }) => {
        for (let i = 0; i < 100; i++) window.dispatchEvent(new KeyboardEvent('keydown',
          { key: 'z', code: 'KeyZ', metaKey: !windows, ctrlKey: windows, shiftKey, bubbles: true }))
      }, { shiftKey: redo, windows: process.platform === 'win32' })
      const version = () => page.evaluate(async () => (await window.api.loadBoards()).boards
        .flatMap(b => b.cards).find(c => c.title.endsWith('任务'))!.recordVersion!)
      const initial = await version()
      await replay(false)
      await expect.poll(version, { timeout: 45000 }).toBe(initial + 100)
      await expect(title).toHaveText('原始任务')
      expect(await read()).toEqual(['原始任务', false])
      await replay(true)
      await expect.poll(version, { timeout: 45000 }).toBe(initial + 200)
      await expect(title).toHaveText('修改任务')
      await page.reload()
      await expect(title).toHaveText('修改任务')
      expect(await read()).toEqual(['修改任务', true])
      return
    }
    const twice = (redo: boolean) => page.evaluate(({ shiftKey, windows }) => {
      for (let i = 0; i < 2; i++) window.dispatchEvent(new KeyboardEvent('keydown',
        { key: 'z', code: 'KeyZ', metaKey: !windows, ctrlKey: windows, shiftKey, bubbles: true }))
    }, { shiftKey: redo, windows: process.platform === 'win32' })
    if (scenario === 'write failure') {
      const path = await page.evaluate(async () => (await window.api.getDatabaseInfo()).path)
      expect(realpathSync(path).startsWith(realpathSync(userDataPath) + sep)).toBe(true)
      const db = new DatabaseSync(path)
      try {
        const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_items'").get() ? 'workspace_items' : 'cards'
        db.exec("CREATE TRIGGER reject_undo BEFORE UPDATE ON " + table + " WHEN OLD.flagged=1 AND NEW.flagged=0 BEGIN SELECT RAISE(ABORT, 'simulated failure'); END")
        await twice(false)
        await expect(page.getByText('撤销未能保存，请重试。')).toBeVisible()
        expect(await read()).toEqual(['修改任务', true])
        db.exec('DROP TRIGGER reject_undo')
        await page.keyboard.press('ControlOrMeta+Z')
        await expect.poll(read).toEqual(['修改任务', false])
      } finally { db.close() }
      return
    }
    if (scenario === 'history menu') {
      for (const expected of [['原始任务', false], ['修改任务', true]]) {
        const trigger = page.getByRole('button', { name: '撤销历史' })
        if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click()
        const menu = page.getByRole('menu', { name: '撤销历史' })
        if (expected[1]) await menu.getByRole('tab', { name: '重做 (2)' }).click()
        await expect(menu.getByRole('menuitem')).toHaveCount(2)
        await expect(menu.getByRole('menuitem').filter({ hasText: '修改卡片标题' })).toContainText('原始任务 → 修改任务')
        await expect(menu.getByRole('menuitem').filter({ hasText: '标记重要' })).toContainText('修改任务')
        await menu.getByRole('menuitem').nth(1).click()
        await expect.poll(read).toEqual(expected)
        await expect(menu).toBeVisible()
        await expect(menu.getByRole('menuitem')).toHaveCount(0)
      }
      await page.keyboard.press('ControlOrMeta+Z')
      await expect(page.getByRole('tab', { name: '重做 (1)' })).toBeVisible()
      await page.locator('.project-bar').click({ position: { x: 10, y: 10 } })
      await expect(page.getByRole('menu', { name: '撤销历史' })).toHaveCount(0)
      return
    }
    await twice(false)
    await expect.poll(read).toEqual(['原始任务', false])
    await twice(true)
    await expect.poll(read).toEqual(['修改任务', true])
    await page.reload()
    await expect(title).toHaveText('修改任务')
    await expect(card.locator('.flag-button.active')).toHaveCount(1)
  })
}

test('habit check-in reverses and replays through the global shortcuts', async ({ mainPage: page }) => {
  await page.keyboard.press('Control+Shift+H')
  await page.getByRole('button', { name: '添加习惯' }).click()
  await page.getByPlaceholder('习惯名称').fill('撤销习惯')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  const check = page.locator('.habit-row', { hasText: '撤销习惯' }).locator('button.habit-checkin:not(:disabled)').first()
  await check.click()
  await expect(check).toHaveClass(/done/)
  await page.reload()
  await expect(check).toHaveClass(/done/)
  await page.keyboard.press('ControlOrMeta+Z')
  await expect(check).not.toHaveClass(/done/)
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await expect(check).toHaveClass(/done/)
  await page.reload()
  await expect(check).toHaveClass(/done/)
})

test('Today membership undo preserves the task and survives reload', async ({ mainPage: page }) => {
  await createTestProject(page)
  await page.locator('.add-card').click()
  const title = page.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('今天撤销')
  await title.press('Enter')
  await page.locator('.nav-button[aria-label="今天"]').click()
  const picks = page.locator('.now-card.suggestion', { hasText: '今天撤销' })
  await picks.hover()
  await picks.locator('.now-skip-action').click()
  await page.getByRole('button', { name: '今天跳过' }).click()
  await expect(picks).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+Z')
  await expect(picks).toBeVisible()
  await expect(page.locator('.now-undo')).toHaveCount(0)
  await picks.hover()
  await picks.getByRole('button', { name: '加入今天' }).click()
  const item = page.locator('.now-today-list .card-item', { hasText: '今天撤销' })
  await expect(item).toBeVisible()
  await page.reload()
  await expect(item).toBeVisible()
  await page.keyboard.press('ControlOrMeta+Z')
  await expect(item).toHaveCount(0)
  await expect(picks).toBeVisible()
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await expect(item).toBeVisible()
  await page.reload()
  await expect(item).toBeVisible()
})

test('committed undo remains redoable after process restart', async ({ mainPage, electronApp, userDataPath }) => {
  await createTestProject(mainPage)
  await mainPage.locator('.add-card').click()
  const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('重启检查')
  await title.press('Enter')
  await mainPage.reload()
  const card = mainPage.locator('.card-item', { hasText: '重启检查' })
  await card.hover()
  await card.locator('.flag-button').click()
  const flagged = () => mainPage.evaluate(async () => (await window.api.loadBoards()).boards
    .flatMap(b => b.cards).find(c => c.title === '重启检查')?.flagged)
  await expect.poll(flagged).toBe(true)
  await mainPage.keyboard.press('ControlOrMeta+Z')
  await expect.poll(flagged).toBe(false)
  const closed = electronApp.waitForEvent('close')
  electronApp.process().kill('SIGKILL')
  await closed
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataPath}`, ...macWindowRestoreArgs], cwd: process.cwd(),
    env: { ...process.env, YISHANKANBAN_TEST_FREE: '1', YISHANKANBAN_E2E: '1' }
  })
  try {
    const page = await app.firstWindow()
    await expect(page.locator('.card-item', { hasText: '重启检查' })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+Shift+Z')
    await expect.poll(() => page.evaluate(async () => (await window.api.loadBoards()).boards
      .flatMap(b => b.cards).find(c => c.title === '重启检查')?.flagged)).toBe(true)
  } finally { app.process().kill('SIGKILL') }
})

test('deleted task can be restored after reload and clearing removes both stacks', async ({ mainPage: page }) => {
  await createTestProject(page)
  await page.locator('.add-card').click()
  const input = page.getByRole('textbox', { name: '编辑卡片标题' })
  await input.fill('恢复误删')
  await input.press('Enter')
  const card = page.locator('.card-item', { hasText: '恢复误删' })
  await card.hover()
  await card.getByRole('button', { name: '删除', exact: true }).click()
  await page.getByRole('button', { name: '确认删除', exact: true }).click()
  await expect(card).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.add-card')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+Z')
  await expect(card).toBeVisible()
  await page.getByRole('button', { name: '撤销历史' }).click()
  await page.getByRole('button', { name: '清空历史' }).click()
  await page.getByRole('button', { name: '确认清空' }).click()
  await expect.poll(() => page.evaluate(async () => (await window.api.loadLocalUndo()).data)).toBeNull()
  await page.reload()
  await page.getByRole('button', { name: '撤销历史' }).click()
  await expect(page.getByRole('tab', { name: /[撤销重做]+ \(0\)/ })).toHaveCount(2)
  await expect(card).toBeVisible()
})

test.describe('local undo boundaries', () => {
  test.use({ freeEdition: false })
  test('switching workspaces isolates history and rejects late writes', async ({ mainPage: page }) => {
    await createTestProject(page)
    const first = await page.evaluate(async () => (await window.api.getDatabaseInfo()).workspaceId)
    await page.locator('.add-card').click()
    const input = page.getByRole('textbox', { name: '编辑卡片标题' })
    await input.fill('只属于甲')
    await input.press('Enter')
    await expect(page.getByText('只属于甲', { exact: true })).toBeVisible()
    // The title is visible immediately, before the committed undo record reaches disk.
    await expect.poll(() => page.evaluate(async () => (await window.api.loadLocalUndo()).data)).toContain('只属于甲')
    const saved = await page.evaluate(() => window.api.loadLocalUndo())
    expect(saved.data).toContain('只属于甲')
    await page.evaluate(() => window.api.createWorkspace('隔离乙'))
    expect(await page.evaluate(previous => window.api.saveLocalUndo(previous.key, previous.data), saved)).toBe(false)
    await page.reload()
    await page.getByRole('button', { name: '撤销历史' }).click()
    await expect(page.getByText('暂无可撤销的操作')).toBeVisible()
    await page.evaluate(id => window.api.switchWorkspace(id), first)
    await page.reload()
    await expect(page.getByText('只属于甲', { exact: true })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(page.getByText('只属于甲', { exact: true })).toHaveCount(0)
  })
})

test('reloaded undo refuses to overwrite a newer title', async ({ mainPage: page }) => {
  await createTestProject(page)
  await page.locator('.add-card').click()
  const input = page.getByRole('textbox', { name: '编辑卡片标题' })
  await input.fill('初始')
  await input.press('Enter')
  const title = page.locator('.card-item .card-inline-display.title').first()
  await title.click()
  if (!await input.isVisible()) await title.click()
  await input.fill('本地编辑')
  await input.press('Enter')
  await expect(title).toHaveText('本地编辑')
  await page.evaluate(async () => {
    const card = (await window.api.loadBoards()).boards.flatMap(b => b.cards).find(c => c.title === '本地编辑')!
    await window.api.patchCard(card.id, { title: '另一次编辑' }, card.recordVersion)
  })
  await page.reload()
  await expect(title).toHaveText('另一次编辑')
  await page.keyboard.press('ControlOrMeta+Z')
  await expect(page.getByText('相关内容已变更，无法安全撤销或重做。')).toBeVisible()
  await expect(title).toHaveText('另一次编辑')
})

test('history reload reports an outdated Electron process', async ({ electronApp, mainPage }) => {
  await electronApp.evaluate(({ ipcMain }) => ipcMain.removeHandler('history:load-local'))
  await mainPage.reload()
  await expect(mainPage.getByText(/请完全退出并重新打开移山看板/)).toBeVisible()
})

test('history reload preserves unreadable history after an edit', async ({ mainPage }) => {
  await mainPage.evaluate(async () => {
    const { key } = await window.api.loadLocalUndo()
    await window.api.saveLocalUndo(key, '{bad')
  })
  await mainPage.reload()
  await expect(mainPage.getByText(/操作历史格式异常/)).toBeVisible()
  await createTestProject(mainPage)
  await mainPage.locator('.add-card').click()
  const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('刷新验证')
  await title.press('Enter')
  await expect(mainPage.locator('.card-item', { hasText: '刷新验证' })).toBeVisible()
  await expect(mainPage.evaluate(async () => (await window.api.loadLocalUndo()).data)).resolves.toBe('{bad')
})

test('history reload retries a transient read failure', async ({ electronApp, mainPage, userDataPath }) => {
  const initial = await mainPage.evaluate(() => window.api.loadLocalUndo())
  await electronApp.evaluate(({ ipcMain }, result) => {
    ipcMain.removeHandler('history:load-local')
    ipcMain.handleOnce('history:load-local', () => {
      ipcMain.handle('history:load-local', () => result)
      throw new Error('temporary read failure')
    })
  }, initial)
  await mainPage.reload()
  await createTestProject(mainPage)
  await mainPage.locator('.add-card').click()
  const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('刷新验证')
  await title.press('Enter')
  await expect(mainPage.locator('.card-item', { hasText: '刷新验证' })).toBeVisible()
  await expect.poll(() => existsSync(userDataPath + sep + 'undo-v1' + sep + initial.key + '.json')).toBe(true)
})

test('undo pressed during history hydration waits for the displayed workspace', async ({ mainPage, electronApp }) => {
  await createTestProject(mainPage)
  await mainPage.locator('.add-card').click()
  const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('延迟历史')
  await title.press('Enter')
  const card = mainPage.locator('.card-item', { hasText: '延迟历史' })
  await expect(card).toBeVisible()
  await expect.poll(async () => (await mainPage.evaluate(() => window.api.loadLocalUndo())).data).toContain('延迟历史')
  const saved = await mainPage.evaluate(() => window.api.loadLocalUndo())
  await electronApp.evaluate(({ ipcMain }, snapshot) => {
    ipcMain.removeHandler('history:load-local')
    const gate = new Promise(resolve => ipcMain.once('test:release-history', () => resolve(snapshot)))
    ipcMain.handle('history:load-local', () => gate)
  }, saved)
  await mainPage.reload()
  await expect(card).toBeVisible()
  await mainPage.keyboard.press('ControlOrMeta+Z')
  await electronApp.evaluate(({ ipcMain }) => { ipcMain.emit('test:release-history') })
  await expect(card).toHaveCount(0)
  await mainPage.keyboard.press('ControlOrMeta+Shift+Z')
  await expect(card).toBeVisible()
})
