import { expect, test } from './fixtures'
import { DatabaseSync } from 'node:sqlite'

test('card reminder presets load in the editor and persist when toggled off', async ({ mainPage }) => {
  test.setTimeout(60_000)
  // Even when the developer granted permission, a fixture must never touch their notifications.
  expect(await mainPage.evaluate(() => window.api.getReminderSystemStatus()))
    .toMatchObject({ supported: false, canDeliver: false, authorization: 'unknown' })
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await projectTitle.fill('提醒测试')
  await projectTitle.press('Enter')

  await mainPage.locator('.add-card').click()
  const titleInput = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await titleInput.fill('需要提醒的卡片')
  await titleInput.press('Enter')

  const databasePath = await mainPage.evaluate(() => window.api.getDatabaseInfo().then((info) => info.path))
  const database = new DatabaseSync(databasePath)
  const card = database.prepare(`SELECT id FROM cards WHERE title='需要提醒的卡片' LIMIT 1`).get() as { id: string }
  database.prepare(`UPDATE cards SET available_at=?,due_at=? WHERE id=?`).run(
    '2099-01-01T08:00:00.000Z', '2099-01-01T09:00:00.000Z', card.id
  )
  database.close()
  await mainPage.evaluate((cardId) => window.api.saveCardReminderSettings(cardId, [
    { anchor: 'start', offsetMinutes: 10 }
  ]), card.id)

  await mainPage.reload()
  const cardItem = mainPage.locator('.card-item', { hasText: '需要提醒的卡片' })
  await cardItem.hover()
  await cardItem.getByRole('button', { name: '编辑卡片' }).click()
  const editor = mainPage.getByRole('menu', { name: '卡片管理' })
  await editor.getByText('时间与提醒', { exact: true }).click()
  const preset = editor.getByRole('button', { name: '开始前10分钟', exact: true })
  await expect(preset).toHaveAttribute('aria-pressed', 'true')

  await expect(cardItem.getByRole('button', { name: '编辑提醒' })).toHaveCount(1)
  await preset.click()
  await expect.poll(() => mainPage.evaluate((cardId) => window.api.loadCardReminderSettings(cardId), card.id))
    .toEqual([])
  await expect(preset).toHaveAttribute('aria-pressed', 'false')
  await expect(cardItem.getByRole('button', { name: '编辑提醒' })).toHaveCount(0)
  await editor.getByRole('button', { name: '自定义截止提醒' }).click()
  await editor.getByRole('spinbutton', { name: '提前数值' }).fill('90')
  await editor.getByRole('button', { name: '添加提醒' }).click()
  await expect(editor.locator('.reminder-summary')).toContainText('截止前90分钟')
  await editor.getByRole('button', { name: '指定时间', exact: true }).click()
  await editor.getByRole('button', { name: '添加提醒' }).click()
  await expect(editor.locator('.reminder-summary')).toContainText('指定时间')
  await expect(cardItem.getByRole('button', { name: '编辑提醒' })).toHaveCount(1)
  await expect.poll(() => mainPage.evaluate((cardId) => window.api.loadCardReminderSettings(cardId), card.id))
    .toEqual([{ anchor: 'at', offsetMinutes: 0, at: expect.any(String) }, { anchor: 'due', offsetMinutes: 90 }])

  await cardItem.getByRole('button', { name: '编辑卡片' }).click({ force: true })
  await expect(editor).toHaveCount(0)
  const center = mainPage.locator('.reminder-center-popover')
  await mainPage.getByRole('button', { name: '提醒中心' }).click()
  await expect(center.locator('.reminder-tabs button')).toHaveText(['历史记录', '即将提醒', '已错过'])
  await expect(center.locator('.reminder-tabs button').first()).toHaveAttribute('aria-pressed', 'true')
  await center.getByRole('button', { name: '即将提醒' }).click()
  await expect(center.locator('.reminder-entry')).toHaveCount(2)
  await center.getByRole('button', { name: '延后' }).first().click()
  await center.getByRole('button', { name: '30 分钟', exact: true }).click()
  await expect(center.locator('.reminder-entry').first()).toContainText('已延后')
  await center.getByRole('button', { name: '编辑', exact: true }).first().click()
  await expect(center.locator('.reminder-summary')).toContainText('截止前90分钟')
  await center.getByRole('button', { name: '截止前5分钟', exact: true }).click()
  await expect(center.locator('.reminder-summary')).toContainText('截止前5分钟')
  await center.getByRole('button', { name: '返回' }).click()
  await expect(center.locator('.reminder-entry')).toHaveCount(3)
  await expect(center.locator('.reminder-entry').first()).toContainText('已延后')
  await center.getByRole('button', { name: '历史记录' }).click()
  await expect(center.locator('.reminder-entry')).toContainText('已延后')
  await center.getByRole('button', { name: '已错过' }).click()
  await expect(center.getByText('没有错过的提醒')).toBeVisible()
  await mainPage.evaluate(() => window.dispatchEvent(new Event('yishankanban:workspace-switched')))
  await expect(center).toHaveCount(0)
  await mainPage.reload()
  const bell = cardItem.getByRole('button', { name: '编辑提醒' })
  await expect(bell).toBeVisible()
  await bell.click()
  await expect(mainPage.locator('.card-time-popover .reminder-summary')).toContainText('截止前90分钟')
  await expect(mainPage.locator('.card-time-popover .reminder-summary')).toContainText('指定时间')
  await expect(mainPage.locator('.card-time-popover .reminder-summary')).toContainText('截止前5分钟')
  await bell.click()
  await expect(mainPage.locator('.card-time-popover')).toHaveCount(0)
  await cardItem.hover()
  await cardItem.getByRole('button', { name: '编辑卡片' }).click()
  await editor.getByText('时间与提醒', { exact: true }).click()
  await expect(preset)
    .toHaveAttribute('aria-pressed', 'false')
})

test('the reminder center does not claim delivery without a matching macOS receipt', async ({ mainPage, electronApp }) => {
  const path = await mainPage.evaluate(() => window.api.getDatabaseInfo().then((info) => info.path))
  const database = new DatabaseSync(path)
  try {
    database.exec(`INSERT INTO reminder_activity(id,reminder_id,card_id,title,anchor,scheduled_at,occurred_at,kind)
      VALUES('activity-test','receipt-test','card-test','通知验证','start',
        '2025-01-01T08:00:00.000Z','2025-01-01T08:00:00.000Z','delivered')`)
  } finally { database.close() }
  const target = await electronApp.browserWindow(mainPage)
  await target.evaluate((window) => window.webContents.send('reminder:open-card', '', 'center'))
  const center = mainPage.locator('.reminder-center-popover')
  await expect(center.getByText('通知验证')).toBeVisible()
  await expect(center.getByText('已发出')).toBeVisible()
  await expect(center.getByText('已送达')).toHaveCount(0)
  await center.getByRole('button', { name: '清空' }).click()
  await center.getByText('确认清空').click()
  await expect(center.getByText('暂无提醒记录')).toBeVisible()
})

test('workspace reminder defaults persist and apply only to newly assigned endpoints', async ({ mainPage, electronApp }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const projectTitle = mainPage.getByRole('textbox', { name: '项目名称' })
  await projectTitle.fill('默认提醒')
  await projectTitle.press('Enter')
  await mainPage.locator('.add-card').click()
  const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('有默认提醒的任务')
  await title.press('Enter')
  const path = await mainPage.evaluate(() => window.api.getDatabaseInfo().then((info) => info.path))
  const db = new DatabaseSync(path)
  try {
    const id = String(db.prepare("SELECT id FROM cards WHERE title='有默认提醒的任务'").get()?.id)
    await mainPage.getByRole('button', { name: '设置', exact: true }).click()
    await mainPage.locator('.settings-tabs').getByRole('button', { name: '卡片' }).click()
    await expect(mainPage.getByRole('combobox', { name: '默认开始提醒' })).toHaveCount(0)
    await mainPage.locator('.settings-tabs').getByRole('button', { name: '提醒' }).click()
    const start = mainPage.getByRole('combobox', { name: '默认开始提醒' })
    const due = mainPage.getByRole('combobox', { name: '默认截止提醒' })
    await expect(start).toHaveValue('-1')
    await expect(due).toHaveValue('-1')
    const privacy = mainPage.getByRole('checkbox', { name: '隐藏通知中的任务标题' })
    await privacy.check()
    await mainPage.getByRole('checkbox', { name: '勿扰时段' }).check()
    await expect(mainPage.getByLabel('从', { exact: true })).toHaveValue('22:00')
    await start.selectOption('0')
    await due.selectOption('30')
    await expect.poll(() => db.prepare("SELECT json_extract(value_json,'$.defaultDueReminderMinutes') n FROM app_state WHERE key='schedule_settings'").get()?.n).toBe(30)
    await mainPage.reload()
    await expect(privacy).toBeChecked()
    await expect(start).toHaveValue('0')
    await expect(due).toHaveValue('30')
    expect(await mainPage.evaluate((id) => window.api.loadCardReminderSettings(id), id)).toEqual([])
    await mainPage.evaluate((id) => window.api.patchCard(id, {
      availableAt: '2099-01-01T09:00:00.000Z', dueAt: '2099-01-01T12:00:00.000Z'
    }), id)
    expect(await mainPage.evaluate((id) => window.api.loadCardReminderSettings(id), id)).toEqual([
      { anchor: 'due', offsetMinutes: 30 }, { anchor: 'start', offsetMinutes: 0 }
    ])
    const target = await electronApp.browserWindow(mainPage)
    await target.evaluate((window, id) => window.webContents.send('reminder:open-card', id, 'complete'), id)
    await expect.poll(() => db.prepare('SELECT execution_status FROM cards WHERE id=?').get(id)?.execution_status).toBe('done')
  } finally { db.close() }
})

test('fixed time picker can save after a failed reminder write without restarting', async ({ mainPage }) => {
  await mainPage.getByRole('button', { name: '添加项目' }).click()
  const project = mainPage.getByRole('textbox', { name: '项目名称' })
  await project.fill('提醒重试')
  await project.press('Enter')
  await mainPage.locator('.add-card').click()
  const title = mainPage.getByRole('textbox', { name: '编辑卡片标题' })
  await title.fill('无日程提醒')
  await title.press('Enter')
  const item = mainPage.locator('.card-item', { hasText: '无日程提醒' })
  await item.hover()
  await item.getByRole('button', { name: '编辑卡片' }).click()
  const editor = mainPage.getByRole('menu', { name: '卡片管理' })
  await editor.getByText('时间与提醒', { exact: true }).click()
  await editor.getByRole('button', { name: '指定时间', exact: true }).click()
  await editor.locator('.reminder-custom').getByRole('button', { name: '打开时间选择器' }).click()
  const picker = mainPage.getByRole('dialog', { name: '提醒时刻' })
  await picker.getByRole('combobox').last().selectOption('37')
  await picker.getByRole('button', { name: '确定' }).click()
  const date = await editor.getByRole('textbox', { name: '提醒日期' }).inputValue()
  const time = await editor.getByRole('textbox', { name: '提醒时刻' }).inputValue()
  expect(time).toMatch(/:37$/)
  const db = new DatabaseSync(await mainPage.evaluate(async () => (await window.api.getDatabaseInfo()).path))
  try {
    db.exec("CREATE TRIGGER fail_reminder BEFORE INSERT ON card_reminder_settings BEGIN SELECT RAISE(ABORT, 'fixture'); END")
    const add = editor.getByRole('button', { name: '添加提醒', exact: true })
    await add.click()
    await expect(editor.getByRole('alert')).toContainText('提醒未保存')
    await expect(editor.getByRole('textbox', { name: '提醒时刻' })).toHaveValue(time)
    expect(db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE anchor='at'").get()?.n).toBe(0)
    db.exec('DROP TRIGGER fail_reminder')
    await add.click()
    await expect(editor.locator('.reminder-summary')).toContainText('指定时间')
    expect(db.prepare("SELECT trigger_at FROM reminders WHERE anchor='at'").get()?.trigger_at)
      .toBe(new Date(date + 'T' + time).toISOString())
  } finally { db.close() }
})

test('reminder tabs stay interactive while Do Not Disturb is pending', async ({ mainPage: page, electronApp }) => {
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const save = handlers.get('reminders:set-muted')!
    handlers.set('reminders:set-muted', async (...args) => {
      await new Promise<void>(resolve => { Object.assign(globalThis, { releaseMute: resolve }) })
      return save(...args)
    })
  })
  await page.locator('.bottom-bar-reminder-button').click()
  const center = page.locator('.reminder-center-popover')
  const toggle = center.locator('.reminder-center-actions button[aria-pressed]')
  await toggle.click()
  await expect(toggle).toBeDisabled()
  const tabs = center.locator('.reminder-tabs button')
  await expect(center.locator('.reminder-tabs button:disabled')).toHaveCount(0, { timeout: 1000 })
  await tabs.nth(1).click()
  await expect(tabs.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(toggle).toBeDisabled()
  await electronApp.evaluate(() => (globalThis as typeof globalThis & { releaseMute(): void }).releaseMute())
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(toggle).toBeEnabled()
  await expect(tabs.nth(1)).toHaveAttribute('aria-pressed', 'true')
})

test('mute persists and clear on every tab preserves all pending reminders', async ({ mainPage: page, electronApp }) => {
  test.setTimeout(90000)
  const db = new DatabaseSync(await page.evaluate(async () => (await window.api.getDatabaseInfo()).path))
  try {
    db.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<75)
      INSERT INTO cards(id,board_id,title,created_at,updated_at)
      SELECT 'test-'||n,'__yishankanban_inbox__','待发'||n,'2025','2025' FROM seq;
      INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,created_at,updated_at)
      SELECT id,id,'due',0,'2099-01-01T00:00:00.000Z','pending','2025','2025' FROM workspace_items WHERE id LIKE 'test-%';
      INSERT INTO reminder_activity(id,reminder_id,card_id,title,anchor,scheduled_at,occurred_at,kind)
      VALUES('m','m','test-1','过去提醒','start','2025-01-01T08:00:00Z','2025-01-01T08:00:00Z','missed'),
      ('h','h','test-2','送达提醒','due','2025-01-01T08:00:00Z','2025-01-01T08:00:00Z','delivered')`)
    const open = async () => {
      const win = await electronApp.browserWindow(page)
      await win.evaluate(w => w.webContents.send('reminder:open-card', '', 'center'))
    }
    await open()
    const center = page.locator('.reminder-center-popover')
    const clear = center.getByRole('button', { name: '清空', exact: true })
    const bell = page.locator('.bottom-bar-reminder-button')
    await expect(bell.locator('svg.reminder-bell-icon')).toBeVisible()
    const dnd = center.getByRole('button', { name: '勿扰模式', exact: true })
    await dnd.click()
    await expect(bell.locator('.reminder-bell-icon.yishan-icon')).toBeVisible()
    await expect(dnd).toHaveAttribute('aria-pressed', 'true')
    await page.reload()
    await expect(page.locator('.app-shell')).toBeVisible()
    await expect(bell.locator('.reminder-bell-icon.yishan-icon')).toBeVisible()
    await open()
    await expect(dnd).toHaveAttribute('aria-pressed', 'true')
    for (const tab of [/即将提醒/, /已错过/, /历史记录/]) {
      if (!db.prepare('SELECT id FROM reminder_activity').get()) {
        db.exec(`INSERT INTO reminder_activity(id,reminder_id,card_id,title,anchor,scheduled_at,occurred_at,kind)
          VALUES('m','m','test-1','过去提醒','start','2025-01-01T08:00:00Z','2025-01-01T08:00:00Z','missed'),
          ('h','h','test-2','送达提醒','due','2025-01-01T08:00:00Z','2025-01-01T08:00:00Z','delivered')`)
      }
      await center.locator('.reminder-tabs').getByText(tab).click()
      await clear.click()
      await center.getByText('取消', { exact: true }).click()
      expect(db.prepare('SELECT count(*) n FROM reminder_activity').get()?.n).toBe(2)
      await clear.click()
      await center.getByText('确认清空').click()
      await expect(clear).toBeDisabled()
      await expect.poll(() => db.prepare('SELECT count(*) n FROM reminder_activity').get()?.n).toBe(0)
      expect(db.prepare("SELECT count(*) n FROM reminders WHERE status='pending'").get()?.n).toBe(75)
    }
    await dnd.click()
    await expect.poll(() => page.evaluate(() => window.api.remindersMuted())).toBe(false)
    await expect(bell.locator('svg.reminder-bell-icon')).toBeVisible()
  } finally { db.close() }
})

test('the Electron main process remains responsive after repeated terminal write errors', async ({ mainPage, electronApp }) => {
  const healthy = await electronApp.evaluate(async ({ app }) => {
    for (const stream of [process.stderr, process.stdout]) {
      if (!stream.listenerCount('error')) return false
      for (const code of ['EIO', 'EIO', 'EPIPE']) {
        stream.emit('error', Object.assign(new Error('write ' + code), { code, syscall: 'write' }))
        await new Promise<void>(resolve => setImmediate(resolve))
      }
    }
    return app.isReady()
  })
  expect(healthy).toBe(true)
  await expect.poll(() => mainPage.evaluate(async () => (await window.api.getReminderSystemStatus()).canDeliver)).toBe(false)
})
